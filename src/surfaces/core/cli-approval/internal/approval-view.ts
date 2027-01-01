import { HARD_FLOOR_CARD_CELLS, approvalDecisionClass, approvalFacts, approvalPurpose, approvalRecordSchema, approvalSubject, standingDecision, type ApprovalRecord } from '#domain/index.js';
import { runCreateSummaryRequest } from '#engine/index.js';
import { decisionText, shortId, t, terminalSafeText, redactForRecord, type Locale } from '#platform/index.js';
import { formatAgo, formatClock, formatDuration, orderPendingFirst, renderCliTable, safeCell, type CliTableStyle } from '#surfaces/core/cli-human/index.js';
import registry from './approval.json' with { type: 'json' };

/** Bounds of the person's approval list (C-APPROVE registry): pages scanned, rows shown. */
export const APPROVAL_LIST = Object.freeze({ ...registry.list });
const FLOOR_CELLS: readonly string[] = HARD_FLOOR_CARD_CELLS;
/** Who decided, in the terminal's words (the sealed decider class; a legacy record says it is unknown). */
const deciderText = (decider: string | null, locale: Locale) => decider === 'human-tty' ? t('approval.decider.human-tty', {}, locale) : decider === 'ai-policy'
  ? t('approval.decider.ai-policy', {}, locale) : decider === 'system' ? t('approval.decider.system', {}, locale) : t('approval.decider.unknown', {}, locale);

/** Whether the request is waiting for someone now (pending and not past its expiry on the host clock). */
export const isPending = (record: ApprovalRecord, nowMs: number) => record.status === 'pending' && record.request.expiresAt > nowMs;
/** A legacy request (no facts), a hard-floor tool cell (the domain's one list) or an authority effect: the card offers only once / no, never "always". */
export function onHardFloor(record: ApprovalRecord): boolean {
  const risk = approvalFacts(record.request)?.risk;
  return approvalFacts(record.request) === null || risk?.source === 'cell' && FLOOR_CELLS.includes(risk.cell) || risk?.source === 'effect-class' && risk.authority;
}
/** Records the service returned, in the order a person reads them: waiting first, then newest to oldest. Unparseable rows are dropped by the caller's schema. */
export function readableApprovals(page: unknown, nowMs: number): readonly ApprovalRecord[] {
  const rows = Array.isArray(page) ? page.flatMap(row => { const parsed = approvalRecordSchema.safeParse(row); return parsed.success ? [parsed.data] : []; }) : [];
  return orderPendingFirst(rows, { pending: record => isPending(record, nowMs), time: record => record.request.createdAt });
}

/** The bounded sealed summary at full breadth: secrets masked, hidden characters written out. */
const summaryText = (record: ApprovalRecord) => decisionText(record.request.summary, redactForRecord);
const shown = (value: string, crlf = false) => decisionText(value, text => text, { crlf });
/** A file's or a result's line ends are quiet; those of a command are not. */
const quietEnds = (record: ApprovalRecord) => { const subject = approvalSubject(record.request); return subject.kind === 'run-create' || 'purpose' in subject || 'tool' in subject && ['edit_file', 'write_file'].includes(subject.tool); };
/** A call its producer could show in no safe text: the card names no part of it and offers no yes (the service refuses one too). */
export const isUnshown = ({ request }: ApprovalRecord) => request.schemaVersion === 3 && request.subject.kind === 'agent-tool-call' && request.preview?.text === '';
const plannedRequest = (record: ApprovalRecord) => approvalSubject(record.request).kind === 'run-create' ? runCreateSummaryRequest(summaryText(record)) : null;

/** What was asked, in words: the subject kind and its target (display copies only; the summary is the producer's own text). */
export function approvalWhat(record: ApprovalRecord, locale: Locale): string {
  const subject = approvalSubject(record.request), safe = shown;
  if ('purpose' in subject) return subject.purpose === 'declare'
    ? t('cli.approval.what.declare', { operation: `${safe(subject.operation.id)}@${subject.operation.version}`, target: safe(subject.target.id) }, locale)
    : t('cli.approval.what.showResult', { tool: safe(subject.tool), target: safe(subject.resource) }, locale);
  switch (subject.kind) {
    case 'worker-restart': return safe(record.request.summary);
    case 'task': return t('cli.approval.what.task', { run: safe(subject.runId), task: safe(subject.taskId) }, locale);
    case 'run-create': {
      const run = safe(shortId(subject.runId)), planned = plannedRequest(record);
      return planned ? t('cli.approval.what.runCreateTitled', { run, title: planned.title }, locale) : t('cli.approval.what.runCreate', { run }, locale);
    }
    case 'operation': return t('cli.approval.what.operation', { operation: `${safe(subject.operation.id)}@${subject.operation.version}`, target: safe(subject.target.id) }, locale);
    case 'config-change': return subject.action === 'set' ? t('cli.approval.what.configSet', { key: safe(subject.keyPath), layer: subject.layer }, locale)
      : t('cli.approval.what.configUnset', { key: safe(subject.keyPath), layer: subject.layer }, locale);
    default: return t('cli.approval.what.tool', { tool: safe(subject.tool), target: isUnshown(record) ? '—' : safe(subject.resource) }, locale);
  }
}
const actor = (record: ApprovalRecord) => terminalSafeText(`${record.request.requester.issuer}/${record.request.requester.subject}`);
/** The state column: time left while waiting, the decision and how long ago, or expired. */
function approvalState(record: ApprovalRecord, nowMs: number, locale: Locale): string {
  if (isPending(record, nowMs)) return t('cli.approval.state.pending', { left: formatDuration(record.request.expiresAt - nowMs, locale) }, locale);
  if ((record.status === 'pending' || record.status === 'expired') && approvalPurpose(approvalSubject(record.request)) === 'show-result') return t('cli.approval.state.expiredResult', {}, locale);
  if (record.status === 'pending' || record.status === 'expired') return t('cli.approval.state.expired', {}, locale);
  const decision = record.decision!;
  const ago = formatAgo(decision.decidedAt, nowMs, locale);
  return decision.decision === 'allow' ? t('cli.approval.state.allowed', { ago }, locale) : t('cli.approval.state.denied', { ago }, locale);
}

/** A picker row for one waiting approval: what and the request, redacted like a table cell (card option labels are drawn as given). */
/** A5 #16: a worker call's request summary is its machine origin (JSON); the chooser names its Run and task instead. */
export const approvalPickLabel = (record: ApprovalRecord, locale: Locale) => {
  const origin = 'origin' in record.request ? record.request.origin : undefined;
  const detail = origin?.kind === 'worker-tool-call' ? t('cli.approval.pickWorker', { run: origin.identity.runId.replace(/^[0-9a-f]{32,}$/iu, hex => hex.slice(0, 8)), task: origin.identity.taskId }, locale) : summaryText(record);
  return safeCell(plannedRequest(record) ? approvalWhat(record, locale) : `${approvalWhat(record, locale)} · ${detail}`);
};

/** Full inspectable ids and one description per row; detailed summaries remain in inspect and the decision card. */
export function approvalTable(records: readonly ApprovalRecord[], nowMs: number, locale: Locale, style: CliTableStyle): string {
  return renderCliTable([{ header: t('cli.approval.column.id', {}, locale), shrink: false }, { header: t('cli.approval.column.state', {}, locale) },
    { header: t('cli.approval.column.what', {}, locale), shrink: true },
    { header: t('cli.approval.column.requester', {}, locale), shrink: true }],
  records.map(record => [record.request.approvalId, approvalState(record, nowMs, locale), approvalWhat(record, locale), actor(record)]),
  { ...style, width: Math.min(style.width, APPROVAL_LIST.tableWidth) }) + '\n' + t('cli.approval.tableDetails', {}, locale);
}

/** `counts`: the reader's own window marks and counts format characters, so the preview leaves those to it. One record as readable lines (inspect, decide and renew results, and the TTY card body): never a hash or a raw id beyond the approval's own. */
export function approvalLines(record: ApprovalRecord, nowMs: number, locale: Locale, verbose = false, counts = false): readonly string[] {
  const facts = approvalFacts(record.request), unset = t('cli.approval.notDeclared', {}, locale), plan = approvalSubject(record.request).kind === 'run-create';
  const risk = facts?.risk ? (facts.risk.source === 'cell' ? facts.risk.cell : `${facts.risk.effectClass}${facts.risk.authority ? ' · authority' : ''}`) : plan ? t('cli.approval.plan.risk', {}, locale) : unset;
  const undo = facts?.reversibility ? (facts.reversibility.kind === 'compensation' ? `${facts.reversibility.operation.id}@${facts.reversibility.operation.version}`
    : facts.reversibility.kind === 'none' ? t('terminal.approval.window.undo.none', {}, locale) : t('terminal.approval.window.undo.irreversible', {}, locale)) : plan ? t('cli.approval.plan.undo', {}, locale) : unset;
  const planned = plannedRequest(record), what = approvalWhat(record, locale);
  const decision = record.decision, decider = decision ? approvalDecisionClass(decision) : null;
  return Object.freeze([
    t('cli.approval.line.head', { id: terminalSafeText(record.request.approvalId), state: approvalState(record, nowMs, locale) }, locale),
    // A plan's request names the job itself; every other summary line follows in its sealed order (the first can be a warning about other work).
    ...(planned ? [t('cli.approval.line.summary', { summary: what }, locale), ...planned.rest.map(line => `  ${line}`)] : [t('cli.approval.line.what', { what }, locale),
    ...summaryText(record).split('\n').map((line, index) => index === 0 ? t('cli.approval.line.summary', { summary: line }, locale) : `  ${line}`)]),
    ...(isUnshown(record) ? [t('terminal.approval.window.unshown', {}, locale)] : record.request.schemaVersion === 3 && record.request.preview ? (counts ? record.request.preview.text.replace(/\P{Default_Ignorable_Code_Point}+/gu, part => shown(part, quietEnds(record))) : shown(record.request.preview.text, quietEnds(record))).split('\n') : []),
    t('cli.approval.line.requester', { requester: actor(record), scope: terminalSafeText(record.request.scopeId), at: formatClock(record.request.createdAt, locale) }, locale),
    t('cli.approval.line.risk', { risk: terminalSafeText(risk), undo: terminalSafeText(undo) }, locale),
    ...(onHardFloor(record) ? [t('cli.approval.line.floor', {}, locale)] : []),
    ...(decision ? [t('cli.approval.line.decision', { decision: decision.decision === 'allow' ? t('cli.approval.decision.allow', {}, locale) : t('cli.approval.decision.deny', {}, locale),
      decider: standingDecision(decision) ? t('approval.decider.standing-permit', {}, locale) : deciderText(decider, locale), at: formatClock(decision.decidedAt, locale), reason: safeCell(decision.reason) }, locale)] : []),
    ...(verbose ? [t('cli.approval.line.verbose', { revision: record.revision, digest: record.request.actionDigest, policy: terminalSafeText(record.request.policyRevision) }, locale)] : []),
  ]);
}
