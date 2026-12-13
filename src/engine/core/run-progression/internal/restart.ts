import { randomUUID } from 'node:crypto';
import { ApprovalError, approvalRequestSchema, encodeCommandProjection, nextWorkerApproval, updateWorkerApproval,
  type ApprovalActor, type ApprovalRecord, type RunSnapshot, type WorkerApprovalExpiry, type WorkerApprovalWait } from '#domain/index.js';
import { sha256, type IntegrityAuthority } from '#platform/index.js';
import { approvalRequestDigest, verifyApproval, sealApproval, witnessedPersonDecision, expireApproval, minimumApprovalAssurance, type ApprovalStore } from '#engine/core/approval/index.js';

const digest = (value: unknown) => sha256(encodeCommandProjection('worker-restart:1', value));
function conflict(): never { throw new ApprovalError('APPROVAL_CONFLICT'); }

/** The journal supplies the transaction-bound store and the authoritative Run. No client-supplied hashes. */
export class WorkerRestartAuthority {
  constructor(private readonly integrity: IntegrityAuthority, private readonly context: {
    document: { revision: string }; companyId: string; location: unknown; ttl: number; timeout: number; summary?(params: { run: string; task: string; generation: number; tool: string; target: string; deadline: string }): string;
  }) {}
  source(store: ApprovalStore, expiry: WorkerApprovalExpiry) {
    const record = verifyApproval(store.load(expiry.identity.scopeId, expiry.approvalId), this.integrity);
    const r = record.request;
    if (r.schemaVersion !== 3 || !r.origin || digest(r.origin.identity) !== digest(expiry.identity) || r.origin.turnId !== expiry.turnId
      || r.subject.kind !== 'agent-tool-call' || r.subject.turnId !== expiry.turnId || r.subject.index !== expiry.index || r.subject.round !== expiry.round
      || r.origin.argsDigest !== r.subject.argsDigest || expiry.observedAt < r.createdAt
      || r.actionDigest !== expiry.actionDigest || approvalRequestDigest(r) !== expiry.requestDigest
      || (expiry.cause === 'admission-expired' ? record.decision?.decision !== 'allow' : record.status !== 'expired')) conflict();
    return r.subject;
  }
  private basis(run: RunSnapshot, w: WorkerApprovalWait, evidence: unknown) {
    const id = w.source.taskId, task = run.graph.tasks.find(t => t.id === id)!;
    return { planDigest: digest([run.identity, run.graph, run.execution, run.authority ?? null]),
      inputDigest: digest([task, run.progress.find(t => t.taskId === id)?.inputAnswer ?? null, run.progress.filter(t => task.dependencies.some(d => (typeof d === 'string' ? d : d.taskId) === t.taskId))]),
      effectsDigest: digest(evidence), policyDigest: digest(this.context.document),
      companyId: this.context.companyId, locationDigest: digest(this.context.location) };
  }
  open(store: ApprovalStore, run: RunSnapshot, proof: WorkerApprovalExpiry, evidence: unknown, actor: ApprovalActor, now: number) {
    const w = nextWorkerApproval(run);
    if (!w || now < w.since || now >= w.deadline || w.proofDigest !== sha256(JSON.stringify(proof)) || w.approvalId !== proof.approvalId) conflict();
    let source = w.source;
    // Only proven non-launches may separate the expired call from the current generation.
    for (const binding of [...run.previousBindings ?? []].reverse()) {
      if (binding.identity.taskId !== w.source.taskId) continue;
      if (digest(source) !== digest(binding.identity) || binding.restartRequired !== w.proofDigest) conflict();
      if (binding.observedKind === 'exited') break;
      if (binding.observedKind !== 'launch-refused' || !binding.restartReceipt || binding.restartReceipt.source.generation + 1 !== source.generation) conflict();
      source = binding.restartReceipt.source;
    }
    if (digest(source) !== digest(proof.identity)) conflict();
    const old = this.source(store, proof);
    const previousId = w.renewal?.approvalId ?? w.invalidatedCard;
    if (previousId) {
      const previous = verifyApproval(store.load(w.source.scopeId, previousId), this.integrity);
      if (previous.request.schemaVersion !== 4 || digest(previous.request.subject.source) !== digest(w.source)
        || previous.request.subject.proofDigest !== w.proofDigest) conflict();
      if (previous.status === 'pending') {
        if (now < previous.request.expiresAt && w.renewal?.revision === run.revision) conflict();
        expireApproval(store, this.integrity, previous);
      } else if (previous.status !== 'expired') conflict();
    }
    const { scopeId, runId, taskId } = w.source, revision = run.revision + 1, generation = w.source.generation + 1;
    const basis = this.basis(run, w, evidence), approvalId = randomUUID(), expiresAt = Math.min(now + this.context.ttl, w.deadline);
    const subject = { kind: 'worker-restart', source: w.source, generation, approvalId: w.approvalId, proofDigest: w.proofDigest,
      operationKey: w.operationKey, revision, deadline: w.deadline, ...basis };
    const requester = { id: actor.id, issuer: actor.issuer, subject: actor.subject };
    const actionDigest = digest({ subject, requester, approvalId, expiresAt });
    const request = approvalRequestSchema.parse({ schemaVersion: 4, scopeId, approvalId, subject, requester, actionDigest,
      policyRevision: this.context.document.revision, createdAt: now, expiresAt,
      summary: this.context.summary?.({ run: runId, task: taskId, generation, tool: old.tool, target: old.resource, deadline: new Date(expiresAt).toISOString() }),
      facts: { risk: null, reversibility: null, onExpiry: 'nothing-runs', requiredAssurance: minimumApprovalAssurance(this.context.document, scopeId, 'worker-restart', null) } });
    const card = store.create(sealApproval({ request, status: 'pending', decision: null, revision: 0 }, this.integrity));
    if (card.request.approvalId !== approvalId) conflict();
    const { planDigest, policyDigest, inputDigest, effectsDigest } = basis;
    return updateWorkerApproval(run, w, { ...w, invalidated: undefined, invalidatedCard: undefined, renewal: { approvalId, actionDigest, generation, revision,
      planDigest, policyDigest, inputDigest, effectsDigest, expiresAt } }, now, this.context.timeout);
  }
  current(record: ApprovalRecord, run: RunSnapshot, w: WorkerApprovalWait, evidence: unknown, now: number) {
    const { request: r, decision } = verifyApproval(record, this.integrity);
    if (r.schemaVersion !== 4 || !decision || !witnessedPersonDecision(record, false) || decision.requestDigest !== approvalRequestDigest(r)
      || r.approvalId !== w.renewal?.approvalId || r.actionDigest !== w.renewal.actionDigest || digest(w.source) !== digest(r.subject.source)
      || r.subject.generation !== w.renewal.generation || r.subject.approvalId !== w.approvalId || r.subject.operationKey !== w.operationKey
      || r.subject.proofDigest !== w.proofDigest || r.subject.deadline !== w.deadline || r.subject.revision !== w.renewal.revision
      || r.expiresAt !== w.renewal.expiresAt || now < decision.decidedAt || now >= r.expiresAt) return false;
    const basis = this.basis(run, w, evidence);
    // A witnessed refusal can still end this task under today's policy. It confers no launch authority.
    if (decision.decision === 'deny') basis.policyDigest = r.subject.policyDigest;
    return (Object.keys(basis) as (keyof typeof basis)[]).every(k => r.subject[k] === basis[k])
      && (['planDigest', 'inputDigest', 'effectsDigest', 'policyDigest'] as const).every(k => w.renewal![k] === basis[k]);
  }
  decide(record: ApprovalRecord, run: RunSnapshot, evidence: unknown, now: number) {
    const w = nextWorkerApproval(run);
    if (run.state.kind !== 'parked' || run.state.reason !== 'worker-approval-expired' || run.state.operatorHold || !w || !w.renewal || run.revision !== w.renewal.revision || !this.current(record, run, w, evidence, now)) conflict();
    return updateWorkerApproval(run, w, record.decision!.decision === 'deny' ? null : { ...w, status: 'authorized',
      restartGrant: { schemaVersion: 1, decisionDigest: digest(record), decidedAt: record.decision!.decidedAt, validUntil: record.request.expiresAt } }, now, this.context.timeout);
  }
  canReserve(store: ApprovalStore, run: RunSnapshot, w: WorkerApprovalWait, evidence: unknown, now: number) {
    if (!w.renewal || !w.restartGrant) return false;
    const record = store.load(w.source.scopeId, w.renewal.approvalId);
    if (!record || record.decision?.decision !== 'allow' || digest(record) !== w.restartGrant.decisionDigest) return false;
    try { return this.current(record, run, w, evidence, now); }
    catch (error) { if (error instanceof ApprovalError) return false; throw error; }
  }
}
