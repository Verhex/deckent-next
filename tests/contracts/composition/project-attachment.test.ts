import { simulateDevices } from '../../fixtures/attachment-devices.js';
import { cliIn, checkCurrentTarget, checkWitnessedTarget, checkReconciled, checkPartial, prepareRebindHistory, snapshotBytes } from '../support/rebind-history.js';
import { personAtTerminal, sourceModel } from '../support/attachment-model.js'; import { exerciseAttachedLease } from '../support/attached-lease.js'; import { orderedSteps } from '../support/ordered-steps.js';
import { witnessedModelActivation } from '../support/witnessed-model-activation.js'; import { closedLedgers } from '../support/ledger-sides.js'; import { configuredPolicyTemplateUpgrade } from '#composition/core/approvals/index.js';
import { configuredGitDeliveryPermission } from '#composition/core/workspace-patch/index.js';
import { execFileSync } from 'node:child_process';
import * as platform from '#platform/index.js';
import { FilePolicySource, verifyBackupSet, openSqliteLedger, withMcpPrincipal } from '#adapters/index.js';
import { openModelInspection } from '#composition/core/model-inspection/index.js';
import { executeConfiguredBackup } from '#composition/core/backup/index.js';
import { applyConfiguredRunLifecycle, inspectConfiguredRun } from '#composition/core/runs/index.js';
import * as adapterIndex from '#adapters/index.js';
import * as monitorIndex from '#composition/core/monitor/index.js';
import { applyConfiguredProviderSpendTemplate, inspectConfiguredProviderSpendAccount } from '#composition/core/provider-spend/index.js';
import * as localPrincipal from '#adapters/core/local-principal/index.js';
import * as childProcess from 'node:child_process';
import { main as cliMain } from '#composition/core/cli/index.js';
import * as surface from '#surfaces/index.js';
import * as cliHuman from '#surfaces/core/cli-human/index.js';
import { main as surfaceCli } from '#surfaces/core/cli/index.js';
import { carryConfiguredModelActivation, inspectConfiguredModelActivation } from '#composition/core/model-activation/index.js';
import { grantConfiguredModelUse, revokeConfiguredModelUse } from '#composition/core/model-use-grant/index.js';
import { resolveConfiguredModelUse, configuredModelProfiles } from '#composition/core/model-use/index.js';
import { ModelActivationApplication, policyTemplateRecovery, type PolicyTemplateInstallationPorts } from '#engine/index.js';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { applyPolicyTemplateInstallation, applyPolicyTemplateInstallationWithSecretDefault, configuredProjectAttachment, relocateConfiguredProjectAttachment, executeConfiguredProjectAttachment, previewConfiguredUninstall, applyConfiguredUninstall, verifiedFirstPublicationPolicy } from '#composition/core/installation/index.js';
import { configuredAttachmentStore, ensureConfiguredTerminalIdentity, inspectConfiguredInstallationSource, loadConfiguredScopeContext, loadConfiguredInstallationIdentity, resolveConfiguredInstallationIdentity } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js'; import { listConfiguredProjects } from '#composition/core/runtime-service/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { FileProjectAttachmentStore, localProjectAttachmentPorts, readAttachmentBootstrapConfig, withInstallationJournal, attachmentLifecycle, captureAttachmentLocation, prepareAttachmentDirectory } from '#adapters/index.js';
import { ApprovalApplication, ProjectAttachmentApplication, requestTaskApproval } from '#engine/index.js';
import { clearConfigCache, productResourcePath, DeckentError } from '#platform/index.js';
import { assessAttachmentLocation, readableInstallationRegistrationSchema, installationRegistrationSchema,
  normalizeAttachmentRegistration, attachmentRegistrationAllowance,
  mismatchedAttachments, installationIdentitySchema, type ReadableInstallationRegistration, type ReadableProjectAttachment } from '#domain/index.js';
import { resolveInstallationProjectContext, firstPublicationReferenceDigests,
  assessInstallationBinding, planSourceRepair, type RegisteredInstallationBinding, type InstallationContextPorts } from '#engine/index.js';
import registrationV3Fixture from '../../fixtures/attachment-registration-v3.json' with { type: 'json' };
const filesystem = await import('#adapters/core/installation-files/internal/filesystem-identity.js');

const personEffectWitness = vi.hoisted(() => ({ allowed: false }));
// Synthetic disposable-person fixture only. The effect still uses the real session, broker and removal owners.
vi.mock('#adapters/core/local-principal/internal/interactive.js', () => ({ attestLocalInteractiveTerminal: async () => personEffectWitness.allowed }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), lstat: vi.fn(actual.lstat), rename: vi.fn(actual.rename), stat: vi.fn(actual.stat) };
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
/** A publication may name its target through the folder it holds open (`/proc/self/fd/N/…`). */
const landsAt = async (to: unknown, path: string) => basename(String(to)) === basename(path) && await fs.realpath(dirname(String(to))) === await fs.realpath(dirname(path));
const roots: string[] = [], BACKUP_PASSPHRASE = 'fixture-only-passphrase';
afterEach(async () => {
  resetCaseMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
/** A3-K1: the witness leaves every file of the tree and the journal generation as they were; so does the wizard's real preview entry (host.ts:300)
 * after it, except SQLite -wal/-shm that its own HEAD scoped reads create for a closed ledger (measured; outside the witness path). */
async function wizardWitness(root: string, tree: string, options: { env: Record<string, string> }) {
  const observe = async () => [await snapshotBytes(tree), (await platform.observeBootstrapState(root)).generation] as const, before = await observe();
  const witness = await verifiedFirstPublicationPolicy(root, 'target', options), { createCliHost } = await import('#composition/core/cli/internal/host.js');
  expect(await observe()).toEqual(before);
  const history = await createCliHost({ root, locale: 'en', signal: new AbortController().signal }).previewSetupExecutionPermission(root, 'target', options).then(preview => preview.executionHistory, (error: { code?: string }) => error.code);
  const after = await observe(); for (const path of Object.keys(after[0])) if (!(path in before[0]) && /\.db-(wal|shm)$/.test(path)) delete after[0][path];
  expect(after).toEqual(before);
  return { witness, history };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-attachment-')); roots.push(root);
  const a = join(root, 'A'), b = join(root, 'B'), env = { HOME: join(root, 'home'), DECKENT_GLOBAL_HOME: join(root, 'global') }, options = { env };
  await mkdir(a, { mode: 0o700 }); await mkdir(b, { mode: 0o700 });
  await applyPolicyTemplateInstallation(a, 'source', options);
  const make = async (target: string, failInstall = false) => {
    const config = await readAttachmentBootstrapConfig(target, options), store = configuredAttachmentStore(config, options);
    // Application-level fixture only: the public composition's real terminal witness is tested separately below.
    return { store, app: new ProjectAttachmentApplication({ store, ...localProjectAttachmentPorts(config, options, store), authorize: async () => {},
      source: (root, scope, actor) => inspectConfiguredInstallationSource(root, scope, actor, options),
      install: async (attachment, identity) => {
        if (failInstall) throw new Error('injected before installer');
        return applyPolicyTemplateInstallation(target, attachment.scopeId, options, { attachment, identity });
      } }) };
  };
  const selected = await make(a), preview = await selected.app.registrationPreview(a, 'source');
  await selected.app.register(a, 'source', preview.planDigest);
  return { root, a, b, options, make, selected };
}
type AttachmentFixture = Awaited<ReturnType<typeof fixture>>;
/** A3 (owner K1/K2) on the never-moved attached folder: the CLI refusal names the attach route; form (a) and its no-witness neighbours. */
async function exerciseA3AttachedFolder(f: AttachmentFixture, target: Awaited<ReturnType<AttachmentFixture['make']>>, document: unknown) {
  const plain = join(f.root, 'C'); await mkdir(join(plain, '.deckent'), { recursive: true, mode: 0o700 }); await writeFile(join(plain, '.deckent/policy.json'), '{}', { mode: 0o600 }); // A3-K2: re-running the policy installer here stays refused (exit 78, same code, nothing written) and names the attach route; a plain folder keeps its text.
  const conflict = { en: 'Installation conflicts with existing resources or another recorded transaction.', tr: 'Kurulum mevcut kaynaklarla veya başka bir kayıtlı işlemle çelişiyor.' };
  const attachRoute = { en: 'This folder is configured to use a shared installation. The first-run policy was not applied again. Use `deckent terminal attach` instead; applying the attachment can also be refused, for example after the disk number changed and was repaired.',
    tr: 'Bu klasör ortak bir kurulum kullanacak şekilde yapılandırılmış. İlk kurulum politikası yeniden uygulanmadı. Bunun yerine `deckent terminal attach` kullanın; bağlantıyı uygulamak da reddedilebilir, örneğin disk numarası değişip onarıldıktan sonra.' };
  for (const [where, scope, text] of [[f.b, 'target', attachRoute], [plain, 'plain', conflict]] as const) {
    const run = (...extra: string[]) => cliIn(where, ['init', 'policy', '--scope', scope, '--apply', ...extra], f.options.env), tree = await snapshotBytes(f.root);
    expect(await run('--json')).toEqual({ exit: 78, output: `${JSON.stringify({ code: 'INSTALLATION_PUBLICATION_CONFLICT', message: text.en })}\n` });
    expect(await run('--lang', 'en')).toEqual({ exit: 78, output: `Error: ${text.en} [INSTALLATION_PUBLICATION_CONFLICT]\n` });
    expect(await run('--lang', 'tr')).toEqual({ exit: 78, output: `Hata: ${text.tr} [INSTALLATION_PUBLICATION_CONFLICT]\n` });
    if (where === f.b) expect(await snapshotBytes(f.root)).toEqual(tree);
  }
  expect(await wizardWitness(f.b, f.root, f.options)).toEqual({ witness: document, history: 'never' }); // A3-K1 form (a): X = R0 with its original bytes gives the full first root; other accepted bytes after the first observation, or a copy, give none.
  const refPath = join(f.b, '.deckent/project-attachment.json'), originalRef = await readFile(refPath), written = platform.serializeJsonDocument(await target.store.attachment());
  const registration = FileProjectAttachmentStore.prototype.registration; let reads = 0;
  const between = vi.spyOn(FileProjectAttachmentStore.prototype, 'registration').mockImplementation(async function (this: FileProjectAttachmentStore) {
    if (++reads === 2) await writeFile(refPath, written); return registration.call(this); });
  try { expect(await verifiedFirstPublicationPolicy(f.b, 'target', f.options)).toBeNull(); } finally { between.mockRestore(); }
  expect(reads).toBe(2); expect(await wizardWitness(f.b, f.root, f.options)).toEqual({ witness: document, history: 'never' }); // writer's bytes for X = R0
  await writeFile(refPath, originalRef);
  const copy = join(f.root, 'B-copy'); await cp(f.b, copy, { recursive: true });
  expect(await wizardWitness(copy, f.root, f.options)).toEqual({ witness: null, history: 'PROJECT_ATTACHMENT_CHANGED' }); await rm(copy, { recursive: true });
  const ledger = join(f.a, '.deckent/state/ledger.db'), source = await loadComposedConfig(f.a, f.options), sidecars = async () => (await readdir(join(f.a, '.deckent/state'))).filter(name => /-(wal|shm)$/.test(name)); // Round b, point 1: both passes read the source ledger through the side-effect-free view (view.ts:10): a closed ledger gains no sidecar, a live WAL's committed pin is seen.
  openSqliteLedger(ledger, source.storage.sqlite, 'forbid').close(); expect(await sidecars()).toEqual([]); expect(await verifiedFirstPublicationPolicy(f.b, 'target', f.options)).toEqual(document); expect(await sidecars()).toEqual([]);
  const db = openSqliteLedger(ledger, source.storage.sqlite, 'forbid'), pin = (company: string) => { db.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run(company); db.prepare('INSERT INTO scope_registry(scope_id,company_id,origin) VALUES(?,?,?) ON CONFLICT(scope_id) DO UPDATE SET company_id=excluded.company_id').run('source', company, 'admission'); };
  try { for (const [company, root] of [['foreign', null], [source.company.id, document]] as const) { pin(company); const live = await snapshotBytes(f.a); expect(await verifiedFirstPublicationPolicy(f.b, 'target', f.options)).toEqual(root); expect(await snapshotBytes(f.a)).toEqual(live); } } finally { db.close(); }
  const journal = productResourcePath(platform.resolveProductLayout({ projectRoot: f.b }), 'installationJournal'), attachedJournal = await readFile(journal), held = join(f.root, 'B-attached'); // Point 2: a standalone journal written at this same path, under the attached state, is no history (R0 is required): the preview says Not now.
  await rename(f.b, held); await mkdir(f.b, { mode: 0o700 }); await applyPolicyTemplateInstallation(f.b, 'target', f.options); const standalone = await readFile(journal); await rm(f.b, { recursive: true }); await rename(held, f.b);
  const { checksum: ignored, ...payload } = (await platform.observeBootstrapState(f.b)).record!; void ignored; // attached journal edits: foreign transaction and plan, adopted preimage
  for (const bytes of [standalone, ...[{ ...payload, transactionId: randomUUID() }, { ...payload, planDigest: 'f'.repeat(64) }, { ...payload, resources: payload.resources.map(item => item.resource === 'bindings' ? { ...item, preimageDigest: item.targetDigest } : item) }].map(record => platform.encodeBootstrapJournal(record))]) {
    await writeFile(journal, bytes, { mode: 0o600 }); expect(await wizardWitness(f.b, f.root, f.options)).toEqual({ witness: null, history: 'unknown' }); }
  await writeFile(journal, attachedJournal, { mode: 0o600 }); const observed = await platform.observeBootstrapState(f.b), drift = vi.spyOn(platform, 'observeBootstrapState').mockResolvedValue({ ...observed, generation: 'changed' }).mockResolvedValueOnce(observed);
  try { expect(await verifiedFirstPublicationPolicy(f.b, 'target', f.options)).toBeNull(); } finally { drift.mockRestore(); } expect(await verifiedFirstPublicationPolicy(f.b, 'target', f.options)).toEqual(document);
  const configPath = join(f.b, '.deckent/config.json'), config = await readFile(configPath), parsed = JSON.parse(config.toString('utf8')); // R0 present, resolver legacy
  await writeFile(configPath, JSON.stringify({ ...parsed, installation: { ...parsed.installation, sharedRegistrationId: undefined } })); await rename(refPath, `${refPath}.held`); clearConfigCache();
  expect(await wizardWitness(f.b, f.root, f.options)).toEqual({ witness: null, history: 'unknown' }); await writeFile(configPath, config); await rename(`${refPath}.held`, refPath); clearConfigCache();
}
type AttachedLifecycle = { f: AttachmentFixture; target: Awaited<ReturnType<AttachmentFixture['make']>>;
  attached: Awaited<ReturnType<ProjectAttachmentApplication['apply']>>; original: Awaited<ReturnType<typeof loadConfiguredInstallationIdentity>>;
  leasedContext: Awaited<ReturnType<typeof loadConfiguredScopeContext>>; sourceProfile: ReturnType<typeof configuredModelProfiles>[number];
  sourcePath: string; sourceBytes: Buffer; installationId: string | null };
/** The attached project's real backup, move and restore, from the registration row's end state. Returns the source's first image: every later step compares with that one. */
async function exerciseAttachedBackup({ f, original, leasedContext, sourcePath, sourceBytes }: AttachedLifecycle) {
  const sourceBackup = join(f.root, 'source-backup');
  await executeConfiguredBackup(f.a, { schemaVersion: 1, action: 'create', scopeId: 'source', set: sourceBackup }, 'fixture-source-passphrase', f.options);
  await executeConfiguredBackup(f.a, { schemaVersion: 1, action: 'verify', scopeId: 'source', set: sourceBackup }, 'fixture-source-passphrase', f.options);
  const sourceState = await snapshotBytes(f.a);
  const backupSet = join(f.root, 'target-backup'), passphrase = BACKUP_PASSPHRASE;
  await executeConfiguredBackup(f.b, { schemaVersion: 1, action: 'create', scopeId: 'target', set: backupSet }, passphrase, f.options);
  const verified = await verifyBackupSet(backupSet, passphrase, leasedContext.config.installation.packageMeasurement);
  try { expect(verified.state.schemaVersion).toBe(3); expect(verified.state.entries.some(item => item.resource === 'installationIdentity')).toBe(false);
    expect('globalConfig' in verified.state && verified.state.globalConfig).toBeNull(); } finally { verified.close(); }
  await executeConfiguredBackup(f.b, { schemaVersion: 1, action: 'verify', scopeId: 'target', set: backupSet }, passphrase, f.options);
  await executeConfiguredBackup(f.b, { schemaVersion: 1, action: 'restore', scopeId: 'target', set: backupSet, target: f.b, confirmTarget: f.b }, passphrase, f.options);
  expect((await loadComposedConfig(f.b, f.options)).layout.root).toBeNull();
  const restoredMove = join(f.root, 'restored-B-moved'); await rename(f.b, restoredMove);
  await relocateConfiguredProjectAttachment(restoredMove, 'target', f.options); f.b = restoredMove;
  expect(await wizardWitness(f.b, f.root, f.options)).toEqual({ witness: null, history: 'unknown' }); // A3-K1: a person move rewrote the journal, R0 is gone
  expect(await (await loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).path()).toBe(join(f.b, '.deckent/state/ledger.db'));
  await executeConfiguredBackup(f.b, { schemaVersion: 1, action: 'restore', scopeId: 'target', set: backupSet, target: f.b, confirmTarget: f.b }, passphrase, f.options);
  expect(await loadConfiguredInstallationIdentity(f.b, f.options)).toEqual(original);
  expect(await readFile(sourcePath)).toEqual(sourceBytes); expect(await snapshotBytes(f.a)).toEqual(sourceState);
  expect(await loadConfiguredInstallationIdentity(f.b, f.options)).toEqual(original);
  await expect(f.selected.app.unregister()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_SOURCE_REGISTERED' });
  const copy = join(f.root, 'clone'); await cp(f.b, copy, { recursive: true });
  const cloneBefore = await snapshotBytes(copy);
  await expect(executeConfiguredBackup(f.b, { schemaVersion: 1, action: 'restore', scopeId: 'target', set: backupSet, target: copy, confirmTarget: copy }, passphrase, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  expect(await snapshotBytes(copy)).toEqual(cloneBefore);
  await expect(loadConfiguredInstallationIdentity(copy, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  const sourceIdentity = join(f.a, '.deckent/installation-identity/identity.json'), bytes = await readFile(sourceIdentity);
  await rename(sourceIdentity, `${sourceIdentity}.held`);
  await expect(loadConfiguredInstallationIdentity(f.b, f.options)).rejects.toBeDefined();
  await expect(readFile(sourceIdentity)).rejects.toMatchObject({ code: 'ENOENT' });
  await rename(`${sourceIdentity}.held`, sourceIdentity); expect(await readFile(sourceIdentity)).toEqual(bytes);
  return sourceState;
}
/** Then its removal and the recovery from the removal's own backup, until nothing of it is registered. */
async function exerciseAttachedRemoval({ f, target, attached, original, installationId }: AttachedLifecycle, sourceState: Awaited<ReturnType<typeof snapshotBytes>>) {
  const passphrase = BACKUP_PASSPHRASE, all = { schemaVersion: 2, tier: 'all', force: false, disableUnit: false } as const;
  let removal = await previewConfiguredUninstall(f.b, all, f.options);
  expect(removal.blockers).toEqual([]); personEffectWitness.allowed = true;
  await expect(applyConfiguredUninstall(f.b, { schemaVersion: 2, commandId: 'interrupt-before-backup', planDigest: removal.planDigest }, {
    backupPassphrase: async () => { throw new Error('fixture interrupted before backup'); }, confirm: async shown => { expect(shown).toEqual(removal); return true; },
  }, f.options)).rejects.toThrow('fixture interrupted before backup');
  expect((await target.store.registration())?.entries[0]?.state).toBe('active');
  const extra = join(f.b, '.deckent/state/scratch', 'a'.repeat(32), 'b'.repeat(32)); await mkdir(extra, { recursive: true, mode: 0o700 });
  await writeFile(join(extra, 'entry'), 'disposable fixture', { mode: 0o600 });
  const heldDigest = removal.planDigest; removal = await previewConfiguredUninstall(f.b, all, f.options); expect(removal.planDigest).not.toBe(heldDigest);
  const removed = await applyConfiguredUninstall(f.b, { schemaVersion: 2, commandId: 'remove-attached-target', planDigest: removal.planDigest }, {
    backupPassphrase: async () => passphrase, confirm: async shown => { expect(shown).toEqual(removal); return true; },
  }, f.options);
  personEffectWitness.allowed = false; expect(removed.status).toBe('completed');
  expect((await target.store.registration())?.entries[0]?.state).toBe('revoked');
  expect(await snapshotBytes(f.a)).toEqual(sourceState);
  await executeConfiguredBackup(f.b, { schemaVersion: 1, action: 'restore', scopeId: 'target', set: removed.backup.destination!, target: f.b, confirmTarget: f.b }, passphrase, f.options);
  expect((await target.store.registration())?.entries[0]?.state).toBe('revoked');
  const recoveredPlan = await (await configuredProjectAttachment(f.b, f.options)).preview('target');
  await executeConfiguredProjectAttachment(f.b, { action: 'restore', projectId: attached.attachment.projectId, expect: recoveredPlan.planDigest }, f.options);
  expect(await loadConfiguredInstallationIdentity(f.b, f.options)).toEqual(original);
  expect(await snapshotBytes(f.a)).toEqual(sourceState);
  await target.app.detach(attached.attachment.projectId);
  await f.selected.app.revoke(attached.attachment.projectId);
  await expect(loadConfiguredInstallationIdentity(f.b, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_REVOKED' });
  await f.selected.app.unregister();
  await expect(attachmentLifecycle(await loadComposedConfig(f.a, f.options), f.options).assert()).resolves.toBeUndefined();
  expect(await attachmentLifecycle(await loadComposedConfig(f.b, f.options), f.options).identityId()).toBe(installationId);
}
it.skipIf(process.platform === 'win32')('ATTACH F1: the 0022 floor refuses writable folders without subprocess proof', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-floor-')); roots.push(root);
  for (const mode of [0o775, 0o757, 0o777]) {
    await fs.chmod(root, mode); vi.mocked(childProcess.execFile).mockClear();
    await expect(captureAttachmentLocation(root)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED', params: { reason: 'location-write', path: root } });
    expect(childProcess.execFile).not.toHaveBeenCalled();
    expect((await fs.lstat(root)).mode & 0o777).toBe(mode); expect(await readdir(root)).toEqual([]);
  }
});
it.skipIf(process.platform === 'win32')('ATTACH F2: every 0775 folder asks once before narrowing, with no account subprocess', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-narrow-')); roots.push(root); await fs.chmod(root, 0o775);
  vi.mocked(childProcess.execFile).mockClear();
  const confirm = vi.fn(async () => { expect((await fs.lstat(root)).mode & 0o777).toBe(0o775); expect(await readdir(root)).toEqual([]); return true; });
  await prepareAttachmentDirectory(root, async () => {}, confirm);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(root); expect(childProcess.execFile).not.toHaveBeenCalled();
  expect((await fs.lstat(root)).mode & 0o777).toBe(0o755);
});
it.skipIf(process.platform === 'win32')('ATTACH F3: real initCommand/createCliHost refuse --json on a TTY without asking or writing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-json-')); roots.push(root);
  const project = join(root, 'project'), global = join(root, 'global'); await mkdir(project); await mkdir(global); await fs.chmod(project, 0o775);
  vi.stubEnv('DECKENT_GLOBAL_HOME', global); vi.stubEnv('HOME', root); vi.stubEnv('TERM', 'xterm');
  for (const key of [...(await loadComposedConfig(project)).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  const streams = [process.stdin, process.stdout], descriptors = streams.map(stream => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
  streams.forEach(stream => Object.defineProperty(stream, 'isTTY', { configurable: true, value: true }));
  personEffectWitness.allowed = true; vi.mocked(surface.askCliCard).mockClear();
  let output = '';
  vi.spyOn(process, 'cwd').mockReturnValue(project);
  const writes = [vi.spyOn(process.stdout, 'write'), vi.spyOn(process.stderr, 'write')];
  writes.forEach(write => write.mockImplementation(((text: string) => { output += text; return true; }) as typeof process.stdout.write));
  try {
    // Public CLI composition loads the real createCliHost and dispatches the real initCommand.
    expect(await cliMain(['init', 'policy', '--scope', 's', '--apply', '--json'])).toBe(78);
    expect(surface.askCliCard).not.toHaveBeenCalled(); expect(output).toContain('PROJECT_ATTACHMENT_DENIED');
    expect((await fs.lstat(project)).mode & 0o777).toBe(0o775);
    expect(await readdir(project)).toEqual([]); expect(await readdir(global)).toEqual([]);
    for (const language of ['en', 'tr']) {
      output = '';
      expect(await cliMain(['init', 'policy', '--scope', 's', '--apply', '--lang', language])).toBe(78);
      const request = vi.mocked(surface.askCliCard).mock.calls.at(-1)![0];
      expect(request.initial).toBe('no');
      expect(request.body).toEqual([project, language === 'en'
        ? 'Only this folder: remove write permission for the group and others. Nothing inside the folder changes.'
        : 'Yalnız bu klasör: grubun ve diğer hesapların yazma izni kaldırılır. Klasörün içindekiler değişmez.',
      language === 'en' ? 'Folder permission: 0775 → 0755' : 'Klasör izni: 0775 → 0755']);
      expect(output).toContain('chmod go-w .'); expect(output).toContain('deckent init');
      expect(output).toContain(language === 'en' ? "This is the person's decision." : 'Bu karar kişiye aittir.');
      expect((await fs.lstat(project)).mode & 0o777).toBe(0o775);
      expect(await readdir(project)).toEqual([]); expect(await readdir(global)).toEqual([]);
    }
  } finally { writes.forEach(write => write.mockRestore()); streams.forEach((stream, index) => { const descriptor = descriptors[index]; if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor); else Reflect.deleteProperty(stream, 'isTTY'); }); }
});
it.skipIf(process.platform !== 'linux')('ATTACH owner repair pins the folder and witness across the answer; never follows replacements or recurses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-permission-')); roots.push(root);
  const folder = join(root, 'folder'), child = join(folder, 'child'); await mkdir(folder); await mkdir(child); await fs.chmod(child, 0o777);
  const authorize = vi.fn(async () => {}), confirm = vi.fn(async () => true);
  for (const mode of [0o775, 0o777]) {
    await fs.chmod(folder, mode);
    await expect(prepareAttachmentDirectory(folder, authorize)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    await expect(prepareAttachmentDirectory(folder, async () => { throw new Error('no witness'); }, confirm)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    expect(confirm).not.toHaveBeenCalled();
    await expect(prepareAttachmentDirectory(folder, authorize, async () => false)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    expect((await fs.lstat(folder)).mode & 0o777).toBe(mode); expect(await readdir(folder)).toEqual(['child']);
    await prepareAttachmentDirectory(folder, authorize, confirm);
    expect((await fs.lstat(folder)).mode & 0o777).toBe(0o755); expect((await fs.lstat(child)).mode & 0o777).toBe(0o777);
    confirm.mockClear();
  }
  await fs.chmod(folder, 0o775);
  let afterCalls = 0;
  await expect(prepareAttachmentDirectory(folder, async () => { if (++afterCalls === 3) throw new Error('witness lost after chmod'); }, async () => true)).rejects.toThrow('witness lost after chmod');
  expect((await fs.lstat(folder)).mode & 0o777).toBe(0o755); expect(await readdir(folder)).toEqual(['child']);
  await fs.chmod(folder, 0o777);
  let calls = 0;
  await expect(prepareAttachmentDirectory(folder, async () => { if (++calls === 2) throw new Error('witness lost'); }, async () => true)).rejects.toThrow('witness lost');
  expect((await fs.lstat(folder)).mode & 0o777).toBe(0o777);
  await expect(prepareAttachmentDirectory(folder, authorize, async () => {
    await rename(folder, join(root, 'original')); await symlink(join(root, 'original'), folder); return true;
  })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
  expect((await fs.lstat(join(root, 'original'))).mode & 0o777).toBe(0o777);
});
it.skipIf(process.platform !== 'linux')('registers only a fresh witnessed first install, keeps an existing source and leaves legacy installs explicit', async () => {
  const base = await mkdtemp(join(tmpdir(), 'deckent-first-registration-')); roots.push(base);
  const env = { HOME: join(base, 'home'), DECKENT_GLOBAL_HOME: join(base, 'global') }, options = { env };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const a = join(base, 'A'), b = join(base, 'B'), c = join(base, 'C');
  for (const root of [a, b, c]) await mkdir(root, { mode: 0o700 });
  for (const key of [...(await loadComposedConfig(a, options)).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  vi.spyOn(localPrincipal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  await applyPolicyTemplateInstallationWithSecretDefault(a, 'source', options);
  const config = await loadComposedConfig(a, options), store = configuredAttachmentStore(config, options);
  const registered = await store.registration();
  expect(registered?.source).toMatchObject({ projectRoot: a, scopeId: 'source' });
  expect((await executeConfiguredProjectAttachment(b, { action: 'offer', scopeId: 'target' }, options)).kind).toBe('ready');
  const before = await snapshotBytes(env.DECKENT_GLOBAL_HOME);
  await fs.chmod(c, 0o775);
  await expect(applyPolicyTemplateInstallationWithSecretDefault(c, 'third', options)).rejects.toMatchObject({
    code: 'PROJECT_ATTACHMENT_DENIED', message: expect.stringContaining('chmod go-w .') });
  expect(await readdir(c)).toEqual([]);
  expect(await snapshotBytes(env.DECKENT_GLOBAL_HOME)).toEqual(before);
  await fs.chmod(c, 0o700);
  await applyPolicyTemplateInstallationWithSecretDefault(c, 'third', options);
  expect(await snapshotBytes(env.DECKENT_GLOBAL_HOME)).toEqual(before);
  expect(await store.registration()).toEqual(registered);
  // Existing installation + no registration remains explicit even on a person's later witnessed init.
  const legacy = join(base, 'legacy'); await mkdir(legacy, { mode: 0o700 });
  const legacyOptions = { env: { ...env, DECKENT_GLOBAL_HOME: join(base, 'legacy-global') } };
  await applyPolicyTemplateInstallation(legacy, 'legacy', legacyOptions);
  vi.stubEnv('DECKENT_GLOBAL_HOME', legacyOptions.env.DECKENT_GLOBAL_HOME);
  await applyPolicyTemplateInstallationWithSecretDefault(legacy, 'legacy', legacyOptions);
  expect(await configuredAttachmentStore(await loadComposedConfig(legacy, legacyOptions), legacyOptions).registration()).toBeNull();
  // Headless init can initialize its own policy but cannot choose a global source without the register witness.
  const headless = join(base, 'headless'); await mkdir(headless, { mode: 0o700 });
  const headlessOptions = { env: { ...env, DECKENT_GLOBAL_HOME: join(base, 'headless-global') } };
  vi.stubEnv('DECKENT_GLOBAL_HOME', headlessOptions.env.DECKENT_GLOBAL_HOME);
  vi.mocked(localPrincipal.attestLocalInteractiveTerminal).mockResolvedValue(false);
  await applyPolicyTemplateInstallationWithSecretDefault(headless, 'headless', headlessOptions);
  expect(await configuredAttachmentStore(await loadComposedConfig(headless, headlessOptions), headlessOptions).registration()).toBeNull();
  const { registerFreshInstallation } = await import('../../../src/composition/core/installation/internal/attachment.js');
  const recovery = policyTemplateRecovery((await platform.observeBootstrapState(headless)).record?.recovery)!;
  const reserved = { ...recovery.reservation!, targetDigest: recovery.globalTarget };
  class EnterpriseCopy extends Error { readonly code = 'AUTHORITY_WITNESS_REQUIRED'; }
  Object.defineProperty(EnterpriseCopy.prototype, Symbol.for('deckent.coded-error'), { value: true });
  const preview = vi.spyOn(ProjectAttachmentApplication.prototype, 'registrationPreview');
  const branded = new EnterpriseCopy(); preview.mockRejectedValue(branded);
  await expect(registerFreshInstallation(headless, 'headless', headlessOptions, reserved)).resolves.toEqual({ status: 'witness-required' });
  const spoof = { code: 'AUTHORITY_WITNESS_REQUIRED' }; preview.mockRejectedValue(spoof);
  await expect(registerFreshInstallation(headless, 'headless', headlessOptions, reserved)).rejects.toBe(spoof);
  preview.mockRestore();
});

it.skipIf(process.platform !== 'linux')('ATTACH review P2 carries location guidance in EN/TR for direct and raced ancestry symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-attachment-link-')); roots.push(root);
  const real = join(root, 'real'), link = join(root, 'link'); await mkdir(real); await symlink(real, link);
  const assertGuidance = async (path: string) => {
    const error: unknown = await captureAttachmentLocation(path).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(DeckentError);
    expect(error).toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED', params: { reason: 'location', path } });
    const failure = error as DeckentError;
    for (const [locale, guidance] of [['en', 'Use a real folder you own'], ['tr', 'Size ait gerçek bir klasör kullanın']] as const) {
      const message = failure.localize!(locale).message;
      expect(message).toContain(guidance); expect(message).toContain(path);
      expect(message).not.toContain('/provider'); expect(message).not.toContain('chmod');
    }
  };
  await assertGuidance(link);
  const stat = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).lstat;
  // The canonical path was checked, but an ancestor becomes a symlink before the no-follow walk.
  vi.mocked(fs.lstat).mockImplementation(async (...args) => args[0] === root
    ? stat(link, args[1]) : stat(...args));
  try { await assertGuidance(real); } finally { vi.mocked(fs.lstat).mockReset(); }
});

it.skipIf(process.platform !== 'linux')('ATTACHDOC: the copied preview command attaches durably and replays with its generated command id', async () => {
  const f = await fixture(), target = await f.make(f.b), preview = await target.app.preview('target');
  let output = '', errors = '';
  const attachCliContext = { root: f.b, env: f.options.env, stdin: { isTTY: true } as NodeJS.ReadStream,
    stdout: { isTTY: true, write: (text: string) => { output += text; } }, stderr: { write: (text: string) => { errors += text; } },
    projectAttachment: async (_root: string, command: import('#domain/index.js').ProjectAttachmentCommand) => {
      if (command.action === 'preview') return target.app.preview(command.scopeId);
      if (command.action === 'apply') return target.app.apply(command.scopeId, command.expect, command.commandId);
      throw new Error('unexpected fixture action');
    } };
  expect(await surfaceCli(['terminal', 'attach', '--scope', 'target', '--preview'], attachCliContext), errors).toBe(0); expect(output).toContain(`Source project: ${f.a}`); expect(output).toContain(`this folder ${f.b}`); expect(output).not.toContain('"planDigest"'); // walk B2: a summary on a TTY
  const args = output.trimEnd().split('\n').at(-1)!.split(' ').slice(1), commandId = args.at(-1)!;
  const confirm = vi.spyOn(cliHuman, 'askCliCard').mockResolvedValue('yes');
  try {
    output = '';
    expect(await surfaceCli(args, attachCliContext), errors).toBe(0);
    expect(confirm).toHaveBeenCalledOnce();
  } finally { confirm.mockRestore(); }
  const persisted = await target.store.attachment();
  expect(persisted).toMatchObject({ scopeId: 'target', commandId });
  expect(await target.app.apply('target', preview.planDigest, commandId)).toMatchObject({ attachment: persisted });
  const again = await target.app.preview('target');
  expect(again.existing).toBe('active');
  expect(await target.app.offer('target')).toEqual({ kind: 'none' });
  await expect(target.app.apply('target', again.planDigest, randomUUID())).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  expect(await target.store.attachment()).toEqual(persisted);
});

it.skipIf(process.platform !== 'linux')('F2: registered-source identity recovery renders distinct EN/TR refusals without writes; source attach failure names the folder locally', async () => {
  const f = await fixture(), before = await snapshotBytes(f.root);
  for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
  vi.stubEnv('TERM', 'dumb');
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(f.a);
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((text: string) => { output += text; return true; }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(((text: string) => { output += text; return true; }) as typeof process.stderr.write);
  for (const choice of ['keep', 'new'] as const) {
    await expect(resolveConfiguredInstallationIdentity(f.a, choice, f.options)).rejects.toBeInstanceOf(DeckentError);
    for (const language of ['en', 'tr']) {
      output = '';
      expect(await cliMain(['init', 'identity', `--${choice}`, '--lang', language])).toBe(78);
      expect(output).toContain('PROJECT_ATTACHMENT_SOURCE_REGISTERED'); expect(output).not.toMatch(/UNKNOWN|beta\.\d|<sourceScope>/u);
      expect(output).toContain(language === 'en' ? 'Nothing was changed' : 'Hiçbir şey değiştirilmedi');
      expect(output).toContain(choice === 'new' ? (language === 'en' ? 'break its project references' : 'proje bağlarını koparır')
        : (language === 'en' ? 'does not repair' : 'onarmaz'));
      expect(output).toContain("deckent terminal attach --relocate --scope source --apply"); expect(output).toContain(language === 'en' ? 'at a terminal' : 'terminal başında');
      expect(output).toContain(language === 'en' ? 'with its own scope in its folder' : 'kendi kapsamında, kendi klasöründe');
      expect(output).toContain('https://github.com/Verhex/deckent-next/blob/main/docs/known-limits');
    }
  }
  expect(await snapshotBytes(f.root)).toEqual(before);
  // Source-only failure: the registered path exists, but its own scope no longer passes inspection.
  const policy = join(f.a, '.deckent/policy.json'), policyBytes = await readFile(policy, 'utf8');
  await writeFile(policy, policyBytes.replaceAll('"source"', '"withdrawn"')); clearConfigCache();
  cwd.mockReturnValue(f.b);
  const refused = await snapshotBytes(f.root);
  for (const language of ['en', 'tr']) {
    output = '';
    expect(await cliMain(['terminal', 'attach', '--scope', 'target', '--preview', '--lang', language])).toBe(78);
    expect(output).toContain('PROJECT_ATTACHMENT_UNAVAILABLE'); expect(output).toContain(f.a);
    expect(output).toMatch(language === 'en' ? /could not be verified.*original source identity/u : /doğrulanamadı.*asıl kimliğini/u);
    expect(output).not.toMatch(/beta\.\d/u);
  }
  expect(await snapshotBytes(f.root)).toEqual(refused);
  const target = await f.make(f.b), error = await target.app.preview('target').catch((error: unknown) => error);
  expect(queryFailure(error).params ?? {}).toEqual({});
  await writeFile(policy, policyBytes); clearConfigCache();
  const current = (await f.selected.store.registration())!, location = current.source.location;
  const changed = { ...current, source: { ...current.source, location: { ...location, device: String(BigInt(location.device) + 1n) } } };
  await f.selected.store.hold(() => f.selected.store.write(current, changed)); output = '';
  expect(await cliMain(['terminal', 'attach', '--scope', 'target', '--preview', '--lang', 'en'])).toBe(78);
  expect(output).toContain('PROJECT_ATTACHMENT_CHANGED'); expect(output).toContain(f.a);
  expect(output).toContain("deckent terminal attach --relocate --scope source --apply");
});

/** The registration row's end state, built for the lifecycle row: attached, the model lease granted, the spending template carried, then the lease revoked. */
async function revokedLeaseAttachment() {
  const f = await fixture(), original = await loadConfiguredInstallationIdentity(f.a, f.options), target = await f.make(f.b), preview = await target.app.preview('target');
  const attached = await target.app.apply('target', preview.planDigest, randomUUID()), context = await loadConfiguredScopeContext(f.b, 'target', f.options, 'write');
  const { sourcePath, sourceProfile, on, carried, targetCatalog } = await sourceModel(f);
  await targetCatalog('lease-current', carried.model); await on(f.b, 'target', carried.modelId); expect((await grantConfiguredModelUse(f.b, 'target', f.options)).state).toBe('active');
  const leasedContext = await loadConfiguredScopeContext(f.b, 'target', f.options, 'read');
  await applyConfiguredProviderSpendTemplate(f.b, 'target', { root: f.a, scopeId: 'source' }, f.options); await revokeConfiguredModelUse(f.b, attached.attachment.projectId, f.options);
  return { f, target, attached, original, leasedContext, sourceProfile, sourcePath, sourceBytes: await readFile(sourcePath), installationId: context.installationId };
}
describe.skipIf(process.platform !== 'linux')('shared installation / isolated project context', () => {
  it('registers explicitly, journals one attachment, replays, revokes and never creates a missing source identity', async () => {
    const f = await fixture(), original = await loadConfiguredInstallationIdentity(f.a, f.options), target = await f.make(f.b);
    const preview = await target.app.preview('target'), commandId = randomUUID();
    expect(await target.store.attachment()).toBeNull();
    const attached = await target.app.apply('target', preview.planDigest, commandId);
    expect(attached.status).toBe('attached');
    expect(await loadConfiguredInstallationIdentity(f.b, f.options)).toEqual(original);
    const context = await loadConfiguredScopeContext(f.b, 'target', f.options, 'write');
    const source = await loadConfiguredScopeContext(f.a, 'source', f.options, 'read'), noSideFiles = await closedLedgers(...[context, source].map(item => productResourcePath(item.layout, 'ledger'))); await configuredPolicyTemplateUpgrade(f.b, 'target', f.options, { mode: 'preview', only: 'ai-execution', reason: 'observe' }); await noSideFiles(); // the setup wizard's preview reads both ledgers
    // listProjects from the source lists the attached project (scope read at its own root); with no grant in its policy it is only counted.
    const listed = () => listConfiguredProjects(f.a, { requestId: 'p', input: {}, delivery: { maxResultBytes: 65536 } } as never, 1 << 20, f.options), policyPath = join(f.b, '.deckent/policy.json'), policyBytes = await readFile(policyPath, 'utf8');
    expect(await listed()).toMatchObject({ hidden: 0, projects: [{ scopeId: 'source', current: true }, { root: f.b, scopeId: 'target', current: false, projectId: attached.attachment.projectId }] });
    await writeFile(policyPath, JSON.stringify({ ...JSON.parse(policyBytes), grants: [] })); expect(await listed()).toMatchObject({ hidden: 1, projects: [{ scopeId: 'source' }] }); await writeFile(policyPath, policyBytes);
    expect(context.projectId).not.toBe(source.projectId);
    expect(context.layout.root).toBe(join(f.b, '.deckent'));
    const firstPolicy = JSON.parse(await fs.readFile(join(context.layout.root, 'policy.json'), 'utf8'));
    expect(firstPolicy.grants.filter((rule: { id: string }) => rule.id.startsWith('first-run-mcp-propose-'))).toHaveLength(4);
    expect(firstPolicy.grants.some((rule: { id: string }) => rule.id.startsWith('first-run-mcp-progress-'))).toBe(false);
    expect(context.installationLayout).toEqual(source.layout);
    expect(await target.app.apply('target', preview.planDigest, commandId)).toMatchObject({ status: 'attached', attachment: attached.attachment });
    await exerciseA3AttachedFolder(f, target, context.document);
    // Retained crash prefix: earlier resources published, the last attachment publication and journal commit unfinished.
    await withInstallationJournal(f.b, { timeoutMs: 2000 }, async journal => {
      const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
      await journal.write(observed, { ...record, phase: 'pending', blockers: ['POLICY_TEMPLATE_NOT_APPLIED'],
        resources: record.resources.map(resource => ({ ...resource, state: resource.resource === 'projectAttachment' ? 'pending' : 'published' })) });
    });
    expect(await wizardWitness(f.b, f.root, f.options)).toEqual({ witness: null, history: 'BOOTSTRAP_INSTALLATION_INCOMPLETE' }); // A3-K1: a pending transaction is no history
    await rm(join(f.b, '.deckent/project-attachment.json'));
    const active = await target.store.registration();
    await target.store.hold(() => target.store.write(active, { ...active!, entries: active!.entries.map(entry => ({ ...entry, state: 'pending' })) }));
    await expect(loadConfiguredInstallationIdentity(f.b, f.options)).rejects.toMatchObject({ code: 'BOOTSTRAP_INSTALLATION_INCOMPLETE' });
    await (await f.make(f.b)).app.apply('target', preview.planDigest, commandId);
    expect(await loadConfiguredInstallationIdentity(f.b, f.options)).toEqual(original);
    const { sourcePath, authored, sourceProfile, binding, on, carried, targetCatalog, sourceCatalog } = await sourceModel(f);
    // K5: the source's catalog carries the model (channel and model on), and the target's ledger holds it retired while its activation row
    // is on. The grant has no witness port, so its carried register stops; the pending lease and the project keys written before it stay
    // (its existing failure at that point).
    await targetCatalog('k5-current', carried.model);
    await on(f.b, 'target', carried.modelId);
    const retired: typeof carried.model = { ...carried.model, lifecycle: { ...carried.model.lifecycle, state: 'retired', retiredOn: '2026-01-01', retireNotBefore: '2026-01-01' } };
    await targetCatalog('k5-retired', retired);
    await expect.soft(grantConfiguredModelUse(f.b, 'target', f.options)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    const half = JSON.parse(await readFile(join(f.b, '.deckent/config.json'), 'utf8')) as Record<string, unknown> & { provider_invocation_profiles?: { profiles: { scopeId: string }[] } };
    expect.soft((await target.store.registration())?.entries.map(entry => entry.modelLease?.state)).toContain('pending');
    expect.soft([half['schema_version'], half['provider_catalog'], half['provider_invocation_profiles']?.profiles.some((row: { scopeId: string }) => row.scopeId === 'target')])
      .toEqual([6, authored['provider_catalog'], true]);
    // The person registers the model current at a terminal (witnessed); the same grant then continues and completes.
    await targetCatalog('k5-current-again', carried.model);
    // 206: the grant is interrupted after its carried register completed (its activation step fails once), and the target then retires the
    // model again with its row on. The re-run reads that register's receipt first: a changed source row under the same command id is a
    // command conflict (lease stays pending, target catalog rows and receipts unchanged); the unchanged row replays (no new receipt) and the
    // later retirement stays.
    const interrupted = vi.spyOn(ModelActivationApplication.prototype, 'admit').mockRejectedValueOnce(new Error('interrupted'));
    try { await expect.soft(grantConfiguredModelUse(f.b, 'target', f.options)).rejects.toThrow('interrupted'); } finally { interrupted.mockRestore(); }
    await targetCatalog('k5-retired-again', retired);
    const targetView = async () => { const db = openSqliteLedger(join(f.b, '.deckent/state/ledger.db'), (await loadComposedConfig(f.b, f.options)).storage.sqlite, 'forbid');
      try { return ['model_catalog_models', 'model_catalog_receipts'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all()); } finally { db.close(); } };
    const reRetired = await targetView();
    await sourceCatalog('k5-source-changed', { ...carried.model, displayName: 'Changed name' });
    await expect.soft(grantConfiguredModelUse(f.b, 'target', f.options)).rejects.toMatchObject({ code: 'MODEL_CATALOG_COMMAND_CONFLICT' });
    expect.soft((await target.store.registration())?.entries.map(entry => entry.modelLease?.state)).toContain('pending');
    expect.soft(await targetView()).toEqual(reRetired);
    await sourceCatalog('k5-source-restored', carried.model);
    const granted = await grantConfiguredModelUse(f.b, 'target', f.options);
    expect(granted.state).toBe('active');
    expect.soft(await targetView()).toEqual(reRetired);
    await targetCatalog('k5-current-last', carried.model); // the person registers it current again for the lifecycle steps below (a new lease)
    const leasedContext = await loadConfiguredScopeContext(f.b, 'target', f.options, 'read');
    const leased = configuredModelProfiles(leasedContext.config).find(profile => profile.scopeId === 'target')!;
    expect(leased.schemaVersion).toBe(3);
    expect((await resolveConfiguredModelUse(f.b, leased, leasedContext.principal, f.options))?.sourceProfile).toEqual(sourceProfile);
    // One display opening keeps source and target inputs separate, while repeating each model-use authorization.
    const loads = vi.spyOn(platform, 'loadConfig'), policies = vi.spyOn(FilePolicySource.prototype, 'load');
    const opening = await openModelInspection(f.b, 'target', f.options);
    for (let check = 0; check < 3; check++) expect((await resolveConfiguredModelUse(f.b, leased, leasedContext.principal, f.options, opening))?.sourceProfile).toEqual(sourceProfile);
    expect(loads).toHaveBeenCalledTimes(2); expect(policies).toHaveBeenCalledTimes(2);
    loads.mockRestore(); policies.mockRestore();
    await expect(resolveConfiguredModelUse(f.b, leased, { ...leasedContext.principal, scopeIds: ['other'] }, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    // A native chat turn runs as the person's MCP workload (turn.ts withMcpPrincipal): the attachment admits the person it acts for, the principal stays the workload.
    const workload = await withMcpPrincipal(() => loadConfiguredScopeContext(f.b, 'target', f.options, 'write'));
    expect(workload.principal.issuer).toBe(`${leasedContext.principal.issuer}/mcp`);
    expect((await withMcpPrincipal(() => resolveConfiguredModelUse(f.b, leased, workload.principal, f.options)))?.sourceProfile).toEqual(sourceProfile);
    await carryConfiguredModelActivation(f.a, { schemaVersion: 1, scopeId: 'source', commandId: 'source-inactive', action: 'deactivate',
      reference: sourceProfile.reference, expectedBinding: binding.binding, expectedRevision: 1 }, f.options);
    await expect(resolveConfiguredModelUse(f.b, leased, leasedContext.principal, f.options)).rejects.toMatchObject({ code: 'MODEL_USE_NOT_ACTIVE' });
    await expect(resolveConfiguredModelUse(f.b, leased, leasedContext.principal, f.options, opening)).rejects.toMatchObject({ code: 'MODEL_USE_NOT_ACTIVE' });
    opening.dispose();
    await witnessedModelActivation('carryConfiguredModelActivation', f.a, f.options, { schemaVersion: 1, scopeId: 'source', commandId: 'source-reactivate', action: 'activate',
      reference: sourceProfile.reference, catalogRevision: binding.catalogRevision, expectedBinding: binding.binding, expectedRevision: 2 });
    await expect(resolveConfiguredModelUse(f.b, leased, { ...leasedContext.principal, issuer: 'foreign-person' }, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_PERSON_MISMATCH' });
    const sourceBytes = await readFile(sourcePath);
    expect((await applyConfiguredProviderSpendTemplate(f.b, 'target', { root: f.a, scopeId: 'source' }, f.options)).status).toBe('created');
    const account = await inspectConfiguredProviderSpendAccount(f.b, { schemaVersion: 1, scopeId: 'target', current: true }, f.options);
    expect(account.checkpoint?.account).toMatchObject({ budget: { scopeId: 'target', limitMinorUnits: 2500, revision: 1 }, reservedMinorUnits: 0, settledExactMinorUnits: '0' });
    expect((await applyConfiguredProviderSpendTemplate(f.b, 'target', { root: f.a, scopeId: 'source' }, f.options)).status).toBe('preserved');
    expect((await inspectConfiguredProviderSpendAccount(f.b, { schemaVersion: 1, scopeId: 'target', current: true }, f.options)).checkpoint).toEqual(account.checkpoint);
    await revokeConfiguredModelUse(f.b, attached.attachment.projectId, f.options);
    await expect(resolveConfiguredModelUse(f.b, leased, leasedContext.principal, f.options)).rejects.toMatchObject({ code: 'MODEL_USE_REVOKED' });
    await expect(inspectConfiguredModelActivation(f.b, { schemaVersion: 1, scopeId: 'target', reference: leased.reference }, f.options)).rejects.toMatchObject({ code: 'MODEL_USE_REVOKED' });
    expect(await loadConfiguredInstallationIdentity(f.b, f.options)).toEqual(original);
    expect(await readFile(sourcePath)).toEqual(sourceBytes);
    await expect(attachmentLifecycle(await loadComposedConfig(f.a, f.options), f.options).assert()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_SOURCE_REGISTERED' });
    await expect(attachmentLifecycle(await loadComposedConfig(f.b, f.options), f.options).assert()).resolves.toBeUndefined();
  });
  it.each(['v1', 'v2'] as const)('model use is granted and revoked in a v3 registration with a %s reference; a revoked lease stops the model until the person restores it', async (version, context) => {
    const f = await fixture(), disk = await filesystem.inspectFilesystemIdentity(f.b); if (version === 'v2' && disk.status !== 'available') return context.skip('this filesystem has no identity of its own'); const { app, store } = await f.make(f.b), { attachment } = await app.apply('target', (await app.preview('target')).planDigest, randomUUID());
    await loadConfiguredScopeContext(f.b, 'target', f.options, 'write'); const { sourceProfile, on, carried, targetCatalog } = await sourceModel(f);
    await targetCatalog('lease-current', carried.model); await on(f.b, 'target', carried.modelId); const path = productResourcePath(store.global, 'installationRegistration');
    // The records as the repair of a new device number leaves them.
    await store.hold(async () => {
      const before = (await store.registration())!, { lineage } = readableInstallationRegistrationSchema.parse(registrationV3Fixture) as { lineage?: object }, filesystemIdentity = disk.status === 'available' ? disk.identity : null;
      const next = version === 'v1' ? attachment : { ...attachment, schemaVersion: 2, location: { ...attachment.location, filesystemIdentity } };
      await store.writeTarget(before, (await store.attachment())!, next as ReadableProjectAttachment, readableInstallationRegistrationSchema.parse({ ...before, schemaVersion: 3, lineage: { ...lineage, filesystemIdentity, headDevice: attachment.location.device, pastDevices: [] },
        entries: [{ ...before.entries[0], attachment: next }] }));
    });
    const record = async () => JSON.parse(await readFile(path, 'utf8')) as ReadableInstallationRegistration & { schemaVersion: number }, before = await record(), bytes = await readFile(path);
    await writeFile(path, JSON.stringify({ ...before, schemaVersion: 4 })); // a format this version does not know
    for (const work of [() => grantConfiguredModelUse(f.b, 'target', f.options), () => revokeConfiguredModelUse(f.b, attachment.projectId, f.options)]) await expect(work()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
    await writeFile(path, bytes);
    await expect(grantConfiguredModelUse(f.b, 'target', f.options, undefined, { attachment: { ...attachment, commandId: randomUUID() } })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
    const witness = vi.mocked(localPrincipal.attestLocalInteractiveTerminal); witness.mockResolvedValue(false);
    await expect(grantConfiguredModelUse(f.b, 'target', f.options)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' }); expect(await readFile(path)).toEqual(bytes); witness.mockResolvedValue(true);
    const lease = await grantConfiguredModelUse(f.b, 'target', f.options); expect(lease.state).toBe('active');
    expect(await record()).toEqual({ ...before, entries: [{ ...before.entries[0], modelLease: lease }] });
    const seen = await loadConfiguredScopeContext(f.b, 'target', f.options, 'read'), leased = configuredModelProfiles(seen.config).find(profile => profile.scopeId === 'target')!;
    const use = () => resolveConfiguredModelUse(f.b, leased, seen.principal, f.options);
    expect((await use())?.sourceProfile).toEqual(sourceProfile);
    witness.mockResolvedValue(false); await expect(revokeConfiguredModelUse(f.b, attachment.projectId, f.options)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' }); expect((await use())?.sourceProfile).toEqual(sourceProfile); witness.mockResolvedValue(true);
    expect(await executeConfiguredProjectAttachment(f.b, { action: 'lease-revoke', projectId: attachment.projectId }, f.options)).toMatchObject({ status: 'lease-revoked' });
    expect(await record()).toEqual({ ...before, entries: [{ ...before.entries[0], modelLease: { ...lease, state: 'revoked' } }] });
    await expect(use()).rejects.toMatchObject({ code: 'MODEL_USE_REVOKED' }); await expect(grantConfiguredModelUse(f.b, 'target', f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    // Given back: the person's restore of what the preview showed, in the record's own format, under a new lease.
    const shown = await (await configuredProjectAttachment(f.b, f.options)).preview('target'), restore = { action: 'restore', projectId: attachment.projectId, expect: shown.planDigest }; expect(shown.existing).toBe('revoked');
    const again = (await executeConfiguredProjectAttachment(f.b, restore, f.options) as { modelLease: typeof lease }).modelLease; expect(again.leaseId).not.toBe(lease.leaseId);
    const given = { ...before, entries: [{ ...before.entries[0], restoreDigest: shown.planDigest, preparationDigest: shown.preparation!.digest, modelLease: again }] }; expect(await record()).toEqual(given);
    await expect(use()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' }); const fresh = configuredModelProfiles((await loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).config).find(profile => profile.scopeId === 'target')!;
    expect((await resolveConfiguredModelUse(f.b, fresh, seen.principal, f.options))?.sourceProfile).toEqual(sourceProfile); await executeConfiguredProjectAttachment(f.b, restore, f.options); expect(await record()).toEqual(given);
  });
  // One attached installation goes through the steps in order: as one case they took 12.4 to 20.4 s on hosted runners, and over 30 s on a slow one.
  describe('the attached installation', () => {
    let state: AttachedLifecycle | undefined, sourceState: Awaited<ReturnType<typeof snapshotBytes>>; const kept: string[] = []; afterAll(async () => { await Promise.all(kept.map(root => rm(root, { recursive: true, force: true }))); });
    const step = orderedSteps('attached installation', () => { if (state) personAtTerminal(state.leasedContext.config); }); // the reset after each case takes it away
    step('is attached, leased and then revoked', async () => { state = await revokedLeaseAttachment(); kept.push(...roots.splice(0)); });
    step('backs up, moves and restores without touching the source or its identity, and never through a clone', async () => { sourceState = await exerciseAttachedBackup(state!); });
    step('is detached and given back only under a fresh preview', async () => { await exerciseAttachedLease(state!, sourceState); });
    step('is uninstalled and recovered from its own backup without touching the source or its identity', async () => { await exerciseAttachedRemoval(state!, sourceState); });
  });
  it('recovers a pending reservation with the same command and rejects scope, principal, drift, symlink and concurrent attachment', async () => {
    const f = await fixture(), target = await f.make(f.b, true), preview = await target.app.preview('target'), commandId = randomUUID();
    await expect(target.app.apply('target', preview.planDigest, commandId)).rejects.toThrow('injected before installer');
    expect((await target.store.registration())?.entries[0]?.state).toBe('pending');
    const recovery = await f.make(f.b);
    expect((await recovery.app.preview('target')).existing).toBe('pending');
    await expect(recovery.app.apply('other-scope', preview.planDigest, commandId)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
    const attached = await recovery.app.apply('target', preview.planDigest, commandId);
    await expect(loadConfiguredScopeContext(f.b, 'other-scope', f.options, 'write')).rejects.toBeDefined();
    const registry = await recovery.store.registration();
    const altered = { ...registry!, source: { ...registry!.source, owner: { issuer: 'other', subject: 'other' } } };
    await recovery.store.hold(() => recovery.store.write(registry, altered));
    await expect(recovery.app.preview('target')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    await recovery.store.hold(() => recovery.store.write(altered, registry!));
    // Another person's attachment never lends this requester its source: the scoped context checks the requester, not the stored owner.
    const attachmentPath = productResourcePath(recovery.store.layout, 'projectAttachment'), attachmentBytes = await readFile(attachmentPath), foreign = { issuer: 'other', subject: 'other' };
    const foreignRegistry = { ...registry!, entries: registry!.entries.map(entry => ({ ...entry, attachment: { ...entry.attachment, actor: foreign } })) };
    await writeFile(attachmentPath, JSON.stringify({ ...JSON.parse(attachmentBytes.toString('utf8')) as object, actor: foreign }));
    await recovery.store.hold(() => recovery.store.write(registry, foreignRegistry));
    await expect(loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_PERSON_MISMATCH' });
    await recovery.store.hold(() => recovery.store.write(foreignRegistry, registry!)); await writeFile(attachmentPath, attachmentBytes);
    await expect(loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).resolves.toBeDefined();
    // Same person, same target membership: only the source scope membership is withdrawn, and the requester's source check refuses with no write.
    const sourcePolicy = productResourcePath((await loadComposedConfig(f.a, f.options)).productLayout, 'policy'), policyBytes = await readFile(sourcePolicy);
    await writeFile(sourcePolicy, policyBytes.toString('utf8').replaceAll('"source"', '"source-withdrawn"')); clearConfigCache();
    const targetBefore = await snapshotBytes(f.b);
    await expect(loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_UNAVAILABLE' });
    expect(await snapshotBytes(f.b)).toEqual(targetBefore);
    await writeFile(sourcePolicy, policyBytes); clearConfigCache();
    await expect(loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).resolves.toBeDefined();
    // Q1 stage 10: the person's decision on the target re-reads its full context at the final authority check: the same withdrawal, made after the
    // verified context's first engine check (at its receipt read), refuses there and leaves the approval pending.
    const tc = await loadComposedConfig(f.b, f.options), me = adapterIndex.readLocalOsIdentity(), now = Date.now(), ledger = await platform.inspectProductFile(tc.productLayout, 'ledger', ['-wal', '-shm', '-journal']);
    const integrity = await adapterIndex.openLocalIntegrityAuthority(tc.productLayout, tc.approvals.keyFile, true), journal = adapterIndex.openSqliteApprovalStore(ledger, tc.storage.sqlite);
    const pending = (() => { try { return requestTaskApproval(journal.store, integrity, { scopeId: 'target', runId: 'run', taskId: 'task', requester: { id: me.id, issuer: me.issuer, subject: me.subject },
      actionDigest: 'a'.repeat(64), policyRevision: 'p', summary: 'task', createdAt: now, expiresAt: now + 600_000 }); } finally { journal.close(); } })();
    const { configuredApproval } = await import('#composition/core/approvals/index.js'), scoped = await import('#composition/core/scoped-request/index.js'), verified = scoped.loadConfiguredScopeContext, replayed = Reflect.get(ApprovalApplication.prototype, 'replayed') as (...args: unknown[]) => Promise<unknown>;
    let armed = false; personEffectWitness.allowed = true; for (const name of [...tc.cli.agentEnvironment, 'CI']) vi.stubEnv(name, '');
    vi.spyOn(scoped, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => { const verifiedContext = await verified(...args); armed = true; return verifiedContext; });
    vi.spyOn(ApprovalApplication.prototype as never, 'replayed').mockImplementation(async function (this: unknown, ...args: unknown[]) { const result = await replayed.apply(this, args);
      if (armed) { armed = false; await writeFile(sourcePolicy, policyBytes.toString('utf8').replaceAll('"source"', '"source-withdrawn"')); clearConfigCache(); } return result; });
    await expect(configuredApproval(f.b, 'decide', { schemaVersion: 1, scopeId: 'target', approvalId: pending.request.approvalId, commandId: 'source-withdrawn', expectedRevision: 0,
      decision: 'allow', reason: 'Reviewed' }, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_UNAVAILABLE' });
    const after = adapterIndex.openSqliteApprovalStore(ledger, tc.storage.sqlite); try { expect(after.store.load('target', pending.request.approvalId)?.revision).toBe(0); } finally { after.close(); }
    await writeFile(sourcePolicy, policyBytes); clearConfigCache(); resetCaseMocks();
    const third = join(f.root, 'C'); await mkdir(third, { mode: 0o700 });
    const next = await f.make(third), plan = await next.app.preview('third');
    const results = await Promise.allSettled([next.app.apply('third', plan.planDigest, randomUUID()), next.app.apply('third', plan.planDigest, randomUUID())]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const link = join(f.root, 'link'); await symlink(f.b, link);
    await expect(captureAttachmentLocation(link)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    await expect(f.make(link)).rejects.toMatchObject({ code: 'BOOTSTRAP_STATE_UNSAFE' });
    expect((await recovery.store.registration())?.entries.find(entry => entry.attachment.projectId === attached.attachment.projectId)?.state).toBe('active');
    // A live WAL contains the newest company pin. Preview must consume it without changing any source byte or sidecar.
    const sourceConfig = await loadComposedConfig(f.a, f.options), db = openSqliteLedger(join(f.a, '.deckent/state/ledger.db'), sourceConfig.storage.sqlite, 'forbid');
    const sourceApp = await configuredProjectAttachment(third, f.options);
    try {
      db.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run('foreign');
      db.prepare('INSERT INTO scope_registry(scope_id,company_id,origin) VALUES(?,?,?) ON CONFLICT(scope_id) DO UPDATE SET company_id=excluded.company_id').run('source', 'foreign', 'admission');
      const before = await snapshotBytes(f.a);
      await expect(sourceApp.preview('third')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_UNAVAILABLE' });
      expect(await snapshotBytes(f.a)).toEqual(before);
      db.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run(sourceConfig.company.id);
      db.prepare('UPDATE scope_registry SET company_id=? WHERE scope_id=?').run(sourceConfig.company.id, 'source');
      const healthy = await snapshotBytes(f.a);
      await expect(sourceApp.preview('third')).resolves.toMatchObject({ scopeId: 'third' });
      expect(await snapshotBytes(f.a)).toEqual(healthy);
    } finally { db.close(); }
    for (const key of [...sourceConfig.cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined); // a person's terminal: no agent or CI marker
    const witness = vi.spyOn(localPrincipal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    try {
      const installationId = (await loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).installationId;
      const movedTarget = join(f.root, 'B-moved'); await rename(f.b, movedTarget);
      await expect(loadConfiguredInstallationIdentity(movedTarget, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
      await relocateConfiguredProjectAttachment(movedTarget, 'target', f.options); f.b = movedTarget;
      expect((await loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).installationId).toBe(installationId);
      const sourceSet = join(f.root, 'source-before-move');
      await executeConfiguredBackup(f.a, { schemaVersion: 1, action: 'create', scopeId: 'source', set: sourceSet }, 'fixture-source-move', f.options);
      await executeConfiguredBackup(f.a, { schemaVersion: 1, action: 'restore', scopeId: 'source', set: sourceSet, target: f.a, confirmTarget: f.a }, 'fixture-source-move', f.options);
      const movedSource = join(f.root, 'A-moved'); await rename(f.a, movedSource);
      await expect(loadConfiguredInstallationIdentity(f.b, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_UNAVAILABLE' });
      await relocateConfiguredProjectAttachment(movedSource, 'source', f.options); f.a = movedSource;
      expect((await loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).installationId).toBe(installationId);
    } finally { witness.mockRestore(); vi.unstubAllEnvs(); }
    const publicApp = await configuredProjectAttachment(f.b, f.options);
    await expect(publicApp.revoke(attached.attachment.projectId)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    const broken = new FileProjectAttachmentStore((await loadComposedConfig(f.b, f.options)).productLayout, f.options, 1, 100);
    await expect(broken.registration()).rejects.toBeDefined();
    await writeFile(join(f.b, '.deckent/project-attachment.json'), '{}', { mode: 0o600 });
    await expect(loadConfiguredInstallationIdentity(f.b, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_INVALID' });
  });
});

function readerFixture() { return readableInstallationRegistrationSchema.parse(structuredClone(registrationV3Fixture)); }
const jsonSize = (value: unknown) => Buffer.byteLength(platform.serializeJsonDocument(value));

it.skipIf(process.platform !== 'linux')('holds registration before identity on a witnessed v3 source move, then completes public attach', async () => {
  vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available',
    identity: registrationV3Fixture.source.location.filesystemIdentity });
  const f = await fixture(), attached = await f.make(f.b), initial = await attached.app.preview('target');
  await attached.app.apply('target', initial.planDigest, randomUUID());
  const registrationPath = productResourcePath(f.selected.store.global, 'installationRegistration');
  const original = await readFile(registrationPath), existing = (await f.selected.store.registration())!;
  const config = await loadComposedConfig(f.a, f.options);
  const initialIdentity = join(productResourcePath(config.productLayout, 'installationIdentity'), 'identity.json');
  const v3 = await readFile(initialIdentity), raw = JSON.parse(v3.toString());
  const { canonicalRoot, device, inode, machineDigest } = raw.binding;
  const legacy = Buffer.from(JSON.stringify({ ...raw, binding: { schemaVersion: 1, machineDigest, canonicalRoot, device, inode } }));
  await writeFile(initialIdentity, legacy);
  expect(await loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).toMatchObject({ installationId: existing.source.installationId });
  expect(await readFile(initialIdentity)).toEqual(legacy);
  expect(await readFile(registrationPath)).toEqual(original);
  await writeFile(initialIdentity, v3);
  for (const key of [...config.cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  personEffectWitness.allowed = true;
  const moved = join(f.root, 'A-moved');
  await rename(f.a, moved);
  const identity = join(moved, '.deckent/installation-identity/identity.json'), before = await readFile(identity);
  expect(JSON.parse(before.toString()).binding.schemaVersion).toBe(3);
  const renameFile = fs.rename;
  const actual = await vi.importActual<typeof fs>('node:fs/promises');
  const injected = vi.mocked(renameFile).mockImplementation(async (from, to) => {
    if (await landsAt(to, registrationPath)) {
      expect((await fs.lstat(registrationPath + '.write-lock')).isDirectory()).toBe(true);
      expect((await fs.lstat(join(moved, '.deckent/installation-identity.write-lock'))).isDirectory()).toBe(true);
      expect(await readFile(identity)).toEqual(before);
      throw Object.assign(new Error('injected registration publication failure'), { code: 'EIO' });
    }
    return actual.rename(from, to);
  });
  await expect(relocateConfiguredProjectAttachment(moved, 'source', f.options)).rejects.toBeDefined();
  expect(injected.mock.calls.some(([, to]) => String(to).endsWith(`/${basename(registrationPath)}`))).toBe(true);
  expect(await readFile(registrationPath)).toEqual(original);
  expect(await readFile(identity)).toEqual(before);
  injected.mockReset().mockImplementation(actual.rename);
  injected.mockImplementation(async (from, to) => {
    if (to === identity) throw Object.assign(new Error('injected after registration publication'), { code: 'EIO' });
    return actual.rename(from, to);
  });
  await expect(relocateConfiguredProjectAttachment(moved, 'source', f.options)).rejects.toBeDefined();
  expect(await readFile(identity)).toEqual(before);
  expect(await f.selected.store.registration()).toMatchObject({ schemaVersion: 3, source: { projectRoot: moved } });
  await expect(loadConfiguredInstallationIdentity(f.b, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_UNAVAILABLE' });
  injected.mockReset().mockImplementation(actual.rename);
  await expect(relocateConfiguredProjectAttachment(moved, 'source', f.options)).resolves.toMatchObject({ installationId: existing.source.installationId });
  expect(await loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).toMatchObject({ installationId: existing.source.installationId });
  const third = join(f.root, 'C');
  await mkdir(third, { mode: 0o700 });
  const preview = await (await configuredProjectAttachment(third, f.options)).preview('third');
  await expect(executeConfiguredProjectAttachment(third, { action: 'apply', scopeId: 'third', expect: preview.planDigest, commandId: randomUUID() }, f.options))
    .resolves.toMatchObject({ status: 'attached', installationId: existing.source.installationId });
  expect(await loadConfiguredScopeContext(third, 'third', f.options, 'read')).toMatchObject({ installationId: existing.source.installationId });
  await checkCurrentTarget(f.b, f.options, registrationPath, existing.entries[0]!.attachment.projectId, third);
});

it.skipIf(process.platform !== 'linux')('a governed source write finishes a device-only half write using fresh lineage evidence; A2 reconciles the source first, a scoped terminal write reopens the exact L2 pair and a policy withdrawn after source publication stops before local publication', async () => {
  vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available',
    identity: registrationV3Fixture.source.location.filesystemIdentity });
  const f = await fixture(), config = await loadComposedConfig(f.a, f.options);
  const history = await prepareRebindHistory(config);
  const registrationPath = productResourcePath(f.selected.store.global, 'installationRegistration');
  const identity = join(productResourcePath(config.productLayout, 'installationIdentity'), 'identity.json');
  const record = JSON.parse(await readFile(identity, 'utf8'));
  const { machineDigest, canonicalRoot, inode } = record.binding;
  const legacy = Buffer.from(JSON.stringify({ ...record, binding: { schemaVersion: 1, machineDigest, canonicalRoot, inode, device: '0' } }));
  await writeFile(identity, legacy);
  const registration = (await f.selected.store.registration())!;
  await f.selected.store.hold(() => f.selected.store.write(registration, { ...registration, source: {
    ...registration.source, location: { ...registration.source.location, device: '0' },
  } }));
  const actual = await vi.importActual<typeof fs>('node:fs/promises');
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (to === identity) throw Object.assign(new Error('injected identity publication failure'), { code: 'EIO' });
    return actual.rename(from, to);
  });
  await expect(loadConfiguredScopeContext(f.a, 'source', f.options, 'write')).rejects.toBeDefined();
  expect(await readFile(identity)).toEqual(legacy);
  const ahead = readableInstallationRegistrationSchema.parse(JSON.parse(await readFile(registrationPath, 'utf8')));
  expect(ahead).toMatchObject({ schemaVersion: 3, lineage: { headDevice: registration.source.location.device } });
  expect(ahead.schemaVersion === 3 && ahead.lineage!.fromBinding).not.toBe(ahead.schemaVersion === 3 && ahead.lineage!.toBinding);
  await checkPartial(history, ahead.schemaVersion === 3 && ahead.lineage!.headIntentId, canonicalRoot);
  vi.mocked(fs.rename).mockReset().mockImplementation(actual.rename);
  const configPath = config.productLayout.bootstrapConfigPath;
  const authored = JSON.parse(await readFile(configPath, 'utf8'));
  await writeFile(configPath, JSON.stringify({ ...authored, terminal: { ...authored.terminal, autostartService: false } }));
  clearConfigCache();
  vi.spyOn(process, 'cwd').mockReturnValue(f.a);
  for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
  vi.stubEnv('TERM', 'xterm');
  const input = Object.assign(new PassThrough(), { isTTY: true });
  input.write('/status\n/exit\n');
  let output = '';
  const screen = Object.assign(new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } }), { isTTY: true });
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as NodeJS.ReadStream);
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(screen as NodeJS.WriteStream);
  vi.spyOn(process, 'stderr', 'get').mockReturnValue(screen as NodeJS.WriteStream);
  expect(await cliMain(['terminal', 'status', '--json']), output).toBe(0); // the new device number stops no reader, and a reader records nothing
  expect(await readFile(identity)).toEqual(legacy);
  output = '';
  const code = await cliMain(['terminal', 'session', '--scope', 'source']);
  input.destroy();
  expect(code, output).toBe(0);
  expect(output).toContain(registration.source.installationId);
  const repaired = JSON.parse(await readFile(identity, 'utf8'));
  expect(repaired.binding).toMatchObject({ schemaVersion: 3, device: registration.source.location.device });
  expect(await readFile(join(productResourcePath(config.productLayout, 'installationIdentity'), 'identity.pre-v3.json'))).toEqual(legacy);
  expect((await history('source')).slice(2)).toMatchObject([{ phase: 'intent' }, { phase: 'succeeded' }]);
  await exerciseA2TerminalReopen();
  resetCaseMocks();
  await checkWitnessedTarget(await renumberingTarget('10'), personEffectWitness);
  await exerciseA2PolicyWithdrawnAfterSource();
});

it.skipIf(process.platform !== 'linux')('preserves source bytes when revoke or detach wins before source repair takes the registration lock; A2 refuses unproved provenance and authority and serializes competing writes, rejecting 104 or byte drift before local publication', async () => {
  vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available',
    identity: registrationV3Fixture.source.location.filesystemIdentity });
  const hold = FileProjectAttachmentStore.prototype.hold;
  for (const action of ['revoke', 'detach'] as const) {
    const f = await fixture(), target = await f.make(f.b), preview = await target.app.preview('target');
    const { attachment } = await target.app.apply('target', preview.planDigest, randomUUID());
    const config = await loadComposedConfig(f.a, f.options), store = f.selected.store;
    const registrationPath = productResourcePath(store.global, 'installationRegistration');
    const directory = productResourcePath(config.productLayout, 'installationIdentity'), identity = join(directory, 'identity.json');
    const record = JSON.parse(await readFile(identity, 'utf8'));
    const { machineDigest, canonicalRoot, inode } = record.binding;
    const legacy = Buffer.from(JSON.stringify({ ...record, binding: { schemaVersion: 1, machineDigest, canonicalRoot, inode, device: '0' } }));
    await writeFile(identity, legacy);
    const registration = (await store.registration())!;
    await store.hold(() => store.writeJoined(registration, { ...registration, schemaVersion: 3, source: {
      ...registration.source, location: { ...registration.source.location, device: '0' },
    } }));
    let bytesAfterRemoval: Buffer | undefined;
    const beforeRepairLock = vi.spyOn(FileProjectAttachmentStore.prototype, 'hold').mockImplementationOnce(async function (
      this: FileProjectAttachmentStore, work: () => Promise<unknown>,
    ) {
      await store.hold(async () => {
        await store.writeRevocation((await store.registration())!, { action, projectId: attachment.projectId });
        bytesAfterRemoval = await readFile(registrationPath);
      });
      return hold.call(this, work);
    });
    try {
      await expect(loadConfiguredScopeContext(f.b, 'target', f.options, 'write')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
      expect(bytesAfterRemoval, action).toBeDefined();
      expect.soft(await readFile(registrationPath), action).toEqual(bytesAfterRemoval);
      expect.soft(await readFile(identity), action).toEqual(legacy);
      await expect.soft(readFile(join(directory, 'identity.pre-v3.json')), action).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { beforeRepairLock.mockRestore(); }
  }
  await exerciseA2RefusalsAndRaces();
});

it.skipIf(process.platform !== 'linux')('recovers the persisted H-back output after another renumber only with the same filesystem evidence; A2 reuses the durable L1 output at 30, rederives a literal interrupted 20/30 pair at 40 and uses the head alone without filesystem identity', async () => {
  const filesystemIdentity = registrationV3Fixture.source.location.filesystemIdentity;
  const observe = vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available', identity: filesystemIdentity });
  const f = await fixture(), { productLayout } = await loadComposedConfig(f.a, f.options);
  const history = await prepareRebindHistory(await loadComposedConfig(f.a, f.options));
  const registrationPath = productResourcePath(f.selected.store.global, 'installationRegistration');
  const directory = productResourcePath(productLayout, 'installationIdentity'), identity = join(directory, 'identity.json');
  const firstCopy = join(directory, 'identity.pre-v3.json'), record = JSON.parse(await readFile(identity, 'utf8'));
  const { canonicalRoot, machineDigest, device, inode } = record.binding;
  const legacy = Buffer.from(JSON.stringify({ ...record, binding: { schemaVersion: 1, machineDigest, canonicalRoot, device, inode } }));
  await writeFile(identity, legacy);
  const actual = await vi.importActual<typeof fs>('node:fs/promises');
  let observedDevice = BigInt(device) + 1n;
  simulateDevices(actual, path => path === productLayout.root ? observedDevice : null);
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (to === identity) throw Object.assign(new Error('injected identity publication failure'), { code: 'EIO' });
    return actual.rename(from, to);
  });
  await expect(loadConfiguredScopeContext(f.a, 'source', f.options, 'write')).rejects.toBeDefined();
  expect(await readFile(identity)).toEqual(legacy);
  expect(await readFile(firstCopy)).toEqual(legacy);
  vi.mocked(fs.rename).mockReset().mockImplementation(actual.rename);
  observedDevice = BigInt(device);
  await expect(loadConfiguredScopeContext(f.a, 'source', f.options, 'write')).resolves.toMatchObject({ installationId: record.installationId });
  const backward = await readFile(registrationPath), result = JSON.parse(backward.toString('utf8'));
  expect((await history('source')).at(-1)).toMatchObject({ phase: 'succeeded', operationId: result.lineage.headIntentId, changedFields: ['source.location'] });
  expect(result).toMatchObject({ source: { location: { device, filesystemIdentity } }, lineage: { headDevice: device, filesystemIdentity } });
  expect(result.lineage.fromBinding).toBe(result.lineage.toBinding);
  expect(await readFile(identity)).toEqual(legacy);

  observedDevice = BigInt(device) + 2n;
  observe.mockResolvedValue({ status: 'available', identity: { ...filesystemIdentity, value: 'f'.repeat(64) } });
  await expect(loadConfiguredScopeContext(f.a, 'source', f.options, 'write')).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
  expect(await readFile(registrationPath)).toEqual(backward);
  expect(await readFile(identity)).toEqual(legacy);
  expect(await readFile(firstCopy)).toEqual(legacy);

  observe.mockResolvedValue({ status: 'available', identity: filesystemIdentity });
  await expect(loadConfiguredScopeContext(f.a, 'source', f.options, 'write')).resolves.toMatchObject({ installationId: record.installationId });
  expect(JSON.parse(await readFile(identity, 'utf8'))).toMatchObject({ installationId: record.installationId,
    binding: { schemaVersion: 3, device: String(observedDevice), filesystemIdentity } });
  expect(JSON.parse(await readFile(registrationPath, 'utf8'))).toMatchObject({
    source: { location: { device: String(observedDevice), filesystemIdentity } },
  });
  expect(await readFile(firstCopy)).toEqual(legacy);
  await exerciseA2DurableL1();
  await exerciseA2HeadWithoutFilesystemIdentity();
});

async function renumberingTarget(previousDevice = '20') {
  const fsid = registrationV3Fixture.source.location.filesystemIdentity;
  const filesystemAt = vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available', identity: fsid });
  const f = await fixture(), target = await f.make(f.b), preview = await target.app.preview('target');
  const { attachment } = await target.app.apply('target', preview.planDigest, randomUUID());
  const sourceConfig = await loadComposedConfig(f.a, f.options), targetConfig = await loadComposedConfig(f.b, f.options);
  const configPath = targetConfig.productLayout.bootstrapConfigPath;
  const projectIdentityPath = join(productResourcePath(targetConfig.productLayout, 'projectIdentity'), 'identity.json');
  const sourceRoot = sourceConfig.productLayout.root;
  const refPath = productResourcePath(targetConfig.productLayout, 'projectAttachment');
  const registryPath = productResourcePath(target.store.global, 'installationRegistration');
  const identityPath = join(productResourcePath(sourceConfig.productLayout, 'installationIdentity'), 'identity.json');
  const store = target.store, original = (await store.registration())!;
  const identity = JSON.parse(await readFile(identityPath, 'utf8'));
  const { machineDigest, canonicalRoot, inode } = identity.binding;
  await writeFile(identityPath, JSON.stringify({ ...identity, binding: { schemaVersion: 1, machineDigest, canonicalRoot, device: '10', inode } }));
  const ref = { ...attachment, location: { ...attachment.location, device: previousDevice } };
  await writeFile(refPath, platform.serializeJsonDocument(ref));
  await store.hold(() => store.write(original, installationRegistrationSchema.parse({ ...original, schemaVersion: 2,
    source: { ...original.source, location: { ...original.source.location, device: '10' } },
    entries: [{ ...original.entries[0], attachment: ref,
      modelLease: { schemaVersion: 1, leaseId: randomUUID(), state: 'active', profiles: [] } }],
  })));
  const actual = await vi.importActual<typeof fs>('node:fs/promises');
  const devices = { source: 20n, target: 20n };
  const observeDevice = (path: unknown) => path === sourceRoot ? devices.source : path === f.b ? devices.target : null;
  simulateDevices(actual, observeDevice);
  const write = () => loadConfiguredScopeContext(f.b, 'target', f.options, 'write');
  const read = () => loadConfiguredScopeContext(f.b, 'target', f.options, 'read');
  const source = () => loadConfiguredScopeContext(f.a, 'source', f.options, 'write');
  const bytes = async () => ({ local: await readFile(refPath, 'utf8'), registry: await readFile(registryPath, 'utf8'), identity: await readFile(identityPath, 'utf8') });
  const failRename = (path: string) => vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (await landsAt(to, path)) throw Object.assign(new Error('fixture publication interruption'), { code: 'EIO' });
    await actual.rename(from, to);
  });
  const restoreRename = () => vi.mocked(fs.rename).mockReset().mockImplementation(actual.rename);
  const localAt = (device: string) => ({ ...ref, location: { ...ref.location, device } });
  const useL1Cap = async () => {
    const reconciled = (await store.registration())!;
    const cap = jsonSize(normalizeAttachmentRegistration(reconciled));
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    await writeFile(configPath, JSON.stringify({ ...config, installation: { ...config.installation, profileMaxBytes: cap } }));
    clearConfigCache();
    return cap;
  };
  return { f, store, fsid, filesystemAt, devices, ref, refPath, registryPath, configPath, projectIdentityPath,
    write, read, source, bytes, failRename, restoreRename, localAt, useL1Cap };
}

/** The afterEach reset, also run where an A2 group below joins an existing declaration (each group builds only the fixture it needs). */
function resetCaseMocks() {
  personEffectWitness.allowed = false;
  vi.restoreAllMocks(); vi.unstubAllEnvs(); clearConfigCache();
  vi.mocked(fs.open).mockReset(); vi.mocked(fs.lstat).mockReset(); vi.mocked(fs.rename).mockReset(); vi.mocked(fs.stat).mockReset();
}

/** A2: a renumbered target reconciles the source first and a scoped terminal write reopens the exact L2 pair (an unrepaired source). */
async function exerciseA2TerminalReopen() {
  resetCaseMocks();
  const r = await renumberingTarget('10');
  const history = await prepareRebindHistory(await loadComposedConfig(r.f.a, r.f.options));
  const targetHistory = await prepareRebindHistory(await loadComposedConfig(r.f.b, r.f.options));
  r.devices.target = 30n;
  const before = await r.bytes();
  await expect(r.read()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: null, history: 'PROJECT_ATTACHMENT_CHANGED' }); // A3-K1: renumbered, not yet repaired
  expect(await r.bytes()).toEqual(before);
  r.filesystemAt.mockImplementation(async path => ({ status: 'available', identity: path === r.f.b ? { ...r.fsid, value: 'foreign' } : r.fsid }));
  await expect(r.write()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  expect(await r.bytes()).toEqual(before);
  r.filesystemAt.mockResolvedValue({ status: 'available', identity: r.fsid });
  const config = JSON.parse(await readFile(r.configPath, 'utf8'));
  await writeFile(r.configPath, JSON.stringify({ ...config, terminal: { ...config.terminal, autostartService: false } }));
  clearConfigCache();
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(r.f.b);
  for (const [key, value] of Object.entries(r.f.options.env)) vi.stubEnv(key, value);
  vi.stubEnv('TERM', 'xterm');
  const input = Object.assign(new PassThrough(), { isTTY: true });
  input.write('/status\n/exit\n');
  let output = '';
  const screen = Object.assign(new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } }), { isTTY: true });
  const stdio = [vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as NodeJS.ReadStream),
    vi.spyOn(process, 'stdout', 'get').mockReturnValue(screen as NodeJS.WriteStream),
    vi.spyOn(process, 'stderr', 'get').mockReturnValue(screen as NodeJS.WriteStream)];
  try {
    expect(await cliMain(['terminal', 'status', '--json'])).toBe(78);
    expect(output).toContain('PROJECT_ATTACHMENT_CHANGED');
    expect(await r.bytes()).toEqual(before);
    output = '';
    expect(await cliMain(['terminal', 'session', '--scope', 'target']), output).toBe(0);
    expect(output).toContain(JSON.parse(before.identity).installationId);
  } finally {
    input.destroy(); cwd.mockRestore(); stdio.forEach(spy => spy.mockRestore()); vi.unstubAllEnvs();
  }
  const done = await r.bytes(), expected = { ...r.localAt('30'), schemaVersion: 2,
    location: { ...r.localAt('30').location, filesystemIdentity: r.fsid } };
  expect(done.local).toBe(JSON.stringify(expected, null, 2) + '\n');
  await checkReconciled(history, targetHistory, JSON.parse(done.registry).lineage.headIntentId, r.ref.projectId);
  expect(JSON.parse(done.registry)).toMatchObject({ source: { location: { device: '20', filesystemIdentity: r.fsid } },
    entries: [{ attachment: expected }], lineage: { headDevice: '20', pastDevices: [] } });
  expect(JSON.parse(done.identity).binding).toMatchObject({ schemaVersion: 3, device: '20' });
  expect(await r.read()).toMatchObject({ projectId: r.ref.projectId });
  expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: (await r.read()).document, history: 'never' }); // A3-K1 form (b): the real A2 L2 repair (v1 -> v2) output gives the full first root through the wizard entry.
  await writeFile(r.refPath, before.local);
  r.devices.target = 40n;
  await expect(r.read()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
  await expect(r.write()).resolves.toMatchObject({ projectId: r.ref.projectId });
  expect(await r.bytes()).toEqual(done);
}

/** A2: one L1 fixture (a second reference, the L1 cap); the interrupted pass ends on the start records, so the other pass reuses it. */
async function exerciseA2DurableL1() {
  resetCaseMocks();
  const r = await renumberingTarget();
  await r.source();
  const withOtherReference = (await r.store.registration())!;
  const entry = withOtherReference.entries[0]!;
  await r.store.hold(async () => {
    const current = (await r.store.registration())!;
    await r.store.writeJoined(current, { ...current, entries: [...current.entries, {
      ...entry, state: 'revoked', attachment: { ...r.localAt('30'), projectId: randomUUID(), commandId: randomUUID(),
        location: { ...r.localAt('30').location, canonicalRoot: join(r.f.root, 'unreachable') } },
    }] });
  });
  const cap = await r.useL1Cap(), start = await r.bytes();
  const expected = (device: string, pastDevices: string[]) => {
    const record = JSON.parse(start.registry);
    record.entries[0].attachment = r.localAt(device);
    record.lineage.pastDevices = pastDevices;
    return { ...start, local: JSON.stringify(r.localAt(device), null, 2) + '\n', registry: JSON.stringify(record, null, 2) + '\n' };
  };
  for (const interruption of [true, false]) {
    expect(await r.bytes(), `L1 pass (interruption: ${interruption}) starts from the start records`).toEqual(start);
    r.devices.source = r.devices.target = 30n;
    r.failRename(r.refPath);
    await expect(r.write()).rejects.toBeDefined();
    expect(await r.bytes()).toEqual(start);
    if (interruption) {
      r.failRename(r.registryPath);
      await expect(r.write()).rejects.toBeDefined();
      expect(await r.bytes()).toEqual({ ...start, local: expected('30', []).local });
      // Keep the literal intermediate L1/30 and E=L1/20 for the next call.
      expect(JSON.parse((await r.bytes()).registry).entries[0].attachment.location.device).toBe('20');
    } else {
      r.restoreRename();
      const publish = FileProjectAttachmentStore.prototype.writeJoined;
      const interrupt = vi.spyOn(FileProjectAttachmentStore.prototype, 'writeJoined').mockImplementationOnce(async function (
        this: FileProjectAttachmentStore, ...args: Parameters<typeof publish>
      ) {
        await publish.call(this, ...args);
        throw new Error('fixture interruption after verified registration commit');
      });
      try { await expect(r.write()).rejects.toBeDefined(); } finally { interrupt.mockRestore(); }
      expect(await r.bytes()).toEqual(expected('30', ['30']));
    }
    r.restoreRename();
    clearConfigCache();
    r.devices.source = r.devices.target = 40n;
    // Two records that differ stop a reader; a new device number alone does not, and a reader records nothing.
    const kept = await r.bytes();
    if (interruption) await expect(r.read()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    else await expect(r.read()).resolves.toMatchObject({ projectId: r.ref.projectId });
    expect(await r.bytes()).toEqual(kept);
    await expect(r.write()).resolves.toMatchObject({ projectId: r.ref.projectId });
    expect(await r.bytes()).toEqual(expected('40', interruption ? ['40'] : ['30', '40']));
    const end = (await r.store.registration())!;
    expect(jsonSize(normalizeAttachmentRegistration(end))).toBe(cap);
    expect(jsonSize(end)).toBeLessThanOrEqual(cap + attachmentRegistrationAllowance(cap));
    // Cycling back to the head drops the last reference to 40 and never inserts the head in pastDevices.
    r.devices.source = r.devices.target = 20n;
    await expect(r.write()).resolves.toMatchObject({ projectId: r.ref.projectId });
    expect(await r.bytes()).toEqual(expected('20', interruption ? [] : ['30']));
  }
}

/**
 * A2 on ONE repaired source: every refusal must leave the three records byte-identical, so the same fixture then carries the 104 and
 * byte-drift races at 30, each from the asserted start records; the competing write publishes, so it runs last.
 */
async function exerciseA2RefusalsAndRaces() {
  resetCaseMocks();
  const r = await renumberingTarget();
  await r.source();
  const start = await r.bytes();
  const state = async (edit: (record: ReturnType<typeof JSON.parse>) => void, local = r.localAt('30')) => {
    const record = JSON.parse(start.registry);
    edit(record);
    await writeFile(r.registryPath, JSON.stringify(record, null, 2) + '\n');
    await writeFile(r.refPath, JSON.stringify(local, null, 2) + '\n');
  };
  const refuse = async (code: string) => {
    const before = await r.bytes();
    await expect(r.write()).rejects.toMatchObject({ code });
    expect(await r.bytes()).toEqual(before);
  };
  r.devices.target = 40n;
  await state(record => { record.entries[0].state = 'pending'; }, r.ref);
  await refuse('PROJECT_ATTACHMENT_INCOMPLETE');
  await state(record => { record.entries[0].state = 'revoked'; }, r.ref);
  await refuse('PROJECT_ATTACHMENT_REVOKED');
  await state(record => { record.unregistered = true; });
  await refuse('PROJECT_ATTACHMENT_UNAVAILABLE');
  await state(() => {}, { ...r.ref, commandId: randomUUID() });
  await refuse('PROJECT_ATTACHMENT_DENIED');
  await state(() => {}, { ...r.ref, actor: { ...r.ref.actor, subject: 'different' } });
  await refuse('PROJECT_ATTACHMENT_PERSON_MISMATCH');
  await state(() => {}, { ...r.ref, projectId: randomUUID() });
  await refuse('PROJECT_ATTACHMENT_DENIED');
  await state(() => {}, { ...r.ref, schemaVersion: 3 });
  await refuse('PROJECT_ATTACHMENT_NEWER_RECORD');
  await state(() => {}, r.ref);
  const project = await readFile(r.projectIdentityPath, 'utf8');
  await writeFile(r.projectIdentityPath, JSON.stringify({ ...JSON.parse(project), projectId: randomUUID() }));
  await refuse('PROJECT_ATTACHMENT_CHANGED');
  await writeFile(r.projectIdentityPath, project);
  await state(record => { record.lineage.toBinding = 'f'.repeat(64); }, r.ref);
  await refuse('PROJECT_ATTACHMENT_CHANGED');
  await state(record => {
    delete record.source.location.filesystemIdentity;
    record.lineage.toBinding = 'f'.repeat(64);
  }, r.ref);
  r.devices.source = 40n;
  await refuse('PROJECT_ATTACHMENT_CHANGED');
  r.devices.source = 20n;
  for (const device of ['30', '1'.repeat(21)]) {
    await state(record => { record.entries[0].attachment.location.device = device; }, r.localAt(device));
    await refuse('PROJECT_ATTACHMENT_CHANGED');
  }
  await state(() => {}, r.ref);
  expect(await r.bytes()).toEqual(start);

  r.devices.target = 30n;
  await state(record => { record.entries[0].attachment.location.device = '30'; }, r.ref);
  const localOnlyBefore = await r.bytes();
  expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: null, history: 'PROJECT_ATTACHMENT_DENIED' }); // A3-K1: local and inventory differ
  expect(JSON.parse(localOnlyBefore.registry).lineage).toMatchObject({ headDevice: '20', filesystemIdentity: r.fsid, pastDevices: [] });
  expect(JSON.parse(localOnlyBefore.identity).binding.device).toBe('20');
  await expect(r.write().catch((error: unknown) => {
    const failure = queryFailure(error);
    throw new Error(`${failure.code} / ${platform.exitCodeFor(failure)}`, { cause: error });
  })).resolves.toMatchObject({ projectId: r.ref.projectId });
  const localOnlyAfter = await r.bytes();
  expect(localOnlyAfter.local).not.toBe(localOnlyBefore.local);
  expect(localOnlyAfter).toEqual({ ...localOnlyBefore, local: platform.serializeJsonDocument(r.localAt('30')) });
  expect(JSON.parse(localOnlyAfter.registry).lineage.pastDevices).not.toContain('30');
  expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: (await r.read()).document, history: 'never' }); await writeFile(r.refPath, `${JSON.stringify(r.localAt('30'))}\n`); expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: null, history: 'unknown' }); // A3-K1 form (b): the A2 writer's output for X gives the full first root; other bytes, or a revocation after the first observation, give none.
  await writeFile(r.refPath, localOnlyAfter.local); const journalOf = platform.observeBootstrapState, across = async (change: () => Promise<unknown>) => { let calls = 0; const spy = vi.spyOn(platform, 'observeBootstrapState').mockImplementation(async root => { if (++calls === 2) await change(); return journalOf(root); }); // change between the passes (prepare's journal read)
    try { return await verifiedFirstPublicationPolicy(r.f.b, 'target', r.f.options); } finally { spy.mockRestore(); } };
  expect(await across(() => r.store.hold(async () => r.store.writeRevocation((await r.store.registration())!, { action: 'revoke', projectId: r.ref.projectId })))).toBeNull(); expect(JSON.parse((await r.bytes()).registry).entries[0].state).toBe('revoked');
  r.devices.target = 20n; await state(() => {}, r.ref); expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: (await r.read()).document, history: 'never' }); // A3-K1: at the fixture start (hand-written writer bytes: the stated risk) only R0's authority decides once local and inventory agree.
  expect(await across(async () => { await writeFile(r.registryPath, localOnlyAfter.registry); await writeFile(r.refPath, localOnlyAfter.local); r.devices.target = 30n; })).toBeNull(); expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: (await r.read()).document, history: 'never' }); r.devices.target = 20n; // a valid X changes between the passes; the changed X alone is valid
  const commandId = randomUUID(); await state(record => { record.entries[0].attachment.commandId = commandId; }, { ...r.ref, commandId }); await expect(r.read()).resolves.toMatchObject({ projectId: r.ref.projectId }); expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: null, history: 'unknown' });
  const rows: [Parameters<typeof state>[0], Parameters<typeof state>[1], string][] = [[record => { record.entries[0].state = 'pending'; }, r.ref, 'INCOMPLETE'], [record => { record.entries[0].state = 'revoked'; }, r.ref, 'REVOKED'], [record => { record.unregistered = true; }, r.ref, 'UNAVAILABLE'], [() => {}, { ...r.ref, commandId: randomUUID() }, 'DENIED'], [() => {}, { ...r.ref, actor: { ...r.ref.actor, subject: 'different' } }, 'PERSON_MISMATCH'], [() => {}, { ...r.ref, projectId: randomUUID() }, 'DENIED'], [record => { record.entries[0].attachment.location.device = '30'; }, r.localAt('30'), 'CHANGED'], [() => {}, { ...r.ref, schemaVersion: 3 } as Parameters<typeof state>[1], 'NEWER_RECORD'], [() => { r.filesystemAt.mockImplementation(async path => ({ status: 'available', identity: path === r.f.b ? r.fsid : { ...r.fsid, value: 'foreign' } })); }, r.ref, 'UNAVAILABLE']]; // A3-K1: each refusal through the real wizard preview at the healthy device 20, so the row's own cause decides (the preview names it).
  for (const [edit, local, code] of rows) { await state(edit, local); expect(await wizardWitness(r.f.b, r.f.root, r.f.options), code).toEqual({ witness: null, history: `PROJECT_ATTACHMENT_${code}` }); } r.filesystemAt.mockResolvedValue({ status: 'available', identity: r.fsid });
  await writeFile(r.refPath, '{invalid'); expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: null, history: 'PROJECT_ATTACHMENT_INVALID' }); await state(() => {}, r.ref); await writeFile(r.projectIdentityPath, JSON.stringify({ ...JSON.parse(project), projectId: randomUUID() })); expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: null, history: 'PROJECT_ATTACHMENT_CHANGED' });
  await writeFile(r.projectIdentityPath, project); await state(record => { record.lineage.toBinding = 'f'.repeat(64); }, r.ref); expect(await wizardWitness(r.f.b, r.f.root, r.f.options)).toEqual({ witness: (await r.read()).document, history: 'never' }); for (const [device, root] of [['1'.repeat(21), null], ['030', null], ['30', (await r.read()).document]] as const) { const v2 = { ...r.ref, schemaVersion: 2, location: { ...r.ref.location, device, filesystemIdentity: r.fsid } } as Parameters<typeof state>[1]; await state(record => { record.entries[0].attachment = v2; }, v2); expect(await wizardWitness(r.f.b, r.f.root, r.f.options), device).toEqual({ witness: root, history: root ? 'never' : 'unknown' }); } // lineage gates only A2 repair, never the read; P1: a v2 no repair can write (21 digits, or the leading-zero twin of 30) is no witness, a producible v2 keeps the root

  r.devices.target = 40n;
  await state(() => {}, r.ref);
  expect(await r.bytes()).toEqual(start);
  await writeFile(r.refPath, '{invalid');
  await refuse('PROJECT_ATTACHMENT_INVALID');
  await state(() => {}, r.ref);
  r.filesystemAt.mockImplementation(async path => ({ status: 'available', identity: path === r.f.b ? { ...r.fsid, value: 'foreign' } : r.fsid }));
  await refuse('PROJECT_ATTACHMENT_CHANGED');
  await state(() => {});
  r.devices.target = 20n;
  await refuse('PROJECT_ATTACHMENT_DENIED');

  r.filesystemAt.mockResolvedValue({ status: 'available', identity: r.fsid });
  r.devices.target = 30n;
  const hold = FileProjectAttachmentStore.prototype.hold;
  for (const race of ['revoke', 'detach', 'unregister', 'local', 'inventory', 'competing'] as const) {
    await state(() => {}, r.ref);
    const before = await r.bytes();
    expect(before, `${race} starts from the start records`).toEqual(start);
    if (race === 'competing') {
      let enter!: () => void;
      const bothReady = new Promise<void>(resolve => { enter = resolve; });
      let arrivals = 0;
      const gate = vi.spyOn(FileProjectAttachmentStore.prototype, 'hold').mockImplementation(async function (
        this: FileProjectAttachmentStore, work: () => Promise<unknown>,
      ) {
        if (++arrivals === 2) enter();
        await bothReady;
        return hold.call(this, work);
      });
      try {
        const results = await Promise.allSettled([r.write(), r.write()]);
        expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
        expect(results.find(item => item.status === 'rejected')).toMatchObject({ reason: { code: 'PROJECT_ATTACHMENT_CHANGED' } });
        expect((await r.bytes()).identity).toBe(before.identity);
        await expect(r.read()).resolves.toMatchObject({ projectId: r.ref.projectId });
      } finally { gate.mockRestore(); }
      continue;
    }
    let raced = before;
    const gate = vi.spyOn(FileProjectAttachmentStore.prototype, 'hold').mockImplementationOnce(async function (
      this: FileProjectAttachmentStore, work: () => Promise<unknown>,
    ) {
      if (race === 'revoke' || race === 'detach' || race === 'unregister') {
        await hold.call(r.store, async () => {
          await r.store.writeRevocation((await r.store.registration())!,
            { action: race === 'revoke' ? 'revoke' : 'detach', projectId: r.ref.projectId });
          if (race === 'unregister') await r.store.writeRevocation((await r.store.registration())!, { action: 'unregister' });
        });
        raced = await r.bytes();
      } else if (race === 'local') {
        await writeFile(r.refPath, before.local + ' ');
        raced = await r.bytes();
      } else {
        const readRegistration = FileProjectAttachmentStore.prototype.registration;
        const drift = vi.spyOn(FileProjectAttachmentStore.prototype, 'registration').mockImplementation(async function (this: FileProjectAttachmentStore) {
          const record = await readRegistration.call(this);
          if (productResourcePath(this.layout, 'projectAttachment') === r.refPath) {
            await writeFile(r.registryPath, before.registry + ' ');
            raced = await r.bytes();
          }
          return record;
        });
        try { return await hold.call(this, work); } finally { drift.mockRestore(); }
      }
      return hold.call(this, work);
    });
    try {
      await expect(r.write(), race).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
      expect(gate).toHaveBeenCalled();
      expect(raced).not.toEqual(before);
      expect(await r.bytes()).toEqual(raced);
    } finally { gate.mockRestore(); }
  }
}

/** A2 with no filesystem identity: the head alone settles a renumbered target (a source repaired without filesystem evidence). */
async function exerciseA2HeadWithoutFilesystemIdentity() {
  resetCaseMocks();
  const head = await renumberingTarget();
  head.filesystemAt.mockResolvedValue({ status: 'unavailable', reason: 'mount-unavailable' });
  await head.source();
  const retained = await head.bytes(), record = JSON.parse(retained.registry);
  expect(record.lineage).toMatchObject({ headDevice: '20', filesystemIdentity: null });
  expect(record.source.location).toMatchObject({ device: '20' });
  expect(record.source.location.filesystemIdentity).toBeUndefined();
  const intermediate = JSON.stringify(head.localAt('30'), null, 2) + '\n';
  await writeFile(head.refPath, intermediate);
  head.devices.target = 40n;
  await expect(head.write()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
  expect(await head.bytes()).toEqual({ ...retained, local: intermediate });
  head.devices.target = 20n;
  const repaired = await head.write();
  expect(repaired).toMatchObject({ projectId: head.ref.projectId });
  expect(await head.bytes()).toEqual(retained);
  // The call that repaired the target and the next ordinary read select the same, known source-installation layout (the package partition
  // lock directory); the repairing call keeps the target's own known project layout.
  const ordinary = await head.read(), sourceLayout = (await loadConfiguredScopeContext(head.f.a, 'source', head.f.options, 'read')).layout;
  expect(sourceLayout.root).toBe(join(head.f.a, '.deckent'));
  expect(ordinary.installationLayout).toEqual(sourceLayout);
  expect(repaired.installationLayout).toEqual(sourceLayout);
  expect(repaired.layout.root).toBe(join(head.f.b, '.deckent'));
  expect(repaired.layout).toEqual(ordinary.layout);
  record.lineage.pastDevices = ['10'];
  record.entries[0].attachment = head.localAt('10');
  await writeFile(head.registryPath, JSON.stringify(record, null, 2) + '\n');
  await writeFile(head.refPath, JSON.stringify(head.localAt('10'), null, 2) + '\n');
  await expect(head.write()).resolves.toMatchObject({ projectId: head.ref.projectId });
  expect(await head.bytes()).toEqual(retained);
  // The real CLI (owner 2026-11-27): a local `run hold` on a proven move repairs first and goes on to look its Run up (none exists here);
  // a move that cannot be proven still stops at the entry with exit 78 and nothing is written or looked up. Typed and `--id` card forms.
  // The answer forms of `run resume` keep the entry's refusal byte for byte, as an untouched `run cancel` shows it; the picker repairs, then lists.
  const openReader = adapterIndex.openSqliteInventoryReader, lookups: unknown[][] = [];
  vi.spyOn(adapterIndex, 'openSqliteInventoryReader').mockImplementation(async (...args) => {
    const reader = await openReader(...args), loadRun = reader.loadRun.bind(reader);
    reader.loadRun = async (...query) => { lookups.push(query); return loadRun(...query); };
    return reader;
  });
  vi.spyOn(process, 'cwd').mockReturnValue(head.f.b);
  for (const [key, value] of Object.entries(head.f.options.env)) vi.stubEnv(key, value);
  let output = ''; const capture = (stream: NodeJS.WriteStream) => vi.spyOn(stream, 'write').mockImplementation(((text: string) => { output += text; return true; }) as typeof stream.write);
  const writes = [capture(process.stdout), capture(process.stderr)];
  const typed = ['run', 'hold', '--scope', 'target', '--id', 'no-such-run', '--command-id', 'hold-after-move', '--expected-revision', '0', '--reason', 'moved', '--lang', 'en'];
  try {
    await writeFile(head.refPath, intermediate);
    head.devices.target = 40n;
    expect(await cliMain(typed)).toBe(78); expect(output).toContain('PROJECT_ATTACHMENT_DENIED');
    expect(lookups).toEqual([]); expect(await head.bytes()).toEqual({ ...retained, local: intermediate });
    head.devices.target = 20n; output = '';
    const repairedHere = async () => { expect(output).not.toContain('PROJECT_ATTACHMENT'); expect(await head.bytes()).toEqual(retained); };
    // The SDK never repairs (the owner decision names the CLI command): its hold and the card's control read keep the read-only refusal.
    const query = { schemaVersion: 1 as const, scopeId: 'target', runId: 'no-such-run' };
    await expect(applyConfiguredRunLifecycle(head.f.b, { ...query, commandId: 'hold-proven-move', action: 'hold', holdReason: 'moved', expectedRevision: 0 }, head.f.options))
      .rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    await expect(inspectConfiguredRun(head.f.b, query, head.f.options, true)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
    expect(lookups).toEqual([]); expect(await head.bytes()).toEqual({ ...retained, local: intermediate });
    const refused = async (argv: string[]) => {
      const seen = [...lookups]; output = '';
      expect(await cliMain([...argv, '--lang', 'en'])).toBe(78);
      expect(lookups).toEqual(seen); expect(await head.bytes()).toEqual({ ...retained, local: intermediate });
      return output;
    };
    const change = ['--scope', 'target', '--id', 'no-such-run', '--command-id', 'answer-after-move', '--expected-revision', '0'];
    const untouched = await refused(['run', 'cancel', ...change]); expect(untouched).toContain('PROJECT_ATTACHMENT_DENIED');
    for (const argv of [['run', 'resume', ...change, '--task', 't', '--answer', 'yes'], ['run', 'resume', ...change, '--quota', 'wait']])
      expect(await refused(argv)).toBe(untouched);
    // Incomplete or malformed forms, a form without `--scope` and the card form off a terminal are no repairing control either.
    const run = ['--id', 'no-such-run', '--command-id', 'answer-after-move'];
    for (const argv of [['run', 'hold', '--scope', 'target', ...run, '--reason', 'moved'], ['run', 'hold', '--scope', 'target', ...run, '--expected-revision', '01', '--reason', 'moved'],
      ['run', 'hold', ...change], ['run', 'resume', ...change, '--reason', 'moved'], ['run', 'hold', ...run, '--expected-revision', '0', '--reason', 'moved'],
      ['run', 'hold', '--scope', 'target', '--id', 'no-such-run']]) expect(await refused(argv)).toBe(untouched);
    // A value the control schema refuses (a reserved command id, an over-long reason) never starts a repair either.
    const values = ['--scope', 'target', '--id', 'no-such-run', '--expected-revision', '0'];
    for (const argv of [['run', 'hold', ...values, '--command-id', 'dispatch-fence-moved', '--reason', 'moved'], ['run', 'hold', ...values, '--command-id', 'answer-after-move', '--reason', 'x'.repeat(100_000)],
      ['run', 'hold', '--scope', 'target', '--id', 'no ', '--command-id', 'answer-after-move', '--expected-revision', '0', '--reason', 'moved']]) expect(await refused(argv)).toBe(untouched);
    output = '';
    expect(await cliMain(typed)).not.toBe(78);
    expect(lookups).toEqual([['target', 'no-such-run']]); await repairedHere();
    // A valid short selection that is no full id (a trailing space) reaches the repair as well; the control schema judges the id it resolves to.
    await writeFile(head.refPath, intermediate); output = '';
    expect(await cliMain(['run', 'hold', '--scope', 'target', '--id', 'no-such ', '--command-id', 'hold-short', '--expected-revision', '0', '--reason', 'moved', '--lang', 'en'])).not.toBe(78);
    await repairedHere();
    await writeFile(head.refPath, intermediate); output = '';
    // The `--id` card form, as a person at a terminal (no agent or CI marker).
    for (const key of [...(await loadComposedConfig(head.f.b, head.f.options)).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
    const screen = Object.assign(new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } }), { isTTY: true });
    const stdio = [vi.spyOn(process, 'stdin', 'get').mockReturnValue(Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.ReadStream),
      vi.spyOn(process, 'stdout', 'get').mockReturnValue(screen as NodeJS.WriteStream), vi.spyOn(process, 'stderr', 'get').mockReturnValue(screen as NodeJS.WriteStream)];
    try {
      const screened = await refused(['run', 'cancel', '--scope', 'target', '--id', 'no-such-run']);
      expect(await refused(['run', 'resume', '--scope', 'target', '--id', 'no-such-run', '--task', 't', '--answer', 'yes'])).toBe(screened);
      // The picker without `--id` (owner decision): a move that cannot be proven keeps the entry's refusal; a proven one is repaired, the scope's
      // Runs are listed under the repaired binding only, and an empty list then says truthfully that no Run here can take the control.
      head.devices.target = 40n;
      expect(await refused(['run', 'hold', '--scope', 'target'])).toBe(await refused(['run', 'cancel', '--scope', 'target', '--id', 'no-such-run']));
      head.devices.target = 20n; const listed = vi.spyOn(monitorIndex, 'inspectSurfaceRunIds');
      for (const action of ['hold', 'resume']) {
        await writeFile(head.refPath, intermediate); output = ''; listed.mockClear();
        expect(await cliMain(['run', action, '--scope', 'target', '--lang', 'en'])).toBe(1);
        expect(output).toContain(platform.t('cli.run.control.none', { scope: 'target', action }, 'en'));
        expect(listed.mock.calls.map(call => typeof call[3])).toEqual(['string']); await repairedHere();
      }
      listed.mockRestore(); await writeFile(head.refPath, intermediate);
      const card = ['--scope', 'target', '--id', 'no-such-run', '--json'];
      expect(await refused(['run', 'hold', ...card])).toBe(await refused(['run', 'cancel', ...card]));
      output = '';
      expect(await cliMain(['run', 'hold', '--scope', 'target', '--id', 'no-such-run', '--lang', 'en'])).not.toBe(78);
    } finally { stdio.forEach(spy => spy.mockRestore()); }
    expect(output).toContain('no-such-run'); await repairedHere();
  } finally { writes.forEach(write => write.mockRestore()); }
}

/** A2: a target policy withdrawn after the source publication fails before local publication (an unrepaired source). */
async function exerciseA2PolicyWithdrawnAfterSource() {
  resetCaseMocks();
  const r = await renumberingTarget();
  r.devices.target = 30n;
  const target = await loadComposedConfig(r.f.b, r.f.options);
  const policy = productResourcePath(target.productLayout, 'policy'), granted = await readFile(policy, 'utf8');
  const before = await r.bytes(), publish = FileProjectAttachmentStore.prototype.writeJoined;
  const sourcePublished = vi.spyOn(FileProjectAttachmentStore.prototype, 'writeJoined');
  const withdrawAfterSourcePublication = async function (
    this: FileProjectAttachmentStore, ...args: Parameters<typeof publish>
  ) {
    await publish.call(this, ...args);
    await writeFile(policy, JSON.stringify({ ...JSON.parse(granted), revision: 'target-withdrawn', grants: [] }));
  };
  const completed = vi.fn();
  const open = () => ensureConfiguredTerminalIdentity(r.f.b, 'target', r.f.options, completed);
  sourcePublished.mockImplementationOnce(withdrawAfterSourcePublication);
  try { await expect(open()).rejects.toMatchObject({ code: 'POLICY_DENIED' }); } finally { sourcePublished.mockRestore(); }
  const after = await r.bytes();
  expect(after.local).toBe(before.local);
  expect(JSON.parse(after.registry)).toMatchObject({ source: { location: { device: '20' } }, entries: JSON.parse(before.registry).entries });
  expect(JSON.parse(after.identity).binding.device).toBe('20');
  expect.soft(completed.mock.calls).toEqual([['device-only']]);

  // Model registration publication ahead of the binding. H-back settles only the recorded source location.
  const ahead = JSON.parse(after.registry);
  [ahead.lineage.fromBinding, ahead.lineage.toBinding] = [ahead.lineage.toBinding, ahead.lineage.fromBinding];
  ahead.source.location.device = '10';
  await writeFile(r.registryPath, platform.serializeJsonDocument(ahead));
  await writeFile(policy, granted);
  const registrationPublished = vi.spyOn(FileProjectAttachmentStore.prototype, 'writeJoined').mockImplementationOnce(withdrawAfterSourcePublication);
  try { await expect(open()).rejects.toMatchObject({ code: 'POLICY_DENIED' }); } finally { registrationPublished.mockRestore(); }
  expect(completed.mock.calls).toEqual([['device-only'], ['registration-only']]);
  const registrationOnly = await r.bytes();
  expect(registrationOnly.identity).toBe(after.identity);
  expect(registrationOnly.local).toBe(before.local);
  expect(JSON.parse(registrationOnly.registry)).toMatchObject({ source: { location: { device: '20' } }, entries: JSON.parse(before.registry).entries });

  await writeFile(policy, granted);
  await expect(r.write()).resolves.toMatchObject({ projectId: r.ref.projectId });
  await expect(r.read()).resolves.toMatchObject({ projectId: r.ref.projectId });
}

it('uses the retained binding and the fresh observation for H-back, H-fwd and S2 without carrying dead or long device lineage', () => {
  const record = readerFixture(), { filesystemIdentity, ...location } = registrationV3Fixture.source.location;
  const { lineage: ignored, ...base } = { lineage: undefined, ...record }; void ignored;
  const legacy = readableInstallationRegistrationSchema.parse({ ...base, schemaVersion: 3, source: { ...base.source, location } });
  const identity = installationIdentitySchema.parse({ schemaVersion: 1, installationId: record.source.installationId });
  const binding = { ...location, schemaVersion: 1, machineDigest: 'a'.repeat(64) } as const;
  const sample = (current: RegisteredInstallationBinding['binding'], device: string): RegisteredInstallationBinding => {
    const capture = { ...binding, schemaVersion: 2, strength: 'machine', source: 'platform', device, filesystemIdentity } as const;
    return { identity, capture, binding: current, candidate: { ...capture, schemaVersion: 3 }, outcome: assessInstallationBinding(current!, capture),
      commit: async () => { throw new Error('planning is observational'); } };
  };
  const plans = (registry: ReadableInstallationRegistration, locked: RegisteredInstallationBinding, fits = false) => {
    const { canonicalRoot, device, inode } = locked.capture;
    return planSourceRepair(registry, locked, { ...legacy.source, location: { canonicalRoot, device, inode } }, () => fits);
  };
  const renumbered = sample(binding, '21'), first = plans(legacy, renumbered)!;
  expect(first).toMatchObject({ repair: 'S1', kind: 'device-only', next: { source: { location: { device: '21' } } } });
  expect(first.next.source.location).not.toHaveProperty('filesystemIdentity');
  const backward = plans(first.next, sample(binding, binding.device), true);
  expect(backward).toMatchObject({ repair: 'H-back', kind: 'registration-only', next: { source: { location: { device: binding.device, filesystemIdentity } } } });
  expect(plans(first.next, sample(binding, '22'))).toMatchObject({ repair: 'H-fwd', kind: 'device-only', next: { lineage: { headDevice: '22' } } });
  expect(plans(first.next, sample(renumbered.candidate, '22'))).toMatchObject({ repair: 'S2', kind: 'registration-only', next: { lineage: { headDevice: '22' } } });
  const moved = { ...renumbered, capture: { ...renumbered.capture, canonicalRoot: '/another-checkout' } };
  expect(plans(first.next, moved)).toBeNull();
});

it('attachment reader: L2 assessment, frozen lineage rules, exact admission and the pure doctor count', async () => {
  const record = readerFixture(), entry = record.entries[0]!, reference = entry.attachment, location = reference.location;
  const identity = 'filesystemIdentity' in location ? location.filesystemIdentity : null;
  const observed = { ...location, device: '20' };
  expect(assessAttachmentLocation(location, observed)).toBe(true);
  const digests = { original: 'original', written: 'written' }, first = { ...reference, schemaVersion: 1 as const, location: { canonicalRoot: location.canonicalRoot, device: location.device, inode: location.inode } }; // A3-K1: the witness rule shares the repair's production contract
  const pairs: [ReadableProjectAttachment, ReadableProjectAttachment][] = [[reference, reference], [reference, { ...reference, location: observed }], [first, first], [first, { ...reference, location: observed }], [first, { ...reference, location: { ...observed, device: '020' } }], [first, { ...reference, location: { ...observed, device: '1'.repeat(21) } }],
    ...[{ canonicalRoot: '/different' }, { inode: '3' }].map(patch => [first, { ...reference, location: { ...location, ...patch } }] as [ReadableProjectAttachment, ReadableProjectAttachment])];
  expect(pairs.map(([a, b]) => firstPublicationReferenceDigests(a, b, digests))).toEqual([['original', 'written'], [], ['original', 'written'], ['written'], [], [], [], []]);
  for (const patch of [{ filesystemIdentity: null }, { filesystemIdentity: { kind: 'other', value: identity!.value } },
    { filesystemIdentity: { ...identity!, value: 'other' } }, { canonicalRoot: '/different' }, { inode: '3' }]) {
    expect(assessAttachmentLocation(location, { ...observed, ...patch })).toBe(false);
  }
  const { filesystemIdentity: ignored, ...legacyLocation } = observed; void ignored;
  expect(assessAttachmentLocation(location, legacyLocation)).toBe(false);
  expect(assessAttachmentLocation({ ...legacyLocation, device: '10' }, observed)).toBe(false);
  expect(assessAttachmentLocation(legacyLocation, observed)).toBe(true);
  expect(readableInstallationRegistrationSchema.safeParse({ ...record, lineage: { ...registrationV3Fixture.lineage, headDevice: '99', pastDevices: ['77'] } }).success).toBe(true);
  for (const patch of [{ pastDevices: ['10'] }, { pastDevices: ['11', '11'] }, { pastDevices: ['11', '12'] }, { headDevice: '1'.repeat(21) }]) {
    expect(readableInstallationRegistrationSchema.safeParse({ ...record, lineage: { ...registrationV3Fixture.lineage, ...patch } }).success).toBe(false);
  }
  const legacyEntry = { ...reference, schemaVersion: 1, location: { ...legacyLocation, device: '1'.repeat(25) } };
  expect(readableInstallationRegistrationSchema.safeParse({ ...record, entries: [{ ...entry, attachment: legacyEntry }] }).success).toBe(true);
  const source = { ...record.source, location: { ...record.source.location, device: '20' } };
  const identityRead = { status: 'available' as const, value: installationIdentitySchema.parse({ schemaVersion: 1, installationId: source.installationId }), bindingCapability: 'not-observed' as const };
  const observe = vi.fn(async () => identity);
  const ports: InstallationContextPorts = { registration: async () => record, attachment: async () => reference,
    source: async () => ({ source, identity: identityRead }), target: async () => ({ ...observed, projectId: reference.projectId }),
    legacy: async () => identityRead, observeFilesystemIdentity: observe };
  const request = { registrationId: record.registrationId, companyId: source.companyId, actor: reference.actor, scopeId: reference.scopeId };
  expect((await resolveInstallationProjectContext(ports, request)).kind).toBe('attached');
  expect(observe).toHaveBeenCalledTimes(2);
  observe.mockResolvedValueOnce(null);
  await expect(resolveInstallationProjectContext(ports, request)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  await expect(resolveInstallationProjectContext({ ...ports, attachment: async () => ({ ...reference, location: observed }) }, request)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
  const two = readableInstallationRegistrationSchema.parse({ ...record, entries: [entry, { ...entry, attachment: { ...reference,
    projectId: '00000000-0000-4000-8000-000000000003', commandId: '00000000-0000-4000-8000-000000000003', location: { ...location, canonicalRoot: '/other' } } }] });
  expect(mismatchedAttachments(two, source.projectRoot, [null, null])).toHaveLength(2);
  expect(mismatchedAttachments({ ...two, entries: two.entries.map(item => ({ ...item, state: 'revoked' })) }, source.projectRoot, [null, null])).toHaveLength(0);
  expect(mismatchedAttachments(two, '/outside', [null, null])).toHaveLength(0);
  if (two.schemaVersion === 3) expect(mismatchedAttachments({ ...two, lineage: undefined }, source.projectRoot, [null, null])).toHaveLength(0);
  const { lineage: ignoredLineage, ...legacyBase } = registrationV3Fixture; void ignoredLineage;
  const legacyRecord = installationRegistrationSchema.parse({ ...legacyBase, schemaVersion: 2,
    source: { ...source, location: legacyLocation }, entries: [{ ...entry, attachment: { ...reference, schemaVersion: 1, location: legacyLocation } }] });
  observe.mockClear();
  const legacyPorts = { ...ports, registration: async () => legacyRecord, attachment: async () => legacyRecord.entries[0]!.attachment,
    source: async () => ({ source: legacyRecord.source, identity: identityRead }) };
  expect((await resolveInstallationProjectContext(legacyPorts, request)).kind).toBe('attached');
  expect(observe).not.toHaveBeenCalled();
  expect(mismatchedAttachments(legacyRecord, source.projectRoot, [null])).toHaveLength(0);
  expect(platform.ErrorRegistry.get('PROJECT_ATTACHMENT_NEWER_RECORD', 'en')?.message).toBe('This attachment record was written by a newer deckent. This version will not change it; use the newer version for this step.');
  expect(platform.ErrorRegistry.get('PROJECT_ATTACHMENT_NEWER_RECORD', 'tr')?.message).toBe('Bu bağlantı kaydı daha yeni bir deckent sürümüyle yazıldı. Bu sürüm kaydı değiştirmez; bu adım için daha yeni sürümü kullanın.');
});

it('first-session composition fences incoming and retained v2 references before effects and at the real publication dispatch', async () => {
  const f = await fixture(), reference = readerFixture().entries[0]!.attachment;
  const { filesystemIdentity: ignored, ...location } = reference.location; void ignored;
  const legacy = { ...reference, schemaVersion: 1 as const, location };
  const identity = await loadConfiguredInstallationIdentity(f.a, f.options);
  const shared = { attachment: legacy, identity: async () => identity };
  const before = await snapshotBytes(f.root);
  await expect(applyPolicyTemplateInstallation(f.b, reference.scopeId, f.options,
    { ...shared, attachment: reference as unknown as typeof legacy })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  expect(await snapshotBytes(f.root)).toEqual(before);
  const layout = platform.resolveProductLayout({ projectRoot: f.b }), path = await platform.prepareProductFile(layout, 'projectAttachment');
  const content = platform.serializeJsonDocument(reference);
  await writeFile(path, content);
  const retained = await snapshotBytes(f.root);
  await expect(applyPolicyTemplateInstallation(f.b, legacy.scopeId, f.options, shared)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  expect(await snapshotBytes(f.root)).toEqual(retained);
  await fs.unlink(path);

  const engine = await import('#engine/index.js'), Original = engine.PolicyTemplateInstallationApplication;
  let publish!: PolicyTemplateInstallationPorts['publish'];
  // Capture the real composition port without replacing the application's preparation or effect ordering.
  const application = vi.spyOn(engine, 'PolicyTemplateInstallationApplication').mockImplementation(class extends Original {
    constructor(ports: PolicyTemplateInstallationPorts) { super(ports); publish = ports.publish; }
  });
  const target = await f.make(f.b), preview = await target.app.preview('target'), commandId = randomUUID();
  const attached = await target.app.apply('target', preview.planDigest, commandId);
  expect(attached.attachment.schemaVersion).toBe(1);
  expect(await target.store.attachment()).toEqual(attached.attachment);
  const legacyInstalled = await snapshotBytes(f.root);
  expect(await target.app.apply('target', preview.planDigest, commandId)).toMatchObject({ status: 'attached', attachment: attached.attachment });
  expect(await snapshotBytes(f.root)).toEqual(legacyInstalled);
  application.mockRestore();
  const refTarget = { resource: 'projectAttachment' as const, path, content, digest: platform.digestText(content) };
  const installed = await snapshotBytes(f.root);
  await expect(publish(refTarget, randomUUID())).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  await expect(publish({ ...refTarget, content: '{' }, randomUUID())).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_INVALID' });
  expect(await snapshotBytes(f.root)).toEqual(installed);
  await writeFile(path, content);
  const retainedAtPublication = await snapshotBytes(f.root), legacyContent = platform.serializeJsonDocument(attached.attachment);
  await expect(publish({ ...refTarget, content: legacyContent, digest: platform.digestText(legacyContent) }, randomUUID()))
    .rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  expect(await snapshotBytes(f.root)).toEqual(retainedAtPublication);
});

it('attachment reader: public tier-all uninstall refuses before confirmation or backup and leaves the installation byte-identical', async () => {
  const f = await fixture(), target = await f.make(f.b), preview = await target.app.preview('target');
  await target.app.apply('target', preview.planDigest, randomUUID());
  const registry = (await target.store.registration())!;
  const current = readableInstallationRegistrationSchema.parse({ ...registry, schemaVersion: 3 });
  const path = productResourcePath(target.store.global, 'installationRegistration');
  await writeFile(path, platform.serializeJsonDocument(current));
  const plan = await previewConfiguredUninstall(f.b, { schemaVersion: 2, tier: 'all', force: false, disableUnit: false }, f.options);
  const before = await snapshotBytes(f.root), confirm = vi.fn(async () => true), backupPassphrase = vi.fn(async () => 'unused fixture phrase');
  for (const key of [...(await loadComposedConfig(f.b, f.options)).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  personEffectWitness.allowed = true;
  await expect(applyConfiguredUninstall(f.b, { schemaVersion: 2, commandId: 'newer-record-fenced', planDigest: plan.planDigest },
    { confirm, backupPassphrase }, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  expect(confirm).not.toHaveBeenCalled(); expect(backupPassphrase).not.toHaveBeenCalled();
  expect(await snapshotBytes(f.root)).toEqual(before);
});

async function deliveryPermissionFixture(gitDirectoryName?: string) {
  const root = await mkdtemp(join(tmpdir(), "deckent git 'permission-")); roots.push(root);
  const git = join(root, gitDirectoryName ?? '.git');
  const env = { HOME: join(root, 'home'), DECKENT_GLOBAL_HOME: join(root, 'global') }, options = { env };
  await mkdir(join(root, '.deckent'));
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ execution: { git: { gitExecutable: '/usr/bin/git' } } }));
  execFileSync('/usr/bin/git', ['-C', root, 'init', '-q', ...(gitDirectoryName ? ['--separate-git-dir', git] : [])]);
  const config = await loadComposedConfig(root, options);
  for (const key of [...config.cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  personEffectWitness.allowed = true;
  const child = join(git, 'objects'); await fs.chmod(git, 0o775); await fs.chmod(child, 0o777);
  return { root, options, git, child };
}
it.skipIf(process.platform !== 'linux')('D1 the Git card narrows only the pinned root on yes; no and AI-marked answers change nothing', async () => {
  const f = await deliveryPermissionFixture(), before = await snapshotBytes(f.root);
  const warning = await configuredGitDeliveryPermission(f.root, f.options);
  expect(warning?.path).toBe(f.git);
  expect(warning?.command).toBe(`chmod go-w -- '${f.git.replaceAll("'", "'\\''")}'`);
  // Execute the offered command against this disposable ordinary path: quoting preserves both its space and single quote.
  execFileSync('/bin/sh', ['-c', warning!.command]); expect((await fs.lstat(f.git)).mode & 0o777).toBe(0o755); await fs.chmod(f.git, 0o775);
  const no = vi.fn(async () => false);
  await expect(configuredGitDeliveryPermission(f.root, f.options, no)).rejects.toMatchObject({ code: 'PATCH_UNSAFE', params: { reason: 'git-directory-declined' } });
  expect(no).toHaveBeenCalledOnce(); expect((await fs.lstat(f.git)).mode & 0o777).toBe(0o775);
  const yes = vi.fn(async () => true);
  await expect(configuredGitDeliveryPermission(f.root, { env: { ...f.options.env, AI_AGENT: '1' } }, yes)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
  expect(yes).not.toHaveBeenCalled(); expect((await fs.lstat(f.git)).mode & 0o777).toBe(0o775);
  await configuredGitDeliveryPermission(f.root, f.options, yes);
  expect(yes).toHaveBeenCalledWith(f.git, '0775', '0755', warning!.command); expect((await fs.lstat(f.git)).mode & 0o777).toBe(0o755);
  expect((await fs.lstat(f.child)).mode & 0o777).toBe(0o777); expect(await snapshotBytes(f.root)).toEqual(before);
  expect(await configuredGitDeliveryPermission(f.root, f.options)).toBeNull();
});
it.skipIf(process.platform !== 'linux')('D1 unsafe path display never becomes a command or a chmod target; the person still narrows the pinned inode', async () => {
  const f = await deliveryPermissionFixture("deckent-\u001b[31mred\n\t'permission-"), display = f.git.replace('\u001b[31m', '').replace('\n\t', '  ');
  const warning = await configuredGitDeliveryPermission(f.root, f.options);
  expect(warning).toEqual({ path: display, command: '', before: '0775', after: '0755' });
  const { inspectGitDeliveryDirectory } = await import('#adapters/index.js');
  const refusal = await inspectGitDeliveryDirectory({ sourceRoot: f.root, workspaceRoot: f.root, gitExecutable: '/usr/bin/git', timeoutMs: 30_000, outputBytes: 65536 })
    .catch((error: unknown) => queryFailure(error));
  expect(refusal).toMatchObject({ code: 'PATCH_UNSAFE' });
  expect((refusal as platform.DeckentError).params).toEqual({ ...warning, reason: 'git-directory-write' });
  expect(JSON.stringify(refusal)).not.toContain('\\u001b');
  for (const locale of ['en', 'tr'] as const) {
    const error = platform.ErrorRegistry.createError('PATCH_UNSAFE', { locale, params: { ...warning, reason: 'git-directory-write' } });
    const card = cliHuman.directoryPermissionCard(warning!.path, warning!.before, warning!.after, locale, warning!.command);
    for (const text of [error.message, ...card.body!]) {
      for (const control of ['\u001b', '\n', '\r', '\t']) expect(text).not.toContain(control);
      expect(text).not.toContain('chmod');
    }
    expect(error.message).toContain(locale === 'en' ? 'no command is offered' : 'komut sunulmuyor');
    expect(card.body).toContain(error.message); expect(card.body).toContain(display);
  }
  const no = vi.fn(async () => false);
  const declined = await configuredGitDeliveryPermission(f.root, f.options, no).catch((error: unknown) => queryFailure(error));
  expect(declined).toMatchObject({ code: 'PATCH_UNSAFE', params: { path: display, command: '', reason: 'git-directory-declined' } });
  expect(platform.ErrorRegistry.createError('PATCH_UNSAFE', { params: (declined as platform.DeckentError).params, locale: 'en' }).message).toContain('no command is offered');
  const yes = vi.fn(async () => true), inode = (await fs.lstat(f.git)).ino;
  await expect(configuredGitDeliveryPermission(f.root, { env: { ...f.options.env, AI_AGENT: '1' } }, yes)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED', params: { path: display } });
  expect(yes).not.toHaveBeenCalled(); expect((await fs.lstat(f.git)).mode & 0o777).toBe(0o775);
  await configuredGitDeliveryPermission(f.root, f.options, yes);
  expect(yes).toHaveBeenCalledWith(display, '0775', '0755', ''); expect((await fs.lstat(f.git)).ino).toBe(inode);
  expect((await fs.lstat(f.git)).mode & 0o777).toBe(0o755); expect((await fs.lstat(f.child)).mode & 0o777).toBe(0o777);
  expect(await configuredGitDeliveryPermission(f.root, f.options)).toBeNull();
});
it.skipIf(process.platform !== 'linux')('D1 a Git folder replaced during the card is never chmodded', async () => {
  const f = await deliveryPermissionFixture(), original = f.git + '-original';
  await expect(configuredGitDeliveryPermission(f.root, f.options, async () => {
    await rename(f.git, original); await cp(original, f.git, { recursive: true }); await fs.chmod(f.git, 0o775); return true;
  })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  expect((await fs.lstat(f.git)).mode & 0o777).toBe(0o775); expect((await fs.lstat(original)).mode & 0o777).toBe(0o775);
});
