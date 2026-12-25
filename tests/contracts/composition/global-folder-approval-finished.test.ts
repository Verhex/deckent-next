// A finished setup and its global folder: when it is held, and what an approval refuses when an identity is gone.
import { cp, lstat, symlink, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { observeBootstrapState, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { removeProcessFixtures, fixture, otherIdentity, tree, held } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); this process reads their installation with the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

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
