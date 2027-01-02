import { randomUUID } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { link, lstat, mkdir, open, readdir, readlink, rename, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { GitWorkspaceOptions } from '#adapters/core/git-workspace/index.js';
import { withExclusiveFileLock } from '#adapters/core/file-lock/index.js';
import { makePrivateDirectory, readPrivateFile } from '#platform/index.js';
import { changesOnStarts, historyPathSchema, patchDigest, SnapshotBudget, WorkspacePatchError, type IntegrationDeliveryCommand, type IntegrationDeliveryPlan, type IntegrationDeliveryTarget, type IntegrationManifest, type IntegrationObservation, type PatchStarts,
  type IntegrationCommitMetadata, type PatchFile, type PatchLimits, type WorkspacePatch } from '#engine/index.js';
import { GitIntegrationDelivery } from './delivery.js';
import { hashStreaming } from './snapshot.js';
import format from './working-tree-format.json' with { type: 'json' };
// A partial or unreadable reversal is not evidence that the original write still stands.
export function rollbackStarted(root: string, ref: string) {
  if (!/^refs\/deckent\/deliveries\/[0-9a-f]{64}$/u.test(ref)) return true;
  try { return !!lstatSync(join(root, format.deliveries, basename(ref) + format.rollback, format.journal), { throwIfNoEntry: false }); }
  catch { return true; }
}
const DIRECTORY = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const code = (error: unknown) => (error as { code?: unknown } | null)?.code;
const unsafe = () => { throw new WorkspacePatchError('PATCH_UNSAFE'); };

type TreeFile = Readonly<{ bytes: Buffer; mode: '100644' | '100755'; permissions: number }>;
/** F2: why the reader refused a path (the base's `excluded` rule), named from the descriptor it opened; a symlink carries its target. */
export class TreeReadRefusal extends WorkspacePatchError { constructor(readonly reason: 'symlink' | 'special-file' | 'hard-link' | 'owner' | 'unsafe-path', readonly target?: Buffer) { super('PATCH_UNSAFE'); } }
/** A blob the caller already knows (A6-1: a HEAD entry); a file of its mode and size is only stream-hashed, never retained or charged to the byte budget. */
type KnownBlob = Readonly<{ mode: string; size: number; oid: string; algorithm: 'sha1' | 'sha256' }>;
/** One repository-relative file below `root`, opened through descriptors (no symlink, special file, hard link or foreign owner on the way);
 * null when it or a parent is absent. A file that changes while it is read is PATCH_CONFLICT. With `known`, a file whose Git blob id Deckent
 * computes equal to it is `'unchanged'` (no Git process hashes the file). */
export function readTreeFile(root: FileHandle, path: string, budget: SnapshotBudget): Promise<TreeFile | null>;
export function readTreeFile(root: FileHandle, path: string, budget: SnapshotBudget, known: KnownBlob | undefined): Promise<TreeFile | 'unchanged' | null>;
export async function readTreeFile(root: FileHandle, path: string, budget: SnapshotBudget, known?: KnownBlob): Promise<TreeFile | 'unchanged' | null> {
  budget.entry(); budget.path(path);
  const parts = path.split('/'); let parent = root; const opened: FileHandle[] = [];
  try {
    for (let index = 0; index < parts.length; index++) {
      const directory = index < parts.length - 1, at = `/proc/self/fd/${parent.fd}/${parts[index]}`;
      let handle: FileHandle;
      try { handle = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (directory ? constants.O_DIRECTORY : 0)); }
      catch (error) {
        if (code(error) === 'ENOENT') return null;
        throw directory || code(error) !== 'ELOOP' ? new TreeReadRefusal(!directory && code(error) === 'ENXIO' ? 'special-file' : 'unsafe-path') : new TreeReadRefusal('symlink', await readlink(at, { encoding: 'buffer' }).catch(() => undefined));
      }
      opened.push(handle); const before = await handle.stat();
      if (directory) { if (!before.isDirectory() || before.uid !== process.getuid!()) throw new TreeReadRefusal('unsafe-path'); parent = handle; continue; }
      const refused = !before.isFile() ? 'special-file' : before.nlink !== 1 ? 'hard-link' : before.uid !== process.getuid!() ? 'owner' : null;
      if (refused) throw new TreeReadRefusal(refused);
      const mode = before.mode & 0o111 ? '100755' as const : '100644' as const;
      if (known && known.mode === mode && known.size === before.size) {
        const hashed = await hashStreaming(handle, before.size, known.algorithm, budget), settled = await handle.stat();
        if (hashed.offset !== before.size || settled.size !== before.size || before.ctimeMs !== settled.ctimeMs || before.mtimeMs !== settled.mtimeMs || settled.nlink !== 1)
          throw new WorkspacePatchError('PATCH_CONFLICT');
        if (hashed.oid === known.oid) return 'unchanged';
      }
      budget.size(before.size);
      const bytes = Buffer.alloc(before.size); let offset = 0;
      while (offset < bytes.length) {
        budget.time(); const read = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!read.bytesRead) break; offset += read.bytesRead;
      }
      const after = await handle.stat();
      if (offset !== before.size || after.size !== before.size || before.ctimeMs !== after.ctimeMs || before.mtimeMs !== after.mtimeMs || after.nlink !== 1)
        throw new WorkspacePatchError('PATCH_CONFLICT');
      return { bytes, mode, permissions: before.mode & 0o7777 };
    }
    throw new TreeReadRefusal('unsafe-path');
  } finally { for (const handle of opened.reverse()) await handle.close(); }
}
// The patch knows only the Git mode. The private journal also knows the local bits observed before the take.
type Observed = (Pick<PatchFile, 'digest' | 'mode'> & { readonly permissions?: number | undefined }) | null; type Read = (path: string) => Promise<TreeFile | null>;
/** R1 (Astra 3017): a file moved aside that stays in the checkout (journal directory on another filesystem), with the state it was compared at. */
type SetAside = { path: string; expected: Observed; atMs: number }; type Custody = { journal: string; kept: string[]; setAside: SetAside[] };
const observedSchema = z.strictObject({ digest: z.string(), mode: z.enum(['100644', '100755']), permissions: z.int().min(0).max(0o777).optional() })
  .refine(file => file.permissions === undefined || Boolean(file.permissions & 0o111) === (file.mode === '100755')).nullable();
/** F3 (A6-5): every journal path is a well-formed repository path (no `..`, `.` or empty part) and its token a UUID before any of them is walked; other fields are kept as written. */
const journalSchema = z.looseObject({ schemaVersion: z.literal([format.journalVersion, format.legacyJournalVersion]), state: z.unknown(), setAside: z.array(z.strictObject({ path: z.string(), expected: observedSchema, atMs: z.number() })).optional(),
  changes: z.array(z.looseObject({ path: historyPathSchema, token: z.string().regex(new RegExp(`^${format.uuid}$`, 'u')).optional(), before: observedSchema, after: observedSchema })) });
type JournalChange = { path: string; before: Observed; after: Observed };
const observed = (file: Observed, permissions?: number): Observed => file && { digest: file.digest, mode: file.mode, permissions };
const matchesPatch = (file: Observed, patch: Observed) => file?.digest === patch?.digest && file?.mode === patch?.mode;
function deliveryPermissions(file: TreeFile | null, mode: PatchFile['mode']) {
  if (file?.mode === mode) return file.permissions;
  const bits = file?.permissions ?? 0o644; // New files and explicit Git mode changes keep the existing creation / toggle rules.
  return mode === '100755' ? bits | 0o111 : bits & ~0o111;
}
const holds = (file: TreeFile | null | false, expected: Observed) =>
  file === null ? expected === null : !!file && expected !== null && file.mode === expected.mode && (expected.permissions === undefined || file.permissions === expected.permissions) && patchDigest(file.bytes) === expected.digest;
const names = (token: string) => ['.tmp', '.aside', '.ours'].map(suffix => `${format.aside}${token}${suffix}`) as [string, string, string];
const JOURNAL = /^[0-9a-f]{64}(\.rollback)?$/;
const unsupported = (path: string) => new WorkspacePatchError('PATCH_WORKING_TREE_RECORD_UNSUPPORTED', undefined, { path });
async function directoryOf(root: FileHandle, path: string, create: boolean, handles: FileHandle[]) {
  let parent = root;
  for (const part of path.split('/').slice(0, -1)) {
    const at = `/proc/self/fd/${parent.fd}/${part}`;
    if (create) await mkdir(at).catch((error: unknown) => { if (code(error) !== 'EEXIST') unsafe(); });
    try { parent = await open(at, DIRECTORY); } catch (error) { if (!create && code(error) === 'ENOENT') return null; unsafe(); }
    handles.push(parent); if ((await parent.stat()).uid !== process.getuid!()) unsafe();
  }
  return parent;
}
/** F1 (Astra 3015): an entry Deckent moved aside from `path` goes back only by a no-clobber link (a filled name is never written over: it is kept and
 * named) and leaves only while it holds `expected`, as the very inode into the journal directory; R1 (Astra 3017): on another filesystem it is never
 * unlinked: it stays, named in the journal and to the person, and Deckent never deletes it (lead, Astra 3019). */
function entries(parent: FileHandle, path: string, read: Read, custody: Custody) {
  const dir = path.slice(0, path.lastIndexOf('/') + 1), name = path.slice(dir.length), at = (entry: string) => `/proc/self/fd/${parent.fd}/${entry}`;
  const same = (entry: string, expected: Observed) => read(dir + entry).then(file => holds(file, expected), () => false);
  const retire = (entry: string, expected: Observed) => rename(at(entry), join(custody.journal, entry))
    .catch((error: unknown) => { if (code(error) !== 'EXDEV') throw error; custody.setAside.push({ path: dir + entry, expected, atMs: Date.now() }); });
  const recover = async (entry: string, expected: Observed) => {
    try { await link(at(entry), at(name)); } catch (error) {
      if (code(error) === 'ENOENT') return;
      const [moved, held] = code(error) === 'EEXIST' ? await Promise.all([lstat(at(entry)), lstat(at(name))]) : [];
      if (moved && held && moved.ino === held.ino && moved.dev === held.dev) return unlink(at(entry)); // a crash between the link back and its unlink
      if (code(error) === 'EEXIST' && await same(entry, expected)) return retire(entry, expected);
      custody.kept.push(dir + entry); return;
    }
    await unlink(at(entry));
  };
  return { at, name, same, retire, recover };
}
const syncDirectory = async (directory: string) => { const handle = await open(directory, DIRECTORY); try { await handle.sync(); } finally { await handle.close(); } };
async function record(directory: string, name: string, data: string | Uint8Array) {
  const temporary = join(directory, `.${randomUUID()}.tmp`), file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
  await rename(temporary, join(directory, name)); await syncDirectory(directory);
}
/** Owner 2026-11-05 (R9p): a person's yes writes the accepted patch into the checkout's files (nothing in their repository), one delivery or rollback at a
 * time per checkout, never over or unlinking a file saved meanwhile; `publish`/`rollback` return the files set aside (R1, Astra 3017) for the person's
 * note. Protocol, crash recovery and limits: ARCHITECTURE approval-and-delivery.md "Working-tree delivery"; plan and diff are `delegate`'s. */
export class GitWorkingTreeDelivery implements IntegrationDeliveryTarget {
  readonly application = 'working-tree' as const;
  private readonly delegate: GitIntegrationDelivery; private readonly pending: string;
  constructor(private readonly options: GitWorkspaceOptions, private readonly limits: PatchLimits,
    private readonly starts?: (patch: WorkspacePatch) => Promise<PatchStarts | null>) { this.delegate = new GitIntegrationDelivery(options); this.pending = join(options.workspaceRoot, format.pending, patchDigest(options.sourceRoot)); }
  plan(command: IntegrationDeliveryCommand, manifest: IntegrationManifest, patch: WorkspacePatch, metadata: IntegrationCommitMetadata) { return this.delegate.plan(command, manifest, patch, metadata); }
  describe(from: string, to: string) { return this.delegate.describe(from, to); }
  /** The plan's reference names this delivery's private journal (a rollback's: beside it); never written to the person's repository. */
  private journal(ref: string, suffix = '') { return join(this.options.workspaceRoot, format.deliveries, ref.slice(ref.lastIndexOf('/') + 1) + suffix); }
  async delivered(plan: IntegrationDeliveryPlan) { return (await this.journalAt(this.journal(plan.ref)))?.state === 'written'; }
  /** A delivery's journal (null when absent), private and bounded (each path at most five times, escaped at most twice, plus its fixed fields; the
   * buffer is the size seen, a file grown since is PATCH_CORRUPT). R3017: a record of another version or form is an explicit refusal, never settled or written over. */
  private async journalAt(directory: string) {
    const path = join(directory, format.journal), seen = await lstat(path).catch((error: unknown) => { if (code(error) === 'ENOENT') return null; throw new WorkspacePatchError('PATCH_CORRUPT'); });
    const bound = this.limits.maxEntries * (format.journalEntry.pathCopies * this.limits.maxPathBytes + format.journalEntry.fixedBytes);
    const bytes = seen && await readPrivateFile(path, bound, { mode: 'mask' }).catch(() => { throw new WorkspacePatchError('PATCH_CORRUPT'); });
    if (!bytes) return null;
    if (bytes.length > seen!.size) throw new WorkspacePatchError('PATCH_CORRUPT');
    let text: unknown; try { text = JSON.parse(bytes.toString('utf8')); } catch { throw new WorkspacePatchError('PATCH_CORRUPT'); }
    const journal = journalSchema.safeParse(text); if (!journal.success) throw unsupported(directory);
    const { schemaVersion, state, changes } = journal.data;
    // v2 had only Git modes. A v3 writer must know both sides before it takes anything from the checkout.
    for (const { before, after } of changes) {
      if (schemaVersion === format.legacyJournalVersion ? before?.permissions !== undefined || after?.permissions !== undefined
        : (after && after.permissions === undefined) || (state === 'writing' && before && before.permissions === undefined)) throw unsupported(directory);
    }
    return journal.data;
  }
  /** Replaying an interrupted delivery must report the original paths before a new observation can hide them. */
  async recoverPublication(plan: IntegrationDeliveryPlan, patch: WorkspacePatch) {
    const directory = this.journal(plan.ref), journal = await this.journalAt(directory);
    if (!journal) return;
    if (journal.ref !== plan.ref || journal.commit !== plan.commit) throw unsupported(directory);
    const starts = await this.starts?.(patch); // the same read grants as a fresh observation, including the starts
    if (journal.state === 'writing') await this.locked(async () => [], directory);
    if (journal.state !== 'partial' || !Array.isArray(journal.written)) return;
    const written = new Set(journal.written);
    if (journal.changes.some(row => written.has(row.path) && (row.before?.permissions !== undefined ||
      !starts?.written.get(row.path)?.some(file => matchesPatch(file, row.after))))) this.reportPartial(directory, journal);
  }
  private reportPartial(directory: string, journal: z.infer<typeof journalSchema>) {
    if (!Array.isArray(journal.written) || !Array.isArray(journal.kept) || journal.kept.some(path => !historyPathSchema.safeParse(path).success)
      || journal.setAside?.some(row => !historyPathSchema.safeParse(row.path).success)) throw unsupported(directory);
    const paths = journal.changes.map(row => row.path), written = new Set(journal.written), done = paths.filter(path => written.has(path));
    if (written.size !== journal.written.length || done.length !== written.size) throw unsupported(directory);
    throw this.stopped(paths, done, { journal: directory, kept: journal.kept, setAside: journal.setAside ?? [] });
  }
  /** An old preflight recorded only inherited paths as written. An actual take recorded the original permissions. */
  async remaining(plan: IntegrationDeliveryPlan, patch: WorkspacePatch, present?: ReadonlyMap<string, PatchFile | null>) {
    const journal = await this.journalAt(this.journal(plan.ref));
    if (journal?.state !== 'partial' || journal.schemaVersion !== format.journalVersion || journal.ref !== plan.ref || journal.commit !== plan.commit || !Array.isArray(journal.written)
      || !journal.written.length || journal.setAside?.length || !Array.isArray(journal.kept) || journal.kept.length) return false;
    const inherited = new Set(journal.written);
    const pending = journal.changes.filter(row => !inherited.has(row.path));
    const resume = inherited.size === journal.written.length && pending.length > 0 && pending.length === patch.changes.length && pending.length + inherited.size === journal.changes.length
      && journal.changes.every(row => !inherited.has(row.path) || row.before?.permissions === undefined
        && (!present || present.has(row.path) && matchesPatch(row.after, present.get(row.path)!)))
      && pending.every((row, i) => row.path === patch.changes[i]!.path && matchesPatch(row.before, patch.changes[i]!.before)
        && matchesPatch(row.after, patch.changes[i]!.after));
    // A new observation can omit a file written before the crash. Only the journal knows the original two lists.
    if (!resume) this.reportPartial(this.journal(plan.ref), journal);
    return resume;
  }
  publish(plan: IntegrationDeliveryPlan, _manifest: IntegrationManifest, patch: WorkspacePatch, observation?: IntegrationObservation) {
    return this.locked(async deadline => {
      const directory = this.journal(plan.ref), journal = await this.journalAt(directory);
      if (journal?.state === 'written') return [];
      const effective = observation?.effective;
      if (journal && journal.changes.length !== patch.changes.length && (!await this.remaining(plan, patch, effective?.alreadyPresent)
        || !effective?.alreadyPresent)) throw unsupported(directory);
      return this.write(plan, directory, patch.changes, deadline, undefined, effective?.alreadyPresent, effective?.permissions);
    });
  }
  async writtenFiles(plan: IntegrationDeliveryPlan) {
    const directory = this.journal(plan.ref), journal = await this.journalAt(directory);
    if (journal?.state !== 'written' || journal.ref !== plan.ref || journal.commit !== plan.commit) throw unsupported(directory);
    return journal.changes;
  }
  /** Reconstruct the exact delivery from its private journal, even if the project files have changed since. */
  async writtenPatch(plan: IntegrationDeliveryPlan, patch: WorkspacePatch): Promise<WorkspacePatch> {
    const directory = this.journal(plan.ref), saved = await this.writtenFiles(plan);
    const matches = (changes: WorkspacePatch['changes']) => changes.length === saved.length && changes.every(({ path, before, after }, i) =>
      saved[i]!.path === path && matchesPatch(saved[i]!.before, before) && matchesPatch(saved[i]!.after, after));
    if (matches(patch.changes)) return patch;
    const starts = await this.starts?.(patch);
    if (!starts?.held?.length) throw unsupported(directory);
    const paths = new Map(saved.map(row => [row.path, row])), inherited = new Set<string>(), arrived = new Map<string, PatchFile | null>(), reversals = new Map<string, PatchFile | null>();
    for (const start of starts.held) for (const { path, after } of start.changes) {
      const row = paths.get(path);
      if (!row && patch.changes.some(change => change.path === path && matchesPatch(change.after, after))) inherited.add(path);
      if (row && matchesPatch(row.before, after)) {
        arrived.set(path, after);
        const undone = starts.undone?.get(path);
        if (undone) reversals.set(path, undone.first);
      }
    }
    const changes = changesOnStarts(patch, arrived, reversals).filter(({ path }) => !inherited.has(path));
    if (!matches(changes)) throw unsupported(directory);
    return { ...patch, changes };
  }
  async rollbackReceipt(plan: IntegrationDeliveryPlan, patch: WorkspacePatch) {
    const undo = this.journal(plan.ref, format.rollback), previous = await this.journalAt(undo);
    if (!previous) return null;
    if (previous.ref !== plan.ref || previous.commit !== plan.commit || previous.changes.length !== patch.changes.length
      || previous.changes.some(({ path, before, after }, i) => path !== patch.changes[i]!.path
        || !matchesPatch(before, patch.changes[i]!.after) || !matchesPatch(after, patch.changes[i]!.before))) throw unsupported(undo);
    return previous.state === 'written' ? (previous.setAside ?? []).map(entry => entry.path) : null;
  }
  /** Puts back what a written delivery replaced: the inverse patch through the same writer (every path must still hold the delivery's `after`). */
  rollback(plan: IntegrationDeliveryPlan, patch: WorkspacePatch, settlement?: { replay(): boolean; seal(): void }) {
    return this.locked(async deadline => {
      const directory = this.journal(plan.ref), journal = await this.journalAt(directory);
      if (journal?.state !== 'written') throw new WorkspacePatchError('PATCH_WORKING_TREE_NOT_WRITTEN');
      if (journal.ref !== plan.ref || journal.commit !== plan.commit || journal.changes.length !== patch.changes.length) throw unsupported(directory);
      const inverse = patch.changes.map(({ path, before, after }, index) => {
        const saved = journal.changes[index]!;
        if (saved.path !== path || !matchesPatch(saved.before, before) || !matchesPatch(saved.after, after)) throw unsupported(directory);
        return { path, before: after, after: before };
      });
      // Recheck after the card and seal before releasing the checkout. A later delivery can have identical bytes.
      const previous = await this.rollbackReceipt(plan, patch);
      if (settlement?.replay()) {
        if (!previous) throw new WorkspacePatchError('PATCH_CORRUPT');
        return null;
      }
      const written = previous ? null : await this.write(plan, this.journal(plan.ref, format.rollback), inverse, deadline, journal.changes);
      settlement?.seal();
      return written;
    });
  }
  /** B1-12 (owner 2026-11-09): one delivery or rollback at a time per checkout, under the shared kernel lock (freed when its holder dies; bounded wait). */
  private async locked<T>(work: (deadline: number) => Promise<T>, only?: string) {
    if (process.platform !== 'linux') throw new WorkspacePatchError('PATCH_WORKING_TREE_UNSUPPORTED');
    const locks = join(this.options.workspaceRoot, format.locks), lock = join(locks, patchDigest(this.options.sourceRoot));
    await makePrivateDirectory(locks);
    // A legacy writer may still hold the directory or have stopped mid-write. Never take over or settle its work.
    if ((await lstat(lock).catch(() => null))?.isDirectory()) throw new WorkspacePatchError('PATCH_WORKING_TREE_LEGACY_LOCK', undefined, { path: lock });
    const held = await withExclusiveFileLock(lock, { waitMs: this.options.timeoutMs, pollMs: format.lockPollMs });
    if (!held) throw new WorkspacePatchError('PATCH_WORKING_TREE_BUSY');
    // R2 (Astra 3017): a writer enters durable custody (`pending`) before its journal reads `writing`, so under the lock such a journal is a dead holder's:
    // every holder first settles those (an entry goes once its journal no longer reads `writing`); then the work, with its own full time budget.
    try {
      let stop: unknown = null;
      for (const name of (await readdir(this.pending).catch((error: unknown) => { if (code(error) === 'ENOENT') return [] as string[]; throw unsupported(this.pending); })).filter(name => JOURNAL.test(name))) {
        const directory = join(this.options.workspaceRoot, format.deliveries, name);
        if (only && only !== directory) continue;
        await this.settle(directory, Date.now() + this.options.timeoutMs).catch((error: unknown) => { stop ??= error; });
        if (await this.journalAt(directory).then(journal => journal?.state !== 'writing', () => false)) await unlink(join(this.pending, name));
      }
      if (stop) throw stop;
      return await work(Date.now() + this.options.timeoutMs);
    } finally { held.release(); }
  }
  /** A gone holder's `writing` journal: what its crash left beside a name is recovered first, then every path is classified in full, never completed blindly. */
  private async settle(directory: string, deadline: number) {
    const journal = await this.journalAt(directory); if (journal?.state !== 'writing') return;
    const changes = journal.changes, custody: Custody = { journal: directory, kept: [], setAside: [] }, seen = [];
    const root = await open(this.options.sourceRoot, DIRECTORY), read = (path: string) => readTreeFile(root, path, new SnapshotBudget(this.limits, deadline));
    try {
      for (const change of changes) {
        const handles: FileHandle[] = [], token = change.token ?? null;
        try {
          const parent = token && await directoryOf(root, change.path, false, handles).catch(() => null);
          if (token && parent) {
            const [temp, aside, ours] = names(token), { at: entry, recover } = entries(parent, change.path, read, custody);
            await unlink(entry(temp)).catch(() => undefined); await recover(aside, change.before); await recover(ours, change.after);
          }
        } finally { for (const handle of handles.reverse()) await handle.close(); }
        seen.push({ change, file: await read(change.path).catch(() => false as const) });
      }
    } finally { await root.close(); }
    const paths = changes.map(change => change.path), written = seen.filter(({ change, file }) => holds(file, change.after)).map(({ change }) => change.path);
    const before = seen.every(({ change, file }) => holds(file, change.before));
    await record(directory, format.journal, JSON.stringify({ ...journal, state: written.length === changes.length ? 'written' : before ? 'interrupted' : 'partial', written,
      kept: custody.kept, setAside: [...journal.setAside ?? [], ...custody.setAside] }));
    if (custody.kept.length || (written.length !== changes.length && !before)) throw this.stopped(paths, written, custody);
  }
  private stopped(paths: readonly string[], written: readonly string[], custody: Custody) {
    const params = { written: written.join(', '), pending: paths.filter(path => !written.includes(path)).join(', ') }, kept = [...custody.kept, ...custody.setAside.map(entry => entry.path)];
    return kept.length ? new WorkspacePatchError('PATCH_WORKING_TREE_KEPT', undefined, { ...params, kept: kept.join(', ') }) : new WorkspacePatchError('PATCH_WORKING_TREE_PARTIAL', undefined, params);
  }
  private async write(plan: IntegrationDeliveryPlan, directory: string, changes: WorkspacePatch['changes'], deadline: number, original?: readonly JournalChange[], present?: ReadonlyMap<string, PatchFile | null>, permissions?: ReadonlyMap<string, number>) {
    const carried = (await this.journalAt(directory))?.setAside ?? [], custody: Custody = { journal: directory, kept: [], setAside: [...carried] };
    const root = await open(this.options.sourceRoot, DIRECTORY), read = (path: string) => readTreeFile(root, path, new SnapshotBudget(this.limits, deadline));
    const written: string[] = [], paths = changes.map(change => change.path), custodian = join(this.pending, basename(directory));
    // F2: each path's full before/after state and the token naming what it moves aside, so a crash settles with the writer's own equality.
    const journaled: (JournalChange & { token: string })[] = [];
    const note = (state: string) => record(directory, format.journal, JSON.stringify({ schemaVersion: format.journalVersion, state, ref: plan.ref,
      commit: plan.commit, paths, written, kept: custody.kept, setAside: custody.setAside, changes: journaled }));
    try {
      for (const [path, expected] of present ?? []) {
        const file = await read(path);
        if (file && file.permissions & 0o7000) throw new WorkspacePatchError('PATCH_UNSAFE');
        if (!holds(file, observed(expected, permissions?.get(path)))) throw new WorkspacePatchError('PATCH_CONFLICT');
      }
      const pending = [];
      for (const change of changes) pending.push({ change, file: await read(change.path) });
      if (pending.some(({ file }) => file && file.permissions & 0o7000)) throw new WorkspacePatchError('PATCH_UNSAFE'); // B2-6 (owner 2026-11-09): never a setuid, setgid or sticky file
      const done: string[] = [];
      for (const [index, { change, file }] of pending.entries()) {
        if (permissions?.has(change.path) && permissions.get(change.path) !== file?.permissions) throw new WorkspacePatchError('PATCH_CONFLICT');
        const saved = original?.[index];
        // Matching bytes and Git mode cannot prove the original permissions, even when rollback would write nothing.
        if (saved?.before && saved.before.permissions === undefined && saved.before.mode !== saved.after?.mode)
          throw unsupported(this.journal(plan.ref));
        const already = holds(file, saved ? saved.before : change.after);
        if (already) done.push(change.path);
        const before = observed(change.before, saved?.after?.permissions ?? (already ? undefined : file?.permissions));
        const after = observed(change.after, saved?.before?.permissions ?? (change.after && !already ? deliveryPermissions(file, change.after.mode) : file?.permissions));
        journaled.push({ path: change.path, token: randomUUID(), before, after });
      }
      await makePrivateDirectory(directory);
      // The files are the evidence: all `after` = written (a resumed delivery); `before`/`after` mixed = an interrupted one, never completed blindly.
      if (done.length === paths.length) { written.push(...paths); await note('written'); return []; }
      if (!pending.every(({ change, file }, index) => holds(file, journaled[index]!.before) || done.includes(change.path))) throw new WorkspacePatchError(original ? 'PATCH_WORKING_TREE_CHANGED' : 'PATCH_CONFLICT');
      if (done.length) { written.push(...done); await note('partial'); throw this.stopped(paths, done, { ...custody, setAside: [] }); }
      for (const [index, { file }] of pending.entries()) if (file) await record(directory, `${format.original}${index}`, file.bytes);
      await makePrivateDirectory(this.pending); await writeFile(custodian, '', { mode: 0o600 }); await syncDirectory(this.pending); await syncDirectory(join(this.pending, '..'));
      await note('writing');
      for (const [index, change] of journaled.entries()) {
        try {
          await this.replace(root, change, changes[index]!.after?.text, read, custody); written.push(change.path);
          if (custody.kept.length) throw new WorkspacePatchError('PATCH_WORKING_TREE_KEPT'); // written, but a file it moved aside stays beside it (named below)
        } catch (error) {
          await note('partial').then(() => unlink(custodian)).catch(() => undefined);
          throw written.length || custody.kept.length || custody.setAside.length > carried.length ? this.stopped(paths, written, { ...custody, setAside: custody.setAside.slice(carried.length) }) : error;
        }
      }
      await note('written'); await unlink(custodian); return custody.setAside.slice(carried.length).map(entry => entry.path);
    } finally { await root.close(); }
  }
  /** F1 (Astra 3015): one path, taken aside by an atomic rename and compared, then the new file placed by a no-clobber link; a file saved meanwhile goes back
   * to its name and nothing is written for it (PATCH_CONFLICT), a write into the taken file through an open handle puts it back over ours. */
  private async replace(root: FileHandle, change: JournalChange & { token: string }, text: string | undefined, read: Read, custody: Custody) {
    const handles: FileHandle[] = [];
    try {
      const parent = (await directoryOf(root, change.path, true, handles))!, [temp, aside, ours] = names(change.token);
      const { at, name, same, retire, recover } = entries(parent, change.path, read, custody), conflict = new WorkspacePatchError('PATCH_CONFLICT');
      try {
        if (change.after) {
          if (text === undefined || change.after.permissions === undefined) throw new WorkspacePatchError('PATCH_CORRUPT');
          const file = await open(at(temp), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          try { await file.writeFile(text); await file.chmod(change.after.permissions); await file.sync(); }
          finally { await file.close(); }
        }
        if (change.before) {
          await rename(at(name), at(aside)).catch((error: unknown) => { throw code(error) === 'ENOENT' ? conflict : error; });
          if (!await same(aside, change.before)) { await recover(aside, change.before); throw conflict; }
        }
        if (change.after) {
          await link(at(temp), at(name)).catch(async (error: unknown) => { if (change.before) await recover(aside, change.before); throw code(error) === 'EEXIST' ? conflict : error; });
          await unlink(at(temp));
        }
        if (change.before && !await same(aside, change.before)) {
          if (change.after) await rename(at(name), at(ours)).catch((error: unknown) => { if (code(error) !== 'ENOENT') throw error; });
          if (change.after && await same(ours, change.after)) { await recover(aside, change.before); await retire(ours, change.after); }
          else { if (change.after) await recover(ours, change.after); await recover(aside, change.before); }
          throw conflict;
        }
        if (change.before) await retire(aside, change.before);
        await parent.sync();
      } finally { await unlink(at(temp)).catch(() => undefined); }
    } finally { for (const handle of handles.reverse()) await handle.close(); }
  }
}
