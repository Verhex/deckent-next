import { ErrorRegistry, emit, redactSensitive, reportFatal, t, terminalSafeText, type Locale } from '#platform/index.js';
import { askCliCard, cliMode, scopeLister } from '#surfaces/core/cli-human/index.js';
import { initCommand } from '#surfaces/core/cli-installation/index.js';
import { offerTarget } from '#surfaces/core/cli-kit/index.js';
import type { CommandContext } from './kernel-commands.js';
import { relative, sep } from 'node:path';
import { offerAttachedSession } from './session-offer.js';

export async function reportSetupCancellation(context: CommandContext, locale: Locale): Promise<1> {
  await reportFatal(ErrorRegistry.createError('CLI_INSTALLATION_MISSING'), { ...context, locale });
  return 1;
}

export function reportAttachmentCancellation(context: CommandContext, locale: Locale, scopeId: string): 1 {
  const cleanedScope = terminalSafeText(scopeId);
  const message = cleanedScope === scopeId && redactSensitive(cleanedScope) === scopeId
    ? t('setup.attachment.cancelled', { scope: scopeId }, locale)
    : t('setup.attachment.cancelled.originalScope', {}, locale);
  emit(message, { level: 'warning', ...(context.stderr ? { stderr: context.stderr } : {}) });
  return 1;
}

const code = (error: unknown) => (error as { code?: unknown } | null)?.code;
/** The J2d answer: only a missing policy file means "no installation here"; an installation with no scope to read keeps its own error. */
async function installationMissing(context: CommandContext, root: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return scopeLister(context, root, { env })().then(() => false, (error: unknown) => code(error) === 'CLI_INSTALLATION_MISSING');
}

/**
 * I-S5 (owner D8): a terminal launch (`deckent`, `deckent --full-access`, `deckent terminal`) stopped with no scope (`refusal`). In a folder with no installation, a person on a real terminal is asked once
 * whether to start the guided setup; anyone else (pipe, AI agent, CI, dumb terminal) and an installation without a scope get `refusal` unchanged.
 * The card writes nothing. Yes runs `deckent init` itself (the setup window owns the terminal only after the card unmounted and stdin paused), then
 * the terminal starts again on the configuration as it is now; No, Esc or a still missing scope give the human answer naming `deckent init`.
 * `language`: the call's own `--lang`, which the guided setup keeps (`deckent --lang en` runs `deckent init --lang en`).
 */
export async function offerSetup(refusal: unknown, context: CommandContext, locale: Locale,
  launch: (context: CommandContext) => Promise<import('#platform/index.js').ExitCode | void>, language?: string) {
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, stdin = context.stdin ?? process.stdin;
  if (cliMode(context).reason !== 'tty' || !(await installationMissing(context, root, env))) throw refusal;
  const attachment = await offerAttachedSession(context, locale, launch);
  if (attachment !== null) return attachment;
  const target = offerTarget(context.rootResolution?.found ?? false, context.rootResolution?.gitTop ?? null, root);
  const answer = await askCliCard({ title: t('setup.offer.title', {}, locale), body: [t('setup.offer.folder', { path: terminalSafeText(target) }, locale), t('setup.offer.body', {}, locale), t('setup.session.registerHint', {}, locale)],
    options: [{ id: 'yes', label: target === root ? t('setup.window.yes', {}, locale) : t('setup.offer.recommended', { path: terminalSafeText(target) }, locale), role: 'yes' },
      ...(target === root ? [] : [{ id: 'here', label: t('setup.offer.here', { path: terminalSafeText(root) }, locale), key: 'h' }]),
      { id: 'no', label: t('setup.window.no', {}, locale), role: 'no' }], initial: 'yes' },
  { locale, env, stdin, ...(context.stdout ? { stdout: context.stdout } : {}), agentEnvironment: context.agentEnvironment,
    ...(context.signal ? { signal: context.signal } : {}) });
  stdin.pause();
  if (answer !== 'yes' && answer !== 'here') return 'cancelled' as const;
  const chosen = answer === 'here' ? root : target;
  const selected = { ...context, root: chosen, rootResolution: { root: chosen, folder: relative(chosen, root).split(sep).join('/'), found: false, gitTop: null } };
  const status = await initCommand(['init', ...(language ? ['--lang', language] : [])], selected);
  if (status !== undefined && status !== 0) return status;
  // The terminal reads the configuration again; the card is never offered twice in one call. Its input reads stdin as a fresh process has it:
  // flowing (an explicitly paused stream never starts again for a new 'data' reader), paused again when the terminal does not open.
  stdin.resume();
  return launch(selected).catch(async (error: unknown) => {
    stdin.pause();
    if (code(error) === 'TERMINAL_SCOPE_REQUIRED' && await installationMissing(selected, chosen, env)) throw ErrorRegistry.createError('CLI_INSTALLATION_MISSING');
    throw error;
  });
}
