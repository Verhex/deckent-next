import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { clearConfigCache, loadConfig, registerConfigSection, resolveGlobalConfigPaths } from '#platform/index.js';
import { openRegisteredSecretStore, registerProviderConfig } from '#adapters/index.js';
import { inspectConfiguredSecretStore, listConfiguredSecretStores, missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { reviewStore } from '#composition/core/model-connect/index.js';
import { main, runKernelCommand } from '#surfaces/core/cli/index.js';

registerProviderConfig();
// C-ADMIN: a person's yes/no is the terminal's CLI card (Ink, PTY-proven); here the answer is injected at the card launcher and the mode
// decision reports a person at a terminal. Every other caller keeps the real decision (never asked).
const person = vi.hoisted(() => ({ answer: undefined as string | null | undefined }));
vi.mock('#surfaces/core/cli-human/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('#surfaces/core/cli-human/index.js')>();
  return { ...real, cliMode: (...args: Parameters<typeof real.cliMode>) => person.answer !== undefined && !args[1] ? { mode: 'interactive' as const, reason: 'tty' as const } : real.cliMode(...args),
    askCliCard: async (...args: Parameters<typeof real.askCliCard>) => person.answer !== undefined ? person.answer : real.askCliCard(...args) };
});
registerConfigSection('w2_guard_probe', z.object({ refs: z.array(z.string()) }).strict(), { optional: true, metadata: {
  descriptionKey: 'config.section', tier: 'core', since: '1.0.0-alpha.1', apply: 'live', binding: { state: 'bound', consumers: ['src/platform/core/config'] } } });
const roots: string[] = [], CANARY = 'W2_CANARY_ENV_SECRET_VALUE', FILE = 'core.secret-store.file@1', SEALED = 'core.secret-store.encrypted-file@1';
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const capture = () => { let value = ''; return { sink: { write: (text: string) => { value += text; return true; } }, text: () => value }; };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-w2-env-')); roots.push(root);
  const project = join(root, 'project'), global = join(root, 'global');
  await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }); await mkdir(global, { mode: 0o700 });
  const env = { HOME: root, DECKENT_GLOBAL_HOME: global, DECKENT_LANGUAGE: 'en', NO_COLOR: '1', A_KEY: CANARY, B_KEY: CANARY, EMPTY_KEY: '' };
  // SEC-3: only the installation (global) layer may hold a $DECK reference.
  const installationPath = resolveGlobalConfigPaths(env).platformPath; await mkdir(dirname(installationPath), { recursive: true, mode: 0o700 });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({}), { mode: 0o600 });
  await writeFile(installationPath, JSON.stringify({ w2_guard_probe: {
    refs: ['$DECK:B_KEY', '$DECK:A_KEY', '$DECK:A_KEY', '$DECK:ABSENT_KEY', '$DECK:EMPTY_KEY', 'unreferenced'] } }), { mode: 0o600 });
  await openRegisteredSecretStore(FILE, env, 'linux').set('B_KEY', CANARY);
  return { project, env };
}

it.skipIf(process.platform === 'win32')('names only: sorted/deduplicated env references, excluding empty/absent env and target-held names; doctor shares the list in JSON and text', async () => {
  const f = await fixture();
  // Populate the config cache with resolved values first; the collection must still observe raw references.
  await loadConfig(f.project, { env: f.env });
  const view = await listConfiguredSecretStores(f.project, { env: f.env, platform: 'linux' });
  expect(view.envGuard?.[FILE]).toEqual({ names: ['A_KEY'], code: null });
  expect(view.envGuard?.[SEALED]).toEqual({ names: [], code: 'SECRET_STORE_TRUST_REQUIRED', reason: 'unknown-locality' });
  const target = openRegisteredSecretStore(FILE, f.env, 'linux');
  const noValueTarget = { ...target, get: async () => { throw new Error('VALUE_READ_FORBIDDEN'); } };
  expect(await missingEnvironmentReferenceNames(f.project, { env: f.env }, noValueTarget)).toEqual(['A_KEY']);
  const json = capture(), text = capture();
  await runKernelCommand(['doctor', '--json'], { root: f.project, env: f.env, stdout: json.sink, inspectSecretStore: inspectConfiguredSecretStore });
  await runKernelCommand(['doctor', '--verbose'], { root: f.project, env: f.env, stdout: text.sink, inspectSecretStore: inspectConfiguredSecretStore });
  expect(JSON.parse(json.text()).secretStore.envGuard).toEqual(view.envGuard);
  expect(text.text()).toContain(`Env references missing in ${FILE}: A_KEY`);
  expect(JSON.stringify(view) + json.text() + text.text()).not.toContain(CANARY);
});

it.skipIf(process.platform === 'win32')('CLI blocks non-TTY without its explicit flag; yes/no works with --to on a TTY; no values in output', async () => {
  const f = await fixture();
  for (const answer of [undefined, 'no', 'yes', 'flag', 'eof']) {
    const stdin = new PassThrough() as PassThrough & { isTTY: boolean }; stdin.isTTY = answer === 'yes' || answer === 'no' || answer === 'eof';
    person.answer = answer === 'yes' ? 'apply' : answer === 'no' ? 'cancel' : answer === 'eof' ? null : undefined; // eof: the card is dismissed
    const out = capture(), err = capture(), calls: unknown[] = [];
    const status = await main(['secret', 'store', '--to', FILE, '--scope', 's', ...(person.answer === undefined ? ['--json'] : []), ...(answer === 'flag' ? ['--confirm-env-missing'] : [])], {
      root: f.project, env: f.env, stdin, stdout: out.sink, stderr: err.sink, listSecretStores: listConfiguredSecretStores,
      switchSecretStore: async (_root, command) => { calls.push(command); return { schemaVersion: 1, scopeId: 's', status: 'switched',
        from: 'core.secret-store.env@1', to: FILE, entries: 0, downgrade: false, cleaned: true }; } });
    const accepted = answer === 'yes' || answer === 'flag';
    expect(calls).toHaveLength(accepted ? 1 : 0); expect(status).toBe(accepted ? 0 : 1);
    if (accepted) expect(calls[0]).toMatchObject({ confirmEnvMissing: true });
    expect(out.text() + err.text()).not.toContain(CANARY); stdin.destroy(); person.answer = undefined;
  }
});

it.skipIf(process.platform === 'win32')('an unreadable target is unverified, not reported as empty', async () => {
  const f = await fixture();
  await writeFile(join(f.env.DECKENT_GLOBAL_HOME, 'secrets.json'), '{', { mode: 0o600 });
  expect((await listConfiguredSecretStores(f.project, { env: f.env })).envGuard?.[FILE]).toEqual({ names: [], code: 'SECRET_STORE_CORRUPT' });
});

it.skipIf(process.platform === 'win32')('an unverified switch target and an unselected store never send the person back to each other', async () => {
  const f = await fixture();
  try {
    for (const language of ['en', 'tr']) {
      person.answer = undefined; // no terminal: the closed target refuses the switch itself; a person's card comes first (store-trust-journeys)
      const invoke = async (args: string[]) => {
        const err = capture();
        const status = await main(['secret', 'store', ...args, '--scope', 's', '--lang', language], {
          root: f.project, env: f.env, stdout: capture().sink, stderr: err.sink, listSecretStores: listConfiguredSecretStores,
          switchSecretStore: async () => { throw new Error('unexpected switch'); }, reviewStore });
        expect(status, err.text()).toBe(1);
        expect.soft(err.text()).not.toMatch(/ChatGPT|OAUTH_|secret store (adopt|--to)|\/provider|\{path\}/u);
        return err.text();
      };
      const switched = await invoke(['--to', SEALED]);
      expect.soft(switched).toContain('SECRET_STORE_TRUST_REQUIRED');
      expect.soft(switched).toContain(language === 'en' ? 'service environment' : 'servisin ortam');
      person.answer = 'apply';
      const adoption = await invoke(['adopt']);
      expect.soft(adoption).toContain('SECRET_STORE_NOT_SELECTED');
      expect.soft(adoption).toContain(language === 'en' ? 'encrypted store is not selected' : 'Şifreli depo seçili değil');
      expect.soft(adoption).toContain('deckent secret store --list');
    }
  } finally { person.answer = undefined; }
});

it.skipIf(process.platform === 'win32').each([
  [{ upgrade: true, empty: false, resuming: true }, 'interrupted'], [{ upgrade: false, empty: true, resuming: true }, 'interrupted'],
  [{ upgrade: false, empty: true, resuming: false }, 'unwritten'], [{ upgrade: true, empty: false, resuming: false }, 'unadopted'],
  [{ upgrade: false, empty: false, resuming: false, join: true }, 'other-owner'],
] as const)('secret set --main --json names the store decision it waits for (%j → %s)', async (state, reason) => {
  const f = await fixture(), err = capture(), out = capture();
  const never = async () => { throw new Error('unexpected write'); };
  person.answer = 'apply'; // a person's terminal; `--json` asks no card
  const status = await main(['secret', 'set', 'NEW_KEY', '--main', '--scope', 's', '--json'], { root: f.project, env: f.env, stdout: out.sink, stderr: err.sink,
    stdin: Object.assign(new PassThrough(), { isTTY: true }), setSecret: never, deleteSecret: never, listSecretNames: never,
    reviewStore: async (_root, scope, _options, ask) => { await ask({ installation: 'i', company: 'c', scope, path: '/store', setAside: false, join: false, others: [], replaces: null, unproven: false, ...state }); return 'accepted'; } }).finally(() => { person.answer = undefined; });
  expect(status, err.text()).toBe(1);
  const text = out.text() + err.text();
  expect(text).toContain('SECRET_STORE_TRUST_REQUIRED'); expect(text).toContain(reason === 'interrupted' ? 'interrupted' : reason === 'unwritten' ? 'no store file' : reason === 'other-owner' ? 'has not joined' : 'has not been adopted');
});
