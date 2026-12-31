import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readHeadlessCredits } from '#adapters/core/native-cli-account/index.js';
import * as gateway from '#adapters/core/native-connection/index.js';
import { nativeCliHeadlessDefinitionSchema } from '#adapters/core/native-cli-headless/index.js';
import * as runner from '#adapters/core/process-runner/index.js';
import { connection, cleanupConnections, testIsolation } from '../../fixtures/native-headless/connection.js';
import { CODEX_FAMILY } from '../../fixtures/native-headless/codex.js';
import { fakeAccount, limits, emptyCredits } from '../../fixtures/native-headless/account.js';

afterEach(async () => { vi.restoreAllMocks(); await cleanupConnections(); });
async function probe() {
  const { profile } = await connection();
  const definition = nativeCliHeadlessDefinitionSchema.parse(profile.adapter.definition);
  const { executable, configDir, stateDir } = definition;
  await mkdir(stateDir, { mode: 0o700 });
  const controller = new AbortController();
  const read = async (result: unknown, mode?: string) => {
    await fakeAccount(executable, configDir, result, mode);
    return readHeadlessCredits(definition, CODEX_FAMILY, testIsolation, controller.signal);
  };
  return { read, controller, configDir, stateDir };
}

describe.skipIf((await testIsolation()).status !== 'available')('isolated account read', () => {
  it('opens SQLite on three consecutive reads without leaving files in the login or private run directories', async () => {
    const f = await probe(), before = await readdir(f.configDir), run = vi.spyOn(runner, 'runNodeProcess');
    for (let i = 0; i < 3; i++) {
      expect.soft(await f.read(limits()), `read ${i + 1}`).toEqual(emptyCredits);
      const [command] = run.mock.calls[i]!;
      expect.soft(command.env['CODEX_SQLITE_HOME']).toBe(command.cwd);
      expect.soft(await readdir(f.configDir)).toEqual(before);
      expect.soft((await readdir(f.stateDir)).filter(name => name.startsWith('credits-'))).toEqual([]);
    }
  }, 15000);

  it('projects just two flags across all limits and keeps private bytes out of process evidence', async () => {
    const f = await probe(), run = vi.spyOn(runner, 'runNodeProcess');
    const kill = vi.spyOn(process, 'kill');
    const main = { rateLimits: { credits: { ...emptyCredits, balance: 'private' }, planType: 'plus' }, accountId: 'private' };
    expect(await f.read({ ...main, rateLimitsByLimitId: null })).toEqual(emptyCredits);
    expect(await f.read({ ...main, rateLimitsByLimitId: { first: main.rateLimits, second: limits().rateLimits } })).toEqual(emptyCredits);
    for (const flags of [{ ...emptyCredits, hasCredits: true }, { ...emptyCredits, unlimited: true }]) {
      expect(await f.read(limits(flags))).toEqual(flags);
      expect(await f.read({ ...main, rateLimitsByLimitId: { other: limits(flags).rateLimits } })).toEqual(flags);
    }
    expect(kill.mock.calls.filter(([pid, signal]) => pid < 0 && signal === 'SIGKILL')).toHaveLength(6);
    for (const result of run.mock.results) expect(await result.value).toMatchObject({ stdoutBase64: '', stderrBase64: '' });
    expect((await readdir(f.stateDir)).filter(name => name.startsWith('credits-'))).toEqual([]);
  }, 20000);

  it('holds on missing, malformed or ambiguous evidence and transport failures', async () => {
    const f = await probe();
    for (const result of [{}, { rateLimits: {} }, limits(null), limits({ hasCredits: false }), limits({ ...emptyCredits, unlimited: 0 }),
      { ...limits(), rateLimitsByLimitId: [] }, { ...limits(), rateLimitsByLimitId: { first: limits().rateLimits, other: { credits: null } } },
      { ...limits(), rateLimitsByAccount: {} }]) expect(await f.read(result)).toBeNull();
    for (const mode of ['error', 'wrong', 'broken', 'partial', 'big', 'combined', 'exit', 'home', 'duplicate', 'utf8'])
      expect(await f.read(limits(), mode), mode).toBeNull();
  }, 30000);

  it('discards a valid reply when gateway cleanup fails', async () => {
    const f = await probe(), open = gateway.openNativeEgressGateway, failed = vi.fn();
    vi.spyOn(gateway, 'openNativeEgressGateway').mockImplementationOnce(async input => {
      const opened = await open(input);
      return { ...opened, async close() { await opened.close(); failed(); throw new Error('fixture gateway cleanup failure'); } };
    });
    expect(await f.read(limits())).toBeNull();
    expect(failed).toHaveBeenCalledOnce();
  });

  it('bounds a stalled server at ten seconds', async () => {
    const f = await probe(), kill = vi.spyOn(process, 'kill'), start = performance.now();
    expect(await f.read(limits(), 'stall')).toBeNull();
    expect(existsSync(join(f.configDir, 'seen'))).toBe(true);
    expect(performance.now() - start).toBeGreaterThanOrEqual(9900);
    expect(performance.now() - start).toBeLessThan(11000);
    expect(kill.mock.calls.filter(([pid]) => pid < 0).map(([, signal]) => signal)).toEqual(['SIGINT', 'SIGKILL']);
  }, 15000);

  it('cancels during the exchange, releases the login and refuses a cancelled start', async () => {
    const f = await probe(), run = vi.spyOn(runner, 'runNodeProcess');
    const kill = vi.spyOn(process, 'kill');
    const pending = f.read(limits(), 'stall');
    await vi.waitFor(() => expect(existsSync(join(f.configDir, 'seen'))).toBe(true), { timeout: 5000 });
    f.controller.abort();
    expect(await pending).toBeNull();
    expect(await f.read(limits())).toBeNull();
    expect(run).toHaveBeenCalledOnce();
    expect(kill.mock.calls.filter(([pid]) => pid < 0).map(([, signal]) => signal)).toEqual(['SIGINT', 'SIGKILL']);
  }, 8000);
});
