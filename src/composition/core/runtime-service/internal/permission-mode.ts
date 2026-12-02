import { AuditError, PolicyError } from '#domain/index.js';
import { inspectPermissionMode, provesPermissionModeNarrowing, PermissionModeApplication, PermissionModeError, RuntimeServiceProtocolError, runtimeServiceResultCapacity,
  type RuntimeServiceRequest } from '#engine/index.js';
import { PolicyFileError, type LocalPeerIdentity } from '#adapters/index.js';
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
      && (identity as { readonly pendingWrite?: true }).pendingWrite !== true && (identity as { readonly pendingUpgrade?: unknown }).pendingUpgrade !== true;
    return settled(context.identity.installation) && settled(context.identity.project) && provesPermissionModeNarrowing(context.document, context.principal, input);
  } catch { return false; }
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
      const context = await loadConfiguredPeerScopeContext(projectRoot, scopeId, options, peer, 'write');
      // A producer of audit evidence, like the approval request: the integrity key is created on first use, except for a marked terminal, which creates
      // nothing on first use: without an existing key its request is the witness refusal (a concurrent change can still refuse it at the revision check).
      result = await withScopeAudit(context, audit => { const clock = new SystemTrustedClock();
        return new PermissionModeApplication(contextPolicySource(context),
          event => { audit.record(event); }, () => clock.sample().wallMs).set(context.principal, request.input, narrowOnly); }, !narrowOnly)
        .catch((error: unknown) => { throw narrowOnly && isCodedError(error, 'INTEGRITY_KEY_UNAVAILABLE') ? witnessRefusal() : error; });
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
