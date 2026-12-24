import { DOCTOR_SETTLES_LATER, workerReadinessText, type FirstJobFacts } from '#surfaces/core/doctor/index.js';
import { ErrorRegistry, headlessGovernedUseText, messageText, shellCommand, t, terminalSafeText, type Locale } from '#platform/index.js';
import type { SetupObservation, SetupPlan, SetupStage, SetupStageState } from '#engine/index.js';
import { profileName } from '#surfaces/core/cli-identity/index.js';
import { globalFolderNotice, installationRegistrationNotice, type UnprovenGlobalFolder } from '#surfaces/core/cli-human/index.js';
import type { SetupApplyResult } from './contract.js';
import type { ExecutionPermissionNotice } from './execution-permission.js';

/** The versioned `deckent init --json` document (I-S4): locale-free (message keys and their parameters), so an AI or script reads the same
 * contract in every language. `cli` is the exact long command for a stage; `apply` lists what `--yes` tried and how each attempt ended.
 * v2 (alpha.56 U3-1a): each stage names its `phase`; `deckent init` lists the install phase, `--phase onboarding` the first open's stages
 * (what the first job still needs; the v1 `firstJob` list is gone); an apply result may be `declined`. */
export const SETUP_DOCUMENT_SCHEMA_VERSION = 2 as const;
export type SetupDocument = ReturnType<typeof setupDocument>;
export function setupDocument(plan: SetupPlan, apply: Readonly<{ requested: boolean; results: readonly SetupApplyResult[] }>, externalConnections?: readonly string[]) {
  const results: readonly Omit<SetupApplyResult, 'reason'>[] = apply.results.map(({ reason, ...result }) => {
    void reason;
    return result;
  });
  return { schemaVersion: SETUP_DOCUMENT_SCHEMA_VERSION, planSchemaVersion: plan.schemaVersion, planDigest: plan.planDigest, registryDigest: plan.registryDigest,
    stages: plan.stages.map(stage => ({ id: stage.id, namespace: stage.namespace, phase: stage.phase, state: stage.state, title: stage.title, reason: stage.reason,
      question: stage.question, default: stage.default, cli: stage.cli, operation: stage.operation, autoEligible: stage.autoEligible })),
    authority: setupAuthority(plan), ...(externalConnections?.length ? { externalConnections } : {}),
    apply: { requested: apply.requested, results } };
}

/** Derived from the install carrier's observation, never from --yes or an apply exit code. */
function setupAuthority(plan: SetupPlan) {
  const stage = plan.stages.find(row => row.id === 'permissions:start-mode');
  return { status: !stage ? 'unavailable' as const : stage.state === 'done' ? 'applied' as const : stage.state === 'skipped' ? 'not-applicable' as const : 'authority-pending' as const,
    state: stage?.state ?? null, nextAction: stage && !['done', 'skipped'].includes(stage.state) ? 'setup.permissions.pending' : null };
}

/** A message the plan names by key (stage titles, reasons, questions are message keys of the setup contract): read from the shared
 * catalog and filled the same way as every literal message; an unknown key stays visible as itself. */
export function setupMessage(key: string, params: Readonly<Record<string, string | number>>, locale: Locale): string {
  if (key === 'headless.governedUse.blocked' || key === 'setup.work.governedUseBlocked') { const { text, next } = headlessGovernedUseText(locale, String(params['connection'])); return `${text} ${next}`; }
  if (key === 'setup.work.firstWorkerPool') return t('doctor.firstWorker.pool', {}, locale);
  return key === 'setup.work.workerMissing' ? workerReadinessText(String(params['code']), locale, String(params['cli'] ?? '')) : messageText(key, locale, params) ?? key;
}
const STATE_LABELS: Readonly<Record<SetupStageState, (locale: Locale) => string>> = Object.freeze({ done: l => t('setup.state.done', {}, l),
  ready: l => t('setup.state.ready', {}, l), 'needs-answer': l => t('setup.state.needsAnswer', {}, l), blocked: l => t('setup.state.blocked', {}, l),
  skipped: l => t('setup.state.skipped', {}, l), unsupported: l => t('setup.state.unsupported', {}, l) });
const LANGUAGE_NAMES: Readonly<Record<string, (locale: Locale) => string>> = Object.freeze({ en: l => t('setup.language.en', {}, l), tr: l => t('setup.language.tr', {}, l) });
const stateLabel = (state: SetupStageState, locale: Locale) => STATE_LABELS[state](locale);
/** An answered stage with no operation waits for installation; it cannot offer Apply yet. */
export const stageStateLabel = (stage: SetupStage, locale: Locale) => stage.id === 'core:final-check' && stage.state === 'done' ? t('setup.state.checked', {}, locale) : stage.state === 'ready' && !stage.operation
  ? t('setup.state.answered', {}, locale) : stateLabel(stage.state, locale);
export const languageName = (code: string, locale: Locale) => LANGUAGE_NAMES[code]?.(locale) ?? terminalSafeText(code);

/** One stage message in the person's words: a `stage` parameter names that stage's title, a `language` parameter the language's name.
 * A saved language other than the one this session speaks (`--lang`, environment) is named together with the session's language. */
export function stageText(plan: SetupPlan, key: string, params: Readonly<Record<string, string | number>>, locale: Locale): string {
  const shown = Object.fromEntries(Object.entries(params).map(([name, value]) => {
    const stage = name === 'stage' ? plan.stages.find(item => item.id === value) : undefined;
    return [name, stage ? stageTitle(stage, locale) : name === 'language' ? languageName(String(value), locale) : name === 'profile' ? profileName(String(value), locale) : name === 'mode' || name === 'effective' ? terminalSafeText(setupMessage(`terminal.mode.stop.${value}`, {}, locale)) : terminalSafeText(String(value))];
  }));
  if (key === 'setup.reason.languageConfigured' && params['language'] !== locale)
    return setupMessage('setup.reason.languageConfiguredSession', { ...shown, session: languageName(locale, locale) }, locale);
  return setupMessage(key, shown, locale);
}

export const stageTitle = (stage: SetupStage, locale: Locale) => setupMessage(stage.title, {}, locale);
export const stageCommand = (stage: SetupStage) => stage.cli ? shellCommand(stage.cli.map(part => terminalSafeText(part))) : null;

/** One apply result in the person's words, judged by the fresh plan (never by the apply result alone): "applied" only when the stage is now
 * `done`; a declined card says so; an apply after which the stage is still open reports the state observed again. */
export function applyLine(plan: SetupPlan, result: SetupApplyResult, locale: Locale): string {
  const found = plan.stages.find(item => item.id === result.stage), stage = found ? stageTitle(found, locale) : terminalSafeText(result.stage);
  if (result.status === 'not-wired') return t('setup.apply.notWired', { stage }, locale);
  if (result.status === 'declined') return t('setup.apply.declined', { stage }, locale);
  // Owner 250: a choice on the one Apply card whose policy or profile line was not applied is not applied either.
  if (result.code === 'SETUP_PREREQUISITE_NOT_APPLIED') return t('setup.apply.prerequisite', { stage }, locale);
  // REVISE 4019 d2: what the line would apply changed after the card showed it; nothing was written and the new card asks again.
  if (result.code === 'SETUP_CHOICE_CHANGED') return t('setup.apply.changed', { stage }, locale);
  if (result.status === 'refused') {
    const line = t('setup.apply.refused', { stage, code: terminalSafeText(result.code ?? '-') }, locale);
    const scope = found?.operation?.input['scopeId'];
    const detail = result.code === 'INSTALLATION_PUBLICATION_CHANGED' && result.reason && typeof scope === 'string'
      ? ErrorRegistry.get(result.code, locale, { reason: result.reason, scope: terminalSafeText(scope) })?.message : undefined;
    return detail ? `${line} ${detail}` : line;
  }
  return found?.state === 'done' ? t('setup.apply.applied', { stage }, locale) : t('setup.summary.state', { stage, state: stateLabel(found?.state ?? 'blocked', locale) }, locale);
}

/** Walk B7 F5: a settled final check says which counted items stay open and whether the person must act now: the doctor registry names the
 * ones deckent offers when it opens next and the ones that fill in by themselves; any other counted item still sends the person to doctor. */
function finalCheckText(items: readonly string[], locale: Locale): string {
  const named = (by: 'first-open' | 'self') => DOCTOR_SETTLES_LATER.filter(row => row.by === by && items.includes(row.check)).map(row => messageText(row.label, locale) ?? row.check).join(', ');
  const others = items.filter(id => !DOCTOR_SETTLES_LATER.some(row => row.check === id)).length, firstOpen = named('first-open'), self = named('self');
  return [t('setup.check.items', { count: items.length }, locale), ...(firstOpen ? [t('setup.check.firstOpen', { items: firstOpen }, locale)] : []),
    ...(self ? [t('setup.check.self', { items: self }, locale)] : []), others ? t('setup.check.others', { count: others }, locale) : t('setup.check.nothingNow', {}, locale)].join(' ');
}
const APPLIED_NOW: Readonly<Record<string, string>> = { 'setup.reason.languageConfigured': 'setup.reason.languageApplied',
  'setup.reason.profileConfigured': 'setup.reason.profileApplied', 'setup.reason.policyCurrent': 'setup.reason.policyApplied' };
/** Plain lines for a pipe or a dumb terminal (and the summary after the window closes): no colour, no cursor movement, one stage per block. */
export function renderSetupLines(plan: SetupPlan, locale: Locale, apply: Readonly<{ requested: boolean; results: readonly SetupApplyResult[] }>,
  details?: Readonly<{ firstJob?: FirstJobFacts; model?: SetupObservation['model']; postponed?: readonly string[]; executionNotice?: ExecutionPermissionNotice | undefined; resultsShown?: number;
    recovery?: SetupApplyResult | undefined; registration?: SetupApplyResult['registration'];
    checkItems?: readonly string[]; globalFolder?: UnprovenGlobalFolder | undefined }>): string {
  const lines = [t('setup.render.header', { digest: plan.planDigest.slice(0, 12) }, locale)];
  plan.stages.forEach((stage, index) => {
    // Walk A6 4: a stage this run applied reads "applied", never "already set" (the engine reason is the observation's; only its words change here).
    const now = stage.state === 'done' && apply.results.some(result => !result.resumed && result.stage === stage.id && result.status === 'applied') ? APPLIED_NOW[stage.reason.code] : undefined;
    const checked = stage.id === 'core:final-check' && stage.state === 'done' && details?.checkItems?.length && ['setup.reason.checkPending', 'setup.reason.checkWarnings'].includes(stage.reason.code)
      ? finalCheckText(details.checkItems, locale) : null;
    lines.push(`${index + 1}. ${stageTitle(stage, locale)} · ${now ? t('setup.state.applied', {}, locale) : stageStateLabel(stage, locale)} · ${checked ?? stageText(plan, now ?? stage.reason.code, stage.reason.params, locale)}`);
    if (stage.question && stage.state === 'needs-answer') lines.push(`   ? ${stageText(plan, stage.question.key, stage.question.params, locale)}`);
    const command = stageCommand(stage);
    if (command && stage.state !== 'done') lines.push(`   $ ${command}`);
  });
  for (const result of apply.results.slice(details?.resultsShown ?? 0)) if (!result.resumed) lines.push(applyLine(plan, result, locale)); // the first ones were printed right after Apply
  const authorityPending = setupAuthority(plan).status === 'authority-pending';
  const postponedPermission = authorityPending ? plan.stages.find(stage =>
    (stage.id === 'core:policy' || stage.id === 'permissions:start-mode') && details?.postponed?.includes(stage.id)) : undefined;
  for (const stage of plan.stages) if (stage !== postponedPermission && details?.postponed?.includes(stage.id)) {
    lines.push(t('setup.apply.postponed', { stage: stageTitle(stage, locale) }, locale));
  }
  // BeUser S-10: a fresh installation whose encrypted key store default was refused says so and where to fix it (never silent: keys then come from
  // the environment, which the README does not lead a person to expect).
  const results = details?.recovery ? [details.recovery, ...apply.results] : apply.results;
  for (const result of results) {
    if (result.resumed) {
      lines.push(t('setup.install.resumed', {}, locale));
      if (result.secretStore?.status === 'set') lines.push(t('setup.secretStore.set', {}, locale));
      if (result.secretStore?.status === 'kept') lines.push(t('setup.secretStore.kept', {}, locale));
      if (result.secretStore?.status === 'platform') lines.push(t('setup.secretStore.platform', {}, locale));
      if (result.registration?.status === 'registered') lines.push(t('setup.registration.registered', {}, locale));
      if (result.registration?.status === 'kept') lines.push(t('setup.registration.kept', {}, locale));
    }
    if (result.secretStore?.status === 'not-set' && result.secretStore.reason !== 'global-folder') {
      // A folder that was there before this installation's identity is trusted only on the store command's own card (#281).
      const scope = plan.stages.find(stage => stage.id === 'core:folder')?.reason.params['scope'];
      lines.push(result.secretStore.code === 'SECRET_STORE_TRUST_REQUIRED' && typeof scope === 'string'
        ? t('setup.secretStore.notSetTrust', { command: shellCommand(['deckent', 'secret', 'store', '--to', 'core.secret-store.encrypted-file@1', '--scope', terminalSafeText(scope)]) }, locale)
        : t('setup.secretStore.notSet', { code: terminalSafeText(result.secretStore.code ?? '-') }, locale));
    }
  }
  const registration = installationRegistrationNotice(details?.registration ?? results.find(result => result.registration)?.registration, locale, details?.globalFolder);
  if (registration) lines.push(registration);
  const globalFolder = globalFolderNotice(details?.globalFolder, locale);
  if (globalFolder) lines.push(globalFolder);
  if (!results.some(result => result.status === 'applied')) {
    const scope = plan.stages.find(stage => stage.id === 'core:folder' && stage.state === 'done')?.reason.params['scope'];
    lines.push(apply.requested ? t('setup.render.nothingAppliedYes', {}, locale) : t('setup.render.nothingApplied', {
      scope: typeof scope === 'string' ? shellCommand([terminalSafeText(scope)]) : t('setup.render.scopePlaceholder', {}, locale),
    }, locale));
  }
  if (authorityPending) {
    lines.push('', postponedPermission ? t('setup.permissions.postponed', { stage: stageTitle(postponedPermission, locale) }, locale) : t('setup.permissions.pending', {}, locale));
  }
  // The installation is complete once the final check settled; the first open sets up the provider and the first job (onboarding).
  const installed = plan.stages.some(stage => stage.id === 'core:final-check' && stage.state === 'done');
  if (installed) lines.push('', t('setup.install.done', {}, locale));
  // Walk A5 #6: once installed, that line already says deckent sets up the first job when it opens; the pool line would be stale right then.
  if (details?.firstJob?.poolMissing && !installed && !plan.stages.some(stage => stage.id === 'work:pool'))
    lines.push(t('doctor.firstWorker.pool', {}, locale), t('doctor.firstWorker.poolNext', {}, locale));
  const model = details?.model;
  if (model?.externalConnections?.length) {
    if (model.selection && !plan.stages.some(stage => stage.id === 'core:model'))
      lines.push(t('setup.reason.modelSelected', { model: terminalSafeText(model.selection) }, locale));
    for (const id of model.externalConnections) {
      const connection = terminalSafeText(id), limit = headlessGovernedUseText(locale, connection);
      lines.push(`${connection} · ${limit.text}`, limit.next);
    }
  }
  const notice = details?.executionNotice;
  if (notice?.key === 'setup.aiExecution.covered') lines.push(setupMessage(notice.key, notice.params, locale));
  return lines.join('\n');
}
