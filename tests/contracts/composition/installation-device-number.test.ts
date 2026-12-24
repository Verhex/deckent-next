import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as platform from '#platform/index.js';
import * as principal from '#adapters/core/local-principal/index.js';
import { attachedProjectsArrived, attachmentLifecycle, FileInstallationIdentityStore, inspectFilesystemIdentity, installationSecretRoot, listProjectVaults, localInstallationBindingSource, recordProjectVaultEvidence } from '#adapters/index.js';
import { PROJECT_VAULT, type ProjectVaultAnchor } from '#engine/index.js';
import { changeProjectSecretGrant, handOverProjectSecrets, inspectConfiguredSecretInventory, inspectSecretProjectTarget, openProjectSecrets, projectCredentialResolver, setProjectSecret } from '#composition/core/secrets/index.js';
import { configuredAttachmentStore, loadConfiguredInstallationIdentity, loadConfiguredScopeContext, inspectSourceBeforeUpgrade } from '#composition/core/scoped-request/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { contentOf } from '../support/store-move.js';
import { BUS, storeDisks, type Disk } from '../support/store-disks.js';
import { kernelStat } from '../support/store-statfs.js';
import { ADOPT } from '../support/store-interruptions.js';
import { cli, succeed } from '../support/store-person.js';
import { attach, installation, moved, PHRASE, storeUpgradeCase, type Project } from '../support/store-upgrade.js';

// A restart that gives the same disk another device number (btrfs, containers). Only what the kernel reports is the case's own.
const machine = vi.hoisted(() => ({ id: 'c'.repeat(32) as string | null }));
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => {
  const real = (await import('../support/store-statfs.js')).withKernelStat(await original());
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] !== '/etc/machine-id') return real.readFile(...args);
    if (machine.id === null) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    return machine.id;
  }) as typeof real.readFile };
});
storeUpgradeCase();
const disks: Awaited<ReturnType<typeof storeDisks>>[] = [];
afterEach(async () => { machine.id = 'c'.repeat(32); for (const disk of disks.splice(0)) await disk.clean(); });
const BTRFS: Disk = { type: 'btrfs', number: '0:31', base: '/@home', source: '/dev/sda', bus: BUS.ata, pool: [BUS.ata] }, EXT4: Disk = { type: 'ext4', bus: BUS.ata };
const on = async (first: Disk) => { const disk = await storeDisks(first); disks.push(disk); return disk; };
const LIST = ['secret', 'list', '--scope', 'scope'], RELOCATED = { code: 'INSTALLATION_IDENTITY_RELOCATED' };
const restart = async (disk: Awaited<ReturnType<typeof storeDisks>>) => { kernelStat.boot += 16; await disk.use({ ...BTRFS, number: `0:${31 + kernelStat.boot}` }); };
type Identity = { installationId: string; lastResolution: unknown; binding: { device: string } };
const identityFile = (p: Pick<Project, 'layout'>) => join(platform.productResourcePath(p.layout, 'installationIdentity'), 'identity.json');
const identity = async (p: Pick<Project, 'layout'>) => JSON.parse(await readFile(identityFile(p), 'utf8')) as Identity;
const context = (p: Project, access: 'read' | 'write', firstUse?: 'require') => { platform.clearConfigCache(); return loadConfiguredScopeContext(p.root, p.scope, { env: p.env, force: true }, access, undefined, undefined, firstUse); };
const rebinds = async (p: Project) => (await p.events()).filter(event => event.kind === 'installation-rebind');

describe.skipIf(process.platform !== 'linux')('a new device number of the same disk', () => {
  it('stops nothing: reads change no byte, a caller that may create nothing goes on, and the first admitted write records the number once', async () => {
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }); await succeed(f, ADOPT);
    const before = await readFile(identityFile(f), 'utf8'), { binding: { device } } = await identity(f); await restart(disk);
    const list = await succeed(f, LIST); expect(list.cards).toEqual([]);
    expect((await context(f, 'read')).identity.installation).toMatchObject({ status: 'available', pendingDevice: true });
    expect((await context(f, 'write', 'require')).installationId).toBe((await identity(f)).installationId);
    expect(await readFile(identityFile(f), 'utf8')).toBe(before); expect(await rebinds(f)).toEqual([]);
    await context(f, 'write'); const after = await identity(f);
    expect(after).toMatchObject({ installationId: (JSON.parse(before) as Identity).installationId, lastResolution: null }); expect(after.binding.device).not.toBe(device);
    expect((await rebinds(f)).map(event => [event['class'], event['phase'], event['changedFields']])).toEqual([['device-only', 'intent', ['device']], ['device-only', 'succeeded', ['device']]]);
    await context(f, 'write'); expect(await rebinds(f)).toHaveLength(2); expect((await context(f, 'read')).identity.installation).not.toHaveProperty('pendingDevice');
    expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
  }, 60_000);
  it('a service starts by itself after it, and the boot command that names the repair still works', async () => {
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }); await succeed(f, ADOPT);
    await restart(disk); const service = await f.start(); await succeed(f, ['secret', 'set', 'GOAL', '--main', '--scope', 'scope'], { value: 'reached' });
    expect(await (await f.open()).get('GOAL')).toBe('reached'); await f.stop(service);
    await restart(disk); await succeed(f, ['init', 'identity', '--keep']); expect((await context(f, 'read')).identity.installation).not.toHaveProperty('pendingDevice');
  }, 60_000);
  it('with an attached project: both read before anything is recorded, each first write repairs its own records, and the attachment stays', async () => {
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }), p = await attach(f); await succeed(f, ADOPT);
    const before = await readFile(identityFile(f), 'utf8'); await restart(disk);
    expect((await context(p, 'read')).installationId).toBe((await identity(f)).installationId); expect((await context(f, 'read')).installationId).toBe((await identity(f)).installationId);
    await succeed(p, ['secret', 'list', '--scope', 'attached']); expect(await readFile(identityFile(f), 'utf8')).toBe(before);
    // A start records nothing; the first write in the source's own scope records identity and registration together.
    const own = await f.start(), attached = await p.start(); expect(await readFile(identityFile(f), 'utf8')).toBe(before); await context(f, 'write'); expect((await identity(f)).binding.device).not.toBe((JSON.parse(before) as Identity).binding.device);
    await f.stop(own); await p.stop(attached); await restart(disk);
    // The attached project may be the first to write as well.
    await context(p, 'write'); await context(f, 'write'); expect((await context(f, 'read')).identity.installation).not.toHaveProperty('pendingDevice'); expect((await context(p, 'read')).projectId).toBeTruthy();
  }, 90_000);
  it.each(['another machine', 'a copy', 'no machine identity', 'another filesystem'] as const)('still stops for %s', async what => {
    const disk = await on(what === 'another filesystem' ? EXT4 : BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk });
    if (what === 'another machine') machine.id = 'd'.repeat(32);
    if (what === 'no machine identity') machine.id = null;
    if (what === 'a copy') { await rename(f.data, f.data + '-original'); await cp(f.data + '-original', f.data, { recursive: true }); await rm(f.data + '-original', { recursive: true }); }
    if (what === 'another filesystem') await disk.use({ ...EXT4, fsid: 'aaaaaaaaaaaaaaaa' }); else await restart(disk);
    const before = await readFile(identityFile(f), 'utf8');
    for (const access of ['read', 'write'] as const) await expect(context(f, access)).rejects.toMatchObject(RELOCATED);
    expect((await cli(f, LIST)).text).toContain(RELOCATED.code); expect(await readFile(identityFile(f), 'utf8')).toBe(before);
  }, 60_000);
  // A stopped repair left the older identity record, which cannot tell two disks apart, beside a source registration that names the disk itself.
  const halfRepaired = async () => {
    vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    const disk = await on(EXT4), f = await installation({ files: 'pair', ledger: 'new', disk }), options = { env: f.env, force: true }; await attach(f);
    const store = configuredAttachmentStore(await platform.loadConfig(f.root, options), options), registration = (await store.registration())!, seen = await inspectFilesystemIdentity(f.data);
    if (seen.status !== 'available') throw new Error(seen.reason);
    await store.hold(() => store.writeJoined(registration, { ...registration, schemaVersion: 3, source: { ...registration.source, location: { ...registration.source.location, filesystemIdentity: seen.identity } } }));
    const saved = await identity(f) as Identity & { binding: Record<string, string> }, { machineDigest, canonicalRoot, inode, device } = saved.binding;
    await writeFile(identityFile(f), JSON.stringify({ ...saved, binding: { schemaVersion: 1, machineDigest, canonicalRoot, inode, device } }));
    const renumber = async (fsid?: string) => { kernelStat.boot += 16; await disk.use({ ...EXT4, number: platform.linuxDeviceNumber((await stat(f.data, { bigint: true })).dev), ...fsid ? { fsid } : {} }); };
    return { f, options, store, registration, disk: seen.identity, renumber };
  };
  it.each([['the same disk', 'in force'], ['another disk', RELOCATED.code], ['an unreadable registration', 'PROJECT_ATTACHMENT_INVALID']] as const)('%s under a new number: every use of the identity answers alike', async (which, answer) => {
    const { f, options, store, renumber } = await halfRepaired(), installer = await import('#composition/core/installation/internal/apply.js');
    // The fixture's own files are not an installer's, so `init policy` ends at them once the identity is admitted: as before the new number.
    const initPolicy = () => applyPolicyTemplateInstallation(f.root, 'scope', options).then(() => 'in force', (error: { code?: string }) => error.code ?? String(error)), usual = await initPolicy(); await renumber(which === 'another disk' ? 'aaaaaaaaaaaaaaaa' : undefined);
    if (which === 'an unreadable registration') await writeFile(platform.productResourcePath(store.global, 'installationRegistration'), '{}');
    const before = await contentOf(f.data, f.global), config = await platform.loadConfig(f.root, options), uses = {
      'direct read': () => loadConfiguredInstallationIdentity(f.root, options), 'service start': async () => f.stop(await f.start()), installer: () => installer.assertConfiguredInstallationIdentity(f.root, false, options),
      'installer preflight': async () => { const own = new FileInstallationIdentityStore(f.layout, 2000, undefined, config.installation); await (installer.admitInstallationWrite?.(own, store) ?? own.admitWrite()); },
      backup: () => attachmentLifecycle(config, options).identityId(), 'source read for a move': () => inspectSourceBeforeUpgrade(f.root, 'scope', principal.readLocalOsIdentity(), options), 'scoped read': () => context(f, 'read'), 'scoped write': () => context(f, 'write', 'require') }, answers: Record<string, string> = {};
    for (const [name, use] of Object.entries(uses)) answers[name] = await use().then(() => 'in force', (error: { code?: string }) => error.code ?? String(error));
    expect(answers).toEqual(Object.fromEntries(Object.keys(uses).map(name => [name, answer])));
    expect(await initPolicy()).toBe(answer === 'in force' ? usual : answer); if (answer !== 'in force') expect(await contentOf(f.data, f.global)).toEqual(before);
  }, 90_000);
  it('an attached project that is recorded with its disk arrived only on that disk', async () => {
    const { registration, disk, renumber } = await halfRepaired(), [entry] = registration.entries;
    const arrived = () => attachedProjectsArrived({ ...registration, entries: [{ ...entry!, attachment: { ...entry!.attachment, location: { ...entry!.attachment.location, filesystemIdentity: disk } } }] } as never);
    await renumber(); expect(await arrived()).toBe(true); await renumber('aaaaaaaaaaaaaaaa'); expect(await arrived()).toBe(false);
  }, 60_000);
  it('a binding without a machine identity still stops for the number alone', async () => {
    machine.id = null; const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }); await restart(disk);
    await expect(context(f, 'read')).rejects.toMatchObject(RELOCATED);
  });
});

// Owner 366: the vault's own record names the machine, so that the number alone closes it only where no machine is proven.
describe.skipIf(process.platform !== 'linux')('a project vault under a new device number', () => {
  const human = { attest: async () => true }, CLOSED = 'SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE', HANDOVER = ['secret', 'handover', '--scope', 'scope'];
  type Known = { kind: string; value: string } | null;
  type VaultRecord = { schemaVersion: number; anchor: { binding: { device: string }; repository: { device: string } }; evidence?: { machineDigest: string | null; binding: Known; repository: Known } };
  const answer = (work: Promise<unknown>) => work.then(() => 'open', (error: { code?: string }) => error.code ?? String(error));
  const vaultCase = async (first: Disk, version: 1 | 2 = 2, git = true) => {
    const disk = await on(first), f = await installation({ files: 'pair', ledger: 'new', disk }), options = { env: f.env }; if (machine.id) await succeed(f, ADOPT);
    if (git) await mkdir(join(f.root, '.git')); await writeFile(join(f.root, '.deck'), 'DECK_FORMAT=1\nOWN=project\n');
    const grant = (name: string) => changeProjectSecretGrant(f.root, 'scope', name, 'grant', 'admin', options, human), set = (value: string) => setProjectSecret(f.root, 'scope', 'OWN', value, options, human);
    await set('own-value'); await grant('LENT');
    const parent = join(installationSecretRoot(f.env)!, PROJECT_VAULT.directory), directory = join(parent, (await readdir(parent))[0]!), path = join(directory, PROJECT_VAULT.projectFile);
    const record = async () => JSON.parse(await readFile(path, 'utf8')) as VaultRecord, edit = async (change: (value: VaultRecord) => void) => { const value = await record(); change(value); await writeFile(path, JSON.stringify(value)); };
    // What an earlier deckent wrote: the same record without the evidence.
    if (version === 1) await edit(value => { value.schemaVersion = 1; delete value.evidence; });
    const reads = async (root = f.root) => { const resolver = projectCredentialResolver(await context({ ...f, root }, 'read'), 'scope', options); return [await resolver.resolve('OWN'), (await resolver.check('LENT')).source]; };
    const renumber = async (fsid?: string) => { if (first === BTRFS) return restart(disk); kernelStat.boot += 16; await disk.use({ ...EXT4, number: platform.linuxDeviceNumber((await stat(f.data, { bigint: true })).dev), ...fsid ? { fsid } : {} }); };
    const decisions = async () => (await f.events()).filter(event => event['action'] === 'secret-vault-handover').map(event => (event['verdict'] as { decision: string }).decision);
    return { f, disk, options, set, grant, directory, path, record, edit, reads, renumber, decisions, bytes: () => contentOf(directory), policy: join(f.data, 'policy.json') };
  };
  const OPEN = ['own-value', 'main'];
  it('opens on the proven machine without a card, reads and writes, and a read changes no byte', async () => {
    const v = await vaultCase(BTRFS), before = await v.record(); expect(before).toMatchObject({ schemaVersion: 2, evidence: { machineDigest: expect.stringMatching(/^[a-f0-9]{64}$/u) } });
    expect(await readFile(v.path, 'utf8')).not.toContain(machine.id!); const bytes = await v.bytes();
    await v.renumber(); expect(await v.reads()).toEqual(OPEN); expect(await v.bytes()).toEqual(bytes);
    await v.set('own-value'); await v.grant('OTHER'); await v.renumber(); expect(await v.reads()).toEqual(OPEN); expect(await v.decisions()).toEqual([]);
    // The repository alone may lie on a disk that was renumbered.
    await v.edit(value => { value.anchor.binding.device = String(BigInt(value.anchor.binding.device) + 32n); }); expect(await v.reads()).toEqual(OPEN);
  }, 90_000);
  it.each(['another machine', 'a waiting strengthening', 'another disk'] as const)('stays closed to readers, writers and the card for %s', async what => {
    if (what === 'a waiting strengthening') machine.id = null;
    const v = await vaultCase(what === 'another disk' ? EXT4 : BTRFS);
    if (what === 'another machine') { machine.id = 'd'.repeat(32); await v.renumber(); await succeed(v.f, ['init', 'identity', '--keep']); }
    // The identity record is still weak, so the machine that is seen now has never been bound to it.
    if (what === 'a waiting strengthening') { machine.id = 'c'.repeat(32); const seen = await localInstallationBindingSource(v.f.layout).capture(); if ('status' in seen || seen.strength !== 'machine') throw new Error('machine');
      await v.edit(value => { value.evidence!.machineDigest = seen.machineDigest; value.anchor.binding.device += '7'; }); }
    // Only the vault knows its disk here: the installation's own record is of the kind that cannot tell two disks apart.
    if (what === 'another disk') { const saved = await identity(v.f) as Identity & { binding: Record<string, string> }, { machineDigest, canonicalRoot, inode, device } = saved.binding;
      await writeFile(identityFile(v.f), JSON.stringify({ ...saved, schemaVersion: 2, binding: { schemaVersion: 1, machineDigest, canonicalRoot, inode, device } })); await v.renumber('aaaaaaaaaaaaaaaa'); }
    const before = await v.bytes(); expect(await answer(v.reads())).toBe(CLOSED);
    if (what !== 'a waiting strengthening') { expect(await answer(v.set('next'))).toBe(CLOSED); expect(await answer(v.grant('LENT'))).toBe(CLOSED); }
    const asked = await cli(v.f, HANDOVER); expect(asked.exit).not.toBe(0); expect(asked.cards).toEqual([]); expect(asked.text).toContain('[' + CLOSED + ']');
    expect(await v.bytes()).toEqual(before); expect(await v.decisions()).toEqual([]); if (what !== 'another machine') return;
    // The way out that the refusal names: its own commands, typed as they stand after the move, reach the same keys with today's one card.
    const steps = [...asked.text.replace(/\s+/gu, ' ').matchAll(/deckent ((?:init identity|secret handover) --[a-z]+(?: <scope>)?)/gu)].map(match => match[1]!.replace('<scope>', 'scope').split(' '));
    expect(steps.length).toBeGreaterThan(0); const away = await moved(v.f); let cards = 0; for (const step of steps) cards += (await succeed(away, step)).cards.length;
    expect(cards).toBe(1); expect(await v.reads()).toEqual(OPEN); await v.set('own-value'); expect(await v.reads()).toEqual(OPEN);
  }, 90_000);
  it.each([[2, true], [1, true], [2, false]] as const)('the number is forgiven at the recorded project folder alone, never for its copy on the same data folder (record v%i, machine %s)', async (version, known) => {
    if (!known) machine.id = null; const v = await vaultCase(BTRFS, version, false), copy = v.f.root + '-copy'; await cp(v.f.root, copy, { recursive: true }); await v.edit(value => { value.anchor.binding.device += '7'; });
    const before = await v.bytes(), opens = version === 2 && known; expect(await answer(v.reads())).toBe(opens ? 'open' : CLOSED); expect(await answer(v.reads(copy))).toBe(CLOSED);
    expect(await answer(setProjectSecret(copy, 'scope', 'OWN', 'next', v.options, human))).toBe(CLOSED); expect(await answer(changeProjectSecretGrant(copy, 'scope', 'OTHER', 'grant', 'admin', v.options, human))).toBe(CLOSED);
    const asked = await cli({ ...v.f, root: copy }, HANDOVER); expect(asked.exit).not.toBe(0); /* also with a confirmed card */ expect(asked.text).toContain(CLOSED); expect(asked.text).not.toContain('names no computer');
    expect(await v.bytes()).toEqual(before); expect(await v.decisions()).toEqual([]);
  }, 90_000);
  it('a linked worktree keeps the vault of its main working tree under a new number', async () => {
    const v = await vaultCase(BTRFS), tree = v.f.root + '-side', linked = join(v.f.root, '.git/worktrees/side'); await cp(v.f.root, tree, { recursive: true, filter: from => !from.endsWith('.git') });
    await mkdir(linked, { recursive: true }); await writeFile(join(linked, 'commondir'), '../..\n'); await writeFile(join(linked, 'gitdir'), join(tree, '.git') + '\n'); await writeFile(join(tree, '.git'), `gitdir: ${linked}\n`);
    await v.renumber(); expect(await v.reads(tree)).toEqual(OPEN); expect(await v.reads()).toEqual(OPEN);
  }, 90_000);
  it('a machine that is proven later keeps what was known of each disk and never replaces it', async () => {
    machine.id = null; const v = await vaultCase(EXT4), known = (await v.record()).evidence!; expect(known).toMatchObject({ machineDigest: null, binding: { kind: expect.any(String) }, repository: { kind: expect.any(String) } });
    machine.id = 'c'.repeat(32); const other = { ...known.repository!, value: 'aaaaaaaaaaaaaaaa' }; await v.edit(value => { value.evidence!.repository = other; }); await v.set('own-value');
    expect((await v.record()).evidence).toEqual({ ...known, repository: other }); // a contradiction strengthens nothing
    await v.edit(value => { value.evidence = { ...known, binding: null }; }); const number = platform.linuxDeviceNumber((await stat(v.f.data, { bigint: true })).dev);
    await v.disk.use({ ...EXT4, number }, { project: { ...EXT4, number, base: '/bound' } }); await v.set('own-value'); // the repository's disk cannot be read now
    expect((await v.record()).evidence).toEqual({ ...known, machineDigest: expect.any(String) });
    // The data folder's own disk cannot be read: an installation that knows it stops first, so the record is asked alone.
    const { anchor } = await v.record() as unknown as { anchor: ProjectVaultAnchor }, renew = () => recordProjectVaultEvidence(v.directory, anchor, 2000, async () => 'a'.repeat(64));
    await v.disk.use({ ...EXT4, number, base: '/bound' }, { project: { ...EXT4, number } }); await v.edit(value => { value.evidence = { ...known, repository: null }; }); await renew();
    expect((await v.record()).evidence).toEqual({ ...known, machineDigest: 'a'.repeat(64) });
    await v.disk.use({ ...EXT4, number }); await v.edit(value => { value.evidence = { ...known, binding: other }; }); await renew(); expect((await v.record()).evidence).toEqual({ ...known, binding: other });
  }, 90_000);
  it('an earlier record is renewed only by a write that was allowed, at its unchanged place', async () => {
    const v = await vaultCase(BTRFS, 1), before = await v.bytes(), record = await v.record(), allowed = await readFile(v.policy, 'utf8'); expect(await v.reads()).toEqual(OPEN);
    await inspectConfiguredSecretInventory(v.f.root, 'scope', true, v.options);
    expect(await answer(setProjectSecret(v.f.root, 'scope', 'OWN', 'next', v.options, { attest: async () => false }))).toBe('AUTHORITY_WITNESS_REQUIRED');
    const policy = JSON.parse(allowed) as { grants: { resource: { kind: string } }[] };
    await writeFile(v.policy, JSON.stringify({ ...policy, grants: policy.grants.filter(grant => grant.resource.kind !== 'secret') })); platform.clearConfigCache();
    expect(await answer(v.set('next'))).toBe('SECRET_CHANGE_DENIED'); expect(await answer(v.grant('OTHER'))).toBe('SECRET_CHANGE_DENIED'); expect(await v.bytes()).toEqual(before);
    await writeFile(v.policy, allowed); platform.clearConfigCache(); await v.set('own-value');
    expect(await v.record()).toMatchObject({ ...record, schemaVersion: 2, evidence: { machineDigest: expect.any(String) } }); await v.renumber(); expect(await v.reads()).toEqual(OPEN);
  }, 90_000);
  it('an earlier record that closed opens once on the card that names what is bound again, and never needs it on this machine afterwards', async () => {
    const v = await vaultCase(BTRFS, 1), former = await v.record(); await v.renumber(); const before = await v.bytes();
    expect(await answer(v.reads())).toBe(CLOSED); expect(await answer(v.set('next'))).toBe(CLOSED);
    for (const args of [[...HANDOVER, '--yes'], [...HANDOVER, '--json']]) { const refused = await cli(v.f, args); expect(refused.exit).not.toBe(0); expect(refused.cards).toEqual([]); }
    expect(await answer(handOverProjectSecrets(v.f.root, 'scope', v.options, human))).toBe(CLOSED);
    let shown = ''; const declined = await cli(v.f, HANDOVER, { card: (title, body) => { shown = title + '\n' + body; return 'cancel'; } }); expect(declined.exit).not.toBe(0);
    const device = String((await stat(v.f.data, { bigint: true })).dev);
    for (const part of ['cannot prove that this is the same computer', `${v.f.data}, device number ${former.anchor.binding.device} → ${device}`, `${join(v.f.root, '.git')}, device number ${former.anchor.repository.device} → ${device}`]) expect(shown).toContain(part);
    expect(await v.bytes()).toEqual(before); expect(await v.decisions()).toEqual([]);
    expect((await succeed(v.f, HANDOVER)).cards).toHaveLength(1); expect(await v.decisions()).toEqual(['allow']); expect(await v.reads()).toEqual(OPEN);
    expect(await v.record()).toMatchObject({ schemaVersion: 2, anchor: { binding: { device }, repository: { device } }, evidence: { machineDigest: expect.any(String) }, handedOverAtMs: expect.any(Number) });
    await v.renumber(); expect(await v.reads()).toEqual(OPEN);
  }, 90_000);
  it('the confirmed card covers exactly the record and the place it showed, and the policy still decides', async () => {
    const v = await vaultCase(BTRFS, 1); await v.renumber(); const target = () => inspectSecretProjectTarget(v.f.root, 'scope', v.options, true), take = (shown: Awaited<ReturnType<typeof target>>) => answer(handOverProjectSecrets(v.f.root, 'scope', v.options, human, shown));
    const shown = await target(), before = await v.bytes(); expect(await take({ ...shown, vault: { ...shown.vault!, reopens: null } })).toBe(CLOSED); // consent to a move
    await v.renumber(); expect(await take(shown)).toBe('SECRET_PROJECT_TARGET_CHANGED'); expect(await v.bytes()).toEqual(before);
    const again = await target(); await v.edit(value => { value.anchor.binding.device += '7'; }); expect(await take(again)).toBe('SECRET_PROJECT_TARGET_CHANGED');
    const waiting = await target(), here = String((await stat(v.f.data, { bigint: true })).dev); await v.edit(value => { value.anchor.binding.device = value.anchor.repository.device = here; });
    expect(await answer(v.reads())).toBe('open'); expect(await take(waiting)).toBe('SECRET_PROJECT_TARGET_CHANGED'); await v.edit(value => { value.anchor.binding.device += '7'; }); // opened elsewhere meanwhile: no success that wrote nothing
    const allowed = await readFile(v.policy, 'utf8'), policy = JSON.parse(allowed) as { grants: { resource: { kind: string } }[] }, last = await target(), edited = await v.bytes(); expect(await v.decisions()).toEqual([]);
    await writeFile(v.policy, JSON.stringify({ ...policy, grants: policy.grants.filter(grant => grant.resource.kind !== 'secret') })); platform.clearConfigCache();
    expect(await take(last)).toBe('SECRET_CHANGE_DENIED'); expect(await v.decisions()).toEqual(['deny']); expect(await v.bytes()).toEqual(edited);
  }, 90_000);
  it('without any machine identity the number alone closes it to readers and writers, and every new number needs the card again', async () => {
    machine.id = null; const v = await vaultCase(BTRFS); expect(await v.record()).toMatchObject({ schemaVersion: 2, evidence: { machineDigest: null } });
    for (const decisions of [['allow'], ['allow', 'allow']]) {
      await v.edit(value => { value.anchor.binding.device += '7'; }); const before = await v.bytes();
      expect(await answer(v.reads())).toBe(CLOSED); expect(await answer(v.set('next'))).toBe(CLOSED); expect(await answer(v.grant('LENT'))).toBe(CLOSED); expect(await v.bytes()).toEqual(before);
      expect((await succeed(v.f, HANDOVER)).cards).toHaveLength(1); expect(await v.decisions()).toEqual(decisions); expect(await v.reads()).toEqual(OPEN);
    }
  }, 90_000);
  it('an attached project proves the machine through its source installation', async () => {
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }), p = await attach(f), options = { env: p.env }; await succeed(f, ADOPT);
    await setProjectSecret(p.root, p.scope, 'OWN', 'own-value', options, human); await restart(disk);
    expect(await (await openProjectSecrets(await context(p, 'read'), options))?.store?.get('OWN')).toBe('own-value');
  }, 60_000);
  it('on another computer a source with an attached project moves and takes its vault along; the attached project replaces its data folder with a copy', async () => {
    vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }), p = await attach(f); await succeed(f, ADOPT);
    for (const q of [f, p]) { await writeFile(join(q.root, '.deck'), 'DECK_FORMAT=1\nOWN=project\n'); await setProjectSecret(q.root, q.scope, 'OWN', 'own-value', { env: q.env }, human); }
    const relocate = (q: Project) => succeed(q, ['terminal', 'attach', '--relocate', '--scope', q.scope, '--apply'], { card: () => 'yes' }), handover = (q: Project) => succeed(q, ['secret', 'handover', '--scope', q.scope]);
    const read = async (q: Project) => projectCredentialResolver(await context(q, 'read'), q.scope, { env: q.env }).resolve('OWN');
    machine.id = 'd'.repeat(32); await restart(disk); await relocate(p); await relocate(f); expect(await answer(read(f))).toBe(CLOSED); expect(await answer(read(p))).toBe(CLOSED);
    const root = f.root + '-moved'; await rename(f.root, root); const data = await moved({ ...f, root, layout: { ...f.layout, bootstrapConfigPath: f.layout.bootstrapConfigPath.replace(f.root, root) } }), g = { ...data, root };
    await relocate(g); expect((await handover(g)).cards).toHaveLength(1); expect(await read(g)).toBe('own-value'); expect(await answer(read(p))).toBe(CLOSED);
    const own = p.layout.root; await rename(own, own + '-former'); await cp(own + '-former', own, { recursive: true, preserveTimestamps: true });
    expect((await handover(p)).cards).toHaveLength(1); expect(await read(p)).toBe('own-value'); expect(await read(g)).toBe('own-value');
  }, 90_000);
  it('a record of a later version is refused by every use and never overwritten', async () => {
    const v = await vaultCase(BTRFS); await v.edit(value => { value.schemaVersion = 3; }); const before = await v.bytes(), NEWER = 'SECRET_PROJECT_VAULT_NEWER';
    for (const use of [v.reads, () => v.set('next'), () => v.grant('OTHER'), () => handOverProjectSecrets(v.f.root, 'scope', v.options, human), async () => openProjectSecrets(await context(v.f, 'read'), v.options)]) expect(await answer(use())).toBe(NEWER);
    expect((await cli(v.f, HANDOVER)).cards).toEqual([]); expect(await listProjectVaults(installationSecretRoot(v.f.env)!)).toEqual([{ directory: v.directory, record: null }]); expect(await v.bytes()).toEqual(before);
  }, 60_000);
});
