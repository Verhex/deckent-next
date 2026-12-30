import { randomUUID } from 'node:crypto';
import { isRunIntentResult } from '#engine/index.js';
import { brainPlanCommandSchema } from '#domain/index.js';
import { isModelCapacityRefusal } from '#surfaces/core/recovery-text/index.js';
import { brainProposalLines, reusableCommandText } from '#surfaces/core/run-planning/index.js';
import { PACKAGE_NAME, emit, getConfigKnownSecrets, loadConfig, resolveLocale, ErrorRegistry, clockText, DeckentError, isUnconfirmedAdmission, admissionRecovery, isCodedError, t, type Locale } from '#platform/index.js';
import type { BrainPlanProgress } from '#domain/index.js';
import { cliRecordText } from '#surfaces/core/cli-human/index.js';
import { cliUsage, commandLocale } from '#surfaces/core/cli-kit/index.js';
import type { RunCommandContext } from './context.js';
export async function doCommand(argv: readonly string[], context: RunCommandContext, initialLocale: Locale = resolveLocale(undefined, context.env)) {
  const languageAt = argv.indexOf('--lang');
  initialLocale = commandLocale(context, languageAt < 0 ? undefined : argv[languageAt + 1]);
  const values = new Map<string, string>(); let json = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json' && !json) { json = true; continue; }
    if (arg === '--no-color') continue;
    if (!['--request', '--scope', '--command-id', '--lang'].includes(arg) || values.has(arg)) throw cliUsage('do', undefined, initialLocale);
    const value = argv[++i]; if (!value || value.startsWith('--')) throw cliUsage('do', undefined, initialLocale, arg);
    values.set(arg, value);
  }
  if (!context.planRun) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env }, config = await loadConfig(root, options);
  const locale = resolveLocale(values.get('--lang'), context.env, config.language); context.onLocale?.(locale);
  const scopeId = values.get('--scope');
  if (!scopeId) throw ErrorRegistry.createError('CLI_SCOPE_REQUIRED', { locale, params: { command: `${PACKAGE_NAME} ${argv[0]}`, scopes: '-' } });
  const intent = values.get('--request'); if (!intent) throw cliUsage('do', undefined, locale, '--request');
  const command = brainPlanCommandSchema.parse({ schemaVersion: 1, commandId: values.get('--command-id') ?? randomUUID(), scopeId, intent });
  const known = getConfigKnownSecrets(config);
  const shown = cliRecordText(command.commandId, known), hidden = shown === command.commandId ? '' : ` ${reusableCommandText(command.commandId, known, locale)}`;
  // f3 (owner Q-H4): a quota wait is shown on stderr (stdout keeps the one result, --json included); Ctrl+C cancels it through the signal.
  const stderr = context.stderr ?? process.stderr;
  const observe = (progress: BrainPlanProgress) => { stderr.write(`${progress.kind === 'billing-switch' ? t('siwc.switch.notice', { model: progress.reference.modelId }, locale) : progress.kind === 'quota-wait'
    ? t('brainwait.cli', { time: clockText(progress.untilMs), attempt: progress.attempt, maxAttempts: progress.maxAttempts }, locale)
    : t('brainwait.resumed', { attempt: progress.attempt }, locale)}\n`); };
  const permission = await context.gitDeliveryPermission?.(root, options).catch(() => null);
  if (permission) stderr.write(`${ErrorRegistry.createError('PATCH_UNSAFE', { params: { ...permission, reason: 'git-directory-write' }, locale }).message}\n`);
  const result = await context.planRun(root, command, { ...options, env: { ...options.env, DECKENT_LANGUAGE: locale } }, context.signal, observe).catch(async (error: unknown) => {
    // Acceptance walk B: `do` plans with the saved default model; a model chosen in the terminal for that session only is not saved, so the step is named.
    if (isCodedError(error, 'TERMINAL_CHAT_NOT_CONFIGURED')) stderr.write(`${t('climodels.do.defaultModel', { choice: t('tui.panel.model.sessionAndDefault', {}, locale) }, locale)}\n`);
    if (error instanceof DeckentError && isUnconfirmedAdmission(error.code)) {
      stderr.write(`${admissionRecovery(shown, locale, !json && error.code !== 'RUN_PROPOSAL_OUTCOME_UNKNOWN')}${hidden}\n`);
    }
    // No free place: the jobs that hold one, each read under this person's own inspection rights. The barrel reaches the terminal UI, so only a refusal loads it.
    if (isModelCapacityRefusal(error) && context.inspectRun && context.inspectSurfaceRunIds) {
      const { capacityHolderLines } = await import('#surfaces/core/terminal-ledger/index.js');
      const lines = await capacityHolderLines({ listRunIds: select => context.inspectSurfaceRunIds!(root, scopeId, options, undefined, select),
        inspectRun: async runId => (await context.inspectRun!(root, { schemaVersion: 1, scopeId, runId }, options)).run }, locale);
      stderr.write(`${lines.join('\n')}\n`);
    }
    throw error;
  });
  // The receipt may repeat the supplied id in multiple nested fields. Keep JSON valid and the command untouched.
  const display = shown === command.commandId ? result : JSON.parse(JSON.stringify(result, (_key, value) =>
    typeof value === 'string' ? value.replaceAll(command.commandId, () => shown) : value)) as typeof result;
  emit(display, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: value => [t('cli.do.command', { command: shown }, locale), ...brainProposalLines(value, locale),
    ...(!isRunIntentResult(value) && value.proposal.approval ? [hidden ? `${t('cli.do.afterApproval.hidden', {}, locale)}${hidden}` : t('cli.do.afterApproval', { command: shown }, locale)] : [])].join('\n') });
}
