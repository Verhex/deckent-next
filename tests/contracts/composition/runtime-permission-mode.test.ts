import { chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getConfigFieldDefault, withConfigWriteLock } from '#platform/index.js';
import { createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';
import { withMcpPrincipal } from '#adapters/index.js';
import * as scoped from '#composition/core/scoped-request/index.js';
import { closeModeRuntimes, me, modeRuntime, rule } from '../support/agent-turn-modes.js';
import { createTerminalRuntimeClient } from '../support/terminal-runtime-client.js';
import { personEnv } from '../support/person-env.js';

// T-L4 slice 4c (MODES-3: v17 names, bindings v3) on the real runtime service: a person reads and sets their own permission mode. The service
// replaces bindings.json atomically (temp + rename, conditional on the revision the caller read), only the caller's own entries change,
// the change needs a company `permission-mode`/`set` grant and is audited before it is applied; the next turn uses the new mode.
afterEach(closeModeRuntimes);
const other = { issuer: 'another-host', subject: '4242' };
const theirs = { id: 'their-mode', principal: other, scopes: ['scope'], mode: 'full-auto' };
const lookalike = { id: 'lookalike', principal: { issuer: 'idp', subject: me[0]!.subject }, scopes: ['scope'], mode: 'full-auto' };
const roleBinding = { id: 'readers', principals: [me[0], other], roles: ['reader'], scopes: ['scope'] };
const editEligible = [rule('edit-tools', 'agent-tool', ['edit_file', 'write_file'], 'require-approval', true), rule('file-write', 'operation', ['workspace.file.write'], 'allow')];
const setGrant = (effect: 'allow' | 'require-approval' = 'allow') => rule('mode-set', 'permission-mode', ['full-auto', 'full-access'], effect, false, ['set']);
type Runtime = Awaited<ReturnType<typeof modeRuntime>>;

async function authority(f: Runtime, grants: Record<string, unknown>[], version: 1 | 2 = 2) {
  const base = await readFile(join(f.data, 'policy.json'), 'utf8').then(text => JSON.parse(text) as { grants: Record<string, unknown>[] });
  const kept = base.grants.filter(grant => ['invoke', 'scope', 'decide'].includes(String(grant['id'])));
  await writeFile(join(f.data, 'policy.json'), JSON.stringify(version === 2
    ? { schemaVersion: 2, revision: 'p1', roles: [{ id: 'reader', permissions: [{ id: 'read', effect: 'allow', actions: ['invoke'], resource: { kind: 'agent-tool', ids: ['read_file'] } }] }],
      separationOfDuties: [], restrictions: [], grants: [...kept, ...grants] }
    : { schemaVersion: 1, revision: 'p1', restrictions: [], grants: [...kept, ...grants] }), { mode: 0o600 });
  await writeFile(join(f.data, 'bindings.json'), JSON.stringify({ schemaVersion: 2, revision: 'b1', bindings: [roleBinding], modes: [theirs, lookalike] }), { mode: 0o600 });
}
const clientEnv = (f: Runtime) => ({ env: { HOME: join(f.project, '..', 'home'), PATH: process.env.PATH ?? '/usr/bin:/bin' } });
// SEC-1 (owner A48-D5): a mode change needs the service-held terminal witness, so the person's client is a real PTY peer; `sdk` is a plain process.
const client = (f: Runtime) => createTerminalRuntimeClient(f.project, clientEnv(f));
const sdk = (f: Runtime) => createConfiguredRuntimeClient(f.project, clientEnv(f));
const bindings = async (f: Runtime) => JSON.parse(await readFile(join(f.data, 'bindings.json'), 'utf8')) as { schemaVersion: number; revision: string; bindings: unknown[]; modes: unknown[] };
const changes = (f: Runtime) => f.audit().map(record => record.event.subject).filter(subject => subject['kind'] === 'permission-mode-change');

describe.skipIf(process.platform !== 'linux')('permission mode read and write through the runtime service (T-L4 slice 4c)', () => {
  it('sets the caller\'s own mode atomically, keeps every other entry, audits the decision and lowers the next turn', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    const runtime = client(f);
    const before = await stat(join(f.data, 'bindings.json'), { bigint: true });
    const shown = await runtime.inspectPermissionMode({ schemaVersion: 1, scopeId: 'scope' });
    expect(shown).toEqual({ schemaVersion: 1, scopeId: 'scope', supported: true, mode: 'standart', askEdits: false, revision: 'p1+b1', eligible: true, fullAccess: true, fullAuto: true });
    const changed = await runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: shown.revision });
    expect(changed).toMatchObject({ scopeId: 'scope', supported: true, mode: 'full-auto', previous: 'standart', changed: true, eligible: true });
    expect(changed.revision).toMatch(/^p1\+m-[0-9a-f]{40}$/u);
    // Replaced, not rewritten in place: a new inode, the same owner and mode; every other entry and the role bindings are unchanged.
    const after = await stat(join(f.data, 'bindings.json'), { bigint: true });
    expect(after.ino).not.toBe(before.ino);
    expect({ uid: after.uid, mode: after.mode & 0o777n }).toEqual({ uid: before.uid, mode: 0o600n });
    const file = await bindings(f);
    // The first write upgrades the v2 file to v3 (the v2 entries of other people come back in their v3 form, unchanged in meaning).
    expect(file).toEqual({ schemaVersion: 3, revision: changed.revision.slice(3), bindings: [roleBinding],
      modes: [theirs, lookalike, { id: expect.stringMatching(/^m-[0-9a-f]{16}$/u), principal: me[0], scopes: ['scope'], mode: 'full-auto' }] });
    expect(await runtime.inspectPermissionMode({ schemaVersion: 1, scopeId: 'scope' })).toMatchObject({ mode: 'full-auto', revision: changed.revision });
    expect(changes(f)).toEqual([{ kind: 'permission-mode-change', requested: 'full-auto', previous: 'standart', decision: { effect: 'allow', ruleId: 'mode-set' },
      bindingsRevision: { before: 'b1', after: file.revision }, askEdits: { requested: false, previous: false }, policyDigestBefore: expect.stringMatching(/^[a-f0-9]{64}$/), policyDigest: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
    expect(f.audit()[0]!.event).toMatchObject({ principal: me[0], scopeId: 'scope', policyRevision: 'p1+b1' });
    // The next turn decides on the new mode: the eligible ordinary edit runs without a card and writes its own audit event.
    const turn = await f.call('edit_file', { path: 'src/a.ts', old_string: 'a = 1', new_string: 'a = 2' });
    expect(turn).toMatchObject({ card: false, status: 'ok' });
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('export const a = 2;\n');
    expect(f.audit().map(record => record.event.subject['kind'])).toEqual(['permission-mode-change', 'permission-mode']);
    expect(f.audit()[1]!.event).toMatchObject({ policyRevision: changed.revision, subject: { mode: 'full-auto', grants: { company: 'edit-tools', person: (file.modes[2] as { id: string }).id } } });
    // Back to standart: the caller's entry is removed; the others still stand as they were.
    const cleared = await runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'standart', expectedRevision: changed.revision });
    expect(cleared).toMatchObject({ mode: 'standart', previous: 'full-auto', changed: true });
    expect((await bindings(f)).modes).toEqual([theirs, lookalike]);
    // FA-SESSION through the real client and service: the session switch answers the stored mode unchanged and writes nothing.
    const stored = JSON.stringify(await bindings(f));
    const session = await runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-access', expectedRevision: cleared.revision,
      session: { sessionId: 'conversation-1' } });
    expect(session).toMatchObject({ mode: 'standart', fullAccess: true, changed: false, revision: cleared.revision });
    expect(JSON.stringify(await bindings(f))).toBe(stored);
    expect(f.audit().at(-1)!.event.subject).toMatchObject({ kind: 'permission-mode-session', requested: 'full-access', stored: 'standart', sessionId: 'conversation-1' });
  }, 90_000);

  it('SEC-1: a plain SDK process or the MCP actor cannot change the mode (typed refusal before any decision; nothing written or audited); reading stays open', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    const plain = sdk(f), text = await readFile(join(f.data, 'bindings.json'), 'utf8');
    expect(await plain.inspectPermissionMode({ schemaVersion: 1, scopeId: 'scope' })).toMatchObject({ mode: 'standart', revision: 'p1+b1' });
    for (const mode of ['full-auto', 'full-access'] as const) {
      await expect(plain.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode, expectedRevision: 'p1+b1' })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      await expect(withMcpPrincipal(() => plain.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode, expectedRevision: 'p1+b1' })))
        .rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    }
    // The FA-SESSION switch is a mode write too: refused the same way.
    await expect(plain.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-access', expectedRevision: 'p1+b1', session: { sessionId: 'conversation-1' } }))
      .rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    // Q1 (Answer 205): a real PTY peer launched with an AI-agent marker of the floor is refused too: the service reads the peer's launch environment.
    const marked = createTerminalRuntimeClient(f.project, clientEnv(f), { ...personEnv(process.env), [getConfigFieldDefault('cli').agentEnvironment[0]!]: '1' });
    await expect(marked.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1+b1' })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(text);
    expect(f.audit()).toEqual([]);
    // A marked terminal may make its own mode stricter (audited like any switch); a wider, unchanged or session move stays refused with nothing written, as does a stricter move from a plain process or the MCP actor.
    const refused = { code: 'AUTHORITY_WITNESS_REQUIRED' }, own = { schemaVersion: 1 as const, scopeId: 'scope' }, stricter = { ...own, mode: 'standart' as const, askEdits: true, expectedRevision: 'p1+b1' };
    await expect(plain.setPermissionMode(stricter)).rejects.toMatchObject(refused); await expect(withMcpPrincipal(() => plain.setPermissionMode(stricter))).rejects.toMatchObject(refused); await expect(marked.setPermissionMode(stricter)).rejects.toMatchObject(refused); // no key yet: a marked terminal creates none
    const raised = await client(f).setPermissionMode({ ...own, mode: 'full-auto', expectedRevision: 'p1+b1' }), tightened = await marked.setPermissionMode({ ...own, mode: 'full-auto', askEdits: true, expectedRevision: raised.revision }), held = await readFile(join(f.data, 'bindings.json'), 'utf8');
    expect(tightened).toMatchObject({ mode: 'full-auto', askEdits: true, previous: 'full-auto', changed: true }); expect(changes(f).at(-1)).toMatchObject({ requested: 'full-auto', previous: 'full-auto', askEdits: { requested: true, previous: false } }); for (const move of [{ mode: 'full-access' }, { mode: 'full-auto', askEdits: false }, { mode: 'full-auto' }, { mode: 'full-access', session: { sessionId: 'conversation-1' } }] as const) await expect(marked.setPermissionMode({ ...own, expectedRevision: tightened.revision, ...move })).rejects.toMatchObject(refused);
    expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(held); expect(changes(f)).toHaveLength(2); const lowered = await marked.setPermissionMode({ ...own, mode: 'standart', expectedRevision: tightened.revision }); expect(lowered).toMatchObject({ mode: 'standart', askEdits: true, previous: 'full-auto', changed: true });
    const stored = await client(f).setPermissionMode({ ...own, mode: 'full-access', expectedRevision: lowered.revision }); /* a stored full-access runs standart in a turn: full-auto from it widens */ await expect(marked.setPermissionMode({ ...own, mode: 'full-auto', expectedRevision: stored.revision })).rejects.toMatchObject(refused);
    expect(await marked.setPermissionMode({ ...own, mode: 'standart', expectedRevision: stored.revision })).toMatchObject({ mode: 'standart', previous: 'full-access', changed: true }); expect(changes(f)).toHaveLength(5);
  }, 90_000);

  it('answers a held authority write lock with its own typed refusal (PERMISSION_MODE_LOCKED) that names the lock; nothing is written or audited', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    const runtime = client(f), text = await readFile(join(f.data, 'bindings.json'), 'utf8');
    const outcome = await withConfigWriteLock(join(f.data, 'policy.json'), () =>
      runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1+b1' }).then(() => null, (error: unknown) => error), 2_000);
    expect(outcome).toMatchObject({ code: 'PERMISSION_MODE_LOCKED', params: { pid: process.pid } });
    expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(text);
    expect(changes(f)).toEqual([]);
  }, 90_000);

  it('refuses without a set grant, and on a require-approval grant, with a typed refusal: the file stays byte-identical and the refusal is audited', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, editEligible);
    const runtime = client(f), text = await readFile(join(f.data, 'bindings.json'), 'utf8');
    await expect(runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1+b1' })).rejects.toMatchObject({ code: 'PERMISSION_MODE_DENIED', params: { mode: 'full-auto' } });
    await authority(f, [...editEligible, setGrant('require-approval')]);
    await expect(runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1+b1' })).rejects.toMatchObject({ code: 'POLICY_APPROVAL_UNSUPPORTED' });
    expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(text);
    expect(changes(f)).toEqual([
      { kind: 'permission-mode-change', requested: 'full-auto', previous: 'standart', decision: { effect: 'deny', ruleId: null }, bindingsRevision: { before: 'b1', after: null },
        askEdits: { requested: false, previous: false } },
      { kind: 'permission-mode-change', requested: 'full-auto', previous: 'standart', decision: { effect: 'require-approval', ruleId: 'mode-set' }, bindingsRevision: { before: 'b1', after: null },
        askEdits: { requested: false, previous: false } }]);
    // The person's mode is still standart: a narrow shell command would still ask (nothing relaxed it).
    expect(await client(f).inspectPermissionMode({ schemaVersion: 1, scopeId: 'scope' })).toMatchObject({ mode: 'standart', fullAccess: false });
  }, 90_000);

  it('lets a person turn "ask for edits too" on and off without any set grant (owner R4, MODES-3), audited as allowed without a rule', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, editEligible);
    // A bindings v2 `ask` entry reads as standart that asks for every edit too (the migration keeps the person's choice).
    await writeFile(join(f.data, 'bindings.json'), JSON.stringify({ schemaVersion: 2, revision: 'b1', bindings: [roleBinding],
      modes: [theirs, lookalike, { id: 'mine', principal: me[0], scopes: ['scope'], mode: 'ask' }] }), { mode: 0o600 });
    const runtime = client(f);
    expect(await runtime.inspectPermissionMode({ schemaVersion: 1, scopeId: 'scope' })).toMatchObject({ mode: 'standart', askEdits: true, revision: 'p1+b1' });
    expect(await f.call('edit_file', { path: 'src/a.ts', old_string: 'a = 1', new_string: 'a = 2' })).toMatchObject({ card: true, status: 'denied' });
    await expect(runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1+b1' })).rejects.toMatchObject({ code: 'PERMISSION_MODE_DENIED', params: { mode: 'full-auto' } });
    const cleared = await runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'standart', askEdits: false, expectedRevision: 'p1+b1' });
    expect(cleared).toMatchObject({ mode: 'standart', askEdits: false, previous: 'standart', changed: true });
    const file = await bindings(f);
    expect(file).toMatchObject({ schemaVersion: 3, modes: [theirs, lookalike] });
    expect(changes(f)).toEqual([
      { kind: 'permission-mode-change', requested: 'full-auto', previous: 'standart', decision: { effect: 'deny', ruleId: null }, bindingsRevision: { before: 'b1', after: null },
        askEdits: { requested: true, previous: true } },
      { kind: 'permission-mode-change', requested: 'standart', previous: 'standart', decision: { effect: 'allow', ruleId: null }, bindingsRevision: { before: 'b1', after: file.revision },
        askEdits: { requested: false, previous: true }, policyDigestBefore: expect.stringMatching(/^[a-f0-9]{64}$/), policyDigest: expect.stringMatching(/^[a-f0-9]{64}$/) }]); // written changes seal the resulting policy digest
    // The next turn runs the eligible edit without a card (standart), audited with the default's null person entry.
    expect(await f.call('edit_file', { path: 'src/a.ts', old_string: 'a = 1', new_string: 'a = 2' })).toMatchObject({ card: false, status: 'ok' });
    expect(f.audit().at(-1)!.event.subject).toMatchObject({ kind: 'permission-mode', mode: 'standart', grants: { company: 'edit-tools', person: null } });
    // And on again, still without a grant: every edit asks.
    const on = await runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'standart', askEdits: true, expectedRevision: cleared.revision });
    expect(on).toMatchObject({ askEdits: true, changed: true });
    expect(await f.call('edit_file', { path: 'src/a.ts', old_string: 'a = 2', new_string: 'a = 3' })).toMatchObject({ card: true, status: 'denied' });
  }, 90_000);

  it('answers a typed conflict for a stale revision and for one of two concurrent writes; exactly one write lands', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    const runtime = client(f), text = await readFile(join(f.data, 'bindings.json'), 'utf8');
    await expect(runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p0+b0' })).rejects.toMatchObject({ code: 'PERMISSION_MODE_CONFLICT' });
    expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(text);
    const results = await Promise.allSettled((['full-access', 'full-auto'] as const).map(mode =>
      runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode, expectedRevision: 'p1+b1' })));
    const won = results.filter(result => result.status === 'fulfilled'), lost = results.filter(result => result.status === 'rejected');
    expect({ won: won.length, lost: lost.map(result => (result as PromiseRejectedResult).reason?.code) }).toEqual({ won: 1, lost: ['PERMISSION_MODE_CONFLICT'] });
    const winner = (won[0] as PromiseFulfilledResult<{ mode: string; revision: string }>).value;
    const file = await bindings(f);
    expect(`p1+${file.revision}`).toBe(winner.revision);
    expect(file.modes.filter(entry => (entry as { principal: { subject: string; issuer: string } }).principal.issuer === me[0]!.issuer)).toEqual([
      expect.objectContaining({ mode: winner.mode, scopes: ['scope'] })]);
  }, 90_000);

  it('keeps a read-only (0400) bindings file read-only and refuses modes on a v1 policy without touching any file', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    await chmod(join(f.data, 'bindings.json'), 0o400);
    const runtime = client(f);
    await runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1+b1' });
    expect((await stat(join(f.data, 'bindings.json'))).mode & 0o777).toBe(0o400);
    await chmod(join(f.data, 'bindings.json'), 0o600);
    await authority(f, [setGrant()], 1);
    const text = await readFile(join(f.data, 'bindings.json'), 'utf8');
    expect(await runtime.inspectPermissionMode({ schemaVersion: 1, scopeId: 'scope' })).toEqual({ schemaVersion: 1, scopeId: 'scope', supported: false, mode: 'standart', askEdits: false,
      revision: 'p1', eligible: false, fullAccess: false, fullAuto: false });
    await expect(runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1' })).rejects.toMatchObject({ code: 'PERMISSION_MODE_UNSUPPORTED' });
    expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(text);
  }, 90_000);

  it('applies nothing when the decision cannot be audited', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    const runtime = client(f), text = await readFile(join(f.data, 'bindings.json'), 'utf8');
    f.exec("CREATE TRIGGER audit_refuses BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT,'unavailable'); END;");
    await expect(runtime.setPermissionMode({ schemaVersion: 1, scopeId: 'scope', mode: 'full-auto', expectedRevision: 'p1+b1' })).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(text);
    expect(await runtime.inspectPermissionMode({ schemaVersion: 1, scopeId: 'scope' })).toMatchObject({ mode: 'standart', revision: 'p1+b1' });
  }, 90_000);
});

describe.skipIf(process.platform !== 'linux')('a marked terminal on first use (beta.2.2)', () => {
  // Every file of the fixture (project, data, home), the ledger's own files aside: a refusal must create no identity, key or lock file.
  const files = async (f: Runtime) => (await readdir(dirname(f.project), { recursive: true })).filter(name => !/ledger|\.sqlite|-wal$|-shm$|-journal$/u.test(name)).sort();
  const own = { schemaVersion: 1 as const, scopeId: 'scope' }, refused = { code: 'AUTHORITY_WITNESS_REQUIRED' };
  const keyless = (names: readonly string[]) => !names.some(name => name.endsWith(getConfigFieldDefault('approvals').keyFile));
  it('on a never-audited install a marked terminal creates nothing: every request, a provable narrowing too, is refused and the files, bindings and audit stay as they were', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    const before = await files(f), text = await readFile(join(f.data, 'bindings.json'), 'utf8');
    expect(keyless(before)).toBe(true); expect(f.audit()).toEqual([]);
    const ci = createTerminalRuntimeClient(f.project, clientEnv(f), { ...personEnv(process.env), CI: 'true' });
    for (const move of [{ mode: 'full-auto', expectedRevision: 'p1+b1' }, { mode: 'standart', expectedRevision: 'p1+b1' }, { mode: 'standart', askEdits: true, expectedRevision: 'stale' },
      { mode: 'full-access', expectedRevision: 'p1+b1', session: { sessionId: 'conversation-1' } }, { mode: 'standart', askEdits: true, expectedRevision: 'p1+b1' }] as const)
      await expect(ci.setPermissionMode({ ...own, ...move })).rejects.toMatchObject(refused);
    expect(await files(f)).toEqual(before); expect(await readFile(join(f.data, 'bindings.json'), 'utf8')).toBe(text); expect(f.audit()).toEqual([]);
  }, 90_000);

  it('a revision another writer changes between the read-only proof and the write refuses the marked request and creates nothing; the CI marker then narrows', async () => {
    const f = await modeRuntime({ grants: [], mode: null });
    await authority(f, [...editEligible, setGrant()]);
    const path = join(f.data, 'bindings.json'), before = await files(f), ci = createTerminalRuntimeClient(f.project, clientEnv(f), { ...personEnv(process.env), CI: 'true' });
    // The injected second writer: when the marked request opens its write context (after its read-only proof), the bindings revision changes first.
    const rewrite = (revision: string) => async () => { await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), revision }), { mode: 0o600 }); };
    const real = scoped.loadConfiguredPeerScopeContext;
    let race: (() => Promise<void>) | null = rewrite('b-other');
    const hook = vi.spyOn(scoped, 'loadConfiguredPeerScopeContext').mockImplementation(async (...args) => { if (args[4] === 'write' && race) { const run = race; race = null; await run(); } return real(...args); });
    try {
      await expect(ci.setPermissionMode({ ...own, mode: 'standart', askEdits: true, expectedRevision: 'p1+b1' })).rejects.toMatchObject(refused);
      expect(race).toBeNull(); expect(await files(f)).toEqual(before); expect(keyless(before)).toBe(true); expect(f.audit()).toEqual([]);
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ revision: 'b-other' }); // only the other writer's change
      // With a key (the person's own switch first), the same race ends at the atomic revision check: refused, nothing new is written or audited.
      const person = await client(f).setPermissionMode({ ...own, mode: 'full-auto', expectedRevision: 'p1+b-other' }), keyed = await files(f), audited = f.audit().length;
      race = rewrite('b-later');
      await expect(ci.setPermissionMode({ ...own, mode: 'standart', expectedRevision: person.revision })).rejects.toMatchObject({ code: 'PERMISSION_MODE_CONFLICT' });
      expect(race).toBeNull(); expect(await files(f)).toEqual(keyed); expect(f.audit()).toHaveLength(audited);
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ revision: 'b-later', modes: expect.arrayContaining([expect.objectContaining({ principal: me[0], mode: 'full-auto' })]) });
    } finally { hook.mockRestore(); }
    // The same CI-marked terminal narrows on the current revision, and that switch is recorded like any switch.
    const now = await ci.inspectPermissionMode(own);
    expect(await ci.setPermissionMode({ ...own, mode: 'standart', expectedRevision: now.revision })).toMatchObject({ mode: 'standart', previous: 'full-auto', changed: true });
    expect(changes(f).at(-1)).toMatchObject({ requested: 'standart', previous: 'full-auto' });
  }, 90_000);
});
