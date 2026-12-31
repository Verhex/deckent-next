import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { createElement } from 'react';
import { render, renderToString } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../src/surfaces/core/monitor/internal/view.js', async original => {
  const actual = await original<Record<string, unknown> & { buildMonitorView: (...args: unknown[]) => unknown }>();
  return { ...actual, buildMonitorView: vi.fn(actual.buildMonitorView) };
});
import { main } from '../../../src/surfaces/index.js';
import { nativeAgentReasonText } from '#capabilities/index.js';
import { summarizeWorkerEvents, type WorkerEvent } from '#domain/index.js';
import { clearConfigCache, t } from '#platform/index.js';
import { loadMonitorSurface, monitorSlash } from '#surfaces/core/monitor/index.js';
import { resolveWorklinePalette } from '#surfaces/core/terminal-kit/index.js';
import { cells } from '#surfaces/core/terminal-render/index.js';
import { WORKLINE_SLASH_COMMANDS } from '#surfaces/core/terminal-kit/index.js';
import { mountWorkline, until as untilWorkline, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { BLOCKER_CODES, emptySnapshot, fullSnapshot, longIdSnapshot, OBSERVED_AT } from '../../fixtures/monitor/snapshots.js';
import { MONITOR_BLOCKER_CODES, MonitorSourceMemo, unavailableResourceView, type MonitorBlockerCode, type MonitorWorkerContent } from '#engine/index.js';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createMcpServer } from '#surfaces/core/mcp/index.js';

/** MONITOR-SURFACE: the text snapshot, `--json`, the typed unavailable error and the fullscreen view, all from fixture MonitorSnapshots. */
const surface = await loadMonitorSurface();
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const widest = (text: string) => Math.max(...text.split('\n').map(line => cells(line)));

it('Card 168 tells chat and worker users the same stop reason and safe next step in English and Turkish', () => {
  const expected = {
    en: 'A repeated or ambiguous tool request was refused before approval or execution. This turn stopped. If the first request was already accepted, stopping the turn does not undo its effects. If its result is uncertain, check the operation record and the target system before retrying. You can continue with a new message or a new worker attempt.',
    tr: 'Tekrarlanan veya hangi araç adımına ait olduğu ayırt edilemeyen istek, onaya sunulmadan ve çalıştırılmadan reddedildi. Bu tur durduruldu. İlk istek daha önce kabul edildiyse, turu durdurmak gerçekleşmiş etkilerini geri almaz. Sonucu belirsizse yeniden denemeden önce işlem kaydını ve hedef sistemi kontrol edin. Yeni bir mesajla veya yeni bir işçi denemesiyle devam edebilirsiniz.',
  };
  for (const locale of ['en', 'tr'] as const) {
    expect(nativeAgentReasonText('NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', locale, false, true, 'mcp-item-reservation')).toBe(expected[locale]);
    expect(surface.describeDiagnostic('mcp-item-reservation', locale).text).toBe(expected[locale]);
  }
});

describe('monitor text snapshot', () => {
  for (const [locale, label] of [['en', 'waiting for an execution slot'], ['tr', 'yürütme için yer bekliyor']] as const) {
    it(`renders reserved work awaiting execution in text and fullscreen (${locale})`, () => {
      const run = { ...fullSnapshot.installs[0]!.runs[0]!, runId: 'run-execution-wait', state: 'waiting' as const,
        blocker: { code: 'waiting-execution-slot' as const, taskId: 'build', sinceMs: OBSERVED_AT - 60_000, detail: 'dispatch-pending' },
        tasks: [{ ...fullSnapshot.installs[0]!.runs[0]!.tasks[0]!, phase: 'active',
          lastAttempt: { ...fullSnapshot.installs[0]!.runs[0]!.tasks[0]!.lastAttempt!, launch: null, startedAtMs: null } }] };
      const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs: [run] }] };
      expect(surface.renderMonitorText(snapshot, { locale, width: 200, ascii: true })).toContain(label);
      const view = surface.buildMonitorView(snapshot, locale, true);
      const summary = view.tabs.summary.filter(block => block.kind === 'table').flatMap(block => block.rows);
      expect(summary.flatMap(row => row.cells.map(cell => cell.text)).join(' ')).toContain(label);
      expect(summary.map(row => row.cells[0]!.text)).toContain('run-execution-wait');
    });
  }
  for (const locale of ['en', 'tr'] as const) for (const width of [120, 80, 60]) {
    it(`renders every section of the full fixture (${locale}, ${width} columns) without overflow`, async () => {
      const text = surface.renderMonitorText(fullSnapshot, { locale, width, ascii: false });
      expect(widest(text)).toBeLessThanOrEqual(width);
      await expect(`${text}\n`).toMatchFileSnapshot(`../../fixtures/monitor/text-full-${locale}-${width}.txt`);
    });
  }
  it('words every blocker code, puts the oldest stuck Run first and keeps the reason visible without colour', () => {
    const text = surface.renderMonitorText(fullSnapshot, { locale: 'en', width: 200, ascii: true });
    // TC: every blocker code of the engine contract is worded (the label map is complete by type) and rendered, not only the fixture's.
    const labels: Record<MonitorBlockerCode, string> = { parked: 'Run parked; human decision or timeout', 'awaiting-decision': 'awaiting human decision',
      'waiting-resource-slot': 'waiting for a resource slot',
      'waiting-execution-slot': 'waiting for an execution slot', 'waiting-scope-conflict': 'waiting: another task is changing the same resource',
      'worker-silent': 'No worker events. Check pending approvals.', none: 'progressing normally', 'waiting-pool-slot': 'waiting for a pool slot', 'pool-held': 'pool on hold',
      'waiting-dependency': 'waiting for a dependency', 'awaiting-approval': 'awaiting approval', 'worker-running': 'worker running',
      'worker-stale-heartbeat': 'worker silent (stale heartbeat)', 'worker-exited-unevaluated': 'worker exited, not evaluated',
      'evaluation-not-ready': 'evaluation not ready', 'evaluation-unknown': 'evaluation result unknown', 'unresolved-effect': 'effect outcome uncertain',
      'cancellation-pending': 'cancellation pending', 'not-admitted': 'not admitted yet', unknown: 'reason unknown' };
    for (const code of BLOCKER_CODES) expect(text, code).toContain(labels[code]);
    const base = fullSnapshot.installs[0]!.runs[0]!;
    const every = { ...fullSnapshot, installs: [{ ...fullSnapshot.installs[0]!, runs: MONITOR_BLOCKER_CODES.map((code, index) => ({ ...base, runId: `run-every-${code}`, state: 'blocked' as const,
      blocker: { code, taskId: 'build', sinceMs: OBSERVED_AT - (index + 1) * 60_000, detail: null } })) }] };
    const everyText = surface.renderMonitorText(every, { locale: 'en', width: 200, ascii: true });
    // The Runs table cuts a long reason with an ellipsis; its first 40 characters are always shown.
    for (const code of MONITOR_BLOCKER_CODES) expect(everyText, code).toContain(labels[code].slice(0, 40));
    expect(surface.renderMonitorText(every, { locale: 'tr', width: 200, ascii: true })).not.toContain('monitor.blocker.');
    const summary = text.slice(text.indexOf('Stuck or waiting'), text.indexOf('Workers running now'));
    // The approval wait (3 h 12 min) is the oldest; the `unknown` blocker has no proven start and goes last; moving Runs are not stuck.
    expect(summary.indexOf('run-blocked-approval')).toBeLessThan(summary.indexOf('run-waiting-pool-slot'));
    expect(summary.indexOf('run-cancellation-pending')).toBeLessThan(summary.indexOf('run-unknown'));
    expect(summary).not.toContain('run-none'); expect(summary).not.toContain('run-worker-running');
    expect(summary).toContain('3 h 12 min'); expect(summary).toContain('(appr-0001)');
    expect(text).toContain('x build: ✗ [unit-budget] src/surfaces/core/cli — 2001 lines > unit budget 2000');
    // PRE-34: the quiet failure's output was not readable (output-denied): the row says that, not "not recorded".
    expect(text).toContain('x build: no permission to read the output; the cause cannot be shown');
    expect(text).toContain('! remote-lab is unavailable: the ledger could not be read (LEDGER_LOCKED); service state could not be read (LOCAL_RUNTIME_DENIED)');
    expect(text).toContain('! current has problems: 1 scope(s) could not be read (LEDGER_LOCKED); their names are not shown');
    expect(text).toContain('! dogfood has problems: the ledger is version 43, older than this build: newer fields may be empty; future-code:abc');
    // An `info:` diagnostic is a neutral note: no warning mark, not counted in the header.
    expect(text).toContain('dogfood note: only the most recent finished workers are shown; 5 older ones are hidden');
    expect(text).not.toMatch(/! [^\n]*most recent finished workers/);
    expect(text).toMatch(/\* dogfood [^\n]*! 3 warning\(s\)/);
    // PB-MON-UX: the build lives on the Installs card (commit · source tree · build time when reported), never in empty parentheses.
    expect(text).toContain('release 1.0.0-beta.2.3 | build b0e66d92c0ff | source tree ffffffffffff | built 2026-10-02 08:00:00Z'); expect(text).toContain('build 76582f9f0000 | source tree ffffffffffff | built 2026-10-01 22:15:00Z');
    expect(text).toContain('Expired approvals: 1 (history; no decision available).'); expect(text).not.toContain('expired 2 min 0 s ago'); expect(text).toContain('expires in 45 min');
    expect(text).toContain('! 1 min 35 s (stale)');
    expect(text).not.toContain('\u001b[');
    const sample = { ...unavailableResourceView('disabled'), approximate: true as const,
      receipt: { schemaVersion: 1, approximate: true, source: 'proc-tree', userCpuUsec: 750000, systemCpuUsec: 250000,
        peakMemoryBytes: 64000000, peakKind: 'sampled', durationMs: 2000, tailGapMs: 157 } as const };
    const install = fullSnapshot.installs[0]!;
    const snapshot = { ...fullSnapshot, installs: [{ ...install, workers: [{ ...install.workers[0]!, resources: sample }] }] };
    expect(widest(surface.renderMonitorText(snapshot, { locale: 'tr', width: 60, ascii: true }))).toBeLessThanOrEqual(60);
    const detail = surface.buildMonitorView(snapshot, 'tr', true).tabs.workers.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!
      .detail().flat().map(cell => cell.text).join('\n');
    expect(detail).toContain('Kaynaklar (yaklaşık) · CPU süresi 1 sn');
    expect(detail).toContain('süreç ağacı örneklemesi');
    expect(detail).toContain('157 ms');
  });
  for (const locale of ['en', 'tr'] as const) it(`keeps parked Runs and awaiting decisions open with reason and deadline (${locale})`, () => {
    const run = { ...fullSnapshot.installs[0]!.runs[0]!, runId: 'run-human-wait', createdAtMs: OBSERVED_AT - 3_600_000, state: 'parked' as const,
      blocker: { code: 'parked' as const, taskId: null, sinceMs: OBSERVED_AT - 60_000, detail: 'awaiting-decision', deadlineMs: OBSERVED_AT + 600_000 },
      tasks: [{ ...fullSnapshot.installs[0]!.runs[0]!.tasks[0]!, phase: 'awaiting-decision',
        decision: { reason: 'evaluation-not-ready', sinceMs: OBSERVED_AT - 60_000, deadlineMs: OBSERVED_AT + 600_000 } }] };
    const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs: [run] }] };
    const view = surface.buildMonitorView(snapshot, locale, true);
    const summary = view.tabs.summary.filter(block => block.kind === 'table').flatMap(block => block.rows);
    expect(summary.map(row => row.cells[0]!.text)).toContain('run-human-wait');
    const text = surface.renderMonitorText(snapshot, { locale, width: 200, ascii: true });
    expect(text).not.toContain(t('monitor.summary.noOpenRuns', {}, locale));
    expect(text).toContain(t('monitor.blocker.evaluationNotReady', {}, locale));
    const runs = view.tabs.runs[0]!; if (runs.kind !== 'table') throw new Error('expected Run table');
    expect(runs.rows[0]!.cells.some(cell => cell.text === t('monitor.duration.open', {}, locale))).toBe(true);
    const detail = runs.rows[0]!.detail().flat().map(cell => cell.text).join(' ');
    expect(detail).toContain(t('monitor.blocker.evaluationNotReady', {}, locale));
    expect(detail).toContain(t('monitor.time.expiresIn', { duration: t('monitor.duration.minutesOnly', { m: 10 }, locale) }, locale));
    expect(detail).toContain(t('monitor.duration.running', { duration: t('monitor.duration.hours', { h: 1, m: 0 }, locale) }, locale));
    const refused = { ...run, observation: { schemaVersion: 1 as const, scopeId: run.scopeId, runId: run.runId, revision: run.revision,
      observedAt: OBSERVED_AT, stopReason: 'seal-refused' as const, attempts: [] } };
    const refusedText = surface.buildMonitorView({ ...snapshot, installs: [{ ...snapshot.installs[0]!, runs: [refused] }] }, locale, true)
      .tabs.runs.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!.detail().flat().map(cell => cell.text).join(' ');
    expect(refusedText).toContain('deckent doctor');
    expect(refusedText).not.toContain('codex update');
    const parallel = { ...run, state: 'waiting' as const, blocker: { ...run.blocker, code: 'awaiting-decision' as const, taskId: 'build', detail: 'evaluation-not-ready' } };
    const parallelText = surface.renderMonitorText({ ...snapshot, installs: [{ ...snapshot.installs[0]!, runs: [parallel] }] }, { locale, width: 200, ascii: true });
    expect(parallelText).toContain('run-human-wait'); expect(parallelText).toContain(t('monitor.blocker.awaitingDecision', {}, locale));
    expect(parallelText).toContain(t('monitor.time.expiresIn', { duration: t('monitor.duration.minutesOnly', { m: 10 }, locale) }, locale));
  });
  // BeUser KER-10/KER-03: the install's own scope with nothing recorded yet is an empty view (the ledger lists only scopes with records);
  // a scope that is neither recorded nor this install's own is refused naming it and where the usable scopes are listed.
  it('NEGATIVE: --scope of the install\'s own empty scope is an empty view; an unknown scope names itself and deckent policy scopes', () => {
    expect(surface.filterSnapshot(emptySnapshot, { scope: 'mine', registered: ['mine'] }).installs.flatMap(install => install.runs)).toEqual([]);
    const refused = (() => { try { surface.filterSnapshot(emptySnapshot, { scope: 'nope', registered: ['mine'] }); } catch (error) { return error as { code: string; message: string }; } throw new Error('expected'); })();
    expect(refused.code).toBe('SCOPE_UNKNOWN'); expect(refused.message).toContain('nope'); expect(refused.message).toContain('deckent policy scopes');
    // Walk A6 #2: the listing step comes first and fits a solo administrator; asking an administrator is only the company case.
    expect(refused.message).toMatch(/^Scope nope is not registered to your company\. List the scopes you can use: deckent policy scopes .*; in a company installation, an administrator registers new scopes\.$/u);
  });
  it('states every empty view in a sentence and points at the observation sources config', async () => {
    for (const locale of ['en', 'tr'] as const) {
      const text = surface.renderMonitorText(emptySnapshot, { locale, width: 100, ascii: false });
      for (const key of ['monitor.empty.approvals', 'monitor.empty.pools', 'monitor.empty.workers', 'monitor.empty.runs', 'monitor.empty.otherInstalls',
        'monitor.summary.noOpenRuns', 'monitor.summary.noWorkers'] as const) expect(text, key).toContain(t(key, {}, locale));
      await expect(`${text}\n`).toMatchFileSnapshot(`../../fixtures/monitor/text-empty-${locale}.txt`);
    }
    expect(surface.renderMonitorText(emptySnapshot, { locale: 'tr', width: 100, ascii: false })).toContain('Bekleyen onay yok');
  });
  it('cuts long ids and paths at every width instead of wrapping or overflowing', async () => {
    for (const width of [40, 60, 79, 80, 120, 200]) {
      const text = surface.renderMonitorText(longIdSnapshot, { locale: 'en', width, ascii: width < 60 });
      expect(widest(text), String(width)).toBeLessThanOrEqual(width);
    }
    await expect(`${surface.renderMonitorText(longIdSnapshot, { locale: 'en', width: 60, ascii: false })}\n`).toMatchFileSnapshot('../../fixtures/monitor/text-long-en-60.txt');
  });
  it('narrows to one install or one scope without changing the snapshot shape', () => {
    const one = surface.filterSnapshot(fullSnapshot, { install: 'dogfood' });
    expect(one.installs.map(install => install.id)).toEqual(['dogfood']);
    const scoped = surface.filterSnapshot(fullSnapshot, { scope: 'scope-dog' });
    expect(scoped.installs.flatMap(install => install.runs.map(run => run.runId))).toEqual(['run-dog-1']);
    expect(scoped.installs.flatMap(install => install.approvals.map(approval => approval.approvalId))).toEqual(['appr-dog']);
    expect(surface.filterSnapshot(fullSnapshot, {})).toBe(fullSnapshot);
  });
});

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'dn-monitor-cli-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true }); await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'd') } }));
  return root;
}
async function cli(argv: string[], handlers: Record<string, unknown>, root: string, env: Record<string, string> = {}) {
  const out: string[] = [], err: string[] = [];
  const code = await main(argv, { root, env: { HOME: join(root, 'h'), USERPROFILE: join(root, 'h'), ...env }, initialize() {},
    stdout: { write(value: string) { out.push(value); } }, stderr: { write(value: string) { err.push(value); } }, ...handlers } as never);
  return { code, out: out.join(''), err: err.join('') };
}

describe('deckent monitor command', () => {
  it('--json prints the handler snapshot byte for byte; --once and a pipe print the text snapshot', async () => {
    const root = await project(); let calls = 0;
    const languages: (string | undefined)[] = [];
    const handlers = { async inspectMonitor(at: string, options: { env?: Readonly<Record<string, string | undefined>> }) { calls++; languages.push(options.env?.['DECKENT_LANGUAGE']); expect(at).toBe(root); return fullSnapshot; } };
    const json = await cli(['monitor', '--json'], handlers, root);
    expect(json.code).toBe(0); expect(json.out).toBe(`${JSON.stringify(fullSnapshot)}\n`);
    const narrowed = await cli(['monitor', '--json', '--install', 'dogfood'], handlers, root);
    expect(JSON.parse(narrowed.out).installs.map((install: { id: string }) => install.id)).toEqual(['dogfood']);
    const once = await cli(['monitor', '--once', '--lang', 'tr'], handlers, root);
    expect(once.code).toBe(0); expect(once.out).toBe(`${surface.renderMonitorText(fullSnapshot, { locale: 'tr', width: 120, ascii: false })}\n`);
    const piped = await cli(['monitor', '--lang', 'en'], handlers, root, { COLUMNS: '90' });
    expect(piped.out).toBe(`${surface.renderMonitorText(fullSnapshot, { locale: 'en', width: 90, ascii: false })}\n`);
    expect(calls).toBe(4); expect(languages.slice(-2)).toEqual(['tr', 'en']);
  });
  it('fails typed (MONITOR_UNAVAILABLE, en/tr) without a monitor handler and rejects unknown flags as usage', async () => {
    const root = await project();
    const english = await cli(['monitor', '--once'], {}, root);
    expect(english.code).toBe(1); expect(english.err).toContain(t('error.MONITOR_UNAVAILABLE', {}, 'en'));
    const turkish = await cli(['monitor', '--once', '--lang', 'tr'], {}, root);
    expect(turkish.err).toContain('izleme veri kaynağı bağlı değil');
    expect((await cli(['monitor', '--watch'], { async inspectMonitor() { return fullSnapshot; } }, root)).code).toBe(2);
    expect((await cli(['monitor', '--scope'], { async inspectMonitor() { return fullSnapshot; } }, root)).code).toBe(2);
    expect((await cli(['monitor', 'toString'], { async inspectMonitor() { return fullSnapshot; } }, root)).code).toBe(2);
    expect((await cli(['monitor', '--help', '--once'], {}, root)).code).toBe(2);
    const help = await cli(['monitor', '--help', '--lang', 'tr'], {}, root);
    expect(help.code).toBe(0); expect(help.out).toContain('--once'); expect(help.out).toContain('Yalnız gözlem');
    expect((await cli(['--help'], {}, root)).out).toContain('monitor     Watch installations and work');
  });
});

class Screen extends Writable {
  frame = ''; readonly isTTY = true;
  constructor(readonly columns: number, readonly rows: number) { super(); }
  override _write(chunk: Buffer, _encoding: string, done: () => void) { const text = chunk.toString('utf8'); if (text.trim()) this.frame = text; done(); }
}
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, label: string) { for (let i = 0; i < 300; i++) { if (check()) return; await settle(10); } throw new Error(`timed out: ${label}`); }
function mount(props: { load: (memo?: unknown) => Promise<typeof fullSnapshot>; intervalMs?: number; columns?: number; rows?: number; locale?: 'en' | 'tr'; now?: () => number; loadConfigView?: () => Promise<Awaited<ReturnType<import('#engine/index.js').ConfigApplication['inspect']>>> }) {
  const stdout = new Screen(props.columns ?? 120, props.rows ?? 40);
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const instance = render(createElement(surface.MonitorApp, { load: props.load, intervalMs: props.intervalMs ?? 60_000, locale: props.locale ?? 'en', ascii: false,
    ...(props.loadConfigView ? { loadConfigView: props.loadConfigView } : {}), palette: resolveWorklinePalette('none'), errorText: (error: unknown) => surface.monitorFailureText(error, props.locale ?? 'en'), ...(props.now ? { now: props.now } : {}) }),
  { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false });
  const press = async (key: string) => { stdin.write(key); await settle(); };
  return { stdout, stdin, instance, press };
}
const KEY = { tab: '\t', right: '\u001b[C', left: '\u001b[D', down: '\u001b[B', up: '\u001b[A', enter: '\r', esc: '\u001b' };

describe('fullscreen monitor', () => {
  it('opens on the summary, moves through tabs and rows with the keyboard, shows details and goes back', async () => {
    const view = mount({ load: async () => fullSnapshot });
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      expect(view.stdout.frame).toContain('[1 Summary]'); expect(view.stdout.frame).toContain('Tab/←→ tabs');
      await view.press(KEY.tab);
      expect(view.stdout.frame).toContain('[2 Runs]');
      // Runs are newest first; the selection marker (not colour) shows the selected row under the NO_COLOR palette.
      expect(view.stdout.frame).toMatch(/› │ run-broken\s/);
      await view.press(KEY.down);
      expect(view.stdout.frame).toMatch(/› │ run-broken-quiet/);
      await view.press(KEY.up); await view.press(KEY.enter);
      // "Where did it first fail": the recorded first failing line, the attempt timeline and the last worker events.
      expect(view.stdout.frame).toContain('Run run-broken · scope scope-a · revision 7');
      expect(view.stdout.frame).toContain('first failure: ✗ [unit-budget] src/surfaces/core/cli — 2001 lines > unit budget 2000');
      expect(view.stdout.frame).toMatch(/attempt [0-9a-f]{8} gen 1 · launch launched · 08:55:00Z → 09:05:00Z \(≈ 10 min\) · exit 1 · claude\/model-alpha-2/);
      expect(view.stdout.frame).toContain('09:29:30Z · tool.call · shell npm test -- monitor-surface');
      expect(view.stdout.frame).toContain('Delivery/adoption: no integration, delivery or adoption recorded.');
      expect(view.stdout.frame).toContain('depends on: build');
      await view.press(KEY.esc); await view.press(KEY.down); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('cause: no permission to read the output; the cause cannot be shown');
      await view.press(KEY.esc);
      expect(view.stdout.frame).toMatch(/› │ run-broken-quiet/);
      await view.press('3');
      expect(view.stdout.frame).toContain('[3 Workers]');
      await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('Doing now: editing · src/app.ts — apply patch');
      expect(view.stdout.frame).toContain('requested model-alpha-2');
      await view.press(KEY.esc); await view.press(KEY.down); await view.press(KEY.enter);
      // A finished ledger-only worker: model and first failure come from its Run attempt.
      expect(view.stdout.frame).toContain('Worker run-broken/build');
      expect(view.stdout.frame).toContain('first failure: ✗ [unit-budget]');
      expect(view.stdout.frame).toContain('ledger record only (the worker\'s files are gone)');
      await view.press(KEY.esc); await view.press(KEY.left);
      expect(view.stdout.frame).toContain('[2 Runs]');
      await view.press('?');
      expect(view.stdout.frame).toContain('pause or resume automatic refresh');
      expect(view.stdout.frame).toContain('Legend: mark · colour · meaning');
      expect(view.stdout.frame).toContain('row changed since the last refresh');
      await view.press(KEY.esc);
      expect(view.stdout.frame).not.toContain('pause or resume automatic refresh');
      await view.press('6');
      expect(view.stdout.frame).toContain('remote-lab');
      await view.press('7');
      expect(view.stdout.frame).toContain('[7 Map]');
      expect(view.stdout.frame).toMatch(/│ coding\s+│ coding-default@3 │ docker │/u);
      // The Map is tables now; its last line (memory) is below this 40-row screen and is checked in the text snapshot.
      expect(view.stdout.frame).toContain('Settings layers (a later layer overrides the earlier ones)');
      await view.press('q');
      await view.instance.waitUntilExit();
    } finally { view.instance.unmount(); }
  });
  it('opens and retains only the selected Run detail when scope and Run IDs contain slashes', async () => {
    const seed = fullSnapshot.installs[0]!;
    const run = seed.runs.find(value => value.runId === 'run-broken')!;
    const first = { ...run, scopeId: 's', runId: 'a/b', createdAtMs: OBSERVED_AT - 1 };
    const second = { ...run, scopeId: 's/a', runId: 'b', createdAtMs: OBSERVED_AT - 2 };
    const install = { ...seed, scopeIds: ['s', 's/a'], workers: [], approvals: [] };
    let runs = [first, second];
    const view = mount({ load: async () => ({ ...fullSnapshot, sourcesRead: [install.id], installs: [{ ...install, runs }] }) });
    const firstDetail = 'Run a/b · scope s ·';
    const secondDetail = 'Run b · scope s/a ·';
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      await view.press('2');
      expect(view.stdout.frame).toMatch(/› │ a\/b\s/);
      expect(view.stdout.frame).toMatch(/│ b\s/);
      await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(firstDetail);
      expect(view.stdout.frame).not.toContain(secondDetail);
      await view.press(KEY.esc); await view.press(KEY.down);
      expect(view.stdout.frame).toMatch(/› │ b\s/);
      await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(secondDetail);
      expect(view.stdout.frame).not.toContain(firstDetail);

      await view.press(KEY.esc);
      runs = [{ ...first, runId: 'newer', createdAtMs: OBSERVED_AT }, first, second];
      await view.press('r');
      await until(() => view.stdout.frame.includes('newer'), 'new Run above the selection');
      expect(view.stdout.frame).toMatch(/› │ b\s/);
      await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(secondDetail);

      runs = [first];
      await view.press('r');
      const detailGone = t('monitor.live.detailGone', {}, 'en');
      await until(() => view.stdout.frame.includes(detailGone), 'selected Run removed');
      expect(view.stdout.frame).not.toContain(firstDetail);
      expect(view.stdout.frame).not.toContain(secondDetail);

      const third = { ...first, runId: 'third', createdAtMs: OBSERVED_AT - 3 };
      const thirdDetail = 'Run third · scope s ·';
      await view.press(KEY.esc);
      runs = [first, second, third];
      await view.press('r');
      await until(() => view.stdout.frame.includes('third'), 'three Runs in the list');
      await view.press('\u001b[H'); await view.press(KEY.down);
      expect(view.stdout.frame).toMatch(/›[ +*]│ b\s/);
      await view.press('/');
      expect(view.stdout.frame).toMatch(/›[ +*]│ b\s/);
      await view.press(KEY.enter);
      expect.soft(view.stdout.frame).toMatch(/›[ +*]│ b\s/);
      runs = [first, third];
      await view.press('r');
      await until(() => !/│ b\s/.test(view.stdout.frame), 'selected middle Run leaves the list');
      await view.press(KEY.enter);
      expect.soft(view.stdout.frame).not.toContain(firstDetail);
      expect(view.stdout.frame).not.toContain(thirdDetail);
      expect(view.stdout.frame).toContain(detailGone);
      await view.press('\u001b[F'); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(thirdDetail);
      expect(view.stdout.frame).not.toContain(firstDetail);

      await view.press(KEY.esc);
      runs = [first, second, third];
      await view.press('r');
      await until(() => /│ b\s/.test(view.stdout.frame), 'middle Run returns');
      await view.press('\u001b[H'); await view.press(KEY.down);
      await view.press('/'); await view.press('!r:third'); await view.press(KEY.enter);
      expect(view.stdout.frame).toMatch(/›[ +*]│ b\s/);
      await view.press(KEY.esc);
      await view.press('/'); await view.press('r:third'); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(detailGone);
      await view.press(KEY.esc);
      expect(view.stdout.frame).toMatch(/│ b\s/);
      await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(detailGone);
      expect(view.stdout.frame).not.toContain(firstDetail);
      expect(view.stdout.frame).not.toContain(secondDetail);
      expect(view.stdout.frame).not.toContain(thirdDetail);
      await view.press(KEY.down); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(firstDetail);
    } finally { view.instance.unmount(); }
  });
});

describe('fullscreen monitor refresh and layout', () => {
  it('refreshes in place every interval, single-flight; r refreshes now; p pauses; a failure keeps the last snapshot with a warning', async () => {
    const builds = vi.mocked(surface.buildMonitorView); builds.mockClear();
    let calls = 0, fail = false, release: (() => void) | null = null;
    const view = mount({ intervalMs: 40, load: async () => {
      calls++;
      if (fail) throw Object.assign(new Error('socket path /secret/x'), { code: 'INVENTORY_UNAVAILABLE' });
      if (calls === 3) await new Promise<void>(resolve => { release = resolve; });
      return { ...fullSnapshot, observedAt: OBSERVED_AT + calls * 1000 };
    } });
    try {
      await until(() => calls >= 3, 'automatic refreshes');
      // The third read hangs: neither the timer nor `r` may start a fourth read meanwhile.
      await view.press('r'); await view.press('r'); await settle(120);
      expect(calls).toBe(3); expect(builds).toHaveBeenCalledTimes(2);
      release!(); await until(() => view.stdout.frame.includes('2026-10-02 09:30:03Z'), 'third snapshot');
      await view.press('p');
      expect(view.stdout.frame).toContain('Paused: press p to resume');
      const paused = calls; await settle(150);
      expect(calls).toBe(paused); expect(builds).toHaveBeenCalledTimes(paused);
      fail = true; await view.press('r');
      await until(() => view.stdout.frame.includes('refresh failed'), 'failure warning');
      expect(view.stdout.frame).toContain(t('error.INVENTORY_UNAVAILABLE', {}, 'en'));
      expect(view.stdout.frame).not.toContain('/secret/x');
      expect(view.stdout.frame).toContain('Stuck or waiting');
      fail = false; await view.press('p');
      await until(() => !view.stdout.frame.includes('refresh failed'), 'recovered');
    } finally { view.instance.unmount(); builds.mockClear(); }
  });
  it('never overflows a narrow terminal and keeps a stable height', async () => {
    for (const columns of [60, 79]) {
      const view = mount({ load: async () => longIdSnapshot, columns, rows: 20 });
      try {
        await until(() => view.stdout.frame.includes('Stuck'), 'summary');
        for (const key of ['', KEY.tab, KEY.tab, KEY.tab, KEY.tab, KEY.tab, KEY.tab, '?']) {
          if (key) await view.press(key);
          const lines = view.stdout.frame.replace(/\n$/, '').split('\n');
          expect(widest(view.stdout.frame), `${columns} ${JSON.stringify(key)}`).toBeLessThanOrEqual(columns);
          // rows - 1 lines, always: a frame that fills every row makes some terminals (Windows console) clear and redraw each refresh.
          expect(lines.length).toBe(19);
        }
      } finally { view.instance.unmount(); }
    }
  });
  it('renders one deterministic frame for a snapshot (frame dump)', async () => {
    const frame = renderToString(createElement(surface.MonitorApp, { load: async () => fullSnapshot, initial: fullSnapshot, intervalMs: 2000, locale: 'tr', ascii: false,
      palette: resolveWorklinePalette('none'), errorText: () => 'x', size: { columns: 120, rows: 40 } }), { columns: 120 });
    expect(widest(frame)).toBeLessThanOrEqual(120);
    await expect(`${frame}\n`).toMatchFileSnapshot('../../fixtures/monitor/frame-full-tr-120.txt');
  });
});

it('keeps open Map model detail through earlier row removal and insertion, and shows when the model leaves', async () => {
  const install = fullSnapshot.installs[0]!, map = install.map!;
  const front = map.models[0]!, after = map.models[2]!;
  const selected = { ...map.models[1]!, scopeId: 'scope-a', billing: 'subscription' as const,
    reference: { providerId: 'subscription', providerVersion: 1, modelId: 'model-alpha-1', modelVersion: 2 } };
  const inserted = { ...front, modelId: 'new-model' };
  const reason = t('model.invocable.subscription', {}, 'en');
  let models = [front, selected, after], observedAt = OBSERVED_AT;
  const view = mount({ load: async () => ({ ...fullSnapshot, observedAt, sourcesRead: [install.id], installs: [{ ...install, map: { ...map, models } }] }) });
  const refresh = async (next: typeof models, time: string) => {
    models = next;
    observedAt += 1000;
    await view.press('r');
    await until(() => view.stdout.frame.includes(`snapshot 2026-10-02 ${time}Z`), `refreshed Map at ${time}`);
  };
  try {
    await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
    await view.press('7');
    for (let index = 0; index < map.config.length + map.registry.kinds.length + 1; index++) await view.press(KEY.down);
    await view.press(KEY.enter);
    expect(view.stdout.frame).toContain(selected.modelId);
    expect(view.stdout.frame).toContain(reason);

    await refresh([selected, after], '09:30:01');
    expect(view.stdout.frame).toContain(selected.modelId);
    expect(view.stdout.frame).toContain(reason);
    expect(view.stdout.frame).not.toContain(after.modelId);

    await refresh([inserted, selected, after], '09:30:02');
    expect(view.stdout.frame).toContain(selected.modelId);
    expect(view.stdout.frame).toContain(reason);
    expect(view.stdout.frame).not.toContain(inserted.modelId);

    await refresh([inserted, after], '09:30:03');
    expect(view.stdout.frame).toContain(t('monitor.live.detailGone', {}, 'en'));
    expect(view.stdout.frame).not.toContain(after.modelId);
    expect(view.stdout.frame).not.toContain(reason);
  } finally { view.instance.unmount(); }
});

describe('monitor v1.1: first failure, timeline, map, diagnostics, order', () => {
  it('words every data-lane diagnostic, keeps unknown codes visible and treats info: as a note', () => {
    const codes = ['service-unavailable:LOCAL_RUNTIME_DENIED', 'ledger-unavailable:LEDGER_LOCKED', 'ledger-version-older:43', 'scopes-denied:2', 'scopes-unavailable:1', 'scopes-unavailable:2:LEDGER_LOCKED', 'scope-unavailable:s1',
      'scope-unavailable:s1:LEDGER_LOCKED', 'workers-unavailable:s1', 'workers-denied:s1', 'workers-not-sampled:s1', 'workers-truncated:s1', 'workers-finished-capped:5',
      'runs-truncated:900', 'run-corrupt:s1/r1', 'approvals-truncated', 'approval-corrupt:s1/a1', 'pool-occupancy-corrupt:p1', 'pool-corrupt:p1', 'ledger-only',
      'scope-refused:POLICY_DENIED:s1', 'scope-failed:LEDGER_LOCKED:s1', 'scope-failed::s1', 'scope-diagnostics-unavailable:POLICY_UNAVAILABLE'];
    for (const locale of ['en', 'tr'] as const) for (const code of codes) {
      const described = surface.describeDiagnostic(code, locale);
      expect(described.note, code).toBe(false); expect(described.text, code).not.toBe(code); expect(described.text, code).not.toContain('{');
    }
    // MON-SCOPE-NAMES (J2): a failed scope check is a count with its reason; an older reader's named code loses the name.
    expect(surface.describeDiagnostic('scopes-unavailable:2:LEDGER_LOCKED', 'tr').text).toBe('2 kapsam okunamadı (LEDGER_LOCKED); adları gösterilmez');
    expect(surface.describeDiagnostic('scope-unavailable:s1:LEDGER_LOCKED', 'tr').text).toBe('1 kapsam okunamadı (LEDGER_LOCKED); adları gösterilmez');
    expect(surface.describeDiagnostic('scope-unavailable:s1', 'en').text).toBe('1 scope(s) could not be read; their names are not shown');
    expect(surface.describeDiagnostic('info:workers-finished-capped:5', 'tr')).toEqual({ code: 'workers-finished-capped', note: true,
      text: "biten işçilerin yalnız en yenileri gösteriliyor; 5 eskisi gizli" });
    expect(surface.describeDiagnostic('brand-new-code:x', 'en')).toEqual({ code: 'brand-new-code', note: false, text: 'brand-new-code:x' });
  });
  it('shows the Map tab in tables (layers, kinds, models with next steps, grouped permissions, honest memory) and says when no map was read', () => {
    // Wide enough that the shared model words (with their next step) stay on one line for the containment checks below.
    const tr = surface.renderMonitorText(fullSnapshot, { locale: 'tr', width: 240, ascii: false });
    expect(tr).toContain('Ayar katmanları (sonraki katman öncekileri ezer)');
    expect(tr).toMatch(/│ 3 │ proje\s+│ \/srv\/owner\/projects\/deckent-next\/\.deckent\/config\.json │ layout, terminal, inspection\s+│/u);
    expect(tr).toMatch(/│ coding\s+│ coding-default@3 │ docker\s+│/u);
    expect(tr).toContain('○ legacy-shell@1 (host) — hiçbir görev türü kullanmıyor');
    const unavailable = `${t('model.invocable.unavailable', { code: 'MODEL_INVOCATION_UNAVAILABLE' }, 'tr')} ${t('model.invocable.unavailableNext', {}, 'tr')}`;
    expect(tr).toMatch(/│ ! çağrılamaz\s+│ model-alpha-2\s+│ subscription\s+│/u); expect(tr).toMatch(/│ ! çağrılamaz\s+│ model-alpha-1\s+│ subscription\s+│/u);
    // One next step for the three models that share it (not three repeats).
    expect(tr).toContain(`→ 3 model: ${unavailable}`); expect(tr.split(unavailable).length - 1).toBe(1);
    // A subscription channel (no invocation profile, no readiness reading) says plainly that the provider offers no readiness check.
    const subscribed = { ...fullSnapshot, installs: fullSnapshot.installs.map((install, index) => index === 0 && 'map' in install && install.map
      ? { ...install, map: { ...install.map, models: [{ channelId: 'codex-cli-subscription', modelId: 'gpt-6.1-sol', active: false, vendorId: 'openai', billing: 'subscription' }] } }
      : install) } as typeof fullSnapshot;
    for (const locale of ['en', 'tr'] as const) {
      const text = surface.renderMonitorText(subscribed, { locale, width: 200, ascii: false });
      expect(text).toMatch(/│ ○ [^│]+│ gpt-6\.1-sol\s+│ codex-cli-subscription │ —\s+│ openai · subscription │/u);
      expect(text).toContain(`→ ${t('monitor.map.reason', { count: 1, reason: t('model.invocable.subscription', {}, locale) }, locale)}`);
    }
    expect(tr).toContain('İzinler: 12 kural · 2 görev ayrılığı kuralı');
    expect(tr).toMatch(/│ Çalıştırma\s+│ 5\s+│ operation 5\s+│/u); expect(tr).toMatch(/│ Yönetim\s+│ 3\s+│ secret 3\s+│/u); expect(tr).toMatch(/│ Diğer\s+│ 4\s+│ effect 4\s+│/u);
    expect(tr).toContain('İzin kipleri: owner@local: standart, ci@local: full-auto');
    expect(tr).toContain('○ Bellek: yok — MEMORY kartı bekleniyor');
    expect(tr).toContain('Bu kurulum için harita okunmadı.');
    expect(tr).not.toMatch(/[{}]"/);
  });
  it('uses the shared availability for model marks and counts, preserves exact versions, and refuses legacy active flags', () => {
    const install = fullSnapshot.installs[0]!;
    const models = [{ channelId: 'provider', modelId: 'ready', active: false, scopeId: 'scope',
      reference: { providerId: 'provider', providerVersion: 2, modelId: 'ready', modelVersion: 3 }, availability: { invocable: true as const, reason: null } },
      { channelId: 'provider', modelId: 'stale', active: true, availability: { invocable: false as const, reason: { kind: 'stale-activation' as const, code: 'MODEL_INVOCATION_ACTIVATION_CONFLICT' } } },
      { channelId: 'provider', modelId: 'legacy', active: true }];
    const text = surface.renderMonitorText({ ...fullSnapshot, installs: [{ ...install, map: { ...install.map!, models } }] }, { locale: 'en', width: 200, ascii: false });
    expect(text).toMatch(/│ ✓ invocable\s+│ ready@3\s+│ provider@2\s+│ scope\s+│/u);
    // A legacy `active` flag never makes a model invocable: only the shared availability does.
    expect(text).toMatch(/│ ! not invocable\s+│ stale\s+│/u); expect(text).toMatch(/│ ! not invocable\s+│ legacy\s+│/u);
    expect(text).toContain(`→ 1 model(s): ${t('model.invocable.stale', {}, 'en')}`);
    expect(text).toContain(t('monitor.map.models', { count: 3, active: 1 }, 'en'));
    // BeUser r-rest 5: an install with no problem but no catalog model never reads "no problems"; it names the next step.
    const quiet = { ...install, diagnostics: [], runs: [], workers: [], approvals: [], pools: [] };
    for (const [list, said] of [[[], 'monitor.install.noModel'], [models, 'monitor.install.noProblems']] as const) {
      const shown = surface.renderMonitorText({ ...fullSnapshot, installs: [{ ...quiet, map: { ...install.map!, models: list } }] }, { locale: 'tr', width: 200, ascii: false });
      expect(shown).toContain(t(said, {}, 'tr'));
    }
  });
  it('lists Runs newest first with a duration column, unknown admission last; workers newest first with the attempt model', () => {
    const text = surface.renderMonitorText(fullSnapshot, { locale: 'en', width: 200, ascii: false });
    const runs = text.slice(text.indexOf('── Runs'), text.indexOf('── Workers'));
    const order = ['run-broken ', 'run-broken-quiet', 'run-dog-1', 'run-not-admitted', 'run-stopped', 'run-unknown'].map(name => runs.indexOf(name));
    expect(order.every(index => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(runs).toMatch(/run-broken[\s│]+Stopped[\s│]+—[\s│]+—[\s│]+≈ 15 min[\s│]+0\/2 accepted[\s│]+—[\s│]/);
    // No proven end → unknown, never last-activity arithmetic (owner: the "1 s" for 8-minute Runs on N1).
    expect(runs).toMatch(/run-broken-quiet[\s│]+Stopped[\s│]+—[\s│]+—[\s│]+unknown[\s│]/);
    expect(runs).toMatch(/run-done[\s│]+Delivered[\s│]+—[\s│]+—[\s│]+1 h 10 min[\s│]+2\/2 accepted[\s│]+adopted[\s│]/);
    expect(runs).toMatch(/run-stopped[\s│]+Stopped[\s│]+—[\s│]+—[\s│]+unknown[\s│]+0\/2 accepted[\s│]+rolled back[\s│]/);
    expect(runs).toMatch(/run-not-admitted[\s│]+On hold \(system\)[\s│]+not admitted yet[\s│]+1 h 33 min[\s│]+running[\s│]/);
    const workers = text.slice(text.indexOf('── Workers'), text.indexOf('── Approvals'));
    expect(workers).toMatch(/run-broken\/build .*exit 1 .*claude\/model-alpha-2/);
  });
});

describe('monitor finish/delivery/attempt diagnostics', () => {
  it('shows delivery in the Run detail, attempt diagnostics as problems and hidden approval summaries honestly (en/tr)', () => {
    const en = surface.renderMonitorText(fullSnapshot, { locale: 'en', width: 200, ascii: false });
    expect(en).toContain('operation: you may not see the summary'); expect(en).toContain('approvals of scope scope-dog are hidden: you may not see them');
    const tr = surface.renderMonitorText(fullSnapshot, { locale: 'tr', width: 200, ascii: false });
    expect(tr).toContain('operation: özet görme izniniz yok'); expect(tr).toContain('scope-dog kapsamının onayları gizli: görme izniniz yok');
    expect(surface.describeDiagnostic('output-denied', 'tr').text).toBe('denemenin çıktısı okunmadı: okuma izni yok');
    expect(surface.describeDiagnostic('refusal-audit-loss', 'en')).toMatchObject({ note: false, text: 'a tool refusal could not be recorded in the audit log' });
    expect(surface.describeDiagnostic('refusal-audit-loss', 'tr')).toMatchObject({ note: false, text: 'bir araç reddi denetim günlüğüne kaydedilemedi' });
    expect(surface.describeDiagnostic('attempt-files-unavailable:scope-a/run-x/build:EACCES', 'en').text).toBe('the files of attempt scope-a/run-x/build could not be read (EACCES)');
    expect(surface.describeDiagnostic('ledger-version-unsupported:99', 'en').text).toBe('the ledger is version 99, which this build cannot read');
  });
  it('Run detail: delivery state + commit, "no delivery recorded", unknown end, ≈ host-observed end, output-denied', async () => {
    const snapshot = structuredClone(fullSnapshot);
    const broken = snapshot.installs.flatMap(install => install.runs).find(run => run.runId === 'run-broken')!;
    Object.assign(broken.tasks[0]!.lastAttempt!, { diagnostics: ['refusal-audit-loss'] });
    const view = mount({ load: async () => snapshot });
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      await view.press('2'); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('Run run-broken'); expect(view.stdout.frame).toContain('duration ≈ 15 min');
      expect(view.stdout.frame).toContain('Delivery/adoption: no integration, delivery or adoption recorded.');
      expect(view.stdout.frame).toContain('08:55:00Z → 09:05:00Z (≈ 10 min) · exit 1');
      expect(view.stdout.frame).toContain('! a tool refusal could not be recorded in the audit log');
      await view.press(KEY.esc); await view.press(KEY.down); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('Run run-broken-quiet'); expect(view.stdout.frame).toContain('duration unknown');
      expect(view.stdout.frame).toContain("! the attempt's output was not read: no permission to read it");
      expect(view.stdout.frame).not.toContain('a tool refusal could not be recorded in the audit log');
      await view.press(KEY.esc);
      for (let i = 0; i < 10 && !/› │ run-done/.test(view.stdout.frame); i++) await view.press(KEY.down);
      await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('Delivery/adoption: adopted · commit 1a2b3c4d5e6f708192a3b4c5d6e7f80912a3b4c5');
    } finally { view.instance.unmount(); }
  });
});

describe('fullscreen controls: filter, sort, group, change marks, snapshot age', () => {
  it('filters with text, prefixes and !, shows the filter in the header and clears it with Esc', async () => {
    const run = (name: string, state: string) => ({ key: name, cells: [{ text: name }], detail: () => [], facets: { state, install: 'current', kind: 'coding', run: name } });
    expect(surface.rowMatches(run('run-a', 'failed'), 's:failed')).toBe(true);
    expect(surface.rowMatches(run('run-a', 'failed'), '!s:failed')).toBe(false);
    expect(surface.rowMatches(run('run-a', 'failed'), 'i:dog')).toBe(false);
    expect(surface.rowMatches(run('run-a', 'failed'), 'run-a t:coding')).toBe(true);
    const view = mount({ load: async () => fullSnapshot });
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      await view.press(KEY.tab); await view.press('/'); await view.press('s:failed');
      expect(view.stdout.frame).toContain('/s:failed');
      await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('filter: s:failed');
      expect(view.stdout.frame).toContain('run-broken-quiet'); expect(view.stdout.frame).not.toContain('run-none');
      await view.press('/'); await view.press('\u007f'.repeat(8)); await view.press('!i:current'); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('run-dog-1'); expect(view.stdout.frame).not.toContain('run-none');
      await view.press('/'); await view.press('\u007f'.repeat(10)); await view.press('zzz'); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain('No row matches the filter.');
      await view.press(KEY.esc);
      expect(view.stdout.frame).not.toContain('filter: '); expect(view.stdout.frame).toContain('run-none');
    } finally { view.instance.unmount(); }
  });
  it('sorts with s (age, state, name) and S (reverse), marks the column, and groups with g', async () => {
    const view = mount({ load: async () => fullSnapshot });
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      await view.press(KEY.tab); await view.press('s');
      expect(view.stdout.frame).toContain('Duration ▼'); expect(view.stdout.frame).toContain('sorted by age (newest first)');
      await view.press('s');
      expect(view.stdout.frame).toContain('State ▼'); expect(view.stdout.frame).toMatch(/› │ run-[a-z-]+[\s│]+On hold \(system\)/);
      await view.press('s');
      expect(view.stdout.frame).toContain('Run ▼'); expect(view.stdout.frame).toMatch(/› │ run-blocked-approval/);
      await view.press('S');
      expect(view.stdout.frame).toContain('Run ▲'); expect(view.stdout.frame).toMatch(/› │ run-worker-stale-heartbeat/);
      await view.press('s');
      expect(view.stdout.frame).not.toMatch(/[▲▼]/);
      await view.press('g');
      expect(view.stdout.frame).toContain('grouped by install'); expect(view.stdout.frame).toMatch(/├─ current ─/u); expect(view.stdout.frame).toMatch(/├─ dogfood ─/u);
      await view.press('g');
      expect(view.stdout.frame).toContain('grouped by state'); expect(view.stdout.frame).toMatch(/├─ Stopped ─/u);
      await view.press('g');
      expect(view.stdout.frame).not.toContain('grouped by');
    } finally { view.instance.unmount(); }
  });
  it('marks new (+) and changed (*) rows for exactly one refresh, never on the first snapshot', async () => {
    const changed = { ...fullSnapshot, installs: fullSnapshot.installs.map(install => install.id !== 'current' ? install : { ...install, runs: [
      ...install.runs.map(run => run.runId !== 'run-none' ? run : { ...run, state: 'blocked' as const, blocker: { code: 'unknown' as const, taskId: 'build', sinceMs: null, detail: null } }),
      { ...install.runs.find(run => run.runId === 'run-stopped')!, runId: 'run-new', createdAtMs: OBSERVED_AT - 20 * 3_600_000 }] }) };
    let calls = 0;
    const view = mount({ intervalMs: 60, load: async () => (++calls === 1 ? fullSnapshot : changed) });
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      await view.press(KEY.tab);
      expect(view.stdout.frame).not.toMatch(/^[+*] │ run-/m);
      await until(() => calls >= 2 && /^\+ │ run-new/m.test(view.stdout.frame), 'new row mark');
      expect(view.stdout.frame).toMatch(/^\* │ run-none/m);
      await until(() => calls >= 3 && !/^[+*] │ run-/m.test(view.stdout.frame), 'marks gone after one refresh');
    } finally { view.instance.unmount(); }
  });
  it('shows the snapshot age: neutral when fresh, ! after two intervals, ✗ after five; a failed read names the last read time', async () => {
    let clock = OBSERVED_AT, calls = 0;
    const view = mount({ intervalMs: 40, now: () => clock, load: async () => { if (++calls > 1) throw Object.assign(new Error('x'), { code: 'INVENTORY_UNAVAILABLE' }); return fullSnapshot; } });
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      expect(view.stdout.frame).not.toMatch(/snapshot \S+ s old/);
      clock += 100; await until(() => view.stdout.frame.includes('! snapshot 0 s old'), 'yellow age');
      await until(() => view.stdout.frame.includes('refresh failed,'), 'failed read');
      expect(view.stdout.frame).toContain('Stale snapshot (last read 09:30:00Z)');
      clock += 200; await until(() => view.stdout.frame.includes('✗ snapshot 0 s old'), 'red age');
    } finally { view.instance.unmount(); }
  });
});

describe('untrusted text never reaches the terminal with control sequences (Fable REVISE #1)', () => {
  const NASTY = 'A\u001b]52;c;aGVsbG8=\u0007B\u001b]8;;http://evil\u001b\\link\u001b]8;;\u001b\\C\u0007D\u001bcE\u009b31mF\u007fG\u0085H\u0000I';
  const CLEAN = 'ABlinkCDE31mFGHI';
  // Matching control characters is the point of this check.
  // eslint-disable-next-line no-control-regex
  const BAD = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u;
  // Every untrusted field at once: first failure, events, activity, approval summary, diagnostics detail, another install's path, workspace.
  const hostile: typeof fullSnapshot = { ...fullSnapshot, installs: fullSnapshot.installs.map(install => install.id === 'dogfood'
    ? { ...install, path: `/srv/${NASTY}`, diagnostics: [...install.diagnostics, `scope-unavailable:${NASTY}:CODE`, `scopes-unavailable:1:${NASTY}`,
      `scope-refused:CODE:${NASTY}`, `scope-failed:${NASTY}:${NASTY}`] }
    : install.id !== 'current' ? install : { ...install,
      runs: install.runs.map(run => run.runId !== 'run-broken' ? run : { ...run, tasks: run.tasks.map(task => !task.lastAttempt ? task : { ...task,
        lastAttempt: { ...task.lastAttempt, firstFailure: `✗ ${NASTY}`, recentEvents: [{ atMs: OBSERVED_AT - 1000, kind: 'message', summary: NASTY }] } }) }),
      workers: install.workers.map((worker, index) => index !== 0 || !worker.files ? worker : { ...worker, workspace: `/w/${NASTY}`,
        files: { ...worker.files, activity: { ...worker.files.activity!, target: NASTY, detail: NASTY } } }),
      approvals: install.approvals.map((approval, index) => index ? approval : { ...approval, summary: NASTY }) }) };
  it('text snapshot (--once and /monitor) carries the visible text without any control', async () => {
    for (const locale of ['en', 'tr'] as const) {
      const text = surface.renderMonitorText(hostile, { locale, width: 240, ascii: false });
      expect(text).not.toMatch(BAD); expect(text).not.toContain('\u001b'); expect(text).not.toContain('\u0007');
      expect(text).toContain(`✗ build: ✗ ${CLEAN}`); expect(text).toContain(`operation: ${CLEAN}`); expect(text).toContain(`/srv/${CLEAN}`);
    }
    const { monitorSlash } = await import('#surfaces/core/monitor/index.js');
    const lines = await monitorSlash('/root', '', { async inspectMonitor() { return hostile; } } as never, { env: {} }, 'en', 200);
    for (const line of lines) expect(line).not.toMatch(BAD);
    expect(lines.join('\n')).toContain(CLEAN);
  });
  it('fullscreen frames (Run detail with first failure and events, worker detail with activity) carry no control', async () => {
    const view = mount({ load: async () => hostile });
    try {
      await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
      expect(view.stdout.frame).not.toMatch(BAD);
      await view.press('2'); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(`first failure: ✗ ${CLEAN}`); expect(view.stdout.frame).not.toMatch(BAD);
      await view.press(KEY.esc); await view.press('3'); await view.press(KEY.enter);
      expect(view.stdout.frame).toContain(`Doing now: editing · ${CLEAN} — ${CLEAN}`); expect(view.stdout.frame).not.toMatch(BAD);
      await view.press(KEY.esc); await view.press('6');
      expect(view.stdout.frame).not.toMatch(BAD);
    } finally { view.instance.unmount(); }
  });
  it('the task transcript view leaves through the same sanitizer', async () => {
    const { renderWorkerTranscript } = await import('#surfaces/core/monitor/index.js');
    const summary = fullSnapshot.installs[0]!.workers[0]!.files!.usage!;
    const text = renderWorkerTranscript({ schemaVersion: 1, identity: { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', layoutRevision: 'l', generation: 1 },
      sealed: { eventCount: 2, sealedAt: 1 }, summary, events: [
        { kind: 'message', atMs: 1000, role: 'assistant', thinking: false, excerpt: NASTY, textBytes: 9 },
        { kind: 'tool.call', atMs: 2000, toolClass: 'edit', target: NASTY, detail: NASTY, toolId: 'x', name: 'Edit' },
        { kind: 'tool.result', atMs: 2100, toolId: 'x', status: 'error', bytes: 0, reason: NASTY }, { kind: 'tool.result', atMs: 2200, toolId: 'y', status: 'error', bytes: 0 }] as never }, 'en');
    expect(text).not.toMatch(BAD); expect(text).toContain(CLEAN);
    // B5 item 2: a failed call shows the CLI's reason (sanitized) or says it gave none.
    expect(text).toContain(`tool error (x): ${CLEAN}`); expect(text).toContain('tool error (y): no reason recorded');
  });
  it('F2-6/7/8: a subscription worker\'s transcript names no price, words tool classes, and shows its report as claims, never JSON', async () => {
    const { renderWorkerTranscript } = await import('#surfaces/core/monitor/index.js');
    const base = fullSnapshot.installs[0]!.workers[0]!.files!.usage!, model = fullSnapshot.installs[0]!.workers[0]!.model!;
    const summary = { ...base, costUsd: 0.068, costBasis: 'list', filesTouched: [], toolCalls: { ...base.toolCalls, network: 2 } };
    const report = { schemaVersion: 1, summary: 'appended a line', changedFiles: ['notlar.txt'], checks: [], openIssues: [] };
    const data = { schemaVersion: 1, identity: { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', layoutRevision: 'l', generation: 1 }, sealed: { eventCount: 2, sealedAt: 1 }, summary,
      finalReport: { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report }, events: [
        { kind: 'tool.call', atMs: 1000, toolClass: 'network', target: null, detail: null, toolId: 'x', name: 'mcp__fixture__probe' },
        { kind: 'message', atMs: 2000, role: 'assistant', thinking: false, excerpt: '{"schemaVersion":1,"summary":"appended', textBytes: 9 }] } as never;
    const tr = renderWorkerTranscript({ ...(data as object), model } as never, 'tr');
    expect(tr).not.toMatch(/\$|maliyet|list\b/u); expect(tr).toContain('ağ 2'); expect(tr).toContain('İşçinin raporuna göre değişen dosyalar (beyan): notlar.txt');
    expect(tr).toContain('getiriyor  mcp__fixture__probe'); expect(tr).toContain('son raporunu yazdı (aşağıda)'); expect(tr).not.toContain('"schemaVersion"');
    expect(tr).toContain('İşçinin beyanı: appended a line');
    // A metered worker (no pinned subscription model) still sees the provider's cost.
    expect(renderWorkerTranscript(data, 'en')).toContain('Provider-reported cost $0.0680 (list)');
  });
});

describe('terminal /monitor', () => {
  it('prints the text snapshot as notice lines in the interactive terminal and is listed in the slash palette', async () => {
    expect(WORKLINE_SLASH_COMMANDS.some(command => command.name === 'monitor' && command.descriptionKey === 'terminal.slash.monitor')).toBe(true);
    const asked: string[] = [];
    const view = mountWorkline({ monitor: async (args: string) => { asked.push(args); return surface.renderMonitorText(fullSnapshot, { locale: 'en', width: 100, ascii: false }).split('\n'); } });
    try {
      // SLASH-WINDOWS (SW-2): the terminal takes no typed `/monitor` argument (the CLI keeps `--scope`, below); without a monitor window loader the
      // bare command shows the text snapshot in a window, never as chat notices.
      await settle(20); view.stdin.write('/monitor\r');
      await untilWorkline(() => view.stdout.frame.includes('Stuck or waiting, oldest first (12)'), 'monitor text in its window');
      expect(asked).toEqual(['']);
      expect(view.stdout.text).toContain('run-blocked-approval');
    } finally { view.instance.unmount(); }
    // BATCH-FIX 2026-10-07 TERMINAL-UNAVAILABLE-I18N: the unwired notice is the catalog text in the session language (the label the
    // production terminal assembles from `terminal.admin.partUnavailable`), never fixed English.
    for (const locale of ['en', 'tr'] as const) for (const command of ['monitor', 'mcp', 'config', 'model', 'usage', 'doctor', 'scope']) {
      const bare = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, commandUnavailable: t('terminal.admin.partUnavailable', {}, locale) } });
      const expected = t('terminal.admin.partUnavailable', { part: command }, locale);
      try {
        await settle(20); bare.stdin.write(`/${command}\r`);
        await untilWorkline(() => bare.stdout.frame.includes(expected), `unwired /${command} notice (${locale})`);
        if (locale === 'tr') { expect(expected).toBe(`${command}: bu terminalde kullanılamıyor.`); expect(bare.stdout.text).not.toContain('not available in this terminal'); }
      } finally { bare.instance.unmount(); }
    }
  });
  it('/monitor through the CLI wiring renders the same text and refuses chat-only flags', async () => {
    const { monitorSlash } = await import('#surfaces/core/monitor/index.js');
    const lines = await monitorSlash('/root', '--install dogfood', { env: { TERM: 'xterm-256color' }, async inspectMonitor() { return fullSnapshot; } } as never, { env: {} }, 'tr', 90);
    expect(lines.join('\n')).toBe(surface.renderMonitorText(fullSnapshot, { locale: 'tr', width: 90, ascii: false, filters: { install: 'dogfood' } }));
    expect(await monitorSlash('/root', '--json', { async inspectMonitor() { return fullSnapshot; } } as never, { env: {} }, 'en', 90)).toEqual([t('monitor.slash.usage', {}, 'en')]);
    await expect(monitorSlash('/root', '', {} as never, { env: {} }, 'en', 90)).rejects.toMatchObject({ code: 'MONITOR_UNAVAILABLE' });
  });
});

it('fullscreen Config tab reads the shared inspect, exposes source/binding/apply and opens details', async () => {
  let reads = 0;
  const config = { schemaVersion: 1 as const, layer: 'project' as const, digest: null, fields: [{ key: 'max_workers', value: 2,
    defaultValue: 'auto', source: 'global' as const, descriptionKey: 'config.field.max_workers', description: 'Worker ceiling', schema: { type: 'integer', minimum: 1 },
    binding: { state: 'bound' as const, consumers: ['src/composition/core/runs'] }, apply: 'restart' as const, redacted: false }] };
  const view = mount({ load: async () => fullSnapshot, loadConfigView: async () => { reads++; return config; }, columns: 80 });
  try {
    await until(() => view.stdout.frame.includes('Stuck or waiting'), 'summary');
    expect(reads).toBe(0); // MON-CPU-FIX: the Config tab is read only while it is shown
    await view.press('8'); await until(() => reads > 0 && view.stdout.frame.includes('max_workers'), 'config inspected on entering the tab');
    expect(view.stdout.frame).toContain('[8 Config]');
    // PB-MON-UX: a human name beside the key, the source in words and when it takes effect (the binding shows only when a setting is not read).
    expect(view.stdout.frame).toContain('Worker ceiling (max_workers)'); expect(view.stdout.frame).toContain('global (user)'); expect(view.stdout.frame).toContain('after restart');
    await view.press(KEY.enter); expect(view.stdout.frame).toContain('Key: max_workers'); expect(view.stdout.frame).toContain('Installation ceiling');
    expect(widest(view.stdout.frame)).toBeLessThanOrEqual(80);
  } finally { view.instance.unmount(); }
});

it('MON-CPU-FIX: one memo per view across heartbeats and a fresh one on `r`; the Config tab is read only while shown, with every heartbeat there', async () => {
  const memos: unknown[] = []; let reads = 0;
  const config = { schemaVersion: 1 as const, layer: 'project' as const, digest: null, fields: [{ key: 'max_workers', value: 2,
    defaultValue: 'auto', source: 'global' as const, descriptionKey: 'config.field.max_workers', description: 'Worker ceiling', schema: {},
    binding: { state: 'bound' as const, consumers: ['src/composition/core/runs'] }, apply: 'restart' as const, redacted: false }] };
  const view = mount({ load: async memo => { memos.push(memo); return fullSnapshot; }, intervalMs: 40, loadConfigView: async () => { reads++; return config; } });
  try {
    await until(() => memos.length >= 3, 'three heartbeats');
    expect(memos[0]).toBeInstanceOf(MonitorSourceMemo); expect(new Set(memos).size).toBe(1);
    expect(reads).toBe(0);
    await view.press('8'); await until(() => reads >= 1 && view.stdout.frame.includes('max_workers'), 'config read on entering the tab');
    const entered = reads; await until(() => reads >= entered + 2, 'config re-read with the heartbeat while shown');
    await view.press('1'); await settle(80); const left = reads; await settle(200);
    expect(reads).toBe(left);
    const before = memos.length; await view.press('r'); await until(() => memos.length > before, 'manual refresh');
    expect(memos.at(-1)).toBeInstanceOf(MonitorSourceMemo); expect(memos.at(-1)).not.toBe(memos[0]);
  } finally { view.instance.unmount(); }
});

for (const locale of ['en', 'tr'] as const) it(`config inspection failure leaves other monitor panels fresh and recovers (${locale})`, async () => {
  let failed = true, observedAt = fullSnapshot.observedAt;
  const config = { schemaVersion: 1 as const, layer: 'project' as const, digest: null, fields: [{ key: 'max_workers', value: 2,
    defaultValue: 'auto', source: 'global' as const, descriptionKey: 'config.field.max_workers', description: 'Worker ceiling', schema: {},
    binding: { state: 'bound' as const, consumers: ['src/composition/core/runs'] }, apply: 'restart' as const, redacted: false }] };
  const view = mount({ locale, load: async () => ({ ...fullSnapshot, observedAt }), loadConfigView: () => {
    if (failed) {
      const error = Object.assign(new Error('Bearer private-transport-token'), { code: 'CONFIG_METADATA_MISSING' });
      if (locale === 'tr') throw error;
      return Promise.reject(error);
    }
    return Promise.resolve(config);
  } });
  try {
    await settle(100);
    expect(view.stdout.frame).toContain(t('monitor.observed', { time: new Date(observedAt).toISOString().slice(0, 19).replace('T', ' ') + 'Z' }, locale));
    expect(view.stdout.frame).not.toContain('Refresh failed');
    await view.press('8');
    await until(() => view.stdout.frame.includes('[CONFIG_METADATA_MISSING]'), 'config failure shown'); // the panel renders on a loaded runner
    expect(view.stdout.frame).toContain(t('config.surface.unavailable', {}, locale));
    expect(view.stdout.frame).not.toContain('private-transport-token');
    failed = false; observedAt += 1000; await view.press('r');
    await until(() => view.stdout.frame.includes('max_workers'), 'config recovered');
    expect(view.stdout.frame).not.toContain('CONFIG_METADATA_MISSING');
    failed = true; observedAt += 1000; await view.press('r');
    expect(view.stdout.frame).toContain('[CONFIG_METADATA_MISSING]');
    expect(view.stdout.frame).not.toContain('max_workers');
    await view.press('1');
    expect(view.stdout.frame).toContain(t('monitor.observed', { time: new Date(observedAt).toISOString().slice(0, 19).replace('T', ' ') + 'Z' }, locale));
  } finally { view.instance.unmount(); }
});

for (const locale of ['en', 'tr'] as const) it(`config help derives its number from the active tabs (${locale})`, () => {
  const customTabs = ['summary', 'config', 'runs'] as const;
  const lines = surface.legendLines(locale, false, customTabs);
  const configHint = lines.map(line => line.map(span => span.text).join('')).find(text => text.includes(locale === 'en' ? 'Settings:' : 'Ayarlar:'));
  expect(configHint).toMatch(locale === 'en' ? /^2\s+Settings:/ : /^2\s+Ayarlar:/);
});

/** The same human detail on a finished worker (run-broken/build exited 1): nothing waits for a person, so `--once` keeps it behind --verbose. */
function finishedHumanSnapshot(snapshot: ReturnType<typeof humanWorkerSnapshot>) {
  const install = snapshot.installs[0]!, human = install.workers[0]!;
  return { ...snapshot, installs: [{ ...install, workers: [{ ...fullSnapshot.installs[0]!.workers[2]!, human: human.human, usage: human.usage, usageEvidence: human.usageEvidence }] }] };
}
function humanWorkerSnapshot() {
  const install = fullSnapshot.installs[0]!, base = install.workers[0]!;
  return { ...fullSnapshot, installs: [{ ...install, workers: [{ ...base, usageEvidence: 'sealed' as const, usage: { ...base.files!.usage!, turns: 7 },
    human: { title: 'Test sonucunu açıkla', titleEvidence: 'task' as const, evaluation: 'rejected' as const,
      transcript: { state: 'sealed' as const, excerpt: [{ kind: 'message', summary: 'Dosyayı okudu; testleri çalıştırdı.' }], truncated: false },
      patch: { state: 'recorded' as const, fileCount: 0, files: [], truncated: false, baseCommit: 'a'.repeat(40) },
      finalReport: { schemaVersion: 1 as const, kind: 'native-worker-report' as const, status: 'reported' as const, report: { schemaVersion: 1 as const,
        summary: 'tests passed', changedFiles: ['claimed-only.ts'], checks: [{ command: 'npm test', outcome: 'passed' as const }], openIssues: [] } },
      startedAtMs: null, endedAtMs: null, endedAtSource: null } }] }] };
}
it.each(['en', 'tr'] as const)('H1: one human detail in text/JSON/Enter: rejection cannot be replaced by tests-passed claim (%s)', async locale => {
  const snapshot = humanWorkerSnapshot();
  const detail = surface.buildMonitorView(snapshot, locale, true).tabs.workers.flatMap(b => b.kind === 'table' ? b.rows : [])[0]!.detail().flat().map(x => x.text).join('\n');
  expect(detail).toContain('Test sonucunu açıkla');
  expect(detail).toContain(locale === 'tr' ? 'Boş yama' : 'Empty patch');
  expect(detail).toContain(locale === 'tr' ? 'İddia' : 'Claim');
  expect(detail).toContain('tests passed');
  expect(detail).toContain(t('monitor.verdict.rejected', {}, locale));
  expect(detail).toContain(locale === 'tr' ? 'zaman kaydı yok' : 'no time record');
  expect(detail).toContain(locale === 'tr' ? 'mühürlü' : 'sealed');
  // PRE-5: `--once` is a summary; a finished worker's detail (report, transcript, brief) is behind --verbose, and the summary says how to get it.
  // A held worker (it waits for a person) keeps its detail in the summary.
  expect(surface.renderMonitorText(snapshot, { locale, width: 80, ascii: true })).toContain('tests passed');
  const finished = finishedHumanSnapshot(snapshot), summary = surface.renderMonitorText(finished, { locale, width: 80, ascii: true });
  expect(summary).not.toContain('tests passed'); expect(summary).toContain('Test sonucunu');
  expect(surface.renderMonitorText(finished, { locale, width: 120, ascii: true })).toContain('deckent monitor --once --verbose');
  expect(surface.renderMonitorText(finished, { locale, width: 80, ascii: true, verbose: true })).toContain('tests passed');
  const view = mount({ load: async () => snapshot, locale, columns: 80, rows: 24 });
  try {
    await until(() => view.stdout.frame.includes(t('monitor.title', {}, locale)), 'monitor loaded');
    await view.press('3'); await until(() => view.stdout.frame.includes('Test sonucunu'), 'worker title in list'); await view.press(KEY.enter);
    expect(view.stdout.frame).toContain('tests passed');
    expect(view.stdout.frame).toContain(locale === 'tr' ? 'Boş yama' : 'Empty patch');
    await view.press(KEY.esc); expect(view.stdout.frame).not.toContain('tests passed');
    expect(JSON.stringify(snapshot)).toEqual(JSON.stringify(humanWorkerSnapshot()));
  } finally { view.instance.unmount(); }
});

it.each([{ columns: 80, rows: 24 }, { columns: 120, rows: 36 }])('H1 no-color real Ink detail frame $columns × $rows, scroll and Esc preserve the snapshot', async ({ columns, rows }) => {
  const snapshot = humanWorkerSnapshot(), before = JSON.stringify(snapshot);
  const view = mount({ load: async () => snapshot, locale: 'tr', columns, rows, now: () => OBSERVED_AT });
  try {
    await until(() => view.stdout.frame.includes(t('monitor.title', {}, 'tr')), 'loaded frame');
    await view.press('3'); await view.press(KEY.enter);
    expect(widest(view.stdout.frame)).toBeLessThanOrEqual(columns); expect(view.stdout.frame).not.toContain('\u001b[');
    await expect(view.stdout.frame).toMatchFileSnapshot(`../../fixtures/monitor/frame-human-tr-${columns}x${rows}.txt`);
    await view.press('\u001b[F'); await view.press('\u001b[6~');
    expect(view.stdout.frame).toContain('taban SHA');
    await view.press(KEY.esc); expect(view.stdout.frame).not.toContain('tests passed');
    expect(JSON.stringify(snapshot)).toBe(before);
  } finally { view.instance.unmount(); }
});
it('H1 missing transcript/title and denied content say what is missing, live usage is labelled; slash/once/json share it', async () => {
  const sample = humanWorkerSnapshot(), base = sample.installs[0]!;
  const worker = { ...base.workers[0]!, usageEvidence: 'live' as const, human: { ...base.workers[0]!.human!, title: null, titleEvidence: 'missing' as const,
    transcript: { state: 'missing' as const, excerpt: [], truncated: false }, finalReport: null } };
  const snapshot = { ...sample, installs: [{ ...base, workers: [worker] }] };
  const text = surface.renderMonitorText(snapshot, { locale: 'tr', width: 80, ascii: true, verbose: true });
  expect(text).not.toContain('başlık yok'); expect(text).toContain('başlık kaydı yok'); expect(text).toContain('Transcript kaydı yok'); expect(text).toContain('canlı işçi bildirimi');
  const root = await project(); const handlers = { async inspectMonitor() { return snapshot; } };
  expect((await cli(['monitor', '--once', '--verbose', '--lang', 'tr'], handlers, root)).out).toContain('canlı işçi bildirimi');
  const finished = finishedHumanSnapshot(snapshot), quiet = { async inspectMonitor() { return finished; } };
  expect((await cli(['monitor', '--once', '--lang', 'tr'], quiet, root)).out).not.toContain('canlı işçi bildirimi');
  expect((await cli(['monitor', '--once', '--verbose', '--lang', 'tr'], quiet, root)).out).toContain('canlı işçi bildirimi');
  expect((await monitorSlash(root, '', { root, ...quiet }, { env: { HOME: join(root, 'h') } }, 'tr', 80)).join('\n')).toContain('/monitor --verbose');
  expect(JSON.parse((await cli(['monitor', '--json'], handlers, root)).out)).toEqual(snapshot);
  expect((await monitorSlash(root, '--verbose', { root, ...handlers }, { env: { HOME: join(root, 'h') } }, 'tr', 80)).join('\n')).toContain('başlık kaydı yok');
  const denied = { ...snapshot, installs: [{ ...base, workers: [{ ...worker, human: { ...worker.human, transcript: { state: 'denied' as const, excerpt: [], truncated: false }, patch: { ...worker.human.patch, state: 'denied' as const, files: [], fileCount: null } } }] }] };
  const deniedText = surface.renderMonitorText(denied, { locale: 'tr', width: 80, ascii: true, verbose: true });
  expect(deniedText).toContain('politika izin vermedi'); expect(deniedText).not.toContain('canlı işçi bildirimi');
  expect(deniedText).not.toContain('tests passed');
  // A failure row reads as this Attempt's not-verified log, in both languages, instead of "no transcript record".
  for (const [locale, text] of [['tr', 'Bu denemenin işçi günlüğü doğrulanamadı.'], ['en', "This Attempt's worker log could not be verified."]] as const) {
    const unverified = { ...snapshot, installs: [{ ...base, workers: [{ ...worker, human: { ...worker.human, transcript: { state: 'unverified' as const, excerpt: [], truncated: false } } }] }] };
    const unverifiedText = surface.renderMonitorText(unverified, { locale, width: 80, ascii: true, verbose: true });
    expect(unverifiedText).toContain(text); expect(unverifiedText).not.toContain(locale === 'tr' ? 'Transcript kaydı yok' : 'No transcript record');
  }
  { // N3-8: a proven zero-file patch says so and attributes the not-run count to the worker report; missing, denied and unavailable patches do not.
    const sample = finishedHumanSnapshot(humanWorkerSnapshot()), install = sample.installs[0]!, worker = install.workers[0]!;
    const base = worker.human!, finalReport = base.finalReport!;
    const report = { ...finalReport, report: { ...finalReport.report, checks: [...finalReport.report.checks, { command: 'npm run lint', outcome: 'not-run' as const }] } };
    const evaluation = { verdict: 'rejected', reason: 'no-change-produced' } as const;
    const human = { ...base, evaluationReason: evaluation.reason, finalReport: report,
      resultBrief: { schemaVersion: 1 as const, attemptId: worker.identity!.attemptId, claimLabel: 'CLAIM' as const, report, evaluation, runDelivery: null, openIssues: [] } };
    const expected = {
      en: ['The worker changed no files (0 recorded).', 'Worker report: 1 check(s) not run.'],
      tr: ['İşçi hiçbir dosyayı değiştirmedi (kayıtlı dosya sayısı: 0).', 'İşçi beyanı: 1 denetim çalıştırılmadı.'],
    };
    for (const locale of ['en', 'tr'] as const) {
      const detailFor = (patch: MonitorWorkerContent['patch']) => surface.buildMonitorView({ ...sample, installs: [{ ...install, workers: [{ ...worker, human: { ...human, patch } }] }] }, locale, true)
        .tabs.workers.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!.detail().map(line => line.map(span => span.text).join('')).join('\n');
      const detail = detailFor(human.patch);
      expect(detail).toContain(t('task.acceptance.noChangeProduced', {}, locale));
      expect(detail).toContain(locale === 'en' ? "Worker's claim" : 'İşçinin beyanı');
      expect(detail).toContain('claimed-only.ts');
      expect(detail).toContain(expected[locale].join('\n'));
      for (const [state, key] of [['missing', 'monitor.human.patchMissing'], ['denied', 'monitor.human.patchDenied'], ['unavailable', 'monitor.human.patchUnavailable']] as const) {
        const detail = detailFor({ state, fileCount: null, files: [], truncated: false, baseCommit: null });
        expect(detail).toContain(t(key, {}, locale));
        expect(detail).toContain(t('task.acceptance.noChangeProduced', {}, locale));
        expect(detail).not.toContain(expected[locale][0]);
        expect(detail).not.toContain(t('monitor.human.emptyPatch', {}, locale));
      }
    }
  }
});

it('H1 token absence stays unknown; an explicit sealed zero remains zero', () => {
  const sample = humanWorkerSnapshot(), install = sample.installs[0]!, base = install.workers[0]!;
  for (const recorded of [false, true]) {
    const events: WorkerEvent[] = recorded ? [{ schemaVersion: 1, sequence: 1, atMs: 1, kind: 'usage', tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: null } }] : [];
    const worker = { ...base, usage: summarizeWorkerEvents(events) };
    const text = surface.renderMonitorText({ ...sample, installs: [{ ...install, workers: [worker] }] }, { locale: 'tr', width: 120, ascii: true, verbose: true });
    expect(text).toContain(recorded ? 'token 0/0' : 'token —/—');
  }
});

it.each([{ locale: 'en' as const, columns: 80, rows: 24 }, { locale: 'tr' as const, columns: 120, rows: 36 }])('H1B Brief meanings survive Enter, detail scrolling and no-color ($locale $columns × $rows)', async ({ locale, columns, rows }) => {
  const sample = humanWorkerSnapshot(), install = sample.installs[0]!, worker = install.workers[0]!;
  const human = { ...worker.human!, taskBrief: { schemaVersion: 1 as const, task: 'Preserve result evidence', scopePaths: ['src/**'], acceptance: 'Checks retain source attribution', criteria: [],
    profile: { id: 'frozen-profile', version: 1 }, model: null, effort: 'high', contextRefs: [] },
    resultBrief: { schemaVersion: 1 as const, attemptId: worker.identity!.attemptId, claimLabel: 'CLAIM' as const, report: { ...worker.human!.finalReport!, report: { ...worker.human!.finalReport!.report, openIssues: ['still pending'] } }, evaluation: { verdict: 'rejected' as const, reason: 'no-change-produced' as const },
      openIssues: ['still pending'], runDelivery: { state: 'adopting' as const, commit: 'b'.repeat(40), targetRef: 'refs/heads/main', commandId: 'landing' } } };
  const snapshot = { ...sample, installs: [{ ...install, workers: [{ ...worker, human }] }] }, before = JSON.stringify(snapshot);
  const detail = surface.buildMonitorView(snapshot, locale, true).tabs.workers.flatMap(b => b.kind === 'table' ? b.rows : [])[0]!.detail().flat().map(span => span.text).join('\n');
  for (const value of ['src/**', 'Checks retain source attribution', 'still pending', 'refs/heads/main', 'frozen-profile', 'high']) expect(detail).toContain(value);
  expect(detail).toContain(locale === 'en' ? "Worker's claim" : 'İşçinin beyanı'); expect(detail).toContain(t('task.acceptance.noChangeProduced', {}, locale));
  const view = mount({ load: async () => snapshot, locale, columns, rows });
  try {
    await until(() => view.stdout.frame.includes(t('monitor.title', {}, locale)), 'loaded Brief frame');
    await view.press('3'); await view.press(KEY.enter);
    expect(view.stdout.frame).toContain('Preserve result evidence'); expect(view.stdout.frame).toContain('src/**');
    let frames = view.stdout.frame;
    for (let n = 0; n < 8; n++) { await view.press('\u001b[6~'); frames += '\n' + view.stdout.frame; }
    expect(frames).toContain(locale === 'en' ? "Worker's claim" : 'İşçinin beyanı'); expect(frames).toContain('still pending');
    expect(widest(view.stdout.frame)).toBeLessThanOrEqual(columns); expect(frames).not.toContain('\u001b[');
    await view.press(KEY.esc); expect(JSON.stringify(snapshot)).toBe(before);
  } finally { view.instance.unmount(); }
});

for (const locale of ['en', 'tr'] as const) for (const columns of [80, 40]) it(`S2 closed held-worker owner survives real Ink tab/group/navigation (${locale}, ${columns})`, async () => {
  const install = fullSnapshot.installs[0]!, observed = install.workers[0]!, run = install.runs.find(value => value.runId === observed.identity!.runId)!;
  for (const [code, who] of [['awaiting-approval', 'you'], ['pool-held', 'operator'], ['unknown', 'system']] as const) {
    const held = { ...run, blocker: { code, taskId: observed.taskId, sinceMs: null, detail: null }, state: 'blocked' as const };
    const snapshot = { ...emptySnapshot, installs: [{ ...install, runs: [held], workers: [observed], approvals: [], pools: [], diagnostics: [] }] };
    const view = mount({ load: async () => snapshot, locale, columns, rows: 24 });
    const label = t('monitor.global.heldBy', { state: t('monitor.global.held', {}, locale), waitingOn: t(`monitor.global.${who}`, {}, locale) }, locale);
    try {
      await until(() => view.stdout.frame.includes(t('monitor.global.held', {}, locale)), 'held snapshot');
      await view.press('3'); expect(view.stdout.frame).toContain(label); expect(widest(view.stdout.frame)).toBeLessThanOrEqual(columns);
      await view.press('g'); await view.press('g'); expect(view.stdout.frame).toContain(label);
      await view.press(KEY.enter); await view.press(KEY.esc); expect(view.stdout.frame).toContain(label);
      expect(view.stdout.frame).not.toContain('\u001b[');
    } finally { view.instance.unmount(); }
  }
});

for (const locale of ['en', 'tr'] as const) for (const columns of [80, 40]) it(`S2 scrolling closed held-owner survives overflow indicator (${locale}, ${columns})`, async () => {
  const install = fullSnapshot.installs[0]!, seedWorker = install.workers[0]!, seedRun = install.runs.find(run => run.runId === seedWorker.identity!.runId)!;
  for (const [code, who, previousCode] of [['awaiting-approval', 'you', 'pool-held'], ['pool-held', 'operator', 'awaiting-approval'], ['unknown', 'system', 'awaiting-approval']] as const) {
    const runs = Array.from({ length: 10 }, (_, i) => {
      const runId = `held-${String(i + 1).padStart(2, '0')}`, attemptId = `attempt-${i + 1}`;
      return { ...seedRun, runId, state: 'blocked' as const, blocker: { code: i === 8 ? code : i === 9 ? 'worker-stale-heartbeat' as const : previousCode,
        taskId: seedWorker.taskId, sinceMs: null, detail: null }, tasks: [{ ...seedRun.tasks[0]!, lastAttempt: { ...seedRun.tasks[0]!.lastAttempt!, attemptId } }] };
    });
    const workers = runs.map(run => ({ ...seedWorker, identity: { ...seedWorker.identity!, runId: run.runId, attemptId: run.tasks[0]!.lastAttempt!.attemptId } }));
    const snapshot = { ...emptySnapshot, installs: [{ ...install, runs, workers, approvals: [], pools: [], diagnostics: [] }] }, before = JSON.stringify(snapshot);
    const view = mount({ load: async () => snapshot, locale, columns, rows: 24 });
    const label = t('monitor.global.heldBy', { state: t('monitor.global.held', {}, locale), waitingOn: t(`monitor.global.${who}`, {}, locale) }, locale);
    const selectedOwner = () => {
      const lines = view.stdout.frame.split('\n'), at = lines.findIndex(line => line.startsWith('› │ held-09/build'));
      expect(at, view.stdout.frame).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1]).toContain(label); // the selected row's own carrier, never a different row/group's label.
      expect(widest(view.stdout.frame)).toBeLessThanOrEqual(columns); expect(lines.length).toBeLessThanOrEqual(24);
      expect(view.stdout.frame).not.toContain('\u001b[');
    };
    try {
      await until(() => view.stdout.frame.includes('held-01'), 'long held snapshot');
      await view.press('3');
      for (let i = 0; i < 8; i++) await view.press(KEY.down);
      selectedOwner();
      await view.press(KEY.enter); await view.press(KEY.esc); selectedOwner();
      await view.press('g'); await view.press('g');
      // Grouping may reorder rows; explicitly navigate back to the same worker identity.
      for (let i = 0; i < 8; i++) await view.press(KEY.up);
      for (let i = 0; i < 10 && !view.stdout.frame.split('\n').some(line => line.startsWith('› │ held-09/build')); i++) await view.press(KEY.down);
      selectedOwner();
      await view.press(KEY.enter); await view.press(KEY.esc); selectedOwner();
      await view.press(KEY.down); await view.press(KEY.up); selectedOwner();
      expect(JSON.stringify(snapshot)).toBe(before);
    } finally { view.instance.unmount(); }
  }
});

it.each(['en', 'tr'] as const)('only actionable approvals appear as waiting, while expiry is bounded history (%s)', locale => {
  const base = fullSnapshot.installs[0]!.approvals[0]!;
  const approvals = [
    { ...base, approvalId: 'fresh', expiresAtMs: OBSERVED_AT + 1, status: 'pending' as const },
    { ...base, approvalId: 'expired', expiresAtMs: OBSERVED_AT - 1, status: 'expired' as const },
    { ...base, approvalId: 'boundary', expiresAtMs: OBSERVED_AT },
    { ...base, approvalId: 'decided', expiresAtMs: OBSERVED_AT + 1, status: 'decided' as const },
    { ...base, approvalId: 'unknown', expiresAtMs: null, status: 'unknown' as const },
  ];
  const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, approvals }] };
  const view = surface.buildMonitorView(snapshot, locale, true);
  const rows = view.tabs.approvals.filter(block => block.kind === 'table').flatMap(block => block.rows);
  expect(rows.map(row => row.detail()[0]?.[0]?.text)).toEqual([
    t('monitor.detail.approval', { id: 'fresh', scope: base.scopeId, kind: base.subjectKind, install: 'current' }, locale),
  ]);
  expect(surface.renderMonitorText(snapshot, { locale, width: 160, ascii: true })).toContain(t('monitor.approval.expiredCount', { count: 2 }, locale));
  expect(snapshot.installs[0]!.approvals).toHaveLength(5);
});

it('a missing approval expiry remains unknown rather than promising an unlimited approval window', () => {
  const base = fullSnapshot.installs[0]!.approvals[0]!;
  const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, approvals: [{ ...base, expiresAtMs: null }] }] };
  for (const locale of ['en', 'tr'] as const) {
    const view = surface.buildMonitorView(snapshot, locale, true), rows = view.tabs.approvals.filter(block => block.kind === 'table').flatMap(block => block.rows);
    expect(rows[0]!.cells[2]!.text).toBe(t('monitor.time.unknown', {}, locale));
    expect(rows[0]!.cells[2]!.text).not.toBe(t('monitor.time.noExpiry', {}, locale));
  }
});

it.each(['en', 'tr'] as const)('shows the frozen task billing axis in monitor detail (%s)', locale => {
  const run = fullSnapshot.installs[0]!.runs[0]!, task = { ...run.tasks[0]!, billingAxis: 'subscription' as const };
  const snapshot = { ...fullSnapshot, installs: [{ ...fullSnapshot.installs[0]!, runs: [{ ...run, tasks: [task] }] }] };
  const view = surface.buildMonitorView(snapshot, locale, true);
  const serialized = view.tabs.runs.flatMap(block => block.kind === 'table' ? block.rows : []).flatMap(row => row.detail().flat()).map(span => span.text).join('\n');
  expect(serialized).toContain(locale === 'tr' ? 'abonelik planı' : 'subscription plan');
});

// GOZ-30: one installation's snapshot (103,565 characters) exceeded what Claude Code keeps inline. The MCP answer is a bounded summary by default;
// every list is reachable through paged sections and `snapshot` still returns the whole v1 value.
it('MCP inspect_monitor answers a bounded summary by default and reaches every list through paged sections', async () => {
  const runs = Array.from({ length: 40 }, (_, index) => ({ ...fullSnapshot.installs[0]!.runs[index % 3]!, runId: `run-many-${index}` }));
  const snapshot = { ...fullSnapshot, installs: [{ ...fullSnapshot.installs[0]!, runs: [...fullSnapshot.installs[0]!.runs, ...runs] }, ...fullSnapshot.installs.slice(1)] };
  const server = createMcpServer({ async inspectRun() { return {}; }, async inspectInventory() { return {}; }, inspectMonitor: async () => snapshot },
    { maxConcurrentCalls: 1, responseMaxBytes: 4_000_000 }, 'en');
  const [ct, st] = InMemoryTransport.createLinkedPair(); await server.connect(st);
  const client = new Client({ name: 'monitor-page-test', version: '1' }); await client.connect(ct);
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: 'inspect_monitor', arguments: { schemaVersion: 1, ...args } });
    expect(result.isError).not.toBe(true);
    return { text: (result.content as { text: string }[])[0]!.text, value: result.structuredContent as Record<string, unknown> & { items: { install: string; item: unknown }[]; nextPage: number | null } };
  };
  try {
    const full = await call({ section: 'snapshot' }), summary = await call({});
    expect(full.value).toEqual(snapshot);
    expect(summary.text.length).toBeLessThan(full.text.length / 4);
    expect(summary.value).toMatchObject({ schemaVersion: 2, section: 'summary', sourcesRead: snapshot.sourcesRead,
      installs: [{ id: 'current', counts: { runs: snapshot.installs[0]!.runs.length, workers: snapshot.installs[0]!.workers.length }, attentionTruncated: true }, {}, {}] });
    for (const section of ['runs', 'workers', 'approvals', 'pools', 'brainWaits', 'map', 'diagnostics'] as const) {
      const items: unknown[] = []; let page: number | null = 0;
      while (page !== null) { const { value } = await call({ section, page, pageSize: 7 }); items.push(...value.items); page = value.nextPage; }
      const expected = snapshot.installs.flatMap(install => (section === 'map' ? (install.map ? [install.map] : []) : section === 'brainWaits' ? install.brainWaits ?? [] : install[section])
        .map(item => ({ install: install.id, item })));
      expect(items, section).toEqual(JSON.parse(JSON.stringify(expected)));
    }
  } finally { await client.close(); await server.close(); }
});

it('unknown monitor scope is refused consistently in text, JSON and slash reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'monitor-f1-')); roots.push(root);
  const context = { root, env: { DECKENT_GLOBAL_HOME: join(root, 'global') }, inspectMonitor: async () => fullSnapshot };
  for (const flags of [['--once'], ['--json'], []]) {
    const errors: string[] = [];
    expect(await main(['monitor', '--scope', 'does-not-exist', ...flags], { ...context, stdin: { isTTY: true } as never, stdout: { isTTY: true, write() {} }, stderr: { write: (s: string) => { errors.push(s); } } })).toBe(1);
    expect(errors.join('')).toContain('SCOPE_UNKNOWN');
  }
  await expect(monitorSlash(root, '--scope does-not-exist', context, {}, 'en', 120)).rejects.toMatchObject({ code: 'SCOPE_UNKNOWN' });
});
