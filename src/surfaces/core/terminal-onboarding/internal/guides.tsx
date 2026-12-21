import { basename } from 'node:path';
import { onboardingMessage } from './message.js';
import { shellWord, t, ErrorRegistry, type Locale } from '#platform/index.js';
import { profileName } from '#surfaces/core/cli-identity/index.js';
import type { CliCardIo } from '#surfaces/core/cli-human/index.js';
import type { OnboardingPort, OnboardingPresentation } from './contract.js';
import type { SetupPermissionPreview } from '#engine/index.js';
import { askOnboardingQuestion, type OnboardingQuestion } from './question.js';
/** Walk A5 #13: an attached project's scope id is a generated UUID; a card names its folder instead (commands keep the exact id). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const shownScopes = (snapshot: OnboardingPresentation['snapshot'], ids?: readonly string[]) =>
  (ids?.length ? ids : [snapshot.scopeId]).map(id => UUID.test(id) ? snapshot.observation.folder.suggestedScope ?? (snapshot.folder ? basename(snapshot.folder) : id) : id).join(', ');
export function guideQuestion(model: OnboardingPresentation, kind: 'budget' | 'permissions' | 'rights' | 'execution', locale: Locale): OnboardingQuestion {
  const { budget, permissions, rights, execution } = model.snapshot;
  // Acceptance walk A3 (E12): the same AI execution card as the init window, on the policy upgrade route doctor names.
  if (kind === 'execution') return { title: t('setup.aiExecution.title', {}, locale), step: model.completed + 1, total: model.total, initial: 'apply',
    body: [t('setup.aiExecution.absent', { scopes: shownScopes(model.snapshot, execution?.scopes) }, locale), t('setup.aiExecution.workers', {}, locale),
      ...t('setup.aiExecution.body', { actor: execution?.actors.join(', ') || '-', scopes: shownScopes(model.snapshot, execution?.scopes) }, locale).split('\n'),
      // Walk B2: human words only; the internal rule ids stay in `deckent policy upgrade … --preview`. The undo line says what it is.
      t('setup.aiExecution.revoke', { command: `deckent policy upgrade --template current --scope ${shellWord(model.snapshot.scopeId)} --rollback`, scopes: shownScopes(model.snapshot, execution?.scopes) }, locale)],
    choices: [{ id: 'apply', label: t('setup.aiExecution.grant', {}, locale) }] };
  if (kind === 'rights') return { title: t('onboarding.rights.title', {}, locale), step: model.completed + 1, total: model.total, initial: 'apply',
    body: [t('onboarding.rights.body', { count: rights?.rules ?? 0, scope: shownScopes(model.snapshot) }, locale), t('onboarding.rights.grants', {}, locale), t('onboarding.rights.later', {}, locale)],
    choices: [{ id: 'apply', label: t('onboarding.rights.apply', {}, locale) }] };
  return { title: kind === 'budget' ? t('onboarding.budget.question', {}, locale) : t('onboarding.permissions.title', {}, locale), step: model.completed + 1, total: model.total,
    body: [kind === 'budget' ? budget.reason ? ErrorRegistry.createError(budget.reason, { locale }).message : t('onboarding.budget.zero', {}, locale) : onboardingMessage(permissions.reason, { profile: permissions.profile ? profileName(permissions.profile, locale) : '-', mode: onboardingMessage(`terminal.mode.stop.${permissions.mode ?? 'standart'}`, {}, locale), principal: permissions.principal ?? '-', scope: shownScopes(model.snapshot) }, locale)],
    choices: kind === 'budget' ? budget.currentUsd === null ? [] : budget.presetsUsd.map(usd => ({ id: String(usd), label: t('onboarding.budget.preset', { usd }, locale) }))
      : permissions.state === 'needs-confirmation' ? [{ id: 'apply', label: t('onboarding.session.continue', {}, locale) }] : [],
    ...(kind === 'budget' ? { initial: String(budget.presetUsd) } : {}) };
}
/** Each write (and the preview and person check before it) runs behind the card that asked for it, which says so while it runs (walk19R). */
export async function guideScreen(model: OnboardingPresentation, kind: 'budget' | 'permissions' | 'rights' | 'execution', port: OnboardingPort, io: CliCardIo,
  said?: (line: string) => void): Promise<'applied' | 'later' | 'exit'> {
  let current = model;
  // Walk B6 F4: a given right or permission is one result line, not a card that needs its own Enter; a failure keeps its card (it carries a command).
  const say = said ?? ((line: string) => { ((io.stdout ?? process.stdout) as NodeJS.WriteStream).write(`${line}\n`); });
  if (kind === 'permissions' && model.snapshot.permissions.state === 'needs-profile') {
    const profiles = model.snapshot.permissions.profiles ?? [];
    let preview = null as SetupPermissionPreview | null;
    const selected = await askOnboardingQuestion({ title: t('onboarding.permissions.title', {}, io.locale), step: model.completed + 1, total: model.total,
      body: [t('onboarding.permissions.chooseProfile', {}, io.locale)], choices: profiles.map((profile, index) => ({ id: String(index), label: profileName(profile.id, io.locale) })) }, io,
    async answer => { const profile = profiles.find((_row, index) => String(index) === answer.id); if (profile && port.previewPermissions) preview = await port.previewPermissions(profile); }, 'preparing');
    if (selected.id === 'later' || selected.id === 'exit') return selected.id;
    if (!preview) return 'later';
    current = { ...model, snapshot: { ...model.snapshot, permissions: { ...preview, state: preview.state === 'needs-profile' ? 'needs-confirmation' : preview.state } } };
  }
  const question = guideQuestion(current, kind, io.locale);
  if (kind === 'execution') {
    let result = null as Readonly<{ status: string }> | null;
    const picked = await askOnboardingQuestion(question, io, async answer => {
      await port.assertPerson();
      if (answer.id === 'apply' && port.execution && current.snapshot.execution?.digest) result = await port.execution(current.snapshot.execution.digest);
    });
    if (picked.id === 'later' || picked.id === 'exit') return picked.id;
    const given = result?.status === 'upgraded' || result?.status === 'current'; // the policy upgrade's own words (as the init window reads them)
    const scopes = shownScopes(current.snapshot, current.snapshot.execution?.scopes), command = current.snapshot.execution?.command ?? '-';
    if (given) say(t('setup.aiExecution.added', { scopes }, io.locale));
    else if ((await askOnboardingQuestion({ ...question, body: [result?.status === 'conflict'
      ? t('setup.aiExecution.drift', { command }, io.locale) : t('setup.aiExecution.unknown', { command }, io.locale)], choices: [{ id: 'apply', label: t('onboarding.session.continue', {}, io.locale) }] }, io)).id === 'exit') return 'exit';
    return given ? 'applied' : 'later';
  }
  if (kind === 'rights') {
    let result = null as Readonly<{ status: string }> | null;
    const picked = await askOnboardingQuestion(question, io, async answer => {
      await port.assertPerson();
      if (answer.id === 'apply' && port.rights && current.snapshot.rights?.digest) result = await port.rights(current.snapshot.rights.digest);
    });
    if (picked.id === 'later' || picked.id === 'exit') return picked.id;
    if (!result) return 'later';
    const given = result.status === 'applied' || result.status === 'current'; // AYSE-R2-02 / D11-M1: only applied/current count
    if (given) say(t('onboarding.rights.applied', {}, io.locale));
    else if ((await askOnboardingQuestion({ ...question, body: [t('onboarding.rights.notApplied', { status: result.status }, io.locale)], choices: [{ id: 'apply', label: t('onboarding.session.continue', {}, io.locale) }], initial: 'apply' }, io)).id === 'exit') return 'exit';
    return given ? 'applied' : 'later';
  }
  if (kind === 'permissions') {
    const { digest, selectedProfile } = current.snapshot.permissions;
    let applied = false;
    const picked = await askOnboardingQuestion(question, io, async answer => {
      await port.assertPerson();
      if (answer.id === 'apply' && port.permissions && digest) { await port.permissions(digest, selectedProfile ?? undefined); applied = true; }
    });
    return picked.id === 'later' || picked.id === 'exit' ? picked.id : applied ? 'applied' : 'later';
  }
  const picked = await askOnboardingQuestion(question, io, () => port.assertPerson(), 'preparing');
  if (picked.id === 'later' || picked.id === 'exit') return picked.id;
  const usd = model.snapshot.budget.presetsUsd.find(value => String(value) === picked.id);
  if (usd === undefined) return 'later';
  const confirmed = await askOnboardingQuestion({ ...question, body: [t('onboarding.budget.confirm', { usd }, io.locale)],
    choices: [{ id: 'apply', label: t('onboarding.budget.apply', {}, io.locale) }], initial: 'apply' }, io, () => port.budget(usd));
  return confirmed.id === 'apply' ? 'applied' : confirmed.id === 'exit' ? 'exit' : 'later';
}
