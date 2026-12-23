import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertGlobalConfigEnvironment, clearConfigCache, type ConfigLoadOptions } from '#platform/index.js';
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

it.skipIf(process.platform === 'win32').each(TARGET_SWAPS)('provider window: preparing, storing, removing a key and signing in all stay bound to the inspected folder until it is refreshed (%s)', async kind => {
  const f = await folders(kind), seen: string[] = [];
  /** Every host step runs the check its real implementation runs before it writes or sends. */
  const bound = (step: string) => async (...args: unknown[]) => { await assertGlobalConfigEnvironment((args.at(-1) as ConfigLoadOptions).env!); seen.push(step);
    return { state: 'ready', backend: 'store', removed: true, dir: '/login', names: [] } as never; };
  const connect = { kinds: [{ id: 'api', labelKey: 'tui.provider.kind.anthropicApi', available: true, endpointDefault: 'https://api.example.invalid', endpointEditable: false, keyRequired: true,
    secretName: 'PROVIDER_TOKEN', probePath: '/models', endpointChoices: [] }], legacyKeys: [], endpoint: (text: string) => ({ ok: true, base: text }),
    probe: async () => ({ outcome: 'ok', httpStatus: 200, models: [] }), login: bound('login'), loginDir: bound('login-dir') } as unknown as ProviderConnectHost;
  const port = providerPanelPort(f.root, 'scope', { providerConnect: connect, prepareMainSecret: bound('prepare'), setSecret: bound('set'), deleteSecret: bound('delete'), connectModel: bound('connect') } as unknown as
    TerminalLaunchContext & { providerConnect: ProviderConnectHost }, f.options, 'en', error => String((error as { code?: unknown }).code));
  await port.inspect(); f.target.swap();
  const request = { kind: 'api', endpoint: null, key: 'synthetic-key' };
  await expect(port.prepareKey!('api', null)).rejects.toMatchObject(changed);
  await expect(port.disconnect('api')).rejects.toMatchObject(changed);
  const refused = await port.connect(request); expect(refused.stored).toBe(false); expect(JSON.stringify(refused.lines)).toContain(changed.code);
  await port.subscription!.prepare('api');
  expect(seen).toEqual([]);
  await port.inspect();
  await port.subscription!.prepare('api');
  await port.prepareKey!('api', null); await port.disconnect('api'); expect((await port.connect(request)).stored).toBe(true);
  expect(seen).toEqual(expect.arrayContaining(['login-dir', 'prepare', 'delete', 'set']));
});
