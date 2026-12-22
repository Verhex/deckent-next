import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeClass, parseRaw } from './merge-class.mjs';

const SCRIPT = fileURLToPath(new URL('./merge-class.mjs', import.meta.url));
const change = (file, extra = {}) => ({ path: file, removed: false, mode: '100644', ...extra });
const classOf = (...changes) => mergeClass(changes.map(item => typeof item === 'string' ? change(item) : item)).class;

test('documentation, tests and presentation code are ordinary', () => {
  for (const file of ['README.md', 'docs/a/b.md', '.deckent/docs/plan/a.md', 'tests/contracts/x.test.ts', 'apps/desktop/e2e/chat.mjs',
    'src/surfaces/core/terminal-render/internal/a.ts', 'src/platform/core/i18n/locales/en/tui.json'])
    assert.equal(classOf(file), 'ordinary', file);
});

test('negative: authority, consent, secret, migration, installation, release, CI, rule and unknown paths go to the owner', () => {
  for (const file of ['src/engine/core/approval/a.ts', 'src/surfaces/core/terminal-window/internal/window.tsx', 'src/engine/core/secret-store/a.ts',
    // Reviewed on #299: these units look ordinary by name and authorize, resolve credentials, commit or answer approvals.
    'src/engine/core/dispatch/internal/application.ts', 'src/adapters/core/provider-http-json/internal/transport.ts', 'src/surfaces/core/terminal-beuser/internal/panel.tsx',
    'src/surfaces/core/terminal-work/internal/run-control.tsx', 'src/adapters/core/provider-anthropic-messages/internal/contract.ts',
    'src/adapters/core/sqlite-ledger-migrations/a.ts', 'src/engine/core/installation/a.ts', 'src/engine/core/a-unit-added-later/a.ts', 'src/adapters/core/text/a.ts',
    '.github/workflows/ci.yml', 'scripts/ci-shard.mjs', 'arch.json', 'package.json', 'package-lock.json', 'assets/worker-image/Dockerfile',
    'apps/desktop/src-tauri/tauri.conf.json', 'apps/desktop/src/app.ts', 'apps/desktop/package.json', 'docs/run.sh', '.agents/refactor/merge-class.mjs', '.claude/rules/deckent-gate.md',
    'AGENTS.md', 'AGENTS.override.md', 'docs/AGENTS.md', 'docs/a/claude.md', 'SECURITY.md', '.deckent/docs/core-memory/MEMORY.md',
    '.deckent/docs/decisions/owner-decisions.md', '.deckent/docs/architecture/decisions.md'])
    assert.equal(classOf(file), 'owner', file);
  assert.deepEqual(mergeClass([change('README.md'), change('package.json')]), { class: 'owner', ask: ['package.json'] });
});

test('negative: an empty change, a deleted test, a symlink and a submodule go to the owner; a deleted document stays ordinary', () => {
  assert.equal(classOf(), 'owner');
  assert.equal(classOf(change('tests/a.test.ts', { removed: true })), 'owner');
  assert.equal(classOf(change('docs/a.md', { mode: '120000' })), 'owner');
  assert.equal(classOf(change('docs/a.md', { mode: '160000' })), 'owner');
  assert.equal(classOf(change('docs/a.md', { removed: true })), 'ordinary');
});

test('raw Git output keeps deletions and unusual modes on either side; malformed output fails closed', () => {
  const raw = ':100644 100644 aaa bbb M\0docs/a b.md\0:100644 000000 aaa 000 D\0tests/x.ts\0:120000 100644 aaa bbb T\0docs/link.md\0';
  assert.deepEqual(parseRaw(raw), [change('docs/a b.md'), change('tests/x.ts', { removed: true }), change('docs/link.md', { mode: '120000' })]);
  assert.throws(() => parseRaw('docs/a.md\0README.md\0'));
});

test('the command reads the changed code: a sensitive word on either side asks, a catalog only by its changed lines, a bad call fails closed', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'deckent-merge-class-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const commit = files => {
    for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); }
    git('add', '-A'); git('commit', '-qm', 'x', '--no-verify'); return git('rev-parse', 'HEAD');
  };
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root }).status;
  try {
    git('init', '-q');
    const code = 'src/surfaces/core/terminal-render/internal/a.ts', catalog = 'src/platform/core/i18n/locales/en/tui.json';
    const start = commit({ [code]: 'export const a = 1;\n', [catalog]: '{\n "x": "Approve",\n "y": "Rows"\n}\n' });
    const plain = commit({ [code]: 'export const a = 2;\n', [catalog]: '{\n "x": "Approve",\n "y": "Lines"\n}\n' });
    const added = commit({ [code]: 'export const a = authorize();\n' }), dropped = commit({ [code]: 'export const a = 3;\n' });
    const words = commit({ [catalog]: '{\n "x": "Accept",\n "y": "Lines"\n}\n' });
    assert.equal(run(start, plain), 0);
    assert.equal(run(plain, added), 3); assert.equal(run(added, dropped), 3); assert.equal(run(dropped, words), 3);
    assert.equal(run('HEAD'), 2); assert.equal(run('HEAD', 'no-such-revision'), 2); assert.equal(run('HEAD', 'HEAD'), 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
