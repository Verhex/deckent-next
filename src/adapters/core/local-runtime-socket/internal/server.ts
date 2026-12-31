import { RUNTIME_SERVICE_SCHEMA_VERSION } from '#engine/index.js';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { isRuntimeServiceStreamingOperation, isRuntimeServiceTurnOperation, runtimeServiceLifecycleAnswer, runtimeServiceLifecycleRequestSchema, runtimeServiceRequestSchema, runtimeServiceResponseSchema,
  runtimeServiceVersionRefusal, type RuntimeServiceRequest, type RuntimeServiceResponse } from '#engine/index.js';
import { createServerStreamChannel, type RuntimeServiceStreamChannel } from './stream-channel.js';
import { createServerTurnChannel, type RuntimeServiceSurfaceChannel, type RuntimeServiceTurnChannel } from './event-channel.js';
import { listenWithPeerIdentity, type LocalPeerIdentity, type PeerClosure } from './peer.js';
import { encodeServiceFrame, ServiceFrameDecoder, ServiceFrameError } from './framing.js';
import { assertSocketPublicationBudget, LocalRuntimeSocketError, releaseRuntimeSocketDirectory, removeOwnedSocket, resolveSocketOptions,
  type LocalRuntimeSocketOptions, type ResolvedLocalRuntimeSocketOptions } from './endpoint.js';
import { acquireLedgerLock, type LedgerLock } from './ledger-lock.js';
import { INPUT_VALIDATION_LIMITS, graphInputValidationLimit, inputWithinValidationLimit } from '#platform/index.js';

type RuntimeServiceHandlerReply = RuntimeServiceResponse | Readonly<{
  response: RuntimeServiceResponse;
  afterResponseOrDisconnect: () => void;
}>;
/** `stream` is present only for streamed operations, `turn` only for turn operations and `surface` only for `followSurfaceEvents`; their frames precede the one final response frame. */
export type RuntimeServiceHandler = (request: RuntimeServiceRequest, peer: LocalPeerIdentity,
  stream?: RuntimeServiceStreamChannel, turn?: RuntimeServiceTurnChannel, surface?: RuntimeServiceSurfaceChannel) => RuntimeServiceHandlerReply | Promise<RuntimeServiceHandlerReply>;
export interface LocalRuntimeSocketServer { readonly endpoint: string; readonly termination: Promise<PeerClosure>; stopAccepting(): void; disconnectClients(): void; dispose(): Promise<void> }

function listen(server: Server, endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const error = (cause: Error & { code?: string }) => {
      server.off('listening', ready);
      reject(cause);
    };
    const ready = () => { server.off('error', error); resolve(); };
    server.once('error', error);
    server.once('listening', ready);
    server.listen(endpoint);
  });
}
function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
/** Whether a process listens at this path now; a full backlog is one too. */
function answers(endpoint: string): Promise<boolean> {
  return new Promise(resolve => {
    const probe = connect(endpoint);
    probe.once('connect', () => { probe.destroy(); resolve(true); });
    probe.once('error', error => resolve((error as NodeJS.ErrnoException).code === 'EAGAIN'));
  });
}
function transportFailure(requestId: string, code = 'RUNTIME_SERVICE_TRANSPORT'): RuntimeServiceResponse {
  return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, ok: false, error: { code, category: 'error' } };
}
function isAfterResponseOrDisconnect(value: unknown): value is () => void { return typeof value === 'function'; }
function reply(value: RuntimeServiceHandlerReply) {
  if (value && typeof value === 'object' && 'response' in value && 'afterResponseOrDisconnect' in value) {
    const wrapped = value as { response: RuntimeServiceResponse; afterResponseOrDisconnect: unknown };
    if (!isAfterResponseOrDisconnect(wrapped.afterResponseOrDisconnect)) throw new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT');
    return { response: runtimeServiceResponseSchema.parse(wrapped.response), afterResponseOrDisconnect: wrapped.afterResponseOrDisconnect };
  }
  return { response: runtimeServiceResponseSchema.parse(value), afterResponseOrDisconnect: undefined };
}

function accept(socket: Socket, options: ResolvedLocalRuntimeSocketOptions, handler: RuntimeServiceHandler, peer: LocalPeerIdentity, graphMaxNodes: number): void {
  const decoder = new ServiceFrameDecoder(options.inputMaxBytes);
  const headerTimer = setTimeout(() => socket.destroy(new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT')),
    options.headerTimeoutMs);
  headerTimer.unref();
  let responseTimer: ReturnType<typeof setTimeout> | undefined;
  let disconnected = false;
  let afterResponseOrDisconnect: (() => void) | undefined;
  let handedOff = false;
  const finishHandoff = () => {
    if (handedOff || !afterResponseOrDisconnect) return;
    handedOff = true;
    try { afterResponseOrDisconnect(); } catch { /* Lifecycle ownership remains outside transport. */ }
  };
  const disconnectedNow = () => {
    disconnected = true; clearTimeout(headerTimer); if (responseTimer) clearTimeout(responseTimer); finishHandoff();
  };
  socket.on('data', chunk => {
    try {
      if (!Buffer.isBuffer(chunk)) throw new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT');
      decoder.push(chunk);
    } catch { socket.destroy(); }
  });
  socket.once('end', () => {
    clearTimeout(headerTimer);
    let request: RuntimeServiceRequest, replyVersion: number = RUNTIME_SERVICE_SCHEMA_VERSION, raw: unknown;
    try {
      raw = decoder.finish();
      if (!inputWithinValidationLimit(raw, raw && typeof raw === 'object' && 'operation' in raw && (raw.operation === 'proposeRun' || raw.operation === 'createRun')
        ? { maxNodes: graphMaxNodes } : INPUT_VALIDATION_LIMITS.ipc)) { socket.destroy(); return; }
      const current = runtimeServiceRequestSchema.safeParse(raw);
      if (current.success) request = current.data;
      else {
        // Lifecycle compatibility window: an older client may still describe or stop this service.
        const lifecycle = runtimeServiceLifecycleRequestSchema.parse(raw);
        replyVersion = lifecycle.schemaVersion;
        request = runtimeServiceRequestSchema.parse({ ...lifecycle, schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION });
      }
    } catch {
      // v33: a well-formed envelope of another version gets the typed refusal in its own version, never dispatched; anything else is closed.
      const refusal = runtimeServiceVersionRefusal(raw);
      try { if (refusal) { socket.end(encodeServiceFrame(refusal, options.responseMaxBytes)); return; } } catch { /* closed below */ }
      socket.destroy(); return;
    }
    const versioned = (response: RuntimeServiceResponse) => runtimeServiceLifecycleAnswer(replyVersion, request.operation, response);
    // Prove a correlated error can be delivered before admitting any effect. Tiny limits must not fail after dispatch.
    let limitFrame: Buffer;
    try { limitFrame = encodeServiceFrame(versioned(transportFailure(request.requestId, 'RUNTIME_SERVICE_RESPONSE_LIMIT')), options.responseMaxBytes); }
    catch { socket.destroy(); return; }
    // Streamed deltas share the response byte limit per frame and, in total, one more response's worth of bytes.
    const stream = isRuntimeServiceStreamingOperation(request.operation)
      ? createServerStreamChannel(socket, request.requestId, options.responseMaxBytes, options.responseMaxBytes) : undefined;
    // Turn events are required data: bounded per frame and by what may wait unread, never in total (Jev 9df04efb).
    const turn = isRuntimeServiceTurnOperation(request.operation)
      ? createServerTurnChannel(socket, request.requestId, options.responseMaxBytes, 4 * options.responseMaxBytes) : undefined;
    // A subscription pulls one frame at a time: what may wait unread is one response's worth.
    const surface = request.operation === 'followSurfaceEvents'
      ? createServerTurnChannel(socket, request.requestId, options.responseMaxBytes, options.responseMaxBytes, 'surface') : undefined;
    void Promise.resolve().then(() => stream ? handler(request, peer, stream) : turn ? handler(request, peer, undefined, turn)
      : surface ? handler(request, peer, undefined, undefined, surface as unknown as RuntimeServiceSurfaceChannel) : handler(request, peer)).then(reply)
      .then(value => {
        stream?.finish(); turn?.finish(); surface?.finish();
        let response = value.response;
        // A required event that could not be delivered is a capacity failure, never a successful or user-cancelled turn.
        if (turn?.signal.reason instanceof ServiceFrameError && turn.signal.reason.code === 'SERVICE_FRAME_LIMIT') {
          response = transportFailure(request.requestId, 'RUNTIME_CHAT_EVENT_TOO_LARGE');
        }
        // The same for a subscription frame: a typed capacity failure, never `ok` with a clean `stopping`.
        if (surface?.signal.reason instanceof ServiceFrameError && surface.signal.reason.code === 'SERVICE_FRAME_LIMIT') response = transportFailure(request.requestId, 'RUNTIME_SERVICE_RESPONSE_LIMIT');
        afterResponseOrDisconnect = value.afterResponseOrDisconnect;
        if (disconnected) { finishHandoff(); return; }
        if (response.requestId !== request.requestId) response = transportFailure(request.requestId);
        responseTimer = setTimeout(() => socket.destroy(new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT')), options.responseTimeoutMs);
        responseTimer.unref();
        try {
          let frame: Buffer;
          try { frame = encodeServiceFrame(versioned(response), options.responseMaxBytes); }
          catch (error) {
            if (!(error instanceof ServiceFrameError) || error.code !== 'SERVICE_FRAME_LIMIT') throw error;
            frame = limitFrame;
          }
          socket.end(frame, () => {
            if (responseTimer) clearTimeout(responseTimer); finishHandoff();
          });
        } catch { socket.destroy(); }
      }, () => {
        stream?.finish(); turn?.finish(); surface?.finish();
        if (!disconnected) {
          try { socket.end(encodeServiceFrame(versioned(transportFailure(request.requestId)), options.responseMaxBytes)); } catch { socket.destroy(); }
        }
      });
  });
  socket.once('error', disconnectedNow);
  socket.once('close', disconnectedNow);
}

/** Installation custody of one endpoint: a kernel-owned abstract socket that no other live host can bind and that the kernel
 * releases when the process dies. Hold it before any startup work that must not race a live service (ledger backup/migration), then
 * start the listener under the same custody (Astra 2054 R1). It proves nothing about another endpoint: the runtime socket is a
 * configurable layout resource, so work owned under custody names `custodyId` (Astra 2145 R1). With `ledgerLock` (the runtime service
 * always passes it; LEDGER-SINGLETON, owner 2026-09-28), the custody of that ledger is taken first and held and released together with
 * the endpoint guard: a second service on another endpoint of the same ledger is refused before it holds anything. */
export interface LocalRuntimeSocketGuard {
  readonly custodyId: string;
  start(handler: RuntimeServiceHandler): Promise<LocalRuntimeSocketServer>;
  release(): Promise<void>;
}

export async function acquireLocalRuntimeSocketGuard(options: LocalRuntimeSocketOptions, ledgerLock?: string, graph?: Readonly<{ maxTasks: number; maxEdges: number; maxDepth: number }>): Promise<LocalRuntimeSocketGuard> {
  const { maxNodes: graphMaxNodes } = graphInputValidationLimit(graph);
  if (graphMaxNodes < 1) throw new LocalRuntimeSocketError('LOCAL_RUNTIME_OPTIONS');
  const resolved = await resolveSocketOptions(options);
  assertSocketPublicationBudget(resolved.endpoint);
  const ledger = ledgerLock === undefined ? null : acquireLedgerLock(ledgerLock);
  const guard = createServer({ allowHalfOpen: true }, socket => socket.destroy());
  try {
    await listen(guard, resolved.guardEndpoint);
    // A service of an earlier build holds another guard name: its live endpoint is never replaced.
    if (await answers(resolved.endpoint)) throw new LocalRuntimeSocketError('LOCAL_RUNTIME_ALREADY_RUNNING');
  } catch (error) {
    guard.close(); ledger?.release();
    if (error instanceof LocalRuntimeSocketError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new LocalRuntimeSocketError('LOCAL_RUNTIME_ALREADY_RUNNING');
    throw new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT', { cause: error });
  }
  let state: 'held' | 'started' | 'released' = 'held';
  return Object.freeze({
    custodyId: resolved.custodyId,
    async start(handler: RuntimeServiceHandler) {
      if (state !== 'held') throw new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT');
      state = 'started';
      return await listenUnderGuard(resolved, guard, handler, ledger, graphMaxNodes);
    },
    async release() {
      if (state !== 'held') return;
      state = 'released';
      try { await releaseRuntimeSocketDirectory(resolved.endpoint); await close(guard).catch(() => undefined); } finally { ledger?.release(); }
    },
  });
}

export async function startLocalRuntimeSocketServer(options: LocalRuntimeSocketOptions,
  handler: RuntimeServiceHandler): Promise<LocalRuntimeSocketServer> {
  return await (await acquireLocalRuntimeSocketGuard(options)).start(handler);
}

async function listenUnderGuard(resolved: ResolvedLocalRuntimeSocketOptions, guard: Server,
  handler: RuntimeServiceHandler, ledger: LedgerLock | null, graphMaxNodes: number): Promise<LocalRuntimeSocketServer> {
  let endpoint: ReturnType<typeof listenWithPeerIdentity> | undefined;
  try {
    await removeOwnedSocket(resolved.endpoint, true);
    endpoint = listenWithPeerIdentity(resolved.endpoint, resolved.maxConnections,
      (socket, peer) => accept(socket, resolved, handler, peer, graphMaxNodes), resolved.acceptRetryDelayMs, resolved.acceptRetryLimit);
  } catch (error) {
    endpoint?.stopAccepting(); endpoint?.disconnectClients();
    try {
      if (endpoint) { await Promise.all([endpoint.drained, endpoint.settled]); endpoint.removeEndpoint(); }
    } finally { await close(guard).catch(() => undefined); ledger?.release(); }
    if (error instanceof LocalRuntimeSocketError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'LOCAL_PEER_PUBLICATION_UNSUPPORTED') {
      throw new LocalRuntimeSocketError('LOCAL_RUNTIME_NATIVE_UNAVAILABLE', { cause: error });
    }
    throw new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT', { cause: error });
  }
  let stopping: Promise<void> | null = null;
  let disposed: Promise<void> | null = null;
  const stopAccepting = () => {
    if (!stopping) { endpoint.stopAccepting(); stopping = Promise.all([endpoint.drained, endpoint.settled]).then(() => undefined); }
  };
  const disconnectClients = () => {
    endpoint.disconnectClients();
  };
  const dispose = async () => {
    if (disposed) return await disposed;
    stopAccepting();
    const stopped = stopping;
    if (!stopped) throw new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT');
    disposed = (async () => {
      await stopped;
      // The ledger custody is released with the endpoint guard, after admitted work settled, never before.
      try { endpoint.removeEndpoint(); await releaseRuntimeSocketDirectory(resolved.endpoint); }
      finally { try { await close(guard); } finally { ledger?.release(); } }
    })();
    return await disposed;
  };
  return Object.freeze({ endpoint: resolved.endpoint, termination: endpoint.settled, stopAccepting, disconnectClients, dispose });
}
