import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergeClass, parseRaw } from './merge-class.mjs';

const change = (path, extra = {}) => ({ path, removed: false, mode: '100644', ...extra });
const classOf = (...changes) => mergeClass(changes.map(item => typeof item === 'string' ? change(item) : item)).class;

test('documentation, tests and presentation code are ordinary', () => {
  for (const path of ['README.md', 'docs/a/b.md', '.deckent/docs/decisions/owner-decisions.md', 'tests/contracts/x.test.ts',
    'src/surfaces/core/terminal-render/internal/a.ts', 'src/platform/core/i18n/locales/en/tui.json', 'apps/desktop/src/app.ts'])
    assert.equal(classOf(path), 'ordinary', path);
});

test('negative: authority, consent, secret, migration, installation, release, CI, rule and unknown paths go to the owner', () => {
  for (const path of ['src/engine/core/approval/a.ts', 'src/surfaces/core/terminal-window/internal/window.tsx', 'src/engine/core/secret-store/a.ts',
    'src/adapters/core/sqlite-ledger-migrations/a.ts', 'src/engine/core/installation/a.ts', 'src/engine/core/a-unit-added-later/a.ts',
    '.github/workflows/ci.yml', 'scripts/ci-shard.mjs', 'arch.json', 'package.json', 'package-lock.json', 'assets/worker-image/Dockerfile', 'apps/desktop/src-tauri/tauri.conf.json',
    'apps/desktop/package.json', 'AGENTS.md', 'CLAUDE.md', 'SECURITY.md', '.deckent/docs/core-memory/MEMORY.md', '.agents/refactor/merge-class.mjs', '.claude/rules/deckent-gate.md', 'docs/run.sh'])
    assert.equal(classOf(path), 'owner', path);
  assert.deepEqual(mergeClass([change('README.md'), change('package.json')]), { class: 'owner', ask: ['package.json'] });
});

test('negative: an empty change, a deleted test, a symlink and a submodule go to the owner; a deleted document stays ordinary', () => {
  assert.equal(classOf(), 'owner');
  assert.equal(classOf(change('tests/a.test.ts', { removed: true })), 'owner');
  assert.equal(classOf(change('docs/a.md', { mode: '120000' })), 'owner');
  assert.equal(classOf(change('docs/a.md', { mode: '160000' })), 'owner');
  assert.equal(classOf(change('docs/a.md', { removed: true })), 'ordinary');
});

test('raw Git output keeps deletions and modes; malformed output and a bad call fail closed', () => {
  const raw = ':100644 100644 aaa bbb M\0docs/a b.md\0:100644 000000 aaa 000 D\0tests/x.ts\0';
  assert.deepEqual(parseRaw(raw), [change('docs/a b.md'), change('tests/x.ts', { removed: true })]);
  assert.throws(() => parseRaw('docs/a.md\0README.md\0'));
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./merge-class.mjs', import.meta.url)), ...args]).status;
  assert.equal(run('HEAD'), 2); assert.equal(run('HEAD', 'no-such-revision'), 2); assert.equal(run('HEAD', 'HEAD'), 3);
});
