import { approvalCommandSchema, approvalQuerySchema, runtimeServiceResultCapacity, RuntimeServiceProtocolError, type RuntimeServiceRequest } from '#engine/index.js';
import type { LocalPeerIdentity, RuntimeServiceTurnChannel } from '#adapters/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import { cancelPeerConfiguredChatTurn, runPeerConfiguredChatTurn, steerPeerConfiguredChatTurn, type RuntimeChatTurnHost } from '#composition/core/agent-turn/index.js';

type ActiveTurn = { scopeId: string; cards: Set<string>; channel: RuntimeServiceTurnChannel; language?: string };
export type ActiveTurns = Map<Promise<unknown>, ActiveTurn>;

/** Only a card actually emitted on a still open turn. Worker cards can also hold a decision capability. */
export function openTurnCard(active: ActiveTurns, request: RuntimeServiceRequest): boolean {
  const input = request.operation === 'inspectApproval' ? approvalQuerySchema.safeParse(request.input).data
    : request.operation === 'decideApproval' ? approvalCommandSchema.safeParse(request.input).data : undefined;
  if (!input) return false;
  for (const turn of active.values()) {
    if (turn.scopeId === input.scopeId && turn.cards.has(input.approvalId) && !turn.channel.signal.aborted) return true;
  }
  return false;
}

/** `chatTurn` needs the connection's turn channel; `cancelChatTurn` and `steerChatTurn` (v30) are single-frame control operations. Peer identity is the socket's. */
export function executeConfiguredRuntimeChatTurnOperation(projectRoot: string, request: RuntimeServiceRequest, peer: LocalPeerIdentity,
  responseMaxBytes: number, options: ConfigLoadOptions, host: RuntimeChatTurnHost, turn?: RuntimeServiceTurnChannel, active?: ActiveTurns) {
  if (!request.delivery) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  const delivery = { maxResultBytes: runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery.maxResultBytes) };
  if (request.operation === 'cancelChatTurn') return cancelPeerConfiguredChatTurn(projectRoot, request.input, peer, options, host);
  if (request.operation === 'steerChatTurn') return steerPeerConfiguredChatTurn(projectRoot, request.input, peer, options, host);
  if (request.operation === 'chatTurn' && turn) {
    const { scopeId, language } = request.input as import('#domain/index.js').ChatTurnCommand;
    const cards = new Set<string>();
    const running = runPeerConfiguredChatTurn(projectRoot, request.input, peer, options, delivery, host, { ...turn, answersNoCard: request.channel === 'desktop', emit(event) {
      if (event.kind === 'approval.requested') cards.add(event.approvalId);
      if (event.kind === 'approval.settled') cards.delete(event.approvalId);
      turn.emit(event);
    } });
    active?.set(running, { scopeId, cards, channel: turn, ...(language ? { language } : {}) });
    return running.finally(() => active?.delete(running));
  }
  throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
}
