// A durable running row alone is not evidence of liveness. Only the loop holding
// the claim in this process can vouch for it, and only in the same ledger.
const loops = new Set<string>();
const key = (path: string, scope: string, turn: string) => JSON.stringify([path, scope, turn]);
export function trackTurn(path: string, scope: string, turn: string) {
  const id = key(path, scope, turn);
  loops.add(id);
  return () => { loops.delete(id); };
}
export const isTurnLive = (path: string, scope: string, turn: string) => !!path && loops.has(key(path, scope, turn));
