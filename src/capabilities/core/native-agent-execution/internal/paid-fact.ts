import type { ClaudeRateLimit } from './quota-rule.js';

/** A Claude stream line's session: a non-empty string id, null when it names none, false when the field is malformed (never a call's session). */
export function paidLineSession(data: unknown): string | null | false {
  const id = data && typeof data === 'object' ? (data as Record<string, unknown>)['session_id'] : undefined;
  return id === undefined ? null : typeof id === 'string' && id ? id : false;
}
// Paid lines seen before init and kept for attribution: the first per named session and the first naming none, at most this many.
const EARLY_PAID_LINES = 4;
/**
 * One call's stored paid fact (plan usage): its first paid line that names no session or the session its first accepted init named; a line before
 * that init waits for it. A refused or repeated init accepts nothing, and a line naming another session or a malformed id never counts.
 */
export function paidFactAttribution() {
  const early: { limit: ClaudeRateLimit; session: string | null }[] = [];
  let session: string | null | undefined, first: ClaudeRateLimit | null = null;
  return Object.freeze({
    accepted(init: unknown) {
      if (session !== undefined) return;
      session = paidLineSession(init) || null; first = early.find(fact => fact.session === null || fact.session === session)?.limit ?? null;
    },
    paid(limit: ClaudeRateLimit, line: unknown, initSeen: boolean) {
      const named = paidLineSession(line);
      if (named === false) return;
      if (session === undefined) { if (!initSeen && early.length < EARLY_PAID_LINES && !early.some(fact => fact.session === named)) early.push({ limit, session: named }); }
      else if (named === null || named === session) first ??= limit;
    },
    fact: () => first,
  });
}
