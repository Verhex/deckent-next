import { mkdtemp, mkdir, symlink, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configCommand, configSlash, renderConfigInspection, renderConfigExplanation } from '#surfaces/core/config/index.js';
import { ConfigApplication, restartConfigDigest } from '#engine/index.js';
import { createConfigFileDocuments, registerProviderConfig } from '#adapters/index.js';
import { createConfiguredConfigApplication } from '#composition/core/config/index.js';
import { clearConfigCache, globalStateRoot, type ConfigLoadOptions, loadConfig } from '#platform/index.js';
import { homeEnv } from '../support/host-platform.js';
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const field = { key: 'max_workers', value: 2, defaultValue: 'auto', descriptionKey: 'config.field.max_workers', description: 'Workers', schema: { type: 'number' }, source: 'project', binding: { state: 'bound', consumers: ['src/composition/core/runs'] }, apply: 'restart', redacted: false } as const;
const snapshot = { schemaVersion: 1 as const, digest: 'digest', layer: 'project' as const, fields: [field] };
function fixture() {
  const output: string[] = [], inspect = vi.fn(async () => snapshot), explain = vi.fn(async () => field), validate = vi.fn(async () => ({ valid: true as const }));
  const set = vi.fn<(input: Record<string, unknown>) => Promise<Record<string, unknown>>>(async () => ({ keyPath: 'max_workers', layer: 'project', beforeDigest: 'old', afterDigest: 'new', backupPath: 'backup', overridden: true }));
  // T3 L2: the CLI writes through the approval-aware submit; an allowed write is the same set (this stub records what reached it).
  const submit = vi.fn(async (_action: string, input: Record<string, unknown>) => ({ status: 'applied' as const, result: await set(input), approvalId: null }));
  return { output, inspect, explain, set, ctx: { root: '/tmp/config-surface', env: {}, stdout: { write: (s: string) => { output.push(s); } },
    resolveConfigPrincipal: async () => ({ id: 'p', issuer: 'local', subject: 'p', assurance: 'os-user', scopeIds: ['scope-a'] }), configApplication: () => ({ inspect, explain, validate, set, unset: set, submit }) } };
}
describe('registry-driven config surface', () => {
  it('renders readable grouped columns at 80 cells with translated binding/source/apply', () => {
    const en = renderConfigInspection(snapshot, 'en', 80), tr = renderConfigInspection(snapshot, 'tr', 80);
    expect(en).toContain('max_workers'); expect(en).toContain('project'); expect(en).toContain('bound'); expect(en).toContain('restart');
    expect(tr).toContain('proje'); expect(tr).toContain('bağlı'); expect(tr).toContain('yeniden');
    expect(en.split('\n').every(line => Array.from(line).length <= 80)).toBe(true);
  });
  it('bare config dispatches inspect and json is opt-in', async () => {
    const f = fixture(); await configCommand(['config'], f.ctx); expect(f.inspect).toHaveBeenCalled(); expect(f.output.join('')).toContain('max_workers');
    f.output.length = 0; await configCommand(['config', '--json'], f.ctx); expect(JSON.parse(f.output.join(''))).toEqual(snapshot);
  });
  it('explain and validate share application operations', async () => {
    const f = fixture(); await configCommand(['config', 'explain', 'max_workers', '--json'], f.ctx); expect(f.explain).toHaveBeenCalledWith({ keyPath: 'max_workers' });
    expect(JSON.parse(f.output.join('')).schema).toEqual(field.schema);
    f.output.length = 0; await configCommand(['config', 'validate'], f.ctx); expect(f.output.join('')).toMatch(/valid/i);
  });
  it('set sends JSON, explicit target, digest, principal and scope then warns about env override', async () => {
    const f = fixture(); await configCommand(['config', 'set', 'max_workers', '2', '--global', '--expect', 'digest', '--scope', 'scope-a', '--command-id', 'command-a'], f.ctx);
    expect(f.set.mock.calls[0]?.[0]).toMatchObject({ keyPath: 'max_workers', value: 2, layer: 'global', expect: 'digest', scopeId: 'scope-a', commandId: 'command-a' });
    expect(f.set.mock.calls[0]?.[0].principal).toBeDefined(); expect(f.output.join('')).toMatch(/overrid/i);
  });
  it('turning the delivery permit on says which task kinds it reaches; other keys and a permit left off do not', async () => {
    const coverage = { target: false, coding: ['claude-coding'], kinds: [{ kind: 'small', classId: 'small', state: 'covered' as const }, { kind: 'coding', classId: 'feature', state: 'outside' as const }, { kind: 'erp', classId: null, state: 'unbound' as const }, { kind: 'claude-coding', classId: null, state: 'unbound' as const }] };
    const inspectPermitCoverage = vi.fn<() => Promise<typeof coverage | null>>(async () => coverage), f = fixture(), ctx = { ...f.ctx, inspectPermitCoverage, stdin: { isTTY: true } as never, stdout: { ...f.ctx.stdout, isTTY: true } as never };
    const set = async (key: string, value: string, lang = 'en') => { f.output.length = 0; await configCommand(['config', 'set', key, value, '--scope', 'scope-a', '--lang', lang], ctx); return f.output.join(''); };
    const on = await set('execution.adoption.workPermit.enabled', 'true'); expect(on).toContain('claude-coding'); expect(on).toContain('deckent coding template --kind claude-coding --work-class feature'); expect(on).toContain('coding (feature)');
    expect(await set('execution.adoption', '{}', 'tr')).toContain('kayıtlı iş sınıfı yok');
    inspectPermitCoverage.mockResolvedValue(null); expect(await set('execution.adoption.workPermit.enabled', 'false')).not.toContain('claude-coding');
    inspectPermitCoverage.mockClear(); await set('max_workers', '2'); expect(inspectPermitCoverage).not.toHaveBeenCalled();
  });
  it('SA1: turning scorecards on without the signing key names the key and the exact command, from the CLI and the terminal; off, a ready key and other keys say nothing', async () => {
    const inspectCatalogAggregator = vi.fn(async () => ({ principal: { issuer: 'host/catalog-aggregator', subject: 'uid:1' }, ready: false })), f = fixture(),
      ctx = { ...f.ctx, inspectCatalogAggregator, stdin: { isTTY: true } as never, stdout: { ...f.ctx.stdout, isTTY: true } as never };
    const set = async (key: string, value: string) => { f.output.length = 0; await configCommand(['config', 'set', key, value, '--scope', 'team west', '--lang', 'en'], ctx); return f.output.join(''); };
    const command = "deckent agents enrol-signer --scope 'team west' --principal host/catalog-aggregator:uid:1 --label aggregator";
    for (const [key, value] of [['catalogEvolution.mode', '"shadow"'], ['catalogEvolution', '{"mode":"on"}']] as const) expect(await set(key, value)).toContain(command);
    registerProviderConfig(); const root = await mkdtemp(join(tmpdir(), 'scorecard-')); roots.push(root);
    await mkdir(join(root, '.deckent')); await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ terminal: { scopeId: 'team west' } }));
    expect((await configSlash(root, 'set catalogEvolution.mode "shadow"', ctx as never, { env: homeEnv(root) }, 'en', 80)).join('\n')).toContain(command);
    inspectCatalogAggregator.mockRejectedValueOnce(new Error('held')); expect(await set('catalogEvolution.mode', '"shadow"')).toContain('could not be read');
    inspectCatalogAggregator.mockResolvedValueOnce({ principal: { issuer: 'host/catalog-aggregator', subject: 'uid:1' }, ready: true }); expect(await set('catalogEvolution.mode', '"shadow"')).not.toContain('enrol-signer');
    inspectCatalogAggregator.mockClear(); await set('catalogEvolution.mode', '"off"'); await set('max_workers', '2'); expect(inspectCatalogAggregator).not.toHaveBeenCalled();
  });
  it.skipIf(process.platform === 'win32')('allow-target reads installation records through the selected global directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'target-')), alias = join(root, 'alias'), global = join(root, 'global');
    roots.push(root);
    await mkdir(global);
    await symlink(global, alias);
    const allowAdoptionTarget = vi.fn<(root: string, options: ConfigLoadOptions) => Promise<{ status: 'missing' }>>(async () => ({ status: 'missing' }));
    await configCommand(['config', 'allow-target', 'refs/heads/review', '--scope', 's'], { root, env: { DECKENT_GLOBAL_HOME: alias },
      stdin: { isTTY: true } as never, stdout: { isTTY: true, write() {} } as never, allowAdoptionTarget });
    expect(allowAdoptionTarget.mock.calls[0]).toMatchObject([root, { env: { DECKENT_GLOBAL_HOME: alias } },
      'refs/heads/review', 's', expect.any(Function), undefined]);
    expect(globalStateRoot(allowAdoptionTarget.mock.calls[0]![1].env)).toBe(global);
  });
  it('refuses invalid JSON before calling write and rejects unsupported arguments', async () => {
    for (const [isTTY, env] of [[false, {}], [true, { CLAUDECODE: '1' }]] as const) {
      const allowAdoptionTarget = vi.fn();
      await expect(configCommand(['config', 'allow-target', 'refs/heads/review'], { env, stdin: { isTTY } as never,
        stdout: { isTTY, write() {} } as never, allowAdoptionTarget })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      expect(allowAdoptionTarget).not.toHaveBeenCalled();
    }
    const f = fixture(); await expect(configCommand(['config', 'set', 'max_workers', '{', '--scope', 's'], f.ctx)).rejects.toBeDefined(); expect(f.set).not.toHaveBeenCalled();
    // C-SETUP (owner 2026-10-19): bare `explain` lists the keys instead of a usage error; it reads, never writes.
    f.output.length = 0; await configCommand(['config', 'explain'], f.ctx); expect(f.output.join('')).toContain('max_workers'); expect(f.set).not.toHaveBeenCalled();
    await expect(configCommand(['config', '--expect', 'd'], f.ctx)).rejects.toBeDefined();
  });
  it('terminal reads the same inspect and refuses malformed or unrouted write syntax (T3 L2: the write route needs the principal port)', async () => {
    const f = fixture(); const lines = await configSlash('/tmp/project', '', f.ctx, {}, 'en', 80); expect(lines.join('\n')).toContain('max_workers');
    for (const args of ['set max_workers', 'set max_workers {', 'unset', 'unset max_workers extra']) expect((await configSlash('/tmp/project', args, f.ctx, {}, 'en', 80)).join('\n')).toContain('/config set');
    expect((await configSlash('/tmp/project', 'set max_workers 2', { ...f.ctx, resolveConfigPrincipal: undefined } as never, {}, 'en', 80)).join('\n')).toContain('read only');
    expect(f.set).not.toHaveBeenCalled();
  });
  it('redacts secret-like values even when a caller supplies unmasked data', () => {
    const s = { ...snapshot, fields: [{ ...field, key: 'terminal.chat.apiKey', value: 'CANARY_SECRET_VALUE', redacted: true }] };
    expect(renderConfigInspection(s, 'en', 80)).not.toContain('CANARY_SECRET_VALUE');
  });
});

it('human configuration values cannot inject terminal control sequences', () => {
  const view = { ...snapshot, fields: [{ ...field, value: 'safe\u001b[2Jvalue\u0007' }] };
  const rendered = renderConfigInspection(view, 'en', 80);
  expect(rendered).not.toContain('\u001b'); expect(rendered).not.toContain('\u0007');
  expect(rendered).toContain('safe'); expect(rendered).toContain('value');
});

it('unset removes the authored key and reports the remaining effective value and source in EN/TR', async () => {
  const root = await mkdtemp(join(tmpdir(), 'config-unset-surface-')); roots.push(root);
  const global = join(root, 'global'), path = join(root, '.deckent/config.json');
  await mkdir(join(root, '.deckent')); await mkdir(global);
  const env = { DECKENT_GLOBAL_HOME: global, TERM: 'xterm' }, keyPath = 'models.headless.paidExtraUsage';
  const authority = {
    authorize: async () => 'test-policy', audit: async () => {}, witness: async () => {},
  };
  const output: string[] = [], ctx = { root, env, stdin: { isTTY: true }, stdout: { isTTY: true, write: (s: string) => { output.push(s); } },
    configApplication: (at: string, options: ConfigLoadOptions) => new ConfigApplication(createConfigFileDocuments(at, options), authority),
    resolveConfigPrincipal: fixture().ctx.resolveConfigPrincipal };
  for (const locale of ['en', 'tr'] as const) {
    await writeFile(path, JSON.stringify({ models: { headless: { paidExtraUsage: 'stop-at-limit' } } })); clearConfigCache();
    output.length = 0;
    await configCommand(['config', 'unset', keyPath, '--scope', 'scope-a', '--lang', locale], ctx);
    expect(JSON.parse(await readFile(path, 'utf8')).models?.headless?.paidExtraUsage).toBeUndefined();
    expect(output.join('')).toContain(locale === 'en'
      ? `Removed ${keyPath} from project. Effective value: continue (source: default). Apply: live.`
      : `${keyPath}, proje katmanından kaldırıldı. Geçerli değer: continue (kaynak: varsayılan). Uygulama: anında.`);
    expect(output.join('')).not.toMatch(/Saved|kaydedildi/u);
  }
  // A project removal reveals the global override; a global removal still leaves a project override in force.
  await writeFile(join(global, 'config.json'), JSON.stringify({ language: 'tr' }));
  await writeFile(path, JSON.stringify({ language: 'en' })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'unset', 'language', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Effective value: tr (source: global)');
  expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty('language');
  await writeFile(path, JSON.stringify({ language: 'en' })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'unset', 'language', '--global', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Removed language from global. Effective value: en (source: project)');
  expect(JSON.parse(await readFile(join(global, 'config.json'), 'utf8'))).not.toHaveProperty('language');
  output.length = 0;
  await configCommand(['config', 'unset', 'language', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Effective value: not defined (source: default)');
  await writeFile(path, JSON.stringify({ language: 'en' })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'unset', 'language', '--scope', 'scope-a', '--lang', 'en'], { ...ctx, env: { ...env, DECKENT_LANGUAGE: 'tr' } });
  expect(output.join('')).toContain('Effective value: tr (source: env)');
  // An explicit installation refusal survives a project write. The notice identifies the layer in force.
  const follow = 'models.headless.autoActivateFamilyUpdates';
  await writeFile(join(global, 'config.json'), JSON.stringify({ models: { headless: { autoActivateFamilyUpdates: false } } }));
  clearConfigCache(); output.length = 0;
  await configCommand(['config', 'set', follow, 'true', '--scope', 'scope-a', '--lang', 'tr'], ctx);
  expect(output.join('')).toContain('Bu kurulumda');
  expect(JSON.parse(await readFile(path, 'utf8')).models.headless.autoActivateFamilyUpdates).toBe(true);
  output.length = 0;
  await configCommand(['config', 'explain', follow, '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Source: global');
  expect(output.join('')).toContain('disabled for this installation');
  // K3: the floored marker list shows unindexed; an index a person reads is the written layer's index they edit; a project never overrides it.
  await writeFile(join(global, 'config.json'), JSON.stringify({ cli: { agentEnvironment: ['AI_AGENT'] } }));
  await writeFile(path, JSON.stringify({ cli: { agentEnvironment: ['MY_AGENT'] } })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'get', 'cli.agentEnvironment', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('AI_AGENT, MY_AGENT'); expect(output.join('')).not.toContain('cli.agentEnvironment.1');
  output.length = 0; await configCommand(['config', 'get', 'cli.agentEnvironment.0', '--lang', 'en'], ctx); expect(output.join('')).toContain('MY_AGENT');
  output.length = 0; await configCommand(['config', 'set', 'cli.agentEnvironment', '["AI_AGENT"]', '--global', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(output.join('')).not.toMatch(/overridden/u);
  output.length = 0; await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(JSON.parse(await readFile(path, 'utf8')).cli.agentEnvironment).toEqual([]);
  output.length = 0; await configCommand(['config', 'explain', 'cli.agentEnvironment', '--lang', 'en'], ctx); expect(output.join('')).toContain('Source: global');
  // K3: an index is the written layer's own element on every surface: absent is "not defined" (never a default), masked element by element.
  output.length = 0; await configCommand(['config', 'get', 'cli.agentEnvironment.0', '--lang', 'en'], ctx); expect(output.join('').trim()).toBe('not defined');
  await writeFile(join(global, 'config.json'), JSON.stringify({ cli: { agentEnvironment: [] } })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'get', 'cli.agentEnvironment.0', '--global', '--lang', 'en'], ctx); expect(output.join('').trim()).toBe('not defined');
  await writeFile(join(global, 'config.json'), JSON.stringify({ cli: { agentEnvironment: ['AI_AGENT'] } }));
  await writeFile(path, JSON.stringify({ cli: { agentEnvironment: ['MY_AGENT', 'AKIAABCDEFGHIJKLMNOP'] } })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'explain', 'cli.agentEnvironment.0', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Value: MY_AGENT'); expect(output.join('')).toContain('Source: project');
  output.length = 0; await configCommand(['config', 'get', 'cli.agentEnvironment.0', '--lang', 'en'], ctx); expect(output.join('').trim()).toBe('MY_AGENT');
  output.length = 0; await configCommand(['config', 'get', 'cli.agentEnvironment.1', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('[REDACTED]'); expect(output.join('')).not.toContain('AKIAABCDEFGHIJKLMNOP');
  output.length = 0; await configCommand(['config', '--lang', 'en'], ctx); expect(output.join('')).not.toContain('cli.agentEnvironment.0');
  // K3: an index unset reports the layer that was written; an element absent there is "not defined" in that layer, never a default source.
  await writeFile(join(global, 'config.json'), JSON.stringify({ cli: { agentEnvironment: ['AI_AGENT', 'B_AGENT'] } }));
  await writeFile(path, JSON.stringify({ cli: { agentEnvironment: ['P_AGENT'] } })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--global', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Removed cli.agentEnvironment.0 from global. Value in this layer: B_AGENT. Apply:');
  expect((await ctx.configApplication(root, { env }).inspect({ keyPath: 'cli.agentEnvironment.0', layer: 'global' })).fields[0]).toMatchObject({ value: 'B_AGENT', source: 'global' });
  output.length = 0; await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--scope', 'scope-a', '--lang', 'tr'], ctx);
  expect(output.join('')).toContain('cli.agentEnvironment.0, proje katmanından kaldırıldı. Bu katmandaki değer: tanımlı değil. Uygulama:');
  output.length = 0; await configCommand(['config', 'explain', 'cli.agentEnvironment.0', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Source: project'); expect(output.join('')).not.toContain('Source: default');
  // A reader that returns the replaced bytes' digest but no row for the index proves neither way: the notice claims nothing, and never borrows a
  // value from another view.
  await writeFile(path, JSON.stringify({ cli: { agentEnvironment: ['P_AGENT'] } })); clearConfigCache(); output.length = 0;
  const rowless = { ...ctx, configApplication: (at: string, options: ConfigLoadOptions) => { const app = ctx.configApplication(at, options), inspect = app.inspect.bind(app);
    return Object.assign(app, { inspect: async (input: Parameters<typeof inspect>[0]) => ({ ...await inspect(input), fields: [] }) }); } };
  await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--scope', 'scope-a', '--lang', 'en'], rowless);
  expect(output.join('')).toContain('Unset of cli.agentEnvironment.0 written to project; whether a list entry was removed is not confirmed. Value in this layer now: -. Apply:');
  // Another writer compacts the layer between the read and the write lock: the read no longer describes the replaced bytes, so no removal is claimed.
  await writeFile(path, JSON.stringify({ cli: { agentEnvironment: ['P_AGENT'] } })); clearConfigCache(); output.length = 0; let raced = false;
  const racing = { ...ctx, configApplication: (at: string, options: ConfigLoadOptions) => { const app = ctx.configApplication(at, options), inspect = app.inspect.bind(app);
    return Object.assign(app, { inspect: async (input: Parameters<typeof inspect>[0]) => { const read = await inspect(input); if (!raced) { raced = true; await writeFile(path, '{}'); clearConfigCache(); } return read; } }); } };
  await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--scope', 'scope-a', '--lang', 'tr'], racing);
  expect(output.join('')).toContain('cli.agentEnvironment.0 kaldırma işlemi proje katmanına yazıldı; bir liste öğesinin kaldırıldığı doğrulanmadı. Bu katmandaki değer şimdi: tanımlı değil. Uygulama:');
  // A layer without the list (a hand-written file, so its bytes still change on the rewrite) removes nothing, and the notice says so in EN/TR;
  // an existing JSON `null` element is a real entry that goes.
  await writeFile(path, JSON.stringify({})); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('No list entry removed: cli.agentEnvironment.0 was not in project; the setting stays unchanged. Backup:');
  await writeFile(path, JSON.stringify({})); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--scope', 'scope-a', '--lang', 'tr'], ctx);
  expect(output.join('')).toContain('Liste öğesi kaldırılmadı: cli.agentEnvironment.0 proje katmanında yoktu; ayar değişmeden kalır. Yedek:');
  // The file is now in the writer's own form, so the unset writes the same bytes: equal digests alone do not stand in for the missing row.
  clearConfigCache(); output.length = 0; await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--scope', 'scope-a', '--lang', 'en'], rowless);
  expect(output.join('')).toContain('Unset of cli.agentEnvironment.0 written to project; whether a list entry was removed is not confirmed. Value in this layer now: -. Apply:');
  await writeFile(join(global, 'config.json'), JSON.stringify({ cli: { agentEnvironment: [null] } }));
  await writeFile(path, JSON.stringify({ cli: { agentEnvironment: [] } })); clearConfigCache(); output.length = 0;
  await configCommand(['config', 'unset', 'cli.agentEnvironment.0', '--global', '--scope', 'scope-a', '--lang', 'en'], ctx);
  expect(output.join('')).toContain('Removed cli.agentEnvironment.0 from global. Value in this layer: not defined. Apply:');
});

it('explain uses the requested locale and the nested key’s own catalog description', async () => {
  expect(renderConfigExplanation(field, 'tr', 80)).toContain('kurulum tavanı');
  const f = fixture(), app = createConfiguredConfigApplication(f.ctx.root, { env: HOME_ENV });
  const view = await app.explain({ keyPath: 'models.headless.paidExtraUsage' });
  expect(view.descriptionKey).toBe('config.field.models.headless.paidExtraUsage');
  for (const locale of ['en', 'tr'] as const) {
    const text = renderConfigExplanation(view, locale, 80);
    expect(text).not.toMatch(/retirement|emeklilik/u);
    expect(text).toContain('stop-at-limit'); expect(text).toContain('continue'); expect(text).toContain('config unset');
    expect(text).toContain(locale === 'en' ? 'keeps the key in the file' : 'anahtarı dosyada tutar');
  }
  // K3: the marker list's per-layer limit is in that field's own description, not in its sibling `cli` fields'.
  const [markers, sibling] = await app.explainMany({ keys: ['cli.agentEnvironment', 'cli.graphInputMaxBytes'] }), flat = (text: string) => text.replace(/\s+/gu, ' ');
  for (const locale of ['en', 'tr'] as const) {
    expect(flat(renderConfigExplanation(markers!, locale))).toContain(locale === 'en' ? 'Each layer lists at most 64 names' : 'Her katman en çok 64 ad listeler');
    expect(flat(renderConfigExplanation(markers!, locale))).toContain(locale === 'en' ? 'cannot remove the installation' : 'kurulumun listesini');
    expect(flat(renderConfigExplanation(sibling!, locale))).not.toMatch(/64 names|64 ad/u);
  }
});
it('human explain preserves schema literal alternatives as allowed values', () => {
  const union = { ...field, schema: { anyOf: [{ type: 'string', const: 'none' }, { type: 'string', const: 'bearer' }] } };
  expect(renderConfigExplanation(union, 'en', 80)).toContain('string; none | string; bearer');
});

it('compatible config get --json keeps structured migration warnings on stderr and preserves authored bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'config-get-warning-'));
  try {
    const path = join(root, '.deckent/config.json'), bytes = JSON.stringify({ schema_version: 3, mode: 'balanced' });
    await mkdir(join(root, '.deckent')); await writeFile(path, bytes);
    const stdout: string[] = [], stderr: string[] = [];
    await configCommand(['config', 'get', '--json'], { root, env: { DECKENT_GLOBAL_HOME: join(root, 'global') },
      stdout: { write: value => { stdout.push(value); } }, stderr: { write: value => { stderr.push(value); } } });
    expect(JSON.parse(stdout.join('')).schema_version).toBe(4);
    expect(stderr.join('').trim().split('\n').map(value => JSON.parse(value))).toContainEqual(expect.objectContaining({ code: 'CONFIG_FIELD_RETIRED', path: 'mode' }));
    expect(await readFile(path, 'utf8')).toBe(bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('CLI absent fence reaches set/unset as null and global explain reads the selected field', async () => {
  const f = fixture();
  for (const action of ['set', 'unset']) {
    await configCommand(['config', action, 'max_workers', ...(action === 'set' ? ['2'] : []), '--expect', 'absent', '--global', '--scope', 'scope-a'], f.ctx);
    expect(f.set.mock.calls.at(-1)?.[0]).toMatchObject({ expect: null, layer: 'global' });
  }
  await configCommand(['config', 'explain', 'max_workers', '--global'], f.ctx);
  expect(f.inspect).toHaveBeenCalledWith({ keyPath: 'max_workers', layer: 'global' });
});

const HOME_ENV = homeEnv(join(tmpdir(), 'config-surface-home'));
describe('restart-apply change against the running service (K6/#16)', () => {
  const set = async (describeRuntimeService: unknown, language = ['--lang', 'en']) => {
    const f = fixture(); await configCommand(['config', 'set', 'max_workers', '2', '--scope', 'scope-a', ...language], { ...f.ctx, env: HOME_ENV, describeRuntimeService } as never); return f.output.join('');
  };
  it('says restart is required when the service started with other restart-apply values, and names the command', async () => {
    const text = await set(async () => ({ configDigest: '0'.repeat(64) }));
    expect(text).toContain('Restart required'); expect(text).toContain('deckent runtime restart');
    expect(await set(async () => ({ configDigest: '0'.repeat(64) }), ['--lang', 'tr'])).toContain('Yeniden başlatma gerekli');
  });
  it('reports the value as already in use when the digests match, never stale', async () => {
    const digest = restartConfigDigest(await loadConfig('/tmp/config-surface', { env: HOME_ENV, heal: false, force: true }) as never);
    expect(await set(async () => ({ configDigest: digest }))).toContain('already uses this configuration');
  });
  it('is soft: no service answering, or one without a fingerprint, never fails the saved write and never claims stale', async () => {
    const stopped = await set(async () => { throw Object.assign(new Error('x'), { code: 'LOCAL_RUNTIME_UNAVAILABLE' }); });
    expect(stopped).toContain('No service is running'); expect(stopped).not.toContain('Restart required');
    const older = await set(async () => ({}));
    expect(older).toContain('could not be determined'); expect(older).not.toContain('Restart required');
  });
  it('a live field never asks for a restart: the digest ignores language but follows a restart-apply section', () => {
    const base = { language: 'en', service: { maxConnections: 4 }, secretPaths: [] };
    expect(restartConfigDigest({ ...base, language: 'tr' })).toBe(restartConfigDigest(base));
    expect(restartConfigDigest({ ...base, service: { maxConnections: 5 } })).not.toBe(restartConfigDigest(base));
    // The Docker resource ceiling (`execution.docker`) is a restart-apply section: raising it asks for a restart like any other.
    const docker = (memoryBytes: number) => ({ ...base, execution: { docker: { memoryBytes, cpus: 1, pids: 128 } } });
    expect(restartConfigDigest(docker(8_589_934_592))).not.toBe(restartConfigDigest(docker(1_073_741_824)));
    // FIX9: /model's own default (read from the layer files each turn) and the terminal's presentation never make a running service stale.
    registerProviderConfig(); // the `terminal` section is registered by the composed entry
    const terminal = (extra: object) => ({ ...base, terminal: { scopeId: 's', ...extra } });
    expect(restartConfigDigest(terminal({ defaultModel: { providerId: 'p', providerVersion: 1, modelId: 'm', modelVersion: 1 }, theme: 'dark' }))).toBe(restartConfigDigest(terminal({})));
    expect(restartConfigDigest(terminal({ scopeId: 'other' }))).not.toBe(restartConfigDigest(terminal({})));
  });
});

it('global summary excludes project overrides and get renders the declared shell default with its source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'config-f1-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true }); const global = join(root, 'global'); await mkdir(global);
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ max_workers: 2 }));
  await writeFile(join(global, 'config.json'), JSON.stringify({ max_workers: 3 }));
  const env = { DECKENT_GLOBAL_HOME: global }, output: string[] = [];
  registerProviderConfig();
  const ctx = { root, env, locale: 'en' as const, stdout: { write: (s: string) => { output.push(s); } },
    configApplication: (at: string, options: ConfigLoadOptions) => createConfiguredConfigApplication(at, options) };
  await configCommand(['config', '--global', '--json'], ctx);
  const view = JSON.parse(output.join('')); expect(view.layer).toBe('global');
  expect(view.fields.find((item: { key: string }) => item.key === 'max_workers')).toMatchObject({ value: 3, source: 'global' });
  output.length = 0; await configCommand(['config', 'explain', 'max_workers', '--global', '--json'], ctx);
  expect(JSON.parse(output.join(''))).toMatchObject({ value: 3, source: 'global' });
  output.length = 0; await configCommand(['config', 'get', 'terminal.shell.realm'], ctx);
  expect(output.join('')).toContain('prefer-sandbox'); expect(output.join('')).toContain('source: default');
  output.length = 0; await configCommand(['config', 'get', 'terminal.shell.realm', '--json'], ctx); expect(JSON.parse(output.join(''))).toBe('prefer-sandbox');
});
