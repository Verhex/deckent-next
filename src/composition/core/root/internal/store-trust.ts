import { constants } from 'node:fs';
import { lstat, open, opendir, rename, unlink, type FileHandle } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { FileInstallationIdentityStore, installationSecretRoot, machineStoreTrust, readLocalOsOwner, readSecretsConfig, STORE_RECEIPT_LIMITS, type MachineTrustContext } from '#adapters/index.js';
import { AuditError, type AuditEvent } from '#domain/index.js';
import { PersonalCustodyError, ENCRYPTED_FILE_SECRET_STORE_ID, type SecretStoreContext } from '#engine/index.js';
import { DeckentError, ErrorRegistry, writePinnedFile, loadConfig, openPinnedParent, productResourcePath, PrivateFileError, readPrivateFile, resolveGlobalConfigPaths, secretHost, sha256, type Environment, type ProductLayout, type ResolvedConfig } from '#platform/index.js';

const refuse = (): never => { throw new Error('SECRET_STORE_TRUST_REQUIRED'); };
const deny = async () => false;
type Site = { project: string; layout: ProductLayout; root: string; companyId: string; installationId: string; env: Environment };
// The receipt consumes installation authority even if the entire external journal directory disappears.
// It carries no authority to open a file. Its scope is authenticated by the machine record on every access.
const name = 'store-use.v1.json', { maxBytes: maxReceiptBytes, maxStagingEntries } = STORE_RECEIPT_LIMITS;
const receipt = (site: Site) => join(productResourcePath(site.layout, 'installationIdentity'), name);
const contents = (site: Site, scopeId: string) => Buffer.from(JSON.stringify({ schemaVersion: 1, scopeId, root: sha256(site.root) }));
// A crash between the pinned writer's link and unlink leaves two names for one complete file.
// Only the signed adoption retry may unlink the matching temporary name. Normal reads still require one link.
async function stagedReceipt(dir: FileHandle, expected: Buffer) {
  const base = '/proc/self/fd/' + dir.fd, path = join(base, name);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 2 || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o600 || info.size !== expected.length) return refuse();
    const bytes = Buffer.alloc(expected.length + 1);
    if ((await file.read(bytes)).bytesRead !== expected.length || !bytes.subarray(0, expected.length).equals(expected)) return refuse();
    let scanned = 0;
    for await (const entry of await opendir(base)) {
      if (++scanned > maxStagingEntries) return refuse();
      if (!/^\.store-use\.v1\.json\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/u.test(entry.name)) continue;
      const temp = await lstat(join(base, entry.name)), target = await lstat(path);
      if ([temp, target].every(other => other.dev === info.dev && other.ino === info.ino && other.ctimeMs === info.ctimeMs))
        return { stage: entry.name, ino: info.ino, dev: info.dev };
    }
    return refuse();
  } finally { await file.close(); }
}
type TornReceipt = Buffer | Awaited<ReturnType<typeof stagedReceipt>>;
export async function readStoreUse(site: Site, retryScope?: string) {
  const data = await readPrivateFile(receipt(site), maxReceiptBytes, { mode: 'exact0600' }).catch(async (error: unknown) => {
    if (!retryScope || !(error instanceof PrivateFileError) || error.reason !== 'unsafe') throw error;
    const dir = await openPinnedParent(receipt(site)) ?? refuse();
    try { return await stagedReceipt(dir, contents(site, retryScope)); } finally { await dir.close(); }
  });
  if (!Buffer.isBuffer(data)) return data;
  if (retryScope) {
    const expected = contents(site, retryScope);
    if (data.length < expected.length && data.equals(expected.subarray(0, data.length))) return data;
  }
  const parsed = JSON.parse(data.toString('utf8')) as { schemaVersion: number; scopeId: string; root: string };
  if (parsed.schemaVersion !== 1 || parsed.root !== sha256(site.root) || !parsed.scopeId || typeof parsed.scopeId !== 'string') refuse();
  return parsed.scopeId;
}
export async function consumeStoreUse(site: Site, scopeId: string, partial?: TornReceipt) {
  const dir = await openPinnedParent(receipt(site)) ?? refuse();
  try {
    const expected = contents(site, scopeId);
    if (expected.length > maxReceiptBytes) refuse();
    if (partial && !Buffer.isBuffer(partial)) {
      const linked = await stagedReceipt(dir, expected);
      if (partial.dev !== linked.dev || partial.ino !== linked.ino || partial.stage !== linked.stage) refuse();
      await unlink('/proc/self/fd/' + dir.fd + '/' + linked.stage);
      await dir.sync();
    } else await writePinnedFile(receipt(site), expected, undefined, current => !!partial && current.equals(partial)
      && current.length < expected.length && current.equals(expected.subarray(0, current.length)), dir, maxReceiptBytes);
    if (await readStoreUse(site) !== scopeId) refuse();
  } finally { await dir.close(); }
}
/** The receipt of a store that starts again after the old one was set aside. A valid one stays; a damaged or foreign one keeps its bytes under a new name. */
export async function claimStoreUse(site: Site, scopeId: string) {
  const current = await readStoreUse(site).catch(() => undefined);
  if (current === scopeId) return;
  if (current !== null) {
    const dir = await openPinnedParent(receipt(site)) ?? refuse(), base = '/proc/self/fd/' + dir.fd + '/';
    try { await rename(base + name, base + name + '.set-aside.' + randomUUID()); await dir.sync(); } finally { await dir.close(); }
  }
  await consumeStoreUse(site, scopeId);
}
export function storeMachine(site: Site, scopeId: string, authorize: MachineTrustContext['authorize']) {
  const { project, layout, root, companyId, installationId, env } = site, { issuer, subject } = readLocalOsOwner();
  // Cover the trees, not just today's files. Fixed bootstrap resources and relocated data
  // (including workspaces, scheduled recovery and restore targets) can have different parents.
  const backups = [...new Set([project, layout.root, dirname(layout.bootstrapConfigPath), root, dirname(resolveGlobalConfigPaths(env, 'linux').platformPath)])];
  const selection = sha256(JSON.stringify([ENCRYPTED_FILE_SECRET_STORE_ID, root]));
  return machineStoreTrust({ project, layout, root, owner: { installationId, companyId, scopeId, principal: { issuer, subject } }, selection, backups, authorize });
}
/** Why a store without a receipt is closed: the one wording source of every surface. */
export const storeReviewReason = (review: { resuming: boolean; empty: boolean }) => review.resuming ? 'interrupted' : review.empty ? 'unwritten' : 'unadopted';
/** A person's store change while the older ledger waits for its upgrade: its audit event waits in the signed machine record of the store's owner. */
export async function retainStoreAudit(config: ResolvedConfig, installationId: string, env: Environment, scopeId: string, event: AuditEvent) {
  const root = installationSecretRoot(env) ?? refuse();
  if (!await storeMachine({ root, layout: config.productLayout, project: config.projectRoot, env, companyId: config.company.id, installationId }, scopeId, deny).retain(event)) throw new AuditError('AUDIT_UNAVAILABLE');
}
/** Service start, after the ledger upgrade: decisions the machine record kept for an older ledger become ledger records, each exactly once. */
export async function settleStoreAudits(config: ResolvedConfig, env: Environment, record: (events: readonly AuditEvent[]) => Promise<void>) {
  const layout = config.productLayout, root = process.platform === 'linux' ? installationSecretRoot(env) : null;
  if (!root) return;
  const identity = await new FileInstallationIdentityStore(layout, undefined, undefined, config.installation).read();
  if (identity.status !== 'available') return;
  const site = { root, layout, project: config.projectRoot, env, companyId: config.company.id, installationId: identity.value.installationId };
  const scope = await readStoreUse(site);
  if (typeof scope === 'string') await storeMachine(site, scope, deny).settleAudits(record);
}
async function machineForUse(config: ResolvedConfig, root: string, env: Environment, scopeId?: string) {
  const layout = config.productLayout, identity = await new FileInstallationIdentityStore(layout, undefined, undefined, config.installation).read();
  if (identity.status !== 'available' || identity.pendingWrite || identity.binding?.source !== 'platform') return refuse();
  const site = { root, layout, project: config.projectRoot, env, companyId: config.company.id, installationId: identity.value.installationId };
  const hint = scopeId ?? (config['terminal'] as { scopeId?: string } | undefined)?.scopeId ?? config.service.identity?.scopeId;
  const machine = storeMachine(site, hint ?? '-', deny);
  const scope = await readStoreUse(site, hint).catch(async (error: unknown) => {
    // A damaged receipt of a store that is still proven current: the person confirms it again, nothing is lost.
    if (hint && await machine.joinable(false).catch(() => null)) throw new PersonalCustodyError('other-owner');
    throw error;
  });
  if (typeof scope !== 'string') {
    const review = await machine.preview(scope !== null);
    // Only the selected store is adopted by its own command; another one is reviewed when the person switches to it.
    const target = readSecretsConfig(config).store === ENCRYPTED_FILE_SECRET_STORE_ID ? {} : { target: ENCRYPTED_FILE_SECRET_STORE_ID };
    throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', {
      params: { reason: storeReviewReason(review), ...(hint ? { scope: hint } : {}), ...target } });
  }
  if (scopeId && scope !== scopeId) throw new PersonalCustodyError('other-scope');
  return storeMachine(site, scope, deny);
}
// A transport hides credential lookup failures. Refuse before dispatch without reading a secret value.
export async function assertMainStoreTrust(config: ResolvedConfig, scopeId: string, env: Environment, platform: string) {
  if (readSecretsConfig(config).store !== ENCRYPTED_FILE_SECRET_STORE_ID) return;
  const root = installationSecretRoot(env, platform);
  try {
    if (!root || platform !== 'linux') throw new PersonalCustodyError('unknown-locality');
    const machine = await machineForUse(config, root, env, scopeId);
    await machine.emptyTarget();
  } catch (error) {
    if (error instanceof DeckentError && error.code === 'SECRET_STORE_TRUST_REQUIRED') throw error;
    const reason = error instanceof PersonalCustodyError ? error.reason : 'binding-changed';
    throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', { params: { path: root ?? '', reason, scope: scopeId } });
  }
}
export function registeredStoreTrust(context: SecretStoreContext) {
  const { env, platform, root } = context;
  const current = async () => {
    const host = secretHost(env);
    if (!host || !root || platform !== 'linux' || installationSecretRoot(env, platform) !== root) return refuse();
    const config = await loadConfig(host.projectRoot, { env, platform, heal: false, force: true, secretResolver: async () => undefined });
    return machineForUse(config, root, env, host.scopeId);
  };
  // A closed store names the command for its own scope.
  const check = async (...args: Parameters<Trust['check']>) => {
    const scope = secretHost(env)?.scopeId;
    try { return await (await current()).check(...args); }
    catch (error) {
      if (!scope || error instanceof DeckentError) throw error;
      throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', { params: { path: root ?? '', scope, reason: error instanceof PersonalCustodyError ? error.reason : 'binding-changed' } });
    }
  };
  type Trust = ReturnType<typeof storeMachine>;
  return { check,
    async publish(...args: Parameters<Trust['publish']>) { await (await current()).publish(...args); },
    async confirms(text: string) { return (await current()).confirms(text); }, async bind(text: string) { await (await current()).bind(text); } };
}
