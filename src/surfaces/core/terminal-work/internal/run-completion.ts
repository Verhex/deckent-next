import { useCallback, useRef, useState } from 'react';
import { runExitLines, workerCheckGuidance } from '#surfaces/core/recovery-text/index.js';
import { shellWord, readFailureReasonText, isCodedError, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS, shortId, t } from '#platform/index.js';
import type { RunView } from '#engine/index.js';
import { fillTemplate, runHoldsUnknownAttempt, runNeedsClose, type WorkLedgerEntry, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { acceptanceEvidenceQualifier } from '#surfaces/core/cli-human/index.js';
import { notAcceptedLabel } from '#surfaces/core/monitor/index.js';
import { useSingleFlightPoll } from '#surfaces/core/terminal-kit-ink/index.js';
import { parkReasonText, runStateText, runTitle, type JobWindowLabels } from './job-windows.js';
import { systemSummaryEntry } from './system-summary.js';

/** B3: a tracked Run that parks after a failure is said once in the conversation, with its cause and the step (close or inspect), or that a held unknown attempt has none yet. */
export function runParkText(run: RunView, labels: JobWindowLabels, denied: readonly Readonly<{ tool: string; approvalId: string }>[] = []): string | null {
  if (run.state.kind !== 'parked' || run.state.reason !== 'progression-failed' && run.state.reason !== 'dependency-failed') return null;
  const locale = labels.locale, params = { scope: run.scopeId, run: shortId(run.runId) }, code = run.state.failureCode;
  const guidance = workerCheckGuidance(run, params.run, locale), diagnosis = guidance && readFailureReasonText(guidance.code, locale);
  const next = runHoldsUnknownAttempt(run) ? t('run.control.heldUnknown', params, locale) : runNeedsClose(run) ? runExitLines(run, locale, 'chat', params.run).join('\n')
    : guidance?.resume ?? t('run.progression.inspectNext', { command: `deckent run inspect --scope ${shellWord(run.scopeId)} --id ${shellWord(params.run)}` }, locale);
  // A4: a failed task's typed cause ("Not accepted: no change produced.") is said with the park, as run inspect says it.
  const causes = new Set(run.tasks.flatMap(task => task.phase === 'failed' && task.resultBrief?.evaluation.reason ? [notAcceptedLabel(task.resultBrief.evaluation.reason, locale, task.resultBrief.report)] : []));
  // A5 #14: a worker call this terminal denied is named with the park; it never ran.
  const refusals = denied.map(row => t('terminal.jobs.parkedDenied', { tool: row.tool, approval: shortId(row.approvalId) }, locale));
  return [t('terminal.jobs.parkedNotice', { run: params.run, title: runTitle(run, labels), reason: `${parkReasonText(run, labels) ?? run.state.reason}${code ? ` (${code})` : ''}` }, locale), ...(diagnosis ? [diagnosis] : []), ...refusals, ...causes, next].join('\n');
}
/** Counts use canonical task phases; unavailable output never implies zero delivery work. */
/** `cards`: this terminal opens an awaiting delivery's card by itself (F-W3), so the line points at that card instead of /deliver. */
export function runCompletionText(run: RunView, labels: JobWindowLabels, denied: readonly Readonly<{ tool: string; approvalId: string }>[] = [], cards = false): string {
  const counts = { accepted: 0, rejected: 0, failed: 0, cancelled: 0, none: 0, patch: 0, awaiting: 0, unknown: 0 };
  for (const task of run.tasks) {
    if (task.phase === 'accepted') counts.accepted++;
    if (task.phase === 'failed') counts.failed++;
    if (task.phase === 'cancelled') counts.cancelled++;
    if (task.resultBrief?.evaluation.verdict === 'rejected') counts.rejected++;
    // A4: only an accepted, not yet delivered task owes a delivery; failed, rejected and cancelled tasks are not "unknown" deliveries.
    if (task.phase !== 'accepted' || task.resultBrief?.runDelivery) continue;
    const outlook = task.resultBrief?.deliveryOutlook;
    if (outlook === 'none' || (outlook === 'awaiting-delivery' && task.resultBrief?.setAside)) counts.none++; // BeUser M-33: a set-aside patch is owed nothing more
    else if (outlook === 'patch-not-prepared') counts.patch++;
    else if (outlook === 'awaiting-delivery') counts.awaiting++;
    // A failed or cancelled Run computes no delivery outlook, so its accepted task's is not "not known yet": it is no line at all.
    else if (run.state.kind !== 'terminal' || run.state.outcome === 'completed') counts.unknown++;
  }
  // Same words as the CLI/monitor: what an accepted verdict rests on (law 1). Only tasks whose accepted verdict has criteria qualify.
  const evaluators = run.tasks.filter(task => task.resultBrief?.evaluation.verdict === 'accepted').flatMap(task => task.taskBrief?.criteria.map(row => row.evaluator) ?? []);
  const details = run.tasks.some(task => !task.resultBrief);
  return [fillTemplate(labels.completed, { run: shortId(run.runId), state: runStateText(run, labels), ...counts, rejected: details ? labels.unknown : counts.rejected }),
    ...runExitLines(run, labels.locale),
    ...(evaluators.length ? [fillTemplate(labels.acceptanceEvidence, { evidence: acceptanceEvidenceQualifier(evaluators, labels.locale) })] : []),
    // A5 #14: a worker call this terminal denied is named on the completed Run too (it never ran; the worker's claims about it are unverified).
    ...denied.map(row => t('terminal.jobs.parkedDenied', { tool: row.tool, approval: shortId(row.approvalId) }, labels.locale)),
    // F-W6: only the counts that are not zero (a long all-counts line wrapped as "unknown\n 0").
    ...(counts.patch + counts.awaiting > 0 ? [fillTemplate(labels.deliveryCounts, { parts: (['none', 'patch', 'awaiting', 'unknown'] as const).filter(part => counts[part] > 0).map(part => fillTemplate(labels.deliveryParts[part], { count: counts[part] })).join(', ') })] : counts.unknown > 0 ? [fillTemplate(labels.deliveryUnknown, { unknown: counts.unknown, run: shortId(run.runId) })] : []),
    ...(counts.patch + counts.awaiting > 0 ? [fillTemplate(cards && counts.patch === 0 ? labels.deliveryCard : labels.deliveryNext, { run: shortId(run.runId) })] : [])].join('\n');
}

/** A Run this session admitted, as last observed (active work strip); `sinceMs` is when this session registered it. */
export type TrackedRun = Readonly<{ run: RunView; sinceMs: number }>;

/** Session-only ownership: admission registers identity/state, snapshots supply authorized result data. */
export function useRunCompletion(input: { readonly limit: number | undefined; readonly labels: JobWindowLabels | undefined;
  readonly ledger: WorklineLedgerPorts | undefined; readonly pollMs: number; readonly refused: boolean;
  readonly push: (entries: readonly WorkLedgerEntry[]) => void; readonly errorText: (error: unknown) => string;
  /** A5 #11: the Run is settled for the conversation (its completion or failure park was said); the /do window of that Run steps aside. */
  readonly onSettled?: (runId: string) => void;
  /** A5 #14: the worker calls this terminal denied for a Run, named with its park. */
  readonly denied?: (runId: string) => readonly Readonly<{ tool: string; approvalId: string }>[];
  /** F-W3: an awaiting delivery opens its own card in this terminal. */ readonly deliveryCards?: boolean }) {
  const records = useRef(new Map<string, { revision: number; terminal: boolean; notified: boolean; run: RunView; sinceMs: number; parkedSince?: number }>());
  // TERMINAL-SABIT slice 2: the strip reads the same records; no second tracker, poll or authority.
  const [tracked, setTracked] = useState<readonly TrackedRun[]>([]);
  const publish = useCallback(() => setTracked(Object.freeze([...records.current.values()].map(record => Object.freeze({ run: record.run, sinceMs: record.sinceMs })))), []);
  const [generation, advance] = useState(0);
  const [pending, setPending] = useState(false), [denied, setDenied] = useState(false);
  const observe = useCallback((runs: readonly RunView[]) => {
    let changed = false;
    for (const run of runs) {
      const record = records.current.get(run.runId);
      if (!record || run.scopeId !== input.ledger?.scopeId || run.revision < record.revision) continue;
      const terminal = run.state.kind === 'terminal';
      if (terminal && !record.terminal && !record.notified && input.labels) {
        record.notified = true;
        input.push([systemSummaryEntry(runCompletionText(run, input.labels, input.denied?.(run.runId), input.deliveryCards)),
          ...(run.tasks.some(task => !task.resultBrief) ? [systemSummaryEntry(input.labels.detailsUnavailable, 'warning')] : [])]);
        input.onSettled?.(run.runId);
      }
      const park = input.labels && run.state.kind === 'parked' && record.parkedSince !== run.state.since ? runParkText(run, input.labels, input.denied?.(run.runId)) : null;
      if (park && run.state.kind === 'parked') { record.parkedSince = run.state.since; input.push([systemSummaryEntry(park, 'warning')]); input.onSettled?.(run.runId); }
      if (run.revision !== record.revision || terminal !== record.terminal || run !== record.run) changed = true;
      record.revision = run.revision; record.terminal = terminal; record.run = run;
    }
    setPending([...records.current.values()].some(record => !record.notified));
    if (changed) publish();
  }, [input.labels, input.ledger?.scopeId, input.push, input.onSettled, input.denied, publish]);
  const register = useCallback((run: RunView) => {
    if (!input.labels || !input.limit || run.scopeId !== input.ledger?.scopeId || records.current.has(run.runId)) return;
    if (records.current.size >= input.limit) {
      const finished = [...records.current].find(([, record]) => record.notified);
      if (finished) records.current.delete(finished[0]);
      else {
        input.push([systemSummaryEntry(fillTemplate(input.labels.trackingFull, { run: run.runId, limit: input.limit }), 'warning')]);
        return;
      }
    }
    // An admission may race with completion; first authorized inspection still announces it once.
    records.current.set(run.runId, { revision: run.revision, terminal: false, notified: false, run, sinceMs: Date.now() });
    setPending(true); advance(value => value + 1); publish();
  }, [input.labels, input.limit, input.ledger?.scopeId, input.push, publish]);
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
  /** Whether this session already said the Run's completion or failure park (the /do window is then not shown stale). */
  const settled = useCallback((runId: string) => { const record = records.current.get(runId); return !!record && (record.notified || record.parkedSince !== undefined); }, []);
  return { register, observe, generation, tracked, dismiss, settled };
}
