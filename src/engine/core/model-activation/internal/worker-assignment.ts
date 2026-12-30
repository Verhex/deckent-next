import { createHash } from 'node:crypto';
import { canonicalModelMaker, orderCatalogFamilies, catalogDefaultEffort, catalogPinModelEvidence, isCandidateSelector, MODEL_TIERS, resolveTaskWorkClass, resolveWorkClassCandidates, roleModelKey, WORK_CLASS_LIMITS,
  WORK_CLASS_WORKER_ROLE, WorkerEffortError, type CandidateSelector, type CatalogModel, type CatalogPinModelEvidence, type ExecutionProfileDefinition, type ModelRolePolicy, type ReasoningEffort,
  type WorkClassRegistry, type WorkInput, type WorkerAssignment, type WorkerAssignmentSkip, type TaskAgentSelection } from '#domain/index.js';
import { admitWorkerModels, activeRoleModels, checkModel, WorkerModelAdmissionError } from './worker-admission.js';
import type { ModelCatalogReader } from './catalog.js';
export interface WorkerAssignmentContext { readonly scopeId: string; readonly nowMs: number; readonly measured?: ReadonlySet<string> | undefined; readonly imageRefreshInProgress?: boolean; readonly roles: ModelRolePolicy; readonly agents?: ReadonlyMap<string, TaskAgentSelection> /* S8-1b */ }
/** A chosen candidate before effort selection; `seal` lacks only the effort level, which the one effort owner (selectWorkerEffort) decides. */
export type PendingWorkerAssignment = Readonly<{ input: WorkInput; model: CatalogModel; target: ReasoningEffort | null;
  seal: DistributiveOmit<WorkerAssignment, 'effort'> & Readonly<{ effortSource: WorkerAssignment['effort']['source'] }> }>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Tried = Readonly<{ index: number; channelId: string; modelId: string; effort: ReasoningEffort | undefined;
  roleRefused?: boolean; selector?: Readonly<{ roleRevision: string; expanded: number; position: number; expansionDigest: string }> }>;
const tierRank = (tier: typeof MODEL_TIERS[number]) => MODEL_TIERS.indexOf(tier);
function refusalDetails(skipped: readonly WorkerAssignmentSkip[]) {
  const shown = skipped.slice(0, WORK_CLASS_LIMITS.refusalSkippedShown);
  const gap = skipped.find(row => 'source' in row);
  if (gap && !shown.includes(gap)) shown[shown.length - 1] = gap;
  const text = shown.map(row => `${row.channelId}/${row.modelId}: ${row.reason}${'source' in row ? ` (CLI ≥ ${row.minCliVersion})` : ''}`).join('; ');
  return { skipped: text || '-', ...(skipped.length > shown.length && { skippedMore: skipped.length - shown.length }),
    ...(gap && { source: gap.source, cliVersion: gap.cliVersion }) };
}
/** Shared selector expansion for assignment and the same-login consent check. */
export function workerCandidatePool(reader: ModelCatalogReader, context: WorkerAssignmentContext) {
  const active = async (channelId: string, modelId: string) => (await reader.activation(context.scopeId, channelId, modelId))?.state === 'active';
  // Reads stay bounded by channels and roles, not rows: one catalog read per channel and one measured-row pass per role per assignment.
  const channelRows = new Map<string, Awaited<ReturnType<ModelCatalogReader['models']>>>();
  const rowsOf = async (channelId: string) => { let rows = channelRows.get(channelId); if (!rows) channelRows.set(channelId, rows = await reader.models(channelId)); return rows; };
  const roleRows = new Map<string, ReturnType<typeof activeRoleModels>>();
  function modelsFor(role: string) {
    if (!roleRows.has(role)) roleRows.set(role, activeRoleModels(context.roles, role, context.scopeId, reader, context.nowMs));
    return roleRows.get(role)!;
  }
  let workers: ReadonlySet<string> | undefined;
  const workerKeys = async () => workers ??= new Set((await modelsFor(WORK_CLASS_WORKER_ROLE)).map(roleModelKey));
  const membersOf = async (selector: CandidateSelector, tried: ReadonlySet<string>) => {
    const rows = await modelsFor(selector.role), allowed = await workerKeys();
    const eligible = new Map(rows.map(row => [roleModelKey(row), row]));
    const found: { channelId: string; modelId: string; model: CatalogModel; roleRefused: boolean }[] = [];
    // Family expansion includes inactive and role-refused rows so admission can explain a fallback.
    const channels = selector.channelIn ?? [...new Set(rows.map(row => row.channelId))];
    const members = selector.familyId === undefined ? rows
      : (await Promise.all(channels.map(rowsOf))).flat();
    for (const member of members) {
      const { channelId, modelId } = member, key = roleModelKey(member), row = eligible.get(key);
      if (tried.has(key) || (selector.channelIn && !selector.channelIn.includes(channelId))) continue;
      const roleRefused = !row || !allowed.has(key);
      if (selector.familyId === undefined && roleRefused) continue;
      if (row && (selector.minTier !== undefined || selector.maxTier !== undefined) && (row.tier === null
        || (selector.minTier !== undefined && tierRank(row.tier) < tierRank(selector.minTier)) || (selector.maxTier !== undefined && tierRank(row.tier) > tierRank(selector.maxTier)))) continue;
      const entry = 'model' in member ? member : (await rowsOf(channelId)).find(model => model.modelId === modelId);
      if (!entry) continue;
      const maker = canonicalModelMaker(entry.model);
      if (selector.makerIn !== undefined && (maker === null || !selector.makerIn.includes(maker))) continue;
      if (selector.makerNotIn !== undefined && (maker === null || selector.makerNotIn.includes(maker))) continue;
      if (selector.familyId === undefined && !await active(channelId, modelId)) continue;
      found.push({ channelId, modelId, model: entry.model, roleRefused });
    }
    return orderCatalogFamilies(found, selector.familyId);
  };
  const admissible = async (selector: CandidateSelector, template: { provider: string; cliVersion: string }) => {
    const ids: string[] = [];
    for (const member of await membersOf(selector, new Set())) {
      if (member.roleRefused) continue;
      try {
        await checkModel(reader, context.scopeId, selector.role, template.provider, template.cliVersion, member.channelId, member.modelId, context.nowMs);
        ids.push(member.modelId);
      } catch (error) { if (!(error instanceof WorkerModelAdmissionError)) throw error; }
    }
    return ids;
  };
  return { rowsOf, workerKeys, membersOf, admissible };
}

// Expand each selector once, prefer a warning-free admission, otherwise keep the first warned candidate.
export async function assignTaskWorker(task: Readonly<{ id: string; kind: string; workClass?: string | undefined }>, input: WorkInput,
  template: ExecutionProfileDefinition, registry: WorkClassRegistry | undefined, reader: ModelCatalogReader,
  compile: (template: ExecutionProfileDefinition, input: WorkInput, evidence?: CatalogPinModelEvidence) => ExecutionProfileDefinition,
  context: WorkerAssignmentContext, observeSkip?: (row: WorkerAssignmentSkip) => void): Promise<PendingWorkerAssignment> {
  const refuse = (code: 'WORKER_ASSIGNMENT_NO_CANDIDATES' | 'WORKER_ASSIGNMENT_NONE', workClass: string | null, skipped: readonly WorkerAssignmentSkip[] = []): never => {
    throw new WorkerModelAdmissionError(code, Object.freeze({ taskId: task.id, channelId: null, modelId: null, workClass: workClass ?? '-', ...refusalDetails(skipped) }));
  };
  let resolved;
  try { resolved = resolveTaskWorkClass(task.kind, task.workClass ?? input.workClass, registry); }
  catch (error) { if (error instanceof WorkerEffortError) throw new WorkerModelAdmissionError(error.code, { taskId: task.id, channelId: null, modelId: null }); throw error; }
  const { policy, workClass } = resolved;
  if (!workClass) return refuse('WORKER_ASSIGNMENT_NO_CANDIDATES', null);
  const list = resolveWorkClassCandidates(policy, workClass);
  if (!list) return refuse('WORKER_ASSIGNMENT_NO_CANDIDATES', workClass.id);
  const skipped: WorkerAssignmentSkip[] = [], tried = new Set<string>();
  let selection: { candidate: Tried; chosen: WorkInput; sawSelector: boolean; skippedCount: number } | undefined;
  const { rowsOf, workerKeys, membersOf } = workerCandidatePool(reader, context);
  let expandedTotal = 0, sawSelector = false;
  const expand = async (index: number, selector: CandidateSelector): Promise<readonly Tried[]> => {
    const found = await membersOf(selector, tried);
    expandedTotal += found.length;
    if (expandedTotal > WORK_CLASS_LIMITS.expandedCandidatesPerPolicy) throw new WorkerModelAdmissionError('WORKER_ASSIGNMENT_EXPANSION_LIMIT', { taskId: task.id, channelId: null, modelId: null, workClass: workClass.id });
    const expansionDigest = createHash('sha256').update(JSON.stringify([selector, context.roles.revision, found.map(row => [row.channelId, row.modelId])]), 'utf8').digest('hex');
    return found.map(({ channelId, modelId, roleRefused }, position) => ({ index, channelId, modelId, roleRefused, effort: selector.effort, selector: { roleRevision: context.roles.revision, expanded: found.length, position, expansionDigest } }));
  };
  candidates: for (const [index, declared] of list.candidates.entries()) {
    if (isCandidateSelector(declared)) sawSelector = true;
    const targets: readonly Tried[] = isCandidateSelector(declared) ? await expand(index, declared)
      : tried.has(roleModelKey(declared)) ? [] : [{ index, channelId: declared.channelId, modelId: declared.modelId, effort: declared.effort }];
    for (const candidate of targets) {
      const skip = (reason: string, detail?: { minCliVersion?: string; cliVersion?: string | null }) => {
        const row = Object.freeze({ index, channelId: candidate.channelId, modelId: candidate.modelId, reason,
          ...(detail?.minCliVersion && { minCliVersion: detail.minCliVersion, cliVersion: detail.cliVersion ?? null, source: context.measured?.has(task.id) ? 'measured' as const : 'recorded' as const }) });
        skipped.push(row); if (!selection) observeSkip?.(row);
      };
      // A different selector can require a different role for the same worker.
      const key = roleModelKey(candidate), worker = (await workerKeys()).has(key);
      if (!candidate.roleRefused || !worker) tried.add(key);
      if (candidate.roleRefused || !worker) { skip('WORKER_MODEL_ROLE_REFUSED'); continue; }
      const chosen: WorkInput = { ...input, model: { channelId: candidate.channelId, modelId: candidate.modelId, auxiliaryModelIds: [] } };
      const profile = compile(template, chosen, catalogPinModelEvidence((await rowsOf(candidate.channelId)).map(row => row.model), candidate.modelId));
      let warning;
      try { [warning] = await admitWorkerModels([{ taskId: task.id, profile }], context.scopeId, reader, context.nowMs, [], { imageRefreshInProgress: context.imageRefreshInProgress === true }); }
      catch (error) { if (!(error instanceof WorkerModelAdmissionError)) throw error; skip(error.code, error.detail); continue; }
      const accepted = { candidate, chosen, sawSelector, skippedCount: skipped.length };
      if (!warning) {
        // Only now is the first warned candidate (and everything tried after it) a confirmed skip.
        if (selection && observeSkip) for (const row of skipped.slice(selection.skippedCount)) observeSkip(row);
        selection = accepted; break candidates;
      }
      selection ??= accepted;
      skip(warning.code, warning.code === 'WORKER_IMAGE_REFRESHING' ? warning : undefined);
    }
  }
  if (!selection) return refuse('WORKER_ASSIGNMENT_NONE', workClass.id, skipped);
  skipped.length = selection.skippedCount;
  const { candidate, chosen } = selection;
  const entry = (await reader.models(candidate.channelId)).find(row => row.modelId === candidate.modelId);
  const activation = await reader.activation(context.scopeId, candidate.channelId, candidate.modelId);
  // The admission check above read the same rows; a row gone in between is an unknown state, never a silent next candidate.
  if (!entry || activation?.state !== 'active') throw new WorkerModelAdmissionError('WORKER_MODEL_NOT_ACTIVE', { taskId: task.id, channelId: candidate.channelId, modelId: candidate.modelId });
  const vendor = catalogDefaultEffort(entry.model), target = candidate.effort ?? vendor;
  const common = { workClass: workClass.id, workClassRevision: policy.revision,
    candidatePolicy: Object.freeze({ id: list.id, version: list.version }), candidateIndex: candidate.index, channelId: candidate.channelId, modelId: candidate.modelId,
    catalogRevision: entry.catalogRevision, modelRevision: entry.revision, activationRevision: activation.revision,
    effortSource: candidate.effort !== undefined ? 'candidate' as const : vendor !== null ? 'catalog' as const : 'cli-default' as const, skipped: Object.freeze(skipped) };
  const schemaVersion = skipped.some(row => 'source' in row) ? 3 : selection.sawSelector ? 2 : 1;
  const seal: PendingWorkerAssignment['seal'] = { schemaVersion, ...common, ...(candidate.selector ? { selector: Object.freeze({ ...candidate.selector }) } : {}) };
  return Object.freeze({ input: chosen, model: entry.model, target, seal: Object.freeze(seal) });
}
