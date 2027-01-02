import { workTextProtection } from '#composition/core/secrets/index.js';
import type { RunSnapshot, VerifiedPrincipal } from '#domain/index.js';
import { getConfigKnownSecrets, hasSecret, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS, type Environment, type ResolvedConfig } from '#platform/index.js';
import { GitQueueTarget, readMonitorRunResults } from '#adapters/index.js';
import { runViewSchema, type TaskBrief, type ResultBrief, type DispatchIdentityAuthorization, type RunObservation, type RunView } from '#engine/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';

/** Inspection and evaluation share report/delivery observation and the same per-attempt output authority. */
export async function observeConfiguredRunResults(config: ResolvedConfig, env: Environment | undefined, run: RunView,
  principal: VerifiedPrincipal, policy: DispatchIdentityAuthorization, retained?: RunSnapshot, dismissed?: (limit: number) => Promise<ReadonlySet<string>>, observe?: (value: RunObservation) => void, hidden?: RunView['workTextHidden']): Promise<RunView> {
  let deliveryStatus: RunView['deliveryStatus'];
  const briefs = await readMonitorRunResults(config, env, run, run, async identity => {
    try { await policy.authorizeIdentity('read-output', identity, principal); return true; }
    catch (error) {
      if (isAuthorizationRefusal(queryFailure(error).code, { include: PERSON_AUTHORIZATION_REFUSALS })) return false;
      throw error;
    }
  }, retained, dismissed, observe, status => { deliveryStatus = status; });
  const deliveryRefusal = run.proposal?.delivery && GitQueueTarget.targetRefusal(run.proposal.delivery.target);
  return protectRunText({ ...run, ...(deliveryRefusal && { deliveryRefusal }), ...(deliveryStatus ? { deliveryStatus } : {}) }, { config, hidden }, briefs);
}

/** Also used on the control-only read and command replies, which carry no additional output authority. */
export function protectRunText(run: RunView, { config, hidden }: { config: ResolvedConfig; hidden?: RunView['workTextHidden'] },
  briefs?: ReadonlyMap<string, ResultBrief>): RunView {
  const { safe, criterion, brief, resultOf } = workViewMask({ config, hidden });
  const tasks = run.tasks.map(task => {
    const { resultBrief, taskBrief, ...view } = task;
    const result = briefs ? briefs.get(task.id) : resultBrief;
    const decision = task.decision;
    return { ...view, ...(taskBrief && { taskBrief: brief(taskBrief) }), ...(decision?.question && { decision: { ...decision, question: safe(decision.question) } }),
      ...(result && { resultBrief: resultOf(result) }) };
  });
  return runViewSchema.parse({ ...run, ...(hidden && { workTextHidden: hidden }), criteria: run.criteria.map(criterion), tasks });
}

/** A single mask per admitted installation read, outside the monitor's cross-poll ledger memo. */
export async function monitorWorkMask(...args: Parameters<typeof workTextProtection>) {
  return workViewMask(await workTextProtection(...args));
}
function workViewMask({ config, hidden }: { config: ResolvedConfig; hidden?: RunView['workTextHidden'] }) {
  // A configured value may postdate the job. Mask only work text on read, preserving stored evidence and identifiers.
  const known = getConfigKnownSecrets(config);
  const safe = (text: string) => hidden || hasSecret(text, known, 'work') ? '[REDACTED]' : text;
  const criterion = <T extends { description: string }>(item: T) => ({ ...item, description: safe(item.description) });
  const brief = (taskBrief: TaskBrief) => ({ ...taskBrief, task: taskBrief.task && safe(taskBrief.task), acceptance: taskBrief.acceptance && safe(taskBrief.acceptance),
    ...(taskBrief.title && { title: safe(taskBrief.title) }), scopePaths: taskBrief.scopePaths?.map(safe) ?? null, criteria: taskBrief.criteria.map(criterion) });
  const containsValue = (field: unknown): boolean => typeof field === 'string' ? known.spans(field).length > 0
    : !!field && typeof field === 'object' && Object.values(field).some(containsValue);
  const resultOf = (result: ResultBrief) => hidden || containsValue(result.report) ? hideResult(result) : result;
  return { safe, criterion, brief, resultOf, hidden };
}
function hideResult(result: ResultBrief): ResultBrief {
  const mask = '[REDACTED]', { report, failedTests, secretRefusal } = result;
  const claim = report?.status === 'reported' && report.report;
  return { ...result, openIssues: result.openIssues?.map(() => mask) ?? null,
    ...(failedTests && { failedTests: { ...failedTests, names: failedTests.names.map(() => mask) } }),
    ...(secretRefusal && { secretRefusal: { ...secretRefusal, paths: mask } }),
    ...(claim && { report: { ...report, report: { schemaVersion: 1, summary: mask, changedFiles: claim.changedFiles.map(() => mask),
      checks: claim.checks.map(({ outcome, role }) => ({ outcome, role, command: mask })), openIssues: claim.openIssues.map(() => mask),
      ...(claim.review && { review: { ...claim.review, reason: mask } }), ...(claim.exit && { exit: { ...claim.exit, question: mask } }) } } }) };
}
