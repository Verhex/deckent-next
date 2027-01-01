import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { deliveryTests } from '../../../scripts/delivery-tests.mjs';

it('takes the core suites, quick and new surface tests, and leaves slow ones and those that need a build to CI', () => {
  const file = (name: string) => `tests/contracts/${name}.test.ts`;
  expect(deliveryTests(['engine/slow', 'engine/run-branch', 'surfaces/quick', 'surfaces/new', 'surfaces/slow', 'composition/quick'].map(file),
    { [file('engine/slow')]: 60_000, [file('surfaces/quick')]: 100, [file('surfaces/slow')]: 4_001, [file('composition/quick')]: 1 }))
    .toEqual(['engine/slow', 'surfaces/new', 'surfaces/quick'].map(file));
});
it('covers the catalog guard that a dogfood delivery broke, and names no excluded file that is gone', () => {
  const all = globSync('tests/contracts/**/*.test.ts'), taken = new Set(deliveryTests(all, {}));
  expect(taken).toContain('tests/contracts/engine/agent-turn-outcome-i18n.test.ts');
  const left = all.map(name => name.replaceAll('\\', '/')).filter(name => /^tests\/contracts\/(engine|platform|surfaces)\//u.test(name) && !taken.has(name));
  expect(left).toHaveLength(19); expect(left.every(name => existsSync(name))).toBe(true);
});

/** Flagged below, yet they pass in the delivery container (measured there): what needs the build is not reached. */
const RUNS_WITHOUT_BUILD: Readonly<Record<string, string>> = {
  'tests/contracts/engine/shell-authority-floor.test.ts': 'the paths are parts of shell commands it only classifies',
  'tests/contracts/supervisor/process.test.ts': 'only its real Docker case starts dist/, and that case is skipped without a Docker image',
  'tests/contracts/surfaces/provider-budget-picker.test.ts': 'its harness also holds a peer that runs from dist/; this test never starts it',
};
/** Why a test needs `dist/` or a compiled addon, read from its own text and every test helper or fixture it imports or names. A path to a build output counts, and so does
 * a `#package` import in a fixture named by its path: that file runs in its own Node process, where `#package` means `dist/`. Not seen: product code that itself reaches
 * the addon or starts a built file, a path put together from parts or inside a shell command, and a missing program or network. Those still show only in the container. */
function buildUses(test: string): string[] {
  const seen = new Set<string>(), found = new Set<string>();
  const inTests = (path: string) => [path, path.replace(/\.js$/u, '.ts'), path.replace(/\.js$/u, '.tsx')].map(name => join(name).replaceAll('\\', '/'))
    .find(name => name.startsWith('tests/') && !name.endsWith('.test.ts') && existsSync(name) && statSync(name).isFile());
  const visit = (file: string, ownProcess: boolean) => {
    if (seen.has(`${file}:${ownProcess}`)) return;
    seen.add(`${file}:${ownProcess}`);
    const text = readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gmu, '').replace(/^\s*\/\*[\s\S]*?\*\//gmu, ''), imported = new Set<string>();
    for (const [, from, dynamic, bare] of text.matchAll(/^\s*(?:import|export)\s(?!\s*type\b)[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gmu)) {
      const name = (from ?? dynamic ?? bare)!;
      if (name.startsWith('#') && ownProcess) found.add(`${file} runs in its own process and imports ${name}`);
      const next = name.startsWith('.') ? inTests(join(dirname(file), name)) : undefined;
      if (next) { imported.add(next); visit(next, ownProcess); }
    }
    // Product code that always takes the compiled file lock; it broke every delivery once.
    if (/\bnew FileEffectStore\(/u.test(text)) found.add(`${file} opens FileEffectStore, which needs the compiled file lock`);
    for (const [, path] of text.matchAll(/['"`]([^'"`\s]+)['"`]/gu)) {
      const output = /(?:^|\/)dist\/(.+)$/u.exec(path!)?.[1];
      // An example path in a test's data names no source file; a real output has one.
      if (path === 'dist' || output && (!output.endsWith('.js') || ['ts', 'tsx'].some(type => existsSync(`src/${output.replace(/js$/u, type)}`))) || /(?:^|\/)build\/Release\//u.test(path!)) found.add(`${file} names ${path}`);
      const run = /\.[cm]?[jt]s$/u.test(path!) ? inTests(path!) ?? inTests(join(dirname(file), path!)) : undefined;
      if (run && !imported.has(run)) visit(run, true);
    }
  };
  visit(test, false);
  return [...found];
}
it('leaves to CI every test that starts dist/ or a compiled addon, also through a helper or fixture: the delivery container has neither', () => {
  const taken = deliveryTests(globSync('tests/contracts/**/*.test.ts'), JSON.parse(readFileSync('scripts/ci-test-durations.json', 'utf8')).durationMs);
  const uses = new Map(taken.map(file => [file, buildUses(file)] as const).filter(([, why]) => why.length));
  const broken = [...uses].filter(([file]) => !Object.hasOwn(RUNS_WITHOUT_BUILD, file)).map(([file, why]) => `${file}\n    ${why.slice(0, 3).join('\n    ')}`);
  expect(broken, `These tests would fail every delivery. Move the cases that need the build to a file of their own and add that file to NEEDS_BUILD in scripts/delivery-tests.mjs, or, if it was shown to pass without dist/, name it with the reason in RUNS_WITHOUT_BUILD here.\n${broken.join('\n')}\n`).toEqual([]);
  expect(Object.keys(RUNS_WITHOUT_BUILD).filter(file => !uses.has(file)), 'no longer flagged: remove it').toEqual([]);
  for (const known of ['engine/run-branch', 'engine/dispatch-store', 'engine/effect-declaration', 'surfaces/policy-vocabulary', 'surfaces/approval-card-short-pty']) expect(buildUses(`tests/contracts/${known}.test.ts`), known).not.toEqual([]);
});
