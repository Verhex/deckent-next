import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { type ToolErrorClass } from '#capabilities/core/agent-tool-result/index.js';
import { agentToolSpecSchema, agentToolOutcomeSchema, identitySchema, persistedString, type AgentToolCall } from '#domain/index.js';

import { positive } from './schema-parts.js';
const callId = persistedString(z.string().min(1).max(256)).refine(value => !value.includes('\0'));
/** One turn generation; no credentials. The approval TTL is supplied by effective policy, never a CLI default. */
export const toolSessionSchema = z.strictObject({ schemaVersion: z.literal(1), turnId: identitySchema, generation: positive,
  tools: z.array(agentToolSpecSchema).readonly().refine(tools => new Set(tools.map(tool => tool.name)).size === tools.length
    && !tools.some(tool => tool.name === 'decide_approval')),
  approvalTtlMs: positive,
  readToolTimeoutMs: positive.optional(),
}).readonly();
export type ToolSession = z.infer<typeof toolSessionSchema>;
export const nativeReadTimeoutMs = (session: ToolSession, name: string) =>
  session.tools.some(tool => tool.name === name && tool.toolClass === 'read') ? session.readToolTimeoutMs : undefined;
// The Codex stream and MCP transport have distinct IDs. Only a unique, exact match may reserve a stream item.
export function reserveCodexItem(active: ReadonlyMap<string, Record<string, unknown>>, reserved: WeakMap<object, string>,
  call: AgentToolCall, conflict: () => void): boolean | null {
  let args: unknown;
  try { args = JSON.parse(call.argumentsJson); } catch { return false; }
  const [item, ...others] = [...active.values()].filter(item => item['tool'] === call.name && isDeepStrictEqual(item['arguments'], args));
  if (!item) return null;
  const previous = reserved.get(item);
  if (others.length || previous !== undefined && previous !== call.id) { conflict(); return false; }
  reserved.set(item, call.id);
  return true;
}
/** Claude _meta["claudecode/toolUseId"] matches tool_use.id. Codex _meta ids do NOT match JSONL item.id (A0-4). */
export const nativeAgentCorrelationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('claude-tool-use'), toolUseId: callId, deckentCallId: callId }).readonly(),
  z.strictObject({ kind: z.literal('codex-mcp'), callId, itemId: callId, deckentCallId: callId }).readonly(),
]);
export type NativeAgentCorrelation = z.infer<typeof nativeAgentCorrelationSchema>;
/** One tool call's correlation as its kind's CLI sends it in the MCP request `_meta` (unvalidated: the bridge parses it with the schema). */
export const nativeAgentCorrelationMeta = (kind: NativeAgentCorrelation['kind'], meta: Readonly<Record<string, unknown>>, deckentCallId: string) => kind === 'claude-tool-use'
  ? { kind, toolUseId: meta['claudecode/toolUseId'], deckentCallId } : { kind, callId: meta['callId'], itemId: meta['itemId'], deckentCallId };
/** The facade stamps this envelope into EVERY tool result, including errors; Codex correlates by this id, never arrival order. */
export const nativeAgentToolResultSchema = z.strictObject({ schemaVersion: z.literal(1), turnId: identitySchema, generation: positive,
  deckentCallId: callId, outcome: agentToolOutcomeSchema,
}).readonly();
export type NativeAgentToolResult = z.infer<typeof nativeAgentToolResultSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Session closure fences new calls. Process termination and external effect settlement are separate facts. */
export type ToolSessionClosure = Readonly<{ turnId: string; generation: number; pendingCallIds: readonly string[];
  termination: 'confirmed' | 'unverified'; effects: 'settled' | 'unknown' }>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ToolSessionCancellation = ToolSessionClosure & Readonly<{ kind: 'cancelled' }>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ToolSessionRevocation = ToolSessionClosure & Readonly<{ kind: 'revoked' }>;
/** K1 owns call authorization/execution/settlement. K2/K3 and K4 only transport proposals and these results. */
export interface ToolSessionPort {
  readonly session: ToolSession;
  /** Local only. A queued read has no short deadline until the coordinator has decided after preparation. */
  observeReadDecision?(callId: string, notify: (decision: 'allow' | 'require-approval') => void): () => void;
  /** Consult the session's current planning fence immediately before releasing a tool result. */
  checkResultDelivery?(call: AgentToolCall): boolean;
  /** Producer-owned terminal cause, independent of the model's final answer. Not accepted from wire input. */
  workerApprovalExpiry?(): import('#domain/index.js').WorkerApprovalExpiry | undefined;
  terminalFailure?(): 'approval-expired' | null;
  /** Generation-local proof from the call recorder. Never inferred from a returned envelope. */
  recordedError?(call: AgentToolCall, result: NativeAgentToolResult): ToolErrorClass | undefined;
  /** The bridge selected this host result after the final response-size and abort checks. */
  selectedReadTimeout?(call: AgentToolCall, host: NativeAgentToolResult, text: string, live: () => boolean): void;
  selected?(host: NativeAgentToolResult, text: string, live: () => boolean): void;
  propose(call: AgentToolCall, correlation: NativeAgentCorrelation, signal: AbortSignal): Promise<NativeAgentToolResult>;
  cancel(): Promise<ToolSessionCancellation>;
  revoke(): Promise<ToolSessionRevocation>;
}
