import { ErrorRegistry, EXIT_CODES, emit, t, terminalSafeText, type DeckentError, type ConfigLoadOptions, type ExitCode, type Locale } from '#platform/index.js';
import { loginHelp, commandLocale } from '#surfaces/core/cli-kit/index.js';
import { askModelsCard, modelsConfirmOptions, modelsInteractive, modelsSinks } from './io.js';
import type { ModelCommandContext } from './context.js';

/** s3c: what the sign-in reported (the composition's result; login kind and plan only, never an account name or a token). */
export type HeadlessLoginView = Readonly<{ connection?: string; configDir: string; owned: boolean; exit: 'completed' | 'cancelled' | 'failed'; signedIn: boolean; authMethod: string | null;
  subscriptionType: string | null; statusIssue?: DeckentError; cleanupIssue?: DeckentError; followUpFailed?: true }>;
/** The interactive command's own cleanup and cleanup after a positive status both block connect. */
export const blockingLoginCleanup = (view: HeadlessLoginView) => view.signedIn || !view.statusIssue ? view.cleanupIssue : undefined;
export type HeadlessLoginHandler = (command: Readonly<{ connection: string; configDir?: string; executable?: string; sso?: boolean; loginMethod?: string }>, options: ConfigLoadOptions,
  confirm: (dir: Readonly<{ configDir: string; owned: boolean }>) => Promise<boolean>, onWait?: (active: number) => void) => Promise<HeadlessLoginView | null>;
const FLAGS = ['--connection', '--config-dir', '--executable', '--login-method', '--lang'] as const;

function parse(argv: readonly string[]) {
  const values = new Map<string, string>(); let help = false, json = false, sso = false;
  for (let index = 2; index < argv.length; index++) {
    const flag = argv[index]!;
    if (flag === '--no-color') continue;
    if ((flag === '--help' || flag === '-h') && !help) { help = true; continue; }
    if (flag === '--json' && !json) { json = true; continue; }
    if (flag === '--sso' && !sso) { sso = true; continue; }
    if (!(FLAGS as readonly string[]).includes(flag) || values.has(flag)) throw ErrorRegistry.createError('CLI_USAGE');
    const value = argv[++index]; if (!value || value.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
    values.set(flag, value);
  }
  if (!help && !values.has('--connection')) throw ErrorRegistry.createError('CLI_USAGE');
  return { help, json, sso, values };
}
/** Which login dir it is: the Brain's own, or one the person named. */
const dirLine = (dir: Readonly<{ configDir: string; owned: boolean }>, locale: Locale) => dir.owned ? t('headless.login.dirOwned', { dir: terminalSafeText(dir.configDir) }, locale)
  : t('headless.login.dirOther', { dir: terminalSafeText(dir.configDir) }, locale);
/** The sign-in's outcome in the person's words: signed in (kind and plan), not signed in, or stopped. */
/** `connecting`: the connect follows in the same window (/provider), so the signed-in line names no connect command (walk A4). */
export function renderHeadlessLogin(view: HeadlessLoginView, locale: Locale, connection: string, localDetails = false, connecting = false): string {
  const lines = [dirLine(view, locale)];
  const cleanup = blockingLoginCleanup(view);
  if (view.exit !== 'completed') lines.push(view.exit === 'cancelled' ? t('headless.login.cancelled', {}, locale) : t('headless.login.failed', {}, locale));
  else if (cleanup || view.followUpFailed) lines.push(t('error.headless.loginOutcome.completed', {}, locale));
  const login = { method: terminalSafeText(view.authMethod ?? '-'), plan: view.subscriptionType ? ` (${terminalSafeText(view.subscriptionType)})` : '', connection: terminalSafeText(connection) };
  if (view.statusIssue) lines.push(view.statusIssue.localize?.(locale).message ?? view.statusIssue.message);
  else if (!view.signedIn) lines.push(t('headless.login.notSignedIn', { connection: login.connection }, locale));
  else lines.push(view.exit === 'completed' && !cleanup
    ? connecting ? t('headless.login.signedInConnecting', login, locale) : t('headless.login.signedIn', login, locale) : t('headless.login.stillSignedIn', login, locale));
  if (cleanup) lines.push(cleanup.localize?.(locale).message ?? cleanup.message);
  const detail = localDetails && view.followUpFailed && view.statusIssue ? ErrorRegistry.localHeadlessPathDetail(view.statusIssue, locale) : undefined;
  if (detail) lines.push(detail);
  return lines.join('\n');
}

/**
 * s3c `deckent models login --connection <cli kind> [--config-dir <abs>] [--executable <abs>] [--sso]`: the person signs the subscription Brain's own
 * login dir in with the CLI's own sign-in, in this terminal. A person's terminal act: an AI tool, CI, pipe or `--json` is refused before anything is
 * read (the composition checks the terminal witness again); a card names the exact dir first. Switching account (Max, Team) = signing in again.
 */
export async function modelLoginCommand(argv: readonly string[], context: ModelCommandContext): Promise<void | ExitCode> {
  const parsed = parse(argv), locale = commandLocale(context, parsed.values.get('--lang')), sinks = modelsSinks(context);
  if (parsed.help) { emit(`${loginHelp(locale, await context.helpParams?.('headless.help.login'))}\n${t('headless.help.login.examples', {}, locale)}`, sinks); return; }
  if (!modelsInteractive(context, parsed.json)) throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: argv.slice(0, 2).join(' ') } });
  const login = context.loginHeadless;
  if (!login) throw ErrorRegistry.createError('CLI_USAGE');
  const value = (flag: string) => parsed.values.get(flag);
  const command = { connection: value('--connection')!, ...(value('--config-dir') ? { configDir: value('--config-dir')! } : {}),
    ...(value('--executable') ? { executable: value('--executable')! } : {}), ...(value('--login-method') ? { loginMethod: value('--login-method')! } : {}), ...(parsed.sso ? { sso: true } : {}) };
  const view = await login(command, { env: context.env ?? process.env }, async dir => await askModelsCard(context, locale, { title: t('headless.login.card.title', { connection: terminalSafeText(command.connection) }, locale),
    body: [dirLine(dir, locale), t('headless.login.card.what', {}, locale)],
    options: modelsConfirmOptions(locale) }) === 'apply',
  active => emit(t('headless.login.waitWorkers', { active }, locale), sinks));
  if (!view) { emit(t('headless.login.declined', {}, locale), { level: 'warning', ...sinks }); return EXIT_CODES.error; }
  // PV 2e: the CLI's own sign-in wrote to this terminal; its last line may lack a line break, so the result starts on a line of its own.
  (context.stdout ?? process.stdout).write('\n');
  emit(renderHeadlessLogin(view, locale, view.connection ?? command.connection, process.stdin.isTTY && process.stderr.isTTY), { ...sinks, ...(view.signedIn && !view.cleanupIssue ? {} : { level: 'warning' as const }) });
  return view.signedIn && view.exit === 'completed' && !view.cleanupIssue ? undefined : EXIT_CODES.error;
}
