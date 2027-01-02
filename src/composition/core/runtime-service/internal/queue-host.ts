import { inspectProductFile, ManagedFileError, withBackgroundWrites, type ConfigLoadOptions } from '#platform/index.js';
import type { TargetQueueRecord } from '#domain/index.js';
import { SqliteTargetQueue, captureLocalInteractiveTerminal, localPrincipalChannel, withLocalPrincipalChannel, readLocalOsIdentity, type LocalPeerIdentity, SqliteAuditStore, openSqliteLedgerReadOnly } from '#adapters/index.js';
import { readConfiguredDeliveryRuns, acceptConfiguredSentencePatch } from '#composition/core/runs/index.js';
import { previewConfiguredWorkspacePatch } from '#composition/core/workspace-patch/index.js';
import { patchAfterStarts, permitPatchStarts, runPatchChange, awaitingDeliveryTask, type SentencePart, createTargetQueueService, selectQueueActor, recordTargetBatchDecision, type BatchPeer, type DecisionBatch } from '#engine/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { pendingTickets, queueDeliveredUnderPermit, queuePermitEnded, queueWaiting, queueWorkPermit } from './queue-permit.js';
import { queueEffects, queuePreparation, queueReattempt, queueRunDelivery } from './queue-prepare.js';
import { withQueueContext, type QueueContext } from './queue-context.js';
export async function createTargetQueueHost(root: string, instanceId: string, options: ConfigLoadOptions, list?: (scopeId: string, prefix: string | null) => Promise<readonly string[]>) {
  const config = await loadComposedConfig(root, { ...options, heal: false });
  const read = async <T>(work: (queue: SqliteTargetQueue) => T, empty: T): Promise<T> => {
    let path: string;
    try { path = await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']); }
    catch (error) { if (error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING') return empty; throw error; }
    const db = openSqliteLedgerReadOnly(path, config.storage.sqlite);
    try { return work(new SqliteTargetQueue(db)); } finally { db.close(); }
  };
  const snapshot = () => read(queue => pendingTickets(queue, config.targetQueue.capacity), [] as readonly TargetQueueRecord[]);
  return createTargetQueueService<QueueContext, LocalPeerIdentity>({ instanceId, config, snapshot, reattempts: () => read(queue => queue.reattemptable(Date.now() - config.targetQueue.reattemptWindowMs, config.targetQueue.capacity), []),
    intents: () => read(queue => queue.intentRuns(config.targetQueue.capacity), []), deliver: (c, ref) => queueRunDelivery(root, c, options, ref),
    withActor: (record, work) => withLocalPrincipalChannel(selectQueueActor(record, channel => withLocalPrincipalChannel(channel, readLocalOsIdentity)), work),
    // A scope without a peer is the service's own queue pass: it creates no identity, and nothing below it a project folder that moved away.
    withScope: (scopeId, peer, readOnly, work) => peer ? withQueueContext(root, scopeId, options, peer, readOnly, work)
      : withBackgroundWrites(root, () => withQueueContext(root, scopeId, options, peer, readOnly, work, 'require')),
    sentenceEffects: (c, consent) => queueEffects(c, undefined, consent, consent),
    async acceptSentence(c, { identity: { scopeId, runId, taskId, attemptId }, outputDigest, revision }, commandId) {
      await acceptConfiguredSentencePatch(root, { schemaVersion: 1, scopeId, runId, taskId, attemptId, commandId, action: 'accept', expectedRevision: revision },
        options, c.runControlBinding(), outputDigest);
    },
    async sentenceParts(c, scopeId, prefix) {
      const ids = await list?.(scopeId, prefix);
      if (!ids?.length) return [];
      const store = await c.openAttempts(), parts: SentencePart[] = [];
      for (const view of await readConfiguredDeliveryRuns(root, scopeId, ids, options)) {
        const run = await store.loadRun(scopeId, view.runId);
        if (!run || run.revision !== view.revision || view.targetQueue?.truncated) continue;
        for (const task of view.tasks) {
          const unknown = task.decision?.reason === 'worker-check-unknown', brief = task.resultBrief;
          if (!brief?.attemptId || brief.setAside || brief.dismissalUnread || brief.verificationFor || !unknown && !awaitingDeliveryTask(view, task)) continue;
          const previous = brief.runDelivery?.state === 'rolled-back' || view.targetQueue?.records.some(row => row.identity.attemptId === brief.attemptId && !(row.operation === 'delivery'
              && (row.state === 'expired' || row.state === 'parked' && (row.reason === 'QUEUE_VERIFICATION_TIMED_OUT' || row.reason === 'QUEUE_DEADLINE_PASSED'))));
          const identity = run.bindings.find(row => row.identity.taskId === task.id && row.identity.attemptId === brief.attemptId)?.identity;
          if (!identity || parts.length >= c.bounds.capacity) continue;
          const patch = await previewConfiguredWorkspacePatch(root, identity, options, c.runControlBinding()).catch(() => null);
          // Everything the delivery will write, also a start's change that this part put back. What cannot be read names no path: the order leaves that part to its own card.
          const change = patch?.patch.changes.length ? await permitPatchStarts(store, c.artifacts, c.limits.maxBytes, c.readStart)(patch.patch).then(starts => runPatchChange(run, identity, patchAfterStarts(patch.patch, starts), c.scopeMode), () => null) : null;
          if (patch?.patch.changes.length && (!change || change.scope === 'in-scope')) {
            const claim = brief.report?.status === 'reported' ? brief.report.report : null;
            const { added, removed, paths, instructionSurface } = change ?? { added: 0, removed: 0, paths: [] };
            parts.push({ identity, details: { title: task.taskBrief?.title ?? task.taskBrief?.task?.split('\n')[0] ?? task.id,
                report: claim ? [claim.summary, ...claim.openIssues].join(' · ') : null, added, removed },
              previous: !!previous, sensitive: !!instructionSurface?.length, revision: run.revision, unknown, outputDigest: patch.receipt.digest, paths });
          }
        }
      }
      return parts;
    },
    effects: queueEffects, permit: async c => queueWorkPermit(root, c, options), waiting: (scopeId, peer) => queueWaiting(root, scopeId, options, peer), permitted: queueDeliveredUnderPermit, permitEnded: (c, record) => queuePermitEnded(root, c, options, record), preparation: c => queuePreparation(root, c, options), captureProcess: captureLocalInteractiveTerminal,
    reattempt: (c, record, act) => queueReattempt(root, c, options, record, act),
    isMcp: () => localPrincipalChannel() === 'mcp',
    async record(peer: BatchPeer, digest: string, operation: DecisionBatch['operation'], answer: 'allow' | 'decline', batch: DecisionBatch) {
      await withQueueContext(root, peer.scopeId, options, undefined, false, async c => {
        recordTargetBatchDecision(peer, digest, operation, answer, await captureLocalInteractiveTerminal(peer.peerPid, Number(peer.principal.subject)), new SqliteAuditStore(c.db), c.integrity, c.document.revision, Date.now(),
          answer === 'decline' && batch.operation !== 'deliver' ? batch.items.map(item => c.queue.load(item.scopeId, item.commandId)!) : [], batch.operation === 'deliver' ? batch : undefined);
      });
    },
  });
}
