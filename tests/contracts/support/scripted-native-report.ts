import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { gitQueueCandidateSource, GitRunWorkspaceProvider, GitWorkspaceBroker, openSqliteAttemptStore, resolveGitWorkTarget, validateExecutionSupervisorProfile } from '#adapters/index.js';
import { nativeWorkerCustodyFile, resolveNativeCliWorkerProfile } from '#adapters/core/native-cli-worker/index.js';
import { readWorkerModelPin, type AttemptIdentity } from '#domain/index.js';
import { patchExclusions, RunWorkspaceAcquisitionApplication } from '#engine/index.js';
import { inspectProductDirectory, loadConfig, productResourcePath, type ConfigLoadOptions } from '#platform/index.js';
import { openConfiguredArtifactStore, openConfiguredAttemptStore } from './configured-open.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from './custody.js';

/** The provider is offline: retain a native worker's successful report without changes, its verified events and its empty patch for one reserved
 * Attempt. Evaluation, evidence and delivery stay the product's own. `checkout`: the worker's own clone of the queue candidate and its process record are
 * left behind too and no patch is put in place, so the product reads the patch back itself. */
export async function retainScriptedReport(project: string, options: ConfigLoadOptions, identity: AttemptIdentity, checkout = false) {
  const { store: artifacts } = await openConfiguredArtifactStore(project, options), opened = await openConfiguredAttemptStore(project, options);
  const run = (await opened.store.loadRun(identity.scopeId, identity.runId))!, custody = (await opened.store.loadRunWorkspaceCustody(identity.scopeId, identity.runId))!; opened.store.close();
  const store = await openSqliteAttemptStore(productResourcePath(opened.layout, 'ledger'), { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' },
    { now: Date.now, timeoutMs: 86400000 }, 'forbid', checkout ? { validate: validateExecutionSupervisorProfile } : custodyProfiles);
  const task = run.execution.tasks[0]!.profile, profile = { schemaVersion: 1 as const, adapterId: 'native-cli-worker', adapterVersion: 1, parameters: { task } };
  let workspace = '/fixture';
  if (checkout) {
    const config = await loadConfig(project, options), execution = config.execution!, ticket = (await store.loadTargetQueueVerification(identity.scopeId, identity.runId))!;
    const git = { ...execution.git, ...(await resolveGitWorkTarget(resolve(project), execution, opened.layout)).git, workspaceRoot: await inspectProductDirectory(opened.layout, 'workspaces') };
    const source = await gitQueueCandidateSource(ticket, store, artifacts, git, { ...config.artifacts.patchPreview, maxBytes: config.artifacts.maxBytes });
    workspace = (await new RunWorkspaceAcquisitionApplication(store, new GitRunWorkspaceProvider(new GitWorkspaceBroker(git, source))).acquire(identity)).workspace;
  }
  const claim = { owner: 'fixture', request: { protocolVersion: 1 as const, identity, workspace, argv: checkout ? [...resolveNativeCliWorkerProfile(task).argv] : ['check'] } };
  const put = (value: unknown) => artifacts.put(identity.scopeId, Buffer.from(JSON.stringify(value)));
  try {
    await store.claimDispatch(dispatchAdmission(claim, checkout ? profile : undefined)); await grantTestLaunch(store, claim);
    const model = readWorkerModelPin(run.execution.tasks[0]!.profile.parameters)!.pin.modelId;
    const events = [{ kind: 'session.started', provider: 'claude', model, cliVersion: null },
      { kind: 'session.ended', outcome: 'success', turns: 1, durationMs: 1000, apiDurationMs: null, costUsd: null, costBasis: null, tokens: null, permissionDenials: 0, models: [model] },
      { kind: 'model.verification', status: 'verified', admitted: model, observed: [model], unexpected: [] }];
    const lines = events.map((event, i) => JSON.stringify({ schemaVersion: 1, sequence: i + 1, atMs: i, ...event }) + '\n').join('');
    const stdout = JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'Checked', changedFiles: [], checks: [], openIssues: [] } });
    await store.retainDispatchOutput(claim, await put({ schemaVersion: 1, identity, completeness: 'complete', stdout, stderr: '' }));
    await store.finishDispatch(claim, { handle: 'fixture', exitCode: 0, interrupted: false });
    await store.saveWorkerEventLog({ schemaVersion: 1, identity, events: await artifacts.put(identity.scopeId, Buffer.from(lines)), eventCount: events.length, sealedAt: 1, projection: 'complete' });
    if (checkout) await nativeWorkerCustodyFile(claim.request).write({ schemaVersion: 1, request: claim.request, profileDigest: createHash('sha256').update(JSON.stringify((await store.loadBoundDispatch(identity))!.profile)).digest('hex'),
      result: { handle: 'fixture', result: { kind: 'exited', exitCode: 0 }, stdout, stderr: '', outputCompleteness: 'complete', interrupted: false } });
    else await store.retainDispatchPatch(claim, await put({ schemaVersion: 1, kind: 'workspace-patch', identity, source: custody.source,
      baseCommit: custody.baseRevision, snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions, changes: [] }));
  } finally { store.close(); }
}
