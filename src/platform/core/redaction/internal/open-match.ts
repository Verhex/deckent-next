/** A row of the pattern table, as far as record masking reads it. */
export type MaskRow = Readonly<{ source: string; recordSource?: string; flags: string; replacement: string }>;
type Atom = Readonly<{ full: string; body: readonly Atom[][] | null; quantifier: string; capture: boolean }>;
const ATOM = /\\(?:x[\dA-Fa-f]{2}|u[\dA-Fa-f]{4}|[pP]\{[^}]*\}|[^1-9kcxupP])|\[(?:\\.|[^\]\\])*\]|[^\\[\](){}*+?|^$]/uy;
const QUANTIFIER = /(?:[*+?]|\{\d+(?:,\d*)?\})/uy;

/** The expression as alternatives of atoms, without its zero-width assertions (dropping them only lets it match more). Throws on other syntax. */
function parse(source: string): readonly Atom[][] {
  let at = 0;
  const take = (pattern: RegExp) => { pattern.lastIndex = at; const hit = pattern.exec(source)?.[0] ?? ''; at += hit.length; return hit; };
  const alternatives = (): Atom[][] => {
    const all: Atom[][] = [[]];
    while (at < source.length && source[at] !== ')') {
      if (source[at] === '|') { at++; all.push([]); continue; }
      if (take(/\\[bB]|[\^$]/uy)) continue;
      const open = take(/\((?:\?(?:<?[=!]|:))?/uy), body = open ? alternatives() : null;
      if (open && source[at++] !== ')') throw new Error('unbalanced');
      const text = body ? `(?:${render(body)})` : take(ATOM);
      if (!text) throw new Error('unsupported');
      if (/[=!]$/u.test(open)) continue;
      const quantifier = take(QUANTIFIER); take(/\?/uy);
      all.at(-1)!.push({ full: text, body, quantifier, capture: open === '(' });
    }
    return all;
  };
  const parsed = alternatives();
  if (at < source.length) throw new Error('unbalanced');
  return parsed;
}
const render = (all: readonly Atom[][]): string => all.map(sequence => sequence.map(atom => atom.full + atom.quantifier).join('')).join('|');
/** Every way the text can end inside a match: whole atoms, then a repetition or a group the end cuts. */
const cut = (all: readonly Atom[][]): string => all.flatMap(sequence => sequence.map((atom, index) =>
  `${render([sequence.slice(0, index)])}${atom.quantifier ? `${atom.full}*` : ''}${atom.body ? `(?:${cut(atom.body)})` : '$'}`)).concat('$').join('|');

/**
 * Whether some later text could make this row mask a part of `text`: derived from the row's own expression, for any row the table gets. It may
 * say yes too often (assertions are ignored, repetition counts are not kept), never no too often; an expression it cannot read is a yes.
 * A `$1` replacement keeps the first group, so only what follows that group is masked.
 */
export function openMatch(row: MaskRow): (text: string) => boolean {
  try {
    const all = parse(row.recordSource ?? row.source), keeps = row.replacement.startsWith('$1'), first = all[0]![0];
    if (keeps && (all.length !== 1 || !first?.capture || first.quantifier)) return () => true;
    const masked = keeps ? [all[0]!.slice(1)] : all;
    const open = new RegExp(`${keeps ? first!.full : ''}(?=[\\s\\S])(?:${render(masked)}|${cut(masked)})`, row.flags.replace(/[gy]/gu, ''));
    return text => open.test(text);
  } catch { return () => true; }
}
