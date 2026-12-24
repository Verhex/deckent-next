import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import * as principal from '#adapters/core/local-principal/index.js';
import * as contract from '#adapters/core/contract/index.js';
import * as platform from '#platform/index.js';
import { withConfiguredSiwc } from '#composition/core/siwc/index.js';
import { SIWC_PROTOCOL } from '#adapters/core/provider-siwc/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { attach, installation, PHRASE, storeUpgradeCase, type Project } from '../support/store-upgrade.js';
import { legacyEnvelope } from '../support/sealed-codec.js';

// Who made the ChatGPT sign-in that already lies in the store when a person adopts it, and which identity source the installation is bound to.
const host = vi.hoisted(() => ({ boot: 0, machineId: undefined as string | null | undefined }));
/** The real location digest over a device number that a restart may change; the disk's own evidence has its own tests. */
vi.mock('#adapters/core/secret-store/internal/personal-host.js', async original => {
  const real = await original<typeof import('#adapters/core/secret-store/internal/personal-host.js')>(), { lstat, realpath } = await import('node:fs/promises');
  return { ...real, observePersonalStoreHost: async (root: string, uid: number) => {
    const at = await lstat(root), files = await Promise.all(['secrets.key', 'secrets.sealed.json'].map(name => real.personalPrivateFile(root + '/' + name, uid, Number.MAX_SAFE_INTEGER)));
    return { locationDigest: real.custodyDigest([await realpath(root), at.dev + host.boot, at.ino, at.uid]), keyIdentityDigest: files[0]?.identity ?? null, mountEvidenceDigest: 'd'.repeat(64), pairPresent: files.every(Boolean) };
  } };
});
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] !== '/etc/machine-id' || host.machineId === undefined) return real.readFile(...args);
    if (host.machineId === null) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    return host.machineId;
  }) as typeof real.readFile };
});
/** The provider's side only: browser, token exchange and identity. */
vi.mock('#adapters/core/provider-siwc/index.js', async original => ({ ...await original<typeof import('#adapters/core/provider-siwc/index.js')>(),
  createSiwcOAuthTransport: () => ({ exchange: async () => ({ accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh', idToken: 'synthetic-id',
    scopes: [...SIWC_PROTOCOL.identityScopes, ...SIWC_PROTOCOL.usageScopes], expiresAtMs: Date.now() + 3_600_000, earliestRefreshAtMs: null }),
  verifyIdentity: async () => ({ issuer: SIWC_PROTOCOL.issuer, subject: 'synthetic-account', email: null }), revoke: async () => true, unusableRefresh: () => false }),
  siwcBrowserAuthorization: async (makeUrl: (uri: string) => string) => {
    const redirectUri = 'http://127.0.0.1:43210/auth/callback', url = new URL(makeUrl(redirectUri)), asked = url.searchParams.get('client_id')!;
    return { redirectUri, callback: `${redirectUri}?${new URLSearchParams({ code: 'synthetic', state: url.searchParams.get('state')!, client_id: asked === SIWC_PROTOCOL.dynamicClientId ? 'oaiapp_synthetic' : asked })}` };
  } }));
storeUpgradeCase();
const bases: string[] = [];
beforeEach(() => { host.boot = 0; vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true); });
afterEach(async () => { host.machineId = undefined; for (const base of bases.splice(0)) await rm(base, { recursive: true, force: true }); });
const BINDING = 'personal-store-binding.v1.json';
const signIn = (p: Project, id?: string) => { platform.clearConfigCache(); return withConfiguredSiwc(p.root, p.scope, { env: p.env }, 'connect', app => app.connect({ ...id ? { connectionId: id } : {}, planUse: true })); };
const signOut = (p: Project, id: string) => { platform.clearConfigCache(); return withConfiguredSiwc(p.root, p.scope, { env: p.env }, 'logout', app => app.disconnect(id)); };
const lease = (p: Project, id: string) => { platform.clearConfigCache(); return withConfiguredSiwc(p.root, p.scope, { env: p.env }, 'lease', async (app, caller) => (await app.lease(id, caller)).accessToken); };
/** beta.2.2: the same sign-in code over the store file, before any machine record exists. The assembled beta.2.2 itself is walked by the proof script. */
async function signInBefore(p: Project) {
  const store = legacyEnvelope(p.global); adapters.rememberPersonalStoreInstance(store, { root: p.global, platform: process.platform, env: p.env });
  const open = vi.spyOn(contract, 'openConfiguredSecretStore').mockReturnValue(store);
  try { return (await signIn(p)).connectionId; } finally { open.mockRestore(); }
}
const mismatch = { code: 'SIWC_STORE_NOT_PERSONAL', reason: 'binding-changed' };
type Who = 'first' | 'attached' | 'second';
const cells = (['first', 'attached', 'second'] as const).flatMap(maker => (['first', 'attached', 'second'] as const).map(adopter => [maker, adopter] as const));
describe.skipIf(process.platform !== 'linux')('a sign-in that lies in the store before it is adopted', () => {
  it.each(cells)('made by the %s project, adopted by the %s one: every key opens everywhere, only that sign-in depends on its place', async (maker, adopter) => {
    const f = await installation({ files: 'pair', ledger: 'new' });
    const all: Record<Who, Project> = { first: f, attached: await attach(f), second: await installation({ files: 'pair', ledger: 'new', beside: f }) };
    const id = await signInBefore(all[maker]), binding = await readFile(join(f.global, BINDING), 'utf8');
    for (const who of [adopter, ...(['first', 'attached', 'second'] as const).filter(name => name !== adopter)]) {
      // One decision per installation: the attached project and its source share it.
      const shared = who !== 'second' && adopter !== 'second' || who === 'attached';
      expect(await all[who].review(), who).toBe(who !== adopter && shared ? 'current' : 'accepted');
      expect(await (await all[who].open()).get('BACKUP_PASSPHRASE'), who).toBe(PHRASE);
    }
    expect(await readFile(join(f.global, BINDING), 'utf8')).toBe(binding);
    expect(await lease(all[maker], id)).toBe('synthetic-access');
    for (const other of (['first', 'attached', 'second'] as const).filter(name => name !== maker)) {
      await expect(lease(all[other], id), other).rejects.toMatchObject({ code: 'SIWC_STORE_NOT_PERSONAL' });
      const refused = await signIn(all[other]).catch(error => error); expect(refused, other).toMatchObject(mismatch);
      expect(platform.ErrorRegistry.createError(refused.code, { params: { reason: refused.reason } }).localize!('en').message).toContain('In the project that made the sign-in');
    }
    // A restart renumbers the disk. A binding verified at adoption survives it; any other asks its own project for a new sign-in.
    host.boot = 1;
    if (maker === adopter) expect(await lease(all[maker], id)).toBe('synthetic-access');
    else {
      await expect(lease(all[maker], id)).rejects.toMatchObject(mismatch); await expect(signIn(all[maker], id)).rejects.toMatchObject(mismatch);
      await signOut(all[maker], id); await signIn(all[maker], id);
      expect(await lease(all[maker], id)).toBe('synthetic-access'); host.boot = 2; expect(await lease(all[maker], id)).toBe('synthetic-access');
    }
    // The renumbered binding is confirmed for its own project only.
    for (const other of (['first', 'attached', 'second'] as const).filter(name => name !== maker)) await expect(lease(all[other], id), other).rejects.toMatchObject(mismatch);
    for (const p of Object.values(all)) expect(await (await p.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
  }, 120_000);
  it.each(['first', 'attached'] as const)('the required backup of the upgrade reads its passphrase beside a sign-in of the %s project', async maker => {
    const f = await installation({ files: 'pair', ledger: 'new', backup: 'before-upgrade' }), p = maker === 'first' ? f : await attach(f); await signInBefore(p);
    const db = new DatabaseSync(f.ledger); db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close();
    expect(await f.review()).toBe('accepted'); await f.stop(await f.start()); expect(await f.decisions()).toEqual(['upgrade']);
  });
  it('a sign-in file that is no binding stays with the store and opens nothing', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await writeFile(join(f.global, BINDING), '{"of":"nobody"}', { mode: 0o600 });
    expect(await f.review()).toBe('accepted'); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    await expect(signIn(f)).rejects.toMatchObject({ code: 'SIWC_STORE_NOT_PERSONAL', reason: 'cleanup-pending' });
  });
});
const ID = 'b'.repeat(8) + '0123456789abcdef01234567';
describe.skipIf(process.platform !== 'linux')('the machine identity source of the installation', () => {
  /** `platform`: the host has its own identity; `configured`: the installation names a file with one. */
  const sources = [['platform only', ID, false], ['configured beside platform', ID, true], ['configured only', null, true]] as const;
  it.each(sources.flatMap(([name, machineId, configured]) => (['pair', 'none'] as const).map(files => [name, files, machineId, configured] as const)))('%s, %s store file: decision, backup and upgrade', async (_name, files, machineId, configured) => {
    host.machineId = machineId;
    const file = async (base: string, name: string) => { const path = join(base, name); await writeFile(path, `site-identity.node-${name}\n`); return path; };
    const base = await mkdtemp(join(tmpdir(), 'deckent-store-identity-')), source = (bases.push(base), configured) ? await file(base, '0001') : undefined;
    const f = await installation({ files, ledger: 'old', backup: 'before-upgrade', ...source ? { identity: source } : {} });
    await expect(f.start()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect(await f.review()).toBe('accepted');
    if (files === 'none') await (await f.open()).set('BACKUP_PASSPHRASE', PHRASE);
    await f.stop(await f.start()); expect(await f.decisions()).toEqual([files === 'none' ? 'empty-start' : 'upgrade']);
    const id = (await signIn(f)).connectionId; host.boot = 1; expect(await lease(f, id)).toBe('synthetic-access');
    if (!configured) return;
    // Another installation of the account with its own identity file: the machine's own identity places the shared store when there is one.
    const second = await installation({ files: 'pair', ledger: 'new', beside: f, identity: await file(base, '0002') });
    if (machineId) { expect(await second.review()).toBe('accepted'); expect(await (await second.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE); }
    else {
      // The other file reads as another computer: only the move card, which names the first installation, may answer, and never an empty start.
      await expect(second.review(true, 'start-empty')).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' }); expect(second.seen).toEqual([]);
      expect(await second.review(false)).toBe('cancelled'); expect(second.seen).toMatchObject([{ move: true, others: [f.layout.root] }]);
      // A person who confirms takes the store along to the other identity; the first installation is closed out until it decides itself, and no key is lost.
      expect(await second.review()).toBe('accepted'); expect(await (await second.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
      await expect(f.open().then(store => store.get('BACKUP_PASSPHRASE'))).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
      expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ move: true, others: [second.layout.root] });
    }
    expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    // The identity file travels with a copy; the place does not. The same bytes in a copied folder open nothing until a person takes them for a move.
    await rename(f.global, f.global + '-original'); await cp(f.global + '-original', f.global, { recursive: true, preserveTimestamps: true });
    await expect(f.open().then(store => store.get('BACKUP_PASSPHRASE'))).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' }); expect(await f.review(false)).toBe('cancelled'); expect(f.seen.at(-1)).toMatchObject({ move: true });
    await rename(f.global, f.global + '-copy'); await rename(f.global + '-original', f.global); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    // A named file that is gone or replaced is refused, never replaced by a weaker source.
    await writeFile(source!, 'site-identity.node-other\n'); await expect(f.open().then(store => store.get('BACKUP_PASSPHRASE'))).rejects.toBeDefined();
  }, 60_000);
  it('without any machine identity the store stays closed and says what is missing', async () => {
    host.machineId = null; const f = await installation({ files: 'pair', ledger: 'new' });
    for (const work of [() => f.review(), () => f.open().then(store => store.listNames())]) {
      const closed = await work().catch(error => error); expect(closed).toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
      for (const locale of ['en', 'tr'] as const) expect(closed.localize(locale).message).toContain('installation.machineIdentity.source');
    }
  });
});
