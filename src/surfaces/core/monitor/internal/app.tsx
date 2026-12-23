import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, type Key, useStdout } from 'ink';
import { t, type Locale } from '#platform/index.js';
import { type WorklineInkPalette, useWorklinePalette, useStreamSize } from '#surfaces/core/terminal-kit-ink/index.js';
import { MonitorSourceMemo, type MonitorSnapshot } from '#engine/index.js';
import { clipLine, configMonitorBlocks, flattenBlocks, lineText, span, type ConfigMonitorInspection, type MonitorBlock, type MonitorFlatLine, type MonitorLine, type MonitorRow } from '#surfaces/core/monitor-view/index.js';
import { clockText, durationText, MONITOR_TABS, tabLabel, type MonitorTab } from './labels.js';
import { wrapDetail } from './text.js';
import { buildMonitorView, filterSnapshot, type MonitorFilters } from './view.js';
import { applyControls, changeMarks, GROUP_CYCLE, NO_CONTROLS, rowMatches, signatures, SORT_CYCLE, type MonitorControls } from './controls.js';
import { CHANGE_GLYPHS, legendLines } from './legend.js';

export interface MonitorAppProps {
  /** One observe-only read of the whole snapshot (the CLI's `inspectMonitor`); never called while a previous call is still running. The memo is
   * this view's (MON-CPU-FIX): unchanged ledger/policy/config sources are not re-collected; `r` starts a fresh one (a full re-read). */
  readonly load: (memo: MonitorSourceMemo) => Promise<MonitorSnapshot>;
  /** Read only while the Config tab is shown: on entering it and with every heartbeat there (never for a hidden tab). */
  readonly loadConfigView?: () => Promise<ConfigMonitorInspection>;
  /** `inspection.workers.heartbeatMs`: the next read starts this long after the previous one settled. */
  readonly intervalMs: number;
  readonly locale: Locale; readonly ascii: boolean; readonly palette: WorklineInkPalette;
  readonly filters?: MonitorFilters;
  /** `--verbose`: every named scope line on the Installs card (J3); otherwise the display registry's bound. */
  readonly verbose?: boolean;
  /** Typed failure → catalog sentence; an unknown failure never echoes transport text. */
  readonly errorText: (error: unknown) => string;
  /** A snapshot to show at once (frame dumps and tests); without it the view opens on a loading line and reads immediately. */
  readonly initial?: MonitorSnapshot;
  readonly now?: () => number;
  /** A fixed screen size (frame dumps); the live view follows the terminal (`useStreamSize`, re-rendered on resize). */
  readonly size?: { readonly columns: number; readonly rows: number };
}
/** The body shared by the fullscreen monitor and the terminal's `/monitor` window (T3 L5): who owns the keyboard and what closes it come from the host. */
export interface MonitorBodyProps extends MonitorAppProps {
  /** Keys are read only while true (a window below the top layer must not react). Default true. */
  readonly active?: boolean;
  /** The host hides the body and suspends observation while another window covers it. */
  readonly covered?: boolean;
  /** An invalidation from the host's authorized Run publication feed. */
  readonly revision?: number;
  /** `q` always closes; Esc closes only with `escapeCloses` and only when it has nothing to back out of first (help, detail, filter). */
  readonly onClose: () => void;
  readonly escapeCloses?: boolean;
  /** Smallest layout height; a window on a short terminal lowers it (default 10, the fullscreen view's floor). */
  readonly minRows?: number;
}
function moveDetail(key: Key, offset: number, max: number, page: number): number | null {
  if (key.upArrow) return Math.max(0, offset - 1);
  if (key.downArrow) return Math.min(max, offset + 1);
  if (key.pageUp) return Math.max(0, offset - page);
  if (key.pageDown) return Math.min(max, offset + page);
  if (key.home) return 0;
  if (key.end) return max;
  return null;
}
function detailBody(row: MonitorRow | null, width: number, requestedOffset: number, height: number, locale: Locale): MonitorLine[] {
  const lines = row ? wrapDetail(row.detail(), width) : [[span(t('monitor.live.detailGone', {}, locale), 'warning')]];
  const offset = Math.min(requestedOffset, Math.max(0, lines.length - height + 2));
  const body = [[span(t('monitor.human.detailScroll', {}, locale), 'muted')], ...lines.slice(offset, offset + height - 1)];
  if (offset + height - 1 < lines.length) body[body.length - 1] = [span(t('monitor.live.more', { count: lines.length - offset - height + 2 }, locale), 'muted')];
  return body;
}
interface Failure { readonly text: string; readonly at: number }
const LOST_ROW = Symbol('lost monitor row');
/** MON-CPU-FIX: the Config tab's read, one at a time; the view calls it only while that tab is shown (on entering it and with each heartbeat there). */
function useConfigRead(load: MonitorAppProps['loadConfigView'], errorText: (error: unknown) => string, alive: { readonly current: boolean }) {
  const [view, setView] = useState<ConfigMonitorInspection | null>(null), [failure, setFailure] = useState<string | null>(null), inFlight = useRef(false);
  const read = useCallback(async () => {
    if (!load || inFlight.current) return;
    inFlight.current = true;
    try { const value = await load(); if (alive.current) { setView(value); setFailure(null); } }
    catch (error) { if (alive.current) { setView(null); setFailure(errorText(error)); } }
    finally { inFlight.current = false; }
  }, [alive, errorText, load]);
  return { view, failure, read };
}
/** The snapshot with the local time it arrived and its change marks against the previous one (shown until the next snapshot). */
interface Received { readonly snapshot: MonitorSnapshot; readonly view: ReturnType<typeof buildMonitorView>; readonly project: (snapshot: MonitorSnapshot) => ReturnType<typeof buildMonitorView>; readonly at: number; readonly marks: ReadonlyMap<string, string>; readonly signatures: ReadonlyMap<string, string> }
function receive(snapshot: MonitorSnapshot, project: Received['project'], at: number): Received {
  const view = project(snapshot), current = signatures(view.tabs);
  return { snapshot, view, project, at, signatures: current, marks: new Map() };
}

function useMonitorSelection(tabs: readonly (MonitorTab | 'config')[], tab: number, items: readonly MonitorFlatLine[], view: Received['view'] | null, configBlocks: readonly MonitorBlock[], filter: string) {
  const [selection, setSelection] = useState<readonly (string | typeof LOST_ROW | null)[]>(tabs.map(() => null));
  const selectedKey = selection[tab] ?? null;
  const selected = selectedKey === null ? 0 : items.findIndex(item => item.row?.key === selectedKey);
  const nextSelection = selection.map((key, index) => {
    if (typeof key !== 'string') return key;
    if (index === tab) return selected < 0 ? LOST_ROW : key;
    const name = tabs[index];
    if (!view || !name) return key;
    const blocks = name === 'config' ? configBlocks : view.tabs[name];
    const matches = (row: MonitorRow) => row.key === key && (!filter || rowMatches(row, filter));
    return blocks.some(block => block.kind === 'table' ? block.rows.some(matches) : block.kind === 'card' && block.row && matches(block.row)) ? key : LOST_ROW;
  });
  if (nextSelection.some((key, index) => key !== selection[index])) setSelection(nextSelection);
  const move = (delta: number) => {
    const row = items[Math.max(0, Math.min(items.length - 1, selected + delta))]?.row;
    if (row) setSelection(values => values.map((value, index) => index === tab ? row.key : value));
  };
  return { selected, move };
}

/**
 * The fullscreen monitor (MONITOR-SURFACE, htop/k9s class): a fixed header (installs, builds, snapshot age, filter), a tab bar, one scrollable
 * body and a key hint, refreshed in place every heartbeat. A failed refresh keeps the last good snapshot with a visible warning.
 * Keys: Tab/←→ or tab numbers, ↑↓/PgUp/PgDn select, Enter details, Esc back, / filter, s/S sort, g group, r refresh, p pause, ? help, q quit.
 */
export function MonitorApp(props: MonitorAppProps & Partial<Pick<MonitorBodyProps, 'active' | 'covered' | 'revision' | 'onClose' | 'escapeCloses' | 'minRows'>>) {
  const { load, intervalMs, locale, ascii, palette, filters, errorText } = props, verbose = props.verbose ?? false;
  const covered = props.covered ?? false, active = !covered && (props.active ?? true);
  // Fullscreen: `q` leaves the program. A host window passes its own `onClose` (see MonitorBody).
  const { exit } = useApp(), onClose = props.onClose ?? exit;
  const now = props.now ?? Date.now;
  const tabs = props.loadConfigView ? [...MONITOR_TABS, 'config' as const] : MONITOR_TABS;
  const window = useStreamSize(useStdout().stdout), { columns, rows } = props.size ?? window;
  const width = Math.max(20, columns || 80), height = Math.max(props.minRows ?? 10, rows || 24), ellipsis = ascii ? '...' : '…';
  const project = useCallback((snapshot: MonitorSnapshot) => buildMonitorView(filterSnapshot(snapshot, filters ?? {}), locale, ascii, verbose), [ascii, filters, locale, verbose]);
  const [received, setReceived] = useState<Received | null>(() => props.initial ? receive(props.initial, project, now()) : null);
  const snapshot = received?.snapshot ?? null;
  const [failure, setFailure] = useState<Failure | null>(null);
  const [generation, setGeneration] = useState(0);
  const [paused, setPaused] = useState(false);
  const [tab, setTab] = useState(0);
  const [detail, setDetail] = useState<string | null>(null);
  const [detailOffset, setDetailOffset] = useState(0);
  const [help, setHelp] = useState(false);
  const [controls, setControls] = useState<MonitorControls>(NO_CONTROLS);
  const [editing, setEditing] = useState(false), [configAll, setConfigAll] = useState(false); // `a` on Config: view state only, the read never changes
  const [clock, setClock] = useState(() => now());
  const alive = useRef(true), inFlight = useRef(false), memo = useRef<MonitorSourceMemo | null>(null), configShown = useRef(false);
  const seenRevision = useRef(props.revision);
  const { view: configView, failure: configFailure, read: readConfig } = useConfigRead(props.loadConfigView, errorText, alive);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const [observed] = await Promise.allSettled([Promise.resolve().then(() => load(memo.current ??= new MonitorSourceMemo())), configShown.current ? readConfig() : undefined]);
      if (alive.current) {
        if (observed.status === 'fulfilled') {
          const next = receive(observed.value, project, now());
          setReceived(previous => ({ ...next, marks: changeMarks(previous?.signatures ?? null, next.signatures, CHANGE_GLYPHS) }));
          setFailure(null);
        } else setFailure({ text: errorText(observed.reason), at: now() });
      }
    } catch (error) { if (alive.current) setFailure({ text: errorText(error), at: now() }); }
    finally { inFlight.current = false; if (alive.current) { setGeneration(value => value + 1); setClock(now()); } }
  }, [errorText, load, now, project, readConfig]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (!covered && !props.initial && !paused) void refresh(); }, [covered]);
  useEffect(() => {
    if (covered || paused || inFlight.current || seenRevision.current === props.revision) return;
    seenRevision.current = props.revision;
    memo.current = null;
    void refresh();
  }, [covered, generation, paused, props.revision, refresh]);
  // One read timer at a time: re-armed only after a read settled (generation) and never while paused.
  useEffect(() => {
    if (paused || covered) return undefined;
    const handle = setTimeout(() => { void refresh(); }, intervalMs);
    return () => clearTimeout(handle);
  }, [covered, generation, intervalMs, paused, refresh]);
  // The age indicator ticks once per interval even when reads hang or are paused (no per-second churn).
  useEffect(() => { if (covered) return undefined; const handle = setInterval(() => setClock(now()), intervalMs); return () => clearInterval(handle); }, [covered, intervalMs, now]);

  const view = useMemo(() => received ? received.project === project ? received.view : project(received.snapshot) : null, [project, received]);
  const current = tabs[tab]!;
  useEffect(() => { configShown.current = !covered && current === 'config'; if (configShown.current) void readConfig(); }, [covered, current, readConfig]);
  const configBlocks = useMemo(() => configView ? configMonitorBlocks(configView, locale, { all: configAll, warn: '!' }) : [], [configView, locale, configAll]);
  const blocks = useMemo(() => view ? applyControls(current === 'config' ? configView ? configBlocks : configFailure
    ? [{ kind: 'line' as const, line: [span(t('config.surface.unavailable', {}, locale), 'warning')] }, { kind: 'line' as const, line: [span(configFailure, 'error')] }]
    : [{ kind: 'line' as const, line: [span(t('monitor.live.loading', {}, locale))] }] : view.tabs[current], controls, current === 'runs' || current === 'workers', received?.marks ?? new Map(),
    { noMatch: t('monitor.filter.noMatch', {}, locale), arrows: { down: ascii ? 'v' : '▼', up: ascii ? '^' : '▲' } }) : [], [ascii, configBlocks, configFailure, configView, controls, current, locale, received, view]);
  const flat: MonitorFlatLine[] = useMemo(() => flattenBlocks(blocks, width, ellipsis, ascii), [ascii, blocks, ellipsis, width]);
  const items = flat.filter(line => line.item !== undefined);
  const { selected, move } = useMonitorSelection(tabs, tab, items, view, configBlocks, controls.filter);
  const detailRow = detail === null ? null : flat.find(line => line.row?.key === detail)?.row ?? null;

  // Header: title + snapshot age (neutral when fresh, ! after 2 intervals, ✗ after 5) + the active filter; then one line per install.
  const age = received ? Math.max(0, clock - received.at) : 0, sep = ` ${ascii ? '|' : '·'} `;
  const ageSpans = !received || age <= 2 * intervalMs ? [] : [span(sep),
    span(`${age > 5 * intervalMs ? (ascii ? 'x' : '✗') : '!'} ${t('monitor.live.stale', { age: durationText(age, locale) }, locale)}`, age > 5 * intervalMs ? 'error' : 'warning')];
  const filterSpans = controls.filter ? [span(sep), span(t('monitor.filter.active', { filter: controls.filter }, locale), 'accent')] : [];
  const header: MonitorLine[] = view ? view.header.map((line, index) => clipLine(index ? line : [...line, ...ageSpans, ...filterSpans], width, ellipsis))
    : [[span(t('monitor.title', {}, locale), 'strong')]];
  const shownHeader = header.length > 4 ? [...header.slice(0, 3), [span(t('monitor.live.moreInstalls', { count: header.length - 3 }, locale), 'muted')]] : header;
  const lastRead = received ? clockText(received.at).slice(11) : '—';
  const sortWord = (key: 'age' | 'state' | 'name') => key === 'age' ? t('monitor.sort.age', {}, locale) : key === 'state' ? t('monitor.sort.state', {}, locale) : t('monitor.sort.name', {}, locale);
  const status: MonitorLine = editing ? [span(`/${controls.filter}${ascii ? '_' : '▏'}`, 'accent'), span(`  ${t('monitor.filter.hint', {}, locale)}`, 'muted')]
    : detail === null && selected < 0 ? [span(t('monitor.live.detailGone', {}, locale), 'warning')]
      : failure ? [span(`! ${t('monitor.live.refreshFailed', { time: lastRead }, locale)}`, 'error')]
      : paused ? [span(t('monitor.live.paused', {}, locale), 'warning')]
        : [span(t('monitor.live.every', { every: durationText(intervalMs, locale), time: snapshot ? clockText(snapshot.observedAt) : '—' }, locale), 'muted'),
          ...(controls.sort ? [span(`  ${t('monitor.sort.active', { key: sortWord(controls.sort.key) }, locale)}`, 'muted')] : []),
          ...(controls.group ? [span(`  ${controls.group === 'install' ? t('monitor.group.install', {}, locale) : t('monitor.group.state', {}, locale)}`, 'muted')] : [])];
  const bodyHeight = Math.max(1, height - shownHeader.length - 4);
  const switchTab = (next: number) => { setTab((next + tabs.length) % tabs.length); setDetail(null); setDetailOffset(0); };
  const cycle = <T,>(values: readonly T[], value: T) => values[(values.indexOf(value) + 1) % values.length]!;
  const pointer = ascii ? '>' : '›';

  useInput((input, key) => {
    if (!active) return;
    if (editing) {
      // The filter line owns the keys while it is open: Enter keeps the filter, Esc clears it, Backspace edits; the filter applies as typed.
      if (key.return) setEditing(false);
      else if (key.escape) { setEditing(false); setControls(value => ({ ...value, filter: '' })); }
      else if (key.backspace || key.delete) setControls(value => ({ ...value, filter: value.filter.slice(0, -1) }));
      else if (input && !key.ctrl && !key.meta && !key.tab) setControls(value => ({ ...value, filter: value.filter + input }));
      return;
    }
    if (input === 'q') { onClose(); return; }
    if (input === '?') { setHelp(value => !value); return; }
    if (key.escape) { if (help) setHelp(false); else if (detail !== null) setDetail(null); else if (controls.filter) setControls(value => ({ ...value, filter: '' })); else if (props.escapeCloses) onClose(); return; }
    if (help) return;
    if (input === '/') { setEditing(true); setDetail(null); return; }
    if (input === 'r') { memo.current = null; void refresh(); return; }
    if (input === 'p') { setPaused(value => !value); return; }
    if (input === 'a' && current === 'config') { setConfigAll(value => !value); return; }
    if (input === 's') { setControls(value => { const next = cycle(SORT_CYCLE, value.sort?.key ?? null); return { ...value, sort: next ? { key: next, reverse: false } : null }; }); return; }
    if (input === 'S') { setControls(value => ({ ...value, sort: { key: value.sort?.key ?? 'age', reverse: !(value.sort?.reverse ?? false) } })); return; }
    if (input === 'g') { setControls(value => ({ ...value, group: cycle(GROUP_CYCLE, value.group) })); return; }
    if ((key.tab && key.shift) || key.leftArrow) { switchTab(tab - 1); return; }
    if (key.tab || key.rightArrow) { switchTab(tab + 1); return; }
    if (/^[1-9]$/.test(input) && Number(input) <= tabs.length) { switchTab(Number(input) - 1); return; }
    if (detail !== null) {
      const count = detailRow ? wrapDetail(detailRow.detail(), width).length : 0;
      const max = Math.max(0, count - bodyHeight + 2);
      const next = moveDetail(key, detailOffset, max, Math.max(1, bodyHeight - 2));
      if (next !== null) setDetailOffset(next);
      return;
    }
    if (key.upArrow) move(-1); else if (key.downArrow) move(1);
    else if (key.pageUp) move(-bodyHeight); else if (key.pageDown) move(bodyHeight);
    else if (key.home) move(-items.length); else if (key.end) move(items.length);
    else if (key.return) { const row = items[selected]?.row; if (row) { move(0); setDetail(row.key); setDetailOffset(0); } }
  }, { isActive: active });

  let body: MonitorLine[];
  if (help) body = legendLines(locale, ascii, tabs);
  else if (!view) body = [[span(failure ? '' : t('monitor.live.loading', {}, locale), 'muted')]];
  else if (detail !== null) body = detailBody(detailRow, width, detailOffset, bodyHeight, locale);
  else {
    const at = Math.max(0, flat.findIndex(line => line.item === selected));
    // Keep the selected row's wrapped essential context above the reserved final overflow-indicator line.
    const focusEnd = at + wrapDetail(flat[at]?.row?.context ?? [], Math.max(1, width - 2)).length;
    const max = Math.max(0, flat.length - bodyHeight);
    const offset = Math.min(max, focusEnd < bodyHeight - 1 ? 0 : focusEnd - bodyHeight + 2);
    const windowed = flat.slice(offset, offset + bodyHeight);
    const below = flat.length - offset - windowed.length;
    // The two-cell row prefix becomes pointer + change mark (`›+`, `›*`, `› `): selection never hides a new/changed mark.
    body = windowed.map(line => line.item === selected && items.length
      ? [span(`${pointer}${line.line[0]?.text.trim()[0] ?? ' '}`, 'accent'), ...line.line.slice(1)] : line.line);
    if (below > 0) body[body.length - 1] = [span(t('monitor.live.more', { count: below + 1 }, locale), 'muted')];
  }
  const shown = body.slice(0, bodyHeight).map(line => clipLine(line, width, ellipsis));
  while (shown.length < bodyHeight) shown.push([span('')]);

  const colored = palette.tier !== 'none';
  const tabParts = tabs.map((name, index) => `${index + 1} ${name === 'config' ? t('config.surface.monitorTab', {}, locale) : tabLabel(name, locale)}`);
  const full = tabParts.join('  ').length + 2 <= width;
  const tabLine: MonitorLine = tabs.flatMap((_, index) => {
    const active = index === tab, text = full || active ? tabParts[index]! : String(index + 1);
    return [span(index ? ' ' : ''), span(active ? `[${text}]` : ` ${text} `, active ? 'accent' : 'muted')];
  });
  const lines: { line: MonitorLine; selected?: boolean }[] = [...shownHeader.map(line => ({ line })), { line: clipLine(tabLine, width, ellipsis) },
    ...shown.map(line => ({ line, selected: colored && detail === null && !help && (line[0]?.text.startsWith(pointer) ?? false) })),
    { line: clipLine(status, width, ellipsis) },
    // While reads fail the key hint gives way to the typed reason (one line, the layout height never changes).
    { line: clipLine(failure && !editing ? [span(failure.text, 'error')] : [span(current === 'config' ? t('monitor.config.hint', {}, locale) : t('monitor.live.hint', {}, locale), 'muted')], width, ellipsis) }];
  return (
    <Box flexDirection="column" width={width}>
      {lines.map((entry, index) => (
        <Text key={index} wrap="truncate-end" {...(entry.selected ? palette.selection : {})}>
          {lineText(entry.line) ? entry.line.map((part, at) => <Text key={at} {...(part.role && !(entry.selected && palette.selection.backgroundColor) ? palette[part.role] : {})}>{part.text}</Text>) : ' '}
        </Text>
      ))}
    </Box>
  );
}

/** The body for a host's window (the terminal's `/monitor`): the same view and keys, closed by the host instead of ending the program. */
export function MonitorBody(props: MonitorBodyProps) {
  return <MonitorApp {...props} palette={useWorklinePalette()} />;
}
