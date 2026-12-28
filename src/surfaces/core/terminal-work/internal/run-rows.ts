import { useSyncExternalStore } from 'react';
import type { ObservedRun } from '#surfaces/core/recovery-text/index.js';
import { readRunViewParts, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import type { LocalExecution, WorklinePanel } from './workline-panel.js';

/** Rows of an open window that fill in while the Runs are read; their number and order never change, so an index keeps its Run. */
export type RowFeed<T> = Readonly<{ subscribe: (listener: () => void) => () => void; read: () => readonly T[];
  /** Something was read (or nothing has to be): the window takes the keyboard from now on; before, the composer keeps it. */ ready: () => boolean;
  /** The Runs changed: the window answers `refresh`, never in the middle of its reads and not before its rows stood as long as reading them took, so
   * changes that come faster than the reads do not keep the rows (and their keys) away. */ renew: () => void }>;
const none = () => () => undefined;
/** The rows as read so far, or `null` for a window without a feed. */
export const useRowFeed = <T>(feed: RowFeed<T> | undefined): readonly T[] | null => useSyncExternalStore<readonly T[] | null>(feed?.subscribe ?? none, feed ? feed.read : () => null);
export const useFeedReady = <T>(feed: RowFeed<T> | undefined): boolean => useSyncExternalStore(feed?.subscribe ?? none, feed ? feed.ready : () => true);

/**
 * A list of Runs whose window opens as soon as the ids are known: each row says its Run is being read until it is. Leaving the window (or cancelling the
 * command) ends the reads; a failed read ends the command with its error, as a read before the window does.
 */
export async function pickRunRow<T>(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, ids: readonly string[], rows: Readonly<{
  pending: (runId: string) => T; row: (runId: string, run: ObservedRun | null) => T | Promise<T>;
  /** A row this window read while it was still the open one; a row that was still being made when the window left is dropped. */
  read?: (runId: string, run: ObservedRun | null, row: T) => void;
  /** The Runs to read, in this order; default every listed one. */ order?: readonly string[];
  /** The window redraws rows the person already had, so it keeps the keyboard. */ again?: boolean }>, window: (feed: RowFeed<T>) => Parameters<WorklinePanel['pick']>[1], choices: readonly string[]): Promise<string | null> {
  const listeners = new Set<() => void>(), index = new Map(ids.map((id, at) => [id, at]));
  let shown: readonly T[] = ids.map(rows.pending), active = true, ready = rows.again === true || (rows.order ?? ids).length === 0;
  const started = performance.now(); let doneAt = 0, wanted = false, timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => { const now = panel.controller.snapshot(); if (active && panel.presentation(now) === opened) panel.choose(now.picker?.pickerHandle, 'refresh'); };
  const plan = () => { if (wanted && doneAt && active) timer ??= setTimeout(refresh, Math.max(0, 2 * doneAt - started - performance.now())); };
  const opened: Parameters<WorklinePanel['pick']>[1] = window({ subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, read: () => shown, ready: () => ready, renew: () => { wanted = true; plan(); } }), picked = panel.pick(execution, opened, choices);
  const reads = readRunViewParts(ledger, rows.order ?? ids, () => active && !execution.signal.aborted, async part => {
    const next = [...shown], read: (() => void)[] = [];
    for (const [runId, run] of part) {
      const row = await rows.row(runId, run);
      if (!active) return;
      read.push(() => rows.read?.(runId, run, row)); next[index.get(runId)!] = row;
    }
    for (const keep of read) keep();
    shown = next; ready = true; for (const listener of [...listeners]) listener();
  }).then(() => { doneAt = performance.now(); plan(); });
  try { return await Promise.race([picked, reads.then(() => picked)]); }
  catch (error) { // this window gives way to the one that names the error
    const now = panel.controller.snapshot(); if (panel.presentation(now) === opened) panel.choose(now.picker?.pickerHandle, null);
    throw error;
  } finally { active = false; clearTimeout(timer); reads.catch(() => undefined); }
}

/** Opens `window` (a loading one: the composer keeps the keyboard) at once and gives what `read` answers, closing it; `null`: the person ended the command
 * before the answer, which is then dropped. */
export async function readBehind<T>(panel: WorklinePanel, execution: LocalExecution, window: Parameters<WorklinePanel['pick']>[1], read: Promise<T>): Promise<Readonly<{ value: T }> | null> {
  const picked = panel.pick(execution, window, ['close']);
  read.catch(() => undefined);
  try { return await Promise.race([read.then(value => ({ value })), picked.then(() => null)]); }
  finally { const now = panel.controller.snapshot(); if (panel.presentation(now) === window) panel.choose(now.picker?.pickerHandle, null); }
}
