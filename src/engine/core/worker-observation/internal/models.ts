import { readWorkerModelPin, summarizeWorkerEvents, viewWorkerModels, workerEventSchema, type AttemptIdentity, type RunSnapshot,
  type VerifiedPrincipal, type WorkerEvent, type WorkerEventSummary, type WorkerModelView } from '#domain/index.js';
import { isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS } from '#platform/index.js';
import type { DispatchIdentityAuthorization } from '#engine/core/dispatch/index.js';
import { sealedWorkerEventLog, WorkerObservationError, type WorkerEventLogStore, type WorkerUsageEvidence } from './contract.js';
import type { WorkerEventArtifacts } from './transcript.js';

type SealedLogs = Pick<WorkerEventLogStore, 'loadWorkerEventLog'>;
const denied = (error: unknown) => !!error && typeof error === 'object' && 'code' in error && isAuthorizationRefusal(error.code, { include: PERSON_AUTHORIZATION_REFUSALS });
/** Sealed, redacted events of one attempt, or null without a sealed log (no row, or the close owner's failure row). A log that is not an event
 * stream of this attempt is invalid. */
export async function readSealedWorkerEvents(store: SealedLogs, artifacts: WorkerEventArtifacts, identity: AttemptIdentity): Promise<readonly WorkerEvent[] | null> {
  const log = sealedWorkerEventLog(await store.loadWorkerEventLog(identity.scopeId, identity.attemptId));
  if (!log) return null;
  if (JSON.stringify(log.identity) !== JSON.stringify(identity)) throw new WorkerObservationError('WORKER_OBSERVATION_INVALID');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await artifacts.read(identity.scopeId, log.events));
    return Object.freeze(text.split('\n').filter(Boolean).map(line => workerEventSchema.parse(JSON.parse(line))));
  } catch { throw new WorkerObservationError('WORKER_OBSERVATION_INVALID'); }
}

/** One model row per pinned task of a Run (WORKER-CURRENCY-2); `attemptId` null before a task is bound. */
export type TaskWorkerModel = WorkerModelView & Readonly<{ taskId: string; attemptId: string | null }>;
type PinnedRun = Pick<RunSnapshot, 'execution' | 'bindings'>;
/** Requested (the Run's frozen pin) → init → usage → verdict from already read evidence: sealed events win, else the live projection (`pending`). */
export function projectAttemptWorkerModels(run: PinnedRun, taskId: string, sealed: readonly WorkerEvent[] | null, live: WorkerEventSummary | null = null): WorkerModelView | null {
  const pinned = readWorkerModelPin(run.execution.tasks.find(task => task.taskId === taskId)?.profile.parameters);
  if (!pinned) return null;
  return viewWorkerModels({ ...pinned, summary: sealed ? summarizeWorkerEvents(sealed) : live, evidence: sealed ? 'sealed' : live ? 'live' : 'none' });
}
/** The same row read from the ledger (null when the task is not a pinned worker task). Reading sealed evidence is the caller's `read-output` decision. */
export async function describeAttemptWorkerModels(run: PinnedRun, identity: AttemptIdentity, store: SealedLogs, artifacts: WorkerEventArtifacts,
  live: WorkerEventSummary | null = null): Promise<WorkerModelView | null> {
  const pinned = readWorkerModelPin(run.execution.tasks.find(task => task.taskId === identity.taskId)?.profile.parameters);
  if (!pinned) return null;
  let sealed;
  try { sealed = await readSealedWorkerEvents(store, artifacts, identity); }
  catch (error) {
    if (!(error instanceof WorkerObservationError)) throw error;
    return viewWorkerModels({ ...pinned, summary: null, evidence: 'invalid' });
  }
  return projectAttemptWorkerModels(run, identity.taskId, sealed, live);
}
/** Model row and usage summary of an observed attempt, from one read of the sealed log. */
type AttemptWorkerEvidence = Readonly<{ model: WorkerModelView | null; usage: WorkerEventSummary | null; usageEvidence: WorkerUsageEvidence }>;
/** Model row of an observed attempt from the ledger (the Run's pin; sealed verdict, else live `pending`) plus its usage (sealed summary, else live): model null when not a
 * pinned worker task; unavailable when evidence could not be read. An invalid sealed log gives model evidence 'invalid', no usage. */
export async function observeAttemptWorkerModels(ledger: SealedLogs & { loadRun(scopeId: string, runId: string): Promise<RunSnapshot | null> },
  artifacts: WorkerEventArtifacts, identity: AttemptIdentity, live: WorkerEventSummary | null): Promise<AttemptWorkerEvidence> {
  try {
    const run = await ledger.loadRun(identity.scopeId, identity.runId);
    const pinned = readWorkerModelPin(run?.execution.tasks.find(task => task.taskId === identity.taskId)?.profile.parameters);
    let sealed: readonly WorkerEvent[] | null;
    try { sealed = await readSealedWorkerEvents(ledger, artifacts, identity); }
    catch (error) {
      if (!(error instanceof WorkerObservationError)) throw error;
      return Object.freeze({ model: pinned ? viewWorkerModels({ ...pinned, summary: null, evidence: 'invalid' }) : null, usage: null, usageEvidence: 'invalid' });
    }
    const usage = sealed ? summarizeWorkerEvents(sealed) : live;
    return Object.freeze({ model: pinned && run ? projectAttemptWorkerModels(run, identity.taskId, sealed, live) : null, usage, usageEvidence: sealed ? 'sealed' as const : live ? 'live' as const : 'none' as const });
  } catch { return Object.freeze({ model: null, usage: null, usageEvidence: 'unavailable' }); }
}
/** The host's current sign-in holds of a Run's tasks (the read `workers list` and `pool` use). */
export type WorkerSignInHolds = (tasks: RunSnapshot['execution']['tasks']) => readonly Readonly<{ taskId: string; stopped: boolean; loginCommand?: string | undefined }>[];
/** Adds the exact sign-in command from the host's hold, never from the worker's own words. */
export function withSignInCommand<T extends WorkerModelView | null>(view: T, run: PinnedRun, taskId: string, holds?: WorkerSignInHolds): T {
  const command = view?.endCause?.code === 'NATIVE_AGENT_LOGIN_REQUIRED' && holds?.(run.execution.tasks.filter(task => task.taskId === taskId)).find(row => row.stopped)?.loginCommand;
  return command ? Object.freeze<T>({ ...view, endCause: Object.freeze({ ...view!.endCause!, signInCommand: command }) }) : view;
}
/** Model rows of a Run for `run inspect`; an attempt the caller may not read shows only the requested pin (evidence `denied`). */
export async function describeRunWorkerModels(run: PinnedRun, principal: VerifiedPrincipal, store: SealedLogs, artifacts: WorkerEventArtifacts,
  authorization: DispatchIdentityAuthorization, holds?: WorkerSignInHolds, refusal?: (identity: AttemptIdentity) => Promise<string | null>): Promise<readonly TaskWorkerModel[]> {
  const rows: TaskWorkerModel[] = [];
  for (const task of run.execution.tasks) {
    const pinned = readWorkerModelPin(task.profile.parameters);
    if (!pinned) continue;
    const identity = run.bindings.find(binding => binding.identity.taskId === task.taskId)?.identity ?? null;
    let view = viewWorkerModels({ ...pinned, summary: null, evidence: 'none' });
    if (identity) {
      try { await authorization.authorizeIdentity('read-output', identity, principal); }
      catch (error) {
        if (!denied(error)) throw error;
        rows.push(Object.freeze({ ...viewWorkerModels({ ...pinned, summary: null, evidence: 'denied' }), taskId: task.taskId, attemptId: identity.attemptId })); continue;
      }
      view = withSignInCommand(await describeAttemptWorkerModels(run, identity, store, artifacts) ?? view, run, task.taskId, holds);
      // A start refused before any worker has no event log: its own record is the only cause.
      const code = run.bindings.some(row => row.identity === identity && row.observedKind === 'launch-refused') ? await refusal?.(identity) : null;
      if (code) view = Object.freeze({ ...view, endCause: Object.freeze({ code, termination: 'confirmed' as const }) });
    }
    rows.push(Object.freeze({ ...view, taskId: task.taskId, attemptId: identity?.attemptId ?? null }));
  }
  return Object.freeze(rows);
}
