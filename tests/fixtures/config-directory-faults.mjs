// Vitest's filesystem spies do not cross a process boundary.
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';

const { mkdir, unlink } = fs;
fs.mkdir = async (path, options) => {
  if (String(path).endsWith('.write-lock')) process.stdout.write('waiting');
  return mkdir(path, options);
};
fs.unlink = async path => {
  if (!String(path).startsWith('config.json.bak.')) return unlink(path);
  assert.equal(JSON.parse(await fs.readFile('config.json.write-lock/owner.json', 'utf8')).pid, process.pid);
  assert.equal(JSON.parse(await fs.readFile('config.json', 'utf8')).max_workers, 5);
  throw Object.assign(new Error('backup deletion unavailable'), { code: 'EACCES' });
};
syncBuiltinESMExports();
