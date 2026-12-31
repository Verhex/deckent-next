import { FileInstallationIdentityStore } from '#adapters/core/installation-files/index.js';
import { assertUnsealedInstallation } from '#engine/index.js';
import { createRequire } from 'node:module';
import { chmod, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PRODUCT_LAYOUT_REGISTRY, createHmacIntegrity, resolveProductLayout, productResourcePath, sha256, pathWithin, privateFile, privateDirectory, type ProductLayout } from '#platform/index.js';
import { type BackupResult } from '#engine/index.js';
import { BACKUP_RESOURCES, archiveState, unpackState, type BackupConfigLayers, type BackupLimits, type BackupState } from './archive.js';
import { decryptKey, encryptKey } from './crypto.js';
import { ledgerFingerprint } from './fingerprint.js';
import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { digestFile, ensurePrivateDirectory, readPrivate, refuse, safePath, syncDirectory, writePrivate } from './files.js';
const SOURCE_BUSY_BUDGET = 1000;
const PAYLOAD = ['ledger.db', 'ledger.fingerprint.json', 'state.archive.json.gz'] as const;
const FILES = [...PAYLOAD, 'authority.key.enc'] as const;
const manifestLine = (digest: string, name: string) => `${digest}  ${name}\n`;
/** The one carrier of a verified set (KG11 F1): what verify read and checked (`manifestDigest` of its manifest bytes, the ledger `fingerprint`) and the key. */
export class VerifiedBackup {
  readonly #key: Buffer;
  constructor(readonly set: string, readonly state: BackupState, readonly ledgerDigest: string, readonly manifestDigest: string, readonly fingerprint: string, key: Buffer) { this.#key = key; }
  integrity() { return createHmacIntegrity(sha256(this.#key.toString('hex')), this.#key); }
  assertInstallation(installationId: string, fail: () => never) { if (this.state.installationId !== installationId) fail(); }
  /** A member's current bytes are in this set: the ledger by its table fingerprint, the authority key by its key id, any other file as archived. */
  holds(member: { readonly resourceId: string; readonly path: string; readonly archivePath: string }, bytes: Uint8Array) {
    if (member.resourceId === 'ledger') return ledgerFingerprint(member.path) === this.fingerprint;
    if (member.resourceId === 'approvals') return sha256(Buffer.from(bytes).toString('hex')) === this.integrity().keyId;
    return this.state.entries.some(entry => entry.resource === member.resourceId && entry.path === member.archivePath && sha256(Buffer.from(entry.content, 'base64')) === sha256(bytes));
  }
  async restoreKey(path: string) { await writePrivate(path, this.#key); }
  close() { this.#key.fill(0); }
  result(action: BackupResult['action']): BackupResult { return { schemaVersion: 1, action, set: this.set, ledgerDigest: this.ledgerDigest,
    files: this.state.entries.length, createdAt: this.state.createdAt, relocation: null, globalConfig: null, preserved: [] }; }
}
const fsCode = (error: unknown) => error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
const unreadable = (path: string) => (error: unknown): never => { if (['EACCES', 'EPERM'].includes(fsCode(error))) refuse('BACKUP_SET_UNREADABLE', { path }); throw error; };
/** Owner CLI review 2026-10-19: before any decryption a missing or unreadable set is its own typed cause, never a passphrase failure. */
export async function locateBackupSet(set: string): Promise<void> {
  const found = await safePath(set).then(privateDirectory).catch(error => ['ENOENT', 'ENOTDIR'].includes(fsCode(error)) ? null : unreadable(set)(error));
  if (found === null) return refuse('BACKUP_SET_NOT_FOUND', { path: set });
  if (!found) return refuse('BACKUP_PATH_UNSAFE');
  const names = await readdir(set).catch(unreadable(set));
  // A folder of sets (or anything else) is no set; a set that lost only its manifest was modified.
  if (!names.includes('MANIFEST.sha256')) return refuse(names.some(name => (FILES as readonly string[]).includes(name)) ? 'BACKUP_MANIFEST_INVALID' : 'BACKUP_SET_NOT_FOUND', { path: set });
}
export async function verifyBackupSet(set: string, passphrase: string, limits: BackupLimits): Promise<VerifiedBackup> {
  await FileInstallationIdentityStore.assertTransferAllowed();
  await locateBackupSet(set);
  if (!passphrase) return refuse('BACKUP_PASSPHRASE_REQUIRED');
  // A member that vanished after the listing changed the set; one this user cannot open is unreadable. Typed refusals pass unchanged.
  const member = (error: unknown): never => fsCode(error) === 'ENOENT' ? refuse('BACKUP_MANIFEST_INVALID') : unreadable(set)(error);
  const { expected, payload, manifestDigest } = await readManifest(set, limits).catch(member);
  const envelope = await readPrivate(join(set, 'authority.key.enc'), 4096).catch(member);
  const { createHash } = await import('node:crypto');
  if (createHash('sha256').update(envelope).digest('hex') !== expected.get('authority.key.enc')) return refuse('BACKUP_MANIFEST_INVALID');
  const key = await decryptKey(envelope.toString('utf8'), passphrase, payload.join(''));
  try {
    const fingerprintBytes = await readPrivate(join(set, 'ledger.fingerprint.json'), limits.maxFileBytes);
    if (createHash('sha256').update(fingerprintBytes).digest('hex') !== expected.get('ledger.fingerprint.json')) return refuse('BACKUP_MANIFEST_INVALID');
    const fingerprint = fingerprintBytes.toString('utf8');
    if (fingerprint !== ledgerFingerprint(join(set, 'ledger.db'))) return refuse('BACKUP_FINGERPRINT_INVALID');
    const archive = await readPrivate(join(set, 'state.archive.json.gz'), limits.maxTotalBytes * 2);
    if (createHash('sha256').update(archive).digest('hex') !== expected.get('state.archive.json.gz')) return refuse('BACKUP_MANIFEST_INVALID');
    const state = unpackState(archive, limits);
    const resources = Object.fromEntries(Object.entries(state.resources).filter(([name]) => !PRODUCT_LAYOUT_REGISTRY.fixedResources.includes(name)));
    resolveProductLayout({ projectRoot: state.projectRoot, root: state.layoutRoot, resources });
    const identity = state.entries.find(item => item.resource === 'installationIdentity' && item.path === 'identity.json');
    const verified = () => new VerifiedBackup(resolve(set), state, expected.get('ledger.db')!, manifestDigest, fingerprint, key);
    if (state.schemaVersion === 3) return identity ? refuse('BACKUP_SET_INVALID') : verified();
    if (!identity) return refuse('BACKUP_SET_INVALID');
    const record: unknown = JSON.parse(Buffer.from(identity.content, 'base64').toString('utf8'));
    assertUnsealedInstallation(record);
    if (!record || typeof record !== 'object' || !('installationId' in record) || record.installationId !== state.installationId) return refuse('BACKUP_SET_INVALID');
    return verified();
  } catch (error) { key.fill(0); throw error; }
}
/** Without the passphrase: what a set says about itself while every member has the bytes its manifest names; null for any other. It does not show
 * that the set is authentic: only a sealed verification record of the same ledger digest does. */
export async function describeBackupSet(set: string, limits: BackupLimits): Promise<{ readonly installationId: string; readonly createdAtMs: number; readonly ledgerDigest: string } | null> {
  try {
    const { expected } = await readManifest(set, limits), { installationId, createdAt } = unpackState(await readPrivate(join(set, 'state.archive.json.gz'), limits.maxTotalBytes * 2), limits);
    return { installationId, createdAtMs: Date.parse(createdAt), ledgerDigest: expected.get('ledger.db')! };
  } catch { return null; }
}
async function readManifest(set: string, limits: BackupLimits) {
  const raw = await readPrivate(join(set, 'MANIFEST.sha256'), 4096), text = raw.toString('utf8');
  const expected = new Map<string, string>();
  for (const line of text.trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64}) {2}([a-zA-Z0-9.-]+)$/.exec(line);
    if (!match || expected.has(match[2]!) || !(FILES as readonly string[]).includes(match[2]!)) return refuse('BACKUP_MANIFEST_INVALID');
    expected.set(match[2]!, match[1]!);
  }
  if (expected.size !== FILES.length) return refuse('BACKUP_MANIFEST_INVALID');
  const payload: string[] = [];
  for (const name of FILES) {
    const file = join(set, name), info = await lstat(file);
    if (!privateFile(info)) return refuse('BACKUP_PATH_UNSAFE');
    if (info.size > limits.maxTotalBytes * 2) return refuse('BACKUP_LIMIT');
    const digest = await digestFile(file);
    if (digest !== expected.get(name)) return refuse('BACKUP_MANIFEST_INVALID');
    if ((PAYLOAD as readonly string[]).includes(name)) payload.push(manifestLine(digest, name));
  }
  return { expected, payload, manifestDigest: sha256(raw) };
}
/** KG11 F2: the set's manifest digest read again now (private, no link, stable) for a custody check right before deletion. */
export const currentSetDigest = async (set: string) => sha256(await readPrivate(join(set, 'MANIFEST.sha256'), 4096));
export async function createBackupSet(layout: ProductLayout, projectRoot: string, installationId: string, keyFile: string,
  destination: string, passphrase: string, limits: BackupLimits, config?: BackupConfigLayers, coverageRequired = false): Promise<BackupResult> {
  await FileInstallationIdentityStore.assertTransferAllowed(layout);
  const set = await safePath(destination);
  for (const resource of BACKUP_RESOURCES) if (pathWithin(productResourcePath(layout, resource), set)) return refuse('BACKUP_PATH_UNSAFE');
  if ((pathWithin(layout.root, set) || pathWithin(join(projectRoot, '.deckent'), set)) && !pathWithin(productResourcePath(layout, 'ledgerBackups'), set)) return refuse('BACKUP_PATH_UNSAFE');
  if (await lstat(set).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) return refuse('BACKUP_SET_EXISTS');
  await ensurePrivateDirectory(dirname(set));
  const staging = join(dirname(set), `.backup-staging-${randomUUID()}`); await mkdir(staging, { mode: 0o700 });
  const createdAt = new Date().toISOString();
  try {
    const sourcePath = await safePath(productResourcePath(layout, 'ledger'));
    const info = await lstat(sourcePath);
    if (!privateFile(info)) return refuse('BACKUP_PATH_UNSAFE');
    const db = openLedgerDatabase(sourcePath, { readOnly: true, timeout: SOURCE_BUSY_BUDGET }), { backup } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const ledger = join(staging, 'ledger.db');
    await writePrivate(ledger, new Uint8Array()); // 0600 before the backup API opens its output.
    const deadline = Date.now() + 60000;
    try { await backup(db, ledger, { rate: 1000, progress({ totalPages }) { if (totalPages * Number(db.prepare('PRAGMA page_size').get()?.['page_size']) > limits.maxTotalBytes) return refuse('BACKUP_LIMIT'); if (Date.now() > deadline) return refuse('BACKUP_TIMEOUT'); return 1000; } }); }
    finally { db.close(); }
    await chmod(ledger, 0o600);
    // S1 O6: the snapshot keeps the source's WAL header; as rollback-journal file it is self-contained and no reader creates sidecars.
    const snapshot = openLedgerDatabase(ledger); try { snapshot.exec('PRAGMA journal_mode=DELETE'); } finally { snapshot.close(); }
    const ledgerHandle = await import('node:fs/promises').then(fs => fs.open(ledger, 'r')); try { await ledgerHandle.sync(); } finally { await ledgerHandle.close(); }
    await writePrivate(join(staging, 'ledger.fingerprint.json'), ledgerFingerprint(ledger));
    await writePrivate(join(staging, 'state.archive.json.gz'), await archiveState(layout, projectRoot, installationId, keyFile, limits, createdAt, config, coverageRequired));
    const payload: string[] = [];
    for (const name of PAYLOAD) payload.push(manifestLine(await digestFile(join(staging, name)), name));
    const material = await readPrivate(join(productResourcePath(layout, 'approvals'), keyFile), 32);
    try { await writePrivate(join(staging, 'authority.key.enc'), await encryptKey(material, passphrase, payload.join(''))); }
    finally { material.fill(0); }
    await writePrivate(join(staging, 'MANIFEST.sha256'), payload.join('') + manifestLine(await digestFile(join(staging, 'authority.key.enc')), 'authority.key.enc'));
    const verified = await verifyBackupSet(staging, passphrase, limits);
    const result = { ...verified.result('create'), set }; verified.close();
    // Staging is private, sibling and fully verified; a partial set is never published.
    if (await lstat(set).catch(() => null)) return refuse('BACKUP_SET_EXISTS');
    await rename(staging, set); await syncDirectory(dirname(set)); return result;
  } finally { await rm(staging, { recursive: true, force: true }); }
}
