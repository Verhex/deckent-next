import { useContext, useRef, useState } from 'react';
import { Box, Text, type Key } from 'ink';
import { useWorklinePalette } from '#surfaces/core/terminal-kit-ink/index.js';
import { scopedDecisionKey, type StandingScope } from '#surfaces/core/terminal-kit/index.js';
import { fillTemplate, span, type Span, HiddenTextNotice, useRenderGlyphs } from '#surfaces/core/terminal-render-ink/index.js';
import { DecisionArmLabelsContext, QuestionRows, Window, WINDOW_PRIORITY, questionGuard, questionStep, useFocusOwner, type QuestionOption, type WindowLine } from '#surfaces/core/terminal-window/index.js';
import type { ApprovalDecisionProjection, ApprovalDecisionLabels, ApprovalDecisionLine } from '#surfaces/core/approval-presentation/index.js';

export const approvalRawPatternCount = (field: ApprovalDecisionProjection) => field.patternMatches.reduce((count, match) => count + match.count, 0);

/** Each counter belongs to its original transported field, never a second display redaction pass. */
export function ApprovalDecisionWarnings({ fields, labels }: { readonly fields: readonly ApprovalDecisionProjection[]; readonly labels: ApprovalDecisionLabels }) {
  const palette = useWorklinePalette();
  return <>{fields.map((field, index) => <Box key={index} flexDirection="column">
    <HiddenTextNotice count={field.hiddenCount} label={labels.hiddenCount} />
    {labels.credentialLikeCount && approvalRawPatternCount(field) > 0
      ? <Text {...palette.warning}>{fillTemplate(labels.credentialLikeCount, { count: approvalRawPatternCount(field) })}</Text> : null}
  </Box>)}</>;
}

/** The same counters as window rows: they follow the field they belong to, in the warning role (the text carries the meaning). */
function decisionWarningLines(fields: readonly ApprovalDecisionProjection[], labels: ApprovalDecisionLabels): WindowLine[] {
  const lines: WindowLine[] = [];
  for (const field of fields) {
    if (labels.hiddenCount && field.hiddenCount > 0) lines.push({ spans: [span(fillTemplate(labels.hiddenCount, { count: field.hiddenCount }), { role: 'warning' })] });
    const raw = approvalRawPatternCount(field);
    if (labels.credentialLikeCount && raw > 0) lines.push({ spans: [span(fillTemplate(labels.credentialLikeCount, { count: raw }), { role: 'warning' })] });
  }
  return lines;
}

/** Projected decision lines as window rows, each followed by its field warnings. */
export function decisionWindowLines(lines: readonly (ApprovalDecisionLine & { countdownUntil?: number })[], labels: ApprovalDecisionLabels): WindowLine[] {
  return lines.flatMap(line => [{ ...(line.countdownUntil !== undefined ? { countdownUntil: line.countdownUntil } : {}),
    ...(line.label ? { label: line.label } : {}), ...(line.exact ? { exact: true } : {}), spans: line.spans }, ...decisionWarningLines(line.fields, labels)]);
}

/** Tab opens a one-line reason the decision carries to the audit record; labels absent = no reason field. */
type DecisionReasonLabels = Readonly<{ label: string; hint: string; empty: string }>;
/** TERMINAL-SABIT-DUZEN slice 2: the card's answers as a list (↑↓ choose, Enter confirms); `session`/`always` only where offered. */
type DecisionChoiceLabels = Readonly<{ once: string; session: string; always: string; no: string }>;

interface DecisionCardProps {
  readonly title: ApprovalDecisionLine;
  readonly projectedLines: readonly ApprovalDecisionLine[];
  readonly decisionLabels?: ApprovalDecisionLabels;
  /** The key-hint row while waiting for a decision. */
  readonly prompt: string;
  readonly pendingText: string;
  /** `{from}`, `{to}`, `{total}` when the body scrolls. */
  readonly position?: string;
  /** The answering keys in one row, shown instead of `prompt` on a terminal too short for both it and the card's text. */
  readonly briefPrompt?: string | undefined;
  /** B7 F6: `{total}`, `{rows}`: said instead of the body when at most one of its rows fits the terminal height. */
  readonly cramped?: string | undefined;
  /** Right side of the title row (a live countdown). */
  readonly status?: readonly Span[];
  /** A turn's approval outranks every other window (owner 2026-10-07). */
  readonly priority?: number;
  readonly reason?: DecisionReasonLabels;
  /** Shared controller owns pending/retry when supplied; standalone cards retain their one-shot behavior. */
  readonly pending?: boolean;
  /** Standing scopes this card offers (`s` session, `a` always); none = the plain y/N card. */
  readonly scopes?: readonly StandingScope[];
  /** A card without its complete review may still be declined. */
  readonly unavailable?: Readonly<{ label: string; reason: string }>;
  /** The answers as a list (shared question contract); absent = keys only. The highlight starts on No, so Enter alone never approves. */
  readonly choices?: DecisionChoiceLabels;
  /** A second yes that takes less (owner 373 "start, ask at delivery"); only with `choices`, only when the card offers it. */
  readonly lesserYes?: string | undefined;
  /** Called once; later keys are ignored while the decision is recorded. `reason` is the typed text, trimmed (absent: none typed). */
  readonly onDecide: (yes: boolean, standing?: StandingScope, reason?: string, lesser?: boolean) => void;
}

/** Longest reason the field keeps, in UTF-16 units: the decision record's own `reason` bound (engine approval application). */
const REASON_CAP = 2048;

/**
 * Modal y/N decision in a bounded window; it owns input while it is the top window (the composer is inactive). Only a single typed `y`
 * (or an offered `s`/`a`) says yes; `n`, Enter, Esc and Ctrl+C say no. On a terminal too small to show the card no key says either: it
 * waits, and Ctrl+C gives the keyboard to the input, so the person can always leave. While the reason field is open every key edits the reason, so a
 * `y` typed there never decides. Shift+Tab is swallowed: under a decision it changes nothing else.
 */
export function DecisionCard({ title, projectedLines, decisionLabels = {}, prompt, briefPrompt, pendingText, position = '{from}-{to}/{total}', cramped, status, priority = WINDOW_PRIORITY.window,
  reason: reasonLabels, pending: controlledPending, scopes = [], choices, unavailable, lesserYes, onDecide }: DecisionCardProps) {
  const decided = useRef(false), { focusInput } = useFocusOwner(), { hidden } = useContext(DecisionArmLabelsContext);
  const options: readonly QuestionOption[] = choices ? [{ id: 'once', label: unavailable?.label ?? choices.once, role: 'yes', disabled: Boolean(unavailable) },
    ...(!unavailable && scopes.includes('session') ? [{ id: 'session', label: choices.session, key: 's' }] : []),
    ...(!unavailable && scopes.includes('always') ? [{ id: 'always', label: choices.always, key: 'a' }] : []), ...(!unavailable && lesserYes ? [{ id: 'lesser', label: lesserYes }] : []), { id: 'no', label: choices.no, role: 'no' }] : [];
  // The highlight is kept as an option id (default No), so a changed option set can never move it onto an approving answer.
  const [chosen, setChosen] = useState('no'), found = options.findIndex(option => option.id === chosen), at = found < 0 ? Math.max(0, options.length - 1) : found;
  const atRef = useRef(at); atRef.current = at;
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const editingRef = useRef(false), reasonRef = useRef('');
  const edit = (open: boolean) => { editingRef.current = open; setEditing(open); };
  const write = (text: string) => {
    let kept = '';
    for (const char of text) { if (kept.length + char.length > REASON_CAP) break; kept += char; }
    reasonRef.current = kept; setReason(kept);
  };
  const decide = (yes: boolean, standing?: StandingScope, lesser?: boolean) => {
    if (yes && (unavailable || reason !== reasonRef.current)) return;
    if (controlledPending === undefined) { decided.current = true; setPending(true); }
    const text = reasonRef.current.trim();
    onDecide(yes, standing, text || undefined, ...(lesser ? [true] : []));
  };
  const onInput = (input: string, key: Key, meta?: Readonly<{ burst: boolean; unseen?: boolean }>): boolean => {
    if (key.tab && key.shift) return true;
    // One stdin read with several key events (security review 2026-10-18): plain text into an open reason field at most, never a decision.
    if (meta?.burst) {
      if (!editingRef.current || key.return || key.tab || key.escape || key.ctrl || key.meta || key.backspace || key.delete || key.upArrow || key.downArrow
        || key.leftArrow || key.rightArrow || key.pageUp || key.pageDown || key.home || key.end) return false;
      write(reasonRef.current + input.replace(/[\r\n\t]+/gu, ' '));
      return true;
    }
    if (meta?.unseen && key.ctrl && input === 'c') { focusInput(); return true; }
    if (editingRef.current) {
      if (key.return || key.tab || key.escape) { edit(false); return true; }
      if (key.backspace || key.delete) { write([...reasonRef.current].slice(0, -1).join('')); return true; }
      if (key.ctrl || key.meta || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.pageUp || key.pageDown || key.home || key.end) return true;
      write(reasonRef.current + input.replace(/[\r\n\t]+/gu, ' '));
      return true;
    }
    // Recording: decision keys do nothing more, scroll keys still scroll.
    if (controlledPending ?? decided.current) return key.return || key.escape || key.tab;
    // The person does not see the question: no key answers it, not even with a No. The card waits for a taller terminal.
    if (meta?.unseen) return true;
    if (key.tab && reasonLabels) { edit(true); return true; }
    if (options.length) {
      const step = questionStep('single', options, { at: atRef.current, ticked: [] }, input, key);
      if (step.kind === 'move') { atRef.current = step.state.at; setChosen(options[step.state.at]?.id ?? 'no'); return true; }
      if (step.kind === 'cancel') { decide(false); return true; }
      if (step.kind === 'submit') {
        const id = step.ids[0];
        decide(id !== 'no', id === 'session' || id === 'always' ? id : undefined, id === 'lesser');
        return true;
      }
      return step.kind === 'unavailable' || key.tab;
    }
    const answer = scopedDecisionKey(input, key, scopes);
    if (answer === null) return key.tab;
    decide(answer.yes, answer.standing);
    return true;
  };
  const reasonRow = reasonLabels && (editing || reason) ? 1 : 0, rows = reasonRow + options.length;
  return <Window {...(options.length ? questionGuard(options, { at, ticked: [] }) : { letterKeys: 'yn' + scopes.map(scope => scope[0]).join(''), nonCommit: (input, key) => key.return || input.toLowerCase() === 'n', answers: (input, key) => scopedDecisionKey(input, key, scopes)?.yes === true })} title={title.spans} {...(status ? { status } : {})} body={[...decisionWarningLines(title.fields, decisionLabels), ...decisionWindowLines(projectedLines, decisionLabels)]}
    yesNoAvailable={!unavailable && !(controlledPending ?? pending)} selection={JSON.stringify([options, at, reason])}
    hints={(controlledPending ?? pending) ? pendingText : editing && reasonLabels ? reasonLabels.hint : prompt}
    {...(briefPrompt === undefined || (controlledPending ?? pending) || editing ? {} : { briefHints: briefPrompt })}
    notice={unavailable?.reason} position={position} cramped={cramped} resizeText={hidden} priority={priority} onInput={onInput} footerRows={rows} decision burstText={editing}
    // Pasted text only ever fills an open reason field; otherwise the window drops it and re-arms.
    {...(editing ? { onPaste: (text: string) => write(reasonRef.current + text.replace(/[\r\n\t]+/gu, ' ')) } : {})}
    {...(rows ? { footer: (focused: boolean) => <>
      {reasonRow ? <ReasonRow label={reasonLabels!.label} text={reason} editing={editing} empty={reasonLabels!.empty} /> : null}
      {options.length ? <QuestionRows kind="single" options={options} state={{ at, ticked: [] }} focused={focused && !editing} /> : null}
    </> } : {})} />;
}

function ReasonRow({ label, text, editing, empty }: { readonly label: string; readonly text: string; readonly editing: boolean; readonly empty: string }) {
  const palette = useWorklinePalette(), glyphs = useRenderGlyphs();
  return <Text wrap="truncate-start"><Text {...palette.strong}>{`${label} `}</Text>{text ? <Text>{text}</Text> : <Text {...palette.muted}>{empty}</Text>}
    {editing ? <Text {...palette.focus}>{glyphs.ascii ? '_' : '▏'}</Text> : null}</Text>;
}
