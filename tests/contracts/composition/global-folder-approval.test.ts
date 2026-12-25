// A person's approval of a held global folder: what it refuses, what each cut leaves and what it may create.
import { chmod, lstat, symlink, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { globalConfigEnvironment, observeBootstrapState } from '#platform/index.js';
import { configuredSetup } from '#composition/core/setup/index.js';
import { openPtySession } from '../support/pty-session.js';
import { cli, SEALED, KILL_AT, removeProcessFixtures, fixture, witnessedInstall, tree, answerYes, ATTACH_TEXT, ATTACH, held } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); this process reads their installation with the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

it.skipIf(process.platform !== 'linux')('approving a renumbered shared folder leaves the other installation registered and says this one is not', async () => {
  const used = await fixture(), r = await fixture(), folder = r.env.DECKENT_GLOBAL_HOME, over = { DECKENT_LANGUAGE: '', KC_R11_DEVICE: folder };
  const there = { DECKENT_GLOBAL_HOME: folder, DECKENT_LANGUAGE: '' };
  expect((await used.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], undefined, undefined, there)).code).toBe(0);
  const first = openPtySession([process.execPath, cli, ...ATTACH], used.project, { ...used.env, DECKENT_GLOBAL_HOME: folder, TERM: 'xterm-256color' });
  try { await first.waitFor('(y)'); await answerYes(first); expect(await first.closed, first.flat()).toBe(0); }
  finally { await first.close(); }
  expect((await r.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], 'after:"phase":"pending"', undefined, { DECKENT_LANGUAGE: '' })).code).toBeNull();
  expect((await r.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], undefined, undefined, over)).code).toBe(0);
  const registration = await readFile(join(folder, 'installation/registration.json'), 'utf8');
  const session = openPtySession([process.execPath, '--import', KILL_AT, cli, 'terminal', 'attach', '--register', '--scope', 'project', '--apply'], r.project, { ...r.env, ...over, TERM: 'xterm-256color' });
  try {
    await session.waitFor('(y)');
    expect(session.flat()).toContain('That folder registers another installation');
    expect(session.flat()).toContain('Approve this global folder?');
    expect(session.flat()).not.toContain('Register this source installation');
    await answerYes(session);
    expect([await session.closed, session.flat().includes('this one was not registered')], session.flat()).toEqual([0, true]);
  } finally { await session.close(); }
  expect(await readFile(join(folder, 'installation/registration.json'), 'utf8')).toBe(registration);
  const after = await r.run(['init', '--json'], undefined, undefined, over);
  expect((JSON.parse(after.stdout) as { globalFolder?: unknown }).globalFolder).toBeUndefined();
}, 120_000);

it.skipIf(process.platform !== 'linux').each(['device', 'unrecorded'] as const)('approval of a %s folder never passes a replaced, unsafe or linked one, --yes included, and writes nothing there', async cause => {
  const h = await held(cause === 'unrecorded'), aside = `${h.folder}-aside`;
  const refused = async (label: string, code: string) => {
    const before = await tree(h.folder), result = await h.approve();
    expect.soft([result.code !== 0, result.text.includes(code)], `${label}: ${result.text}`).toEqual([true, true]);
    expect.soft(await tree(h.folder), label).toEqual(before);
  };
  const yes = await h.r.run([...ATTACH, '--yes'], undefined, undefined, h.over);
  expect.soft([yes.code !== 0, yes.stderr.includes('CLI_USAGE')], yes.stderr).toEqual([true, true]);
  await chmod(h.folder, 0o777);
  await refused('open to others', 'CONFIG_READ_IO_HOLD');
  await chmod(h.folder, 0o700);
  await rename(h.folder, aside); await symlink(aside, h.folder);
  await refused('symbolic link', 'INSTALLATION_FILE_UNSAFE');
  await rm(h.folder); await mkdir(h.folder, { mode: 0o700 }); // The same path, another directory.
  await refused('same path, new directory', 'INSTALLATION_GLOBAL_FOLDER_DIFFERENT');
  expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toBeUndefined();
}, 180_000);

// Every write an approval makes, each cut right after: the hold stays and the same command completes it.
it.skipIf(process.platform !== 'linux').each([['the approval record', 'after:"globalFolderApproval"'], ['the key store', 'store:'],
  ['the registration', 'renamed:/installation/registration.json'], ['the language', 'before:"done":true']] as const)(
  'an approval cut after writing %s keeps the hold until the same command completes it', async (_write, killAt) => {
    const h = await held(false, 'after:"phase":"committed"');
    const lost = await h.approve({ KC_R11_KILL_AT: killAt });
    expect(lost.code, lost.text).not.toBe(0);
    expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ done: false });
    expect(await h.notice()).toMatchObject({ cause: 'device', command: ATTACH_TEXT });
    const again = await h.approve();
    expect(again.code, again.text).toBe(0);
    expect(await h.notice()).toBeUndefined();
    expect(JSON.parse(await readFile(join(h.folder, 'config.json'), 'utf8'))).toMatchObject({ language: 'en', secrets: { store: SEALED } });
    expect(await readFile(join(h.folder, 'installation/registration.json'), 'utf8')).toContain(h.r.project);
    expect((await observeBootstrapState(h.r.project)).record?.recovery).toMatchObject({ globalFolderApproval: { done: true }, globalFolderSkipped: [],
      steps: { secretStore: expect.stringMatching(/^(set|kept)$/u), registration: expect.stringMatching(/^(registered|kept)$/u) } });
  }, 180_000);

// REV-267-r4 P1-2: the shared registration never appears empty. An empty or broken one is never written over: a record an older release lost
// cannot be told from one it never finished writing.
it.skipIf(process.platform !== 'linux')('the first shared registration publication survives a cut and never overwrites content', async () => {
  const cut = await held(), path = join(cut.folder, 'installation/registration.json');
  expect((await cut.approve({ KC_R11_KILL_AT: 'unrenamed:/installation/registration.json' })).code).not.toBe(0);
  expect.soft(await readFile(path, 'utf8').catch(() => null), 'after the cut').toBeNull();
  const again = await cut.approve();
  expect.soft(again.code, again.text).toBe(0);
  expect.soft(await readFile(path, 'utf8')).toContain(cut.r.project);
  const empty = await held(), emptyPath = join(empty.folder, 'installation/registration.json');
  await mkdir(dirname(emptyPath), { recursive: true, mode: 0o700 }); await writeFile(emptyPath, '', { mode: 0o600 });
  const unread = await empty.approve();
  expect.soft([unread.code !== 0, unread.text.includes('PROJECT_ATTACHMENT_INVALID')], unread.text).toEqual([true, true]);
  expect.soft(await readFile(emptyPath, 'utf8')).toBe('');
  expect.soft((await observeBootstrapState(empty.r.project)).record?.recovery['globalFolderApproval']).toBeUndefined();
  const broken = await held(), brokenPath = join(broken.folder, 'installation/registration.json');
  await mkdir(dirname(brokenPath), { recursive: true, mode: 0o700 }); await writeFile(brokenPath, '{', { mode: 0o600 });
  const refused = await broken.approve();
  expect.soft(refused.code, refused.text).not.toBe(0);
  expect.soft(await readFile(brokenPath, 'utf8')).toBe('{');
}, 180_000);

// REV-267-r4 P1-1: the approval is bound to the folder shown; another directory at the same path receives none of its writes.
it.skipIf(process.platform !== 'linux').each([['the approval record', 'replace:"globalFolderApproval"'], ['the key store', 'replace-after:/config.json'],
  ['the registration', 'replace-after:/installation/registration.json']] as const)(
  'a global folder replaced at the same path after %s gets no further write and a new card', async (_write, killAt) => {
    const h = await held(false, 'after:"phase":"committed"');
    const lost = await h.approve({ KC_R11_KILL_AT: killAt, KC_R11_REPLACE: h.folder });
    expect.soft(lost.code, lost.text).not.toBe(0);
    expect(await lstat(`${h.folder}-replaced`).then(() => true, () => false), 'the folder was replaced').toBe(true);
    expect.soft(Object.keys(await tree(h.folder) ?? {}).filter(name => /config\.json$|registration\.json$|secrets/u.test(name)), lost.text).toEqual([]);
    expect.soft((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ done: false });
    expect.soft(await h.notice()).toMatchObject({ cause: 'folder' });
  }, 120_000);

// The card and its stages share the folder the command selected: another directory at that path gets nothing.
it.skipIf(process.platform !== 'linux')('a setup stage of a command writes nothing into another global folder that took its path', async () => {
  const f = await witnessedInstall(witness);
  await f.apply();
  const env = await globalConfigEnvironment(process.env);
  await rename(f.home, `${f.home}-aside`); await mkdir(f.home, { mode: 0o700 });
  const setup = configuredSetup({}, { attest: async () => true });
  for (const [op, input] of [['config.set', { keyPath: 'language', value: 'tr', layer: 'global' }], ['identity-profile.preview', { profile: { id: 'core:solo', version: 1 } }]] as const) {
    const result = await setup.applySetupStage(f.project, { id: 'core:language', operation: { id: op, input: { ...input, scopeId: 'project' } } } as never,
      { env, scopeId: 'project' } as never);
    expect.soft(result, op).toMatchObject({ status: 'refused', code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  }
  expect(await readdir(f.home)).toEqual([]);
}, 60_000);
