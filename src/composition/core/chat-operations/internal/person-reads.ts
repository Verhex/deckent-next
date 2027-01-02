import { loadRunResults } from '#surfaces/index.js';
import { awaitingDeliveryTask, DECKENT_OPERATION_LIMITS, workerKind, type DeckentJobRow, type DeckentOperationInput, type DeckentOperationAccess, type RunView } from '#engine/index.js';
import { localPrincipalPeer, withLocalPrincipalChannel } from '#adapters/index.js';
import { clockText, ErrorRegistry, shortId, type Locale, type ConfigLoadOptions } from '#platform/index.js';
import { inspectSurfaceAccess, inspectSurfaceRunChanges, inspectSurfaceRunIds } from '#composition/core/monitor/index.js';
import { readConfiguredDeliveryRuns } from '#composition/core/runs/index.js';
import { inspectConfiguredWorkers } from '#composition/core/worker-observation/index.js';

export async function deliveryRunIds(root: string, options: ConfigLoadOptions, scopeId: string, prefix: string | null) {
  const ids = await inspectSurfaceRunIds(root, scopeId, options, undefined, prefix ? 'all' : 'unfinished', id => !prefix || id.startsWith(prefix));
  return ids.length > DECKENT_OPERATION_LIMITS.deliveryRuns || prefix && ids.length !== 1 ? [] : ids;
}

export const asPerson = <T>(work: () => Promise<T>) => withLocalPrincipalChannel(undefined, work, localPrincipalPeer());
/** The short name of a job: what was asked, never what a worker answered. */
export const jobTitle = (run: RunView) => { const brief = run.tasks.map(task => task.taskBrief).find(value => value?.title ?? value?.task); return brief?.title ?? brief?.task ?? run.tasks[0]?.id ?? ''; };
/** One job's delivery: its open rows, or the state of a delivery that is done. */
export type JobDelivery = Readonly<{ rollback: 'complete' | 'pending' | null; rollbackText?: string | undefined; multiple: boolean; unknownCheck: boolean; setAside: boolean; incomplete: boolean; status: RunView['deliveryStatus']; available: boolean; open: readonly Omit<DeckentJobRow<'deliveries.list'>, 'run' | 'title'>[]; delivered: string | undefined }>;

/**
 * The reads a first-run AI actor cannot make itself (they ask `attempt/read-output`), made as the person. This file is their only door: the raw views
 * stay in here, and what leaves is a NEW object whose type is the registry's `job` fields, only for jobs the AI actor may inspect. A field a worker's
 * output could reach is an `output` field there and does not fit these types.
 */
export function personJobReads(input: Readonly<{ projectRoot: string; scopeId: string; options: ConfigLoadOptions; access: DeckentOperationAccess; visible: (runId: string) => boolean;
  orderLocale?: Locale; maxEntries: number; pages: number; signal: AbortSignal; say: (value: string, max: number) => string }>) {
  const { projectRoot, scopeId, options, access, visible, say } = input;
  return Object.freeze({
    async runIds(select: 'all' | 'unfinished') {
      // The id list answers a refused or failed read with no ids; "no jobs" may be said only after the same read's access check passed.
      if (!await asPerson(() => inspectSurfaceAccess(projectRoot, scopeId, options))) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      let seen = 0;
      const ids = await asPerson(() => inspectSurfaceRunIds(projectRoot, scopeId, options, undefined, select, id => {
        if (!visible(id)) return false;
        seen++;
        return true;
      }));
      return { ids, partial: seen > input.maxEntries };
    },
    async list({ state, limit }: DeckentOperationInput<'runs.list'>) {
      const listed = state === 'failed-today' ? null : await this.runIds(state === 'open' ? 'unfinished' : 'all');
      const { changes, partial } = await asPerson(() => inspectSurfaceRunChanges(projectRoot, scopeId, options, visible,
        listed?.ids.slice(0, limit), DECKENT_OPERATION_LIMITS.runReceipts, input.signal));
      const local = new Date(), start = local.setHours(0, 0, 0, 0), end = local.setHours(24, 0, 0, 0), today = clockText(start);
      if (listed) return { ...listed, changes, partial: listed.partial || partial, today };
      const ids: string[] = [];
      let unknownFailureTime = 0;
      for (const [id, { failedAt }] of changes) {
        if (failedAt === null) unknownFailureTime++;
        else if (failedAt >= start && failedAt < end) ids.push(id);
      }
      return { ids, changes, partial: partial || unknownFailureTime > 0, today, unknownFailureTime, deliveryFailures: 'not-checked' as const };
    },
    /** Where each job's delivery stands. Null where that cannot be told: an output rule closes one of its attempts to the AI actor, the person cannot see
     * one, or an attempt could not be checked. Missing data never reads as "no rule". A job that could not be read is absent. */
    async deliveries(ids: readonly string[]): Promise<ReadonlyMap<string, { readonly title: string; readonly waitingTitle: string | undefined; readonly revision: number; readonly delivery: JobDelivery | null }>> {
      const jobs = ids.filter(visible), runs = jobs.length ? await asPerson(() => readConfiguredDeliveryRuns(projectRoot, scopeId, jobs, options)).catch(() => []) : [];
      const results = input.orderLocale ? await loadRunResults() : undefined;
      return new Map(runs.map(run => {
        const briefs = run.tasks.flatMap(task => task.resultBrief ?? []), queue = run.targetQueue?.records ?? [];
        // The view is chronological. A retry replaces the stopped ticket for this attempt on this target.
        const tickets = queue.filter((ticket, index) => ticket.state !== 'settled' && ticket.state !== 'cancelled'
          && !((ticket.state === 'expired' || ticket.state === 'parked') && queue.some((later, i) => i > index
            && later.identity.attemptId === ticket.identity.attemptId && later.operation === ticket.operation
            && later.target.kind === ticket.target.kind && later.target.id === ticket.target.id)));
        const told = (attemptId: string) => access.output(attemptId) !== 'closed' && access.personSeesOutput(attemptId);
        // Every task of one read has a brief: none = refused to the person, or the job moved on before its results were read. The queue is a read of its own, so each ticket is judged by its own attempt.
        const checked = run.tasks.every(({ phase, resultBrief: brief }) => brief && (brief.attemptId ? told(brief.attemptId) : phase !== 'accepted' && !brief.deliveryOutlook && !brief.runDelivery))
          && queue.every(ticket => told(ticket.identity.attemptId)) && !(run.targetQueue?.truncated && !tickets.length);
        const waits = briefs.find(brief => !brief.setAside && (brief.deliveryOutlook === 'awaiting-delivery' || brief.deliveryOutlook === 'patch-not-prepared'))?.deliveryOutlook;
        const open = tickets.length ? tickets.map(({ state, responsibility }) => ({ state, by: responsibility })) : waits ? [{ state: waits, by: 'human' }] : [];
        const head = checked && tickets.find(ticket => ticket.position === 1 && ticket.state === 'awaiting-confirmation');
        const brief = head && run.tasks.find(task => task.id === head.identity.taskId)?.taskBrief;
        const waitingTitle = head ? say(brief && (brief.title ?? brief.task?.split('\n')[0]) || head.identity.taskId, 200) : undefined;
        return [run.runId, { revision: run.revision, waitingTitle, title: say(jobTitle(run), 200), delivery: !checked ? null : {
          multiple: run.tasks.length > 1 || run.state.kind !== 'terminal', unknownCheck: run.tasks.some(task => task.decision?.reason === 'worker-check-unknown'), setAside: briefs.some(brief => !!brief.setAside),
          ...(input.orderLocale && { rollbackText: results?.rollbackNotice(run, input.orderLocale) }),
          rollback: briefs.some(brief => brief.runDelivery?.state === 'rolling-back') ? 'pending' as const
            : run.tasks.some(task => task.resultBrief?.runDelivery?.state === 'rolled-back' && awaitingDeliveryTask(run, task)) ? 'complete' as const : null,
          incomplete: !!run.targetQueue?.truncated, status: run.deliveryStatus, available: run.tasks.some(task => awaitingDeliveryTask(run, task)), open, delivered: briefs.map(brief => brief.runDelivery?.state).find(Boolean) } }] as const;
      }));
    },
    /** The workers of visible jobs: those confirmed running, and how many could not be confirmed or are closed to the AI actor by an output rule. */
    async workers() {
      const active: DeckentJobRow<'workers.list'>[] = [];
      let after: string | null = null, partial = false, unconfirmed = 0, hidden = 0;
      for (let page = 0; ; page++) {
        input.signal.throwIfAborted();
        const query: Parameters<typeof inspectConfiguredWorkers>[1] = { schemaVersion: 1 as const, scopeId, source: 'current', after, open: true };
        const source: Awaited<ReturnType<typeof inspectConfiguredWorkers>>['sources'][number] | undefined = (await asPerson(() => inspectConfiguredWorkers(projectRoot, query, options))).sources[0];
        if (source?.status !== 'available') throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
        for (const worker of source.workers) {
          const kind = workerKind(worker);
          if (kind === 'finished' || worker.identity && !visible(worker.identity.runId)) continue;
          if (!worker.identity || access.output(worker.identity.attemptId) === 'closed') hidden++;
          else if (kind !== 'active') unconfirmed++;
          else active.push({ run: shortId(worker.identity.runId), task: say(worker.taskId, 256), process: worker.process });
        }
        if (!(after = source.nextAfter)) break;
        if (page + 1 >= input.pages) { partial = true; break; }
      }
      return { active, partial, unconfirmed, hidden };
    },
  });
}
