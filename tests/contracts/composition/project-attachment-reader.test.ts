import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as platform from '#platform/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { FileProjectAttachmentStore } from '#adapters/index.js';
import { ProjectAttachmentApplication } from '#engine/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { readableInstallationRegistrationSchema, installationRegistrationSchema, normalizeAttachmentRegistration, attachmentRegistrationAllowance,
  installationIdentitySchema, type AttachmentRevocation, type ReadableInstallationRegistration } from '#domain/index.js';
import { settleRemovedAttachment, verifySharedAttachmentRestore, ProjectAttachmentRelocationApplication, type AttachmentRegistryPort } from '#engine/index.js';
import registrationV3Fixture from '../../fixtures/attachment-registration-v3.json' with { type: 'json' };

// Moved verbatim from project-attachment.test.ts (file size limit); the same module mocks and per-case reset as there.
const personEffectWitness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', () => ({ attestLocalInteractiveTerminal: async () => personEffectWitness.allowed }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, lstat: vi.fn(actual.lstat), rename: vi.fn(actual.rename), stat: vi.fn(actual.stat) };
});
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const execFile = vi.fn(actual.execFile);
  for (const symbol of Object.getOwnPropertySymbols(actual.execFile)) Object.defineProperty(execFile, symbol, Object.getOwnPropertyDescriptor(actual.execFile, symbol)!);
  return { ...actual, execFile };
});
vi.mock('#surfaces/index.js', async importOriginal => {
  const actual = await importOriginal<typeof import('#surfaces/index.js')>();
  return { ...actual, askCliCard: vi.fn(async () => 'no') };
});
const roots: string[] = [];
afterEach(async () => {
  personEffectWitness.allowed = false;
  vi.restoreAllMocks(); vi.unstubAllEnvs(); clearConfigCache();
  vi.mocked(fs.lstat).mockReset(); vi.mocked(fs.rename).mockReset(); vi.mocked(fs.stat).mockReset();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
function readerFixture() { return readableInstallationRegistrationSchema.parse(structuredClone(registrationV3Fixture)); }
const jsonSize = (value: unknown) => Buffer.byteLength(platform.serializeJsonDocument(value));

it('attachment reader: r7 cap admits the first legacy repair and all 104 transitions preserve retained bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-attachment-reader-')); roots.push(root);
  const layout = platform.resolveProductLayout({ projectRoot: root });
  const store = new FileProjectAttachmentStore(layout, { env: { DECKENT_GLOBAL_HOME: join(root, 'global') } }, 4096, 1000);
  const path = await platform.prepareProductFile(store.global, 'installationRegistration');
  expect(attachmentRegistrationAllowance(4096)).toBe(1190);
  // Retained Astra 3115 witness; the first L1 repair must still fit without shrinking the input.
  for (const [name, rawSize] of [['legacy-before', 4096], ['legacy-v3-candidate', 4530]] as const) {
    const text = await readFile(new URL(`../../fixtures/attachment-r7/${name}.json`, import.meta.url), 'utf8');
    const record = readableInstallationRegistrationSchema.parse(JSON.parse(text));
    expect(platform.serializeJsonDocument(record)).toBe(text);
    expect(Buffer.byteLength(text)).toBe(rawSize);
    expect(jsonSize(normalizeAttachmentRegistration(record))).toBe(4096);
    await writeFile(path, text);
    expect(await store.registration()).toEqual(record);
  }
  for (const operation of ['revoke', 'detach', 'unregister-absent', 'unregister-false'] as const) {
    const before = await readFile(new URL(`../../fixtures/attachment-r7/${operation}-before.json`, import.meta.url), 'utf8');
    const record = readableInstallationRegistrationSchema.parse(JSON.parse(before));
    const original = record.entries[0]!;
    const leased = operation === 'detach';
    const normalizedSize = operation === 'unregister-absent' ? 4095 : operation === 'unregister-false' ? 4070 : 4096;
    expect(platform.serializeJsonDocument(record)).toBe(before);
    expect(Buffer.byteLength(before)).toBe(4518);
    expect(jsonSize(normalizeAttachmentRegistration(record))).toBe(normalizedSize);
    await writeFile(path, before, { mode: 0o600 });
    const change: AttachmentRevocation = operation.startsWith('unregister') ? { action: 'unregister' } : { action: leased ? 'detach' : 'revoke', projectId: original.attachment.projectId };
    const expected = operation === 'unregister-absent' ? before.replace(`  "registrationId": "${record.registrationId}",\n`, `  "registrationId": "${record.registrationId}",\n  "unregistered": true,\n`)
      : operation === 'unregister-false' ? before.replace('"unregistered": false', '"unregistered": true') : before.replaceAll('"state": "active"', '"state": "revoked"');
    const app = new ProjectAttachmentApplication({ store, actor: record.source.owner, authorize: async () => {},
      observeFilesystemIdentity: async () => registrationV3Fixture.source.location.filesystemIdentity,
      source: async () => ({ source: { ...record.source, location: { ...record.source.location, device: '20' } }, identity: {
        status: 'available', value: installationIdentitySchema.parse({ schemaVersion: 1, installationId: record.source.installationId }), bindingCapability: 'not-observed' } }),
      target: async () => { throw new Error('104 must not inspect a target'); }, ensureProject: async () => { throw new Error('104 must not create a project'); },
      install: async () => { throw new Error('104 must not install'); } });
    if (change.action === 'unregister') await app.unregister();
    else if (change.action === 'detach') await app.detach(change.projectId);
    else await app.revoke(change.projectId);
    expect(await readFile(path, 'utf8')).toBe(expected);
    const after = (await store.registration())!;
    expect(normalizeAttachmentRegistration(after)).toEqual(normalizeAttachmentRegistration(record));
    expect(jsonSize(normalizeAttachmentRegistration(after))).toBe(normalizedSize);
    expect(jsonSize(after)).toBe(operation === 'revoke' ? 4519 : leased ? 4520 : operation === 'unregister-false' ? 4517 : 4542);
    expect(jsonSize(after)).toBeLessThanOrEqual(5286);
    const oversized = { ...after, source: { ...after.source, bootstrapConfigPath: after.source.bootstrapConfigPath + 'x'.repeat(4097 - normalizedSize) } };
    await writeFile(path, platform.serializeJsonDocument(oversized));
    await expect(store.registration()).rejects.toMatchObject({ code: 'INSTALLATION_FILE_UNSAFE', params: { reason: 'size' } });
  }
  const small = readerFixture(), canonical = platform.serializeJsonDocument(small);
  await writeFile(path, canonical + ' '.repeat(5286 - Buffer.byteLength(canonical)));
  expect((await store.registration())?.schemaVersion).toBe(3);
  await writeFile(path, canonical + ' '.repeat(5287 - Buffer.byteLength(canonical)));
  await expect(store.registration()).rejects.toMatchObject({ code: 'INSTALLATION_FILE_UNSAFE', params: { reason: 'size' } });
  const base = readerFixture(), item = base.entries[0]!;
  const { filesystemIdentity: ignored, ...legacy } = registrationV3Fixture.entries[0]!.attachment.location; void ignored;
  const long = readableInstallationRegistrationSchema.parse({ ...base, entries: [{ ...item, attachment: { ...item.attachment, schemaVersion: 1,
    location: { ...legacy, device: '1'.repeat(25) } } }] });
  await writeFile(path, platform.serializeJsonDocument(long));
  await store.hold(() => store.writeRevocation(long, { action: 'revoke', projectId: item.attachment.projectId }));
  expect(await readFile(path, 'utf8')).toBe(platform.serializeJsonDocument(long).replace('"state": "active"', '"state": "revoked"'));
  const before = await readFile(path, 'utf8');
  await expect(store.hold(() => store.write(long, long))).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  expect(await readFile(path, 'utf8')).toBe(before);
  await writeFile(path, platform.serializeJsonDocument({ ...base, schemaVersion: 4 }));
  await expect(store.registration()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  await writeFile(path, '{"schemaVersion":3}');
  await expect(store.registration()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_INVALID' });
  const { lineage: ignoredLineage, ...legacyBase } = registrationV3Fixture; void ignoredLineage;
  const legacyRecord = installationRegistrationSchema.parse({ ...legacyBase, schemaVersion: 2, source: { ...base.source, location: legacy },
    entries: [{ ...item, attachment: { ...item.attachment, schemaVersion: 1, location: legacy } }] });
  const oldText = platform.serializeJsonDocument(legacyRecord);
  const oldStore = new FileProjectAttachmentStore(layout, store.options, Buffer.byteLength(oldText) - 1, 1000);
  await writeFile(path, oldText);
  await expect(oldStore.registration()).rejects.toMatchObject({ code: 'INSTALLATION_FILE_UNSAFE', params: { reason: 'size' } });
  const refPath = await platform.prepareProductFile(layout, 'projectAttachment');
  await writeFile(path, platform.serializeJsonDocument(base));
  await writeFile(refPath, platform.serializeJsonDocument(base.entries[0]!.attachment));
  await fs.chmod(root, 0o775);
  const confirm = vi.fn(async () => true);
  const { prepareConfiguredAttachmentDirectory } = await import('#composition/core/installation/internal/attachment.js');
  await expect(prepareConfiguredAttachmentDirectory(root, store.options, confirm)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
  expect(confirm).not.toHaveBeenCalled(); expect((await fs.lstat(root)).mode & 0o777).toBe(0o775);
  await fs.chmod(root, 0o700);
  await writeFile(refPath, platform.serializeJsonDocument({ ...base.entries[0]!.attachment, schemaVersion: 3 }));
  await expect(store.attachment()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
});

it('attachment reader: mutation prechecks fence both relocation branches, grants, restores and settlement before effects', async () => {
  let record: ReadableInstallationRegistration = readerFixture();
  const reference = record.entries[0]!.attachment, effect = vi.fn(async () => { throw new Error('fenced effect ran'); });
  const port: AttachmentRegistryPort = { registration: async () => record, attachment: async () => reference, hold: async work => work(),
    write: effect, writeRevocation: effect, replaceRemoved: effect };
  const identity = { status: 'available' as const, value: installationIdentitySchema.parse({ schemaVersion: 1, installationId: record.source.installationId }), bindingCapability: 'not-observed' as const };
  const app = new ProjectAttachmentApplication({ store: port, actor: record.source.owner, authorize: async () => {},
    observeFilesystemIdentity: async () => registrationV3Fixture.source.location.filesystemIdentity,
    source: async () => ({ source: record.source, identity }), target: async () => ({ location: reference.location, projectId: reference.projectId,
      companyId: reference.companyId, configDigest: 'a'.repeat(64) }), install: effect, ensureProject: effect });
  const preview = await app.preview(reference.scopeId);
  for (const command of [() => app.apply(reference.scopeId, preview.planDigest, randomUUID()),
    () => app.apply(reference.scopeId, record.entries[0]!.planDigest, reference.commandId),
    () => app.restore(reference.projectId, preview.planDigest),
    () => settleRemovedAttachment(port, record.registrationId, record.source.installationId, reference.location.canonicalRoot)]) {
    await expect(command()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  }
  await expect(app.unregister()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_SOURCE_REGISTERED' });
  record = { ...record, unregistered: true };
  const registrationPreview = await app.registrationPreview(record.source.projectRoot, record.source.scopeId);
  await expect(app.register(record.source.projectRoot, record.source.scopeId, registrationPreview.planDigest)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  const config = await loadComposedConfig(await mkdtemp(join(tmpdir(), 'deckent-attachment-fence-')).then(root => { roots.push(root); return root; }),
    { globalOnly: true, heal: false });
  const { firstSessionTargets } = await import('#adapters/core/installation-files/index.js');
  const content = platform.serializeJsonDocument(reference), refTarget = { resource: 'projectAttachment' as const,
    path: productResourcePath(config.productLayout, 'projectAttachment'), content, digest: platform.digestText(content) };
  expect(await firstSessionTargets(config.productLayout, reference.scopeId, config.installation.profileMaxBytes, [refTarget], null, reference)).toEqual([refTarget]);
  const { relocateProjectAttachment } = await import('#adapters/core/project-attachment/index.js');
  await expect(relocateProjectAttachment(config, reference, reference, effect)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  for (const attachment of [reference, null]) {
    const relocate = new ProjectAttachmentRelocationApplication({ config, store: { ...port, attachment: async () => attachment }, actor: record.source.owner,
      authorize: async () => {}, location: effect, projectId: effect, exists: effect, reconcileSource: effect, publish: effect });
    await expect(relocate.apply(record.source.scopeId, true)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  }
  const { grantModelUse, revokeModelUse } = await import('#engine/core/model-use/index.js');
  const modelPorts = { config: async () => config, store: () => port, authorize: async () => record.source.owner };
  await expect(grantModelUse(modelPorts as Parameters<typeof grantModelUse>[0], config.projectRoot, reference.scopeId)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  await expect(revokeModelUse(modelPorts as Parameters<typeof revokeModelUse>[0], config.projectRoot, reference.projectId)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  const state = { schemaVersion: 3, installationId: record.source.installationId, sharedRegistrationId: record.registrationId,
    entries: [{ resource: 'projectAttachment', path: '', content: Buffer.from(platform.serializeJsonDocument(reference)).toString('base64') }] };
  await expect(verifySharedAttachmentRestore(config, state, config.projectRoot, reference.scopeId, { actor: reference.actor,
    registration: async () => record, exists: effect, projectId: effect })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  const { filesystemIdentity: ignored, ...l1 } = registrationV3Fixture.entries[0]!.attachment.location; void ignored;
  const { lineage: ignoredLineage, ...legacyBase } = registrationV3Fixture; void ignoredLineage;
  const legacy = installationRegistrationSchema.parse({ ...legacyBase, schemaVersion: 2, source: { ...legacyBase.source, location: l1 },
    entries: [{ ...legacyBase.entries[0], attachment: { ...reference, schemaVersion: 1, location: l1 } }] });
  const legacyState = { ...state, entries: [{ ...state.entries[0]!, content: Buffer.from(platform.serializeJsonDocument(legacy.entries[0]!.attachment)).toString('base64') }] };
  await expect(verifySharedAttachmentRestore(config, legacyState, config.projectRoot, reference.scopeId, { actor: reference.actor,
    registration: async () => record, exists: effect, projectId: effect })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  await expect(verifySharedAttachmentRestore(config, state, config.projectRoot, reference.scopeId, { actor: reference.actor,
    registration: async () => legacy, exists: effect, projectId: effect })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  expect(await verifySharedAttachmentRestore({ company: { id: reference.companyId } }, legacyState, reference.location.canonicalRoot, reference.scopeId,
    { actor: reference.actor, registration: async () => legacy, exists: effect, projectId: async () => null })).toBe(true);
  expect(effect).not.toHaveBeenCalled();
});

// REV-267-r5 P1-3: a registration protected read-only is never replaced (an empty one is refused as broken), though its directory would let an atomic rename do it.
it.skipIf(process.platform === 'win32')('a read-only registration refuses unregister and keeps its bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-attachment-reader-')); roots.push(root);
  const layout = platform.resolveProductLayout({ projectRoot: root });
  const store = new FileProjectAttachmentStore(layout, { env: { DECKENT_GLOBAL_HOME: join(root, 'global') } }, 4096, 1000);
  const path = await platform.prepareProductFile(store.global, 'installationRegistration');
  const legacy = JSON.parse(await readFile(new URL('../../fixtures/attachment-r7/legacy-before.json', import.meta.url), 'utf8')) as object;
  const record = installationRegistrationSchema.parse({ ...legacy, entries: [] }); // nothing attached: the source may be removed
  const app = new ProjectAttachmentApplication({ store, actor: record.source.owner, authorize: async () => {},
    observeFilesystemIdentity: async () => registrationV3Fixture.source.location.filesystemIdentity,
    source: async () => { throw new Error('unregister must not inspect a source'); }, target: async () => { throw new Error('unregister must not inspect a target'); },
    ensureProject: async () => { throw new Error('unregister must not create a project'); }, install: async () => { throw new Error('unregister must not install'); } });
  await writeFile(path, platform.serializeJsonDocument(record)); await fs.chmod(path, 0o400); const before = await readFile(path);
  await expect(app.unregister()).rejects.toMatchObject({ code: 'MANAGED_FILE_UNSAFE' });
  expect([await readFile(path), (await fs.lstat(path)).mode & 0o777]).toEqual([before, 0o400]);
  await fs.chmod(path, 0o600); await app.unregister(); expect((await store.registration())?.unregistered).toBe(true);
  await writeFile(path, ''); await fs.chmod(path, 0o400);
  await expect(store.registration()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_INVALID' });
});
