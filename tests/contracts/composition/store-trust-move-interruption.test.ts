import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installation, PHRASE, storeUpgradeCase, type Installation, type Project } from '../support/store-upgrade.js';
import { cli, succeed } from '../support/store-person.js';
import { ADOPT, stateOf, trustOf } from '../support/store-interruptions.js';
import { arrive, dies, identityFile, relocated } from '../support/store-move.js';

// The move of store-trust-move.test.ts, stopped at every single change it makes.
const host = vi.hoisted(() => ({ id: 'c'.repeat(32) }));
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => {
  const real = (await import('../support/store-crash.js')).interruptible(await original());
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] !== '/etc/machine-id') return real.readFile(...args);
    return host.id;
  }) as typeof real.readFile };
});
storeUpgradeCase();
const left: string[] = [];
afterEach(async () => { host.id = 'c'.repeat(32); for (const path of left.splice(0)) await rm(path, { recursive: true, force: true }); });
const newComputer = async (f: Installation) => { left.push(await arrive(f)); host.id = 'd'.repeat(32); };
const adopted = async () => { const f = await installation({ files: 'pair', ledger: 'new' }); await succeed(f, ADOPT); return f; };
const works = async (p: Project, name: string) => { await (await p.open(p.scope)).set(name, name + '-value'); expect(await (await p.open(p.scope)).get(name)).toBe(name + '-value'); expect(await (await p.open(p.scope)).get('BACKUP_PASSPHRASE')).toBe(PHRASE); };

describe.skipIf(process.platform !== 'linux')('a move that stops at any point', () => {
  it.each([['the same path', 0], ['the same path', 1], ['another path', 0], ['another path', 1]] as const)('%s, half %i: the same command finishes it, with every key and no second record', async (path, half) => {
    let cuts = 0;
    for (let at = half, done = false; !done; at += 2) {
      const f = await adopted(); await newComputer(f); const p = path === 'another path' ? await relocated(f, join(f.base, 'elsewhere')) : f;
      done = await dies([trustOf(p), p.global, dirname(identityFile(p))], at, () => cli(p, ADOPT)); if (!done) cuts++;
      if (!done) { const again = await succeed(p, ADOPT); expect(again.cards.length, `cut ${at}`).toBeLessThan(2); }
      await works(p, 'FIRST'); expect((await stateOf(p)).owners, `cut ${at}`).toHaveLength(1);
    }
    // The same path takes seven changes, shared by the halves: the identity record's four and the signed record's three.
    expect(cuts).toBe(path === 'another path' ? 7 : 4 - half);
  }, 150_000);
});
