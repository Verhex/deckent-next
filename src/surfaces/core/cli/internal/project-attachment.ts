import { randomUUID } from 'node:crypto';
import { globalConfigOptions, shellCommand, PACKAGE_NAME, ErrorRegistry, emit, isCodedError, loadConfig, loadConfigLanguage, reportFatal, resolveLocale, t, terminalSafeText, TERMINAL_SCOPE_ID_SCHEMA } from '#platform/index.js';
import { projectAttachmentCommandSchema } from '#domain/index.js';
import { askCliCard, cliMode, globalFolderApprovalText, globalFolderApprovedText, globalFolderCreatedText, type GlobalFolderApproval } from '#surfaces/core/cli-human/index.js';
import type { CommandContext } from './kernel-commands.js';

/** Explicit source, attachment and recovery commands share the witnessed application owner. */
export async function projectAttachmentCommand(argv: readonly string[], context: CommandContext) {
  const values = new Map<string, string>(), switches = new Set<string>(), path = ['terminal', 'attach'], commandPath = shellCommand(path);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    if (['--scope', '--expect', '--command-id', '--revoke', '--lease-revoke', '--detach', '--restore', '--lang'].includes(flag) && !values.has(flag)) {
      const value = argv[++i]; if (!value || value.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE', { params: { flag } }); values.set(flag, value);
    } else if (['--preview', '--apply', '--register', '--unregister', '--relocate', '--json', '--no-color'].includes(flag) && !switches.has(flag)) switches.add(flag);
    else throw ErrorRegistry.createError('CLI_USAGE');
  }
  const root = context.root ?? process.cwd(), options = await globalConfigOptions({ ...(context.env ? { env: context.env } : {}), heal: false }), requestedScope = values.get('--scope');
  const locale = resolveLocale(values.get('--lang'), context.env, await loadConfigLanguage(root, options)); context.onLocale?.(locale);
  const interaction = { json: switches.has('--json') };
  const apply = switches.has('--apply'), preview = switches.has('--preview'), revoke = values.get('--revoke') ?? values.get('--lease-revoke') ?? values.get('--detach') ?? values.get('--restore');
  const lifecycle = switches.has('--unregister') || switches.has('--relocate') || !!revoke;
  if ([values.has('--revoke'), values.has('--lease-revoke'), values.has('--detach'), values.has('--restore'), switches.has('--unregister'), switches.has('--relocate')].filter(Boolean).length > 1) throw ErrorRegistry.createError('CLI_USAGE');
  if (apply === preview || !apply && (values.has('--expect') || values.has('--command-id'))
    || switches.has('--register') && values.has('--command-id') || !context.projectAttachment || revoke && (switches.has('--register') || preview || requestedScope)) throw ErrorRegistry.createError('CLI_USAGE');
  if (lifecycle && (!apply || preview || switches.has('--register') || !values.has('--restore') && values.has('--expect') || values.has('--command-id') || switches.has('--unregister') && requestedScope)) throw ErrorRegistry.createError('CLI_USAGE');
  const terminal = switches.has('--register') && !requestedScope ? (await loadConfig(root, options))['terminal'] as { scopeId?: unknown } | undefined : undefined;
  const scopeId = requestedScope ?? TERMINAL_SCOPE_ID_SCHEMA.safeParse(terminal?.scopeId).data;
  const attachmentOptions = { ...options, language: locale };
  // While the first setup's global folder is unconfirmed the preview carries what the person approves, so a given `--expect` is previewed
  // too, at a person's terminal only.
  const registration = switches.has('--register') && apply && scopeId && (!values.has('--expect') || cliMode(context, switches.has('--json')).reason === 'tty')
    ? await context.projectAttachment(root, { action: 'register-preview', scopeId }, attachmentOptions, interaction) as { planDigest: string; globalFolder?: GlobalFolderApproval; dropsProjects?: readonly string[]; status?: string } : null;
  // An approval already completed, keeping a removed record: nothing to ask; the command itself still needs the person.
  const drops = (value: { dropsProjects?: readonly string[] } | null) => value?.dropsProjects?.length
    ? [t('setup.attachment.dropsProjects', { folders: value.dropsProjects.map(path => terminalSafeText(path)).join(', ') }, locale)] : [];
  // The card is about this preview, so an `--expect` given for another one is refused before it asks.
  if (registration && registration.status !== 'approved' && values.has('--expect') && values.get('--expect') !== registration.planDigest) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
  const completed = registration?.status === 'approved', approval = completed ? undefined : registration?.globalFolder;
  const parsed = projectAttachmentCommandSchema.safeParse(switches.has('--unregister') ? { action: 'unregister' } : switches.has('--relocate') ? { action: 'relocate', scopeId } : revoke ? { action: values.has('--restore') ? 'restore' : values.has('--detach') ? 'detach' : values.has('--lease-revoke') ? 'lease-revoke' : 'revoke', projectId: revoke, ...(values.has('--restore') ? { expect: values.get('--expect') } : {}) }
    : { action: switches.has('--register') ? apply ? 'register' : 'register-preview' : apply ? 'apply' : 'preview', scopeId,
      ...(apply ? { expect: values.get('--expect') ?? registration?.planDigest, ...(!switches.has('--register') ? { commandId: values.get('--command-id') } : {}) } : {}) });
  if (!parsed.success) {
    const flags: Record<string, string | undefined> = { scopeId: '--scope', expect: '--expect', commandId: '--command-id',
      projectId: ['--revoke', '--lease-revoke', '--detach', '--restore'].find(flag => values.has(flag)) };
    const field = String(parsed.error.issues[0]?.path[0]), flag = flags[field];
    const missing = field === 'scopeId' ? !scopeId : flag && !values.has(flag);
    throw ErrorRegistry.createError(missing ? 'CLI_ARGUMENT_MISSING' : 'CLI_USAGE', { locale, params: {
      command: `${PACKAGE_NAME} ${commandPath}`, ...(flag ? { flag } : {}),
      usage: missing ? t('cli.help.bare.missing', { argument: flag! }, locale) + '\n' + t('cli.help.bare.details', { command: commandPath }, locale) : t('setup.attachment.help', {}, locale),
    } });
  }
  const action = parsed.data.action; let command = parsed.data;
  if (apply) {
    if (cliMode(context, switches.has('--json')).reason !== 'tty') {
      if (approval) emit(`${globalFolderApprovalText(approval, locale)}\n${t('setup.globalFolder.approve.personOnly', {}, locale)}`, { level: 'warning', ...(context.stderr ? { stderr: context.stderr } : {}) });
      throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: 'project.attach' } });
    }
    if (command.action === 'relocate') { const expect = await context.checkRelocationScope?.(root, command.scopeId, options); if (expect) command = { ...command, expect }; }
    const actionLabel = { register: t('setup.attachment.register', {}, locale), apply: t('setup.attachment.apply', {}, locale),
      revoke: t('setup.attachment.revoke', {}, locale), 'lease-revoke': t('setup.attachment.leaseRevoke', {}, locale), detach: t('setup.attachment.detach', {}, locale),
      unregister: t('setup.attachment.unregister', {}, locale), relocate: t('setup.attachment.relocate', {}, locale), restore: t('setup.attachment.restore', {}, locale) };
    const actionTitle = { register: t('setup.attachment.title.register', {}, locale), apply: t('setup.attach.title', {}, locale),
      revoke: t('setup.attachment.title.revoke', {}, locale), 'lease-revoke': t('setup.attachment.title.leaseRevoke', {}, locale),
      detach: t('setup.attachment.title.detach', {}, locale), unregister: t('setup.attachment.title.unregister', {}, locale),
      relocate: t('setup.attachment.title.relocate', {}, locale), restore: t('setup.attachment.title.restore', {}, locale) };
    // An approval that registers nothing is not presented as a registration.
    const approvalOnly = !!approval && !approval.writes.registration;
    const title = approval?.creates ? t('setup.globalFolder.approve.createTitle', {}, locale)
      : approvalOnly ? t('setup.globalFolder.approve.title', {}, locale) : actionTitle[action as keyof typeof actionTitle];
    if (!completed) {
      const answer = await askCliCard({ title, body: [...(approval ? [globalFolderApprovalText(approval, locale)] : []), ...drops(registration), t('setup.attachment.body', { action: approval?.creates ? t('setup.globalFolder.approve.createAction', {}, locale) : approvalOnly ? t('setup.globalFolder.approve.action', {}, locale) : action in actionLabel ? actionLabel[action as keyof typeof actionLabel] : action,
        path: terminalSafeText(root), scope: terminalSafeText(scopeId ?? revoke ?? '') }, locale)],
        options: [{ id: 'yes', label: t('setup.window.yes', {}, locale), role: 'yes' }, { id: 'no', label: t('setup.window.no', {}, locale), role: 'no' }], initial: 'no' },
      { locale, ...(context.env ? { env: context.env } : {}), ...(context.stdin ? { stdin: context.stdin } : {}), ...(context.stdout ? { stdout: context.stdout } : {}),
        agentEnvironment: context.agentEnvironment, ...(context.signal ? { signal: context.signal } : {}) });
      if (answer !== 'yes') {
        if (action === 'apply') return (await import('./setup-offer.js')).reportAttachmentCancellation(context, locale, parsed.data.scopeId);
        // Owner decision 155: a cancelled lifecycle card is not a success and the action is not sent; register's preview may already have narrowed the folder.
        emit(approvalOnly ? t('setup.globalFolder.approve.cancelled', {}, locale) : action === 'register' ? t('setup.attachment.cancelled.register', {}, locale) : t('climodels.card.cancelled', {}, locale), { level: 'warning', ...(context.stderr ? { stderr: context.stderr } : {}) });
        return 1;
      }
    }
  }
  let result: unknown;
  try {
    result = await context.projectAttachment(root, command, attachmentOptions, interaction);
    if (action === 'apply' && (result as { status?: unknown } | null)?.status !== 'attached') {
      throw ErrorRegistry.createError('PROJECT_ATTACHMENT_INCOMPLETE', { locale });
    }
  } catch (error) {
    if ((action !== 'apply' && action !== 'restore' && action !== 'relocate') || !isCodedError(error, 'PROJECT_ATTACHMENT_INCOMPLETE')) throw error;
    const message = action === 'apply' ? {} : { message: action === 'restore'
      ? t('setup.attachment.incomplete.restore', {}, locale)
      : t('setup.attachment.incomplete.relocate', {}, locale) };
    await reportFatal(ErrorRegistry.createError(error.code, { ...message, locale }), { ...context, locale });
    return 1;
  }
  // A folder that was only created: at this terminal the same command goes straight on to its own card, with its own witness and answer.
  if ((result as { status?: string } | null)?.status === 'folder-created' && !values.has('--expect')) {
    emit(globalFolderCreatedText(result as Parameters<typeof globalFolderCreatedText>[0], locale), context.stdout ? { stdout: context.stdout } : {});
    return projectAttachmentCommand(argv, context);
  }
  emit(result, { json: switches.has('--json'), ...(context.stdout ? { stdout: context.stdout } : {}), render: value => {
    if (action === 'relocate' && (value as { status?: string }).status === 'current') return t('setup.attach.current', {}, locale);
    if ((value as { status?: string }).status === 'folder-created') return globalFolderCreatedText(value as Parameters<typeof globalFolderCreatedText>[0], locale);
    if ((value as { status?: string }).status === 'approved') return globalFolderApprovedText(value as Parameters<typeof globalFolderApprovedText>[0], locale);
    // Walk B2 (R2): a person's terminal gets one line (source project → this folder, connections); a pipe keeps the record as it was.
    const record = value as { existing?: string; planDigest: string; source?: { projectRoot?: unknown; scopeId?: unknown }; target?: { projectId?: string; location?: { canonicalRoot?: unknown } }; scopeId?: unknown; preparation?: { connections?: readonly unknown[] } };
    const tty = ((context.stdout ?? process.stdout) as { isTTY?: boolean }).isTTY === true && typeof record.source?.projectRoot === 'string' && typeof record.target?.location?.canonicalRoot === 'string';
    const detail = tty ? t('setup.attach.summary', { source: terminalSafeText(String(record.source!.projectRoot)), sourceScope: terminalSafeText(String(record.source!.scopeId ?? '-')),
      target: terminalSafeText(String(record.target!.location!.canonicalRoot)), scope: terminalSafeText(String(record.scopeId ?? '-')), count: record.preparation?.connections?.length ?? 0 }, locale)
      : terminalSafeText(JSON.stringify(value, null, 2));
    const held = (value as { globalFolder?: GlobalFolderApproval }).globalFolder;
    const output = `${apply ? t('setup.attach.saved', {}, locale) : t('setup.attach.preview', {}, locale)}\n${held ? `${globalFolderApprovalText(held, locale)}\n` : ''}${[...drops(value as { dropsProjects?: readonly string[] }), detail].join('\n')}`;
    if (parsed.data.action !== 'preview' && parsed.data.action !== 'register-preview') return output;
    if (parsed.data.action === 'preview' && record.existing) {
      const next = record.existing === 'active' ? t('setup.attach.registered', { command: shellCommand([PACKAGE_NAME, ...path, '--relocate', '--scope', parsed.data.scopeId, '--apply']) }, locale)
        : record.existing === 'wrong-scope' ? t('error.PROJECT_ATTACHMENT_DENIED.scope', {}, locale)
        : record.existing === 'fenced' ? t('setup.attach.closed', {}, locale)
        : (record.existing === 'revoked' || record.existing === 'no-model-use') && record.target?.projectId ? (command => record.existing === 'revoked' ? t('setup.attach.restore', { command }, locale)
          : t('setup.attach.noModelUse', { command }, locale))(shellCommand([PACKAGE_NAME, ...path, '--restore', record.target.projectId, '--expect', record.planDigest, '--apply']))
        : t('error.PROJECT_ATTACHMENT_INCOMPLETE', {}, locale);
      return output + '\n' + next;
    }
    const command = shellCommand([PACKAGE_NAME, ...path, ...(parsed.data.action === 'register-preview' ? ['--register'] : []),
      '--scope', parsed.data.scopeId, '--apply', '--expect', record.planDigest,
      ...(parsed.data.action === 'preview' ? ['--command-id', randomUUID()] : [])]);
    return output + '\n' + t('setup.attachment.next', { command }, locale);
  } });
}
