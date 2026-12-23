import { AI_PROPOSAL_REGISTRY } from '#domain/core/agent-tool/index.js';
import type { AgentTurnStreamEvent } from './contract.js';

/** The work event carries the call id, not the proposal command. Use the same input on both sides. */
export const proposalCommandSeed = (scope: string, turn: string, call: string) => `propose-work:1\0${scope}\0${turn}\0${call}`;
export const proposalCommandId = (digest: string) => `propose-work-${digest.slice(0, 40)}`;

/** If transport fails before the service sends its note, keep the identities the service already announced. */
export function turnWorkEvidence() {
  const planning = new Set<string>(), possible = new Set<string>();
  return {
    observe(event: AgentTurnStreamEvent) {
      if (event.kind === 'work') {
        if (event.phase === 'admitted') possible.add(event.callId);
        else planning.add(event.callId);
      }
      if (event.kind === 'approval.settled' && planning.delete(event.callId) && event.outcome === 'allow') possible.add(event.callId);
      if (event.kind === 'tool.finished' && event.name === AI_PROPOSAL_REGISTRY.tools.work) {
        if (event.status === 'denied' || event.status === 'approval-expired') possible.delete(event.callId);
        planning.delete(event.callId);
      }
    },
    get possible() { return possible.size > 0; },
    get calls() { return [...possible]; },
  };
}
