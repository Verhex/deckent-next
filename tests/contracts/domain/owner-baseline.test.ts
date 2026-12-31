import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { aiAuthorityFloor, firstRunPolicyTemplate, mcpPrincipalRef, planOwnerBaseline, resolvePolicyBindings, evaluatePolicy, type OwnerBaselineCell } from '#domain/index.js';
import { ownerBaselineCells, mcpCapabilityRegistry } from '#engine/index.js';

const person = { issuer: 'host', subject: 'alice' };
const template = () => firstRunPolicyTemplate({ scopeId: 's', principal: person, readToolNames: ['read_file'], scratchToolNames: ['scratch_write'],
  scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['write_file'], writeOperationId: 'workspace.file.write', shellOperationId: 'host.shell.run',
  proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
it('plans only missing person cells, excludes AI floors, preserves custom rules, batches operations and never grants MCP authority administration', () => {
  const files = template();
  const candidates = ownerBaselineCells(mcpCapabilityRegistry.list(), [
    { operation: { id: 'erp.order.post', version: 1 }, surface: 'tool', schemaVersion: 1, approval: 'policy', targetKind: 'order', effectClass: 'write', precondition: 'none', compensation: null, inputMaxBytes: 4096 },
    { operation: { id: 'policy.administer', version: 1 }, surface: 'authority', schemaVersion: 1, approval: 'required', targetKind: 'authority', effectClass: 'write', precondition: 'none', compensation: null, inputMaxBytes: 4096 },
  ] as never);
  const input = { person, explicit: false, scopeId: 's', families: ['mcp-delegable', 'decision-steps'], candidates, peopleLimit: 10, digest };
  const planned = planOwnerBaseline(files.policy, files.bindings, input);
  expect(planned.status).toBe('plan'); expect(planned.added.length).toBeGreaterThan(0);
  expect(planned.added.some(rule => rule.resource.kind === 'run-decision')).toBe(true);
  expect(planned.added.find(rule => rule.resource.kind === 'operation')?.resource.ids).toEqual(['erp.order.post']);
  for (const cell of planned.cells) for (const action of cell.actions) expect(aiAuthorityFloor({ ...mcpPrincipalRef(person), assurance: 'workload-verified' }, { kind: cell.kind, id: 'fixture' }, action)).toBe(false);
  // 246a: the release after the person's cancel is authorised against attempt.reconcile and attempt.release; the person holds both, the MCP actor
  // neither, so an MCP or AI cancel only cancels and the slot stays held (no new permission was added for this).
  const resolved = resolvePolicyBindings(files.policy, files.bindings), ask = (principal: Record<string, unknown>, action: string) => evaluatePolicy(resolved,
    { principal: { id: 'p', scopeIds: ['s'], ...principal } as never, scopeId: 's', action, resource: { kind: 'attempt', id: 'attempt' } }).decision;
  for (const action of ['reconcile', 'release']) {
    expect(ask({ ...person, assurance: 'os-user' }, action)).toBe('allow');
    expect(ask({ ...mcpPrincipalRef(person), assurance: 'workload-verified' }, action)).not.toBe('allow');
  }
  // Neither the first-run template nor the founder baseline gives `declare`, not even on the operation they let this person run.
  const operate = (action: string) => evaluatePolicy(resolvePolicyBindings(planned.policy, files.bindings), { principal: { id: 'p', scopeIds: ['s'], ...person, assurance: 'os-user' } as never, scopeId: 's', action, resource: { kind: 'operation', id: 'erp.order.post' } });
  expect(operate('execute').decision).toBe('allow'); expect(operate('declare')).toMatchObject({ decision: 'deny', reason: 'NO_GRANT' });
  // The command the refusal names gives exactly that: declare on the registered ordinary operations, to this person, in this scope.
  const named = planOwnerBaseline(planned.policy, files.bindings, { ...input, families: ['operation-declare'] });
  expect(named.added.map(rule => [rule.actions, rule.scopes, rule.principals, rule.resource])).toEqual([[['declare'], ['s'], [person], { kind: 'operation', ids: ['erp.order.post'] }]]);
  const verdict = (policy: unknown, action: string) => evaluatePolicy(resolvePolicyBindings(policy, files.bindings), { principal: { id: 'p', scopeIds: ['s'], ...person, assurance: 'os-user' } as never, scopeId: 's', action, resource: { kind: 'operation', id: 'erp.order.post' } }).decision;
  expect(verdict(named.policy, 'declare')).toBe('allow');
  const wildcard = { ...files.policy, grants: [{ id: 'all', effect: 'allow', principals: [person], scopes: 'all', actions: 'all', resource: { kind: 'operation', ids: 'all' } }] };
  expect(verdict(wildcard, 'execute')).toBe('allow'); expect(verdict(wildcard, 'declare')).toBe('deny');
  // A person who already holds "every action" still lacks this one, so the same command adds it instead of calling it present.
  const wide = { ...files.policy, grants: [...files.policy.grants, ...wildcard.grants] };
  const completed = planOwnerBaseline(wide, files.bindings, { ...input, explicit: true, families: ['operation-declare'] });
  expect(completed).toMatchObject({ status: 'plan', cells: [{ before: 'deny', after: 'allow' }] }); expect(verdict(completed.policy, 'declare')).toBe('allow');
  expect(planOwnerBaseline(completed.policy, files.bindings, { ...input, explicit: true, families: ['operation-declare'] })).toMatchObject({ status: 'current', added: [] });
  // A company that asks before every operation keeps asking: the person gains the right to declare under that rule; a refusal still refuses.
  const rule = (id: string, effect: string, actions: unknown) => ({ id, effect, principals: 'all', scopes: 'all', actions, resource: { kind: 'operation', ids: 'all' } });
  const under = (extra: unknown, families: string[]) => planOwnerBaseline({ ...wide, grants: [...wide.grants, extra] }, files.bindings, { ...input, explicit: true, families });
  const asked = under(rule('ask', 'require-approval', 'all'), ['operation-declare']);
  expect(asked).toMatchObject({ status: 'plan', cells: [{ before: 'deny', after: 'require-approval' }] }); expect(verdict(asked.policy, 'declare')).toBe('require-approval');
  for (const no of [rule('no', 'deny', 'all'), rule('no', 'deny', ['declare'])]) expect(under(no, ['operation-declare'])).toMatchObject({ status: 'refused', reason: 'policy-refused' });
  const stop = { ...files.policy, grants: [...files.policy.grants, rule('ask', 'require-approval', ['execute', 'inspect'])] };
  expect(planOwnerBaseline(stop, files.bindings, { ...input, explicit: true })).toMatchObject({ status: 'refused', reason: 'policy-refused' });
  expect(planned.added.some(rule => ['agent-tool', 'agent-tool-call', 'mcp-server'].includes(rule.resource.kind))).toBe(false);
  expect(planOwnerBaseline(planned.policy, files.bindings, input)).toMatchObject({ status: 'current', added: [] });
  const custom = { id: 'custom', effect: 'allow', principals: [person], scopes: ['s'], actions: ['inspect'], resource: { kind: 'run', ids: 'all' } };
  const policy = { ...(planned.policy as object), grants: [...(planned.policy as { grants: unknown[] }).grants, custom] };
  const removed = planOwnerBaseline(policy, files.bindings, { ...input, families: [] });
  expect((removed.policy as { grants: unknown[] }).grants).toEqual([...files.policy.grants, custom]);
  expect(planOwnerBaseline(files.policy, files.bindings, { ...input, person: mcpPrincipalRef(person) })).toMatchObject({ status: 'unavailable' });
  // Full delegated grants still cannot open authority ids: the id-sensitive evaluator floor runs before policy.
  const delegated = resolvePolicyBindings({ ...files.policy, grants: [{ id: 'full', effect: 'allow', principals: [mcpPrincipalRef(person)], scopes: 'all', actions: 'all', resource: { kind: 'operation', ids: 'all' } }] }, files.bindings);
  expect(evaluatePolicy(delegated, { principal: { id: 'ai', ...mcpPrincipalRef(person), assurance: 'workload-verified', scopeIds: ['s'] }, scopeId: 's', action: 'compensate', resource: { kind: 'operation', id: 'policy.administer' } })).toMatchObject({ decision: 'deny', reason: 'AI_NON_DELEGABLE' });
  const many: OwnerBaselineCell[] = Array.from({ length: 40 }, (_, index) => ({ family: 'mcp-delegable', kind: 'operation', actions: ['execute'], ids: [`erp.${index}`], scope: 'selected' }));
  expect(planOwnerBaseline(files.policy, files.bindings, { ...input, families: ['mcp-delegable'], candidates: many })).toMatchObject({ remaining: 8, added: expect.any(Array) });
});
it('E-05: hub-read/hub-trust write only the person\'s exact scope cells (not MCP-filtered); an AI never holds a source change; publish/yank/revoke stay out', () => {
  const files = template(), candidates = ownerBaselineCells(mcpCapabilityRegistry.list(), []);
  const input = { person, explicit: false, scopeId: 's', families: ['hub-read', 'hub-trust'], candidates, peopleLimit: 10, digest };
  const planned = planOwnerBaseline(files.policy, files.bindings, input);
  expect(planned.status).toBe('plan');
  expect(planned.added.map(rule => [rule.resource.kind, rule.actions, rule.resource.ids, rule.scopes, rule.principals])).toEqual([
    ['hub', ['inspect', 'search', 'export'], ['s'], ['s'], [person]],
    ['hub', ['sources.add', 'sources.remove', 'refresh', 'install', 'update', 'uninstall'], ['s'], ['s'], [person]]]);
  expect(planOwnerBaseline(planned.policy, files.bindings, input)).toMatchObject({ status: 'current' });
  const after = resolvePolicyBindings(planned.policy, files.bindings), ask = (principal: Record<string, unknown>, action: string) =>
    evaluatePolicy(after, { principal: { id: 'p', scopeIds: ['s'], ...principal } as never, scopeId: 's', action, resource: { kind: 'hub', id: 's' } }).decision;
  expect(ask({ ...person, assurance: 'os-user' }, 'sources.add')).toBe('allow');
  expect(ask({ ...person, assurance: 'os-user' }, 'publish')).toBe('deny');
  // Even an explicit full hub grant to the MCP actor cannot pin or drop a source: the floor runs before policy.
  const mcp = mcpPrincipalRef(person), delegated = resolvePolicyBindings({ ...files.policy, grants: [{ id: 'mcp-hub', effect: 'allow', principals: [mcp], scopes: 'all', actions: 'all', resource: { kind: 'hub', ids: 'all' } }] }, files.bindings);
  for (const action of ['sources.add', 'sources.remove']) expect(evaluatePolicy(delegated, { principal: { id: 'ai', ...mcp, assurance: 'workload-verified', scopeIds: ['s'] }, scopeId: 's', action, resource: { kind: 'hub', id: 's' } }).decision).toBe('deny');
  expect(planOwnerBaseline(files.policy, files.bindings, { ...input, person: mcp })).toMatchObject({ status: 'unavailable' });
});
