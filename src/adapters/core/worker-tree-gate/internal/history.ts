import GATE from './gate.json' with { type: 'json' };
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { GIT_LOCAL_ENV, localGitArgs } from '#engine/index.js';
import type { KnownSecretSnapshot } from '#platform/index.js';

const HEADER = /^([0-9a-f]{40,64}) [a-z]+ ([0-9]+)$/u, EMPTY = Buffer.alloc(0);
/** The bytes as UTF-8 and, for an object that has shown a NUL (`wide`, the tree scan's own sign of UTF-16/32 or binary), without NUL (ASCII inside
 * UTF-16/32) and as UTF-16 in both alignments and byte orders. Built-ins only: this reads the whole history. The copies are aligned and even-length
 * on purpose (NODE24-CRASH, see content.ts). */
function* readings(bytes: Buffer, wide: boolean): Generator<string> {
  yield bytes.toString('utf8');
  if (!wide) return;
  yield Buffer.from(bytes.toString('latin1').replaceAll('\0', ''), 'latin1').toString('utf8');
  for (const start of [0, 1]) {
    const units = Buffer.from(bytes.subarray(start, bytes.length - ((bytes.length - start) % 2)));
    yield units.toString('utf16le');
    yield units.swap16().toString('utf16le');
  }
}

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
  let header: Buffer = EMPTY, carry: Buffer = EMPTY, id = '', left = 0, wide = false;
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
          header = EMPTY; carry = EMPTY; wide = false; at = end + 1; continue;
        }
        const part = chunk.subarray(at, at + left); at += part.length; left -= part.length;
        if (hits.has(id)) continue;
        wide ||= part.includes(0);
        const window = carry.length ? Buffer.concat([carry, part]) : part, texts = [...readings(window, wide)];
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
