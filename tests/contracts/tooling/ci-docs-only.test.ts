import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
// @ts-expect-error Executable JS tooling has no declaration file.
import { docsOnly, isPlainDoc } from '../../../scripts/ci-docs-only.mjs';

const root = new URL('../../../', import.meta.url);
const old = 'a'.repeat(40), next = 'b'.repeat(40);
const edit = (path: string) => `:100644 100644 ${old} ${next} M\0${path}\0`;
const add = (path: string) => `:000000 100644 ${'0'.repeat(40)} ${next} A\0${path}\0`;
const pr = (raw: string) => docsOnly('pull_request', raw);

it('admits only regular documentation additions and edits in a PR', () => {
  const diff = edit('PLAN.md') + add('.deckent/docs/architecture/modules/ci-and-verification.md') + edit('docs/guides/start.tr.md');
  expect(pr(diff)).toBe(true);
  for (const event of ['push', 'merge_group', 'schedule', 'workflow_dispatch', 'unknown', ''])
    expect(docsOnly(event, diff)).toBe(false);
  for (const path of ['src/index.ts', '.github/workflows/ci.yml', 'docs/a.md', 'docs/../PLAN.md', 'docs/x/y.md\n', 'docs/x/y.md.sh',
    'docs/x/SKILL.md', '.deckent/docs/plan/HARVEST.md', 'DECKENT.md', '.agents/skills/example/SKILL.md', 'tests/contracts/HARVEST.json'])
    expect(pr(diff + edit(path)), path).toBe(false);
});

it('rejects empty, incomplete and malformed diffs, deletions, moves, mode changes, symlinks and gitlinks', () => {
  const change = edit('PLAN.md');
  expect(pr('')).toBe(false);
  for (const bad of [change.slice(0, -1), '\0', 'junk\0PLAN.md\0', `:100644 000000 ${old} ${'0'.repeat(40)} D\0PLAN.md\0`,
    change.replace(' M', ' R100') + 'ARCHITECTURE.md\0', change.replace('100644', '100755'),
    add('PLAN.md').replace('100644', '100755'), change.replaceAll('100644', '120000'),
    add('PLAN.md').replace('100644', '120000'), change.replaceAll('100644', '160000')])
    expect(pr(edit('ARCHITECTURE.md') + bad), bad).toBe(false);
});

it('keeps package, build, instruction, core memory and AI report inputs on full CI', () => {
  const { files } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { files: string[] };
  const memory = '.deckent/docs/core-memory/';
  const inputs = ['README.md', 'README.tr.md', 'AGENTS.md', 'CLAUDE.md', 'docs/reports/ai-floor-compliance.md',
    'assets/beuser/setup-profile.example.md', 'src/adapters/example.md', ...readdirSync(new URL(memory, root)).map(name => memory + name)];
  // A new package directory or glob needs a fresh review of the allowlist.
  expect(files.filter(path => !/^[\w./-]+\.md$/u.test(path)).sort()).toEqual(['LICENSE', 'assets', 'dist']);
  expect([...inputs, ...files].filter(isPlainDoc)).toEqual([]);
});
