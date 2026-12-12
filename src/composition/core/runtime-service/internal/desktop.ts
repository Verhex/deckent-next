import { basename } from 'node:path';
import { ErrorRegistry, inspectProductFile, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS, type ConfigLoadOptions } from '#platform/index.js';
import { RUNTIME_SERVICE_EVENT_FRAME_EVENTS, RuntimeServiceProtocolError, runtimeServiceDescriptionInputSchema, runtimeServiceResultCapacity, SURFACE_SUBSCRIPTION_KINDS, SurfaceJournal,
  authorizeApproval, followSurfaceEventsInputSchema, followSurfaceSubscription, type RuntimeServiceRequest, type SurfaceSubscriptionKind } from '#engine/index.js';
import { openLedgerSurfaceTail, readLedgerSurfaceSnapshot, waitForLedger, type RuntimeServiceSurfaceChannel } from '#adapters/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { configuredAttachmentStore, loadConfiguredProjectIdentity, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { contextDispatchAuthorization } from '#composition/core/policy/index.js';
import { inspectConfiguredWorkers } from '#composition/core/worker-observation/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';

type Config = Awaited<ReturnType<typeof loadComposedConfig>>;
const bounded = (request: RuntimeServiceRequest, responseMaxBytes: number, result: unknown) => {
  if (!request.delivery) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery.maxResultBytes)) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT');
  return result;
};
const readable = (check: () => Promise<unknown>) => check().then(() => true, (error: unknown) => {
  if (isAuthorizationRefusal(queryFailure(error).code, { include: PERSON_AUTHORIZATION_REFUSALS })) return false; throw error; });

/** v33 `listProjects`: this installation's project and its active attached projects whose scope the caller may read; others are only counted. */
export async function listConfiguredProjects(projectRoot: string, request: RuntimeServiceRequest, responseMaxBytes: number, options: ConfigLoadOptions) {
  runtimeServiceDescriptionInputSchema.parse(request.input);
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false }), identity = await loadConfiguredProjectIdentity(projectRoot, options);
  const registration = await configuredAttachmentStore(config, options).registration();
  const own = (config['terminal'] as { scopeId?: string } | undefined)?.scopeId ?? config.service.identity?.scopeId;
  // This service's own project is always listed (its scope is the terminal's configured default, null when none is set); an attached
  // project only when the caller may read its scope.
  const projects: { projectId: string | null; root: string; scopeId: string | null; current: boolean; name: string }[] = [
    { projectId: identity.status === 'available' ? identity.value.projectId : null, root: config.projectRoot, scopeId: own ?? null, current: true, name: basename(config.projectRoot) }];
  let hidden = 0;
  for (const entry of registration?.entries ?? []) {
    if (entry.state !== 'active' || entry.attachment.location.canonicalRoot === config.projectRoot) continue;
    const { projectId, scopeId, location: { canonicalRoot: root } } = entry.attachment;
    if (await readable(() => loadConfiguredScopeContext(projectRoot, scopeId, options, 'read'))) projects.push({ projectId, root, scopeId, current: false, name: basename(root) }); else hidden++;
  }
  return bounded(request, responseMaxBytes, { schemaVersion: 1, projects, hidden });
}
/** v33 `inspectWorkers`: the worker/attempt snapshot the CLI reads, through the same authorized application (the socket peer is the principal). */
export async function inspectConfiguredPeerWorkers(projectRoot: string, request: RuntimeServiceRequest, responseMaxBytes: number, options: ConfigLoadOptions) {
  return bounded(request, responseMaxBytes, await inspectConfiguredWorkers(projectRoot, request.input as Parameters<typeof inspectConfiguredWorkers>[1], options));
}

/** v33 `followSurfaceEvents`: one journal per scope for this instance (its ledger tail polls only while someone subscribes), and a share of the
 * connection limit the configuration already sets: `maxConnections - maxConcurrentRequests`, so ordinary requests always keep their capacity. */
export function createSurfaceSubscriptions(projectRoot: string, config: Config, options: ConfigLoadOptions, stop: AbortSignal) {
  const journals = new Map<string, { journal: SurfaceJournal; tail: ReturnType<typeof openLedgerSurfaceTail<SurfaceSubscriptionKind>>; ledger: string; subscribers: number;
    poll: Promise<void> | null; failed: AbortController }>();
  const limit = config.service.maxConnections - config.service.maxConcurrentRequests; let active = 0;
  stop.addEventListener('abort', () => { for (const entry of journals.values()) entry.tail.close(); journals.clear(); }, { once: true });
  let ledgerPath: Promise<string> | undefined;
  const open = async (scopeId: string) => {
    const ledger = await (ledgerPath ??= inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']).catch((error: unknown) => { ledgerPath = undefined; throw error; }));
    // Synchronous from here: concurrent first subscribers of a scope share one journal.
    if (stop.aborted) throw ErrorRegistry.createError('RUNTIME_SERVICE_STOPPING');
    const known = journals.get(scopeId); if (known && !known.failed.signal.aborted) return known;
    const entry = { journal: new SurfaceJournal(config.inspection.workers.maxEntries), tail: openLedgerSurfaceTail(ledger, config.storage.sqlite, scopeId, SURFACE_SUBSCRIPTION_KINDS),
      ledger, subscribers: 0, poll: null as Promise<void> | null, failed: new AbortController() };
    journals.set(scopeId, entry); return entry;
  };
  const pump = (entry: NonNullable<ReturnType<typeof journals.get>>) => {
    entry.poll ??= (async () => {
      try {
        while (entry.subscribers > 0 && !stop.aborted) {
          const rows = entry.tail.read();
          if (rows.length) entry.journal.append(rows); else await waitForLedger(entry.ledger, config.inspection.workers.heartbeatMs, stop);
        }
      } catch (error) { entry.tail.close(); entry.failed.abort(error); } finally { entry.poll = null; }
    })();
  };
  return Object.freeze({
    async follow(request: RuntimeServiceRequest, channel: RuntimeServiceSurfaceChannel | undefined) {
      if (!channel || !request.delivery) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
      if (stop.aborted) throw ErrorRegistry.createError('RUNTIME_SERVICE_STOPPING');
      if (active >= limit) throw ErrorRegistry.createError('RUNTIME_SERVICE_SUBSCRIPTIONS_FULL', { params: { limit: Math.max(0, limit) } });
      const input = followSurfaceEventsInputSchema.parse(request.input); active++;
      try {
        // No ledger handle, journal or publication read for a caller that may not read this scope (the in-process follower's order).
        if (!await authorizeSurface(projectRoot, input.scopeId, options)) return bounded(request, config.service.responseMaxBytes, { schemaVersion: 1, end: 'denied', position: null });
        const entry = await open(input.scopeId), signal = AbortSignal.any([stop, channel.signal, entry.failed.signal]);
        entry.subscribers++; pump(entry);
        try {
          const ended = new Promise<boolean>(resolve => { signal.addEventListener('abort', () => resolve(!channel.signal.aborted), { once: true }); });
          const result = await followSurfaceSubscription({ journal: entry.journal, signal, frameEvents: RUNTIME_SERVICE_EVENT_FRAME_EVENTS, eventBytes: channel.eventBytes, heartbeatMs: config.inspection.workers.heartbeatMs,
            authorize: () => authorizeSurface(projectRoot, input.scopeId, options),
            snapshot: async kinds => readLedgerSurfaceSnapshot(entry.ledger, config.storage.sqlite, input.scopeId, kinds, config.inspection.maxPageSize),
            emit: event => channel.emit(event), drained: () => Promise.race([channel.drained(), ended]) }, input.position);
          if (entry.failed.signal.aborted && !stop.aborted) throw entry.failed.signal.reason;
          return bounded(request, config.service.responseMaxBytes, result ?? { schemaVersion: 1, end: 'stopping', position: null });
        } finally { entry.subscribers--; }
      } finally { active--; }
    },
  });
}
/** The fresh scope read decision of the request's principal (run/worker output, approvals), bound to company, ledger and principal. */
async function authorizeSurface(root: string, scopeId: string, options: ConfigLoadOptions) {
  try {
    const c = await loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, 'read'), auth = contextDispatchAuthorization(c, c.document);
    const output = await readable(() => auth.authorizeScopeReadOutput(scopeId, c.principal)), approval = await readable(async () => { authorizeApproval(c.document, 'inspect', scopeId, scopeId, c.principal); });
    if (!output && !approval) return null;
    const kinds: SurfaceSubscriptionKind[] = [...(output ? ['run', 'worker', 'delivery', 'operation'] as const : []), ...(approval ? ['approval'] as const : [])];
    return { binding: JSON.stringify([c.config.company.id, await c.path(), c.principal.issuer, c.principal.subject]), kinds };
  } catch { return null; }
}
