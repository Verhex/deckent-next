import { randomUUID } from 'node:crypto';
import { ErrorRegistry, EXIT_CODES, emit, isCodedError, messageText, t, type ConfigLoadOptions, type ExitCode, type Locale } from '#platform/index.js';
import { safeCell, scopeNotice, type CliCardRequest, type ScopeResolution } from '#surfaces/core/cli-human/index.js';
import { sinksOf } from '#surfaces/core/cli-approval/index.js';
import type { AgentsCommandContext } from './context.js';
import type { FirstPackageState, PackageMember, ScorecardResult, ScorecardState } from './setup-port.js';

/** `deckent agents setup` (owner 384): three cards — trust the publisher, install the package, keep scorecards in shadow. Every run reads the state
 * first and asks only what is left, so an interrupted setup goes on with the same command. */
export const SETUP_STEPS = ['trust', 'package', 'scorecards'] as const;
export type SetupStep = typeof SETUP_STEPS[number];
interface Io { readonly root: string; readonly options: ConfigLoadOptions; readonly locale: Locale; readonly scope: ScopeResolution; readonly ask: (request: CliCardRequest) => Promise<string | null> }
/** A card whose facts changed while it was open is shown again with the new ones, at most this often in one run. */
const CARD_ROUNDS = 3;
type StepEnd = 'done' | 'declined' | 'stopped';

const short = (keyId: string) => keyId.slice(0, 12);
const unavailable = (scopeId: string): FirstPackageState => ({ schemaVersion: 1, scopeId, state: 'unavailable', package: null, members: [], conflicts: [], previewDigest: null });
const workLabel = (id: string, locale: Locale) => id === 'small' ? t('agentsetup.work.small', {}, locale) : id === 'feature' ? t('agentsetup.work.feature', {}, locale) : safeCell(id);
function memberLine(member: PackageMember, locale: Locale): string {
  const values = { id: safeCell(member.id), purpose: safeCell(messageText(member.purposeKey, locale) ?? member.id) };
  if (member.kind === 'skill') return t('agentsetup.member.skill', values, locale);
  return member.availability === 'waits-reviewer-step' ? t('agentsetup.member.waitsReviewer', values, locale) : member.availability === 'waits-walker-step' ? t('agentsetup.member.waitsWalker', values, locale)
    : t('agentsetup.member.ready', { ...values, work: member.workClasses.map(id => workLabel(id, locale)).join(', ') || '-' }, locale);
}
const packageFacts = (pkg: FirstPackageState) => ({ name: safeCell(pkg.package?.publisher.name ?? '-'), key: pkg.package?.publisher.keyId ?? '-', short: short(pkg.package?.publisher.keyId ?? '-'),
  package: safeCell(pkg.package?.id ?? '-'), version: safeCell(pkg.package?.version ?? '-'), scope: pkg.scopeId });
/** One thing that stands in the way, `<kind>/<id>` as the package port names it. */
function conflictLine(conflict: string, locale: Locale): string {
  const cut = conflict.indexOf('/'), kind = conflict.slice(0, Math.max(0, cut)), id = safeCell(conflict.slice(cut + 1));
  if (kind === 'agent') return t('agentsetup.conflict.agent', { id }, locale);
  if (kind === 'skill') return t('agentsetup.conflict.skill', { id }, locale);
  if (kind === 'package') return t('agentsetup.conflict.package', { id }, locale);
  if (kind === 'work-class') return t('agentsetup.conflict.workClass', { id }, locale);
  return kind === 'signer' ? t('agentsetup.conflict.signer', { id: short(id) }, locale) : safeCell(conflict);
}
/** What the package's state means and the one thing to do next. */
function packageLines(pkg: FirstPackageState, locale: Locale): string[] {
  const facts = packageFacts(pkg);
  if (pkg.state === 'unavailable') return t('agentsetup.package.unavailable', facts, locale).split('\n');
  if (pkg.state === 'invalid') return [t('agentsetup.package.invalid', facts, locale)];
  if (pkg.state === 'conflict') return [t('agentsetup.package.conflict', {}, locale), ...pkg.conflicts.map(row => conflictLine(row, locale)), t('agentsetup.package.conflictSee', facts, locale)];
  if (pkg.state === 'revoked') return t('agentsetup.package.revoked', facts, locale).split('\n');
  if (pkg.state === 'untrusted') return [t('agentsetup.package.untrusted', facts, locale)];
  if (pkg.state === 'ready') return [t('agentsetup.package.ready', facts, locale)];
  return [t('agentsetup.package.installed', facts, locale), ...pkg.members.filter(member => member.kind === 'agent').map(member => memberLine(member, locale))];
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
    ...(silent.length ? [t('agentsetup.cards.silentScopes', { scopes: names(silent) }, locale)] : []),
    ...(state.scopes.some(row => row.scopeId === state.scopeId) ? [] : [t('agentsetup.cards.scopeNotRun', { scope: safeCell(state.scopeId) }, locale)])];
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
  if (state.status === 'blocked') return blockedLine(state, locale);
  if (state.status === 'needed') return state.signer.state === 'active' && state.mode !== 'off' ? t('agentsetup.cards.restartLeft', {}, locale)
    : state.signer.state === 'active' || state.mode !== 'off' ? t('agentsetup.cards.half', { key: state.signer.state === 'active' ? t('agentsetup.word.present', {}, locale) : t('agentsetup.word.missing', {}, locale), mode }, locale) : t('agentsetup.cards.off', {}, locale);
  if (state.status === 'service-stopped') return t('agentsetup.cards.serviceStopped', { mode }, locale);
  if (state.status === 'service-pending') return `${t('agentsetup.cards.servicePending', { mode }, locale)} ${serviceLine(state, locale)}`;
  if (!state.scopes.some(row => row.scopeId === state.scopeId)) return t('agentsetup.cards.scopeNotRun', { scope: safeCell(state.scopeId) }, locale);
  return state.status === 'recording' ? t('agentsetup.cards.recording', { mode }, locale) : t('agentsetup.cards.waiting', { mode }, locale);
}
/** The closing summary and `--status`: what is there, what waits and the next step. */
function summary(pkg: FirstPackageState, cards: ScorecardState | null, scopeId: string, locale: Locale, packageSaid = false): string {
  const left = ['untrusted', 'ready'].includes(pkg.state) || cards?.status === 'needed';
  return [...(packageSaid ? [] : packageLines(pkg, locale)), cards ? scorecardLine(cards, locale) : t('agentsetup.cards.unavailable', {}, locale),
    ...(left ? [t('agentsetup.next.setup', { scope: scopeId }, locale)] : pkg.state === 'installed' ? [t('agentsetup.next.work', {}, locale)] : [])].join('\n');
}

export async function setupCommand(args: { readonly status: boolean; readonly json: boolean; readonly step?: SetupStep }, context: AgentsCommandContext, io: Io): Promise<void | ExitCode> {
  const { locale, scope, root, options } = io, sinks = sinksOf(context), scopeId = scope.scopeId, say = (lines: readonly string[]) => emit(lines.join('\n'), sinks);
  const inspect = async () => await context.agentPackage?.inspect(root, scopeId, options) ?? unavailable(scopeId);
  const inspectCards = async () => await context.scorecards?.inspect(root, scopeId, options) ?? null;
  let pkg = await inspect();
  if (args.status) {
    const cards = await inspectCards();
    if (args.json) emit({ schemaVersion: 1, scopeId, package: pkg, scorecards: cards }, { ...sinks, json: true }); else say([scopeNotice(scope, locale), summary(pkg, cards, scopeId, locale)]);
    return;
  }
  say([scopeNotice(scope, locale)]);
  const wanted = (step: SetupStep) => args.step === undefined || args.step === step;
  const card = async (title: string, body: readonly string[]) => await io.ask({ title, body, reviewToEnd: true, options: [{ id: 'apply', label: t('agentsetup.card.yes', {}, locale), role: 'yes' },
    { id: 'cancel', label: t('agentsetup.card.no', {}, locale), role: 'no' }] }) === 'apply';
  const skipped = () => emit(t('agentsetup.skipped', {}, locale), { level: 'warning', ...sinks });
  /** One package decision. An error is settled by reading again: done after all, changed (a new card) or the error itself. */
  const decide = async (from: FirstPackageState['state'], title: string, body: () => readonly string[], act: 'trust' | 'install', needs: () => string): Promise<StepEnd> => {
    for (let round = 0; round < CARD_ROUNDS && pkg.state === from && pkg.previewDigest; round++) {
      if (!await card(title, body())) { skipped(); return 'declined'; }
      const shown = pkg.previewDigest;
      try { pkg = await context.agentPackage![act](root, { scopeId, commandId: randomUUID(), previewDigest: shown }, options); }
      catch (error) {
        if (isCodedError(error, 'POLICY_DENIED')) emit(needs(), { level: 'warning', ...sinks });
        pkg = await inspect().catch(() => { throw error; });
        if (pkg.state === from && pkg.previewDigest === shown) throw error;
        if (pkg.state === from) emit(t('agentsetup.changed', {}, locale), { level: 'warning', ...sinks });
      }
    }
    return pkg.state === from ? 'stopped' : 'done';
  };
  const ends: StepEnd[] = [];
  if (wanted('trust') && pkg.state === 'untrusted') ends.push(await decide('untrusted', t('agentsetup.trust.title', {}, locale), () => t('agentsetup.trust.body', packageFacts(pkg), locale).split('\n'), 'trust',
    () => t('agentsetup.trust.needs', { scope: safeCell(scopeId) }, locale)));
  if (wanted('package') && pkg.state === 'ready') ends.push(await decide('ready', t('agentsetup.install.title', {}, locale), () => [...t('agentsetup.install.head', packageFacts(pkg), locale).split('\n'),
    ...pkg.members.map(member => memberLine(member, locale)), ...t('agentsetup.install.effect', { ...packageFacts(pkg), agent: pkg.members.find(member => member.kind === 'agent' && member.availability === 'ready')?.id ?? '-' }, locale).split('\n')], 'install',
    () => t('agentsetup.install.needs', { scope: safeCell(scopeId) }, locale)));
  // A package nobody can install now is said once, before the scorecards card.
  const closed = args.step !== 'scorecards' && ['unavailable', 'invalid', 'conflict', 'revoked'].includes(pkg.state);
  if (closed) say(packageLines(pkg, locale));
  if ((closed && pkg.state !== 'unavailable') || (args.step === 'package' && pkg.state === 'untrusted')) ends.push('stopped');
  let cards = await inspectCards();
  if (wanted('scorecards') && cards) {
    if (cards.status === 'blocked') ends.push('stopped');
    for (let round = 0; round < CARD_ROUNDS && cards.status === 'needed'; round++) {
      if (!await card(t('agentsetup.cards.title', {}, locale), scorecardCard(cards, locale))) { skipped(); ends.push('declined'); break; }
      if (cards.service.state === 'ready') say([t('agentsetup.cards.applying', {}, locale)]);
      const result: ScorecardResult = await context.scorecards!.apply(root, { scopeId, commandId: randomUUID(), previewDigest: cards.previewDigest }, options);
      cards = result.state;
      const did = [...(result.did.key ? [t('agentsetup.did.key', {}, locale)] : []), ...(result.did.mode ? [t('agentsetup.did.mode', {}, locale)] : []), ...(result.did.restart ? [t('agentsetup.did.restart', {}, locale)] : [])];
      if (did.length) say(did);
      if (result.outcome === 'failed') { say([t('agentsetup.cards.partial', { scope: scopeId }, locale)]); throw result.failure; }
      if (result.outcome === 'approval-pending') { say([t('agentsetup.cards.approval', { id: result.approvalId ?? '-', scope: scopeId }, locale)]); ends.push('stopped'); break; }
      if (result.outcome === 'changed') emit(t('agentsetup.changed', {}, locale), { level: 'warning', ...sinks }); else break;
    }
  } else if (args.step === 'scorecards' && !cards) throw ErrorRegistry.createError('AGENT_CATALOG_UNAVAILABLE');
  say([summary(pkg, cards, scopeId, locale, closed)]);
  return ends.some(end => end !== 'done') ? EXIT_CODES.error : undefined;
}
function scorecardCard(state: ScorecardState, locale: Locale): string[] {
  const { signer, scopeId } = state, principal = safeCell(`${signer.principal.issuer}:${signer.principal.subject}`);
  return [state.mode === 'on' ? t('agentsetup.cards.effectOn', {}, locale) : t('agentsetup.cards.effect', {}, locale),
    state.mode === 'off' ? t('agentsetup.cards.modeChange', {}, locale) : t('agentsetup.cards.modeKept', { mode: modeWord(state.mode, locale) }, locale),
    t('agentsetup.cards.identity', { principal }, locale),
    signer.state === 'active' ? t('agentsetup.cards.keyKept', { key: short(signer.keyId ?? '') }, locale) : t('agentsetup.cards.keyNew', { scope: safeCell(scopeId) }, locale),
    ...(signer.state === 'revoked' ? [t('agentsetup.cards.keyRevoked', { key: short(signer.keyId ?? '') }, locale)] : []),
    ...scopeLines(state, locale), ...(state.permission.mode === 'require-approval' && state.mode === 'off' ? [t('agentsetup.cards.needsApproval', {}, locale)] : []),
    serviceLine(state, locale), t('agentsetup.cards.order', {}, locale), ...(state.mode === 'off' ? t('agentsetup.cards.undo', { scope: scopeId }, locale).split('\n') : []),
    ...(signer.state === 'active' ? [] : [t('agentsetup.cards.undoKey', { scope: scopeId }, locale)])];
}
