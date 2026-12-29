import { PassThrough } from 'node:stream';
const PASTE = '\u001b[200~';

// Ink may keep an unfinished escape or paste across reads; the welcome must retain that prefix too.
function pendingInput(text: string): string {
  const paste = text.lastIndexOf('\u001b[200~');
  if (paste > text.lastIndexOf('\u001b[201~')) return text.slice(paste);
  const escape = text.lastIndexOf('\u001b'), tail = text.slice(escape);
  // eslint-disable-next-line no-control-regex -- incomplete CSI/SS3 prefix, not a printable key.
  return escape >= 0 && /^\u001b(?:\[[0-?]*[ -/]*|O?)?$/u.test(tail) ? tail : '';
}
/** The start of a paste, whole or cut inside its marker, whose end has not come: Ink keeps it silently and drops it when another reader takes over.
 * A lone Esc is the Esc key. */
export const pasteBegun = (pending: string) => pending.startsWith(PASTE) || pending.length > 1 && PASTE.startsWith(pending);
/** Notes what the view's own reader takes from `source`, so a paste it has only begun is known before anything takes the input from it. */
export function watchPaste(source: NodeJS.ReadStream): Readonly<{ begun(): boolean; stop(): void }> {
  const read = source.read; let pending = '';
  const watched = (size?: number) => {
    const chunk = read.call(source, size) as string | Buffer | null;
    if (chunk !== null) pending = pendingInput(pending + String(chunk));
    return chunk;
  };
  source.read = watched;
  return { begun: () => pasteBegun(pending), stop() { if (source.read === watched) source.read = read; } };
}
/** The welcome and the cards of an opening nobody asked for yield to typing: keep the triggering read intact until the card has unmounted. */
export function welcomeInput(source: NodeJS.ReadStream) {
  const input = Object.assign(new PassThrough(), {
    isTTY: source.isTTY,
    setRawMode(mode: boolean) { if (!typing || mode) source.setRawMode(mode); return input; },
    ref() { source.ref(); return input; }, unref() { source.unref(); return input; },
  });
  Object.defineProperty(input, 'isRaw', { get: () => source.isRaw });
  const read = input.read.bind(input);
  let current = '', pending = '', typing = false;
  input.read = (size?: number) => {
    if (typing) return null;
    const chunk = read(size) as string | Buffer | null;
    if (chunk !== null) { current = pending + String(chunk); pending = pendingInput(current); }
    return chunk;
  };
  source.pipe(input);
  return {
    stdin: input as unknown as NodeJS.ReadStream,
    typed() { typing = true; source.unpipe(input); source.pause(); },
    /** Resolves one turn after the pause: Node stops reading a paused TTY a tick later, and a reader attached before that is never read again. */
    async close() {
      source.unpipe(input); source.pause();
      // Unshift only after Ink detached, ahead of keys still in the source; the next owner reads each byte once. Keys no reader took go back
      // after an ordinary answer too; the read that answered does not, except a paste
      // that began in it.
      const rest: Array<string | Buffer> = []; let chunk: string | Buffer | null;
      while ((chunk = read() as string | Buffer | null) !== null) rest.push(chunk);
      for (const chunk of rest.reverse()) source.unshift(chunk);
      const kept = typing ? current : pasteBegun(pending) ? pending : '';
      if (kept) source.unshift(kept);
      input.destroy();
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}
