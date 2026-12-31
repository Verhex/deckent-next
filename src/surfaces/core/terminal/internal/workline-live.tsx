import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { systemSummaryEntry, LiveWatchWindow, MonitorWindow, type LiveWindowKind, type MonitorWindowLoader, type MonitorWindowRender, type WatchState,
  type WorkSurfaceLabels, type TaskWindowAction } from '#surfaces/core/terminal-work/index.js';
import { span } from '#surfaces/core/terminal-render/index.js';
import { Window, WindowOpeningContext } from '#surfaces/core/terminal-window/index.js';
import { type WorkLedgerEntry, type WorkLedgerRunEntry, type WorkLedgerWorkerEntry } from '#surfaces/core/terminal-ledger/index.js';

/**
 * The live windows of the workline (T3 L5): `/monitor` and `/tasks`. The `/tasks` window owns the observation
 * it shows (updated in place, no cards in the scrollback) and the watch it started: closing the window stops that watch and leaves one
 * summary line in the scrollback. Only one live window is open at a time; approval windows still stack above it (window stack priority).
 */
export function useLiveWindows({ work, workers, watch, watchRef, setWatch, push, errorText, monitorWindow, positionLabel, status, statusLines, onTaskAction }: {
  readonly work: WorkSurfaceLabels | undefined; readonly workers: readonly WorkLedgerWorkerEntry[]; readonly watch: WatchState;
  readonly watchRef: MutableRefObject<WatchState>; readonly setWatch: (watch: WatchState) => void;
  readonly push: (entries: readonly WorkLedgerEntry[]) => void; readonly errorText: (error: unknown) => string;
  readonly status?: string; readonly statusLines?: readonly string[];
  readonly monitorWindow?: MonitorWindowLoader | undefined; readonly positionLabel: string;
  readonly onTaskAction?: (action: TaskWindowAction) => void;
}) {
  const [{ kind, opening }, setWindow] = useState<{ kind: LiveWindowKind | null; opening: 'foreground' | 'background' }>({ kind: null, opening: 'foreground' });
  const [runs, setRuns] = useState<readonly WorkLedgerRunEntry[]>([]);
  const [monitor, setMonitor] = useState<MonitorWindowRender | null>(null);
  const [monitorRevision, setMonitorRevision] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const latest = useRef(kind); latest.current = kind;
  // The observed runs live only while the run watch does.
  useEffect(() => { if (!watch.runs) setRuns([]); }, [watch.runs]);
  const openMonitor = useCallback(async () => {
    try { const render = await monitorWindow!(); setFailure(null); setMonitor(() => render); setWindow({ kind: 'monitor', opening: 'foreground' }); }
    catch (error) { setFailure(errorText(error)); setWindow({ kind: 'monitor', opening: 'foreground' }); }
  }, [errorText, monitorWindow]);
  const close = useCallback((reason?: string) => {
    const current = latest.current;
    if (!current) return;
    latest.current = null; setWindow({ kind: null, opening: 'foreground' });
    if (current === 'monitor') return;
    const off: WatchState = { workers: false, runs: false };
    watchRef.current = off; setWatch(off);
    if (reason) push([systemSummaryEntry(reason)]); // closing a window says nothing; a reason the feed gave does
  }, [push, setWatch, watchRef]);
  /** Opens the `/tasks` window; the watch flags are the caller's (`immediateSlashAction`). */
  const show = useCallback((next: Exclude<LiveWindowKind, 'monitor'>, cause: 'foreground' | 'background' = 'foreground') => {
    if (cause === 'background' && latest.current) return;
    setFailure(null); latest.current = next; setWindow({ kind: next, opening: cause });
  }, []);
  const live = work?.live;
  const renderWindow = (covered: boolean) => {
    if (!live || !work || kind === null) return null;
    const element = kind === 'tasks'
      ? <LiveWatchWindow data={{ workers, runs }} labels={{ live, panel: work.panel, workerLine: work.workerLine, jobs: work.jobs }} position={positionLabel} statusText={status} statusLines={statusLines} onClose={close} onAction={onTaskAction} covered={covered} />
      : failure ? covered ? null : <Window title={[span(live.monitorTitle)]} body={[{ spans: [span(failure, { role: 'error' })] }]} hints={live.monitorHints} position={positionLabel} onClose={close} />
        : monitor ? <MonitorWindow render={view => monitor({ ...view, revision: monitorRevision })} labels={live} onClose={close} covered={covered} /> : null;
    return <WindowOpeningContext.Provider value={opening}>{element}</WindowOpeningContext.Provider>;
  };
  const isOpen = useCallback(() => latest.current !== null, []);
  const refreshMonitor = () => { if (latest.current === 'monitor') setMonitorRevision(value => value + 1); };
  return { show, openMonitor, close, isOpen, personOpened: () => isOpen() && opening === 'foreground', setRuns, refreshMonitor, renderWindow, canOpenMonitor: Boolean(monitorWindow && live) };
}
