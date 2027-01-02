import { useCallback, useRef, useState } from 'react';
import { runExitLines, runExitParams, runProgressionStand, runPermissionSteps, runStandReason, runStandSteps, workerCheckGuidance, type ObservedRun } from '#surfaces/core/recovery-text/index.js';
import { shellWord, readFailureReasonText, isCodedError, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS, shortId, t, type Locale } from '#platform/index.js';
import type { RunView } from '#engine/index.js';
import { fillTemplate, runHoldsUnknownAttempt, runNeedsClose, type WorkLedgerEntry, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { acceptanceEvidenceQualifier, runStatusKey } from '#surfaces/core/cli-human/index.js';
import { notAcceptedLabel, notAcceptedNextStep, workerEndLines } from '#surfaces/core/monitor/index.js';
import { runResult } from '#surfaces/core/run-result/index.js';
import { useSingleFlightPoll } from '#surfaces/core/terminal-kit-ink/index.js';
import { parkReasonText, runListStateText, runStateText, runTitle, type JobWindowLabels } from './job-windows.js';
import { systemSummaryEntry } from './system-summary.js';

/** How often a tracked running Run is read again although nothing was published: a Run the service stopped changes nothing in the ledger. */
const STALL_RECHECK_MS = 10_000;
/** Why the workers of tasks that were not accepted ended (a time or output limit, a lost sign-in), in `run inspect`'s own words. */
const workerEnds = (run: ObservedRun, locale: Locale) => [...new Set((run.models ?? []).filter(model => run.tasks.find(task => task.id === model.taskId)?.phase !== 'accepted')
  .flatMap(model => workerEndLines(model, locale, runExitParams(run))))];
/** A running Run the service stopped, or suspended for now: its cause and the person's step, never "running". A wait the service has not acted on yet stays on the status row. */
export function runStallLines(run: ObservedRun, labels: JobWindowLabels): string[] {
  const stand = runProgressionStand(run);
  if (!stand || stand === 'waiting' && !run.progression?.suspended) return [];
  const said = { run: shortId(run.runId), title: runTitle(run, labels), reason: runStandReason(run, labels.locale) };
  return [stand === 'stopped' ? t('terminal.jobs.stalledNotice', said, labels.locale) : t('terminal.jobs.waitingNotice', said, labels.locale), ...runStandSteps(run, labels.locale)];
}
/** B3: a tracked Run that parks after a failure is said once in the conversation, with its cause and the step (close or inspect), or that a held unknown attempt has none yet. */
export function runParkText(run: ObservedRun, labels: JobWindowLabels, denied: readonly Readonly<{ tool: string; approvalId: string }>[] = []): string | null {
  if (run.state.kind !== 'parked') return null;
  const locale = labels.locale, ends = workerEnds(run, locale);
  // Another park waits for the person or its evaluation; it is said only when the worker itself was ended, with that cause.
  if (run.state.reason !== 'progression-failed' && run.state.reason !== 'dependency-failed' && !ends.length) return null;
  // The commands carry the full id (a short one may name another Run); only the notice's label is short.
  const params = { scope: run.scopeId, run: run.runId }, code = run.state.failureCode;
  const guidance = workerCheckGuidance(run, params.run, locale), diagnosis = guidance && readFailureReasonText(guidance.code, locale);
  const next = runHoldsUnknownAttempt(run) ? t('run.control.heldUnknown', params, locale) : runNeedsClose(run) ? runExitLines(run, locale, 'chat').join('\n')
    : guidance?.resume ?? t('run.progression.inspectNext', { command: `deckent run inspect --scope ${shellWord(run.scopeId)} --id ${shellWord(run.runId)}` }, locale);
  // A4: a failed task's typed cause ("Not accepted: no change produced.") is said with the park, as run inspect says it.
  const causes = new Set(run.tasks.flatMap(task => task.phase === 'failed' && task.resultBrief?.evaluation.reason
    ? [notAcceptedLabel(task.resultBrief.evaluation.reason, locale, task.resultBrief.report),
      ...notAcceptedNextStep(task.resultBrief.evaluation.reason, undefined, locale, task.resultBrief.report)] : []));
  // A5 #14: a worker call this terminal denied is named with the park; it never ran.
  const refusals = denied.map(row => t('terminal.jobs.parkedDenied', { tool: row.tool, approval: shortId(row.approvalId) }, locale));
  return [t('terminal.jobs.parkedNotice', { run: shortId(run.runId), title: runTitle(run, labels), reason: `${parkReasonText(run, labels) ?? run.state.reason}${code ? ` (${code})` : ''}` }, locale), ...(diagnosis ? [diagnosis] : []), ...refusals, ...ends, ...causes, ...runPermissionSteps(run, locale), next].join('\n');
}
/** Counts use canonical task phases; unavailable output never implies zero delivery work. */
/** `cards`: this terminal opens an awaiting delivery's card by itself (F-W3), so the line points at that card instead of /deliver. */
export function runCompletionText(run: ObservedRun, labels: JobWindowLabels, denied: readonly Readonly<{ tool: string; approvalId: string }>[] = [], cards = false, permit = false): string {
  const { status, pending, queued } = runResult(run);
  const counts = { accepted: 0, rejected: 0, failed: 0, cancelled: 0, none: 0, patch: 0, awaiting: 0, unknown: 0 };
  for (const task of run.tasks) {
    if (task.phase === 'accepted') counts.accepted++;
    if (task.phase === 'failed') counts.failed++;
    if (task.phase === 'cancelled') counts.cancelled++;
    if (task.resultBrief?.evaluation.verdict === 'rejected') counts.rejected++;
    // A4: only an accepted, not yet delivered task owes a delivery; failed, rejected and cancelled tasks are not "unknown" deliveries.
    if (task.phase !== 'accepted' || status === 'not-visible' || task.resultBrief?.runDelivery || task.resultBrief?.setAside) continue;
    const outlook = task.resultBrief?.deliveryOutlook;
    if (outlook === 'none') counts.none++;
    else if (outlook === 'patch-not-prepared') counts.patch++;
    else if (outlook === 'awaiting-delivery') counts.awaiting++;
    else if (status === 'unknown' && !task.resultBrief?.verificationFor) counts.unknown++;
  }
  // Same words as the CLI/monitor: what an accepted verdict rests on (law 1). Only tasks whose accepted verdict has criteria qualify.
  const evaluators = run.tasks.filter(task => task.resultBrief?.evaluation.verdict === 'accepted').flatMap(task => task.taskBrief?.criteria.map(row => row.evaluator) ?? []);
  const details = run.tasks.some(task => !task.resultBrief);
  // One plain line: the work's title, how it ended and what its acceptance rests on. Its id and its other counts are in /runs and /run; the counts
  // are said here only when they add something: several tasks, a task that was not accepted, or a verdict this person cannot read.
  const name = details || !run.tasks.length ? fillTemplate(labels.unnamed, { run: shortId(run.runId) }) : runTitle(run, labels);
  const told = details || run.tasks.length > 1 || counts.accepted < run.tasks.length ? (['accepted', 'rejected', 'failed', 'cancelled'] as const)
    .flatMap(part => part === 'rejected' && details ? [fillTemplate(labels.countParts[part], { count: labels.unknown })] : counts[part] > 0 ? [fillTemplate(labels.countParts[part], { count: counts[part] })] : []) : [];
  const parts = (['none', 'patch', 'awaiting', 'unknown'] as const).filter(part => counts[part] > 0);
  // The next sentence already names a pending delivery. Other outcomes keep the shared result and at most one hint.
  const awaiting = status === 'awaiting-delivery' || pending || (!status && counts.awaiting > 0);
  const breakdown = counts.patch > 1 || (counts.patch + counts.awaiting > 0 && parts.length > 1);
  const unknown = counts.unknown > 0 && (details || run.tasks.length > 1);
  const state = status === 'awaiting-delivery' && !queued || status === 'none' ? labels.runStates['completed']
    : runStateText(run, labels, awaiting || unknown ? false : 'short');
  const head = [name, state, ...(told.length ? [told.join(', ')] : []),
    ...(evaluators.length ? [fillTemplate(labels.acceptanceEvidence, { evidence: acceptanceEvidenceQualifier(evaluators, labels.locale) })] : [])].join(' · ');
  const rest = [...runExitLines(run, labels.locale), ...workerEnds(run, labels.locale),
    // A5 #14: a worker call this terminal denied is named on the completed Run too (it never ran; the worker's claims about it are unverified).
    ...denied.map(row => t('terminal.jobs.parkedDenied', { tool: row.tool, approval: shortId(row.approvalId) }, labels.locale)),
    // F-W6: only the counts that are not zero; a lone awaiting delivery is said by the next line alone.
    ...(breakdown ? [fillTemplate(labels.deliveryCounts, { parts: parts.map(part => fillTemplate(labels.deliveryParts[part], { count: counts[part] })).join(', ') }).concat('.')] : unknown ? [fillTemplate(labels.deliveryUnknown, { unknown: counts.unknown, run: shortId(run.runId) })] : []),
    ...(awaiting && !queued ? [fillTemplate(permit && counts.patch === 0 && labels.deliveryPermit ? labels.deliveryPermit : cards && counts.patch === 0 ? labels.deliveryCard : labels.deliveryNext, { run: shortId(run.runId) })] : [])];
  // The conversation folds the rows into one paragraph, so the first one ends as a sentence when more follow.
  return rest.length ? [`${head}.`, ...rest].join('\n') : head;
}

/** A Run admitted here or restored from the opening snapshot, as last observed (active work strip); `sinceMs` is when this session registered it. */
export type TrackedRun = Readonly<{ run: ObservedRun; sinceMs: number; restored?: boolean; openingPause?: boolean }>;

/** Tracking a Run from the opening snapshot grants no admission or decision authority. */
export function useRunCompletion(input: { readonly limit: number | undefined; readonly labels: JobWindowLabels | undefined;
  readonly ledger: WorklineLedgerPorts | undefined; readonly pollMs: number; readonly refused: boolean;
  readonly push: (entries: readonly WorkLedgerEntry[]) => void; readonly errorText: (error: unknown) => string;
  /** A5 #11: the Run is settled for the conversation (its completion or failure park was said); the /do window of that Run steps aside. */
  readonly onSettled?: (runId: string) => void;
  /** A5 #14: the worker calls this terminal denied for a Run, named with its park. */
  readonly denied?: (runId: string) => readonly Readonly<{ tool: string; approvalId: string }>[];
  /** F-W3: an awaiting delivery opens its own card in this terminal. */ readonly deliveryCards?: boolean;
  /** Owner 373: the person's yes in this terminal carried a delivery permit for this Run. */ readonly permitGiven?: (runId: string) => boolean }) {
  const records = useRef(new Map<string, { revision: number; terminal: boolean; notified: boolean; run: ObservedRun; sinceMs: number; restored: boolean;
    openingPause: boolean; parked?: Extract<RunView['state'], { kind: 'parked' }>; stalled?: string }>());
  const warnedFull = useRef(false);
  // TERMINAL-SABIT slice 2: the strip reads the same records; no second tracker, poll or authority.
  const [tracked, setTracked] = useState<readonly TrackedRun[]>([]);
  const publish = useCallback(() => setTracked(Object.freeze([...records.current.values()].map(({ run, sinceMs, restored, openingPause }) => Object.freeze({ run, sinceMs, restored, openingPause })))), []);
  const [generation, advance] = useState(0);
  const [pending, setPending] = useState(false), [denied, setDenied] = useState(false);
  const track = useCallback((run: ObservedRun, restored: boolean) => {
    if (!input.labels || !input.limit || run.scopeId !== input.ledger?.scopeId) return false;
    const previous = records.current.get(run.runId);
    if (previous) {
      if (restored || !previous.restored) return false;
      previous.restored = false; // The opening read raced this terminal's admission.
      if (previous.openingPause) {
        // Show the local row with its first refreshed diagnosis and notice.
        delete previous.parked;
        delete previous.stalled;
      }
      return true;
    }
    if (records.current.size >= input.limit) {
      if (restored) return 'full';
      const entries = [...records.current];
      const replace = entries.find(([, record]) => record.notified) ?? entries.find(([, record]) => record.restored);
      if (replace) records.current.delete(replace[0]);
      else {
        if (warnedFull.current) return false;
        warnedFull.current = true;
        input.push([systemSummaryEntry(fillTemplate(input.labels.trackingFull, { run: run.runId, limit: input.limit }), 'warning')]);
        return false;
      }
    }
    // The opening inspection is a baseline. Local admissions still announce their first authorized inspection.
    const parked = restored && run.state.kind === 'parked' ? run.state : undefined;
    const stalled = restored ? runStallLines(run, input.labels).join('\n') : '';
    records.current.set(run.runId, { revision: run.revision, terminal: false, notified: false, run, sinceMs: Date.now(), restored,
      openingPause: !!(parked || stalled), ...(parked ? { parked } : {}), ...(stalled ? { stalled } : {}) });
    return true;
  }, [input.labels, input.limit, input.ledger?.scopeId, input.push]);
  const register = useCallback((run: RunView) => {
    if (!track(run, false)) return;
    setPending(true); advance(value => value + 1); publish();
  }, [track, publish]);
  // A queued refresh may run before React publishes the strip. Include these ids even if they just left the unfinished list.
  const ids = useCallback(() => [...records.current.keys()], []);
  const observe = useCallback((runs: readonly ObservedRun[], opening = false) => {
    let changed = false;
    for (const run of runs) {
      // Already inspected: seed once, publish the batch together and leave the subscription running.
      if (opening && run.state.kind !== 'terminal') {
        const added = track(run, true);
        if (added === 'full') {
          opening = false; // One limit notice, even when many Runs did not fit.
          input.push([systemSummaryEntry(t('terminal.jobs.openingLimit', { limit: records.current.size }, input.labels!.locale), 'warning')]);
        } else if (added) { changed = true; continue; }
      }
      const record = records.current.get(run.runId);
      if (!record || run.scopeId !== input.ledger?.scopeId || run.revision < record.revision) continue;
      const terminal = run.state.kind === 'terminal';
      if (terminal && !record.terminal && !record.notified && input.labels) {
        record.notified = true;
        input.push([systemSummaryEntry(runCompletionText(run, input.labels, input.denied?.(run.runId), input.deliveryCards, input.permitGiven?.(run.runId)), 'info',
          run.tasks.every(task => task.resultBrief) ? runTitle(run, input.labels) : undefined),
          ...(run.tasks.some(task => !task.resultBrief) ? [systemSummaryEntry(input.labels.detailsUnavailable, 'warning')] : [])]);
        input.onSettled?.(run.runId);
      }
      if (run.state.kind === 'parked') {
        const prior = record.parked;
        if (input.labels && (prior?.since !== run.state.since || prior.reason !== run.state.reason || prior.failureCode !== run.state.failureCode)) {
          // A changed wait normally appears on the strip. A hidden row needs the same short reason as /runs.
          const park = runParkText(run, input.labels, input.denied?.(run.runId))
            ?? (record.restored && record.openingPause ? [shortId(run.runId), runTitle(run, input.labels), runListStateText(run, input.labels)].join(' · ') : null);
          if (park) { record.parked = run.state; input.push([systemSummaryEntry(park, 'warning')]); input.onSettled?.(run.runId); }
        }
      } else delete record.parked;
      const lines = input.labels ? runStallLines(run, input.labels) : [], stall = lines.join('\n');
      if (stall && record.stalled !== stall) { input.push(lines.map(line => systemSummaryEntry(line, 'warning'))); if (runProgressionStand(run) === 'stopped') input.onSettled?.(run.runId); }
      if (stall) record.stalled = stall; else if (run.state.kind !== 'running' || run.progression && run.progression.state !== 'unknown') delete record.stalled; // an unread diagnosis is no recovery
      if (record.openingPause) {
        const resumed = !record.stalled && !run.cancellationRequested && !runProgressionStand(run) && runStatusKey(run) === 'running';
        if (record.restored && resumed && input.labels) input.push([systemSummaryEntry(t('terminal.jobs.resumedNotice', { run: shortId(run.runId), title: runTitle(run, input.labels) }, input.labels.locale))]);
        if (!record.restored || terminal || resumed) { record.openingPause = false; changed = true; }
      }
      if (run.revision !== record.revision || terminal !== record.terminal || run !== record.run) changed = true;
      record.revision = run.revision; record.terminal = terminal; record.run = run;
    }
    setPending([...records.current.values()].some(record => !record.notified));
    if (changed) publish();
  }, [input.labels, input.ledger?.scopeId, input.push, input.onSettled, input.denied, input.deliveryCards, input.permitGiven, track, publish]);
  /** The person opened a finished Run (strip or `/run`), or the whole Run list (`/runs`, no id): those finished Runs leave the strip (their
   * completion line was already written once). Unfinished Runs always stay. */
  const dismiss = useCallback((runId?: string) => {
    let changed = false;
    for (const [id, record] of records.current) if ((runId === undefined || id === runId) && record.terminal && record.notified) { records.current.delete(id); changed = true; }
    if (changed) publish();
  }, [publish]);
  // Production uses serialized push snapshots. Older/test ports without that seam inspect only admitted identities.
  useSingleFlightPoll(pending && !input.refused && !denied && Boolean(input.ledger) && !(input.ledger?.followEvents && input.ledger.readSurfaceSnapshot), input.pollMs,
    async current => {
      for (const [runId, record] of records.current) {
        if (!current() || record.notified) continue;
        const run = await input.ledger!.inspectRun(runId);
        if (current() && run) observe([run]);
      }
    }, error => { const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && isCodedError(error, code) && isAuthorizationRefusal(code, { include: PERSON_AUTHORIZATION_REFUSALS })) setDenied(true);
      input.push([systemSummaryEntry(input.errorText(error), 'error')]);
    });
  // A Run the service stops publishes nothing, so a snapshot read before that keeps saying "running": the tracked running Runs are read again slowly
  // through the same authorized inspection. A failed read says nothing here; the feed reports its own refusals.
  const recheck = input.ledger?.inspectRunObservation, running = tracked.some(item => item.run.state.kind === 'running');
  useSingleFlightPoll(running && !input.refused && Boolean(recheck && input.ledger?.followEvents && input.ledger.readSurfaceSnapshot), Math.max(input.pollMs, STALL_RECHECK_MS),
    async current => {
      for (const [runId, record] of records.current) {
        if (!current()) return;
        if (record.run.state.kind !== 'running') continue;
        // The poll ticks immediately. The opening snapshot already includes this observation.
        if (record.restored && Date.now() - record.sinceMs < STALL_RECHECK_MS) continue;
        const run = await recheck!(runId).catch(() => null); // one unreadable Run does not hide the ones after it
        if (current() && run) observe([run]);
      }
    }, () => undefined);
  /** Whether this session already said the Run's completion, failure park or stop (the /do window is then not shown stale). */
  const settled = useCallback((runId: string) => { const record = records.current.get(runId); return !!record && (record.notified || record.parked !== undefined || record.stalled !== undefined && runProgressionStand(record.run) === 'stopped'); }, []);
  return { register, observe, ids, generation, tracked, dismiss, settled };
}
