import { redactWorkText } from '#platform/index.js';
import { createHash } from 'node:crypto';
import { correctionRounds, readReviewVerdict, reviewSource, reviewForAuthor, sameAttemptIdentity } from '#domain/index.js';
import { checkWorkerText, type WorkerTextGuard } from './worker-text.js';
import type { ArtifactStore } from '#capabilities/index.js';
import { verifyRetainedOutputEnvelope, type RunBoundDispatchStore, type DispatchIdentityAuthorization } from '#engine/core/dispatch/index.js';
import { HandoffError } from '#engine/core/handoff-observation/index.js';
import type { TaskStartContext } from './open.js';
import type { TaskHandoffEvidenceStore } from './handoff.js';

/** Read-only context, never a human answer or another command. Resolve the last correction after a service restart too. */
export async function reviewContext({ run, identity, principal }: TaskStartContext, store: RunBoundDispatchStore & Partial<TaskHandoffEvidenceStore>,
  authorization: DispatchIdentityAuthorization, artifacts: Pick<ArtifactStore, 'read'>, maxBytes: number, guard?: WorkerTextGuard) {
  const step = reviewSource(run, identity.taskId);
  if (step) {
    await authorization.authorizeIdentity('read-output', step.author.identity, principal);
    const source = await store.loadBoundDispatch(step.author.identity);
    if (!source?.output || !sameAttemptIdentity(source.request.identity, step.author.identity)) throw new HandoffError('HANDOFF_SOURCE_NOT_ACCEPTED');
    const task = run.graph.tasks.find(row => row.id === step.authorId)!;
    const criteria = run.graph.criterionDefinitions.filter(row => task.acceptanceCriteria.includes(row.id)).map(row => row.description);
    await checkWorkerText('review.request', task.workInput?.task, guard);
    await checkWorkerText('review.acceptance', task.workInput?.acceptance, guard);
    for (const [index, description] of criteria.entries()) await checkWorkerText(`review.criteria[${index}]`, description, guard);
    return { kind: 'independent-review', outputDigest: source.output.digest, patchDigest: source.patch?.digest,
      request: task.workInput?.task, acceptance: task.workInput?.acceptance, criteria };
  }
  if (!run.previousBindings?.length) return;
  const reviewer = reviewForAuthor(run.graph, identity.taskId);
  if (!reviewer) return;
  const previous = correctionRounds(run, identity.taskId, reviewer.id).at(-1);
  if (!previous) return;
  await authorization.authorizeIdentity('read-output', previous.identity, principal);
  const receipt = await store.loadTaskHandoffEvaluation?.(previous.identity);
  const dispatch = await store.loadBoundDispatch(previous.identity);
  if (!receipt || !sameAttemptIdentity(receipt.identity, previous.identity) || !dispatch?.output || !sameAttemptIdentity(dispatch.request.identity, previous.identity)
    || dispatch.output.scopeId !== identity.scopeId || !receipt.evidenceDigests?.includes(dispatch.output.digest)) throw new HandoffError('HANDOFF_ARTIFACT_MISMATCH');
  if (dispatch.output.byteLength > maxBytes) throw new HandoffError('HANDOFF_LIMIT_EXCEEDED');
  const bytes = await artifacts.read(identity.scopeId, dispatch.output);
  if (bytes.byteLength !== dispatch.output.byteLength || createHash('sha256').update(bytes).digest('hex') !== dispatch.output.digest) throw new HandoffError('HANDOFF_ARTIFACT_MISMATCH');
  const { stdout } = verifyRetainedOutputEnvelope(bytes, previous.identity), result = readReviewVerdict(stdout, !reviewer.workInput);
  if (result?.verdict !== 'revise' || !receipt.criteria[0]?.evidenceReferences?.some(ref => ref.id === 'revision-request'
    && ref.digest === createHash('sha256').update(stdout).digest('hex'))) throw new HandoffError('HANDOFF_INVALID');
  return { kind: 'revision-request', outputDigest: result.outputDigest, reason: redactWorkText(result.reason, guard?.known) };
}
