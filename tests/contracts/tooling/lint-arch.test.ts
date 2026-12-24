import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const run = promisify(execFile);
import { analyzeArchitecture } from '../../../scripts/architecture-check.mjs';

const LINT = fileURLToPath(new URL('../../../scripts/lint-arch.mjs', import.meta.url));
const ARCH = fileURLToPath(new URL('../../../arch.json', import.meta.url));
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(r => rm(r, { recursive: true, force: true }))); });

type FixtureDependencies = { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; registry?: unknown };
const emptyRegistry = { schemaVersion: 2, policy: { reviewIntervalDays: { P0: 30, P1: 60, P2: 90 }, licenses: { runtime: ['MIT'], dev: ['MIT'] }, failSeverities: ['HIGH', 'CRITICAL'] }, dependencies: {}, platform: {}, acceptedRisks: [] as unknown[] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the fixture patches an arbitrary slice of arch.json per test
type ArchPatch = (arch: any) => void;
async function fixture(files: Record<string, string>, tiersEnforce = true, importsEnforce = false, deps: FixtureDependencies = {}, patch?: ArchPatch): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lint-arch-')); roots.push(root);
  const arch = JSON.parse(await (await import('node:fs/promises')).readFile(ARCH, 'utf8')) as { hardcodeRatchet: { frozen: string[]; allowlist: string; namespaceRatchet: { frozen: string[]; allowlist: string } }; tiers: { enforce: boolean }; imports: { enforce: boolean }; markdown: { trackedAllow: string[] }; units: Record<string, { dependencies: string[]; plan: string }>; packages: Record<string, unknown>; i18n: { catalogDir: string; families: string[] } };
  arch.tiers.enforce = tiersEnforce;
  arch.imports.enforce = importsEnforce;
  await cp(fileURLToPath(new URL('../../../scripts', import.meta.url)), join(root, 'scripts'), { recursive: true });
  arch.hardcodeRatchet.frozen = [];
  await writeFile(join(root, arch.hardcodeRatchet.allowlist), '[]');
  arch.hardcodeRatchet.namespaceRatchet.frozen = [];
  await writeFile(join(root, arch.hardcodeRatchet.namespaceRatchet.allowlist), '[]');
  const packages = Object.keys(arch.packages);
  await writeFile(join(root, 'package.json'), JSON.stringify({ imports: Object.fromEntries(packages.map(p => [`#${p}/*`, `./dist/${p}/*`])),
    dependencies: deps.dependencies ?? {}, devDependencies: deps.devDependencies ?? {} }));
  if (deps.registry !== null) await writeFile(join(root, 'dependencies.json'), JSON.stringify(deps.registry ?? emptyRegistry));
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { baseUrl: '.', paths: Object.fromEntries(packages.map(p => [`#${p}/*`, [`./src/${p}/*`]])) } }));
  const catalogs = Object.fromEntries(arch.i18n.families.flatMap(family => ['en', 'tr'].map(locale => [`${arch.i18n.catalogDir}/locales/${locale}/${family}.json`, '{}'])));
  const requiredDocuments = Object.fromEntries(arch.markdown.trackedAllow.map(path => [path, '#']));
  const fixtureFiles = { ...requiredDocuments, 'README.md': '#', 'ARCHITECTURE.md': '#', 'PLAN.md': '| ID | Scope |\n|---|---|\n| FOUNDATION | fixture |', 'COMPLETED-PLAN.md': '#', 'CHANGELOG.md': '#', ...catalogs, ...files };
  const sourceFiles = Object.keys(fixtureFiles).filter(path => /\.tsx?$/.test(path));
  const unit = (path: string) => { const parts = path.split('/'); return parts[0] === 'src' && parts.length >= 5 ? parts.slice(0, 4).join('/') : null; };
  const dependency = (path: string) => { const parts = path.split('/'); return parts[0] !== 'src' ? null : parts.length >= 5 ? parts.slice(0, 4).join('/') : parts.length === 3 ? `src/${parts[1]}` : null; };
  arch.units = Object.fromEntries([...new Set(sourceFiles.map(unit).filter((value): value is string => value !== null))].sort().map(id => [id, { dependencies: [], plan: 'FOUNDATION' }]));
  const importPattern = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const path of sourceFiles) {
    const from = unit(path); if (!from) continue;
    const dependencies = new Set<string>();
    for (const match of fixtureFiles[path]!.matchAll(importPattern)) {
      const specifier = match[1] ?? match[2]!;
      const target = specifier.startsWith('#') ? `src/${specifier.slice(1).replace(/\.js$/, '.ts')}`
        : specifier.startsWith('.') ? posix.normalize(posix.join(dirname(path), specifier.replace(/\.js$/, '.ts'))) : null;
      const targetDependency = target ? dependency(target) : null;
      if (targetDependency && targetDependency !== from) dependencies.add(targetDependency);
    }
    arch.units[from]!.dependencies = [...dependencies].sort();
  }
  // Shrink-only repository debt (allowlists, caps, frozen lists) describes the real tree, not a fixture: start every fixture from zero.
  const guards = (arch as unknown as { guards: { paidHold: { allow: string[] }; hostWords: { allow: unknown[] }; hostPaths: { allow: unknown[] }; childEnv: { allow: unknown[] }; catalogRead: { allow: unknown[] }; parentPrefix: { allow: unknown[] }; errorClassification: { allow: unknown[] }; globalFolder: { allow: unknown[] }; vendorSlugCaps: Record<string, number>; effectFlows: { frozen: string[] } } }).guards;
  guards.paidHold = { allow: [] };
  guards.hostWords.allow = []; guards.hostPaths.allow = []; guards.childEnv.allow = []; guards.catalogRead.allow = []; guards.parentPrefix.allow = []; guards.errorClassification.allow = []; guards.globalFolder.allow = []; guards.vendorSlugCaps = {}; guards.effectFlows.frozen = [];
  delete (guards as { publicExtensions?: unknown }).publicExtensions; // names the real tree's entry, registrations and overlay fixture
  delete (guards as { desktopRenderer?: unknown }).desktopRenderer; // names the real tree's Desktop renderer entry
  (arch as unknown as { literals: { allowUnits: unknown[] } }).literals.allowUnits = [];
  patch?.(arch);
  await writeFile(join(root, 'arch.json'), JSON.stringify(arch));
  for (const [path, content] of Object.entries(fixtureFiles)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}
async function lintCli(root: string, env: NodeJS.ProcessEnv = process.env): Promise<{ code: number; out: string }> {
  try { const { stdout } = await run(process.execPath, [LINT, '--root', root], { timeout: 20_000, killSignal: 'SIGKILL', env }); return { code: 0, out: stdout }; }
  catch (error) {
    const e = error as { code?: number | string | null; signal?: string | null; killed?: boolean;
      stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    if (typeof e.code === 'number') return { code: e.code, out: String(e.stdout ?? '') };
    const bounded = (value: unknown) => String(value ?? '').slice(0, 4096);
    throw new Error(`lint-arch subprocess failed: ${JSON.stringify({ code: e.code ?? null, signal: e.signal ?? null,
      killed: e.killed ?? false, stdout: bounded(e.stdout), stderr: bounded(e.stderr), error: bounded(e.message) })}`, { cause: error });
  }
}

async function lint(root: string, env: NodeJS.ProcessEnv = process.env): Promise<{ code: number; out: string }> {
  return analyzeArchitecture(root, { today: env.DECKENT_DEPS_TODAY });
}

describe('lint-arch tier contract', () => {
  it('rejects side-by-side current version modules and V2 APIs, while allowing migration history', async () => {
    const rejected = await fixture({
      'src/engine/core/dispatch/internal/version-two.ts': 'export const dispatchRecordV2Schema = {} as const;\n',
      'src/engine/core/dispatch/internal/version-three.ts': 'export const TaskGraphV3 = {} as const;\n// export const CommentV4Schema = {};\nexport const ProviderV2Client = {} as const;\n',
      'src/engine/core/dispatch/index.ts': "export {\n  dispatchRecordV2Schema,\n  TaskGraphV3,\n  ProviderV2Client,\n} from './internal/version-two.js';\n",
    });
    const rejectedResult = await lintCli(rejected);
    expect(rejectedResult.code, rejectedResult.out).toBe(1);
    expect(rejectedResult.out).toContain('[versioning] src/engine/core/dispatch/internal/version-two.ts');
    expect(rejectedResult.out).toContain('parallel versioned contract API');
    expect(rejectedResult.out).not.toContain('ProviderV2Client');
    expect(rejectedResult.out).not.toContain('CommentV4Schema');

    const history = await fixture({
      'src/adapters/core/attempt-store/index.ts': 'export {};\n',
      'src/adapters/core/attempt-store/migration-v5.ts': 'export const dispatchRecordV2Schema = {} as const;\n',
      'src/adapters/core/attempt-store/migrations/version-two.ts': 'export const dispatchRecordV2Schema = {} as const;\n',
      'src/adapters/core/attempt-store/migrations/index.ts': "export { dispatchRecordV2Schema } from './version-two.js';\n",
      'src/adapters/core/sqlite-ledger/index.ts': 'export {};\n',
      'src/adapters/core/sqlite-ledger/internal/migration-v5.ts': 'export const dispatchRecordV2Schema = {} as const;\n',
    });
    const historyResult = await lintCli(history);
    expect(historyResult.code, historyResult.out).toBe(0);

    const misplaced = await fixture({
      'src/engine/core/dispatch/index.ts': 'export {};\n',
      'src/engine/core/dispatch/migration-v5.ts': 'export const dispatchRecordV2Schema = {} as const;\n',
      'src/adapters/core/sqlite-ledger/index.ts': 'export {};\n',
      'src/adapters/core/sqlite-ledger/internal/version-two.ts': 'export const dispatchRecordV2Schema = {} as const;\n',
    });
    const misplacedResult = await lint(misplaced);
    expect(misplacedResult.code, misplacedResult.out).toBe(1);
    expect(misplacedResult.out).toContain('migration-v5.ts');
    expect(misplacedResult.out).toContain('[versioning] src/adapters/core/sqlite-ledger/internal/version-two.ts');
  });

  it('accepts lower-tier imports through unit indexes and package indexes across tiers', async () => {
    const root = await fixture({
      'src/platform/core/errors/index.ts': "export const x = 1;\n",
      'src/platform/base/defaults/index.ts': "import { x } from '../../core/errors/index.js';\nexport const y = x;\n",
      'src/platform/index.ts': "export { y } from './base/defaults/index.js';\n",
    });
    const result = await lint(root);
    expect(result.out).toContain('tiers=enforced');
    expect(result.code, result.out).toBe(0);
  });
  it('rejects a core module importing base, a bypass of a unit index, and a stray file under the package root', async () => {
    const root = await fixture({
      'src/platform/core/errors/index.ts': "import { y } from '../../base/defaults/internal/impl.js';\nexport const x = y;\n",
      'src/platform/base/defaults/index.ts': "export { y } from './internal/impl.js';\n",
      'src/platform/base/defaults/internal/impl.ts': "export const y = 2;\n",
      'src/platform/stray.ts': "export const s = 0;\n",
      'src/platform/index.ts': "export { x } from './core/errors/index.js';\n",
    });
    const result = await lint(root);
    expect(result.code, result.out).toBe(1);
    expect(result.out).toContain('[tier-direction]');
    expect(result.out).toContain('[unit-api]');
    expect(result.out).toContain('[layout] src/platform/stray.ts');
  });
  it('leaves layout unchecked while tiers.enforce is false', async () => {
    const root = await fixture({ 'src/platform/stray.ts': "export const s = 0;\n", 'src/platform/index.ts': "export { s } from './stray.js';\n" }, false);
    const result = await lint(root);
    expect(result.out).toContain('tiers=off');
    expect(result.code, result.out).toBe(0);
  });
  it('rejects provider credential environment literals including the former registry exception', async () => {
    const formerRegistry = await fixture({
      'src/adapters/core/registry/index.ts': "export { key } from './internal/auth.js';\n",
      'src/adapters/core/registry/internal/auth.ts': "export const key = 'ANTHROPIC_API_KEY';\n",
    });
    const registryResult = await lint(formerRegistry);
    expect(registryResult.code, registryResult.out).toBe(1);
    expect(registryResult.out).toContain('[literal]');
    const rejected = await fixture({ 'src/platform/core/config/index.ts': "export const key = 'ANTHROPIC_API_KEY';\n" });
    expect((await lint(rejected)).out).toContain('[literal]');
  });

  it('rejects duplicate JSON keys, cross-family duplicates and placeholder drift', async () => {
    const cases = [
      { 'src/platform/core/i18n/locales/en/cli.json': '{"x":"One","x":"Two"}', 'src/platform/core/i18n/locales/tr/cli.json': '{"x":"Bir"}' },
      { 'src/platform/core/i18n/locales/en/cli.json': '{"x":"One"}', 'src/platform/core/i18n/locales/en/tui.json': '{"x":"Two"}' },
      { 'src/platform/core/i18n/locales/en/cli.json': '{"x":"Name {name}"}', 'src/platform/core/i18n/locales/tr/cli.json': '{"x":"Ad {other}"}' },
    ];
    for (const [i, files] of cases.entries()) {
      const result = await lint(await fixture(files));
      expect(result.code, result.out).toBe(1);
      expect(result.out).toContain(i === 2 ? '[i18n-placeholder]' : '[i18n-duplicate]');
    }
  });
  it('rejects concatenated translation keys and direct catalog reads outside the registry', async () => {
    const result = await lint(await fixture({ 'src/platform/core/example/index.ts': "export const label = t('prefix.' + suffix);\nexport const raw = MESSAGE_REGISTRY.catalogs['en'];\n",
      'src/platform/core/i18n/index.ts': "export const own = MESSAGE_REGISTRY.catalogs['en'];\n" }));
    expect(result.out).toContain('[i18n-dynamic]');
    expect(result.out).toContain('[catalog-read] src/platform/core/example/index.ts:2');
    expect(result.out).not.toContain('[catalog-read] src/platform/core/i18n/');
  });

  it('enforces native aliases and rejects missing targets, private imports and mapping drift', async () => {
    const files = {
      'src/platform/core/common/index.ts': "export const x = 1;\n",
      'src/platform/core/example/index.ts': "import { x } from '#platform/core/common/index.js'; export const y = x;\n",
    };
    const root = await fixture(files, true, true);
    expect((await lint(root)).code).toBe(0);
    await writeFile(join(root, 'src/platform/core/example/index.ts'), "import { x } from '../common/index.js'; export const y = x;");
    expect((await lint(root)).out).toContain('[import-style]');
    await writeFile(join(root, 'src/platform/core/example/index.ts'), "import { x } from '#platform/core/common/internal/missing.js'; export const y = x;");
    const bad = await lint(root);
    expect(bad.out).toContain('[import-target]'); expect(bad.out).toContain('[unit-api]');
    await writeFile(join(root, 'src/platform/core/example/index.ts'), files['src/platform/core/example/index.ts']);
    await writeFile(join(root, 'package.json'), '{"imports":{}}');
    expect((await lint(root)).out).toContain('[import-map]');
  });

  it('enforces the shared file cap for native and application sources without an extra EOF line; generated lockfiles and Tauri output are not walked', async () => {
    const big = '{}\n'.repeat(1601);
    const root = await fixture({
      'native/supervisor/main.go': '// line\n'.repeat(1600),
      'native/authority/main.c': '// line\n'.repeat(1600),
      'apps/desktop/view.js': '// line\n'.repeat(1600),
      'apps/desktop/package-lock.json': big, 'apps/desktop/src-tauri/gen/schemas/desktop-schema.json': big, 'apps/desktop/src-tauri/target/out.json': big,
      // Only under apps/: the app's own `src-tauri/gen` and `src-tauri/target`, and lockfiles; the same names elsewhere stay capped (below).
      'apps/desktop/gen/schema.json': '{}\n'.repeat(1600), 'apps/desktop/target/out.json': '{}\n'.repeat(1600), 'native/package-lock.json': '{}\n'.repeat(1600),
    });
    expect((await lint(root)).code).toBe(0);
    for (const file of ['native/supervisor/main.go', 'native/authority/main.c', 'apps/desktop/view.js', 'apps/desktop/gen/schema.json', 'apps/desktop/target/out.json', 'native/package-lock.json']) {
      await writeFile(join(root, file), '// line\n'.repeat(1601));
      expect((await lint(root)).out).toContain(`[file-size] ${file}`);
      await writeFile(join(root, file), '// line\n'.repeat(1600));
    }
  });

  it('blocks adapter ownership in surfaces and host dependencies in the pure domain', async () => {
    const surface = await fixture({
      'src/adapters/index.ts': 'export const adapter = 1;',
      'src/surfaces/core/example/index.ts': "import { adapter } from '#adapters/index.js'; export const value = adapter;",
    });
    expect((await lint(surface)).out).toContain('[direction]');
    const domain = await fixture({ 'src/domain/core/task/index.ts': "import fs from 'node:fs'; export const value = process.pid;" });
    expect((await lint(domain)).out).toContain('[domain-purity]');
  });
});

describe('lint-arch unit contract', () => {
  it('rejects a unit importing its own public index while allowing internal imports and external consumers', async () => {
    const root = await fixture({
      'src/platform/core/example/index.ts': "export { value } from './internal/value.js'; export type { Value } from './internal/value.js';",
      'src/platform/core/example/internal/value.ts': 'export const value = 1; export type Value = number;',
      'src/platform/core/example/internal/use.ts': "import { value, type Value } from './value.js'; export const used: Value = value;",
      'src/platform/core/consumer/index.ts': "export { value } from '#platform/core/example/index.js';",
      'src/platform/index.ts': "export { value } from '#platform/core/example/index.js';",
    }, true, true);
    const allowed = await lint(root);
    expect(allowed.code, allowed.out).toBe(0);
    await writeFile(join(root, 'src/platform/core/example/internal/use.ts'), [
      "import { value } from '#platform/core/example/index.js';",
      "import type { Value } from '../index.js';",
      "export { value as again } from '../index.js';",
      "export const lazy = () => import('#platform/core/example/index.js');",
      "export type Indirect = import('#platform/core/example/index.js').Value;",
      'export const used: Value = value;',
    ].join('\n'));
    const rejected = await lint(root);
    expect(rejected.code, rejected.out).toBe(1);
    for (const line of [1, 2, 3, 4, 5]) expect(rejected.out).toContain(`[self-index] src/platform/core/example/internal/use.ts:${line}`);
  });

  it('rejects dependency cycles from the observed graph', async () => {
    const root = await fixture({
      'src/platform/core/a/index.ts': "import { b } from '#platform/core/b/index.js'; export const a = b;",
      'src/platform/core/b/index.ts': "import { a } from '#platform/core/a/index.js'; export const b = a;",
    }, true, true);
    expect((await lint(root)).out).toContain('[unit-cycle]');
  });

  it('requires exact dependencies and a real PLAN row', async () => {
    const root = await fixture({
      'src/platform/core/a/index.ts': "import { b } from '#platform/core/b/index.js'; export const a = b;",
      'src/platform/core/b/index.ts': 'export const b = 1;',
    }, true, true);
    const arch = JSON.parse(await (await import('node:fs/promises')).readFile(join(root, 'arch.json'), 'utf8')) as { units: Record<string, { dependencies: string[]; plan: string }> };
    arch.units['src/platform/core/a']!.dependencies = [];
    arch.units['src/platform/core/a']!.plan = 'MISSING-CARD';
    await writeFile(join(root, 'arch.json'), JSON.stringify(arch));
    const undeclared = await lint(root);
    expect(undeclared.out).toContain('[unit-dependency]');
    expect(undeclared.out).toContain('[unit-plan]');
  });

  it('records string-literal dynamic imports as unit dependencies, never type-position imports', async () => {
    const root = await fixture({
      'src/platform/core/a/index.ts': "export async function a() { return (await import('#platform/core/b/index.js')).b; }\nexport type C = import('#platform/core/c/index.js').C;",
      'src/platform/core/b/index.ts': 'export const b = 1;',
      'src/platform/core/c/index.ts': 'export type C = number;',
    }, true, true);
    const archPath = join(root, 'arch.json');
    const arch = JSON.parse(await (await import('node:fs/promises')).readFile(archPath, 'utf8')) as { units: Record<string, { dependencies: string[]; plan: string }> };
    arch.units['src/platform/core/a']!.dependencies = [];
    await writeFile(archPath, JSON.stringify(arch));
    const undeclared = await lint(root);
    expect(undeclared.out).toContain('[unit-dependency] src/platform/core/a — undeclared dependency src/platform/core/b');
    expect(undeclared.out).not.toContain('undeclared dependency src/platform/core/c');
    arch.units['src/platform/core/a']!.dependencies = ['src/platform/core/b'];
    await writeFile(archPath, JSON.stringify(arch));
    const declared = await lint(root);
    expect(declared.out).not.toContain('[unit-dependency]');
    expect(declared.code).toBe(0);
  });

  it('rejects a dependency cycle closed by a dynamic import', async () => {
    const root = await fixture({
      'src/platform/core/a/index.ts': "import { b } from '#platform/core/b/index.js'; export const a = () => b;",
      'src/platform/core/b/index.ts': "export const b = 1; export async function lazy() { return (await import('#platform/core/a/index.js')).a; }",
    }, true, true);
    expect((await lint(root)).out).toContain('[unit-cycle]');
  });

  it('rejects a source unit missing from the declaration graph', async () => {
    const root = await fixture({ 'src/platform/core/a/index.ts': 'export const a = 1;' });
    const arch = JSON.parse(await (await import('node:fs/promises')).readFile(join(root, 'arch.json'), 'utf8')) as { units: Record<string, { dependencies: string[]; plan: string }> };
    delete arch.units['src/platform/core/a'];
    await writeFile(join(root, 'arch.json'), JSON.stringify(arch));
    expect((await lint(root)).out).toContain('[unit-declaration]');
  });

  it('resolves package-barrel symbol origins before checking unit cycles', async () => {
    const root = await fixture({
      'src/platform/index.ts': "export { a } from './core/a/index.js';",
      'src/platform/core/a/index.ts': "import { b } from '#platform/core/b/index.js'; export const a = b;",
      'src/platform/core/b/index.ts': "import { a } from '#platform/index.js'; export const b = a;",
    }, true, true);
    const result = await lint(root);
    expect(result.out).toContain('[unit-cycle]');
    expect(result.out).toContain('src/platform/core/a → src/platform/core/b → src/platform/core/a');
  });

  it('rejects named, namespace, default and callable-alias domain decisions while allowing schemas and types', async () => {
    const root = await fixture({
      'src/domain/index.ts': "export { default, decide, decideAlias, schema } from './core/decision/index.js'; export type { Input } from './core/decision/index.js';",
      'src/domain/core/decision/index.ts': "export interface Input { id: string } export const schema = {}; export function decide(_: Input) { return true; } export const decideAlias = decide; export default function decideDefault(_: Input) { return true; }",
      'src/composition/core/app/index.ts': "import decideDefault, { decide, decideAlias, schema, type Input } from '#domain/index.js'; import * as domain from '#domain/index.js'; export const run = (input: Input) => decide(input) && decideAlias(input) && decideDefault(input) && domain.decide(input) && !!schema;",
    }, true, true);
    const result = await lint(root);
    expect(result.out).toContain('[composition-purity]');
    expect(result.out).toContain('domain decision function decide');
    expect(result.out).toContain('domain decision function decideAlias');
    expect(result.out).toContain('domain decision function decideDefault');
    expect(result.out).not.toContain('domain decision function schema');
  });

  it('enforces canonical vocabulary and the aggregate 2,200-line unit budget', async () => {
    const root = await fixture({
      'src/platform/core/large/index.ts': 'export {};\n',
      'src/platform/core/large/internal/a.ts': '// line\n'.repeat(1101),
      'src/platform/core/large/internal/b.ts': '// line\n'.repeat(1101),
      'tests/legacy.test.ts': `test('legacy', () => {}); // ${['Sp', 'rint'].join('')}\n`,
    });
    const result = await lint(root);
    expect(result.out).toContain('[unit-budget]');
    expect(result.out).toContain('[vocabulary]');
    const cases = await fixture({ 'tests/count.test.ts': [
      "it('plain', () => {});", "test.skip('skipped', () => {});", "it.each([1, 2])('row', () => {});",
      "it.skipIf(flag)('conditional', () => {});", "test.runIf(flag)('conditional', () => {});",
      "it.skipIf(flag).each([1, 2])('conditional rows', () => {});",
    ].join('\n') }, true, false, {}, arch => { arch.budgets.testCases = 6; });
    const counted = await lint(cases);
    expect(counted.out).toContain('6 test cases');
    expect(counted.out).not.toContain('[test-budget]');
    const arch = JSON.parse(await (await import('node:fs/promises')).readFile(join(cases, 'arch.json'), 'utf8'));
    arch.budgets.testCases = 5; await writeFile(join(cases, 'arch.json'), JSON.stringify(arch));
    const overCases = await lint(cases);
    expect(overCases.out).toContain('⚠ [test-budget] tests — 6 test cases > budget 5');
    expect(overCases.code, overCases.out).toBe(0);
  });

});

describe('lint-arch external dependency contract', () => {
  const review = { lastReview: '2026-09-29', nextReview: '2026-10-29' };
  const entry = (kind: 'runtime' | 'dev', owners: string[], extra: Record<string, unknown> = {}) => ({ kind, owners, purpose: 'fixture', features: ['fixture'],
    criticality: 'P0', reviewedVersion: '1.0.0', alternatives: [], ownSolution: 'none', ...review, ...extra });
  const registry = (dependencies: Record<string, unknown>, platform: Record<string, unknown> = {}, acceptedRisks: unknown[] = []) => ({ ...emptyRegistry, dependencies, platform, acceptedRisks });
  const owned = { dependencies: { 'acme-lib': '1.0.0', 'shared-lib': '1.0.0' }, devDependencies: { 'dev-lib': '1.0.0' },
    registry: registry({ 'acme-lib': entry('runtime', ['src/adapters/core/acme']), 'shared-lib': entry('runtime', ['src/domain', 'src/engine']),
      'dev-lib': entry('dev', ['package.json']) }) };

  it('accepts owned static, subpath, dynamic and type-position imports, node: built-ins and a domain-owned pure package', async () => {
    const root = await fixture({
      'src/adapters/core/acme/index.ts': "import { a } from 'acme-lib'; import 'acme-lib/sub'; import { readFileSync } from 'node:fs';\n"
        + "export const load = () => import('acme-lib'); export type Lib = typeof import('acme-lib/types'); export const v = [a, readFileSync];\n",
      'src/domain/core/task/index.ts': "import { z } from 'shared-lib'; export const schema = z;\n",
      'src/engine/core/run/index.ts': "export { z } from 'shared-lib';\n",
    }, true, false, owned);
    const result = await lint(root);
    expect(result.out).not.toMatch(/\[(?:external-[a-z]+|domain-purity|dependency-registry)\]/);
    expect(result.code, result.out).toBe(0);
  });

  it('rejects unowned, undeclared, dev-only, unprefixed built-in, non-literal and stale-owner imports', async () => {
    const root = await fixture({
      'src/adapters/core/acme/index.ts': 'export const idle = 1;\n',
      'src/surfaces/core/view/index.ts': "import { a } from 'acme-lib'; import { g } from 'ghost-lib'; import { d } from 'dev-lib'; import fs from 'fs';\n"
        + "import { createRequire } from 'node:module'; const name = 'acme-lib'; export const late = () => import(name);\n"
        + "export const req = createRequire(import.meta.url)('@scope/hidden/deep'); export type T = typeof import('acme-lib'); export const v = [a, g, d, fs];\n",
      'src/domain/core/task/index.ts': "export const idle = 1;\n",
      'src/engine/core/run/index.ts': "import { z } from 'shared-lib'; export const v = z;\n",
    }, true, false, owned);
    const result = await lint(root);
    expect(result.code, result.out).toBe(1);
    expect(result.out).toMatch(/\[external-owner\] src\/surfaces\/core\/view\/index\.ts:1 — acme-lib may only be imported by \[src\/adapters\/core\/acme\]/);
    expect(result.out).toMatch(/\[external-owner\] src\/surfaces\/core\/view\/index\.ts:3 — acme-lib/);
    expect(result.out).toMatch(/\[external-undeclared\] src\/surfaces\/core\/view\/index\.ts:1 — ghost-lib/);
    expect(result.out).toMatch(/\[external-undeclared\] src\/surfaces\/core\/view\/index\.ts:3 — @scope\/hidden/);
    expect(result.out).toMatch(/\[external-dev-only\] src\/surfaces\/core\/view\/index\.ts:1 — dev-lib/);
    expect(result.out).toMatch(/\[external-builtin\] src\/surfaces\/core\/view\/index\.ts:1 — fs/);
    expect(result.out).toMatch(/\[external-dynamic\] src\/surfaces\/core\/view\/index\.ts:2/);
    expect(result.out).toMatch(/\[external-stale-owner\] dependencies\.json — acme-lib owner src\/adapters\/core\/acme/);
    expect(result.out).toMatch(/\[external-stale-owner\] dependencies\.json — shared-lib owner src\/domain/);
  });

  it('keeps the pure domain closed to packages the registry does not assign to it', async () => {
    const root = await fixture({ 'src/domain/core/task/index.ts': "import { a } from 'acme-lib'; export const v = a;\n",
      'src/adapters/core/acme/index.ts': "import { a } from 'acme-lib'; export const v = a;\n" }, true, false, owned);
    const out = (await lint(root)).out;
    expect(out).toContain('[domain-purity] src/domain/core/task/index.ts — external dependency acme-lib');
  });

  it('fails closed on a missing or invalid registry and on drift from package.json', async () => {
    const missing = await lint(await fixture({}, true, false, { registry: null }));
    expect(missing.code, missing.out).toBe(1);
    expect(missing.out).toContain('[dependency-registry] dependencies.json');
    const drift = await lint(await fixture({ 'src/adapters/core/acme/index.ts': "import { a } from 'acme-lib'; export const v = a;\n" }, true, false, {
      dependencies: { 'acme-lib': '1.0.0', 'extra-lib': '1.0.0' }, devDependencies: { 'dev-lib': '1.0.0' },
      registry: registry({ 'acme-lib': entry('runtime', ['src/adapters/core/acme']), 'dev-lib': entry('runtime', ['src/nowhere/core/x']),
        'gone-lib': entry('dev', ['no/such/path'], { lastReview: '2026-10-01', nextReview: '2026-09-30' }),
        'late-lib': entry('dev', ['package.json'], { criticality: 'P0', nextReview: '2027-01-01' }),
        'bad-lib': { kind: 'runtime', owners: [] } }),
    }));
    expect(drift.code, drift.out).toBe(1);
    expect(drift.out).toContain('[dependency-registry] package.json — extra-lib is declared in package.json but missing from dependencies.json');
    expect(drift.out).toContain('[dependency-registry] dependencies.json — dev-lib is kind "runtime" but package.json declares it in devDependencies');
    expect(drift.out).toContain('[dependency-registry] dependencies.json — dev-lib owner src/nowhere/core/x is not an arch.json unit or package');
    expect(drift.out).toContain('[dependency-registry] dependencies.json — gone-lib owner no/such/path does not exist');
    expect(drift.out).toContain('[dependency-registry] dependencies.json — gone-lib nextReview 2026-09-30 is not after lastReview 2026-10-01');
    expect(drift.out).toContain('[dependency-registry] dependencies.json — late-lib review interval 94 days exceeds the P0 limit of 30');
    expect(drift.out).toMatch(/\[dependency-registry\] dependencies\.json — dependencies\.bad-lib/);
  });

  it('warns without failing when a review date has passed', async () => {
    const root = await fixture({ 'src/adapters/core/acme/index.ts': "import { a } from 'acme-lib'; export const v = a;\n" }, true, false, {
      dependencies: { 'acme-lib': '1.0.0' }, registry: registry({ 'acme-lib': entry('runtime', ['src/adapters/core/acme']) },
        { bwrap: { requirement: '>=0.13', owners: ['src/adapters/core/acme'], purpose: 'p', criticality: 'P1', alternatives: [], ownSolution: 'none', ...review } }) });
    const due = await lint(root, { ...process.env, DECKENT_DEPS_TODAY: '2026-12-01' });
    expect(due.code, due.out).toBe(0);
    expect(due.out).toContain('⚠ [dependency-review] dependencies.json — acme-lib review is overdue (nextReview 2026-10-29)');
    expect(due.out).toContain('⚠ [dependency-review] dependencies.json — platform bwrap review is overdue (nextReview 2026-10-29)');
    const fresh = await lint(root, { ...process.env, DECKENT_DEPS_TODAY: '2026-10-01' });
    expect(fresh.out).not.toContain('[dependency-review]');
  });

  it('requires the declared embedded components to match the installed sourcemaps', async () => {
    const files = { 'src/adapters/core/acme/index.ts': "import { a } from 'acme-lib'; export const v = a;\n",
      'node_modules/acme-lib/package.json': JSON.stringify({ name: 'acme-lib', version: '1.0.0' }),
      'node_modules/acme-lib/dist/index.js.map': JSON.stringify({ sources: ['../../../node_modules/.pnpm/fast-uri@3.1.0/node_modules/fast-uri/index.js'] }) };
    const undeclared = await lint(await fixture(files, true, false, { dependencies: { 'acme-lib': '1.0.0' },
      registry: registry({ 'acme-lib': entry('runtime', ['src/adapters/core/acme']) }) }));
    expect(undeclared.code, undeclared.out).toBe(1);
    expect(undeclared.out).toContain('[external-embedded] dependencies.json — acme-lib embeds undeclared fast-uri@3.1.0');
    const declared = await lint(await fixture(files, true, false, { dependencies: { 'acme-lib': '1.0.0' },
      registry: registry({ 'acme-lib': entry('runtime', ['src/adapters/core/acme'], { embedded: [{ name: 'fast-uri', version: '3.1.0' }, { name: 'ajv', version: '8.18.0' }] }) }) }));
    expect(declared.out).toContain('[external-embedded] dependencies.json — acme-lib declares ajv@8.18.0 but the installed sourcemaps no longer embed it');
    expect(declared.out).not.toContain('undeclared fast-uri');
  });

  it('validates accepted risks: evidence required, 30-day HIGH window, embedding carrier, expiry warning', async () => {
    const risk = (extra: Record<string, unknown>) => ({ id: 'r', package: 'fast-uri', version: '3.1.0', carriers: ['acme-lib@1.0.0'], advisories: ['GHSA-a'],
      severity: 'HIGH', mitigation: 'm', evidence: ['proof/X/review.md'], decidedBy: 'lead', decided: '2026-09-29', expires: '2026-10-29', ...extra });
    const files = { 'src/adapters/core/acme/index.ts': "import { a } from 'acme-lib'; export const v = a;\n" };
    const acme = entry('runtime', ['src/adapters/core/acme'], { embedded: [{ name: 'fast-uri', version: '3.1.0' }] });
    const ok = await fixture(files, true, false, { dependencies: { 'acme-lib': '1.0.0' }, registry: registry({ 'acme-lib': acme }, {}, [risk({})]) });
    const valid = await lint(ok, { ...process.env, DECKENT_DEPS_TODAY: '2026-10-01' });
    expect(valid.code, valid.out).toBe(0);
    expect(valid.out).not.toContain('accepted');
    const expired = await lint(ok, { ...process.env, DECKENT_DEPS_TODAY: '2026-10-30' });
    expect(expired.code, expired.out).toBe(0);
    expect(expired.out).toContain('⚠ [accepted-risk] dependencies.json — accepted risk r expired 2026-10-29; deps-watch fails on its advisories again');
    const bad = await lint(await fixture(files, true, false, { dependencies: { 'acme-lib': '1.0.0' }, registry: registry({ 'acme-lib': acme }, {}, [
      risk({ id: 'no-evidence', evidence: [] }), risk({ id: 'long', expires: '2026-10-30' }), risk({ id: 'foreign', carriers: ['other@1.0.0', 'acme-lib@1.0.0'], version: '3.0.0' })]) }));
    expect(bad.code, bad.out).toBe(1);
    expect(bad.out).toContain('[dependency-registry] dependencies.json — acceptedRisks.0.evidence: an accepted risk needs at least one evidence reference');
    expect(bad.out).toContain('[dependency-registry] dependencies.json — accepted risk long window 31 days exceeds 30 for HIGH');
    expect(bad.out).toContain('accepted risk foreign carrier other@1.0.0 is neither "tree" nor a runtime dependency that embeds fast-uri@3.0.0');
    expect(bad.out).toContain('accepted risk foreign carrier acme-lib@1.0.0 is neither');
  });
});

describe('ARCH-GUARDS: layer-drift guards (each rule has a deliberate violation that must stay red)', () => {
  const unit = (layer: string, tier: string, name: string, file: string, body: string) => ({
    [`src/${layer}/${tier}/${name}/index.ts`]: `export * from './internal/${file}.js';\n`, [`src/${layer}/${tier}/${name}/internal/${file}.ts`]: body });
  const clean = unit('engine', 'core', 'a', 'x', 'export const x = 1;\n');

  it('keeps raw policy parsing in domain and policy construction in the context factory', async () => {
    const raw = 'policySchema.parse(input); policySchema.safeParse(input);';
    const create = 'createLayoutPolicySource(layout, uid, maxBytes); new FilePolicySource(options);';
    const red = await lint(await fixture(unit('engine', 'core', 'a', 'x', `${raw}\n${create}\n`)));
    expect(red.code, red.out).toBe(1);
    expect(red.out.match(/\[policy-owner\]/gu)).toHaveLength(4);
    const alias = await lint(await fixture(unit('engine', 'core', 'a', 'x', "import { policySchema as schema, FilePolicySource as Source, createLayoutPolicySource as make } from '#domain/index.js';\nschema.parse(input); new Source(options); make(layout, uid, bytes);")));
    expect(alias.code, alias.out).toBe(1); expect(alias.out.match(/\[policy-owner\]/gu)).toHaveLength(3);
    const green = await lint(await fixture({ ...unit('domain', 'core', 'policy', 'parse', raw), ...unit('composition', 'core', 'policy', 'source', create) }));
    expect(green.out).not.toContain('[policy-owner]');
  });

  it('X2: rejects copied refusal and launch sets but preserves wire enums and unrelated sets', async () => {
    const registry = unit('platform', 'core', 'errors', 'registry', "export const rows = { DENIED: { refusal: 'policy-denied' }, NEEDS_CARD: { refusal: 'approval-unsupported' }, BAD_LAUNCH: { launch: 'permanent' }, HELD: { launch: 'held' } };\n");
    const red = await lint(await fixture({ ...registry, ...unit('engine', 'core', 'a', 'x',
      "const denied = new Set(['DENIED', 'NEEDS_CARD']);\nconst launch = ['BAD_LAUNCH', 'HELD'];\nconst mixed = ['DENIED', 'NEEDS_CARD', 'UNRELATED'];\n") }));
    expect(red.code, red.out).toBe(1);
    expect(red.out.match(/\[error-classification\]/gu)).toHaveLength(3);
    const green = await lint(await fixture({ ...registry, ...unit('engine', 'core', 'a', 'x',
      "const wire = z.enum(['DENIED', 'NEEDS_CARD']);\nconst other = ['DENIED', 'UNRELATED'];\nconst denied = isAuthorizationRefusal(code, { include: ['policy-denied', 'approval-unsupported'] });\n") }));
    expect(green.out).not.toContain('[error-classification]');
    const audit = { ...registry, ...unit('engine', 'core', 'a', 'x', "const audited = new Set(['DENIED', 'NEEDS_CARD', 'AUDIT_ONLY']);\n") };
    const allow = (count: number, reason = 'audit events, not the refusal class'): ArchPatch => arch => {
      arch.guards.errorClassification.allow = [{ file: 'src/engine/core/a/internal/x.ts', symbol: 'audited', count, reason }]; };
    expect((await lint(await fixture(audit, true, false, {}, allow(1)))).out).not.toContain('[error-classification]');
    for (const patch of [allow(2), allow(1, ''), arch => { allow(1)(arch); arch.guards.errorClassification.allow[0].symbol = 'other'; }] as ArchPatch[])
      expect((await lint(await fixture(audit, true, false, {}, patch))).out).toContain('[error-classification]');
  });

  it('global folder: a raw resolution of it is refused under any name; a listed one needs its reason and exact count', async () => {
    const raw = "import { globalStateRoot as where, resolveGlobalConfigPaths } from '#platform/index.js';\nimport * as host from '#platform/index.js';\nconst find = resolveGlobalConfigPaths;\nwhere(env); host.globalStateRoot(env); env['DECKENT_GLOBAL_HOME']; env.DECKENT_HOME;\n";
    const guard = (allow: unknown[]): ArchPatch => arch => { arch.guards.globalFolder = { enforce: true, owners: ['src/engine/core/a/internal/owner.ts'], names: ['globalStateRoot', 'resolveGlobalConfigPaths'], variables: ['DECKENT_GLOBAL_HOME', 'DECKENT_HOME'], allow }; };
    const file = 'src/engine/core/a/internal/x.ts', red = await lint(await fixture(unit('engine', 'core', 'a', 'x', raw), true, false, {}, guard([])));
    expect(red.code, red.out).toBe(1); expect(red.out.match(/\[global-folder\]/gu)).toHaveLength(5);
    const one = unit('engine', 'core', 'a', 'x', "import { globalStateRoot } from '#platform/index.js';\nglobalStateRoot(env);\n"), entry = { file, name: 'globalStateRoot', count: 1, reason: 'shown only' };
    expect((await lint(await fixture(one, true, false, {}, guard([entry])))).out).not.toContain('[global-folder]');
    for (const allow of [[{ ...entry, count: 2 }], [{ ...entry, reason: '' }], [entry, { ...entry, name: 'resolveGlobalConfigPaths' }]])
      expect((await lint(await fixture(one, true, false, {}, guard(allow)))).out).toContain('[global-folder]');
    const bound = await lint(await fixture(unit('engine', 'core', 'a', 'x', "import { bindGlobalFolder } from '#platform/index.js';\nawait bindGlobalFolder({ env });\n"), true, false, {}, guard([])));
    expect(bound.out).not.toContain('[global-folder]');
  });

  it('G-b: product source may import outside src only from assets/', async () => {
    const files = (specifier: string) => ({ ...clean, 'assets/y.json': '{}', 'scripts/s.mjs': '', 'tests/t.ts': '', '.agents/refactor/h.mjs': '',
      'src/engine/core/a/internal/x.ts': `import data from '${specifier}' with { type: 'json' };\nexport const x = data;\n` });
    const up = '../../../../../';
    const green = await lint(await fixture(files(`${up}assets/y.json`)));
    expect(green.out).not.toContain('[src-boundary]');
    for (const [target, text] of [['scripts/s.mjs', 'may not import scripts/'], ['tests/t.ts', 'may not import tests/'], ['.agents/refactor/h.mjs', 'may not import .agents/'],
      ['other/z.json', 'relative import leaves src/']] as const) {
      const red = await lint(await fixture(files(`${up}${target}`)));
      expect(red.code, red.out).toBe(1);
      expect(red.out, target).toContain(`[src-boundary] src/engine/core/a/internal/x.ts:1 — `);
      expect(red.out, target).toContain(text);
    }
  });

  it('G-c: product tests may not import .agents host tooling', async () => {
    const red = await lint(await fixture({ ...clean, '.agents/refactor/h.mjs': 'export const h = 1;\n',
      'tests/contracts/tooling/host.test.ts': ['import { h } from ', "'../../../.agents/refactor/h.mjs';\nexport const v = h;\n"].join('') }));
    expect(red.code, red.out).toBe(1);
    expect(red.out).toContain('[test-host-import] tests/contracts/tooling/host.test.ts:1 — product tests may not import .agents/');
    const green = await lint(await fixture({ ...clean, 'tests/contracts/tooling/ok.ts': 'export const ok = 1;\n', 'tests/contracts/tooling/other.test.ts': "import { ok } from './ok.js';\nexport const v = ok;\n" }));
    expect(green.out).not.toContain('[test-host-import]');
  });

  it('G-d: host words are red in src comments and strings (case-insensitive), frozen hits only shrink, and \\n1 is not N1', async () => {
    const body = (text: string) => unit('engine', 'core', 'a', 'x', text);
    // Independent fixtures run concurrently: ten sequential lint-arch processes exceeded the 30 s CI test timeout under load.
    const texts = ['// run it on the dogfood board\nexport const x = 1;\n', "export const x = 'QWEN';\n", "export const x = '/home/me';\n", '/** pre-N1 note */\nexport const x = 1;\n', '// dev-release switch\nexport const x = 1;\n'];
    const reds = await Promise.all(texts.map(async text => lint(await fixture(body(text)))));
    reds.forEach((red, index) => {
      expect(red.code, texts[index]).toBe(1);
      expect(red.out, texts[index]).toContain('[host-word] src/engine/core/a/internal/x.ts:');
    });
    const harmless = await lint(await fixture(body("export const x = 'exit\\n1 error; dashboard; onboard';\n")));
    expect(harmless.out).not.toContain('[host-word]');
    const allow = (count: number): ArchPatch => arch => { arch.guards.hostWords.allow = [{ file: 'src/engine/core/a/internal/x.ts', count, reason: 'fixture' }]; };
    const one = '// legacy dogfood note\nexport const x = 1;\n', two = '// legacy dogfood and qwen note\nexport const x = 1;\n';
    const [within, over, stale, loose] = await Promise.all([[one, 1], [two, 1], ['export const x = 1;\n', 1], [one, 2]].map(async ([text, count]) =>
      lint(await fixture(body(text as string), true, false, {}, allow(count as number)))));
    expect(within!.out).not.toContain('[host-word]');
    expect(over!.out).toContain('2 host-word hits > allowed 1');
    expect(stale!.out).toContain('stale hostWords.allow entry');
    expect(loose!.out).toContain('lower the allowance (shrink-only)');
  });

  it('A6-3 child-env: passing a whole environment to a child is red, a listed site only shrinks', async () => {
    const body = (text: string) => unit('engine', 'core', 'a', 'x', text);
    for (const text of ['export const x = { env: process.env };\n', 'export const x = { ...process.env };\n', 'export const x = callerEnvironment(process.env);\n',
      'export const x = getDefaultEnvironment();\n', 'export const x = new StdioClientTransport(options);\n'])
      expect((await lint(await fixture(body(text)))).out, text).toContain('[child-env] src/engine/core/a/internal/x.ts:');
    expect((await lint(await fixture(body("export const x = inheritedEnvironment(process.env, ['PATH']);\n")))).out).not.toContain('[child-env]');
    const allow: ArchPatch = arch => { arch.guards.childEnv.allow = [{ file: 'src/engine/core/a/internal/x.ts', count: 1, reason: 'fixture' }]; };
    expect((await lint(await fixture(body('export const x = 1;\n'), true, false, {}, allow))).out).toContain('stale childEnv.allow entry');
  });

  it('X10: bare parent prefixes are guarded, explicit exceptions only shrink', async () => {
    const body = (text: string) => unit('engine', 'core', 'a', 'x', text);
    const guard = (count?: number): ArchPatch => arch => { arch.guards.parentPrefix.enforce = true;
      arch.guards.parentPrefix.allow = count ? [{ file: 'src/engine/core/a/internal/x.ts', count, reason: 'over-refusal retained' }] : []; };
    const bare = "export const x = rel.startsWith('..');\n";
    expect((await lint(await fixture(body(bare), true, false, {}, guard()))).out).toContain('[parent-prefix]');
    expect((await lint(await fixture(body(bare), true, false, {}, guard(1)))).out).not.toContain('[parent-prefix]');
    expect((await lint(await fixture(body(bare), true, false, {}, guard(2)))).out).toContain('lower the allowance');
    expect((await lint(await fixture(body('export const x = pathWithin(root, child);'), true, false, {}, guard(1)))).out).toContain('stale parentPrefix.allow');
  });

  it('G-d2: /home/ paths are red in docs, skills, Cursor rules and fixtures, host words there are not, and listed hits only shrink', async () => {
    const files = { '.deckent/docs/notes.md': 'proof under /home/me/work\n', '.agents/skills/s/SKILL.md': 'Read /home/me/repo first.\n',
      '.cursor/rules/r.mdc': 'cwd /home/me\n', 'tests/fixtures/monitor/frame.txt': 'cwd /home/owner/x\n' };
    const red = await lint(await fixture({ ...clean, ...files }));
    expect(red.code, red.out).toBe(1);
    for (const path of Object.keys(files)) expect(red.out).toContain(`[host-path] ${path}:1`);
    const words = await lint(await fixture({ ...clean, '.deckent/docs/notes.md': 'dogfood board on N1, qwen and dev-release notes\n' }));
    expect(words.out).not.toContain('[host-path]');
    expect(words.out).not.toContain('[host-word]');
    const allow = (count: number): ArchPatch => arch => { arch.guards.hostPaths.allow = [{ file: '.deckent/docs/notes.md', count, reason: 'fixture' }]; };
    const one = 'see /home/me/a\n', two = 'see /home/me/a and /home/me/b\n';
    const [within, over, stale, loose] = await Promise.all([[one, 1], [two, 1], ['neutral <refactor-work>/a\n', 1], [one, 2]].map(async ([text, count]) =>
      lint(await fixture({ ...clean, '.deckent/docs/notes.md': text as string }, true, false, {}, allow(count as number)))));
    expect(within!.out).not.toContain('[host-path]');
    expect(over!.out).toContain('2 host-path hits > allowed 1');
    expect(stale!.out).toContain('stale hostPaths.allow entry');
    expect(loose!.out).toContain('lower the allowance (shrink-only)');
  });

  it('G-e: vendor slugs in a layer are capped; a new literal exceeds the cap and a smaller count demands a lower cap', async () => {
    const files = unit('engine', 'core', 'a', 'x', "export const x = (id: string) => id === 'claude';\n");
    const cap = (n: number): ArchPatch => arch => { arch.guards.vendorSlugCaps = { engine: n }; };
    const over = await lint(await fixture(files, true, false, {}, cap(0)));
    expect(over.out).toContain('[slug-cap] src/engine — 1 vendor-slug findings > cap 0');
    const exact = await lint(await fixture(files, true, false, {}, cap(1)));
    expect(exact.out).not.toContain('[slug-cap]');
    const stale = await lint(await fixture(files, true, false, {}, cap(2)));
    expect(stale.out).toContain('[slug-cap] arch.json — guards.vendorSlugCaps.engine is 2 but only 1 remain; lower the cap');
  });

  it('G-g: forbidden model literals are case-insensitive and exempt only by file or declared unit', async () => {
    const files = unit('adapters', 'core', 'vendor', 'x', "export const x = 'CLAUDE-5-x and OPUS 5.5';\n");
    const red = await lint(await fixture(files));
    expect(red.code, red.out).toBe(1);
    expect(red.out).toContain('hardcoded model/provider literal "CLAUDE-5-x"');
    expect(red.out).toContain('hardcoded model/provider literal "OPUS"');
    const exempt = await lint(await fixture(files, true, false, {}, arch => { arch.literals.allowUnits = [{ unit: 'src/adapters/core/vendor', reason: 'fixture' }]; }));
    expect(exempt.out).not.toContain('hardcoded model/provider literal');
    const noReason = await lint(await fixture(files, true, false, {}, arch => { arch.literals.allowUnits = [{ unit: 'src/adapters/core/vendor' }]; }));
    expect(noReason.out).toContain('literals.allowUnits entry needs a reason');
  });

  it('G-a: a core unit may not reach a higher-tier unit across packages through a package index re-export', async () => {
    const files = (tier: string) => ({ ...unit('engine', 'enterprise', 'up', 'u', 'export const up = 1;\n'),
      'src/engine/index.ts': "export { up } from './enterprise/up/index.js';\n",
      [`src/adapters/${tier}/c/index.ts`]: "export { c } from './internal/c.js';\n",
      [`src/adapters/${tier}/c/internal/c.ts`]: "import { up } from '#engine/index.js';\nexport const c = up;\n" });
    const red = await lint(await fixture(files('core')));
    expect(red.code, red.out).toBe(1);
    expect(red.out).toContain('[tier-direction] src/adapters/core/c — core unit depends on enterprise unit src/engine/enterprise/up');
    const green = await lint(await fixture(files('enterprise')));
    expect(green.out).not.toContain('[tier-direction]');
    expect(green.out).toContain('[paid-hold] src/engine/enterprise/up');

    const registry = 'src/domain/core/identity-profile/internal/registry.json';
    const paid = await lint(await fixture({ ...clean,
      [registry]: JSON.stringify({ profiles: ['core:team', 'enterprise:extra', 'core:teams', 'core:org'].map(id => ({ id })) }),
      ...unit('engine', 'core', 'team-admin', 'x', 'export const x = 1;'),
      ...unit('engine', 'core', 'b', 'x', "export const edition = 'enterprise'; export function verifyLicense() {}"),
      'src/engine/core/a/internal/teams/x.ts': 'export {};',
      'src/engine/core/a/internal/features.ts': 'export const TEAM_PROFILE = isTeamInstallation(LicenseKey, parseLicense, isLicensed, LICENSE_FILE);',
      ...unit('surfaces', 'core', 'cli-identity', 'extra', "export const cmd = 'distribute';"),
      ...unit('surfaces', 'core', 'cli-kit', 'command-catalog', "export const cmds = [{ name: 'identity', children: [action('distribute')] }];"),
      'src/engine/core/a/internal/more.json': '{"tier":"team"}',
      'src/engine/core/a/internal/plain.ts': 'export const features = { teamAdmin: true, verifyLicense() {} };',
      'src/engine/core/a/internal/quoted.ts': "export const features = { 'teamAdmin': true, 'verifyLicense'() {} };",
      'src/engine/core/a/internal/computed.ts': "export const features = { ['teamAdmin']: true, ['verifyLicense']() {} };",
      'src/engine/core/a/internal/fields.ts': "class F { 'teamAdmin' = true; ['verifyLicense'] = () => true; }",
      'src/engine/core/a/internal/accessors.ts': "class A { get ['teamAdmin']() { return true; } set 'verifyLicense'(v: boolean) {} }",
      'src/engine/core/a/internal/properties.ts': "interface P { 'teamAdmin': boolean; ['verifyLicense']: boolean }",
      'src/engine/core/a/internal/methods.ts': "type M = { ['teamAdmin'](): boolean; 'verifyLicense'(): boolean };",
      ...unit('surfaces', 'core', 'cli-beuser', 'report', "const bad = { 'enterprise-only': translate('beuser.report.unarranged.enterprise-only', {}, locale) };"),
      'src/surfaces/core/cli-beuser/internal/other.ts': "const other = { 'enterprise-only': t('beuser.report.unarranged.enterprise-only', {}, locale) };",
      'src/engine/core/a/internal/features.json': '{"features":{"teamAdmin":true,"verifyLicense":true}}',
    }, true, false, {}, arch => { arch.guards.paidHold.allow = ['core:enterprise', 'enterprise:extra']; }));
    expect(paid.code).toBe(1);
    for (const signal of ['paid profile core:team', 'paid profile enterprise:extra', 'team-admin', 'verifyLicense', 'more.json', 'paid literal enterprise',
      'extra.ts — paid command identity distribute', 'command-catalog.ts — paid command identity distribute',
      'paid profile core:teams', 'paid profile core:org', 'teams/x.ts — paid module', 'paid feature TEAM_PROFILE', 'paid feature isTeamInstallation',
      'paid feature LicenseKey', 'paid feature parseLicense', 'paid feature isLicensed', 'paid feature LICENSE_FILE',
      'outside frozen membership', 'stale paidHold.allow entry: core:enterprise']) expect(paid.out).toContain(signal);

    for (const file of ['plain.ts', 'quoted.ts', 'computed.ts', 'fields.ts', 'accessors.ts', 'properties.ts', 'methods.ts', 'features.json']) {
      for (const key of ['teamAdmin', 'verifyLicense']) expect.soft(paid.out).toContain(`${file} — paid feature ${key}`);
    }
    for (const file of ['report.ts', 'other.ts']) {
      expect.soft(paid.out).toContain(`cli-beuser/internal/${file} — paid feature enterprise-only`);
    }
    const one = await fixture({ ...clean, [registry]: '{"profiles":[{"id":"core:team"}]}' }, true, false, {},
      arch => { arch.guards.paidHold.allow = ['core:team']; });
    const shrunk = await lint(one);
    expect(shrunk.code, shrunk.out).toBe(0);
    await writeFile(join(one, registry), '{"profiles":[{"id":"core:team"},{"id":"core:team"}]}');
    expect((await lint(one)).out).toContain(`[paid-hold] ${registry} — paid profile core:team`);

    const git = (...args: string[]) => run('git', args, { cwd: one });
    await git('init', '--quiet');
    await writeFile(join(one, registry), '{"profiles":[{"id":"core:team"}]}');
    const unreadable = await lint(one); // Full repository with no HEAD yet.
    expect.soft(unreadable.code, unreadable.out).toBe(1);
    expect.soft(unreadable.out).toContain('[paid-hold] arch.json — Git history unavailable');
    const config = JSON.parse(await readFile(join(one, 'arch.json'), 'utf8'));
    const commitProfiles = async (ids: string[]) => {
      config.guards.paidHold.allow = ids;
      await writeFile(join(one, 'arch.json'), JSON.stringify(config));
      await writeFile(join(one, registry), JSON.stringify({ profiles: ids.map(id => ({ id })) }));
      await git('add', 'arch.json', registry);
      await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', ids.join(','));
    };
    const both = ['core:team', 'core:enterprise'];
    await commitProfiles(both);
    await commitProfiles(['core:team']);
    await commitProfiles(both);
    const restored = await lint(one);
    expect(restored.code, restored.out).toBe(1);
    expect(restored.out).toContain('retired paidHold.allow entry: core:enterprise');

    await writeFile(join(one, '.git/shallow'), (await git('rev-parse', 'HEAD')).stdout);
    const shallow = await lint(one);
    expect(shallow.code, shallow.out).toBe(0);
    expect(shallow.out).toContain('[paid-hold] arch.json — shallow Git history');

    // Keep the working config valid while the available shallow history contains invalid JSON.
    await writeFile(join(one, 'arch.json'), '{"guards":{"paidHold":');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'broken history', '--', 'arch.json');
    await writeFile(join(one, 'arch.json'), JSON.stringify(config));
    const broken = await lint(one);
    expect.soft(broken.out).toContain('[paid-hold] arch.json — shallow Git history');
    expect.soft(broken.code, broken.out).toBe(1);
    expect.soft(broken.out).toContain('[paid-hold] arch.json — Git history unavailable');

    const schema = await lint(await fixture({ [registry]: '{"profiles":[{"id":"core:solo"},{"id":"core:custom"}]}',
      ...unit('surfaces', 'core', 'cli-kit', 'command-catalog', "export const cmds = [{ name: 'other', children: [action('distribute')] }];"),
      ...unit('engine', 'core', 'beuser-contract', 'arrange', "export const reasons = ['enterprise-only', 'teamAdmin', 'verifyLicense']; class Labels { label = 'teamAdmin'; } type Label = { text: 'verifyLicense' };"),
      'src/platform/core/i18n/locales/en/cli.json': '{"beuser.report.unarranged.enterprise-only":"Enterprise only"}',
      'src/platform/core/i18n/locales/tr/cli.json': '{"beuser.report.unarranged.enterprise-only":"Yalnızca Enterprise"}',
      ...unit('surfaces', 'core', 'cli-beuser', 'report', "const unarranged = { 'enterprise-only': t('beuser.report.unarranged.enterprise-only', {}, locale) };"),
      ...unit('domain', 'core', 'adapter-registry', 'manifest',
        "export const moduleTierSchema = z.enum(['core', 'team', 'enterprise', 'custom']); // TEAM_PROFILE and isTeamInstallation\nexport const cmd = 'distribute';\n") }));
    expect(schema.code, schema.out).toBe(0);
  });

  it('G-l: a tier with its own budget does not consume the package budget; passing either budget is a warning', async () => {
    const enterprise = unit('engine', 'enterprise', 'up', 'u', `${'export const a = 1;\n'.repeat(30)}`);
    const budgets = (tier: Record<string, number> | undefined, pkg: number): ArchPatch => arch => { arch.budgets.packageLines.engine = pkg; arch.budgets.tierLines = tier; };
    const files = { ...clean, ...enterprise };
    const shared = await lint(await fixture(files, true, false, {}, budgets({}, 20)));
    expect(shared.out).toContain('⚠ [package-budget] src/engine');
    const own = await lint(await fixture(files, true, false, {}, budgets({ 'engine/enterprise': 100 }, 20)));
    expect(own.out).not.toContain('[package-budget]');
    expect(own.out).not.toContain('[tier-budget]');
    const over = await lint(await fixture(files, true, false, {}, budgets({ 'engine/enterprise': 10 }, 20)));
    expect(over.out).toContain('⚠ [tier-budget] src/engine/enterprise');
    const bad = await lint(await fixture(files, true, false, {}, budgets({ 'engine/nope': 10, 'ghost/core': 5 }, 20)));
    expect(bad.out).toContain('budgets.tierLines key "engine/nope"');
    expect(bad.out).toContain('budgets.tierLines key "ghost/core"');
  });

  it('G-h: claim/delivery/adoption/lease flow files belong to the effect port owner; legacy files are a shrink-only list', async () => {
    const flow = unit('engine', 'core', 'a', 'run-delivery', 'export const x = 1;\n');
    const red = await lint(await fixture(flow));
    expect(red.out).toContain('[effect-flow] src/engine/core/a/internal/run-delivery.ts — new claim/delivery/adoption/lease flow file outside src/engine/core/effect/');
    const owner = await lint(await fixture(unit('engine', 'core', 'effect', 'target-delivery', 'export const x = 1;\n')));
    expect(owner.out).not.toContain('[effect-flow]');
    const frozen = (list: string[]): ArchPatch => arch => { arch.guards.effectFlows.frozen = list; };
    expect((await lint(await fixture(flow, true, false, {}, frozen(['src/engine/core/a/internal/run-delivery.ts'])))).out).not.toContain('[effect-flow]');
    expect((await lint(await fixture(clean, true, false, {}, frozen(['src/engine/core/gone/internal/old-claim.ts'])))).out).toContain('stale guards.effectFlows.frozen entry');
  });

  it('G-i/G-j: registrations are public only through the extension entry, one root closes them, the overlay fixture uses public imports only; the Desktop renderer entry is browser-safe and apps-only', async () => {
    const extensions: ArchPatch = arch => { arch.guards.publicExtensions = { entry: 'src/extensions.ts', sdkEntry: 'src/index.ts', packageExport: './extensions',
      packageImport: './dist/extensions.js', pendingPackageExport: true, registrations: ['registerThing'], compositionOnly: [], sdkRegisterAllow: [],
      rootOnly: { closeThing: 'src/composition/core/root' }, unitImports: [], fixture: { root: 'tests/fixtures/overlay-package', allowedSpecifiers: ['deckent/extensions'] } }; };
    const base = { ...unit('engine', 'core', 'a', 'x', 'export function registerThing(): void {}\nexport function closeThing(): void {}\n'),
      'src/engine/index.ts': "export * from '#engine/core/a/index.js';\n", 'src/extensions.ts': "export { registerThing } from '#engine/index.js';\n", 'src/index.ts': 'export {};\n',
      'tests/fixtures/overlay-package/bin.mjs': "import { registerThing } from 'deckent/extensions';\nregisterThing();\n" };
    const green = await lint(await fixture(base, true, false, {}, extensions));
    expect(green.code, green.out).toBe(0);
    expect(green.out).toContain('⚠ [public-extensions] package.json — exports["./extensions"].import must be ./dist/extensions.js (got none)');
    const reds = await Promise.all([
      { 'src/index.ts': "export { registerThing } from '#engine/index.js';\n" },
      { 'src/extensions.ts': 'export {};\n' },
      { 'tests/fixtures/overlay-package/bin.mjs': "import { registerThing } from '#engine/index.js';\nregisterThing();\n" },
      { 'tests/fixtures/overlay-package/bin.mjs': "import 'deckent/extensions';\n" },
      unit('composition', 'core', 'b', 'y', "import { closeThing } from '#engine/index.js';\nexport const y = closeThing;\n"),
    ].map(async files => lint(await fixture({ ...base, ...files }, true, false, {}, extensions))));
    for (const red of reds) expect(red.code, red.out).toBe(1);
    expect(reds[0]!.out).toContain('[public-extensions] src/index.ts — the SDK entry exports registration registerThing');
    expect(reds[1]!.out).toContain('[public-extensions] src/extensions.ts — registration registerThing is not exported by the extension entry');
    expect(reds[2]!.out).toContain('[overlay-fixture] tests/fixtures/overlay-package/bin.mjs:1 — the overlay fixture imports only deckent/extensions');
    expect(reds[3]!.out).toContain('[overlay-fixture] tests/fixtures/overlay-package — the overlay fixture registers nothing through the extension entry');
    expect(reds[4]!.out).toContain('[composition-root] src/composition/core/b/internal/y.ts — closeThing is called only by the composition root src/composition/core/root');
    const desktop: ArchPatch = arch => { arch.guards.desktopRenderer = { entry: 'src/surfaces/desktop.ts', unitImports: ['src/platform/core/i18n/desktop'] }; };
    const renderer = { 'src/platform/core/i18n/index.ts': 'export {};\n', 'src/platform/core/i18n/desktop/index.ts': "export { text } from '../internal/text.js';\n",
      'src/platform/core/i18n/internal/text.ts': "export const text = 'x';\n", 'src/surfaces/desktop.ts': "export { text } from '#platform/core/i18n/desktop/index.js';\n" };
    const window = await lint(await fixture(renderer, true, false, {}, desktop));
    expect(window.code, window.out).toBe(0);
    const [consumer, builtin, missing] = await Promise.all([
      { ...renderer, ...unit('surfaces', 'core', 'c', 'z', "export { text } from '#surfaces/desktop.js';\n") },
      { ...renderer, 'src/platform/core/i18n/internal/text.ts': "import { join } from 'node:path';\nexport const text = join('x');\n" },
      { 'src/platform/core/i18n/index.ts': 'export {};\n' },
    ].map(async files => lint(await fixture(files, true, false, {}, desktop))));
    expect(consumer!.out).toContain('[desktop-renderer] src/surfaces/core/c/internal/z.ts:1 — only apps/ may import src/surfaces/desktop.ts');
    expect(builtin!.out).toContain('[desktop-renderer] src/platform/core/i18n/internal/text.ts — the Desktop renderer entry reaches Node built-ins (node:path)');
    expect(missing!.out).toContain('[desktop-renderer] src/surfaces/desktop.ts — the Desktop renderer entry is missing');
    expect((await lint(await fixture(renderer))).out).toContain('[layout] src/surfaces/desktop.ts');
  });
});

it('keeps pure unit indexes free of Ink while allowing type-only and lazy boundaries', async () => {
  const view = {
    'src/surfaces/core/view/index.ts': "export { View } from './internal/view.js';\n",
    'src/surfaces/core/view/internal/view.tsx': "import { Text } from 'ink';\nexport const View = Text;\n",
  };
  const classify = (ink: boolean): ArchPatch => arch => {
    arch.units['src/surfaces/core/view'].ink = ink;
    if (arch.units['src/surfaces/core/text']) arch.units['src/surfaces/core/text'].ink = false;
  };
  const unmarked = await lint(await fixture(view));
  expect(unmarked.out).toContain('[ink-boundary] src/surfaces/core/view');
  const mixed = await lint(await fixture({ ...view,
    'src/surfaces/core/text/index.ts': "export { View } from '#surfaces/core/view/index.js';\n",
  }, true, true, {}, classify(true)));
  expect(mixed.out).toContain('[ink-boundary] src/surfaces/core/text');
  const clean = await lint(await fixture({ ...view,
    'src/surfaces/core/text/index.ts': "export type { View } from '#surfaces/core/view/index.js';\nexport const load = () => import('#surfaces/core/view/index.js');\n",
  }, true, true, {}, classify(true)));
  expect(clean.out).not.toContain('[ink-boundary]');
  const hook = await lint(await fixture({ 'src/surfaces/core/hook/index.ts': "import { createContext } from 'react';\nexport const context = createContext(null);\n" }));
  expect(hook.out).toContain('[ink-boundary] src/surfaces/core/hook');
  const falselyPure = await lint(await fixture(view, true, true, {}, classify(false)));
  expect(falselyPure.out).toContain('[ink-boundary] src/surfaces/core/view');
});
