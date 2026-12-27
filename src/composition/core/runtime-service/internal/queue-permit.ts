import { AuditApplication, deliveredUnderPermit, DeliverySummaryApplication, RunPolicyAuthorization, WorkPermitApplication, permitLimits, permitWorkClasses, workspaceQueueChange } from '#engine/index.js';
import { localPermitEpoch, openLocalIntegrityAuthority, SqliteApprovalStore, SqliteAuditStore } from '#adapters/index.js';
import { TargetQueueError, type RunSnapshot, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { getConfigKnownSecrets, loadConfig, type ConfigLoadOptions } from '#platform/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { workPermitRegistry, workPermitSetting, workPermitTargetRef } from '#composition/core/runs/index.js';
import { queueCandidateTarget, type QueueContext } from './queue-context.js';

type PermitContext = Pick<QueueContext, 'config' | 'layout' | 'principal' | 'db' | 'queue' | 'integrity' | 'artifacts' | 'authorization' | 'scopeMode' | 'openAttempts' | 'git' | 'limits' | 'readStart'>;
/** Owner 373: the job-permit decision of one queue context. Setting, target and policy are read from disk at every check, not from the request's snapshot. */
export function queueWorkPermit(root: string, c: PermitContext, options: ConfigLoadOptions): WorkPermitApplication {
  if (!c.integrity) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
  const approvals = new SqliteApprovalStore(c.db);
  const current = async () => { const config = await loadConfig(root, { ...options, force: true, heal: false });
    return { config, policy: await contextPolicySource({ layout: c.layout, config }).load() }; };
  return new WorkPermitApplication({ integrity: c.integrity, audit: new AuditApplication(new SqliteAuditStore(c.db), c.integrity), now: Date.now,
    async conditions() { const { config, policy } = await current(), ref = workPermitTargetRef(config.execution);
      return { workClasses: permitWorkClasses(workPermitSetting(config.execution)), alwaysAskPaths: workPermitSetting(config.execution)?.alwaysAskPaths ?? [], registry: workPermitRegistry(config), limits: permitLimits(), targetAllowed: value => value === ref, policy, permitEpoch: await localPermitEpoch(c.layout, c.config.approvals.keyFile) }; },
    requeueMax: c.config.targetQueue.requeueMax, revalidations: c.config.targetQueue.revalidations, visible: (run, principal) => new RunPolicyAuthorization(contextPolicySource({ layout: c.layout, config: c.config })).mayInspect(run, principal),
    async loadRun(scopeId, runId) { return (await c.openAttempts()).loadRun(scopeId, runId); },
    tickets(scopeId, runId) { const { capacity } = c.config.targetQueue, rows = c.queue.forRun(scopeId, runId, capacity);
      if (rows.length >= capacity) throw new TargetQueueError('QUEUE_CAPACITY'); return rows; }, // a missing row could be the one that took a part back
    loadApproval: (scopeId, approvalId) => approvals.load(scopeId, approvalId),
    async summarize(record) {
      const store = await c.openAttempts(), { policy } = await current(), identity = record.request.identity;
      // The candidate may stand on a branch that was put back since: what the part was built on must be there now as well, or its person decides.
      const target = queueCandidateTarget(c, store), effective: typeof target.effective = async (manifest, patch) => {
        const read = await target.effective(manifest, patch); return read?.startsProven ? { ...read, startsProven: (await target.effective(null, patch))?.startsProven === true } : read; };
      const { verificationRunId, change, changedBytes, startsProven } = await workspaceQueueChange(record, store, { artifacts: c.artifacts, maxBytes: c.config.artifacts.maxBytes, scopeMode: c.scopeMode, effective });
      const summary = await new DeliverySummaryApplication({ store, artifacts: c.artifacts, runs: new RunPolicyAuthorization({ async load() { return policy; } }), attempts: c.authorization,
        known: getConfigKnownSecrets(c.config), change: async () => change })
        // The queue binding refused every protected target before the ticket could wait here, and refuses it again before each effect.
        .describe({ schemaVersion: 1, identity, operation: 'deliver', target: { id: record.request.target.target.id, protected: false }, verificationRunId }, c.principal);
      return summary && { summary, changedBytes, changedPaths: change.paths, startsProven };
    } });
}
/** The Run's grant while it may be used by this person, for the service's own enqueue; anything else leaves the ticket to the person. */
export const activeWorkPermit = async (app: WorkPermitApplication, run: RunSnapshot, principal: VerifiedPrincipal) => {
  const grant = await app.active(run, principal);
  return typeof grant === 'string' ? null : { target: grant.permit.target, grantedBy: grant.grantedBy, except: (taskId: string) => app.partRefused({ scopeId: run.identity.scopeId, runId: run.identity.runId, taskId }) !== null };
};
/** SEC-006: a ticket that came from a job permit is re-attempted only while that permit still covers its part, and at most as often as its card said; any other ticket is not the permit's business. */
export async function permitCoversReattempt(root: string, c: QueueContext, options: ConfigLoadOptions, record: TargetQueueRecord): Promise<boolean> {
  const { identity: { scopeId }, reattempt } = record.request, origin = reattempt ? c.queue.load(scopeId, reattempt.intentCommandId) : record;
  if (!origin) return false;
  if (!origin.request.delegation) return true;
  const { runId, taskId } = origin.request.identity, run = await (await c.openAttempts()).loadRun(scopeId, runId);
  return !!run && (!run.proposal?.permit || await queueWorkPermit(root, c, options).coversReattempt(run, taskId, c.principal, reattempt?.count ?? 0));
}
/** SEC-008, for the view only: an unreadable or unverifiable record claims nothing. */
export async function queueDeliveredUnderPermit(c: PermitContext, record: TargetQueueRecord): Promise<boolean> {
  if (!record.request.delegation || record.state !== 'settled') return false;
  try { return deliveredUnderPermit(new AuditApplication(new SqliteAuditStore(c.db), c.integrity ?? await openLocalIntegrityAuthority(c.layout, c.config.approvals.keyFile)), record); } catch { return false; }
}
