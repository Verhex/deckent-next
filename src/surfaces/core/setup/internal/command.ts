import { globalConfigEnvironment, loadConfig, optionalField, DeckentError, ErrorRegistry, EXIT_CODES, formatHumanError, shellCommand, emit, t, terminalSafeText, type ExitCode, type Locale } from '#platform/index.js';
import { WORK_PROVIDERS, configWriteOperation, planSetup, restoredSetupPlan, SETUP_PHASES, SETUP_PLAN_SCHEMA_VERSION, type SetupPhase, type SetupObservation, type SetupPlan, SetupStageRegistry } from '#engine/index.js';
import { askCliCard, directoryPermissionCard, cliMode, globalFolderNotice, installationRegistrationFields, holdTerminalInput, lendHeldInput, resolveCommandScope, scopeLister, scopeNotice } from '#surfaces/core/cli-human/index.js';
import { commandLocale } from '#surfaces/core/cli-kit/index.js';
import { firstAgentsInstallable } from '#surfaces/core/cli-agents/index.js';
import { notWiredApply, type SetupApplyResult, type SetupCommandContext } from './contract.js';
import { observeSetup } from './observe.js';
import { renderSetupLines, setupDocument, setupMessage } from './render.js';
import { offerExecutionPermission } from './execution-permission.js';
import registry from './modes.json' with { type: 'json' };

export type SetupFormat = 'json' | 'plain' | 'interactive';
/** INIT-D7 through the one L-KIT decision: `--json`, an AI agent or CI get the JSON document; a pipe or a dumb terminal plain lines; only a
 * person on a real terminal gets the window. UX only: no format grants or removes authority. */
export function setupFormat(context: SetupCommandContext, json: boolean): SetupFormat {
  return registry.formats[cliMode(context, json).reason] as SetupFormat;
}
/** `imageId` (BR1, owner Q2): adopt this existing image as the worker image instead of building one (a person confirms it on a card). */
export type SetupFlags = Readonly<{ json: boolean; yes: boolean; verification?: { provider: string; connection?: string }; here?: boolean; scope?: string; lang?: string; imageId?: string; phase?: SetupPhase }>;
export function parseSetupFlags(argv: readonly string[], locale?: Locale): SetupFlags {
  const command = shellCommand(['deckent', 'init']);
  const missing = (argument: string) => ErrorRegistry.createError('CLI_ARGUMENT_MISSING', { params: {
    command, usage: t('cli.help.bare.missing', { argument }, locale) } });
  let approve = false, provider: string | undefined, connection: string | undefined;
  let json = false, yes = false, here = false, scope: string | undefined, lang: string | undefined, imageId: string | undefined, phase: SetupPhase | undefined;
  for (let index = 1; index < argv.length; index++) {
    const flag = argv[index], value = () => {
      const next = argv[++index];
      if (!next || next.startsWith('-')) throw flag === '--provider' || flag === '--connection' || flag === '--scope' ? missing(flag) : ErrorRegistry.createError('CLI_USAGE');
      return next;
    };
    if (flag === '--json' && !json) json = true;
    else if (flag === '--here' && !here) here = true;
    else if (flag === '--yes' && !yes) yes = true;
    else if (flag === '--approve-verification-input' && !approve) approve = true;
    else if (flag === '--provider' && provider === undefined) provider = value();
    else if (flag === '--connection' && connection === undefined) connection = value();
    else if (flag === '--scope' && scope === undefined) scope = value();
    else if (flag === '--lang' && lang === undefined) lang = value();
    else if (flag === '--phase' && phase === undefined && (SETUP_PHASES as readonly string[]).includes(argv[index + 1] ?? '')) phase = value() as SetupPhase;
    else if (flag === '--image-id' && imageId === undefined && /^sha256:[a-f0-9]{64}$/u.test(argv[index + 1] ?? '')) imageId = value();
    else if (flag !== '--no-color') throw ErrorRegistry.createError('CLI_USAGE');
  }
  if (phase === 'onboarding' && (!json || yes)) throw ErrorRegistry.createError('CLI_USAGE');
  if (approve || provider || connection) {
    const absent = [!approve && '--approve-verification-input', !provider && '--provider', !yes && '--yes'].filter(Boolean);
    if (absent.length) throw missing(absent.join(', '));
    if (!provider || !WORK_PROVIDERS.includes(provider) || json || imageId || phase)
      throw ErrorRegistry.createError('CLI_USAGE', { params: { command, flag: json ? '--json' : imageId ? '--image-id' : phase ? '--phase' : '--provider' } });
  }
  return { json, yes, ...(provider ? { verification: { provider, ...optionalField('connection', connection) } } : {}), ...(here ? { here } : {}), ...(phase ? { phase } : {}), ...optionalField('scope', scope), ...optionalField('lang', lang), ...optionalField('imageId', imageId) };
}

/** The answers a call brings without a window: `--scope` answers the folder stage (never derived); without a person the profile comes from the setup registry's unattended default; `--yes` (INIT-D5) also confirms the detected language and a fresh first-run policy, nothing else. */
export function unattendedAnswers(observation: SetupObservation, flags: SetupFlags, person: boolean, stageRegistry: SetupStageRegistry = new SetupStageRegistry()): Readonly<Record<string, unknown>> {
  const values: Record<string, unknown> = {};
  if (flags.scope !== undefined) values['core:folder'] = flags.scope;
  // Only where the execution family is observed (the composed CLI); it is never applied by `--yes` (family stages are not auto-eligible).
  if (flags.imageId !== undefined && observation.families?.['execution'] !== undefined) values['execution:worker'] = { imageId: flags.imageId };
  const preset = observation.profile.available.find(entry => entry.id === stageRegistry.unattendedProfile);
  if (!person && preset && flags.phase !== 'onboarding') values['core:profile'] = { id: preset.id, version: preset.version };
  if (flags.yes) {
    const language = observation.language;
    if (!language.configured) values['core:language'] = language.requested ?? language.system ?? 'en';
    if (observation.policy.state === 'absent') values['core:policy'] = true;
  }
  return values;
}
export const planFor = (observed: Readonly<{ observation: SetupObservation; registry: SetupStageRegistry }>, values: Readonly<Record<string, unknown>>, phase: SetupPhase = 'install'): SetupPlan =>
  planSetup(observed.observation, { schemaVersion: SETUP_PLAN_SCHEMA_VERSION, values: { ...values } }, observed.registry, { phase });

export async function reportRestoredInstallation(context: SetupCommandContext, locale: Locale, json: boolean, yes?: boolean) {
  if (!await context.inspectRestoredInstallation?.(context.root ?? process.cwd(), { env: context.env ?? process.env })) return false;
  const plan = restoredSetupPlan(), stage = plan.stages[0]!;
  const result = { ...(yes === undefined ? { schemaVersion: 1 } : setupDocument(plan, { requested: yes, results: [] })),
    status: 'already-installed', nextAction: stage.cli };
  emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: () => setupMessage(stage.reason.code, stage.reason.params, locale) });
  return true;
}

/** The last line of init: the first agents' own setup, only while the signed package can be installed here. */
const firstAgentsLine = async (context: SetupCommandContext, root: string, scopeId: string | null | undefined, env: NodeJS.ProcessEnv, locale: Locale) =>
  scopeId && await firstAgentsInstallable(context.agentPackage, root, scopeId, { env }) ? `\n${t('agentsetup.hint', { scope: scopeId }, locale)}` : '';
/**
 * Bare `deckent init` (I-S4): detect → plan → render. Without a person nothing is applied; `--yes` applies only stages the planner marks
 * `autoEligible` and mutating (fresh policy and language), one at a time, each followed by a fresh observation. The apply port (I-S3,
 * composition/core/setup) calls each stage's existing owner; a refused stage stops the call with SETUP_STAGE_REFUSED naming it, and a build
 * without that port says so with SETUP_APPLY_UNAVAILABLE. A person on a real terminal gets the window instead.
 */
export async function setupInitCommand(argv: readonly string[], context: SetupCommandContext): Promise<void | ExitCode> {
  const locale = commandLocale(context, argv.includes('--lang') ? argv[argv.indexOf('--lang') + 1] : undefined);
  let flags = parseSetupFlags(argv, locale);
  const root = context.root ?? process.cwd(), format = setupFormat(context, flags.json);
  const sinks = { ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) };
  if (flags.verification && (format !== 'interactive' || !await context.personWitness?.attest()))
    throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: configWriteOperation('set', 'admission.registry') } });
  const supplied = context.env ?? process.env;
  const env = flags.yes || format === 'interactive' ? await globalConfigEnvironment(supplied) : supplied;
  context = { ...context, env };
  if (!flags.here && context.rootResolution?.found && context.rootResolution.folder) {
    (context.stderr ?? process.stderr).write(`${t('setup.enclosing', { path: terminalSafeText(root) }, locale)}\n`);
  }
  if (flags.phase !== 'onboarding' && await reportRestoredInstallation(context, locale, format === 'json', flags.yes)) return;
  // INIT-D5: `--yes` names its scope; it is refused before anything is observed, with the valid scopes listed. Amended (owner, REALSURF2 2026-10-26):
  // a folder whose installation has exactly one scope re-runs in that scope (named in the output); a new folder or several scopes still need --scope.
  if (flags.yes) {
    const scopes = flags.scope ? [] : await scopeLister(context, root, { env })().catch(() => []);
    if (scopes.length === 1) { flags = { ...flags, scope: scopes[0]! }; if (format !== 'json') emit(scopeNotice({ scopeId: scopes[0]!, source: 'default' }, locale), sinks); }
    await resolveCommandScope({ command: 'deckent init --yes', locale, explicit: flags.scope, mutating: true, interactive: false, listScopes: async () => scopes });
  }
  // Refuse an existing template before even the ordinary --yes language or policy writes.
  if (flags.verification) {
    const config = await loadConfig(root, { env, heal: false, force: true });
    if (config.admission?.registry || config.execution?.adoption.verification) {
      emit(t('coding.verification.existing', {}, locale), sinks);
      return EXIT_CODES.error;
    }
  }
  const person = format === 'interactive' && !flags.yes;
  const permission = await context.gitDeliveryPermission?.(root, { env }).catch(() => null);
  if (permission) {
    emit(ErrorRegistry.createError('PATCH_UNSAFE', { params: { ...permission, reason: 'git-directory-write' }, locale }).message, { ...sinks, level: 'warning' });
    if (person) {
      try { await context.gitDeliveryPermission!(root, { env }, async (path, before, after, command) => await askCliCard(directoryPermissionCard(path, before, after, locale, command), { ...context, locale, env, agentEnvironment: context.agentEnvironment }) === 'yes'); }
      catch (error) { emit(formatHumanError(error instanceof DeckentError ? error : ErrorRegistry.createError('PATCH_UNSAFE'), { locale, noColor: true }), { ...sinks, level: 'warning' }); }
    }
  }
  context.signal?.throwIfAborted();
  let observed = await observeSetup(context, root, flags.lang, person);
  const stdin = (context.stdin ?? process.stdin) as NodeJS.ReadStream;
  if (person && typeof stdin.setRawMode !== 'function') throw ErrorRegistry.createError('TERMINAL_TTY_REQUIRED');
  const resumeScope = flags.scope ?? observed.observation.folder.configuredScope;
  const recovery = (person || flags.yes) && resumeScope && flags.phase !== 'onboarding'
    ? await context.resumeInstallationFinalSteps?.(root, resumeScope, { env }) : undefined;
  if (recovery) observed = await observeSetup(context, root, flags.lang, person);
  if (person) {
    const stdout = (context.stdout ?? process.stdout) as NodeJS.WriteStream;
    const [{ createSetupController }, { mountSetupWindow }] = await Promise.all([import('./controller.js'), import('#surfaces/core/project-instructions/index.js')]);
    const inspectGlobalFolder = async (language: Locale) => (await context.inspectSetupGlobalFolder?.(root, { env, language }))?.folder;
    // Read before the statement: a directory exchanged in between reads as changed, never as shown.
    const before = await inspectGlobalFolder(locale);
    const controller = createSetupController({ context, root, locale, observed, flags, inspectGlobalFolder, ...(before ? { globalFolder: before } : {}) });
    // The window ↔ terminal handoff: a stage whose owner takes the terminal (sudo's prompt, a card, a picker) runs only after the window
    // unmounted; then the window reopens on a fresh observation. Bounded: each such stage runs at most once. Between the window and the owner's
    // cards the terminal is held (raw, typed keys discarded: no `^[[B` echo, no stray answer); each view borrows it, a child gets it plain.
    const release = holdTerminalInput(stdin);
    try {
      await controller.offerExecution();
      if (!controller.interrupted()) do {
        const giveBack = lendHeldInput(stdin);
        try { await mountSetupWindow(controller.model(), controller.step, { stdin, stdout, env, root }); } finally { giveBack(); }
      } while (await controller.runPending());
    } finally { release(); stdin.pause(); }
    const outcome = controller.outcome();
    const registration = outcome.scopeId ? await context.inspectSetupRegistration?.(root, outcome.scopeId, { env }) : undefined;
    const globalFolder = await context.inspectSetupGlobalFolder?.(root, { env, language: controller.locale() });
    const finalCheck = outcome.plan.stages.find(stage => stage.id === 'core:final-check');
    const complete = finalCheck?.state === 'done' && !outcome.results.some(result => result.status === 'refused' || result.status === 'not-wired');
    emit(renderSetupLines(outcome.plan, controller.locale(), { requested: false, results: outcome.results }, { ...outcome, recovery, registration, globalFolder }) + (complete ? await firstAgentsLine(context, root, outcome.scopeId, env, controller.locale()) : ''), sinks);
    if (outcome.results.some(result => result.status === 'refused' || result.status === 'not-wired') || (finalCheck && finalCheck.state !== 'done')) {
      return EXIT_CODES.error;
    }
    return EXIT_CODES.success;
  }
  // Owner 355: nothing is saved to an unproven global folder without a person who sees that folder.
  const unproven = () => context.inspectSetupGlobalFolder?.(root, { env, language: locale });
  const held = !!await unproven();
  let plan = planFor(observed, unattendedAnswers(observed.observation, flags, false, observed.registry), flags.phase);
  const results: SetupApplyResult[] = recovery ? [recovery] : [], apply = context.applySetupStage ?? notWiredApply;
  // Bounded by the stage count: each round applies one eligible stage, then re-detects; a stage is never attempted twice in a call.
  for (let round = 0; flags.yes && round < plan.stages.length; round++) {
    const next = plan.stages.find(stage => stage.autoEligible && stage.state === 'ready' && stage.operation && !registry.readOnly.includes(stage.operation.id) && !(held && stage.operation.input['layer'] === 'global') && !results.some(result => result.stage === stage.id));
    if (!next) break;
    const result = await apply(root, next, { env, ...(flags.scope === undefined ? {} : { scopeId: flags.scope }) });
    results.push(result);
    if (result.status !== 'applied') break;
    observed = await observeSetup(context, root, flags.lang);
    plan = planFor(observed, unattendedAnswers(observed.observation, flags, false, observed.registry), flags.phase);
  }
  const outcome = { requested: flags.yes, results };
  const executionScope = flags.scope ?? observed.observation.folder.configuredScope;
  const executionPermission = executionScope && context.upgradePolicyTemplate && plan.stages.some(stage => stage.id === 'core:policy' && ['done', 'skipped'].includes(stage.state))
    ? await offerExecutionPermission(context, root, executionScope, locale, false) : undefined;
  const registration = executionScope && flags.phase !== 'onboarding' ? await context.inspectSetupRegistration?.(root, executionScope, { env }) : undefined;
  const globalFolder = await unproven();
  const offered = registration && installationRegistrationFields(registration, globalFolder);
  const preview = offered?.status === 'unproven' && offered.nextCommand ? offered : undefined;
  if (format === 'json') emit({ ...setupDocument(plan, { ...outcome, results: results.map(result => result.registration ? { ...result, registration: installationRegistrationFields(result.registration, globalFolder) } : result) }, observed.observation.model.externalConnections), ...(executionPermission ? { executionPermission } : {}),
    ...(preview ? { registration: { ...preview, messageKey: preview.reason === 'target' ? 'setup.registration.target' : 'setup.registration.unproven' } } : {}),
    ...(globalFolder ? { globalFolder: { ...globalFolder, message: globalFolderNotice(globalFolder, locale) } } : {}) }, { ...sinks, json: true });
  else emit([renderSetupLines(plan, locale, outcome, { ...(observed.firstJob ? { firstJob: observed.firstJob } : {}), ...(observed.checkItems ? { checkItems: observed.checkItems } : {}),
    model: observed.observation.model, registration: flags.yes ? registration : preview, globalFolder }),
    ...(executionPermission ? [setupMessage(executionPermission.key, executionPermission.params, locale)] : [])].join('\n') + (flags.yes && plan.stages.some(stage => stage.id === 'core:final-check' && stage.state === 'done') && results.every(result => result.status === 'applied') ? await firstAgentsLine(context, root, executionScope, env, locale) : ''), sinks);
  if (results.some(result => result.status === 'not-wired')) throw ErrorRegistry.createError('SETUP_APPLY_UNAVAILABLE');
  // A refused stage (no terminal, no witness, no grant): typed, naming the stage; nothing after it was attempted.
  const refused = results.find(result => result.status === 'refused');
  if (refused) throw ErrorRegistry.createError('SETUP_STAGE_REFUSED', { params: { stage: refused.stage, code: refused.code ?? '-' } });
  // A separate, explicit first-template request. Plain --yes never selects a worker or approves a check.
  if (!flags.verification || !flags.scope) return;
  const profile = observed.observation.profile.selected;
  if (flags.verification.connection && profile && profile.id !== 'core:solo') throw ErrorRegistry.createError('CLI_USAGE');
  return (await import('./foreground.js')).applyFirstTemplateWithVerification(context, root, flags.scope, flags.verification, locale);
}
