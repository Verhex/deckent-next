import { useRef } from 'react';
import { projectApprovalDecisionText } from '#surfaces/core/approval-presentation/index.js';
import { decisionKey } from '#surfaces/core/terminal-kit/index.js';
import { span, useHumanTextSecrets, useTerminalSize } from '#surfaces/core/terminal-render-ink/index.js';
import { Window, useWindowReserve, WINDOW_RESERVED_ROWS, type WindowLine } from '#surfaces/core/terminal-window/index.js';
import { LIST_PICKER_MIN_ROWS } from '#surfaces/core/terminal-picker/index.js';
import type { KnownSecretSnapshot } from '#platform/index.js';
import type { PanelLine } from './contract.js';

/** Labelled panel rows as window lines: every value passes the decision projection (redaction, hidden code points) before it is drawn. */
export function panelWindowLines(lines: readonly PanelLine[], known?: KnownSecretSnapshot): WindowLine[] {
  return lines.map(line => {
    const spans = projectApprovalDecisionText(line.text, known).spans.map(part => line.tone && !part.role ? { ...part, role: line.tone } : part);
    return { ...(line.label ? { label: [span(line.label, { bold: true })] } : {}), spans };
  });
}

/** A read-only window of labelled rows (an MCP server's detail): Esc, Enter or `q` close it. */
export function LinesWindow({ title, lines, hints, position, onClose }: { readonly title: string; readonly lines: readonly PanelLine[]; readonly hints: string;
  readonly position: string; readonly onClose: () => void }) {
  const known = useHumanTextSecrets();
  return <Window decision={false} title={[span(title)]} body={panelWindowLines(lines, known)} hints={hints} position={position} onClose={onClose}
    onInput={(input, key) => { if (key.return || input === 'q') { onClose(); return true; } return false; }} />;
}

/**
 * A question window: a single typed `y` answers yes, `n` no (Ctrl/Alt+y and pasted keys answer nothing); Esc, Enter and Ctrl+C give no answer (null) — for a trust question nothing is recorded then.
 * One answer only; later keys are ignored. Arrows and page keys scroll a long body.
 * A decision window (G2-3, analysis 2026-10-18): MCP trust, provider disconnect and profile apply get the approval cards' key-race guard — keys
 * count only after the quiet arming period (arming.ts), and a burst or pasted read never answers — so a `y` typed before it appeared is swallowed.
 */
export function QuestionWindow({ title, lines, hints, position, onAnswer, priority, alternative }: { readonly title: string; readonly lines: readonly PanelLine[]; readonly hints: string;
  readonly position: string; readonly onAnswer: (answer: boolean | null) => void;
  /** The alternative also executes an operation (e.g. connecting without a key). */
  readonly alternative?: true;
  /** An automatic decision (PRE-8 first-use card) opens at approval priority: it takes the keyboard and arms like an approval card. */
  readonly priority?: number }) {
  const known = useHumanTextSecrets(), answered = useRef(false);
  const answer = (value: boolean | null) => { if (answered.current) return; answered.current = true; onAnswer(value); };
  return <Window letterKeys="yn" title={[span(title)]} body={panelWindowLines(lines, known)} hints={hints} position={position} decision nonCommit={(input, key) => key.return || !alternative && input.toLowerCase() === 'n'} {...(priority === undefined ? {} : { priority })} onClose={() => answer(null)}
    onInput={(input, key) => {
      if (key.return || (key.ctrl && input === 'c')) { answer(null); return true; }
      if (key.escape) return false; // the window's close gives no answer
      // The decision-card rule: Ctrl/Alt+y, pasted or coalesced keys are not a yes (or a no).
      const decision = decisionKey(input, key);
      if (decision === null) return false;
      answer(decision === 'yes'); return true;
    }} />;
}

/** Rows of a window's frame, title and key-hint row, and of the list's own chrome (path, position, reason, hints on two rows). */
const WINDOW_CHROME_ROWS = 4, PICKER_CHROME_ROWS = 5, FALLBACK_ROWS = 24;
/**
 * How many list rows fit under a window body of `bodyRows` (owner 2026-10-07: a window's height is capped to the terminal): the terminal's rows
 * minus what the rest of the live area keeps, the window's chrome, its body and the list's chrome. The list never goes below its minimum.
 * For a list that draws its own path and hints (not embedded); the settings panels use `PickerWindow` (one title, one hint row, one height).
 * Width shares this resize subscription with height, so the window needs no second size listener.
 */
export function usePickerRoom(bodyRows: number): Readonly<{ rows: number; footerRows: number; columns: number }> {
  const size = useTerminalSize(), reserved = useWindowReserve() ?? WINDOW_RESERVED_ROWS;
  const rows = Math.max(LIST_PICKER_MIN_ROWS, (size.rows || FALLBACK_ROWS) - reserved - WINDOW_CHROME_ROWS - bodyRows - PICKER_CHROME_ROWS);
  return { rows, footerRows: rows + PICKER_CHROME_ROWS, columns: size.columns };
}
