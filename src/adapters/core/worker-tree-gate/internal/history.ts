import GATE from './gate.json' with { type: 'json' };
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { GIT_LOCAL_ENV, localGitArgs } from '#engine/index.js';
import type { KnownSecretSnapshot } from '#platform/index.js';

const HEADER = /^([0-9a-f]{40,64}) [a-z]+ ([0-9]+)$/u, EMPTY = Buffer.alloc(0);
/** The bytes as UTF-8 and, when they hold NUL, without it (ASCII inside UTF-16/32). Built-ins only: this reads the whole history. */
const readings = (bytes: Buffer): readonly string[] => bytes.includes(0)
  ? [bytes.toString('utf8'), Buffer.from(bytes.toString('latin1').replaceAll('\0', ''), 'latin1').toString('utf8')] : [bytes.toString('utf8')];

/**
 * S6: the ids of the objects in the checkout's own store (`.git/objects`: every commit, tree, tag and blob the worker can read with Git, reachable or
 * not) that hold a configured secret value. Nothing is read when no value is configured. `tick` enforces the scan's time bound and `signal` ends Git at
 * it; a Git failure or an unreadable stream rejects, never a partial answer.
 */
export async function historyKnownSecrets(gitExecutable: string, checkout: string, known: KnownSecretSnapshot, tick: () => void, signal: AbortSignal): Promise<readonly string[]> {
  if (known.remaining?.('') === 0) return []; // no configured value
  const child = spawn(gitExecutable, localGitArgs(checkout, [`--git-dir=${join(checkout, '.git')}`, 'cat-file', '--batch-all-objects', '--batch', '--unordered', '--buffer']),
    { env: GIT_LOCAL_ENV, stdio: ['ignore', 'pipe', 'ignore'], signal });
  const closed = once(child, 'close'); closed.catch(() => undefined);
  const hits = new Set<string>();
  let header: Buffer = EMPTY, carry: Buffer = EMPTY, id = '', left = 0;
  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      tick();
      for (let at = 0; at < chunk.length;) {
        if (left === 0) {
          const end = chunk.indexOf(10, at), line = Buffer.concat([header, chunk.subarray(at, end < 0 ? chunk.length : end)]);
          if (end < 0) { header = line; break; }
          const parsed = HEADER.exec(line.toString('latin1'));
          if (!parsed) throw new Error('WORKER_TREE_HISTORY_UNREADABLE');
          id = parsed[1]!; left = Number(parsed[2]) + 1; // the object and the newline after it
          header = EMPTY; carry = EMPTY; at = end + 1; continue;
        }
        const part = chunk.subarray(at, at + left); at += part.length; left -= part.length;
        if (hits.has(id)) continue;
        const window = carry.length ? Buffer.concat([carry, part]) : part, texts = readings(window);
        if (texts.some(text => known.spans(text).length > 0)) { hits.add(id); continue; }
        // One character more: the one cut at the end of this read.
        const pending = left === 0 ? 0 : Math.max(...texts.map(text => { const tail = text.slice(-GATE.historyCarry.characters).replace(/\uFFFD+$/u, ''); return tail.length - known.pendingStart(tail); }));
        carry = left === 0 ? EMPTY : window.subarray(Math.max(0, window.length - GATE.historyCarry.bytesPerCharacter * (pending + 1)));
      }
    }
    const [code] = await closed as [number | null];
    if (code !== 0 || left !== 0 || header.length) throw new Error('WORKER_TREE_HISTORY_UNREADABLE');
    return [...hits].sort();
  } finally { child.kill('SIGKILL'); }
}
