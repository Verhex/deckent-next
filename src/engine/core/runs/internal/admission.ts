import type { PackageApprovalRow } from '#engine/core/run-approval/index.js';
import { ErrorRegistry, sha256 } from '#platform/index.js';
import { executionProfileBinding, type ExecutionProfileDefinition, type WorkInput, clientCommandIdSchema, branchInputSchema, resolveAdmissionBranch, identitySchema, taskGraphSchema, hasReviewConflict, hasConflictEdges, withConflictEdges, isAiPrincipal, TaskGraphError, type RunProposalBinding, type VerifiedPrincipal } from '#domain/index.js';
import { z } from 'zod';
import { authenticate, type PrincipalVerifier } from '#engine/core/authentication/index.js';
import { runWorkerMode, type PoolAuthorization } from '#engine/core/policy/index.js';
import { runWorkspaceCustodySchema, type RunWorkspaceCustody, type RunWorkspaceCustodyStore } from '#engine/core/workspaces/index.js';
import { runCreateSchema, RunStoreError, type RunStore, type RunCreate, type RunReceipt } from './store.js';
import { runCapacityBindingsSchema, type RunCapacityBinding } from './capacity-resource.js';
import { PreviousWorkChanged, RunCreationAuthority, type RunAdmissionEvaluation } from './authority.js';
import { projectRunView } from './view.js';
export const runAdmissionSchema = z.strictObject({ schemaVersion: z.literal(1), commandId: clientCommandIdSchema,
  scopeId: identitySchema, runId: identitySchema, graph: taskGraphSchema, branch: branchInputSchema.optional() });
export type RunAdmission = z.infer<typeof runAdmissionSchema>;
/** Engine-only deterministic provenance, never an ingress field of run create. */
export type BoundRunAdmission = RunAdmission & { readonly proposal?: RunProposalBinding };
/** D7a: system-owned conflict edges are frozen at ingress and replayed; branch Runs retain their compiled diamond and runtime exclusion. */
export function systemOrderedGraph(graph: RunAdmission['graph'], branch?: unknown): RunAdmission['graph'] {
  if (hasConflictEdges(graph)) throw new TaskGraphError('TASK_GRAPH_INVALID');
  const ordered = branch ? graph : withConflictEdges(graph);
  if (hasReviewConflict(ordered)) throw ErrorRegistry.createError('AGENT_REVIEW_DEPENDENCY');
  return ordered;
}
/** Local SDK ingress for a Run pinned to a completed delivery of the same scope; the commit is resolved by trusted composition. */
export const runDeliveryAdmissionSchema = runAdmissionSchema.extend({ deliveryCommandId: identitySchema }).strict();
export type RunDeliveryAdmission = z.infer<typeof runDeliveryAdmissionSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Trusted workspace custody after authorization, never wire input. Replay reads recorded custody rather than a moving live reference. */
export type RunWorkspacePin = (replay: boolean) => Promise<RunWorkspaceCustody>;
type PinnedRunInputs = Readonly<{
  execution: RunCreate['execution']; packageRows?: readonly PackageApprovalRow[];
  withCurrentInputs?: <T>(work: () => Promise<T>) => Promise<T>;
}>;
export interface RunAdmissionContext {
  /** Code-only service producer custody. Never part of admission or persisted records. */
  session?(command: BoundRunAdmission, principal: VerifiedPrincipal): Promise<{ committed(receipt: RunReceipt, commit: 'fresh' | 'replay'): void; finish(): Promise<void> }>;

  /** Trusted composition freezes subscription/lease evidence into execution profile parameters; every task, including fixed models. */
  modelUse?: {
    /** Mode observation only: never used as the admission, reservation or execution principal. */
    person?(principal: VerifiedPrincipal): Promise<VerifiedPrincipal | undefined>;
    pin(execution: RunCreate['execution'], principal: VerifiedPrincipal, workerMode?: RunCreate['execution']['workerMode']): Promise<RunCreate['execution']>; // R9: recorded for a Run with a worker
    recheck(execution: RunCreate['execution'], principal: VerifiedPrincipal): Promise<void>;
  };
  /** General resource bindings, resolved by trusted adapters after model-use authorization; never an ingress field. */
  resources?(execution: RunCreate['execution'], principal: VerifiedPrincipal): Promise<readonly RunCapacityBinding[]>;
  /** Trusted input custody prepares the approval basis, then publishes only after authority has been witnessed. */
  inputs?: {
    pin(create: RunCreate, principal: VerifiedPrincipal, workspace?: RunWorkspaceCustody): Promise<PinnedRunInputs>;
    publish(create: RunCreate, principal: VerifiedPrincipal, workspace?: RunWorkspaceCustody): Promise<void>;
    commit?<T>(create: RunCreate, principal: VerifiedPrincipal, workspace: RunWorkspaceCustody | undefined,
      work: () => Promise<T>, recheckPolicy: () => Promise<void>): Promise<T>;
  };
  /** Trusted composition resolves installation layout, clock and execution policy. Never read them from model wire fields. */
  resolve(command: BoundRunAdmission, principal: VerifiedPrincipal, deferRecording?: boolean):
    Promise<Pick<RunCreate, 'now' | 'policy' | 'execution'> & { layoutRevision: string; registeredProfile?: { profile: ExecutionProfileDefinition; verificationInput: WorkInput | undefined }; recordPreparation?: () => void }>;
}
const persistedCreate = runCreateSchema.extend({ action: z.literal('create-run') }).strict();
export class RunAdmissionApplication {
  constructor(private readonly store: Pick<RunStore, 'createRun' | 'loadRunReceipt'> & Pick<RunWorkspaceCustodyStore, 'loadRunWorkspaceCustody'>, private readonly verifier: PrincipalVerifier,
    private readonly authorization: RunCreationAuthority, private readonly poolAuthorization: PoolAuthorization, private readonly context: RunAdmissionContext) {}
  async hasReceipt(scopeId: string, commandId: string) { return (await this.store.loadRunReceipt(scopeId, commandId)) !== null; }
  beginSession(command: BoundRunAdmission, principal: VerifiedPrincipal) { return this.context.session?.(command, principal); }
  private replay(receipt: RunReceipt, command: BoundRunAdmission, actor: RunCreate['actor']) {
    let previous;
    try { previous = persistedCreate.parse(JSON.parse(receipt.command)); } catch { throw new RunStoreError('RUN_COMMAND_CONFLICT'); }
    if (previous.commandId !== command.commandId || previous.identity.runId !== command.runId || previous.identity.scopeId !== command.scopeId ||
      JSON.stringify(previous.actor) !== JSON.stringify(actor) || JSON.stringify(previous.branch?.sourceGraph ?? previous.graph) !== JSON.stringify(command.graph) ||
      JSON.stringify(previous.proposal) !== JSON.stringify(command.proposal) ||
      JSON.stringify(previous.branch?.request) !== JSON.stringify(command.branch)) throw new RunStoreError('RUN_COMMAND_CONFLICT');
    if (JSON.stringify(receipt.snapshot.graph) !== JSON.stringify(previous.graph)) throw new RunStoreError('RUN_STORE_CORRUPT');
    const view = projectRunView(receipt.snapshot);
    if (JSON.stringify(receipt.snapshot.branch) !== JSON.stringify(previous.branch)) throw new RunStoreError('RUN_STORE_CORRUPT');
    if (JSON.stringify(receipt.snapshot.execution) !== JSON.stringify(previous.execution)) throw new RunStoreError('RUN_STORE_CORRUPT');
    if (JSON.stringify(receipt.snapshot.proposal) !== JSON.stringify(previous.proposal)) throw new RunStoreError('RUN_STORE_CORRUPT');
    if (JSON.stringify(receipt.snapshot.authority) !== JSON.stringify(previous.authority)) throw new RunStoreError('RUN_STORE_CORRUPT');
    if (view.runId !== command.runId || view.scopeId !== command.scopeId || view.layoutRevision !== previous.identity.layoutRevision) throw new RunStoreError('RUN_STORE_CORRUPT');
    return Object.freeze({ schemaVersion: 1 as const, commandId: command.commandId, run: view });
  }
  /** A pinned admission is identical only with the same recorded custody (source and commit); anything else never reuses the Run. */
  private async pinned(receipt: RunReceipt, command: BoundRunAdmission, principal: VerifiedPrincipal, workspace?: RunWorkspaceCustody) {
    const actor = { id: principal.id, issuer: principal.issuer, subject: principal.subject };
    const result = this.replay(receipt, command, actor);
    const recorded = await this.store.loadRunWorkspaceCustody(command.scopeId, command.runId);
    const previous = runCreateSchema.strip().parse(persistedCreate.parse(JSON.parse(receipt.command)));
    this.authorization.verifyReplay(command, principal, previous, recorded ?? undefined);
    if (workspace) {
      if (!recorded || JSON.stringify(recorded) !== JSON.stringify(workspace)) throw new RunStoreError('RUN_COMMAND_CONFLICT');
    }
    return result;
  }
  async create(input: unknown, credential?: unknown, pin?: RunWorkspacePin) {
    const parsed = runAdmissionSchema.parse(input), command = { ...parsed, graph: systemOrderedGraph(parsed.graph, parsed.branch) };
    const principal = await authenticate(this.verifier, credential, command.scopeId);
    const evaluation = await this.authorization.evaluate(command, principal);
    return this.admitEvaluated(command, principal, evaluation, pin);
  }
  /** Trusted proposal application shares this exact path and passes its one sampled policy evaluation. */
  async admitEvaluated(command: BoundRunAdmission, principal: VerifiedPrincipal, evaluation: RunAdmissionEvaluation, pin?: RunWorkspacePin,
    session?: Awaited<ReturnType<RunAdmissionApplication['beginSession']>>, beforeRecord?: Parameters<RunCreationAuthority['prepare']>[7],
    onPrepared?: (execution: RunCreate['execution']) => void) {
    evaluation = this.authorization.evaluatePermissions(command, principal, evaluation);
    const actor = { id: principal.id, issuer: principal.issuer, subject: principal.subject };
    const replay = await this.store.loadRunReceipt(command.scopeId, command.commandId);
    const workspace = pin ? runWorkspaceCustodySchema.parse(await pin(replay !== null)) : undefined;
    if (workspace && (workspace.scopeId !== command.scopeId || workspace.runId !== command.runId)) throw new RunStoreError('RUN_COMMAND_CONFLICT');
    if (replay) return this.pinned(replay, command, principal, workspace);
    const producer = session ?? await this.beginSession(command, principal);
    let failed = false;
    try {
    let create: RunCreate, pinned: PinnedRunInputs | undefined, recordPreparation: (() => void) | undefined;
    try {
      const resolved = command.branch ? resolveAdmissionBranch(command.graph, command.branch) : undefined;
      const graph = resolved?.graph ?? command.graph;
      const context = await this.context.resolve({ ...command, graph }, principal, !!beforeRecord);
      recordPreparation = context.recordPreparation;
      await this.poolAuthorization.authorize(context.policy.poolId, command.scopeId, principal);
      const aiProposal = !!command.proposal && isAiPrincipal(principal);
      const workerMode = aiProposal ? runWorkerMode(evaluation.policy, principal, command.scopeId, await this.context.modelUse?.person?.(principal))
        : isAiPrincipal(principal) ? undefined : runWorkerMode(evaluation.policy, principal, command.scopeId);
      let execution = this.context.modelUse ? await this.context.modelUse.pin(context.execution, principal, workerMode) : context.execution;
      if (aiProposal) execution = { ...execution, workerMode }; // C3: general snapshot, independent of a native profile's pinning hook
      create = runCreateSchema.parse({ commandId: command.commandId, actor, graph, ...(command.proposal ? { proposal: command.proposal } : {}), ...(resolved ? { branch: resolved.decision } : {}),
        identity: { runId: command.runId, scopeId: command.scopeId, layoutRevision: context.layoutRevision }, now: context.now, policy: context.policy, execution });
      if (this.context.inputs) {
        pinned = await this.context.inputs.pin(create, principal, workspace);
        create = runCreateSchema.parse({ ...create, execution: pinned.execution });
      }
      // Only a single task can verify a delivery. Seal the final profile before the approval basis is computed.
      if (context.registeredProfile) {
        const { profile: registered, verificationInput } = context.registeredProfile, task = create.execution.tasks[0]!;
        if (create.execution.tasks.length !== 1 || task.profile.id !== registered.id || task.profile.version !== registered.version) throw new RunStoreError('RUN_STORE_CORRUPT');
        const profileBinding = executionProfileBinding(registered, task, graph.tasks[0]!, verificationInput, sha256, context.execution.tasks[0]!.profile);
        if (profileBinding) create = runCreateSchema.parse({ ...create, execution: { ...create.execution, tasks: [{ ...task, profileBinding }] } });
      }
    } catch (error) {
      recordPreparation?.();
      this.authorization.recordUnapplied(command, principal, evaluation);
      throw error;
    }
    onPrepared?.(create.execution);
    const original = create;
    const prepare = () => this.authorization.prepare(command, principal, evaluation, original, workspace, pinned?.packageRows, pinned?.withCurrentInputs,
      beforeRecord && (async card => { await beforeRecord(card); recordPreparation?.(); }));
    const admitted = await prepare();
    create = admitted.create; // R9: without a card, no worker ceiling
    try {
      await this.context.modelUse?.recheck(create.execution, principal);
      const resources = this.context.resources ? runCapacityBindingsSchema.parse(await this.context.resources(create.execution, principal)) : undefined;
      await this.context.inputs?.publish({ ...create, authority: admitted.authority }, principal, workspace);
      const sealed = { ...create, authority: admitted.authority };
      const persist = () => admitted.work(check => this.store.createRun(sealed, workspace, () => {
        check();
        return admitted.assert();
      }, resources, producer?.committed));
      const receipt = this.context.inputs?.commit
        ? await this.context.inputs.commit(sealed, principal, workspace, persist, admitted.recheckPolicy) : await persist();
      return await this.pinned(receipt, command, principal, workspace);
    } catch (error) {
      // The write rolled back. Publish the replacement outside the lock, never retry the effect here.
      if (error instanceof PreviousWorkChanged) {
        await prepare();
        throw ErrorRegistry.createError('APPROVAL_STALE');
      }
      // A concurrent identical admission may have won using a different sampled clock/config snapshot.
      if (!(error instanceof RunStoreError) || error.code !== 'RUN_COMMAND_CONFLICT') throw error;
      const winner = await this.store.loadRunReceipt(command.scopeId, command.commandId);
      if (!winner) throw error;
      return this.pinned(winner, command, principal, workspace);
    }
    } catch (error) { failed = true; throw error; }
    finally { if (!session) { if (failed) await producer?.finish().catch(() => undefined); else await producer?.finish(); } }
  }
}
