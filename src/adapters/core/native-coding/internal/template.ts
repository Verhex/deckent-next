import { z } from 'zod';
import { createHash } from 'node:crypto';
import { NATIVE_CODING_TEMPLATE_ADAPTER_ID, NATIVE_NODE_DEPENDENCY_LAYOUT, executionProfileDefinitionSchema, immutableJsonObjectSchema, workInputSchema, type WorkerEffort, type CatalogPinModelEvidence, type ExecutionProfileDefinition } from '#domain/index.js';
import { validateDockerTaskProfile, resolveHostSandboxTaskProfile } from '#adapters/core/docker-supervisor/index.js';
import { compileNativeCodingDockerProfile, nativeCodingInvocationFields, nativeDiscoverySupported, NativeCodingProfileError } from './command.js';
import { nativeCliCommand } from '#adapters/core/native-cli-registry/index.js';
import { nativePromptCompositionSchema, promptPartSchema } from './composition.js';
import { nativeCodingTemplateEnvironment } from './environment.js';
import { nativeCliWorkerBindingSchema, createNativeCliWorkerProfile, isNativeCliWorkerProfile, resolveNativeCliWorkerProfile, type NativeCliWorkerBinding } from '#adapters/core/native-cli-worker/index.js';
import { optionalField, DOCKER_EXECUTION_SETTINGS } from '#platform/index.js';
import { assertNativeDockerSubscription } from '#adapters/core/native-connection/index.js';

/** Owner 2026-11-08: a CLI whose Docker subscription path is prohibited (registry data) gets no new Docker template; an existing one refuses at Run admission. */
function dockerSubscription(provider: Parameters<typeof assertNativeDockerSubscription>[0]) {
  try { assertNativeDockerSubscription(provider); } catch { throw new NativeCodingProfileError('NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE'); }
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * K3 = A (owner 2026-09-30): a reusable native coding TEMPLATE is an ordinary registry profile of this adapter identity. It holds
 * everything of a prepared profile except the per-task input: the Docker task parameters (no argv, no binding) and the invocation
 * without model, prompt or task text. The Docker resolver refuses this adapter identity, so a template can never run by itself;
 * Run admission compiles it with a task's typed work input through the same pure compiler `coding prepare` uses.
 */
export const NATIVE_CODING_TEMPLATE_ADAPTER = Object.freeze({ id: NATIVE_CODING_TEMPLATE_ADAPTER_ID, version: 1 });
const TEMPLATE_ARGV = '__DECKENT_TEMPLATE__';
const templateParametersSchema = z.strictObject({ schemaVersion: z.literal(1), docker: immutableJsonObjectSchema,
  worker: nativeCliWorkerBindingSchema.optional(),
  dependencyLayout: z.literal(NATIVE_NODE_DEPENDENCY_LAYOUT.id).optional(),
  invocation: nativeCodingInvocationFields.omit({ schemaVersion: true, model: true, prompt: true, composition: true, effort: true }).extend({
    composition: z.strictObject({ core: promptPartSchema.optional(), persona: promptPartSchema.optional(),
      skills: z.array(promptPartSchema).max(16).optional(), context: z.array(promptPartSchema).max(8).optional() }).optional(),
  }).strict(),
});

export const isNativeCodingTemplate = (profile: ExecutionProfileDefinition) => profile.adapter.id === NATIVE_CODING_TEMPLATE_ADAPTER.id;
export const nativeCodingDependencyLayout = () => NATIVE_NODE_DEPENDENCY_LAYOUT;

function parseTemplate(profile: ExecutionProfileDefinition) {
  const parameters = templateParametersSchema.safeParse(profile.parameters);
  if (!parameters.success || profile.adapter.version !== (parameters.data.dependencyLayout ? 3 : parameters.data.worker ? 2 : 1)
    || parameters.data.dependencyLayout && !parameters.data.worker
    || 'argv' in parameters.data.docker || 'nativeSubscription' in parameters.data.docker) throw new NativeCodingProfileError('NATIVE_CODING_TEMPLATE_INVALID');
  const { provider, discovery, maxTurns } = parameters.data.invocation, command = nativeCliCommand(provider);
  if (!nativeDiscoverySupported(command, discovery)) throw new NativeCodingProfileError('NATIVE_CODING_DISCOVERY_UNSUPPORTED');
  if (maxTurns !== undefined && !command.capabilities.maxTurns) throw new NativeCodingProfileError('NATIVE_CODING_TURN_LIMIT_UNSUPPORTED');
  if (Number(parameters.data.docker['outputBytes']) < 65536) throw new NativeCodingProfileError('NATIVE_CODING_TEMPLATE_INVALID');
  // The compiler replaces argv; the placeholder only lets the Docker validator check every other parameter now.
  const docker = executionProfileDefinitionSchema.parse({ id: profile.id, version: profile.version, adapter: { id: 'docker', version: 2 },
    parameters: { argv: [TEMPLATE_ARGV], ...parameters.data.docker } });
  try { (parameters.data.worker ? resolveHostSandboxTaskProfile : validateDockerTaskProfile)(docker); } catch { throw new NativeCodingProfileError('NATIVE_CODING_TEMPLATE_INVALID'); }
  return { docker, invocation: parameters.data.invocation, worker: parameters.data.worker, dependencyLayout: parameters.data.dependencyLayout };
}
/** Only invocation identity for planning; never task prompts, composition or Docker parameters. */
export function nativeCodingTemplateWorker(profile: ExecutionProfileDefinition) {
  const { provider, cliVersion } = parseTemplate(profile).invocation;
  return { provider, cliVersion };
}
// Refresh only a new admission's copy. The connection and the registry identity remain unchanged.
export function withWorkerCliVersion(profile: ExecutionProfileDefinition, cliVersion: string): ExecutionProfileDefinition {
  if (isNativeCodingTemplate(profile)) {
    const invocation = parseTemplate(profile).invocation;
    return executionProfileDefinitionSchema.parse({ ...profile, parameters: { ...profile.parameters, invocation: { ...invocation, cliVersion } } });
  }
  const { base, binding, dependencies, nativeSubscription } = resolveNativeCliWorkerProfile(profile);
  const updated = executionProfileDefinitionSchema.parse({ ...base, parameters: { ...base.parameters, nativeSubscription: { ...nativeSubscription, preflight: { ...nativeSubscription!.preflight, cliVersion } } } });
  return { ...createNativeCliWorkerProfile(updated, binding, dependencies), id: profile.id, version: profile.version };
}
/** Whether a template's worker CLI can honour a per-task `workInput.maxTurns` (registry capability; no provider-specific application logic). */
export function nativeCodingTemplateTurnLimit(profile: ExecutionProfileDefinition): 'supported' | 'unsupported' {
  return nativeCliCommand(parseTemplate(profile).invocation.provider).capabilities.maxTurns ? 'supported' : 'unsupported';
}

/** The Docker task profile a template compiles onto (installation preview reads its image through this). Throws on an invalid template. */
export function nativeCodingTemplateBase(profile: ExecutionProfileDefinition): ExecutionProfileDefinition { return parseTemplate(profile).docker; }

/** Adapter-owned template wire shape and content identity; host configuration supplies every resource and CLI selection. PRE-7: a template
 * that declares no environment gets the adapter's default requirements (registry data), so they are part of its content identity. */
export function createNativeCodingTemplate(limits: unknown, invocation: unknown, worker?: NativeCliWorkerBinding, dependencyLayout?: typeof NATIVE_NODE_DEPENDENCY_LAYOUT.id): ExecutionProfileDefinition {
  // R8b: a connected worker without Docker settings takes the default limits and no image.
  const resourceLimits = limits ?? (worker ? DOCKER_EXECUTION_SETTINGS.omit({ executable: true, imageId: true }).parse({}) : limits), declared = resourceLimits && typeof resourceLimits === 'object' && !('environment' in resourceLimits) ? { ...resourceLimits, environment: nativeCodingTemplateEnvironment(resourceLimits, worker?.protocolFamily) } : resourceLimits;
  const parsed = templateParametersSchema.safeParse({ schemaVersion: 1, docker: declared, invocation, ...(worker ? { worker } : {}), ...(dependencyLayout ? { dependencyLayout } : {}) });
  if (!parsed.success) throw new NativeCodingProfileError('NATIVE_CODING_TEMPLATE_INVALID');
  if (!worker) dockerSubscription(parsed.data.invocation.provider);
  const parameters = immutableJsonObjectSchema.parse(parsed.data);
  const profile = executionProfileDefinitionSchema.parse({ id: `native-coding-template-${createHash('sha256').update(JSON.stringify(parameters)).digest('hex')}`,
    version: 1, adapter: { ...NATIVE_CODING_TEMPLATE_ADAPTER, version: dependencyLayout ? 3 : worker ? 2 : 1 }, parameters });
  nativeCodingTemplateBase(profile);
  return profile;
}

/** Owner 2026-12-06: the same template with only its connection's binding moved (profile digest and definition of the same login); the
 * Docker limits, invocation (composition included) and dependency layout stay byte for byte, and the content identity follows. */
export function rebindNativeCodingTemplate(profile: ExecutionProfileDefinition, worker: NativeCliWorkerBinding): ExecutionProfileDefinition {
  const current = templateParametersSchema.safeParse(profile.parameters);
  if (!isNativeCodingTemplate(profile) || !current.success || !current.data.worker) throw new NativeCodingProfileError('NATIVE_CODING_TEMPLATE_INVALID');
  const parameters = immutableJsonObjectSchema.parse(templateParametersSchema.parse({ ...current.data, worker }));
  const rebound = executionProfileDefinitionSchema.parse({ ...profile, id: `native-coding-template-${createHash('sha256').update(JSON.stringify(parameters)).digest('hex')}`, version: 1, parameters });
  nativeCodingTemplateBase(rebound);
  return rebound;
}

/** Deterministic scope text: one repository path per line, in the author's order. A hand-prepared profile with this text is identical. */
const renderWorkScope = (paths: readonly string[]) => paths.join('\n');

/** Pure admission compilation of template + typed work input: invocation v4 with the exact pinned model, the work input's turn limit
 * (else the template's) and the template's prompt parts plus task/scope/acceptance. Keeps the template id/version as provenance.
 * `context` appends admitted parts (the project's worker instruction snapshot) after the template's own; a composition that fits without
 * them but not with them is the typed overflow refusal, judged by the same composition schema that bounds every prompt. */
export function compileNativeCodingWorkInput(template: ExecutionProfileDefinition, input: unknown, effort?: WorkerEffort, evidence?: CatalogPinModelEvidence,
  context: readonly z.infer<typeof promptPartSchema>[] = [], agent?: Readonly<{ persona: z.infer<typeof promptPartSchema>; skills: readonly z.infer<typeof promptPartSchema>[] }>): ExecutionProfileDefinition {
  const workInput = workInputSchema.safeParse(input);
  if (!workInput.success) throw new NativeCodingProfileError('NATIVE_CODING_INVOCATION_INVALID');
  const { docker, worker, dependencyLayout, invocation: { composition, maxTurns, ...invocation } } = parseTemplate(template);
  const { model, task, scope, acceptance } = workInput.data; const turns = workInput.data.maxTurns ?? maxTurns;
  // ATAMA-1: a v2 input without a model is compiled only after the system assigned one; reaching here without it is a typed refusal.
  if (!model) throw new NativeCodingProfileError('WORKER_MODEL_UNASSIGNED');
  if (maxTurns !== undefined && turns !== undefined && turns > maxTurns) throw new NativeCodingProfileError('NATIVE_CODING_TURN_LIMIT_EXCEEDS_TEMPLATE');
  // S8-1b: the system-selected agent's persona and pinned skills replace the template's own; an agent that does not fit is its own typed refusal.
  const plain = { schemaVersion: 1 as const, ...composition, task, scope: renderWorkScope(scope.paths), acceptance }, base = agent ? { ...plain, persona: agent.persona, skills: [...agent.skills] } : plain;
  if (agent && nativePromptCompositionSchema.safeParse(plain).success && !nativePromptCompositionSchema.safeParse(base).success) throw new NativeCodingProfileError('NATIVE_CODING_AGENT_OVERFLOW');
  const admitted = context.length ? { ...base, context: [...(composition?.context ?? []), ...context] } : base;
  if (context.length && nativePromptCompositionSchema.safeParse(base).success && !nativePromptCompositionSchema.safeParse(admitted).success) throw new NativeCodingProfileError('NATIVE_CODING_CONTEXT_OVERFLOW');
  const compiled = compileNativeCodingDockerProfile(docker, { ...invocation, schemaVersion: 4, ...optionalField('maxTurns', turns),
    ...(workInput.data.effort === undefined ? {} : { effort: workInput.data.effort }),
    model: { channelId: model.channelId, modelId: model.modelId, auxiliaryModelIds: [...model.auxiliaryModelIds] }, composition: admitted }, effort, evidence, !!worker);
  return worker ? executionProfileDefinitionSchema.parse({ ...createNativeCliWorkerProfile(compiled, worker, dependencyLayout ? { state: 'declared', layout: dependencyLayout } : undefined), id: template.id, version: template.version }) : compiled;
}

/** Registry code for a refused compilation: exact-model and turn-limit refusals stay typed; anything else is an invalid profile. */
export function nativeCodingRefusalCode(error: unknown): 'WORKER_MODEL_ALIAS_REFUSED' | 'WORKER_EFFORT_UNSUPPORTED' | 'WORKER_MODEL_UNASSIGNED' | 'WORK_INPUT_TURN_LIMIT_UNSUPPORTED' | 'WORK_INPUT_TURN_LIMIT_EXCEEDS_TEMPLATE' | 'WORKER_INSTRUCTIONS_TOO_LARGE' | 'AGENT_PROMPT_TOO_LARGE' | 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE' | 'EXECUTION_PROFILE_INVALID' {
  if (!(error instanceof NativeCodingProfileError)) return 'EXECUTION_PROFILE_INVALID';
  if (error.code === 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE') return error.code;
  if (error.code === 'NATIVE_CODING_CONTEXT_OVERFLOW') return 'WORKER_INSTRUCTIONS_TOO_LARGE';
  if (error.code === 'NATIVE_CODING_AGENT_OVERFLOW') return 'AGENT_PROMPT_TOO_LARGE';
  return (error.code === 'WORKER_MODEL_ALIAS_REFUSED' || error.code === 'WORKER_EFFORT_UNSUPPORTED' || error.code === 'WORKER_MODEL_UNASSIGNED') ? error.code : error.code === 'NATIVE_CODING_TURN_LIMIT_UNSUPPORTED' ? 'WORK_INPUT_TURN_LIMIT_UNSUPPORTED'
    : error.code === 'NATIVE_CODING_TURN_LIMIT_EXCEEDS_TEMPLATE' ? 'WORK_INPUT_TURN_LIMIT_EXCEEDS_TEMPLATE' : 'EXECUTION_PROFILE_INVALID';
}

/** Adapter-owned capability lookup for template/prepared profiles; no provider-specific application logic. */
export function nativeWorkerEffortCapability(profile: ExecutionProfileDefinition) {
  if (isNativeCodingTemplate(profile)) return nativeCliCommand(parseTemplate(profile).invocation.provider).capabilities.reasoningEffort;
  const binding = isNativeCliWorkerProfile(profile) ? resolveNativeCliWorkerProfile(profile).nativeSubscription! : profile.parameters['nativeSubscription'] as { provider: string };
  return nativeCliCommand(binding.provider).capabilities.reasoningEffort;
}
