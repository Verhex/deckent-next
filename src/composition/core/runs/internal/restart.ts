import { SqliteApprovalStore, type SqliteAttemptStore } from '#adapters/index.js';
import { WorkerRestartAuthority } from '#engine/index.js';
import { t, type IntegrityAuthority } from '#platform/index.js';
import type { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';

export function bindWorkerRestart(store: SqliteAttemptStore, context: Awaited<ReturnType<typeof loadConfiguredScopeContext>>, integrity: IntegrityAuthority) {
  const { config, document, installationId, projectId, ledgerFile } = context;
  const authority = new WorkerRestartAuthority(integrity, { document, companyId: config.company.id, location: [installationId, projectId, ledgerFile],
    ttl: config.approvals.requestTtlMs, timeout: config.runRuntime.parking.timeoutMs, summary: params => t('approval.restart.summary', params, config.language) });
  store.setWorkerRestart({
    source: (db, proof) => authority.source(new SqliteApprovalStore(db), proof),
    open: (db, run, proof, evidence, write) => authority.open(new SqliteApprovalStore(db), run, proof, evidence, write.actor, Date.now()),
    check: (db, run, wait, evidence, now) => authority.canReserve(new SqliteApprovalStore(db), run, wait, evidence, now),
  });
}
