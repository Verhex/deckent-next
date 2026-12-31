import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { encodeEffectBinding, assertEffectTransition, claimEffectRecord, effectIntentSchema, effectRecordSchema, EffectError, type EffectIntent, type EffectRecord } from '#domain/index.js';
import { EFFECT_OPEN_STATE_SQL, ledgerTransaction } from '#adapters/core/sqlite-ledger/index.js';

/** Generic effect intents (ledger v34; producer from S6R-1). Intent is durable before the effect; state moves only by the domain rule and CAS on the stored record. */
export class SqliteEffectJournal {
  constructor(private readonly db: DatabaseSync) {}
  read(scopeId: string, commandId: string): EffectRecord | null {
    const row = this.db.prepare('SELECT target_kind,target_id,sequence,state,idempotency_key_hash,record FROM effect_intents WHERE scope_id=? AND command_id=?').get(scopeId, commandId);
    if (!row) return null;
    return SqliteEffectJournal.decode(row, scopeId, commandId);
  }
  static decode(row: Record<string, unknown>, scopeId: string, commandId: string) {
    let record: EffectRecord;
    try { record = effectRecordSchema.parse(JSON.parse(String(row.record))); } catch { throw new EffectError('EFFECT_CORRUPT'); }
    const { command } = record.intent;
    if (command.scopeId !== scopeId || command.commandId !== commandId || command.target.kind !== row.target_kind || command.target.id !== row.target_id
      || record.sequence !== row.sequence || record.state !== row.state || record.intent.idempotencyKeyHash !== row.idempotency_key_hash) throw new EffectError('EFFECT_CORRUPT');
    return record;
  }
  /** Only a validated endpoint binding proves confinement. Unclassifiable rows remain external. */
  workspaceWriter(row: Record<string, unknown>, scopeId: string, workspace: string) {
    let record: EffectRecord;
    try { record = SqliteEffectJournal.decode(row, scopeId, String(row.command_id)); }
    catch (error) { if (error instanceof EffectError && error.code === 'EFFECT_CORRUPT') return null; throw error; }
    const { command, descriptor, producer, targetBinding } = record.intent;
    const { target, operation } = command;
    if (producer?.kind !== 'attempt' || descriptor.targetKind !== target.kind || descriptor.effectClass !== 'write'
      || operation.id !== descriptor.operation.id || operation.version !== 1 || descriptor.operation.version !== 1) return null;
    let endpoint: string;
    if (target.kind === 'host-shell' && operation.id === 'host.shell.run') endpoint = `worker-sandbox:${workspace}`;
    else if (target.kind === 'workspace-file' && operation.id === 'workspace.file.write'
      && !/[:\\]/.test(target.id) && target.id.split('/').every(part => part && part !== '.' && part !== '..')) endpoint = `workspace-file:${workspace}`;
    else return null;
    const expected = createHash('sha256').update(encodeEffectBinding(descriptor, endpoint)).digest('hex');
    return targetBinding === expected ? producer.identity : null;
  }
  async loadEffect(scopeId: string, commandId: string) { return this.read(scopeId, commandId); }
  /** Settled compensation wins over later refusals; an open intent otherwise holds acceptance. One canonical result. */
  readCompensation(scopeId: string, commandId: string): EffectRecord | null {
    const original = this.read(scopeId, commandId);
    if (!original) return null;
    const target = original.intent.command.target;
    // A damaged indexed record with a missing JSON relation must never count as absent compensation.
    const damaged = this.db.prepare("SELECT command_id FROM effect_intents WHERE scope_id=? AND target_kind=? AND target_id=? AND sequence>? AND (json_valid(record)=0 OR json_extract(record,'$.intent.command.commandId') IS NOT command_id OR json_extract(record,'$.sequence') IS NOT sequence) LIMIT 1").get(scopeId, target.kind, target.id, original.sequence);
    if (damaged) throw new EffectError('EFFECT_CORRUPT');
    const row = this.db.prepare("SELECT command_id FROM effect_intents WHERE scope_id=? AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.intent.command.compensates') END)=? AND state!='refused' ORDER BY CASE state WHEN 'settled' THEN 0 ELSE 1 END,sequence DESC LIMIT 1").get(scopeId, commandId);
    return row ? this.read(scopeId, String(row.command_id)) : null;
  }
  async loadEffectCompensation(scopeId: string, commandId: string) { return this.readCompensation(scopeId, commandId); }
  async claimEffect(input: EffectIntent): Promise<EffectRecord> {
    const intent = effectIntentSchema.parse(input), { scopeId, commandId, target } = intent.command;
    return ledgerTransaction(this.db, () => {
      const existing = this.read(scopeId, commandId), record = claimEffectRecord(intent, existing, {
        keyTaken: () => !!this.db.prepare('SELECT 1 FROM effect_intents WHERE scope_id=? AND idempotency_key_hash=?').get(scopeId, intent.idempotencyKeyHash),
        open: () => {
          const row = this.db.prepare(`SELECT scope_id,command_id FROM effect_intents WHERE target_kind=? AND target_id=? AND ${EFFECT_OPEN_STATE_SQL} ORDER BY sequence DESC LIMIT 1`).get(target.kind, target.id);
          return row ? { scopeId: String(row.scope_id), commandId: String(row.command_id) } : null;
        },
        lastSequence: () => Number(this.db.prepare('SELECT MAX(sequence) AS sequence FROM effect_intents WHERE target_kind=? AND target_id=?').get(target.kind, target.id)?.sequence ?? 0) });
      if (record !== existing) this.db.prepare('INSERT INTO effect_intents(scope_id,command_id,target_kind,target_id,sequence,idempotency_key_hash,state,record) VALUES(?,?,?,?,?,?,?,?)')
        .run(scopeId, commandId, target.kind, target.id, record.sequence, intent.idempotencyKeyHash, record.state, JSON.stringify(record));
      return record;
    });
  }
  /** `within` runs in the same transaction after the record changed; what it throws keeps the previous record. */
  async saveEffect(previousInput: EffectRecord, nextInput: EffectRecord, within?: () => void): Promise<EffectRecord> {
    const previous = effectRecordSchema.parse(previousInput), next = effectRecordSchema.parse(nextInput);
    assertEffectTransition(previous, next);
    const { scopeId, commandId } = next.intent.command;
    return ledgerTransaction(this.db, () => {
      const changed = this.db.prepare('UPDATE effect_intents SET state=?,record=? WHERE scope_id=? AND command_id=? AND record=?')
        .run(next.state, JSON.stringify(next), scopeId, commandId, JSON.stringify(previous));
      if (changed.changes !== 1) throw new EffectError('EFFECT_CONFLICT');
      within?.();
      return next;
    });
  }
}
