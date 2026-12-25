import { useContext, useRef, useState } from 'react';
import { Text, type Key } from 'ink';
import { decisionKey } from '#surfaces/core/terminal-kit/index.js';
import { useWorklinePalette } from '#surfaces/core/terminal-kit-ink/index.js';
import { useRenderGlyphs } from '#surfaces/core/terminal-render-ink/index.js';
import { AnswerLockContext } from './arming.js';
import { useCardCopyOptions } from './card-copy.js';
import { Window } from './window.js';
import { WINDOW_PRIORITY } from './window-stack.js';

/**
 * One question contract for the terminal (TERMINAL-SABIT-DUZEN slice 2, owner 2026-10-18): approvals, single-choice and multi-choice
 * questions share these keys — ↑↓ move, Space toggles (multi), Enter submits the highlighted option (single) or the ticked ones (multi),
 * Esc and Ctrl+C cancel. A single-choice question is also answered at once by a shown number 1–9 (owner 2026-10-29) or an option's own letter
 * (`s`, `a`, `q`, …); on a multi-choice question a number only moves. A digit beyond the option count is ignored. A yes/no
 * question's answers declare `role` instead of a letter (BeUser walk16): `optionKey` derives `y`/`n` in every locale, so every yes/no question
 * shows and takes (y)/(n) and an answer without a role (a "Not now" beside a real No) has none. Pasted or
 * multi-character input never answers. A question that takes the keyboard by itself is armed only after `armMs` (registry
 * `decision.json`), so keys typed for the input just before it appeared never decide it. Display and keys only: what a choice is allowed to
 * mean stays with the caller's controller and the service.
 */
type QuestionKind = 'single' | 'multi';
/** `role`: the yes or the no answer of a yes/no question, whose letter the contract derives; `key`: any other answer's own letter. Never both. */
export type QuestionOption = Readonly<{ id: string; label: string; disabled?: boolean } & ({ key?: string; role?: never } | { role: 'yes' | 'no'; key?: never })>;
const YES_NO_KEYS = { yes: 'y', no: 'n' } as const;

/** The one letter an option shows and answers to: `y`/`n` from its yes/no role, else its own key. */
export const optionKey = (option: QuestionOption): string | undefined => option.role ? YES_NO_KEYS[option.role] : option.key;
export type QuestionState = Readonly<{ at: number; ticked: readonly string[] }>;
type QuestionStep = Readonly<{ kind: 'move'; state: QuestionState }> | Readonly<{ kind: 'submit'; ids: readonly string[] }> | Readonly<{ kind: 'cancel' }> | Readonly<{ kind: 'unavailable' }> | Readonly<{ kind: 'ignored' }>;

function submitOption(option: QuestionOption | undefined): QuestionStep {
  if (!option) return { kind: 'ignored' };
  return option.disabled ? { kind: 'unavailable' } : { kind: 'submit', ids: [option.id] };
}

/** An effect card takes only explicit y/n, with no default, row number or highlighted choice. */
export function explicitDecisionStep(options: readonly QuestionOption[], input: string, key: Key): QuestionStep {
  if (key.escape || key.ctrl && input === 'c') return { kind: 'cancel' };
  const decision = key.return ? null : decisionKey(input, key);
  return submitOption(decision ? options.find(option => option.role === decision) : undefined);
}

export function questionStep(kind: QuestionKind, options: readonly QuestionOption[], state: QuestionState, input: string, key: Key): QuestionStep {
  const last = Math.max(0, options.length - 1), move = (at: number): QuestionStep => ({ kind: 'move', state: { ...state, at: Math.min(last, Math.max(0, at)) } });
  if (key.escape || (key.ctrl && input === 'c')) return { kind: 'cancel' };
  if (key.ctrl || key.meta) return { kind: 'ignored' };
  // Owner 111 (2026-11-15): `j` and `k` are ordinary letters on a card, never a move — `k` then Enter used to answer the row above "No".
  if (key.upArrow) return move(state.at - 1);
  if (key.downArrow) return move(state.at + 1);
  if (key.return) {
    if (kind === 'multi') return { kind: 'submit', ids: options.filter(option => !option.disabled && state.ticked.includes(option.id)).map(option => option.id) };
    return submitOption(options[state.at]);
  }
  if (input.length !== 1) return { kind: 'ignored' };
  const lower = input.toLowerCase(), shortcut = kind === 'single' ? options.find(option => optionKey(option)?.toLowerCase() === lower) : undefined;
  if (shortcut) return submitOption(shortcut);
  // Owner 2026-10-29 (replaces BeUser E-14's "an unlabelled digit only moves"): the number a row shows answers a single-choice question.
  if (/^[1-9]$/u.test(input) && Number(input) <= options.length) return kind === 'single' ? submitOption(options[Number(input) - 1]) : move(Number(input) - 1);
  if (kind === 'multi' && input === ' ') {
    const option = options[state.at];
    if (!option) return { kind: 'ignored' };
    if (option.disabled) return { kind: 'unavailable' };
    const { id } = option;
    return { kind: 'move', state: { ...state, ticked: state.ticked.includes(id) ? state.ticked.filter(item => item !== id) : [...state.ticked, id] } };
  }
  return { kind: 'ignored' };
}

/** A custom "n" can record a decision instead of refusing. */
const refuses = (option: QuestionOption) => option.role === 'no' || option.key === 'n' && (option.id === 'cancel' || option.id === 'no');

/** A refusal can bypass review by letter, row number or Enter; `answers`: a key that would submit any other choice. */
export function questionGuard(options: readonly QuestionOption[], state: QuestionState, multi = false) {
  return { selection: JSON.stringify([options, state]), nonCommit(input: string, key: Key) {
    if (multi) return input === ' ' || /^[1-9]$/u.test(input);
    const step = questionStep('single', options, state, input, key);
    return step.kind === 'submit' && options.some(option => option.id === step.ids[0] && refuses(option));
  }, answers(input: string, key: Key) {
    const step = questionStep(multi ? 'multi' : 'single', options, state, input, key);
    return step.kind === 'submit' && !options.some(option => option.id === step.ids[0] && refuses(option));
  } };
}

/** The option rows (an answer the window's unread end keeps unavailable is muted and says why): a pointer on the highlighted row, its number, `[x]` for ticked rows of a multi-choice question, the letter it answers to. */
export function QuestionRows({ kind, options, state, focused }: { readonly kind: QuestionKind; readonly options: readonly QuestionOption[]; readonly state: QuestionState; readonly focused: boolean }) {
  const palette = useWorklinePalette(), glyphs = useRenderGlyphs(), pointer = glyphs.ascii ? '>' : '›', lock = useContext(AnswerLockContext);
  useCardCopyOptions(options.map((option, index) => `${index + 1}. ${option.label}${optionKey(option) ? ` (${optionKey(option)})` : ''}`));
  return <>{options.map((option, index) => {
    const here = index === state.at, box = kind === 'multi' ? `${state.ticked.includes(option.id) ? '[x]' : '[ ]'} ` : '', letter = optionKey(option), locked = lock !== null && !option.disabled && !refuses(option);
    return <Text key={option.id} wrap="truncate-end" {...(option.disabled || locked ? palette.muted : here && focused ? palette.selection : {})}>
      {`${here ? pointer : ' '} ${index + 1}. ${box}${option.label}${letter ? ` (${letter})` : ''}${locked && lock ? ` · ${lock}` : ''}`}</Text>;
  })}</>;
}

/** A question in its own window (single or multi choice): it takes the keyboard by itself, arms (arming.ts), and answers once. Nothing is
 * highlighted until the person moves (`initial` -1), so Enter alone never submits a single-choice answer. */
export function QuestionWindow({ title, kind, options, initial = -1, hints, position, onAnswer }: { readonly title: string; readonly kind: QuestionKind; readonly options: readonly QuestionOption[];
  readonly initial?: number; readonly hints: string; readonly position: string; readonly onAnswer: (ids: readonly string[] | null) => void }) {
  const [state, setState] = useState<QuestionState>({ at: initial, ticked: [] });
  const done = useRef(false), current = useRef(state); current.current = state;
  return <Window {...questionGuard(options, state, kind === 'multi')} title={[{ text: title }]} hints={hints} position={position} footerRows={options.length} decision
    priority={WINDOW_PRIORITY.approval} footer={owns => <QuestionRows kind={kind} options={options} state={state} focused={owns} />}
    onInput={(input, key) => {
      // The window delivers keys only once it is armed (arming.ts); an answered question ignores the rest.
      if (done.current) return true;
      const step = questionStep(kind, options, current.current, input, key);
      if (step.kind === 'move') { current.current = step.state; setState(step.state); return true; }
      if (step.kind === 'submit' || step.kind === 'cancel') { done.current = true; onAnswer(step.kind === 'submit' ? step.ids : null); return true; }
      return step.kind === 'unavailable' || key.tab;
    }} />;
}
