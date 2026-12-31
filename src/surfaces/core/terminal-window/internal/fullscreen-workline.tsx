import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, Text, useBoxMetrics, useInput, type DOMElement } from 'ink';
import { useTerminalSize } from '#surfaces/core/terminal-render-ink/index.js';
import { useWorklinePalette } from '#surfaces/core/terminal-kit-ink/index.js';
import { fillTemplate } from '#surfaces/core/terminal-render/index.js';
import { WindowStackProvider, useDeciding, useFocusOwner } from './window-stack.js';
import { MainScreenContext, type CardCopy } from './card-copy.js';
import { laidOutBlocks, promptJump, scrollViewport, searchViewport, viewportLines, viewportStart, type SearchableBlocks, type ViewportAnchor } from './viewport.js';
import type { PointerEvent, PointerSource, WheelSource } from './mouse.js';
import { highlightCells, lineRange, selectedText, type SelectionPoint } from './selection.js';
import OPENING from './opening-layout.json' with { type: 'json' };

/**
 * Full-window Workline (TERMINAL-SABIT-DUZEN, owner 2026-10-18; the Claude Code fullscreen renderer's model): the view owns the alternate
 * screen and is exactly one frame tall. Top to bottom: the chat viewport (only the conversation; it takes what is left and keeps its newest
 * line at the bottom), one blank row, windows and cards (a window is capped at half the frame, they shrink the viewport, never move the bar), the input bar, and a
 * fixed-height information region (state, mode, work, hints). The bar's bottom row therefore depends only on the terminal size and the
 * information height: a growing chat, a streamed answer or a window opening and closing never moves it.
 */
export function fullscreenFrameRows(rows: number, platform: NodeJS.Platform = process.platform): number {
  // Ink fully clears a frame that fills a Windows console on every render (ink.js isWindowsConsole); one spare row keeps it incremental.
  return Math.max(1, platform === 'win32' ? rows - 1 : rows);
}

/** Information rows under the bar: state, activity (work / mode / notices), key hints; fewer on a short terminal, never more than three. */
export function fullscreenInfoRows(rows: number): number {
  return rows >= 12 ? 3 : rows >= 8 ? 2 : 1;
}

/** A window takes at most half the frame (it scrolls inside). A decision that holds the keyboard has the input bar's rows too and takes what its
 * text needs, so what is decided is read at once; the information rows, one conversation row and (from 18 rows) the blank row stay. */
function aboveRows(terminalRows: number, deciding: boolean): number {
  const rows = fullscreenFrameRows(terminalRows), room = rows - fullscreenInfoRows(rows) - 1;
  return deciding ? Math.max(3, rows < 18 ? room : room - 1) : Math.max(3, Math.floor(rows / 2));
}
/** The input bar's rows while its `/`, `@` or `?` list is open: the conversation keeps a few rows, a short terminal gives the list more. */
export function composerListRows(terminalRows: number): number {
  const rows = fullscreenFrameRows(terminalRows), room = rows - fullscreenInfoRows(rows) - 1;
  return Math.max(room - 3, Math.min(room, 6));
}
const decisionReserve = (terminalRows: number) => Math.max(0, terminalRows - aboveRows(terminalRows, true));

export function FullscreenWorkline({ viewport, above, bar, info }: { readonly viewport: ReactNode; readonly above: ReactNode; readonly bar: ReactNode; readonly info: ReactNode }) {
  const size = useTerminalSize(), rows = fullscreenFrameRows(size.rows || 24), columns = size.columns || 80;
  // `reservedRows` is what Window subtracts from the terminal rows.
  return <WindowStackProvider messages composerDefault reservedRows={Math.max(0, (size.rows || 24) - aboveRows(size.rows || 24, false))} decisionReserve={decisionReserve}><MainScreenContext.Provider value={false}>
    <Box flexDirection="column" height={rows} width={columns} overflow="hidden">
      {viewport}
      <AboveSlot>{above}</AboveSlot>
      <BarSlot>{bar}</BarSlot>
      <Box flexDirection="column" flexShrink={0} height={fullscreenInfoRows(rows)} overflow="hidden">{info}</Box>
    </Box>
  </MainScreenContext.Provider></WindowStackProvider>;
}

/** Windows and cards. Tema L6 §4.2: one fixed blank row between the conversation and the bottom region (it never moves the bar); only a decision
 * on a terminal too short for both takes that row. */
function AboveSlot({ children }: { readonly children: ReactNode }) {
  const size = useTerminalSize(), deciding = useDeciding(), rows = fullscreenFrameRows(size.rows || 24), cap = aboveRows(size.rows || 24, deciding);
  return <>
    <Box height={deciding && rows - fullscreenInfoRows(rows) - 2 < cap ? 0 : 1} flexShrink={0} />
    <Box flexDirection="column" flexShrink={0} maxHeight={cap} overflow="hidden" justifyContent="flex-end">{children}</Box>
  </>;
}

/** The launch shell's conversation area: the opening banner over the rows `ChatViewport` keeps for the late opening lines (the blank rows go first on
 * a short terminal). */
export function OpeningViewport({ children }: { readonly children: ReactNode }) {
  return <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" justifyContent="flex-end">
    <Box flexDirection="column" flexShrink={0}>{children}</Box><Box height={OPENING.openingRows} flexShrink={1} /></Box>;
}

/** A decision that holds the keyboard takes the bar's place (Claude Code style): the composer stays mounted, so its draft returns with it. */
function BarSlot({ children }: { readonly children: ReactNode }) {
  const deciding = useDeciding();
  return <Box flexDirection="column" flexShrink={0} display={deciding ? 'none' : 'flex'}>{children}</Box>;
}

/** `below`: lines under the view while scrolled back; `newMessages`: conversation entries that arrived since (`{count}`). */
export type ChatViewportLabels = Readonly<{ below: string; newMessages?: string;
  /** Transcript search row (harness gap 4): `{query}`, `{state}` (empty, or `searchNone`). Absent: no search. */
  search?: string; searchNone?: string;
  /** TERM-POLISH: the hint row after a mouse selection was copied (`{count}` characters); names the terminal's own selection key. */
  copied?: string; copyTooLarge?: string; copyUnavailable?: string }>;
/** The full window's mouse wheel (mouse.ts); absent where the mouse is not captured. */
export const WheelContext = createContext<WheelSource | null>(null);
/** The full window's left-button pointer (mouse.ts) and the host's clipboard write for the selected text; absent where the mouse is not captured. */
type PointerSelection = Readonly<{ pointer: PointerSource; copy: (text: string) => void }>;
export const PointerContext = createContext<PointerSelection | null>(null);
type Selection = Readonly<{ anchor: SelectionPoint; focus: SelectionPoint; dragging: boolean }>;
/** How long the "copied" line stays in the hint row after a selection is copied. */
const COPIED_NOTICE_MS = 4_000;
const NEUTRAL_COPIED = '{count} sent (OSC 52) · Shift+drag';

/** The host's pointer and clipboard write as the viewport's selection context, and the copied character count for the hint row (it clears
 * itself after a moment; characters are counted as the person sees them). Without a pointer or a clipboard write there is no selection. */
export function usePointerCopy(pointer: PointerSource | undefined, copyText: CardCopy['write'] | undefined) {
  const [result, setResult] = useState<(ReturnType<CardCopy['write']> & { count: number }) | null>(null);
  useEffect(() => { if (result === null) return undefined; const timer = setTimeout(() => setResult(null), COPIED_NOTICE_MS); return () => clearTimeout(timer); }, [result]);
  const selection = useMemo(() => pointer && copyText ? { pointer, copy: (text: string) => { setResult({ ...copyText(text), count: [...text].length }); } } : null, [pointer, copyText]);
  return { selection, copied: result?.ok ? result.count : null, refused: result && !result.ok && result.reason !== 'empty' ? result : null };
}

/** The hint row's "copied" line (`terminal.viewport.copied`; it names the terminal's own selection key for a terminal that blocks OSC 52). */
export function CopiedNotice({ count, label }: { readonly count: number; readonly label: string | undefined }) {
  const palette = useWorklinePalette();
  return <Text {...palette.accent} wrap="truncate-end">{fillTemplate(label ?? NEUTRAL_COPIED, { count })}</Text>;
}
/** Lines one wheel notch scrolls (the vim / Claude Code default of three). */
const WHEEL_LINES = 3;

/**
 * The scrolling conversation. Follows the newest line (and the live answer after it) until the person scrolls back: PgUp/PgDn move half a
 * view, Ctrl+Home goes to the first line, Ctrl+End returns to the newest line and follows again (the Claude Code fullscreen keys). While
 * scrolled back the view stays put as lines arrive and the last row says how many lines are below. `active`: the composer owns the keyboard
 * (a focused window keeps its own PgUp/PgDn). `onClick`: a plain left click (press and release on the same cell) on a drawn line names that
 * line's block (alpha.59 L6: a click on a read group's row shows or hides its calls); a drag stays a selection. `opening`: the banner block's
 * key; the first lines after it fill the blank rows kept under it instead of pushing it up.
 */
export function ChatViewport({ blocks, live, active, labels, onSearch, onClick, opening }: { readonly blocks: SearchableBlocks; readonly live?: ReactNode; readonly active: boolean;
  readonly labels: ChatViewportLabels; readonly onSearch?: (open: boolean) => void; readonly onClick?: (key: string) => void; readonly opening?: string }) {
  const palette = useWorklinePalette(), size = useTerminalSize();
  const ref = useRef<DOMElement | null>(null), metrics = useBoxMetrics(ref), keptRef = useRef<DOMElement | null>(null), keptBox = useBoxMetrics(keptRef), innerRef = useRef<DOMElement | null>(null), inner = useBoxMetrics(innerRef);
  const height = Math.max(1, metrics.height || Math.floor((size.rows || 24) / 2));
  const [anchor, setAnchorState] = useState<ViewportAnchor>(null);
  // Entries present when the person scrolled back: what arrived since is "new" for the jump-to-latest row (Claude Code: "N new messages").
  const seen = useRef(0), anchored = useRef(false);
  const anchorRef = useRef(anchor);
  const setAnchor = (next: ViewportAnchor) => {
    if (next !== null && !anchored.current) seen.current = latest.current.blocks.keys.length;
    anchored.current = next !== null; anchorRef.current = next; setAnchorState(next);
  };
  /** A scroll or a jump counts real lines, so it lays out the rows it passes; that never runs inside a render or an input batch. */
  const move = (step: (blocks: SearchableBlocks, from: ViewportAnchor, view: number) => ViewportAnchor) => {
    setImmediate(() => setAnchor(step(laidOutBlocks(latest.current.blocks), anchorRef.current, latest.current.height)));
  };
  const latest = useRef({ blocks, height }); latest.current = { blocks, height };
  const owner = useFocusOwner(), wheel = useContext(WheelContext), pointer = useContext(PointerContext), clicked = useRef(onClick); clicked.current = onClick;
  // TERM-POLISH: click and drag selects the conversation's text (content-anchored), the release copies it; a plain click or any key but
  // the scroll keys clears it (the Claude Code fullscreen behaviour).
  const [selection, setSelectionState] = useState<Selection | null>(null), selectionRef = useRef(selection);
  const setSelection = (next: Selection | null) => { selectionRef.current = next; setSelectionState(next); };
  const drawn = useRef<DrawnLines>({ top: 0, at: [], lines: [] });
  // Search over this view's kept lines (Ctrl+F while scrolled back); while it is open it takes the typed keys from the composer.
  const [search, setSearch] = useState<Readonly<{ query: string; none: boolean }> | null>(null), searchRef = useRef(search); searchRef.current = search;
  const openSearch = (next: Readonly<{ query: string; none: boolean }> | null) => { searchRef.current = next; setSearch(next); onSearch?.(next !== null); };
  const find = (query: string, direction: -1 | 1) => setImmediate(() => {
    const { blocks: current, height: view } = latest.current, found = searchViewport(laidOutBlocks(current), anchorRef.current, view, query, direction);
    if (found === 'none') { if (searchRef.current) openSearch({ query, none: true }); return; }
    setAnchor(found); if (searchRef.current) openSearch({ query, none: false });
  });
  // A cleared or emptied conversation follows again.
  useEffect(() => { if (blocks.keys.length === 0) setAnchor(null); }, [blocks.keys.length]);
  // The wheel scrolls the conversation whoever holds the keyboard; it is never a key, so it can neither type nor answer a card.
  useEffect(() => wheel?.subscribe(step => move((current, from, view) => scrollViewport(current, from, view, step * WHEEL_LINES))), [wheel]);
  useEffect(() => pointer?.pointer.subscribe(event => {
    const view = drawn.current, current = selectionRef.current;
    const point = pointAt(view, event);
    if (event.kind === 'press') { setSelection(point && !point.clamped ? { anchor: point.at, focus: point.at, dragging: true } : null); return; }
    if (!current?.dragging) return;
    if (event.kind === 'drag') { if (point) setSelection({ ...current, focus: point.at }); return; }
    const done = { ...current, focus: point?.at ?? current.focus, dragging: false };
    if (done.focus.key === done.anchor.key && done.focus.line === done.anchor.line && done.focus.cell === done.anchor.cell) { setSelection(null); clicked.current?.(done.anchor.key); return; }
    setSelection(done);
    // Rows between the two ends may never have been shown: they are laid out for the copy (outside any render).
    setImmediate(() => { const text = selectedText(laidOutBlocks(latest.current.blocks), done.anchor, done.focus); if (text.trim()) pointer.copy(text); });
  }), [pointer]);
  // Any key but the scroll keys clears a selection (it never takes the key: the composer or the window still gets it).
  useInput((_input, key) => {
    if (!key.pageUp && !key.pageDown && !(key.ctrl && (key.home || key.end)) && !key.shift) setSelection(null);
  }, { isActive: selection !== null && !selection.dragging });
  useInput((input, key) => {
    const half = (view: number) => Math.max(1, Math.floor(view / 2)), open = searchRef.current;
    if (open) {
      if (key.escape) openSearch(null);
      else if (key.return || key.upArrow) find(open.query, -1);
      else if (key.downArrow) find(open.query, 1);
      else if (key.backspace || key.delete) openSearch({ query: [...open.query].slice(0, -1).join(''), none: false });
      else if (!key.ctrl && !key.meta && input && [...input].every(char => char.charCodeAt(0) >= 32)) { const query = open.query + input; openSearch({ query, none: false }); find(query, -1); }
      return;
    }
    if (key.ctrl && input === 'f' && anchored.current && labels.search) { openSearch({ query: '', none: false }); return; }
    if (key.ctrl && key.upArrow) { move((current, from, view) => promptJump(current, from, view, -1)); return; }
    if (key.ctrl && key.downArrow) { move((current, from, view) => promptJump(current, from, view, 1)); return; }
    if (key.pageUp) move((current, from, view) => scrollViewport(current, from, view, -half(view)));
    else if (key.pageDown) move((current, from, view) => scrollViewport(current, from, view, half(view)));
    else if (key.ctrl && key.home) move((current, _from, view) => viewportStart(current, view));
    else if (key.ctrl && key.end) move(() => null);
    // While scrolled back, plain Home/End jump too (the composer's line keys work again once the view follows).
    else if (anchored.current && key.end) move(() => null);
    else if (anchored.current && key.home) move((current, _from, view) => viewportStart(current, view));
  }, { isActive: active && owner.composing });
  const { lines, at, below } = viewportLines(blocks, anchor, height), fresh = anchor ? Math.max(0, blocks.keys.length - seen.current) : 0;
  const banner = anchor ? 0 : at.filter(place => place.key === opening).length, kept = banner ? banner + OPENING.openingRows : 0;
  // Where the drawn lines are: the inner column is bottom-aligned (and clipped at the top while following), so its measured top is the offset.
  drawn.current = { top: metrics.top + keptBox.top + inner.top, at, lines };
  const shown = selection && blocks.keys.includes(selection.anchor.key) && blocks.keys.includes(selection.focus.key) ? selection : null;
  return <Box ref={ref} flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" justifyContent="flex-end">
    {/* As tall as the lines or the kept rows, whichever is more, but never taller than the view: the layout itself gives the blank rows up first. */}
    <Box ref={keptRef} flexDirection="row" flexShrink={1}><Box flexDirection="column" flexGrow={1} flexShrink={1} justifyContent="flex-end"><Box ref={innerRef} flexDirection="column" flexShrink={0}>
      {lines.map((line, index) => {
        const range = shown ? lineRange(blocks, shown.anchor, shown.focus, at[index]!.key, at[index]!.line) : null, text = line === '' ? ' ' : line;
        return <Text key={index} wrap="truncate">{range ? highlightCells(text, range.start, range.end, palette.selection) : text}</Text>;
      })}
      {search && labels.search ? <Text {...palette.accent} wrap="truncate-end">{fillTemplate(labels.search, { query: search.query, state: search.none ? labels.searchNone ?? '' : '' })}</Text>
        : below === null ? live : <Text {...palette.accent} wrap="truncate-end">{fresh > 0 && labels.newMessages
        ? fillTemplate(labels.newMessages, { count: fresh }) : fillTemplate(labels.below, { count: below })}</Text>}
    </Box><Box flexGrow={1} flexShrink={1} /></Box><Box width={0} height={kept} flexShrink={0} /></Box>
  </Box>;
}

type DrawnLines = Readonly<{ top: number; at: readonly Readonly<{ key: string; line: number }>[]; lines: readonly string[] }>;

/** The content point under a pointer event; a row above or below the drawn lines is clamped to the first or last one (`clamped`). */
function pointAt(view: DrawnLines, event: PointerEvent): Readonly<{ at: SelectionPoint; clamped: boolean }> | null {
  if (view.at.length === 0) return null;
  const row = event.row - view.top, index = Math.min(view.at.length - 1, Math.max(0, row)), place = view.at[index]!;
  const clamped = row !== index;
  const cell = row < 0 ? 0 : row >= view.at.length ? Number.MAX_SAFE_INTEGER : event.column;
  return { at: { key: place.key, line: place.line, cell }, clamped };
}
