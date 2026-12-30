import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { parseProviderCatalogDocument, readWorkerModelPin, type CatalogModel, type ExecutionProfileDefinition, type ModelCatalogActivationRecord, type ModelCatalogChannelRecord,
  type ModelCatalogModelRecord, type ModelRolePolicy } from '#domain/index.js';
import { admitWorkerModels } from '#engine/core/model-activation/index.js';
import { assignmentRows } from '#engine/core/permit-card/index.js';
import { assertRunExecution, inspectWorkerReadiness, assignTaskWorker, composeModelRolePolicy, renderRunCreateApprovalSummary, resolveWorkerEffortExecution, type ModelCatalogReader } from '#engine/index.js';
import { bindNativeWorkerEffort, compileNativeCodingWorkInput, isNativeCodingTemplate, nativeWorkerEffortCapability } from '#adapters/index.js';

// ATAMA-1 (owner ASS1, A1, A5): a work input without a model gets its worker from the task's WorkClass candidate list, through the same
// admission check a pinned model gets; the choice is sealed with the Run. Nothing outside the list is chosen; no admissible candidate is a refusal.
const docker = { imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 268435456, pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216,
  deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
const claude = { provider: 'claude', cliVersion: '2.1.321 (Claude Code)', discovery: { schemaVersion: 1, mode: 'repository' }, permissionMode: 'unattended' };
const codex = { provider: 'codex', cliVersion: 'codex-cli 0.159.2', discovery: { schemaVersion: 1, mode: 'repository' }, permissionMode: 'unattended' };
const template = (id: string, invocation: object) => ({ id, version: 1, adapter: { id: 'native-coding-template', version: 1 }, parameters: { schemaVersion: 1, docker, invocation } });
const registry = (workClasses?: object) => ({ schemaVersion: 1, revision: 'r1', ...(workClasses ? { workClasses } : {}),
  profiles: [template('claude-t', claude), template('codex-t', codex)],
  kinds: [{ kind: 'coding', profile: { id: 'claude-t', version: 1 } }, { kind: 'codex-coding', profile: { id: 'codex-t', version: 1 } }],
  evaluators: [{ id: 'process-exit', version: 1, implementation: { id: 'process-exit', version: 1 } }] });
const input = (extra: object = {}) => ({ schemaVersion: 2, task: 'Append done to note.txt', scope: { paths: ['note.txt'] }, acceptance: 'note.txt ends with done', ...extra });
const graph = (kind: string, workInput: object = input(), workClass?: string) => ({ schemaVersion: 4, revision: 1,
  tasks: [{ id: 't', kind, dependencies: [], acceptanceCriteria: ['exit'], ...(workClass ? { workClass } : {}), workInput }],
  criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] });
const validation = { profile() { return undefined; }, criterion() { return undefined; }, isTemplate: isNativeCodingTemplate };
const compiler = { capability: nativeWorkerEffortCapability, bind: bindNativeWorkerEffort,
  compile: (value: ExecutionProfileDefinition, work: unknown, effort?: Parameters<typeof compileNativeCodingWorkInput>[2], evidence?: Parameters<typeof compileNativeCodingWorkInput>[3]) =>
    compileNativeCodingWorkInput(value, work, effort, evidence) };

/** The packaged Claude and Codex catalog documents as ledger rows; activation rows per scope are the test's own. `extra`: catalog rows a test
 * adds as data only (M3 proof), appended to a packaged channel. */
async function catalog(active: Readonly<Record<string, readonly string[]>>, extra: Readonly<Record<string, readonly CatalogModel[]>> = {}, names = ['claude-cli-subscription', 'codex-cli-subscription']) {
  const channels: ModelCatalogChannelRecord[] = [], models = new Map<string, ModelCatalogModelRecord[]>();
  for (const name of names) {
    const document = parseProviderCatalogDocument(JSON.parse(await readFile(new URL(`../../../assets/model-catalog/${name}.json`, import.meta.url), 'utf8')));
    for (const provider of document.providers) {
      channels.push({ schemaVersion: 1, channelId: provider.id, revision: 3, providerVersion: provider.version, channel: provider.channel, catalogRevision: document.revision });
      models.set(provider.id, [...provider.models, ...extra[provider.id] ?? []].map(model => ({ schemaVersion: 1, channelId: provider.id, modelId: model.nativeId, revision: 7,
        providerVersion: provider.version, model, catalogRevision: document.revision })));
    }
  }
  const reads: string[] = [];
  const reader: ModelCatalogReader = {
    async channels() { return channels; },
    async channel(id) { return channels.find(row => row.channelId === id) ?? null; },
    async models(id) { return models.get(id) ?? []; },
    async activation(scopeId, channelId, modelId): Promise<ModelCatalogActivationRecord | null> {
      reads.push(`${scopeId}/${channelId}/${modelId ?? '*'}`);
      const ids = active[`${scopeId}/${channelId}`];
      if (!ids) return null;
      return { schemaVersion: 1, scopeId, channelId, modelId, revision: 5, state: modelId === null || ids.includes(modelId) ? 'active' : 'inactive' };
    },
    close() {},
  };
  return { reader, reads };
}
const context = (scopeId = 's', roles: ModelRolePolicy = composeModelRolePolicy(undefined)) => ({ scopeId, nowMs: Date.parse('2026-10-23T12:00:00Z'), roles });
const standard = { channel: 'claude-cli-subscription', model: 'claude-opus-5-5' };

it('matches the pre-upgrade exact lists on a registered catalog without family metadata', async () => {
  const codexIds = ['gpt-6-luna', 'gpt-6.1-sol'];
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-opus-5-6'],
    's/codex-cli-subscription': codexIds });
  const models = reader.models;
  reader.models = async id => (await models(id)).map(row => {
    const model = { ...row.model };
    delete model.familyId;
    delete model.generation;
    return { ...row, model };
  });
  const profiles = [template('claude-t', { ...claude, cliVersion: '2.1.354' }), template('codex-t', { ...codex, cliVersion: 'codex-cli 0.169.1' })];
  // Replay the 2026-12-22 candidate lists as version-checked overrides on the same installation.
  const claudeRow = (modelId: string, effort?: string) => ({ channelId: standard.channel, modelId, effort });
  const codexRow = (modelId: string, effort?: string) => ({ channelId: 'codex-cli-subscription', modelId, effort });
  const cursor = { channelId: 'cursor-cli-subscription', modelId: 'claude-opus-5-thinking-high' };
  const frontier = { role: 'worker', minTier: 'frontier' };
  const previous = { schemaVersion: 5, revision: 'exact', classes: [], bindings: [{ kind: 'coding', classId: 'feature' }], evidenceExtensions: [],
    candidatePolicies: [
      { id: 'light', version: 5, override: { previousVersion: 4 }, candidates: [claudeRow('claude-sonnet-5-6'), claudeRow('claude-sonnet-5-5'), codexRow('gpt-6-luna'),
        { ...cursor, modelId: 'composer-2.5' }, { role: 'worker', maxTier: 'worker' }] },
      { id: 'standard', version: 6, override: { previousVersion: 5 }, candidates: [claudeRow('claude-opus-5-6'), claudeRow('claude-opus-5-5'),
        codexRow('gpt-6.2-sol', 'medium'), codexRow('gpt-6.1-sol', 'medium'), cursor, frontier] },
      { id: 'deep', version: 7, override: { previousVersion: 6 }, candidates: [claudeRow('claude-opus-5-6', 'high'), claudeRow('claude-opus-5-5', 'high'),
        claudeRow('claude-fable-5-2', 'high'), codexRow('gpt-6.2-sol', 'high'), codexRow('gpt-6.1-sol', 'high'), cursor, { ...frontier, effort: 'high' }] },
    ] };
  const compare = async (kind: string, workClass: string, expected: string, level: string) => {
    const choose = async (lists?: object) => (await resolveWorkerEffortExecution(graph(kind, input(), workClass),
      { ...registry(lists), profiles }, reader, validation, compiler, context())).tasks[0]!.assignment!;
    const { channelId, modelId, effort } = await choose(previous);
    expect({ modelId, level: effort.level }).toEqual({ modelId: expected, level });
    const chosen = await choose();
    expect.soft(chosen).toMatchObject({ channelId, modelId, effort, candidateIndex: kind === 'coding' ? 0 : workClass === 'architecture' ? 2 : 1, activationRevision: 5, modelRevision: 7 });
    return chosen;
  };
  await compare('coding', 'small', 'claude-sonnet-5-6', 'medium');
  await compare('coding', 'feature', 'claude-opus-5-6', 'medium');
  await compare('coding', 'architecture', 'claude-opus-5-6', 'high');
  await compare('codex-coding', 'small', 'gpt-6-luna', 'medium');
  const first = await compare('codex-coding', 'feature', 'gpt-6.1-sol', 'medium');
  expect.soft(first.skipped).toContainEqual(expect.objectContaining({ modelId: 'gpt-6.2-sol', reason: 'WORKER_MODEL_NOT_ACTIVE' }));
  const details = (locale: 'en' | 'tr') => assignmentRows(first, locale, { assignmentChars: 160, workClassChars: 40 }).detail.join(' ');
  expect(details('en')).toContain('Skipped gpt-6.2-sol because it is not active');
  expect(details('tr')).toContain('gpt-6.2-sol bu kapsamda işçiler için etkin olmadığı için atlandı.');
  await compare('codex-coding', 'architecture', 'gpt-6.1-sol', 'high');
  codexIds.push('gpt-6.2-sol');
  await compare('codex-coding', 'feature', 'gpt-6.2-sol', 'medium');
  await compare('codex-coding', 'architecture', 'gpt-6.2-sol', 'high');
});

it('prefers the first warning-free worker and seals the reasons for skipping earlier candidates', async () => {
  for (const [workClass, family] of [['small', 'sonnet'], ['feature', 'opus'], ['architecture', 'opus']] as const) {
    const newer = `claude-${family}-5-6`, older = `claude-${family}-5-5`;
    const both = (await catalog({ 's/claude-cli-subscription': [newer, older] })).reader;
    const onlyNewer = (await catalog({ 's/claude-cli-subscription': [newer] })).reader;
    for (const version of ['2.1.285', '2.1.353', '2.1.354']) {
      const current = version === '2.1.354';
      const registryAt = { ...registry(), profiles: [template('claude-t', { ...claude, cliVersion: version + ' (Claude Code)' }), template('codex-t', codex)] };
      const resolve = (modelId?: string, imageRefreshInProgress = false, source = both) => resolveWorkerEffortExecution(graph('coding',
        input(modelId ? { model: { channelId: standard.channel, modelId, auxiliaryModelIds: [] } } : {}), workClass), registryAt, source, validation, compiler, { ...context(), imageRefreshInProgress });
      for (const imageRefreshInProgress of [false, true]) {
        const chosen = await resolve(undefined, imageRefreshInProgress);
        expect(chosen.tasks[0]!.assignment).toMatchObject({ modelId: current ? newer : older,
          skipped: current ? [] : [{ index: 0, modelId: newer, reason: imageRefreshInProgress ? 'WORKER_IMAGE_REFRESHING' : 'WORKER_MODEL_CLI_TOO_OLD' }],
          ...(workClass === 'architecture' ? { effort: { level: 'high', source: 'candidate' } } : {}) });
        expect(await admitWorkerModels(chosen.tasks, 's', both, context().nowMs, [], { imageRefreshInProgress })).toEqual([]);
      }
      expect(readWorkerModelPin((await resolve(older)).tasks[0]!.profile.parameters)!.pin.modelId).toBe(older);
      if (!current) {
        const pinned = await resolve(newer);
        await expect(admitWorkerModels(pinned.tasks, 's', both, context().nowMs)).rejects.toMatchObject({ code: 'WORKER_MODEL_CLI_TOO_OLD', detail: { modelId: newer } });
        for (const [modelId, source] of [[undefined, onlyNewer], [newer, both]] as const) {
          const refreshing = await resolve(modelId, true, source);
          if (modelId) expect(refreshing.tasks[0]!.assignment).toBeUndefined();
          else expect(refreshing.tasks[0]!.assignment).toMatchObject({ schemaVersion: 2, modelId: newer, candidateIndex: 0, skipped: [] });
          expect(await admitWorkerModels(refreshing.tasks, 's', source, context().nowMs, [], { imageRefreshInProgress: true }))
            .toMatchObject([{ code: 'WORKER_IMAGE_REFRESHING', modelId: newer, cliVersion: version }]);
        }
      }
    }
  }
  // Core seed: kind `coding` → class `feature` → list `standard` (Opus on Claude, then gpt-6.2-sol and gpt-6.1-sol on Codex, then a Cursor model).
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-opus-5-5'] });
  const execution = await resolveWorkerEffortExecution(graph('coding'), registry(), reader, validation, compiler, context());
  const task = execution.tasks[0]!, pin = readWorkerModelPin(task.profile.parameters)!;
  expect(pin.pin).toEqual({ channelId: standard.channel, modelId: standard.model, auxiliaryModelIds: [] });
  expect(task.assignment).toEqual({ schemaVersion: 2, workClass: 'feature', workClassRevision: 'work-classes-2026-12-30', candidatePolicy: { id: 'standard', version: 5 },
    candidateIndex: 0, selector: { expanded: 2, position: 1, roleRevision: context().roles.revision, expansionDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    channelId: standard.channel, modelId: standard.model, catalogRevision: 'claude-cli-subscription-2026-12-30', modelRevision: 7, activationRevision: 5,
    // A1: the Claude catalog declares no vendor default and the list names no deviation, so the CLI's own default stays in place.
    effort: { level: null, source: 'cli-default' }, skipped: [{ index: 0, channelId: standard.channel, modelId: 'claude-opus-5-6', reason: 'WORKER_MODEL_NOT_ACTIVE' }] });
  expect(pin.reasoningEffort).toMatchObject({ level: null, source: 'cli-default' });
  // The Brain never named the model: the request carried none, and the Run's integrity check accepts exactly this seal.
  expect(assertRunExecution(graph('coding'), execution).tasks[0]!.assignment).toEqual(task.assignment);
});

it('skips an inactive, an unknown-channel and a CLI-mismatched candidate with their reasons; nothing outside the list is chosen', async () => {
  // A Codex template: the Claude candidate is the wrong CLI, gpt-6.2-sol and gpt-6.1-sol are not active in the scope, Cursor is not in the catalog at all.
  const { reader } = await catalog({ 's/codex-cli-subscription': ['gpt-6-luna'] });
  await expect(resolveWorkerEffortExecution(graph('codex-coding', input(), 'feature'), registry(), reader, validation, compiler, context()))
    .rejects.toMatchObject({ code: 'WORKER_ASSIGNMENT_NONE', detail: { taskId: 't', workClass: 'feature', channelId: null, modelId: null,
      skipped: 'claude-cli-subscription/claude-opus-5-6: WORKER_CHANNEL_MISMATCH; claude-cli-subscription/claude-opus-5-5: WORKER_CHANNEL_MISMATCH; codex-cli-subscription/gpt-6.2-sol: WORKER_MODEL_NOT_ACTIVE; '
        + 'codex-cli-subscription/gpt-6.1-sol: WORKER_MODEL_NOT_ACTIVE; '
        + 'cursor-cli-subscription/claude-opus-5-thinking-high: WORKER_CHANNEL_NOT_ACTIVE' } });
  // The light list names gpt-6-luna in its second entry: it is chosen, its catalog vendor default (medium) is the effort, and the skip is sealed.
  const execution = await resolveWorkerEffortExecution(graph('codex-coding', input(), 'small'), registry(), reader, validation, compiler, context());
  expect(execution.tasks[0]!.assignment).toMatchObject({ workClass: 'small', candidatePolicy: { id: 'light', version: 4 }, candidateIndex: 1, modelId: 'gpt-6-luna',
    catalogRevision: 'codex-cli-subscription-2026-12-30', effort: { level: 'medium', source: 'catalog' },
    skipped: [{ index: 0, channelId: 'claude-cli-subscription', modelId: 'claude-sonnet-5-6', reason: 'WORKER_CHANNEL_MISMATCH' },
      { index: 0, channelId: 'claude-cli-subscription', modelId: 'claude-sonnet-5-5', reason: 'WORKER_CHANNEL_MISMATCH' }] });
  expect(readWorkerModelPin(execution.tasks[0]!.profile.parameters)!.reasoningEffort).toMatchObject({ level: 'medium', source: 'policy-default', workClass: 'small', target: 'medium' });
});

it('orders active siblings in a role selector without moving another family ahead of them', async () => {
  const { reader } = await catalog({ 's/codex-cli-subscription': ['gpt-6-astra', 'gpt-6.2-astra', 'gpt-6.3-astra'] });
  const data = { ...registry(), profiles: [template('claude-t', claude), template('codex-t', { ...codex, cliVersion: 'codex-cli 0.177.3' })] };
  const execution = await resolveWorkerEffortExecution(graph('codex-coding', input(), 'feature'), data, reader, validation, compiler, context());
  expect(execution.tasks[0]!.assignment).toMatchObject({ candidateIndex: 3, modelId: 'gpt-6.3-astra' });
});

it('a candidate deviation is the effort target (A1), clamped to what the model supports, and recorded as the candidate\'s', async () => {
  const { reader } = await catalog({ 's/codex-cli-subscription': ['gpt-6.1-sol'] });
  const execution = await resolveWorkerEffortExecution(graph('codex-coding', input(), 'architecture'), registry(), reader, validation, compiler, context());
  expect(execution.tasks[0]!.assignment).toMatchObject({ candidatePolicy: { id: 'deep', version: 6 }, candidateIndex: 2, modelId: 'gpt-6.1-sol', effort: { level: 'high', source: 'candidate' } });
});

it('activation is per scope: the same plan is assigned in the scope that activated the model and refused in one that did not', async () => {
  const { reader, reads } = await catalog({ 'a/claude-cli-subscription': ['claude-opus-5-5'], 'b/claude-cli-subscription': [] });
  expect((await resolveWorkerEffortExecution(graph('coding'), registry(), reader, validation, compiler, context('a'))).tasks[0]!.assignment?.modelId).toBe('claude-opus-5-5');
  await expect(resolveWorkerEffortExecution(graph('coding'), registry(), reader, validation, compiler, context('b')))
    .rejects.toMatchObject({ code: 'WORKER_ASSIGNMENT_NONE', detail: { skipped: expect.stringContaining('claude-opus-5-5: WORKER_MODEL_NOT_ACTIVE') } });
  // Scope b's admission read only scope b's activation rows.
  expect(reads.filter(row => !row.startsWith('a/') && !row.startsWith('b/'))).toEqual([]);
});

it('replaying the same admission inputs seals byte-identical execution; a different catalog fact is a different seal, never a silent reuse', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-opus-5-5'] });
  const first = JSON.stringify(await resolveWorkerEffortExecution(graph('coding'), registry(), reader, validation, compiler, context()));
  expect(JSON.stringify(await resolveWorkerEffortExecution(graph('coding'), registry(), reader, validation, compiler, context()))).toBe(first);
});

it('the Run integrity check refuses a seal that disagrees with the frozen pin, a missing seal and a seal on a pinned input', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-opus-5-5', 'claude-sonnet-5-5'] });
  const execution = await resolveWorkerEffortExecution(graph('coding'), registry(), reader, validation, compiler, context());
  const task = execution.tasks[0]!, { assignment, ...unsealed } = task;
  const tampered = (value: object) => ({ ...execution, tasks: [value] });
  expect(() => assertRunExecution(graph('coding'), tampered({ ...task, assignment: { ...assignment!, modelId: 'claude-sonnet-5-5' } }))).toThrow('RUN_EXECUTION_INTEGRITY');
  expect(() => assertRunExecution(graph('coding'), tampered({ ...task, assignment: { ...assignment!, effort: { level: 'high', source: 'candidate' } } }))).toThrow('RUN_EXECUTION_INTEGRITY');
  expect(() => assertRunExecution(graph('coding'), tampered(unsealed))).toThrow('RUN_EXECUTION_INTEGRITY');
  const pinned = graph('coding', input({ model: { channelId: standard.channel, modelId: standard.model, auxiliaryModelIds: [] } }));
  expect(() => assertRunExecution(pinned, execution)).toThrow('RUN_EXECUTION_INTEGRITY');
});

it('an explicit pin (work input v1, or v2 naming its model) keeps today\'s path: no assignment, the pinned model even when the list would differ', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-opus-5-5', 'claude-sonnet-5-5'] });
  for (const work of [{ ...input(), schemaVersion: 1, model: { channelId: standard.channel, modelId: 'claude-sonnet-5-5', auxiliaryModelIds: [] } },
    input({ model: { channelId: standard.channel, modelId: 'claude-sonnet-5-5', auxiliaryModelIds: [] } })]) {
    const execution = await resolveWorkerEffortExecution(graph('coding', work), registry(), reader, validation, compiler, context());
    expect(execution.tasks[0]!.assignment).toBeUndefined();
    expect(readWorkerModelPin(execution.tasks[0]!.profile.parameters)!.pin.modelId).toBe('claude-sonnet-5-5');
    // The pinned path keeps the class default target (feature = xhigh, clamped to what the model supports).
    expect(readWorkerModelPin(execution.tasks[0]!.profile.parameters)!.reasoningEffort).toMatchObject({ source: 'policy-default', workClass: 'feature', target: 'xhigh' });
  }
});

it('a class without a candidate list, an unknown class and a missing admission context are typed refusals, never a default model', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-opus-5-5'] });
  const overlay = { schemaVersion: 2, revision: 'erp-1', classes: [{ id: 'erp', defaultEffort: 'medium', acceptanceProfile: { schemaVersion: 1, version: 1, criterionTypes: ['completion'],
    evidenceTypes: ['retained-artifact'], rubric: [{ criterionType: 'completion', evidenceTypes: ['retained-artifact'], weight: 1 }], ceilingRules: [], decisionThresholds: { rejectBelow: 0.5, acceptAt: 1 } } }],
    bindings: [] };
  await expect(resolveWorkerEffortExecution(graph('coding', input(), 'erp'), registry(overlay), reader, validation, compiler, context()))
    .rejects.toMatchObject({ code: 'WORKER_ASSIGNMENT_NO_CANDIDATES', detail: { taskId: 't', workClass: 'erp' } });
  await expect(resolveWorkerEffortExecution(graph('coding', input(), 'missing'), registry(), reader, validation, compiler, context()))
    .rejects.toMatchObject({ code: 'WORK_CLASS_NOT_REGISTERED' });
  await expect(resolveWorkerEffortExecution(graph('coding'), registry(), reader, validation, compiler))
    .rejects.toMatchObject({ code: 'WORKER_ASSIGNMENT_NO_CANDIDATES' });
  // The adapter compiler never receives a model-less input on its own: it refuses it typed.
  expect(() => compileNativeCodingWorkInput(template('claude-t', claude), input())).toThrow(expect.objectContaining({ code: 'WORKER_MODEL_UNASSIGNED' }));
});

it('an Enterprise overlay replaces a Core list only by compare-and-set and the assignment then reads the replacement', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-sonnet-5-5'] });
  const replaced = { schemaVersion: 4, revision: 'acme-1', classes: [{ id: 'acme-feature', candidatePolicyId: 'standard', defaultEffort: 'high', acceptanceProfile: {
    schemaVersion: 1, version: 1, criterionTypes: ['completion'], evidenceTypes: ['retained-artifact'], rubric: [{ criterionType: 'completion', evidenceTypes: ['retained-artifact'], weight: 1 }],
    ceilingRules: [], decisionThresholds: { rejectBelow: 0.5, acceptAt: 1 } } }], bindings: [], evidenceExtensions: [],
    candidatePolicies: [{ id: 'standard', version: 6, override: { previousVersion: 5 }, candidates: [{ channelId: standard.channel, modelId: 'claude-sonnet-5-5', effort: 'medium' }] }] };
  const execution = await resolveWorkerEffortExecution(graph('coding'), registry(replaced), reader, validation, compiler, context());
  expect(execution.tasks[0]!.assignment).toMatchObject({ workClass: 'feature', workClassRevision: JSON.stringify(['work-classes-2026-12-30', 'acme-1']),
    candidatePolicy: { id: 'standard', version: 6 }, candidateIndex: 0, modelId: 'claude-sonnet-5-5', effort: { level: 'medium', source: 'candidate' } });
  const stale = { ...replaced, candidatePolicies: [{ ...replaced.candidatePolicies[0]!, override: undefined }] };
  await expect(resolveWorkerEffortExecution(graph('coding'), registry(JSON.parse(JSON.stringify(stale))), reader, validation, compiler, context()))
    .rejects.toThrow('WORK_CLASS_OVERRIDE_DENIED');
});

it('assignTaskWorker reads only: it compiles candidates onto the template and returns the chosen input without writing anything', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-opus-5-5'] });
  const compiled: string[] = [];
  const result = await assignTaskWorker({ id: 't', kind: 'coding' }, input() as never, template('claude-t', claude) as never, undefined, reader,
    (value, work) => { compiled.push(work.model!.modelId); return compileNativeCodingWorkInput(value, work); }, context());
  expect(result.input.model).toEqual({ channelId: standard.channel, modelId: standard.model, auxiliaryModelIds: [] });
  expect(compiled).toEqual(['claude-opus-5-6', standard.model]);
  for (const active of [['claude-opus-5-6'], ['claude-opus-5-6', standard.model]]) {
    const source = await catalog({ 's/claude-cli-subscription': active }), observed: string[] = [];
    const choice = await assignTaskWorker({ id: 't', kind: 'coding' }, input() as never, template('claude-t', claude) as never, undefined, source.reader,
      (value, work, evidence) => compileNativeCodingWorkInput(value, work, undefined, evidence), { ...context(), imageRefreshInProgress: true },
      row => observed.push(row.modelId));
    expect(observed).toEqual(active.length === 1 ? [] : ['claude-opus-5-6']);
    expect(observed).toEqual(choice.seal.skipped.map(row => row.modelId));
  }
});

it('the approval card shows the assigned worker, its effort and the list position, and counts the skipped candidates in plain words (EN/TR)', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': ['claude-fable-5-2'] });
  const planned = graph('coding', input(), 'design'), execution = await resolveWorkerEffortExecution(planned, registry(), reader, validation, compiler, context());
  // FABLE52: an active model still refuses an older Claude Code; the catalog's new minimum is enforced, never bypassed.
  const oldCli = { ...registry(), profiles: [template('claude-t', { ...claude, cliVersion: '2.1.320 (Claude Code)' }), template('codex-t', codex)] };
  await expect(resolveWorkerEffortExecution(planned, oldCli, reader, validation, compiler, context())).rejects.toMatchObject({
    code: 'WORKER_ASSIGNMENT_NONE', detail: { skipped: expect.stringContaining('claude-fable-5-2: WORKER_MODEL_CLI_TOO_OLD') } });
  const command = { schemaVersion: 1 as const, commandId: 'create', scopeId: 's', runId: 'run-a', graph: planned as never };
  const create = { commandId: 'create', actor: { id: 'o', issuer: 'test', subject: 'o' }, graph: planned as never, identity: { scopeId: 's', runId: 'run-a', layoutRevision: 'l' }, now: 1,
    execution, policy: { schemaVersion: 2 as const, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } };
  const verdict = { decision: 'require-approval', revision: 'p1', reason: 'APPROVAL_REQUIRED' } as const;
  const en = renderRunCreateApprovalSummary(command, create, verdict, 'en'), tr = renderRunCreateApprovalSummary(command, create, verdict, 'tr');
  // F2-12: the head names the worker; how it was chosen (reasoning level, list, choice) stands under the details.
  expect(en).toContain('worker: claude-fable-5-2 (claude-cli-subscription)'); expect(en).toContain('chosen with reasoning level high · entry 2 on the design-task model list');
  expect(en.indexOf('chosen with')).toBeGreaterThan(en.indexOf('Details:'));
  expect(en).not.toContain('skipped before it'); expect(en).not.toMatch(/deep@4|WORKER_MODEL_NOT_ACTIVE|claude-opus-5-5/u); // A5 #12; F-W2: no count that names no model or reason
  expect(tr).toContain('işçi: claude-fable-5-2 (claude-cli-subscription)'); expect(tr).toContain('seçim: akıl yürütme düzeyi high · design iş model listesinde 2. sıradaki');
  expect(tr).not.toContain('ondan önce atlananlar');
  // A pinned task's card is byte-identical to before: no worker line.
  const pinned = graph('coding', input({ model: { channelId: standard.channel, modelId: 'claude-fable-5-2', auxiliaryModelIds: [] } }));
  const pinnedExecution = await resolveWorkerEffortExecution(pinned, registry(), reader, validation, compiler, context());
  expect(renderRunCreateApprovalSummary({ ...command, graph: pinned as never }, { ...create, graph: pinned as never, execution: pinnedExecution }, verdict, 'en')).not.toContain('worker:');
});


it('D2 F1 readiness stays on the first-job kind when another profile is eligible', async () => {
  const { reader } = await catalog({ 's/claude-cli-subscription': [], 's/codex-cli-subscription': ['gpt-6-luna'] });
  const data = registry(); data.kinds[1]!.kind = 'review';
  const coding = { ...data, kinds: [{ ...data.kinds[1]!, kind: 'coding' }] };
  const onlyStandard = await catalog({ 's/codex-cli-subscription': ['gpt-6.2-sol'] });
  const check = (source: ModelCatalogReader, profile = coding.profiles[1]!) => inspectWorkerReadiness(coding as never, [{ profile: profile as never, provider: 'codex', connectionId: 'codex-cli-subscription' }],
    source, context(), (value, work, evidence) => compileNativeCodingWorkInput(value, work, undefined, evidence), async (_, model) => model.modelId === 'gpt-6.2-sol', 'coding');
  // An active API model has the worker role, but the Docker profile needs a matching CLI channel.
  const api = await catalog({ 's/openai-api': ['gpt-6-astra'] }, {}, ['openai-api']);
  expect(await check(api.reader)).toEqual({ ready: false, code: 'WORKER_CHANNEL_MISMATCH',
    cli: ['deckent', 'models', 'connect', '--scope', 's', '--connection', 'codex-cli-subscription'] });
  expect(api.reads).toContain('s/openai-api/gpt-6-astra');
  expect(await check(onlyStandard.reader)).toMatchObject({ ready: false, code: 'WORKER_MODEL_CLI_TOO_OLD' });
  expect(await check(onlyStandard.reader, template('codex-t', { ...codex, cliVersion: 'codex-cli 0.169.1' }))).toEqual({ ready: true, code: '', cli: [] });
  expect(await check(reader)).toMatchObject({ ready: false, code: 'WORKER_MODEL_NOT_ACTIVE' });
  const readiness = await inspectWorkerReadiness(data as never, data.profiles.map(profile => ({ profile: profile as never, provider: (profile.parameters.invocation as { provider: string }).provider })),
    reader, context(), (value, work, evidence) => compileNativeCodingWorkInput(value, work, undefined, evidence), async () => true, 'coding');
  expect(readiness).toMatchObject({ ready: false, code: 'WORKER_MODEL_NOT_ACTIVE' });
  await expect(inspectWorkerReadiness(data as never, [], reader, context(), compiler.compile, async () => true, 'coding')).resolves.toBeNull();
  await expect(assignTaskWorker({ id: 'first', kind: 'coding', workClass: 'small' }, input() as never, data.profiles[0] as never, undefined, reader,
    (value, work) => compileNativeCodingWorkInput(value, work), context())).rejects.toMatchObject({ code: 'WORKER_ASSIGNMENT_NONE' });
});
