import { installationBindingCaptureV2Projection } from '#domain/index.js';
import { bindingSchema } from './personal.js';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, type FileHandle } from 'node:fs/promises';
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
  context: hash, device: hash, current: version, adoption: hash.nullish(), publication: hash.nullish(), pending: z.union([version, z.literal('initializing'), z.null()]) });
type State = z.infer<typeof schema>;
const refuse = (): never => { throw new PersonalCustodyError('binding-changed'); };
async function safe<T>(work: () => Promise<T>) {
  try { return await work(); }
  catch (error) { if (error instanceof PersonalCustodyError) throw error; return refuse(); }
}
const bytes = (path: string, limit = registry.metadataMaxBytes) => readPrivateFile(path, limit, { mode: 'exact0600' });
const digest = (data: Buffer | null) => data && sha256(data);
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
  authorize(step: 'new-installation' | 'first-write' | 'upgrade', targetDigest: string): Promise<boolean>;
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

function machineJournal(folder: string, location: () => Promise<{ context: string; device: string }>,
  checkDirectory: (dir: string) => Promise<{ dev: number; ino: number }>) {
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
        if (create || saved.context !== site.context || !authority.verify(serializeJsonDocument(saved), parsed.mac, purpose)
          || !before.equals(Buffer.from(serializeJsonDocument(parsed)))) return refuse();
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

const matchesAdoption = (saved: State, target: string, current: State['current']) =>
  saved.adoption === target && !saved.pending && custodyDigest(saved.current) === custodyDigest(current);

/** A single journal per physical store, shared by every operation. Test hosts replace only the account home and kernel observations. */
export function machineStoreTrust(input: MachineTrustContext, host = { home: userInfo().homedir, observe, unsafeStoreDirectory }) {
  const { root } = input, uid = process.getuid?.(), base = join(host.home, '.deckent-trust'), folder = join(base, sha256(root));
  const path = join(root, ENCRYPTED_FILE_SECRET_STORE_NAME), snapshot = storeSnapshot(root);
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
    const context = custodyDigest([purpose, uid, personalCustodyOwnerSchema.parse(input.owner), ENCRYPTED_FILE_SECRET_STORE_ID, hash.parse(input.selection),
      hash.parse(observed.machine), hash.parse(observed.disk), input.layout.root, install.ino, root, store.ino, base, account.ino]);
    return { context, device: custodyDigest([observed.device, store.dev, account.dev, install.dev]) };
  }
  const journal = machineJournal(folder, location, checkDirectory);
  const preview = async (fresh: boolean, candidate = false) => {
    if (!uid || !input.backups.length || input.owner.principal.subject !== String(uid)) refuse();
    if (!fresh) await checkDirectory(root);
    const step = fresh ? 'new-installation' : 'upgrade', original = fresh ? null : await bytes(path, MAX_FILE_BYTES);
    if (candidate && !original) throw new PersonalCustodyError('invalid-pair');
    if (!fresh && !original) refuse();
    const current = fresh ? version.parse({ generation: 0, key: null, keyIdentity: null, binding: null, envelope: null }) : await snapshot(1, original, candidate);
    if (current.binding) await validateBinding(input, (await bytes(join(root, registry.bindingFile)) ?? refuse()).toString('utf8'));
    const target = custodyDigest([step, personalCustodyOwnerSchema.parse(input.owner), hash.parse(input.selection), input.layout.root, root, current]);
    return { step, current, target } as const;
  };
  const upgradePreview = (partial: boolean) => safe(async () => {
    const resuming = !!await identity(folder);
    if (partial && !resuming) return refuse();
    if (!resuming) {
      await checkDirectory(root);
      if (await identity(base)) await location();
      else await host.observe(input, base, true);
    }
    const { target, current } = await preview(false, !resuming);
    if (resuming) await journal(false, async saved => {
      if (!saved || !matchesAdoption(saved, target, current)) refuse();
    });
    return { target, resuming };
  });
  const first = (fresh: boolean, consume?: () => Promise<void>, resuming?: boolean) => safe(async () => {
    const { step, current, target } = await preview(fresh);
    if (!await input.authorize(step, target) || (await preview(fresh)).target !== target) refuse();
    if (fresh) await exclusiveDirectory(root);
    await checkDirectory(root);
    await withConfigWriteLock(path, async () => {
      const original = await bytes(path, MAX_FILE_BYTES);
      if (custodyDigest(await snapshot(current.generation, original)) !== custodyDigest(current)) refuse();
      const home = await parent(base);
      try {
        await mkdir(join(pinned(home), '.deckent-trust'), 0o700).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
        await home.sync();
      } finally { await home.close(); }
      const site = await location();
      const exists = await identity(folder);
      if ((exists && !consume) || (resuming !== undefined && resuming !== !!exists)) refuse();
      if (!exists) {
        if (!fresh) await validateCandidate(root, original ?? refuse(), current.key ?? refuse())
          .catch(() => { throw new PersonalCustodyError('invalid-pair'); });
        await exclusiveDirectory(folder);
      }
      await journal(!exists, async (saved, save) => {
        if (saved && !matchesAdoption(saved, target, current)) return refuse();
        if (custodyDigest(await snapshot(current.generation, await bytes(path, MAX_FILE_BYTES))) !== custodyDigest(current)) refuse();
        const state = saved ?? { schemaVersion: 1 as const, purpose, instance: randomUUID(), ...site, current, pending: null };
        if (!saved) await save(consume ? { ...state, adoption: target } : state);
        if (consume) {
          await consume();
          await save({ ...state, adoption: null });
        }
      });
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
        if (!await input.authorize('first-write', custodyDigest(state))) refuse();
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
      return data ? null : custodyDigest(current);
    }))),
    reserve: () => first(true), adopt: (consume?: () => Promise<void>, resuming?: boolean) => first(false, consume, resuming),
    reconcile: () => safe(() => withConfigWriteLock(path, () => journal(false, settle))) };
}
