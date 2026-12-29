import { ledgerTransaction } from '#adapters/core/sqlite-ledger/index.js';
import { hasRunEvidence, readRunProposal } from '#adapters/core/run-proposal-store/index.js';
import { SqliteApprovalStore } from '#adapters/core/approval-store/index.js';
import { isUnconfirmedAdmission, type IntegrityAuthority, persistedString, persistedInteger } from '#platform/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { type AgentToolSpec, counterSchema, agentToolDiagnosticSchema } from '#domain/index.js';
import { personDeniedWork, isRunIntent, isDefiniteRefusal, brainRunId, AttemptStoreError, AgentTurnStoreError, AGENT_TURN_ANSWER_MAX_BYTES, agentTurnInterruptedNote, agentTurnSteerRecordSchema, agentTurnWorkIntentSchema, type AgentTurnClaim, type AgentTurnOutcome, type AgentTurnStore,
  type AgentTurnToolCallRecord } from '#engine/index.js';

const id = persistedString(z.string().min(1).max(256)), count = counterSchema, digest = z.string().regex(/^[a-f0-9]{64}$/);
const noteText = persistedString(z.string().max(4096));
const outcomeSchema = z.strictObject({ finish: z.enum(['stop', 'length', 'cancelled', 'error']), note: noteText.nullable(), rounds: count, toolCalls: count,
  // v30 (additive, optional): a turn that accepted steered lines keeps their ids; rows without it stay byte-identical.
  answer: z.string().nullable(), answerBytes: count, appendedDigest: digest.nullable(), steer: agentTurnSteerRecordSchema.optional() })
  .refine(outcome => outcome.answer === null ? outcome.answerBytes === 0 || outcome.answerBytes > AGENT_TURN_ANSWER_MAX_BYTES
    : Buffer.byteLength(outcome.answer, 'utf8') === outcome.answerBytes && outcome.answerBytes <= AGENT_TURN_ANSWER_MAX_BYTES);
const turnSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: id, turnId: id, principalKey: id, requestDigest: digest, claimedAtMs: count,
  // Keep unresolved and admitted command IDs across finish and restart, outside the replayed answer.
  workIntent: agentTurnWorkIntentSchema.optional(),
  finishedAtMs: count.nullable(), outcome: outcomeSchema.nullable() })
  .refine(turn => (turn.finishedAtMs === null) === (turn.outcome === null));
const callSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: id, turnId: id, round: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), index: count,
  callId: id, tool: persistedString(z.string().min(1).max(64)), toolVersion: count, argsDigest: digest.nullable(), target: persistedString(z.string().max(4096)).nullable(),
  status: z.enum(['ok', 'error', 'denied', 'approval-required', 'approval-expired', 'invalid-arguments', 'duplicate', 'cancelled']), bytes: count, resultDigest: digest, atMs: count,
  // B4 (additive, optional): the row is JSON and is parsed only when written (reads count rows), so a build without the field is unaffected.
  diagnostic: agentToolDiagnosticSchema.optional() });
type Turn = z.infer<typeof turnSchema>;

function workCommands(intent: Turn['workIntent']): string[] {
  return !intent ? [] : intent.schemaVersion === 1 ? [intent.commandId] : intent.commands;
}

/** SQLite agent turn store (ledger v37). Every transition is one transaction; rows are validated when read and written. */
export class SqliteAgentTurnStore implements AgentTurnStore {
  constructor(private readonly db: DatabaseSync) {}
  close() { this.db.close(); }
  private transaction<T>(work: () => T): T {
    return ledgerTransaction(this.db, work, { failure: error => error });
  }
  private load(scopeId: string, turnId: string): Turn | null {
    const row = this.db.prepare('SELECT scope_id,turn_id,principal_key,request_digest,state,record FROM agent_turns WHERE scope_id=? AND turn_id=?')
      .get(scopeId, turnId) as Record<string, unknown> | undefined;
    if (!row) return null;
    try {
      const turn = turnSchema.parse(JSON.parse(String(row['record'])));
      if (turn.scopeId !== row['scope_id'] || turn.turnId !== row['turn_id'] || turn.principalKey !== row['principal_key'] || turn.requestDigest !== row['request_digest']
        || row['state'] !== (turn.outcome ? 'finished' : 'running')) throw new Error();
      return turn;
    } catch { throw new AgentTurnStoreError('AGENT_TURN_CORRUPT'); }
  }
  private guard<T>(work: () => T): T {
    try { return work(); }
    catch (error) {
      if (error instanceof AgentTurnStoreError || error instanceof AttemptStoreError && error.code === 'ATTEMPT_STORE_OUTCOME_UNKNOWN') throw error;
      // A record that fails its schema on write is the caller's invalid input, not an unavailable store.
      throw new AgentTurnStoreError(error instanceof z.ZodError ? 'AGENT_TURN_INVALID' : 'AGENT_TURN_UNAVAILABLE');
    }
  }
  private onlyReads(scope: string, turn: string, expected: number, tools: readonly AgentToolSpec[]) {
    // A count alone cannot distinguish a read from an admission. Missing or damaged receipts prove nothing.
    let reads = 0;
    for (const row of this.db.prepare('SELECT record FROM agent_turn_tool_calls WHERE scope_id=? AND turn_id=?').iterate(scope, turn)) {
      let call;
      try { call = callSchema.parse(JSON.parse(String(row['record']))); } catch { return false; }
      if (call.scopeId !== scope || call.turnId !== turn || !tools.some(tool => tool.name === call.tool && tool.version === call.toolVersion)) return false;
      reads++;
    }
    return reads === expected;
  }
  async claim(claim: AgentTurnClaim, reads?: readonly AgentToolSpec[]) {
    return this.guard(() => this.transaction(() => {
      const current = this.load(claim.scopeId, claim.turnId);
      if (current) {
        if (current.principalKey !== claim.principalKey || current.requestDigest !== claim.requestDigest) throw new AgentTurnStoreError('AGENT_TURN_CONFLICT');
        if (!current.outcome) throw new AgentTurnStoreError('AGENT_TURN_IN_PROGRESS');
        return { status: 'finished' as const, outcome: Object.freeze(current.outcome) as AgentTurnOutcome,
          ...(current.outcome.note && current.outcome.toolCalls > 0 && current.outcome.rounds > 0
            && reads && this.onlyReads(claim.scopeId, claim.turnId, current.outcome.toolCalls, reads) && { readOnly: true }) };
      }
      const turn = turnSchema.parse({ schemaVersion: 1, scopeId: claim.scopeId, turnId: claim.turnId, principalKey: claim.principalKey,
        requestDigest: claim.requestDigest, claimedAtMs: claim.claimedAtMs, finishedAtMs: null, outcome: null });
      this.db.prepare('INSERT INTO agent_turns(scope_id,turn_id,principal_key,request_digest,state,record) VALUES(?,?,?,?,?,?)')
        .run(turn.scopeId, turn.turnId, turn.principalKey, turn.requestDigest, 'running', JSON.stringify(turn));
      return { status: 'new' as const };
    }));
  }
  // Read and remove under one writer lock. An exception or missing record alone never proves refusal: the planning call must also have
  // ended with a definite code. A setup intent that a person has not started has no admission in progress.
  private workOutcome(scope: string, command: string, integrity?: IntegrityAuthority, reason?: string) {
    const record = readRunProposal(this.db, scope, command);
    if (!record || isRunIntent(record)) return (record ? record.status !== 'starting' : !!reason && isDefiniteRefusal(reason))
      && !hasRunEvidence(this.db, scope, command, brainRunId({ scopeId: scope, commandId: command })) ? 'refused' : 'unknown';
    // readRunProposal validates the accepted receipt, proposal binding and authority together.
    if (record.status === 'accepted') return 'accepted';
    if (hasRunEvidence(this.db, scope, command, record.proposal.runId)) return 'unknown';
    if (record.status === 'rejected' && !isUnconfirmedAdmission(record.reason ?? '')) return 'refused';
    return integrity && personDeniedWork(new SqliteApprovalStore(this.db), integrity, scope, command, record.proposal.runId) ? 'refused' : 'unknown';
  }
  async recordWorkIntent(scopeId: string, turnId: string, commandId: string, language: string, disposition?: 'refused', integrity?: IntegrityAuthority, reason?: string) {
    return this.guard(() => this.transaction(() => {
      const turn = this.load(scopeId, turnId);
      if (!turn || turn.outcome) throw new AgentTurnStoreError('AGENT_TURN_CONFLICT');
      const commands = new Set(workCommands(turn.workIntent));
      if (disposition === 'refused') {
        const outcome = this.workOutcome(scopeId, commandId, integrity, reason);
        if (outcome !== 'refused') return outcome;
        commands.delete(commandId);
      } else commands.add(commandId);
      const workIntent = commands.size ? { schemaVersion: 2, commands: [...commands], language } : undefined;
      const running = turnSchema.parse({ ...turn, workIntent });
      // Refuse dispatch before a recovery note would exceed the existing durable limit.
      if (running.workIntent) noteText.parse(agentTurnInterruptedNote(language, [...commands].join(', ')));
      const updated = this.db.prepare("UPDATE agent_turns SET record=? WHERE scope_id=? AND turn_id=? AND state='running'")
        .run(JSON.stringify(running), scopeId, turnId);
      if (updated.changes !== 1) throw new AgentTurnStoreError('AGENT_TURN_CONFLICT');
      // The index trigger keeps a command without a proposal record; the refusal proven above is what retires it.
      if (disposition === 'refused') this.db.prepare('DELETE FROM work_turns WHERE scope_id=? AND turn_id=? AND command_id=?').run(scopeId, turnId, commandId);
      return disposition;
    }));
  }
  async recordToolCall(record: AgentTurnToolCallRecord) {
    this.guard(() => this.transaction(() => {
      const turn = this.load(record.scopeId, record.turnId);
      if (!turn || turn.outcome) throw new AgentTurnStoreError('AGENT_TURN_CONFLICT');
      const parsed = callSchema.parse({ schemaVersion: 1, ...record });
      if (this.db.prepare('SELECT 1 FROM agent_turn_tool_calls WHERE scope_id=? AND turn_id=? AND round=? AND call_index=?')
        .get(parsed.scopeId, parsed.turnId, parsed.round, parsed.index)) throw new AgentTurnStoreError('AGENT_TURN_CONFLICT');
      this.db.prepare('INSERT INTO agent_turn_tool_calls(scope_id,turn_id,round,call_index,record) VALUES(?,?,?,?,?)')
        .run(parsed.scopeId, parsed.turnId, parsed.round, parsed.index, JSON.stringify(parsed));
    }));
  }
  async finish(scopeId: string, turnId: string, outcome: AgentTurnOutcome, atMs: number) {
    this.guard(() => this.transaction(() => {
      const turn = this.load(scopeId, turnId);
      if (!turn || turn.outcome) throw new AgentTurnStoreError('AGENT_TURN_CONFLICT');
      const finished = turnSchema.parse({ ...turn, finishedAtMs: atMs, outcome });
      const updated = this.db.prepare("UPDATE agent_turns SET state='finished',record=? WHERE scope_id=? AND turn_id=? AND state='running'")
        .run(JSON.stringify(finished), scopeId, turnId);
      if (updated.changes !== 1) throw new AgentTurnStoreError('AGENT_TURN_CONFLICT');
    }));
  }
  async interruptRunning(atMs: number, language?: string) {
    return this.guard(() => this.transaction(() => {
      const rows = this.db.prepare("SELECT scope_id,turn_id FROM agent_turns WHERE state='running'").all() as { scope_id: string; turn_id: string }[];
      const corrupt: { scopeId: string; turnId: string }[] = [];
      for (const row of rows) {
        let turn: Turn;
        try { turn = this.load(row.scope_id, row.turn_id)!; }
        catch (error) {
          if (!(error instanceof AgentTurnStoreError) || error.code !== 'AGENT_TURN_CORRUPT') throw error;
          corrupt.push(Object.freeze({ scopeId: row.scope_id, turnId: row.turn_id })); continue;
        }
        const calls = (this.db.prepare('SELECT count(*) AS n FROM agent_turn_tool_calls WHERE scope_id=? AND turn_id=?').get(row.scope_id, row.turn_id) as { n: number }).n;
        const finished = turnSchema.parse({ ...turn, finishedAtMs: atMs, outcome: { finish: 'error', note: agentTurnInterruptedNote(turn.workIntent?.language ?? language, workCommands(turn.workIntent).join(', ')),
          rounds: 0, toolCalls: calls,
          answer: null, answerBytes: 0, appendedDigest: null } });
        this.db.prepare("UPDATE agent_turns SET state='finished',record=? WHERE scope_id=? AND turn_id=? AND state='running'").run(JSON.stringify(finished), row.scope_id, row.turn_id);
      }
      return Object.freeze({ interrupted: rows.length - corrupt.length, corrupt: Object.freeze(corrupt) });
    }));
  }
}
