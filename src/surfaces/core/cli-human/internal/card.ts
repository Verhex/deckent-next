import type { Readable } from 'node:stream';
import { ErrorRegistry, personAsked, t, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { detectCliMode } from './mode.js';
import { lendHeldInput } from './input-hold.js';
import type { CardCopyLabels, DecisionArmLabels, QuestionOption } from '#surfaces/core/terminal-window/index.js';

/** Catalog feedback shared by standalone decision-card hosts. */
export function decisionArmLabels(locale: Locale): DecisionArmLabels {
  return { arming: t('terminal.decision.arming', {}, locale), ignored: t('terminal.decision.ignored', {}, locale), typedText: t('terminal.decision.typedText', {}, locale), unchosen: t('terminal.decision.unchosen', {}, locale),
      cardInput: t('terminal.decision.cardInput', {}, locale), selectedYes: t('terminal.decision.selectedYes', {}, locale), selectedNo: t('terminal.decision.selectedNo', {}, locale), selectedKey: t('terminal.decision.selectedKey', {}, locale),
      scroll: t('coding.verification.scroll', {}, locale), locked: t('terminal.decision.locked', {}, locale), revealed: t('terminal.decision.revealed', {}, locale), more: t('terminal.decision.more', {}, locale), choice: t('terminal.decision.choice', {}, locale), quick: t('terminal.decision.quick', {}, locale), resize: t('terminal.decision.resize', {}, locale) };
}

/** One answer of a CLI card (the terminal's question option): a yes/no answer declares `role` (the card shows and takes (y)/(n)); others may show a `key`. */
export type CliCardOption = QuestionOption;
/** A card: title, body lines (untrusted text is redacted and made terminal-safe), answers; `initial` preselects one (none: Enter alone answers nothing). */
export type CliCardRequest = Readonly<{ navigationOnly?: true; title: string; body?: readonly string[]; exactBody?: boolean; reviewToEnd?: true; explicitDecision?: true; recordNo?: true; diffBody?: readonly string[]; markHiddenBody?: boolean; notice?: string; options: readonly CliCardOption[]; initial?: string; hints?: string }>;
export type CliCardIo = Readonly<{ locale: Locale; stdin?: Readable & { isTTY?: boolean; setRawMode?: unknown }; stdout?: unknown; env?: NodeJS.ProcessEnv;
  /** K3: required, so no card can drop the host's effective list (undefined: the host read none, so the default). */
  agentEnvironment: readonly string[] | undefined; signal?: AbortSignal; known?: KnownSecretSnapshot }>;

/**
 * Who may be asked: both streams a real terminal with raw mode and a person at it (never an agent, CI, pipe or dumb terminal), and a card
 * with at least one answer and distinct answer ids (a card with a yes/no answer has exactly one yes and one no). Refuses with `TERMINAL_TTY_REQUIRED` / `CLI_USAGE` before anything is drawn.
 * The card view itself (terminal window + question rows, Ink) mounts after this gate; it loads lazily, never at CLI start.
 */
export function cliCardGate(request: CliCardRequest, io: CliCardIo): Readonly<{ stdin: Readable & { isTTY?: boolean }; stdout: unknown; env: NodeJS.ProcessEnv }> {
  const stdin = io.stdin ?? process.stdin, stdout = io.stdout ?? process.stdout, env = io.env ?? process.env;
  const mode = detectCliMode({ env, stdin, stdout: stdout as { isTTY?: boolean }, ...(io.agentEnvironment ? { agentEnvironment: io.agentEnvironment } : {}) });
  if (mode.mode !== 'interactive' || typeof (stdin as { setRawMode?: unknown }).setRawMode !== 'function') throw ErrorRegistry.createError('TERMINAL_TTY_REQUIRED');
  if (!request.options.length || new Set(request.options.map(option => option.id)).size !== request.options.length) throw ErrorRegistry.createError('CLI_USAGE');
  const roles = (role: 'yes' | 'no') => request.options.filter(option => option.role === role).length;
  if ((roles('yes') || roles('no')) && (roles('yes') !== 1 || roles('no') !== 1)) throw ErrorRegistry.createError('CLI_USAGE');
  return { stdin, stdout, env };
}

/** Setup and the governed CLI preselect from the same verified installation history. */
export function executionGrantDecision(history: 'never' | 'withdrawn' | 'unknown' | undefined, locale: Locale, mixed = false) {
  const initial = history === 'never' ? 'grant' : 'not-now';
  const reason = history === 'withdrawn' ? t('setup.aiExecution.withdrawn', {}, locale) : history === 'never' ? null
    : mixed ? t('policy.aiExecution.mixedHistoryUnknown', {}, locale) : t('setup.aiExecution.historyUnknown', {}, locale);
  return { initial, reason };
}

/** The words of a card's Ctrl+Y copy (`tuicopy.card.*`) for a card drawn on its own stream (a CLI card, an onboarding step). */
export function cardCopyLabels(locale: Locale): CardCopyLabels {
  return { hint: t('tuicopy.card.hint', {}, locale), sent: t('tuicopy.card.sent', {}, locale), tooLarge: t('tuicopy.card.tooLarge', {}, locale), unavailable: t('tuicopy.card.unavailable', {}, locale) };
}
/**
 * The approval answers in the terminal card's words: once, this session, always, no. `always` is never offered on a hard-floor cell,
 * whatever the caller asked for; `session`/`always` appear only when offered. No option is preselected.
 */
export function standingCardOptions(locale: Locale, offer: Readonly<{ session?: boolean; always?: boolean; hardFloor: boolean }>): readonly CliCardOption[] {
  return Object.freeze([{ id: 'once', label: t('terminal.approval.window.choice.once', {}, locale), role: 'yes' },
    ...(offer.session ? [{ id: 'session', label: t('terminal.approval.window.choice.session', {}, locale), key: 's' }] : []),
    ...(offer.always && !offer.hardFloor ? [{ id: 'always', label: t('terminal.approval.window.choice.always', {}, locale), key: 'a' }] : []),
    { id: 'no', label: t('terminal.approval.window.choice.no', {}, locale), role: 'no' }]);
}

/**
 * Ask one question on the person's terminal with the terminal's own window and question keys (↑↓, 1–9, Enter, the option letter;
 * Esc/Ctrl+C cancel; armed against keys typed before it appeared). Returns the chosen option id, or null when cancelled or aborted, so the
 * caller applies nothing. `cliCardGate` refuses first (TERMINAL_TTY_REQUIRED / CLI_USAGE). Ink loads only here, never at CLI start.
 */
export async function askCliCard(request: CliCardRequest, io: CliCardIo): Promise<string | null> {
  const { stdin, stdout, env } = cliCardGate(request, io);
  if (io.signal?.aborted) return null;
  const view = await import('./card-view.js');
  // A cancellation that landed while the view loaded fired no event the view could hear (Astra 2661 P2): never draw or wait then.
  if (io.signal?.aborted) return null;
  // A flow that holds the terminal between its cards (init) lends the input to this card and takes it back when the card closes.
  personAsked();
  const giveBack = lendHeldInput(stdin);
  try {
    return await view.mountCliCard(request, { stdin: stdin as NodeJS.ReadStream, stdout: stdout as NodeJS.WriteStream, env, locale: io.locale,
      ...(io.signal ? { signal: io.signal } : {}), ...(io.known ? { known: io.known } : {}), hints: request.hints ?? (request.explicitDecision ? (request.diffBody ? t('cli.task.deliver.keysDiff', {}, io.locale) : t('cli.task.deliver.keys', {}, io.locale)) : t('cli.human.card.hints', {}, io.locale)) });
  } finally { giveBack(); }
}
/** Whether a card asked at `since` closed because its bounded waiting time ran out, not by a key (a timer may fire a fraction of a millisecond early). */
export const answerRanOut = (since: number, waitedMs: number): boolean => Math.ceil(performance.now() - since) >= waitedMs;
// Scope picker for resolveCommandScope: `pick: request => askCliCard(request, io)`.

/** One folder permission card for project attachment and Git delivery; never authorizes the change itself. */
export function directoryPermissionCard(path: string, before: string | null, after: string | null, locale: Locale, command?: string): CliCardRequest {
  return { title: t('setup.attachment.narrowPermission', {}, locale), body: [path, t('setup.attachment.narrowPermissionScope', {}, locale),
    ...(before === null || after === null ? [] : [t('setup.attachment.narrowPermissionMode', { before, after }, locale)]),
    ...(command === undefined ? [] : [ErrorRegistry.createError('PATCH_UNSAFE', { params: { reason: 'git-directory-write', path, command }, locale }).message])], initial: 'no', options: [
    { id: 'yes', label: t('setup.window.yes', {}, locale), role: 'yes' }, { id: 'no', label: t('setup.window.no', {}, locale), role: 'no' }] };
}
