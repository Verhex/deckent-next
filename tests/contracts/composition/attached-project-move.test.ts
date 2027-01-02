import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as principal from '#adapters/core/local-principal/index.js';
import * as adapters from '#adapters/index.js';
import * as platform from '#platform/index.js';
import type { ReadableInstallationRegistration, ReadableProjectAttachment } from '#domain/index.js';
import { executeConfiguredProjectAttachment } from '#composition/core/installation/index.js';
import { grantConfiguredModelUse, revokeConfiguredModelUse } from '#composition/core/model-use-grant/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { BUS, storeDisks, type Disk } from '../support/store-disks.js';
import { kernelStat } from '../support/store-statfs.js';
import { ADOPT } from '../support/store-interruptions.js';
import { cli, succeed } from '../support/store-person.js';
import { attach, installation, PHRASE, storeUpgradeCase, type Installation, type Project } from '../support/store-upgrade.js';
import { arrive, contentOf, dies, MOVE } from '../support/store-move.js';
import { interruptedConfigApproval } from '../support/interrupted-config-approval.js';

// An attached project whose source has already been reconciled (registration v3) and that then arrives at the same path in new files. The files are
// really copied; the machine identity and the device number are the case's own.
const machine = vi.hoisted(() => ({ id: 'c'.repeat(32) }));
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => {
  const real = (await import('../support/store-crash.js')).interruptible((await import('../support/store-statfs.js')).withKernelStat(await original()));
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => args[0] === '/etc/machine-id' ? machine.id : real.readFile(...args)) as typeof real.readFile };
});
storeUpgradeCase();
const OLD = 'c'.repeat(32), left: string[] = [], disks: Awaited<ReturnType<typeof storeDisks>>[] = [];
afterEach(async () => { machine.id = OLD; for (const path of left.splice(0)) await rm(path, { recursive: true, force: true }); for (const disk of disks.splice(0)) await disk.clean(); });
const DISK: Disk = { type: 'btrfs', number: '0:31', base: '/@home', source: '/dev/sda', bus: BUS.ata, pool: [BUS.ata] };
const RELOCATE = (scope: string) => ['terminal', 'attach', '--relocate', '--scope', scope, '--apply'], yes = { card: () => 'yes' }, CHANGED = 'PROJECT_ATTACHMENT_CHANGED';
type Case = { f: Installation; p: Project; disk: Awaited<ReturnType<typeof storeDisks>> };
const context = (p: Project, access: 'read' | 'write') => { platform.clearConfigCache(); return loadConfiguredScopeContext(p.root, p.scope, { env: p.env, force: true }, access); };
const restart = async ({ disk }: Case) => { kernelStat.boot += 16; await disk.use({ ...DISK, number: `0:${31 + kernelStat.boot}` }); };
/** An attached project after one restart: its source's first write recorded the new number, so the registration is v3. */
const attached = async (): Promise<Case> => {
  vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  const disk = await storeDisks(DISK); disks.push(disk);
  const f = await installation({ files: 'pair', ledger: 'new', disk }), p = await attach(f); await succeed(f, ADOPT); return { f, p, disk };
};
const restarted = async (both = true): Promise<Case> => {
  const c = await attached(), { f, p } = c;
  await restart(c); await context(f, 'write'); if (both) await context(p, 'write'); expect((await registration(f)).schemaVersion).toBe(3); return c;
};
const moved = async (c: Case, id = 'd') => { await rm(c.f.base + '-left', { recursive: true, force: true }); left.push(await arrive(c.f)); machine.id = id.repeat(32); };
const registrationPath = (f: Pick<Installation, 'global'>) => join(f.global, 'installation/registration.json'), attachmentPath = (p: Project) => platform.productResourcePath(p.layout, 'projectAttachment');
const registration = async (f: Pick<Installation, 'global'>) => JSON.parse(await readFile(registrationPath(f), 'utf8')) as ReadableInstallationRegistration;
const reference = async (p: Project) => JSON.parse(await readFile(attachmentPath(p), 'utf8')) as ReadableProjectAttachment;
const records = async ({ f, p }: Case) => [await readFile(registrationPath(f), 'utf8'), await readFile(attachmentPath(p), 'utf8')];
const works = async (p: Project, name: string) => { await (await p.open(p.scope)).set(name, 'value'); expect(await (await p.open(p.scope)).get('BACKUP_PASSPHRASE')).toBe(PHRASE); };
const open = async ({ f, p }: Case, name: string) => {
  await works(f, 'F_' + name); await works(p, 'P_' + name); expect((await context(p, 'write')).projectId).toBeTruthy();
  const own = await f.start(), attached = await p.start(); await p.stop(attached); await f.stop(own);
};
const rebinds = async (p: Project) => (await p.events(p.scope)).filter(event => event.kind === 'installation-rebind' && event['part'] === 'target');
/** How often `work` tells the person that the audit evidence is incomplete. */
const notices = async (work: () => Promise<unknown>) => {
  const lines: string[] = [], stderr = vi.spyOn(process.stderr, 'write').mockImplementation((text => { lines.push(String(text)); return true; }) as typeof process.stderr.write);
  try { await work(); } finally { stderr.mockRestore(); } return { told: lines.filter(text => text.includes('rebinding audit record is incomplete')).length };
};
const ROW = { class: 'moved', admission: { basis: 'human-tty', witness: null }, transition: 'keep', changedFields: ['attachment.location'], failure: null };

it.skipIf(process.platform !== 'linux')('model use needs a fresh card after a sealed but interrupted settings write on the same lease', async () => {
  vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  const f = await installation({ files: 'none', ledger: 'new' }), p = await attach(f), path = p.layout.bootstrapConfigPath;
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), schema_version: 5 }));
  const options = { env: p.env, force: true }, submit = () => grantConfiguredModelUse(p.root, p.scope, options);
  let leaseId: string | undefined;
  const result = await interruptedConfigApproval(p.root, options, p.scope, 'schema_version', submit, async () => {
    await expect(submit()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_INCOMPLETE' });
    const lease = (await registration(f)).entries[0]!.modelLease!;
    leaseId ??= lease.leaseId;
    expect(lease).toMatchObject({ state: 'pending', leaseId });
  });
  expect(result).toMatchObject({ state: 'active', leaseId });
  expect(JSON.parse(await readFile(path, 'utf8')).schema_version).toBe(6);
});

describe.skipIf(process.platform !== 'linux')('an attached project that arrives in new files after its source was reconciled', () => {
  it('restart, then a new computer, then another one, then a restart: one command and one card a move, none for the restart; binding and audit stay', async () => {
    const c = await restarted(), { f, p } = c, first = (await registration(f)).entries[0]!;
    for (const id of ['d', 'e']) {
      await moved(c, id); const rows = [(await rebinds(p)).length, (await rebinds(f)).length];
      expect((await cli(p, ['secret', 'list', '--scope', 'attached'])).text).toContain(CHANGED);
      expect((await succeed(p, RELOCATE('attached'), yes)).cards).toHaveLength(1);
      const { attachment, ...entry } = (await registration(f)).entries[0]!, { attachment: before, ...kept } = first;
      expect(entry).toEqual(kept); expect({ ...attachment, schemaVersion: 1, location: null }).toEqual({ ...before, schemaVersion: 1, location: null });
      expect(await reference(p)).toEqual(attachment); expect(attachment.location.inode).toBe(String((await stat(p.root)).ino));
      // Asked again before the source moved: nothing is left to write.
      const written = await records(c), again = await succeed(p, RELOCATE('attached'), yes); expect(again.text).toContain('already up to date'); expect(await records(c)).toEqual(written);
      for (const [at, owner] of [p, f].entries()) { const added = (await rebinds(owner)).slice(rows[at]); expect(added).toMatchObject([{ ...ROW, phase: 'intent' }, { ...ROW, phase: 'succeeded' }]); expect(added[0]!['projectId']).toBe(before.projectId); }
      expect((await succeed(f, ADOPT)).cards).toEqual([MOVE]); await open(c, 'AFTER_' + id.toUpperCase());
    }
    await restart(c); expect((await context(p, 'read')).projectId).toBe(first.attachment.projectId); await context(f, 'write'); await open(c, 'RESTARTED');
    await restart(c); await open(c, 'PROJECT_AFTER');
  }, 180_000);
  it('the source first, which left the project closed until now', async () => {
    const c = await restarted(false), { f, p } = c; await moved(c);
    await succeed(f, RELOCATE('scope'), yes); expect((await registration(f))).not.toHaveProperty('lineage');
    expect((await cli(p, ['secret', 'list', '--scope', 'attached'])).text).toContain(CHANGED);
    await succeed(p, RELOCATE('attached'), yes); await succeed(f, ADOPT); await open(c, 'BACK');
  }, 90_000);
  it.each([['project', 'source'], ['source', 'project']])('the same disk in another computer under another number, the %s before the %s', async first => {
    const c = await restarted(), { f, p } = c; await restart(c); machine.id = 'd'.repeat(32);
    if (first === 'source') await succeed(f, RELOCATE('scope'), yes);
    await succeed(p, RELOCATE('attached'), yes); await succeed(f, ADOPT); await open(c, 'BACK');
  }, 90_000);
  it('model use is granted and revoked right after a restart, before any other write recorded the new number', async () => {
    const c = await restarted(), { f, p } = c, options = { env: p.env, force: true }, path = p.layout.bootstrapConfigPath;
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')) as object, schema_version: 5 })); // the grant writes the project's settings, and that write records the number
    await restart(c); const before = (await registration(f)).entries[0]!.attachment;
    expect((await grantConfiguredModelUse(p.root, 'attached', options)).state).toBe('active'); await restart(c);
    expect(await revokeConfiguredModelUse(p.root, before.projectId, options)).toMatchObject({ status: 'lease-revoked' });
    const now = await registration(f); expect(now).toMatchObject({ schemaVersion: 3, entries: [{ state: 'active', modelLease: { state: 'revoked' } }] }); expect(now).toHaveProperty('lineage'); await open(c, 'AFTER');
  }, 60_000);
  it('a stop at any write is finished by the same command', async () => {
    const c = await restarted(), { f, p } = c; await moved(c); const before = await records(c); let cuts = 0, half = 0;
    for (let at = 0, done = false; !done; at++) {
      await writeFile(registrationPath(f), before[0]!); await writeFile(attachmentPath(p), before[1]!);
      done = await dies([dirname(registrationPath(f)), attachmentPath(p)], at, () => cli(p, RELOCATE('attached'), yes));
      const now = await records(c); if (!done) cuts++; if (now[1] !== before[1] && now[0] === before[0]) half++;
      await succeed(p, RELOCATE('attached'), yes); expect((await registration(f)).entries[0]!.attachment, `cut ${at}`).toEqual(await reference(p));
      expect((await reference(p)).location.inode).toBe(String((await stat(p.root)).ino));
    }
    expect(cuts).toBeGreaterThan(2); expect(half).toBeGreaterThan(0); await succeed(f, ADOPT); await open(c, 'BACK');
  }, 180_000);
  it('without the person, for other records or another folder than the card showed, no byte changes', async () => {
    const c = await restarted(), { f, p } = c; await moved(c); // A read may open the ledger's own -wal and -shm files.
    const all = async () => Object.fromEntries(Object.entries(await contentOf(f.global, dirname(attachmentPath(p)))).filter(([path]) => !/-(wal|shm)$/u.test(path))), before = await all();
    const unchanged = async () => expect(await all()).toEqual(before);
    const direct = (input: object = {}) => executeConfiguredProjectAttachment(p.root, { action: 'relocate', scopeId: 'attached', ...input }, { env: p.env });
    // No approval of these exact records: only the repair without a person, which refuses another folder as before.
    await expect(direct()).rejects.toMatchObject({ code: CHANGED }); await expect(direct({ expect: 'a'.repeat(64) })).rejects.toMatchObject({ code: CHANGED }); await unchanged();
    vi.mocked(principal.attestLocalInteractiveTerminal).mockResolvedValue(false); expect((await cli(p, RELOCATE('attached'), yes)).text).toContain('AUTHORITY_WITNESS_REQUIRED');
    vi.mocked(principal.attestLocalInteractiveTerminal).mockResolvedValue(true);
    vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE'); expect((await cli(p, RELOCATE('attached'), yes)).text).toContain('AUTHORITY_WITNESS_REQUIRED'); vi.mocked(platform.automationMarker).mockReturnValue(null);
    await expect(adapters.withMcpPrincipal(() => direct())).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect((await cli(p, RELOCATE('scope'), yes)).cards).toEqual([]); expect((await cli(p, RELOCATE('attached'), { card: () => 'no' })).exit).toBe(1); await unchanged();
    // Another path: the refusal names the recorded one.
    await rename(p.root, p.root + '-else'); expect((await cli({ ...p, root: p.root + '-else' }, RELOCATE('attached'), yes)).text).toContain(p.root); await rename(p.root + '-else', p.root); await unchanged();
  }, 90_000);
  it.each(['the folder', 'the global folder', 'the registration', 'the registration version', 'the project identity'] as const)('%s changed while the card was open', async what => {
    const c = await restarted(), { f, p } = c; await moved(c);
    const { writeFileSync, renameSync, cpSync, readFileSync } = await import('node:fs'); let changed: string[] = [];
    const now = () => [readFileSync(registrationPath(f), 'utf8'), readFileSync(attachmentPath(p), 'utf8')];
    const done = await cli(p, RELOCATE('attached'), { card: () => {
      if (what === 'the folder') { renameSync(p.root, p.root + '-other'); cpSync(p.root + '-other', p.root, { recursive: true }); }
      if (what === 'the global folder') { renameSync(f.global, f.global + '-other'); cpSync(f.global + '-other', f.global, { recursive: true }); }
      if (what === 'the registration') { const record = JSON.parse(now()[0]!) as { entries: object[] }; writeFileSync(registrationPath(f), JSON.stringify({ ...record, entries: [{ ...record.entries[0], planDigest: 'b'.repeat(64) }] })); }
      if (what === 'the registration version') { const { lineage: none, ...record } = JSON.parse(now()[0]!) as { lineage?: object }; void none; writeFileSync(registrationPath(f), JSON.stringify({ ...record, schemaVersion: 2 })); }
      if (what === 'the project identity') { const path = join(platform.productResourcePath(p.layout, 'projectIdentity'), 'identity.json'); writeFileSync(path, readFileSync(path, 'utf8').replace(/"projectId": ?"[^"]+"/u, '"projectId":"0b0a7f3e-6f0e-4d43-9d0a-0f6f0d5f2a11"')); }
      changed = now(); return 'yes';
    } });
    expect(done.exit).not.toBe(0); expect(done.cards).toHaveLength(1); expect(done.text).toMatch(what === 'the global folder' ? /CONFIG_CONCURRENT_REVISION_HOLD/u : /PROJECT_ATTACHMENT_(CHANGED|DENIED)/u); expect(await records(c)).toEqual(changed);
  }, 60_000);
  it.each([['revoked', { state: 'revoked' }], ['pending', { state: 'pending' }], ['company', {}], ['person', {}]] as const)('a %s binding stays closed', async (what, entry) => {
    const c = await restarted(), { f, p } = c; await moved(c); const record = await registration(f), local = await reference(p);
    const other = what === 'company' ? { companyId: 'other' } : what === 'person' ? { actor: { ...local.actor, subject: '4242' } } : {};
    await writeFile(registrationPath(f), JSON.stringify({ ...record, entries: record.entries.map(item => ({ ...item, ...entry })) })); await writeFile(attachmentPath(p), JSON.stringify({ ...local, ...other }));
    const before = await records(c); expect((await cli(p, RELOCATE('attached'), yes)).exit).not.toBe(0); expect(await records(c)).toEqual(before);
  }, 60_000);
  it('a withdrawn permission is given back by the command the preview shows; nothing else opens a reconciled record', async () => {
    const c = await restarted(), { f, p } = c, options = { env: p.env, force: true }, { attachment } = (await registration(f)).entries[0]!, id = attachment.projectId;
    const preview = async () => (await succeed(p, ['terminal', 'attach', '--preview', '--scope', 'attached'])).text;
    const command = (text: string) => ['terminal', 'attach', '--restore', id, '--expect', /--expect ([a-f0-9]{64})/u.exec(text)![1]!, '--apply'];
    // Never given (its attach stopped before the permission): the preview shows the same command.
    const { modelLease: none, ...entry } = (await registration(f)).entries[0]!; void none; await writeFile(registrationPath(f), JSON.stringify({ ...await registration(f), entries: [entry] }));
    // Arrived in other files, it is told to relocate first.
    const swap = async () => { await rename(p.root, p.root + '-else'); await (await import('node:fs/promises')).cp(p.root + '-else', p.root, { recursive: true }); }, back = async () => { await rm(p.root, { recursive: true }); await rename(p.root + '-else', p.root); };
    await swap(); expect(await preview()).toContain('--relocate'); await back();
    const never = await preview(); expect(never).toContain('has no permission to use'); await succeed(p, command(never), yes); expect((await registration(f)).entries[0]).toMatchObject({ state: 'active', modelLease: { state: 'active' } });
    const active = await registration(f); await expect(executeConfiguredProjectAttachment(p.root, { action: 'restore', projectId: id, expect: 'a'.repeat(64) }, options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
    await succeed(p, ['terminal', 'attach', '--lease-revoke', id, '--apply'], yes); const withdrawn = await records(c), shown = command(await preview());
    const refused = async (argv: string[], text: string, at: { root: string } = p, card: () => 'yes' | 'no' = () => 'yes') => { expect((await cli({ ...p, ...at }, argv, { card })).text).toContain(text); expect(await records(c)).toEqual(withdrawn); };
    await refused([...shown.slice(0, 5), 'a'.repeat(64), '--apply'], CHANGED); await refused(shown, '', p, () => 'no');
    vi.mocked(principal.attestLocalInteractiveTerminal).mockResolvedValue(false); await refused(shown, 'AUTHORITY_WITNESS_REQUIRED'); vi.mocked(principal.attestLocalInteractiveTerminal).mockResolvedValue(true);
    vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE'); await refused(shown, 'AUTHORITY_WITNESS_REQUIRED'); vi.mocked(platform.automationMarker).mockReturnValue(null);
    // The same path in other files.
    await swap(); await refused(shown, 'PROJECT_ATTACHMENT_INVALID'); await back();
    expect((await succeed(p, shown, yes)).cards).toHaveLength(1); const now = await registration(f); expect(now).toHaveProperty('lineage'); expect(now.schemaVersion).toBe(3); expect(now.entries[0]!.attachment).toEqual(active.entries[0]!.attachment); await open(c, 'GIVEN');
    // A withdrawn binding stays closed, with or without its lease.
    for (const action of ['--revoke', '--detach']) { await succeed(p, ['terminal', 'attach', action, id, '--apply'], yes); const closed = await records(c);
      const text = await preview(); expect(text).not.toContain('--restore'); expect(text).toContain('cannot restore it'); expect((await cli(p, [...shown.slice(0, 5), 'a'.repeat(64), '--apply'], yes)).text).toContain('PROJECT_ATTACHMENT_REVOKED'); expect(await records(c)).toEqual(closed);
      if (action === '--revoke') await writeFile(registrationPath(f), JSON.stringify(now)); }
  }, 120_000);
  it.each([['project', 'new files'], ['source', 'new files'], ['project', 'the same disk'], ['source', 'the same disk']] as const)('a person who lost the scope in the %s policy cannot approve %s', async (owner, how) => {
    const c = await restarted(), { f, p } = c; if (how === 'new files') await moved(c); else { await restart(c); machine.id = 'd'.repeat(32); }
    const at = owner === 'project' ? p : f, path = platform.productResourcePath(at.layout, 'policy'), policy = JSON.parse(await readFile(path, 'utf8')) as { grants: { scopes: unknown }[] };
    await writeFile(path, JSON.stringify({ ...policy, grants: policy.grants.map(grant => ({ ...grant, scopes: ['elsewhere'] })) })); platform.clearConfigCache();
    const before = await records(c), done = await cli(p, RELOCATE('attached'), yes); expect(done.text).toMatch(/POLICY_DENIED|SCOPE_UNKNOWN/u); expect(await records(c)).toEqual(before);
    await writeFile(path, JSON.stringify(policy)); await succeed(p, RELOCATE('attached'), yes); await succeed(f, ADOPT); await open(c, 'BACK');
  }, 90_000);
  it('another project at the source\'s old path gets no audit row; the person is told the evidence is incomplete', async () => {
    const c = await restarted(), { f, p } = c; await moved(c); const path = join(f.root, '.deckent/project-identity/identity.json'), own = await readFile(path, 'utf8'), rows = [(await rebinds(p)).length, (await rebinds(f)).length];
    await writeFile(path, own.replace(/"projectId": ?"[^"]+"/u, '"projectId":"0b0a7f3e-6f0e-4d43-9d0a-0f6f0d5f2a11"'));
    expect(await notices(() => succeed(p, RELOCATE('attached'), yes))).toEqual({ told: 1 }); expect([(await rebinds(p)).length, (await rebinds(f)).length]).toEqual([rows[0]! + 2, rows[1]]);
  }, 60_000);
  it('a stop on the same disk after the source was relocated is finished by the same command', async () => {
    const c = await restarted(), { f, p } = c; await restart(c); machine.id = 'd'.repeat(32); await succeed(f, RELOCATE('scope'), yes); expect(await registration(f)).not.toHaveProperty('lineage');
    const before = await records(c); let half = 0;
    for (let at = 0, done = false; !done; at++) {
      await writeFile(registrationPath(f), before[0]!); await writeFile(attachmentPath(p), before[1]!);
      done = await dies([dirname(registrationPath(f)), attachmentPath(p)], at, () => cli(p, RELOCATE('attached'), yes));
      const now = await records(c); if (now[1] !== before[1] && now[0] === before[0]) half++;
      await succeed(p, RELOCATE('attached'), yes); expect((await registration(f)).entries[0]!.attachment, `cut ${at}`).toEqual(await reference(p));
    }
    expect(half).toBeGreaterThan(0);
    // Two records that differ in any other way stay refused.
    const place = await reference(p); await writeFile(registrationPath(f), before[0]!); await writeFile(attachmentPath(p), JSON.stringify({ ...place, location: { ...place.location, device: '7' } }));
    const odd = await records(c); expect((await cli(p, RELOCATE('attached'), yes)).text).toContain('PROJECT_ATTACHMENT_DENIED'); expect(await records(c)).toEqual(odd);
    await writeFile(attachmentPath(p), JSON.stringify(place)); await succeed(p, RELOCATE('attached'), yes); await succeed(f, ADOPT); await open(c, 'BACK');
  }, 180_000);
  it('model permission: a restart in between, a reference of an unknown format, and another binding between the two steps', async () => {
    const c = await restarted(), { f, p } = c, options = { env: p.env, force: true }, id = (await registration(f)).entries[0]!.attachment.projectId;
    const LEASE_REVOKE = ['terminal', 'attach', '--lease-revoke', id, '--apply'], shown = async () => { const { text } = await succeed(p, ['terminal', 'attach', '--preview', '--scope', 'attached']);
      return ['terminal', 'attach', '--restore', id, '--expect', /--restore \S+ --expect ([a-f0-9]{64})/u.exec(text)![1]!, '--apply']; };
    await grantConfiguredModelUse(p.root, 'attached', options); await succeed(p, LEASE_REVOKE, yes);
    // The new device number is not recorded yet.
    await restart(c); const before = await records(c), restore = await shown(); expect(await records(c)).toEqual(before);
    await succeed(p, restore, yes); expect((await registration(f)).entries[0]).toMatchObject({ state: 'active', modelLease: { state: 'active' } }); await open(c, 'RESTARTED');
    const local = await readFile(attachmentPath(p), 'utf8'), unknown = async () => writeFile(attachmentPath(p), JSON.stringify({ ...JSON.parse(local) as object, schemaVersion: 3 }));
    const refused = async (argv: string[]) => { const kept = await records(c); expect((await cli(p, argv, yes)).text).toContain('PROJECT_ATTACHMENT_NEWER_RECORD'); expect(await records(c)).toEqual(kept); };
    await unknown(); await refused(LEASE_REVOKE); await writeFile(attachmentPath(p), local); await succeed(p, LEASE_REVOKE, yes); const restoring = await shown(); await unknown(); await refused(restoring); await refused(['terminal', 'attach', '--preview', '--scope', 'attached']); await writeFile(attachmentPath(p), local);
    // Between the restore and its permission the same path gets another binding.
    const { hold } = adapters.FileProjectAttachmentStore.prototype, other = 'a3f0c9d2-5b1e-4c77-8f43-2f7d6f1f0b55'; let swapped = false;
    vi.spyOn(adapters.FileProjectAttachmentStore.prototype, 'hold').mockImplementation(async function (this: adapters.FileProjectAttachmentStore, work) {
      const done: unknown = await hold.call(this, work);
      if (!swapped && (done as { result?: { status?: string } } | null)?.result?.status === 'restored') { swapped = true; const record = await registration(f), mine = await reference(p);
        await writeFile(registrationPath(f), JSON.stringify({ ...record, entries: record.entries.map(item => ({ ...item, attachment: { ...item.attachment, commandId: other } })) })); await writeFile(attachmentPath(p), JSON.stringify({ ...mine, commandId: other })); }
      return done as never;
    });
    expect((await cli(p, await shown(), yes)).text).toContain(CHANGED); expect(swapped).toBe(true); expect((await registration(f)).entries[0]).not.toHaveProperty('modelLease');
  }, 120_000);
  it.each([['new files', 'project'], ['new files', 'source'], ['new files', 'only the project'], ['the same disk', 'project'], ['the same disk', 'source'], ['the same disk', 'only the project'], ['new files, no restart before', 'only the project']] as const)('a beta.2.2 ledger that still waits for its upgrade: %s, %s before the store', async (how, first) => {
    const c = how.endsWith('before') ? await attached() : await restarted(), { f, p } = c; if (how !== 'the same disk') await moved(c); else { await restart(c); machine.id = 'd'.repeat(32); }
    for (const at of [f, p]) { const db = new DatabaseSync(at.ledger); db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close(); }
    const project = async () => { const { told } = await notices(() => succeed(p, RELOCATE('attached'), yes)); if (!how.endsWith('before')) expect(told).toBe(1); }, source = () => succeed(f, RELOCATE('scope'), yes);
    // The older ledger's company pins are asked, not passed over: a scope pinned to another company stays closed.
    const sql = (at: Project, text: string) => { const db = new DatabaseSync(at.ledger); db.exec(text); db.close(); }, [at, scope] = first === 'source' ? [f, 'scope'] as const : [p, 'attached'] as const, before = await records(c);
    if (!how.endsWith('before')) { sql(at, "INSERT INTO companies(company_id) VALUES('other'); UPDATE scope_registry SET company_id='other'");
      expect((await cli(at, RELOCATE(scope), yes)).text).toContain('SCOPE_UNKNOWN'); expect(await records(c)).toEqual(before);
      sql(at, "UPDATE scope_registry SET company_id='default'; DELETE FROM companies WHERE company_id='other'"); }
    for (const step of { project: [project, source], source: [source, project], 'only the project': [project] }[first]) await step();
    expect([f.version(), p.version()]).toEqual([75, 75]); expect((await succeed(f, ADOPT)).cards).toEqual([MOVE]);
    for (const at of [f, p]) await at.stop(await at.start()); // the upgrade
    expect([f.version(), p.version()]).toEqual([83, 83]); await open(c, 'BACK');
  }, 90_000);
  it.each(['before', 'after'])('a project without its local reference gets no permission back %s a restart, and no byte changes', async when => {
    const c = await restarted(), { f, p } = c, options = { env: p.env, force: true }, id = (await registration(f)).entries[0]!.attachment.projectId;
    await grantConfiguredModelUse(p.root, 'attached', options); await succeed(p, ['terminal', 'attach', '--lease-revoke', id, '--apply'], yes); if (when === 'after') await restart(c);
    const shown = (await succeed(p, ['terminal', 'attach', '--preview', '--scope', 'attached'])).text, digest = /--restore \S+ --expect ([a-f0-9]{64})/u.exec(shown)![1]!;
    // A partly restored project: its identity, policy and ledger are there, the reference and the setting that names the registration are not.
    const path = p.layout.bootstrapConfigPath, { installation: { sharedRegistrationId: none, ...rest }, ...config } = JSON.parse(await readFile(path, 'utf8')) as { installation: { sharedRegistrationId: string } }; void none;
    await writeFile(path, JSON.stringify({ ...config, installation: rest })); await rm(attachmentPath(p)); platform.clearConfigCache();
    const before = await readFile(registrationPath(f), 'utf8');
    expect((await cli(p, ['terminal', 'attach', '--preview', '--scope', 'attached'])).text).not.toContain('--restore');
    // The digest of a preview by a build that still took the restart's word.
    await expect(executeConfiguredProjectAttachment(p.root, { action: 'restore', projectId: id, expect: digest }, options)).rejects.toMatchObject({ code: expect.stringMatching(/^PROJECT_ATTACHMENT_/u) as string });
    expect(await readFile(registrationPath(f), 'utf8')).toBe(before);
  }, 60_000);
});
