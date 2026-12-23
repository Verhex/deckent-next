import { existsSync } from 'node:fs';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readWorkerSidecars } from '#adapters/index.js';
import { workerKind, type WorkerObservation, type WorkerSidecars } from '#engine/index.js';
import { t } from '#platform/index.js';
import { renderWorkerRow } from '../../../src/surfaces/core/cli-observe/index.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const identity = { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'attempt1', generation: 1, layoutRevision: 'l' };
const worker = (files: WorkerSidecars | null, diagnostics: string[] = []): WorkerObservation => ({
  taskId: 't', identity, authority: 'next-ledger', provider: 'codex', workspace: null, process: 'running',
  handle: null, terminal: null, outputRecorded: false, patchRecorded: false, files, diagnostics,
});
const sidecars = (state: string, freshness: WorkerSidecars['heartbeat']['freshness'] = 'fresh'): WorkerSidecars => ({
  provider: 'codex', heartbeat: { state, freshness, ageMs: 0, phase: 'running' },
  log: { state: 'missing', byteLength: 0, truncated: false, sampledLines: 0, diagnostics: [], events: [] },
  result: { state: 'missing', exitCode: null, reportedAssessment: null }, pid: null, activity: null, usage: null, eventsTruncated: false,
});
const label = (w: WorkerObservation, locale: 'en' | 'tr') => renderWorkerRow(w, locale).split(locale === 'en' ? ' · heartbeat ' : ' · sinyal ')[1]!.split(' · ')[0];

it('counts only verified processes as active, preserving unknown, lost and finished evidence', () => {
  const w = worker(sidecars('available'));
  for (const process of ['running', 'created', 'paused'] as const) expect(workerKind({ ...w, process })).toBe('active');
  for (const process of ['unknown', 'present-unverified', 'denied'] as const) expect(workerKind({ ...w, process })).toBe('unknown');
  for (const process of ['missing', 'absent-unverified'] as const) expect(workerKind({ ...w, process })).toBe('lost');
  expect(workerKind({ ...w, process: 'exited' })).toBe('finished');
  expect(workerKind({ ...w, custody: 'released' })).toBe('finished');
  expect(workerKind({ ...w, process: 'unknown', terminal: { handle: 'h', exitCode: 0, interrupted: false } })).toBe('finished');
});

it.each([
  ['identity-mismatch', 'identity-mismatch', 'kimlik uyuşmazlığı'],
  ['malformed', 'malformed', 'bozuk biçim'],
  ['too-large', 'too-large', 'çok büyük'],
  ['unavailable', 'unavailable (unknown)', 'erişilemiyor (bilinmiyor)'],
  ['future-state', 'state: future-state', 'durum: future-state'],
])('shows %s instead of fresh mtime for invalid heartbeat evidence', (state, en, tr) => {
  const w = worker(sidecars(state!));
  expect(label(w, 'en')).toBe(en); expect(label(w, 'tr')).toBe(tr);
  for (const locale of ['en', 'tr'] as const) expect(label(w, locale)).not.toMatch(/fresh|missing|güncel|eksik/);
});

it.each([
  ['output-denied', 'denied', 'erişim reddedildi'],
  ['custody-released', 'released', 'serbest bırakıldı'],
  ['info:ledger-only', 'ledger-only', 'yalnız kayıt'],
  ['observation-unavailable', 'unavailable (unknown)', 'erişilemiyor (bilinmiyor)'],
  ['activity-unavailable', 'unavailable (unknown)', 'erişilemiyor (bilinmiyor)'],
  ['unexpected-diagnostic', 'unavailable (unknown)', 'erişilemiyor (bilinmiyor)'],
  ['', 'unavailable (unknown)', 'erişilemiyor (bilinmiyor)'],
])('does not assert missing for null files with diagnostic %s', (diagnostic, en, tr) => {
  const w = worker(null, diagnostic ? ['process-unavailable', diagnostic] : []);
  expect(label(w, 'en')).toBe(en); expect(label(w, 'tr')).toBe(tr);
  for (const locale of ['en', 'tr'] as const) expect(label(w, locale)).not.toMatch(/fresh|missing|güncel|eksik/);
});

it('keeps genuine missing distinct, even with fresh metadata or denial diagnostics', () => {
  const w = worker(sidecars('missing'), ['output-denied']);
  expect(label(w, 'en')).toBe('missing'); expect(label(w, 'tr')).toBe('eksik');
});
it.each([
  ['fresh', 'güncel'], ['stale', 'eski'], ['future', 'gelecek tarihli'], ['unknown', 'bilinmiyor'],
] as const)('retains available %s freshness and the rest of the row', (freshness, tr) => {
  const w = worker(sidecars('available', freshness), ['output-denied']);
  expect(renderWorkerRow(w, 'en')).toBe(`  r/t · attempt attempt1 · gen 1 · running · heartbeat ${freshness} · codex`);
  expect(label(w, 'tr')).toBe(tr);
});

it.skipIf(process.platform !== 'linux' || !existsSync('/proc/self/fd'))('[requires Linux /proc/self/fd observation custody] names wrong-attempt and malformed sidecars in the human row even with a recent mtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dn-heartbeat-row-')); roots.push(root);
  const hb = join(root, 'worker.hb'), now = 1_800_000_000_000;
  for (const [content, state, tr] of [
    [JSON.stringify({ identity: { ...identity, attemptId: 'other' }, process: 'running' }), 'identity-mismatch', 'kimlik uyuşmazlığı'],
    ['{broken', 'malformed', 'bozuk biçim'],
  ] as const) {
    await writeFile(hb, content, { mode: 0o600 }); await utimes(hb, new Date(now), new Date(now));
    const files = await readWorkerSidecars(root, 'worker', { maxFileBytes: 4096, maxEntries: 64, staleMs: 1000 }, now, identity);
    expect(files.heartbeat).toEqual({ state, ageMs: null, freshness: 'unknown', phase: 'unknown' });
    expect(label(worker(files), 'en')).toBe(state);
    expect(label(worker(files), 'tr')).toBe(tr);
  }
});

it('PRE-34: a finished worker whose events never reported a session end says so, never "still running"', async () => {
  const { renderWorkerSource } = await import('../../../src/surfaces/core/cli-observe/internal/workers.js');
  const usage = { provider: 'cursor', model: null, outcome: 'running', turns: null, durationMs: null, apiDurationMs: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: null },
    cacheReadRatio: null, costUsd: null, costBasis: null, toolCalls: { read: 0, edit: 0, write: 0, shell: 0, search: 0, network: 0, agent: 0, other: 0 }, toolErrors: 0, filesTouched: [],
    messages: 0, quota: [], unmapped: 0, dropped: 0, events: 0, models: null, modelVerification: null } as const;
  const live = { ...worker(null), usage, usageEvidence: 'sealed' as const };
  const released = { ...live, process: 'missing' as const, terminal: { handle: 'h', exitCode: 0, interrupted: false }, custody: 'released' as const };
  const refused = { ...released, terminal: { ...released.terminal, exitCode: 1 }, diagnostics: ['mcp-item-reservation'] };
  const expired = { ...refused, diagnostics: [...refused.diagnostics, 'APPROVAL_EXPIRED'] };
  const lines = (w: WorkerObservation, locale: 'en' | 'tr') => renderWorkerSource({ id: 'current', path: '/p', kind: 'next', status: 'available', workers: [w], nextAfter: null, truncated: false }, locale).join('\n');
  for (const locale of ['en', 'tr'] as const) {
    expect(lines(released, locale)).toContain(t('monitor.human.usageOutcomeUnreported', {}, locale));
    expect(lines(released, locale)).not.toContain(t('monitor.human.usageOutcomeRunning', {}, locale));
    expect(lines(live, locale)).toContain(t('monitor.human.usageOutcomeRunning', {}, locale));
    expect(lines(refused, locale)).toContain(t('headless.agent.toolItemStopped', {}, locale));
    expect(lines(expired, locale)).toContain(t('error.APPROVAL_EXPIRED', {}, locale));
    expect(lines(expired, locale)).toContain(t('headless.agent.toolItemStopped', {}, locale));
  }
});
