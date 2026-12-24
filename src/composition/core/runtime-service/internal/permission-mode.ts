import { AuditError, PolicyError, type AuditEvent } from '#domain/index.js';
import { AuditApplication, inspectPermissionMode, provesPermissionModeNarrowing, PermissionModeApplication, PermissionModeError, RuntimeServiceProtocolError, runtimeServiceResultCapacity,
  type RuntimeServiceRequest } from '#engine/index.js';
import { openLocalIntegrityAuthority, openSqliteAuditStore, PolicyFileError, type LocalPeerIdentity } from '#adapters/index.js';
import { DeckentError, ErrorRegistry, isCodedError, SystemTrustedClock, type ConfigLoadOptions } from '#platform/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { loadConfiguredPeerScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';

/**
 * v15 permission-mode operations (T-L4 slice 4c): the socket peer reads and sets its own mode. The read answers from the request's
 * policy + bindings snapshot (scope admission `read`); the write goes through the one application that owns the change, with the
 * layout policy source as its conditional bindings store and the Core audit port as its evidence. The surface never touches a file.
 */
/** Whether the move narrows the caller's current mode on a read-only context (no identity, key or lock is created) and the write would create no
 * identity either (both exist, no binding write or upgrade pending); an unreadable context is no proof. */
async function provesNarrowing(projectRoot: string, scopeId: string, input: unknown, peer: LocalPeerIdentity, options: ConfigLoadOptions): Promise<boolean> {
  try {
    const context = await loadConfiguredPeerScopeContext(projectRoot, scopeId, options, peer, 'read');
    const settled = (identity: { readonly status: string }) => identity.status === 'available'
      && (identity as { readonly pendingWrite?: true }).pendingWrite !== true && (identity as { readonly pendingUpgrade?: unknown }).pendingUpgrade !== true
      && (identity as { readonly pendingDevice?: true }).pendingDevice !== true;
    return settled(context.identity.installation) && settled(context.identity.project) && provesPermissionModeNarrowing(context.document, context.principal, input);
  } catch { return false; }
}
/** The marked path's audit: an existing key records as usual (a refusal is audited when possible); without one, nothing is created until
 * `beforeRecord`, which the application calls under the authority lock after its last check. */
async function withDeferredKeyAudit<T>(context: Awaited<ReturnType<typeof loadConfiguredPeerScopeContext>>,
  work: (record: (event: AuditEvent) => void, beforeRecord: () => Promise<void>) => Promise<T>): Promise<T> {
  const store = await openSqliteAuditStore(await context.path(), context.config.storage.sqlite, 'forbid'), key = (create: boolean) =>
    openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile, create).then(integrity => new AuditApplication(store, integrity));
  try {
    let audit = await key(false).catch(() => null);
    return await work(event => { if (!audit) throw new AuditError('AUDIT_UNAVAILABLE'); audit.record(event); }, async () => { audit ??= await key(true); });
  } finally { store.close(); }
}
const witnessRefusal = () => ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: 'setPermissionMode' } });
export async function executeConfiguredRuntimePermissionModeOperation(projectRoot: string, request: RuntimeServiceRequest, peer: LocalPeerIdentity,
  responseMaxBytes: number, options: ConfigLoadOptions, narrowOnly = false): Promise<unknown> {
  if (!request.delivery) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  const capacity = runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery.maxResultBytes);
  let result: unknown;
  try {
    // The protocol already validated the input shape; the application parses it again before deciding.
    const scopeId = (request.input as { readonly scopeId: string }).scopeId;
    if (request.operation === 'inspectPermissionMode') {
      const context = await loadConfiguredPeerScopeContext(projectRoot, scopeId, options, peer, 'read');
      result = inspectPermissionMode(context.document, context.principal, request.input);
    } else if (request.operation === 'setPermissionMode') {
      // A marked terminal may only narrow its own mode. It is proved read-only first, so a refusal starts no write: no identity, integrity key,
      // authority lock or audit record. The application checks the direction again atomically with the revision.
      if (narrowOnly && !await provesNarrowing(projectRoot, scopeId, request.input, peer, options)) throw witnessRefusal();
      // A marked terminal's write context creates, binds or upgrades no identity: a missing one (deleted since the proof) is the witness refusal.
      const context = await loadConfiguredPeerScopeContext(projectRoot, scopeId, options, peer, 'write', narrowOnly ? 'require' : 'create').catch((error: unknown) => {
        throw narrowOnly && (isCodedError(error, 'INSTALLATION_IDENTITY_UNAVAILABLE') || isCodedError(error, 'PROJECT_IDENTITY_UNAVAILABLE')) ? witnessRefusal() : error; });
      const clock = new SystemTrustedClock();
      const set = (record: (event: AuditEvent) => void, beforeRecord?: () => Promise<void>) => new PermissionModeApplication(contextPolicySource(context), record,
        () => clock.sample().wallMs, beforeRecord).set(context.principal, request.input, narrowOnly);
      // A producer of audit evidence, like the approval request: the integrity key is created on first use. A marked terminal's first use creates the
      // key only after every check has passed, right before its accepted switch is recorded, so a refused request leaves no key.
      result = narrowOnly ? await withDeferredKeyAudit(context, set) : await withScopeAudit(context, audit => set(event => { audit.record(event); }));
    } else throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  } catch (error) {
    if (error instanceof PermissionModeError && error.code === 'PERMISSION_MODE_DENIED') throw ErrorRegistry.createError(error.code, { params: { mode: error.mode ?? '' } });
    if (error instanceof PermissionModeError || error instanceof AuditError) throw ErrorRegistry.createError(error.code);
    // The authority write lock is held (another writer): the person's next step is to retry, so the lock's holder travels as parameters.
    if (error instanceof DeckentError && error.code === 'CONFIG_WRITE_LOCKED') throw ErrorRegistry.createError('PERMISSION_MODE_LOCKED', error.params ? { params: error.params } : {});
    // An unreadable, unsafe or inconsistent authority file refuses the change like every other policy consumer (nothing written).
    if (error instanceof PolicyFileError || error instanceof PolicyError) throw ErrorRegistry.createError('POLICY_UNAVAILABLE');
    throw queryFailure(error);
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > capacity) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT');
  return result;
}
