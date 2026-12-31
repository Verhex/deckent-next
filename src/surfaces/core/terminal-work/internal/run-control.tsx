import { isDeepStrictEqual } from 'node:util';
import { useState } from 'react';
import type { RunView } from '#engine/index.js';
import { ErrorRegistry, shortId, t, type Locale } from '#platform/index.js';
import { approvalTemplateLine, projectApprovalDecisionText, type ApprovalDecisionLabels, DecisionCard } from '#surfaces/core/approval-presentation-ink/index.js';
import { fillTemplate, openTaskQuestion, runControlActions, runNeedsClose, type RunControlAction, type TaskPatchEvidence, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { projectHumanPickerText, span, type Span, useHumanTextSecrets } from '#surfaces/core/terminal-render-ink/index.js';
import { Window, type WindowLine } from '#surfaces/core/terminal-window/index.js';
import { runExitLines, isDamagedRun, runReadError, type ObservedRun, restartWaitText, runProgressionLines } from '#surfaces/core/recovery-text/index.js';
import { runHoldText, runStateText, runTitle, runDetailLines, queueRowSummaries, readingRow, olderRunsNote } from './job-windows.js';
import { pickRunRow, useFeedReady, useRowFeed, type RowFeed } from './run-rows.js';
import RUN_CONTROL from './run-control.json' with { type: 'json' };
import type { LocalExecution, WorklinePanel } from './workline-panel.js';
import type { WorkSurfaceLabels } from './workline-actions.js';

/**
 * Y1 (owner 2026-10-14): the Runs window's control keys. `h` holds, `r` resumes and `c` closes a parked Run, each only after its own y/N card;
 * the decision goes through the ledger port to `deckent run hold|resume|close`'s application, which authorizes and checks the Run's state.
 */
export interface RunControlLabels {
  /** `↑↓ choose · Esc close` and the key words added for the selected Run (only the keys its state offers). */
  readonly hints: string; readonly keyHold: string; readonly keyResume: string; readonly keyClose: string; readonly noKeys: string;
  /** Card titles (`{run}` short id), the action's consequence, the Run's state line and the full identity. */
  readonly holdTitle: string; readonly resumeTitle: string; readonly closeTitle: string;
  readonly holdDetail: string; readonly resumeDetail: string; readonly closeDetail: string;
  readonly state: string; readonly identity: string; /** S6R-6: `{reason}`, why a held Run is held (absent: no reason line). */ readonly heldReason?: string;
  readonly prompt: string; readonly holdPrompt: string; readonly pending: string;
  /** `{run}`: the card was answered no (or closed); nothing was sent. `{run}`: the Run is no longer there. */
  readonly kept: string; readonly gone: string;
  readonly reason: Readonly<{ label: string; hint: string; empty: string }>;
  /** The key word added for a Run whose task waits with a question (only where `answerTask` and `RunAnswerLabels` are both present). */
  readonly keyAnswer?: string;
  /** Owner 266: the key word added for a Run whose task waits for a person's accept of an unconfirmed worker check (with `acceptTask` and `RunAcceptLabels`). */
  readonly keyAccept?: string;
}
/** Owner 266: the accept card's words. The retained patch comes first (`{attempt}` `{count}` `{added}` `{removed}`, then one line per file), then why the
 * task waits and who alone can accept; `{run}`: the Run no longer waits for that accept (nothing sent); `noPatch` (`{attempt}`): the row's note when
 * that attempt has no retained patch to show, so `k` is not offered. */
export interface RunAcceptLabels { readonly title: string; readonly patch: string; readonly file: string; readonly more: string; readonly check: string; readonly personOnly: string; readonly prompt: string; readonly none: string;
  readonly noPatch: string }
/** BR2 (K7 port, owner 2026-10-23 Q1): the needs-input answer card's words; the answer is typed in the card's reason field (Tab) and sent only with `y`. */
export interface RunAnswerLabels {
  readonly title: string; readonly question: string; readonly detail: string; readonly prompt: string;
  readonly reason: Readonly<{ label: string; hint: string; empty: string }>;
  /** `{run}`: `y` with no answer written (nothing sent); `{run}`: the Run no longer waits for an answer (nothing sent); the stale reread note shown on the card. */
  readonly empty: string; readonly none: string; readonly reread: string;
}
/** A row key of the Runs window: the three Y1 controls, the answer to a worker's question and a person's accept of an unconfirmed worker check. */
type RunRowAction = RunControlAction | 'answer' | 'accept';
type RunsWindowRow = Readonly<{ runId: string; spans: readonly Span[]; actions: readonly RunRowAction[]; note?: string;
  /** The attempt whose check waits has no patch to show. */ patchless?: true;
  /** A row from the reading before, drawn while its Run is read again: the word that says so. It offers no key. */ refreshing?: string }>;
export type RunsWindowPresentation = Readonly<{ kind: 'runs-window'; title: string; feed: RowFeed<RunsWindowRow>; status: string;
  empty: string; selected: number; detailHint?: string; locale?: Locale | undefined }>;
export type RunControlPresentation = Readonly<{ kind: 'run-control'; run: RunView; action: RunControlAction }>;
export type RunAnswerPresentation = Readonly<{ kind: 'run-answer'; run: RunView; question: string; reread?: string }>;
export type RunAcceptPresentation = Readonly<{ kind: 'run-accept'; run: RunView; taskId: string; patch: TaskPatchEvidence }>;
/** The task of a live Run that waits for a person's accept of an unconfirmed worker check (display only; the service decides). */
const uncheckedTask = (run: RunView) => run.state.kind === 'terminal' || run.cancellationRequested ? undefined
  : run.tasks.find(task => task.phase === 'awaiting-decision' && task.decision?.reason === 'worker-check-unknown' && !task.unresolvedEffects);

const ROW_CHOICES = ['inspect', 'hold', 'resume', 'close', 'answer', 'accept'] as const;
const KEYS: Readonly<Record<string, RunRowAction>> = Object.freeze({ h: 'hold', r: 'resume', c: 'close', a: 'answer', k: 'accept' });
/** One typed letter selects a key; Ctrl/Alt chords, pasted or coalesced text never do (the decision-key rule for an opening key). */
function runControlKey(input: string, key: Readonly<{ ctrl?: boolean; meta?: boolean }>): RunRowAction | null {
  return key.ctrl || key.meta || input.length !== 1 ? null : KEYS[input] ?? null;
}
function runsHints(labels: RunControlLabels, actions: readonly RunRowAction[]): string {
  const words = actions.map(action => action === 'hold' ? labels.keyHold : action === 'resume' ? labels.keyResume : action === 'answer' ? labels.keyAnswer ?? '' : action === 'accept' ? labels.keyAccept ?? '' : labels.keyClose).filter(Boolean);
  return [labels.hints, ...(words.length ? words : [labels.noKeys])].join(' · ');
}

/** The Runs list with a selection; `h`/`r`/`c`/`a` answer `<action>:<row>` when the selected row offers it, Esc closes (`null`). */
export function RunsControlWindow({ value, labels, position, onAnswer, onSelect }: { readonly value: RunsWindowPresentation; readonly labels: RunControlLabels; readonly position: string;
  readonly onAnswer: (choice: string | null) => void; readonly onSelect?: (runId: string) => void }) {
  const known = useHumanTextSecrets(), rows = useRowFeed(value.feed)!, loading = !useFeedReady(value.feed), [selected, setSelected] = useState(() => Math.min(value.selected, Math.max(0, rows.length - 1)));
  const project = (spans: readonly Span[]) => spans.flatMap(item => projectHumanPickerText(item.text, known).spans.map(part => ({ ...item, ...part })));
  const count = rows.length, row = rows[Math.min(selected, Math.max(0, count - 1))];
  // The last result (or typed refusal, possibly several lines) stays above the list until the next key's result replaces it.
  const notes: WindowLine[] = value.status ? [...value.status.split('\n').map(text => ({ spans: project([span(text, { role: 'accent' })]) })), { spans: [] }] : [];
  const body: WindowLine[] = [...notes, ...rows.flatMap((item, index) => [{ spans: [span(index === selected ? '› ' : '  ', index === selected ? { role: 'accent', bold: true } : {}), ...project(item.spans)] },
    ...(item.note ? [{ spans: project([span(`    ${item.note}`, { role: 'muted' })]) }] : [])]), ...(count ? [] : [{ spans: [span(value.empty, { role: 'muted' })] }])];
  const reveal = notes.length + selected + rows.slice(0, selected).filter(item => item.note).length;
  return <Window decision={false} title={[span(value.title)]} status={[span(String(count))]} body={body} loading={loading} hints={loading ? t('terminal.render.cancelHint', {}, value.locale) : [row?.refreshing ? `${labels.hints} · ${row.refreshing}` : runsHints(labels, row?.actions ?? []), ...(value.detailHint && count ? [value.detailHint] : [])].join(' · ')} position={position} reveal={reveal}
    onClose={() => onAnswer(null)} onInput={(input, key) => {
      if ((key.upArrow || key.downArrow) && !key.ctrl && !key.meta && count) { const next = (selected + (key.upArrow ? count - 1 : 1)) % count; setSelected(next); onSelect?.(rows[next]!.runId); return true; }
      if (key.return && !key.ctrl && !key.meta && count) { onAnswer(`inspect:${selected}`); return true; }
      const action = runControlKey(input, key);
      if (action && row?.actions.includes(action)) { onAnswer(`${action}:${selected}`); return true; }
      return false;
    }} />;
}

/** The y/N card of one Run control: what it does, the Run's observed state and revision, and its identity. Hold also takes a reason (Tab). */
export function RunControlDecisionCard({ value, work, labels, pending, onDecide }: { readonly value: RunControlPresentation; readonly work: WorkSurfaceLabels; readonly labels: ApprovalDecisionLabels;
  readonly pending: boolean; readonly onDecide: (yes: boolean, reason?: string) => void }) {
  const known = useHumanTextSecrets(), p = (text: string) => projectApprovalDecisionText(text, known), words = work.runControl!, jobs = work.jobs!, { run, action } = value;
  const restart = action === 'resume' && run.state.kind === 'parked' && run.state.reason === 'worker-approval-expired' && !run.state.operatorHold;
  const title = restart ? t('approval.restart.title', {}, jobs.locale) : action === 'hold' ? words.holdTitle : action === 'resume' ? words.resumeTitle : words.closeTitle;
  const detail = restart ? t('approval.restart.detail', {}, jobs.locale) : action === 'hold' ? words.holdDetail : action === 'resume' ? words.resumeDetail : words.closeDetail, held = action === 'hold' || !words.heldReason ? null : runHoldText(run, jobs);
  return <DecisionCard title={approvalTemplateLine(title, { run: p(shortId(run.runId)), title: p(runTitle(run, jobs)) })}
    projectedLines={[approvalTemplateLine(detail, {}), approvalTemplateLine(words.state, { state: runStateText(run, jobs), revision: String(run.revision) }), ...(held ? [approvalTemplateLine(words.heldReason!, { reason: p(held) })] : []),
      approvalTemplateLine(words.identity, { run: p(run.runId) })]}
    decisionLabels={labels} prompt={action === 'hold' ? words.holdPrompt : words.prompt} pendingText={words.pending} position={work.window.position} pending={pending}
    {...(action === 'hold' ? { reason: words.reason } : {})} onDecide={(yes, _standing, reason) => onDecide(yes, reason)} />;
}

/** The answer card: the worker's question, what the answer does, the Run's state and identity; Tab writes the answer, `y` sends it. */
export function RunAnswerDecisionCard({ value, work, labels, pending, onDecide }: { readonly value: RunAnswerPresentation; readonly work: WorkSurfaceLabels; readonly labels: ApprovalDecisionLabels;
  readonly pending: boolean; readonly onDecide: (yes: boolean, answer?: string) => void }) {
  const known = useHumanTextSecrets(), p = (text: string) => projectApprovalDecisionText(text, known), words = work.runAnswer!, control = work.runControl!, jobs = work.jobs!, { run } = value;
  return <DecisionCard title={approvalTemplateLine(words.title, { run: p(shortId(run.runId)), title: p(runTitle(run, jobs)) })}
    projectedLines={[approvalTemplateLine(words.question, { question: p(value.question) }), approvalTemplateLine(words.detail, {}),
      approvalTemplateLine(control.state, { state: runStateText(run, jobs), revision: String(run.revision) }), approvalTemplateLine(control.identity, { run: p(run.runId) }),
      ...(value.reread ? [approvalTemplateLine(value.reread, {})] : [])]}
    decisionLabels={labels} prompt={words.prompt} pendingText={control.pending} position={work.window.position} pending={pending} reason={words.reason}
    onDecide={(yes, _standing, answer) => onDecide(yes, answer)} />;
}

/** Owner 266: the accept card. The retained patch of the attempt the accept binds comes first, then why the task waits and who alone can accept. */
export function RunAcceptDecisionCard({ value, work, labels, pending, onDecide }: { readonly value: RunAcceptPresentation; readonly work: WorkSurfaceLabels; readonly labels: ApprovalDecisionLabels;
  readonly pending: boolean; readonly onDecide: (yes: boolean) => void }) {
  const known = useHumanTextSecrets(), p = (text: string) => projectApprovalDecisionText(text, known), words = work.runAccept!, control = work.runControl!, jobs = work.jobs!, { run, patch } = value;
  return <DecisionCard title={approvalTemplateLine(words.title, { run: p(shortId(run.runId)), title: p(runTitle(run, jobs)) })}
    projectedLines={[approvalTemplateLine(words.patch, { attempt: p(patch.attemptId), count: String(patch.files.length), added: String(patch.added), removed: String(patch.removed) }),
      ...patch.files.slice(0, RUN_CONTROL.acceptFilesShown).map(file => approvalTemplateLine(words.file, { path: p(file.path), added: String(file.added), removed: String(file.removed) })),
      ...(patch.files.length > RUN_CONTROL.acceptFilesShown ? [approvalTemplateLine(words.more, { count: String(patch.files.length - RUN_CONTROL.acceptFilesShown) })] : []),
      approvalTemplateLine(words.check, {}), approvalTemplateLine(words.personOnly, {}),
      approvalTemplateLine(control.state, { state: runStateText(run, jobs), revision: String(run.revision) }), approvalTemplateLine(control.identity, { run: p(run.runId) })]}
    decisionLabels={labels} prompt={words.prompt} pendingText={control.pending} position={work.window.position} pending={pending} onDecide={yes => onDecide(yes)} />;
}

/** Owner 266: `k` on a row. The Run is read again, the bound attempt's retained patch is read and shown on the card, and only `y` sends the accept,
 * bound to that attempt at the shown revision; a stale Run is read and asked again (bounded), any other refusal is the typed line. `null`: aborted. */
async function runAcceptFlow(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels, runId: string,
  errorText: (error: unknown) => string): Promise<string | null> {
  for (let round = 0; ; round++) {
    const fresh = await ledger.inspectRun(runId), task = fresh ? uncheckedTask(fresh) : undefined;
    if (execution.signal.aborted) return null;
    if (!fresh || !task) return fillTemplate(work.runAccept!.none, { run: shortId(runId) });
    const patch = await ledger.inspectTaskPatch!(fresh.runId, task.id);
    if (execution.signal.aborted) return null;
    const decision = await panel.pick(execution, { kind: 'run-accept', run: fresh, taskId: task.id, patch }, ['allow', 'deny']);
    if (execution.signal.aborted) return null;
    if (decision !== 'allow') return fillTemplate(work.runControl!.kept, { run: shortId(fresh.runId) });
    try {
      if (!patch.shown) throw ErrorRegistry.createError('TASK_ACCEPT_PERSON_REQUIRED');
      return await ledger.acceptTask!(fresh.runId, task.id, patch.attemptId, fresh.revision, patch.shown);
    }
    catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== 'string' || !RUN_CONTROL.staleCodes.includes(code) || round >= RUN_CONTROL.staleRetries) return errorText(error);
    }
  }
}

/**
 * The answer to a worker's question from the Runs window (`a` on a row): the Run is read again (its revision and the waiting task's question are
 * what the card shows and what the command carries), the card asks, and only `y` with an answer written sends it. A Run changed by another writer
 * meanwhile (a stale code from the registry) is read again and asked again, bounded by the registry's retries; any other refusal is the typed line.
 * `null`: the window was aborted.
 */
async function runAnswerFlow(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels, runId: string,
  errorText: (error: unknown) => string, answer: () => string | undefined): Promise<string | null> {
  const words = work.runAnswer!;
  for (let round = 0; ; round++) {
    const { run: fresh, selectAnswerQuestion } = ledger.inspectRunAnswer
      ? await ledger.inspectRunAnswer(runId) : { run: await ledger.inspectRun(runId), selectAnswerQuestion: undefined };
    if (execution.signal.aborted) return null;
    const waiting = selectAnswerQuestion ? selectAnswerQuestion() : fresh ? openTaskQuestion(fresh) : null;
    if (!fresh || !waiting) return fillTemplate(words.none, { run: shortId(runId) });
    const decision = await panel.pick(execution, { kind: 'run-answer', run: fresh, question: waiting.question, ...(round ? { reread: words.reread } : {}) }, ['allow', 'deny']);
    if (execution.signal.aborted) return null;
    if (decision !== 'allow') return fillTemplate(work.runControl!.kept, { run: shortId(fresh.runId) });
    const text = answer()?.trim();
    if (!text) return fillTemplate(words.empty, { run: shortId(fresh.runId) });
    try { return await ledger.answerTask!(fresh.runId, waiting.taskId, text, fresh.revision); }
    catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== 'string' || !RUN_CONTROL.staleCodes.includes(code) || round >= RUN_CONTROL.staleRetries) return errorText(error);
    }
  }
}

/** One Run's hold, resume or close card: the Run is read fresh, an action its state does not offer is said instead, and `y` sends it at the
 * revision shown. Null: the command ended meanwhile. */
export async function runControlCard(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels, errorText: (error: unknown) => string,
  reason: () => string | undefined, runId: string, action: RunControlAction): Promise<string | null> {
  const words = work.runControl!, jobs = work.jobs!;
  const { run: fresh, controlBinding } = action !== 'close' && ledger.inspectRunControl
    ? await ledger.inspectRunControl(runId) : { run: await ledger.inspectRun(runId), controlBinding: undefined };
  if (execution.signal.aborted) return null;
  if (!fresh) return fillTemplate(words.gone, { run: shortId(runId) });
  if (!runControlActions(fresh).includes(action)) return t('run.control.noActionInState', { run: shortId(fresh.runId), state: runStateText(fresh, jobs) }, jobs.locale)
    + (runNeedsClose(fresh) ? ` ${runExitLines(fresh, jobs.locale, 'terminal').join(' ')}` : '');
  const answer = await panel.pick(execution, { kind: 'run-control', run: fresh, action }, ['allow', 'deny']);
  if (execution.signal.aborted) return null;
  if (answer !== 'allow') return fillTemplate(words.kept, { run: shortId(fresh.runId) });
  try { return await ledger.controlRun!(fresh.runId, action, fresh.revision, action === 'hold' ? reason() : undefined, ...(controlBinding === undefined ? [] : [controlBinding])); }
  catch (error) { return errorText(error); }
}

/**
 * `/runs` with control keys: the list is read fresh each time it opens; a key re-reads the chosen Run and opens the card if it still offers
 * the action. `y` sends the control at the revision shown, anything else keeps the Run. The list then reopens with the
 * result as its status, until Esc. Returns the transcript summary: every result, or the window's closed line.
 */
export async function runRunsControl(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, work: WorkSurfaceLabels,
  errorText: (error: unknown) => string, reason: () => string | undefined, selection: { current: string | null } = { current: null }): Promise<string> {
  const words = work.runControl!, jobs = work.jobs!, title = work.live!.runsTitle, results: string[] = [];
  const answerable = Boolean(ledger.answerTask && work.runAnswer && words.keyAnswer), acceptable = Boolean(ledger.acceptTask && ledger.inspectTaskPatch && work.runAccept && words.keyAccept);
  /** Everything a row shows of a Run, and its keys: the window compares a newer view by drawing it here too. */
  const paint = (run: ObservedRun, noPatch?: boolean): RunsWindowRow => {
    const task = acceptable ? uncheckedTask(run) : undefined, patchless = task !== undefined && noPatch === true;
    const note = run.state.kind === 'parked' && run.state.reason === 'worker-approval-expired' ? run.state.operatorHold ? t('approval.restart.held', {}, jobs.locale)
      : restartWaitText(run.workerApprovalWaits?.find(w => w.status === 'awaiting-decision'), jobs.locale, true) : patchless ? fillTemplate(work.runAccept!.noPatch, { attempt: task!.resultBrief?.attemptId ?? '-' }) : undefined;
    return { runId: run.runId, ...(patchless ? { patchless } : {}), actions: [...runControlActions(run), ...(answerable && openTaskQuestion(run) ? ['answer' as const] : []), ...(task && !patchless ? ['accept' as const] : [])], ...(note === undefined ? {} : { note }),
      spans: [span(runTitle(run, jobs), { bold: true }), span(` [${runStateText(run, jobs)}]`, { role: run.cancellationRequested ? 'warning' : 'accent' }),
        ...runProgressionLines(run, run.progression, jobs.locale).slice(0, 1).map(text => span(` · ${text}`)), span(` · ${shortId(run.runId)}`, { role: 'muted' })] };
  };
  const rowOf = async (runId: string, run: ObservedRun | null, damaged: boolean): Promise<RunsWindowRow> => {
    if (!run) return { runId, actions: [], spans: readingRow(runId, damaged ? t('run.control.damaged', {}, jobs.locale) : work.unavailable) };
    // Owner 266: an unconfirmed check whose attempt has no retained patch to show (the same read's typed PATCH_UNAVAILABLE) offers no `k`; the row
    // says why and names the next steps. Any other read failure keeps `k`, whose card surfaces it as before.
    const task = acceptable ? uncheckedTask(run) : undefined;
    const patchless = task && await ledger.inspectTaskPatch!(run.runId, task.id).then(() => false, (error: unknown) => (error as { code?: unknown } | null)?.code === 'PATCH_UNAVAILABLE');
    return paint(run, patchless);
  };
  // The rows this open window has shown. A refresh draws them, marked and without their keys, until each Run is read again; a finished Run's row is
  // final, and the ids it is listed by are the Runs this person may inspect under the policy of now.
  const refreshing = t('run.control.refreshing', {}, jobs.locale), drawn = new Map<string, RunsWindowRow>(), final = new Set<string>();
  const stale = (row: RunsWindowRow): RunsWindowRow => row.refreshing ? row
    : { ...row, actions: [], refreshing, spans: [span(`${refreshing} `, { role: 'warning' }), ...row.spans.map(item => ({ ...item, role: 'muted' as const }))] };
  let status = '', shown = false;
  selection.current = null; // Every new window starts at its first row.
  while (!execution.signal.aborted) {
    const ids = [...await ledger.listRunIds?.() ?? []], unfinished = new Set(ids.length ? await ledger.listRunIds?.('unfinished') : []);
    if (execution.signal.aborted) break;
    const selected = Math.max(0, ids.indexOf(selection.current ?? ''));
    selection.current = ids[selected] ?? null; // A vanished row resets to the first remaining row.
    const reading = t('tui.panel.loading', {}, jobs.locale);
    const order = [...ids.slice(selected), ...ids.slice(0, selected)].filter(id => unfinished.has(id) || !final.has(id)), again = new Set(order);
    const choices = ['close', 'refresh', ...ids.flatMap((_, index) => ROW_CHOICES.map(action => `${action}:${index}`))];
    const choice = await pickRunRow<RunsWindowRow>(panel, execution, ledger, ids, { order, again: shown, pending: runId => {
      const row = drawn.get(runId);
      return !row ? { runId, actions: [], spans: readingRow(runId, reading) } : !again.has(runId) ? row : stale(row);
    }, stale, row: rowOf, differs: (run, row) => !isDeepStrictEqual(paint(run, row.patchless), row), read: (runId, run, row) => {
      shown = true; drawn.set(runId, row); if (run?.state.kind === 'terminal' && !unfinished.has(runId)) final.add(runId); else final.delete(runId);
    } }, feed => ({ kind: 'runs-window', title, feed, status, empty: work.live!.empty, selected, detailHint: [t('run.progression.openDetail', {}, jobs.locale), olderRunsNote(ledger, ids.length, jobs.locale)].filter(Boolean).join(' · '), locale: jobs.locale }), choices);
    if (choice === null || choice === 'close' || execution.signal.aborted) break;
    if (choice === 'refresh') continue;
    const [action, index] = choice.split(':') as [RunRowAction | 'inspect', string];
    if (action !== 'inspect') { drawn.delete(ids[Number(index)]!); final.delete(ids[Number(index)]!); }
    if (action === 'inspect') {
      const chosen = { runId: ids[Number(index)]! }; selection.current = chosen.runId;
      let damaged = '';
      const fresh = await (ledger.inspectRunObservation ?? ledger.inspectRun)(chosen.runId).catch((error: unknown) => { if (!isDamagedRun(error)) throw error; damaged = errorText(runReadError(error, chosen.runId)); return null; });
      if (damaged) status = damaged;
      else if (fresh) await panel.pick(execution, { kind: 'job-window', title: runTitle(fresh, jobs), lines: runDetailLines(fresh, work, await queueRowSummaries(fresh, ledger.queueSummaryLines)) }, ['close']);
      else status = fillTemplate(words.gone, { run: shortId(chosen.runId) });
      continue;
    }
    if (action === 'answer' || action === 'accept') {
      const chosen = { runId: ids[Number(index)]! }; selection.current = chosen.runId;
      const line = await (action === 'answer' ? runAnswerFlow(panel, execution, ledger, work, chosen.runId, errorText, reason) : runAcceptFlow(panel, execution, ledger, work, chosen.runId, errorText))
        .catch((error: unknown) => errorText(error));
      if (line === null || execution.signal.aborted) break;
      status = line; results.push(status); continue;
    }
    const chosen = { runId: ids[Number(index)]! }; selection.current = chosen.runId;
    const line = await runControlCard(panel, execution, ledger, work, errorText, reason, chosen.runId, action);
    if (line === null) break;
    status = line; results.push(status);
  }
  return results.join(' · ');
}

export { runControlActions } from '#surfaces/core/terminal-ledger/index.js';
