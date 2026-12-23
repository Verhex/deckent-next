// Only loops in this process can vouch for liveness. Their removal can change
// admission without a ledger write when recording the finish failed.
const groups = new Map<string, { turns: Set<string>; version: object }>();
const key = (path: string, scope: string) => JSON.stringify([path, scope]);
export const liveTurnVersion = (path: string, scope: string) => groups.get(key(path, scope))?.version;
export function trackTurn(path: string, scope: string, turn: string) {
  const id = key(path, scope), group = groups.get(id) ?? { turns: new Set<string>(), version: {} };
  group.turns.add(turn);
  groups.set(id, group);
  return () => {
    group.turns.delete(turn);
    group.version = {};
    if (!group.turns.size) groups.delete(id);
  };
}
export const isTurnLive = (path: string, scope: string, turn: string) => !!path && groups.get(key(path, scope))?.turns.has(turn);
