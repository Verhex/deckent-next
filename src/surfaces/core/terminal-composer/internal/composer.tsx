import { timingEnabled, startTiming, runWithTiming } from '#platform/index.js';
/**
 * Composer view: the single input owner of the workline. Keys go through the pure reducer; this component only
 * renders the draft and turns intents into the callbacks the workline owns (submit, cancel, exit).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Text, useInput, usePaste, useStdout } from 'ink';
import { slashMenuRow, useWorklinePalette, useStreamSize } from '#surfaces/core/terminal-kit-ink/index.js';
import { cleanText, mentionText, paletteCommand, type ComposerMentionPort, type PastePolicy } from './assist.js';
import { composerKey } from './keys.js';
import { COMPOSER_LIMITS, composerMenu, EMPTY_COMPOSER, exitArmed, reduceComposer, searchMatches, type ComposerHistoryEntry, type ComposerHistoryPort, type ComposerKey, type ComposerMenu } from './reducer.js';
import { caretRow, displayWidth, graphemes, layoutRows } from './text.js';

export interface ComposerLabels {
  /** Paste chip template with `{lines}`. */
  readonly pasteChip: string;
  readonly search: string;
  readonly exitArmed: string;
  /** Keyboard help: first line is the title, one shortcut per following line. */
  readonly shortcuts: string;
  /** The help's last row when not every line fits: `{from}`, `{to}`, `{total}` and the keys that scroll it. */
  readonly shortcutsMore?: string;
  /** Dim hint after the caret while the draft is empty; never part of the draft. */
  readonly placeholder?: string;
  /** Shown while a draft is put aside with Ctrl+S and the composer is empty (how to bring it back). */
  readonly stashed?: string;
  /** Owner S5: the placeholder while a running turn takes an added line — naming Ctrl+Enter once the terminal reported a key in the kitty
   * keyboard protocol, Alt+Enter (which works everywhere) before. */
  readonly steerPlaceholder?: Readonly<{ kitty: string; other: string }>;
  /** Slash description and argument texts by catalog key (`SlashCommand.descriptionKey` / `argumentKey`). */
  readonly slash: Readonly<Record<string, string>>;
}

export interface ComposerProps {
  readonly prompt: string;
  readonly labels: ComposerLabels;
  readonly busy: boolean;
  /** False while another component owns the keyboard (e.g. an open decision card); keys and pastes are then not consumed. */
  readonly active?: boolean;
  /** Immediate focus guard for keys arriving in the same chunk as a window focus switch. */
  readonly acceptsInput?: () => boolean;
  /** Separate printable key reads handed over by a decision card, before the next read. */
  readonly cardKeys?: { current: ((text: string) => void) | null } | undefined;
  /** Total visible rows, including the frame. The full draft remains editable behind this caret-following viewport. */
  readonly maxRows?: number | undefined;
  /** Total rows while the `/` or `@` menu or the `?` panel is open: a list the person opened may use the rows the conversation can spare. */
  readonly menuMaxRows?: number | undefined;
  /** `mentions`: the draft's `@path` tokens outside paste chips (attached by the owner through the service, never read here). */
  /** `entry`: the draft as typed (chips unexpanded), before `historyText`. */
  readonly onSubmit: (text: string, mentions: readonly string[], entry: ComposerHistoryEntry, typed?: boolean) => void;
  /** Owner S5: a running turn takes an added line now (Ctrl+Enter, Alt+Enter); `onSteer` gets it as `onSubmit` would. */
  readonly steer?: boolean;
  readonly onSteer?: (text: string, mentions: readonly string[], entry: ComposerHistoryEntry) => void;
  readonly onCancel: () => void;
  readonly onExit: () => void;
  /** Persistent history; load/append failures never block input (history is a convenience, not a submit precondition). */
  readonly history?: ComposerHistoryPort;
  /** What a submitted line is remembered as (in-memory recall and `history`); the owner strips what must never be kept (SLASH-WINDOWS I-1:
   *  a rich terminal keeps only `/command`, never a typed slash argument). The submitted text itself is unchanged. */
  readonly historyText?: (text: string) => string;
  /** A line sent for the person outside the composer (a new `seq` each time): kept in recall and `history` like a submitted one. */
  readonly remember?: Readonly<{ seq: number; entry: ComposerHistoryEntry }> | null;
  /** A sent line the owner gives back as the draft (a new `seq` each time), e.g. a message that waits for a model to be connected. */
  readonly restore?: Readonly<{ seq: number; entry: ComposerHistoryEntry }> | null;
  readonly mentions?: ComposerMentionPort;
  /** T3 (Alt+Up on an empty draft): the owner takes its last queued message out of the queue and returns it, or null when none is left. */
  readonly onWithdraw?: () => ComposerHistoryEntry | null;
  /** T4 (Ctrl+G): the owner opens the text in the person's editor; the edited text replaces the draft, null keeps it. One editor at a time. */
  readonly onEditor?: (text: string) => Promise<string | null>;
  /** Quiet time after the last key before `mentions` is asked (default 60 ms); earlier lookups are aborted. */
  readonly mentionDelayMs?: number;
  /** 'marker' draws `|` before the caret for terminals where inverse video is suppressed (no colour tier). */
  readonly caret?: 'inverse' | 'marker';
  /** alpha.60 C: the draft as it now stands, after each change, and the time of an armed exit (a first idle Ctrl+C, else null): the launch shell
   *  hands both to the Workline's composer (`armedAt`), so Ctrl+C twice across the hand-over still quits. */
  readonly onDraft?: (entry: ComposerHistoryEntry) => void; readonly onArm?: (armedAt: number | null) => void; readonly armedAt?: number | null;
  readonly now?: () => number;
  readonly policy?: PastePolicy;
}

/** The menu's rows where the owner gives no height (a terminal without the fixed bar). */
const MENU_ROWS = 10;
const MENTION_DELAY_MS = 60;
const ignore = () => undefined;

function CaretRow({ text, at, marker }: { readonly text: string; readonly at: number; readonly marker: boolean }): ReactNode {
  const cluster = graphemes(text.slice(at))[0] ?? '';
  if (marker) return `${text.slice(0, at)}|${text.slice(at)}`;
  return <>{text.slice(0, at)}<Text inverse>{cluster || ' '}</Text>{text.slice(at + cluster.length)}</>;
}

function MenuRows({ menu, labels, limit = MENU_ROWS }: { readonly menu: ComposerMenu; readonly labels: ComposerLabels; readonly limit?: number }): ReactNode {
  const palette = useWorklinePalette();
  // The counter row belongs to the same height, so the list never grows or shrinks while it scrolls.
  const counted = menu.items.length > limit && limit > 1, shown = counted ? limit - 1 : limit;
  const first = Math.max(0, Math.min(menu.selected - shown + 1, menu.items.length - shown));
  const rows = menu.kind === 'slash'
    ? menu.items.map(command => slashMenuRow(paletteCommand(command), labels.slash))
    : menu.items.map(path => ({ name: mentionText(path), detail: '' }));
  const width = Math.max(...rows.map(row => displayWidth(row.name)));
  return (
    <Box flexDirection="column">
      {rows.slice(first, first + shown).map((row, index) => {
        const selected = first + index === menu.selected;
        return (
          <Text key={row.name} wrap="truncate">
            <Text {...(selected ? palette.accent : {})}>{`${selected ? '>' : ' '} ${row.name}${' '.repeat(width - displayWidth(row.name))}`}</Text>
            <Text {...palette.muted}>{row.detail ? `  ${row.detail}` : ''}</Text>
          </Text>
        );
      })}
      {counted ? <Text {...palette.muted}>{`  +${rows.length - shown}`}</Text> : null}
    </Box>
  );
}

function ShortcutRows({ title, lines, more }: { readonly title: string; readonly lines: readonly string[]; readonly more: string | null }): ReactNode {
  const palette = useWorklinePalette();
  return <>
    <Text wrap="truncate" {...palette.accent}>{title}</Text>
    {lines.map(line => <Text key={line} wrap="truncate" {...palette.muted}>{line}</Text>)}
    {more === null ? null : <Text wrap="truncate" {...palette.muted}>{more}</Text>}
  </>;
}

export function Composer(props: ComposerProps): ReactNode {
  const { prompt, labels } = props;
  const palette = useWorklinePalette();
  const { columns } = useStreamSize(useStdout().stdout);
  // The state lives in a ref as well: several keys in one input chunk must each see the previous key's result.
  const [initial] = useState(() => props.armedAt ? { ...EMPTY_COMPOSER, armedAt: props.armedAt } : EMPTY_COMPOSER);
  const current = useRef(initial);
  // Only successive individual keystrokes, from an empty draft. A paste (even one short line), recall or restore breaks the chain.
  const keyed = useRef('');
  const [state, setState] = useState(initial);
  const latest = useRef(props);
  latest.current = props;
  const lookup = useRef<AbortController | null>(null);
  const editing = useRef(false);
  const shortcutsLast = useRef(0);
  const lookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clock = () => (latest.current.now ?? Date.now)();

  const dispatch = useCallback((key: ComposerKey): void => {
    const enteredAt = timingEnabled ? performance.now() : undefined;
    const { busy, policy, onSubmit, onCancel, onExit, history, mentions, historyText, onWithdraw, onEditor, onSteer } = latest.current;
    const result = reduceComposer(current.current, key, { now: clock(), busy, pasteChip: latest.current.labels.pasteChip, ...(policy ? { policy } : {}),
      ...(onEditor ? { editor: true } : {}), ...(latest.current.steer && onSteer ? { steer: true } : {}), shortcutsLast: shortcutsLast.current });
    // Exit before any state update: a render scheduled beside unmount can keep the TTY referenced.
    if (result.intents.some(intent => intent.type === 'exit')) { onExit(); return; }
    // The remembered form of a submitted line (recall and persistent history) is the owner's; the in-memory entry is replaced in place.
    const remembered = new Map<object, ComposerHistoryEntry>();
    for (const intent of result.intents) {
      if ((intent.type !== 'submit' && intent.type !== 'steer') || !historyText) continue;
      const text = historyText(intent.entry.text);
      if (text !== intent.entry.text) remembered.set(intent.entry, { text, pastes: intent.entry.pastes.filter(paste => text.includes(paste.chip)) });
    }
    const next = remembered.size ? { ...result.state, history: result.state.history.map(entry => remembered.get(entry) ?? entry) } : result.state;
    const before = current.current;
    const typed = key.type === 'submit' && before.text === keyed.current && !before.pastes.length;
    if (!next.text) keyed.current = '';
    else if (next.text !== before.text) {
      const inserted = key.type === 'text' && [...key.text].length === 1
        && next.text === before.text.slice(0, before.cursor) + key.text + before.text.slice(before.cursor);
      const erased = key.type === 'delete' && (key.span === 'back' || key.span === 'forward') && next.text.length < before.text.length;
      keyed.current = before.text === keyed.current && !before.search && (inserted || erased) ? next.text : '';
    }
    current.current = next;
    setState(next);
    if (next.text !== before.text || next.pastes !== before.pastes) latest.current.onDraft?.({ text: next.text, pastes: next.pastes });
    if (next.armedAt !== before.armedAt) latest.current.onArm?.(next.armedAt);
    for (const intent of result.intents) {
      if (intent.type === 'cancel') onCancel();
      else if (intent.type === 'withdraw') { const entry = onWithdraw?.(); if (entry) dispatch({ type: 'restore', entry }); }
      else if (intent.type === 'editor' && onEditor && !editing.current) {
        editing.current = true;
        onEditor(intent.text).then(text => {
          // Editors end the file with a newline; the draft does not keep it.
          if (text !== null) { const body = cleanText(text).replace(/\n+$/u, ''); dispatch({ type: 'restore', entry: { text: body, pastes: [] } }); }
        }, ignore).finally(() => { editing.current = false; });
      }
      else if (intent.type === 'submit' || intent.type === 'steer') {
        const entry = remembered.get(intent.entry) ?? intent.entry;
        void (async () => history?.append(entry))().catch(ignore);
        // The owner gets the draft as typed (T3 gives it back on Alt+Up); only recall and history keep the remembered form.
        const timing = timingEnabled && intent.text.trimStart().startsWith('/') ? startTiming(intent.text.trimStart().slice(1).split(/\s/u)[0]!, enteredAt) : undefined;
        runWithTiming(timing, () => (intent.type === 'steer' && onSteer ? onSteer : onSubmit)(intent.text, intent.mentions, intent.entry, typed));
      } else if (intent.type === 'mention' && mentions) {
        lookup.current?.abort();
        if (lookupTimer.current) clearTimeout(lookupTimer.current);
        const controller = new AbortController();
        lookup.current = controller;
        const ask = () => {
          lookupTimer.current = null;
          mentions(intent.query, controller.signal).then(items => {
            if (!controller.signal.aborted) dispatch({ type: 'mentions', start: intent.start, query: intent.query, items });
          }, ignore);
        };
        const delay = latest.current.mentionDelayMs ?? MENTION_DELAY_MS;
        // The bare `@` (empty query) asks at once: the list of the first files needs no quiet time (TERM-UX-1 a).
        if (delay > 0 && intent.query !== '') lookupTimer.current = setTimeout(ask, delay); else ask();
      }
    }
  }, []);

  useEffect(() => () => { lookup.current?.abort(); if (lookupTimer.current) clearTimeout(lookupTimer.current); }, []);
  useEffect(() => {
    let live = true;
    props.history?.load().then(entries => { if (live) dispatch({ type: 'history', entries }); }, ignore);
    return () => { live = false; };
  }, [dispatch, props.history]);
  const rememberSeq = props.remember?.seq ?? 0;
  useEffect(() => { const remember = latest.current.remember; if (!remember) return; dispatch({ type: 'remember', entry: remember.entry }); void (async () => latest.current.history?.append(remember.entry))().catch(ignore); }, [dispatch, rememberSeq]);
  const restoreSeq = props.restore?.seq ?? 0;
  useEffect(() => { const restore = latest.current.restore; if (restore) dispatch({ type: 'restore', entry: restore.entry }); }, [dispatch, restoreSeq]);
  useEffect(() => {
    if (state.armedAt === null) return;
    const timer = setTimeout(() => dispatch({ type: 'tick' }), COMPOSER_LIMITS.exitWindowMs + 1);
    return () => clearTimeout(timer);
  }, [dispatch, state.armedAt]);
  const active = props.active ?? true;
  useLayoutEffect(() => {
    const keys = props.cardKeys;
    if (!keys || !active) return;
    keys.current = text => {
      if (latest.current.acceptsInput?.() === false) return;
      for (const character of text) dispatch({ type: 'text', text: character });
    };
    return () => { keys.current = null; };
  }, [active, dispatch, props.cardKeys]);
  // Ink sets `eventType` only on a key it read in the kitty keyboard protocol: from then on Ctrl+Enter is a key of its own here.
  const [kitty, setKitty] = useState(false);
  useInput((input, key) => {
    if (key.eventType !== undefined) setKitty(true);
    if (latest.current.acceptsInput?.() === false) return;
    const mapped = composerKey(input, key);
    if (mapped) dispatch(mapped);
  }, { isActive: active });
  usePaste(text => { if (latest.current.acceptsInput?.() !== false) dispatch({ type: 'paste', text }); }, { isActive: active });

  const marker = (props.caret ?? (palette.tier === 'none' ? 'marker' : 'inverse')) === 'marker';
  const menu = composerMenu(state);
  const indent = ' '.repeat(displayWidth(prompt));
  // Border (2) and padding (2) plus one cell so the caret after a full row never wraps.
  const rows = layoutRows(state.text.replace(/\t/gu, ' '), (columns || 80) - 5 - displayWidth(prompt));
  const caretAt = caretRow(rows, state.cursor);
  const cap = props.maxRows === undefined ? Number.MAX_SAFE_INTEGER : Math.max(1, props.maxRows);
  const listCap = props.maxRows !== undefined && (menu || state.shortcuts) ? Math.max(cap, props.menuMaxRows ?? 0) : cap;
  const framed = cap >= 3, borderRows = framed ? 2 : 0;
  const armed = exitArmed(state, clock()), exitRows = armed && cap > borderRows + 1 ? 1 : 0;
  const visible = Math.min(rows.length, Math.max(1, cap - borderRows - exitRows));
  const first = Math.max(0, Math.min(caretAt - visible + 1, rows.length - visible));
  const auxiliary = Math.max(0, listCap - borderRows - visible - exitRows);
  // The keyboard help draws whole lines only: its title, as many shortcuts as fit and, when some do not, a counter row (Up/Down scroll).
  const [helpTitle = '', ...helpLines] = labels.shortcuts.split('\n');
  const helpRows = auxiliary > helpLines.length ? helpLines.length : Math.max(0, auxiliary - (auxiliary > 2 ? 2 : 1));
  shortcutsLast.current = state.shortcuts ? Math.max(0, helpLines.length - helpRows) : 0;
  const helpFrom = Math.min(state.selected, shortcutsLast.current);
  // Dim only in a colour tier: the `none` tier (NO_COLOR) renders the hint as plain text without ANSI codes.
  const steerWords = props.steer && props.onSteer ? labels.steerPlaceholder : undefined;
  const placeholder = state.text !== '' ? '' : steerWords ? (kitty ? steerWords.kitty : steerWords.other) : labels.placeholder ?? '';
  const dimmable = palette.tier !== 'none';
  const match = state.search ? searchMatches(state)[state.search.skip]?.text ?? '' : '';
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Box flexDirection="column" maxHeight={auxiliary} overflow="hidden" flexShrink={0}>
        {state.shortcuts && auxiliary > 0 ? <ShortcutRows title={helpTitle} lines={helpLines.slice(helpFrom, helpFrom + helpRows)} more={helpRows < helpLines.length && auxiliary > 2
          ? (labels.shortcutsMore ?? '{from}-{to} / {total}').replace('{from}', String(helpFrom + 1)).replace('{to}', String(helpFrom + helpRows)).replace('{total}', String(helpLines.length)) : null} /> : null}
        {menu && auxiliary > 0 ? <MenuRows menu={menu} labels={labels} limit={props.menuMaxRows === undefined ? Math.min(MENU_ROWS, auxiliary) : auxiliary} /> : null}
        {state.search ? <Text wrap="truncate">{`${labels.search} '${state.search.query}': ${match.split('\n')[0]}`}</Text> : null}
        {state.stash && !state.text && labels.stashed ? <Text {...palette.muted} wrap="truncate">{labels.stashed}</Text> : null}
      </Box>
      <Box {...(framed ? { borderStyle: 'round' as const, paddingX: 1 } : {})} flexDirection="column" flexShrink={0}>
        {rows.slice(first, first + visible).map((row, offset) => { const index = first + offset; return (
          <Text key={index} wrap="truncate">
            {index ? indent : prompt}
            {index === caretAt ? <CaretRow text={row.text} at={state.cursor - row.start} marker={marker} /> : row.text}
            {placeholder && index === 0 ? <Text {...(dimmable ? { dimColor: true } : {})}>{marker ? ` ${placeholder}` : placeholder}</Text> : null}
          </Text>
        ); })}
      </Box>
      {exitRows ? <Text {...palette.muted} wrap="truncate">{labels.exitArmed}</Text> : null}
    </Box>
  );
}
