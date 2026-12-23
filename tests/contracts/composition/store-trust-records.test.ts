import { readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import * as files from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import * as platform from '#platform/index.js';
import { retainStoreAudit } from '#composition/core/root/index.js';
import { resolveConfiguredInstallationIdentity } from '#composition/core/scoped-request/index.js';
import { CURRENT_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { attach, installation, PHRASE, refusal, resign, storeUpgradeCase } from '../support/store-upgrade.js';
import { cli, succeed, untilStarted } from '../support/store-person.js';
import { crash } from '../support/store-crash.js';
import { ADOPT, closedStore, EMPTY, save, stateOf, trustOf } from '../support/store-interruptions.js';

// What an unreadable file, a full record, a transfer that stops, many decisions, several scopes and an attached project do to the store decision, with the real commands.
storeUpgradeCase();
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => (await import('../support/store-crash.js')).interruptible(await original()));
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
  it('many decisions of one kind and an interrupted empty start reach the ledger one by one, each under its own event', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' }); await succeed(f, ADOPT);
    for (let turn = 0; turn < 24; turn++) await succeed(f, ...save(`value-${turn}`));
    const ids = async () => (await stateOf(f)).audits!.map(row => row.event.eventId), before = await ids(); expect(before).toHaveLength(25);
    await writeFile(join(f.global, 'secrets.sealed.json'), '{}');
    // Every stop of the empty start in turn, all on this one record: whatever was carried over twice would be counted twice.
    let at = 0; crash.within = path => [trustOf(f), f.global, dirname(f.receipt)].some(root => path === root || path.startsWith(root + '/'));
    for (;; at++) { crash.at = at; crash.count = 0; await cli(f, EMPTY).catch(() => null); if (crash.count <= at) break; }
    crash.within = null; crash.at = Infinity; expect(at).toBeGreaterThan(5); await succeed(f, ...save());
    const waiting = await ids(); expect(new Set(waiting).size).toBe(waiting.length); for (const id of before) expect(waiting).toContain(id);
    expect((await stateOf(f)).audits!.every(row => ['store-trust', 'secret-change'].includes(row.event.subject.kind))).toBe(true);
    const { service } = await untilStarted(f), stored = await f.eventIds(); for (const id of waiting) expect(stored.filter(row => row === id)).toHaveLength(1);
    expect((await stateOf(f)).audits ?? []).toEqual([]); await f.stop(service);
  }, 120_000);
  // How full the record is when the person arrives: rows of projects that are gone, so nothing but a bound of their own can limit them.
  const full = { 'refusals full': [256, 0], 'other changes full': [0, 64], 'both full, many passphrase changes': [256, 64, 700] } as const;
  it.each(Object.entries(full))('%s: a refusal stays a refusal, another change names its way out, and no recovery step stops', async (_name, [refusals, others, saved = 0]) => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', scopes: ['scope', 'second', 'third'] }), policy = platform.productResourcePath(f.layout, 'policy');
    await succeed(f, ADOPT); await succeed(f, ...save('first'));
    const row = (await stateOf(f)).audits!.at(-1)!, subject = row.event.subject as unknown as { decision: object };
    const made = (kind: string, change: object) => ({ project: platform.sha256('gone ' + kind), event: { ...row.event, eventId: randomUUID(), subject: { ...subject, ...change } } }) as unknown as typeof row;
    await resign(f, state => { (state['audits'] as unknown[]).push(
      ...Array.from({ length: refusals }, (_, index) => made('refusal ' + index, { name: 'NAME_' + index, decision: { ...subject.decision, effect: 'deny' } })),
      ...Array.from({ length: others }, (_, index) => made('other ' + index, { name: 'NAME_' + index })), ...Array.from({ length: saved }, (_, index) => made('saved ' + index, {}))); });
    const ids = async () => (await stateOf(f)).audits!.map(item => item.event.eventId), before = await ids(), config = await platform.loadConfig(f.root, { env: f.env, force: true });
    const retain = (change: object) => retainStoreAudit(config, { env: f.env }, made('x', change).event as never);
    if (others) {
      const stopped = await retain({ name: 'OTHER' }).catch(error => error); expect(stopped).toMatchObject(refusal('audits-full'));
      for (const locale of ['en', 'tr'] as const) expect(stopped.localize(locale).message).toContain('deckent');
      await expect(retain({ kind: 'secret-change', action: 'delete', name: 'BACKUP_PASSPHRASE' })).rejects.toMatchObject(refusal('audits-full'));
    }
    if (refusals) {
      const granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { resource: { kind: string } }[] };
      await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(item => item.resource.kind !== 'secret') }));
      const denied = await cli(f, [...save()[0]], { value: 'denied' }); expect(denied.exit).not.toBe(0); expect(denied.text).toContain('SECRET_CHANGE_DENIED'); await writeFile(policy, granted);
    }
    expect(await ids()).toEqual(before); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe('first');
    // Every recovery step, from every scope: saving the passphrase, adopting again after a lost receipt, starting empty after a lost store.
    for (const scope of ['scope', 'second', 'third']) await succeed(f, ...save('again', scope));
    await unlink(f.receipt); await succeed(f, ADOPT); await writeFile(join(f.global, 'secrets.sealed.json'), '{}'); await succeed(f, EMPTY); await succeed(f, ...save());
    const waiting = await ids(); expect(waiting.slice(0, before.length)).toEqual(before); expect(waiting).toHaveLength(before.length + 6); expect(new Set(waiting).size).toBe(waiting.length);
    const { service, walked } = await untilStarted(f); expect(walked).toEqual([]);
    const stored = [...await f.eventIds(), ...await f.eventIds('second'), ...await f.eventIds('third')], left = await ids();
    for (const id of waiting) expect([...stored, ...left].filter(item => item === id)).toHaveLength(1);
    expect(left).toHaveLength(refusals + others + saved); await f.stop(service);
  }, 120_000);
  it('a transfer that stops between the ledger and the machine record is finished by the next start, each event once', async () => {
    let cuts = 0;
    for (let at = 0, finished = false; !finished; at++) {
      const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', scopes: ['scope', 'second'] });
      await succeed(f, ADOPT); await succeed(f, ...save('first', 'second')); await succeed(f, ...save()); const ids = (await stateOf(f)).audits!.map(row => row.event.eventId); expect(ids).toHaveLength(3);
      const stored = async () => [...await f.eventIds(), ...await f.eventIds('second')].filter(id => ids.includes(id)), waiting = async () => (await stateOf(f)).audits?.map(row => row.event.eventId) ?? [];
      crash.within = path => path === trustOf(f) || path.startsWith(trustOf(f) + '/'); crash.at = at; crash.count = 0;
      const first = await f.start().catch(() => null); finished = crash.count <= at; crash.within = null; crash.at = Infinity;
      if (first) await f.stop(first);
      if (!finished) { cuts++; expect(new Set([...await stored(), ...await waiting()]), `cut ${at}`).toEqual(new Set(ids)); }
      // The cut this case is about: already in the ledger, still in the machine record.
      if (at === 0) { expect((await stored()).sort()).toEqual([...ids].sort()); expect(await waiting()).toEqual(ids); }
      await f.stop(await f.start()); expect((await stored()).sort(), `cut ${at}`).toEqual([...ids].sort()); expect(await waiting(), `cut ${at}`).toEqual([]);
    }
    expect(cuts).toBeGreaterThan(0);
  }, 120_000);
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
