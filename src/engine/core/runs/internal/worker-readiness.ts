import { resolveTaskWorkClass, resolveWorkClassCandidates, isCandidateSelector, isWorkerActivationGap, type ExecutionRegistry, type ExecutionProfileDefinition, type CatalogPinModelEvidence, type WorkInput, type WorkerAssignmentSkip, type WorkerReadiness } from '#domain/index.js';
import { assignTaskWorker, type WorkerAssignmentContext, WorkerModelAdmissionError, type ModelCatalogReader } from '#engine/core/model-activation/index.js';
import { flagWords } from '#platform/index.js';

type Template = Readonly<{ profile: ExecutionProfileDefinition; provider: string; connectionId?: string | undefined; update?: readonly string[] | undefined; /** Shows the installed CLI's version; set when only a recorded one is known. */ versionCheck?: string | undefined }>;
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
  const skipped: WorkerAssignmentSkip[] = [], update = selected.update ?? ['deckent', 'toolchains', 'update', '--apply'];
  const gap = () => skipped.find(row => matches(row) && 'source' in row);
  const diagnosis = (ready: boolean, row: WorkerAssignmentSkip): WorkerReadiness => ({ ready, code: row.reason, cli: update,
    ...('source' in row && { cliGap: { model: row.modelId, version: row.cliVersion ?? '-', minimum: row.minCliVersion, update: update.join(' '), ...(selected.versionCheck && { check: selected.versionCheck }) } }) });
  const inspect = (workClass?: string) => assignTaskWorker({ id: kind.kind, kind: kind.kind, workClass }, input, template, registry.workClasses, reader, compile, context, row => skipped.push(row));
  try {
    const model = (await inspect()).input.model!;
    const connection = await connected(template, model);
    if (typeof connection !== 'boolean') return connection;
    if (!connection) return missing('WORKER_MODEL_BINDING_MISMATCH', ['deckent', 'models', 'connect', ...flagWords('--scope', scopeId), '--connection', model.channelId, '--model', model.modelId]);
    // A ready first job can still miss another work class's preferred model on this same connection.
    const checked = new Set([candidates?.id]);
    for (const other of policy.classes) {
      if (gap()) break;
      const list = resolveWorkClassCandidates(policy, other);
      if (!list || checked.has(list.id)) continue;
      checked.add(list.id);
      try { await inspect(other.id); } catch (error) { if (!(error instanceof WorkerModelAdmissionError)) throw error; }
    }
    const old = gap(); return old ? diagnosis(true, old) : { ready: true, code: '', cli: [] };
  } catch (error) {
    if (!(error instanceof WorkerModelAdmissionError)) throw error;
    const cause = gap() ?? skipped.find(matches);
    if (cause && 'source' in cause) return diagnosis(false, cause);
    if (!cause && error.code === 'WORKER_ASSIGNMENT_NONE' && (skipped.some(row => row.reason === 'WORKER_CHANNEL_MISMATCH') || (!matching.length && channels.length))) {
      return missing('WORKER_CHANNEL_MISMATCH', ['deckent', 'models', 'connect', ...flagWords('--scope', scopeId), ...(selected.connectionId ? ['--connection', selected.connectionId] : [])]);
    }
    const candidate = candidates?.candidates.find(row => !isCandidateSelector(row) && matches(row));
    const target = cause ?? (candidate && !isCandidateSelector(candidate) ? candidate : undefined);
    const next = target ? ['deckent', 'models', 'connect', ...flagWords('--scope', scopeId), '--connection', target.channelId, '--model', target.modelId] : ['deckent', 'models', 'roles', '--scope', scopeId];
    const code = cause?.reason ?? error.code, channel = target?.channelId; // owner 139: no model picked for the person
    const cli = template.parameters['worker'] && channel && isWorkerActivationGap(code) ? ['deckent', 'models', 'connect', ...flagWords('--scope', scopeId), '--connection', channel]
      : cause?.reason === 'WORKER_MODEL_ROLE_REFUSED' ? ['deckent', 'models', 'roles', 'set', '--scope', scopeId, '--channel', cause.channelId, '--model', cause.modelId, '--tier', '<tier>', '--roles', '<roles>']
      : cause && ['WORKER_MODEL_UNKNOWN', 'WORKER_MODEL_RETIRED', 'WORKER_MODEL_NOT_CURRENT', 'WORKER_MODEL_ALIAS_REFUSED'].includes(cause.reason) ? ['deckent', 'models', '--scope', scopeId] : next;
    return missing(code, cli);
  }
}
