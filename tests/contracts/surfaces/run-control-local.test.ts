import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PassThrough, Writable } from 'node:stream';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { applyRunLifecycle } from '../../../src/index.js';
import { FileInstallationIdentityStore, readLocalOsIdentity } from '#adapters/index.js';
import * as adapterIndex from '#adapters/index.js';
import { inspectConfiguredRun } from '#composition/core/runs/index.js';
import { InstallationIdentityError, RunDecisionApprovalBroker, RunInspectionApplication, type RunQuery } from '#engine/index.js';
import { clearConfigCache, productResourcePath, type ConfigLoadOptions } from '#platform/index.js';
import { main } from '#surfaces/index.js';
import { main as cliMain } from '#composition/core/cli/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import * as monitor from '#composition/core/monitor/index.js';
import * as scopedRequest from '#composition/core/scoped-request/index.js';
import * as cards from '#surfaces/core/cli-human/index.js';
import { admitRunAttempts } from '../support/admission.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearConfigCache();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const runId = 'run-fixture', scopeId = 's', code = 'RUN_CONTROL_BINDING_CHANGED';
const english = 'The target or authority facts read for this operation changed. Read the work again in the project you mean and confirm.';
const turkish = 'Bu işlem için okunan hedef veya yetki bilgileri değişti. İstediğiniz projede işi yeniden okuyup onaylayın.';
const command = { schemaVersion: 1, scopeId, runId, commandId: 'hold-selected', expectedRevision: 1, action: 'hold', holdReason: 'wait' };
const argv = ['run', 'hold', '--scope', scopeId, '--id', runId];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-local-control-'));
  roots.push(root);
  const home = join(root, 'home'), options = { env: { HOME: home, USERPROFILE: home, TERM: 'xterm', NO_COLOR: '1' } };
  const installation = { machineIdentity: { source: join(root, 'machine-id') } };
  await writeFile(installation.machineIdentity.source, 'local-control-fixture', { mode: 0o600 });
  await mkdir(join(root, '.deckent'), { mode: 0o700 });
  const configure = (data: string) => writeFile(join(root, '.deckent/config.json'), JSON.stringify({
    layout: { root: join(root, data) }, installation,
  }), { mode: 0o600 });
  const { issuer, subject } = readLocalOsIdentity(), files: string[] = [];
  for (const data of ['selected', 'attached']) {
    await configure(data);
    const { store, layout, path } = await openConfiguredAttemptStore(root, options);
    try { await admitRunAttempts(store, [{ scopeId, runId, taskId: 't', attemptId: 'a', layoutRevision: 'fixture', generation: 1 }]); }
    finally { store.close(); }
    await writeFile(productResourcePath(layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'local-control', restrictions: [],
      grants: [{ id: 'run', effect: 'allow', principals: [{ issuer, subject }], scopes: [scopeId], actions: ['inspect', 'cancel'],
        resource: { kind: 'run', ids: [runId] } }] }), { mode: 0o600 });
    files.push(path);
  }
  await configure('selected');
  const state = () => files.map(path => {
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return ['runs', 'run_receipts', 'audit_events', 'scope_registry', 'approvals', 'approval_receipts', 'approval_outbox'].map(table => database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    } finally { database.close(); }
  });
  const errors: string[] = [];
  const cli = (args: string[], tty: boolean, locale: 'en' | 'tr', entry: object = {}) => main(args, {
    root, env: options.env, locale, stdin: { isTTY: tty },
    stdout: { isTTY: tty, write: () => true }, stderr: { write: (line: string) => { errors.push(line); return true; } },
    applyRunLifecycle, inspectSurfaceRunIds: async () => [runId],
    inspectRun: inspectConfiguredRun,
    inspectRunControl: (project: string, query: RunQuery, config: ConfigLoadOptions) => inspectConfiguredRun(project, query, config, true), ...entry,
  } as Parameters<typeof main>[1]);
  return { root, options, configure, state, cli, errors };
}

it.skipIf(process.platform === 'win32')('refuses a CLI picker card when the project changes installations before confirmation', async () => {
  const f = await fixture(), before = f.state();
  const ask = vi.spyOn(cards, 'askCliCard').mockImplementationOnce(async () => 'run-fixture').mockImplementationOnce(async () => {
    await f.configure('attached');
    return 'yes';
  });
  await expect(f.cli(argv.slice(0, 4), true, 'en')).resolves.toBe(1);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls[1]![0].body!.join('\n')).toContain('State running · revision 1');
  expect(f.errors.join('')).toContain(english);
  expect(f.state()).toEqual(before);
  // The same picker through the real CLI after a real entry repair (owner decision): the scope's Runs are listed under the repaired binding,
  // the person picks, the card shows the Run and a project that moved meanwhile stops it with the binding change; no Run row changes.
  await f.configure('selected');
  const { issuer, subject } = readLocalOsIdentity(), principals = [{ issuer, subject }];
  for (const data of ['attached', 'selected']) { // listing a scope's Runs reads its output collection
    await f.configure(data);
    await writeFile(productResourcePath((await loadComposedConfig(f.root, f.options)).productLayout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'local-control',
      restrictions: [], grants: [{ id: 'run', effect: 'allow', principals, scopes: [scopeId], actions: ['inspect', 'cancel'], resource: { kind: 'run', ids: [runId] } },
        { id: 'collection', effect: 'allow', principals, scopes: [scopeId], actions: ['read-output'], resource: { kind: 'attempt', ids: 'all' } }] }), { mode: 0o600 });
  }
  vi.spyOn(process, 'cwd').mockReturnValue(f.root);
  for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
  for (const key of [...(await loadComposedConfig(f.root, f.options)).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  const rows = f.state().map(tables => tables.slice(0, 3));
  const relocated = vi.spyOn(FileInstallationIdentityStore.prototype, 'read').mockImplementationOnce(async () => { throw new InstallationIdentityError('INSTALLATION_IDENTITY_RELOCATED'); });
  const listIds = monitor.inspectSurfaceRunIds, listed = vi.spyOn(monitor, 'inspectSurfaceRunIds');
  ask.mockReset();
  ask.mockImplementationOnce(async () => 'run-fixture').mockImplementationOnce(async () => {
    await f.configure('attached');
    return 'yes';
  });
  let output = '';
  const screen = Object.assign(new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } }), { isTTY: true });
  const atTerminal = async () => {
    output = '';
    const stdio = [vi.spyOn(process, 'stdin', 'get').mockReturnValue(Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.ReadStream),
      vi.spyOn(process, 'stdout', 'get').mockReturnValue(screen as NodeJS.WriteStream), vi.spyOn(process, 'stderr', 'get').mockReturnValue(screen as NodeJS.WriteStream)];
    try { return await cliMain([...argv.slice(0, 4), '--lang', 'en']); } finally { stdio.forEach(spy => spy.mockRestore()); }
  };
  expect(await atTerminal()).toBe(1);
  expect(relocated).toHaveBeenCalled();
  expect(listed.mock.calls[0]?.[3]).toEqual(expect.any(String));
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls[1]![0].body!.join('\n')).toContain('State running · revision 1');
  expect(output).toContain(english);
  expect(f.state().map(tables => tables.slice(0, 3))).toEqual(rows);
  const relocatedOnce = () => relocated.mockImplementationOnce(async () => { throw new InstallationIdentityError('INSTALLATION_IDENTITY_RELOCATED'); });
  // Each listed Run is read only under the repaired binding: a project that points elsewhere after the id list stops before any Run is read there.
  await f.configure('selected');
  const inspected = vi.spyOn(RunInspectionApplication.prototype, 'inspectWithModels');
  relocatedOnce(); ask.mockReset(); listed.mockClear();
  listed.mockImplementationOnce(async (...args: Parameters<typeof listIds>) => { try { return await listIds(...args); } finally { await f.configure('attached'); } });
  expect(await atTerminal()).toBe(1);
  expect(output).toContain(english); expect(inspected).not.toHaveBeenCalled(); expect(ask).not.toHaveBeenCalled();
  inspected.mockRestore();
  // Once a Run read has passed its binding check, a project that points elsewhere sends no read to the other installation: the picker row is
  // read from that first context alone and the card's re-read refuses before any store opens.
  await f.configure('selected');
  const opened: string[] = [], openReader = adapterIndex.openSqliteInventoryReader, openAudit = adapterIndex.openReadOnlyAuditStore;
  vi.spyOn(adapterIndex, 'openSqliteInventoryReader').mockImplementation(async (path, ...rest) => { opened.push(path); return openReader(path, ...rest); });
  vi.spyOn(adapterIndex, 'openReadOnlyAuditStore').mockImplementation(async (path, ...rest) => { opened.push(path); return openAudit(path, ...rest); });
  const perCall = vi.spyOn(adapterIndex, 'inventoryReadsPerCall'), models = RunInspectionApplication.prototype.inspectWithModels;
  let stores = -1;
  const first = vi.spyOn(RunInspectionApplication.prototype, 'inspectWithModels').mockImplementationOnce(async function (this: RunInspectionApplication, ...args) {
    await f.configure('attached'); stores = perCall.mock.calls.length; return models.apply(this, args);
  });
  relocatedOnce(); ask.mockReset(); ask.mockImplementationOnce(async () => 'run-fixture').mockImplementationOnce(async () => 'yes');
  expect(await atTerminal()).toBe(1);
  expect(output).toContain(english); expect(first).toHaveBeenCalledOnce(); expect(ask).toHaveBeenCalledOnce();
  expect(opened.filter(path => path.startsWith(join(f.root, 'attached')))).toEqual([]); expect(perCall).toHaveBeenCalledTimes(stores);
  first.mockRestore(); ask.mockReset();
  // A repaired picker without the bound reader stops with the binding change instead of listing through the ordinary reader.
  await f.configure('selected'); f.errors.splice(0);
  await expect(f.cli(argv.slice(0, 4), true, 'en', { loadInstallationIdentity: async () => ({}), preflightRunControl: async () => 'repaired:here', inspectRunControl: undefined })).resolves.toBe(1);
  expect(f.errors.splice(0).join('')).toContain(english); expect(ask).not.toHaveBeenCalled();
  // Nor without the bound id-list reader: it stops the same way instead of saying that no Run can take the control.
  await expect(f.cli(argv.slice(0, 4), true, 'en', { loadInstallationIdentity: async () => ({}), preflightRunControl: async () => 'repaired:here', inspectSurfaceRunIds: undefined })).resolves.toBe(1);
  expect(f.errors.splice(0).join('')).toContain(english); expect(ask).not.toHaveBeenCalled();
  // After the repair the picker reads the configuration without healing it: a configuration that broke meanwhile is left as it is.
  const configPath = join(f.root, '.deckent/config.json'), names = await readdir(join(f.root, '.deckent')), broken = '{ "layout": ';
  const preflight = scopedRequest.preflightConfiguredRunControl;
  vi.spyOn(scopedRequest, 'preflightConfiguredRunControl').mockImplementationOnce(async (...args: Parameters<typeof preflight>) => {
    const binding = await preflight(...args);
    await writeFile(configPath, broken);
    return binding;
  });
  relocatedOnce();
  expect(await atTerminal()).not.toBe(0);
  expect(await readFile(configPath, 'utf8')).toBe(broken); expect(await readdir(join(f.root, '.deckent'))).toEqual(names); expect(ask).not.toHaveBeenCalled();
  expect(f.state().map(tables => tables.slice(0, 3))).toEqual(rows);
});

it.skipIf(process.platform === 'win32')('refuses SDK, typed CLI and JSON hold when the installation changes after the decision', async () => {
  const f = await fixture(), before = f.state();
  const authorize = RunDecisionApprovalBroker.prototype.authorize;
  // Publish in a second process at the decision boundary. Keep membership and inspect while withdrawing only the operation.
  const publish = (path: string, value: unknown) => execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { withConfigWriteLock } from '#platform/index.js';
    import { writeFile } from 'node:fs/promises';
    const [, path, value] = process.argv;
    try { await withConfigWriteLock(path, () => writeFile(path, value), 0); process.stdout.write('published'); }
    catch (error) { if (error.code !== 'CONFIG_WRITE_LOCKED') throw error; process.stdout.write(error.code); }
  `, path, JSON.stringify(value)], { timeout: 5000, encoding: 'utf8' });
  const principal = readLocalOsIdentity(), principals = [{ issuer: principal.issuer, subject: principal.subject }];
  const policy = (actions: string[], delegate: boolean) => ({ schemaVersion: 1, revision: 'current', restrictions: [], grants: [
    { id: 'run', effect: 'allow', principals, scopes: [scopeId], actions, resource: { kind: 'run', ids: [runId] } },
    ...(delegate ? [{ id: 'delegate', effect: 'allow', principals, scopes: [scopeId], actions: ['resume'], resource: { kind: 'run-decision', ids: [runId] } }] : []),
  ] });
  for (const revoke of ['cancel', 'reserve', 'resume']) {
    const g = await fixture(), path = productResourcePath((await loadComposedConfig(g.root, g.options)).productLayout, 'policy');
    const resume = revoke !== 'cancel';
    if (resume) await applyRunLifecycle(g.root, command, g.options);
    const actions = ['inspect', 'cancel', 'reserve'];
    await writeFile(path, JSON.stringify(policy(actions, true)));
    const initial = g.state();
    const change = vi.spyOn(RunDecisionApprovalBroker.prototype, 'authorize').mockImplementationOnce(async function (this: RunDecisionApprovalBroker, ...args) {
      const decision = await authorize.apply(this, args);
      expect(publish(path, policy(actions.filter(action => action !== revoke), revoke !== 'resume'))).toBe('published');
      return decision;
    });
    const input = resume ? { schemaVersion: 1, scopeId, runId, commandId: 'resume-selected', expectedRevision: 2, action: 'resume' } : command;
    try {
      const result = await applyRunLifecycle(g.root, input, g.options).then(() => 'committed', error => error.code);
      expect.soft(result, revoke).toBe(revoke === 'resume' ? 'TASK_DECISION_HUMAN_REQUIRED' : 'POLICY_DENIED');
      expect.soft(g.state(), revoke).toEqual(initial);
    } finally { change.mockRestore(); }
  }
  // The control owns the policy lock until the receipt is durable. A cleanup failure cannot undo it.
  for (const lang of ['en', 'tr']) {
    const g = await fixture(), path = productResourcePath((await loadComposedConfig(g.root, g.options)).productLayout, 'policy');
    const open = adapterIndex.openSqliteAttemptStore, warnings: string[] = [];
    const writer = vi.spyOn(adapterIndex, 'openSqliteAttemptStore').mockImplementationOnce(async (...args) => {
      expect(publish(path, policy(['inspect'], false))).toBe('CONFIG_WRITE_LOCKED');
      await writeFile(join(path + '.write-lock', 'retained'), '');
      return open(...args);
    });
    try {
      const result = await applyRunLifecycle(g.root, command, { env: { ...g.options.env, DECKENT_LANG: lang }, onWarning: warning => warnings.push(warning.message) });
      expect(result?.lifecycle).toMatchObject({ commandId: command.commandId, run: { revision: 2 } });
      expect(warnings).toEqual([expect.stringContaining(lang === 'en' ? 'The lock could not be released' : 'Kilit bırakılamadı')]);
      expect(g.state().map(tables => tables[0]![0]!['revision'])).toEqual([2, 1]);
    } finally { writer.mockRestore(); }
  }
  const switchAfterDecision = () => vi.spyOn(RunDecisionApprovalBroker.prototype, 'authorize').mockImplementationOnce(async function (this: RunDecisionApprovalBroker, ...args) {
    const decision = await authorize.apply(this, args);
    await f.configure('attached');
    return decision;
  });
  // The first read is refused for a reason a repair may resolve and the project then points to another healthy installation with the same
  // scope, Run and revision. The SDK keeps its read-only refusal; the real CLI entry (owner 2026-11-27 repair path) stops with the binding
  // change before any write in either installation.
  const relocatedOnce = () => vi.spyOn(FileInstallationIdentityStore.prototype, 'read').mockImplementationOnce(async () => {
    await f.configure('attached');
    throw new InstallationIdentityError('INSTALLATION_IDENTITY_RELOCATED');
  });
  let relocated = relocatedOnce();
  await expect(applyRunLifecycle(f.root, command, f.options)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
  expect(relocated).toHaveBeenCalled();
  relocated.mockRestore();
  expect(f.state()).toEqual(before);
  await f.configure('selected');
  vi.spyOn(process, 'cwd').mockReturnValue(f.root);
  for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
  let output = '';
  const writes = [process.stdout, process.stderr].map(stream => vi.spyOn(stream, 'write').mockImplementation(((text: string) => { output += text; return true; }) as typeof stream.write));
  relocated = relocatedOnce();
  try { expect(await cliMain([...argv, '--command-id', command.commandId, '--expected-revision', '1', '--reason', command.holdReason, '--lang', 'en'])).toBe(1); }
  finally { writes.forEach(write => write.mockRestore()); }
  expect(relocated).toHaveBeenCalled();
  relocated.mockRestore();
  expect(output).toContain(english);
  expect(f.state()).toEqual(before);
  await f.configure('selected');
  // The entry's repaired binding reaches the control: one the control does not find stops the typed hold and the card before any write.
  const repairedElsewhere = { loadInstallationIdentity: async () => ({}), preflightRunControl: async () => 'repaired:elsewhere' };
  const asked = vi.spyOn(cards, 'askCliCard').mockResolvedValue('no');
  for (const [args, tty] of [[[...argv, '--command-id', command.commandId, '--expected-revision', '1', '--reason', command.holdReason], false], [argv, true]] as const) {
    await expect(f.cli([...args], tty, 'en', repairedElsewhere)).resolves.toBe(1);
    expect(f.errors.splice(0).join('')).toContain(english);
    expect(f.state()).toEqual(before);
  }
  expect(asked).not.toHaveBeenCalled();
  asked.mockRestore();
  const sdk = switchAfterDecision();
  await expect(applyRunLifecycle(f.root, command, f.options)).rejects.toMatchObject({ code });
  sdk.mockRestore();
  expect(f.state()).toEqual(before);
  for (const json of [false, true]) {
    await f.configure('selected');
    const broker = switchAfterDecision();
    const flags = ['--command-id', command.commandId, '--expected-revision', '1', '--reason', command.holdReason];
    await expect(f.cli([...argv, ...flags, ...(json ? ['--json'] : [])], false, 'tr')).resolves.toBe(1);
    expect(broker).toHaveBeenCalledOnce();
    broker.mockRestore();
    expect(f.errors.splice(0).join('')).toContain(turkish);
    expect(f.state()).toEqual(before);
  }
  // A short id after a real entry repair resolves only under the repaired binding: a list read while the project points elsewhere stops the
  // call, even when the project points back before the control. Runs, receipts and audit rows stay as they were in both databases (the
  // repair's own scope pin is the accepted cost, so it runs last).
  await f.configure('selected');
  const kept = () => f.state().map(tables => tables.slice(0, 3));
  const rows = kept(), listIds = monitor.inspectSurfaceRunIds;
  relocated = vi.spyOn(FileInstallationIdentityStore.prototype, 'read').mockImplementationOnce(async () => { throw new InstallationIdentityError('INSTALLATION_IDENTITY_RELOCATED'); });
  const listed = vi.spyOn(monitor, 'inspectSurfaceRunIds').mockImplementationOnce(async (...args: Parameters<typeof listIds>) => {
    await f.configure('attached');
    try { return await listIds(...args); } finally { await f.configure('selected'); }
  });
  output = '';
  const captured = [process.stdout, process.stderr].map(stream => vi.spyOn(stream, 'write').mockImplementation(((text: string) => { output += text; return true; }) as typeof stream.write));
  try { expect(await cliMain(['run', 'hold', '--scope', scopeId, '--id', 'run-fix', '--command-id', 'hold-prefix', '--expected-revision', '1', '--reason', 'wait', '--lang', 'en'])).toBe(1); }
  finally { captured.forEach(write => write.mockRestore()); }
  expect(relocated).toHaveBeenCalled();
  expect(listed).toHaveBeenCalledOnce();
  relocated.mockRestore(); listed.mockRestore();
  expect(output).toContain(english);
  expect(kept()).toEqual(rows);
  // The person's card after a real entry repair: a Run absent where the project now points is the binding change, not "not found"; under the
  // repaired binding a Run that is really absent stays RUN_NOT_FOUND. No card is asked and no row changes.
  for (const key of [...(await loadComposedConfig(f.root, f.options)).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  const { issuer, subject } = readLocalOsIdentity();
  for (const data of ['attached', 'selected']) { // the absent Run may be inspected in both installations, so its absence is what is read
    await f.configure(data);
    await writeFile(productResourcePath((await loadComposedConfig(f.root, f.options)).productLayout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'local-control',
      restrictions: [], grants: [{ id: 'run', effect: 'allow', principals: [{ issuer, subject }], scopes: [scopeId], actions: ['inspect', 'cancel'],
        resource: { kind: 'run', ids: [runId, 'no-such-run'] } }] }), { mode: 0o600 });
  }
  for (const elsewhere of [true, false]) {
    await f.configure('selected');
    relocated = vi.spyOn(FileInstallationIdentityStore.prototype, 'read').mockImplementationOnce(async () => { throw new InstallationIdentityError('INSTALLATION_IDENTITY_RELOCATED'); });
    const resolved = vi.spyOn(monitor, 'inspectSurfaceRunIds').mockImplementationOnce(async (...args: Parameters<typeof listIds>) => {
      try { return await listIds(...args); } finally { if (elsewhere) await f.configure('attached'); }
    });
    const asked = vi.spyOn(cards, 'askCliCard').mockResolvedValue('no');
    output = '';
    const screen = Object.assign(new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } }), { isTTY: true });
    const stdio = [vi.spyOn(process, 'stdin', 'get').mockReturnValue(Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.ReadStream),
      vi.spyOn(process, 'stdout', 'get').mockReturnValue(screen as NodeJS.WriteStream), vi.spyOn(process, 'stderr', 'get').mockReturnValue(screen as NodeJS.WriteStream)];
    try { expect(await cliMain(['run', 'hold', '--scope', scopeId, '--id', 'no-such-run', '--lang', 'en'])).not.toBe(0); }
    finally { stdio.forEach(spy => spy.mockRestore()); }
    expect(relocated).toHaveBeenCalled();
    expect(resolved).toHaveBeenCalledOnce();
    expect(asked).not.toHaveBeenCalled();
    relocated.mockRestore(); resolved.mockRestore(); asked.mockRestore();
    if (elsewhere) expect(output).toContain(english);
    else { expect(output).not.toContain(english); expect(output).toContain('no-such-run'); }
    expect(kept()).toEqual(rows);
  }
});
