import { runExitLines, runReadError, workerCheckGuidance, runProgressionLines, runProgressionStand, type ObservedRun } from '#surfaces/core/recovery-text/index.js';
import { renderQueueStatus } from '#surfaces/core/effect-confirmation/index.js';
import type { RunView } from '#engine/index.js';
import { readWorkerToolCard } from '#capabilities/index.js';
import { revisionRequest, renderRunObservation, renderBriefLines, runHoldReasonText } from '#surfaces/core/monitor/index.js';
import { runResultText } from '#surfaces/core/run-result/index.js';
import { readFailureReasonText, shortId, t, type Locale } from '#platform/index.js';
import { heldPoolId, runStatusKey, runTitle as sharedRunTitle } from '#surfaces/core/cli-human/index.js';
import { APPROVAL_SCAN_MAX_PAGES, scanPendingApprovals, loadUnfinishedRunViews, ledgerEntriesForWorkers, fillTemplate, runPoolState, runHoldsUnknownAttempt, runReleasedUnknownAttempt, type WorklineLedgerPorts, type WorkLedgerWorkerEntry } from '#surfaces/core/terminal-ledger/index.js';
import { ArrowPicker, ARROW_PICKER_ROWS } from '#surfaces/core/terminal-picker/index.js';
import { projectWorkTitle, projectHumanPickerText, span, type Span, useHumanTextSecrets } from '#surfaces/core/terminal-render-ink/index.js';
import { Window, type WindowLine } from '#surfaces/core/terminal-window/index.js';
import { pickRunRow, readBehind, useFeedReady, useRowFeed, type RowFeed } from './run-rows.js';
import { liveWindowLines } from './live-windows.js';
import type { LocalExecution, WorklinePanel } from './workline-panel.js';
import { pinWorkerOrdinal, showWorkerNumbering, workerDisplayOrdinal, type WorkSurfaceLabels } from './workline-actions.js';

export interface JobWindowLabels {
  readonly locale: Locale; readonly unnamed: string; readonly countParts: Readonly<Record<'accepted' | 'rejected' | 'failed' | 'cancelled', string>>; readonly deliveryCounts: string; readonly deliveryParts: Readonly<Record<'none' | 'patch' | 'awaiting' | 'unknown', string>>; readonly deliveryNext: string; readonly deliveryCard: string; readonly deliveryPermit?: string; readonly deliveryUnknown: string; readonly detailsUnavailable: string; readonly acceptanceEvidence: string; readonly trackingFull: string;
  readonly hints: string; readonly watchStatus: string; readonly push: string; readonly poll: string;
  readonly cancelPickerTitle: string; readonly system: string; readonly runTitle: string; readonly transcriptTitle: string;
  readonly state: string; readonly tasks: string; readonly attempts: string; readonly delivery: string; readonly unknown: string;
  readonly clearSession: string; readonly clearDetail: string; readonly kept: string;
  /** I-5: the opening line when work is running or unverifiable: `{runs}`, `{workers}`, `{unknown}`. */
  readonly opening: string;
  readonly openingDeliveries: string;
  readonly runStates: Readonly<Record<string, string>>;
  /** Owner 2026-10-17: why a parked Run waits (`parked` state reasons), and the window's `{code}` / `{note}` lines. */
  readonly parkReasons?: Readonly<Record<string, string>>; readonly parkCode?: string; readonly parkNote?: string; readonly releasedUnknown?: string; readonly holdsSlot?: string; readonly cancelHeld?: string; readonly unknownAttempt?: string;
  /** alpha.54 g: a hold laid over another park (`operatorHold`), said next to the park's own reason. */
  readonly heldOver?: string;
}
export type JobWindowPresentation = Readonly<{ kind: 'job-window'; title: string; workTitle?: true; /** Said beside the key hints. */ note?: string | undefined; lines: readonly WindowLine[]; feed?: RowFeed<readonly Span[]>; /** Its lines are still being read. */ loading?: true }>
  | Readonly<{ kind: 'job-picker'; title: string; note?: string | undefined; rows: readonly (readonly Span[])[]; feed?: RowFeed<readonly Span[]>;
    projectDrawnRow?: (index: number) => { readonly spans: readonly Span[]; readonly onDrawn: (visibleText: string) => void } }>;

/** Only projections, not hashes or command text, provide a run's human title. A generated id shows its head; a human task id stays whole (F2-6). */
export function displayId(value: string): string { return shortId(value); }

/** The Run's title as every surface names it (`cli-human`). */
export const runTitle = (run: RunView, labels: JobWindowLabels): string => sharedRunTitle(run, labels.locale);
export function parkReasonText(run: RunView, labels: JobWindowLabels): string | null {
  if (run.state?.kind !== 'parked') return null;
  if (run.state.reason === 'operator-hold' && !run.state.holdSource && !run.cancellationRequested
    && run.tasks?.some(task => task.deferredExit) && runPoolState(run) === 'idle') return t('terminal.jobs.heldFinished', {}, labels.locale);
  if (run.state.reason === 'awaiting-decision' && run.tasks?.some(task => task.resultBrief && revisionRequest(task.acceptance))) return t('agent.review.revision', {}, labels.locale);
  const reason = labels.parkReasons?.[run.state.reason];
  if (!reason) return null;
  const tasks = (run.tasks ?? []).filter(task => task.phase === 'failed').map(task => task.id).join(', ') || '-';
  return fillTemplate(reason, { tasks }) + (run.tasks && runHoldsUnknownAttempt(run) && labels.unknownAttempt ? ` · ${labels.unknownAttempt}` : '');
}
/** S6R-6: a held Run's hold in words (the shared renderer: a system hold's catalog text and case reference, never its raw code). */
export const runHoldText = (run: RunView, labels: JobWindowLabels) => runHoldReasonText(run.state, labels.locale);
export function runStateText(run: ObservedRun, labels: JobWindowLabels, hint: boolean | 'short' = 'short'): string {
  const result = runResultText(run, labels.locale, hint);
  if (result) return result;
  const key = runStatusKey(run);
  if (key === 'outcome-unknown') return labels.runStates[key] ?? labels.unknown;
  // 246a: a slot the person's cancel freed on a machine proof: the outcome stays unknown, said next to the state.
  const released = run.tasks && runReleasedUnknownAttempt(run) ? labels.releasedUnknown : undefined;
  // Law 5: a Run that is not parked but holds a pool slot says so; after a cancel that freed nothing, that its worker is not proven gone.
  const stand = runProgressionStand(run);
  if (stand) return stand === 'stopped' ? t('terminal.jobs.state.stalled', {}, labels.locale) : t('terminal.jobs.state.waiting', {}, labels.locale);
  const pool = runPoolState(run);
  if (key === 'running' && pool === 'waiting')
    return t('monitor.blocker.waitingPoolSlot', {}, labels.locale);
  const holding = run.state?.kind === 'running' && pool === 'occupied' && (run.pool?.occupancy?.inFlight ?? 0) > 0
    ? run.cancellationRequested ? labels.cancelHeld : labels.holdsSlot : undefined;
  return [fillTemplate(labels.runStates[key] ?? labels.unknown, { pool: heldPoolId(run) ?? '' }), released, holding] // BeUser DR3-02: one status mapping
    .filter((part): part is string => Boolean(part)).join(' · ');
}
/**
 * SLASH-WINDOWS I-5 (owner 2026-10-08, Jev 59f75361): the one opening system line when the start snapshot shows running work — runs that
 * are not finished, workers still active and workers whose state is unknown — or null when all counts are zero.
 */
export function openingWorkText(runs: readonly RunView[] | undefined, activeWorkers: number, labels: JobWindowLabels, unknownWorkers = 0): string | null {
  const running = (runs ?? []).filter(run => run.state?.kind !== 'terminal').length;
  return running + activeWorkers + unknownWorkers > 0 ? fillTemplate(labels.opening, { runs: running, workers: activeWorkers, unknown: unknownWorkers }) : null;
}
/**
 * The state word of a Run in the Runs list and picker: the state, and for a parked Run its reason; a hold laid over another park says both
 * (the hold record's typed reason is the park reason `operator-hold`, or the `operatorHold` overlay the original reason stays under).
 */
export function runListStateText(run: ObservedRun, labels: JobWindowLabels): string {
  const state = runStateText(run, labels), reason = parkReasonText(run, labels);
  if (run.state?.kind !== 'parked' || !reason) return state;
  const over = run.state.operatorHold && run.state.reason !== 'operator-hold' ? labels.heldOver : undefined;
  return `${state}: ${reason}${over ? `, ${over}` : ''}`;
}
/** The summary lines of each queue row of a Run, from the ledger's reader (the card's own renderer); a failed read is the card's not-available line; undefined = no reader or no rows. */
export async function queueRowSummaries(run: RunView, read: WorklineLedgerPorts['queueSummaryLines']): Promise<readonly (readonly string[])[] | undefined> {
  const views = run.targetQueue?.records ?? [];
  return read && views.length ? read(views).catch(() => views.map(() => [])) : undefined;
}
export function runDetailLines(run: ObservedRun, work: WorkSurfaceLabels, summaries?: readonly (readonly string[])[]): WindowLine[] {
  const labels = work.jobs!;
  const section = (title: string): WindowLine => ({ spans: [span(title, { bold: true, role: 'accent' })] });
  const field = (label: string, text: string, muted = false): WindowLine => ({ label: [span(label, { bold: true })], spans: [span(text, muted ? { role: 'muted' } : {})] });
  // R9h: rows and section headers name a task by its number; its full text is said once, in its own section (the brief's task line).
  const taskLabel = (index: number) => t('terminal.jobs.taskOrdinal', { n: index + 1 }, labels.locale);
  const guidance = workerCheckGuidance(run, displayId(run.runId), labels.locale);
  const parked = run.state?.kind === 'parked' ? run.state : null, reason = parkReasonText(run, labels), note = runHoldText(run, labels); // S6R-6: words, never a raw code
  return [section(labels.state), { spans: [span(`[${runStateText(run, labels, true)}]`, { role: run.cancellationRequested ? 'warning' : 'accent' }), span(` · ${displayId(run.runId)}`, { role: 'muted' })] },
    ...(parked ? [{ spans: [span(reason ?? parked.reason, { role: 'warning' }), ...(parked.failureCode && labels.parkCode ? [span(` · ${fillTemplate(labels.parkCode, { code: parked.failureCode })}`, { role: 'muted' })] : []),
      ...(note && labels.parkNote ? [span(` · ${fillTemplate(labels.parkNote, { note })}`)] : [])] }] : []),
    ...[guidance && readFailureReasonText(guidance.code, labels.locale), guidance?.resume].flatMap(text => text ? [{ spans: [span(text)] }] : []),
    ...runExitLines(run, labels.locale).map(text => ({ spans: [span(text, { role: 'warning' })] })),
    ...runProgressionLines(run, run.progression, labels.locale).map(text => ({ spans: [span(text)] })),
    section(labels.tasks), ...run.tasks.map((task, index) => ({ label: [span(taskLabel(index), { bold: true })], spans: [span(`[${fillTemplate(work.workerLine.card?.runPhases[task.phase] ?? task.phase, { count: 1 })}]`, { role: 'accent' }), span(` · ${displayId(task.id)}`, { role: 'muted' })] })),
    section(labels.attempts), ...run.tasks.map((task, index) => field(taskLabel(index), task.resultBrief?.attemptId ? displayId(task.resultBrief.attemptId) : labels.unknown, true)),
    ...renderRunObservation(run, run.observation, labels.locale).map(text => ({ spans: [span(text)] })),
    section(labels.delivery), ...run.tasks.map((task, index) => ({ label: [span(taskLabel(index), { bold: true })], spans: task.resultBrief?.runDelivery
      ? [span(labels.runStates[task.resultBrief.runDelivery.state] ?? task.resultBrief.runDelivery.state), ...(task.resultBrief.runDelivery.commit ? [span(` · ${displayId(task.resultBrief.runDelivery.commit)}`, { role: 'muted' })] : [])] : [span(labels.unknown, { role: 'muted' })] })),
    ...(run.targetQueue?.records ?? []).flatMap((view, index) => [...renderQueueStatus(view, labels.locale).split('\n'),
      ...summaries?.[index] ?? []].map(text => ({ spans: [span(text)] }))),
    ...(run.targetQueue?.truncated ? [{ spans: [span(t('queue.truncated', {}, labels.locale), { role: 'warning' })] }] : []),
    ...run.tasks.flatMap((task, index) => [section(taskLabel(index)), ...(task.resultBrief
      ? renderBriefLines(task.taskBrief, task.resultBrief, labels.locale, { scope: run.scopeId, run: run.runId, task: task.id }, task.acceptance).map(text => ({ spans: [span(text)] }))
      : [{ spans: [span(labels.detailsUnavailable, { role: 'warning' })] }])])];
}

export function useJobProjection() {
  const known = useHumanTextSecrets(), project = (text: string, workTitle = false) => workTitle ? projectWorkTitle(text, known) : projectHumanPickerText(text, known);
  const projectSpans = (spans: readonly Span[]) => spans.flatMap(item => project(item.text, 'workTitle' in item && item.workTitle === true).spans.map(part => ({ ...item, ...part })));
  return { project, projectSpans };
}

/** Window and picker share the existing stack and project transported text below the Workline secret provider. */
export function JobWindow({ value, work, onAnswer }: { readonly value: JobWindowPresentation; readonly work: WorkSurfaceLabels; readonly onAnswer: (choice: string | null) => void }) {
  const { project, projectSpans } = useJobProjection();
  const title = project(value.title, value.kind === 'job-window' && value.workTitle).spans, fed = useRowFeed(value.feed), ready = useFeedReady(value.feed);
  const loading = !ready || (value.kind === 'job-window' && value.loading === true), loadingHints = t('terminal.render.cancelHint', {}, work.jobs?.locale);
  const noted = (hints: string) => value.note ? `${hints} · ${value.note}` : hints;
  if (value.kind === 'job-picker') {
    const rows = (fed ?? value.rows).map(projectSpans), projectDrawnRow = value.projectDrawnRow;
    return <Window title={title} loading={loading} hints={loading ? loadingHints : noted(work.window.pick)} position={work.window.position} footerRows={ARROW_PICKER_ROWS + 2}
      footer={(active, width) => <ArrowPicker rows={rows.map(row => row.map(item => item.text).join(''))} styledRows={rows} active={active}
        {...(projectDrawnRow ? { maxColumns: width + 1 } : {})}
        projectDrawnRow={projectDrawnRow && (index => {
          const row = projectDrawnRow(index);
          return { ...row, spans: projectSpans(row.spans) };
        })} onSelect={index => onAnswer(String(index))} onCancel={() => onAnswer(null)} />} />;
  }
  return <Window title={title} body={(fed?.map((spans): WindowLine => ({ spans })) ?? value.lines).map(line => ({ ...line, spans: projectSpans(line.spans), ...(line.label ? { label: projectSpans(line.label) } : {}) }))}
    loading={loading} hints={loading ? loadingHints : noted(work.jobs?.hints ?? work.window.pick)} position={work.window.position} onClose={() => onAnswer(null)} />;
}

/** What a list of `count` Runs says when the id query stopped at its bound: older Runs exist only by their id. */
export const olderRunsNote = (ledger: WorklineLedgerPorts, count: number, locale: Locale): string | undefined =>
  ledger.runListLimit !== undefined && count >= ledger.runListLimit ? t('terminal.jobs.olderRuns', { count }, locale) : undefined;
export const runTitleSpan = (run: RunView, labels: JobWindowLabels) => ({ text: runTitle(run, labels), bold: true, workTitle: true });
/** One row of the Runs list and picker. */
const runRow = (run: ObservedRun, labels: JobWindowLabels): readonly Span[] => [runTitleSpan(run, labels), span(` [${runListStateText(run, labels)}]`, { role: 'accent' }), ...runProgressionLines(run, run.progression, labels.locale).slice(0, 1).map(text => span(` · ${text}`)), span(` · ${displayId(run.runId)}`, { role: 'muted' })];
/** A Run row while its Run is read, and one whose Run is gone. */
export const readingRow = (runId: string, text: string): readonly Span[] => [span(text, { role: 'muted' }), span(` · ${displayId(runId)}`, { role: 'muted' })];
const openRunRows = (panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels, ids: readonly string[],
  window: (feed: RowFeed<readonly Span[]>) => JobWindowPresentation, choices: readonly string[]) => pickRunRow(panel, execution, ledger, ids, {
  pending: runId => readingRow(runId, t('tui.panel.loading', {}, work.jobs!.locale)), row: (runId, run, damaged) => run ? runRow(run, work.jobs!) : readingRow(runId, damaged ? t('run.record.damaged', {}, work.jobs!.locale) : work.unavailable),
}, window, choices);
export async function pickRun(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels, cancellable = false): Promise<RunView | null> {
  const runs = cancellable ? (await loadUnfinishedRunViews(ledger)).filter(run => run.state?.kind !== 'terminal' && !run.cancellationRequested) : [];
  const listed = [...await ledger.listRunIds?.() ?? []], ids = cancellable ? runs.map(run => run.runId) : listed, note = olderRunsNote(ledger, listed.length, work.jobs!.locale);
  if (execution.signal.aborted) return null;
  if (!ids.length) {
    await panel.pick(execution, { kind: 'job-window', title: work.jobs!.runTitle, note, lines: [{ spans: [span(work.live!.empty, { role: 'muted' })] }] }, ['close']); return null;
  }
  const handles = ids.map((_, index) => String(index));
  const choice = cancellable ? await panel.pick(execution, { kind: 'job-picker', title: work.jobs!.cancelPickerTitle, note, rows: runs.map(run => runRow(run, work.jobs!)) }, handles)
    : await openRunRows(panel, execution, ledger, work, ids, feed => ({ kind: 'job-picker', title: work.live!.runsTitle, note, rows: feed.read(), feed }), handles);
  if (choice === null || execution.signal.aborted) return null;
  // Refresh revision and cancellation eligibility after the choice; the service remains the authority at mutation time.
  const chosen = ids[Number(choice)]!, selected = await (ledger.inspectRunObservation ?? ledger.inspectRun)(chosen).catch((error: unknown) => { throw runReadError(error, chosen); });
  return selected ?? null; // a Run that ended meanwhile is still returned: `/cancel` says so instead of closing in silence
}

type JobWindowCommand = 'workers' | 'runs' | 'run' | 'transcript';
type JobWindowOpen = (command: JobWindowCommand, panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels, onSeen?: (runId?: string) => void) => Promise<void>;
const readWorkers = (panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels, title: string, idPrefix: string) =>
  readBehind(panel, execution, { kind: 'job-window', title, lines: [{ spans: [span(t('tui.panel.loading', {}, work.jobs!.locale), { role: 'muted' })] }], loading: true }, ledgerEntriesForWorkers(ledger, idPrefix));
const listWindow: JobWindowOpen = async (command, panel, execution, ledger, work, onSeen) => {
  const title = command === 'workers' ? work.panel.title : work.live!.runsTitle;
  const observed = command === 'workers' ? await readWorkers(panel, execution, ledger, work, title, 'list') : { value: [] };
  if (!observed) return;
  const workers = observed.value.filter((row): row is WorkLedgerWorkerEntry => row.kind === 'worker');
  const runs = command === 'runs' ? [...await ledger.listRunIds?.() ?? []] : [];
  const lines = command === 'workers' ? liveWindowLines('workers', { workers, runs: [] }, { live: work.live!, panel: work.panel, workerLine: work.workerLine }, Number.POSITIVE_INFINITY)
    : [{ spans: [span(work.live!.empty, { role: 'muted' })] }];
  if (command === 'workers' && !execution.signal.aborted) showWorkerNumbering(ledger, workers);
  if (runs.length && !execution.signal.aborted) await openRunRows(panel, execution, ledger, work, runs, feed => ({ kind: 'job-window', title, note: olderRunsNote(ledger, runs.length, work.jobs!.locale), lines: [], feed }), ['close']);
  else await panel.pick(execution, { kind: 'job-window', title, lines }, ['close']);
  if (command === 'runs') onSeen?.();
};
const runWindow: JobWindowOpen = async (_command, panel, execution, ledger, work, onSeen) => {
  const labels = work.jobs!, run = await pickRun(panel, execution, ledger, work);
  if (run && !execution.signal.aborted) { await panel.pick(execution, { kind: 'job-window', workTitle: true, title: runTitle(run, labels), lines: [...runDetailLines(run, work, await queueRowSummaries(run, ledger.queueSummaryLines)), ...await workerApprovalWaitLines(ledger, run.runId, work)] }, ['close']); onSeen?.(run.runId); }
};
const transcriptWindow: JobWindowOpen = async (_command, panel, execution, ledger, work) => {
  const labels = work.jobs!, observed = await readWorkers(panel, execution, ledger, work, labels.transcriptTitle, 'transcript');
  if (!observed) return;
  const workers = observed.value.filter((row): row is WorkLedgerWorkerEntry => row.kind === 'worker' && Boolean(row.attempt));
  if (!workers.length || execution.signal.aborted) {
    await panel.pick(execution, { kind: 'job-window', title: labels.transcriptTitle, lines: [{ spans: [span(work.live!.empty, { role: 'muted' })] }] }, ['close']);
    return;
  }
  const ordinals = workers.map(worker => workerDisplayOrdinal(ledger, worker.attempt!, worker.ordinal));
  const ordinalPrefix = work.workerLine.ordinal.split('{n}', 1)[0]!;
  const rowSpans = (worker: WorkLedgerWorkerEntry, ordinal: number | undefined) => [
    span(fillTemplate(work.workerLine.ordinal, { n: ordinal ?? worker.attempt!.attemptId }), { bold: true }),
    span(` · ${worker.live?.model ?? worker.provider}`), span(` · ${displayId(worker.attempt!.attemptId)}`, { role: 'muted' })];
  // A read may show a number after this picker opens and before this row is drawn.
  const safeOrdinal = (index: number) => {
    const planned = ordinals[index];
    return workerDisplayOrdinal(ledger, workers[index]!.attempt!, planned) === planned ? planned : undefined;
  };
  const choice = await panel.pick(execution, { kind: 'job-picker', title: labels.transcriptTitle,
    rows: workers.map((worker, index) => rowSpans(worker, ordinals[index])),
    projectDrawnRow: index => {
      const worker = workers[index]!, ordinal = safeOrdinal(index);
      return { spans: rowSpans(worker, ordinal), onDrawn: visibleText => {
        ordinals[index] = ordinal;
        if (ordinal !== undefined && visibleText.startsWith(`${ordinalPrefix}${ordinal}`)) pinWorkerOrdinal(ledger, worker.attempt!, ordinal);
      } };
    },
  }, workers.map((_, index) => String(index)));
  if (choice === null || execution.signal.aborted) return;
  const index = Number(choice), worker = workers[index]!, text = await ledger.inspectTranscript!(worker.attempt!);
  const ordinal = safeOrdinal(index);
  const ref = ordinal ?? worker.attempt!.attemptId;
  const values = { n: ref, attempt: displayId(worker.attempt!.attemptId), task: displayId(worker.taskId) };
  const headingPrefix = fillTemplate(work.transcriptHeader.split('{n}', 1)[0]!, values).replace(/\s/gu, '');
  const heading: WindowLine = {
    spans: [span(fillTemplate(work.transcriptHeader, values), { role: 'muted' })],
    onDrawn: ordinal === undefined ? undefined : rows => {
      if (execution.signal.aborted || safeOrdinal(index) !== ordinal) return;
      const digits = String(ordinal), start = headingPrefix.length;
      let next = start;
      for (const row of rows) {
        const before = row.precedingText.replace(/\s/gu, ''), visible = row.text.replace(/\s/gu, '');
        if (!(before + visible).startsWith(headingPrefix)) continue;
        const offset = before.length;
        const end = Math.min(offset + visible.length, start + digits.length);
        if (offset > next || end <= next || visible.slice(next - offset, end - offset) !== digits.slice(next - start, end - start)) continue;
        next = end;
      }
      if (next === start + digits.length) pinWorkerOrdinal(ledger, worker.attempt!, ordinal);
    },
  };
  await panel.pick(execution, { kind: 'job-window', title: labels.transcriptTitle, lines: [heading,
    ...text.split(/\r?\n/u).map(line => ({ spans: [span(line)], exact: true }))] }, ['close']);
};
/** `onSeen`: the person opened a Run window (its id) or the Run list (no id); the session's active-work strip drops finished Runs then. */
export const runJobWindow = (command: JobWindowCommand, panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels,
  onSeen?: (runId?: string) => void): Promise<void> => ({ workers: listWindow, runs: listWindow, run: runWindow, transcript: transcriptWindow })[command](command, panel, execution, ledger, work, onSeen);

/** Read the same bounded pending-card projection; the run window never manufactures a worker phase or extends its TTL. */
export async function workerApprovalWaitLines(ledger: WorklineLedgerPorts, runId: string, work: WorkSurfaceLabels): Promise<WindowLine[]> {
  if (!ledger.listApprovalPage) return [];
  const { pending, truncated } = await scanPendingApprovals(ledger.listApprovalPage, Date.now());
  const lines = pending.flatMap(card => {
    const worker = card.worker ?? readWorkerToolCard(card.summary);
    return worker?.identity.runId !== runId ? [] : [{ spans: [span(t('terminal.approval.background.wait', {
      run: runId, task: worker.identity.taskId, attempt: worker.identity.attemptId, tool: worker.tool, target: worker.resource,
      reason: card.risk ?? card.requiredAssurance ?? '', seconds: Math.max(0, Math.ceil((card.expiresAt - Date.now()) / 1000)),
    }, work.jobs?.locale), { role: 'warning' })] }];
  });
  if (truncated) lines.push({ spans: [span(fillTemplate(work.approvalsTruncated, { pages: APPROVAL_SCAN_MAX_PAGES }), { role: 'warning' })] });
  return lines;
}
