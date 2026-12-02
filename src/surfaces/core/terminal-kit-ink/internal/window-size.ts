import { useEffect, useState } from 'react';

export type TerminalSize = Readonly<{ columns: number; rows: number }>;
type Hub = Readonly<{ followers: Set<() => void>; resize: () => void }>;

const hubs = new WeakMap<NodeJS.WriteStream, Hub>();
const sizeOf = (stdout: NodeJS.WriteStream): TerminalSize => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 });

/** One `resize` listener per stream, attached by the first follower and removed with the last, however many views follow the size. */
function follow(stdout: NodeJS.WriteStream, follower: () => void): () => void {
  let hub = hubs.get(stdout);
  if (!hub) {
    const followers = new Set<() => void>();
    hub = { followers, resize: () => { for (const each of [...followers]) each(); } };
    hubs.set(stdout, hub);
    stdout.on('resize', hub.resize);
  }
  const joined = hub;
  joined.followers.add(follower);
  return () => {
    joined.followers.delete(follower);
    if (joined.followers.size > 0 || hubs.get(stdout) !== joined) return;
    stdout.off('resize', joined.resize); hubs.delete(stdout);
  };
}

/** Ink's `useWindowSize` adds a stream listener per mounted view; this one shares a single listener, so open windows never near the stream's limit. */
export function useStreamSize(stdout: NodeJS.WriteStream): TerminalSize {
  const [size, setSize] = useState(() => sizeOf(stdout));
  useEffect(() => follow(stdout, () => { setSize(sizeOf(stdout)); }), [stdout]);
  return size;
}
