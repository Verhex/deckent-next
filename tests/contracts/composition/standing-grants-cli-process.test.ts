import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir, hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { clearConfigCache, getConfigFieldDefault } from '#platform/index.js';
import { getPolicyVocabulary, installationOwnerPermissions, INSTALLATION_OWNER_ROLE_ID } from '#domain/index.js';
import { revokeConfiguredStandingGrant } from '#composition/core/approvals/index.js';
import { cliChildEnv } from '../support/child-env.js';
import { cells } from '#surfaces/core/terminal-render/index.js';
import { terminalProgram } from '../support/approval-terminal.js';
import { personEnv } from '../support/person-env.js';
import { openPtySession } from '../support/pty-session.js';

// PERSISTENT-APPROVALS G6 on the shipped CLI (built binary, real config, ledger, policy files): `policy grants --mine` shows only the caller's own
// standing grants; `policy revoke <id> --yes` removes one through `policy.administer@1` — audited, archived, the other person's grant untouched.
const exec = promisify(execFile); const roots: string[] = [];
const binary = resolve('dist/composition/core/cli/internal/entry.js');
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const me = { issuer: hostname(), subject: String(userInfo().uid) };
const colleague = { issuer: 'idp.example', subject: 'colleague' };
const KEY = 'v1:run_shell:command:npm test';
const standing = (id: string, who: { issuer: string; subject: string }, key: string) => ({ id, effect: 'allow', actions: ['invoke'], scopes: ['proj'], principals: [who], resource: { kind: 'agent-tool-call', ids: [key] } });

async function fixture() {
  const project = await mkdtemp(join(tmpdir(), 'deckent-standing-cli-')); roots.push(project);
  const data = join(project, 'data'); await mkdir(join(project, '.deckent'), { mode: 0o700 });
  const env: NodeJS.ProcessEnv = cliChildEnv({ HOME: join(project, 'home'), DECKENT_LANGUAGE: 'en', NO_COLOR: '1' }); delete env.DECKENT_HOME;
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, inspection: { maxPageSize: 4, policyMaxBytes: 65536 } }));
  const opened = await openConfiguredAttemptStore(project, { env }); opened.store.close();
  const db = new DatabaseSync(opened.path);
  try { db.exec("INSERT OR IGNORE INTO companies(company_id) VALUES('default'); INSERT INTO scope_registry(scope_id,company_id,origin) VALUES('proj','default','start');"); }
  finally { db.close(); }
  const kinds = getPolicyVocabulary().resources.map(resource => resource.kind);
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 2, revision: 'p1', separationOfDuties: [], restrictions: [],
    roles: [{ id: INSTALLATION_OWNER_ROLE_ID, permissions: installationOwnerPermissions(kinds) }],
    grants: [standing('standing-mine', me, KEY), standing('standing-theirs', colleague, 'v1:run_shell:command:make')] }), { mode: 0o600 });
  await writeFile(join(data, 'bindings.json'), JSON.stringify({ schemaVersion: 2, revision: 'b1', modes: [],
    bindings: [{ id: 'root', principals: [me], roles: [INSTALLATION_OWNER_ROLE_ID], scopes: 'all' }] }), { mode: 0o600 });
  return { project, data, env, ledger: opened.path };
}
async function cli(f: { project: string; env: NodeJS.ProcessEnv }, args: readonly string[]) {
  const result = await exec(process.execPath, [binary, ...args, '--json'], { cwd: f.project, env: f.env })
    .catch((failure: { code: number; stdout?: string; stderr: string }) => failure);
  if ('code' in result) return { exit: result.code, stderr: result.stderr, value: result.stdout?.trim() ? JSON.parse(result.stdout) : undefined };
  return { exit: 0, value: JSON.parse(result.stdout) };
}

async function checkNarrowReview(f: Awaited<ReturnType<typeof fixture>>, command: string[], long: string) {
  const fingerprints = new Set<string>();
  for (const [lang, more, last] of [['en', 'Enter for the next page', 'To remove this rule'], ['tr', 'Sonraki sayfa', 'Bu kuralı tüm']] as const) {
    const argv = [...command, '--review', '--lang', lang], env = { ...f.env, TERM: 'xterm' };
    const walked = await terminalProgram(argv, env, f.project, 'narrow', 'review-wrong', true);
    expect(walked.status, walked.output).toBe(256);
    expect(walked.output).toContain('STANDING_FINGERPRINT_MISMATCH');
    expect(walked.output).toContain(lang === 'en' ? 'The fingerprint did not match.' : 'Parmak izi eşleşmedi.');
    expect(walked.output).not.toContain('EFFECT_PRECONDITION_CHANGED');
    expect(walked.output.match(/BEGIN/gu)).toHaveLength(1);
    const pages = walked.output.replaceAll('\r', '').split(' > \n');
    const chunks = pages.map((page, index) => {
      const prompt = index === pages.length - 1 ? last : more;
      expect(page).toContain(prompt);
      const [body, question] = page.split(prompt);
      const lines = body!.split('\n').slice(0, -1);
      const reserve = Math.ceil((cells(prompt + question!.split(' > ')[0] + ' > ') + (prompt === last ? 8 : 1)) / 24);
      expect.soft(lines.length + reserve).toBeLessThanOrEqual(8);
      expect.soft(lines.every(line => cells(line) <= 24)).toBe(true);
      expect(body).not.toMatch(/\b[0-9a-f]{8}\b/u);
      return lines.join('');
    });
    expect.soft(chunks.filter(chunk => chunk.includes('界')).length).toBeGreaterThan(1);
    expect(chunks.join('')).toContain(long);
    const fingerprint = /\b[0-9a-f]{8}\b/u.exec(pages.at(-1)!.split(last)[1]!)![0];
    fingerprints.add(fingerprint);
    const tiny = await terminalProgram(argv, env, f.project, 'tiny', 'review-quit', true);
    expect(tiny.status).toBe(256);
    expect(tiny.output).toContain(lang === 'en' ? 'Enlarge the terminal' : 'Terminali büyütüp');
    expect(tiny.output).not.toMatch(/ > |BEGIN/u);
  }
  expect(fingerprints.size).toBe(2);
}

describe.skipIf(process.platform === 'win32')('deckent policy grants / revoke (G6)', () => {
  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] lists only the caller\'s own standing grants and revokes one through the governed operation: audited, archived, the colleague\'s grant untouched', { timeout: 120_000 }, async () => {
    const f = await fixture();
    const listed = await cli(f, ['policy', 'grants', '--mine', '--scope', 'proj']);
    const mine = standing('standing-mine', me, KEY);
    expect(listed).toMatchObject({ exit: 0, value: [{ id: 'standing-mine', key: KEY, tool: 'run_shell', kind: 'command', text: 'npm test' }] });
    // Without --yes and without a terminal the person is not asked: the grant is kept.
    const kept = await cli(f, ['policy', 'revoke', 'standing-mine', '--scope', 'proj']);
    expect(kept.exit).toBe(1);
    expect(kept.value).toMatchObject({ revoked: false, grant: { id: 'standing-mine' } });
    expect(JSON.parse(await readFile(join(f.data, 'policy.json'), 'utf8')).grants).toHaveLength(2);
    // Someone else's grant is not the caller's to revoke.
    const missing = await cli(f, ['policy', 'revoke', 'standing-theirs', '--scope', 'proj', '--yes']);
    expect(missing.exit).toBe(1);
    expect(missing.value).toEqual({ revoked: false, grant: null });
    // --yes confirms the choice; it does not replace the terminal required to decide the governed approval.
    const refused = await cli(f, ['policy', 'revoke', 'standing-mine', '--scope', 'proj', '--yes']);
    expect(refused).toMatchObject({ exit: 1, stderr: expect.stringContaining('APPROVAL_INTERACTIVE_REQUIRED') });
    expect(JSON.parse(await readFile(join(f.data, 'policy.json'), 'utf8')).grants).toHaveLength(2);
    const path = join(f.data, 'policy.json'), original = JSON.parse(await readFile(path, 'utf8'));
    const targets = [KEY, 'v1:edit_file:directory:src/*'];
    const marked = { ...f.env, TERM: 'xterm', [getConfigFieldDefault('cli').agentEnvironment[0]!]: '1' };
    const command = [process.execPath, binary, 'policy', 'revoke', mine.id, '--scope', 'proj'];
    const replace = async (scopes: string[] | 'all', ids: string[] | 'all') => {
      const rule = { ...mine, scopes, resource: { ...mine.resource, ids } };
      const bytes = JSON.stringify({ ...original, grants: [rule, original.grants[1]] });
      await writeFile(path, bytes);
      return { rule, bytes };
    };
    for (const [lang, scopes, ids, words] of [
      ['en', ['proj', 'billing'], targets, ['Command (run_shell): npm test', 'Directory (edit_file): src/*', 'proj', 'billing', 'Removal was not confirmed']],
      ['tr', 'all', targets, ['Komut (run_shell): npm test', 'Dizin (edit_file): src/*', 'tüm kapsamlar', 'Kaldırma onaylanmadı']],
      ['en', ['proj'], 'all', ['all targets', 'proj']],
    ] as const) {
      const { rule, bytes } = await replace(scopes === 'all' ? scopes : [...scopes], ids);
      const current = await cli(f, ['policy', 'grants', '--mine', '--scope', 'proj']);
      expect(current.value[0].rule).toEqual(rule);
      const cancelled = await terminalProgram([...command, '--lang', lang], marked, f.project, 'tty', 'n');
      expect(cancelled.status).toBe(256);
      expect.soft(cancelled.output).not.toMatch(/interactive terminal|etkileşimli terminal|v1:|\["/u);
      for (const word of words) expect.soft(cancelled.output).toContain(word);
      expect(await readFile(path, 'utf8')).toBe(bytes);
    }
    // A partial or unsafe preview cannot be confirmed, even with --yes.
    const bindings = join(f.data, 'bindings.json'), owner = await readFile(bindings, 'utf8');
    const large = Array.from({ length: 80 }, (_, i) => `v1:run_shell:command:npm run task-${String(i).padStart(3, '0')}`);
    for (const [lang, ids, reason, kept, review, edit] of [
      ['en', large, 'too large', 'It was kept',
        'Ask a policy administrator to review this rule', 'delete only that entry'],
      ['tr', [KEY, 'v1:run_shell:command:echo API_KEY=fictitious'], 'güvenle gösterilemiyor', 'Kural korundu',
        'Politika yöneticisinden bu kuralı incelemesini isteyin', 'yalnız o kaydı silip kaydedin'],
    ] as const) {
      const { bytes } = await replace(['proj'], [...ids]);
      const nextStep = 'deckent policy revoke standing-mine --scope proj --review --lang en';
      const refusal = await cli(f, ['policy', 'revoke', mine.id, '--scope', 'proj', '--lang', lang, '--yes']);
      expect.soft(refusal).toMatchObject({ exit: 1, value: { revoked: false, grant: { rule: null },
        code: lang === 'en' ? 'STANDING_REVIEW_REQUIRED' : 'STANDING_REVIEW_UNSAFE',
        message: expect.stringContaining(reason), nextStep: lang === 'en' ? nextStep : expect.stringContaining(review) } });
      const grants = [process.execPath, binary, 'policy', 'grants', '--scope', 'proj', '--lang', lang];
      const list = await terminalProgram(grants, marked, f.project);
      expect(list.status).toBe(0);
      expect.soft(list.output).not.toContain(kept);
      const blocked = await terminalProgram([...command, '--yes', '--lang', lang], marked, f.project);
      expect(blocked.status).toBe(256);
      expect(blocked.output).toContain(kept);
      for (const output of [list.output, blocked.output]) {
        for (const word of [mine.id, reason, lang === 'en' ? nextStep : review]) expect.soft(output).toContain(word);
        for (const word of [path, edit]) expect.soft(output).not.toContain(word);
        expect(output).not.toMatch(/fictitious|task-000|y\/N/u);
      }
      const denied = await terminalProgram([...command, '--review', '--lang', lang], marked, f.project, 'tty', 'review-match', lang === 'tr');
      expect(denied.status, denied.output).toBe(256);
      expect(denied.output).toContain(lang === 'en' ? 'AUTHORITY_WITNESS_REQUIRED' : review);
      expect(denied.output).not.toMatch(/task-000|fictitious/u);
      // The grant still belongs to me, but only my colleague administers this policy.
      await writeFile(bindings, owner.replace(JSON.stringify(me), JSON.stringify(colleague)));
      for (const [argv, status] of [[grants, 0], [[...command, '--yes', '--lang', lang], 256]] as const) {
        const member = await terminalProgram([...argv], marked, f.project);
        expect(member.status, member.output).toBe(status);
        expect.soft(member.output).toContain(review);
        expect.soft(member.output.includes(kept)).toBe(status !== 0);
        for (const word of [path, edit, 'fictitious', 'task-000']) expect.soft(member.output).not.toContain(word);
      }
      await writeFile(bindings, owner);
      expect(await readFile(path, 'utf8')).toBe(bytes);
    }
    // Change just the second target while the question is open. No stale answer may delete the replacement.
    const shown = await replace(['proj', 'billing'], targets);
    const updated = [KEY, 'v1:edit_file:directory:docs/*'];
    let changed = '';
    await expect(revokeConfiguredStandingGrant(f.project, { scopeId: 'proj', id: mine.id, reason: 'Reviewed',
      confirm: async grant => {
        expect(grant.rule).toEqual(shown.rule);
        changed = (await replace(['proj', 'billing'], updated)).bytes;
        return true;
      } }, { env: f.env })).rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
    expect(await readFile(path, 'utf8')).toBe(changed);
    // Owner Q2 (Answer 205): the caller's own revoke stays open from a marked terminal (it only narrows); the governed chain below is unchanged.
    const revoked = await terminalProgram(['sh', '-c', 'exec "$@" 2>preview', 'sh', ...command, '--yes', '--json'], marked, f.project);
    expect(revoked.status, revoked.output).toBe(0);
    const preview = await readFile(join(f.project, 'preview'), 'utf8');
    for (const word of [mine.id, 'npm test', 'docs/*', 'proj, billing']) expect.soft(preview).toContain(word);
    expect(JSON.parse(revoked.output.trim())).toMatchObject({ revoked: true, grant: { id: 'standing-mine', rule: { resource: { ids: updated } } } });
    const after = JSON.parse(await readFile(join(f.data, 'policy.json'), 'utf8'));
    expect(after.grants).toEqual([original.grants[1]]);
    expect(await cli(f, ['policy', 'grants', '--mine', '--scope', 'proj'])).toEqual({ exit: 0, value: [] });
    const db = new DatabaseSync(f.ledger, { readOnly: true });
    try {
      const events = db.prepare("SELECT record FROM audit_events WHERE kind <> 'approval-assurance-registration' ORDER BY sequence").all() /* D1 inventory events (documented) */.map(row => (JSON.parse(String(row['record'])) as { event: { subject: { kind: string; counts?: unknown } } }).event.subject);
      expect(events).toEqual([expect.objectContaining({ kind: 'authority-change', counts: expect.objectContaining({ grantsRemoved: 1 }) })]);
    } finally { db.close(); }
    expect((await readdir(join(f.data, 'audit', 'authority-revisions'))).filter(name => name.startsWith('k-'))).toHaveLength(1);
    await replace('all', targets);
    const confirmed = await terminalProgram([...command, '--lang', 'tr'], marked, f.project, 'tty', 'y');
    expect(confirmed.status, confirmed.output).toBe(0);
    expect(confirmed.output).toContain('tüm kapsamlar');
    expect(confirmed.output).toContain('src/*');
    expect((JSON.parse(await readFile(path, 'utf8'))).grants).toEqual([original.grants[1]]);
    // One target spans several screens. Preserve spaces and combining marks across each Enter.
    const long = 'BEGIN' + '界  界界e\u0301'.repeat(30) + 'END';
    const single = await replace(['proj'], ['v1:run_shell:command:' + long]);
    await checkNarrowReview(f, command, long);
    expect(await readFile(path, 'utf8')).toBe(single.bytes);
    // Review a last entry in both scopes. Only an exact fingerprint after all pages can remove it.
    const oversized = { ...mine, scopes: ['proj', 'billing'], resource: { ...mine.resource, ids: large } };
    const bytes = JSON.stringify({ ...after, revision: 'large', grants: [...after.grants, oversized] });
    await writeFile(path, bytes);
    // Keys pressed before a page or the question decide nothing: the early Enter turns no page, the early y removes nothing.
    for (const [flags, early, asked, answer] of [[['--review'], '\r', /to keep the rule (\(.*\) )?>/u, 'q\r'], [[], 'y', /shown above\? .*y\/N:/u, '\r']] as const) {
      if (!flags.length) await replace('all', targets);
      const session = openPtySession([...command, ...flags, '--lang', 'en'], f.project, { ...personEnv({ ...process.env, ...f.env }), TERM: 'xterm', PTY_ROWS: '24', PTY_COLUMNS: '80' });
      try { await session.type(early); await session.waitFor(asked); await session.type(answer); expect.soft(await session.closed).toBe(1); } finally { await session.close(); }
      expect.soft(session.text()).toContain('Removal was not confirmed'); expect.soft(session.flat()).toContain('(earlier keys not counted)');
      expect.soft(session.text().split('Enter for the next page').length - 1).toBe(flags.length);
      await writeFile(path, bytes);
    }
    // A fingerprint that was edited with a key the question does not know removes nothing.
    await replace('all', targets);
    const edited = openPtySession([...command, '--review', '--lang', 'en'], f.project, { ...personEnv({ ...process.env, ...f.env }), TERM: 'xterm', PTY_ROWS: '24', PTY_COLUMNS: '80' });
    try {
      await edited.waitFor(/Leave blank to keep it >/u); await edited.type(`${/type ([0-9a-f]{8})/u.exec(edited.flat())![1]!}\u001b[D\r`);
      expect.soft(await edited.closed).toBe(1); expect.soft(edited.flat()).toContain('(unsupported key: this line is not counted)');
    } finally { await edited.close(); }
    await writeFile(path, bytes);
    for (const [lang, answer, word] of [['en', 'review-quit', 'Removal was not confirmed'], ['tr', 'review-wrong', 'STANDING_FINGERPRINT_MISMATCH'],
      ['en', 'review-match', 'revoked']] as const) {
      const walked = await terminalProgram([...command, '--review', '--lang', lang], { ...f.env, TERM: 'xterm' }, f.project, 'tty', answer, true);
      expect(walked.status, walked.output).toBe(answer === 'review-match' ? 0 : 256);
      expect(walked.output).toContain(word);
      expect(walked.output).toContain('task-000');
      if (answer === 'review-quit') expect(walked.output).not.toMatch(/task-079|every scope/u);
      else {
        for (const key of large) expect(walked.output).toContain(key.slice(key.lastIndexOf(':') + 1));
        expect(walked.output).toMatch(/task-079[\s\S]*proj[\s\S]*billing[\s\S]*\b[0-9a-f]{8}\b/u);
      }
      if (answer !== 'review-match') expect(await readFile(path, 'utf8')).toBe(bytes);
    }
    expect(JSON.parse(await readFile(path, 'utf8')).grants).toEqual(after.grants);
    expect((await readdir(join(f.data, 'audit', 'authority-revisions'))).filter(name => name.startsWith('k-'))).toHaveLength(3);
    // Q1 stage 6 (Q2 selector): only a real standing allow of the caller is the marked-terminal exception; the caller's own require-approval rule
    // under the same prefix takes the general guarded path, so the marked terminal is refused (A) and the rule stays.
    const ask = { ...standing('standing-mine-ask', me, 'v1:run_shell:command:npm ci'), effect: 'require-approval' };
    await writeFile(join(f.data, 'policy.json'), JSON.stringify({ ...after, revision: 'with-ask', grants: [...after.grants, ask] }), { mode: 0o600 });
    const asked = await terminalProgram([process.execPath, binary, 'policy', 'revoke', 'standing-mine-ask', '--scope', 'proj', '--yes', '--json'],
      { ...f.env, [getConfigFieldDefault('cli').agentEnvironment[0]!]: '1' }, f.project);
    expect(asked.output).toContain('AUTHORITY_WITNESS_REQUIRED');
    expect(JSON.parse(await readFile(join(f.data, 'policy.json'), 'utf8')).grants.map((grant: { id: string }) => grant.id)).toEqual(['standing-theirs', 'standing-mine-ask']);
  });
});
