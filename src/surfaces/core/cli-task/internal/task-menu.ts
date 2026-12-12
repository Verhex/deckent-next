import { randomUUID } from 'node:crypto';
import { DeckentError, ErrorRegistry, loadConfig, t, type ConfigLoadOptions, type ExitCode, type Locale } from '#platform/index.js';
import { displayId, listRunIds, resolveCommandScope, scopeLister, scopeNotice } from '#surfaces/core/cli-human/index.js';
import { acceptedLabel } from '#surfaces/core/monitor/index.js';
import { runLifecycleCommandSchema, runQuerySchema, type RunView } from '#engine/index.js';
import { awaitingDeliveryTargets, deliveredTargets, exactReceiptId, resolveLatestAttempt, type TerminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import type { TaskCommandContext } from './context.js';
import type { RunLifecycleHandler, ShownAcceptPatch } from '#surfaces/core/cli-terminal/index.js';
import { deliverTask, deliveryReconciliationCommand, type TaskDeliveryIo } from './task-deliver.js';
import { phaseWord } from './task-inspect.js';
import REGISTRY from './task.json' with { type: 'json' };

export type TaskTarget = Readonly<{ scopeId: string; runId: string; taskId: string }>;
type TaskView = RunView['tasks'][number];
export type TaskMenuAction = 'inspect' | 'transcript' | 'diff' | 'accept' | 'reject' | 'deliver';
export type TaskMenuIo = TaskDeliveryIo & Readonly<{ root: string; options: ConfigLoadOptions;
  /** The family's own read handlers for one task (`task inspect|transcript|patch-preview`): the menu never renders a second view. A patch view returns
   * what it showed (owner 266: the target binding, the patch receipt digest and its attempt), which a person's accept carries. */
  show: (action: 'inspect' | 'transcript' | 'patch-preview', target: TaskTarget) => Promise<(ShownAcceptPatch & { attemptId: string }) | undefined | void>;
  /** The terminal `/deliver` port over the same CLI handlers; absent: delivery is not offered. */
  deliveryPort?: TerminalDeliveryPort | undefined }>;

function actionLabel(action: TaskMenuAction | 'exit', locale: Locale): string {
  const labels: Readonly<Record<TaskMenuAction | 'exit', () => string>> = { inspect: () => t('cli.task.menu.action.inspect', {}, locale),
    transcript: () => t('cli.task.menu.action.transcript', {}, locale), diff: () => t('cli.task.menu.action.diff', {}, locale),
    accept: () => t('cli.task.menu.action.accept', {}, locale), reject: () => t('cli.task.menu.action.reject', {}, locale),
    deliver: () => t('cli.task.menu.action.deliver', {}, locale), exit: () => t('cli.task.menu.action.exit', {}, locale) };
  return labels[action]();
}
const title = (task: TaskView | undefined) => task?.taskBrief?.title ?? task?.taskBrief?.task?.split(/\r?\n/u).find(line => line.trim())?.trim() ?? '';
/** The domain's decision rule (`resolveTaskDecision`), read from the Run view: a decision is open, no effect is unresolved, the Run is live. */
function decisionOpen(run: RunView, task: TaskView, kind: 'accept' | 'reject'): boolean {
  if (task.phase !== 'awaiting-decision' || !task.decision || task.unresolvedEffects || run.cancellationRequested || run.state.kind === 'terminal') return false;
  return kind === 'reject' || !['evaluation-not-ready', 'needs-input'].includes(task.decision.reason);
}

/**
 * Only the actions valid for the task's current state (CLI review §task): read it always; its transcript and diff once an attempt exists
 * (the diff once the attempt finished); accept/reject while a decision is open; delivery for an accepted patch awaiting delivery.
 * Execute and evaluate are not offered: the Run's progression and the AI/automation path own them (`task execute|evaluate`).
 */
export function taskActions(run: RunView, task: TaskView, delivery: boolean, patchless = false): readonly TaskMenuAction[] {
  const attempt = Boolean(task.resultBrief?.attemptId);
  return [
    'inspect', ...(attempt ? ['transcript' as const] : []), ...(attempt && ['awaiting-decision', 'accepted', 'failed'].includes(task.phase) ? ['diff' as const] : []),
    ...(decisionOpen(run, task, 'accept') && !patchless ? ['accept' as const] : []), ...(decisionOpen(run, task, 'reject') ? ['reject' as const] : []),
    ...(delivery && task.phase === 'accepted' && task.resultBrief?.deliveryOutlook === 'awaiting-delivery' && !task.resultBrief.setAside ? ['deliver' as const] : []),
  ];
}

async function readRun(context: TaskCommandContext, io: TaskMenuIo, scopeId: string, runId: string): Promise<RunView | null> {
  if (!context.inspectRun) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  return (await context.inspectRun(io.root, runQuerySchema.parse({ schemaVersion: 1, scopeId, runId }), io.options)).run;
}

/**
 * Scope → Run → task, as on the terminal's `/runs`: the read scope rule (typed, else the configured default, else the person's choice), the
 * Run ids of the same query in the same order, then the Run's tasks. Values already given are kept. Null when the person cancels.
 */
export async function pickTaskTarget(context: TaskCommandContext, io: TaskMenuIo, given: Readonly<{ scopeId?: string | undefined; runId?: string | undefined;
  taskId?: string | undefined }>): Promise<TaskTarget | null> {
  const { locale, ask, root, options } = io;
  let scopeId = given.scopeId;
  if (!scopeId) {
    const configured = ((await loadConfig(root, options)).terminal as { scopeId?: string } | undefined)?.scopeId;
    const scope = await resolveCommandScope({ command: 'deckent task', locale, configured, mutating: false, interactive: true, listScopes: scopeLister(context, root, options), pick: ask });
    if (!scope) return null;
    io.print(scopeNotice(scope, locale)); scopeId = scope.scopeId;
  }
  let runId = given.runId, run: RunView | null = null;
  if (!runId) {
    const ids = (await listRunIds(context, root, scopeId, options)).slice(0, REGISTRY.menu.runsShown);
    if (!ids.length) { io.print(t('cli.task.menu.noRuns', { scope: scopeId }, locale)); return null; }
    const runs = new Map<string, RunView | null>();
    for (const id of ids) runs.set(id, await readRun(context, io, scopeId, id));
    runId = await ask({ title: t('cli.task.menu.pickRun', { scope: scopeId }, locale), options: ids.map(id => {
      const view = runs.get(id), done = view?.tasks.filter(task => task.phase === 'accepted').length ?? 0;
      return { id, label: t('cli.task.menu.runRow', { id: displayId(id, ids), done, total: view?.tasks.length ?? 0, title: title(view?.tasks[0]) }, locale) };
    }) }) ?? undefined;
    if (!runId) return null;
    run = runs.get(runId) ?? null;
  }
  if (given.taskId) return { scopeId, runId, taskId: given.taskId };
  run ??= await readRun(context, io, scopeId, runId);
  if (!run) throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: runId } });
  const tasks = run.tasks.slice(0, REGISTRY.menu.tasksShown);
  const taskId = tasks.length === 1 ? tasks[0]!.id : await ask({ title: t('cli.task.menu.pickTask', { run: runId.slice(0, 12) }, locale),
    options: tasks.map(task => ({ id: task.id, label: t('cli.task.menu.taskRow', { task: task.id, phase: phaseWord(task.phase, locale), title: title(task) }, locale) })) });
  return taskId ? { scopeId, runId, taskId } : null;
}

export function taskFromDecisionReceipt(run: RunView | undefined, taskId: string): TaskView | undefined {
  return run?.tasks.find(task => task.id === taskId);
}

export function taskDecisionStatus(taskId: string, locale: Locale, task?: TaskView): string {
  return task && acceptedLabel(task, locale) || t('cli.task.menu.decide.done', { task: taskId, phase: task ? phaseWord(task.phase, locale) : '-' }, locale);
}
/** Owner 266: an accept of a task whose worker could not confirm its check; the retained patch is shown before these lines and the question. */
export const acceptsUncheckedTask = (kind: string, task: TaskView | undefined) => kind === 'accept' && task?.decision?.reason === 'worker-check-unknown';
export const uncheckedAcceptLines = (attempt: string, locale: Locale) => [t('cli.task.accept.checkUnknown', { attempt }, locale), t('cli.task.accept.personOnly', {}, locale)];

/** Owner 266: an unconfirmed worker check is accepted only after its attempt's retained patch is shown. The menu asks the same authorized patch read
 * the accept uses; when that read fails (no patch, an unreadable patch, no output-read grant) only accept is withheld, and this line says why. */
async function patchRefusal(context: TaskCommandContext, io: TaskMenuIo, target: TaskTarget, task: TaskView): Promise<string | null> {
  if (task.phase !== 'awaiting-decision' || task.decision?.reason !== 'worker-check-unknown' || !context.inspectInventory || !context.previewWorkspacePatch) return null;
  try { await context.previewWorkspacePatch(io.root, await resolveLatestAttempt(context.inspectInventory, io.root, target.scopeId, target.runId, target.taskId, io.options), io.options); return null; }
  catch (error) {
    const code = (error as { code?: unknown } | null)?.code, params = { attempt: task.resultBrief?.attemptId ?? '-', scope: target.scopeId, run: target.runId };
    if (code === 'PATCH_UNAVAILABLE') return t('cli.task.menu.noPatch', params, io.locale);
    const known = error instanceof DeckentError && ErrorRegistry.has(error.code) ? ErrorRegistry.get(error.code, io.locale, error.params ?? {})?.message : undefined;
    return t('cli.task.menu.patchUnreadable', { ...params, code: typeof code === 'string' ? code : '-', reason: known ?? t('cli.task.menu.patchReadFailed', {}, io.locale) }, io.locale);
  }
}

/** Accept or reject with the revision read just before the card and a system command id; a Run that changed meanwhile is read again and asked again (bounded). */
async function decide(kind: 'accept' | 'reject', target: TaskTarget, context: TaskCommandContext, io: TaskMenuIo): Promise<void | ExitCode> {
  const { locale, ask, print } = io;
  if (!context.applyRunLifecycle) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  for (let round = 0; ; round++) {
    const run = await readRun(context, io, target.scopeId, target.runId), task = run?.tasks.find(value => value.id === target.taskId);
    if (!run || !task || !decisionOpen(run, task, kind)) { print(t('cli.task.menu.decide.closed', { task: target.taskId, phase: task ? phaseWord(task.phase, locale) : '-' }, locale)); return 1; }
    const unchecked = acceptsUncheckedTask(kind, task), shown = unchecked ? await io.show('patch-preview', target) : undefined; // evidence first, before every question
    const attemptId = shown ? shown.attemptId : task.resultBrief?.attemptId ?? '-';
    const answer = await ask({ title: kind === 'accept' ? t('cli.task.menu.decide.acceptTitle', { task: task.id }, locale) : t('cli.task.menu.decide.rejectTitle', { task: task.id }, locale), body: [
      t('cli.task.menu.decide.body', { run: target.runId.slice(0, 12), revision: run.revision, title: title(task) }, locale),
      ...(round ? [t('cli.task.menu.decide.reread', {}, locale)] : []), ...(unchecked ? uncheckedAcceptLines(attemptId, locale) : kind === 'accept' ? [t('cli.task.menu.decide.acceptNote', {}, locale)] : []),
    ], options: [{ id: 'yes', label: t('cli.task.menu.yes', {}, locale), role: 'yes' }, { id: 'no', label: t('cli.task.menu.no', {}, locale), role: 'no' }] });
    if (answer !== 'yes') { print(t('cli.task.menu.left', {}, locale)); return 1; }
    try {
      // The person entry only for the accept whose first read showed the unconfirmed check and whose patch was shown; anything else is the public entry.
      // It carries what was shown; without a shown patch (or the entry) nothing is sent.
      const person = context.applyPersonRunLifecycle, apply: RunLifecycleHandler | undefined = !unchecked ? context.applyRunLifecycle
        : person && shown ? (root, command, options) => person(root, command, options, shown) : undefined;
      if (!apply) throw ErrorRegistry.createError(unchecked ? 'TASK_ACCEPT_PERSON_REQUIRED' : 'INVENTORY_UNAVAILABLE');
      const result = await apply(io.root, runLifecycleCommandSchema.parse({ schemaVersion: 1, commandId: `cli-decide-${randomUUID()}`, scopeId: target.scopeId,
        runId: target.runId, taskId: target.taskId, action: kind, expectedRevision: run.revision, ...(unchecked ? { attemptId } : {}) }), io.options);
      const after = taskFromDecisionReceipt(result?.lifecycle.run, target.taskId);
      print(taskDecisionStatus(target.taskId, locale, after));
      if (!after) return 1;
      return;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== 'string' || !REGISTRY.menu.staleCodes.includes(code) || round >= REGISTRY.menu.staleRetries) throw error;
      print(t('cli.task.menu.decide.stale', {}, locale));
    }
  }
}

/** Resolve only inside the chosen readable scope; all eligible tasks take part in the selection. */
export async function deliverRunTask(context: TaskCommandContext, io: TaskMenuIo, explicit: string | undefined, taskId: string | undefined,
  resolve: (scopeId: string) => Promise<string>): Promise<void | ExitCode> {
  const { root, options, locale, ask, print, deliveryPort } = io;
  let scopeId = explicit;
  if (!scopeId) {
    const scopes = [...new Set(await scopeLister(context, root, options)())];
    scopeId = scopes.length === 1 ? scopes[0] : (await resolveCommandScope({ command: 'deckent task deliver', locale, mutating: true,
      interactive: true, listScopes: async () => scopes, pick: ask }))?.scopeId;
    if (!scopeId) return 1;
  }
  if (!deliveryPort) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  await deliveryPort.assertAvailable();
  const runId = await resolve(scopeId), run = await readRun(context, io, scopeId, runId);
  if (!run || run.scopeId !== scopeId || run.runId !== runId) throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: runId } });
  const delivered = deliveredTargets([run], runId);
  const matching = [...delivered, ...awaitingDeliveryTargets([run], runId).filter(target => !delivered.some(value => value.key === target.key))]
    .filter(target => taskId === undefined || target.taskId === taskId);
  if (!matching.length) {
    if (taskId && !run.tasks.some(task => task.id === taskId)) throw ErrorRegistry.createError('ATTEMPT_NOT_FOUND', { params: { run: runId, task: taskId } });
    const pending = run.tasks.filter(task => taskId === undefined || task.id === taskId)
      .filter(task => task.resultBrief?.runDelivery?.state === 'delivering');
    if (pending.length) for (const task of pending) {
      const brief = task.resultBrief!, receipt = brief.runDelivery!;
      // Receipt history is scoped to this attempt. With several completed candidates it does not identify which one D used.
      const candidates = receipt.receipts?.filter(value => value.state === 'integrated') ?? [];
      const candidate = candidates.length === 1 ? candidates[0]?.commandId : undefined;
      print(t('cli.task.deliver.pending', { scope: scopeId, run: runId, task: task.id, delivery: receipt.commandId ?? '<D>' }, locale));
      // Queue publication uses the service principal. Its reserved name can withhold a personal replay, never authorize one.
      if (receipt.commandId?.startsWith('queue-delivery-')) {
        print(t('cli.task.deliver.reconcileQueue', {}, locale));
        continue;
      }
      if (!exactReceiptId(receipt.commandId) || (candidates.length === 1 && !exactReceiptId(candidate))) {
        print(t('cli.task.deliver.reconcileMasked', {}, locale));
        continue;
      }
      const identity = brief.attemptId && context.inspectInventory
        ? await resolveLatestAttempt(context.inspectInventory, root, scopeId, runId, task.id, options).catch(() => undefined) : undefined;
      const bound = identity?.attemptId === brief.attemptId && identity?.layoutRevision === run.layoutRevision ? identity : undefined;
      const command = deliveryReconciliationCommand(io, { scopeId, runId, taskId: task.id, attemptId: brief.attemptId ?? '<A>',
        generation: bound?.generation ?? '<G>', layoutRevision: bound?.layoutRevision ?? '<L>' }, { candidate: candidate ?? '<C>', delivery: receipt.commandId });
      if (command) {
        print(command);
        if (!bound || !candidate) print(t('cli.task.deliver.reconcileInputs', {}, locale));
      } else print(t('cli.task.deliver.reconcileMasked', {}, locale));
    }
    else print(t('cli.task.deliver.noTarget', { scope: scopeId, run: runId }, locale));
    return 1;
  }
  const selected = matching.length === 1 ? matching[0]!.taskId : await ask({
    title: t('cli.task.menu.pickTask', { run: runId }, locale),
    body: [t('cli.task.menu.runLine', { run: runId, scope: scopeId }, locale)],
    options: matching.map(target => ({ id: target.taskId, label: t('cli.task.menu.taskRow', { task: target.taskId, title: target.title,
      phase: target.unavailableId ? t('cli.task.deliver.unavailableId', {}, locale) : target.delivered ? t('cli.task.deliver.state.delivered', {}, locale) : target.setAside ? t('cli.task.deliver.state.aside', {}, locale) : t('cli.task.deliver.state.ready', {}, locale) }, locale) })),
  });
  const picked = matching.find(target => target.taskId === selected);
  return picked ? deliverTask(deliveryPort, picked, io) : 1;
}

/**
 * Bare `deckent task` on a person's terminal: pick the task, then a menu of only its valid actions, repeated until the person leaves.
 * Reads run the family's own handlers; decisions and delivery go through the same applications as `/runs` and `/deliver`.
 */
export async function taskMenu(context: TaskCommandContext, io: TaskMenuIo, given: Readonly<{ scopeId?: string | undefined; runId?: string | undefined; taskId?: string | undefined }>): Promise<void | ExitCode> {
  const target = await pickTaskTarget(context, io, given);
  if (!target) return;
  let exit: ExitCode | undefined;
  for (;;) {
    const run = await readRun(context, io, target.scopeId, target.runId), task = run?.tasks.find(value => value.id === target.taskId);
    if (!run) throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: target.runId } });
    if (!task) throw ErrorRegistry.createError('ATTEMPT_NOT_FOUND', { params: { run: target.runId, task: target.taskId } });
    const deliverable = io.deliveryPort && awaitingDeliveryTargets([run], task.id).find(value => value.taskId === target.taskId);
    const refusal = await patchRefusal(context, io, target, task), actions = taskActions(run, task, Boolean(deliverable), refusal !== null);
    const choice = await io.ask({ title: t('cli.task.menu.title', { task: task.id, phase: phaseWord(task.phase, io.locale) }, io.locale),
      body: [title(task), t('cli.task.menu.runLine', { run: target.runId.slice(0, 12), scope: target.scopeId }, io.locale),
        ...(refusal ? [refusal] : [])].filter(Boolean),
      options: [...actions, 'exit' as const].map(action => ({ id: action, label: actionLabel(action, io.locale), ...(action === 'exit' ? { key: 'q' } : {}) })) });
    if (choice === null || choice === 'exit' || !actions.includes(choice as TaskMenuAction)) return exit;
    if (choice === 'inspect' || choice === 'transcript') await io.show(choice, target);
    else if (choice === 'diff') await io.show('patch-preview', target);
    else if (choice === 'deliver') return await deliverTask(io.deliveryPort!, deliverable!, io) ?? exit;
    else if (choice === 'accept' || choice === 'reject') exit = await decide(choice, target, context, io) ?? exit;
  }
}

/** The four action groups of the family (registry data); `cli-task-human.test.ts` keeps their union equal to the catalog's task actions. */
export const TASK_ACTION_GROUPS: Readonly<Record<keyof typeof REGISTRY.groups, readonly string[]>> = REGISTRY.groups;
/** The family's actions in the review's four groups (İncele · Yürüt ve değerlendir · Teslim · Kuyruk), for the pipe/agent refusal of a bare call. */
export function groupedTaskActions(locale: Locale): string {
  const actions = (group: keyof typeof REGISTRY.groups) => ({ actions: REGISTRY.groups[group].join(' | ') });
  return [t('cli.task.group.inspect', actions('inspect'), locale), t('cli.task.group.work', actions('work'), locale),
    t('cli.task.group.deliver', actions('deliver'), locale), t('cli.task.group.queue', actions('queue'), locale)].join('\n');
}
