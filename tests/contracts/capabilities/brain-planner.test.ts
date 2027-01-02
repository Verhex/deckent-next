import { expect, it } from 'vitest';
import { CORE_WORK_CLASSES } from '#domain/index.js';
import { prepareBrainPrompt, parseBrainDraft, brainOutputDigest, brainPlannerConfigSchema } from '#capabilities/index.js';
import { snapshotKnownSecrets } from '#platform/index.js';
import { proposalFixture } from '../support/run-proposal.js';
const command = { schemaVersion: 1 as const, scopeId: 's', commandId: 'brain', intent: 'Plan a durable customer process' };
const { graph, budgetCeiling, requiredPermissions } = proposalFixture();
const draft = { graph, budgetCeiling, requiredPermissions };
it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '64'])('refuses invalid planner completion budget %j', maxCompletionTokens => {
  expect(brainPlannerConfigSchema.safeParse({ maxCompletionTokens }).success).toBe(false);
});
it('defaults to model behavior and inherited chat budget, with explicit validated choices', () => {
  expect(brainPlannerConfigSchema.parse({})).toMatchObject({ maxCompletionTokens: null, reasoning: 'model-default' });
  expect(brainPlannerConfigSchema.parse({ maxCompletionTokens: 64, reasoning: 'off' })).toMatchObject({ maxCompletionTokens: 64, reasoning: 'off' });
  expect(brainPlannerConfigSchema.safeParse({ reasoning: 'on' }).success).toBe(false);
});
it('uses a configured versioned template, actual catalogs and the same proposal JSON schema without model or authority literals', () => {
  const prompt = prepareBrainPrompt(command, CORE_WORK_CLASSES, { permissions: ['inspect'] }, { selected: { id: 'customer', version: 7 },
    templates: [{ id: 'customer', version: 7, instruction: 'Propose only', summaryChars: 200 }] });
  expect(prompt.template).toMatchObject({ id: 'customer', version: 7 }); expect(prompt.messages[0]!.content).toBe('Propose only');
  const user = JSON.parse(prompt.messages[1]!.content);
  expect(user.context.scopeId).toBe('s'); expect(user.context.context.permissions).toEqual(['inspect']);
  expect(user.schema.properties).toHaveProperty('graph'); expect(user.schema.properties).not.toHaveProperty('proposer');
  expect(brainOutputDigest(parseBrainDraft(JSON.stringify(draft)))).toHaveLength(64);
});
it('asks for and enforces the current graph version so typed work input is never planned on an older graph', () => {
  const user = JSON.parse(prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, {}).messages[1]!.content);
  expect(user.schema.properties.graph.properties.schemaVersion).toEqual({ type: 'number', const: graph.schemaVersion });
  const older = JSON.stringify({ ...draft, graph: { ...graph, schemaVersion: 3 } });
  expect(() => parseBrainDraft(older, undefined, { requireCurrentGraph: true }))
    .toThrow(expect.objectContaining({ code: 'BRAIN_GRAPH_INVALID', params: { rule: 'TASK_GRAPH_VERSION' } }));
  // Stored-proposal source verification keeps reading a valid older graph (no rejection after an upgrade).
  expect(parseBrainDraft(older).graph.schemaVersion).toBe(3);
});
it('offers workInput.maxTurns only when a supplied kind\'s worker supports a turn limit (live /do 2026-10-16: maxTurns on a Codex worker)', () => {
  const schemaFor = (context: unknown) => JSON.stringify(JSON.parse(prepareBrainPrompt(command, CORE_WORK_CLASSES, context, {}).messages[1]!.content).schema);
  const kind = (turnLimit: 'supported' | 'unsupported') => ({ kind: 'coding', profile: { id: 'p', version: 1 }, type: 'template', provider: 'x', turnLimit });
  expect(schemaFor({ kinds: [kind('unsupported')] })).not.toContain('"maxTurns"');
  expect(schemaFor({ kinds: [kind('unsupported'), { ...kind('supported'), kind: 'other' }] })).toContain('"maxTurns"');
  // A context without the capability field (older callers, prepared kinds only) keeps today's schema: no new refusal is introduced here.
  expect(schemaFor({})).toContain('"maxTurns"');
  expect(schemaFor({ kinds: [{ kind: 'ops', profile: { id: 'q', version: 1 }, type: 'prepared' }] })).toContain('"maxTurns"');
});
it('reads a reply that is exactly one Markdown code fence around the object; any other wrapping stays a json-stage failure', () => {
  const body = JSON.stringify(draft);
  expect(parseBrainDraft('```json\n' + body + '\n```')).toEqual(parseBrainDraft(body));
  expect(parseBrainDraft('  ```\n' + body + '\n```\n')).toEqual(parseBrainDraft(body));
  for (const input of ['Here is the plan:\n```json\n' + body + '\n```', '```json\n' + body, body + '\ntrailing text'])
    expect(() => parseBrainDraft(input)).toThrow(expect.objectContaining({ code: 'BRAIN_OUTPUT_INVALID', params: { stage: 'json' } }));
});
it.each(['missing', 'duplicate'])('refuses %s selected template instead of fallback', kind => {
  const row = { id: 'missing', version: 1, instruction: 'Propose', summaryChars: 200 };
  expect(() => prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'missing', version: 1 }, templates: kind === 'missing' ? [{ ...row, version: 2 }] : [row, row] }))
    .toThrow(expect.objectContaining({ code: 'BRAIN_TEMPLATE_UNAVAILABLE' }));
});
it.each([['not-json', 'json'], [JSON.stringify({ ...draft, approved: true }), 'schema']] as const)('stages %s failures without provider diagnostics', (input, stage) => {
  expect(() => parseBrainDraft(input)).toThrow(expect.objectContaining({ code: 'BRAIN_OUTPUT_INVALID', params: { stage } }));
});
it.each([
  ['TASK_GRAPH_CYCLE', { ...graph.tasks[0]!, dependencies: ['task'] }],
  ['TASK_CRITERION_DEFINITION_MISSING', { ...graph.tasks[0]!, acceptanceCriteria: ['invented'] }],
  ['TASK_DEPENDENCY_MISSING', { ...graph.tasks[0]!, dependencies: ['invented'] }],
] as const)('keeps safe graph rule %s without provider text', (rule, task) => {
  expect(() => parseBrainDraft(JSON.stringify({ ...draft, graph: { ...graph, tasks: [task] } })))
    .toThrow(expect.objectContaining({ code: 'BRAIN_GRAPH_INVALID', params: { rule } }));
});
it('defaults to v8 with explicit coding scope, file-state criteria, criterion ids and person language while keeping v1–v7 selectable', () => {
  const current = prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, {});
  expect(current.template).toMatchObject({ id: 'run-proposal', version: 8 });
  const instruction = current.messages[0]!.content;
  expect(instruction).toContain("In each coding task's workInput.scope.paths, include every path the person explicitly asked that task to change, and no others.");
  expect(instruction).toContain("For each entire subtree explicitly requested for change, use its directory path followed by /**.");
  expect(instruction).toContain('Omit paths given only as references or location hints, and paths excluded from change.');
  expect(instruction).toContain('If a change target is missing or ambiguous, request clarification through a new intent.');
  // B9 (worker v7, lane E): a coding criterion names the files' state, never a Git representation such as a rename record; v7 keeps its bytes.
  expect(instruction).toContain('For a coding task, say what must be true of the files (the paths and bytes that change, nothing else changed); do not ask for a Git representation such as a rename record.');
  const v7 = prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'run-proposal', version: 7 } });
  expect(v7.template.version).toBe(7); expect(v7.messages[0]!.content).toBe(instruction.replace(' For a coding task, say what must be true of the files (the paths and bytes that change, nothing else changed); do not ask for a Git representation such as a rename record.', ''));
  expect(instruction).toContain('copy its DECKENT-PLAN-CHALLENGE/1 line exactly at byte zero, then one LF and exactly one JSON object');
  expect(prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'run-proposal', version: 6 } }).template.version).toBe(6);
  expect(prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'run-proposal', version: 5 } }).template.version).toBe(5);
  expect(prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'run-proposal', version: 4 } }).template.version).toBe(4);
  expect(prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'run-proposal', version: 3 } }).template.version).toBe(3);
  expect(prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'run-proposal', version: 2 } }).template.version).toBe(2);
  const schema = JSON.parse(current.messages[1]!.content).schema;
  expect(schema.properties.graph.properties.tasks.items.properties.acceptanceCriteria.description).toContain('criterionDefinitions ids');
  const old = prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, { selected: { id: 'run-proposal', version: 1 } });
  expect(old.template.version).toBe(1);
  // D4: v5 names the person's language in the user message and asks for titles, tasks and criterion text in it; v4 and no language keep the old bytes.
  const user = (config: unknown, language?: string) => JSON.parse(prepareBrainPrompt(command, CORE_WORK_CLASSES, {}, config, undefined, language).messages[1]!.content);
  expect(user({}, 'tr').language).toBe('tr'); expect(user({ selected: { id: 'run-proposal', version: 4 } }, 'tr')).not.toHaveProperty('language'); expect(user({})).not.toHaveProperty('language');
  expect(instruction).toContain('workInput.title, workInput.task and criterionDefinitions description in that language');
});
it('masks both credential-shaped and known escaped secrets before model context, output graph or summary can retain them', () => {
  const secret = 'opaque"and\\quoted', known = snapshotKnownSecrets([{ name: 'FIXTURE', value: secret }]);
  const prompt = prepareBrainPrompt({ ...command, intent: 'api_key=sk-fixture ' + secret }, CORE_WORK_CLASSES, { notes: secret }, {}, known);
  expect(JSON.stringify(prompt.messages)).not.toContain('sk-fixture'); expect(prompt.messages[1]!.content).not.toContain(JSON.stringify(secret).slice(1, -1));
  expect(JSON.parse(prompt.messages[1]!.content).intent).toContain('[REDACTED]');
  const raw = JSON.stringify({ ...draft, graph: { ...graph, criterionDefinitions: [{ ...graph.criterionDefinitions[0]!, description: secret }] } });
  expect(() => parseBrainDraft(raw, known, { requireCurrentGraph: true })).toThrow(expect.objectContaining({
    code: 'WORK_TEXT_SECRET_REFUSED', params: { taskId: 'task', field: 'criterionDefinitions[0].description' } }));
  const parsed = parseBrainDraft(JSON.stringify({ ...draft, graph: { ...graph,
    criterionDefinitions: [{ ...graph.criterionDefinitions[0]!, description: secret }] } }), known);
  expect(parsed.graph.criterionDefinitions[0]!.description).toBe('‹secret:FIXTURE›');
});

it('never joins a configured secret in the model task id on a work refusal', () => {
  const known = snapshotKnownSecrets([{ name: null, value: 'samplevalue' }]);
  const raw = JSON.stringify({ ...draft, graph: { ...graph, tasks: [{ ...graph.tasks[0]!, id: 'sample\u0085value' }],
    criterionDefinitions: [{ ...graph.criterionDefinitions[0]!, description: 'samplevalue' }] } });
  expect(() => parseBrainDraft(raw, known, { requireCurrentGraph: true })).toThrow(expect.objectContaining({
    code: 'WORK_TEXT_SECRET_REFUSED', params: { taskId: '[REDACTED]', field: 'criterionDefinitions[0].description' } }));
});
