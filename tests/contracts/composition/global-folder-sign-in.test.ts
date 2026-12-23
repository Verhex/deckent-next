// The real sign-in, account and discovery applications behind the terminal and the CLI: whatever they do belongs to the global folder the person was shown.
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { chmod, mkdir, mkdtemp, rm, readFile, readdir, rename, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { cpSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import { createSiwcConnectionLock } from '#adapters/core/provider-siwc/index.js';
import * as localPrincipal from '#adapters/core/local-principal/index.js';
import * as modelInvocation from '#composition/core/model-invocation/index.js';
import { runConfiguredMcpCommand } from '#composition/core/agent-turn/index.js';
import { applyPolicyTemplateInstallation, applyPolicyTemplateInstallationWithSecretDefault, executeConfiguredProjectAttachment } from '#composition/core/installation/index.js';
import { setupConfiguredBeuser } from '#composition/core/beuser/index.js';
import { changeProjectSecretGrant, inspectSecretProjectTarget } from '#composition/core/secrets/index.js';
import { configuredProjectInstructions } from '#composition/core/project-instructions/index.js';
import { executeConfiguredSiwc, headlessLoginDir, listConfiguredConnectionModels, listConfiguredConnectionWorkspaces, loginConfiguredHeadless, prepareProviderSecret } from '#composition/core/model-connect/index.js';
import { openConfiguredProviderWorkspaces } from '#composition/core/provider-catalog/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { assertGlobalConfigEnvironment, clearConfigCache, globalConfigOptions, globalStateRoot, personAsked, t } from '#platform/index.js';
import { providerPanelPort, secretGrantCardPort, type ProviderConnectHost, type TerminalLaunchContext } from '#surfaces/core/cli-terminal/index.js';
import { modelsCommand } from '#surfaces/core/cli-models/index.js';
import { beuserCommand } from '#surfaces/core/cli-beuser/index.js';
import { mcpPanelPort } from '#surfaces/core/mcp-presentation/index.js';
import { me, runtime } from '../support/chat-turn-harness.js';
import { personMarkersUnset } from '../support/person-env.js';
import { replaceFolder, TARGET_SWAPS } from '../support/target-swap.js';

const { mcpCommand } = await import('#surfaces/core/cli/internal/mcp.js'), { offerAttachedSession } = await import('#surfaces/core/cli/internal/session-offer.js');
const card = vi.hoisted(() => ({ onAsk: null as null | (() => string | Promise<string>) }));
vi.mock('#surfaces/core/cli-human/index.js', async importOriginal => ({ ...await importOriginal<typeof import('#surfaces/core/cli-human/index.js')>(),
  cliMode: () => ({ mode: 'interactive' as const, reason: 'tty' as const }), askCliCard: async () => card.onAsk!() }));
beforeEach(() => { for (const key of Object.keys(personMarkersUnset())) vi.stubEnv(key, undefined); vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); clearConfigCache(); card.onAsk = null; });

const changed = { code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } }, CLI = 'claude-cli-subscription', witness = { attest: async () => true };
const grants = [{ id: 'catalog', effect: 'allow', actions: ['inspect', 'activate'], scopes: 'all', principals: me, resource: { kind: 'model-activation', ids: 'all' } },
  { id: 'secrets', effect: 'allow', actions: ['set', 'delete', 'switch'], scopes: 'all', principals: me, resource: { kind: 'secret', ids: 'all' } }];
async function tree(root: string): Promise<Record<string, string>> {
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !entry.parentPath.includes('.write-lock'));
  return Object.fromEntries(await Promise.all(files.map(async entry => { const path = join(entry.parentPath, entry.name); return [relative(root, path), (await readFile(path)).toString('base64')] as const; })));
}
/** A real installation whose global folder can be exchanged for an identical copy: moved away, or its link repointed. */
async function installation(kind: typeof TARGET_SWAPS[number]) {
  const f = await runtime({ extraGrants: grants, noServer: true }), real = join(f.data, 'global-a'), copy = join(f.data, 'global-b'), alias = join(f.data, 'global');
  await mkdir(real, { mode: 0o700 }); await writeFile(join(real, 'config.json'), '{}', { mode: 0o600 });
  if (kind === 'link') await symlink(real, alias);
  const env = { ...f.env, DECKENT_GLOBAL_HOME: kind === 'link' ? alias : real }, ran = join(f.data, 'ran'), bin = join(f.data, 'login-bin'), executable = join(bin, 'fixture-login');
  // One use creates what a first request creates, so the copy is a complete installation of its own.
  await loadConfiguredScopeContext(f.project, 'scope', { env }, 'write'); await headlessLoginDir(CLI, { env }, witness); clearConfigCache();
  await mkdir(bin); await writeFile(executable, `#!/bin/sh\necho ran >> '${ran}'\n`); await chmod(executable, 0o700);
  let folders: [string, string] = [real, copy], before: Record<string, string>[] = [];
  return { ...f, env, ran, executable, real, alias, started: () => stat(ran).then(() => true, () => false),
    async swap() {
      before = [await tree(real), await tree(real)];
      if (kind === 'folder') folders = [real, replaceFolder(real)];
      else { cpSync(real, copy, { recursive: true }); await unlink(alias); await symlink(copy, alias); }
      clearConfigCache();
    },
    async untouched() { expect(await Promise.all(folders.map(tree))).toEqual(before); } };
}
const linux = it.skipIf(process.platform !== 'linux');

linux.each(TARGET_SWAPS)('[requires Linux isolation] /provider sign-in: the program never starts in a folder that took the shown one\'s place, and starts again after a refresh (%s)', async kind => {
  const f = await installation(kind), discovered = vi.fn(async () => new Response('{"data":[]}'));
  const connect = { kinds: [{ id: CLI, labelKey: 'tui.provider.kind.claudeCli', available: true, endpointDefault: null, endpointEditable: false, keyRequired: false, headlessLogin: true,
    secretName: null, probePath: null, endpointChoices: [] }], legacyKeys: [], endpoint: (text: string) => ({ ok: true, base: text }),
    loginDir: (connection: string, options: object) => headlessLoginDir(connection, options, witness),
    login: (command: { connection: string }, options: object) => loginConfiguredHeadless({ ...command, executable: f.executable }, options, async () => true, witness),
    discoverModels: (root: string, scopeId: string, connection: string, endpoint: string | null, options: object) =>
      listConfiguredConnectionModels(root, scopeId, connection, endpoint, options, { discoveryOptions: { fetch: discovered } }) } as unknown as ProviderConnectHost;
  const port = providerPanelPort(f.project, 'scope', { providerConnect: connect, connectModel: async () => { throw new Error('not reached'); },
    prepareMainSecret: (root: string, scopeId: string, options: object) => prepareProviderSecret(root, scopeId, options, witness) } as unknown as
    TerminalLaunchContext & { providerConnect: ProviderConnectHost }, { env: f.env }, 'en', error => String((error as { code?: unknown }).code));
  await port.inspect(); const shown = await port.subscription!.prepare(CLI); expect(shown.owned).toContain('/headless/logins/claude');
  await f.swap();
  const refused = await port.subscription!.login(CLI, null);
  expect(refused).toMatchObject({ signedIn: false, refused: true }); expect(JSON.stringify(refused.lines)).toContain(changed.code);
  expect(await port.subscription!.prepare(CLI)).toMatchObject({ owned: null });
  await expect(port.listModels!('local-openai', 'http://127.0.0.1:9')).rejects.toMatchObject(changed); expect(discovered).not.toHaveBeenCalled();
  expect(await port.prepareKey!('api', null).then(() => null, (error: unknown) => error)).toMatchObject({ code: changed.code });
  expect(await f.started()).toBe(false); await f.untouched();
  await port.inspect(); await port.subscription!.prepare(CLI);
  await port.subscription!.login(CLI, null); expect(await f.started()).toBe(true);
}, 30_000);

linux.each(TARGET_SWAPS)('[requires Linux isolation] models login: the folder is fixed before the card and looked at again right before the program starts (%s)', async kind => {
  const command = { connection: CLI };
  const atCard = await installation(kind);
  await expect(loginConfiguredHeadless({ ...command, executable: atCard.executable }, { env: atCard.env }, async () => { await atCard.swap(); return true; }, witness)).rejects.toMatchObject(changed);
  expect(await atCard.started()).toBe(false); await atCard.untouched();
  // After every other preparation: only the last look can see this one.
  const late = await installation(kind), isolation = modelInvocation.configuredBubblewrap({ env: late.env });
  vi.spyOn(modelInvocation, 'configuredBubblewrap').mockReturnValue(async () => { const seal = await isolation(); await late.swap(); return seal; });
  await expect(loginConfiguredHeadless({ ...command, executable: late.executable }, { env: late.env }, async () => true, witness)).rejects.toMatchObject(changed);
  expect(await late.started()).toBe(false);
}, 30_000);

linux('[requires Linux isolation] models login: a folder exchanged while the program runs gets no record of that sign-in and no claim that it worked', async () => {
  const f = await installation('folder'), previous = `${f.real}.previous`;
  await writeFile(f.executable, `#!/bin/sh\nmv '${f.real}' '${previous}' && cp -a '${previous}' '${f.real}'\n`); await chmod(f.executable, 0o700);
  const view = await loginConfiguredHeadless({ connection: CLI, executable: f.executable }, { env: f.env }, async () => true, witness);
  expect(view).toMatchObject({ exit: 'completed', signedIn: false, followUpFailed: true, statusIssue: changed });
  expect(Object.keys(await tree(f.real)).filter(name => /login\.json$|record/u.test(name))).toEqual([]);
}, 30_000);

linux.each(TARGET_SWAPS)('[requires POSIX personal custody] models login and logout of a ChatGPT account: the folder is fixed before the card; a card answered for it acts on no other (%s)', async kind => {
  for (const operation of ['login', 'logout'] as const) {
    const f = await installation(kind), sink = { write: () => true }; let asked = 0;
    card.onAsk = async () => { asked++; await f.swap(); return 'yes'; };
    await expect(modelsCommand(['models', operation, '--connection', 'chatgpt', '--scope', 'scope'], { root: f.project, env: f.env, stdout: sink, stderr: sink,
      stdin: Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return undefined; } }), siwc: { connection: 'chatgpt', execute: executeConfiguredSiwc } } as never)).rejects.toMatchObject(changed);
    expect(asked).toBe(1); await f.untouched();
    // The terminal window hands its own selection in; the application refuses the same way.
    const g = await installation(kind), selected = await globalConfigOptions({ env: g.env }); await g.swap();
    await expect(executeConfiguredSiwc(g.project, { operation, scopeId: 'scope' }, selected)).rejects.toMatchObject(changed); await g.untouched();
  }
}, 60_000);

linux.each(TARGET_SWAPS)('[requires POSIX private files] model and workspace discovery ask no provider with the key of a folder that took the selected one\'s place (%s)', async kind => {
  const f = await installation(kind), options = await globalConfigOptions({ env: f.env }), fetch = vi.fn(async () => new Response('{"data":[]}'));
  const workspaces = await openConfiguredProviderWorkspaces(f.project, 'scope', options); await f.swap();
  const host = { discoveryOptions: { fetch } };
  await expect(listConfiguredConnectionModels(f.project, 'scope', 'anthropic-api', null, options, host)).rejects.toMatchObject(changed);
  const workspaceKind = adapters.PROVIDER_CONNECT_REGISTRY.kinds.find(row => row.connect?.workspaceList && row.connect.seed)!;
  await expect(listConfiguredConnectionWorkspaces(f.project, 'scope', workspaceKind.id, null, options, host)).rejects.toMatchObject(changed);
  await expect(openConfiguredProviderWorkspaces(f.project, 'scope', options)).rejects.toMatchObject(changed); expect(workspaces.profiles).toEqual([]);
  expect(fetch).not.toHaveBeenCalled(); await f.untouched();
  for (const locale of ['en', 'tr'] as const) expect(t('error.CONFIG_CONCURRENT_REVISION_HOLD.globalTarget', {}, locale)).not.toBe('');
}, 30_000);

linux.each(TARGET_SWAPS)('[requires Linux isolation] a personal MCP server and its trust are recorded only in the folder selected before the card (%s)', async kind => {
  const f = await installation(kind), entry = { type: 'stdio', command: '/bin/true' };
  await expect(runConfiguredMcpCommand(f.project, { verb: 'add', scope: 'user', name: 'mine', entry, approve: true }, { env: f.env }, async () => { await f.swap(); return false; }, 'en')).rejects.toMatchObject(changed);
  await f.untouched();
}, 30_000);

linux.each(TARGET_SWAPS)('[requires Linux isolation] trust in project instructions is recorded only in the folder the view was opened on (%s)', async kind => {
  const f = await installation(kind); await writeFile(join(f.project, 'DECKENT.md'), 'Rules.\n');
  const port = await configuredProjectInstructions(f.project, { env: f.env }), view = await port.inspect();
  if (view.status !== 'trust-required') throw new Error(view.status);
  await f.swap();
  await expect(port.trust(view.source.digest)).rejects.toMatchObject(changed); await expect(port.decline(view.source.digest)).rejects.toMatchObject(changed);
  await f.untouched();
}, 30_000);
/** Every other writer of the folder, each driven through the entry a surface uses, with the options that surface selected before its card. */
type Selected = Awaited<ReturnType<typeof globalConfigOptions>>;
const writers: Record<string, (f: Awaited<ReturnType<typeof installation>>, options: Selected, ran: () => void) => Promise<unknown>> = {
  'secret custody': (_f, options, ran) => adapters.createInstallationSecretCustody(options.env!).exclusive(async () => { ran(); }),
  'shared project registry': async (f, options, ran) => { const { layout } = await loadConfiguredScopeContext(f.project, 'scope', { env: f.env }, 'read');
    return new adapters.FileProjectAttachmentStore(layout, options, 65_536, 2_000).hold(async () => { ran(); }); },
  'project key grant': (f, options) => changeProjectSecretGrant(f.project, 'scope', 'PROVIDER_TOKEN', 'grant', 'card', options, witness),
  'BeUser controller': (_f, options) => setupConfiguredBeuser('', { journey: 'onboarding', apply: false }, options),
  'personal MCP server': (f, options) => runConfiguredMcpCommand(f.project, { verb: 'add', scope: 'user', name: 'mine', entry: { type: 'stdio', command: '/bin/true' } }, options, async () => false, 'en'),
  'project instruction consent': async (f, options) => { await writeFile(join(f.project, 'DECKENT.md'), 'Rules.\n'); return configuredProjectInstructions(f.project, options); },
  'subscription sign-in folder': (_f, options) => headlessLoginDir(CLI, options, witness),
};
linux.each(Object.keys(writers).flatMap(name => [...TARGET_SWAPS, 'absent'].map(kind => [name, kind] as const)))('[requires Linux isolation] %s: a folder that is not the one selected before the card gets nothing (%s)', async (name, kind) => {
  const f = await installation(kind === 'link' ? 'link' : 'folder'), ran = vi.fn();
  if (kind !== 'absent') { const options = await globalConfigOptions({ env: f.env }); await f.swap(); await expect(writers[name]!(f, options, ran)).rejects.toMatchObject(changed); await f.untouched(); }
  else {
    // Nothing existed when the card was shown; somebody else makes a folder there before the answer.
    const later = join(f.data, 'later'), options = await globalConfigOptions({ env: { ...f.env, DECKENT_GLOBAL_HOME: later } });
    personAsked(); await mkdir(later, { mode: 0o700 }); await expect(writers[name]!(f, options, ran)).rejects.toMatchObject(changed); expect(await readdir(later)).toEqual([]);
  }
  expect(ran).not.toHaveBeenCalled();
}, 60_000);
linux('[requires Linux isolation] a change that was made is never called refused when its folder is gone at the release of the lock', async () => {
  for (const lose of ['folder', 'lock'] as const) {
    const f = await installation('folder'), options = await globalConfigOptions({ env: f.env });
    await expect(adapters.createInstallationSecretCustody(options.env!).exclusive(async () => {
      if (lose === 'folder') await f.swap(); else await rename(join(f.real, 'config.json.secret-custody.write-lock'), join(f.real, 'taken'));
    })).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  }
}, 30_000);
linux.each(TARGET_SWAPS)('[requires Linux isolation] an MCP call is not sent on the trust of a folder that took the selected one\'s place (%s)', async kind => {
  const f = await installation(kind), { env } = await globalConfigOptions({ env: f.env });
  const send = adapters.mcpSendAuthority({ projectRoot: f.project, environment: env!, managed: null, secret: async () => undefined } as never), observed = vi.fn();
  const call = { server: 'mine', tool: 'echo', digest: 'a'.repeat(64), binding: { scope: 'user' } } as never;
  await f.swap(); expect(await send(call, observed)).toBe('trust-unavailable'); expect(observed).not.toHaveBeenCalled(); await f.untouched();
}, 30_000);
// The surface that shows a card selects the folder; the options it was started with are never read again for the answer.
const sink = { write: () => true }, person = (f: { project: string; env: NodeJS.ProcessEnv }) => ({ root: f.project, env: f.env, stdout: sink, stderr: sink,
  stdin: Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return undefined; } }) });
const mine = (f: { project: string; env: NodeJS.ProcessEnv }) => runConfiguredMcpCommand(f.project, { verb: 'add', scope: 'user', name: 'mine', entry: { type: 'stdio', command: '/bin/true' }, approve: false }, { env: f.env }, async () => null, 'en');
linux.each(TARGET_SWAPS)('[requires Linux isolation] terminal key card: the key is lent only in the folder the card was opened on (%s)', async kind => {
  const f = await installation(kind), port = secretGrantCardPort(f.project, 'scope', { env: f.env }, 'en', { offer: async () => true, target: inspectSecretProjectTarget,
    grant: async (root, scopeId, name, options, target) => { await changeProjectSecretGrant(root, scopeId, name, 'grant', 'card', options, witness, target); } });
  await port.question('PROVIDER_TOKEN'); await f.swap();
  await expect(port.grant('PROVIDER_TOKEN')).rejects.toMatchObject(changed); await f.untouched();
  await port.question('PROVIDER_TOKEN'); await port.grant('PROVIDER_TOKEN');
}, 30_000);
linux.each(TARGET_SWAPS)('[requires Linux isolation] `deckent mcp remove`: a server picked from the list is removed only from the folder that list was read from (%s)', async kind => {
  const f = await installation(kind); await mine(f); let asked = 0;
  card.onAsk = async () => { if (++asked === 1) return 'user:mine'; await f.swap(); return 'apply'; };
  await expect(mcpCommand(['mcp', 'remove'], { ...person(f), runMcpCommand: runConfiguredMcpCommand } as never)).rejects.toMatchObject(changed);
  expect(asked).toBe(2); await f.untouched();
}, 30_000);
linux.each(TARGET_SWAPS)('[requires Linux isolation] /mcp: a listed server is revoked or removed only in the folder its row was read from (%s)', async kind => {
  const f = await installation(kind); await mine(f);
  const port = mcpPanelPort(f.project, runConfiguredMcpCommand as never, { env: f.env }, 'en'), row = (await port.list({ health: false })).servers.find(server => server.name === 'mine')!;
  await f.swap();
  for (const verb of ['revoke', 'remove'] as const) await expect(port[verb]('mine', row.selected)).rejects.toMatchObject(changed);
  await f.untouched();
  await port.remove('mine', (await port.list({ health: false })).servers.find(server => server.name === 'mine')!.selected);
}, 30_000);
linux.each(TARGET_SWAPS)('[requires POSIX private files] BeUser: the setup a person accepted is applied only with the folder of its preview (%s)', async kind => {
  for (const argv of [['beuser', 'setup', '--profile', 'p', '--scope', 'scope', '--apply'], ['beuser', 'walk', '--journey', 'onboarding']]) {
    const f = await installation(kind), applied = vi.fn(), model = { channelId: 'c', modelId: 'm', recommended: true, subscription: true }, slots = { executionSlots: 1, inFlightSlots: 1 };
    const setupBeuser = async (_root: string, input: { apply: boolean }, options: { env?: NodeJS.ProcessEnv }) => {
      if (input.apply) { await assertGlobalConfigEnvironment(options.env!); applied(); }
      return { status: 'preview', digest: 'd', admission: {}, controller: { root: f.project, scopeId: 'scope' }, models: [model], ceiling: 1, independence: 'unknown', completionTokens: 1, slots: { before: null, after: slots },
        candidate: { root: f.project, version: '1', revision: 'r' }, limits: { maxSteps: 1, maxWallMs: 1, maxCalls: 1, maxTokens: 1, maxCost: 1, currency: 'USD' } };
    };
    const answers = argv[1] === 'walk' ? ['continue', '0'] : [];
    card.onAsk = async () => { const next = answers.shift(); if (next) return next; await f.swap(); return 'apply'; };
    await expect(beuserCommand(argv, { ...person(f), setupBeuser, walkBeuser: applied } as never)).rejects.toMatchObject(changed);
    expect(applied).not.toHaveBeenCalled(); await f.untouched();
  }
}, 30_000);
linux.each(TARGET_SWAPS)('[requires POSIX private files] a ChatGPT connection lock is made only in the selected folder (%s)', async kind => {
  const f = await installation(kind), { env } = await globalConfigOptions({ env: f.env }), ran = vi.fn(async () => undefined);
  const lock = createSiwcConnectionLock(join(globalStateRoot(env), 'config.json.secret-custody'), { env }); await f.swap();
  const id = '00000000-0000-4000-8000-000000000001';
  await expect(lock(id, ran, new AbortController().signal)).rejects.toMatchObject(changed); expect(ran).not.toHaveBeenCalled(); await f.untouched();
}, 30_000);
it.skipIf(process.platform === 'win32').each(['card', 'plan'])('[requires POSIX private files] a second project joins only the installation in the folder its card or plan was made for (%s)', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-join-')), [a, b, global] = ['A', 'B', 'global'].map(name => join(root, name)) as [string, string, string];
  const env = { HOME: join(root, 'home'), DECKENT_GLOBAL_HOME: global }, options = { env }, launched = vi.fn();
  vi.spyOn(localPrincipal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  for (const [name, value] of Object.entries({ ...env, CI: undefined })) vi.stubEnv(name, value); // the installer registers by the process environment
  try {
    await mkdir(a, { mode: 0o700 }); await mkdir(b, { mode: 0o700 }); await applyPolicyTemplateInstallationWithSecretDefault(a, 'source', options);
    if (kind === 'card') {
      card.onAsk = async () => { replaceFolder(global); return 'yes'; };
      await expect(offerAttachedSession({ ...person({ project: b, env }), projectAttachment: executeConfiguredProjectAttachment } as never, 'en', launched)).rejects.toMatchObject(changed);
    } else {
      const plan = await executeConfiguredProjectAttachment(b, { action: 'preview', scopeId: 'target' }, options) as { planDigest: string }; replaceFolder(global);
      await expect(executeConfiguredProjectAttachment(b, { action: 'apply', scopeId: 'target', expect: plan.planDigest, commandId: randomUUID() }, options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
    }
    expect(launched).not.toHaveBeenCalled(); expect(Object.keys(await tree(b)).filter(name => name.includes('attachment'))).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);
// `DECKENT_HOME` is a project override the instruction consent store ignores. A selection must not turn it into a global one, whether its path is a link or not.
it.each(['plain', 'link'])('a selected folder keeps the instruction consent store where the same environment puts it unselected (%s)', async kind => {
  const f = await runtime({ noServer: true }), home = join(f.data, 'person'), folder = join(f.data, 'folder'), name = kind === 'link' ? join(f.data, 'name') : folder;
  await mkdir(home); await mkdir(folder); if (kind === 'link') await symlink(folder, name);
  for (const [env, root, store] of [[{ DECKENT_HOME: name }, folder, join(home, '.deckent')], [{ DECKENT_GLOBAL_HOME: name }, folder, folder],
    [{ DECKENT_GLOBAL_HOME: name, DECKENT_HOME: join(f.data, 'project-data') }, folder, folder], [{}, join(home, '.deckent'), join(home, '.deckent')]] as const) {
    const supplied = { HOME: home, ...env }, selected = (await globalConfigOptions({ env: supplied })).env, consent = (each: NodeJS.ProcessEnv) => adapters.instructionTrustDirectory(each);
    for (const each of [selected, { ...selected }]) {
      expect(globalStateRoot(each)).toBe(root); expect(relative(store, consent(each)).startsWith('..')).toBe(false);
      expect(Object.fromEntries(Object.entries(each))).toEqual(supplied);
    }
    if (!('DECKENT_GLOBAL_HOME' in env)) expect(consent(selected)).toBe(consent(supplied));
  }
});
it.skipIf(process.platform === 'win32')('[requires POSIX private files] a registration plan made for one folder that does not exist is not the plan of another one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-plan-folder-')), project = join(root, 'A');
  const at = (name: string) => ({ env: { HOME: join(root, 'home'), DECKENT_GLOBAL_HOME: join(root, name) } });
  vi.spyOn(localPrincipal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  try {
    await mkdir(project, { mode: 0o700 }); await applyPolicyTemplateInstallation(project, 'source', at('installer'));
    const preview = (name: string) => executeConfiguredProjectAttachment(project, { action: 'register-preview', scopeId: 'source' }, at(name)) as Promise<{ planDigest: string }>;
    const register = (name: string, expect: string) => executeConfiguredProjectAttachment(project, { action: 'register', scopeId: 'source', expect }, at(name));
    const plan = await preview('one'); expect((await preview('one')).planDigest).toBe(plan.planDigest); expect((await readdir(root)).includes('one')).toBe(false);
    await expect(register('two', plan.planDigest)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
    expect(await readdir(join(root, 'two'), { recursive: true }).catch(() => [])).not.toContain('installation-registration.json');
    await register('one', plan.planDigest); // the folder the plan named, made by this very registration
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);
