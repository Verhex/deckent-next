import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileArtifactStore, openSqliteAttemptStore } from '#adapters/index.js';
import { createProviderSpendCheckpoint, parseProviderSpendAccount, patchExclusions, patchFile } from '#engine/index.js';
import { prepareProductDirectory, resolveProductLayout } from '#platform/index.js';
import { custodyOrDockerProfiles, custodyPrincipal, custodyProfile, dispatchAdmission, dockerDispatchProfile } from './custody.js';
import { fixtureExecution } from './execution-registry.js';

type Place = { readonly project: string; readonly data: string; readonly ledger: string };
const actor = { id: 'fixture', issuer: 'test', subject: 'service' }, capacity = { executionSlots: 1, inFlightSlots: 2 };
const work = (title: string) => ({ schemaVersion: 1 as const, task: title, scope: { paths: ['tests/**'] }, acceptance: 'Tests pass', model: { channelId: 'fixture', modelId: 'fixture-model-1', auxiliaryModelIds: [] } });
const task = { id: 't', kind: 'fixture', dependencies: [], acceptanceCriteria: ['verified'] };
const plain = { schemaVersion: 2 as const, revision: 1, tasks: [task],
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'fixture', evaluator: { id: 'test', version: 1 }, parameters: {} }] };
const graphOf = (title: string) => ({ ...plain, schemaVersion: 3 as const, tasks: [{ ...task, workInput: work(title) }] });

/** One coding job in the ledger as the service leaves it: `running` (its worker is started) or `ready` (accepted, its patch kept, not delivered). */
export async function recordJob(place: Place, runId: string, title: string, until: 'running' | 'ready') {
  const scopeId = 'scope', identity = { scopeId, runId, taskId: 't', attemptId: `${runId}-t`, layoutRevision: 'layout', generation: 1 }, graph = graphOf(title);
  const store = await openSqliteAttemptStore(place.ledger, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' }, { now: Date.now, timeoutMs: 86_400_000 }, 'forbid', custodyOrDockerProfiles);
  try {
    await store.createRun({ commandId: `create-${runId}`, actor, identity: { scopeId, runId, layoutRevision: 'layout' }, graph, execution: fixtureExecution(plain), now: Date.now(),
      policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
    await store.reserveRunTasks({ commandId: `reserve-${runId}`, actor, scopeId, runId, expectedRevision: 0, now: Date.now(), identities: [identity] });
    const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: join(place.data, 'gone', runId), argv: ['x'] } };
    await store.claimDispatch(dispatchAdmission(claim, until === 'running' ? dockerDispatchProfile() : custodyProfile));
    await store.grantLaunch({ claim, principal: { ...custodyPrincipal, scopeIds: [scopeId] }, now: Date.now() });
    if (until === 'running') return;
    const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(resolveProductLayout({ projectRoot: place.project, root: place.data }), 'artifacts'), maxBytes: 1_048_576 });
    const put = (value: object) => artifacts.put(scopeId, Buffer.from(JSON.stringify(value)));
    await store.retainDispatchOutput(claim, await put({ schemaVersion: 1, identity, completeness: 'complete', stdout: 'worker-said-this', stderr: '' }));
    await store.finishDispatch(claim, { handle: runId, exitCode: 0, interrupted: false });
    const patch = await put({ schemaVersion: 1, kind: 'workspace-patch', identity, source: { schemaVersion: 1, adapter: { id: 'fixture', version: 1 }, sourceFingerprint: 'a'.repeat(64) }, baseCommit: 'b'.repeat(40),
      snapshotDigest: 'c'.repeat(64), exclusions: patchExclusions, changes: [{ path: 'tests/a.test.ts', before: null, after: patchFile(Buffer.from('x'), '100644') }] });
    await store.retainDispatchPatch(claim, patch);
    await store.commitTaskEvaluation({ commandId: `evaluate-${runId}`, actor, expectedRevision: (await store.loadRun(scopeId, runId))!.revision, dispatch: (await store.readDispatch(claim.request))!,
      evaluation: { schemaVersion: 1, evaluationId: `evaluate-${runId}`, identity, graphRevision: 1, attemptRevision: 1, criteria: [{ criterionId: 'verified', verdict: 'pass', evidenceIds: ['fixture-ok'] }],
        workspaceChange: { schemaVersion: 1, patchDigest: patch.digest, changedFiles: 1 } } });
  } finally { store.close(); }
}

/** The scope's spend account as the metered model calls leave it: 2.50 settled and 0.25 reserved of the fixture budget's 10.00 USD. */
export function recordSpending(place: Place) {
  const { account, revision, reservationCount, digest } = createProviderSpendCheckpoint(parseProviderSpendAccount({ schemaVersion: 2, budget: { schemaVersion: 1, scopeId: 'scope', budgetId: 'budget', revision: 1, currency: 'USD', limitMinorUnits: 1000 },
    reservedMinorUnits: 25, settledMinorUnits: 250, settledExactMinorUnits: '250', frozen: false }), 4, 3), db = new DatabaseSync(place.ledger);
  try { db.prepare('INSERT INTO provider_spend_accounts(scope_id,record,revision,reservation_count,digest) VALUES(?,?,?,?,?)').run('scope', JSON.stringify(account), revision, reservationCount, digest); } finally { db.close(); }
}
