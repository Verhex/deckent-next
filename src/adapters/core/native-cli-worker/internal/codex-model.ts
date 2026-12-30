import { workerRedactText } from '#adapters/core/native-connection/index.js';
import type { WorkerEvent } from '#domain/index.js';

const received = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z TRACE tungstenite::protocol: Received message /u;
const sending = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z TRACE tungstenite::protocol: Sending /u;
const diagnostic = /^(?:(?:bwrap|deckent-relay|prlimit): |(?:\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z )?ERROR )/u;
const logged = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z /u;
type End = Extract<WorkerEvent, { kind: 'session.ended' }>;

/** The isolated CLI has no shell tools. Trust its received-message envelope, never a substring of a frame or an assistant item. */
export function codexModelReader(pin: string, maxLine: number, budget: number, token: string, project?: (text: string) => string) {
  let start: string | null = null, open = false, incomplete = false, output = 0, measured = false;
  const used = new Set<string>();
  const name = (value: unknown) => typeof value === 'string' && /^[\w.:/-]+$/u.test(value)
    ? workerRedactText(project?.(value) ?? value, [token], 128) : '';
  // session.ended admits 16 distinct names. A full set already proves a substitution.
  const add = (model: string) => { if (used.size < 16) used.add(model); };
  function read(line: string) {
    const prefix = received.exec(line);
    // A ping or close is logged with the same words; every server event is a JSON object.
    if (!prefix || !line.startsWith('{', prefix[0].length)) return;
    let event: { type?: unknown; response?: { model?: unknown; usage?: { output_tokens?: unknown } | null } } | null;
    try { event = JSON.parse(line.slice(prefix[0].length)); } catch { incomplete = true; return; }
    if (event?.type !== 'response.created' && event?.type !== 'response.completed') return;
    const model = name(event.response?.model);
    if (!model) incomplete = true;
    if (event.type === 'response.created') {
      if (open) incomplete = true;
      open = true;
      if (model && (!start || start === pin)) start = model;
      else if (model && model !== start && model !== pin) add(model);
    } else {
      if (!open) incomplete = true;
      open = false;
      if (model) add(model);
      const tokens = event.response?.usage?.output_tokens;
      if (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0) { measured = true; output += tokens; }
      else if (event.response?.usage !== null) incomplete = true; // null: a warmup that generated nothing
    }
  }
  // A split or oversized frame must never donate a suffix to the next line or to retained stderr.
  let pending: Buffer[] = [], size = 0, tracing = false;
  function checkTruncated() {
    const prefix = Buffer.concat(pending, Math.min(size, 128)).toString('utf8');
    if (!sending.test(prefix) && !diagnostic.test(prefix)) incomplete = true;
    pending = [];
  }
  return {
    filterStderr(chunk: Buffer, keep: (bytes: Buffer) => void) {
      for (let offset = 0; offset < chunk.length;) {
        const newline = chunk.indexOf(10, offset), end = newline < 0 ? chunk.length : newline + 1;
        const part = chunk.subarray(offset, end);
        offset = end;
        if (size <= maxLine) pending.push(part);
        size += part.length;
        if (size > maxLine && pending.length) checkTruncated();
        if (newline < 0) break;
        if (size <= maxLine) {
          const bytes = pending.length === 1 ? part : Buffer.concat(pending, size);
          const prefix = bytes.toString('utf8', 0, 128);
          tracing ||= logged.test(prefix);
          // Before the first log line no prompt or answer exists: a plain line there is the CLI's own refusal to start.
          if (!tracing || diagnostic.test(prefix)) keep(Buffer.from(bytes));
          else if (!sending.test(prefix)) {
            budget -= size;
            if (budget < 0) incomplete = true;
            else read(bytes.toString('utf8'));
          }
        }
        pending = []; size = 0;
      }
    },
    notice(message: string) {
      if (message.startsWith('Falling back from WebSockets to HTTPS transport.')) incomplete = true;
      const reroute = /^model rerouted: (\S+) -> (\S+)(?: \(.*\))?$/u.exec(message);
      if (reroute) {
        const other = name(reroute[2] === pin ? reroute[1] : reroute[2]);
        if (other && other !== pin) add(other);
        else incomplete = true;
      }
    },
    finish(end: End) {
      // A websocket warmup or an early tool round cannot vouch for a later HTTPS generation.
      if (pending.length) checkTruncated();
      // Equal totals with the CLI's own count are what ties these lines to its turn: without a count nothing is proven.
      if (open || !measured || output !== end.tokens?.output) incomplete = true;
      return { startedModel: start, usedModels: [...used].filter(model => !incomplete || model !== pin) };
    },
  };
}
