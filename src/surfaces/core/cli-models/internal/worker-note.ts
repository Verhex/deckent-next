import { t, type Locale } from '#platform/index.js';
import { executionRegistrySchema, nativeCliWorkerWrapperSchema, NATIVE_CLI_WORKER_ADAPTER_ID, type ModelConnectResult } from '#domain/index.js';
import { isDeepStrictEqual } from 'node:util';
import { ModelBindingApplication, affectedToolchainProfiles, configuredInvocationProfiles, modelInvocationProfileDigest, templateConnectionScope } from '#engine/index.js';
/** After a connect: `bound`, a work kind runs on the connected login; `pinned`, the admission registry holds any work kind's CLI pin; `stale`, the
 * kinds on the connected login whose recorded binding names an older profile of it (this connect did not move them), each with its proven targets. */
export type ConnectWorkerFacts = Readonly<{ bound: boolean; pinned: boolean; stale?: readonly Readonly<{ kind: string; targets: readonly string[]; scope?: string; elsewhere?: boolean }>[];
  /** The consent step's source: ONE verified profile (the result's reference in its scope) with its exact model id, login (executable, login dir)
   * and its own current consent classes; or what could not be verified, in which case no exact command is printed. */
  consent?: Readonly<{ model: string; executable: string; configDir: string; owned: boolean; classes: readonly string[] }> | Readonly<{ missing: 'profile' | 'catalog' }> }>;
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
  return { bound: result.cli ? workerKindOnLogin(config, result.cli.configDir) : false, pinned: affectedToolchainProfiles(config as never).length > 0, stale: await staleBindings(config, result),
    ...(result.cli ? { consent: await consentSource(config, result) } : {}) };
}
/** The consent step's single source: the profile of the result's own reference in its scope (a bulk connect rewrites a shared `cli` field per model,
 * so it is never read), its catalog native id, its login and its own `delegatedUse.classes`, verified together. */
async function consentSource(config: Readonly<Record<string, unknown>>, result: ModelConnectResult): Promise<NonNullable<ConnectWorkerFacts['consent']>> {
  const own = configuredInvocationProfiles(config as never).find(row => row.scopeId === result.scopeId && isDeepStrictEqual(row.reference, result.reference));
  const definition = own?.adapter.definition as { executable?: unknown; configDir?: unknown; delegatedUse?: { classes?: unknown } | null } | undefined;
  if (!own || typeof definition?.executable !== 'string' || typeof definition.configDir !== 'string') return { missing: 'profile' };
  const declared = await new ModelBindingApplication({ read: async () => (config as { provider_catalog?: unknown }).provider_catalog as never }).inspect(own.reference).catch(() => null);
  if (declared?.status !== 'declared' || declared.binding.digest !== own.bindingDigest) return { missing: 'catalog' };
  const classes = Array.isArray(definition.delegatedUse?.classes) ? definition.delegatedUse.classes.filter((value): value is string => typeof value === 'string') : [];
  return { model: declared.definition.model.nativeId, executable: definition.executable, configDir: definition.configDir,
    owned: result.cli?.configDir === definition.configDir && result.cli.owned === true, classes };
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
  const stale: { kind: string; targets: string[]; scope?: string; elsewhere?: boolean }[] = [];
  const configured = templateConnectionScope(config as never); // the scope `coding template` resolves an id in
  for (const kind of registry.data.kinds) {
    const template = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const binding = template?.parameters['worker'] as { profileDigest?: unknown; protocolFamily?: unknown; definition?: { sourceBinding?: { scopeId?: unknown } } } | undefined;
    if (!binding || binding.protocolFamily !== own.protocol.family || login(binding.definition) !== login(own.adapter.definition)
      || typeof binding.profileDigest !== 'string' || current.has(binding.profileDigest)) continue;
    const candidates = profiles.filter(row => row.scopeId === binding.definition?.sourceBinding?.scopeId && row.adapter.id === own.adapter.id && row.protocol.family === own.protocol.family
      && isDeepStrictEqual(withoutConsent(row.adapter.definition), withoutConsent(binding.definition)));
    const proved = await Promise.all(candidates.map(row => catalog.inspect(row.reference).then(found => found.status === 'declared' && found.binding.digest === row.bindingDigest, () => false)));
    const targets = candidates.filter((_, index) => proved[index]).map(row => row.id), scope = binding.definition?.sourceBinding?.scopeId;
    // `coding template` resolves an id in the configured scope only: a binding of another scope, or an id that another scope also holds, gets no command.
    const elsewhere = scope !== configured || targets.some(id => profiles.some(row => row.id === id && row.scopeId !== scope));
    stale.push({ kind: kind.kind, targets, ...(typeof scope === 'string' ? { scope } : {}), ...(elsewhere ? { elsewhere } : {}) });
  }
  return stale;
}
/** One line per kind whose recorded binding this connect did not move: its exact repair step (the profile it should name; several are offered as
 * the choice), and the condition under which that step can write. */
export function connectBindingNotes(facts: ConnectWorkerFacts | null, locale: Locale): string[] {
  const repair = (kind: string, target: string) => ['deckent', 'coding', 'template', '--connection', target, '--kind', kind, '--apply'].map(shellWord).join(' ');
  const condition = t('headless.connect.bindingRepairCondition', {}, locale);
  return (facts?.stale ?? []).flatMap(({ kind, targets, scope, elsewhere }) => elsewhere ? [t('headless.connect.bindingNotMovedOtherScope', { kind, scope: scope ?? '-' }, locale)]
    : targets.length === 1 ? [t('headless.connect.bindingNotMoved', { kind, command: repair(kind, targets[0]!), condition }, locale)]
      // Several targets: each command is its own line, one choice each (never joined into one shell line).
      : targets.length ? [t('headless.connect.bindingNotMovedChoice', { kind, condition }, locale), ...targets.map(target => repair(kind, target))]
        : [t('headless.connect.bindingNotMovedUnknown', { kind }, locale)]);
}
/** What a subscription connect means for workers: one-shot only while no work kind has a CLI pin at all (and, without AI actors in the login's
 * consent, the consent step too), the existing pinned-CLI wording once one has, and a warning for a bound kind its consent now refuses. */
export function connectWorkerNote(result: ModelConnectResult, facts: ConnectWorkerFacts | null, locale: Locale): string | null {
  // Every field of the step comes from ONE verified profile (model, login, its own current classes), so it never changes another model's consent.
  // Unverified (unreadable configuration or catalog, no profile), no exact command is printed, only what is missing.
  const source = facts?.consent && 'model' in facts.consent ? facts.consent : null, missing = facts ? facts.consent && 'missing' in facts.consent ? facts.consent.missing : null : 'config';
  const withoutAi = source ? !source.classes.includes('ai') : result.cli ? !result.cli.delegate.includes('ai') : false;
  const consent = !withoutAi ? null : source ? t('headless.connect.workerConsent', { command: ['deckent', 'models', 'connect', '--scope', result.scopeId, '--connection', result.connection,
    '--model', source.model, '--executable', source.executable, ...(source.owned ? [] : ['--config-dir', source.configDir]), '--delegate', [...new Set(['ai', ...source.classes])].join(',')]
    .map(shellWord).join(' ') }, locale) : t('headless.connect.workerConsentUnverified', { missing: missing === 'config' ? t('headless.connect.consentMissing.config', {}, locale)
      : missing === 'catalog' ? t('headless.connect.consentMissing.catalog', {}, locale) : t('headless.connect.consentMissing.profile', {}, locale) }, locale);
  // An unreadable configuration (null) makes no claim about work kinds: neither the one-shot steps nor the bound-kind warning.
  if (result.worker === 'image-required') return [!facts ? t('headless.connect.workerUnknown', {}, locale) : facts.bound || facts.pinned ? t('models.connect.workerImageRequired', {}, locale)
    : t('headless.connect.workerKindRequired', {}, locale), consent].filter(Boolean).join(' ');
  return facts?.bound && consent ? `${t('headless.connect.workerRefused', {}, locale)} ${consent}` : null;
}
