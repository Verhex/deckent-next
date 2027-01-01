import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearConfigCache, ErrorRegistry } from '#platform/index.js';
import { registerProviderConfig } from '#adapters/index.js';
import { agentsCommand, type AgentPackagePort, type FirstPackageState, type ScorecardPort, type ScorecardResult, type ScorecardState } from '#surfaces/core/cli-agents/index.js';
import type { CliCardRequest } from '#surfaces/core/cli-human/index.js';

// SA1 `deckent agents setup`: three person's cards (trust, package, scorecards), each asked only while its own state needs it. The package port is a stand-in
// with the contract's types (its real one is another unit's); the scorecards' real composition is covered by tests/contracts/composition/agents-scorecards.test.ts.
registerProviderConfig();
const card = vi.hoisted(() => ({ interactive: false, answers: [] as (string | null)[], asked: [] as CliCardRequest[] }));
vi.mock('#surfaces/core/cli-human/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('#surfaces/core/cli-human/index.js')>();
  return { ...real,
    cliMode: (context: Parameters<typeof real.cliMode>[0], json?: boolean) => card.interactive && !json ? { mode: 'interactive' as const, reason: 'tty' as const } : real.cliMode(context, json),
    askCliCard: async (request: CliCardRequest, io: Parameters<typeof real.askCliCard>[1]) => {
      if (!card.interactive) return real.askCliCard(request, io);
      card.asked.push(request); return card.answers.length ? card.answers.shift()! : null;
    } };
});
beforeEach(() => { card.interactive = true; card.answers = []; card.asked = []; });
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function project() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-agents-setup-cli-')); roots.push(root);
  const home = join(root, 'home'), dir = join(root, 'project');
  await mkdir(join(dir, '.deckent'), { recursive: true, mode: 0o700 }); await mkdir(home, { mode: 0o700 });
  await writeFile(join(dir, '.deckent', 'config.json'), JSON.stringify({ terminal: { scopeId: 'scope' } }), { mode: 0o600 });
  return { root: dir, env: { HOME: home, USERPROFILE: home, PATH: process.env['PATH'] ?? '/usr/bin:/bin' } };
}
const tty = () => Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return undefined; } });
const KEY = 'c'.repeat(64), AGGREGATOR = { issuer: 'local-os/catalog-aggregator', subject: 'uid:1' };
/** `revision` stands for anything the card shows: a changed one is a changed preview. */
function packages(state: FirstPackageState['state'], calls: string[] = [], fail: Partial<Record<'trust' | 'install', () => void>> = {}) {
  const now = { state, revision: 1 };
  const view = (): FirstPackageState => ({ schemaVersion: 1, scopeId: 'scope', state: now.state, conflicts: now.state === 'conflict' ? ['agent/yazar', 'work-class/small', 'package/first-agents@0.9.0'] : [], previewDigest: ['untrusted', 'ready'].includes(now.state) ? `${now.state}-${now.revision}` : null,
    package: now.state === 'unavailable' ? null : { id: 'first-agents', version: '1.0.0', digest: 'd'.repeat(64), publisher: { name: 'Verhex', keyId: KEY } },
    members: [{ kind: 'agent', id: 'yazar', version: 1, purposeKey: 'agents.none', workClasses: ['small', 'feature'], availability: 'ready' }, { kind: 'agent', id: 'denetci', version: 1, purposeKey: 'agents.none', workClasses: [], availability: 'waits-reviewer-step' },
      { kind: 'agent', id: 'yuruyucu', version: 1, purposeKey: 'agents.none', workClasses: [], availability: 'waits-walker-step' }, { kind: 'skill', id: 'az-degisiklik', version: 1, purposeKey: 'agents.none', workClasses: [], availability: 'ready' }] });
  const act = (name: 'trust' | 'install', to: FirstPackageState['state']) => async (_root: string, input: { previewDigest: string }) => {
    calls.push(`${name}:${input.previewDigest}`); fail[name]?.(); if (input.previewDigest !== view().previewDigest) throw ErrorRegistry.createError('CLI_USAGE');
    now.state = to; return view(); };
  return { now, calls, port: { inspect: async () => view(), trust: act('trust', 'ready'), install: act('install', 'installed') } satisfies AgentPackagePort };
}
const cards = (extra: Partial<ScorecardState> = {}): ScorecardState => ({ schemaVersion: 1, scopeId: 'scope', status: 'needed', signer: { principal: AGGREGATOR, state: 'none', keyId: null }, mode: 'off', permission: { enrol: true, mode: 'allow' },
  scopes: [{ scopeId: 'scope', signing: false }, { scopeId: 'muhasebe', signing: false }], hiddenScopes: 1, service: { state: 'ready', current: true, command: null }, previewDigest: 'p1', ...extra });
const DONE = cards({ status: 'waiting-first-result', mode: 'shadow', signer: { principal: AGGREGATOR, state: 'active', keyId: KEY }, previewDigest: 'p2' });
const scorecards = (first: ScorecardState, results: Partial<ScorecardResult>[] = [{}], calls: string[] = []): ScorecardPort => { let now = first; return { inspect: async () => now,
  apply: async (_root, input) => { calls.push(`scorecards:${input.previewDigest}`); const result = { outcome: 'applied' as const, did: { key: true, mode: true, restart: true }, state: DONE, ...results.shift() }; now = result.state; return result; } }; };
async function run(args: readonly string[], ports: { agentPackage?: AgentPackagePort; scorecards?: ScorecardPort; listAgents?: unknown }, extra: { env?: object; stdin?: unknown } = {}) {
  const f = await project(); let text = ''; const sink = { write: (chunk: string) => { text += chunk; return true; } };
  const context = { root: f.root, env: { ...f.env, ...extra.env }, stdin: extra.stdin ?? tty(), stdout: sink, stderr: sink, ...ports } as Parameters<typeof agentsCommand>[1];
  const code = await agentsCommand(['agents', ...args, '--scope', 'scope'], context).catch((error: unknown) => { throw Object.assign(error as Error, { text }); });
  return { code, text };
}
const shown = (index: number) => [card.asked[index]!.title, ...card.asked[index]!.body ?? []].join('\n');

it.each([['en', ['1/3', 'other skills signed with the same key', 'installs nothing'], ['2/3', 'Agent denetci', 'takes no work yet', 'on a card for every job', 'installed together or nothing'], ['3/3', 'Who signs the records: local-os/catalog-aggregator:uid:1', 'Permission given: this identity may sign', 'scope, muhasebe', '1 more scopes', 'restarted']],
  ['tr', ['1/3', 'aynı anahtarla imzalanmış başka beceriler', 'hiçbir şey kurmaz'], ['2/3', 'Ajan denetci', 'henüz iş almaz', 'her işte yine kartla', 'Ya hepsi kurulur'], ['3/3', 'Kayıtları imzalayan kimlik: local-os/catalog-aggregator:uid:1', 'Verilen yetki: bu kimlik', 'scope, muhasebe', '1 kapsamı daha', 'yeniden başlatılır']]] as const)('a full setup is three decisions (%s); each card states its effect, scope, authority and undo', async (lang, ...wanted) => {
  card.answers = ['apply', 'apply', 'apply']; const p = packages('untrusted'), done = await run(['setup', '--lang', lang], { agentPackage: p.port, scorecards: scorecards(cards(), [{}], p.calls) });
  expect(done.code).toBeUndefined(); expect(p.calls).toEqual(['trust:untrusted-1', 'install:ready-1', 'scorecards:p1']); expect(card.asked).toHaveLength(3);
  wanted.forEach((texts, index) => { for (const text of texts) expect(shown(index)).toContain(text); });
  expect(shown(0)).toContain(KEY); expect(shown(0)).toContain(`deckent agents revoke-signer ${KEY.slice(0, 12)} --scope scope`);
  expect(shown(1)).toContain('deckent agents retire yazar --scope scope'); expect(shown(2)).toContain("deckent config set catalogEvolution.mode '\"off\"' --scope scope");
  // Identity and authority are separate lines.
  expect(card.asked[2]!.body!.filter(line => line.includes('catalog-aggregator'))).toHaveLength(1);
  // On, yet with no result: its own sentence, not "recording".
  expect(done.text).toContain(lang === 'tr' ? 'İlk iş sonucu bekleniyor' : 'Waiting for the first finished job');
});

it('every command a card prints reaches the shell as typed', async () => {
  card.answers = ['apply', 'apply', 'apply']; await run(['setup', '--lang', 'en'], { agentPackage: packages('untrusted').port, scorecards: scorecards(cards()) });
  const printed = [0, 1, 2].flatMap(index => [...shown(index).matchAll(/: deckent ((?:agents|config|runtime) .+)$/gmu)].map(match => execFileSync('sh', ['-c', `printf '%s\\0' ${match[1]!}`], { encoding: 'utf8' }).split('\0').slice(0, -1)));
  expect(printed).toEqual([['agents', 'revoke-signer', KEY.slice(0, 12), '--scope', 'scope'], ['agents', 'retire', 'yazar', '--scope', 'scope'], ['config', 'set', 'catalogEvolution.mode', '"off"', '--scope', 'scope'], ['runtime', 'restart'], ['agents', 'signers', '--scope', 'scope']]);
});

it('negative: an AI tool, a pipe and --json are refused before any state is read; --status is open to them and writes nothing', async () => {
  card.interactive = false; const p = packages('untrusted'), inspect = vi.spyOn(p.port, 'inspect'), ports = { agentPackage: p.port, scorecards: scorecards(cards(), [], p.calls) };
  for (const [env, stdin, json] of [[{ CLAUDECODE: '1' }, tty(), []], [{}, Object.assign(Readable.from([]), { isTTY: false }), []], [{}, tty(), ['--json']]] as const)
    await expect(run(['setup', ...json], ports, { env, stdin })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect(inspect).not.toHaveBeenCalled();
  const status = await run(['setup', '--status', '--json'], ports, { env: { CLAUDECODE: '1' } });
  expect(JSON.parse(status.text)).toMatchObject({ schemaVersion: 1, scopeId: 'scope', package: { state: 'untrusted' }, scorecards: { status: 'needed' } });
  expect(p.calls).toEqual([]);
  for (const bad of [['setup', '--step', 'all'], ['setup', '--status', '--step', 'trust']]) await expect(run(bad, ports)).rejects.toMatchObject({ code: 'CLI_USAGE' });
});

it('only what is left is asked: trusted → two cards, installed → one, all done → none; `n` leaves that step and the next one is still offered', async () => {
  const asked = async (state: FirstPackageState['state'], answers: (string | null)[], score = cards()) => { card.asked = []; card.answers = answers; const p = packages(state);
    const done = await run(['setup', '--lang', 'en'], { agentPackage: p.port, scorecards: scorecards(score, [{}], p.calls) }); return [done.code, card.asked.map(row => row.title.slice(0, 3)), p.calls]; };
  expect(await asked('ready', ['apply', 'apply'])).toEqual([undefined, ['2/3', '3/3'], ['install:ready-1', 'scorecards:p1']]);
  expect(await asked('installed', ['apply'])).toEqual([undefined, ['3/3'], ['scorecards:p1']]);
  expect(await asked('installed', [], DONE)).toEqual([undefined, [], []]);
  expect(await asked('untrusted', [null, 'apply'])).toEqual([1, ['1/3', '3/3'], ['scorecards:p1']]);
  expect(await asked('ready', ['apply', 'cancel'])).toEqual([1, ['2/3', '3/3'], ['install:ready-1']]);
});

it('negative: no package, a failed check, a name conflict and withdrawn trust open no package card and say what to do; scorecards still work alone', async () => {
  for (const [state, text, code] of [['unavailable', 'no signed first package', undefined], ['invalid', 'Install deckent again', 1], ['conflict', 'your own agent named yazar', 1], ['conflict', 'no work type small', 1], ['conflict', 'first-agents@0.9.0', 1], ['revoked', 'A withdrawn key is final', 1]] as const) {
    card.asked = []; card.answers = ['apply']; const p = packages(state), done = await run(['setup', '--lang', 'en'], { agentPackage: p.port, scorecards: scorecards(cards(), [{}], p.calls) });
    expect([done.code, card.asked.length, p.calls]).toEqual([code, 1, ['scorecards:p1']]); expect(done.text.split(text).length, state).toBe(2);
  }
  card.asked = []; card.answers = ['apply'];
  expect((await run(['setup', '--lang', 'tr'], { scorecards: scorecards(cards()) })).text).toContain('Bu sürümde imzalı ilk paket yok'); expect(card.asked).toHaveLength(1);
});

it('a package that changed under its card gets a new card and the new preview; one that was in fact installed is a success; a missing permission is named', async () => {
  card.answers = ['apply', 'apply']; const p = packages('ready', [], { install: () => { if (p.calls.length === 1) { p.now.revision = 2; throw ErrorRegistry.createError('CLI_USAGE'); } } });
  expect((await run(['setup', '--step', 'package'], { agentPackage: p.port })).code).toBeUndefined(); expect(p.calls).toEqual(['install:ready-1', 'install:ready-2']);
  card.answers = ['apply']; const late = packages('ready', [], { install: () => { late.now.state = 'installed'; throw ErrorRegistry.createError('CLI_USAGE'); } });
  expect((await run(['setup', '--step', 'package'], { agentPackage: late.port })).code).toBeUndefined();
  card.answers = ['apply']; const denied = packages('untrusted', [], { trust: () => { throw ErrorRegistry.createError('POLICY_DENIED'); } });
  await expect(run(['setup', '--step', 'trust', '--lang', 'en'], { agentPackage: denied.port })).rejects.toMatchObject({ code: 'POLICY_DENIED', text: expect.stringContaining('skill-signer: add') }); expect(denied.calls).toHaveLength(1);
});

it('scorecards: a changed state asks again, a partial failure says what stays done, a pending approval and an unrestarted service are never told as working', async () => {
  const one = (first: ScorecardState, results: Partial<ScorecardResult>[], calls: string[] = []) => run(['setup', '--step', 'scorecards', '--lang', 'en'], { scorecards: scorecards(first, results, calls) }), calls: string[] = [];
  card.answers = ['apply', 'apply'];
  expect((await one(cards(), [{ outcome: 'changed', did: { key: false, mode: false, restart: false }, state: cards({ previewDigest: 'p9' }) }, {}], calls)).code).toBeUndefined(); expect(calls).toEqual(['scorecards:p1', 'scorecards:p9']);
  card.answers = ['apply'];
  await expect(one(cards(), [{ outcome: 'failed', did: { key: true, mode: false, restart: false }, failure: ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD') }])).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', text: expect.stringMatching(/signing key is in place[\s\S]*not complete/u) });
  card.answers = ['apply'];
  expect(await one(cards(), [{ outcome: 'approval-pending', approvalId: 'ap-1', did: { key: true, mode: false, restart: false }, state: cards() }])).toMatchObject({ code: 1, text: expect.stringContaining('ap-1') });
  card.answers = ['apply'];
  const managed = await one(cards({ service: { state: 'managed', current: false, command: 'systemctl --user restart deckent' } }), [{ did: { key: true, mode: true, restart: false }, state: cards({ ...DONE, status: 'service-pending', service: { state: 'managed', current: false, command: 'systemctl --user restart deckent' } }) }]);
  expect(shown(card.asked.length - 1)).toContain('systemctl --user restart deckent'); expect(managed.text).toContain('not applied yet'); expect(managed.text).not.toContain('Waiting for the first');
  // The undo names only what this card does: an earlier shadow choice and an existing key are not offered for removal.
  card.answers = ['cancel', 'cancel']; await one(cards({ mode: 'shadow' }), []); expect(shown(card.asked.length - 1)).not.toContain('config set'); expect(shown(card.asked.length - 1)).toContain('agents signers');
  await one(cards({ signer: { principal: AGGREGATOR, state: 'active', keyId: KEY } }), []); expect(shown(card.asked.length - 1)).toContain('config set'); expect(shown(card.asked.length - 1)).not.toContain('agents signers');
  card.answers = ['cancel']; await one(cards({ mode: 'on' }), []); expect(shown(card.asked.length - 1)).not.toContain('suggests nothing'); expect(shown(card.asked.length - 1)).toContain('stays as it is');
  // On and applied, yet the service does not watch this scope: never told as waiting for a result.
  const unwatched = (await one({ ...DONE, scopes: [{ scopeId: 'muhasebe', signing: false }] }, [])).text; expect(unwatched).toContain('does not watch scope scope'); expect(unwatched).not.toContain('Waiting for the first');
  const before = card.asked.length;
  expect(await one(cards({ status: 'blocked', permission: { enrol: false, mode: 'allow' } }), [])).toMatchObject({ code: 1, text: expect.stringContaining('skill-signer: enrol') }); expect(card.asked).toHaveLength(before);
});

it('the empty agent list names setup only while the package can be installed, and never in --json', async () => {
  card.interactive = false; const list = async (agentPackage: AgentPackagePort | undefined, ...extra: string[]) =>
    (await run([...extra, '--lang', 'en'], { ...(agentPackage ? { agentPackage } : {}), listAgents: async () => ({ schemaVersion: 1, scopeId: 'scope', items: [], standings: [] }) })).text;
  expect(await list(packages('untrusted').port)).toContain('deckent agents setup --scope scope');
  for (const port of [undefined, packages('unavailable').port, packages('invalid').port, { ...packages('ready').port, inspect: async () => { throw new Error('unreadable'); } }]) expect(await list(port)).not.toContain('agents setup');
  expect(await list(packages('ready').port, '--json')).not.toContain('agents setup');
});
