import { runResultText } from '#surfaces/core/run-result/index.js';
import { isDamagedRun, restartWaitText } from '#surfaces/core/recovery-text/index.js';
import { ErrorRegistry, HOST_LIMITS_REGISTRY, isCodedError, getConfigKnownSecrets, loadConfig, type KnownSecretSnapshot, mapBounded, shellWord, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { askCliCard, displayId, listRunIds, matchIdPrefix, orderPendingFirst, requireIdPrefix, runIdsLike, resolveCommandScope, scopeLister, scopeNotice,
  heldPoolId, runTitle, runStatusKey, type CliCardRequest, type ScopeResolution } from '#surfaces/core/cli-human/index.js';
import { runQuerySchema, type RunView } from '#engine/index.js';
import type { RunCommandContext } from './context.js';

/** One question on the person's terminal (the CLI card launcher); null = cancelled, so the caller applies nothing. */
export type RunCardAsk = (request: CliCardRequest) => Promise<string | null>;
/** The person-facing I/O of the run family: the card launcher, a line printer, and the call's root, options and locale. */
export type RunHumanIo = Readonly<{ locale: Locale; root: string; options: ConfigLoadOptions; known?: KnownSecretSnapshot; ask: RunCardAsk; print: (text: string) => void;
  /** How long one card waits for its answer. */ answerMs: number }>;

/** CLI cards on the person's terminal, bounded by the session approval time (silence answers nothing) and the command's own signal. */
export async function runHumanIo(context: RunCommandContext, locale: Locale): Promise<RunHumanIo> {
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env }, out = context.stdout ?? process.stdout;
  // After an entry repair the configuration is read without healing, as the repair's own write admission reads it (owner 2026-11-27).
  const config = await loadConfig(root, context.repairedRunControlBinding === undefined ? options : { ...options, heal: false });
  const known = getConfigKnownSecrets(config), ttlMs = config.approvals.sessionTtlMs;
  return { locale, root, options, known, answerMs: ttlMs, print: text => out.write(`${text}\n`),
    ask: request => askCliCard(request, { known, locale, env: options.env, signal: AbortSignal.any([AbortSignal.timeout(ttlMs), ...(context.signal ? [context.signal] : [])]),
      ...(context.stdin ? { stdin: context.stdin } : {}), ...(context.stdout ? { stdout: context.stdout } : {}),
      agentEnvironment: context.agentEnvironment }) };
}

/** The Run state in the `/runs` window's words (one catalog: `terminal.jobs.state.*`), with the park reason when parked. */
export function runStateWord(run: RunView, locale: Locale, short = false): string {
  const states: Readonly<Record<'running' | 'parked' | 'completed' | 'incomplete' | 'failed' | 'cancelled', () => string>> = {
    running: () => t('terminal.jobs.state.running', {}, locale), parked: () => t('terminal.jobs.state.parked', {}, locale),
    completed: () => t('terminal.jobs.state.completed', {}, locale), incomplete: () => t('terminal.jobs.state.incomplete', {}, locale),
    failed: () => t('terminal.jobs.state.failed', {}, locale), cancelled: () => t('terminal.jobs.state.cancelled', {}, locale) };
  const result = runResultText(run, locale, short ? 'short' : true);
  if (result) return result;
  const key = runStatusKey(run);
  if (key === 'outcome-unknown') return t('terminal.jobs.state.outcome-unknown', {}, locale);
  if (key === 'pool-held') return t('terminal.jobs.state.pool-held', { pool: heldPoolId(run) ?? '' }, locale); // BeUser DR3-02: one status mapping
  const state = states[run.state.kind === 'terminal' ? run.state.outcome : run.state.kind]();
  if (run.state.kind !== 'parked') return state;
  const reasons: Readonly<Record<typeof run.state.reason, () => string>> = {
    'worker-approval-expired': () => run.state.kind === 'parked' && run.state.operatorHold ? t('approval.restart.held', {}, locale) : restartWaitText(run.workerApprovalWaits?.find(w => w.status === 'awaiting-decision'), locale),
    'dependency-failed': () => t('terminal.jobs.parked.dependency-failed', { tasks: run.tasks.filter(task => task.phase === 'failed').map(task => task.id).join(', ') || '-' }, locale), 'dependency-cancelled': () => t('terminal.jobs.parked.dependency-cancelled', {}, locale),
    'awaiting-decision': () => t('terminal.jobs.parked.awaiting-decision', {}, locale), 'evaluation-not-ready': () => t('terminal.jobs.parked.evaluation-not-ready', {}, locale),
    'needs-input': () => t('terminal.jobs.parked.needs-input', {}, locale), 'operator-hold': () => t('terminal.jobs.parked.operator-hold', {}, locale),
    'progression-failed': () => t('terminal.jobs.parked.progression-failed', {}, locale), 'quota-exhausted': () => t('terminal.jobs.parked.quota-exhausted', {}, locale), 'quota-ask': () => t('quotaask.state', {}, locale),
    'environment-not-ready': () => t('terminal.jobs.parked.environment-not-ready', {}, locale) };
  const reason = reasons[run.state.reason]();
  // A hold laid over another park keeps the park's own reason and says the hold too.
  return t('cli.run.list.stateReason', { state, reason: run.state.operatorHold && run.state.reason !== 'operator-hold' ? `${reason}, ${t('terminal.jobs.parked.heldOver', {}, locale)}` : reason }, locale);
}

/** A Run waits for someone when it is parked (a decision, an answer, a hold, a quota) — such Runs are listed first. */
const runWaits = (run: RunView): boolean => run.state.kind === 'parked';

/**
 * A typed Run id as the person meant it (git-like, over every Run of the scope the person may inspect): a unique prefix becomes the full id; several candidates
 * refuse (CLI_ID_AMBIGUOUS, exit 2, nothing read). Anything else goes on as typed, so the AI path's full ids reach the application
 * unchanged (RUN_NOT_FOUND keeps its meaning). A list that cannot be read resolves nothing.
 */
export async function resolveRunId(context: RunCommandContext, scopeId: string, typed: string): Promise<string> {
  let ids: readonly string[];
  const repaired = context.repairedRunControlBinding;
  // After an entry repair the list is read only under the repaired binding (owner 2026-11-27); a changed binding stops the call.
  if (repaired !== undefined) {
    try { ids = context.inspectSurfaceRunIds ? await runIdsLike(context, context.root ?? process.cwd(), scopeId, { env: context.env ?? process.env }, typed, repaired) : []; }
    catch (error) { if (isCodedError(error, 'RUN_CONTROL_BINDING_CHANGED')) throw error; return typed; }
  } else {
    try { ids = await runIdsLike(context, context.root ?? process.cwd(), scopeId, { env: context.env ?? process.env }, typed); } catch { return typed; }
  }
  const match = matchIdPrefix(typed, ids);
  if (match.kind === 'ambiguous') requireIdPrefix(typed, ids);
  return match.kind === 'unique' ? match.id : typed;
}

/** The configured default scope of this installation (`terminal.scopeId`, the one `/config` sets); reads only may use it. */
async function configuredScope(root: string, options: ConfigLoadOptions): Promise<string | undefined> {
  return ((await loadConfig(root, options)).terminal as { scopeId?: string } | undefined)?.scopeId;
}

/**
 * The scope rule for this family (CLI review "Scope"): typed `--scope`; for a read, else the configured default (named in the output); a change
 * never takes a silent default — a person on a terminal picks (default preselected), anyone else gets CLI_SCOPE_REQUIRED with the valid scopes.
 */
export async function familyScope(context: RunCommandContext, input: Readonly<{ command: string; locale: Locale; explicit?: string | undefined; mutating: boolean;
  interactive: boolean; ask?: RunCardAsk }>): Promise<ScopeResolution | null> {
  if (input.explicit) return { scopeId: input.explicit, source: 'flag' };
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env };
  return resolveCommandScope({ command: input.command, locale: input.locale, explicit: input.explicit, configured: await configuredScope(root, options), mutating: input.mutating,
    interactive: input.interactive, listScopes: scopeLister(context, root, options), ...(input.ask ? { pick: input.ask } : {}) });
}
/** The scope line a human view starts with when the scope was not typed (the person always sees which scope answered). */
export const scopeLine = (scope: ScopeResolution, locale: Locale): string[] => scope.source === 'flag' ? [] : [scopeNotice(scope, locale)];

/**
 * The scope's Runs as the terminal's `/runs` window reads them: the same id query (`listRunIds`), each Run read through the same inspect application,
 * then waiting Runs first and newest first (the id query is newest first). One query for both surfaces; a Run that is gone is skipped.
 */
export async function readScopeRuns(context: RunCommandContext, scopeId: string, observed?: RunObserver, answerTaskId?: string) {
  return readScopeRunPage(context, scopeId, Infinity, observed, answerTaskId);
}
type RunObserver = (data: Awaited<ReturnType<NonNullable<RunCommandContext['inspectRun']>>>) => void;
/** `--json` prints each Run's whole inspection. The recorded read of finished Runs leaves the cost report out, so a JSON list does not use it. */
export function wholeRunReads(context: RunCommandContext, json: boolean): RunCommandContext {
  if (!json) return context;
  const whole = { ...context }; delete whole.readDeliveryRuns; return whole;
}
/** The first `limit` Runs of that order. Only these are inspected (each inspection is a full authorized read); `ids` names every Run of the scope found. */
export async function readScopeRunPage(context: RunCommandContext, scopeId: string, limit: number, observed?: RunObserver,
  answerTaskId?: string): Promise<Readonly<{ runs: readonly RunView[]; ids: readonly string[]; /** Runs met on the way whose own record cannot be read; the others are listed. */ damaged: readonly string[]; /** How many ids the query returned. */ listed: number }>> {
  if (!context.inspectRun) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env }, repaired = context.repairedRunControlBinding, bound = context.inspectRunControl;
  // After an entry repair the list and each Run are read only under the repaired binding (owner decision on the picker), each Run checked
  // before it is read; without both bound readers (ids and Runs) the picker stops rather than list through the ordinary ones.
  if (repaired !== undefined && (!bound || !context.inspectSurfaceRunIds)) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
  const inspect: NonNullable<RunCommandContext['inspectRun']> = repaired === undefined ? context.inspectRun : async (at, query, read, answerTaskId) => {
    const data = await bound!(at, query, read, answerTaskId, repaired);
    if (data.controlBinding !== repaired) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
    return data;
  };
  const ids = repaired === undefined ? await listRunIds(context, root, scopeId, options) : await context.inspectSurfaceRunIds!(root, scopeId, options, repaired);
  const order = new Map(ids.map((id, index) => [id, index])), gone = new Set<string>(), damaged = new Set<string>(), views: RunView[] = [];
  // Without the waiting ids the order is known only once every Run is read.
  const some = limit < ids.length && !!context.inspectSurfaceRunIds;
  const waiting = some ? (await context.inspectSurfaceRunIds!(root, scopeId, options, repaired, 'waiting')).filter(id => order.has(id)) : [];
  const queue = [...new Set([...waiting, ...ids])];
  // A finished Run needs no answer only the service process has: those of a page come in one authorized read, as in the terminal's lists. The page's first
  // Run is always asked of the service, so that a stopped one is met as before; a damaged record sends each Run to its own read.
  const open = some && repaired === undefined && answerTaskId === undefined && context.readDeliveryRuns ? new Set(await context.inspectSurfaceRunIds!(root, scopeId, options, undefined, 'unfinished')) : null;
  const recorded = async (part: readonly string[]): Promise<ReadonlyMap<string, RunView>> => {
    const finished = open ? part.slice(1).filter(id => !open.has(id)) : [];
    const read = finished.length ? await context.readDeliveryRuns!(root, scopeId, finished, options).catch((error: unknown) => { if (!isDamagedRun(error)) throw error; return []; }) : [];
    return new Map(read.filter(run => run.state.kind === 'terminal').map(run => [run.runId, run]));
  };
  while (queue.length && (!some || views.length < limit)) {
    const part = queue.splice(0, some ? limit - views.length : queue.length);
    const known = await recorded(part), read = await mapBounded(part, HOST_LIMITS_REGISTRY.observationConcurrency, async id => {
      if (known.has(id)) return known.get(id)!;
      const data = await inspect(root, runQuerySchema.parse({ schemaVersion: 1, scopeId, runId: id }), options, answerTaskId).catch((error: unknown) => { if (!isDamagedRun(error)) throw error; damaged.add(id); return null; });
      if (!data) return null;
      observed?.(data);
      return data.run;
    });
    read.forEach((view, index) => { if (view) views.push(view); else gone.add(part[index]!); });
  }
  return { runs: orderPendingFirst(views, { pending: runWaits, time: view => -(order.get(view.runId) ?? 0) }).slice(0, limit), ids: ids.filter(id => !gone.has(id) || damaged.has(id)), damaged: ids.filter(id => damaged.has(id)), listed: ids.length };
}

/** What a list says when the id query stopped at its bound (`inspection.workers.maxEntries`): older Runs are not in it, their ids still open them. */
export async function olderRunsLine(context: RunCommandContext, listed: number, locale: Locale): Promise<string[]> {
  // The ids came from a query that read this configuration itself; one that cannot be read here leaves out the note, never the list.
  const bound = await loadConfig(context.root ?? process.cwd(), { env: context.env ?? process.env, heal: false }).then(config => config.inspection.workers.maxEntries, () => Infinity);
  return listed >= bound ? [t('terminal.jobs.olderRuns', { count: listed }, locale)] : [];
}
/** The same for a list or picker of a page's first Runs, which also names how many of the found ones it shows. */
export const pickedFromLines = async (context: RunCommandContext, page: Awaited<ReturnType<typeof readScopeRunPage>>, locale: Locale): Promise<string[]> => [
  ...(page.runs.length && page.runs.length < page.ids.length ? [t('cli.run.list.footer', { shown: page.runs.length, total: page.ids.length }, locale)] : []), ...await olderRunsLine(context, page.listed, locale)];

/** The id a person sees: git-like short form of an opaque id, long enough to tell it from the others listed; any other id unchanged. */
export const shownId = (id: string, among: readonly string[] = []): string => displayId(id, among);

/** One line for each Run left out of a list because its own record is damaged, with the command that says what can be done. */
export const damagedRunLines = (damaged: readonly string[], ids: readonly string[], scopeId: string, locale: Locale): string[] => damaged.map(run => t('cli.run.list.damaged',
  { run: shownId(run, ids), command: `deckent run inspect --scope ${shellWord(scopeId)} --id ${shellWord(run)}` }, locale));

/** One Run row in a person's words: short id, state, accepted tasks, title. */
export function runRowLabel(run: RunView, ids: readonly string[], locale: Locale): string {
  return t('cli.run.pick.row', { id: shownId(run.runId, ids), state: runStateWord(run, locale), done: run.tasks.filter(task => task.phase === 'accepted').length,
    total: run.tasks.length, title: runTitle(run, locale) }, locale);
}

/** The person picks one of the given Runs on a card (waiting first, newest first); null when there is none or the person cancels. */
export async function pickRun(io: RunHumanIo, scopeId: string, runs: readonly RunView[], title: string, damaged: readonly string[] = []): Promise<RunView | null> {
  for (const line of damagedRunLines(damaged, [...runs.map(run => run.runId), ...damaged], scopeId, io.locale)) io.print(line);
  if (!runs.length && damaged.length) return null;
  if (!runs.length) { io.print(t('cli.run.list.empty', { scope: scopeId }, io.locale)); return null; }
  const ids = runs.map(run => run.runId);
  // The first Run (waiting first, then newest) is preselected: Enter takes it, ↑↓ move; nothing is changed by a pick itself.
  const chosen = await io.ask({ title, options: runs.map(run => ({ id: run.runId, label: runRowLabel(run, ids, io.locale) })), initial: runs[0]!.runId });
  return runs.find(run => run.runId === chosen) ?? null;
}
