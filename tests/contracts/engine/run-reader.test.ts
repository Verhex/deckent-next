import { DOWNGRADE_TO_V51_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { openLedgerDatabase, CURRENT_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { downgradeRunEligibilityFixtures } from '../support/legacy-run-eligibility.js';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { openSqliteAttemptStore, openSqliteInventoryReader } from '#adapters/index.js';
import { admitRunAttempts } from '../support/admission.js';
const roots: string[] = [];
let seedRoot: string | undefined, seedPath: string, seedBytes: Buffer;
// Admit once through the real durable producer, then give every case its own closed-database copy.
// Repeating unrelated bootstrap/admission I/O must not consume each reader assertion's budget.
beforeAll(async () => {
  seedRoot = await mkdtemp(join(tmpdir(), 'deckent-run-reader-seed-')); seedPath = join(seedRoot, 'ledger.db');
  const store = await openSqliteAttemptStore(seedPath, { busyTimeoutMs: 20, journalMode: 'delete', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 });
  try { await admitRunAttempts(store, [{ runId: 'r', scopeId: 's', taskId: 't', attemptId: 'a', layoutRevision: 'l', generation: 1 }]); }
  finally { store.close(); }
  seedBytes = await readFile(seedPath);
}, 30_000);
afterAll(async () => {
  if (!seedRoot) return;
  try { if (seedBytes) expect(await readFile(seedPath)).toEqual(seedBytes); }
  finally { await rm(seedRoot, { recursive: true, force: true }); }
});
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-run-reader-')); roots.push(root); const path = join(root, 'ledger.db');
  await copyFile(seedPath, path);
  expect(await readFile(path)).toEqual(seedBytes);
  return path;
}
it('reads an existing Run without mutating the ledger and never crosses scope', async () => {
  const path = await fixture(); const before = await readFile(path); const reader = await openSqliteInventoryReader(path, { busyTimeoutMs: 20 });
  try {
    expect((await reader.loadRun('s', 'r'))!.progress[0]!.phase).toBe('active');
    expect(await reader.loadRun('foreign', 'r')).toBeNull(); expect(await reader.loadRun('s', 'missing')).toBeNull();
  } finally { reader.close(); }
  expect(await readFile(path)).toEqual(before);
});
it('rejects column/snapshot revision divergence in both read-only and writable readers', async () => {
  const path = await fixture(); const db = openLedgerDatabase(path); db.exec('UPDATE runs SET list_v1=NULL,revision=99'); db.close();
  const reader = await openSqliteInventoryReader(path, { busyTimeoutMs: 20 });
  const writer = await openSqliteAttemptStore(path, { busyTimeoutMs: 20, journalMode: 'delete', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 });
  try {
    await expect(reader.loadRun('s', 'r')).rejects.toMatchObject({ code: 'RUN_STORE_CORRUPT' });
    await expect(writer.loadRun('s', 'r')).rejects.toMatchObject({ code: 'RUN_STORE_CORRUPT' });
  } finally { reader.close(); writer.close(); }
});
it('refuses opening a schema2 reader, then reads only after the writer migrates to current schema', async () => {
  const path = await fixture(); const db = new DatabaseSync(path); db.exec(`${DOWNGRADE_TO_V51_LEDGER_SQL} BEGIN IMMEDIATE; DROP INDEX acceptance_metrics_attempt; DROP TABLE acceptance_metrics; DROP INDEX IF EXISTS model_invocation_spend_unreconciled_holds; DROP TABLE IF EXISTS provider_spend_management; DROP TABLE provider_spend_audits; DROP TABLE model_invocation_spend_reservations; DROP TABLE provider_spend_accounts; DROP TABLE model_invocation_allocation_checkpoints; DROP INDEX model_invocations_allocation_identity; DROP TABLE model_invocation_cancellations; DROP TABLE model_invocation_controls; DROP INDEX model_invocations_allocation_state; DROP TABLE model_invocation_contents; DROP TABLE model_invocation_content_purges; DROP TABLE model_invocations; DROP TABLE model_invocation_allocations; DROP TABLE model_activation_receipts; DROP TABLE model_activations; DROP TABLE installation_ownership; DROP TABLE service_shutdown_commands; DROP TABLE service_shutdown_outcomes; DROP TABLE cancellation_deliveries; DROP TABLE run_workspace_custody; DROP TABLE runs; DROP TABLE run_receipts; DROP TABLE execution_pools; DROP TABLE IF EXISTS run_execution_intents; DROP TABLE IF EXISTS task_evaluation_observations; DROP TABLE IF EXISTS workspace_integrations; DROP TABLE IF EXISTS workspace_deliveries; DROP TABLE IF EXISTS workspace_adoptions; DROP TABLE IF EXISTS effect_intents; DROP TABLE IF EXISTS agent_turn_tool_calls; DROP TABLE IF EXISTS agent_turns; DROP TABLE IF EXISTS worker_event_logs; DROP TABLE IF EXISTS approval_outbox; DROP TABLE IF EXISTS approval_receipts; DROP TABLE IF EXISTS approvals; PRAGMA user_version=2; COMMIT`); db.close();
  const before = await readFile(path);
  await expect(openSqliteInventoryReader(path, { busyTimeoutMs: 20 })).rejects.toMatchObject({ code: 'ATTEMPT_STORE_VERSION' });
  expect(await readFile(path)).toEqual(before);
  const store = await openSqliteAttemptStore(path, { busyTimeoutMs: 20, journalMode: 'delete', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 });
  try { expect((await store.load('s', 'a'))!.identity.attemptId).toBe('a'); } finally { store.close(); }
  const reader = await openSqliteInventoryReader(path, { busyTimeoutMs: 20 });
  try { expect(await reader.loadRun('s', 'r')).toBeNull(); } finally { reader.close(); }
  const migrated = new DatabaseSync(path, { readOnly: true });
  try { expect(migrated.prepare('PRAGMA user_version').get()!.user_version).toBe(CURRENT_LEDGER_VERSION); } finally { migrated.close(); }
});

it('requires migration before reading schema-eleven Run snapshots and leaves inspection bytes unchanged', async () => {
  const path = await fixture(), db = openLedgerDatabase(path);
  db.exec('BEGIN IMMEDIATE'); downgradeRunEligibilityFixtures(db); db.exec(`${DOWNGRADE_TO_V51_LEDGER_SQL}  DROP INDEX acceptance_metrics_attempt; DROP TABLE acceptance_metrics; DROP INDEX IF EXISTS model_invocation_spend_unreconciled_holds; DROP TABLE IF EXISTS provider_spend_management; DROP TABLE provider_spend_audits; DROP TABLE model_invocation_spend_reservations; DROP TABLE provider_spend_accounts; DROP TABLE model_invocation_allocation_checkpoints; DROP INDEX model_invocations_allocation_identity; DROP TABLE model_invocation_cancellations; DROP TABLE model_invocation_controls; DROP INDEX model_invocations_allocation_state; DROP TABLE model_invocation_contents; DROP TABLE model_invocation_content_purges; DROP TABLE model_invocations; DROP TABLE model_invocation_allocations; DROP TABLE model_activation_receipts; DROP TABLE model_activations; DROP TABLE IF EXISTS run_execution_intents; DROP TABLE IF EXISTS task_evaluation_observations; DROP TABLE IF EXISTS workspace_integrations; DROP TABLE IF EXISTS workspace_deliveries; DROP TABLE IF EXISTS workspace_adoptions; DROP TABLE IF EXISTS effect_intents; DROP TABLE IF EXISTS agent_turn_tool_calls; DROP TABLE IF EXISTS agent_turns; DROP TABLE IF EXISTS worker_event_logs; DROP TABLE IF EXISTS approval_outbox; DROP TABLE IF EXISTS approval_receipts; DROP TABLE IF EXISTS approvals; PRAGMA user_version=11; COMMIT`); db.close();
  const before = await readFile(path), reader = await openSqliteInventoryReader(path, { busyTimeoutMs: 20 });
  try {
    await expect(reader.loadRun('s', 'r')).rejects.toMatchObject({ code: 'ATTEMPT_STORE_VERSION' });
    await expect(reader.loadRunReceipt('s', 'create-run:r')).rejects.toMatchObject({ code: 'ATTEMPT_STORE_VERSION' });
    expect((await reader.listDispatches({ schemaVersion: 1, scopeId: 's', after: null, limit: 1 })).entries).toEqual([]);
  } finally { reader.close(); }
  expect(await readFile(path)).toEqual(before);
  const writer = await openSqliteAttemptStore(path, { busyTimeoutMs: 20, journalMode: 'delete', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }); writer.close();
  const migrated = await openSqliteInventoryReader(path, { busyTimeoutMs: 20 });
  try { expect((await migrated.loadRun('s', 'r'))?.schemaVersion).toBe(4); }
  finally { migrated.close(); }
});
