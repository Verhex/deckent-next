import { type WorkLedgerEntry, notice, fillTemplate } from '#surfaces/core/terminal-ledger/index.js';

/** What the service did with one `@path` of a submitted line (T-L5 `@file`). */
export type WorklineMentionNote =
  | { readonly path: string; readonly status: 'attached'; readonly bytes: number; readonly totalBytes: number; readonly truncated: boolean }
  | { readonly path: string; readonly status: 'refused'; readonly reason: string };
/** `attachments`: the labelled, bounded file blocks, sent as the line's attachment message (267) just before the typed text (null: none attached). */
export interface WorklineMentionAttachment {
  readonly attachments: string | null;
  readonly notes: readonly WorklineMentionNote[];
}
/** Attaches the mentioned files through the runtime service; the surface itself reads no file. */
export type WorklineAttachMentions = (text: string, paths: readonly string[], signal: AbortSignal) => Promise<WorklineMentionAttachment>;
/** Templates with `{path}`, `{bytes}`, `{total}`, `{reason}`. */
export interface WorklineMentionLabels {
  readonly attached: string;
  readonly truncated: string;
  readonly refused: string;
}
// Until the catalog carries the templates the notice stays language-neutral: the path, a byte count or the typed refusal code.
const NEUTRAL: WorklineMentionLabels = { attached: '@{path} · {bytes} B', truncated: '@{path} · {bytes}/{total} B', refused: '@{path} · {reason}' };

export function mentionNotices(notes: readonly WorklineMentionNote[], labels: WorklineMentionLabels = NEUTRAL): readonly WorkLedgerEntry[] {
  return notes.map(note => note.status === 'refused'
    ? notice('error', fillTemplate(labels.refused, { path: note.path, reason: note.reason }))
    : notice('info', fillTemplate(note.truncated ? labels.truncated : labels.attached, { path: note.path, bytes: note.bytes, total: note.totalBytes })));
}

/** The attachment message of a chat line (267): its `@path` mentions attached through the port, with one notice per file; none or a failure:
 * null, and the line goes alone. */
export async function mentionAttachments(text: string, mentioned: readonly string[], attach: WorklineAttachMentions | undefined, signal: AbortSignal,
  push: (entries: readonly WorkLedgerEntry[]) => void, errorText: (error: unknown) => string, labels?: WorklineMentionLabels): Promise<string | null> {
  if (!mentioned.length || !attach) return null;
  try {
    const attached = await attach(text, mentioned, signal);
    push(mentionNotices(attached.notes, labels));
    return attached.attachments;
  } catch (error) {
    if (!signal.aborted) push([notice('error', errorText(error))]);
    return null;
  }
}
