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
export async function readAgentResourceReceipts(db: DatabaseSync, scopeId: string, agentId: string, sinceMs: number, throughMs: number, limit: number,
  permit: (identity: AttemptIdentity) => Promise<boolean>) {
  if (requireLedgerVersion(db, 0) < ATTEMPT_RESOURCE_LEDGER_VERSION) return [];
  const rows = db.prepare(`SELECT attempt_id,identity FROM attempt_resource_receipts
    WHERE scope_id=? AND agent_id=? AND ended_at_ms BETWEEN ? AND ?
    ORDER BY ended_at_ms DESC, attempt_id ASC LIMIT ?`).all(scopeId, agentId, sinceMs, throughMs, limit);
  const receipts: (AttemptResourceReceipt & { readonly conflicted?: true })[] = [];
  for (const row of rows) {
    const identity = decodeStored(attemptIdentitySchema, row.identity, corrupt, value => value.scopeId === scopeId && value.attemptId === row.attempt_id);
    if (!await permit(identity)) continue;
    const receipt = readAttemptResourceReceipt(db, identity);
    if (receipt) receipts.push(receipt);
  }
  return receipts;
}
