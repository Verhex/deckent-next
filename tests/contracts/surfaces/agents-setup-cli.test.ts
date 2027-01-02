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
function packages(state: FirstPackageState['state'], calls: string[] = [], fail: Partial<Record<'trust' | 'install', () => void>> = {}, reviewer = false) {
  const now = { state, revision: 1 };
  const view = (): FirstPackageState => ({ schemaVersion: 1, scopeId: 'scope', state: now.state, conflicts: now.state === 'conflict' ? ['agent/yazar', 'work-class/small', 'package/first-agents@0.9.0'] : [], previewDigest: ['untrusted', 'ready', 'upgrade'].includes(now.state) ? `${now.state}-${now.revision}` : null,
    package: now.state === 'unavailable' ? null : { id: 'first-agents', version: '1.0.0', digest: 'd'.repeat(64), publisher: { name: 'Verhex', keyId: KEY } },
    ...(now.state === 'upgrade' ? { installed: { version: '0.9.0', withdrawn: false, kept: ['eski-beceri'] }, left: [{ id: 'eski-ajan', active: ['small'] }] } : {}),
    members: [{ kind: 'agent', id: 'yazar', version: 1, purposeKey: 'agents.none', workClasses: ['small', 'feature'], availability: 'ready', ...(now.state === 'upgrade' ? { change: 'changed' as const, active: ['feature'] } : {}) }, { kind: 'agent', id: 'denetci', version: 1, purposeKey: 'agents.none', workClasses: reviewer ? ['review'] : [], availability: reviewer ? 'ready' : 'waits-reviewer-step' },
      { kind: 'agent', id: 'yuruyucu', version: 1, purposeKey: 'agents.none', workClasses: [], availability: 'waits-walker-step' }, { kind: 'skill', id: 'az-degisiklik', version: 1, purposeKey: 'agents.none', workClasses: [], availability: 'ready' }] });
  const act = (name: 'trust' | 'install', to: FirstPackageState['state']) => async (_root: string, input: { previewDigest: string }) => {
    calls.push(`${name}:${input.previewDigest}`); fail[name]?.(); if (input.previewDigest !== view().previewDigest) throw ErrorRegistry.createError('CLI_USAGE');
    now.state = to; return view(); };
  return { now, calls, port: { inspect: async () => view(), trust: act('trust', 'ready'), install: act('install', 'installed') } satisfies AgentPackagePort };
}
const cards = (extra: Partial<ScorecardState> = {}): ScorecardState => ({ schemaVersion: 1, scopeId: 'scope', status: 'needed', signer: { principal: AGGREGATOR, state: 'none', keyId: null }, mode: 'off', keyWaits: false, unregisteredKeys: false, layer: 'project', approval: null, permission: { enrol: true, mode: 'allow' },
  scopes: [{ scopeId: 'scope', signing: false }, { scopeId: 'muhasebe', signing: false }], hiddenScopes: 1, service: { state: 'ready', current: true, command: null }, previewDigest: 'p1', ...extra });
const DONE = cards({ status: 'waiting-first-result', mode: 'shadow', signer: { principal: AGGREGATOR, state: 'active', keyId: KEY }, previewDigest: 'p2' });
const scorecards = (first: ScorecardState, results: Partial<ScorecardResult>[] = [{}], calls: string[] = []): ScorecardPort => { let now = first; return { inspect: async () => now,
  apply: async (_root, input) => { calls.push(`scorecards:${input.previewDigest}`); const result = { outcome: 'applied' as const, did: { key: true, mode: true, restart: true }, state: DONE, ...results.shift() }; now = result.state; return result; } }; };
async function run(args: readonly string[], ports: { agentPackage?: AgentPackagePort; scorecards?: ScorecardPort; listAgents?: unknown; inspectAgent?: unknown; inspectSkill?: unknown }, extra: { env?: object; stdin?: unknown } = {}) {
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

it('F1: the install card gives a scoped undo for each installed agent only', async () => {
  card.answers = ['cancel'];
  await run(['setup', '--lang', 'en'], { agentPackage: packages('ready', [], {}, true).port });
  expect(shown(0).match(/deckent agents retire .*/gu)).toEqual(['deckent agents retire yazar --scope scope', 'deckent agents retire denetci --scope scope']);
});

it('F2: setup and status explain why the installed reviewer gets no work and how to enable review', async () => {
  card.answers = ['apply'];
  const ports = { agentPackage: packages('ready', [], {}, true).port };
  for (const [args, line] of [[['--lang', 'tr'], 'İnceleyici yeni önerilerden iş almaz'], [['--status', '--lang', 'en'], 'The reviewer gets no work']] as const) {
    const { text } = await run(['setup', ...args], ports);
    expect(text).toContain(line);
    expect(text).toContain('--kind independent-review --work-class review');
  }
  expect(card.asked).toHaveLength(1);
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
  expect(await asked('ready', ['apply', 'apply'])).toEqual([undefined, ['1/2', '2/2'], ['install:ready-1', 'scorecards:p1']]);
  expect(await asked('installed', ['apply'])).toEqual([undefined, ['Kee'], ['scorecards:p1']]);
  expect(await asked('installed', [], DONE)).toEqual([undefined, [], []]);
  expect(await asked('untrusted', ['cancel', 'apply'])).toEqual([1, ['1/3', '2/2'], ['scorecards:p1']]);
  expect(await asked('ready', ['apply', 'cancel'])).toEqual([1, ['1/2', '2/2'], ['install:ready-1']]);
});

it.each([['en', ['0.9.0 → 1.0.0', 'active now for: feature changes (feature); will be a candidate again · text changed', 'Agent eski-ajan is active now for: small jobs (small).', 'takes no new work after the upgrade', 'stays as it is: eski-beceri', 'goes on with the version it started with', 'cannot be put back'], 'A new version is available: 1.0.0'],
  ['tr', ['0.9.0 → 1.0.0', 'şu an etkin olduğu işler: özellik değişiklikleri (feature); yeniden aday olur · metni değişti', 'eski-ajan ajanı şu işlerde etkin: küçük işler (small).', 'yükseltmeden sonra yeni iş almaz', 'olduğu gibi kalır: eski-beceri', 'başladığı sürümle biter', 'geri konamaz'], 'Yeni sürüm var: 1.0.0']] as const)('a later version is one card in %s: old and new version, changes, scope and the way back; --status only says it, and `n` keeps the installed one', async (lang, wanted, line) => {
  const p = packages('upgrade'), ports = { agentPackage: p.port, scorecards: scorecards(DONE) };
  expect((await run(['setup', '--status', '--lang', lang], ports)).text).toContain(line); expect([card.asked.length, p.calls]).toEqual([0, []]);
  card.answers = ['cancel']; const no = await run(['setup', '--lang', lang], ports); expect([no.code, p.calls, p.now.state]).toEqual([1, [], 'upgrade']); expect(no.text).toContain(line);
  card.answers = ['apply']; const yes = await run(['setup', '--lang', lang], ports); expect([yes.code, p.calls]).toEqual([undefined, ['install:upgrade-1']]);
  for (const text of [...wanted, '--scope scope']) expect(shown(1)).toContain(text);
  const q = packages('upgrade'), none = async (): Promise<FirstPackageState> => { const at = await q.port.inspect(); return { ...at, members: at.members.map(row => row.kind === 'agent' ? { ...row, availability: 'waits-reviewer-step' as const } : row) }; };
  card.answers = ['cancel']; await run(['setup', '--lang', lang], { ...ports, agentPackage: { ...q.port, inspect: none } }); expect(shown(2)).toContain('--verbose --scope scope'); expect(shown(2)).not.toContain('agents retire');
});

it('negative: no package, a failed check, a name conflict and withdrawn trust open no package card and say what to do; scorecards still work alone', async () => {
  for (const [state, text, code] of [['unavailable', 'no signed first package', undefined], ['invalid', 'Install deckent again', 1], ['conflict', 'your own agent named yazar', 1], ['conflict', 'no work type small', 1], ['conflict', 'first-agents@0.9.0', 1], ['revoked', 'A withdrawn key is final', 1]] as const) {
    card.asked = []; card.answers = ['apply']; const p = packages(state), done = await run(['setup', '--lang', 'en'], { agentPackage: p.port, scorecards: scorecards(cards(), [{}], p.calls) });
    expect([done.code, card.asked.length, p.calls]).toEqual([code, 1, ['scorecards:p1']]); expect(done.text.split(text).length, state).toBe(2); expect(done.text).not.toContain('nothing was changed');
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

const INSTALL = ['Install your first agents?', 'deckent agents retire yazar'], UPGRADE = ['Upgrade the first agents?', '0.9.0 → 1.0.0', 'active now for: feature changes', 'cannot be put back'], REPAIR = ['kept copy back?', 'same signed copy is put back'];
// The state turns while the card is open. A yes counts for that card's decision only: the next card is made from the state as it is now, and nothing is done without a yes to it.
it.each([['ready', 'upgrade', INSTALL, UPGRADE, 'install:ready-1'], ['upgrade', 'ready', UPGRADE, INSTALL, 'install:upgrade-1'], ['upgrade', 'installed', UPGRADE, null, 'install:upgrade-1'], ['repair', 'upgrade', REPAIR, UPGRADE, 'install:fix']] as const)(
  'a card open while %s turns to %s authorizes nothing else', async (from, to, first, second, call) => {
  for (const answer of ['cancel', 'apply'] as const) {
    card.asked = []; card.answers = ['apply', answer]; let broken = from === 'repair';
    const p = packages(from === 'repair' ? 'upgrade' : from, [], { install: () => { if (p.calls.length === 1) { broken = false; p.now.state = to; } } });
    const inspect = async (): Promise<FirstPackageState> => ({ ...await p.port.inspect(), copies: [{ version: '0.9.0', storedCopy: broken ? 'damaged' : 'present' }], ...(broken ? { repairDigest: 'fix', repairOf: { version: '0.9.0', publisher: { name: 'Verhex', keyId: KEY } } } : {}) });
    const { code } = await run(['setup', '--lang', 'en'], { agentPackage: { ...p.port, inspect }, scorecards: scorecards(DONE) });
    for (const text of first) expect(shown(0)).toContain(text); expect(card.asked).toHaveLength(second ? 2 : 1); for (const text of second ?? []) expect(shown(1)).toContain(text);
    expect(p.calls).toEqual([call, ...(second && answer === 'apply' ? [`install:${to}-1`] : [])]); expect(code).toBe(second && answer === 'cancel' ? 1 : undefined);
  }
});

it.each(['ready', 'upgrade'] as const)('an approved %s card whose answer is not the installed package is never told as done', async from => {
  for (const after of ['unavailable', 'untrusted', 'conflict'] as const) {
    card.answers = ['apply']; const p = packages(from), { code, text } = await run(['setup', '--lang', 'en'], { agentPackage: { ...p.port, install: async () => packages(after).port.inspect() }, scorecards: scorecards(DONE) });
    expect([after, code]).toEqual([after, 1]); expect(text).toContain('What you approved was not done');
  }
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
  const unwatched = (await one({ ...DONE, status: 'scope-not-watched', scopes: [{ scopeId: 'muhasebe', signing: false }] }, [])); expect(unwatched.code).toBe(1); expect(unwatched.text).not.toContain('Waiting for the first');
  expect(unwatched.text).toContain("config set reconciliationRuntime.scopeIds"); // one file for both layers takes the command only with --global
  expect((await one({ ...DONE, status: 'scope-not-watched', layer: 'global', scopes: [{ scopeId: 'muhasebe', signing: false }] }, [])).text).toContain('config set --global reconciliationRuntime.scopeIds');
  for (const text of ['does not watch this scope', 'deckent config get reconciliationRuntime.scopeIds', 'deckent runtime restart']) expect(unwatched.text).toContain(text);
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

it('an explicit trust or package step without the package is not a success; the whole setup and --status still are', async () => {
  for (const step of ['trust', 'package']) expect(await run(['setup', '--step', step, '--lang', 'en'], { agentPackage: packages('unavailable').port })).toMatchObject({ code: 1, text: expect.stringContaining('no signed first package') });
  expect((await run(['setup', '--status'], { agentPackage: packages('unavailable').port })).code).toBeUndefined(); expect(card.asked).toEqual([]);
});

it.each(['en', 'tr'])('without the package the way to an own agent starts with the skill its example needs (%s)', async lang => {
  const { text } = await run(['setup', '--status', '--lang', lang], { agentPackage: packages('unavailable').port });
  const steps = ['agents define-skill --example', 'agents define-skill --input skill.json --scope scope', 'agents define --example', 'agents define --input agent.json --scope scope'].map(step => text.indexOf(step));
  expect(steps).not.toContain(-1); expect(steps).toEqual([...steps].sort((a, b) => a - b));
});

it('an installed agent is shown as the catalog has it now: revision and standing per work type, never the package\'s first state', async () => {
  const now = (standing: string) => ({ agentPackage: packages('installed').port, scorecards: scorecards(DONE), inspectAgent: async (_root: string, query: { agentId: string }) => ({ status: 'ok', item: { agentId: query.agentId, revision: 3 }, history: [], signers: [],
    standings: [{ workClass: 'small', standing }, { workClass: 'feature', standing: 'retired' }] }) });
  const retired = await run(['setup', '--status', '--lang', 'en'], now('retired')); expect(retired.text).toMatch(/Agent yazar: .*revision 3.*small.*: retired.*feature.*: retired/u);
  expect(retired.text).not.toContain('candidate'); expect(retired.text).not.toContain('say what you want done');
  expect((await run(['setup', '--status', '--lang', 'en'], now('active'))).text).toMatch(/small\)?: promoted/u);
  expect(JSON.parse((await run(['setup', '--status', '--json'], now('active'))).text)).toMatchObject({ installedAgents: [{ agentId: 'yazar', revision: 3, standings: [{ workClass: 'small', standing: 'active' }, { standing: 'retired' }] }] });
});

it('scorecards left undone are not a success: changed on every card, blocked meanwhile, or a key that waits for a restart', async () => {
  const one = (first: ScorecardState, results: Partial<ScorecardResult>[]) => { card.answers = ['apply', 'apply', 'apply', 'apply']; card.asked = []; return run(['setup', '--step', 'scorecards', '--lang', 'en'], { scorecards: scorecards(first, results) }); };
  const none = { key: false, mode: false, restart: false }, changed = { outcome: 'changed' as const, did: none, state: cards() };
  expect((await one(cards(), [changed, changed, changed])).code).toBe(1); expect(card.asked).toHaveLength(3);
  expect((await one(cards(), [{ ...changed, state: cards({ status: 'blocked', permission: { enrol: true, mode: 'deny' } }) }])).code).toBe(1);
  const service = { state: 'managed' as const, current: false, command: 'systemctl --user restart deckent' }, waits = await one(cards({ keyWaits: true, service }), [{ did: { ...none, mode: true }, state: cards({ status: 'service-pending', mode: 'shadow', keyWaits: true, service }) }]);
  expect(waits.code).toBe(1); expect(shown(0)).toContain('Signing key: not made now'); expect(shown(0)).not.toContain('Permission given'); expect(waits.text).toContain('systemctl --user restart deckent'); expect(waits.text).toContain('agents setup --step scorecards --scope scope');
});

it.each([['en', 'whether the agent is active or still a candidate', 'with or without a job card', 'may do more than this card says', 'sends a new request', 'cannot be proven'],
  ['tr', 'etkin de olsa aday da olsa', 'iş kartıyla ya da kartsız', 'kartta yazandan fazlasını yapabilir', 'yeni bir istek açılır', 'kanıtlanamadığı için']])('the scorecards card says the whole effect and what stands in the way (%s)', async (lang, either, both, wider, asks, unproven) => {
  card.answers = ['cancel', 'cancel']; const one = (state: ScorecardState) => run(['setup', '--step', 'scorecards', '--lang', lang], { scorecards: scorecards(state) });
  await one(cards({ mode: 'on', service: { state: 'ready', current: false, command: null } })); for (const text of [either, both, wider]) expect(shown(0)).toContain(text);
  await one(cards({ layer: 'global', unregisteredKeys: true, approval: { approvalId: 'ap-7', state: 'refused' } }));
  for (const text of [asks, unproven, 'ap-7', "deckent config set --global catalogEvolution.mode"]) expect(shown(1)).toContain(text);
});

it.each([['en', 'Setup stopped here', 'To go on from here: deckent agents setup --scope scope'], ['tr', 'Kurulum burada durdu', 'Kaldığı yerden sürdürmek için: deckent agents setup --scope scope']])('Esc or Ctrl+C on any card ends the setup and says how to go on; no later card opens (%s)', async (lang, stop, resume) => {
  for (const [state, answers] of [['untrusted', [null]], ['untrusted', ['apply', null]], ['installed', [null]]] as const) {
    card.asked = []; card.answers = [...answers, 'apply', 'apply']; const p = packages(state), done = await run(['setup', '--lang', lang], { agentPackage: p.port, scorecards: scorecards(cards(), [{}], p.calls) });
    expect([done.code, card.asked.length]).toEqual([1, answers.length]); expect(done.text).toContain(stop); expect(done.text).toContain(resume); expect(p.calls).not.toContain('scorecards:p1');
  }
});

it('a missing permission is said before any card, and the card it would refuse is not shown', async () => {
  const port = (state: FirstPackageState['state'], rights: { trust: boolean; install: boolean }) => { const p = packages(state); return { calls: p.calls, agentPackage: { ...p.port, rights: async () => rights } }; };
  const none = port('untrusted', { trust: false, install: false }), blocked = await run(['setup', '--step', 'trust', '--lang', 'en'], none);
  expect(blocked.code).toBe(1); expect(card.asked).toEqual([]); expect(none.calls).toEqual([]); expect(blocked.text).toContain('skill-signer: add'); expect(blocked.text).not.toContain('agent-catalog: import and define');
  // Only the asked step's permission counts.
  card.answers = ['apply']; const alone = await run(['setup', '--step', 'trust', '--lang', 'en'], port('untrusted', { trust: true, install: false })); expect([alone.code, card.asked.length]).toEqual([undefined, 1]); card.asked = [];
  card.answers = ['apply']; const half = await run(['setup', '--lang', 'en'], port('untrusted', { trust: true, install: false })); expect(card.asked.map(row => row.title)).toEqual(['Trust this publisher?']); expect(half.code).toBe(1);
  const status = await run(['setup', '--status', '--lang', 'en'], port('ready', { trust: true, install: false })); expect(status.text).toContain('agent-catalog: import and define'); expect(status.text).not.toContain('Next step');
});

it('scorecards turned off on purpose are told as off with the kept key, never as half done', async () => {
  const off = cards({ signer: { principal: AGGREGATOR, state: 'active', keyId: KEY } });
  const { text } = await run(['setup', '--status', '--lang', 'en'], { agentPackage: packages('installed').port, scorecards: scorecards(off) });
  expect(text).toContain(`Scorecards: off. The signing key (${KEY.slice(0, 12)}) is kept`); expect(text).not.toContain('half done'); expect(text).not.toContain('Next step: deckent agents setup');
});

it('an installed agent whose package was withdrawn is named with the reason in the list and in --status', async () => {
  card.interactive = false; const item = { agentId: 'yazar', revision: 1, provenance: { author: { issuer: 'i', subject: 's', ai: false }, definedAtMs: 1 }, name: 'Yazar', content: { name: 'Yazar', skills: [{ skillId: 'az-degisiklik', revision: 1, digest: 'd' }], workClasses: ['small'], parentAgentId: null, persona: 'x' }, atMs: 1 };
  const ports = (withdrawn: boolean) => ({ agentPackage: packages('revoked').port, scorecards: scorecards(DONE), listAgents: async () => ({ schemaVersion: 1, scopeId: 'scope', items: [item], standings: [] }),
    inspectAgent: async () => ({ status: 'ok', item, history: [], signers: {}, withdrawn, standings: [{ workClass: 'small', standing: 'candidate' }] }) });
  for (const args of [[], ['setup', '--status']]) {
    expect((await run([...args, '--lang', 'en'], ports(true))).text).toContain('Agent yazar is not chosen for new work');
    expect((await run([...args, '--lang', 'en'], ports(false))).text).not.toContain('is not chosen for new work');
  }
});

it('a damaged kept copy is put back by one card of its own; no keeps it, and another build only says so', async () => {
  const damaged = (previewDigest: string | null) => { const p = packages('installed'); let broken = true;
    const view = async (): Promise<FirstPackageState> => ({ ...await p.port.inspect(), copies: [{ version: '1.0.0', storedCopy: broken ? 'damaged' : 'present', ...(broken && previewDigest ? { repairable: true as const } : {}) }], storedCopy: broken ? 'damaged' : 'present', ...(broken && previewDigest ? { repairDigest: previewDigest, repairOf: { version: '1.0.0', publisher: { name: 'Verhex', keyId: 'a'.repeat(64) } } } : {}), previewDigest: broken ? previewDigest : null });
    return { calls: p.calls, port: { ...p.port, inspect: view, install: async (_root: string, input: { previewDigest: string }) => { p.calls.push(`install:${input.previewDigest}`); broken = false; return view(); } } satisfies AgentPackagePort }; };
  const setup = async (previewDigest: string | null, answers: (string | null)[], ...flags: string[]) => { card.asked = []; card.answers = answers; const p = damaged(previewDigest);
    return { ...await run(['setup', ...flags, '--lang', 'en'], { agentPackage: p.port, scorecards: scorecards(DONE) }), calls: p.calls }; };
  const fixed = await setup('repair-1', ['apply']); expect([fixed.code, card.asked.length, fixed.calls]).toEqual([undefined, 1, ['install:repair-1']]);
  expect(shown(0)).toContain('The same signed copy is put back'); expect(fixed.text).not.toContain('missing or altered');
  const kept = await setup('repair-1', ['cancel']); expect([kept.code, kept.calls]).toEqual([1, []]);
  const other = await setup(null, []); expect([card.asked.length, other.calls]).toEqual([0, []]); expect(other.text).toContain('use the version that installed the package'); expect([other.code, other.text.includes('say what you want done')]).toEqual([1, false]);
  expect((await setup(null, [], '--step', 'package')).code).toBe(1);
  const status = await setup('repair-1', [], '--status'); expect([card.asked.length, status.calls]).toEqual([0, []]); expect(status.text).toContain('Run deckent agents setup again'); expect(status.text).not.toContain('say what you want done');
  const held = { ...packages('installed').port, inspect: async (): Promise<FirstPackageState> => ({ ...await packages('installed').port.inspect(), storedCopy: 'busy' }) };
  for (const [flag, code] of [['--status', undefined], ['--verbose', 1]] as const) { const busy = await run(['setup', flag, '--lang', 'en'], { agentPackage: held, scorecards: scorecards(DONE) }); expect(busy.code).toBe(code); expect(busy.text).toContain('could not be read right now'); expect(busy.text).not.toContain('say what you want done'); }
});
it.each([['en', 'the earlier version 0.9.0 is missing or altered', 'does not hold that copy', 'eski-ajan is not chosen for new work', 'is still valid', 'A withdrawn key is final', 'key was withdrawn', 'could not be read right now', 'version 0.9.0 was not put back'], ['tr', 'Önceki 0.9.0 sürümünün saklanan kopyası eksik', 'bu deckent sürümünde o kopya yok', 'eski-ajan ajanı yeni işlere seçilmez', 'Yayıncı anahtarı (Verhex) geçerli', 'Geri çekme kesindir', 'yayıncı anahtarı geri çekilmiş', 'şu an okunamadı', '0.9.0 sürümünün kopyası geri konmadı']])(
  'an earlier version\'s damaged copy has its own card, also beside an upgrade; without the copy only its jobs are stopped; a withdrawn version is not told as a withdrawn key (%s)', async (lang, earlier, lost, left, version, key, withdrawn, busy, notPut) => {
  const make = (state: FirstPackageState['state'], extra: Partial<FirstPackageState>) => { const p = packages(state); let broken = true; const view = async (): Promise<FirstPackageState> => ({ ...await p.port.inspect(), ...(broken ? extra : {}) });
    return { calls: p.calls, port: { ...p.port, inspect: view, install: async (root: string, input: { previewDigest: string }) => { if (input.previewDigest !== 'fix') return p.port.install(root, input); p.calls.push('fix'); broken = false; return { ...await view(), ...at('present', 'present') }; } } satisfies AgentPackagePort }; };
  const setup = (p: ReturnType<typeof make>, ...flags: string[]) => run(['setup', ...flags, '--lang', lang], { agentPackage: p.port, scorecards: scorecards(DONE) }), at = (now: 'present' | 'busy', was: 'present' | 'damaged' | 'unsafe', repairable?: true) => ({ storedCopy: now, copies: [{ version: '1.0.0', storedCopy: now }, { version: '0.9.0', storedCopy: was, ...(repairable ? { repairable } : {}) }] }), copy = at('present', 'damaged'), fix = { ...at('present', 'damaged', true), repairDigest: 'fix', repairOf: { version: '0.9.0', publisher: { name: 'Eski Yayın', keyId: 'e'.repeat(64) }, withdrawn: 'key' } } as const;
  const both = make('upgrade', { ...copy, ...fix }); expect((await setup(both, '--status')).text).toContain(earlier); card.answers = ['apply', 'cancel'];
  expect((await setup(both)).code).toBe(1); expect(both.calls).toEqual(['fix']); expect(card.asked.map(row => row.title.slice(0, 3))).toEqual(['1/2', '2/2']); expect(shown(0)).toContain('first-agents 0.9.0');
  for (const text of ['Eski Yayın', 'eeeeeeeeeeee', withdrawn]) expect(shown(0)).toContain(text); expect(shown(0)).not.toContain('Verhex');
  card.asked = []; const gone = await setup(make('installed', { ...copy, left: [{ id: 'eski-ajan', active: [] }] })); expect([gone.code, card.asked.length]).toEqual([undefined, 0]); expect(gone.text).toContain(lost); expect(gone.text).toContain(left);
  // The current copy's trouble ends with 1 whatever an earlier copy's is, and so does an approved repair that was not done, by answer or by error.
  const active = await setup(make('installed', at('busy', 'damaged'))); expect(active.code).toBe(1); expect(active.text).toContain(busy); expect(active.text).toContain(lost);
  const refused = make('installed', { ...copy, ...fix }), after = { ...await refused.port.inspect(), ...at('present', 'unsafe'), repairDigest: undefined } as never as FirstPackageState;
  card.answers = ['apply']; const failed = await setup({ ...refused, port: { ...refused.port, install: async () => after } }); expect(failed.code).toBe(1); expect(failed.text).toContain(notPut);
  // Approved, then the copy became unusable in another way while the card was open: no offer is left, and that is not success.
  const turned = make('installed', { ...copy, ...fix }), late = { ...await packages('installed').port.inspect(), ...at('present', 'unsafe') } satisfies FirstPackageState;
  card.answers = ['apply']; const gave = await setup({ ...turned, port: { ...turned.port, install: async () => late } }); expect(gave.code).toBe(1); expect(gave.text).toContain(notPut);
  let reads = 0; const broken = { ...refused, port: { ...refused.port, inspect: async () => reads++ ? after : refused.port.inspect(), install: async (): Promise<never> => { throw new Error('disk'); } } };
  card.answers = ['apply']; await expect(setup(broken)).rejects.toThrow('disk');
  for (const [revokedBy, said, not] of [['version', version, key], ['key', key, version]] as const) { const { text } = await setup(make('revoked', { revokedBy }), '--status'); expect(text).toContain(said); expect(text).not.toContain(not); }
});
it.each([['en', 'not what deckent requires', 'artifacts.maxBytes setting allows', 'say what you want done'], ['tr', 'istediği gibi değil', 'artifacts.maxBytes ayarının', 'ne yapılmasını istediğinizi söyleyin']])('an unusable kept copy opens no card: its own reason, a command only for one exact path, and exit 1 (%s)', async (lang, unsafe, large, work) => {
  const p = packages('installed'), fix = { path: '/veri/hub cache/a', mode: '600' as const };
  for (const [storedCopy, extra, reason, command] of [['unsafe', { copyFix: fix }, unsafe, true], ['unsafe', {}, unsafe, false], ['too-large', {}, large, false]] as const) for (const [flag, code] of [['--status', undefined], ['--verbose', 1]] as const) {
    const port = { ...p.port, inspect: async (): Promise<FirstPackageState> => ({ ...await p.port.inspect(), storedCopy, ...extra, previewDigest: null }) };
    const done = await run(['setup', flag, '--lang', lang], { agentPackage: port, scorecards: scorecards(DONE) }); expect([done.code, card.asked.length, p.calls]).toEqual([code, 0, []]);
    expect(done.text).toContain(reason); expect(done.text).not.toContain(work); expect(done.text).not.toMatch(/chmod -R|missing or altered|eksik ya da bozuk/u);
    expect([done.text.includes("chmod 600 '/veri/hub cache/a'"), done.text.includes('chmod')]).toEqual([command, command]);
  }
});
it.each([['en', 'Another signed copy of this same version', 'your own'], ['tr', 'aynı sürümünün başka bir imzalı kopyası', 'kendi']])('the same version signed again is told as such (%s)', async (lang, said, own) => {
  const p = packages('conflict'), port = { ...p.port, inspect: async (): Promise<FirstPackageState> => ({ ...await p.port.inspect(), conflicts: ['copy/deckent/first-agents@1.0.0'] }) };
  const { text } = await run(['setup', '--status', '--lang', lang], { agentPackage: port }); expect(text).toContain(said); expect(text).toContain('deckent/first-agents@1.0.0'); expect(text).not.toContain(own);
});
it('a person without the permission is not sent to setup again at the end, and the empty list gives them no hint', async () => {
  const port = (state: FirstPackageState['state'], rights: { trust: boolean; install: boolean }) => ({ ...packages(state).port, rights: async () => rights }), none = { trust: false, install: false }, all = { trust: true, install: true };
  for (const flags of [[], ['--step', 'scorecards']]) expect((await run(['setup', ...flags, '--lang', 'en'], { agentPackage: port('untrusted', none), scorecards: scorecards(DONE) })).text).not.toContain('Next step');
  const list = async (agentPackage: AgentPackagePort) => (await run(['--lang', 'en'], { agentPackage, listAgents: async () => ({ schemaVersion: 1, scopeId: 'scope', items: [], standings: [] }) })).text;
  for (const [state, rights, hint] of [['untrusted', none, false], ['untrusted', { trust: true, install: false }, false], ['untrusted', all, true], ['ready', { trust: false, install: true }, true]] as const) expect((await list(port(state, rights))).includes('agents are ready to set up')).toBe(hint);
});
it('a pending approval with the service stopped says to start the service first', async () => {
  const pending = (state: 'stopped' | 'ready') => { card.answers = ['apply']; return run(['setup', '--step', 'scorecards', '--lang', 'en'], { scorecards: scorecards(cards(), [{ outcome: 'approval-pending', approvalId: 'ap-1', did: { key: false, mode: false, restart: false }, state: cards({ service: { state, current: state === 'ready', command: null } }) }]) }); };
  const { text } = await pending('stopped'); expect(text.indexOf('deckent runtime restart')).toBeGreaterThan(-1); expect(text.indexOf('deckent runtime restart')).toBeLessThan(text.indexOf('deckent approval list'));
  expect((await pending('ready')).text).not.toContain('deckent runtime restart');
});

it('--verbose prints the signed texts before the cards; with --json it is refused', async () => {
  card.answers = ['cancel']; const p = packages('ready'), text = vi.fn(async () => [{ kind: 'agent' as const, id: 'yazar', text: 'Birinci satır\nikinci \u001b[2Jsatır' }, { kind: 'skill' as const, id: 'az-degisiklik', text: 'Beceri metni' }]), agentPackage = { ...p.port, text };
  const done = await run(['setup', '--step', 'package', '--verbose', '--lang', 'en'], { agentPackage }); for (const part of ['Birinci satır', 'Beceri metni', 'Agent yazar, its standing instruction']) expect(done.text).toContain(part); expect(done.text).not.toContain('\u001b[2J');
  await run(['setup', '--status', '--lang', 'en'], { agentPackage }); expect(text).toHaveBeenCalledTimes(1);
  await expect(run(['setup', '--status', '--verbose', '--json'], { agentPackage })).rejects.toMatchObject({ code: 'CLI_USAGE' });
});

it.each(['en', 'tr'])('--example writes only JSON to stdout and how to go on to stderr (%s)', async lang => {
  const f = await project();
  for (const action of ['define', 'define-skill', 'import-skill']) {
    let out = '', err = ''; await agentsCommand(['agents', action, '--example', '--lang', lang], { root: f.root, env: f.env, stdin: tty(), stdout: { write: (chunk: string) => { out += chunk; return true; } }, stderr: { write: (chunk: string) => { err += chunk; return true; } } } as never);
    expect(Object.keys(JSON.parse(out) as object)).toContain(action === 'define' ? 'agentId' : 'skillId'); expect(err).toContain(`deckent agents ${action} --input`);
    if (action === 'define') expect(err).toContain('deckent agents define-skill --example');
  }
});
