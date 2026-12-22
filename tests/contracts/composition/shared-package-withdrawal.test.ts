import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createConfigFileDocuments } from '#adapters/index.js';
import { composeCore } from '#composition/core/root/index.js';
import { NATIVE_CODING_TEMPLATE_ADAPTER_ID, type AuditEvent, type AuditRecord } from '#domain/index.js';
import { ConfigApplication, type AuditApplication } from '#engine/index.js';
import { changePackageAllowance, packageIntentId } from '#engine/core/worker-packages/index.js';
import { packageConsentDigest } from '#engine/core/config/index.js';
import { WORKER_PACKAGE_ALLOWANCE_KEY, WORKER_PACKAGE_CONSENT } from '#platform/index.js';

type Ports = Parameters<typeof changePackageAllowance>[0];
type PackageContext = Awaited<ReturnType<Ports['loadScope']>>;
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  composeCore();
  const root = await mkdtemp(join(tmpdir(), 'shared-package-')); roots.push(root);
  const dir = join(root, '.deckent'), file = join(dir, 'config.json');
  await mkdir(dir);
  const documents = createConfigFileDocuments(root, { env: { DECKENT_GLOBAL_HOME: dir } });
  const profile = { id: 'native', version: 1 }, scopeId = 'scope', kind = 'coding';
  const person = { issuer: 'host', subject: 'owner' };
  const rule = (id: string, actions: string[], ids: string[] | 'all') =>
    ({ id, actions, effect: 'allow', scopes: 'all', principals: [person], resource: { kind: id, ids } });
  const grants = [rule('operation', ['execute'], ['policy.administer']), rule('approval', ['inspect', 'decide'], 'all')];
  const context = { principal: { ...person, id: 'owner', assurance: 'os-user', scopeIds: [scopeId] }, installationId: 'installation', projectId: 'project',
    document: { schemaVersion: 1, revision: 'v1', grants, restrictions: [] },
    config: { company: { id: 'company' }, execution: {}, admission: { registry: { schemaVersion: 1, revision: 'v1', kinds: [{ kind, profile }],
      profiles: [{ ...profile, adapter: { id: NATIVE_CODING_TEMPLATE_ADAPTER_ID, version: 3 }, parameters: { dependencyLayout: 'node-npm' } }],
      evaluators: [{ id: 'test', version: 1, implementation: { id: 'test', version: 1 } }] } } } } as unknown as PackageContext;
  const records: AuditRecord[] = [], lockedRecords: AuditEvent[] = [];
  let locked = false;
  const audit = { listKind: () => records.filter(r => r.event.subject.kind === 'authority-decision'),
    load: (_scope: string, id: string) => records.find(r => r.event.eventId === id) ?? null,
    record(event: AuditEvent) {
      if (locked) lockedRecords.push(event);
      const record = { event, sequence: records.length + 1 } as AuditRecord; records.push(record); return record; } } as unknown as AuditApplication;
  const target = { project: root, workTarget: root, platform: process.platform, layout: 'node-npm' as const };
  const ports = { platform: target.platform, witness: async () => {}, loadScope: async () => context,
    resolveTarget: async () => target, selectedTarget: () => null, targetIdentity: async () => ({ isDirectory: true, device: '1', inode: '2' }),
    async lockPolicy(_: unknown, work: () => Promise<unknown>) {
      await readFile(file + '.write-lock/owner.json');
      locked = true;
      try { return await work(); } finally { locked = false; }
    },
    policySource: () => ({ load: async () => context.document }),
    lockPartition: (_: unknown, _id: string, work: () => unknown) => work(), withAudit: (_: unknown, work: (a: AuditApplication) => unknown) => work(audit),
    configDocuments: () => documents, snapshotConfig: () => documents.snapshot('project') } as unknown as Ports;
  const partition = packageConsentDigest('worker-package-partition:1', { installationId: 'installation', companyId: 'company', scope: scopeId,
    projectId: 'project', project: root, workTarget: { path: root, id: null, device: '1', inode: '2' }, platform: process.platform, layout: 'node-npm', profile });
  const row = { operation: WORKER_PACKAGE_CONSENT, partition, generation: randomUUID(), decisionId: randomUUID(), version: 1,
    listDigest: 'a'.repeat(64), lockfileDigest: 'b'.repeat(64) } as const;
  const terminal = { defaultModel: { providerId: 'p', providerVersion: 1, modelId: 'm', modelVersion: 1 } };
  const original = JSON.stringify({ schema_version: 4, terminal, toolchains: { packageAllowances: [row] } });
  await writeFile(file, original);
  audit.record({ eventId: packageIntentId(partition, row.generation), subject: { kind: 'config-change', approvalId: row.decisionId } } as AuditEvent);
  const legacy = (action: string, commandId: string) => audit.record({
    eventId: packageConsentDigest('worker-package-publication:1', { partition, commandId }), principal: person,
    subject: { kind: 'authority-decision', action, resource: { kind: 'config', id: partition }, envelope: { commandId },
      inputDigest: packageConsentDigest('worker-package-project-row:1', row) },
  } as AuditEvent);
  legacy('package-grant', row.generation);
  const commandId = randomUUID();
  return { documents, records, lockedRecords, original, terminal, file,
    allow: () => grants.push(rule('config', ['write'], ['global:' + WORKER_PACKAGE_ALLOWANCE_KEY])),
    interrupted: () => legacy('package-withdraw', commandId),
    grant: () => changePackageAllowance(ports, { scopeId, kind, commandId, action: 'grant', locale: 'tr' }, async () => true),
    revoke: () => grants.pop(),
    withdraw: (onConfirm?: (action: string) => void) => changePackageAllowance(ports, { scopeId, kind, commandId, action: 'withdraw', locale: 'en' },
      async card => { onConfirm?.(card.action); return true; }) };
}

it('validates the installation-only terminal default once in a shared file', async () => {
  const { documents } = await fixture();
  await expect(new ConfigApplication(documents, {} as never).validate()).resolves.toEqual({ valid: true });
});

it('requires installation write authority even for a scope administrator before recording withdrawal', async () => {
  const f = await fixture();
  await expect(f.withdraw()).rejects.toMatchObject({ code: 'POLICY_DENIED', message: expect.stringContaining('installation administrator') });
  f.allow();
  await expect(f.withdraw(f.revoke)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(f.records).toHaveLength(2);
  expect(await readFile(f.file, 'utf8')).toBe(f.original);
});

it.each([false, true])('withdraws the legacy row on the installation layer and replays once (interrupted=%s)', async interrupted => {
  const f = await fixture();
  f.allow();
  if (interrupted) f.interrupted();
  const result = await f.withdraw();
  expect(result).toMatchObject({ status: 'withdrawn', version: 1 });
  expect(await f.withdraw()).toEqual(result);
  expect(f.records).toHaveLength(4);
  expect(f.lockedRecords).toEqual(f.records.slice(interrupted ? 3 : 2).map(r => r.event));
  expect(f.records.map(r => r.event.subject)).toContainEqual(expect.objectContaining({ kind: 'config-change', layer: 'global', action: 'unset' }));
  expect(JSON.parse(await readFile(f.file, 'utf8'))).toEqual({ schema_version: 4, terminal: f.terminal, toolchains: {} });
});

it('refuses new shared grants before review, approval or audit', async () => {
  const f = await fixture();
  f.allow();
  await expect(f.grant()).rejects.toMatchObject({ code: 'NATIVE_WORKER_DEPENDENCIES_REFUSED', message: expect.stringContaining('tek bir çalışma') });
  expect(f.records).toHaveLength(2);
});

it('refuses to clean a different row over a recorded grant', async () => {
  const f = await fixture();
  f.allow();
  const document = JSON.parse(f.original);
  document.toolchains.packageAllowances[0].generation = randomUUID();
  const replacement = JSON.stringify(document);
  await writeFile(f.file, replacement);
  await expect(f.withdraw()).rejects.toMatchObject({ code: 'NATIVE_WORKER_DEPENDENCIES_REFUSED' });
  expect(await readFile(f.file, 'utf8')).toBe(replacement);
  expect(f.records).toHaveLength(2);
});

it('keeps a row that becomes active while the person considers cleanup', async () => {
  const f = await fixture();
  f.allow();
  const publication = f.records.pop()!;
  await expect(f.withdraw(action => {
    expect(action).toBe('clean');
    f.records.push(publication);
  })).rejects.toMatchObject({ code: 'NATIVE_WORKER_DEPENDENCIES_REFUSED' });
  expect(await readFile(f.file, 'utf8')).toBe(f.original);
  expect(f.records).toHaveLength(2);
  expect(f.lockedRecords).toEqual([]);
});
