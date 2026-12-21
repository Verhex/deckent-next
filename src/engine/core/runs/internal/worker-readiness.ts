import { resolveTaskWorkClass, resolveWorkClassCandidates, isCandidateSelector, isWorkerActivationGap, type ExecutionRegistry, type ExecutionProfileDefinition, type CatalogPinModelEvidence, type WorkInput, type WorkerAssignmentSkip, type WorkerReadiness } from '#domain/index.js';
import { assignTaskWorker, type WorkerAssignmentContext } from './worker-assignment.js';
import { WorkerModelAdmissionError, type ModelCatalogReader } from '#engine/core/model-activation/index.js';

type Template = Readonly<{ profile: ExecutionProfileDefinition; provider: string; connectionId?: string | undefined }>;
/** Same kind-based assignment and model admission as a Run, followed by its existing same-login binding check. Reads only. */
export async function inspectWorkerReadiness(registry: ExecutionRegistry, templates: readonly Template[], reader: ModelCatalogReader, context: WorkerAssignmentContext,
  compile: (template: ExecutionProfileDefinition, input: WorkInput, evidence?: CatalogPinModelEvidence) => ExecutionProfileDefinition,
  connected: (template: ExecutionProfileDefinition, model: NonNullable<WorkInput['model']>) => Promise<boolean | WorkerReadiness>, targetKind: string): Promise<WorkerReadiness | null> {
  const missing = (code: string, cli: readonly string[]): WorkerReadiness => ({ ready: false, code, cli });
  const { policy, workClass } = resolveTaskWorkClass(targetKind, undefined, registry.workClasses), scopeId = context.scopeId;
  const candidates = workClass && resolveWorkClassCandidates(policy, workClass), channels = await reader.channels();
  const kind = registry.kinds.find(row => row.kind === targetKind);
  if (!kind) return missing('TASK_KIND_NOT_REGISTERED', ['deckent', 'coding']);
  const selected = templates.find(row => row.profile.id === kind.profile.id && row.profile.version === kind.profile.version);
  if (!selected) return null; // This observer has no native admission evidence for other adapters.
  const input: WorkInput = { schemaVersion: 2, task: kind.kind, acceptance: kind.kind, scope: { paths: ['.readiness'] } };
  const { profile: template, provider } = selected;
  const matching = channels.filter(row => row.channel.kind === 'native-cli' && row.channel.cli === provider);
  const matches = (row: { channelId: string }) => matching.some(channel => channel.channelId === row.channelId);
  const candidate = candidates?.candidates.find(row => !isCandidateSelector(row) && matches(row));
  const next = candidate && !isCandidateSelector(candidate) ? ['deckent', 'models', 'connect', '--scope', scopeId, '--connection', candidate.channelId, '--model', candidate.modelId] : ['deckent', 'models', 'roles', '--scope', scopeId];
  const skipped: WorkerAssignmentSkip[] = [];
  try {
    const assigned = await assignTaskWorker({ id: kind.kind, kind: kind.kind }, input, template, registry.workClasses, reader, compile, context, row => skipped.push(row));
    const model = assigned.input.model!;
    const connection = await connected(template, model);
    if (typeof connection !== 'boolean') return connection;
    if (!connection) return missing('WORKER_MODEL_BINDING_MISMATCH', ['deckent', 'models', 'connect', '--scope', scopeId, '--connection', model.channelId, '--model', model.modelId]);
    return { ready: true, code: '', cli: [] };
  } catch (error) {
    if (!(error instanceof WorkerModelAdmissionError)) throw error;
    const cause = skipped.find(matches);
    // A role on a different channel cannot supply this CLI. Keep a matching candidate's more specific refusal first.
    if (!cause && error.code === 'WORKER_ASSIGNMENT_NONE' && (skipped.some(row => row.reason === 'WORKER_CHANNEL_MISMATCH') || (!matching.length && channels.length))) {
      return missing('WORKER_CHANNEL_MISMATCH', ['deckent', 'models', 'connect', '--scope', scopeId, ...(selected.connectionId ? ['--connection', selected.connectionId] : [])]);
    }
    const code = cause?.reason ?? error.code, channel = cause?.channelId ?? (candidate && !isCandidateSelector(candidate) ? candidate.channelId : undefined); // owner 139: no model picked for the person
    const cli = template.parameters['worker'] && channel && isWorkerActivationGap(code) ? ['deckent', 'models', 'connect', '--scope', scopeId, '--connection', channel]
      : cause?.reason === 'WORKER_MODEL_ROLE_REFUSED' ? ['deckent', 'models', 'roles', 'set', '--scope', scopeId, '--channel', cause.channelId, '--model', cause.modelId, '--tier', '<tier>', '--roles', '<roles>']
      : cause?.reason === 'WORKER_MODEL_CLI_TOO_OLD' ? ['deckent', 'toolchains', 'update']
      : cause && ['WORKER_MODEL_UNKNOWN', 'WORKER_MODEL_RETIRED', 'WORKER_MODEL_NOT_CURRENT', 'WORKER_MODEL_ALIAS_REFUSED'].includes(cause.reason) ? ['deckent', 'models', '--scope', scopeId] : next;
    return missing(code, cli);
  }
}
