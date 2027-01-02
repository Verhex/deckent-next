import { fileRollbacksFor } from '#surfaces/core/run-result/index.js';
import { directoryPermissionCard } from '#surfaces/core/cli-human/index.js';
import { withGitDeliveryPermission } from '#surfaces/core/delivery-port/index.js';
import { queueCommand } from '#surfaces/core/delivery-queue/index.js';
import { inspectTask, phaseWord } from './task-inspect.js';
import { acceptsUncheckedTask, deliverRunTask, groupedTaskActions, pickTaskTarget, taskDecisionStatus, taskFromDecisionReceipt, taskMenu, uncheckedAcceptLines, type TaskMenuIo } from './task-menu.js';
import { cliUsage, commandLocale, hasCliAction } from '#surfaces/core/cli-kit/index.js';
import { askCliCard, cliMode, cliRecordText, matchIdPrefix, requireIdPrefix, runIdsLike, resolveCommandScope, scopeLister, scopeNotice } from '#surfaces/core/cli-human/index.js';
import { isCodedError, ErrorRegistry, EXIT_CODES, emit, getConfigKnownSecrets, loadConfig, patchBody, readFailureReasonText, t, terminalSafeText, type ConfigLoadOptions, type ExitCode, type Locale, type ProductLayout } from '#platform/index.js';
import { attemptIdentitySchema, type AttemptIdentity } from '#domain/index.js';
import { verificationStep } from './task-deliver.js';
import { deliveryVerificationPlan, runQuerySchema } from '#engine/index.js';
import { randomUUID } from 'node:crypto';
import { runLifecycleCommandSchema, taskEvaluationCommandSchema, type DispatchTerminal, type RunView, type TaskEvaluationCommand } from '#engine/index.js';
import type { WorkspaceAdoptionApplication, IntegrationAdoptionCommand, IntegrationRollbackCommand, WorkspaceDeliveryApplication, IntegrationDeliveryCommand, WorkspaceIntegrationInspection, IntegrationQuery, WorkspaceIntegrationApplication, IntegrationCommand, WorkspacePatch, PatchScope } from '#engine/index.js';
import type { ArtifactReceipt } from '#capabilities/index.js';
export type TaskIntegrationDeliverHandler = (root: string, command: IntegrationDeliveryCommand, options: ConfigLoadOptions) => ReturnType<WorkspaceDeliveryApplication['deliver']>;
export type TaskIntegrationAdoptHandler = (root: string, command: IntegrationAdoptionCommand, options: ConfigLoadOptions) => ReturnType<WorkspaceAdoptionApplication['adopt']>;
export type TaskIntegrationRollbackHandler = (root: string, command: IntegrationRollbackCommand, options: ConfigLoadOptions) => ReturnType<WorkspaceAdoptionApplication['rollback']>;
export type TaskIntegrationInspectHandler = (root: string, query: IntegrationQuery, options: ConfigLoadOptions) => ReturnType<WorkspaceIntegrationInspection['inspect']>;
export type TaskIntegrationCheckHandler = (root: string, identity: AttemptIdentity, options: ConfigLoadOptions) => ReturnType<WorkspaceIntegrationApplication['check']>;
export type TaskIntegrationPrepareHandler = (root: string, command: IntegrationCommand, options: ConfigLoadOptions) => ReturnType<WorkspaceIntegrationApplication['prepare']>;
export type TaskPatchHandler = (root: string, identity: AttemptIdentity, options: ConfigLoadOptions) => Promise<Readonly<{ schemaVersion: 1; receipt: ArtifactReceipt; patch: WorkspacePatch; scope: PatchScope;
  application: 'not-applied'; binding?: string }>>;
/** Owner 266: the context whose patch read records what the person is shown (the target binding, that patch's receipt digest and its attempt). */
export const showing = (context: TaskCommandContext, seen: (shown: ShownAcceptPatch & { attemptId: string }) => void): TaskCommandContext => {
  const preview = context.previewWorkspacePatch;
  return preview ? { ...context, async previewWorkspacePatch(root, identity, options) {
    const read = await preview(root, identity, options);
    if (read.binding) seen({ binding: read.binding, patch: read.receipt.digest, attemptId: read.patch.identity.attemptId });
    return read;
  } } : context;
};
/** K6: one human line for the derived scope classification (prepare, preview, integration check); JSON carries the typed object. */
function scopeLine(scope: PatchScope, locale: Locale) {
  const line = scope.status === 'unscoped' ? t('cli.task.patch.scope.unscoped', { mode: scope.mode }, locale)
    : scope.status === 'in-scope' ? t('cli.task.patch.scope.inScope', { mode: scope.mode }, locale)
      : t('cli.task.patch.scope.outOfScope', { mode: scope.mode, count: scope.outOfScope.length, paths: scope.outOfScope.join(', ') }, locale);
  const hints = scope.status === 'out-of-scope' ? (scope.directoryHints ?? [])
    .map(hint => t('cli.task.patch.scope.directoryHint', hint, locale)) : [];
  return [line, ...hints, ...(scope.mode === 'enforce' && scope.status !== 'in-scope'
    ? [t('cli.task.patch.scope.enforced', {}, locale)] : [])].join('\n');
}
import type { TaskCommandContext } from './context.js';
import type { ShownAcceptPatch } from '#surfaces/core/cli-terminal/index.js';
import { exactReceiptId, changeDismissal, patchStat, resolveLatestAttempt, terminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import { acceptedLabel, notAcceptedLabel, notAcceptedNextStep, renderWorkerTranscript } from '#surfaces/core/monitor/index.js';
/**
 * SEC-5S F1: a worker-written file body reaches the owner's terminal only through `terminalSafeText`, line by line. A carriage return
 * inside a line, which would have overwritten it, becomes a visible continuation that keeps the diff marker (' ', '-', '+') of the
 * line it is part of. One CR at the end of a line is its CRLF ending (the next byte is the line break), not an overwrite: it is dropped.
 * J1b D1: a line whose control characters were neutralised is followed by one `\ ` meta line (unified diff's own form, as in
 * "\ No newline at end of file"), so the reviewer knows the file holds them; a continuation keeps its diff marker, so no content line
 * can pose as the marker.
 */
const safeDiff = (body: string, marker: string) => body.split('\n').flatMap(line => {
  const raw = line.endsWith('\r') ? line.slice(0, -1) : line, safe = terminalSafeText(raw);
  const shown = safe.split('\n').join(`\n${[' ', '+', '-'].includes(line[0] ?? '') ? line[0] : ''}`);
  return safe === raw ? [shown] : [shown, `\\ ${marker}`];
}).join('\n');

export type TaskExecutionHandler = (root: string, identity: AttemptIdentity, options: ConfigLoadOptions) => Promise<Readonly<{ schemaVersion: 1; layout: ProductLayout;
  execution: Readonly<{ identity: AttemptIdentity; status: 'terminal' | 'prevented' | 'unresolved'; terminal: DispatchTerminal | null; outputRecorded: boolean;
    waiting?: Readonly<{ reason: string }> }> }>>;
export type TaskEvaluationHandler = (root: string, command: TaskEvaluationCommand, options: ConfigLoadOptions) => Promise<Readonly<{ schemaVersion: 1; layout: ProductLayout;
  evaluation: Readonly<{ schemaVersion: 1; commandId: string; run: RunView }> }>>;
async function latestAttempt(context: TaskCommandContext, scopeId: string, runId: string, taskId: string): Promise<AttemptIdentity> {
  return resolveLatestAttempt(context.inspectInventory!, context.root ?? process.cwd(), scopeId, runId, taskId, { env: context.env ?? process.env });
}
/** The run's delivered-not-adopted task (the one named, else the only one) and its delivery command, read from the Run view; a refusal names the next step. */
async function fillDelivered(values: Map<string, string>, context: TaskCommandContext, files: boolean) {
  if (!context.inspectRun) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const run = (await context.inspectRun(context.root ?? process.cwd(), runQuerySchema.parse({ schemaVersion: 1, scopeId: values.get('--scope')!, runId: values.get('--run')! }),
    { env: context.env ?? process.env })).run;
  if (files) {
    const matches = (run?.tasks ?? []).filter(task => !values.has('--task') || task.id === values.get('--task'))
      .flatMap(task => fileRollbacksFor(task, values.get('--delivery-command-id')).map(row => ({ task, row })));
    if (matches.length > 1) throw ErrorRegistry.createError('PATCH_ROLLBACK_AMBIGUOUS');
    const match = matches[0], attempt = match?.task.resultBrief?.attemptId;
    if (!match || !exactReceiptId(attempt) || !exactReceiptId(match.row.commandId)) throw ErrorRegistry.createError('ADOPTION_NOT_DELIVERED');
    values.set('--task', match.task.id);
    values.set('--delivery-command-id', match.row.commandId);
    return attempt;
  }
  const delivered = (run?.tasks ?? []).filter(task => task.resultBrief?.runDelivery?.state === 'delivered' && task.resultBrief.runDelivery.commandId
    && (!values.has('--task') || task.id === values.get('--task')));
  if (delivered.length !== 1) throw ErrorRegistry.createError('ADOPTION_NOT_DELIVERED');
  values.set('--task', delivered[0]!.id);
  if (!values.has('--delivery-command-id')) values.set('--delivery-command-id', delivered[0]!.resultBrief!.runDelivery!.commandId!);
}
async function decideTask(action: 'accept' | 'reject', values: ReadonlyMap<string, string>, context: TaskCommandContext, json: boolean, usage: (flag?: string) => Error, whole: boolean): Promise<void | ExitCode> {
  const scopeId = values.get('--scope'), runId = values.get('--run'), taskId = values.get('--task');
  const commandId = values.get('--command-id'), revision = values.get('--expected-revision');
  if (!scopeId || !runId || !taskId || !commandId || !revision || !/^(0|[1-9][0-9]*)$/.test(revision) || !Number.isSafeInteger(Number(revision))) {
    throw usage(!runId ? '--run' : !taskId ? '--task' : !commandId ? '--command-id' : '--expected-revision'); // the flag that is wrong, not the last one
  }
  if (values.has('--layout-revision') || values.has('--generation')) throw usage(values.has('--layout-revision') ? '--layout-revision' : '--generation');
  if (!context.applyRunLifecycle) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const locale = commandLocale(context, values.get('--lang')), options = { env: context.env ?? process.env };
  let attemptId = values.get('--attempt'), apply = context.applyRunLifecycle;
  // Owner 266 (Q8): the accept of an unconfirmed worker check shows the bound attempt's retained patch and asks in this same command, at a terminal
  // only. Without a Run read nothing is shown and the write carries no attempt, so the ledger refuses that accept (RUN_DECISION_ATTEMPT_STALE).
  const run = action === 'accept' && context.inspectRun ? (await context.inspectRun(context.root ?? process.cwd(), runQuerySchema.parse({ schemaVersion: 1, scopeId, runId }), options)).run : null;
  if (acceptsUncheckedTask(action, run?.tasks.find(value => value.id === taskId))) {
    if (cliMode(context, json).mode !== 'interactive' || !context.applyPersonRunLifecycle) throw ErrorRegistry.createError('TASK_ACCEPT_PERSON_REQUIRED');
    // The write binds the revision shown: a Run that moved since the caller's read stops (the ledger's own conflict) before anything is shown.
    if (run!.revision !== Number(revision)) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
    const bound = await latestAttempt(context, scopeId, runId, taskId);
    if (attemptId !== undefined && attemptId !== bound.attemptId) throw ErrorRegistry.createError('RUN_DECISION_ATTEMPT_STALE');
    let shown: ShownAcceptPatch | undefined; // the accept carries what this read showed; the service refuses another target or patch
    await taskCommand(['task', 'patch-preview', '--scope', scopeId, '--run', runId, '--task', taskId, '--attempt', bound.attemptId, '--generation', String(bound.generation),
      '--layout-revision', bound.layoutRevision, ...(whole ? [] : ['--stat']), '--lang', locale], showing(context, value => { shown = value; }));
    if (!shown) throw ErrorRegistry.createError('TASK_ACCEPT_PERSON_REQUIRED');
    const io = await menuIo(context, locale), yes = await io.ask({ title: t('cli.task.menu.decide.acceptTitle', { task: taskId }, locale), body: uncheckedAcceptLines(bound.attemptId, locale),
      options: [{ id: 'yes', label: t('cli.task.menu.yes', {}, locale), role: 'yes' }, { id: 'no', label: t('cli.task.menu.no', {}, locale), role: 'no' }] });
    if (yes !== 'yes') { io.print(t('cli.task.menu.left', {}, locale)); return 1; }
    // Only this branch (the first read showed the unconfirmed check, its patch was shown, the person said yes) takes the person entry; every other
    // accept takes the public one, which refuses an unconfirmed check that appeared after the first read.
    attemptId = bound.attemptId; const person = context.applyPersonRunLifecycle, seen = shown;
    apply = (root, command, loadOptions) => person(root, command, loadOptions, seen);
  }
  const result = await apply(context.root ?? process.cwd(), runLifecycleCommandSchema.parse({ schemaVersion: 1, commandId, scopeId, runId, taskId,
    action, expectedRevision: Number(revision), ...(attemptId ? { attemptId } : {}) }), options);
  const task = taskFromDecisionReceipt(result?.lifecycle.run, taskId);
  emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}),
    render: () => (task && acceptedLabel(task, locale)) ?? task?.phase ?? taskDecisionStatus(taskId, locale) });
  if (!task) return 1;
}

async function evaluateTask(values: ReadonlyMap<string, string>, context: TaskCommandContext, identity: AttemptIdentity, json: boolean, usage: (flag?: string) => Error) {
  const taskId = identity.taskId, locale = commandLocale(context, values.get('--lang'));
  const options = { env: context.env ?? process.env };
  const commandId = values.get('--command-id'), revision = values.get('--expected-revision');
  if (!commandId || !revision || !/^(0|[1-9][0-9]*)$/.test(revision) || !Number.isSafeInteger(Number(revision))) throw usage(!commandId ? '--command-id' : !revision ? '--expected-revision' : undefined);
  if (!context.evaluateTask) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const command = taskEvaluationCommandSchema.parse({ schemaVersion: 1, commandId, identity, expectedRevision: Number(revision) });
  const result = await context.evaluateTask(context.root ?? process.cwd(), command, options);
  emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data => {
    const task = data.evaluation.run.tasks.find(value => value.id === taskId); if (!task) throw ErrorRegistry.createError('RUN_STORE_CORRUPT');
    return [t('cli.task.evaluate.result', { task: taskId, command: commandId, phase: phaseWord(task.phase, locale), revision: data.evaluation.run.revision }, locale),
      ...(task.notAcceptedReason ? [notAcceptedLabel(task.notAcceptedReason, locale), ...notAcceptedNextStep(task.notAcceptedReason, task.profile, locale, task.resultBrief?.report)] : [])].join('\n');
  } });
}

/**
 * Short run ids (CLI review "Kimlik", git-like): an exact id or the unique prefix of a Run of the scope the person may inspect resolves to that Run;
 * several candidates refuse (CLI_ID_AMBIGUOUS, exit 2). Anything else goes on as typed, so the AI path's full ids
 * reach the application unchanged (RUN_NOT_FOUND keeps its meaning). A list that cannot be read resolves nothing.
 */
async function resolveRun(context: TaskCommandContext, scopeId: string, typed: string, complete = false): Promise<string> {
  let ids: readonly string[];
  const options = { env: context.env ?? process.env }, root = context.root ?? process.cwd();
  try {
    if (complete && !context.inspectSurfaceRunIds && context.inspectInventory) {
      const all = new Set<string>(); let after: string | null = null;
      do {
        const result = await context.inspectInventory(root, { schemaVersion: 1, scopeId, after }, options);
        for (const entry of result.page.entries) all.add(entry.identity.runId);
        after = result.page.nextAfter;
      } while (after !== null);
      ids = [...all];
    } else ids = await runIdsLike(context, root, scopeId, options, typed);
  } catch (error) {
    if (complete) throw error;
    return typed;
  }
  const match = matchIdPrefix(typed, ids);
  if (match.kind === 'ambiguous') requireIdPrefix(typed, ids);
  return match.kind === 'unique' ? match.id : typed;
}
/** The menu's I/O on the person's terminal: CLI cards bounded by the session approval time (silence answers nothing) and this family's own read views. */
async function menuIo(context: TaskCommandContext, locale: Locale, explicitLanguage = false): Promise<TaskMenuIo> {
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env }, out = context.stdout ?? process.stdout;
  const config = await loadConfig(root, { ...options, heal: false }), ttlMs = config.approvals.sessionTtlMs, known = getConfigKnownSecrets(config);
  return { locale, explicitLanguage, root, options, decisionTtlMs: ttlMs, active: () => !context.signal?.aborted, print: text => out.write(`${cliRecordText(text, known)}\n`),
    canPrintExactCommand: command => cliRecordText(command, known) === command,
    ask: request => askCliCard(request, { locale, env: options.env, known, signal: AbortSignal.any([AbortSignal.timeout(ttlMs), ...(context.signal ? [context.signal] : [])]),
      ...(context.stdin ? { stdin: context.stdin } : {}), ...(context.stdout ? { stdout: context.stdout } : {}), agentEnvironment: context.agentEnvironment }),
    show: async (view, target) => {
      let shown: (ShownAcceptPatch & { attemptId: string }) | undefined;
      await taskCommand(['task', view, '--scope', target.scopeId, '--run', target.runId, '--task', target.taskId, '--lang', locale], showing(context, value => { shown = value; }));
      return shown;
    },
    deliveryPort: terminalDeliveryPort(root, context, options) };
}
/**
 * `deckent task` without an action (owner 2026-10-19 "boş komut yok"; reached once the catalog marks the family `bare: 'handler'`): a person on
 * a terminal gets the task menu (`--scope`/`--run`/`--task` preselect); a pipe, agent, CI or `--json` caller is never asked and gets the actions in
 * their four groups with the missing argument named (CLI_ARGUMENT_MISSING, exit 2).
 */
async function bareTask(argv: readonly string[], context: TaskCommandContext, locale: Locale): Promise<void | ExitCode> {
  const values = new Map<string, string>(); let json = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json' && !json) { json = true; continue; }
    if (arg === '--no-color') continue;
    const value = argv[i + 1];
    if (!['--scope', '--run', '--task', '--lang'].includes(arg) || values.has(arg) || !value || value.startsWith('--')) throw cliUsage('task', undefined, locale, arg);
    values.set(arg, value); i++;
  }
  if (cliMode(context, json).mode !== 'interactive') throw ErrorRegistry.createError('CLI_ARGUMENT_MISSING', { params: { command: ['deckent', argv[0]].join(' '), usage: [
    t('cli.help.bare.missing', { argument: `<${t('cli.help.placeholder.action', {}, locale)}>` }, locale), groupedTaskActions(locale), t('cli.help.bare.details', { command: 'task' }, locale)].join('\n') } });
  const scopeId = values.get('--scope'), typed = values.get('--run');
  return taskMenu(context, await menuIo(context, locale, values.has('--lang')), { scopeId, runId: scopeId && typed ? await resolveRun(context, scopeId, typed) : typed, taskId: values.get('--task') });
}

/**
 * CLI review "TTY'de id yoksa seçici": a person on a terminal reading a task without naming it picks it (scope → Run → task) and the picked ids
 * fill the flags; everyone else keeps the usage error. False only when the person cancelled the pick (nothing is read).
 */
async function pickMissing(values: Map<string, string>, context: TaskCommandContext, json: boolean, locale: Locale): Promise<boolean> {
  if ((values.has('--scope') && values.has('--run') && values.has('--task')) || cliMode(context, json).mode !== 'interactive') return true;
  const picked = await pickTaskTarget(context, await menuIo(context, locale), { scopeId: values.get('--scope'), runId: values.get('--run'), taskId: values.get('--task') });
  if (picked) values.set('--scope', picked.scopeId).set('--run', picked.runId).set('--task', picked.taskId);
  return picked !== null;
}

/**
 * A task read without `--scope` uses the configured `terminal.scopeId` and says so (CLI review "Scope"); with none configured a person on a
 * terminal still picks it (`pickMissing`), anyone else gets `CLI_SCOPE_REQUIRED` naming the valid scopes. Reads only: a change never defaults.
 */
async function defaultReadScope(values: Map<string, string>, context: TaskCommandContext, json: boolean, locale: Locale, action: string): Promise<void> {
  if (values.has('--scope')) return;
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env };
  const configured = ((await loadConfig(root, { ...options, heal: false }).catch(() => undefined)) as { terminal?: { scopeId?: unknown } } | undefined)?.terminal?.scopeId;
  const interactive = cliMode(context, json).mode === 'interactive';
  if (interactive && typeof configured !== 'string') return;
  const resolved = await resolveCommandScope({ command: `deckent task ${action}`, locale, explicit: undefined, configured: typeof configured === 'string' ? configured : undefined,
    mutating: false, interactive: false, listScopes: () => scopeLister(context, root, options)().catch(() => []) });
  if (!resolved) return;
  values.set('--scope', resolved.scopeId);
  if (!json) (context.stdout ?? process.stdout).write(`${scopeNotice(resolved, locale)}\n`);
}
const READS = ['inspect', 'transcript', 'patch-preview', 'integration-inspect'];
/** A change never takes a silent default: no `--scope` names the valid scopes (CLI_SCOPE_REQUIRED) instead of blaming another flag. */
async function requireChangeScope(context: TaskCommandContext, locale: Locale, action: string): Promise<void> {
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env };
  await resolveCommandScope({ command: `deckent task ${action}`, locale, explicit: undefined, mutating: true, interactive: false,
    listScopes: () => scopeLister(context, root, options)().catch(() => []) });
}
const identityFlags = ['--scope', '--run', '--task', '--attempt', '--generation', '--layout-revision', '--lang'];
export async function taskCommand(argv: readonly string[], context: TaskCommandContext): Promise<void | ExitCode> {
  const action = argv[1];
  if (action?.startsWith('integration-queue-')) return queueCommand(argv, context);
  const languageAt = argv.indexOf('--lang'), earlyLocale = commandLocale(context, languageAt >= 0 ? argv[languageAt + 1] : undefined);
  if (action === undefined || action.startsWith('-')) return bareTask(argv, context, earlyLocale);
  const usage = (flag?: string) => cliUsage('task', action, earlyLocale, flag);
  if (!hasCliAction('task', action)) throw usage();
  const flags = action === 'patch-preview' ? ['--stat', '--diff'] : action === 'inspect' ? ['--verbose'] : action === 'accept' ? ['--patch'] : [];
  const allowed = action === 'deliver' ? ['--scope', '--run', '--task', '--lang'] : ['evaluate', 'accept', 'reject'].includes(action ?? '') ? [...identityFlags, '--command-id', '--expected-revision'] : action === 'integration-prepare' ? [...identityFlags, '--command-id', '--proposal', '--replaces-command-id'] : action === 'integration-deliver' ? [...identityFlags, '--command-id', '--candidate-command-id'] : action === 'integration-adopt' ? [...identityFlags, '--command-id', '--delivery-command-id', '--target', '--verification-run'] : action === 'integration-rollback' ? [...identityFlags, '--command-id', '--adoption-command-id', '--delivery-command-id'] : action === 'integration-inspect' ? [...identityFlags, '--command-id'] : identityFlags;
  const values = new Map<string, string>(), switches = new Set<string>(); let json = false;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json') { if (json) throw usage(); json = true; continue; }
    if (arg === '--no-color') { if (action === 'deliver' && switches.has(arg)) throw usage(arg); switches.add(arg); continue; }
    if (flags.includes(arg)) { if (switches.has(arg)) throw usage(arg); switches.add(arg); continue; }
    if (!allowed.includes(arg)) throw usage();
    if (values.has(arg)) throw usage(arg);
    const value = argv[++i]; if (!value || value.startsWith('--')) throw usage(arg); values.set(arg, value);
  }
  if (action === 'deliver') {
    const typed = values.get('--run');
    if (!typed) throw usage('--run');
    const language = values.get('--lang');
    if (language !== undefined && language !== 'en' && language !== 'tr') throw usage('--lang');
    if (cliMode(context, json).mode !== 'interactive') throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED');
    const io = await menuIo(context, earlyLocale, language !== undefined);
    return deliverRunTask(context, io, values.get('--scope'), values.get('--task'), scope => resolveRun(context, scope, typed, true));
  }
  const stat = switches.has('--stat'), diff = switches.has('--diff');
  if ((stat && diff) || (json && (stat || diff))) throw usage(stat ? '--stat' : '--diff');
  const attemptId = values.get('--attempt'), layoutRevision = values.get('--layout-revision'), generation = values.get('--generation');
  // A typed short id resolves first, so a TTY pick that keeps it reads the full id (a picked id is already full).
  if (READS.includes(action)) await defaultReadScope(values, context, json, earlyLocale, action); else if (!values.has('--scope')) await requireChangeScope(context, earlyLocale, action);
  if (values.has('--scope') && values.has('--run')) values.set('--run', await resolveRun(context, values.get('--scope')!, values.get('--run')!));
  if (['inspect', 'transcript', 'patch-preview'].includes(action) && !attemptId && !layoutRevision && !generation && !await pickMissing(values, context, json, earlyLocale)) return;
  const scopeId = values.get('--scope'), runId = values.get('--run');
  let taskId = values.get('--task');
  if (action === 'accept' || action === 'reject') return decideTask(action, values, context, json, usage, switches.has('--patch'));
  // BeUser M-25/DR2-07: `integration-adopt --scope --run [--task] --target` finds the delivered task, its attempt and delivery command itself.
  const lightAdopt = (action === 'integration-adopt' || (action === 'integration-rollback' && !values.has('--adoption-command-id'))) && !attemptId && !layoutRevision && !generation;
  let rollbackAttempt: string | undefined;
  if (lightAdopt && scopeId && runId) { rollbackAttempt = await fillDelivered(values, context, action === 'integration-rollback'); taskId = values.get('--task'); } // L1c: a light rollback is the files' one
  const resolveLatest = (['patch-preview', 'transcript', 'integration-inspect', 'integration-dismiss', 'integration-restore'].includes(action) || lightAdopt) && !attemptId && !layoutRevision && !generation;
  let identity: AttemptIdentity, resolvedNotice: Readonly<{ attempt: string; generation: number; layout: string; run: string; task: string }> | undefined;
  if (action === 'inspect') {
    if (!scopeId || !runId || !taskId) throw usage(!scopeId ? '--scope' : !runId ? '--run' : '--task');
    if (attemptId || layoutRevision || generation) throw usage(attemptId ? '--attempt' : layoutRevision ? '--layout-revision' : '--generation');
    await inspectTask({ scopeId, runId, taskId }, context, json, earlyLocale, switches.has('--verbose')); return;
  }
  if (resolveLatest) {
    if (!scopeId || !runId || !taskId) throw usage(!scopeId ? '--scope' : !runId ? '--run' : '--task');
    if (!context.inspectInventory) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    identity = await resolveLatestAttempt(context.inspectInventory, context.root ?? process.cwd(), scopeId, runId, taskId, { env: context.env ?? process.env }, rollbackAttempt);
    resolvedNotice = { attempt: identity.attemptId, generation: identity.generation, layout: identity.layoutRevision, run: runId, task: taskId };
  } else {
    if (!scopeId || !runId || !taskId || !attemptId || !layoutRevision || !generation || !/^[1-9][0-9]*$/.test(generation)
      || !Number.isSafeInteger(Number(generation))) throw usage(!scopeId ? '--scope' : !runId ? '--run' : !taskId ? '--task' : !attemptId ? '--attempt' : !layoutRevision ? '--layout-revision' : '--generation');
    identity = attemptIdentitySchema.parse({ scopeId, runId, taskId, attemptId, layoutRevision, generation: Number(generation) });
  }
  const locale = commandLocale(context, values.get('--lang'));
  const options = { env: context.env ?? process.env };
  if (resolvedNotice) (json ? context.stderr ?? process.stderr : context.stdout ?? process.stdout).write(`${t('cli.task.resolvedAttempt', resolvedNotice, locale)}\n`);
  if (action === 'integration-dismiss' || action === 'integration-restore') {
    // BeUser M-33 (owner 2026-10-28): a person's terminal act; the composition checks the witness again and seals it. Patch and custody stay.
    if (cliMode(context, json).mode !== 'interactive') throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: argv.slice(0, 2).join(' ') } });
    const dismiss = action === 'integration-dismiss';
    const left = await changeDismissal(context, context.root ?? process.cwd(), identity, dismiss ? 'dismiss' : 'restore', options);
    if (left === 'started') (context.stderr ?? process.stderr).write(`${t('terminal.permit.started', { title: identity.taskId }, locale)}\n`);
    emit({ schemaVersion: 1, action: dismiss ? 'dismiss' : 'restore', ...identity }, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: () =>
      dismiss ? t('cli.task.dismissed', { scope: identity.scopeId, run: identity.runId, task: identity.taskId }, locale) : t('cli.task.restored', { run: identity.runId, task: identity.taskId }, locale) }); return;
  }
  if (action === 'integration-deliver') {
    const commandId = values.get('--command-id'), integrationCommandId = values.get('--candidate-command-id');
    if (!commandId || !integrationCommandId) throw usage(!commandId ? '--command-id' : '--candidate-command-id');
    if (!context.deliverWorkspaceIntegration) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const root = context.root ?? process.cwd();
    if (cliMode(context, json).mode !== 'interactive') { const warning = await context.gitDeliveryPermission?.(root, options); if (warning) throw ErrorRegistry.createError('PATCH_UNSAFE', { params: { ...warning, reason: 'git-directory-write' } }); }
    const result = await withGitDeliveryPermission(() => context.deliverWorkspaceIntegration!(root, { schemaVersion: 1, identity, commandId, integrationCommandId }, options), context, root, options,
      cliMode(context, json).mode === 'interactive' ? async (path, before, after, command) => await (await menuIo(context, locale)).ask(directoryPermissionCard(path, before, after, locale, command)) === 'yes' : undefined);
    emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data =>
      [data.status === 'working-tree-delivered' ? t('cli.task.integration.written', {}, locale) : t('cli.task.integration.delivered', { ref: data.plan.ref, commit: data.plan.commit }, locale), ...data.setAside?.length ? [t('cli.task.integration.setAside', { files: data.setAside.join(', ') }, locale)] : []].join('\n') }); return;
  }
  if (action === 'integration-adopt' || action === 'integration-rollback') {
    const commandId = values.get('--command-id') ?? (lightAdopt ? `cli-${action === 'integration-adopt' ? 'adopt' : 'rollback'}-${randomUUID()}` : undefined); if (!commandId) throw usage('--command-id');
    const sinks = { json, ...(context.stdout ? { stdout: context.stdout } : {}) };
    const render = (data: Awaited<ReturnType<TaskIntegrationAdoptHandler>>) => {
      const params = { ref: data.targetRef, from: data.fromCommit, to: data.toCommit, sequence: data.sequence };
      if (data.status === 'adopted' && data.verification.status === 'verified') return t('cli.task.integration.adoptedVerified', { ...params, run: data.verification.runId, kind: data.verification.kind, attempt: data.verification.attemptId }, locale);
      return data.status === 'adopted' ? t('cli.task.integration.adopted', params, locale) : t('cli.task.integration.rolledBack', params, locale);
    };
    if (action === 'integration-adopt') {
      const deliveryCommandId = values.get('--delivery-command-id'), targetRef = values.get('--target');
      if (!deliveryCommandId || !targetRef) throw usage(!deliveryCommandId ? '--delivery-command-id' : '--target');
      if (!context.adoptWorkspaceIntegration) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      const root = context.root ?? process.cwd(), verificationRunId = values.get('--verification-run');
      // The verifying kind is the installation's (config); the adoption application re-checks it against the same configuration.
      const verificationKind = verificationRunId === undefined ? undefined : (await loadConfig(root, options)).execution?.adoption.verification?.kind;
      if (verificationRunId !== undefined && verificationKind === undefined) throw ErrorRegistry.createError('ADOPTION_VERIFICATION_NOT_CONFIGURED');
      try {
        emit(await context.adoptWorkspaceIntegration(root, { schemaVersion: 2, commandId, identity, deliveryCommandId, targetRef,
        ...(verificationRunId === undefined || verificationKind === undefined ? {} : { verificationRunId, verificationKind }) }, options), { ...sinks, render }); return;
      } catch (error) {
        if (!json && (isCodedError(error, 'ADOPTION_NOT_VERIFIED') || isCodedError(error, 'ADOPTION_VERIFICATION_MISMATCH'))) {
          const current = await loadConfig(root, { ...options, heal: false, force: true }).catch(() => null);
          const plan = current && deliveryVerificationPlan(current);
          if (current && plan) (context.stderr ?? process.stderr).write(cliRecordText(verificationStep(identity, deliveryCommandId, plan.needsApproval, locale), getConfigKnownSecrets(current)) + '\n');
        }
        if (isCodedError(error, 'ADOPTION_TARGET_DENIED') && context.inspectRun) {
          const run = await context.inspectRun(root, { schemaVersion: 1, scopeId: identity.scopeId, runId: identity.runId }, options).then(value => value.run, () => null);
          const brief = run?.tasks.find(task => task.id === identity.taskId)?.resultBrief, delivered = brief?.runDelivery;
          if (brief?.attemptId === identity.attemptId && delivered && 'application' in delivered && delivered.application === 'working-tree' && delivered.state === 'delivered' && delivered.commandId === deliveryCommandId)
            throw ErrorRegistry.createError('ADOPTION_TARGET_DENIED', { params: { application: 'working-tree' } });
        }
        throw error;
      }
    }
    const adoptionCommandId = values.get('--adoption-command-id'), deliveryCommandId = values.get('--delivery-command-id');
    // F7-7 (A7): the person's No on the rollback card is one plain line and exit 1, as every declined card; it is not an error.
    const declined = (error: unknown): ExitCode => {
      if (!isCodedError(error, 'DELIVERY_CONFIRMATION_DECLINED') && !isCodedError(error, 'DELIVERY_CONFIRMATION_UNANSWERED')) throw error;
      emit(t('cli.task.integration.rollbackDeclined', {}, locale), { level: 'warning', ...context.stderr ? { stderr: context.stderr } : {}, ...sinks, json: false }); return EXIT_CODES.error;
    };
    if (!adoptionCommandId && deliveryCommandId) { // L1c: a working-tree delivery's files go back (the same card and authority as the delivery)
      if (!context.rollbackWorkingTreeDelivery) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      const back = await context.rollbackWorkingTreeDelivery(context.root ?? process.cwd(), { schemaVersion: 1, commandId, identity, deliveryCommandId }, options).catch(declined);
      if (typeof back === 'number') return back;
      const { history, ...receipt } = back;
      emit(receipt, { ...sinks,
        render: data => history === 'replayed' ? t('cli.task.integration.rollbackReceipt', { command: commandId }, locale)
          : history === 'sealed' ? t('cli.task.integration.rollbackSealed', {}, locale)
          : [t('cli.task.integration.filesRolledBack', { count: data.paths.length, files: data.paths.join(', ') }, locale), ...data.setAside?.length ? [t('cli.task.integration.setAside', { files: data.setAside.join(', ') }, locale)] : []].join('\n') }); return;
    }
    if (!adoptionCommandId) throw usage('--adoption-command-id');
    if (!context.rollbackWorkspaceIntegration) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const moved = await context.rollbackWorkspaceIntegration(context.root ?? process.cwd(), { schemaVersion: 1, commandId, identity, adoptionCommandId }, options).catch(declined);
    if (typeof moved === 'number') return moved;
    emit(moved, { ...sinks, render }); return;
  }
  if (action === 'transcript') {
    if (!context.inspectWorkerTranscript) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const result = await context.inspectWorkerTranscript(context.root ?? process.cwd(), identity, options);
    emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data => renderWorkerTranscript(data, locale) }); return;
  }
  if (action === 'integration-inspect') {
    const commandId = values.get('--command-id'); if (!commandId) throw usage('--command-id');
    if (!context.inspectWorkspaceIntegration) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const result = await context.inspectWorkspaceIntegration(context.root ?? process.cwd(), { schemaVersion: 1, identity, commandId }, options);
    emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data => {
      const statuses = { absent: t('cli.task.integration.absent', {}, locale), pending: t('cli.task.integration.pending', {}, locale),
        'manifest-recorded': t('cli.task.integration.recorded', {}, locale) };
      return [statuses[data.status], t('cli.task.integration.inspectNotice', {}, locale)].join('\n');
    } }); return;
  }
  if (action === 'integration-check') {
    if (!context.checkWorkspaceIntegration) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const { effective, ...result } = await context.checkWorkspaceIntegration(context.root ?? process.cwd(), identity, options); void effective; // file contents are `patch-preview`'s to print
    emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data =>
      [t('cli.task.integration.check', { source: data.observation.source, proposal: data.proposal }, locale), scopeLine(data.scope, locale)].join('\n') }); return;
  }
  if (action === 'integration-prepare') {
    const commandId = values.get('--command-id'), proposal = values.get('--proposal');
    if (!commandId || !proposal) throw usage(!commandId ? '--command-id' : '--proposal');
    if (!context.prepareWorkspaceIntegration) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const result = await context.prepareWorkspaceIntegration(context.root ?? process.cwd(), { schemaVersion: 1, commandId, identity, proposal, ...(values.has('--replaces-command-id') ? { replacesCommandId: values.get('--replaces-command-id')! } : {}) }, options);
    emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data =>
      t('cli.task.integration.prepared', { path: data.manifest.workspace }, locale) }); return;
  }
  if (action === 'patch-prepare' || action === 'patch-preview') {
    const handler = action === 'patch-prepare' ? context.prepareWorkspacePatch : context.previewWorkspacePatch;
    if (!handler) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const result = await handler(context.root ?? process.cwd(), identity, options);
    const heading = (data: typeof result) => t('cli.task.patch.heading', { task: identity.taskId, count: data.patch.changes.length }, locale);
    const notice = t('cli.task.patch.notice', {}, locale);
    if (action === 'patch-prepare' || json) {
      // JSON.stringify escapes C0 controls but leaves C1 (e.g. U+009B CSI) raw; worker-written bodies reach the terminal only safe (SEC-5S F1).
      emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data => terminalSafeText([
        heading(data), scopeLine(data.scope, locale), ...data.patch.changes.map(change => JSON.stringify(change)), notice,
      ].join('\n')) }); return;
    }
    if (!context.renderUnifiedDiff) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const render = context.renderUnifiedDiff;
    // Paths may carry C1 controls (the path schema refuses C0 and DEL only), so the whole human view is made terminal-safe too.
    emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data => terminalSafeText((() => {
      if (stat) {
        // The same per-file count the terminal delivery window shows (TESLIM-PENCERESI).
        const counted = patchStat(data.patch.changes, render);
        return [heading(data), scopeLine(data.scope, locale), ...counted.files.map(file => `${file.path} | +${file.added} -${file.removed}`),
          t('cli.task.patch.stat.summary', { count: counted.files.length, added: counted.added, removed: counted.removed }, locale), notice].join('\n');
      }
      const sections = data.patch.changes.map(change => patchBody(change, render));
      return [heading(data), scopeLine(data.scope, locale), ...sections.flatMap(section => [safeDiff(section.body, t('cli.task.patch.neutralised', {}, locale)), section.mode].filter(Boolean)), notice].join('\n');
    })()) }); return;
  }
  if (action === 'execute') {
    if (!context.executeTask) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const result = await context.executeTask(context.root ?? process.cwd(), identity, options);
    const waiting = result.execution.status === 'unresolved' ? result.execution.waiting : undefined;
    const reason = waiting ? readFailureReasonText(waiting.reason, locale) : undefined;
    emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data => [
      t('cli.task.execute.heading', data.execution.identity, locale),
      data.execution.status === 'terminal'
        ? t('cli.task.execute.terminal', { exitCode: data.execution.terminal?.exitCode ?? t('cli.value.none', {}, locale), signal: data.execution.terminal?.signal ?? t('cli.value.none', {}, locale) }, locale)
        : ({ prevented: t('cli.task.execute.prevented', {}, locale),
          unresolved: reason ? t('cli.task.execute.unresolvedReason', {}, locale) : t('cli.task.execute.unresolved', {}, locale) })[data.execution.status],
      ...(waiting ? [reason ?? t('cli.task.execute.unverifiedReason', {}, locale)] : []),
      t('cli.task.execute.notice', {}, locale),
    ].join('\n') }); return;
  }
  await evaluateTask(values, context, identity, json, usage);
}
