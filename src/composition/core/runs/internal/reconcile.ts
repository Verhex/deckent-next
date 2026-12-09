import { recordedExecutionSupervisor } from '#composition/core/supervisors/index.js';
import { join } from 'node:path';
import { inspectProductDirectory, jsonRecordDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { attemptIdentitySchema, type AttemptIdentity } from '#domain/index.js';
import { openLocalIntegrityAuthority, FileArtifactStore } from '#adapters/index.js';
import { verifiedPrincipal, AuditApplication, LostDispatchApplication, dispatchFenceReceiptId, removeDispatchLaunchRecord, authenticate, DispatchApplication, DispatchPolicyAuthorization, DispatchError, PolicyAuthorizationError, type DispatchStore, type RunBoundDispatchStore, type DispatchAuthorization, type DispatchIdentityAuthorization } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
/** Reconcile a recorded attempt; callers cannot supply executable, workspace or supervisor options.
 * Observation may settle an exited process, never launch/retry it or accept a Task's business result.
 */
export const reconcileConfiguredAttempt = (projectRoot: string, input: AttemptIdentity, options: ConfigLoadOptions = {}, firstUse: FirstUse = 'create') => reconcileAttemptFor(projectRoot, input, options, null, firstUse);
/** S6R-3 `step` (the Nervous broker's executors and, 246a, the person's cancel on a machine proof only; no public entry passes it): write the first fence (MARK-LOST-ATOMIC) after one fresh
 * observation that retains a running incarnation; `stop` then issues the authorized cancellation. A fenced exit settles nothing (stop issued, proof pending). */
export async function reconcileAttemptFor(projectRoot: string, input: AttemptIdentity, options: ConfigLoadOptions, step: 'fence' | 'stop' | null, firstUse: FirstUse = 'create', proofFirst = false) {
  try {
    const identity = attemptIdentitySchema.parse(input);
    const { config, layout, document, principal, path } = await loadConfiguredScopeContext(projectRoot, identity.scopeId, options, 'write', undefined, undefined, firstUse);
    const verifier = verifiedPrincipal(principal);
    const authorization: DispatchAuthorization & DispatchIdentityAuthorization = new DispatchPolicyAuthorization(contextPolicySource({ layout, config }));
    const actor = await authenticate(verifier, undefined, identity.scopeId);
    await authorization.authorizeIdentity('reconcile', identity, actor);
    const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });

    try {
      const dispatchStore: DispatchStore & RunBoundDispatchStore = store;
      const recorded = await dispatchStore.loadBoundDispatch(identity);
      if (!recorded) throw new DispatchError('DISPATCH_NOT_ADMITTED');
      const run = await store.loadRun(identity.scopeId, identity.runId), attempt = await store.load(identity.scopeId, identity.attemptId);
      if (!run || !attempt) throw new DispatchError('DISPATCH_NOT_ADMITTED');
      const artifactRoot = await inspectProductDirectory(layout, 'artifacts');
      const artifacts = new FileArtifactStore({ root: artifactRoot, maxBytes: config.artifacts.maxBytes });
      const supervisor = recordedExecutionSupervisor(recorded, { config, layout, store, artifacts });
      // 246a: the cancel-driven release writes the fence only when the machine proof already holds for a native worker's recorded
      // incarnation (decision 238); without it (no incarnation, a live or reused process, a container worker) nothing is written here.
      if (proofFirst && !await store.loadRunReceipt(identity.scopeId, dispatchFenceReceiptId(identity, recorded.owner))
        && !(recorded.worker?.kind === 'process' && await supervisor.observeTermination?.(recorded.request, recorded.worker))) {
        return Object.freeze({ schemaVersion: 1 as const, layout, reconciliation: Object.freeze({ identity, status: 'unresolved' as const, terminal: recorded.terminal, outputRecorded: !!recorded.output }) });
      }
      const app = new DispatchApplication(dispatchStore, supervisor, verifier, authorization, principal.id, artifacts);
      const fenced = await store.loadRunReceipt(identity.scopeId, dispatchFenceReceiptId(identity, recorded.owner)), settled = step && !fenced ? await app.reconcile(recorded.request) : null;
      if (settled ? settled.kind === 'unresolved' : fenced) {
        // Astra 4019 c (246a): on the public entry (CLI and MCP reconcile, `step` null) a prior fence reaches the release writer, so the release is
        // authorised here on its own and at this moment (`attempt.release`); a reconcile-only caller writes nothing and the slot stays held.
        // The Nervous broker's steps (the owner's standing grant) and the person's cancel (it checks both first) keep their paths.
        if (!step && !await authorization.authorizeIdentity('release', identity, actor).then(() => true, error => { if (error instanceof PolicyAuthorizationError) return false; throw error; })) {
          return Object.freeze({ schemaVersion: 1 as const, layout, reconciliation: Object.freeze({ identity, status: 'unresolved' as const, terminal: recorded.terminal, outputRecorded: !!recorded.output }) });
        }
        const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
        const recovery = new LostDispatchApplication(store, verifier, authorization, {
          observe: record => supervisor.observe(record.request),
          termination: record => supervisor.observeTermination?.(record.request, record.worker!) ?? Promise.resolve(null),
          createdAbsence: record => supervisor.observeCreatedAbsence?.(record.request, record.containerId!) ?? Promise.resolve(null),
        }, target => new AuditApplication(target, integrity), document.revision, Date.now);
        const command = { schemaVersion: 1, identity, expectedRunRevision: run.revision, expectedAttemptRevision: attempt.revision };
        if (step === 'stop') {
          await recovery.fence(command); await app.cancel(recorded.request).catch(error => { if (!(error instanceof DispatchError && error.code === 'DISPATCH_FENCED')) throw error; });
          // S6R-4 (lead on s6r3 Q3): a never-started container (only its created id retained) is removed by that id, so its absence can prove the release.
          const lost = await dispatchStore.loadBoundDispatch(identity);
          if (lost && !lost.worker && lost.containerId) await supervisor.removeCreatedContainer?.(lost.request, lost.containerId);
        }
        const recovered = await recovery.recover(command), kept = await dispatchStore.loadBoundDispatch(identity), crashes = await inspectProductDirectory(layout, 'crashes').catch(() => null);
        // The case ends in a release: the launcher's records of this Attempt are pruned (its sealed detection keeps the evidence summary).
        if (recovered.decision.kind === 'release' && crashes) await Promise.all(['dispatch-preparation', 'dispatch-launcher'].map(name => removeDispatchLaunchRecord(jsonRecordDirectory(join(crashes, name)), identity)));
        return Object.freeze({ schemaVersion: 1 as const, layout, reconciliation: Object.freeze({ identity, status: 'unresolved' as const, terminal: recorded.terminal, outputRecorded: !!recorded.output, disposition: recovered.decision,
          ...(step ? { retained: kept?.worker ? 'incarnation' as const : kept?.containerId ? 'container' as const : 'none' as const } : {}) }) });
      }
      const result = settled ?? await app.reconcile(recorded.request);
      // Durable cancellation intent plus settled terminal evidence closes the bound task; no launch, retry or acceptance.
      const settlement = result.kind === 'unresolved' ? undefined : await store.settleCancelledAttempt(identity);
      return Object.freeze({ schemaVersion: 1 as const, layout, reconciliation: Object.freeze({
        identity, status: result.kind, terminal: result.record.terminal, outputRecorded: !!result.record.output,
        ...(settlement ? { settlement } : {}),
      }) });
    } finally { store.close(); }
  } catch (error) { throw queryFailure(error); }
}
/**
 * 246a (changes S6R-3): after the person's `run cancel`, an attempt whose outcome is unknown frees its pool slot only on the supervisor's machine proof
 * that the recorded realm launcher is gone (decision 238; no caller can supply it). The fence and the release are authorised on their own
 * (`attempt.reconcile`, `attempt.release`), not by `run.cancel`: a principal without them (an MCP or AI actor) only cancels and the slot stays held.
 * No retry; the outcome stays unknown. Returns null when not authorised.
 */
export async function releaseProvenCancelledAttempt(projectRoot: string, input: AttemptIdentity, options: ConfigLoadOptions) {
  const identity = attemptIdentitySchema.parse(input);
  // A principal outside the scope, or without attempt.reconcile and attempt.release (an MCP or AI actor), releases nothing and writes nothing.
  try {
    const { config, layout, principal } = await loadConfiguredScopeContext(projectRoot, identity.scopeId, options, 'read');
    const authorization = new DispatchPolicyAuthorization(contextPolicySource({ layout, config })), actor = await authenticate(verifiedPrincipal(principal), undefined, identity.scopeId);
    await authorization.authorizeIdentity('reconcile', identity, actor); await authorization.authorizeIdentity('release', identity, actor);
  } catch (error) { if (error instanceof PolicyAuthorizationError) return null; throw error; }
  // Only a `release` decision freed the slot; a held outcome (no incarnation, a live or reused process) is not a release (192 walk, 4935eefb).
  const { reconciliation } = await reconcileAttemptFor(projectRoot, identity, options, 'fence', 'require', true);
  return (reconciliation as Readonly<{ disposition?: Readonly<{ kind?: string }> }>).disposition?.kind === 'release' ? reconciliation : null;
}
