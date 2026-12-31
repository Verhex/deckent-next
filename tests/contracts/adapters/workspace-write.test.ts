import { appendFile, chmod, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolErrorClass } from '#capabilities/index.js';
import { ABSENT_FILE_VERSION, WorkspaceFileTarget, createWorkspaceReadTools, createWorkspaceScope, DEFAULT_WORKSPACE_READ_DENY, fileContentVersion, planWorkspaceEdit,
  isWriteApprovalFloored, readWritableFile, resolveWritable } from '#adapters/index.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'dn-write-')); roots.push(root);
  await mkdir(join(root, 'src')); await writeFile(join(root, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');
  await writeFile(join(root, '.env'), 'SECRET=1');
  return { root, scope: await createWorkspaceScope(root, DEFAULT_WORKSPACE_READ_DENY), journal: join(root, '..', `${root.split('/').at(-1)}-journal`) };
}
const ref = (id: string) => ({ kind: 'workspace-file', id });

describe.skipIf(process.platform !== 'linux')('workspace write (T-L4 slice 2)', () => {
  it('WER-A classifies the path length bound separately from malformed paths', async () => {
    const { scope } = await workspace();
    const plan = (path: string) => planWorkspaceEdit(scope, 'write_file', { path, content: 'fixture' });
    expect(toolErrorClass(await plan('x'.repeat(4_097)))).toBe('limit');
    expect(toolErrorClass(await plan('../invalid'))).toBe('ordinary');
  });

  it('explains identical edits and writes without echoing file content', async () => {
    const { scope } = await workspace(), path = 'src/a.ts';
    const edit = await planWorkspaceEdit(scope, 'edit_file', { path, old_string: 'const b = 2', new_string: 'const b = 2' });
    const write = await planWorkspaceEdit(scope, 'write_file', { path, content: 'export const a = 1;\nexport const b = 2;\n' });
    expect.soft(edit).toMatchObject({ ok: false, error: 'no change: old_string and new_string are identical. Nothing was written. Retry with the edited text in new_string.' });
    expect.soft(write).toMatchObject({ ok: false, error: 'no change: the file already has this content. Nothing was written. Send different content, or continue if this is what you want.' });
    expect([toolErrorClass(edit), toolErrorClass(write)]).toEqual(['ordinary', 'ordinary']);
  });

  it('suggests only a clear prefix winner and checks whitespace across the entire edit', async () => {
    const { root, scope } = await workspace(), path = 'src/a.ts';
    const miss = (old_string: string) => planWorkspaceEdit(scope, 'edit_file', { path, old_string, new_string: 'x', replace_all: true });
    const search = 'old_string not found; search with read_file pattern, copy the exact lines and try again.';
    for (const old of ['export const c', 'export const b followed by a completely unrelated paragraph', '   ']) expect(await miss(old)).toEqual({ ok: false, error: search });
    await writeFile(join(root, path), 'heading\r  Customer balance\r\n  amount = 23\r\nnext\n');
    expect(await miss('Customs')).toEqual({ ok: false, error: search });
    const crlf = 'The file uses CRLF line endings; send \\r\\n between lines, or edit one line at a time.';
    const hint = (line: number) => `old_string not found; near 2, differs at ${line}. read_file lines 1-4. ${crlf}`;
    for (const old of ['  Customer balance\n  amount = 23\n', 'Customer balance\r\namount=23', 'Cust omer balance\namount = 23']) {
      expect(await miss(old)).toEqual({ ok: false, error: hint(2) });
    }
    expect(await miss('Customer balance\namount = 24')).toEqual({ ok: false, error: hint(3) });
    expect(await miss('Customer balance\namount = 23\nnext\n')).toMatchObject({ error: expect.stringContaining('Mixed line endings. Edit one line at a time.') });
    await writeFile(join(root, path), '  Customer balance\n  amount = 23\n');
    expect(await miss('Customer balance\namount=23')).toMatchObject({ error: expect.stringContaining('(whitespace only). Read lines 1-2 with read_file and retry verbatim.') });
    expect(await miss('  Customer balance\r\n  amount = 23')).toMatchObject({ error: expect.stringContaining('uses LF line endings; send \\n between lines') });
    await writeFile(join(root, path), 'Customer balance\ramount = 23\r');
    expect(await miss('Customer balance\namount = 23')).toMatchObject({ error: expect.stringContaining('uses CR line endings; send \\r between lines') });
    await writeFile(join(root, path), 'a\r\nb');
    expect(await miss('a\nb')).toEqual({ ok: false, error: 'old_string not found; search with read_file pattern. ' + crlf });
  });

  it('applies a CRLF edit after read_file hides CR and the worker follows the missing edit hint', async () => {
    const { root, scope, journal } = await workspace(), path = 'src/a.ts', file = join(root, path);
    roots.push(journal);
    const original = 'Customer balance\r\namount = 23\r\nend\r\n';
    await writeFile(file, original);
    const read = await (await createWorkspaceReadTools(root)).execute('read_file', { path, startLine: 1, endLine: 2 });
    const lines = read.text.split('\n').slice(1, 3).map(row => row.slice(row.indexOf('\t') + 1));
    const edit = (separator: string) => planWorkspaceEdit(scope, 'edit_file', {
      path, old_string: lines.join(separator), new_string: [lines[0], 'amount = 24'].join(separator),
    });
    const miss = await edit('\n');
    if (miss.ok) throw new Error('An LF edit must not match CRLF');
    expect(miss.error).toContain('send \\r\\n between lines');
    expect(await readFile(file, 'utf8')).toBe(original);
    const plan = await edit('\r\n');
    if (!plan.ok) throw new Error(plan.error);
    await new WorkspaceFileTarget(scope, journal).apply({ target: ref(path), operation: { id: 'workspace.file.write', version: 1 },
      idempotencyKey: 'a'.repeat(64), expectedVersion: plan.beforeVersion, input: { content: plan.after } });
    expect(await readFile(file, 'utf8')).toBe('Customer balance\r\namount = 24\r\nend\r\n');
  });

  it('plans an exact edit as a diff against the current version, and refuses ambiguous, missing and pattern-bearing surprises', async () => {
    const { scope } = await workspace();
    const plan = await planWorkspaceEdit(scope, 'edit_file', { path: 'src/a.ts', old_string: 'const b = 2', new_string: 'const b = 3' });
    expect(plan).toMatchObject({ ok: true, rel: 'src/a.ts', after: 'export const a = 1;\nexport const b = 3;\n', added: 1, removed: 1,
      beforeVersion: fileContentVersion(Buffer.from('export const a = 1;\nexport const b = 2;\n')) });
    expect(plan.ok && plan.preview).toContain('-export const b = 2;\n+export const b = 3;');
    // `$&` and friends are literal text, never replacement patterns (legacy String.replace defect).
    expect(await planWorkspaceEdit(scope, 'edit_file', { path: 'src/a.ts', old_string: '1', new_string: '$&$&' })).toMatchObject({ ok: true, after: 'export const a = $&$&;\nexport const b = 2;\n' });
    expect(await planWorkspaceEdit(scope, 'edit_file', { path: 'src/a.ts', old_string: 'export', new_string: 'x' })).toMatchObject({ ok: false, error: expect.stringMatching(/matches 2 places/) });
    expect(await planWorkspaceEdit(scope, 'edit_file', { path: 'src/a.ts', old_string: 'export', new_string: 'x', replace_all: true })).toMatchObject({ ok: true, after: 'x const a = 1;\nx const b = 2;\n' });
    expect(await planWorkspaceEdit(scope, 'edit_file', { path: 'src/a.ts', old_string: 'nope', new_string: 'x' })).toMatchObject({ ok: false, error: 'old_string not found; search with read_file pattern, copy the exact lines and try again.' });
    expect(await planWorkspaceEdit(scope, 'edit_file', { path: 'src/new.ts', old_string: 'a', new_string: 'b' })).toMatchObject({ ok: false, error: expect.stringMatching(/^not-found/) });
    // NF-8: a one-line file is one added line (its final newline is no phantom second line).
    expect(await planWorkspaceEdit(scope, 'write_file', { path: 'src/new.ts', content: 'hello\n' })).toMatchObject({ ok: true, beforeVersion: ABSENT_FILE_VERSION,
      preview: expect.stringContaining('--- /dev/null'), added: 1, removed: 0 });
  });

  it('never resolves a write outside the workspace, onto a denied path or through a symlinked directory', async () => {
    const { root, scope } = await workspace();
    await mkdir(join(root, '..', `${root.split('/').at(-1)}-outside`)); roots.push(join(root, '..', `${root.split('/').at(-1)}-outside`));
    await symlink(join(root, '..', `${root.split('/').at(-1)}-outside`), join(root, 'linked'));
    await symlink(join(root, 'src'), join(root, 'inner'));
    for (const [path, error] of [['../escape.ts', 'invalid-path'], ['/etc/passwd', 'outside-workspace'], ['.env', 'denied'], ['.git/hooks/pre-commit', 'denied'],
      ['linked/x.ts', 'parent-path-outside-workspace'], ['inner/x.ts', 'parent-is-link'], ['src/', 'invalid-path']] as const) {
      expect(await resolveWritable(scope, path)).toMatchObject({ ok: false, error });
    }
    expect(await resolveWritable(scope, `${root}/src/a.ts`)).toEqual({ ok: true, rel: 'src/a.ts', parentRel: 'src', name: 'a.ts' });
    // F1 (B5): write_file under missing folders plans them (none through a link, none denied); the effect makes exactly the decided ones.
    expect(await planWorkspaceEdit(scope, 'write_file', { path: 'notes/deep/first.txt', content: 'hi\n' })).toMatchObject({ ok: true, rel: 'notes/deep/first.txt',
      beforeVersion: ABSENT_FILE_VERSION, folders: ['notes', 'notes/deep'], added: 1 });
    for (const path of ['inner/new/x.ts', 'linked/new/x.ts', '.git/new/x']) expect(await planWorkspaceEdit(scope, 'write_file', { path, content: 'x' }), path).toMatchObject({ ok: false });
    expect(await planWorkspaceEdit(scope, 'edit_file', { path: 'notes/x.ts', old_string: 'a', new_string: 'b' })).toMatchObject({ ok: false, error: 'parent-not-found' });
    const journal = join(root, '..', `${root.split('/').at(-1)}-fj`); roots.push(journal);
    const target = new WorkspaceFileTarget(scope, journal), write = (key: string, input: Record<string, unknown>) => target.apply({ target: ref('notes/deep/first.txt'),
      operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: key.repeat(64), expectedVersion: ABSENT_FILE_VERSION, input });
    expect(await target.observe(ref('notes/deep/first.txt'))).toEqual({ version: ABSENT_FILE_VERSION });
    await expect(write('c', { content: 'hi\n' })).rejects.toMatchObject({ code: 'EFFECT_TARGET_REJECTED' });
    await expect(write('d', { content: 'hi\n', folders: ['notes'] })).rejects.toMatchObject({ code: 'EFFECT_TARGET_REJECTED' });
    await expect(readdir(root)).resolves.not.toContain('notes');
    expect(await write('e', { content: 'hi\n', folders: ['notes', 'notes/deep'] })).toEqual({ version: fileContentVersion(Buffer.from('hi\n')) });
    expect([await readFile(join(root, 'notes', 'deep', 'first.txt'), 'utf8'), (await stat(join(root, 'notes'))).mode & 0o777]).toEqual(['hi\n', 0o755]);
    await writeFile(join(root, 'src', 'bin.dat'), Buffer.from([0xff, 0xfe, 0x00]));
    expect(await planWorkspaceEdit(scope, 'edit_file', { path: 'src/bin.dat', old_string: 'x', new_string: 'y' })).toMatchObject({ ok: false, error: 'not-utf8-text' });
  });

  it('writes conditionally and atomically as an effect target, keeping the mode, and reads crash evidence from the file itself', async () => {
    const { root, scope, journal } = await workspace(); roots.push(journal);
    await chmod(join(root, 'src', 'a.ts'), 0o640);
    const target = new WorkspaceFileTarget(scope, journal), key = 'a'.repeat(64);
    const before = (await target.observe(ref('src/a.ts'))).version;
    const applied = await target.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: key, expectedVersion: before,
      input: { content: 'new\n' } });
    expect(applied).toEqual({ version: fileContentVersion(Buffer.from('new\n')) });
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe('new\n');
    expect((await stat(join(root, 'src', 'a.ts'))).mode & 0o777).toBe(0o640);
    expect((await readdir(join(root, 'src'))).filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(await target.lookup(ref('src/a.ts'), key)).toEqual({ status: 'applied', version: applied.version });
    // A stale precondition is refused before any change.
    await expect(target.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: 'b'.repeat(64),
      expectedVersion: before, input: { content: 'other\n' } })).rejects.toMatchObject({ code: 'EFFECT_TARGET_PRECONDITION' });
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe('new\n');
    // A refused write left no journal (absent). A journal of the retired v1 shape (content-equality recovery) is unknown, never absent.
    expect(await target.lookup(ref('src/a.ts'), 'b'.repeat(64))).toEqual({ status: 'absent' });
    await writeFile(join(journal, `${'f'.repeat(64)}.json`), JSON.stringify({ schemaVersion: 1, rel: 'src/a.ts', expected: applied.version,
      next: fileContentVersion(Buffer.from('never written\n')) }));
    expect(await target.lookup(ref('src/a.ts'), 'f'.repeat(64))).toBeNull();
    // A committed write stays applied whatever happens to the file later: the journal, not the content, is the evidence.
    await writeFile(join(root, 'src', 'a.ts'), 'someone else\n');
    expect(await target.lookup(ref('src/a.ts'), key)).toEqual({ status: 'applied', version: applied.version });
    expect(await target.lookup(ref('src/a.ts'), 'c'.repeat(64))).toEqual({ status: 'absent' });
    // A new file: expected `absent`.
    await target.apply({ target: ref('src/created.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: 'd'.repeat(64),
      expectedVersion: ABSENT_FILE_VERSION, input: { content: 'created\n' } });
    expect((await readWritableFile(scope, { ok: true, rel: 'src/created.ts', parentRel: 'src', name: 'created.ts' }))).toMatchObject({ ok: true, version: fileContentVersion(Buffer.from('created\n')) });
    await expect(target.apply({ target: ref('.env'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: 'e'.repeat(64),
      expectedVersion: ABSENT_FILE_VERSION, input: { content: 'x' } })).rejects.toMatchObject({ code: 'EFFECT_TARGET_REJECTED' });
    // One apply resolves the parent once; the pre-rename read stays the fence that refuses a file changed during the write.
    let resolves = 0;
    const counting = { ...scope, resolve: async (requested: unknown, allowRoot = false) => { resolves++; return scope.resolve(requested, allowRoot); } };
    const once = new WorkspaceFileTarget(counting, journal);
    const current = (await once.observe(ref('src/a.ts'))).version;
    resolves = 0;
    await once.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: '1'.repeat(64), expectedVersion: current, input: { content: 'once\n' } });
    expect(resolves).toBe(1);
  });

  it('reads at most one byte past the limit of a file that grows after its size was checked, and calls it changed', async () => {
    const { root, scope } = await workspace(), path = join(root, 'src', 'a.ts'), target = { ok: true, rel: 'src/a.ts', parentRel: 'src', name: 'a.ts' } as const, limit = 64;
    const handle = await open(path), proto = Object.getPrototypeOf(handle) as typeof handle; await handle.close();
    for (const when of ['before', 'after'] as const) {
      await writeFile(path, 'small\n');
      const inode = (await stat(path)).ino, realStat = proto.stat, realRead = proto.read, realReadFile = proto.readFile; let grown = false, taken = 0;
      const grow = async (ino: number | bigint) => { if (!grown && ino === inode) { grown = true; await appendFile(path, 'x'.repeat(10_000)); } };
      vi.spyOn(proto, 'stat').mockImplementation(async function (this: typeof handle) {
        const seen = await realStat.call(this); await grow(seen.ino); return when === 'before' ? realStat.call(this) : seen;
      } as never);
      vi.spyOn(proto, 'read').mockImplementation(async function (this: typeof handle, ...args: unknown[]) { const got = await (realRead as (...rest: unknown[]) => Promise<{ bytesRead: number }>).apply(this, args); taken += got.bytesRead; return got; } as never);
      vi.spyOn(proto, 'readFile').mockImplementation(async function (this: typeof handle) { const got = await realReadFile.call(this); taken += got.length; return got; } as never);
      try { expect(await readWritableFile(scope, target, limit), when).toEqual({ ok: false, error: 'changed' }); } finally { vi.restoreAllMocks(); }
      expect(grown, when).toBe(true); expect(taken, when).toBeLessThanOrEqual(limit + 1);
    }
  });

  it('never writes to a file another program changed during the last checks: in place, by a rename of its own or while it moved the folder away', async () => {
    const { root, scope, journal } = await workspace(), away = await mkdtemp(join(tmpdir(), 'dn-write-away-')); roots.push(journal, away);
    const path = join(root, 'src', 'a.ts'), before = fileContentVersion(await readFile(path)), moved = join(away, 'src');
    for (const [at, key, left, disturb] of [['in place', 'a', path, (text: string) => writeFile(path, text)],
      ['by a rename', 'b', path, async (text: string) => { await writeFile(`${path}.new`, text); await rename(`${path}.new`, path); }],
      ['moved away', 'c', join(moved, 'a.ts'), async (text: string) => { await writeFile(path, text); await rename(join(root, 'src'), moved); }]] as const) {
      await writeFile(path, 'export const a = 1;\nexport const b = 2;\n');
      let checks = 0, theirs = 0;
      const target = new WorkspaceFileTarget({ ...scope, editDenied: async () => { if (++checks === 3) { await disturb(`theirs ${at}\n`); theirs = (await stat(left)).ino; } return false; } }, journal);
      await expect(target.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: key.repeat(64), expectedVersion: before, input: { content: 'ours\n' } }), at)
        .rejects.toMatchObject({ code: 'EFFECT_TARGET_PRECONDITION' });
      expect(checks, at).toBe(3);
      expect([await readFile(left, 'utf8'), (await stat(left)).ino], at).toEqual([`theirs ${at}\n`, theirs]); // their own file, not a copy put back
      expect((await readdir(join(left, '..'))).filter(name => name.endsWith('.tmp')), at).toEqual([]);
      if (left === path) expect(await target.lookup(ref('src/a.ts'), key.repeat(64)), at).toEqual({ status: 'absent' });
    }
  });

  // Astra 2094 R1 (inverted repro): an applied write whose file an external writer restored is still applied — the journal of this
  // attempt is the evidence — and the same effect is never written again over the restore.
  it('keeps an applied write applied after an external restore and never replays it over the restore', async () => {
    const { root, scope, journal } = await workspace(); roots.push(journal);
    const target = new WorkspaceFileTarget(scope, journal), key = 'a'.repeat(64), before = 'export const a = 1;\nexport const b = 2;\n';
    const request = { target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: key,
      expectedVersion: fileContentVersion(Buffer.from(before)), input: { content: 'after\n' } };
    const applied = await target.apply(request);
    await writeFile(join(root, 'src', 'a.ts'), before);
    expect(await target.lookup(ref('src/a.ts'), key)).toEqual({ status: 'applied', version: applied.version });
    await expect(target.apply(request)).rejects.toMatchObject({ code: 'EFFECT_TARGET_UNKNOWN' });
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe(before);
  });

  it('decides a crashed attempt from its own journal and temporary file, never from content alone', async () => {
    const { root, scope, journal } = await workspace(); roots.push(journal);
    const target = new WorkspaceFileTarget(scope, journal), before = 'export const a = 1;\nexport const b = 2;\n';
    const expected = fileContentVersion(Buffer.from(before)), next = fileContentVersion(Buffer.from('after\n'));
    await mkdir(journal, { recursive: true, mode: 0o700 });
    const prepared = async (key: string, temporary: string) => writeFile(join(journal, `${key}.json`), JSON.stringify({ schemaVersion: 2, rel: 'src/a.ts',
      expected, next, temporary, state: 'prepared', escapedTo: null }));
    // Crash before the rename: the temporary file is still there → absent; the resend removes it and writes once.
    await prepared('1'.repeat(64), '.a.ts.deckent-000000000001.tmp'); await writeFile(join(root, 'src', '.a.ts.deckent-000000000001.tmp'), 'after\n');
    expect(await target.lookup(ref('src/a.ts'), '1'.repeat(64))).toEqual({ status: 'absent' });
    await target.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: '1'.repeat(64), expectedVersion: expected,
      input: { content: 'after\n' } });
    expect((await readdir(join(root, 'src'))).filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(await target.lookup(ref('src/a.ts'), '1'.repeat(64))).toEqual({ status: 'applied', version: next });
    // Crash after the rename and before `committed`, or before the temporary file ever existed: the temporary file is gone either
    // way and the journal cannot tell the two apart; the file at `next` is not causal evidence (Astra 2100) → unknown, at any content.
    await prepared('2'.repeat(64), '.a.ts.deckent-000000000002.tmp');
    expect(await target.lookup(ref('src/a.ts'), '2'.repeat(64))).toBeNull();
    await writeFile(join(root, 'src', 'a.ts'), before);
    expect(await target.lookup(ref('src/a.ts'), '2'.repeat(64))).toBeNull();
    // A failure before the rename journals `aborted` before the temporary file is removed → absent.
    let verifies = 0;
    const failing = new WorkspaceFileTarget({ ...scope, async verify(handle, rel) { verifies++; return verifies === 1 ? false : scope.verify(handle, rel); } }, journal);
    await expect(failing.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: '3'.repeat(64), expectedVersion: expected,
      input: { content: 'other\n' } })).rejects.toMatchObject({ code: 'EFFECT_TARGET_UNKNOWN' });
    expect(JSON.parse(await readFile(join(journal, `${'3'.repeat(64)}.json`), 'utf8'))).toMatchObject({ state: 'aborted' });
    expect(await target.lookup(ref('src/a.ts'), '3'.repeat(64))).toEqual({ status: 'absent' });
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe(before);
    expect((await readdir(join(root, 'src'))).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  // Astra 2100 (inverted repro): when the `aborted` journal cannot be written, the temporary file stays as the evidence that the
  // rename did not happen; the journal stays `prepared`, and a lookup answers from the temporary file — never from the content an
  // external writer put in place. A resend is refused by the precondition, never written blindly.
  it('keeps the temporary file when the aborted journal cannot be written, and never invents an applied write from content', async () => {
    const { root, scope, journal } = await workspace(); roots.push(journal);
    const key = '8'.repeat(64), before = 'export const a = 1;\nexport const b = 2;\n', after = 'external wrote these bytes\n';
    const target = new WorkspaceFileTarget({ ...scope, async verify() {
      // Concurrent external content and a failing abort-journal replacement, with real filesystem errors (EISDIR on the journal's temporary path).
      await writeFile(join(root, 'src/a.ts'), after);
      await mkdir(join(journal, `${key}.json.${process.pid}.tmp`));
      return false;
    } }, journal);
    await expect(target.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: key,
      expectedVersion: fileContentVersion(Buffer.from(before)), input: { content: after } })).rejects.toMatchObject({ code: 'EFFECT_TARGET_UNKNOWN' });
    const record = JSON.parse(await readFile(join(journal, `${key}.json`), 'utf8'));
    expect(record.state).toBe('prepared');
    expect((await readdir(join(root, 'src'))).filter(name => name.endsWith('.tmp'))).toEqual([record.temporary]);
    expect(await target.lookup(ref('src/a.ts'), key)).toEqual({ status: 'absent' });
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe(after);
    // A resend after `absent` meets the changed file at the precondition, before anything is journaled or written.
    await expect(new WorkspaceFileTarget(scope, journal).apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: key,
      expectedVersion: fileContentVersion(Buffer.from(before)), input: { content: after } })).rejects.toMatchObject({ code: 'EFFECT_TARGET_PRECONDITION' });
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe(after);
    expect((await readdir(join(root, 'src'))).filter(name => name.endsWith('.tmp'))).toEqual([record.temporary]);
  });

  // Astra 2100: `prepared` is journaled before the temporary file exists, so a crash right there leaves no temporary file; an
  // external writer who then puts the same bytes in place must not turn that into an applied write.
  it('stays unknown for a prepared attempt whose temporary file never existed, even when the file holds the same bytes', async () => {
    const { root, scope, journal } = await workspace(); roots.push(journal);
    const target = new WorkspaceFileTarget(scope, journal), key = '9'.repeat(64), before = 'export const a = 1;\nexport const b = 2;\n';
    await mkdir(journal, { recursive: true, mode: 0o700 });
    await writeFile(join(journal, `${key}.json`), JSON.stringify({ schemaVersion: 2, rel: 'src/a.ts', expected: fileContentVersion(Buffer.from(before)),
      next: fileContentVersion(Buffer.from('same bytes\n')), temporary: '.a.ts.deckent-000000000009.tmp', state: 'prepared', escapedTo: null }));
    await writeFile(join(root, 'src', 'a.ts'), 'same bytes\n');
    expect(await target.lookup(ref('src/a.ts'), key)).toBeNull();
    await writeFile(join(root, 'src', 'a.ts'), before);
    expect(await target.lookup(ref('src/a.ts'), key)).toBeNull();
  });

  // Astra 2094 R2 (inverted repro): Node cannot stop a same-user process from moving the parent during the write, but such a write is
  // detected after the rename, journaled `escaped` with where it went, reported unknown, and never reported as done.
  it('reports a write whose parent was moved out of the workspace during it as escaped and unknown, never as done', async () => {
    const { root, scope, journal } = await workspace(); roots.push(journal);
    const outside = join(root, '..', `${root.split('/').at(-1)}-moved`); roots.push(outside);
    let moved = false;
    const wrapped = { ...scope, async verify(handle: Parameters<typeof scope.verify>[0], rel: string) {
      const ok = await scope.verify(handle, rel);
      if (ok && rel === 'src' && !moved) { moved = true; await rename(join(root, 'src'), outside); }
      return ok;
    } };
    const target = new WorkspaceFileTarget(wrapped, journal), key = '4'.repeat(64);
    await expect(target.apply({ target: ref('src/a.ts'), operation: { id: 'workspace.file.write', version: 1 }, idempotencyKey: key,
      expectedVersion: fileContentVersion(Buffer.from('export const a = 1;\nexport const b = 2;\n')), input: { content: 'after\n' } }))
      .rejects.toMatchObject({ code: 'EFFECT_TARGET_UNKNOWN' });
    expect(await readFile(join(outside, 'a.ts'), 'utf8')).toBe('after\n');
    expect(JSON.parse(await readFile(join(journal, `${key}.json`), 'utf8'))).toMatchObject({ state: 'escaped', escapedTo: outside });
    expect(await target.lookup(ref('src/a.ts'), key)).toBeNull();
  });
});

describe('the write floor and the deny list as protected places (REV-376)', () => {
  it('keeps every place of the earlier list, adds the files that run or steer unnoticed, and leaves everyday code', () => {
    const earlier = ['.github/a', '.github/a/.github/b', '.github/scripts/x.sh', '.github/x.config.js', '.github/.gitignore', '.gitlab-ci.yml', '.circleci/a', '.husky/a', 'x/.husky/a.sh', 'package.json', 'scripts/package.json', 'package-lock.json', '.deckent/a.sh', '.claude/a.sh', '.cursor/a.config.js',
      '.agents/scripts/a', 'DECKENT.md', 'AGENTS.md', 'CLAUDE.md', 'Makefile', 'Dockerfile'];
    for (const path of [...earlier, 'x/.gitattributes', 'x/.gitmodules', 'Package.JSON', '.G\u200Bithub/a', '.\uFF47ithub/a']) expect(isWriteApprovalFloored(path), path).toBe(true);
    for (const path of ['src/a.ts', 'scripts/a.sh', 'x/tsconfig.json', 'x/.github/workflows/a.yml', 'eslint.config.js', 'x/.gitignore', 'src/package.ts']) expect(isWriteApprovalFloored(path), path).toBe(false);
  });
  it('denies a secret or repository path in any letter case', async () => {
    const { scope } = await workspace();
    for (const path of ['.env', '.ENV', 'a/.Env.local', '.GIT/config', 'x/ID_RSA', 'K.PEM']) expect(scope.denied(path), path).toBe(true);
    expect(scope.denied('src/A.ts')).toBe(false);
  });
});
