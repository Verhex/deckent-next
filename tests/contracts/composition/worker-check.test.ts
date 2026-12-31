import { chmod, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { proposeRun } from '../../../src/index.js';
import * as adapters from '#adapters/index.js';
import * as runs from '#composition/core/runs/index.js';
import { createConfiguredNativeCliWorkerPorts, createConfiguredNativeCliWorkerRuntime } from '#composition/core/execution/index.js';
import { mcpPrincipalRef, type RunProposal } from '#domain/index.js';
import { clearConfigCache, productResourcePath, resolveGlobalConfigPaths } from '#platform/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { criterion, exec, git, principals, TARGET } from '../support/delivery-queue-fixture.js';
import { closeJobs, job, SCOPE } from '../support/work-permit-job.js';

// The person's limit, its card terms, the job's admission, the worker's tools, the policy, Git and the copy are the real ones; the model is this script. With
// DECKENT_TEST_DOCKER_IMAGE the check runs in Docker; without it a stand-in runs the same argv in the folder that would be mounted.
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
const image = process.env['DECKENT_TEST_DOCKER_IMAGE'];
afterEach(async () => { vi.restoreAllMocks(); if (image === undefined) delete process.env['DECKENT_TEST_DOCKER_IMAGE']; await closeJobs(); }, 60_000);
const STAND_IN = `#!${process.execPath}
const a = process.argv.slice(process.argv[2] === '--host' ? 4 : 2), { spawnSync } = require('node:child_process');
if (a[0] === 'context') { console.log(JSON.stringify({ Host: 'unix:///var/run/docker.sock' })); process.exit(0); }
const fs = require('node:fs'), stuck = __dirname + '/stuck', runs = __dirname + '/runs';
if (a[0] === 'inspect' && fs.existsSync(stuck) && fs.existsSync(runs)) { console.log('still there'); process.exit(0); }
if (a[0] === 'inspect') { console.error('Error: No such object: ' + a.at(-1)); process.exit(1); }
if (a[0] !== 'run') process.exit(0);
fs.appendFileSync(runs, 'run\\n'); const at = a.indexOf('--entrypoint'), mount = a.find(row => row.endsWith('dst=/workspace,readonly'));
process.exit(spawnSync(process.execPath, a.slice(at + 3), { cwd: /src=([^,]+)/.exec(mount)[1], stdio: 'inherit' }).status);
`;
/** The registered quick check: the job's note must not say BAD. */
const QUICK = `const fs=require('node:fs');const text=fs.readFileSync('jobs/note-1.txt','utf8');if(text.includes('BAD')){console.error('jobs/note-1.txt: BAD is not allowed');process.exit(1)}console.log('note is fine')`;
const yes = { attest: async () => true }, DAY = 86_400_000;

async function limitedJob(over: { check?: boolean; docker?: string } = {}) {
  process.env['DECKENT_TEST_DOCKER_IMAGE'] ??= 'sha256:' + 'a'.repeat(64);
  const f = await job(['note.txt']), file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8')), policyPath = productResourcePath(f.layout, 'policy'), policy = JSON.parse(await readFile(policyPath, 'utf8'));
  const standIn = join(f.root, 'docker'); await writeFile(standIn, STAND_IN, { mode: 0o755 });
  config.approvals = { ...config.approvals, startPermit: { schemaVersion: 1, enabled: true } }; config.execution.docker.executable = over.docker ?? (image ? '/usr/bin/docker' : standIn);
  const verify = config.admission.registry.profiles[0]; config.admission.registry.profiles.push({ ...verify, id: 'quick', parameters: { ...verify.parameters, argv: ['node', '-e', QUICK] } });
  if (over.check !== false) config.execution.adoption.workerCheck = { schemaVersion: 1, id: 'quick', version: 1 };
  const save = async () => { await writeFile(file, JSON.stringify(config)); await chmod(file, 0o600); clearConfigCache(); }; await save();
  const ai = [mcpPrincipalRef(principals[0]!)], rule = (kind: string, actions: readonly string[], effect = 'allow') => ({ id: `ai-${kind}-${actions[0]}`, effect, actions, scopes: [SCOPE], principals: ai, resource: { kind, ids: 'all' } });
  policy.grants.push(rule('scope', ['inspect']), rule('run', ['create'], 'require-approval'), rule('run', ['inspect', 'reserve', 'cancel']), rule('pool', ['use']), rule('attempt', ['execute', 'evaluate', 'read-output', 'recover-output']), rule('work-target', ['use']), rule('operation', ['execute']),
    { ...rule('agent-tool', ['invoke']), resource: { kind: 'agent-tool', ids: ['read_file', 'write_file'] } }, { ...rule('agent-tool', ['invoke'], 'require-approval'), id: 'ai-shell', resource: { kind: 'agent-tool', ids: ['run_shell'] } });
  const savePolicy = async () => { await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); clearConfigCache(); }; await savePolicy();
  const ask = { workClasses: ['small', 'feature'], maxJobs: 3, maxJobsPerDay: 3, maxJobsAtOnce: 3, tasksPerJob: 1, paths: ['jobs'], until: new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10), timeZone: 'UTC', delivery: false };
  const draw = async () => { const shown = await runs.previewConfiguredStartPermit(f.project, { scopeId: SCOPE, ask }, f.options, yes); await runs.drawConfiguredStartPermit(f.project, { scopeId: SCOPE, ask, shown }, f.options, yes); return shown; };
  const { id, issuer, subject } = adapters.withMcpPrincipal(adapters.readLocalOsIdentity);
  const proposal = { schemaVersion: 1, commandId: 'mcp-1', proposalId: 'mcp-plan-1', scopeId: SCOPE, runId: 'm1', proposer: { id, issuer, subject }, source: { kind: 'human' }, budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [],
    graph: { schemaVersion: 4, revision: 1, criterionDefinitions: [criterion], tasks: [{ id: 't', kind: 'coding', workClass: 'small', dependencies: [], acceptanceCriteria: ['exit'],
      workInput: { schemaVersion: 1, title: 'Job 1', task: 'Write note 1', scope: { paths: ['jobs/note-1.txt'] }, acceptance: 'written', model: { channelId: 'fixture', modelId: 'fixture-1', auxiliaryModelIds: [] } } }] } } as unknown as RunProposal;
  const start = () => adapters.withMcpPrincipal(() => proposeRun(f.project, proposal, f.options));
  /** The worker's own tools, opened the way the service opens them for this Run. */
  const worker = async () => {
    const { store } = await openConfiguredAttemptStore(f.project, f.options), run = (await store.loadRun(SCOPE, 'm1'))!; store.close();
    const workspaceRoot = join(dirname(productResourcePath(f.layout, 'workspaces')), 'workspaces'), identity = { scopeId: SCOPE, runId: 'm1', taskId: 't', attemptId: 'a1', generation: 1, layoutRevision: f.layout.revision };
    const options = { ...config.execution.git, sourceRoot: f.target, baseRef: TARGET, workspaceRoot }; await exec('/usr/bin/mkdir', ['-p', '-m', '700', workspaceRoot]);
    const lease = await new adapters.GitWorkspaceBroker(options).allocate({ schemaVersion: 1, identity, baseCommit: String(await git(f.target, 'rev-parse', TARGET)) });
    vi.spyOn(runs, 'recheckNativeWorkerUse').mockResolvedValue({ profile: { protocol: { family: 'claude-code-stream-json' }, adapter: { id: 'headless', version: 1 } } } as never);
    const ledger = { loadRun: async () => run, load: async () => ({ identity, cancelRequested: false }), loadBoundDispatch: async () => null, loadRunReceipt: async () => null, loadRunResourceCapacity: async () => null } as never;
    const request = { protocolVersion: 1 as const, identity, workspace: lease.workspace, argv: ['unused'] };
    const fenced = { ...run, state: { kind: 'running' }, bindings: [{ identity }], progress: [{ taskId: 't', phase: 'active' }] }; (ledger as { loadRun: unknown }).loadRun = async () => fenced;
    const port = await createConfiguredNativeCliWorkerPorts(f.project, SCOPE, ledger, f.options, createConfiguredNativeCliWorkerRuntime(f.project, f.options)!).openTools(request, {} as never, new AbortController().signal, {});
    let n = 0; const call = async (name: string, args: object, stop = new AbortController()) => { const toolUseId = `call-${++n}`; return (await port.propose({ id: toolUseId, name, argumentsJson: JSON.stringify(args) }, { kind: 'claude-tool-use', toolUseId, deckentCallId: toolUseId }, stop.signal)).outcome; };
    return { port, call, workspace: lease.workspace, copies: () => readdir(join(dirname(lease.workspace), 'checks')).catch(() => []) };
  };
  const cards = async () => { const opened = await openConfiguredAttemptStore(f.project, f.options); opened.store.close(); const journal = adapters.openSqliteApprovalStore(opened.path, { busyTimeoutMs: 2000, journalMode: 'wal', durability: 'full' }); try { return journal.store.list(SCOPE, null, 100).filter(row => row.status === 'pending'); } finally { journal.close(); } };
  return { ...f, config, save, policy, savePolicy, draw, start, worker, cards };
}

it.skipIf(process.platform !== 'linux')('a worker of a job nobody watches finds its mistake with the registered check, corrects it and asks nobody', async () => {
  const f = await limitedJob(), shown = await f.draw(); expect(shown.check).toMatchObject({ id: 'quick', version: 1, command: expect.stringContaining('node -e const fs') });
  expect((await f.start()).proposal.status).toBe('accepted');
  const { call, port, workspace, copies } = await f.worker(), check = { check: 'quick' }; expect(port.session.tools.map(tool => tool.name)).toContain('run_check');
  const wrote = await call('write_file', { path: 'jobs/note-1.txt', content: 'BAD\n' }); expect(wrote.status, wrote.text).toBe('ok');
  expect((await call('run_shell', { command: 'node scripts/lint-docs.mjs' })).text).toMatch(/this job runs without asking a person.*a check you could not run keeps its role and has outcome "not-run"/u);
  const failed = await call('run_check', check); expect(failed.text).toMatch(/^\[deckent\] run_check: failed \(exit code 1\); check quick@1, 1 changed files.*\njobs\/note-1\.txt: BAD is not allowed/u);
  expect((await call('write_file', { path: 'jobs/note-1.txt', content: 'good\n' })).status).toBe('ok');
  expect((await call('run_check', check)).text).toMatch(/run_check: passed; .*It does not replace the check before delivery\.\nnote is fine/u);
  expect((await call('run_check', { check: 'verify' })).text).toContain('not run (the only registered check is "quick")');
  // What a check prints reaches the model, so its tree passes the worker's own secret gate first.
  await writeFile(join(workspace, 'jobs/key.txt'), `${'gh' + 'p_'}${'aB3dE6gH9j'.repeat(4).slice(0, 36)}\n`); expect((await call('run_check', check)).text).toMatch(/not run \(the copy holds a protected file or a secret, or could not be scanned\)/u); await unlink(join(workspace, 'jobs/key.txt'));
  expect(await copies()).toEqual([]); expect(await readFile(join(workspace, 'jobs/note-1.txt'), 'utf8')).toBe('good\n'); expect(await f.cards()).toEqual([]);
  // The installation as it is now counts: a changed check, a rule that names the tool.
  f.config.admission.registry.profiles.at(-1).parameters.argv = ['node', '-e', '0']; await f.save();
  expect((await call('run_check', check)).text).toContain('not run (the installation changed this check after the person drew the limit)');
  f.policy.grants.push({ id: 'ask-all', effect: 'require-approval', actions: ['invoke'], scopes: [SCOPE], principals: 'all', resource: { kind: 'agent-tool', ids: 'all' } }); await f.savePolicy();
  expect((await call('run_check', check)).text).toContain('error=denied-by-policy'); f.policy.grants.pop();
  f.policy.grants.push({ id: 'no-check', effect: 'deny', actions: ['invoke'], scopes: [SCOPE], principals: 'all', resource: { kind: 'agent-tool', ids: ['run_check'] } }); await f.savePolicy();
  expect((await call('run_check', check)).text).toContain('error=denied-by-policy');
  expect(await port.cancel()).toMatchObject({ effects: 'settled' });
  // Both refusals (ask for every tool, deny of this one) are in the turn's sealed record.
  const sealed = await vi.waitFor(async () => { const rows = await f.audit('policy-turn'); expect(rows).toHaveLength(1); return rows; }, 10_000);
  expect((sealed[0] as { refused: { calls: { tool: { name: string } }[] } }).refused.calls.filter(row => row.tool.name === 'run_check')).toMatchObject([{ decision: 'deny', stage: 'policy' }, { decision: 'deny', stage: 'policy' }]);
}, 120_000);

it.skipIf(process.platform !== 'linux')('a configured secret the source repository gained in its Git history after the start keeps the check from running', async () => {
  const f = await limitedJob(); await f.draw(); await f.start(); const { call, port, copies } = await f.worker(), value = `history-${'q'.repeat(20)}-value`, options = f.options as { env: Record<string, string>; secretResolver?: () => Promise<string> };
  await call('write_file', { path: 'jobs/note-1.txt', content: 'good\n' });
  const installation = resolveGlobalConfigPaths(options.env).platformPath, layer = JSON.parse(await readFile(installation, 'utf8').catch(() => '{}')); await mkdir(dirname(installation), { recursive: true, mode: 0o700 });
  await writeFile(installation, JSON.stringify({ ...layer, service: { ...layer.service, identity: { scopeId: SCOPE, serviceId: '$DECK:HISTORY_FIXTURE' } } }), { mode: 0o600 }); options.secretResolver = async () => value; clearConfigCache();
  expect((await call('run_check', { check: 'quick' })).text).toMatch(/run_check: passed/u); // configured, and nowhere in the repository
  const file = join(f.root, 'old.txt'); await writeFile(file, value); await git(f.target, 'hash-object', '-w', file);
  expect((await call('run_check', { check: 'quick' })).text).toMatch(/not run \(the copy holds a protected file or a secret/u); expect(await copies()).toEqual([]); await port.cancel();
}, 120_000);

it.skipIf(process.platform !== 'linux')('without Docker the check says that it did not run, and nothing runs on the host', async () => {
  const f = await limitedJob({ docker: '/nonexistent/docker' }); await f.draw(); await f.start();
  const { call, port } = await f.worker(); await call('write_file', { path: 'jobs/note-1.txt', content: 'good\n' });
  const answer = await call('run_check', { check: 'quick' }); expect(answer).toMatchObject({ status: 'error', text: expect.stringMatching(/not run \(.*this is no result/u) }); expect(answer.text).not.toContain('note is fine');
  expect(await port.cancel()).toMatchObject({ effects: 'settled' });
}, 120_000);

it.skipIf(process.platform !== 'linux')('a job whose start record cannot be read asks nobody, says why and gets no check', async () => {
  const f = await limitedJob(); await f.draw(); await f.start(); const load = vi.spyOn(runs, 'loadConfiguredStandingStart').mockRejectedValue(new Error('unreadable'));
  const { call, port } = await f.worker(); expect(load).toHaveBeenCalled(); expect(port.session.tools.map(tool => tool.name)).not.toContain('run_check');
  expect((await call('run_shell', { command: 'node scripts/lint-docs.mjs' })).text).toMatch(/error=approval-required \(deckent could not read how this job was started/u);
  expect(await f.cards()).toEqual([]); expect(await port.cancel()).toMatchObject({ effects: 'settled' });
}, 120_000);

it.skipIf(process.platform !== 'linux' || image !== undefined)('a check whose container is not proven gone leaves the work unsettled, and no second one starts beside it', async () => {
  const f = await limitedJob(); await f.draw(); await f.start(); await writeFile(join(f.root, 'stuck'), '');
  const { call, port } = await f.worker(); await call('write_file', { path: 'jobs/note-1.txt', content: 'good\n' });
  for (let n = 0; n < 2; n++) expect(await call('run_check', { check: 'quick' })).toMatchObject({ status: 'error', text: expect.stringMatching(/run_check: unknown \(its container deckent-env-[a-f0-9]{64} could not be proven removed/u) });
  expect(await readFile(join(f.root, 'runs'), 'utf8')).toBe('run\n'); expect(await port.cancel()).toMatchObject({ effects: 'unknown' });
}, 120_000);

it.skipIf(process.platform !== 'linux')('a call cancelled while its copy is scanned stops there and starts no container', async () => {
  const f = await limitedJob(); await f.draw(); await f.start(); const { call, port, copies } = await f.worker(); await call('write_file', { path: 'jobs/note-1.txt', content: 'good\n' });
  const stop = new AbortController(), scan = adapters.scanWorkerTree, seen = vi.fn(); vi.spyOn(adapters, 'scanWorkerTree').mockImplementation(async (...args) => { stop.abort(); return await scan(...args).then(value => { seen(); return value; }); });
  expect((await call('run_check', { check: 'quick' }, stop)).status).toBe('error'); await vi.waitFor(async () => expect(await copies()).toEqual([]), 10_000);
  expect(adapters.scanWorkerTree).toHaveBeenCalledOnce(); expect(seen).not.toHaveBeenCalled(); if (!image) await expect(readFile(join(f.root, 'runs'))).rejects.toMatchObject({ code: 'ENOENT' }); await port.cancel();
}, 120_000);

it.skipIf(process.platform !== 'linux')('a check whose own script this job changed says so', async () => {
  const f = await limitedJob(); f.config.admission.registry.profiles.at(-1).parameters.argv = ['node', '-e', QUICK, 'note.txt']; await f.save(); await f.draw(); await f.start();
  const { call, port, workspace } = await f.worker(); await call('write_file', { path: 'jobs/note-1.txt', content: 'good\n' });
  expect((await call('run_check', { check: 'quick' })).text).not.toContain('changed the code');
  await writeFile(join(workspace, 'note.txt'), 'changed\n'); expect((await call('run_check', { check: 'quick' })).text).toMatch(/run_check: passed; .*this job changed the code of this check \(note\.txt\)/u); await port.cancel();
}, 120_000);

it.skipIf(process.platform !== 'linux')('a limit drawn before the check was set gives its jobs none', async () => {
  const f = await limitedJob({ check: false }); expect((await f.draw()).check).toBeUndefined(); await f.start();
  f.config.execution.adoption.workerCheck = { schemaVersion: 1, id: 'quick', version: 1 }; await f.save();
  const { call, port } = await f.worker(); expect(port.session.tools.map(tool => tool.name)).not.toContain('run_check'); expect((await call('run_check', { check: 'quick' })).text).toContain('error=unknown-tool'); await port.cancel();
}, 120_000);
