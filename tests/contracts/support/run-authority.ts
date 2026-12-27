import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SqliteAuditStore, SqliteApprovalStore } from '#adapters/index.js';
import { AuditApplication, StartPermits, createRunCreationAuthority, type PolicySource } from '#engine/index.js';
import { createHmacIntegrity, type TrustedClock } from '#platform/index.js';
/** Real shared ledger and MAC custody; test authority does not bypass admission or weaken any negative path. */
export function fixtureRunAuthority(path: string, source: PolicySource, now: () => number = () => 10, integrity = createHmacIntegrity('test-run-key', randomBytes(32)),
  /** Owner 375: on = standing start permits may start a job. */ startPermits?: { on: boolean; /** The installation's permit epoch. */ epoch?: string | null }, onRequest?: ConstructorParameters<typeof SqliteApprovalStore>[1]) {
  const db = new DatabaseSync(path);
  const clock: TrustedClock = { sample: () => ({ wallMs: now(), monotonicMs: now() }) };
  const approvals = new SqliteApprovalStore(db, onRequest), journal = new SqliteAuditStore(db), audit = new AuditApplication(journal, integrity);
  const authority = createRunCreationAuthority(source, journal, approvals, integrity, clock, 1000, {}, startPermits && new StartPermits({ get enabled() { return startPermits.on; }, get epoch() { return startPermits.epoch ?? null; }, audit, now, starts: (scopeId, permitId) => approvals.standingStarts(scopeId, permitId) }));
  return { db, integrity, clock, approvals, audit, authority, close: () => db.close() };
}
