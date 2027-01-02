import { createHash } from 'node:crypto';
import { correctionRounds, readReviewVerdict, reviewSource, sameAttemptIdentity, TaskEvaluationError,
  type AttemptIdentity, type RunSnapshot, type TaskEvaluation } from '#domain/index.js';
import type { ArtifactStore } from '#capabilities/index.js';
import { verifyRetainedOutputEnvelope, type RunBoundDispatchStore } from '#engine/core/dispatch/index.js';
import { workspacePatchSchema } from '#engine/core/workspace-patch-contract/index.js';
import type { ReattemptEffects } from '#engine/core/workspace-patch/index.js';

type Store = RunBoundDispatchStore & { loadTaskHandoffEvaluation?(identity: AttemptIdentity): Promise<TaskEvaluation | null> };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const unknown = { verdict: 'unknown' as const };

/** Only an exact clean reviewer exit can speak about the accepted predecessor. Never interpret the predecessor as a verdict. */
export async function evaluateReview(run: RunSnapshot, identity: AttemptIdentity, stdout: string, store: Store,
  artifacts: Pick<ArtifactStore, 'read'>, maxBytes: number, read: (source: AttemptIdentity) => Promise<void>,
  effects?: (profile: RunSnapshot['execution']['tasks'][number]['profile']) => ReattemptEffects) {
  const step = reviewSource(run, identity.taskId);
  if (!step || !sameAttemptIdentity(step.reviewer.identity, identity)) throw new TaskEvaluationError('TASK_EVALUATION_STALE');
  const author = step.author.identity, verdict = readReviewVerdict(stdout, !step.task.workInput);
  if (!verdict || verdict.verdict === 'cannot-judge') return unknown;
  await read(author);
  const dispatch = await store.loadBoundDispatch(author), output = dispatch?.output;
  if (!output || !dispatch.terminal || !sameAttemptIdentity(dispatch.request.identity, author) || output.scopeId !== identity.scopeId
    || output.byteLength > maxBytes || output.digest !== verdict.outputDigest || dispatch.patch?.digest !== verdict.patchDigest) return unknown;
  const bytes = await artifacts.read(identity.scopeId, output);
  if (bytes.byteLength !== output.byteLength || createHash('sha256').update(bytes).digest('hex') !== output.digest) return unknown;
  const candidate = verifyRetainedOutputEnvelope(bytes, author);
  let changes;
  if (dispatch.patch) {
    const patch = dispatch.patch;
    if (patch.scopeId !== identity.scopeId || patch.byteLength > maxBytes) return unknown;
    const raw = await artifacts.read(identity.scopeId, patch);
    if (raw.byteLength !== patch.byteLength || createHash('sha256').update(raw).digest('hex') !== patch.digest) return unknown;
    const parsed = workspacePatchSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    if (!sameAttemptIdentity(parsed.identity, author)) return unknown;
    changes = parsed.changes;
    if (step.task.workInput) {
      // Both workers start from the same Run base. A reviewer must leave the cumulative patch untouched.
      const receipt = (await store.loadBoundDispatch(identity))?.patch;
      if (!receipt || receipt.scopeId !== identity.scopeId || receipt.byteLength > maxBytes) return unknown;
      const bytes = await artifacts.read(identity.scopeId, receipt);
      if (bytes.byteLength !== receipt.byteLength || createHash('sha256').update(bytes).digest('hex') !== receipt.digest) return unknown;
      const observed = workspacePatchSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (!sameAttemptIdentity(observed.identity, identity) || observed.baseCommit !== parsed.baseCommit
        || JSON.stringify(observed.source) !== JSON.stringify(parsed.source) || JSON.stringify(observed.changes) !== JSON.stringify(changes)) return unknown;
    }
  } else if (run.graph.tasks.find(task => task.id === step.authorId)?.workInput) return unknown;
  const evidenceReferences = [{ id: 'reviewed-output', digest: output.digest },
    ...(dispatch.patch ? [{ id: 'reviewed-patch', digest: dispatch.patch.digest }] : [])];
  if (verdict.verdict === 'accept') return { verdict: 'pass' as const, evidenceTypes: ['retained-artifact'], evidenceReferences };
  const reason = digest(verdict.reason), content = digest(JSON.stringify([candidate.stdout, candidate.files, changes]));
  evidenceReferences.push({ id: 'revision-reason', digest: reason }, { id: 'reviewed-content', digest: content });
  const hold = { ...unknown, evidenceReferences };
  if (!effects || !store.loadTaskHandoffEvaluation) return hold;
  for (const id of [step.authorId, identity.taskId]) {
    const entry = run.execution.tasks.find(row => row.taskId === id)!;
    if (effects(entry.profile) !== 'workspace-only') return hold;
  }
  for (const prior of correctionRounds(run, step.authorId, identity.taskId)) {
    const previous = await store.loadTaskHandoffEvaluation(prior.identity);
    const refs = previous?.criteria[0]?.evidenceReferences;
    if (!refs || (refs.some(row => row.id === 'revision-reason' && row.digest === reason)
      && refs.some(row => row.id === 'reviewed-content' && row.digest === content))) return hold;
  }
  evidenceReferences.push({ id: 'revision-request', digest: digest(stdout) });
  return hold;
}
