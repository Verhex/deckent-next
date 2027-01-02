import { assertWorkGraph, workFields } from '#capabilities/core/work-text/index.js';
import { persistedString, persistedInteger, exactModelIdSchema, MODEL_ROLE_LIMITS, brainPlanCommandSchema, runProposalSchema, validateTaskGraph, TaskGraphError, TASK_GRAPH_SCHEMA_VERSION, WORK_INPUT_ASSIGNED_SCHEMA_VERSION, identitySchema, encodeCommandProjection, type EvaluatorDefinition, type BrainPlanCommand, type WorkClassPolicy } from '#domain/index.js';
import { toInputJsonSchema, ErrorRegistry, finishRecordStream, projectJsonStrings, hasSecret, redactJsonFields, redactForRecord, sha256, type KnownSecretSnapshot } from '#platform/index.js';
import { z } from 'zod';
import { installedEvaluatorParameters } from '#capabilities/core/evaluation-evidence/index.js';
import { brainContextLimitsSchema } from './internal/context.js';
import templates from './internal/templates.json' with { type: 'json' };
const selected = z.strictObject({ id: identitySchema, version: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) });
/** `modelAssignment: 'system'` (ATAMA-1, owner ASS1): the plan names tasks and WorkClasses only; the worker comes from the WorkClass candidate
 * list at admission. Absent = the earlier contract, where the plan pinned a worker model (v1/v2 rows keep their bytes and digest). */
const template = selected.extend({ instruction: persistedString(z.string().min(1).max(16_384)), summaryChars: persistedInteger().min(1).max(1024),
  modelAssignment: z.enum(['brain', 'system']).optional(),
  /** S4B-6: the planning context version the template is written for. Absent = 2 (v1–v3 rows keep their bytes and digest); 3 adds `memory`. */
  contextVersion: z.literal(3).optional(),
  /** D4 (owner 2026-11-06): the user message names the person's `language` (v5). A goal for the model, not a guarantee; keys and ids unchanged. Absent = earlier bytes. */
  personLanguage: z.literal(true).optional() }).strict();
type BrainReasoning = 'model-default' | 'off';
const reasoning = z.enum(templates.reasoningModes as [BrainReasoning, ...BrainReasoning[]]);
export const brainPlannerConfigSchema = z.strictObject({ schemaVersion: z.literal(1).prefault(1),
  selected: selected.prefault(templates.selected), templates: z.array(template).min(1).max(256).prefault(z.array(template).parse(templates.templates)),
  maxCompletionTokens: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).nullable().prefault(templates.maxCompletionTokens),
  reasoning: reasoning.prefault(reasoning.parse(templates.reasoning)),
  context: brainContextLimitsSchema,
  /** f3 (owner Q-H4): a planning call the subscription refuses for quota waits visibly until the known reset plus `marginMs` only when that is at
   * most `maxWaitMs` away, and plans again as a new derived attempt; `maxAttempts` counts the first call. 0 ms or 1 attempt: never wait. A short
   * wait by definition: both times stay within the registry ceiling (which also keeps one timer delay inside its limit). */
  quotaWait: z.strictObject({ maxWaitMs: persistedInteger().nonnegative().max(templates.quotaWaitCeilingMs), marginMs: persistedInteger().nonnegative().max(templates.quotaWaitCeilingMs),
    maxAttempts: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) }).prefault(templates.quotaWait),
  /** D-02 (lead GO 2026-10-28, Jev c97aa511): corrective re-plans after a correctable validation refusal (0 disables; registry ceiling). */
  correctionRetries: persistedInteger().min(0).max(templates.correctionRetriesCeiling).prefault(templates.correctionRetries),
  /** R9b (owner D3, 2026-11-06): the person's own Brain model, an exact catalog reference; a project value wins over the user's. Absent: the Brain
   * tries the chat model. The tier/role gate still decides; nothing ever chooses another model. Additive optional key (schemaVersion stays 1). */
  reference: brainPlanCommandSchema.unwrap().shape.reference, // the plan command's own exact-reference contract
  /** Owner 2026-11-06 ("can be Brain", default on): catalog models (channel id, exact model id) the person switched off as Brain. They are not
   * offered as Brain and never plan; nothing else about the model changes. Additive optional key (schemaVersion stays 1); arrays replace per layer. */
  excluded: z.array(z.strictObject({ channelId: identitySchema, modelId: exactModelIdSchema })).max(MODEL_ROLE_LIMITS.models)
    .refine(rows => new Set(rows.map(row => JSON.stringify([row.channelId, row.modelId]))).size === rows.length).optional(),
});
export const brainModelSwitchedOff = (config: unknown, target: Readonly<{ channelId: string; modelId: string }>) =>
  (brainPlannerConfigSchema.parse(config ?? {}).excluded ?? []).some(row => row.channelId === target.channelId && row.modelId === target.modelId);
/** D-02: the model-facing correction text (registry data): `{error}` the refusal, `{answer}` the previous answer, `{kinds}` the registered kinds. */
export const BRAIN_CORRECTION_TEMPLATE: string = templates.correction;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type BrainPlannerConfig = z.infer<typeof brainPlannerConfigSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const brainDraftSchema = runProposalSchema.unwrap().pick({ graph: true, budgetCeiling: true, requiredPermissions: true }).strict().readonly();
export { boundBrainContext } from './internal/context.js';
export type { BrainRegistryContext, BrainMemoryContext, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ BrainMemoryEntry } from './internal/context.js';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type BrainDraft = z.infer<typeof brainDraftSchema>;
export const prepareBrainEvaluatorParameters = (evaluator: EvaluatorDefinition) => toInputJsonSchema(installedEvaluatorParameters(evaluator));
const redactJson = (input: unknown, known?: KnownSecretSnapshot) => redactJsonFields(input, text => redactForRecord(text, known));
export function brainInputDigest(command: BrainPlanCommand, known?: KnownSecretSnapshot): string {
  return sha256(encodeCommandProjection('brain-input:1', { ...command, intent: redactForRecord(command.intent, known) }));
}
/** The draft schema shown to the model. The graph contract still reads older versions (stored proposals), but a NEW plan must use the
 * current graph version: an older one cannot carry typed work input (live /do 2026-10-13: a v2 plan with workInput was refused). */
function brainDraftJsonSchema(turnLimit: boolean, systemAssignment: boolean) {
  const schema = toInputJsonSchema(brainDraftSchema) as { properties?: { graph?: { properties?: Record<string, unknown> } } };
  const graph = schema.properties?.graph?.properties;
  if (graph) graph['schemaVersion'] = { type: 'number', const: TASK_GRAPH_SCHEMA_VERSION };
  // ATAMA-1: the model is offered only the work input version that leaves the worker to the system, without model or effort fields.
  if (systemAssignment) systemWorkInputSchema(graph);
  // No supplied kind's worker can honour a turn limit: the model is not offered `workInput.maxTurns` at all (live /do 2026-10-16 planned
  // maxTurns for a Codex worker). The draft contract still accepts it, so a stored proposal keeps parsing; creation refuses it typed.
  if (!turnLimit) dropProperty(schema, 'maxTurns');
  return schema;
}
function dropProperty(node: unknown, name: string): void {
  if (Array.isArray(node)) { node.forEach(value => dropProperty(value, name)); return; }
  if (!node || typeof node !== 'object') return;
  const record = node as Record<string, unknown>, properties = record['properties'];
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) delete (properties as Record<string, unknown>)[name];
  if (Array.isArray(record['required'])) record['required'] = (record['required'] as unknown[]).filter(value => value !== name);
  Object.values(record).forEach(value => dropProperty(value, name));
}
function systemWorkInputSchema(graph: Record<string, unknown> | undefined): void {
  const items = (graph?.['tasks'] as { items?: { properties?: Record<string, unknown> } } | undefined)?.items?.properties;
  const union = items?.['workInput'] as { anyOf?: { properties?: Record<string, { const?: unknown }>; required?: string[] }[] } | undefined;
  const branch = union?.anyOf?.find(row => row.properties?.['schemaVersion']?.const === WORK_INPUT_ASSIGNED_SCHEMA_VERSION);
  if (!items || !branch?.properties) throw ErrorRegistry.createError('BRAIN_TEMPLATE_UNAVAILABLE');
  for (const name of ['model', 'effort']) delete branch.properties[name];
  branch.required = (branch.required ?? []).filter(name => name !== 'model' && name !== 'effort');
  items['workInput'] = branch;
}
/** The configured template the next plan uses; a missing or ambiguous selection is refused, never a fallback. */
export function selectedBrainTemplate(configInput: unknown) {
  const config = brainPlannerConfigSchema.parse(configInput), chosen = config.templates.filter(row => row.id === config.selected.id && row.version === config.selected.version);
  if (chosen.length !== 1) throw ErrorRegistry.createError('BRAIN_TEMPLATE_UNAVAILABLE');
  return chosen[0]!;
}
/** A turn limit is offered only when at least one supplied kind's worker supports it; unknown context offers it (no new refusal). */
function supportsTurnLimit(context: unknown): boolean {
  const kinds = (context as { kinds?: readonly { turnLimit?: string }[] } | null)?.kinds;
  if (!Array.isArray(kinds) || !kinds.some(row => row.turnLimit !== undefined)) return true;
  return kinds.some(row => row.turnLimit === 'supported');
}
export function prepareBrainPrompt(command: BrainPlanCommand, policy: WorkClassPolicy, context: unknown, configInput: unknown, known?: KnownSecretSnapshot, language?: string) {
  const config = brainPlannerConfigSchema.parse(configInput), chosenTemplate = selectedBrainTemplate(config), intent = redactForRecord(command.intent, known);
  const modelAssignment = chosenTemplate.modelAssignment ?? 'brain';
  const projected = JSON.stringify(redactJson({ scopeId: command.scopeId, workClasses: brainWorkClassView(policy), context }, known));
  const bytes = new TextEncoder().encode(projected).length;
  if (bytes > config.context.maxBytes) throw ErrorRegistry.createError('BRAIN_CONTEXT_TOO_LARGE', { params: { limit: config.context.maxBytes, observed: bytes, unit: 'bytes' } });
  return Object.freeze({ template: { id: chosenTemplate.id, version: chosenTemplate.version,
    digest: sha256(encodeCommandProjection('brain-template:1', chosenTemplate)) }, summaryChars: chosenTemplate.summaryChars, modelAssignment,
    inputDigest: brainInputDigest(command, known), contextDigest: sha256(projected), intent,
    messages: [{ role: 'system' as const, content: redactForRecord(chosenTemplate.instruction, known) },
      { role: 'user' as const, content: JSON.stringify({ intent, ...(chosenTemplate.personLanguage && language ? { language } : {}), context: JSON.parse(projected) as unknown,
        schema: brainDraftJsonSchema(supportsTurnLimit(context), modelAssignment === 'system') }) }] });
}
/** A reply that is exactly one Markdown code fence around the object (```json … ``` or ``` … ```) is read as its body; anything else is
 * parsed as given. Models add the fence despite the instruction (live /do 2026-10-16, stage json); no other repair is attempted. */
const FENCED = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/u;
function unfence(text: string): string {
  const match = FENCED.exec(text.trim());
  return match ? match[1]! : text;
}
/** The WorkClass vocabulary the Brain plans with: class ids (and parent), each class's planning description (F2-11), the default effort a v1/v2 template may name, the criterion and
 * evidence types a declared criterion acceptance may use, the kind bindings, evidence extensions and advisory permission vocabulary. The
 * acceptance scoring (rubric weights, ceiling rules, thresholds), the proposal-admission risk/standing grant, the silence policy and the
 * worker candidate lists never enter the planning context: the plan is judged by them, so it must not be written against them. */
export function brainWorkClassView(policy: WorkClassPolicy) {
  return { revision: policy.revision,
    classes: policy.classes.map(row => ({ id: row.id, ...('description' in row && row.description !== undefined ? { description: row.description } : {}), defaultEffort: row.defaultEffort, ...('parentClassId' in row && row.parentClassId !== undefined ? { parentClassId: row.parentClassId } : {}),
      ...('acceptanceProfile' in row ? { acceptance: { criterionTypes: row.acceptanceProfile.criterionTypes, evidenceTypes: row.acceptanceProfile.evidenceTypes } } : {}) })),
    bindings: policy.bindings.map(row => ({ kind: row.kind, classId: row.classId })),
    ...(policy.evidenceExtensions?.length ? { evidenceExtensions: policy.evidenceExtensions } : {}),
    ...(policy.proposalPermissions?.length ? { proposalPermissions: policy.proposalPermissions } : {}) };
}
/** Only validated work prose uses the work rules. Keep the record checks on all other bytes, including duplicate keys. */
function unchangedBrainDraft(text: string, draft: BrainDraft, known: KnownSecretSnapshot | undefined,
  project: (text: string) => string = part => redactForRecord(part, known)) {
  if (known?.recordSpans(text).length) return false;
  const allowed = new Set([...workFields(draft.graph)].map(item => item.text));
  const rest = projectJsonStrings(text, (value, field, parent) => {
    const work = parent === 'workInput' && ['task', 'title', 'acceptance'].includes(field)
      || parent === 'paths' && field === 'paths' || parent === 'criterionDefinitions' && field === 'description';
    return work && allowed.has(value) && !hasSecret(value, known, 'work') ? '' : value;
  });
  if (project(rest) !== rest) return false;
  const other = JSON.parse(rest);
  return JSON.stringify(other) === JSON.stringify(redactJson(other, known));
}
export function projectBrainDraftStream(text: string, known: KnownSecretSnapshot) {
  const finish = (held: string) => finishRecordStream({ held, withheld: false }, known);
  const checked = parseBrainDraft(text, known, { exact: true, requireCurrentGraph: true });
  return unchangedBrainDraft(text, checked, known, finish) ? text : finish(text);
}
/** Each failure stage is explicit and contains no provider text or secret-bearing parse diagnostics. */
/** `requireCurrentGraph` is for a NEW model reply only. Verifying a stored proposal's model contribution keeps reading every graph
 * version the contract accepts, so an upgrade never turns a pending, valid older proposal into a rejection (Astra 2524). */
export function parseBrainDraft(text: string, known?: KnownSecretSnapshot, options: { readonly requireCurrentGraph?: boolean; readonly exact?: boolean; readonly recordedDigest?: string } = {}): BrainDraft {
  let decoded: unknown, input: unknown;
  try { decoded = JSON.parse(options.exact ? text : unfence(text)); }
  catch { throw ErrorRegistry.createError('BRAIN_OUTPUT_INVALID', { params: { stage: 'json' } }); }
  const raw = brainDraftSchema.safeParse(decoded);
  if (options.requireCurrentGraph && raw.success) assertWorkGraph(raw.data.graph, known);
  try {
    const body = options.exact ? text : unfence(text);
    const unchanged = raw.success && unchangedBrainDraft(body, raw.data, known);
    // Older contributions were hashed after record masking. Only the projection bound by the receipt can verify.
    input = unchanged && (!options.recordedDigest || brainOutputDigest(raw.data) === options.recordedDigest)
      ? decoded : redactJson(decoded, known);
    // A same-turn body is retained byte for byte: decoded strings AND property names must survive redaction unchanged.
    if (options.exact && !unchanged) throw new Error('REDACTION');
  } catch { throw ErrorRegistry.createError('BRAIN_OUTPUT_INVALID', { params: { stage: 'json' } }); }
  const parsed = brainDraftSchema.safeParse(input);
  if (!parsed.success) throw ErrorRegistry.createError('BRAIN_OUTPUT_INVALID', { params: { stage: 'schema' } });
  if (options.requireCurrentGraph && parsed.data.graph.schemaVersion !== TASK_GRAPH_SCHEMA_VERSION) throw ErrorRegistry.createError('BRAIN_GRAPH_INVALID', { params: { rule: 'TASK_GRAPH_VERSION' } });
  try { validateTaskGraph(parsed.data.graph); } catch (error) {
    throw ErrorRegistry.createError('BRAIN_GRAPH_INVALID', { params: { rule: error instanceof TaskGraphError ? error.code : 'TASK_GRAPH_INVALID' } });
  }
  return parsed.data;
}
/** ATAMA-1 (owner ASS1, A1): under a system-assignment template a NEW reply that names a worker model or effort (or uses the work input
 * version that requires one) is refused, typed. Stored proposals are never re-judged by this rule (their source check reads them as recorded). */
export function assertBrainLeavesAssignment(draft: BrainDraft): void {
  if (draft.graph.tasks.some(task => task.workInput && (task.workInput.schemaVersion !== WORK_INPUT_ASSIGNED_SCHEMA_VERSION
    || task.workInput.model !== undefined || task.workInput.effort !== undefined))) throw ErrorRegistry.createError('BRAIN_ASSIGNMENT_REFUSED');
}
export const brainOutputDigest = (draft: BrainDraft) => sha256(encodeCommandProjection('brain-output:1', draft));
