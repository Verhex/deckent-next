import { z } from 'zod';
import { sameAttemptIdentity, readWorkerFinalReport, summarizeWorkerEvents, workerEventSchema, type WorkerFinalReport, type WorkerEvent } from '#domain/index.js';
import { t, resolveLocale, redactWorkText, type KnownSecretSnapshot, redactSensitive, terminalSafeText, type Locale } from '#platform/index.js';
import { parseRetainedOutputEnvelope, summarizeMonitorEvent, workspacePatchSchema, type MonitorWorkerContent } from '#engine/index.js';
import type { FileArtifactStore } from '#adapters/core/file-artifacts/index.js';
import type { MonitorAttemptFiles } from './reader.js';

/** H1 bounds are display limits, not worker or product capacity ceilings. All reads follow the caller's read-output gate. */
import limits from './display-limits.json' with { type: 'json' };
const { maxArtifactBytes: MAX_BYTES, maxExcerpts: MAX_EXCERPTS, maxFiles: MAX_FILES } = limits;
// Preflight emits only this record. Reject partial output, extra prose and arbitrary worker claims.
const preflightExit = z.strictObject({ schemaVersion: z.literal(1), kind: z.literal('native-coding-exit'), code: z.literal(78),
  signal: z.null(), outputBytes: z.literal(0), failure: z.literal('preflight'), versionMismatch: z.literal(true).optional() });
function preflightFailure(stdout: string): MonitorWorkerContent['preflight'] {
  try {
    const exit = preflightExit.safeParse(JSON.parse(stdout));
    if (exit.success) return exit.data.versionMismatch ? 'version' : 'failed';
  } catch { /* Other workers may write plain text. */ }
  return undefined;
}
const scrub = (text: string) => redactSensitive(terminalSafeText(text));
function scrubReport(report: WorkerFinalReport, known?: KnownSecretSnapshot) {
  const safe = (value: string) => redactWorkText(terminalSafeText(value), known);
  report.summary = safe(report.summary);
  report.changedFiles = report.changedFiles.map(safe);
  report.checks = report.checks.map(check => ({ ...check, command: safe(check.command), ...(check.checkId === undefined ? {} : { checkId: safe(check.checkId) }) }));
  report.openIssues = report.openIssues.map(safe);
  if (report.review?.reason) report.review.reason = safe(report.review.reason);
  if (report.sharedNotes) report.sharedNotes = report.sharedNotes.map(safe);
  if (report.exit) report.exit = { ...report.exit, question: safe(report.exit.question) };
  if (report.handoff) {
    const note = report.handoff;
    report.handoff = { ...note, summary: safe(note.summary), openQuestions: note.openQuestions.map(safe),
      ...(note.toTask && { toTask: safe(note.toTask) }), artifacts: note.artifacts.map(item => ({ ...item, name: safe(item.name) })) };
  }
}
type ArtifactContent = Partial<MonitorWorkerContent>;
const cache = new Map<string, ArtifactContent>();
/** Only successful, already-scrubbed projections are retained. Copies isolate callers without re-reading or re-parsing artifact bytes. */
async function readArtifact(files: MonitorAttemptFiles, namespace: string, kind: 'events' | 'patch' | 'output', read: () => Promise<ArtifactContent>, secrets?: KnownSecretSnapshot): Promise<ArtifactContent> {
  const receipt = files[kind]!, id = files.identity;
  const key = files.finished && files.sealed && !files.open ? JSON.stringify([namespace, kind,
    id.scopeId, id.runId, id.taskId, id.attemptId, id.layoutRevision, id.generation,
    receipt.schemaVersion, receipt.scopeId, receipt.digest, receipt.byteLength]) : undefined;
  const cached = key === undefined ? undefined : cache.get(key);
  const content = cached ? structuredClone(cached) : await read();
  // Current configured values may postdate the cached projection. Keep evidence digests unchanged.
  if (content.finalReport?.status === 'reported') scrubReport(content.finalReport.report, secrets);
  if (key !== undefined && content.transcript?.state !== 'unavailable' && content.patch?.state !== 'unavailable' && content.finalReport?.status !== 'unavailable') {
    cache.delete(key);
    if (cache.size >= limits.maxCachedArtifacts) cache.delete(cache.keys().next().value!);
    cache.set(key, cached ?? structuredClone(content));
  }
  return content;
}

export const emptyWorkerContent = (state: 'missing' | 'denied' | 'unavailable'): MonitorWorkerContent => ({
  transcript: { state, excerpt: [], truncated: false }, patch: { state, files: [], fileCount: null, truncated: false, baseCommit: null }, finalReport: null,
});
/** The same count-only observation words on sealed excerpts and live/failed recent events. */
export function summarizeMonitorWorkerEvent(event: WorkerEvent, locale: Locale) {
  if (event.kind !== 'cli.observation') return summarizeMonitorEvent(event, locale);
  const plugins = event.observation.builtinPlugins;
  return { kind: event.kind, summary: t('cli.task.transcript.observation', { facts: [
    ...(plugins ? [t('cli.task.transcript.pluginCount', { count: plugins.names.length + plugins.omitted }, locale)] : []),
    // N0 (ruling 3775): the worker's own sentence, not the call notice; whether deckent stopped this worker is not in the record.
    ...(event.observation.paidExtraUsage?.kind === 'overage' ? [t('cli.task.transcript.paidLimit', {}, locale)] : []),
  ].join(' · ') }, locale) };
}
/** Only a retained, identity-bound artifact proves a patch/result. The caller gates every read, including hits, through read-output.
 * Production namespaces identify the installation's artifact root and read budget. Sealed reports remain claims, not evaluation. */
export async function readMonitorWorkerContent(artifacts: ReturnType<typeof FileArtifactStore.reader>, files: MonitorAttemptFiles, namespace = '', locale: Locale = resolveLocale(), known?: KnownSecretSnapshot): Promise<MonitorWorkerContent> {
  const result: { -readonly [K in keyof MonitorWorkerContent]: MonitorWorkerContent[K] } = { ...emptyWorkerContent('missing') };
  const eventsReceipt = files.events, patchReceipt = files.patch, outputReceipt = files.output;
  // The close owner's failure row is a not-verified transcript, never a sealed excerpt.
  if (!eventsReceipt && files.unverified) result.transcript = { state: 'unverified', excerpt: [], truncated: false };
  if (eventsReceipt) {
    try {
      Object.assign(result, await readArtifact(files, `${namespace}:${locale}`, 'events', async () => {
        if (eventsReceipt.byteLength > MAX_BYTES) throw new Error();
        const events = new TextDecoder('utf-8', { fatal: true }).decode(await artifacts.read(files.identity.scopeId, eventsReceipt))
          .split('\n').filter(Boolean).map(line => workerEventSchema.parse(JSON.parse(line)));
        const transcript = { state: 'sealed' as const, excerpt: events.slice(-MAX_EXCERPTS).map(event => {
          const item = summarizeMonitorWorkerEvent(event, locale); return { ...item, summary: scrub(item.summary) }; }), truncated: events.length > MAX_EXCERPTS };
        const usage = summarizeWorkerEvents(events);
        return { transcript, usage: { ...usage, filesTouched: usage.filesTouched.map(scrub), model: usage.model === null ? null : scrub(usage.model),
          models: usage.models?.map(scrub) ?? null, costBasis: usage.costBasis === null ? null : scrub(usage.costBasis),
          quota: usage.quota.map(value => ({ ...value, window: scrub(value.window) })), modelVerification: usage.modelVerification ? { ...usage.modelVerification, unexpected: usage.modelVerification.unexpected.map(scrub) } : null }, usageEvidence: 'sealed',
          tokenUsageRecorded: usage.tokenUsageRecorded === true };
      }));
    } catch { result.transcript = { state: 'unavailable', excerpt: [], truncated: false }; result.usageEvidence = 'unavailable'; result.tokenUsageRecorded = false; }
  }
  if (patchReceipt) {
    try {
      Object.assign(result, await readArtifact(files, namespace, 'patch', async () => {
        if (patchReceipt.byteLength > MAX_BYTES) throw new Error();
        const patch = workspacePatchSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await artifacts.read(files.identity.scopeId, patchReceipt))));
        if (!sameAttemptIdentity(patch.identity, files.identity)) throw new Error();
        return { patch: { state: 'recorded', files: patch.changes.slice(0, MAX_FILES).map(change => scrub(change.path)), fileCount: patch.changes.length,
          truncated: patch.changes.length > MAX_FILES, baseCommit: patch.baseCommit } };
      }));
    } catch { result.patch = { state: 'unavailable', files: [], fileCount: null, truncated: false, baseCommit: null }; }
  }
  if (outputReceipt) {
    try {
      Object.assign(result, await readArtifact(files, namespace, 'output', async () => {
        if (outputReceipt.byteLength > MAX_BYTES) throw new Error();
        const output = parseRetainedOutputEnvelope(await artifacts.read(files.identity.scopeId, outputReceipt), files.identity);
        const preflight = files.failed && output.completeness === 'complete' && preflightFailure(output.stdout);
        return { ...(preflight && { preflight }), finalReport: readWorkerFinalReport(output.stdout) };
      }, known));
    } catch { result.finalReport = { schemaVersion: 1, kind: 'native-worker-report', status: 'unavailable', reason: 'invalid' }; }
  }
  return result;
}
