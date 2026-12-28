import { resolve } from 'node:path';
import { emit, ErrorRegistry, isCodedError, loadConfig, resolveLocale, t, type Locale } from '#platform/index.js';
import { declineBound, type EffectAnswer, type QueueSubmitClient, type QueueQuery, type QueueConsent, type TargetBatchExecution, type TargetQueueView, queueRollbackSchema, queueEnqueueSchema, queueQuerySchema, queueListSchema } from '#engine/index.js';
import { consentSummaryLines, queueSummaryRequest, readConsentSummaries, DELIVERY_RENDER_LIMITS, type AutonomyShadowReader, type DeliverySummaryReader } from '#surfaces/core/delivery-summary/index.js';
import { askQueueConfirmation, renderQueueExecution } from '#surfaces/core/effect-confirmation/index.js';
import { readJsonInput } from '#surfaces/core/cli-kit/index.js';
import type { CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import { askCliCard, cliMode, resolveCommandScope, scopeLister, scopeNotice } from '#surfaces/core/cli-human/index.js';
import { renderQueueList } from './list-table.js';
import { renderQueueTicket } from './ticket-view.js';
const FLAG_OF: Readonly<Record<string, string>> = { scopeId: '--scope', commandId: '--command-id', sourceCommandId: '--source-command-id', limit: '--limit', after: '--after' };
/** A typed usage error naming the flag a value was refused for; a schema refusal never reaches the person as a raw validation array. */
function parseFlags<T>(command: string, locale: Locale, parse: () => T): T {
  try { return parse(); } catch (error) {
    const path = (error as { issues?: readonly { path: readonly unknown[] }[] } | null)?.issues?.[0]?.path[0];
    if (!Array.isArray((error as { issues?: unknown } | null)?.issues)) throw error;
    throw ErrorRegistry.createError('CLI_USAGE', { params: { command, usage: t('queue.cli.help', {}, locale), flag: typeof path === 'string' ? FLAG_OF[path] ?? path : '--input' } });
  }
}
interface QueueCommandContext extends CliBaseContext, Pick<Parameters<typeof scopeLister>[0], 'configChoiceSources'> { deliveryQueue?: QueueSubmitClient; confirmDeliveryQueue?: (query: QueueQuery, ask: (view: Omit<QueueConsent, 'capability'>) => Promise<EffectAnswer>) => Promise<TargetBatchExecution>;
  describeDeliverySummaries?: DeliverySummaryReader; readAutonomyShadow?: AutonomyShadowReader }
/** Queue admission is non-interactive; the exact publish and adoption batch each need the verified TTY. */
export async function queueCommand(argv: readonly string[], context: QueueCommandContext) {
  const action = argv[1], values = new Map<string, string>(); let json = false, verbose = false;
  // Each action accepts only its own flags: --source-command-id names the rollback's source ticket, nothing else.
  const allowed = action === 'integration-queue-enqueue' ? ['--input', '--lang'] : action === 'integration-queue-list' ? ['--scope', '--after', '--limit', '--lang']
    : ['--scope', '--command-id', '--lang', ...(action === 'integration-queue-rollback' ? ['--source-command-id'] : [])];
  for (let index = 2; index < argv.length; index++) {
    const flag = argv[index]!;
    if (flag === '--json' && !json) { json = true; continue; }
    // C-PRIO J1: the human list shows short ticket ids; --verbose (list only, once) prints the full ids.
    if (flag === '--verbose' && action === 'integration-queue-list' && !verbose) { verbose = true; continue; }
    if (!allowed.includes(flag) || values.has(flag)) throw ErrorRegistry.createError('CLI_USAGE');
    const value = argv[++index]; if (!value || value.startsWith('--')) throw ErrorRegistry.createError('CLI_USAGE'); values.set(flag, value);
  }
  const client = context.deliveryQueue, root = context.root ?? process.cwd(), env = context.env ?? process.env;
  if (!client) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  let locale = resolveLocale(values.get('--lang'), env); context.onLocale?.(locale);
  const config = await loadConfig(root, { env }), sinks = { ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) };
  // The installation's configured language outranks LANG/LC_ALL (a C locale must not turn the owner's cards English); --lang wins.
  locale = resolveLocale(values.get('--lang'), env, config.language); context.onLocale?.(locale);
  const command = `deckent task ${action}`, missing = (flag: string) => ErrorRegistry.createError('CLI_ARGUMENT_MISSING', { params: { command,
    usage: [t('cli.help.bare.missing', { argument: flag }, locale), t('queue.cli.help', {}, locale)].join('\n') } });
  if (action === 'integration-queue-enqueue' && !values.has('--input')) throw missing('--input');
  if (action !== 'integration-queue-enqueue' && action !== 'integration-queue-list' && !values.has('--command-id')) throw missing('--command-id');
  if (action === 'integration-queue-rollback' && !values.has('--source-command-id')) throw missing('--source-command-id');
  /** Each view's summary in order (null: none readable); undefined when no reader is bound or nothing to read. A failed read shows as "not available". */
  const summaries = async (views: readonly TargetQueueView[]) => !context.describeDeliverySummaries || !views.length ? undefined
    : await context.describeDeliverySummaries(root, views.map(view => queueSummaryRequest(view, DELIVERY_RENDER_LIMITS.cardTopPaths)), { env }).catch(() => views.map(() => null));
  /** The consent card's summary block: each asked ticket read again by its id (its paths stay on the exact card, so none here). */
  const consentLines = async (view: Omit<QueueConsent, 'capability'>, scope: string) => !context.describeDeliverySummaries ? [] : consentSummaryLines(await readConsentSummaries(view,
    async id => (await client.inspectTargetQueue({ schemaVersion: 1, scopeId: scope, commandId: id })).record, requests => context.describeDeliverySummaries!(root, requests, { env })), locale);
  let result: unknown, list: { scopeId: string; limit: number } | undefined, scopeId: string | undefined, rollback = false, declined = false;
  if (action !== 'integration-queue-enqueue') {
    // Owner CLI review: a read says which scope answered (flag, else the configured default); a change never takes a silent default.
    const configured = (config as { terminal?: { scopeId?: unknown } }).terminal?.scopeId, mutating = action !== 'integration-queue-list' && action !== 'integration-queue-inspect';
    const interactive = cliMode(context, json).mode === 'interactive', ttlMs = config.approvals.sessionTtlMs;
    const resolved = await resolveCommandScope({ command, locale, explicit: values.get('--scope'), configured: typeof configured === 'string' ? configured : undefined,
      mutating, interactive, listScopes: () => scopeLister(context, root, { env })().catch(() => []),
      pick: request => askCliCard(request, { locale, env, signal: AbortSignal.any([AbortSignal.timeout(ttlMs), ...(context.signal ? [context.signal] : [])]),
        ...(context.stdin ? { stdin: context.stdin } : {}), ...(context.stdout ? { stdout: context.stdout } : {}), agentEnvironment: context.agentEnvironment }) });
    if (!resolved) return;
    scopeId = resolved.scopeId; if (resolved.source !== 'flag' && !json) emit(scopeNotice(resolved, locale), sinks);
  }
  if (action === 'integration-queue-enqueue') {
    const source = values.get('--input')!;
    const input = await readJsonInput(source === '-' ? source : resolve(root, source), config.cli.invocationInputMaxBytes,
      { subject: 'cli.input.subject.queue', limit: 'CLI_INVOCATION_INPUT_LIMIT', invalid: 'CLI_INVOCATION_INPUT_INVALID', tty: 'CLI_INVOCATION_INPUT_TTY', unavailable: 'CLI_INVOCATION_INPUT_UNAVAILABLE' }, context.stdin);
    let enqueue: ReturnType<typeof queueEnqueueSchema.parse>;
    try { enqueue = queueEnqueueSchema.parse(input); } catch { throw ErrorRegistry.createError('CLI_INVOCATION_INPUT_INVALID', { params: { subject: 'cli.input.subject.queue' } }); }
    result = await client.enqueueTargetQueue(enqueue); scopeId = enqueue.identity.scopeId;
  } else if (action === 'integration-queue-rollback') {
    result = await client.enqueueTargetQueueRollback(parseFlags(command, locale, () => queueRollbackSchema.parse({ schemaVersion: 1, scopeId, commandId: values.get('--command-id'), sourceCommandId: values.get('--source-command-id') })));
  } else if (action === 'integration-queue-list') {
    const query = parseFlags(command, locale, () => queueListSchema.parse({ schemaVersion: 1, scopeId, after: values.get('--after') ?? null, limit: Number(values.get('--limit') ?? config.targetQueue.perTarget) }));
    result = await client.listTargetQueue(query); list = { scopeId: query.scopeId, limit: query.limit };
  } else {
    const query = parseFlags(command, locale, () => queueQuerySchema.parse({ schemaVersion: 1, scopeId, commandId: values.get('--command-id') }));
    if (action === 'integration-queue-inspect') result = await client.inspectTargetQueue(query);
    // The summary of each ticket the service asks about stands ABOVE its exact batch card, read when the card is asked (no shadow there).
    // B22-8: a rollback's item never carries a publication (its flag is always false): its line points to the ticket state instead.
    else if (action === 'integration-queue-confirm' && context.confirmDeliveryQueue) result = await context.confirmDeliveryQueue(query, async view => { rollback ||= view.operation === 'rollback'; return askQueueConfirmation(view, locale,
      context.stdin ?? process.stdin, process.stderr, { timeoutMs: config.approvals.sessionTtlMs, ...(context.signal ? { signal: context.signal } : {}),
        summary: await consentLines(view, query.scopeId) }); }).catch(async (error: unknown) => {
      // A recorded no: only a delivery ticket that is read as waiting is said to wait (a job with a permit loses it).
      const left = !json && isCodedError(error, 'DELIVERY_CONFIRMATION_DECLINED') ? (await client.inspectTargetQueue(query, declineBound()).catch(() => null))?.record : null;
      if (left?.operation !== 'delivery' || left.state !== 'awaiting-confirmation') throw error; declined = true; });
    else throw ErrorRegistry.createError('CLI_USAGE');
  }
  if (declined) { emit(t('queue.cli.confirm.noRecorded', { scope: scopeId!, ticket: values.get('--command-id')! }, locale), sinks); return 1 as const; }
  // TESLIM-KARTI-OZET: human views carry each ticket's summary (list and inspect also the rule-off shadow); `--json` stays the client's page.
  const views = json || action === 'integration-queue-confirm' ? [] : list ? (result as Awaited<ReturnType<QueueSubmitClient['listTargetQueue']>>).records
    : action === 'integration-queue-inspect' ? [(result as Awaited<ReturnType<QueueSubmitClient['inspectTargetQueue']>>).record].filter(view => view !== null) : [result as TargetQueueView];
  const read = await summaries(views), shadowed = action === 'integration-queue-list' || action === 'integration-queue-inspect';
  const shadows = shadowed && context.readAutonomyShadow && views.length ? await context.readAutonomyShadow(root, views.map(view => ({ scopeId: view.identity.scopeId, commandId: view.commandId })), { env }).catch(() => views.map(() => null)) : undefined;
  const extras = { ...(read ? { summary: read[0] ?? null } : {}), ...(shadows ? { shadow: shadows[0] ?? null } : {}) };
  // The human list is a table (owner CLI review 2026-10-19); `--json` still prints the client's page unchanged.
  emit(result, { ...sinks, json, render: data => list ? renderQueueList(data as Awaited<ReturnType<QueueSubmitClient['listTargetQueue']>>, list.scopeId, list.limit, locale,
    { verbose, ...(read ? { summaries: read } : {}), ...(shadows ? { shadows } : {}) })
    : action === 'integration-queue-confirm' ? renderQueueExecution(data as TargetBatchExecution, locale, rollback ? t('queue.cli.confirm.published.rollback', {}, locale) : undefined) : action === 'integration-queue-inspect'
      ? ((data as Awaited<ReturnType<QueueSubmitClient['inspectTargetQueue']>>).record ? renderQueueTicket((data as Awaited<ReturnType<QueueSubmitClient['inspectTargetQueue']>>).record!, scopeId!, locale, extras)
        : t('queue.cli.ticket.none', { scope: scopeId!, ticket: values.get('--command-id')! }, locale))
      : renderQueueTicket(data as Awaited<ReturnType<QueueSubmitClient['enqueueTargetQueue']>>, scopeId!, locale, extras) });
}
