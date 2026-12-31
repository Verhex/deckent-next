import type { Environment } from '#platform/core/host/index.js';
type ColorTier = 'none' | 'ansi16' | 'ansi256' | 'truecolor';
export interface ColorOptions { noColor?: boolean; env?: Environment; isTTY?: boolean; argv?: readonly string[] }
/**
 * What the terminal can draw (T2 T-READABLE): `--no-color`/`FORCE_COLOR=0`/`NO_COLOR`/`TERM=dumb`/non-TTY are none; `FORCE_COLOR=3|2` force
 * truecolor/256; `COLORTERM` containing `truecolor` or `24bit` is truecolor (termstandard/colors); a `TERM` naming 256 colours is ansi256.
 * No background guess: a surface that picks its own theme (the terminal workline) decides the background separately.
 */
export function colorCapability(options: ColorOptions = {}): ColorTier {
  const env = options.env ?? process.env, force = env['FORCE_COLOR'];
  if (options.noColor || (options.argv ?? process.argv).includes('--no-color') || force === '0') return 'none';
  if (force === undefined && (env['NO_COLOR'] !== undefined || env['TERM']?.trim().toLowerCase() === 'dumb' || !(options.isTTY ?? process.stdout.isTTY))) return 'none';
  if (force === '3') return 'truecolor';
  if (force === '2') return 'ansi256';
  if (/truecolor|24bit/i.test(env['COLORTERM'] ?? '')) return 'truecolor';
  return env['TERM']?.includes('256') ? 'ansi256' : 'ansi16';
}
/** The capability, kept at ansi16 (the terminal's own palette) unless `COLORFGBG` says the background is dark; forced tiers stand. */
export function colorTier(options: ColorOptions = {}): ColorTier {
  const capability = colorCapability(options), env = options.env ?? process.env, force = env['FORCE_COLOR'];
  if (capability === 'none' || force === '3' || force === '2') return capability;
  const bg = Number.parseInt(env['COLORFGBG']?.split(';').at(-1) ?? '', 10);
  if (!Number.isInteger(bg) || !(bg === 8 || (bg >= 0 && bg <= 6))) return 'ansi16';
  return capability;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export function shouldUseColor(options: ColorOptions = {}): boolean { return colorTier(options) !== 'none'; }
export function stripAnsi(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}
/**
 * Untrusted text (command output, worker reports, files of another install) is shown only through this: before it reaches the owner's terminal every escape sequence (CSI, OSC, other ESC forms) and every
 * control character except newline and tab is removed, and carriage returns become line breaks — nothing a command prints can move
 * the cursor, retitle the window, write the clipboard or hide text.
 */
// Matching control characters is the point of these patterns (untrusted command output).
// eslint-disable-next-line no-control-regex
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/gu;
// eslint-disable-next-line no-control-regex
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/gu;
/** Any other escape: ESC, optional intermediate bytes, one final byte (ECMA-48), e.g. ESC 7, ESC ( B, ESC c. */
// eslint-disable-next-line no-control-regex
const OTHER_ESCAPE = /\u001b[ -/]*[0-~]?/gu;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;
export function terminalSafeText(text: string): string {
  return text.replace(OSC, '').replace(CSI, '').replace(OTHER_ESCAPE, '').replace(/\r\n?/gu, '\n').replace(CONTROL, '');
}
/** What `terminalSafeText` drops, or a page or an editor may swallow or act on: controls, format and ignorable characters, line and paragraph separators, lone surrogates. */
const UNSEEN = /^[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]$/u;
/** The text with every character a reader would not see written out as `<U+XXXX>`, for a person who decides on all of it. Tab and LF stay. `crlf`: the CR of a CRLF
 * is part of a line end (a file, a program's output); without it the CR is written out too: to a shell it is a character, and after a backslash it ends the command. */
export function writeOutHiddenText(text: string, crlf: boolean): string {
  let out = '', offset = 0;
  for (const char of text) {
    offset += char.length;
    const lineEnd = char === '\n' || crlf && char === '\r' && text[offset] === '\n';
    out += char === '\t' || lineEnd || !UNSEEN.test(char) ? char : `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`;
  }
  return out;
}
/** One text of a decision as a person reads it: `redact` masks it, everything unseen is written out, line ends are LF. When dropping the controls would join a
 * `known` secret, the masked text without them is shown instead; a mere look-alike never drops anything, since the text's own author could plant one. */
export function decisionText(text: string, redact: (text: string) => string, options: { readonly crlf?: boolean;
  readonly known?: { apply(text: string, rest: (text: string) => string): { readonly text: string; readonly matches: number } } | undefined } = {}): string {
  const received = redact(text), joined = options.known?.apply(terminalSafeText(received), part => part);
  return joined?.matches ? redact(joined.text) : writeOutHiddenText(received, options.crlf === true).replaceAll('\r\n', '\n');
}
/**
 * Where untrusted text may be cut before `terminalSafeText` without changing what it shows: just after the last newline that survives it.
 * A newline inside an OSC (including one still open at the end, which runs to BEL, ST or the next ESC) is removed with it and ends no
 * line. Text up to this point projects alone exactly as it does inside the whole, so a single-line value is never split between two cuts.
 */
export function terminalLineEnd(text: string): number {
  return text.replace(OSC, match => ' '.repeat(match.length)).lastIndexOf('\n') + 1;
}
export { flagWords, shellCommand, shellWord } from '#platform/core/i18n/index.js';
