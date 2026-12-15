import { basename } from 'node:path';
import { ErrorRegistry, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS, type ConfigLoadOptions } from '#platform/index.js';
import { RUNTIME_SERVICE_EVENT_FRAME_EVENTS, RuntimeServiceProtocolError, runtimeServiceDescriptionInputSchema, runtimeServiceResultCapacity, SURFACE_SUBSCRIPTION_KINDS, SurfaceJournal,
  authorizeApproval, followSurfaceEventsInputSchema, followSurfaceSubscription, type RuntimeServiceRequest, type SurfaceSubscriptionKind } from '#engine/index.js';
import { openLedgerSurfaceTail, readLedgerSurfaceSnapshot, waitForLedger, type RuntimeServiceSurfaceChannel } from '#adapters/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { configuredAttachmentStore, loadConfiguredProjectIdentity, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { contextDispatchAuthorization } from '#composition/core/policy/index.js';
import { listConfiguredRuns } from '#composition/core/runs/index.js';
import { inspectWorkerLoginWaits, inspectConfiguredWorkers } from '#composition/core/worker-observation/index.js';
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
    if (await readable(() => loadConfiguredScopeContext(root, scopeId, options, 'read'))) projects.push({ projectId, root, scopeId, current: false, name: basename(root) }); else hidden++;
  }
  return bounded(request, responseMaxBytes, { schemaVersion: 1, projects, hidden });
}
export async function listPeerRuns(projectRoot: string, request: RuntimeServiceRequest, responseMaxBytes: number, options: ConfigLoadOptions,
  peer: { connection?: AbortSignal; isConnectionActive?: () => boolean }, contended: () => boolean) {
  const connected = () => !peer.connection?.aborted && (peer.isConnectionActive?.() ?? true);
  const result = await listConfiguredRuns(projectRoot, request.input, options, async (current, scopeId) => {
    const approvals = await readable(async () => { authorizeApproval(current.document, 'inspect', scopeId, scopeId, current.principal); });
    const report = await inspectConfiguredWorkers(projectRoot, { schemaVersion: 1, scopeId, source: 'current', after: null, open: true }, options,
      { entries: current.config.inspection.workers.maxEntries, current, connected, activeOnly: true, recall: (_key, compute) => compute() });
    const source = report.sources[0];
    if (source?.status === 'denied') throw ErrorRegistry.createError('POLICY_DENIED');
    const workerStatus = source?.status !== 'available' ? 'unavailable' : source.truncated || source.nextAfter !== null ? 'truncated' : 'complete';
    return { approvals, workerStatus, workers: source?.workers ?? [], waits: inspectWorkerLoginWaits };
  }, connected, contended);
  return bounded(request, responseMaxBytes, result);
}
/** v33 `inspectWorkers`: the worker/attempt snapshot the CLI reads, through the same authorized application (the socket peer is the principal). */
export async function inspectConfiguredPeerWorkers(projectRoot: string, request: RuntimeServiceRequest, responseMaxBytes: number, options: ConfigLoadOptions) {
  return bounded(request, responseMaxBytes, await inspectConfiguredWorkers(projectRoot, request.input as Parameters<typeof inspectConfiguredWorkers>[1], options));
}

/** v33 `followSurfaceEvents`: one journal per opened source (company, ledger as resolved for the caller now, scope), alive only while it has a
 * subscriber, and a share of the connection limit the configuration already sets: `maxConnections - maxConcurrentRequests`, so ordinary
 * requests always keep their capacity. A source that changes is a new journal; its last subscriber leaving closes the tail and drops the journal. */
export function createSurfaceSubscriptions(projectRoot: string, config: Config, options: ConfigLoadOptions, stop: AbortSignal) {
  type Source = { journal: SurfaceJournal; tail: ReturnType<typeof openLedgerSurfaceTail<SurfaceSubscriptionKind>>; ledger: string; subscribers: number;
    poll: Promise<void> | null; failed: AbortController; idle: AbortController; closed: boolean };
  const sources = new Map<string, Source>();
  const limit = config.service.maxConnections - config.service.maxConcurrentRequests; let active = 0;
  const close = (source: Source) => { if (!source.closed) { source.closed = true; source.tail.close(); } };
  const retire = (key: string, source: Source) => {
    if (sources.get(key) === source) sources.delete(key);
    source.idle.abort(); if (!source.poll) close(source);
  };
  stop.addEventListener('abort', () => { for (const [key, source] of sources) retire(key, source); }, { once: true });
  // Synchronous: concurrent first subscribers of one source share one journal.
  const open = (key: string, ledger: string, scopeId: string) => {
    if (stop.aborted) throw ErrorRegistry.createError('RUNTIME_SERVICE_STOPPING');
    const known = sources.get(key); if (known && !known.failed.signal.aborted) return known;
    const source: Source = { journal: new SurfaceJournal(config.inspection.workers.maxEntries), tail: openLedgerSurfaceTail(ledger, config.storage.sqlite, scopeId, SURFACE_SUBSCRIPTION_KINDS),
      ledger, subscribers: 0, poll: null, failed: new AbortController(), idle: new AbortController(), closed: false };
    sources.set(key, source); return source;
  };
  const pump = (source: Source) => {
    source.poll ??= (async () => {
      const signal = AbortSignal.any([stop, source.idle.signal]);
      try {
        while (!signal.aborted) {
          const rows = source.tail.read();
          if (rows.length) source.journal.append(rows); else await waitForLedger(source.ledger, config.inspection.workers.heartbeatMs, signal);
        }
      } catch (error) { source.failed.abort(error); } finally { source.poll = null; if (source.idle.signal.aborted || source.failed.signal.aborted) close(source); }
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
        const opened = await authorizeSurface(projectRoot, input.scopeId, options);
        if (!opened) return bounded(request, config.service.responseMaxBytes, { schemaVersion: 1, end: 'denied', position: null });
        const key = JSON.stringify([opened.company, opened.ledger, input.scopeId]), source = open(key, opened.ledger, input.scopeId);
        const signal = AbortSignal.any([stop, channel.signal, source.failed.signal]);
        source.subscribers++; pump(source);
        try {
          const result = await followSurfaceSubscription({ journal: source.journal, signal, frameEvents: RUNTIME_SERVICE_EVENT_FRAME_EVENTS, eventBytes: channel.eventBytes,
            heartbeatMs: config.inspection.workers.heartbeatMs,
            // Every later decision is bound to the source this subscription opened: another company or ledger is a denial, never a reuse.
            authorize: async () => { const fresh = await authorizeSurface(projectRoot, input.scopeId, options); return fresh && fresh.binding === opened.binding ? fresh : null; },
            snapshot: async kinds => readLedgerSurfaceSnapshot(source.ledger, config.storage.sqlite, input.scopeId, kinds, config.inspection.maxPageSize),
            emit: event => channel.emit(event),
            drained: () => drainedOrEnded(channel, signal) }, input.position);
          if (source.failed.signal.aborted && !stop.aborted) throw source.failed.signal.reason;
          return bounded(request, config.service.responseMaxBytes, result ?? { schemaVersion: 1, end: 'stopping', position: null });
        } finally { if (--source.subscribers === 0) retire(key, source); }
      } finally { active--; }
    },
  });
}
/** One waiter per call, removed when it settles: the channel drained (true), or the subscription ended (true unless the peer is gone). */
function drainedOrEnded(channel: RuntimeServiceSurfaceChannel, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve(!channel.signal.aborted);
  return new Promise<boolean>(resolve => {
    const ended = () => resolve(!channel.signal.aborted);
    signal.addEventListener('abort', ended, { once: true });
    void channel.drained().then(value => { signal.removeEventListener('abort', ended); resolve(value); });
  });
}
/** The fresh scope read decision of the request's principal (run/worker output, approvals), bound to company, ledger and principal. */
async function authorizeSurface(root: string, scopeId: string, options: ConfigLoadOptions) {
  try {
    const c = await loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, 'read'), auth = contextDispatchAuthorization(c, c.document);
    const output = await readable(() => auth.authorizeScopeReadOutput(scopeId, c.principal)), approval = await readable(async () => { authorizeApproval(c.document, 'inspect', scopeId, scopeId, c.principal); });
    if (!output && !approval) return null;
    const kinds: SurfaceSubscriptionKind[] = [...(output ? ['run', 'worker', 'delivery', 'operation'] as const : []), ...(approval ? ['approval'] as const : [])];
    const ledger = await c.path();
    return { binding: JSON.stringify([c.config.company.id, ledger, c.principal.issuer, c.principal.subject]), kinds, company: c.config.company.id, ledger };
  } catch { return null; }
}
