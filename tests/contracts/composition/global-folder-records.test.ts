// What an older journal, an older ledger or a registration already in the global folder lets a retry do.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { observeBootstrapState, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { withInstallationJournal } from '#adapters/index.js';
import { CURRENT_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { openPtySession } from '../support/pty-session.js';
import { cli, removeProcessFixtures, fixture, confirmGuidedPrompts, asOlder, tree, ATTACH_TEXT, ATTACH, held, removedRecord, ledgerAt, lostAtLedger } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); this process reads their installation with the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

// Owner 355/357: a first setup an older release left pending has no folder digest; it is recognized before anything is applied.
it.skipIf(process.platform !== 'linux')('a pending beta.2.2 journal shows the unproven global folder before the first Apply', async () => {
  for (const [lang, warning, apply] of [['en', 'could not be confirmed', ['English', 'Install deckent in this folder', 'Solo', 'Add the first-run permissions']], ['tr', 'doğrulanamadı', null]] as const) {
    const r = await fixture(), unset = { DECKENT_LANGUAGE: '' };
    expect((await r.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], 'after:"phase":"pending"', undefined, unset)).code).toBeNull();
    await asOlder(r.project);
    // The released 1.0.0-beta.2.2 (af2883ec2) wrote exactly these recovery fields.
    expect(Object.keys((await observeBootstrapState(r.project)).record!.recovery).sort()).toEqual(['firstSessionTargets', 'principal', 'schemaVersion', 'scopeId', 'systemRows', 'template']);
    const before = await tree(r.env.DECKENT_GLOBAL_HOME);
    const plan = await r.run(['init', '--json', '--lang', lang], undefined, undefined, unset);
    expect.soft((JSON.parse(plan.stdout) as { globalFolder?: unknown }).globalFolder, plan.stderr).toMatchObject({ cause: 'unrecorded', folder: r.env.DECKENT_GLOBAL_HOME });
    expect.soft((JSON.parse(plan.stdout) as { globalFolder?: { message: string } }).globalFolder?.message.replace(/\s+/gu, ' '))
      .toContain(lang === 'en' ? 'cannot prove this is the folder' : 'kanıtlayamıyor');
    expect.soft(await tree(r.env.DECKENT_GLOBAL_HOME)).toEqual(before);
    if (!apply) continue;
    const session = openPtySession([process.execPath, cli, 'init'], r.project, { ...r.env, TERM: 'xterm-256color' });
    try {
      await confirmGuidedPrompts(session, apply);
      await session.waitFor(/Apply these choices.*Enter confirm/u, 0, 25_000);
      expect(session.flat(), lang).toContain(warning);
    } finally { await session.close(); }
  }
}, 120_000);

// Owner 357: a first setup beta.2.2 left half done completes in this release; its ledger reaches the current version through the governed upgrade.
it.skipIf(process.platform !== 'linux').each([['the first journal', 'after:"phase":"pending"'], ['every target', 'before:"phase":"committed"']] as const)(
  'a beta.2.2 first setup lost after %s completes on a current ledger, backed up first when it already had one', async (_cut, killAt) => {
    const h = await lostAtLedger(killAt);
    const done = await h.r.run(h.apply, undefined, undefined, { DECKENT_LANGUAGE: '' });
    expect([done.code, done.stderr]).toEqual([0, '']);
    expect((await observeBootstrapState(h.r.project)).record?.phase).toBe('committed');
    expect(ledgerAt(h.ledger)).toBe(CURRENT_LEDGER_VERSION);
    expect((await h.backups()).map(name => name.slice(0, 'ledger-v75-'.length))).toEqual(h.made ? ['ledger-v75-'] : []);
    expect((await h.r.run(h.apply, undefined, undefined, { DECKENT_LANGUAGE: '' })).code).toBe(0);
  }, 120_000);

it.skipIf(process.platform !== 'linux').each([['en', CURRENT_LEDGER_VERSION + 1, 'INSTALLATION_PUBLICATION_NEWER', 'A newer deckent version started'],
  ['tr', CURRENT_LEDGER_VERSION + 1, 'INSTALLATION_PUBLICATION_NEWER', 'daha yeni bir deckent sürümü'],
  ['en', 74, 'INSTALLATION_PUBLICATION_INVALID', 'invalid']] as const)('a first setup lost at a ledger this release cannot resume (%s, %i) is refused and left as it was', async (lang, version, code, words) => {
    const h = await lostAtLedger('before:"phase":"committed"', version), before = await tree(dirname(h.ledger));
    const refused = await h.r.run(h.apply, undefined, undefined, { DECKENT_LANGUAGE: lang }), text = refused.stdout + refused.stderr;
    expect([refused.code !== 0, text.includes(code), text.includes(words)], text).toEqual([true, true, true]);
    expect([await tree(dirname(h.ledger)), await h.backups(), (await observeBootstrapState(h.r.project)).record?.phase]).toEqual([before, [], 'pending']);
  }, 120_000);

it.skipIf(process.platform !== 'linux')('a live registration of this folder under another installation identity is not "registered here"', async () => {
  const h = await held(), path = await removedRecord(h, 'live, another installation'), record = await readFile(path, 'utf8');
  expect((await h.notice()) as { skipped?: string[] }).toMatchObject({ skipped: expect.arrayContaining(['registration']) });
  const approved = await h.approve(), words = approved.text.replace(/\s+/gu, ' ');
  expect.soft([approved.code, words.includes('registers another installation'), words.includes('this one was not registered'), words.includes('registration there is unchanged')], words).toEqual([0, true, true, false]);
  expect(await readFile(path, 'utf8')).toBe(record);
}, 180_000);

// The same record while the setup is still pending: `init` answers, and never calls that record this installation's.
it.skipIf(process.platform !== 'linux')('a pending setup beside a live registration under another identity answers without claiming it, identity present or gone', async () => {
  const h = await held(); await removedRecord(h, 'live, another installation');
  await withInstallationJournal(h.r.project, { timeoutMs: 5_000 }, async journal => {
    const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
    await journal.write(observed, { ...record, phase: 'pending', blockers: ['POLICY_TEMPLATE_NOT_APPLIED'] });
  });
  const answer = async () => { const plan = await h.r.run(['init', '--json'], undefined, undefined, h.over);
    return [plan.code, (JSON.parse(plan.stdout || '{}') as { globalFolder?: { skipped: string[] } }).globalFolder?.skipped.includes('registration'), plan.stderr]; };
  expect((await observeBootstrapState(h.r.project)).record?.phase).toBe('pending');
  expect(await answer()).toEqual([0, true, '']);
  await rm(productResourcePath(resolveProductLayout({ projectRoot: h.r.project }), 'installationIdentity'), { recursive: true });
  expect(await answer()).toEqual([0, true, '']);
}, 120_000);

it.skipIf(process.platform !== 'linux').each(['another person', 'newer format'] as const)(
  'a removed registration of %s is kept: approval promises no registration and finishes', async kind => {
    const h = await held(), path = await removedRecord(h, kind), record = await readFile(path, 'utf8');
    const cancelled = await h.approve({}, 'n');
    expect.soft(cancelled.text.replace(/\s+/gu, ' ')).toContain('nothing was approved');
    expect.soft(cancelled.text).not.toContain('nothing was changed');
    const approved = await h.approve(), words = approved.text.replace(/\s+/gu, ' ');
    expect.soft([approved.code, words.includes('removed registration'), words.includes('the shared installation registration of this project')], words).toEqual([0, true, false]);
    const done = (await observeBootstrapState(h.r.project)).record!.recovery;
    // Lost before its identity, this setup has no trust for a key store: the approval completes and records that, it does not stay open.
    expect.soft(done).toMatchObject({ globalFolderApproval: { done: true, secretStoreCode: 'SECRET_STORE_TRUST_REQUIRED' }, globalFolderSkipped: [], steps: { secretStore: 'not-set' } });
    expect.soft(await readFile(path, 'utf8')).toBe(record);
    const written = JSON.parse(await readFile(join(h.folder, 'config.json'), 'utf8')) as { language?: string; secrets?: { store?: string } };
    expect.soft([written.language, written.secrets?.store]).toEqual(['en', undefined]);
    expect.soft(await h.notice()).toBeUndefined();
    const summary = await h.r.run(['init', '--json'], undefined, undefined, h.over);
    expect.soft(summary.stdout).not.toContain(ATTACH_TEXT);
    const again = await h.approve();
    expect.soft([again.code, again.text.includes('(y)'), again.text.includes('removed registration')], again.text).toEqual([0, false, true]);
    // The completed answer is the person's too: a pipe, a marked pipe and a marked terminal are refused like the approval.
    const ai = { CLAUDECODE: '1' };
    for (const [label, refused] of [['pipe', await h.r.run(ATTACH, undefined, undefined, h.over)], ['marked pipe', await h.r.run(ATTACH, undefined, undefined, { ...h.over, ...ai })],
      ['marked terminal', await h.approve(ai)]] as const) {
      const output = 'text' in refused ? refused.text : refused.stdout + refused.stderr;
      expect.soft([refused.code !== 0, output.includes('AUTHORITY_WITNESS_REQUIRED'), output.includes('Global folder approved')], `${label}: ${output}`).toEqual([true, true, false]);
    }
    expect.soft((await observeBootstrapState(h.r.project)).record!.recovery).toEqual(done);
    expect.soft(await readFile(path, 'utf8')).toBe(record);
  }, 180_000);

it.skipIf(process.platform !== 'linux').each(['another installation', 'moved source'] as const)(
  'approval registers in place of a removed registration of %s, after naming the project that loses its registration', async kind => {
    const h = await held(), path = await removedRecord(h, kind), record = JSON.parse(await readFile(path, 'utf8')) as { registrationId: string; source: Record<string, unknown>; entries: unknown[] };
    const lost = join(dirname(h.r.project), 'lost'), local = productResourcePath(resolveProductLayout({ projectRoot: lost }), 'projectAttachment');
    await mkdir(dirname(local), { recursive: true, mode: 0o700 }); await writeFile(local, '{}', { mode: 0o600 });
    const { companyId, owner } = record.source;
    record.entries = [{ state: 'revoked', planDigest: 'a'.repeat(64), attachment: { schemaVersion: 1, registrationId: record.registrationId, projectId: randomUUID(), companyId, scopeId: 'lost', actor: owner,
      location: { canonicalRoot: lost, device: '1', inode: '1' }, commandId: randomUUID() } }];
    const bytes = JSON.stringify(record); await writeFile(path, bytes);
    const cancelled = await h.approve({}, 'n'), words = cancelled.text.replace(/[\s│]+/gu, '');
    expect([words.includes('nolongerbebackedup'), words.includes(lost)], cancelled.text).toEqual([true, true]); expect(await readFile(path, 'utf8')).toBe(bytes);
    const approved = await h.approve(); expect(approved.code, approved.text).toBe(0);
    const next = JSON.parse(await readFile(path, 'utf8')) as typeof record;
    expect(next).toMatchObject({ schemaVersion: 1, source: { projectRoot: h.r.project }, entries: [] }); expect(next.registrationId).not.toBe(record.registrationId);
  }, 180_000);
