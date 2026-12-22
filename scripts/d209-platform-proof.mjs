// One-off decision 327 proof. Run after tsc. Only synthetic files, no retained artifacts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { withConfigTargetLock, inspectConfigTarget, loadGlobalConfig } from '../dist/platform/core/config/index.js';
import { digestText, serializeJsonDocument } from '../dist/platform/core/utils/index.js';

console.log(process.platform, release(), process.arch, process.version, process.env.GITHUB_SHA);
const root = await mkdtemp(join(tmpdir(), 'd209-'));
const original = join(root, 'original'), other = join(root, 'other'), alias = join(root, 'alias');
const file = 'config.json', lock = file + '.write-lock', prior = file + '.bak.2000-01-01T00-00-00.000Z.11111111-1111-4111-8111-111111111111';
const old = '{"language":"en"}', document = { language: 'tr' };
for (const dir of [original, other]) {
  await mkdir(dir, 0o700);
  await writeFile(join(dir, file), old);
  await writeFile(join(dir, prior), 'prior');
}
await symlink(original, alias, 'junction');
const path = join(alias, file);
const started = performance.now();
const target = await inspectConfigTarget(path);
console.log('Parent and file ownership verified in ms', Math.round(performance.now() - started));
const read = async directory => loadGlobalConfig({ env: { DECKENT_GLOBAL_HOME: directory } });
assert.equal((await read(alias))?.language, 'en');
assert.equal((await inspectConfigTarget(join(alias, 'missing.json'))).stamp, 'absent');
console.log('PASS read via alias and inspect absent file');
assert.equal(target.identity, (await inspectConfigTarget(join(original, file))).identity);
assert.notEqual(target.identity, (await inspectConfigTarget(join(other, file))).identity);
await assert.rejects(withConfigTargetLock(target, async writer => {
  assert.deepEqual(await readdir(join(original, lock)), ['owner.json']);
  console.log('Exclusive lock visible in original directory');
  await unlink(alias);
  await symlink(other, alias, 'junction');
  // Publish on the held directory. The changed public name must not get a success receipt.
  return writer.publish({ expected: digestText(old), document, keep: 1 });
}), { code: 'EFFECT_OUTCOME_UNKNOWN' });
const backup = (await readdir(original)).find(name => name.startsWith(file + '.bak.'));
assert.ok(backup && backup !== prior);
assert.equal(await readFile(join(original, backup), 'utf8'), old);
assert.equal(await readFile(join(original, file), 'utf8'), serializeJsonDocument(document));
assert.deepEqual((await readdir(original)).sort(), [file, backup]);
assert.deepEqual((await readdir(other)).sort(), [file, prior]);
assert.equal(await readFile(join(other, file), 'utf8'), old);
assert.equal(await readFile(join(other, prior), 'utf8'), 'prior');
assert.equal((await read(original))?.language, 'tr');
assert.equal((await read(alias))?.language, 'en');
console.log('PASS preimage, backup, atomic replacement, retention and lock/temp cleanup after alias switch');
await unlink(alias);
for (const dir of [original, other]) {
  for (const entry of await readdir(dir)) await unlink(join(dir, entry));
  await rmdir(dir);
}
await rmdir(root);

// Use both portable regressions without the Linux-only policy store. Exercise real forks and config files.
execFileSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run',
  'tests/contracts/platform/config-directory-process.test.ts',
  'tests/contracts/composition/shared-package-withdrawal.test.ts',
  '--reporter=verbose',
], { stdio: 'inherit', env: { ...process.env, VITEST_MAX_FORKS: '2', DECKENT_TEST_TIMEOUT_MS: '120000' } });
console.log('PASS cancellation, worker loss, shared validation, dual authority, refusal and legacy withdrawal replay');
