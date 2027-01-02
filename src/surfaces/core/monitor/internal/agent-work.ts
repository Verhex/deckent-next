import { t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { AGENT_CATALOG_LIMITS } from '#domain/index.js';
import type { AgentStatsQuery, AgentStatsView, ObservedStats } from '#engine/index.js';
import { formatClock, safeCell } from '#surfaces/core/cli-human/index.js';
import { blockerLabel, taskPhaseLabel } from './labels.js';

export type AgentStatsReader = (root: string, query: AgentStatsQuery, options: ConfigLoadOptions) => Promise<AgentStatsView>;

export const validPage = (value: string) => /^[1-9]\d*$/u.test(value) && Number(value) <= Math.floor(Number.MAX_SAFE_INTEGER / AGENT_CATALOG_LIMITS.pageMax);
export const milestones = (stats: ObservedStats, locale: Locale) =>
  stats.reviewsCompleted !== undefined ? t('agentwork.reviewCounts', { ran: stats.ran, completed: stats.reviewsCompleted }, locale)
    : t('agentwork.counts', { ran: stats.ran, verified: stats.verified, delivered: stats.delivered }, locale);
type Task = AgentStatsView['work'][number];
function waitText(wait: NonNullable<Task['wait']>, locale: Locale) {
  const { code, detail, deadlineMs } = wait;
  const reason = code === 'awaiting-approval' ? t('agentwork.approval', {}, locale)
    : detail === 'approval-unavailable' ? t('agentwork.approvalUnavailable', {}, locale)
    : detail === 'quota-exhausted' || detail === 'quota-ask' || detail === 'quota-reset-unknown' ? t('agentwork.quota', {}, locale)
    : detail === 'worker-check-unknown' ? t('monitor.decision.workerCheckUnknown', {}, locale)
    : detail === 'evaluation-not-ready' || detail === 'evaluation-unknown' || detail === 'unresolved-effect' ? blockerLabel(detail, locale)
    : detail === 'needs-input' ? t('agentwork.input', {}, locale)
    : detail === 'operator-hold' ? t('agentwork.hold', {}, locale)
    : detail === 'dependency-failed' ? t('agentwork.dependency', {}, locale)
    : detail === 'not-before' ? t('agentwork.scheduled', {}, locale)
    : detail === 'run-capacity' ? t('agentwork.capacity', {}, locale)
    : code === 'none' ? t('agentwork.queued', {}, locale) : blockerLabel(code, locale);
  if (wait.dependency) return [reason, safeCell(wait.dependency)].join(' · ');
  return deadlineMs === null ? reason : t('agentwork.until', { reason, time: formatClock(deadlineMs, locale) }, locale);
}
export function workClassText(id: string, locale: Locale) {
  switch (id) {
    case 'small': return t('agentwork.class.small', {}, locale);
    case 'feature': return t('agentwork.class.feature', {}, locale);
    case 'review': return t('agentwork.class.review', {}, locale);
    case 'architecture': return t('agentwork.class.architecture', {}, locale);
    case 'design': return t('agentwork.class.design', {}, locale);
    case 'security-critical': return t('agentwork.class.security', {}, locale);
    case 'test': return t('agentwork.class.test', {}, locale);
    default: return safeCell(id);
  }
}
function workLine(row: Task, locale: Locale) {
  const { agent } = row;
  const who = agent ? t('agentwork.assigned', { id: safeCell(agent.agentId), revision: agent.revision,
    reason: agent.reason === 'active-agent' ? t('agentwork.active', {}, locale) : t('agentwork.candidate', {}, locale),
    position: agent.position + 1, eligible: agent.eligible }, locale) : t('agentwork.unassigned', {}, locale);
  const status = row.reviewCompleted ? [t('agentwork.completed', {}, locale), ...(row.revisionRequested ? [t('agent.review.revision', {}, locale)] : [])].join(' · ')
    : row.phase === 'accepted' ? row.verified ? t('agentwork.verified', {}, locale)
    : row.verificationRead ? t('agentwork.unverified', {}, locale) : t('agentwork.verificationUnread', {}, locale) : taskPhaseLabel(row.phase, locale);
  return [t('agentwork.task', { order: row.order, run: safeCell(row.runId), task: safeCell(row.taskId), workClass: workClassText(row.workClass ?? row.kind, locale) }, locale),
    ...(row.review ? [t('agent.review.title', {}, locale)] : row.title ? [safeCell(row.title, undefined, true)] : []), who, ...(row.phase === 'pending' && row.wait ? [] : [status]), ...(row.wait ? [waitText(row.wait, locale)] : []),
    ...(row.rolledBack ? [t('agentwork.rolledBack', {}, locale)] : row.delivered ? [t('agentwork.delivered', {}, locale)] : [])].join(' · ');
}
export function workLines(view: AgentStatsView, locale: Locale, compact = true) {
  const lines = [t('agentwork.title', { page: view.page, time: formatClock(view.asOfMs, locale) }, locale)];
  if (view.catalogIssue === 'key-unavailable') lines.push(t('agentwork.keyUnavailable', {}, locale));
  if (view.catalogIssue === 'integrity') lines.push(t('agentwork.integrity', {}, locale));
  if (view.unreadable) lines.push(t('agentwork.unreadable', {}, locale));
  if (view.scanLimited) lines.push(t('agentwork.scanLimited', {}, locale));
  if (view.hidden) lines.push(t('agentwork.hidden', {}, locale));
  for (const run of view.pendingPlans ?? []) lines.push(t('agentwork.plan', { run: safeCell(run) }, locale));
  if (!view.pendingPlans?.length && !view.work.length) lines.push(t('agentwork.empty', {}, locale));
  lines.push(...view.work.map(row => workLine(row, locale)));
  if (compact) {
    for (const agent of view.agents) for (const key of agent.keys) lines.push(`${safeCell(agent.agentId)}@${key.revision} · ${workClassText(key.workClass, locale)} · ${milestones(key.stats, locale)}`);
    if (view.workClasses.length) lines.push(t('agentstats.workClasses', {}, locale), ...view.workClasses.map(row => `${workClassText(row.workClass, locale)} · ${milestones(row.stats, locale)}`));
    if (view.rows.truncated) lines.push(t('agentstats.truncated', {}, locale));
  }
  if (view.nextPage) lines.push(t('agentwork.next', { page: view.nextPage }, locale));
  return lines;
}
export async function agentWorkLines(inspect: AgentStatsReader | undefined, root: string, scopeId: string, options: ConfigLoadOptions, locale: Locale, args: string) {
  const page = args.trim() || '1';
  if (!validPage(page)) return [t('agentwork.usage', {}, locale)];
  if (!inspect) return [t('agentwork.unavailable', {}, locale)];
  const view = await inspect(root, { schemaVersion: 1, scopeId, page: Number(page), limit: AGENT_CATALOG_LIMITS.workPageSize }, options);
  return workLines(view, locale);
}
