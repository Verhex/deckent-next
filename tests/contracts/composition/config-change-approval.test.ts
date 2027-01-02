import { terminalApproval } from '../support/terminal-runtime-client.js';
import { configCommand, configPanelPort, terminalConfigWrite } from '#surfaces/core/config/index.js';
import { cachePanelPort } from '#surfaces/core/cli-terminal/index.js';
import { planConfiguredProfileCache } from '#composition/core/model-connect/index.js';
import { anthropicPublishedTariff } from '#adapters/core/provider-anthropic-messages/index.js';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createConfiguredConfigApplication, projectSettingCommand, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { configuredApproval } from '#composition/core/approvals/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { openLocalIntegrityAuthority, withMcpPrincipal } from '#adapters/index.js';
import { AuditApplication, ModelBindingApplication } from '#engine/index.js';
import { approvalSubject, type ApprovalRecord } from '#domain/index.js';
import { resolveGlobalConfigPaths, clearConfigCache, getConfigFieldDefault, prepareProductFile, productResourcePath, resolveProductLayout, SystemTrustedClock } from '#platform/index.js';
import { TARGET_SWAPS, targetSwap } from '../support/target-swap.js';

// T3 L2 CONFIG-APPROVAL (Jev f0214347 + 9181d2be) through the real configured path: the installed policy, the ledger's approval store, the
// one decision path (`configuredApproval`, which the terminal window and /approvals use) and the atomic config writer with its sealed audit.
beforeEach(context => {
  if (process.platform !== 'linux') context.skip('LOCAL_OS_SESSION: deciding needs the Linux live OS session identity (/proc), as the approval suites');
});
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
type Grant = Record<string, unknown>;
async function setup(extra: (principals: unknown) => readonly Grant[] = principals => [
  { id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:max_workers'] } }]) {
  const root = await mkdtemp(join(tmpdir(), 'config-approval-')); roots.push(root);
  const options = { env: { DECKENT_GLOBAL_HOME: join(root, 'global') } };
  await applyPolicyTemplateInstallation(root, 'installation');
  const layout = resolveProductLayout({ projectRoot: root });
  const ledger = await prepareProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']);
  openSqliteLedger(ledger, getConfigFieldDefault('storage').sqlite).close();
  // First-start bootstrap in miniature: the approval integrity key exists before any read of the approval list (decisions only read it).
  await openLocalIntegrityAuthority(layout, getConfigFieldDefault('approvals').keyFile, true);
  const principal = await resolveConfiguredConfigPrincipal(root, 'installation', options);
  const policyPath = productResourcePath(layout, 'policy');
  const writePolicy = async (grants: (principals: unknown) => readonly Grant[]) => {
    const policy = JSON.parse(await readFile(policyPath, 'utf8')) as { grants: Grant[] }, principals = [{ issuer: principal.issuer, subject: principal.subject }];
    policy.grants = [...policy.grants.filter(grant => !String(grant['id']).startsWith('company-') && grant['id'] !== 'test-approvals'), ...grants(principals),
      { id: 'test-approvals', effect: 'allow', actions: ['inspect', 'decide'], scopes: ['installation'], principals, resource: { kind: 'approval', ids: 'all' } }];
    await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); clearConfigCache();
  };
  await writePolicy(extra);
  // alpha.55.1: the owner of these cases is the person at a terminal (the witness attests); the MCP actor is refused by its channel regardless.
  const app = createConfiguredConfigApplication(root, options, undefined, { attest: async () => true }), path = join(root, '.deckent/config.json');
  const audits = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return db.prepare('SELECT record FROM audit_events ORDER BY rowid').all()
    .map(row => JSON.parse(String(row['record'])) as { event: { subject: Record<string, unknown> } }); } finally { db.close(); } };
  const assurance = async (rule: Record<string, unknown> | null) => {
    const policy = JSON.parse(await readFile(policyPath, 'utf8')) as { approvalAssurance?: Record<string, unknown>[] };
    policy.approvalAssurance = [...(policy.approvalAssurance ?? []).filter(item => item['id'] !== 'company-config-assurance'), ...(rule ? [rule] : [])];
    await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); clearConfigCache();
  };
  const auditCount = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return Number(db.prepare("SELECT count(*) AS n FROM audit_events WHERE kind <> 'approval-assurance-registration'").get() /* D1 inventory events precede each composed decision */!['n']); } finally { db.close(); } };
  const list = async () => await configuredApproval(root, 'list', { schemaVersion: 1, scopeId: 'installation', afterId: null, limit: 50 }, options) as ApprovalRecord[];
  const decide = (approvalId: string, decision: 'allow' | 'deny', commandId: string) => terminalApproval(root, 'decide', { schemaVersion: 1, scopeId: 'installation', approvalId,
    commandId, expectedRevision: 0, decision, reason: decision === 'allow' ? 'Allowed in the terminal' : 'Denied in the terminal', channel: 'local-terminal-card' }, options);
  const command = { principal, scopeId: 'installation', layer: 'project' as const };
  return { root, options, app, path, command, auditCount, audits, assurance, list, decide, writePolicy };
}
const bytesOf = async (path: string) => { try { return await readFile(path, 'utf8'); } catch { return null; } };

describe('resuming a project setting', () => {
  async function pastWindow(decision: 'unanswered' | 'allow' | 'deny') {
    const f = await setup(), { scopeId } = f.command, keyPath = 'max_workers', base = 'setup-workers';
    const submit = (commandId: string) => f.app.submit('set', { ...f.command, keyPath, value: 2, commandId });
    const first = await submit(base);
    if (first.status !== 'approval-pending') throw Error('expected pending');
    if (decision !== 'unanswered') await f.decide(first.approval.approvalId, decision, 'first-decision');
    const context = await loadConfiguredScopeContext(f.root, scopeId, f.options, 'read');
    const command = () => projectSettingCommand(context, scopeId, keyPath, base);
    const now = first.approval.expiresAt + context.config.approvals.requestTtlMs;
    const clock = vi.spyOn(SystemTrustedClock.prototype, 'sample').mockReturnValue({ wallMs: now, monotonicMs: now });
    onTestFinished(() => { clock.mockRestore(); });
    return { ...f, first, command, submit, resume: async () => submit(await command()), before: await bytesOf(f.path) };
  }

  it.each(['unanswered', 'allow'] as const)('opens one fresh card for simultaneous submissions after unused expiry (%s)', async decision => {
    const f = await pastWindow(decision);
    // Both callers choose a command before either opens the replacement.
    const commands = await Promise.all([f.command(), f.command()]);
    const results = await Promise.allSettled(commands.map(f.submit));
    const [second, concurrent] = results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    if (second?.status !== 'approval-pending') throw Error('expected replacement');
    expect(second.commandId).not.toBe(f.first.commandId);
    expect(second.approval.approvalId).not.toBe(f.first.approval.approvalId);
    expect(concurrent).toEqual(second);
    expect(await f.resume()).toEqual(second);
    expect(await f.list()).toHaveLength(2);
    expect(await bytesOf(f.path)).toBe(f.before);
    await f.decide(second.approval.approvalId, 'allow', 'allow-second');
    expect(await f.resume()).toMatchObject({ status: 'applied', approvalId: second.approval.approvalId });
    expect(f.audits().filter(row => row.event.subject['kind'] === 'config-change')).toMatchObject([
      { event: { subject: { approvalId: second.approval.approvalId, commandId: second.commandId } } },
    ]);
  });

  it('keeps a denial final even after the window closes', async () => {
    const f = await pastWindow('deny');
    await expect(f.resume()).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
    expect(await f.list()).toHaveLength(1);
    expect(await bytesOf(f.path)).toBe(f.before);
  });

  it('stops before opening a replacement if the expired approval’s audit cannot be read', async () => {
    const f = await pastWindow('allow');
    const spy = vi.spyOn(AuditApplication.prototype, 'listKind').mockImplementationOnce(() => { throw Error('audit unavailable'); });
    try { await expect(f.resume()).rejects.toThrow('audit unavailable'); } finally { spy.mockRestore(); }
    expect(await f.list()).toHaveLength(1);
    expect(await bytesOf(f.path)).toBe(f.before);
  });
});

describe('config-change approval: one use per decision', () => {
  it('F6: repeated CLI writes share only the same pending card and its exact continuation', async () => {
    const f = await setup(), before = await bytesOf(f.path);
    const ask = async (value: string, ...flags: string[]) => {
      let output = '';
      await configCommand(['config', 'set', 'max_workers', value, '--scope', 'installation', '--json', ...flags],
        { root: f.root, env: f.options.env, configApplication: createConfiguredConfigApplication, resolveConfigPrincipal: resolveConfiguredConfigPrincipal,
          stdout: { write: (text: string) => { output += text; } } });
      return JSON.parse(output);
    };
    const first = await ask('2'), other = await ask('3');
    expect(first.status).toBe('approval-pending');
    expect(other.approval.approvalId).not.toBe(first.approval.approvalId);
    expect(await ask('2')).toEqual(first);
    expect(await f.list()).toHaveLength(2);
    await f.decide(first.approval.approvalId, 'allow', 'allow-cli');
    expect(await bytesOf(f.path)).toBe(before);
    const fresh = await ask('2');
    expect(fresh.approval.approvalId).not.toBe(first.approval.approvalId);
    expect(await ask('2')).toEqual(fresh);
    expect(await bytesOf(f.path)).toBe(before);
    const explicit = await ask('2', '--command-id', 'different-request');
    expect(explicit.approval.approvalId).not.toBe(first.approval.approvalId);
    expect(await ask('2', '--command-id', first.commandId, '--expect', first.expect ?? 'absent')).toMatchObject({ approvalId: first.approval.approvalId });
  });

  it('refuses a spent approval after a byte-for-byte restore, even with a newer request under the same command prefix', async () => {
    const f = await setup(), input = { ...f.command, commandId: 'same-command', keyPath: 'max_workers', value: 2 };
    await f.app.set({ ...f.command, commandId: 'seed', keyPath: 'language', value: 'en' });
    const original = await readFile(f.path), pending = await f.app.submit('set', input);
    if (pending.status !== 'approval-pending') throw Error('expected pending');
    await f.decide(pending.approval.approvalId, 'allow', 'approve');
    expect(await f.app.submit('set', input)).toMatchObject({ status: 'applied', approvalId: pending.approval.approvalId });
    const count = f.auditCount();
    await writeFile(f.path, original); clearConfigCache();
    const app = createConfiguredConfigApplication(f.root, f.options, undefined, { attest: async () => true });
    const next = await app.submit('set', { ...input, commandId: 'same-command-new' });
    if (next.status !== 'approval-pending') throw Error('expected new approval');
    await expect(app.submit('set', input)).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_USED' });
    const repeat = (lang: string) => promisify(execFile)(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'),
      'config', 'set', 'max_workers', '2', '--scope', input.scopeId, '--command-id', input.commandId, '--expect', pending.expect!, '--lang', lang],
    { cwd: f.root, env: { ...f.options.env, HOME: f.root, NO_COLOR: '1', PATH: process.env.PATH }, timeout: 10_000 });
    await expect(repeat('en')).rejects.toMatchObject({ code: 78, stderr: expect.stringMatching(/already been used.*new command/u) });
    await expect(repeat('tr')).rejects.toMatchObject({ code: 78, stderr: expect.stringMatching(/zaten kullanıldı.*yeni bir komutla yeniden isteyin/u) });
    expect(await readFile(f.path)).toEqual(original); expect(f.auditCount()).toBe(count);
    await f.decide(next.approval.approvalId, 'allow', 'approve-new');
    expect(await app.submit('set', { ...input, commandId: next.commandId })).toMatchObject({ status: 'applied', approvalId: next.approval.approvalId });
  });

  it('an unreadable usage record cannot authorize publication or consume a fresh approval', async () => {
    const f = await setup(), input = { ...f.command, commandId: 'audit-read', keyPath: 'max_workers', value: 2 };
    const before = await bytesOf(f.path), pending = await f.app.submit('set', input);
    if (pending.status !== 'approval-pending') throw Error('expected pending');
    await f.decide(pending.approval.approvalId, 'allow', 'approve');
    const count = f.auditCount(), spy = vi.spyOn(AuditApplication.prototype, 'listKind').mockImplementationOnce(() => { throw Error('audit unavailable'); });
    try { await expect(f.app.submit('set', input)).rejects.toThrow('audit unavailable'); } finally { spy.mockRestore(); }
    expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(count);
    expect(await f.app.submit('set', input)).toMatchObject({ status: 'applied', approvalId: pending.approval.approvalId });
  });

  it('cancellation after the sealed intent leaves the file untouched and the approval spent', async () => {
    const f = await setup(), input = { ...f.command, keyPath: 'max_workers', value: 2, commandId: 'cancel' };
    const before = await bytesOf(f.path), pending = await f.app.submit('set', input);
    if (pending.status !== 'approval-pending') throw Error('expected pending');
    await f.decide(pending.approval.approvalId, 'allow', 'approve');
    const controller = new AbortController(), record = AuditApplication.prototype.record;
    const app = createConfiguredConfigApplication(f.root, { ...f.options, signal: controller.signal }, undefined, { attest: async () => true });
    const spy = vi.spyOn(AuditApplication.prototype, 'record').mockImplementation(function (this: AuditApplication, event) {
      const saved = record.call(this, event);
      if (saved.event.subject.kind === 'config-change') controller.abort();
      return saved;
    });
    try { await expect(app.submit('set', input)).rejects.toMatchObject({ name: 'AbortError' }); } finally { spy.mockRestore(); }
    expect(await bytesOf(f.path)).toBe(before);
    expect(f.audits().at(-1)!.event.subject).toMatchObject({ approvalId: pending.approval.approvalId });
    await expect(f.app.submit('set', input)).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_USED' });
    expect(await bytesOf(f.path)).toBe(before);
  });

  it('replays an approved byte-identical unset without a second audit, replacement or backup', async () => {
    const f = await setup(), input = { ...f.command, commandId: 'unset-absent', keyPath: 'max_workers' };
    await f.app.set({ ...f.command, commandId: 'seed', keyPath: 'language', value: 'en' });
    const pending = await f.app.submit('unset', input);
    if (pending.status !== 'approval-pending') throw Error('expected pending');
    await f.decide(pending.approval.approvalId, 'allow', 'approve');
    expect(await f.app.submit('unset', input)).toMatchObject({ status: 'applied', result: { afterDigest: pending.expect } });
    const count = f.auditCount();
    expect(await f.app.submit('unset', input)).toMatchObject({ status: 'applied', approvalId: pending.approval.approvalId,
      result: { beforeDigest: pending.expect, afterDigest: pending.expect, backupPath: null } });
    expect(f.auditCount()).toBe(count);
  });
});

describe('config-change approval: request, decision, apply', () => {
  it('masks a known name in both copies of the stored policy approval before any display cut', async () => {
    const keyPath = 'cli.agentEnvironment', secret = ['FICTIONAL', 'MARKER'].join('_');
    const f = await setup(principals => [{ id: 'company-marker', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals,
      resource: { kind: 'config', ids: ['project:' + keyPath] } }]);
    await mkdir(f.options.env.DECKENT_GLOBAL_HOME, { recursive: true });
    await writeFile(join(f.options.env.DECKENT_GLOBAL_HOME, 'config.json'), JSON.stringify({ projectName: '$DECK:TEST_MARKER' }));
    const app = createConfiguredConfigApplication(f.root, { ...f.options, secretResolver: async () => secret }, undefined, { attest: async () => true });
    const pending = await app.submit('set', { ...f.command, commandId: 'marker', keyPath, value: [secret] });
    expect(pending.status).toBe('approval-pending');
    const stored = await f.list();
    expect.soft(JSON.stringify([pending, stored])).not.toContain(secret);
    expect(stored[0]?.request.summary).toContain('‹secret:TEST_MARKER›');
  });
  it('opens a pending config-change approval and writes nothing; the window/approvals record says what changes; an allow applies the same command once, audited', async () => {
    const f = await setup();
    await f.app.set({ ...f.command, commandId: 'seed', keyPath: 'language', value: 'en' }); // an allowed key writes directly, as before
    const before = await bytesOf(f.path), audits = f.auditCount();
    const pending = await f.app.submit('set', { ...f.command, commandId: 'cmd-1', keyPath: 'max_workers', value: 2 });
    expect(pending).toMatchObject({ status: 'approval-pending', commandId: 'cmd-1', keyPath: 'max_workers', layer: 'project', approval: { revision: 0 } });
    if (pending.status !== 'approval-pending') throw new Error('expected pending');
    expect(pending.approval.summary).toBe('Setting will change: max_workers auto → 2 (project)');
    expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits);
    // Visible where every approval is decided: the same list the terminal's /approvals and the approval window read.
    const [record] = (await f.list()).filter(item => approvalSubject(item.request).kind === 'config-change');
    expect(record!.request.approvalId).toBe(pending.approval.approvalId);
    expect(approvalSubject(record!.request)).toMatchObject({ kind: 'config-change', commandId: 'cmd-1', action: 'set', layer: 'project', keyPath: 'max_workers',
      before: '"auto"', after: '2', expectDigest: pending.expect, ruleId: 'company-config-approval' });
    // Asking again before a decision is the same request (no second card).
    expect(await f.app.submit('set', { ...f.command, commandId: 'cmd-1', keyPath: 'max_workers', value: 2, expect: pending.expect })).toEqual(pending);
    await f.decide(pending.approval.approvalId, 'allow', 'decide-1');
    const applied = await f.app.submit('set', { ...f.command, commandId: 'cmd-1', keyPath: 'max_workers', value: 2, expect: pending.expect });
    expect(applied).toMatchObject({ status: 'applied', approvalId: pending.approval.approvalId, result: { keyPath: 'max_workers', layer: 'project', beforeDigest: pending.expect } });
    expect(JSON.parse((await bytesOf(f.path))!).max_workers).toBe(2); expect(f.auditCount()).toBe(audits + 1);
    // Lead 2026-10-07 (karar 3): the applied write's audit record names the approval it consumed, next to its command id; a write
    // that needed no approval keeps the earlier shape (no approvalId member at all).
    const written = f.audits().map(item => item.event.subject).filter(subject => subject['kind'] === 'config-change');
    expect(written.at(-1)).toMatchObject({ action: 'set', keyPath: 'max_workers', commandId: 'cmd-1', approvalId: pending.approval.approvalId, beforeDigest: pending.expect });
    expect(written.find(subject => subject['commandId'] === 'seed')).not.toHaveProperty('approvalId');
    // Single use: the layer moved, so the same command never applies twice (typed, nothing written).
    const after = await bytesOf(f.path);
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-1', keyPath: 'max_workers', value: 2, expect: pending.expect })).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_STALE' });
    // Without --expect the same command id previews the new layer: another change, another request — never the old allow.
    expect(await f.app.submit('set', { ...f.command, commandId: 'cmd-1', keyPath: 'max_workers', value: 2 })).toMatchObject({ status: 'approval-pending' });
    expect(await bytesOf(f.path)).toBe(after); expect(f.auditCount()).toBe(audits + 1);
    // BS-B7: all four config limits narrow, with no extra effect owner or approval bypass.
    const beforeLimits = await bytesOf(f.path);
    for (const [keyPath, value] of [['beuser.limits.maxWallMs', 3600001], ['beuser.limits.maxReruns', 3], ['beuser.limits.maxSteps', 243], ['beuser.limits.maxCost', 3.01],
      ['beuser.limits', { maxCost: 3.01 }], ['beuser', { limits: { maxSteps: 243 } }]] as const) {
      await expect(f.app.submit('set', { ...f.command, commandId: `raise-${keyPath}`, keyPath, value })).rejects.toMatchObject({ code: 'CONFIG_VALIDATION', message: expect.stringContaining('Config only narrows') });
      expect(await bytesOf(f.path)).toBe(beforeLimits);
    }
    await f.app.submit('set', { ...f.command, commandId: 'narrow-allow', keyPath: 'beuser.limits', value: { maxWallMs: 900000, maxReruns: 1, maxSteps: 120, maxCost: 1 } });
    expect(JSON.parse((await bytesOf(f.path))!).beuser.limits).toEqual({ maxWallMs: 900000, maxReruns: 1, maxSteps: 120, maxCost: 1 });
    await f.writePolicy(principals => [{ id: 'company-limits-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:beuser.limits.maxSteps'] } }]);
    const held = await f.app.submit('set', { ...f.command, commandId: 'narrow-card', keyPath: 'beuser.limits.maxSteps', value: 60 });
    expect(held.status).toBe('approval-pending'); if (held.status !== 'approval-pending') throw new Error('expected person card');
    expect(JSON.parse((await bytesOf(f.path))!).beuser.limits.maxSteps).toBe(120);
    expect(approvalSubject((await f.list()).find(row => row.request.approvalId === held.approval.approvalId)!.request)).toMatchObject({ keyPath: 'beuser.limits.maxSteps', before: '120', after: '60' });
    await f.decide(held.approval.approvalId, 'allow', 'allow-narrow-card');
    expect(await f.app.submit('set', { ...f.command, commandId: 'narrow-card', keyPath: 'beuser.limits.maxSteps', value: 60, expect: held.expect })).toMatchObject({ status: 'applied' });
    expect(JSON.parse((await bytesOf(f.path))!).beuser.limits.maxSteps).toBe(60);
    await f.writePolicy(principals => [{ id: 'company-limits-deny', effect: 'deny', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:beuser.limits.maxSteps'] } }]);
    const deniedBytes = await bytesOf(f.path);
    await expect(f.app.submit('set', { ...f.command, commandId: 'narrow-deny', keyPath: 'beuser.limits.maxSteps', value: 30 })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await bytesOf(f.path)).toBe(deniedBytes);
  });

  it('unset is approval-held the same way (after = removed, no value digest)', async () => {
    const f = await setup(() => []); await f.app.set({ ...f.command, commandId: 'seed', keyPath: 'max_workers', value: 3 });
    await f.writePolicy(principals => [{ id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:max_workers'] } }]);
    const pending = await f.app.submit('unset', { ...f.command, commandId: 'cmd-unset', keyPath: 'max_workers' });
    if (pending.status !== 'approval-pending') throw new Error('expected pending');
    expect(pending.approval.summary).toBe("Setting will be removed: max_workers 3 → the next layer's value (project)");
    const [record] = (await f.list()).filter(item => approvalSubject(item.request).kind === 'config-change');
    expect(approvalSubject(record!.request)).toMatchObject({ action: 'unset', before: '3', after: null, valueDigest: null });
    await f.decide(pending.approval.approvalId, 'allow', 'decide-unset');
    expect(await f.app.submit('unset', { ...f.command, commandId: 'cmd-unset', keyPath: 'max_workers', expect: pending.expect })).toMatchObject({ status: 'applied' });
    expect(JSON.parse((await bytesOf(f.path))!).max_workers).toBeUndefined();
    // K3: an index of the floored marker list: the card's before is the written layer's own element, and an index unset says what really goes.
    const installed = resolveGlobalConfigPaths(f.options.env).platformPath; await mkdir(dirname(installed), { recursive: true });
    await writeFile(installed, JSON.stringify({ cli: { agentEnvironment: ['AI_AGENT'] } }));
    await writeFile(f.path, JSON.stringify({ ...JSON.parse((await bytesOf(f.path))!), cli: { agentEnvironment: ['MY_AGENT', 'B_AGENT'] } })); clearConfigCache();
    await f.writePolicy(principals => [{ id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:cli.agentEnvironment.0'] } }]);
    const entry = await f.app.submit('set', { ...f.command, commandId: 'cmd-entry', keyPath: 'cli.agentEnvironment.0', value: 'NEW_AGENT' });
    const removal = await f.app.submit('unset', { ...f.command, commandId: 'cmd-entry-unset', keyPath: 'cli.agentEnvironment.0' });
    if (entry.status !== 'approval-pending' || removal.status !== 'approval-pending') throw new Error('expected pending');
    expect(entry.approval.summary).toBe('Setting will change: cli.agentEnvironment.0 MY_AGENT → NEW_AGENT (project)');
    expect(removal.approval.summary).toBe('List entry will be removed: cli.agentEnvironment.0 MY_AGENT (project); the entries after it move up one place');
    // K3: a layer that never wrote the list: the planner changes nothing, so the card says there is no such entry instead of promising a removal.
    const withoutList = JSON.parse((await bytesOf(f.path))!) as Record<string, unknown>; delete withoutList['cli'];
    await writeFile(f.path, JSON.stringify(withoutList)); clearConfigCache();
    const absent = await f.app.submit('unset', { ...f.command, commandId: 'cmd-entry-absent', keyPath: 'cli.agentEnvironment.0' });
    if (absent.status !== 'approval-pending') throw new Error('expected pending');
    expect(absent.approval.summary).toBe('No list entry to remove: cli.agentEnvironment.0 is not in this layer (project); the setting stays unchanged');
    // K3: an existing JSON `null` element is a real entry of the layer's array (the planner removes it, and the default markers then drop out of an
    // installation list that becomes a valid []): the card says it is removed and names the markers that stop applying with the list left empty, as of this request.
    await writeFile(installed, JSON.stringify({ cli: { agentEnvironment: [null] } }));
    await writeFile(f.path, JSON.stringify({ ...withoutList, cli: { agentEnvironment: [] } })); clearConfigCache();
    await f.writePolicy(principals => [{ id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: 'all', principals, resource: { kind: 'config', ids: ['global:cli.agentEnvironment.0'] } }]);
    const nullEntry = await f.app.submit('unset', { ...f.command, layer: 'global', commandId: 'cmd-entry-null', keyPath: 'cli.agentEnvironment.0' });
    if (nullEntry.status !== 'approval-pending') throw new Error('expected pending');
    expect(nullEntry.approval.summary).toBe('List entry will be removed: cli.agentEnvironment.0 null (global); the list in this layer is then empty. Which AI agent markers still apply depends on the other layer\'s list when the change is applied; with that list as it was when this request was made, these stop applying: CLAUDECODE, AI_AGENT, CODEX_SANDBOX, CODEX_THREAD_ID, CURSOR_AGENT, GEMINI_CLI');
    // K3: the terminal write's notice after an allowed index unset in a project without the list (a hand-written file) removes nothing, and says so.
    await writeFile(installed, JSON.stringify({ cli: { agentEnvironment: ['AI_AGENT'] } }));
    await writeFile(f.path, JSON.stringify({ ...withoutList, terminal: { scopeId: 'installation' } })); clearConfigCache();
    const terminal = { root: f.root, env: f.options.env, stdin: { isTTY: true }, stdout: { isTTY: true, write: () => true }, configApplication: () => f.app, resolveConfigPrincipal: async () => f.command.principal };
    expect((await terminalConfigWrite(f.root, { action: 'unset', keyPath: 'cli.agentEnvironment.0' }, terminal, f.options, 'en')).lines[0]).toMatch(/^No list entry removed: cli\.agentEnvironment\.0 was not in project;/u);
    // K3: the names that stop applying are masked like the card's before (a marker name can look like a credential).
    await writeFile(f.path, JSON.stringify({ ...withoutList, cli: { agentEnvironment: ['AKIAABCDEFGHIJKLMNOP'] } })); clearConfigCache();
    await f.writePolicy(principals => [{ id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: 'all', principals, resource: { kind: 'config', ids: ['project:cli.agentEnvironment.0'] } }]);
    const masked = await f.app.submit('unset', { ...f.command, commandId: 'cmd-entry-masked', keyPath: 'cli.agentEnvironment.0' });
    expect(masked.status === 'approval-pending' && masked.approval.summary).toBe('List entry will be removed: cli.agentEnvironment.0 [REDACTED] (project); the list in this layer is then empty. Which AI agent markers still apply depends on the other layer\'s list when the change is applied; with that list as it was when this request was made, these stop applying: [REDACTED]');
    // K3: one file for both layers is read once, as the installation layer: removing its last entry names the markers that drop out.
    const oneFile = createConfiguredConfigApplication(f.root, { env: { DECKENT_GLOBAL_HOME: dirname(f.path) } }, undefined, { attest: async () => true });
    await writeFile(f.path, JSON.stringify({ ...withoutList, cli: { agentEnvironment: ['X_AGENT'] } })); clearConfigCache();
    await f.writePolicy(principals => [{ id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: 'all', principals, resource: { kind: 'config', ids: ['global:cli.agentEnvironment.0'] } }]);
    const shared = await oneFile.submit('unset', { ...f.command, layer: 'global', commandId: 'cmd-entry-shared', keyPath: 'cli.agentEnvironment.0' });
    expect(shared.status === 'approval-pending' && shared.approval.summary).toBe('List entry will be removed: cli.agentEnvironment.0 X_AGENT (global); the list in this layer is then empty, so these AI agent markers stop applying: X_AGENT');
    // K3: with two files the approval binds only the written one, so emptying its list promises no effect: the other layer may change before the write.
    await writeFile(installed, JSON.stringify({ cli: { agentEnvironment: ['X_AGENT'] } }));
    await writeFile(f.path, JSON.stringify({ ...withoutList, cli: { agentEnvironment: ['X_AGENT'] } })); clearConfigCache();
    await f.writePolicy(principals => [{ id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: 'all', principals, resource: { kind: 'config', ids: ['project:cli.agentEnvironment.0'] } }]);
    const both = await f.app.submit('unset', { ...f.command, commandId: 'cmd-entry-both', keyPath: 'cli.agentEnvironment.0' });
    expect(both.status === 'approval-pending' && both.approval.summary).toBe('List entry will be removed: cli.agentEnvironment.0 X_AGENT (project); the list in this layer is then empty. Which AI agent markers still apply depends on the other layer\'s list when the change is applied; with that list as it was when this request was made, these stop applying: none');
    await writeFile(f.path, JSON.stringify({ ...withoutList, language: 'tr', cli: { agentEnvironment: ['X_AGENT'] } })); clearConfigCache();
    const bothTr = await f.app.submit('unset', { ...f.command, commandId: 'cmd-entry-both-tr', keyPath: 'cli.agentEnvironment.0' });
    expect(bothTr.status === 'approval-pending' && bothTr.approval.summary).toBe('liste öğesi kaldırılacak: cli.agentEnvironment.0 X_AGENT (proje); bu katmandaki liste boşalır. Hangi AI ajan işaretlerinin uygulanacağı, değişiklik uygulandığında diğer katmandaki listeye bağlıdır; bu istek oluşturulduğundaki haliyle o listeye göre uygulanmayacak işaretler: yok');
  });
});

describe('config permissions read for the /config window (T3 L4)', () => {
  it('one policy read says allow, require-approval (with its rule) and deny per key and layer; secrets are refused; nothing is written or audited', async () => {
    const f = await setup(principals => [
      { id: 'company-config-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:max_workers'] } },
      { id: 'company-config-deny', effect: 'deny', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:language'] } }]);
    const before = await bytesOf(f.path), audits = f.auditCount();
    const read = await f.app.permissions({ principal: f.command.principal, scopeId: 'installation', keys: ['max_workers', 'language', 'terminal.theme', 'secrets.token'], layers: ['project'] });
    expect(read).toEqual([
      { keyPath: 'max_workers', layer: 'project', decision: 'require-approval', ruleId: 'company-config-approval' },
      { keyPath: 'language', layer: 'project', decision: 'deny', ruleId: 'company-config-deny' },
      { keyPath: 'terminal.theme', layer: 'project', decision: 'allow', ruleId: expect.any(String) },
      { keyPath: 'secrets.token', layer: 'project', decision: 'refused', ruleId: null }]);
    // The same decisions the write meets: the denied key is refused, the approval-held one opens a card instead of writing.
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-deny', keyPath: 'language', value: 'tr' })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits);
  });
});

describe('config-change approval: negative paths (nothing is written)', () => {
  it('no policy permission: POLICY_DENIED before any card; the secrets section is refused before policy', async () => {
    const f = await setup(principals => [{ id: 'company-config-deny', effect: 'deny', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:max_workers'] } }]);
    const before = await bytesOf(f.path), audits = f.auditCount();
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-d', keyPath: 'max_workers', value: 2 })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-s', keyPath: 'secrets.backend', value: 'should-never-print' })).rejects.toMatchObject({ code: 'CONFIG_SECRET_SECTION_REFUSED' });
    // Another principal (not the verified one) is refused whatever the policy says.
    await expect(f.app.submit('set', { ...f.command, principal: { ...f.command.principal, subject: 'other' }, commandId: 'cmd-o', keyPath: 'max_workers', value: 2 })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits); expect(await f.list()).toEqual([]);
  });

  it('a denied approval is a typed refusal on resubmission; an invalid value never opens a card', async () => {
    const f = await setup(), before = await bytesOf(f.path);
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-bad', keyPath: 'max_workers', value: -1 })).rejects.toThrow();
    expect(await f.list()).toEqual([]);
    const pending = await f.app.submit('set', { ...f.command, commandId: 'cmd-deny', keyPath: 'max_workers', value: 2 });
    if (pending.status !== 'approval-pending') throw new Error('expected pending');
    await f.decide(pending.approval.approvalId, 'deny', 'decide-deny');
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-deny', keyPath: 'max_workers', value: 2, expect: pending.expect })).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
    expect(await bytesOf(f.path)).toBe(before);
  });

  it('expiry: a request not decided within approvals.requestTtlMs writes nothing; the resubmission is APPROVAL_EXPIRED', async () => {
    let now = 10_000;
    const clock = vi.spyOn(SystemTrustedClock.prototype, 'sample').mockImplementation(() => ({ wallMs: now, monotonicMs: now }));
    try {
      const f = await setup();
      await f.app.set({ ...f.command, commandId: 'seed-ttl', keyPath: 'approvals.requestTtlMs', value: 50 }); // an allowed key: a short request lifetime
      const pending = await f.app.submit('set', { ...f.command, commandId: 'cmd-ttl', keyPath: 'max_workers', value: 2 });
      if (pending.status !== 'approval-pending') throw new Error('expected pending');
      const request = (await f.list()).find(item => item.request.approvalId === pending.approval.approvalId)!.request;
      expect(request.expiresAt - request.createdAt).toBe(50);
      const before = await bytesOf(f.path), audits = f.auditCount();
      now += 51; // Cross the exact expiry using the same trusted clock for request and revalidation.
      await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-ttl', keyPath: 'max_workers', value: 2, expect: pending.expect })).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
      expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits);
      const [record] = (await f.list()).filter(item => approvalSubject(item.request).kind === 'config-change');
      expect(record!.status).toBe('expired');
    } finally { clock.mockRestore(); }
  });

  it('a raised assurance (policy approvalAssurance on config-change) must be met: a peer-session allow is refused, the request stays pending, nothing is written', async () => {
    const f = await setup();
    await f.assurance({ id: 'company-config-assurance', scopes: 'all', subject: 'config-change', minimum: 'turn-bound' });
    const before = await bytesOf(f.path), audits = f.auditCount();
    const pending = await f.app.submit('set', { ...f.command, commandId: 'cmd-assure', keyPath: 'max_workers', value: 2 });
    if (pending.status !== 'approval-pending') throw new Error('expected pending');
    const [record] = (await f.list()).filter(item => approvalSubject(item.request).kind === 'config-change');
    expect(record!.request).toMatchObject({ facts: { requiredAssurance: 'turn-bound' } });
    // The decider here is a session peer (no turn-bound capability): below the raised minimum, the allow is refused at decision time.
    await expect(f.decide(pending.approval.approvalId, 'allow', 'decide-assure')).rejects.toMatchObject({ code: 'APPROVAL_ASSURANCE_INSUFFICIENT' });
    expect((await f.list()).find(item => item.request.approvalId === pending.approval.approvalId)!.status).toBe('pending');
    expect(await f.app.submit('set', { ...f.command, commandId: 'cmd-assure', keyPath: 'max_workers', value: 2, expect: pending.expect })).toMatchObject({ status: 'approval-pending' });
    expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits);
    // The same rule on another subject kind leaves config approvals at Core's minimum: a peer-session allow then applies.
    await f.assurance({ id: 'company-config-assurance', scopes: 'all', subject: 'operation', minimum: 'turn-bound' });
    const other = await f.app.submit('set', { ...f.command, commandId: 'cmd-peer', keyPath: 'max_workers', value: 3 });
    if (other.status !== 'approval-pending') throw new Error('expected pending');
    await f.decide(other.approval.approvalId, 'allow', 'decide-peer');
    expect(await f.app.submit('set', { ...f.command, commandId: 'cmd-peer', keyPath: 'max_workers', value: 3, expect: other.expect })).toMatchObject({ status: 'applied' });
  });

  it('digest race: the layer changed after the preview — the allowed change is not applied (CONFIG_APPROVAL_STALE), the other writer’s bytes stay', async () => {
    const f = await setup();
    const pending = await f.app.submit('set', { ...f.command, commandId: 'cmd-race', keyPath: 'max_workers', value: 2 });
    if (pending.status !== 'approval-pending') throw new Error('expected pending');
    await f.decide(pending.approval.approvalId, 'allow', 'decide-race');
    await writeFile(f.path, `${JSON.stringify({ schema_version: 4, language: 'tr' })}\n`); const changed = await bytesOf(f.path), audits = f.auditCount();
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-race', keyPath: 'max_workers', value: 2, expect: pending.expect })).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_STALE' });
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-race', keyPath: 'max_workers', value: 2 })).resolves.toMatchObject({ status: 'approval-pending' });
    expect(await bytesOf(f.path)).toBe(changed); expect(f.auditCount()).toBe(audits);
  });

  it('policy is checked again at apply: a deny after the allow refuses the write', async () => {
    const f = await setup(), before = await bytesOf(f.path);
    const pending = await f.app.submit('set', { ...f.command, commandId: 'cmd-p', keyPath: 'max_workers', value: 2 });
    if (pending.status !== 'approval-pending') throw new Error('expected pending');
    await f.decide(pending.approval.approvalId, 'allow', 'decide-p');
    await f.writePolicy(principals => [{ id: 'company-config-deny', effect: 'deny', actions: ['write'], scopes: ['installation'], principals, resource: { kind: 'config', ids: ['project:max_workers'] } }]);
    await expect(f.app.submit('set', { ...f.command, commandId: 'cmd-p', keyPath: 'max_workers', value: 2, expect: pending.expect })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await bytesOf(f.path)).toBe(before);
  });

  it('a mode-eligible rule is still held for a human: no permission mode (full-auto, full-access) lowers a config approval', async () => {
    const f = await setup(principals => [{ id: 'company-config-approval', effect: 'require-approval', modeEligible: true, actions: ['write'], scopes: ['installation'], principals,
      resource: { kind: 'config', ids: ['project:max_workers'] } }]);
    const before = await bytesOf(f.path);
    expect(await f.app.submit('set', { ...f.command, commandId: 'cmd-mode', keyPath: 'max_workers', value: 2 })).toMatchObject({ status: 'approval-pending' });
    expect(await bytesOf(f.path)).toBe(before);
  });

  it('the allow-only paths keep their contract: set/unset (toolchain refresh) still refuse require-approval as POLICY_APPROVAL_UNSUPPORTED', async () => {
    const f = await setup(), before = await bytesOf(f.path);
    await expect(f.app.set({ ...f.command, commandId: 'cmd-legacy', keyPath: 'max_workers', value: 2 })).rejects.toMatchObject({ code: 'POLICY_APPROVAL_UNSUPPORTED' });
    expect(await bytesOf(f.path)).toBe(before); expect(await f.list()).toEqual([]);
    expect((await readdir(join(f.root, '.deckent'))).filter(name => name.includes('.bak.'))).toHaveLength(0);
  });
});


describe('CS-1 selection through the real governed panel port', () => {
  it('the picked value waits for approval, resubmits the same command after allow, and writes one sealed audit event', async () => {
    const f = await setup();
    await f.app.set({ ...f.command, commandId: 'seed-scope', keyPath: 'terminal.scopeId', value: 'installation' });
    const port = configPanelPort(f.root, { configApplication: createConfiguredConfigApplication, resolveConfigPrincipal: resolveConfiguredConfigPrincipal }, f.options, 'en');
    const view = await port.inspect(), workers = view.fields.find(field => field.key === 'max_workers')!;
    expect(workers.free).toBe(false); expect(workers.choices.some(choice => choice.value === 'auto')).toBe(true);
    expect(workers.locks.project.note).toContain('approval');
    const picked = workers.choices.find(choice => choice.value === 2)!;
    const before = await bytesOf(f.path), audits = f.auditCount();
    const request = { action: 'set' as const, keyPath: workers.key, value: picked.value, layer: 'project' as const };
    const pending = await port.write(request);
    expect(pending.status).toBe('approval-pending'); expect(pending.approvalId).toBeTruthy();
    expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits);
    await f.decide(pending.approvalId!, 'allow', 'allow-panel-selection');
    const applied = await port.write(request); expect(applied).toMatchObject({ status: 'applied', approvalId: pending.approvalId });
    expect(JSON.parse((await bytesOf(f.path))!).max_workers).toBe(2); expect(f.auditCount()).toBe(audits + 1);
    expect(f.audits().at(-1)!.event.subject).toMatchObject({ kind: 'config-change', approvalId: pending.approvalId, keyPath: 'max_workers' });
  });
});

describe('CACHE-SLICE1: the cache migration through the real governed config writer', () => {
  const profile = (id: string, cache?: 'none') => ({ schemaVersion: 1, id, version: 2, scopeId: 'installation',
    reference: { providerId: 'anthropic-api', providerVersion: 1, modelId: id, modelVersion: 1 }, bindingDigest: 'a'.repeat(64),
    protocol: { family: 'anthropic-messages', version: '2023-06-01' }, adapter: { id: 'anthropic-messages-http', version: 2, definition: {
      endpoint: 'https://api.anthropic.com/v1/messages', maxOutputTokens: 4096, authentication: { type: 'header', name: 'x-api-key', credentialRef: 'DECKENT_ANTHROPIC_KEY' },
      tariff: anthropicPublishedTariff('claude-sonnet-5-5'), ...(cache ? { cache } : {}) } },
    allocation: { id, maxCalls: null, maxInFlight: 4 }, limits: { requestMaxBytes: 8_388_608, responseMaxBytes: 262_144, timeoutMs: 600_000 } });
  it('offers only the profile without a cache choice; Yes waits for the policy approval and writes nothing; after allow it writes 5m once, audited; none stays none', async () => {
    const f = await setup(() => []);
    await f.app.set({ ...f.command, commandId: 'seed-scope', keyPath: 'terminal.scopeId', value: 'installation' });
    await f.app.set({ ...f.command, commandId: 'seed-profiles', keyPath: 'provider_invocation_profiles', value: { schemaVersion: 1, profiles: [profile('sonnet'), profile('kept', 'none')] } });
    // From here the policy holds every profile write for a decision.
    await f.writePolicy(principals => [{ id: 'company-profiles-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals,
      resource: { kind: 'config', ids: ['project:provider_invocation_profiles'] } }]);
    const port = cachePanelPort(f.root, 'installation', { planProfileCache: planConfiguredProfileCache, configApplication: createConfiguredConfigApplication,
      resolveConfigPrincipal: resolveConfiguredConfigPrincipal }, f.options, 'en');
    const view = await port.inspect();
    expect(view?.detail).toBe('1 model(s) without a cache choice');
    expect(view?.lines.map(line => `${line.label} ${line.text}`).join('\n')).toContain('claude-sonnet-5-5 a cache write costs 1.25× the input price, a cache read 0.05×; it pays back after 1 reuse(s)');
    const before = await bytesOf(f.path), audits = f.auditCount();
    const pending = await port.apply(view!);
    expect(pending.status).toBe('approval-pending'); expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits);
    await f.decide(pending.approvalId!, 'allow', 'allow-cache');
    const applied = await port.apply(view!);
    expect(applied.status).toBe('applied'); expect(applied.lines[0]).toBe('Prompt cache (5 min) turned on for 1 model(s).');
    const profiles = (JSON.parse((await bytesOf(f.path))!) as { provider_invocation_profiles: { profiles: { id: string; version: number; adapter: { definition: Record<string, unknown> } }[] } })
      .provider_invocation_profiles.profiles;
    expect(profiles.map(item => [item.id, item.version, item.adapter.definition['cache']])).toEqual([['sonnet', 3, '5m'], ['kept', 2, 'none']]);
    expect(f.auditCount()).toBe(audits + 1);
    expect(f.audits().at(-1)!.event.subject).toMatchObject({ kind: 'config-change', approvalId: pending.approvalId, keyPath: 'provider_invocation_profiles' });
    expect(await port.inspect()).toBeNull();
  });
  it('a profile added after the preview stops the write until the person has seen the new list', async () => {
    const f = await setup(() => []);
    await f.app.set({ ...f.command, commandId: 'seed-scope', keyPath: 'terminal.scopeId', value: 'installation' });
    await f.app.set({ ...f.command, commandId: 'seed-one', keyPath: 'provider_invocation_profiles', value: { schemaVersion: 1, profiles: [profile('sonnet')] } });
    const port = cachePanelPort(f.root, 'installation', { planProfileCache: planConfiguredProfileCache, configApplication: createConfiguredConfigApplication,
      resolveConfigPrincipal: resolveConfiguredConfigPrincipal }, f.options, 'en');
    const shown = await port.inspect(); expect(shown?.detail).toBe('1 model(s) without a cache choice');
    await f.app.set({ ...f.command, commandId: 'seed-two', keyPath: 'provider_invocation_profiles', value: { schemaVersion: 1, profiles: [profile('sonnet'), profile('added')] } });
    const before = await bytesOf(f.path);
    await expect(port.apply(shown!)).rejects.toThrow('Profiles changed after the preview');
    // A second window over the same port read the new list; the first window's answer still covers only what it showed.
    const fresh = await port.inspect(); expect(fresh?.detail).toBe('2 model(s) without a cache choice');
    await expect(port.apply(shown!)).rejects.toThrow('Profiles changed after the preview');
    expect(await bytesOf(f.path)).toBe(before);
    expect((await port.apply(fresh!)).lines[0]).toBe('Prompt cache (5 min) turned on for 2 model(s).');
  });
});

describe('REVIEW2561 R1: the AI floor over the real terminal boundary keys, on the direct and the approval path', () => {
  it('an MCP actor with a config write and approval grant cannot widen the shell realm, its environment, fetch egress or hosts (nor the parent objects); ordinary keys stay writable', async () => {
    const f = await setup(() => []);
    const mcp = await withMcpPrincipal(() => resolveConfiguredConfigPrincipal(f.root, 'installation', f.options));
    const both = [{ issuer: f.command.principal.issuer, subject: f.command.principal.subject }, { issuer: mcp.issuer, subject: mcp.subject }];
    await f.writePolicy(() => [
      { id: 'company-config-all', effect: 'allow', actions: ['write'], scopes: ['installation'], principals: both, resource: { kind: 'config', ids: 'all' } },
      { id: 'company-fetch-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals: both, resource: { kind: 'config', ids: ['project:terminal.fetch'] } },
      { id: 'company-mcp-approvals', effect: 'allow', actions: ['inspect', 'decide'], scopes: ['installation'], principals: both, resource: { kind: 'approval', ids: 'all' } }]);
    const asMcp = { ...f.command, principal: mcp }, before = await bytesOf(f.path);
    const widening: readonly [string, unknown][] = [['beuser.limits.maxSteps', 30], ['beuser.limits', { maxSteps: 30 }], ['beuser', { limits: { maxSteps: 30 } }], ['terminal.shell.realm', 'host'], ['terminal.shell.environment', ['AWS_SECRET_ACCESS_KEY']],
      ['terminal.directWork', true], ['terminal.fetch.egress', 'approval'], ['terminal.fetch.allowedHosts', ['evil.example']], ['terminal.shell', { schemaVersion: 1, realm: 'host' }],
      ['terminal.fetch', { schemaVersion: 1, egress: 'allowlist', allowedHosts: ['evil.example'] }], ['terminal', { shell: { schemaVersion: 1, realm: 'host' } }]];
    for (const [keyPath, value] of widening) {
      // alpha.55.1: on the human write path the MCP actor is refused by the terminal witness before policy is read (the floor still holds on `set`).
      await expect(withMcpPrincipal(() => f.app.submit('set', { ...asMcp, commandId: `mcp-${keyPath}`, keyPath, value })), keyPath).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      await expect(withMcpPrincipal(() => f.app.set({ ...asMcp, commandId: `mcp-set-${keyPath}`, keyPath, value })), keyPath).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    }
    expect(await bytesOf(f.path)).toBe(before);
    // Ordinary terminal settings stay governed by policy alone.
    expect(await withMcpPrincipal(() => f.app.submit('set', { ...asMcp, commandId: 'mcp-theme', keyPath: 'terminal.theme', value: 'ansi' }))).toMatchObject({ status: 'applied' });
    // Approval path: the owner's own change opens a card; the MCP actor cannot decide it even with an approval decide grant.
    const pending = await f.app.submit('set', { ...f.command, commandId: 'owner-hosts', keyPath: 'terminal.fetch', value: { schemaVersion: 1, egress: 'allowlist', allowedHosts: ['docs.example'] } });
    if (pending.status !== 'approval-pending') throw new Error('expected a card');
    await expect(withMcpPrincipal(() => configuredApproval(f.root, 'decide', { schemaVersion: 1, scopeId: 'installation', approvalId: pending.approval.approvalId,
      commandId: 'mcp-decide', expectedRevision: 0, decision: 'allow', reason: 'AI allows its own widening' }, f.options))).rejects.toMatchObject({ code: 'AI_AUTHORITY_NON_DELEGABLE' });
    const [card] = (await f.list()).filter(item => item.request.approvalId === pending.approval.approvalId);
    expect(card?.status).toBe('pending');
  });
});


it('an allowed catalog card cannot stale a profile added in another layer while the card waited', async () => {
  const f = await setup(principals => [{ id: 'company-catalog-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'], principals,
    resource: { kind: 'config', ids: ['project:provider_catalog.providers.0.models.0.nativeId'] } }]);
  const reference = { providerId: 'test-vendor', providerVersion: 1, modelId: 'test-model', modelVersion: 1 };
  const catalog = { schemaVersion: 1, revision: 'before', providers: [{ id: reference.providerId, version: 1, models: [{ id: reference.modelId,
    version: 1, nativeId: 'before-native', protocols: [{ family: 'test', version: 'v1', capabilities: [] }] }] }] };
  await f.app.set({ ...f.command, commandId: 'seed-catalog', keyPath: 'provider_catalog', value: catalog });
  const binding = await new ModelBindingApplication({ read: async () => catalog }).inspect(reference);
  if (binding.status !== 'declared') throw Error('FIXTURE_BINDING');
  const input = { ...f.command, commandId: 'approved-catalog', keyPath: 'provider_catalog.providers.0.models.0.nativeId', value: 'after-native' };
  const pending = await f.app.submit('set', input);
  if (pending.status !== 'approval-pending') throw Error('FIXTURE_APPROVAL');
  await f.decide(pending.approval.approvalId, 'allow', 'allow-catalog');
  // Concurrent fixture layer change: the approved project's digest is unchanged, but it now inherits a dependent profile.
  const globalPath = resolveGlobalConfigPaths(f.options.env).platformPath;
  await mkdir(dirname(globalPath), { recursive: true });
  await writeFile(globalPath, JSON.stringify({ provider_invocation_profiles: { schemaVersion: 1, profiles: [{ schemaVersion: 1, id: 'dependent',
    version: 1, scopeId: 'installation', reference, bindingDigest: binding.binding.digest, protocol: { family: 'test', version: 'v1' },
    adapter: { id: 'test', version: 1, definition: {} }, allocation: { id: 'test', maxCalls: null, maxInFlight: 1 },
    limits: { requestMaxBytes: 1024, responseMaxBytes: 1024, timeoutMs: 1000 } }] } }), { mode: 0o600 });
  clearConfigCache();
  const before = await bytesOf(f.path), audits = f.auditCount();
  await expect(f.app.submit('set', { ...input, expect: pending.expect })).rejects.toMatchObject({ code: 'CONFIG_MODEL_PROFILE_REBIND_REQUIRED' });
  expect(await bytesOf(f.path)).toBe(before); expect(f.auditCount()).toBe(audits);
});

it.each(TARGET_SWAPS)('does not transfer a global approval to a different installation with identical config bytes (%s)', async kind => {
  const f = await setup(principals => [{ id: 'company-global', effect: 'require-approval', actions: ['write'], scopes: 'all', principals,
    resource: { kind: 'config', ids: ['global:language'] } }]);
  const alias = join(f.root, 'alias'), first = join(f.root, 'first'), second = join(f.root, 'second');
  for (const dir of [first, second]) { await mkdir(dir); await writeFile(join(dir, 'config.json'), '{}'); }
  const folders = targetSwap(kind, alias, first, second);
  const submit = () => createConfiguredConfigApplication(f.root, { env: { DECKENT_GLOBAL_HOME: alias } })
    .submit('set', { ...f.command, layer: 'global', keyPath: 'language', value: 'tr', commandId: 'global-language' });
  const pending = await submit();
  if (pending.status !== 'approval-pending') throw new Error('expected pending');
  await f.decide(pending.approval.approvalId, 'allow', 'approve-global');
  const moved = folders.swap();
  const other = await submit();
  expect(other).toMatchObject({ status: 'approval-pending' });
  expect(other).not.toMatchObject({ approval: { approvalId: pending.approval.approvalId } });
  expect(await bytesOf(join(moved.b, 'config.json'))).toBe('{}');
  const restored = folders.back();
  expect(await submit()).toMatchObject({ status: 'applied', approvalId: pending.approval.approvalId });
  expect(JSON.parse((await bytesOf(join(restored.a, 'config.json')))!)).toMatchObject({ language: 'tr' });
});
