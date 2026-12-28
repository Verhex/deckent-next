import preview from './preview.json' with { type: 'json' };
import type { Readable, Writable } from 'node:stream';
import { ErrorRegistry, getConfigFieldDefault, redactForRecord, shortId, t, type Locale, messageText } from '#platform/index.js';
import { askAnswerLine, displayId } from '#surfaces/core/cli-human/index.js';
import { consentCarriesText, permitCarriesText } from './permit-held.js';
import type { EffectAnswer, EffectConfirmationView, QueueConsent, TargetBatchExecution, TargetQueueView } from '#engine/index.js';
const word = (key: string, locale: Locale) => messageText(key, locale) ?? key;
const text = (value: string) => redactForRecord(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
/** The card's operation words: a working-tree rollback puts files back, an adoption rollback moves a branch back (F2-9: no "adoption" jargon). */
export function deliveryOperationLabel(operation: EffectConfirmationView['operation'], locale: Locale): string {
  return operation === 'deliver-integration' ? t('cli.help.action.integration-deliver', {}, locale) : operation === 'rollback-working-tree' ? t('cli.task.delivery.operation.rollbackFiles', {}, locale)
    : operation === 'rollback-integration' ? t('cli.task.delivery.operation.rollbackAdoption', {}, locale) : t('cli.help.action.integration-adopt', {}, locale);
}
/** The exact card's lines. Generated ids (the Run, the commits) show their 8-character head here; the confirmation binds the full values (F2-9). */
export function deliveryCardText(view: EffectConfirmationView, locale: Locale, files: readonly string[], omitted: number, clean: (value: string) => string = text): string {
  const [title = '', ...rest] = t('cli.task.delivery.card', { operation: deliveryOperationLabel(view.operation, locale),
    title: clean(view.title), run: clean(shortId(view.runId)), task: clean(view.taskId), ref: view.changes ? t('cli.task.delivery.files', {}, locale) : clean(view.resource),
    from: clean(shortId(view.from)), to: clean(shortId(view.to)), count: view.files.length,
    changed: view.files.length === 1 ? t('cli.task.delivery.fileCountOne', {}, locale) : t('cli.task.delivery.fileCount', { count: view.files.length }, locale), added: view.added, removed: view.removed, files: files.map(clean).join('\n'), omitted }, locale).split('\n');
  return [title, ...permitCarriesText(view.carries, locale).map(clean), ...rest].join('\n'); // under the title, so a short screen shows it first
}
/** One window, one explicit y or n. The time running out is `expired`; EOF, cancellation, blank input and any other text are `closed`: no answer. The question names what a yes does. */
export async function askDeliveryConfirmation(view: EffectConfirmationView, locale: Locale,
  input: Readable = process.stdin, output: Writable = process.stderr, control: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {}): Promise<EffectAnswer> {
  if (!(input as { isTTY?: boolean }).isTTY) throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED');
  const card = deliveryCardText(view, locale, view.files.slice(0, preview.maxFiles), Math.max(0, view.files.length - preview.maxFiles)) + '\n';
  return askLine(card, locale, input, output, control, view.operation === 'rollback-working-tree' ? t('cli.task.delivery.prompt.rollbackFiles', {}, locale)
    : view.operation === 'deliver-integration' && view.changes ? t('cli.task.delivery.prompt.files', {}, locale) : undefined);
}
/** `summary`: TESLIM-KARTI-OZET lines written ABOVE the exact card (the card and its digest stay unchanged); a consent card never carries a shadow line. */
export async function askQueueConfirmation(view: Omit<QueueConsent, 'capability'>, locale: Locale,
  input: Readable = process.stdin, output: Writable = process.stderr, control: { readonly timeoutMs?: number; readonly signal?: AbortSignal; readonly summary?: readonly string[] } = {}): Promise<EffectAnswer> {
  if (!(input as { isTTY?: boolean }).isTTY) throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED');
  const card = [...consentCarriesText(view, locale).map(text), ...(control.summary ?? []).map(text), renderQueueConsent(view, locale)].join('\n') + '\n';
  // The adoption card moves a branch: its question says so; publication keeps the reference-write question.
  return askLine(card, locale, input, output, control, view.operation === 'adopt' ? t('queue.confirm.adoptPrompt', { branch: text(view.target.id) }, locale) : undefined);
}
export function renderQueueConsent(view: Omit<QueueConsent, 'capability'>, locale: Locale): string {
  return t('queue.confirm.card', { operation: word(`queue.confirm.${view.operation}`, locale),
    targetLabel: word(view.display.labelKey, locale), target: text(view.target.id), digest: view.digest, expires: new Date(view.expiresAt).toISOString(), count: view.items.length,
    items: view.items.map(item => t('queue.confirm.item', { command: text(item.commandId), from: text(item.from), to: text(item.to),
      candidate: item.candidateDigest, verification: item.verificationReceipt, changes: item.changes.slice(0, preview.maxFiles).map(text).join('\n'), omitted: Math.max(0, item.changes.length - preview.maxFiles) }, locale)).join('\n') }, locale);
}
async function askLine(card: string, locale: Locale, input: Readable, output: Writable, control: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  prompt = t('cli.task.delivery.prompt', {}, locale)): Promise<EffectAnswer> {
  const answer = await askAnswerLine(card, prompt, { input, output, locale, timeoutMs: control.timeoutMs ?? getConfigFieldDefault('approvals').sessionTtlMs, ...(control.signal ? { signal: control.signal } : {}) });
  if (typeof answer === 'string') return answer;
  const said = answer.text.trim().toLowerCase();
  return said === 'y' ? 'yes' : said === 'n' ? 'no' : 'closed';
}

/** K09 R10: a ticket's outcome word; while its Run's worker exit is unsettled the conflict names the fact, not the new attempt it would need. */
export const queueOutcomeWord = (view: Pick<TargetQueueView, 'outcome' | 'exitReconciliation'>, locale: Locale) => view.outcome
  ? word(`queue.outcome.${view.exitReconciliation && view.outcome === 'conflict-needs-reattempt' ? 'held.' : ''}${view.outcome}`, locale) : '';
/** Why a ticket stopped. A rollback is not asked again with /deliver, so the reason whose step names that has its own sentence for one. */
export const queueReasonText = (view: Pick<TargetQueueView, 'operation' | 'reason' | 'exitReconciliation'>, locale: Locale) => !view.reason ? ''
  : view.operation === 'rollback' && view.reason === 'QUEUE_DEADLINE_PASSED' ? t('queue.reason.rollbackDeadline', {}, locale) : ErrorRegistry.createError(view.reason, { locale, params: ErrorRegistry.exitParams(view) }).message;
/** A ticket's next-step word (the adapter names its own re-preparation step). */
export const queueNextWord = (view: Pick<TargetQueueView, 'nextAction' | 'display'>, locale: Locale) =>
  word(view.nextAction === 'prepare-current' ? view.display.prepareActionKey : `queue.next.${view.nextAction}`, locale);
const delegationLine = ({ grantedBy, runId, requeues, permit }: NonNullable<TargetQueueView['delegation']>, locale: Locale) => { const params = { human: text(grantedBy.id), run: text(runId), requeues };
  return permit ? t('queue.delegation.permit', params, locale) : t('queue.delegation.submittedFor', params, locale); };
/** The ticket's result reached its branch: nothing about it waits for anybody. */
export const queueTicketDelivered = (view: TargetQueueView) => view.operation === 'delivery' && view.state === 'settled' && (view.outcome === 'adopted' || view.outcome === 're-prepared+adopted');
/** A branch as a person names it. */
const branchName = (target: string) => text(target).replace(/^refs\/heads\//u, '');
export function renderQueueStatus(view: TargetQueueView, locale: Locale): string {
  const step = ErrorRegistry.exitStep(view, locale), params = { targetLabel: word(view.display.labelKey, locale), target: text(view.target.id), basisLabel: word(view.display.basisKey, locale), basis: view.basis?.effective ?? '—', versionLabel: word(view.display.versionKey, locale), version: view.basis?.candidate ?? '—', command: view.commandId, position: view.position ?? '—', state: word(`queue.state.${view.state}`, locale),
    // The typed cause stands next to the outcome (a settled refusal is not only "stale-refused"); rendered through the shared error registry.
    outcome: [queueOutcomeWord(view, locale), queueReasonText(view, locale)].filter(Boolean).join(' · ') || '—',
    owner: word(`queue.owner.${view.responsibility}`, locale), next: queueNextWord(view, locale) };
  return (queueTicketDelivered(view) ? t('queue.window.delivered', { ...params, branch: branchName(view.target.id) }, locale) : t('queue.window.status', params, locale)) + (step ? '\n' + step : '')
    + (view.delegation ? '\n' + delegationLine(view.delegation, locale) : '');
}
/** One batch line per ticket: its settlement, whether its publication happened and the typed reason a refusal or an unknown outcome carries. `unpublished`:
 * the word a caller shows for `published: false` (the batch sets it whenever no settled publication returned, which does not prove the reference absent). */
type ItemParams = Readonly<{ ticket: string; published: string; reason: string }>;
const itemLine = (item: TargetBatchExecution['items'][number], locale: Locale, unpublished: string, settledReason?: (params: ItemParams) => string, ticket = text) => {
  const params = { ticket: ticket(item.commandId), published: item.published ? t('queue.cli.confirm.published.yes', {}, locale) : unpublished,
    reason: item.reason ? ErrorRegistry.createError(item.reason, { locale, params: ErrorRegistry.exitParams(item) }).message : '' };
  return item.state === 'settled' ? item.reason && settledReason ? settledReason(params) : t('queue.cli.confirm.item.settled', params, locale) : item.state === 'refused' ? t('queue.cli.confirm.item.refused', params, locale)
    : t('queue.cli.confirm.item.unknown', params, locale);
};
/** The result of `integration-queue-confirm`: the settled prefix and one line per ticket of the batch, with its typed reason when it stopped. `title`: the
 * caller's own first line (the window names the returned outcomes; the CLI keeps its own). `settledReason` (DW round 8, the window): the line of a settled
 * ticket returned with a reason, keeping that reason; the CLI's settled line stays without it. */
export function renderQueueExecution(execution: TargetBatchExecution, locale: Locale, unpublished = t('queue.cli.confirm.published.no', {}, locale),
  title = t('queue.cli.confirm.title', { settled: execution.settledPrefix, total: execution.items.length }, locale), settledReason?: (params: ItemParams) => string, ticket?: (id: string) => string): string {
  if (!execution.items.length) return t('queue.cli.confirm.none', {}, locale);
  return [title,
    ...execution.items.map(item => itemLine(item, locale, unpublished, settledReason, ticket))].join('\n');
}
const TICKET_PREFIX = 'terminal-queue-';
/** The terminal window's words for a returned confirmation: one delivered ticket is said by its job and branch; several tickets or a stop keep each one's short
 * id and outcome. The window says only what the result proves: `published: false` is "publication not confirmed", the count is of the returned outcomes and
 * (DW round 8) a settled ticket keeps the reason it returned with. */
export function renderWindowExecution(execution: TargetBatchExecution, job: Readonly<{ title: string; target: string }>, locale: Locale): string {
  const [only, ...others] = execution.items;
  if (only && !others.length && only.state === 'settled' && only.published && !only.reason) return t('queue.window.deliveredJob', { title: job.title, branch: branchName(job.target) }, locale);
  const short = (id: string) => text(id).replace(TICKET_PREFIX, ''), ids = execution.items.map(item => short(item.commandId));
  return renderQueueExecution(execution, locale, t('queue.window.unconfirmed', {}, locale), t('queue.window.returned', { settled: execution.settledPrefix, total: execution.items.length }, locale),
    params => t('queue.window.settledReason', params, locale), id => displayId(short(id), ids));
}
