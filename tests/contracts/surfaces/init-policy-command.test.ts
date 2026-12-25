import { mkdtemp, mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { main } from '#surfaces/index.js';
import { homeEnv } from '../support/host-platform.js';

// SCR-B (owner 2026-09-28): CLI surface for `deckent init policy --scope <id> [--preview|--apply]`, isolated
// from the real composition wiring (fake context handlers), mirroring installation-apply-cli.test.ts's style
// for the heavy install (through the public `main` entry, exit codes rather than thrown errors).
function context(overrides: Record<string, unknown> = {}) {
  return { root: '/project', env: homeEnv(join(tmpdir(), 'deckent-init-policy-surface-home')),
    async previewPolicyTemplateInstallation(root: string, scopeId: string) { return { status: 'preview', root, scopeId }; },
    async applyPolicyTemplateInstallation(root: string, scopeId: string) { return { status: 'installed', root, scopeId }; },
    ...overrides };
}

it('119-F1b: words separate publications, proven refusal and unknown outcomes in EN/TR without claiming an absent grant', async () => {
  for (const locale of ['en', 'tr'] as const) {
    const output: string[] = [];
    const copy = locale === 'en' ? { separate: 'These are separate publications', baseline: 'The baseline was updated and verified', added: 'AI execution permission was added',
      absent: 'AI execution permission was not added', unknown: 'The state of the AI execution permission could not be verified', firstUnknown: 'no second publication was started' }
      : { separate: 'Bunlar ayrı yayınlardır', baseline: 'Temel politika güncellendi ve doğrulandı', added: 'Yapay zekâ yürütme izni doğrulanmış bir yayınla eklendi',
        absent: 'Yapay zekâ yürütme izni eklenmedi', unknown: 'Yapay zekâ yürütme izninin durumu doğrulanamadı', firstUnknown: 'ikinci yayın başlatılmadı' };
    let value: Record<string, unknown> = { status: 'preview', revision: 'r0', publications: [20, 21], publicationsAtomic: false, rules: [] };
    const ctx = context({ async upgradePolicyTemplateInstallation() { return value; }, stdout: { write(text: string) { output.push(text); } } });
    const run = async (preview = false, exit = 0) => {
      output.length = 0;
      expect.soft(await main(['init', 'policy', '--scope', 's', '--upgrade', preview ? '--preview' : '--apply', '--lang', locale], ctx)).toBe(exit);
      return output.join('');
    };
    expect(await run(true)).toContain(copy.separate);
    value = { status: 'upgraded', revision: 'r2', baselineRevision: 'r1', executionStatus: 'added', publications: [20, 21], publicationsAtomic: false };
    let text = await run();
    expect(text).toContain(copy.baseline); expect(text).toContain(copy.added); expect(text).toContain('r2'); expect(text).not.toContain(copy.absent);
    value = { status: 'unavailable', revision: 'r1', baselineRevision: 'r1', executionStatus: 'not-added', person: { issuer: 'person', subject: 'one' } };
    text = await run(false, 1);
    expect(text).toContain(copy.baseline); expect(text).toContain(copy.absent);
    expect(text).toContain('deckent init policy --scope s --upgrade --preview --person person/one'); expect(text).not.toContain(copy.added);
    value = { status: 'unavailable', revision: 'r1', baselineRevision: 'r1', executionStatus: 'unknown', publicationStatus: 'unknown', publicationKey: 'same-operation-key' };
    text = await run(false, 1);
    expect(text).toContain(copy.baseline); expect(text).toContain(copy.unknown); expect(text).toContain('same-operation-key');
    expect(text).toContain('deckent policy status --scope s'); expect(text).not.toContain('--apply'); expect(text).not.toContain(copy.absent); expect(text).not.toContain(copy.added);
    value = { status: 'unavailable', publicationStatus: 'unknown', publicationKey: 'first-key' };
    text = await run(false, 1);
    expect(text).toContain(copy.firstUnknown); expect(text).toContain('first-key'); expect(text).toContain('deckent policy status --scope s');
    expect(text).not.toContain(copy.baseline); expect(text).not.toContain(copy.absent);
    value = { status: 'upgraded', revision: 'r2', executionStatus: 'added' };
    text = await run(); expect(text).toContain(copy.added); expect(text).not.toContain(copy.baseline);
    output.length = 0;
    expect(await main(['init', 'policy', '--scope', 's', '--upgrade', '--apply', '--json', '--lang', locale], ctx)).toBe(0);
    expect(JSON.parse(output.join(''))).toEqual(value);
  }
});

it('upgrade uses the saved session language and names current rules without a stale version; explicit language and environment still win', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-init-language-'));
  try {
    await mkdir(join(root, '.deckent'));
    await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ schema_version: 4, language: 'tr' }));
    for (const basis of ['first-run', 'named-person']) for (const status of ['preview', 'upgraded', 'current']) {
      const output: string[] = [];
      const ctx = context({ root, env: homeEnv(join(root, 'home')),
        async upgradePolicyTemplateInstallation() { return { status, basis, revision: 'r', rules: [] }; },
        stdout: { write: (text: string) => { output.push(text); return true; } } });
      const argv = ['init', 'policy', '--scope', 'installation', '--upgrade', status === 'preview' ? '--preview' : '--apply'];
      expect(await main(argv, ctx)).toBe(0);
      expect(output.join('')).toContain('güncel ilk kurulum kural'); expect(output.join('')).not.toContain('v5');
      output.length = 0;
      expect(await main([...argv, '--lang', 'en'], ctx)).toBe(0);
      expect(output.join('')).toContain('current first-run rules'); expect(output.join('')).not.toContain('v5');
      output.length = 0;
      expect(await main(argv, { ...ctx, env: { ...ctx.env, DECKENT_LANGUAGE: 'en' } })).toBe(0);
      expect(output.join('')).toContain('current first-run rules');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('requires exactly one of --preview/--apply and an explicit --scope', async () => {
  for (const argv of [['init', 'policy'], ['init', 'policy', '--scope', 'x'], ['init', 'policy', '--preview'],
    ['init', 'policy', '--scope', 'x', '--preview', '--apply'], ['init', 'policy', '--scope', '-x', '--preview']]) {
    expect(await main(argv, context())).toBe(2);
  }
});
it('never accepts the heavy install\'s profile/docker/proposal flags', async () => {
  expect(await main(['init', 'policy', '--scope', 'x', '--preview', '--profile', 'f.json'], context())).toBe(2);
  expect(await main(['init', 'policy', '--scope', 'x', '--preview', '--accept-custom'], context())).toBe(2);
});
it('dispatches --preview to the preview handler and --apply to the apply handler, unmodified scope and root', async () => {
  const previewCalls: [string, string][] = [], applyCalls: [string, string][] = [], output: string[] = [];
  const ctx = context({
    async previewPolicyTemplateInstallation(root: string, scopeId: string) { previewCalls.push([root, scopeId]); return { status: 'preview' }; },
    async applyPolicyTemplateInstallation(root: string, scopeId: string) { applyCalls.push([root, scopeId]); return { status: 'installed' }; },
    stdout: { write(value: string) { output.push(value); } },
  });
  expect(await main(['init', 'policy', '--scope', 'installation', '--preview', '--json'], ctx)).toBe(0);
  expect(previewCalls).toEqual([['/project', 'installation']]); expect(applyCalls).toEqual([]);
  expect(JSON.parse(output.join(''))).toEqual({ status: 'preview' });
  output.length = 0;
  expect(await main(['init', 'policy', '--scope', 'installation', '--apply', '--json'], ctx)).toBe(0);
  expect(applyCalls).toEqual([['/project', 'installation']]);
  expect(JSON.parse(output.join(''))).toEqual({ status: 'installed' });
  const registration = { status: 'witness-required', nextCommand: 'deckent terminal attach --register --scope installation --apply' } as const;
  const witnessed = { ...ctx, applyPolicyTemplateInstallation: async () => ({ status: 'replayed', registration }) };
  for (const [locale, notice] of [['en', 'This installation was not registered as shared.'], ['tr', 'Bu kurulum ortak kurulum olarak kaydedilmedi.']] as const) {
    const args = ['init', 'policy', '--scope', 'installation', '--apply', '--lang', locale];
    output.length = 0;
    expect(await main(args, witnessed)).toBe(0);
    expect(output.join('')).toContain(`${notice} `);
    expect(output.join('')).toContain(`\`${registration.nextCommand}\``);
    output.length = 0;
    expect(await main([...args, '--json'], witnessed)).toBe(0);
    expect(JSON.parse(output.join(''))).toEqual({ status: 'replayed', registration });
  }
});
it('is refused (exit 2, never silently ignored) when the composition root did not wire the handler', async () => {
  expect(await main(['init', 'policy', '--scope', 'x', '--preview'], context({ previewPolicyTemplateInstallation: undefined }))).toBe(2);
  expect(await main(['init', 'policy', '--scope', 'x', '--apply'], context({ applyPolicyTemplateInstallation: undefined }))).toBe(2);
});
it('--upgrade (owner 2026-10-07: first-run v4 → v5) reads with --preview, writes only with --apply [--expect], and says in words what it adds, keeps and why', async () => {
  const calls: unknown[][] = [], output: string[] = [];
  let result: Record<string, unknown> = { status: 'preview', revision: 'first-run-template-v4', rules: [{ id: 'first-run-mcp-servers', effect: 'allow', actions: ['invoke'], scopes: ['installation'], principals: [{ issuer: 'person', subject: 'one' }], resource: { kind: 'mcp-server', ids: 'all' } }],
    conflicts: ['first-run-approvals'], wireRules: ['hand-mcp-github'] };
  const ctx = context({ async upgradePolicyTemplateInstallation(...args: unknown[]) { calls.push(args); return result; },
    stdout: { write(value: string) { output.push(value); } } });
  expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade', '--preview', '--lang', 'en'], ctx)).toBe(0);
  const text = output.join('');
  expect(text).toContain('deckent init policy --scope installation --upgrade --apply --expect first-run-template-v4');
  expect(text).toContain('+ grant first-run-mcp-servers: allow mcp-server* actions[invoke] scopes[installation] principals [person:one]');
  expect(text).toContain('Kept as they are (same id, other content; review them): first-run-approvals');
  expect(text).toContain('no longer used for MCP calls');
  output.length = 0; result = { status: 'unavailable', reason: 'not-this-person' };
  expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade', '--apply', '--expect', 'first-run-template-v4', '--lang', 'tr'], ctx)).toBe(1);
  expect(output.join('')).toContain('değiştirilmedi');
  expect(calls).toEqual([['/project', 'installation', false, undefined, undefined, { env: ctx.env }], ['/project', 'installation', true, 'first-run-template-v4', undefined, { env: ctx.env }]]);
  // Exactly one of --preview/--apply; --expect only with --upgrade --apply; the handler must be wired.
  expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade'], ctx)).toBe(2);
  expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade', '--preview', '--expect', 'x'], ctx)).toBe(2);
  expect(await main(['init', 'policy', '--scope', 'installation', '--apply', '--expect', 'x'], ctx)).toBe(2);
  expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade', '--apply'], context())).toBe(2);
});
it('--person <issuer>/<subject> (lead 2026-10-08, hand-built policy): only with --upgrade, split at the last slash, repeated in the next command; refusals name --person and the people', async () => {
  const calls: unknown[][] = [], output: string[] = [];
  const person = { issuer: 'host-1', subject: 'user-1' };
  let result: Record<string, unknown> = { status: 'preview', basis: 'named-person', person, revision: 'a-419c', rules: [{ id: 'first-run-mcp-servers', effect: 'allow', actions: ['invoke'], scopes: ['installation'], principals: [{ issuer: 'person', subject: 'one' }], resource: { kind: 'mcp-server', ids: 'all' } }],
    conflicts: [], wireRules: [] };
  const ctx = context({ async upgradePolicyTemplateInstallation(...args: unknown[]) { calls.push(args); return result; }, stdout: { write(value: string) { output.push(value); } } });
  expect(await main(['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person', 'host-1/user-1', '--lang', 'en'], ctx)).toBe(0);
  expect(calls.at(-1)).toEqual(['/project', 'live', false, undefined, person, { env: ctx.env }]);
  expect(output.join('')).toContain('deckent init policy --scope live --upgrade --apply --expect a-419c --person host-1/user-1');
  expect(output.join('')).toContain('hand-built policy');
  output.length = 0;
  expect(await main(['init', 'policy', '--scope', 'live', '--upgrade', '--apply', '--expect', 'a-419c', '--person', 'https://idp.example/realm/42'], ctx)).toBe(1);
  expect(calls.at(-1)).toEqual(['/project', 'live', true, 'a-419c', { issuer: 'https://idp.example/realm', subject: '42' }, { env: ctx.env }]);
  // A hand-built policy without --person: the refusal points to --person and names the people it already names (terminal-safe).
  output.length = 0; result = { status: 'unavailable', reason: 'not-first-run', people: [person, { issuer: 'evil\u001b[2J', subject: '7' }] };
  expect(await main(['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--lang', 'en'], ctx)).toBe(0);
  const refusal = output.join('');
  expect(refusal).toContain('deckent init policy --scope live --upgrade --preview --person <issuer>/<subject>');
  expect(refusal).toContain('host-1/user-1, evil/7');
  expect(refusal).not.toContain('\u001b');
  output.length = 0; result = { status: 'unavailable', reason: 'person-not-named', person: { issuer: 'x', subject: 'y' }, people: [person] };
  expect(await main(['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person', 'x/y', '--lang', 'tr'], ctx)).toBe(0);
  expect(output.join('')).toContain('x/y, live kapsamındaki hiçbir izin kuralında adı geçmiyor');
  // Usage: --person needs --upgrade, a value with both parts, and only once.
  for (const argv of [['init', 'policy', '--scope', 'live', '--preview', '--person', 'a/b'], ['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person'],
    ['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person', 'ab'], ['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person', '/b'],
    ['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person', 'a/'], ['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person', '-a/b'],
    ['init', 'policy', '--scope', 'live', '--upgrade', '--preview', '--person', 'a/b', '--person', 'a/b']]) {
    expect(await main(argv, ctx)).toBe(2);
  }
});
it('alpha.56.1: a hand-built policy refusal repeats the mode the person typed (--apply [--expect] stays --apply) and adds --person', async () => {
  const output: string[] = [], person = { issuer: 'host-1', subject: 'user-1' }, refused = { status: 'unavailable', reason: 'not-first-run', people: [person] };
  const ctx = context({ async upgradePolicyTemplateInstallation() { return refused; }, async openPermissionModesInstallation() { return refused; },
    stdin: { isTTY: true }, stdout: { isTTY: true, write(value: string) { output.push(value); return true; } }, agentEnvironment: [], env: { HOME: tmpdir(), TERM: 'xterm' } });
  expect.soft(await main(['init', 'policy', '--scope', 'live', '--upgrade', '--apply', '--lang', 'en'], ctx)).toBe(1);
  expect(output.join('')).toContain('deckent init policy --scope live --upgrade --apply --person <issuer>/<subject>');
  output.length = 0;
  expect.soft(await main(['init', 'policy', '--scope', 'live', '--upgrade', '--apply', '--expect', 'a-419c', '--lang', 'tr'], ctx)).toBe(1);
  expect(output.join('')).toContain('deckent init policy --scope live --upgrade --apply --expect a-419c --person <issuer>/<subject>');
  output.length = 0;
  expect.soft(await main(['init', 'policy', '--scope', 'live', '--modes', 'full-auto', '--apply', '--lang', 'en'], ctx)).toBe(1);
  expect(output.join('')).toContain('deckent init policy --scope live --modes full-auto --apply --person <issuer>/<subject>');
  expect(output.join('')).not.toContain('--preview');
  const human = await import('#surfaces/core/cli-human/index.js');
  const root = await mkdtemp(join(tmpdir(), 'deckent-init-policy-apply-')), home = join(root, 'home');
  await mkdir(home);
  const errors: string[] = [];
  const tty = { ...ctx, root, env: { ...homeEnv(home), TERM: 'xterm' }, stderr: { write(value: string) { errors.push(value); } } };
  const ask = vi.spyOn(human, 'askCliCard');
  try {
    const preview = { status: 'preview', principal: person, revision: 'r1', expect: 'r1', added: [], removed: [], remaining: 0, cells: [], conflicts: [] };
    for (const [flags, port] of [[['--modes', 'full-auto'], 'openPermissionModesInstallation'],
      [['--owner-baseline', 'none'], 'openOwnerBaselineInstallation']] as const) {
      const argv = ['init', 'policy', '--scope', 'live', ...flags];
      for (const [answer, status, exit] of [
        [null, 'preview', 1], ['apply', 'conflict', 1], ['apply', 'applied', 0], ['apply', 'current', 0],
      ] as const) {
        ask.mockReset().mockResolvedValue(answer);
        const write = vi.fn(async (_root: string, _scope: string, input: { apply: boolean }) => input.apply ? { ...preview, status } : preview);
        output.length = 0;
        expect.soft(await main([...argv, '--apply', '--json'], { ...tty, [port]: write }), `${port}: ${answer} / ${status} ${errors.join('')}`).toBe(exit);
        const expected = answer === null && port === 'openPermissionModesInstallation' ? 'cancelled' : status;
        expect(JSON.parse(output.join(''))).toEqual({ ...preview, status: expected });
        expect(write.mock.calls.map(call => call[2].apply)).toEqual(answer === null ? [false] : [false, true]);
        // M1 round 2: the card asks under the same marker list as the entry check (the context's), never the kit default.
        if (port === 'openPermissionModesInstallation') expect(ask.mock.calls[0]?.[1]).toMatchObject({ agentEnvironment: tty.agentEnvironment });
      }
      ask.mockReset();
      output.length = 0;
      expect.soft(await main([...argv, '--apply', '--expect', 'stale', '--json'], { ...tty, [port]: async () => preview }), port).toBe(1);
      expect(JSON.parse(output.join(''))).toMatchObject({ status: 'conflict', reason: 'revision-changed' });
      expect(ask).not.toHaveBeenCalled();
    }
  } finally {
    ask.mockRestore();
    await rmdir(home);
    await rmdir(root);
  }
});
