import { beginTimingRead, ErrorRegistry, isCodedError, type GlobalFolder } from '#platform/index.js';
import { randomUUID } from 'node:crypto';
import type { AgentTurnStreamEvent, ModelInvocationDeltaSink, ModelInvocationDelta } from '#domain/index.js';
import { isRuntimeServiceGlobalFolderOperation } from './global-folder.js';
import { prepareRuntimeClientRequest, acceptRuntimeClientResponse } from './client.js';
import { RUNTIME_SERVICE_SCHEMA_VERSION, runtimeServiceOlderVersions, type RuntimeServiceOperation, type RuntimeServiceDelivery, type RuntimeServiceLifecycleVersion, type RuntimeServiceRequest, type RuntimeServiceResponse } from './service-protocol.js';
/** Envelope, delivery bounds, event flattening and errors have one client owner; native transport remains a host port. */
export function createRuntimeRequestTransport<Context extends { service: { responseMaxBytes: number; inputMaxBytes: number; headerTimeoutMs: number } }>(ports: {
  /** The global folder of the caller's settings and secrets, as its surface selected it. */ globalFolder(): Promise<GlobalFolder | null>;
  prepare(): Promise<Context>; channel(): string | undefined; failure(error: unknown): unknown;
  request(context: Context, request: RuntimeServiceRequest, signal?: AbortSignal): Promise<RuntimeServiceResponse>;
  stream(context: Context, request: RuntimeServiceRequest, sink: (deltas: readonly ModelInvocationDelta[]) => void, signal?: AbortSignal): Promise<RuntimeServiceResponse>;
  turn(context: Context, request: RuntimeServiceRequest, sink: (events: readonly AgentTurnStreamEvent[]) => void, signal?: AbortSignal): Promise<RuntimeServiceResponse>;
}) {
  /** A service from before v33 closes today's envelope before it reads the operation, but a lost connection alone says nothing: today's service answers an
   * older describe too, and any one probe can be lost. Only an answer today's service cannot give names an older one: a describe of the protocol before that
   * service's own, which every service since v33 refuses by name. Without it the original failure stands and the outcome is unknown. Read-only and bounded. */
  const olderService = async (signal?: AbortSignal): Promise<RuntimeServiceLifecycleVersion | null> => {
    try {
      const context = await ports.prepare(), bound = AbortSignal.timeout(context.service.headerTimeoutMs), within = signal ? AbortSignal.any([signal, bound]) : bound;
      /** null: closed unanswered; false: refused as a foreign protocol; true: any other answer, BUSY included. */
      const speaks = (version: number) => ports.request(context, { schemaVersion: version, requestId: randomUUID(), operation: 'describeService', input: {} } as unknown as RuntimeServiceRequest, within)
        .then(response => response.ok || response.error.code !== 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', error => { if (isCodedError(error, 'LOCAL_RUNTIME_TRANSPORT') && !within.aborted) return null; throw error; });
      if (await speaks(RUNTIME_SERVICE_SCHEMA_VERSION) !== null) return null;
      for (const version of runtimeServiceOlderVersions({ code: 'LOCAL_RUNTIME_TRANSPORT' })) if (await speaks(version) && await speaks(version - 1)) return version;
    } catch { /* the original failure stands */ }
    return null;
  };
  return async (operation: RuntimeServiceOperation, input: unknown, delivery?: RuntimeServiceDelivery, signal?: AbortSignal,
    onDelta?: ModelInvocationDeltaSink, version: RuntimeServiceLifecycleVersion = RUNTIME_SERVICE_SCHEMA_VERSION, onEvent?: (event: AgentTurnStreamEvent) => void): Promise<unknown> => {
    const endTiming = beginTimingRead('runtime-request', operation);
    let answered = false; // a stream that already delivered was admitted by this protocol: its loss is an unknown outcome, never "nothing was run"
    try {
      const context = await ports.prepare(), requestId = randomUUID();
      const request = prepareRuntimeClientRequest(version, requestId, operation, input, { ...context.service, maxResultBytes: delivery?.maxResultBytes, channel: ports.channel() },
        isRuntimeServiceGlobalFolderOperation(operation) ? await ports.globalFolder() : null);
      const response = onEvent ? await ports.turn(context, request, events => { answered = true; for (const event of events) onEvent(event); }, signal)
        : onDelta ? await ports.stream(context, request, deltas => { answered = true; for (const delta of deltas) onDelta(delta); }, signal) : await ports.request(context, request, signal);
      return acceptRuntimeClientResponse(response);
    } catch (error) {
      const service = isCodedError(error, 'LOCAL_RUNTIME_TRANSPORT') && !answered && operation !== 'describeService' && operation !== 'shutdownService' && !signal?.aborted ? await olderService(signal) : null;
      throw service === null ? ports.failure(error) : ErrorRegistry.createError('RUNTIME_SERVICE_VERSION_UNSUPPORTED', { params: { service, client: RUNTIME_SERVICE_SCHEMA_VERSION } });
    } finally { endTiming?.(); }
  };
}
