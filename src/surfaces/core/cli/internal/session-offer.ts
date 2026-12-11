import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { projectAttachmentOfferSchema } from '#domain/index.js';
import { ErrorRegistry, isCodedError, redactSensitive, reportFatal, t, terminalSafeText, type ExitCode, type Locale } from '#platform/index.js';
import { askCliCard } from '#surfaces/core/cli-human/index.js';
import { shellIdentity } from '#surfaces/core/cli-kit/index.js';
import type { CommandContext } from './kernel-commands.js';

/** The existing question card owns input until the typed attach settles; no credential or policy writer lives here. */
export async function offerAttachedSession(context: CommandContext, locale: Locale,
  launch: (context: CommandContext) => Promise<ExitCode | void>): Promise<ExitCode | void | { readonly cancelledAttachmentScope: string } | null> {
  if (!context.projectAttachment) return null;
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, stdin = context.stdin ?? process.stdin;
  const options = { env, heal: false }, scopeId = randomUUID();
  const offer = projectAttachmentOfferSchema.parse(await context.projectAttachment(root, { action: 'offer', scopeId }, options));
  if (offer.kind === 'none') return null;
  // Walk B4 F10: one provider with its models, not the provider repeated before each model.
  const byProvider = new Map<string, string[]>();
  for (const row of offer.preparation.connections) byProvider.set(row.reference.providerId, [...byProvider.get(row.reference.providerId) ?? [], row.reference.modelId]);
  const connections = [...byProvider].map(([provider, models]) => `${provider}: ${models.join(', ')}`).join('; ');
  const billing = { subscription: t('billing.subscription', {}, locale), metered: t('billing.metered', {}, locale), local: t('billing.local', {}, locale) };
  const costs = [...new Set(offer.preparation.connections.map(row => billing[row.billing]))].join(', ');
  // Walk A5 #13 / A6 #2: the new scope's id is a generated UUID; the card names it with the folder it is for, since every command uses the id.
  const answer = await askCliCard({ title: t('setup.session.title', {}, locale), body: [
    t('setup.session.body', { path: terminalSafeText(offer.path), scope: t('setup.session.newScope', { id: terminalSafeText(offer.scopeId), name: terminalSafeText(basename(offer.path)) }, locale),
      connections: terminalSafeText(connections || t('setup.session.noConnection', {}, locale)), costs: terminalSafeText(costs || t('setup.session.noConnection', {}, locale)),
      writeRoot: terminalSafeText(offer.writeRoot) }, locale)],
    options: [{ id: 'yes', label: t('setup.window.yes', {}, locale), role: 'yes' }, { id: 'no', label: t('setup.window.no', {}, locale), role: 'no' }], initial: 'no' },
  { locale, env, stdin, ...(context.stdout ? { stdout: context.stdout } : {}), agentEnvironment: context.agentEnvironment,
    ...(context.signal ? { signal: context.signal } : {}) });
  stdin.pause();
  if (answer !== 'yes') return { cancelledAttachmentScope: offer.scopeId };
  let result: unknown;
  try {
    result = await context.projectAttachment(root, { action: 'apply', scopeId: offer.scopeId, expect: offer.planDigest, commandId: randomUUID() }, options);
  } catch (error) {
    if (!isCodedError(error, 'PROJECT_ATTACHMENT_INCOMPLETE')) throw error;
  }
  if ((result as { status?: unknown } | null)?.status !== 'attached') {
    // reportFatal masks the composed message; a scope that cleaning or masking would alter is not offered as a command argument.
    const composed = t('setup.session.attachmentIncomplete', { scope: shellIdentity(offer.scopeId) }, locale);
    const message = terminalSafeText(offer.scopeId) === offer.scopeId && redactSensitive(composed) === composed
      ? composed : t('setup.session.attachmentIncomplete.originalScope', {}, locale);
    await reportFatal(ErrorRegistry.createError('PROJECT_ATTACHMENT_INCOMPLETE', { message, locale }), { ...context, locale });
    return 1;
  }
  stdin.resume();
  return launch({ ...context, root: offer.path, rootResolution: { root: offer.path, folder: '', found: true, gitTop: context.rootResolution?.gitTop ?? null } }).catch((error: unknown) => {
    stdin.pause();
    throw error;
  });
}
