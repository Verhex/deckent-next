import { setImmediate as yieldRead } from 'node:timers/promises';
import { dirname, resolve } from 'node:path';
import { SystemTrustedClock, inspectProductDirectory, inspectProductFile, mapBounded, HOST_LIMITS_REGISTRY, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS, type ConfigLoadOptions } from '#platform/index.js';
import { workerLoginNotices, workerLoginWaits, openSqliteInventoryReader, inspectRecordedTaskActivity, FileArtifactStore, readWorkerSidecars, inspectLegacyWorkers, isNativeCliWorkerSupervisorProfile, nativeWorkerReservationDiagnostics } from '#adapters/index.js';
import { deriveWorkerStopReason, verifiedPrincipal, workerObservationQuerySchema, WorkerObservationError, DispatchInventoryApplication, DispatchInventoryPolicyAuthorization, assertRequestCompany, observeAttemptWorkerModels, parseRetainedOutputEnvelope, readThrough,
  type DispatchInventoryEntry, type MonitorRecall, type WorkerObservation, type WorkerObservationQuery, type WorkerObservationReport, type WorkerObservationSource } from '#engine/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { contextDispatchAuthorization } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { inspectConfiguredResources } from '#composition/core/resource-observation/index.js';
export const inspectWorkerLoginWaits = workerLoginWaits;
const denied = (error: unknown) => isAuthorizationRefusal(queryFailure(error).code, { include: PERSON_AUTHORIZATION_REFUSALS });
/** MON-CPU-FIX `walk` (the live monitor): `recall` keeps ledger/policy-derived reads of an unchanged source generation; one context and reader page a source up to `entries`. */
export async function inspectConfiguredWorkers(root: string, input: WorkerObservationQuery, options: ConfigLoadOptions = {}, walk?: { readonly recall: MonitorRecall; readonly entries: number; readonly activeOnly?: boolean; readonly attemptIds?: readonly string[]; readonly connected?: () => boolean; readonly current?: Awaited<ReturnType<typeof loadConfiguredScopeContext>> }): Promise<WorkerObservationReport> {
  try {
    const query = workerObservationQuerySchema.parse(input), recall = walk?.recall ?? readThrough, clock = new SystemTrustedClock();
    const context = (path: string) => walk?.current && resolve(path) === resolve(root) ? walk.current : recall(`context\0${query.scopeId}\0${resolve(path)}`, () => loadConfiguredScopeContext(path, query.scopeId, options, 'read')), c = await context(root);
    await new DispatchInventoryPolicyAuthorization({ async load() { return c.document; } }).authorize(query.scopeId, c.principal);
    const limit = query.limit ?? c.config.inspection.maxPageSize;
    if (limit > c.config.inspection.maxPageSize || (query.after && !query.source)) throw new WorkerObservationError('WORKER_OBSERVATION_INVALID');
    const definitions = [{ id: 'current', kind: 'next-project', path: resolve(root), scopeId: query.scopeId }, ...c.config.inspection.workers.sources]
      .filter(source => source.scopeId === query.scopeId && (!query.source || source.id === query.source));
    if (!definitions.length) throw new WorkerObservationError('WORKER_OBSERVATION_INVALID');
    const sources: WorkerObservationSource[] = []; let remaining = walk?.entries ?? limit;
    for (const source of definitions) {
      if (!remaining) { sources.push({ ...source, status: 'not-sampled', workers: [], nextAfter: null, truncated: true }); continue; }
      try {
        if (source.kind === 'legacy-tasks') {
          const page = await inspectLegacyWorkers(source.path, c.config.inspection.workers, remaining, query.after);
          sources.push({ ...source, status: 'available', ...page }); remaining -= page.workers.length; continue;
        }
        // Ledger part (recalled while the generation holds): inventory pages, read-output decisions and dispatch records. A failed record read is not kept.
        const ledger = await recall(JSON.stringify(['workers', source.id, query, remaining, walk?.activeOnly ?? false, walk?.attemptIds]), async () => {
          // H34 S3: the target resolved the scope for its own company; this request's company must be that company.
          const target = await context(source.path); assertRequestCompany(target.config.company.id, c.config.company.id);
          const reader = await openSqliteInventoryReader(await inspectProductFile(target.layout, 'ledger', ['-wal', '-shm', '-journal']), { busyTimeoutMs: target.config.storage.sqlite.busyTimeoutMs });
          try {
            const selection = walk?.attemptIds && { attemptIds: walk.attemptIds, window: walk.entries };
            const inventory = new DispatchInventoryApplication({ listDispatches: query => reader.listDispatches(query, selection) }, verifiedPrincipal(target.principal), new DispatchInventoryPolicyAuthorization({ async load() { return target.document; } }), target.config.inspection.maxPageSize);
            const entries: DispatchInventoryEntry[] = [], authorization = contextDispatchAuthorization(target, target.document); let after = query.after, failed = false;
            do {
              if (walk?.connected && after) await yieldRead();
              if (walk?.connected && !walk.connected()) throw new WorkerObservationError('WORKER_OBSERVATION_UNAVAILABLE');
              const page = await inventory.inspect({ schemaVersion: 1, scopeId: query.scopeId, after, limit: Math.min(remaining - entries.length, walk?.activeOnly ? limit : target.config.inspection.maxPageSize) }); entries.push(...page.entries); after = page.nextAfter; }
            while (after && entries.length < remaining);
            // A Run summary needs no live evidence from closed dispatches. Keep the inventory cursor
            // and window over all entries, including skipped history.
            const sampled = walk?.activeOnly ? entries.filter(entry => !entry.terminal) : entries;
            return { target, nextAfter: after, entries: await mapBounded(sampled, HOST_LIMITS_REGISTRY.observationConcurrency, async (entry, index) => {
              if (walk?.connected && index >= limit && index % limit < HOST_LIMITS_REGISTRY.observationConcurrency) await yieldRead();
              if (walk?.connected && !walk.connected()) throw new WorkerObservationError('WORKER_OBSERVATION_UNAVAILABLE');
              const refused = await authorization.authorizeIdentity('read-output', entry.identity, target.principal).then(() => null, (error: unknown) => denied(error) ? 'output-denied' : 'observation-unavailable');
              const receipt = refused || !entry.terminal ? null : await reader.loadAttemptResourceReceipt(entry.identity).catch(() => { failed = true; return null; });
              return { entry, refused, receipt, record: refused || (query.open && entry.terminal) ? null : await reader.loadBoundDispatch(entry.identity).catch(() => { failed = true; return null; }) }; }), failed };
          } finally { reader.close(); }
        }, value => !value.failed);
        // Live part (every call): resource traces, process activity, sidecars; worker models are recalled per attempt and live usage summary.
        const { target, entries } = ledger, views = await inspectConfiguredResources(target.config, target.layout, entries.map(value => value.entry.identity)); let opened: ReturnType<typeof openSqliteInventoryReader> | undefined;
        const artifacts = FileArtifactStore.reader(() => inspectProductDirectory(target.layout, 'artifacts'), target.config.artifacts.maxBytes);
        const reader = () => opened ??= inspectProductFile(target.layout, 'ledger', ['-wal', '-shm', '-journal']).then(path => openSqliteInventoryReader(path, { busyTimeoutMs: target.config.storage.sqlite.busyTimeoutMs }));
        const workers = await mapBounded(entries, HOST_LIMITS_REGISTRY.observationConcurrency, async ({ entry, refused, record, receipt }, index): Promise<WorkerObservation> => {
          if (walk?.connected && !walk.connected()) throw new WorkerObservationError('WORKER_OBSERVATION_UNAVAILABLE');
          const basic: WorkerObservation = { taskId: entry.identity.taskId, identity: entry.identity, authority: 'next-ledger',
            provider: 'unknown', workspace: null, process: 'unknown', handle: entry.terminal?.handle ?? null,
            stopReason: deriveWorkerStopReason(entry.terminal?.failureCode, entry.terminal?.interruptCause, entry.launch === 'prevented-before-launch'),
            terminal: entry.terminal, outputRecorded: entry.outputRecorded, patchRecorded: false, files: null, diagnostics: [] };
          if (refused) return { ...basic, diagnostics: [...(query.open && entry.terminal ? ['info:ledger-only'] : []), refused] };
          const view = views[index]!;
          const resources = receipt ? { ...view, approximate: true as const, receipt } : view;
          if (query.open && entry.terminal) return { ...basic, resources, diagnostics: ['info:ledger-only'] };
          try {
            if (!record) throw new WorkerObservationError('WORKER_OBSERVATION_UNAVAILABLE');
            const activity = await inspectRecordedTaskActivity(record.profile, record.request).catch(() => ({ state: 'unknown' as const, handle: null }));
            const activityDiagnostic = 'diagnostic' in activity ? activity.diagnostic : undefined;
            // Only the native supervisor writes this stderr marker; other runtimes retain worker-authored stderr.
            const retainedDiagnostics = record.output && record.terminal?.exitCode === 1 && (activity.state === 'unknown' || activityDiagnostic)
              && isNativeCliWorkerSupervisorProfile(record.profile)
              ? await artifacts.read(entry.identity.scopeId, record.output).then(bytes => {
                const output = parseRetainedOutputEnvelope(bytes, entry.identity);
                return output.completeness === 'unavailable' ? [] : nativeWorkerReservationDiagnostics(output);
              }).catch(() => []) : [];
            // Monitor selects Attempt content after this inventory walk.
            let absent = false; const files = await readWorkerSidecars(dirname(record.request.workspace), 'worker', c.config.inspection.workers, clock.sample().wallMs, entry.identity, walk === undefined)
              .catch((error: { code?: unknown }) => { absent = error?.code === 'ENOENT'; return null; }), released = absent && !!record.patch && activity.state === 'missing';
            const evidence = await recall(JSON.stringify(['models', entry.identity, files?.usage ?? null]), async () => observeAttemptWorkerModels(await reader(),
              artifacts, entry.identity, files?.usage ?? null), value => value.usageEvidence !== 'unavailable'), model = evidence.model;
            return { ...basic, resources, ...(model ? { model } : {}), provider: files?.provider ?? 'unknown', workspace: record.request.workspace, process: activity.state, handle: activity.handle ?? basic.handle,
              patchRecorded: !!record.patch, dispatch: { containerId: record.containerId ?? null }, files, usageEvidence: evidence.usageEvidence, ...(evidence.usage ? { usage: evidence.usage } : {}), ...(released ? { custody: 'released' as const } : {}), diagnostics: [
                ...(activity.state === 'unknown' ? ['process-unavailable'] : []),
                ...(files?.refusalAuditLoss ? [files.refusalAuditLoss] : []),
                ...(evidence.usageEvidence === 'unavailable' ? ['model-unavailable'] : []), ...(files ? files.log.diagnostics : [released ? 'custody-released' : 'activity-unavailable']),
                ...(retainedDiagnostics.length ? retainedDiagnostics : activityDiagnostic ? [activityDiagnostic] : [])] };
          } catch { return { ...basic, diagnostics: ['observation-unavailable'] }; }
        }).finally(() => opened?.then(value => value.close(), () => undefined));
        remaining -= workers.length;
        sources.push({ ...source, status: 'available', ...workerLoginNotices(target.config, query.scopeId), workers, nextAfter: ledger.nextAfter, truncated: ledger.nextAfter !== null });
      } catch (error) { sources.push({ ...source, status: denied(error) ? 'denied' : 'unavailable', workers: [], nextAfter: null, truncated: false }); }
    }
    return Object.freeze({ schemaVersion: 1, observedAt: clock.sample().wallMs, scopeId: query.scopeId, sources, control: 'observe-only' });
  } catch (error) { throw queryFailure(error); }
}
