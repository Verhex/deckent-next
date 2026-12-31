import { renderAuditReason } from '#surfaces/core/doctor/index.js';
import { turnWaitText, isCodedError, assertRuntimeServiceStoppable, ErrorRegistry, EXIT_CODES, emit, formatDuration, loadConfig, matchRuntimeBuild, readBuildIdentity, t, terminalSafeText, type DeckentError, type ConfigLoadOptions, type ExitCode, type Locale, type ProductLayout } from '#platform/index.js';
import { configServiceState, shutdownCommandSchema, type CancellationRecoveryCommand, type CancellationRecoveryPageResult, type RuntimeServiceDescriptor,
  type RuntimeTurnWait, type RuntimeServiceDrainResult, type RunView, type ProgressionCursor, type ReconciliationRecoveryCommand, type ReconciliationRecoveryPage,
  inspectedServiceInstance, type ServiceShutdownAdmissionResult, type ShutdownCommand, type BackupScheduleObserver } from '#engine/index.js';
import { commandLocale } from '#surfaces/core/cli-kit/index.js';
import { formatClock, formatDuration as humanDuration } from '#surfaces/core/cli-human/index.js';
import type { AdminCommandContext } from './context.js';
import type { ENVIRONMENT_NOT_READY_CODE, ENVIRONMENT_TIMED_OUT_CODE, ENVIRONMENT_UNCERTAIN_CODE } from '#domain/index.js';
import { adminInteractive, adminSinks, askAdminCard, confirmOptions, reportCancelled } from './io.js';

/** The service journal line of a progression turn that stopped. PRE-7: an environment refusal parked the Run for its environment (an
 * installation defect, not a task failure); it is named so, with the requirement, never as "could not continue". JSON is unchanged. */
const ENVIRONMENT_NOT_READY: typeof ENVIRONMENT_NOT_READY_CODE = 'EXECUTION_ENVIRONMENT_NOT_READY', ENVIRONMENT_UNCERTAIN: typeof ENVIRONMENT_UNCERTAIN_CODE = 'EXECUTION_ENVIRONMENT_UNCERTAIN',
  ENVIRONMENT_TIMED_OUT: typeof ENVIRONMENT_TIMED_OUT_CODE = 'EXECUTION_ENVIRONMENT_TIMED_OUT';
export function runProgressionErrorText(query: Readonly<{ scopeId: string; runId: string }> | null | undefined,
  error: Pick<DeckentError, 'code'> & Partial<Pick<DeckentError, 'params' | 'localize' | 'message'>>, locale: Locale, needsExitReconciliation?: boolean): string {
  const prefix = query ? `${query.scopeId}/${query.runId}: ` : '', requirement = error.params?.['requirement'];
  // Only an authorized observation without outstanding exit evidence permits the generic re-proposal advice.
  if (needsExitReconciliation !== false && (error.code === 'RUN_PROGRESSION_PARK_UNAVAILABLE' || error.code === 'RUN_PROGRESSION_REPROPOSE_REQUIRED')) {
    const reason = error.code === 'RUN_PROGRESSION_PARK_UNAVAILABLE' ? t('run.progression.parkUnavailable', {}, locale)
      : t('run.progression.noAutomaticStart', {}, locale);
    const next = needsExitReconciliation ? t('run.exitEvidence.journalReconcile', {}, locale) : t('run.progression.journalInspect', {}, locale);
    return `${prefix}${reason} ${next}`;
  }
  if (error.code === ENVIRONMENT_NOT_READY && typeof requirement === 'string') return prefix + t('cli.runtime.runParkedEnvironment', { requirement }, locale);
  if (error.code === ENVIRONMENT_UNCERTAIN && typeof requirement === 'string') return prefix + t('cli.runtime.runParkedEnvironmentUncertain', { requirement, probe: String(error.params?.['probe'] ?? '—') }, locale);
  // E1: a timed-out probe held the Run for an explicit re-run (no answer, not an installation defect).
  if (error.code === ENVIRONMENT_TIMED_OUT && typeof requirement === 'string') return prefix + t('cli.runtime.runHeldEnvironmentTimedOut', { requirement }, locale);
  return `${prefix}${t('cli.runtime.runProgressionFailed', { code: error.code }, locale)}: ${error.localize?.(locale).message ?? error.message ?? error.code}`;
}
export type PreflightSweep = Readonly<{ removed: number; unsettled: readonly string[]; unlisted?: true; released?: number; held?: readonly string[]; settlementFailed?: readonly Readonly<{ probes: readonly string[]; code?: string }>[] }>;
/** The start journal of the probe sweep and hold reconcile; each held probe is named with its real cause (PRE7FU, Astra 2700 P2): removal not
 * proven (`held`) or proven removed but the ledger release failed (`settlementFailed`, with its typed code). */
export function preflightSweptText(result: PreflightSweep, locale: Locale): string {
  const held = result.held ?? [];
  return [result.unlisted ? t('cli.runtime.preflightUnlisted', {}, locale) : result.unsettled.length
    ? t('cli.runtime.preflightUnsettled', { removed: result.removed, probes: result.unsettled.join(', ') }, locale) : t('cli.runtime.preflightSwept', { removed: result.removed }, locale),
  ...(result.released ? [t('cli.runtime.preflightReleased', { count: result.released }, locale)] : []), ...(held.length ? [t('cli.runtime.preflightHeld', { probes: held.join(', ') }, locale)] : []),
  ...(result.settlementFailed ?? []).map(failure => t('cli.runtime.preflightSettlementFailed', { probes: failure.probes.join(', '), code: failure.code ?? '—' }, locale))].join('\n');
}
export interface RuntimeServiceHost {
  readonly endpoint: string;
  readonly layout: ProductLayout;
  readonly done: Promise<void>;
  stop(): Promise<RuntimeServiceDrainResult>;
}
export interface RuntimeServiceObserver extends BackupScheduleObserver {
  onAuditIntegrity?(status: import('#engine/index.js').AuditServiceStatus): void | Promise<void>;
  onQueryFailure?(event: { readonly code: string; readonly diagnosticId: string; readonly detail: string }): void | Promise<void>;
  onPreflightProbesSwept?(result: PreflightSweep): void | Promise<void>;
  onSameTurnRefused?(event: Readonly<{ turnId: string; invocationId: string | null; reason: string | null }>): void | Promise<void>;
  onRunProgression?(query: ProgressionCursor, result: Readonly<{ run: RunView; attempted: number; stopped: boolean; waitedForSlotMs?: number }>): void | Promise<void>;
  onRunProgressionError?(query: ProgressionCursor | null, error: Pick<DeckentError, 'code'> & Partial<Pick<DeckentError, 'params' | 'localize' | 'message'>>, needsExitReconciliation?: boolean): void | Promise<void>;
  onReconciliationPage?(command: ReconciliationRecoveryCommand, result: ReconciliationRecoveryPage): void | Promise<void>;
  onReconciliationError?(command: ReconciliationRecoveryCommand, error: { readonly code: string }): void | Promise<void>;
  onPage(command: CancellationRecoveryCommand, result: CancellationRecoveryPageResult): void | Promise<void>;
  onError(command: CancellationRecoveryCommand, error: { readonly code: string }): void | Promise<void>;
  onLedgerUpgraded?(upgrade: Readonly<{ from: number; to: number; backupPath: string }>): void | Promise<void>;
  onToolCallApprovalsExpired?(result: Readonly<{ expired: number; failed: number; keyUnavailable: boolean }>): void | Promise<void>;
  onTurnWait?(event: RuntimeTurnWait): void | Promise<void>;
  onIdleShutdown?(event: Readonly<{ afterMs: number }>): void | Promise<void>;
  onRuntimeSocketHealed?(event: Readonly<{ reason: 'parent-mode' }>): void | Promise<void>;
  onFamilyFollow?(event: { scopeId: string; channelId: string; modelId: string; previous: string }): void | Promise<void>;
  onToolchainRefresh?(event: Readonly<{ phase: 'started' | 'current' | 'failed' | 'unverified'; imageVersion: string | null; imageId: string | null; appliedProfiles: number; code: string | null }>): void | Promise<void>;
}
export type RuntimeServiceStartHandler = (root: string, observer: RuntimeServiceObserver, options: ConfigLoadOptions) => Promise<RuntimeServiceHost>;
export type RuntimeServiceDescribeHandler = (root: string, options: ConfigLoadOptions) => Promise<RuntimeServiceDescriptor>;
export type RuntimeServiceShutdownHandler = (root: string, command: ShutdownCommand, options: ConfigLoadOptions) => Promise<ServiceShutdownAdmissionResult>;
/** The files the product layout does not list (composition reads them; nothing is created): the real runtime socket, MCP definition files,
 * the selected secret store's files. */
export interface AdminPathsView { readonly schemaVersion: 1; readonly runtimeSocket: string | null; readonly mcp: Readonly<{ project: string; personal: string }> | null;
  readonly headlessLogins?: string | null;
  readonly secretStore: Readonly<{ store: string; files: readonly string[]; keyFile?: string | null }> }
export type AdminPathsHandler = (root: string, options: ConfigLoadOptions) => Promise<AdminPathsView>;

/** What the service is running now, from the configured scope's pool (local ledger read; null when it cannot be read). */
async function runningWork(context: AdminCommandContext, root: string, options: ConfigLoadOptions) {
  const config = await loadConfig(root, options).catch(() => null), scopeId = (config?.['terminal'] as { scopeId?: unknown } | undefined)?.scopeId;
  const admission = Boolean(config?.['admission']);
  if (typeof scopeId !== 'string') return { unread: 'no-scope', scopeId: '-' } as const;
  if (!context.inspectPoolHold) return { unread: '-', scopeId } as const;
  return context.inspectPoolHold(root, { schemaVersion: 1, scopeId }, options).then(view => ({ scopeId, running: view.occupancy.execution,
    evaluating: Math.max(0, view.occupancy.inFlight - view.occupancy.execution) }), (error: { code?: unknown } | null) => ({ unread: typeof error?.code === 'string' ? error.code : '-', scopeId, admission }) as const);
}
/** BeUser alpha.56.1 (Selin): the running work, or why it cannot be read now (no terminal scope, or the typed refusal). */
function workText(work: Awaited<ReturnType<typeof runningWork>>, locale: Locale, card = false): string {
  const params = 'unread' in work ? {} : { running: work.running, evaluating: work.evaluating, scope: terminalSafeText(work.scopeId) };
  if (!('unread' in work)) return card ? t('cli.runtime.card.work', params, locale) : t('cli.runtime.status.work', params, locale);
  if (work.unread === 'no-scope') return t('cli.runtime.status.workNoScope', {}, locale);
  // BeUser round 2 (SM4): the reason in words — a scope without a pool says so with its next step; any other refusal is its own typed message.
  // BeUser re-walk: without an admission pool in the settings the first step is the work kind (/setup), not `init pool` (which would refuse).
  if (work.unread === 'RUN_POOL_REQUIRED') return 'admission' in work && !work.admission ? t('cli.runtime.status.workNoKind', { scope: terminalSafeText(work.scopeId) }, locale)
    : t('cli.runtime.status.workNoPool', { scope: terminalSafeText(work.scopeId) }, locale);
  return t('cli.runtime.status.workFailed', { reason: ErrorRegistry.get(work.unread, locale)?.message ?? terminalSafeText(work.unread) }, locale);
}
/**
 * Owner CLI review 2026-10-19 (`runtime`), A48-D8: the status from what the descriptor carries — build (and whether it is this CLI's), start time
 * (a service since v33), configuration freshness, running work, socket.
 */
async function renderDescriptor(descriptor: RuntimeServiceDescriptor, context: AdminCommandContext, root: string, options: ConfigLoadOptions, locale: Locale): Promise<string> {
  const own = readBuildIdentity(), build = descriptor.build;
  const commit = build ? build.sourceCommit?.slice(0, 12) ?? build.sourceTreeSha256.slice(0, 12) : '', ownCommit = own?.sourceCommit?.slice(0, 12) ?? own?.sourceTreeSha256.slice(0, 12) ?? '-';
  const buildText = !build ? t('cli.runtime.status.buildUnknown', {}, locale) : !own ? t('cli.runtime.status.build', { commit }, locale)
    : matchRuntimeBuild(own, build) === 'same' ? t('cli.runtime.status.buildSame', { commit }, locale) : t('cli.runtime.status.buildOther', { commit, own: ownCommit }, locale);
  const freshness = await configServiceState(root, options, async () => descriptor);
  const work = await runningWork(context, root, options), paths = context.inspectAdminPaths ? await context.inspectAdminPaths(root, options).catch(() => null) : null;
  const manager = await context.runtimeServiceManager?.(descriptor.processId).catch(() => null) ?? null;
  const started = manager ? t('cli.runtime.status.managed', { manager: manager.manager, unit: terminalSafeText(manager.unit) }, locale)
    : descriptor.autoStarted ? t('cli.runtime.status.auto', {}, locale) : t('cli.runtime.status.manual', {}, locale);
  return [t('cli.runtime.status.running', { build: buildText }, locale),
    ...(descriptor.startedAt === undefined ? [] : [t('cli.runtime.status.since', { at: formatClock(descriptor.startedAt, locale), duration: humanDuration(Math.max(0, Date.now() - descriptor.startedAt), locale) }, locale)]),
    freshness === 'current' ? t('cli.runtime.status.config.current', {}, locale) : freshness === 'stale' ? t('cli.runtime.status.config.stale', {}, locale) : t('cli.runtime.status.config.unknown', {}, locale),
    workText(work, locale),
    ...(paths?.runtimeSocket ? [t('cli.runtime.status.socket', { path: terminalSafeText(paths.runtimeSocket) }, locale)] : []),
    descriptor.shutdownAvailable ? t('cli.runtime.status.service', { service: terminalSafeText(descriptor.identity.serviceId), instance: descriptor.instanceId.slice(0, 8), started }, locale)
      : t('cli.runtime.status.serviceUnconfigured', { instance: descriptor.instanceId.slice(0, 8), started }, locale),
    ...(descriptor.idleStopMs ? [t('cli.runtime.status.idle', { duration: humanDuration(descriptor.idleStopMs, locale) }, locale)] : [])].join('\n');
}
/** A person on a terminal confirms a stop or restart after seeing the work it affects; null work = not readable now (said so). */
async function confirmStop(context: AdminCommandContext, root: string, options: ConfigLoadOptions, locale: Locale, restart: boolean, building = false): Promise<boolean> {
  const work = await runningWork(context, root, options);
  return await askAdminCard(context, locale, { title: restart ? t('cli.runtime.card.restartTitle', {}, locale) : t('cli.runtime.card.shutdownTitle', {}, locale), body: [
    workText(work, locale, true), ...(building ? [t('cli.runtime.card.imageBuild', {}, locale)] : []),
    t('cli.runtime.card.effect', {}, locale), ...(restart ? [t('cli.runtime.card.restartEffect', {}, locale)] : [])], options: confirmOptions(locale),
    // Owner decision 220: only the restart card preselects Apply (Enter confirms once its opening guard ends); a stop stays unselected.
    ...(restart ? { initial: 'apply' } : {}) }) === 'apply';
}

function waitForStop(signal: AbortSignal): Promise<void> {
  return signal.aborted ? Promise.resolve() : new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
}
/** Foreground local host. Normal CLI/MCP calls never start it; only the interactive terminal starts `runtime serve` in the
 * background when no service answers (owner 2026-09-23). */
export async function runtimeCommand(argv: readonly string[], context: AdminCommandContext): Promise<void | ExitCode> {
  const action = argv[1] === 'stop' ? 'shutdown' : argv[1];
  if (!['serve', 'describe', 'shutdown', 'restart', '--help', '-h'].includes(action ?? '')) throw ErrorRegistry.createError('CLI_USAGE');
  let json = false, force = false; let language: string | undefined; const shutdown: Record<string, string> = {};
  for (let i = 2; i < argv.length; i++) {
    const value = argv[i]!;
    if (value === '--json') { if (json) throw ErrorRegistry.createError('CLI_USAGE'); json = true; continue; }
    if (value === '--no-color') continue;
    if (value === '--force' && action === 'shutdown') { if (force) throw ErrorRegistry.createError('CLI_USAGE'); force = true; continue; }
    if (value === '--lang') { language = argv[++i]; if (!language || language.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE'); continue; }
    const field = { '--service': 'serviceId', '--instance': 'instanceId', '--command-id': 'commandId', '--reason': 'reason' }[value];
    if (action === 'shutdown' && field) {
      const supplied = argv[++i];
      if (!supplied || supplied.startsWith('-') || shutdown[field] !== undefined) throw ErrorRegistry.createError('CLI_USAGE');
      shutdown[field] = supplied; continue;
    }
    throw ErrorRegistry.createError('CLI_USAGE');
  }
  const locale = commandLocale(context, language);
  if (action === '--help' || action === '-h') {
    if (json) throw ErrorRegistry.createError('CLI_USAGE');
    emit(t('cli.help.runtime', {}, locale), adminSinks(context));
    return;
  }
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env };
  const output = (value: unknown, render: () => string, level: 'info' | 'error' = 'info') => emit(value, { json, level, ...adminSinks(context), render });
  const waitText = (waiting: RuntimeTurnWait) => turnWaitText(waiting, locale);
  const onTurnWait = (waiting?: RuntimeTurnWait) => { if (!json && waiting) emit(waitText(waiting), adminSinks(context)); };
  const interactive = adminInteractive(context, json), cancelled = () => { reportCancelled(context, locale); return EXIT_CODES.error; };
  if (action === 'describe') {
    if (!context.describeRuntimeService || Object.keys(shutdown).length) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
    let descriptor: RuntimeServiceDescriptor;
    try { descriptor = await context.describeRuntimeService(root, options); }
    catch (error) {
      // A stopped service is a successful status read for a person (exit 0). `--json` keeps the typed LOCAL_RUNTIME_UNAVAILABLE document and
      // its exit 1: release tooling reads a failing `describe --json` as "service absent", so that contract is unchanged.
      if (json || !isCodedError(error, 'LOCAL_RUNTIME_UNAVAILABLE')) throw error;
      const paths = context.inspectAdminPaths ? await context.inspectAdminPaths(root, options).catch(() => null) : null;
      emit([t('cli.runtime.status.stopped', {}, locale), ...(paths?.runtimeSocket ? [t('cli.runtime.status.socketAbsent', { path: terminalSafeText(paths.runtimeSocket) }, locale)] : [])].join('\n'), adminSinks(context));
      return;
    }
    const text = json ? '' : await renderDescriptor(descriptor, context, root, options, locale);
    output(descriptor, () => text);
    return;
  }
  if (action === 'restart') {
    // Managed restart: the governed stop (waits for drain and the endpoint's absence), then a start from the current build and configuration.
    if (!context.restartRuntimeService || Object.keys(shutdown).length) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
    // BeUser M-09: a service that is not running has no work to confirm stopping; the restart starts it (detached).
    const inspected = context.describeRuntimeService && await inspectedServiceInstance(() => context.describeRuntimeService!(root, options)), absent = inspected === null;
    const building = !absent && await context.runningImageBuild?.(root, options).catch(() => false) === true; // BeUser D-01: never stop a background image build silently
    if (!absent && interactive && !await confirmStop(context, root, options, locale, true, building)) return cancelled();
    if (!json) emit(t('cli.runtime.restartWaiting', {}, locale), adminSinks(context));
    const restarted = await context.restartRuntimeService(root, options, inspected, onTurnWait), started = { pid: restarted.pid ?? '-', instanceId: restarted.instanceId.slice(0, 8) };
    output(restarted, () => [(params => absent ? t('cli.runtime.startedAbsent', params, locale) : t('cli.runtime.restarted', params, locale))(started), ...(building ? [t('cli.runtime.imageBuildStopped', {}, locale)] : [])].join('\n'));
    return;
  }
  const { reason, ...ids } = shutdown; let inspected: string | undefined, unread: { readonly error: unknown } | undefined;
  if (action === 'shutdown' && context.describeRuntimeService) {
    // BeUser alpha.56.1 (Selin), F3: the stop check MCP and the SDK share; `--force` is the person's explicit override, which no AI or script
    // surface has. A stop without identity fields stops only the instance described here; a failed read ends the stop (only `--force` with an explicit identity still sends); a rejected manager lookup fails the command.
    await context.describeRuntimeService(root, options).then(descriptor => { inspected = descriptor.instanceId; return force || !context.runtimeServiceManager ? undefined : assertRuntimeServiceStoppable(descriptor.processId, context.runtimeServiceManager, true); }, (error: unknown) => { unread = { error }; });
  }
  if (action === 'shutdown' && Object.keys(ids).length === 0 && context.stopRuntimeService) {
    // No identity fields: the system builds the governed command from the live descriptor. Owner CLI review 2026-10-19: a person confirms on a
    // card after seeing the running work (the reason is optional there); any other caller names its reason (`--reason`, audited).
    if (!interactive && !reason?.trim()) throw ErrorRegistry.createError('RUNTIME_SHUTDOWN_REASON_REQUIRED');
    if (unread) throw unread.error;
    if (interactive && !await confirmStop(context, root, options, locale, false, await context.runningImageBuild?.(root, options).catch(() => false) === true)) return cancelled();
    const stopped = await context.stopRuntimeService(root, options, reason?.trim() || t('cli.runtime.reason.terminal', {}, locale), inspected);
    onTurnWait(stopped.result.waiting);
    output(stopped.result, () => t('cli.runtime.shutdownAdmitted', { serviceId: terminalSafeText(stopped.command.serviceId), instanceId: stopped.command.instanceId.slice(0, 8) }, locale));
    return;
  }
  if (action === 'shutdown') {
    if (!context.shutdownRuntimeService) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
    const command = shutdownCommandSchema.safeParse({ schemaVersion: 1, ...shutdown });
    if (!command.success) throw ErrorRegistry.createError('CLI_USAGE');
    if (unread && !force) throw unread.error; // no manager check was possible
    const result = await context.shutdownRuntimeService(root, command.data, options);
    onTurnWait(result.waiting);
    output(result, () => t('cli.runtime.shutdownAdmitted', { serviceId: terminalSafeText(command.data.serviceId), instanceId: command.data.instanceId.slice(0, 8) }, locale));
    return;
  }
  if (!context.startRuntimeService || !context.signal) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
  const host = await context.startRuntimeService(root, {
    onQueryFailure: async event => { output({ schemaVersion: 1, event: 'query-failed', ...event },
      () => event.code === 'QUERY_UNEXPECTED_FAILURE' ? `${t('error.QUERY_UNEXPECTED_FAILURE', { errorClass: 'Error', diagnosticId: event.diagnosticId }, locale)}: ${event.detail}`
        : `${event.code} (${event.diagnosticId}): ${event.detail}`, 'error'); },
    onRunProgression: async (query, result) => {
      if (result.attempted || result.run.tasks.every(task => ['accepted', 'failed', 'cancelled'].includes(task.phase))) {
        output({ schemaVersion: 1, event: 'run-progression', query, result },
          () => t('cli.runtime.runProgression', { runId: query.runId, count: result.attempted }, locale));
      }
    },
    onSameTurnRefused: async event => { output({ schemaVersion: 1, event: 'same-turn-refused', ...event }, () => t('cli.runtime.sameTurnRefused', { turnId: event.turnId,
      invocationId: event.invocationId ?? '-', reason: event.reason ?? '-' }, locale), 'error'); },
    onPreflightProbesSwept: async result => { const failed = result.unlisted || result.unsettled.length > 0 || !!result.held?.length || !!result.settlementFailed?.length;
      output({ schemaVersion: 1, event: 'preflight-probes-swept', result }, () => preflightSweptText(result, locale), failed ? 'error' : 'info'); },
    onRunProgressionError: async (query, error, reconcile) => {
      output({ schemaVersion: 1, event: 'run-progression-failed', query, code: error.code, params: error.params }, () => runProgressionErrorText(query, error, locale, reconcile), 'error');
    },
    onReconciliationPage: async (command, result) => {
      const changed = result.outcomes.filter(outcome => outcome.status !== 'skipped');
      if (changed.length) output({ schemaVersion: 1, event: 'reconciliation', command, result },
        () => t('cli.runtime.reconciliation', { count: changed.length }, locale));
    },
    onReconciliationError: async (_command, error) => {
      output({ schemaVersion: 1, event: 'reconciliation-failed', code: error.code },
        () => t('cli.runtime.reconciliationFailed', { code: error.code }, locale), 'error');
    },
    onPage: async (command, result) => { const outcomes = result.outcomes ?? [];
      if (outcomes.length) output({ schemaVersion: 1, event: 'recovery', command, result },
        () => t('cli.runtime.recovery', { count: outcomes.length }, locale)); },
    onError: async (_command, error) => { output({ schemaVersion: 1, event: 'recovery-failed', code: error.code },
      () => t('cli.runtime.recoveryFailed', { code: error.code }, locale), 'error'); },
    onBackup: async event => { const code = event.code === 'SECRET_STORE_TRUST_REQUIRED'
        ? ErrorRegistry.createError(event.code, { locale, params: { reason: event.reason ?? '', scope: event.scope ?? '', path: '-' } }).message : event.code ?? '-';
      const trigger = event.trigger === 'daily' ? t('cli.backup.trigger.daily', {}, locale) : t('cli.backup.trigger.before-upgrade', {}, locale);
      output({ schemaVersion: 1, event: 'backup-schedule', ...event },
        () => event.status === 'created' ? t('cli.backup.scheduled', { trigger }, locale)
          : event.status === 'skipped' ? t('cli.backup.scheduleSkipped', { trigger, set: event.set ?? '-', code: event.code ?? '-' }, locale)
          : event.status === 'retained' ? t('cli.backup.scheduleRetained', { code }, locale) : event.trigger === 'daily' ? t('cli.backup.scheduleFailed', { trigger, code }, locale) : t('cli.backup.upgradeUnbacked', { code, set: event.set ?? '-', age: formatDuration(event.ageMs ?? 0) }, locale), event.status === 'created' ? 'info' : 'error'); },
    onRuntimeSocketHealed: async event => { output({ schemaVersion: 1, event: 'runtime-socket-healed', ...event }, () => t('cli.runtime.socketHealed', {}, locale)); },
    onTurnWait: event => { output({ schemaVersion: 1, event: 'waiting-replies', ...event }, () => waitText(event)); },
    onIdleShutdown: async event => { output({ schemaVersion: 1, event: 'idle-shutdown', ...event },
      () => t('cli.runtime.idleShutdown', { duration: formatDuration(event.afterMs) }, locale)); },
    onAuditIntegrity: async status => { output({ schemaVersion: 1, event: 'audit-integrity', ...status },
      () => status.status === 'ready' ? t('cli.audit.service', { status: t('cli.audit.service.ready', {}, locale) }, locale)
        : t('cli.audit.service.degradedReason', { status: t('cli.audit.service.degraded', {}, locale), reason: status.reason === 'not-verified' ? t('cli.audit.reason.not-verified', {}, locale)
          : renderAuditReason(status.reason ?? status.verifications.find(value => value.status !== 'match')?.reason ?? 'unavailable', locale) }, locale)); },
    onLedgerUpgraded: async upgrade => { output({ schemaVersion: 1, event: 'ledger-upgraded', ...upgrade },
      () => t('cli.runtime.ledgerUpgraded', { from: upgrade.from, to: upgrade.to, backup: upgrade.backupPath }, locale)); },
    // WORKER-AUTO-REFRESH: the background refresh reports its typed events here; none of them delays or fails readiness.
    onFamilyFollow: event => { output({ schemaVersion: 1, event: 'worker-family-followed', ...event },
      () => t('models.family.notice', { model: terminalSafeText(event.modelId), previous: terminalSafeText(event.previous), scope: terminalSafeText(event.scopeId) }, locale)); },
    onToolchainRefresh: async event => { output({ ...event },
      () => event.phase === 'started' ? t('cli.runtime.toolchainRefreshStarted', {}, locale)
        : event.phase === 'failed' ? t('cli.runtime.toolchainRefreshFailed', { code: event.code ?? 'UNKNOWN' }, locale)
        // Owner 114: profiles moved to the new image are named (HEAD's applied sentence); the rest stays unverified.
        : event.phase === 'unverified' ? event.appliedProfiles > 0 ? [t('cli.runtime.toolchainRefreshUpdated', { version: event.imageVersion ?? '-', count: event.appliedProfiles }, locale),
          t('cli.runtime.toolchainRefreshUnverifiedRest', { code: event.code ?? 'UNKNOWN' }, locale)].join(' ') : t('cli.runtime.toolchainRefreshUnverified', { code: event.code ?? 'UNKNOWN' }, locale)
        : event.imageId ? t('cli.runtime.toolchainRefreshUpdated', { version: event.imageVersion ?? '-', count: event.appliedProfiles }, locale)
        : t('cli.runtime.toolchainRefreshCurrent', {}, locale), event.phase === 'failed' ? 'error' : 'info'); },
    onToolCallApprovalsExpired: async result => { output({ schemaVersion: 1, event: 'tool-call-approvals-expired', ...result },
      () => result.keyUnavailable ? t('cli.runtime.toolCallApprovalsKeyUnavailable', {}, locale)
        : t('cli.runtime.toolCallApprovalsExpired', { expired: result.expired, failed: result.failed }, locale), result.failed || result.keyUnavailable ? 'error' : 'info'); },
  }, options);
  try {
    output({ schemaVersion: 1, event: 'ready', endpoint: host.endpoint }, () => t('cli.runtime.ready', { endpoint: host.endpoint }, locale));
  } catch (error) { await host.stop(); throw error; }
  // Host completion handlers are attached before any other await so a failing host is never an unhandled rejection.
  const finished = Promise.race([waitForStop(context.signal).then(() => true), host.done.then(() => false)]);
  finished.catch(() => undefined); // marks an early host failure handled; `await finished` below still surfaces it
  // Optional startup currency report (policy data, read-only): advisory only; it never builds, updates or affects readiness.
  try {
    const startupPolicy = (await loadConfig(root, options)).toolchains.update;
    if (startupPolicy.atStartup && startupPolicy.mode !== 'auto' && context.inspectToolchainCurrency) { // `auto` refreshes in the service itself
      try { const report = await context.inspectToolchainCurrency(root, options); output({ schemaVersion: 1, event: 'toolchains', report },
        () => t('cli.runtime.toolchains', { count: report.providers.filter(entry => entry.status === 'stale').length }, locale)); }
      catch (error) { output({ schemaVersion: 1, event: 'toolchains-failed', code: error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : 'UNKNOWN' },
        () => t('cli.runtime.toolchainsFailed', {}, locale)); }
    }
  } catch { /* Configuration unavailable to the startup report: silent, the service itself already reported readiness. */ }
  const stoppedBySignal = await finished;
  if (!stoppedBySignal) return;
  const result = await host.stop();
  output({ schemaVersion: 1, event: 'stopped', ...result }, () => t('cli.runtime.stopped', { state: result.state === 'clean' ? t('cli.runtime.clean', {}, locale) : t('cli.runtime.incomplete', {}, locale) }, locale), result.state === 'clean' ? 'info' : 'error');
  if (result.state === 'incomplete') throw ErrorRegistry.createError('RUNTIME_SERVICE_SHUTDOWN_INCOMPLETE');
  await host.done;
}
