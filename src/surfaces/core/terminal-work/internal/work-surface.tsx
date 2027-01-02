import { workTextLines } from '#surfaces/core/recovery-text/index.js';
import { standingAnswerNotice, clearStandingNotice, isPendingApproval, projectApprovalDecisionText } from '#surfaces/core/approval-presentation/index.js';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { RunView } from '#engine/index.js';
import { type WorkLedgerEntry, type WorkLedgerWorkerEntry, type WorklineLedgerPorts, APPROVAL_SCAN_MAX_PAGES, EMPTY_APPROVAL_WATCH, approvalWatchStep, scanPendingApprovals, type WorklineApproval, fillTemplate } from '#surfaces/core/terminal-ledger/index.js';
import { type WorklineActionLabels, type WorkSurfaceLabels } from './workline-actions.js';
import type { WorklinePanel, LocalExecution } from './workline-panel.js';
import type { PanelSnapshot, TerminalLocalContext, StandingScope } from '#surfaces/core/terminal-kit/index.js';
import { ErrorRegistry, isCodedError, unconfirmedWrite, shellCommand, shortId, t } from '#platform/index.js';
import type { ApprovalDecisionLabels } from '#surfaces/core/approval-presentation/index.js';
import { approvalCallOf, ApprovalDecisionCard, ApprovalDecisionPicker, approvalRowPresentation, approvalCardPresentation, approvalDecisionCardLines, CancellationDecisionCard, cancellationCardPresentation, PanelWindow,
  type ApprovalWindowContext } from '#surfaces/core/terminal-approval/index.js';
import { JobWindow, pickRun, runTitle } from './job-windows.js';
import { RunAcceptDecisionCard, RunAnswerDecisionCard, RunControlDecisionCard, RunsControlWindow, runControlCard, runRunsControl } from './run-control.js';
import { systemSummaryEntry } from './system-summary.js';
import { humanRecordText, plainText } from '#surfaces/core/terminal-render/index.js';
import { useSingleFlightPoll } from '#surfaces/core/terminal-kit-ink/index.js';
interface WorkSurfaceInput {
  readonly panel: WorklinePanel;
  readonly state: PanelSnapshot<TerminalLocalContext>;
  readonly ledger: WorklineLedgerPorts | undefined;
  readonly known?: Parameters<typeof humanRecordText>[1];
  readonly labels: WorklineActionLabels & { readonly render?: ApprovalDecisionLabels };
  readonly push: (entries: readonly WorkLedgerEntry[]) => void;
  readonly errorText: (error: unknown) => string;
  /** The worker heartbeat; the approval notification poll never runs faster. */
  readonly pollMs: number;
  /** The observed workers are kept only while the worker watch runs (its live window shows them); they are cleared when the watch stops. */
  readonly watchingWorkers: boolean;
  /** False while a bound push stream is down; omitted keeps the port's own presence. */
  readonly pushLive?: boolean;
  /** Approval notification cadence; defaults to max(pollMs, APPROVAL_NOTIFY_MIN_MS). */
  readonly approvalPollMs?: number;
  /** What the approval window names besides the approval itself: the project path and the session's mode (display only). */
  readonly context?: ApprovalWindowContext;
  /** L1: every observed set of pending approvals (complete: no page was left unread), so the host can open its own Runs' cards. */
  readonly onPending?: (pending: readonly WorklineApproval[], complete: boolean) => void;
  /** A5 #14: a worker tool call this terminal denied (recorded); the host names it with its Run's park. */
  readonly onDenied?: (approval: WorklineApproval) => void;
  /** A Run this terminal's yes started outside `/do`: the host follows it as it follows a `/do` Run. */
  readonly onStarted?: (run: RunView) => void;
}
/** A tool call of the running turn waiting for the owner (T-L4): its preview is shown; the decision goes through `decideApproval`. */
export type TurnApprovalRequest = Readonly<{ approvalId: string; revision: number; summary: string; preview: string; expiresAt: number;
  /** The scopes the service offers beyond "this once" and exactly what they cover (absent: the plain y/N card). */
  standing?: Readonly<{ scopes: readonly StandingScope[]; pattern: string }>; decisionCapability?: string; risk?: string | null; requiredAssurance?: string }>; // v19 (B1)
/**
 * Worker observation, approval notifications and the y/N cards for approvals and run cancellation. Every decision goes
 * through a runtime port; the view never decides, remembers or auto-approves anything. Read-only commands never prompt.
 */
const APPROVAL_NOTIFY_MIN_MS = 10_000;
/** The most characters of the work a decision's line names. */
const DECIDED_TEXT = 80;
type ChatCard = { readonly unavailable?: number | undefined; readonly targets: readonly { id: string; revision: number }[]; ready(): boolean };
function approvalNotice(work: WorkSurfaceLabels, count: number, partial: boolean): string {
  return partial ? count ? fillTemplate(work.approvalNotifyPartial ?? work.approvalsTruncated, { count, pages: APPROVAL_SCAN_MAX_PAGES }) : work.approvalCountUnknown ?? work.approvalPollFailed
    : count ? fillTemplate(work.approvalNotify, { count }) : '';
}
export function useWorkSurface({ panel, state, ledger, known, labels, push, errorText, pollMs, watchingWorkers, approvalPollMs, pushLive, context, onPending, onDenied, onStarted }: WorkSurfaceInput) {
  const work = labels.work;
  const [workers, setWorkers] = useState<readonly WorkLedgerWorkerEntry[]>([]);
  const presentation = panel.presentation(state);
  const modal = presentation?.kind === 'approval' || presentation?.kind === 'cancel' || presentation?.kind === 'window' || presentation?.kind === 'job-window' || presentation?.kind === 'job-picker'
    || presentation?.kind === 'runs-window' || presentation?.kind === 'run-control' || presentation?.kind === 'run-answer' || presentation?.kind === 'run-accept' ? presentation : null;
  // A list window's decision carries the reason typed on the approval window it opened (the picker answer itself is only allow/deny).
  const pickedReason = useRef<string | undefined>(undefined), slashSummary = useRef<string[] | null>(null);
  const picker = presentation?.kind === 'approvals' && state.picker ? presentation.rows : null;
  const output = useCallback((text: string) => { if (!text) return; if (slashSummary.current) slashSummary.current.push(text); else push([systemSummaryEntry(text)]); }, [push]);
  const [approvalStatus, setApprovalStatus] = useState('');
  const runSelection = useRef<string | null>(null), approvalWatch = useRef(EMPTY_APPROVAL_WATCH);
  useEffect(() => { if (!watchingWorkers && !ledger?.readSurfaceSnapshot) setWorkers([]); }, [watchingWorkers, ledger?.readSurfaceSnapshot]);
  const observeApprovals = useCallback((items: readonly WorklineApproval[], truncated = true) => {
    const pending = items.filter(item => isPendingApproval(item, Date.now()));
    approvalWatch.current = approvalWatchStep(EMPTY_APPROVAL_WATCH, { items: pending, nextAfter: null }, Date.now()).state;
    if (work) setApprovalStatus(approvalNotice(work!, pending.length, truncated)); onPending?.(pending, !truncated);
  }, [work, onPending]);
  /** The open Runs window hears which Run changed (`undefined`: any may have), or compares its rows with views just read. */
  const observeRuns = useCallback((change?: string | readonly RunView[]) => { const open = panel.presentation(panel.controller.snapshot());
    if (open?.kind === 'runs-window') { if (typeof change === 'object') open.feed.compare(change); else open.feed.renew(change); } }, [panel]);
  const observeWorkers = useCallback((entries: readonly WorkLedgerEntry[]) => { setWorkers(entries.filter((entry): entry is WorkLedgerWorkerEntry => entry.kind === 'worker')); }, []);
  // Without push snapshots: one bounded approval page per tick, never faster than APPROVAL_NOTIFY_MIN_MS.
  const connected = pushLive ?? Boolean(ledger?.followEvents);
  useSingleFlightPoll(Boolean(work && ledger?.listApprovalPage) && !connected && !ledger?.readSurfaceSnapshot, approvalPollMs ?? Math.max(pollMs, APPROVAL_NOTIFY_MIN_MS), async current => {
    const after = approvalWatch.current.cursor, page = await ledger!.listApprovalPage!(after);
    if (!current()) return;
    const { state } = approvalWatchStep(approvalWatch.current, page, Date.now());
    approvalWatch.current = state;
    // Notification memory is capped and may contain older pages: only this page supplies a current lower bound.
    const pending = page.items.filter(item => isPendingApproval(item, Date.now()));
    setApprovalStatus(approvalNotice(work!, pending.length, after !== null || page.nextAfter !== null)); onPending?.(pending, after === null && page.nextAfter === null);
  }, error => setApprovalStatus(`${work!.approvalPollFailed}: ${errorText(error)}`));
  const run = async (command: 'approvals' | 'cancel' | 'runs', args: string, execution: LocalExecution, selectedApprovalId?: string, selectedRunId?: string, preview?: string, auto: boolean | ChatCard = false): Promise<void | 'unconfirmed'> => {
    if (!work || !ledger) return; let quiet = false;
    const title = command === 'approvals' ? work.window.approvalsTitle : command === 'runs' ? work.live!.runsTitle : work.jobs!.runTitle;
    slashSummary.current = [];
    try {
      // Y1: the Runs window with its hold/resume/close keys (only when the port and its words are both there); each key has its own y/N card.
      if (command === 'runs' && selectedRunId && (args === 'hold' || args === 'resume')) { // owner 379: the card of the job the chat named
        const line = await runControlCard(panel, execution, ledger, work, errorText, () => pickedReason.current, selectedRunId, args); if (line) output(line); return;
      }
      if (command === 'runs') { output(await runRunsControl(panel, execution, ledger, work, errorText, () => pickedReason.current, runSelection)); return; }
      if (command === 'cancel') {
        const selected = selectedRunId ? await ledger.inspectRun(selectedRunId) : await pickRun(panel, execution, ledger, work, true);
        const view = selected && selected.state?.kind !== 'terminal' && !selected.cancellationRequested ? selected : null;
        // R9m: a finished Run, from `x` or picked while it ended, says it finished; "closed" would read as closing it again.
        if (!view || execution.signal.aborted) { output(selected?.state?.kind === 'terminal' && !execution.signal.aborted ? t('terminal.jobs.alreadyFinished', { title: runTitle(selected, work.jobs!) }, work.jobs!.locale) : ''); return; }
        const answer = await panel.pick(execution, { kind: 'cancel', run: view }, ['allow', 'deny']);
        if (!execution.signal.aborted) await cancelRun(view, answer === 'allow');
        return;
      }
      const { pending: all, truncated } = await scanPendingApprovals(ledger.listApprovalPage!, Date.now());
      setApprovalStatus(approvalNotice(work!, all.length, truncated));
      const chat = typeof auto === 'object' ? auto : null;
      const pending = chat ? all.filter(item => chat.targets.some(row => item.approvalId === row.id && item.revision === row.revision)) : all;
      if (chat && (!chat.ready() || !pending.length)) { output(t('terminal.step.cardSkipped', {}, work.jobs?.locale)); return; }
      if (chat) {
        const count = (chat.unavailable ?? 0) + chat.targets.length - pending.length;
        if (count) push([systemSummaryEntry(t('terminal.step.cardCount', { count }, work.jobs?.locale))]);
      }
      // L1: a card opened by itself whose approval was answered, withdrawn or expired meanwhile opens nothing and says nothing.
      if (auto === true && !pending.some(item => item.approvalId === selectedApprovalId)) { quiet = true; return; }
      const clearSession = !chat && ledger.clearSessionStanding && work.sessionStandingClear ? work.jobs!.clearSession : undefined;
      const status = truncated ? fillTemplate(work.approvalsTruncated, { pages: APPROVAL_SCAN_MAX_PAGES }) : approvalNotice(work!, pending.length, false);
      if (!pending.length && !clearSession) {
        await panel.pick(execution, { kind: 'window', title, body: [truncated ? work.approvalCountUnknown ?? work.approvalPollFailed : work.approvalsNone, ...(status ? [status] : [])], hints: work.jobs!.hints, confirm: false }, ['close']);
        output(truncated ? work.approvalCountUnknown ?? work.approvalPollFailed : work.approvalsNone); return;
      }
      const choice = selectedApprovalId ? String(pending.findIndex(item => item.approvalId === selectedApprovalId)) : await panel.pick(execution, { kind: 'approvals', rows: pending, ...(clearSession ? { clearSession } : {}), ...(status ? { status } : {}) },
        [...pending.map((_, index) => String(index)), ...(clearSession ? ['clear-session'] : [])]);
      if (choice === null || execution.signal.aborted) return;
      if (choice === 'clear-session') {
        const answer = await panel.pick(execution, { kind: 'window', title: clearSession!, body: [work.jobs!.clearDetail], hints: work.cancelPrompt, confirm: true }, ['allow', 'deny']);
        if (answer === 'allow' && !execution.signal.aborted) {
          const cleared = await clearStandingNotice(execution.input.context.sessionId, ledger.clearSessionStanding!, work.sessionStandingClear!);
          output(cleared.text);
        } else output(work.jobs!.kept);
        return;
      }
      const target = pending[Number(choice)];
      if (!target) {
        await panel.pick(execution, { kind: 'window', title, body: [fillTemplate(work.approvalNotFound, { ref: shortId(selectedApprovalId ?? '') })], hints: work.jobs!.hints, confirm: false }, ['close']);
        return;
      }
      // An unreadable proposal offers no third answer; the card's own text still names the permit and the command that takes it back.
      const permit = await ledger.offersPermit?.(target).catch(() => false) === true;
      if (chat && (!chat.ready() || Date.now() >= target.expiresAt)) { output(t('terminal.step.cardSkipped', {}, work.jobs?.locale)); return; }
      while (!execution.signal.aborted) {
        pickedReason.current = undefined;
        const answer = await panel.pick(execution, { kind: 'approval', ...(permit ? { permit } : {}), approval: preview === undefined ? target : { ...target, plan: 'do' as const }, remaining: pending.length - 1, ...(preview === undefined ? {} : { preview, requireVisiblePackageReview: true }) }, ['allow', ...(permit ? ['allow-ask'] : []), 'deny']);
        if (answer === null || execution.signal.aborted) return;
        try {
          if (answer === 'allow-ask') await ledger.withdrawPermit!(target); // first: a failed withdrawal starts nothing
          const record = await decideApproval(target, pending.length - 1, answer !== 'deny', undefined, pickedReason.current);
          const started = preview === undefined && answer !== 'deny' ? await record.startWork?.() : null;
          if (started) output(started.text);
          if (started?.run) onStarted?.(started.run);
          return;
        }
        catch (error) {
          if (!['APPROVAL_ASSURANCE_INSUFFICIENT', 'APPROVAL_SURFACE_RESTRICTED'].some(code => isCodedError(error, code))) throw error;
          await panel.pick(execution, { kind: 'window', title, body: [errorText(error)], hints: work.jobs!.hints, confirm: false }, ['close']);
        }
      }
    } catch (error) {
      if (!slashSummary.current?.some(text => text.includes(errorText(error)))) output(errorText(error));
      if (typeof auto === 'object') return;
      // The plan must not advance on a missing decision receipt.
      if (preview !== undefined) return 'unconfirmed';
      await panel.pick(execution, { kind: 'window', title, body: slashSummary.current ?? [errorText(error)], hints: work.jobs!.hints, confirm: false }, ['close']);
    } finally {
      const summary = slashSummary.current; slashSummary.current = null;
      if (!execution.signal.aborted && !quiet && summary?.length) push([systemSummaryEntry(summary.join(' · '))]); // a window that only closed says nothing
    }
  };
  // A decision is one plain line that names the work; the approval's id and who decided stay in the card's details and the approval record.
  // Known secrets are hidden in the whole text before it is cut: a cut one is no longer recognised.
  const decided = useCallback((template: string, approval: WorklineApproval) => {
    const call = approvalCallOf(approval),
      said = [...humanRecordText(plainText(projectApprovalDecisionText(approval.purpose && work ? fillTemplate(work.approvalWindow.result.title, { tool: [call?.tool, call?.target].filter(Boolean).join(' ') }) : call ? [call.tool, call.target ?? ''].filter(Boolean).join(' ') : approval.plan && work?.decidedPlan || approval.summary, known, true).spans), known).split('\n')[0]!];
    return fillTemplate(template, { id: shortId(approval.approvalId), what: said.length > DECIDED_TEXT ? `${said.slice(0, DECIDED_TEXT - 1).join('')}…` : said.join('') });
  }, [work, known]);
  const decideApproval = useCallback(async (approval: WorklineApproval, remaining: number, yes: boolean, standing?: StandingScope, reason?: string) => {
    const result: string[] = [];
    try {
      const decision = yes ? 'allow' : 'deny';
      const record = await ledger!.decideApproval!(approval, decision, standing, reason);
      if (record.status !== 'decided' || record.approvalId !== approval.approvalId || record.revision !== approval.revision + 1 || record.decision !== decision)
        throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
      setApprovalStatus(work!.approvalCountUnknown ?? work!.approvalPollFailed);
      result.push(decided(decision === 'allow' ? work!.approvalAllowed : work!.approvalDenied, approval));
      if (decision === 'allow' && approval.config) result.push(t('config.approval.applyNext', {}, work!.jobs?.locale));
      if (decision === 'deny') onDenied?.(approval);
      if (standing && work!.approvalStanding) result.push(standingAnswerNotice(shortId(record.approvalId), standing, record.standing, work!.approvalStanding).text);
      if (remaining > 0) result.push(fillTemplate(work!.approvalMore, { count: remaining }));
      output(result.join(' · '));
      return record;
    } catch (error) {
      result.push(errorText(error));
      if (unconfirmedWrite(error)) {
        if (standing === 'session' && work?.approvalStanding?.unconfirmedSession)
          result.push(fillTemplate(work.approvalStanding.unconfirmedSession, { id: shortId(approval.approvalId), reason: 'transport-unknown' }));
        result.push(t('terminal.approval.unconfirmed', { command: shellCommand(['deckent', 'approval', 'inspect', approval.approvalId, '--scope', ledger!.scopeId]) }, work!.jobs?.locale));
      }
      output(result.join(' · ')); throw error;
    }
  }, [decided, errorText, ledger, onDenied, output, work]);
  const cancelRun = useCallback(async (view: RunView, yes: boolean) => {
    try {
      if (!yes) { output(fillTemplate(work!.cancelKept, { run: shortId(view.runId) })); return; }
      output(await ledger!.cancelRun!(view.runId, view.revision));
    } catch (error) { output(errorText(error)); }
  }, [errorText, ledger, output, work]);
  const noteUnsettled = useCallback((approvalId: string) => {
    if (work) output(fillTemplate(work.approvalUnsettled, { id: shortId(approvalId) }));
  }, [output, work]);
  let card: ReactNode = null;
  if (work && (modal?.kind === 'job-window' || modal?.kind === 'job-picker')) {
    card = <JobWindow key={state.picker?.pickerHandle} value={modal} work={work} onAnswer={choice => { panel.choose(state.picker?.pickerHandle, choice); }} />;
  } else if (work && modal?.kind === 'approval') {
    const { approval, preview } = modal;
    // The scopes are offered only when the service named them AND the labels exist: a card never shows a key it cannot explain.
    const scoped = modal.standing && work.approvalStanding && modal.standing.scopes.length > 0 ? { labels: work.approvalStanding, ...modal.standing } : null;
    card = <ApprovalDecisionCard key={`approval:${state.approval?.cardHandle ?? state.picker?.pickerHandle ?? state.active?.inputId}`} presentation={approvalCardPresentation(approval)} work={work} labels={labels.render ?? {}} preview={preview} scoped={scoped}
      requireVisiblePackageReview={modal.requireVisiblePackageReview === true}
      pending={state.approval ? state.approval.phase !== 'pending' : !state.picker} {...(context ? { context } : {})}
      permit={modal.permit === true} onDecide={(yes, standing, reason, lesser) => {
        if (state.approval) panel.decide(state.approval.cardHandle, yes, standing, reason ?? '');
        else { pickedReason.current = reason; panel.choose(state.picker?.pickerHandle, yes ? lesser ? 'allow-ask' : 'allow' : 'deny'); }
      }} onClose={() => { if (!state.approval) panel.choose(state.picker?.pickerHandle, null); }} />;
  } else if (work?.runControl && modal?.kind === 'runs-window') {
    card = <RunsControlWindow key={state.picker?.pickerHandle} value={modal} labels={work.runControl} position={work.window.position} onSelect={runId => { runSelection.current = runId; }} onAnswer={choice => { panel.choose(state.picker?.pickerHandle, choice); }} />;
  } else if (work?.runControl && modal?.kind === 'run-control') {
    card = <RunControlDecisionCard key={`run-control:${state.picker?.pickerHandle}`} value={modal} work={work} labels={labels.render ?? {}} pending={!state.picker}
      onDecide={(yes, reason) => { pickedReason.current = reason; panel.choose(state.picker?.pickerHandle, yes ? 'allow' : 'deny'); }} />;
  } else if (work?.runAnswer && work.runControl && modal?.kind === 'run-answer') {
    card = <RunAnswerDecisionCard key={`run-answer:${state.picker?.pickerHandle}`} value={modal} work={work} labels={labels.render ?? {}} pending={!state.picker}
      onDecide={(yes, text) => { pickedReason.current = text; panel.choose(state.picker?.pickerHandle, yes ? 'allow' : 'deny'); }} />;
  } else if (work?.runAccept && work.runControl && modal?.kind === 'run-accept') {
    card = <RunAcceptDecisionCard key={`run-accept:${state.picker?.pickerHandle}`} value={modal} work={work} labels={labels.render ?? {}} pending={!state.picker}
      onDecide={yes => { panel.choose(state.picker?.pickerHandle, yes ? 'allow' : 'deny'); }} />;
  } else if (work && modal?.kind === 'cancel') {
    const view = modal.run;
    card = <CancellationDecisionCard key={`cancel:${view.runId}`} presentation={cancellationCardPresentation(view, workTextLines(view.workTextHidden, work.jobs?.locale))} work={work} labels={labels.render ?? {}}
      pending={!state.picker} onDecide={yes => { panel.choose(state.picker?.pickerHandle, yes ? 'allow' : 'deny'); }} />;
  } else if (modal?.kind === 'window') {
    card = <PanelWindow key={`window:${state.picker?.pickerHandle}`} window={modal} labels={labels.render ?? {}} pending={!state.picker} position={work?.window.position}
      onAnswer={answer => { panel.choose(state.picker?.pickerHandle, answer); }} />;
  }
  const pickerOpen = picker !== null && modal === null;
  const region = (
    <>
      {picker && modal === null && work ? <ApprovalDecisionPicker key={state.picker?.pickerHandle} rows={picker.map((item, index) => approvalRowPresentation(item, index + 1, Date.now(), work))} labels={labels.render ?? {}} work={work}
        clearSession={presentation?.kind === 'approvals' ? presentation.clearSession : undefined} status={presentation?.kind === 'approvals' ? presentation.status : undefined}
        onSelect={index => { panel.choose(state.picker?.pickerHandle, index === picker.length ? 'clear-session' : String(index)); }} onCancel={() => { panel.choose(state.picker?.pickerHandle, null); }} /> : null}
      {card}
    </>
  );
  return { openApproval: (approvalId: string | undefined, execution: LocalExecution, auto: boolean | ChatCard = false) => run('approvals', '', execution, approvalId, undefined, undefined, auto), approvalStatus, observeWorkers, observeApprovals, observeRuns, run, decideApproval, noteUnsettled, modalOpen: modal !== null, pickerOpen, region, workers };
}
/** Legacy string compatibility; the actual card consumes completed spans/counts in a Provider child. */
export function approvalCardLines(approval: WorklineApproval, work: WorkSurfaceLabels, preview: string | undefined, covers: string | null, context: ApprovalWindowContext = {}, now = Date.now()): string[] {
  return approvalDecisionCardLines(approvalCardPresentation(approval), work, preview, covers === null ? null : { scopes: ['session'], pattern: covers }, undefined, context, now).lines
    .map(line => [plainText(line.label ?? []), plainText(line.spans)].filter(Boolean).join(' '));
}
