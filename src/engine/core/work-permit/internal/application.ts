import { auditEventVersion, AUDIT_EVENT_SCHEMA_VERSION, AuditError, encodeCommandProjection, evaluatePolicy, isAiPrincipal, TargetQueueError, queueApprover, queueTicketDeadline, queueRequeueBound, queueRequeueCause, queueTerminal, readRunHold, sameAttemptIdentity, standingDecision, type AttemptIdentity, type ApprovalRecord, type AuditEvent, type Policy, type RunSnapshot,
  type TargetQueueRecord, type VerifiedPrincipal, type WorkClassRegistry } from '#domain/index.js';
import { ErrorRegistry, sha256, type IntegrityAuthority } from '#platform/index.js';
import { AUDIT_PAGE_MAX, partDismissal, type AuditApplication } from '#engine/core/audit/index.js';
import { DELIVERY_RISK_DATA, AUTONOMY_RULE, autonomyFacts, autonomyRuleDigest, deliverySummaryDigest, evaluateAutonomy, type DeliverySummary } from '#engine/core/delivery-summary/index.js';
import { sensitivity, sensitivePaths } from '#engine/core/permit-card/index.js';
import { insideFolders, loadStartPermit, standingRuleDigest, startPermitWithdrawn } from './start-permit.js';
import { neededClasses, patchPredecessors, permitClassesCovered, permitRiskData, readWorkPermitGrant, type WorkPermitGrant, type WorkPermitLimits } from './permit.js';

/** Why a delivery asks its person instead of moving under the permit. `refused` = the person was asked about this part or set it aside; `predecessor` = a part whose change it
 * carries is not on the target; `returns` = a part delivered before it had put its change back; `ended` = its ticket stopped, or never came, and the service will not try again by itself; `sensitive` = the patch touches a place that always asks; `scope` = it changes a file outside the places the plan named;
 * `restored` = the permit is from before a restore from a backup, or from a version that did not tie it to this installation's epoch; `limit` = the standing limit the job started under does not include this delivery; `ask-each` = on the plan card the person chose to be asked at each delivery; `rule` = another unmet `autonomy@1` condition; `unreadable` = a fact could not be read. */
export const WORK_PERMIT_HOLD_REASONS = ['no-permit', 'grant-invalid', 'limit', 'restored', 'off', 'target', 'withdrawn', 'ask-each', 'expired', 'policy', 'job-stopped', 'task', 'refused', 'ended', 'predecessor', 'returns', 'rule-changed', 'rule', 'merge-verification', 'size', 'scope', 'sensitive', 'unreadable'] as const;
export type WorkPermitHoldReason = typeof WORK_PERMIT_HOLD_REASONS[number];
type Withdrawal = Extract<AuditEvent['subject'], { kind: 'work-permit-withdrawn' }>;
type Refusal = Extract<AuditEvent['subject'], { kind: 'work-permit-refused' }>;
type Decision = Extract<AuditEvent['subject'], { kind: 'work-permit-decision' }>;
/** Read again at every check, never cached: the classes the setting covers (none = off), the target's registration and protection, and the policy as they are now. */
export type WorkPermitConditions = Readonly<{ verificationConfigured?: boolean; validityMs?: number | undefined; workClasses: readonly string[]; /** Places this installation added to the shipped always-ask list. */ alwaysAskPaths: readonly string[];
  registry?: WorkClassRegistry | undefined; /** Null = no part may be delivered. */ limits: WorkPermitLimits | null; targetAllowed(ref: string): boolean; policy: Policy; /** The installation's permit epoch; null = none can be read, so no permit works. */ permitEpoch: string | null }>;
export interface WorkPermitPorts {
  readonly noticeLimit?: number;
  readonly integrity: IntegrityAuthority; readonly audit: AuditApplication;
  now(): number;
  conditions(): Promise<WorkPermitConditions>;
  loadRun(scopeId: string, runId: string): Promise<RunSnapshot | null>;
  loadApproval(scopeId: string, approvalId: string): ApprovalRecord | null;
  /** Whether this person may see the Run: one they may not answers like one that is not there. */
  visible(run: Readonly<{ scopeId: string; runId: string }>, principal: VerifiedPrincipal): Promise<boolean>;
  /** How often the service itself submits a stopped ticket again (`queueRequeueBound`). */ readonly requeueMax: number; readonly revalidations?: number;
  /** Every ticket of this Run; it throws when it cannot return all of them. */
  tickets(scopeId: string, runId: string): readonly TargetQueueRecord[];
  /** `undoneByDelivered` of this part; it throws when that cannot be read. */
  undone(part: Ahead): Promise<Exclude<CarriedRefusals, 'unknown'>>;
  /** The delivery summary under the grantor's own read authority (never the shadow's system read), with every path the patch changes on its candidate's base, the size of that
   * changed text, and whether what it was built on is really there. */
  summarize(record: TargetQueueRecord): Promise<Readonly<{ summary: DeliverySummary; changedPaths: readonly string[]; changedBytes: number; startsProven: boolean; merge?: { readonly verificationConfigured: boolean } }> | null>;
}
type Ahead = Readonly<{ scopeId: string; runId: string; taskId: string }>;
type PartAnswer = Readonly<{ state: 'published' }> | Readonly<{ state: 'asked'; reason: WorkPermitHoldReason | null; commandId: string | null; after?: Ahead; carries?: CarriedRefusals }> | Readonly<{ state: 'delivering' | 'delivered'; after?: Ahead }> | Readonly<{ state: 'declined'; dropped: boolean }>;
/** The same shape the delivery protocol carries (`carriedRefusalsSchema`). */
type CarriedRefusals = 'unknown' | readonly Readonly<{ taskId: string; how: 'declined' | 'set-aside' | 'undone' }>[];
/** One delivery that stands still until its person answers. `commandId` null: the part is ready and the service makes no ticket for it, and `reason` says why. */
type WaitingPart = Ahead & Readonly<{ batch?: string; commandId: string | null; reason: WorkPermitHoldReason | 'order-done' | 'order-failed' | 'order-timeout' | 'order-expired' | 'order-held' | null }>;
type Person = Readonly<{ id: string; issuer: string; subject: string }>;
const sentenceKey = (id: string, used = false) => sha256(encodeCommandProjection('delivery-sentence:1', { id, used }));
const holdSentence = (reason: WorkPermitHoldReason | 'work-class' | 'declined'): never => { throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason } }); };
const samePerson = (a: Person, b: Person) => a.id === b.id && a.issuer === b.issuer && a.subject === b.subject;
/** With these the service makes no ticket for the job, and nothing but its person's answer changes that. */
const NO_TICKET: readonly WorkPermitHoldReason[] = ['limit', 'withdrawn', 'ask-each', 'expired', 'restored'], /** These pass by themselves, or nothing is known. */ PASSING: readonly WorkPermitHoldReason[] = ['job-stopped', 'unreadable'];
type PartQueue = Readonly<{ shown?: { commandId?: string; bind(identity: AttemptIdentity, ticket?: TargetQueueRecord): Promise<() => Promise<void>> }; /** The queue key of the target a delivery goes to now; null = not known. */ target(): Promise<string | null>; front(record: TargetQueueRecord): Promise<TargetQueueRecord | undefined>; drop(record: TargetQueueRecord): Promise<'dropped' | 'none' | 'started'>; reattempt(record: TargetQueueRecord): Promise<Readonly<{ state: string; runId?: string | undefined; commandId?: string | undefined }> | undefined>; preparing(): boolean }>;
const acceptedAttempt = (run: RunSnapshot, taskId: string) => run.bindings.filter(row => row.identity.taskId === taskId && row.observedKind === 'exited').at(-1)?.identity;
const BEFORE_EFFECT = ['queued', 'revalidating', 'verifying', 'awaiting-confirmation'], IN_EFFECT = ['publishing', 'adopting', 'reconciling'];
const stoppedByItself = (record: TargetQueueRecord) => !!record.request.delegation && queueRequeueCause(record) !== null;
const adopted = (record: TargetQueueRecord) => record.outcome === 'adopted' || record.outcome === 're-prepared+adopted';
const decisionId = (scopeId: string, commandId: string, revision: number) => `permit-decision:${sha256(encodeCommandProjection('work-permit-decision:1', { scopeId, commandId, revision }))}`;
const withdrawalId = (scopeId: string, runId: string) => `permit-withdrawn:${sha256(encodeCommandProjection('work-permit-withdrawn:1', { scopeId, runId }))}`;
/** One append-only record per job answers "is it withdrawn"; an unverifiable audit is a failure, never "not withdrawn". */
export const workPermitWithdrawn = (audit: AuditApplication, scopeId: string, runId: string): boolean => audit.load(scopeId, withdrawalId(scopeId, runId)) !== null;
type PersonAct = Readonly<{ scopeId: string; runId: string; principal: VerifiedPrincipal; policyRevision: string; atMs: number }>;
/** One append-only record per fact: it only narrows, so no policy grant is needed; an AI principal is refused. Repeating it changes nothing. */
function recordOnce(audit: AuditApplication, eventId: string, input: PersonAct, subject: Withdrawal | Refusal): void {
  if (isAiPrincipal(input.principal)) throw ErrorRegistry.createError('POLICY_DENIED');
  if (audit.load(input.scopeId, eventId)) return;
  try {
    audit.record({ schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId, scopeId: input.scopeId, principal: { issuer: input.principal.issuer, subject: input.principal.subject },
      policyRevision: input.policyRevision, atMs: input.atMs, subject });
  } catch (error) {
    // Two at once: the first committed record is the answer.
    if (!(error instanceof AuditError) || error.code !== 'AUDIT_CONFLICT' || !audit.load(input.scopeId, eventId)) throw error;
  }
}
/** A person takes a job's permit back. */
export const withdrawWorkPermit = (audit: AuditApplication, input: PersonAct): void =>
  recordOnce(audit, withdrawalId(input.scopeId, input.runId), input, { kind: 'work-permit-withdrawn', runId: input.runId });
type RefusalCause = Refusal['cause'];
const refusalId = (scopeId: string, runId: string, taskId: string, cause: RefusalCause) => `permit-refused:${sha256(encodeCommandProjection('work-permit-refused:1', { scopeId, runId, taskId, cause }))}`;
/** The part has left the permit for good: its person was asked about it on a delivery card (`asked`, written before the card is shown; a queue
 * card names its ticket), said no on it, or set its result aside. Bound to the Run and Task, never to a ticket or an Attempt, and never undone. */
export const refuseWorkPermitPart = (audit: AuditApplication, input: PersonAct & Readonly<{ taskId: string }> & (Readonly<{ cause: 'asked' | 'declined'; commandId?: string }> | Readonly<{ cause: 'set-aside'; commandId?: never }>)): void =>
  recordOnce(audit, refusalId(input.scopeId, input.runId, input.taskId, input.cause), input, { kind: 'work-permit-refused', runId: input.runId, taskId: input.taskId, cause: input.cause, ...(input.commandId ? { commandId: input.commandId } : {}) });
/** The part is set aside now; brought back, it is not. Only a part of a job with a permit has this record. */
function partSetAside(audit: AuditApplication, { scopeId, runId, taskId }: Ahead): number | null {
  return audit.load(scopeId, refusalId(scopeId, runId, taskId, 'set-aside')) ? partDismissal(audit, { scopeId, runId, taskId }) : null;
}
/** The person's explicit no to a part, kept apart from the question alone. Setting a part aside is its own fact and can be undone, so it leaves no `declined`. */
export function declineWorkPermitPart(audit: AuditApplication, input: PersonAct & Readonly<{ taskId: string; commandId?: string }>): void {
  refuseWorkPermitPart(audit, { ...input, cause: 'asked' });
  if (partSetAside(audit, input) === null) refuseWorkPermitPart(audit, { ...input, cause: 'declined' });
}
/** Owner decision 12: the refused parts whose change this part's patch carries, unless they were delivered after all. A record that cannot be read is said, never passed over. */
function carriedRefusals(audit: AuditApplication, run: RunSnapshot, taskId: string, tickets: () => readonly TargetQueueRecord[]): CarriedRefusals | null {
  const wanted = patchPredecessors(run.graph, taskId), { scopeId, runId } = run.identity; if (!wanted.length) return null;
  try {
    const rows = tickets(), found = wanted.flatMap((part): Exclude<CarriedRefusals, 'unknown'> => {
      const last = rows.filter(row => row.request.identity.taskId === part).sort((a, b) => a.ordinal - b.ordinal).at(-1);
      if (last && last.request.operation !== 'rollback' && last.state === 'settled' && adopted(last)) return [];
      if (partSetAside(audit, { scopeId, runId, taskId: part }) !== null) return [{ taskId: part, how: 'set-aside' }];
      return audit.load(scopeId, refusalId(scopeId, runId, part, 'declined')) ? [{ taskId: part, how: 'declined' }] : [];
    });
    return found.length ? found : null;
  } catch { return 'unknown'; }
}
/** What the card of a part says before its yes: the refused parts it carries (a job with a permit) and the parts delivered before it that had put its change back (any job). */
export async function carriedParts(audit: () => AuditApplication, run: RunSnapshot, taskId: string, tickets: () => readonly TargetQueueRecord[], undone: WorkPermitPorts['undone']): Promise<CarriedRefusals | null> {
  const refused = run.proposal?.permit ? carriedRefusals(audit(), run, taskId, tickets) : null; if (refused === 'unknown') return refused;
  try { const found = [...refused ?? [], ...await undone({ scopeId: run.identity.scopeId, runId: run.identity.runId, taskId })]; return found.length ? found : null; } catch { return 'unknown'; }
}
/** SEC-008: whether the system delivered this ticket under the permit: its decision is sealed and its person was never asked about this ticket. After the first
 * question about a part no decision is sealed for it, so only the first asked ticket can hold both: a move that stopped before its effect, then the person's yes.
 * A question outside the queue names no ticket and could be about this one: then nothing is claimed. */
export function deliveredUnderPermit(audit: AuditApplication, record: TargetQueueRecord): boolean {
  const { identity: { scopeId, runId, taskId }, commandId, delegation } = record.request;
  if (!delegation || record.state !== 'settled' || !adopted(record)) return false;
  let sealed = false; for (let revision = record.revision; revision >= 0 && !sealed; revision--) sealed = audit.load(scopeId, decisionId(scopeId, commandId, revision)) !== null;
  if (!sealed) return false;
  const asked = audit.load(scopeId, refusalId(scopeId, runId, taskId, 'asked'))?.event.subject as Refusal | undefined;
  return !asked || (asked.commandId !== undefined && asked.commandId !== commandId);
}

/** The one place that decides whether a delivery moves under a job's permit. Anything unmet or unreadable holds, and the existing card asks. */
export class WorkPermitApplication {
  constructor(private readonly ports: WorkPermitPorts) {}
  /** The sealed grant of a Run, whether or not it is still usable (a queued ticket stays valid for the person's own card). */
  grant(run: RunSnapshot): WorkPermitGrant | null { try { const read = this.read(run); return read === 'limit' ? null : read; } catch { return null; } }
  private read(run: RunSnapshot): ReturnType<typeof readWorkPermitGrant> {
    const reference = run.authority?.approval;
    return run.proposal?.permit && reference ? readWorkPermitGrant(run, this.ports.loadApproval(run.identity.scopeId, reference.approvalId), this.ports.integrity, (scopeId, permitId) => loadStartPermit(this.ports.audit, scopeId, permitId)) : null;
  }
  /** The grant while it may still be used by `principal`: the grantor, setting on, target allowed, not stopped, on hold, withdrawn, expired or narrowed by policy. */
  async active(run: RunSnapshot, principal: VerifiedPrincipal): Promise<WorkPermitGrant | WorkPermitHoldReason> {
    if (!run.proposal?.permit) return 'no-permit';
    const grant = this.read(run), { scopeId, runId } = run.identity;
    // `limit` comes from the verified approval, which names who drew it; anyone else learns nothing.
    const drawer = grant === 'limit' ? standingDecision(this.ports.loadApproval(scopeId, run.authority!.approval!.approvalId)?.decision)?.grantedBy : undefined;
    if (drawer && !isAiPrincipal(principal) && samePerson(drawer, principal)) return 'limit';
    if (!grant || grant === 'limit' || isAiPrincipal(principal) || principal.id !== grant.grantedBy.id || principal.issuer !== grant.grantedBy.issuer || principal.subject !== grant.grantedBy.subject) return 'grant-invalid';
    const now = await this.ports.conditions();
    // The sealed classes bound the permit; a later setting or registry can only narrow it (owner 375).
    if (!permitClassesCovered(grant.permit, run.graph, now)) return 'off';
    if (!now.targetAllowed(grant.permit.target.id)) return 'target';
    if (run.cancelRequested || readRunHold(run.state)) return 'job-stopped';
    const { standing } = grant;
    // After the stop: a stopped or held job asks its person nothing, whichever permits have ended.
    if (!now.permitEpoch || grant.permit.epoch !== now.permitEpoch || standing && standing.epoch !== now.permitEpoch) return 'restored';
    const withdrawn = this.ports.audit.load(scopeId, withdrawalId(scopeId, runId));
    // The plan card's "ask me at each delivery" is sealed before the start itself is decided; a later one took the permit back.
    if (withdrawn) return withdrawn.event.atMs <= (this.ports.loadApproval(scopeId, grant.approvalId)?.decision?.decidedAt ?? -1) ? 'ask-each' : 'withdrawn';
    if (standing && startPermitWithdrawn(this.ports.audit, standing)) return 'withdrawn';
    if (this.ports.now() >= Math.min(grant.permit.expiresAt, standing?.endsAt ?? Infinity)) return 'expired';
    if (standing && standing.delivery?.ruleDigest !== standingRuleDigest(standing.delivery?.workClasses ?? [], now.alwaysAskPaths)) return 'rule-changed';
    // No rule at all is the default: the permit itself is the person's answer. Any matching deny, restriction or require-approval asks, on the job or on the limit it started under.
    return [runId, ...(standing ? [standing.permitId] : [])].every(id => { const verdict = evaluatePolicy(now.policy, { principal, scopeId, action: 'use', resource: { kind: 'work-permit', id } });
      return verdict.decision === 'allow' || verdict.reason === 'NO_GRANT'; }) ? grant : 'policy';
  }
  /** `active` for one part: covered, its person was neither asked about it nor set it aside, and its size bounds and rule are still this installation's. */
  async covers(run: RunSnapshot, taskId: string, principal: VerifiedPrincipal): Promise<WorkPermitGrant | WorkPermitHoldReason> {
    const grant = await this.active(run, principal), { scopeId, runId } = run.identity;
    if (typeof grant === 'string') return grant;
    const { permit } = grant, { limits, alwaysAskPaths } = await this.ports.conditions();
    if (!permit.tasks.includes(taskId)) return 'task';
    if ((['asked', 'set-aside'] as const).some(cause => this.ports.audit.load(scopeId, refusalId(scopeId, runId, taskId, cause)))) return 'refused';
    // What this installation would not grant now, an earlier yes does not grant either.
    if (!limits || permit.maxFiles > limits.maxFiles || permit.maxLines > limits.maxLines || permit.maxBytes > limits.maxBytes) return 'size';
    return permit.rule.digest === autonomyRuleDigest(AUTONOMY_RULE, permitRiskData(permit.workClasses, alwaysAskPaths)) ? grant : 'rule-changed';
  }
  /** SEC-006: still covered, and started fewer times than its card said (`done` so far). */
  async coversReattempt(run: RunSnapshot, taskId: string, principal: VerifiedPrincipal, done: number): Promise<boolean> {
    const grant = await this.covers(run, taskId, principal); return typeof grant !== 'string' && done < grant.permit.reattempts;
  }
  /** Whether the ticket's job was started with a permit, used up or not. */
  async carries(record: TargetQueueRecord): Promise<boolean> { const { scopeId, runId } = record.request.identity; return !!(await this.ports.loadRun(scopeId, runId))?.proposal?.permit; }
  /** When the person set this part aside (null again once brought back) or said no to it: from then on the service makes no ticket for it, only the person does. */
  partRefused(part: Ahead): number | null {
    return partSetAside(this.ports.audit, part) ?? this.ports.audit.load(part.scopeId, refusalId(part.scopeId, part.runId, part.taskId, 'declined'))?.event.atMs ?? null;
  }
  private said(run: RunSnapshot, taskId: string) { const { scopeId, runId } = run.identity; return carriedParts(() => this.ports.audit, run, taskId, () => this.ports.tickets(scopeId, runId), part => this.ports.undone(part)); }
  /** What a ticket's card says about the other parts of its job (`carriedParts`). */
  async carried(record: TargetQueueRecord): Promise<CarriedRefusals | null> {
    const { scopeId, runId, taskId } = record.request.identity;
    try { const run = await this.ports.loadRun(scopeId, runId); return run ? await this.said(run, taskId) : 'unknown'; } catch { return 'unknown'; }
  }
  /** A ticket the person made after setting the part aside, or after their no, is their own newer wish; one the service made is not. */
  setAside(record: TargetQueueRecord): boolean {
    const at = this.partRefused(record.request.identity); return at !== null && (!!record.request.delegation || !!record.request.reattempt || at >= record.request.submittedAt);
  }
  /** All tickets for this attempt, patch and physical target, including those that timed out before the current order. */
  declinedDelivery(identity: AttemptIdentity, key: string, outputDigest: string): boolean {
    const { scopeId, runId } = identity;
    const tickets = this.ports.tickets(scopeId, runId).filter(row => row.key === key && row.request.operation !== 'rollback'
      && row.request.outputDigest === outputDigest && sameAttemptIdentity(row.request.identity, identity));
    const command = sha256(encodeCommandProjection('delivery-part:1', identity));
    for (let after = 0; ;) {
      const page = this.ports.audit.listKind(scopeId, 'target-batch-decision', after, AUDIT_PAGE_MAX);
      if (page.some(({ event: { subject } }) => subject.kind === 'target-batch-decision' && subject.operation === 'deliver' && subject.answer === 'decline'
        && subject.declinedParts?.some(part => part.targetKey === key && part.outputDigest === outputDigest && part.commandId === command))) return true;
      if (page.length < AUDIT_PAGE_MAX) break;
      after = page.at(-1)!.sequence;
    }
    if (!tickets.length) return false;
    const since = tickets.reduce((first, row) => Math.min(first, row.request.submittedAt), Number.MAX_SAFE_INTEGER);
    const rows = this.ports.audit.listRecentKind(scopeId, 'target-batch-decision', since, AUDIT_PAGE_MAX);
    if (rows.length === AUDIT_PAGE_MAX) return holdSentence('unreadable');
    return rows.some(({ event: { subject, atMs } }) => {
      if (subject.kind !== 'target-batch-decision' || subject.answer !== 'decline' || subject.operation === 'rollback') return false;
      // Older seals named only the batch digest. Any matching ticket open at that time could have been on the card.
      if (!subject.declinedParts) return tickets.some(({ request }) => request.submittedAt <= atMs && atMs <= request.deadline);
      return subject.declinedParts.some(part => part.targetKey === key && part.outputDigest === outputDigest
        && tickets.some(row => row.request.commandId === part.commandId));
    });
  }
  /** The tickets one card may name: a part of a job with a permit stands alone, and a set-aside part of any job is never carried along. A part is not on
   * one card with a later one queued before it either: that delivery can change what this part's card must say (owner 387). What cannot be read stands alone too. */
  async cardRows(rows: readonly TargetQueueRecord[]): Promise<readonly TargetQueueRecord[]> {
    const [first, ...rest] = rows;
    const alone = async (record: TargetQueueRecord) => {
      try { return await this.carries(record) || this.declinedDelivery(record.request.identity, record.key, record.request.outputDigest); }
      catch { return true; }
    };
    if (!first || !rest.length || await alone(first)) return rows.slice(0, 1);
    const kept = [first], aside = (part: Ahead) => { try { return partDismissal(this.ports.audit, part) !== null; } catch { return true; } };
    const undone = async ({ request: { identity: own } }: TargetQueueRecord) => { const run = await this.ports.loadRun(own.scopeId, own.runId).catch(() => null);
      return !run || kept.some(({ request: { identity } }) => identity.scopeId === own.scopeId && identity.runId === own.runId && patchPredecessors(run.graph, identity.taskId).includes(own.taskId)); };
    for (const record of rest) { if (aside(record.request.identity) || await alone(record) || await undone(record)) break; kept.push(record); }
    return kept;
  }
  /** Before a delivery card is shown. A job without a permit gets no record. */
  async asked(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void> {
    const { identity: { scopeId, runId, taskId }, commandId } = record.request;
    if ((await this.ports.loadRun(scopeId, runId))?.proposal?.permit) refuseWorkPermitPart(this.ports.audit, { scopeId, runId, taskId, cause: 'asked', commandId, principal, policyRevision, atMs: this.ports.now() });
  }
  /** The person's no on this ticket's card. */
  async declined(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void> {
    const { identity: { scopeId, runId, taskId }, commandId } = record.request;
    declineWorkPermitPart(this.ports.audit, { scopeId, runId, taskId, commandId, principal, policyRevision, atMs: this.ports.now() });
  }
  /** Before any surface opens a delivery card of one part. `offer` (a card nobody asked for) opens none while the permit still carries the part; anything else
   * is recorded first and then asked, on the part's own ticket when it has one. `reason` says why the permit does not deliver it, `after` which other part's answer
   * it stands behind. A job without a permit gets no record, only its open ticket's name. `no` is recorded the same way and takes the part's ticket out of the queue. */
  async ask(part: Readonly<{ scopeId: string; runId: string; taskId: string; ask: 'person' | 'offer' | 'no' }>, principal: VerifiedPrincipal, policyRevision: string, queue: PartQueue): Promise<PartAnswer> {
    const { scopeId, runId, taskId } = part, run = await this.ports.loadRun(scopeId, runId);
    if (!run?.graph.tasks.some(task => task.id === taskId) || !await this.ports.visible({ scopeId, runId }, principal)) throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: runId } });
    const rows = this.ports.tickets(scopeId, runId).filter(row => row.request.identity.taskId === taskId).sort((a, b) => a.ordinal - b.ordinal);
    const identity = acceptedAttempt(run, taskId), key = identity && rows.length ? await queue.target() : null;
    const belongs = (row: TargetQueueRecord, attempt: AttemptIdentity) => row.key === key && row.request.operation !== 'rollback'
      && sameAttemptIdentity(row.request.identity, attempt) && samePerson(queueApprover(row.request), principal);
    const own = identity && key ? rows.filter(row => belongs(row, identity)) : [];
    const open = own.find(row => IN_EFFECT.includes(row.state)) ?? own.find(row => !queueTerminal(row.state));
    const shown = part.ask === 'no' ? queue.shown : undefined;
    if (shown && (isAiPrincipal(principal) || principal.assurance !== 'os-user' || !principal.scopeIds.includes(scopeId))) throw ErrorRegistry.createError('POLICY_DENIED');
    if (!shown && !run.proposal?.permit) {
      const ordered = open && this.ordered(open, principal);
      if (ordered && part.ask === 'offer') return { state: 'delivering' };
      if (!ordered || part.ask !== 'no') return { state: 'asked', reason: null, commandId: open?.request.commandId ?? null, ...(ordered ? { ordered: true as const } : {}) };
    }
    // A ticket card keeps its id after it leaves the queue. A preview stays with its own attempt.
    const wanted = shown?.commandId;
    const first = wanted ? own.find(row => row.request.commandId === wanted) ?? own.filter(row => row.outcome === 'conflict-needs-reattempt').at(-1)
      : open ?? (shown ? own : rows).at(-1);
    let last = first, next: Awaited<ReturnType<PartQueue['reattempt']>>, selected = identity, matching = own;
    while (last?.outcome === 'conflict-needs-reattempt' && (!shown || wanted && last.request.commandId !== wanted)) {
      next = await queue.reattempt(last);
      if (!next?.commandId || !next.runId) break;
      const { commandId, runId: retryId } = next, tickets = this.ports.tickets(scopeId, retryId);
      const ticket = tickets.find(row => row.request.commandId === commandId);
      if (!ticket) break;
      if (shown) {
        const retry = await this.ports.loadRun(scopeId, retryId);
        selected = retry ? acceptedAttempt(retry, taskId) : undefined;
        if (!selected || selected.scopeId !== scopeId || selected.runId !== retryId || !belongs(ticket, selected)
          || ticket.request.reattempt?.sourceCommandId !== last.request.commandId || !await this.ports.visible(selected, principal)) throw new TargetQueueError('QUEUE_CONFLICT');
        matching = tickets.filter(row => belongs(row, ticket.request.identity));
      }
      last = ticket;
    }
    const forward = last?.request.operation !== 'rollback';
    let seal: (() => Promise<void>) | undefined;
    if (shown) {
      if (!selected || wanted && last?.request.commandId !== wanted
        || matching.some(row => !queueTerminal(row.state) && row.request.outputDigest !== last?.request.outputDigest)) throw new TargetQueueError('QUEUE_CONFLICT');
      seal = await shown.bind(selected, last);
    }
    if (last && forward && last.state === 'settled' && adopted(last)) return { state: 'delivered' };
    // Publication puts the candidate custody receipt on the ticket. A failed adoption can leave that proof on a parked ticket.
    if (shown && last && (last.state === 'adopting' || last.state === 'parked' && last.batchDigest && last.candidate && last.evidenceRefs.includes(last.candidate.custodyReceipt))) return { state: 'published' };
    if (last && (IN_EFFECT.includes(last.state) || shown && last.batchDigest)) return { state: 'delivering' };
    if (part.ask === 'no') {
      await seal?.();
      if (!run.proposal?.permit && !(last && this.ordered(last, principal))) return { state: 'declined', dropped: false };
      const commandId = last && forward && BEFORE_EFFECT.includes(last.state) ? last.request.commandId : undefined;
      declineWorkPermitPart(this.ports.audit, { scopeId, runId: shown && last ? last.request.identity.runId : runId, taskId, ...(commandId ? { commandId } : {}), principal, policyRevision, atMs: this.ports.now() });
      const left = last && forward ? await queue.drop(last) : 'none';
      return left === 'started' ? { state: 'delivering' } : { state: 'declined', dropped: left === 'dropped' || last?.state === 'cancelled' };
    }
    const ahead = last && BEFORE_EFFECT.includes(last.state) ? await this.waitsFor(last, principal, queue) : null, after = ahead ? { after: ahead } : {};
    const held = await this.holds(run, taskId, forward ? first : undefined, principal, queue, next?.state).catch((): WorkPermitHoldReason => 'unreadable');
    if (part.ask === 'offer' && held === null) return { state: 'delivering', ...after };
    if (part.ask === 'offer' && held === 'unreadable') return holdSentence(held); // nothing is known: a record here would end the permit, so the terminal asks again on its next beat
    const reason = held === 'refused' ? null : held; // already asked once: nothing new to say
    const accepted = acceptedAttempt(run, taskId), theirs = last && samePerson(queueApprover(last.request), principal) && (last !== first || !accepted || sameAttemptIdentity(last.request.identity, accepted)); // never another person's or Attempt's ticket
    const commandId = last && theirs && forward && BEFORE_EFFECT.includes(last.state) ? last.request.commandId : null;
    refuseWorkPermitPart(this.ports.audit, { scopeId, runId, taskId, cause: 'asked', ...(commandId ? { commandId } : {}), principal, policyRevision, atMs: this.ports.now() });
    const carries = await this.said(run, taskId);
    return { state: 'asked', reason, commandId, ...after, ...(carries ? { carries } : {}) };
  }
  /** What stands still until this person answers: their ticket that is first on its target with others behind it, whoever made it, and their ready parts without a ticket. It only reads:
   * no ticket, question, yes or no comes from it, and nobody learns of another person's work. A ticket the permit covers is not named: what is in it is judged when it is asked for, not here. `pending` is in queue order; `runs` name who granted each job's permit, checked again here. */
  async waiting(scopeId: string, principal: VerifiedPrincipal, from: Readonly<{ pending: readonly TargetQueueRecord[]; runs: readonly Readonly<{ scopeId: string; runId: string; grantedBy: Person }>[] }>): Promise<readonly WaitingPart[]> {
    const found: WaitingPart[] = [], { pending } = from; if (isAiPrincipal(principal)) return found;
    for (const [n, row] of pending.entries()) {
      const { identity: { runId, taskId }, commandId, delegation, operation } = row.request;
      if (pending[n - 1]?.key === row.key || pending[n + 1]?.key !== row.key || row.request.identity.scopeId !== scopeId || row.state !== 'awaiting-confirmation' || operation === 'rollback'
        || this.ordered(row, principal) || !samePerson(queueApprover(row.request), principal) || !await this.ports.visible({ scopeId, runId }, principal)) continue;
      const held = delegation ? await this.held(scopeId, runId, taskId, principal).catch((): WorkPermitHoldReason => 'unreadable') : null; // the permit moves no ticket a person made
      if (held === null || typeof held === 'string' && !PASSING.includes(held)) found.push({ scopeId, runId, taskId, commandId, reason: held });
    }
    for (const { runId } of from.runs.filter(row => row.scopeId === scopeId && samePerson(row.grantedBy, principal))) try {
      const run = await this.ports.loadRun(scopeId, runId), reason = run && await this.ports.visible({ scopeId, runId }, principal) ? await this.active(run, principal) : null;
      if (!run || typeof reason !== 'string' || !NO_TICKET.includes(reason)) continue;
      // A ticket that stopped before any effect is made again only under the permit; with that ended, its part has none.
      const last = new Map([...this.ports.tickets(scopeId, runId)].sort((a, b) => a.ordinal - b.ordinal).map(row => [row.request.identity.taskId, row])), ticketed = new Set([...last].filter(([, row]) => !stoppedByItself(row)).map(([taskId]) => taskId));
      for (const { taskId, phase } of run.progress) if (phase === 'accepted' && !ticketed.has(taskId) && acceptedAttempt(run, taskId)
        && run.execution.tasks.find(row => row.taskId === taskId)?.workspaceDelivery !== 'none' && this.partRefused({ scopeId, runId, taskId }) === null) found.push({ scopeId, runId, taskId, commandId: null, reason });
    } catch { continue; } // one unreadable job does not silence the others
    const orders = this.ports.audit.listRecentKind(scopeId, 'delivery-sentence', 0, this.ports.noticeLimit ?? AUDIT_PAGE_MAX);
    const active = new Set(orders.flatMap(({ event: { subject } }) => subject.kind === 'delivery-sentence' && subject.sensitive
      && pending.some(row => row.request.identity.scopeId === scopeId && row.request.commandId === subject.commandId) ? [subject.sensitive.batch] : []));
    for (const { event } of orders) try {
      const s = event.subject;
      if (s.kind !== 'delivery-sentence' || s.sensitive && active.has(s.sensitive.batch) || s.personId !== principal.id || event.principal.subject !== principal.subject || event.principal.issuer !== principal.issuer
        || !await this.ports.visible({ scopeId, runId: s.runId }, principal)) continue;
      const rows = this.ports.tickets(scopeId, s.runId), ticket = rows.find(row => row.request.commandId === s.commandId);
      if (!ticket || !queueTerminal(ticket.state) || rows.some(row => row.request.identity.taskId === s.taskId
        && row.key === ticket.key && row.ordinal > ticket.ordinal)) continue;
      found.push({ scopeId, runId: s.runId, taskId: s.taskId, commandId: s.commandId, ...(s.sensitive ? { batch: s.sensitive.batch } : {}),
        reason: adopted(ticket) ? 'order-done' : ticket.outcome === 'verification-failed' ? 'order-failed'
          : ticket.reason === 'QUEUE_VERIFICATION_TIMED_OUT' ? 'order-timeout'
          : ticket.state === 'expired' || ticket.reason === 'QUEUE_DEADLINE_PASSED' ? 'order-expired' : 'order-held' });
    } catch { continue; }
    return found;
  }
  /** For a ticket's view: it stopped before any effect, and the permit under which the service would make it again has ended, so its next step is its person's. */
  async ended(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<boolean> {
    if (!stoppedByItself(record)) return false;
    const run = await this.ports.loadRun(record.request.identity.scopeId, record.request.identity.runId), reason = run?.proposal?.permit ? await this.active(run, principal) : null;
    return typeof reason === 'string' && NO_TICKET.includes(reason);
  }
  private async held(scopeId: string, runId: string, taskId: string, principal: VerifiedPrincipal): Promise<WorkPermitGrant | WorkPermitHoldReason> {
    const run = await this.ports.loadRun(scopeId, runId); return run ? this.covers(run, taskId, principal) : 'unreadable';
  }
  /** The part first on this ticket's branch, when it stands there for its person's answer: until then nothing behind it moves. */
  private async waitsFor(own: TargetQueueRecord, principal: VerifiedPrincipal, queue: PartQueue): Promise<Ahead | null> {
    const front = await queue.front(own); if (!front || front.request.commandId === own.request.commandId || front.state !== 'awaiting-confirmation') return null;
    const { scopeId, runId, taskId } = front.request.identity;
    if (typeof await this.evaluate(front, principal).catch((): WorkPermitHoldReason => 'unreadable') !== 'string') return null;
    return await this.ports.visible({ scopeId, runId }, principal) ? { scopeId, runId, taskId } : null;
  }
  /** Why the permit will not deliver this part, or null while it still can: its ticket is ready and in every bound, or the service is still preparing it. */
  private async holds(run: RunSnapshot, taskId: string, last: TargetQueueRecord | undefined, principal: VerifiedPrincipal, queue: PartQueue, retry: string | undefined): Promise<WorkPermitHoldReason | null> {
    const grant = await this.covers(run, taskId, principal);
    if (typeof grant === 'string') return grant;
    if (last?.state === 'awaiting-confirmation') {
      const result = await this.evaluate(last, principal);
      // A part before it in the queue may still arrive: only the ticket whose turn it is misses its predecessor.
      return typeof result !== 'string' || result === 'predecessor' && (await queue.front(last))?.request.commandId !== last.request.commandId ? null : result;
    }
    if (last && BEFORE_EFFECT.includes(last.state)) return null;
    if (retry !== undefined) return ['waiting-base', 'awaiting-approval', 'running'].includes(retry) ? null : 'ended';
    const comes = !last || queueRequeueCause(last) !== null && (last.request.delegation?.requeue?.count ?? 0) < queueRequeueBound(last, this.ports, id => this.ports.tickets(run.identity.scopeId, run.identity.runId).find(row => row.request.commandId === id));
    return comes && queue.preparing() ? null : 'ended';
  }
  /** Owner 380: check before accepting an unknown and again before sealing and at each effect. */
  async askSensitive({ scopeId, runId, taskId }: AttemptIdentity, principal: VerifiedPrincipal, policyRevision: string) {
    const run = await this.ports.loadRun(scopeId, runId);
    if (!run?.proposal?.permit) return;
    if (carriedRefusals(this.ports.audit, run, taskId, () => this.ports.tickets(scopeId, runId))) return holdSentence('refused');
    refuseWorkPermitPart(this.ports.audit, { scopeId, runId, taskId, cause: 'asked', principal, policyRevision, atMs: this.ports.now() });
  }
  private risk(paths: readonly string[], added: readonly string[], instruction: boolean) {
    const reasons = sensitivity(paths, added, instruction);
    return { reasons, digest: sha256(encodeCommandProjection('sensitive-delivery:1', { reasons, instruction, paths: [...paths].sort() })) };
  }
  async sensitivity(paths: readonly string[], instruction: boolean) {
    return this.risk(paths, (await this.ports.conditions()).alwaysAskPaths, instruction);
  }
  async checkOrder(identity: AttemptIdentity, principal: VerifiedPrincipal, target: string, policyRevision: string, paths: readonly string[] = [], approved?: string, instruction = false) {
    const { scopeId, runId, taskId } = identity, { audit } = this.ports;
    if (isAiPrincipal(principal) || principal.assurance !== 'os-user' || !principal.scopeIds.includes(scopeId) || !await this.ports.visible(identity, principal)) return holdSentence('policy');
    const run = await this.ports.loadRun(scopeId, runId), now = await this.ports.conditions(), task = run?.graph.tasks.find(item => item.id === taskId);
    if (!run || !task || run.cancelRequested || readRunHold(run.state) || workPermitWithdrawn(audit, scopeId, runId)) return holdSentence('job-stopped');
    const attempt = acceptedAttempt(run, taskId), part = run.progress.find(item => item.taskId === taskId);
    if (run.execution.verificationFor || !attempt || !sameAttemptIdentity(identity, attempt) || !part || part.phase !== 'accepted' && part.decision?.reason !== 'worker-check-unknown') return holdSentence('task');
    if (!now.targetAllowed(target) || now.policy.revision !== policyRevision) return holdSentence('policy');
    if (this.partRefused(identity) !== null || partDismissal(audit, identity) !== null) return holdSentence('refused');
    if ((await this.ports.undone({ scopeId, runId, taskId })).length) return holdSentence('returns');
    const risk = this.risk(paths, now.alwaysAskPaths, instruction);
    if (approved ? risk.digest !== approved : risk.reasons.length) return holdSentence('sensitive');
    if (!neededClasses(task, now.registry)?.every(id => DELIVERY_RISK_DATA.smallWorkClasses.includes(id) || id === 'feature')) return holdSentence('work-class');
    if ((part.acceptedCause || part.decision) && !now.verificationConfigured) throw ErrorRegistry.createError('ADOPTION_VERIFICATION_NOT_CONFIGURED');
    return { run, part, now };
  }
  /** One immutable request, including attempt generation, actor, target binding, patch, policy and deadline. */
  ordered(record: TargetQueueRecord, principal: VerifiedPrincipal, spending = false) {
    const { commandId, identity: { scopeId } } = record.request, { audit } = this.ports;
    const event = audit.load(scopeId, sentenceKey(commandId))?.event, seal = event?.subject;
    const used = event && audit.load(scopeId, sentenceKey(commandId, true))?.event.subject;
    if (!event || seal?.kind !== 'delivery-sentence' || seal.personId !== principal.id || event.principal.issuer !== principal.issuer
      || event.principal.subject !== principal.subject || !samePerson(queueApprover(record.request), principal) || isAiPrincipal(principal)
      || seal.targetKey !== record.key || seal.requestDigest !== sha256(encodeCommandProjection('queue-request:1', record.request))
      || this.ports.now() < event.atMs || this.ports.now() >= seal.expiresAt || Boolean(used) !== spending
      || used && (used.kind !== 'delivery-sentence-used' || used.orderDigest !== seal.orderDigest || used.revision !== record.revision
        || used.candidateDigest !== record.candidate?.candidateDigest || used.evidenceReceipt !== record.verification?.evidenceReceipt)) return null;
    return seal;
  }
  async sentence(record: TargetQueueRecord, principal: VerifiedPrincipal, action: 'consume' | 'assert' | { orderDigest: string; wordsDigest: string; expiresAt: number; sensitive?: { batch: string; reason: string } }) {
    const { identity, commandId, outputDigest, target, operation, policyRevision } = record.request, { scopeId, runId, taskId, attemptId } = identity;
    const { audit } = this.ports, granting = typeof action === 'object';
    if (operation === 'rollback' || target.target.kind !== 'git-ref' || !samePerson(queueApprover(record.request), principal)) return holdSentence('target');
    const { run, part, now } = await this.checkOrder(identity, principal, target.target.id, policyRevision);
    if (part.phase !== 'accepted') return holdSentence('task');
    const prior = this.ordered(record, principal, action === 'assert');
    const sensitive = granting ? action.sensitive : prior?.sensitive;
    if (sensitive) {
      const event = audit.load(scopeId, sensitive.batch)?.event;
      if (event?.subject.kind !== 'target-batch-decision' || event.subject.operation !== 'deliver' || event.subject.answer !== 'allow'
        || event.subject.batchDigest !== sensitive.batch || event.principal.subject !== principal.subject || event.principal.issuer !== principal.issuer
        || event.policyRevision !== policyRevision) return holdSentence('grant-invalid');
    }
    if (!granting || record.state === 'awaiting-confirmation') {
      if (record.verification?.phase !== 'accepted' || !record.candidate) return holdSentence('task');
      const read = await this.ports.summarize(record), verification = read?.summary.tests.verification, worker = read?.summary.tests.worker;
      if (!read?.startsProven || !read.changedPaths.length || verification?.state !== 'available' || verification.phase !== 'accepted'
        || worker?.state === 'available' && (worker.failed || worker.notRun)
        || read.summary.acceptance.verdict !== 'accepted' && !part.acceptedCause || read.summary.change.state !== 'available' || read.summary.change.scope !== 'in-scope') return holdSentence('rule');
      if (read.merge && !read.merge.verificationConfigured) return holdSentence('merge-verification');
      const risk = this.risk(read.changedPaths, now.alwaysAskPaths, read.summary.risk.flags.includes('instruction-surface'));
      if (sensitive ? risk.digest !== sensitive.reason : risk.reasons.length) return holdSentence('sensitive');
      if (!this.predecessorsDelivered(record, run, run.graph.tasks.map(t => t.id))) return holdSentence('predecessor');
    }
    const atMs = this.ports.now();
    if (granting ? prior || audit.load(scopeId, sentenceKey(commandId)) : !prior) return holdSentence('grant-invalid');
    if (this.declinedDelivery(identity, record.key, outputDigest)) return holdSentence('declined');
    const interrupted = (kind: 'run-lifecycle' | 'delivery-dismissed', since: number) => {
      const rows = audit.listRecentKind(scopeId, kind, since, AUDIT_PAGE_MAX);
      return rows.length === AUDIT_PAGE_MAX || rows.some(({ event: { subject: s } }) => s.kind === 'run-lifecycle'
        ? s.runId === runId && ['hold', 'close'].includes(s.action)
        : s.kind === 'delivery-dismissed' && s.runId === runId && s.taskId === taskId && s.action === 'dismiss');
    };
    const since = audit.load(scopeId, sentenceKey(commandId))?.event.atMs ?? atMs;
    if (interrupted('run-lifecycle', since) || interrupted('delivery-dismissed', since)) return holdSentence('refused');
    if (action === 'assert') return;
    const subject = granting ? { kind: 'delivery-sentence', ...(sensitive ? { sensitive } : {}), orderDigest: action.orderDigest, wordsDigest: action.wordsDigest, runId, taskId, attemptId,
      commandId, outputDigest, personId: principal.id, requestDigest: sha256(encodeCommandProjection('queue-request:1', record.request)), targetKey: record.key,
      expiresAt: Math.min(action.expiresAt, record.state === 'queued' ? Infinity : queueTicketDeadline(record), atMs + (now.validityMs ?? Infinity)) } as const
      : { kind: 'delivery-sentence-used', commandId, orderDigest: prior!.orderDigest, revision: record.revision, candidateDigest: record.candidate!.candidateDigest, evidenceReceipt: record.verification!.evidenceReceipt } as const;
    audit.record({ schemaVersion: auditEventVersion(subject), eventId: sentenceKey(commandId, !granting), scopeId,
      principal: { issuer: principal.issuer, subject: principal.subject }, policyRevision, atMs, subject });
  }
  /** SEC-001: every part whose change this one carries is covered and is on this target now (its accepted Attempt adopted there, not taken back). */
  private predecessorsDelivered(record: TargetQueueRecord, run: RunSnapshot, covered: readonly string[]): boolean {
    const wanted = patchPredecessors(run.graph, record.request.identity.taskId); if (!wanted.length) return true;
    const tickets = this.ports.tickets(run.identity.scopeId, run.identity.runId).filter(row => row.key === record.key);
    return wanted.every(taskId => {
      const attemptId = run.bindings.filter(row => row.identity.taskId === taskId && row.observedKind === 'exited').at(-1)?.identity.attemptId, own = tickets.filter(row => row.request.identity.taskId === taskId);
      return covered.includes(taskId) && attemptId !== undefined && own.some(row => row.request.operation !== 'rollback' && row.request.identity.attemptId === attemptId && row.state === 'settled' && adopted(row))
        && !own.some(row => row.request.operation === 'rollback');
    });
  }
  private async evaluate(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<Decision | WorkPermitHoldReason> {
    const { identity, target, delegation, operation } = record.request, { candidate, verification } = record;
    const run = await this.ports.loadRun(identity.scopeId, identity.runId);
    if (!run) return 'unreadable';
    const grant = await this.covers(run, identity.taskId, principal);
    if (typeof grant === 'string') return grant;
    const { permit } = grant;
    if (operation === 'rollback' || !delegation || !candidate || !verification || delegation.intentRef.runId !== identity.runId || delegation.intentRef.digest !== run.proposal!.digest) return 'task';
    if (permit.target.kind !== target.target.kind || permit.target.id !== target.target.id) return 'target';
    if (!this.predecessorsDelivered(record, run, permit.tasks)) return 'predecessor';
    if ((await this.ports.undone(identity)).length) return 'returns';
    const { alwaysAskPaths } = await this.ports.conditions(), risk = permitRiskData(permit.workClasses, alwaysAskPaths);
    const read = await this.ports.summarize(record);
    if (!read) return 'unreadable';
    if (read.merge && !read.merge.verificationConfigured) return 'merge-verification';
    const { summary, changedBytes, changedPaths, startsProven } = read;
    if (!startsProven) return 'predecessor'; // delivered once, but the branch does not hold it now
    if (sensitivePaths(changedPaths, alwaysAskPaths).length) return 'sensitive';
    // The folders the person drew hold for the real patch too, both ends of a rename; the plan named places inside them only.
    if (grant.standing && !changedPaths.every(path => insideFolders(path, grant.standing!.folders?.paths ?? []))) return 'scope';
    if (!(changedBytes <= permit.maxBytes)) return 'size';
    const evaluation = evaluateAutonomy({ ...autonomyFacts(summary), riskClass: summary.risk.workClass !== null && permit.workClasses.includes(summary.risk.workClass) ? 'small' : 'other' }, AUTONOMY_RULE, risk);
    if (evaluation.verdict !== 'would-deliver') return evaluation.reasons.includes('out-of-scope-changes') ? 'scope' : evaluation.reasons.includes('size-over-bound') ? 'size' : 'rule';
    return { kind: 'work-permit-decision', runId: identity.runId, taskId: identity.taskId, commandId: record.request.commandId, revision: record.revision, actor: 'system',
      grantedBy: { issuer: grant.grantedBy.issuer, subject: grant.grantedBy.subject }, approvalId: grant.approvalId, permitDigest: grant.digest, candidateDigest: candidate.candidateDigest,
      evidenceReceipt: verification.evidenceReceipt, rule: evaluation.rule, summaryDigest: deliverySummaryDigest(summary), verdict: 'deliver' };
  }
  /** Every condition again, from its source. Throws `WORK_PERMIT_HOLD`; the ticket keeps waiting for its card. */
  async assert(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<Decision> {
    const result = await this.evaluate(record, principal).catch((): WorkPermitHoldReason => 'unreadable');
    if (typeof result === 'string') throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: result } });
    return result;
  }
  /** Seals the decision once per ticket revision, before any effect. A failed write throws: nothing is delivered. */
  async decide(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void> {
    const subject = await this.assert(record, principal), scopeId = record.request.identity.scopeId;
    const eventId = decisionId(scopeId, subject.commandId, subject.revision);
    const same = (subjectOf: AuditEvent['subject']) => encodeCommandProjection('work-permit-decision:1', subjectOf) === encodeCommandProjection('work-permit-decision:1', subject);
    const existing = this.ports.audit.load(scopeId, eventId);
    // An attempt that stopped before its effect left this record: the same decision is not written twice, another one is a conflict.
    if (existing) { if (!same(existing.event.subject)) throw new AuditError('AUDIT_CONFLICT'); return; }
    this.ports.audit.record({ schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId, scopeId, principal: subject.grantedBy, policyRevision, atMs: this.ports.now(), subject });
  }
}
