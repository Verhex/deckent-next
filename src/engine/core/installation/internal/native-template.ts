import { CORE_WORK_CLASSES, REVIEW_WORK_CLASSES, NATIVE_CODING_TEMPLATE_ADAPTER_ID, mergeWorkClassRegistries, resolveTaskWorkClass, workClassRegistrySchema, NATIVE_NODE_DEPENDENCY_LAYOUT, persistedInteger, executionRegistrySchema, evaluatorDefinitionSchema, identitySchema, nativeCliIdSchema, type ExecutionRegistry, type JsonValue, type ExecutionProfileDefinition, type VerifiedPrincipal } from '#domain/index.js';
import { isCodedError, ConfigValidationError, ErrorRegistry, sha256, type DeckentConfig } from '#platform/index.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { affectedToolchainProfiles, imageToolchainProfiles, registryLayerHold } from '#engine/core/toolchain-currency/index.js';
import { assertConfigPersonWitness, workClassReview, type WorkClassReview, type ConfigSnapshot, type ConfigWriteResult, type ConfigApplication } from '#engine/core/config/index.js';
import { nativeCliWorkerBindingSchema, type NativeCliWorkerBinding } from '#capabilities/index.js';
import defaults from './initial-registry.json' with { type: 'json' };
const initialRegistryDefaults = z.strictObject({ schemaVersion: z.literal(1), ordering: z.literal('input-order'),
  evaluators: z.array(evaluatorDefinitionSchema).min(1) }).parse({ schemaVersion: defaults.schemaVersion, ordering: defaults.ordering, evaluators: defaults.evaluators });
export interface NativeTemplatePorts {
  snapshot(): Promise<ConfigSnapshot>;
  principal(scopeId: string): Promise<VerifiedPrincipal>;
  writer(guard: (snapshot: ConfigSnapshot) => void): Pick<ConfigApplication, 'set' | 'setAll'>;
  /** The Git the coding detection finds (the same fact /setup's worker-settings stage writes), or null when none is on the PATH. */
  git?(): Promise<string | null>;
  template(resources: unknown, invocation: unknown, worker?: NativeCliWorkerBinding, dependencyLayout?: typeof NATIVE_NODE_DEPENDENCY_LAYOUT.id): ExecutionProfileDefinition;
  /** B2: `bind` (a witnessed apply) binds the login's capacity resource on first use; a preview only checks that rule. */
  connection?(snapshot: ConfigSnapshot, id: string, provider: string, bind?: boolean): Promise<NativeCliWorkerBinding>; observed?(worker: NativeCliWorkerBinding): Promise<string | null>; // R8: last proved CLI
  detect(provider: string, settings: NonNullable<NonNullable<DeckentConfig['execution']>['docker']>): Promise<string>;
  beforeWrite?: () => void | Promise<void>;
  /** alpha.55.1: the person's terminal witness (`ConfigAuthorityPort.witness`): `admission` is a protected root, so an apply asks it right after
   * input validation, before any snapshot, discovery, principal or write; absent, an apply is refused (fail closed). */
  witness?: (operation: string) => Promise<void>;
  /** The same template with only its connection's binding moved (the adapter's `rebindNativeCodingTemplate`): a stale-binding repair keeps the rest. */
  rebind?(template: ExecutionProfileDefinition, worker: NativeCliWorkerBinding): ExecutionProfileDefinition;
}

const discoveryModeSchema = z.enum(['disabled', 'repository']);
/** `discovery` omitted: `coding template` keeps the mode of the admitted profiles it derives from, `init registry` takes the adapter default
 * (`disabled`, owner 2026-10-23 Q2); a connected worker requires disabled. Explicit `--discovery` selects a new template content id; bound kinds are never edited in place. */
const requestSchema = z.strictObject({ provider: nativeCliIdSchema, kind: identitySchema,
  image: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional(), connection: identitySchema.optional(), detach: z.boolean().optional(), discovery: discoveryModeSchema.optional(),
  nodeDependencies: z.literal(true).optional(), apply: z.boolean() });
const proposalDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const templateRequestSchema = requestSchema.extend({ digest: proposalDigestSchema.optional(),
  /** The registered work class a person chooses for the kind; absent = the kind's class stays as it is, also when it has none. */ workClass: identitySchema.optional() });
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type CodingTemplateRequest = z.infer<typeof templateRequestSchema>;
export type CodingTemplateResult = Readonly<{ schemaVersion: 1; status: 'preview' | 'applied' | 'unchanged' | 'current';
  profile: ExecutionRegistry['profiles'][number]; kind: ExecutionRegistry['kinds'][number]; registry: ExecutionRegistry;
  initialRegistryDigest?: string; expect: string | null; connection?: string | null; write: ConfigWriteResult | null;
  /** The Git-only `execution` a connected kind's apply also writes when the installation has none (owner 2026-12-06), as /setup does. */
  execution?: GitExecution;
  /** Applied without touching the kind's profile: only its class was written. */ classOnly?: true;
  /** The kind's registered work class after this proposal and before it (null = none). */ workClass?: KindClass;
  /** What the card says of a changed class, from the read this proposal's digest covers. */ classReview?: WorkClassReview }>;
type KindClass = Readonly<{ classId: string | null; previousClassId: string | null }>;
function refuse(code: string): never { throw ErrorRegistry.createError(code); }
/** R8b (owner D1): a connected CLI worker runs in the host sandbox: without Docker settings its template takes the adapter's default limits, no image. */
function limits(snapshot: ConfigSnapshot, worker: NativeCliWorkerBinding | undefined, image: string | undefined, missing: string) {
  const docker = snapshot.effective.execution?.docker; if (!docker) return worker ? undefined : refuse(missing);
  const { executable, ...rest } = docker; void executable; return { ...rest, imageId: image ?? rest.imageId };
}
/** The adapter's typed refusals named instead of a generic template failure: a discovery mode the CLI cannot honour, a CLI without a Docker subscription path (owner 2026-11-08). */
function discoveryRefusal(error: unknown, provider: string, fallback: string): never {
  const typed = ({ NATIVE_CODING_DISCOVERY_UNSUPPORTED: 'CODING_DISCOVERY_UNSUPPORTED', NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE: 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE' } as Record<string, string>)[isCodedError(error, 'NATIVE_CODING_DISCOVERY_UNSUPPORTED') ? error.code : isCodedError(error, 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE') ? error.code : '']; if (typed) throw ErrorRegistry.createError(typed, { params: { provider } });
  refuse(fallback);
}
type GitExecution = Readonly<{ git: Readonly<{ gitExecutable: string }> }>;
/** A connected worker needs only Git (`execution.git`); an installation without `execution` gets the detected one with the registry write. Without a
 * detectable Git nothing is written: the binding alone would be a half setup (EXECUTION_NOT_CONFIGURED, reason `git-missing`; the surface names the step). */
async function missingExecution(snapshot: ConfigSnapshot, worker: NativeCliWorkerBinding | undefined, ports: NativeTemplatePorts): Promise<GitExecution | undefined> {
  if (!worker || snapshot.effective.execution) return undefined;
  const git = await ports.git?.();
  if (!git) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED', { params: { reason: 'git-missing' } });
  return { git: { gitExecutable: git } };
}
const connectionBasis = (snapshot: ConfigSnapshot, catalog = true) => JSON.stringify({ profiles: snapshot.effective['provider_invocation_profiles'], ...(catalog ? { catalog: snapshot.effective['provider_catalog'] } : {}) });
function dependencyLayout(snapshot: ConfigSnapshot, request: CodingTemplateRequest, worker?: NativeCliWorkerBinding) {
  if (!worker) return undefined;
  const registry = executionRegistrySchema.safeParse(snapshot.effective.admission?.registry).data;
  const bound = registry?.kinds.find(entry => entry.kind === request.kind)?.profile;
  const profile = registry?.profiles.find(entry => entry.id === bound?.id && entry.version === bound?.version);
  return request.nodeDependencies || profile?.parameters['dependencyLayout'] === NATIVE_NODE_DEPENDENCY_LAYOUT.id ? NATIVE_NODE_DEPENDENCY_LAYOUT.id : undefined;
}
function projectRegistry(snapshot: ConfigSnapshot): ExecutionRegistry {
  const admission = snapshot.effective.admission;
  if (!admission?.poolId || !admission.executionSlots || !admission.inFlightSlots) refuse('CODING_TEMPLATE_ADMISSION_REQUIRED');
  const hold = registryLayerHold(snapshot);
  if (hold) refuse(hold === 'TOOLCHAIN_REGISTRY_NOT_IN_PROJECT' ? 'CODING_TEMPLATE_ADMISSION_REQUIRED' : hold);
  const registry = executionRegistrySchema.safeParse((snapshot.document['admission'] as { registry?: unknown }).registry);
  return registry.success ? registry.data : refuse('CODING_TEMPLATE_REGISTRY_INVALID');
}
const revised = (next: Omit<ExecutionRegistry, 'revision'> & { revision?: string }) => executionRegistrySchema.parse({ ...next, revision: `coding-template-${sha256(JSON.stringify(next))}` });
/** A registered coding kind asked only for its class keeps its profile as it is, also where today's template would differ. */
function classOnly(snapshot: ConfigSnapshot, request: CodingTemplateRequest) {
  if (request.workClass === undefined || request.connection || request.detach || request.image || request.discovery) return null;
  const registry = projectRegistry(snapshot), kind = registry.kinds.find(row => row.kind === request.kind);
  if (!kind) return null;
  const at = (row: Readonly<{ id: string; version: number }>) => row.id === kind.profile.id && row.version === kind.profile.version;
  if (affectedToolchainProfiles({ admission: { registry } }).find(pin => at(pin.profile))?.provider !== request.provider) refuse('CODING_TEMPLATE_KIND_CONFLICT');
  return { status: 'ready' as const, profile: registry.profiles.find(at)!, kind, registry, changed: false };
}
/** The registry with the kind registered for the class a person chose: one binding row of an additive registry; every other row stays. A version 1
 * list is a complete historical policy and is never rewritten. */
function withWorkClass(registry: ExecutionRegistry, kind: string, chosen: string | undefined): Readonly<{ registry: ExecutionRegistry; workClass: KindClass }> {
  if (kind === defaults.review.kind && (chosen === 'review' || chosen === 'off')) return withReviewer(registry, chosen === 'review');
  const own = registry.workClasses, { policy, workClass } = resolveTaskWorkClass(kind, undefined, own), previousClassId = workClass?.id ?? null, classId = chosen ?? previousClassId;
  if (chosen !== undefined && !policy.classes.some(row => row.id === chosen)) throw ErrorRegistry.createError('WORK_CLASS_NOT_REGISTERED', { params: { allowed: policy.classes.map(row => row.id).join(', ') } });
  if (classId === null || classId === previousClassId) return { registry, workClass: { classId, previousClassId } };
  if (own?.schemaVersion === 1) refuse('CODING_TEMPLATE_WORK_CLASS_LEGACY');
  const core = CORE_WORK_CLASSES.bindings.find(row => row.kind === kind)?.classId, row = { kind, classId, ...(core !== undefined && core !== classId ? { override: { previousClassId: core } } : {}) };
  const base = own ?? { schemaVersion: 2 as const, revision: 'kind-classes', classes: [], bindings: [] };
  const next = { ...base, bindings: base.bindings.some(entry => entry.kind === kind) ? base.bindings.map(entry => entry.kind === kind ? row : entry) : [...base.bindings, row] };
  const workClasses = workClassRegistrySchema.parse({ ...next, revision: `kind-classes-${sha256(JSON.stringify(next)).slice(0, 32)}` });
  mergeWorkClassRegistries(CORE_WORK_CLASSES, [workClasses]);
  return { registry: revised({ ...registry, workClasses }), workClass: { classId, previousClassId } };
}
/** Explicit installation through the same witnessed template preview, digest and guarded registry write. */
function withReviewer(registry: ExecutionRegistry, enabled: boolean) {
  const { kind, evaluator, workspaceDelivery } = defaults.review, own = registry.workClasses;
  if (own?.schemaVersion === 1) refuse('CODING_TEMPLATE_WORK_CLASS_LEGACY');
  const previousClassId = resolveTaskWorkClass(kind, undefined, own).workClass?.id ?? null;
  const workClass = { classId: 'review', previousClassId };
  const current = registry.kinds.find(row => row.kind === kind)!;
  const installed = registry.evaluators.find(row => row.id === evaluator.id && row.version === evaluator.version);
  if (installed && JSON.stringify(installed) !== JSON.stringify(evaluator)) refuse('CODING_TEMPLATE_KIND_CONFLICT');
  const registered = own?.classes.find(row => row.id === 'review');
  if (registered && JSON.stringify(registered) !== JSON.stringify(REVIEW_WORK_CLASSES.classes[0])) refuse('CODING_TEMPLATE_KIND_CONFLICT');
  if (!enabled) {
    const workClass = { classId: null, previousClassId };
    if (!registered || !own || !installed || current.workspaceDelivery !== workspaceDelivery) refuse('CODING_TEMPLATE_KIND_CONFLICT');
    if (!previousClassId) return { registry, workClass };
    if (previousClassId !== 'review') refuse('CODING_TEMPLATE_KIND_CONFLICT');
    // Only remove the planning opt-in. Existing plans still need the evaluator, profile and delivery prohibition.
    const bindings = own.bindings.filter(row => row.kind !== kind);
    const workClasses = workClassRegistrySchema.parse({ ...own, bindings, revision: 'review-' + sha256(JSON.stringify([own, bindings])).slice(0, 32) });
    return { registry: revised({ ...registry, workClasses }), workClass };
  }
  if (previousClassId === 'review' && installed && current.workspaceDelivery === workspaceDelivery) return { registry, workClass };
  if (previousClassId || current.verificationInput) refuse('CODING_TEMPLATE_KIND_CONFLICT');
  const merged = { ...REVIEW_WORK_CLASSES, ...own, schemaVersion: 5,
    classes: registered ? own!.classes : [...own?.classes ?? [], ...REVIEW_WORK_CLASSES.classes], bindings: [...own?.bindings ?? [], ...REVIEW_WORK_CLASSES.bindings] };
  const workClasses = workClassRegistrySchema.parse({ ...merged, revision: 'review-' + sha256(JSON.stringify(merged)).slice(0, 32) });
  mergeWorkClassRegistries(CORE_WORK_CLASSES, [workClasses]);
  return { workClass, registry: revised({ ...registry, workClasses, evaluators: installed ? registry.evaluators : [...registry.evaluators, evaluatorDefinitionSchema.parse(evaluator)],
    kinds: registry.kinds.map(row => row.kind === kind ? { ...row, workspaceDelivery: 'none' as const } : row) }) };
}
function proposal(snapshot: ConfigSnapshot, request: CodingTemplateRequest, template: NativeTemplatePorts['template'], discovered?: ExecutionProfileDefinition, worker?: NativeCliWorkerBinding,
  rebind?: NativeTemplatePorts['rebind'], measured?: string) {
  const registry = projectRegistry(snapshot);
  const resourceLimits = limits(snapshot, worker, request.image, 'CODING_TEMPLATE_IMAGE_REQUIRED'), imageId = resourceLimits?.imageId;
  const bound = registry.kinds.find(entry => entry.kind === request.kind);
  const repair = worker && rebind && bound ? staleBindingRepair(registry, bound, request, worker, rebind) : null;
  if (repair) return repair;
  const discoveryMode = request.discovery ?? (worker ? 'disabled' : undefined);
  if (worker && discoveryMode !== 'disabled') refuse('CODING_TEMPLATE_CONNECTION_DISCOVERY_UNSUPPORTED');
  // Only an explicit switch can inherit discovery from a connected kind. Its CLI belongs to the host.
  const source = { admission: { registry } };
  const pins = (worker || request.detach ? affectedToolchainProfiles(source) : imageToolchainProfiles(source, () => false)).filter(pin => pin.provider === request.provider
    && (!(request.connection || request.detach) || !bound || pin.profile.id === bound.profile.id && pin.profile.version === bound.profile.version));
  const candidates = discovered ? [discovered] : [];
  for (const pin of discovered ? [] : pins) {
    const source = registry.profiles.find(profile => profile.id === pin.profile.id && profile.version === pin.profile.version)!;
    // A bound connection can predate Docker. It supplies discovery only, and only for the configured image.
    if (pin.imageId !== imageId && !(request.detach && bound && imageId === snapshot.effective.execution?.docker?.imageId
      && source.adapter.id === NATIVE_CODING_TEMPLATE_ADAPTER_ID && nativeCliWorkerBindingSchema.safeParse(source.parameters['worker']).success)) continue;
    const invocation = source.parameters['invocation'] as { discovery?: JsonValue } | undefined;
    const preflight = (source.parameters['nativeSubscription'] as { preflight?: { discovery?: string } } | undefined)?.preflight;
    const discovery = discoveryMode ? { schemaVersion: 1, mode: discoveryMode }
      : invocation?.discovery ?? (preflight?.discovery ? { schemaVersion: 1, mode: preflight.discovery } : null);
    if (!discovery) return { status: 'no-toolchain' as const };
    try { candidates.push(template(resourceLimits, { provider: request.provider, cliVersion: measured ?? pin.cliVersion, discovery, permissionMode: 'unattended' }, worker, dependencyLayout(snapshot, request, worker))); }
    catch (error) { discoveryRefusal(error, request.provider, 'EXECUTION_PROFILE_INVALID'); }
  }
  if (new Set(candidates.map(candidate => JSON.stringify(candidate))).size !== 1) return { status: 'no-toolchain' as const };
  const candidate = candidates[0]!;
  const same = (profile: typeof candidate) => JSON.stringify(profile) === JSON.stringify(candidate);
  const existing = registry.profiles.find(profile => profile.id === candidate.id && profile.version === candidate.version);
  if (existing && !same(existing)) refuse('CODING_TEMPLATE_KIND_CONFLICT');
  // A rebound kind keeps its own fields (`workspaceDelivery`); only its profile reference moves.
  const kind = { ...bound, kind: request.kind, profile: { id: candidate.id, version: candidate.version } };
  const replacing = bound && (bound.profile.id !== kind.profile.id || bound.profile.version !== kind.profile.version);
  if (bound && replacing && (!(request.connection || request.detach) || !registry.profiles.some(profile => profile.id === bound.profile.id
    && profile.version === bound.profile.version && profile.adapter.id === NATIVE_CODING_TEMPLATE_ADAPTER_ID))) refuse('CODING_TEMPLATE_KIND_CONFLICT');
  if (bound && !replacing) return { status: 'ready' as const, profile: candidate, kind: bound, registry: registry, changed: false };
  const next = { ...registry, profiles: existing ? registry.profiles : [...registry.profiles, candidate], kinds: bound ? registry.kinds.map(row => row.kind === request.kind ? kind : row) : [...registry.kinds, kind] };
  return { status: 'ready' as const, profile: candidate, kind, registry: revised(next), changed: true };
}
/** REVISE 4005 (owner 2026-12-06): a kind whose coding template is bound to an older profile of this same connection (same family, capacity and
 * login) and no other change asked (image, discovery, dependencies) is repaired by moving only the binding: the template keeps its limits,
 * invocation (persona, skills) and dependency layout, and the kind its own fields, as the connect's own rebind does. A kind already on the current
 * profile is left unchanged (no write), so repeating the repair changes nothing. Null when it does not apply. */
function staleBindingRepair(registry: ExecutionRegistry, bound: ExecutionRegistry['kinds'][number], request: CodingTemplateRequest, worker: NativeCliWorkerBinding,
  rebind: NonNullable<NativeTemplatePorts['rebind']>) {
  const current = registry.profiles.find(row => row.id === bound.profile.id && row.version === bound.profile.version);
  const old = current?.parameters['worker'] as NativeCliWorkerBinding | undefined;
  const login = (definition: NativeCliWorkerBinding['definition'] | undefined) => JSON.stringify([definition?.ownerUid, definition?.configDir, definition?.executable]);
  if (!current || current.adapter.id !== NATIVE_CODING_TEMPLATE_ADAPTER_ID || !old || request.image !== undefined || request.discovery !== undefined || request.nodeDependencies
    || old.protocolFamily !== worker.protocolFamily || old.resourceKey !== worker.resourceKey || login(old.definition) !== login(worker.definition)) return null;
  // REVISE 4009: already bound to this connection's current profile: nothing to write (same kind reference, fields and registry revision).
  if (old.profileDigest === worker.profileDigest) return { status: 'ready' as const, profile: current, kind: bound, registry, changed: false };
  const candidate = rebind(current, worker), existing = registry.profiles.find(row => row.id === candidate.id && row.version === candidate.version);
  if (existing && JSON.stringify(existing) !== JSON.stringify(candidate)) refuse('CODING_TEMPLATE_KIND_CONFLICT');
  const kind = { ...bound, profile: { id: candidate.id, version: candidate.version } };
  const next = { ...registry, profiles: existing ? registry.profiles : [...registry.profiles, candidate], kinds: registry.kinds.map(row => row.kind === request.kind ? kind : row) };
  return { status: 'ready' as const, profile: candidate, kind, registry: revised(next), changed: true };
}
function proposalDigest(read: ConfigSnapshot, plan: Pick<CodingTemplateResult, 'profile' | 'registry'>): string {
  return sha256(JSON.stringify({ project: read.digest, global: read.global, profile: plan.profile, registry: plan.registry }));
}
export async function addNativeProfile(input: unknown, ports: NativeTemplatePorts) {
  const parsed = requestSchema.omit({ connection: true, detach: true, nodeDependencies: true }).extend({ image: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    expect: z.string().regex(/^[a-f0-9]{64}$/u).nullable().optional(), digest: proposalDigestSchema.optional() }).strict().safeParse(input);
  if (!parsed.success) refuse('CODING_TEMPLATE_INPUT_INVALID');
  const request = parsed.data;
  if (request.apply) await assertConfigPersonWitness('set', 'admission.registry', ports.witness);
  const read = await ports.snapshot();
  if (request.expect !== undefined && request.expect !== read.digest) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
  const settings = read.effective.execution?.docker;
  if (!settings) refuse('CODING_TEMPLATE_IMAGE_REQUIRED');
  const hold = registryLayerHold(read);
  if (hold) refuse(hold);
  const existing = executionRegistrySchema.safeParse(read.effective.admission?.registry);
  if (!existing.success) refuse('CODING_TEMPLATE_REGISTRY_INVALID');
  const cliVersion = await ports.detect(request.provider, { ...settings, imageId: request.image });
  const { executable, ...resources } = settings; void executable;
  const candidate = ((): ExecutionProfileDefinition => { try { return ports.template({ ...resources, imageId: request.image }, { provider: request.provider, cliVersion, permissionMode: 'unattended',
    ...(request.discovery ? { discovery: { schemaVersion: 1, mode: request.discovery } } : {}) }); } catch (error) { discoveryRefusal(error, request.provider, 'EXECUTION_PROFILE_INVALID'); } })();
  const plan = proposal(read, request, ports.template, candidate);
  if (plan.status === 'no-toolchain') refuse('CODING_TEMPLATE_TOOLCHAIN_REQUIRED');
  const digest = proposalDigest(read, plan);
  const result = { schemaVersion: 1 as const, profile: plan.profile, kind: plan.kind, registry: plan.registry, expect: read.digest, digest };
  if (!request.apply) return { ...result, status: plan.changed ? 'preview' as const : 'unchanged' as const, write: null };
  if (request.digest !== digest) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
  if (!plan.changed) return { ...result, status: 'unchanged' as const, write: null };
  const scopeId = read.effective.service.identity?.scopeId ?? (read.effective['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  if (!scopeId) refuse('TERMINAL_SCOPE_REQUIRED');
  const principal = await ports.principal(scopeId);
  const guard = (current: ConfigSnapshot) => {
    if (JSON.stringify(current.global) !== JSON.stringify(read.global) || JSON.stringify(current.effective.execution) !== JSON.stringify(read.effective.execution)
      || JSON.stringify(current.effective.admission) !== JSON.stringify(read.effective.admission)) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
  };
  await ports.beforeWrite?.();
  const write = await ports.writer(guard).set({ keyPath: 'admission.registry', value: plan.registry, layer: 'project', principal, scopeId,
    commandId: randomUUID(), expect: read.digest });
  return { ...result, status: 'applied' as const, write };
}

export async function configureNativeTemplate(input: unknown, ports: NativeTemplatePorts): Promise<CodingTemplateResult & Readonly<{ status: 'preview' | 'applied' | 'unchanged'; digest: string }>> {
  const parsed = templateRequestSchema.safeParse(input);
  if (!parsed.success || parsed.data.connection && parsed.data.detach || parsed.data.nodeDependencies && !parsed.data.connection) refuse('CODING_TEMPLATE_INPUT_INVALID');
  const request = parsed.data;
  if (request.kind === defaults.review.kind && request.workClass === 'off'
    && (request.connection || request.image || request.discovery || request.detach || request.nodeDependencies)) refuse('CODING_TEMPLATE_INPUT_INVALID');
  if (request.apply) await assertConfigPersonWitness('set', 'admission.registry', ports.witness);
  const read = await ports.snapshot().catch((error: unknown) => {
    if (error instanceof ConfigValidationError) {
      if (error.issues.some(issue => ['admission.poolId', 'admission.executionSlots', 'admission.inFlightSlots'].includes(issue.path))) refuse('CODING_TEMPLATE_ADMISSION_REQUIRED');
      if (error.issues.some(issue => issue.path === 'execution.docker.imageId')) refuse('CODING_TEMPLATE_IMAGE_REQUIRED');
    }
    throw error;
  });
  const worker = request.connection ? await ports.connection?.(read, request.connection, request.provider, request.apply === true) : undefined; if (request.connection && !worker) refuse('NATIVE_AGENT_RECONNECT_REQUIRED');
  const cliVersion = worker ? await ports.observed?.(worker) ?? worker.definition.minCliVersion : undefined; // Owner R8: the CLI its connection last proved, read once
  const own = (snapshot: ConfigSnapshot) => {
    try { return ports.template(limits(snapshot, worker, request.image, 'CODING_TEMPLATE_IMAGE_REQUIRED'), { provider: request.provider, cliVersion: cliVersion!,
      discovery: { schemaVersion: 1, mode: request.discovery ?? 'disabled' }, permissionMode: 'unattended' }, worker, dependencyLayout(snapshot, request, worker)); } catch (error) { discoveryRefusal(error, request.provider, 'EXECUTION_PROFILE_INVALID'); } };
  const profileFor = (snapshot: ConfigSnapshot, measured?: string) => {
    const only = classOnly(snapshot, request);
    if (only) return only;
    if (request.kind === defaults.review.kind && request.workClass === 'off') refuse('CODING_TEMPLATE_KIND_CONFLICT');
    const found = proposal(snapshot, request, ports.template, undefined, worker, ports.rebind, measured),
      plan = found.status === 'no-toolchain' && worker ? proposal(snapshot, request, ports.template, own(snapshot), worker) : found;
    if (plan.status === 'no-toolchain') refuse('CODING_TEMPLATE_TOOLCHAIN_REQUIRED');
    return plan;
  };
  // Validate the selected binding (including Docker eligibility) before probing. Re-measure even an unchanged
  // binding: older installations may have copied the local CLI version into that very Docker profile.
  const settings = read.effective.execution?.docker;
  let measured: string | undefined;
  if (request.detach && settings) {
    profileFor(read);
    measured = await ports.detect(request.provider, { ...settings, imageId: request.image ?? settings.imageId });
  }
  const planFor = (snapshot: ConfigSnapshot) => { const plan = profileFor(snapshot, measured), bound = withWorkClass(plan.registry, request.kind, request.workClass);
    return { ...plan, ...bound, kind: bound.registry.kinds.find(row => row.kind === request.kind)! }; };
  const plan = planFor(read), classChanged = plan.workClass.classId !== plan.workClass.previousClassId, registryChanged = plan.changed || classChanged;
  const reviewFor = (snapshot: ConfigSnapshot, registry: ExecutionRegistry) => workClassReview('project', snapshot, { document: {}, effective: { ...snapshot.effective, admission: { ...snapshot.effective.admission, registry } as never } });
  const review = classChanged ? reviewFor(read, plan.registry) : null;
  const execution = await missingExecution(read, worker, ports), changed = registryChanged || !!execution;
  // Every key the apply writes, with its value, is in the approved proposal: a different Git (or one already set) is a changed proposal.
  const digest = sha256(JSON.stringify({ profile: plan.profile, registry: plan.registry, ...(execution ? { execution } : {}), ...(review ? { classReview: review.digest } : {}) }));
  const result = { schemaVersion: 1 as const, profile: plan.profile, kind: plan.kind, registry: plan.registry, expect: read.digest, connection: request.connection ?? null, digest, workClass: plan.workClass, ...(review ? { classReview: review } : {}),
    ...(execution ? { execution } : {}) };
  if (!request.apply || !changed) return { ...result, status: changed ? 'preview' : 'unchanged', write: null };
  // A class decides what standing permits reach, so it is written only as the proposal a person was shown.
  if (classChanged && request.digest === undefined) refuse('CODING_TEMPLATE_WORK_CLASS_REVIEW');
  if (request.digest !== undefined && request.digest !== digest) {
    throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD', { params: { reason: 'coding-template-proposal-changed' } });
  }
  const config = read.effective;
  const scopeId = config.service.identity?.scopeId ?? (config['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  if (!scopeId) refuse('TERMINAL_SCOPE_REQUIRED');
  const principal = await ports.principal(scopeId);
  // Refuse a changed global registry or effective resource source under the writer's lock as well as the project CAS.
  const guard = (current: ConfigSnapshot) => {
    if (worker && connectionBasis(current) !== connectionBasis(read)) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
    const fresh = planFor(current);
    if (JSON.stringify(fresh.profile) !== JSON.stringify(plan.profile) || !!execution === !!current.effective.execution && !!worker
      || review && reviewFor(current, fresh.registry)?.digest !== review.digest) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
  };
  if (execution) await assertConfigPersonWitness('set', 'execution', ports.witness);
  await ports.beforeWrite?.();
  const document = { layer: 'project' as const, principal, scopeId, expect: read.digest, ...(review ? { classReview: review.digest } : {}) }, registryWrite = { keyPath: 'admission.registry', value: plan.registry, commandId: randomUUID() };
  const executionWrite = execution ? [{ keyPath: 'execution', value: execution, commandId: randomUUID() }] : [];
  const write = await ports.writer(guard).setAll(document, registryChanged ? [registryWrite, ...executionWrite] : [executionWrite[0]!]);
  return { ...result, status: 'applied', write, ...(plan.changed || execution ? {} : { classOnly: true as const }) };
}
const initializeSchema = requestSchema.omit({ detach: true, nodeDependencies: true }).extend({ schemaVersion: z.literal(1), scopeId: identitySchema,
  expect: z.string().regex(/^[a-f0-9]{64}$/u).nullable().optional(),
  poolId: identitySchema, executionSlots: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), inFlightSlots: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  discovery: discoveryModeSchema.optional() }).strict();
export type InitialRegistryRequest = z.infer<typeof initializeSchema>;
const authoredRegistry = (document: Record<string, unknown>) => {
  // Authored presence, including malformed/empty/null values, must never be mistaken for an absent registry.
  const admission = document['admission'];
  return !!admission && typeof admission === 'object' && Object.hasOwn(admission, 'registry');
};
function initialSource(snapshot: ConfigSnapshot, request: InitialRegistryRequest, existing: boolean, worker: NativeCliWorkerBinding | undefined) {
  if (!existing && [snapshot.global, snapshot.project].some(authoredRegistry)) refuse('INITIAL_REGISTRY_EXISTS');
  const admission = snapshot.effective.admission;
  if (!existing && admission && (admission.poolId !== request.poolId || admission.executionSlots !== request.executionSlots || admission.inFlightSlots !== request.inFlightSlots)) refuse('INITIAL_REGISTRY_CONFIG_CONFLICT');
  const scope = snapshot.effective.service.identity?.scopeId ?? (snapshot.effective['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  if (scope !== request.scopeId) refuse('INITIAL_REGISTRY_CONFIG_CONFLICT');
  return limits(snapshot, worker, request.image, existing ? 'INITIAL_REGISTRY_EXISTS' : 'CODING_TEMPLATE_IMAGE_REQUIRED');
}
function initialRegistry(request: InitialRegistryRequest, settings: ReturnType<typeof limits>, cliVersion: string, template: NativeTemplatePorts['template'], worker?: NativeCliWorkerBinding) {
  const discovery = request.discovery ?? (worker ? 'disabled' : undefined); if (worker && discovery !== 'disabled') refuse('CODING_TEMPLATE_CONNECTION_DISCOVERY_UNSUPPORTED');
  let profile: ExecutionProfileDefinition;
  try { profile = template(settings, { provider: request.provider, cliVersion,
    ...(discovery ? { discovery: { schemaVersion: 1, mode: discovery } } : {}), permissionMode: 'unattended' }, worker); }
  catch (error) { discoveryRefusal(error, request.provider, 'INITIAL_REGISTRY_CLI_UNAVAILABLE'); }
  const kind = { kind: request.kind, profile: { id: profile.id, version: profile.version } };
  const content = { schemaVersion: 1, profiles: [profile], kinds: [kind], evaluators: initialRegistryDefaults.evaluators };
  return { profile, kind, registry: executionRegistrySchema.parse({ ...content, revision: `initial-registry-${sha256(JSON.stringify(content))}` }) };
}
function currentRegistry(snapshot: ConfigSnapshot, request: InitialRegistryRequest, template: NativeTemplatePorts['template'], worker?: NativeCliWorkerBinding) {
  if (authoredRegistry(snapshot.global)) refuse('INITIAL_REGISTRY_EXISTS');
  if (!authoredRegistry(snapshot.project)) return null;
  const settings = initialSource(snapshot, request, true, worker);
  const existing = executionRegistrySchema.safeParse((snapshot.project['admission'] as { registry?: unknown }).registry);
  const invocation = existing.success && existing.data.profiles.length === 1 ? existing.data.profiles[0]!.parameters['invocation'] as { cliVersion?: unknown } | undefined : undefined;
  if (typeof invocation?.cliVersion !== 'string') refuse('INITIAL_REGISTRY_EXISTS');
  let candidate: ReturnType<typeof initialRegistry>;
  try { candidate = initialRegistry(request, settings, invocation.cliVersion, template, worker); } catch { refuse('INITIAL_REGISTRY_EXISTS'); }
  const admission = snapshot.effective.admission;
  const equal = JSON.stringify(existing.data) === JSON.stringify(candidate.registry) && admission?.poolId === request.poolId
    && admission.executionSlots === request.executionSlots && admission.inFlightSlots === request.inFlightSlots && admission.ordering === initialRegistryDefaults.ordering;
  if (!equal) refuse('INITIAL_REGISTRY_EXISTS');
  return candidate;
}
export async function initializeNativeRegistry(input: unknown, ports: NativeTemplatePorts) {
  const parsed = initializeSchema.safeParse(input);
  if (!parsed.success) refuse('CODING_TEMPLATE_INPUT_INVALID');
  const request = parsed.data;
  if (request.apply) await assertConfigPersonWitness('set', 'admission', ports.witness);
  const read = await ports.snapshot();
  if (request.expect !== undefined && request.expect !== read.digest) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
  const worker = request.connection ? await ports.connection?.(read, request.connection, request.provider, request.apply === true) : undefined; if (request.connection && !worker) refuse('NATIVE_AGENT_RECONNECT_REQUIRED');
  const current = currentRegistry(read, request, ports.template, worker), pending = current ? await missingExecution(read, worker, ports) : undefined;
  if (current && !pending) return { schemaVersion: 1 as const, ...current, expect: read.digest, status: 'current' as const, write: null };
  if (current) { // the bound registry is in place; only its missing Git setting is the work left
    const shown = { schemaVersion: 1 as const, ...current, expect: read.digest, execution: pending! };
    if (!request.apply) return { ...shown, status: 'preview' as const, write: null };
    const principal = await ports.principal(request.scopeId);
    const guard = (snapshot: ConfigSnapshot) => {
      if (snapshot.effective.execution || JSON.stringify(snapshot.effective.admission) !== JSON.stringify(read.effective.admission)) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
    };
    await assertConfigPersonWitness('set', 'execution', ports.witness);
    await ports.beforeWrite?.();
    const write = await ports.writer(guard).setAll({ layer: 'project', principal, scopeId: request.scopeId, expect: read.digest },
      [{ keyPath: 'execution', value: pending, commandId: randomUUID() }]);
    return { ...shown, status: 'applied' as const, write };
  }
  const settings = initialSource(read, request, false, worker); // R8a: a connected worker records its connection's current CLI version; no detection container
  const cliVersion = worker ? await ports.observed?.(worker) ?? worker.definition.minCliVersion : await ports.detect(request.provider, { executable: read.effective.execution!.docker!.executable, ...settings! });
  const { profile, kind, registry } = initialRegistry(request, settings, cliVersion, ports.template, worker);
  const admission = { ...read.effective.admission, registry, poolId: request.poolId, executionSlots: request.executionSlots,
    inFlightSlots: request.inFlightSlots, ordering: initialRegistryDefaults.ordering };
  const execution = await missingExecution(read, worker, ports);
  const result = { schemaVersion: 1 as const, profile, kind, registry, expect: read.digest, ...(execution ? { execution } : {}) };
  if (!request.apply) return { ...result, status: 'preview' as const, write: null };
  const principal = await ports.principal(request.scopeId);
  const guard = (current: ConfigSnapshot) => {
    if (JSON.stringify(initialSource(current, request, false, worker)) !== JSON.stringify(settings) || JSON.stringify(current.effective.admission) !== JSON.stringify(read.effective.admission)
      || worker && connectionBasis(current, false) !== connectionBasis(read, false) || execution && current.effective.execution) refuse('CONFIG_CONCURRENT_REVISION_HOLD');
  };
  if (execution) await assertConfigPersonWitness('set', 'execution', ports.witness);
  await ports.beforeWrite?.();
  const document = { layer: 'project' as const, principal, scopeId: request.scopeId, expect: read.digest }, admissionWrite = { keyPath: 'admission', value: admission, commandId: randomUUID() };
  const write = execution ? await ports.writer(guard).setAll(document, [admissionWrite, { keyPath: 'execution', value: execution, commandId: randomUUID() }])
    : await ports.writer(guard).set({ ...document, ...admissionWrite });
  // Only a new registry can offer setup verification. A replay or a Git-only repair never carries this digest.
  return { ...result, status: 'applied' as const, write, initialRegistryDigest: sha256(JSON.stringify(registry)) };
}
