import { readWorkerToolCard } from '#capabilities/index.js';
import { t } from '#platform/index.js';
import { useEffect, useState } from 'react';
import { span, useHumanTextSecrets } from '#surfaces/core/terminal-render-ink/index.js';
import { Window, WINDOW_PRIORITY } from '#surfaces/core/terminal-window/index.js';
import { ARROW_PICKER_ROWS } from '#surfaces/core/terminal-picker/index.js';
import { projectApprovalDecisionText, approvalSummarySpans, approvalTemplateSpans, approvalTemplateLine, type ApprovalDecisionLabels, type ApprovalDecisionLine, ApprovalProjectedPicker, DecisionCard, decisionWindowLines } from '#surfaces/core/approval-presentation-ink/index.js';
import type { KnownSecretSnapshot } from '#platform/index.js';
import type { AgentShellPosture, AgentToolCardCall, ApprovalPreviewCutFacts } from '#domain/index.js';
import type { RunView } from '#engine/index.js';
import type { StandingScope } from '#surfaces/core/terminal-kit/index.js';
import { shortId } from '#platform/index.js';
import type { ApprovalSurfaceLabels, PanelWindowPresentation } from './labels.js';
import { type WorklineApproval, fillTemplate, formatDuration, formatTaskPhases } from '#surfaces/core/terminal-ledger/index.js';
import type { ApprovalRowPresentation } from './approval-decision-notice.js';

import { approvalCallOf, approvalToolKind, approvalToolName, approvalToolParts, approvalWindowHints, approvalWindowLines, approvalWindowTitle, countdownClock } from './approval-window.js';

/** The countdown and expiry check tick once a second (a clock unit, not a tunable). */
const SECOND = 1000;
/** Private copy of display fields only. The original authority DTO never crosses the public renderer boundary. */
type ApprovalCardPresentation = Readonly<{ plan?: true | 'do'; displayId: string; displayRun: string; displayTask: string; displayRequester: string; summary: string;
  risk: string | null | undefined; undo: string | null | undefined; requiredAssurance: string | undefined; expiresAt: number; hasDecisionCapability: boolean;
  tool: string | undefined; target: string | null | undefined; posture: AgentShellPosture | undefined;
  call: AgentToolCardCall | undefined; previewCut: ApprovalPreviewCutFacts | undefined; preview: string | undefined; packageReview: boolean; config: WorklineApproval['config']; rule: string | undefined; purpose: 'show-result' | undefined; displayAttempt: string | null; displayArgsDigest: string | null }>;
export const approvalCardPresentation = (item: WorklineApproval): ApprovalCardPresentation => {
  const worker = item.worker ?? readWorkerToolCard(item.summary);
  return { displayId: item.approvalId, displayRun: worker?.identity.runId ?? item.runId, displayTask: worker?.identity.taskId ?? item.taskId,
    displayRequester: item.requester, summary: worker ? `${worker.tool} · ${worker.resource} · ${worker.argsDigest.slice(0, 12)}` : item.summary,
    risk: item.risk, undo: item.undo, requiredAssurance: item.requiredAssurance, expiresAt: item.expiresAt, hasDecisionCapability: Boolean(item.decisionCapability),
    tool: worker?.tool ?? item.tool, target: worker?.resource ?? item.target, posture: item.posture, call: item.call, previewCut: item.previewCut, preview: item.preview, packageReview: item.packageReview === true, config: item.config, rule: item.rule, purpose: item.purpose,
    displayAttempt: worker?.identity.attemptId ?? null, displayArgsDigest: worker?.argsDigest ?? null, ...(item.plan ? { plan: item.plan } : {}) };
};
/** The list row's "what": the tool's sentence with its target (a task approval keeps its summary). */
function rowWhat(item: WorklineApproval, work: ApprovalSurfaceLabels): string {
  const call = approvalCallOf(item);
  if (!call) return item.summary;
  if (item.purpose) return `${fillTemplate(work.approvalWindow.result.what, { tool: approvalToolName(call.tool, work.approvalWindow) })}${call.target ? ` (${call.target})` : ''}`;
  const kind = approvalToolKind(call.tool), parts = approvalToolParts(call.tool), target = call.target ?? '';
  const said = fillTemplate(work.approvalWindow.what[kind], { path: target, host: target, tool: parts.tool, server: parts.server, changes: '' });
  // The shell sentence names no target of its own: the row adds the command so the list says what would run.
  return kind === 'shell' && target ? `${said}: ${target}` : said;
}
export const approvalRowPresentation = (item: WorklineApproval, rowNumber: number, now: number, work: ApprovalSurfaceLabels): Omit<ApprovalRowPresentation, 'kind'> => ({
  rowNumber, summary: item.summary, displayId: item.approvalId, displayRun: item.runId, displayTask: item.taskId, itemTemplate: work.approvalItem, durationText: formatDuration(item.expiresAt - now, work.workerLine),
  what: rowWhat(item, work), requester: item.requester === '-' ? work.approvalWindow.onBehalfSelf : item.requester,
  ageText: item.createdAt === undefined ? work.approvalWindow.ageUnknown : formatDuration(now - item.createdAt, work.workerLine) });
function projectRow(raw: Omit<ApprovalRowPresentation, 'kind'>, known?: KnownSecretSnapshot): ApprovalDecisionLine {
  const p = (text: string) => projectApprovalDecisionText(text, known, true);
  const summary = p(raw.summary), id = p(shortId(raw.displayId)), run = p(shortId(raw.displayRun)), task = p(shortId(raw.displayTask)), what = p(raw.what), requester = p(raw.requester);
  return { spans: approvalTemplateSpans(raw.itemTemplate, { n: raw.rowNumber, id: id.spans, run: run.spans, task: task.spans, summary: approvalSummarySpans(summary), duration: raw.durationText,
    what: approvalSummarySpans(what), requester: requester.spans, age: raw.ageText }), fields: [id, run, task, summary, what, requester] };
}
export function ApprovalDecisionPicker({ rows, labels, work, clearSession, status, onSelect, onCancel }: { readonly rows: readonly Omit<ApprovalRowPresentation, 'kind'>[]; readonly labels: ApprovalDecisionLabels;
  readonly work: ApprovalSurfaceLabels; readonly clearSession?: string | undefined; readonly status?: string | undefined; readonly onSelect: (index: number) => void; readonly onCancel: () => void }) {
  const known = useHumanTextSecrets();
  return <Window title={[span(work.window.approvalsTitle)]} status={[span(status || String(rows.length))]} hints={work.window.pick} position={work.window.position} footerRows={ARROW_PICKER_ROWS + 2}
    footer={focused => <ApprovalProjectedPicker lines={[...rows.map(raw => projectRow(raw, known)), ...(clearSession ? [approvalTemplateLine('{text}', { text: projectApprovalDecisionText(clearSession, known) })] : [])]} labels={labels} active={focused} onSelect={onSelect} onCancel={onCancel} />} />;
}
/** The terminal's own context an approval window names: the project path and the session's permission mode (display only). */
export type ApprovalWindowContext = Readonly<{ project?: string | undefined; home?: string | undefined; mode?: string | undefined }>;
type Scoped = Readonly<{ scopes: readonly StandingScope[]; pattern: string; labels: NonNullable<ApprovalSurfaceLabels['approvalStanding']> }>;
/** The approval window's rows at `now` (T-APPROVAL-WINDOW): nine labelled fields, assurance and scope sentences, the preview, the details. */
export function approvalDecisionCardLines(approval: ApprovalCardPresentation, work: ApprovalSurfaceLabels, preview: string | undefined, standing: Readonly<{ scopes: readonly StandingScope[]; pattern: string }> | null,
  known?: KnownSecretSnapshot, context: ApprovalWindowContext = {}, now = Date.now(), requireVisiblePackageReview = false) {
  const p = (text: string) => projectApprovalDecisionText(text, known), card = work.approvalCard, required = approval.requiredAssurance;
  const packagePreview = approval.packageReview && approval.preview ? p(approval.preview) : null;
  const locale = work.jobs?.locale;
  // Consent to show a result covers only what the person can reach: the text written out whole, or shortened with its full copy named below.
  const resultText = preview ?? approval.preview, unseen = approval.purpose && (!resultText || p(resultText).contentHidden || approval.previewCut && !approval.previewCut.kept);
  // A call to run: its producer sent no text that shows all of it safely, or a field here has none. Its card names no part of the call.
  const call = approval.purpose || approval.plan || approval.packageReview ? null : approvalCallOf(approval), unshown = call !== null && (resultText === ''
    || [resultText, approval.summary, call.target, ...Object.values(approval.call ?? {})].some(value => typeof value === 'string' && p(value).unshown));
  const unavailable = unseen ? work.approvalWindow.result.unavailable : unshown || approval.plan && [resultText, approval.summary].some(value => value !== undefined && p(value).unshown) ? t('terminal.approval.window.unshown', {}, locale) : !approval.packageReview ? undefined : !packagePreview || approval.previewCut
    ? t('terminal.approval.window.reviewIncomplete', {}, locale)
    : packagePreview.unshown || requireVisiblePackageReview && packagePreview.contentHidden ? t('terminal.approval.window.reviewHidden', {}, locale) : undefined;
  const previewText = unshown ? '' : preview === approval.preview && approval.packageReview ? undefined : preview ?? (approval.packageReview ? undefined : approval.preview);
  const assurance = approval.displayAttempt !== null && required === 'turn-bound' ? approvalTemplateLine(t('terminal.approval.background.assurance', {}, work.jobs?.locale), {})
    : required === undefined ? null : required === 'peer-session' ? approvalTemplateLine(card.assurancePeer, {}) : required === 'turn-bound'
    ? approvalTemplateLine(approval.hasDecisionCapability ? card.assuranceTurnHere : card.assuranceTurnElsewhere, {}) : approvalTemplateLine(card.assuranceOther, { level: p(required) });
  const lines = approvalWindowLines({ approvalId: approval.displayId, summary: approval.summary, requester: approval.displayAttempt !== null ? t('terminal.approval.window.onBehalfWorker', { run: shortId(approval.displayRun) }, work.jobs?.locale) : approval.displayRequester, runId: approval.displayRun, taskId: approval.displayTask,
    expiresAt: approval.expiresAt, tool: approval.tool, target: unshown ? '—' : approval.target, preview: previewText, risk: approval.risk, undo: approval.undo, requiredAssurance: required, assuranceLine: assurance,
    standing: unavailable ? null : standing, project: context.project, home: context.home, mode: context.mode, posture: approval.posture, call: unshown ? undefined : approval.call, previewCut: unshown ? undefined : approval.previewCut, config: approval.config, rule: approval.rule, purpose: approval.purpose,
    packagePreview, ...(approval.plan ? { plan: approval.plan } : {}), ...(unavailable && !unseen && !unshown && !approval.previewCut?.kept ? { previewNotice: t('cli.approval.tableDetails', {}, work.jobs?.locale) } : {}) }, work.approvalWindow, now, known);
  return { unavailable, lines: approval.displayAttempt === null ? lines : [...lines, { ...approvalTemplateLine(t('terminal.approval.background.call', {}, work.jobs?.locale),
    { attempt: p(approval.displayAttempt), digest: p(approval.displayArgsDigest ?? '') }), exact: true }] };
}
function useNow(until: number): number {
  const [now, setNow] = useState(() => Date.now());
  const expired = now >= until;
  useEffect(() => {
    if (expired) return undefined;
    const timer = setInterval(() => { setNow(Date.now()); }, SECOND);
    return () => clearInterval(timer);
  }, [expired, until]);
  return now;
}
/**
 * The approval window (T-APPROVAL-WINDOW): it outranks every other window, counts down live, and after expiry decides nothing (the
 * controller and the service refuse it as well). `y`/`s`/`a` only as offered; `n`, Enter and Esc deny; Tab writes a reason.
 */
export function ApprovalDecisionCard({ presentation, work, labels, preview, scoped, pending, context, requireVisiblePackageReview, permit, onDecide, onClose }: { readonly permit?: boolean; readonly presentation: ApprovalCardPresentation; readonly work: ApprovalSurfaceLabels; readonly labels: ApprovalDecisionLabels; readonly preview: string | undefined;
  readonly pending?: boolean; readonly scoped: Scoped | null; readonly requireVisiblePackageReview?: boolean; readonly context?: ApprovalWindowContext; readonly onDecide: (yes: boolean, standing?: StandingScope, reason?: string, lesser?: boolean) => void;
  /** After expiry nothing is decided; n, Enter on No and Esc close the card instead (a card opened by itself must never trap the terminal). */
  readonly onClose?: () => void }) {
  const known = useHumanTextSecrets(), now = useNow(presentation.expiresAt), win = work.approvalWindow, left = presentation.expiresAt - now;
  const { unavailable, lines } = approvalDecisionCardLines(presentation, work, preview, scoped, known, context, now, requireVisiblePackageReview);
  const decide = (yes: boolean, standing?: StandingScope, reason?: string, lesser?: boolean) => {
    if (Date.now() >= presentation.expiresAt) { if (!yes) onClose?.(); return; }
    if (!yes || !unavailable) onDecide(yes, standing, reason, lesser);
  };
  return <DecisionCard title={approvalWindowTitle({ approvalId: presentation.displayId, summary: presentation.summary, requester: presentation.displayRequester, runId: presentation.displayRun,
      taskId: presentation.displayTask, expiresAt: presentation.expiresAt, tool: presentation.tool, config: presentation.config, purpose: presentation.purpose, ...(presentation.plan ? { plan: presentation.plan } : {}) }, win, known)}
    projectedLines={lines} decisionLabels={labels}
    status={[span(left > 0 ? countdownClock(left) : (presentation.purpose ? win.result : win).expired, { role: left > 0 ? 'accent' : 'error' })]} priority={WINDOW_PRIORITY.approval} position={work.window.position} cramped={win.cramped}
    reason={win.reason} prompt={approvalWindowHints(win)} briefPrompt={win.brief} pendingText={work.approvalPending} {...(pending === undefined ? {} : { pending })} scopes={scoped?.scopes ?? []}
    choices={permit ? { ...win.choices, once: win.choices.permit } : win.choices} lesserYes={permit ? win.choices.permitAsk : undefined} {...(unavailable ? { unavailable: { label: t('terminal.approval.window.choice.unavailable', {}, work.jobs?.locale), reason: unavailable } } : {})}
    onDecide={decide} />;
}
type CancellationCardPresentation = Readonly<{ warnings: readonly string[]; displayRun: string; displayScope: string; displayRevision: number; displayPhases: string; cancellationRequested: boolean }>;
export function cancellationCardPresentation(run: RunView, warnings: readonly string[] = []): CancellationCardPresentation {
  const counts = new Map<string, number>(); for (const task of run.tasks) counts.set(task.phase, (counts.get(task.phase) ?? 0) + 1);
  return { warnings, displayRun: run.runId, displayScope: run.scopeId, displayRevision: run.revision, displayPhases: [...counts.entries()].map(([phase, count]) => `${phase}:${count}`).join(' ') || '—', cancellationRequested: run.cancellationRequested };
}
/** Cancellation shares the private Provider boundary; the public card receives no transported strings or Run DTO. */
export function CancellationDecisionCard({ presentation: raw, work, labels, pending, onDecide }: { readonly presentation: CancellationCardPresentation; readonly pending?: boolean; readonly work: ApprovalSurfaceLabels; readonly labels: ApprovalDecisionLabels; readonly onDecide: (yes: boolean) => void }) {
  const known = useHumanTextSecrets(), p = (text: string) => projectApprovalDecisionText(text, known);
  // T2 integration: the phases read as counts in words (L3 card words) and the title carries the short run id; the full id is a detail line.
  const card = work.workerLine.card, phases = card ? formatTaskPhases(raw.displayPhases, card) : raw.displayPhases;
  return <DecisionCard title={approvalTemplateLine(work.cancelTitle, { run: p(shortId(raw.displayRun)) })} projectedLines={[approvalTemplateLine(work.cancelDetail, { revision: p(String(raw.displayRevision)), scope: p(raw.displayScope), phases: p(phases) }),
    ...raw.warnings.map(text => approvalTemplateLine(text, {})),
    ...(raw.cancellationRequested ? [approvalTemplateLine(work.cancelAlreadyRequested, {})] : []), ...(work.cancelIdentity ? [approvalTemplateLine(work.cancelIdentity, { run: p(raw.displayRun) })] : [])]}
    decisionLabels={labels} prompt={work.cancelPrompt} pendingText={work.cancelPending} position={work.window.position} {...(pending === undefined ? {} : { pending })} onDecide={yes => onDecide(yes)} />;
}
/**
 * A generic window of the panel (TS-WINDOW): a confirmation answers `allow` only on a typed `y` (`n`, Enter, Esc deny); an information
 * window closes on Esc, Enter or `q`. Its body passes the same decision projection as every other transported line.
 */
export function PanelWindow({ window: value, labels, pending, position, onAnswer }: { readonly window: PanelWindowPresentation; readonly labels: ApprovalDecisionLabels;
  readonly pending: boolean; readonly position?: string | undefined; readonly onAnswer: (answer: 'allow' | 'deny' | 'close') => void }) {
  const known = useHumanTextSecrets(), lines = value.body.map(text => approvalTemplateLine('{text}', { text: projectApprovalDecisionText(text, known) }));
  const title = approvalTemplateLine('{text}', { text: projectApprovalDecisionText(value.title, known) });
  if (value.confirm) return <DecisionCard title={title} projectedLines={lines} decisionLabels={labels} prompt={value.hints} pendingText={value.hints} pending={pending}
    {...(position ? { position } : {})} onDecide={yes => onAnswer(yes ? 'allow' : 'deny')} />;
  // B5 F10: a result or error window (Enter, q or Esc only close it) is read-only: after a card it never takes the keyboard on its own.
  return <Window title={title.spans} body={decisionWindowLines(lines, labels)} hints={value.hints} position={position ?? '{from}-{to}/{total}'} readOnly
    onInput={(input, key) => { if (key.return || input === 'q') { onAnswer('close'); return true; } return false; }} onClose={() => onAnswer('close')} />;
}
