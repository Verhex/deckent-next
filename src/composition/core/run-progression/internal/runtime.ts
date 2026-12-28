import { openConfiguredLedger } from '#composition/core/scoped-request/index.js';
import { randomUUID } from 'node:crypto';
import { sha256, ErrorRegistry, loadConfig, inspectProductFile, withBackgroundWrites, type ConfigLoadOptions, type DeckentError } from '#platform/index.js';
import { withLocalPrincipalChannel, openLocalIntegrityAuthority, readLocalOsIdentity } from '#adapters/index.js';
import { selectRunProgression, mergeProgressionPages, RunSessionRegistry, verifyApproval, RunLifecycleRuntimeLoop, RunProgressionFailure, type PacedWait, type ProgressionCursor } from '#engine/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { advanceConfiguredRunLifecycle, inspectConfiguredExitReconciliation, parkConfiguredRunProgression } from '#composition/core/runs/index.js';
import { advanceConfiguredRun, checkConfiguredExitDeadlines, type RunExecutionAdmission } from './advance.js';
export interface RunProgressionObserver {
  onRun?(query: ProgressionCursor, result: Awaited<ReturnType<typeof advanceConfiguredRun>>): void | Promise<void>;
  onError?(query: ProgressionCursor | null, error: DeckentError, needsExitReconciliation?: boolean): void | Promise<void>;
  onScopeSkipped?(note: DeckentError): void | Promise<void>;
}
export async function prepareConfiguredRunRuntime(projectRoot: string, observer: RunProgressionObserver,
  admitExecution: RunExecutionAdmission, options: ConfigLoadOptions = {}, session?: RunSessionRegistry, serviceStartedAt?: number, wait?: PacedWait) {
  const config = await loadConfig(projectRoot, { ...options, heal: false }), settings = config.runRuntime;
  const identity = (channel: 'mcp' | undefined) => withLocalPrincipalChannel(channel, readLocalOsIdentity);
  const actors = [undefined, 'mcp'] as const;
  let surveyed = false;
  const storeFor = async () => {
    const current = await loadConfig(projectRoot, { ...options, heal: false });
    const ledger = await inspectProductFile(current.productLayout, 'ledger', ['-wal', '-shm', '-journal']);
    return { current, ledger, store: await openConfiguredLedger({ config: current, path: async () => ledger }, { migration: 'forbid' }) };
  };
  // Each port is one background step of the service: nothing below it brings a vacated project folder back.
  const asActor = <T>(query: ProgressionCursor, work: (maintenance: boolean, channel: 'mcp' | undefined) => Promise<T>, purpose: 'start' | 'maintenance' = 'start') =>
    withBackgroundWrites(projectRoot, () => actAs(query, work, purpose));
  async function actAs<T>(query: ProgressionCursor, work: (maintenance: boolean, channel: 'mcp' | undefined) => Promise<T>, purpose: 'start' | 'maintenance'): Promise<T> {
    const { current, ledger, store } = await storeFor();
    let selected: Awaited<ReturnType<typeof selectRunProgression>>;
    try {
      selected = await selectRunProgression(query, sha256(ledger), current.company.id, store, identity, session, purpose);
    } finally { store.close(); }
    try { return await withLocalPrincipalChannel(selected.channel, () => work(selected.maintenance, selected.channel)); }
    catch (error) {
      if (error instanceof RunProgressionFailure) throw new RunProgressionFailure(error.cause, error.revision, selected.channel === 'mcp' ? 'ai' : 'person');
      if (selected.channel === 'mcp') throw new RunProgressionFailure(error, null, 'ai');
      throw error;
    }
  }
  return new RunLifecycleRuntimeLoop({
    discover: (after, dueAfter, now) => withBackgroundWrites(projectRoot, async () => {
      const cleanup = await session?.sweep(settings.pageSize);
      for (const code of cleanup?.codes ?? []) {
        try { await observer.onError?.(null, ErrorRegistry.createError(code, { params: { count: cleanup!.failed } })); }
        catch { /* Reporting has no execution authority and cannot stop discovery. */ }
      }
      const { current, store } = await storeFor();
      try {
        const pages = [], due = [], skipped = [];
        for (const channel of actors) {
          const actor = identity(channel), query = { actor: { id: actor.id, issuer: actor.issuer, subject: actor.subject }, limit: settings.pageSize, companyId: current.company.id };
          const result = await withLocalPrincipalChannel(channel, async () => ({
            page: await store.listRunProgression({ ...query, after }),
            due: await store.listRunLifecycleDue({ ...query, after: dueAfter, now }),
            skipped: surveyed ? [] : await store.listForeignProgressionScopes(query),
          }));
          pages.push(result.page); due.push(result.due); skipped.push(...result.skipped);
        }
        surveyed = true;
        return { page: mergeProgressionPages(pages, settings.pageSize), due: mergeProgressionPages(due, settings.pageSize), skipped };
      } finally { store.close(); }
    }),
    park: (query, error) => asActor(query, async () => {
      if (!(error instanceof RunProgressionFailure) || error.revision === null) throw ErrorRegistry.createError('RUN_PROGRESSION_PARK_UNAVAILABLE');
      try { await parkConfiguredRunProgression(projectRoot, { schemaVersion: 1, ...query, commandId: randomUUID(), expectedRevision: error.revision, failureCode: queryFailure(error.cause).code }, options); return 'parked' as const; }
      catch (failure) { if (queryFailure(failure).code === 'RUN_STORE_CONFLICT') return 'changed' as const; throw failure; }
    }, 'maintenance'),
    checkExitDeadlines: (query, signal) => asActor(query, () =>
      checkConfiguredExitDeadlines(projectRoot, { schemaVersion: 1, ...query }, signal, options), 'maintenance'),
    expire: query => asActor(query, async () => { await advanceConfiguredRunLifecycle(projectRoot, { schemaVersion: 1, ...query }, options); }, 'maintenance'),
    canResume: query => asActor(query, async (maintenance, channel) => channel === 'mcp' && !maintenance),
    advance: (query, signal) => asActor(query, maintenance => advanceConfiguredRun(projectRoot, { schemaVersion: 1, ...query }, signal, options, admitExecution, settings.maxReservationsPerTurn, maintenance, 'require', serviceStartedAt)),
  }, { ...(observer.onRun ? { onRun: observer.onRun } : {}),
    onScopeSkipped: note => observer.onScopeSkipped?.(ErrorRegistry.createError('RUN_PROGRESSION_SCOPE_SKIPPED', { params: { scopeId: note.scopeId, reason: note.reason } })),
    onError: async (query, error) => {
      if (!observer.onError) return;
      const failure = queryFailure(error);
      // K09 R8: only a message whose next step repeats the work needs a fresh observation, unless its Run-bound path already carries one
      // (`exitReconciliation`). A refusal leaves the advice unknown.
      const reconcile = query && ErrorRegistry.repeatsWork(failure.code) && failure.params?.['exitReconciliation'] === undefined
        ? await inspectConfiguredExitReconciliation(projectRoot, { schemaVersion: 1, ...query }, options).catch(() => undefined) : undefined;
      await observer.onError(query, failure, reconcile);
    } }, { ...settings, maxConcurrentRuns: settings.maxConcurrentRuns ?? config.service.maxConcurrentExecutions }, undefined, wait);
}
/** Service-lifetime registry, created under custody before any admission listener. */
export function createConfiguredRunSession(projectRoot: string, options: ConfigLoadOptions = {}) {
  return new RunSessionRegistry(async identity => {
    const config = await loadConfig(projectRoot, { ...options, heal: false });
    const store = await openConfiguredLedger({ config, path: () => inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']) }, { migration: 'forbid' });
    try {
      const state = store.readRunSession(identity);
      const approval = state.approval ? verifyApproval(state.approval, await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile)) : null;
      return { ...state, approval, now: Date.now(), admissionWindowMs: config.approvals.requestTtlMs };
    } finally { store.close(); }
  });
}
