import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { DEFAULT_DELEGATED_CLASSES, executionRegistrySchema, type ExecutionRegistry, type ModelConnectCommand, type ModelInvocationProfile } from '#domain/index.js';
import { ModelConnectError, assertAuthorityWitness, configuredInvocationProfiles, modelInvocationProfileDigest, prepareSubscriptionConsent, timedSubscriptionConsent, type AuthorityWitness, type ConnectedAdapter } from '#engine/index.js';
import { PROVIDER_CONNECT_REGISTRY, attestLocalInteractiveTerminal, headlessConnectionAdapter, headlessOwnedLoginDir, localPrincipalChannel, localPrincipalPeer,
  auditLogin, workerLogin, bindCapacityResource, headlessCapacityBinding, invocationCapacityResource, nativeCliAgent, openSqliteLedger, openSqliteLedgerReadOnly, readHeadlessSealedVersion,
  headlessExecutable, nativeCliHeadless, prepareHeadlessConnection, readHeadlessLogins, readProviderConnectSeed, runHeadlessLogin, isNativeCodingTemplate, rebindNativeCodingTemplate, type HeadlessLoginResult,
  type ProviderConnectKind } from '#adapters/index.js';
import { nativeCliHeadlessDefinitionSchema, nativeCliWorkerBindingSchema, type NativeCliHeadlessDefinition } from '#capabilities/index.js';
import { configuredBubblewrap } from '#composition/core/model-invocation/index.js';
import { assertGlobalConfigEnvironment, globalConfigOptions, headlessDiagnostic, refuseHeadlessDiagnostic, ErrorRegistry, inspectNativeStateCustody, normalizeGlobalScopePlatform, prepareProductDirectory, productResourcePath,
  resolveGlobalScopePaths, resolveProductLayout, type ConfigLoadOptions } from '#platform/index.js';
import { withScopeAudit, type loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
type Env = NodeJS.ProcessEnv;
const stateRoot = (env: Env) => resolveGlobalScopePaths(normalizeGlobalScopePlatform(process.platform, env), env).stateDir;
const loginsLayout = (env: Env) => { const root = stateRoot(env); return resolveProductLayout({ projectRoot: root, root }); };
export const configuredHeadlessLoginRoot = (options: ConfigLoadOptions = {}) => productResourcePath(loginsLayout(options.env ?? process.env), 'headlessLogins');
/** s3c (owner 2026-10-24): the Brain's own login dir of a CLI family under the global state root (layout `headlessLogins`, 0700, never backed up). */
async function ownedLoginDir(family: string, env: Env): Promise<string> {
  await assertGlobalConfigEnvironment(env, { create: true }); // the folder exists and has its identity before a card names a directory in it
  const resource = await prepareProductDirectory(loginsLayout(env), 'headlessLogins').catch(() => refuseHeadlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', { check: 'managed-login-dir' }));
  await assertGlobalConfigEnvironment(env);
  return headlessOwnedLoginDir(family, resource);
}
/** PV 2a: why a CLI subscription cannot run on this host before anything is chosen (the same typed refusal connect and login give), or null. */
export async function headlessIsolationRefusal(options: ConfigLoadOptions = {}): Promise<Error | null> {
  const capability = process.platform === 'linux' ? await configuredBubblewrap(options)().catch(() => null) : null;
  return capability?.status === 'available' && capability.launcher ? null
    : capability?.status === 'restricted' ? headlessDiagnostic('HEADLESS_ISOLATION_UNAVAILABLE', { check: 'user-namespace' })
      : headlessDiagnostic('HEADLESS_ISOLATION_UNAVAILABLE', { check: 'launcher', reason: process.platform === 'linux' ? 'unverified' : 'platform' });
}
// Preparation runs after the person check, once per model. Consent remains specific to each authored layer.
export function headlessConnectPorts(command: ModelConnectCommand, options: ConfigLoadOptions,
  ledger: (access: 'read' | 'write') => ReturnType<typeof loadConfiguredScopeContext>, consentAt: () => Promise<number>) {
  const env = options.env ?? process.env;
  let seed: ReturnType<typeof readProviderConnectSeed> | undefined;
  const seedTarget = async (kind: ProviderConnectKind, nativeId: string) => {
    const { providers } = await (seed ??= readProviderConnectSeed(kind.connect!.seed!));
    const model = providers.flatMap(provider => provider.models).find(row => row.nativeId === nativeId);
    const protocol = model?.protocols.find(row => row.family === kind.connect!.protocolFamily);
    if (!protocol || !model?.minCliVersion) throw new ModelConnectError('MODEL_CONNECT_MODEL_UNKNOWN');
    const stateDir = join(stateRoot(env), 'headless', createHash('sha256').update(JSON.stringify([kind.id, command.scopeId, nativeId])).digest('hex').slice(0, 16));
    return { protocol, minCliVersion: model.minCliVersion, stateDir, providers };
  };
  const prepared = new Map<string, ReturnType<typeof prepare>>();
  async function prepare({ protocol, minCliVersion, stateDir }: Awaited<ReturnType<typeof seedTarget>>) {
    const owned = await ownedLoginDir(protocol.family, env);
    const base = await prepareHeadlessConnection({ protocol, minCliVersion, stateDir, ...command.cli, ownedConfigDir: owned,
      env, now: Date.now, isolation: configuredBubblewrap(options) });
    return { protocol, owned, base };
  }
  const source = ({ installationId, config, principal }: Awaited<ReturnType<typeof ledger>>) => ({
    schemaVersion: 1 as const, installationId: installationId!, companyId: config.company.id, scopeId: command.scopeId,
    principal: { issuer: principal.issuer, subject: principal.subject },
  });
  const shape = async (definition: Parameters<typeof headlessConnectionAdapter>[0], protocol: Parameters<typeof headlessConnectionAdapter>[1], owned: string | null) => {
    const adapter = headlessConnectionAdapter(definition, protocol), custody = await inspectNativeStateCustody(definition, env);
    return { ...adapter, cli: { configDir: definition.configDir, owned: definition.configDir === owned, delegate: definition.delegatedUse?.classes ?? [],
      ...(custody === 'outside-installation' ? { governedUse: 'outside-installation' as const } : {}) } };
  };
  const bindings = new Map<string, { binding: ReturnType<typeof headlessCapacityBinding>; slots: number; family: string; definition: NativeCliHeadlessDefinition }>();
  return {
    async observe(kind: ProviderConnectKind, nativeId: string, profile: ModelInvocationProfile) {
      const { cli } = command, existing = profile.adapter.definition, parsed = nativeCliHeadlessDefinitionSchema.safeParse(existing);
      if (!parsed.success || !cli?.executable || !cli.configDir) return null;
      const definition = parsed.data, context = await ledger('read');
      if (!context.installationId || !context.projectId || context.identity.installation.pendingWrite || !isDeepStrictEqual(definition.sourceBinding, source(context))) return null;
      const { protocol, minCliVersion, stateDir } = await seedTarget(kind, nativeId);
      if (cli.executable !== definition.executable || cli.configDir !== definition.configDir || definition.ownerUid !== context.ownerUid
        || definition.stateDir !== stateDir || definition.minCliVersion !== minCliVersion || await realpath(cli.configDir).catch(() => null) !== definition.configDir
        || !await readHeadlessSealedVersion(definition, protocol.family)) return null;
      const login = await lstat(definition.configDir).catch(() => null);
      if (!login?.isDirectory() || login.uid !== definition.ownerUid) return null;
      const consent = prepareSubscriptionConsent(existing, command.delegate, context.principal, Date.now());
      if (!isDeepStrictEqual(consent, definition.delegatedUse)) return null;
      const agent = nativeCliAgent(protocol.family);
      if (!agent) return null;
      const owned = await realpath(join(configuredHeadlessLoginRoot(options), agent.id)).catch(() => null);
      const adapter = await shape(definition, protocol, owned);
      const db = await context.path().then(path => openSqliteLedgerReadOnly(path, context.config.storage.sqlite)).catch(() => null);
      if (!db) return null;
      try {
        const held = invocationCapacityResource(db, profile);
        return held?.capacity.executionSlots === adapter.maxInFlight && held.capacity.inFlightSlots === adapter.maxInFlight ? adapter : null;
      } catch { return null; } finally { db.close(); }
    },
    async commit(beforeWrite?: () => Promise<void>) {
      const context = await ledger('write'), db = openSqliteLedger(await context.path(), context.config.storage.sqlite, 'forbid');
      try {
        for (const { binding, slots, family, definition } of bindings.values()) {
          await beforeWrite?.();
          const { resourceKey } = bindCapacityResource(db, binding, { executionSlots: slots, inFlightSlots: slots });
          const { configDir, stateDir } = definition;
          const policy = workerLogin({ configDir, stateDir, family, resourceKey, ledger: db.location()! }, true);
          if (policy?.state === 'conflict') throw headlessDiagnostic('HEADLESS_LOGIN_BUSY', { holder: 'ledger-conflict' });
          if (policy) await auditLogin(policy.path, resourceKey, command.scopeId, context, work => withScopeAudit(context, work));
        }
      } finally { db.close(); }
    },
    async adapter(kind: ProviderConnectKind, value: Readonly<{ nativeId: string; existing?: Record<string, unknown> | null }>): Promise<ConnectedAdapter> {
      const observed = await ledger('read');
      const context = observed.installationId ? observed : await ledger('write');
      if (!context.installationId) throw ErrorRegistry.createError('NATIVE_AGENT_RECONNECT_REQUIRED');
      const target = await seedTarget(kind, value.nativeId), sourceBinding = source(context);
      const existing = [value.existing, ...configuredInvocationProfiles(context.config).filter(({ scopeId, reference }) =>
        scopeId === command.scopeId && target.providers.some(provider => provider.id === reference.providerId && provider.version === reference.providerVersion
          && provider.models.some(model => model.nativeId === value.nativeId && model.id === reference.modelId && model.version === reference.modelVersion)))
        .map(profile => profile.adapter.definition)];
      const foreign = existing.map(definition => {
        if (definition?.['sourceBinding'] === undefined) return null;
        const parsed = nativeCliHeadlessDefinitionSchema.safeParse(definition);
        if (!parsed.success) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_DENIED', { params: { reason: 'source-binding-unverified' } });
        return isDeepStrictEqual(parsed.data.sourceBinding, sourceBinding) ? null : parsed.data.sourceBinding;
      }).find(binding => binding !== null);
      // Walk B2 (R2): the refusal names the project whose sign-in this one uses (its connection is managed there).
      if (foreign !== undefined) {
        const sourceScope = (foreign as { scopeId?: unknown } | null)?.scopeId;
        throw ErrorRegistry.createError('PROJECT_ATTACHMENT_DENIED', typeof sourceScope === 'string' && sourceScope !== command.scopeId
          ? { params: { source: sourceScope, scope: command.scopeId, connection: command.connection } } : {});
      }
      let preparation = prepared.get(value.nativeId);
      if (!preparation) { preparation = prepare(target); prepared.set(value.nativeId, preparation); }
      const { base, protocol, owned } = await preparation, consent = await timedSubscriptionConsent(value.existing as never,
        command.delegate ?? (existing.some(Boolean) ? undefined : DEFAULT_DELEGATED_CLASSES), context.principal, consentAt); // a first connect takes the owner default
      const definition = { ...base, delegatedUse: consent, sourceBinding }, adapter = await shape(definition, protocol, owned);
      bindings.set(value.nativeId, { binding: headlessCapacityBinding(definition), slots: adapter.maxInFlight, family: protocol.family, definition });
      return adapter;
    },
  };
}
/** PV 3: the person check and the kind check of `models login`, then the Brain's own login dir, so the `/provider` window can show it before anything
 * starts. `show`: a missing dir is only named; the sign-in the person then chooses creates it (0700). */
export async function headlessLoginDir(connection: string, options: ConfigLoadOptions, witness: AuthorityWitness, use: 'create' | 'show' = 'create') {
  options = await globalConfigOptions(options);
  await assertAuthorityWitness('models.login', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), witness);
  const kind = PROVIDER_CONNECT_REGISTRY.kinds.find(item => item.id === connection)
    ?? PROVIDER_CONNECT_REGISTRY.kinds.find(item => item.connect?.personOnly && item.connect.protocolFamily && nativeCliAgent(item.connect.protocolFamily)?.id === connection), family = kind?.connect?.personOnly ? kind.connect.protocolFamily : undefined;
  if (!kind?.available || !family) throw ErrorRegistry.createError('MODEL_CONNECT_NOT_CONNECTABLE');
  const planned = use === 'show' ? join(configuredHeadlessLoginRoot(options), nativeCliAgent(family)?.id ?? family) : null;
  const missing = planned !== null && await lstat(planned).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
  return { family, ...(kind.id === connection ? {} : { canonical: kind.id }), owned: missing ? planned! : await ownedLoginDir(family, options.env ?? process.env) };
}
/** The program `models login` would start for this connection, looked up as the sign-in does (no spawn): its name, and why it cannot be used now. */
export async function headlessLoginProgram(connection: string, options: ConfigLoadOptions): Promise<Readonly<{ name: string; problem: Error | null }>> {
  const family = PROVIDER_CONNECT_REGISTRY.kinds.find(item => item.id === connection)?.connect?.protocolFamily, entry = family ? nativeCliHeadless(family) : null;
  if (!entry) throw ErrorRegistry.createError('MODEL_CONNECT_NOT_CONNECTABLE');
  const problem = await headlessExecutable(entry, { env: (await globalConfigOptions(options)).env ?? process.env }).then(() => null, (error: unknown) => error as Error);
  return { name: entry.command.executable, problem };
}
/** The doctor's Brain-login rows (no spawn, nothing created): s3c each connection says whether it uses the Brain's own login dir. */
export async function readConfiguredHeadlessLogins(section: unknown, scopeId: string, options: ConfigLoadOptions = {}) {
  const root = await realpath(configuredHeadlessLoginRoot(options)).catch(() => null);
  return readHeadlessLogins(section, scopeId, root, async (definition, family) => {
    const custody = await inspectNativeStateCustody(definition, options.env);
    const connection = family && PROVIDER_CONNECT_REGISTRY.kinds.find(kind => kind.connect?.protocolFamily === family)?.id;
    return { ...(custody === 'outside-installation' ? { governedUse: custody } : {}), ...(connection ? { connection } : {}) };
  });
}
export type HeadlessLoginCommand = Readonly<{ connection: string; configDir?: string | undefined; executable?: string | undefined; sso?: boolean | undefined; loginMethod?: string | undefined }>;
/**
 * s3c `deckent models login`: the person signs the Brain's login dir in with the CLI's own sign-in in their terminal. A person's terminal act: an
 * MCP actor, or a caller without the local interactive-terminal witness, is refused before anything is created or started. `confirm` shows the
 * exact dir first (the person's card); false = nothing runs. The kind must be a person-only CLI kind with a headless step (registry data).
 */
export async function loginConfiguredHeadless(command: HeadlessLoginCommand, options: ConfigLoadOptions, confirm: (dir: Readonly<{ configDir: string; owned: boolean }>) => Promise<boolean>,
  witness: AuthorityWitness = { attest: () => attestLocalInteractiveTerminal() }, onWait?: (active: number) => void): Promise<(HeadlessLoginResult & { connection?: string }) | null> {
  // Selected once, before the card: the folder the card names is the one the sign-in program gets (`runHeadlessLogin` looks again right before it starts).
  options = await globalConfigOptions(options);
  const { family, owned, canonical } = await headlessLoginDir(command.connection, options, witness), env = options.env ?? process.env;
  if (command.configDir !== undefined && !isAbsolute(command.configDir))
    refuseHeadlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', { check: 'config-dir', reason: 'relative-path' });
  const configDir = command.configDir === undefined ? owned : await realpath(command.configDir)
    .catch(() => refuseHeadlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', { check: 'config-dir', reason: 'unresolved' }));
  if (!await confirm({ configDir, owned: configDir === owned })) return null;
  // Deckent's own state for this sign-in sits beside the connections' (the same per-login-dir lock), never in the login dir.
  const stateDir = join(stateRoot(env), 'headless', `login-${createHash('sha256').update(configDir).digest('hex').slice(0, 16)}`);
  const result = await runHeadlessLogin({ onWait, family, stateDir, configDir, owned: configDir === owned, executable: command.executable, sso: command.sso === true, loginMethod: command.loginMethod, env, now: Date.now, isolation: configuredBubblewrap(options) });
  return canonical ? { ...result, connection: canonical } : result;
}
/** The profile fields a consent change may move: the consent itself, the version (exactly +1, checked by the caller) and the response limit every
 * connect narrows again from the installation's result frames (only narrower, checked by the caller). Everything else must be equal. */
const consentBasis = (profile: ModelInvocationProfile, definition: NativeCliHeadlessDefinition) => ({ ...profile, version: 0, limits: { ...profile.limits, responseMaxBytes: 0 },
  adapter: { ...profile.adapter, definition: { ...definition, delegatedUse: null } } });
/**
 * Owner 2026-12-06 (kept after REVISE 3999): the admission registry this connect's profile write also publishes, or null. A coding-template kind
 * moves only when its binding names exactly a profile this write changes in its consent alone (same scope, login, catalog binding and fields);
 * the template keeps its limits, invocation and dependency layout, and the kind keeps its own fields (`workspaceDelivery`). `document` is the
 * layer the profiles are written to; the caller publishes both with that layer's digest, so a concurrent change refuses the whole write.
 */
export function consentBindingRegistry(document: Readonly<Record<string, unknown>>, nextProfiles: unknown, scopeId: string): ExecutionRegistry | null {
  const registry = executionRegistrySchema.safeParse((document['admission'] as { registry?: unknown } | undefined)?.registry);
  if (!registry.success) return null;
  const before = configuredInvocationProfiles(document as never), moved = new Map<string, Readonly<{ profile: ModelInvocationProfile; old: NativeCliHeadlessDefinition; next: NativeCliHeadlessDefinition }>>();
  for (const profile of configuredInvocationProfiles({ provider_invocation_profiles: nextProfiles } as never)) {
    // A profile is the pair (scope, id): the old row is the same pair, never the first row with that id.
    const old = before.find(row => row.id === profile.id && row.scopeId === profile.scopeId), was = old && nativeCliHeadlessDefinitionSchema.safeParse(old.adapter.definition).data;
    const is = nativeCliHeadlessDefinitionSchema.safeParse(profile.adapter.definition).data;
    if (!old || !was || !is || profile.scopeId !== scopeId || old.scopeId !== scopeId || isDeepStrictEqual(was.delegatedUse, is.delegatedUse)
      || profile.version !== old.version + 1 || profile.limits.responseMaxBytes > old.limits.responseMaxBytes
      || !isDeepStrictEqual(consentBasis(old, was), consentBasis(profile, is))) continue;
    moved.set(modelInvocationProfileDigest(old), { profile, old: was, next: is });
  }
  if (!moved.size) return null;
  const profiles = [...registry.data.profiles];
  let changed = false;
  const kinds = registry.data.kinds.map(kind => {
    const template = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const binding = template && isNativeCodingTemplate(template) ? nativeCliWorkerBindingSchema.safeParse(template.parameters['worker']).data : undefined;
    const target = binding && moved.get(binding.profileDigest);
    if (!template || !binding || !target || target.profile.protocol.family !== binding.protocolFamily || !isDeepStrictEqual(binding.definition, target.old)) return kind;
    const rebound = rebindNativeCodingTemplate(template, { ...binding, profileDigest: modelInvocationProfileDigest(target.profile), definition: target.next });
    // The same conflict guard as the template writer: an existing id/version with other content refuses the whole write (neither change is published).
    const existing = profiles.find(row => row.id === rebound.id && row.version === rebound.version);
    if (existing && JSON.stringify(existing) !== JSON.stringify(rebound)) throw ErrorRegistry.createError('CODING_TEMPLATE_KIND_CONFLICT');
    if (!existing) profiles.push(rebound);
    changed = true;
    return { ...kind, profile: { id: rebound.id, version: rebound.version } };
  });
  if (!changed) return null;
  const next = { ...registry.data, profiles, kinds };
  return executionRegistrySchema.parse({ ...next, revision: `coding-template-${createHash('sha256').update(JSON.stringify(next)).digest('hex')}` });
}
