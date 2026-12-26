import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createConfiguredRuntimeClient, inspectRunProposal, proposeRun } from '../../../src/index.js';
import { readLocalOsIdentity, withLocalPrincipalChannel, withMcpPrincipal } from '#adapters/index.js';
import { drawConfiguredStartPermit, inspectConfiguredStartPermit, previewConfiguredStartPermit, withdrawConfiguredStartPermit } from '#composition/core/runs/index.js';
import { approvalSubject, mcpPrincipalRef, standingDecision, type RunProposal } from '#domain/index.js';
import { RunSessionRegistry } from '#engine/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { createWorklineLedgerPorts } from '#surfaces/core/cli-terminal/index.js';
import { attemptActions, criterion, principals } from '../support/delivery-queue-fixture.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { worker } from '../support/container-coding-worker.js';
import { closeJobs, job, SCOPE, stateModelEvidence, until } from '../support/work-permit-job.js';

// Owner 375 end to end: the built CLI on the person's own terminal, the real service, its socket peer, policy, approvals and Docker worker. The coding template
// compiles to a container command instead of a provider's CLI, as in the job permit's own walk.
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); const clients: Client[] = [], spies: { mockRestore(): void }[] = [];
afterEach(async () => { for (const spy of spies.splice(0)) spy.mockRestore(); worker.workMs = 0; await Promise.all(clients.splice(0).map(client => client.close())); await closeJobs(); }, 60_000);
const until_ = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

/** The shared installation (its own job `r1` was answered on a card), with the setting on and the first-run rules of an MCP client. */
async function installation(on = true) {
  const f = await job(['note.txt']), file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8')), policyPath = productResourcePath(f.layout, 'policy'), policy = JSON.parse(await readFile(policyPath, 'utf8')), ai = [mcpPrincipalRef(principals[0]!)];
  config.approvals = { ...config.approvals, startPermit: { schemaVersion: 1, enabled: on } }; await writeFile(file, JSON.stringify(config));
  const rule = (kind: string, actions: readonly string[], effect = 'allow', who: readonly object[] = ai) => ({ id: `extra-${kind}-${who === ai ? 'ai' : 'person'}-${effect}`, effect, actions, scopes: [SCOPE], principals: who, resource: { kind, ids: 'all' } });
  policy.grants.push(rule('scope', ['inspect']), rule('run', ['create'], 'require-approval'), rule('run', ['inspect', 'reserve', 'cancel']), rule('pool', ['use']), rule('attempt', attemptActions), rule('work-target', ['use']), rule('run', ['cancel'], 'allow', principals));
  await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); clearConfigCache();
  const { id, issuer, subject } = withMcpPrincipal(readLocalOsIdentity), proposal = (n: number, over: object = {}) => ({ schemaVersion: 1, commandId: `mcp-${n}`, proposalId: `mcp-plan-${n}`, scopeId: SCOPE, runId: `m${n}`, proposer: { id, issuer, subject }, source: { kind: 'human' }, budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [],
    graph: { schemaVersion: 4, revision: 1, criterionDefinitions: [criterion], tasks: [{ id: 't', kind: 'coding', workClass: 'small', dependencies: [], acceptanceCriteria: ['exit'],
      workInput: { schemaVersion: 1, title: `Job ${n}`, task: `Write note ${n}`, scope: { paths: [`note-${n}.txt`] }, acceptance: 'written', model: { channelId: 'fixture', modelId: 'fixture-1', auxiliaryModelIds: [] } } }] }, ...over }) as unknown as RunProposal;
  /** The real MCP server in its own session: no terminal, whoever runs this suite. The service must be running. */
  const connect = async () => { const client = new Client({ name: 'start-limit', version: '1' }); clients.push(client);
    await client.connect(new StdioClientTransport({ command: 'setsid', args: [process.execPath, resolve('dist/composition/core/mcp/internal/entry.js'), '--project', f.project], env: f.options.env as Record<string, string>, cwd: f.project, stderr: 'pipe' })); return client; };
  let mcp: Client | undefined; const call = async (input: object) => await (mcp ??= await connect()).callTool({ name: 'propose_run', arguments: input as Record<string, unknown> });
  const propose = async (n: number, over?: object) => { const answer = await call(proposal(n, over)); expect(answer.isError, JSON.stringify(answer)).toBeFalsy(); return answer.structuredContent as unknown as Awaited<ReturnType<typeof proposeRun>>; };
  const run = async (runId: string) => { const { store } = await openConfiguredAttemptStore(f.project, f.options); try { return await store.loadRun(SCOPE, runId); } finally { store.close(); } };
  return { ...f, proposal, call, propose, run };
}
const DRAW = ['permit', 'draw', '--scope', SCOPE, '--class', 'small,feature', '--total', '3', '--day', '3', '--at-once', '3', '--tasks', '1', '--until', until_, '--timezone', 'UTC'];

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

  it('open jobs are stopped safely when the limit is taken back, and the named one is kept', async () => {
    worker.workMs = 12_000; const f = await installation(), draw = f.command(...DRAW); await draw.shows('Let jobs start without asking you'); await draw.type('y'); await draw.shows('The limit is drawn.');
    await f.start(); for (const n of [1, 2]) expect((await f.propose(n)).proposal.status).toBe('accepted');
    const back = f.command('permit', 'withdraw', '--scope', SCOPE, '--keep', 'm2'); await back.shows('This job keeps running: m2'); await back.type('y'); await back.shows('Job m1 was asked to stop.');
    const end = async (runId: string) => (await until(() => f.run(runId), value => value?.state.kind === 'terminal', `${runId} ends`, f.notes))!.state;
    expect(await end('m1')).toMatchObject({ outcome: 'cancelled' }); expect(await end('m2')).toMatchObject({ outcome: 'completed' });
  });

  it('nobody but a person at a terminal draws or takes back, a caller cannot name its own origin, and with the setting off the same job asks', async () => {
    const f = await installation(); await f.start(); const ask = { workClasses: ['small', 'feature'], maxJobs: 3, maxJobsPerDay: 3, maxJobsAtOnce: 3, tasksPerJob: 1, until: until_, timeZone: 'UTC', delivery: false }, yes = { attest: async () => true }, no = { attest: async () => false }, refused = { code: 'AUTHORITY_WITNESS_REQUIRED' };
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
});
