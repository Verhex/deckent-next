import type { AttemptIdentity } from '#domain/index.js';
import { getConfigKnownSecrets, hasSecret, inspectProductFile, terminalSafeText, type ResolvedConfig } from '#platform/index.js';
import { AuditApplication, WORKER_TREE_SHOWN_PATHS } from '#engine/index.js';
import { openReadOnlyAuditStore } from '#adapters/core/audit-store/index.js';
import { openLocalIntegrityAuthority } from '#adapters/core/local-keyring/index.js';

/** Only after read-output for the closed attempt. A missing event never supplies paths from another attempt. */
export async function refusalPaths(config: ResolvedConfig, identity: AttemptIdentity): Promise<string> {
  const path = await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']);
  const integrity = await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile, false);
  const store = await openReadOnlyAuditStore(path, config.storage.sqlite);
  try {
    const eventId = store.workerRefusalId(identity.scopeId, identity.attemptId);
    const subject = eventId && new AuditApplication(store, integrity).load(identity.scopeId, eventId)?.event.subject;
    if (!subject || subject.kind !== 'worker-tree-refused' || subject.code !== 'WORKER_TREE_SECRET_REFUSED'
      || subject.runId !== identity.runId || subject.taskId !== identity.taskId || subject.attemptId !== identity.attemptId) return '';
    const known = getConfigKnownSecrets(config);
    const safe = (value: string) => {
      const shown = terminalSafeText(value);
      return hasSecret(value, known, 'gate') || shown !== value && hasSecret(shown, known, 'gate') ? '[REDACTED]' : shown;
    };
    return subject.findings.slice(0, WORKER_TREE_SHOWN_PATHS).map(row => safe(row.path) + ' (' + safe(row.rule) + ')').join(', ');
  } finally { store.close(); }
}
