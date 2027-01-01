import { approvalSubject, dependencyTaskId, encodeCommandProjection, resolveTaskWorkClass, standingDecision, withConflictEdges, runWorkPermitSchema, type ApprovalActor, type ApprovalRecord, type RunProposalBinding, type RunSnapshot, type RunWorkPermit,
  type TaskGraph, type WorkClassRegistry } from '#domain/index.js';
import { isCodedError, sha256, type IntegrityAuthority, type KnownSecretSnapshot } from '#platform/index.js';
import { AUTONOMY_RULE, DELIVERY_RISK_DATA, autonomyRuleDigest } from '#engine/core/delivery-summary/index.js';
import { approvalRequestDigest, verifyApproval, witnessedPersonDecision } from '#engine/core/approval/index.js';
import { runAdmissionDigest } from '#engine/core/runs/index.js';
import { permitFitsCard, permitTargetFitsCard, sensitivePathData, type PermitGaps, type PermitKind, type PermitPartGap } from '#engine/core/permit-card/index.js';
import type { StartPermit } from './start-permit.js';
import limits from './work-permit-limits.json' with { type: 'json' };

/** `execution.adoption.workPermit` as configured; absent or not enabled = off. */
export type WorkPermitSetting = Readonly<{ schemaVersion: 1; enabled: boolean; validityMs: number; coveredClasses?: 'small' | 'small-and-feature' | undefined; alwaysAskPaths?: readonly string[] | undefined }>;
/** Owner 375: the classes the setting covers now. Small parts, and `feature` parts only where the installation chose it. */
export const permitWorkClasses = (setting: WorkPermitSetting | undefined): readonly string[] => !setting?.enabled ? [] : setting.coveredClasses === 'small-and-feature' ? [...DELIVERY_RISK_DATA.smallWorkClasses, 'feature'] : DELIVERY_RISK_DATA.smallWorkClasses;
/** The shipped rule and size data with the permit's own classes and the places that always ask: the rule digest binds them, and the size bound stays the small one. */
export const permitRiskData = (workClasses: readonly string[], alwaysAsk: readonly string[]) => ({ ...DELIVERY_RISK_DATA, smallWorkClasses: workClasses, sensitivePaths: sensitivePathData(alwaysAsk) });
/** The size of one part a permit may reach now: the shipped rule's bucket and the byte bound. */
export type WorkPermitLimits = Readonly<{ maxFiles: number; maxLines: number; maxBytes: number }>;
export function permitLimits(): WorkPermitLimits | null {
  const bucket = DELIVERY_RISK_DATA.sizeBuckets.find(row => row.id === AUTONOMY_RULE.maxSizeBucket);
  return bucket ? { maxFiles: bucket.maxFiles, maxLines: bucket.maxLines, maxBytes: limits.maxPatchBytes } : null;
}
/** The classes a part needs covered: its own label, which its proposer (often an AI) chose, and the registered one of its task kind. Null = no permit covers it: it has no
 * class, or the registry binds its kind to none, so that only the label would speak for it. */
export function neededClasses(task: TaskGraph['tasks'][number], registry: WorkClassRegistry | undefined): readonly [label: string, bound: string] | null {
  const label = resolveTaskWorkClass(task.kind, task.workClass ?? task.workInput?.workClass, registry).workClass?.id, bound = resolveTaskWorkClass(task.kind, undefined, registry).workClass?.id;
  return label === undefined || bound === undefined ? null : [label, bound];
}
/** Whether the setting and the class registry, as they are now, still cover every class this permit needed when it was made and every class its parts need today. */
export const permitClassesCovered = (permit: RunWorkPermit, graph: Pick<TaskGraph, 'tasks'>, now: Readonly<{ workClasses: readonly string[]; registry?: WorkClassRegistry | undefined }>): boolean =>
  permit.requiredClasses.every(id => now.workClasses.includes(id)) && permit.tasks.every(id => { const task = graph.tasks.find(row => row.id === id); return !!task && !!neededClasses(task, now.registry)?.every(row => now.workClasses.includes(row)); });
type GapInput = Readonly<{ setting: WorkPermitSetting | undefined; targetRef: string | null; graph: TaskGraph; binding: RunProposalBinding; registry?: WorkClassRegistry | undefined; coding?: readonly string[] }>;
/** The one classification of a job's parts under the covered classes: the classes each needs, and the first reason it stays outside (null = covered). */
function classifyParts(graph: TaskGraph, covered: readonly string[], registry: WorkClassRegistry | undefined) {
  const own = new Map(graph.tasks.map(task => {
    const needed = neededClasses(task, registry), row = { taskId: task.id, kind: task.kind };
    const gap: PermitPartGap | null = !needed ? { ...row, reason: 'kind' } : !needed.every(id => covered.includes(id)) ? { ...row, reason: 'class', label: needed[0], bound: needed[1] }
      : task.workInput?.scope.paths.length ? null : { ...row, reason: 'paths' };
    return [task.id, { needed, gap }] as const;
  }));
  return graph.tasks.map(task => { const { needed, gap } = own.get(task.id)!;
    return { id: task.id, needed, gap: gap ?? (patchPredecessors(graph, task.id).some(id => own.get(id)?.gap !== null) ? { taskId: task.id, kind: task.kind, reason: 'predecessor' as const } : null) }; });
}
/** Why the turned-on setting leaves this job, or some of its parts, to the person: what the plan card says beside the permit. Null = off, or the person gave
 * the job its own delivery intent. It explains only; `composeRunWorkPermit` and the sealed permit decide. */
export function permitGaps(input: GapInput): PermitGaps | null {
  const { setting, targetRef, binding } = input;
  if (!setting?.enabled || binding.delivery) return null;
  return { job: !targetRef ? 'target' : binding.admission?.budgetSemantics !== 'not-metered' ? 'metered' : null,
    parts: classifyParts(withConflictEdges(input.graph), permitWorkClasses(setting), input.registry).flatMap(row => row.gap ?? []), ...(input.coding ? { coding: input.coding } : {}) };
}
/** Where each task kind stands under the setting: the class it is registered for decides, whatever a plan's label says. */
export const permitKinds = (setting: WorkPermitSetting | undefined, registry: WorkClassRegistry | undefined, kinds: readonly string[]): readonly PermitKind[] => kinds.map(kind => {
  const classId = resolveTaskWorkClass(kind, undefined, registry).workClass?.id ?? null;
  return { kind, classId, state: classId === null ? 'unbound' : permitWorkClasses(setting).includes(classId) ? 'covered' : 'outside' };
});
export type WorkPermitGrant = Readonly<{ permit: RunWorkPermit; digest: string; approvalId: string; grantedBy: ApprovalActor; /** Owner 375: the standing limit that started the job; the job's permit never outlives it. */ standing?: StartPermit }>;
export const runPermitDigest = (permit: RunWorkPermit): string => sha256(encodeCommandProjection('work-permit:1', permit));

/** SEC-001: every part whose accepted patch this one starts from, directly or through others, by the plan's or the system's own order. Its patch carries theirs. */
export function patchPredecessors(graph: Pick<TaskGraph, 'tasks'>, taskId: string): readonly string[] {
  const found = new Set<string>(), visit = (id: string) => { for (const edge of graph.tasks.find(row => row.id === id)?.dependencies ?? []) {
    const above = dependencyTaskId(edge); if (typeof edge === 'string' || edge.startFrom !== 'accepted-patch' || found.has(above)) continue; found.add(above); visit(above); } };
  visit(taskId); return [...found];
}
/** The parts whose accepted patches this one's worker started from, without the ones those were built on. */
export const directPatchPredecessors = (graph: Pick<TaskGraph, 'tasks'>, taskId: string): readonly string[] =>
  (graph.tasks.find(row => row.id === taskId)?.dependencies ?? []).flatMap(edge => typeof edge !== 'string' && edge.startFrom === 'accepted-patch' ? [dependencyTaskId(edge)] : []);

/**
 * The limits of a job's permit, computed by the system from the installation setting, the registered target and the shipped rule data. A proposer
 * (a person or an AI) states none of them. Null = the plan card is today's card: off, no eligible target, a metered model (money keeps asking), the
 * person's own explicit delivery intent, or no part of a covered class with a declared scope whose accepted-patch predecessors are all covered too. A
 * task kind bound to a class the setting does not cover is not covered under another label. 'paths', 'target' = the card cannot state it with every covered path, or the target's name, whole. (The registry refuses to redefine a shipped class, so `feature` cannot be another one.)
 */
export function composeRunWorkPermit(input: Readonly<{ setting: WorkPermitSetting | undefined; targetRef: string | null; runId: string; graph: TaskGraph; binding: RunProposalBinding; /** `targetQueue.reattempts` */ reattempts: number; /** The installation's permit epoch now; without one there is no permit. */ epoch: string | null;
  /** A worker profile of this installation carries a sealed package list, which takes room on the card. */ packages?: boolean; registry?: WorkClassRegistry | undefined; known?: KnownSecretSnapshot | undefined; now: number }>): RunWorkPermit | 'paths' | 'target' | null {
  const { setting, targetRef, binding } = input;
  if (!setting?.enabled || !targetRef || !input.epoch || binding.delivery || binding.admission?.budgetSemantics !== 'not-metered') return null;
  const size = permitLimits();
  if (!size) return null;
  const covered = permitWorkClasses(setting), graph = withConflictEdges(input.graph), parts = classifyParts(graph, covered, input.registry).filter(row => !row.gap), tasks = parts.map(row => row.id);
  if (!tasks.length) return null;
  // Only the classes this job's covered parts have are sealed and shown.
  const workClasses = covered.filter(id => parts.some(row => row.needed![0] === id)), requiredClasses = covered.filter(id => parts.some(row => row.needed!.includes(id)));
  const added = new Set(setting.alwaysAskPaths ?? []).size;
  const permit = runWorkPermitSchema.parse({ ...(added ? { addedPlaces: added } : {}), schemaVersion: 1, kind: 'target-queue', target: { kind: 'git-ref', id: targetRef }, tasks, workClasses, requiredClasses, ...size,
    reattempts: input.reattempts, rule: { ...AUTONOMY_RULE.rule, digest: autonomyRuleDigest(AUTONOMY_RULE, permitRiskData(workClasses, setting.alwaysAskPaths ?? [])) }, expiresAt: input.now + setting.validityMs, epoch: input.epoch });
  if (!permitTargetFitsCard(permit, input.known)) return 'target';
  return permitFitsCard({ graph, runId: input.runId, permit }, input.packages === true, input.known) ? permit : 'paths';
}

const samePerson = (a: ApprovalActor, b: ApprovalActor) => a.id === b.id && a.issuer === b.issuer && a.subject === b.subject;
/** Whether a job's own delivery permit stays inside what the person saw when they drew the limit; without sealed delivery terms every delivery asks. */
function standingDeliveryCovers(permit: StartPermit, job: RunWorkPermit): boolean {
  const { delivery } = permit;
  return !!delivery && job.target.kind === 'git-ref' && job.target.id === delivery.target && [...job.workClasses, ...job.requiredClasses].every(id => delivery.workClasses.includes(id))
    && job.maxFiles <= delivery.maxFiles && job.maxLines <= delivery.maxLines && job.maxBytes <= delivery.maxBytes && job.reattempts <= delivery.reattempts;
}

/**
 * Who granted a Run's permit, or null. The only grant is the consumed Run-create approval: sealed, allowed by a person at a terminal, and naming
 * exactly this Run's admitted input (the permit is inside it, so a changed permit, graph or Run no longer matches). A policy or AI decision, a
 * Run admitted without a card and an unreadable approval grant nothing. Owner 375: a start made under a standing limit grants what that limit's own
 * delivery terms say, from the person who drew it; a job permit outside them grants nothing.
 */
export function verifyWorkPermitGrant(...given: Parameters<typeof readWorkPermitGrant>): WorkPermitGrant | null { try { const read = readWorkPermitGrant(...given); return read === 'limit' ? null : read; } catch { return null; } }
/** The same, and `limit` when the job started under a verified standing limit that does not include its deliveries: they ask, and that is why. A limit that cannot be read right now throws; a forged one grants nothing. */
export function readWorkPermitGrant(run: RunSnapshot, loaded: ApprovalRecord | null, integrity: IntegrityAuthority, limit: (scopeId: string, permitId: string) => StartPermit | null = () => null): WorkPermitGrant | 'limit' | null {
  const proposal = run.proposal, permit = proposal?.permit, reference = run.authority?.approval;
  if (!permit || !reference || !loaded) return null;
  let record: ApprovalRecord;
  try { record = verifyApproval(loaded, integrity); } catch { return null; }
  const subject = approvalSubject(record.request), decision = record.decision;
  if (record.status !== 'decided' || decision?.decision !== 'allow' || record.request.approvalId !== reference.approvalId || record.request.actionDigest !== reference.actionDigest
    || approvalRequestDigest(record.request) !== reference.requestDigest || decision.requestDigest !== reference.requestDigest || decision.commandId !== reference.commandId
    || record.request.scopeId !== run.identity.scopeId || subject.kind !== 'run-create' || subject.runId !== run.identity.runId) return null;
  const start = standingDecision(decision); let standing: StartPermit | null;
  try { standing = start && limit(run.identity.scopeId, start.permitId); } catch (error) { if (isCodedError(error, 'AUDIT_INTEGRITY')) return null; throw error; }
  if (start ? !standing || standing.digest !== start.permitDigest || !samePerson(standing.grantedBy, start.grantedBy) : !witnessedPersonDecision(record, false)) return null;
  const { scopeId, runId } = run.identity;
  if (runAdmissionDigest({ schemaVersion: 1, commandId: subject.commandId, scopeId, runId, graph: run.graph, proposal }) !== subject.inputDigest) return null;
  if (standing && !standingDeliveryCovers(standing, permit)) return 'limit';
  return Object.freeze({ permit, digest: runPermitDigest(permit), approvalId: record.request.approvalId,
    grantedBy: Object.freeze({ ...(standing?.grantedBy ?? { id: decision.actor.id, issuer: decision.actor.issuer, subject: decision.actor.subject }) }), ...(standing ? { standing } : {}) });
}
