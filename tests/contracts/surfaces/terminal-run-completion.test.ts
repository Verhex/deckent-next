import { createElement } from 'react';
import { appendFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectResultBrief, type RunProposalResult, type RunView, type SurfaceFollowEvent } from '#engine/index.js';
import type { WorkLedgerEntry, WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { liveRunEntry, liveWindowLines, runCompletionText, runDetailLines } from '#surfaces/core/terminal-work/index.js';
import { withSurfaceSnapshot } from '#surfaces/core/terminal-admin/index.js';
import { recordingPort } from '../support/recording-delivery-port.js';
import { awaiting, RUNNING, run as deliveryRun } from '../support/delivery-window-runs.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { terminalConfigSchema } from '#adapters/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

const captured = vi.hoisted(() => ({ entries: [] as WorkLedgerEntry[], seen: new WeakSet<object>() }));
vi.mock('#surfaces/core/terminal-work/index.js', async importOriginal => {
  const original = await importOriginal<typeof import('#surfaces/core/terminal-work/index.js')>();
  return { ...original, LedgerEntryRow(props: Parameters<typeof original.LedgerEntryRow>[0]) {
    if (!captured.seen.has(props.entry)) { captured.seen.add(props.entry); captured.entries.push(props.entry); }
    return createElement(original.LedgerEntryRow, props);
  } };
});
const runId = 'do-run', EN = workSurfaceLabels('en'), TR = workSurfaceLabels('tr');
const unknownProgression = 'Current service diagnosis is unavailable; automatic progression is unknown.';
const inspectProgression = 'Inspect again for the current cause and next step:';
const brief = projectResultBrief('attempt', { verdict: 'accepted' }, { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: {
  schemaVersion: 1, summary: 'CLAIM-SENTINEL', changedFiles: [], checks: [{ command: 'verify-order', outcome: 'failed' }], openIssues: ['ISSUE-SENTINEL'],
} }, null, { deliveryOutlook: 'awaiting-delivery', failedTests: { count: 2, names: ['TEST-SENTINEL'], truncated: true } });
function run(id = runId, terminal = false, output = true): RunView {
  return { schemaVersion: 3, scopeId: 'scope-a', runId: id, revision: terminal ? 2 : 1, cancellationRequested: false,
    state: terminal ? { kind: 'terminal', outcome: 'completed', reason: 'completed' } : { kind: 'running' },
    tasks: [{ id: 'task', phase: terminal ? 'accepted' : 'active',
      taskBrief: { schemaVersion: 1, task: 'TASK-SENTINEL', scopePaths: [], acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] },
      ...(output ? { resultBrief: brief } : {}) }] } as unknown as RunView;
}
const mounted: ReturnType<typeof mountWorkline>[] = [];
beforeEach(() => { captured.entries = []; captured.seen = new WeakSet(); });
afterEach(() => { for (const view of mounted.splice(0)) view.instance.unmount(); });
function harness(output = true, limit = 2, withPush = true) {
  let current = run(), tick: (() => void) | undefined, reads = 0;
  const ledger: WorklineLedgerPorts = { scopeId: 'scope-a', listWorkers: async () => ({ schemaVersion: 1, scopeId: 'scope-a', observedAt: Date.now(), sources: [] }),
    listRunIds: async () => [runId, 'foreign'], inspectRun: async id => id === runId ? current : run('foreign', true),
    ...(withPush ? { readSurfaceSnapshot: async () => { reads++; return { scopeId: 'scope-a', denied: [], runs: [current, run('foreign', true)] }; },
      followEvents: async function* (signal: AbortSignal): AsyncIterable<SurfaceFollowEvent> {
        while (!signal.aborted) {
          yield { control: 'start', scopeId: 'scope-a', cursors: { worker: 0, run: 0, approval: 0 } };
          await new Promise<void>(resolve => { tick = resolve; signal.addEventListener('abort', resolve, { once: true }); });
        }
      } } : {}) };
  const plan = vi.fn(async () => ({ schemaVersion: 1, proposal: { status: 'admitted' }, run: current } as unknown as RunProposalResult));
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: EN }, ledger, maxTrackedRuns: limit, pollMs: withPush ? 60_000 : 25,
    doPlan: { planning: 'PLANNING', cancelHint: 'ESC', requestHint: 'REQUEST', plan, lines: () => ['WORK-STARTED', 'ADMITTED-PREVIEW'] } }, 220);
  mounted.push(view);
  return { view, plan, ledger, reads: () => reads, publish: (next: RunView) => { current = next; tick?.(); },
    finish: () => { current = run(runId, true, output); tick?.(); }, pulse: () => tick?.() };
}
const completions = () => captured.entries.filter(entry => entry.kind === 'notice' && /^(?:TASK-SENTINEL|Run do-run) · /u.test(entry.text));
async function admit(h: ReturnType<typeof harness>) {
  await settle(); h.view.stdin.write('/do process order\r');
  await until(() => h.view.stdout.frame.includes('ADMITTED-PREVIEW'), 'admission preview');
  h.view.stdin.write('\u000f'); await settle(40); h.view.stdin.write('\u001b'); // R2: focus the automatic /do result before closing.
  await until(() => h.view.stdout.frame.includes(EN.live!.tasksTitle), 'tasks window');
  h.view.stdin.write('\u000f'); await settle(40); h.view.stdin.write('\u001b'); await settle(); // Automatic /tasks keeps the composer focused.
}

function reopen(initial: readonly RunView[], locale: 'en' | 'tr' = 'en', maxTrackedRuns = 4) {
  let runs = initial, tick: (() => void) | undefined;
  const list = vi.fn(async () => runs.filter(item => item.state.kind !== 'terminal' || item.tasks.some(task => task.resultBrief?.deliveryOutlook === 'awaiting-delivery')).map(item => item.runId));
  const inspect = vi.fn(async (id: string) => runs.find(item => item.runId === id) ?? null);
  const ledger = withSurfaceSnapshot({ scopeId: 's', listRunIds: list, inspectRun: inspect, inspectRunObservation: inspect,
    listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', observedAt: Date.now(), sources: [] }),
    followEvents: async function* (signal) {
      while (!signal.aborted) {
        yield { control: 'start', scopeId: 's', cursors: { run: 0, worker: 0, approval: 0 } };
        await new Promise<void>(resolve => { tick = resolve; signal.addEventListener('abort', resolve, { once: true }); });
      }
    } }, async () => ({ binding: 'b', policy: 'p', kinds: ['run', 'worker', 'approval'] }));
  const { port, calls } = recordingPort();
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale), delivery: deliveryWindowLabels(locale) },
    ledger, maxTrackedRuns, delivery: { port, confirmTimeoutMs: 60_000 }, pollMs: 60_000,
    doPlan: { planning: 'PLANNING', cancelHint: 'ESC', requestHint: 'REQUEST', lines: () => ['WORK-STARTED', 'ADMITTED-PREVIEW'],
      plan: async () => ({ schemaVersion: 1, proposal: { status: 'accepted' }, run: deliveryRun(RUNNING, 'active') } as unknown as RunProposalResult) } });
  mounted.push(view);
  return { view, list, inspect, calls, publish(next: readonly RunView[]) { runs = next; tick?.(); } };
}
it('opens twice with three parked jobs in the summary alone and announces one later completion once', async () => {
  const parked = ['one', 'two', 'three'].map(id => deliveryRun({ kind: 'parked', reason: 'dependency-failed', since: 1, deadline: 2 }, 'failed', undefined, id, id));
  for (const second of [false, true]) {
    const start = captured.entries.length, h = reopen(parked);
    await until(() => h.view.stdout.text.includes('3 unfinished'), 'opening'); await settle();
    h.publish(parked); await until(() => h.list.mock.calls.length === 2, 'unchanged'); await settle();
    expect(captured.entries.slice(start)).toEqual([expect.objectContaining({ text: expect.stringContaining('3 unfinished') })]);
    expect(h.view.stdout.frame).not.toContain(EN.activeWork!.title);
    if (second) {
      const ended = [deliveryRun(awaiting().state, 'accepted', 'none', 'one', 'one'), ...parked.slice(1)];
      h.publish(ended); await until(() => h.list.mock.calls.length === 3, 'completion'); await settle();
      h.publish(ended); await until(() => h.list.mock.calls.length === 4, 'duplicate'); await settle();
      expect(captured.entries.slice(start + 1)).toEqual([expect.objectContaining({ text: 'one · completed' })]);
    }
    h.view.instance.unmount();
  }
});
it('announces a change of park reason even when the park time is unchanged and the row is hidden', async () => {
  const parked = { kind: 'parked', reason: 'operator-hold', since: 1, deadline: 2 } as const;
  const h = reopen([deliveryRun(parked, 'pending')]);
  await until(() => h.view.stdout.text.includes('1 unfinished'), 'opening');
  const changed = { ...deliveryRun({ ...parked, reason: 'needs-input' }, 'pending'), revision: 2 };
  for (const count of [2, 3]) {
    h.publish([changed]); await until(() => h.list.mock.calls.length === count, 'changed park'); await settle();
  }
  expect(captured.entries.slice(1)).toEqual([expect.objectContaining({ text: expect.stringContaining('needs your input') })]);
});
it('makes room for a new /do at the two-job limit and shows its completion and delivery card', async () => {
  const old = ['one', 'two'].map(id => deliveryRun(RUNNING, 'active', undefined, id, id));
  const h = reopen(old, 'en', 2);
  await until(() => h.view.stdout.text.includes('2 unfinished'), 'opening'); await settle();
  h.view.stdin.write('/do process order\r');
  await until(() => h.view.stdout.frame.includes('ADMITTED-PREVIEW'), 'new admission'); await settle();
  const before = h.list.mock.calls.length;
  h.publish([...old, awaiting()]); await until(() => h.list.mock.calls.length > before, 'new result'); await settle();
  expect(captured.entries.filter(row => row.kind === 'notice' && row.text.startsWith('ORDER-TASK · completed'))).toHaveLength(1);
  await until(() => h.view.stdout.frame.includes('Delivery · ORDER-TASK'), 'delivery card');
  expect(h.calls).toEqual(['preview:r']);
  expect(h.view.stdout.text).not.toContain('Completion tracking is full');
});
it('resumes unfinished work in one opening read, follows even a job leaving the list, and offers its delivery once', async () => {
  const h = reopen([deliveryRun(RUNNING, 'active'), deliveryRun(RUNNING, 'active', undefined, 'other', 'SECOND')]);
  await until(() => h.view.stdout.text.includes('2 unfinished'), 'opening'); await settle();
  expect(h.list).toHaveBeenCalledExactlyOnceWith('unfinished'); expect(h.inspect).toHaveBeenCalledTimes(2);
  const ended = [awaiting(), deliveryRun(awaiting().state, 'accepted', 'none', 'other', 'SECOND')];
  h.publish(ended); await until(() => h.view.stdout.frame.includes('Delivery · ORDER-TASK'), 'delivery window');
  h.publish(ended); await until(() => h.list.mock.calls.length === 3, 'duplicate snapshot'); await settle();
  expect(h.calls).toEqual(['preview:r']);
  for (const title of ['ORDER-TASK', 'SECOND']) expect(captured.entries.filter(row => row.kind === 'notice' && row.text.startsWith(title + ' · '))).toHaveLength(1);
});
it('shows only one opening count for pending deliveries without replaying cards or including set-aside or foreign work', async () => {
  const aside = awaiting('aside'), task = aside.tasks[0]!;
  const runs = [awaiting(), awaiting('another'), { ...awaiting('foreign'), scopeId: 'elsewhere' },
    { ...aside, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, setAside: true } }] }];
  const h = reopen(runs, 'tr');
  await until(() => h.inspect.mock.calls.length === 4, 'opening'); await settle(); h.publish(runs);
  await until(() => h.list.mock.calls.length === 2, 'refresh'); await settle();
  expect(captured.entries).toEqual([expect.objectContaining({ text: '2 teslim bekliyor · /deliver' })]);
  expect(h.calls).toEqual([]);
});
it('bounds restored work, counts pre-end deliveries without asking, and rejects foreign Runs', async () => {
  const ready = awaiting(), task = ready.tasks[0]!;
  const early: RunView = { ...ready, state: RUNNING, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, beforeEnd: true } }] };
  const runs = [early, { ...early, scopeId: 'other', runId: 'foreign' }, ...['2', '3', '4', '5', '6'].map(id => deliveryRun(RUNNING, 'active', undefined, id))];
  const h = reopen(runs);
  await until(() => h.view.stdout.text.includes('6 unfinished'), 'opening'); await settle();
  expect(captured.entries.filter(row => row.kind === 'notice' && row.text.includes('Tracking the first 4'))).toHaveLength(1);
  expect(h.view.stdout.text).toContain('1 awaiting delivery · /deliver'); expect(h.calls).toEqual([]);
  h.publish([]); await until(() => h.list.mock.calls.length === 2, 'next read'); await settle();
  expect(h.inspect.mock.calls.slice(runs.length).flat()).toEqual(['r', '2', '3', '4']);
});
it('opens quietly with no extra reads when there is no work', async () => {
  const h = reopen([]); await until(() => h.list.mock.calls.length > 0, 'opening'); await settle();
  expect(h.list).toHaveBeenCalledExactlyOnceWith('unfinished'); expect(h.inspect).not.toHaveBeenCalled();
  expect(captured.entries).toEqual([]); expect(h.calls).toEqual([]);
});

describe('session /do completion and shared /run briefs', () => {
  it('notifies through the real Workline with /tasks closed, once across duplicate snapshots', async () => {
    const h = harness(); await admit(h);
    expect(h.view.stdout.frame).not.toContain(EN.live!.tasksTitle); h.finish();
    await until(() => completions().length === 1, 'completion');
    expect(completions()[0]).toMatchObject({ kind: 'notice', id: 'system-summary', level: 'info' });
    const text = (completions()[0] as Extract<WorkLedgerEntry, { kind: 'notice' }>).text;
    expect(text).toBe(`TASK-SENTINEL · ${EN.jobs!.runStates['completed']}. Delivery is pending: open it with /deliver.`); // the counts and the id stay in /runs and /run
    await until(() => h.view.stdout.text.includes(text.split('\n')[0]!.slice(0, 60)), 'completion scrollback'); // the longer line wraps in the frame
    if (process.env['DONGU_FRAME_PROOF']) appendFileSync(process.env['DONGU_FRAME_PROOF'], `\n## Completion, tasks closed\n${h.view.stdout.frame}\n`);
    const before = h.reads(); h.pulse(); await until(() => h.reads() > before, 'repeated snapshot'); await settle();
    expect(completions()).toHaveLength(1); expect(captured.entries.some(entry => entry.kind === 'notice' && entry.text.startsWith('Run foreign'))).toBe(false);
  });
  it('does not adopt unrelated Runs first seen after opening', async () => {
    const h = reopen([]); await until(() => h.list.mock.calls.length === 1, 'opening'); await settle();
    h.publish([deliveryRun(RUNNING, 'active')]); await until(() => h.inspect.mock.calls.length === 1, 'later running snapshot'); await settle();
    h.publish([awaiting()]); await until(() => h.inspect.mock.calls.length === 2, 'terminal snapshot'); await settle();
    expect(captured.entries).toEqual([]); expect(h.calls).toEqual([]);
  });
  it('ignores stale revisions and foreign-scope snapshots without losing the eventual completion', async () => {
    const h = harness(); await admit(h);
    for (const invalid of [{ ...run(runId, true), revision: 0 }, { ...run(runId, true), scopeId: 'other-scope' }]) {
      const before = h.reads(); h.publish(invalid); await until(() => h.reads() > before, 'invalid snapshot'); await settle();
      expect(completions()).toHaveLength(0);
    }
    h.finish(); await until(() => completions().length === 1, 'current completion');
  });
  it('announces a completion racing with admission only after its authorized snapshot', async () => {
    const h = harness(); h.finish(); await until(() => h.reads() > 0, 'opening terminal snapshot');
    expect(completions()).toHaveLength(0); await settle(); h.view.stdin.write('/do process order\r');
    // A5 #11: a Run settled by the time its /do window would show gets no stale "Admitted" window (skipped, or closed once the line is said).
    await until(() => completions().length === 1, 'raced completion'); await until(() => !h.view.stdout.frame.includes('ADMITTED-PREVIEW'), 'no stale /do window');
    h.pulse(); await settle(); expect(completions()).toHaveLength(1);
  });
  it('keeps the first open Run tracked and visibly warns when config capacity is full', async () => {
    const h = harness(true, 1); await admit(h);
    h.plan.mockResolvedValueOnce({ schemaVersion: 1, proposal: { status: 'accepted' }, run: run('second-run') } as unknown as RunProposalResult);
    h.view.stdin.write('/do another order\r');
    await until(() => captured.entries.some(entry => entry.kind === 'notice' && entry.text.includes('Completion tracking is full (1)')), 'capacity warning');
    h.view.stdin.write('\u000f'); await settle(40); h.view.stdin.write('\u001b');
    await until(() => h.view.stdout.frame.includes(EN.live!.tasksTitle), 'handoff retries registration');
    expect(captured.entries.filter(entry => entry.kind === 'notice' && entry.text.includes('Completion tracking is full (1)'))).toHaveLength(1);
    expect(h.plan).toHaveBeenCalledTimes(2); h.finish(); await until(() => completions().length === 1, 'first Run retained');
  });
  it('keeps state/counts and an explicit unavailable line without read-output details or invented delivery totals', async () => {
    const h = harness(false); await admit(h); h.finish(); await until(() => completions().length === 1, 'redacted completion');
    const text = (completions()[0] as Extract<WorkLedgerEntry, { kind: 'notice' }>).text;
    expect(text).toContain('Run do-run · Outcome unknown · accepted 1'); expect(text).toContain(`Delivery: not known yet for 1 accepted task(s); details: /run, then choose Run ${runId}.`); expect(text).not.toContain('Not observed, awaiting');
    expect(captured.entries.filter(entry => entry.kind === 'notice' && entry.text === EN.jobs!.detailsUnavailable)).toHaveLength(1);
    for (const secret of ['TASK-SENTINEL', 'CLAIM-SENTINEL', 'ISSUE-SENTINEL', 'TEST-SENTINEL']) expect(text).not.toContain(secret);
    expect(text).not.toContain('Delivery is pending');
    h.pulse(); await settle(); expect(completions()).toHaveLength(1);
    expect(captured.entries.filter(entry => entry.kind === 'notice' && entry.text === EN.jobs!.detailsUnavailable)).toHaveLength(1);
  });
  it('observes admitted runs when only the existing inspection/poll ports are available', async () => {
    const h = harness(true, 2, false); await admit(h); h.finish(); await until(() => completions().length === 1, 'poll completion');
    await settle(60); expect(completions()).toHaveLength(1);
  });
  it.each(['en', 'tr'] as const)('%s /run renders shared CLAIM, open issues, failed tests and delivery outlook', async locale => {
    const work = workSurfaceLabels(locale), current = run(runId, true);
    const text = runDetailLines(current, work).map(line => line.spans.map(item => item.text).join('')).join('\n');
    expect(text).not.toContain(locale === 'en' ? unknownProgression : 'Güncel servis tanısı okunamadı; otomatik ilerleme durumu bilinmiyor.');
    expect(text).not.toContain(locale === 'en' ? inspectProgression : 'Güncel neden ve sonraki adım için yeniden inceleyin:');
    for (const detail of ['CLAIM-SENTINEL', 'ISSUE-SENTINEL', 'TEST-SENTINEL', 'verify-order']) expect(text).toContain(detail);
    const h = harness(); h.view.instance.unmount();
    const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work }, ledger: { ...h.ledger, followEvents: undefined, readSurfaceSnapshot: undefined, inspectRun: async () => current } }, 220, { rows: 100 });
    mounted.push(view); await settle(); view.stdin.write('/run\r'); await until(() => view.stdout.frame.includes('> TASK-SENTINEL'), 'run picker');
    expect(view.stdout.frame).not.toContain(locale === 'en' ? unknownProgression : 'Güncel servis tanısı okunamadı; otomatik ilerleme durumu bilinmiyor.');
    expect(view.stdout.frame).not.toContain(locale === 'en' ? inspectProgression : 'Güncel neden ve sonraki adım için yeniden inceleyin:');
    view.stdin.write('\r'); await until(() => view.stdout.frame.includes('CLAIM-SENTINEL'), 'rendered brief');
    expect(view.stdout.frame).toContain('ISSUE-SENTINEL'); expect(view.stdout.frame).toContain('TEST-SENTINEL');
    if (process.env['DONGU_FRAME_PROOF']) appendFileSync(process.env['DONGU_FRAME_PROOF'], `\n## /run ${locale}\n${view.stdout.frame}\n`);
  });
  it('withholds denied task briefs while keeping authorized task details in a mixed /run', () => {
    const visible = run(runId, true), denied = run('denied', true, false).tasks[0]!;
    const text = runDetailLines({ ...visible, tasks: [visible.tasks[0]!, { ...denied, taskBrief: { ...denied.taskBrief!, task: 'DENIED-TASK' } }] }, EN)
      .flatMap(line => [...(line.label ?? []), ...line.spans]).map(item => item.text).join('\n');
    expect(text).toContain('CLAIM-SENTINEL'); expect(text).toContain(EN.jobs!.detailsUnavailable); expect(text).not.toContain('DENIED-TASK');
  });
  it('uses config defaults and validates bounds instead of a surface fallback literal', () => {
    expect(terminalConfigSchema.parse({ maxTrackedRuns: 1 }).maxTrackedRuns).toBe(1);
    for (const maxTrackedRuns of [0, -1, 1.5, 10_001]) expect(terminalConfigSchema.safeParse({ maxTrackedRuns }).success).toBe(false);
    expect(runCompletionText(run(runId, true, false), TR.jobs!)).toContain('kabul 1');
  });
});

it.each(['en', 'tr'] as const)('%s generic business completions omit code delivery counts, while a positive patch count remains visible', locale => {
  const current = run(runId, true), jobs = workSurfaceLabels(locale).jobs!;
  const generic = { ...current, tasks: current.tasks.map(task => ({ ...task, resultBrief: { ...task.resultBrief!, deliveryOutlook: 'none' as const } })) };
  const text = runCompletionText(generic, jobs); expect(text).not.toMatch(/patch|yama/); expect(text).not.toMatch(/Delivery:|Teslim:/);
  // A5 #12: the line names the work by its title; only a Run whose task cannot be read is named by the 8-character head of its id.
  const hex = 'ab12'.repeat(16); expect(runCompletionText({ ...current, runId: hex }, jobs)).not.toContain(hex);
  expect(runCompletionText({ ...current, runId: hex }, jobs)).not.toContain(hex.slice(0, 8)); expect(runCompletionText({ ...run(hex, true, false) }, jobs)).toContain(hex.slice(0, 8));
  // A5 #14: a worker call this terminal denied is named on a completed Run as well.
  expect(runCompletionText(current, jobs, [{ tool: 'run_shell', approvalId: '3779df00-0000-4000-8000-000000000004' }])).toContain(locale === 'en' ? 'You denied its run_shell call (3779df00)' : 'run_shell çağrısını (3779df00) reddettiniz');
  expect(runCompletionText(current, jobs)).not.toMatch(/patch not prepared 0|yama hazır değil 0/);
  const patch = { ...current, tasks: current.tasks.map(task => ({ ...task, resultBrief: { ...task.resultBrief!, deliveryOutlook: 'patch-not-prepared' as const } })) };
  for (const cards of [true, false]) {
    expect(runCompletionText(patch, jobs, [], cards)).toBe(locale === 'en' ? 'TASK-SENTINEL · No patch · Details · /runs' : 'TASK-SENTINEL · Yama yok · Ayrıntı · /runs');
  }
  const combined = runCompletionText({ ...patch, tasks: [...patch.tasks, { ...current.tasks[0]!, id: 'second' }] }, jobs);
  expect(combined).toContain(locale === 'en' ? 'patch not prepared 1, awaiting delivery 1' : 'yama hazır değil 1, bekliyor 1');
  expect(combined).toContain('/deliver');
  // F-W3: where this terminal opens the awaiting delivery's card by itself, the line points at that card, not at /deliver.
  const awaiting = { ...current, tasks: current.tasks.map(task => ({ ...task, resultBrief: { ...task.resultBrief!, deliveryOutlook: 'awaiting-delivery' as const } })) };
  expect(runCompletionText(awaiting, jobs).replace('\n', ' ')).toBe(locale === 'en'
    ? 'TASK-SENTINEL · completed. Delivery is pending: open it with /deliver.' : 'TASK-SENTINEL · tamamlandı. Teslim bekliyor: /deliver ile açın.');
  expect(runCompletionText(awaiting, jobs, [], true)).toContain(locale === 'en' ? 'Delivery is pending: answer its card (Ctrl+O).' : 'Teslim bekliyor: kartını yanıtlayın (Ctrl+O).');
  expect(runCompletionText(awaiting, jobs, [], true)).not.toMatch(/Delivery: |Teslim: /u); expect(runCompletionText(awaiting, jobs)).not.toMatch(/unknown 0|bilinmiyor 0|none 0|gerekmiyor 0/u); // F-W6: only counts that are not zero
  expect(runCompletionText(awaiting, jobs, [], true)).not.toContain('/deliver'); expect(runCompletionText(awaiting, jobs)).toContain('/deliver');
  // A4: a failed Run's rejected task owes no delivery: no garbled "none Not observed, awaiting delivery Not observed, unknown 1" line.
  const failed = { ...current, state: { kind: 'terminal', outcome: 'failed', reason: 'failed' }, tasks: current.tasks.map(task => ({ ...task, phase: 'failed', resultBrief: { ...task.resultBrief!, deliveryOutlook: undefined, evaluation: { verdict: 'rejected' as const } } })) } as unknown as RunView;
  expect(runCompletionText(failed, jobs)).not.toMatch(/Delivery:|Teslim:/);
  // A failed Run with one accepted task (no outlook is computed for a failed Run) still prints no delivery line.
  const mixed = { ...failed, tasks: [...failed.tasks, { ...current.tasks[0]!, id: 'ok', phase: 'accepted', resultBrief: { ...current.tasks[0]!.resultBrief!, deliveryOutlook: undefined } }] } as unknown as RunView;
  expect(runCompletionText(mixed, jobs)).not.toMatch(/Delivery:|Teslim:/);
});

it('uses the shared result in place of completed and never offers a hidden or set-aside patch', () => {
  const current = run(runId, true), task = current.tasks[0]!;
  const aside = { ...task, resultBrief: { ...brief, setAside: true as const } };
  const delivered = { ...task, id: 'second', resultBrief: { ...brief, runDelivery: { state: 'delivered' as const, commit: null } } };
  for (const [ended, en, tr] of [
    [{ ...current, deliveryStatus: 'not-visible' }, 'Not visible', 'Yetki sınırlı'],
    [{ ...current, tasks: [aside, delivered] }, 'Partial delivery', 'Kısmi teslim'],
    [{ ...current, tasks: [{ ...task, resultBrief: { ...brief, deliveryOutlook: undefined } }] }, 'Outcome unknown', 'Sonuç belirsiz'],
    [{ ...current, tasks: [aside] }, 'Set aside', 'Kenara bırakıldı'],
  ] as const) {
    for (const [work, word] of [[EN, en], [TR, tr]] as const) {
      const text = runCompletionText(ended, work.jobs!);
      expect(text).toContain(`TASK-SENTINEL · ${word}`);
      expect(text).not.toMatch(/completed|tamamlandı|\/deliver/u);
    }
  }
});

it.each(['en', 'tr'] as const)('%s completion line names what an accepted verdict rests on, and omits it without criteria', locale => {
  const current = run(runId, true), jobs = workSurfaceLabels(locale).jobs!;
  expect(runCompletionText(current, jobs)).not.toContain(locale === 'en' ? 'Accepted on' : 'Kabul dayanağı');
  const withCriteria = { ...current, tasks: current.tasks.map(task => ({ ...task, taskBrief: { ...task.taskBrief!, criteria: [{ id: 'c1', description: 'exit', evaluator: { id: 'process-exit', version: 1 } }] } })) } as unknown as RunView;
  expect(runCompletionText(withCriteria, jobs).split('\n')[0]).toContain(locale === 'en' ? 'Accepted on: exit code · content not independently verified' : 'Kabul dayanağı: çıkış kodu · içerik bağımsız doğrulanmadı');
  const rejected = { ...withCriteria, tasks: withCriteria.tasks.map(task => ({ ...task, resultBrief: { ...task.resultBrief!, evaluation: { verdict: 'rejected' as const } } })) } as unknown as RunView;
  expect(runCompletionText(rejected, jobs)).not.toMatch(/Accepted on|Kabul dayanağı/);
});


it.each(['en', 'tr'] as const)('%s /runs leaves service-owned delivery to the queue', async locale => {
  const current = run(runId, true), ticket = { identity: { scopeId: current.scopeId, runId, taskId: 'task', attemptId: 'attempt' },
    operation: 'delivery', state: 'queued', responsibility: 'service', nextAction: 'wait-service' };
  const queued = { ...current, targetQueue: { truncated: false, records: [ticket] } } as RunView;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale) }, ledger: { scopeId: current.scopeId,
    listRunIds: async () => [runId], inspectRun: async () => queued, controlRun: vi.fn() } }, 100, { rows: 32 });
  mounted.push(view); await settle(); view.stdin.write('/runs\r');
  await until(() => view.stdout.frame.includes('TASK-SENTINEL'), 'list');
  expect(view.stdout.frame).not.toContain('/deliver');
  const label = locale === 'en' ? 'Queued' : 'Sırada';
  expect(view.stdout.frame).toContain(label);
  const jobs = workSurfaceLabels(locale).jobs!;
  expect(runCompletionText(queued, jobs)).toContain(label);
  const human = { ...ticket, responsibility: 'human', state: 'awaiting-confirmation', nextAction: 'confirm-batch' };
  const changed = { ...queued, targetQueue: { truncated: false, records: [ticket, human] } } as RunView;
  for (const other of [changed, { ...queued, tasks: [...queued.tasks, { ...queued.tasks[0]!, id: 'other' }] },
    { ...queued, targetQueue: { ...queued.targetQueue!, truncated: true } }]) {
    expect(runCompletionText(other, jobs)).toContain('/deliver');
  }
});
it.each(['en', 'tr'] as const)('%s /runs keeps the missing patch and its one next step at 40 columns', async locale => {
  const work = workSurfaceLabels(locale), current = run(runId, true);
  const patch = { ...current, tasks: current.tasks.map(task => ({ ...task, resultBrief: { ...task.resultBrief!, deliveryOutlook: 'patch-not-prepared' as const } })) };
  const tasks = liveWindowLines('tasks', { workers: [], runs: [liveRunEntry(patch, runId)] },
    { live: work.live!, panel: work.panel, workerLine: work.workerLine, jobs: work.jobs });
  const state = locale === 'en' ? 'No patch · Details · /runs' : 'Yama yok · Ayrıntı · /runs';
  expect(tasks.at(-1)!.spans.map(span => span.text).join('')).toContain(`TASK-SENTINEL [${state}]`);
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work }, ledger: { scopeId: 'scope-a', listRunIds: async () => [runId],
    inspectRun: async () => patch, controlRun: vi.fn() } }, 40, { rows: 32 });
  mounted.push(view); await settle(); view.stdin.write('/runs\r');
  await until(() => view.stdout.frame.includes('TASK-SENTINEL'), 'narrow list');
  const row = view.stdout.frame.replace(/[│\s]/gu, '');
  expect(row).toContain(`TASK-SENTINEL[${state.replaceAll(' ', '')}]·do-run`);
  expect(row).not.toContain('/deliver');
});

it('D2 refreshes an open Runs window on push and removes hold on completion', async () => {
  const control = vi.fn(), h = harness();
  Object.assign(h.ledger, { controlRun: control });
  await until(() => h.reads() > 0, 'opening snapshot');
  h.view.stdin.write('/runs\r');
  await until(() => h.view.stdout.frame.includes(EN.runControl!.keyHold), 'running window');
  // Follow-up item 1: a person's own running Run has no service diagnosis, so no "unavailable" line either.
  expect(h.view.stdout.frame).toContain(`[running] · do-run`); expect(h.view.stdout.frame).not.toContain(unknownProgression);
  h.view.stdin.write('\u001b[B'); await settle();
  const before = h.reads(); h.pulse();
  await until(() => h.reads() > before, 'push refresh with second row selected'); await settle();
  expect(h.view.stdout.frame).toContain(`› TASK-SENTINEL [Delivery pending · Your decision · /deliver] · foreign`);
  h.view.stdin.write('\u001b[A'); await until(() => h.view.stdout.frame.includes(EN.runControl!.keyHold), 'first row selected');
  h.finish();
  await until(() => h.view.stdout.frame.includes(`[Delivery pending · Your decision · /deliver] · do-run`), 'completed open window');
  expect(h.view.stdout.frame).not.toContain(EN.runControl!.keyHold);
  expect(h.view.stdout.frame).not.toContain(unknownProgression);
  expect(h.view.stdout.frame).not.toContain(inspectProgression);
  h.view.stdin.write('h'); await settle(); expect(control).not.toHaveBeenCalled();
  h.view.stdin.write('\r'); await until(() => h.view.stdout.frame.includes('CLAIM-SENTINEL'), 'completed detail opens by id');
  expect(h.view.stdout.frame).toContain('do-run');
  expect(h.view.stdout.frame).not.toContain(unknownProgression);
  expect(h.view.stdout.frame).not.toContain(inspectProgression);
});


it('D2 F2 keeps the selected identity across insertion/reorder and resets a vanished row and a new window', async () => {
  const h = harness(); let ids = [runId, 'foreign'];
  Object.assign(h.ledger, { controlRun: vi.fn(), listRunIds: async () => ids, inspectRun: async id => run(id, id !== runId) });
  await until(() => h.reads() > 0, 'opening'); h.view.stdin.write('/runs\r');
  await until(() => h.view.stdout.frame.includes(EN.runControl!.keyHold), 'window');
  h.view.stdin.write('\u001b[B'); await until(() => h.view.stdout.frame.includes(`› TASK-SENTINEL [Delivery pending · Your decision · /deliver] · foreign`), 'selected B');
  ids = ['new', runId, 'foreign']; h.pulse();
  await until(() => h.view.stdout.frame.includes(`[Delivery pending · Your decision · /deliver] · new`), 'inserted C');
  expect(h.view.stdout.frame).toContain(`› TASK-SENTINEL [Delivery pending · Your decision · /deliver] · foreign`);
  ids = ['foreign', 'new', runId]; h.pulse(); await settle(80);
  expect(h.view.stdout.frame).toContain(`› TASK-SENTINEL [Delivery pending · Your decision · /deliver] · foreign`);
  ids = [runId, 'new']; h.pulse(); await until(() => h.view.stdout.frame.includes(`› TASK-SENTINEL [running] · do-run`), 'vanished reset');
  h.view.stdin.write('\u001b[B'); await settle(); h.view.stdin.write('\u001b'); await settle();
  h.view.stdin.write('/runs\r'); await until(() => h.view.stdout.frame.includes(`› TASK-SENTINEL [running] · do-run`), 'new window reset');
  h.pulse(); await settle(80); expect(h.view.stdout.frame).toContain(`› TASK-SENTINEL [running] · do-run`);
});


it('119-3308: a cancellation-requested Run keeps its row, id and normal detail without progression instructions (EN/TR)', async () => {
  for (const work of [EN, TR]) {
    const current = { ...run(), cancellationRequested: true }, inspectRun = vi.fn(async () => current), control = vi.fn();
    const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work }, ledger: { scopeId: 'scope-a', listRunIds: async () => [runId], inspectRun, controlRun: control } }, 220, { rows: 100 });
    mounted.push(view); await settle(); view.stdin.write('/runs\r');
    await until(() => view.stdout.frame.includes('TASK-SENTINEL') && view.stdout.frame.includes('do-run'), 'cancelling row');
    expect(view.stdout.frame).toContain(`[${work.jobs!.runStates['running']}]`);
    const absent = work === EN ? [unknownProgression, inspectProgression] : ['Güncel servis tanısı okunamadı; otomatik ilerleme durumu bilinmiyor.', 'Güncel neden ve sonraki adım için yeniden inceleyin:'];
    for (const text of absent) expect(view.stdout.frame).not.toContain(text);
    const before = inspectRun.mock.calls.length; view.stdin.write('\r');
    await until(() => view.stdout.frame.includes('CLAIM-SENTINEL'), 'cancelling detail');
    expect(inspectRun.mock.calls.length).toBeGreaterThan(before); expect(inspectRun).toHaveBeenLastCalledWith(runId);
    expect(view.stdout.frame).toContain('do-run');
    for (const text of absent) expect(view.stdout.frame).not.toContain(text);
    expect(control).not.toHaveBeenCalled(); view.instance.unmount();
  }
});
