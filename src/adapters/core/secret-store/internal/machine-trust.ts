import { auditEventSchema, installationBindingCaptureV2Projection, type AuditEvent } from '#domain/index.js';
import { bindingSchema } from './personal.js';
import { randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { BACKUP_PASSPHRASE_SECRET, PersonalCustodyError, type PersonalCustodyOwner, ENCRYPTED_FILE_SECRET_STORE_ID } from '#engine/index.js';
import { createHmacIntegrity, isAbsent, isCodedError, PrivateFileError, openPinnedParent, pathsShareTree, readPrivateFile, serializeJsonDocument, sha256, withConfigWriteLock, withHeldFolder, type HeldFolder,
  writeTextAtomic, type ProductLayout, persistedUuid, persistedInteger, linuxMountOverlap } from '#platform/index.js';
import { localInstallationBindingSource, type InstallationBindingSettings } from '#adapters/core/installation-files/index.js';
import { withPrivateKeyFile } from '#adapters/core/local-keyring/index.js';
import { ENCRYPTED_FILE_SECRET_STORE_KEY, ENCRYPTED_FILE_SECRET_STORE_NAME, MAX_FILE_BYTES, sealedDocument, validateCandidate } from './encrypted.js';
import { initializePrivateSecretDocument, type SecretDocumentTrust } from './file.js';
import { custodyDigest, observePersonalStoreHost, unsafeStoreDirectory, unsafeStoreParent } from './personal-host.js';
import { keepsInodes, observeStoreDisks, readMounts } from './store-disk.js';
import { PERSONAL_CUSTODY_REGISTRY as registry } from './personal-registry.js';

const purpose = 'personal-store-trust.v1', record = purpose + '.json', keyFile = purpose + '.key';
const hash = z.string().regex(/^[0-9a-f]{64}$/u), number = persistedInteger().nonnegative().max(Number.MAX_SAFE_INTEGER);
const version = z.strictObject({ generation: number, envelope: hash.nullable(), key: hash.nullable(), keyIdentity: hash.nullable(), binding: hash.nullable() });
// A person allowed a disk that deckent cannot recognize. Absent or null: the disk was proven when the record was signed.
const weak = z.literal(true).nullish();
// One installation that may use the store, whatever scope or attached project it works for: its identity, its own verified place and its folder.
// `disk` and `weak` speak only of the disk under its own folder.
const ownerEntry = z.strictObject({ installation: hash, context: hash, path: z.string().min(1).max(registry.ownerPathMax), disk: hash.nullish(), weak });
/** `place`: the store's own location, equal for every owner. It holds only what survives a restart: the machine, the folders and their inode numbers
 * where the filesystem keeps them. `disk` is the identity of its filesystems where one can be read. The field order is part of the signed bytes. */
const schema = z.strictObject({ schemaVersion: z.literal(1), purpose: z.literal(purpose), instance: persistedUuid(), place: hash, disk: hash.nullish(), weak, owners: z.array(ownerEntry).min(1).max(registry.ownersMax),
  device: hash, current: version, adoption: hash.nullish(), publication: hash.nullish(),
  // The project the current sign-in binding was verified for. Absent: another project or installation made it; it is kept, and only an exact match may use it.
  bindingOwner: hash.nullish(),
  // Decisions taken before a project's ledger could hold them. That project's service start moves each into its own ledger once.
  audits: z.array(z.strictObject({ project: hash, event: auditEventSchema })).nullish(), pending: z.union([version, z.literal('initializing'), z.null()]) });
const sealed = z.strictObject({ state: schema, mac: hash });
type State = z.infer<typeof schema>;
type Entry = z.infer<typeof ownerEntry>;
type Waiting = NonNullable<State['audits']>[number];
type Site = { entry: Entry; place: string; disk: string | null; weak?: State['weak']; device: string };
/** Two filesystem identities that were both read and differ. One that cannot be read says nothing about the disk. */
const otherDisk = (a?: string | null, b?: string | null) => !!a && !!b && a !== b;
const isEntry = (site: Site) => (entry: Entry) => entry.installation === site.entry.installation && entry.context === site.entry.context && !otherDisk(entry.disk, site.entry.disk);
const samePlace = (saved: State, site: Site) => saved.place === site.place && !otherDisk(saved.disk, site.disk);
const isWeak = (site: Site) => !!(site.weak || site.entry.weak);
/** The record was signed for a proven disk that is not recognized any more. Only a new decision of a person may go on with less. */
const weakened = (saved: State, site: Site) => !!(site.weak && !saved.weak || site.entry.weak && !saved.owners.find(isEntry(site))?.weak);
/** An entry of this installation at a former place, or of a former identity of the same folder. */
const sameInstallation = (site: Site) => (entry: Entry) => entry.installation === site.entry.installation || entry.path === site.entry.path;
const refuse = (): never => { throw new PersonalCustodyError('binding-changed'); };
/** The files could not be read or written now. That says nothing about their content, so it never counts as a changed or an empty one. */
const unreadable = (error: unknown) => error instanceof PersonalCustodyError ? error.reason === 'unreadable' : error instanceof PrivateFileError ? error.reason === 'changed'
  : /^E[A-Z]+$/u.test(String((error as NodeJS.ErrnoException | null)?.code)) && !['ENOENT', 'ENOTDIR', 'ELOOP', 'EEXIST'].includes(String((error as NodeJS.ErrnoException).code));
/** The global folder is no longer the one the caller selected: its own refusal, never a statement about the store. */
const exchanged = (error: unknown) => isCodedError(error, 'CONFIG_CONCURRENT_REVISION_HOLD');
async function safe<T>(work: () => Promise<T>) {
  try { return await work(); }
  catch (error) { if (error instanceof PersonalCustodyError || exchanged(error)) throw error; if (unreadable(error)) throw new PersonalCustodyError('unreadable'); return refuse(); }
}
const bytes = (path: string, limit = registry.metadataMaxBytes) => readPrivateFile(path, limit, { mode: 'exact0600' });
const digest = (data: Buffer | null) => data && sha256(data);
const neverWritten = version.parse({ generation: 0, key: null, keyIdentity: null, binding: null, envelope: null });
const identity = async (path: string) => {
  const info = await lstat(path, { bigint: true }).catch((error: unknown) => { if (isAbsent(error)) return null; throw error; });
  return info && custodyDigest([String(info.dev), String(info.ino)]);
};
const pinned = (dir: FileHandle) => '/proc/self/fd/' + dir.fd;
const parent = async (path: string) => await openPinnedParent(path) ?? refuse();
/** The name of an entry of the account's trust folder: in the opened one where the caller holds it, never by its path again. */
const inside = (dir: string, account?: HeldFolder) => account ? join(dirname(account.path), basename(dir)) : dir;
const openRecord = async (dir: string, account?: HeldFolder) => account ? open(inside(dir, account), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW).catch((error: unknown) => unreadable(error) ? Promise.reject(error) : refuse()) : parent(join(dir, record));

/** Host inputs only. The caller owns the custody lock, the complete backup/restore set and the single-use installation transaction. */
export interface MachineTrustContext {
  root: string; selection: string;
  /** The installation and its own folder. An attached project passes those of the installation it is attached to. */
  layout: ProductLayout; identitySettings: InstallationBindingSettings; owner: Pick<PersonalCustodyOwner, 'installationId' | 'principal'>;
  /** The calling project's own folder and identity settings: a subscription sign-in is bound to it, not to the installation it is attached to. */
  project: Pick<MachineTrustContext, 'layout' | 'identitySettings'>;
  /** The project whose ledger takes this caller's decisions; null where none is recorded. */
  projectId: string | null;
  backups: readonly string[];
  /** Refuses when the selected global folder was exchanged: asked before every write of the signed record. */
  checkTarget?(): Promise<void>;
  authorize(step: 'new-installation' | 'first-write' | 'upgrade' | 'empty-start' | 'set-aside' | 'join' | 'move', targetDigest: string): Promise<boolean>;
}
/** Every installation of the account shares the store, so the machine's own identity places it; a configured one only where the machine has none.
 * Without either the store stays closed: no decision of a person replaces the machine's identity. */
export async function observeMachine({ layout, identitySettings }: Pick<MachineTrustContext, 'layout' | 'identitySettings'>) {
  const own = await localInstallationBindingSource(layout).capture();
  const observed = 'status' in own || own.strength === 'machine' ? own : await localInstallationBindingSource(layout, identitySettings).capture();
  if ('status' in observed || observed.strength !== 'machine') throw new PersonalCustodyError('unknown-locality');
  return observed;
}
/** The filesystem identities under the store and its trust record (`store`) and under the installation's own folder (`disk`), where they can be
 * read, the mount table they were read with, and whether each disk is not recognized. */
type HostObservation = { machine: string; device: string; store: string | null; disk: string | null; mounts?: string; weakStore?: boolean; weakDisk?: boolean };
/** The one rule for every decision and every access: a disk seen to be remote is refused, one that is not recognized is marked weak. */
async function observe(input: MachineTrustContext, directory: string, previewMissing = false, sys?: string): Promise<HostObservation> {
  if (previewMissing && await unsafeStoreParent(directory, process.getuid!())) throw new PersonalCustodyError('unsafe-root');
  const installation = await observeMachine(input);
  const mounts = await readMounts();
  // An upgrade preview must not create the trust directory. Check its backing through the existing parent.
  const [own, ...disks] = await observeStoreDisks([input.layout.root, input.root, previewMissing ? dirname(directory) : directory], mounts, sys);
  if (linuxMountOverlap(input.root, mounts) || linuxMountOverlap(directory, mounts, [input.layout.root, ...input.backups, '/tmp', '/var/tmp'])) throw new PersonalCustodyError('unsafe-root');
  const ids = disks.map(disk => disk.identity);
  return { machine: installation.machineDigest, device: installation.device, store: ids.includes(null) ? null : custodyDigest(ids), disk: own!.identity, mounts,
    weakStore: !disks.every(disk => disk.proven), weakDisk: !own!.proven };
}

/** `elsewhere` judges a correctly signed record of another place: it refuses, except for the one decision that moves exactly this record. `ownersOnly` false reads a verified record for a decision of an installation that is not in its list; such a decision may add it. */
function machineJournal(folder: string, location: () => Promise<Site>,
  checkDirectory: (dir: string) => Promise<{ dev: number; ino: number }>, elsewhere: (saved: State) => Promise<void>, ownersOnly = true, account?: HeldFolder) {
  return async function journal<T>(create: boolean, work: (saved: State | null, save: (next: State) => Promise<void>) => Promise<T>) {
    const site = await location(), dir = await openRecord(folder, account), target = join(pinned(dir), record);
    try {
      const same = async () => {
        const info = await checkDirectory(folder), opened = await dir.stat();
        if (info.dev !== opened.dev || info.ino !== opened.ino || custodyDigest(await location()) !== custodyDigest(site)) refuse();
      };
      await same();
      // The final dot lets the key writer fsync the pinned directory with O_NOFOLLOW.
      const authority = await withPrivateKeyFile(pinned(dir) + '/.', keyFile, create, material => createHmacIntegrity(purpose, material));
      const checkKey = () => withPrivateKeyFile(pinned(dir), keyFile, false, material => {
        if (!createHmacIntegrity(purpose, material).verify(purpose, authority.sign(purpose), purpose)) refuse();
      });
      let before = await bytes(target, registry.recordMaxBytes);
      const encode = (state: State) => serializeJsonDocument({ state, mac: authority.sign(serializeJsonDocument(state)) });
      let saved: State | null = null;
      if (before) {
        const parsed = sealed.parse(JSON.parse(before.toString('utf8')));
        saved = parsed.state;
        if (create || !authority.verify(serializeJsonDocument(saved), parsed.mac, purpose) || !before.equals(Buffer.from(serializeJsonDocument(parsed)))) return refuse();
        if (!samePlace(saved, site)) await elsewhere(saved);
        // The files belong to installations in the list. This one must learn that its own decision is missing, not that something changed.
        if (ownersOnly && !saved.owners.some(isEntry(site))) throw new PersonalCustodyError('other-owner');
        if (ownersOnly && weakened(saved, site)) throw new PersonalCustodyError('weak-disk');
      } else if (!create) return refuse();
      const result = await work(saved, async next => {
        const text = encode(schema.parse({ ...next, device: site.device }));
        if (ownersOnly && !next.owners.some(isEntry(site))) refuse();
        if (Buffer.byteLength(text) > registry.recordMaxBytes) throw new PersonalCustodyError('audits-full');
        await writeTextAtomic(target, text, async () => {
          await same(); await checkKey();
          if (digest(before) !== digest(await bytes(target, registry.recordMaxBytes))) refuse();
        });
        await same(); before = await bytes(target, registry.recordMaxBytes);
        if (!before?.equals(Buffer.from(text))) refuse();
      });
      await same(); await checkKey();
      if (digest(before) !== digest(await bytes(target, registry.recordMaxBytes))) refuse();
      return result;
    } finally { await dir.close(); }
  };
}

function storeSnapshot(root: string, kept: () => Promise<boolean>) {
  const key = join(root, ENCRYPTED_FILE_SECRET_STORE_KEY);
  return async (generation: number, data: Buffer | null, candidate = false) => {
    const binding = digest(await bytes(join(root, registry.bindingFile))), material = await bytes(key, 32).catch((error: unknown) => {
      if (candidate && error instanceof PrivateFileError && error.reason === 'too-large') throw new PersonalCustodyError('invalid-pair');
      throw error;
    });
    try {
      if (candidate && material?.length !== 32) throw new PersonalCustodyError('invalid-pair');
      if ((!data && (material || binding)) || (data && material?.length !== 32)) return refuse();
      const info = material && await lstat(key);
      return version.parse({ generation, envelope: digest(data), key: digest(material), keyIdentity: info && custodyDigest([await kept() ? info.ino : null, info.uid, info.mode]), binding });
    } finally { material?.fill(0); }
  };
}

/** Whether a sign-in binding is the one this caller's own project would write here now. A host that cannot be observed is a failure, never a "no",
 * unless the disk is not recognized (`unproven`): the sign-in's own stricter rule refuses such a disk, so no binding can be confirmed there. */
async function ownBinding(input: MachineTrustContext, text: string, unproven = false) {
  const { layout, identitySettings } = input.project, { uid, installationId, principal, locationDigest, keyIdentityDigest, installationLocationDigest } = readBinding(text) ?? {};
  const current = await localInstallationBindingSource(layout, identitySettings).capture(), host = await observePersonalStoreHost(input.root, process.getuid!()).catch((error: unknown) => {
    if (unproven && error instanceof PersonalCustodyError && error.reason === 'unknown-locality') return null;
    throw error;
  });
  return host !== null && !('status' in current) && current.strength === 'machine' && uid === process.getuid!() && installationId === input.owner.installationId
    && custodyDigest(principal) === custodyDigest(input.owner.principal) && locationDigest === host.locationDigest && keyIdentityDigest === host.keyIdentityDigest
    && installationLocationDigest === custodyDigest(installationBindingCaptureV2Projection(current));
}
function readBinding(text: string) {
  try { const binding = bindingSchema.parse(JSON.parse(text)); return serializeJsonDocument(binding) === text ? binding : null; } catch { return null; }
}
/** Names the project folder one exact binding was verified for, so that a confirmation serves neither another project nor the binding it replaced. */
const bindingOwner = (input: MachineTrustContext, binding: string) => custodyDigest([binding, input.owner.installationId, input.project.layout.root]);

/** What a first-write decision binds: the store's own state. A waiting decision record or another installation joining does not change it. */
const firstWriteDigest = ({ instance, current, adoption, pending }: State) => custodyDigest([instance, current, adoption ?? null, pending]);
/** The class of a waiting decision. A recovery step leads to the service start that empties the list, so no count may stop it. */
function waitingClass({ subject }: AuditEvent): 'refusal' | 'recovery' | 'other' {
  if ('decision' in subject && (subject.decision as { effect?: string }).effect !== 'allow') return 'refusal';
  return subject.kind === 'store-trust' || (subject.kind === 'secret-store-switch' && subject.to === ENCRYPTED_FILE_SECRET_STORE_ID)
    || (subject.kind === 'secret-change' && subject.action === 'set' && subject.name === BACKUP_PASSPHRASE_SECRET) ? 'recovery' : 'other';
}
/** Every decision stays its own unchanged row until its project's ledger holds it. Refusals and other permitted changes fill only their own room.
 * Each recovery step is one confirmed act of a person at a terminal; only the size of the readable file ends them. */
function withAudit(state: State, project: string | null, event?: AuditEvent): State {
  const rows = state.audits ?? [];
  if (!event || rows.some(row => row.event.eventId === event.eventId)) return state;
  const kind = waitingClass(event), room = { refusal: registry.waitingRefusalsMax, other: registry.waitingOtherMax, recovery: Infinity }[kind];
  if (rows.filter(row => waitingClass(row.event) === kind).length >= room) throw new PersonalCustodyError('audits-full');
  return { ...state, audits: [...rows, { project: project ?? refuse(), event }] };
}
const matchesAdoption = (saved: State, target: string, current: State['current']) =>
  saved.adoption === target && !saved.pending && custodyDigest(saved.current) === custodyDigest(current);

/** The account home without a link above it (`/home` on another disk); a home that cannot be read keeps its name and is refused by the folder checks. */
const physicalHome = (home: string) => { try { return realpathSync(home); } catch { return home; } };
type TrustHost = { home: string; unsafeStoreDirectory: typeof unsafeStoreDirectory; sys?: string; observe?: (input: MachineTrustContext, directory: string, previewMissing?: boolean) => Promise<HostObservation> };
/** A single journal per physical store, shared by every operation. Test hosts replace only the account home and kernel observations. */
export function machineStoreTrust(input: MachineTrustContext, host: TrustHost = { home: userInfo().homedir, unsafeStoreDirectory }) {
  const look = (previewMissing = false) => host.observe ? host.observe(input, base, previewMissing) : observe(input, base, previewMissing, host.sys);
  /** Whether the store's folder keeps its inode numbers, as the latest observation of the disks saw it. */
  let keeps: boolean | null = null;
  const kept = async () => keeps ??= keepsInodes(input.root, await readMounts());
  const { root } = input, uid = process.getuid?.(), base = join(physicalHome(host.home), '.deckent-trust'), folder = join(base, sha256(root));
  const path = join(root, ENCRYPTED_FILE_SECRET_STORE_NAME), snapshot = storeSnapshot(root, kept);
  const storeFiles = [ENCRYPTED_FILE_SECRET_STORE_NAME, ENCRYPTED_FILE_SECRET_STORE_KEY, registry.bindingFile];
  const project = input.projectId && custodyDigest([input.projectId]), who = [input.owner.installationId, input.owner.principal];
  const checkDirectory = async (dir: string) => {
    const info = await lstat(dir);
    if (!uid || info.uid !== uid || (info.mode & 0o7777) !== 0o700 || await realpath(dir) !== dir || await host.unsafeStoreDirectory(dir, uid)) throw new PersonalCustodyError('unsafe-root');
    return info;
  };
  async function location(): Promise<Site> {
    await input.checkTarget?.();
    if (!input.backups.length || input.owner.principal.subject !== String(uid)) refuse();
    const account = await checkDirectory(base), store = await checkDirectory(root), install = await lstat(input.layout.root);
    const observed = await look(), mounts = observed.mounts ?? await readMounts(), inode = (dir: string, info: { ino: number }) => keepsInodes(dir, mounts) ? info.ino : null;
    keeps = keepsInodes(root, mounts);
    for (const other of [root, input.layout.root, ...input.backups]) {
      if (!other || await realpath(other) !== other || !(await lstat(other)).isDirectory() || await pathsShareTree(base, other)) refuse();
    }
    const { owner } = input;
    const place = custodyDigest([purpose, uid, owner.principal, ENCRYPTED_FILE_SECRET_STORE_ID, hash.parse(input.selection), hash.parse(observed.machine), root, inode(root, store), base, inode(base, account)]);
    const context = custodyDigest([place, input.layout.root, inode(input.layout.root, install)]);
    const entry = ownerEntry.parse({ installation: custodyDigest([owner.installationId]), context, path: input.layout.root, disk: observed.disk, ...observed.weakDisk ? { weak: true } : {} });
    return { entry, place, disk: hash.nullable().parse(observed.store), ...observed.weakStore ? { weak: true } : {}, device: custodyDigest([observed.device, store.dev, account.dev, install.dev]) };
  }
  const folderOf = ({ path }: Entry) => basename(path) === '.deckent' ? dirname(path) : path;
  const closed = (error: unknown) => { if (unreadable(error) || exchanged(error)) throw error; return null; };
  /** The present files of the store while they are exactly the signed content, whatever computer, disk or folder they were signed on: only the file
   * numbers of a key may differ. An unfinished write is settled where it was made, never by a move. */
  const intact = async (state: State) => {
    const data = await bytes(path, MAX_FILE_BYTES), { current } = state;
    if (state.pending || (current.generation === 0) !== (data === null)) return null;
    const now = await snapshot(current.generation, data);
    return custodyDigest({ ...now, keyIdentity: null }) === custodyDigest({ ...current, keyIdentity: null }) ? now : null;
  };
  /** This caller sees another place than the signed one: another machine identity, disk or folder. While the files still are the signed ones, every
   * other installation of the list whose folder exists may open them with the identity it has, so they are never set aside from here. */
  const elsewhere = async (state: State): Promise<never> => {
    const whole = await intact(state).catch(closed);
    if (whole || await provenState(state).catch(closed)) for (const entry of state.owners)
      if (entry.path !== input.layout.root && await identity(entry.path)) throw new PersonalCustodyError('other-identity', folderOf(entry));
    if (whole) throw new PersonalCustodyError('moved-store');
    return refuse();
  };
  const journal = machineJournal(folder, location, checkDirectory, elsewhere), anyJournal = machineJournal(folder, location, checkDirectory, elsewhere, false);
  /** The other installations of a list as a person knows them: the folder that holds `.deckent`, one row per installation. */
  const others = (state: State, site: Site) => state.owners.filter(entry => !sameInstallation(site)(entry)).map(folderOf);
  /** Whether deckent does not recognize a disk here. Before the first decision the account has no trust folder yet. */
  const unproven = async () => {
    if (await identity(base)) return isWeak(await location());
    const seen = await look(true);
    return !!(seen.weakStore || seen.weakDisk);
  };
  const preview = async (fresh: boolean, candidate = false, disk = false) => {
    if (!uid || !input.backups.length || input.owner.principal.subject !== String(uid)) refuse();
    if (!fresh) await checkDirectory(root);
    const original = fresh ? null : await bytes(path, MAX_FILE_BYTES);
    // Only a location with neither the file, its key nor a sign-in binding was never written. One of them alone is a damaged pair.
    const empty = !fresh && !original && !(await Promise.all(storeFiles.map(name => identity(join(root, name))))).some(Boolean);
    if (!fresh && !original && !empty) throw new PersonalCustodyError(candidate ? 'invalid-pair' : 'binding-changed');
    const step = fresh ? 'new-installation' : empty ? 'empty-start' : 'upgrade';
    const current = original ? await snapshot(1, original, candidate) : neverWritten;
    // A sign-in made from an attached project or another installation concerns only that sign-in, never the other keys.
    const signIn = current.binding && await ownBinding(input, (await bytes(join(root, registry.bindingFile)) ?? refuse()).toString('utf8'), disk) ? bindingOwner(input, current.binding) : null;
    const digestOf = (name: string) => custodyDigest([name, who, hash.parse(input.selection), input.layout.root, root, current]);
    // An interrupted new installation is finished by the person's empty start, never by the installer again.
    // The decision a person confirms names an unrecognized disk; the adoption that a retry finishes stays the same.
    const adoption = digestOf(fresh ? 'empty-start' : step);
    return { step, current, signIn, empty, adoption, target: disk ? custodyDigest(['weak-disk', adoption]) : digestOf(step) } as const;
  };
  /** `pair`: an existing store must also open with its key, so a store that adoption would refuse is known before the person is asked. */
  const upgradePreview = (partial: boolean, pair = false) => safe(async () => {
    const resuming = !!await identity(folder);
    if (partial && !resuming) return refuse();
    if (!resuming) {
      await checkDirectory(root);
    }
    const weakDisk = await unproven();
    // The signed record is read first: a store this installation can join is named before it is judged as its own adoption.
    const plan = resuming && await joinable(false);
    if (plan) throw new PersonalCustodyError(plan.weakened ? 'weak-disk' : 'other-owner');
    const { target, adoption, current, empty } = await preview(false, !resuming, weakDisk);
    if (resuming) await journal(false, async saved => {
      if (!saved || !matchesAdoption(saved, adoption, current)) refuse();
    });
    if (pair && !empty) await validateCandidate(root, await bytes(path, MAX_FILE_BYTES) ?? refuse(), current.key ?? refuse()).catch(() => { throw new PersonalCustodyError('invalid-pair'); });
    return { target, resuming, empty, weak: weakDisk };
  });
  const first = (fresh: boolean, consume?: () => Promise<void>, resuming?: boolean, event?: AuditEvent) => safe(async () => {
    const approved = await identity(base), weakDisk = !fresh && await unproven(), { step, current, signIn, target, adoption } = await preview(fresh, false, weakDisk);
    if (!await input.authorize(step, target) || (await preview(fresh, false, weakDisk)).target !== target) refuse();
    await input.checkTarget?.();
    if (fresh) await exclusiveDirectory(root);
    await checkDirectory(root);
    await withConfigWriteLock(path, async () => {
      const original = await bytes(path, MAX_FILE_BYTES);
      const unchanged = async () => {
        if (custodyDigest(await snapshot(current.generation, await bytes(path, MAX_FILE_BYTES))) !== custodyDigest(current)) refuse();
      };
      await unchanged();
      const opened = await accountFolder(approved);
      const site = await location();
      // An installer asks nobody, so it never allows an unrecognized disk: the first key asks the person.
      if (fresh && isWeak(site)) throw new PersonalCustodyError('weak-disk');
      if (!fresh && isWeak(site) !== weakDisk) refuse();
      const exists = await identity(folder);
      if ((exists && (fresh || !consume)) || (resuming !== undefined && resuming !== !!exists)) refuse();
      if (!exists) {
        if (original) await validateCandidate(root, original, current.key ?? refuse())
          .catch(() => { throw new PersonalCustodyError('invalid-pair'); });
        await holdingAccount(opened, async account => {
          const { rows, left } = await carried(account);
          const stage = await prepared(account, withAudit({ ...freshRecord(site, rows), current, bindingOwner: signIn, ...(consume ? { adoption } : {}) }, project, event));
          await unchanged();
          await publish(account, stage, left);
        });
      }
      if (consume) await journal(false, async (saved, save) => {
        if (!saved || !matchesAdoption(saved, adoption, current)) return refuse();
        await unchanged();
        const state = withAudit(saved, project, event);
        if (state !== saved) await save(state);
        await consume();
        await save({ ...state, adoption: null });
      });
    });
  });
  /** The account's trust folder, made where there is none yet. One the decision already looked at (`approved`) must still be there. */
  async function accountFolder(approved: string | null) {
    await input.checkTarget?.();
    const home = await parent(base);
    try {
      await mkdir(join(pinned(home), '.deckent-trust'), 0o700).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
      await home.sync();
      const now = await identity(join(pinned(home), '.deckent-trust'));
      return now && (!approved || now === approved) ? now : refuse();
    } finally { await home.close(); }
  }
  /** One decision, one opened folder: every move of its files or of its record's folder happens there, whatever takes the folder's name meanwhile. */
  const holding = <T>(target: string, work: (held: HeldFolder) => Promise<T>, locked = false) => withHeldFolder(target, work, { checkTarget: input.checkTarget, ...locked ? { lock: true } : {} });
  /** The same for the account's trust folder, only while the opened one is the approved one. */
  const holdingAccount = <T>(approved: string, work: (account: HeldFolder) => Promise<T>) =>
    holding(folder, async account => await identity(dirname(account.path) + '/.') === approved ? work(account) : refuse());
  const freshRecord = (site: Site, audits: Waiting[]): State => ({ schemaVersion: 1, purpose, instance: randomUUID(), place: site.place, disk: site.disk, weak: site.weak, owners: [site.entry], device: site.device, current: neverWritten, audits, pending: null });
  /** A complete signed record in a folder of its own, before anything else moves. */
  async function prepared(account: HeldFolder, state: State) {
    const stage = folder + '.' + randomUUID();
    await account.make(basename(stage));
    await machineJournal(stage, location, checkDirectory, elsewhere, true, account)(true, (_, save) => save(state));
    return stage;
  }
  /** The folder takes its final name only with a complete signed record inside, so an interruption never leaves an unreadable decision. The new
   * record already holds the decisions of the folders it replaces (`left`: prepared ones that an interruption kept from their name). */
  async function publish(account: HeldFolder, stage: string, left: readonly string[], replaced?: string) {
    if (replaced) await account.move(basename(folder), basename(folder) + replaced);
    if (!await account.move(basename(stage), basename(folder))) refuse();
    for (const dir of left) await account.move(basename(dir), basename(dir) + '.set-aside.' + randomUUID());
    await account.check();
  }
  /** The record of one folder by its own signature alone: it may name another place, so only its waiting decisions and the names of its installations are used.
   * Null: there is no signed record. A read that fails is an error, never "no decisions". */
  async function signedRecord(dir: string, account?: HeldFolder): Promise<State | null> {
    if (!await identity(inside(dir, account))) return null;
    const handle = await openRecord(dir, account);
    try {
      const data = await bytes(join(pinned(handle), record), registry.recordMaxBytes);
      return data && await withPrivateKeyFile(pinned(handle), keyFile, false, material => {
        const { state, mac } = sealed.parse(JSON.parse(data.toString('utf8')));
        return createHmacIntegrity(purpose, material).verify(serializeJsonDocument(state), mac, purpose) ? state : null;
      });
    } catch (error) {
      if (unreadable(error)) throw new PersonalCustodyError('unreadable');
      return null;
    } finally { await handle.close(); }
  }
  /** Every decision that still waits for a ledger: those of the record, and those an interrupted replacement left in its prepared folder.
   * `proven` false: neither was signed, so decisions may be missing and the person is told. */
  async function carried(account?: HeldFolder) {
    const names = account ? await readdir(dirname(account.path)) : await identity(base) ? await readdir(base) : [], start = basename(folder) + '.';
    const left = names.filter(name => name.startsWith(start) && z.uuid().safeParse(name.slice(start.length)).success).map(name => join(base, name));
    const own = await signedRecord(folder, account), rest = await Promise.all(left.map(dir => signedRecord(dir, account))), rows = new Map([own, ...rest].flatMap(state => state?.audits ?? []).map(row => [row.event.eventId, row]));
    return { rows: [...rows.values()], left, owners: own?.owners ?? [], proven: await identity(inside(folder, account)) ? !!own : rest.some(Boolean) };
  }
  /** The state every owner would accept now, without saving anything. A half-written or changed store has none. */
  const provenState = async (state: State) => {
    const data = await bytes(path, MAX_FILE_BYTES);
    return verify(state.pending ? await settledState(state) : state, data);
  };
  /** The exact files a person's decision about a present store names: the same bytes in another file or folder are not what the card showed. */
  const shownFiles = (source: string) => Promise.all([root, base, source, join(source, record), join(source, keyFile), ...storeFiles.map(name => join(root, name))].map(identity));
  /** A store that a signed record proves current, for an installation that has no finished decision of its own on it: a second installation, a
   * reinstalled or moved one, or one that lost its receipt. The content is the present one, so no old copy is ever accepted. `used`: the receipt exists. */
  const joinable = async (used: boolean) => {
    if (!await identity(folder)) return null;
    return anyJournal(false, async state => {
      if (!state) return refuse();
      const site = await location();
      const lower = weakened(state, site), known = state.owners.some(isEntry(site));
      if (known && !lower && (used || state.adoption)) return null;
      const proven = await provenState(state);
      // One entry per installation and folder: its former place and a former identity of its folder give way.
      let owners = proven.owners.filter(entry => !sameInstallation(site)(entry)), replaces: string | null = null;
      if (owners.length >= registry.ownersMax) {
        // Only when the list is full: the first installation whose folder no longer exists gives its place.
        const gone = (await Promise.all(owners.map(async entry => !await identity(entry.path)))).indexOf(true);
        if (gone < 0) throw new PersonalCustodyError('owners-full');
        replaces = folderOf(owners[gone]!);
        owners = owners.filter((_, index) => index !== gone);
      }
      // A finished join also ends an adoption another installation left open: that one confirms the present store the same way. Waiting audit
      // records stay, also those of an installation that lost its place: only their own project's ledger may take them.
      const next: State = { ...proven, disk: site.disk, weak: site.weak, adoption: null, owners: [...owners, site.entry] };
      // `weakened`: the same installation goes on with its store after its proven disk is no longer recognized.
      return { next, replaces, others: others(proven, site), empty: proven.current.generation === 0, weak: isWeak(site), weakened: known && lower,
        target: custodyDigest(['join', who, hash.parse(input.selection), site.entry, site.weak ?? false, root, custodyDigest(proven), replaces, await shownFiles(folder)]) };
    });
  };
  const joinStore = (consume: () => Promise<void>, used: boolean, event?: AuditEvent) => safe(() => withConfigWriteLock(path, async () => {
    const plan = await joinable(used) ?? refuse();
    if (!await input.authorize('join', plan.target)) refuse();
    await anyJournal(false, async (state, save) => {
      // The same signed state that was authorized, still under the store's lock.
      if (!state || (await joinable(used))?.target !== plan.target) return refuse();
      await save(withAudit(plan.next, project, event));
    });
    await consume();
  }));
  /** A signed record of another computer, disk or global folder whose content is still complete here. `former`: the record's name while the store had
   * another path, as the installation's own receipt keeps it. The files cannot tell a move from a copy: only the person does. Null: nothing to move. */
  const movable = async (former: string | null) => {
    const source = await identity(folder) ? folder : former && join(base, hash.parse(former)), state = source && await signedRecord(source);
    if (!state) return null;
    const site = await location(), now = samePlace(state, site) ? null : await intact(state).catch(closed);
    if (!now) return null;
    if (now.key) await validateCandidate(root, await bytes(path, MAX_FILE_BYTES) ?? refuse(), now.key).catch(() => { throw new PersonalCustodyError('invalid-pair'); });
    // Every other installation joins again with its own card, and a sign-in was verified for the former place only. Waiting audit records stay.
    const next: State = { ...state, place: site.place, disk: site.disk, weak: site.weak, owners: [site.entry], current: now, adoption: null, publication: null, bindingOwner: null };
    return { source, saved: custodyDigest(state), next, from: state.place, to: site.place, others: others(state, site), empty: now.generation === 0, weak: isWeak(site),
      target: custodyDigest(['move', who, hash.parse(input.selection), root, basename(source), custodyDigest(state), site.entry, site.place, site.disk, site.weak ?? false, await shownFiles(source)]) };
  };
  /** The record is signed anew for this place in one replacement. One of another path keeps its folder untouched, as an installation that stayed there
   * may use it; the new one takes its name complete. `claim`: the receipt follows, and until then the store asks to be joined, never to be left. */
  const moveStore = (former: string | null, claim: () => Promise<void>, event?: AuditEvent) => safe(async () => {
    const approved = await identity(base), plan = await movable(former);
    if (!approved || !plan || !await input.authorize('move', plan.target)) return refuse();
    const unchanged = async () => { if ((await movable(former))?.target !== plan.target) refuse(); };
    await holding(path, async store => {
      await unchanged();
      await holdingAccount(approved, async account => {
        await unchanged();
        const exactly = async (saved: State | null) => { if (!saved || custodyDigest(saved) !== plan.saved) refuse(); };
        if (plan.source === folder) return machineJournal(folder, location, checkDirectory, exactly, false, account)(false, async (saved, save) => {
          await exactly(saved); await store.check();
          await save(withAudit(plan.next, project, event));
        });
        const { rows, left } = await carried(account), own = plan.next.audits ?? [];
        const audits = [...own, ...rows.filter(row => !own.some(({ event: known }) => known.eventId === row.event.eventId))];
        const stage = await prepared(account, withAudit({ ...plan.next, audits }, project, event));
        await store.check(); await unchanged();
        await publish(account, stage, left);
      });
      await store.check();
    }, true);
    await claim();
  });
  /** What a set-aside decision names: this installation, this place and the exact files and record that will be left behind. */
  const lostTarget = () => safe(async () => {
    if (!uid || input.owner.principal.subject !== String(uid)) refuse();
    await checkDirectory(root);
    if (await identity(base)) {
      // Without a provable place a new record could not be kept either, so nothing may be moved.
      await location().catch((error: unknown) => { throw exchanged(error) || error instanceof PersonalCustodyError && error.reason !== 'binding-changed' ? error : new PersonalCustodyError('unsafe-root'); });
    }
    const weakDisk = await unproven();
    // Read before the person is asked: a record that cannot be read now stops here.
    const { proven, owners } = await carried();
    // A store that another installation still opens, here or with its own identity, is never left behind. One that its record closes for everybody may be.
    if (await identity(folder)) await anyJournal(false, async state => {
      const site = await location();
      if (state!.owners.some(entry => entry.installation !== site.entry.installation) && await provenState(state!).catch(closed)) throw new PersonalCustodyError('other-owner');
    }).catch((error: unknown) => { if (error instanceof PersonalCustodyError && (error.reason === 'other-owner' || error.reason === 'other-identity')) throw error; return closed(error); });
    const files = await Promise.all([...storeFiles.map(name => join(root, name)), folder, join(folder, record)].map(identity));
    // Also of a record of another place: the card names every folder that would lose the store.
    const own = custodyDigest([input.owner.installationId]), shared = owners.filter(entry => entry.installation !== own && entry.path !== input.layout.root).map(folderOf);
    return { others: shared, unproven: !proven, weak: weakDisk, target: custodyDigest(['set-aside', who, hash.parse(input.selection), input.layout.root, root, files, weakDisk]) };
  });
  /** A store no proof can open is left behind, never opened: its files and record keep their content under a new name and a new empty record takes the
   * place. The new record, with this decision and every waiting one, is complete before the first move. The receipt is claimed around the swap, so
   * every interruption leaves a receipt or a record: the old content stays closed and the same command goes on from the prepared folder. */
  const setAside = (claim: () => Promise<void>, claimFirst: boolean, event?: AuditEvent) => safe(async () => {
    const approved = await identity(base), { target, weak: weakDisk } = await lostTarget();
    if (!await input.authorize('set-aside', target)) refuse();
    await holding(path, async store => {
      if ((await lostTarget()).target !== target) refuse();
      await holdingAccount(await accountFolder(approved), async account => {
        // Judged once more in the opened folder: the record left behind is the one the person was asked about.
        if ((await lostTarget()).target !== target) refuse();
        const { rows, left } = await carried(account), suffix = '.set-aside.' + randomUUID();
        const site = await location();
        if (isWeak(site) !== weakDisk) refuse();
        const stage = await prepared(account, withAudit(freshRecord(site, rows), project, event));
        await account.check();
        for (const name of storeFiles) await store.move(name, name + suffix);
        if (claimFirst) await claim();
        if ((await Promise.all(storeFiles.map(name => identity(join(dirname(store.path), name))))).some(Boolean)) refuse();
        await store.check();
        await publish(account, stage, left, suffix);
        await store.check();
      });
      if (!claimFirst) await claim();
    }, true);
  });
  async function exclusiveDirectory(dir: string) {
    const handle = await parent(dir);
    try { await mkdir(join(pinned(handle), basename(dir)), 0o700); await handle.sync(); }
    finally { await handle.close(); }
  }
  const verify = async (state: State | null, data: Buffer | null) => {
    if (!state || state.pending || (state.current.generation === 0) !== (data === null) || custodyDigest(state.current) !== custodyDigest(await snapshot(state.current.generation, data))) return refuse();
    return state;
  };
  // A verified installation receipt may have survived a crash before the journal's final write.
  const verifiedReceipt = async (state: State | null, save: (next: State) => Promise<void>, data: Buffer | null) => {
    const valid = await complete(state, save, data);
    if (!valid.adoption) return valid;
    const { adoption, current } = await preview(false, false, !!valid.weak);
    if (!matchesAdoption(valid, adoption, current)) return refuse();
    const finished = { ...valid, adoption: null };
    await save(finished);
    return finished;
  };
  /** The staged file of a pending write, as the signed record keeps it over a restart: never by a device number, which a restart may change. */
  const staged = async (file: string) => {
    const info = await lstat(file, { bigint: true }).catch((error: unknown) => { if (isAbsent(error)) return null; throw error; });
    return info && custodyDigest([await kept() ? String(info.ino) : null]);
  };
  /** What a stopped write left, proven on disk: its complete expected successor, or exactly the content the same record names as the previous one.
   * Any other content is refused, however old or complete it is. */
  const settledState = async (state: State | null): Promise<State> => {
    if (!state?.pending) return refuse();
    const { pending, current } = state, data = await bytes(path, MAX_FILE_BYTES);
    // A first write starts only on a store that was never written; beside a written one this state is no product of a stopped write.
    if (pending === 'initializing' && current.generation !== 0) return refuse();
    if (pending !== 'initializing' && pending.envelope && pending.generation === current.generation + 1
      && (pending.envelope === current.envelope || (state.publication && await staged(path) === state.publication))
      && custodyDigest(await snapshot(pending.generation, data)) === custodyDigest(pending)) return { ...state, current: pending, pending: null, publication: null };
    if (custodyDigest(await snapshot(current.generation, data)) !== custodyDigest(current)) return refuse();
    // The sign-in that did not arrive had already taken the place of the earlier one's confirmation: the person signs in again.
    return { ...state, pending: null, publication: null, ...pending !== 'initializing' && pending.binding !== current.binding ? { bindingOwner: null } : {} };
  };
  const settle = async (state: State | null, save: (next: State) => Promise<void>) => {
    const next = await settledState(state);
    await save(next); return next;
  };
  /** Only under the store's lock: a running write must never lose its pending record to a reader. */
  const complete = async (state: State | null, save: (next: State) => Promise<void>, data: Buffer | null) => verify(state?.pending ? await settle(state, save) : state, data);
  const trust: SecretDocumentTrust = {
    weak: () => safe(unproven),
    // The reader holds the document lock too, so a pending write it finds has stopped.
    check: (directory, data) => safe(() => directory !== root ? refuse() : journal(false, async (state, save) =>
      (await verifiedReceipt(state, save, data)).current.key)),
    confirms: text => safe(() => withConfigWriteLock(path, () => journal(false, async (state, save) => {
      const { current, bindingOwner: verified } = await complete(state, save, await bytes(path, MAX_FILE_BYTES)), binding = sha256(text);
      return current.binding === binding && verified === bindingOwner(input, binding);
    }))),
    bind: text => safe(() => holding(path, held => journal(false, async (saved, save) => {
      const state = await complete(saved, save, await bytes(path, MAX_FILE_BYTES));
      if (!state.current.envelope || !await ownBinding(input, text)) refuse();
      const pending = { ...state.current, generation: state.current.generation + 1, binding: sha256(text) };
      const next = { ...state, pending, bindingOwner: bindingOwner(input, pending.binding) };
      await save(next);
      const link = join(dirname(held.path), registry.bindingFile);
      await writeTextAtomic(link, text, async () => { if (digest(await bytes(link)) !== state.current.binding) refuse(); await held.check(); });
      await settle(next, save);
    }), true)),
    publish: (directory, previous, encode, write) => safe(() => journal(false, async (saved, save) => {
      if (directory !== root || digest(await bytes(path, MAX_FILE_BYTES)) !== digest(previous)) refuse();
      const state = await complete(saved, save, previous);
      if (!previous) {
        if (!await input.authorize('first-write', firstWriteDigest(state))) refuse();
        await save({ ...state, pending: 'initializing' });
      }
      const text = await encode(), pending = await snapshot(state.current.generation + 1, Buffer.from(text));
      if (pending.binding !== state.current.binding || (previous && (pending.key !== state.current.key || pending.keyIdentity !== state.current.keyIdentity))) refuse();
      let publication: string | null = null;
      await write(text, async temp => {
        publication = await staged(temp) ?? refuse();
        await save({ ...state, pending, publication });
        // Only this staged inode may settle, and only over the original document in its original directory.
        if (custodyDigest(await snapshot(pending.generation, await bytes(temp, MAX_FILE_BYTES))) !== custodyDigest(pending)
          || digest(await bytes(path, MAX_FILE_BYTES)) !== digest(previous) || await staged(temp) !== publication) refuse();
      });
      if (!publication) refuse();
      await settle({ ...state, pending, publication }, save);
    })),
  };
  return { ...trust, initialize: () => initializePrivateSecretDocument(sealedDocument({ root, platform: process.platform }, trust)), preview: upgradePreview,
    emptyTarget: () => safe(() => withConfigWriteLock(path, () => journal(false, async (state, save) => {
      const data = await bytes(path, MAX_FILE_BYTES), current = await verifiedReceipt(state, save, data);
      return data ? null : firstWriteDigest(current);
    }))),
    lostTarget, setAside, join: joinStore, move: moveStore,
    /** What a move decision names, read after a running write finished; null: the record is of this place, or nothing complete is left to move.
     * `held`: the caller already holds the store's lock. */
    movable: (former: string | null, held = false) => safe(async () => {
      const plan = !await identity(root) ? null : held ? await movable(former) : await withConfigWriteLock(path, () => movable(former));
      return plan && { target: plan.target, from: plan.from, to: plan.to, others: plan.others, empty: plan.empty, weak: plan.weak };
    }),
    /** Read without the store's lock where the caller holds it or a later locked step decides; `locked` waits for a running write to finish. */
    joinable: (used: boolean, locked = false) => safe(async () => {
      const plan = locked && await identity(folder) ? await withConfigWriteLock(path, () => joinable(used)) : await joinable(used);
      return plan && { target: plan.target, others: plan.others, replaces: plan.replaces, empty: plan.empty, weak: plan.weak, weakened: plan.weakened };
    }),
    reserve: (consume?: () => Promise<void>) => first(true, consume),
    adopt: (consume?: () => Promise<void>, resuming?: boolean, event?: AuditEvent) => first(false, consume, resuming, event),
    /** Keeps a decision with the record while the ledger cannot hold it. */
    retain: (event: AuditEvent) => safe(() => withConfigWriteLock(path, () => journal(false, async (state, save) => {
      if (!state) return refuse();
      await save(withAudit(state, project, event));
    }))),
    /** Moves this project's waiting decision records into its ledger, also when its installation lost its place in the list. The caller's append is
     * idempotent by event id, so a crash before the last save repeats safely. */
    settleAudits: (append: (events: readonly AuditEvent[]) => Promise<void>) => safe(async () => {
      if (!project || !await identity(folder)) return;
      await withConfigWriteLock(path, () => anyJournal(false, async (state, save) => {
        const own = (row: Waiting) => row.project === project, rows = state?.audits ?? [];
        if (!rows.some(own)) return;
        await append(rows.filter(own).map(row => row.event));
        await save({ ...state!, audits: rows.filter(row => !own(row)) });
      }));
    }),
    reconcile: () => safe(() => withConfigWriteLock(path, () => journal(false, settle))) };
}
