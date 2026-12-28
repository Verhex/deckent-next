import { useSyncExternalStore } from 'react';
import type { ObservedRun } from '#surfaces/core/recovery-text/index.js';
import { readRunViewParts, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import type { LocalExecution, WorklinePanel } from './workline-panel.js';

/** Rows of an open window that fill in while the Runs are read; their number and order never change, so an index keeps its Run. */
export type RowFeed<T> = Readonly<{ subscribe: (listener: () => void) => () => void; read: () => readonly T[];
  /** Something was read (or nothing has to be): the window takes the keyboard from now on; before, the composer keeps it. */ ready: () => boolean;
  /** This Run changed: its row says so at once and offers nothing until it is read again, alone. Unnamed: any may have, so every row that can still
   * change does, and the window answers `refresh` once its reads end. A Run the list does not hold leaves the rows as they are. */ renew: (runId?: string) => void;
  /** Renews the Runs a view just read would draw another row for than the one shown. */ compare: (runs: readonly ObservedRun[]) => void }>;
const none = () => () => undefined;
/** The rows as read so far, or `null` for a window without a feed. */
export const useRowFeed = <T>(feed: RowFeed<T> | undefined): readonly T[] | null => useSyncExternalStore<readonly T[] | null>(feed?.subscribe ?? none, feed ? feed.read : () => null);
export const useFeedReady = <T>(feed: RowFeed<T> | undefined): boolean => useSyncExternalStore(feed?.subscribe ?? none, feed ? feed.ready : () => true);

/**
 * A list of Runs whose window opens as soon as the ids are known: each row says its Run is being read until it is. Leaving the window (or cancelling the
 * command) ends the reads; a failed read ends the command with its error, as a read before the window does.
 */
export async function pickRunRow<T>(panel: WorklinePanel, execution: LocalExecution, ledger: WorklineLedgerPorts, ids: readonly string[], rows: Readonly<{
  pending: (runId: string) => T; row: (runId: string, run: ObservedRun | null, damaged: boolean) => T | Promise<T>;
  /** A row this window read while it was still the open one; a row that was still being made when the window left is dropped. */
  read?: (runId: string, run: ObservedRun | null, row: T) => void;
  /** The row while its Run is known to have changed and is not read again yet. */ stale?: (row: T) => T;
  /** Whether this view draws another row than the one shown. */ differs?: (run: ObservedRun, row: T) => boolean;
  /** The Runs to read, in this order; default every listed one. */ order?: readonly string[];
  /** The window redraws rows the person already had, so it keeps the keyboard. */ again?: boolean }>, window: (feed: RowFeed<T>) => Parameters<WorklinePanel['pick']>[1], choices: readonly string[]): Promise<string | null> {
  const listeners = new Set<() => void>(), index = new Map(ids.map((id, at) => [id, at]));
  let shown: readonly T[] = ids.map(rows.pending), active = true, ready = rows.again === true || (rows.order ?? ids).length === 0;
  const order = rows.order ?? ids, unread = new Set(order), stale = new Set<string>(), alone = new Set<string>(), seen = new Map<string, ObservedRun | null>(),
    told = new Map<string, ObservedRun>(); // views that arrived while their row was being read
  let fail!: (error: unknown) => void; const failed = new Promise<never>((_, reject) => { fail = reject; }); failed.catch(() => undefined);
  const draw = (made: ReadonlyMap<string, T>) => { shown = shown.map((row, at) => made.get(ids[at]!) ?? row); for (const listener of [...listeners]) listener(); };
  // A list that lacks a new Run is read again after its reads, once its rows stood as long as those took: Runs that keep coming do not keep the rows away.
  const started = performance.now(); let doneAt = 0, wanted: 'now' | 'later' | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => { const now = panel.controller.snapshot(); if (active && panel.presentation(now) === opened) panel.choose(now.picker?.pickerHandle, 'refresh'); };
  const plan = (when = wanted) => {
    wanted = when === 'now' ? when : wanted ?? when;
    if (!wanted || !doneAt || !active) return;
    clearTimeout(timer); timer = setTimeout(refresh, wanted === 'now' ? 0 : Math.max(0, 2 * doneAt - started - performance.now()));
  };
  const mark = (changed: readonly string[]) => { const known = changed.filter(id => !unread.has(id) && !stale.has(id)); for (const id of changed) stale.add(id);
    draw(new Map(known.map(id => [id, rows.stale?.(shown[index.get(id)!]!) ?? shown[index.get(id)!]!]))); };
  // The revision only keeps an older view from counting: much that a row shows (its pool's hold, the service's diagnosis) changes without it.
  const behind = (runId: string, row: T, view: ObservedRun | undefined) => view !== undefined && view.revision >= (seen.get(runId)?.revision ?? 0) && rows.differs?.(view, row) === true;
  /** Keeps a row just read; it stays marked when a change, or a view that differs from it, came while it was read. */
  const keep = (runId: string, run: ObservedRun | null, row: T): T => {
    rows.read?.(runId, run, row); seen.set(runId, run); unread.delete(runId);
    if (behind(runId, row, told.get(runId))) stale.add(runId);
    told.delete(runId);
    return stale.has(runId) ? rows.stale?.(row) ?? row : row;
  };
  let reading = false, current: string | null = null;
  const readStale = async () => {
    if (reading) return;
    reading = true;
    try {
      for (const runId of stale) { // A Run that changed again while it was read is at the end once more, still marked.
        if (!active) return;
        stale.delete(runId); told.delete(runId); alone.add(runId);
        current = runId; await readRunViewParts(ledger, [runId], () => active && !execution.signal.aborted, async (part, damaged) => {
          const run = part.get(runId) ?? null, row = await rows.row(runId, run, damaged.has(runId));
          if (!active) return;
          const kept = keep(runId, run, row); ready = true; draw(new Map([[runId, kept]])); current = null;
        }, undefined, new Set([runId]));
      }
    } finally { reading = false; }
  };
  const renew = (runId?: string) => {
    if (!active) return;
    if (runId === undefined) { mark(order); plan('now'); return; }
    if (!index.has(runId)) { plan('later'); return; }
    mark([runId]); readStale().catch(fail);
  };
  const compare = (runs: readonly ObservedRun[]) => {
    const now = new Map(runs.map(run => [run.runId, run]));
    for (const run of runs) {
      const { runId } = run, at = index.get(runId);
      if (at === undefined) { if (run.state.kind !== 'terminal') renew(runId); }
      else if (unread.has(runId) || current === runId) told.set(runId, run);
      else if (seen.has(runId) && !stale.has(runId) && behind(runId, shown[at]!, run)) renew(runId);
    }
    for (const [runId, run] of [...seen]) if (run && run.state.kind !== 'terminal' && !now.has(runId)) renew(runId);
  };
  const opened: Parameters<WorklinePanel['pick']>[1] = window({ subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, read: () => shown, ready: () => ready, renew, compare }), picked = panel.pick(execution, opened, choices);
  const reads = readRunViewParts(ledger, order, () => active && !execution.signal.aborted, async (part, damaged) => {
    const made = new Map<string, T>(), done: (() => void)[] = [];
    for (const [runId, run] of part) {
      const row = await rows.row(runId, run, damaged.has(runId));
      if (!active) return;
      done.push(() => { if (alone.has(runId)) return; // its own later read is the one to show
        made.set(runId, keep(runId, run, row)); });
    }
    for (const one of done) one();
    ready = true; draw(made); if (stale.size) readStale().catch(fail);
  }).then(() => { doneAt = performance.now(); plan(); });
  try { return await Promise.race([picked, failed, reads.then(() => picked)]); }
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
