import { afterEach, expect, it, vi } from 'vitest';
import type { RunProgressionDiagnostic, RunProposalResult, RunView, SurfaceFollowEvent, TaskWorkerModel } from '#engine/index.js';
import { ErrorRegistry, t } from '#platform/index.js';
import { createWorklineLedgerPorts } from '#surfaces/core/cli-terminal/index.js';
import { runCompletionText, runListStateText, runParkText, runStallLines } from '#surfaces/core/terminal-work/index.js';
import { formatDuration } from '#surfaces/core/cli-human/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

const EN = workSurfaceLabels('en'), TR = workSurfaceLabels('tr');
const GRANT = 'deckent policy upgrade --template current --only ai-execution --scope s --preview';
const mounted: ReturnType<typeof mountWorkline>[] = [];
afterEach(() => { for (const view of mounted.splice(0)) view.instance.unmount(); });

const run = (over: Partial<RunView> = {}, phase = 'pending'): RunView => ({ schemaVersion: 3, scopeId: 's', runId: 'r', revision: 1, cancellationRequested: false, state: { kind: 'running' },
  tasks: [{ id: 'task', kind: 'order', phase, taskBrief: { schemaVersion: 1, task: 'ORDER-TASK', scopePaths: [], acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] } }], ...over } as unknown as RunView);
const denied = (over: Partial<RunProgressionDiagnostic> = {}): RunProgressionDiagnostic => ({ schemaVersion: 1, scopeId: 's', runId: 'r', revision: 1, observedAtMs: Date.now(), validUntilMs: Date.now() + 60_000,
  state: 'blocked', reason: 'POLICY_DENIED', actorClass: 'ai', session: 'eligible', suspended: false, parkUnavailable: false,
  missing: [{ kind: 'run', id: 'r', action: 'reserve', scope: 's', reason: 'NO_GRANT', code: 'POLICY_DENIED' }], ...over });

/** `stuck` holds a place in doctor's rule although another of its tasks was released; `freed` holds none. */
const held = (runId: string): RunView => { const task = run().tasks[0]!, tasks = runId === 'stuck' ? [{ ...task, id: 'a', phase: 'reconciling', custodyDisposition: 'released' }, { ...task, phase: 'reconciling' }]
  : runId === 'freed' ? [{ ...task, phase: 'active', custodyDisposition: 'released' }] : [{ ...task, phase: 'accepted' }]; return run({ runId, tasks } as never); };
const endCause = (code: string, limitMs?: number): readonly TaskWorkerModel[] => [{ taskId: 'task', attemptId: 'att', reported: null, endCause: { code, ...(limitMs ? { limitMs } : {}), termination: 'confirmed' } } as TaskWorkerModel];
/** The production ledger ports over a changing service answer. `rows`: every Run of the scope; `hidden`: one this person may not inspect. */
function harness(start: { run: RunView; progression?: RunProgressionDiagnostic; models?: readonly TaskWorkerModel[] }, input: { plan?: () => Promise<RunProposalResult>; ids?: string[] } = {}) {
  let current = start, tick: (() => void) | undefined;
  const actor = { id: 'owner', issuer: 'test', subject: 'owner' }, hex = 'a'.repeat(64);
  const record = { request: { schemaVersion: 3, approvalId: 'ap', scopeId: 's', subject: { kind: 'run-create', runId: 'r', commandId: 'c', inputDigest: hex, admissionDigest: hex, decisionRecordId: 'd' },
    requester: actor, actionDigest: hex, policyRevision: 'p', summary: 'Start the job', createdAt: 1, expiresAt: 4_000_000_000_000,
    facts: { risk: { source: 'effect-class', effectClass: 'write', authority: false }, reversibility: { kind: 'none' }, onExpiry: 'nothing-runs', requiredAssurance: 'peer-session' } },
  revision: 0, status: 'pending', decision: null, keyId: 'k', mac: hex };
  const proposal = { schemaVersion: 1, proposal: { status: 'accepted', proposal: {}, reason: null, approval: null } } as unknown as RunProposalResult;
  const inspect = vi.fn(async (_root: string, query: { runId: string }) => {
    if (query.runId === 'hidden') throw ErrorRegistry.createError('POLICY_DENIED');
    return { schemaVersion: 1, layout: {}, ...(query.runId === 'r' ? current : { run: held(query.runId) }) };
  });
  const ledger = createWorklineLedgerPorts({ root: '/unused', scopeId: 's', options: {}, locale: 'en', renderRunCancellation: () => '',
    inspectWorkers: async () => ({ schemaVersion: 1, scopeId: 's', observedAt: Date.now(), sources: [] }), inspectRun: inspect,
    inspectSurfaceRunIds: async () => input.ids ?? ['r'], inspectSurfaceAccess: async () => ({ binding: 'b', kinds: ['run', 'worker', 'approval'] }),
    listApprovals: async () => [record], decideApproval: async (command: { commandId: string; decision: string }) => ({ ...record, revision: 1, status: 'decided', decision: { schemaVersion: 4, commandId: command.commandId,
      decision: command.decision, actor, sessionId: 'x', channel: 'local-terminal-card', reason: 'r', decidedAt: 2, requestDigest: hex, commandDigest: hex, idempotencyKeyHash: hex, assurance: 'peer-session', deciderClass: 'human-tty' } }),
    approvedWork: { inspectRunProposal: async () => proposal, proposeRun: async () => ({ ...proposal, run: current.run }) },
    followEvents: async function* (signal: AbortSignal): AsyncIterable<SurfaceFollowEvent> {
      while (!signal.aborted) {
        yield { control: 'start', scopeId: 's', cursors: { worker: 0, run: 0, approval: 0 } };
        await new Promise<void>(resolve => { tick = resolve; signal.addEventListener('abort', () => resolve(), { once: true }); });
      }
    } } as never)!;
  const plan = input.plan ?? (async () => ({ schemaVersion: 1, proposal: { status: 'accepted' }, run: current.run } as unknown as RunProposalResult));
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: EN }, ledger, maxTrackedRuns: 4, pollMs: 60_000, errorText: error => error instanceof Error ? error.message : 'failed',
    doPlan: { planning: 'PLANNING', cancelHint: 'ESC', requestHint: 'REQUEST', plan, lines: () => ['WORK-STARTED', 'ADMITTED'] } }, 260, { rows: 60 });
  mounted.push(view);
  const flat = () => view.stdout.text.replace(/\s+/gu, ' ');
  return { view, inspect, flat, publish: (next: typeof current) => { current = next; tick?.(); }, quiet: (next: typeof current) => { current = next; } };
}

it('a job the service cannot run is said to have stopped, with the cause and the next step, and never stands as running', async () => {
  const h = harness({ run: run(), progression: denied() }); await settle();
  h.view.stdin.write('/do process order\r');
  await until(() => h.flat().includes('has stopped and is not progressing: AI execution permission is missing.'), 'stall notice');
  expect(h.flat()).toContain(GRANT); expect(h.flat()).toContain('deckent run cancel --scope s --id r');
  await until(() => h.view.stdout.frame.includes('stopped · AI execution permission is missing'), 'status row');
  expect(h.view.stdout.frame).not.toMatch(/ORDER-TASK[^\n]* · running/u);
  h.publish({ run: run(), progression: denied() }); await settle(80);
  expect(h.view.stdout.frame.split('has stopped and is not progressing').length - 1).toBe(1);
});

it('a stop that publishes nothing is still found by reading the followed job again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  try {
    const h = harness({ run: run({}, 'active') }); await settle();
    h.view.stdin.write('/do process order\r'); await until(() => h.view.stdout.frame.includes('· running'), 'running row');
    h.quiet({ run: run({}, 'active'), progression: denied({ suspended: true, parkUnavailable: true }) });
    await vi.advanceTimersByTimeAsync(61_000);
    await until(() => h.flat().includes('has stopped and is not progressing'), 'stall found without a publication');
    // Its worker's effects are not settled: the step is an inspection, never "ask for it again".
    expect(h.flat()).toContain('deckent run inspect --scope s --id r'); expect(h.flat()).not.toContain('Cancel this job and ask for it again');
  } finally { vi.useRealTimers(); }
});

it('only a real stop counts: a missing cancel right, a worker still running or a requested cancel leaves the state as it is', () => {
  const cancelOnly = denied({ missing: [{ ...denied().missing[0]!, action: 'cancel' }] });
  for (const work of [EN, TR]) {
    const jobs = work.jobs!, state = (value: RunView, progression: RunProgressionDiagnostic) => runListStateText({ ...value, progression }, jobs);
    expect(state(run(), cancelOnly)).toBe(jobs.runStates['running']); expect(state(run({}, 'active'), denied())).toBe(jobs.runStates['running']);
    expect(runStallLines({ ...run({ cancellationRequested: true }), progression: denied() }, jobs)).toEqual([]);
    expect(state(run(), denied())).toBe(work === EN ? 'stopped' : 'durdu');
  }
  // The person followed the first step: the permission is there now, the service still never takes this Run up again.
  for (const state of ['blocked', 'unknown'] as const) {
    const granted = { ...run({}, 'evaluating'), progression: denied({ state, reason: 'RUN_PROGRESSION_PARKED', suspended: true, missing: [] }) };
    expect(runListStateText(granted, TR.jobs!)).toBe('durdu'); expect(runStallLines(granted, TR.jobs!).join('\n')).not.toContain('policy upgrade');
  }
  const company = runStallLines({ ...run(), progression: denied({ missing: [{ ...denied().missing[0]!, reason: 'DENIED' }] }) }, TR.jobs!).join('\n');
  // Where the service could park the Run instead, its notice names the same permission.
  const parked = { ...run({ state: { kind: 'parked', reason: 'progression-failed', failureCode: 'POLICY_DENIED', since: 1, deadline: 2 } } as never), progression: denied() };
  expect(runParkText(parked, EN.jobs!)).toContain(GRANT);
  expect(company).toContain('yetkili yöneticiyle'); expect(company).not.toContain('policy upgrade');
});

it('a job started from /approvals is followed like a /do job: its end and its waiting delivery are said', async () => {
  const h = harness({ run: run() }); await settle();
  h.view.stdin.write('/approvals\r'); await until(() => h.view.stdout.frame.includes('> '), 'picker'); await settle(60);
  h.view.stdin.write('\r'); await until(() => h.view.stdout.frame.includes('Approval: ap'), 'card'); await settle(1200);
  h.view.stdin.write('y'); await until(() => h.flat().includes('The job has started'), 'started');
  h.publish({ run: { ...run({ revision: 2, state: { kind: 'terminal', outcome: 'completed', reason: 'completed' } } as never, 'accepted'),
    tasks: [{ ...run({}, 'accepted').tasks[0]!, resultBrief: { deliveryOutlook: 'awaiting-delivery', evaluation: { verdict: 'accepted' } } }] } as unknown as RunView });
  await until(() => h.flat().includes('Run r [completed]'), 'completion'); expect(h.flat()).toContain('awaiting delivery 1');
});

it('a worker its time limit ended says so in the terminal once its Run waits for the evaluation', async () => {
  const h = harness({ run: run({}, 'active') }); await settle();
  h.view.stdin.write('/do process order\r'); await until(() => h.view.stdout.frame.includes('· running'), 'running row');
  h.publish({ run: run({ revision: 2, state: { kind: 'parked', reason: 'evaluation-not-ready', since: 1, deadline: 2 } } as never, 'awaiting-decision'), models: endCause('NATIVE_WORKER_DEADLINE', 60_000) });
  await until(() => h.flat().includes('total time limit'), 'time limit cause');
});

it('no free place: the refusal names the visible job that holds one with its cancel command, and never a job the person may not see', async () => {
  const refuse = async () => { throw ErrorRegistry.createError('MODEL_INVOCATION_CAPACITY_EXHAUSTED'); };
  const seen = harness({ run: run() }, { plan: refuse, ids: ['stuck', 'done', 'freed', 'hidden'] }); await settle();
  seen.view.stdin.write('/do process order\r');
  await until(() => seen.flat().includes('deckent run cancel --scope s --id stuck'), 'holder named');
  expect(seen.flat()).toContain('These jobs hold a place (1)'); expect(seen.flat()).not.toMatch(/--id (?:done|freed)/u); expect(seen.flat()).not.toContain('hidden');
  const unseen = harness({ run: run() }, { plan: refuse, ids: ['hidden'] }); await settle();
  unseen.view.stdin.write('/do process order\r');
  await until(() => unseen.flat().includes('No job that holds a place is visible to you'), 'no id'); expect(unseen.flat()).not.toContain('hidden');
});

it.each(['en', 'tr'] as const)('%s: a worker ended by its time or output limit says that cause in the terminal line, on every kind of stop', locale => {
  const jobs = workSurfaceLabels(locale).jobs!, model = endCause;
  const waiting = run({ state: { kind: 'parked', reason: 'evaluation-not-ready', since: 1, deadline: 2 } } as never, 'awaiting-decision');
  expect(runParkText(waiting, jobs)).toBeNull();
  const time = runParkText({ ...waiting, models: model('NATIVE_WORKER_DEADLINE', 60_000) }, jobs)!;
  const output = runParkText({ ...run({ state: { kind: 'parked', reason: 'dependency-failed', since: 1, deadline: 2 } } as never, 'failed'), models: model('NATIVE_WORKER_OUTPUT_LIMIT') }, jobs)!;
  const ended = runCompletionText({ ...run({ state: { kind: 'terminal', outcome: 'failed', reason: 'failed' } } as never, 'failed'), models: model('NATIVE_WORKER_OUTPUT_LIMIT') }, jobs);
  expect(time).toContain(t('cli.worker.timeLimit', { limit: formatDuration(60_000, locale) }, locale)); for (const text of [output, ended]) expect(text).toMatch(locale === 'en' ? /output/iu : /çıktısı/iu);
  expect(runCompletionText({ ...run({ state: { kind: 'terminal', outcome: 'completed', reason: 'completed' } } as never, 'accepted'), models: model('NATIVE_WORKER_OUTPUT_LIMIT') }, jobs)).not.toMatch(/çıktısı|output reached/iu);
});
