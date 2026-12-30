import { chmod, cp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createConfiguredRuntimeClient, executeBackup, inspectRunProposal, proposeRun } from '../../../src/index.js';
import { localPermitEpoch, readLocalOsIdentity, withLocalPrincipalChannel, withMcpPrincipal } from '#adapters/index.js';
import { drawConfiguredStartPermit, inspectConfiguredStartPermit, previewConfiguredStartPermit, withdrawConfiguredStartPermit } from '#composition/core/runs/index.js';
import { approvalSubject, mcpPrincipalRef, standingDecision, type RunProposal } from '#domain/index.js';
import { RunSessionRegistry } from '#engine/index.js';
import { clearConfigCache, loadConfig, productResourcePath } from '#platform/index.js';
import { createWorklineLedgerPorts } from '#surfaces/core/cli-terminal/index.js';
import { startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import { attemptActions, criterion, exec, git, principals, TARGET } from '../support/delivery-queue-fixture.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { livePty } from '../support/live-pty.js';
import { worker } from '../support/container-coding-worker.js';
import { OTHER_BUILD, service } from '../support/service-build.js';
import { BEAT, closeJobs, job, SCOPE, stateModelEvidence, until } from '../support/work-permit-job.js';

// Owner 375 end to end: the built CLI on the person's own terminal, the real service, its socket peer, policy, approvals and Docker worker. The coding template
// compiles to a container command instead of a provider's CLI, as in the job permit's own walk.
vi.mock('#platform/index.js', async original => (await import('../support/service-build.js')).withServiceBuild(original as () => Promise<object>));
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
/** While held, no service loop begins another pass: what still happens is the request's own work, on its own fresh reads. */
const loops = vi.hoisted(() => ({ held: false }));
vi.mock('#composition/core/runtime/index.js', async original => { const real = await original<typeof import('#composition/core/runtime/index.js')>();
  return { ...real, abortableRuntimeWait: async (ms: number, signal: AbortSignal) => { do await real.abortableRuntimeWait(ms, signal); while (loops.held && !signal.aborted); } }; });
beforeAll(stateModelEvidence); const clients: Client[] = [], spies: { mockRestore(): void }[] = [];
afterEach(async () => { loops.held = false; for (const spy of spies.splice(0)) spy.mockRestore(); worker.workMs = 0; await Promise.all(clients.splice(0).map(client => client.close())); await closeJobs(); }, 60_000);
const until_ = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

/** The shared installation (its own job `r1` was answered on a card), with the setting on and the first-run rules of an MCP client. */
async function installation(on = true) {
  const f = await job(['note.txt']), file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8')), policyPath = productResourcePath(f.layout, 'policy'), policy = JSON.parse(await readFile(policyPath, 'utf8')), ai = [mcpPrincipalRef(principals[0]!)];
  config.approvals = { ...config.approvals, startPermit: { schemaVersion: 1, enabled: on } };
  const [verify] = config.admission.registry.profiles; config.admission.registry.profiles.push({ ...verify, id: 'quick' }); config.execution.adoption.workerCheck = { schemaVersion: 1, id: 'quick', version: 1 }; // every limit here seals a worker check
  await writeFile(file, JSON.stringify(config)); await chmod(file, 0o600);
  const rule = (kind: string, actions: readonly string[], effect = 'allow', who: readonly object[] = ai) => ({ id: `extra-${kind}-${who === ai ? 'ai' : 'person'}-${effect}`, effect, actions, scopes: [SCOPE], principals: who, resource: { kind, ids: 'all' } });
  policy.grants.push(rule('scope', ['inspect']), rule('run', ['create'], 'require-approval'), rule('run', ['inspect', 'reserve', 'cancel']), rule('pool', ['use']), rule('attempt', attemptActions), rule('work-target', ['use']), rule('run', ['cancel'], 'allow', principals), { ...rule('backup', ['create', 'verify', 'restore'], 'allow', principals), scopes: 'all' });
  await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); await writeFile(productResourcePath(f.layout, 'bindings'), JSON.stringify({ schemaVersion: 1, revision: 'b', bindings: [] }), { mode: 0o600 }); clearConfigCache(); // a backup carries both
  const { id, issuer, subject } = withMcpPrincipal(readLocalOsIdentity), proposal = (n: number, over: object = {}) => ({ schemaVersion: 1, commandId: `mcp-${n}`, proposalId: `mcp-plan-${n}`, scopeId: SCOPE, runId: `m${n}`, proposer: { id, issuer, subject }, source: { kind: 'human' }, budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [],
    graph: { schemaVersion: 4, revision: 1, criterionDefinitions: [criterion], tasks: [{ id: 't', kind: 'coding', workClass: 'small', dependencies: [], acceptanceCriteria: ['exit'],
      workInput: { schemaVersion: 1, title: `Job ${n}`, task: `Write note ${n}`, scope: { paths: [`jobs/note-${n}.txt`] }, acceptance: 'written', model: { channelId: 'fixture', modelId: 'fixture-1', auxiliaryModelIds: [] } } }] }, ...over }) as unknown as RunProposal;
  /** The real MCP server in its own session: no terminal, whoever runs this suite. The service must be running. */
  const connect = async (project = f.project) => { const client = new Client({ name: 'start-limit', version: '1' }); clients.push(client);
    await client.connect(new StdioClientTransport({ command: 'setsid', args: [process.execPath, resolve('dist/composition/core/mcp/internal/entry.js'), '--project', project], env: f.options.env as Record<string, string>, cwd: project, stderr: 'pipe' })); return client; };
  let mcp: Client | undefined; const call = async (input: object) => await (mcp ??= await connect()).callTool({ name: 'propose_run', arguments: input as Record<string, unknown> });
  const propose = async (n: number, over?: object) => { const answer = await call(proposal(n, over)); expect(answer.isError, JSON.stringify(answer)).toBeFalsy(); return answer.structuredContent as unknown as Awaited<ReturnType<typeof proposeRun>>; };
  const run = async (runId: string) => { const { store } = await openConfiguredAttemptStore(f.project, f.options); try { return await store.loadRun(SCOPE, runId); } finally { store.close(); } };
  return { ...f, proposal, connect, call, propose, run };
}
const DRAW = ['permit', 'draw', '--scope', SCOPE, '--class', 'small,feature', '--total', '3', '--day', '3', '--at-once', '3', '--tasks', '1', '--path', 'jobs', '--until', until_, '--timezone', 'UTC'];

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('a start limit drawn at the terminal', { timeout: 240_000 }, () => {
  it('three jobs start with one MCP call each and no card, the fourth asks, and taking the limit back stops the open ones except the kept one', async () => {
    const decided = vi.spyOn(RunSessionRegistry.prototype, 'decision'); spies.push(decided);
    const f = await installation(); await f.start();
    const draw = f.command(...DRAW); await draw.shows('Let jobs start without asking you'); await draw.shows('every delivery still asks you'); await draw.type('y'); await draw.shows('The limit is drawn.');
    for (const n of [1, 2, 3]) { const started = await f.propose(n); expect(started.proposal.status, JSON.stringify(started.proposal.reason)).toBe('accepted'); expect(started.proposal.binding.origin).toBe('no-person-witness'); }
    await until(() => f.run('m1'), value => value?.state.kind === 'terminal', 'a started job works to its end', f.notes); expect((await f.run('m1'))!.state).toMatchObject({ outcome: 'completed' });
    // The service holds each start as an answer it saw given, bound to that answer's own command, not as a question still open.
    expect(decided.mock.calls.map(([, record]) => [standingDecision(record.decision)?.basis, approvalSubject(record.request)])).toMatchObject(['m1', 'm2', 'm3'].map(runId => ['standing-permit', { runId }]));
    const fourth = await f.propose(4); expect(decided).toHaveBeenCalledTimes(3); expect(fourth.proposal.status).toBe('pending'); expect(await f.run('m4')).toBeNull();
    const status = f.command('permit', 'status', '--scope', SCOPE); await status.shows('Used: 3 of 3 in all');
    const back = f.command('permit', 'withdraw', '--scope', SCOPE); await back.shows('Take the start limit back?'); await back.type('y'); await back.shows('The start limit is taken back');
    const after = f.command('permit', 'status', '--scope', SCOPE); await after.shows('taken back, drawn by'); expect((await f.propose(5)).proposal.status).toBe('pending');
    // Another terminal still shows the first limit when a second one is drawn: its yes takes nothing back, and the first one's jobs are not the second one's.
    const yes = { attest: async () => true }, first = (await inspectConfiguredStartPermit(f.project, SCOPE, f.options)).status!.permit, again = f.command(...DRAW); await again.shows('Let jobs start without asking you'); await again.type('y'); await again.shows('The limit is drawn.');
    await expect(withdrawConfiguredStartPermit(f.project, { scopeId: SCOPE, shown: first }, f.options, yes)).rejects.toMatchObject({ code: 'APPROVAL_STALE' });
    const second = (await inspectConfiguredStartPermit(f.project, SCOPE, f.options)).status!; expect(second).toMatchObject({ state: 'active', started: 0 }); expect(await withdrawConfiguredStartPermit(f.project, { scopeId: SCOPE, shown: second.permit }, f.options, yes)).toEqual([]);
  });

  it.each([['of another build', OTHER_BUILD], ['that names no build', null]] as const)('a service %s is given no proposal it could start without a card, and permit status says what it may still do; a renewed one starts the job as before', async (_name, build) => {
    service.build = build; const f = await installation(), draw = f.command(...DRAW); await draw.shows('Let jobs start without asking you'); await draw.type('y'); await draw.shows('The limit is drawn.'); const stop = await f.start();
    const answer = await f.call(f.proposal(1)); expect(answer.isError, JSON.stringify(answer)).toBe(true); expect(JSON.stringify(answer)).toContain('RUNTIME_SERVICE_BUILD_MISMATCH');
    const { id, issuer, subject } = readLocalOsIdentity(), path = join(f.project, 'own.json'); await writeFile(path, JSON.stringify(f.proposal(2, { proposer: { id, issuer, subject } }))); await f.command('run', 'propose', '--proposal', path).shows('not the same build');
    for (const runId of ['m1', 'm2']) { expect(await f.run(runId)).toBeNull(); expect(await inspectRunProposal(f.project, { schemaVersion: 1, scopeId: SCOPE, runId, commandId: runId.replace('m', 'mcp-') }, f.options)).toBeNull(); }
    const status = f.command('permit', 'status', '--scope', SCOPE); await status.shows('that service may still start and deliver jobs'); await status.shows('active, drawn by'); const json = f.command('permit', 'status', '--scope', SCOPE, '--json'); await json.shows('"mayUseEarlierPermits":true');
    await stop(); service.build = undefined; await f.start(); expect((await f.propose(1)).proposal.status).toBe('accepted');
    const after = f.command('permit', 'status', '--scope', SCOPE); await after.shows('active, drawn by'); expect(after.output()).not.toContain('not the same build');
  });

  it('open jobs are stopped safely when the limit is taken back, and the named one is kept', async () => {
    worker.workMs = 12_000; const f = await installation(), draw = f.command(...DRAW); await draw.shows('Let jobs start without asking you'); await draw.type('y'); await draw.shows('The limit is drawn.');
    await f.start(); for (const n of [1, 2]) expect((await f.propose(n)).proposal.status).toBe('accepted');
    const back = f.command('permit', 'withdraw', '--scope', SCOPE, '--keep', 'm2'); await back.shows('This job keeps running: m2'); await back.type('y'); await back.shows('Job m1 was asked to stop.');
    const end = async (runId: string) => (await until(() => f.run(runId), value => value?.state.kind === 'terminal', `${runId} ends`, f.notes))!.state;
    expect(await end('m1')).toMatchObject({ outcome: 'cancelled' }); expect(await end('m2')).toMatchObject({ outcome: 'completed' });
  });

  it('with every service loop asleep a denial of the policy and a limit taken back still stop the next start and the next delivery', async () => {
    const f = await installation(), policyPath = productResourcePath(f.layout, 'policy'), before = await readFile(policyPath, 'utf8'), ai = [mcpPrincipalRef(principals[0]!)], settle = () => new Promise(resolve => setTimeout(resolve, BEAT * 25));
    const deny = async (kind: string, actions: readonly string[], who: readonly object[]) => { const policy = JSON.parse(before); policy.grants.push({ id: 'company-ban', effect: 'deny', actions, scopes: [SCOPE], principals: who, resource: { kind, ids: 'all' } }); await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); };
    const allow = () => writeFile(policyPath, before, { mode: 0o600 }), waits = (runId: string) => until(f.tickets, rows => rows.some(row => row.identity.runId === runId && row.state === 'awaiting-confirmation'), `${runId} waits`, f.notes);
    const draw = f.command(...DRAW, '--delivery'); await draw.shows('Let jobs start without asking you'); await draw.type('y'); await draw.shows('The limit is drawn.'); await f.start(); await waits('r1');
    // The way itself needs no pass: the waiting part of the job permit is delivered with the loops asleep.
    loops.held = true; await settle(); const open = await f.terminal(BEAT); await until(f.head, head => head !== f.base, 'r1 is delivered', f.notes); await open.close();
    loops.held = false; expect((await f.propose(1)).proposal.status).toBe('accepted'); await waits('m1'); loops.held = true; await settle(); const head = await f.head();
    await deny('work-target', ['adopt'], principals); const banned = await f.terminal(BEAT); await settle(); expect(await f.head()).toBe(head); await banned.close(); await allow();
    await deny('run', ['create'], ai); expect(JSON.stringify(await f.call(f.proposal(2)))).toContain('POLICY_DENIED'); expect(await f.run('m2')).toBeNull(); await allow();
    await withdrawConfiguredStartPermit(f.project, { scopeId: SCOPE, shown: (await inspectConfiguredStartPermit(f.project, SCOPE, f.options)).status!.permit }, f.options, { attest: async () => true });
    expect((await f.propose(3)).proposal.status).toBe('pending'); expect(await f.run('m3')).toBeNull(); const back = await f.terminal(BEAT); await settle(); expect(await f.head()).toBe(head); await back.close();
  });

  it('nobody but a person at a terminal draws or takes back, a caller cannot name its own origin, and with the setting off the same job asks', async () => {
    const f = await installation(); await f.start(); const ask = { workClasses: ['small', 'feature'], maxJobs: 3, maxJobsPerDay: 3, maxJobsAtOnce: 3, tasksPerJob: 1, paths: ['jobs'], until: until_, timeZone: 'UTC', delivery: false }, yes = { attest: async () => true }, no = { attest: async () => false }, refused = { code: 'AUTHORITY_WITNESS_REQUIRED' };
    const shown = await previewConfiguredStartPermit(f.project, { scopeId: SCOPE, ask }, f.options, yes);
    for (const [witness, through] of [[no, (work: () => Promise<unknown>) => work()], [yes, withMcpPrincipal]] as const) {
      await expect(through(() => previewConfiguredStartPermit(f.project, { scopeId: SCOPE, ask }, f.options, witness))).rejects.toMatchObject(refused);
      await expect(through(() => drawConfiguredStartPermit(f.project, { scopeId: SCOPE, ask, shown }, f.options, witness))).rejects.toMatchObject(refused);
      await expect(through(() => withdrawConfiguredStartPermit(f.project, { scopeId: SCOPE, shown: { permitId: '0'.repeat(64), digest: '0'.repeat(64) } }, f.options, witness))).rejects.toMatchObject(refused);
    }
    const marked = f.command('permit', 'status', '--scope', SCOPE); await marked.shows('No start limit has been drawn');
    // Who may not read approvals could not take the limit back, so they do not draw it either.
    const policyPath = productResourcePath(f.layout, 'policy'), before = await readFile(policyPath, 'utf8'), narrowed = JSON.parse(before);
    narrowed.grants.push({ id: 'no-approval-read', effect: 'deny', actions: ['inspect'], scopes: [SCOPE], principals, resource: { kind: 'approval', ids: 'all' } }); await writeFile(policyPath, JSON.stringify(narrowed), { mode: 0o600 }); clearConfigCache();
    for (const blocked of [() => previewConfiguredStartPermit(f.project, { scopeId: SCOPE, ask }, f.options, yes), () => drawConfiguredStartPermit(f.project, { scopeId: SCOPE, ask, shown }, f.options, yes)]) await expect(blocked()).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
    await writeFile(policyPath, before, { mode: 0o600 }); clearConfigCache();
    // What the person saw is what is sealed: any other terms are refused.
    await expect(drawConfiguredStartPermit(f.project, { scopeId: SCOPE, ask, shown: { ...shown, maxJobs: 9 } }, f.options, yes)).rejects.toMatchObject({ code: 'APPROVAL_STALE' });
    await drawConfiguredStartPermit(f.project, { scopeId: SCOPE, ask, shown }, f.options, yes);
    expect(JSON.stringify(await f.call(f.proposal(1, { origin: 'no-person-witness' })))).toContain('MCP_INPUT_INVALID'); expect(await f.run('m1')).toBeNull();
    // The person at their own terminal, with the limit open: their job asks them, as before.
    const { id, issuer, subject } = readLocalOsIdentity(), own = f.proposal(2, { commandId: 'own', proposer: { id, issuer, subject } }), path = join(f.project, 'own.json'); await writeFile(path, JSON.stringify(own));
    const typed = f.command('run', 'propose', '--proposal', path); await typed.shows('mcp-plan-2');
    const { proposal: kept } = await until(() => inspectRunProposal(f.project, { schemaVersion: 1, scopeId: SCOPE, runId: 'm2', commandId: 'own' }, f.options), value => value.proposal !== null, 'the proposal is recorded'); expect(kept).toMatchObject({ status: 'pending', binding: { origin: 'person-witnessed' } }); expect(await f.run('m2')).toBeNull();
    // Desktop and chat work has a person in front of it: no source is recorded, so it asks.
    const person = (n: number) => f.proposal(n, { proposer: { id, issuer, subject } });
    for (const asked of [await withLocalPrincipalChannel(undefined, () => proposeRun(f.project, person(5), f.options), undefined, 'desktop'), await proposeRun(f.project, person(6), f.options, () => undefined)]) { expect(asked.proposal.status).toBe('pending'); expect(asked.proposal.binding).not.toHaveProperty('origin'); }
    const inside = await f.propose(3); expect(inside.proposal.status).toBe('accepted'); expect(inside.proposal.binding.origin).toBe('no-person-witness');
    // Both places a person reads the record say nobody was asked.
    const { store } = await openConfiguredAttemptStore(f.project, f.options), approvalId = (await store.loadRun(SCOPE, 'm3'))!.authority!.approval!.approvalId; store.close();
    await f.command('approval', 'inspect', approvalId, '--scope', SCOPE).shows('Allowed by a standing limit; no person was asked');
    const client = createConfiguredRuntimeClient(f.project, f.options), ledger = createWorklineLedgerPorts({ root: f.project, scopeId: SCOPE, options: f.options, locale: 'en', inspectWorkers: async () => { throw new Error('unused'); }, inspectRun: async () => { throw new Error('unused'); }, listApprovals: async (input: unknown) => await client.listApprovals(input as never), decideApproval: async () => { throw new Error('read only'); } } as never);
    expect((await ledger!.listApprovalPage!(null)).items.find(row => row.approvalId === approvalId)).toMatchObject({ deciderLabel: 'Allowed by a standing limit; no person was asked' });
    const file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8')); config.approvals.startPermit.enabled = false; await writeFile(file, JSON.stringify(config)); clearConfigCache();
    const off = await f.propose(4); expect(off.proposal.status).toBe('pending'); expect(off.proposal.binding).not.toHaveProperty('origin');
  });

  it.each(['the job permit of the plan card', 'the start limit'] as const)('backup, take back, restore over the same folder (waiting delivery from %s): no job starts and nothing is delivered by itself, not even after the settings go off and on; a new limit works and a service restart keeps it', async source => {
    const f = await installation(), phrase = 'CANARY-start-limit', set = join(f.root, 'set'), command = { schemaVersion: 1, scopeId: SCOPE } as const, yes = { attest: async () => true }, limit = async () => (await inspectConfiguredStartPermit(f.project, SCOPE, f.options)).status!;
    const drawIt = async () => { const draw = f.command(...DRAW, '--delivery'); await draw.shows('Let jobs start without asking you'); await draw.shows('- jobs'); await draw.shows('quick (version 1)'); await draw.type('y'); await draw.shows('The limit is drawn.'); };
    const epoch = () => localPermitEpoch(f.layout), waiting = (runId: string) => until(f.tickets, rows => rows.some(row => row.identity.runId === runId && row.state === 'awaiting-confirmation'), `${runId} waits`, f.notes);
    let stop = await f.start(); await drawIt(); const held = source === 'the start limit' ? 'm1' : 'r1';
    if (held === 'm1') { const open = await f.terminal(BEAT); await until(f.head, head => head !== f.base, 'r1 is delivered', f.notes); await open.close(); } // the same way in delivers by itself before the backup
    expect((await f.propose(1)).proposal.status).toBe('accepted'); await waiting(held); await until(() => f.run('m1'), run => run?.state.kind === 'terminal', 'm1 ends', f.notes); await stop();
    const decided = (await f.audit('work-permit-decision')).length;
    await executeBackup(f.project, { ...command, action: 'create', set }, phrase, f.options); const head = await f.head(), before = await epoch(), { permit } = await limit(); expect(before).toMatch(/^[a-f0-9]{64}$/u);
    await withdrawConfiguredStartPermit(f.project, { scopeId: SCOPE, shown: permit }, f.options, yes); expect((await limit()).state).toBe('withdrawn');
    const restore = async () => { await executeBackup(f.project, { ...command, action: 'restore', set, target: f.project, confirmTarget: f.project }, phrase, f.options); clearConfigCache(); };
    await restore(); const first = await epoch(); await restore(); const after = await epoch(); expect(new Set([before, first, after]).size).toBe(3); // every return has its own
    expect(await limit()).toMatchObject({ state: 'restored', permit: { permitId: permit.permitId } }); // the taking back is not in the backup
    await f.command('permit', 'status', '--scope', SCOPE).shows('deckent was restored from a backup');
    stop = await f.start(); const asked = async (n: number) => { const { proposal } = await f.propose(n); expect(proposal.status).toBe('pending'); expect(await f.run(`m${n}`)).toBeNull(); };
    await asked(2); const terminal = await f.terminal(BEAT);
    // The service makes the waiting part's ticket no more: the terminal names it with the way to its card, and its view does not say to wait for the service.
    await terminal.shows('awaits your approval.'); await terminal.shows('no longer works.'); expect((await f.tickets()).filter(row => row.identity.runId === held).at(-1)).toMatchObject({ state: 'parked', nextAction: 'prepare-current', responsibility: 'human' });
    const file = join(f.project, '.deckent/config.json'), turn = async (enabled: boolean) => { const config = JSON.parse(await readFile(file, 'utf8')); config.approvals.startPermit.enabled = enabled; config.execution.adoption.workPermit.enabled = enabled; await writeFile(file, JSON.stringify(config)); clearConfigCache(); };
    await turn(false); await asked(3); await turn(true); await asked(4);
    await new Promise(resolve => setTimeout(resolve, BEAT * 25)); expect(await f.head()).toBe(head); expect(await f.audit('work-permit-decision')).toHaveLength(decided);
    await drawIt(); expect((await limit()).state).toBe('active'); expect((await f.propose(5)).proposal.status).toBe('accepted'); await stop(); await f.start(); expect(await epoch()).toBe(after); expect((await f.propose(6)).proposal.status).toBe('accepted');
    // The new limit delivers its own job, and still nothing of the old work.
    const files = async () => String(await git(f.target, 'ls-tree', '-r', '--name-only', TARGET)).split('\n'); await until(files, rows => rows.includes('jobs/note-6.txt'), 'the new job is delivered', f.notes);
    expect(await files()).not.toContain('jobs/note-1.txt'); expect(await git(f.target, 'show', `${TARGET}:note.txt`)).toBe(await git(f.target, 'show', `${head}:note.txt`)); await terminal.close();
  });

  it('the data folder put back by hand from an older copy, without its identity folder: the new identity starts and delivers nothing by itself', async () => {
    const f = await installation(), stop = await f.start(), yes = { attest: async () => true }, aside = `${f.data}-aside`, identity = productResourcePath(f.layout, 'installationIdentity'), epoch = () => localPermitEpoch(f.layout);
    const ask = { workClasses: ['small', 'feature'], maxJobs: 3, maxJobsPerDay: 3, maxJobsAtOnce: 3, tasksPerJob: 1, paths: ['jobs'], until: until_, timeZone: 'UTC', delivery: true }, shown = await previewConfiguredStartPermit(f.project, { scopeId: SCOPE, ask }, f.options, yes);
    await drawConfiguredStartPermit(f.project, { scopeId: SCOPE, ask, shown }, f.options, yes); await until(f.tickets, rows => rows.some(row => row.state === 'awaiting-confirmation'), 'r1 waits', f.notes); await stop();
    await cp(f.data, aside, { recursive: true }); const head = await f.head(), old = await epoch(), id = async () => JSON.parse(await readFile(join(identity, 'identity.json'), 'utf8')).installationId as string, first = await id();
    await withdrawConfiguredStartPermit(f.project, { scopeId: SCOPE, shown: (await inspectConfiguredStartPermit(f.project, SCOPE, f.options)).status!.permit }, f.options, yes);
    await rename(f.data, `${f.data}-old`); await cp(aside, f.data, { recursive: true }); await rm(identity, { recursive: true }); clearConfigCache();
    await f.start(); expect.soft((await f.propose(1)).proposal.status, 'automatic start').toBe('pending'); expect(await id()).not.toBe(first);
    const terminal = await f.terminal(BEAT); await new Promise(resolve => setTimeout(resolve, BEAT * 30)); expect.soft(await f.head(), 'automatic delivery').toBe(head); await terminal.close();
    expect(await epoch()).toMatch(/^[a-f0-9]{64}$/u); expect(await epoch()).not.toBe(old); expect((await inspectConfiguredStartPermit(f.project, SCOPE, f.options)).status!.state).toBe('restored');
  });

  it.each([['a restore into another folder', 'keep'], ['a restore into another folder', 'new'], ['a folder copied by hand', 'keep'], ['a folder copied by hand', 'new']] as const)('%s starts and delivers nothing by itself (init identity --%s); a plain init and a service restart keep the epoch', async (way, choice) => {
    const f = await installation(), phrase = 'CANARY-start-limit', set = join(f.root, 'set'), copy = join(f.root, 'copy'), command = { schemaVersion: 1, scopeId: SCOPE } as const, stop = await f.start();
    const ask = { workClasses: ['small', 'feature'], maxJobs: 3, maxJobsPerDay: 3, maxJobsAtOnce: 3, tasksPerJob: 1, paths: ['jobs'], until: until_, timeZone: 'UTC', delivery: true }, yes = { attest: async () => true }, shown = await previewConfiguredStartPermit(f.project, { scopeId: SCOPE, ask }, f.options, yes);
    await drawConfiguredStartPermit(f.project, { scopeId: SCOPE, ask, shown }, f.options, yes); await until(f.tickets, rows => rows.some(row => row.state === 'awaiting-confirmation'), 'r1 waits', f.notes); await stop();
    await executeBackup(f.project, { ...command, action: 'create', set }, phrase, f.options); const head = await f.head();
    if (way === 'a folder copied by hand') { // the limit still works where it was copied from, and its epoch file comes along
      const data = join(f.root, 'copied-data'), file = join(copy, '.deckent/config.json'); await cp(f.project, copy, { recursive: true }); await cp(f.data, data, { recursive: true });
      const config = JSON.parse(await readFile(file, 'utf8')); config.layout.root = data; await writeFile(file, JSON.stringify(config));
    } else {
      await git(f.root, 'clone', '-q', f.project, copy);
      await withdrawConfiguredStartPermit(f.project, { scopeId: SCOPE, shown: (await inspectConfiguredStartPermit(f.project, SCOPE, f.options)).status!.permit }, f.options, yes);
      await executeBackup(f.project, { ...command, action: 'restore', set, target: copy, confirmTarget: copy }, phrase, f.options);
    }
    const layout = (await loadConfig(copy, { ...f.options, heal: false })).productLayout, epoch = () => localPermitEpoch(layout), brought = await epoch(); expect(brought === await localPermitEpoch(f.layout)).toBe(way === 'a folder copied by hand');
    const identity = livePty([process.execPath, resolve('dist/composition/core/cli/internal/entry.js'), 'init', 'identity', `--${choice}`, '--lang', 'en'], copy, { ...f.options.env, TERM: 'xterm-256color' });
    await identity.shows('Current installationId'); await identity.shows('earlier automatic start and delivery permits are closed'); await identity.close(); clearConfigCache();
    const settled = await epoch(); expect(settled).toMatch(/^[a-f0-9]{64}$/u); expect(settled).not.toBe(brought);
    await exec(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), 'init', '--lang', 'en'], { cwd: copy, env: { ...f.options.env, PATH: process.env.PATH } }); expect(await epoch()).toBe(settled);
    expect((await inspectConfiguredStartPermit(copy, SCOPE, f.options)).status!.state).toBe('restored');
    const service = await startConfiguredRuntimeService(copy, { onPage() {}, onError() {} }, f.options), pty = livePty([process.execPath, resolve('tests/fixtures/permit-terminal-application.mjs'), String(BEAT)], copy, f.options.env);
    try {
      await pty.shows('READY'); const client = await f.connect(copy), send = async (n: number) => await client.callTool({ name: 'propose_run', arguments: f.proposal(n) as unknown as Record<string, unknown> }), status = (answer: Awaited<ReturnType<typeof send>>) => (answer.structuredContent as { proposal?: { status: string } } | undefined)?.proposal?.status;
      const first = await send(1); expect(status(first), JSON.stringify(first)).toBe('pending');
      const { store } = await openConfiguredAttemptStore(copy, f.options); try { expect(await store.loadRun(SCOPE, 'm1')).toBeNull(); } finally { store.close(); }
      await new Promise(resolve => setTimeout(resolve, BEAT * 25)); expect(await git(f.target, 'rev-parse', TARGET)).toBe(head);
      const again = await previewConfiguredStartPermit(copy, { scopeId: SCOPE, ask }, f.options, yes); await drawConfiguredStartPermit(copy, { scopeId: SCOPE, ask, shown: again }, f.options, yes); expect(status(await send(2))).toBe('accepted'); // the copy can start jobs: only the old limit is closed
    } finally { await pty.close(); await service.stop(); await service.done; }
    expect(await epoch()).toBe(settled);
  });
});
