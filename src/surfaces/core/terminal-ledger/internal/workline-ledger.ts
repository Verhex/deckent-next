import { isDamagedRun, type ObservedRun } from '#surfaces/core/recovery-text/index.js';
import type { RunInspectionApplication, SurfacePublicationKind, RunView, WorkerObservationReport } from '#engine/index.js';
import type { WorkerAttemptIdentity, WorkLedgerEntry } from './work-ledger.js';
import type { ListApprovalPage, WorklineApproval } from './approval-watch.js';
import type { StandingScope, SurfaceFollowEvent } from '#surfaces/core/terminal-kit/index.js';
import { runViewToLedgerEntry, workerReportToLedgerEntries } from './work-ledger.js';
import LIST from './run-list.json' with { type: 'json' };
export interface WorklineSurfaceSnapshot { readonly scopeId: string; readonly denied: readonly SurfacePublicationKind[];
  readonly runs?: readonly RunView[]; readonly workers?: WorkerObservationReport; readonly approvals?: readonly WorklineApproval[]; readonly approvalsTruncated?: boolean;
}
export interface WorklineLedgerPorts {
  /** Collection-authorized current state. Required for production push startup, invalidation and resync. */
  /** `runs`: absent reads every Run; else the Runs that may still change or owe a delivery and those named in `also` (this session's own). */
  readonly readSurfaceSnapshot?: (kinds: readonly SurfacePublicationKind[], signal: AbortSignal, runs?: Readonly<{ also: readonly string[] }>) => Promise<WorklineSurfaceSnapshot>;
  readonly scopeId: string;
  readonly clearSessionStanding?: (sessionId: string) => Promise<void>;
  readonly listWorkers: () => Promise<WorkerObservationReport>;
  readonly inspectRun: (runId: string) => Promise<RunView | null>;
  readonly inspectRunControl?: (runId: string) => Promise<Readonly<{ run: RunView | null; controlBinding?: string }>>;
  readonly inspectRunObservation?: (runId: string) => Promise<ObservedRun | null>;
  /** /deliver's read: the recorded views of the Runs that exist, in the asked order, in one call. It carries nothing only the service process knows
   * (progression, sign-in waits), so no other list uses it. */
  readonly readDeliveryRuns?: (runIds: readonly string[]) => Promise<readonly RunView[]>;
  readonly inspectRunAnswer?: (runId: string) => Promise<Readonly<{ run: RunView | null }>
    & Pick<Awaited<ReturnType<RunInspectionApplication['inspectWithModels']>>, 'selectAnswerQuestion'>>;
  /** alpha.54 g: the summary lines of each queue row of a Run window (same reader and renderer as the delivery card, under the person's own grants; an unreadable one renders as not available). */
  readonly queueSummaryLines?: (views: NonNullable<RunView['targetQueue']>['records']) => Promise<readonly (readonly string[])[]>;
  /** Newest first. `unfinished`: only Runs that may still change or owe a delivery; a port without the selection answers with every id. */
  readonly listRunIds?: (select?: 'unfinished') => Promise<readonly string[]>;
  /** The most ids `listRunIds` returns: a list this long may leave older Runs out. */
  readonly runListLimit?: number;
  readonly workerHeartbeatMs?: number;
  /** When set, replaces polling for that watch. The runtime owns the event source. */
  readonly followWorkers?: (signal: AbortSignal) => AsyncIterable<readonly WorkLedgerEntry[]>;
  readonly followRuns?: (signal: AbortSignal) => AsyncIterable<readonly WorkLedgerEntry[]>;
  /** Cursor-aware approval/run/worker push. When set, replaces polling. The runtime owns the source. */
  readonly followEvents?: (signal: AbortSignal) => AsyncIterable<SurfaceFollowEvent>;
  /** Sealed worker transcript of one attempt, rendered by the CLI renderer (attempt `read-output` policy applies). */
  readonly inspectTranscript?: (attempt: WorkerAttemptIdentity) => Promise<string>;
  /** One page of the scope's approval records through the runtime approval application. */
  readonly listApprovalPage?: ListApprovalPage;
  /** Records one explicit operator decision through the runtime (same live-session path as `approvals decide`). */
  /** `reason`: the person's own words from the card (Tab), recorded with the decision; absent: the surface's default sentence. */
  readonly decideApproval?: (approval: Pick<WorklineApproval, 'approvalId' | 'revision' | 'decisionCapability'>, decision: 'allow' | 'deny', standing?: StandingScope, reason?: string) => Promise<WorklineApproval
    /** After a yes to a job's start outside `/do` (which carries its own plan through): starts it, or says what is left; null for any other approval. */
    & Readonly<{ startWork?: () => Promise<Readonly<{ text: string; run?: RunView }> | null> }>>;
  /** Owner 373: whether this plan card's yes also grants a job permit, and the person's answer that takes it out (recorded before the yes). */
  readonly offersPermit?: (approval: Pick<WorklineApproval, 'approvalId' | 'runId'>) => Promise<boolean>;
  /** Whether this terminal showed the Run's plan card with a delivery permit that was not taken back there. */
  readonly permitGiven?: (runId: string) => boolean;
  readonly withdrawPermit?: (approval: Pick<WorklineApproval, 'approvalId' | 'runId'>) => Promise<void>;
  /** Governed run cancellation (`run cancel`) against the inspected revision; returns the rendered typed outcome. */
  readonly cancelRun?: (runId: string, expectedRevision: number) => Promise<string>;
  /** Y1 (owner 2026-10-14): the governed Run controls of `run hold|resume|close` against the inspected revision; returns the rendered typed outcome.
   * `reason` is a hold's note (the person's own words from the card; absent: the surface's default sentence). Policy decides on every call. */
  readonly controlRun?: (runId: string, action: RunControlAction, expectedRevision: number, reason?: string, binding?: string) => Promise<string>;
  /** BR2 (K7 port): the person's answer to a task's needs-input question through `run resume --task --answer`'s own lifecycle command (`answer`)
   * against the inspected revision; returns the rendered typed outcome. Human-only: the service records the person as the decider. */
  readonly answerTask?: (runId: string, taskId: string, answer: string, expectedRevision: number) => Promise<string>;
  /** Owner 266: the retained patch of a task's bound attempt, as the accept card shows it before the question. */
  readonly inspectTaskPatch?: (runId: string, taskId: string) => Promise<TaskPatchEvidence>;
  /** Owner 266: a person's accept of a task whose worker could not confirm its check, bound to the attempt whose patch the card showed. */
  readonly acceptTask?: (runId: string, taskId: string, attemptId: string, expectedRevision: number, shown: Readonly<{ binding: string; patch: string }>) => Promise<string>;
}
/** `shown`: the target binding and receipt digest of the patch read, which the accept carries (owner 266); absent: the card cannot be accepted. */
export type TaskPatchEvidence = Readonly<{ attemptId: string; files: readonly Readonly<{ path: string; added: number; removed: number }>[]; added: number; removed: number;
  shown?: Readonly<{ binding: string; patch: string }> }>;
/** The human Run controls the terminal offers; `answer` (`answerTask`), `accept` and `reject` are separate decisions and are not here. */
export type RunControlAction = 'hold' | 'resume' | 'close';

export async function loadRunViewsForWatch(ports: WorklineLedgerPorts): Promise<ObservedRun[]> {
  return ports.listRunIds ? inspectRunViews(ports, await ports.listRunIds()) : [];
}
/** The Runs that may still change or owe a delivery, and those named in `also`: each inspection costs the service a full authorized read. */
export async function loadUnfinishedRunViews(ports: WorklineLedgerPorts, also: readonly string[] = []): Promise<ObservedRun[]> {
  return ports.listRunIds ? inspectRunViews(ports, new Set([...await ports.listRunIds('unfinished'), ...also])) : [];
}
/** The same Runs for /deliver, in one read where the host offers it. */
export async function loadDeliveryRunViews(ports: WorklineLedgerPorts, also: readonly string[] = []): Promise<readonly RunView[]> {
  if (!ports.readDeliveryRuns || !ports.listRunIds) return loadUnfinishedRunViews(ports, also);
  const ids = [...new Set([...await ports.listRunIds('unfinished'), ...also])];
  return ids.length ? readRecordedRuns(ports, ids) : [];
}
/** The recorded views in one call; with a damaged record among them each Run is read alone, so that only the damaged one is missing. */
const readRecordedRuns = (ports: WorklineLedgerPorts, ids: readonly string[]): Promise<readonly RunView[]> =>
  ports.readDeliveryRuns!(ids).catch((error: unknown) => { if (!isDamagedRun(error)) throw error; return inspectRunViews(ports, ids); });
/**
 * Reads the Runs of an open list part by part, in the list's order, and hands over each part (`null`: gone, or its record is `damaged`). A finished Run needs no answer only the
 * service process has (why a Run stands), so a part's finished Runs come in one read where the host offers it; one found open again is inspected.
 */
export async function readRunViewParts(ports: WorklineLedgerPorts, ids: readonly string[], active: () => boolean,
  show: (part: ReadonlyMap<string, ObservedRun | null>, damaged: ReadonlySet<string>) => void | Promise<void>, size: number = LIST.partRuns, open?: ReadonlySet<string>): Promise<void> {
  const unfinished = open ?? new Set(ids.length ? await ports.listRunIds?.('unfinished') : []);
  for (let from = 0; from < ids.length && active(); from += size) {
    const part = ids.slice(from, from + size), finished = part.filter(id => !unfinished.has(id));
    const read = new Map((ports.readDeliveryRuns && finished.length ? await readRecordedRuns(ports, finished) : []).filter(run => run.state?.kind === 'terminal').map(run => [run.runId, run as ObservedRun]));
    const views = new Map<string, ObservedRun | null>(), damaged = new Set<string>();
    for (const id of part) {
      if (!active()) return;
      views.set(id, read.get(id) ?? (await inspectRunViews(ports, [id], damaged))[0] ?? null);
    }
    if (active()) await show(views, damaged);
  }
}
/** A damaged record keeps no other Run from being read; the lists name it (`damaged`). */
async function inspectRunViews(ports: WorklineLedgerPorts, ids: Iterable<string>, damaged?: Set<string>): Promise<ObservedRun[]> {
  const views: ObservedRun[] = [];
  for (const runId of ids) {
    const view = await (ports.inspectRunObservation ?? ports.inspectRun)(runId).catch((error: unknown) => { if (!isDamagedRun(error)) throw error; damaged?.add(runId); return null; });
    if (view) views.push(view);
  }
  return views;
}
/** Every Run for the live list. A Run outside `unfinished` keeps the view in `settled`, which holds only views seen closed; the caller decides
 * whether the returned `settled` may serve a later read. */
export async function loadLiveRunViews(ports: WorklineLedgerPorts, settled: ReadonlyMap<string, ObservedRun> = new Map()): Promise<{ readonly views: ObservedRun[]; readonly settled: ReadonlyMap<string, ObservedRun> }> {
  const views: ObservedRun[] = [], next = new Map<string, ObservedRun>();
  if (!ports.listRunIds) return { views, settled: next };
  // The ids first: a listed Run outside the later `unfinished` read was already finished then, before it is inspected.
  const ids = await ports.listRunIds(), unfinished = new Set(await ports.listRunIds('unfinished'));
  const held = new Map([...settled].filter(([runId]) => !unfinished.has(runId)));
  await readRunViewParts(ports, ids.filter(runId => !held.has(runId)), () => true, part => { for (const [runId, view] of part) if (view) held.set(runId, view); }, LIST.partRuns, unfinished);
  for (const runId of ids) {
    const view = held.get(runId);
    if (!view) continue;
    views.push(view); if (!unfinished.has(runId) && view.state.kind === 'terminal') next.set(runId, view);
  }
  return { views, settled: next };
}

export async function ledgerEntriesForRuns(ports: WorklineLedgerPorts, idPrefix: string): Promise<WorkLedgerEntry[]> {
  const views = await loadRunViewsForWatch(ports);
  return views.map(run => runViewToLedgerEntry(run, `${idPrefix}-run-${run.runId}`));
}

export async function ledgerEntriesForWorkers(ports: WorklineLedgerPorts, idPrefix: string): Promise<WorkLedgerEntry[]> {
  const report = await ports.listWorkers();
  return workerReportToLedgerEntries(report, idPrefix);
}

export async function ledgerEntryForRun(ports: WorklineLedgerPorts, runId: string, idPrefix: string): Promise<WorkLedgerEntry | null> {
  const run = await (ports.inspectRunObservation ?? ports.inspectRun)(runId);
  if (!run) return null;
  return runViewToLedgerEntry(run, `${idPrefix}-run-${runId}`);
}
