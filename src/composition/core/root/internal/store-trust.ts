import { constants } from 'node:fs';
import { lstat, open, opendir, unlink, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FileInstallationIdentityStore, installationSecretRoot, machineStoreTrust, readLocalOsOwner, readSecretsConfig, STORE_RECEIPT_LIMITS, type MachineTrustContext } from '#adapters/index.js';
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
export function storeMachine(site: Site, scopeId: string, authorize: MachineTrustContext['authorize']) {
  const { project, layout, root, companyId, installationId, env } = site, { issuer, subject } = readLocalOsOwner();
  // Cover the trees, not just today's files. Fixed bootstrap resources and relocated data
  // (including workspaces, scheduled recovery and restore targets) can have different parents.
  const backups = [...new Set([project, layout.root, dirname(layout.bootstrapConfigPath), root, dirname(resolveGlobalConfigPaths(env, 'linux').platformPath)])];
  const selection = sha256(JSON.stringify([ENCRYPTED_FILE_SECRET_STORE_ID, root]));
  return machineStoreTrust({ project, layout, root, owner: { installationId, companyId, scopeId, principal: { issuer, subject } }, selection, backups, authorize });
}
async function machineForUse(config: ResolvedConfig, root: string, env: Environment, scopeId?: string) {
  const layout = config.productLayout, identity = await new FileInstallationIdentityStore(layout, undefined, undefined, config.installation).read();
  if (identity.status !== 'available' || identity.pendingWrite || identity.binding?.source !== 'platform') return refuse();
  const site = { root, layout, project: config.projectRoot, env, companyId: config.company.id, installationId: identity.value.installationId };
  const hint = scopeId ?? (config['terminal'] as { scopeId?: string } | undefined)?.scopeId ?? config.service.identity?.scopeId;
  const scope = await readStoreUse(site, hint);
  if (typeof scope !== 'string') {
    if (readSecretsConfig(config).store !== ENCRYPTED_FILE_SECRET_STORE_ID) return refuse();
    const machine = storeMachine(site, hint ?? '-', deny);
    const { resuming } = await machine.preview(scope !== null);
    throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', {
      params: { reason: resuming ? 'interrupted' : 'unadopted', ...(hint ? { scope: hint } : {}) } });
  }
  if (scopeId && scope !== scopeId) return refuse();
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
    throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', { params: { path: root ?? '', reason } });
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
  type Trust = ReturnType<typeof storeMachine>;
  return { async check(...args: Parameters<Trust['check']>) { return (await current()).check(...args); },
    async publish(...args: Parameters<Trust['publish']>) { await (await current()).publish(...args); },
    async confirms(text: string) { return (await current()).confirms(text); }, async bind(text: string) { await (await current()).bind(text); } };
}
