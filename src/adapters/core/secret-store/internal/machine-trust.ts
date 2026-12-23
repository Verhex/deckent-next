import { auditEventSchema, installationBindingCaptureV2Projection, type AuditEvent } from '#domain/index.js';
import { bindingSchema } from './personal.js';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename, type FileHandle } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { PersonalCustodyError, personalCustodyOwnerSchema, type PersonalCustodyOwner, ENCRYPTED_FILE_SECRET_STORE_ID } from '#engine/index.js';
import { createHmacIntegrity, isAbsent, PrivateFileError, openPinnedParent, pathsShareTree, readPrivateFile, serializeJsonDocument, sha256, withConfigWriteLock,
  writeTextAtomic, type ProductLayout, persistedUuid, persistedInteger, readHostMetadata, linuxMountOverlap } from '#platform/index.js';
import { inspectFilesystemIdentity, localInstallationBindingSource } from '#adapters/core/installation-files/index.js';
import { withPrivateKeyFile } from '#adapters/core/local-keyring/index.js';
import { ENCRYPTED_FILE_SECRET_STORE_KEY, ENCRYPTED_FILE_SECRET_STORE_NAME, MAX_FILE_BYTES, sealedDocument, validateCandidate } from './encrypted.js';
import { initializePrivateSecretDocument, type SecretDocumentTrust } from './file.js';
import { custodyDigest, observePersonalStoreHost, observeLocalBacking, unsafeStoreDirectory, unsafeStoreParent } from './personal-host.js';
import { PERSONAL_CUSTODY_REGISTRY as registry } from './personal-registry.js';

const purpose = 'personal-store-trust.v1', record = purpose + '.json', keyFile = purpose + '.key';
const hash = z.string().regex(/^[0-9a-f]{64}$/u), number = persistedInteger().nonnegative().max(Number.MAX_SAFE_INTEGER);
const version = z.strictObject({ generation: number, envelope: hash.nullable(), key: hash.nullable(), keyIdentity: hash.nullable(), binding: hash.nullable() });
const schema = z.strictObject({ schemaVersion: z.literal(1), purpose: z.literal(purpose), instance: persistedUuid(),
  context: hash, owner: hash, device: hash, current: version, adoption: hash.nullish(), publication: hash.nullish(),
  // Decisions taken before the ledger could hold them. The service start moves each into the ledger once. The last places are kept for store
  // decisions, so repeated key changes can never block one.
  audits: z.array(auditEventSchema).max(registry.waitingAuditsMax).nullish(), pending: z.union([version, z.literal('initializing'), z.null()]) });
type State = z.infer<typeof schema>;
const refuse = (): never => { throw new PersonalCustodyError('binding-changed'); };
async function safe<T>(work: () => Promise<T>) {
  try { return await work(); }
  catch (error) { if (error instanceof PersonalCustodyError) throw error; return refuse(); }
}
const bytes = (path: string, limit = registry.metadataMaxBytes) => readPrivateFile(path, limit, { mode: 'exact0600' });
const digest = (data: Buffer | null) => data && sha256(data);
const neverWritten = version.parse({ generation: 0, key: null, keyIdentity: null, binding: null, envelope: null });
const identity = async (path: string) => {
  const info = await lstat(path, { bigint: true }).catch((error: unknown) => isAbsent(error) ? null : refuse());
  return info && custodyDigest([String(info.dev), String(info.ino)]);
};
const pinned = (dir: FileHandle) => '/proc/self/fd/' + dir.fd;
const parent = async (path: string) => await openPinnedParent(path) ?? refuse();

/** Host inputs only. The caller owns the custody lock, the complete backup/restore set and the single-use installation transaction. */
export interface MachineTrustContext {
  root: string; layout: ProductLayout; project: string; owner: PersonalCustodyOwner; selection: string;
  backups: readonly string[];
  authorize(step: 'new-installation' | 'first-write' | 'upgrade' | 'empty-start' | 'set-aside', targetDigest: string): Promise<boolean>;
}
async function observe(input: MachineTrustContext, directory: string, previewMissing = false) {
  if (previewMissing && await unsafeStoreParent(directory, process.getuid!())) throw new PersonalCustodyError('unsafe-root');
  const installation = await localInstallationBindingSource(input.layout).capture();
  if ('status' in installation || installation.source !== 'platform' || !installation.filesystemIdentity) throw new PersonalCustodyError('unknown-locality');
  const mounts = await readHostMetadata('/proc/self/mountinfo', registry.hostMaxBytes);
  const roots = [input.root, directory], ids = [];
  for (const path of roots) {
    // An upgrade preview must not create the trust directory. Check its backing through the existing parent.
    const observed = previewMissing && path === directory ? dirname(path) : path;
    const stat = await lstat(observed), fs = await inspectFilesystemIdentity(observed);
    if (fs.status !== 'available' || linuxMountOverlap(path, mounts)) throw new PersonalCustodyError('unknown-locality');
    await observeLocalBacking(observed, stat.dev);
    ids.push(fs.identity);
  }
  if (linuxMountOverlap(directory, mounts, [input.layout.root, input.project, ...input.backups, '/tmp', '/var/tmp'])) throw new PersonalCustodyError('unsafe-root');
  return { machine: installation.machineDigest, disk: custodyDigest([installation.filesystemIdentity, ...ids]), device: installation.device };
}

function machineJournal(folder: string, location: () => Promise<{ context: string; owner: string; device: string }>,
  checkDirectory: (dir: string) => Promise<{ dev: number; ino: number }>, currentOnly = true) {
  return async function journal<T>(create: boolean, work: (saved: State | null, save: (next: State) => Promise<void>) => Promise<T>) {
    const site = await location(), dir = await parent(join(folder, record)), target = join(pinned(dir), record);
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
      let before = await bytes(target);
      const encode = (state: State) => serializeJsonDocument({ state, mac: authority.sign(serializeJsonDocument(state)) });
      let saved = null;
      if (before) {
        const parsed = z.strictObject({ state: schema, mac: hash }).parse(JSON.parse(before.toString('utf8')));
        saved = parsed.state;
        if (create || !authority.verify(serializeJsonDocument(saved), parsed.mac, purpose)
          || !before.equals(Buffer.from(serializeJsonDocument(parsed)))) return refuse();
        // The owner is judged first, wherever the reader's own folders are: a second installation on this store must learn that it is not its own.
        if (saved.owner !== site.owner) throw new PersonalCustodyError('other-owner');
        if (currentOnly && saved.context !== site.context) return refuse();
      } else if (!create) return refuse();
      const result = await work(saved, async next => {
        const text = encode(schema.parse({ ...next, device: site.device }));
        if (next.context !== site.context || Buffer.byteLength(text) > registry.metadataMaxBytes) refuse();
        await writeTextAtomic(target, text, async () => {
          await same(); await checkKey();
          if (digest(before) !== digest(await bytes(target))) refuse();
        });
        await same(); before = await bytes(target);
        if (!before?.equals(Buffer.from(text))) refuse();
      });
      await same(); await checkKey();
      if (digest(before) !== digest(await bytes(target))) refuse();
      return result;
    } finally { await dir.close(); }
  };
}

function storeSnapshot(root: string) {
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
      return version.parse({ generation, envelope: digest(data), key: digest(material), keyIdentity: info && custodyDigest([info.ino, info.uid, info.mode]), binding });
    } finally { material?.fill(0); }
  };
}

async function validateBinding(input: MachineTrustContext, text: string) {
  const root = input.root, uid = process.getuid?.();
  const binding = bindingSchema.parse(JSON.parse(text)), current = await localInstallationBindingSource(input.layout).capture();
  const host = await observePersonalStoreHost(root, binding.uid);
  if ('status' in current || current.source !== 'platform' || binding.uid !== uid || serializeJsonDocument(binding) !== text
    || binding.installationId !== input.owner.installationId || custodyDigest(binding.principal) !== custodyDigest(input.owner.principal)
    || binding.locationDigest !== host.locationDigest || binding.keyIdentityDigest !== host.keyIdentityDigest
    || binding.installationLocationDigest !== custodyDigest(installationBindingCaptureV2Projection(current))) refuse();
}

/** The state a first-write decision binds; a decision record waiting for the ledger does not change it. */
const firstWriteDigest = ({ audits: ignored, ...state }: State) => { void ignored; return custodyDigest(state); };
const withAudit = (state: State, event?: AuditEvent): State => {
  if (!event) return state;
  const waiting = state.audits ?? [], { subject } = event;
  // A repeated confirmation of the same target keeps the first record; every other change is its own record.
  return subject.kind === 'store-trust' && waiting.some(kept => custodyDigest(kept.subject) === custodyDigest(subject)) ? state : { ...state, audits: [...waiting, event] };
};
const matchesAdoption = (saved: State, target: string, current: State['current']) =>
  saved.adoption === target && !saved.pending && custodyDigest(saved.current) === custodyDigest(current);

/** A single journal per physical store, shared by every operation. Test hosts replace only the account home and kernel observations. */
export function machineStoreTrust(input: MachineTrustContext, host = { home: userInfo().homedir, observe, unsafeStoreDirectory }) {
  const { root } = input, uid = process.getuid?.(), base = join(host.home, '.deckent-trust'), folder = join(base, sha256(root));
  const path = join(root, ENCRYPTED_FILE_SECRET_STORE_NAME), snapshot = storeSnapshot(root);
  const storeFiles = [ENCRYPTED_FILE_SECRET_STORE_NAME, ENCRYPTED_FILE_SECRET_STORE_KEY, registry.bindingFile];
  const checkDirectory = async (dir: string) => {
    const info = await lstat(dir);
    if (!uid || info.uid !== uid || (info.mode & 0o7777) !== 0o700 || await realpath(dir) !== dir || await host.unsafeStoreDirectory(dir, uid)) throw new PersonalCustodyError('unsafe-root');
    return info;
  };
  async function location() {
    if (!input.backups.length || input.owner.principal.subject !== String(uid)) refuse();
    const account = await checkDirectory(base), store = await checkDirectory(root), install = await lstat(input.layout.root);
    const observed = await host.observe(input, base);
    for (const other of [root, input.project, input.layout.root, ...input.backups]) {
      if (!other || await realpath(other) !== other || !(await lstat(other)).isDirectory() || await pathsShareTree(base, other)) refuse();
    }
    const owner = personalCustodyOwnerSchema.parse(input.owner);
    const context = custodyDigest([purpose, uid, owner.principal, ENCRYPTED_FILE_SECRET_STORE_ID, hash.parse(input.selection),
      hash.parse(observed.machine), hash.parse(observed.disk), input.layout.root, install.ino, root, store.ino, base, account.ino]);
    return { context, owner: custodyDigest([owner.installationId, owner.companyId, owner.scopeId]), device: custodyDigest([observed.device, store.dev, account.dev, install.dev]) };
  }
  const journal = machineJournal(folder, location, checkDirectory);
  const preview = async (fresh: boolean, candidate = false) => {
    if (!uid || !input.backups.length || input.owner.principal.subject !== String(uid)) refuse();
    if (!fresh) await checkDirectory(root);
    const original = fresh ? null : await bytes(path, MAX_FILE_BYTES);
    // Only a location with neither the file, its key nor a sign-in binding was never written. One of them alone is a damaged pair.
    const empty = !fresh && !original && !(await Promise.all(storeFiles.map(name => identity(join(root, name))))).some(Boolean);
    if (!fresh && !original && !empty) throw new PersonalCustodyError(candidate ? 'invalid-pair' : 'binding-changed');
    const step = fresh ? 'new-installation' : empty ? 'empty-start' : 'upgrade';
    const current = original ? await snapshot(1, original, candidate) : neverWritten;
    if (current.binding) await validateBinding(input, (await bytes(join(root, registry.bindingFile)) ?? refuse()).toString('utf8'));
    const digestOf = (name: string) => custodyDigest([name, personalCustodyOwnerSchema.parse(input.owner), hash.parse(input.selection), input.layout.root, root, current]);
    // An interrupted new installation is finished by the person's empty start, never by the installer again.
    return { step, current, empty, target: digestOf(step), adoption: digestOf(fresh ? 'empty-start' : step) } as const;
  };
  /** `pair`: an existing store must also open with its key, so a store that adoption would refuse is known before the person is asked. */
  const upgradePreview = (partial: boolean, pair = false) => safe(async () => {
    const resuming = !!await identity(folder);
    if (partial && !resuming) return refuse();
    if (!resuming) {
      await checkDirectory(root);
      if (await identity(base)) await location();
      else await host.observe(input, base, true);
    }
    // The signed record is read first: another owner's store is named before its files are judged.
    if (resuming) await journal(false, async () => undefined);
    const { target, current, empty } = await preview(false, !resuming);
    if (resuming) await journal(false, async saved => {
      if (!saved || !matchesAdoption(saved, target, current)) refuse();
    });
    if (pair && !empty) await validateCandidate(root, await bytes(path, MAX_FILE_BYTES) ?? refuse(), current.key ?? refuse()).catch(() => { throw new PersonalCustodyError('invalid-pair'); });
    return { target, resuming, empty };
  });
  const first = (fresh: boolean, consume?: () => Promise<void>, resuming?: boolean, event?: AuditEvent) => safe(async () => {
    const { step, current, target, adoption } = await preview(fresh);
    if (!await input.authorize(step, target) || (await preview(fresh)).target !== target) refuse();
    if (fresh) await exclusiveDirectory(root);
    await checkDirectory(root);
    await withConfigWriteLock(path, async () => {
      const original = await bytes(path, MAX_FILE_BYTES);
      const unchanged = async () => {
        if (custodyDigest(await snapshot(current.generation, await bytes(path, MAX_FILE_BYTES))) !== custodyDigest(current)) refuse();
      };
      await unchanged();
      await accountFolder();
      const site = await location();
      const exists = await identity(folder);
      if ((exists && (fresh || !consume)) || (resuming !== undefined && resuming !== !!exists)) refuse();
      if (!exists) {
        if (original) await validateCandidate(root, original, current.key ?? refuse())
          .catch(() => { throw new PersonalCustodyError('invalid-pair'); });
        await publishRecord(withAudit({ schemaVersion: 1, purpose, instance: randomUUID(), ...site, current, ...(consume ? { adoption } : {}), pending: null }, event), unchanged);
      }
      if (consume) await journal(false, async (saved, save) => {
        if (!saved || !matchesAdoption(saved, adoption, current)) return refuse();
        await unchanged();
        const state = withAudit(saved, event);
        if (state !== saved) await save(state);
        await consume();
        await save({ ...state, adoption: null });
      });
    });
  });
  async function accountFolder() {
    const home = await parent(base);
    try {
      await mkdir(join(pinned(home), '.deckent-trust'), 0o700).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
      await home.sync();
    } finally { await home.close(); }
  }
  async function moveAside(target: string, suffix: string) {
    const dir = await parent(target), name = basename(target);
    try {
      await rename(join(pinned(dir), name), join(pinned(dir), name + suffix)).catch((error: unknown) => { if (!isAbsent(error)) throw error; });
      await dir.sync();
    } finally { await dir.close(); }
  }
  /** The folder takes its final name only with a complete signed record inside, so an interruption never leaves an unreadable decision. */
  async function publishRecord(state: State, admit: () => Promise<void>, replaced?: string) {
    const stage = folder + '.' + randomUUID();
    await exclusiveDirectory(stage);
    await machineJournal(stage, location, checkDirectory)(true, async (_, save) => { await admit(); await save(state); });
    if (replaced) await moveAside(folder, replaced);
    const account = await parent(folder);
    try {
      await rename(join(pinned(account), basename(stage)), join(pinned(account), basename(folder)));
      await account.sync();
    } finally { await account.close(); }
  }
  /** What a set-aside decision names: this installation, this place and the exact files and record that will be left behind. */
  const lostTarget = () => safe(async () => {
    if (!uid || input.owner.principal.subject !== String(uid)) refuse();
    await checkDirectory(root);
    if (await identity(base)) {
      // Without a provable place a new record could not be kept either, so nothing may be moved.
      await location().catch((error: unknown) => { throw error instanceof PersonalCustodyError && error.reason !== 'binding-changed' ? error : new PersonalCustodyError('unsafe-root'); });
    } else await host.observe(input, base, true);
    // A signed record of another installation or scope protects that owner's store. Only a missing, unreadable or own record lets go.
    if (await identity(folder)) await journal(false, async () => undefined).catch((error: unknown) => { if (error instanceof PersonalCustodyError && error.reason === 'other-owner') throw error; });
    const files = await Promise.all([...storeFiles.map(name => join(root, name)), folder, join(folder, record)].map(identity));
    return custodyDigest(['set-aside', personalCustodyOwnerSchema.parse(input.owner), hash.parse(input.selection), input.layout.root, root, files]);
  });
  /** A store no proof can open is left behind, never opened: its files and record keep their content under a new name and a new empty record takes the
   * place. The receipt is claimed around the swap so that every interruption leaves a receipt or a record, and the old content stays closed. */
  const setAside = (claim: () => Promise<void>, claimFirst: boolean, event?: AuditEvent) => safe(async () => {
    const target = await lostTarget();
    if (!await input.authorize('set-aside', target)) refuse();
    await withConfigWriteLock(path, async () => {
      if (await lostTarget() !== target) refuse();
      await accountFolder();
      const site = await location();
      // Decisions still waiting for the ledger move to the new record when the old one is this owner's and signed.
      const waiting = await machineJournal(folder, location, checkDirectory, false)(false, async saved => saved?.audits ?? null).catch(() => null);
      // Nothing is moved when its own record could not be kept.
      if ((waiting?.length ?? 0) >= registry.waitingAuditsMax) refuse();
      const suffix = '.set-aside.' + randomUUID();
      for (const name of storeFiles) await moveAside(join(root, name), suffix);
      if (claimFirst) await claim();
      await publishRecord(withAudit({ schemaVersion: 1, purpose, instance: randomUUID(), ...site, current: neverWritten, audits: waiting, pending: null }, event),
        async () => { if ((await Promise.all(storeFiles.map(name => identity(join(root, name))))).some(Boolean)) refuse(); }, suffix);
      if (!claimFirst) await claim();
    });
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
    const valid = await verify(state?.pending ? await settle(state, save) : state, data);
    if (!valid.adoption) return valid;
    const { target, current } = await preview(false);
    if (!matchesAdoption(valid, target, current)) return refuse();
    const complete = { ...valid, adoption: null };
    await save(complete);
    return complete;
  };
  const settle = async (state: State | null, save: (next: State) => Promise<void>) => {
    if (!state?.pending || state.pending === 'initializing' || !state.pending.envelope || state.pending.generation !== state.current.generation + 1) return refuse();
    if (state.pending.envelope !== state.current.envelope && (!state.publication || await identity(path) !== state.publication)) return refuse();
    const actual = await snapshot(state.pending.generation, await bytes(path, MAX_FILE_BYTES));
    if (custodyDigest(actual) !== custodyDigest(state.pending)) refuse();
    const next = { ...state, current: actual, pending: null, publication: null };
    await save(next); return next;
  };
  const trust: SecretDocumentTrust = {
    // The reader holds the document lock too. Only the complete expected successor can close a pending write.
    check: (directory, data) => safe(() => directory !== root ? refuse() : journal(false, async (state, save) =>
      (await verifiedReceipt(state, save, data)).current.key)),
    confirms: text => safe(() => withConfigWriteLock(path, () => journal(false, async state =>
      (await verify(state, await bytes(path, MAX_FILE_BYTES))).current.binding === sha256(text)))),
    bind: text => safe(() => withConfigWriteLock(path, () => journal(false, async (saved, save) => {
      const state = await verify(saved, await bytes(path, MAX_FILE_BYTES));
      if (!state.current.envelope || state.current.binding) refuse();
      await validateBinding(input, text);
      const pending = { ...state.current, generation: state.current.generation + 1, binding: sha256(text) };
      await save({ ...state, pending });
      await writeTextAtomic(join(root, registry.bindingFile), text, async () => { if (await bytes(join(root, registry.bindingFile))) refuse(); });
      await settle({ ...state, pending }, save);
    }))),
    publish: (directory, previous, encode, write) => safe(() => journal(false, async (saved, save) => {
      if (directory !== root || digest(await bytes(path, MAX_FILE_BYTES)) !== digest(previous)) refuse();
      const state = await verify(saved, previous);
      if (!previous) {
        if (!await input.authorize('first-write', firstWriteDigest(state))) refuse();
        await save({ ...state, pending: 'initializing' });
      }
      const text = await encode(), pending = await snapshot(state.current.generation + 1, Buffer.from(text));
      if (pending.binding !== state.current.binding || (previous && (pending.key !== state.current.key || pending.keyIdentity !== state.current.keyIdentity))) refuse();
      let publication: string | null = null;
      await write(text, async temp => {
        publication = await identity(temp) ?? refuse();
        await save({ ...state, pending, publication });
        // Only this staged inode may settle, and only over the original document in its original directory.
        if (custodyDigest(await snapshot(pending.generation, await bytes(temp, MAX_FILE_BYTES))) !== custodyDigest(pending)
          || digest(await bytes(path, MAX_FILE_BYTES)) !== digest(previous) || await identity(temp) !== publication) refuse();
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
    lostTarget, setAside,
    reserve: (consume?: () => Promise<void>) => first(true, consume),
    adopt: (consume?: () => Promise<void>, resuming?: boolean, event?: AuditEvent) => first(false, consume, resuming, event),
    /** Keeps a first-write decision with the record while the ledger cannot hold it. */
    /** False: the bounded waiting list is full and nothing changed. */
    retain: (event: AuditEvent) => safe(() => withConfigWriteLock(path, () => journal(false, async (state, save) => {
      if (!state) return refuse();
      const next = withAudit(state, event);
      if (next !== state && event.subject.kind !== 'store-trust' && next.audits!.length > registry.waitingChangesMax) return false;
      if (next !== state) await save(next);
      return true;
    }))),
    /** Moves waiting decision records into the ledger. The caller's append is idempotent by event id, so a crash before the last save repeats safely. */
    settleAudits: (record: (events: readonly AuditEvent[]) => Promise<void>) => safe(() => withConfigWriteLock(path, () => journal(false, async (state, save) => {
      if (!state?.audits?.length) return;
      await record(state.audits);
      await save({ ...state, audits: null });
    }))),
    reconcile: () => safe(() => withConfigWriteLock(path, () => journal(false, settle))) };
}
