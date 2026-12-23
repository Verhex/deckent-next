import { beginTimingRead, ErrorRegistry, isCodedError, type GlobalFolder } from '#platform/index.js';
import { randomUUID } from 'node:crypto';
import type { AgentTurnStreamEvent, ModelInvocationDeltaSink, ModelInvocationDelta } from '#domain/index.js';
import { isRuntimeServiceGlobalFolderOperation } from './global-folder.js';
import { prepareRuntimeClientRequest, acceptRuntimeClientResponse } from './client.js';
import { RUNTIME_SERVICE_LAST_PUBLISHED, RUNTIME_SERVICE_SCHEMA_VERSION, type RuntimeServiceOperation, type RuntimeServiceDelivery, type RuntimeServiceLifecycleVersion, type RuntimeServiceRequest, type RuntimeServiceResponse } from './service-protocol.js';
/** Envelope, delivery bounds, event flattening and errors have one client owner; native transport remains a host port. */
export function createRuntimeRequestTransport<Context extends { service: { responseMaxBytes: number; inputMaxBytes: number; headerTimeoutMs: number } }>(ports: {
  /** The global folder of the caller's settings and secrets, as its surface selected it. */ globalFolder(): Promise<GlobalFolder | null>;
  prepare(): Promise<Context>; channel(): string | undefined; failure(error: unknown): unknown;
  request(context: Context, request: RuntimeServiceRequest, signal?: AbortSignal): Promise<RuntimeServiceResponse>;
  stream(context: Context, request: RuntimeServiceRequest, sink: (deltas: readonly ModelInvocationDelta[]) => void, signal?: AbortSignal): Promise<RuntimeServiceResponse>;
  turn(context: Context, request: RuntimeServiceRequest, sink: (events: readonly AgentTurnStreamEvent[]) => void, signal?: AbortSignal): Promise<RuntimeServiceResponse>;
}) {
  /** Who answers after a written request got no answer. A v32 service closes today's envelope unanswered, and only it answers a describe of the protocol before its own (every later one
   * refuses that by name). This proves who listens now, never who took the request: it adds the version to an unknown outcome and never decides one. Read-only and bounded. */
  const olderService = async (signal?: AbortSignal): Promise<number | null> => {
    try {
      const context = await ports.prepare(), bound = AbortSignal.timeout(context.service.headerTimeoutMs), service = RUNTIME_SERVICE_LAST_PUBLISHED.protocol;
      const probe = { schemaVersion: service - 1, requestId: randomUUID(), operation: 'describeService', input: {} } as unknown as RuntimeServiceRequest;
      return (await ports.request(context, probe, signal ? AbortSignal.any([signal, bound]) : bound)).ok ? service : null;
    } catch { return null; }
  };
  return async (operation: RuntimeServiceOperation, input: unknown, delivery?: RuntimeServiceDelivery, signal?: AbortSignal,
    onDelta?: ModelInvocationDeltaSink, version: RuntimeServiceLifecycleVersion = RUNTIME_SERVICE_SCHEMA_VERSION, onEvent?: (event: AgentTurnStreamEvent) => void): Promise<unknown> => {
    const endTiming = beginTimingRead('runtime-request', operation);
    try {
      const context = await ports.prepare(), requestId = randomUUID();
      const request = prepareRuntimeClientRequest(version, requestId, operation, input, { ...context.service, maxResultBytes: delivery?.maxResultBytes, channel: ports.channel() },
        isRuntimeServiceGlobalFolderOperation(operation) ? await ports.globalFolder() : null);
      const response = onEvent ? await ports.turn(context, request, events => { for (const event of events) onEvent(event); }, signal)
        : onDelta ? await ports.stream(context, request, deltas => { for (const delta of deltas) onDelta(delta); }, signal) : await ports.request(context, request, signal);
      return acceptRuntimeClientResponse(response);
    } catch (error) {
      const failure = ports.failure(error), lost = isCodedError(error, 'LOCAL_RUNTIME_TRANSPORT') && operation !== 'describeService' && operation !== 'shutdownService' && !signal?.aborted;
      const service = lost ? await olderService(signal) : null;
      throw service === null ? failure : ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT', { cause: failure, params: { service, client: RUNTIME_SERVICE_SCHEMA_VERSION } });
    } finally { endTiming?.(); }
  };
}
