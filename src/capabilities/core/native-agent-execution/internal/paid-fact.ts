import type { ClaudeRateLimit } from './quota-rule.js';

/** A Claude stream line's session: a non-empty string id, null when it names none, false when the field is malformed (never a call's session). */
export function paidLineSession(data: unknown): string | null | false {
  const id = data && typeof data === 'object' ? (data as Record<string, unknown>)['session_id'] : undefined;
  return id === undefined ? null : typeof id === 'string' && id ? id : false;
}
// Named sessions whose first paid line before init is kept for attribution; the first line naming no session has its own slot.
const EARLY_PAID_LINES = 4;
type Early = { readonly limit: ClaudeRateLimit; readonly at: number };
/**
 * One call's stored paid fact (plan usage): its first paid line that names no session or the session its first accepted init named; a line before
 * that init waits for it. A refused or repeated init accepts nothing, and a line naming another session or a malformed id never counts. When more
 * named sessions waited than are kept and the accepted one is not among them, its first line is unknown: the stored fact is then the earlier line
 * naming no session, or none (never a later line).
 */
export function paidFactAttribution() {
  const named = new Map<string, Early>();
  let none: Early | null = null, overflowAt: number | null = null, seen = 0, session: string | null | undefined, first: ClaudeRateLimit | null = null, closed = false;
  return Object.freeze({
    accepted(init: unknown) {
      if (session !== undefined) return;
      session = paidLineSession(init) || null;
      const own = session === null ? undefined : named.get(session), unknown = session !== null && !own && overflowAt !== null;
      const earliest = [none, own].filter((fact): fact is Early => !!fact && (!unknown || fact.at < overflowAt!)).sort((a, b) => a.at - b.at)[0];
      first = earliest?.limit ?? null; closed = unknown; // an unknown first own line: no later line may stand in for it
    },
    paid(limit: ClaudeRateLimit, line: unknown, initSeen: boolean) {
      const id = paidLineSession(line), at = seen++;
      if (id === false) return;
      if (session === undefined) {
        if (initSeen) return;
        if (id === null) none ??= { limit, at };
        else if (named.has(id)) return;
        else if (named.size < EARLY_PAID_LINES) named.set(id, { limit, at });
        else overflowAt ??= at;
      } else if (!closed && (id === null || id === session)) first ??= limit;
    },
    fact: () => first,
  });
}
