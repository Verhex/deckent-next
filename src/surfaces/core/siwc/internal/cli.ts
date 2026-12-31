import { ErrorRegistry, EXIT_CODES, emit, flagWords, globalConfigOptions, getConfigFieldDefault, loadConfig, shellCommand, t, type ExitCode } from '#platform/index.js';
import { cliMode, askCliCard, resolveCommandScope, scopeLister, type CliCardRequest } from '#surfaces/core/cli-human/index.js';
import { commandLocale, readFlagWord, storeReviewText, type CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import type { SiwcHandler, SiwcRequest } from './port.js';
type KeyInput = NodeJS.ReadableStream & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (on: boolean) => unknown };
/** The browser wait, like the terminal window: Esc or Ctrl+C aborts it (the adapter closes its loopback listener before any write); the person's
 * cancel is null (a plain cancellation line, exit non-zero), never an error. An arrow key's escape sequence is not a lone Esc. */
async function cancellable<T>(stdin: KeyInput, signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const stop = new AbortController(), raw = Boolean(stdin.isTTY && stdin.setRawMode), wasRaw = stdin.isRaw === true;
  const onData = (chunk: Buffer | string) => { const text = chunk.toString(); if (text === '\u001b' || text.includes('\u0003')) stop.abort(); };
  const onSigint = () => stop.abort();
  if (raw) { stdin.setRawMode!(true); stdin.on('data', onData); stdin.resume(); }
  process.on('SIGINT', onSigint);
  try { return await run(AbortSignal.any([signal, stop.signal])); }
  catch (error) { if (stop.signal.aborted) return null; throw error; }
  finally { process.off('SIGINT', onSigint); if (raw) { stdin.off('data', onData); stdin.setRawMode!(wasRaw); stdin.pause(); } }
}
const VALUED = ['--connection', '--scope', '--connection-id', '--delegate', '--command-id', '--lang'];
/** Person TTY only. JSON/MCP/AI never receives an authorization URL or account label. */
export async function siwcCliCommand(argv: readonly string[], context: CliBaseContext & Parameters<typeof scopeLister>[0], handler: SiwcHandler): Promise<void | ExitCode> {
  const locale = commandLocale(context);
  const sinks = { ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) };
  const cancelled = () => { emit(t('siwc.cancelled', {}, locale), { level: 'warning', ...sinks }); return EXIT_CODES.error; };
  if (argv.includes('--help') || argv.includes('-h')) { emit(t('siwc.help', {}, locale), sinks); return; }
  if (cliMode(context, argv.includes('--json')).mode !== 'interactive') throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: 'models.login' } });
  const flags = new Map<string, string>();
  for (let i = 2; i < argv.length; i++) {
    const { flag: key, inline } = readFlagWord(argv[i]!, VALUED);
    if (key === '--new-account' && !flags.has(key)) { flags.set(key, 'true'); continue; }
    const value = inline ?? argv[++i];
    if (!VALUED.includes(key) || !value || inline === undefined && value.startsWith('--') || flags.has(key)) throw ErrorRegistry.createError('CLI_USAGE');
    flags.set(key, value);
  }
  const newAccount = flags.has('--new-account'), commandId = flags.get('--command-id');
  if (newAccount && (flags.has('--connection-id') || commandId) || commandId && argv[1] !== 'connect') throw ErrorRegistry.createError('CLI_USAGE');
  // Selected before anything is shown: every card below answers for this folder, and the application refuses another one that took its path.
  const root = context.root ?? process.cwd(), { env } = await globalConfigOptions({ env: context.env ?? process.env }), config = await loadConfig(root, { env, heal: false, secretResolver: async () => undefined });
  const deadline = AbortSignal.timeout(config.approvals.sessionTtlMs ?? getConfigFieldDefault('approvals').sessionTtlMs);
  const signal = AbortSignal.any([deadline, ...(context.signal ? [context.signal] : [])]), keys = (context.stdin ?? process.stdin) as KeyInput;
  const ask = (request: CliCardRequest) => askCliCard(request, { locale, env, signal, ...(context.stdin ? { stdin: context.stdin } : {}),
    ...(context.stdout ? { stdout: context.stdout } : {}), agentEnvironment: context.agentEnvironment });
  const configured = (config['terminal'] as { scopeId?: unknown } | undefined)?.scopeId;
  const scope = await resolveCommandScope({ command: `deckent models ${argv[1]}`, locale, explicit: flags.get('--scope'),
    configured: typeof configured === 'string' ? configured : undefined, mutating: true, interactive: true,
    listScopes: () => scopeLister(context, root, { env })().catch(() => []), pick: ask });
  if (!scope) return;
  const scopeId = scope.scopeId;
  const connectionId = flags.get('--connection-id'), operation = argv[1] as SiwcRequest['operation'];
  if (operation !== 'logout' && await context.reviewStore?.(root, scopeId, { env }, async review => {
    const card = storeReviewText(review, locale);
    return await ask({ title: card.title, body: [card.target, ...card.guide, card.warning],
      options: [{ id: 'no', role: 'no', label: t('siwc.card.cancel', {}, locale) }, { id: 'yes', role: 'yes', label: t('cli.admin.card.apply', {}, locale) }] }) === 'yes';
  }) === 'cancelled') return cancelled();
  if (operation === 'logout' || operation === 'login' && !newAccount) {
    if (await ask({ title: (operation === 'logout' ? t('siwc.revoke.title', {}, locale) : t('siwc.card.title', {}, locale)), body: [t('siwc.privacy.body', {}, locale)],
      options: [{ id: 'no', label: t('siwc.card.cancel', {}, locale) }, { id: 'yes', label: t('siwc.card.continue', {}, locale) }], initial: 'no' }) !== 'yes') return;
    const result = await cancellable(keys, signal, waiting => handler(root, { operation, scopeId, ...(connectionId ? { connectionId } : {}) }, { env },
      { signal: waiting, fallback: url => emit(`${t('siwc.browser.fallback', {}, locale)}\n${url}`, sinks) }));
    if (!result) return cancelled();
    emit(result.remoteRevocation === 'unconfirmed' ? t('siwc.revoke.unconfirmed', {}, locale) : operation === 'logout' ? t('siwc.revoke.done', {}, locale) : t('siwc.welcome.body', {}, locale), sinks); return;
  }
  if (operation !== 'connect' && !(operation === 'login' && newAccount)) throw ErrorRegistry.createError('CLI_USAGE');
  const explicitClasses = flags.get('--delegate')?.split(',').filter(Boolean);
  if (explicitClasses?.some(value => value !== 'ai' && value !== 'system')) throw ErrorRegistry.createError('CLI_USAGE');
  const background = await ask({ title: t('siwc.card.title', {}, locale), body: [t('siwc.card.body', {}, locale), t('siwc.privacy.body', {}, locale), t('siwc.card.connectedAppOnly', {}, locale), t('siwc.card.background', {}, locale)],
    options: [{ id: 'no', label: t('siwc.card.onlyTyping', {}, locale) }, { id: 'yes', label: t('siwc.card.backgroundYes', {}, locale) }], initial: explicitClasses?.length ? 'yes' : 'no' });
  if (background === null) return;
  const prepared = await handler(root, { operation: 'prepare', scopeId }, { env });
  const api = await ask({ title: t('siwc.card.apiQuestion', {}, locale), body: [t('siwc.card.apiCost', {}, locale)], options: [{ id: 'no', label: t('siwc.card.apiOff', {}, locale) },
    ...(prepared.apiTargets ?? []).map((row, index) => ({ id: String(index), label: row.id }))], initial: 'no' });
  if (api === null) return;
  const target = api === 'no' ? null : prepared.apiTargets?.[Number(api)];
  if (api !== 'no' && !target) throw ErrorRegistry.createError('CLI_USAGE');
  emit(t('siwc.browser.waiting', { seconds: 0 }, locale), sinks);
  const delegate = background === 'yes' ? (explicitClasses ?? ['ai', 'system']) as ('ai' | 'system')[] : [];
  const result = await cancellable(keys, signal, waiting => handler(root, { operation: 'connect', scopeId, ...(newAccount ? { newAccount: true } : {}), ...(connectionId ? { connectionId } : {}), ...(commandId ? { commandId } : {}), delegate, apiContinuation: target?.reference ?? null },
    { env }, { signal: waiting, fallback: url => emit(`${t('siwc.browser.fallback', {}, locale)}\n${url}`, sinks) }));
  if (!result) return cancelled();
  if (result.models?.status !== 'approval-pending') { emit(t('siwc.welcome.ready', {}, locale), sinks); return; }
  const account = connectionId ?? result.connectionId;
  emit(`${t('siwc.card.approvalPending', {}, locale)}\n${t('siwc.card.approvalResume', { command: shellCommand(['deckent', 'models', 'connect', ...flagWords('--scope', scopeId), '--connection', flags.get('--connection')!,
    ...(account ? ['--connection-id', account] : []), ...(delegate.length ? ['--delegate', delegate.join(',')] : []), ...flagWords('--command-id', result.models.commandId)]) }, locale)}`, sinks);
}
