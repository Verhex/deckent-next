import { LOCALES, readGlobalFolder, sameGlobalFolder, sha256, t, terminalSafeText, type GlobalFolder, type Locale } from '#platform/index.js';
import { IdentityProfileRegistry, WORK_KIND_STAGE_ID, WORK_PROVIDERS, permissionDefaultsRegistry, type IdentityProfileListing, type SetupObservation, type SetupPlan, type SetupStage, SetupStageRegistry } from '#engine/index.js';
import { orderedProfiles, profileLabel, profileName } from '#surfaces/core/cli-identity/index.js';
import type { SetupWindowModel } from '#surfaces/core/project-instructions/index.js';
import { decisionArmLabels } from '#surfaces/core/cli-human/index.js';
import { type FirstJobFacts } from '#surfaces/core/doctor/index.js';
import { notWiredApply, type SetupApplyResult, type SetupCommandContext } from './contract.js';
import { planFor, unattendedAnswers, type SetupFlags } from './command.js';
import { observeSetup } from './observe.js';
import { isForegroundStage, runForegroundStage } from './foreground.js';
import { setupMessage, applyLine, languageName, stageCommand, stageStateLabel, stageText, stageTitle } from './render.js';
import { offerExecutionPermission, type ExecutionPermissionNotice } from './execution-permission.js';
import registry from './modes.json' with { type: 'json' };

type Observed = Readonly<{ observation: SetupObservation; registry: SetupStageRegistry; firstJob?: FirstJobFacts; checkItems?: readonly string[] }>;
type Choice = Readonly<{ id: string; label: string; answer?: unknown; action: 'answer' | 'apply' | 'later' | 'close'; role?: 'yes' | 'no' }>;

/** The stage the person works on now: the first one waiting for an answer or ready to apply that was not put off in this session. Owner 250: a
 * ready choice (language, profile, permissions) waits until every open question is answered, so one Apply card gathers them all. */
export const activeStage = (plan: SetupPlan, later: ReadonlySet<string>) => {
  const open = plan.stages.filter(stage => !later.has(stage.id)), first = open.find(stage => stage.state === 'needs-answer' || (stage.state === 'ready' && stage.operation !== null));
  return first && first.state === 'ready' && registry.choices.includes(first.id) ? open.find(stage => stage.state === 'needs-answer') ?? first : first ?? null;
};
type ChoiceLine = Readonly<{ id: string; value: unknown; operation: SetupStage['operation'] }>;
/** Owner 250: the answered choices one Apply card applies, in apply order (registry data). Language and profile are saved once the installation
 * exists, so without a policy line they are listed only when they can be applied now; starting permissions are listed by the chosen profile's
 * start mode until the installation can preview them. REVISE 4019 d2: the digest covers every input that decides what the card shows and what
 * an Apply grants: the scope shown, each line's value and the operation (with its input) its owner would run now. */
export function choiceLines(plan: SetupPlan, observation: SetupObservation, later: ReadonlySet<string>, scope: string | null): Readonly<{ lines: readonly ChoiceLine[]; digest: string }> {
  const stage = (id: string) => later.has(id) ? undefined : plan.stages.find(row => row.id === id), policy = stage('core:policy');
  const installing = policy?.state === 'ready' && !!policy.operation, lines: ChoiceLine[] = [];
  for (const id of registry.choices) {
    const row = stage(id);
    if (!row) continue;
    const operation = row.operation ?? null;
    if (id === 'core:policy' && installing) lines.push({ id, value: row.operation!.id, operation });
    else if (id === 'permissions:start-mode') {
      const profile = lines.find(line => line.id === 'core:profile')?.value ?? observation.profile.selected, mode = permissionDefaultsRegistry.resolve(profile as never)?.startMode;
      if (row.state === 'ready' && row.operation) lines.push({ id, value: { profile: row.reason.params['profile'], mode: row.reason.params['mode'] }, operation });
      else if (row.state === 'blocked' && lines.length && profile && mode && mode !== 'standart') lines.push({ id, value: { profile: (profile as { id: string }).id, mode }, operation });
    } else if (id !== 'core:policy' && row.state === 'ready' && (row.operation || installing)) lines.push({ id, value: row.default, operation });
  }
  return { lines, digest: sha256(JSON.stringify({ scope, lines })) };
}

/** The answers offered for one stage, at most `windowOptionRows`; the window highlights `initialChoice` (owner 2026-10-26: Enter accepts it).
 * A yes/no stage marks its yes and no answers (`role`), so the window shows and takes (y)/(n) (BeUser walk16): "Not now" is the no of a lone
 * Yes/Apply/Connect and stays letterless beside a real No; language, profile and work-kind choices are a true choice with no letters. */
export function stageChoices(stage: SetupStage | null, observation: SetupObservation, locale: Locale, stageRegistry: SetupStageRegistry = new SetupStageRegistry(), profiles: IdentityProfileListing['profiles'] = new IdentityProfileRegistry().list()): readonly Choice[] {
  const later: Choice = { id: 'later', label: t('setup.window.later', {}, locale), action: 'later' }, notNow: Choice = { ...later, role: 'no' };
  if (!stage) return [{ id: 'close', label: t('setup.window.close', {}, locale), action: 'close' }];
  if (stage.state === 'ready' && registry.choices.includes(stage.id)) return [{ id: 'apply', label: t('setup.choices.apply', {}, locale), action: 'apply', role: 'yes' }, notNow];
  if (stage.state === 'ready') return [{ id: 'apply', label: (registry.readOnly.includes(stage.operation?.id ?? '') ? t('setup.window.run', {}, locale) : t('setup.window.apply', {}, locale)), action: 'apply', role: 'yes' }, notNow];
  // A model is connected by `models connect` itself (its own connection and model picker), so the window offers to start it.
  if (stage.id === 'core:model') return [{ id: 'connect', label: t('setup.window.connect', {}, locale), action: 'apply', role: 'yes' }, notNow];
  // BR1 1b: the first work kind's coding CLI, from the native CLI registry (the card shows the kind, pool and slots before anything is written).
  if (stage.id === WORK_KIND_STAGE_ID) return [...WORK_PROVIDERS.slice(0, registry.windowOptionRows - 1).map((id): Choice => ({ id, label: id, answer: id, action: 'answer' })), later];
  // BeUser AYSE-01: each language is offered in its own words ("English", "Türkçe"), so a person who cannot read the current one still finds hers.
  if (stage.id === 'core:language') return [...LOCALES.map((code): Choice => ({ id: code, label: languageName(code, code), answer: code, action: 'answer' })), later];
  // The stage registry default comes first; other registered profiles follow in registry order.
  if (stage.id === 'core:profile') return [...orderedProfiles(observation.profile.available, entry => entry.id).sort((a, b) => Number(b.id === stageRegistry.unattendedProfile) - Number(a.id === stageRegistry.unattendedProfile))
    .slice(0, registry.windowOptionRows - 1)
    .map((entry): Choice => { const profile = profiles.find(row => row.definition.id === entry.id && row.definition.version === entry.version);
      return { id: entry.id, label: profile ? profileLabel(profile, locale) : entry.id, answer: { id: entry.id, version: entry.version }, action: 'answer' }; }), later];
  const yes = (answer: unknown): Choice => ({ id: 'yes', label: t('setup.window.yes', {}, locale), answer, action: 'answer', role: 'yes' });
  if (stage.id === 'core:folder') return typeof stage.default === 'string' && stage.default ? [yes(stage.default), notNow] : [later];
  if (typeof stage.default === 'boolean') return [yes(true), { id: 'no', label: t('setup.window.no', {}, locale), answer: false, action: 'answer', role: 'no' }, later];
  return [later];
}

/** The recommended answer: the one the stage's default names (the detected language, the preset profile, a yes/no default), else the first. */
export const initialChoice = (stage: SetupStage | null, choices: readonly Choice[]) =>
  Math.max(0, stage?.default == null ? 0 : choices.findIndex(choice => choice.answer !== undefined && JSON.stringify(choice.answer) === JSON.stringify(stage.default)));
/** The stage an apply runs: its own operation, or for the model stage the `models connect` flow in the installation's scope. */
const applied = (stage: SetupStage, scopeId: string | null): SetupStage | null => stage.operation ? stage
  : stage.id === 'core:model' && scopeId ? { ...stage, operation: { id: 'model.connect', version: 1, input: { scopeId } } } : null;
const errorCode = (error: unknown) => { const value = (error as { code?: unknown } | null)?.code; return typeof value === 'string' ? value : 'SETUP_STAGE_FAILED'; };

/**
 * The guided window's loop without Ink (I-S4): answer → re-plan (pure); apply → the apply port (I-S3) → a fresh observation. A stage whose
 * owner takes the terminal itself (Docker's sudo prompt, the bridge window, `models connect`, the upgrade card, the human doctor) is never
 * run inside the window: `step` closes the window with that stage pending, the command runs `runPending` on the plain terminal, then reopens
 * the window. "Not now", a refusal, or an apply after which the stage is still open put the stage off for this window (never re-offered in a
 * loop). Every model has the same number of rows, so the window never changes height.
 */
export function createSetupController(input: Readonly<{ context: SetupCommandContext; root: string; locale: Locale; observed: Observed; flags: SetupFlags;
  /** Owner 355: the unproven global folder this window's choices would be saved in: shown on every view, so applying them is the person's choice. */
  globalFolder?: string;
  /** Read again for every card and before every Apply: a card that no longer names the folder in use is shown again, not applied. */
  inspectGlobalFolder?: (locale: Locale) => Promise<string | undefined>; globalIdentity?: GlobalFolder | null }>) {
  const { context, root, flags } = input, later = new Set<string>(), postponed = new Set<string>(), results: SetupApplyResult[] = [];
  let locale = input.locale, observed = input.observed, values = unattendedAnswers(observed.observation, flags, true, observed.registry), note = '', pending: SetupStage | null = null;
  // Walk A6 4: the Apply card's per-line results are printed right after the Apply, before any card that follows (the AI execution card).
  // Said once (walk A7 E7-1): neither the window's closing note nor the closing summary repeats the result lines already printed here.
  let unshown: readonly string[] = [], resultsShown = 0;
  const showResults = () => {
    if (unshown.length) { (context.stdout ?? process.stdout).write(`${unshown.join('\n')}\n`); resultsShown = results.length; note = ''; wrapApplyNote = false; }
    unshown = [];
  };
  let executionOffered = false, executionNotice: ExecutionPermissionNotice | undefined, wrapApplyNote = false, pendingChoices: Readonly<{ lines: readonly ChoiceLine[]; scope: string | null }> | null = null, shownChoices = '';
  // The path names the folder on the card; its identity tells another directory put at that path apart.
  let folder = input.globalFolder, shownFolder = folder, identity = input.globalIdentity ?? null, shownIdentity = identity;
  const readFolder = async () => {
    if (!input.inspectGlobalFolder) return;
    identity = await readGlobalFolder(context.env ?? process.env).catch(() => null);
    folder = await input.inspectGlobalFolder(locale);
  };
  const folderChanged = () => (folder !== undefined && folder !== shownFolder)
    || (shownFolder !== undefined && !!shownIdentity && !sameGlobalFolder(shownIdentity, identity));
  const applyOptions = () => ({ env: context.env ?? process.env, ...(scopeId() ? { scopeId: scopeId()! } : {}),
    ...(shownFolder !== undefined && shownIdentity ? { shownFolder: shownIdentity } : {}) });
  const plan = () => planFor(observed, values);
  const canOfferExecution = () => !executionOffered && !!context.upgradePolicyTemplate && !!scopeId()
    && plan().stages.some(stage => stage.id === 'core:policy' && (stage.state === 'done' || stage.state === 'skipped'));
  const offerExecution = async () => {
    if (!canOfferExecution()) return false;
    executionOffered = true;
    executionNotice = await offerExecutionPermission(context, root, scopeId()!, locale, true);
    // A grant rewrites the policy revision the later stages read (the starting-permissions digest): plan them on a fresh observation.
    if (!executionNotice.interrupted) observed = await observeSetup(context, root, locale, true);
    // Said once (walk A7 E7-1): printed here, above the window; only the long "already covered" list (its rule sources) also pages in the note.
    const text = setupMessage(executionNotice.key, executionNotice.params, locale);
    if (!note && executionNotice.key === 'setup.aiExecution.covered') note = text;
    (context.stdout ?? process.stdout).write(`${text}\n`);
    return true;
  };
  const scopeId = () => typeof values['core:folder'] === 'string' ? values['core:folder'] : observed.observation.folder.configuredScope ?? null;
  const choices = (stage: SetupStage | null) => stageChoices(stage, observed.observation, locale, observed.registry, context.listIdentityProfiles?.([]).profiles);
  /** Owner 250: the Apply card's two sections, the choices and the permission lines, each line in the person's words, and the list digest. */
  const choiceText = (current: SetupPlan) => {
    const { lines, digest } = choiceLines(current, observed.observation, later, scopeId()), scope = terminalSafeText(scopeId() ?? '-'), section = (permissions: boolean) => lines.filter(line => (line.id === 'core:policy' || line.id === 'permissions:start-mode') === permissions);
    const words = (line: ChoiceLine) => {
      const value = line.value as { id?: string; profile?: string; mode?: string } | string, stage = current.stages.find(row => row.id === line.id)!;
      if (line.id === 'core:policy') return value === 'installation.policy-upgrade' ? t('setup.choices.policyUpgrade', { scope }, locale) : t('setup.choices.policy', { scope }, locale);
      if (line.id === 'permissions:start-mode' && typeof value === 'object') return t('setup.choices.startMode', { profile: profileName(String(value.profile), locale), scope,
        mode: setupMessage(`terminal.mode.stop.${String(value.mode)}`, {}, locale) }, locale);
      return t('setup.choices.line', { stage: stageTitle(stage, locale), value: line.id === 'core:language' ? languageName(String(value), locale) : typeof value === 'object' ? profileName(String(value.id), locale) : terminalSafeText(String(value)) }, locale);
    };
    shownChoices = digest;
    return [[t('setup.choices.title', {}, locale), ...section(false).map(words)].join('\n'), [t('setup.choices.permissions', {}, locale), ...section(true).map(words)].join('\n'),
      t('setup.choices.digest', { digest: digest.slice(0, 12) }, locale)];
  };
  const model = (): SetupWindowModel => {
    const current = plan(), stage = activeStage(current, later), at = stage ? current.stages.indexOf(stage) : -1;
    const batch = stage?.state === 'ready' && registry.choices.includes(stage.id) ? choiceText(current) : null;
    const waiting = current.stages.filter(item => item.state !== 'done' && item.state !== 'skipped');
    const finished = !stage && waiting.length ? t('setup.window.deferred', { count: waiting.length, titles: waiting.map(item => stageTitle(item, locale)).join(', ') }, locale)
      : t('setup.window.finished', {}, locale);
    shownFolder = folder; shownIdentity = identity;
    const head = folder === undefined ? [] : [t('setup.globalFolder.window', { folder: terminalSafeText(folder) }, locale)];
    const rows = [...head, ...current.stages.map((item, index) => `${index === at ? '>' : ' '} ${index + 1}. ${stageTitle(item, locale)} · ${stageStateLabel(item, locale)}`), '',
      batch?.[0] ?? (stage ? stageText(current, stage.reason.code, stage.reason.params, locale) : finished),
      batch?.[1] ?? (stage?.question ? stageText(current, stage.question.key, stage.question.params, locale) : ''),
      note || batch?.[2] || (stage && stageCommand(stage) ? `$ ${stageCommand(stage)}` : '')];
    // R05: the reason and the question wrap (not cut) inside a fixed row count each; the stage rows and the command keep one row.
    const heights = rows.map((_row, index) => index < head.length ? registry.windowTextRows.reason : index === rows.length - 3 ? registry.windowTextRows.reason : index === rows.length - 2 ? registry.windowTextRows.question : 1);
    const offered = choices(stage);
    return { navigationOnly: offered.every(choice => choice.action !== 'apply'), title: t('setup.window.title', {}, locale), rows, heights, wrapNotice: !!note && (wrapApplyNote || executionNotice?.key === 'setup.aiExecution.covered'), options: offered.map(({ id, label, role }) => role ? { id, label, role } : { id, label }),
      initial: initialChoice(stage, offered),
      optionRows: registry.windowOptionRows, hints: t('setup.window.hints', {}, locale), scrollHint: t('setup.window.scrollHint', {}, locale),
      decisionArm: decisionArmLabels(locale), applying: t('setup.window.applying', {}, locale), busyKey: t('setup.window.busyKey', {}, locale), position: t('setup.window.position', {}, locale), reveal: Math.max(0, at) + head.length };
  };
  /** After an apply: the next state comes only from a fresh observation; a stage still open afterwards is put off (bounded, no loop). */
  const settle = async (stage: SetupStage, result: SetupApplyResult) => {
    results.push(result);
    if (result.status === 'applied') {
      observed = await observeSetup(context, root, locale, true); await readFolder();
      // A folder the card showed before it existed gets its identity from the first line that created it.
      if (shownIdentity?.file === null && identity && sameGlobalFolder(shownIdentity, identity)) shownIdentity = identity;
    }
    const current = plan();
    note = applyLine(current, result, locale);
    wrapApplyNote = result.reason !== undefined;
    if (result.status !== 'applied' || current.stages.find(item => item.id === stage.id)?.state !== 'done') later.add(stage.id);
  };
  /** Owner 250: one Apply runs each line through its own owner, in order, each on a fresh plan. REVISE 4019 d2: a line whose prerequisite line
   * (registry data) or plan was not applied is not applied, with no write; a line whose value or scope on the fresh plan is not the one shown is
   * not applied and not put off, and the lines from it on come back on a new card. Each owner keeps its witness, checks and audit. */
  const applyChoices = async (lines: readonly ChoiceLine[], shownScope: string | null) => {
    const said: string[] = [], failed = new Set<string>(), needs = registry.choiceNeeds as Readonly<Record<string, readonly string[] | undefined>>;
    for (const line of lines) {
      const current = plan(), stage = current.stages.find(row => row.id === line.id)!, target = stage.state === 'ready' ? applied(stage, scopeId()) : null;
      if (stage.state === 'done' || stage.state === 'skipped') continue; // settled meanwhile (e.g. a mode chosen earlier is kept): nothing to apply
      const now = choiceLines(current, observed.observation, new Set(), scopeId()).lines.find(row => row.id === line.id), input = target?.operation?.input ?? {};
      await readFolder();
      if (target?.operation && !needs[line.id]?.some(id => failed.has(id)) && (!now || JSON.stringify(now.value) !== JSON.stringify(line.value) || scopeId() !== shownScope || folderChanged()
        || ('scopeId' in input && input['scopeId'] !== shownScope))) {
        const changed: SetupApplyResult = { stage: line.id, operation: target.operation.id, status: 'refused', code: 'SETUP_CHOICE_CHANGED' };
        results.push(changed); said.push(applyLine(current, changed, locale)); break;
      }
      const options = applyOptions();
      await settle(stage, !target?.operation || needs[line.id]?.some(id => failed.has(id)) ? { stage: line.id, operation: '-', status: 'refused', code: 'SETUP_PREREQUISITE_NOT_APPLIED' }
        : isForegroundStage(target) ? await runForegroundStage(context, root, target, scopeId(), locale, options.shownFolder)
        : await (context.applySetupStage ?? notWiredApply)(root, target, options).catch((error: unknown): SetupApplyResult => ({ stage: line.id, operation: target.operation!.id, status: 'refused', code: errorCode(error) })));
      if (results.at(-1)?.status !== 'applied') failed.add(line.id);
      said.push(note);
    }
    note = said.join(' '); wrapApplyNote = true; unshown = said;
  };
  const step = async (id: string): Promise<SetupWindowModel | null> => {
    const stage = activeStage(plan(), later), picked = choices(stage).find(choice => choice.id === id);
    if (!picked || picked.action === 'close' || !stage) return null;
    note = '';
    wrapApplyNote = false;
    await readFolder();
    if (picked.action === 'apply' && folderChanged()) return model();
    const batch = registry.choices.includes(stage.id) && stage.state === 'ready' ? choiceLines(plan(), observed.observation, later, scopeId()) : null;
    if (picked.action === 'later') for (const id of batch ? batch.lines.map(line => line.id) : [stage.id]) { later.add(id); postponed.add(id); }
    else if (picked.action === 'answer') {
      values = { ...values, [stage.id]: picked.answer };
      if (stage.id === 'core:language' && (LOCALES as readonly unknown[]).includes(picked.answer)) locale = picked.answer as Locale;
    }
    else if (batch) {
      // The list applied is the list shown; a policy line needs the plain terminal (its owner may ask on a card), so the window closes for it.
      if (batch.digest !== shownChoices) return model();
      if (batch.lines.some(line => line.id === 'core:policy')) { pendingChoices = { lines: batch.lines, scope: scopeId() }; return null; }
      await applyChoices(batch.lines, scopeId());
      if (!canOfferExecution()) unshown = []; // the window that stays open shows them in its note
    }
    else {
      const target = applied(stage, scopeId());
      if (!target) { later.add(stage.id); return model(); }
      // The owner needs the plain terminal: close the window; the command runs it and reopens the window.
      if (isForegroundStage(target)) { pending = target; return null; }
      const options = applyOptions();
      await settle(stage, await (context.applySetupStage ?? notWiredApply)(root, target, options)
        .catch((error: unknown): SetupApplyResult => ({ stage: stage.id, operation: target.operation!.id, status: 'refused', code: errorCode(error) })));
    }
    return canOfferExecution() ? null : model();
  };
  /** Runs the stage `step` closed the window for, on the plain terminal; false when nothing is pending (the person closed the window). */
  const runPending = async (): Promise<boolean> => {
    const stage = pending, choices = pendingChoices;
    pending = null; pendingChoices = null;
    if (choices) await applyChoices(choices.lines, choices.scope);
    else if (!stage) { showResults(); return await offerExecution() && !executionNotice?.interrupted; }
    else await settle(stage, await runForegroundStage(context, root, stage, scopeId(), locale, applyOptions().shownFolder));
    showResults();
    await offerExecution();
    return !executionNotice?.interrupted;
  };
  return { model, step, runPending, offerExecution, interrupted: () => executionNotice?.interrupted, locale: () => locale, outcome: () => ({ plan: plan(), results: [...results],
    postponed: [...postponed], executionNotice, resultsShown, scopeId: scopeId(),
    ...(observed.firstJob ? { firstJob: observed.firstJob } : {}), ...(observed.checkItems ? { checkItems: observed.checkItems } : {}),
    model: observed.observation.model }) };
}
