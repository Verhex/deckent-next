import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, type FileHandle } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { PersonalCustodyError, personalCustodyOwnerSchema, type PersonalCustodyOwner, ENCRYPTED_FILE_SECRET_STORE_ID } from '#engine/index.js';
import { createHmacIntegrity, openPinnedParent, pathsShareTree, readPrivateFile, serializeJsonDocument, sha256, withConfigWriteLock,
  writeTextAtomic, type ProductLayout, persistedUuid, persistedInteger, readHostMetadata, linuxMountOverlap } from '#platform/index.js';
import { inspectFilesystemIdentity, localInstallationBindingSource } from '#adapters/core/installation-files/index.js';
import { withPrivateKeyFile } from '#adapters/core/local-keyring/index.js';
import { ENCRYPTED_FILE_SECRET_STORE_KEY, ENCRYPTED_FILE_SECRET_STORE_NAME, MAX_FILE_BYTES } from './encrypted.js';
import type { SecretDocumentTrust } from './file.js';
import { custodyDigest, observeLocalBacking, unsafeStoreDirectory } from './personal-host.js';
import { PERSONAL_CUSTODY_REGISTRY as registry } from './personal-registry.js';

const purpose = 'personal-store-trust.v1', record = purpose + '.json', keyFile = purpose + '.key';
const hash = z.string().regex(/^[0-9a-f]{64}$/u), number = persistedInteger().nonnegative().max(Number.MAX_SAFE_INTEGER);
const version = z.strictObject({ generation: number, envelope: hash.nullable(), key: hash.nullable(), keyIdentity: hash.nullable(), binding: hash.nullable() });
const schema = z.strictObject({ schemaVersion: z.literal(1), purpose: z.literal(purpose), instance: persistedUuid(),
  context: hash, device: hash, current: version, pending: z.union([version, z.literal('initializing'), z.null()]) });
type State = z.infer<typeof schema>;
const refuse = (): never => { throw new PersonalCustodyError('binding-changed'); };
const bytes = (path: string, limit = registry.metadataMaxBytes) => readPrivateFile(path, limit, { mode: 'exact0600' });
const digest = (data: Buffer | null) => data && sha256(data);
const pinned = (dir: FileHandle) => '/proc/self/fd/' + dir.fd;
const parent = async (path: string) => await openPinnedParent(path) ?? refuse();

/** Host inputs only. The caller owns the custody lock, the complete backup/restore set and the single-use installation transaction. */
interface Context {
  root: string; layout: ProductLayout; project: string; owner: PersonalCustodyOwner; selection: string;
  backups: readonly string[];
  authorize(step: 'new-installation' | 'first-write' | 'upgrade', targetDigest: string): Promise<boolean>;
}
async function observe(input: Context, directory: string) {
  const installation = await localInstallationBindingSource(input.layout).capture();
  if ('status' in installation || installation.source !== 'platform' || !installation.filesystemIdentity) return refuse();
  const mounts = await readHostMetadata('/proc/self/mountinfo', registry.hostMaxBytes);
  const roots = [input.root, directory], ids = [];
  for (const path of roots) {
    const stat = await lstat(path), fs = await inspectFilesystemIdentity(path);
    if (fs.status !== 'available' || linuxMountOverlap(path, mounts)) return refuse();
    await observeLocalBacking(path, stat.dev);
    ids.push(fs.identity);
  }
  if (linuxMountOverlap(directory, mounts, [input.layout.root, input.project, ...input.backups, '/tmp', '/var/tmp'])) return refuse();
  return { machine: installation.machineDigest, disk: custodyDigest([installation.filesystemIdentity, ...ids]), device: installation.device };
}

/** A single journal per physical store, shared by every operation. Test hosts replace only the account home and kernel observations. */
export function machineStoreTrust(input: Context, host = { home: userInfo().homedir, observe, unsafeStoreDirectory }) {
  const { root } = input, uid = process.getuid?.(), base = join(host.home, '.deckent-trust'), folder = join(base, sha256(root));
  const path = join(root, ENCRYPTED_FILE_SECRET_STORE_NAME), key = join(root, ENCRYPTED_FILE_SECRET_STORE_KEY);
  const checkDirectory = async (dir: string) => {
    const info = await lstat(dir);
    if (!uid || info.uid !== uid || (info.mode & 0o7777) !== 0o700 || await realpath(dir) !== dir || await host.unsafeStoreDirectory(dir, uid)) refuse();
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
  async function snapshot(generation: number, data: Buffer | null) {
    const binding = digest(await bytes(join(root, registry.bindingFile))), material = await bytes(key, 32);
    try {
      if ((!data && (material || binding)) || (data && material?.length !== 32)) return refuse();
      const info = material && await lstat(key);
      return version.parse({ generation, envelope: digest(data), key: digest(material), keyIdentity: info && custodyDigest([info.ino, info.uid, info.mode]), binding });
    } finally { material?.fill(0); }
  }
  async function journal<T>(create: boolean, work: (saved: State | null, save: (next: State) => Promise<void>) => Promise<T>) {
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
        await same();
        before = await bytes(target);
        if (!before?.equals(Buffer.from(text))) refuse();
      });
      await same(); await checkKey();
      if (digest(before) !== digest(await bytes(target))) refuse();
      return result;
    } finally { await dir.close(); }
  }
  const safe = async <T>(work: () => Promise<T>) => { try { return await work(); } catch { return refuse(); } };
  const first = (fresh: boolean) => safe(async () => {
    if (!uid || !input.backups.length || input.owner.principal.subject !== String(uid)) refuse();
    if (!fresh) await checkDirectory(root);
    const step = fresh ? 'new-installation' : 'upgrade';
    const original = fresh ? null : await bytes(path, MAX_FILE_BYTES);
    if (!fresh && !original) refuse();
    const current = fresh ? version.parse({ generation: 0, key: null, keyIdentity: null, binding: null, envelope: null }) : await snapshot(1, original);
    const approval = () => custodyDigest([step, personalCustodyOwnerSchema.parse(input.owner), hash.parse(input.selection), input.layout.root, root, current]);
    const target = approval();
    if (!await input.authorize(step, target) || approval() !== target) refuse();
    if (fresh) await exclusiveDirectory(root);
    await checkDirectory(root);
    await withConfigWriteLock(path, async () => {
      if (custodyDigest(await snapshot(current.generation, await bytes(path, MAX_FILE_BYTES))) !== custodyDigest(current)) refuse();
      const home = await parent(base);
      try {
        await mkdir(join(pinned(home), '.deckent-trust'), 0o700).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
        await home.sync();
      } finally { await home.close(); }
      const site = await location();
      await exclusiveDirectory(folder);
      await journal(true, (_, save) => save({ schemaVersion: 1, purpose, instance: randomUUID(), ...site, current, pending: null }));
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
  const settle = async (state: State | null, save: (next: State) => Promise<void>) => {
    if (!state?.pending || state.pending === 'initializing' || !state.pending.envelope || state.pending.generation !== state.current.generation + 1) return refuse();
    const actual = await snapshot(state.pending.generation, await bytes(path, MAX_FILE_BYTES));
    if (custodyDigest(actual) !== custodyDigest(state.pending)) refuse();
    await save({ ...state, current: actual, pending: null });
  };
  const trust: SecretDocumentTrust = {
    check: (directory, data) => safe(() => directory !== root ? refuse() : journal(false, async state => (await verify(state, data)).current.key)),
    publish: (directory, previous, encode, write) => safe(() => journal(false, async (saved, save) => {
      if (directory !== root || digest(await bytes(path, MAX_FILE_BYTES)) !== digest(previous)) refuse();
      const state = await verify(saved, previous);
      if (!previous) {
        if (!await input.authorize('first-write', custodyDigest(state))) refuse();
        await save({ ...state, pending: 'initializing' });
      }
      const text = await encode(), pending = await snapshot(state.current.generation + 1, Buffer.from(text));
      if (pending.binding !== state.current.binding || (previous && (pending.key !== state.current.key || pending.keyIdentity !== state.current.keyIdentity))) refuse();
      await save({ ...state, pending });
      await write(text);
      await settle({ ...state, pending }, save);
    })),
  };
  return { ...trust, reserve: () => first(true), adopt: () => first(false),
    reconcile: () => safe(() => withConfigWriteLock(path, () => journal(false, settle))) };
}
