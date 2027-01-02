import { AuditApplication, type sealAuditRecord } from '#engine/index.js';
import { createHmacIntegrity } from '#platform/index.js';

export function rollbackAudit() {
  const records: ReturnType<typeof sealAuditRecord>[] = [];
  const audit = new AuditApplication({
    append(_event, seal) { const record = seal(records.length + 1); records.push(record); return record; },
    pageOfKind(scope, kind, after, limit) { return records.filter(row => row.event.scopeId === scope && row.event.subject.kind === kind && row.sequence > after).slice(0, limit); },
    page: () => [], counters: () => [], increment() { throw new Error('unused'); },
  }, createHmacIntegrity('fixture', Buffer.alloc(32, 7)));
  return { audit, policyRevision: 'fixture' };
}
