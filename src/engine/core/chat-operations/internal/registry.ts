import { z } from 'zod';
import { withToolErrorClass } from '#capabilities/index.js';
import type { AgentToolSpec } from '#domain/index.js';
import { shortId, toInputJsonSchema } from '#platform/index.js';
import LIMITS from './limits.json' with { type: 'json' };

/**
 * Owner 379 (2026-12-28): the deckent functions a chat model uses itself, as a typed registry behind ONE tool. A person asks in their own words;
 * the model names an operation id, never a command line. Each entry carries its version, effect, the grants it needs (the AI actor's and the
 * person's, both; composition checks them on a fresh policy snapshot at the offer and again at the call), and its input and result schemas.
 * Protocol text (English, in code), like every tool description. A write operation joins as an entry with its own effect and card.
 */
const text = (max: number) => z.string().max(max), count = z.number().int().nonnegative();
/** A generated id is shown short; any other admitted id (up to 256 characters) stays whole, so it can be asked for again. */
const jobId = text(256), run = z.strictObject({ run: jobId, title: text(200), state: z.enum(['running', 'parked', 'completed', 'incomplete', 'failed', 'cancelled']),
  waitsFor: text(80).optional(), problem: text(128).optional(), cancelling: z.literal(true).optional(), delivery: text(40).optional(), deliveryStatus: text(40).optional(), tasks: z.strictObject({ total: count, done: count }) });
const limit = z.number().int().min(1).max(LIMITS.listMax).default(LIMITS.listDefault);
export type Need = Readonly<{ kind: 'run' | 'attempt' | 'approval' | 'model-invocation' | 'model-activation' | 'pool' | 'provider-spend-account' | 'scope'; action: 'inspect' | 'read-output'; /** Asked of the person alone: their own read lists the ids, the AI actor sees the jobs its `run/inspect` covers. */ personOnly?: true }>;
const RUN: Need = { kind: 'run', action: 'inspect' }, OUTPUT: Need = { kind: 'attempt', action: 'read-output' }, LISTED: Need = { ...OUTPUT, personOnly: true };
/**
 * Whose right opens one row of the doctor's report to the AI actor (review 375): the grant the row's own reading asks for. `installation` rows
 * describe this machine and installation and need `scope/inspect`; a row about a job names it (`run`) and needs that job's `run/inspect`.
 * A row that is not here is not shown: secret names, the policy's administrators, attached projects and the agent catalog have no right the AI actor could hold here.
 */
export const DOCTOR_ROW_NEEDS: Readonly<Record<string, 'installation' | Need>> = Object.freeze({
  ...Object.fromEntries(['setup.node', 'setup.host', 'setup.startability', 'setup.service', 'setup.identity', 'setup.binding', 'setup.rebindAudit', 'setup.recovery', 'setup.filesystemIdentity', 'instructions.legacy', 'security.directory', 'security.secrets',
    'security.secretsDisk', 'security.secretsLeftover', 'security.secretsRoot', 'security.siwcCustody', 'security.sandbox', 'work.docker', 'work.image', 'work.workerImage', 'work.kind', 'work.gitPermission', 'tools.chat', 'tools.toolchains'].map(id => [id, 'installation' as const])),
  ...{ 'security.audit': { kind: 'approval', action: 'inspect' }, 'work.pool': { kind: 'pool', action: 'inspect' }, 'work.budgetPeriod': { kind: 'provider-spend-account', action: 'inspect' } } as const,
  ...Object.fromEntries(['work.models', 'work.modelRoles'].map(id => [id, { kind: 'model-activation', action: 'inspect' } as const])),
  ...Object.fromEntries(['work.delivery', 'work.modelConnection', 'work.chatgptConnection', 'work.brainLogin', 'work.governedSubscription', 'work.workerModels'].map(id => [id, { kind: 'model-invocation', action: 'inspect' } as const])),
});
const define = <Input extends z.ZodType, Result extends z.ZodType>(entry: { readonly version: number; readonly effect: 'read'; readonly summary: string; readonly requires: readonly Need[];
  readonly input: Input; readonly result: Result; /** The result's list, cut from its end when the byte bound is reached. */ readonly rows: string }) => Object.freeze(entry);

/** The bounds composition reads by; named here, since the published declarations carry no JSON module. */
export const DECKENT_OPERATION_LIMITS: Readonly<Record<'minRunPrefix' | 'pages' | 'runReceipts' | 'deliveryRuns' | 'installationCheckTimeoutMs', number>> = LIMITS;
export const DECKENT_OPERATIONS = Object.freeze({
  'runs.list': define({ version: 3, effect: 'read', requires: [RUN, LISTED], rows: 'runs', summary: 'jobs (Runs) and what each waits for; completed means execution ended, check deliveryStatus before claiming delivery; input {state?: "open" | "all" | "failed-today", limit?}; open (default) = unfinished or undelivered; failed-today = latest unresolved failure or unknown outcome since local midnight (today), excludes cancellations and later successes. Report unknownFailureTime separately. Delivery failures not checked. changedAt = last change or null. partial = incomplete, never say none; awaitingApproval counts every card waiting for the person (approvals.list); requested work is no job before its yes',
    input: z.strictObject({ state: z.enum(['open', 'all', 'failed-today']).default('open'), limit }), result: z.strictObject({ total: count, /** Cards still waiting for the person: requested work is no job before its yes. */ awaitingApproval: z.union([count, text(64)]).optional(), partial: z.literal(true).optional(), today: text(32).optional(),
      unknownFailureTime: count.optional(), deliveryFailures: z.literal('not-checked').optional(),
      runs: z.array(run.extend({ changedAt: text(32).nullable(), failedAt: text(32).optional(),
        failure: z.enum(['failed', 'incomplete', 'dependency-failed', 'rejected', 'outcome-unknown', 'progression-failed']).optional() })) }) }),
  'runs.show': define({ version: 1, effect: 'read', requires: [RUN, LISTED], rows: 'tasks', summary: 'one job, its tasks and delivery; completed means execution ended, check deliveryStatus before claiming delivery; input {run: "<short number from runs.list>"}',
    input: z.strictObject({ run: z.string().min(1).max(256) }), result: run.extend({ total: count, tasks: z.array(z.strictObject({ title: text(200), phase: text(40), model: text(128).optional(), skipped: text(128).optional(),
      verdict: text(40).optional(), problem: text(128).optional(), openIssues: z.array(text(300)).max(5).optional() })) }) }),
  'workers.list': define({ version: 1, effect: 'read', requires: [RUN, LISTED, { kind: 'scope', action: 'inspect' }], rows: 'workers', summary: 'workers confirmed running now and their job; unconfirmed counts workers whose process could not be confirmed (never call them running), hidden those this chat may not see; no input',
    input: z.strictObject({}), result: z.strictObject({ total: count, partial: z.literal(true).optional(), unconfirmed: count.optional(), hidden: count.optional(), workers: z.array(z.strictObject({ run: jobId, task: text(256), process: text(32) })) }) }),
  'approvals.list': define({ version: 1, effect: 'read', requires: [{ kind: 'approval', action: 'inspect' }], rows: 'approvals', summary: 'cards waiting for the person\'s decision; no summary = a worker\'s own request this chat may not read, hidden = cards it may not see; no input',
    input: z.strictObject({}), result: z.strictObject({ total: count, partial: z.literal(true).optional(), approvals: z.array(z.strictObject({ approval: jobId, about: text(40), summary: text(300).optional(), run: jobId.optional(), minutesLeft: count })), hidden: count.optional() }) }),
  'deliveries.list': define({ version: 1, effect: 'read', requires: [RUN, LISTED], rows: 'deliveries', summary: 'finished work awaiting delivery and the delivery queue; hidden = jobs whose delivery state cannot be seen here; no input',
    input: z.strictObject({}), result: z.strictObject({ total: count, partial: z.literal(true).optional(), hidden: count.optional(), deliveries: z.array(z.strictObject({ run: jobId, title: text(200), state: text(40), by: text(40).optional() })) }) }),
  'models.list': define({ version: 1, effect: 'read', requires: [{ kind: 'model-invocation', action: 'inspect' }], rows: 'models', summary: 'declared models and whether each is ready to use; no input',
    input: z.strictObject({}), result: z.strictObject({ total: count, models: z.array(z.strictObject({ model: text(256), connection: text(128), ready: z.boolean(), thisChat: z.literal(true).optional(), problem: text(128).optional() })) }) }),
  'spending.show': define({ version: 1, effect: 'read', requires: [{ kind: 'provider-spend-account', action: 'inspect' }], rows: 'amounts', summary: 'model spending against the budget; not-recorded means no account yet, never zero spend; no input',
    input: z.strictObject({}), result: z.strictObject({ total: count, budget: z.enum(['set', 'not-recorded']), amounts: z.array(z.strictObject({ name: z.enum(['limit', 'settled', 'reserved', 'period-used', 'period-remaining']), amount: text(64) })) }) }),
  'installation.check': define({ version: 1, effect: 'read', requires: [RUN, { kind: 'scope', action: 'inspect' }], rows: 'problems', summary: 'the doctor\'s open problems and next steps (takes some seconds); hidden = rows not shown for lack of rights: say so, `deckent doctor` shows them to the person; no input',
    input: z.strictObject({}), result: z.strictObject({ total: count, state: z.enum(['ok', 'warnings', 'errors', 'not-fully-visible']), problems: z.array(z.strictObject({ check: text(80), level: text(20), text: text(400), next: text(400).optional() })), hidden: count.optional() }) }),
});
export type DeckentOperationId = keyof typeof DECKENT_OPERATIONS;
export type DeckentOperationInput<Id extends DeckentOperationId> = z.output<(typeof DECKENT_OPERATIONS)[Id]['input']>;
export type DeckentOperationResult<Id extends DeckentOperationId> = z.input<(typeof DECKENT_OPERATIONS)[Id]['result']>;
/** One row of an operation's list. */
type RowOf<Result> = { [K in keyof Result]-?: NonNullable<Result[K]> extends readonly (infer Row)[] ? Row : never }[keyof Result];
type Row<Id extends DeckentOperationId> = RowOf<DeckentOperationResult<Id>>;
type FieldClass = 'job' | 'output' | 'own';
/**
 * What each field of a row is, and so which right opens it to the AI actor (owner's line of 2026-12-28); a new field does not compile without a class.
 * - `job`: the job's own metadata (short name, state, "running / finished / awaiting delivery"). Needs `run/inspect` for that job, nothing more.
 * - `output`: could carry what a worker wrote or did (its verdict's reason, open issues, the call it asks about). Needs `attempt/read-output` ALLOWED for
 *   that attempt: no grant is no field.
 * - `own`: no job data; the operation's own grant (`requires`, and `DOCTOR_ROW_NEEDS` per doctor row) covers it.
 * An explicit output rule against the AI actor also closes the attempt's `workers.list`, `deliveries.list` and `approvals.list` rows. `runs.show`'s head has the `runs.list` fields.
 */
export const DECKENT_ROW_FIELDS = Object.freeze({
  'runs.list': { run: 'job', title: 'job', state: 'job', changedAt: 'job', failedAt: 'job', failure: 'job', waitsFor: 'job', problem: 'job', cancelling: 'job', delivery: 'job', deliveryStatus: 'job', tasks: 'job' },
  'runs.show': { title: 'job', phase: 'job', model: 'job', skipped: 'job', verdict: 'output', problem: 'output', openIssues: 'output' },
  'workers.list': { run: 'job', task: 'job', process: 'job' },
  'approvals.list': { approval: 'job', about: 'job', run: 'job', minutesLeft: 'job', summary: 'output' },
  'deliveries.list': { run: 'job', title: 'job', state: 'job', by: 'job' }, // no queue position: it counts other jobs' deliveries, which may be closed here
  'models.list': { model: 'own', connection: 'own', ready: 'own', thisChat: 'own', problem: 'own' },
  'spending.show': { name: 'own', amount: 'own' },
  'installation.check': { check: 'own', level: 'own', text: 'own', next: 'own' },
} as const satisfies { readonly [Id in DeckentOperationId]: { readonly [K in keyof Required<Row<Id>>]: FieldClass } });
type FieldsOf<Id extends DeckentOperationId, Class extends FieldClass> = { [K in keyof (typeof DECKENT_ROW_FIELDS)[Id]]: (typeof DECKENT_ROW_FIELDS)[Id][K] extends Class ? K : never }[keyof (typeof DECKENT_ROW_FIELDS)[Id]];
/** A row's `job` fields alone: the only shape a read made with the person's right may hand on. */
export type DeckentJobRow<Id extends DeckentOperationId> = Pick<Row<Id>, FieldsOf<Id, 'job'> & keyof Row<Id>>;
type OutputFields<Id extends DeckentOperationId> = Partial<Pick<Row<Id>, FieldsOf<Id, 'output'> & keyof Row<Id>>>;
/** The AI actor's right to one attempt's output: `closed` = an explicit deny or a rule that asks first. */
export type DeckentOutputRight = 'allowed' | 'not-granted' | 'closed';
/** A row as the AI actor may have it: its `output` fields join only where `attempt/read-output` is allowed. */
export const deckentRow = <Id extends DeckentOperationId>(right: DeckentOutputRight, job: DeckentJobRow<Id>, output: OutputFields<Id>): DeckentJobRow<Id> & OutputFields<Id> =>
  ({ ...job, ...(right === 'allowed' ? output : {}) }) as DeckentJobRow<Id> & OutputFields<Id>;
export const DECKENT_TOOL_NAME = 'deckent';
export const isDeckentOperation = (id: unknown): id is DeckentOperationId => typeof id === 'string' && Object.hasOwn(DECKENT_OPERATIONS, id);

/** The one tool, naming the operations both actors may use now. Their ids also stand in the system prompt, so the request digest binds the set. */
export const deckentToolSpec = (offered: readonly DeckentOperationId[], opensApprovals = false): AgentToolSpec => Object.freeze({ name: DECKENT_TOOL_NAME, version: 1, toolClass: 'read' as const,
  description: 'Read deckent\'s own live state for the person. Changes nothing. Operations:\n' + offered.map(id => `${id}: ${id === 'approvals.list' && !opensApprovals ? DECKENT_OPERATIONS[id].summary.replace('; no input', ': the person sees both in /approvals; no input') : DECKENT_OPERATIONS[id].summary}`).join('\n')
    + '\nmode "describe" returns one operation\'s full input and result schema.',
  inputSchema: { type: 'object' as const, additionalProperties: false, required: ['operation'], properties: { operation: { type: 'string', enum: [...offered] },
    input: { type: 'object', description: 'The operation\'s input; omit when it takes none.' }, mode: { type: 'string', enum: ['run', 'describe'], description: 'run (default) or describe.' } } } });
/** The operations a turn's `deckent` tool names (empty: the tool is not offered). */
export const offeredDeckentOperations = (tools: readonly AgentToolSpec[]): readonly string[] =>
  (tools.find(tool => tool.name === DECKENT_TOOL_NAME)?.inputSchema.properties['operation'] as { enum?: readonly string[] } | undefined)?.enum ?? [];

type DeckentCall = { [Id in DeckentOperationId]: { readonly kind: 'run'; readonly operation: Id; readonly input: DeckentOperationInput<Id> } }[DeckentOperationId]
  | { readonly kind: 'describe'; readonly text: string } | { readonly kind: 'refused'; readonly text: string };
/** Checks one call against the registry. Pure; nothing here grants anything. */
export function planDeckentCall(args: Record<string, unknown>, offered: readonly DeckentOperationId[]): DeckentCall {
  const refuse = (detail: string): DeckentCall => withToolErrorClass({ kind: 'refused' as const, text: `[deckent] ${DECKENT_TOOL_NAME}: ${detail}; nothing was read` }, 'ordinary');
  const id = args['operation'], mode = args['mode'] ?? 'run';
  if (!isDeckentOperation(id) || !offered.includes(id)) return refuse(`error=unknown-operation; offered: ${offered.join(', ') || 'none'}`);
  if (mode !== 'run' && mode !== 'describe') return refuse('error=invalid-mode; use run or describe');
  const entry = DECKENT_OPERATIONS[id], input = toInputJsonSchema(entry.input);
  if (mode === 'describe') return { kind: 'describe', text: JSON.stringify({ operation: id, version: entry.version, effect: entry.effect, input, result: toInputJsonSchema(entry.result) }) };
  const parsed = entry.input.safeParse(args['input'] ?? {});
  return parsed.success ? { kind: 'run', operation: id, input: parsed.data } as DeckentCall : refuse(`error=invalid-input for ${id}; input schema: ${JSON.stringify(input)}`);
}

const IDENTITY = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{32,}\b/giu;
/** A count whose read stopped at a bound, in words: a lower bound is never told as the whole. */
export const atLeast = (value: number) => `at least ${value} (incomplete)`;
/** One result as the model reads it: only the declared fields, every text redacted and its generated identities shortened, whole rows cut at the bound (`more`). */
export function deckentResultText<Id extends DeckentOperationId>(id: Id, result: DeckentOperationResult<Id>, redact: (value: string) => string): string {
  const entry = DECKENT_OPERATIONS[id], project = (value: unknown): unknown => typeof value === 'string' ? redact(value).replace(IDENTITY, shortId)
    : Array.isArray(value) ? value.map(project) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, project(inner)])) : value;
  const { total, ...fields } = project(entry.result.parse(result)) as { total: number; partial?: true } & Record<string, unknown>, rows = [...fields[entry.rows] as unknown[]];
  for (;;) {
    const more = Math.max(0, total - rows.length), shown = JSON.stringify({ operation: id, total: fields.partial ? atLeast(total) : total, ...(more ? { more } : {}), ...fields, [entry.rows]: rows });
    if (Buffer.byteLength(shown, 'utf8') <= LIMITS.resultMaxBytes || !rows.length) return shown;
    rows.pop();
  }
}
