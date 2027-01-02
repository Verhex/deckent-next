import { inspectWork } from './work.js';
import type { DatabaseSync } from 'node:sqlite';
import { CatalogEvolutionError, encodeDeckentJson, type JsonValue } from '#domain/index.js';
import { catalogEvolutionPassSchema, catalogEvolutionWindowSchema, type CatalogEvolutionPass, type CatalogEvolutionStore, type CatalogEvolutionWindow } from '#engine/index.js';
import { sha256 } from '#platform/index.js';
import { ledgerTransaction, openLedgerDatabase, openSqliteLedger, readCurrentMetricRows, requireLedgerVersion, CATALOG_EVOLUTION_LEDGER_VERSION, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
import { readAgentResourceReceipts } from '#adapters/core/sqlite-ledger/index.js';

type ResourcePermission = Parameters<typeof readAgentResourceReceipts>[8];

const corrupt = () => new CatalogEvolutionError('CATALOG_EVOLUTION_CORRUPT');
/**
 * Core SQLite adapter of the S8-2 pass store on the shared ledger (v69; S8-3 per-key windows v70). The pass record is rebuildable state, sealed by its own digest (a tampered
 * record is corrupt, never a silent restart); its position only moves forward and is never deleted (ledger triggers). Metric rows come from the
 * digest-checked metrics reader of the same ledger.
 */
class SqliteCatalogEvolutionStore implements CatalogEvolutionStore {
  constructor(private readonly db: DatabaseSync, private readonly permitResource?: ResourcePermission) {}
  async inspectWork(...args: Parameters<CatalogEvolutionStore['inspectWork']>) { return inspectWork(this.db, ...args); }
  async readAgentResources(scopeId: string, agentId: string, revision: number, sinceMs: number, throughMs: number, limit: number, budget: number) {
    if (!this.permitResource) return { receipts: [], incomplete: false };
    return readAgentResourceReceipts(this.db, scopeId, agentId, revision, sinceMs, throughMs, limit, budget, this.permitResource);
  }
  async recentRows(scopeId: string, limit: number, upTo?: number) { return readCurrentMetricRows(this.db, scopeId, limit, { upTo: upTo ?? null }); }
  async rowsAfter(scopeId: string, after: number, limit: number) { return readCurrentMetricRows(this.db, scopeId, limit, { after }); }
  async lastPass(scopeId: string): Promise<CatalogEvolutionPass | null> {
    const row = this.db.prepare('SELECT position,record FROM catalog_evolution_positions WHERE scope_id=?').get(scopeId);
    if (!row) return null;
    try {
      const sealed = JSON.parse(String(row['record'])) as { record: unknown; digest: string }, record = catalogEvolutionPassSchema.parse(sealed.record);
      if (sha256(encodeDeckentJson(record as unknown as JsonValue)) !== sealed.digest || record.scopeId !== scopeId || record.position !== row['position']) throw corrupt();
      return record;
    } catch { throw corrupt(); }
  }
  /** S8-3 (v70): the cached windows of these keys, each sealed by its own digest (a tampered window is corrupt, never silently rebuilt). */
  async windows(scopeId: string, keyDigests: readonly string[]) {
    const out = new Map<string, CatalogEvolutionWindow>(), read = this.db.prepare('SELECT record FROM catalog_evolution_windows WHERE scope_id=? AND key_digest=?');
    for (const keyDigest of new Set(keyDigests)) {
      const row = read.get(scopeId, keyDigest);
      if (!row) continue;
      try {
        const sealed = JSON.parse(String(row['record'])) as { record: unknown; digest: string }, value = catalogEvolutionWindowSchema.parse(sealed.record);
        if (sha256(encodeDeckentJson(value as unknown as JsonValue)) !== sealed.digest || value.scopeId !== scopeId || value.keyDigest !== keyDigest) throw corrupt();
        out.set(keyDigest, value);
      } catch { throw corrupt(); }
    }
    return out;
  }
  async recordPass(record: CatalogEvolutionPass, expected: number, windows: readonly CatalogEvolutionWindow[] = []) {
    const value = catalogEvolutionPassSchema.parse(record), sealed = JSON.stringify({ record: value, digest: sha256(encodeDeckentJson(value as unknown as JsonValue)) });
    ledgerTransaction(this.db, () => {
      const current = this.db.prepare('SELECT position FROM catalog_evolution_positions WHERE scope_id=?').get(value.scopeId);
      if (Number(current?.['position'] ?? 0) !== expected || value.previousPosition !== expected || value.position <= expected) throw new CatalogEvolutionError('CATALOG_EVOLUTION_POSITION_CONFLICT');
      this.db.prepare(current ? 'UPDATE catalog_evolution_positions SET position=?,record=? WHERE scope_id=?' : 'INSERT INTO catalog_evolution_positions(position,record,scope_id) VALUES(?,?,?)')
        .run(value.position, sealed, value.scopeId);
      const upsert = this.db.prepare('INSERT INTO catalog_evolution_windows(scope_id,key_digest,record) VALUES(?,?,?) ON CONFLICT(scope_id,key_digest) DO UPDATE SET record=excluded.record');
      for (const input of windows) {
        const window = catalogEvolutionWindowSchema.parse(JSON.parse(JSON.stringify(input))); // plain JSON: an absent cause is no key
        if (window.scopeId !== value.scopeId) throw corrupt();
        upsert.run(window.scopeId, window.keyDigest, JSON.stringify({ record: window, digest: sha256(encodeDeckentJson(window as unknown as JsonValue)) }));
      }
    }, { failure: error => error });
  }
  close() { this.db.close(); }
}
/** Reads never migrate or take the write lock; the pass (the runtime service) is the only writer. */
export function openSqliteCatalogEvolutionStore(path: string, options: SqliteLedgerOptions, access: 'read' | 'write', permitResource?: ResourcePermission): CatalogEvolutionStore {
  if (access === 'write') return new SqliteCatalogEvolutionStore(openSqliteLedger(path, options, 'forbid'));
  const db = openLedgerDatabase(path, { readOnly: true, timeout: options.busyTimeoutMs });
  try { requireLedgerVersion(db, CATALOG_EVOLUTION_LEDGER_VERSION); return new SqliteCatalogEvolutionStore(db, permitResource); } catch (error) { db.close(); throw error; }
}
