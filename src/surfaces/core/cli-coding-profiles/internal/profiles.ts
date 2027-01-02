import { ErrorRegistry, getConfigKnownSecrets, redactForRecord, shellCommand, t, type DeckentConfig, type Locale } from '#platform/index.js';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID, NATIVE_CLI_WORKER_ADAPTER_ID, REVIEW_WORK_CLASSES, executionRegistrySchema, nativeCliWorkerWrapperSchema, type ExecutionProfileDefinition } from '#domain/index.js';
import { ModelBindingApplication, modelInvocationProfileDigest, templateConnectionScope, type affectedToolchainProfiles, configuredInvocationProfiles } from '#engine/index.js';

type Pins = ReturnType<typeof affectedToolchainProfiles>;
type Connection = ReturnType<typeof configuredInvocationProfiles>[number];
type CliOf = (row: Connection) => string | null;

/** The connection binding a coding profile names (a v2 template's `worker`, a connected worker's wrapper `binding`): one reader for list and template. */
export const workerBinding = (profile: ExecutionProfileDefinition | undefined) => (profile?.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID
  ? nativeCliWorkerWrapperSchema.safeParse(profile.parameters).data?.binding : profile?.parameters['worker']) as { profileDigest?: string; connectionId?: string; protocolFamily?: string;
    definition?: { ownerUid?: unknown; configDir?: unknown; executable?: unknown; sourceBinding?: { scopeId?: unknown } } } | undefined;
/** The login a binding or profile runs on (owner uid, login dir, executable): the rule a Run's pin uses to find the login's current profile. */
const loginOf = (definition: unknown) => { const value = definition as { ownerUid?: unknown; configDir?: unknown; executable?: unknown } | null | undefined;
  return value ? JSON.stringify([value.ownerUid, value.configDir, value.executable]) : null; };
/** A profile's identity is the pair (scope, id). */
const scopedKey = (row: Pick<Connection, 'scopeId' | 'id'>) => JSON.stringify([row.scopeId, row.id]);
/** The profiles with a current catalog binding, read once for the listing or choice. */
export async function currentlyBound(config: DeckentConfig, connections: readonly Connection[]): Promise<ReadonlySet<string>> {
  const catalog = new ModelBindingApplication({ read: async () => config.provider_catalog });
  const bound = await Promise.all(connections.map(row => catalog.inspect(row.reference).then(found => found.status === 'declared' && found.binding.digest === row.bindingDigest, () => false)));
  return new Set(connections.filter((_, index) => bound[index]).map(scopedKey));
}
/** `labels` (optional): each kind's connection as people see it: the resolved profile's CLI · model, or only the login (CLI · login dir) when no
 * single profile is provable; never another scope's profile picked by its id alone. */
export function codingProfiles(config: DeckentConfig, pins: Pins, connections: readonly Connection[],
  labels?: Readonly<{ cli: CliOf; into: Map<string, string>; bound: ReadonlySet<string> }>) {
  const registry = executionRegistrySchema.safeParse(config.admission?.registry);
  if (!registry.success) return [];
  const byDigest = new Map(connections.map(row => [modelInvocationProfileDigest(row), row]));
  return registry.data.kinds.map(kind => {
    const profile = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const worker = workerBinding(profile);
    // A binding older than its login's current profile still runs on that login (the Run pins it). It names that profile only when exactly one
    // is provable: the binding's scope, the headless adapter, its family and login, and a current catalog binding; else only the login identity.
    const scope = worker?.definition?.sourceBinding?.scopeId;
    const sameLogin = worker && labels ? connections.filter(row => labels.bound.has(scopedKey(row)) && row.scopeId === scope && row.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID
      && row.protocol.family === worker.protocolFamily && loginOf(row.adapter.definition) === loginOf(worker.definition)) : [];
    const resolved = worker ? (worker.profileDigest ? byDigest.get(worker.profileDigest) : undefined) ?? (sameLogin.length === 1 ? sameLogin[0] : undefined) : undefined;
    const connection = worker ? resolved?.id ?? (labels ? worker.connectionId ?? null : null) : null;
    const pin = pins.find(item => item.profile.id === kind.profile.id && item.profile.version === kind.profile.version);
    const login = typeof worker?.definition?.configDir === 'string' ? worker.definition.configDir : null;
    // The CLI only: its model is the binding's anchor, not what workers run on (the scope's active worker models, listed under the table).
    if (labels && worker) labels.into.set(kind.kind, resolved ? labels.cli(resolved) ?? resolved.reference.providerId : login ? `${pin?.provider ?? '-'} · ${login}` : '-');
    return { kind: kind.kind, profile: { id: kind.profile.id, version: kind.profile.version }, provider: pin?.provider ?? null, cliVersion: pin?.cliVersion ?? null,
      imageId: worker ? null : pin?.imageId ?? null, runtime: worker ? 'subscription' as const : 'container' as const, connection };
  });
}
// Only a current profile already bound to a work kind can supply a new review worker. Other models on that login are not choices.
export async function reviewConnection(config: DeckentConfig, pins: Pins, provider: string, locale: Locale) {
  const scope = templateConnectionScope(config), { kind, classId } = REVIEW_WORK_CLASSES.bindings[0]!;
  const profiles = configuredInvocationProfiles(config).filter(row => row.scopeId === scope && row.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID);
  const current = await currentlyBound(config, profiles);
  const eligible = profiles.filter(row => current.has(scopedKey(row)));
  const choices = new Set(codingProfiles(config, pins, eligible)
    .flatMap(row => row.provider === provider && row.connection ? [row.connection] : []));
  if (choices.size < 2) return [...choices][0];
  const commands = [...choices].map(id => shellCommand(['deckent', 'coding', 'template', '--provider', provider, '--kind', kind, '--work-class', classId,
    '--connection', redactForRecord(id, getConfigKnownSecrets(config))])).join('\n');
  throw ErrorRegistry.createError('CLI_CODING_TEMPLATE_CHOICE_MISSING', { locale, message: t('coding.review.choose', { commands }, locale) });
}
