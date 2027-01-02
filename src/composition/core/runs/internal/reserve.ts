import { protectRunText } from './result-view.js';
import { workTextProtection } from '#composition/core/secrets/index.js';
import { bindWorkerRestart } from './restart.js';
import { randomUUID } from 'node:crypto';
import { SystemTrustedClock, type ConfigLoadOptions } from '#platform/index.js';
import { openSqliteApprovalStore, openLocalIntegrityAuthority, selectWorkTarget } from '#adapters/index.js';
import { verifiedPrincipal, assertApprovalPolicyCurrent, TaskApprovalAdmission, authenticate, policyGatesTaskAdmission, executionResourceAuthorization, RunPolicyAuthorization, RunReservationApplication, runReservationCommandSchema, type RunReservationCommand } from '#engine/index.js';
import { withLayoutPolicyWriteLock, contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
export async function reserveConfiguredRunTasks(projectRoot: string, input: RunReservationCommand, options: ConfigLoadOptions = {}, attemptId: (taskId: string) => string = () => randomUUID(),
  firstUse: FirstUse = 'create') {
  try {
    const command = runReservationCommandSchema.parse(input);
    const context = await loadConfiguredScopeContext(projectRoot, command.scopeId, options, 'write', undefined, undefined, firstUse);
    const { config, layout, principal, path, document } = context;
    const verifier = verifiedPrincipal(principal);
    const source = contextPolicySource({ layout, config });
    const pinnedSource = contextPolicySource({ layout, config }, async () => assertApprovalPolicyCurrent(document, await source.load()));
    const authorization = new RunPolicyAuthorization(pinnedSource);
    const poolAuthorization = executionResourceAuthorization(pinnedSource, selectWorkTarget(config.execution)?.id ?? null);
    await authorization.authorize('reserve', command, await authenticate(verifier, undefined, command.scopeId));
    const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });
    store.setExecutionPoolCeiling(config.max_workers);
    let approvalJournal: ReturnType<typeof openSqliteApprovalStore> | undefined;
    try {
      let admission: TaskApprovalAdmission | undefined;
      if (policyGatesTaskAdmission(document)) {
        const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
        approvalJournal = openSqliteApprovalStore(await path(), config.storage.sqlite);
        admission = new TaskApprovalAdmission(document, principal, approvalJournal.store, integrity, config.approvals.requestTtlMs, config.approvals.requestTtlMs);
        store.setRunAdmissionFilter(admission);
      }
      const clock = new SystemTrustedClock();
      const application = new RunReservationApplication(store, verifier, authorization, poolAuthorization,
        { now: () => clock.sample().wallMs, attemptId }, admission);
      const restart = (await store.loadRun(command.scopeId, command.runId))?.workerApprovalWaits?.length;
      const reservation = restart ? await withLayoutPolicyWriteLock(layout, async () => {
        bindWorkerRestart(store, { ...context, document: await source.load() }, await openLocalIntegrityAuthority(layout, config.approvals.keyFile));
        return application.reserve(command);
      }) : await application.reserve(command);
      return Object.freeze({ schemaVersion: 1 as const, layout, reservation: Object.freeze({ ...reservation, run: protectRunText(reservation.run, await workTextProtection(context, options)) }) });
    } finally { approvalJournal?.close(); store.close(); }
  } catch (error) { throw queryFailure(error); }
}
