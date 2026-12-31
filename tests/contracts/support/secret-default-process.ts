// Shared process harness of the secret-default and global-folder tests: the real CLI, its interruption hook and the fixtures.
// Each test file keeps its own `vi.hoisted`/`vi.mock` of the terminal witness.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, vi } from 'vitest';
import { applyPolicyTemplateInstallationWithSecretDefault, configuredProjectAttachment } from '#composition/core/installation/index.js';
import { observeBootstrapState, productResourcePath, resolveProductLayout, resolveGlobalConfigPaths } from '#platform/index.js';
import { FileInstallationIdentityStore, localProjectAttachmentPorts, withInstallationJournal } from '#adapters/index.js';
import { CORE_SYSTEM_POLICY_ROWS, FIRST_RUN_TOOL_NAMES, firstRunServiceIdentity, preparePolicyTemplateInstallation } from '#engine/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { openPtySession, type PtySession } from './pty-session.js';

// SECRET-DEFAULT (owner 2026-10-08, Jev 60bdc5e6) on the governed store switch (Jev a0284b73, 0950f08e): a fresh installation on Linux/WSL/macOS
// selects the encrypted secret store through `deckent init policy --apply`; an existing installation, a replay or a config that already names a store is
// left as it is, and native Windows keeps the environment store until the OS keyring backend.
const roots: string[] = [];
export const cli = resolve('dist/composition/core/cli/internal/entry.js');
export const SEALED = 'core.secret-store.encrypted-file@1';
// KC-R11: the CLI process kills itself (a real process loss) right before it creates the identity directory named by KC_R11_KILL_AT; `after:<text>`
// kills it right after, `before:<text>` right before, the journal rename whose record contains that text (REVISE-1: the post-commit windows).
// REVISE-2: KC_R11_SWAP=`<identity>|<other>|<aside>|<at>` replaces the installation identity with another valid one at the first look at the
// global installation directory `<at>`, which the automatic registration makes (its "already registered" check) after the reservation check
// and before its preview. `made:<suffix>` kills right after that directory is created, `linked:<suffix>` right after that name is linked,
// `unrenamed:<suffix>` right before the rename onto it. KC_R11_REPLACE=`<folder>` with `replace:<text>` (journal record) or
// `replace-after:<suffix>` (rename) puts another, empty directory at the same path instead of killing; `lose:<text>` and `lose-after:<suffix>` leave nothing there. KC_R11_FOREIGN=`<folder>`: somebody else
// creates that folder, with their own settings (none with KC_R11_FOREIGN_EMPTY), right before this process would.
export const KILL_AT = `data:text/javascript,${encodeURIComponent(`import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const at = process.env.KC_R11_KILL_AT ?? '', [when, text] = at.includes(':') ? [at.slice(0, at.indexOf(':')), at.slice(at.indexOf(':') + 1)] : [at ? 'mkdir' : 'none', at];
const kill = () => process.kill(process.pid, 'SIGKILL'), journal = (from, to) => String(to).endsWith('/installation/journal.json') && fs.readFileSync(from, 'utf8').includes(text);
const { mkdir, rename, open, lstat, link } = fs.promises, swap = process.env.KC_R11_SWAP?.split('|');
const swapAt = path => { if (swap?.length && String(path) === swap[3]) { fs.renameSync(swap[0], swap[2]); fs.renameSync(swap[1], swap[0]); swap.length = 0; } };
// Owner 355: KC_R11_DEVICE=<directory> reports another device number for that one directory, as after a remount of its disk.
// The disk is the directory's, not its name's: the same number when it is reached through a link or after a move behind one.
const remounted = path => { const at = process.env.KC_R11_DEVICE; if (!at) return false; try { return String(path) === at || String(path) === fs.realpathSync(at); } catch { return false; } };
const moved = async (path, look) => { const info = await look; if (remounted(path)) info.dev += typeof info.dev === 'bigint' ? 1n : 1; return info; };
let replaced = false;
const replace = () => { const folder = process.env.KC_R11_REPLACE; if (replaced) return; replaced = true; fs.renameSync(folder, folder + '-replaced'); if (!when.startsWith('lose')) fs.mkdirSync(folder, { mode: 0o700 }); };
// Folders and records are written inside an opened parent (/proc/self/fd/<n>/<name>): every hook compares the place it names.
const placed = path => String(path).replace(/^\\/proc\\/self\\/fd\\/\\d+/u, parent => fs.readlinkSync(parent));
fs.promises.mkdir = async function (path, ...rest) { if (placed(path) === process.env.KC_R11_FOREIGN && !fs.existsSync(path)) {
    fs.mkdirSync(path, { mode: 0o700 }); if (!process.env.KC_R11_FOREIGN_EMPTY) fs.writeFileSync(path + '/config.json', '{}', { mode: 0o600 }); }
  if (when === 'mkdir' && placed(path).endsWith('/' + text)) kill(); const made = await mkdir.call(this, path, ...rest);
  if (when === 'made' && placed(path).endsWith(text)) kill(); return made; };
fs.promises.link = async function (from, to) { const place = placed(to); await link.call(this, from, to); if (when === 'linked' && place.endsWith(text)) kill(); };
fs.promises.rename = async function (from, to) { const place = placed(to); if (when === 'before' && journal(from, place)) kill(); if (when === 'unrenamed' && place.endsWith(text)) kill();
  await rename.call(this, from, to); if (when === 'after' && journal(to, place)) kill();
  if (when === 'swap' && journal(to, place)) swapAt(swap?.[3]);
  if ((when === 'replace' || when === 'lose') && journal(to, place)) replace(); if ((when === 'replace-after' || when === 'lose-after') && place.endsWith(text)) replace();
  if (when === 'renamed' && place.endsWith(text)) kill();
  if (when === 'store' && place.endsWith('/config.json') && fs.existsSync(to + '.secret-custody.write-lock/owner.json')) kill(); };
fs.promises.open = async function (path, ...rest) { swapAt(path); return open.call(this, path, ...rest); };
fs.promises.lstat = async function (path, ...rest) { swapAt(path); return moved(path, lstat.call(this, path, ...rest)); };
syncBuiltinESMExports();`)}`;
/** Every test file calls this after each test. */
export async function removeProcessFixtures() {
  vi.unstubAllEnvs(); vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
}
/** A temporary folder removed by `removeProcessFixtures`. */
export async function temporaryRoot(prefix: string) { const root = await mkdtemp(join(tmpdir(), prefix)); roots.push(root); return root; }

export async function fixture(own: (project: string) => Record<string, string> = () => ({})) {
  const root = await temporaryRoot('deckent-secret-default-');
  const project = join(root, 'project'), home = join(root, 'home'); await mkdir(project); await mkdir(home, { mode: 0o700 });
  const env = { HOME: home, USERPROFILE: home, DECKENT_GLOBAL_HOME: join(home, 'global'), DECKENT_LANGUAGE: 'en', NO_COLOR: '1', PATH: process.env.PATH ?? '',
    // The CLI children observe #281's synthetic machine: a stable disk and a private account beside the copied trees, never this one's.
    NODE_OPTIONS: `--import ${resolve('tests/contracts/support/store-platform.fixture.mjs')}`, ...own(project) };
  const globalPath = resolveGlobalConfigPaths(env, 'linux').platformPath;
  async function run(args: string[], killAt?: string, swap?: string, over: Record<string, string> = {}) {
    const capture = await mkdtemp(join(root, 'capture-')), output = join(capture, 'stdout'), error = join(capture, 'stderr'), stdin = join(capture, 'stdin');
    await writeFile(stdin, '');
    const handles = await Promise.all([open(stdin, 'r'), open(output, 'w'), open(error, 'w')]);
    try {
      const child = spawn(process.execPath, [...(killAt || swap || over['KC_R11_DEVICE'] ? ['--import', KILL_AT] : []), cli, ...args], { cwd: project,
        env: { ...env, ...over, ...(killAt ? { KC_R11_KILL_AT: killAt } : {}), ...(swap ? { KC_R11_SWAP: `${swap}|${join(env.DECKENT_GLOBAL_HOME, 'installation')}` } : {}) },
        stdio: handles.map(handle => handle.fd) });
      const code = await new Promise<number | null>((accept, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error('SECRET_DEFAULT_PROCESS_TIMEOUT')); }, 20_000);
        child.once('error', failure => { clearTimeout(timer); reject(failure); });
        child.once('close', status => { clearTimeout(timer); accept(status); });
      });
      return { code, stdout: await readFile(output, 'utf8'), stderr: await readFile(error, 'utf8') };
    } finally { await Promise.all(handles.map(handle => handle.close())); }
  }
  const globalConfig = async () => JSON.parse(await readFile(globalPath, 'utf8').catch(() => '{}')) as { secrets?: { store?: string } };
  return { project, globalPath, run, globalConfig, env };
}

/** REVISE-2: another valid installation identity, made beside this one, that a swap puts in its place: `<identity>|<other>|<aside>`. */
export async function otherIdentity(project: string) {
  const layout = resolveProductLayout({ projectRoot: project }), identity = productResourcePath(layout, 'installationIdentity');
  await rename(identity, `${identity}.reserved`); await new FileInstallationIdentityStore(layout).loadOrCreate(); await rename(identity, `${identity}.other`); await rename(`${identity}.reserved`, identity);
  return [identity, `${identity}.other`, `${identity}.reserved`].join('|');
}

/** The person's terminal witness is each test file's own hoisted mock. */
export async function witnessedInstall(witness: { allowed: boolean }) {
  const { project, env } = await fixture();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  for (const key of [...(await loadComposedConfig(project, { env })).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  // An in-process install must not open a key store for this account: its global folder already exists, so none is trusted for it.
  await mkdir(env.DECKENT_GLOBAL_HOME, { mode: 0o700 });
  witness.allowed = true;
  return { project, home: env.DECKENT_GLOBAL_HOME, apply: () => applyPolicyTemplateInstallationWithSecretDefault(project, 'project'),
    read: async () => configuredAttachmentStore(await loadComposedConfig(project, { force: true }), {}).registration() };
}

export async function confirmGuidedPrompts(session: PtySession, prompts: readonly string[]) {
  let mark = 0;
  for (const prompt of prompts) {
    const armed = new RegExp(`${RegExp.escape(prompt)}.*Enter confirm`, 'u');
    mark = await session.waitFor(armed, mark, 25_000);
    await session.type('\r');
  }
}

export const unproven = 'The origin of this installation’s identity could not be verified. It was not automatically registered as a shared installation.';
export const command = 'deckent terminal attach --register --scope project --apply', resumedLine = 'Resumed the interrupted installation.';
export const asOlder = (project: string) => withInstallationJournal(project, { timeoutMs: 5_000 }, async journal => {
  const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
  const { installationIdentity: dropped, steps: gone, ...recovery } = record.recovery as Record<string, unknown>; void dropped; void gone;
  await journal.write(observed, { ...record, recovery: { ...recovery, schemaVersion: 1 } });
});

// Owner 355: every interruption point of a first installation × what the global folder looks like on the retry. Unproven (another device number,
// another folder, or no recorded digest): the project completes, the pending store is `not-set`, the pending registration `unproven`, nothing
// (not the language either) is written to the folder, and the person gets the exact commands. The same folder: setup finishes as usual.
export const withoutTarget = (project: string) => withInstallationJournal(project, { timeoutMs: 5_000 }, async journal => {
  const observed = await journal.observe(), { checksum, ...record } = observed.record!; void checksum;
  const { targetDigest, ...identity } = record.recovery['installationIdentity'] as Record<string, string>; expect(targetDigest).toBeTruthy();
  await journal.write(observed, { ...record, recovery: { ...record.recovery, installationIdentity: identity } });
});
export const tree = async (directory: string) => readdir(directory, { recursive: true, withFileTypes: true }).then(async entries => Object.fromEntries(
  await Promise.all(entries.map(async entry => [join(entry.parentPath, entry.name).slice(directory.length),
    entry.isFile() ? await readFile(join(entry.parentPath, entry.name), 'utf8') : 'directory'] as const))), () => null);
export const CUTS = [['first journal', 'after:"phase":"pending"'], ['before the store', 'after:"phase":"committed"'], ['store not recorded', 'before:"secretStore":"set"'],
  ['before the registration', 'after:"secretStore":"set"'], ['registration not recorded', 'before:"registration":"witness-required"'],
  ['before the language', 'after:"registration":"witness-required"']] as const;

function offersOnlyFolderCommand(stdout: string, label: string) {
  const document = JSON.parse(stdout || '{}') as { globalFolder?: { command?: string } };
  if (!document.globalFolder) return;
  const offered: string[] = [];
  JSON.stringify(document, (key, value: unknown) => {
    const next = key === 'registration' ? (value as { nextCommand?: string } | null)?.nextCommand : undefined;
    if (next) offered.push(next);
    return value;
  });
  expect.soft(offered.filter(next => next !== document.globalFolder!.command), label).toEqual([]);
}

/** A card that just opened ignores keys for a moment, longer on a loaded machine: answer until the command ends. */
export async function answerYes(session: PtySession, answer: 'y' | 'n' = 'y') {
  for (let tries = 0; tries < 40 && session.exited() === null; tries++) {
    await session.type(answer);
    await Promise.race([session.closed, new Promise(accept => setTimeout(accept, 1_500))]);
  }
  expect(session.exited(), session.flat()).not.toBeNull();
}

export type InterruptedVariant = 'same folder' | 'device changed' | 'another folder' | 'a folder in use' | 'no recorded digest';
export type InterruptedHalf = 'key store' | 'registration and language';
// Two halves per variant: six real interruptions with their approvals do not fit one test's time.
export const interruptedRows = (rows: readonly (readonly [InterruptedVariant, InterruptedHalf])[]) =>
  rows.map(([variant, half]) => [variant, half, ...(half === 'key store' ? [0, 4] : [4, CUTS.length])] as [InterruptedVariant, InterruptedHalf, number, number]);
export async function interruptedInstall(variant: InterruptedVariant, from: number, to: number) {
  for (const [cut, killAt] of CUTS.slice(from, to)) {
    const r = await fixture(), scope = "west's", quoted = String.raw`'west'\''s'`, unset = { DECKENT_LANGUAGE: '' };
    const policy = ['init', 'policy', '--scope', scope, '--apply', '--json'], yes = ['init', '--yes', '--scope', scope, '--json'];
    expect((await r.run(cut === 'before the language' ? yes : policy, killAt, undefined, unset)).code, cut).toBeNull();
    if (variant === 'no recorded digest') await withoutTarget(r.project);
    const another = variant === 'another folder' || variant === 'a folder in use';
    const folder = another ? r.env.DECKENT_GLOBAL_HOME + '-other' : r.env.DECKENT_GLOBAL_HOME;
    if (variant === 'a folder in use') { // Another installation already chose its store and language there; that proves nothing about this one.
      const used = await fixture(), there = { DECKENT_GLOBAL_HOME: folder };
      for (const args of [['init', 'policy', '--scope', 'project', '--apply'], ['config', 'set', 'language', '"en"', '--global']])
        expect((await used.run(args, undefined, undefined, there)).code, cut).toBe(0);
    }
    const over = { ...unset, DECKENT_GLOBAL_HOME: folder, ...(variant === 'device changed' ? { KC_R11_DEVICE: folder } : {}) };
    const before = await tree(folder), recorded = (await observeBootstrapState(r.project)).record!.recovery['steps'] as Record<string, string>;
    // A plain summary of the still pending journal states the same and writes nothing (it may not read a project config that does not exist yet).
    const summary = await r.run(['init', '--json'], undefined, undefined, over);
    expect.soft(summary.code, `${cut} ${summary.stdout}${summary.stderr}`).toBe(0);
    const applied = await r.run(policy, undefined, undefined, over), finished = await r.run(yes, undefined, undefined, over);
    expect.soft([applied.code, finished.code], `${cut} ${applied.stderr}${finished.stderr}`).toEqual([0, 0]);
    const steps = (await observeBootstrapState(r.project)).record!.recovery['steps'] as Record<string, string>;
    for (const output of [summary, applied, finished]) offersOnlyFolderCommand(output.stdout, cut);
    const result = JSON.parse(finished.stdout || '{}') as { globalFolder?: { folder: string; commands: Record<string, string> } };
    const language = JSON.parse(await readFile(join(folder, 'config.json'), 'utf8').catch(() => '{}')) as { language?: string };
    if (variant === 'same folder') {
      // Resumed before the identity was published: setup completes, the store is `not-set` (no trust for a folder that was already there, #281).
      const untrusted = cut === 'first journal';
      expect.soft({ steps, language: language.language, notice: result.globalFolder, store: (await r.globalConfig()).secrets?.store }, cut).toEqual({
        steps: { secretStore: untrusted ? 'not-set' : cut === 'store not recorded' ? 'kept' : 'set', registration: 'witness-required' }, language: 'en', notice: undefined,
        store: untrusted ? undefined : SEALED });
      // A restart that renumbers the disk (WSL) holds nothing once that setup left nothing undone.
      const restarted = await r.run(['init', '--json'], undefined, undefined, { ...over, KC_R11_DEVICE: folder });
      expect.soft((JSON.parse(restarted.stdout) as { globalFolder?: unknown }).globalFolder, cut).toBeUndefined();
      continue;
    }
    expect.soft(await tree(folder), cut).toEqual(before);
    expect.soft(steps, cut).toEqual({ secretStore: recorded.secretStore === 'pending' ? 'not-set' : recorded.secretStore,
      registration: recorded.registration === 'pending' ? 'unproven' : recorded.registration });
    const used = variant === 'a folder in use', selected = used || (!!(await r.globalConfig()).secrets?.store && !another);
    const approvable = !another, registered = !!(await readFile(join(folder, 'installation/registration.json'), 'utf8').catch(() => '')).includes(r.project);
    const command = `deckent terminal attach --register --scope ${quoted} --apply`;
    expect.soft(result.globalFolder, cut).toMatchObject({ folder, cause: another ? 'folder' : variant === 'device changed' ? 'device' : 'unrecorded',
      skipped: [...(selected ? [] : ['secretStore']), ...(registered ? [] : ['registration']), ...(used ? [] : ['language'])],
      commands: approvable ? {} : { ...(used ? {} : { language: `deckent config set language '"en"' --global` }),
        ...(selected ? {} : { secretStore: `deckent secret store --to ${SEALED} --scope ${quoted}` }) } });
    expect.soft((result.globalFolder as { command?: string } | undefined)?.command, cut).toBe(approvable ? command : undefined);
    // The approval column: only a person at a terminal, and only for the same directory.
    const attach = ['terminal', 'attach', '--register', '--scope', scope, '--apply'], ai = { CLAUDECODE: '1' };
    const person = async (marked: Record<string, string> = {}) => {
      const session = openPtySession([process.execPath, '--import', KILL_AT, cli, ...attach], r.project, { ...r.env, ...over, ...marked, TERM: 'xterm-256color' });
      try {
        if (approvable && !marked['CLAUDECODE']) { await session.waitFor('(y)'); expect.soft(session.flat(), cut).toContain('Approve this global folder'); await answerYes(session); }
        return { code: await session.closed, text: session.flat() };
      } finally { await session.close(); }
    };
    if (!approvable) {
      const refused = await person();
      expect.soft([refused.code, refused.text.includes('INSTALLATION_GLOBAL_FOLDER_DIFFERENT')], `${cut} ${refused.text}`).toEqual([78, true]);
      expect.soft(await tree(folder), cut).toEqual(before);
      continue;
    }
    if (cut === 'first journal') {
      for (const refused of [await r.run(attach, undefined, undefined, over), await r.run(attach, undefined, undefined, { ...over, ...ai }), await person(ai)]) {
        const output = 'text' in refused ? refused.text : refused.stderr;
        expect.soft(refused.code, output).not.toBe(0);
        expect.soft(output, cut).toContain('AUTHORITY_WITNESS_REQUIRED');
        expect.soft(output.replace(/\s+/gu, ' '), cut).toContain('nothing was written');
      }
      expect.soft(await tree(folder), cut).toEqual(before);
    }
    const approved = await person();
    expect.soft([approved.code, approved.text.includes('Global folder approved')], `${cut} ${approved.text}`).toEqual([0, true]);
    const after = await r.run(['init', '--json'], undefined, undefined, over), record = (await observeBootstrapState(r.project)).record!.recovery;
    expect.soft((JSON.parse(after.stdout) as { globalFolder?: unknown }).globalFolder, cut).toBeUndefined();
    expect.soft(record['globalFolderApproval'], cut).toMatchObject({ cause: variant === 'device changed' ? 'device' : 'unrecorded' });
    expect.soft(await readFile(join(folder, 'installation/registration.json'), 'utf8'), cut).toContain(r.project);
    expect.soft(record['steps'], cut).toMatchObject({ registration: expect.stringMatching(/^(registered|kept|witness-required)$/u) });
    const written = JSON.parse(await readFile(join(folder, 'config.json'), 'utf8')) as { language?: string; secrets?: { store?: string } };
    expect.soft(written.language, cut).toBe('en');
    // Lost before the identity was published, the resumed setup holds no trust for a key store (#281): the approval still completes, records
    // `not-set` and opens no store. From a published identity on, the trust was recorded with it and the store is selected.
    if (cut === 'first journal') {
      expect.soft([written.secrets?.store, (record['steps'] as Record<string, string>).secretStore], cut).toEqual([undefined, 'not-set']);
      expect.soft(record['globalFolderApproval'], cut).toMatchObject({ done: true });
      expect.soft(record['globalFolderSkipped'], cut).toEqual([]);
      expect.soft(Object.keys(await tree(folder) ?? {}).filter(name => /secrets/u.test(name)), cut).toEqual([]);
    } else {
      expect.soft(written.secrets?.store, cut).toBe(SEALED);
      expect.soft((record['steps'] as Record<string, string>).secretStore, cut).toMatch(/^(set|kept)$/u);
    }
  }
}

export const ATTACH_TEXT = 'deckent terminal attach --register --scope project --apply';
export const ATTACH = ['terminal', 'attach', '--register', '--scope', 'project', '--apply'];
/** A first setup lost after its first journal (or at `lost`), then finished while its global folder reports another device number. Lost before its identity
 * was published, the folder holds no trust for a key store (#281); lost after the commit, the trust was recorded when the identity was made. */
export async function held(unrecorded: boolean | 'older' = false, lost = 'after:"phase":"pending"') {
  const r = await fixture(), folder = r.env.DECKENT_GLOBAL_HOME, over = { DECKENT_LANGUAGE: '', KC_R11_DEVICE: folder };
  const apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
  expect((await r.run(apply, lost, undefined, { DECKENT_LANGUAGE: '' })).code).toBeNull();
  if (unrecorded === 'older') await asOlder(r.project); else if (unrecorded) await withoutTarget(r.project);
  expect((await r.run(apply, undefined, undefined, over)).code).toBe(0);
  const approve = async (kill: Record<string, string> = {}, answer: 'y' | 'n' = 'y') => {
    const session = openPtySession([process.execPath, '--import', KILL_AT, cli, ...ATTACH], r.project, { ...r.env, ...over, ...kill, TERM: 'xterm-256color' });
    try {
      await session.waitFor(/\(y\)|(?:INSTALLATION|CONFIG|PROJECT_ATTACHMENT)_[A-Z_]+|Global folder approved|AUTHORITY_WITNESS_REQUIRED/u);
      if (session.flat().includes('(y)')) await answerYes(session, answer);
      return { code: await session.closed, text: session.flat() };
    } finally { await session.close(); }
  };
  const notice = async (extra: Record<string, string> = over) => (JSON.parse((await r.run(['init', '--json'], undefined, undefined, extra)).stdout) as { globalFolder?: { cause: string; command?: string } }).globalFolder;
  return { r, folder, over, approve, notice };
}

/** A removed shared registration already in the global folder, built from this installation's real registration source. */
export async function removedRecord(h: Awaited<ReturnType<typeof held>>, kind: 'another installation' | 'moved source' | 'another person' | 'newer format' | 'live, another installation') {
  const env = { ...h.r.env }, config = await loadComposedConfig(h.r.project, { env }), store = configuredAttachmentStore(config, { env });
  const { source } = await (await configuredProjectAttachment(h.r.project, { env })).registrationPreview(h.r.project, 'project');
  const location = kind === 'moved source' ? { ...source.location, inode: `${source.location.inode}1` }
    : kind === 'newer format' ? { ...source.location, filesystemIdentity: await localProjectAttachmentPorts(config, { env }, store).observeFilesystemIdentity!(source.location) } : source.location;
  const record = { schemaVersion: kind === 'newer format' ? 3 : 2, registrationId: randomUUID(), unregistered: kind !== 'live, another installation', entries: [] as unknown[],
    source: { ...source, location, ...(kind === 'another person' ? { owner: { ...source.owner, subject: 'somebody-else' } } : {}), ...(kind.endsWith('another installation') ? { installationId: randomUUID(), projectId: randomUUID() } : {}) } };
  const path = join(h.folder, 'installation/registration.json');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  expect(await store.registration(), kind).toMatchObject({ unregistered: kind !== 'live, another installation' }); // The record is readable: a broken one would prove nothing.
  return path;
}

/** Rewrites a lost first setup as the release at `ledgerVersion` journaled it: same v1 recovery, its ledger target and therefore its plan digest. */
const journaledAtLedger = (project: string, ledgerVersion: number) => withInstallationJournal(project, { timeoutMs: 5_000 }, async journal => {
  const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
  const recovery = record.recovery as unknown as { scopeId: string; principal: { issuer: string; subject: string }; firstSessionTargets: { resource: 'ledger' | 'config'; path: string; content: string; digest: string }[] };
  const path = (name: string) => record.resources.find(resource => resource.resource === name)!.path;
  const prepare = (firstSessionTargets: typeof recovery.firstSessionTargets) => preparePolicyTemplateInstallation({ scopeId: recovery.scopeId, principal: recovery.principal,
    paths: { policy: path('policy'), bindings: path('bindings') }, toolNames: FIRST_RUN_TOOL_NAMES, serviceId: firstRunServiceIdentity(recovery.scopeId, null).serviceId,
    firstSessionTargets, systemRows: CORE_SYSTEM_POLICY_ROWS.data }).preview;
  expect(prepare(recovery.firstSessionTargets).planDigest).toBe(record.planDigest); // The rewrite starts from the digest rule the product uses.
  const content = `${JSON.stringify({ schemaVersion: 1, ledgerVersion })}\n`, digest = createHash('sha256').update(content).digest('hex');
  const targets = recovery.firstSessionTargets.map(target => target.resource === 'ledger' ? { ...target, content, digest } : target), { planDigest, transactionId } = prepare(targets);
  await journal.write(observed, { ...record, planDigest, profileDigest: planDigest, transactionId,
    resources: record.resources.map(resource => resource.resource === 'ledger' ? { ...resource, targetDigest: digest } : resource),
    recovery: { ...record.recovery, firstSessionTargets: targets } });
});
export const ledgerAt = (path: string) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare('PRAGMA user_version').get()?.['user_version']; } finally { db.close(); } };
/** A first setup lost at `killAt` and left as beta.2.2 (ledger 75) left it: v1 journal, and the ledger it had already made at 75. */
export async function lostAtLedger(killAt: string, ledgerVersion = 75) {
  const r = await fixture(), apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
  expect((await r.run(apply, killAt, undefined, { DECKENT_LANGUAGE: '' })).code).toBeNull();
  await asOlder(r.project); await journaledAtLedger(r.project, ledgerVersion);
  const layout = resolveProductLayout({ projectRoot: r.project }), ledger = productResourcePath(layout, 'ledger'), made = await lstat(ledger).then(() => true, () => false);
  if (made) { const db = new DatabaseSync(ledger); try { db.exec(`BEGIN IMMEDIATE; ${DOWNGRADE_TO_V75_LEDGER_SQL}; COMMIT`); } finally { db.close(); } }
  const backups = () => readdir(productResourcePath(layout, 'ledgerBackups')).then(names => names.filter(name => name.startsWith('ledger-v')), () => [] as string[]);
  return { r, apply, ledger, made, backups };
}
