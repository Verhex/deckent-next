import { constants, type BigIntStats } from 'node:fs';
import { open, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ErrorRegistry, inspectProductDirectory, prepareProductDirectory, createHmacIntegrity, PrivateFileError, privateDirectory, privateFile, PERMIT_EPOCH_DIRECTORY, productResourcePath, sha256, withConfigWriteLock,
  type ProductLayout } from '#platform/index.js';

/** Every local key is 256 bit (32 bytes): a versioned cryptographic invariant, not an operational limit or configuration. */
const KEY_LENGTH = 32;

/** Private local key custody, not an OS keyring. The directory must remain outside worker mounts. */
export async function openLocalIntegrityAuthority(layout: ProductLayout, filename: string, create = false) {
  return withLocalKey(layout, filename, create, 'INTEGRITY_KEY_UNAVAILABLE', material => createHmacIntegrity(sha256(material.toString('hex')), material));
}

/** Whether this key was never made here (no custody folder or no file): then nothing was sealed with it. A key that is there but unsafe or unreadable is not absent. */
export async function localIntegrityKeyAbsent(layout: ProductLayout, filename: string): Promise<boolean> {
  try { return await lstat(join(await inspectProductDirectory(layout, 'approvals'), filename)).catch(absent) === null; }
  catch (error) { return absent(error) === null; }
}

/** The installation's own 256-bit prefix-cache salt secret (VLLM-CACHE-SALT, owner 2026-10-07): a separate file next to, never derived
 * from, the integrity key; same custody (0600, owner, one link, O_NOFOLLOW). Created at init and, for an older installation, on first use.
 * Rotation: replace or remove the file (the next use creates a new one); every scope then gets a new salt and a cold prefix cache. */
export const PREFIX_CACHE_SALT_KEY_FILE = 'prefix-cache-salt.key';
/** cache_salt = HMAC-SHA256(installation secret, scopeId), base64url: 43 characters (256 bit), stable per secret and scope. */
export function derivePrefixCacheSalt(secret: Uint8Array, scopeId: string): string {
  if (secret.byteLength !== KEY_LENGTH || typeof scopeId !== 'string' || !scopeId) throw ErrorRegistry.createError('PREFIX_CACHE_SALT_UNAVAILABLE');
  return createHmac('sha256', secret).update(scopeId, 'utf8').digest('base64url');
}
/** The salt of one scope; an unsafe, unreadable or (with `create` false) absent secret is `PREFIX_CACHE_SALT_UNAVAILABLE`, never a fallback.
 * `integrityKeyFile` is the configured integrity key name: a configuration naming the salt file as that key is refused (one key, one use). */
export async function localPrefixCacheSalt(layout: ProductLayout, scopeId: string, integrityKeyFile: string, create = true): Promise<string> {
  if (integrityKeyFile === PREFIX_CACHE_SALT_KEY_FILE) throw ErrorRegistry.createError('PREFIX_CACHE_SALT_UNAVAILABLE');
  return withLocalKey(layout, PREFIX_CACHE_SALT_KEY_FILE, create, 'PREFIX_CACHE_SALT_UNAVAILABLE', secret => derivePrefixCacheSalt(secret, scopeId));
}
/** Creates the salt secret when absent (init); an existing one is only checked. */
export async function ensureLocalPrefixCacheSaltKey(layout: ProductLayout): Promise<void> {
  await withLocalKey(layout, PREFIX_CACHE_SALT_KEY_FILE, true, 'PREFIX_CACHE_SALT_UNAVAILABLE', () => undefined);
}

/** The permit epoch: random bytes in their own folder, in no backup set, replaced by every restore and by `init identity --keep|--new`. No configured key file can have this
 * place: `approvals.keyFile` is one name without a folder and never starts with a dot, and the layout refuses a resource in it. A standing start limit and a job's delivery permit are sealed with its digest and work
 * only while it is still this one, so a restored ledger brings none of them back to life. A service restart never changes it. */
export { PERMIT_EPOCH_DIRECTORY };
export const PERMIT_EPOCH_FILE = 'epoch.key';
/** Its digest, or null when there is none that can be read: then no permit works. `create` (a person's limit or a job's permit is being made) writes the first one. */
export async function localPermitEpoch(layout: ProductLayout, create = false): Promise<string | null> {
  const read = async () => withPrivateKeyFile(await permitEpochDirectory(await inspectProductDirectory(layout, 'approvals'), false), PERMIT_EPOCH_FILE, false,
    material => createHmac('sha256', material).update('permit-epoch:1').digest('hex'));
  const found = await read().catch(() => null); if (found || !create) return found;
  try {
    const directory = await permitEpochDirectory(await prepareProductDirectory(layout, 'approvals'), true), path = join(directory, PERMIT_EPOCH_FILE);
    // Two first makers meet at the lock and the second one reads the first one's; one that is there but unsafe is never replaced here.
    await withConfigWriteLock(path, async () => { if (!await lstat(path).catch(absent)) await publishPermitEpoch(directory); });
    return await read();
  } catch { throw ErrorRegistry.createError('INTEGRITY_KEY_UNAVAILABLE'); }
}
/** Temporary names beside a key, `.<file>.restore-<uuid>`: a restore removes what an interrupted one left. */
export const KEY_TEMP_INFIX = '.restore-';
const absent = (error: unknown) => { if (['ENOENT', 'MANAGED_FILE_MISSING'].includes(String((error as { code?: unknown } | null)?.code))) return null; throw error; };
async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}
/** The epoch's folder: a real one of this user that nobody else can open, never a link. */
async function permitEpochDirectory(approvals: string, create: boolean): Promise<string> {
  const path = join(approvals, PERMIT_EPOCH_DIRECTORY);
  if (create) await mkdir(path, { mode: 0o700 }).then(() => syncDirectory(approvals), (error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  if (!await privateDirectory(path)) throw new PrivateFileError('unsafe');
  return path;
}
/** Written whole under a temporary name, then renamed: an interrupted write never leaves a part of an epoch under its name. */
async function publishPermitEpoch(directory: string): Promise<void> {
  const temp = join(directory, `.${PERMIT_EPOCH_FILE}${KEY_TEMP_INFIX}${randomUUID()}`), handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try { await handle.writeFile(randomBytes(KEY_LENGTH)); await handle.chmod(0o600); await handle.sync(); } finally { await handle.close(); }
    await rename(temp, join(directory, PERMIT_EPOCH_FILE));
  } catch (error) { await rm(temp, { force: true }).catch(() => undefined); throw error; }
  await syncDirectory(directory);
}
/** Puts a new epoch in place at once; the replaced one is not kept. Every limit and job permit given before is over. Any failure is the caller's: it must not go on. */
export async function replacePermitEpoch(approvals: string): Promise<void> { await publishPermitEpoch(await permitEpochDirectory(approvals, true)); }
/** The same for an installation whose identity a person or the policy settles in its folder. False = it has no epoch, so nothing here works anyway and none is made. */
export async function renewLocalPermitEpoch(layout: ProductLayout): Promise<boolean> {
  if (!await lstat(join(productResourcePath(layout, 'approvals'), PERMIT_EPOCH_DIRECTORY, PERMIT_EPOCH_FILE)).catch(absent)) return false;
  await replacePermitEpoch(await inspectProductDirectory(layout, 'approvals')); return true;
}

async function withLocalKey<T>(layout: ProductLayout, filename: string, create: boolean, failure: 'INTEGRITY_KEY_UNAVAILABLE' | 'PREFIX_CACHE_SALT_UNAVAILABLE',
  use: (material: Buffer) => T): Promise<T> {
  try {
    const directory = create ? await prepareProductDirectory(layout, 'approvals') : await inspectProductDirectory(layout, 'approvals');
    return await withPrivateKeyFile(directory, filename, create, use);
  } catch { throw ErrorRegistry.createError(failure); }
}

/**
 * One 256-bit key file in an existing private directory, under the local-key custody rules: opened without following links and without
 * blocking, a regular single-linked file of this user with mode exactly 0600 (`privateFile` exact0600) and exactly `shape.length` bytes (32).
 * With `create`, an absent file is created exclusively (O_EXCL) from fresh random bytes, fsynced with its directory, under the bounded path
 * lock; an existing one is only checked, never replaced. Without `create` no lock is written. The material is zeroed after `use`. A custody
 * or size breach is `PrivateFileError('unsafe')`; other failures are raw (`ENOENT` for an absent key); callers type them.
 */
export async function withPrivateKeyFile<T>(directory: string, filename: string, create: boolean, use: (material: Buffer) => T,
  /** S8-5: a signer key file (PKCS#8 DER of one Ed25519 key) has its own fixed length and is generated by its caller; zeroed here after writing. */
  shape: { readonly length: number; readonly generate: () => Buffer } = { length: KEY_LENGTH, generate: () => randomBytes(KEY_LENGTH) },
  checkIdentity?: (opened: BigIntStats) => Promise<void>): Promise<T> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(filename)) throw new Error('name');
  const path = join(directory, filename);
  const access = create ? withConfigWriteLock : async <T>(_path: string, work: () => Promise<T>) => work();
  return access(path, async () => {
    let handle; let created = false;
    try {
      handle = await open(path, create ? constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      created = create;
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    }
    try {
      const info = await handle.stat(); const linked = await lstat(path);
      if (!privateFile(info, 'exact0600') || linked.isSymbolicLink() || linked.ino !== info.ino || linked.dev !== info.dev) throw new PrivateFileError('unsafe');
      await checkIdentity?.(await handle.stat({ bigint: true }));
      if (created) {
        const material = shape.generate();
        try { if (material.byteLength !== shape.length) throw new PrivateFileError('unsafe'); await handle.writeFile(material); await handle.sync(); } finally { material.fill(0); }
        const parent = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try { await parent.sync(); } finally { await parent.close(); }
      }
      if ((await handle.stat()).size !== shape.length) throw new PrivateFileError('unsafe');
      const material = Buffer.alloc(shape.length);
      try {
        if ((await handle.read(material, 0, shape.length, 0)).bytesRead !== shape.length) throw new Error('read');
        return use(material);
      } finally { material.fill(0); }
    } finally { await handle.close(); }
  });
}
