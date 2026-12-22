import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openTerminalSessionStore } from '#adapters/index.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));
async function store(limits?: { maxSessions: number; maxFileBytes: number; previewChars: number }) {
  const directory = await mkdtemp(join(tmpdir(), 'dn-sessions-')); roots.push(directory);
  return { directory, sessions: openTerminalSessionStore(directory, limits) };
}
const call = { id: 'c1', name: 'read_file', argumentsJson: '{"path":"a.ts"}' };
const history = (question: string) => [{ role: 'system' as const, content: 'SYSTEM' }, { role: 'user' as const, content: question },
  { role: 'assistant' as const, content: '', toolCalls: [call] }, { role: 'tool' as const, toolCallId: 'c1', name: 'read_file', content: 'export const a = 1;' },
  { role: 'assistant' as const, content: 'It exports a.', toolCalls: [] }];

describe.skipIf(process.platform === 'win32')('requires POSIX private session files and no-follow opening', () => {
it('U7 filters two principals and folders, keeps legacy sessions at their owner/root and prunes origins with titles', async () => {
  const { directory, sessions } = await store({ maxSessions: 5, maxFileBytes: 1_000_000, previewChars: 20 });
  const principal = { issuer: 'before-hostname-change', subject: String(process.getuid!()) }, other = { issuer: 'other', subject: String(process.getuid!() + 1) };
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()], legacy = randomUUID();
  for (const [index, id] of ids.entries()) await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 's', updatedAtMs: index + 1, messages: history('q') },
    { schemaVersion: 1, principal: index < 2 ? principal : other, folder: index % 2 ? 'a' : '' });
  await sessions.save({ schemaVersion: 1, sessionId: legacy, scopeId: 's', updatedAtMs: 5, messages: history('legacy') });
  const list = async (subject: string, folder: string) => (await sessions.list('s', { principal: { issuer: 'new-hostname', subject }, folder, allFolders: folder === 'all' })).map(row => row.sessionId);
  expect(await list(principal.subject, 'a')).toEqual([ids[1]]);
  expect(await list(principal.subject, '')).toEqual([legacy, ids[0]]);
  expect(await list(principal.subject, 'all')).toEqual([legacy, ids[1], ids[0]]);
  expect(await list(other.subject, 'all')).toEqual([ids[3], ids[2]]);
  expect(await sessions.list('s', { principal, folder: 'all' })).toEqual([]); // A folder named "all" never widens the list.
  const origin = join(directory, `${ids[1]}.json.origin`), bytes = await readFile(origin, 'utf8');
  expect(JSON.parse(bytes)).toEqual({ schemaVersion: 1, principal, folder: 'a' });
  expect((await stat(origin)).mode & 0o777).toBe(0o600);
  // A resumed conversation retains its start folder; snapshot v1 remains readable by the previous release.
  await sessions.save({ schemaVersion: 1, sessionId: ids[1]!, scopeId: 's', updatedAtMs: 6, messages: history('resumed') }, { schemaVersion: 1, principal, folder: '' });
  expect(await readFile(origin, 'utf8')).toBe(bytes);
  expect(JSON.parse(await readFile(join(directory, `${ids[1]}.json`), 'utf8'))).not.toHaveProperty('origin');
  await chmod(origin, 0o644);
  expect(await list(principal.subject, 'a')).toEqual([]);
  await chmod(origin, 0o600);
  await sessions.rename('s', ids[0]!, 'old title');
  await sessions.save({ schemaVersion: 1, sessionId: randomUUID(), scopeId: 's', updatedAtMs: 7, messages: history('new') }, { schemaVersion: 1, principal, folder: '' });
  for (const suffix of ['', '.title', '.origin']) expect(await readdir(directory)).not.toContain(`${ids[0]}.json${suffix}`);
});
it('saves the whole history as one owner-only snapshot per session and resumes exactly the latest one, never duplicated', async () => {
  const { directory, sessions } = await store(), id = randomUUID();
  await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'live', updatedAtMs: 1, messages: history('what does a.ts export?') });
  // A compaction rewrites the snapshot: the resumed history is exactly the latest, with no pre-compaction messages (legacy defect).
  const compacted = [{ role: 'user' as const, content: '[summary]' }, { role: 'user' as const, content: 'and b.ts?' }];
  await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'live', updatedAtMs: 2, messages: compacted });
  expect(await sessions.load('live', id)).toEqual(compacted);
  expect(await readdir(directory)).toEqual([`${id}.json`]);
  expect((await stat(join(directory, `${id}.json`))).mode & 0o777).toBe(0o600);
  // The system prompt is never stored; another scope sees nothing; a malformed id is refused.
  await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'live', updatedAtMs: 3, messages: history('q') });
  expect((await sessions.load('live', id))!.some(message => message.role === 'system')).toBe(false);
  expect(await sessions.load('other', id)).toBeNull(); expect(await sessions.list('other')).toEqual([]);
  expect(await sessions.load('live', '../escape')).toBeNull();
  expect(await sessions.list('live')).toEqual([{ sessionId: id, updatedAtMs: 3, messages: 4, preview: 'q' }]);
  const previewId = randomUUID();
  const context = ['[Deckent context render v2; carry v1]', '[Deckent context summary: old]', '[Deckent context excerpt: old]']
    .map(content => ({ role: 'user' as const, content }));
  for (const request of [['first', 'steer'], []]) {
    const messages = [...context, ...request.map(content => ({ role: 'user' as const, content }))];
    await sessions.save({ schemaVersion: 1, sessionId: previewId, scopeId: 'live', updatedAtMs: 2, messages });
    expect((await sessions.list('live')).find(row => row.sessionId === previewId)?.preview).toBe(request[0] ?? '');
  }
  // 267: a marked `@file` attachment message keeps its mark and the list names the session by the typed line; every snapshot is written as v2
  // (Astra 4220), so an unmarked message is never read with the shape before 267.
  const marked = [{ role: 'user' as const, content: '--- attached file a.txt (1 bytes) ---\nA\n--- end of a.txt ---', attachment: true as const },
    { role: 'user' as const, content: 'sum @a.txt' }], other = randomUUID();
  await sessions.save({ schemaVersion: 1, sessionId: other, scopeId: 'live', updatedAtMs: 4, messages: marked });
  expect(JSON.parse(await readFile(join(directory, `${other}.json`), 'utf8'))).toMatchObject({ schemaVersion: 2, messages: marked });
  expect(await sessions.load('live', other)).toEqual(marked); expect((await sessions.list('live'))[0]).toMatchObject({ sessionId: other, preview: 'sum @a.txt' });
  expect(JSON.parse(await readFile(join(directory, `${id}.json`), 'utf8')).schemaVersion).toBe(2);
  // Astra 4027/4220: an unmarked line that starts like a file block, or has one after a blank line, is the person's whole text: it names the session
  // and loads unsplit.
  const typed = [marked[0]!.content, `look\n\n${marked[0]!.content}`].map(content => ({ role: 'user' as const, content }));
  await sessions.save({ schemaVersion: 1, sessionId: other, scopeId: 'live', updatedAtMs: 5, messages: typed });
  expect((await sessions.list('live'))[0]).toMatchObject({ sessionId: other, preview: '--- attached file a.txt (1 bytes) --- A --- end of a.txt ---' });
  expect(JSON.parse(await readFile(join(directory, `${other}.json`), 'utf8')).schemaVersion).toBe(2); expect(await sessions.load('live', other)).toEqual(typed);
  // Only a v1 file from before 267 is read with that shape: its combined message (typed text, then its file blocks) loads as the marked pair.
  const legacy = randomUUID(), combined = [{ role: 'user' as const, content: `look\n\n${marked[0]!.content}` }];
  await writeFile(join(directory, `${legacy}.json`), JSON.stringify({ schemaVersion: 1, sessionId: legacy, scopeId: 'live', updatedAtMs: 6, messages: combined }), { mode: 0o600 });
  expect(await sessions.load('live', legacy)).toEqual([marked[0], { role: 'user', content: 'look' }]); expect((await sessions.list('live'))[0]).toMatchObject({ sessionId: legacy, preview: 'look' });
});

it('redacts known secret shapes before writing and refuses a symlinked snapshot', async () => {
  const { directory, sessions } = await store(), id = randomUUID();
  const secret = 'sk-ant-api03-' + 'A'.repeat(40);
  await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'live', updatedAtMs: 1,
    messages: [{ role: 'user', content: `my key is ${secret}` }, { role: 'assistant', content: 'noted', toolCalls: [] }] });
  const raw = await readFile(join(directory, `${id}.json`), 'utf8');
  expect(raw).not.toContain(secret); expect(raw).toContain('[REDACTED]');
  const outside = join(directory, '..', `outside-${randomUUID()}.json`), linked = randomUUID();
  await writeFile(outside, raw.replace(id, linked)); roots.push(outside);
  await symlink(outside, join(directory, `${linked}.json`));
  expect(await sessions.load('live', linked)).toBeNull();
  expect((await sessions.list('live')).map(summary => summary.sessionId)).toEqual([id]);
});

it('redacts a large snapshot in linear time (a long letter run once made the URL-credential pattern quadratic)', async () => {
  const { sessions } = await store(), started = performance.now();
  await sessions.save({ schemaVersion: 1, sessionId: randomUUID(), scopeId: 'live', updatedAtMs: 1,
    messages: [{ role: 'user', content: 'x'.repeat(150_000) }, { role: 'assistant', content: 'see postgres://admin:s3cret@db:5432', toolCalls: [] }] });
  expect(performance.now() - started).toBeLessThan(2_000);
});

it('keeps at most the configured number of sessions, oldest removed first', async () => {
  const { directory, sessions } = await store({ maxSessions: 2, maxFileBytes: 1_000_000, previewChars: 20 });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, id] of ids.entries()) await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'live', updatedAtMs: index + 1, messages: history(`q${index}`) });
  expect((await readdir(directory)).sort()).toEqual([`${ids[1]}.json`, `${ids[2]}.json`].sort());
  expect((await sessions.list('live')).map(summary => summary.sessionId)).toEqual([ids[2], ids[1]]);
  await expect(sessions.save({ schemaVersion: 1, sessionId: randomUUID(), scopeId: 'live', updatedAtMs: 9,
    messages: [{ role: 'user', content: 'x'.repeat(2_000_000) }] })).rejects.toThrow('TERMINAL_SESSION_TOO_LARGE');
});

it('applies the session cap per scope and never unlinks another scope or an unreadable file', async () => {
  const { directory, sessions } = await store({ maxSessions: 2, maxFileBytes: 1_000_000, previewChars: 20 });
  const save = (scopeId: string, id: string, updatedAtMs: number) => sessions.save({ schemaVersion: 1, sessionId: id, scopeId, updatedAtMs, messages: history('q') });
  const b = [randomUUID(), randomUUID()], a = [randomUUID(), randomUUID(), randomUUID()], corrupt = `${randomUUID()}.json`;
  await writeFile(join(directory, corrupt), '{not json');
  for (const [index, id] of b.entries()) await save('B', id, index + 1);
  for (const [index, id] of a.entries()) await save('A', id, index + 10);
  expect((await sessions.list('B')).map(summary => summary.sessionId)).toEqual([b[1], b[0]]);
  expect((await sessions.list('A')).map(summary => summary.sessionId)).toEqual([a[2], a[1]]);
  expect(await readdir(directory)).toContain(corrupt);
  expect(await readdir(directory)).not.toContain(`${a[0]}.json`);
});

it('preserves another scope with older timestamps during interleaved cap pruning (TC-0 regression)', async () => {
  const { directory, sessions } = await store({ maxSessions: 1, maxFileBytes: 1_000_000, previewChars: 20 });
  const a = [randomUUID(), randomUUID()], b = randomUUID();
  await sessions.save({ schemaVersion: 1, sessionId: b, scopeId: 'B', updatedAtMs: 1, messages: history('keep B') });
  const bBytes = await readFile(join(directory, `${b}.json`), 'utf8');
  for (const [index, id] of a.entries()) await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'A', updatedAtMs: 10 + index, messages: history('A') });
  expect(await readFile(join(directory, `${b}.json`), 'utf8')).toBe(bBytes);
  expect(await sessions.load('B', b)).toEqual(history('keep B').slice(1));
  expect(await sessions.load('A', a[0]!)).toBeNull(); expect(await sessions.load('A', a[1]!)).not.toBeNull();
  expect(await sessions.load('A', b)).toBeNull(); expect((await readdir(directory)).sort()).toEqual([`${a[1]}.json`, `${b}.json`].sort());
});

});

describe.skipIf(process.platform === 'win32')('T5 session titles', () => {
  it('names a saved session of this scope, lists the title, redacts secrets and leaves the snapshot file untouched for the previous release', async () => {
    const { directory, sessions } = await store(), id = randomUUID();
    await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'live', updatedAtMs: 1, messages: history('q') });
    const snapshot = await readFile(join(directory, `${id}.json`), 'utf8');
    const secret = 'sk-ant-api03-' + 'A'.repeat(40);
    expect(await sessions.rename('live', id, `  release\n notes ${secret}  `)).toBe(true);
    const [row] = await sessions.list('live');
    expect(row!.title).toBe('release notes [REDACTED]');
    // The snapshot is byte-identical (alpha.53 reads it as before); the title is a private sidecar its listing never opens.
    expect(await readFile(join(directory, `${id}.json`), 'utf8')).toBe(snapshot);
    expect((await readdir(directory)).sort()).toEqual([`${id}.json`, `${id}.json.title`]);
    expect((await stat(join(directory, `${id}.json.title`))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(directory, `${id}.json.title`), 'utf8')).not.toContain(secret);
  });

  it('refuses an unsaved session, another scope, a malformed id and an empty title; bounds the title; removes it with the pruned snapshot', async () => {
    const { directory, sessions } = await store({ maxSessions: 1, maxFileBytes: 1_000_000, previewChars: 120 }), id = randomUUID(), next = randomUUID();
    expect(await sessions.rename('live', id, 'x')).toBe(false);
    await sessions.save({ schemaVersion: 1, sessionId: id, scopeId: 'live', updatedAtMs: 1, messages: history('q') });
    expect(await sessions.rename('other', id, 'x')).toBe(false); expect(await sessions.rename('live', '../escape', 'x')).toBe(false);
    expect(await sessions.rename('live', id, ' \n\t ')).toBe(false);
    expect(await sessions.rename('live', id, 'n'.repeat(500))).toBe(true);
    expect((await sessions.list('live'))[0]!.title).toHaveLength(80);
    await sessions.save({ schemaVersion: 1, sessionId: next, scopeId: 'live', updatedAtMs: 2, messages: history('q2') });
    expect((await readdir(directory)).sort()).toEqual([`${next}.json`]);
  });
});
