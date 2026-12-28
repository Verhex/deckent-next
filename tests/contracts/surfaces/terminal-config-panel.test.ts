import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvalRequestSchema } from '#domain/index.js';
import { ConfigApplication, configChangeApprovalFacts, parseConfigInput, sealApproval, type ConfigChangeOutcome, type ConfigWritePermission } from '#engine/index.js';
import { CodedError, createHmacIntegrity } from '#platform/index.js';
import { approvalCardLines } from '#surfaces/core/terminal-work/index.js';
import { workSurfaceLabels } from '#surfaces/core/cli/index.js';
import { createWorklineLedgerPorts } from '../support/cli-ledger-ports.js';
import { configPanelPort, configSchemaChoices, configShortcut, configSlash, configTtySlash, type ConfigCommandContext } from '#surfaces/core/config/index.js';
import { configPanelTree } from '#surfaces/core/terminal-panels/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import { themePanelPort } from '#surfaces/core/cli-terminal/index.js';
import { composeCore } from '#composition/core/root/index.js';

// T3 L4 PANELS — `/config`: the window's port over the L2 write path, its policy locks (a read, never a write), the `key=value` shortcut and
// the config-change approval window in the words of a setting.
const NOW = 1_800_000_000_000;
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

async function terminalRoot() {
  composeCore();
  const root = await mkdtemp(join(tmpdir(), 'config-panel-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true }); await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ terminal: { scopeId: 'scope' } }));
  return { root, options: { env: { HOME: root, DECKENT_GLOBAL_HOME: join(root, 'global') }, heal: false } };
}
const FIELDS = [
  { key: 'terminal.theme', value: 'auto', defaultValue: 'auto', source: 'default', descriptionKey: 'x.none', description: 'Colour theme', schema: { type: 'string', enum: ['auto', 'dark', 'light'] },
    binding: { state: 'bound', consumers: ['terminal'] }, apply: 'live', redacted: false },
  { key: 'max_workers', value: 4, defaultValue: 4, source: 'project', descriptionKey: 'x.none', description: 'Workers', schema: { type: 'integer', minimum: 1 },
    binding: { state: 'bound', consumers: ['runtime'] }, apply: 'restart', redacted: false },
  { key: 'language', value: 'en', defaultValue: 'en', source: 'default', descriptionKey: 'x.none', description: 'Language', schema: { type: 'string', enum: ['en', 'tr'] },
    binding: { state: 'bound', consumers: ['cli'] }, apply: 'live', redacted: false },
  { key: 'secrets.token', value: '[REDACTED]', defaultValue: null, source: 'project', descriptionKey: 'x.none', description: 'Token', schema: { type: 'string' },
    binding: { state: 'declared-only', reason: 'secret' }, apply: 'live', redacted: true },
  { key: 'terminal.scopeId', value: 'scope', defaultValue: null, source: 'project', descriptionKey: 'x.none', description: 'Scope', schema: { type: 'string' },
    binding: { state: 'bound', consumers: ['terminal'] }, apply: 'live', redacted: false },
];
function context(permissions: readonly ConfigWritePermission[] | Error | null, seen: { action: string; input: Record<string, unknown> }[], outcome?: ConfigChangeOutcome,
  principal = true): ConfigCommandContext {
  const app = {
    inspect: async () => ({ schemaVersion: 1, digest: null, layer: 'project', fields: FIELDS }),
    explain: async ({ keyPath }: { keyPath: string }) => FIELDS.find(field => field.key === keyPath),
    permissions: async () => { if (permissions instanceof Error) throw permissions; return permissions; },
    submit: async (action: string, input: Record<string, unknown>) => { seen.push({ action, input });
      return outcome ?? { status: 'applied', approvalId: null, result: { keyPath: input['keyPath'], layer: input['layer'], beforeDigest: null, afterDigest: digest('x'), backupPath: null, overridden: false } }; },
  };
  return { configApplication: () => app as never, ...(principal ? { resolveConfigPrincipal: async () => ({ id: 'owner', issuer: 'host', subject: '1000', scopeIds: ['scope'] }) as never } : {}) };
}
const allow = (keyPath: string, layer: 'project' | 'global'): ConfigWritePermission => ({ keyPath, layer, decision: 'allow', ruleId: 'r-allow' });

describe('/config window port', () => {
  it('locks follow the policy read per layer: deny locks with why, approval is a note, secrets are refused; choices come from the schema', async () => {
    const { root, options } = await terminalRoot();
    const permissions: ConfigWritePermission[] = [allow('terminal.theme', 'project'), allow('terminal.theme', 'global'),
      { keyPath: 'max_workers', layer: 'project', decision: 'require-approval', ruleId: 'company-config-approval' }, { keyPath: 'max_workers', layer: 'global', decision: 'deny', ruleId: null },
      { keyPath: 'language', layer: 'project', decision: 'deny', ruleId: null }, { keyPath: 'language', layer: 'global', decision: 'deny', ruleId: null },
      { keyPath: 'secrets.token', layer: 'project', decision: 'refused', ruleId: null }, { keyPath: 'secrets.token', layer: 'global', decision: 'refused', ruleId: null }];
    const view = await configPanelPort(root, context(permissions, []), options, 'tr').inspect();
    const field = (key: string) => view.fields.find(item => item.key === key)!;
    expect(field('terminal.theme')).toMatchObject({ choices: [{ label: 'auto', value: 'auto' }, { label: 'dark', value: 'dark' }, { label: 'light', value: 'light' }], free: false,
      locks: { project: { blocked: null, note: null }, global: { blocked: null, note: null } }, unsettable: false });
    expect(field('max_workers')).toMatchObject({ free: false, unsettable: true, apply: 'yeniden başlatınca', locks: { project: { blocked: null, note: 'onay ister (kural company-config-approval)' } } });
    expect(field('max_workers').locks.global.blocked).toContain('bu katmanda değiştirmenize izin vermiyor');
    expect(field('language').apply).toBe('yeniden aç');
    expect(field('language').locks.project.blocked).toContain('Şirketinizin politikası');
    expect(field('secrets.token')).toMatchObject({ sensitive: true, locks: { project: { blocked: 'Sırlar buradan değil, deckent secret ile değiştirilir.' } } });
    // The tree: a key every layer refuses is a locked row with its reason; one open layer keeps it open and the scope step locks the other.
    const labels = terminalPanelLabels('tr').config;
    const tree = configPanelTree(view, labels, 'max_workers');
    const general = tree.items.find(item => item.id === labels.general)!;
    expect(general.children!.find(item => item.id === 'language')!.blocked?.reason).toContain('Şirketinizin politikası');
    expect(general.children!.find(item => item.id === 'max_workers')!.blocked).toBeUndefined();
    expect(tree.scopes!.find(scope => scope.id === 'global')!.blocked?.reason).toContain('bu katmanda değiştirmenize izin vermiyor');
    expect(tree.scopes!.find(scope => scope.id === 'project')!.label).toContain('onay ister');
  });
  it('shows every key while the image list is still being read, that one closed with why; its choices come with the whole view, and a reader without a first view gets only that', async () => {
    const { root, options } = await terminalRoot(), asked: string[] = [], held = Promise.withResolvers<void>();
    const image = { ...FIELDS[4]!, key: 'execution.docker.imageId', value: 'sha256:a', source: 'project' }, base = context([allow(image.key, 'project')], []);
    const app = { ...(base.configApplication!(root, options) as object), inspect: async () => ({ schemaVersion: 1, digest: null, layer: 'project', fields: [...FIELDS, image] }) };
    const port = configPanelPort(root, { ...base, configApplication: () => app as never }, options, 'tr',
      { list: async source => { asked.push(source); if (source === 'images') await held.promise; return [{ id: source, label: source, value: source }]; } });
    const first: Awaited<ReturnType<typeof port.inspect>>[] = [], reading = port.inspect(view => { first.push(view); });
    const field = (view: (typeof first)[number]) => view.fields.find(item => item.key === image.key)!;
    await vi.waitFor(() => expect(first).toHaveLength(1)); expect(first[0]!.fields).toHaveLength(FIELDS.length + 1);
    expect(field(first[0]!)).toMatchObject({ readOnly: 'Seçenekler okunuyor…', choices: [] }); expect(first[0]!.fields.find(item => item.key === 'terminal.scopeId')!.choices).toHaveLength(1);
    held.resolve(); const whole = await reading;
    expect(field(whole)).toMatchObject({ readOnly: null, choices: [{ value: 'images' }] }); expect(first).toHaveLength(1);
    // Each source is asked once for both views.
    expect(asked.sort()).toEqual(['images', 'scopes']); expect(field(await port.inspect()).choices).toHaveLength(1);
  });
  it('without the principal\'d write route every key is locked read-only; an unreadable policy shows no locks and says why', async () => {
    const { root, options } = await terminalRoot();
    const readOnly = await configPanelPort(root, context(null, [], undefined, false), options, 'en').inspect();
    expect(readOnly.fields.every(field => field.locks.project.blocked && field.locks.global.blocked)).toBe(true);
    expect(readOnly.notes.join('\n')).toContain('read only');
    const unread = await configPanelPort(root, context(Object.assign(new Error('x'), { code: 'POLICY_UNAVAILABLE' }), []), options, 'en').inspect();
    expect(unread.fields.every(field => !field.locks.project.blocked && !field.locks.global.blocked)).toBe(true);
    expect(unread.notes.join('\n')).toContain('POLICY_UNAVAILABLE');
  });
  it('writes only through the L2 port with the chosen layer; a pending approval names its id and writes nothing', async () => {
    const { root, options } = await terminalRoot();
    const seen: { action: string; input: Record<string, unknown> }[] = [];
    const port = configPanelPort(root, context([], seen), options, 'en');
    const applied = await port.write({ action: 'set', keyPath: 'terminal.theme', value: 'dark', layer: 'global' });
    expect(applied.status).toBe('applied'); expect(seen[0]).toMatchObject({ action: 'set', input: { keyPath: 'terminal.theme', value: 'dark', layer: 'global', scopeId: 'scope' } });
    await port.write({ action: 'unset', keyPath: 'max_workers', layer: 'project' });
    expect(seen[1]).toMatchObject({ action: 'unset', input: { keyPath: 'max_workers', layer: 'project' } }); expect(seen[1]!.input).not.toHaveProperty('value');
    for (const locale of ['en', 'tr'] as const) {
      const localized = configPanelPort(root, context([], []), options, locale);
      const language = await localized.write({ action: 'set', keyPath: 'language', value: 'tr', layer: 'project' });
      expect(language.lines).toContain(locale === 'en' ? 'The language applies after reopening the terminal: type /exit, then run deckent again.'
        : 'Dil, terminali yeniden açınca uygulanır: /exit yazın, sonra deckent komutunu yeniden çalıştırın.');
      const restart = await localized.write({ action: 'set', keyPath: 'max_workers', value: 2, layer: 'project' });
      expect(restart.lines).toContain(locale === 'en' ? 'Restart the service with deckent runtime restart.' : 'Servisi deckent runtime restart ile yeniden başlatın.');
    }
    const pending: ConfigChangeOutcome = { status: 'approval-pending', commandId: 'cmd-9', expect: null, keyPath: 'max_workers', layer: 'project',
      approval: { approvalId: 'appr-9', revision: 0, expiresAt: NOW, summary: 'Setting will change: max_workers 4 → 2 (project)' } };
    const held = await configPanelPort(root, context([], [], pending), options, 'en').write({ action: 'set', keyPath: 'max_workers', value: 2, layer: 'project' });
    expect(held).toMatchObject({ status: 'approval-pending', approvalId: 'appr-9' });
    expect(held.lines.join('\n')).toContain('Nothing was written');
    // TH-A L4: the new human picker reuses exactly the global submit path, including pending command custody.
    const appliedThemes: string[] = [], themeSeen: { action: string; input: Record<string, unknown> }[] = [];
    const runtime = { setting: 'auto' as const, capability: 'truecolor' as const, background: () => '#f0ece5', apply: (value: string) => { appliedThemes.push(value); } };
    const theme = themePanelPort(root, context([], themeSeen), options, 'tr', runtime);
    expect((await theme.inspect()).choices).toHaveLength(9);
    expect(theme.palette('light').link.color).toBe('#2E4A68');
    expect(() => theme.palette('not-a-theme')).toThrow(); expect(themeSeen).toEqual([]);
    theme.apply('light'); await theme.write('light');
    expect(appliedThemes).toEqual(['light']);
    expect(themeSeen[0]).toMatchObject({ action: 'set', input: { keyPath: 'terminal.theme', value: 'light', layer: 'global', scopeId: 'scope' } });
    const themeHeld = await themePanelPort(root, context([], [], pending), options, 'en', runtime).write('dark');
    expect(themeHeld.status).toBe('approval-pending'); expect(themeHeld.approvalId).toBe('appr-9');
    expect(themeHeld.lines.join('\n')).toContain('Nothing was written');
  });
  it('an entry is read by the key\'s own schema: the text itself, else its JSON; a value that does not fit says what it takes and is not sent', async () => {
    composeCore();
    expect(parseConfigInput('terminal.theme', 'dark')).toEqual({ ok: true, value: 'dark' });
    expect(parseConfigInput('max_workers', '2')).toEqual({ ok: true, value: 2 });
    expect(parseConfigInput('max_workers', 'two')).toEqual({ ok: false });
    const { root, options } = await terminalRoot();
    const port = configPanelPort(root, context([], []), options, 'tr');
    await port.inspect();
    expect(port.parse('max_workers', 'two')).toEqual({ ok: false, reason: expect.stringContaining('seçin') });
    expect(configSchemaChoices({ type: 'boolean' })).toEqual([true, false]);
    expect(configSchemaChoices({ anyOf: [{ const: 'a' }, { type: 'string' }] })).toEqual(['a']);
  });
});

describe('/config key=value', () => {
  it('sets the project layer through the same write port, typed by the key\'s schema; a value that does not fit writes nothing', async () => {
    expect(configShortcut('terminal.theme=dark')).toEqual({ keyPath: 'terminal.theme', text: 'dark' });
    expect(configShortcut('set terminal.theme dark')).toBeNull();
    const { root, options } = await terminalRoot();
    const seen: { action: string; input: Record<string, unknown> }[] = [];
    const lines = await configSlash(root, 'max_workers=2', context([], seen), options, 'en', 80);
    expect(seen).toEqual([{ action: 'set', input: expect.objectContaining({ keyPath: 'max_workers', value: 2, layer: 'project' }) }]);
    expect(lines.join('\n')).toContain('max_workers');
    const refused = await configSlash(root, 'max_workers=two', context([], seen), options, 'tr', 80);
    expect(refused).toEqual(['max_workers bu değeri almıyor; hiçbir şey yazılmadı. Neler aldığını /config max_workers gösterir.']);
    expect(seen).toHaveLength(1);
    expect(await configSlash(root, 'max_workers=2', context([], seen, undefined, false), options, 'en', 80)).toEqual([expect.stringContaining('read only')]);
    expect(seen).toHaveLength(1);
  });
});

describe('CS-1 typed entry boundary', () => {
  it('TTY fallback ignores every typed config argument; line-mode writes keep the governed path', async () => {
    const { root, options } = await terminalRoot(); const seen: { action: string; input: Record<string, unknown> }[] = [];
    for (const args of ['max_workers=2', 'set max_workers 2', 'unset max_workers']) {
      await configTtySlash(root, args, context([], seen), { ...options, env: { ...options.env, TERM: 'dumb' } }, 'en', 80);
      expect(seen).toEqual([]);
    }
    await configSlash(root, 'max_workers=2', context([], seen), options, 'en', 80); expect(seen).toHaveLength(1);
  });
  it('new host input preserves the selected list, previews a validated value, and rejects URL/credential input', async () => {
    const { root, options } = await terminalRoot();
    const ctx = context([], []), inspect = ctx.configApplication!(root, options).inspect;
    const application = ctx.configApplication!(root, options);
    application.inspect = async () => ({ ...await inspect({}), fields: [{ ...FIELDS[0]!, key: 'terminal.fetch.allowedHosts', value: ['github.com'], schema: { type: 'array' } },
      { ...FIELDS[0]!, key: 'toolchains.currency.registryEndpoint', value: 'https://registry.npmjs.org', schema: { type: 'string' } }] });
    ctx.configApplication = () => application;
    const port = configPanelPort(root, ctx, options, 'en'); await port.inspect();
    expect(port.parse('terminal.fetch.allowedHosts', 'EXAMPLE.COM')).toEqual({ ok: true, value: ['github.com', 'example.com'] });
    expect(port.parse('terminal.fetch.allowedHosts', 'https://example.com').ok).toBe(false);
    expect(port.parse('toolchains.currency.registryEndpoint', 'https://user:secret@example.com').ok).toBe(false);
    expect(port.parse('toolchains.currency.registryEndpoint', 'https://registry.example.com')).toEqual({ ok: true, value: 'https://registry.example.com' });
    expect(port.parse('projectName', 'hand typed').ok).toBe(false);
  });
});

describe('ConfigApplication.permissions', () => {
  it('reads every key through one batched policy read when the port can, else per key with a denial as `deny`; secrets never reach the policy', async () => {
    const asked: string[][] = [];
    const documents = { snapshot: async () => { throw new Error('unused'); }, publish: async () => { throw new Error('unused'); } };
    const batched = new ConfigApplication(documents as never, { authorize: async () => 'r', audit: async () => undefined, approvals: {
      evaluate: async () => { throw new Error('per-key read used'); }, admit: async () => { throw new Error('unused'); },
      evaluateMany: async inputs => { asked.push(inputs.map(input => `${input.layer}:${input.keyPath}`)); return inputs.map(input => ({ decision: input.keyPath === 'language' ? 'deny' as const : 'allow' as const, ruleId: 'r' })); } } });
    const principal = { id: 'owner', issuer: 'host', subject: '1000', scopeIds: ['scope'] } as never;
    expect(await batched.permissions({ principal, scopeId: 'scope', keys: ['language', 'secrets.token'], layers: ['project', 'global'] })).toEqual([
      { keyPath: 'language', layer: 'project', decision: 'deny', ruleId: 'r' }, { keyPath: 'language', layer: 'global', decision: 'deny', ruleId: 'r' },
      { keyPath: 'secrets.token', layer: 'project', decision: 'refused', ruleId: null }, { keyPath: 'secrets.token', layer: 'global', decision: 'refused', ruleId: null }]);
    expect(asked).toEqual([['project:language', 'global:language']]);
    const single = new ConfigApplication(documents as never, { authorize: async () => 'r', audit: async () => undefined, approvals: {
      evaluate: async input => { if (input.layer === 'global') throw new CodedError('POLICY_DENIED'); return { decision: 'require-approval', revision: 'r', ruleId: 'rule-1' }; },
      admit: async () => { throw new Error('unused'); } } });
    expect(await single.permissions({ principal, scopeId: 'scope', keys: ['max_workers'], layers: ['project', 'global'] })).toEqual([
      { keyPath: 'max_workers', layer: 'project', decision: 'require-approval', ruleId: 'rule-1' }, { keyPath: 'max_workers', layer: 'global', decision: 'deny', ruleId: null }]);
    const none = new ConfigApplication(documents as never, { authorize: async () => 'r', audit: async () => undefined });
    expect(await none.permissions({ principal, scopeId: 'scope', keys: ['max_workers'], layers: ['project'] })).toBeNull();
  });
});

describe('config-change approval window in the words of a setting', () => {
  const integrity = createHmacIntegrity('key', randomBytes(32));
  const record = (summary: string) => sealApproval({ request: approvalRequestSchema.parse({ schemaVersion: 3, approvalId: '7a48a7f0-164d-4a2f-9353-3c3079009bec', scopeId: 'scope',
    subject: { kind: 'config-change', commandId: 'cmd-1', action: 'set', layer: 'project', keyPath: 'terminal.theme', before: '"auto"', after: '"dark"',
      expectDigest: digest('layer'), valueDigest: digest('dark'), ruleId: 'company-config-approval' },
    requester: { id: 'owner', issuer: 'host', subject: '1000' }, actionDigest: digest('action'), policyRevision: 'p1', summary, createdAt: NOW - 10_000, expiresAt: NOW + 590_000,
    facts: configChangeApprovalFacts(null, 'scope') }), revision: 0, status: 'pending', decision: null }, integrity);
  for (const [locale, summary, scope, why, undo] of [
    ['en', 'Setting will change: terminal.theme auto → dark (project)', 'Scope: only this setting: terminal.theme · project layer · this one change',
      "Why asked: Your company's rule company-config-approval asks for approval before this setting changes", 'Undo: Yes — the previous value is kept'],
    ['tr', 'ayar değişecek: terminal.theme auto → dark (proje)', 'Kapsam: yalnız bu ayar: terminal.theme · proje katmanı · yalnız bu değişiklik',
      'Neden soruluyor: Şirketinizin company-config-approval kuralı bu ayar değişmeden önce onay istiyor', 'Geri alınabilir mi: Evet — önceki değer saklı'],
  ] as const) {
    it(`${locale}: scope, why and undo name the setting, its layer and the company rule — never a tool call's words`, async () => {
      const ports = createWorklineLedgerPorts({ root: '/p', scopeId: 'scope', options: {}, locale, inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never,
        listApprovals: async () => [record(summary)], decideApproval: async () => ({}) })!;
      const [item] = (await ports.listApprovalPage!(null)).items;
      expect(item!.config).toEqual({ action: 'set', layer: 'project', keyPath: 'terminal.theme', ruleId: 'company-config-approval' });
      const lines = approvalCardLines(item!, workSurfaceLabels(locale), '', null, { project: '/home/u/acme', mode: 'standart' }, NOW).map(line => line.replace(/\s+/gu, ' ').trim());
      expect(lines).toContain(scope); expect(lines).toContain(why); expect(lines).toContain(undo);
      expect(lines.join('\n')).not.toMatch(/yalnız bu çağrı|only this call|araç bildirmedi|tool did not say/u);
    });
  }
});
