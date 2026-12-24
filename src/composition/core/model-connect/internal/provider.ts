import { installationSecretRoot, localPrincipalChannel, localPrincipalPeer, openConfiguredSecretStore } from '#adapters/index.js';
import { assertAuthorityWitness, isUnknownSecretChange, type SecretProjectTarget, type AuthorityWitness } from '#engine/index.js';
import { globalWriterOptions, type ConfigLoadOptions } from '#platform/index.js';
import { defaultSecretStore } from '#composition/core/installation/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { loadConfiguredScopeContext, personWitness, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { changeProjectSecretGrant } from '#composition/core/secrets/index.js';
import { terminalSecretGrantOffer } from '#composition/core/terminal-chat/index.js';
import { checkConfiguredGlobalFolder, createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';

type ProviderSecretStep = Readonly<{ state: 'ready' | 'stored' | 'granted' | 'refused' | 'unknown' | 'admin' | 'skipped'; code?: string; path?: string; client?: string | number; service?: string | number; reason?: string }>;
export type ProviderCustodyResult = ProviderSecretStep & Readonly<{ backend: string | null }>;
export type ProviderSecretResult = Readonly<{ name: string; backend: string | null; custody: ProviderSecretStep; key: ProviderSecretStep; grant: ProviderSecretStep }>;
const refusal = (error: unknown): ProviderSecretStep => {
  // Only what the refusal's own text names: its path, the two global folders or protocol versions, and why the folder or the store refused.
  const failure = queryFailure(error), named = Object.fromEntries(['path', 'client', 'service', ...(['CONFIG_CONCURRENT_REVISION_HOLD', 'SECRET_STORE_TRUST_REQUIRED'].includes(failure.code) ? ['reason'] : [])]
    .flatMap(key => { const value = failure.params?.[key]; return typeof value === 'string' || typeof value === 'number' ? [[key, value]] : []; }));
  return { state: 'refused', code: failure.code, ...named };
};

/** Before reading a key: retain explicit selections; retry the absent default through the same switch, with a durable audit this time. */
export async function prepareProviderSecret(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}, authority?: AuthorityWitness): Promise<ProviderCustodyResult> {
  // Before the default store can be selected, the same person class as the service's secret writes.
  try {
    options = await globalWriterOptions(options);
    await assertAuthorityWitness('secretSet', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), authority ?? personWitness(projectRoot, options));
    // The key will be written by the runtime service: when that one runs on another global folder, nothing may be selected or asked here first.
    await checkConfiguredGlobalFolder(projectRoot, options);
    const selected = await defaultSecretStore(projectRoot, scopeId, options, async event => {
      await withScopeAudit(await loadConfiguredScopeContext(projectRoot, scopeId, options, 'write'), audit => { audit.record(event); });
    });
    if (selected.status === 'not-set') return { state: 'refused', backend: null, code: selected.code ?? 'SECRET_STORE_UNAVAILABLE', ...(selected.path ? { path: selected.path } : {}) };
    const config = await loadComposedConfig(projectRoot, { ...options, force: true, heal: false, secretResolver: async () => undefined });
    const store = openConfiguredSecretStore(config, options.env ?? process.env, options.platform, scopeId);
    const health = await store.inspect();
    if (health.code) {
      const path = installationSecretRoot(options.env ?? process.env, options.platform);
      return { state: 'refused', backend: store.descriptor.id, code: health.code, ...(health.reason ? { reason: health.reason } : {}), ...(path && (health.code === 'SECRET_STORE_UNSAFE' || health.code === 'SECRET_STORE_TRUST_REQUIRED') ? { path } : {}) };
    }
    if (!store.descriptor.writable) return { state: 'refused', backend: store.descriptor.id, code: 'SECRET_STORE_READ_ONLY' };
    return { state: 'ready', backend: store.descriptor.id };
  } catch (error) { return { ...refusal(error), backend: null }; }
}

/** Trusted code ports; never selectable through configuration or a surface request. */
export interface ProviderSecretHost {
  prepare(): Promise<ProviderCustodyResult>;
  set(name: string, value: string): Promise<Readonly<{ backend: string }>>;
  offer(): Promise<boolean>;
  grant(name: string): Promise<unknown>;
}
/** Custody → key → grant. A grant refusal preserves the stored key and its typed partial result. */
export async function connectProvider(projectRoot: string, input: Readonly<{ scopeId: string; name: string; value: string; grant: boolean; target?: SecretProjectTarget }>, options: ConfigLoadOptions = {},
  host: ProviderSecretHost = { prepare: () => prepareProviderSecret(projectRoot, input.scopeId, options),
    set: (name, value) => createConfiguredRuntimeClient(projectRoot, options).setSecret({ schemaVersion: 1, scopeId: input.scopeId, name, value }),
    offer: () => terminalSecretGrantOffer(projectRoot, options),
    grant: name => changeProjectSecretGrant(projectRoot, input.scopeId, name, 'grant', 'card', options, undefined, input.target) }): Promise<ProviderSecretResult> {
  const custody = await host.prepare(), skipped: ProviderSecretStep = { state: 'skipped' };
  const result = { name: input.name, backend: custody.backend, custody, key: skipped, grant: skipped };
  if (custody.state !== 'ready') return result;
  let backend: string;
  try { backend = (await host.set(input.name, input.value)).backend; }
  // A change that may have been stored is no refusal: the surface says so and names the check.
  catch (error) { const key = refusal(error); return { ...result, key: isUnknownSecretChange(key.code) ? { ...key, state: 'unknown' } : key }; }
  const stored = { ...result, backend, key: { state: 'stored' as const } };
  try {
    if (!input.grant || !await host.offer()) return { ...stored, grant: { state: 'admin', code: 'SECRET_GRANT_REQUIRED' } };
    await host.grant(input.name);
    return { ...stored, grant: { state: 'granted' } };
  } catch (error) { return { ...stored, grant: refusal(error) }; }
}
