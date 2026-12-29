import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CallToolResult, Tool, RequestId } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { agentToolCallSchema, type AgentToolCall } from '#domain/index.js';
import { nativeReadTimeoutMs, nativeAgentBridgeSchema, nativeAgentCorrelationMeta, nativeAgentCorrelationSchema, nativeAgentToolResultSchema, toolSessionSchema, withToolErrorClass,
  type NativeAgentBridge, type NativeAgentCorrelation, type ToolErrorClass, type ToolSessionPort } from '#capabilities/index.js';
import { headlessDiagnostic, isCodedError, PACKAGE_VERSION, DeckentJsonSchemaValidator, combineKnownSecrets, redactJsonFields, redactForRecord, snapshotKnownSecrets, type KnownSecretSnapshot } from '#platform/index.js';
import { bridgeBody, bridgeResponse, refuseBridge, type BridgeDelivery } from './http.js';

type Trace = (event: { callId: string; name: string; atMs: number; phase: 'received' | 'started' | 'settled';
  durationMs?: number; outcome?: 'ok' | 'error' | 'timeout' | 'cancelled' }) => void;
type RecordCall = (call: AgentToolCall, phase: Parameters<Trace>[0]['phase'], end?: Pick<Parameters<Trace>[0], 'outcome' | 'durationMs'>) => void;
export interface NativeToolBridgeLimits {
  readonly idleMs: number;
  readonly maxConnections: number;
  readonly replayMaxEntries: number;
  readonly replayMaxBytes: number;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface NativeToolBridgeOptions {
  /** Composition supplies K1's AI/MCP session, never a human application port. */
  readonly port: ToolSessionPort;
  readonly trace?: Trace;
  readonly bridge: NativeAgentBridge;
  readonly limits: NativeToolBridgeLimits;
  readonly correlationKind: NativeAgentCorrelation['kind'];
  readonly signal?: AbortSignal;
  readonly knownSecrets?: KnownSecretSnapshot;
}
type Replay = { readonly digest: string; readonly deckentCallId: string; readonly result: Promise<CallToolResult> };
const digest = (value: string) => createHash('sha256').update(value).digest();
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
// Node timers use a signed 32-bit delay. Refuse overflow rather than silently turning a long approval wait into 1 ms.
const nodeDelaySchema = z.number().int().positive().max(2_147_483_647);

// Queue and policy waits retain the outer bound. Only the coordinator can start the short read timer.
async function timedProposal(session: ToolSessionPort['session'], port: ToolSessionPort, call: AgentToolCall, lifetime: AbortSignal, signal: AbortSignal,
  received: number, record: RecordCall,
  cancelled: (code: string) => CallToolResult, run: (signal: AbortSignal) => Promise<CallToolResult>, unknown: () => CallToolResult) {
  const { approvalTtlMs } = session, readMs = nativeReadTimeoutMs(session, call.name);
  const deadline = new AbortController(), combined = AbortSignal.any([lifetime, signal, deadline.signal]);
  let settle!: (value: CallToolResult) => void;
  const waiting = new Promise<CallToolResult>(resolve => { settle = resolve; });
  let readTimeout = false;
  const abort = () => settle(cancelled(readTimeout ? 'NATIVE_BRIDGE_READ_TIMEOUT' : 'NATIVE_BRIDGE_CANCELLED'));
  const expire = () => deadline.abort(new DOMException('Timeout', 'TimeoutError'));
  let timer = setTimeout(expire, approvalTtlMs);
  const decide = (decision: 'allow' | 'require-approval') => {
    if (!readMs || combined.aborted) return;
    clearTimeout(timer);
    timer = decision === 'allow' ? setTimeout(() => { readTimeout = true; expire(); }, readMs) : setTimeout(expire, approvalTtlMs);
  };
  const unsubscribe = readMs && port.observeReadDecision ? port.observeReadDecision(call.id, decide) : undefined;
  if (readMs && !port.observeReadDecision) decide('allow');
  combined.addEventListener('abort', abort, { once: true });
  try {
    if (combined.aborted) abort();
    else { record(call, 'started'); void run(combined).then(settle, () => settle(unknown())); }
    const answer = await waiting;
    record(call, 'settled', { durationMs: Math.max(0, Date.now() - received),
      outcome: deadline.signal.aborted ? 'timeout' : combined.aborted ? 'cancelled' : answer.isError ? 'error' : 'ok' });
    return answer;
  } finally { unsubscribe?.(); clearTimeout(timer); combined.removeEventListener('abort', abort); }
}

type Candidate = { host: Awaited<ReturnType<ToolSessionPort['propose']>>; signal: AbortSignal; suppressed: boolean; readTimeout?: true };
function observeDelivery(delivery: BridgeDelivery, id: RequestId, writing: Set<() => boolean>, check: () => boolean, port: ToolSessionPort,
  call: AgentToolCall, value: CallToolResult, proof: Candidate | undefined, open: () => boolean) {
  if (port.checkResultDelivery) delivery.beforeWrite = frame => {
    const data = frame.split('\n').find(line => line.startsWith('data: '));
    if (!data) return;
    const message = object(JSON.parse(data.slice(6)));
    if (message['id'] !== id || !Object.hasOwn(message, 'result')) return;
    // A previous write can still be in the HTTP buffer when this preparation tries to leave.
    if (!check()) throw new Error('BRAIN_SAME_TURN_REFUSED');
    for (const pending of writing) if (!pending()) throw new Error('BRAIN_SAME_TURN_REFUSED');
    writing.add(check);
    return () => { writing.delete(check); };
  };
  const block = value.content[0];
  if (proof && block?.type === 'text') {
    const live = () => open() && !proof.suppressed && !proof.signal.aborted;
    // The SDK or HTTP traffic budget may still suppress the selected response. Only a forwarded result can publish it.
    delivery.sent = frame => {
      const data = frame.split('\n').find(line => line.startsWith('data: '));
      if (!data || !live()) return;
      const message = object(JSON.parse(data.slice(6))), content = object(message['result'])['content'];
      if (message['id'] === id && Array.isArray(content) && content.length === 1 && object(content[0])['text'] === block.text) {
        if (proof.readTimeout) port.selectedReadTimeout?.(call, proof.host, block.text, live);
        else port.selected?.(proof.host, block.text, live);
        delete delivery.sent;
      }
    };
  }
}

/** One host-side facade per generation. No listener or process is created inside the CLI realm. */
export async function createNativeToolBridge(input: NativeToolBridgeOptions) {
  const bridge = nativeAgentBridgeSchema.parse(input.bridge), session = toolSessionSchema.parse(input.port.session), limits = input.limits;
  if ([limits.idleMs, limits.maxConnections, limits.replayMaxEntries, limits.replayMaxBytes].some(value => !Number.isSafeInteger(value) || value <= 0)
    || limits.idleMs <= 1 || limits.replayMaxBytes < bridge.frameMaxBytes || !nodeDelaySchema.safeParse(session.approvalTtlMs).success
    || !nodeDelaySchema.optional().safeParse(session.readToolTimeoutMs).success) throw new Error('NATIVE_BRIDGE_LIMITS_INVALID');
  const { Server, WebStandardStreamableHTTPServerTransport } = await import('@modelcontextprotocol/server');
  const turnToken = `~${randomBytes(32).toString('base64url')}`, tokenHeader = bridge.tokenValueTemplate.replace('{turnToken}', turnToken); // '~' head (RFC 6750 b64token): a field ending in a known-secret prefix is masked, and ordinary text practically never ends in '~'
  const tokenDigest = digest(tokenHeader), known = snapshotKnownSecrets([{ name: bridge.tokenEnvName, value: turnToken }]);
  const lifetime = new AbortController(), responses = new Set<ServerResponse>(), replay = new Map<string, Replay>(), inFlight = new Map<RequestId, BridgeDelivery>();
  const writing = new Set<() => boolean>();
  let closing: Promise<void> | undefined, initializing = false, sessionId: string | undefined, active = 0, replayBytes = 0, replayLimitReached = false;
  const url = `http://${bridge.sentinelHost}${bridge.path}`, progressIntervalMs = Math.floor(limits.idleMs / 2);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: randomUUID,
    onsessioninitialized: id => { sessionId = id; }, keepAliveMs: progressIntervalMs, maxRequestBodySize: bridge.bodyMaxBytes });
  const server = new Server({ name: bridge.serverName, version: PACKAGE_VERSION }, { capabilities: { tools: {} }, jsonSchemaValidator: new DeckentJsonSchemaValidator() });
  // KG8 P12/P13: the turn token's one snapshot and one combined projection (the configured snapshot plus the token); callers reuse both.
  const projected = input.knownSecrets ? combineKnownSecrets(input.knownSecrets, known) : known, safe = (value: string) => redactForRecord(value, projected);
  let trace = input.trace;
  let sample: (() => Readonly<{ requests: number; refused: number }>) | undefined;
  const record: RecordCall = (call, phase, end = {}) => {
    try { trace?.({ name: call.name, callId: call.id, atMs: Date.now(), phase, ...end }); } catch { /* observation only */ }
  };
  const envelope = (deckentCallId: string, code: string) => ({ schemaVersion: 1 as const, turnId: session.turnId, generation: session.generation,
    deckentCallId, outcome: { status: 'error' as const, text: code } });
  const result = (value: unknown, isError: boolean): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(redactJsonFields(value, safe)) }], isError });
  const failure = (id: string, code: string, kind: ToolErrorClass) => withToolErrorClass(result(envelope(id, code), true), kind);
  const tools = session.tools.map(({ name, description, inputSchema }) => ({ name,
    description: safe(description), inputSchema: redactJsonFields(inputSchema, safe) as Tool['inputSchema'] }));
  const frameBytes = (id: RequestId, value: unknown) => Buffer.byteLength(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: value })}\n\n`);
  const fits = (id: RequestId, value: unknown) => frameBytes(id, value) <= bridge.frameMaxBytes;
  if (!fits('', { tools }) || frameBytes('', failure(randomUUID(), 'NATIVE_BRIDGE_CORRELATION_INVALID', 'session')) > bridge.frameMaxBytes / 2) throw new Error('NATIVE_BRIDGE_LIMITS_INVALID');
  server.setRequestHandler('tools/list', async () => ({ tools }));
  server.setRequestHandler('tools/call', async (request, context) => {
    const meta = request.params._meta ?? {}, deckentCallId = randomUUID();
    const correlation = nativeAgentCorrelationSchema.safeParse(nativeAgentCorrelationMeta(input.correlationKind, meta, deckentCallId));
    if (!correlation.success) return failure(deckentCallId, 'NATIVE_BRIDGE_CORRELATION_INVALID', 'session');
    const call = agentToolCallSchema.safeParse({ id: deckentCallId, name: request.params.name, argumentsJson: JSON.stringify(request.params.arguments ?? {}) });
    if (!call.success || !session.tools.some(tool => tool.name === call.data.name)) return failure(deckentCallId, 'NATIVE_BRIDGE_TOOL_UNKNOWN', 'session');
    const key = correlation.data.kind === 'claude-tool-use' ? correlation.data.toolUseId : correlation.data.callId;
    const fingerprint = digest(JSON.stringify(request.params)).toString('hex'), previous = replay.get(key);
    const id = context.mcpReq.id, signal = context.mcpReq.signal, delivery = inFlight.get(id);
    if (previous) {
      const repeated = { ...call.data, id: previous.deckentCallId };
      if (previous.digest === fingerprint) return serve(previous.result, repeated, id, signal, delivery);
      input.port.checkResultDelivery?.(repeated);
      return failure(deckentCallId, 'NATIVE_BRIDGE_REPLAY_CONFLICT', 'session');
    }
    if (closing) return failure(deckentCallId, 'NATIVE_BRIDGE_CLOSED', 'session');
    if (replay.size >= limits.replayMaxEntries || replayBytes + bridge.frameMaxBytes > limits.replayMaxBytes) {
      replayLimitReached = true;
      return failure(deckentCallId, 'NATIVE_BRIDGE_REPLAY_LIMIT', 'limit');
    }
    // Reserve before awaiting K1; duplicates share this promise even during approval. No eviction permits a second effect.
    replayBytes += bridge.frameMaxBytes;
    const received = Date.now();
    record(call.data, 'received');
    const pending = Promise.resolve().then(() => propose(call.data, correlation.data, context.mcpReq.signal, received));
    replay.set(key, { digest: fingerprint, deckentCallId: call.data.id, result: pending });
    // The SDK suppresses a cancelled request's response; explicitly end its SSE instead of keeping it alive forever.
    // Only the original stream may publish delivery proof. Replays share its result, including after a disconnect.
    return serve(pending, call.data, id, signal, delivery, true);
  });
  const candidates = new WeakMap<CallToolResult, Candidate>();
  async function serve(pending: Promise<CallToolResult>, call: AgentToolCall, id: RequestId, signal: AbortSignal, delivery: BridgeDelivery | undefined, original = false) {
    const cancelled = () => transport.closeSSEStream(id);
    signal.addEventListener('abort', cancelled, { once: true });
    try {
      const value = await pending, proof = candidates.get(value);
      const check = () => input.port.checkResultDelivery?.(call) !== false;
      if (!check()) return failure(call.id, 'BRAIN_SAME_TURN_REFUSED', 'session');
      if (!fits(id, value)) { if (proof) proof.suppressed = true; return failure(call.id, 'NATIVE_BRIDGE_FRAME_LIMIT', 'limit'); }
      if (delivery) observeDelivery(delivery, id, writing, check, input.port, call, value, original ? proof : undefined, () => !closing && !signal.aborted);
      return value;
    } finally { signal.removeEventListener('abort', cancelled); }
  }
  async function propose(call: AgentToolCall, correlation: NativeAgentCorrelation, signal: AbortSignal, received: number): Promise<CallToolResult> {
    return timedProposal(session, input.port, call, lifetime.signal, signal, received, record,
      code => {
        const answer = failure(call.id, code, 'cancelled');
        // A timeout is transport evidence only. Require the same original-stream delivery proof as a host error.
        if (code === 'NATIVE_BRIDGE_READ_TIMEOUT' && 'callId' in correlation && input.port.selectedReadTimeout)
          candidates.set(answer, { host: envelope(call.id, code), signal: lifetime.signal, suppressed: false, readTimeout: true });
        return answer;
      }, async combined => {
        const value = await input.port.propose(call, correlation, combined);
        const parsed = nativeAgentToolResultSchema.safeParse(value);
        if (!parsed.success || parsed.data.turnId !== session.turnId || parsed.data.generation !== session.generation || parsed.data.deckentCallId !== call.id) return failure(call.id, 'NATIVE_BRIDGE_RESULT_INVALID', 'session');
        const answer = result(parsed.data, parsed.data.outcome.status === 'error');
        if (!fits('', answer)) return failure(call.id, 'NATIVE_BRIDGE_FRAME_LIMIT', 'limit');
        if ('callId' in correlation && input.port.selected && parsed.data.outcome.status === 'error') candidates.set(answer, { host: value, signal: combined, suppressed: false });
        return answer;
      }, () => failure(call.id, 'NATIVE_BRIDGE_RESULT_UNKNOWN', 'uncertain'));
  }
  const close = () => {
    if (closing) return closing;
    let resolveClose!: () => void, rejectClose!: (error: unknown) => void;
    const pending = new Promise<void>((resolve, reject) => { resolveClose = resolve; rejectClose = reject; });
    closing = pending;
    // Fence queued proposals synchronously, before awaiting the transport close.
    void (async () => {
      lifetime.abort(); input.signal?.removeEventListener('abort', onAbort);
      for (const response of responses) response.destroy();
      try { await server.close(); }
      catch { throw headlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', { check: 'realm-bridge-close' }); }
      finally { replay.clear(); }
    })().then(resolveClose, rejectClose);
    return pending;
  };
  const onAbort = () => { void close().catch(() => undefined); };
  input.signal?.addEventListener('abort', onAbort, { once: true });
  await server.connect(transport);
  if (input.signal?.aborted) await close();
  async function handle(request: IncomingMessage, response: ServerResponse, count: (bytes: number) => boolean): Promise<void> {
    // Authenticate before reading/parsing the request body. Every method, including GET/DELETE, is turn-bound.
    const token = request.headers[bridge.tokenHeaderName.toLowerCase()];
    if (closing || typeof token !== 'string' || !timingSafeEqual(tokenDigest, digest(token))) { refuseBridge(response, 403, 'NATIVE_BRIDGE_TOKEN_INVALID'); return; }
    if (request.headers.origin !== undefined && request.headers.origin !== `http://${bridge.sentinelHost}`) { refuseBridge(response, 403, 'NATIVE_BRIDGE_ORIGIN_INVALID'); return; }
    if (active >= limits.maxConnections) { refuseBridge(response, 429, 'NATIVE_BRIDGE_CONNECTION_LIMIT'); return; }
    active++; responses.add(response); let rpcKey: RequestId | undefined;
    const delivery: BridgeDelivery = {};
    try {
      const headers = new Headers(); for (const [name, value] of Object.entries(request.headers)) if (typeof value === 'string') headers.set(name, value);
      let body: unknown;
      if (request.method === 'POST') body = await bridgeBody(request, bridge.bodyMaxBytes, count);
      const rpcId = object(body)['id'];
      if (rpcId !== undefined && !(typeof rpcId === 'string' && rpcId.length > 0 && !rpcId.includes('\0')
        || typeof rpcId === 'number' && Number.isSafeInteger(rpcId))) { refuseBridge(response, 400, 'NATIVE_BRIDGE_REQUEST_INVALID'); return; }
      if (rpcId !== undefined && Buffer.byteLength(JSON.stringify(rpcId)) > bridge.frameMaxBytes / 2) { refuseBridge(response, 400, 'NATIVE_BRIDGE_REQUEST_INVALID'); return; }
      const initialize = object(body)['method'] === 'initialize', offered = request.headers['mcp-session-id'];
      if (initialize ? initializing || sessionId !== undefined || offered !== undefined : sessionId === undefined || offered !== sessionId) {
        refuseBridge(response, 409, 'NATIVE_BRIDGE_SESSION_INVALID'); return;
      }
      if (rpcId !== undefined) {
        const key = rpcId as RequestId;
        if (inFlight.has(key)) { refuseBridge(response, 409, 'NATIVE_BRIDGE_REPLAY_CONFLICT'); return; }
        inFlight.set(key, delivery); rpcKey = key;
      }
      if (initialize) initializing = true;
      const source = await transport.handleRequest(new Request(url, { method: request.method ?? 'GET', headers }), body === undefined ? {} : { parsedBody: body });
      await bridgeResponse(source, response, bridge.frameMaxBytes, count, safe, delivery);
      if (request.method === 'DELETE' && source.ok) await close();
    } catch (error) {
      if (!response.destroyed) refuseBridge(response, isCodedError(error, 'NATIVE_BRIDGE_BODY_LIMIT') ? 413 : 400,
        isCodedError(error, 'NATIVE_BRIDGE_BODY_LIMIT') ? 'NATIVE_BRIDGE_BODY_LIMIT' : 'NATIVE_BRIDGE_REQUEST_INVALID');
    }
    finally { active--; responses.delete(response); if (rpcKey !== undefined) inFlight.delete(rpcKey); }
  }
  return Object.freeze({ sentinelHost: bridge.sentinelHost, path: bridge.path, maxConnections: limits.maxConnections, url,
    observeStatistics(read: NonNullable<typeof sample>) { sample = read; }, mcpStatistics: () => sample?.(),
    observeCalls(listener: Trace) { trace = listener; },
    get replayLimitReached() { return replayLimitReached; },
    toJSON: () => ({ url, turnId: session.turnId, generation: session.generation }),
    /** Only put these into the private Claude MCP file or the explicitly built Codex environment. Never log this object. */
    turnToken, tokenHeader, tokenEnvName: bridge.tokenEnvName, known, project: safe, progressIntervalMs, handle, close,
    cancel: async () => { await close(); return input.port.cancel(); }, revoke: async () => { await close(); return input.port.revoke(); } });
}
