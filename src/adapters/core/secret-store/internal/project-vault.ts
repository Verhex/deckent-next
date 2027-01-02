import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isAbsent as missing, DeckentError, ErrorRegistry, PRIVATE_PERMISSION_MASK, PrivateFileError, publishBoundText, readPrivateFile, sha256, withCheckedLock } from '#platform/index.js';
import { inspectFilesystemIdentity, sameRecordedDisk } from '#adapters/core/installation-files/index.js';
import { CORE_SECRET_GRANT_STORE_ID, DECK_FILE, PROJECT_VAULT, assessProjectVaultOwnership, emptySecretGrantFile, newerProjectVaultRecord, projectVaultClaimed, projectVaultEvidence, projectVaultHandover,
  projectVaultKey, projectVaultRecordSchema, secretGrantFileSchema, type ProjectVaultAnchor, type ProjectVaultEvidence, type ProjectVaultLocation, type ProjectVaultRecord,
  type SecretGrant, type SecretGrantFile, type SecretProjectTarget, type SecretGrantStoreContext, type SecretGrantStoreFactory } from '#engine/index.js';

const unsafe = (path: string) => ErrorRegistry.createError('SECRET_STORE_UNSAFE', { params: { path } });

export async function directoryLocation(path: string): Promise<ProjectVaultLocation | null> {
  try {
    const canonicalRoot = await realpath(path), info = await stat(canonicalRoot, { bigint: true });
    return info.isDirectory() && info.ino !== 0n ? { canonicalRoot, device: String(info.dev), inode: String(info.ino) } : null;
  } catch { return null; }
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * Astra REVISE 2706 P2-2: the handover's strict observation of the recorded owner's data root. `gone` only when proven: the path does not resolve
 * (ENOENT, ENOTDIR) or it resolves to another path/inode; `uncertain` for a device-only difference; `present` for the recorded identity; `unknown` for any other error (EACCES, EIO,
 * ELOOP, …) — never read as gone. Other consumers keep `directoryLocation`.
 */
export async function observeOwnerRoot(location: ProjectVaultLocation): Promise<'present' | 'gone' | 'unknown' | 'uncertain'> {
  const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException | null)?.code));
  try {
    const canonicalRoot = await realpath(location.canonicalRoot), info = await stat(canonicalRoot, { bigint: true });
    if (!info.isDirectory() || canonicalRoot !== location.canonicalRoot || String(info.ino) !== location.inode) return 'gone';
    return String(info.dev) === location.device ? 'present' : 'uncertain';
  } catch (error) { return absent(error) ? 'gone' : 'unknown'; }
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * The Git repository a project root belongs to, read from its `.git` (no Git process, no inherited Git environment):
 * - `none`: no `.git` at the root; `main`: `.git` is the repository directory (the main working tree);
 * - `linked`: a worktree whose `.git` file names `<common>/worktrees/<name>`, whose `commondir` names `<common>` and whose `gitdir` back-link
 *   names this very `.git` file — `mainWorkTree` is the repository's main working tree (null for a bare repository: each worktree keeps its own vault);
 * - `foreign`: any other `.git` file, among them a copied worktree folder (its back-link names the original), refused as not this repository's.
 */
export type ProjectRepository = { readonly kind: 'none' } | { readonly kind: 'foreign'; /** The repository its `.git` file names is gone: a worktree whose main tree moved. */ readonly lost?: true }
  | { readonly kind: 'main' | 'linked'; readonly repository: ProjectVaultLocation; readonly mainWorkTree: string | null };
export async function projectRepository(projectRoot: string): Promise<ProjectRepository> {
  const root = await realpath(projectRoot), dotGit = join(root, '.git');
  const info = await lstat(dotGit).catch((error: unknown) => { if (missing(error)) return null; throw error; });
  if (!info) return { kind: 'none' };
  if (info.isDirectory()) {
    const repository = await directoryLocation(dotGit);
    return repository ? { kind: 'main', repository, mainWorkTree: root } : { kind: 'foreign' };
  }
  try {
    if (!info.isFile()) return { kind: 'foreign' };
    const match = /^gitdir: (.+)$/mu.exec((await readFile(dotGit, 'utf8')).slice(0, 4_096));
    if (!match) return { kind: 'foreign' };
    const gitdir = await realpath(resolve(root, match[1]!.trim())).catch((error: unknown) => { if (missing(error)) return null; throw error; });
    if (gitdir === null) return { kind: 'foreign', lost: true };
    const common = await realpath(resolve(gitdir, (await readFile(join(gitdir, 'commondir'), 'utf8')).trim()));
    const back = await realpath(resolve(gitdir, (await readFile(join(gitdir, 'gitdir'), 'utf8')).trim()));
    const repository = await directoryLocation(common);
    if (!repository || basename(dirname(gitdir)) !== 'worktrees' || dirname(dirname(gitdir)) !== common || back !== dotGit) return { kind: 'foreign' };
    const main = basename(common) === '.git' && await realpath(join(dirname(common), '.git')).catch(() => null) === common ? dirname(common) : null;
    return { kind: 'linked', repository, mainWorkTree: main };
  } catch { return { kind: 'foreign' }; }
}

/** `<global root>/project-secrets/<key>/`: the project vault, its ownership record and its grants. `prepare` creates it (0700) for a writer;
 * a reader never creates anything (absent: null). Not a directory of this user without group or other bits (no getuid: never, owner decision
 * A23) → `SECRET_STORE_UNSAFE`, nothing read. Its real path is not compared (owner B2-18: a linked home folder is accepted as today). */
export async function projectVaultDirectory(globalRoot: string, anchor: Pick<ProjectVaultAnchor, 'installationId' | 'projectId'>, prepare: boolean, check = unchecked): Promise<string | null> {
  const parent = join(globalRoot, PROJECT_VAULT.directory), directory = join(parent, projectVaultKey(anchor));
  if (prepare) {
    await check();
    await mkdir(globalRoot, { recursive: true, mode: 0o700 });
    for (const path of [parent, directory]) await mkdir(path, { mode: 0o700 }).catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
    await check();
  }
  const info = await lstat(directory).catch((error: unknown) => { if (missing(error)) return null; throw unsafe(directory); });
  if (!info) return null;
  if (!info.isDirectory() || (info.mode & PRIVATE_PERMISSION_MASK) !== 0 || info.uid !== process.getuid?.()) throw unsafe(directory);
  return directory;
}

/** One private JSON record of the vault directory (KG12 F1): absent → null; not a private single-link file, too large, changed while read or
 * unreadable → `reason`. */
async function readRecord(path: string, maxBytes: number): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string }> {
  try {
    const bytes = await readPrivateFile(path, maxBytes, { mode: 'mask' });
    return { ok: true, value: bytes === null ? null : JSON.parse(bytes.toString('utf8')) as unknown };
  } catch (error) {
    const reason = error instanceof PrivateFileError ? error.reason : null;
    return { ok: false, reason: reason === 'unsafe' ? 'not-private' : reason === 'too-large' ? reason : error instanceof SyntaxError ? 'invalid' : 'unreadable' };
  }
}
type FolderCheck = () => Promise<void>;
const unchecked: FolderCheck = async () => {};
/** Owner decision A27: the checked vault folder is kept (never created here); replaced through the held folder while `check` holds. */
const writeRecord = (path: string, value: unknown, check: FolderCheck) => publishBoundText(path, `${JSON.stringify(value, null, 2)}\n`, check);

const recordPath = (directory: string) => join(directory, PROJECT_VAULT.projectFile);
const ownershipLost = (directory: string, anchor: Pick<ProjectVaultAnchor, 'projectRoot'>) => ErrorRegistry.createError('SECRET_PROJECT_VAULT_OWNERSHIP_LOST', { params: { project: anchor.projectRoot, record: recordPath(directory) } });
/** The ownership record: `absent` (no file), the parsed record, or `lost` — present but JSON null, unparsable or no valid record (never trusted).
 * A record of a later version is refused for every caller. */
async function loadOwnership(directory: string): Promise<ProjectVaultRecord | 'absent' | 'lost'> {
  const path = recordPath(directory);
  if (!await lstat(path).then(() => true, (error: unknown) => { if (missing(error)) return false; throw unsafe(directory); })) return 'absent';
  const read = await readRecord(path, PROJECT_VAULT.projectMaxBytes);
  if (!read.ok) { if (read.reason === 'invalid') return 'lost'; throw unsafe(directory); }
  if (newerProjectVaultRecord(read.value)) throw ErrorRegistry.createError('SECRET_PROJECT_VAULT_NEWER', { params: { directory } });
  const parsed = projectVaultRecordSchema.safeParse(read.value);
  return parsed.success ? parsed.data : 'lost';
}
/** Whether the vault directory holds anything besides an ownership record being written (its lock and temporary): a key, a grant, any file. */
async function vaultHasContent(directory: string): Promise<boolean> {
  const own = PROJECT_VAULT.projectFile;
  return (await readdir(directory)).some(entry => entry !== own && entry !== `${own}.write-lock` && !entry.startsWith(`.${own}.`));
}
/** The digest of the machine that the vault's own project proves now; null without a verified one. Asked only when a decision or a record needs it. */
type ProvenMachine = () => Promise<string | null>;
const noMachine: ProvenMachine = async () => null;
/** What a record written now keeps of the place, to know it again under another device number. */
async function evidenceNow(anchor: ProjectVaultAnchor, machine: ProvenMachine): Promise<ProjectVaultEvidence> {
  const disk = async (location: ProjectVaultLocation | null) => {
    const seen = location && await inspectFilesystemIdentity(location.canonicalRoot, location);
    return seen?.status === 'available' ? seen.identity : null;
  };
  return { machineDigest: await machine(), binding: await disk(anchor.binding), repository: await disk(anchor.repository) };
}
/** The evidence of now for a record that stays at its place: a disk that was known is kept while it cannot be read; null when another one is found there. */
async function strengthened(record: ProjectVaultRecord, anchor: ProjectVaultAnchor, machine: ProvenMachine): Promise<ProjectVaultEvidence | null> {
  const known = projectVaultEvidence(record), now = await evidenceNow(anchor, machine);
  if ((['binding', 'repository'] as const).some(place => known[place] && now[place] && !isDeepStrictEqual(known[place], now[place]))) return null;
  return { ...now, binding: now.binding ?? known.binding, repository: now.repository ?? known.repository };
}
/** A record that differs from the asking project by device numbers alone: `same` when the recorded machine is the proven one now, `unproven` when the
 * record names no machine, `other` for another or unproven machine now, or for a disk that is known and not found. */
async function renumberedOwner(record: ProjectVaultRecord, anchor: ProjectVaultAnchor, machine: ProvenMachine): Promise<'same' | 'unproven' | 'other'> {
  const evidence = projectVaultEvidence(record);
  for (const place of ['binding', 'repository'] as const) if (evidence[place] && anchor[place]
    && !await sameRecordedDisk({ filesystemIdentity: evidence[place] }, anchor[place].canonicalRoot)) return 'other';
  if (evidence.machineDigest === null) return 'unproven';
  return evidence.machineDigest === await machine() ? 'same' : 'other';
}
/** `unknown`, `uncertain`: the recorded place of another project folder; `unproven`, `machine`: this very place under another number. */
const unobservable = (record: ProjectVaultRecord, reason: 'unknown' | 'uncertain' | 'unproven' | 'machine') => ErrorRegistry.createError('SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE', {
  params: { project: record.anchor.projectRoot, reason } });
/** The record of a vault that `anchor` owns, or null for a new empty one; anything else is refused. */
async function ownedRecord(directory: string, anchor: ProjectVaultAnchor, machine: ProvenMachine): Promise<ProjectVaultRecord | null> {
  // Astra REVISE 2702 P1-B: only a truly new EMPTY vault is claimed automatically; a vault with content whose record is missing, null or invalid
  // (a partial restore, a hand edit) is refused for readers and writers alike until an explicit handover — never read, never re-claimed.
  const record = await loadOwnership(directory);
  if (record === 'lost' || (record === 'absent' && await vaultHasContent(directory))) throw ownershipLost(directory, anchor);
  if (record === 'absent') return null;
  const ownership = assessProjectVaultOwnership(record, anchor);
  if (ownership === 'renumbered') {
    const owner = await renumberedOwner(record, anchor, machine);
    if (owner !== 'same') throw unobservable(record, owner === 'unproven' ? owner : 'machine');
  }
  if (ownership === 'claimed') throw await observeOwnerRoot(record.anchor.binding) === 'uncertain' ? unobservable(record, 'uncertain') : projectVaultClaimed(anchor);
  return record;
}
/**
 * The ownership check of a vault for the anchor that asks now (law audit BLOCKER). A reader of an existing vault (`claim: false`) only checks;
 * the first writer (`claim: true`) records the anchor under the config write lock. A record of another data root or repository is
 * `SECRET_PROJECT_VAULT_CLAIMED`: a copy never opens the original's vault. An existing record is never changed here.
 */
export async function admitProjectVault(directory: string, anchor: ProjectVaultAnchor, claim: boolean, nowMs: number, lockTimeoutMs: number, check = unchecked, machine = noMachine): Promise<void> {
  if (await ownedRecord(directory, anchor, machine) || !claim) return;
  await withCheckedLock(recordPath(directory), async () => {
    if (await ownedRecord(directory, anchor, machine)) return;
    await writeRecord(recordPath(directory), projectVaultRecordSchema.parse({ schemaVersion: 2, anchor, firstSeenAtMs: nowMs, handedOverAtMs: null, evidence: await evidenceNow(anchor, machine) }), check);
  }, lockTimeoutMs, check);
}
/** Only for a write that was already allowed and recorded: a vault that is still at its exact recorded place, but whose record names no machine, gets the
 * evidence of now, unless a known disk is not the one found. The place itself and the times stay as recorded. */
export async function recordProjectVaultEvidence(directory: string, anchor: ProjectVaultAnchor, lockTimeoutMs: number, machine: ProvenMachine, check = unchecked): Promise<void> {
  const improved = async () => {
    const record = await ownedRecord(directory, anchor, machine);
    if (!record) throw ownershipLost(directory, anchor);
    if (projectVaultEvidence(record).machineDigest !== null || assessProjectVaultOwnership(record, anchor) !== 'match') return null;
    const evidence = await strengthened(record, anchor, machine);
    return evidence && (record.schemaVersion === 1 || evidence.machineDigest !== null) ? projectVaultRecordSchema.parse({ ...record, schemaVersion: 2, evidence }) : null;
  };
  if (!await improved()) return;
  await withCheckedLock(recordPath(directory), async () => { const next = await improved(); if (next) await writeRecord(recordPath(directory), next, check); }, lockTimeoutMs, check);
}
const recordDigest = (record: ProjectVaultRecord) => sha256(JSON.stringify(record));
/** What the handover card is about: the record it would change, and whether it reopens this very place. A vault that no card can open refuses here. */
export async function inspectProjectVaultHandover(directory: string, anchor: ProjectVaultAnchor, machine: ProvenMachine): Promise<NonNullable<SecretProjectTarget['vault']>> {
  const record = await loadOwnership(directory);
  if (record === 'lost' || record === 'absent') throw ownershipLost(directory, anchor);
  const owner = assessProjectVaultOwnership(record, anchor) === 'renumbered' ? await renumberedOwner(record, anchor, machine) : 'same';
  if (owner === 'other') throw unobservable(record, 'machine');
  return { recordDigest: recordDigest(record), reopens: owner === 'unproven' ? { binding: record.anchor.binding, repository: record.anchor.repository } : null };
}
/**
 * Explicit handover: after a move, only an INTACT ownership record whose owner's data root is gone (Astra REVISE 2704 A); or, on the card that showed
 * exactly this record, the same place under another device number when the record names no machine (owner 366). A lost, absent, null or
 * invalid record is never recovered here (`SECRET_PROJECT_VAULT_OWNERSHIP_LOST`; governed recovery is a beta item). `authorize` decides and seals
 * the handover under the record's write lock BEFORE the new binding is written; when it throws, nothing changes.
 */
export async function handOverProjectVault(directory: string, anchor: ProjectVaultAnchor, nowMs: number, lockTimeoutMs: number,
  authorize: (recorded: ProjectVaultRecord, reopens: boolean) => Promise<void> | void, check = unchecked, machine = noMachine, shown?: SecretProjectTarget['vault']): Promise<ProjectVaultRecord> {
  return withCheckedLock(recordPath(directory), async () => {
    const record = await loadOwnership(directory), changed = () => ErrorRegistry.createError('SECRET_PROJECT_TARGET_CHANGED');
    if (record === 'lost' || record === 'absent') throw ownershipLost(directory, anchor);
    const ownership = assessProjectVaultOwnership(record, anchor), renumbered = ownership === 'renumbered' && await renumberedOwner(record, anchor, machine);
    if (shown && shown.recordDigest !== recordDigest(record)) throw changed();
    if (ownership === 'match' || renumbered === 'same') { if (shown?.reopens) throw changed(); return record; }
    if (renumbered === 'other') throw unobservable(record, 'machine');
    if (renumbered && !shown?.reopens) throw unobservable(record, renumbered);
    if (shown?.reopens && !renumbered) throw changed();
    let ownerPresent = false;
    if (renumbered) {
      for (const place of [anchor.binding, anchor.repository]) if (place && !isDeepStrictEqual(await directoryLocation(place.canonicalRoot), place)) throw changed();
    } else {
      const owner = await observeOwnerRoot(record.anchor.binding);
      if (owner === 'unknown' || owner === 'uncertain') throw unobservable(record, owner);
      ownerPresent = owner === 'present';
    }
    const evidence = renumbered ? await strengthened(record, anchor, machine) : await evidenceNow(anchor, machine);
    if (!evidence) throw changed();
    const next = projectVaultHandover(record, anchor, ownerPresent, evidence, nowMs);
    await check(); // never seal a handover that cannot be written
    await authorize(record, !!renumbered);
    await writeRecord(recordPath(directory), next, check);
    return next;
  }, lockTimeoutMs, check);
}
/** Every vault directory's ownership record of this main vault (inventory `--all`): names of directories and their records, never a value. */
export async function listProjectVaults(globalRoot: string): Promise<readonly { readonly directory: string; readonly record: ProjectVaultRecord | null }[]> {
  const parent = join(globalRoot, PROJECT_VAULT.directory);
  const entries = await readdir(parent).catch((error: unknown) => { if (missing(error)) return [] as string[]; throw unsafe(parent); });
  const rows = [];
  for (const entry of entries.filter(name => /^[a-f0-9]{64}$/u.test(name)).sort()) {
    const directory = join(parent, entry);
    // KG12 F6: only the typed unsafe-vault refusal and a later version's record are listed without a record (as a lost one is today; showing it apart is an owner item).
    const record = await loadOwnership(directory).catch((error: unknown) => { if (error instanceof DeckentError && ['SECRET_STORE_UNSAFE', 'SECRET_PROJECT_VAULT_NEWER'].includes(error.code)) return 'unsafe' as const; throw error; });
    rows.push({ directory, record: typeof record === 'string' ? null : record });
  }
  return rows;
}

const grantFailure = (reason: string) => ErrorRegistry.createError(reason === 'invalid' ? 'SECRET_GRANT_STORE_INVALID' : 'SECRET_GRANT_STORE_UNSAFE', { params: { reason } });
async function readGrants(path: string, anchor: ProjectVaultAnchor): Promise<SecretGrantFile> {
  const read = await readRecord(path, PROJECT_VAULT.grantsMaxBytes);
  if (!read.ok) throw grantFailure(read.reason);
  if (read.value === null) return emptySecretGrantFile(anchor);
  const parsed = secretGrantFileSchema.safeParse(read.value);
  // A record of another project (a hand-copied file) grants nothing here.
  if (!parsed.success || parsed.data.installationId !== anchor.installationId || parsed.data.projectId !== anchor.projectId) throw grantFailure('invalid');
  return parsed.data;
}
/** `core.secret-grant.file@1`: `grants.json` beside the project vault, private (this user's single-link file without group or other bits),
 * replaced atomically under the config write lock; an unreadable record is never overwritten. The caller admitted the vault (ownership and
 * private folder) before; the folder is not checked again here (owner B2-18: inventory lists its grants as today). */
export const fileSecretGrantStoreFactory: SecretGrantStoreFactory = Object.freeze({ id: CORE_SECRET_GRANT_STORE_ID, create: ({ root, anchor, lockTimeoutMs, checkTarget: check = unchecked }: SecretGrantStoreContext) => {
  const path = join(root, PROJECT_VAULT.directory, projectVaultKey(anchor), PROJECT_VAULT.grantsFile);
  return Object.freeze({ id: CORE_SECRET_GRANT_STORE_ID, read: () => readGrants(path, anchor),
    update: (change: (current: SecretGrantFile) => readonly SecretGrant[]) => withCheckedLock(path, async () => {
      const current = await readGrants(path, anchor);
      const next = secretGrantFileSchema.parse({ ...current, revision: current.revision + 1, grants: change(current) });
      await writeRecord(path, next, check);
      return next;
    }, lockTimeoutMs, check) });
} });

/** The project's `.deck` text, or null when there is none. A link, a non-regular file or a file over the bound is `DECK_FILE_INVALID` (never followed or read). */
export async function readProjectDeck(projectRoot: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(join(projectRoot, DECK_FILE.fileName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile()) throw ErrorRegistry.createError('DECK_FILE_INVALID', { params: { reason: 'not-a-file' } });
    if (info.size > DECK_FILE.maxBytes) throw ErrorRegistry.createError('DECK_FILE_INVALID', { params: { reason: 'too-large' } });
    return await handle.readFile('utf8');
  } catch (error) {
    if (missing(error)) return null;
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw ErrorRegistry.createError('DECK_FILE_INVALID', { params: { reason: 'not-a-file' } });
    throw error;
  } finally { await handle?.close().catch(() => undefined); }
}
