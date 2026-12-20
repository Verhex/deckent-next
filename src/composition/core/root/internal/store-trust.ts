import { dirname, join } from 'node:path';
import { open } from 'node:fs/promises';
import { FileInstallationIdentityStore, installationSecretRoot, machineStoreTrust, readLocalOsOwner, type MachineTrustContext } from '#adapters/index.js';
import { ENCRYPTED_FILE_SECRET_STORE_ID, type SecretStoreContext } from '#engine/index.js';
import { loadConfig, openPinnedParent, productResourcePath, readPrivateFile, resolveGlobalConfigPaths, secretHost, sha256, type Environment, type ProductLayout } from '#platform/index.js';

const refuse = (): never => { throw new Error('SECRET_STORE_TRUST_REQUIRED'); };
const deny = async () => false;
type Site = { project: string; layout: ProductLayout; root: string; companyId: string; installationId: string; env: Environment };
// The receipt consumes installation authority even if the entire external journal directory disappears.
// It carries no authority to open a file. Its scope is authenticated by the machine record on every access.
const receipt = (site: Site) => join(productResourcePath(site.layout, 'installationIdentity'), 'store-use.v1.json');
export async function readStoreUse(site: Site) {
  const data = await readPrivateFile(receipt(site), 2048, { mode: 'exact0600' });
  if (!data) return null;
  const parsed = JSON.parse(data.toString('utf8')) as { schemaVersion: number; scopeId: string; root: string };
  if (parsed.schemaVersion !== 1 || parsed.root !== sha256(site.root) || !parsed.scopeId || typeof parsed.scopeId !== 'string') refuse();
  return parsed.scopeId;
}
export async function consumeStoreUse(site: Site, scopeId: string) {
  const dir = await openPinnedParent(receipt(site)) ?? refuse();
  try {
    const file = await open('/proc/self/fd/' + dir.fd + '/store-use.v1.json', 'wx', 0o600);
    try { await file.writeFile(JSON.stringify({ schemaVersion: 1, scopeId, root: sha256(site.root) })); await file.sync(); }
    finally { await file.close(); }
    await dir.sync();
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
export function registeredStoreTrust(context: SecretStoreContext) {
  const { env, platform, root } = context;
  const current = async () => {
    const host = secretHost(env);
    if (!host || !root || platform !== 'linux' || installationSecretRoot(env, platform) !== root) return refuse();
    const config = await loadConfig(host.projectRoot, { env, platform, heal: false, force: true, secretResolver: async () => undefined });
    const layout = config.productLayout, identity = await new FileInstallationIdentityStore(layout, undefined, undefined, config.installation).read();
    if (identity.status !== 'available' || identity.pendingWrite || identity.binding?.source !== 'platform') return refuse();
    const site = { root, layout, project: config.projectRoot, env, companyId: config.company.id, installationId: identity.value.installationId };
    const scope = await readStoreUse(site);
    if (!scope || (host.scopeId && scope !== host.scopeId)) return refuse();
    return storeMachine(site, scope, deny);
  };
  type Trust = ReturnType<typeof storeMachine>;
  return { async check(...args: Parameters<Trust['check']>) { return (await current()).check(...args); },
    async publish(...args: Parameters<Trust['publish']>) { await (await current()).publish(...args); },
    async confirms(text: string) { return (await current()).confirms(text); }, async bind(text: string) { await (await current()).bind(text); } };
}
