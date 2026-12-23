import type { BigIntStats, Stats } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { isAbsent as missing, persistedString, DeckentError, ErrorRegistry, PRIVATE_PERMISSION_MASK, PrivateFileError, readPrivateFile, serializeJsonDocument, withConfigWriteLock,
  writeTextAtomic } from '#platform/index.js';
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

export interface FileSecretStoreOptions { readonly root: string | null; readonly platform: string; readonly lockTimeoutMs?: number }
export interface SecretDocumentCodec {
  readonly maxFileBytes: number;
  decode(fileText: string, expectedKey: string | null): Promise<string>;
  encode(documentText: string): Promise<string>;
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

// Capture before reading, so even a byte-for-byte replacement during decoding is a conflicting write.
async function publicationGuard(root: string, path: string) {
  const revision = async () => {
    const directory = await lstat(root, { bigint: true });
    const file = await lstat(path, { bigint: true }).catch((error: unknown) => { if (!missing(error)) throw error; return null; });
    return [directory.dev, directory.ino, file?.dev, file?.ino, file?.ctimeNs].join('/');
  };
  const before = await revision();
  return async () => { if (await revision() !== before) throw new PrivateFileError('changed'); };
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

/** Private, bounded document v1. The plaintext backend uses mask custody. Only the shared sealed store owns a machine journal. */
export function createPlainFileSecretStore(options: FileSecretStoreOptions): SecretStore { return createFileSecretStore(options, FILE_DOCUMENT); }
export function createFileSecretStore(options: FileSecretStoreOptions, spec: PrivateSecretDocumentSpec): SecretStore {
  const fail = (code: SecretStoreErrorCode, params: Record<string, string> = {}) => ErrorRegistry.createError(code, { params: { backend: spec.id, ...params } });
  const root = options.root, path = root === null ? null : join(root, spec.fileName);
  const codec = root === null || !spec.codec ? null : spec.codec(root, code => fail(code));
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
  async function read(owner: number, capture?: (bytes: Buffer | null) => void): Promise<Record<string, string>> {
    const empty = Object.create(null) as Record<string, string>;
    if (!await directory(owner, false)) { if (trust) throw unsafe(); return empty; }
    const bytes = await readPrivateFile(path!, maxFileBytes, { mode: trust ? 'exact0600' : 'mask', ...project }).catch((error: unknown) => {
      if (!(error instanceof PrivateFileError)) throw fail('SECRET_STORE_UNAVAILABLE');
      throw error.reason === 'unsafe' ? unsafe() : fail(error.reason === 'too-large' ? 'SECRET_STORE_CORRUPT' : 'SECRET_STORE_UNAVAILABLE');
    });
    const expectedKey = trust ? await trust.check(root!, bytes).catch((error: unknown) => {
      if (error instanceof DeckentError && error.code === 'SECRET_STORE_TRUST_REQUIRED') throw error;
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
    if (!await directory(owner, !trust)) throw unsafe();
    return withConfigWriteLock(path!, async () => {
      const unchanged = codec ? await publicationGuard(root!, path!).catch(() => { throw unsafe(); }) : null;
      let previous: Buffer | null = null;
      const secrets = await read(owner, bytes => { previous = bytes; }), outcome = change(secrets);
      if (outcome.write) {
        const sorted = Object.fromEntries(Object.keys(secrets).sort().map(name => [name, secrets[name]!]));
        const text = serializeJsonDocument({ schemaVersion: 1, secrets: sorted });
        if (Buffer.byteLength(text, 'utf8') > FILE_SECRET_STORE_MAX_BYTES) throw fail('SECRET_STORE_FULL', { maxBytes: String(FILE_SECRET_STORE_MAX_BYTES) });
        const encode = () => codec ? codec.encode(text) : Promise.resolve(text);
        const publish = (value: string, beforeRename?: (temp: string) => Promise<void>) => writeTextAtomic(path!, value, async temp => {
          await beforeRename?.(temp);
          await unchanged?.();
        });
        try {
          if (trust) await trust.publish(root!, previous, encode, publish);
          else await publish(await encode());
        } catch (error) { if (error instanceof DeckentError) throw error; throw trust ? fail('SECRET_STORE_TRUST_REQUIRED', { path: root! }) : fail('SECRET_STORE_UNAVAILABLE'); }
      }
      return outcome.result;
    }, options.lockTimeoutMs ?? 2_000);
  }
  const inspectDocument = async () => {
    const owner = uid();
    if (!trust) return read(owner);
    if (!await directory(owner, false)) throw unsafe();
    return withConfigWriteLock(path!, () => read(owner), options.lockTimeoutMs);
  };
  const store: SecretStore = Object.freeze({
    descriptor,
    async get(name: string) {
      uid();
      if (!isSecretName(name)) return undefined;
      return (await inspectDocument())[name];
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
export const fileSecretStoreFactory: SecretStoreFactory = Object.freeze({ id: FILE_SECRET_STORE_ID,
  create: (context: SecretStoreContext) => createPlainFileSecretStore({ root: context.root, platform: context.platform }) });
