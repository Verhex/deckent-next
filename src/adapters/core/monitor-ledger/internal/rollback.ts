import type { DatabaseSync } from 'node:sqlite';
import { verifyAuditRecord, type MonitorLedgerRun } from '#engine/index.js';
import { productResourcePath, type ResolvedConfig } from '#platform/index.js';
import { openLocalIntegrityAuthority } from '#adapters/core/local-keyring/index.js';
import { rollbackStarted } from '#adapters/core/git-patch/index.js';
type Receipt = NonNullable<MonitorLedgerRun['deliveryReceipts']>[number];
export interface RollbackEvidence {
  rollback?(input: unknown, eventId: string, scopeId: string): Readonly<{ runId: string; taskId: string; attemptId: string; deliveryCommandId: string }> | null;
  started?(ref: string): boolean;
  output?(attemptId: string): boolean;
  unreadable?(): void;
}
export async function rollbackEvidence(config: ResolvedConfig, key?: Awaited<ReturnType<typeof openLocalIntegrityAuthority>> | null) {
  const authority = key === undefined ? await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile, false).catch(() => null) : key;
  const root = productResourcePath(config.productLayout, 'workspaces');
  return {
    started: (ref: string) => rollbackStarted(root, ref),
    rollback(input: unknown, eventId: string, scopeId: string) {
      if (!authority) return null;
      try {
        const { event } = verifyAuditRecord(input, authority);
        return event.scopeId === scopeId && event.eventId === eventId && event.subject.kind === 'delivery-rolled-back' ? event.subject : null;
      } catch { return null; }
    },
  };
}

/** One sealed reversal ends exactly one publication. A journal alone can block a write, never authorize one. */
export function fileRollbacks(db: DatabaseSync, histories: Map<string, Receipt[]>, proof: RollbackEvidence, damaged?: Set<string>) {
  const scopes = new Map<string, Map<string, Receipt>>();
  for (const history of histories.values()) for (const value of history) {
    const { identity, receipt } = value;
    if (!identity || receipt.state !== 'delivered' || !receipt.commandId || proof.output?.(identity.attemptId) === false
      || 'application' in receipt && receipt.application === 'reference-only') continue;
    const commands = scopes.get(identity.scopeId) ?? new Map<string, Receipt>();
    commands.set(receipt.commandId, value); scopes.set(identity.scopeId, commands);
  }
  const undone = new Set<Receipt>(), uncertain = new Set<Receipt>();
  for (const [scopeId, commands] of scopes) {
    for (const row of db.prepare(`SELECT event_id,record,CASE WHEN json_valid(record) THEN json_extract(record,'$.event.subject.deliveryCommandId') END AS delivery
      FROM audit_events WHERE scope_id=? AND kind='delivery-rolled-back' AND (delivery IS NULL OR delivery IN (SELECT value FROM json_each(?)))`)
      .iterate(scopeId, JSON.stringify([...commands.keys()]))) {
      const value = commands.get(String(row.delivery)), id = value?.identity;
      if (!value || !id) { proof.unreadable?.(); continue; }
      const event = proof.rollback?.(JSON.parse(String(row.record)), String(row.event_id), scopeId);
      if (!event || event.deliveryCommandId !== row.delivery || event.runId !== id.runId || event.taskId !== id.taskId || event.attemptId !== id.attemptId) {
        uncertain.add(value); damaged?.add(id.runId);
      } else undone.add(value);
    }
  }
  for (const [key, history] of histories) histories.set(key, history.map(value => {
    const { identity, receipt } = value;
    if (!identity || receipt.state !== 'delivered') return value;
    const state = uncertain.has(value) ? 'rolling-back' : undone.has(value) ? 'rolled-back'
      : 'application' in receipt && receipt.application === 'working-tree' && receipt.targetRef && proof.started?.(receipt.targetRef) ? 'rolling-back' : null;
    return state ? Object.freeze({ identity, receipt: Object.freeze({ ...receipt, state }) }) : value;
  }));
}

