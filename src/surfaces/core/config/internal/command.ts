import { FAMILY_FOLLOW_KEY } from '#platform/index.js';
import { randomUUID } from 'node:crypto';
import { shellWord, ErrorRegistry, isCodedError, PACKAGE_NAME } from '#platform/index.js';
import { GLOBAL_WRITE_IDENTITY, MODEL_ROLE_REPAIR, configDisplayView, getConfigKnownSecrets, getConfigValue, globalConfigEnvironment, globalConfigOptions, isAgentEnvironmentIndex, loadConfig, type ConfigLoadOptions, type ConfigWarning, type ExitCode } from '#platform/index.js';
import { emit, formatValue } from '#platform/index.js';
import { isSensitiveConfigKey, redactSensitive, resolveLocale, t, terminalSafeText, type Locale } from '#platform/index.js';
import type { VerifiedPrincipal } from '#domain/index.js';
import { configServiceState, configWriteOperation, isProtectedConfigWrite, parseConfigInput, permitCoverageRows, type PermitCoverage, type ConfigApplication, type ConfigChangeOutcome, type ConfigFieldView, type DescribeService } from '#engine/index.js';
import { commandLocale, type CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import { type TargetPermissionHost, requestTargetPermission, askCliCard, cliMode, cliTableStyle } from '#surfaces/core/cli-human/index.js';
import { classReviewLines, classReviewOptions } from './class-review.js';
import { applyOperationsBaseline, operationsBaselineOffer, registersOperations, type OwnerBaselineOpener } from './operations-baseline.js';
import { applyGuidance, applyWord, configValueWord, fieldDescription, renderConfigExplanation, renderConfigInspection, schemaWord, sourceWord } from './render.js';
import { configValueModel } from './choices.js';
import { configChoiceWords, narrowConfigPanel, renderConfigKeyList, renderConfigLeaves, renderConfigOverrides, type ConfigPanelOpener } from './cli-view.js';

export type ConfigApplicationFactory = (root: string, options: ConfigLoadOptions) => ConfigApplication;
export interface ConfigCommandContext extends CliBaseContext, TargetPermissionHost {
  configChoiceSources?: (root: string, options: ConfigLoadOptions) => import('./choices.js').ConfigChoiceSourcePort;
  configApplication?: ConfigApplicationFactory;
  loadInstallationIdentity?: (root: string, options: ConfigLoadOptions) => Promise<unknown>;
  /** Read-only service describe: a restart-apply change is compared with what the running service started with. */
  describeRuntimeService?: DescribeService;
  /** What the turned-on job delivery permit reaches, said right after a change that leaves it on (null = off). */
  inspectPermitCoverage?: (root: string, options: ConfigLoadOptions) => Promise<PermitCoverage | null>;
  /** The scorecard aggregator's identity and whether it can sign: turning scorecards on without its key writes nothing, said right after the change. */
  inspectCatalogAggregator?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<{ readonly principal: { readonly issuer: string; readonly subject: string }; readonly ready: boolean }>;
  resolveConfigPrincipal?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<VerifiedPrincipal>;
  /** C-SETUP: the `/config` window on a person's terminal (bare `deckent config`, `config set <key>` without a value). */
  openConfigPanel?: ConfigPanelOpener;
  /** BeUser ZEY-02: the installer's founder-baseline preview/apply, offered after a person registers operations (person terminal only). */
  openOwnerBaselineInstallation?: OwnerBaselineOpener;
}
interface Parsed { readonly args: string[]; json: boolean; global: boolean; help: boolean; verbose: boolean; language?: string; expect?: string; scope?: string; commandId?: string }
function parse(argv: readonly string[]): Parsed {
  const result: Parsed = { args: [], json: false, global: false, help: false, verbose: false };
  const valued = { '--lang': 'language', '--expect': 'expect', '--scope': 'scope', '--command-id': 'commandId' } as const;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json' || arg === '--global' || arg === '--help' || arg === '-h' || arg === '--verbose') {
      const key = arg === '--json' ? 'json' : arg === '--global' ? 'global' : arg === '--verbose' ? 'verbose' : 'help'; if (result[key]) throw ErrorRegistry.createError('CLI_USAGE'); result[key] = true;
    } else if (arg === '--no-color') continue;
    else if (Object.hasOwn(valued, arg)) {
      const key = valued[arg as keyof typeof valued], value = argv[++i];
      if (!value || value.startsWith('--') || result[key] !== undefined) throw ErrorRegistry.createError('CLI_USAGE'); result[key] = value;
    } else if (arg.startsWith('--')) throw ErrorRegistry.createError('CLI_USAGE');
    else result.args.push(arg);
  }
  return result;
}
export async function configCommand(argv: readonly string[], context: ConfigCommandContext): Promise<void | ExitCode> {
  const parsed = parse(argv), root = context.root ?? process.cwd();
  // L-KIT: one language per call (flag, environment, config `language`, system); the host already read config, so `explain`/`validate` follow it too.
  let locale = commandLocale(context, parsed.language);
  const relocale = (language: unknown) => {
    if (!parsed.language && !context.locale) { locale = resolveLocale(undefined, env, typeof language === 'string' ? language : undefined); context.onLocale?.(locale); }
  };
  const sinks = { json: parsed.json, ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) };
  const action = parsed.args[0], keyPath = parsed.args[1], isWrite = action === 'set' || action === 'unset';
  const style = () => cliTableStyle(context), person = () => cliMode(context, parsed.json).mode === 'interactive';
  if (parsed.help) { emit(t('config.surface.help', {}, locale), { ...sinks, json: false }); return; }
  const supplied = context.env ?? process.env;
  const onWarning = (warning: ConfigWarning) => emit(warning, { ...sinks, level: 'warning', render: value => value.message });
  if (action === 'allow-target') {
    if (!person()) throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: configWriteOperation('set', 'execution.adoption.targets') } });
    if (!context.allowAdoptionTarget || !keyPath || parsed.args.length !== 2 || parsed.global || parsed.verbose || Boolean(parsed.commandId) !== Boolean(parsed.expect))
      throw ErrorRegistry.createError('CLI_USAGE');
    const options: ConfigLoadOptions = { env: await globalConfigEnvironment(supplied), heal: false, onWarning };
    const config = await loadConfig(root, options), scope = parsed.scope ?? (config['terminal'] as { scopeId?: string } | undefined)?.scopeId;
    if (!scope) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
    const retry = parsed.commandId ? { commandId: parsed.commandId, expect: parsed.expect === 'absent' ? null : parsed.expect! } : undefined;
    const ttl = AbortSignal.timeout(config.approvals.sessionTtlMs);
    const result = await requestTargetPermission((...args) => context.allowAdoptionTarget!(root, options, ...args, retry), keyPath, scope, locale,
      async card => await askCliCard(card, { ...context, locale, agentEnvironment: context.agentEnvironment, signal: context.signal ? AbortSignal.any([ttl, context.signal]) : ttl }) === 'yes');
    emit(result.note, { ...sinks, json: false }); return;
  }
  // BeUser E-11: name the flag and say it belongs to set/unset, instead of a bare "invalid arguments".
  if (!isWrite && (parsed.expect || parsed.scope || parsed.commandId)) throw ErrorRegistry.createError('CLI_USAGE', { locale, params: { command: [PACKAGE_NAME, argv[0], action].filter(Boolean).join(' '),
    flag: parsed.scope ? '--scope' : parsed.expect ? '--expect' : '--command-id', usage: t('config.surface.writeOnlyFlag', {}, locale) } });
  if (parsed.verbose && action !== 'explain') throw ErrorRegistry.createError('CLI_USAGE');
  // alpha.55.1: a write of a protected root is refused off a person's terminal before anything is read (`set <key>` alone writes nothing).
  if (isWrite && keyPath && parsed.args.length === (action === 'set' ? 3 : 2)) assertConfigPerson(context, action as 'set' | 'unset', keyPath, parsed.json, locale);
  const env = parsed.global ? await globalConfigEnvironment(supplied) : supplied;
  // Only the source read may see a conflicting overlay. The governed writer validates the full replacement.
  const repair = parsed.global && (action === 'get' || isWrite) && keyPath?.split('.')[0] === 'model_roles';
  const source = { env, heal: false, locale, requireValidGlobal: action === 'get' || action === 'explain', ...(repair ? { [MODEL_ROLE_REPAIR]: true } : {}) };
  const options: ConfigLoadOptions = { ...source, onWarning };
  if (action === 'get') {
    if (parsed.args.length > 2) throw ErrorRegistry.createError('CLI_USAGE');
    const config = await loadConfig(root, { ...options, heal: true, globalOnly: parsed.global });
    relocale(config.language);
    // Config owns its bootstrap fence, recovery lock and warnings. Identity observation follows that load,
    // so the dispatcher's non-healing language/identity probe cannot preempt recovery or inspect project for --global.
    await context.loadInstallationIdentity?.(root, { ...source, globalOnly: parsed.global });
    const display = configDisplayView(config);
    // K3: an index of the floored marker list is the written layer's own element (the one `set`/`unset` edit), from the same field view as `explain`.
    if (keyPath !== undefined && isAgentEnvironmentIndex(keyPath) && context.configApplication) {
      const [field] = (await context.configApplication(root, { ...options, globalOnly: parsed.global }).inspect({ keyPath, layer: parsed.global ? 'global' : 'project' })).fields;
      emit(field?.value ?? null, { ...sinks, mode: config.output_mode, render: data => data === null ? t('config.surface.notDefined', {}, locale) : formatValue(data) }); return;
    }
    let value: unknown;
    try { value = keyPath === undefined ? display : getConfigValue(display, keyPath); }
    catch (error) {
      // An optional section (inference_serving, operations, ...) the registry declares but this installation leaves out is "not defined", not unknown.
      if (keyPath === undefined || !context.configApplication) throw error;
      let field: ConfigFieldView;
      try { field = await context.configApplication(root, { ...options, globalOnly: parsed.global }).explain({ keyPath }); }
      catch (cause) { if (isCodedError(cause, 'CONFIG_READ_IO_HOLD')) throw cause; throw error; }
      if (field.defaultValue !== undefined) {
        emit(field.defaultValue, { ...sinks, mode: config.output_mode, render: data => t('config.surface.effectiveDefault', { key: keyPath, value: formatValue(data), source: sourceWord('default', locale) }, locale) }); return;
      }
      emit(null, { ...sinks, mode: config.output_mode, render: () => t('clisetup.config.undefined', { key: keyPath }, locale) }); return;
    }
    // A person reads a group as rows (one per leaf, cut to the width); JSON and a single value keep the compatible output.
    const grouped = !parsed.json && config.output_mode !== 'json' && value !== null && typeof value === 'object';
    emit(value, { ...sinks, mode: config.output_mode, render: grouped ? data => renderConfigLeaves(data, keyPath ?? '', locale, style()) : formatValue }); return;
  }
  await context.loadInstallationIdentity?.(root, { ...source, globalOnly: parsed.global, ...(parsed.global && isWrite ? { [GLOBAL_WRITE_IDENTITY]: true } : {}) });
  if (!context.configApplication) throw ErrorRegistry.createError('CLI_USAGE', { params: { usage: t('config.surface.unavailable', {}, locale) } });
  const app = context.configApplication(root, { ...options, globalOnly: parsed.global && !isWrite }), layer = parsed.global ? 'global' as const : 'project' as const;
  if (action === undefined && parsed.args.length === 0) {
    // A person on a terminal gets the terminal's own `/config` window (one implementation); everyone else the overrides summary.
    if (!parsed.json && !parsed.global && context.openConfigPanel && person()) { await openPanel(context, root, options, locale, null, sinks); return; }
    const view = await app.inspect({ layer });
    relocale(view.fields.find(field => field.key === 'language')?.value);
    emit(view, { ...sinks, render: value => renderConfigOverrides(value, locale, style()) }); return;
  }
  if (action === 'explain' && parsed.args.length === 1) {
    const view = await app.inspect({ layer });
    emit(view.fields.map(field => ({ key: field.key, description: fieldDescription(field, locale) })), { ...sinks,
      render: () => renderConfigKeyList(view.fields, field => fieldDescription(field, locale), locale, style()) }); return;
  }
  if (action === 'explain' && keyPath && parsed.args.length === 2) {
    const field = parsed.global ? (await app.inspect({ keyPath, layer })).fields[0]! : await app.explain({ keyPath });
    emit(field, { ...sinks, render: value => renderConfigExplanation(value, locale, 80, parsed.verbose) }); return;
  }
  if (action === 'validate' && parsed.args.length === 1) { emit(await app.validate(), { ...sinks, render: () => t('config.surface.valid', {}, locale) }); return; }
  if (action === 'set' && keyPath && parsed.args.length === 2) {
    // A value is chosen, never typed, by a person (owner 10-08): the window narrowed to this key; off a terminal the refusal lists what it takes.
    if (!parsed.json && !parsed.global && context.openConfigPanel && person()) { await openPanel(context, root, options, locale, keyPath, sinks); return; }
    throw await valueMissing(context, root, options, locale, keyPath);
  }
  if (!isWrite || !keyPath || parsed.args.length !== (action === 'set' ? 3 : 2)) throw ErrorRegistry.createError('CLI_USAGE');
  let value: unknown;
  // BeUser KER-05: a value that is not JSON names the key, what it takes and the quoting, never a bare usage error.
  if (action === 'set') { try { value = JSON.parse(parsed.args[2]!); } catch { throw await valueMissing(context, root, options, locale, keyPath, 'CLI_CONFIG_VALUE_NOT_JSON'); } }
  const scopeId = parsed.scope ?? ((await loadConfig(root, options))['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  if (!context.resolveConfigPrincipal) throw ErrorRegistry.createError('CLI_USAGE');
  const principal = await context.resolveConfigPrincipal(root, scopeId, options), input = { keyPath, layer, principal, scopeId,
    commandId: parsed.commandId ?? randomUUID(), ...(!parsed.commandId ? { reusePending: true as const } : {}), ...(parsed.expect === undefined ? {} : { expect: parsed.expect === 'absent' ? null : parsed.expect }) };
  const field = await app.explain({ keyPath }), held = action === 'unset' ? await heldElement(app, keyPath, layer) : undefined;
  // T3 L2: a policy `require-approval` opens a config-change approval and writes nothing; the same command (`--command-id`, `--expect`) applies it once allowed.
  const write = action === 'set' ? { ...input, value } : input;
  const outcome = await app.submit(action, write).catch(async (error: unknown) => {
    // A kind → class pair is written only after its effect was read on the card; every other write goes on as before.
    if (!isCodedError(error, 'CODING_TEMPLATE_WORK_CLASS_REVIEW') || !person()) throw error;
    const review = await app.classReview(action, write), known = getConfigKnownSecrets(await loadConfig(root, options));
    if (!review) throw error;
    const answer = await askCliCard({ reviewToEnd: true, title: t('config.classReview.title', {}, locale), body: classReviewLines(review, locale, known), options: classReviewOptions(review, locale, known) },
      { ...context, locale, agentEnvironment: context.agentEnvironment });
    return answer === 'apply' ? app.submit(action, { ...write, classReview: review.digest }) : null;
  });
  if (!outcome) { emit(t('clisetup.coding.card.cancelled', {}, locale), { ...sinks, json: false }); return 1; }
  if (outcome.status === 'approval-pending') { emit(outcome, { ...sinks, render: () => renderConfigPending(outcome, locale, 'cli').join('\n') }); return; }
  const { result } = outcome;
  const remaining = action !== 'unset' ? undefined : isAgentEnvironmentIndex(keyPath) ? await layerElement(app, keyPath, layer) : await app.explain({ keyPath });
  // A restart-apply change is compared with the running service's own fingerprint, so "restart" is a measured state, not a standing hint.
  const service = field.apply === 'restart' ? await configServiceState(root, options, context.describeRuntimeService) : null;
  const coverage = await permitCoverageAfter(context, root, options, keyPath), scorecardKey = await scorecardKeyAfter(context, root, options, scopeId, keyPath, value, locale);
  emit({ ...result, ...(outcome.approvalId ? { approvalId: outcome.approvalId } : {}), ...(service ? { service } : {}), ...(coverage ? { permitCoverage: coverage } : {}) }, { ...sinks,
    render: () => [...renderConfigChanged(keyPath, layer, field.apply, result, service, locale, remaining, entryOutcome(held, keyPath, result)), ...permitCoverageText(coverage, locale), ...scorecardKey].join('\n') });
  if (!parsed.json && registersOperations(keyPath) && person()) await offerOperationsBaseline(context, root, options, locale, sinks);
}
const PERMIT_KEY = 'execution.adoption.workPermit';
/** After a change of the job permit setting (or of a document that holds it) that leaves it on: the task kinds it covers and those that keep asking. Read-soft: the write stands. */
async function permitCoverageAfter(context: ConfigCommandContext, root: string, options: ConfigLoadOptions, keyPath: string): Promise<PermitCoverage | null> {
  if (keyPath !== PERMIT_KEY && !keyPath.startsWith(`${PERMIT_KEY}.`) && !PERMIT_KEY.startsWith(`${keyPath}.`)) return null;
  return await context.inspectPermitCoverage?.(root, options).catch(() => null) ?? null;
}
const permitCoverageText = (coverage: PermitCoverage | null, locale: Locale) => coverage ? permitCoverageRows(coverage, locale).flatMap(row => [row.text, ...(row.next ? [`→ ${row.next}`] : [])]) : [];
/** After a change that turns scorecards on (shadow or on): the missing signing key and its command; without the key the pass writes nothing. Read-soft: the write stands. */
async function scorecardKeyAfter(context: ConfigCommandContext, root: string, options: ConfigLoadOptions, scopeId: string, keyPath: string, value: unknown, locale: Locale): Promise<string[]> {
  const mode = keyPath === 'catalogEvolution.mode' ? value : keyPath === 'catalogEvolution' ? (value as { mode?: unknown } | undefined)?.mode : undefined;
  if (!context.inspectCatalogAggregator || mode === undefined || mode === 'off') return [];
  const state = await context.inspectCatalogAggregator(root, scopeId, options).catch(() => null);
  return !state ? [t('agentstats.signer.unavailable', {}, locale)] : state.ready ? []
    : [t('agentsevo.monitor.unsigned', {}, locale), t('agentsevo.monitor.unsignedAction', { scope: scopeId, principal: `${state.principal.issuer}:${state.principal.subject}` }, locale)];
}
/** BeUser ZEY-02: after registering operations the person who lacks their cells gets the founder-baseline card at once (the installer's own plan). */
async function offerOperationsBaseline(context: ConfigCommandContext, root: string, options: ConfigLoadOptions, locale: Locale,
  sinks: { stdout?: import('#platform/index.js').OutputSink; stderr?: import('#platform/index.js').OutputSink }) {
  const offer = await operationsBaselineOffer(root, context.openOwnerBaselineInstallation, options, locale);
  if (!offer) return;
  const ttlMs = (await loadConfig(root, options)).approvals.sessionTtlMs;
  const answer = await askCliCard({ title: offer.title, body: [...offer.lines], options: [{ id: 'apply', label: t('cli.init.policyModes.cardApply', {}, locale), role: 'yes' },
    { id: 'no', label: t('cli.init.policyModes.cardNo', {}, locale), role: 'no' }] }, { locale, env: context.env ?? process.env, agentEnvironment: context.agentEnvironment, signal: AbortSignal.timeout(ttlMs) });
  const lines = answer === 'apply' ? await applyOperationsBaseline(root, context.openOwnerBaselineInstallation!, offer, locale) : [offer.later];
  emit(lines.join('\n'), { ...sinks, json: false });
}
/**
 * alpha.55.1 (functest B P1): a write that changes a protected root (`isProtectedConfigWrite`: the AI floor's security roots and core-layer switches)
 * is a person's act at a terminal, the same refusal as the other person-only commands (`memory`, `agents`, `models login`): an AI marker, CI,
 * `TERM=dumb`, a pipe or `--json` is refused with `AUTHORITY_WITNESS_REQUIRED` here; the composed write path then asks the terminal witness.
 */
function assertConfigPerson(context: ConfigCommandContext, action: 'set' | 'unset', keyPath: string, json = false, locale: Locale = 'en') {
  if (isProtectedConfigWrite(keyPath) && cliMode(context, json).mode !== 'interactive') throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: configWriteOperation(action, keyPath) },
    ...(/^admission\.registry\.workClasses(?:\.|$)/u.test(keyPath) ? { locale, suggestion: t('config.classReview.next', {}, locale) } : {}) });
}
/**
 * Whether a chosen value may be printed back: never when the config views redact it — the key's field view is redacted (secret provenance),
 * a path segment names a credential, or the value is a `$DECK:`/`$ENV:` reference or carries a credential pattern (the engine's field-view rule).
 */
async function chosenValueShown(context: ConfigCommandContext, root: string, options: ConfigLoadOptions, keyPath: string, value: unknown): Promise<boolean> {
  if (keyPath.split('.').some(isSensitiveConfigKey)) return false;
  try { if ((await context.configApplication!(root, options).explain({ keyPath })).redacted) return false; } catch { return false; }
  const strings: string[] = [], visit = (item: unknown, key = ''): void => {
    if (key && isSensitiveConfigKey(key)) strings.push('\u0000');
    if (typeof item === 'string') strings.push(item);
    else if (Array.isArray(item)) item.forEach(child => visit(child));
    else if (item && typeof item === 'object') for (const [name, child] of Object.entries(item)) visit(child, name);
  };
  visit(value);
  return strings.every(text => text !== '\u0000' && !/^\$DECK:|^\$ENV:/u.test(text) && redactSensitive(text) === text);
}
/** `config set <key>` without a value off a terminal (or with one that is not JSON): exit 2, naming the key and what it takes (its choices or schema). */
async function valueMissing(context: ConfigCommandContext, root: string, options: ConfigLoadOptions, locale: Locale, keyPath: string,
  code: 'CLI_CONFIG_VALUE_MISSING' | 'CLI_CONFIG_VALUE_NOT_JSON' = 'CLI_CONFIG_VALUE_MISSING') {
  const field = await context.configApplication!(root, options).explain({ keyPath });
  const model = await configValueModel(field, root, locale, context.configChoiceSources?.(root, options));
  // CONFIG-PARTIAL-CLI: a list its discovery cut short says so, and `--json` carries the cut (`partial`: time | size, `found`) beside the values.
  return ErrorRegistry.createError(code, { params: { key: keyPath, values: configChoiceWords(model.choices, schemaWord(field.schema, locale), locale),
    ...(model.partial ? { partial: model.partial.reason, found: model.partial.found } : {}) }, locale });
}
/** Opens the `/config` window (whole, or narrowed to one key) and prints what it left: its summaries, then an approval to decide. */
async function openPanel(context: ConfigCommandContext, root: string, options: ConfigLoadOptions, locale: Locale, keyPath: string | null,
  sinks: { stdout?: import('#platform/index.js').OutputSink; stderr?: import('#platform/index.js').OutputSink }) {
  const { configPanelPort } = await import('./panel.js');
  // Every write the window makes leaves its full outcome (a pending approval names the command that applies it); printed once the window closes.
  const written: string[] = [], keep = <T extends { readonly lines: readonly string[] }>(outcome: T) => { written.push(...outcome.lines); return outcome; };
  const base = configPanelPort(root, context, options, locale, undefined, 'cli'), records = base.records;
  const port = { ...base, write: async (request: Parameters<typeof base.write>[0]) => keep(await base.write(request)),
    records: { ...records, commit: async (token: string) => keep(await records.commit(token)) } };
  const pushed = await context.openConfigPanel!(keyPath ? narrowConfigPanel(port, keyPath) : port, { stdin: (context.stdin ?? process.stdin) as NodeJS.ReadStream,
    stdout: (context.stdout ?? process.stdout) as NodeJS.WriteStream, env: context.env ?? process.env, locale, root, ...(context.signal ? { signal: context.signal } : {}) });
  const lines = written.length ? written : pushed;
  if (lines.length) emit(lines.join('\n'), { ...sinks, json: false });
}
/** K3: the written layer read right before an index unset of the marker list (its digest binds it to the bytes the write replaced). */
const heldElement = (app: ConfigApplication, keyPath: string, layer: 'project' | 'global') => isAgentEnvironmentIndex(keyPath) ? app.inspect({ keyPath, layer }) : undefined;
/** K3: what an index unset did, on positive evidence only: the read must be of exactly the replaced bytes (its digest) and have the index's row;
 * nothing when that row has no value, removed when it has one (a JSON `null` too); otherwise (no row, or the layer changed after the read) unknown. */
function entryOutcome(held: Awaited<ReturnType<typeof heldElement>>, keyPath: string, result: { readonly beforeDigest: string | null }) {
  if (!held) return undefined;
  const row = held.digest === result.beforeDigest ? held.fields.find(item => item.key === keyPath) : undefined;
  return !row ? 'unknown' as const : row.value === undefined ? 'nothing' as const : 'removed' as const;
}
/** K3: what an index unset of the marker list leaves in the written layer (null when the reader returns no row for that index). */
const layerElement = async (app: ConfigApplication, keyPath: string, layer: 'project' | 'global') => (await app.inspect({ keyPath, layer })).fields.find(item => item.key === keyPath) ?? null;
/** `remaining`: undefined after a `set`; after an `unset` the view of what is left (null: an index whose row was not returned, shown as "-");
 * `entry`: what an index unset of the marker list did (`entryOutcome`). */
function renderConfigChanged(keyPath: string, layer: 'project' | 'global', apply: 'live' | 'restart', result: { readonly backupPath: string | null; readonly overridden: boolean },
  service: Awaited<ReturnType<typeof configServiceState>>, locale: Locale, remaining?: ConfigFieldView | null, entry?: ReturnType<typeof entryOutcome>): string[] {
  const values = { key: keyPath, layer: sourceWord(layer, locale), apply: applyWord(apply, locale, keyPath), backup: result.backupPath ?? '-' };
  const shown = (view: ConfigFieldView) => view.value === undefined ? t('config.surface.notDefined', {}, locale) : terminalSafeText(configValueWord(view.value, view.redacted, locale));
  return [remaining === undefined ? t('config.surface.changed', values, locale) : entry === 'nothing' ? t('config.surface.removedNothing', values, locale)
    : entry === 'unknown' ? t('config.surface.removedUnknown', { ...values, value: remaining ? shown(remaining) : '-' }, locale)
    : remaining === null || isAgentEnvironmentIndex(keyPath) ? t('config.surface.removedEntry', { ...values, value: remaining ? shown(remaining) : '-' }, locale)
    : t('config.surface.removed', { ...values, value: shown(remaining), source: sourceWord(remaining.source, locale) }, locale),
    ...applyGuidance(apply, locale, keyPath),
    ...(result.overridden ? [layer === 'project' && keyPath === FAMILY_FOLLOW_KEY ? t('config.familyFollowBlocked', {}, locale) : t('config.surface.overridden', {}, locale)] : []),
    ...(service ? [{ current: t('config.surface.service.current', {}, locale), stale: t('config.surface.service.stale', {}, locale),
      unknown: t('config.surface.service.unknown', {}, locale), stopped: t('config.surface.service.stopped', {}, locale) }[service]] : [])];
}
/** Nothing was written: the card's sentence, where to decide and how the same command applies it (CLI flags or the terminal's own re-run). */
function renderConfigPending(outcome: Extract<ConfigChangeOutcome, { status: 'approval-pending' }>, locale: Locale, surface: 'cli' | 'terminal'): string[] {
  const values = { id: outcome.approval.approvalId, summary: outcome.approval.summary, commandId: outcome.commandId, expect: outcome.expect ?? 'absent' };
  return [t('config.approval.pending', values, locale), surface === 'cli' ? t('config.approval.resubmitCli', values, locale) : t('config.approval.resubmitTerminal', values, locale)];
}

/** One config write of the terminal (T3 L2 service write port; the `/config` panel of L4 binds it): principal'd through `resolveConfigPrincipal`, approval-aware. */
export interface ConfigWriteRequest {
  readonly action: 'set' | 'unset'; readonly keyPath: string; readonly value?: unknown; readonly layer?: 'project' | 'global';
  readonly scopeId: string; readonly commandId?: string; readonly expect?: string | null;
}
export async function configWrite(root: string, request: ConfigWriteRequest, context: ConfigCommandContext, options: ConfigLoadOptions): Promise<ConfigChangeOutcome> {
  if (!context.configApplication || !context.resolveConfigPrincipal) throw ErrorRegistry.createError('CLI_USAGE');
  assertConfigPerson(context, request.action, request.keyPath);
  if (request.layer === 'global') options = await globalConfigOptions(options);
  const principal = await context.resolveConfigPrincipal(root, request.scopeId, options);
  const input = { keyPath: request.keyPath, layer: request.layer ?? 'project' as const, principal, scopeId: request.scopeId, commandId: request.commandId ?? randomUUID(),
    ...(request.expect === undefined ? {} : { expect: request.expect }) };
  return context.configApplication(root, options).submit(request.action, request.action === 'set' ? { ...input, value: request.value } : input);
}
/**
 * Pending terminal writes of this process: the same `/config set|unset` typed again resubmits the command whose approval is pending (same command
 * id and previewed digest), so an allow applies it; a terminal outcome (applied, denied, expired, stale) forgets it and the next attempt is a new
 * command. Bounded display state, never authority — the engine verifies every resubmission.
 */
const pendingWrites = new Map<string, { readonly commandId: string; readonly expect: string | null }>();
const PENDING_WRITES_KEPT = 32;

/** One terminal config write (`/config set|unset`, `/config key=value`, the `/config` panel, T3 L4): the principal'd port with the pending-command memory. */
export async function terminalConfigWrite(root: string, request: Omit<ConfigWriteRequest, 'scopeId' | 'commandId'>, context: ConfigCommandContext, options: ConfigLoadOptions,
  locale: Locale, surface: 'terminal' | 'cli' = 'terminal'): Promise<{ readonly status: ConfigChangeOutcome['status']; readonly lines: readonly string[]; readonly approvalId: string | null }> {
  if (request.layer === 'global') options = await globalConfigOptions(options);
  const scopeId = ((await loadConfig(root, options))['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  const layer = request.layer ?? 'project';
  const key = JSON.stringify([root, scopeId, request.action, layer, request.keyPath, request.value ?? null]), pending = pendingWrites.get(key);
  const held = request.action === 'unset' && context.configApplication ? await heldElement(context.configApplication(root, options), request.keyPath, layer) : undefined;
  let outcome: ConfigChangeOutcome;
  try { outcome = await configWrite(root, { ...request, layer, scopeId, ...(pending ? { commandId: pending.commandId, expect: pending.expect } : {}) }, context, options); }
  catch (error) { pendingWrites.delete(key); throw error; }
  if (outcome.status === 'approval-pending') {
    pendingWrites.delete(key); pendingWrites.set(key, { commandId: outcome.commandId, expect: outcome.expect });
    while (pendingWrites.size > PENDING_WRITES_KEPT) pendingWrites.delete(pendingWrites.keys().next().value!);
    // `deckent config` (C-SETUP) is one process: the window's pending memory ends with it, so the line names the exact command that applies it.
    // A value the config views redact is never echoed (security review of be23372e): the command shows `<value>` and says why.
    const shown = request.action === 'set' && surface === 'cli' && await chosenValueShown(context, root, options, request.keyPath, request.value);
    const lines = surface === 'terminal' ? renderConfigPending(outcome, locale, 'terminal') : [renderConfigPending(outcome, locale, 'cli')[0]!,
      t('clisetup.config.approvalApply', { action: request.action, key: request.keyPath, scope: scopeId, commandId: outcome.commandId, expect: outcome.expect ?? 'absent',
        value: request.action !== 'set' ? '' : shown ? ` ${shellWord(JSON.stringify(request.value ?? null))}` : ' <value>',
        layer: layer === 'global' ? ' --global' : '' }, locale), ...(request.action === 'set' && !shown ? [t('clisetup.config.valueHidden', {}, locale)] : [])];
    return { status: outcome.status, lines, approvalId: outcome.approval.approvalId };
  }
  pendingWrites.delete(key);
  const app = context.configApplication!(root, options), field = await app.explain({ keyPath: request.keyPath });
  const remaining = request.action !== 'unset' ? undefined : isAgentEnvironmentIndex(request.keyPath) ? await layerElement(app, request.keyPath, layer) : field;
  return { status: outcome.status, lines: [...renderConfigChanged(request.keyPath, layer, field.apply, outcome.result, null, locale, remaining, entryOutcome(held, request.keyPath, outcome.result)),
    ...permitCoverageText(await permitCoverageAfter(context, root, options, request.keyPath), locale),
    ...await scorecardKeyAfter(context, root, options, scopeId, request.keyPath, request.action === 'set' ? request.value : undefined, locale)], approvalId: outcome.approvalId };
}

/** `/config key=value` (T3 L4 shortcut): the key's schema reads the text (the text itself, else its JSON); the project layer is written. */
export function configShortcut(args: string): { readonly keyPath: string; readonly text: string } | null {
  const match = /^([A-Za-z0-9_.-]+)=(.*)$/su.exec(args.trim());
  return match ? { keyPath: match[1]!, text: match[2]!.trim() } : null;
}

/** Terminal `/config [key]` view, `/config set <key> <json>` / `/config unset <key>` and `/config key=value` through the principal'd write port (project layer). */
export async function configSlash(root: string, args: string, context: ConfigCommandContext, options: ConfigLoadOptions, locale: Locale, width: number): Promise<readonly string[]> {
  const words = args.trim().split(/\s+/).filter(Boolean), [verb, keyPath] = words;
  if (!context.configApplication) return [t('config.surface.slashUsage', {}, locale)];
  const shortcut = configShortcut(args);
  if (verb === 'set' || verb === 'unset' || shortcut) {
    // A surface composed without the principal'd write route (an embedding, a test harness) stays read only, and says so.
    if (!context.resolveConfigPrincipal) return [t('config.surface.slashReadOnly', {}, locale)];
    if (shortcut) {
      const parsed = parseConfigInput(shortcut.keyPath, shortcut.text);
      if (!parsed.ok) return [t('config.surface.shortcutInvalid', { key: shortcut.keyPath }, locale)];
      return (await terminalConfigWrite(root, { action: 'set', keyPath: shortcut.keyPath, value: parsed.value }, context, options, locale)).lines;
    }
    if (!keyPath || (verb === 'set' ? words.length < 3 : words.length !== 2)) return [t('config.surface.slashUsage', {}, locale)];
    let value: unknown;
    if (verb === 'set') { try { value = JSON.parse(args.trim().slice(verb.length).trimStart().slice(keyPath.length).trim()); } catch { return [t('config.surface.slashUsage', {}, locale)]; } }
    const written = await terminalConfigWrite(root, { action: verb as 'set' | 'unset', keyPath, value }, context, options, locale);
    // A typed line cannot hold a card: it names the founder-baseline step when the registered operations are not the person's yet (ZEY-02).
    const offer = written.status === 'applied' && registersOperations(keyPath) ? await operationsBaselineOffer(root, context.openOwnerBaselineInstallation, options, locale) : null;
    return offer ? [...written.lines, offer.later] : written.lines;
  }
  if (words.length > 1) return [t('config.surface.slashUsage', {}, locale)];
  const view = await context.configApplication(root, options).inspect(verb ? { keyPath: verb } : {});
  return renderConfigInspection(view, locale, width).split('\n');
}

/** Interactive TTY adapter: typed arguments never reach either parser or submit, including TERM=dumb fallback. */
export function configTtySlash(root: string, _args: string, context: ConfigCommandContext, options: ConfigLoadOptions, locale: Locale, width: number): Promise<readonly string[]> {
  return configSlash(root, '', context, options, locale, width);
}
