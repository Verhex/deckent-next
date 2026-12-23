import { readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import * as files from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import * as platform from '#platform/index.js';
import { resolveConfiguredInstallationIdentity } from '#composition/core/scoped-request/index.js';
import { CURRENT_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { attach, installation, PHRASE, resign, STORE, storeUpgradeCase, type Installation, type Project } from '../support/store-upgrade.js';
import { cli, named, succeed, untilStarted } from '../support/store-person.js';

// What an interruption, an unreadable file, many decisions, several scopes and an attached project do to the store decision, with the real commands.
storeUpgradeCase();
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
/** The process "dies" before the n-th change of the trust record, the store or the receipt: that change and every later one fails. */
const crash = vi.hoisted(() => ({ within: null as null | ((path: string) => boolean), at: Infinity, count: 0 }));
vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const step = (path: unknown) => {
    if (!crash.within || String(path).includes('.write-lock')) return; // a dead process's lock is recovered by its own tested rule
    let at = String(path); try { at = join(realpathSync(dirname(at)), basename(at)); } catch { /* its folder does not exist */ }
    if (crash.within(at) && ++crash.count > crash.at) throw new Error('interrupted');
  };
  const changes = <T extends (path: never, ...rest: never[]) => unknown>(work: T) => (async (...args: Parameters<T>) => { step(args[0]); return await work(...args); }) as unknown as T;
  return { ...real, rename: changes(real.rename as never), mkdir: changes(real.mkdir as never), unlink: changes(real.unlink as never), link: changes(real.link as never),
    open: (async (path: string, flags?: string | number, mode?: number) => {
      if (typeof flags === 'string' ? /[wa+]/u.test(flags) : ((flags ?? 0) & 0o103) !== 0) step(path);
      return real.open(path, flags, mode);
    }) as typeof real.open };
});

type State = { place: string; owners: { installation: string; path: string }[]; audits: { project: string; event: { eventId: string; subject: { kind: string; count?: number } } }[] | null };
const stateOf = async (f: Pick<Installation, 'journal'>) => (JSON.parse(await readFile(f.journal, 'utf8')) as { state: State }).state;
const trustOf = (f: Pick<Installation, 'machine'>) => join(f.machine, '.deckent-trust');
const ENV = 'core.secret-store.env@1';
const SWITCH = ['secret', 'store', '--to', STORE, '--scope', 'scope'], ADOPT = ['secret', 'store', 'adopt', '--scope', 'scope'], EMPTY = ['secret', 'store', 'start-empty', '--scope', 'scope'];
const save = (value = PHRASE, scope = 'scope') => [['secret', 'set', 'BACKUP_PASSPHRASE', '--main', '--scope', scope], { value }] as const;
const ATTACHED = [...ADOPT.slice(0, -1), 'attached'];
/** The adopted store with a decision and a key change that still wait for the old ledger, then the loss that closes it. */
async function closedStore(loss: 'content' | 'place' | 'receipt and content', scopes?: string[]) {
  const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', ...scopes ? { scopes } : {} });
  await succeed(f, ADOPT); await succeed(f, ...save());
  const ids = (await stateOf(f)).audits!.map(row => row.event.eventId); expect(ids).toHaveLength(2);
  if (loss === 'place') await resign(f, state => { state['place'] = 'f'.repeat(64); });
  else await writeFile(join(f.global, 'secrets.sealed.json'), '{}');
  if (loss === 'receipt and content') await unlink(f.receipt);
  return { f, p: f as Project, ids };
}
const journeys: Record<string, { ready: () => Promise<{ f: Installation; p: Project; ids: string[]; running?: Awaited<ReturnType<Project['start']>> }>; command: string[]; again?: string[]; left?: true; never?: true }> = {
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
describe.skipIf(process.platform !== 'linux')('an interruption before or after any single change', () => {
  it.each(Object.entries(journeys).map(([name, journey], row) => [name, journey, row] as const))('%s: the named command goes on, no audit record is lost and left content stays closed', async (_name, { ready, command, again = command, left, never }, row) => {
    let cuts = 0;
    // Every eighth place, shifted per decision; DECKENT_TEST_FULL_MATRIX=1 stops at every one.
    const every = process.env['DECKENT_TEST_FULL_MATRIX'] === '1' ? 1 : 8;
    for (let at = row % every, finished = false; !finished; at += every) {
      const { f, p, ids, running } = await ready(), old = await stateOf(f).then(state => state.audits?.map(row => row.event.eventId) ?? [], () => []);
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
      const stored = [...await f.eventIds(), ...await p.eventIds(p.scope), ...await p.eventIds('second')];
      for (const id of kept) expect(stored, `cut ${at}`).toContain(id);
      expect((await stateOf(p)).audits ?? [], `cut ${at}`).toEqual([]);
      // The decision itself is on record, whichever scope finished it.
      expect([...await p.decisions(p.scope), ...await p.decisions('second')].length, `cut ${at}`).toBeGreaterThan(0);
      await p.stop(service);
    }
    expect(cuts * every).toBeGreaterThan(5);
  }, 600_000);
});
describe.skipIf(process.platform !== 'linux')('waiting audit records', () => {
  it.each(['record', 'prepared folder', 'store file'] as const)('a %s that cannot be read stops the decision; nothing moves and nothing is taken for "no records"', async which => {
    const { f, ids } = await closedStore('content');
    let path = which === 'store file' ? join(f.global, 'secrets.sealed.json') : f.journal;
    if (which === 'prepared folder') {
      const left = dirname(f.journal) + '.00000000-0000-4000-8000-000000000000'; await rename(dirname(f.journal), left); path = join(left, basename(f.journal));
    }
    const before = [await readdir(f.global), await readdir(trustOf(f))]; await files.chmod(path, 0o000);
    const refused = await cli(f, EMPTY); expect(refused.exit).not.toBe(0); expect(refused.text).toContain('could not be read'); expect(refused.cards).toEqual([]);
    expect([await readdir(f.global), await readdir(trustOf(f))]).toEqual(before);
    await files.chmod(path, 0o600); await succeed(f, EMPTY);
    const { service } = await untilStarted(f); const stored = await f.eventIds(); for (const id of ids) expect(stored).toContain(id); await f.stop(service);
  });
  it('a signed record of another place gives its audit records, never its trust; an unsigned one gives nothing and the card says so', async () => {
    const { f, ids } = await closedStore('place'), { owners } = await stateOf(f);
    await resign(f, state => { (state['owners'] as { installation: string }[])[0]!.installation = 'e'.repeat(64); });
    await succeed(f, EMPTY); const state = await stateOf(f);
    expect(state.owners).toEqual(owners); expect(state.audits!.slice(0, 2).map(row => row.event.eventId)).toEqual(ids);
    await writeFile(f.journal, '{}'); expect(await f.review(false, 'start-empty')).toBe('cancelled'); expect(f.seen.at(-1)).toMatchObject({ unproven: true });
  });
  it('a passphrase changed any number of times before the upgrade is still the one the required backup reads', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' }); await succeed(f, ADOPT);
    for (let turn = 0; turn < 20; turn++) await succeed(f, ...save(`value-${turn}`));
    await succeed(f, ...save()); const { service, walked } = await untilStarted(f);
    expect(walked).toEqual([]); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE); await f.stop(service);
  }, 120_000);
  it('refusals of projects that never start leave room for the commands the required backup needs', async () => {
    const f = await installation({ files: 'none', ledger: 'old', backup: 'before-upgrade' }), policy = platform.productResourcePath(f.layout, 'policy'); await succeed(f, ADOPT);
    const granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { resource: { kind: string } }[] };
    const refuse = async () => {
      await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(row => row.resource.kind !== 'secret') }));
      const done = await cli(f, [...save()[0]], { value: PHRASE }); expect(done.exit).not.toBe(0); await writeFile(policy, granted);
    };
    await refuse();
    // 191 more refusals, each of a project that is gone, so none of them can be folded or started.
    await resign(f, state => {
      const rows = state['audits'] as NonNullable<State['audits']>, row = rows.find(item => 'decision' in item.event.subject)!;
      for (let index = 0; rows.length < 192; index++) rows.push({ project: platform.sha256('gone' + index), event: { ...row.event, eventId: `gone-${index}` } });
    });
    const second = platform.sha256('one more'); await resign(f, state => { const rows = state['audits'] as NonNullable<State['audits']>; rows[1] = { ...rows[1]!, project: second }; });
    await refuse(); expect((await stateOf(f)).audits).toHaveLength(192);
    const { service, walked } = await untilStarted(f); expect(walked).toEqual(['secret set BACKUP_PASSPHRASE']); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    await f.stop(service);
  }, 120_000);
  it('a record full of different decisions of other projects names its way out: starting one of those projects makes room', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), p = await attach(f, { ledger: 'old' }); await succeed(p, ATTACHED);
    const project = (await stateOf(f)).audits![0]!.project, db = new DatabaseSync(f.ledger); await f.stop(await f.start()); db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close();
    const settings = JSON.parse(await readFile(f.layout.bootstrapConfigPath, 'utf8')) as object; await writeFile(f.layout.bootstrapConfigPath, JSON.stringify({ ...settings, backup: { schedule: 'before-upgrade', retention: 3 } }));
    await succeed(f, ...save('first'));
    await resign(f, state => {
      const rows = state['audits'] as NonNullable<State['audits']>, row = rows.at(-1)!;
      for (let index = 0; rows.length < 256; index++) rows.push({ project: index < 12 ? project : platform.sha256('p' + index % 40), event: { ...row.event, eventId: `other-${index}`, ...index < 12 ? { scopeId: 'attached' } : {}, subject: { ...row.event.subject, name: `NAME_${index}` } } as typeof row.event });
    });
    const full = await cli(f, [...save()[0]], { value: PHRASE }); expect(full.exit).not.toBe(0); expect(full.text).toContain('Start the deckent service once in each project');
    // The attached project can start only after its source; the store is open, so the source's own required backup already has its passphrase.
    const source = await untilStarted(f), own = await untilStarted(p); expect([source.walked, own.walked]).toEqual([[], []]);
    await succeed(f, ...save()); expect((await stateOf(f)).audits!.some(row => row.project === project)).toBe(false);
    await p.stop(own.service); await f.stop(source.service);
  }, 120_000);
  it('any number of repeated changes, denials and other projects never stops the required backup or its recovery commands', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', scopes: ['scope', 'second'] }), policy = platform.productResourcePath(f.layout, 'policy');
    await succeed(f, ADOPT); await succeed(f, ...save('first'));
    // Fifteen other projects fill the rest of the record with their own repeats.
    await resign(f, state => {
      const rows = state['audits'] as State['audits']; const row = rows!.at(-1)!;
      for (let index = 0; rows!.length < 255; index++) rows!.push({ project: platform.sha256('p' + index % 15), event: { ...row.event, eventId: `other-${index}` } });
    });
    const granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { resource: { kind: string } }[] };
    for (let turn = 0; turn < 24; turn++) {
      const denied = turn % 3 === 0; if (denied) await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(row => row.resource.kind !== 'secret') }));
      const done = await cli(f, [...save()[0].slice(0, -1), turn % 2 ? 'second' : 'scope'], { value: `value-${turn}` });
      expect(done.exit === 0, done.text).toBe(!denied); if (denied) await writeFile(policy, granted);
    }
    await succeed(f, ...save()); const { audits } = await stateOf(f), own = (await stateOf(f)).audits!.filter(row => !row.event.eventId.startsWith('other-') && row.event.subject.kind);
    expect(audits!.length).toBeLessThanOrEqual(256); expect((await stat(f.journal)).size).toBeLessThan(1_048_576);
    const counted = (rows: { subject: { kind: string; count?: number } }[]) => rows.reduce((sum, row) => sum + (row.subject.count ?? 1), 0);
    expect(own.some(row => row.event.subject.kind === 'repeated-decision')).toBe(true);
    const project = own[0]!.project, mine = audits!.filter(row => row.project === project), { service } = await untilStarted(f);
    expect(counted(mine.map(row => row.event))).toBe(27);
    const stored = [...await f.eventIds('scope'), ...await f.eventIds('second')]; for (const row of mine) expect(stored).toContain(row.event.eventId);
    // Other projects' records stay for their own ledgers, with every repeat still counted.
    const rest = (await stateOf(f)).audits!; expect(rest.some(row => row.project === project)).toBe(false); expect(counted(rest.map(row => row.event))).toBe(253);
    await f.stop(service);
  }, 300_000);
});
describe.skipIf(process.platform !== 'linux')('one decision for one installation', () => {
  it('serves every scope after a decision in any one, while policy still decides per scope', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', scopes: ['scope', 'second'] }), policy = platform.productResourcePath(f.layout, 'policy');
    await succeed(f, [...ADOPT.slice(0, -1), 'second']);
    // The required backup runs in the service's scope and reads the passphrase the other scope opened.
    const service = await f.start(); expect(f.version()).toBe(CURRENT_LEDGER_VERSION); expect(await f.decisions('second')).toEqual(['upgrade']); expect(await f.decisions('scope')).toEqual([]);
    const document = JSON.parse(await readFile(policy, 'utf8')) as { grants: { resource: { kind: string }; scopes: unknown }[] };
    await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.map(row => row.resource.kind === 'secret' ? { ...row, scopes: ['scope'] } : row) }));
    await succeed(f, ['secret', 'set', 'GOAL', '--main', '--scope', 'scope'], { value: 'reached' });
    const denied = await cli(f, ['secret', 'set', 'GOAL', '--main', '--scope', 'second'], { value: 'changed' }); expect(denied.exit, denied.text).not.toBe(0);
    expect(await (await f.open('scope')).get('GOAL')).toBe('reached'); await f.stop(service);
  });
  it('serves an attached project; its waiting audit records reach only its own ledger', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), p = await attach(f, { ledger: 'old', backup: 'before-upgrade' });
    await expect(p.start()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await succeed(p, ['secret', 'store', 'adopt', '--scope', 'attached']);
    const first = await f.start(); expect(await f.review()).toBe('current'); expect(await f.decisions()).toEqual([]); expect(await p.waiting()).toBe(1);
    const second = await p.start(); expect(await p.decisions()).toEqual(['upgrade']); expect(await p.waiting()).toBe(0); expect(await f.decisions()).toEqual([]);
    expect((await stateOf(f)).owners).toHaveLength(1); await p.stop(second); await f.stop(first);
  });
  it('an attached project whose source still waits for its own upgrade names that step first; nothing is decided before it', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), p = await attach(f, { ledger: 'old', backup: 'before-upgrade' }), db = new DatabaseSync(f.ledger);
    db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close();
    const refused = await cli(p, ['secret', 'store', 'adopt', '--scope', 'attached']); expect(refused.exit).not.toBe(0); expect(refused.cards).toEqual([]);
    expect(refused.text).toContain('first start the service once in the source project folder (deckent runtime restart)');
    const source = await untilStarted(f), own = await untilStarted(p); expect(source.walked).toEqual([]); expect(own.walked).toEqual(['secret store adopt']);
    await f.stop(source.service); await p.stop(own.service);
  });
  it('a really moved installation says so first, then joins with its keys', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await succeed(f, ADOPT); await f.stop(await f.start());
    const path = f.layout.bootstrapConfigPath, config = JSON.parse(await readFile(path, 'utf8')) as object, data = f.data + '-moved';
    await rename(f.data, data); await writeFile(path, JSON.stringify({ ...config, layout: { root: data } }));
    const stopped = await cli(f, ADOPT); expect(stopped.exit).not.toBe(0); expect(stopped.text).toContain('init identity --keep');
    platform.clearConfigCache(); await resolveConfiguredInstallationIdentity(f.root, 'keep', { env: f.env });
    await succeed(f, ADOPT); const store = await f.open(); expect((await stateOf(f)).owners).toMatchObject([{ path: data }]);
    expect(await store.get('BACKUP_PASSPHRASE')).toBe(PHRASE);
  });
});
