import { atSameRunObservation } from '../support/run-cost-observation.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir, userInfo, hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
const exec = promisify(execFile);
const cli = resolve('dist/composition/core/cli/internal/entry.js');
const sdk = resolve('dist/index.js');
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { clearConfigCache } from '#platform/index.js';
import { admitRunAttempts } from '../support/admission.js';
import { cliChildEnv } from '../support/child-env.js';
import { startTestRuntimeService, stopTestRuntimeServices } from '../support/runtime-service.js';
const roots: string[] = [];
afterEach(async () => { await stopTestRuntimeServices(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-run-query-')); roots.push(root);
  const project = join(root, 'project'); const data = join(root, 'data'); await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data, resources: { policy: 'access.json', ledger: 'state/custom.db' } } }));
  const options = { env: { HOME: join(root, 'home') } };
  async function policy(ids: string[]) {
    await mkdir(data, { recursive: true, mode: 0o700 });
    await writeFile(join(data, 'access.json'), JSON.stringify({ schemaVersion: 1, revision: 'p', restrictions: [], grants: ids.length ? [
      { id: 'read', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], resource: { kind: 'run', ids } },
    ] : [] }), { mode: 0o600 });
  }
  await startTestRuntimeService(project, options.env);
  return { project, data, options, policy };
}
describe.skipIf(process.platform === 'win32')('compiled Run CLI and SDK', () => {
  it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] returns the same RunView and honestly labels stored state in Turkish pipe output', async () => {
    const f = await fixture(); const { store } = await openConfiguredAttemptStore(f.project, f.options);
    try { await admitRunAttempts(store, [{ runId: 'r', scopeId: 's', taskId: 't', attemptId: 'a', layoutRevision: 'l', generation: 1 }]); } finally { store.close(); }
    await f.policy(['r', 'missing']);
    const options = { cwd: f.project, env: cliChildEnv({ ...f.options.env, NO_COLOR: '1' }) };
    const args = ['run', 'inspect', '--scope', 's', '--id', 'r'];
    const cliStarted = Date.now(), cliResult = await exec(process.execPath, [cli, ...args, '--json'], options), cliEnded = Date.now();
    const sdkStarted = Date.now();
    const sdkResult = await exec(process.execPath, ['--input-type=module', '-e',
      "const {inspectRun}=await import(process.argv[1]); console.log(JSON.stringify(await inspectRun(process.cwd(),{schemaVersion:1,scopeId:'s',runId:'r'})))", sdk], options);
    const sdkEnded = Date.now(), cliView = JSON.parse(cliResult.stdout), sdkView = JSON.parse(sdkResult.stdout);
    for (const [view, started, ended] of [[cliView, cliStarted, cliEnded], [sdkView, sdkStarted, sdkEnded]] as const) {
      expect(view.observation.observedAt).toBeGreaterThanOrEqual(started);
      expect(view.observation.observedAt).toBeLessThanOrEqual(ended);
      expect(view.observation.attempts).toMatchObject([{ slot: 'held', stopReason: 'unknown', delivery: null }]);
      const { observedAtMs, validUntilMs, ...diagnostic } = view.progression;
      expect(diagnostic).toEqual({ schemaVersion: 1, scopeId: 's', runId: 'r', revision: 1, state: 'unknown', actorClass: 'ai', reason: 'POLICY_DENIED',
        session: 'unknown', suspended: false, parkUnavailable: false, missing: [] });
      expect(observedAtMs).toBeGreaterThanOrEqual(started); expect(observedAtMs).toBeLessThanOrEqual(ended); expect(validUntilMs).toBe(observedAtMs);
      view.progression = { ...diagnostic, observedAtMs: 0, validUntilMs: 0 };
    }
    expect(atSameRunObservation(cliView)).toEqual(atSameRunObservation(sdkView));
    expect(JSON.parse(cliResult.stdout).run.tasks[0].phase).toBe('active');
    const human = await exec(process.execPath, [cli, ...args, '--lang', 'tr'], options);
    expect(human.stdout).toContain('canlı durum değil'); expect(human.stdout).toContain('Etkin'); expect(human.stdout).not.toContain('\u001b[');
    const english = await exec(process.execPath, [cli, ...args, '--lang', 'en'], options);
    expect(english.stdout).toContain('recorded revision'); expect(english.stdout).toContain('Cancellation: no request recorded.');
    await expect(exec(process.execPath, [cli, 'run', 'inspect', '--scope', 's', '--id', 'missing', '--lang', 'en'], options))
      .rejects.toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('No recorded Run found: missing.') });
    await expect(exec(process.execPath, [cli, 'run', 'inspect', '--scope', 's', '--id', 'missing', '--json'], options))
      .rejects.toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('RUN_NOT_FOUND') });
    await f.policy([]); await expect(exec(process.execPath, [cli, ...args, '--json'], options)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('POLICY_DENIED') });
    await expect(exec(process.execPath, [cli, ...args, '--id', 'duplicate'], options)).rejects.toMatchObject({ code: 2 });
    await expect(exec(process.execPath, [cli, 'run', 'cancel'], options)).rejects.toMatchObject({ code: 2 });
  });
});
