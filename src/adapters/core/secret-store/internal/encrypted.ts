import type { BigIntStats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { bindGlobalFolder, canonicalLocation, DeckentError, ErrorRegistry, isAbsent, PrivateFileError, serializeJsonDocument, sha256 } from '#platform/index.js';
import { PROJECT_VAULT, projectVaultAnchorSchema, projectVaultKey, ENCRYPTED_FILE_SECRET_STORE_ID, type SecretStore, type SecretStoreContext, type SecretStoreErrorCode, type SecretStoreFactory } from '#engine/index.js';
import { withPrivateKeyFile } from '#adapters/core/local-keyring/index.js';
import { FILE_SECRET_STORE_MAX_BYTES, contextStoreOptions, parseSecretDocument, createFileSecretStore, type FileSecretStoreOptions, type SecretDocumentCodec, type SecretDocumentTrust } from './file.js';

export { ENCRYPTED_FILE_SECRET_STORE_ID };
export const ENCRYPTED_FILE_SECRET_STORE_NAME = 'secrets.sealed.json';
export const ENCRYPTED_FILE_SECRET_STORE_KEY = 'secrets.key';
const ALGORITHM = 'aes-256-gcm';
/** AES-GCM nonce, tag and AES-256 key lengths: versioned cryptographic invariants of envelope v1, not operational limits. */
const IV_LENGTH = 12, TAG_LENGTH = 16, KEY_LENGTH = 32;
/** Authenticated data: the envelope cannot be replayed under another backend or envelope version. */
const AAD = Buffer.from(`deckent:${ENCRYPTED_FILE_SECRET_STORE_ID}:envelope-v1`, 'utf8');
const base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);
/** Envelope v1: one AES-256-GCM sealing of the whole store document v1 (the plaintext backend's document), fresh IV per write. */
const envelopeSchema = z.strictObject({ schemaVersion: z.literal(1), algorithm: z.literal(ALGORITHM), iv: base64, tag: base64, ciphertext: base64 });
const ENVELOPE_FIELDS_LENGTH = 512;
function envelopeLength(documentLength: number): number { return Math.ceil(documentLength / 3) * 4 + ENVELOPE_FIELDS_LENGTH; }
export const MAX_FILE_BYTES = envelopeLength(FILE_SECRET_STORE_MAX_BYTES);

function keyFailure(error: unknown, fail: (code: SecretStoreErrorCode) => DeckentError): DeckentError {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ELOOP' || error instanceof PrivateFileError) return fail('SECRET_STORE_UNSAFE');
  if (code === 'ENOENT') return fail('SECRET_STORE_CORRUPT');
  return fail('SECRET_STORE_UNAVAILABLE');
}

function sealedCodec(root: string, fail: (code: SecretStoreErrorCode) => DeckentError, checkIdentity?: (opened: BigIntStats) => Promise<void>): SecretDocumentCodec {
  const withKey = async <T>(use: (key: Buffer) => T): Promise<T> => {
    try { return await withPrivateKeyFile(root, ENCRYPTED_FILE_SECRET_STORE_KEY, false, use, undefined, checkIdentity); }
    catch (error) { throw error instanceof DeckentError ? error : keyFailure(error, fail); }
  };
  return Object.freeze({
    maxFileBytes: MAX_FILE_BYTES,
    async decode(fileText: string, expectedKey: string | null) {
      const envelope = envelopeSchema.parse(JSON.parse(fileText));
      const iv = Buffer.from(envelope.iv, 'base64'), tag = Buffer.from(envelope.tag, 'base64');
      if (iv.byteLength !== IV_LENGTH || tag.byteLength !== TAG_LENGTH) throw fail('SECRET_STORE_CORRUPT');
      const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
      // Without `create`: an existing store never gets a new key, so a lost or replaced key is a typed refusal, not silent re-keying.
      return withKey(key => {
        if (expectedKey !== null && expectedKey !== sha256(key)) throw fail('SECRET_STORE_UNSAFE');
        const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
        decipher.setAAD(AAD); decipher.setAuthTag(tag);
        try { return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'); } catch { throw fail('SECRET_STORE_CORRUPT'); }
      });
    },
    async encode(documentText: string, create: Parameters<SecretDocumentCodec['encode']>[1]) {
      // Reached only after the store read back cleanly under the write lock: an absent key here means there was no sealed document yet.
      const material = randomBytes(KEY_LENGTH);
      try { await create(ENCRYPTED_FILE_SECRET_STORE_KEY, material); } finally { material.fill(0); }
      const iv = randomBytes(IV_LENGTH);
      const sealed = await withKey(key => {
        const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
        cipher.setAAD(AAD);
        const ciphertext = Buffer.concat([cipher.update(documentText, 'utf8'), cipher.final()]);
        return { ciphertext, tag: cipher.getAuthTag() };
      });
      return serializeJsonDocument({ schemaVersion: 1, algorithm: ALGORITHM, iv: iv.toString('base64'), tag: sealed.tag.toString('base64'),
        ciphertext: sealed.ciphertext.toString('base64') });
    },
  });
}

export async function validateCandidate(root: string, data: Buffer, key: string) {
  const codec = sealedCodec(root, code => ErrorRegistry.createError(code));
  parseSecretDocument(await codec.decode(data.toString('utf8'), key));
}

// A file bind can share an inode without increasing its link count. Compare the descriptor actually used.
function projectIsolation(global: string) {
  const checkIdentity = async (opened: BigIntStats) => {
    try {
      for (const name of [ENCRYPTED_FILE_SECRET_STORE_KEY, ENCRYPTED_FILE_SECRET_STORE_NAME]) {
        const shared = await lstat(join(global, name), { bigint: true }).catch((error: unknown) => {
          if (!isAbsent(error)) throw error;
          return null;
        });
        if (shared && (!shared.isFile() || shared.dev === opened.dev && shared.ino === opened.ino)) throw new PrivateFileError('unsafe');
      }
    } catch { throw new PrivateFileError('unsafe'); }
  };
  return { checkIdentity };
}

type OpenTrust = (context: SecretStoreContext) => SecretDocumentTrust;
let installed: OpenTrust | undefined;
export function installMachineTrust(open: OpenTrust) {
  if (installed && installed !== open) throw new Error('SECRET_STORE_UNSAFE');
  installed = open;
}
/** Direct callers and the registry share the same fail-closed installation path. */
export function createEncryptedFileSecretStore(options: FileSecretStoreOptions): SecretStore { return registered({ ...options, env: {} }); }
function registered(context: SecretStoreContext) {
  const options = contextStoreOptions(context);
  if (context.vault) {
    const { key } = context.vault, global = dirname(dirname(context.root ?? ''));
    const anchor = projectVaultAnchorSchema.unwrap().pick({ installationId: true, projectId: true }).safeParse({ installationId: context.vault.installationId, projectId: context.vault.projectId });
    if (!anchor.success || key !== projectVaultKey(anchor.data) || context.root !== join(global, PROJECT_VAULT.directory, key)) throw ErrorRegistry.createError('SECRET_STORE_UNSAFE');
    // Asked with the folder's own condition around every read and write: the vault lies in the global folder of this environment.
    const own = (check: (() => Promise<void>) | undefined) => async () => {
      await check?.();
      if (await canonicalLocation((await bindGlobalFolder(context)).root) !== await canonicalLocation(global)) throw ErrorRegistry.createError('SECRET_STORE_UNSAFE');
    };
    const trust = projectIsolation(global);
    return createFileSecretStore({ ...options, checkTarget: own(options.checkTarget), prepareTarget: own(options.prepareTarget) }, { id: ENCRYPTED_FILE_SECRET_STORE_ID, fileName: ENCRYPTED_FILE_SECRET_STORE_NAME,
      codec: (root, fail) => sealedCodec(root, fail, trust.checkIdentity), encryptedAtRest: true, trust });
  }
  const open = () => { if (!installed) throw ErrorRegistry.createError('SECRET_STORE_UNSAFE'); return installed(context); };
  return sealedDocument(options, { async check(root, data) { return open().check(root, data); },
    async publish(...args) { return open().publish(...args); }, async bind(text) { await open().bind(text); }, confirms: text => open().confirms(text), weak: () => open().weak() });
}
export function sealedDocument(options: FileSecretStoreOptions, trust: SecretDocumentTrust): SecretStore {
  return createFileSecretStore(options, { id: ENCRYPTED_FILE_SECRET_STORE_ID, fileName: ENCRYPTED_FILE_SECRET_STORE_NAME, codec: sealedCodec, encryptedAtRest: true, trust });
}
export const encryptedFileSecretStoreFactory: SecretStoreFactory = Object.freeze({ id: ENCRYPTED_FILE_SECRET_STORE_ID, create: registered });
