import { clientCommandIdSchema, identitySchema, counterSchema, safeParseRun, type RunSnapshot, type CorePolicyAction, type VerifiedPrincipal } from '#domain/index.js';
import { observeRunPool, type RunPoolEvidence } from './pool-observation.js';
import { readAttemptHandoffEvents, type HandoffStartRecord } from '#engine/core/handoff-observation/index.js';
import { readWorkerTreeExclusions, type WorkerTreeExclusionRecord } from '#engine/core/workspaces/index.js';
import { readSkillCopyRefusal, type AttemptStore } from '#engine/core/attempts/index.js';
import { openTaskQuestion, projectRunView } from './view.js';
import { z } from 'zod';
import type { DispatchIdentityAuthorization } from '#engine/core/dispatch/index.js';
import { describeRunWorkerModels, type WorkerEventArtifacts, type WorkerEventLogStore, type WorkerSignInHolds } from '#engine/core/worker-observation/index.js';
import { authenticate, type PrincipalVerifier } from '#engine/core/authentication/index.js';
import { RunStoreError, type RunStore } from './store.js';
import { inspectRunWorkCosts, type WorkCostEvidence } from '#engine/core/resource-observation/index.js';
export const runQuerySchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, runId: identitySchema });
export const runCommandSchema = runQuerySchema.extend({ commandId: clientCommandIdSchema, action: z.literal('cancel'), expectedRevision: counterSchema }).strict();
export type RunQuery = z.infer<typeof runQuerySchema>;
export type RunCommand = z.infer<typeof runCommandSchema>;
export interface RunAuthorization { authorize(action: CorePolicyAction<'run'>, query: RunQuery, principal: VerifiedPrincipal): Promise<void> }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Sealed worker evidence ports for the pinned model rows of `run inspect` (WORKER-CURRENCY-2); each attempt needs `read-output`. */
export interface RunModelEvidence {
  readonly store: Pick<WorkerEventLogStore, 'loadWorkerEventLog'>; readonly artifacts: WorkerEventArtifacts; readonly authorization: DispatchIdentityAuthorization; readonly signInHolds?: WorkerSignInHolds;
}
/** Shared authenticated ingress. Cancellation records intent; it never fabricates worker termination. */
export class RunInspectionApplication {
  constructor(private readonly readStore: Pick<RunStore, 'loadRun'> & Partial<Pick<AttemptStore, 'receipt'>> & { loadRunEvaluations?(snapshot: RunSnapshot): Promise<readonly Readonly<{ identity: { taskId: string } }>[]>; loadRunPoolEvidence?(scopeId: string, runId: string): Promise<RunPoolEvidence> }, protected readonly verifier: PrincipalVerifier,
    protected readonly authorization: RunAuthorization, private readonly models?: RunModelEvidence, private readonly poolConfig?: { readonly admission?: { readonly poolId: string; readonly executionSlots: number; readonly inFlightSlots: number }; readonly ceiling: number }, private readonly costs?: WorkCostEvidence) {}
  async inspect(input: unknown, credential?: unknown) { return (await this.load(input, credential)).run; }
  /** The Run view with requested → init → usage → verdict of each pinned worker task (empty without the evidence ports). */
  async inspectWithModels(input: unknown, credential?: unknown, answerTaskId?: string | null) {
    const { run, snapshot, principal, evaluations } = await this.load(input, credential);
    const models = snapshot && this.models ? await describeRunWorkerModels(snapshot, principal, this.models.store, this.models.artifacts,
      this.models.authorization, this.models.signInHolds, async identity => this.readStore.receipt ? readSkillCopyRefusal({ receipt: this.readStore.receipt.bind(this.readStore) }, identity) : null) : Object.freeze([]);
    const costReport = snapshot && this.costs && this.models ? await inspectRunWorkCosts(snapshot, evaluations ?? [], principal, this.costs,
      (identity, actor) => this.models!.authorization.authorizeIdentity('read-output', identity, actor)) : undefined;
    // The Runs card selects after inspection finishes, using the same authorized snapshot for the question and its binding.
    const selectAnswerQuestion = run && snapshot && answerTaskId !== undefined ? () => {
      const question = openTaskQuestion(run, answerTaskId ?? undefined);
      const source = question && snapshot.bindings.find(binding => binding.identity.taskId === question.taskId)?.identity;
      return question && source ? { ...question, source } : null;
    } : undefined;
    const answerSource = answerTaskId === null ? undefined : selectAnswerQuestion?.()?.source;
    return Object.freeze({ run: run && costReport ? Object.freeze({ ...run, costReport }) : run, models,
      ...(answerSource ? { answerSource } : {}), ...(answerTaskId === null && selectAnswerQuestion ? { selectAnswerQuestion } : {}) });
  }
  private async load(input: unknown, credential?: unknown) {
    const query = runQuerySchema.parse(input);
    const principal = await authenticate(this.verifier, credential, query.scopeId);
    await this.authorization.authorize('inspect', query, principal);
    const evidence = this.readStore.loadRunPoolEvidence ? await this.readStore.loadRunPoolEvidence(query.scopeId, query.runId) : null;
    const snapshot = evidence ? evidence.snapshot : await this.readStore.loadRun(query.scopeId, query.runId);
    if (!snapshot) return { run: null, snapshot, principal };
    const decoded = safeParseRun(snapshot);
    if (!decoded.success) throw new RunStoreError('RUN_STORE_CORRUPT');
    const parsed = decoded.data;
    if (parsed.identity.scopeId !== query.scopeId || parsed.identity.runId !== query.runId) throw new RunStoreError('RUN_STORE_CORRUPT');
    const receipts: HandoffStartRecord[] = [], exclusions: WorkerTreeExclusionRecord[] = [];
    if (this.readStore.receipt) for (const binding of parsed.bindings) {
      const receipt = await readAttemptHandoffEvents({ receipt: this.readStore.receipt.bind(this.readStore) }, binding.identity);
      if (receipt) receipts.push(receipt);
      const excluded = await readWorkerTreeExclusions({ receipt: this.readStore.receipt.bind(this.readStore) }, binding.identity);
      if (excluded) exclusions.push(excluded);
    }
    const pool = evidence ? observeRunPool(evidence, Date.now(), this.poolConfig?.admission, this.poolConfig?.ceiling) : undefined;
    const evaluations = await this.readStore.loadRunEvaluations?.(parsed) ?? [];
    const channelWaits = evidence?.quotaHolds?.filter(wait => wait.deadline > Date.now());
    const view = { ...projectRunView(parsed, receipts, evaluations, exclusions), ...(evidence?.exitEvidenceWaits?.length ? { exitEvidenceWaits: evidence.exitEvidenceWaits } : {}), ...(channelWaits?.length ? { channelWaits } : {}), ...(pool ? { pool } : {}) };
    if (view.scopeId !== query.scopeId || view.runId !== query.runId) throw new RunStoreError('RUN_STORE_CORRUPT');
    return { run: view, snapshot: parsed, principal, evaluations };
  }
}
export class RunApplication extends RunInspectionApplication {
  constructor(private readonly store: Pick<RunStore, 'loadRun' | 'cancelRun'>, verifier: PrincipalVerifier, authorization: RunAuthorization) {
    super(store, verifier, authorization);
  }
  async execute(input: unknown, credential?: unknown) {
    const command = runCommandSchema.parse(input);
    const principal = await authenticate(this.verifier, credential, command.scopeId);
    await this.authorization.authorize(command.action, command, principal);
    return this.store.cancelRun({ commandId: command.commandId, scopeId: command.scopeId, runId: command.runId,
      expectedRevision: command.expectedRevision, actor: { id: principal.id, issuer: principal.issuer, subject: principal.subject } });
  }
}
