import { readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { attach, installation, PHRASE, resign, STORE, type Installation, type Project } from './store-upgrade.js';
import { cli, named, succeed, untilStarted } from './store-person.js';
import { crash } from './store-crash.js';

export type State = { place: string; owners: { installation: string; path: string }[]; audits: { project: string; event: { eventId: string; subject: { kind: string } } }[] | null };
export const stateOf = async (f: Pick<Installation, 'journal'>) => (JSON.parse(await readFile(f.journal, 'utf8')) as { state: State }).state;
export const trustOf = (f: Pick<Installation, 'machine'>) => join(f.machine, '.deckent-trust');
const ENV = 'core.secret-store.env@1';
const SWITCH = ['secret', 'store', '--to', STORE, '--scope', 'scope'];
export const ADOPT = ['secret', 'store', 'adopt', '--scope', 'scope'], EMPTY = ['secret', 'store', 'start-empty', '--scope', 'scope'];
export const save = (value = PHRASE, scope = 'scope') => [['secret', 'set', 'BACKUP_PASSPHRASE', '--main', '--scope', scope], { value }] as const;
const ATTACHED = [...ADOPT.slice(0, -1), 'attached'];
/** The adopted store with a decision and a key change that still wait for the old ledger, then the loss that closes it. */
export async function closedStore(loss: 'content' | 'place' | 'receipt and content', scopes?: string[]) {
  const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', ...scopes ? { scopes } : {} });
  await succeed(f, ADOPT); await succeed(f, ...save());
  const ids = (await stateOf(f)).audits!.map(row => row.event.eventId); expect(ids).toHaveLength(2);
  if (loss === 'place') await resign(f, state => { state['place'] = 'f'.repeat(64); });
  else await writeFile(join(f.global, 'secrets.sealed.json'), '{}');
  if (loss === 'receipt and content') await unlink(f.receipt);
  return { f, p: f as Project, ids };
}
const decisions: Record<string, { ready: () => Promise<{ f: Installation; p: Project; ids: string[]; running?: Awaited<ReturnType<Project['start']>> }>; command: string[]; again?: string[]; left?: true; never?: true }> = {
  'adopting the store': { ready: async () => { const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' }); return { f, p: f, ids: [] }; }, command: ADOPT },
  'adopting it in one scope, finished in the other': { ready: async () => { const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', scopes: ['scope', 'second'] }); return { f, p: f, ids: [] }; },
    command: [...ADOPT.slice(0, -1), 'second'], again: ADOPT },
  'the first empty start': { ready: async () => { const f = await installation({ files: 'none', ledger: 'old', backup: 'before-upgrade' }); return { f, p: f, ids: [] }; }, command: ADOPT, never: true },
  'joining from an attached project': { ready: async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await succeed(f, ADOPT);
    return { f, p: await attach(await installation({ files: 'pair', ledger: 'new', beside: f }), { ledger: 'old', backup: 'before-upgrade' }), ids: [] };
  }, command: ATTACHED },
  'leaving content behind from an attached project': { ready: async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), p = await attach(f, { ledger: 'old', backup: 'before-upgrade' });
    await succeed(p, ATTACHED); await succeed(p, ...save(PHRASE, 'attached')); const ids = (await stateOf(f)).audits!.map(row => row.event.eventId);
    await writeFile(join(f.global, 'secrets.sealed.json'), '{}'); return { f, p, ids };
  }, command: [...EMPTY.slice(0, -1), 'attached'], left: true },
  'moving to the store before the upgrade': { ready: async () => { const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', store: ENV }); return { f, p: f, ids: [] }; }, command: SWITCH },
  'moving to the store through the service': { ready: async () => { const f = await installation({ files: 'pair', ledger: 'new', store: ENV }); return { f, p: f, ids: [], running: await f.start() }; }, command: SWITCH },
  'joining the store': { ready: async () => {
    const f = await installation({ files: 'pair', ledger: 'old' }); await succeed(f, ADOPT);
    return { f, p: await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', beside: f }), ids: [] };
  }, command: ADOPT },
  'leaving changed content behind': { ready: () => closedStore('content'), command: EMPTY, left: true },
  'leaving a moved record behind': { ready: () => closedStore('place'), command: EMPTY, left: true },
  'leaving content without a receipt behind': { ready: () => closedStore('receipt and content'), command: EMPTY, left: true },
};
/** The audit events of one ledger, whatever version it still has. */
const recorded = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare('SELECT record FROM audit_events').all().map(row => (JSON.parse(String(row['record'])) as { event: { eventId: string } }).event.eventId); } finally { db.close(); }
};
/** Every `of`-th decision from `part` on; the test files share the rows, so none is left out. */
export function interruptions(part: number, of: number) {
  it.each(Object.entries(decisions).map(([name, journey], row) => [name, journey, row] as const).filter(([, , row]) => row % of === part))('%s: the named command goes on, no audit record is lost and left content stays closed', async (_name, { ready, command, again = command, left, never }, row) => {
    let cuts = 0;
    // Every eighth place, shifted per decision; DECKENT_TEST_FULL_MATRIX=1 stops at every one.
    const every = process.env['DECKENT_TEST_FULL_MATRIX'] === '1' ? 1 : 8;
    for (let at = row % every, finished = false; !finished; at += every) {
      const { f, p, ids, running } = await ready(), old = await stateOf(f).then(state => state.audits?.map(row => row.event.eventId) ?? [], () => []);
      const ledgers = [...new Set([f.ledger, p.ledger])], before = ledgers.map(recorded);
      const within = [trustOf(f), f.global, dirname(p.receipt)];
      crash.within = path => within.some(root => path === root || path.startsWith(root + '/')); crash.at = at; crash.count = 0;
      const first = await cli(p, command).catch(() => null); finished = crash.count <= at;
      // The next attempt may stop at the same place once more.
      if (!finished) { cuts++; crash.count = 0; await cli(p, again).catch(() => null); }
      crash.within = null; crash.at = Infinity;
      if (finished) expect(first?.exit, first?.text).toBe(0);
      if (left) expect(await (await p.open()).get('BACKUP_PASSPHRASE').catch(() => null), `cut ${at}`).not.toBe(PHRASE);
      // The same command goes on. Only a stop inside the very first file write names another one, and nothing was stored there yet.
      const done = await cli(p, again);
      if (done.exit) { expect(never, `cut ${at}\n${done.text}`).toBe(true); expect(named(done.text), done.text).toEqual(EMPTY); await succeed(p, EMPTY); }
      // No key is given up: what the store held is still there, unless it was left behind.
      if (!left && !never) expect(await (await p.open()).get('BACKUP_PASSPHRASE'), `cut ${at}`).toBe(PHRASE);
      if (left) expect(await (await p.open()).listNames(), `cut ${at}`).toEqual([]);
      // Every earlier decision is still in the signed record, once. The ledger then takes it; the first, the last and every sixth cut walk that far.
      const record = (await stateOf(p)).audits ?? [], kept = record.map(row => row.event.eventId);
      if (!running) for (const id of new Set([...ids, ...old])) expect(kept.filter(row => row === id), `cut ${at}`).toHaveLength(1);
      if (!finished && cuts % 6 !== 1) { if (running) await p.stop(running); continue; }
      const { service } = running ? { service: running } : await untilStarted(p); await succeed(p, ...save(PHRASE, p.scope));
      if (p !== f as Project) { const own = await untilStarted(f); await f.stop(own.service); }
      // Every event of before, in a ledger or waiting, is in one ledger exactly once: nothing lost, merged or repeated.
      const stored = ledgers.map(recorded), once = (ids: string[], among: string[]) => { for (const id of ids) expect(among.filter(row => row === id), `cut ${at}`).toHaveLength(1); };
      once(kept, stored.flat()); before.forEach((ids, ledger) => { once(ids, stored[ledger]!); });
      expect((await stateOf(p)).audits ?? [], `cut ${at}`).toEqual([]);
      // The decision itself is on record, whichever scope finished it.
      expect([...await p.decisions(p.scope), ...await p.decisions('second')].length, `cut ${at}`).toBeGreaterThan(0);
      await p.stop(service);
    }
    expect(cuts * every).toBeGreaterThan(5);
  }, 600_000);
}
