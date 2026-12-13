import { z } from 'zod';
import { clientCommandIdSchema, counterSchema, identitySchema, policyHasResourceRules, type AttemptIdentity, type RunSnapshot, type VerifiedPrincipal, parseRun, sameAttemptIdentity } from '#domain/index.js';
import { authenticate, type PrincipalVerifier } from '#engine/core/authentication/index.js';
import type { PoolAuthorization } from '#engine/core/policy/index.js';
import { diagnoseReservationWave, planSchedulingWave, type ResourceCapacityInput } from '#engine/core/scheduling/index.js';
import { runQuerySchema, type RunAuthorization } from './application.js';
import { runExecutionPolicySchema, runReservationSchema, RunStoreError, type RunStore, type RunReceipt, type RunReservation } from './store.js';
import { assertRunExecution } from './registry.js';
import { projectRunView } from './view.js';
export const runReservationCommandSchema = runQuerySchema.extend({ commandId: clientCommandIdSchema, expectedRevision: counterSchema }).strict();
export type RunReservationCommand = z.infer<typeof runReservationCommandSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface RunReservationStore extends Pick<RunStore, 'loadRun' | 'loadRunReceipt' | 'reserveRunTasks'> {
  loadRunResourceCapacity?(run: RunSnapshot): Promise<ResourceCapacityInput>;
  quotaHeldTasks?(run: RunSnapshot, now: number): Promise<readonly string[]>;
  loadRunExecutionPolicy(scopeId: string, runId: string): Promise<z.infer<typeof runExecutionPolicySchema>>;
}
export interface RunAdmissionFilter {
  prepare(run: RunSnapshot, principal: VerifiedPrincipal, now: number): Promise<readonly string[]>;
  excluded(run: RunSnapshot, actor: RunReservation['actor'], now: number): readonly string[];
}
export interface ReservationRuntime { now(): number; attemptId(taskId: string): string }
/** Whether the effective policy document gates any task — through an explicit rule or one only a bound role carries
 * (H34 S2 follow-up) — so a caller must supply a {@link RunAdmissionFilter}. Composition stays behind this
 * application-service function; it never calls the domain decision directly.
 */
export function policyGatesTaskAdmission(policy: unknown): boolean { return policyHasResourceRules(policy, 'task'); }
const recordedReservation = runReservationSchema.extend({ action: z.literal('reserve-run-tasks') }).strict();
function checkedSnapshot(input: unknown) {
  try { const run = parseRun(input); assertRunExecution(run.graph, run.execution); return run; }
  catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
}
/** Public reservation selects a bounded scheduler wave; callers cannot mint identities, choose
 * tasks, supply capacity or override time. The ledger remains the atomic shared-pool authority.
 */
export class RunReservationApplication {
  /** A Run worker reuses its existing reservation. This neither claims another slot nor releases unknown work. */
  static ownsResourceReservation(run: RunSnapshot, identity: AttemptIdentity, resourceKey: string, resources: ResourceCapacityInput): boolean {
    if (!run.bindings.some(row => sameAttemptIdentity(row.identity, identity))
      || !run.progress.some(row => row.taskId === identity.taskId && row.phase === 'active')
      || !resources.bindings.some(row => row.taskId === identity.taskId && row.resourceKey === resourceKey)) throw new RunStoreError('RUN_STORE_CONFLICT');
    const resource = resources.resources.find(row => row.resourceKey === resourceKey);
    return !!resource && resource.occupancy.execution <= resource.capacity.executionSlots && resource.occupancy.inFlight <= resource.capacity.inFlightSlots;
  }
  constructor(private readonly store: RunReservationStore, private readonly verifier: PrincipalVerifier,
    private readonly authorization: RunAuthorization, private readonly poolAuthorization: PoolAuthorization, private readonly runtime: ReservationRuntime, private readonly admission?: RunAdmissionFilter) {}
  private project(receipt: RunReceipt, command: RunReservationCommand, actor: RunReservation['actor']) {
    let recorded;
    try { recorded = recordedReservation.parse(JSON.parse(receipt.command)); }
    catch { throw new RunStoreError('RUN_COMMAND_CONFLICT'); }
    if (recorded.commandId !== command.commandId || recorded.scopeId !== command.scopeId || recorded.runId !== command.runId
      || recorded.expectedRevision !== command.expectedRevision || JSON.stringify(recorded.actor) !== JSON.stringify(actor)) {
      throw new RunStoreError('RUN_COMMAND_CONFLICT');
    }
    const run = checkedSnapshot(receipt.snapshot);
    // The immutable command retains all candidates; its snapshot records the admitted prefix.
    const firstMissing = recorded.identities.findIndex(identity => !run.bindings.some(binding => sameAttemptIdentity(binding.identity, identity)));
    const admitted = firstMissing < 0 ? recorded.identities : recorded.identities.slice(0, firstMissing);
    const deferred = recorded.identities.slice(admitted.length);
    if ((!admitted.length && !run.workerApprovalWaits?.some(w => w.invalidated && deferred.some(i => i.taskId === w.source.taskId))) || deferred.some(identity => identity.scopeId !== run.identity.scopeId
      || identity.runId !== run.identity.runId || identity.layoutRevision !== run.identity.layoutRevision
      || run.bindings.some(binding => binding.identity.taskId === identity.taskId || binding.identity.attemptId === identity.attemptId)
      || !run.progress.some(task => task.taskId === identity.taskId && task.phase === 'pending'))) {
      throw new RunStoreError('RUN_STORE_CORRUPT');
    }
    if (receipt.commandId !== command.commandId || run.cancelRequested || run.identity.scopeId !== command.scopeId || run.identity.runId !== command.runId
      || run.revision !== command.expectedRevision + 1 || new Set(recorded.identities.map(identity => identity.taskId)).size !== recorded.identities.length
      || admitted.some(identity => !run.bindings.some(binding => sameAttemptIdentity(binding.identity, identity)
        && binding.observedRevision === null && binding.observedKind === null)
        || !run.progress.some(task => task.taskId === identity.taskId && task.phase === 'active'))) {
      throw new RunStoreError('RUN_STORE_CORRUPT');
    }
    return Object.freeze({ schemaVersion: 1 as const, commandId: command.commandId,
      run: projectRunView(run), identities: Object.freeze(admitted) });
  }
  async reserve(input: unknown, credential?: unknown) {
    const command = runReservationCommandSchema.parse(input);
    const principal = await authenticate(this.verifier, credential, command.scopeId);
    await this.authorization.authorize('reserve', command, principal);
    const actor = { id: principal.id, issuer: principal.issuer, subject: principal.subject };
    const existing = await this.store.loadRunReceipt(command.scopeId, command.commandId);
    if (existing) return this.project(existing, command, actor);
    try {
      const inputRun = await this.store.loadRun(command.scopeId, command.runId);
      if (!inputRun) throw new RunStoreError('RUN_STORE_CONFLICT');
      const run = checkedSnapshot(inputRun);
      if (run.identity.scopeId !== command.scopeId || run.identity.runId !== command.runId || run.revision !== command.expectedRevision || run.cancelRequested) {
        throw new RunStoreError('RUN_STORE_CONFLICT');
      }
      const policy = runExecutionPolicySchema.parse(await this.store.loadRunExecutionPolicy(command.scopeId, command.runId));
      const now = counterSchema.parse(this.runtime.now());
      const excludedTaskIds = [...(await this.admission?.prepare(run, principal, now) ?? []), ...(await this.store.quotaHeldTasks?.(run, now) ?? [])];
      const wave = planSchedulingWave(run.graph, { schemaVersion: 2, capacity: policy.capacity, ordering: policy.ordering, excludedTaskIds,
        resourceCapacity: await this.store.loadRunResourceCapacity?.(run),
        snapshot: { graphRevision: run.graph.revision, progress: run.progress, now } });
      if (!wave.selectedTaskIds.length) throw new RunStoreError('RUN_CAPACITY_OR_ORDER', diagnoseReservationWave(wave, 'application-empty', 0, policy.capacity));
      const identities = wave.selectedTaskIds.map(taskId => ({ ...run.identity, taskId,
        attemptId: identitySchema.parse(this.runtime.attemptId(taskId)), generation: Math.max(run.progress.find(task => task.taskId === taskId)?.inputAnswer?.source.generation ?? 0, ...(run.previousBindings ?? []).filter(row => row.identity.taskId === taskId).map(row => row.identity.generation)) + 1 }));
      await this.authorization.authorize('reserve', command, principal);
      await this.poolAuthorization.authorize(policy.poolId, command.scopeId, principal);
      return this.project(await this.store.reserveRunTasks({ commandId: command.commandId, actor,
        scopeId: command.scopeId, runId: command.runId, expectedRevision: command.expectedRevision, now, identities }), command, actor);
    } catch (error) {
      if (!(error instanceof RunStoreError) || !['RUN_STORE_CONFLICT', 'RUN_COMMAND_CONFLICT'].includes(error.code)) throw error;
      // A competing identical command may have won with different generated IDs. Return its identities.
      const winner = await this.store.loadRunReceipt(command.scopeId, command.commandId);
      if (!winner) throw error;
      await this.authorization.authorize('reserve', command, principal);
      return this.project(winner, command, actor);
    }
  }
}
