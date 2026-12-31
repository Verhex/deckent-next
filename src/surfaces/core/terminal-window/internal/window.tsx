import { stripVTControlCharacters } from 'node:util';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, Text, Transform, useInput, useIsScreenReaderEnabled, usePaste, useStdout, type DOMElement, type Key } from 'ink';
import { personAsked } from '#platform/index.js';
import { decisionKey } from '#surfaces/core/terminal-kit/index.js';
import { useWorklinePalette } from '#surfaces/core/terminal-kit-ink/index.js';
import { cells, fillTemplate, graphemes, humanRecordText, padSpans, plainText, sliceSpans, span, spanCells, truncateEnd, wrapCells, wrapSpans, type Span, SpanText, useHumanTextSecrets, useRenderGlyphs, useTerminalSize } from '#surfaces/core/terminal-render-ink/index.js';
import { useDecisionQueue, useFocusOwner, useWindowLayer, useWindowLayerGuard, WindowDecideHintContext, WindowReadHintContext, WindowInputContext, useAnsweringWindow, useDecisionReserve, useWindowReserve, WINDOW_PRIORITY } from './window-stack.js';
import { useWindowNote } from './window-note.js';
import { AnswerLockContext, DECISION_DRAWN_MS, DecisionArmContext, DecisionArmLabelsContext, QueuedListOpeningContext, useQuietArming, useRepeatGuard } from './arming.js';
import { clampScroll, scrollBy, scrollKeyOf } from './scroll.js';
import { CardCopyContext, CardCopyOptionsContext, cardCopyText, cardRowRange, cardSelectionText, hyperlinkEnds, isCardCopyKey, type CardSelection } from './card-copy.js';
import { PointerContext } from './fullscreen-workline.js';
import { CardMessageContext, useCardLetter } from './card-letter.js';
import { highlightCells } from './selection.js';

/** A host may identify a specific Window so a person can focus it from its matching work row. */
export const WindowLayerIdContext = createContext<string | undefined>(undefined);

/** One logical body row: an optional field label kept in its own column (values wrap under the value column, never under the label; an
 * empty label continues the previous field in its value column).
 * `exact`: the value is a command, path, pattern or preview — it breaks at the cell limit and keeps every character (no word wrap).
 * `link`: every drawn row of the line is an OSC 8 hyperlink to this http(s) address, so a click on any piece of a wrapped link opens all of it. */
type DrawnRow = Readonly<{ text: string; precedingText: string }>;
type ReportRows = (rows: readonly DrawnRow[]) => void;
export type WindowLine = Readonly<{ label?: readonly Span[]; spans: readonly Span[]; exact?: boolean; link?: string;
  /** All wrapped rows of the marked lines must be in view together for a positive answer. */
  decisionLine?: true;
  /** A running countdown represents the same expiry across ticks. */
  countdownUntil?: number;
  /** Report the visible rows of this logical line together, from one output frame. */
  onDrawn?: ReportRows | undefined }>;

export function createWindowDrawing() {
  let sequence = 0;
  let pending = new Map<ReportRows, DrawnRow[]>();
  return {
    frame: () => sequence,
    add(report: ReportRows, row: DrawnRow) {
      const rows = pending.get(report);
      if (rows) rows.push(row); else pending.set(report, [row]);
    },
    finish(presented: boolean) {
      sequence++;
      if (!pending.size) return;
      const frame = pending;
      pending = new Map();
      if (presented) for (const [report, rows] of frame) report(rows);
    },
  };
}
export const WindowDrawingContext = createContext<ReturnType<typeof createWindowDrawing> | null>(null);

export function DrawnText({ children, text, precedingText = '', onDrawn }: {
  readonly children: ReactNode; readonly text: string; readonly precedingText?: string; readonly onDrawn: ReportRows;
}) {
  const screenReader = useIsScreenReaderEnabled(), drawing = useContext(WindowDrawingContext);
  const report = (line: string) => {
    const row = { text: stripVTControlCharacters(line), precedingText };
    if (drawing) drawing.add(onDrawn, row); else onDrawn([row]);
  };
  // Ink visits Box state after building its accessible label. Returning false adds no state announcement.
  // A nested Transform would also run during Yoga measurement.
  return screenReader
    ? <Box aria-label={text} aria-state={{ get selected() { report(text); return false; } }} />
    : <Transform transform={line => { report(line); return line; }}>{children}</Transform>;
}

/** A key needs the same output frame at receipt and dispatch. Status ticks keep the original reading time. */
export function useDrawnDecision({ content, selection, subject, revision, size, first, visible, start, end, hidden, focused, armed }: {
  content: string; selection?: string | number | undefined; subject?: object | undefined; revision?: number | undefined;
  size: ReturnType<typeof useTerminalSize>; first: number; visible: number; start?: number | undefined; end?: number;
  hidden?: boolean; focused?: boolean; armed?: boolean;
}) {
  const drawing = useContext(WindowDrawingContext), { stdout } = useStdout();
  const shown = useMemo(() => ({}), [content, selection, subject, revision, size.columns, size.rows, first, visible, start, end, hidden, focused]);
  // The first frame starts the clock even while the separate quiet period runs.
  const proof = useMemo(() => ({}), [shown, armed]);
  const drawn = useRef<{ proof: object; shown: object; frame: number | undefined; since: number } | null>(null);
  const drawnMs = Math.min(useContext(DecisionArmContext), DECISION_DRAWN_MS);
  const currentProof = () => drawn.current?.proof === proof && drawn.current.frame === drawing?.frame() && performance.now() - drawn.current.since >= drawnMs
    && stdout.columns === size.columns && stdout.rows === size.rows ? proof : null;
  const report = () => { drawn.current = { proof, shown, frame: drawing?.frame(), since: drawn.current?.shown === shown ? drawn.current.since : performance.now() }; };
  return { currentProof, report, proof };
}

/** Breaks spans at `width` cells, keeping every character (whitespace included) in order. A row ends after a word where it can, and only
 * after a single space: a short row stands for exactly one space, a longer run of spaces is never hidden at its end. */
function hardWrapSpans(spans: readonly Span[], width: number): Span[][] {
  const limit = Math.max(1, width), rows: Span[][] = [];
  let start = 0, offset = 0, used = 0, breakAt = 0, afterBreak = 0;
  const text = plainText(spans);
  for (const cluster of graphemes(text)) {
    const size = cells(cluster);
    // What is left after a break at a word may still be too wide for a wide character: it is broken again, before that character.
    while (used + size > limit && offset > start) {
      const end = breakAt > start ? breakAt : offset;
      rows.push(sliceSpans(spans, start, end)); used = end === breakAt ? afterBreak : 0; start = end;
    }
    offset += cluster.length; used += size; afterBreak += size;
    if (cluster === ' ' && text[offset] !== ' ' && text[offset - 2] !== ' ') { breakAt = offset; afterBreak = 0; }
  }
  rows.push(sliceSpans(spans, start, offset));
  return rows;
}

/** Scrolling and highlight keys: they never decide anything, so a read made only of them may pass a decision window's burst rule. */
function navigationKey(key: Key): boolean {
  return !key.ctrl && !key.meta && !key.shift && (key.pageUp || key.pageDown || key.home || key.end || key.upArrow || key.downArrow);
}

/** Printable text, including spaces; control chords and terminal key sequences are never text. */
function printable(input: string, key: Key): boolean {
  return !key.ctrl && !key.meta && !key.escape && !key.tab && /[^\p{C}]/u.test(input);
}

/** Owner 109: a read that is exactly one printable character (never a paste, a multi-key or an ambiguous read). */
function loneKey(events: ReadonlyArray<readonly [string, Key]>): string | null {
  const [input, key] = events[0]!;
  return events.length === 1 && printable(input, key) && [...input].length === 1 ? input : null;
}

// Choice-only windows retain ambiguous text until Enter or navigation. A lone early
// key can be retried after arming, but never identifies a new answer on its own.
function useCardText(burstText: boolean) {
  const typed = useRef(false), early = useRef<string | null>(null), [hint, setHint] = useState<'early' | 'text' | 'unchosen' | null>(null);
  const set = (value: boolean, unchosen = false) => { early.current = null; typed.current = value; setHint(value ? 'text' : unchosen ? 'unchosen' : null); };
  useEffect(() => { if (burstText) set(false); }, [burstText]);
  return { typed, early, hint, set, remember: (input: string) => { early.current = input; setHint('early'); },
    /** Drops the "nothing was chosen" note once it is stale; text and a remembered key stay. */
    settle: () => { if (!typed.current && early.current === null) setHint(null); } };
}

/** Frame rows around the body: two border rows, the title row and the key-hint row. */
const FRAME_ROWS = 4;
/** Border and inner padding columns on each side together. */
const FRAME_COLUMNS = 4;
/** Rows a window leaves for the rest of the live area: the live answer line, banner, status strip, the framed composer and its hint line. */
export const WINDOW_RESERVED_ROWS = 8;
/** The smallest body a window keeps on a tiny terminal (it then scrolls a row at a time). */
const MIN_BODY_ROWS = 3;
/** Below this inner width labels go on their own row instead of a column (a 40-column terminal). */
const LABEL_COLUMN_MIN_WIDTH = 48;
const FALLBACK_COLUMNS = 80, FALLBACK_ROWS = 24;
/** How long the copy result stays in the title row's status area. */
const COPIED_MS = 4_000;

/** Lays out body lines into display rows of at most `width` cells: labelled rows align their values in one column. */
export function layoutWindowLines(lines: readonly WindowLine[], width: number): Span[][] {
  return layoutWindowRows(lines, width).rows;
}

/** `layoutWindowLines` plus `starts[i]`: the first display row of body line `i` (a window keeps a revealed line in view). */
function layoutWindowRows(lines: readonly WindowLine[], width: number): Readonly<{ rows: Span[][]; starts: readonly number[] }> {
  const labels = lines.filter(line => line.label && line.label.length).map(line => spanCells(line.label!));
  const column = labels.length ? Math.max(...labels) + 1 : 0;
  const inline = width >= LABEL_COLUMN_MIN_WIDTH && column <= Math.floor(width / 3);
  const rows: Span[][] = [], starts: number[] = [];
  for (const line of lines) {
    starts.push(rows.length);
    const wrap = line.exact ? hardWrapSpans : wrapSpans;
    if (!line.label || !line.label.length) { rows.push(...(line.spans.length ? wrap(line.spans, width) : [[]])); continue; }
    if (!inline) {
      if (plainText(line.label)) rows.push(...wrapSpans(line.label, width));
      rows.push(...wrap(line.spans, Math.max(1, width - 2)).map(row => [span('  '), ...row]));
      continue;
    }
    const wrapped = wrap(line.spans, Math.max(1, width - column));
    wrapped.forEach((row, index) => rows.push([...(index === 0 ? padSpans(line.label!, column) : [span(' '.repeat(column))]), ...row]));
  }
  return { rows, starts };
}

interface WindowProps {
  /** A settings window may bound its width even on a wide terminal. */
  readonly maxColumns?: number;
  /** Observation frames register no input owner; the composer keeps the keyboard. */
  readonly interactive?: boolean;
  /** Its content is still being read: drawn, but the composer keeps the keyboard (its Esc ends the command) until this turns false. */
  readonly loading?: boolean;
  readonly title: readonly Span[];
  /** Right side of the title row (a countdown, a count); shortened before the title is. */
  readonly status?: readonly Span[];
  readonly body?: readonly WindowLine[];
  /** Content under the body with the same column limit as the body; footerRows reserves its height. */
  readonly footer?: (focused: boolean, contentColumns: number, atEnd: boolean) => ReactNode;
  readonly footerRows?: number;
  /** Visible labels of a custom option footer; entries must never be included. Shared pickers register their own labels. */
  readonly copyOptions?: readonly string[];
  readonly hints: string;
  /** A short decision explanation kept in view as the body scrolls. */
  readonly notice?: string | undefined;
  /** Identity of the current question and selection. Only a matching output frame can enable Yes. */
  readonly consent?: Readonly<{ subject: object; resize: string }> | undefined;
  /** Rendered option identity, independent of status ticks. */
  readonly selection?: string | number;
  /** Every choice only navigates or edits a draft. Keep quiet opening and typed-text rejection. */
  readonly navigationOnly?: boolean;
  /** Non-committing shortcuts (including the selected refusal on Enter). */
  readonly nonCommit?: (input: string, key: Key) => boolean;
  /** Keys that give an approving answer; before the end is shown such a key only shows it. `null`: this step takes none. Default: a `y` or Enter
   * that is not a refusal. */
  readonly answers?: ((input: string, key: Key) => boolean) | null;
  readonly scrollHint?: string | undefined;
  /** The keys that answer, in one row: takes the place of `hints` where the whole hint line would leave the body too few rows. */
  readonly briefHints?: string | undefined;
  /** B7 F6: `{total}`, `{rows}`: said in place of the body when at most one of its rows fits (a short terminal), naming the height the card
   * needs and what still works. `null`: a card whose step waits for no answer (its rows may tell an outcome): they always show, one at a time if need be. */
  readonly cramped?: string | null | undefined;
  /** Said in place of a card that does not fit at all, when its keys do not do what the usual line says. */
  readonly resizeText?: string | undefined;
  /** `{from}`, `{to}`, `{total}`: shown when the body does not fit. */
  readonly position: string;
  readonly priority?: number;
  /** Return true to consume. Bursts are text only. An unseen card cannot record a refusal. */
  readonly onInput?: (input: string, key: Key, meta?: Readonly<{ burst: boolean; atEnd?: boolean; decisionVisible?: boolean; unseen?: boolean }>) => boolean | void;
  /** Pasted text while this decision window holds the keyboard (never a decision; the owner may take it as text). */
  readonly onPaste?: (text: string) => void;
  /** A new question in the same frame re-arms, retaining text swallowed while the last answer was being applied. */
  readonly inputRevision?: number;
  /** Printable shortcuts offered by this card. Other text belongs to the Workline. */
  readonly letterKeys?: string;
  /** A cramped delivery can be closed without recording a No. */
  readonly onUnseenDismiss?: () => void;
  /** A decision window that takes plain text from a multi-event read right now (an open reason field); without it such a read is dropped
   * whole. Fail closed: a read of unknown shape never reaches a decision owner. */
  readonly burstText?: boolean;
  /** Escape when the owner did not handle it: the window closes and the keyboard returns to the layer below. */
  readonly onClose?: () => void;
  /** A body line kept in view (the selected row of a list inside the body); the body scrolls to it when it changes. */
  readonly reveal?: number;
  /** An input owner is a decision by default. Only navigation, reading and text editors opt out of quiet arming.
   * An editor or list with a committing selection still requires the drawn selection before submission. */
  readonly decision?: boolean;
  /** B5 F10: a window that only shows a result (its keys just close it); default: no choices, no decision, no keys of its own. */
  readonly readOnly?: boolean;
  /** A text to read whole before a choice does not fit the usual half of the screen: the window takes a decision's room while it holds the keyboard. */
  readonly tall?: boolean;
  /** Told when this window starts or stops owning the keyboard (a question arms from that moment). */
  readonly onFocusChange?: (focused: boolean) => void;
}

/**
 * A bounded modal window in the live area (owner 2026-10-07): frame, title left and status right, a body capped to the terminal's rows
 * that scrolls by keyboard, a key-hint row, widths measured in display cells. It owns input only while it is the top layer.
 */
export function Window({ title, status = [], body = [], footer, footerRows = 0, hints, notice, consent, selection, navigationOnly, nonCommit, answers = (input, key) => !nonCommit?.(input, key) && (key.return || decisionKey(input, key) === 'yes'), scrollHint: suppliedHint, position, priority = WINDOW_PRIORITY.window, onInput, onClose, reveal, interactive: listens = true, loading = false, maxColumns, readOnly: readOnlyGiven, decision = !!onInput && !readOnlyGiven, cramped, briefHints,
  onFocusChange, onPaste, inputRevision, letterKeys, onUnseenDismiss, burstText = false, copyOptions = [], resizeText, tall = false }: WindowProps) {
  const interactive = listens && !loading;
  personAsked(); // every terminal card and list is this Window: whatever was selected for it is closed before these rows are visible
  const palette = useWorklinePalette(), glyphs = useRenderGlyphs(), size = useTerminalSize();
  const columns = Math.min(size.columns || FALLBACK_COLUMNS, maxColumns ?? Number.MAX_SAFE_INTEGER), terminalRows = size.rows || FALLBACK_ROWS;
  const instanceId = useId(), id = useContext(WindowLayerIdContext) ?? instanceId;
  // B5 F10: no choices, no decision, no keys of its own: a read-only window waits behind the composer until Ctrl+O.
  const readOnly = readOnlyGiven ?? (!footer && !decision && priority < WINDOW_PRIORITY.approval && !onInput);
  // A window that says how tall the terminal must be is a card: it takes a decision's room, whatever its priority.
  const card = tall || cramped !== undefined && decision && !readOnly;
  const focused = useWindowLayer(id, interactive, priority, readOnly, decision && !readOnly, card, decision && !!letterKeys && !burstText), reserve = useWindowReserve(), decisionReserve = useDecisionReserve(), answering = useAnsweringWindow();
  /** Rows left free around this window on a terminal `at` rows tall, while it holds the keyboard (a decision may take more) or not. */
  const reservedAt = (at: number, held: boolean) => held && (card || priority >= WINDOW_PRIORITY.approval) && decisionReserve ? decisionReserve(at) : reserve ?? WINDOW_RESERVED_ROWS;
  const acceptsInput = useWindowLayerGuard(id);
  // Card copy (card-copy.ts): Ctrl+Y sends the drawn, redacted title, body and option labels; it never reaches the owner, decides or touches the arming.
  const optionLabels = useRef(new Map<string, readonly string[]>());
  const copy = useContext(CardCopyContext), known = useHumanTextSecrets(), [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { if (copied === null) return undefined; const timer = setTimeout(() => setCopied(null), COPIED_MS); return () => clearTimeout(timer); }, [copied]);
  const owner = useFocusOwner(), queue = useDecisionQueue(id, priority);
  useEffect(() => { onFocusChange?.(focused); }, [focused, onFocusChange]);
  // Arm only the visible input owner. Earlier keys cannot answer it.
  const guarded = decision || priority >= WINDOW_PRIORITY.approval, queuedOpening = useContext(QueuedListOpeningContext), queuedList = queuedOpening && !guarded;
  // A queued catalog entering its decision stage must arm anew, even though it already owned the keyboard.
  const arming = useQuietArming(focused && (guarded || queuedList) && !queue.hidden, useContext(DecisionArmContext), queuedOpening ? `${guarded}:${inputRevision}` : inputRevision);
  const acceptsListInput = () => {
    if (!acceptsInput()) return false;
    if (queuedList && !arming.armed()) { arming.touch(); return false; }
    return true;
  };
  // Keep the legacy text guard for ambiguous reads and windows without a composer.
  const typing = useCardText(burstText);
  useEffect(typing.settle, [arming.shown, focused, inputRevision]);
  // A window that stops being a decision (a list leaving its confirm stage) forgets typed text: its next confirm stage starts clean and arms anew.
  useEffect(() => { if (!guarded) typing.set(false); }, [guarded]);
  // I-1: the slash command's one-time note sits in this window's status area while it is the focused (non-approval) window; closing it consumes the note.
  // A watch frame never takes focus (760c906e) but keeps its command's note until it closes, so it shows (and then consumes) the note too.
  const note = useWindowNote(), noteText = note && !loading && (focused || owner.top === id || !interactive) && priority !== WINDOW_PRIORITY.approval ? note.text : null;
  useEffect(() => { if (noteText === null || !note) return undefined; return () => note.consume(); }, [noteText, note]);
  // TERMINAL-SABIT R2: a decision card that appeared on its own waits behind the focused composer; its keys do nothing until Ctrl+O, so it says so.
  const decideHint = useContext(WindowDecideHintContext);
  const readHint = useContext(WindowReadHintContext), behindComposer = interactive && owner.composerWindows && owner.top === id && owner.composing;
  const waitingText = decision && decideHint && behindComposer ? decideHint : readOnly && readHint && behindComposer ? readHint : null;
  const width = Math.max(1, columns - FRAME_COLUMNS);
  const { rows, starts } = layoutWindowRows(body, width);
  const links = new Array<string | undefined>(rows.length).fill(undefined), rowLines = new Array<Readonly<{ line: number; exact: boolean; labelled: boolean }>>(rows.length);
  let decisionStart: number | undefined, decisionEnd = 0;
  body.forEach((line, index) => { const end = starts[index + 1] ?? rows.length;
    if (line.decisionLine) { decisionStart ??= starts[index]; decisionEnd = end; }
    if (line.link) links.fill(line.link, starts[index], end);
    rowLines.fill({ line: index, exact: line.exact === true, labelled: Boolean(line.label?.length) }, starts[index], end); });
  // Show shortcuts only when they count. Ctrl+O restores a card behind the composer.
  const armLabels = useContext(DecisionArmLabelsContext), behind = owner.top === id && owner.composing;
  const protectedInput = !navigationOnly && (guarded || selection !== undefined);
  const scrollHint = suppliedHint ?? (protectedInput && decisionStart === undefined ? armLabels.scroll : undefined);
  const keyHints = copy && interactive ? `${hints} · ${copy.labels.hint}` : hints;
  const armedHints = burstText || typing.hint === null ? keyHints : typing.hint === 'early' ? armLabels.ignored : typing.hint === 'text' ? armLabels.typedText : `${armLabels.unchosen} ${keyHints}`;
  // F-W4: a read-only window waiting behind the composer shows only its read hint: its own keys (Enter/Esc close) do not count until Ctrl+O.
  const hintText = readOnly && behindComposer ? '' : queuedList && interactive && !arming.shown ? armLabels.arming : !guarded || !interactive ? keyHints : behind ? '' : arming.shown ? armedHints : armLabels.arming;
  // Key hints wrap on a narrow terminal instead of losing their last keys.
  const noticeRows = notice ? wrapCells(notice, width) : [];
  const baseHints = [...noticeRows, ...wrapCells(hintText, width)];
  const minimum = reserve === undefined ? MIN_BODY_ROWS : 1;
  const roomAt = (at: number, held: boolean) => at - reservedAt(at, held) - FRAME_ROWS - footerRows - (noteText === null ? 0 : 1);
  const bodyRoom = roomAt(terminalRows, focused) - (waitingText === null ? 0 : 1), counter = position ? 1 : 0;
  const wholeHints = scrollHint && hintText === keyHints && rows.length > Math.max(protectedInput ? 1 : minimum, bodyRoom - baseHints.length + 1)
    ? [...noticeRows, ...wrapCells(`${scrollHint} · ${hintText}`, width)] : baseHints;
  // A short terminal: the hint line gives its rows to the card's text first, and never takes as many rows as the text. The notice (why Yes is off) always stays whole.
  const keysShown = hintText === keyHints, textRows = bodyRoom - wholeHints.length + 1;
  const hintRows = cramped !== undefined && rows.length > textRows && textRows - counter < Math.max(decisionEnd - (decisionStart ?? 0), keysShown ? Math.max(MIN_BODY_ROWS, wholeHints.length + 1) : 2)
    ? [...noticeRows, truncateEnd(keysShown ? briefHints ?? hints : hintText, width, glyphs.ellipsis)]
    // Any other window whose text a choice depends on: wrapped key hints never take the rows that text needs.
    : cramped === undefined && protectedInput && wholeHints.length > noticeRows.length + 1 && textRows < Math.min(rows.length, MIN_BODY_ROWS)
      ? [...noticeRows, truncateEnd(scrollHint && keysShown ? `${scrollHint} · ${hints}` : hintText, width, glyphs.ellipsis)] : wholeHints;
  const available = bodyRoom - hintRows.length + 1;
  const room = Math.max(protectedInput ? 1 : minimum, available);
  // A window with no counter words (a picker body no key pages) gives the counter's row to the body.
  const overflow = rows.length > room, visible = overflow ? Math.max(1, room - counter) : rows.length;
  // B7 F6 (a 12-row terminal showed "rows 1–1 of 30" and nothing readable): one row of a longer card is not a card; it says so instead.
  const tooShort = typeof cramped === 'string' && overflow && visible < 2;
  // The smallest terminal on which this card, holding the keyboard, shows two rows of its text and its whole choice (or all of it); every reserve leaves a taller
  // terminal more room, so the search ends.
  let enoughRows = terminalRows;
  if (typeof cramped === 'string') while (roomAt(enoughRows, true) - noticeRows.length < Math.min(rows.length, Math.max(2, decisionEnd - (decisionStart ?? 0)) + counter)) enoughRows++;
  const crampedText = typeof cramped !== 'string' || enoughRows === terminalRows ? null : fillTemplate(cramped, { total: rows.length, rows: enoughRows });
  const [offset, setOffset] = useState(0);
  // An approving key pressed before the end was shown: it brought the next page into view and answered nothing.
  const [revealed, setRevealed] = useState(false), [quick, setQuick] = useState(false);
  useEffect(() => { setOffset(0); setRevealed(false); setQuick(false); }, [inputRevision]);
  // Follow the choice and its refusal on change. Manual paging can still move away and disables consent.
  useEffect(() => {
    if (decisionStart !== undefined) setOffset(clampScroll(decisionStart, rows.length, visible));
  }, [decisionStart, decisionEnd, inputRevision, visible, rows.length]);
  const revealRow = reveal === undefined ? undefined : starts[reveal];
  // Keep the revealed line in view: scroll only as far as needed, so the person's own paging stays where it was otherwise.
  useEffect(() => {
    if (revealRow === undefined) return;
    setOffset(value => revealRow < value ? revealRow : revealRow >= value + visible ? revealRow - visible + 1 : value);
  }, [revealRow, visible]);
  const first = clampScroll(offset, rows.length, visible), atEnd = !tooShort && first + visible >= rows.length;
  const decisionVisible = !tooShort && decisionStart !== undefined && first <= decisionStart && first + visible >= decisionEnd;
  const resize = protectedInput && (available < (overflow && position ? 2 : Number(rows.length > 0)) || (decisionStart !== undefined && decisionEnd - decisionStart > visible));
  const unread = protectedInput && answers !== null && !resize && !tooShort && !(decisionStart === undefined ? atEnd : decisionVisible);
  // Said only while a yes still counts here: a step after the answer (running, done, failed) never asks for it again.
  const asked = revealed && !unread && protectedInput && answers !== null;
  const lock = unread || tooShort ? armLabels.locked ?? '' : null, shownWords = decisionStart === undefined ? armLabels.revealed : armLabels.choice;
  const content = protectedInput ? JSON.stringify([plainText(title), notice, copyOptions, rows.map((row, index) => body[rowLines[index]!.line]?.countdownUntil ?? plainText(row))]) : '';
  const { currentProof, report, proof } = useDrawnDecision({ content, selection, subject: consent?.subject, revision: inputRevision,
    size, first, visible, start: decisionStart, end: decisionEnd, hidden: queue.hidden || resize, focused, armed: arming.shown });
  const repeats = useRepeatGuard(arming.shown && guarded ? `question:${inputRevision}` : null, proof);
  const message = useContext(CardMessageContext);
  const writing = message && guarded && letterKeys && !burstText && !typing.typed.current ? message : null;
  const letter = useCardLetter(proof, Boolean(writing));
  const selectedHint = unread || tooShort || resize ? hintText : letter.selected.toLowerCase() === 'y' ? armLabels.selectedYes : letter.selected.toLowerCase() === 'n' ? armLabels.selectedNo
    : fillTemplate(armLabels.selectedKey ?? '{key}', { key: letter.selected });
  const lastRequired = (decisionStart === undefined ? rows.length : decisionEnd) - 1;
  const mark = protectedInput && !resize && (decisionStart === undefined ? atEnd : decisionVisible) ? report : undefined;
  const snapshot = { proof, unread, unreadable: tooShort || resize, answers, decisionStart, total: rows.length, first, visible, atEnd, decisionVisible, currentProof, resize, protectedInput, nonCommit, onInput, onClose, onUnseenDismiss, onPaste, inputRevision, burstText, title, body, copy, copyOptions };
  const latest = useRef(snapshot); latest.current = snapshot;
  const copyCard = () => {
    typing.settle();
    const { copy: writer, title: shownTitle, body: shownBody } = latest.current;
    if (!writer) return;
    const text = humanRecordText(cardCopyText(shownTitle, shownBody, [...latest.current.copyOptions, ...[...optionLabels.current.values()].flat()]), known), result = writer.write(text);
    setCopied(result.ok ? fillTemplate(writer.labels.sent, { count: [...text].length })
      : result.reason === 'too-large' ? fillTemplate(writer.labels.tooLarge, { bytes: result.bytes, max: writer.maxBytes }) : writer.labels.unavailable);
  };
  const copyKey = (input: string, key: Key) => latest.current.copy !== null && interactive && isCardCopyKey(input, key);
  // Full window (the mouse is captured, so the terminal's own selection is Shift+drag): a left-button drag over the card's body rows selects
  // their drawn text and the release copies it through the same writer as Ctrl+Y (the transcript's click-and-drag, Claude Code fullscreen).
  // Only body rows are selectable (never the entry or the option rows); a pointer event is never a key, so it cannot answer or re-arm a card.
  const pointer = useContext(PointerContext), frame = useRef<DOMElement | null>(null);
  const [picked, setPickedState] = useState<CardSelection | null>(null), pickedRef = useRef(picked);
  const setPicked = (next: CardSelection | null) => { pickedRef.current = next; setPickedState(next); };
  const geometry = useRef({ first: 0, visible: 0, above: 0, hidden: false, rows: [] as string[], rowLines });
  useEffect(() => pointer?.pointer.subscribe(event => {
    const shape = geometry.current, box = screenBox(frame.current), current = pickedRef.current;
    if (shape.hidden || !box || shape.visible === 0) return;
    const index = event.row - box.top - shape.above, cell = event.column - box.left - FRAME_COLUMNS / 2;
    if (event.kind === 'press') {
      const inside = index >= 0 && index < shape.visible && event.column >= box.left && event.column < box.left + box.width;
      setPicked(inside ? { anchor: { row: shape.first + index, cell: Math.max(0, cell) }, focus: { row: shape.first + index, cell: Math.max(0, cell) }, dragging: true } : null);
      return;
    }
    if (!current?.dragging) return;
    const at = { row: shape.first + Math.min(shape.visible - 1, Math.max(0, index)), cell: index < 0 ? 0 : index >= shape.visible ? Number.MAX_SAFE_INTEGER : Math.max(0, cell) };
    if (event.kind === 'drag') { setPicked({ ...current, focus: at }); return; }
    const done = { ...current, focus: at, dragging: false };
    if (done.anchor.row === at.row && done.anchor.cell === at.cell) { setPicked(null); return; }
    setPicked(done);
    const writer = latest.current.copy, text = humanRecordText(cardSelectionText(shape.rows, shape.rowLines, done), known);
    if (!writer || !text.trim()) return;
    const result = writer.write(text);
    setCopied(result.ok ? fillTemplate(writer.labels.sent, { count: [...text].length })
      : result.reason === 'too-large' ? fillTemplate(writer.labels.tooLarge, { bytes: result.bytes, max: writer.maxBytes }) : writer.labels.unavailable);
  }), [pointer, known]);
  // Guard Enter even on a refusal or a setup choice that only edits a draft.
  const answerKey = (input: string, key: Key, approvalOnly = false) => !latest.current.burstText && latest.current.answers !== null
    && ((!approvalOnly && key.return) || latest.current.answers(input, key));
  const approving = (input: string, key: Key) => latest.current.protectedInput && answerKey(input, key, true);
  const deliver = (input: string, key: Key, readProof: object | null = null, repeated = false) => {
    const current = latest.current;
    setQuick(false);
    if (current.resize && !guarded && key.escape) { current.onClose?.(); return; }
    if (guarded && !current.burstText) {
      if (typing.early.current !== null && printable(input, key)) {
        if (input !== typing.early.current) { typing.set(true); return; }
        typing.set(false);
      }
      if (typing.typed.current && printable(input, key)) return;
      if ((typing.typed.current || typing.early.current !== null) && key.return && !key.ctrl && !key.meta && !key.shift) { typing.set(false, true); return; }
      if (navigationKey(key) || !key.ctrl && !key.meta && !key.shift && (key.leftArrow || key.rightArrow)) typing.set(false);
    }
    // A positive key pages unread content. A later, separate press can answer.
    if (approving(input, key)) {
      if (current.unreadable) { typing.settle(); return; } // the card already says how tall the window must be; waiting would not help
      if (current.unread) { typing.settle(); repeats.took(); setRevealed(true); setOffset(current.decisionStart ?? clampScroll(current.first + current.visible, current.total, current.visible)); return; }
    }
    if (guarded && repeated && answerKey(input, key)) { typing.settle(); setQuick(true); return; }
    const confirmed = readProof !== null && readProof === current.currentProof();
    const cancel = key.escape || key.ctrl && (input === 'c' || input === 'd');
    const navigate = navigationKey(key) || key.leftArrow || key.rightArrow || key.tab;
    if (current.protectedInput && !confirmed && !current.burstText && !cancel && !navigate
      && !(current.nonCommit?.(input, key) ?? (!key.ctrl && !key.meta && input.toLowerCase() === 'n'))) {
      if (approving(input, key)) setQuick(guarded); // pressed before its line had been on screen long enough
      // Only a card's own text counts: a letter for a list's filter is not carried onto the card that list opens.
      if (guarded && printable(input, key) && !/^[ynsa1-9]$/iu.test(input)) typing.set(true);
      return;
    }
    if (guarded && answerKey(input, key)) repeats.took();
    if (current.onInput?.(input, key, { burst: false, atEnd: confirmed && current.atEnd, decisionVisible: confirmed && current.decisionVisible, unseen: current.unreadable }) === true) { typing.settle(); return; }
    if (guarded && !current.burstText && printable(input, key)) typing.set(true);
    const scroll = scrollKeyOf(key);
    if (scroll) { setRevealed(false); setOffset(value => scrollBy(clampScroll(value, current.total, current.visible), scroll, current.total, current.visible)); return; }
    if (key.escape && current.onClose) current.onClose();
  };
  // Ink can split a single read into several events. Only a lone event may answer.
  const burst = useRef<{ choice: ReturnType<typeof letter.take>; events: Array<readonly [string, Key]>; repeated: boolean; owned: boolean; proof: object | null; revision: number | undefined } | null>(null);
  const flush = () => {
    const read = burst.current; burst.current = null;
    if (!read) return;
    // Owner 109: only the one unambiguous printable key of a whole unarmed period is remembered; any other swallowed text is typed text.
    const ignoredText = (unarmed = false) => {
      if (!read.owned || !acceptsInput() || latest.current.burstText || !read.events.some(([input, key]) => printable(input, key))) return;
      const lone = unarmed && !typing.typed.current && typing.early.current === null ? loneKey(read.events) : null;
      if (lone === null) typing.set(true); else typing.remember(lone);
    };
    // A read of copy keys only copies and leaves the arming as it was; mixed with other keys it is one more event of a burst (never decides).
    if (read.events.every(([input, key]) => copyKey(input, key))) { if (read.owned && acceptsInput()) copyCard(); return; }
    if (read.revision !== latest.current.inputRevision) { ignoredText(true); arming.restart(); return; }
    if (writing && read.owned && acceptsInput() && read.events.length) {
      const [, key] = read.events[0]!, one = read.events.length === 1;
      const prior = read.choice;
      if (prior && one && key.return) { if (!read.repeated) prior.accept(); return; }
      if (prior && one && key.escape) return;
      if (read.events.every(([text, pressed]) => printable(text, pressed) && !/\p{Cc}/u.test(text))) {
        const text = read.events.map(([value]) => value).join('');
        const shortcut = text.length === 1 && letterKeys?.includes(text.toLowerCase());
        if (/^([yn])\1+$/iu.test(text)) { ignoredText(); arming.restart(); return; }
        const early = typing.early.current;
        if (early && early !== text) { typing.set(false); writing(early + text); return; }
        if (!arming.armed() && shortcut) { ignoredText(true); arming.touch(); return; }
        if (early) typing.set(false);
        if (prior?.text.toLowerCase() === text.toLowerCase() || key.eventType === 'repeat' || read.repeated && shortcut) {
          repeats.held(); arming.restart(); setQuick(true); return;
        }
        if (prior || !shortcut) { typing.set(false); writing((prior?.text ?? '') + text); return; }
        if (arming.armed()) {
          const page = latest.current.unread && approving(text, key);
          const refresh = text === 'r' && latest.current.nonCommit?.(text, key);
          if (!read.proof && !latest.current.unread && !refresh && !latest.current.unreadable) { typing.remember(text); setQuick(true); return; }
          const atPress = proof;
          letter.select(text, repeats.carriedWait(), () => {
            const now = latest.current;
            if (!acceptsInput() || !arming.armed() || atPress !== now.proof) return;
            if (now.unreadable) { if (text.toLowerCase() === 'n') now.onUnseenDismiss?.(); return; }
            if (page ? now.unread : refresh || read.proof !== null && read.proof === now.currentProof()) deliver(text, key, read.proof);
          });
          return;
        }
      }
    }
    if (latest.current.resize && read.owned && acceptsInput() && read.events.length === 1) {
      const [input, key] = read.events[0]!;
      if (key.escape || (!key.ctrl && !key.meta && input.toLowerCase() === 'n' && (latest.current.nonCommit?.(input, key) ?? true))) {
        if (latest.current.onInput?.(input, key, { burst: false, unseen: true }) !== true) latest.current.onClose?.(); return;
      }
    }
    if (!read.owned || !acceptsInput() || !arming.armed()) { ignoredText(true); arming.touch(); return; }
    if (read.events.length === 1) {
      const [input, key] = read.events[0]!;
      if (!read.repeated && answerKey(input, key) && (read.proof || !approving(input, key)) && repeats.defer(() => {
        if (acceptsInput() && arming.armed() && read.proof === latest.current.currentProof() && answerKey(input, key)) deliver(input, key, read.proof);
      })) return;
      deliver(input, key, read.proof, read.repeated); return;
    }
    // A read of navigation keys only (held PgDn, a coalesced run of arrows) moves the view or the highlight and never decides: delivered.
    if (read.events.every(([, key]) => navigationKey(key))) { for (const [input, key] of read.events) deliver(input, key); return; }
    // Several events in one read: only an owner taking plain text right now gets them (as text), and the first one it does not take ends
    // the read and re-arms; any other owner never sees such a read (security review 2026-10-18, fail-open burst handling).
    if (!latest.current.burstText) { ignoredText(); arming.restart(); return; }
    for (const [input, key] of read.events) if (latest.current.onInput?.(input, key, { burst: true }) !== true) { ignoredText(); arming.restart(); return; }
  };
  const begin = () => {
    if (!burst.current) {
      burst.current = { choice: letter.take(), events: [], repeated: false, owned: true, proof: latest.current.currentProof(), revision: latest.current.inputRevision };
      setImmediate(flush);
    }
    return burst.current;
  };
  useInput((input, key) => {
    const repeated = repeats.pressed(input, key);
    if (queuedList && !acceptsListInput()) return;
    // S5: adding a line never answers any window's choice or confirmation. Shift+Enter is a new line too (Astra 3134: an owner that takes
    // every Return would otherwise answer on it after typed text, which only a plain Enter ends).
    if (key.return && (key.ctrl || key.meta || key.shift)) { if (guarded) begin().owned = false; return; }
    // Any key clears a finished mouse selection (the key itself still goes on as usual).
    if (pickedRef.current && !pickedRef.current.dragging) setPicked(null);
    // A focus switch inside a read taints the whole read (it is dropped), whichever order the events came in.
    if (key.ctrl && input === 'o') { if (guarded) begin().owned = false; return; }
    if (!guarded) { if (acceptsInput()) { if (copyKey(input, key)) copyCard(); else deliver(input, key, latest.current.currentProof(), repeated); } return; }
    const read = begin();
    read.events.push([input, key]); read.repeated = repeated;
    if (!acceptsInput()) read.owned = false;
  }, { isActive: focused });
  // Keep paste capture active through focus changes. No paste is an answer.
  usePaste(text => {
    letter.take(); repeats.cancel(); if (burst.current) burst.current.owned = false;
    if (queuedList && !acceptsListInput()) return;
    if (!acceptsInput()) return;
    // An entry window takes a paste only while it holds the keyboard (owner F2-18, Astra 3052 R1); a decision card never decides on one.
    if (!guarded) { latest.current.onPaste?.(text); return; }
    if (!arming.armed()) { if (text.length && !latest.current.burstText) typing.set(true); arming.touch(); return; }
    if (!latest.current.onPaste && text.length) typing.set(true);
    if (latest.current.onPaste) latest.current.onPaste(text); else arming.restart();
  }, { isActive: focused && (guarded || onPaste !== undefined) });
  // Body rows start under the top border, the title row and the note row.
  geometry.current = { first, visible, above: 2 + (noteText === null ? 0 : 1), hidden: queue.hidden || tooShort || (answering !== null && answering !== id), rows: rows.map(row => plainText(row)), rowLines };
  // A decision waiting behind the shown one draws nothing (its layer and keys stay registered); the shown one says "1/3".
  // So does any other window beside one that takes answers: that one is drawn alone (window-stack.tsx useAnsweringWindow).
  if (queue.hidden || (answering !== null && answering !== id)) return null;
  if (resize) return <Text {...palette.warning}>{crampedText ?? consent?.resize ?? resizeText ?? armLabels.resize ?? '↕ Esc'}</Text>;
  const statusWords = copied ?? plainText(status), counted = queue.total > 1 ? `${queue.position}/${queue.total} ${statusWords}`.trim() : statusWords;
  const statusText = truncateEnd(counted, Math.max(0, Math.floor(width / 2)), glyphs.ellipsis);
  const titleRoom = Math.max(1, width - (statusText ? cells(statusText) + 1 : 0));
  const titleText = plainText(title), titleFits = cells(titleText) <= titleRoom;
  return (
    <Box ref={frame} flexDirection="column" {...(maxColumns === undefined ? {} : { width: columns })} borderStyle={glyphs.ascii ? 'classic' : 'round'} {...(palette.windowBorder.color ? { borderColor: palette.windowBorder.color } : {})} paddingX={1} flexShrink={0}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text {...(focused ? palette.windowTitle : palette.muted)} wrap="truncate">{titleFits ? <SpanText spans={title} /> : truncateEnd(titleText, titleRoom, glyphs.ellipsis)}</Text>
        {statusText ? <Text {...palette.muted} wrap="truncate">{statusText}</Text> : null}
      </Box>
      {noteText === null ? null : <Text {...palette.warning} wrap="truncate-end">{`! ${noteText}`}</Text>}
      {/* B7 F6: the notice takes the rows of the body, the counter and the key hints; it wraps rather than lose its end. */}
      {tooShort && crampedText !== null ? <Text {...palette.warning} wrap="wrap">{crampedText}</Text> : null}
      {(tooShort ? [] : rows.slice(first, first + visible)).map((row, index) => {
        const at = first + index, logicalLine = rowLines[at]!.line;
        const ends = hyperlinkEnds(links[at]), range = picked ? cardRowRange(picked, at) : null;
        const text = <Text key={at} wrap="truncate">{ends?.open}{range ? highlightCells(plainText(row) || ' ', range.start, range.end, palette.selection)
          : row.length ? <SpanText spans={row} /> : ' '}{ends?.close}</Text>;
        const report = body[logicalLine]?.onDrawn;
        const onDrawn = at === lastRequired && mark ? (lines: readonly DrawnRow[]) => { mark(); report?.(lines); } : report;
        if (!onDrawn) return text;
        const precedingText = rows.slice(starts[logicalLine], at).map(plainText).join('');
        return <DrawnText key={at} text={plainText(row)} precedingText={precedingText} onDrawn={onDrawn}>{text}</DrawnText>;
      })}
      {overflow && position && !tooShort ? asked && shownWords ? <Text {...palette.warning} wrap="truncate">{shownWords}</Text>
        : <Text {...palette.muted} wrap="truncate">{`${fillTemplate(position, { from: first + 1, to: Math.min(rows.length, first + visible), total: rows.length })}${revealed && unread && armLabels.more ? ` · ${armLabels.more}` : lock && !footerRows ? ` · ${lock}` : ''}`}</Text> : null}
      {footer ? <WindowInputContext.Provider value={commit => (!commit || !protectedInput || currentProof() !== null) && (queuedList ? acceptsListInput() : acceptsInput())}><AnswerLockContext.Provider value={lock}><CardCopyOptionsContext.Provider value={optionLabels.current}>{footer(focused, width, atEnd)}</CardCopyOptionsContext.Provider></AnswerLockContext.Provider></WindowInputContext.Provider> : null}
      {waitingText === null ? null : <Text {...palette.accent} wrap="truncate-end">{waitingText}</Text>}
      {(tooShort && keysShown ? noticeRows : hintRows).map((hint, index) => {
        // In the first hint row's place, so nothing moves and the drawn decision stays as it was.
        const said = !tooShort && index === 0 && (letter.selected ? selectedHint ?? letter.selected : quick && (arming.shown ? armLabels.quick : armLabels.arming + ' · ' + armLabels.quick)), row = said ? truncateEnd(said, width, glyphs.ellipsis) : hint;
        const text = <Text key={`hint:${index}`} {...(said ? palette.warning : palette.muted)} wrap="truncate">{row}</Text>;
        return index === 0 && mark && !rows.length ? <DrawnText key="decision" text={row} onDrawn={mark}>{text}</DrawnText> : text;
      })}
    </Box>
  );
}

/** The frame's place on the screen (Ink lays boxes out relative to their parent): the sum of its own and every ancestor's offset. */
function screenBox(node: DOMElement | null): Readonly<{ top: number; left: number; width: number }> | null {
  if (!node?.yogaNode) return null;
  let top = 0, left = 0;
  for (let at: DOMElement | undefined = node; at; at = at.parentNode) { const layout = at.yogaNode?.getComputedLayout(); if (layout) { top += layout.top; left += layout.left; } }
  return { top, left, width: node.yogaNode.getComputedLayout().width };
}
