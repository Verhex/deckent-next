import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileArtifactStore, openLocalIntegrityAuthority, openSqliteApprovalStore, openSqliteAttemptStore, SqliteTargetQueue } from '#adapters/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { AuditApplication, encodeLostDispatchWrite, createProviderSpendCheckpoint, parseProviderSpendAccount, patchExclusions, patchFile, requestAgentToolApproval } from '#engine/index.js';
import { createHmacIntegrity, prepareProductDirectory, resolveProductLayout } from '#platform/index.js';
import { custodyOrDockerProfiles, custodyPrincipal, custodyProfile, dispatchAdmission, dockerDispatchProfile } from './custody.js';
import { fixtureExecution } from './execution-registry.js';

type Place = { readonly project: string; readonly data: string; readonly ledger: string };
const actor = { id: 'fixture', issuer: 'test', subject: 'service' }, capacity = { executionSlots: 1, inFlightSlots: 2 };
const work = (title: string) => ({ schemaVersion: 1 as const, task: title, scope: { paths: ['tests/**'] }, acceptance: 'Tests pass', model: { channelId: 'fixture', modelId: 'fixture-model-1', auxiliaryModelIds: [] } });
const task = { id: 't', kind: 'fixture', dependencies: [], acceptanceCriteria: ['verified'] };
const plain = { schemaVersion: 2 as const, revision: 1, tasks: [task],
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'fixture', evaluator: { id: 'test', version: 1 }, parameters: {} }] };
const graphOf = (title: string) => ({ ...plain, schemaVersion: 3 as const, tasks: [{ ...task, workInput: work(title) }] });

const REPORT = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'WORKER_SUMMARY', changedFiles: ['WORKER_FILE.ts'], checks: [], openIssues: ['WORKER_ISSUE'] } };
/** The card of a running worker that asks to use a tool: the worker's words are its summary. */
export async function recordWorkerCard(place: Place & { readonly env: NodeJS.ProcessEnv }, runId: string) {
  const { layout, config } = await loadConfiguredScopeContext(place.project, 'scope', { env: place.env }, 'read'), integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
  const journal = openSqliteApprovalStore(place.ledger, config.storage.sqlite), turnId = `turn-${runId}`, argsDigest = 'e'.repeat(64), now = Date.now();
  try {
    requestAgentToolApproval(journal.store, integrity, { scopeId: 'scope', requester: actor, policyRevision: 'allow', summary: 'WORKER_CALL', createdAt: now, expiresAt: now + 3_600_000,
      origin: { kind: 'worker-tool-call', identity: { scopeId: 'scope', runId, taskId: 't', attemptId: `${runId}-t`, layoutRevision: 'layout', generation: 1 }, turnId, argsDigest, resourceDigest: 'a'.repeat(64) },
      subject: { kind: 'agent-tool-call', turnId, round: 1, index: 0, tool: 'write_file', toolVersion: 1, resource: 'WORKER_TARGET', argsDigest } });
  } finally { journal.close(); }
}

/** One open delivery ticket of the job's attempt, as the person submitted it. */
export function recordTicket(place: Place, runId: string) {
  const db = new DatabaseSync(place.ledger);
  try {
    new SqliteTargetQueue(db).enqueue({ schemaVersion: 1, commandId: `deliver-${runId}`, identity: { scopeId: 'scope', runId, taskId: 't', attemptId: `${runId}-t`, layoutRevision: 'layout', generation: 1 },
      target: { schemaVersion: 1, installationId: 'i', adapter: { id: 'git', version: 1 }, resourceBinding: 'a'.repeat(64), target: { kind: 'git-ref', id: 'refs/heads/main' } }, actor, payloadDigest: 'b'.repeat(64), policyRevision: 'allow',
      outputDigest: 'c'.repeat(64), acceptedRevision: 1, submittedAt: Date.now(), deadline: Date.now() + 600_000 }, { capacity: 8, perTarget: 4, activeTargets: 2, batchSize: 2, batchWindowMs: 1, leaseMs: 1000, verificationTimeoutMs: 60_000, revalidations: 2, reattempts: 1 } as never, () => {});
  } finally { db.close(); }
}
/** The job moves on: a cancel request, which gives the Run its next revision. */
export async function advanceJob(place: Place, runId: string) {
  const store = await openSqliteAttemptStore(place.ledger, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' }, { now: Date.now, timeoutMs: 86_400_000 }, 'forbid', custodyOrDockerProfiles);
  try { await store.cancelRun({ commandId: `advance-${runId}`, scopeId: 'scope', runId, expectedRevision: (await store.loadRun('scope', runId))!.revision, actor }); } finally { store.close(); }
}

/** Drive a job through the real ledger. A second, accepted part makes a closed failure incomplete. */
export async function recordJob(place: Place, runId: string, title: string, until: 'running' | 'ready' | 'failed' | 'cancelled' | 'incomplete' | 'rejected' | 'unknown' | 'accepted' | 'lost',
  closeAt?: number, started = closeAt ?? Date.now(), /** The first part of an incomplete job failed too, at this time. */ firstFailedAt?: number) {
  const scopeId = 'scope', tasks = until === 'incomplete' ? [task, { ...task, id: 'u' }] : [task];
  const graph = tasks.length === 1 ? graphOf(title) : { ...graphOf(title), tasks: tasks.map(t => ({ ...t, workInput: { ...work(title), scope: { paths: [t.id + '/**'] } } })) };
  const store = await openSqliteAttemptStore(place.ledger, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' }, { now: Date.now, timeoutMs: 86_400_000 }, 'forbid', custodyOrDockerProfiles);
  const revision = async () => (await store.loadRun(scopeId, runId))!.revision;
  const lifecycle = { schemaVersion: 1 as const, scopeId, runId, actor: { ...actor, assurance: 'os-user' as const }, timeoutMs: 86_400_000 };
  try {
    await store.createRun({ commandId: `create-${runId}`, actor, identity: { scopeId, runId, layoutRevision: 'layout' }, graph, execution: fixtureExecution({ ...plain, tasks }), now: started,
      policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: tasks.map(t => t.id) } });
    if (until === 'cancelled') { await store.cancelRun({ commandId: `cancel-${runId}`, actor, scopeId, runId, expectedRevision: 0 }); return; }
    for (const { id: taskId } of tasks) {
      const identity = { scopeId, runId, taskId, attemptId: `${runId}-${taskId}`, layoutRevision: 'layout', generation: 1 };
      await store.reserveRunTasks({ commandId: `reserve-${identity.attemptId}`, actor, scopeId, runId, expectedRevision: await revision(), now: started, identities: [identity] });
      const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: join(place.data, 'gone', runId), argv: ['x'] } };
      await store.claimDispatch(dispatchAdmission(claim, until === 'running' ? dockerDispatchProfile() : custodyProfile));
      await store.grantLaunch({ claim, principal: { ...custodyPrincipal, scopeIds: [scopeId] }, now: started });
      if (until === 'running') return;
      if (until === 'lost') {
        const { write, commandId, command } = encodeLostDispatchWrite({ schemaVersion: 1, identity, owner: claim.owner, actor: { ...custodyPrincipal, scopeIds: [scopeId] },
          reasonCode: 'WORKER_LOST', now: started, expectedRunRevision: await revision(), expectedAttemptRevision: (await store.load(scopeId, identity.attemptId))!.revision });
        await store.fenceLostDispatch(write, (target, snapshot) => new AuditApplication(target, createHmacIntegrity('fixture', Buffer.alloc(32, 7))).record({ schemaVersion: 1,
          eventId: commandId, scopeId, principal: { issuer: write.actor.issuer, subject: write.actor.subject }, policyRevision: 'fixture', atMs: started,
          subject: { kind: 'run-lifecycle', action: 'hold', runId, taskId, commandId, revision: snapshot.revision, evidence: null, inputDigest: createHash('sha256').update(command).digest('hex') } }));
        return;
      }
      const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(resolveProductLayout({ projectRoot: place.project, root: place.data }), 'artifacts'), maxBytes: 1_048_576 });
      const put = (value: object) => artifacts.put(scopeId, Buffer.from(JSON.stringify(value)));
      await store.retainDispatchOutput(claim, await put({ schemaVersion: 1, identity, completeness: 'complete', stdout: JSON.stringify(REPORT), stderr: '' }));
      await store.finishDispatch(claim, { handle: runId, exitCode: 0, interrupted: false });
      const patch = await put({ schemaVersion: 1, kind: 'workspace-patch', identity, source: { schemaVersion: 1, adapter: { id: 'fixture', version: 1 }, sourceFingerprint: 'a'.repeat(64) }, baseCommit: 'b'.repeat(40),
        snapshotDigest: 'c'.repeat(64), exclusions: patchExclusions, changes: [{ path: 'tests/a.test.ts', before: null, after: patchFile(Buffer.from('x'), '100644') }] });
      await store.retainDispatchPatch(claim, patch);
      const verdict = until === 'ready' || until === 'incomplete' && taskId === 't' && firstFailedAt === undefined ? 'pass' : until === 'failed' || until === 'incomplete' ? 'fail' : 'unknown';
      const commandId = `evaluate-${identity.attemptId}`;
      await store.commitTaskEvaluation({ now: taskId === 't' && firstFailedAt !== undefined ? firstFailedAt : started, commandId, actor, expectedRevision: await revision(), dispatch: (await store.readDispatch(claim.request))!,
        evaluation: { schemaVersion: 1, evaluationId: commandId, identity, graphRevision: 1, attemptRevision: 1, criteria: [{ criterionId: 'verified', verdict, evidenceIds: ['fixture-ok'] }],
          ...(verdict === 'fail' ? {} : { workspaceChange: { schemaVersion: 1, patchDigest: patch.digest, changedFiles: 1 } }) } });
      if (until === 'rejected' || until === 'accepted') await store.commitRunLifecycle({ ...lifecycle, commandId: `decide-${runId}`, taskId,
        expectedRevision: await revision(), action: until === 'rejected' ? 'reject' : 'accept', now: started + 1 }, () => {});
    }
    if (closeAt !== undefined) await store.commitRunLifecycle({ ...lifecycle, commandId: `close-${runId}`, expectedRevision: await revision(), action: 'close', now: closeAt }, () => {});
  } finally { store.close(); }
}

/** The scope's spend account as the metered model calls leave it: 2.50 settled and 0.25 reserved of the fixture budget's 10.00 USD. */
export function recordSpending(place: Place) {
  const { account, revision, reservationCount, digest } = createProviderSpendCheckpoint(parseProviderSpendAccount({ schemaVersion: 2, budget: { schemaVersion: 1, scopeId: 'scope', budgetId: 'budget', revision: 1, currency: 'USD', limitMinorUnits: 1000 },
    reservedMinorUnits: 25, settledMinorUnits: 250, settledExactMinorUnits: '250', frozen: false }), 4, 3), db = new DatabaseSync(place.ledger);
  try { db.prepare('INSERT INTO provider_spend_accounts(scope_id,record,revision,reservation_count,digest) VALUES(?,?,?,?,?)').run('scope', JSON.stringify(account), revision, reservationCount, digest); } finally { db.close(); }
}
