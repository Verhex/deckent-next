import { readWorkerFinalReport, attemptIdentitySchema, sameAttemptIdentity, summarizeWorkerEvents, workerActivityPhase, type AttemptIdentity, type RunSnapshot, type VerifiedPrincipal } from '#domain/index.js';
import type { ArtifactReceipt } from '#capabilities/index.js';
import { parseRetainedOutputEnvelope, type RunBoundDispatchStore, type DispatchIdentityAuthorization } from '#engine/core/dispatch/index.js';
import { sealedWorkerEventLog, type WorkerEventLogStore } from './contract.js';
import { projectAttemptWorkerModels, readSealedWorkerEvents, withSignInCommand, type WorkerSignInHolds } from './models.js';
export interface WorkerEventArtifacts { read(scopeId: string, receipt: ArtifactReceipt): Promise<Uint8Array> }
/** Sealed, redacted worker-reported events of one attempt with a deterministic summary and last activity. Evidence for interpretation:
 * the dispatch terminal record, patch and Task evaluation remain the authority for outcome and acceptance. */
export class WorkerTranscriptApplication {
  constructor(private readonly store: Pick<WorkerEventLogStore, 'loadWorkerEventLog'> & RunBoundDispatchStore
    & { loadRun(scopeId: string, runId: string): Promise<RunSnapshot | null> }, private readonly artifacts: WorkerEventArtifacts,
    private readonly authorization: DispatchIdentityAuthorization, private readonly holds?: WorkerSignInHolds) {}
  async inspect(input: AttemptIdentity, principal: VerifiedPrincipal) {
    const identity = attemptIdentitySchema.parse(input);
    await this.authorization.authorizeIdentity('read-output', identity, principal);
    const stored = await this.store.loadWorkerEventLog(identity.scopeId, identity.attemptId), log = sealedWorkerEventLog(stored);
    let finalReport = readWorkerFinalReport('');
    try {
      const dispatch = await this.store.loadBoundDispatch(identity);
      if (dispatch?.output) finalReport = readWorkerFinalReport(parseRetainedOutputEnvelope(
        await this.artifacts.read(identity.scopeId, dispatch.output), identity).stdout);
    } catch { finalReport = { schemaVersion: 1, kind: 'native-worker-report', status: 'unavailable', reason: 'invalid' }; }
    // An unavailable output does not hide a separately sealed event log; it cannot produce a report claim.
    const events = await readSealedWorkerEvents(this.store, this.artifacts, identity);
    // Requested → init → usage → verdict of a pinned worker task (WORKER-CURRENCY-2); null for other tasks.
    const run = await this.store.loadRun(identity.scopeId, identity.runId);
    const model = run ? withSignInCommand(projectAttemptWorkerModels(run, identity.taskId, events), run, identity.taskId, this.holds) : null;
    // The close owner's failure row is this Attempt's not-verified state (`logFailure`), never a sealed log; only for the row's own
    // full identity (the store keys rows by scope and Attempt id alone), any other query keeps the no-record view.
    if (!log || !events) return Object.freeze({ schemaVersion: 2 as const, identity, finalReport, sealed: null, summary: null, activity: null, events: Object.freeze([]), model,
      ...(stored && !log && sameAttemptIdentity(stored.identity, identity) ? { logFailure: 'unverified' as const } : {}) });
    return Object.freeze({ schemaVersion: 2 as const, identity, finalReport, sealed: Object.freeze({ eventCount: log.eventCount, sealedAt: log.sealedAt, projection: log.projection ?? 'complete' }),
      summary: summarizeWorkerEvents(events), activity: workerActivityPhase(events), events: Object.freeze(events.map(event => {
        if (event.kind !== 'cli.observation' || !event.observation.builtinPlugins) return event;
        const plugins = event.observation.builtinPlugins;
        return { ...event, observation: { ...event.observation, builtinPlugins: { names: [], omitted: plugins.names.length + plugins.omitted } } };
      })), model });
  }
}
