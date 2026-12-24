// A person's approval of a held global folder: what it refuses, what each cut leaves and what it may create.
import { randomUUID } from 'node:crypto';
import { chmod, cp, lstat, symlink, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { globalConfigEnvironment, observeBootstrapState, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { configuredSetup } from '#composition/core/setup/index.js';
import { openPtySession } from '../support/pty-session.js';
import { cli, SEALED, KILL_AT, removeProcessFixtures, fixture, otherIdentity, witnessedInstall, tree, answerYes, ATTACH_TEXT, ATTACH, held } from '../support/secret-default-process.js';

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

// REV-267-r7: the answer to a missing folder's card only creates it, so no write is ever carried into a folder by that answer.
it.skipIf(process.platform !== 'linux')('a missing folder is only created by the first answer, and an earlier answer never passes the folder that exists now', async () => {
  const h = await held('older');
  await rm(h.folder, { recursive: true });
  const record = (await observeBootstrapState(h.r.project)).record;
  const card = async () => (JSON.parse((await h.r.run([...ATTACH.slice(0, -1), '--preview', '--json'], undefined, undefined, h.over)).stdout) as { planDigest: string }).planDigest;
  // With a given digest the run ends at the created folder: the second card needs a second command.
  const given = openPtySession([process.execPath, '--import', KILL_AT, cli, ...ATTACH, '--expect', await card()], h.r.project, { ...h.r.env, ...h.over, TERM: 'xterm-256color' });
  try {
    await given.waitFor('(y)'); await answerYes(given);
    expect([await given.closed, given.flat().includes('Global folder created, empty'), given.flat().includes('the encrypted file key store')], given.flat()).toEqual([0, true, false]);
  } finally { await given.close(); }
  expect(await tree(h.folder)).toEqual({});
  expect((await observeBootstrapState(h.r.project)).record).toEqual(record);
  await rm(h.folder, { recursive: true });
  const session = openPtySession([process.execPath, '--import', KILL_AT, cli, ...ATTACH], h.r.project, { ...h.r.env, ...h.over, TERM: 'xterm-256color' });
  try {
    await session.waitFor('(y)');
    expect.soft(session.flat()).toContain('only creates it');
    // Yes to the first card; the second one names what an approval writes.
    for (let tries = 0; tries < 40 && session.exited() === null && !session.flat().includes('the encrypted file key store'); tries++) {
      await session.type('y'); await session.waitFor('the encrypted file key store', 0, 1_500).catch(() => undefined);
    }
    expect(session.flat()).toContain('Global folder created, empty');
    await answerYes(session, 'n');
    expect(await session.closed, session.flat()).toBe(1);
  } finally { await session.close(); }
  expect(await tree(h.folder)).toEqual({});
  expect((await observeBootstrapState(h.r.project)).record).toEqual(record);
  const shown = await card();
  await rename(h.folder, `${h.folder}-aside`); await mkdir(h.folder, { mode: 0o700 });
  expect(await card()).not.toBe(shown);
  const stale = openPtySession([process.execPath, '--import', KILL_AT, cli, ...ATTACH, '--expect', shown], h.r.project, { ...h.r.env, ...h.over, TERM: 'xterm-256color' });
  try {
    await stale.waitFor('(y)'); await answerYes(stale);
    expect.soft([await stale.closed, stale.flat().includes('PROJECT_ATTACHMENT_CHANGED')], stale.flat()).toEqual([78, true]);
  } finally { await stale.close(); }
  expect([await tree(h.folder), await tree(`${h.folder}-aside`)]).toEqual([{}, {}]);
  expect((await observeBootstrapState(h.r.project)).record).toEqual(record);
}, 120_000);

it.skipIf(process.platform !== 'linux').each([['with its own settings', {}, ['/config.json']], ['that is still empty', { KC_R11_FOREIGN_EMPTY: '1' }, []]] as const)(
  'a folder %s that appears while a missing one is approved is refused and left as it was', async (_label, extra, names) => {
    const h = await held('older');
    await rm(h.folder, { recursive: true });
    const record = (await observeBootstrapState(h.r.project)).record;
    const refused = await h.approve({ KC_R11_FOREIGN: h.folder, ...extra });
    expect.soft(refused.code, refused.text).not.toBe(0);
    expect.soft(refused.text).toContain('PROJECT_ATTACHMENT_CHANGED');
    expect.soft(Object.keys(await tree(h.folder) ?? {}), refused.text).toEqual(names);
    expect.soft((await observeBootstrapState(h.r.project)).record).toEqual(record);
    const again = await h.approve();
    expect.soft(again.code, again.text).toBe(0);
  }, 120_000);

// REV-267-r4 P2: a missing global folder is not an unsafe one, and an approval whose key store failed is not finished.
it.skipIf(process.platform !== 'linux')('a missing global folder of an unrecorded setup can still be approved', async () => {
  const h = await held('older');
  await rm(h.folder, { recursive: true });
  expect.soft(await h.notice()).toMatchObject({ cause: 'unrecorded', command: ATTACH_TEXT });
  // Without the person's witness nothing is created: a preview, a pipe, a marked terminal and `--yes` leave the folder missing.
  const missing = () => lstat(h.folder).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
  for (const args of [[...ATTACH.slice(0, -1), '--preview'], ATTACH, [...ATTACH, '--yes']]) {
    await h.r.run(args, undefined, undefined, h.over);
    expect.soft(await missing(), args.join(' ')).toBe(true);
  }
  await h.approve({ CLAUDECODE: '1', AI_AGENT: '1' });
  expect.soft(await missing(), 'marked terminal').toBe(true);
  // At one terminal the two answers follow each other.
  const done = await h.approve();
  expect.soft(done.code, done.text).toBe(0);
  expect.soft(done.text).toContain('Global folder created, empty');
  expect.soft(done.text).toContain('Global folder approved');
  expect.soft(await h.notice()).toBeUndefined();
}, 120_000);

it.skipIf(process.platform !== 'linux')('an approval whose key store could not be selected completes, records why and names the command that opens it', async () => {
  const h = await held(), lock = join(h.folder, 'config.json.secret-custody.write-lock');
  await mkdir(lock, { recursive: true, mode: 0o700 });
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, nonce: randomUUID(), hostname: hostname(), createdAt: new Date().toISOString() }), { mode: 0o600 });
  const done = await h.approve(), words = done.text.replace(/\s+/gu, ' ');
  expect.soft(done.code, done.text).toBe(0);
  expect.soft(words).toContain('Global folder approved');
  expect.soft(words).toContain('keys are read from environment variables for now');
  expect.soft(words).toContain(`deckent secret store --to ${SEALED} --scope project`);
  expect.soft((await observeBootstrapState(h.r.project)).record?.recovery).toMatchObject({ globalFolderApproval: { done: true, secretStoreCode: expect.any(String) },
    globalFolderSkipped: [], steps: { secretStore: 'not-set' } });
  expect.soft(await h.notice()).toBeUndefined();
  expect.soft((await h.r.globalConfig()).secrets?.store).toBeUndefined();
}, 120_000);

it.skipIf(process.platform !== 'linux')('a held folder behind a link is refused with the step that works: naming the physical folder approves it', async () => {
  const h = await held(true), aside = `${h.folder}-aside`;
  await rename(h.folder, aside); await symlink(aside, h.folder);
  const refused = await h.approve();
  expect(refused.code, refused.text).not.toBe(0);
  const words = refused.text.replace(/\s+/gu, ' ');
  expect.soft(words).toContain(`symbolic link (${h.folder} -> ${aside})`);
  expect.soft(words).toContain(`Set DECKENT_GLOBAL_HOME to ${aside}`);
  const approved = await h.approve({ DECKENT_GLOBAL_HOME: aside });
  expect(approved.code, approved.text).toBe(0);
  expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ done: true });
}, 180_000);

it.skipIf(process.platform !== 'linux')('a finished installation whose global folder later became a link is not held', async () => {
  const r = await fixture(), folder = r.env.DECKENT_GLOBAL_HOME, real = `${folder}-real`;
  expect((await r.run(['init', 'policy', '--scope', 'project', '--apply', '--json'])).code).toBe(0);
  await rename(folder, real); await symlink(real, folder);
  for (const args of [['init', '--json'], ['init', '--yes', '--json'], ['terminal', 'attach', '--register', '--scope', 'project', '--preview'], ['doctor', '--json']]) {
    const result = await r.run(args);
    expect.soft(result.code, `${args.join(' ')} ${result.stderr}`).toBe(0);
    expect.soft(result.stdout, args.join(' ')).not.toContain('"globalFolder":');
  }
  // An unsafe shared record is refused under its own code, never as an unexpected failure.
  await mkdir(join(real, 'installation'), { recursive: true, mode: 0o700 });
  await symlink(join(real, 'config.json'), join(real, 'installation/registration.json'));
  const unsafe = await r.run(['init', '--json']);
  expect([unsafe.code !== 0, unsafe.stderr.includes('INSTALLATION_FILE_UNSAFE'), unsafe.stderr.includes('UNKNOWN')], unsafe.stderr).toEqual([true, true, false]);
}, 180_000);

// #306: a new device number stops nothing by itself. A setup that finished with a language chosen must not become a hold on the global folder.
it.skipIf(process.platform !== 'linux')('a finished setup whose global folder got a new device number is not held', async () => {
  const r = await fixture(), unset = { DECKENT_LANGUAGE: '' }, over = { ...unset, KC_R11_DEVICE: r.env.DECKENT_GLOBAL_HOME };
  expect((await r.run(['init', '--yes', '--scope', 'project', '--json'], undefined, undefined, unset)).code).toBe(0);
  for (const args of [['init', '--json'], ['init', '--yes', '--json'], ['terminal', 'attach', '--register', '--scope', 'project', '--preview'], ['doctor', '--json']]) {
    const result = await r.run(args, undefined, undefined, over);
    expect.soft(result.code, `${args.join(' ')} ${result.stderr}`).toBe(0);
    expect.soft(result.stdout, args.join(' ')).not.toContain('"globalFolder":');
  }
}, 180_000);

// #306's installer preflight stands before an approval too: an installation that is not where it was recorded writes nothing.
it.skipIf(process.platform !== 'linux')('an approval in a copied installation is refused before its first write', async () => {
  const h = await held(false), data = join(h.r.project, '.deckent');
  await rename(data, `${data}-original`); await cp(`${data}-original`, data, { recursive: true });
  const before = await tree(h.folder), result = await h.approve();
  expect([result.code !== 0, result.text.includes('INSTALLATION_IDENTITY_RELOCATED')], result.text).toEqual([true, true]);
  expect(await tree(h.folder)).toEqual(before);
  expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toBeUndefined();
}, 120_000);

// A committed setup published both identities: an approval never makes a lost one again, and writes nothing.
it.skipIf(process.platform !== 'linux').each([['installationIdentity', 'INSTALLATION_IDENTITY_UNAVAILABLE'], ['projectIdentity', 'PROJECT_IDENTITY_UNAVAILABLE']] as const)(
  'an approval after the %s of a finished setup was lost is refused before its first write', async (resource, code) => {
    const h = await held(false), path = productResourcePath(resolveProductLayout({ projectRoot: h.r.project }), resource);
    await rename(path, `${path}-lost`);
    const before = await tree(h.folder), record = (await observeBootstrapState(h.r.project)).record, result = await h.approve();
    expect([result.code !== 0, result.text.includes(code)], result.text).toEqual([true, true]);
    expect(await lstat(path).then(() => 'made again', () => 'absent')).toBe('absent');
    expect([await tree(h.folder), (await observeBootstrapState(h.r.project)).record]).toEqual([before, record]);
  }, 120_000);

// The approval is about the identity its card was made for: one put in its place after the answer is never registered.
it.skipIf(process.platform !== 'linux')('an installation identity swapped after the approval record registers nothing', async () => {
  const h = await held(false), swap = await otherIdentity(h.r.project);
  const result = await h.approve({ KC_R11_SWAP: `${swap}|`, KC_R11_KILL_AT: 'swap:"globalFolderApproval"' });
  expect([result.code !== 0, result.text.includes('PROJECT_ATTACHMENT_CHANGED')], result.text).toEqual([true, true]);
  expect(await readFile(join(h.folder, 'installation/registration.json'), 'utf8').catch(() => null)).toBeNull();
  expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ done: false });
  // The key store step runs before the comparison: for an identity this setup did not reserve it selects and writes nothing.
  expect(await h.r.globalConfig()).toEqual({});
}, 120_000);

// An empty shared record is broken, as for every reader; a summary still answers, and only a command that needs the record refuses.
it.skipIf(process.platform !== 'linux')('a finished setup beside an empty shared record still answers its summaries', async () => {
  const r = await fixture(), unset = { DECKENT_LANGUAGE: '' }, path = join(r.env.DECKENT_GLOBAL_HOME, 'installation/registration.json');
  expect((await r.run(['init', '--yes', '--scope', 'project', '--json'], undefined, undefined, unset)).code).toBe(0);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, '', { mode: 0o600 });
  for (const args of [['init', '--json'], ['init', '--yes', '--json'], ['doctor', '--json']]) {
    const result = await r.run(args, undefined, undefined, unset);
    expect.soft(result.code, `${args.join(' ')} ${result.stderr}`).toBe(0);
  }
  const preview = await r.run(['terminal', 'attach', '--register', '--scope', 'project', '--preview']);
  expect([preview.code !== 0, preview.stderr.includes('PROJECT_ATTACHMENT_INVALID')], preview.stderr).toEqual([true, true]);
  expect(await readFile(path, 'utf8')).toBe('');
}, 120_000);
