import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectConfigTarget, withConfigTargetLock } from '#platform/core/config/index.js';
import { withConfigLayersLocked, withConfigWriteLock } from '#platform/index.js';

// Exercise the real cwd-bound fork on Linux too. The child still uses its native filesystem.
vi.mock('#platform/core/config/internal/target.js', async load => {
  const target = await load<typeof import('#platform/core/config/internal/target.js')>();
  return { ...target, nativePlatform: process.platform === 'linux' ? 'darwin' : process.platform };
});
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'config-child-')); roots.push(root);
  const project = join(root, '.deckent'), global = join(root, 'global');
  await mkdir(project); await mkdir(global);
  const path = join(project, 'config.json');
  return { root, env: { DECKENT_GLOBAL_HOME: global }, path, lock: path + '.write-lock' };
}

it('retains both directory locks while cancelled work unwinds', async () => {
  const { root, env, path, lock } = await fixture();
  const controller = new AbortController();
  let entered = false;
  await expect(withConfigLayersLocked(root, { env, signal: controller.signal }, async () => {
    controller.abort();
    await expect(withConfigWriteLock(path, async () => { entered = true; }, 250)).rejects.toMatchObject({ code: 'CONFIG_WRITE_LOCKED' });
    expect(await readdir(lock)).toEqual(['owner.json']);
    expect(await readdir(join(env.DECKENT_GLOBAL_HOME, 'config.json.write-lock'))).toEqual(['owner.json']);
  })).rejects.toMatchObject({ name: 'AbortError' });
  expect(entered).toBe(false);
  await withConfigWriteLock(path, async () => {}, 0);
});

it('loss of the outer directory worker aborts protected work before a durable effect', async () => {
  const { root, env, lock } = await fixture();
  const effect = join(root, 'effect');
  await expect(withConfigLayersLocked(root, { env }, async guard => {
    const { pid } = JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8'));
    expect(pid).not.toBe(process.pid);
    process.kill(pid, 'SIGKILL');
    await vi.waitFor(() => expect(guard.signal.aborted).toBe(true));
    await guard.assertHeld();
    await writeFile(effect, 'stale');
  })).rejects.toMatchObject({ code: 'CONFIG_READ_IO_HOLD' });
  await expect(readFile(effect)).rejects.toMatchObject({ code: 'ENOENT' });
});

vi.mock('#platform/core/common/index.js', async load => {
  const common = await load<typeof import('#platform/core/common/index.js')>();
  if (process.platform !== 'linux') return common;
  return { ...common, HOST_LIMITS_REGISTRY: { ...common.HOST_LIMITS_REGISTRY, configDirectoryReplyMs: 1000, configDirectoryStopMs: 500 } };
});

it('reports uncertainty when ownership disappears after a successful replacement', async () => {
  const { path, lock } = await fixture();
  await expect(withConfigTargetLock(await inspectConfigTarget(path), async writer => {
    await writer.publish({ document: { language: 'tr' } });
    await rename(lock, lock + '.lost');
  })).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ language: 'tr' });
});

it.skipIf(process.platform !== 'linux').each(['publish', 'outer loss'] as const)('bounds a stopped worker during %s', async phase => {
  const { root, env, path, lock } = await fixture();
  let rescue: ReturnType<typeof setTimeout> | undefined, rescued = false;
  const stop = async (directory: string) => {
    const { pid } = JSON.parse(await readFile(join(directory, 'owner.json'), 'utf8'));
    expect(pid).not.toBe(process.pid);
    process.kill(pid, 'SIGSTOP');
    rescue = setTimeout(() => { rescued = true; process.kill(pid, 'SIGKILL'); }, 5000);
  };
  try {
    if (phase === 'publish') {
      await expect(withConfigTargetLock(await inspectConfigTarget(path), async writer => {
        await stop(lock);
        await writer.publish({ document: { language: 'en' } });
      })).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
    } else {
      await expect(withConfigLayersLocked(root, { env }, async guard => {
        await stop(join(env.DECKENT_GLOBAL_HOME, 'config.json.write-lock'));
        process.kill(JSON.parse(await readFile(join(lock, 'owner.json'), 'utf8')).pid, 'SIGKILL');
        await vi.waitFor(() => expect(guard.signal.aborted).toBe(true));
      })).rejects.toMatchObject({ code: 'CONFIG_READ_IO_HOLD' });
    }
    expect(rescue).toBeDefined();
    expect(rescued).toBe(false);
  } finally { clearTimeout(rescue); }
});
