import { copyFile, readFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { attach, installation, PHRASE, resign, storeUpgradeCase, type Project } from '../support/store-upgrade.js';
import { ADOPT, stateOf, trustOf } from '../support/store-interruptions.js';
import { cli, succeed } from '../support/store-person.js';
import { crash } from '../support/store-crash.js';

// A key change that dies before each of its file changes. The next access goes on with the last complete content, without a person.
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => (await import('../support/store-crash.js')).interruptible(await original()));
storeUpgradeCase();
const LIST = ['secret', 'list', '--scope', 'scope'];
/** Runs `work` until the change number `at` of the record or the store, which never happens; whether all of it was done. */
async function dies(f: Awaited<ReturnType<typeof installation>>, at: number, work: () => Promise<unknown>) {
  const within = [trustOf(f), f.global];
  Object.assign(crash, { at, count: 0, within: (path: string) => within.some(root => path === root || path.startsWith(root + '/')) });
  await work().catch(() => null); const done = crash.count <= at;
  Object.assign(crash, { at: Infinity, within: null }); return done;
}
const pendingOf = async (f: Parameters<typeof stateOf>[0]) => (await stateOf(f) as unknown as { pending: unknown }).pending;
const open = async (p: Project, name = 'BACKUP_PASSPHRASE') => (await p.open(p.scope)).get(name);

describe.skipIf(process.platform !== 'linux')('a key change that stops at any point', () => {
  it('opens again by itself with the old or the new value, and the next change works', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await succeed(f, ADOPT);
    let cuts = 0, old = 0, value = PHRASE;
    for (let at = 0, done = false; !done; at++) {
      const next = `value-${at}`; done = await dies(f, at, async () => (await f.open()).set('BACKUP_PASSPHRASE', next));
      if (!done) cuts++;
      const now = await open(f); expect([value, next], `cut ${at}`).toContain(now); if (now === value) old++;
      expect(await pendingOf(f), `cut ${at}`).toBeNull(); value = now!;
      await (await f.open()).set('OTHER', next); expect(await open(f, 'OTHER')).toBe(next); expect(await open(f)).toBe(value);
    }
    expect(cuts).toBeGreaterThan(8); expect(old).toBeGreaterThan(5);
    expect((await cli(f, LIST)).cards).toEqual([]);
  }, 120_000);
  it('accepts only the exact content its signed record names as the previous one', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await succeed(f, ADOPT);
    const envelope = join(f.global, 'secrets.sealed.json'), [older, previous] = [f.base + '/older', f.base + '/previous'];
    await copyFile(envelope, older); await (await f.open()).set('BACKUP_PASSPHRASE', 'previous'); await copyFile(envelope, previous);
    // Dies right before the prepared file takes the name of the document.
    for (let at = 0; ; at++) { expect(at).toBeLessThan(40); await dies(f, at, async () => (await f.open()).set('BACKUP_PASSPHRASE', 'next')); if (await pendingOf(f)) break; }
    expect(await readFile(envelope)).toEqual(await readFile(previous));
    await copyFile(older, envelope); const signed = await readFile(f.journal, 'utf8');
    await expect(f.open().then(store => store.get('BACKUP_PASSPHRASE'))).rejects.toMatchObject({ params: { reason: 'binding-changed' } });
    const refused = await cli(f, ADOPT); expect(refused.exit).not.toBe(0); expect(refused.cards).toEqual([]); expect(await readFile(f.journal, 'utf8')).toBe(signed);
    await copyFile(previous, envelope); expect(await open(f)).toBe('previous'); expect(await pendingOf(f)).toBeNull();
    // A finished change leaves nothing to go back to.
    await (await f.open()).set('BACKUP_PASSPHRASE', 'finished'); await copyFile(previous, envelope);
    await expect(f.open().then(store => store.get('BACKUP_PASSPHRASE'))).rejects.toMatchObject({ params: { reason: 'binding-changed' } });
  }, 120_000);
  it('another installation and an attached project see the same content after the stop', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ files: 'pair', ledger: 'new', beside: f }); await succeed(f, ADOPT);
    const p = await attach(f);
    for (let at = 0; ; at++) { expect(at).toBeLessThan(40); await dies(f, at, async () => (await f.open()).set('BACKUP_PASSPHRASE', 'next')); if (await pendingOf(f)) break; }
    await succeed(second, ADOPT); expect(await open(second)).toBe(PHRASE); expect(await open(p)).toBe(PHRASE); expect(await open(f)).toBe(PHRASE);
  }, 120_000);
  it('the very first write asks its first-write card again while no file is there; a key alone stays refused', async () => {
    const f = await installation({ files: 'none', ledger: 'new' }); await succeed(f, ADOPT); const files = ['secrets.sealed.json', 'secrets.key'].map(name => join(f.global, name));
    for (const file of files) await unlink(file).catch(() => undefined);
    const never = { generation: 0, envelope: null, key: null, keyIdentity: null, binding: null };
    await resign(f, state => { Object.assign(state, { current: never, pending: 'initializing', publication: null }); });
    const again = await succeed(f, ADOPT); expect(again.cards).toHaveLength(1); await (await f.open()).set('BACKUP_PASSPHRASE', PHRASE); expect(await open(f)).toBe(PHRASE);
    for (const file of (await readdir(f.global)).filter(name => name === 'secrets.sealed.json')) await unlink(join(f.global, file));
    await resign(f, state => { Object.assign(state, { current: never, pending: 'initializing', publication: null }); });
    const refused = await cli(f, ADOPT); expect(refused.exit).not.toBe(0); expect(refused.cards).toEqual([]);
  }, 120_000);
});
