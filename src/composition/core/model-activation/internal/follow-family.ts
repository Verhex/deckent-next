import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { AUDIT_EVENT_SCHEMA_VERSION, ModelCatalogError, verifiedPrincipalSchema, WORK_CLASS_WORKER_ROLE } from '#domain/index.js';
import { assessFamilyWorker, composeModelRolePolicy, configuredInvocationProfiles, familyCandidates, followedWorker,
  ModelCatalogApplication, familyPermission, familyOwner, familyConsent, modelInvocationProfileDigest, verifiedPrincipal, verifyCatalogActivationChange,
  workerRoleKeys, type FamilyConnection, type FamilyCreditReader, type FamilyFollowStatus, type ModelCatalogChannelView } from '#engine/index.js';
import { invocationCapacityResource, isNativeCliHeadlessAdapter, nativeCliAgent, nativeCliHeadlessDefinitionSchema,
  openSqliteLedgerReadOnly, openSqliteModelCatalogReader, openSqliteModelCatalogStore, PROVIDER_CONNECT_KINDS, readHeadlessCredits, readHeadlessSealedVersion } from '#adapters/index.js';
import { execJsonTransportKind } from '#capabilities/index.js';
import { inspectNativeStateCustody, loadConfig, withBackgroundWrites, type ConfigLoadOptions } from '#platform/index.js';
import { configuredBubblewrap } from '#composition/core/model-invocation/index.js';
import { inspectConfiguredModelUse } from '#composition/core/model-use/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { configuredDeclarations } from './admit.js';
import { activationAuthority } from './activation-authority.js';
import { activationReceiptOptions } from './catalog-evidence.js';
import { catalogApplication } from './catalog.js';

type Context = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
type Channel = Extract<ModelCatalogChannelView, { access: 'allowed' }>;
type Entry = Channel['models'][number];
type Diagnostic = (event: { code: string; diagnosticId: string; detail: string }) => void | Promise<void>;
type Notice = (event: { scopeId: string; channelId: string; modelId: string; previous: string }) => void | Promise<void>;
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const conflict = (): never => { throw new ModelCatalogError('MODEL_CATALOG_REVISION_CONFLICT'); };

function follower(context: Context, scopeId: string) {
  const { principal } = context;
  if (!familyOwner(principal, scopeId) || !context.projectId || !context.installationId) return conflict();
  const issuer = principal.issuer + '/family-follow', subject = principal.subject;
  return verifiedPrincipalSchema.parse({ id: subject + '@' + issuer, issuer, subject, assurance: 'workload-verified', scopeIds: [scopeId] });
}

async function connection(context: Context, options: ConfigLoadOptions, scopeId: string, channel: Channel, entry: Entry): Promise<FamilyConnection | null> {
  const { config, principal } = context;
  const kind = PROVIDER_CONNECT_KINDS.find(row => row.available && row.billing === 'subscription' && row.connect?.seed === channel.channelId);
  const family = kind?.connect?.protocolFamily, agent = family && nativeCliAgent(family);
  if (!family || !agent || agent.id !== channel.channel.cli || !('protocolFamily' in channel.channel) || channel.channel.protocolFamily !== family) return null;
  const matches = configuredInvocationProfiles(config).filter(p => p.scopeId === scopeId && p.reference.providerId === channel.channelId
    && p.reference.providerVersion === channel.providerVersion && p.reference.modelId === entry.model.id && p.reference.modelVersion === entry.model.version);
  const profile = matches[0];
  if (matches.length !== 1 || !profile || profile.schemaVersion !== 2 || profile.billingAxis !== 'subscription'
    || !isNativeCliHeadlessAdapter(profile.adapter) || profile.protocol.family !== family) return null;
  const definition = nativeCliHeadlessDefinitionSchema.parse(profile.adapter.definition);
  if (!familyConsent(principal, definition.delegatedUse) || await inspectNativeStateCustody(definition, options.env) !== 'inside-installation') return null;
  // The existing source check binds installation, company, owner, scope, profile digest and invocation authority.
  await inspectConfiguredModelUse(config.projectRoot, profile, principal, options);
  const declared = (await configuredDeclarations(context))?.providers.find(provider => provider.id === channel.channelId && provider.version === channel.providerVersion);
  if (!declared?.models.some(model => model.id === entry.model.id && model.version === entry.model.version && model.nativeId === entry.modelId)) return null;
  const dir = await lstat(definition.configDir);
  if (!dir.isDirectory() || dir.uid !== context.ownerUid || await realpath(definition.configDir) !== definition.configDir) return null;
  const db = await openSqliteLedgerReadOnly(await context.path(), config.storage.sqlite);
  let resourceKey;
  try { resourceKey = invocationCapacityResource(db, profile)?.resourceKey; } finally { db.close(); }
  if (!resourceKey) return null;
  return { resourceKey, executable: definition.executable, reference: profile.reference, digest: modelInvocationProfileDigest(profile),
    version: await readHeadlessSealedVersion(definition, family), checkCredits: agent.agent.transport.kind === execJsonTransportKind };
}

async function workerRoles(context: Context, scopeId: string) {
  const reader = await openSqliteModelCatalogReader(await context.path(), activationReceiptOptions(context));
  try { return await workerRoleKeys(composeModelRolePolicy(context.config['model_roles']), WORK_CLASS_WORKER_ROLE, scopeId, reader, Date.now()); }
  finally { reader.close(); }
}
function permission(context: Context, scopeId: string, channelId: string, modelId: string) {
  return familyPermission(context.document, follower(context, scopeId), scopeId, channelId, modelId);
}
async function assess(context: Context, options: ConfigLoadOptions, scopeId: string, channel: Channel,
  pair: ReturnType<typeof familyCandidates>[number], signal: AbortSignal, credits?: FamilyCreditReader) {
  return assessFamilyWorker(scopeId, channel, pair, { roles: await workerRoles(context, scopeId), signal, credits,
    authorize: async modelId => permission(context, scopeId, channel.channelId, modelId).verdict.decision === 'allow',
    connection: entry => {
      const pending = connection(context, options, scopeId, channel, entry);
      // The service supplies a reader and records failures. A panel read only projects the hold.
      return credits ? pending : pending.catch(() => null);
    } });
}

/** Read projection only. No service command, credit query or process is exposed to the caller. */
export async function familyStatuses(context: Context, scopeId: string, options: ConfigLoadOptions, channel: Channel) {
  const statuses = new Map<string, FamilyFollowStatus>();
  if (channel.channel.kind !== 'native-cli' || channel.activation?.state !== 'active') return statuses;
  const reader = await openSqliteModelCatalogReader(await context.path(), activationReceiptOptions(context));
  try {
    for (const row of channel.models) if (await followedWorker(reader, scopeId, channel.channelId, row)) statuses.set(row.modelId, 'opened');
  } finally { reader.close(); }
  if (context.config.models.headless.autoActivateFamilyUpdates && familyOwner(context.principal, scopeId)) {
    for (const pair of familyCandidates(channel, Date.now())) {
      const plan = await assess(context, options, scopeId, channel, pair, new AbortController().signal);
      statuses.set(pair.entry.modelId, plan.status);
    }
  }
  return statuses;
}

async function follow(context: Context, options: ConfigLoadOptions, scopeId: string, channel: Channel,
  pair: ReturnType<typeof familyCandidates>[number], signal: AbortSignal, notice?: Notice, credits?: FamilyCreditReader) {
  // Only the service supplies a live reader. Resolve the exact profile already checked by connection in this snapshot.
  const read: FamilyCreditReader = credits ?? (async (login, cancel) => {
    const profile = configuredInvocationProfiles(context.config).find(row => row.scopeId === login.scopeId
      && isDeepStrictEqual(row.reference, login.reference));
    if (!profile || profile.schemaVersion !== 2 || !isNativeCliHeadlessAdapter(profile.adapter)) return null;
    return readHeadlessCredits(nativeCliHeadlessDefinitionSchema.parse(profile.adapter.definition), profile.protocol.family,
      configuredBubblewrap(options), cancel);
  });
  const plan = await assess(context, options, scopeId, channel, pair, signal, read);
  if (!('command' in plan) || signal.aborted) return;
  const { command, guard } = plan, { channelId, modelId, commandId } = command;
  const { principal, resource, verdict } = permission(context, scopeId, channelId, modelId);
  if (verdict.decision !== 'allow' || !verdict.ruleId) return;
  const root = context.config.projectRoot, authority = activationAuthority(root, scopeId, options, context);
  const check = async (fresh: Context) => {
    signal.throwIfAborted();
    if (!fresh.config.models.headless.autoActivateFamilyUpdates || !isDeepStrictEqual(fresh.document, context.document)
      || !isDeepStrictEqual(fresh.config['model_roles'], context.config['model_roles'])
      || !isDeepStrictEqual(await workerRoles(fresh, scopeId), plan.roles)
      || !isDeepStrictEqual(await connection(fresh, options, scopeId, channel, pair.entry), plan.current)
      || !isDeepStrictEqual(await connection(fresh, options, scopeId, channel, pair.previous), plan.prior)) conflict();
  };
  const recheck = async (access: 'read' | 'write') => {
    const fresh = authority.bound(await loadConfiguredScopeContext(root, scopeId, options, access, undefined, undefined, 'require'));
    await check(fresh);
    signal.throwIfAborted();
    return fresh;
  };
  const app = new ModelCatalogApplication(verifiedPrincipal(principal), {
    async authorize(action, scope, target, actor, level) {
      if (action !== 'activate' || level !== 'scope' || scope !== scopeId || target.channelId !== channelId || target.modelId !== modelId
        || !isDeepStrictEqual(actor, principal)) return conflict();
      return { revision: verdict.revision, ruleId: verdict.ruleId! };
    },
  }, async () => {
    const writable = await recheck('write');
    const { id, issuer, subject } = principal, basisDigest = digest([guard, plan.current, plan.prior, verdict]);
    const policyDigest = digest(writable.document), inputDigest = digest(command);
    const eventId = 'family-follow-' + digest([inputDigest, basisDigest, policyDigest]);
    await withScopeAudit(writable, audit => {
      const kept = audit.load(scopeId, eventId)?.event.subject;
      if (kept) {
        if (kept.kind !== 'authority-decision' || kept.action !== 'follow-family' || kept.inputDigest !== inputDigest
          || kept.basisDigest !== basisDigest || kept.policyDigest !== policyDigest) conflict();
        return;
      }
      audit.record({ schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId, scopeId, principal: { issuer, subject }, atMs: Date.now(),
        policyRevision: verdict.revision, subject: { kind: 'authority-decision', schemaVersion: 1, action: 'follow-family', resource, verdict,
          envelope: { schemaVersion: 1, commandId, scopeId, principalRef: { id, issuer, subject }, expectedRevision: 0, idempotencyKeyHash: digest(commandId) },
          inputDigest, basisDigest, policyDigest } });
    });
    const store = await openSqliteModelCatalogStore(await writable.path(), writable.config.storage.sqlite, 'forbid');
    return { close: () => store.close(), async apply(admission) {
      await recheck('read');
      return store.apply({ ...admission, familyBasis: guard });
    } };
  }, Date.now);
  const result = await app.apply(command);
  verifyCatalogActivationChange(result.receipt, command);
  if (!result.replayed) await notice?.({ scopeId, channelId, modelId, previous: guard.previous });
}

/** Service composition only. The scheduler supplies a scope, never a model or a caller-selected credential. */
export async function followConfiguredFamilies(root: string, scopeId: string, input: ConfigLoadOptions, signal: AbortSignal, notice?: Notice, credits?: FamilyCreditReader, diagnostic?: Diagnostic) {
  const options = { ...input, force: true, heal: false, requireValidGlobal: true, signal };
  let reported = false;
  if (signal.aborted) return;
  const context = await loadConfiguredScopeContext(root, scopeId, options, 'read');
  if (!familyOwner(context.principal, scopeId) || !context.config.models.headless.autoActivateFamilyUpdates) return;
  const view = await catalogApplication(context).inspect({ schemaVersion: 1, scopeId });
  for (const channel of view.channels) {
    if (channel.access !== 'allowed') continue;
    for (const pair of familyCandidates(channel, Date.now())) {
      if (signal.aborted) return;
      try { await follow(context, options, scopeId, channel, pair, signal, notice, credits); }
      catch (error) {
        // At most one code per scope and sweep. Never copy a message, path, profile or provider output.
        if (signal.aborted || reported || !diagnostic) continue;
        reported = true;
        const code = error instanceof ModelCatalogError ? error.code : 'QUERY_UNEXPECTED_FAILURE';
        try { await diagnostic({ code, diagnosticId: randomUUID(), detail: 'follow-family' }); }
        catch { /* A failed diagnostic sink must not stop the sweep. */ }
      }
    }
  }
}

export async function startFamilyFollow(root: string, scopes: readonly string[], options: ConfigLoadOptions, intervalMs: number, signal: AbortSignal, notice?: Notice, diagnostic?: Diagnostic) {
  while (!signal.aborted) {
    const enabled = await loadConfig(root, { ...options, force: true, heal: false, signal })
      .then(config => config.models.headless.autoActivateFamilyUpdates, () => false);
    if (enabled) for (const scope of scopes) {
      if (signal.aborted) return;
      await withBackgroundWrites(root, () => followConfiguredFamilies(root, scope, options, signal, notice, undefined, diagnostic)).catch(() => undefined);
    }
    if (!intervalMs || signal.aborted) return;
    try { await wait(intervalMs, undefined, { signal }); } catch { return; }
  }
}
