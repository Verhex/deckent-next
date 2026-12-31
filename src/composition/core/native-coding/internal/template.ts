import { createNativeCodingTemplate, rebindNativeCodingTemplate, detectCodingFacts, detectNativeCliVersion, nativeCliAgent, openSqliteInventoryReader, openSqliteLedger, ensureLoginCapacityResource, loginCapacityFirstUse, headlessCapacityBinding, readHeadlessSealedVersion, nativeDockerCredential } from '#adapters/index.js';
import { personWitness } from '#composition/core/scoped-request/index.js';
import { approveVerificationInput, configureNativeTemplate, initializeNativeRegistry, addNativeProfile, resolveNativeTemplateConnection, configuredInvocationProfiles, modelInvocationProfileDigest, type NativeTemplatePorts, type CodingTemplateResult } from '#engine/index.js';
import { nativeCliHeadlessDefinitionSchema, nativeCliWorkerBindingSchema } from '#capabilities/index.js';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID } from '#domain/index.js';
import { createHash, randomUUID } from 'node:crypto';
import { connectConfiguredModel } from '#composition/core/model-connect/index.js';
import { flagWords, isCodedError, ErrorRegistry, globalConfigOptions, loadConfig, type Locale, type ConfigLoadOptions } from '#platform/index.js';
import { configPersonWitness, createConfiguredConfigApplication, resolveConfiguredConfigPrincipal, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { modelUseReadPorts } from '#composition/core/model-use/index.js';
type Dependencies = { readonly beforeWrite?: () => void | Promise<void>; readonly detect?: NativeTemplatePorts['detect']; readonly witness?: { attest(): Promise<boolean> };
  readonly git?: NativeTemplatePorts['git'] };
/** A preview's stand-in key for a login resource the apply will bind (UUID-shaped, stable per login); the apply records the bound key. */
const firstUseKey = (id: string) => { const h = createHash('sha256').update(`first-use\0${id}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
function ports(root: string, options: ConfigLoadOptions, dependencies: Dependencies): NativeTemplatePorts {
  return { snapshot: () => snapshotConfiguredConfig(root, { ...options, heal: false }),
    principal: scope => resolveConfiguredConfigPrincipal(root, scope, options),
    writer: guard => createConfiguredConfigApplication(root, options, guard), template: createNativeCodingTemplate, rebind: rebindNativeCodingTemplate,
    // B2/R1: an attached project's ledger holds no login resource yet; chat's first-use rule decides (one adapter helper): a preview only
    // checks it, the person-witnessed apply binds it before the template records its key. Otherwise the refusal stays a reconnect.
    connection: (snapshot, id, provider, bind) => resolveNativeTemplateConnection(root, snapshot.effective, id, provider, modelUseReadPorts(options), nativeCliAgent, async (context, definition, profile) => {
      if (bind) {
        const db = openSqliteLedger(await context.path(), context.config.storage.sqlite, 'forbid');
        try { return ensureLoginCapacityResource(db, profile); } finally { db.close(); }
      }
      const reader = await openSqliteInventoryReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs });
      try { return await reader.findCapacityResource(headlessCapacityBinding(definition)) ?? (loginCapacityFirstUse(profile) ? { resourceKey: firstUseKey(headlessCapacityBinding(definition).id) } : null); }
      finally { reader.close(); }
    }), observed: worker => readHeadlessSealedVersion(worker.definition, worker.protocolFamily), git: dependencies.git ?? (async () => (await detectCodingFacts({ root, env: options.env ?? process.env })).gitPath), detect: dependencies.detect ?? detectNativeCliVersion, witness: configPersonWitness(dependencies.witness),
    ...(dependencies.beforeWrite ? { beforeWrite: dependencies.beforeWrite } : {}) };
}
/** Owner 2026-11-08: a Docker request for a CLI without a Docker subscription path names that reason, not a missing toolchain pin. */
const prohibited = (input: unknown) => { const request = input as { provider?: unknown; connection?: unknown } | null;
  try { return typeof request?.provider === 'string' && request.connection === undefined && nativeDockerCredential(request.provider as Parameters<typeof nativeDockerCredential>[0]) === 'prohibited'; } catch { return false; } };
/** One selected model's own outcome: on now (`written`), already on (`present`), waiting for its approval (its id and the exact connect that continues
 * it: the same request and command id, so the same approval applies), stopped by the worker gate (`blocked`) or `failed` with its typed code. */
type WorkerActivationTarget = Readonly<{ reference: string; status: 'written' | 'present' | 'approval-pending' | 'blocked' | 'failed' | 'source'; code?: string; approvalId?: string;
  continuation?: readonly string[]; source?: string }>;
/** `written`/`present` only when every target is on; otherwise the first non-done target's state. `results`: every target, so none is hidden. */
type WorkerActivation = Readonly<{ status: WorkerActivationTarget['status']; written: number; targets: number; results: readonly WorkerActivationTarget[]; code?: string }>;
const loginOf = (value: unknown) => { const parsed = nativeCliHeadlessDefinitionSchema.safeParse(value);
  return parsed.success ? JSON.stringify([parsed.data.ownerUid, parsed.data.configDir, parsed.data.executable]) : null; };
/**
 * Owner 2026-12-06 (activation): a work kind bound to a connection also turns that login's connected models on for workers, in the same
 * person-witnessed apply. The existing governed connect does it (worker image/pin gate, `workerNeeded`, `applyWorker`), once per model connected on
 * the same login in the bound connection's own scope only (the scope the card verified: native adapter, protocol and login as the worker binding), with
 * no `delegate` (consent unchanged). Every target reaches its own result. The registry write stands whatever happens here: the result names each
 * target's real outcome and readiness the repair.
 */
async function activateBoundWorker<T extends CodingTemplateResult>(root: string, result: T, options: ConfigLoadOptions): Promise<T & Readonly<{ workerActivation?: WorkerActivation }>> {
  const binding = result.status === 'applied' && !result.classOnly ? nativeCliWorkerBindingSchema.safeParse(result.profile.parameters['worker']).data : undefined;
  if (!binding) return result;
  const results: WorkerActivationTarget[] = [];
  const outcome = (code?: string): WorkerActivation => {
    const open = results.find(row => row.status !== 'written' && row.status !== 'present'), written = results.filter(row => row.status === 'written').length;
    return { status: code ? 'failed' : open?.status ?? (written ? 'written' : 'present'), written, targets: results.length, results, ...(code ? { code } : {}) };
  };
  let profiles, bound, login;
  try {
    const config = await loadConfig(root, { ...options, force: true } as ConfigLoadOptions);
    profiles = configuredInvocationProfiles(config); bound = profiles.find(profile => modelInvocationProfileDigest(profile) === binding.profileDigest); login = loginOf(binding.definition);
  } catch (error) { return { ...result, workerActivation: outcome(String((error as { code?: unknown } | null)?.code ?? 'MODEL_ACTIVATION_FAILED')) }; }
  if (!bound || !login) return { ...result, workerActivation: outcome('NATIVE_AGENT_RECONNECT_REQUIRED') };
  const scopeId = bound.scopeId, same = profiles.filter(profile => profile.scopeId === scopeId && profile.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID
    && profile.protocol.family === binding.protocolFamily && loginOf(profile.adapter.definition) === login);
  // One id per bind operation: each model's connect is derived from it, so the continuation names exactly this operation's command, and a later
  // bind of the same login and model is a new operation (never a finished earlier receipt).
  const operation = randomUUID(), reads = modelUseReadPorts(options), leasedOff: typeof same = [];
  for (const profile of same) {
    // B2: a leased (attached, v3) model is the source project's; connect here cannot change it. An active one needs nothing; inactive ones are
    // named once below with the step in the source project.
    if (profile.schemaVersion === 3) {
      const active = await reads.context(root, scopeId).then(context => reads.activation(context, scopeId, profile.reference)).catch(() => null);
      if (active?.state !== 'active') leasedOff.push(profile);
      continue;
    }
    const { providerId, providerVersion, modelId, modelVersion } = profile.reference, reference = `${providerId}@${providerVersion}/${modelId}@${modelVersion}`;
    const commandId = `bind-worker-${createHash('sha256').update(JSON.stringify([operation, profile.reference])).digest('hex')}`;
    try {
      const connected = await connectConfiguredModel(root, { schemaVersion: 1, commandId, scopeId, connection: providerId,
        endpoint: null, model: { reference: profile.reference }, cli: { executable: binding.definition.executable, configDir: binding.definition.configDir } }, options);
      results.push(connected.status === 'approval-pending' ? { reference, status: 'approval-pending', ...(connected.approval ? { approvalId: connected.approval.approvalId } : {}),
        continuation: ['deckent', 'models', 'connect', ...flagWords('--scope', scopeId), '--connection', providerId, '--reference', reference,
          '--executable', binding.definition.executable, '--config-dir', binding.definition.configDir, '--command-id', commandId] }
        : connected.worker === 'image-required' ? { reference, status: 'blocked', code: 'image-required' }
        : { reference, status: connected.worker === 'written' ? 'written' : 'present' });
    } catch (error) { results.push({ reference, status: 'failed', code: String((error as { code?: unknown } | null)?.code ?? 'MODEL_ACTIVATION_FAILED') }); }
  }
  if (leasedOff.length) {
    const source = (await reads.store(await loadConfig(root, { ...options, force: true } as ConfigLoadOptions)).registration().catch(() => null))?.source;
    if (!source) return { ...result, workerActivation: outcome('PROJECT_ATTACHMENT_UNAVAILABLE') };
    const classes = (leasedOff[0]!.adapter.definition as { delegatedUse?: { classes?: readonly string[] } }).delegatedUse?.classes ?? [];
    results.push({ reference: leasedOff.map(profile => profile.reference.modelId).join(', '), status: 'source', source: source.projectRoot,
      continuation: ['deckent', 'models', 'connect', ...flagWords('--scope', source.scopeId), '--connection', leasedOff[0]!.reference.providerId,
        '--delegate', [...new Set(['ai', ...classes])].join(',')] });
  }
  return { ...result, workerActivation: outcome() };
}
export function approveConfiguredVerificationInput(root: string, options: ConfigLoadOptions, locale: Locale, confirm: (proposal: string) => Promise<boolean>,
  initial?: Parameters<typeof approveVerificationInput>[3]) {
  return approveVerificationInput(ports(root, options, { witness: personWitness(root, options) }), locale, confirm, initial);
}
export async function configureNativeCodingTemplate(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Omit<Dependencies, 'detect'> = {}) {
  options = await globalConfigOptions(options);
  const result = await configureNativeTemplate(input, ports(root, options, dependencies)).catch((error: unknown) => {
    throw isCodedError(error, 'CODING_TEMPLATE_TOOLCHAIN_REQUIRED') && prohibited(input) ? ErrorRegistry.createError('NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE') : error; });
  return activateBoundWorker(root, result, options);
}
export async function initializeNativeCodingRegistry(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Dependencies = {}) {
  options = await globalConfigOptions(options);
  return activateBoundWorker(root, await initializeNativeRegistry(input, ports(root, options, dependencies)), options);
}
export function addNativeCodingProfile(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Dependencies = {}) {
  return addNativeProfile(input, ports(root, options, dependencies));
}
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ CodingTemplateRequest, CodingTemplateResult } from '#engine/index.js';
