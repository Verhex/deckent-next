import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SqliteAuditStore, SqliteApprovalStore } from '#adapters/index.js';
import { AuditApplication, createRunCreationAuthority, type PolicySource } from '#engine/index.js';
import { createHmacIntegrity, type TrustedClock } from '#platform/index.js';
/** Real shared ledger and MAC custody; test authority does not bypass admission or weaken any negative path. */
export function fixtureRunAuthority(path: string, source: PolicySource, now: () => number = () => 10, integrity = createHmacIntegrity('test-run-key', randomBytes(32))) {
  const db = new DatabaseSync(path);
  const clock: TrustedClock = { sample: () => ({ wallMs: now(), monotonicMs: now() }) };
  const approvals = new SqliteApprovalStore(db), journal = new SqliteAuditStore(db), audit = new AuditApplication(journal, integrity);
  const authority = createRunCreationAuthority(source, journal, approvals, integrity, clock, 1000, {});
  return { db, integrity, clock, approvals, audit, authority, close: () => db.close() };
}
