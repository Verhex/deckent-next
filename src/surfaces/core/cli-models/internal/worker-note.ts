import { t, type Locale } from '#platform/index.js';
import { executionRegistrySchema, nativeCliWorkerWrapperSchema, NATIVE_CLI_WORKER_ADAPTER_ID, type ModelConnectResult } from '#domain/index.js';
import { isDeepStrictEqual } from 'node:util';
import { affectedToolchainProfiles, configuredInvocationProfiles, modelInvocationProfileDigest } from '#engine/index.js';
/** After a connect: `bound`, a work kind runs on the connected login; `pinned`, the admission registry holds any work kind's CLI pin; `stale`, the
 * kinds on the connected login still bound to an older profile of it (this connect did not move them), with `repair`, the connected profile's id. */
export type ConnectWorkerFacts = Readonly<{ bound: boolean; pinned: boolean; stale?: readonly string[]; repair?: string | null }>;
/** Whether a registered work kind runs on this login dir (a coding template's `worker` binding or a connected worker's wrapper `binding`). */
export function workerKindOnLogin(config: Readonly<Record<string, unknown>>, configDir: string): boolean {
  const registry = executionRegistrySchema.safeParse((config['admission'] as { registry?: unknown } | undefined)?.registry);
  if (!registry.success) return false;
  return registry.data.kinds.some(kind => {
    const profile = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const binding = (profile?.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID ? nativeCliWorkerWrapperSchema.safeParse(profile.parameters).data?.binding : profile?.parameters['worker']) as
      { definition?: { configDir?: unknown } } | undefined;
    return binding?.definition?.configDir === configDir;
  });
}
/** One shell word: plain when safe, else single-quoted. */
export const shellWord = (value: string) => /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value) ? value : `'${value.replace(/'/gu, `'\\''`)}'`;
/** The facts `connectWorkerNote` needs, read from the configuration after the connect. */
export function connectWorkerFacts(config: Readonly<Record<string, unknown>>, result: ModelConnectResult): ConnectWorkerFacts {
  return { bound: result.cli ? workerKindOnLogin(config, result.cli.configDir) : false, pinned: affectedToolchainProfiles(config as never).length > 0, ...staleBindings(config, result) };
}
/** The effective configuration (both layers) after the connect: kinds on the connected profile's login (family, uid, login dir, executable) whose binding
 * names no current profile, e.g. a project kind on a global profile, or a registry write that needed approval and was left out. */
function staleBindings(config: Readonly<Record<string, unknown>>, result: ModelConnectResult): Pick<ConnectWorkerFacts, 'stale' | 'repair'> {
  const registry = executionRegistrySchema.safeParse((config['admission'] as { registry?: unknown } | undefined)?.registry);
  const profiles = result.cli && registry.success ? configuredInvocationProfiles(config as never) : [];
  const own = profiles.find(row => row.scopeId === result.scopeId && isDeepStrictEqual(row.reference, result.reference));
  if (!own || !registry.success) return { stale: [], repair: null };
  const login = (value: unknown) => { const definition = value as { ownerUid?: unknown; configDir?: unknown; executable?: unknown } | undefined;
    return JSON.stringify([definition?.ownerUid, definition?.configDir, definition?.executable]); };
  const current = new Set(profiles.map(row => modelInvocationProfileDigest(row)));
  const stale = registry.data.kinds.filter(kind => {
    const profile = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const binding = profile?.parameters['worker'] as { profileDigest?: unknown; protocolFamily?: unknown; definition?: unknown } | undefined;
    return binding !== undefined && binding.protocolFamily === own.protocol.family && login(binding.definition) === login(own.adapter.definition)
      && typeof binding.profileDigest === 'string' && !current.has(binding.profileDigest);
  }).map(kind => kind.kind);
  return { stale, repair: stale.length ? own.id : null };
}
/** One line per kind this connect left on an older profile of the login, with its exact repair step (it moves only that kind's binding). */
export function connectBindingNotes(facts: ConnectWorkerFacts | null, locale: Locale): string[] {
  return (facts?.stale ?? []).map(kind => t('headless.connect.bindingNotMoved', { kind, command: ['deckent', 'coding', 'template', '--connection', facts!.repair ?? '-', '--kind', kind, '--apply']
    .map(shellWord).join(' ') }, locale));
}
/** What a subscription connect means for workers: one-shot only while no work kind has a CLI pin at all (and, without AI actors in the login's
 * consent, the consent step too), the existing pinned-CLI wording once one has, and a warning for a bound kind its consent now refuses. */
export function connectWorkerNote(result: ModelConnectResult, facts: ConnectWorkerFacts | null, locale: Locale): string | null {
  const cli = result.cli, consent = cli && !cli.delegate.includes('ai') ? t('headless.connect.workerConsent', { command: ['deckent', 'models', 'connect', '--scope', result.scopeId,
    '--connection', result.connection, ...(cli.owned ? [] : ['--config-dir', cli.configDir]), '--delegate', ['ai', ...cli.delegate].join(',')].map(shellWord).join(' ') }, locale) : null;
  // An unreadable configuration (null) makes no claim about work kinds: neither the one-shot steps nor the bound-kind warning.
  if (result.worker === 'image-required') return [!facts ? t('headless.connect.workerUnknown', {}, locale) : facts.bound || facts.pinned ? t('models.connect.workerImageRequired', {}, locale)
    : t('headless.connect.workerKindRequired', {}, locale), consent].filter(Boolean).join(' ');
  return facts?.bound && consent ? `${t('headless.connect.workerRefused', {}, locale)} ${consent}` : null;
}
