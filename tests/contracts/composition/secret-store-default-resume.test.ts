// A first setup lost before or after its commit and run again, and the record directories that are never filled in.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { productResourcePath, resolveProductLayout } from '#platform/index.js';
import { FileInstallationIdentityStore } from '#adapters/index.js';
import { SEALED, removeProcessFixtures, fixture, asOlder } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); identities this process makes use the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

// KC-R11: a first installation (over an existing ledger, or with none) interrupted before its installation identity, or before its project
// identity, stays pending; the same command resumes it with the fresh steps of an uninterrupted run: the encrypted default and the
// registration attempt (off a terminal it needs the witness). RESUME-REGISTER REVISE-1: the pending record reserves the identifier of the identity
// the transaction publishes, so only that identity registers; one another process published in the window, one present at open, one replaced
// after the commit before the replay starts, or (REVISE-2) one swapped in by the replay itself after its reservation check and before the
// registration preview, does not (without the binding the swapped identity went on to the registration attempt). Owner C: the committed record holds both final steps; a run lost after the commit (on both ledger kinds), or between
// the store effect and its record, completes them on the replay once (the chosen store is `kept`, nothing runs twice); the next run replays without
// them. A record an older version wrote (no step states) behaves as before: a pending v1 resumes with no registration (ONCE D2) and, its global folder being unprovable, no store default (owner 355),
// a committed one replays with neither.
type Row = { killAt?: string; ledger?: boolean; before?: (project: string) => Promise<void>; between?: (project: string, globalPath: string) => Promise<void>;
  swap?: boolean };
const layoutOf = (project: string) => resolveProductLayout({ projectRoot: project }), publish = (project: string) => new FileInstallationIdentityStore(layoutOf(project)).loadOrCreate();
// REVISE-2: another valid identity, made beside the reserved one, that the replay's swap puts in its place.
const other = async (project: string) => {
  const identity = productResourcePath(layoutOf(project), 'installationIdentity');
  await rename(identity, `${identity}.reserved`); await publish(project); await rename(identity, `${identity}.other`); await rename(`${identity}.reserved`, identity);
  return [identity, `${identity}.other`, `${identity}.reserved`].join('|');
};
const resumed = async ({ killAt, ledger = false, before, between, swap = false }: Row) => {
  const r = await fixture(), init = ['init', 'policy', '--scope', 'installation', '--apply', '--json'];
  if (ledger) {
    const path = productResourcePath(layoutOf(r.project), 'ledger');
    await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, '', { mode: 0o600 });
  }
  await before?.(r.project);
  const killed = await r.run(init, killAt); await between?.(r.project, r.globalPath);
  type Result = { status?: string; secretStore?: { status: string }; registration?: { status: string } };
  const result = JSON.parse((await r.run(init, undefined, swap ? await other(r.project) : undefined)).stdout || '{}') as Result;
  const again = JSON.parse((await r.run(init)).stdout || '{}') as Result;
  return { killed: killed.code, status: result.status, secretStore: result.secretStore?.status, registration: result.registration?.status ?? 'none',
    store: (await r.globalConfig()).secrets?.store, again: `${again.status}|${again.registration?.status ?? 'none'}` };
};
const done = { killed: null, status: 'installed', secretStore: 'set', store: SEALED, registration: 'witness-required', again: 'replayed|none' }, none = { ...done, registration: 'none' };
// #281: a key store is trusted only with the identity whose birth reserved it; an identity made by a resumed run inherits no earlier folder.
const closed = { secretStore: 'not-set', store: undefined }, orphan = { ...done, ...closed };
const committed = 'after:"phase":"committed"', replaced = async (project: string) => {
  await rm(productResourcePath(layoutOf(project), 'installationIdentity'), { recursive: true }); await publish(project); };
const ROWS: [string, Row, object][] = [
  ['ledgerFirst', { killAt: 'installation-identity', ledger: true }, orphan], ['ledgerSecond', { killAt: 'project-identity', ledger: true }, done],
  ['first', { killAt: 'installation-identity' }, orphan], ['second', { killAt: 'project-identity' }, done],
  ['older', { killAt: 'project-identity', ledger: true, between: asOlder }, { ...none, secretStore: 'not-set', store: undefined, registration: 'unproven' }],
  ['olderCommitted', { ledger: true, between: async (project, globalPath) => { await asOlder(project); await writeFile(globalPath, '{}', { mode: 0o600 }); } },
    { killed: 0, status: 'replayed', secretStore: undefined, store: undefined, registration: 'none', again: 'replayed|none' }],
  ['ledgerCommitted', { killAt: committed, ledger: true }, { ...done, status: 'replayed' }], ['committedNoLedger', { killAt: committed }, { ...done, status: 'replayed' }],
  ['receipt', { killAt: 'before:"secretStore":"set"', ledger: true }, { ...done, status: 'replayed', secretStore: 'kept' }],
  ['foreign', { killAt: 'installation-identity', ledger: true, between: publish }, { ...none, ...closed, registration: 'unproven' }],
  ['presentAtOpen', { killAt: 'project-identity', before: publish }, { ...none, ...closed }],
  ['replacedAfterCommit', { killAt: committed, between: replaced }, { ...none, ...closed, status: 'replayed', registration: 'unproven' }],
  ['swappedBeforePreview', { killAt: committed, swap: true }, { ...none, ...closed, status: 'replayed', registration: 'unproven' }],
];
it.skipIf(process.platform !== 'linux').each(ROWS)('the same command resumes a lost first installation: %s', async (_name, row, expected) => {
  expect(await resumed(row)).toEqual(expected);
}, 120_000);

// REV-267-r5 P1-1: a record directory without its record is never filled in: the record may have been lost, and a temporary in it is not this
// command's to delete. The same command keeps refusing and changes neither directory.
const identityDirectories = async (project: string) => Object.fromEntries(await Promise.all((['installationIdentity', 'projectIdentity'] as const)
  .map(async resource => [resource, await readdir(productResourcePath(resolveProductLayout({ projectRoot: project }), resource)).then(names => names.sort(), () => null)] as const)));
const APPLY = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
it.skipIf(process.platform !== 'linux').each(['made:/installation-identity', 'made:/project-identity',
  'unrenamed:/installation-identity/identity.json', 'unrenamed:/project-identity/identity.json', 'linked:/catalog-project.v1.json'])(
  'a first setup cut at %s is not completed into the empty identity directory', async killAt => {
    const r = await fixture();
    expect((await r.run(APPLY, killAt)).code).toBeNull();
    const before = await identityDirectories(r.project);
    const retry = await r.run(APPLY);
    expect.soft(retry.code, retry.stderr).not.toBe(0);
    expect.soft(retry.stderr).toMatch(/(?:INSTALLATION|PROJECT)_IDENTITY_/u);
    expect.soft(await identityDirectories(r.project)).toEqual(before);
  }, 60_000);
it.skipIf(process.platform !== 'linux')('a project identity lost before the first setup is not recreated by repeating it', async () => {
  const r = await fixture(), directory = productResourcePath(resolveProductLayout({ projectRoot: r.project }), 'projectIdentity');
  const left = `.identity.json.${randomUUID()}.tmp`;
  await mkdir(directory, { recursive: true, mode: 0o700 }); await writeFile(join(directory, left), 'another writer', { mode: 0o600 });
  for (const attempt of ['first', 'repeat']) {
    const refused = await r.run(APPLY);
    expect.soft(refused.code, `${attempt}: ${refused.stderr}`).not.toBe(0);
    expect.soft(await readdir(directory), attempt).toEqual([left]);
  }
}, 60_000);

// The same leftover beside a committed setup, an older journal or a flagged project stays refused too.
it.skipIf(process.platform !== 'linux')('an empty identity directory stays refused for a committed setup, an older journal or a flagged project', async () => {
  const apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
  for (const [label, killAt, before] of [['committed', 'after:"phase":"committed"', async (project: string) => {
    await rm(join(productResourcePath(resolveProductLayout({ projectRoot: project }), 'installationIdentity'), 'identity.json')); }],
  ['older journal', 'made:/installation-identity', asOlder],
  ['flagged project', 'made:/project-identity', async (project: string) => {
    await writeFile(join(productResourcePath(resolveProductLayout({ projectRoot: project }), 'projectIdentity'), 'catalog-unproven.v1.json'), '{}', { mode: 0o600 }); }]] as const) {
    const r = await fixture(), layout = resolveProductLayout({ projectRoot: r.project });
    expect((await r.run(apply, killAt)).code, label).toBeNull();
    await before(r.project);
    const refused = await r.run(apply);
    expect.soft(refused.code, label).not.toBe(0);
    expect.soft(refused.stderr, label).toMatch(/(?:INSTALLATION|PROJECT)_IDENTITY_/u);
    const resource = label === 'flagged project' ? 'projectIdentity' : 'installationIdentity';
    expect.soft(await lstat(join(productResourcePath(layout, resource), 'identity.json')).then(() => true, () => false), label).toBe(false);
  }
}, 90_000);

// A project is bound only by the transaction that created the first ledger: over an existing ledger an emptied project directory stays refused.
it.skipIf(process.platform !== 'linux')('a transaction over an existing ledger publishes no guarded project into an empty directory', async () => {
  const r = await fixture(), apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'], layout = resolveProductLayout({ projectRoot: r.project });
  const ledger = productResourcePath(layout, 'ledger');
  await mkdir(dirname(ledger), { recursive: true, mode: 0o700 }); await writeFile(ledger, '', { mode: 0o600 });
  expect((await r.run(apply, 'made:/project-identity')).code).toBeNull();
  await writeFile(join(productResourcePath(layout, 'installationIdentity'), 'catalog-project.v1.json'), `${JSON.stringify({ schemaVersion: 1, projectId: randomUUID() })}\n`, { mode: 0o600 });
  const refused = await r.run(apply);
  expect.soft(refused.code).not.toBe(0);
  expect.soft(refused.stderr).toContain('PROJECT_IDENTITY_');
  expect.soft(await readdir(productResourcePath(layout, 'projectIdentity'))).toEqual([]);
}, 60_000);
