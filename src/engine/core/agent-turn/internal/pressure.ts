import { LOCALES, t, type Locale, type Params } from '#platform/index.js';
import type { AgentTurnAdmission } from './admission.js';
import type { AgentTurnMessage } from '#domain/index.js';
import { AGENT_COMPACTION_HIGH_WATER, lastUserMessage, planAgentCompaction } from './compaction.js';

export type AgentContextFailure = 'AGENT_CONTEXT_CARRY_TOO_LARGE' | 'AGENT_CONTEXT_REQUEST_TOO_LARGE' | 'AGENT_CONTEXT_WINDOW_EXCEEDED' | 'RUNTIME_CHAT_EVENT_TOO_LARGE';
const spendNotes = {
  PROVIDER_SPEND_EXHAUSTED: (locale: Locale) => t('error.PROVIDER_SPEND_EXHAUSTED', {}, locale),
  PROVIDER_SPEND_FROZEN: (locale: Locale) => t('error.PROVIDER_SPEND_FROZEN', {}, locale),
  PROVIDER_SPEND_UNAVAILABLE: (locale: Locale) => t('error.PROVIDER_SPEND_UNAVAILABLE', {}, locale),
  PROVIDER_SPEND_INVALID: (locale: Locale) => t('error.PROVIDER_SPEND_INVALID', {}, locale),
  PROVIDER_SPEND_CONFLICT: (locale: Locale) => t('error.PROVIDER_SPEND_CONFLICT', {}, locale),
  PROVIDER_SPEND_TARIFF_UNVERIFIED: (locale: Locale) => t('error.PROVIDER_SPEND_TARIFF_UNVERIFIED', {}, locale),
  PROVIDER_SPEND_BUDGET_ABSENT: (locale: Locale) => t('agent.spend.budgetAbsent', {}, locale),
  PROVIDER_SPEND_BUDGET_EXISTS: (locale: Locale) => t('error.PROVIDER_SPEND_BUDGET_EXISTS', {}, locale),
  PROVIDER_SPEND_RESULT_LIMIT: (locale: Locale) => t('error.PROVIDER_SPEND_RESULT_LIMIT', {}, locale),
} as const;
export function agentSpendFailureNote(code: string, language: Locale = LOCALES[0]): string | null {
  const note = Object.hasOwn(spendNotes, code) ? spendNotes[code as keyof typeof spendNotes] : null;
  return note ? `[deckent] ${code}: ${note(language)}` : null;
}

/** Existing done.note carrier: a stable code and catalog text, with no change to the wire or stored result shape. */
export function agentContextFailureNote(code: AgentContextFailure, language: Locale = LOCALES[0], params: Params = {}): string {
  const text = code === 'RUNTIME_CHAT_EVENT_TOO_LARGE' ? t('error.RUNTIME_CHAT_EVENT_TOO_LARGE', params, language)
    : code === 'AGENT_CONTEXT_CARRY_TOO_LARGE' ? t('agent.context.AGENT_CONTEXT_CARRY_TOO_LARGE', params, language)
    : code === 'AGENT_CONTEXT_REQUEST_TOO_LARGE' ? t('agent.context.AGENT_CONTEXT_REQUEST_TOO_LARGE', params, language)
    : t('agent.context.AGENT_CONTEXT_WINDOW_EXCEEDED', params, language);
  return `[deckent] ${code}: ${text}`;
}

/** Exact serialized history size; neither UTF-16 length nor a token-to-byte ratio is a capacity proof. */
export const agentHistoryBytes = (messages: readonly AgentTurnMessage[]): number => Buffer.byteLength(JSON.stringify(messages), 'utf8');

type Measurement = { readonly promptTokens: number; readonly windowTokens: number | null };
/** Turn-local identities distinguish person lines from engine notes even when both have the user role. */
export function createAgentCompactionGuard(initial: readonly AgentTurnMessage[] = []) {
  let active = lastUserMessage(initial), summary: AgentTurnMessage | undefined;
  let steers = new Set<AgentTurnMessage>(), stalledTail = new Set<AgentTurnMessage>();
  const split = (messages: readonly AgentTurnMessage[], wide = false) => planAgentCompaction(messages, active, summary, steers, wide);
  return {
    widen(messages: readonly AgentTurnMessage[], replaced: number) {
      const plan = split(messages, true);
      return plan?.older.slice(replaced).some(message => message.role === 'tool') ? plan : null;
    },
    steered(message: AgentTurnMessage) { if (active) steers.add(message); else active = message; },
    plan(messages: readonly AgentTurnMessage[], measured?: Measurement | null, admission?: Partial<AgentTurnAdmission>) {
      const plan = split(messages);
      if (!plan || plan.older.every(message => message === summary)) return null;
      const threshold = admission?.compactionThresholdTokens ?? Infinity;
      const { reserve, pressure: bytePressure, byteOverflow } = agentPressure(messages, null, admission);
      const absolute = measured && measured.promptTokens >= threshold && threshold + reserve <= (measured.windowTokens ?? Infinity) * AGENT_COMPACTION_HIGH_WATER;
      const wide = absolute && plan.tail.some(m => m.role === 'tool') ? split(messages, true) : null;
      const loneGroup = summary && wide?.older.filter(m => m.role === 'assistant' && m.toolCalls.length).length === 1;
      if (plan.tail.some(message => stalledTail.has(message)) || (loneGroup && !bytePressure)) {
        const tokenOverflow = measured?.windowTokens != null && measured.promptTokens + reserve > measured.windowTokens;
        if (!(tokenOverflow || byteOverflow) || !plan.older.some(message => message.role === 'tool')) return null;
      }
      if (!wide || !measured) return plan;
      const released = plan.older.reduce((n, m) => m.role === 'tool' ? n + Buffer.byteLength(m.content) : n, 0);
      return released && measured.promptTokens * (1 - released / agentHistoryBytes(messages)) >= threshold * AGENT_COMPACTION_HIGH_WATER ? wide : plan;
    },
    applied(before: readonly AgentTurnMessage[], after: readonly AgentTurnMessage[]) {
      const rest = after[0]?.role === 'system' ? after.slice(1) : after;
      if (active && !after.includes(active)) {
        // Wire decoding replaces every object. Rebind by retained position, never by matching user text.
        const normal = split(before);
        const plan = normal && normal.request.length + normal.tail.length + 1 === rest.length ? normal : split(before, true);
        if (plan) {
          const kept = [...plan.request, ...plan.tail];
          active = rest[1 + kept.indexOf(active)];
          steers = new Set(kept.flatMap((message, i) => steers.has(message) ? [rest[i + 1]!] : []));
        }
      }
      summary = rest[0];
      stalledTail = new Set(agentHistoryBytes(after) >= agentHistoryBytes(before) ? rest.slice(1) : []);
    },
  };
}

/** One pressure rule for the service and the terminal's phase projection. */
export function agentPressure(messages: readonly AgentTurnMessage[], measured: Measurement | null, admission: Partial<AgentTurnAdmission> = {}) {
  const reserve = (admission.outputReserveTokens ?? 0) + (admission.safetyReserveTokens ?? 0);
  const tokenPressure = measured !== null && ((measured.windowTokens !== null && measured.promptTokens + reserve > measured.windowTokens * AGENT_COMPACTION_HIGH_WATER)
    || (admission.compactionThresholdTokens !== undefined && measured.promptTokens >= admission.compactionThresholdTokens));
  const bound = admission.requestMaxBytes, bytes = bound === undefined ? 0 : agentHistoryBytes(messages);
  const bytePressure = bound !== undefined && (bytes > bound * AGENT_COMPACTION_HIGH_WATER || bytes + (admission.requestReserveBytes ?? 0) > bound);
  return { reserve, tokenPressure, pressure: tokenPressure || bytePressure, byteOverflow: bound !== undefined && bytes > bound };
}
export function agentCompactionExpected(messages: readonly AgentTurnMessage[], measured: Measurement,
  admission: AgentTurnAdmission, guard = createAgentCompactionGuard(messages)): boolean {
  return agentPressure(messages, measured, admission).pressure && guard.plan(messages, measured, admission) !== null;
}
