import { useSyncExternalStore } from 'react';
import type { ObservedRun } from '#surfaces/core/recovery-text/index.js';
import { readRunViewParts, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import type { LocalExecution, WorklinePanel } from './workline-panel.js';

/** Rows of an open window that fill in while the Runs are read; their number and order never change, so an index keeps its Run. */
export type RowFeed<T> = Readonly<{ subscribe: (listener: () => void) => () => void; read: () => readonly T[] }>;
const none = () => () => undefined;
/** The rows as read so far, or `null` for a window without a feed. */
export const useRowFeed = <T>(feed: RowFeed<T> | undefined): readonly T[] | null => useSyncExternalStore<readonly T[] | null>(feed?.subscribe ?? none, feed ? feed.read : () => null);

/**
 * A list of Runs whose window opens as soon as the ids are known: each row says its Run is being read until it is. Leaving the window (or cancelling the
 * command) ends the reads; a failed read ends the command with its error, as a read before the window does.
 */
export async function pickRunRow<T>(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, ids: readonly string[], rows: Readonly<{
  pending: (runId: string) => T; row: (runId: string, run: ObservedRun | null) => T | Promise<T>;
  /** The Runs to read, in this order; default every listed one. */ order?: readonly string[] }>, window: (feed: RowFeed<T>) => Parameters<WorklinePanel['pick']>[1], choices: readonly string[]): Promise<string | null> {
  const listeners = new Set<() => void>(), index = new Map(ids.map((id, at) => [id, at]));
  let shown: readonly T[] = ids.map(rows.pending), active = true;
  const opened = window({ subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, read: () => shown }), picked = panel.pick(execution, opened, choices);
  const reads = readRunViewParts(ledger, rows.order ?? ids, () => active && !execution.signal.aborted, async part => {
    const next = [...shown];
    for (const [runId, run] of part) next[index.get(runId)!] = await rows.row(runId, run);
    if (active) { shown = next; for (const listener of [...listeners]) listener(); }
  });
  try { return await Promise.race([picked, reads.then(() => picked)]); }
  catch (error) { // this window gives way to the one that names the error
    const now = panel.controller.snapshot(); if (panel.presentation(now) === opened) panel.choose(now.picker?.pickerHandle, null);
    throw error;
  } finally { active = false; reads.catch(() => undefined); }
}

/** Opens `window` at once and gives what `read` answers, closing it; `null`: the person left before the answer, which is then dropped. */
export async function readBehind<T>(panel: WorklinePanel, execution: LocalExecution, window: Parameters<WorklinePanel['pick']>[1], read: Promise<T>): Promise<Readonly<{ value: T }> | null> {
  const picked = panel.pick(execution, window, ['close']);
  read.catch(() => undefined);
  try { return await Promise.race([read.then(value => ({ value })), picked.then(() => null)]); }
  finally { const now = panel.controller.snapshot(); if (panel.presentation(now) === window) panel.choose(now.picker?.pickerHandle, null); }
}
