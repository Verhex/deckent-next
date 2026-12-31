import { cliUsage, commandLocale } from '#surfaces/core/cli-kit/index.js';
import { answerRanOut, cliMode, formatDuration, requireIdPrefix, runIdsLike } from '#surfaces/core/cli-human/index.js';
import { ErrorRegistry, emit, shortId, t, type ExitCode } from '#platform/index.js';
import type { RunCommandContext } from './context.js';
import { startPermitCommand } from './start-permit.js';
import { familyScope, resolveRunId, runHumanIo } from './run-human.js';

/** `deckent permit withdraw --run` (owner 373): only a person at a terminal takes a job's permit back; the composition checks the witness again and seals it.
 * Repeating it changes nothing. */
export async function permitCommand(argv: readonly string[], context: RunCommandContext): Promise<void | ExitCode> {
  const action = argv[1], languageAt = argv.indexOf('--lang'), language = languageAt >= 0 ? argv[languageAt + 1] : undefined;
  const locale = commandLocale(context, language?.startsWith('-') ? undefined : language), usage = (flag?: string) => cliUsage('permit', action, locale, flag);
  if (action === undefined || ['draw', 'status'].includes(action) || action === 'withdraw' && !argv.includes('--run')) return startPermitCommand(argv, context, locale, usage);
  if (action !== 'withdraw') throw usage();
  const values = new Map<string, string>(); let json = false;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json') { if (json) throw usage(arg); json = true; continue; }
    if (arg === '--no-color') continue;
    if (!['--scope', '--run', '--lang'].includes(arg)) throw usage();
    const value = argv[++i]; if (values.has(arg) || !value || value.startsWith('--')) throw usage(arg); values.set(arg, value);
  }
  if (cliMode(context).mode !== 'interactive') throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: argv.slice(0, 2).join(' ') } });
  if (!context.withdrawWorkPermit) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const typed = values.get('--run'); if (!typed) throw usage('--run');
  const io = json || values.get('--scope') ? undefined : await runHumanIo(context, locale);
  let expired = false;
  const scope = await familyScope(context, { command: 'deckent permit withdraw', locale, explicit: values.get('--scope'), mutating: true, interactive: !json, ...(io ? { ask: async request => { const since = performance.now(), choice = await io.ask(request); expired = choice === null && answerRanOut(since, io.answerMs); return choice; } } : {}) });
  if (!scope) { (context.stdout ?? process.stdout).write(`${[...(expired && io ? [t('cli.permit.expired', { duration: formatDuration(io.answerMs, locale) }, locale)] : []), t('cli.permit.kept', { run: typed }, locale)].join(' ')}\n`); return 1; }
  let runId = await resolveRunId(context, scope.scopeId, typed);
  // A shortened id that names no job here is refused: its permit would stay while this says "withdrawn".
  if (runId === typed && shortId(typed) === typed && /^[0-9a-f-]+$/iu.test(typed)) runId = requireIdPrefix(typed, await runIdsLike(context, context.root ?? process.cwd(), scope.scopeId, { env: context.env ?? process.env }, typed));
  await context.withdrawWorkPermit(context.root ?? process.cwd(), { scopeId: scope.scopeId, runId }, { env: context.env ?? process.env });
  emit({ schemaVersion: 1, scopeId: scope.scopeId, runId, permit: 'withdrawn' }, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: () => t('cli.permit.withdrawn', { run: runId }, locale) });
}
