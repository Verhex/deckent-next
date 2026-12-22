import { shellCommand, t, type Locale, type ConfigLoadOptions } from '#platform/index.js';
import type { CliCardRequest } from './card.js';

export interface TargetPermissionHost {
  allowAdoptionTarget?: (root: string, options: ConfigLoadOptions, ref: string, scopeId: string, confirm: (changesDefault: boolean) => Promise<boolean>,
    retry?: { commandId: string; expect: string | null }) => Promise<Readonly<{ status: 'missing' | 'declined' | 'allowed' } | { status: 'pending'; id: string; commandId: string; expect: string | null }>>;
}
export type TargetPermission = (ref: string, scopeId: string, confirm: (changesDefault: boolean) => Promise<boolean>) =>
  ReturnType<NonNullable<TargetPermissionHost['allowAdoptionTarget']>>;

/** The same explicit card in the delivery window, task menu and standalone CLI. */
export async function requestTargetPermission(allow: TargetPermission, ref: string, scopeId: string, locale: Locale,
  ask: (card: CliCardRequest) => Promise<boolean>, delivery?: string) {
  const result = await allow(ref, scopeId, changesDefault => ask({
    title: t('terminal.delivery.allowTitle', { ref }, locale), explicitDecision: true, exactBody: true,
    body: [ref, t('terminal.delivery.allowEffect', {}, locale), ...(changesDefault ? [t('terminal.delivery.allowDefault', {}, locale)] : [])],
    hints: t('terminal.delivery.allowKeys', {}, locale),
    options: [{ id: 'yes', role: 'yes', label: t('cli.task.menu.yes', {}, locale) }, { id: 'no', role: 'no', label: t('cli.task.menu.no', {}, locale) }],
  }));
  const command = shellCommand(['deckent', 'config', 'allow-target', ref, '--scope', scopeId]);
  const note = result.status === 'missing' ? t('terminal.delivery.allowMissing', { ref, command,
    create: shellCommand(['git', 'branch', '--', ref.slice('refs/heads/'.length), ...(delivery ? [delivery + '^'] : [])]) }, locale)
    : result.status === 'pending' ? t('terminal.delivery.allowPending', { id: result.id, command: command + ' ' + shellCommand(['--command-id', result.commandId, '--expect', result.expect ?? 'absent']) }, locale)
    : result.status === 'allowed' ? t('terminal.delivery.allowed', { ref }, locale) : t('terminal.delivery.allowDeclined', {}, locale);
  return { allowed: result.status === 'allowed', note };
}
