import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { main } from '../../../src/surfaces/index.js';
import { clearConfigCache } from '#platform/index.js';
import { registerProviderConfig } from '#adapters/index.js';
import { PolicyAuthorizationError } from '#engine/index.js';

const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const id = (taskId: string, attemptId: string) => ({ scopeId: 's', runId: 'run1', taskId, attemptId, generation: 3, layoutRevision: 'l' });
const model = { provider: 'codex', requested: { channelId: 'codex-cli', modelId: 'gpt-exact-1', auxiliaryModelIds: [] }, init: null, usage: null, verdict: 'unverified', unexpected: [], evidence: 'sealed' };
const base = { authority: 'next-ledger', workspace: null, handle: null, outputRecorded: true, patchRecorded: false, files: null, diagnostics: [] };
const files = (freshness: string) => ({ heartbeat: { state: 'available', ageMs: 1, freshness, phase: 'x' } });
const report = { schemaVersion: 1, observedAt: 0, scopeId: 's', control: 'observe-only', sources: [
  { id: 'a', loginStopped: true, loginLocksUnavailable: true, loginTerminationUnconfirmed: true, path: '/p/a', kind: 'next-project', status: 'available', nextAfter: 'cursor9', truncated: true, workers: [
    { ...base, taskId: 't1', identity: id('t1', 'abcdefghijkl'), provider: 'claude', process: 'exited', terminal: { handle: 'h', exitCode: 0, interrupted: false }, files: { ...files('fresh'), usage: { turns: 6, durationMs: 24664, tokenUsageRecorded: true, tokens: { input: 8, output: 1066 }, costUsd: 0.107503, outcome: 'success' } }, model },
    { ...base, taskId: 't2', identity: id('t2', '12345678zzzz'), provider: 'codex', process: 'running', terminal: null, files: files('stale') },
    { ...base, taskId: 't3', identity: id('t3', 'qrstuvwxyz'), provider: 'docker', process: 'exited', terminal: { handle: 'h', exitCode: 1, interrupted: false }, files: { heartbeat: { state: 'missing', ageMs: null, freshness: 'unknown', phase: 'x' } } },
    { ...base, taskId: 't4', identity: null, provider: '', process: 'unknown', terminal: null },
    { ...base, taskId: 't5', identity: id('t5', 'releasedxxxx'), provider: 'unknown', process: 'missing', terminal: { handle: 'h', exitCode: 0, interrupted: false }, custody: 'released', diagnostics: ['custody-released'],
      usage: { turns: 11, durationMs: 48029, tokenUsageRecorded: true, tokens: { input: 18, output: 4786 }, costUsd: 0.2039428, outcome: 'success' }, usageEvidence: 'sealed' }] },
  { id: 'b', path: '/p/b', kind: 'next-project', status: 'available', nextAfter: null, truncated: false, workers: [] }] };
it('workers list --verbose keeps the per-source detail lines, JSON is unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dn-workers-human-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true }); await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'd') } }));
  const run = async (extra: string[], command = 'list', lang = 'en') => { const out: string[] = [];
    const code = await main(['workers', command, '--scope', 's', '--lang', lang, ...extra], { root, env: { HOME: join(root, 'h'), USERPROFILE: join(root, 'h') }, initialize() {},
      stdout: { write(v: string) { out.push(v); } }, stderr: { write() {} }, async inspectWorkers() { return report; } } as never); return { code, text: out.join('') }; };
  const human = await run(['--verbose']); expect(human.code).toBe(0);
  expect(human.text).toContain('The kernel lock table is unavailable');
  expect(human.text).toContain('A worker’s termination could not be confirmed');
  expect((await run([], 'list', 'tr')).text).toContain('Bir işçinin sonlandığı doğrulanamadı');
  expect((await run([], 'list', 'tr')).text).toContain('Çekirdek kilit tablosu okunamıyor');
  expect(human.text).toContain('deckent models login --connection codex');
  expect((await run([], 'list', 'tr')).text).toContain('Codex girişi yenilenmeli');
  const lines = human.text.split('\n').filter(Boolean);
  for (const line of lines) expect(() => JSON.parse(line), line).toThrow();
  // PRE-5: the next page is the exact command to run, not a bare cursor.
  expect(lines).toContain('Source a (/p/a): available · more records; next page: deckent workers --scope s --source a --after cursor9 --verbose');
  expect(lines).toContain('Source b (/p/b): available');
  const at = (task: string) => lines.findIndex(l => l.includes(`run1/${task} `));
  expect(lines[at('t1')]).toBe('  run1/t1 · attempt abcdefgh · gen 3 · exit 0 · heartbeat fresh · claude');
  expect(lines[at('t1') + 1]).toContain('Task t1: Model on codex-cli');
  expect(lines[at('t1') + 2]).toBe('Resources unmeasured');
  // F2-8: a pinned worker (its model row above) runs on the subscription: its usage names no price.
  expect(lines[at('t1') + 3]).toBe('  Usage: 6 turns · 24.7 s · tokens 8 in / 1066 out · on your subscription · reported success');
  expect(lines[at('t1') + 3]!.length).toBeLessThanOrEqual(100);
  expect(lines[at('t2')]).toBe('  run1/t2 · attempt 12345678 · gen 3 · running · heartbeat stale · codex');
  expect(lines.filter(l => l.includes('Usage:'))).toHaveLength(2);
  expect(lines[at('t5') + 1]).toBe('Resources unmeasured');
  expect(lines[at('t5') + 2]).toBe('  Usage: 11 turns · 48 s · tokens 18 in / 4786 out · $0.2039 · reported success');
  const tr = (await run(['--verbose'], 'list', 'tr')).text.split('\n');
  expect(tr).toContain('  Kullanım: 6 tur · süre 24,7 sn · token 8 giriş / 1066 çıkış · aboneliğinizle · başarılı bildirdi');
  // PRE-5: one language per output — engine words (missing, unknown, available) reach a Turkish reader in Turkish.
  expect(tr).toContain('Kaynak a (/p/a): erişilebilir · daha fazla kayıt var; sonraki sayfa: deckent workers --scope s --source a --after cursor9 --verbose');
  expect(tr[tr.findIndex(l => l.includes('run1/t5 '))]).toBe('  run1/t5 · deneme released · nesil 3 · kayıp, çıkış 0 · sinyal serbest bırakıldı · bilinmiyor');
  for (const line of tr) expect(line, line).not.toMatch(/\b(missing|exited|unknown|available)\b/u);
  expect(lines[at('t3')]).toBe('  run1/t3 · attempt qrstuvwx · gen 3 · exit 1 · heartbeat missing · docker');
  expect(lines).toContain('  -/t4 · attempt - · gen - · unknown · heartbeat unavailable (unknown) · unknown');
  expect(lines[lines.indexOf('Source b (/p/b): available') + 1]).toBe('  No workers.');
  expect((await run(['--json'])).text).toBe(JSON.stringify(report) + '\n');
  expect(await run(['--verbose', '--samples', '1'], 'watch')).toEqual(human);
  expect((await run(['--samples', '1', '--json'], 'watch')).text).toBe(JSON.stringify(report) + '\n');
});

it('C-DOCTOR: the default view lists only open workers with a summary first; --all adds history; lost workers name the next step', async () => {
  registerProviderConfig(); // the host registers the `terminal` section (terminal.scopeId) at ingress
  const root = await mkdtemp(join(tmpdir(), 'dn-workers-view-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true });
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'd') }, terminal: { scopeId: 's' } }));
  const run = async (args: string[], lang = 'en') => { const out: string[] = [];
    const code = await main(['workers', ...args, '--lang', lang], { root, env: { HOME: join(root, 'h'), USERPROFILE: join(root, 'h') }, initialize() {},
      stdout: { write(v: string) { out.push(v); } }, stderr: { write() {} }, async inspectWorkers() { return report; } } as never); return { code, text: out.join('') }; };
  // `list` without --scope reads the configured scope (a read never needs a flag) and says so on the first line.
  const view = await run(['list']); expect(view.code).toBe(0);
  const lines = view.text.split('\n');
  expect(lines[0]).toBe('scope: s (default) · 1 running · 1 unknown · 1 need attention · 3 in history');
  expect(view.text).toContain('Source a has more records; next page: deckent workers --scope s --source a --after cursor9');
  for (const header of ['Task', 'Run', 'State', 'Model', 'Duration', 'CPU (cores)', 'Memory', 'Last signal']) expect(view.text).toContain(header);
  expect(view.text).toMatch(/t2 +run1 +running, signal old +- /u);
  expect(view.text).not.toMatch(/\bt1\b/u); // finished: history only
  expect(view.text).not.toMatch(/\bt5\b/u); // released custody: history only
  expect(view.text).toContain('Task t4: its process could not be checked');
  expect(view.text).toContain('To follow work live: deckent monitor');
  const all = await run(['list', '--all']);
  expect(all.text).toMatch(/t1 +run1 +finished +gpt-exact-1 +24\.7 s/u);
  expect(all.text).toMatch(/t3 +run1 +finished with error/u);
  const tr = await run(['list', '--all'], 'tr');
  expect(tr.text.split('\n')[0]).toBe('Kapsam: s (varsayılan) · 1 çalışan · 1 durumu bilinmeyen · 1 dikkat bekleyen · 3 geçmiş');
  expect(tr.text).toContain('hatayla bitti');
  expect(tr.text).not.toMatch(/\bunknown\b/u); // PRE-5: the engine's unknown provider reads in Turkish in the table too
  // A lost worker (no process, no result) names the command that shows its Run.
  const lost = { ...report, sources: [{ ...report.sources[0]!, workers: [{ ...base, taskId: 't9', identity: id('t9', 'lostlostlost'), provider: 'codex', process: 'missing', terminal: null }] }] };
  const out: string[] = [];
  await main(['workers', 'list', '--lang', 'en'], { root, env: { HOME: join(root, 'h') }, initialize() {}, stdout: { write(v: string) { out.push(v); } }, stderr: { write() {} },
    async inspectWorkers() { return lost; } } as never);
  expect(out.join('')).toContain('Task t9: no process and no result. Look at its Run (recovery decides what happens next): deckent run inspect --scope s --run run1');
  expect(JSON.parse((await run(['list', '--json'])).text)).toEqual(report);
  // State n has 2^n workers, so "7 running · 56 unknown" holds only when the first three states are active and the last three unknown.
  const states = ['running', 'created', 'paused', 'unknown', 'present-unverified', 'denied'];
  const counted = states.flatMap((state, index) => Array.from({ length: 2 ** index }, (_, copy) => ({
    ...base, taskId: `k${index}-${copy}`, identity: id(`k${index}-${copy}`, `${index}-${copy}`), provider: 'codex', process: state, terminal: null })));
  const classified: string[] = [];
  await main(['workers', 'list', '--lang', 'en'], { root, env: { HOME: join(root, 'h') }, initialize() {}, stdout: { write(v: string) { classified.push(v); } }, stderr: { write() {} },
    async inspectWorkers() { return { ...report, sources: [{ ...report.sources[0]!, workers: counted }] }; } } as never);
  expect(classified.join('').split('\n')[0]).toBe('scope: s (default) · 7 running · 56 unknown · 56 need attention · 0 in history');
  const receipt = { schemaVersion: 1, approximate: true, source: 'proc-tree', userCpuUsec: 750000, systemCpuUsec: 250000,
    peakMemoryBytes: 64000000, peakKind: 'sampled', durationMs: 2000 };
  const unavailable = { ...receipt, source: null, userCpuUsec: null, systemCpuUsec: null, peakMemoryBytes: null, peakKind: null };
  const breakdown = { model: receipt, tools: { ...unavailable, commands: 1, unmeasured: 1, pending: 0, edits: 2 } };
  const workers = [{ ...receipt, breakdown, tailGapMs: 217 }, { ...receipt, tailGapMs: 0, breakdown: { model: unavailable, tools: { ...receipt, commands: 1, unmeasured: 0, pending: 0, edits: 0 } } }, unavailable, { ...receipt, conflicted: true }].map((resource, index) => ({ ...report.sources[0]!.workers[index]!, process: 'exited',
    terminal: { handle: 'proc', exitCode: 0 }, resources: { approximate: true, receipt: resource } }));
  const observed = { ...report, sources: [{ ...report.sources[0]!, workers }] };
  for (const [args, want] of [[[], ['0,5 (yaklaşık)', 'Ölçülemedi']], [['--verbose'], ['CPU süresi 1 sn', 'süreç ağacı örneklemesi', 'Ölçülemedi']]] as const) {
    const native: string[] = [];
    await main(['workers', 'list', '--scope', 's', '--all', '--lang', 'tr', ...args], { root, env: { HOME: join(root, 'h') }, initialize() {},
      stdout: { write(s: string) { native.push(s); } }, stderr: { write() {} }, async inspectWorkers() { return observed; } } as never);
    expect(native.join('')).not.toContain('Örneklenmeyen son süre 0 ms');
    for (const word of ['model komutu', 'araçlar', 'Çakışan makbuz', '217 ms', 'Model CPU süresi ölçülemedi']) expect(native.join('')).toContain(word);
    for (const phrase of want) expect(native.join('')).toContain(phrase);
  }
});
it('C-DOCTOR: no scope flag and no configured scope off a terminal names the valid scopes (exit 2); an unknown scope keeps SCOPE_UNKNOWN and lists them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dn-workers-scope-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true }); await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'd') } }));
  const errors: string[] = [];
  const context = { root, env: { HOME: join(root, 'h') }, initialize() {}, stdout: { write() {} }, stderr: { write(v: string) { errors.push(v); } },
    configChoiceSources: () => ({ async list() { return [{ value: 'live' }, { value: 'pilot' }]; } }),
    async inspectWorkers() { throw new PolicyAuthorizationError('SCOPE_UNKNOWN'); } };
  expect(await main(['workers', 'list', '--lang', 'en'], context as never)).toBe(2);
  expect(errors.join('')).toContain('Valid scopes: live, pilot');
  errors.length = 0;
  expect(await main(['workers', 'list', '--scope', 'nope', '--lang', 'en'], context as never)).toBe(1);
  expect(errors.join('')).toContain('Scope nope is not one you can read here. Valid scopes: live, pilot');
  expect(errors.join('')).toContain('SCOPE_UNKNOWN'); // the refusal itself is unchanged (company-aware authorization)
  errors.length = 0;
  expect(await main(['workers', 'list', '--scope', 'nope', '--json'], context as never)).toBe(1);
  expect(errors.join('')).not.toContain('Valid scopes'); // --json: one typed error, no human line
});

it('the model column uses measured model usage or unknown, never the docker execution backend', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workers-f1-')); roots.push(root);
  const output: string[] = [];
  const workers = [{ ...report.sources[0]!.workers[2]!, usage: { model: 'observed-model', turns: 1, durationMs: 10, tokenUsageRecorded: false, outcome: 'success' } },
    { ...report.sources[0]!.workers[2]!, taskId: 'unknown-model', identity: id('unknown-model', 'unknown') }];
  expect(await main(['workers', '--scope', 's', '--all'], { root, env: { DECKENT_GLOBAL_HOME: join(root, 'global') },
    stdout: { write: (s: string) => { output.push(s); } }, stderr: { write() {} }, inspectWorkers: async () => ({ ...report, sources: [{ ...report.sources[0], workers }] }) } as never)).toBe(0);
  expect(output.join('')).toContain('observed-model'); expect(output.join('')).not.toContain('docker');
});
