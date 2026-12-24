import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, rename, unlink, type FileHandle } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { FileProjectAttachmentStore, FileProjectIdentityStore, machineStoreTrust, readLocalOsOwner, readSecretsConfig, STORE_RECEIPT_LIMITS, type MachineTrustContext } from '#adapters/index.js';
import type { AuditEvent } from '#domain/index.js';
import { PersonalCustodyError, ProjectAttachmentError, ENCRYPTED_FILE_SECRET_STORE_ID, type SecretStoreContext } from '#engine/index.js';
import { configuredAttachmentStore, configuredInstallationProjectContext } from './installation-context.js';
import { assertGlobalConfigEnvironment, bindGlobalFolder, canonicalLocation, DeckentError, ErrorRegistry, globalConfigOptions, HOST_LIMITS_REGISTRY, isCodedError, writePinnedFile, loadConfig, openPinnedParent, productResourcePath, PrivateFileError, readPrivateFile, secretHost, sha256, type ConfigLoadOptions, type Environment, type ProductLayout, type ResolvedConfig } from '#platform/index.js';

const refuse = (): never => { throw new Error('SECRET_STORE_TRUST_REQUIRED'); };
const deny = async () => false;
const folderId = (info: BigIntStats) => `${info.dev}:${info.ino}`;
/** `layout`, `installationId`: the installation, for an attached project the one it is attached to. `projects`: the project folders it is used from. */
type Site = { layout: ProductLayout; identitySettings: MachineTrustContext['identitySettings']; project: MachineTrustContext['project']; projects: readonly string[]; root: string; installationId: string; projectId: string | null; env: Environment;
  /** Only a new installation makes the global folder itself. */
  createTarget?: () => Promise<void>;
  /** The identity folder that was looked at; the receipt is written into no other one that takes its path. */
  receiptFolder?: string };
/** The selected global folder of a store decision or access; null where the environment names none. */
export const storeFolder = (options: Pick<ConfigLoadOptions, 'env' | 'platform'>) => bindGlobalFolder(options).catch((error: unknown) => {
  if (isCodedError(error, 'CONFIG_CONCURRENT_REVISION_HOLD')) throw error;
  return null;
});
/** The one place that names the installation of a store decision or access. An attached project has no installation identity of its own: the scope
 * resolver proves its attachment and gives the shared installation, whose receipt, record entry and folder it uses. Never resolves a secret.
 * Every folder is the physical one: the receipt and the machine record name a folder, never one of its spellings (a trailing `/`, a link above it).
 * `moved`: the installation of this very project, whose identity the person is about to keep with the same decision. */
export async function storeSite(config: ResolvedConfig, options: ConfigLoadOptions, root: string, moved?: string) {
  options = await globalConfigOptions(options); // every later write of the record and the receipt is judged by this selection
  if (moved) return siteOf(config, options, root, { installationId: moved, installationLayout: config.productLayout, identitySettings: config.installation, source: null });
  const { identity, ...found } = await configuredInstallationProjectContext(config, { ...options, heal: false, secretResolver: async () => undefined })
    // A lost attachment is its own refusal, not a changed store.
    .catch((error: unknown) => { throw error instanceof ProjectAttachmentError ? ErrorRegistry.createError(error.code) : error; });
  if (identity.status !== 'available' || identity.pendingWrite || identity.binding?.strength !== 'machine') return null;
  return siteOf(config, options, root, { ...found, installationId: identity.value.installationId });
}
async function siteOf(config: ResolvedConfig, options: ConfigLoadOptions, root: string, { installationId, installationLayout, identitySettings, source }:
  Pick<Awaited<ReturnType<typeof configuredInstallationProjectContext>>, 'installationLayout' | 'identitySettings' | 'source'> & { installationId: string }) {
  const project = await new FileProjectIdentityStore(config.projectRoot).read(), physical = async (at: ProductLayout) => ({ ...at, root: await canonicalLocation(at.root) });
  const layout = await physical(installationLayout), local = await physical(config.productLayout);
  return { layout, identitySettings, project: { layout: local, identitySettings: config.installation }, root: await canonicalLocation(root), env: options.env ?? process.env, installationId, projectId: project.status === 'available' ? project.value.projectId : null,
    receiptFolder: folderId(await lstat(productResourcePath(layout, 'installationIdentity'), { bigint: true })),
    projects: [config.projectRoot, local.root, dirname(local.bootstrapConfigPath), ...source ? [source.projectRoot] : []] } satisfies Site;
}
/** Everything beside the store's own files that a person's decision about a moved or shared store rests on: each folder and file as one physical object with
 * its content, so the same bytes put in its place are another one. Every record is read with the safety rules of its own reader, and the account's registration without this
 * installation's own size limit: a valid one never stops the decision. `own`: the identity record and the source registration, which keeping the identity replaces; `rest`: what stays exactly
 * as shown through the whole decision. The machine record binds the store's own files the same way. */
export async function decisionEvidence(site: Site, config: ResolvedConfig, options: ConfigLoadOptions) {
  const at = (path: string) => lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  const place = async (path: string) => { const info = await at(path); return info && folderId(info); };
  const record = async (path: string, bytes: Promise<Buffer | null>) => { const data = await bytes; return [await place(path), data && sha256(data)]; };
  const identityRecord = (folder: string) => { const path = join(folder, 'identity.json'); return record(path, readPrivateFile(path, HOST_LIMITS_REGISTRY.jsonDocumentReadBytes, { mode: 'exact0600' })); };
  // A receipt may be damaged or incomplete and is replaced by the decision: its change time stands for content of any size.
  const receiptInfo = await at(receipt(site)), registry = configuredAttachmentStore(config, options), local = new FileProjectAttachmentStore(site.project.layout, options, registry.maxBytes, registry.timeoutMs);
  const identity = productResourcePath(site.layout, 'installationIdentity'), project = productResourcePath(site.project.layout, 'projectIdentity');
  const digest = async (...parts: Promise<unknown>[]) => sha256(JSON.stringify(await Promise.all(parts)));
  return { own: await digest(identityRecord(identity), record(productResourcePath(registry.global, 'installationRegistration'), registry.recordBytes('installationRegistration', HOST_LIMITS_REGISTRY.jsonDocumentReadBytes))),
    rest: await digest(...[site.layout.root, identity, project, ...site.projects].map(place), identityRecord(project),
      Promise.resolve(receiptInfo && [folderId(receiptInfo), String(receiptInfo.size), String(receiptInfo.ctimeNs)]),
      record(productResourcePath(site.project.layout, 'projectAttachment'), local.recordBytes('projectAttachment'))) };
}
// The receipt consumes installation authority even if the entire external journal directory disappears.
// It carries no authority to open a file: the machine record authenticates the installation on every access. It names no scope,
// because the store belongs to the installation and each scope's own permission is decided by the policy.
const name = 'store-use.v1.json', { maxBytes: maxReceiptBytes, maxStagingEntries } = STORE_RECEIPT_LIMITS;
const receipt = (site: Site) => join(productResourcePath(site.layout, 'installationIdentity'), name);
const receiptOf = (digest: string) => Buffer.from(JSON.stringify({ schemaVersion: 1, root: digest })), contents = (site: Site) => receiptOf(sha256(site.root));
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
/** The name of the record this installation used while the global folder had another path, as its own complete receipt keeps it. The receipt only
 * names a record: its signature and the store's content still have to prove it. */
export async function formerStore(site: Site) {
  const data = await readPrivateFile(receipt(site), maxReceiptBytes, { mode: 'exact0600' }).catch(() => null);
  const root = data && /"root":"([0-9a-f]{64})"/u.exec(data.toString('utf8'))?.[1];
  return root && root !== sha256(site.root) && data.equals(receiptOf(root)) ? root : null;
}
type TornReceipt = Buffer | Awaited<ReturnType<typeof stagedReceipt>>;
/** `retry` also returns a receipt an interruption left incomplete, for the decision that finishes it. */
export async function readStoreUse(site: Site, retry = false): Promise<'used' | TornReceipt | null> {
  const data = await readPrivateFile(receipt(site), maxReceiptBytes, { mode: 'exact0600' }).catch(async (error: unknown) => {
    if (!retry || !(error instanceof PrivateFileError) || error.reason !== 'unsafe') throw error;
    const dir = await openPinnedParent(receipt(site)) ?? refuse();
    try { return await stagedReceipt(dir, contents(site)); } finally { await dir.close(); }
  });
  if (!Buffer.isBuffer(data)) return data;
  const expected = contents(site);
  if (data.equals(expected)) return 'used';
  return retry && data.equals(expected.subarray(0, data.length)) ? data : refuse();
}
async function openReceiptFolder(site: Site) {
  const dir = await openPinnedParent(receipt(site)) ?? refuse();
  try { if (site.receiptFolder && folderId(await dir.stat({ bigint: true })) !== site.receiptFolder) refuse(); return dir; }
  catch (error) { await dir.close(); throw error; }
}
export async function consumeStoreUse(site: Site, partial?: TornReceipt) {
  const dir = await openReceiptFolder(site);
  try {
    const expected = contents(site);
    if (expected.length > maxReceiptBytes) refuse();
    if (partial && !Buffer.isBuffer(partial)) {
      const linked = await stagedReceipt(dir, expected);
      if (partial.dev !== linked.dev || partial.ino !== linked.ino || partial.stage !== linked.stage) refuse();
      await unlink('/proc/self/fd/' + dir.fd + '/' + linked.stage);
      await dir.sync();
    } else await writePinnedFile(receipt(site), expected, undefined, current => !!partial && current.equals(partial)
      && current.length < expected.length && current.equals(expected.subarray(0, current.length)), dir, maxReceiptBytes);
    if (await readStoreUse(site) !== 'used') refuse();
  } finally { await dir.close(); }
}
/** The receipt of a store that starts again after the old one was set aside. A valid one stays; a damaged or foreign one keeps its bytes under a new name. */
export async function claimStoreUse(site: Site) {
  const current = await readStoreUse(site).catch(() => undefined);
  if (current === 'used') return;
  if (current !== null) {
    const dir = await openReceiptFolder(site), base = '/proc/self/fd/' + dir.fd + '/';
    try { await rename(base + name, base + name + '.set-aside.' + randomUUID()); await dir.sync(); } finally { await dir.close(); }
  }
  await consumeStoreUse(site);
}
/** `unchanged`: asked with every look at the store's place, also under its lock and right before a record is replaced. */
export function storeMachine(site: Site, authorize: MachineTrustContext['authorize'], unchanged?: () => Promise<void>) {
  const { projects, layout, identitySettings, project, root, installationId, projectId, env, createTarget } = site, { issuer, subject } = readLocalOsOwner();
  // Cover the trees, not just today's files. Fixed bootstrap resources and relocated data
  // (including workspaces, scheduled recovery and restore targets) can have different parents.
  const backups = [...new Set([...projects, layout.root, dirname(layout.bootstrapConfigPath), root])];
  const selection = sha256(JSON.stringify([ENCRYPTED_FILE_SECRET_STORE_ID, root]));
  return machineStoreTrust({ layout, identitySettings, project, root, owner: { installationId, principal: { issuer, subject } }, projectId, selection, backups,
    checkTarget: async () => { await assertGlobalConfigEnvironment(env); await unchanged?.(); }, ...createTarget ? { createTarget } : {}, authorize });
}
/** Why the store is closed, and for another identity the folder of the installation that may still use it. */
export const custodyReason = (error: unknown) => error instanceof PersonalCustodyError ? { reason: error.reason, ...(error.installation ? { installation: error.installation } : {}) } : { reason: 'binding-changed' };
const closedStore = (error: unknown, path: string | null, scope: string) => error instanceof DeckentError ? error
  : ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', { params: { path: path ?? '', scope, ...custodyReason(error) } });
/** Why a store without a receipt is closed: the one wording source of every surface. */
export const storeReviewReason = (review: { resuming: boolean; empty: boolean }) => review.resuming ? 'interrupted' : review.empty ? 'unwritten' : 'unadopted';
/** A person's store change while the older ledger waits for its upgrade: its audit event waits in the signed machine record for that project's ledger. */
export async function retainStoreAudit(config: ResolvedConfig, options: ConfigLoadOptions, event: AuditEvent) {
  const { root, env } = await storeFolder(options) ?? refuse();
  try { await storeMachine(await storeSite(config, { ...options, env }, root) ?? refuse(), deny).retain(event); }
  catch (error) { throw closedStore(error, root, event.scopeId); }
}
/** Service start, after the ledger upgrade: decisions the machine record kept for an older ledger become ledger records, each exactly once. */
export async function settleStoreAudits(config: ResolvedConfig, options: ConfigLoadOptions, record: (events: readonly AuditEvent[]) => Promise<void>) {
  const folder = process.platform === 'linux' ? await storeFolder(options) : null;
  const site = folder && await storeSite(config, { ...options, env: folder.env }, folder.root);
  // Without a receipt this installation never finished a decision here, and another store's record is not its concern.
  if (site && await readStoreUse(site, true).catch(() => 'used')) await storeMachine(site, deny).settleAudits(record);
}
const scopeHint = (config: ResolvedConfig) => (config['terminal'] as { scopeId?: string } | undefined)?.scopeId ?? config.service.identity?.scopeId;
async function machineForUse(config: ResolvedConfig, options: ConfigLoadOptions, root: string, scopeId?: string) {
  const site = await storeSite(config, options, root);
  // Without an installation nothing is known to have changed, so no command that replaces a store is named.
  if (!site) throw new PersonalCustodyError('unknown-locality');
  const machine = Object.assign(storeMachine(site, deny), { root: site.root });
  const hint = scopeId ?? scopeHint(config);
  const receipt = await readStoreUse(site, true).catch(async (error: unknown) => {
    // A damaged receipt of a store that is still proven current: the person confirms it again, nothing is lost.
    const plan = await machine.joinable(false).catch((other: unknown) => { if (other instanceof DeckentError || other instanceof PersonalCustodyError && ['other-identity', 'moved-store'].includes(other.reason)) throw other; return null; });
    if (!plan && await machine.movable(await formerStore(site), true).catch(() => null)) throw new PersonalCustodyError('moved-store');
    if (plan) throw new PersonalCustodyError(plan.weakened ? 'weak-disk' : 'other-owner');
    throw error;
  });
  if (receipt === 'used') return machine;
  const review = await machine.preview(receipt !== null);
  // Only the selected store is adopted by its own command; another one is reviewed when the person switches to it.
  const target = readSecretsConfig(config).store === ENCRYPTED_FILE_SECRET_STORE_ID ? {} : { target: ENCRYPTED_FILE_SECRET_STORE_ID };
  throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', {
    params: { reason: storeReviewReason(review), ...(hint ? { scope: hint } : {}), ...target } });
}
// A transport hides credential lookup failures. Refuse before dispatch without reading a secret value.
export async function assertMainStoreTrust(config: ResolvedConfig, scopeId: string, env: Environment, platform: string) {
  if (readSecretsConfig(config).store !== ENCRYPTED_FILE_SECRET_STORE_ID) return;
  const folder = await storeFolder({ env, platform }), root = folder?.root ?? null;
  try {
    if (!folder || platform !== 'linux') throw new PersonalCustodyError('unknown-locality');
    const machine = await machineForUse(config, { env: folder.env, platform: 'linux' }, folder.root, scopeId);
    await machine.emptyTarget();
  } catch (error) { throw closedStore(error, root, scopeId); }
}
export function registeredStoreTrust(context: SecretStoreContext) {
  const { env, platform, root } = context;
  const options: ConfigLoadOptions = { env, platform, heal: false, force: true, secretResolver: async () => undefined };
  const current = async () => {
    const host = secretHost(env);
    if (!host || !root || platform !== 'linux') return refuse();
    const folder = await storeFolder(options);
    if (!folder || await canonicalLocation(folder.root) !== await canonicalLocation(root)) return refuse();
    return machineForUse(await loadConfig(host.projectRoot, options), { ...options, env: folder.env }, root, host.scopeId);
  };
  // The document names its folder as the environment spells it, the record by its physical path.
  const recorded = (machine: { root: string }, directory: string) => directory === root ? machine.root : refuse();
  // A closed store names the command for its own scope; a read without one (a configuration reference) names the project's.
  const check = async (...[directory, data]: Parameters<Trust['check']>) => {
    const host = secretHost(env);
    try { const machine = await current(); return await machine.check(recorded(machine, directory), data); }
    catch (error) {
      const scope = host?.scopeId ?? (host && await loadConfig(host.projectRoot, options).then(scopeHint, () => undefined));
      throw scope ? closedStore(error, root, scope) : error;
    }
  };
  type Trust = ReturnType<typeof storeMachine>;
  return { check,
    async publish(...[directory, ...change]: Parameters<Trust['publish']>) { const machine = await current(); await machine.publish(recorded(machine, directory), ...change); },
    async confirms(text: string) { return (await current()).confirms(text); }, async bind(text: string) { await (await current()).bind(text); }, async weak() { return (await current()).weak(); } };
}
