import { t, type Locale } from '#platform/index.js';
import { executionRegistrySchema, nativeCliWorkerWrapperSchema, NATIVE_CLI_WORKER_ADAPTER_ID, type ModelConnectResult } from '#domain/index.js';
import { isDeepStrictEqual } from 'node:util';
import { ModelBindingApplication, affectedToolchainProfiles, configuredInvocationProfiles, modelInvocationProfileDigest } from '#engine/index.js';
/** After a connect: `bound`, a work kind runs on the connected login; `pinned`, the admission registry holds any work kind's CLI pin; `stale`, the
 * kinds on the connected login whose recorded binding names an older profile of it (this connect did not move them), each with its proven targets. */
export type ConnectWorkerFacts = Readonly<{ bound: boolean; pinned: boolean; stale?: readonly Readonly<{ kind: string; targets: readonly string[] }>[] }>;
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
/** The facts `connectWorkerNote` and `connectBindingNotes` need, read from the configuration after the connect. */
export async function connectWorkerFacts(config: Readonly<Record<string, unknown>>, result: ModelConnectResult): Promise<ConnectWorkerFacts> {
  return { bound: result.cli ? workerKindOnLogin(config, result.cli.configDir) : false, pinned: affectedToolchainProfiles(config as never).length > 0, stale: await staleBindings(config, result) };
}
/**
 * The effective configuration (both layers) after the connect: the kinds on the connected login whose recorded binding names no current profile
 * (a project kind on a global profile, or a registry write left out because it needed approval). Each carries the profiles it can be moved to,
 * proved the way a Run's pin finds them: the binding's own scope, the headless adapter, its family, a definition equal but for the consent, and a
 * current catalog binding; one target is the repair, several are the person's choice.
 */
async function staleBindings(config: Readonly<Record<string, unknown>>, result: ModelConnectResult): Promise<NonNullable<ConnectWorkerFacts['stale']>> {
  const registry = executionRegistrySchema.safeParse((config['admission'] as { registry?: unknown } | undefined)?.registry);
  const profiles = result.cli && registry.success ? configuredInvocationProfiles(config as never) : [];
  const own = profiles.find(row => row.scopeId === result.scopeId && isDeepStrictEqual(row.reference, result.reference));
  if (!own || !registry.success) return [];
  const catalog = new ModelBindingApplication({ read: async () => (config as { provider_catalog?: unknown }).provider_catalog as never });
  const current = new Set(profiles.map(row => modelInvocationProfileDigest(row)));
  const withoutConsent = (value: unknown) => ({ ...(value as Record<string, unknown> | null), delegatedUse: null });
  const login = (value: unknown) => { const definition = value as { ownerUid?: unknown; configDir?: unknown; executable?: unknown } | undefined;
    return JSON.stringify([definition?.ownerUid, definition?.configDir, definition?.executable]); };
  const stale: { kind: string; targets: string[] }[] = [];
  for (const kind of registry.data.kinds) {
    const template = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const binding = template?.parameters['worker'] as { profileDigest?: unknown; protocolFamily?: unknown; definition?: { sourceBinding?: { scopeId?: unknown } } } | undefined;
    if (!binding || binding.protocolFamily !== own.protocol.family || login(binding.definition) !== login(own.adapter.definition)
      || typeof binding.profileDigest !== 'string' || current.has(binding.profileDigest)) continue;
    const candidates = profiles.filter(row => row.scopeId === binding.definition?.sourceBinding?.scopeId && row.adapter.id === own.adapter.id && row.protocol.family === own.protocol.family
      && isDeepStrictEqual(withoutConsent(row.adapter.definition), withoutConsent(binding.definition)));
    const proved = await Promise.all(candidates.map(row => catalog.inspect(row.reference).then(found => found.status === 'declared' && found.binding.digest === row.bindingDigest, () => false)));
    stale.push({ kind: kind.kind, targets: candidates.filter((_, index) => proved[index]).map(row => row.id) });
  }
  return stale;
}
/** One line per kind whose recorded binding this connect did not move: its exact repair step (the profile it should name; several are offered as
 * the choice), and the condition under which that step can write. */
export function connectBindingNotes(facts: ConnectWorkerFacts | null, locale: Locale): string[] {
  const repair = (kind: string, target: string) => ['deckent', 'coding', 'template', '--connection', target, '--kind', kind, '--apply'].map(shellWord).join(' ');
  return (facts?.stale ?? []).map(({ kind, targets }) => targets.length === 1
    ? t('headless.connect.bindingNotMoved', { kind, command: repair(kind, targets[0]!), condition: t('headless.connect.bindingRepairCondition', {}, locale) }, locale)
    : targets.length ? t('headless.connect.bindingNotMovedChoice', { kind, commands: targets.map(target => repair(kind, target)).join('; '), condition: t('headless.connect.bindingRepairCondition', {}, locale) }, locale)
      : t('headless.connect.bindingNotMovedUnknown', { kind }, locale));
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
