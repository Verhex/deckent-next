import { readRunProgressionDiagnostic, runStandReason, runStandSteps } from '#surfaces/core/recovery-text/index.js';
import { isRunIntentResult, type RunPlanningResult, type RunIntentResult, type RunProposalQuery, type RunProposalResult } from '#engine/index.js';
import { advisoryProposalPermissions, approvalSubject, deriveProposalPermissions, isWorkloadPrincipalRef, samePrincipalRef, type ApprovalRecord, type RunProposal } from '#domain/index.js';
import { displayWorkText, getConfigKnownSecrets, isUnconfirmedAdmission, loadConfig, unconfirmedWrite, type KnownSecretSnapshot, type ConfigLoadOptions, currencyAmountText, terminalSafeText, redactForRecord, shortId, t, ErrorRegistry, type Locale, type RuntimeBuildMatch } from '#platform/index.js';
const permissionText = (rows: ReturnType<typeof deriveProposalPermissions>) => terminalSafeText(rows.map(row => `${row.kind}/${row.action}/${row.resourceId}`).join(', ')) || '-';
/** BeUser DR3-02: the configured pool's hold as read for the card (`deckent pool status`'s view); a held pool never refuses the Run, it waits. */
export type PlanningPoolHold = Readonly<{ state: string; poolId: string; hold: Readonly<{ changedBy: Readonly<{ issuer: string; subject: string }>; reason: string | null }> | null }>;
const heldPool = (pool?: PlanningPoolHold | null) => pool?.state === 'held' ? { pool: terminalSafeText(pool.poolId), by: terminalSafeText(pool.hold ? `${pool.hold.changedBy.issuer}/${pool.hold.changedBy.subject}` : '-'),
  reason: terminalSafeText(redactForRecord(pool.hold?.reason ?? '-')) } : null;
/** What the declared limit means for this job, as its own card said: a stop while it runs, an older admission check only, or no API money at all. */
export const budgetNoticeText = (semantics: string | undefined, locale: Locale): string => semantics === 'not-metered' ? t('proposal.budget.notMetered', {}, locale)
  : semantics === 'run-ceiling' ? t('proposal.budget.enforced', {}, locale) : t('proposal.budget.notice', {}, locale);
export function brainProposalLines(result: RunPlanningResult, locale: Locale, pool?: PlanningPoolHold | null): readonly string[] {
  if (isRunIntentResult(result)) return runIntentLines(result, locale);
  const held = heldPool(pool);
  const record = result.proposal, proposal = record.proposal, unrecognised = result.unrecognisedPermissions ?? [];
  // Unrecognised entries get their own advisory line (accept_mark, owner 2026-10-18); every entry appears once.
  const marked = new Set(unrecognised.map(row => JSON.stringify(row))), advisory = advisoryProposalPermissions(proposal.requiredPermissions, proposal.graph).filter(row => !marked.has(JSON.stringify(row)));
  const statuses = { recorded: t('proposal.status.recorded', {}, locale), pending: t('proposal.status.pending', {}, locale),
    accepted: t('proposal.status.accepted', {}, locale), rejected: t('proposal.status.rejected', {}, locale), parked: t('proposal.status.parked', {}, locale) };
  // F2-12: generated ids show their 8-character head in these human lines (`--json` keeps the whole id).
  return [...(result.run ? [held ? t('brain.nextHeld', { run: shortId(result.run.runId), ...held }, locale) : t('brain.sameTurn.admitted', { run: shortId(result.run.runId) }, locale)] : held ? [t('brain.poolHeld', held, locale)] : []),
    t('brain.preview', { run: shortId(proposal.runId), status: statuses[record.status] }, locale),
    t('brain.scope', { scope: proposal.scopeId, actor: proposal.proposer.id }, locale),
    ...proposal.graph.tasks.flatMap(task => [t('brain.task', { id: task.id, kind: task.kind, workClass: task.workClass ?? '-', text: task.workInput?.title ?? task.workInput?.task ?? task.id }, locale),
      ...task.acceptanceCriteria.map(id => t('brain.criterion', { text: proposal.graph.criterionDefinitions.find(row => row.id === id)?.description ?? id }, locale))]),
    ...(result.budgetSemantics === 'not-metered' ? [t('proposal.budget.notMetered', {}, locale)] : [
      t('proposal.budget', { amount: currencyAmountText(proposal.budgetCeiling.limitMinorUnits, proposal.budgetCeiling.currency, locale),
        status: record.binding.admission ? t('proposal.budget.checked', {}, locale) : t('proposal.budget.unchecked', {}, locale) }, locale),
      budgetNoticeText(result.budgetSemantics, locale)]),
    ...workerVersionWarnings(result, locale), ...planningSpendingLines(result, locale),
    // The system derives what admission evaluates; the proposer's own list is shown apart as advisory (live 2026-10-18).
    t('brain.permissions', { permissions: permissionText(deriveProposalPermissions(proposal.graph)) }, locale),
    ...(!advisory.length ? [] : proposal.source.kind === 'model' ? [t('brain.permissions.advisory.model', { permissions: permissionText(advisory) }, locale)]
      : [t('brain.permissions.advisory.human', { permissions: permissionText(advisory) }, locale)]),
    ...(unrecognised.length ? [t('proposal.permissions.unrecognised', { permissions: permissionText(unrecognised) }, locale)] : []),
    ...(record.reason && record.reason !== 'RUN_APPROVAL_REQUIRED' ? [ErrorRegistry.createError(record.reason, { locale, ...(result.reasonParams ? { params: result.reasonParams } : {}) }).message] : []),
    ...(record.approval ? [t('brain.waiting', { id: record.approval.approvalId, expires: new Date(record.approval.expiresAt).toISOString() }, locale), t('brain.revise', {}, locale)] : []),
    ...(proposal.source.kind === 'model' ? [t('brain.contribution', { model: proposal.source.receipt.reference.modelId, invocation: shortId(proposal.source.receipt.invocationId), template: proposal.source.contribution?.template.version ?? '-' }, locale)] : []),
    ...planningMemoryLines(result, locale), ...brainModelLines(result, locale),
  ];
}
/** R9f: the plan approval card's preview — only what the card's own summary (tasks, permissions, budget, decision) does not say. */
export function brainProposalCardLines(result: RunPlanningResult, locale: Locale, pool?: PlanningPoolHold | null,
  sameTurn?: Readonly<{ invocationId: string; chosenBrain: string | null }>): readonly string[] {
  if (isRunIntentResult(result)) return runIntentLines(result, locale);
  const proposal = result.proposal.proposal, held = heldPool(pool);
  const source = proposal.source;
  const safeName = (value: string) => terminalSafeText(redactForRecord(value));
  const chat = sameTurn && source.kind === 'model' && source.receipt.invocationId === sameTurn.invocationId
    && source.contribution?.schemaVersion === 2 && source.contribution.billingAxis === 'subscription';
  const attribution = chat ? [
    t('brain.sameTurn.author', { model: safeName(source.receipt.reference.modelId), provider: safeName(source.receipt.reference.providerId) }, locale),
    ...(sameTurn.chosenBrain ? [t('brain.sameTurn.choice', { model: safeName(sameTurn.chosenBrain) }, locale)] : []),
    t('brain.sameTurn.checks', {}, locale),
    source.contribution.usage ? t('brain.sameTurn.usage', { tokens: source.contribution.usage.totalTokens }, locale) : t('brain.sameTurn.usageUnknown', {}, locale),
  ] : [];
  return [...attribution, ...instructionLines(result, locale), ...(held ? [t('brain.poolHeld', held, locale)] : []), ...proposal.graph.tasks.flatMap(task => task.acceptanceCriteria.map(id => t('brain.criterion', { text: proposal.graph.criterionDefinitions.find(row => row.id === id)?.description ?? id }, locale))),
    ...(!chat ? planningSpendingLines(result, locale) : []), ...brainModelLines(result, locale)];
}
/** Owner 2026-11-06: one information line when a model below the recommended Brain class made the plan (never a refusal). */
const brainModelLines = (result: RunProposalResult, locale: Locale) => result.brainBelowRecommended ? [t('assignment.brain.belowRecommended', {}, locale)] : [];
/** S4B-6: what project memory the planning call used (counts only, never which entries); nothing when memory is off or on a replay. */
export function planningMemoryLines(result: RunProposalResult, locale: Locale): readonly string[] {
  const memory = result.planningMemory;
  if (!memory) return [];
  if (memory.reason) return [{ policy: t('brain.memory.withheld.policy', {}, locale), contests: t('brain.memory.withheld.contests', {}, locale),
    template: t('brain.memory.withheld.template', {}, locale) }[memory.reason]];
  const selected = memory.mode === 'on' ? t('brain.memory.sent', { count: memory.selected }, locale) : t('brain.memory.shadow', { count: memory.selected }, locale);
  return [...(memory.selected ? [selected] : []),
    ...(memory.omitted ? [t('brain.memory.omitted', { count: memory.omitted }, locale)] : []),
    ...(memory.withheld ? [t('brain.memory.withheld.sources', { count: memory.withheld }, locale)] : [])];
}

/** Why the project's worker instruction file was left out of the worker prompts: one wording for `run create` and every plan card. */
export function workerInstructionsWarning(warning: NonNullable<RunProposalResult['instructionsWithheld']>, locale: Locale) {
  const params = { source: warning.source, digest: warning.digest?.slice(0, 12) ?? '-' };
  if (warning.reason === 'absent') return t('run.warning.WORKER_INSTRUCTIONS_WITHHELD.absent', params, locale);
  if (warning.reason === 'untrusted') return t('run.warning.WORKER_INSTRUCTIONS_WITHHELD.untrusted', params, locale);
  return warning.reason === 'unsafe' ? t('run.warning.WORKER_INSTRUCTIONS_WITHHELD.unsafe', params, locale) : t('run.warning.WORKER_INSTRUCTIONS_WITHHELD.unreadable', params, locale);
}
const instructionLines = (result: RunProposalResult, locale: Locale) => result.instructionsWithheld ? [workerInstructionsWarning(result.instructionsWithheld, locale)] : [];

/** Shared optional Brain-call observation for every proposal summary; worker spend stays separate. */
export const workerVersionWarnings = (result: RunProposalResult, locale: Locale) => [...(result.recorded ?? []).map(row =>
  t('run.warning.WORKER_CLI_VERSION_RECORDED', { taskId: row.taskId, cliVersion: row.cliVersion ?? '-' }, locale)), ...instructionLines(result, locale)];
export function planningSpendingLines(result: RunProposalResult, locale: Locale): readonly string[] {
  const source = result.proposal.proposal.source;
  if (source.kind !== 'model') return [];
  const spending = result.planningSpending, unknown = t('proposal.planning.unknown', {}, locale);
  const classes = { metered: t('proposal.planning.metered', {}, locale), 'not-metered': t('proposal.planning.notMetered', {}, locale), unknown };
  const evidence = { 'measured-tariff-upper-bound': t('proposal.planning.measured-tariff-upper-bound', {}, locale), 'measured-tariff': t('proposal.planning.measured-tariff', {}, locale), 'provider-reported': t('proposal.planning.provider-reported', {}, locale),
    'settled-local': t('proposal.planning.settled-local', {}, locale), 'plan-usage': t('proposal.planning.plan-usage', {}, locale), held: t('proposal.planning.held', {}, locale), unknown };
  const axis = spending?.billingAxis;
  if (axis === 'subscription') return [t('proposal.planning.subscription', { model: terminalSafeText(redactForRecord(`${source.receipt.reference.providerId}/${source.receipt.reference.modelId}`)),
    evidence: evidence[spending?.evidence ?? 'unknown'] }, locale)];
  return [...(axis ? [t('billing.axis', { axis: { subscription: t('billing.subscription', {}, locale), local: t('billing.local', {}, locale), metered: t('billing.metered', {}, locale) }[axis] }, locale)] : []), t('proposal.planning', { model: terminalSafeText(redactForRecord(`${source.receipt.reference.providerId}/${source.receipt.reference.modelId}`)),
    class: classes[spending?.class ?? 'unknown'],
    cost: spending?.amountMinorUnits != null && spending.currency ? `≈${currencyAmountText(spending.amountMinorUnits, spending.currency, locale)}` : unknown,
    evidence: evidence[spending?.evidence ?? 'unknown'] }, locale)];
}

/** Intent states never masquerade as a planned graph, a Run, a grant or a settled unknown start. */
export function runIntentLines(result: RunIntentResult, locale: Locale): readonly string[] {
  const intent = result.intent, states = { parked: t('onboarding.parked.status.parked', {}, locale), released: t('onboarding.parked.status.released', {}, locale),
    starting: t('onboarding.parked.status.starting', {}, locale), cancelled: t('onboarding.parked.status.cancelled', {}, locale) };
  return [t('onboarding.parked.state', { state: states[intent.status], command: intent.command.commandId }, locale),
    ...(intent.status === 'cancelled' ? [t('onboarding.parked.cancelled', {}, locale)] : intent.status === 'released'
      ? [t('onboarding.parked.released', {}, locale)] : [ErrorRegistry.createError(intent.fact.reason, { locale, params: intent.fact.params }).message])];
}

/** Display only. Require an authorised read of this exact pending human proposal and its sealed first title. */
export async function pendingWorkTitle(record: ApprovalRecord, title: string, ports: ApprovedWorkPorts | undefined, root: string, options: ConfigLoadOptions) {
  const { request } = record, subject = approvalSubject(request);
  if (!ports?.inspectRunProposal || subject.kind !== 'run-create' || record.status !== 'pending') return null;
  const stored = await ports.inspectRunProposal(root, { schemaVersion: 1, scopeId: request.scopeId, runId: subject.runId, commandId: subject.commandId }, options).catch(() => null);
  if (!stored || isRunIntentResult(stored)) return null;
  const { proposal, approval, status } = stored.proposal, task = proposal.graph.tasks[0]?.workInput, raw = task?.title ?? task?.task;
  if (status !== 'pending' || approval?.approvalId !== request.approvalId || approval.decisionRecordId !== subject.decisionRecordId
    || proposal.source.kind !== 'human' || proposal.scopeId !== request.scopeId || proposal.runId !== subject.runId || proposal.commandId !== subject.commandId
    || !samePrincipalRef(proposal.proposer, request.requester) || !raw || raw !== terminalSafeText(raw) || /[\r\n]/u.test(raw)
    || displayWorkText(raw) !== raw || redactForRecord(raw).replace(/\s+/gu, ' ').trim() !== title) return null;
  return raw.replace(/\s+/gu, ' ').trim();
}
/** The two existing Run-proposal operations a surface needs to carry an approved start through. */
export interface ApprovedWorkPorts {
  readonly proposeRun?: (root: string, proposal: RunProposal, options: ConfigLoadOptions) => Promise<RunProposalResult>;
  readonly inspectRunProposal?: (root: string, query: RunProposalQuery, options: ConfigLoadOptions) => Promise<RunPlanningResult | null>;
  /** The configured pool's hold, so a job that waits for it is not called started; absent or unreadable: nothing is said about the pool. */
  readonly inspectPoolHold?: ((root: string, query: { schemaVersion: 1; scopeId: string }, options: ConfigLoadOptions) => Promise<PlanningPoolHold>) | undefined;
  /** The plan card's own permission check for the accepted job of an AI requester, and the service's current reading of that Run; absent or unreadable: only
   * the acceptance is said. */
  readonly inspectRequesterExecution?: ((root: string, job: Readonly<{ scopeId: string; runId: string; requester: ApprovalRecord['request']['requester'] }>, options: ConfigLoadOptions) => Promise<'missing' | 'restricted' | null | undefined>) | undefined;
  /** Whose build the running service is of: one of another build may only have recorded the yes, and the renewed service takes no start from it. */
  readonly inspectServiceBuild?: ((root: string, options: ConfigLoadOptions) => Promise<RuntimeBuildMatch | 'stopped'>) | undefined;
  readonly inspectRun?: ((root: string, query: { schemaVersion: 1; scopeId: string; runId: string }, options: ConfigLoadOptions) => Promise<Readonly<{ run: RunProposalResult['run']; progression?: unknown }>>) | undefined;
}
/** What the person reads after the yes, and the started Run its surface follows from here on. */
export type ApprovedWorkStart = Readonly<{ text: string; run?: NonNullable<RunProposalResult['run']> }>;
const approvedStart = (record: ApprovalRecord) => {
  const subject = approvalSubject(record.request);
  return subject.kind === 'run-create' && record.decision?.decision === 'allow' ? subject : null;
};
const safeText = (text: string, known: KnownSecretSnapshot) => redactForRecord(terminalSafeText(redactForRecord(text, known)), known);
/** The command id a person can use again: the exact id, or, when any part of it is hidden, the advice to use the original (a changed id names another job).
 * Null secrets: the configuration could not be read, so the id is not shown. */
export function reusableCommandText(id: string, known: KnownSecretSnapshot | null, locale: Locale): string {
  return known && safeText(id, known) === id ? t('cli.do.command', { command: id }, locale) : t('cli.do.commandHidden', {}, locale);
}
/** How an approved job that has not started is started: its requester sends it again. An AI requester's approval counts only in the service session that recorded it. */
function approvedWorkNext(record: ApprovalRecord, commandId: string, locale: Locale, known: KnownSecretSnapshot | null): string {
  return [t('approval.start.sameCommand', {}, locale), reusableCommandText(commandId, known, locale), ...(isWorkloadPrincipalRef(record.request.requester) ? [t('approval.start.restarted', {}, locale)] : [])].join(' ');
}
const refusedStart = (reason: string, next: string, locale: Locale): ApprovedWorkStart => ({ text: `${t('approval.start.refused', { reason }, locale)}\n${next}` });
/** Accepted is not started: a job an AI asked for runs under that AI's own permissions, and the plan card's check says what is missing; null when nothing is known to be. */
async function missingExecution(record: ApprovalRecord, runId: string, ports: ApprovedWorkPorts, root: string, options: ConfigLoadOptions, locale: Locale): Promise<string | null> {
  const { requester, scopeId } = record.request;
  if (!isWorkloadPrincipalRef(requester)) return null;
  const gap = await ports.inspectRequesterExecution?.(root, { scopeId, runId, requester }, options).catch(() => undefined);
  return gap ? [t('approval.start.noPermission', {}, locale), ...(gap === 'missing' ? [t('run.progression.stalledGrant', { scope: scopeId }, locale), t('run.progression.stalledNext', { scope: scopeId, run: runId }, locale)]
    : [t('run.progression.adminReview', {}, locale)])].join('\n') : null;
}
/** Whether an AI's accepted job goes on, by the service's own reading of the Run; null when it does. That reading does not count a held pool, so a waiting
 * job counts as started only when the pool was read too (`poolRead`). */
async function acceptedStand(record: ApprovalRecord, runId: string, poolRead: boolean, ports: ApprovedWorkPorts, root: string, options: ConfigLoadOptions, locale: Locale): Promise<string | null> {
  const { requester, scopeId } = record.request, query = { schemaVersion: 1 as const, scopeId, runId };
  if (!isWorkloadPrincipalRef(requester)) return null;
  // The service moves the Run while it is read: a reading of an older revision is taken again, a few times.
  for (let left = 3; left > 0; left--) {
    const { run, progression } = await ports.inspectRun?.(root, query, options).catch(() => null) ?? { run: null };
    if (!run) break;
    if (run.tasks.some(task => task.phase !== 'pending')) return null;
    const value = readRunProgressionDiagnostic(run, progression), observed = { ...run, progression: value };
    if (run.pool?.waiting.some(row => row.reason.code === 'pool-held')) return t('approval.start.stands', { reason: t('monitor.blocker.poolHeld', {}, locale) }, locale);
    if (value?.state === 'eligible') { if (poolRead) return null; break; }
    if (value && value.state !== 'unknown') return [t('approval.start.stands', { reason: runStandReason(observed, locale) }, locale), ...runStandSteps(observed, locale)].join('\n');
    if (value && value.reason !== 'RUN_STORE_CONFLICT') break;
  }
  return t('approval.start.accepted', { scope: scopeId, run: runId }, locale);
}
const notYet = (next: string, locale: Locale) => `${t('approval.start.notYet', {}, locale)} ${next}`;
/** An AI's approved job that nothing started. After a service of another build only a new request with its own card starts it, so the same command id is not offered. */
async function notStarted(record: ApprovalRecord, runId: string, next: string, ports: ApprovedWorkPorts, root: string, options: ConfigLoadOptions, locale: Locale): Promise<string> {
  const build = isWorkloadPrincipalRef(record.request.requester) ? await ports.inspectServiceBuild?.(root, options).catch(() => undefined) : undefined;
  return build === 'other' || build === 'unknown' ? t('approval.start.otherBuild', { scope: record.request.scopeId, run: runId }, locale) : notYet(next, locale);
}
/** The one wording of a stored proposal's outcome after its approval, whoever sent it. */
async function approvedOutcome(record: ApprovalRecord, result: RunProposalResult, sent: boolean, next: string, ports: ApprovedWorkPorts, root: string, options: ConfigLoadOptions, locale: Locale): Promise<ApprovedWorkStart> {
  const { status, reason, approval, proposal: { scopeId, runId } } = result.proposal;
  if (status === 'accepted') {
    const run = result.run ? { run: result.run } : {}, missing = await missingExecution(record, runId, ports, root, options, locale);
    if (missing) return { text: missing, ...run };
    const pool = await ports.inspectPoolHold?.(root, { schemaVersion: 1, scopeId }, options).catch(() => null), held = heldPool(pool);
    if (held) return { text: t('brain.nextHeld', { run: shortId(runId), ...held }, locale), ...run };
    return { text: await acceptedStand(record, runId, Boolean(pool), ports, root, options, locale) ?? t('approval.start.started', { scope: scopeId, run: runId }, locale), ...run };
  }
  const same = approval?.approvalId === record.request.approvalId;
  if (approval) return same && !sent ? { text: await notStarted(record, runId, next, ports, root, options, locale) }
    : refusedStart(t('proposal.approval', { id: approval.approvalId, expiry: new Date(approval.expiresAt).toISOString() }, locale), same ? next : t('approval.start.newCard', {}, locale), locale);
  const text = reason ? ErrorRegistry.createError(reason, { locale, ...(result.reasonParams ? { params: result.reasonParams } : {}) }).message : status;
  return refusedStart(text, status === 'rejected' ? t('proposal.next.rejected', {}, locale) : status === 'parked' ? t('proposal.next.parked', {}, locale) : next, locale);
}
/**
 * What became of the job after its approval. The service starts an AI requester's stored proposal before it answers the decision, so this only reads that
 * proposal. When the person who said yes is the requester, `send` makes their own surface send the stored proposal, as `/do` does after its card: same
 * principal, same command id, every admission check runs again. Null when the record is no approved start.
 */
async function approvedWork(send: boolean, record: ApprovalRecord, ports: ApprovedWorkPorts, root: string, options: ConfigLoadOptions, locale: Locale): Promise<ApprovedWorkStart | null> {
  const start = approvedStart(record);
  if (!start) return null;
  // The decision is already recorded: a configuration that cannot be read hides the texts below, it never fails the answer.
  const known = await loadConfig(root, { ...options, heal: false }).then(getConfigKnownSecrets, () => null), next = approvedWorkNext(record, start.commandId, locale, known);
  const own = samePrincipalRef(record.decision!.actor, record.request.requester);
  if (!ports.inspectRunProposal || own && !ports.proposeRun) return { text: notYet(next, locale) };
  let sent = false;
  try {
    const stored = await ports.inspectRunProposal(root, { schemaVersion: 1, scopeId: record.request.scopeId, runId: start.runId, commandId: start.commandId }, options);
    if (!stored || isRunIntentResult(stored)) return { text: notYet(next, locale) };
    if (!own || !send) return await approvedOutcome(record, stored, false, next, ports, root, options, locale);
    sent = true;
    return await approvedOutcome(record, await ports.proposeRun!(root, stored.proposal.proposal, options), true, next, ports, root, options, locale);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (!own) return { text: t('approval.start.unread', { scope: record.request.scopeId, run: start.runId }, locale) };
    if (sent && (unconfirmedWrite(error) || typeof code === 'string' && isUnconfirmedAdmission(code))) return { text: `${t('error.RUN_PROPOSAL_OUTCOME_UNKNOWN', {}, locale)} ${reusableCommandText(start.commandId, known, locale)}` };
    const reason = ErrorRegistry.describe(error, locale)?.message ?? (error instanceof Error ? error.message : String(error)); // in the person's language, whichever one the error was made in
    return refusedStart(known ? safeText(reason, known) : typeof code === 'string' ? terminalSafeText(redactForRecord(code)) : '', next, locale);
  }
}
type ApprovedWorkArgs = [record: ApprovalRecord, ports: ApprovedWorkPorts, root: string, options: ConfigLoadOptions, locale: Locale];
/** After a person's yes on a card: their own job is sent from here, anyone else's is read. */
export const startApprovedWork = (...args: ApprovedWorkArgs) => approvedWork(true, ...args);
/** The same words without sending anything (`approval decide --input`). */
export const readApprovedWork = (...args: ApprovedWorkArgs) => approvedWork(false, ...args);
