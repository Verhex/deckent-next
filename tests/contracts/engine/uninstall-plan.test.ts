import { expect, it } from 'vitest';
import { createUninstallPlan, assertUninstallPlanCurrent, uninstallBlockerError, uninstallPlanDrift, uninstallRegistry, uninstallOperationDescriptors, type UninstallInventory, type UninstallResource } from '#engine/core/uninstall/index.js';
const resource = (resourceId: string, contribution: string, locator: string, extra: Partial<UninstallResource> = {}): UninstallResource => ({
  resourceId, contribution, locator, version: 'v1', owner: 'installation', ownership: 'exclusive', ownershipEvidence: 'a'.repeat(64),
  present: true, protected: false, capability: true, backup: 'covered', ...extra,
});
const idle = { running: [], parked: [], approvals: [], deliveries: [], uncertain: [], complete: true };
const stopped = { running: false, unit: null, unitDisable: 'none' as const, command: null };
const query = (tier: 'keep-data' | 'keep-work' | 'all', extra: { force?: boolean; disableUnit?: boolean } = {}) => ({ schemaVersion: 2, tier, force: false, disableUnit: false, ...extra });
const inventory: UninstallInventory = { installation: { id: 'installation', root: '/fixture/data' },
  scopeSummary: ['company-b', 'company-a'], layoutRevision: 'l1', policyRevision: 'p1', inventoryRevision: 'i1',
  resources: [resource('scratch', 'scratch', '/fixture/data/scratch'), resource('ledger', 'durable', '/fixture/relocated/ledger.db'),
    resource('shared', 'worker-image', 'sha256:foreign', { ownership: 'shared' }),
    resource('session', 'durable', '/fixture/data/session', { backup: 'protected-session' }),
    resource('realm', 'bwrap-realm', '/fixture/data/realm', { ownership: 'unknown' })],
  protectedPaths: ['/fixture/protected'], deletionRoots: ['/fixture/data', '/fixture/relocated'], backupDestination: '/fixture/recovery/set',
  packageRemoval: { command: null, shared: true }, blockers: [], dataBlockers: [], work: idle, service: stopped, managedScopes: [],
};

it('pins one keep/purge inventory for every preview consumer and protects relocated, shared and renewable-session resources', () => {
  const before = JSON.stringify(inventory);
  for (const tier of ['keep-data', 'all'] as const) {
    const plan = createUninstallPlan(query(tier), inventory), purge = tier === 'all';
    const json = JSON.parse(JSON.stringify(plan));
    expect(json.planDigest).toBe(plan.planDigest); expect(plan.canApply).toBe(false); expect(plan.purge).toBe(purge);
    expect(plan.items.map(item => [item.resourceId, item.action])).toEqual([
      ['ledger', purge ? 'remove' : 'keep'], ['realm', 'keep'], ['scratch', 'remove'], ['session', 'keep'], ['shared', 'keep'],
    ]);
    if (purge) expect(plan.blockers).toContain('session:protected-session');
    expect(createUninstallPlan(query(tier), { ...inventory, resources: [...inventory.resources].reverse() })).toEqual(plan);
    expect(() => assertUninstallPlanCurrent(plan, createUninstallPlan(query(tier), { ...inventory, policyRevision: 'p2' })))
      .toThrow(expect.objectContaining({ code: 'UNINSTALL_PLAN_CHANGED' }));
  }
  expect(JSON.stringify(inventory)).toBe(before);
  for (const operation of uninstallOperationDescriptors()) expect(operation).toMatchObject({ surface: 'authority', approval: 'required', effectClass: 'irreversible', precondition: 'record-version' });
  const unresolvedService = createUninstallPlan(query('keep-data'), { ...inventory,
    resources: [resource('service', 'service', 'fixture.service', { ownership: 'unknown' }), resource('scratch', 'scratch', '/fixture/data/scratch')] });
  expect(unresolvedService.items.find(item => item.resourceId === 'scratch')).toMatchObject({ action: 'blocked', reason: 'dependency-unresolved' });
  const overlap = createUninstallPlan(query('keep-data'), { ...inventory,
    resources: [resource('cache', 'scratch', '/fixture/data/cache'), resource('audit', 'durable', '/fixture/data/cache/audit')] });
  expect(overlap.items.find(item => item.resourceId === 'cache')).toMatchObject({ action: 'blocked', reason: 'retained-overlap' });
  const unsafe = createUninstallPlan(query('all'), { ...inventory, backupDestination: '/fixture/relocated/backup' });
  expect(unsafe.blockers).toContain('backup-destination');
  expect(() => uninstallRegistry([{ id: 'scratch', owner: 'extension', kind: 'path', targetKind: 'extension-resource', removeFrom: 'keep-data', operation: 'extension.remove', after: [] }])).toThrow();
  expect(() => uninstallRegistry([{ id: 'extension.resource', owner: 'extension', kind: 'path', targetKind: 'extension-resource', removeFrom: 'all', operation: 'extension.remove', after: ['extension.resource'] }])).toThrow();
});

it('checks work and the service before any card: nothing to do asks nothing, a running service is a stop step, force never closes unknown results', () => {
  // Owner 2026-10-27: nothing removed or stopped is no confirmation; a running service alone is an action (stop), never "work active".
  const empty = { ...inventory, resources: [resource('scratch', 'scratch', '/fixture/data/scratch', { present: false })] };
  expect(createUninstallPlan(query('keep-data'), empty)).toMatchObject({ nothingToRemove: true, blockers: [] });
  expect(createUninstallPlan(query('keep-data'), { ...empty, service: { ...stopped, running: true } })).toMatchObject({ nothingToRemove: false, blockers: [], steps: { stopService: true } });
  // A unit that restarts the service needs its own consent (K4); without it the plan stops before the card with the command.
  const unit = { running: true, unit: 'deckent-fixture.service', unitDisable: 'eligible' as const, command: 'systemctl --user disable --now deckent-fixture.service' };
  expect(createUninstallPlan(query('keep-data'), { ...empty, service: unit }).blockers).toEqual(['service-managed']);
  expect(createUninstallPlan(query('keep-data', { disableUnit: true }), { ...empty, service: unit })).toMatchObject({ blockers: [], steps: { disableUnit: true } });
  expect(createUninstallPlan(query('keep-data', { disableUnit: true }), { ...empty, service: { ...unit, unitDisable: 'command-only' } }).blockers).toEqual(['service-managed']);
  const effect = { kind: 'effect' as const, scopeId: 'company-a', id: 'erp-invoice', target: 'erp/invoice-1' };
  const busy = { ...inventory, resources: inventory.resources.slice(0, 2), work: { ...idle, running: [{ scopeId: 'company-a', id: 'run-1', revision: 3 }], approvals: [{ scopeId: 'company-a', id: 'approval-1', revision: 0 }], uncertain: [effect] } };
  expect(createUninstallPlan(query('keep-data'), busy).blockers).toEqual(['work-active']);
  expect(createUninstallPlan(query('all'), busy).blockers).toEqual(expect.arrayContaining(['work-active', 'work-pending', 'uncertain-effects']));
  const forced = createUninstallPlan(query('all', { force: true }), busy);
  expect(forced.blockers).toEqual([]); expect(forced.steps).toMatchObject({ cancelRuns: [{ id: 'run-1' }], rejectApprovals: [{ id: 'approval-1' }] });
  // K3: under company control an unknown result keeps data deletion closed, force included; keeping data stays open.
  expect(createUninstallPlan(query('all', { force: true }), { ...busy, managedScopes: ['company-a'] }).blockers).toEqual(['uncertain-managed']);
  expect(createUninstallPlan(query('keep-data', { force: true }), { ...busy, managedScopes: ['company-a'] }).blockers).toEqual([]);
  expect(createUninstallPlan(query('keep-data'), { ...inventory, work: { ...idle, complete: false } }).blockers).toEqual(['work-unverified']);
  // E(D0): after force only work the confirmation named may remain unknown; a new unknown result or work still running is drift.
  const after = (work: Partial<typeof idle>) => createUninstallPlan(query('all', { force: true }), { ...busy, work: { ...idle, ...work } });
  expect(uninstallPlanDrift(forced, after({ uncertain: [effect] }))).toEqual([]);
  expect(uninstallPlanDrift(forced, after({ uncertain: [effect, { ...effect, id: 'erp-credit-note' }] }))).toEqual(['uncertain:effect:erp-credit-note']);
  expect(uninstallPlanDrift(forced, after({ running: [{ scopeId: 'company-a', id: 'run-1', revision: 4 }] }))).toEqual(['running:run-1']);
  expect(forced.tiers).toMatchObject({ 'keep-data': { removes: 1, blocker: null }, all: { removes: 2 } });
});

it('binds D0 to every member, location, version and owner evidence; guards the recovery location on every tier; stops data tiers on a managed unknown', () => {
  const data = resource('conversation-data', 'conversation', '/fixture/data', { members: ['/fixture/data/history.jsonl'] }), base = { ...inventory, resources: [data, resource('scratch', 'scratch', '/fixture/data/scratch')] };
  const approved = createUninstallPlan(query('keep-work'), base);
  expect(approved.blockers).toEqual([]); expect(uninstallPlanDrift(approved, createUninstallPlan(query('keep-work'), base))).toEqual([]);
  // M1: a new member, another version or owner evidence, a new recovery location or an unknown item of another scope is never covered by D0.
  for (const changed of [{ ...data, members: [...data.members!, '/fixture/data/new-session.json'] }, { ...data, version: 'v2' }, { ...data, ownershipEvidence: 'b'.repeat(64) }])
    expect(uninstallPlanDrift(approved, createUninstallPlan(query('keep-work'), { ...base, resources: [changed, base.resources[1]!] }))).toContain('resources');
  // A kept item's version is no part of the consent (a stopping service writes the kept ledger); one that would now be removed still is.
  const ledger = resource('ledger', 'durable', '/fixture/data/ledger.db'), keeps = (item: UninstallResource, tier: 'keep-data' | 'all' = 'keep-data') => createUninstallPlan(query(tier), { ...base, resources: [item, base.resources[1]!] });
  expect(uninstallPlanDrift(keeps(ledger), keeps({ ...ledger, version: 'v2' }))).toEqual([]); expect(uninstallPlanDrift(keeps(ledger, 'all'), keeps({ ...ledger, version: 'v2' }, 'all'))).toContain('resources');
  expect(uninstallPlanDrift(approved, createUninstallPlan(query('keep-work'), { ...base, backupDestination: '/fixture/elsewhere/set' }))).toContain('backup-location');
  const effect = { kind: 'effect' as const, scopeId: 's', id: 'erp-1', target: 'erp/invoice-1' }, named = createUninstallPlan(query('all', { force: true }), { ...base, work: { ...idle, uncertain: [effect] } });
  expect(uninstallPlanDrift(named, createUninstallPlan(query('all', { force: true }), { ...base, work: { ...idle, uncertain: [{ ...effect, scopeId: 'other' }] } }))).toContain('uncertain:effect:erp-1');
  // M6: the recovery location inside a removed path, the project folder, or not canonical and private blocks even keep-data before any card.
  for (const unsafe of [{ backupDestination: '/fixture/data/scratch/recovery/set' }, { backupDestination: '/project/recovery/set', recoveryForbidden: ['/project'] }, { recoveryUnsafe: true }])
    expect(createUninstallPlan(query('keep-data'), { ...base, ...unsafe }).blockers).toContain('backup-destination');
  expect(createUninstallPlan(query('keep-data'), { ...base, resources: [], recoveryUnsafe: true }).blockers).toEqual([]); // nothing removed: nothing asked
  // R14: a plan that only stops the service and disables its unit writes custody and receipts there too: refused before any card.
  const k4 = { running: true, unit: 'deckent-fixture.service', unitDisable: 'eligible' as const, command: 'systemctl --user disable --now deckent-fixture.service' };
  expect(createUninstallPlan(query('keep-data', { disableUnit: true }), { ...base, resources: [], service: k4, recoveryUnsafe: true })).toMatchObject({ blockers: ['backup-destination'], steps: { disableUnit: true } });
  // M9: an unknown result in a managed scope stops keep-work's data deletion too (force included); keep-data keeps the data and may go on.
  const managed = { ...base, managedScopes: ['s'], work: { ...idle, uncertain: [effect] } };
  expect(createUninstallPlan(query('keep-work', { force: true }), managed).blockers).toContain('uncertain-managed');
  expect(createUninstallPlan(query('keep-work'), managed).blockers).toContain('uncertain-effects');
  expect(createUninstallPlan(query('keep-data'), managed).blockers).toEqual([]);
  // S5-e1 (S5-R1..R3): the first matching keep reason decides and nothing unproven is removed; a blocked or manual item is a purge blocker.
  const precedence: [Partial<UninstallResource>, string, string][] = [[{}, 'remove', 'owned'], [{ ownershipEvidence: null }, 'keep', 'ownership'],
    [{ owner: 'other-installation' }, 'keep', 'ownership'], [{ protected: true, ownership: 'unknown', present: null }, 'keep', 'protected'],
    [{ owner: 'other-installation', present: null }, 'keep', 'ownership'], [{ present: null, capability: false }, 'blocked', 'observation-unknown'],
    [{ capability: false, backup: 'missing' }, 'manual', 'unsupported'], [{ backup: 'missing' }, 'blocked', 'backup-coverage'], [{ keep: 'not-backed-up' }, 'keep', 'not-backed-up'],
    ...['relative/durable', '/', '/elsewhere/durable', '/fixture/data'].map(locator => [{ locator }, 'blocked', 'unsafe-path'] as [Partial<UninstallResource>, string, string])];
  for (const [change, action, reason] of precedence) {
    const plan = createUninstallPlan(query('all'), { ...base, resources: [resource('durable', 'durable', '/fixture/data/durable', change)] });
    expect([change, plan.items[0]!.action, plan.items[0]!.reason]).toEqual([change, action, reason]);
    if (action === 'blocked' || action === 'manual') expect(plan.blockers).toContain(`durable:${reason}`);
  }
  expect(createUninstallPlan(query('keep-data'), { ...base, resources: [resource('service', 'service', 'fixture.service', { ownership: 'unknown' })] }).items[0]).toMatchObject({ action: 'keep', reason: 'service-unresolved' });
  // The table decides: authority paths first, then the remaining registered blockers in precedence order.
  expect(uninstallBlockerError(createUninstallPlan(query('all'), { ...base, recoveryUnsafe: true, work: { ...idle, running: [{ scopeId: 's', id: 'run-1', revision: 1 }] } }))).toMatchObject({ code: 'UNINSTALL_RECOVERY_LOCATION' });
  // The whole order: an authority path first (before archive-limit), then alphabetical; a resource or policy blocker alone takes the fallback.
  const order = [['authority-relocated:/r', 'UNINSTALL_AUTHORITY_UNVERIFIED'], ['authority-unsafe:/u', 'UNINSTALL_AUTHORITY_UNVERIFIED'], ['archive-limit', 'UNINSTALL_BACKUP_COVERAGE'],
    ['backup-destination', 'UNINSTALL_RECOVERY_LOCATION'], ['delivery-queued', 'UNINSTALL_DELIVERY_QUEUED'], ['service-managed', 'UNINSTALL_SERVICE_RUNNING'],
    ['uncertain-effects', 'UNINSTALL_UNCERTAIN_EFFECTS'], ['uncertain-managed', 'UNINSTALL_UNCERTAIN_MANAGED'], ['work-active', 'UNINSTALL_WORK_ACTIVE'],
    ['work-pending', 'UNINSTALL_WORK_ACTIVE'], ['work-unverified', 'UNINSTALL_SCOPE_UNVERIFIED'], ['policy:POLICY_DENIED', 'UNINSTALL_OWNERSHIP'], ['durable:backup-coverage', 'UNINSTALL_OWNERSHIP']];
  const work = { ...idle, running: [{ scopeId: 's', id: 'run-1', revision: 1 }], deliveries: [{ scopeId: 'd', id: 'del-1', revision: 1 }], uncertain: [{ kind: 'effect' as const, scopeId: 'u', id: 'e-1', target: null }] };
  const refusal = (blockers: string[], purge = false) => uninstallBlockerError({ blockers: blockers.sort(), work, service: stopped, purge, installation: base.installation, backup: { destination: '/r/set' } });
  order.forEach(([, code], at) => expect([at, refusal(order.slice(at).map(([blocker]) => blocker!))?.code]).toEqual([at, code]));
  expect([refusal(['durable:backup-coverage'], true)?.code, refusal([])]).toEqual(['UNINSTALL_BACKUP_COVERAGE', null]);
  expect(refusal(['authority-unsafe:/u:v', 'work-active'])?.params).toEqual({ path: '/u:v' });
  const params = { runs: '1', approvals: '0', workspaces: '0', reason: 'manager-conditions-or-separate-consent', unit: '', command: '', path: '/fixture/data', recovery: '/r/set' };
  expect(refusal(['delivery-queued', 'work-active'])?.params).toEqual({ ...params, count: '1', list: 'del-1', owner: 'd' });
  expect(refusal(['work-active'], true)?.params).toEqual({ ...params, count: '1', list: 'effect e-1', owner: 'u' });
  const mixed = createUninstallPlan(query('all'), { ...base, dataBlockers: ['archive-limit', 'authority-unsafe:/u:v'] });
  expect(mixed.tiers.all.blocker).toBe('authority-unsafe:/u:v');
  expect(uninstallBlockerError(mixed)).toMatchObject({ code: 'UNINSTALL_AUTHORITY_UNVERIFIED', params: { path: '/u:v' } });
});
