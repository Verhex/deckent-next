import { dirname, resolve } from 'node:path';
import { readdir, writeFile } from 'node:fs/promises';
import { expect } from 'vitest';
import { legacyEnvelope } from './sealed-codec.js';
import { personEnv } from './person-env.js';
import { runInTerminal } from './terminal-cli.js';

/** A beta.2.2 installation whose encrypted store was selected and never written: no file, key, receipt or machine record. One decision starts it empty. */
export async function startNeverWrittenEnvelope(cli: string, project: string, env: NodeJS.ProcessEnv, globalPath: string) {
  await writeFile(globalPath, JSON.stringify({ secrets: { store: 'core.secret-store.encrypted-file@1' } }), { mode: 0o600 });
  expect((await readdir(dirname(globalPath))).filter(name => /^secrets\.|^personal-store/u.test(name))).toEqual([]);
  env['NODE_OPTIONS'] = '--import=' + resolve('tests/contracts/support/store-machine.fixture.mjs');
  const list = await runInTerminal([process.execPath, cli, 'secret', 'list', '--scope', 'installation'], project, personEnv(env));
  expect(list.code).not.toBe(0);
  expect(list.output).toContain('There is no store file on this machine yet');
  expect(list.output).toContain('deckent secret store adopt --scope installation');
  const question = 'Start this encrypted store empty?';
  const started = await runInTerminal([process.execPath, cli, 'secret', 'store', 'adopt', '--scope', 'installation'], project, personEnv(env),
    [{ when: question, ready: 'Enter confirms', review: true, send: 'y' }]);
  expect(started.code, started.output).toBe(0);
  expect(started.answered).toEqual([question]);
  expect(started.output.replace(/[│\s]+/gu, ' ')).toContain('restore the encrypted file');
}

/** A beta.2.2 installation with an empty legacy envelope. Enrol it once using the compiled command. */
export async function adoptInstalledEnvelope(cli: string, project: string, env: NodeJS.ProcessEnv, globalPath: string) {
  const store = legacyEnvelope(dirname(globalPath));
  await store.set('DEMO', 'synthetic');
  await store.delete('DEMO');
  await writeFile(globalPath, JSON.stringify({ secrets: { store: store.descriptor.id } }), { mode: 0o600 });
  env['NODE_OPTIONS'] = '--import=' + resolve('tests/contracts/support/store-machine.fixture.mjs');
  const list = await runInTerminal([process.execPath, cli, 'secret', 'list', '--scope', 'installation'], project, personEnv(env));
  expect(list.code).not.toBe(0);
  expect(list.output).toContain('deckent secret store adopt --scope installation');
  expect(list.output).toContain('/provider');
  expect(list.output).not.toContain('synthetic');
  const argv = [process.execPath, cli, 'secret', 'store', 'adopt', '--scope', 'installation'];
  const question = 'Adopt this encrypted store as current?';
  const adopted = await runInTerminal(argv, project, personEnv(env), [{ when: question, ready: 'Enter confirms', review: true, send: 'y' }]);
  expect(adopted.code, adopted.output).toBe(0);
  expect(adopted.answered).toEqual([question]);
  expect(adopted.output).toContain('can now use the encrypted store');
}
