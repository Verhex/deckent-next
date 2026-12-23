import { AI_PROPOSAL_REGISTRY } from '#domain/core/agent-tool/index.js';
import type { AgentTurnStreamEvent } from './contract.js';

/** v34 carries the call id, not the proposal command. Use the same input on both sides. */
export const proposalCommandSeed = (scope: string, turn: string, call: string) => `propose-work:1\0${scope}\0${turn}\0${call}`;
export const proposalCommandId = (digest: string) => `propose-work-${digest.slice(0, 40)}`;

/** Only service work events and the work tool's own receipt identify an admission. Model text is not evidence. */
export function turnWorkEvidence(unconfirmed: (code: string) => boolean) {
  const work = new Map<string, 'planning' | 'approved' | 'admitted' | 'unknown'>();
  return {
    observe(event: AgentTurnStreamEvent) {
      if (event.kind === 'work') {
        if (event.phase === 'admitted') work.set(event.callId, 'admitted');
        else if (!work.has(event.callId)) work.set(event.callId, 'planning');
      }
      if (event.kind === 'approval.settled' && work.get(event.callId) === 'planning') {
        if (event.outcome === 'allow') work.set(event.callId, 'approved');
        else work.delete(event.callId);
      }
      if (event.kind === 'tool.finished' && event.name === AI_PROPOSAL_REGISTRY.tools.work
        && event.status !== 'ok' && work.get(event.callId) === 'planning') work.delete(event.callId);
      if (event.kind !== 'message' || event.message.role !== 'tool' || event.message.name !== AI_PROPOSAL_REGISTRY.tools.work) return;
      const { toolCallId, content } = event.message;
      const code = /^\[deckent\] propose_work: error=([A-Z_]+)\b/u.exec(content)?.[1];
      if (code && unconfirmed(code)) work.set(toolCallId, 'unknown');
      else if (code && work.get(toolCallId) === 'approved') work.delete(toolCallId);
    },
    get possible() { return [...work.values()].some(state => state !== 'planning'); },
    get calls() { return [...work].filter(([, state]) => state !== 'planning').map(([call]) => call); },
    get uncertain() { return [...work.values()].some(state => state === 'unknown' || state === 'approved'); },
  };
}
