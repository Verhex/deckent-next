import { storedToolCalls } from './tool-error.js';
import { agentTurnOutcome, agentTurnResultDigest, agentTurnReplayNote, type AgentTurnClaim, type AgentTurnStore } from './store.js';
import { prepareAgentTurn, type AgentTurnInput, type AgentTurnPorts, type AgentTurnResult } from './loop.js';
import { TURN_NOTE_MAX_CHARS } from './metadata.js';
import { headlessReplayNote, workTurnNote, t } from '#platform/index.js';
import { AI_PROPOSAL_REGISTRY, modelTextPrefix, type ChatTurnSteerOutcome } from '#domain/index.js';

// A finished claim never starts a model round. A failed close leaves the turn for startup recovery
// and reports recorded: false without hiding the live answer or the original loop error.
export async function runDurableAgentTurn(input: AgentTurnInput & { readonly claim: AgentTurnClaim; drained?(): Promise<boolean> }, store: AgentTurnStore, ports: AgentTurnPorts):
  Promise<AgentTurnResult & { readonly replayed: boolean; readonly recorded: boolean; readonly steer: ChatTurnSteerOutcome }> {
  const { claim } = input;
  if (input.nativeSession && input.nativeSession.turnId !== claim.turnId) throw new Error('TOOL_SESSION_TURN_CONFLICT');
  // Proposal tools have a read-class preview but can request a write.
  const { work, setting, mcp } = AI_PROPOSAL_REGISTRY.tools;
  const claimed = await store.claim(claim, input.tools.filter(tool => tool.toolClass === 'read' && ![work, setting, mcp].some(name => name === tool.name)));
  if (claimed.status === 'finished') {
    const { answer, finish, rounds, toolCalls, steer = { joined: [], returned: [] } } = claimed.outcome;
    const storedNote = agentTurnReplayNote(claimed.outcome, input.language, claimed.readOnly);
    const display = storedNote && headlessReplayNote(storedNote, input.language);
    const note = display && display.length > TURN_NOTE_MAX_CHARS ? `${modelTextPrefix(display, TURN_NOTE_MAX_CHARS - 1)}…` : display;
    if (answer) input.emit({ kind: 'text', text: answer });
    input.emit({ kind: 'done', finish, note });
    return Object.freeze({ finish, note, rounds, toolCalls, answer, appendedCount: 0,
      appendedDigest: claimed.outcome.appendedDigest, replayed: true, recorded: true, steer });
  }
  // Invalidate concurrent admission checks even if the interrupted loop is still awaiting a receipt.
  const release = input.signal.aborted ? undefined : store.trackLive?.(claim.scopeId, claim.turnId);
  if (release) input.signal.addEventListener('abort', release, { once: true });
  try {
  let result: AgentTurnResult, settlementFailed = false, failure: { error: unknown; reportWork: boolean } | undefined;
  let steer: ChatTurnSteerOutcome | undefined, atMs: number;
  try {
    const close = await prepareAgentTurn(input, { ...ports, settled: async settled => {
      const privateResult = ports.planning?.privateResult(settled.call.id, settled.content);
      if (!privateResult) await ports.settled?.(settled);
      const record = { scopeId: claim.scopeId, turnId: claim.turnId, round: settled.round, index: settled.index, callId: settled.call.id,
        tool: settled.call.name, toolVersion: settled.tool?.version ?? 0, argsDigest: settled.argsDigest, target: settled.target, status: settled.status,
        bytes: Buffer.byteLength(settled.content, 'utf8'), resultDigest: agentTurnResultDigest(settled.content), atMs: ports.now(),
        ...(settled.diagnostic ? { diagnostic: settled.diagnostic } : {}) };
      try { await store.recordToolCall(record); }
      catch (error) { settlementFailed = true; throw error; }
      if (input.nativeSession) storedToolCalls.set(settled, Object.freeze(record));
      if (privateResult) {
        if (!ports.planning?.pin || !input.nativeSession || settled.argsDigest === null || settled.status !== 'ok') throw new Error('TOOL_SETTLEMENT_UNAVAILABLE');
        ports.planning.preparationSettled(ports.planning.pin, { turnId: claim.turnId, generation: input.nativeSession.generation,
          callId: settled.call.id, argsDigest: settled.argsDigest, content: settled.content, bytes: record.bytes, resultDigest: record.resultDigest });
        await ports.settled?.({ ...settled, content: privateResult.publicText });
      }
    } });
    steer = ports.steer?.close();
    const delivered = await input.drained?.().catch(() => false);
    atMs = ports.now();
    result = close(delivered);
  } catch (error) {
    steer ??= ports.steer?.close();
    const work = ports.workCommand?.();
    const note = work ? workTurnNote(settlementFailed ? 'settlement' : 'interrupted', work.commandId, input.language, work.uncertain) : t('agent.turn.outcome.interrupted', {}, input.language);
    result = { finish: 'error', note, rounds: 0, toolCalls: 0, answer: null, appendedCount: 0, appendedDigest: null };
    atMs = ports.now();
    // A generic settlement error would hide the admitted command on the live connection.
    failure = { error, reportWork: !!work && settlementFailed };
  }
  const recorded = await store.finish(claim.scopeId, claim.turnId, agentTurnOutcome({ ...result, ...(steer && { steer }) }), atMs).then(() => true, () => false);
  if (failure) {
    if (!failure.reportWork) throw failure.error;
    input.emit({ kind: 'done', finish: result.finish, note: result.note });
  }
  return Object.freeze({ ...result, replayed: false, recorded, steer: steer ?? { joined: [], returned: [] } });
  } finally {
    if (release && !input.signal.aborted) { input.signal.removeEventListener('abort', release); release(); }
  }
}
