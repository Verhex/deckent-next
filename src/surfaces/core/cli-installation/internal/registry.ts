import { isCodedError, ErrorRegistry, activationLine, emit, loadConfigLanguage, resolveLocale, t, terminalSafeText } from '#platform/index.js';
import { configWriteOperation, type InitialRegistryRequest } from '#engine/index.js';
import { cliMode } from '#surfaces/core/cli-human/index.js';
import type { InstallationCommandContext } from './context.js';

export async function initRegistryCommand(argv: readonly string[], context: InstallationCommandContext) {
  const values = new Map<string, string>(), flags = new Set<string>();
  const allowed = ['--provider', '--kind', '--scope', '--pool', '--execution-slots', '--in-flight-slots', '--discovery', '--lang', '--connection'];
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i]!;
    if (['--preview', '--apply', '--json'].includes(flag) && !flags.has(flag)) { flags.add(flag); continue; }
    if (!allowed.includes(flag) || values.has(flag)) throw ErrorRegistry.createError('CLI_USAGE');
    const value = argv[++i];
    if (!value || value.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
    values.set(flag, value);
  }
  // `--discovery` is optional: without it the adapter default (`disabled`) applies; `--lang` and `--connection` (R8b: a subscription worker, no Docker) as well.
  if (allowed.filter(flag => !['--discovery', '--lang', '--connection'].includes(flag)).some(flag => !values.has(flag)) || flags.has('--preview') === flags.has('--apply') || !context.initializeNativeCodingRegistry) throw ErrorRegistry.createError('CLI_USAGE');
  // alpha.55.1: `--apply` writes the protected `admission` root — a person's act at a terminal, refused off one before anything is read.
  if (flags.has('--apply') && cliMode(context, flags.has('--json')).mode !== 'interactive') throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: configWriteOperation('set', 'admission') } });
  const root = context.root ?? process.cwd(), env = context.env ?? process.env;
  const locale = resolveLocale(values.get('--lang'), env, await loadConfigLanguage(root, { env })); context.onLocale?.(locale);
  const input = { schemaVersion: 1 as const, scopeId: values.get('--scope')!, provider: values.get('--provider')!, kind: values.get('--kind')!,
    poolId: values.get('--pool')!, executionSlots: Number(values.get('--execution-slots')), inFlightSlots: Number(values.get('--in-flight-slots')),
    ...(values.has('--discovery') ? { discovery: values.get('--discovery') as InitialRegistryRequest['discovery'] } : {}), ...(values.has('--connection') ? { connection: values.get('--connection')! } : {}), apply: flags.has('--apply') };
  let result;
  try { result = await context.initializeNativeCodingRegistry(root, input, { env, heal: false }); }
  catch (error) {
    if (isCodedError(error, 'EXECUTION_NOT_CONFIGURED') && error.params?.['reason'] === 'git-missing')
      throw ErrorRegistry.createError(error.code, { cause: error, locale, suggestion: t('setup.execution.gitMissingNext', {}, locale) });
    if (!input.apply && isCodedError(error, 'INITIAL_REGISTRY_EXISTS')) {
      emit({ schemaVersion: 1, status: 'exists' }, { json: flags.has('--json'), ...(context.stdout ? { stdout: context.stdout } : {}),
        render: () => t('cli.init.registry.exists', {}, locale) }); return;
    }
    throw error;
  }
  // Acceptance walk A3 (E8): the next step names this scope, and a pool that is already set up is said, not offered again (a read-only pool preview).
  const pool = result.status !== 'preview' && context.installConfiguredExecutionPool ? await context.installConfiguredExecutionPool(root, input.scopeId, false).catch(() => null) : null;
  const next = pool?.status === 'current' && pool.configured ? t('cli.init.pool.current', { pool: terminalSafeText(pool.configured.poolId), execution: pool.configured.capacity.executionSlots,
    inFlight: pool.configured.capacity.inFlightSlots }, locale) : t('cli.init.registry.nextPool', { scope: terminalSafeText(input.scopeId) }, locale);
  // Acceptance walk A3 (E13): a person's terminal gets a short summary; `--json` and a non-TTY stdout keep the full record unchanged.
  const tty = ((context.stdout ?? process.stdout) as { isTTY?: boolean }).isTTY === true;
  emit({ schemaVersion: result.schemaVersion, status: result.status, profile: result.profile, kind: result.kind,
    registry: result.registry, expect: result.expect, write: result.write, ...(result.execution ? { execution: result.execution } : {}), ...(result.workerActivation ? { workerActivation: result.workerActivation } : {}) }, { json: flags.has('--json'),
    ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}),
    render: value => `${value.status === 'preview' ? t('cli.init.registry.preview', {}, locale) : value.status === 'current' ? t('cli.init.registry.current', { next }, locale) : t('cli.init.registry.applied', { next }, locale)}\n${value.execution ? `${t('setup.execution.connectionSettings', { git: value.execution.git.gitExecutable }, locale)}\n` : ''}${value.workerActivation && value.workerActivation.status !== 'written' && value.workerActivation.status !== 'present' ? `${activationLine(value.workerActivation, locale)}\n` : ''}${tty ? t('cli.init.registry.summary', { kind: terminalSafeText(value.kind.kind), profile: terminalSafeText(`${value.profile.id}@${value.profile.version}`) }, locale) : JSON.stringify(value, null, 2)}` });
}
