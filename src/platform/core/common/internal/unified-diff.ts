/** Diffs larger than this many line comparisons are summarized instead of computed (bounded service work). */
const MAX_DIFF_CELLS = 4_000_000;
const CONTEXT = 3;

/**
 * Unified diff of two texts for the approval preview (presentation only; the approval binds the call's digest and the write is
 * conditional on the file version). Line LCS by dynamic programming, bounded by MAX_DIFF_CELLS. Past the bound the equal
 * start and end of the texts are left out first, so a small edit in a long file keeps its real lines; what is still larger is summarized.
 */
export function unifiedDiff(path: string, before: string | null, after: string | null): string {
  let a = before === null ? [] : before.split('\n'), b = after === null ? [] : after.split('\n'), skipped = 0;
  const header = [`--- ${before === null ? '/dev/null' : `a/${path}`}`, `+++ ${after === null ? '/dev/null' : `b/${path}`}`];
  // The bound covers the real table, (a+1)·(b+1) cells in one flat array, so a one-sided shape cannot allocate per-row objects past it.
  const large = () => (a.length + 1) * (b.length + 1) > MAX_DIFF_CELLS, total = [a.length, b.length];
  if (large()) {
    const shorter = Math.min(a.length, b.length); let start = 0, end = 0;
    while (start < shorter && a[start] === b[start]) start++;
    while (end < shorter - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
    skipped = Math.max(0, start - CONTEXT); const cut = Math.max(0, end - CONTEXT);
    a = a.slice(skipped, a.length - cut); b = b.slice(skipped, b.length - cut);
  }
  if (large()) return [...header, `@@ ${total[0]} lines -> ${total[1]} lines (too large to diff here) @@`].join('\n');
  const width = b.length + 1;
  // lcs[i·width + j] = LCS length of a[i..] and b[j..].
  const lcs = new Uint32Array((a.length + 1) * width), at = (i: number, j: number) => lcs[i * width + j]!;
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    lcs[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  }
  type Op = { kind: ' ' | '-' | '+'; text: string; ai: number; bi: number };
  const ops: Op[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { ops.push({ kind: ' ', text: a[i]!, ai: i, bi: j }); i++; j++; }
    // Removals before additions at a tie (the usual diff reading order).
    else if (i < a.length && (j === b.length || at(i + 1, j) >= at(i, j + 1))) { ops.push({ kind: '-', text: a[i]!, ai: i, bi: j }); i++; }
    else { ops.push({ kind: '+', text: b[j]!, ai: i, bi: j }); j++; }
  }
  // Changed positions grouped into hunks: each change with CONTEXT lines around it, groups closer than 2 × CONTEXT merged.
  const changes = ops.flatMap((op, index) => op.kind === ' ' ? [] : [index]);
  const ranges: [number, number][] = [];
  for (const index of changes) {
    const from = Math.max(0, index - CONTEXT), to = Math.min(ops.length, index + CONTEXT + 1), last = ranges.at(-1);
    if (last && from <= last[1]) last[1] = to; else ranges.push([from, to]);
  }
  const hunks: string[] = [];
  for (const [from, to] of ranges) {
    const slice = ops.slice(from, to), first = slice[0]!;
    const removed = slice.filter(op => op.kind !== '+').length, added = slice.filter(op => op.kind !== '-').length;
    hunks.push(`@@ -${skipped + first.ai + (removed ? 1 : 0)},${removed} +${skipped + first.bi + (added ? 1 : 0)},${added} @@`, ...slice.map(op => `${op.kind}${op.text}`));
  }
  return [...header, ...hunks].join('\n');
}

type PatchSide = Readonly<{ text: string; mode: string }> | null;
/**
 * One changed file's diff for every reader (CLI patch view and stat, delivery window, delivery summary): a trailing newline is not a phantom
 * empty line, unless it is the only difference; equal text has no body; a mode change has its mode line. `before`/`after` are the texts rendered.
 */
export function patchBody(change: Readonly<{ path: string; before: PatchSide; after: PatchSide }>, render: (path: string, before: string | null, after: string | null) => string) {
  const { path, before: from, after: to } = change;
  let before = from?.text ?? null, after = to?.text ?? null;
  if ((before === null || before.endsWith('\n')) && (after === null || after.endsWith('\n'))) { before = before?.slice(0, -1) ?? null; after = after?.slice(0, -1) ?? null; }
  return Object.freeze({ before, after, body: from && to && from.text === to.text ? '' : render(path, before, after),
    mode: from && to && from.mode !== to.mode ? `mode ${from.mode} -> ${to.mode} ${path}` : '' });
}
