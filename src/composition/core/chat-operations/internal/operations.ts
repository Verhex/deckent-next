import { agentToolResult, atLeast, DECKENT_OPERATION_LIMITS as BOUNDS, DECKENT_TOOL_NAME, DeckentOperationAccess, deckentResultText, deckentToolSpec, isDeckentOperation, planDeckentCall, waitingApproval, workerKind,
  type DeckentOperationId, type DeckentOperationInput, type DeckentOperationResult, type RunView, type WorkerObservation } from '#engine/index.js';
import { localIntegrityKeyAbsent, localPrincipalPeer, openReadOnlyApprovalStore, withLocalPrincipalChannel, withMcpPrincipal } from '#adapters/index.js';
import { currencyAmountText, ErrorRegistry, getConfigKnownSecrets, isCodedError, redactForRecord, shortId, terminalSafeText, type ConfigLoadOptions } from '#platform/index.js';
import type { CreateChatOperations } from '#composition/core/agent-turn/index.js';
import { configuredApproval } from '#composition/core/approvals/index.js';
import { inspectConfiguredInvocableModels, loadPeerInvocationContext } from '#composition/core/model-invocation/index.js';
import { inspectSurfaceAccess, inspectSurfaceRunIds } from '#composition/core/monitor/index.js';
import { inspectPeerConfiguredProviderSpendAccount } from '#composition/core/provider-spend/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { readConfiguredDeliveryRuns } from '#composition/core/runs/index.js';
import { inspectConfiguredWorkers } from '#composition/core/worker-observation/index.js';

/** The doctor's own measurement, lent by the CLI host (its checks live in the surfaces, which composition never imports). */
export type InstallationCheck = (projectRoot: string, options: ConfigLoadOptions, signal: AbortSignal) => Promise<{ readonly state: 'ok' | 'warnings' | 'errors'; readonly scopeId: string | null;
  readonly rows: readonly Readonly<{ id: string; state: string; text: string; next?: string; run?: { readonly runId: string; readonly scopeId?: string } }>[] }>;
type Context = Awaited<ReturnType<typeof loadPeerInvocationContext>>;
type Handlers = { readonly [Id in DeckentOperationId]: (input: DeckentOperationInput<Id>) => Promise<DeckentOperationResult<Id>> };
const refused = (detail: string) => agentToolResult({ status: 'error' as const, text: `[deckent] ${DECKENT_TOOL_NAME}: ${detail}` }, 'ordinary');
/** An answer in words that is not a failure of the read: no such job, or a state this actor cannot be told. */
class Unseen extends Error {}

/**
 * Owner 379: the `deckent` tool's operations over the application reads every other surface uses. An operation is offered, and answers, only while
 * BOTH the AI actor and the person hold its registered grants on a policy snapshot read at that moment; no explicit `agent-tool` rule closes the
 * tool. Reads run as the AI actor and their rows are cut to what the person may inspect as well. What a first-run AI actor cannot read itself (the job
 * list, delivery and worker state, this person's models, the doctor) is measured as the person and cut, row by row, to the AI actor's rights;
 * what is left out is counted, never named. Nothing here writes.
 */
export const bindChatOperations = (checkInstallation?: InstallationCheck): CreateChatOperations => input => {
  const { projectRoot, options, peer, scopeId, person, reference, language } = input;
  const asPerson = <T>(work: () => Promise<T>) => withLocalPrincipalChannel(undefined, work, localPrincipalPeer());
  const load = () => withMcpPrincipal(() => loadPeerInvocationContext(projectRoot, scopeId, options, peer, 'read'));
  const accessOf = (context: Context) => new DeckentOperationAccess({ policy: context.document, scopeId, ai: context.principal, person });
  // The doctor is measured by the host's own code; without that port its operation does not exist here.
  const allowed = async (access: DeckentOperationAccess) => (await access.offered(reference)).filter(id => id !== 'installation.check' || checkInstallation);

  function handlers(context: Context, access: DeckentOperationAccess, offered: readonly DeckentOperationId[], signal: AbortSignal): Handlers {
    const secrets = getConfigKnownSecrets(context.config);
    // Redacted before it is cut, so a cut never leaves half of a secret behind.
    const say = (value: string, max: number) => { const safe = redactForRecord(terminalSafeText(value), secrets).replace(/\s+/gu, ' ').trim(); return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe; };
    const maybe = <K extends string>(key: K, value: string | null | undefined, max: number) => (value ? { [key]: say(value, max) } : {}) as { [P in K]?: string };
    async function runIds(select: 'all' | 'unfinished') {
      const visible = await access.visibleRun(), bound = context.config.inspection.workers.maxEntries;
      // Listed as the person (the list also asks `attempt/read-output`, which a first-run AI actor lacks), then cut to the jobs BOTH may inspect; each is read as the AI actor.
      // The id list answers a refused or failed read with no ids; "no jobs" may be said only after the same read's access check passed.
      if (!await asPerson(() => inspectSurfaceAccess(projectRoot, scopeId, options))) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      const list = (kind: typeof select) => asPerson(() => inspectSurfaceRunIds(projectRoot, scopeId, options, undefined, kind)), listed = await list(select);
      // The list looks at the newest `bound` jobs; at that many, older ones may exist.
      return { ids: listed.filter(visible), partial: (select === 'all' ? listed : await list('all')).length >= bound };
    }
    const views = (ids: readonly string[]) => withMcpPrincipal(() => readConfiguredDeliveryRuns(projectRoot, scopeId, ids, options, 'omit'));
    async function approvalsRecorded() {
      const { store, close } = openReadOnlyApprovalStore(await context.path(), context.config.storage.sqlite);
      try { return store.list(scopeId, null, 1).length > 0; } finally { close(); }
    }
    const titleOf = (run: RunView) => { const brief = run.tasks.map(task => task.taskBrief).find(value => value?.title ?? value?.task); return say(brief?.title ?? brief?.task ?? run.tasks[0]?.id ?? '', 200); };
    type Delivery = Readonly<{ open: readonly Omit<DeckentOperationResult<'deliveries.list'>['deliveries'][number], 'run' | 'title'>[]; delivered: string | undefined }>;
    /**
     * Where each job's delivery stands: the recorded state only, taken from the person's own read, since a first-run AI actor holds no `attempt/read-output`.
     * Nothing the worker wrote leaves this function. A job is null where its state cannot be told: an output rule names the AI actor, or the person cannot see it.
     */
    async function deliveryStates(ids: readonly string[]) {
      const runs = ids.length ? await asPerson(() => readConfiguredDeliveryRuns(projectRoot, scopeId, ids, options)).catch(() => []) : [], states = new Map<string, { title: string; delivery: Delivery | null }>();
      for (const run of runs) {
        const briefs = run.tasks.map(task => task.resultBrief), tickets = (run.targetQueue?.records ?? []).filter(ticket => ticket.state !== 'settled' && ticket.state !== 'cancelled');
        const unseen = run.tasks.some(({ phase, resultBrief }) => resultBrief?.attemptId ? access.outputClosed(resultBrief.attemptId) : phase === 'accepted');
        const waits = briefs.find(brief => brief && !brief.setAside && (brief.deliveryOutlook === 'awaiting-delivery' || brief.deliveryOutlook === 'patch-not-prepared'))?.deliveryOutlook;
        const open = tickets.length ? tickets.map(ticket => ({ state: ticket.state, by: ticket.responsibility, ...(ticket.position ? { position: ticket.position } : {}) })) : waits ? [{ state: waits, by: 'human' }] : [];
        states.set(run.runId, { title: titleOf(run), delivery: unseen ? null : { open, delivered: briefs.map(brief => brief?.runDelivery?.state).find(Boolean) } });
      }
      return states;
    }
    function summary(run: RunView, known: Delivery | null | undefined) {
      const { state } = run, waitsFor = state.kind === 'parked' ? state.reason : run.workerApprovalWaits?.some(wait => wait.status === 'awaiting-decision') ? 'worker-approval'
        : run.quotaWaits?.length || run.channelWaits?.length ? 'quota' : run.exitEvidenceWaits?.length ? 'exit-evidence' : null;
      const delivery = known ? known.open[0]?.state ?? known.delivered : 'not-visible';
      return { run: shortId(run.runId), title: titleOf(run), state: state.kind === 'terminal' ? state.outcome : state.kind, ...maybe('waitsFor', waitsFor, 80),
        ...maybe('problem', state.kind === 'parked' ? state.failureCode : null, 128), ...(run.cancellationRequested && state.kind !== 'terminal' ? { cancelling: true as const } : {}), ...maybe('delivery', delivery, 40),
        tasks: { total: run.tasks.length, done: run.tasks.filter(task => task.phase === 'accepted').length } };
    }
    const answers: Handlers = {
      async 'runs.list'({ state, limit }) {
        const { ids, partial } = await runIds(state === 'open' ? 'unfinished' : 'all'), page = ids.slice(0, limit), states = await deliveryStates(page), waiting = offered.includes('approvals.list') ? await answers['approvals.list']({}) : null;
        return { total: ids.length, ...(waiting ? { awaitingApproval: waiting.partial ? atLeast(waiting.total) : waiting.total } : {}), ...(partial ? { partial: true as const } : {}),
          runs: (await views(page)).map(run => summary(run, states.get(run.runId)?.delivery)) };
      },
      async 'runs.show'({ run: asked }) {
        const wanted = asked.trim().replace(/^#/u, ''), { ids, partial } = await runIds('all'), matches = ids.includes(wanted) ? [wanted] : wanted.length < BOUNDS.minRunPrefix ? [] : ids.filter(id => id.startsWith(wanted));
        if (matches.length !== 1) throw new Unseen(matches.length ? `error=ambiguous-job; ${matches.length} jobs start with it, use more characters` : `error=job-not-found${partial ? ` among the newest ${ids.length} jobs` : ''}; runs.list gives the short numbers`);
        const [run] = await views(matches);
        if (!run) throw new Unseen('error=job-not-found; runs.list gives the short numbers');
        return { ...summary(run, (await deliveryStates(matches)).get(run.runId)?.delivery), total: run.tasks.length, tasks: run.tasks.map(task => ({ title: say(task.taskBrief?.title ?? task.taskBrief?.task ?? task.id, 200), phase: say(task.phase, 40),
          ...maybe('model', task.taskBrief?.model?.modelId, 128), ...maybe('verdict', task.resultBrief?.evaluation.verdict, 40),
          ...maybe('problem', task.notAcceptedReason ?? task.skippedReason ?? task.resultBrief?.evaluation.reason, 128),
          ...(task.resultBrief?.openIssues?.length ? { openIssues: task.resultBrief.openIssues.slice(0, 5).map(issue => say(issue, 300)) } : {}) })) };
      },
      async 'workers.list'() {
        const visible = await access.visibleRun(), found: WorkerObservation[] = [];
        let after: string | null = null, partial = false;
        for (let page = 0; ; page++) {
          signal.throwIfAborted();
          const query: Parameters<typeof inspectConfiguredWorkers>[1] = { schemaVersion: 1 as const, scopeId, source: 'current', after, open: true };
          const source: Awaited<ReturnType<typeof inspectConfiguredWorkers>>['sources'][number] | undefined = (await asPerson(() => inspectConfiguredWorkers(projectRoot, query, options))).sources[0];
          if (source?.status !== 'available') throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
          found.push(...source.workers.filter(worker => worker.identity && visible(worker.identity.runId) && workerKind(worker) !== 'finished'));
          if (!(after = source.nextAfter)) break;
          if (page + 1 >= BOUNDS.pages) { partial = true; break; }
        }
        // Read as the person, like the job list; only job, task and process state are told, and an output rule against the AI actor hides the worker.
        const told = found.filter(worker => !access.outputClosed(worker.identity!.attemptId)), active = told.filter(worker => workerKind(worker) === 'active'), hidden = found.length - told.length, unconfirmed = told.length - active.length;
        return { total: active.length, ...(partial ? { partial } : {}), ...(unconfirmed ? { unconfirmed } : {}), ...(hidden ? { hidden } : {}),
          workers: active.map(worker => ({ run: shortId(worker.identity!.runId), task: say(worker.taskId, 256), process: worker.process })) };
      },
      async 'approvals.list'() {
        const limit = context.config.approvals.pageSize, now = Date.now(), waiting: DeckentOperationResult<'approvals.list'>['approvals'] = [];
        let afterId: string | null = null, partial = false;
        for (let page = 0; ; page++) {
          signal.throwIfAborted();
          // No key and no card in the ledger: nothing was ever sealed here. A key that is unusable, or gone while cards exist, stays a failure, never "no approvals".
          const rows = await withMcpPrincipal(() => configuredApproval(projectRoot, 'list', { schemaVersion: 1, scopeId, afterId, limit }, options, peer))
            .catch(async (error: unknown) => { if (isCodedError(error, 'INTEGRITY_KEY_UNAVAILABLE') && await localIntegrityKeyAbsent(context.layout, context.config.approvals.keyFile) && !await approvalsRecorded()) return []; throw error; }) as Extract<Awaited<ReturnType<typeof configuredApproval>>, readonly unknown[]>;
          for (const record of rows) { const row = waitingApproval(record, now); if (row) waiting.push({ ...row, summary: say(row.summary, 300) }); }
          if (rows.length < limit) break;
          if (page + 1 >= BOUNDS.pages) { partial = true; break; }
          afterId = rows.at(-1)!.request.approvalId;
        }
        return { total: waiting.length, ...(partial ? { partial } : {}), approvals: waiting };
      },
      async 'deliveries.list'() {
        const { ids, partial } = await runIds('unfinished'), page = ids.slice(0, BOUNDS.deliveryRuns), states = await deliveryStates(page);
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
        const visible = await access.visibleDoctorRow(measured), elsewhere = measured !== null && measured !== scopeId ? measured : null, shown = rows.filter(row => visible(row) && !(elsewhere && row.text.includes(elsewhere))), hidden = rows.length - shown.length;
        return { total: shown.length, state: shown.some(row => row.state === 'error') ? 'errors' : shown.length ? 'warnings' : hidden ? 'not-fully-visible' : 'ok', ...(hidden ? { hidden } : {}), problems: shown.map(row => ({ check: say(row.id, 80), level: say(row.state, 20), text: say(row.text, 400), ...maybe('next', elsewhere ? null : row.next, 400) })) };
      },
    };
    return answers;
  }

  return {
    async offered() { const ids = await load().then(context => allowed(accessOf(context))).catch(() => []); return ids.length ? [deckentToolSpec(ids)] : []; },
    async authorize(args) {
      try {
        const context = await load(), ids = await allowed(accessOf(context)), asked = args?.['operation'];
        // An id outside the registry holds no authority to refuse; its call is answered with the offered list.
        return { decision: ids.length && (!isDeckentOperation(asked) || ids.includes(asked)) ? 'allow' : 'deny', revision: context.document.revision };
      } catch { return { decision: 'deny', revision: 'unknown' }; }
    },
    async execute(args, signal) {
      try {
        const context = await load(), access = accessOf(context), ids = await allowed(access), call = planDeckentCall(args, ids);
        if (call.kind === 'refused') return agentToolResult({ status: 'error' as const, text: call.text }, call);
        if (call.kind === 'describe') return { status: 'ok', text: call.text };
        signal.throwIfAborted();
        const secrets = getConfigKnownSecrets(context.config), read = handlers(context, access, ids, signal)[call.operation] as (value: unknown) => Promise<DeckentOperationResult<DeckentOperationId>>;
        return { status: 'ok', text: deckentResultText(call.operation, await read(call.input), value => redactForRecord(value, secrets)) };
      } catch (error) {
        return refused(error instanceof Unseen ? error.message : `error=read-failed (${queryFailure(error).code}); this is not an empty list`);
      }
    },
  };
};
