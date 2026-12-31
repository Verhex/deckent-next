import { resolve } from 'node:path';
import { AuditApplication, waitingMax, deliveredUnderPermit, DeliverySummaryApplication, RunPolicyAuthorization, WorkPermitApplication, permitLimits, permitWorkClasses, undoneByDelivered, workspaceQueueChange } from '#engine/index.js';
import { localPermitEpoch, openLocalIntegrityAuthority, openSqliteInventoryReader, openSqliteLedgerReadOnly, readScopeCompanies, resolveGitWorkTarget, selectWorkTarget, sidecarFreeLedgerPath, SqliteApprovalStore, SqliteAuditStore, SqliteTargetQueue, type LocalPeerIdentity } from '#adapters/index.js';
import { TargetQueueError, type RunSnapshot, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { DeckentError, getConfigKnownSecrets, isCodedError, loadConfig, type ConfigLoadOptions } from '#platform/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { existingLedger } from '#composition/core/root/index.js';
import { observeConfiguredPeerScope } from '#composition/core/scoped-request/index.js';
import { workPermitRegistry, workPermitSetting, workPermitTargetRef } from '#composition/core/runs/index.js';
import { assertQueueWorkTarget, queueCandidateTarget, type QueueContext } from './queue-context.js';

type PermitContext = Pick<QueueContext, 'config' | 'layout' | 'principal' | 'db' | 'queue' | 'integrity' | 'artifacts' | 'authorization' | 'scopeMode' | 'openAttempts' | 'path' | 'git' | 'limits' | 'readStart'>;
type PermitPorts = ConstructorParameters<typeof WorkPermitApplication>[0];
/** What a permit decision reads of the installation. Setting, target and policy come from disk at every check, not from the request's snapshot. */
function permitReads(root: string, c: Pick<PermitContext, 'config' | 'layout' | 'db' | 'queue'> & { readonly integrity: PermitPorts['integrity'] }, options: ConfigLoadOptions): Omit<PermitPorts, 'loadRun' | 'summarize' | 'undone'> & { current(): Promise<{ config: PermitContext['config']; policy: Awaited<ReturnType<ReturnType<typeof contextPolicySource>['load']>> }> } {
  const approvals = new SqliteApprovalStore(c.db);
  const current = async () => { const config = await loadConfig(root, { ...options, force: true, heal: false });
    return { config, policy: await contextPolicySource({ layout: c.layout, config }).load() }; };
  return { current, noticeLimit: waitingMax, integrity: c.integrity, audit: new AuditApplication(new SqliteAuditStore(c.db), c.integrity), now: Date.now,
    async conditions() { const { config, policy } = await current(), ref = workPermitTargetRef(config.execution);
      return { verificationConfigured: !!config.execution?.adoption.verification, validityMs: workPermitSetting(config.execution)?.validityMs,
        workClasses: permitWorkClasses(workPermitSetting(config.execution)), alwaysAskPaths: workPermitSetting(config.execution)?.alwaysAskPaths ?? [], registry: workPermitRegistry(config), limits: permitLimits(), targetAllowed: value => value === ref, policy, permitEpoch: await localPermitEpoch(c.layout) }; },
    requeueMax: c.config.targetQueue.requeueMax, revalidations: c.config.targetQueue.revalidations,
    // Old orders can still be resumed or named by the notification reader after an upgrade.
    visible: async (run, principal) => await new RunPolicyAuthorization(contextPolicySource({ layout: c.layout, config: c.config })).mayInspect(run, principal)
      && !c.queue.verificationFor(run.scopeId, run.runId),
    tickets(scopeId, runId) { const { capacity } = c.config.targetQueue, rows = c.queue.forRun(scopeId, runId, capacity);
      if (rows.length >= capacity) throw new TargetQueueError('QUEUE_CAPACITY'); return rows; }, // a missing row could be the one that took a part back
    loadApproval: (scopeId, approvalId) => approvals.load(scopeId, approvalId) };
}
/** Owner 373: the job-permit decision of one queue context. */
export function queueWorkPermit(root: string, c: PermitContext, options: ConfigLoadOptions): WorkPermitApplication {
  if (!c.integrity) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
  const { current, ...reads } = permitReads(root, { ...c, integrity: c.integrity }, options);
  return new WorkPermitApplication({ ...reads, async loadRun(scopeId, runId) { return (await c.openAttempts()).loadRun(scopeId, runId); },
    async undone(part) { return undoneByDelivered(await c.openAttempts(), c.artifacts, c.config.artifacts.maxBytes, part, c.readStart); },
    async summarize(record) {
      const store = await c.openAttempts(), { policy, config } = await current(), identity = record.request.identity;
      // The candidate may stand on a branch that was put back since: what the part was built on must be there now as well, or its person decides.
      const target = queueCandidateTarget(c, store), effective: typeof target.effective = async (manifest, patch) => {
        const read = await target.effective(manifest, patch); return read?.startsProven ? { ...read, startsProven: (await target.effective(null, patch))?.startsProven === true } : read; };
      const { verificationRunId, change, changedBytes, startsProven, merged } = await workspaceQueueChange(record, store, { artifacts: c.artifacts, maxBytes: c.config.artifacts.maxBytes, scopeMode: c.scopeMode, effective });
      const summary = await new DeliverySummaryApplication({ store, artifacts: c.artifacts, runs: new RunPolicyAuthorization({ async load() { return policy; } }), attempts: c.authorization,
        known: getConfigKnownSecrets(c.config), change: async () => change })
        // The queue binding refused every protected target before the ticket could wait here, and refuses it again before each effect.
        .describe({ schemaVersion: 1, identity, operation: 'deliver', target: { id: record.request.target.target.id, protected: false }, verificationRunId }, c.principal);
      return summary && { summary, changedBytes, changedPaths: change.paths, startsProven,
        ...(merged ? { merge: { verificationConfigured: !!c.config.execution?.adoption.verification && !!config.execution?.adoption.verification } } : {}) };
    } });
}
/** Every open ticket, page by page. */
export function pendingTickets(queue: SqliteTargetQueue, capacity: number): readonly TargetQueueRecord[] {
  const records: TargetQueueRecord[] = []; let after: { key: string; ordinal: number } | null = null;
  for (;;) { const page = queue.pending(capacity, after), last = page.at(-1); records.push(...page); if (!last || page.length < capacity) return records;
    after = { key: last.key, ordinal: last.ordinal }; }
}
/** What stands still until this person answers. A terminal asks by itself, so it only reads: no key, identity, scope record, folder or SQLite sidecar file is made. Without a key, a scope record or an identity, or when a project's attachment to its installation does not hold, nothing is said. */
export async function queueWaiting(root: string, scopeId: string, options: ConfigLoadOptions, peer: LocalPeerIdentity): ReturnType<WorkPermitApplication['waiting']> {
  const context = await observeConfiguredPeerScope(root, scopeId, { ...options, force: true }, peer).catch((error: unknown) => { if (error instanceof DeckentError && /^(PROJECT_ATTACHMENT|PROJECT_IDENTITY|INSTALLATION_IDENTITY)_/.test(error.code)) return null; throw error; });
  if (!context?.installationId || !context.projectId) return [];
  const { config, layout, principal } = context, ledger = await existingLedger(config), { sqlite } = config.storage, { capacity } = config.targetQueue;
  if (!ledger || !config.execution || readScopeCompanies(ledger, sqlite.busyTimeoutMs, [scopeId], true).get(scopeId) !== config.company.id) return [];
  const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile).catch((error: unknown) => { if (isCodedError(error, 'INTEGRITY_KEY_UNAVAILABLE')) return null; throw error; });
  if (!integrity) return [];
  assertQueueWorkTarget(selectWorkTarget(config.execution), await resolveGitWorkTarget(resolve(root), config.execution, layout));
  const path = sidecarFreeLedgerPath(ledger), db = openSqliteLedgerReadOnly(path, sqlite);
  try {
    const queue = new SqliteTargetQueue(db), runs = await openSqliteInventoryReader(path, { busyTimeoutMs: sqlite.busyTimeoutMs });
    try {
      const { current: _current, ...reads } = permitReads(root, { config, layout, db, queue, integrity }, options); void _current;
      // The question is about the permit, not about a ticket's change, so nothing about that change is read for it.
      return await new WorkPermitApplication({ ...reads, loadRun: (scope, runId) => runs.loadRun(scope, runId), summarize: async () => null, undone: async () => [] })
        .waiting(scopeId, principal, { pending: pendingTickets(queue, capacity), runs: queue.intentRuns(capacity) });
    } finally { runs.close(); }
  } finally { db.close(); }
}
/** For the view only: the service makes this stopped ticket no more, because its job's permit has ended. Read-only; what cannot be read changes nothing. */
export async function queuePermitEnded(root: string, c: PermitContext, options: ConfigLoadOptions, record: TargetQueueRecord): Promise<boolean> {
  try {
    const integrity = c.integrity ?? await openLocalIntegrityAuthority(c.layout, c.config.approvals.keyFile), { current: _current, ...reads } = permitReads(root, { ...c, integrity }, options); void _current;
    const runs = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    try { return await new WorkPermitApplication({ ...reads, loadRun: (scope, runId) => runs.loadRun(scope, runId), summarize: async () => null, undone: async () => [] }).ended(record, c.principal); } finally { runs.close(); }
  } catch { return false; }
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
