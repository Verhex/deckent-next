import type { DatabaseSync } from 'node:sqlite';
import { nativeCliLoginCapacity } from '#adapters/core/native-cli-registry/index.js';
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
export function assertInvocationResourceCapacity(db: DatabaseSync, profile: ModelInvocationProfile) {
  const resource = ensureLoginCapacityResource(db, profile);
  if (!resource) return;
  if (!hasCapacityRoom(resource.capacity, readCapacityResourceOccupancy(db, resource.resourceKey))) throw new ModelInvocationStoreError('MODEL_INVOCATION_CAPACITY_EXHAUSTED');
}
export const readRunResourceCapacity = (db: DatabaseSync, run: RunSnapshot) => readLedgerRunResourceCapacity(db, run, claimedLogin);
