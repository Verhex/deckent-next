import * as platform from '#platform/index.js';
import { execFileSync } from 'node:child_process';
import { openProjectSecrets, projectCredentialResolver, changeProjectSecretGrant, setProjectSecret, workSecretContext } from '#composition/core/secrets/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { planConfiguredRun } from '#composition/core/run-planner/index.js';
import { runControlFlow, renderRunInspect, runList } from '#surfaces/core/cli-run/index.js';
import { ordinaryWork } from '../support/ordinary-work.js';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createMcpServer, type McpApplications } from '#surfaces/core/mcp/index.js';
import { runCommand } from '#surfaces/core/cli/index.js';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { rename, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { reserveRunTasks, applyRunLifecycle, deliverRunCancellation, createRun, proposeRun, inspectRunProposal, inspectRun, configuredApproval } from '../../../src/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { FileArtifactStore, GitQueueTarget, readLocalOsIdentity } from '#adapters/index.js';
import { createProviderSpendAccount, createProviderSpendCheckpoint } from '#engine/index.js';
import { approvalRecordSchema, CORE_WORK_CLASSES } from '#domain/index.js';
import { getConfigKnownSecrets, redactWorkText, clearConfigCache, ErrorRegistry, resolveGlobalConfigPaths } from '#platform/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { brainProposalLines, readApprovedWork, startApprovedWork } from '#surfaces/core/run-planning/index.js';
import { runRefusalEvidence } from '../support/run-refusal-evidence.js';
import { proposalFixture } from '../support/run-proposal.js';
import { unsetRunnerMarkers } from '../support/person-env.js';

// Only the terminal is a stand-in, and only while `person.present`; decision, ledger and admission stay real.
const person = vi.hoisted(() => ({ present: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => {
  const original = await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>();
  return { ...original, attestLocalInteractiveTerminal: async (...args: Parameters<typeof original.attestLocalInteractiveTerminal>) => person.present || original.attestLocalInteractiveTerminal(...args) };
});
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(standing: boolean, withBudget = true, gitLayout?: 'module' | 'separate' | 'linked') {
  const root = await mkdtemp(join(tmpdir(), 'deckent-proposal-sdk-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data');
  if (gitLayout) {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    if (gitLayout === 'linked') git('worktree', 'add', '--orphan', '-b', 'side', project);
    else if (gitLayout === 'separate') git('init', '-q', '--separate-git-dir', join(root, 'repo'), project);
    else {
      git('init', '-q', project);
      git('config', '-f', '.gitmodules', 'submodule.project.path', 'project');
      git('update-index', '--add', '--cacheinfo', '160000', '1'.repeat(40), 'project');
      git('submodule', 'absorbgitdirs', 'project');
    }
  }
  await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  const workClasses = { schemaVersion: 2, revision: 'business-v1', classes: [{ id: 'business', parentClassId: 'small', defaultEffort: 'high',
    proposalAdmission: { risk: 'low', standingAdmission: standing }, acceptanceProfile: { schemaVersion: 1, version: 1, criterionTypes: ['completion'],
      evidenceTypes: ['verification-result'], rubric: [{ criterionType: 'completion', evidenceTypes: ['verification-result'], weight: 1 }],
      ceilingRules: [], decisionThresholds: { rejectBelow: 0.2, acceptAt: 1 } } }], bindings: [{ kind: 'purchase', classId: 'business' }] };
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, cancellation: { maxConcurrentDeliveries: 2 }, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 2,
    ordering: 'input-order', registry: { ...fixtureDockerRegistry(['purchase']), workClasses } } }));
  const options = { env: { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') } };
  const { store, path } = await openConfiguredAttemptStore(project, options);
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 2 } }); store.close();
  const { id, issuer, subject } = readLocalOsIdentity(), proposer = { id, issuer, subject }, principals = [{ issuer, subject }];
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'p1', restrictions: [], grants: [
    { id: 'run', effect: 'allow', actions: ['create', 'inspect', 'cancel'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r', 'another'] } },
    { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
    { id: 'budget', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'provider-spend-account', ids: ['scope-budget'] } },
    { id: 'approval', effect: 'allow', actions: ['inspect', 'decide'], scopes: ['s'], principals, resource: { kind: 'approval', ids: 'all' } },
    { id: 'secrets', effect: 'allow', actions: ['set'], scopes: ['s'], principals, resource: { kind: 'secret', ids: 'all' } },
  ] }), { mode: 0o600 });
  if (withBudget) {
    const account = createProviderSpendAccount({ schemaVersion: 1, scopeId: 's', budgetId: 'scope-budget', revision: 1, currency: 'USD', limitMinorUnits: 1000 });
    const checkpoint = createProviderSpendCheckpoint(account, 1, 0), db = new DatabaseSync(path);
    try { db.prepare('INSERT INTO provider_spend_accounts(scope_id,revision,reservation_count,digest,record) VALUES(?,?,?,?,?)').run('s', 1, 0, checkpoint.digest, JSON.stringify(account)); }
    finally { db.close(); }
  }
  return { project, data, path, options, proposal: proposalFixture('business', proposer) };
}
it.skipIf(process.platform !== 'linux')('admits work with a gitfile and no vault without granting credential access', async () => {
  for (const layout of ['module', 'separate', 'linked'] as const) {
    const f = await fixture(false, true, layout);
    expect(await readFile(join(f.project, '.git'), 'utf8')).toMatch(/^gitdir: /u);
    const c = await loadConfiguredScopeContext(f.project, 's', f.options, 'write');
    await expect(projectCredentialResolver(c, 's', f.options).resolve('OWN_KEY')).rejects.toMatchObject({
      code: layout === 'linked' ? 'SECRET_PROJECT_IDENTITY_REQUIRED' : 'SECRET_PROJECT_VAULT_CLAIMED' });
    const result = await proposeRun(f.project, f.proposal, f.options).catch((e: { code: string }) => e.code);
    expect.soft(typeof result === 'string' ? result : result.proposal.status, layout).toBe('pending');
  }
});
it.skipIf(process.platform !== 'linux')('closes work checks in a linked worktree whose main working tree moved away', async () => {
  const f = await fixture(true, true, 'linked'), root = dirname(f.project), gone = join(root, 'repo-gone');
  const submit = (commandId: string) => createRun(f.project, { schemaVersion: 1, commandId, scopeId: 's', runId: 'another', graph: f.proposal.graph }, f.options);
  await rename(join(root, '.git'), gone);
  await expect(submit('moved')).rejects.toMatchObject({ code: 'SECRET_PROJECT_VAULT_CLAIMED' });
  await rename(gone, join(root, '.git'));
  await expect(submit('back')).resolves.toMatchObject({ schemaVersion: 1 });
});
it.skipIf(process.platform !== 'linux')('closes work checks when the repository layout cuts a project off from its existing vault', async () => {
  const f = await fixture(true), git = (...args: string[]) => execFileSync('git', args, { cwd: f.project, stdio: 'pipe' });
  git('init', '-q');
  await proposeRun(f.project, f.proposal, f.options);
  await setProjectSecret(f.project, 's', 'OWN_KEY', 'synthetic-value', f.options, { attest: async () => true });
  await writeFile(join(f.project, '.deck'), 'DECK_FORMAT=1\nOWN_KEY=project\n');
  const direct = (commandId: string, description: string) => createRun(f.project, { schemaVersion: 1, commandId, scopeId: 's', runId: 'another',
    graph: { ...f.proposal.graph, criterionDefinitions: [{ ...f.proposal.graph.criterionDefinitions[0]!, description }] } }, f.options);
  await expect(direct('before', 'synthetic-value')).rejects.toMatchObject({ code: 'WORK_TEXT_SECRET_REFUSED' });
  git('init', '-q', '--separate-git-dir', join(dirname(f.project), 'moved'));
  for (const text of ['synthetic-value', 'ordinary']) await expect(direct('after', text)).rejects.toMatchObject({ code: 'SECRET_PROJECT_VAULT_CLAIMED' });
  const query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' }, view = (await inspectRun(f.project, query, f.options)).run!;
  expect(view).toMatchObject({ workTextHidden: 'project', criteria: [{ description: '[REDACTED]' }] });
  const policy = join(f.data, 'policy.json');
  await writeFile(policy, (await readFile(policy, 'utf8')).replace('"cancel"', '"cancel","reserve"'), { mode: 0o600 });
  const reserved = await reserveRunTasks(f.project, { ...query, commandId: 'reserve', expectedRevision: view.revision }, f.options);
  expect(JSON.stringify(reserved)).not.toContain('Durable business evidence');
});
it.skipIf(process.platform !== 'linux')('keeps job inspection and confirmed hold, close and cancel available during each vault outage', async ({ onTestFinished }) => {
  person.present = true; unsetRunnerMarkers();
  onTestFinished(() => { person.present = false; vi.unstubAllEnvs(); });
  for (const source of ['project', 'deck', 'main']) {
    const f = await fixture(true), witness = { attest: async () => true }, root = f.project;
    const query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
    await proposeRun(root, f.proposal, f.options);
    await createRun(root, { ...query, runId: 'another', commandId: 'direct', graph: f.proposal.graph }, f.options);
    if (source === 'main') await changeProjectSecretGrant(root, 's', 'MAIN_KEY', 'grant', 'admin', f.options, witness);
    else {
      await setProjectSecret(root, 's', 'OWN_KEY', 'synthetic-value', f.options, witness);
      await writeFile(join(root, '.deck'), source === 'deck' ? 'invalid' : 'DECK_FORMAT=1\nOWN_KEY=project\n');
      if (source === 'project') {
        const opened = await openProjectSecrets(await loadConfiguredScopeContext(root, 's', f.options, 'read'), f.options);
        await writeFile(join(opened!.directory!, 'secrets.sealed.json'), 'invalid');
      }
    }
    const options = { ...f.options, secretResolver: async () => { throw new Error('synthetic-outage'); } };
    const before = await inspectRun(root, query, options);
    expect(before.run!.workTextHidden).toBe(source);
    expect(before.run!.criteria[0]!.description).toBe('[REDACTED]');
    expect(JSON.stringify(before)).not.toContain('Durable business evidence');
    for (const lang of ['en', 'tr'] as const) expect(renderRunInspect(before, lang, false)).toMatch(/deckent (doctor|secret list)/u);
    const lines: string[] = [];
    await runList(new Map([['--scope', 's']]), false, { root, env: options.env, inspectSurfaceRunIds: async () => ['r', 'another'],
      inspectRun: (_root: string, request: typeof query) => inspectRun(root, request, options),
      stdout: { write(text: string) { lines.push(text); } } } as never, 'en');
    expect(lines.join('')).not.toContain('Durable business evidence');
    expect(lines.join('').match(/Work text hidden/g)).toHaveLength(1);
    await expect(createRun(root, { ...query, runId: 'new', commandId: 'new', graph: f.proposal.graph }, options)).rejects.toMatchObject({
      code: source === 'deck' ? 'DECK_FILE_INVALID' : source === 'main' ? 'SECRET_STORE_UNAVAILABLE' : 'SECRET_STORE_CORRUPT' });
    await expect(proposeRun(root, f.proposal, options)).rejects.toMatchObject({ code: source === 'deck' ? 'DECK_FILE_INVALID' : source === 'main' ? 'SECRET_STORE_UNAVAILABLE' : 'SECRET_STORE_CORRUPT' });
    for (const action of ['hold', 'close', 'cancel'] as const) {
      const runId = action === 'cancel' ? 'another' : 'r', cards: string[] = [];
      const context = { root, env: options.env, inspectRun, applyRunLifecycle, deliverRunCancellation };
      expect(await runControlFlow(action, context as never, { root, options, locale: 'tr', answerMs: 5000, print() {},
        ask: async card => { cards.push(JSON.stringify(card)); return 'yes'; } }, { scopeId: 's', runId })).toBe(0);
      expect(cards.join(' ')).toMatch(/deckent (doctor|secret list)/u);
      expect(cards.join(' ')).not.toContain('Durable business evidence');
      expect((await inspectRun(root, { ...query, runId }, options)).run!.state.kind).toBe(action === 'hold' ? 'parked' : 'terminal');
    }
  }
}, 30000);
it.skipIf(process.platform !== 'linux')('opens one project document per job inspection, with no reuse after a change', async () => {
  const f = await fixture(true), witness = { attest: async () => true }, query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
  await proposeRun(f.project, f.proposal, f.options);
  const set = (name: string, value: string) => setProjectSecret(f.project, 's', name, value, f.options, witness);
  expect(await set('FIRST', 'synthetic-first')).toMatchObject({ declarationRequired: true });
  await set('SECOND', 'Durable business evidence');
  const extra = Array.from({ length: 58 }, (_, index) => 'EXTRA_' + index);
  for (const name of extra) await set(name, 'synthetic-' + name);
  await writeFile(join(f.project, '.deck'), 'DECK_FORMAT=1\nFIRST=project\nSECOND=project\n' + extra.map(name => name + '=project').join('\n'));
  const read = vi.spyOn(platform, 'readPrivateFile');
  const inspect = async () => {
    read.mockClear();
    const view = await inspectRun(f.project, query, f.options);
    expect.soft(read.mock.calls.filter(([path]) => path.endsWith('secrets.sealed.json')).length).toBe(1);
    return view.run!.criteria[0]!.description;
  };
  try {
    expect(await inspect()).toBe('[REDACTED]');
    expect(await set('SECOND', 'synthetic-replacement')).not.toHaveProperty('declarationRequired');
    expect(await inspect()).toBe('Durable business evidence');
  } finally { read.mockRestore(); }
}, 30000);
it.skipIf(process.platform !== 'linux')('refuses declared project and granted main values before a proposal, intent or direct Run, with no new authority', async () => {
  const f = await fixture(false), witness = { attest: async () => true }, own = 'synthetic-invoice-value', main = 'synthetic-other-value';
  const mainRead = vi.fn(async (name: string) => name === 'MAIN_KEY' ? main : undefined), options = { ...f.options, secretResolver: mainRead };
  await setProjectSecret(f.project, 's', 'OWN_KEY', own, f.options, witness);
  await setProjectSecret(f.project, 's', 'SHORT_KEY', 'test', f.options, witness);
  await writeFile(join(f.project, '.deck'), 'DECK_FORMAT=1\nOWN_KEY=project\nSHORT_KEY=project\nOTHER_KEY=main\n');
  await changeProjectSecretGrant(f.project, 's', 'MAIN_KEY', 'grant', 'admin', f.options, witness);
  const original = await loadConfiguredScopeContext(f.project, 's', options, 'read');
  const protectedView = await workSecretContext(original, options);
  expect(redactWorkText(own + ' / ' + main, getConfigKnownSecrets(protectedView.config))).toBe('[REDACTED] / [REDACTED]');
  expect(getConfigKnownSecrets(original.config).spans(own + main)).toHaveLength(0);
  expect(JSON.stringify(protectedView.config).includes(own)).toBe(false);
  const before = runRefusalEvidence(f.path), graph = (description: string) => ({ ...f.proposal.graph,
    criterionDefinitions: [{ ...f.proposal.graph.criterionDefinitions[0]!, description }] });
  const submit = (text: string) => proposeRun(f.project, { ...f.proposal, graph: graph(text) }, options);
  const code = (call: Promise<unknown>) => call.then(() => null, (error: { code: string }) => error.code);
  expect.soft(await code(submit(own))).toBe('WORK_TEXT_SECRET_REFUSED');
  expect.soft(await code(submit(own.slice(0, 7) + '\u200b' + own.slice(7)))).toBe('WORK_TEXT_SECRET_REFUSED');
  expect.soft(await code(planConfiguredRun(f.project, { schemaVersion: 1, commandId: 'request', scopeId: 's', intent: 'Use ' + main }, options))).toBe('WORK_TEXT_SECRET_REFUSED');
  expect.soft(await code(createRun(f.project, { schemaVersion: 1, commandId: 'direct', scopeId: 's', runId: 'another', graph: graph(main) }, options))).toBe('WORK_TEXT_SECRET_REFUSED');
  expect.soft(new Set(mainRead.mock.calls.flat())).toEqual(new Set(['MAIN_KEY']));
  mainRead.mockRejectedValueOnce(new Error('unreadable'));
  expect.soft(await code(submit('test'))).toBe('SECRET_STORE_UNAVAILABLE');
  expect(JSON.stringify(runRefusalEvidence(f.path)) === JSON.stringify(before)).toBe(true);
  await changeProjectSecretGrant(f.project, 's', 'MAIN_KEY', 'revoke', 'admin', f.options, witness);
  mainRead.mockClear();
  expect((await submit('test ' + main)).proposal.status).toBe('pending');
  expect(mainRead).not.toHaveBeenCalled();
});
it.skipIf(process.platform === 'win32')('rejects malformed Git delivery before the plan card and still asks for a valid branch', async () => {
  const f = await fixture(true);
  const propose = (commandId: string, kind: string, id: string) => proposeRun(f.project, { ...f.proposal, commandId, proposalId: commandId,
    delivery: { mode: 'enqueue-accepted', target: { kind, id } } }, f.options);
  for (const [command, kind, id] of [['wrong-kind', 'git', 'refs/heads/work'], ['short', 'git-ref', 'work'], ['invalid', 'git-ref', 'refs/heads/work..next']] as const) {
    const result = await propose(command, kind, id);
    expect(result.proposal).toMatchObject({ status: 'rejected', reason: 'QUEUE_GIT_TARGET_INVALID', approval: null });
    expect(result.run).toBeNull();
  }
  expect((await propose('valid', 'git-ref', 'refs/heads/work')).proposal.status).toBe('pending');
});
it.skipIf(process.platform !== 'linux')('explains a legacy malformed delivery on the inspected job without rewriting it', async () => {
  const f = await fixture(true), target = { kind: 'git', id: 'refs/heads/work' };
  const proposal = { ...f.proposal, delivery: { mode: 'enqueue-accepted' as const, target } };
  // Seed through the old admission behaviour. Restore the adapter before the first read.
  const old = vi.spyOn(GitQueueTarget, 'targetRefusal').mockReturnValue(null);
  try {
    const pending = await proposeRun(f.project, proposal, f.options);
    person.present = true; unsetRunnerMarkers();
    await configuredApproval(f.project, 'decide', { schemaVersion: 1, commandId: 'yes', scopeId: 's',
      approvalId: pending.proposal.approval!.approvalId, expectedRevision: 0, decision: 'allow', reason: 'Start it' }, f.options);
    expect((await proposeRun(f.project, proposal, f.options)).proposal.status).toBe('accepted');
  } finally { old.mockRestore(); person.present = false; vi.unstubAllEnvs(); }
  const result = await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
  for (const locale of ['en', 'tr'] as const) expect(renderRunInspect(result, locale, false)).toMatch(/git-ref.*refs\/heads\//u);
  expect(result.run?.proposal?.delivery?.target).toEqual(target);
});
it.skipIf(process.platform === 'win32')('refuses work secrets before recording a proposal or a direct graph, naming only the task and field', async () => {
  const f = await fixture(false), { graph } = f.proposal;
  const known = 'invoice-access-fixture', token = 'hf_' + 'Q'.repeat(34), key = 'glpat-' + '7b'.repeat(10);
  const installation = resolveGlobalConfigPaths(f.options.env).platformPath;
  await mkdir(dirname(installation), { recursive: true, mode: 0o700 });
  await writeFile(installation, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: '$DECK:WORK_FIXTURE' } } }), { mode: 0o600 });
  clearConfigCache();
  const put = vi.spyOn(FileArtifactStore.prototype, 'put');
  const options = { ...f.options, secretResolver: async () => known }, before = runRefusalEvidence(f.path);
  const plan = (extra: object) => ({ ...graph, tasks: [{ ...graph.tasks[0]!, workInput: { schemaVersion: 2 as const,
    task: 'Check the invoice', acceptance: 'Total matches', scope: { paths: ['bill'] }, ...extra } }] });
  const submit = (extra: object) => proposeRun(f.project, { ...f.proposal, graph: plan(extra) }, options);
  const describe = (description: string) => proposeRun(f.project, { ...f.proposal, graph: { ...graph,
    criterionDefinitions: [{ ...graph.criterionDefinitions[0]!, description }] } }, options);
  const refused = async (promise: Promise<unknown>, field: string) => {
    const failure = await promise.then(() => null, (error: unknown) => error);
    expect(failure).toMatchObject({ code: 'WORK_TEXT_SECRET_REFUSED', params: { taskId: 'task', field } });
    for (const value of [token, key, known]) expect(JSON.stringify(failure)).not.toContain(value);
  };
  const header = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  for (const value of [token, key, 'sk-ant-api03-' + 'x7Y'.repeat(31), 'ghp_' + '4Z'.repeat(18), 'npm_' + '6A'.repeat(18),
    'AKIA' + 'Z9'.repeat(8), header + '\n' + 'aB9/'.repeat(16) + '\n' + header.replace('BEGIN', 'END'),
    'postgres://user:' + 'P4ss-W0rd!' + '@localhost/db']) await refused(submit({ task: 'Write ' + value }), 'workInput.task');
  await refused(submit({ title: known }), 'workInput.title');
  await refused(submit({ acceptance: key }), 'workInput.acceptance');
  await refused(submit({ scope: { paths: [known] } }), 'workInput.scope.paths[0]');
  await refused(proposeRun(f.project, { ...f.proposal, graph: { ...graph, tasks: [
    { ...graph.tasks[0]!, id: 'source' }, { ...graph.tasks[0]!, dependencies: ['source'], inputs: [{ taskId: 'source', name: token }] },
  ] } }, options), 'inputs[0].name');
  await refused(describe(key), 'criterionDefinitions[0].description');
  await refused(createRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'direct', graph: plan({ task: known }) }, options), 'workInput.task');
  expect(put).not.toHaveBeenCalled(); put.mockRestore();
  expect(runRefusalEvidence(f.path)).toEqual(before);
  expect(await describe('Check t1_invoice_payment_date')).toMatchObject({ proposal: { status: 'pending' } });
  // The value becomes a configured secret while the card is open: the recorded plan ends as refused, also when it is asked again.
  clearConfigCache();
  const later = { ...f.options, secretResolver: async () => 't1_invoice_payment_date' }, command = { ...f.proposal, graph: { ...graph,
    criterionDefinitions: [{ ...graph.criterionDefinitions[0]!, description: 'Check t1_invoice_payment_date' }] } };
  for (let n = 0; n < 2; n++) expect(await proposeRun(f.project, command, later)).toMatchObject({ run: null, proposal: { status: 'rejected', reason: 'WORK_TEXT_SECRET_REFUSED', approval: null } });
});
it.skipIf(process.platform === 'win32')('admits ordinary work in a proposal without losing its criterion', async () => {
  const f = await fixture(false), { graph } = f.proposal;
  const result = await proposeRun(f.project, { ...f.proposal, graph: { ...graph,
    criterionDefinitions: [{ ...graph.criterionDefinitions[0]!, description: ordinaryWork }] } }, f.options);
  expect(result.proposal).toMatchObject({ status: 'pending', proposal: { graph: { criterionDefinitions: [{ description: ordinaryWork }] } } });
});
it.skipIf(process.platform === 'win32')('CLI stdin and MCP propose_run report the shared refusal in the selected language without persisting input', async () => {
  const f = await fixture(false), before = runRefusalEvidence(f.path), key = 'glpat-' + '9'.repeat(20);
  const proposal = { ...f.proposal, graph: { ...f.proposal.graph, criterionDefinitions: [{ ...f.proposal.graph.criterionDefinitions[0]!, description: key }] } };
  const failure = await runCommand(['run', 'propose', '--proposal', '-', '--lang', 'tr'], {
    root: f.project, env: f.options.env, stdin: Readable.from([JSON.stringify(proposal)]), proposeRun,
  }).then(() => null, (error: unknown) => error);
  const text = ErrorRegistry.describe(failure, 'tr')?.message;
  expect(text).toContain('task görevinin criterionDefinitions[0].description');
  expect(text).toContain('ayarlı sır olarak verin');
  expect.soft(text).toMatch(/deckent secret set.*\.deck.*deckent secret grant/u);
  expect.soft(text).toContain('<API_KEY>'); expect.soft(text).toContain('dosyanın yolunu');
  expect(text).not.toContain(key);
  const server = createMcpServer({ proposeRun: (input: typeof proposal) => proposeRun(f.project, input, f.options) } as unknown as McpApplications,
    { maxConcurrentCalls: 1, responseMaxBytes: 1_000_000 }, 'en');
  const [c, s] = InMemoryTransport.createLinkedPair(), client = new Client({ name: 'work-refusal', version: '1' });
  await server.connect(s);
  try {
    await client.connect(c);
    const result = await client.callTool({ name: 'propose_run', arguments: proposal });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('Task task contains a key or secret in criterionDefinitions[0].description');
    expect.soft(JSON.stringify(result)).toMatch(/deckent secret set.*\.deck.*deckent secret grant/u);
    expect.soft(JSON.stringify(result)).toContain('<API_KEY>'); expect.soft(JSON.stringify(result)).toContain('path to the file');
    expect(JSON.stringify(result)).not.toContain(key);
  } finally { await client.close(); await server.close(); }
  expect(runRefusalEvidence(f.path)).toEqual(before);
});
it.skipIf(process.platform === 'win32')('public SDK produces durable proposal → sealed decision → one existing Run admission and inspect surfaces', async () => {
  const f = await fixture(true), first = await proposeRun(f.project, f.proposal, f.options);
  expect(first.proposal.status).toBe('accepted'); expect(first.runtimeTotalSpendEnforced).toBe(true);
  expect((await inspectRunProposal(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' }, f.options))!.proposal).toEqual(first.proposal);
  expect((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!.proposal).toEqual(first.proposal.binding);
  expect(await proposeRun(f.project, f.proposal, f.options)).toEqual(first);
  const db = new DatabaseSync(f.path, { readOnly: true });
  try {
    for (const table of ['runs', 'run_receipts', 'run_execution_intents']) expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n).toBe(1);
    expect(db.prepare("SELECT count(*) AS n FROM audit_events WHERE kind='authority-decision'").get()!.n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM run_proposal_receipts').get()!.n).toBe(2);
  } finally { db.close(); }
});
it.skipIf(process.platform !== 'linux')('unmarked configured SDK proposal remains pending; headless decisions keep the TTY gate intact', async () => {
  const f = await fixture(false), pending = await proposeRun(f.project, f.proposal, f.options);
  expect(pending.proposal.status).toBe('pending');
  for (const decision of ['allow', 'deny']) await expect(configuredApproval(f.project, 'decide', { schemaVersion: 1, commandId: 'headless-' + decision,
    scopeId: 's', approvalId: pending.proposal.approval!.approvalId, expectedRevision: 0, decision, reason: 'Headless SDK attempt' }, f.options))
    .rejects.toMatchObject({ code: 'APPROVAL_INTERACTIVE_REQUIRED' });
  expect((await proposeRun(f.project, f.proposal, f.options)).proposal).toEqual(pending.proposal);
  expect((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run).toBeNull();
});
it.skipIf(process.platform === 'win32')('with the delivery permit on, the stored card says why the job has none; the proposal record gains nothing', async () => {
  const f = await fixture(false), file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8'));
  config.execution = { git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { workPermit: { schemaVersion: 1, enabled: true, validityMs: 3_600_000 } } };
  await writeFile(file, JSON.stringify(config)); clearConfigCache();
  const pending = await proposeRun(f.project, f.proposal, f.options); expect(pending.proposal.status).toBe('pending');
  expect(pending.proposal.binding).not.toHaveProperty('permit'); expect(pending.proposal.binding).not.toHaveProperty('permitOmitted');
  const db = new DatabaseSync(f.path, { readOnly: true });
  try { expect(JSON.stringify(db.prepare('SELECT * FROM approvals').all())).toContain('no branch a permit may deliver to'); } finally { db.close(); }
  config.execution.adoption.workPermit.enabled = false; await writeFile(file, JSON.stringify(config)); clearConfigCache();
  expect((await proposeRun(f.project, f.proposal, f.options)).proposal).toEqual(pending.proposal); // The words follow the setting; the request does not.
});
it.skipIf(process.platform === 'win32')('no configured budget is a durable typed refusal with no Run', async () => {
  const f = await fixture(true, false), rejected = await proposeRun(f.project, f.proposal, f.options);
  expect(rejected.proposal).toMatchObject({ status: 'rejected', reason: 'RUN_PROPOSAL_BUDGET_MISSING' });
  expect((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run).toBeNull();
});

it.skipIf(process.platform === 'win32')('B17b: SDK proposal refusals carry the effective work classes and localized next step without starting work', async () => {
  const f = await fixture(true), allowed = [...CORE_WORK_CLASSES.classes.map(row => row.id), 'business'].join(', ');
  for (const workClass of ['not-registered', undefined]) {
    const task = { ...f.proposal.graph.tasks[0]! }; delete task.workClass;
    const input = { ...f.proposal, commandId: workClass ?? 'missing', proposalId: workClass ?? 'missing',
      graph: { ...f.proposal.graph, tasks: [{ ...task, ...(workClass ? { workClass } : {}) }] } };
    const result = await proposeRun(f.project, input, f.options);
    expect(result.proposal.status).toBe('rejected');
    expect(result.proposal.reason).toBe(workClass ? 'WORK_CLASS_NOT_REGISTERED' : 'RUN_PROPOSAL_WORK_CLASS_REQUIRED');
    expect(result.reasonParams).toEqual({ allowed });
    for (const locale of ['en', 'tr'] as const) expect(ErrorRegistry.createError(result.proposal.reason!, { params: result.reasonParams, locale }).message).toContain(allowed);
    expect((await proposeRun(f.project, input, f.options)).reasonParams).toEqual({ allowed });
  }
  const db = new DatabaseSync(f.path);
  try { expect(db.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(0); }
  finally { db.close(); }
});

it.skipIf(process.platform === 'win32')('an active job alone does not block standing admission without a recorded request summary', async () => {
  const f = await fixture(true);
  const first = await proposeRun(f.project, f.proposal, f.options);
  const second = { ...f.proposal, commandId: 'second', proposalId: 'second', runId: 'another' };
  const next = await proposeRun(f.project, second, f.options);
  expect(next.proposal.status).toBe('accepted');
  expect(next.proposal.approval).toBeNull();
  expect(next.run?.runId).toBe(second.runId);
  expect((await proposeRun(f.project, second, f.options)).proposal).toEqual(next.proposal);
  expect(await proposeRun(f.project, f.proposal, f.options)).toEqual(first);
});

it.skipIf(process.platform === 'win32')('uses the exact previous command as a single shell argument on the approval card', async () => {
  const f = await fixture(true);
  const previous = { ...f.proposal, commandId: "purchase  O'Brien" };
  await proposeRun(f.project, previous, f.options);
  const policy = join(f.data, 'policy.json');
  const current = JSON.parse(await readFile(policy, 'utf8'));
  current.grants[0].actions = ['inspect'];
  current.grants.push({ ...current.grants[0], id: 'create', actions: ['create'], effect: 'require-approval' });
  await writeFile(policy, JSON.stringify(current));
  const next = await proposeRun(f.project, { ...f.proposal, commandId: 'second', proposalId: 'second', runId: 'another' }, f.options);
  const card = await configuredApproval(f.project, 'inspect', { schemaVersion: 1, scopeId: 's', approvalId: next.proposal.approval!.approvalId }, f.options);
  expect(card).toMatchObject({ request: { summary: expect.stringContaining("--command-id 'purchase  O'\\''Brien'") } });
});

it.skipIf(process.platform !== 'linux')('after the requester\'s own yes in a terminal the stored proposal starts one Run; another requester only reads what is left', async () => {
  const f = await fixture(false), pending = await proposeRun(f.project, f.proposal, f.options);
  person.present = true; unsetRunnerMarkers();
  const record = approvalRecordSchema.parse(await configuredApproval(f.project, 'decide', { schemaVersion: 1, commandId: 'yes',
    scopeId: 's', approvalId: pending.proposal.approval!.approvalId, expectedRevision: 0, decision: 'allow', reason: 'Start it' }, f.options).finally(() => { person.present = false; vi.unstubAllEnvs(); }));
  const read = async () => (await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run;
  expect(await read()).toBeNull();
  const ports = { proposeRun, inspectRunProposal }, start = async (value: typeof record, locale: 'en' | 'tr' = 'en') => (await startApprovedWork(value, ports, f.project, f.options, locale))?.text ?? null;
  const other = { ...record, request: { ...record.request, requester: { ...record.request.requester, subject: 'someone-else' } } } as typeof record;
  expect(await start(other)).toBe('The job has not started yet. It starts when whoever asked for it sends the same request with the same command id, if the permissions of that moment allow it. Command id: propose');
  expect(await start(other, 'tr')).toBe('İş henüz başlamadı. İsteyen taraf aynı isteği aynı komut kimliğiyle verince, o andaki izinler elveriyorsa iş başlar. Komut kimliği: propose');
  expect(await start({ ...record, decision: { ...record.decision!, decision: 'deny' } } as typeof record)).toBeNull();
  expect(await read()).toBeNull();
  // `approval decide --input` only reads; an unreadable outcome claims neither a start nor its absence.
  expect((await readApprovedWork(record, ports, f.project, f.options, 'en'))?.text).toContain('The job has not started yet'); expect(await read()).toBeNull();
  expect((await startApprovedWork(other, { ...ports, inspectRunProposal: async () => { throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT'); } }, f.project, f.options, 'en'))?.text)
    .toBe('Whether the job started could not be read. Check first: deckent run inspect --scope s --id r');
  // The refusal of a service of another build was made with no language: the person reads their own.
  for (const [locale, words, foreign] of [['tr', 'aynı derlemede değil', 'not the same build'], ['en', 'not the same build', 'aynı derlemede değil']] as const) {
    const refused = ErrorRegistry.createError('RUNTIME_SERVICE_BUILD_MISMATCH', { locale: locale === 'tr' ? 'en' : 'tr' });
    const text = (await startApprovedWork(record, { ...ports, proposeRun: async () => { throw refused; } }, f.project, f.options, locale))!.text;
    expect.soft(text).toContain(words); expect.soft(text).not.toContain(foreign); expect(text).toContain(locale === 'tr' ? 'aynı komut kimliğiyle' : 'same command id');
  }
  for (const text of ['first', 'repeat']) expect(await start(record), text).toBe('The job has started. Follow it with: deckent run inspect --scope s --id r');
  expect(await read()).toMatchObject({ runId: 'r' });
  expect((await startApprovedWork(record, ports, f.project, f.options, 'en'))?.run).toMatchObject({ scopeId: 's', runId: 'r', state: { kind: 'running' } }); // what the terminal follows
  expect(await start(other)).toBe('The job has started. Follow it with: deckent run inspect --scope s --id r'); // another requester's job reads as started too, with no send
  // A command id that holds a configured secret (as `do` masks it) is neither shown nor offered as an id to copy.
  const { platformPath } = resolveGlobalConfigPaths(f.options.env); await mkdir(dirname(platformPath), { recursive: true });
  await writeFile(platformPath, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: '$DECK:START_FIXTURE' } } }));
  for (const [locale, advice] of [['en', 'Use the original command id'], ['tr', 'o özgün kimliği kullanın']] as const) {
    const text = (await startApprovedWork(other, { proposeRun }, f.project, { ...f.options, secretResolver: async () => 'propose' }, locale))!.text;
    expect(text).toContain(advice); expect(text).not.toContain('propose'); expect(text).not.toContain('secret:');
  }
});

it.skipIf(process.platform === 'win32')('BeUser permit RED 3: a proposal above the installation ceiling carries the values to the person; read again from the record it says they are unknown', async () => {
  const f = await fixture(true), path = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(path, 'utf8'));
  const parameters = config.admission.registry.profiles[0].parameters, { argv: _argv, ...ceiling } = parameters; void _argv;
  config.execution = { docker: { ...ceiling, pids: parameters.pids / 2, executable: '/usr/bin/docker' }, git: { gitExecutable: '/usr/bin/git', timeoutMs: 10000 } };
  await writeFile(path, JSON.stringify(config)); clearConfigCache();
  const refused = await proposeRun(f.project, f.proposal, f.options);
  expect(refused).toMatchObject({ proposal: { status: 'rejected', reason: 'EXECUTION_RESOURCE_CEILING' }, reasonParams: { resource: 'pids', requested: parameters.pids, ceiling: parameters.pids / 2 } });
  expect(brainProposalLines(refused, 'tr').join('\n')).toContain(`pids için ${parameters.pids} istiyor; kurulum tavanı ${parameters.pids / 2} aşılıyor`);
  const again = brainProposalLines(await proposeRun(f.project, f.proposal, f.options), 'tr').join('\n');
  expect(again).toContain('Yürütme profili (bilinmiyor) için'); expect(again).not.toMatch(/\{\w+\}/u);
});
