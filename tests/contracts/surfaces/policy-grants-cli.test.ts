import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { main } from '#surfaces/core/cli/index.js';
import { clearConfigCache, ErrorRegistry } from '#platform/index.js';

// PERSISTENT-APPROVALS G6: `deckent policy grants --mine` (read-only) and `deckent policy revoke <id>` until `/policy` exists. The surface owns
// no rule: it renders the engine's view, confirms a revoke on a terminal (or with --yes) and names what changed.
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-grants-cli-')); roots.push(root);
  const home = join(root, 'home'); await mkdir(home); await mkdir(join(root, '.deckent'));
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({}));
  return { root, env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '/usr/bin:/bin' } };
}
const grant = { id: 'standing-abc', key: 'v1:run_shell:command:npm test', tool: 'run_shell', kind: 'command' as const, text: 'npm test',
  rule: { id: 'standing-abc', effect: 'allow', actions: ['invoke'], scopes: ['scope-a', 'scope-b'], principals: [{ issuer: 'local', subject: 'me' }],
    resource: { kind: 'agent-tool-call', ids: ['v1:run_shell:command:npm test', 'v1:edit_file:directory:src/*'] } } } as const;
const sink = () => { const out = { text: '' }; return { out, stdout: { write(value: string) { out.text += value; } } }; };

it('lists only the caller\'s standing approvals (own by default, --mine kept), as text and as JSON, and says so when there are none', async () => {
  const f = await fixture(), seen: unknown[] = [];
  const implicit = sink();
  expect(await main(['policy', 'grants', '--scope', 'scope a'], { ...f, stdout: implicit.stdout, isPolicyAdministrator: async () => true,
    listStandingGrants: async () => [{ ...grant, rule: null, reviewable: true }] })).toBe(0);
  expect(implicit.out.text).toContain("deckent policy revoke standing-abc --scope 'scope a' --review");
  expect(implicit.out.text).not.toContain('--lang');
  for (const [lang, review, edit] of [
    ['en', 'Ask a policy administrator to review this rule', 'delete only that entry'],
    ['tr', 'Politika yöneticisinden bu kuralı incelemesini isteyin', 'yalnız o kaydı silip kaydedin'],
  ] as const) {
    const listed = sink(), blocked = sink(), hidden = { ...grant, rule: null, reviewable: true };
    const nextStep = `deckent policy revoke standing-abc --scope scope-a --review --lang ${lang}`;
    expect(await main(['policy', 'grants', '--scope', 'scope-a', '--lang', lang], { ...f, stdout: listed.stdout,
      isPolicyAdministrator: async () => true, listStandingGrants: async () => [hidden] })).toBe(0);
    expect(listed.out.text).toContain(nextStep);
    const spaced = sink();
    expect(await main(['policy', 'grants', '--scope', "ops' team", '--lang', lang], { ...f, stdout: spaced.stdout,
      isPolicyAdministrator: async () => true, listStandingGrants: async () => [hidden] })).toBe(0);
    expect(spaced.out.text).toContain(`deckent policy revoke standing-abc --scope 'ops'\\'' team' --review --lang ${lang}`);
    expect(await main(['policy', 'revoke', grant.id, '--scope', 'scope-a', '--lang', lang, '--yes', '--json'], {
      ...f, stdout: blocked.stdout, isPolicyAdministrator: async () => true,
      revokeStandingGrant: async () => ({ revoked: false, grant: hidden }),
    })).toBe(1);
    expect.soft(JSON.parse(blocked.out.text)).toMatchObject({ revoked: false, grant: { rule: null }, code: 'STANDING_REVIEW_REQUIRED',
      message: expect.stringContaining(lang === 'en' ? 'too large' : 'çok büyük'), nextStep });
    const conflict = sink();
    expect(await main(['policy', 'revoke', grant.id, '--review', '--yes', '--lang', lang], { ...f, stderr: conflict.stdout })).toBe(2);
    expect.soft(conflict.out.text).toContain('STANDING_REVIEW_CONFLICT');
    expect.soft(conflict.out.text).toContain(lang === 'en' ? 'without --yes' : '--yes olmadan');
    const member = sink();
    expect(await main(['policy', 'grants', '--mine', '--scope', 'scope-a', '--lang', lang], { ...f, stdout: member.stdout,
      listStandingGrants: async () => [{ ...grant, rule: null }],
    })).toBe(0);
    expect.soft(member.out.text).toContain(review);
    expect.soft(member.out.text).not.toContain(edit);
    expect.soft(member.out.text).not.toContain('policy.json');
  }
  const listStandingGrants = async (_root: string, scopeId: string) => { seen.push(scopeId); return [grant]; };
  const text = sink();
  expect(await main(['policy', 'grants', '--mine', '--scope', 'scope-a', '--lang', 'en'], { ...f, stdout: text.stdout, listStandingGrants })).toBe(0);
  expect(text.out.text).toContain('Command (run_shell): npm test');
  expect(text.out.text).toContain('Directory (edit_file): src/*');
  expect(text.out.text).toContain('Owner: local / me');
  expect(text.out.text).toContain('Actions: invoke');
  expect(text.out.text).toContain('Scopes: scope-a, scope-b');
  expect(text.out.text).not.toMatch(/v1:|\["|"standing-abc"/u);
  expect(text.out.text).toContain('standing-abc'); expect(text.out.text).toContain('npm test'); expect(seen).toEqual(['scope-a']);
  for (const word of ['scope-a', 'scope-b', 'src/*', 'invoke', 'allow']) expect(text.out.text).toContain(word);
  // No --scope and no configured terminal scope: typed usage-level refusal, nothing read.
  expect(await main(['policy', 'grants', '--mine'], { ...f, stdout: sink().stdout, stderr: sink().stdout, listStandingGrants })).not.toBe(0);
  expect(seen).toEqual(['scope-a']);
  const json = sink();
  expect(await main(['policy', 'grants', '--mine', '--json', '--scope', 'scope-b'], { ...f, stdout: json.stdout, listStandingGrants })).toBe(0);
  expect(JSON.parse(json.out.text)).toEqual([grant]); expect(seen).toEqual(['scope-a', 'scope-b']);
  const none = sink();
  expect(await main(['policy', 'grants', '--mine', '--scope', 'scope-a', '--lang', 'tr'], { ...f, stdout: none.stdout, listStandingGrants: async () => [] })).toBe(0);
  expect(none.out.text).toContain('kalıcı onayınız yok');
  const mixed = sink();
  expect(await main(['policy', 'grants', '--lang', 'tr', '--scope', 'scope-a'], { ...f, stdout: mixed.stdout,
    listStandingGrants: async () => [{ ...grant, rule: { ...grant.rule, actions: 'all', scopes: ['scope-a', 'one, two'],
      resource: { ...grant.rule.resource, ids: ['v1:run_shell:command:npm run a:b', 'custom:target'] } } }],
  })).toBe(0);
  for (const word of ['tüm işlemler', 'Komut (run_shell): npm run a:b', 'custom:target', 'scope-a, "one, two"']) expect(mixed.out.text).toContain(word);
  // C-APPROVE (owner 2026-10-19): `grants` lists the caller's own grants without --mine too.
  seen.length = 0;
  expect(await main(['policy', 'grants', '--scope', 'scope-a'], { ...f, stdout: sink().stdout, listStandingGrants })).toBe(0);
  expect(seen).toEqual(['scope-a']);
  // --mine with --all (or an unknown flag) is a usage error and nothing is read.
  for (const argv of [['policy', 'grants', '--mine', '--all'], ['policy', 'grants', '--mine', '--yes']]) {
    seen.length = 0;
    expect(await main(argv, { ...f, stdout: sink().stdout, stderr: sink().stdout, listStandingGrants })).not.toBe(0);
    expect(seen).toEqual([]);
  }
});

it('revoke: --yes confirms, no terminal and no --yes keeps the grant, an unknown id changes nothing; the handler receives the exact id and scope', async () => {
  const f = await fixture(), calls: { id: string; scopeId: string; confirmed: boolean | null }[] = [];
  const removed: string[] = [];
  const output = sink(), before = sink();
  expect(await main(['policy', 'revoke', grant.id, '--scope', 'scope-a', '--yes', '--json', '--lang', 'en'], {
    ...f, stdout: output.stdout, stderr: before.stdout,
    revokeStandingGrant: async (_root, input) => {
      const revoked = await input.confirm(grant);
      // At the write boundary the whole rule must already be visible, with no result on stdout yet.
      for (const word of [grant.id, 'allow', 'Owner: local / me', 'Actions: invoke', 'Command (run_shell): npm test',
        'Directory (edit_file): src/*', 'Scopes: scope-a, scope-b']) expect.soft(before.out.text).toContain(word);
      expect(output.out.text).toBe('');
      return { revoked, grant };
    },
  })).toBe(0);
  expect(JSON.parse(output.out.text)).toEqual({ revoked: true, grant });
  const revokeStandingGrant = async (_root: string, input: { scopeId: string; id: string; confirm: (row: typeof grant) => Promise<boolean> }) => {
    if (input.id !== grant.id) { calls.push({ id: input.id, scopeId: input.scopeId, confirmed: null }); return { revoked: false, grant: null }; }
    const confirmed = await input.confirm(grant);
    calls.push({ id: input.id, scopeId: input.scopeId, confirmed });
    if (confirmed) removed.push(input.id);
    return { revoked: confirmed, grant };
  };
  const kept = sink();
  // The test process has no TTY on stdin: without --yes the person is not asked, so nothing is confirmed.
  const stdin = Object.assign(new (await import('node:stream')).PassThrough(), { isTTY: false }) as never;
  expect(await main(['policy', 'revoke', 'standing-abc', '--scope', 'scope-a', '--lang', 'en'], { ...f, stdin, stdout: kept.stdout, revokeStandingGrant })).toBe(1);
  expect(kept.out.text).toContain('kept');
  expect(kept.out.text).toContain('interactive terminal');
  const json = sink();
  expect(await main(['policy', 'revoke', 'standing-abc', '--scope', 'scope-a', '--json'], { ...f, stdin, stdout: json.stdout, revokeStandingGrant })).toBe(1);
  expect(JSON.parse(json.out.text)).toEqual({ revoked: false, grant });
  const missing = sink();
  expect(await main(['policy', 'revoke', 'standing-zzz', '--scope', 'scope-a', '--yes', '--lang', 'en'], { ...f, stdout: missing.stdout, revokeStandingGrant })).toBe(1);
  expect(missing.out.text).toContain('nothing changed');
  expect(removed).toEqual([]);
  const yes = sink(), preview = sink();
  expect(await main(['policy', 'revoke', 'standing-abc', '--scope', 'scope-a', '--yes', '--lang', 'en'], { ...f, stdout: yes.stdout, stderr: preview.stdout, revokeStandingGrant })).toBe(0);
  expect(preview.out.text).toContain('src/*'); expect(preview.out.text).toContain('scope-b');
  expect(yes.out.text).toContain('revoked');
  expect(removed).toEqual(['standing-abc']);
  expect(calls).toEqual([{ id: 'standing-abc', scopeId: 'scope-a', confirmed: false }, { id: 'standing-abc', scopeId: 'scope-a', confirmed: false },
    { id: 'standing-zzz', scopeId: 'scope-a', confirmed: null }, { id: 'standing-abc', scopeId: 'scope-a', confirmed: true }]);
  const conflict = sink();
  let attempts = 0;
  expect(await main(['policy', 'revoke', grant.id, '--scope', 'scope-a', '--yes', '--lang', 'tr'], { ...f, stderr: conflict.stdout,
    revokeStandingGrant: async (_root, input) => {
      attempts++;
      expect(await input.confirm(grant)).toBe(true);
      throw ErrorRegistry.createError('EFFECT_PRECONDITION_CHANGED');
    },
    listStandingGrants: async () => [{ ...grant, rule: { ...grant.rule, scopes: 'all' } }],
  })).toBe(1);
  expect(attempts).toBe(1);
  for (const word of ['EFFECT_PRECONDITION_CHANGED', 'güncel kuralı', 'tüm kapsamlar']) expect(conflict.out.text).toContain(word);
  for (const flags of [['--yes'], [grant.id, '--review', '--yes'], [grant.id, '--review', '--json'], [grant.id, '--review', '--review']]) {
    expect(await main(['policy', 'revoke', '--scope', 'scope-a', ...flags], { ...f, stdout: sink().stdout, stderr: sink().stdout, revokeStandingGrant })).toBe(2);
  }
  expect(removed).toEqual([grant.id]);
});
