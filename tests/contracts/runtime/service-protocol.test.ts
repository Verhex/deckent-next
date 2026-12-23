import { describe, expect, it } from 'vitest';
import { createRuntimeServiceClient, runtimeRunListResultSchema, RuntimeServiceProtocolError, classifyRuntimeServiceOperation, isRuntimeServiceStreamingOperation, parseRuntimeServiceResponse, runtimeServiceOperationSchema,
  runtimeServiceRequestSchema, runtimeServiceResponseSchema, runtimeServiceResultCapacity, runtimeServiceStreamFrameSchema, runtimeServiceEventFrameSchema,
  isRuntimeServiceTurnOperation, runtimeServiceLifecycleRequestSchema, RUNTIME_SERVICE_LIFECYCLE_VERSIONS, RUNTIME_SERVICE_SCHEMA_VERSION } from '../../../src/engine/core/runtime/index.js';
import { CHAT_TURN_RESULT_NOTICES, chatTurnResultSchema, permissionModeViewSchema } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { approvalCommandSchema } from '#engine/index.js';

const operations = ['renewApproval', 'listApprovals', 'inspectApproval', 'decideApproval', 'createRun', 'proposeRun', 'inspectRunProposal', 'reserveRunTasks', 'executeTask', 'evaluateTask', 'inspectRun', 'inspectInventory',
  'requestRunCancellation', 'deliverRunCancellation', 'reconcileAttempt', 'recoverCancellations', 'describeService', 'shutdownService',
  'invokeModel', 'inspectModelInvocation', 'purgeModelInvocationContent', 'cancelModelInvocation', 'inspectProviderSpendAccount', 'auditProviderSpendAccount', 'manageProviderSpend',
  'invokeModelStream', 'chatTurn', 'cancelChatTurn', 'steerChatTurn', 'findWorkspaceFiles', 'attachWorkspaceFile', 'executeOperation', 'compensateOperation', 'inspectOperation',
  'inspectPermissionMode', 'setPermissionMode', 'inspectScratch', 'clearScratch', 'clearSessionStanding', 'setSecret', 'deleteSecret', 'switchSecretStore', 'enqueueTargetQueueRollback', 'enqueueTargetQueue', 'inspectTargetQueue', 'listTargetQueue', 'challengeTargetQueue', 'answerTargetQueue', 'executeTargetQueue',
  'listProjects', 'inspectWorkers', 'followSurfaceEvents', 'listRuns'] as const;
const reference = { providerId: 'provider', providerVersion: 1, modelId: 'model', modelVersion: 1 };
const binding = { encodingVersion: 1, algorithm: 'sha256', digest: 'a'.repeat(64) };
const invocation = {
  schemaVersion: 1, commandId: 'command-1', scopeId: 'scope-1', reference, catalogRevision: 'catalog-1', expectedBinding: binding,
  nativeRequest: { model: 'native-model', messages: [{ role: 'user', content: 'bounded' }] },
};
const inspection = { schemaVersion: 2, scopeId: 'scope-1', invocationId: 'invocation-1', reference };
const cancellation = { schemaVersion: 1, commandId: 'cancel-1', scopeId: 'scope-1', targetCommandId: 'command-1', reference,
  expectedRequestDigest: 'a'.repeat(64) };
const spendAudit = { schemaVersion: 1, commandId: 'audit-1', scopeId: 'scope-1', budgetId: 'budget-1', budgetRevision: 1,
  expectedCheckpointDigest: 'b'.repeat(64) };
function expectProtocolError(call: () => void, code: RuntimeServiceProtocolError['code']): void {
  try { call(); } catch (error) { expect(error).toMatchObject({ code }); return; }
  throw new Error(`Expected ${code}`);
}

describe('runtime service protocol', () => {
  it('treats the old inventory fallback as uncertain on writes only', async () => {
    const client = createRuntimeServiceClient<Record<string, (input: unknown) => Promise<unknown>>>({
      attempt: async () => { throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE'); },
      readPolicy: async () => null, wait: async () => undefined, mapFailure: error => error });
    await expect(client.decideApproval({ schemaVersion: 1, scopeId: 's', approvalId: 'a', commandId: 'c',
      expectedRevision: 0, decision: 'deny', reason: 'reviewed' })).rejects.toMatchObject({ code: 'DECISION_OUTCOME_UNKNOWN' });
    for (const operation of ['requestRunCancellation', 'deliverRunCancellation'])
      await expect(client[operation]!({})).rejects.toMatchObject({ code: 'ATTEMPT_STORE_OUTCOME_UNKNOWN' });
    await expect(client.proposeRun!({})).rejects.toMatchObject({ code: 'RUN_PROPOSAL_OUTCOME_UNKNOWN' });
    await expect(client.inspectRun!({})).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
  });

  it('replaces a v34 restart reply including its unsafe new-work hint in the requested language', async () => {
    const note = 'The turn was interrupted by a runtime service restart; the tool calls it settled are recorded. Send the request again as a new turn.\n/do go';
    const client = createRuntimeServiceClient({ attempt: async () => ({ schemaVersion: 1, turnId: 'old', finish: 'error', reason: 'unknown',
      rounds: 0, toolCalls: 0, note, answer: null, answerBytes: 0, replayed: true, recorded: true, notices: [], steer: { joined: [], returned: [] } }),
      readPolicy: async () => null, wait: async () => undefined, mapFailure: error => error });
    const replay = await client.chatTurn({ schemaVersion: 1, turnId: 'old', scopeId: 's', language: 'tr', messages: [{ role: 'user', content: 'go' }] }, () => {});
    expect(replay.note).toContain('kayıtlı işleri');
    expect(replay.note).not.toMatch(/new turn|\/do/u);
  });

  it('guards old v34 live and replay replies after work, including a lost admission receipt', async () => {
    const note = 'Check the receipt.\nYeniden planlamak için isteğinizi düzenleyip çalıştırın:\n/do satın al';
    const command = 'propose-work-7cd1ed40e5972b85d0c683f2a030b10f12fd53ee';
    for (const state of ['admitted', 'uncertain', 'replay', 'read']) {
      const replayed = state === 'replay', answer = 'Send it again.';
      const client = createRuntimeServiceClient({ attempt: async (_op, _input, _delivery, _signal, _delta, _version, emit) => {
        if (state === 'admitted') emit!({ kind: 'work', phase: 'admitted', callId: 'call_1', runId: 'purchase' });
        if (state === 'uncertain') emit!({ kind: 'message', message: { role: 'tool', name: 'propose_work', toolCallId: 'call_1',
          content: '[deckent] propose_work: error=RUN_PROPOSAL_OUTCOME_UNKNOWN Command id: ' + command } });
        if (!replayed) { emit!({ kind: 'text', text: 'Send it ' }); emit!({ kind: 'text', text: 'again.' }); }
        return { schemaVersion: 1, turnId: 'turn-1', finish: 'stop', rounds: 1, toolCalls: 1, note,
          answer, answerBytes: answer.length, replayed, recorded: true, notices: [], steer: { joined: [], returned: [] } };
      }, readPolicy: async () => null, wait: async () => undefined, mapFailure: error => error });
      let shown = '';
      const result = await client.chatTurn({ schemaVersion: 1, turnId: 'turn-1', scopeId: 'scope', language: 'tr',
        messages: [{ role: 'user', content: 'go' }] }, event => { if (event.kind === 'text') shown += event.text; });
      if (state === 'read') {
        expect(result.note).toBe(note);
        expect(shown).toBe(answer);
      } else {
        expect(result.note).toContain('Check the receipt.');
        expect([shown, result.answer, result.note].join(' ')).not.toMatch(/again|\/do|yeniden planla/iu);
        if (!replayed) expect(result.note).toContain(command);
      }
    }
  });

  it('carries only the separate MCP channel at v27; old lifecycle cannot erase the actor and old mutations are refused', () => {
    const request = { schemaVersion: 34, requestId: 'r', operation: 'inspectProviderSpendAccount', channel: 'mcp',
      input: { schemaVersion: 1, scopeId: 'scope-1', current: true }, delivery: { maxResultBytes: 4096 } };
    expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
    for (const channel of ['terminal', 'owner', { issuer: 'forged' }]) expect(runtimeServiceRequestSchema.safeParse({ ...request, channel }).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 33 }).success).toBe(false);
    const lifecycle = { schemaVersion: 34, requestId: 'r', operation: 'describeService', input: {}, channel: 'mcp' };
    expect(runtimeServiceLifecycleRequestSchema.safeParse(lifecycle).success).toBe(true);
    expect(runtimeServiceLifecycleRequestSchema.parse({ ...lifecycle, schemaVersion: 33 }).channel).toBe('mcp');
    expect(runtimeServiceLifecycleRequestSchema.safeParse({ ...lifecycle, schemaVersion: 25 }).success).toBe(false);
  });
  it('carries source-free bounded queue commands at v29+ and refuses injected authority and older mutations', () => {
    const input = { schemaVersion: 1, commandId: 'queue', identity: { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' }, target: { kind: 'git-ref', id: 'refs/heads/integration' } };
    const request = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request', operation: 'enqueueTargetQueue', input, delivery: { maxResultBytes: 4096 } };
    expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
    for (const extra of [{ actor: 'human' }, { sourceRoot: '/forged' }, { confirmed: true }, { model: 'forged' }]) expect(runtimeServiceRequestSchema.safeParse({ ...request, input: { ...input, ...extra } }).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 30 }).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...request, delivery: undefined }).success).toBe(false);
  });
  it('accepts exactly the current v34 operation allowlist', async () => {
    for (const operation of operations) expect(runtimeServiceOperationSchema.parse(operation)).toBe(operation);
    expect(() => runtimeServiceOperationSchema.parse('shutdown')).toThrow();
    expect(classifyRuntimeServiceOperation('invokeModel')).toBe('execution');
    expect(classifyRuntimeServiceOperation('invokeModelStream')).toBe('execution');
    expect(operations.filter(isRuntimeServiceStreamingOperation)).toEqual(['invokeModelStream']);
    expect(operations.filter(isRuntimeServiceTurnOperation)).toEqual(['chatTurn']);
    expect(classifyRuntimeServiceOperation('chatTurn')).toBe('execution');
    expect(classifyRuntimeServiceOperation('cancelChatTurn')).toBe('control');
    expect(classifyRuntimeServiceOperation('inspectModelInvocation')).toBe('control');
    expect(classifyRuntimeServiceOperation('purgeModelInvocationContent')).toBe('control');
    expect(classifyRuntimeServiceOperation('cancelModelInvocation')).toBe('control');
    expect(classifyRuntimeServiceOperation('inspectProviderSpendAccount')).toBe('control');
    expect(classifyRuntimeServiceOperation('auditProviderSpendAccount')).toBe('control');
    expect(runtimeServiceOperationSchema.options).toEqual(operations);
    const input = { schemaVersion: 1, scopeId: 's', filter: 'attention', limit: 1, after: null };
    const request = { schemaVersion: 34, requestId: 'r', channel: 'desktop', operation: 'listRuns', input, delivery: { maxResultBytes: 1024 } };
    expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
    expect(classifyRuntimeServiceOperation('listRuns')).toBe('control');
    const cursor = { scopeId: 's', filter: 'attention', section: 'open', runId: 'r', openSet: 'a'.repeat(64), tag: 'b'.repeat(64) };
    const row = { runId: 'r', revision: 0, state: 'parked', blocker: 'parked', unresolvedEffects: false, attention: true };
    const page = { schemaVersion: 1, scopeId: 's', filter: 'attention', total: 2, runs: [row], truncated: true, nextAfter: cursor,
      workers: 'truncated', unreadable: { runs: 0, approvals: 0, dispatches: 0 } };
    expect(runtimeRunListResultSchema.parse(page)).toEqual(page);
    for (const change of [{ total: 0 }, { nextAfter: null }, { workers: 'denied' }, { workers: undefined }, { runs: [row, row] },
      { runs: [{ ...row, text: 'private' }] }, { runs: [{ ...row, attention: false }] }, { nextAfter: { ...cursor, runId: 'other' } }])
      expect(runtimeRunListResultSchema.safeParse({ ...page, ...change }).success).toBe(false);
    const client = createRuntimeServiceClient({ attempt: async () => page, readPolicy: async () => null, wait: async () => undefined, mapFailure: error => error });
    for (const scopeId of ['s', 'other']) await expect(client.listRuns({ schemaVersion: 1, scopeId, filter: 'all', limit: 1, after: null }))
      .rejects.toMatchObject({ code: 'RUNTIME_SERVICE_TRANSPORT' });
    for (const change of [{ actor: 'caller' }, { limit: 0 }, { limit: 1.5 }, { filter: 'all-companies' }, { after: -1 },
      { after: { ...cursor, scopeId: 'other' } }, { after: { ...cursor, filter: 'all' } }, { after: { ...cursor, rowid: 2 } }])
      expect(runtimeServiceRequestSchema.safeParse({ ...request, input: { ...input, ...change } }).success).toBe(false);
    for (const change of [{ delivery: undefined }, { schemaVersion: 33 }])
      expect(runtimeServiceRequestSchema.safeParse({ ...request, ...change }).success).toBe(false);
  });

  it('carries the v16 scratch operations (SCR-A): bounded delivery, strict input of scope and session, never in v15', () => {
    const query = { schemaVersion: 1, scopeId: 'scope-1', sessionId: 'session-1' };
    for (const operation of ['inspectScratch', 'clearScratch'] as const) {
      const request = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation, input: query, delivery: { maxResultBytes: 4096 } };
      expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
      expect(classifyRuntimeServiceOperation(operation)).toBe('control');
      for (const invalid of [{ ...request, delivery: undefined }, { ...request, schemaVersion: 20 }, { ...request, input: { ...query, sessionId: '' } },
        { ...request, input: { ...query, principal: 'someone' } }, { ...request, input: { schemaVersion: 1, scopeId: 'scope-1' } }]) {
        expect(runtimeServiceRequestSchema.safeParse(invalid).success).toBe(false);
      }
    }
  });

  it('carries the store switch (SECRET-STORE-SWITCH): bounded delivery, no actor field, a registered-store id grammar and an explicit downgrade flag', () => {
    const request = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'switchSecretStore', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1', to: 'core.secret-store.encrypted-file@1', confirmDowngrade: false } };
    expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 24 }).success).toBe(false);
    expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
    expect(classifyRuntimeServiceOperation('switchSecretStore')).toBe('control');
    for (const invalid of [{ ...request, delivery: undefined }, { ...request, input: { ...request.input, principal: 'someone' } },
      { ...request, input: { ...request.input, to: 'secrets.json' } }, { ...request, input: { ...request.input, confirmDowngrade: 'yes' } },
      { ...request, input: { schemaVersion: 1, scopeId: 'scope-1', to: 'core.secret-store.file@1' } }]) {
      expect(runtimeServiceRequestSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('carries the v18 secret operations (SECRET-WRITE): bounded delivery, no actor field, a bounded value only on set, never in v17', () => {
    const set = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'setSecret', input: { schemaVersion: 1, scopeId: 'scope-1', name: 'PROVIDER_TOKEN', value: 'v' },
      delivery: { maxResultBytes: 4096 } };
    const remove = { ...set, operation: 'deleteSecret', input: { schemaVersion: 1, scopeId: 'scope-1', name: 'PROVIDER_TOKEN' } };
    for (const request of [set, remove]) {
      expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
      expect(classifyRuntimeServiceOperation(request.operation as 'setSecret')).toBe('control');
      expect(runtimeServiceRequestSchema.safeParse({ ...request, delivery: undefined }).success).toBe(false);
      expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 20 }).success).toBe(false);
      expect(runtimeServiceRequestSchema.safeParse({ ...request, input: { ...request.input, principal: 'someone' } }).success).toBe(false);
      expect(runtimeServiceRequestSchema.safeParse({ ...request, input: { ...request.input, name: 'lower-case' } }).success).toBe(false);
    }
    expect(runtimeServiceRequestSchema.safeParse({ ...remove, input: { ...remove.input, value: 'v' } }).success).toBe(false);
    for (const value of ['', 'x'.repeat(65_537), 42]) expect(runtimeServiceRequestSchema.safeParse({ ...set, input: { ...set.input, value } }).success).toBe(false);
    // A refused shape never echoes the value: the protocol collapses every input issue into one code.
    const refused = runtimeServiceRequestSchema.safeParse({ ...set, input: { ...set.input, value: 'x'.repeat(65_537) } });
    expect(refused.success ? '' : JSON.stringify(refused.error.issues)).not.toContain('xxxx');
  });

  it('streams an invocation with bounded delivery and strict ordered delta frames', () => {
    const stream = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'invokeModelStream', input: invocation, delivery: { maxResultBytes: 1 } };
    expect(runtimeServiceRequestSchema.parse(stream)).toEqual(stream);
    expect(() => runtimeServiceRequestSchema.parse({ ...stream, delivery: undefined })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...stream, input: { ...invocation, extra: true } })).toThrow();
    const frame = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', kind: 'delta', sequence: 0, deltas: [{ kind: 'reasoning', text: 'a' }, { kind: 'text', text: 'b' }] };
    expect(runtimeServiceStreamFrameSchema.parse(frame)).toEqual(frame);
    for (const invalid of [{ ...frame, deltas: [] }, { ...frame, deltas: [{ kind: 'text', text: '' }] }, { ...frame, deltas: [{ kind: 'tool', text: 'x' }] },
      { ...frame, sequence: -1 }, { ...frame, extra: 1 }, { ...frame, schemaVersion: 20 },
      { ...frame, deltas: Array.from({ length: 257 }, () => ({ kind: 'text', text: 'x' })) }]) {
      expect(runtimeServiceStreamFrameSchema.safeParse(invalid).success).toBe(false);
    }
    // A delta frame is never a response.
    expect(runtimeServiceResponseSchema.safeParse(frame).success).toBe(false);
  });

  it('admits a chat turn only with bounded delivery and a history that ends with the user, and carries its events in strict event frames', () => {
    const turn = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'chatTurn', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1', turnId: 'turn-1', messages: [{ role: 'user', content: 'what does a.ts export?' }] } };
    expect(runtimeServiceRequestSchema.parse(turn)).toEqual(turn);
    for (const input of [{ ...turn.input, messages: [] }, { ...turn.input, messages: [{ role: 'assistant', content: 'x', toolCalls: [] }] },
      { ...turn.input, principal: 'someone' }, { ...turn.input, turnId: ' padded' }, { ...turn.input, tools: [] }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...turn, input }).success).toBe(false);
    }
    expect(runtimeServiceRequestSchema.safeParse({ ...turn, delivery: undefined }).success).toBe(false);
    // v23 (T4 MODEL-SWITCH, S19): the session's pinned model rides on the turn as an exact reference; a partial or loose one is refused.
    const reference = { providerId: 'local-vllm', providerVersion: 1, modelId: 'chat-model', modelVersion: 2 };
    const pinned = { ...turn, input: { ...turn.input, reference } };
    expect(runtimeServiceRequestSchema.parse(pinned)).toEqual(pinned);
    for (const loose of [{ ...reference, modelVersion: 0 }, { providerId: 'local-vllm', modelId: 'chat-model' }, { ...reference, nativeId: 'x' }, 'chat-model']) {
      expect(runtimeServiceRequestSchema.safeParse({ ...turn, input: { ...turn.input, reference: loose } }).success).toBe(false);
    }
    expect(runtimeServiceRequestSchema.safeParse({ ...pinned, schemaVersion: 24 }).success).toBe(false);
    const cancel = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-2', operation: 'cancelChatTurn', delivery: { maxResultBytes: 256 },
      input: { schemaVersion: 1, scopeId: 'scope-1', turnId: 'turn-1' } };
    expect(runtimeServiceRequestSchema.parse(cancel)).toEqual(cancel);
    expect(runtimeServiceRequestSchema.safeParse({ ...cancel, input: { ...cancel.input, principal: 'someone' } }).success).toBe(false);
    // v30 steer: the caller's own line for its running turn, current-only (an older terminal reaches neither it nor a current chat turn); no actor field.
    const steer = { ...cancel, operation: 'steerChatTurn', input: { ...cancel.input, steerId: 'line-1', content: 'also check b.ts' } };
    expect(runtimeServiceRequestSchema.parse(steer)).toEqual(steer);
    for (const input of [{ ...steer.input, content: '' }, { ...steer.input, steerId: undefined }, { ...steer.input, steerId: 'x'.repeat(65) }, { ...steer.input, steerId: 'a b' }, { ...steer.input, principal: 'someone' }, { ...steer.input, approvalId: 'a1' }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...steer, input }).success).toBe(false);
    }
    for (const request of [steer, turn]) expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 30 }).success).toBe(false);
    expect(classifyRuntimeServiceOperation('steerChatTurn')).toBe('control');
    // v30 result: typed MCP notices (bounded) and the steered lines' outcome; a v29 result (neither field) is refused, so are prose notices.
    const result = { schemaVersion: 1, turnId: 'turn-1', finish: 'stop', note: null, rounds: 1, toolCalls: 0, answer: 'a', answerBytes: 1, replayed: false, recorded: true,
      notices: [{ kind: 'not-decided', name: 'fx', code: 'MCP_TRUST_FAILED' }, { kind: 'start-failed', name: 'fx', failure: { code: 'MCP_SERVER_START_FAILED', phase: 'trusted' } }],
      steer: { joined: ['line-1'], returned: [] } };
    expect(chatTurnResultSchema.parse(result)).toEqual(result);
    for (const reason of ['offline', 'provider-quota', 'provider-error', 'login-required', 'unknown'])
      expect(chatTurnResultSchema.parse({ ...result, finish: 'error', reason })).toMatchObject({ reason, steer: result.steer });
    expect(chatTurnResultSchema.safeParse({ ...result, finish: 'error', reason: 'raw error' }).success).toBe(false);
    expect(chatTurnResultSchema.safeParse({ ...result, finish: 'stop', reason: 'offline' }).success).toBe(false);
    expect(chatTurnResultSchema.safeParse({ ...result, finish: 'error', replayed: true, reason: 'provider-error' }).success).toBe(false);
    for (const bad of [{ ...result, notices: undefined, steer: undefined }, { ...result, notices: ['MCP server fx did not start'] },
      { ...result, notices: Array.from({ length: CHAT_TURN_RESULT_NOTICES + 1 }, () => result.notices[0]) }, { ...result, steer: { joined: [] } }]) {
      expect(chatTurnResultSchema.safeParse(bad).success).toBe(false);
    }
    const frame = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', kind: 'event', sequence: 0, events: [
      { kind: 'tool.started', callId: 'c1', name: 'read_file', target: 'src/a.ts' },
      { kind: 'tool.finished', callId: 'c1', name: 'read_file', status: 'ok', ms: 3, bytes: 10 },
      { kind: 'message', message: { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'export const a = 1;' } },
      { kind: 'message', message: { role: 'user', content: 'also check b.ts' }, steerId: 'line-1' },
      { kind: 'text', text: 'It exports a.' },
      { kind: 'approval.requested', callId: 'c2', approvalId: 'a1', revision: 0, summary: 'edit_file · src/a.ts · 0123456789ab', preview: '+x', expiresAt: 5 },
      { kind: 'approval.settled', callId: 'c2', approvalId: 'a1', outcome: 'allow' },
      { kind: 'tool.output', callId: 'c3', stream: 'stdout', text: 'ok' },
      // v31 (/do parity): a propose_work plan's progress — planning, a quota wait (until when, the next attempt of how many), the admitted Run.
      { kind: 'work', callId: 'c4', phase: 'planning', attempt: 1 }, { kind: 'work', callId: 'c4', phase: 'quota-wait', untilMs: 9, attempt: 2, maxAttempts: 3 },
      { kind: 'work', callId: 'c4', phase: 'admitted', runId: 'run-1' }] };
    expect(runtimeServiceEventFrameSchema.parse(frame)).toEqual(frame);
    for (const work of [{ phase: 'admitted' }, { phase: 'quota-wait', attempt: 2, maxAttempts: 3 }, { phase: 'planning', runId: 'run-1' }, { phase: 'planning', untilMs: 9 }, { phase: 'waiting' }, { phase: 'admitted', runId: 'r', approvalId: 'a1' }])
      expect(runtimeServiceEventFrameSchema.safeParse({ ...frame, events: [{ kind: 'work', callId: 'c4', ...work }] }).success, JSON.stringify(work)).toBe(false);
    // `done` is the response, never an event; a delta frame is not an event frame and neither is a response.
    for (const invalid of [{ ...frame, events: [{ kind: 'done', finish: 'stop', note: null }] }, { ...frame, events: [] }, { ...frame, kind: 'delta' },
      { ...frame, events: [{ kind: 'tool.finished', callId: 'c1', name: 'read_file', status: 'maybe', ms: 1, bytes: 1 }] }, { ...frame, schemaVersion: 20 },
      { ...frame, events: [{ kind: 'approval.settled', callId: 'c2', approvalId: 'a1', outcome: 'maybe' }] },
      { ...frame, events: [{ kind: 'tool.output', callId: 'c3', stream: 'stdin', text: 'x' }] }]) {
      expect(runtimeServiceEventFrameSchema.safeParse(invalid).success).toBe(false);
    }
    expect(runtimeServiceStreamFrameSchema.safeParse(frame).success).toBe(false);
    expect(runtimeServiceResponseSchema.safeParse(frame).success).toBe(false);
  });

  // CLEANUP-MARK (Astra 2124, protocol v15 addition, no version bump): `tool.finished`'s optional `cleanup`, host shell only.
  it("admits tool.finished's optional cleanup within v15 without a version bump, and a v14 envelope never carries it", () => {
    const base = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', kind: 'event', sequence: 0 } as const;
    for (const cleanup of ['clean', 'group-ended', 'unverified'] as const) {
      const frame = { ...base, events: [{ kind: 'tool.finished', callId: 'c1', name: 'run_shell', status: 'ok', ms: 3, bytes: 10, cleanup }] };
      expect(runtimeServiceEventFrameSchema.parse(frame)).toEqual(frame);
    }
    // Every other tool's finish keeps parsing exactly as before: the field is optional, not required by the bump.
    const withoutCleanup = { ...base, events: [{ kind: 'tool.finished', callId: 'c1', name: 'read_file', status: 'ok', ms: 3, bytes: 10 }] };
    expect(runtimeServiceEventFrameSchema.parse(withoutCleanup)).toEqual(withoutCleanup);
    expect(runtimeServiceEventFrameSchema.safeParse({ ...base,
      events: [{ kind: 'tool.finished', callId: 'c1', name: 'run_shell', status: 'ok', ms: 3, bytes: 10, cleanup: 'maybe' }] }).success).toBe(false);
    // A v14 envelope is rejected outright by the existing version gate, whether or not the event it carries names the new field:
    // there is no live wire path where an older client ever sees `cleanup`.
    expect(runtimeServiceEventFrameSchema.safeParse({ ...base, schemaVersion: 20,
      events: [{ kind: 'tool.finished', callId: 'c1', name: 'run_shell', status: 'ok', ms: 3, bytes: 10, cleanup: 'unverified' }] }).success).toBe(false);
  });

  it('requires input to be present and rejects old or extra request fields', () => {
    const request = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: null };
    expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 2 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 4 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 5 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 6 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 7 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 8 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 9 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, schemaVersion: 20 })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, input: undefined })).not.toThrow();
    const withoutInput = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun' };
    expect(() => runtimeServiceRequestSchema.parse(withoutInput)).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, extra: true })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...request, requestId: '' })).toThrow();
  });

  it('requires bounded delivery only for model invocation operations and validates descriptor-safe inputs', () => {
    const invoke = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'invokeModel', input: invocation,
      delivery: { maxResultBytes: 1 } };
    expect(runtimeServiceRequestSchema.parse(invoke)).toEqual(invoke);
    expect(runtimeServiceRequestSchema.parse({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-2', operation: 'inspectModelInvocation',
      input: inspection, delivery: { maxResultBytes: 2 } })).toMatchObject({ operation: 'inspectModelInvocation' });
    const purge = { ...invoke, operation: 'purgeModelInvocationContent', input: { schemaVersion: 1,
      commandId: 'purge', scopeId: 'scope-1', invocationId: 'invocation-1', reference, expectedContentDigest: 'a'.repeat(64) } };
    expect(runtimeServiceRequestSchema.parse(purge)).toEqual(purge);
    const cancel = { ...invoke, operation: 'cancelModelInvocation', input: cancellation };
    expect(runtimeServiceRequestSchema.parse(cancel)).toEqual(cancel);
    const account = { ...invoke, operation: 'inspectProviderSpendAccount', input: {
      schemaVersion: 1, scopeId: 'scope-1', budgetId: 'budget-1', budgetRevision: 1 } };
    expect(runtimeServiceRequestSchema.parse(account)).toEqual(account);
    expect(() => runtimeServiceRequestSchema.parse({ ...account, delivery: undefined })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...account, input: { ...account.input, actor: 'forged' } })).toThrow();
    const audit = { ...invoke, operation: 'auditProviderSpendAccount', input: spendAudit };
    expect(runtimeServiceRequestSchema.parse(audit)).toEqual(audit);
    expect(() => runtimeServiceRequestSchema.parse({ ...audit, delivery: undefined })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...audit, input: { ...spendAudit, principal: 'forged' } })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...purge, delivery: undefined })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...purge, input: { ...purge.input, actor: 'forged' } })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...invoke, delivery: undefined })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...invoke, delivery: { maxResultBytes: 0 } })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...invoke, delivery: { maxResultBytes: 1.5 } })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...invoke, delivery: { maxResultBytes: Number.MAX_SAFE_INTEGER + 1 } })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ ...invoke, input: { ...invocation, nativeRequest: [] } })).toThrow();
    expect(() => runtimeServiceRequestSchema.parse({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-3', operation: 'inspectRun',
      input: {}, delivery: { maxResultBytes: 1 } })).toThrow();
  });

  it('derives an exact v11 success-envelope result capacity and rejects impossible or invalid limits', () => {
    const requestId = 'request-1', responseMaxBytes = 512;
    const capacity = runtimeServiceResultCapacity(requestId, responseMaxBytes);
    const exact = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, ok: true, result: 'x'.repeat(capacity - 2) };
    const overflow = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, ok: true, result: 'x'.repeat(capacity - 1) };
    expect(Buffer.byteLength(JSON.stringify(exact), 'utf8')).toBe(responseMaxBytes);
    expect(Buffer.byteLength(JSON.stringify(overflow), 'utf8')).toBe(responseMaxBytes + 1);
    expect(runtimeServiceResultCapacity(requestId, responseMaxBytes, capacity + 1)).toBe(capacity);
    expect(runtimeServiceResultCapacity(requestId, responseMaxBytes, 1)).toBe(1);
    expectProtocolError(() => runtimeServiceResultCapacity(requestId, 1), 'RUNTIME_SERVICE_RESPONSE_LIMIT');
    expectProtocolError(() => runtimeServiceResultCapacity(requestId, responseMaxBytes, 0), 'RUNTIME_SERVICE_DELIVERY_INVALID');
    expectProtocolError(() => runtimeServiceResultCapacity('', responseMaxBytes), 'RUNTIME_SERVICE_DELIVERY_INVALID');
  });

  it('requires success results and keeps failures closed and message-free', () => {
    const success = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: true, result: null };
    expect(runtimeServiceResponseSchema.parse(success)).toEqual(success);
    const withoutResult = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: true };
    expect(() => runtimeServiceResponseSchema.parse(withoutResult)).toThrow();
    const failure = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: false,
      error: { code: 'RUN_NOT_FOUND', category: 'error' } };
    expect(runtimeServiceResponseSchema.parse(failure)).toEqual(failure);
    expect(() => runtimeServiceResponseSchema.parse({ ...failure,
      error: { ...failure.error, message: 'private detail' } })).toThrow();
  });

  it('validates response correlation after validating the response envelope', () => {
    const response = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: true, result: {} };
    expect(parseRuntimeServiceResponse('request-1', response)).toEqual(response);
    expect(() => parseRuntimeServiceResponse('request-2', response)).toThrowError(RuntimeServiceProtocolError);
    expect(() => parseRuntimeServiceResponse('request-1', { ...response, result: undefined, extra: true })).toThrow();
  });
});

describe('runtime protocol v15 composer @file operations', () => {
  it('admits the v15 composer @file operations only with bounded delivery and bounded input (T-L5)', () => {
    const find = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'findWorkspaceFiles', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1', query: 'src/a', limit: 20 } };
    const attach = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-2', operation: 'attachWorkspaceFile', delivery: { maxResultBytes: 65536 },
      input: { schemaVersion: 1, scopeId: 'scope-1', path: 'src/a.ts', maxBytes: 32768 } };
    expect(runtimeServiceRequestSchema.parse(find)).toEqual(find);
    expect(runtimeServiceRequestSchema.parse(attach)).toEqual(attach);
    expect(classifyRuntimeServiceOperation('findWorkspaceFiles')).toBe('control');
    for (const input of [{ ...find.input, limit: 51 }, { ...find.input, limit: 0 }, { ...find.input, query: 'q'.repeat(257) }, { ...find.input, principal: 'x' }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...find, input }).success).toBe(false);
    }
    for (const input of [{ ...attach.input, maxBytes: 32769 }, { ...attach.input, path: '' }, { ...attach.input, root: '/' }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...attach, input }).success).toBe(false);
    }
    expect(runtimeServiceRequestSchema.safeParse({ ...find, delivery: undefined }).success).toBe(false);
    // A v14 envelope never reaches them: they exist only in the current version.
    expect(runtimeServiceRequestSchema.safeParse({ ...attach, schemaVersion: 20 }).success).toBe(false);
  });

  it('adds catalog operations to v15 as bounded, current-only control operations and keeps the lifecycle window at [34,33] (C12 G4, window moved by v34)', () => {
    const command = { schemaVersion: 1, commandId: 'c1', scopeId: 'scope-1', operation: { id: 'post-order', version: 1 },
      target: { kind: 'records', id: 'PO-1' }, idempotencyKey: 'k1', input: { amount: 1 }, expectedVersion: '"v1"' };
    const execute = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'executeOperation', delivery: { maxResultBytes: 4096 }, input: command };
    const compensate = { ...execute, operation: 'compensateOperation', input: { ...command, compensates: 'c0' } };
    const inspect = { ...execute, operation: 'inspectOperation', input: { schemaVersion: 1, scopeId: 'scope-1', commandId: 'c1' } };
    for (const request of [execute, compensate, inspect]) {
      expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
      expect(classifyRuntimeServiceOperation(request.operation as never)).toBe('control');
      expect(runtimeServiceRequestSchema.safeParse({ ...request, delivery: undefined }).success).toBe(false);
      // Current version only: a v14 envelope is neither a current request nor a lifecycle one.
      expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 20 }).success).toBe(false);
      expect(runtimeServiceLifecycleRequestSchema.safeParse({ ...request, schemaVersion: 20, delivery: undefined }).success).toBe(false);
    }
    // Untrusted input is refused before any I/O: no actor fields, strict command and query shapes.
    for (const input of [{ ...command, principal: 'someone' }, { ...command, commandId: '' }, { ...command, target: { kind: 'records', id: 'a\u0000b' } }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...execute, input }).success).toBe(false);
    }
    for (const input of [{ scopeId: 'scope-1', commandId: 'c1' }, { ...inspect.input, principal: 'x' }, { ...inspect.input, commandId: '' }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...inspect, input }).success).toBe(false);
    }
    expect(RUNTIME_SERVICE_SCHEMA_VERSION).toBe(34);
    expect(RUNTIME_SERVICE_LIFECYCLE_VERSIONS).toEqual([34, 33]);
    expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 17, requestId: 'request-9', operation: 'describeService', input: {} }).success).toBe(false);
  });

  it('adds the permission-mode read and write to v15 as bounded, current-only control operations without an actor field (T-L4 slice 4c)', () => {
    const inspect = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectPermissionMode', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1' } };
    const set = { ...inspect, operation: 'setPermissionMode', input: { schemaVersion: 1, scopeId: 'scope-1', mode: 'full-auto', expectedRevision: 'p1+b1' } };
    for (const request of [inspect, set]) {
      expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
      expect(classifyRuntimeServiceOperation(request.operation as never)).toBe('control');
      expect(runtimeServiceRequestSchema.safeParse({ ...request, delivery: undefined }).success).toBe(false);
      // A v14 client never reaches them: neither a current request nor a lifecycle one.
      expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 20 }).success).toBe(false);
      expect(runtimeServiceLifecycleRequestSchema.safeParse({ ...request, schemaVersion: 20, delivery: undefined }).success).toBe(false);
    }
    for (const input of [{ ...set.input, mode: 'yolo' }, { ...set.input, principal: { issuer: 'h', subject: '2' } }, { ...set.input, expectedRevision: '' },
      { schemaVersion: 1, scopeId: 'scope-1', mode: 'ask' }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...set, input }).success).toBe(false);
    }
    expect(runtimeServiceRequestSchema.safeParse({ ...inspect, input: { ...inspect.input, subject: '2' } }).success).toBe(false);
    expect(RUNTIME_SERVICE_SCHEMA_VERSION).toBe(34);
  });

  it('carries the view field fullAuto only from v21 on: a v20 client (strict view) cannot reach a v21 service, only describe and stop it (T2 T-MODE-CYCLE)', () => {
    const view = { schemaVersion: 1, scopeId: 'scope-1', supported: true, mode: 'standart', askEdits: false, revision: 'p1+b1', eligible: true, fullAccess: false };
    expect(permissionModeViewSchema.parse({ ...view, fullAuto: true })).toEqual({ ...view, fullAuto: true });
    expect(permissionModeViewSchema.safeParse({ ...view, fullAuto: 'yes' }).success).toBe(false);
    const inspect = { schemaVersion: 22, requestId: 'request-1', operation: 'inspectPermissionMode', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1' } };
    expect(runtimeServiceRequestSchema.safeParse(inspect).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...inspect, schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION }).success).toBe(true);
    // v34 moved the lifecycle window to [34, 33]: a v22 (and a v31) client is now outside it as well.
    expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 33, requestId: 'r', operation: 'describeService', input: {} }).success).toBe(true);
    expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 31, requestId: 'r', operation: 'describeService', input: {} }).success).toBe(false);
  });

  it('T2-FOLLOWUP in v21: session full access, the approver-note mark, and the card undo word and posture as strict typed fields; none before v21', () => {
    const set = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'setPermissionMode', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1', mode: 'full-access', expectedRevision: 'p1+b1', session: { sessionId: 'conversation-1' } } };
    expect(runtimeServiceRequestSchema.parse(set)).toEqual(set);
    for (const bad of [{ ...set.input, mode: 'full-auto' }, { ...set.input, session: { sessionId: 'conversation-1', persist: true } }, { ...set.input, askEdits: true }])
      expect(runtimeServiceRequestSchema.safeParse({ ...set, input: bad }).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...set, schemaVersion: 22 }).success).toBe(false);
    const decide = { schemaVersion: 1, scopeId: 's', approvalId: 'a1', commandId: 'c1', expectedRevision: 0, decision: 'deny', reason: 'use b.ts', approverNote: true };
    expect(approvalCommandSchema.parse(decide)).toEqual(decide);
    expect(approvalCommandSchema.safeParse({ ...decide, approverNote: false }).success).toBe(false);
    const base = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', kind: 'event', sequence: 0 } as const;
    const posture = { realm: 'bubblewrap', containment: 'sandbox', project: 'writable', git: 'read-only', network: 'closed', passedOver: [] };
    const card = { kind: 'approval.requested', callId: 'c1', approvalId: 'a1', revision: 0, summary: 'run_shell · make', preview: 'p', expiresAt: 10, undo: 'may-change', posture } as const;
    expect(runtimeServiceEventFrameSchema.parse({ ...base, events: [card] })).toEqual({ ...base, events: [card] });
    for (const bad of [{ ...card, undo: 'reversible' }, { ...card, posture: { ...posture, network: 'on' } }, { ...card, posture: { ...posture, realm: 'Bubble Wrap' } },
      { ...card, posture: { ...posture, extra: 1 } }])
      expect(runtimeServiceEventFrameSchema.safeParse({ ...base, events: [bad] }).success).toBe(false);
    // An Enterprise realm adds its own id without editing Core.
    expect(runtimeServiceEventFrameSchema.safeParse({ ...base, events: [{ ...card, posture: { ...posture, realm: 'enterprise-vm' } }] }).success).toBe(true);
    expect(runtimeServiceEventFrameSchema.safeParse({ ...base, schemaVersion: 22, events: [card] }).success).toBe(false);
    // Astra 2431: the card's fields and the cut's facts as strict data (a long heredoc command fits whole).
    const command = `cat <<'EOF'\nrisk: none (example)\n${'x'.repeat(20_000)}\nEOF\nprintf x > f`;
    const fields = { ...card, call: { kind: 'shell', command, tier: 'modify', reason: 'shell.modify.unknown-command' },
      previewCut: { shown: 3, total: 9, bytes: 100, totalBytes: 20_100, digest: 'a'.repeat(64), kept: null } };
    expect(runtimeServiceEventFrameSchema.parse({ ...base, events: [fields] })).toEqual({ ...base, events: [fields] });
    for (const bad of [{ ...fields, call: { kind: 'shell', command } }, { ...fields, call: { kind: 'edit', path: 'a', added: -1, removed: 0 } },
      { ...fields, previewCut: { ...fields.previewCut, digest: 'short' } }, { ...fields, call: { kind: 'mcp', server: 's', tool: 't', args: {} } }, { ...fields, rule: '' }])
      expect(runtimeServiceEventFrameSchema.safeParse({ ...base, events: [bad] }).success).toBe(false);
    // v32: the deciding rule rides on the card as data.
    expect(runtimeServiceEventFrameSchema.parse({ ...base, events: [{ ...card, rule: 'first-run-mcp-propose-work' }] }).events[0]).toMatchObject({ rule: 'first-run-mcp-propose-work' });
  });
});

describe('runtime protocol v16: a chat turn may ask for model thinking off (OPEN-REASONING-FILE)', () => {
  it("admits chatTurn's optional reasoning 'on' | 'off' only in v16; a v15 envelope carries no chat turn at all", () => {
    const turn = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'chatTurn', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1', turnId: 'turn-1', messages: [{ role: 'user', content: 'hi' }] } };
    for (const reasoning of ['on', 'off']) {
      const request = { ...turn, input: { ...turn.input, reasoning } };
      expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
      // The window's older version is lifecycle-only: a v15 terminal can neither send nor receive a chat turn.
      expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 20 }).success).toBe(false);
      expect(runtimeServiceLifecycleRequestSchema.safeParse({ ...request, schemaVersion: 20, delivery: undefined }).success).toBe(false);
    }
    for (const reasoning of ['OFF', 'minimal', '', null, false]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...turn, input: { ...turn.input, reasoning } }).success).toBe(false);
    }
    expect(runtimeServiceRequestSchema.safeParse({ ...turn, schemaVersion: 20 }).success).toBe(false);
    // v32: the session language rides on the turn as a two-letter shape; the service accepts only a catalog locale.
    expect(runtimeServiceRequestSchema.safeParse({ ...turn, input: { ...turn.input, language: 'tr' } }).success).toBe(true);
    for (const language of ['TR', 'tr-TR', '', 7]) expect(runtimeServiceRequestSchema.safeParse({ ...turn, input: { ...turn.input, language } }).success).toBe(false);
    expect(RUNTIME_SERVICE_LIFECYCLE_VERSIONS).toEqual([34, 33]);
  });
});

describe('runtime protocol v17: three permission modes and a launched full access (MODES-3)', () => {
  it('carries standart | full-auto | full-access, the askEdits preference and the view fields; the v2 names are gone from the wire', () => {
    const set = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'setPermissionMode', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1', mode: 'standart', expectedRevision: 'p1+b1' } };
    for (const input of [set.input, { ...set.input, mode: 'full-auto' }, { ...set.input, mode: 'full-access' }, { ...set.input, askEdits: true }, { ...set.input, askEdits: false }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...set, input }).success).toBe(true);
    }
    for (const input of [{ ...set.input, mode: 'ask' }, { ...set.input, mode: 'auto-edit' }, { ...set.input, askEdits: 'yes' }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...set, input }).success).toBe(false);
    }
    const view = { schemaVersion: 1, scopeId: 'scope-1', supported: true, mode: 'standart', askEdits: false, revision: 'p1+b1', eligible: true, fullAccess: false };
    expect(permissionModeViewSchema.safeParse(view).success).toBe(true);
    for (const bad of [{ ...view, mode: 'ask' }, { ...view, fullAccess: undefined }, { ...view, askEdits: undefined }]) expect(permissionModeViewSchema.safeParse(bad).success).toBe(false);
  });

  it("admits chatTurn's fullAccess only as the literal true, only in v17 (an explicit parameter, never implied)", () => {
    const turn = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'chatTurn', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'scope-1', turnId: 'turn-1', messages: [{ role: 'user', content: 'hi' }], fullAccess: true } };
    expect(runtimeServiceRequestSchema.parse(turn)).toEqual(turn);
    for (const fullAccess of [false, 'true', 1, null]) expect(runtimeServiceRequestSchema.safeParse({ ...turn, input: { ...turn.input, fullAccess } }).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...turn, schemaVersion: 20 }).success).toBe(false);
  });
});

describe('runtime protocol v18: the secret write operations (SECRET-WRITE; v17 was pushed, so they start a new version)', () => {
  const setSecret = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'setSecret', delivery: { maxResultBytes: 4096 },
    input: { schemaVersion: 1, scopeId: 'scope-1', name: 'PROVIDER_TOKEN', value: 'v' } };
  const deleteSecret = { ...setSecret, operation: 'deleteSecret', input: { schemaVersion: 1, scopeId: 'scope-1', name: 'PROVIDER_TOKEN' } };
  it('round-trips setSecret and deleteSecret at the current version only (introduced in v18); an older envelope is neither a current request nor a lifecycle one', () => {
    for (const request of [setSecret, deleteSecret]) {
      expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
      expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 20 }).success).toBe(false);
      expect(runtimeServiceLifecycleRequestSchema.safeParse({ ...request, schemaVersion: 20, delivery: undefined }).success).toBe(false);
    }
  });
  it('keeps every v17 operation in v18 through v27 and keeps the lifecycle reach ([34, 33]); v22 and v17 are outside the window', () => {
    const v17Operations = runtimeServiceOperationSchema.options.filter(operation => operation !== 'setSecret' && operation !== 'deleteSecret');
    expect(runtimeServiceOperationSchema.options.length - v17Operations.length).toBe(2);
    expect(RUNTIME_SERVICE_SCHEMA_VERSION).toBe(34);
    expect(RUNTIME_SERVICE_LIFECYCLE_VERSIONS).toEqual([34, 33]);
    for (const operation of ['describeService', 'shutdownService'] as const) {
      expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 33, requestId: 'r', operation, input: {} }).success).toBe(true);
      expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 22, requestId: 'r', operation, input: {} }).success).toBe(false);
      expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 17, requestId: 'r', operation, input: {} }).success).toBe(false);
    }
  });
});

describe('runtime service protocol: no tracked-file field on v18 (FA-TRACKED-WARN)', () => {
  // Lead decision 2026-09-30 (Jev 34a8df5c, bundle_v19): v18 is released and `tool.finished` is strict, so a v18 frame never carries
  // `trackedChanges`. The released parser (this schema, unchanged since v18) rejects it; the warning travels in the result text instead
  // (`[deckent] run_shell: tracked: deleted=N overwritten=M; …` first line + the named line at the end). The typed field is a v19 hook.
  it('rejects tool.finished with trackedChanges on a current frame (v19, B1, did not add it), and keeps the plain finish parsing', () => {
    const base = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', kind: 'event', sequence: 0 } as const;
    const finish = { kind: 'tool.finished', callId: 'c1', name: 'run_shell', status: 'ok', ms: 3, bytes: 10 } as const;
    expect(runtimeServiceEventFrameSchema.parse({ ...base, events: [finish] })).toEqual({ ...base, events: [finish] });
    for (const trackedChanges of [{ deleted: 1, overwritten: 0 }, { deleted: 0, overwritten: 12 }])
      expect(runtimeServiceEventFrameSchema.safeParse({ ...base, events: [{ ...finish, trackedChanges }] }).success).toBe(false);
  });
});

describe('runtime protocol v19: attested approval assurance (B1 APPROVAL-ASSURANCE; v18 was pushed)', () => {
  const capability = 'Z'.repeat(43);
  it('carries the turn capability, the risk and the required assurance on approval.requested only as bounded typed fields of a v19 frame', () => {
    const base = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', kind: 'event', sequence: 0 } as const;
    const card = { kind: 'approval.requested', callId: 'c1', approvalId: 'a1', revision: 0, summary: 'write_file · package.json', preview: 'p', expiresAt: 10,
      decisionCapability: capability, risk: 'edit-floor', requiredAssurance: 'turn-bound' } as const;
    expect(runtimeServiceEventFrameSchema.parse({ ...base, events: [card] })).toEqual({ ...base, events: [card] });
    expect(runtimeServiceEventFrameSchema.parse({ ...base, events: [{ ...card, risk: null }] })).toBeTruthy();
    for (const bad of [{ ...card, decisionCapability: 'short' }, { ...card, risk: 'Edit Floor' }, { ...card, requiredAssurance: '' }, { ...card, assurance: 'turn-bound' }])
      expect(runtimeServiceEventFrameSchema.safeParse({ ...base, events: [bad] }).success).toBe(false);
    expect(runtimeServiceEventFrameSchema.safeParse({ ...base, schemaVersion: 20, events: [card] }).success).toBe(false);
  });
  it('admits decideApproval at v19 only; the command takes a declared channel and the capability, never an assurance', () => {
    const decide = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'decideApproval', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 's', approvalId: 'a1', commandId: 'c1', expectedRevision: 0, decision: 'allow', reason: 'Reviewed', channel: 'local-terminal-card', decisionCapability: capability } };
    expect(runtimeServiceRequestSchema.parse(decide)).toEqual(decide);
    expect(approvalCommandSchema.parse(decide.input)).toEqual(decide.input);
    expect(approvalCommandSchema.safeParse({ ...decide.input, assurance: 'turn-bound' }).success).toBe(false);
    expect(approvalCommandSchema.safeParse({ ...decide.input, decisionCapability: 'x' }).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...decide, schemaVersion: 20 }).success).toBe(false);
    expect(runtimeServiceLifecycleRequestSchema.safeParse({ ...decide, schemaVersion: 20, delivery: undefined }).success).toBe(false);
  });
});


describe('runtime v20 session answers', () => {
  it('admits only a bounded strict own-conversation clear; v19 is lifecycle-only and v18 is outside the window', () => {
    const input = { schemaVersion: 1, scopeId: 'scope', sessionId: 'conversation' };
    const request = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'clear', operation: 'clearSessionStanding', input, delivery: { maxResultBytes: 1024 } };
    expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
    for (const extra of [{ principal: 'other' }, { sessionId: '' }, { key: '*' }, { pid: 1 }, { scopeId: '' }]) {
      expect(runtimeServiceRequestSchema.safeParse({ ...request, input: { ...input, ...extra } }).success).toBe(false);
    }
    expect(runtimeServiceRequestSchema.safeParse({ ...request, delivery: undefined }).success).toBe(false);
    expect(runtimeServiceRequestSchema.safeParse({ ...request, schemaVersion: 22 }).success).toBe(false);
    expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 33, requestId: 'r', operation: 'describeService', input: {} }).success).toBe(true);
    expect(runtimeServiceLifecycleRequestSchema.safeParse({ schemaVersion: 22, requestId: 'r', operation: 'describeService', input: {} }).success).toBe(false);
  });
});

it('v25 admits only bounded strict spending management commands and older peers cannot write them', () => {
  const request = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'manage', operation: 'manageProviderSpend', delivery: { maxResultBytes: 8192 },
    input: { schemaVersion: 1, kind: 'reconcile', commandId: 'release', scopeId: 'scope', budgetId: 'budget', budgetRevision: 1,
      expectedCheckpointDigest: 'a'.repeat(64), invocationId: 'invocation', resolution: 'release', exactMinorUnits: '0',
      evidence: { kind: 'console-figure', digest: 'b'.repeat(64) } } };
  expect(runtimeServiceRequestSchema.parse(request)).toEqual(request);
  for (const invalid of [{ ...request, schemaVersion: 24 }, { ...request, delivery: undefined }, { ...request, input: { ...request.input, actor: 'forged' } }]) {
    expect(runtimeServiceRequestSchema.safeParse(invalid).success).toBe(false);
  }
});
