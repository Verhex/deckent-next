import { DECISION_ARM_DEFAULT, WindowOpeningContext, WindowStackProvider, useWindowLayer } from '#surfaces/core/terminal-window/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { Text, render } from 'ink';
import { PassThrough, Writable } from 'node:stream';
import type { RunView } from '#engine/index.js';
import { activeWorkModelNote } from '#surfaces/core/terminal-work/index.js';
import type { WorklineApproval, WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { ActiveWorkStrip, activeWorkItems, activeWorkRows, activeWorkWindow, runListStateText, runDetailLines, runParkText } from '#surfaces/core/terminal-work/index.js';
import { formatDuration } from '#surfaces/core/terminal-ledger/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { cells } from '#surfaces/core/terminal-render/index.js';
import { pendingBrainFixture } from '../support/brain-proposal.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';

// TERMINAL-SABIT slice 2 (owner 2026-10-14): "/do gibi yüzeyleri terminalin altına 'aktif run/do süreci' diye (monitördeki gibi) tıklayıp ayrıca
// pencerede izleyebilmeliyiz." The strip lists this session's /do and the Runs it admitted above the composer; it never takes input on its own.
const EN = workSurfaceLabels('en'), TR = workSurfaceLabels('tr');
const focus = { composer: 'INPUT-FOCUS', window: 'WINDOW-FOCUS' }, CTRL_T = '\u0014', CTRL_O = '\u000f', ESC = '\u001b', DOWN = '\u001b[B';
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const view of mounted.splice(0)) view.unmount(); });

function run(state: RunView['state'], task: { phase: string; title?: string } = { phase: 'active' }, id = 'r'): RunView {
  return { schemaVersion: 3, scopeId: 's', runId: id, revision: 1, cancellationRequested: false, state,
    tasks: [{ id: 'task', kind: 'order', phase: task.phase, taskBrief: { schemaVersion: 1, task: task.title ?? 'ORDER-TASK', scopePaths: [], acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] } }] } as unknown as RunView;
}
const RUNNING = { kind: 'running' } as const, COMPLETED = { kind: 'terminal', outcome: 'completed', reason: 'completed' } as const;
const NEEDS = { kind: 'parked', reason: 'needs-input', since: 0, deadline: 1 } as const;

describe('active work items (pure projection)', () => {
  it('orders /do first, then a Run that needs the person, running/evaluating, parked and finished; EN and TR words come from the catalog', () => {
    for (const labels of [EN, TR]) {
      const items = activeWorkItems({ labels: labels.activeWork!, jobs: labels.jobs!, duration: labels.workerLine, nowMs: 100_000,
        active: { commandId: 'order-request', title: 'process order', phase: 'waiting', sinceMs: 40_000, expiresAtMs: 190_000 },
        runs: [{ run: run(COMPLETED, { phase: 'accepted', title: 'DONE' }, 'a'), sinceMs: 1 }, { run: run(RUNNING, { phase: 'evaluating', title: 'EVAL' }, 'b'), sinceMs: 2 },
          { run: run(NEEDS, { phase: 'pending', title: 'ASK' }, 'c'), sinceMs: 3 }] });
      expect(items.map(item => item.title)).toEqual([`/do process order`, 'ASK', 'EVAL', 'DONE']);
      expect(items.map(item => item.state)).toEqual([labels.activeWork!.waiting.replace('{remaining}', labels.workerLine.durationMinutes.replace('{n}', '1')), labels.activeWork!.needsYou, labels.activeWork!.evaluating, labels === EN ? 'Outcome unknown · Details · /runs' : 'Sonuç belirsiz · Ayrıntı · /runs']);
      const interrupted = activeWorkItems({ labels: labels.activeWork!, jobs: labels.jobs!, duration: labels.workerLine, nowMs: 100_000,
        active: null, runs: [], deliveries: [{ key: 'local', title: 'here', sinceMs: 1, unknown: 'held' }, { key: 'other', title: 'restart', sinceMs: 2, unknown: 'recovery' }] });
      expect(interrupted.map(item => item.state)).toEqual(labels === EN ? ['command held', 'delivery outcome unknown'] : ['komut tutuluyor', 'teslim sonucu belirsiz']);
      expect(items[0]!.elapsed).toBe(labels.workerLine.durationMinutes.replace('{n}', '1'));
    }
    const expired = activeWorkItems({ labels: EN.activeWork!, jobs: EN.jobs!, duration: EN.workerLine, nowMs: 10, runs: [], active: { commandId: 'expired-request', title: 'x', phase: 'waiting', sinceMs: 0, expiresAtMs: 5 } });
    expect(expired[0]!.state).toBe(EN.activeWork!.expired);
    // F-W6: a finished Run whose delivery row is listed is not counted again (one Run, no "+1 more"); an unfinished one stays.
    const delivering = activeWorkItems({ labels: EN.activeWork!, jobs: EN.jobs!, duration: EN.workerLine, nowMs: 100_000, active: null, deliveries: [{ key: 'd', title: 'DELIVER-DONE', sinceMs: 1, runId: 'a' }],
      runs: [{ run: run(COMPLETED, { phase: 'accepted', title: 'DONE' }, 'a'), sinceMs: 1 }, { run: run(RUNNING, { phase: 'evaluating', title: 'EVAL' }, 'b'), sinceMs: 2 }] });
    expect(delivering.map(item => item.title)).toEqual(['DELIVER-DONE', 'EVAL']);
    expect(activeWorkItems({ labels: EN.activeWork!, jobs: EN.jobs!, duration: EN.workerLine, nowMs: 0, runs: [], active: null })).toEqual([]);
  });

  it('bounds the visible rows (header, rows, "+N more") and keeps the selected row in view', () => {
    expect(activeWorkWindow(3, 0, 6)).toEqual({ first: 0, shown: 3, more: 0 });
    expect(activeWorkWindow(10, 0, 4)).toEqual({ first: 0, shown: 2, more: 8 });
    expect(activeWorkWindow(10, 9, 4)).toEqual({ first: 8, shown: 2, more: 8 });
    expect(activeWorkWindow(10, 0, activeWorkRows(4))).toEqual({ first: 0, shown: 1, more: 9 }); // the floor: header, one row, "+9 more" = 3 rows
    expect(activeWorkRows(4)).toBe(3); expect(activeWorkRows(40)).toBe(10);
  });

  it('renders bounded, width-fitting rows at a narrow terminal and nothing when empty', async () => {
    class Tty extends Writable { isTTY = true; rows = 20; columns = 28; frame = ''; writes: string[] = [];
      override _write(chunk: Buffer, _e: string, done: () => void) { const text = chunk.toString('utf8'); this.writes.push(text); if (text.includes('Active')) this.frame = text; done(); } }
    const items = activeWorkItems({ labels: EN.activeWork!, jobs: EN.jobs!, duration: EN.workerLine, nowMs: 0, active: null,
      runs: Array.from({ length: 6 }, (_, index) => ({ run: run(RUNNING, { phase: 'active', title: `a very long run title number ${index}` }, `r${index}`), sinceMs: 0 })) });
    const stdout = new Tty();
    const instance = render(createElement(ActiveWorkStrip, { items, labels: EN.activeWork!, rows: 4, focused: false, onFocus: () => undefined, onOpen: () => undefined }),
      { stdout: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false });
    mounted.push(instance);
    await settle(40);
    const rows = stdout.frame.replace(/\n$/u, '').split('\n');
    expect(rows).toHaveLength(4); expect(rows[0]).toContain('Active work'); expect(rows.at(-1)).toContain('+4 more');
    expect(rows.every(row => cells(row) <= 28)).toBe(true);
    instance.rerender(createElement(ActiveWorkStrip, { items: [], labels: EN.activeWork!, rows: 4, focused: false, onFocus: () => undefined, onOpen: () => undefined }));
    await settle(40);
    expect(stdout.writes.filter(text => !text.startsWith('\u001b')).at(-1)).not.toContain('Active work');
  });
});

describe('active work rows: one line per Run (owner 2026-10-17)', () => {
  const brief = (task: string, extra: Record<string, unknown> = {}) => ({ schemaVersion: 1, task, scopePaths: [], acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [], ...extra });
  const view = (id: string, state: RunView['state'], tasks: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    ({ schemaVersion: 3, scopeId: 's', runId: id, revision: 1, cancellationRequested: false, state, tasks, ...extra }) as unknown as RunView;
  const NOW = 2 * 3_600_000 + 18 * 60_000;
  const items = (labels: typeof EN, runs: readonly { run: RunView; sinceMs: number }[]) => activeWorkItems({ labels: labels.activeWork!, jobs: labels.jobs!, duration: labels.workerLine, nowMs: NOW, active: null, runs });
  it('shows the Brain title or the first task line, the short run id, model or kind, state and the age with hours and minutes', () => {
    const long = view('0123456789abcdef0123456789abcdef', RUNNING, [{ id: 't', kind: 'coding', phase: 'active',
      taskBrief: brief('Fix   the\tlogin flow\nSecond line with every detail of the task', { model: { channelId: 'c', modelId: 'claude-sonnet-5-5', auxiliaryModelIds: [] } }) }]);
    const titled = view('r2', RUNNING, [{ id: 't', kind: 'verify', phase: 'active', taskBrief: brief('A long instruction', { title: 'Verify release' }) },
      { id: 'u', kind: 'verify', phase: 'pending', taskBrief: brief('x') }]);
    for (const [labels, hours] of [[EN, '2h 18m'], [TR, '2 sa 18 dk']] as const) {
      const rows = items(labels, [{ run: long, sinceMs: 0 }, { run: titled, sinceMs: NOW - 5 * 60_000 }]);
      // Most recently registered first.
      expect(rows[0]).toMatchObject({ title: 'Verify release', detail: 'r2 · verify +1', elapsed: labels.workerLine.durationMinutes.replace('{n}', '5') });
      expect(rows[1]).toMatchObject({ title: 'Fix the login flow', detail: '01234567 · claude-sonnet-5-5', elapsed: hours });
    }
    expect(formatDuration(3_600_000, EN.workerLine)).toBe('1h 0m'); expect(formatDuration(26 * 3_600_000 + 60_000, TR.workerLine)).toBe('26 sa 1 dk');
  });
  it('keeps every unfinished Run and only the three most recent finished ones', () => {
    const runs = [...Array.from({ length: 5 }, (_, index) => ({ run: view(`done${index}`, COMPLETED, [{ id: 't', kind: 'k', phase: 'accepted', taskBrief: brief(`DONE${index}`) }]), sinceMs: index })),
      ...Array.from({ length: 2 }, (_, index) => ({ run: view(`open${index}`, RUNNING, [{ id: 't', kind: 'k', phase: 'active', taskBrief: brief(`OPEN${index}`) }]), sinceMs: index }))];
    expect(items(EN, runs).map(row => row.title)).toEqual(['OPEN1', 'OPEN0', 'DONE4', 'DONE3', 'DONE2']);
  });
  it('names the park reason on the row and the reason, failure code and note in the Run window', () => {
    // The Run's own hold park carries its note on the park (domain heldRunState; the snapshot refuses an operator-hold park without one).
    const held = view('h', { kind: 'parked', reason: 'operator-hold', note: 'waiting for the vendor', since: 0, deadline: 1 },
      [{ id: 't', kind: 'k', phase: 'pending', dependencies: [], acceptanceCriteria: [], taskBrief: brief('HELD') }]);
    // A hold laid over another park keeps the original reason and carries its note in the overlay (domain runHoldOverlay).
    const over = view('o', { kind: 'parked', reason: 'needs-input', since: 0, deadline: 1, operatorHold: { schemaVersion: 1, note: 'ask the vendor first' } },
      [{ id: 't', kind: 'k', phase: 'pending', dependencies: [], acceptanceCriteria: [], taskBrief: brief('OVER') }]);
    const failed = view('f', { kind: 'parked', reason: 'progression-failed', failureCode: 'RUN_STORE_CONFLICT', since: 0, deadline: 1 },
      [{ id: 't', kind: 'k', phase: 'pending', dependencies: [], acceptanceCriteria: [], taskBrief: brief('STUCK') }]);
    for (const labels of [EN, TR]) {
      const rows = items(labels, [{ run: held, sinceMs: 0 }, { run: failed, sinceMs: 0 }]);
      expect(rows.map(row => row.state)).toEqual([`${labels.jobs!.runStates['parked']} · ${labels.jobs!.parkReasons!['operator-hold']}`,
        `${labels.jobs!.runStates['parked']} · ${labels.jobs!.parkReasons!['progression-failed']}`]);
      const window = (run: RunView) => runDetailLines(run, labels).map(line => [...(line.label ?? []), ...line.spans].map(part => part.text).join('')).join('\n');
      expect(window(held)).toContain(labels.jobs!.parkReasons!['operator-hold']); expect(window(held)).toContain('waiting for the vendor');
      expect(window(failed)).toContain('RUN_STORE_CONFLICT');
      // B3: the same park with its task still active and counted by the pool names the unknown attempt and its cancel key on the row.
      const holding = { ...view('u', { kind: 'parked', reason: 'progression-failed', failureCode: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', since: 0, deadline: 1 },
        [{ id: 't', kind: 'k', phase: 'active', dependencies: [], acceptanceCriteria: [], taskBrief: brief('HOLD') }]), pool: { activeDispatch: true, poolId: 'w', occupancy: { execution: 1, inFlight: 1 }, drift: [], waiting: [] } } as RunView;
      expect(items(labels, [{ run: holding, sinceMs: 0 }])[0]!.state).toBe(`${labels.jobs!.runStates['parked']} · ${labels.jobs!.parkReasons!['progression-failed']} · ${labels.jobs!.unknownAttempt}`);
      // 246a: released on the proof: the slot is free and the state says the outcome stays unknown.
      const freed = { ...holding, state: { kind: 'running' }, tasks: [{ ...holding.tasks[0]!, phase: 'reconciling', custodyDisposition: 'released' }], pool: { poolId: 'w', occupancy: { execution: 0, inFlight: 0 }, drift: [], waiting: [] } } as RunView;
      expect(items(labels, [{ run: freed, sinceMs: 0 }])[0]!.state).toContain(labels.jobs!.releasedUnknown!);
      // Cancelled as well, only the outcome is open: it no longer reads as running, to the person or to the model.
      const waits = { ...freed, cancellationRequested: true } as RunView; expect(items(labels, [{ run: waits, sinceMs: 0 }])[0]!.state).toBe(labels.jobs!.runStates['outcome-unknown']);
      expect(activeWorkModelNote({ active: null, runs: [{ run: waits, sinceMs: 0 }], nowMs: 0 })).toContain('needs the person');
      // Law 5: a running Run that holds a pool slot says so; after a cancel that freed nothing, that its worker is not proven gone.
      const holdingRun = { ...freed, tasks: [{ ...holding.tasks[0]!, phase: 'active' }], pool: { poolId: 'w', occupancy: { execution: 1, inFlight: 1 }, drift: [], waiting: [] } } as RunView;
      expect(items(labels, [{ run: holdingRun, sinceMs: 0 }])[0]!.state).toBe(`${labels.jobs!.runStates['running']} · ${labels.jobs!.holdsSlot}`);
      expect(items(labels, [{ run: { ...holdingRun, cancellationRequested: true }, sinceMs: 0 }])[0]!.state).toContain(labels.jobs!.cancelHeld!);
      // F-3: the conversation says the park once, with its cause and, for a held unknown attempt, how the person's cancel frees the slot (246a).
      const queued = { ...held, state: RUNNING, pool: { ...holding.pool!, waiting: [{ taskId: 't', reason: { code: 'waiting-pool-slot', poolId: 'w' } }] } } as RunView;
      const finished = { ...held, tasks: [{ ...held.tasks[0]!, phase: 'evaluating', deferredExit: true }] } as RunView;
      const waiting = labels === TR ? 'havuzda yer bekliyor' : 'waiting for a pool slot';
      const resume = labels === TR ? 'işçi bitti, sürdürün' : 'worker finished, resume to continue';
      expect(runListStateText(queued, labels.jobs!)).toBe(waiting);
      expect(items(labels, [{ run: queued, sinceMs: 0 }])[0]!.state).toBe(waiting);
      expect(runListStateText(finished, labels.jobs!)).toContain(resume);
      expect(items(labels, [{ run: finished, sinceMs: 0 }])[0]!.state).toContain(resume);
      const reserved = { ...holding, state: { kind: 'parked', reason: 'progression-failed', since: 0, deadline: 1, failureCode: 'NATIVE_WORKER_PREPARATION_BUSY' } as const, pool: { ...holding.pool!, activeDispatch: false } };
      expect(items(labels, [{ run: reserved, sinceMs: 0 }])[0]!.state).not.toContain(labels.jobs!.unknownAttempt);
      expect(runParkText(reserved, labels.jobs!)).toContain(labels === EN ? 'Another worker held the preparation lock' : 'hazırlık kilidi başka bir işçideydi');
      expect(window(reserved)).toContain('deckent run resume --scope');
      expect(runParkText(reserved, labels.jobs!)).toContain('deckent run resume --scope');
      const told = runParkText(holding, labels.jobs!)!;
      expect(told).toContain('NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED'); expect(told).toContain('deckent run cancel --scope'); // 246a
      expect(runParkText(held, labels.jobs!)).toBeNull();
      // A4: a dependency-failed park (task check rejected) says its typed cause and the close step in the conversation.
      const checkFailed = view('c', { kind: 'parked', reason: 'dependency-failed', since: 0, deadline: 1 }, [{ id: 'check', kind: 'k', phase: 'failed', dependencies: [], acceptanceCriteria: [], taskBrief: brief('CHECK'),
        resultBrief: { schemaVersion: 1, attemptId: 'a', claimLabel: 'CLAIM', report: null, evaluation: { verdict: 'rejected', reason: 'no-change-produced' }, runDelivery: null, openIssues: null } }]);
      const said = runParkText(checkFailed, labels.jobs!)!;
      // A5 #14: a worker call this terminal denied is named with the park (it never ran).
      expect(runParkText(checkFailed, labels.jobs!, [{ tool: 'run_shell', approvalId: '3779df00-0000-4000-8000-000000000004' }])).toContain(labels === EN ? 'You denied its run_shell call (3779df00); it did not run' : 'run_shell çağrısını (3779df00) reddettiniz');
      expect(said).toContain(labels === EN ? 'Not accepted: no change produced.' : 'Kabul edilmedi: değişiklik üretilmedi.'); expect(said).toContain('deckent run close --scope');
      // Walk B8 F1: "did not pass" is said only for a failed acceptance check; an unknown one says the worker could not confirm it, a not-run
      // one that it did not run it, and without the report the cause names both readings.
      const claimed = (outcomes: readonly string[] | null, reason = 'declared-check-not-passed', openIssues: string[] = []) => runParkText({ ...checkFailed, tasks: [{ ...checkFailed.tasks[0]!, resultBrief: { ...checkFailed.tasks[0]!.resultBrief!,
        evaluation: { verdict: 'rejected', reason }, report: outcomes && { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 's', changedFiles: ['docs/hello.md'],
          checks: outcomes.map((outcome, index) => ({ command: 'git diff', outcome, checkId: `c${index}`, role: 'acceptance' })), openIssues } } } }] } as RunView, labels.jobs!)!;
      const issue = claimed(['not-run'], 'acceptance-check-not-run', ['  ', 'two.md\nedit_file password=fixture-value']);
      expect(issue).toContain(labels === EN ? 'the worker reported (unverified): two.md edit_file password=[REDACTED]' : 'sorunu kontrol edin (doğrulanmadı): two.md edit_file password=[REDACTED]');
      expect(issue).not.toContain('fixture-value');
      expect([claimed(['failed']), claimed(['unknown', 'failed']), claimed(['unknown']), claimed(['not-run'], 'acceptance-check-not-run'), claimed(null)].map(text => text.split('\n').find(line => line.startsWith(labels === EN ? 'Not accepted' : 'Kabul edilmedi')))).toEqual(labels === EN
        ? ['Not accepted: an acceptance check in the worker report did not pass.', 'Not accepted: an acceptance check in the worker report did not pass.', 'Not accepted: the worker could not confirm its acceptance check.',
          'Not accepted: the worker did not run its acceptance check.', 'Not accepted: an acceptance check in the worker report did not pass or could not be confirmed.']
        : ['Kabul edilmedi: işçi raporundaki bir kabul kontrolü geçmedi.', 'Kabul edilmedi: işçi raporundaki bir kabul kontrolü geçmedi.', 'Kabul edilmedi: işçi kabul kontrolünü doğrulayamadı.',
          'Kabul edilmedi: işçi kabul kontrolünü çalıştırmadı.', 'Kabul edilmedi: işçi raporundaki bir kabul kontrolü geçmedi ya da doğrulanamadı.']);
      expect(window(over)).toContain(labels.jobs!.parkReasons!['needs-input']); expect(window(over)).toContain('ask the vendor first');
    }
  });
});

/** A real Workline with a /do whose run-create approval is pending until the person decides it on the card. */
function harness(decisionArmMs = 0) {
  let current: RunView = run(RUNNING), release: (() => void) | undefined, decided = false, plans = 0, asks: WorklineApproval[] = [];
  const decisions: string[] = [], pending = pendingBrainFixture(), gate = new Promise<void>(resolve => { release = resolve; });
  const approval: WorklineApproval = { approvalId: pending.proposal.approval!.approvalId, runId: 'r', taskId: '-', requester: 'owner', revision: 0,
    status: 'pending', decision: null, summary: 'Create proposed Run', expiresAt: pending.proposal.approval!.expiresAt };
  const ledger = { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => ['r'], inspectRun: async () => current,
    listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [...decided ? [] : [approval], ...asks], nextAfter: null }),
    decideApproval: async (target: WorklineApproval, answer: 'allow' | 'deny') => {
      if (target.approvalId === approval.approvalId) { decisions.push(answer); decided = true; } else { decisions.push(`${target.approvalId}:${answer}`); asks = asks.filter(item => item !== target); }
      return { ...target, revision: 1, status: 'decided', decision: answer }; } } as unknown as WorklineLedgerPorts;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, focus, work: EN }, ledger, pollMs: 25, approvalPollMs: 40, maxTrackedRuns: 4, decisionArmMs,
    doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['WORK-STARTED', 'PLAN-RESULT'],
      plan: async () => { plans++; if (!decided) { await gate; return pending; }
        return { ...pending, run: current, proposal: { ...pending.proposal, status: 'accepted', approval: null } }; } } }, 160, { rows: 40, letterMs: decisionArmMs ? 1000 : 10 });
  mounted.push(view.instance);
  return { view, decisions, plans: () => plans, release: () => release!(), set: (next: RunView) => { current = next; }, ask: (item: WorklineApproval) => { asks = [...asks, item]; } };
}
const frame = (h: ReturnType<typeof harness>) => h.view.stdout.frame;
const press = async (h: ReturnType<typeof harness>, keys: string, ms = 60) => { h.view.stdin.write(keys); await settle(ms); };

describe('active work strip on the real Workline', () => {
  it('is hidden with no active work, appears for /do without taking the composer, and Enter on /do focuses its card without deciding', async () => {
    const h = harness(DECISION_ARM_DEFAULT); await settle(80);
    expect(frame(h)).not.toContain('Active work');
    await press(h, '/do process order\r');
    await until(() => frame(h).includes(`/do process order · ${EN.activeWork!.planning}`), 'planning row');
    // The strip appearing never takes input: typing continues in the composer.
    await press(h, 'next idea'); expect(frame(h)).toContain('next idea'); expect(frame(h)).toContain('INPUT-FOCUS');
    await press(h, '\u0015'); // Ctrl+U clears the draft
    await press(h, CTRL_T); expect(frame(h)).toContain('› /do process order');
    await press(h, '\r'); expect(frame(h)).toContain('WINDOW-FOCUS'); expect(h.decisions).toEqual([]);
    await press(h, CTRL_O); expect(frame(h)).toContain('INPUT-FOCUS');
    h.release();
    await until(() => frame(h).includes('Create proposed Run') && frame(h).includes('waiting for you'), 'waiting row with the card');
    expect(frame(h)).toMatch(/waiting for you · \d+ min left/u);
    // Slice 2: the card takes the keyboard by itself and arms first, so a key at once is no decision; Ctrl+O gives input back.
    expect(frame(h)).toContain('WINDOW-FOCUS'); await press(h, 'y'); expect(h.decisions).toEqual([]);
    await press(h, CTRL_O); expect(frame(h)).toContain('INPUT-FOCUS');
    await press(h, CTRL_T); expect(frame(h)).toContain(EN.activeWork!.focused); expect(frame(h)).toContain('› /do process order');
    await press(h, 'y'); expect(h.decisions).toEqual([]); // a letter in the strip is no decision either
    await press(h, '\r'); expect(frame(h)).toContain('WINDOW-FOCUS'); expect(h.decisions).toEqual([]); // Enter on /do = focus transfer only (re-arms)
    await until(() => frame(h).includes('press it again'), 'card armed after focus return, early y still remembered'); expect(h.decisions).toEqual([]); await press(h, 'y'); // the explicit key on the focused card
    await until(() => h.decisions.length === 1, 'decision on the card'); expect(h.decisions).toEqual(['allow']);
    await until(() => h.plans() === 2 && frame(h).includes(`ORDER-TASK · r · order · ${EN.jobs!.runStates['running']}`), 'admitted Run row');
  });

  it('follows the Run state, opens its existing window from the strip and drops a finished Run once opened; a worker approval of this session\'s Run opens its card by itself, its /do result stepping aside (L1, A4)', async () => {
    const h = harness(); await settle(80);
    await press(h, '/do process order\r'); h.release();
    await until(() => frame(h).includes('Create proposed Run'), 'card');
    await press(h, 'y'); // slice 2: the card holds the keyboard by itself
    await until(() => frame(h).includes('PLAN-RESULT'), 'result window');
    // F7-2 (A7): the admitted line stands in the conversation (outside the window, which steps aside and closes); the window shows the rest once.
    expect(frame(h).split('WORK-STARTED')).toHaveLength(2); expect(frame(h).indexOf('WORK-STARTED')).toBeLessThan(frame(h).indexOf('PLAN-RESULT'));
    // L1: a worker tool call of the admitted Run asks while the /do result is open; another session's Run only counts in the status line.
    const worker = { identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'att', generation: 1, layoutRevision: 'l' }, tool: 'run_shell', resource: 'git status --short', argsDigest: 'c'.repeat(64) };
    h.ask({ approvalId: 'worker-ask', runId: 'r', taskId: 'task', requester: 'owner/mcp', revision: 0, status: 'pending', decision: null, summary: 'run_shell', expiresAt: Date.now() + 600_000, worker });
    h.ask({ approvalId: 'other-ask', runId: 'other-run', taskId: 'task', requester: 'owner/mcp', revision: 0, status: 'pending', decision: null, summary: 'run_shell', expiresAt: Date.now() + 600_000,
      worker: { ...worker, identity: { ...worker.identity, runId: 'other-run' } } });
    // A4: the Run's own /do result window steps aside for its worker card (no key needed) and comes back after the decision.
    await until(() => frame(h).includes('Approval: worker-ask'), 'the worker card takes the place of its own /do result');
    expect(frame(h)).toContain('Run r · task task'); expect(frame(h)).toMatch(/Time: +\d+:\d{2} left/u); // the Run and Task, and the time left
    await press(h, ESC);
    await until(() => h.decisions.includes('worker-ask:deny'), 'the person answers on the same card');
    await until(() => frame(h).includes('PLAN-RESULT'), 'the /do result comes back after the decision');
    await press(h, CTRL_O); await press(h, ESC); // close the /do result
    await until(() => frame(h).includes(EN.live!.tasksTitle), 'automatic /tasks');
    await press(h, CTRL_O); await press(h, ESC);
    await settle(300); expect(frame(h)).not.toContain('Approval: other-ask'); expect(frame(h)).not.toContain('Approval: worker-ask');
    // An unanswered card that expires decides nothing, and Esc closes it: a card opened by itself never traps the terminal.
    h.ask({ approvalId: 'late-ask', runId: 'r', taskId: 'task', requester: 'owner/mcp', revision: 0, status: 'pending', decision: null, summary: 'run_shell', expiresAt: Date.now() + 1500, worker });
    await until(() => frame(h).includes('Approval: late-ask'), 'the next worker card opens by itself');
    await until(() => frame(h).includes('Time is up'), 'it expires unanswered', 500);
    await press(h, ESC);
    await until(() => !frame(h).includes('Approval: late-ask'), 'Esc closes the expired card');
    expect(h.decisions.filter(item => item.startsWith('late-ask'))).toEqual([]);
    await until(() => frame(h).includes(`ORDER-TASK · r · order · ${EN.jobs!.runStates['running']}`), 'running row');
    h.set({ ...run(NEEDS, { phase: 'pending' }), revision: 2 });
    await until(() => frame(h).includes(`ORDER-TASK · r · order · ${EN.activeWork!.needsYou}`), 'needs-you row');
    h.set({ ...run(COMPLETED, { phase: 'accepted' }), revision: 3 });
    await until(() => frame(h).includes(`ORDER-TASK · r · order · Outcome unknown · Details · /runs`), 'completed row');
    await press(h, 'draft stays');
    await press(h, CTRL_T); await press(h, '\r');
    await until(() => frame(h).includes(`[Outcome unknown · Details · /runs] · r`), 'run detail window (the /run read model)');
    expect(frame(h)).toContain('WINDOW-FOCUS');
    await press(h, ESC, 100);
    expect(frame(h)).not.toContain('Active work'); // the finished Run left the strip once the person opened it
    await press(h, ' more'); expect(frame(h)).toContain('draft stays more'); // the composer holds input again
  });

  it.each(['/run', '/runs'])('a finished Run also leaves the strip once the person opens it with %s', async command => {
    const h = harness(); await settle(80);
    await press(h, '/do process order\r'); h.release();
    await until(() => frame(h).includes('Create proposed Run'), 'card');
    await press(h, 'y'); // slice 2: the card holds the keyboard by itself
    await until(() => frame(h).includes('PLAN-RESULT'), 'result window');
    // A5 #11: the Run settles while its /do window is open: the window closes by itself (no Ctrl+O, Esc) and the completion line shows.
    h.set({ ...run(COMPLETED, { phase: 'accepted' }), revision: 3 });
    await until(() => !frame(h).includes('PLAN-RESULT') && frame(h).includes(`Run r · Outcome unknown`), 'the settled Run closes its /do window');
    expect(frame(h)).toContain('WORK-STARTED'); // F7-2: the admitted line outlives its window
    await settle(200); expect(frame(h)).not.toContain(EN.live!.tasksTitle); // A5 #15: nothing live to follow, so no window opens by itself
    await until(() => frame(h).includes(`ORDER-TASK · r · order · Outcome unknown · Details · /runs`), 'completed row');
    await press(h, `${command}\r`, 120);
    if (command === '/run') { await until(() => frame(h).includes(EN.live!.runsTitle), 'run picker'); await press(h, '\r', 120); }
    await until(() => frame(h).includes(command === '/run' ? `[Outcome unknown · Details · /runs] · r` : EN.live!.runsTitle), 'run window');
    if (!frame(h).includes('WINDOW-FOCUS')) await press(h, CTRL_O);
    await press(h, ESC, 120);
    await until(() => !frame(h).includes('Active work'), 'finished Run left the strip');
  });

  it('Esc and Ctrl+T give input back to the composer; arrows move the selection only while the strip holds input', async () => {
    const h = harness(); await settle(80);
    await press(h, '/do process order\r');
    await until(() => frame(h).includes(EN.activeWork!.title), 'strip');
    await press(h, CTRL_T); expect(frame(h)).toContain(EN.activeWork!.focused);
    await press(h, 'abc'); expect(frame(h)).not.toContain('abc'); // the strip holds input: nothing reaches the composer
    await press(h, ESC); expect(frame(h)).toContain(EN.activeWork!.title);
    await press(h, 'abc'); expect(frame(h)).toContain('abc');
    await press(h, CTRL_T); await press(h, DOWN); await press(h, CTRL_T); expect(frame(h)).toContain(EN.activeWork!.title);
    h.release();
  });
});

it('keeps the selected work identity through a live strip refresh, even when two requests have the same title', async () => {
  let frame = '';
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame = chunk.toString(); done(); } }), { isTTY: true, rows: 20, columns: 120 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const items = activeWorkItems({ labels: EN.activeWork!, jobs: EN.jobs!, duration: EN.workerLine, nowMs: 0, active: null,
    runs: ['FRONT', 'TARGET', 'AFTER'].map((title, index) => ({ run: run(RUNNING, { phase: 'active', title }, title), sinceMs: 3 - index })) });
  const opened: string[] = [];
  function BackgroundWindow({ commandId, request }: { readonly commandId: string; readonly request: boolean }) {
    const focused = useWindowLayer(request ? `do:${commandId}` : commandId);
    return createElement(Text, null, `${focused ? 'FOCUSED' : 'BACKGROUND'} ${request ? commandId : `unrelated ${commandId}`}`);
  }
  const view = (rows: typeof items, top?: string, request = true) => createElement(WindowStackProvider, { composerDefault: true, children: [
    createElement(ActiveWorkStrip, { key: 'strip', items: rows, labels: EN.activeWork!, rows: 6, focused: true,
      onFocus: () => undefined, onOpen: item => { opened.push(item.title); } }),
    top ? createElement(WindowOpeningContext.Provider, { key: 'window', value: 'background' }, createElement(BackgroundWindow, { commandId: top, request })) : null,
  ] });
  const instance = render(view(items), { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
    interactive: true, debug: true, patchConsole: false });
  mounted.push(instance);
  await until(() => frame.includes('› FRONT'), 'first Run highlighted');
  stdin.write(DOWN);
  await until(() => frame.includes('› TARGET'), 'second Run highlighted');
  instance.rerender(view(items.slice(1)));
  await until(() => !frame.includes('FRONT'), 'preceding Run removed');
  stdin.write('\r');
  await until(() => opened.length > 0, 'Run opened');
  expect(opened).toEqual(['TARGET']);

  instance.rerender(view([items[0]!, items[2]!]));
  await until(() => !frame.includes('TARGET') && frame.includes('FRONT'), 'selected Run removed');
  stdin.write('\r'); await settle(60);
  expect(opened).toEqual(['TARGET']);
  expect(frame).toContain('Selected work is no longer in the list.');
  stdin.write(DOWN);
  await until(() => frame.includes('› FRONT'), 'explicit new selection');
  stdin.write('\r');
  await until(() => opened.length === 2, 'newly selected Run opened');
  expect(opened).toEqual(['TARGET', 'FRONT']);

  const request = (commandId: string, phase: 'planning' | 'waiting') => activeWorkItems({ labels: EN.activeWork!, jobs: EN.jobs!, duration: EN.workerLine,
    nowMs: 0, runs: [], active: { commandId, title: 'same title', phase, sinceMs: 0 } });
  instance.rerender(view(request('request-a', 'planning'), 'request-a'));
  await until(() => frame.includes('BACKGROUND request-a'), 'first planning window');
  stdin.write(DOWN);
  await until(() => frame.includes('› /do same title'), 'first request selected');
  instance.rerender(view(request('request-a', 'waiting'), 'request-a'));
  await until(() => /› \/do same title[^\n]*waiting for you/u.test(frame), 'same request stays selected while waiting');

  instance.rerender(view(request('request-b', 'planning'), 'request-b'));
  await until(() => frame.includes('BACKGROUND request-b'), 'replacement window with equal title');
  stdin.write('\r'); await settle(60);
  expect(frame).toContain('Selected work is no longer in the list.');
  expect(frame).toContain('BACKGROUND request-b');

  stdin.write(DOWN);
  await until(() => frame.includes('› /do same title'), 'replacement explicitly selected');
  instance.rerender(view(request('request-b', 'planning'), 'request-b', false));
  await until(() => frame.includes('BACKGROUND unrelated request-b'), 'unrelated top window with the raw command ID');
  stdin.write('\r'); await settle(60);
  expect(frame).toContain('BACKGROUND unrelated request-b');
  expect(frame).toContain('› /do same title');
  instance.rerender(view(request('request-b', 'planning'), 'request-b'));
  await until(() => frame.includes('BACKGROUND request-b'), 'selected request is top');
  stdin.write('\r');
  await until(() => frame.includes('FOCUSED request-b'), 'Enter focuses the explicitly selected request');
});
