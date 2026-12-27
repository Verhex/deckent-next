import { existsSync, globSync } from 'node:fs';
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
  expect(left).toHaveLength(16); expect(left.every(name => existsSync(name))).toBe(true);
});
