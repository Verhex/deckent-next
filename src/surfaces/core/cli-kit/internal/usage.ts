import { ErrorRegistry, t, type Locale } from '#platform/index.js';
import { hasCliAction } from './command-catalog.js';

/** Only protocol command/flag names belong in diagnostics, never supplied values. */
export function cliUsage(family: 'run' | 'task' | 'do' | 'permit', action: string | undefined, locale: Locale, flag?: string) {
  // L-HELP J1b: the one catalog decides which action names a usage error may echo (no second hand-kept action list).
  return ErrorRegistry.createError('CLI_USAGE', { locale, params: {
    command: `deckent ${family}${action && hasCliAction(family, action) ? ` ${action}` : ''}`,
    usage: family === 'do' ? t('cli.help.do', {}, locale) : family === 'run' ? t('cli.help.run', {}, locale) : family === 'permit' ? t('cli.help.permit', {}, locale) : t('cli.help.task', {}, locale),
    ...(flag ? { flag } : {}),
  } });
}
