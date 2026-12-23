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
  /** A service from before v33 closes today's envelope without an answer, before it reads the operation. The same connection failure can be a stopping or
   * broken service, so only a service that leaves today's describe unanswered and then answers an older one is named as older. Read-only and bounded. */
  const olderService = async (signal?: AbortSignal): Promise<RuntimeServiceLifecycleVersion | null> => {
    try {
      const context = await ports.prepare(), bound = AbortSignal.timeout(context.service.headerTimeoutMs), within = signal ? AbortSignal.any([signal, bound]) : bound;
      const answers = (version: RuntimeServiceLifecycleVersion) => ports.request(context, { schemaVersion: version, requestId: randomUUID(), operation: 'describeService', input: {} } as RuntimeServiceRequest, within)
        .then(response => response.ok, error => { if (isCodedError(error, 'LOCAL_RUNTIME_TRANSPORT') && !within.aborted) return false; throw error; });
      if (await answers(RUNTIME_SERVICE_SCHEMA_VERSION)) return null;
      for (const version of runtimeServiceOlderVersions({ code: 'LOCAL_RUNTIME_TRANSPORT' })) if (await answers(version)) return version;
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
