import { withToolErrorClass, toolErrorClass } from '#capabilities/index.js';
import { makePrivateDirectory, optionalField, persistedString, persistedInteger } from '#platform/index.js';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AgentToolSpec, EffectTargetRef, OperationDescriptor } from '#domain/index.js';
import { EffectTargetError, type EffectApplyRequest, type EffectTarget } from '#engine/index.js';
import type { WorkspaceScope } from '#adapters/core/workspace-read/index.js';
import { ABSENT_FILE_VERSION, EMPTY_DIRECTORY_VERSION, WORKSPACE_WRITE_MAX_FILE_BYTES, WorkspaceWriteError, deleteWorkspaceFile, fileContentVersion, readWritableDirectory,
  readWritableFile, removeWorkspaceDirectory, resolveWritable, writablePath, missingWorkspaceParents, ensureWorkspaceParents,
  temporaryPresent, writeAttemptTemporary, writeWorkspaceFile, type WritablePath, type WriteScope, type WritePhase } from './files.js';
import { unifiedDiff } from './diff.js';
import { isWriteApprovalFloored } from './floor.js';

/**
 * Effect identity of one file edit call (Astra 2113): the turn, the call's position in it (model round, index in the response), the
 * exact arguments and the planned version. A replay of the same call is the same C11 effect; a later call writing the same change
 * after the file returned to the same content is another effect, never answered with the first write's stored result.
 */
export const agentFileEffectCommandId = (scopeId: string, turnId: string, execution: { readonly round: number; readonly index: number }, argsDigest: string,
  beforeVersion: string) => createHash('sha256').update(`agent-file-effect:2\0${scopeId}\0${turnId}\0${execution.round}\0${execution.index}\0${argsDigest}\0${beforeVersion}`).digest('hex');

export const WORKSPACE_FILE_TARGET_KIND = 'workspace-file';
/** Core operation of an agent edit (catalog data in code for the built-in Core target; Enterprise catalogs may add their own). */
export const WORKSPACE_FILE_WRITE_OPERATION = Object.freeze({ schemaVersion: 1 as const, operation: Object.freeze({ id: 'workspace.file.write', version: 1 }),
  targetKind: WORKSPACE_FILE_TARGET_KIND, effectClass: 'write' as const, approval: 'policy' as const, precondition: 'record-version' as const,
  compensation: null, inputMaxBytes: 1_048_576 });

/** F1 (B5): `folders` are the missing folders the decision saw above the file (outermost first); only those are created, before the write. */
const inputSchema = z.strictObject({ content: z.string(), folders: z.array(persistedString(z.string().min(1).max(4096))).min(1).max(64).optional() });
/**
 * SHELL-OVERLAY: one entry of a sandbox write set (the same `workspace.file.write@1`, a target-internal input form): write the bytes the
 * sandboxed command left in the overlay upper directory at `ref.id` (verified against `digest`, permission bits `mode`), or remove the file.
 * The content never rides the input (the ledger keeps only the input's digest either way); only a target constructed with that upper
 * directory accepts this form — the edit tools' target refuses it.
 */
const writeSetInputSchema = z.strictObject({ writeSet: z.discriminatedUnion('change', [
  z.strictObject({ change: z.literal('write'), digest: z.string().regex(/^[0-9a-f]{64}$/), mode: persistedInteger().min(0).max(0o777) }),
  z.strictObject({ change: z.literal('delete') }),
  // An empty directory the command removed (its files' removals are their own entries, applied first); version `empty-directory`.
  z.strictObject({ change: z.literal('rmdir') }),
]) });
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
/** The bytes of `rel` under the (private, settled) upper directory, opened one component at a time with no link followed. */
async function readUpperFile(upper: string, rel: string, maxBytes: number): Promise<Buffer | null> {
  const segments = rel.split('/');
  let current = await open(upper, DIRECTORY_FLAGS);
  try {
    for (let i = 0; i < segments.length; i++) {
      const last = i === segments.length - 1;
      const next = await open(`/proc/self/fd/${current.fd}/${segments[i]}`, last ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : DIRECTORY_FLAGS);
      await current.close(); current = next;
    }
    const info = await current.stat();
    if (!info.isFile() || info.size > maxBytes) return null;
    return await current.readFile();
  } catch { return null; } finally { await current.close().catch(() => undefined); }
}
/** Journal v2 (Astra 2094 R1): the attempt's own evidence. v1 files (content-equality recovery) were never live and read as unknown. */
const journalSchema = z.strictObject({ schemaVersion: z.literal(2), rel: z.string(), expected: z.string(), next: z.string(), temporary: persistedString(z.string().min(1)),
  state: z.enum(['prepared', 'committed', 'aborted', 'escaped']), escapedTo: z.string().nullable() });
type Journal = z.infer<typeof journalSchema>;

/**
 * The project's files as a C11 effect target (T-L4 slice 2). A record is a workspace-relative path resolved only through the
 * workspace scope (never absolute, never outside, never a denied path); its version is the sha256 of the file's bytes, or `absent`.
 * A write is conditional on that version and atomic. Each attempt journals its own phases under the wire key in the target's private
 * directory (atomic, 0600): `prepared` with a unique temporary name before the temporary file exists, then `committed` after the
 * rename, or `aborted` before the temporary file is removed, or `escaped` when the parent left the workspace during the write.
 * `lookup` decides from that evidence, never from content (Astra 2094 R1, 2100): committed → applied; aborted or no journal → absent;
 * prepared with its temporary file still present → absent (the rename did not happen; the resend removes that file first); prepared
 * with the temporary file gone → unknown, whatever the file holds (`prepared` is journaled before the temporary file exists, so a
 * crash right there and a crash after the rename look the same, and an external writer may have put the same bytes in place);
 * escaped or unreadable → unknown (never a blind retry).
 */
export class WorkspaceFileTarget implements EffectTarget {
  readonly kind = WORKSPACE_FILE_TARGET_KIND;
  /** `createMode`: permission bits of a file a write creates (the scratch area's 0600), else the project default 0644; `maxFileBytes`:
   * largest file read or written, else WORKSPACE_WRITE_MAX_FILE_BYTES. */
  constructor(private readonly scope: WriteScope, private readonly journalDirectory: string,
    private readonly options: { readonly createMode?: number; readonly maxFileBytes?: number;
      /** SHELL-OVERLAY: the settled overlay upper directory of one sandbox write set; only then is the `writeSet` input form accepted. */
      readonly writeSet?: { readonly upper: string } } = {}) {}
  private get maxBytes() { return this.options.maxFileBytes ?? WORKSPACE_WRITE_MAX_FILE_BYTES; }
  identity() { return `workspace-file:${this.scope.root}`; }
  /** F1 (B5): a file whose parent chain ends in missing folders (none denied, none a link) reads `absent`; null otherwise. */
  private async unparented(ref: EffectTargetRef) {
    const target = writablePath(this.scope, ref.id);
    if (!target.ok || target.rel !== ref.id) return null;
    const resolved = await resolveWritable(this.scope, ref.id);
    if (resolved.ok || resolved.error !== 'parent-not-found') return null;
    const missing = await missingWorkspaceParents(this.scope, target.rel);
    return missing?.length ? missing : null;
  }
  private async writable(ref: EffectTargetRef) {
    const target = await resolveWritable(this.scope, ref.id);
    if (!target.ok || target.rel !== ref.id) throw new EffectTargetError('EFFECT_TARGET_REJECTED');
    return target;
  }
  private async version(target: Extract<WritablePath, { ok: true }>) {
    // SHELL-OVERLAY: a write-set target also records directories (empty or not); the edit tools' target keeps refusing them.
    if (this.options.writeSet) {
      const directory = await readWritableDirectory(this.scope, target).catch(() => { throw new EffectTargetError('EFFECT_TARGET_REJECTED'); });
      if (directory !== null) return directory;
    }
    const current = await readWritableFile(this.scope, target, this.maxBytes);
    if (!current.ok) throw new EffectTargetError('EFFECT_TARGET_REJECTED');
    return current.version;
  }
  private journal = (key: string) => join(this.journalDirectory, `${z.string().regex(/^[0-9a-f]{64}$/).parse(key)}.json`);
  private async readJournal(key: string): Promise<Journal | 'missing' | null> {
    try { return journalSchema.parse(JSON.parse(await readFile(this.journal(key), 'utf8'))); }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : null; }
  }
  /** Atomic journal replacement (temporary file, fsync, rename, directory fsync): a crash leaves the old or the new record, never a torn one. */
  private async writeJournal(key: string, record: Journal) {
    const path = this.journal(key), temporary = `${path}.${process.pid}.tmp`;
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(JSON.stringify(record)); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, path);
    const directory = await open(this.journalDirectory, constants.O_RDONLY | constants.O_DIRECTORY);
    try { await directory.sync(); } finally { await directory.close(); }
  }
  async observe(ref: EffectTargetRef) {
    if (!this.options.writeSet && await this.unparented(ref)) return { version: ABSENT_FILE_VERSION };
    return { version: await this.version(await this.writable(ref)) };
  }
  private async change(request: EffectApplyRequest): Promise<{ readonly bytes: Buffer | null; readonly mode?: number; readonly directory?: true; readonly folders?: readonly string[] } | null> {
    const edit = inputSchema.safeParse(request.input);
    if (edit.success) return { bytes: Buffer.from(edit.data.content, 'utf8'), ...optionalField('folders', edit.data.folders) };
    const entry = writeSetInputSchema.safeParse(request.input), upper = this.options.writeSet?.upper;
    if (!entry.success || !upper) return null;
    if (entry.data.writeSet.change === 'rmdir') return request.expectedVersion === EMPTY_DIRECTORY_VERSION ? { bytes: null, directory: true } : null;
    if (entry.data.writeSet.change === 'delete') return request.expectedVersion === ABSENT_FILE_VERSION || request.expectedVersion === EMPTY_DIRECTORY_VERSION ? null : { bytes: null };
    const bytes = await readUpperFile(upper, request.target.id, this.maxBytes);
    return bytes && fileContentVersion(bytes) === entry.data.writeSet.digest ? { bytes, mode: entry.data.writeSet.mode } : null;
  }
  async apply(request: EffectApplyRequest) {
    const change = request.expectedVersion === null ? null : await this.change(request);
    if (!change || request.expectedVersion === null) throw new EffectTargetError('EFFECT_TARGET_REJECTED');
    const bytes = change.bytes;
    if (bytes && bytes.length > this.maxBytes) throw new EffectTargetError('EFFECT_TARGET_REJECTED');
    // F1 (B5): exactly the decided missing folders are made (one component at a time, no link followed); any other missing one refuses.
    const missing = change.folders && request.expectedVersion === ABSENT_FILE_VERSION ? await this.unparented(request.target) : null;
    if (missing) {
      const decided = new Set(change.folders), mode = this.options.createMode === undefined ? 0o755 : (this.options.createMode | 0o100) & 0o700;
      if (!missing.every(folder => decided.has(folder)) || !await ensureWorkspaceParents(this.scope, request.target.id, () => mode, folder => decided.has(folder))) {
        throw new EffectTargetError('EFFECT_TARGET_REJECTED');
      }
    }
    const target = await this.writable(request.target);
    // A stale precondition is refused before anything is journaled, so it leaves no trace a later lookup could misread.
    if (await this.version(target) !== request.expectedVersion) throw new EffectTargetError('EFFECT_TARGET_PRECONDITION');
    await makePrivateDirectory(this.journalDirectory);
    const earlier = await this.readJournal(request.idempotencyKey);
    // Only a resend after `absent` reaches here with a journal; anything else about this key is not a fresh attempt.
    if (earlier === null || (typeof earlier === 'object' && earlier.state !== 'prepared' && earlier.state !== 'aborted')) {
      throw new EffectTargetError('EFFECT_TARGET_UNKNOWN');
    }
    // A removal is journaled with `next: absent` (a write's next version is always a content digest); its temporary name is never created.
    const record = { schemaVersion: 2 as const, rel: target.rel, expected: request.expectedVersion, next: bytes ? fileContentVersion(bytes) : ABSENT_FILE_VERSION,
      temporary: writeAttemptTemporary(target.name), escapedTo: null };
    const phase = (next: WritePhase) => this.writeJournal(request.idempotencyKey, { ...record, state: next.state,
      escapedTo: next.state === 'escaped' ? next.where : null });
    const { createMode, maxFileBytes } = this.options;
    try {
      if (change.directory) {
        await removeWorkspaceDirectory(this.scope, target, { phase });
        return { version: ABSENT_FILE_VERSION };
      }
      if (!bytes) {
        await deleteWorkspaceFile(this.scope, target, request.expectedVersion, { phase, ...(maxFileBytes ? { maxFileBytes } : {}) });
        return { version: ABSENT_FILE_VERSION };
      }
      return { version: await writeWorkspaceFile(this.scope, target, request.expectedVersion, bytes,
        { temporary: record.temporary, stale: typeof earlier === 'object' ? earlier.temporary : null, phase, ...optionalField('createMode', createMode),
          ...(maxFileBytes ? { maxFileBytes } : {}), ...(change.mode !== undefined ? { mode: change.mode } : {}) }) };
    } catch (error) {
      if (error instanceof WorkspaceWriteError) {
        throw new EffectTargetError(error.code === 'precondition' ? 'EFFECT_TARGET_PRECONDITION' : error.code === 'rejected' ? 'EFFECT_TARGET_REJECTED' : 'EFFECT_TARGET_UNKNOWN', { cause: error });
      }
      throw new EffectTargetError('EFFECT_TARGET_UNKNOWN', { cause: error });
    }
  }
  async lookup(ref: EffectTargetRef, idempotencyKey: string) {
    const journal = await this.readJournal(idempotencyKey);
    if (journal === 'missing') return { status: 'absent' as const };
    if (journal === null || journal.rel !== ref.id) return null;
    if (journal.state === 'committed') return { status: 'applied' as const, version: journal.next };
    if (journal.state === 'aborted') return { status: 'absent' as const };
    if (journal.state === 'escaped') return null;
    // A removal that reached `prepared` is unknown: an absent file does not say who removed it, a present one may be a re-creation.
    if (journal.next === ABSENT_FILE_VERSION) return null;
    const target = await resolveWritable(this.scope, ref.id);
    if (!target.ok || target.rel !== ref.id) return null;
    // The temporary file is the only causal evidence a `prepared` attempt leaves; the file's content is not (Astra 2100).
    return await temporaryPresent(this.scope, target, journal.temporary) === true ? { status: 'absent' as const } : null;
  }
}

/**
 * Where an agent's file-writing tool writes (T-L4 edits; SCR-A scratch): the Core operation and its effect target, how a call is planned,
 * whether a planned path is on the approval floor, the effect target id of a planned path (unique in the installation: the store's busy
 * check is per target kind and id) and how the result names it. The composition runs every area through one C11 effect path.
 */
export interface WorkspaceEditArea {
  readonly operation: OperationDescriptor;
  plan(tool: string, args: Record<string, unknown>): Promise<WorkspaceEditPlan>;
  floored(rel: string): boolean;
  targetId(rel: string): string;
  target(journalDirectory: string): EffectTarget;
  shown(rel: string): string;
}
/** The project workspace as an edit area: `workspace.file.write@1` on `workspace-file`, the approval floor, paths as the model gave them. */
export function projectEditArea(workspace: WorkspaceScope, editDenied?: WriteScope['editDenied']): WorkspaceEditArea {
  const scope = editDenied ? { ...workspace, editDenied } : workspace;
  return Object.freeze({ operation: WORKSPACE_FILE_WRITE_OPERATION, plan: (tool: string, args: Record<string, unknown>) => planWorkspaceEdit(scope, tool, args),
    floored: isWriteApprovalFloored, targetId: (rel: string) => rel, target: (journal: string) => new WorkspaceFileTarget(scope, journal), shown: (rel: string) => rel });
}

/** The edit tools (T-L4). Arguments are exact strings: `old_string` must match exactly once unless `replace_all`. */
export const WORKSPACE_EDIT_TOOL_SPECS: readonly AgentToolSpec[] = Object.freeze([
  { name: 'edit_file', version: 1, toolClass: 'edit' as const, description: 'Replace an exact text in an existing UTF-8 file of the project. '
    + 'old_string must match exactly once (include enough surrounding lines), unless replace_all is true. Read the file first. '
    + 'The change is shown to the owner as a diff before it is written; the write fails if the file changed since it was read.',
  inputSchema: { type: 'object', required: ['path', 'old_string', 'new_string'], properties: { path: { type: 'string', description: 'Workspace-relative path' },
    old_string: { type: 'string', description: 'Exact text to replace' }, new_string: { type: 'string', description: 'Replacement text' },
    replace_all: { type: 'boolean', description: 'Replace every occurrence' } } } },
  { name: 'write_file', version: 1, toolClass: 'edit' as const, description: 'Create a new UTF-8 file or replace a whole file of the project with content. '
    + 'Prefer edit_file for changes to existing files. Shown to the owner as a diff before it is written.',
  inputSchema: { type: 'object', required: ['path', 'content'], properties: { path: { type: 'string', description: 'Workspace-relative path' },
    content: { type: 'string', description: 'The complete new file content' } } } },
]);

export type WorkspaceEditPlan = { readonly ok: true; readonly rel: string; readonly beforeVersion: string; readonly before: string | null; readonly after: string; readonly preview: string;
  readonly added: number; readonly removed: number;
  /** F1 (B5): folders a write_file creates above the file (outermost first); absent when the parent exists. */ readonly folders?: readonly string[] }
  | { readonly ok: false; readonly error: string };

// Keep the original terminators for comparison, counting CRLF, CR and LF as read_file does.
function lineOffsets(text: string) {
  const offsets = new Uint32Array(text.length + 1);
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n' && text[i] !== '\r') continue;
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    offsets[++count] = i + 1;
  }
  if (offsets[count] !== text.length) offsets[++count] = text.length;
  return offsets.subarray(0, count + 1);
}

// read_file shows LF for all three endings. Only suggest a separator when it is unambiguous.
function lineEndingHint(text: string, old: string): string {
  if (!/[\r\n]/u.test(old)) return '';
  const crlf = text.includes('\r\n'), cr = /\r(?!\n)/u.test(text), lf = /(?<!\r)\n/u.test(text);
  if (Number(crlf) + Number(cr) + Number(lf) > 1) return 'Mixed line endings. Edit one line at a time.';
  if (!crlf && !cr && !lf) return 'No line break here. Edit one line at a time.';
  if (lf && !old.includes('\r')) return '';
  const name = crlf ? 'CRLF' : cr ? 'CR' : 'LF', separator = crlf ? '\\r\\n' : cr ? '\\r' : '\\n';
  return `The file uses ${name} line endings; send ${separator} between lines, or edit one line at a time.`;
}

// Model-facing protocol only. Never quote the candidate or use it to plan a write.
function missingEditHint(before: string, old: string): string {
  const search = () => {
    const ending = lineEndingHint(before, old);
    return 'old_string not found; search with read_file pattern' + (ending ? `. ${ending}` : ', copy the exact lines and try again.');
  };
  const wanted = lineOffsets(old), line = (i: number) => old.slice(wanted[i], wanted[i + 1]);
  let first = 0;
  while (first < wanted.length - 1 && !line(first).trim()) first++;
  if (first === wanted.length - 1) return search();
  const anchor = line(first).trim(), offsets = lineOffsets(before), count = offsets.length - 1;
  const actual = (i: number) => before.slice(offsets[i], offsets[i + 1]);
  let best = 0, winner = -1;
  for (let i = 0; i < count; i++) {
    const candidate = actual(i).trim();
    let prefix = 0;
    while (prefix < anchor.length && anchor[prefix] === candidate[prefix]) prefix++;
    if (prefix > best) { best = prefix; winner = i; }
    else if (prefix === best) winner = -1;
  }
  const compact = (text: string) => text.replace(/\s+/gu, '');
  const weak = best < 8 || best * 2 < anchor.length;
  // Early spacing changes can break even a long anchor. Require a unique whitespace-only match then.
  if (weak) {
    const key = compact(anchor);
    if (key.length < 8) return search();
    winner = -1;
    for (let i = 0; i < count; i++) {
      if (actual(i).length < key.length || compact(actual(i)) !== key) continue;
      if (winner >= 0) return search();
      winner = i;
    }
  }
  if (winner < 0) return search();

  const start = winner - first, end = Math.min(count, start + wanted.length - 1);
  const block = before.slice(offsets[Math.max(0, start)], offsets[end]);
  const whitespace = compact(block) === compact(old);
  if (weak && !whitespace) return search();
  let diff = start;
  while (diff >= 0 && diff < end && actual(diff) === line(diff - start)) diff++;
  // Prefer a later content difference over incidental indentation or line endings.
  if (!whitespace) {
    while (diff >= 0 && diff < end && compact(actual(diff)) === compact(line(diff - start))) diff++;
  }
  const mismatch = Math.max(1, Math.min(diff + 1, count));
  const from = Math.max(1, Math.min(winner, mismatch), mismatch - 8), to = Math.min(count, end + 1, mismatch + 8);
  const ending = lineEndingHint(block, old);
  if (ending) return `old_string not found; near ${winner + 1}, differs at ${mismatch}. read_file lines ${from}-${to}. ${ending}`;
  const hint = `old_string not found; the closest text starts at line ${winner + 1} and differs at line ${mismatch}`;
  return whitespace ? `${hint} (whitespace only). Read lines ${from}-${to} with read_file and retry verbatim.`
    : `${hint}. Read lines ${from}-${to} with read_file, copy them exactly and try again.`;
}

/**
 * The file change an edit call proposes, computed from the file as it is now: its version (the write's precondition), the new
 * content and a bounded diff for the approval card. Nothing is written here. `replace` never interprets `$` patterns.
 */
export async function planWorkspaceEdit(scope: WriteScope, tool: string, args: Record<string, unknown>,
  maxFileBytes = WORKSPACE_WRITE_MAX_FILE_BYTES): Promise<WorkspaceEditPlan> {
  let target = await resolveWritable(scope, args['path']), folders: string[] = [];
  // F1 (B5): a new file under missing folders is planned with those folders (none denied, none a link), like every edit tool does.
  if (!target.ok && target.error === 'parent-not-found' && tool === 'write_file') {
    const path = writablePath(scope, args['path']), missing = path.ok ? await missingWorkspaceParents(scope, path.rel) : null;
    if (path.ok && missing?.length) { target = path; folders = missing; }
  }
  if (!target.ok) return withToolErrorClass({ ok: false as const, error: target.error }, toolErrorClass(target) === 'limit' ? 'limit' : 'ordinary');
  const current = folders.length ? { ok: true as const, version: ABSENT_FILE_VERSION, bytes: null } : await readWritableFile(scope, target, maxFileBytes);
  if (!current.ok) return withToolErrorClass({ ok: false as const, error: current.error }, toolErrorClass(current));
  let before: string | null = null;
  if (current.bytes) {
    try { before = new TextDecoder('utf-8', { fatal: true }).decode(current.bytes); } catch { return withToolErrorClass({ ok: false as const, error: 'not-utf8-text' }, 'ordinary'); }
  }
  let after: string;
  if (tool === 'write_file') {
    if (typeof args['content'] !== 'string') return withToolErrorClass({ ok: false as const, error: 'invalid-arguments' }, 'ordinary');
    after = args['content'];
  } else if (tool === 'edit_file') {
    const old = args['old_string'], replacement = args['new_string'];
    if (before === null) return withToolErrorClass({ ok: false as const, error: 'not-found (use write_file to create a file)' }, 'ordinary');
    if (typeof old !== 'string' || typeof replacement !== 'string' || old === '') return withToolErrorClass({ ok: false as const, error: 'invalid-arguments' }, 'ordinary');
    const parts = before.split(old);
    if (parts.length === 1) return withToolErrorClass({ ok: false as const, error: missingEditHint(before, old) }, 'ordinary');
    if (parts.length > 2 && args['replace_all'] !== true) return withToolErrorClass({ ok: false as const, error: `old_string matches ${parts.length - 1} places; add surrounding lines or set replace_all` }, 'ordinary');
    after = args['replace_all'] === true ? parts.join(replacement) : before.slice(0, before.indexOf(old)) + replacement + before.slice(before.indexOf(old) + old.length);
  } else return withToolErrorClass({ ok: false as const, error: 'unknown-tool' }, 'session');
  if (after === before) return withToolErrorClass({ ok: false as const, error: tool === 'edit_file'
    ? 'no change: old_string and new_string are identical. Nothing was written. Retry with the edited text in new_string.'
    : 'no change: the file already has this content. Nothing was written. Send different content, or continue if this is what you want.' }, 'ordinary');
  if (Buffer.byteLength(after, 'utf8') > maxFileBytes) return withToolErrorClass({ ok: false as const, error: 'too-large' }, 'limit');
  // NF-8: a trailing newline is not a phantom line (the delivery stat's reading), unless it is the only difference; the two header lines are not counted.
  const trim = (before === null || before.endsWith('\n')) && after.endsWith('\n'), ending = (text: string) => /\r?\n$|\r$/u.exec(text)?.[0];
  const diff = unifiedDiff(target.rel, trim ? before?.slice(0, -1) ?? null : before, trim ? after.slice(0, -1) : after), lines = diff.split('\n').slice(2);
  // The last line shown lost its LF to the split; its CR is that line's end, unless the file itself ends in a bare CR or its ending changes.
  const preview = ending(after) !== '\r' && ending(before ?? after) === ending(after) ? diff.replace(/\r$/u, '') : diff;
  return { ok: true, rel: target.rel, beforeVersion: current.version === ABSENT_FILE_VERSION ? ABSENT_FILE_VERSION : current.version, before, after, preview,
    added: lines.filter(line => line.startsWith('+')).length, removed: lines.filter(line => line.startsWith('-')).length, ...(folders.length ? { folders } : {}) };
}
