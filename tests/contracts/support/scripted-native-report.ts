import { openSqliteAttemptStore } from '#adapters/index.js';
import { readWorkerModelPin, type AttemptIdentity } from '#domain/index.js';
import { patchExclusions } from '#engine/index.js';
import { productResourcePath, type ConfigLoadOptions } from '#platform/index.js';
import { openConfiguredArtifactStore, openConfiguredAttemptStore } from './configured-open.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from './custody.js';

/** The provider is offline: retain a native worker's successful report without changes, its verified events and its empty patch for one reserved
 * Attempt. Evaluation, evidence and delivery stay the product's own. */
export async function retainScriptedReport(project: string, options: ConfigLoadOptions, identity: AttemptIdentity) {
  const { store: artifacts } = await openConfiguredArtifactStore(project, options), opened = await openConfiguredAttemptStore(project, options);
  const run = (await opened.store.loadRun(identity.scopeId, identity.runId))!, custody = (await opened.store.loadRunWorkspaceCustody(identity.scopeId, identity.runId))!; opened.store.close();
  const store = await openSqliteAttemptStore(productResourcePath(opened.layout, 'ledger'), { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' },
    { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
  const claim = { owner: 'fixture', request: { protocolVersion: 1 as const, identity, workspace: '/fixture', argv: ['check'] } };
  const put = (value: unknown) => artifacts.put(identity.scopeId, Buffer.from(JSON.stringify(value)));
  try {
    await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
    const model = readWorkerModelPin(run.execution.tasks[0]!.profile.parameters)!.pin.modelId;
    const events = [{ kind: 'session.started', provider: 'claude', model, cliVersion: null },
      { kind: 'session.ended', outcome: 'success', turns: 1, durationMs: 1000, apiDurationMs: null, costUsd: null, costBasis: null, tokens: null, permissionDenials: 0, models: [model] },
      { kind: 'model.verification', status: 'verified', admitted: model, observed: [model], unexpected: [] }];
    const lines = events.map((event, i) => JSON.stringify({ schemaVersion: 1, sequence: i + 1, atMs: i, ...event }) + '\n').join('');
    const stdout = JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'Checked', changedFiles: [], checks: [], openIssues: [] } });
    await store.retainDispatchOutput(claim, await put({ schemaVersion: 1, identity, completeness: 'complete', stdout, stderr: '' }));
    await store.finishDispatch(claim, { handle: 'fixture', exitCode: 0, interrupted: false });
    await store.saveWorkerEventLog({ schemaVersion: 1, identity, events: await artifacts.put(identity.scopeId, Buffer.from(lines)), eventCount: events.length, sealedAt: 1, projection: 'complete' });
    await store.retainDispatchPatch(claim, await put({ schemaVersion: 1, kind: 'workspace-patch', identity, source: custody.source,
      baseCommit: custody.baseRevision, snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions, changes: [] }));
  } finally { store.close(); }
}
