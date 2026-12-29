import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'ink';
import { createRun, reserveRunTasks, parkTaskAwaitingDecision } from '#domain/index.js';
import { MonitorApplication, type MonitorWorker, type MonitorLedgerAttempt } from '#engine/index.js';
import { cells } from '#surfaces/core/terminal-render/index.js';
import { resolveWorklinePalette } from '#surfaces/core/terminal-kit/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { t } from '#platform/index.js';
import { loadMonitorSurface } from '#surfaces/core/monitor/index.js';
import { fullSnapshot, emptySnapshot, OBSERVED_AT } from '../../fixtures/monitor/snapshots.js';
const surface = await loadMonitorSurface();
for (const locale of ['en', 'tr'] as const) describe(`global monitor states ${locale}`, () => {
  it('human rows and shared text/fullscreen details show hold owner and every unknown, while snapshot JSON is preserved', () => {
    const run = { ...fullSnapshot.installs[0]!.runs[0]!, runId: 'held-source', state: 'blocked' as const,
      blocker: { code: 'unknown' as const, taskId: null, sinceMs: null, detail: 'worker-unobserved' } };
    const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs: [run] }] }, before = JSON.stringify(snapshot);
    const view = surface.buildMonitorView(snapshot, locale, true), block = view.tabs.runs[0]!;
    if (block.kind !== 'table') throw new Error('expected table');
    expect(block.rows[0]!.cells[1]!.text).toBe(t('monitor.global.heldBy', { state: t('monitor.global.held', {}, locale), waitingOn: t('monitor.global.system', {}, locale) }, locale));
    const details = block.rows[0]!.detail().flat().map(span => span.text).join(' ');
    expect(details).toContain(t('monitor.global.inspectRun', {}, locale)); expect(details.match(new RegExp(t('monitor.time.unknown', {}, locale), 'g'))!.length).toBeGreaterThanOrEqual(2);
    expect(details).not.toContain(t('monitor.time.noExpiry', {}, locale));
    const text = surface.renderMonitorText(snapshot, { locale, width: 400, ascii: true });
    expect(text).toContain(t('monitor.global.system', {}, locale)); expect(text).toContain('worker-unobserved'); expect(text).not.toContain('\u001b[');
    expect(JSON.stringify(snapshot)).toBe(before); expect(snapshot.schemaVersion).toBe(1); expect(snapshot.observedAt).toBe(OBSERVED_AT);
  });
  it('queued and checking are distinct, failed is stopped, summary counts match projection', () => {
    const seed = fullSnapshot.installs[0]!.runs[0]!;
    const runs = [{ ...seed, runId: 'queued', state: 'waiting' as const, blocker: { code: 'waiting-pool-slot' as const, taskId: null, sinceMs: 0, detail: null } },
      { ...seed, runId: 'checking', state: 'waiting' as const, blocker: { code: 'worker-exited-unevaluated' as const, taskId: null, sinceMs: 0, detail: null } },
      { ...seed, runId: 'failed', state: 'failed' as const, blocker: null }];
    const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs }] };
    const view = surface.buildMonitorView(snapshot, locale, true), block = view.tabs.runs[0]!;
    if (block.kind !== 'table') throw new Error('expected table');
    expect(block.rows.map(row => row.cells[1]!.text)).toEqual([t('monitor.global.queued', {}, locale), t('monitor.global.checking', {}, locale), t('monitor.global.stopped', {}, locale)]);
    const text = surface.renderMonitorText(snapshot, { locale, width: 400, ascii: true });
    expect(text).toContain(t('monitor.global.counts', { queued: 1, running: 0, checking: 1, held: 0, done: 0, stopped: 1 }, locale));
  });
  it('PRE-34: the stopped counter and the stopped-Runs section count the same Runs, and each row states its cause', () => {
    const seed = fullSnapshot.installs[0]!.runs[0]!, task = seed.tasks[0]!;
    const failed = (runId: string, over: Partial<typeof task>) => ({ ...seed, runId, state: 'failed' as const, blocker: null, tasks: [{ ...task, phase: 'failed', ...over }] });
    const runs = [failed('f-line', { lastAttempt: { ...task.lastAttempt!, exitCode: 134, firstFailure: 'Aborted (core dumped)' } }),
      failed('f-stalled', { evaluation: { verdict: 'rejected', observedAtMs: null, reason: 'worker-stalled' } }),
      failed('f-exit', { lastAttempt: { ...task.lastAttempt!, exitCode: 2 } }),
      { ...seed, runId: 'c-cancelled', state: 'cancelled' as const, blocker: null, tasks: [{ ...task, phase: 'cancelled', lastAttempt: null }] },
      { ...seed, runId: 'd-rolled-back', state: 'accepted' as const, blocker: null, tasks: [{ ...task, phase: 'accepted' }], delivery: { state: 'rolled-back' as const, commit: null } }];
    const text = surface.renderMonitorText({ ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs }] }, { locale, width: 400, ascii: true });
    expect(text).toContain(t('monitor.global.counts', { queued: 0, running: 0, checking: 0, held: 0, done: 0, stopped: 5 }, locale));
    expect(text).toContain(t('monitor.summary.failed', { count: 5 }, locale));
    // An accepted Run whose delivery was rolled back is stopped, marked as needing attention, never with the accepted mark.
    expect(text).toContain(`! ${t('monitor.cause.rolledBack', {}, locale)}`);
    expect(text).toContain('build: Aborted (core dumped)'); expect(text).toContain(`build: ${t('task.acceptance.workerStalled', {}, locale)}`);
    expect(text).toContain(`build: ${t('monitor.cause.exit', { code: 2 }, locale)}`); expect(text).toContain(`build: ${t('monitor.cause.cancelled', {}, locale)}`);
    expect(text).not.toContain(t('monitor.detail.firstFailureMissingShort', {}, locale));
  });
  it('PRE-34: a worker of a replaced attempt is not "checking" once its task accepted the next attempt', () => {
    const seed = fullSnapshot.installs[0]!.runs[0]!, task = seed.tasks[0]!;
    const run = { ...seed, deliveryOutlook: 'none' as const, runId: 'retried', state: 'accepted' as const, blocker: null,
      tasks: [{ ...task, phase: 'accepted', evaluation: { verdict: 'accepted' as const, observedAtMs: null }, lastAttempt: { ...task.lastAttempt!, attemptId: 'gen-2', generation: 2 } }] };
    const old: MonitorWorker = { taskId: task.taskId, identity: { scopeId: seed.scopeId, runId: 'retried', taskId: task.taskId, attemptId: 'gen-1', layoutRevision: 'l', generation: 1 },
      authority: 'next-ledger', provider: 'codex', workspace: null, process: 'exited', handle: null, terminal: { handle: 'h', exitCode: 0, interrupted: false },
      outputRecorded: true, patchRecorded: false, diagnostics: [], files: null };
    const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs: [run], workers: [old] }] };
    const block = surface.buildMonitorView(snapshot, locale, true).tabs.workers[0]!;
    if (block.kind !== 'table') throw new Error('expected table');
    expect(block.rows[0]!.cells[1]!.text).toBe(t('monitor.global.stopped', {}, locale));
    const text = surface.renderMonitorText(snapshot, { locale, width: 400, ascii: true });
    expect(text).toContain(t('monitor.global.counts', { queued: 0, running: 0, checking: 0, held: 0, done: 1, stopped: 0 }, locale));
  });
});

const identity = (taskId: string) => ({ runId: 'parallel', scopeId: 'scope-parallel', layoutRevision: 'layout-1', taskId, attemptId: `attempt-${taskId}`, generation: 1 });
const observedWorker = (taskId: string): MonitorWorker => ({ taskId, identity: identity(taskId), authority: 'next-ledger', provider: 'claude', workspace: null,
  process: 'running', handle: null, terminal: null, outputRecorded: false, patchRecorded: false, diagnostics: [], files: {
    provider: 'claude', heartbeat: { state: 'available', ageMs: 0, freshness: 'fresh', phase: 'running' },
    log: { state: 'available', byteLength: 0, truncated: false, sampledLines: 0, diagnostics: [], events: [] },
    result: { state: 'missing', exitCode: null, reportedAssessment: null }, pid: null, activity: null, usage: null, eventsTruncated: false } });
async function parallelProducer(workers: readonly MonitorWorker[], unrelatedDecision = false, now = 300) {
  const graph = { schemaVersion: 2 as const, revision: 1, tasks: ['first', 'second'].map(id => ({ id, kind: 'coding', dependencies: [], acceptanceCriteria: ['ok'] })),
    criterionDefinitions: [{ id: 'ok', version: 1, description: 'ok', evaluator: { id: 'process-exit', version: 1 }, parameters: {} }] };
  const execution = fixtureExecution(graph);
  const created = createRun({ runId: 'parallel', scopeId: 'scope-parallel', layoutRevision: 'layout-1' }, graph, 0, {
    ...execution, tasks: execution.tasks.map(task => ({ ...task, stall: { warnAfterMs: 10_000, stopAfterMs: 30_000, maxRetries: 1 } })),
  });
  const reserved = reserveRunTasks(created, created.revision, [identity('first'), identity('second')], 100);
  const snapshot = unrelatedDecision ? parkTaskAwaitingDecision({ ...reserved, bindings: reserved.bindings.map(binding => binding.identity.taskId === 'first' ? { ...binding, observedKind: 'exited' as const, observedRevision: 1 } : binding), progress: reserved.progress.map(task => task.taskId === 'first' ? { ...task, phase: 'evaluating' as const } : task) }, reserved.revision, 'first', 'evaluation-unknown', 200, 1000) : reserved;
  const attempts: MonitorLedgerAttempt[] = ['first', 'second'].map(taskId => ({ attemptId: identity(taskId).attemptId, generation: 1, observedKind: null, observedRevision: null,
    evaluationObserved: false, reservedAtMs: 100, sealedAtMs: null, dispatch: { launch: 'granted', grantedAtMs: 100, terminal: null, outputRecorded: false } }));
  const app = new MonitorApplication({ now: () => now, describeService: async () => { throw Object.assign(new Error(), { code: 'LOCAL_RUNTIME_UNAVAILABLE' }); },
    indexLedger: async () => ({ ledgerVersion: 44, scopeIds: ['scope-parallel'], poolIds: [] }), observePool: async () => true,
    readLedger: async () => ({ ledgerVersion: 44, diagnostics: [], scopeIds: ['scope-parallel'], approvals: [], pools: [], runs: [{ snapshot, admitted: true, poolId: null, createdAtMs: 0, attempts }] }),
    observeScope: async () => ({ access: 'admitted', workers, workerStatus: 'available', truncated: false }) });
  return app.inspect([{ id: 'current', path: '/fixture' }]);
}
function taskCell(snapshot: typeof fullSnapshot, locale: 'en' | 'tr', taskId: string) {
  const block = surface.buildMonitorView(snapshot, locale, true).tabs.runs[0]!;
  if (block.kind !== 'table') throw new Error('Run table expected');
  return block.rows[0]!.detail().find(line => line.some(part => part.text.startsWith(`  ${taskId} (`)))![0]!.text;
}
for (const locale of ['en', 'tr'] as const) describe(`S2 review corrections ${locale}`, () => {
  it.each([false, true])('domain reservation -> real monitor producer -> both parallel consumers agree (unrelated decision %s)', async decision => {
    const snapshot = await parallelProducer([observedWorker('first'), observedWorker('second')], decision), before = JSON.stringify(snapshot);
    expect(snapshot.installs[0]!.runs[0]!.blocker?.taskId).toBe('first');
    for (const taskId of decision ? ['second'] : ['first', 'second']) {
      expect(taskCell(snapshot, locale, taskId)).toBe(t('monitor.global.running', {}, locale));
      const block = surface.buildMonitorView(snapshot, locale, true).tabs.workers[0]!;
      if (block.kind !== 'table') throw new Error('worker table expected');
      expect(block.rows.find(row => (JSON.parse(row.key) as unknown[]).includes(`attempt-${taskId}`))!.cells[1]!.text).toBe(taskCell(snapshot, locale, taskId));
    }
    expect(JSON.stringify(snapshot)).toBe(before);
  });
  it('secondary task never borrows missing/stale/denied or foreign installation/scope/run/task/attempt/generation worker custody', async () => {
    const fresh = observedWorker('second');
    const variants = [undefined, { ...fresh, process: 'missing' as const }, { ...fresh, process: 'denied' as const, files: null },
      { ...fresh, files: { ...fresh.files!, heartbeat: { ...fresh.files!.heartbeat, freshness: 'stale' as const } } },
      ...[{ scopeId: 'other' }, { runId: 'other' }, { taskId: 'other' }, { attemptId: 'other' }, { generation: 2 }].map(delta => ({ ...fresh, identity: { ...fresh.identity!, ...delta } })),
      { ...fresh, taskId: 'other' }];
    for (const value of variants) {
      const snapshot = await parallelProducer([observedWorker('first'), ...(value ? [value] : [])], true);
      expect(taskCell(snapshot, locale, 'second')).toContain(t('monitor.global.held', {}, locale));
    }
    const snapshot = await parallelProducer([observedWorker('first')], true);
    const foreign = { ...snapshot.installs[0]!, id: 'foreign', runs: [], workers: [fresh] };
    expect(taskCell({ ...snapshot, installs: [...snapshot.installs, foreign] }, locale, 'second')).toContain(t('monitor.global.held', {}, locale));
  });
  it.each([80, 40])('closed worker rows retain complete you/operator/system labels at %s cells and grouped state', async width => {
    const produced = await parallelProducer([observedWorker('second')], true), seed = produced.installs[0]!.runs[0]!;
    const codes = ['awaiting-approval', 'pool-held', 'unknown'] as const;
    const runs = codes.map((code, i) => ({ ...seed, runId: `hold-${i}`, tasks: seed.tasks.filter(task => task.taskId === 'second'), blocker: { code, taskId: 'second', sinceMs: null, detail: null } }));
    const workers = runs.map(run => ({ ...observedWorker('second'), identity: { ...identity('second'), runId: run.runId } }));
    const snapshot = { ...produced, installs: [{ ...produced.installs[0]!, runs, workers }] };
    const blocks = surface.buildMonitorView(snapshot, locale, true).tabs.workers;
    const flat = surface.flattenBlocks(blocks, width, '...'), text = flat.map(entry => surface.lineText(entry.line)).join('\n');
    expect(flat.filter(entry => entry.item !== undefined)).toHaveLength(3);
    for (const who of ['you', 'operator', 'system']) {
      const label = t('monitor.global.heldBy', { state: t('monitor.global.held', {}, locale), waitingOn: t(`monitor.global.${who}`, {}, locale) }, locale);
      expect(text).toContain(label);
      const table = blocks[0]!; if (table.kind !== 'table') throw new Error('worker table expected');
      expect(table.rows.map(row => row.facets?.stateLabel)).toContain(label);
    }
    expect(Math.max(...text.split('\n').map(cells))).toBeLessThanOrEqual(width);
    const frame = renderToString(createElement(surface.MonitorApp, { load: async () => snapshot, initial: snapshot, intervalMs: 60_000, locale, ascii: true, palette: resolveWorklinePalette('none'), errorText: () => 'error', size: { columns: width, rows: 40 } }), { columns: width });
    for (const who of ['you', 'operator', 'system']) expect(frame).toContain(t('monitor.global.heldBy', { state: t('monitor.global.held', {}, locale), waitingOn: t(`monitor.global.${who}`, {}, locale) }, locale));
    expect(frame).not.toContain('\u001b['); expect(Math.max(...frame.split('\n').map(cells))).toBeLessThanOrEqual(width);
    const fresh = observedWorker('first'), heartbeat = { ...fresh.files!.heartbeat, ageMs: 12_000 };
    for (const [ageMs, freshness, warns, age, process] of [[12_000, 'fresh', true, '12', 'running'], [500, 'fresh', true, '<1', 'unknown'],
      [null, 'future', false, null, 'unknown'], [12_000, 'stale', false, '12', 'unknown']] as const) {
      const worker = { ...fresh, process, files: { ...fresh.files!, heartbeat: { ...heartbeat, ageMs, freshness } } };
      const observed = await parallelProducer([worker], false, 10_000_000);
      const install = observed.installs[0]!;
      const legacyWorker = { ...install.workers[0]! };
      delete legacyWorker.human;
      const quiet = { ...observed, installs: [{ ...install, workers: [legacyWorker] }] };
      const { workers: [block], runs: [runBlock] } = surface.buildMonitorView(quiet, locale, true).tabs;
      if (block?.kind !== 'table' || runBlock?.kind !== 'table') throw new Error('worker and Run tables expected');
      const row = block.rows[0]!, context = row.context?.map(surface.lineText).join('\n') ?? '';
      expect(context.includes(locale === 'en' ? 'No recent worker activity' : t('desktop.blocker.worker-silent', {}, locale))).toBe(warns);
      const workerDetail = row.detail().map(surface.lineText);
      const ageText = age === null ? t('monitor.time.unknown', {}, locale) : `${age} ${locale === 'en' ? 's' : 'sn'}`;
      const workerAgeText = freshness === 'stale' ? `! ${t('monitor.heartbeat.stale', { age: ageText }, locale)}` : ageText;
      const liveLine = `    ${t('monitor.detail.live', { phase: '—', heartbeat: ageText }, locale)}`;
      expect(workerDetail.includes(t('desktop.attempt.quiet', {}, locale))).toBe(warns);
      expect(row.cells[2]!.text).toBe(workerAgeText);
      expect(workerDetail).toContain(t('monitor.detail.heartbeat', { heartbeat: workerAgeText, process: process === 'running'
        ? t('monitor.process.running', {}, locale) : t('monitor.process.unknown', {}, locale), pid: '—', handle: '—' }, locale));
      expect(workerDetail).toContain(liveLine);
      expect(runBlock.rows[0]!.detail().map(surface.lineText)).toContain(liveLine);
      if (process === 'running') {
        expect(quiet.installs[0]!.runs[0]!.blocker?.code).toBe('worker-silent');
        expect(row.cells[1]!.text).toBe(t('monitor.global.running', {}, locale));
      }
    }
  });
});
