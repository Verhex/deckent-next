import { approvalSubject, delegationWithin, evaluatePolicy, policyResources, PROVIDER_SPEND_SCOPE_BUDGET_ID, type ApprovalRecord, type Policy, type VerifiedPrincipal } from '#domain/index.js';
import { authorizeApproval } from '#engine/core/approval/index.js';
import { modelInvocationTargetId } from '#engine/core/model-invocation/index.js';
import { DispatchPolicyAuthorization, RunPolicyAuthorization } from '#engine/core/policy/index.js';
import { shortId } from '#platform/index.js';
import { DECKENT_STEPS, type DeckentStepId } from './steps.js';
import { DECKENT_OPERATIONS, DECKENT_TOOL_NAME, DOCTOR_ROW_NEEDS, type DeckentOperationId, type DeckentOutputRight, type Need } from './registry.js';

type Actors = { readonly policy: Policy; readonly scopeId: string; readonly ai: VerifiedPrincipal; readonly person: VerifiedPrincipal };
/**
 * What the `deckent` tool may read, over ONE policy snapshot the caller just loaded: an operation needs its registered grants held by the AI actor
 * and by the person, and an explicit `agent-tool` deny or `require-approval` for the tool, against either, closes it whole.
 */
export class DeckentOperationAccess {
  constructor(private readonly actors: Actors) {}
  private allows(who: VerifiedPrincipal, kind: string, action: string, id: string) {
    return evaluatePolicy(this.actors.policy, { principal: who, scopeId: this.actors.scopeId, action, resource: { kind, id } }).decision === 'allow';
  }
  private inspection(who: VerifiedPrincipal) { return new RunPolicyAuthorization({ load: async () => this.actors.policy }).inspectionSet(this.actors.scopeId, who); }
  private async holds(who: VerifiedPrincipal, need: (typeof DECKENT_OPERATIONS)[DeckentOperationId]['requires'][number], reference: unknown): Promise<boolean> {
    const { policy, scopeId } = this.actors;
    try {
      if (need.kind === 'run') { const { allowByDefault, exceptions } = await this.inspection(who); return allowByDefault || exceptions.length > 0; }
      if (need.kind === 'attempt') { await new DispatchPolicyAuthorization({ load: async () => policy }).authorizeScopeReadOutput(scopeId, who); return true; }
      if (need.kind === 'approval') { authorizeApproval(policy, 'inspect', scopeId, scopeId, who); return true; }
      return this.allows(who, need.kind, need.action, need.kind === 'model-invocation' ? modelInvocationTargetId(reference) : need.kind === 'scope' ? scopeId : PROVIDER_SPEND_SCOPE_BUDGET_ID);
    } catch { return false; }
  }
  /** An explicit `agent-tool` deny or `require-approval` against either actor closes the tool, or one step of it (`deckent.<step>`). */
  private closed(id: string) {
    const { policy, scopeId, ai, person } = this.actors;
    return [ai, person].some(who => { const rule = evaluatePolicy(policy, { principal: who, scopeId, action: 'invoke', resource: { kind: policyResources.agentTool.kind, id } });
      return rule.reason === 'DENIED' || rule.decision === 'require-approval'; });
  }
  /** The operations both may use now; `reference` is the chat's own model. */
  offered(reference: unknown): Promise<readonly DeckentOperationId[]> { return this.held(DECKENT_OPERATIONS, reference); }
  /** The steps both may ask for now. Each opens a window or card with its own checks; these grants only decide whether the model may ask. */
  async offeredSteps(reference: unknown): Promise<readonly DeckentStepId[]> { return (await this.held(DECKENT_STEPS, reference)).filter(id => !this.closed(`${DECKENT_TOOL_NAME}.${id}`)); }
  private async held<Id extends string>(registry: Readonly<Record<Id, { readonly requires: readonly Need[] }>>, reference: unknown): Promise<readonly Id[]> {
    const { ai, person } = this.actors, both = [ai, person], offered: Id[] = [];
    if (this.closed(DECKENT_TOOL_NAME)) return offered;
    for (const id of Object.keys(registry) as Id[]) {
      const checks = await Promise.all(registry[id].requires.flatMap(need => (need.personOnly ? [person] : both).map(who => this.holds(who, need, reference))));
      if (checks.every(Boolean)) offered.push(id);
    }
    return offered;
  }
  /** A test of one Run id: true only for a Run both may inspect. */
  async visibleRun(): Promise<(runId: string) => boolean> {
    const sets = (await Promise.all([this.actors.ai, this.actors.person].map(who => this.inspection(who)))).map(set => ({ byDefault: set.allowByDefault, named: new Set(set.exceptions) }));
    return runId => sets.every(set => set.byDefault !== set.named.has(runId));
  }
  visibleModel(reference: unknown) { return [this.actors.ai, this.actors.person].every(who => this.allows(who, policyResources.modelInvocation.kind, 'inspect', modelInvocationTargetId(reference))); }
  /** The spend account is read as the AI actor (its own check); this is the person's side. */
  personSeesBudget(budgetId: string) { return this.allows(this.actors.person, policyResources.providerSpendAccount.kind, 'inspect', budgetId); }
  private outputDecision(who: VerifiedPrincipal, attemptId: string) {
    return evaluatePolicy(this.actors.policy, { principal: who, scopeId: this.actors.scopeId, action: 'read-output', resource: { kind: policyResources.attempt.kind, id: attemptId } });
  }
  /** What the AI actor may have of this attempt's output. A missing grant opens nothing; an explicit rule also closes the rows about the attempt. */
  output(attemptId: string): DeckentOutputRight {
    const { decision, reason } = this.outputDecision(this.actors.ai, attemptId);
    return decision === 'allow' ? 'allowed' : reason === 'NO_GRANT' ? 'not-granted' : 'closed';
  }
  personSeesOutput(attemptId: string) { return this.outputDecision(this.actors.person, attemptId).decision === 'allow'; }
  /** A test of one doctor row: true only where the AI actor's right to it is proven in this chat's scope. `scopeId` is the scope the doctor measured. */
  async visibleDoctorRow(scopeId: string | null): Promise<(row: { readonly id: string; readonly run?: { readonly runId: string; readonly scopeId?: string } }) => boolean> {
    const run = await this.visibleRun(), { policy, ai } = this.actors, here = scopeId === this.actors.scopeId;
    const whole = (need: Need) => delegationWithin(policy, ai, [{ id: 'doctor-row', effect: 'allow', scopes: [this.actors.scopeId], actions: [need.action], resource: { kind: need.kind, ids: 'all' } }]).ok;
    return row => {
      if (row.run) return row.run.scopeId === this.actors.scopeId && run(row.run.runId);
      const need = Object.hasOwn(DOCTOR_ROW_NEEDS, row.id) ? DOCTOR_ROW_NEEDS[row.id]! : null;
      // `installation.check` itself is offered only with `scope/inspect`; every other right is asked over all its resources, since a row may name any.
      return need === 'installation' || !!need && here && whole(need);
    };
  }
}
/** One approval that still waits for the person's answer at `now`, or null: the job and the attempt it is about, and its fields. A worker's own request
 * puts the worker's words in the summary: `right` opens it by the attempt, and a tool call whose record names no attempt is not taken for readable. */
export function waitingApproval({ request, decision }: ApprovalRecord, now: number, output: (attemptId: string) => DeckentOutputRight) {
  if (decision || request.expiresAt <= now) return null;
  const subject = approvalSubject(request), source = 'origin' in request && request.origin ? request.origin.identity : 'source' in subject ? subject.source : null;
  const runId = source?.runId ?? ('runId' in subject ? subject.runId : null);
  return { runId, right: source ? output(source.attemptId) : subject.kind === 'agent-tool-call' ? 'not-granted' as const : 'allowed' as const, summary: request.summary,
    job: { approval: shortId(request.approvalId), about: 'purpose' in subject && subject.purpose === 'show-result' ? subject.purpose : subject.kind, ...(runId ? { run: shortId(runId) } : {}), minutesLeft: Math.floor((request.expiresAt - now) / 60_000) } };
}
