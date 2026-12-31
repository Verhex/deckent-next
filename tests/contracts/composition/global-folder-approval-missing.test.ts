// A person's approval of a missing or linked global folder: what the answer creates and what it refuses.
import { randomUUID } from 'node:crypto';
import { lstat, symlink, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { observeBootstrapState, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { openPtySession } from '../support/pty-session.js';
import { cli, SEALED, KILL_AT, removeProcessFixtures, tree, answerYes, ATTACH_TEXT, ATTACH, held } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); this process reads their installation with the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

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
    // Refused before a card is drawn: nobody is asked a question whose answer could not be carried out.
    expect.soft([await stale.closed, stale.flat().includes('PROJECT_ATTACHMENT_CHANGED'), stale.flat().includes('(y)')], stale.flat()).toEqual([78, true, false]);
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

it.skipIf(process.platform !== 'linux').each([['right after the approval was recorded, before the key store step', 'lose:"globalFolderApproval"'],
  ['after the registration, before the language is written', 'lose-after:/registration.json']])('an installation identity lost %s is never made again: the approval stays open and is given once it is back', async (_when, at) => {
  const h = await held(), identity = productResourcePath(resolveProductLayout({ projectRoot: h.r.project }), 'installationIdentity'), before = await tree(identity);
  expect(Object.keys(before ?? {}).length).toBeGreaterThan(0);
  const lost = await h.approve({ KC_R11_KILL_AT: at, KC_R11_REPLACE: identity });
  expect.soft(lost.code, lost.text).not.toBe(0);
  expect.soft(lost.text).toContain('INSTALLATION_IDENTITY_UNAVAILABLE');
  await expect(lstat(identity), lost.text).rejects.toMatchObject({ code: 'ENOENT' });
  await rename(`${identity}-replaced`, identity);
  const again = await h.approve();
  expect.soft(again.code, again.text).toBe(0); expect.soft(await tree(identity)).toEqual(before);
  expect.soft((await observeBootstrapState(h.r.project)).record?.recovery).toMatchObject({ globalFolderApproval: { done: true } });
}, 180_000);
