import { expect, it } from 'vitest';
import { applyAttemptObservation, createAttempt, createRun, observeRunAttempt, preventRunAttempt, requestAttemptCancellation, requestRunCancellation, reserveRunTasks,
  settleCancelledRunAttempt } from '#domain/index.js';
import { runDetailLines } from '#surfaces/core/terminal-work/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { projectRunView, type RunObservation } from '#engine/index.js';
import { renderRunInspect } from '#surfaces/core/cli-run/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
// alpha.51 PRE7FU (c): `run inspect` tells the truth about a cancelled Run whose only attempt was never dispatched (e.g. cancelled during its
// environment probe): no worker was started, so "worker termination is not confirmed" would send the operator after a process that never ran.
const identity = { runId: 'r', scopeId: 's', layoutRevision: 'l' }, attemptIdentity = { ...identity, taskId: 'a', attemptId: 'a1', generation: 1 };
const graph = { schemaVersion: 4, revision: 1, tasks: [{ id: 'a', kind: 'custom', dependencies: [], acceptanceCriteria: ['verified'] }],
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'Verify', evaluator: { id: 'test-evaluator', version: 1 }, parameters: {} }] };
const timing = { now: 10, timeoutMs: 100 };
const reserved = () => reserveRunTasks(createRun(identity, graph, 1, fixtureExecution(graph)), 0, [attemptIdentity], 1);
const inspect = (run: unknown, locale: 'en' | 'tr' = 'en') => renderRunInspect({ run: projectRunView(run), models: [] }, locale, false);
const NOT_CONFIRMED = 'worker termination is not confirmed';

it('a Run cancelled before its only attempt was dispatched says no worker was started (EN/TR), not "termination not confirmed"', () => {
  const cancelling = requestRunCancellation(reserved(), 1, timing);
  const prevented = preventRunAttempt(cancelling, cancelling.revision, requestAttemptCancellation(createAttempt(attemptIdentity), 0), 'none', timing);
  expect(prevented.state).toMatchObject({ kind: 'terminal', reason: 'cancelled' });
  const en = inspect(prevented), tr = inspect(prevented, 'tr');
  expect(en).not.toContain(NOT_CONFIRMED); expect(en).toContain('Cancellation: request recorded; no worker start was recorded'); // F-2 wording
  expect(tr).not.toContain('işçi sonlanması doğrulanmadı'); expect(tr).toContain('kaydedilmiş bir işçi başlangıcı yok');
});
it('negative: a worker in flight or one that ran under the cancellation keeps the unconfirmed-termination line', () => {
  // A dispatched, running worker (started observation) with cancellation requested.
  const started = applyAttemptObservation(createAttempt(attemptIdentity), { protocolVersion: 1, identity: attemptIdentity, sequence: 1, eventId: 's', result: { kind: 'started' } }, 0);
  const running = requestRunCancellation(observeRunAttempt(reserved(), 1, started), 2, timing);
  expect(inspect(running)).toContain(NOT_CONFIRMED);
  const run = projectRunView(running);
  const observation: RunObservation = { schemaVersion: 1, scopeId: 's', runId: 'r', revision: run.revision, observedAt: 200, stopReason: 'unknown',
    attempts: [{ identity: attemptIdentity, current: true, reservedAtMs: 1, slot: 'held', terminalRecorded: false, prevented: false,
      delivery: { state: 'queued', attempts: 2, lastOutcome: 'unresolved', claimUntil: null, nextEligibleAt: 300 },
      stopReason: 'unknown', grantedAtMs: 10, receivedAt: 20, warnAfterMs: 100, freshness: 'fresh', silent: true }] };
  for (const locale of ['en', 'tr'] as const) {
    const cli = renderRunInspect({ run, observation }, locale, false);
    const window = runDetailLines({ ...run, observation }, workSurfaceLabels(locale)).map(row => row.spans.map(part => part.text).join('')).join('\n');
    for (const value of locale === 'tr' ? ['İşçi yeri tutuluyor', 'İptal iletimi sırada', 'sonuç belirsiz', 'Sessizlik uyarısı', 'eşik 0,1 sn', 'a1'] :
      ['Worker slot held', 'Cancellation queued', 'outcome unresolved', 'Silence warning', 'threshold 0.1 s', 'a1']) {
      expect(cli).toContain(value); expect(window).toContain(value);
    }
    expect(renderRunInspect({ run, observation: { ...observation, revision: 0 } }, locale, false)).not.toContain(locale === 'tr' ? 'İşçi yeri tutuluyor' : 'Worker slot held');
  }
  const live = observation.attempts[0]!;
  for (const current of [false, true]) {
    const other = { ...live, identity: { ...attemptIdentity, taskId: 'other', attemptId: 'old' }, current, terminalRecorded: true };
    expect(renderRunInspect({ run, observation: { ...observation, attempts: [other, live] } }, 'en', false)).toContain(NOT_CONFIRMED);
  }
  // A worker that exited and was settled under the cancellation.
  const attempt = applyAttemptObservation(requestAttemptCancellation(createAttempt(attemptIdentity), 0), { protocolVersion: 1, identity: attemptIdentity, sequence: 1, eventId: 'x', result: { kind: 'exited', exitCode: 137 } }, 1);
  const observed = observeRunAttempt(requestRunCancellation(reserved(), 1, timing), 2, attempt), settled = settleCancelledRunAttempt(observed, 3, attempt, 'exited', timing);
  expect(settled.progress[0]!.phase).toBe('cancelled'); expect(inspect(settled)).toContain(NOT_CONFIRMED);
  const ended = projectRunView(settled);
  const withExit = renderRunInspect({ run: ended, observation: { ...observation, revision: ended.revision,
    attempts: [{ ...observation.attempts[0]!, slot: 'released', terminalRecorded: true, silent: null }] } }, 'en', false);
  expect(withExit).toContain('worker ended');
  expect(withExit).toContain('Worker slot released');
  expect(withExit).not.toContain(NOT_CONFIRMED);
  // No cancellation: unchanged.
  expect(inspect(reserved())).toContain('Cancellation: no request recorded.');
});

it('ISY-14/16: Run status and park deadlines use human local words and dates without altering JSON state', () => {
  const run = projectRunView(createRun(identity, graph, 1, fixtureExecution(graph)));
  const parked = { ...run, state: { kind: 'parked' as const, reason: 'operator-hold' as const, since: 1_760_000_000_000, deadline: 1_760_000_060_000 } };
  const text = renderRunInspect({ run: parked, models: [] }, 'tr', false);
  expect(text).toContain('Durum:'); expect(text).not.toContain('operator-hold'); expect(text).not.toContain('parked');
  expect(text).not.toContain('epoch'); expect(text).not.toContain('1760000060000'); expect(text).toContain('2025');
  expect(parked.state.deadline).toBe(1_760_000_060_000);
});
