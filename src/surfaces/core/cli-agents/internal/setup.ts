import { randomUUID } from 'node:crypto';
import { ErrorRegistry, EXIT_CODES, emit, isCodedError, loadConfig, messageText, t, terminalSafeText, type ConfigLoadOptions, type ExitCode, type Locale } from '#platform/index.js';
import { safeCell, scopeNotice, type CliCardRequest, type ScopeResolution } from '#surfaces/core/cli-human/index.js';
import { executionRegistrySchema, REVIEW_WORK_CLASSES, type AgentStanding } from '#domain/index.js';
import { sinksOf } from '#surfaces/core/cli-approval/index.js';
import type { AgentsCommandContext } from './context.js';
import { standingLabel } from './render.js';
import type { FirstPackageState, PackageMember, ScorecardResult, ScorecardState } from './setup-port.js';

/** `deckent agents setup` (owner 384): three cards — trust the publisher, install the package, keep scorecards in shadow. Every run reads the state
 * first and asks only what is left, so an interrupted setup goes on with the same command. */
export const SETUP_STEPS = ['trust', 'package', 'scorecards'] as const;
export type SetupStep = typeof SETUP_STEPS[number];
interface Io { readonly root: string; readonly options: ConfigLoadOptions; readonly locale: Locale; readonly scope: ScopeResolution; readonly ask: (request: CliCardRequest) => Promise<string | null> }
/** A card whose facts changed while it was open is shown again with the new ones, at most this often in one run. */
const CARD_ROUNDS = 3;
/** `ended`: Esc or Ctrl+C on a card leaves the whole setup; `n` (`declined`) leaves only that decision. */
type StepEnd = 'done' | 'declined' | 'stopped' | 'ended';

const short = (keyId: string) => keyId.slice(0, 12);
const unavailable = (scopeId: string): FirstPackageState => ({ schemaVersion: 1, scopeId, state: 'unavailable', package: null, members: [], conflicts: [], previewDigest: null });
const workLabel = (id: string, locale: Locale) => id === 'small' ? t('agentsetup.work.small', {}, locale) : id === 'feature' ? t('agentsetup.work.feature', {}, locale) : id === 'review' ? t('agentsetup.work.review', {}, locale) : safeCell(id);
function memberLine(member: PackageMember, locale: Locale): string {
  const values = { id: safeCell(member.id), purpose: safeCell(messageText(member.purposeKey, locale) ?? member.id) };
  if (member.kind === 'skill') return t('agentsetup.member.skill', values, locale);
  return member.availability === 'waits-reviewer-step' ? t('agentsetup.member.waitsReviewer', values, locale) : member.availability === 'waits-walker-step' ? t('agentsetup.member.waitsWalker', values, locale)
    : t('agentsetup.member.ready', { ...values, work: member.workClasses.map(id => workLabel(id, locale)).join(', ') || '-' }, locale);
}
const workList = (ids: readonly string[], locale: Locale) => ids.map(id => workLabel(id, locale)).join(', ');
/** An upgrade's member: what its signed text does against the installed one and which active work it loses; a waiting agent reads as before. */
const changedLine = (member: PackageMember, locale: Locale) => member.change === undefined ? memberLine(member, locale) : `${memberLine(member, locale)}${member.active ? ` · ${t('agentsetup.change.active', { work: workList(member.active, locale) }, locale)}` : ''} · ${member.change === 'new' ? t('agentsetup.change.new', {}, locale)
  : member.change === 'changed' ? t('agentsetup.change.changed', {}, locale) : t('agentsetup.change.same', {}, locale)}`;
const packageFacts = (pkg: FirstPackageState) => ({ old: safeCell(pkg.installed?.version ?? '-'), name: safeCell(pkg.package?.publisher.name ?? '-'), key: pkg.package?.publisher.keyId ?? '-', short: short(pkg.package?.publisher.keyId ?? '-'),
  package: safeCell(pkg.package?.id ?? '-'), version: safeCell(pkg.package?.version ?? '-'), active: safeCell(pkg.installed?.version ?? pkg.package?.version ?? '-'), scope: pkg.scopeId });
/** One thing that stands in the way, `<kind>/<id>` as the package port names it. */
function conflictLine(conflict: string, locale: Locale): string {
  const cut = conflict.indexOf('/'), kind = conflict.slice(0, Math.max(0, cut)), id = safeCell(conflict.slice(cut + 1));
  if (kind === 'agent') return t('agentsetup.conflict.agent', { id }, locale);
  if (kind === 'skill') return t('agentsetup.conflict.skill', { id }, locale);
  if (kind === 'edited-agent') return t('agentsetup.conflict.editedAgent', { id }, locale);
  if (kind === 'edited-skill') return t('agentsetup.conflict.editedSkill', { id }, locale);
  if (kind === 'publisher') return t('agentsetup.conflict.publisher', { id: short(id) }, locale);
  if (kind === 'retired-agent') return t('agentsetup.conflict.retiredAgent', { id }, locale);
  if (kind === 'package') return t('agentsetup.conflict.package', { id }, locale);
  if (kind === 'copy') return t('agentsetup.conflict.copy', { id }, locale);
  if (kind === 'work-class') return t('agentsetup.conflict.workClass', { id }, locale);
  return kind === 'signer' ? t('agentsetup.conflict.signer', { id: short(id) }, locale) : safeCell(conflict);
}
/** A package agent as the catalog holds it now: a person may have revised, promoted or retired it since. */
type InstalledAgent = Readonly<{ agentId: string; revision: number; standings: readonly Readonly<{ workClass: string; standing: AgentStanding['standing'] }>[];
  /** Its package's publisher key or version was withdrawn: no new job takes it, whatever its standing says. */
  withdrawn: boolean }>;
function installedLine(member: PackageMember, now: InstalledAgent | undefined, locale: Locale): string {
  const values = { id: safeCell(member.id), purpose: safeCell(messageText(member.purposeKey, locale) ?? member.id) };
  return now ? t('agentsetup.member.installed', { ...values, revision: now.revision, work: now.standings.map(row => `${workLabel(row.workClass, locale)}: ${standingLabel(row.standing, locale)}`).join(', ') || '-' }, locale)
    : t('agentsetup.member.gone', values, locale);
}
const readyAgents = (pkg: FirstPackageState) => pkg.members.filter(row => row.kind === 'agent' && row.availability === 'ready');
/** The package offers the role. Only the planning binding turns on automatic reviews, even if the worker profile remains installed. */
async function reviewHint(pkg: FirstPackageState, { root, options, locale }: Io): Promise<string[]> {
  const { kind, classId } = REVIEW_WORK_CLASSES.bindings[0]!;
  if (pkg.state !== 'installed' || !readyAgents(pkg).some(member => member.workClasses.includes(classId))) return [];
  const config = await loadConfig(root, { ...options, force: true, heal: false });
  const registry = executionRegistrySchema.safeParse(config.admission?.registry);
  if (registry.data?.workClasses?.bindings.some(row => row.kind === kind && row.classId === classId)) return [];
  return [t('agentsetup.review.off', { kind, classId }, locale)];
}
/** The package's ready agents as this scope's catalog holds them; one that cannot be read is left out and said as such. */
async function packageAgents(context: AgentsCommandContext, root: string, scopeId: string, options: ConfigLoadOptions, pkg: FirstPackageState): Promise<InstalledAgent[]> {
  if (pkg.state !== 'installed' && pkg.state !== 'revoked' && !pkg.installed) return [];
  return (await Promise.all(readyAgents(pkg).map(async row => {
    const shown = await context.inspectAgent?.(root, { schemaVersion: 1, scopeId, agentId: row.id }, options).catch(() => null);
    if (shown?.status !== 'ok') return [];
    return [{ agentId: row.id, revision: shown.item.revision, standings: shown.standings.map(({ workClass, standing }) => ({ workClass, standing })), withdrawn: shown.withdrawn === true }];
  }))).flat();
}
const withdrawnLines = (rows: readonly InstalledAgent[], locale: Locale) => rows.filter(row => row.withdrawn).map(row => t('agentsetup.member.withdrawn', { id: safeCell(row.agentId) }, locale));
/** Agents the installed version no longer holds ready: kept with their history, but out of new work. */
const leftLines = (pkg: FirstPackageState, locale: Locale) => (pkg.left ?? []).map(row => t('agentsetup.member.left', { ...packageFacts(pkg), id: safeCell(row.id) }, locale));
/** `deckent agents`: why a listed agent takes no new job although its standing says it could. A failed read adds nothing. */
export async function withdrawnAgentLines(context: AgentsCommandContext, root: string, scopeId: string, options: ConfigLoadOptions, locale: Locale): Promise<string[]> {
  const pkg = await context.agentPackage?.inspect(root, scopeId, options).catch(() => null);
  return pkg?.state === 'revoked' ? withdrawnLines(await packageAgents(context, root, scopeId, options, pkg), locale) : pkg?.state === 'installed' ? leftLines(pkg, locale) : [];
}
/** Jobs with the package's skills read the installed version's kept copy: without a readable one the package is not ready for work. An earlier version's copy stops only the jobs accepted with it. */
const copyUnread = (pkg: FirstPackageState) => pkg.storedCopy !== undefined && pkg.storedCopy !== 'present';
function problemLines(pkg: FirstPackageState, locale: Locale): string[] {
  if (pkg.storedCopy === 'unsafe') return (pkg.copyFix ? t('agentsetup.repair.permission', { ...pkg.copyFix, scope: pkg.scopeId }, locale) : t('agentsetup.repair.unsafe', {}, locale)).split('\n');
  if (pkg.storedCopy === 'too-large') return [t('agentsetup.repair.tooLarge', {}, locale)];
  if (pkg.storedCopy === 'busy') return [t('agentsetup.repair.busy', {}, locale)];
  return pkg.storedCopy === 'damaged' ? [pkg.copies?.[0]?.repairable ? t('agentsetup.repair.needed', packageFacts(pkg), locale) : t('agentsetup.repair.otherBuild', packageFacts(pkg), locale)] : [];
}
/** Every copy's trouble, the installed version's first; one that the whole store has is said once. */
function copyLines(pkg: FirstPackageState, locale: Locale): string[] {
  const said = new Set<unknown>([pkg.storedCopy]);
  return [...problemLines(pkg, locale), ...(pkg.copies ?? []).slice(1).flatMap(({ version, storedCopy, repairable }) => {
    const copy = { copy: safeCell(version) };
    if (storedCopy === 'damaged') return [repairable ? t('agentsetup.repair.earlier', copy, locale) : t('agentsetup.repair.earlierLost', copy, locale)];
    if (storedCopy === 'present' || said.has(storedCopy)) return [];
    said.add(storedCopy); return [t('agentsetup.repair.earlierHead', copy, locale), ...problemLines({ ...pkg, storedCopy }, locale)];
  })];
}
/** The repair card speaks of the copy's own receipt, which another publisher may have signed than the package this build offers. */
function repairCard(pkg: FirstPackageState, locale: Locale): string[] {
  const { version, publisher, withdrawn } = pkg.repairOf!, facts = { package: packageFacts(pkg).package, copy: safeCell(version), name: safeCell(publisher.name), short: short(publisher.keyId), scope: pkg.scopeId };
  return [...t('agentsetup.repair.body', facts, locale).split('\n'), ...(withdrawn === 'key' ? [t('agentsetup.repair.keyWithdrawn', facts, locale)] : withdrawn ? [t('agentsetup.repair.versionWithdrawn', facts, locale)] : [])];
}
/** What the package's state means and the one thing to do next; a kept copy that stops jobs is said in every state. */
const packageLines = (pkg: FirstPackageState, locale: Locale, installed: readonly InstalledAgent[] = []) => [...stateLines(pkg, locale, installed), ...(pkg.state === 'installed' ? [] : copyLines(pkg, locale))];
function stateLines(pkg: FirstPackageState, locale: Locale, installed: readonly InstalledAgent[]): string[] {
  const facts = packageFacts(pkg);
  if (pkg.state === 'unavailable') return t('agentsetup.package.unavailable', facts, locale).split('\n');
  if (pkg.state === 'invalid') return [t('agentsetup.package.invalid', facts, locale)];
  if (pkg.state === 'conflict') return [t('agentsetup.package.conflict', {}, locale), ...pkg.conflicts.map(row => conflictLine(row, locale)), ...(pkg.installed ? [t('agentsetup.package.stays', facts, locale)] : []), t('agentsetup.package.conflictSee', facts, locale)];
  if (pkg.state === 'revoked') return [...(pkg.revokedBy === 'version' ? t('agentsetup.package.revokedVersion', facts, locale) : t('agentsetup.package.revoked', facts, locale)).split('\n'), ...(pkg.installed ? [t('agentsetup.package.stays', facts, locale)] : [])];
  if (pkg.state === 'upgrade') return [pkg.installed?.withdrawn ? t('agentsetup.package.upgradeWithdrawn', facts, locale) : t('agentsetup.package.upgrade', facts, locale)];
  if (pkg.state === 'untrusted') return [t('agentsetup.package.untrusted', facts, locale)];
  if (pkg.state === 'ready') return [t('agentsetup.package.ready', facts, locale)];
  return [t('agentsetup.package.installed', facts, locale), ...copyLines(pkg, locale), ...pkg.members.filter(member => member.kind === 'agent').map(member => member.availability === 'ready' ? installedLine(member, installed.find(row => row.agentId === member.id), locale) : memberLine(member, locale)), ...leftLines(pkg, locale)];
}
function serviceLine(state: ScorecardState, locale: Locale): string {
  const { service } = state;
  if (service.state === 'stopped') return t('agentsetup.service.stopped', {}, locale);
  if (service.state === 'managed') return t('agentsetup.service.managed', { command: service.command ?? '-' }, locale);
  if (service.state === 'other-build') return t('agentsetup.service.otherBuild', {}, locale);
  if (service.state === 'image-build') return t('agentsetup.service.imageBuild', {}, locale);
  return service.state === 'unknown' ? t('agentsetup.service.unknown', {}, locale) : t('agentsetup.service.restart', {}, locale);
}
const modeWord = (mode: ScorecardState['mode'], locale: Locale) => mode === 'on' ? t('agentsetup.mode.on', {}, locale) : mode === 'shadow' ? t('agentsetup.mode.shadow', {}, locale) : t('agentsetup.mode.off', {}, locale);
function scopeLines(state: ScorecardState, locale: Locale): string[] {
  const names = (rows: ScorecardState['scopes']) => rows.map(row => safeCell(row.scopeId)).join(', '), silent = state.scopes.filter(row => !row.signing && row.scopeId !== state.scopeId);
  return [t('agentsetup.cards.scopes', { scopes: names(state.scopes) || '-' }, locale), ...(state.hiddenScopes ? [t('agentsetup.cards.hiddenScopes', { count: state.hiddenScopes }, locale)] : []),
    ...(silent.length ? [t('agentsetup.cards.silentScopes', { scopes: names(silent) }, locale)] : [])];
}
function blockedLine(state: ScorecardState, locale: Locale): string {
  const { signer, permission, scopeId } = state;
  if (signer.state === 'log-broken') return t('agentsetup.cards.logBroken', { scope: scopeId }, locale);
  if (signer.state === 'file-missing') return t('agentsetup.cards.fileMissing', { key: short(signer.keyId ?? ''), scope: scopeId }, locale);
  return signer.state !== 'active' && !permission.enrol ? t('agentsetup.cards.noEnrol', { scope: safeCell(scopeId) }, locale) : t('agentsetup.cards.noMode', { scope: safeCell(scopeId) }, locale);
}
/** One sentence about the scorecards as they are now; being saved, being applied and having a first result are three different things. */
function scorecardLine(state: ScorecardState, locale: Locale): string {
  const mode = modeWord(state.mode, locale);
  if (state.status === 'scope-not-watched') return state.layer === 'global' ? t('agentsetup.cards.scopeNotRunGlobal', { scope: state.scopeId }, locale) : t('agentsetup.cards.scopeNotRun', { scope: state.scopeId }, locale);
  if (state.status !== 'blocked' && state.keyWaits && state.mode !== 'off') return `${t('agentsetup.cards.keyWaits', { scope: state.scopeId }, locale)} ${serviceLine(state, locale)}`;
  if (state.status === 'blocked') return blockedLine(state, locale);
  // Off with its key in place is a person's choice (the key is made last), not half a setup.
  if (state.status === 'needed' && state.mode === 'off') return state.signer.state === 'active' ? t('agentsetup.cards.offKept', { key: short(state.signer.keyId ?? ''), scope: state.scopeId }, locale) : t('agentsetup.cards.off', {}, locale);
  if (state.status === 'needed') return state.signer.state === 'active' ? t('agentsetup.cards.restartLeft', {}, locale)
    : t('agentsetup.cards.half', { key: t('agentsetup.word.missing', {}, locale), mode }, locale);
  if (state.status === 'service-stopped') return t('agentsetup.cards.serviceStopped', { mode }, locale);
  if (state.status === 'service-pending') return `${t('agentsetup.cards.servicePending', { mode }, locale)} ${serviceLine(state, locale)}`;
  return state.status === 'recording' ? t('agentsetup.cards.recording', { mode }, locale) : t('agentsetup.cards.waiting', { mode }, locale);
}
const unregisteredLines = (state: ScorecardState, locale: Locale) => state.unregisteredKeys ? [t('agentsetup.cards.unregistered', {}, locale)] : [];
function approvalLines({ approval }: ScorecardState, locale: Locale): string[] {
  if (!approval) return [];
  const id = { id: approval.approvalId };
  return [approval.state === 'pending' ? t('agentsetup.cards.approvalPending', id, locale) : approval.state === 'allowed' ? t('agentsetup.cards.approvalAllowed', id, locale)
    : approval.state === 'refused' ? t('agentsetup.cards.approvalRefused', id, locale) : approval.state === 'used' ? t('agentsetup.cards.approvalUsed', id, locale) : t('agentsetup.cards.approvalExpired', id, locale)];
}
/** The closing summary and `--status`: what is there, what waits and the next step. */
async function summary(pkg: FirstPackageState, installed: readonly InstalledAgent[], cards: ScorecardState | null, io: Io, packageSaid = false, needs: readonly string[] = [], lacks = false) {
  const { locale, scope: { scopeId } } = io;
  const left = (['untrusted', 'ready', 'upgrade'].includes(pkg.state) && !lacks) || (cards?.status === 'needed' && !(cards.mode === 'off' && cards.signer.state === 'active'));
  return [...(packageSaid ? [] : packageLines(pkg, locale, installed)), ...withdrawnLines(installed, locale), ...needs, ...await reviewHint(pkg, io), cards ? scorecardLine(cards, locale) : t('agentsetup.cards.unavailable', {}, locale), ...(cards ? [...approvalLines(cards, locale), ...unregisteredLines(cards, locale)] : []),
    ...(left ? [t('agentsetup.next.setup', { scope: scopeId }, locale)] : pkg.state === 'installed' && !copyUnread(pkg) && (!installed.length || installed.some(row => row.standings.some(({ standing }) => standing === 'active' || standing === 'candidate'))) ? [t('agentsetup.next.work', {}, locale)] : [])].join('\n');
}

export async function setupCommand(args: { readonly status: boolean; readonly json: boolean; readonly verbose?: boolean; readonly step?: SetupStep }, context: AgentsCommandContext, io: Io): Promise<void | ExitCode> {
  const { locale, scope, root, options } = io, sinks = sinksOf(context), scopeId = scope.scopeId, say = (lines: readonly string[]) => emit(lines.join('\n'), sinks);
  const inspect = async () => await context.agentPackage?.inspect(root, scopeId, options) ?? unavailable(scopeId);
  const inspectCards = async () => await context.scorecards?.inspect(root, scopeId, options) ?? null;
  const installedAgents = () => packageAgents(context, root, scopeId, options, pkg);
  const signerNeeds = () => t('agentsetup.trust.needs', { scope: safeCell(scopeId) }, locale), installNeeds = () => t('agentsetup.install.needs', { scope: safeCell(scopeId) }, locale);
  let pkg = await inspect();
  const open = pkg.state === 'untrusted' || pkg.state === 'ready' || pkg.state === 'upgrade', rights = open ? await context.agentPackage?.rights?.(root, scopeId, options) ?? { trust: true, install: true } : { trust: true, install: true };
  // Setup is not offered to a person whose policy refuses what is left of the package.
  const lacks = () => (pkg.state === 'untrusted' && !(rights.trust && rights.install)) || ((pkg.state === 'ready' || pkg.state === 'upgrade') && !rights.install);
  const wanted = (step: SetupStep) => args.step === undefined || args.step === step;
  const needs = open ? [...(wanted('trust') && pkg.state === 'untrusted' && !rights.trust ? [signerNeeds()] : []), ...(wanted('package') && !rights.install ? [installNeeds()] : [])] : [];
  const texts = async () => { const rows = args.verbose && open && args.step !== 'scorecards' ? await context.agentPackage?.text?.(root, scopeId, options) ?? [] : [];
    if (rows.length) say([t('agentsetup.verbose.head', {}, locale), ...rows.flatMap(row => ['', row.kind === 'agent' ? t('agentsetup.verbose.agent', { id: safeCell(row.id) }, locale) : t('agentsetup.verbose.skill', { id: safeCell(row.id) }, locale), ...row.text.split('\n').map(terminalSafeText)]), '']); };
  if (args.status) {
    const cards = await inspectCards(), installed = await installedAgents();
    if (args.json) emit({ schemaVersion: 1, scopeId, package: pkg, installedAgents: installed, scorecards: cards }, { ...sinks, json: true }); else { say([scopeNotice(scope, locale)]); await texts(); say([await summary(pkg, installed, cards, io, false, needs, lacks())]); }
    return;
  }
  say([scopeNotice(scope, locale)]);
  // Numbered by what is still asked in this run; a single card has no number.
  let asked = 0;
  const numbered = (title: string, later: number) => { asked++; return asked + later === 1 ? title : `${asked}/${asked + later} · ${title}`; };
  const card = async (title: string, body: readonly string[]): Promise<'yes' | 'no' | 'ended'> => { const answer = await io.ask({ title, body, reviewToEnd: true, options: [{ id: 'apply', label: t('agentsetup.card.yes', {}, locale), role: 'yes' },
    { id: 'cancel', label: t('agentsetup.card.no', {}, locale), role: 'no' }] }); return answer === 'apply' ? 'yes' : answer === null ? 'ended' : 'no'; };
  const skipped = () => emit(t('agentsetup.skipped', {}, locale), { level: 'warning', ...sinks });
  const ends: StepEnd[] = [], ended = () => { emit(t('agentsetup.ended', { scope: scopeId }, locale), { level: 'warning', ...sinks }); return EXIT_CODES.error; };
  let cards = await inspectCards(); const cardsLeft = () => wanted('scorecards') && cards?.status === 'needed' ? 1 : 0;
  /** One kind of package decision, always read from the state as it is now: the digest it is offered with, the card, what a yes is about, and the state that alone proves it done. */
  interface Decision { readonly act: 'trust' | 'install'; readonly needs: () => string; readonly offer: (now: FirstPackageState) => string | null | undefined; readonly about: (now: FirstPackageState) => string;
    /** Cards that may still follow in this run. */ readonly later: () => number; readonly card: (now: FirstPackageState) => readonly [title: string, body: readonly string[]];
    readonly done: (now: FirstPackageState, about: string) => boolean; readonly failed: (about: string) => string }
  const notDone = () => t('agentsetup.notDone', {}, locale), aboutPackage = (now: FirstPackageState) => now.package?.digest ?? '-';
  const undo = (now: FirstPackageState) =>
    readyAgents(now).map(member => t('agentsetup.install.undo', { agent: member.id, scope: now.scopeId }, locale)).join('\n');
  const adding = { act: 'install', needs: installNeeds, about: aboutPackage, later: cardsLeft, done: (now: FirstPackageState, about: string) => now.state === 'installed' && aboutPackage(now) === about, failed: notDone } as const;
  const trusting: Decision = { act: 'trust', needs: signerNeeds, offer: now => wanted('trust') && rights.trust && now.state === 'untrusted' ? now.previewDigest : null, about: aboutPackage, later: () => (wanted('package') && rights.install ? 1 : 0) + cardsLeft(),
    card: now => [t('agentsetup.trust.title', {}, locale), t('agentsetup.trust.body', packageFacts(now), locale).split('\n')], done: now => ['ready', 'upgrade', 'installed'].includes(now.state), failed: notDone };
  // A kept copy is put back whatever else is decided: a job accepted with that version cannot start without it.
  const repairing: Decision = { act: 'install', needs: () => t('agentsetup.repair.needs', { scope: safeCell(scopeId) }, locale), offer: now => wanted('package') ? now.repairDigest : null, about: now => now.repairOf?.version ?? '-',
    later: () => (pkg.state === 'upgrade' && rights.install ? 1 : 0) + cardsLeft(), card: now => [t('agentsetup.repair.title', {}, locale), repairCard(now, locale)],
    done: (now, about) => now.copies?.find(row => row.version === about)?.storedCopy === 'present', failed: about => t('agentsetup.repair.failed', { copy: safeCell(about) }, locale) };
  const installing: Decision = { ...adding, offer: now => wanted('package') && rights.install && now.state === 'ready' ? now.previewDigest : null, card: now => [t('agentsetup.install.title', {}, locale), [...t('agentsetup.install.head', packageFacts(now), locale).split('\n'),
    ...now.members.map(member => memberLine(member, locale)), ...t('agentsetup.install.effect', { undo: undo(now) }, locale).split('\n')]] };
  const upgrading: Decision = { ...adding, offer: now => wanted('package') && rights.install && now.state === 'upgrade' ? now.previewDigest : null, card: now => { const ready = undo(now), kept = now.installed?.kept ?? []; return [t('agentsetup.upgrade.title', {}, locale), [...t('agentsetup.upgrade.head', packageFacts(now), locale).split('\n'),
    ...now.members.map(member => changedLine(member, locale)),
    ...(now.left ?? []).map(row => row.active.length ? t('agentsetup.upgrade.leftActive', { id: safeCell(row.id), work: workList(row.active, locale) }, locale) : t('agentsetup.upgrade.left', { id: safeCell(row.id) }, locale)),
    ...(kept.length ? [t('agentsetup.upgrade.kept', { members: kept.map(id => safeCell(id)).join(', ') }, locale)] : []),
    ...(ready ? t('agentsetup.upgrade.effect', { ...packageFacts(now), undo: ready }, locale) : t('agentsetup.upgrade.effectNone', packageFacts(now), locale)).split('\n')]]; } };
  /** Asks the decision the state offers now, one card at a time, until none is left. A yes authorizes only the kind and digest of its own card, and ends well only when the state read after it proves
   * that, whatever the answer or error was. What the same subject needs instead is a new card of its own kind; anything else is said as not done, with the error if there was one. */
  const decidePackage = async () => {
    const closed = new Set<Decision>(), offered = () => [trusting, repairing, installing, upgrading].find(kind => !closed.has(kind) && kind.offer(pkg));
    for (let kind = offered(), changes = 0; kind; kind = offered()) {
      const shown = kind.offer(pkg)!, about = kind.about(pkg), [title, body] = kind.card(pkg), answer = await card(numbered(title, kind.later()), body);
      if (answer === 'ended') { ends.push('ended'); return; }
      if (answer === 'no') { skipped(); ends.push('declined'); closed.add(kind); continue; }
      let failure: { readonly error: unknown } | undefined;
      try { pkg = await context.agentPackage![kind.act](root, { scopeId, commandId: randomUUID(), previewDigest: shown }, options); }
      catch (error) {
        if (isCodedError(error, 'POLICY_DENIED')) emit(kind.needs(), { level: 'warning', ...sinks });
        failure = { error }; pkg = await inspect().catch(() => { throw error; });
      }
      if (kind.done(pkg, about)) { ends.push('done'); changes = 0; continue; }
      const instead = [kind, installing, upgrading].find(row => row.offer(pkg) && row.about(pkg) === about && (row !== kind || row.offer(pkg) !== shown));
      if (instead && ++changes < CARD_ROUNDS) { asked--; emit(t('agentsetup.changed', {}, locale), { level: 'warning', ...sinks }); continue; }
      emit(kind.failed(about), { level: 'warning', ...sinks });
      if (failure) throw failure.error;
      ends.push('stopped'); closed.add(kind);
    }
  };
  // A missing permission is said before any card is answered; the card it would refuse is not shown.
  if (args.step !== 'scorecards') { if (needs.length) { emit(needs.join('\n'), { level: 'warning', ...sinks }); ends.push('stopped'); } await texts(); }
  if (!ends.includes('ended')) await decidePackage();
  // A package nobody can install now is said once, before the scorecards card.
  const closed = args.step !== 'scorecards' && ['unavailable', 'invalid', 'conflict', 'revoked'].includes(pkg.state);
  if (closed) say(packageLines(pkg, locale));
  if (ends.includes('ended')) return ended();
  if ((closed && (pkg.state !== 'unavailable' || args.step !== undefined)) || (args.step === 'package' && pkg.state === 'untrusted')) ends.push('stopped');
  if (wanted('package') && copyUnread(pkg)) ends.push('stopped');
  if (asked) cards = await inspectCards();
  if (wanted('scorecards') && cards) {
    const title = cards.status === 'needed' ? numbered(t('agentsetup.cards.title', {}, locale), 0) : '';
    for (let round = 0; round < CARD_ROUNDS && cards.status === 'needed'; round++) {
      const answer = await card(title, scorecardCard(cards, locale));
      if (answer === 'ended') return ended();
      if (answer === 'no') { skipped(); ends.push('declined'); break; }
      if (cards.service.state === 'ready') say([t('agentsetup.cards.applying', {}, locale)]);
      const result: ScorecardResult = await context.scorecards!.apply(root, { scopeId, commandId: randomUUID(), previewDigest: cards.previewDigest }, options);
      cards = result.state;
      const did = [...(result.did.mode ? [t('agentsetup.did.mode', {}, locale)] : []), ...(result.did.restart ? [t('agentsetup.did.restart', {}, locale)] : []), ...(result.did.key ? [t('agentsetup.did.key', {}, locale)] : [])];
      if (did.length) say(did);
      if (result.outcome === 'failed') { say([t('agentsetup.cards.partial', { scope: scopeId }, locale)]); throw result.failure; }
      if (result.outcome === 'approval-pending') { say([...(cards.service.state === 'stopped' ? [t('agentsetup.cards.approvalStart', {}, locale)] : []), t('agentsetup.cards.approval', { id: result.approvalId ?? '-', scope: scopeId }, locale)]); ends.push('stopped'); break; }
      if (result.outcome === 'changed') emit(t('agentsetup.changed', {}, locale), { level: 'warning', ...sinks }); else break;
    }
    // Whatever the rounds left undone (still needed, blocked meanwhile, a scope the service does not watch, or a key that waits for a restart) is not a success.
    if (cards.status === 'needed' || cards.status === 'blocked' || cards.status === 'scope-not-watched' || cards.keyWaits) ends.push('stopped');
  } else if (args.step === 'scorecards' && !cards) throw ErrorRegistry.createError('AGENT_CATALOG_UNAVAILABLE');
  say([await summary(pkg, await installedAgents(), cards, io, closed || (needs.length > 0 && args.step !== 'scorecards'), [], lacks())]);
  return ends.some(end => end !== 'done') ? EXIT_CODES.error : undefined;
}
function scorecardCard(state: ScorecardState, locale: Locale): string[] {
  const { signer, scopeId } = state, makesKey = signer.state !== 'active' && !state.keyWaits, stale = state.service.state !== 'stopped' && !state.service.current, principal = safeCell(`${signer.principal.issuer}:${signer.principal.subject}`);
  return [state.mode === 'on' ? t('agentsetup.cards.effectOn', {}, locale) : t('agentsetup.cards.effect', {}, locale),
    state.mode === 'off' ? t('agentsetup.cards.modeChange', {}, locale) : t('agentsetup.cards.modeKept', { mode: modeWord(state.mode, locale) }, locale),
    t('agentsetup.cards.identity', { principal }, locale),
    signer.state === 'active' ? t('agentsetup.cards.keyKept', { key: short(signer.keyId ?? '') }, locale) : makesKey ? t('agentsetup.cards.keyNew', { scope: safeCell(scopeId) }, locale) : t('agentsetup.cards.keyWaits', { scope: scopeId }, locale),
    ...(signer.state === 'revoked' && makesKey ? [t('agentsetup.cards.keyRevoked', { key: short(signer.keyId ?? '') }, locale)] : []),
    ...scopeLines(state, locale), ...(state.permission.mode === 'require-approval' && state.mode === 'off' ? [t('agentsetup.cards.needsApproval', {}, locale)] : []),
    ...approvalLines(state, locale), ...unregisteredLines(state, locale), ...(state.layer === 'global' && state.mode === 'off' ? [t('agentsetup.cards.sharedFile', {}, locale)] : []),
    serviceLine(state, locale), ...(stale ? [t('agentsetup.cards.staleService', {}, locale)] : []), ...(stale && makesKey ? [t('agentsetup.cards.keyAfter', {}, locale)] : []), t('agentsetup.cards.order', {}, locale), ...(state.mode === 'off' ? (state.layer === 'global' ? t('agentsetup.cards.undoGlobal', { scope: scopeId }, locale) : t('agentsetup.cards.undo', { scope: scopeId }, locale)).split('\n') : []),
    ...(!makesKey ? [] : [t('agentsetup.cards.undoKey', { scope: scopeId }, locale)])];
}
