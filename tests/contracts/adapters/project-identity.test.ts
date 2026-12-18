import { mkdtemp, mkdir, readFile, rename, rm, writeFile, unlink, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileInstallationIdentityStore, FileProjectIdentityStore, pinCatalogProject, reserveCatalogProject } from '#adapters/core/installation-files/index.js';
import { projectIdentitySchema } from '#domain/index.js';
import { ErrorRegistry, productResourcePath, resolveProductLayout, withConfigWriteLock, writeJsonAtomic } from '#platform/index.js';
const publication = await import('#adapters/core/installation-files/internal/publication.js');

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), 'deckent-project-id-')); roots.push(parent);
  const root = join(parent, 'project'); await mkdir(root);
  return { root, parent, directory: join(root, '.deckent/project-identity'), path: join(root, '.deckent/project-identity/identity.json') };
}

describe.skipIf(process.platform === 'win32')('durable project identity', () => {
  it('automatically persists a typed identity and reopens the same bytes', async () => {
    const f = await fixture(); const first = await new FileProjectIdentityStore(f.root).loadOrCreate();
    expect(projectIdentitySchema.parse(first)).toEqual(first);
    const before = await readFile(f.path, 'utf8');
    expect(JSON.parse(before)).toEqual(first);
    expect(await new FileProjectIdentityStore(f.root).loadOrCreate()).toEqual(first);
    expect(await readFile(f.path, 'utf8')).toBe(before);
  });
  it('reads an established identity without acquiring the initialization lock', async () => {
    const f = await fixture(); const first = await new FileProjectIdentityStore(f.root).loadOrCreate();
    await withConfigWriteLock(f.directory, async () => {
      expect(await new FileProjectIdentityStore(f.root, 20).loadOrCreate()).toEqual(first);
    });
  });
  it('serializes two concurrent first uses into one durable value', async () => {
    const f = await fixture();
    const values = await Promise.all([new FileProjectIdentityStore(f.root).loadOrCreate(), new FileProjectIdentityStore(f.root).loadOrCreate()]);
    expect(values[0]).toEqual(values[1]);
    expect(JSON.parse(await readFile(f.path, 'utf8'))).toEqual(values[0]);
    // KC-R5 (Astra item 1): concurrent enrollment of the same project passes with one identical guard; a conflicting project never passes.
    const layout = resolveProductLayout({ projectRoot: f.root }); await new FileInstallationIdentityStore(layout).loadOrCreate();
    const pins = await Promise.all([pinCatalogProject(layout, f.root, values[0]!.projectId), pinCatalogProject(layout, f.root, randomUUID()), pinCatalogProject(layout, f.root, values[0]!.projectId)]);
    expect({ pins, guard: JSON.parse(await readFile(join(productResourcePath(layout, 'installationIdentity'), 'catalog-project.v1.json'), 'utf8')) })
      .toEqual({ pins: [true, false, true], guard: { schemaVersion: 1, projectId: values[0]!.projectId } });
    // KC-R5: a fresh installation reserves P guard-first: concurrent reserves agree on one P. KC-R6: an unguarded, unflagged existing project
    // is adopted as P; a flagged one is not.
    const empty = await fixture(), emptyLayout = resolveProductLayout({ projectRoot: empty.root }); await new FileInstallationIdentityStore(emptyLayout).loadOrCreate();
    const reserved = await Promise.all([reserveCatalogProject(emptyLayout, empty.root), reserveCatalogProject(emptyLayout, empty.root)]);
    const existing = await fixture(), existingLayout = resolveProductLayout({ projectRoot: existing.root }); await new FileInstallationIdentityStore(existingLayout).loadOrCreate();
    const adopted = (await new FileProjectIdentityStore(existing.root).loadOrCreate()).projectId;
    const flaggedExisting = await fixture(), flaggedLayout = resolveProductLayout({ projectRoot: flaggedExisting.root }); await new FileInstallationIdentityStore(flaggedLayout).loadOrCreate();
    await new FileProjectIdentityStore(flaggedExisting.root, undefined, undefined, { installationLayout: flaggedLayout, provenance: 'incidental' }).loadOrCreate();
    expect({ same: reserved[0] === reserved[1] && reserved[0] !== null, project: await readFile(empty.path).then(() => 'present', () => 'absent'),
      existing: await reserveCatalogProject(existingLayout, existing.root) === adopted, flagged: await reserveCatalogProject(flaggedLayout, flaggedExisting.root) })
      .toEqual({ same: true, project: 'absent', existing: true, flagged: null });
  });
  it('preserves identity when the whole project moves; different roots receive distinct random identities', async () => {
    const f = await fixture(); const first = await new FileProjectIdentityStore(f.root).loadOrCreate();
    const moved = join(f.parent, 'moved'); await rename(f.root, moved);
    expect(await new FileProjectIdentityStore(moved).loadOrCreate()).toEqual(first);
    await mkdir(f.root);
    expect((await new FileProjectIdentityStore(f.root).loadOrCreate()).projectId).not.toBe(first.projectId);
  });
  it.each(['{', '{}', '{"schemaVersion":1}', '{"schemaVersion":2,"projectId":"bad"}', '{"schemaVersion":1,"projectId":"path/to/project"}'])(
    'refuses corrupt or incomplete retained records without repair: %s', async content => {
    const f = await fixture(); const store = new FileProjectIdentityStore(f.root); await store.loadOrCreate();
    await writeFile(f.path, content);
    await expect(store.loadOrCreate()).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_INVALID' });
    expect(await readFile(f.path, 'utf8')).toBe(content);
  });
  it('refuses a lost record and an interrupted first publication instead of generating a new identity', async () => {
    const f = await fixture(); const store = new FileProjectIdentityStore(f.root); await store.loadOrCreate();
    await unlink(f.path);
    await expect(store.loadOrCreate()).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_INCOMPLETE' });
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
    const other = await fixture(); await mkdir(other.directory, { recursive: true, mode: 0o700 });
    await expect(new FileProjectIdentityStore(other.root).loadOrCreate()).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_INCOMPLETE' });
    await expect(readFile(other.path)).rejects.toMatchObject({ code: 'ENOENT' });
    // KC-R5 (Astra item 1): an interrupted unproven-flag publication publishes no UUID; the retry refuses the incomplete directory instead of minting one.
    const flagged = await fixture(), installationLayout = resolveProductLayout({ projectRoot: flagged.root }); await new FileInstallationIdentityStore(installationLayout).loadOrCreate();
    const flaggedStore = new FileProjectIdentityStore(flagged.root, undefined, undefined, { installationLayout, provenance: 'incidental' });
    const crash = vi.spyOn(publication, 'publishInstallationFile').mockRejectedValueOnce(new Error('SIMULATED_CRASH'));
    await expect(flaggedStore.loadOrCreate()).rejects.toBeDefined(); crash.mockRestore();
    await expect(readFile(flagged.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(flaggedStore.loadOrCreate()).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_INCOMPLETE' });
    await expect(readFile(flagged.path)).rejects.toMatchObject({ code: 'ENOENT' });
    // KAPANIS-KIMLIK-YARISI: a defined, recoverable state that names the directory and both ways out, in both catalogs.
    for (const [locale, words] of [['en', ['.deckent/project-identity', 'never run work', 'backup']], ['tr', ['.deckent/project-identity', 'hiç iş çalışmadıysa', 'yedekten']]] as const) {
      const message = ErrorRegistry.get('PROJECT_IDENTITY_INCOMPLETE', locale)?.message ?? '';
      for (const word of words) expect(message).toContain(word);
    }
  });
  it('does not follow a substituted identity record', async () => {
    const f = await fixture(); const store = new FileProjectIdentityStore(f.root); await store.loadOrCreate();
    const outside = join(f.parent, 'outside'); await rename(f.path, outside); await symlink(outside, f.path);
    const before = await readFile(outside, 'utf8');
    await expect(store.loadOrCreate()).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_INVALID' });
    expect(await readFile(outside, 'utf8')).toBe(before);
  });
  it('bounds contention with a typed error and leaves the record uncreated', async () => {
    const f = await fixture();
    await withConfigWriteLock(f.directory, async () => {
      await expect(new FileProjectIdentityStore(f.root, 20).loadOrCreate()).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_LOCKED' });
      await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
    });
    expect((await new FileProjectIdentityStore(f.root).loadOrCreate()).projectId).toBeTruthy();
  });
  it('an unlocked read that meets a first publication between its directory and record waits for the record', async () => {
    const f = await fixture(), other = await fixture();
    const bytes = await (async () => { await new FileProjectIdentityStore(other.root).loadOrCreate(); return readFile(other.path); })();
    await mkdir(f.directory, { recursive: true, mode: 0o700 });
    const read = new FileProjectIdentityStore(f.root, 1_000).read();
    await new Promise(resolve => setTimeout(resolve, 40));
    // The production publisher uses a complete temporary file + rename. writeFile exposes an empty/partial identity to the unlocked
    // reader between open and write on a loaded runner; that is correctly INVALID, not the first-publication gap this test exercises.
    await writeJsonAtomic(f.path, JSON.parse(bytes.toString()));
    await expect(read).resolves.toEqual({ status: 'available', value: JSON.parse(bytes.toString()) });
  });
  it('a directory whose record never appears within the writer-lock bound stays retained loss', async () => {
    const f = await fixture(); await mkdir(f.directory, { recursive: true, mode: 0o700 });
    const started = Date.now();
    await expect(new FileProjectIdentityStore(f.root, 60).read()).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_INCOMPLETE' });
    expect(Date.now() - started).toBeLessThan(1_000);
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
