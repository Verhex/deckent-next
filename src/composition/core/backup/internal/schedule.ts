import { CURRENT_LEDGER_VERSION } from '#adapters/index.js';
import { setTimeout as wait } from 'node:timers/promises';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { ENCRYPTED_FILE_SECRET_STORE_ID, openConfiguredSecretStore, inspectScheduledSets, pruneScheduledSets, describeBackupSet, verificationOf, attachmentLifecycle, catalogRestorePreflight, verifySharedProjectRestore, type BackupState } from '#adapters/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { DeckentError, ErrorRegistry, formatDuration, makePrivateDirectory, resolveLocale, t, type Locale, type ResolvedConfig, productResourcePath, prepareProductDirectory, withBackgroundWrites, type ConfigLoadOptions } from '#platform/index.js';
import { requireConfiguredProjectIdentity } from '#composition/core/scoped-request/index.js';
import { executeConfiguredBackup } from './application.js';
import { listRecoverySets } from './inspect.js';
import { BACKUP_PASSPHRASE_SECRET, type BackupScheduleObserver, type BackupScheduleEvent } from '#engine/index.js';
export type { BackupScheduleObserver } from '#engine/index.js';
/** The fixed secret name is provisioned through `secret set` (masked/stdin); config selects only frequency and retention. */
export const BACKUP_SCHEDULE_SECRET = BACKUP_PASSPHRASE_SECRET;
const DAY_MS = 86400000;
async function report(observer: BackupScheduleObserver, event: BackupScheduleEvent) {
  try { await observer.onBackup?.(event); } catch { /* A rendering failure cannot change or stop an already audited backup. */ }
}
/** The time a scheduled set's own name carries (`recovery-<UTC second, ':' as '-'>-<uuid>`); NaN for any other name. */
const namedAt = (name: string) => Date.parse(/^recovery-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\dZ)-[0-9a-f-]{36}$/u.exec(name)?.slice(1).join(':') ?? '');
const failureCode = (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
  && (error.code.startsWith('BACKUP_') || error.code === 'PROJECT_IDENTITY_UNAVAILABLE' || error.code === 'MANAGED_FILE_MISSING') ? error.code : 'BACKUP_IO';
function failed(error: unknown, trigger: BackupScheduleEvent['trigger'] = 'daily'): BackupScheduleEvent {
  if (error instanceof DeckentError && error.code === 'SECRET_STORE_TRUST_REQUIRED') {
    const reason = error.params?.['reason'], scope = error.params?.['scope'];
    return { trigger, status: 'failed', code: error.code, ...(typeof reason === 'string' ? { reason } : {}), ...(typeof scope === 'string' ? { scope } : {}) };
  }
  return { trigger, status: 'failed', code: failureCode(error) };
}
async function runScheduledBackup(root: string, options: ConfigLoadOptions, trigger: 'daily' | 'before-upgrade', observer: BackupScheduleObserver) {
  const config = await loadComposedConfig(root, { ...options, heal: false });
  const daily = config.backup.schedule === 'daily'; // it also makes the set right before a ledger upgrade
  if (config.backup.schedule !== trigger && !(daily && trigger === 'before-upgrade')) return;
  // The daily pass creates nothing for a project that is no longer at this path (moved away while the service runs).
  if (trigger === 'daily') await requireConfiguredProjectIdentity(root, options);
  const scopeId = config.service.identity?.scopeId;
  if (!scopeId) throw ErrorRegistry.createError('BACKUP_SCHEDULE_IDENTITY_REQUIRED');
  const store = openConfiguredSecretStore(config, options.env ?? process.env, options.platform, scopeId), passphrase = await store.get(BACKUP_SCHEDULE_SECRET);
  if (!passphrase) throw ErrorRegistry.createError('BACKUP_SCHEDULE_SECRET_REQUIRED', { params: { scope: scopeId,
    ...(trigger === 'before-upgrade' && store.descriptor.id !== ENCRYPTED_FILE_SECRET_STORE_ID ? { target: ENCRYPTED_FILE_SECRET_STORE_ID } : {}) } });
  const directory = join(await prepareProductDirectory(config.productLayout, 'ledgerBackups'), 'recovery');
  const { readdir } = await import('node:fs/promises');
  await makePrivateDirectory(directory);
  // g2-yedek-dakika: the minute loop decides from the names this schedule writes (below), with no decryption or ledger scan;
  // full verification runs only when a new set is due (a 'daily' schedule: one day after the newest).
  if (trigger === 'daily' && (await readdir(directory)).some(name => Date.now() - namedAt(name) < DAY_MS)) return;
  // Daily schedule only (owner 2026-10-18): an older set that no longer verifies is reported and kept and never blocks the new set; on the before-upgrade schedule it still stops the migration.
  const unverified: BackupScheduleEvent[] = [];
  const ordered = await inspectScheduledSets(directory, passphrase, config.installation.packageMeasurement,
    daily ? (set, error) => { unverified.push({ trigger, status: 'skipped', code: failureCode(error), set }); } : undefined);
  for (const event of unverified) await report(observer, event);
  const name = `recovery-${new Date().toISOString().replaceAll(':', '-').replace(/\.\d{3}/, '')}-${randomUUID()}`;
  await executeConfiguredBackup(root, { schemaVersion: 1, action: 'create', scopeId, set: join(directory, name) }, passphrase, options);
  // Keep only authenticated scheduled sets after a new complete set exists; foreign names are untouched.
  const prune = () => pruneScheduledSets(directory, ordered, config.backup.retention, passphrase, config.installation.packageMeasurement);
  if (!daily) await prune();
  await report(observer, { trigger, status: 'created', code: null });
  if (daily) await prune().catch(error => report(observer, { ...failed(error, trigger), status: 'retained' }));
}
/** node:sqlite loads only when a ledger is actually opened, so importing the SDK never loads the native module (sqlite-ledger-lazy). */
const nativeSqlite = () => createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
type StandIn = { readonly set: string; readonly ageMs: number } | { readonly reason: 'none' | 'old' | 'clock'; readonly directory: string; readonly ageMs?: number };
/** Whether a restore in place would take the set: the same installation, project and registration checks the restore itself makes. What cannot be read refuses. */
async function restorableHere(config: ResolvedConfig, options: ConfigLoadOptions, state: BackupState): Promise<boolean> {
  try {
    if (state.installationId !== await attachmentLifecycle(config, options).identityId()) return false;
    await verifySharedProjectRestore(config, { state }, config.projectRoot, config.service.identity?.scopeId ?? '', options);
    await catalogRestorePreflight(state, config.projectRoot, config.productLayout); return true;
  } catch { return false; }
}
/** Owner 387: the newest set a restore here could go back to stands in for a missing pre-upgrade backup for one day: one this project can restore and still holding what a sealed record here shows as verified. Its age is the time it was taken, so a copy is as old as its
 * original. A set, a record or the ledger from the future means the clock moved: no age holds then. */
async function standInSet(config: ResolvedConfig, options: ConfigLoadOptions, ledger: string): Promise<StandIn> {
  const { directory, sets, verified } = await listRecoverySets(config), now = Date.now();
  let newest: { readonly set: string; readonly takenAtMs: number } | null = null, latest = Math.max((await lstat(ledger)).mtimeMs, ...sets.map(set => Math.max(set.createdAtMs, set.lastVerifiedAtMs ?? 0)));
  for (const set of sets) {
    const record = verificationOf(verified, set.path), found = record && record.atMs >= Math.floor(set.createdAtMs) ? await describeBackupSet(set.path, config.installation.packageMeasurement) : null;
    if (!found || found.ledgerDigest !== record!.ledgerDigest || !await restorableHere(config, options, found.state)) continue;
    const takenAtMs = Date.parse(found.state.createdAt); latest = Math.max(latest, takenAtMs);
    if (!newest || takenAtMs > newest.takenAtMs) newest = { set: set.name, takenAtMs };
  }
  if (latest > now) return { reason: 'clock', directory };
  if (!newest) return { reason: 'none', directory };
  const ageMs = now - newest.takenAtMs;
  return ageMs <= DAY_MS ? { set: newest.set, ageMs } : { reason: 'old', directory, ageMs };
}
/** The cause keeps its code, params and own way out; what the last set is and how to make one follow it in the reader's language. */
function upgradeHeld(error: unknown, found: Extract<StandIn, { reason: string }>, config: ResolvedConfig): DeckentError {
  const cause = error instanceof DeckentError ? error : ErrorRegistry.createError('BACKUP_IO', { cause: error });
  const say = (locale: Locale) => {
    const entry = ErrorRegistry.describe(cause, locale) ?? { message: cause.message }, age = formatDuration(found.ageMs ?? 0), { directory } = found;
    const last = found.reason === 'old' ? t('backup.upgradeHeld.old', { age }, locale) : found.reason === 'clock' ? t('backup.upgradeHeld.clock', {}, locale) : t('backup.upgradeHeld.none', { directory }, locale);
    return { ...entry, message: `${entry.message} ${last} ${t('backup.upgradeHeld.next', { directory, scope: config.service.identity?.scopeId ?? '<id>' }, locale)}` };
  };
  const now = say(resolveLocale(undefined, undefined, config.language));
  return new DeckentError(cause.code, now.message, cause.suggestion, cause.docLink, cause.whatHappened, cause.why, cause.howToFix, cause.category, { cause }, say, cause.params);
}
/** Called under service ledger custody before schema migration. A failure prevents the upgrade; only on the daily schedule a verified set of the
 * last day stands in for the missing one, and the failure is reported (owner 387). Fresh installs have nothing to back up. */
export async function prepareScheduledBackup(root: string, options: ConfigLoadOptions, observer: BackupScheduleObserver = {}) {
  const config = await loadComposedConfig(root, { ...options, heal: false });
  if (config.backup.schedule !== 'before-upgrade' && config.backup.schedule !== 'daily') return;
  const ledger = productResourcePath(config.productLayout, 'ledger');
  if (!await lstat(ledger).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) return;
  const db = new (nativeSqlite().DatabaseSync)(ledger, { readOnly: true });
  let version;
  try { version = Number(db.prepare('PRAGMA user_version').get()?.['user_version']); } finally { db.close(); }
  if (version >= CURRENT_LEDGER_VERSION) return;
  try { await runScheduledBackup(root, options, 'before-upgrade', observer); }
  catch (error) {
    if (config.backup.schedule !== 'daily') throw error;
    const found = await standInSet(config, options, ledger);
    if ('reason' in found) throw upgradeHeld(error, found, config);
    await report(observer, { ...failed(error, 'before-upgrade'), ...found });
  }
}
/** The service waits in-flight backup work on shutdown before releasing ledger custody; timers stop on its AbortSignal. */
export function startBackupSchedule(root: string, options: ConfigLoadOptions, signal: AbortSignal, observer: BackupScheduleObserver = {}) {
  return (async () => {
    const config = await loadComposedConfig(root, { ...options, heal: false });
    if (config.backup.schedule !== 'daily') return;
    while (!signal.aborted) {
      try { await withBackgroundWrites(root, () => runScheduledBackup(root, options, 'daily', observer)); }
      catch (error) { await report(observer, failed(error)); }
      try { await wait(60000, undefined, { signal }); } catch { if (signal.aborted) return; }
    }
  })().catch(error => report(observer, failed(error)));
}
