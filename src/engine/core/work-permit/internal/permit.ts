import { approvalSubject, dependencyTaskId, encodeCommandProjection, resolveTaskWorkClass, withConflictEdges, runWorkPermitSchema, type ApprovalActor, type ApprovalRecord, type RunProposalBinding, type RunSnapshot, type RunWorkPermit,
  type TaskGraph, type WorkClassRegistry } from '#domain/index.js';
import { sha256, type IntegrityAuthority, type KnownSecretSnapshot } from '#platform/index.js';
import { AUTONOMY_RULE, DELIVERY_RISK_DATA, autonomyRuleDigest } from '#engine/core/delivery-summary/index.js';
import { approvalRequestDigest, verifyApproval, witnessedPersonDecision } from '#engine/core/approval/index.js';
import { runAdmissionDigest } from '#engine/core/runs/index.js';
import { permitFitsCard, sensitivePathData } from '#engine/core/permit-card/index.js';
import limits from './work-permit-limits.json' with { type: 'json' };

/** `execution.adoption.workPermit` as configured; absent or not enabled = off. */
export type WorkPermitSetting = Readonly<{ schemaVersion: 1; enabled: boolean; validityMs: number; coveredClasses?: 'small' | 'small-and-feature' | undefined; alwaysAskPaths?: readonly string[] | undefined }>;
/** Owner 375: the classes the setting covers now. Small parts, and `feature` parts only where the installation chose it. */
export const permitWorkClasses = (setting: WorkPermitSetting | undefined): readonly string[] => !setting?.enabled ? [] : setting.coveredClasses === 'small-and-feature' ? [...DELIVERY_RISK_DATA.smallWorkClasses, 'feature'] : DELIVERY_RISK_DATA.smallWorkClasses;
/** The shipped rule and size data with the permit's own classes and the places that always ask: the rule digest binds them, and the size bound stays the small one. */
export const permitRiskData = (workClasses: readonly string[], alwaysAsk: readonly string[]) => ({ ...DELIVERY_RISK_DATA, smallWorkClasses: workClasses, sensitivePaths: sensitivePathData(alwaysAsk) });
export type WorkPermitGrant = Readonly<{ permit: RunWorkPermit; digest: string; approvalId: string; grantedBy: ApprovalActor }>;
export const runPermitDigest = (permit: RunWorkPermit): string => sha256(encodeCommandProjection('work-permit:1', permit));

/** SEC-001: every part whose accepted patch this one starts from, directly or through others, by the plan's or the system's own order. Its patch carries theirs. */
export function patchPredecessors(graph: Pick<TaskGraph, 'tasks'>, taskId: string): readonly string[] {
  const found = new Set<string>(), visit = (id: string) => { for (const edge of graph.tasks.find(row => row.id === id)?.dependencies ?? []) {
    const above = dependencyTaskId(edge); if (typeof edge === 'string' || edge.startFrom !== 'accepted-patch' || found.has(above)) continue; found.add(above); visit(above); } };
  visit(taskId); return [...found];
}

/**
 * The limits of a job's permit, computed by the system from the installation setting, the registered target and the shipped rule data. A proposer
 * (a person or an AI) states none of them. Null = the plan card is today's card: off, no eligible target, a metered model (money keeps asking), the
 * person's own explicit delivery intent, or no part of a covered class with a declared scope whose accepted-patch predecessors are all covered too. A
 * task kind bound to a class the setting does not cover is not covered under another label. 'paths' = the card cannot state it with every covered path whole. (The registry refuses to redefine a shipped class, so `feature` cannot be another one.)
 */
export function composeRunWorkPermit(input: Readonly<{ setting: WorkPermitSetting | undefined; targetRef: string | null; runId: string; graph: TaskGraph; binding: RunProposalBinding; /** `targetQueue.reattempts` */ reattempts: number;
  /** A worker profile of this installation carries a sealed package list, which takes room on the card. */ packages?: boolean; registry?: WorkClassRegistry | undefined; known?: KnownSecretSnapshot | undefined; now: number }>): RunWorkPermit | 'paths' | null {
  const { setting, targetRef, binding } = input;
  if (!setting?.enabled || !targetRef || binding.delivery || binding.admission?.budgetSemantics !== 'not-metered') return null;
  const bucket = DELIVERY_RISK_DATA.sizeBuckets.find(row => row.id === AUTONOMY_RULE.maxSizeBucket);
  if (!bucket) return null;
  const covered = permitWorkClasses(setting), graph = withConflictEdges(input.graph), classOf = new Map(graph.tasks.map(task => {
    const label = resolveTaskWorkClass(task.kind, task.workClass ?? task.workInput?.workClass, input.registry).workClass?.id, bound = resolveTaskWorkClass(task.kind, undefined, input.registry).workClass?.id;
    return [task.id, label !== undefined && covered.includes(label) && (bound === undefined || covered.includes(bound)) && task.workInput?.scope.paths.length ? label : null];
  }));
  const tasks = graph.tasks.map(task => task.id).filter(id => [id, ...patchPredecessors(graph, id)].every(part => classOf.get(part)));
  if (!tasks.length) return null;
  // Only the classes this job's covered parts have are sealed and shown.
  const workClasses = covered.filter(id => tasks.some(task => classOf.get(task) === id));
  const permit = runWorkPermitSchema.parse({ schemaVersion: 1, kind: 'target-queue', target: { kind: 'git-ref', id: targetRef }, tasks, workClasses, maxFiles: bucket.maxFiles, maxLines: bucket.maxLines,
    maxBytes: limits.maxPatchBytes, reattempts: input.reattempts, rule: { ...AUTONOMY_RULE.rule, digest: autonomyRuleDigest(AUTONOMY_RULE, permitRiskData(workClasses, setting.alwaysAskPaths ?? [])) }, expiresAt: input.now + setting.validityMs });
  return permitFitsCard({ graph, runId: input.runId, permit }, input.packages === true, input.known) ? permit : 'paths';
}

/**
 * Who granted a Run's permit, or null. The only grant is the consumed Run-create approval: sealed, allowed by a person at a terminal, and naming
 * exactly this Run's admitted input (the permit is inside it, so a changed permit, graph or Run no longer matches). A policy or AI decision, a
 * Run admitted without a card and an unreadable approval grant nothing.
 */
export function verifyWorkPermitGrant(run: RunSnapshot, loaded: ApprovalRecord | null, integrity: IntegrityAuthority): WorkPermitGrant | null {
  const proposal = run.proposal, permit = proposal?.permit, reference = run.authority?.approval;
  if (!permit || !reference || !loaded) return null;
  let record: ApprovalRecord;
  try { record = verifyApproval(loaded, integrity); } catch { return null; }
  const subject = approvalSubject(record.request), decision = record.decision;
  if (record.status !== 'decided' || decision?.decision !== 'allow' || record.request.approvalId !== reference.approvalId || record.request.actionDigest !== reference.actionDigest
    || approvalRequestDigest(record.request) !== reference.requestDigest || decision.requestDigest !== reference.requestDigest || decision.commandId !== reference.commandId
    || record.request.scopeId !== run.identity.scopeId || subject.kind !== 'run-create' || subject.runId !== run.identity.runId
    || !witnessedPersonDecision(record, false)) return null;
  const { scopeId, runId } = run.identity;
  if (runAdmissionDigest({ schemaVersion: 1, commandId: subject.commandId, scopeId, runId, graph: run.graph, proposal }) !== subject.inputDigest) return null;
  return Object.freeze({ permit, digest: runPermitDigest(permit), approvalId: record.request.approvalId,
    grantedBy: Object.freeze({ id: decision.actor.id, issuer: decision.actor.issuer, subject: decision.actor.subject }) });
}
