import { ABSENT_FILE_VERSION } from './files.js';

/** Lines `from`..`to` (1-based; `to` < `from` = none) of a file version a read returned unshortened, and how many lines the file has. */
export interface WorkspaceReadView { readonly rel: string; readonly version: string; readonly from: number; readonly to: number; readonly total: number }

/** Memory bounds only: what leaves first costs the model one more read. */
const SEEN_FILES_PER_SESSION = 1_024, SEEN_SESSIONS = 256;

/**
 * The file versions each conversation has read completely or written itself (REV-376 P1). A whole-file write replaces everything, so it may only
 * replace a version its author saw: a delivery or the person's own edit in between would otherwise be lost. Process memory, never a file: after a
 * restart the model reads again. Bounded; what leaves first only costs another read. A file read in consecutive ranges of one version counts as
 * read once the ranges reach its end; a part, an outline or a search alone never does.
 */
export class WorkspaceSeenFiles {
  private readonly sessions = new Map<string, Map<string, { readonly version: string; readonly next: number; readonly whole: boolean }>>();
  constructor(private readonly perSession = SEEN_FILES_PER_SESSION, private readonly maxSessions = SEEN_SESSIONS) {}
  read(session: string, view: WorkspaceReadView) {
    const known = this.sessions.get(session)?.get(view.rel), same = known?.version === view.version ? known : null;
    if (same?.whole) return;
    const reached = same?.next ?? 1, next = view.from <= reached ? Math.max(reached, view.to + 1) : reached;
    this.set(session, view.rel, { version: view.version, next, whole: next > view.total });
  }
  /** The conversation's own write: `after` is known when the text is its own (a whole write) or when it knew the version it edited. */
  wrote(session: string, rel: string, before: string, after: string, whole: boolean) {
    if (whole || this.state(session, rel, before) === 'whole') this.set(session, rel, { version: after, next: 1, whole: true });
  }
  state(session: string, rel: string, version: string): 'whole' | 'changed' | 'partial' | 'unread' {
    if (version === ABSENT_FILE_VERSION) return 'whole';
    const known = this.sessions.get(session)?.get(rel);
    return !known ? 'unread' : known.version !== version ? 'changed' : known.whole ? 'whole' : 'partial';
  }
  private set(session: string, rel: string, entry: { readonly version: string; readonly next: number; readonly whole: boolean }) {
    const files = this.sessions.get(session) ?? new Map();
    this.sessions.delete(session); this.sessions.set(session, files); files.delete(rel); files.set(rel, entry);
    for (const oldest of files.keys()) { if (files.size <= this.perSession) break; files.delete(oldest); }
    for (const oldest of this.sessions.keys()) { if (this.sessions.size <= this.maxSessions) break; this.sessions.delete(oldest); }
  }
}
