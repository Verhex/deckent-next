import format from './delivery-format.json' with { type: 'json' };
/** When a card's Git reads that began at `since` must be done. */
export const cardReadDeadline = (since: number, timeoutMs: number) => since + Math.min(timeoutMs, format.cardReadMs);
/** Git options for a card: each command gets only what is left of the card's one time bound. */
export function cardReadGit<T extends { readonly timeoutMs: number }>(git: T, since: number): T {
  const deadline = cardReadDeadline(since, git.timeoutMs);
  return Object.defineProperty({ ...git }, 'timeoutMs', { enumerable: true, get: () => Math.max(1, deadline - Date.now()) });
}
