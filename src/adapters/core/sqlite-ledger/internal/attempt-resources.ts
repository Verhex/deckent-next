import type { DatabaseSync } from 'node:sqlite';
import { attemptIdentitySchema, attemptResourceReceiptSchema, sameAttemptIdentity, type AttemptIdentity, type AttemptResourceReceipt } from '#domain/index.js';
import { AttemptStoreError } from '#engine/index.js';
import { decodeStored } from './options.js';
import { ATTEMPT_RESOURCE_LEDGER_VERSION, requireLedgerVersion } from './schema.js';
const corrupt = () => new AttemptStoreError('ATTEMPT_STORE_CORRUPT');
const decodeReceipt = (record: unknown) => decodeStored(attemptResourceReceiptSchema, record, corrupt);
/** Called inside the Dispatch settlement transaction, after custody and terminal equality checks. */
export function writeAttemptResourceReceipt(db: DatabaseSync, identity: AttemptIdentity, receipt: AttemptResourceReceipt, endedAtMs: number,
  agent: Readonly<{ agentId: string; revision: number }> | undefined) {
  const record = JSON.stringify(receipt);
  db.prepare(`INSERT INTO attempt_resource_receipts(scope_id,attempt_id,identity,agent_id,agent_revision,ended_at_ms,record) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(scope_id,attempt_id) DO UPDATE SET conflicted=1
    WHERE attempt_resource_receipts.record != excluded.record`)
    .run(identity.scopeId, identity.attemptId, JSON.stringify(identity), agent?.agentId ?? null, agent?.revision ?? null, endedAtMs, record);
}
export function readAttemptResourceReceipt(db: DatabaseSync, identity: AttemptIdentity) {
  if (requireLedgerVersion(db, 0) < ATTEMPT_RESOURCE_LEDGER_VERSION) return null;
  const row = db.prepare('SELECT identity,record,conflicted FROM attempt_resource_receipts WHERE scope_id=? AND attempt_id=?').get(identity.scopeId, identity.attemptId);
  if (!row) return null;
  decodeStored(attemptIdentitySchema, row.identity, corrupt, value => sameAttemptIdentity(value, identity));
  const receipt = decodeReceipt(row.record);
  return row.conflicted === 1 ? Object.freeze({ ...receipt, conflicted: true as const }) : receipt;
}
/** Scope already authenticated by the caller. Resource values are decoded only for authorized identities. */
export async function readAgentResourceReceipts(db: DatabaseSync, scopeId: string, agentId: string, revision: number, sinceMs: number, throughMs: number,
  limit: number, budget: number, permit: (identity: AttemptIdentity) => Promise<boolean>) {
  const receipts: (AttemptResourceReceipt & { readonly conflicted?: true })[] = [];
  if (requireLedgerVersion(db, 0) < ATTEMPT_RESOURCE_LEDGER_VERSION) return { receipts, incomplete: false };
  const page = db.prepare(`SELECT attempt_id,identity,ended_at_ms FROM attempt_resource_receipts
    WHERE scope_id=? AND agent_id=? AND agent_revision=? AND ended_at_ms BETWEEN ? AND ?
      AND (ended_at_ms < ? OR attempt_id > ?)
    ORDER BY ended_at_ms DESC, attempt_id ASC LIMIT ?`);
  let end = throughMs, after = '', remaining = budget;
  while (remaining > 0) {
    const size = Math.min(limit, remaining);
    const rows = page.all(scopeId, agentId, revision, sinceMs, end, end, after, size);
    for (const row of rows) {
      end = Number(row.ended_at_ms); after = String(row.attempt_id);
      const identity = decodeStored(attemptIdentitySchema, row.identity, corrupt, value => value.scopeId === scopeId && value.attemptId === after);
      if (!await permit(identity)) continue;
      const receipt = readAttemptResourceReceipt(db, identity);
      if (receipt) receipts.push(receipt);
      if (receipts.length === limit) return { receipts, incomplete: false };
    }
    if (rows.length < size) return { receipts, incomplete: false };
    remaining -= size;
  }
  return { receipts, incomplete: true };
}
