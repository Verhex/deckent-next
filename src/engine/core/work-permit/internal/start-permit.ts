import { APPROVAL_ASSURANCE, ApprovalError, AuditError, auditEventVersion, STANDING_PERMIT_ACTOR, aiExecutionGap, encodeCommandProjection, evaluatePolicy, isAiPrincipal, resolveTaskWorkClass, separationOfDutiesViolation, standingApprovalPrefix,
  standingDecision, type AuditEvent, type Policy, type RunSnapshot, type StandingDecision, type VerifiedPrincipal, type WorkClassRegistry } from '#domain/index.js';
import { ErrorRegistry, hasGlobWildcard, sha256, t, type IntegrityAuthority, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import type { AuditApplication } from '#engine/core/audit/index.js';
import { minimumApprovalAssurance, verifyApproval, type ApprovalStore, type StandingStart } from '#engine/core/approval/index.js';
import { cardPathLimits, pathFitsCard } from '#engine/core/permit-card/index.js';
import { AUTONOMY_RULE, autonomyRuleDigest } from '#engine/core/delivery-summary/index.js';
import type { StandingStarts, StandingStartRequest } from '#engine/core/run-approval/index.js';
import { neededClasses, permitLimits, permitRiskData, permitWorkClasses, type WorkPermitSetting } from './permit.js';
import limits from './start-permit-limits.json' with { type: 'json' };

// Owner 375 (off by default): a person draws one limit at a terminal; a job nobody at a terminal stands behind starts inside it without a start card.
type Granted = Extract<AuditEvent['subject'], { kind: 'work-permit-granted' }>;
/** What the person sees and answers before the limit is sealed. */
export type StartPermitTerms = Omit<Granted, 'kind' | 'permitId' | 'grantedBy' | 'witness' | 'epoch' | 'folders'> & Readonly<{ epoch: NonNullable<Granted['epoch']>; folders: NonNullable<Granted['folders']> }>;
export type StartPermit = Granted & Readonly<{ scopeId: string; digest: string }>;
/** What the person types; everything else in the terms comes from the installation. `until` = a calendar day (YYYY-MM-DD) in `timeZone`, that day included. `paths` = folders from the project root. */
export type StartPermitAsk = Readonly<Pick<StartPermitTerms, 'workClasses' | 'maxJobs' | 'maxJobsPerDay' | 'maxJobsAtOnce' | 'tasksPerJob' | 'timeZone'> & { paths: readonly string[]; until: string; delivery: boolean }>;
export type StartPermitRefusal = 'off' | 'none' | 'withdrawn' | 'expired' | 'asked' | 'previous-work' | 'delivery-intent' | 'inputs' | 'agents' | 'execution' | 'metered' | 'registry' | 'class' | 'kind' | 'tasks' | 'total' | 'day' | 'at-once'
  | 'restored' | 'no-folders' | 'outside' | 'folders' | 'policy' | 'assurance' | 'second-person' | 'unreadable' | 'active' | 'high-risk' | 'bounds' | 'time-zone' | 'end' | 'delivery';
/** The words for each reason: on the start card, in the status and in a refused drawing. */
export function startPermitReason(reason: StartPermitRefusal, locale?: Locale): string {
  const words: Readonly<Record<StartPermitRefusal, () => string>> = {
    off: () => t('startPermit.reason.off', {}, locale), none: () => t('startPermit.reason.none', {}, locale), withdrawn: () => t('startPermit.reason.withdrawn', {}, locale), expired: () => t('startPermit.reason.expired', {}, locale), asked: () => t('startPermit.reason.asked', {}, locale),
    'previous-work': () => t('startPermit.reason.previousWork', {}, locale), 'delivery-intent': () => t('startPermit.reason.deliveryIntent', {}, locale), inputs: () => t('startPermit.reason.inputs', {}, locale), agents: () => t('startPermit.reason.agents', {}, locale),
    execution: () => t('startPermit.reason.execution', {}, locale), metered: () => t('startPermit.reason.metered', {}, locale), registry: () => t('startPermit.reason.registry', {}, locale), class: () => t('startPermit.reason.class', {}, locale), kind: () => t('startPermit.reason.kind', {}, locale), tasks: () => t('startPermit.reason.tasks', {}, locale),
    total: () => t('startPermit.reason.total', {}, locale), day: () => t('startPermit.reason.day', {}, locale), 'at-once': () => t('startPermit.reason.atOnce', {}, locale), restored: () => t('startPermit.reason.restored', {}, locale), 'no-folders': () => t('startPermit.reason.noFolders', {}, locale), outside: () => t('startPermit.reason.outside', {}, locale), folders: () => t('startPermit.reason.folders', { count: cardPathLimits.paths, chars: cardPathLimits.pathChars }, locale),
    policy: () => t('startPermit.reason.policy', {}, locale),
    assurance: () => t('startPermit.reason.assurance', {}, locale), 'second-person': () => t('startPermit.reason.secondPerson', {}, locale), unreadable: () => t('startPermit.reason.unreadable', {}, locale), active: () => t('startPermit.reason.active', {}, locale),
    'high-risk': () => t('startPermit.reason.highRisk', {}, locale), bounds: () => t('startPermit.reason.bounds', { jobs: limits.maxJobs, once: limits.maxJobsAtOnce, tasks: limits.maxTasksPerJob }, locale), 'time-zone': () => t('startPermit.reason.timeZone', {}, locale),
    end: () => t('startPermit.reason.end', { days: limits.maxDays }, locale), delivery: () => t('startPermit.reason.delivery', {}, locale) };
  return words[reason]();
}
/** The effective work classes, bound the way a proposal's admission basis binds them. */
export const workClassRegistryDigest = (registry: WorkClassRegistry | undefined): string => sha256(encodeCommandProjection('proposal-registry:1', resolveTaskWorkClass('', undefined, registry).policy));
/** Only a class whose registry row says low or normal risk may be named; one without a declared risk may not. */
export function startableClass(id: string, registry: WorkClassRegistry | undefined): boolean {
  const row = resolveTaskWorkClass('', undefined, registry).policy.classes.find(entry => entry.id === id), risk = row && 'proposalAdmission' in row ? row.proposalAdmission?.risk : undefined;
  return risk === 'low' || risk === 'normal';
}
/** The calendar day of a moment in the permit's own time zone. */
export const permitDay = (atMs: number, timeZone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(atMs);
/** The delivery rule as it is now for these classes; a changed rule or always-ask list ends the sealed delivery terms. */
export const standingRuleDigest = (workClasses: readonly string[], alwaysAskPaths: readonly string[]): string => autonomyRuleDigest(AUTONOMY_RULE, permitRiskData(workClasses, alwaysAskPaths));

/** Whether a changed file, or everything a plan's pattern can match, lies below one of the folders: whole segments, letter for letter, and no wildcard before the folder is passed. */
export function insideFolders(path: string, folders: readonly string[]): boolean {
  const parts = path.split('/');
  return !parts.some(part => part === '' || part === '.' || part === '..') && folders.some(folder => { const names = folder.split('/'); return parts.length > names.length && names.every((name, n) => name === parts[n]); });
}
/** The folder as it is sealed, or null: only a plain one below the project root that the card can name whole. */
function drawnFolder(typed: string, known?: KnownSecretSnapshot): string | null {
  const folder = typed.replace(/\/$/u, '');
  return folder.split('/').some(part => part === '' || part === '.' || part === '..') || hasGlobWildcard(folder) || /[\\[\]{}]|^[!~]|^[a-z]:/iu.test(folder) || !pathFitsCard(folder, known) ? null : folder;
}
/** Why a limit that was neither taken back nor over carries nothing any more, or null. A person may draw another one over it. */
const ended = (permit: StartPermit, epoch: string | null): 'no-folders' | 'restored' | null => !permit.folders || !permit.epoch ? 'no-folders' : permit.epoch !== epoch ? 'restored' : null;

const permitIdAt = (scopeId: string, ordinal: number) => sha256(encodeCommandProjection('standing-permit-id:1', { scopeId, ordinal }));
const grantedId = (permitId: string) => `permit-granted:${permitId}`, takenBackId = (permitId: string) => `permit-withdrawn:standing:${permitId}`;
/** The sealed limit, or null when there is none of this id. An unverifiable record throws. */
export function loadStartPermit(audit: Pick<AuditApplication, 'load'>, scopeId: string, permitId: string): StartPermit | null {
  const event = audit.load(scopeId, grantedId(permitId))?.event; if (!event) return null;
  const subject = event.subject;
  if (subject.kind !== 'work-permit-granted' || subject.permitId !== permitId || event.principal.issuer !== subject.grantedBy.issuer || event.principal.subject !== subject.grantedBy.subject) throw new AuditError('AUDIT_INTEGRITY');
  return Object.freeze({ ...subject, scopeId, digest: sha256(encodeCommandProjection('standing-permit:1', { scopeId, subject })) });
}
/** The check a job's workers may run: only what its own limit names, and not after it was taken back. */
export function startPermitCheck(audit: Pick<AuditApplication, 'load'>, scopeId: string, permitId: string): StartPermit['check'] | null {
  const permit = loadStartPermit(audit, scopeId, permitId);
  return permit?.check && !startPermitWithdrawn(audit, permit) ? permit.check : null;
}
/** Grants of a scope are numbered from 1 without gaps, so the newest is found with a few keyed reads and only it can ever apply. */
function newest(audit: Pick<AuditApplication, 'load'>, scopeId: string): Readonly<{ ordinal: number; permit: StartPermit | null }> {
  const at = (ordinal: number) => loadStartPermit(audit, scopeId, permitIdAt(scopeId, ordinal));
  let low = 0, high = 1, permit: StartPermit | null = null;
  for (let found = at(high); found; found = at(high)) { permit = found; low = high; high *= 2; }
  while (high - low > 1) { const middle = Math.floor((low + high) / 2), found = at(middle); if (found) { permit = found; low = middle; } else high = middle; }
  return { ordinal: low, permit };
}
export const startPermitWithdrawn = (audit: Pick<AuditApplication, 'load'>, permit: Pick<StartPermit, 'scopeId' | 'permitId'>): boolean => audit.load(permit.scopeId, takenBackId(permit.permitId)) !== null;
type PersonAct = Readonly<{ scopeId: string; principal: VerifiedPrincipal; policyRevision: string; atMs: number }>;
const event = (eventId: string, input: PersonAct, subject: AuditEvent['subject']) => ({ schemaVersion: auditEventVersion(subject), eventId, scopeId: input.scopeId,
  principal: { issuer: input.principal.issuer, subject: input.principal.subject }, policyRevision: input.policyRevision, atMs: input.atMs, subject });
const refuse = (reason: StartPermitRefusal, locale?: Locale) => ErrorRegistry.createError('START_PERMIT_REFUSED', { ...(locale ? { locale } : {}), params: { reason: startPermitReason(reason, locale) } });

/** Why these terms cannot be drawn, or null. Classes, bounds, end and time zone come from the shipped limits and the registry, never from the caller. */
function drawRefusal(terms: StartPermitTerms, registry: WorkClassRegistry | undefined, now: number): StartPermitRefusal | null {
  const { paths } = terms.folders; if (!paths.length || paths.length > cardPathLimits.paths || paths.some(path => drawnFolder(path) !== path)) return 'folders';
  if (terms.workClasses.some(id => !startableClass(id, registry)) || new Set(terms.workClasses).size !== terms.workClasses.length) return 'high-risk';
  if (terms.registryDigest !== workClassRegistryDigest(registry)) return 'registry';
  if (terms.maxJobs > limits.maxJobs || terms.maxJobsPerDay > terms.maxJobs || terms.maxJobsAtOnce > Math.min(terms.maxJobs, limits.maxJobsAtOnce) || terms.tasksPerJob > limits.maxTasksPerJob) return 'bounds';
  try { permitDay(now, terms.timeZone); } catch { return 'time-zone'; }
  if (terms.endsAt <= now || terms.endsAt > now + limits.maxDays * limits.dayMs) return 'end';
  return terms.delivery?.workClasses.some(id => !terms.workClasses.includes(id)) ? 'delivery' : null;
}
/** The grantor under the policy as it is now: they could still answer the card this limit replaces, and no rule on `work-permit` narrows it. */
function policyRefusal(policy: Policy, permit: Pick<StartPermit, 'scopeId' | 'permitId'>, grantor: VerifiedPrincipal): StartPermitRefusal | null {
  const { scopeId, permitId } = permit, decide = evaluatePolicy(policy, { principal: grantor, scopeId, action: 'decide', resource: { kind: 'approval', id: `${standingApprovalPrefix(permitId)}start` } });
  const use = evaluatePolicy(policy, { principal: grantor, scopeId, action: 'use', resource: { kind: 'work-permit', id: permitId } });
  return decide.decision !== 'allow' || use.decision !== 'allow' && use.reason !== 'NO_GRANT' ? 'policy'
    : minimumApprovalAssurance(policy, scopeId, 'run-create', null) !== APPROVAL_ASSURANCE.peerSession ? 'assurance' : null;
}
/** The last moment of a calendar day in a time zone, found by asking the calendar itself (days there can be 23 or 25 hours); null = no such day or zone. */
function endOfDay(day: string, timeZone: string): number | null {
  const noon = Date.parse(`${day}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || !Number.isFinite(noon) || new Date(noon).toISOString().slice(0, day.length) !== day) return null;
  let last = noon - limits.dayMs, next = noon + limits.dayMs + limits.dayMs;
  while (next - last > 1) { const middle = Math.floor((last + next) / 2); if (permitDay(middle, timeZone) <= day) last = middle; else next = middle; }
  return last;
}
/** The full terms of what a person asked for, from the installation as it is now. Delivery terms come only on request and only from the job permit setting. */
export function composeStartPermitTerms(ask: StartPermitAsk, now: Readonly<{ epoch: string; known?: KnownSecretSnapshot | undefined; registry?: WorkClassRegistry | undefined; setting: WorkPermitSetting | undefined; targetRef: string | null; reattempts: number; check?: StartPermitTerms['check']; locale?: Locale }>): StartPermitTerms {
  const { until, delivery, paths, ...asked } = ask, folders = paths.map(path => drawnFolder(path, now.known)); let endsAt: number | null;
  try { endsAt = endOfDay(until, ask.timeZone); } catch { throw refuse('time-zone', now.locale); }
  if (endsAt === null) throw refuse('end', now.locale);
  if (!folders.length || folders.includes(null)) throw refuse('folders', now.locale);
  const terms = { ...asked, epoch: now.epoch, folders: { matcher: 1 as const, paths: [...new Set(folders as string[])].sort() }, registryDigest: workClassRegistryDigest(now.registry), endsAt, ...(now.check ? { check: now.check } : {}) };
  if (!delivery) return terms;
  const added = new Set(now.setting?.alwaysAskPaths ?? []).size, size = permitLimits(), workClasses = permitWorkClasses(now.setting).filter(id => ask.workClasses.includes(id));
  if (!size || !now.targetRef || !workClasses.length) throw refuse('delivery', now.locale);
  return { ...terms, delivery: { target: now.targetRef, workClasses, ...size, reattempts: now.reattempts, ...(added ? { addedPlaces: added } : {}), ruleDigest: standingRuleDigest(workClasses, now.setting?.alwaysAskPaths ?? []) } };
}
type Drawing = PersonAct & Readonly<{ terms: StartPermitTerms; enabled: boolean; policy: Policy; registry?: WorkClassRegistry | undefined; locale?: Locale }>;
/** Everything that would refuse the drawing, asked before the person sees the terms and again when they are sealed. Returns the id the limit would get. */
export function assertStartPermitDrawable(audit: Pick<AuditApplication, 'load'>, input: Drawing): string {
  const { scopeId, principal, atMs } = input;
  if (isAiPrincipal(principal)) throw ErrorRegistry.createError('POLICY_DENIED');
  if (!input.enabled) throw refuse('off', input.locale);
  const last = newest(audit, scopeId), permitId = permitIdAt(scopeId, last.ordinal + 1);
  const refused = last.permit && atMs < last.permit.endsAt && !startPermitWithdrawn(audit, last.permit) && !ended(last.permit, input.terms.epoch) ? 'active' : drawRefusal(input.terms, input.registry, atMs) ?? policyRefusal(input.policy, { scopeId, permitId }, principal);
  if (refused) throw refuse(refused, input.locale);
  return permitId;
}
/** A person draws the limit. The caller has already checked the terminal witness; an AI principal is refused here as well. One limit per scope at a time. */
export function drawStartPermit(audit: AuditApplication, input: Drawing): StartPermit {
  const { scopeId, principal, locale } = input, permitId = assertStartPermitDrawable(audit, input);
  try {
    audit.record(event(grantedId(permitId), input, { ...input.terms, kind: 'work-permit-granted', permitId, witness: 'interactive-terminal', grantedBy: { id: principal.id, issuer: principal.issuer, subject: principal.subject } }));
  } catch (error) { throw error instanceof AuditError && error.code === 'AUDIT_CONFLICT' ? refuse('active', locale) : error; }
  return loadStartPermit(audit, scopeId, permitId)!;
}
/** A person takes back the limit they were shown: no new start, and every delivery that stood on it asks. Repeating it changes nothing; when another limit was drawn since, nothing is taken back. */
export function withdrawStartPermit(audit: AuditApplication, input: PersonAct & Readonly<{ shown: Pick<StartPermit, 'permitId' | 'digest'>; locale?: Locale }>): StartPermit {
  if (isAiPrincipal(input.principal)) throw ErrorRegistry.createError('POLICY_DENIED');
  const { permit } = newest(audit, input.scopeId);
  if (!permit) throw refuse('none', input.locale);
  if (permit.permitId !== input.shown.permitId || permit.digest !== input.shown.digest) throw ErrorRegistry.createError('APPROVAL_STALE');
  if (!startPermitWithdrawn(audit, permit)) try { audit.record(event(takenBackId(permit.permitId), input, { kind: 'work-permit-withdrawn', permitId: permit.permitId })); }
  catch (error) { if (!(error instanceof AuditError) || error.code !== 'AUDIT_CONFLICT' || !startPermitWithdrawn(audit, permit)) throw error; }
  return permit;
}
export type StartPermitStatus = Readonly<{ permit: StartPermit; state: 'active' | 'withdrawn' | 'expired' | 'restored' | 'no-folders'; started: number; today: number; open: readonly string[];
  /** What this installation changed since the drawing while the limit is still active: `registry` = its jobs ask before they start, `delivery` = every delivery asks. */ changed?: readonly ('registry' | 'delivery')[];
  /** The work classes whose deliveries ask by now while the others still go without. */ asking?: readonly string[] }>;
export function startPermitStatus(audit: Pick<AuditApplication, 'load'>, starts: (scopeId: string, permitId: string) => readonly StandingStart[], scopeId: string, now: number, epoch: string | null,
  installation?: Readonly<{ registry: WorkClassRegistry | undefined; setting: WorkPermitSetting | undefined }>): StartPermitStatus | null {
  const { permit } = newest(audit, scopeId); if (!permit) return null;
  const rows = starts(scopeId, permit.permitId), day = permitDay(now, permit.timeZone);
  const state = startPermitWithdrawn(audit, permit) ? 'withdrawn' : now >= permit.endsAt ? 'expired' : ended(permit, epoch) ?? 'active', { delivery } = permit;
  const asking = !installation || state !== 'active' || !delivery ? [] : delivery.ruleDigest !== standingRuleDigest(delivery.workClasses, installation.setting?.alwaysAskPaths ?? []) ? delivery.workClasses
    : delivery.workClasses.filter(id => !permitWorkClasses(installation.setting).includes(id)), all = asking.length > 0 && asking.length === delivery?.workClasses.length;
  const changed = !installation || state !== 'active' ? [] : [...(permit.registryDigest !== workClassRegistryDigest(installation.registry) ? ['registry' as const] : []),
    ...(all ? ['delivery' as const] : [])];
  return { permit, state, ...(changed.length ? { changed } : {}), ...(asking.length && !all ? { asking } : {}), started: rows.length,
    today: rows.filter(row => permitDay(row.admittedAt, permit.timeZone) === day).length, open: rows.filter(row => row.open).map(row => row.runId) };
}

/** Pure: whether this job is inside the limit now, or the first reason it is not. Used when the start is prepared and again inside the Run's own write. */
export function fitStartPermit(permit: StartPermit, job: Pick<StandingStartRequest, 'runId' | 'graph' | 'proposal' | 'principal' | 'policy' | 'asked' | 'unresolved' | 'sealedInputs' | 'agentsChanged'>,
  now: Readonly<{ atMs: number; /** The installation's permit epoch, null = unreadable. */ epoch: string | null; withdrawn: boolean; starts: readonly StandingStart[]; registry?: WorkClassRegistry | undefined }>): StartPermitRefusal | null {
  if (now.withdrawn) return 'withdrawn';
  if (now.atMs >= permit.endsAt) return 'expired';
  const over = ended(permit, now.epoch); if (over) return over;
  if (job.asked) return 'asked';
  if (job.unresolved) return 'previous-work';
  if (job.proposal.delivery) return 'delivery-intent';
  if (job.sealedInputs) return 'inputs';
  if (job.agentsChanged) return 'agents';
  if (aiExecutionGap(job.policy, job.principal, permit.scopeId, job.runId)) return 'execution'; // it would start, never progress, and hold a place
  if (job.proposal.admission?.budgetSemantics !== 'not-metered') return 'metered';
  if (permit.registryDigest !== workClassRegistryDigest(now.registry) || job.proposal.admission.registryDigest !== permit.registryDigest) return 'registry';
  const needed = job.graph.tasks.map(task => neededClasses(task, now.registry));
  if (needed.includes(null)) return 'kind';
  if (needed.some(ids => !ids?.every(id => permit.workClasses.includes(id) && startableClass(id, now.registry)))) return 'class';
  if (job.graph.tasks.length > permit.tasksPerJob) return 'tasks';
  // Every place every part names; a part that names none is not known to stay inside.
  if (!job.graph.tasks.every(task => { const paths = task.workInput?.scope.paths; return paths?.length && paths.every(path => insideFolders(path, permit.folders!.paths)); })) return 'outside';
  if (now.starts.length >= permit.maxJobs) return 'total';
  const day = permitDay(now.atMs, permit.timeZone);
  if (now.starts.filter(row => permitDay(row.admittedAt, permit.timeZone) === day).length >= permit.maxJobsPerDay) return 'day';
  if (now.starts.filter(row => row.open).length >= permit.maxJobsAtOnce) return 'at-once';
  // The person at this installation's terminal drew it; the policy is asked about them, as it would be for their card.
  const refused = policyRefusal(job.policy, permit, { ...permit.grantedBy, assurance: 'os-user', scopeIds: [permit.scopeId] });
  if (refused) return refused;
  return separationOfDutiesViolation(job.policy, { scopeId: permit.scopeId, requester: { issuer: job.principal.issuer, subject: job.principal.subject }, decider: { issuer: permit.grantedBy.issuer, subject: permit.grantedBy.subject } }) === null ? null : 'second-person';
}
/** The verified decision of the limit this job started inside; null = a person answered its card, or no card was needed. A record that is missing or not intact rejects. */
export function standingStartOf(approvals: Pick<ApprovalStore, 'load'>, integrity: IntegrityAuthority, run: Pick<RunSnapshot, 'identity' | 'authority'>): StandingDecision | null {
  const id = run.authority?.approval?.approvalId; if (!id) return null;
  const record = approvals.load(run.identity.scopeId, id); if (!record) throw new ApprovalError('APPROVAL_MISSING');
  return standingDecision(verifyApproval(record, integrity).decision);
}
/** The one owner of standing start permits: the Run admission asks it, and never reads a permit itself. */
export class StartPermits implements StandingStarts {
  constructor(private readonly ports: Readonly<{ enabled: boolean; /** Read after the ledger was opened: a restore puts the new epoch in place before its ledger. */ epoch: string | null; audit: AuditApplication; starts(scopeId: string, permitId: string): readonly StandingStart[]; now(): number; registry?: WorkClassRegistry | undefined; locale?: Locale }>) {}
  digest(scopeId: string, permitId: string): string | null { return loadStartPermit(this.ports.audit, scopeId, permitId)?.digest ?? null; }
  use(job: StandingStartRequest): ReturnType<StandingStarts['use']> {
    // Off, or a person may be behind it (or it is not known who is): today's card, with nothing added to it.
    if (!this.ports.enabled || job.proposal.origin !== 'no-person-witness' && job.proposal.origin !== 'marked-automation') return { refused: null };
    const { audit, registry, locale } = this.ports, words = (reason: StartPermitRefusal) => ({ refused: startPermitReason(reason, locale) });
    try {
      const { permit } = newest(audit, job.scopeId);
      if (!permit) return { refused: null };
      // Another limit can only be drawn after the first one was taken back or ended.
      if (job.under && job.under !== permit.permitId) return words(startPermitWithdrawn(audit, { scopeId: job.scopeId, permitId: job.under }) ? 'withdrawn' : 'expired');
      const starts = this.ports.starts(job.scopeId, permit.permitId), atMs = this.ports.now(), refused = fitStartPermit(permit, job, { atMs, epoch: this.ports.epoch, withdrawn: startPermitWithdrawn(audit, permit), starts, registry });
      return refused ? words(refused) : { use: { permitId: permit.permitId, atMs, decision: (approvalId, requestDigest) => decision(permit, approvalId, requestDigest, atMs, locale) } };
    } catch { return words('unreadable'); }
  }
}
function decision(permit: StartPermit, approvalId: string, requestDigest: string, atMs: number, locale?: Locale): StandingDecision {
  const commandId = `standing-start:${approvalId}`, { permitId, digest: permitDigest, grantedBy } = permit;
  return { schemaVersion: 5, basis: 'standing-permit', decision: 'allow', commandId, actor: STANDING_PERMIT_ACTOR, sessionId: 'standing-permit', channel: 'standing-permit',
    reason: t('startPermit.allowed', { person: grantedBy.id }, locale), decidedAt: atMs, requestDigest, commandDigest: sha256(encodeCommandProjection('standing-start:1', { requestDigest, permitId, permitDigest })),
    idempotencyKeyHash: sha256(commandId), grantedBy, permitId, permitDigest };
}
