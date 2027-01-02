import { Writable } from 'node:stream';
import { render } from 'ink';
import { createElement, useEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RunProgressionDiagnostic, RunProposalResult, RunView, SurfaceFollowEvent, TaskWorkerModel } from '#engine/index.js';
import { ErrorRegistry, headlessDiagnostic, t } from '#platform/index.js';
import { streamTerminalAgentTurn } from '#surfaces/core/terminal-turn/index.js';
import { createWorklineLedgerPorts } from '#surfaces/core/cli-terminal/index.js';
import { runCompletionText, runListStateText, runParkText, runStallLines, useRunCompletion } from '#surfaces/core/terminal-work/index.js';
import { capacityHolderLines } from '#surfaces/core/terminal-ledger/index.js';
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
/** The service refused the step and could not park the Run: for this service's life nothing takes it up again. */
const stopped = (over: Partial<RunProgressionDiagnostic> = {}) => denied({ suspended: true, parkUnavailable: true, ...over });
/** The same first eight characters as another Run may have, so a command must carry all of it. */
const LONG = 'a1b2c3d4-0000-4000-8000-000000000001', SHORT = 'a1b2c3d4';

/** `stuck` holds a place in doctor's rule although another of its tasks was released; `freed` holds none. */
const held = (runId: string): RunView => { const task = run().tasks[0]!, tasks = runId === 'stuck' ? [{ ...task, id: 'a', phase: 'reconciling', custodyDisposition: 'released' }, { ...task, phase: 'reconciling' }]
  : runId === 'freed' ? [{ ...task, phase: 'active', custodyDisposition: 'released' }] : [{ ...task, phase: 'accepted' }]; return run({ runId, tasks } as never); };
const endCause = (code: string, limitMs?: number): readonly TaskWorkerModel[] => [{ taskId: 'task', attemptId: 'att', reported: null, endCause: { code, ...(limitMs ? { limitMs } : {}), termination: 'confirmed' } } as TaskWorkerModel];
/** The production ledger ports over a changing service answer. `rows`: every Run of the scope; `hidden`: one this person may not inspect. */
function harness(start: { run: RunView; progression?: RunProgressionDiagnostic; models?: readonly TaskWorkerModel[] }, input: { plan?: () => Promise<RunProposalResult>; ids?: string[] } = {},
  chat: Pick<Parameters<typeof mountWorkline>[0], 'streamTurn' | 'sessions'> = {}) {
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
  const view = mountWorkline({ ...chat, labels: { ...WORKLINE_TEST_LABELS, work: EN }, ledger, maxTrackedRuns: 4, pollMs: 60_000, errorText: error => error instanceof Error ? error.message : 'failed',
    doPlan: { planning: 'PLANNING', cancelHint: 'ESC', requestHint: 'REQUEST', plan, lines: () => ['WORK-STARTED', 'ADMITTED'] } }, 260, { rows: 60 });
  mounted.push(view);
  const flat = () => view.stdout.text.replace(/\s+/gu, ' ');
  return { view, inspect, flat, publish: (next: typeof current) => { current = next; tick?.(); }, quiet: (next: typeof current) => { current = next; } };
}

it('keeps an opening stop quiet through an unread diagnosis, then shows a changed cause and a confirmed resumption without an age', async () => {
  const h = harness({ run: run(), progression: stopped() });
  await until(() => h.flat().includes('1 unfinished'), 'opening'); await settle();
  h.publish({ run: run() }); await settle();
  h.publish({ run: run(), progression: stopped() }); await settle();
  expect(h.flat()).not.toContain('has stopped');
  expect(h.flat()).not.toContain(EN.activeWork!.title);
  h.publish({ run: run(), progression: stopped({ missing: [{ ...denied().missing[0]!, reason: 'DENIED' }] }) });
  await until(() => h.flat().includes('has stopped'), 'changed reason');
  const resumed = { run: run(), progression: denied({ state: 'eligible', reason: 'RUN_PROGRESSION_ELIGIBLE', missing: [] }) };
  const row = 'ORDER-TASK · r · order · running';
  h.publish(resumed); await until(() => h.view.stdout.frame.includes(row), 'resumed row');
  h.publish(resumed); await settle();
  expect(h.view.stdout.frame).toContain('Run r · ORDER-TASK has resumed.');
  expect(h.view.stdout.frame.split('has resumed.')).toHaveLength(2);
  expect(h.view.stdout.frame).not.toContain(row + ' ·');
});

it('a job the service cannot run is said to have stopped, with the cause and the next step, and never stands as running', async () => {
  const h = harness({ run: run(), progression: stopped() }); await settle();
  h.view.stdin.write('/do process order\r');
  await until(() => h.flat().includes('has stopped and is not progressing: AI execution permission is missing.'), 'stall notice');
  expect(h.flat()).toContain(GRANT); expect(h.flat()).toContain('deckent run cancel --scope s --id r');
  await until(() => h.view.stdout.frame.includes('stopped · AI execution permission is missing'), 'status row');
  expect(h.view.stdout.frame).not.toMatch(/ORDER-TASK[^\n]* · running/u);
  h.publish({ run: run(), progression: stopped() }); await settle(80);
  expect(h.view.stdout.frame.split('has stopped and is not progressing').length - 1).toBe(1);
});

it('a stop that publishes nothing is still found by reading the followed job again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  try {
    const h = harness({ run: run({}, 'active') }); await settle();
    h.view.stdin.write('/do process order\r'); await until(() => h.view.stdout.frame.includes('· running'), 'running row');
    h.quiet({ run: run({}, 'active'), progression: stopped() });
    await vi.advanceTimersByTimeAsync(61_000);
    await until(() => h.flat().includes('has stopped and is not progressing'), 'stall found without a publication');
    // Its worker's effects are not settled: the step is an inspection, never "ask for it again".
    expect(h.flat()).toContain('deckent run inspect --scope s --id r'); expect(h.flat()).not.toContain('Cancel this job and ask for it again');
  } finally { vi.useRealTimers(); }
});

it('only a certain stop is said to have stopped: a worker still running or a requested cancel leaves the state as it is', () => {
  for (const work of [EN, TR]) {
    const jobs = work.jobs!, state = (value: RunView, progression: RunProgressionDiagnostic) => runListStateText({ ...value, progression }, jobs);
    expect(state(run({}, 'active'), denied())).toBe(jobs.runStates['running']);
    expect(runStallLines({ ...run({ cancellationRequested: true }), progression: stopped() }, jobs)).toEqual([]);
    expect(state(run(), stopped())).toBe(work === EN ? 'stopped' : 'durdu');
  }
  // The person followed the first step: the permission is there now, the service still never takes this Run up again.
  for (const state of ['blocked', 'unknown'] as const) {
    const granted = { ...run({}, 'evaluating'), progression: stopped({ state, reason: 'RUN_PROGRESSION_PARK_UNAVAILABLE', missing: [] }) };
    expect(runListStateText(granted, TR.jobs!)).toBe('durdu'); expect(runStallLines(granted, TR.jobs!).join('\n')).not.toContain('policy upgrade');
  }
  const company = runStallLines({ ...run(), progression: stopped({ missing: [{ ...denied().missing[0]!, reason: 'DENIED' }] }) }, TR.jobs!).join('\n');
  // Where the service could park the Run instead, its notice names the same permission.
  const parked = { ...run({ state: { kind: 'parked', reason: 'progression-failed', failureCode: 'POLICY_DENIED', since: 1, deadline: 2 } } as never), progression: denied() };
  expect(runParkText(parked, EN.jobs!)).toContain(GRANT);
  expect(company).toContain('yetkili yöneticiyle'); expect(company).not.toContain('policy upgrade');
});

it('a Run the service may take up again, or whose cause is not known, waits: never "stopped", never a cancel', async () => {
  const lines = (progression: RunProgressionDiagnostic, jobs = EN.jobs!) => runStallLines({ ...run(), progression }, jobs).join('\n');
  const checking = denied({ state: 'unknown', reason: 'RUN_PROGRESSION_SESSION_UNVERIFIED', session: 'unknown', suspended: true, missing: [] });
  const unexplained = denied({ reason: 'RUN_PROGRESSION_PARKED', suspended: true, missing: [] });
  const steps: [RunProgressionDiagnostic, string][] = [[checking, 'servis oturum kaydını doğruluyor'], [unexplained, 'nedeni bilinmiyor']];
  for (const [progression, cause] of steps) for (const work of [EN, TR]) {
    expect(runListStateText({ ...run(), progression }, work.jobs!)).toBe(work === EN ? 'waiting' : 'bekliyor');
    const text = lines(progression, work.jobs!); expect(text).toContain('deckent run inspect --scope s --id r');
    expect(text).not.toMatch(/run cancel|stopped|durdu|iptal/u); if (work === TR) expect(text.toLocaleLowerCase('tr')).toContain(cause);
  }
  // A refused step the service has not acted on yet: the row waits with its cause; a missing cancel or inspect right refuses the turn just the same.
  for (const action of ['reserve', 'cancel', 'inspect']) {
    const refused = denied({ missing: [{ ...denied().missing[0]!, action }] });
    expect(runListStateText({ ...run(), progression: refused }, EN.jobs!)).toBe('waiting'); expect(lines(refused)).toBe('');
  }
  // No start record in this service session and nothing of the Run running: certain.
  expect(lines(denied({ session: 'ineligible', reason: 'RUN_PROGRESSION_REPROPOSE_REQUIRED', missing: [] }))).toContain('deckent run cancel --scope s --id r');
  const h = harness({ run: run(), progression: checking }); await settle(); h.view.stdin.write('/do process order\r');
  await until(() => h.view.stdout.frame.includes('waiting · The service is verifying its session record'), 'waiting row'); expect(h.flat()).toContain('is waiting: The service is verifying');
  expect(h.flat()).not.toMatch(/has stopped|run cancel/u); h.publish({ run: run(), progression: denied({ state: 'eligible', reason: 'RUN_PROGRESSION_ELIGIBLE', missing: [] }) });
  await until(() => h.view.stdout.frame.includes('· running'), 'running again');
  // An unread diagnosis claims nothing.
  expect(runListStateText({ ...run(), progression: { ...checking, suspended: false } }, EN.jobs!)).toBe('running');
});

it('every command carries the full id; the short one is only the label', async () => {
  const jobs = EN.jobs!, full = new RegExp(`--id (?!${LONG})`, 'u');
  const parked = (reason: string, failureCode?: string, phase = 'failed', over: object = {}) => runParkText(run({ runId: LONG, state: { kind: 'parked', reason, since: 1, deadline: 2, ...(failureCode ? { failureCode } : {}) }, ...over } as never, phase), jobs)!;
  const texts = [runStallLines({ ...run({ runId: LONG }), progression: stopped() }, jobs).join('\n'), runStallLines({ ...run({ runId: LONG }, 'active'), progression: stopped() }, jobs).join('\n'),
    parked('dependency-failed'), parked('progression-failed', 'POLICY_DENIED'), parked('progression-failed', 'NATIVE_WORKER_PREPARATION_BUSY', 'pending', { pool: { activeDispatch: false } }),
    parked('progression-failed', 'X', 'active', { pool: { activeDispatch: true, occupancy: { execution: 1 } } }),
    (await capacityHolderLines({ listRunIds: async () => [LONG], inspectRun: async () => run({ runId: LONG }, 'active') } as never, 'en')).join('\n')];
  for (const text of texts) { expect(text).toContain(`--id ${LONG}`); expect(text).not.toMatch(full); expect(text).toContain(`Run ${SHORT}`); expect(text).not.toContain(`Run ${LONG}`); }
});

it('one followed job that cannot be read does not hide the stop of the next', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  try {
    let unreadable = false;
    const lost = run({ runId: 'lost' }), next = run({ runId: 'next' });
    const pushed: string[] = [], Probe = () => {
      const completion = useRunCompletion({ limit: 4, labels: EN.jobs, pollMs: 1000, refused: false, errorText: String, push: entries => { pushed.push(JSON.stringify(entries)); },
        ledger: { scopeId: 's', followEvents: () => undefined, readSurfaceSnapshot: () => undefined, inspectRunObservation: async (id: string) => {
          if (id === 'lost') { unreadable = true; throw ErrorRegistry.createError('POLICY_DENIED'); }
          return { ...next, progression: { ...stopped(), runId: 'next' } };
        } } as never });
      useEffect(() => { completion.register(lost); completion.register(next); }, [completion.register]);
      return null;
    };
    const view = render(createElement(Probe), { stdout: new Writable({ write: (_chunk, _encoding, done) => { done(); } }) as never, debug: true, exitOnCtrlC: false, patchConsole: false }); await vi.advanceTimersByTimeAsync(11_000);
    await until(() => pushed.join().includes('has stopped'), 'the next job is still read'); expect(unreadable).toBe(true); view.unmount();
  } finally { vi.useRealTimers(); }
});

it('a job started from /approvals is followed like a /do job: its end and its waiting delivery are said', async () => {
  const h = harness({ run: run() }); await settle();
  h.view.stdin.write('/approvals\r'); await until(() => h.view.stdout.frame.includes('> '), 'picker'); await settle(60);
  h.view.stdin.write('\r'); await until(() => h.view.stdout.frame.includes('Approval: ap'), 'card'); await settle(1200);
  h.view.stdin.write('y'); await until(() => h.flat().includes('The job has started'), 'started');
  h.publish({ run: { ...run({ revision: 2, state: { kind: 'terminal', outcome: 'completed', reason: 'completed' } } as never, 'accepted'),
    tasks: [{ ...run({}, 'accepted').tasks[0]!, resultBrief: { deliveryOutlook: 'awaiting-delivery', evaluation: { verdict: 'accepted' } } }] } as unknown as RunView });
  await until(() => h.flat().includes('ORDER-TASK · completed. Delivery is pending: open it with /deliver.'), 'completion');
});

it('a worker its time limit ended says so in the terminal once its Run waits for the evaluation', async () => {
  const h = harness({ run: run({}, 'active') }); await settle();
  h.view.stdin.write('/do process order\r'); await until(() => h.view.stdout.frame.includes('· running'), 'running row');
  h.publish({ run: run({ revision: 2, state: { kind: 'parked', reason: 'evaluation-not-ready', since: 1, deadline: 2 } } as never, 'awaiting-decision'), models: endCause('NATIVE_WORKER_DEADLINE', 60_000) });
  await until(() => h.flat().includes('total time limit'), 'time limit cause');
});

it('shows a chat wait and the visible holder on expiry, keeping the wait out of the session and next request', async () => {
  const saved: unknown[] = [], requests: unknown[] = [];
  const { view } = harness({ run: run() }, { ids: ['stuck', 'hidden'] }, {
    sessions: { async save(input) { saved.push(input.messages); }, async list() { return []; }, async load() { return null; } },
    streamTurn: (messages, signal) => streamTerminalAgentTurn({ projectRoot: '/unused', scopeId: 's', messages, options: {}, signal }, {
      async chatTurn(_root, command, emit) {
        requests.push(command.messages);
        emit({ kind: 'tool.output', callId: command.turnId, stream: 'stderr', text: 'Waiting for a slot' });
        emit({ kind: 'tool.output', callId: command.turnId, stream: 'stderr', text: 'HEADLESS_LOGIN_BUSY__HOLDER_SLOTS' });
        return { schemaVersion: 1, turnId: command.turnId, finish: 'error', reason: 'provider-error', note: 'Try again', answer: null, answerBytes: 0,
          rounds: 1, toolCalls: 0, replayed: false, recorded: true, notices: [], steer: { joined: [], returned: [] } };
      }, async cancelChatTurn() {},
    }),
  });
  await settle();
  view.stdin.write('first\r'); await until(() => saved.length === 1, 'saved');
  await until(() => view.stdout.text.includes('Waiting for a slot'), 'wait shown');
  expect(view.stdout.text).not.toContain('HEADLESS_LOGIN_BUSY__HOLDER_SLOTS');
  expect(view.stdout.text).toContain('deckent run cancel --scope s --id stuck');
  expect(view.stdout.text).not.toContain('hidden');
  expect(saved[0]).toEqual([{ role: 'user', content: 'first' }]);
  view.stdin.write('next\r'); await until(() => requests.length === 2, 'second request');
  expect(JSON.stringify(requests[1])).not.toContain('Waiting for a slot');
});

it('no free place: the refusal names the visible job that holds one with its cancel command, and never a job the person may not see', async () => {
  const refuse = async () => { throw ErrorRegistry.createError('MODEL_INVOCATION_CAPACITY_EXHAUSTED'); };
  const seen = harness({ run: run() }, { plan: async () => { throw headlessDiagnostic('HEADLESS_LOGIN_BUSY', { holder: 'slots' }); }, ids: ['stuck', 'done', 'freed', 'hidden'] }); await settle();
  seen.view.stdin.write('/do process order\r');
  await until(() => seen.flat().includes('deckent run cancel --scope s --id stuck'), 'holder named');
  expect(seen.flat()).toContain('These jobs may hold a place (1)'); expect(seen.flat()).not.toMatch(/--id (?:done|freed)/u); expect(seen.flat()).not.toContain('hidden');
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

it.each([['en', 'missing or altered', 'then ask for the work again'], ['tr', 'eksik ya da bozuk', 'sonra işi yeniden isteyin']] as const)('%s: a job refused for its skill\'s kept copy says the reason and what to do; only the built-in package is sent to setup', (locale, damaged, again) => {
  const text = (code: string) => runParkText({ ...run({ state: { kind: 'parked', reason: 'dependency-failed', since: 1, deadline: 2 } } as never, 'failed'), models: endCause(code) }, workSurfaceLabels(locale).jobs!)!;
  const builtin = text('HUB_SKILL_COPY_UNREADABLE'); for (const part of [damaged, 'deckent agents setup', again]) expect(builtin).toContain(part); expect(builtin).not.toContain('run resume');
  expect(text('HUB_SKILL_COPY_DAMAGED')).toMatch(locale === 'en' ? /setup does not put it back/u : /setup onu geri koymaz/u);
  for (const code of ['HUB_SKILL_COPY_TOO_LARGE', 'HUB_SKILL_COPY_UNSAFE', 'HUB_SKILL_COPY_BUSY']) { expect(text(code)).not.toContain(damaged); expect(text(code)).not.toMatch(/agents setup|chmod/u); }
  expect(text('HUB_SKILL_COPY_TOO_LARGE')).toContain('artifacts.maxBytes');
  // Another task's worker exit is unsettled: the cause stays, and nothing tells the person to ask for the same work again.
  const unsettled = run({ state: { kind: 'parked', reason: 'dependency-failed', since: 1, deadline: 2 } } as never, 'failed'), other = { ...unsettled.tasks[0]!, id: 'other', unreconciledExitDeadline: 1 };
  for (const code of ['UNREADABLE', 'DAMAGED', 'UNSAFE', 'TOO_LARGE', 'BUSY'].map(name => `HUB_SKILL_COPY_${name}`)) {
    const said = runParkText({ ...unsettled, tasks: [...unsettled.tasks, other], models: endCause(code) } as never, workSurfaceLabels(locale).jobs!)!;
    expect(said).not.toMatch(/ask for the work again|have the work done by|işi yeniden isteyin|ajana yaptırın|\{repeat\}/u); expect(said).toContain(t('run.exitEvidence.journalReconcile', {}, locale)); expect(text(code)).not.toContain('{repeat}');
    // An effect nobody settled holds the advice too, without any recorded exit deadline.
    const open = { ...unsettled.tasks[0]!, id: 'other', phase: 'reconciling', unresolvedEffects: true }, held = runParkText({ ...unsettled, tasks: [...unsettled.tasks, open], models: endCause(code) } as never, workSurfaceLabels(locale).jobs!)!;
    expect(held).not.toMatch(/ask for the work again|have the work done by|işi yeniden isteyin|ajana yaptırın/u); expect(held).toContain('deckent run inspect --scope s --id r');
  }
});
