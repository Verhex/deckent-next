import { loginWaiting, waitForLogin } from './login-wait.js';
import type { DatabaseSync } from 'node:sqlite';
import { loginOccupancy, loginTaskWaits, workerBinding, workerLogin, nativeCliLoginCapacity } from '#adapters/core/native-cli-registry/index.js';
import type { ModelInvocationProfile, RunSnapshot } from '#domain/index.js';
import { bindCapacityResource, findCapacityResource, readCapacityOccupancy, readRunResourceCapacity as readLedgerRunResourceCapacity } from '#adapters/core/sqlite-ledger/index.js';
import { hasCapacityRoom, ModelInvocationStoreError, verifyModelInvocationReceipt } from '#engine/index.js';
const invocationLogin = (profile: ModelInvocationProfile) => nativeCliLoginCapacity(profile)?.binding ?? null;
/** Every claimed receipt is verified; an unbound legacy receipt of another login cannot occupy a resource and observation never creates its metadata. */
function claimedLogin(row: Readonly<Record<string, unknown>>) {
  const receipt = verifyModelInvocationReceipt(JSON.parse(String(row.record)));
  if (receipt.claim.scopeId !== row.scope_id || receipt.claim.invocationId !== row.invocation_id || receipt.outcome !== null) throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
  return invocationLogin(receipt.profile);
}
export function invocationResourceKey(db: DatabaseSync, profile: ModelInvocationProfile): string | null {
  const binding = invocationLogin(profile);
  return binding ? findCapacityResource(db, binding)?.resourceKey ?? null : null;
}
const reconnect = (): never => { throw new ModelInvocationStoreError('NATIVE_AGENT_RECONNECT_REQUIRED'); };
export function invocationCapacityResource(db: DatabaseSync, profile: ModelInvocationProfile) {
  const binding = invocationLogin(profile);
  return binding ? findCapacityResource(db, binding) ?? reconnect() : null;
}
export const readCapacityResourceOccupancy = (db: DatabaseSync, resourceKey: string) => readCapacityOccupancy(db, resourceKey, claimedLogin);
type LoginProfile = Parameters<typeof nativeCliLoginCapacity>[0];
/** The one first-use rule (a chat claim and the worker template's witnessed apply): the login's capacity resource, else its registry slots bound
 * now, only while its login dir is this process's own real directory; otherwise a reconnect. Resource metadata only: never consent, source
 * authority or credentials. The caller's write (claim transaction or witnessed apply) owns it. Null: the profile holds no login capacity. */
export function ensureLoginCapacityResource(db: DatabaseSync, profile: LoginProfile) {
  const login = nativeCliLoginCapacity(profile);
  if (!login) return null;
  const found = findCapacityResource(db, login.binding);
  if (found) return found;
  const slots = login.firstUseSlots() ?? reconnect();
  return bindCapacityResource(db, login.binding, { executionSlots: slots, inFlightSlots: slots });
}
/** Read-only: whether that rule would bind the login's resource now (a preview never writes it). */
export const loginCapacityFirstUse = (profile: LoginProfile): boolean => nativeCliLoginCapacity(profile)?.firstUseSlots() != null;
export async function waitForResource(db: DatabaseSync, profile: ModelInvocationProfile, request: string, signal?: AbortSignal, notify?: Parameters<typeof waitForLogin>[5]) {
  const login = nativeCliLoginCapacity(profile);
  if (!login) return;
  const resource = findCapacityResource(db, login.binding);
  if (!resource) return;
  const policy = workerLogin({ ...login.definition, family: profile.protocol.family, resourceKey: resource.resourceKey, ledger: db.location()! });
  if (policy?.state !== 'ready') return;
  return waitForLogin(db, policy.path, request, () => {
    const local = readCapacityResourceOccupancy(db, resource.resourceKey);
    const remote = loginOccupancy(policy.path, resource.resourceKey);
    const extra = remote.execution + Number(remote.exclusive || remote.pending);
    return { execution: local.execution + extra, inFlight: local.inFlight + extra };
  }, signal, notify);
}
export function assertInvocationResourceCapacity(db: DatabaseSync, profile: ModelInvocationProfile) {
  const resource = ensureLoginCapacityResource(db, profile);
  if (!resource) return;
  const login = nativeCliLoginCapacity(profile);
  const policy = login && workerLogin({ ...login.definition, family: profile.protocol.family, resourceKey: resource.resourceKey, ledger: db.location()! });
  const occupancy = readCapacityResourceOccupancy(db, resource.resourceKey);
  if (policy?.state === 'ready' ? occupancy.execution !== 0 : !hasCapacityRoom(resource.capacity, occupancy)) throw new ModelInvocationStoreError('MODEL_INVOCATION_CAPACITY_EXHAUSTED');
}
export const resourceTaskWaits = (run: RunSnapshot) => loginTaskWaits(run.execution.tasks);
export const readRunResourceCapacity = (db: DatabaseSync, run: RunSnapshot) => {
  const workers = new Map<string, NonNullable<ReturnType<typeof workerBinding>>>();
  for (const task of run.execution.tasks) {
    const binding = workerBinding(task.profile);
    if (binding) workers.set(binding.resourceKey, binding);
  }
  return readLedgerRunResourceCapacity(db, run, claimedLogin, (key, modelHeld, held) => {
    const binding = workers.get(key);
    if (!binding) return undefined;
    const policy = workerLogin({ ...binding.definition, resourceKey: key, family: binding.protocolFamily, ledger: db.location()! });
    if (!policy) return undefined;
    if (modelHeld || policy.state !== 'ready') return 0;
    const remote = loginOccupancy(policy.path, key);
    const free = remote.exclusive ? 0 : Math.max(0, policy.limit - remote.execution);
    return remote.pending || loginWaiting(policy.path) ? Math.min(held, free) : free;
  });
};
