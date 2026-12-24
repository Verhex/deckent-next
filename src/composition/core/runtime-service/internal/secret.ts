import { AuditError, PolicyError, type AuditEvent } from '#domain/index.js';
import { assertAuthorityWitness, policySecretChangeAuthorization, policySecretStoreSwitchAuthorization, RuntimeServiceProtocolError, runtimeServiceResultCapacity,
  secretDeleteCommandSchema, secretSetCommandSchema, secretStoreSwitchCommandSchema, SecretStoreAdministration, SecretStoreSwitch, type RuntimeServiceRequest, type SecretSetCommand, type SecretStoreSwitchCommand } from '#engine/index.js';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, ENCRYPTED_FILE_SECRET_STORE_ID, isRegisteredSecretStore, localPrincipalChannel, localPrincipalPeer, openConfiguredSecretStore, openRegisteredSecretStore,
  PolicyFileError, type LocalPeerIdentity } from '#adapters/index.js';
import { globalConfigOptions, ErrorRegistry, isCodedError, SystemTrustedClock, secretHostEnvironment, type ConfigLoadOptions } from '#platform/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { BACKUP_SCHEDULE_SECRET } from '#composition/core/backup/index.js';
import { heldByRequiredBackup, loadConfiguredPeerScopeContext, loadScopeContextHeldByBackup, personWitness, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { createConfiguredRuntimeClient } from './client.js';

/** v18 secret changes (SECRET-WRITE, option A, S3): the socket peer's change is decided on the `secret` cell of this installation's policy and
 * sealed as `secret-change` in the same installation's ledger before the store is written (MCP user-trust precedent). The value goes from the
 * request to the store only; no answer, error or record carries it. The answer is known before the change (scope, name, action, backend;
 * `removed` null for a set, at most `false` for a delete), so a delivery budget it cannot fit is `RUNTIME_SERVICE_RESPONSE_LIMIT` before the
 * decision, any audit record or the store is touched (Astra 2185 R6) — a delivery refusal like the read-only backend's, not an authority one. */
export async function executeConfiguredRuntimeSecretOperation(projectRoot: string, request: RuntimeServiceRequest, peer: LocalPeerIdentity,
  responseMaxBytes: number, options: ConfigLoadOptions): Promise<unknown> {
  if (!request.delivery) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  const capacity = runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery.maxResultBytes);
  if (request.operation === 'switchSecretStore') return switchStore(projectRoot, request, peer, capacity, options);
  const set = request.operation === 'setSecret' ? secretSetCommandSchema.parse(request.input) : null, command = set ?? secretDeleteCommandSchema.parse(request.input);
  let result: unknown;
  try {
    const context = await loadConfiguredPeerScopeContext(projectRoot, command.scopeId, options, peer, 'write');
    const env = options.env ?? process.env, platform = options.platform ?? process.platform, secrets = openConfiguredSecretStore(context.config, env, platform, command.scopeId);
    const answer = (removed: boolean | null) => ({ schemaVersion: 1, scopeId: command.scopeId, name: command.name, action: set ? 'set' : 'delete',
      backend: secrets.descriptor.id, removed });
    if (Buffer.byteLength(JSON.stringify(answer(set ? null : false)), 'utf8') > capacity) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT');
    result = await withScopeAudit(context, async audit => {
      const administration = secretAdministration(context, secrets, event => { audit.record(event); }, options);
      const change = { principal: { issuer: context.principal.issuer, subject: context.principal.subject }, scopeId: command.scopeId, name: command.name };
      return answer(set ? (await administration.set(change, set.value), null) : await administration.delete(change));
    });
  } catch (error) { throw secretFailure(error); }
  return result;
}
const secretFailure = (error: unknown) => error instanceof RuntimeServiceProtocolError ? error : error instanceof AuditError ? ErrorRegistry.createError(error.code)
  : error instanceof PolicyFileError || error instanceof PolicyError ? ErrorRegistry.createError('POLICY_UNAVAILABLE') : queryFailure(error);

/** v24 SECRET-STORE-SWITCH: the socket peer moves every secret into another registered store under the `secret`/`switch` cell of this
 * installation's policy, audited as `secret-store-switch` in the same ledger before anything moves. The answer carries store ids and counts
 * only; its bound is checked before the decision (the largest answer: both ids at their bound and a full count). */
async function switchStore(projectRoot: string, request: RuntimeServiceRequest, peer: LocalPeerIdentity, capacity: number, options: ConfigLoadOptions): Promise<unknown> {
  const command = secretStoreSwitchCommandSchema.parse(request.input);
  const widest = { schemaVersion: 1, scopeId: command.scopeId, status: 'switched', from: 'x'.repeat(128), to: command.to, entries: Number.MAX_SAFE_INTEGER, downgrade: false, cleaned: false };
  if (Buffer.byteLength(JSON.stringify(widest), 'utf8') > capacity) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT');
  try {
    options = await globalConfigOptions(options);
    const context = await loadConfiguredPeerScopeContext(projectRoot, command.scopeId, options, peer, 'write');
    return await withScopeAudit(context, audit => moveStore(projectRoot, context, command, event => { audit.record(event); }, options));
  } catch (error) { throw secretFailure(error); }
}
type StoreContext = Pick<Awaited<ReturnType<typeof loadConfiguredPeerScopeContext>>, 'config' | 'document' | 'principal'>;
type Record = (event: AuditEvent) => void | Promise<void>;
function secretAdministration(context: StoreContext, secrets: ReturnType<typeof openConfiguredSecretStore>, record: Record, options: ConfigLoadOptions) {
  const clock = new SystemTrustedClock();
  return new SecretStoreAdministration(secrets, policySecretChangeAuthorization(context.document, context.principal), record, () => clock.sample().wallMs,
    createInstallationSecretCustody(options.env ?? process.env, options.platform ?? process.platform));
}
function moveStore(projectRoot: string, context: StoreContext, command: SecretStoreSwitchCommand, record: Record, options: ConfigLoadOptions) {
  const clock = new SystemTrustedClock(), env = options.env ?? process.env, platform = options.platform ?? process.platform;
  return new SecretStoreSwitch({ has: isRegisteredSecretStore, open: id => openRegisteredSecretStore(id, secretHostEnvironment(env, projectRoot, command.scopeId), platform),
    selection: createInstallationSecretStoreSelection(env, platform), authorize: policySecretStoreSwitchAuthorization(context.document, context.principal),
    audit: record, now: () => clock.sample().wallMs, custody: createInstallationSecretCustody(env, platform),
    environmentReferences: target => missingEnvironmentReferenceNames(projectRoot, options, target) })
    .switch({ principal: { issuer: context.principal.issuer, subject: context.principal.subject }, scopeId: command.scopeId, to: command.to,
      confirmDowngrade: command.confirmDowngrade, confirmEnvMissing: command.confirmEnvMissing ?? false });
}
/** The service makes every secret change. Only a required pre-upgrade backup without its passphrase leaves no service to ask: the same decision,
 * record-first rule and custody then run in the person's own process, for the backup's passphrase and the move to the encrypted store only. */
const heldChange = async (projectRoot: string, operation: 'setSecret' | 'switchSecretStore', scopeId: string, options: ConfigLoadOptions) => {
  const held = await loadScopeContextHeldByBackup(projectRoot, scopeId, options);
  if (held) await assertAuthorityWitness(operation, localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), personWitness(projectRoot, options));
  return held;
};
/** Before a store is picked or a key is asked: the service that makes the change writes to the caller's global folder. While a required backup holds the
 * ledger back no service runs, and the change is made in the caller's own process on that folder. */
export async function checkConfiguredGlobalFolder(projectRoot: string, options: ConfigLoadOptions = {}) {
  try { await createConfiguredRuntimeClient(projectRoot, options).checkGlobalFolder(); }
  catch (error) { if (!isCodedError(error, 'LOCAL_RUNTIME_UNAVAILABLE') || !await heldByRequiredBackup(projectRoot, options)) throw error; }
}
/** Before the value is asked: a change the service makes needs a running one; a held passphrase needs the encrypted store. */
export async function admitConfiguredSecretSet(projectRoot: string, scopeId: string, name: string, options: ConfigLoadOptions = {}) {
  const held = name === BACKUP_SCHEDULE_SECRET ? await heldChange(projectRoot, 'setSecret', scopeId, options) : null;
  if (held) heldStore(held, scopeId, options); else await createConfiguredRuntimeClient(projectRoot, options).describeService();
}
function heldStore({ context }: NonNullable<Awaited<ReturnType<typeof heldChange>>>, scopeId: string, options: ConfigLoadOptions) {
  const secrets = openConfiguredSecretStore(context.config, options.env ?? process.env, options.platform, scopeId);
  // Another store has no signed record that could keep the audit event until the upgrade.
  if (secrets.descriptor.id !== ENCRYPTED_FILE_SECRET_STORE_ID) throw ErrorRegistry.createError('BACKUP_SCHEDULE_SECRET_REQUIRED', { params: { scope: scopeId, target: ENCRYPTED_FILE_SECRET_STORE_ID } });
  return secrets;
}
export async function setConfiguredSecret(projectRoot: string, input: SecretSetCommand, options: ConfigLoadOptions = {}) {
  const held = input.name === BACKUP_SCHEDULE_SECRET ? await heldChange(projectRoot, 'setSecret', input.scopeId, options) : null;
  if (!held) return createConfiguredRuntimeClient(projectRoot, options).setSecret(input);
  try {
    const { scopeId, name, value } = secretSetCommandSchema.parse(input), { context } = held;
    const secrets = heldStore(held, scopeId, options), backend = secrets.descriptor.id;
    await secretAdministration(context, secrets, held.record, options).set({ principal: { issuer: context.principal.issuer, subject: context.principal.subject }, scopeId, name }, value);
    return { schemaVersion: 1 as const, scopeId, name, action: 'set' as const, backend, removed: null };
  } catch (error) { throw secretFailure(error); }
}
export async function switchConfiguredSecretStore(projectRoot: string, input: SecretStoreSwitchCommand, options: ConfigLoadOptions = {}) {
  const held = input.to === ENCRYPTED_FILE_SECRET_STORE_ID ? await heldChange(projectRoot, 'switchSecretStore', input.scopeId, options) : null;
  if (!held) return createConfiguredRuntimeClient(projectRoot, options).switchSecretStore(input);
  try { return await moveStore(projectRoot, held.context, secretStoreSwitchCommandSchema.parse(input), held.record, options); } catch (error) { throw secretFailure(error); }
}
