import { DeckentError, ErrorRegistry, emit, getConfigKnownSecrets, loadConfig, t, type ConfigLoadOptions, type Locale, type OutputSink } from '#platform/index.js';
import { askCliCard, type CliCardIo } from './card.js';
import { cliRecordText } from './table.js';
import { verificationSummary } from './verification-summary.js';

type InitialVerification = Readonly<{ scopeId: string; digest: string; explicitFlag: boolean }>;
export type VerificationInputHandler = (root: string, options: ConfigLoadOptions, locale: Locale,
  confirm: (proposal: string) => Promise<boolean>, initial?: InitialVerification) => Promise<'applied' | 'declined' | 'current'>;

/** One exact proposal and one protected writer. Only the setup wizard preselects Yes. */
export async function reviewVerificationInput(approve: VerificationInputHandler | undefined, root: string, io: CliCardIo, initial?: InitialVerification) {
  if (!approve) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const { locale, env = process.env } = io, stdout = (io.stdout ?? process.stdout) as OutputSink;
  return approve(root, { env }, locale, async proposal => {
    const config = await loadConfig(root, { env, heal: false, force: true }), known = getConfigKnownSecrets(config);
    if (cliRecordText(proposal, known) !== proposal) {
      emit(t('coding.verification.hidden', {}, locale), { stdout }); return false;
    }
    const timeout = AbortSignal.timeout(config.approvals.sessionTtlMs);
    const signal = AbortSignal.any([timeout, ...(io.signal ? [io.signal] : [])]);
    const body = [t('coding.verification.body', {}, locale), ...verificationSummary(proposal, locale), t('coding.verification.details', {}, locale), ...proposal.split('\n')];
    if (initial?.explicitFlag) {
      return emit(body.join('\n'), { stdout }) && !signal.aborted;
    }
    const answer = await askCliCard({ title: t('coding.verification.title', {}, locale), exactBody: true,
      ...(initial ? { initial: 'yes', reviewToEnd: true } : { explicitDecision: true }), body, options: [
        { id: 'yes', role: 'yes', label: t('setup.window.yes', {}, locale) }, { id: 'no', role: 'no', label: t('setup.window.no', {}, locale) }] },
    { ...io, known, signal });
    if (timeout.aborted && signal.reason === timeout.reason) emit(t('coding.verification.expired', {}, locale), { stdout });
    return answer === 'yes' && !signal.aborted;
  }, initial);
}

/** The first template stands even when verification is deferred or refused. Keep the next command visible after setup. */
export async function offerSetupVerification(approve: VerificationInputHandler | undefined, root: string, io: CliCardIo, scopeId: string, digest: string) {
  const later = t('coding.verification.later', {}, io.locale);
  try {
    const status = await reviewVerificationInput(approve, root, io, { scopeId, digest, explicitFlag: false });
    return status === 'declined' ? later : t('coding.verification.saved', {}, io.locale);
  } catch (error) {
    return [error instanceof DeckentError ? error.message : '', later].filter(Boolean).join(' ');
  }
}
