import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isUnknownSecretChange } from '#engine/index.js';
import { clearConfigCache, ErrorRegistry, readGlobalFolder, t, type ConfigLoadOptions } from '#platform/index.js';
import { cachePanelPort, providerPanelPort, type ProviderConnectHost, type TerminalLaunchContext } from '#surfaces/core/cli-terminal/index.js';
import { TARGET_SWAPS, targetSwap } from '../support/target-swap.js';

// The folder a panel showed is the one its later step writes to: identical content in another folder is no permission.
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function folders(kind: typeof TARGET_SWAPS[number]) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-panel-folder-')); roots.push(root);
  const alias = join(root, 'global'), [a, b] = [join(root, 'a'), join(root, 'b')];
  for (const folder of [a, b]) { await mkdir(folder); await writeFile(join(folder, 'config.json'), '{}'); }
  const target = targetSwap(kind, alias, a, b);
  return { root, options: { env: { HOME: root, DECKENT_GLOBAL_HOME: alias } }, target };
}
const changed = { code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } };

it.skipIf(process.platform === 'win32').each(TARGET_SWAPS)('cache window: a folder changed after the preview is refused before the plan is read again (%s)', async kind => {
  const f = await folders(kind); let plans = 0;
  const port = cachePanelPort(f.root, 'scope', { planProfileCache: async () => { plans++;
    return { models: [{ modelId: 'model', writeRatio: 1.25, readRatio: 0.1 }], shared: [], writes: [{ layer: 'global', value: {}, expect: 'digest' }] } as never; } }, f.options, 'en');
  const view = (await port.inspect())!, moved = f.target.swap();
  await expect(port.apply(view)).rejects.toMatchObject(changed);
  expect(plans).toBe(1);
  for (const folder of [moved.a, moved.b]) expect(await readFile(join(folder, 'config.json'), 'utf8')).toBe('{}');
});

// What each application then does with a folder that moved is proven on the applications themselves (composition/global-folder-sign-in, runtime-secret-write).
it.skipIf(process.platform === 'win32').each(TARGET_SWAPS)('provider window: every step hands its application the folder that was inspected, until the window is refreshed (%s)', async kind => {
  const f = await folders(kind), seen: [string, string | null][] = [];
  /** Records the folder it was handed and judges nothing: an unselected environment would name the folder that lies there now. */
  const step = (name: string) => async (...args: unknown[]) => {
    const options = args.map(arg => arg as ConfigLoadOptions | undefined).find(arg => arg && typeof arg === 'object' && 'env' in arg)!;
    seen.push([name, (await readGlobalFolder(options.env!))!.file]);
    return (name === 'discover' ? [] : { state: 'ready', backend: 'store', removed: true, family: 'x', owned: '/login', names: [], exit: 'completed', signedIn: false, configDir: '/login', authMethod: null, subscriptionType: null }) as never; };
  const connect = { kinds: [{ id: 'api', labelKey: 'tui.provider.kind.anthropicApi', available: true, endpointDefault: 'https://api.example.invalid', endpointEditable: false, keyRequired: true,
    secretName: 'PROVIDER_TOKEN', probePath: '/models', endpointChoices: [] }], legacyKeys: [], endpoint: (text: string) => ({ ok: true, base: text }),
    probe: async () => ({ outcome: 'ok', httpStatus: 200, models: [] }), login: step('login'), loginDir: step('login-dir'), discoverModels: step('discover') } as unknown as ProviderConnectHost;
  const port = providerPanelPort(f.root, 'scope', { providerConnect: connect, prepareMainSecret: step('prepare'), setSecret: step('set'), deleteSecret: step('delete'), connectModel: step('connect'),
    inspectSubscriptionReadiness: step('readiness'), siwc: { connection: 'chatgpt', execute: step('account') } } as unknown as
    TerminalLaunchContext & { providerConnect: ProviderConnectHost }, f.options, 'en', error => String((error as { code?: unknown }).code));
  const walk = async () => { seen.length = 0;
    await port.subscription!.prepare('api'); await port.subscription!.login('api', null); await port.listModels!('api', null); await port.prepareKey!('api', null); await port.disconnect('api');
    await port.connect({ kind: 'api', endpoint: null, key: 'synthetic-key' }); await port.siwc!.execute({ operation: 'logout' } as never, {});
    await port.subscriptionReadiness!.inspect('chat', { providerId: 'p', providerVersion: 1, modelId: 'm', modelVersion: 1 });
    expect([...new Set(seen.map(([name]) => name))].sort()).toEqual(['account', 'delete', 'discover', 'login', 'login-dir', 'prepare', 'readiness', 'set']);
    return [...new Set(seen.map(([, file]) => file))]; };
  const id = async (path: string) => { const info = await stat(path, { bigint: true }); return `${info.dev}:${info.ino}`; };
  await port.inspect(); const moved = f.target.swap();
  expect(await walk()).toEqual([await id(moved.a)]);
  await port.inspect(); expect(await walk()).toEqual([await id(moved.b)]);
});

it('provider window: a key whose storing lost its answer is neither stored nor "not stored" (EN/TR)', async () => {
  const f = await folders('folder'), kinds = [{ id: 'api', labelKey: 'tui.provider.kind.anthropicApi', available: true, endpointDefault: 'https://api.example.invalid', endpointEditable: false, keyRequired: true,
    secretName: 'PROVIDER_TOKEN', probePath: '/models', endpointChoices: [] }];
  const connect = { kinds, legacyKeys: [], endpoint: (text: string) => ({ ok: true, base: text }), probe: async () => ({ outcome: 'ok', httpStatus: 200, models: [] }) } as unknown as ProviderConnectHost;
  for (const locale of ['en', 'tr'] as const) for (const [code, unknown] of [['EFFECT_OUTCOME_UNKNOWN', true], ['LOCAL_RUNTIME_TRANSPORT', true], ['LOCAL_RUNTIME_UNAVAILABLE', false], ['SECRET_WRITE_DENIED', false]] as const) {
    const lost = async () => { throw ErrorRegistry.createError(code); };
    const governed = async (_root: string, input: { name: string }) => ({ name: input.name, backend: 'store', custody: { state: 'ready' }, key: { state: isUnknownSecretChange(code) ? 'unknown' : 'refused', code }, grant: { state: 'skipped' } });
    for (const host of [{ setSecret: lost }, { setSecret: lost, connectProviderSecret: governed }]) {
      const port = providerPanelPort(f.root, 'scope', { providerConnect: connect, ...host } as unknown as TerminalLaunchContext & { providerConnect: ProviderConnectHost }, f.options, locale, error => String((error as { code?: unknown }).code));
      const outcome = await port.connect({ kind: 'api', endpoint: null, key: 'synthetic-key' }), text = JSON.stringify(outcome.lines);
      expect(outcome.stored).toBe(false); expect(text).toContain(code);
      expect([text.includes(t('tui.provider.key.notStored', {}, locale)), text.includes('deckent secret list')], `${locale} ${code}`).toEqual([!unknown, unknown]);
    }
  }
});
