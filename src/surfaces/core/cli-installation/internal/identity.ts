import { ErrorRegistry, emit, loadConfigLanguage, resolveLocale, t, type Locale } from '#platform/index.js';
import type { RebindAdmission } from '#engine/index.js';
import type { InstallationIdentityChoice } from '#domain/index.js';
import type { InstallationCommandContext } from './context.js';

/** Explicit local recovery in the existing init family; never inferred from a default or a prompt timeout. */
export async function identityCommand(argv: readonly string[], context: InstallationCommandContext): Promise<void> {
  let choice: InstallationIdentityChoice | undefined, language: string | undefined, json = false;
  for (let index = 2; index < argv.length; index++) {
    const flag = argv[index];
    if ((flag === '--keep' || flag === '--new') && choice === undefined) choice = flag === '--keep' ? 'keep' : 'new';
    else if (flag === '--json' && !json) json = true;
    else if (flag === '--no-color') continue;
    else if (flag === '--lang' && language === undefined) {
      language = argv[++index];
      if (!language || language.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
    } else throw ErrorRegistry.createError('CLI_USAGE');
  }
  const root = context.root ?? process.cwd(), options = { ...(context.env ? { env: context.env } : {}), heal: false };
  const locale = resolveLocale(language, context.env, await loadConfigLanguage(root, options)); context.onLocale?.(locale);
  if (!choice) {
    if (!context.loadInstallationIdentity) throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
    const observed = await context.loadInstallationIdentity(root, options);
    if (observed.status !== 'available') throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
    emit(observed, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: () => t('cli.identity.healthy', { id: observed.value.installationId }, locale) }); return;
  }
  if (!context.resolveInstallationIdentity) throw ErrorRegistry.createError('CLI_USAGE');
  const result = await context.resolveInstallationIdentity(root, choice, options);
  emit(result, { json, ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}),
    render: value => t('cli.identity.resolved', { previous: value.previousInstallationId, current: value.installationId,
      choice: value.choice === 'keep' ? t('cli.identity.keep', {}, locale) : t('cli.identity.new', {}, locale) }, locale)
      + (value.targetVerified ? `\n${t('cli.identity.basis.verifiedMove', {}, locale)}` : value.basis ? `\n${basisText(value.basis, locale)}` : '')
      + (value.permitsClosed ? `\n${t('cli.identity.permits', {}, locale)}` : '')
      + (value.auditIncomplete ? `\n${t('cli.identity.auditIncomplete', {}, locale)}` : '')
      + (value.attachmentRecordsUnreconciled ? `\n${t('cli.identity.attachmentsUnreconciled', {}, locale)}` : '') + `\n${t('cli.identity.catalog', {}, locale)}` });
}

function basisText(basis: RebindAdmission['basis'], locale: Locale) {
  switch (basis) {
    case 'open-class': return t('cli.identity.basis.open-class', {}, locale);
    case 'human-tty': return t('cli.identity.basis.human-tty', {}, locale);
    case 'ai-policy': return t('cli.identity.basis.ai-policy', {}, locale);
    case 'macos-plain': return t('cli.identity.basis.macos-plain', {}, locale);
  }
}
