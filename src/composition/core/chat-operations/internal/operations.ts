import { deliveryOrderHint, terminalDeliveryOrder, addressRefusal, addressTyped, agentToolResult, atLeast, DECKENT_OPERATION_LIMITS as BOUNDS, DECKENT_STEP_LIMIT, DECKENT_TOOL_NAME, DeckentOperationAccess, deckentResultText, deckentRow, deckentTurnToolSpec, isDeckentOperation, isDeckentStep, namesStep, needsOutcomeDecision, planDeckentStep, resolveModelStep, type DeckentStepId, planDeckentCall, waitingApproval,
  type DeckentOperationId, type DeckentOperationInput, type DeckentOperationResult, type DeckentJobRow, type RunView } from '#engine/index.js';
import { localIntegrityKeyAbsent, openReadOnlyApprovalStore, PROVIDER_CONNECT_LISTED, withMcpPrincipal } from '#adapters/index.js';
import { PERSON_STEP_MODELS, type PersonStep } from '#domain/index.js';
import { clockText, currencyAmountText, ErrorRegistry, getConfigKnownSecrets, isCodedError, redactForRecord, shortId, t, terminalSafeText, type ConfigLoadOptions } from '#platform/index.js';
import type { CreateChatOperations } from '#composition/core/agent-turn/index.js';
import { configuredApproval } from '#composition/core/approvals/index.js';
import { inspectConfiguredInvocableModels, loadPeerInvocationContext } from '#composition/core/model-invocation/index.js';
import { inspectPeerConfiguredProviderSpendAccount } from '#composition/core/provider-spend/index.js';
import { configuredTerminalModel } from '#composition/core/config/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { readConfiguredDeliveryRuns } from '#composition/core/runs/index.js';
import { asPerson, jobTitle, personJobReads, type JobDelivery } from './person-reads.js';

/** The doctor's own measurement, lent by the CLI host (its checks live in the surfaces, which composition never imports). */
export type InstallationCheck = (projectRoot: string, options: ConfigLoadOptions, signal: AbortSignal) => Promise<{ readonly state: 'ok' | 'warnings' | 'errors'; readonly scopeId: string | null;
  readonly rows: readonly Readonly<{ id: string; state: string; text: string; next?: string; run?: { readonly runId: string; readonly scopeId?: string } }>[] }>;
type Context = Awaited<ReturnType<typeof loadPeerInvocationContext>>;
type Card = Extract<PersonStep, { operation: 'approvals.open' | 'deliveries.open' }>;
type Target = Card['targets'][number] & { unavailable?: boolean };
type Handlers = { readonly [Id in DeckentOperationId]: (input: DeckentOperationInput<Id>) => Promise<DeckentOperationResult<Id>> };
const refused = (detail: string) => agentToolResult({ status: 'error' as const, text: `[deckent] ${DECKENT_TOOL_NAME}: ${detail}` }, 'ordinary');
/** The providers the terminal's `/provider` window lists. */
/** The jobs a short number names: an exact id, else every id that starts with it. */
async function jobsNamed(jobs: ReturnType<typeof personJobReads>, asked: string) {
  const wanted = asked.trim().replace(/^#/u, ''), { ids, partial } = await jobs.runIds('all');
  return { ids, partial, matches: ids.includes(wanted) ? [wanted] : wanted.length < BOUNDS.minRunPrefix ? [] : ids.filter(id => id.startsWith(wanted)) };
}
/** An answer in words that is not a failure of the read: no such job, or a state this actor cannot be told. */
class Unseen extends Error {}

/**
 * Owner 379: the `deckent` tool's operations over the application reads every other surface uses. An operation is offered, and answers, only while
 * BOTH the AI actor and the person hold its registered grants on a policy snapshot read at that moment; no explicit `agent-tool` rule closes the
 * tool. Reads run as the AI actor and their rows are cut to what the person may inspect as well. What a first-run AI actor cannot read itself (the job
 * list, delivery and worker state) is read as the person in `person-reads.ts`, which hands on `job` fields only; this person's models and the doctor are
 * measured as the person and cut row by row to the AI actor's rights. What is left out is counted, never named. A tool call only requests a step.
 * A completed turn can consume the original terminal's one-shot order for the captured patches. No model argument supplies an answer.
 */
export const bindChatOperations = (checkInstallation?: InstallationCheck): CreateChatOperations => input => {
  const { projectRoot, options, peer, scopeId, person, reference, language, steps } = input, requested = new Set<DeckentStepId>();
  const load = () => withMcpPrincipal(() => loadPeerInvocationContext(projectRoot, scopeId, options, peer, 'read'));
  const accessOf = (context: Context) => new DeckentOperationAccess({ policy: context.document, scopeId, ai: context.principal, person });
  // The doctor is measured by the host's own code; without that port its operation does not exist here.
  const allowed = async (access: DeckentOperationAccess) => (await access.offered(reference)).filter(id => id !== 'installation.check' || checkInstallation);

  const supported = (id: DeckentStepId) => id === 'approvals.open' ? steps?.cardWindows?.approvals === true
    : id === 'deliveries.open' ? steps?.cardWindows?.deliveries === true : true;
  let cardFailure: string | undefined, ordered = false;
  const order = steps && terminalDeliveryOrder(steps.words, steps.cardWindows?.typedDelivery);
  async function readDeliveryOrder(signal: AbortSignal) {
    if (!order || !steps?.deliver) return t('terminal.deliveryOrder.stopped', {}, language);
    const context = await load(), access = accessOf(context);
    if (!(await access.offeredSteps(reference)).includes('deliveries.open')) return t('terminal.deliveryOrder.stopped', {}, language);
    const visible = await access.visibleRun(), jobs = personJobReads({ projectRoot, scopeId, options, access, visible, orderLocale: language,
      maxEntries: context.config.inspection.workers.maxEntries, pages: BOUNDS.pages, signal, say: value => value });
    const { matches: ids, partial } = order.run ? await jobsNamed(jobs, order.run) : await jobs.runIds('unfinished').then(({ ids, partial }) => ({ matches: ids, partial }));
    if (order.run && !partial && !ids.length) return t('terminal.deliveryOrder.notFound', {}, language);
    if (partial || ids.length > BOUNDS.deliveryRuns || order.run && ids.length !== 1) return t('terminal.deliveryOrder.narrow', {}, language);
    return { states: await jobs.deliveries(ids), ids, jobs, context, deliver: steps.deliver };
  }
  async function finishDelivery(signal: AbortSignal) {
    const read = await readDeliveryOrder(signal).catch(() => t('terminal.deliveryOrder.unsent', {}, language));
    if (typeof read === 'string') return read;
    const { states, ids, jobs, context, deliver } = read;
    const waiting = (id: string) => {
      const delivery = states.get(id)?.delivery;
      if (!delivery || delivery.incomplete) return 'unreadable';
      if (delivery.rollback === 'pending') return 'rollbackUnknown';
      if (delivery.setAside) return 'refused';
      if (delivery.rollback === 'complete') return 'rolledBack';
      return delivery.open.length || delivery.unknownCheck ? 'queue' : null;
    };
    let waitingRun: string | undefined;
    const selected = ids.filter(id => waiting(id) === 'queue'), results = selected.length ? await deliver(selected, signal, id => { waitingRun = id; }) : [];
    const outcomes = ids.map(id => {
      const state = waiting(id), delivery = states.get(id)?.delivery;
      if (state !== 'queue') return [state];
      const parts = results[selected.indexOf(id)] ?? [];
      const multiple = delivery?.multiple || parts.length > 1;
      const reported = parts.map(part => part === 'delivered' && multiple ? 'parts' as const : part);
      if (parts.length < (delivery?.open.length ?? 0)) reported.push('waiting');
      return reported;
    });
    const lines = [...new Set(outcomes.flat())].map(result => {
      const jobs = ids.filter((_, i) => outcomes[i]?.some(state => state === result)).map(id => shortId(id)).join(', ');
      switch (result) {
        case 'rollbackUnknown': return ids.filter(id => waiting(id) === result).map(id =>
          shortId(id) + ' · ' + (states.get(id)?.delivery?.rollbackText ?? t('monitor.result.rollbackUnknown', {}, language))).join('\n');
        case 'rolledBack': return t('terminal.deliveryOrder.rolledBack', { jobs }, language);
        case 'unreadable': return t('terminal.deliveryOrder.unreadable', { jobs }, language);
        case 'unconfigured': return t('terminal.deliveryOrder.unconfigured', { jobs }, language);
        case 'queued': return t('terminal.deliveryOrder.summary', { count: outcomes.filter(row => row.includes('queued')).length }, language);
        case 'checking': return t('terminal.deliveryOrder.checking', { jobs }, language);
        case 'pending': return t('terminal.deliveryOrder.pending', { jobs }, language);
        case 'ready': return t('terminal.deliveryOrder.ready', { jobs }, language);
        case 'work-class': return t('terminal.deliveryOrder.workClass', { jobs }, language);
        case 'parts': return t('terminal.deliveryOrder.parts', { jobs }, language);
        case 'delivered': return t('terminal.deliveryOrder.delivered', { jobs }, language);
        case 'waiting': return t('terminal.deliveryOrder.waiting', { jobs }, language);
        case 'blocked': return t('terminal.deliveryOrder.blocked', { jobs }, language);
        case 'declined': return t('terminal.deliveryOrder.declined', { jobs }, language);
        case 'refused': return t('terminal.deliveryOrder.refused', { jobs }, language);
        case 'returns': return t('terminal.deliveryOrder.returns', { jobs }, language);
        case 'sensitive': return t('terminal.deliveryOrder.sensitive', { jobs }, language);
        case 'unknown': return t('terminal.deliveryOrder.unknown', { jobs }, language);
      }
    });
    const count = outcomes.filter(row => row.some(state => state === 'checking' || state === 'pending' || state === 'ready')).length;
    if (waitingRun) {
      const read = states.get(waitingRun) ?? (await jobs.deliveries([waitingRun]).catch(() => null))?.get(waitingRun);
      if (read?.waitingTitle) {
        const title = redactForRecord(terminalSafeText(read.waitingTitle), getConfigKnownSecrets(context.config)).replace(/\s+/gu, ' ').trim().slice(0, 200);
        lines.push(t('terminal.deliveryOrder.cardWaiting', { title, job: shortId(waitingRun) }, language));
      }
    }
    if (count) lines.unshift(t('terminal.deliveryOrder.active', { count }, language));
    return lines.filter(Boolean).join(' ') || t('terminal.deliveryOrder.none', {}, language);
  }
  let pending: { callId: string; operation: Card['operation']; ref: string | undefined; targets: readonly Target[] } | undefined;

  async function handlers(context: Context, access: DeckentOperationAccess, offered: readonly DeckentOperationId[], signal: AbortSignal, targets?: Target[]): Promise<Handlers> {
    const secrets = getConfigKnownSecrets(context.config);
    // Redacted before it is cut, so a cut never leaves half of a secret behind.
    const say = (value: string, max: number) => { const safe = redactForRecord(terminalSafeText(value), secrets).replace(/\s+/gu, ' ').trim(); return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe; };
    const maybe = <K extends string>(key: K, value: string | null | undefined, max: number) => (value ? { [key]: say(value, max) } : {}) as { [P in K]?: string };
    // An actor who may inspect no job at all sees none here, and keeps the operations that need no job.
    const visible = await access.visibleRun().catch(() => () => false), jobs = personJobReads({ projectRoot, scopeId, options, access, visible, maxEntries: context.config.inspection.workers.maxEntries, pages: BOUNDS.pages, signal, say });
    /** Read as the AI actor itself: its own decisions cut them. */
    const views = (ids: readonly string[]) => withMcpPrincipal(() => readConfiguredDeliveryRuns(projectRoot, scopeId, ids, options, 'omit'));
    async function approvalsRecorded() {
      const { store, close } = openReadOnlyApprovalStore(await context.path(), context.config.storage.sqlite);
      try { return store.list(scopeId, null, 1).length > 0; } finally { close(); }
    }
    function summary(run: RunView, known: JobDelivery | null | undefined): Omit<DeckentJobRow<'runs.list'>, 'changedAt'> {
      const { state } = run, waitsFor = needsOutcomeDecision(run) ? 'person-outcome-unknown' : state.kind === 'parked' ? state.reason : run.workerApprovalWaits?.some(wait => wait.status === 'awaiting-decision') ? 'worker-approval'
        : run.quotaWaits?.length || run.channelWaits?.length ? 'quota' : run.exitEvidenceWaits?.length ? 'exit-evidence' : null;
      const delivery = known ? known.open[0]?.state ?? known.delivered : 'not-visible';
      const deliveryStatus = known ? known.status : 'not-visible';
      return { run: shortId(run.runId), title: say(jobTitle(run), 200), state: state.kind === 'terminal' ? state.outcome : state.kind, ...maybe('waitsFor', waitsFor, 80),
        ...maybe('problem', state.kind === 'parked' ? state.failureCode : null, 128), ...(run.cancellationRequested && state.kind !== 'terminal' ? { cancelling: true as const } : {}), ...maybe('delivery', delivery, 40), ...maybe('deliveryStatus', deliveryStatus, 40),
        tasks: { total: run.tasks.length, done: run.tasks.filter(task => task.phase === 'accepted').length } };
    }
    const answers: Handlers = {
      async 'runs.list'(query) {
        const { ids, changes, partial, ...dates } = await jobs.list(query);
        const page = ids.slice(0, query.limit), states = await jobs.deliveries(page), waiting = offered.includes('approvals.list') ? await answers['approvals.list']({}) : null;
        const runs = (await views(page)).flatMap(run => {
          const change = changes.get(run.runId), current = change?.revision === run.revision;
          const summaryRow = summary(run, states.get(run.runId)?.delivery);
          const row = { ...summaryRow, changedAt: current && change.at !== null ? clockText(change.at) : null };
          if (query.state !== 'failed-today') return [row];
          if (!current || change.failedAt === null || !change.failure) return [];
          return [{ ...row, failure: change.failure, failedAt: clockText(change.failedAt) }];
        });
        const incomplete = partial || runs.length !== page.length;
        return { total: ids.length - (page.length - runs.length), ...dates, ...(waiting ? { awaitingApproval: waiting.partial ? atLeast(waiting.total) : waiting.total } : {}), ...(incomplete ? { partial: true as const } : {}), runs };
      },
      async 'runs.show'({ run: asked }) {
        const { ids, partial, matches } = await jobsNamed(jobs, asked);
        if (matches.length !== 1) throw new Unseen(matches.length ? `error=ambiguous-job; ${matches.length} jobs start with it, use more characters` : `error=job-not-found${partial ? ` among the newest ${ids.length} jobs` : ''}; runs.list gives the short numbers`);
        const [run] = await views(matches);
        if (!run) throw new Unseen('error=job-not-found; runs.list gives the short numbers');
        return { ...summary(run, (await jobs.deliveries(matches)).get(run.runId)?.delivery), total: run.tasks.length, tasks: run.tasks.map(task => {
          const brief = task.resultBrief, issues = brief?.openIssues?.slice(0, 5).map(issue => say(issue, 300));
          return deckentRow<'runs.show'>(brief?.attemptId ? access.output(brief.attemptId) : 'not-granted',
            { title: say(task.taskBrief?.title ?? task.taskBrief?.task ?? task.id, 200), phase: say(task.phase, 40), ...maybe('model', task.taskBrief?.model?.modelId, 128), ...maybe('skipped', task.skippedReason, 128) },
            { ...maybe('verdict', brief?.evaluation.verdict, 40), ...maybe('problem', task.notAcceptedReason ?? brief?.evaluation.reason, 128), ...(issues?.length ? { openIssues: issues } : {}) });
        }) };
      },
      async 'workers.list'() {
        const { active, partial, unconfirmed, hidden } = await jobs.workers();
        return { total: active.length, ...(partial ? { partial } : {}), ...(unconfirmed ? { unconfirmed } : {}), ...(hidden ? { hidden } : {}), workers: active };
      },
      async 'approvals.list'() {
        const limit = context.config.approvals.pageSize, now = Date.now(), waiting: DeckentOperationResult<'approvals.list'>['approvals'] = [];
        let afterId: string | null = null, partial = false, hidden = 0;
        for (let page = 0; ; page++) {
          signal.throwIfAborted();
          // No key and no card in the ledger: nothing was ever sealed here. A key that is unusable, or gone while cards exist, stays a failure, never "no approvals".
          const rows = await withMcpPrincipal(() => configuredApproval(projectRoot, 'list', { schemaVersion: 1, scopeId, afterId, limit }, options, peer))
            .catch(async (error: unknown) => { if (isCodedError(error, 'INTEGRITY_KEY_UNAVAILABLE') && await localIntegrityKeyAbsent(context.layout, context.config.approvals.keyFile) && !await approvalsRecorded()) return []; throw error; }) as Extract<Awaited<ReturnType<typeof configuredApproval>>, readonly unknown[]>;
          for (const record of rows) {
            const card = waitingApproval(record, now, attemptId => access.output(attemptId));
            if (card && (card.right === 'closed' || card.runId && !visible(card.runId))) hidden++;
            else if (card) {
              targets?.push({ id: record.request.approvalId, revision: record.revision });
              waiting.push(deckentRow<'approvals.list'>(card.right, card.job, { summary: say(card.summary, 300) }));
            }
          }
          if (rows.length < limit) break;
          if (page + 1 >= BOUNDS.pages) { partial = true; break; }
          afterId = rows.at(-1)!.request.approvalId;
        }
        return { total: waiting.length, ...(partial ? { partial } : {}), ...(hidden ? { hidden } : {}), approvals: waiting };
      },
      async 'deliveries.list'() {
        const { ids, partial } = await jobs.runIds('unfinished'), page = ids.slice(0, BOUNDS.deliveryRuns), states = await jobs.deliveries(page);
        if (targets) for (const id of page) {
          const state = states.get(id);
          if (state?.delivery?.open.length) targets.push({ id, revision: state.revision, unavailable: !state.delivery.available });
        }
        const deliveries = page.flatMap(id => { const known = states.get(id); return known?.delivery?.open.map(row => ({ run: shortId(id), title: known.title, ...row })) ?? []; });
        const hidden = page.filter(id => !states.get(id)?.delivery).length;
        if (hidden && !deliveries.length) throw new Unseen('error=delivery-state-not-visible; the delivery state cannot be seen in this installation, which is not an empty list: say so');
        return { total: deliveries.length, ...(partial || ids.length > page.length ? { partial: true as const } : {}), ...(hidden ? { hidden } : {}), deliveries };
      },
      async 'models.list'() {
        const { models } = await asPerson(() => inspectConfiguredInvocableModels(projectRoot, scopeId, options));
        const shown = models.filter(model => access.visibleModel(model.reference));
        return { total: shown.length, models: shown.map(model => ({ model: say(model.nativeId, 256), connection: say(model.reference.providerId, 128), ready: model.availability.invocable,
          ...(model.reference.providerId === reference.providerId && model.reference.modelId === reference.modelId ? { thisChat: true as const } : {}), ...maybe('problem', model.availability.reason?.code, 128) })) };
      },
      async 'spending.show'() {
        const { budgetId, checkpoint, period } = await withMcpPrincipal(() => inspectPeerConfiguredProviderSpendAccount(projectRoot, { schemaVersion: 1, scopeId, current: true }, peer, options));
        if (!access.personSeesBudget(budgetId)) throw ErrorRegistry.createError('POLICY_DENIED');
        if (!checkpoint) return { total: 0, budget: 'not-recorded', amounts: [] };
        const { account } = checkpoint, amount = (name: 'limit' | 'settled' | 'reserved' | 'period-remaining', minor: number) => ({ name, amount: currencyAmountText(minor, account.budget.currency, language) });
        const amounts = [amount('limit', account.budget.limitMinorUnits), amount('settled', account.settledMinorUnits), amount('reserved', account.reservedMinorUnits),
          ...(period ? [amount('period-remaining', period.remainingMinorUnits)] : [])];
        return { total: amounts.length, budget: 'set', amounts };
      },
      async 'installation.check'() {
        // The doctor probes tools and the service; past the bound the chat hears "could not be read" instead of waiting on.
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(BOUNDS.installationCheckTimeoutMs)]);
        const { scopeId: measured, rows } = await Promise.race([asPerson(() => checkInstallation!(projectRoot, options, bounded)),
          new Promise<never>((_, reject) => { bounded.addEventListener('abort', () => reject(bounded.reason as Error), { once: true }); })]);
        // Another scope's name stays out: its rows are left out, and an installation row comes without its command, which carries `--scope`.
        const shows = await access.visibleDoctorRow(measured), elsewhere = measured !== null && measured !== scopeId ? measured : null, shown = rows.filter(row => shows(row) && !(elsewhere && row.text.includes(elsewhere))), hidden = rows.length - shown.length;
        return { total: shown.length, state: shown.some(row => row.state === 'error') ? 'errors' : shown.length ? 'warnings' : hidden ? 'not-fully-visible' : 'ok', ...(hidden ? { hidden } : {}), problems: shown.map(row => ({ check: say(row.id, 80), level: say(row.state, 20), text: say(row.text, 400), ...maybe('next', elsewhere ? null : row.next, 400) })) };
      },
    };
    return answers;
  }

  // Use exactly the list's row filters, keeping full identities out of the model's result.
  async function cardTargets(context: Context, access: DeckentOperationAccess, operation: Card['operation'], ref: string | undefined, signal: AbortSignal, suggested?: string) {
    if (!supported(operation) || !(await access.offeredSteps(reference)).includes(operation)) throw new Unseen('error=step-unavailable');
    const targets: Target[] = [], list = operation === 'approvals.open' ? 'approvals.list' : 'deliveries.list';
    const result = await (await handlers(context, access, [list], signal, targets))[list]({});
    const named = ref ?? suggested;
    const exact = targets.filter(target => target.id === named);
    if (result.partial && (!ref || !exact.length)) throw new Unseen('error=incomplete-list; ask the person for the full id');
    const matches = exact.length ? exact : named === undefined ? targets : targets.filter(target => named.length >= BOUNDS.minRunPrefix && target.id.startsWith(named));
    if (!matches.length) throw new Unseen('error=card-not-found; ask the person to choose');
    const choices = ref ? matches : targets;
    const ready = choices.filter(row => !row.unavailable).map(({ id, revision }) => ({ id, revision }));
    if (!ready.length) throw new Unseen('error=card-not-found; no available view');
    if (ready.length > 50) throw new Unseen('error=too-many-matches; ask the person for a longer id');
    return { targets: ready, unavailable: choices.filter(row => row.unavailable).map(row => row.id) };
  }

  /**
   * One step for the person's terminal. Refused without words the person typed for this turn, when it was already asked for in this turn (a closed
   * window is an answer), and past the bound; otherwise the terminal opens it, and says so when the model, not the person's message, named it.
   */
  async function step(context: Context, access: DeckentOperationAccess, id: DeckentStepId, args: Record<string, unknown>, signal: AbortSignal, callId: string): Promise<string> {
    if (!supported(id)) throw new Unseen('error=no-window-here');
    const call = planDeckentStep(id, args);
    if (call.kind === 'describe') return call.text;
    if (call.kind === 'refused') throw new Unseen(call.text);
    if (!steps) throw new Unseen('error=no-window-here; only the interactive deckent terminal can open this for the person; nothing was opened or changed');
    if (!steps.words) throw new Unseen('error=not-asked; the person wrote nothing in this turn, so nothing may be opened; nothing changed');
    if (pending || ordered) throw new Unseen('error=already-requested');
    if (requested.has(id)) throw new Unseen('error=already-requested in this turn; do not ask again, the person decides in the window');
    if (requested.size >= DECKENT_STEP_LIMIT) throw new Unseen(`error=too-many-steps; at most ${DECKENT_STEP_LIMIT} in one turn`);
    if (call.operation === 'approvals.open' || call.operation === 'deliveries.open') {
      if (call.operation === 'deliveries.open' && order) {
        if (!steps.deliver || requested.size || call.input.run !== undefined && call.input.run !== order.run)
          throw new Unseen('error=delivery-not-authorized; no matching direct terminal order');
        signal.throwIfAborted();
        ordered = true; requested.add(id);
        return JSON.stringify({ operation: id, state: 'requested', note: 'End now. The terminal will check and report the result. Do not claim success.' });
      }
      const supplied = (call.operation === 'approvals.open' ? call.input.approval : call.input.run)?.trim().replace(/^#/u, '');
      // The model's own reference cannot narrow the person's choice.
      const parts = steps.words.split(/\s+/u).map(part => part.replace(/^#/u, '').replace(/[.!]$/u, ''));
      const ref = parts.find(part => part === supplied || /^[a-f0-9]{4,}(?:-[a-f0-9]+)*$/iu.test(part));
      if (!namesStep(id, steps.words, ref, steps.previous) || requested.size) throw new Unseen('error=not-asked; offer to open it, never decide');
      requested.add(id);
      try {
        if (ref && supplied && ref !== supplied) throw new Unseen('error=card-not-found; identifier mismatch');
        const { targets } = await cardTargets(context, access, call.operation, ref, signal, supplied);
        signal.throwIfAborted();
        pending = { operation: call.operation, callId, ref, targets };
      } catch (error) {
        cardFailure = t('terminal.step.cardUnavailable', {}, language);
        throw error;
      }
      return JSON.stringify({ operation: id, state: 'requested', note: 'Say only that you requested the view. Nothing was decided or changed. End this answer now.' });
    }
    let request: PersonStep, named = namesStep(id, steps.words);
    if (call.operation === 'model.use') {
      const { models } = await asPerson(() => inspectConfiguredInvocableModels(projectRoot, scopeId, options));
      const found = resolveModelStep(call.input, models.filter(model => access.visibleModel(model.reference)).map(model => ({ reference: model.reference, nativeId: model.nativeId, ready: model.availability.invocable, problem: model.availability.reason?.code ?? null })), steps.words, (await asPerson(() => configuredTerminalModel(projectRoot, options)))?.reference ?? null);
      if ('refused' in found) throw new Unseen(found.refused);
      named = found.named; request = { operation: call.operation, candidates: found.candidates.slice(0, PERSON_STEP_MODELS).map(model => model.reference) };
    } else if (call.operation === 'provider.connect' && call.input.connection === 'new-model') {
      if (!named || call.input.address !== undefined) throw new Unseen('error=not-asked; no address or sign-in for a model suggestion');
      request = { operation: call.operation, connection: call.input.connection };
    } else if (call.operation === 'provider.connect') {
      const { connection, address } = call.input, kind = PROVIDER_CONNECT_LISTED.find(item => item.id === connection);
      if (!kind) throw new Unseen(`error=unknown-connection; ids: ${PROVIDER_CONNECT_LISTED.map(item => item.id).join(', ')}`);
      if (address !== undefined && !kind.endpoint.editable) throw new Unseen('error=this connection has a fixed address; leave address out');
      const refusal = address === undefined ? null : addressRefusal(address, steps.words);
      if (refusal) throw new Unseen(`${refusal}; nothing was opened`);
      if (address !== undefined && !addressTyped(address, steps.words)) named = false; // the card then shows the address as the model wrote it
      request = { operation: call.operation, connection, ...(address === undefined ? {} : { address }) };
    } else if (call.operation === 'mode.change') request = { operation: call.operation };
    else {
      const visible = await access.visibleRun(), jobs = personJobReads({ projectRoot, scopeId, options, access, visible, maxEntries: context.config.inspection.workers.maxEntries, pages: BOUNDS.pages, signal, say: value => value });
      const matches = call.input.run === undefined ? [] : (await jobsNamed(jobs, call.input.run)).matches;
      if (call.input.run !== undefined && !matches.length) throw new Unseen('error=job-not-found; runs.list gives the short numbers; leave run out to let the person pick');
      request = { operation: call.operation, runId: matches.length === 1 ? matches[0]! : null };
    }
    if (pending) throw new Unseen('error=already-requested');
    signal.throwIfAborted(); requested.add(id); steps.request(callId, named, request);
    return JSON.stringify({ operation: id, state: 'requested', opens: named && id === 'model.use' ? 'the terminal switches when this answer ends' : 'the terminal opens it for the person when this answer ends',
      note: 'Not done yet: end your answer now with one short sentence on what opens. Do not say it is done and do not name a command.' });
  }

  return {
    async openCard(signal, complete) {
      if (ordered) {
        ordered = false;
        if (!complete || cardFailure || signal.aborted) return t('terminal.deliveryOrder.stopped', {}, language);
        return finishDelivery(signal).catch(() => t('terminal.deliveryOrder.unknown', { jobs: t('terminal.deliveryOrder.group', {}, language) }, language));
      }
      let hint: string | undefined;
      if (steps?.cardWindows?.deliveries) {
        if (order) hint = !steps.deliver ? t('terminal.deliveryOrder.witness', {}, language)
          : !complete ? t('terminal.deliveryOrder.stopped', {}, language) : t('terminal.deliveryOrder.notRequested', {}, language);
        else {
          const reason = deliveryOrderHint(steps.words);
          if (reason) hint = reason === 'keyboard' ? t('terminal.deliveryOrder.keyboard', {}, language) : t('terminal.deliveryOrder.phrase', {}, language);
        }
      }
      if (cardFailure || !pending || !steps) return hint ?? cardFailure;
      if (!complete) return t('terminal.step.cardIncomplete', {}, language);
      const { operation, callId, ref, targets } = pending; pending = undefined;
      try {
        const context = await load(), current = await cardTargets(context, accessOf(context), operation, ref, signal);
        const added = current.targets.some(row => !targets.some(old => old.id === row.id && old.revision === row.revision));
        // A changed selection needs a picker. A single surviving item may open only if it is still the same record.
        if ((ref && (added || targets.length !== current.targets.length)) || (added && current.targets.length === 1))
          return t('terminal.step.cardUnavailable', {}, language);
        const missing = new Set(current.unavailable);
        for (const old of targets) if (!current.targets.some(row => row.id === old.id)) missing.add(old.id);
        if (!signal.aborted) steps.request(callId, true, { operation, scopeId, targets: current.targets, ...(missing.size ? { unavailable: missing.size } : {}) });
        return added ? t('terminal.step.cardChanged', {}, language) : hint;
      } catch { return t('terminal.step.cardUnverified', {}, language); }
    },
    async offered() {
      const { ids, asks } = await load().then(async context => { const access = accessOf(context); return { ids: await allowed(access), asks: steps?.words ? (await access.offeredSteps(reference)).filter(supported) : [] }; }).catch(() => ({ ids: [], asks: [] }));
      return ids.length ? [deckentTurnToolSpec(ids, asks, PROVIDER_CONNECT_LISTED.map(kind => kind.id))] : [];
    },
    async authorize(args) {
      // Identical reads are deduplicated after authorization and never reach execute a second time.
      if ((pending || ordered) && isDeckentStep(args?.['operation']) && args?.['mode'] !== 'describe') cardFailure = t('terminal.step.cardMultiple', {}, language);
      try {
        const context = await load(), access = accessOf(context), ids = await allowed(access), asked = args?.['operation'];
        if (steps && isDeckentStep(asked)) return { decision: supported(asked) && (await access.offeredSteps(reference)).includes(asked) ? 'allow' : 'deny', revision: context.document.revision };
        // An id outside the registry holds no authority to refuse; its call is answered with the offered list.
        return { decision: ids.length && (!isDeckentOperation(asked) || ids.includes(asked)) ? 'allow' : 'deny', revision: context.document.revision };
      } catch { return { decision: 'deny', revision: 'unknown' }; }
    },
    async execute(args, signal, callId) {
      const asked = args['operation'];
      try {
        const context = await load(), access = accessOf(context);
        if (isDeckentStep(asked)) return { status: 'ok', text: await step(context, access, asked, args, signal, callId) };
        const ids = await allowed(access), call = planDeckentCall(args, ids);
        if (call.kind === 'refused') return agentToolResult({ status: 'error' as const, text: call.text }, call);
        if (call.kind === 'describe') return { status: 'ok', text: call.text };
        signal.throwIfAborted();
        const secrets = getConfigKnownSecrets(context.config), read = (await handlers(context, access, ids, signal))[call.operation] as (value: unknown) => Promise<DeckentOperationResult<DeckentOperationId>>;
        return { status: 'ok', text: deckentResultText(call.operation, await read(call.input), value => redactForRecord(value, secrets)) };
      } catch (error) {
        return refused(error instanceof Unseen ? error.message : isDeckentStep(asked) ? `error=step-failed (${queryFailure(error).code}); nothing was opened or changed` : `error=read-failed (${queryFailure(error).code}); this is not an empty list`);
      }
    },
  };
};
