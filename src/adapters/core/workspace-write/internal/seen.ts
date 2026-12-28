import { createHash } from 'node:crypto';
import { ABSENT_FILE_VERSION } from './files.js';

/** Lines `from`..`to` (1-based; `to` < `from` = none) of a file version a read returned unshortened, and how many lines the file has. */
export interface WorkspaceReadView { readonly rel: string; readonly version: string; readonly from: number; readonly to: number; readonly total: number }
/** The messages of one model call, as far as this record reads them. */
type ModelMessages = readonly { readonly role: string; readonly content?: string | null }[];
/** What shows a version: digests of the tool results that carried it. All of them must be in a model call's messages. */
interface SeenEntry { readonly version: string; readonly next: number; readonly whole: boolean; readonly evidence: readonly string[] }

/** Memory bounds only: what leaves first costs the model one more read. */
const SEEN_FILES_PER_SESSION = 1_024, SEEN_SESSIONS = 256, SEEN_RESULTS_PER_FILE = 64;
/** Characters of a version a tool result shows, and the least a call must repeat. */
export const SHOWN_VERSION_CHARS = 12;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const put = <T>(map: Map<string, T>, key: string, value: T, max: number) => {
  map.delete(key); map.set(key, value);
  for (const oldest of map.keys()) { if (map.size <= max) break; map.delete(oldest); }
};
const follow = (from: SeenEntry | null, text: string, change: Omit<SeenEntry, 'evidence'>): SeenEntry | null =>
  (from?.evidence.length ?? 0) < SEEN_RESULTS_PER_FILE ? { ...change, evidence: [...from?.evidence ?? [], digest(text)] } : null;

/** The file versions the turns of each conversation met. Only candidates: a turn takes one over when its own messages show it. Process memory, never a file. */
export class WorkspaceSeenFiles {
  private readonly sessions = new Map<string, Map<string, SeenEntry>>();
  constructor(private readonly perSession = SEEN_FILES_PER_SESSION, private readonly maxSessions = SEEN_SESSIONS) {}
  /** One turn's own record, opened with the messages the turn starts from. */
  turn(session: string, messages: ModelMessages) {
    return new WorkspaceSeenTurn(new Map(this.sessions.get(session)), messages, this.perSession, (rel, entry) => {
      const files = this.sessions.get(session) ?? new Map<string, SeenEntry>();
      put(files, rel, entry, this.perSession); put(this.sessions, session, files, this.maxSessions);
    });
  }
}

/**
 * The file versions the model of ONE turn could see (REV-376 P1). A whole-file write replaces everything, so it may only replace a version that the
 * model call which wrote it saw: a delivery or the person's own edit in between would otherwise be lost. A read counts from the next model call
 * whose messages hold its result (`modelCall`), never for a call written in the same answer; another turn of the conversation never adds to it. An
 * agent CLI makes its model calls itself and does not say where one ends, so there a read of the running turn counts only when the write repeats
 * the version the read's result showed. The turn's own writes count at once. A file read in consecutive ranges of one version counts as read once
 * the ranges reach its end; a part, an outline or a search alone never does.
 */
export class WorkspaceSeenTurn {
  private readonly pending = new Map<string, SeenEntry>();
  constructor(private readonly known: Map<string, SeenEntry>, messages: ModelMessages, private readonly max: number, private readonly keep: (rel: string, entry: SeenEntry) => void) { this.modelCall(messages); }
  /** A model call starts with these messages: what earlier results showed counts now, and what the messages no longer hold (compaction) does not. */
  modelCall(messages: ModelMessages) {
    for (const [rel, entry] of this.pending) put(this.known, rel, entry, this.max);
    this.pending.clear();
    if (!this.known.size) return;
    // A write's result is one line; an approver's note may follow it.
    const shown = new Set(messages.flatMap(({ role, content }) => role === 'tool' && content ? [digest(content), digest(content.split('\n', 1)[0]!)] : []));
    for (const [rel, entry] of this.known) if (!entry.evidence.every(result => shown.has(result))) this.known.delete(rel);
  }
  read(view: WorkspaceReadView, text: string) {
    const before = this.pending.get(view.rel) ?? this.known.get(view.rel), same = before?.version === view.version ? before : null;
    if (same?.whole) return;
    const reached = same?.next ?? 1, next = view.from <= reached ? Math.max(reached, view.to + 1) : reached;
    this.set(this.pending, view.rel, next > reached || view.total === 0 ? follow(same, text, { version: view.version, next, whole: next > view.total }) : same);
  }
  /** The turn's own write: `after` is known when the text is its own (a whole write) or when it knew the version it edited. */
  wrote(rel: string, before: string, after: string, whole: boolean, text: string) {
    const entry = { version: after, next: 1, whole: true };
    if (whole) { this.pending.delete(rel); return this.set(this.known, rel, follow(null, text, entry)); }
    for (const files of [this.known, this.pending]) {
      const from = files.get(rel);
      if (from?.whole && from.version === before) this.set(files, rel, follow(from, text, entry));
    }
  }
  /** `repeated`: the version the call itself names, from a result the model saw. */
  state(rel: string, version: string, repeated?: unknown): 'whole' | 'changed' | 'partial' | 'unread' | 'unconfirmed' {
    if (version === ABSENT_FILE_VERSION) return 'whole';
    const names = typeof repeated === 'string' && repeated !== '';
    if (names && !version.startsWith(repeated)) return 'changed';
    const known = this.known.get(rel), read = this.pending.get(rel);
    if (known?.whole && known.version === version) return 'whole';
    if (read?.whole && read.version === version) return names && repeated.length >= SHOWN_VERSION_CHARS ? 'whole' : 'unconfirmed';
    const latest = read ?? known;
    return !latest ? 'unread' : latest.version !== version ? 'changed' : 'partial';
  }
  private set(files: Map<string, SeenEntry>, rel: string, entry: SeenEntry | null) {
    if (!entry) { files.delete(rel); return; }
    put(files, rel, entry, this.max); this.keep(rel, entry);
  }
}
