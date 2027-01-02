import { redactSensitive, terminalSafeText, t, type Locale } from '#platform/index.js';
import type { TaskBrief, ResultBrief, RunView } from '#engine/index.js';
import type { WorkerFinalReport } from '#domain/index.js';
import { acceptanceEvidenceQualifier } from '#surfaces/core/cli-human/index.js';
import { deliveryLabel, taskPhaseLabel, notAcceptedLabel, reportAbsentText, verdictLabel } from './labels.js';
const safe = (text: string) => redactSensitive(terminalSafeText(text));
const MEMORY_PART = /^memory-[a-f0-9]{16}$/u;
/** F2-6: a generated hex id inside a human line (a profile's digest tail, a sha256, a delivery ref) shows its 8-character head; commands keep theirs whole. */
const short = (text: string) => text.replace(/[0-9a-f]{32,}/giu, hex => hex.slice(0, 8));
type Acceptance = RunView['tasks'][number]['acceptance'];
type Job = Readonly<{ scope: string; run: string }>;
/** The current evaluation owns the decision. A worker claim alone never makes a revision request. */
export function revisionRequest(acceptance: Acceptance) {
  if (acceptance?.outcome !== 'awaiting-decision') return;
  return revisionEvidence(acceptance);
}
function revisionEvidence(acceptance: Acceptance) {
  if (!acceptance?.review || !acceptance.evaluationId) return;
  const refs = acceptance.results?.find(row => row.verdict === 'unknown' && row.evidenceReferences?.some(ref => ref.id === 'revision-reason'))?.evidenceReferences;
  return refs?.find(ref => ref.id === 'reviewed-output');
}
export function authorReviewLines(run: RunView, task: RunView['tasks'][number], locale: Locale) {
  if (task.phase !== 'accepted') return [];
  const reviewer = run.tasks.find(row => row.acceptance?.review?.authorId === task.id);
  if (!reviewer) return [];
  const title = t('agent.review.title', {}, locale);
  if (reviewer.resultBrief && revisionEvidence(reviewer.acceptance)) return [title + ' · ' + t('agent.review.revision', {}, locale)];
  if (['accepted', 'failed', 'cancelled', 'skipped'].includes(reviewer.phase)) return [title + ' · ' + taskPhaseLabel(reviewer.phase, locale)];
  return [reviewer.resultBrief && reviewer.phase === 'awaiting-decision' ? t('agent.review.hold', {}, locale) : t('agent.review.pending', {}, locale)];
}
export function revisionText(acceptance: Acceptance, result: ResultBrief | undefined, job: Job, locale: Locale) {
  const candidate = revisionRequest(acceptance);
  if (!candidate || !result) return;
  const claim = result.report?.status === 'reported' ? result.report.report.review : null;
  const reason = claim?.verdict === 'revise' && claim.outputDigest === candidate.digest ? claim.reason?.replace(/\s+/gu, ' ').trim() : null;
  return [t('agent.review.revision', {}, locale), reason ? t('agent.review.reason', { reason: safe(reason) }, locale) : t('agent.review.reasonMissing', {}, locale),
    t('agent.review.stopped', job, locale)].join(' · ');
}
/** PRE-1 B3: an `accepted` verdict names what it rests on (one shared label); callers that print it separately skip theirs when this is true. */
export const briefQualifiesAcceptance = (task: TaskBrief | undefined, verdict: ResultBrief['evaluation']['verdict']) => verdict === 'accepted' && !!task?.criteria.length;
export function evaluationText(task: TaskBrief | undefined, evaluation: ResultBrief['evaluation'], locale: Locale, report?: ResultBrief['report']): string {
  return t('monitor.human.evaluation', { verdict: verdictLabel(evaluation.verdict, locale) }, locale)
    + (briefQualifiesAcceptance(task, evaluation.verdict) ? ` · ${acceptanceEvidenceQualifier(task!.criteria.map(row => row.evaluator), locale)}` : '')
    + (evaluation.reason ? ` · ${notAcceptedLabel(evaluation.reason, locale, report)}` : '');
}
/** The worker's own final report as claim lines (worker detail, run inspect and the transcript view; F2-6: never the raw JSON in human text). */
export function reportClaimLines(report: WorkerFinalReport, openIssues: readonly string[] | null | undefined, locale: Locale): string[] {
  const checks = { passed: t('monitor.human.passed', {}, locale), failed: t('monitor.human.failed', {}, locale),
    'not-run': t('monitor.human.notRun', {}, locale), unknown: t('monitor.human.unknown', {}, locale) }, none = t('monitor.brief.noneReported', {}, locale);
  return [t('monitor.brief.claim', { value: safe(report.summary) }, locale), t('monitor.brief.claimFiles', { value: report.changedFiles.map(safe).join(', ') || none }, locale),
    ...report.checks.map(check => t('monitor.brief.claimCheck', { command: safe(check.command), outcome: checks[check.outcome] }, locale)),
    t('monitor.brief.openIssues', { value: openIssues?.map(safe).join('; ') || none }, locale)];
}
/** Shared EN/TR wording for worker detail and run inspect. Labels never turn worker reports into evaluation evidence. */
/** `ids` (BeUser M-33) fills the restore command of a set-aside result; without them its placeholders stay. */
export function renderBriefLines(task: TaskBrief | undefined, result: ResultBrief | undefined, locale: Locale, ids?: Readonly<{ scope: string; run: string; task: string }>, acceptance?: Acceptance): string[] {
  const missing = t('monitor.brief.missing', {}, locale);
  const lines: string[] = [];
  if (task) {
    const review = task.task && task.criteria.length === 1 && task.criteria[0]?.evaluator.id === 'independent-review' && task.criteria[0].evaluator.version === 1;
    lines.push(t('monitor.brief.task', { value: review ? t('agent.review.title', {}, locale) : task.task ? safe(task.task) : missing }, locale),
      t('monitor.brief.scope', { value: task.scopePaths ? task.scopePaths.map(safe).join(', ') : missing }, locale),
      t('monitor.brief.acceptance', { value: review ? t('agent.review.evidence', {}, locale) : task.acceptance ? safe(task.acceptance) : missing }, locale),
      t('monitor.brief.profile', { value: task.profile ? short(`${safe(task.profile.id)}@${task.profile.version}`) : missing }, locale),
      t('monitor.brief.model', { value: task.model ? `${safe(task.model.channelId)}/${safe(task.model.modelId)}` : missing }, locale),
      ...(task.workerCli ? [t('monitor.brief.workerCli', { version: task.workerCli.cliVersion ?? missing,
        source: task.workerCli.source === 'measured' ? t('monitor.brief.measured', {}, locale)
          : task.workerCli.source === 'recorded' ? t('monitor.brief.recorded', {}, locale) : t('monitor.brief.unrecorded', {}, locale) }, locale)] : []),
      ...task.cliSkips?.rows.map(row => {
        const model = safe(row.modelId), next = task.cliSkips!.subscription ? t('worker.updateCli', {}, locale) : t('worker.updateImage', {}, locale);
        if (!('source' in row)) return t('monitor.brief.cliSkipLegacy', { model, next }, locale);
        const source = row.source === 'measured' ? t('monitor.brief.measured', {}, locale) : t('monitor.brief.recorded', {}, locale);
        return t('monitor.brief.cliSkip', { model, version: row.cliVersion ?? t('monitor.brief.unrecorded', {}, locale), source,
          minimum: row.minCliVersion, next }, locale);
      }) ?? [],
      task.effort ? t('monitor.brief.effort', { value: safe(task.effort) }, locale) : t('monitor.brief.effortDefault', {}, locale), // B4 F5: none requested is not a missing record
      t('monitor.brief.context', { value: task.contextRefs.length ? task.contextRefs.map(ref => short(`${safe(ref.id)}@${ref.version} (${ref.sha256})`)).join(', ') : missing }, locale));
    // S4B-5: the memory part frozen at admission (only when one was sent), recognised by the id admission gives it (a template's own part could share the prefix).
    const memory = task.contextRefs.filter(ref => MEMORY_PART.test(ref.id));
    if (memory.length) lines.push(t('inspect.context.memory', { value: memory.map(ref => short(`${safe(ref.id)}@${ref.version} (${ref.sha256})`)).join(', ') }, locale));
    for (const criterion of task.criteria) lines.push(t('monitor.brief.criterion', { id: safe(criterion.id), value: review ? t('agent.review.evidence', {}, locale) : safe(criterion.description), evaluator: `${safe(criterion.evaluator.id)}@${criterion.evaluator.version}` }, locale));
  }
  if (result) {
    const revision = ids && revisionText(acceptance, result, ids, locale);
    lines.push(revision ? t('monitor.human.evaluation', { verdict: revision }, locale) : evaluationText(task, result.evaluation, locale, result.report));
    const report = result.report?.status === 'reported' ? result.report.report : null;
    if (result.secretRefusal) lines.push(t('security.workerRefusal', result.secretRefusal, locale));
    else if (report) lines.push(...reportClaimLines(report, result.openIssues, locale));
    // F-W5: no report record yet while the task is not evaluated is a Run still working, not a missing or unreadable report.
    else if (!result.report && (result.evaluation.verdict === null || result.evaluation.verdict === 'pending')) lines.push(t('monitor.human.reportPending', {}, locale));
    else lines.push(reportAbsentText(result.report, locale), t('monitor.brief.openIssues', { value: missing }, locale));
    // A5 #16, B4 F5: the settled delivery once: the latest receipt by stage (the aggregate), not the candidate step it came through.
    const receipts = result.runDelivery ? [result.runDelivery] : [], landed = ['delivered', 'adopted'].includes(result.runDelivery?.state ?? '');
    for (const receipt of receipts) lines.push(t('monitor.brief.runReceipt', { state: deliveryLabel(receipt.state, locale), command: receipt.commandId ? short(safe(receipt.commandId)) : missing,
      target: receipt.targetRef ? short(safe(receipt.targetRef)) : missing, commit: receipt.commit ? short(receipt.commit) : missing }, locale));
    if (result.failedTests) {
      lines.push(t('monitor.brief.failedTests', { count: result.failedTests.count, shown: result.failedTests.names.length, names: result.failedTests.names.map(safe).join('; ') }, locale));
      if (result.failedTests.count > result.failedTests.names.length) lines.push(t('monitor.brief.failedTestsMore', { more: result.failedTests.count - result.failedTests.names.length }, locale));
    }
    const outlook = result.deliveryOutlook === 'none' ? t('monitor.brief.deliveryNone', {}, locale) : result.deliveryOutlook === 'patch-not-prepared' ? t('monitor.brief.deliveryPatchNotPrepared', {}, locale)
      : result.deliveryOutlook === 'awaiting-delivery' && result.setAside ? t('monitor.brief.deliverySetAside', ids ? { scope: safe(ids.scope), run: short(safe(ids.run)), task: safe(ids.task) } : { scope: '<scope>', run: '<run>', task: '<task>' }, locale)
      // A4: an accepted, undelivered result names /deliver and a filled read-only review command (the CLI also opens one-step delivery).
      : result.deliveryOutlook === 'awaiting-delivery' ? (ids ? t('monitor.brief.deliveryAwaitingNext', { scope: safe(ids.scope), run: short(safe(ids.run)), task: safe(ids.task) }, locale) : t('monitor.brief.deliveryAwaiting', {}, locale)) : null;
    if (result.dismissalUnread && !receipts.length) lines.push(t('monitor.brief.dismissalUnread', { code: result.dismissalUnread }, locale));
    lines.push(landed ? t('monitor.brief.attributionLanded', {}, locale) : receipts.length ? t('monitor.brief.attribution', {}, locale) : outlook ?? t('monitor.brief.deliveryMissing', {}, locale));
  }
  return lines;
}
