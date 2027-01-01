import { expect, it } from 'vitest';
import { evaluatePolicy } from '#domain/index.js';
import { DispatchPolicyAuthorization, DispatchInventoryPolicyAuthorization } from '#engine/index.js';
const principal = { id: 'user', issuer: 'installation', subject: 'uid:1000', assurance: 'os-user' as const, scopeIds: ['s'] };
const match = { id: 'grant', actions: ['execute'], scopes: ['s'], principals: [{ issuer: 'installation', subject: 'uid:1000' }], resource: { kind: 'attempt', ids: ['a'] } };
const policy = { schemaVersion: 1, revision: 'r1', grants: [{ ...match, effect: 'allow' }], restrictions: [] };
const query = { principal, scopeId: 's', action: 'execute', resource: { kind: 'attempt', id: 'a' } };
const request = { protocolVersion: 1 as const, identity: { runId: 'r', taskId: 't', attemptId: 'a', scopeId: 's', generation: 1, layoutRevision: 'l' }, workspace: '/workspace', argv: ['tool'] };
it('requires exact principal, scope, action and resource without role/persona aliases', () => {
  expect(evaluatePolicy(policy, query).decision).toBe('allow');
  for (const changed of [{ ...query, action: 'release' }, { ...query, resource: { kind: 'attempt', id: 'b' } },
    { ...query, principal: { ...principal, subject: 'senior-developer' } }, { ...query, scopeId: 'foreign' }]) {
    expect(evaluatePolicy(policy, changed).decision).toBe('deny');
  }
  expect(evaluatePolicy({ ...policy, grants: [] }, query).reason).toBe('NO_GRANT');
});
it('makes explicit deny and restrictive overlays stronger than grants regardless of rule order', () => {
  const deny = { ...match, id: 'deny', effect: 'deny' };
  for (const grants of [[policy.grants[0], deny], [deny, policy.grants[0]]]) expect(evaluatePolicy({ ...policy, grants }, query).reason).toBe('DENIED');
  expect(evaluatePolicy({ ...policy, restrictions: [{ ...match, id: 'restriction' }] }, query).reason).toBe('DENIED');
  expect(() => evaluatePolicy({ ...policy, restrictions: [{ ...match, effect: 'allow' }] }, query)).toThrow('POLICY_INVALID');
  expect(() => evaluatePolicy({ ...policy, grants: [...policy.grants, ...policy.grants] }, query)).toThrow('POLICY_INVALID');
});
it('reloads trusted policy on every admission and sanitizes invalid or unavailable policy', async () => {
  let current: unknown = policy; const gate = new DispatchPolicyAuthorization({ async load() { return current; } });
  await expect(gate.authorize('execute', request, principal)).resolves.toBeUndefined();
  current = { ...policy, revision: 'revoked', grants: [] };
  await expect(gate.authorize('execute', request, principal)).rejects.toThrow('POLICY_DENIED');
  current = { secret: 'not-an-authority' }; await expect(gate.authorize('execute', request, principal)).rejects.toThrow('POLICY_UNAVAILABLE');
  const unavailable = new DispatchPolicyAuthorization({ async load() { throw new Error('private-credential'); } });
  await expect(unavailable.authorize('execute', request, principal)).rejects.toThrow('POLICY_UNAVAILABLE');
});
it('returns a typed refusal, never a grant, for a require-approval decision (C12 Q8: no catalog broker here yet)', async () => {
  const gate = new DispatchPolicyAuthorization({ async load() { return { ...policy, grants: [{ ...match, effect: 'require-approval' }] }; } });
  await expect(gate.authorize('execute', request, principal)).rejects.toMatchObject({ code: 'POLICY_APPROVAL_UNSUPPORTED' });
  const inventoryGate = new DispatchInventoryPolicyAuthorization({ async load() { return { schemaVersion: 1, revision: 'r1',
    restrictions: [], grants: [{ id: 'scope-grant', effect: 'require-approval', actions: ['inspect'], scopes: ['s'], principals: [{ issuer: 'installation', subject: 'uid:1000' }], resource: { kind: 'scope', ids: ['s'] } }] }; } });
  await expect(inventoryGate.authorize('s', principal)).rejects.toMatchObject({ code: 'POLICY_APPROVAL_UNSUPPORTED' });
});
it('grants operation/declare only by a rule that names it; every wildcard still tightens it', () => {
  const rule = (effect: string, actions: unknown, extra: Record<string, unknown> = {}) => ({ ...match, id: `${effect}-${String(actions)}`, effect, actions, resource: { kind: 'operation', ids: 'all' }, ...extra });
  const ask = (grants: readonly unknown[], action = 'declare', restrictions: readonly unknown[] = []) =>
    evaluatePolicy({ ...policy, grants, restrictions } as never, { ...query, action, resource: { kind: 'operation', id: 'invoice.post' } });
  // Rules written before `declare` existed: the wildcard keeps what it gave and does not gain this action, for everyone or by scope.
  for (const old of [rule('allow', 'all'), rule('allow', 'all', { principals: 'all', scopes: 'all' }), rule('allow', ['execute', 'compensate', 'inspect']), rule('require-approval', 'all')])
    expect(ask([old])).toMatchObject({ decision: 'deny', reason: 'NO_GRANT' });
  expect(ask([rule('allow', 'all')], 'execute').decision).toBe('allow'); expect(ask([rule('require-approval', 'all')], 'execute').decision).toBe('require-approval');
  const named = rule('allow', ['declare']);
  expect(ask([named])).toMatchObject({ decision: 'allow', ruleId: named.id });
  expect(ask([rule('require-approval', ['declare'])]).decision).toBe('require-approval');
  expect(ask([named, rule('require-approval', 'all')]).decision).toBe('require-approval');
  expect(ask([named, rule('deny', 'all')]).reason).toBe('DENIED');
  const restriction = { ...match, id: 'restriction', actions: 'all', resource: { kind: 'operation', ids: 'all' } }; expect(ask([named], 'declare', [restriction]).reason).toBe('DENIED');
  expect(ask([rule('allow', ['declare'], { scopes: ['other'] }), rule('allow', 'all')]).reason).toBe('NO_GRANT');
});
