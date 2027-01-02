import type { BigIntStats, Stats } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { assertGlobalConfigEnvironment, isAbsent as missing, isCodedError, persistedString, DeckentError, ErrorRegistry, PRIVATE_PERMISSION_MASK, PrivateFileError, readPrivateFile, serializeJsonDocument, withBoundTextTarget, withHeldFolder, type BoundTextTarget } from '#platform/index.js';
import { PersonalCustodyError, FILE_SECRET_STORE_ID, SECRET_NAME_PATTERN, SECRET_VALUE_MAX_BYTES, isSecretName, isSecretValue, type SecretStore, type SecretStoreErrorCode, type SecretStoreFactory,
  type SecretStoreContext, type SecretStoreInspection } from '#engine/index.js';
import { assertSecretStorageProtection } from '#engine/index.js';

export { FILE_SECRET_STORE_ID };
export const FILE_SECRET_STORE_NAME = 'secrets.json';
/** The one bound of the store document, in UTF-8 bytes of its JSON text: the reader refuses a larger document and the writer never produces one. */
export const FILE_SECRET_STORE_MAX_BYTES = 1_048_576;
/** Store document v1: names in the `$DECK` grammar, non-empty values within the byte bound (owner B2-8: a hand-edited value over it makes
 * the whole store corrupt); `persistedString` keeps the UTF-16 check for Astra 2935 parity. Nothing else. */
const documentSchema = z.strictObject({ schemaVersion: z.literal(1),
  secrets: z.record(z.string().regex(SECRET_NAME_PATTERN), persistedString(z.string().min(1).max(SECRET_VALUE_MAX_BYTES)).refine(isSecretValue)) });

export interface FileSecretStoreOptions {
  /** The installation (global) root; null when none resolves (no HOME and no override): the store is then unavailable. */
  readonly root: string | null;
  readonly platform: string;
  /** Bound on waiting for the store's write lock (the config writer lock, per path); contention is `CONFIG_WRITE_LOCKED`. */
  readonly lockTimeoutMs?: number;
  /** The caller's condition on the root (the folder the person was shown is still there): held around every read, before anything is created, right before
   * the document is replaced and after it; a failure after it is an unknown outcome. */
  readonly checkTarget?: () => Promise<void>;
  /** The same condition for a writer: a selected folder that does not exist yet is created and identified by it. */
  readonly prepareTarget?: () => Promise<void>;
}
/** How a private-document backend turns its file text into the store document text and back (absent for the plaintext backend). */
export interface SecretDocumentCodec {
  readonly maxFileBytes: number;
  decode(fileText: string, expectedKey: string | null): Promise<string>;
  /** `create`: the key file of the first document is made in the held folder. */
  encode(documentText: string, create: BoundTextTarget['create']): Promise<string>;
}
/** Trusted host only. The document lock spans verification, encoding and both publications. */
export interface SecretDocumentTrust {
  check(root: string, bytes: Buffer | null): Promise<string | null>;
  bind(text: string): Promise<void>;
  confirms(text: string): Promise<boolean>;
  /** Whether the store is open on a disk that is not recognized now. */
  weak(): Promise<boolean>;
  publish(root: string, previous: Buffer | null, encode: () => Promise<string>, write: (text: string, beforeRename?: (temp: string) => Promise<void>) => Promise<void>): Promise<void>;
}
type PrivateSecretDocumentSpec = { readonly id: string; readonly fileName: string } & (
  | { encryptedAtRest?: never; trust?: never; codec?: never }
  | { encryptedAtRest: true; trust: SecretDocumentTrust | { checkIdentity(opened: BigIntStats): Promise<void> };
      codec: (root: string, fail: (code: SecretStoreErrorCode) => DeckentError) => SecretDocumentCodec });
export function parseSecretDocument(text: string) {
  if (Buffer.byteLength(text, 'utf8') > FILE_SECRET_STORE_MAX_BYTES) throw ErrorRegistry.createError('SECRET_STORE_CORRUPT');
  return documentSchema.parse(JSON.parse(text)).secrets;
}

const FILE_DOCUMENT: PrivateSecretDocumentSpec = Object.freeze({ id: FILE_SECRET_STORE_ID, fileName: FILE_SECRET_STORE_NAME });
export const bindings = new WeakMap<SecretStore, SecretDocumentTrust>();
export async function bindPersonalDocument(store: SecretStore, text: string) {
  const trust = bindings.get(store); if (!trust) throw ErrorRegistry.createError('SECRET_STORE_UNSAFE');
  await trust.bind(text);
}
const initializers = new WeakMap<SecretStore, () => Promise<void>>();
/** The same bounded document writer, including read-back custody, initializes an absent envelope without inventing a secret. */
export async function initializePrivateSecretDocument(store: SecretStore): Promise<void> {
  const initialize = initializers.get(store);
  if (!initialize) throw ErrorRegistry.createError('SECRET_STORE_UNSAFE');
  await initialize();
}

/**
 * `core.secret-store.file@1` (SECRET-K1): `<global root>/secrets.json`, owner-only. Custody (the platform private-file rule, KG12 F1):
 * the directory is a real directory of this user with no group/other access (created 0700 on the first write; its real path is not compared,
 * owner B2-18); the file is read through `readPrivateFile` (mask mode: a single-linked regular file of this user with no group/other permission,
 * never through a link or a FIFO) — anything else is `SECRET_STORE_UNSAFE` and nothing is read or repaired; a file changed while read is
 * `SECRET_STORE_UNAVAILABLE`. Writes hold the config writer lock of this path, re-read under it, and replace the file atomically in the one
 * physical folder they locked (`withBoundTextTarget`: 0600 temporary file, fsync, rename, directory fsync; a failure from the rename on is
 * `EFFECT_OUTCOME_UNKNOWN`) only when the whole new document fits `FILE_SECRET_STORE_MAX_BYTES`, the
 * bound the reader enforces (else `SECRET_STORE_FULL`, nothing written). Content never enters an error: a JSON parse message can quote the
 * text, so a corrupt store is `SECRET_STORE_CORRUPT` without a cause. POSIX only (Windows is later in the accepted OS order).
 * This is plaintext at rest protected by file ownership — a process of the same user can read it; `core.secret-store.encrypted-file@1`
 * keeps the same custody with an encrypted document, and the OS keyring backend is K2. Only the shared sealed store owns a machine journal.
 */
export function createPlainFileSecretStore(options: FileSecretStoreOptions): SecretStore { return createFileSecretStore(options, FILE_DOCUMENT); }
export function createFileSecretStore(options: FileSecretStoreOptions, spec: PrivateSecretDocumentSpec): SecretStore {
  const fail = (code: SecretStoreErrorCode, params: Record<string, string> = {}) => ErrorRegistry.createError(code, { params: { backend: spec.id, ...params } });
  const root = options.root, path = root === null ? null : join(root, spec.fileName);
  const codecAt = (directory: string) => spec.codec?.(directory, code => fail(code)) ?? null;
  const codec = root === null ? null : codecAt(root);
  const maxFileBytes = codec?.maxFileBytes ?? FILE_SECRET_STORE_MAX_BYTES;
  const descriptor = Object.freeze({ id: spec.id, writable: true, enumerable: true, ...(spec.encryptedAtRest ? { encryptedAtRest: true as const } : {}) });
  const trust = spec.trust && 'check' in spec.trust ? spec.trust : undefined;
  const project = spec.trust && 'checkIdentity' in spec.trust ? spec.trust : undefined;
  if (spec.encryptedAtRest && (!spec.codec || !spec.trust)) throw fail('SECRET_STORE_PROTECTION_REQUIRED');
  const uid = (): number => {
    if (options.platform === 'win32' || root === null || typeof process.getuid !== 'function') throw fail('SECRET_STORE_UNAVAILABLE');
    return process.getuid();
  };
  const unsafe = () => fail('SECRET_STORE_UNSAFE', { path: root ?? '' });
  const privateDirectory = (info: Stats, owner: number) => {
    if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== owner || (info.mode & PRIVATE_PERMISSION_MASK) !== 0) throw unsafe();
  };
  async function directory(owner: number, create: boolean): Promise<boolean> {
    let info: Stats | null;
    try { info = await lstat(root!); } catch (error) { if (!missing(error)) throw fail('SECRET_STORE_UNAVAILABLE'); info = null; }
    if (!info) {
      if (!create) return false;
      try { await mkdir(root!, { recursive: true, mode: 0o700 }); info = await lstat(root!); } catch { throw fail('SECRET_STORE_UNAVAILABLE'); }
    }
    privateDirectory(info, owner);
    return true;
  }
  async function read(owner: number): Promise<Record<string, string>> {
    await options.checkTarget?.();
    const secrets = await readAt(owner, path!, codec);
    await options.checkTarget?.();
    return secrets;
  }
  async function readAt(owner: number, file: string, codec: SecretDocumentCodec | null, capture?: (bytes: Buffer | null) => void): Promise<Record<string, string>> {
    const empty = Object.create(null) as Record<string, string>;
    if (!await directory(owner, false)) { if (trust) throw unsafe(); return empty; }
    const bytes = await readPrivateFile(file, maxFileBytes, { mode: trust ? 'exact0600' : 'mask', ...project }).catch((error: unknown) => {
      if (!(error instanceof PrivateFileError)) throw fail('SECRET_STORE_UNAVAILABLE');
      throw error.reason === 'unsafe' ? unsafe() : fail(error.reason === 'too-large' ? 'SECRET_STORE_CORRUPT' : 'SECRET_STORE_UNAVAILABLE');
    });
    const expectedKey = trust ? await trust.check(root!, bytes).catch((error: unknown) => {
      if (isCodedError(error, 'SECRET_STORE_TRUST_REQUIRED') || isCodedError(error, 'CONFIG_CONCURRENT_REVISION_HOLD')) throw error;
      const { reason, installation } = error instanceof PersonalCustodyError ? error : { reason: 'binding-changed' };
      throw fail('SECRET_STORE_TRUST_REQUIRED', { path: root!, reason, ...(installation ? { installation } : {}) });
    }) : null;
    if (trust && bytes && !expectedKey) throw unsafe();
    capture?.(bytes);
    if (!bytes) return empty;
    try {
      let text = bytes.toString('utf8');
      if (codec) {
        try { text = await codec.decode(text, expectedKey); } catch (error) { if (error instanceof DeckentError) throw error; throw fail('SECRET_STORE_CORRUPT'); }
      }
      try { return Object.assign(empty, parseSecretDocument(text)); } catch { throw fail('SECRET_STORE_CORRUPT'); }
    } catch (error) {
      if (error instanceof DeckentError) throw error;
      throw fail('SECRET_STORE_UNAVAILABLE');
    }
  }
  async function write<T>(change: (secrets: Record<string, string>) => { readonly write: boolean; readonly result: T }): Promise<T> {
    const owner = uid();
    // A store with a signed record starts by its own decision, never in a folder made here.
    await (trust ? options.checkTarget : options.prepareTarget ?? options.checkTarget)?.();
    if (!await directory(owner, !trust)) throw unsafe();
    let entered = false;
    return withBoundTextTarget(path!, async held => {
      entered = true;
      let previous: Buffer | null = null;
      // `/.`: the held folder is a descriptor link on Linux, and the key file's custody follows no link.
      const codec = codecAt(`${dirname(held.path)}/.`), secrets = await readAt(owner, held.path, codec, bytes => { previous = bytes; }), outcome = change(secrets);
      if (outcome.write) {
        const sorted = Object.fromEntries(Object.keys(secrets).sort().map(name => [name, secrets[name]!]));
        const text = serializeJsonDocument({ schemaVersion: 1, secrets: sorted });
        if (Buffer.byteLength(text, 'utf8') > FILE_SECRET_STORE_MAX_BYTES) throw fail('SECRET_STORE_FULL', { maxBytes: String(FILE_SECRET_STORE_MAX_BYTES) });
        // Before the signed record or the key file in the same folder changes.
        await held.check();
        const encode = () => codec ? codec.encode(text, held.create) : Promise.resolve(text);
        try {
          if (trust) await trust.publish(root!, previous, encode, (value, beforeRename) => held.publish(value, beforeRename));
          else await held.publish(await encode());
        } catch (error) { if (error instanceof DeckentError) throw error; throw trust ? fail('SECRET_STORE_TRUST_REQUIRED', { path: root! }) : fail('SECRET_STORE_UNAVAILABLE'); }
      }
      return outcome.result;
    }, options.lockTimeoutMs ?? 2_000, options.checkTarget).catch(async (error: unknown) => {
      // The document's own custody words (a link, a shared file) before the config reader's.
      if (!entered && isCodedError(error, 'CONFIG_READ_IO_HOLD')) { await read(owner); throw fail('SECRET_STORE_UNAVAILABLE'); }
      throw error;
    });
  }
  const inspectDocument = async () => {
    const owner = uid();
    if (!trust) return read(owner);
    await options.checkTarget?.();
    if (!await directory(owner, false)) throw unsafe();
    return withHeldFolder(path!, () => read(owner), { lock: options.lockTimeoutMs ?? true, checkTarget: options.checkTarget });
  };
  const store: SecretStore = Object.freeze({
    descriptor,
    async get(name: string) {
      uid();
      if (!isSecretName(name)) return undefined;
      return (await inspectDocument())[name];
    },
    async readSelected(select: (has: (name: string) => boolean) => readonly string[]) {
      const document = await inspectDocument();
      const has = (name: string) => isSecretName(name) && Object.hasOwn(document, name);
      return select(has).filter(has).map(name => document[name]!);
    },
    async set(name: string, value: string) {
      if (!isSecretName(name)) throw fail('SECRET_NAME_INVALID');
      if (!isSecretValue(value)) throw fail('SECRET_VALUE_INVALID');
      assertSecretStorageProtection(name, descriptor);
      await write(secrets => { secrets[name] = value; return { write: true, result: undefined }; });
    },
    async delete(name: string) {
      if (!isSecretName(name)) throw fail('SECRET_NAME_INVALID');
      return write(secrets => {
        if (!Object.hasOwn(secrets, name)) return { write: false, result: false };
        delete secrets[name]; return { write: true, result: true };
      });
    },
    async listNames() { return Object.freeze(Object.keys(await inspectDocument()).sort()); },
    async inspect(): Promise<SecretStoreInspection> {
      try { uid(); await inspectDocument(); return Object.freeze({ status: 'ready', code: null, ...(await trust?.weak() ? { weakDisk: true as const } : {}) }); }
      catch (error) {
        const code = error instanceof DeckentError ? error.code : '';
        if (error instanceof DeckentError && code === 'SECRET_STORE_TRUST_REQUIRED') {
          const text = (name: 'reason' | 'scope' | 'installation') => typeof error.params?.[name] === 'string' ? { [name]: error.params[name] } : {};
          return Object.freeze({ status: 'unsafe', code, ...text('reason'), ...text('scope'), ...text('installation') });
        }
        return Object.freeze(code === 'SECRET_STORE_UNSAFE' ? { status: 'unsafe', code } : code === 'SECRET_STORE_CORRUPT' ? { status: 'corrupt', code }
          : { status: 'unavailable', code: 'SECRET_STORE_UNAVAILABLE' });
      }
    },
  });
  if (trust) bindings.set(store, trust);
  initializers.set(store, async () => { await write(() => ({ write: true, result: undefined })); });
  return store;
}
export const contextStoreOptions = ({ root, platform, env }: SecretStoreContext): FileSecretStoreOptions => ({ root, platform,
  checkTarget: () => assertGlobalConfigEnvironment(env), prepareTarget: () => assertGlobalConfigEnvironment(env, { create: true }) });
export const fileSecretStoreFactory: SecretStoreFactory = Object.freeze({ id: FILE_SECRET_STORE_ID,
  create: (context: SecretStoreContext) => createPlainFileSecretStore(contextStoreOptions(context)) });
