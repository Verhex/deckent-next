import { runtimeServiceResultCapacity, RuntimeServiceProtocolError, type RuntimeServiceRequest } from '#engine/index.js';
import type { LocalPeerIdentity, RuntimeServiceTurnChannel } from '#adapters/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import { cancelPeerConfiguredChatTurn, runPeerConfiguredChatTurn, steerPeerConfiguredChatTurn, type RuntimeChatTurnHost } from '#composition/core/agent-turn/index.js';

/** `chatTurn` needs the connection's turn channel; `cancelChatTurn` and `steerChatTurn` (v30) are single-frame control operations. Peer identity is the socket's. */
export function executeConfiguredRuntimeChatTurnOperation(projectRoot: string, request: RuntimeServiceRequest, peer: LocalPeerIdentity,
  responseMaxBytes: number, options: ConfigLoadOptions, host: RuntimeChatTurnHost, turn?: RuntimeServiceTurnChannel, active?: Set<Promise<unknown>>) {
  if (!request.delivery) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  const delivery = { maxResultBytes: runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery.maxResultBytes) };
  if (request.operation === 'cancelChatTurn') return cancelPeerConfiguredChatTurn(projectRoot, request.input, peer, options, host);
  if (request.operation === 'steerChatTurn') return steerPeerConfiguredChatTurn(projectRoot, request.input, peer, options, host);
  if (request.operation === 'chatTurn' && turn) {
    const running = runPeerConfiguredChatTurn(projectRoot, request.input, peer, options, delivery, host, turn);
    active?.add(running);
    return running.finally(() => active?.delete(running));
  }
  throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
}
