import { t } from './t.js';
import { LOCALES, type Locale } from './types.js';

/** Only these diagnoses can reach a person after possible admission. Never interpolate a provider or host message here. */
const workCauses = {
  readRefused: 'agent.work.readRefused', accepted: 'agent.work.accepted', notStarted: 'agent.work.notStarted', admission: 'agent.work.admission', unreachable: 'agent.work.unreachable', summary: 'agent.work.summary',
  excerpt: 'agent.work.excerpt', context: 'agent.work.context', delivery: 'agent.work.delivery', output: 'agent.work.output',
  empty: 'agent.work.empty', cancelled: 'agent.work.cancelled', stopped: 'agent.work.stopped', restart: 'agent.work.restart',
  interrupted: 'agent.work.interrupted', notice: 'agent.work.notice', limit: 'agent.turn.outcome.toolCallLimit',
  offline: 'agent.turn.reason.offline', 'provider-quota': 'agent.turn.reason.provider-quota', 'provider-error': 'agent.turn.reason.provider-error',
  'login-required': 'agent.turn.reason.login-required', unknown: 'agent.turn.reason.unknown', settlement: 'agent.turn.failure.toolSettlementUnknown',
  credits: 'error.HEADLESS_CREDITS_REQUIRED', audit: 'agent.work.audit',
} as const;
type Cause = keyof typeof workCauses;
export function turnCauseText(cause: Cause, language?: Locale): string {
  return t(workCauses[cause], {}, language);
}
export function workTurnNote(cause: Cause, command: string | undefined, language?: Locale, uncertain = false, recovered = false): string {
  const check = command ? t('agent.work.check', { command }, language) : t('agent.work.checkRecords', {}, language);
  const admission = uncertain ? 'admission' : recovered ? 'accepted' : null;
  const diagnosis = admission && cause === 'admission' ? admission : cause;
  const note = [admission && admission !== diagnosis ? turnCauseText(admission, language) : null,
    turnCauseText(diagnosis, language), check].filter(Boolean).join(' ');
  // An optional diagnosis must never displace the last recovery reference.
  return note.length <= 4096 ? note : check;
}

// Used only for historical service notes, never for model output.
const retryAdvice = /\/do\b|\/clear\b|resend|resubmit|retry|try (?:it )?again|new (?:request|message|turn|conversation|worker attempt)|shorter request|repeat what|replay the same|(?:yeniden|tekrar) (?:gönder|deney|denemek|planla|yolla|ilet)|yeni (?:bir )?(?:tur|konuşma|ileti|mesaj|istek)|daha kısa (?:bir )?istek|tekrarlayın/iu;
const hasWorkRetry = (text: string) => retryAdvice.test(text)
  || text.split(/[.\n]/u).some(sentence => {
    const action = sentence.search(/send|ask|submit|plan/iu);
    return action >= 0 && /again/iu.test(sentence.slice(action));
  });

/** v34 recorded prose, sometimes with an appended /do step. Read both languages without changing the receipt. */
export function workReplayNote(note: string | null, possibleWrite: boolean, language?: Locale, readOnly = false): string | null {
  if (!note || !possibleWrite) return note;
  // v34 replay carries no tool names. Only a complete read receipt set earns this exact catalog sentence.
  for (const locale of LOCALES) {
    if (readOnly && note.includes(t('error.OPENAI_CHAT_UNREACHABLE', {}, locale)))
      return t('agent.turn.outcome.readRetry', {}, language);
  }
  for (const locale of LOCALES) {
    for (const key of ['brain.sameTurn.refusedDo', 'brain.sameTurn.declinedDo', 'brain.sameTurn.refusedHere', 'brain.sameTurn.declinedHere', 'brain.sameTurn.partlyHere'] as const) {
      const marker = t(key, { request: '' }, locale);
      if (note.startsWith(marker)) return null;
      const at = note.indexOf(`\n${marker}`);
      if (at >= 0) note = note.slice(0, at);
    }
  }
  const stored = note;
  const command = stored.match(/\bpropose-work-[a-f0-9]{40}\b/gu)?.join(', ');
  // Older terminals derive retry advice from the diagnostic token alone.
  if (/\((?:rate-limit|limit-reached)\)\)/u.test(stored)) return workTurnNote('provider-quota', command, language);
  for (const locale of LOCALES) {
    const has = (key: Parameters<typeof t>[0]) => stored.includes(t(key, {}, locale));
    if (has('agent.turn.outcome.legacyRestart') || has('agent.turn.outcome.restart') || has('agent.work.restart'))
      return workTurnNote('restart', command, language);
    if (has('error.RUN_PROPOSAL_OUTCOME_UNKNOWN')) return workTurnNote('admission', command, language);
    if (has('error.OPENAI_CHAT_UNREACHABLE')) return workTurnNote('unreachable', command, language);
    if (has('headless.chat.legacyCreditsAdvice') || has('headless.chat.quotaFallback')) {
      const warning = has('agent.turn.failure.toolSettlementUnknown') ? t('agent.turn.failure.toolSettlementUnknown', {}, language) + ' ' : '';
      return warning + workTurnNote(has('headless.chat.legacyCreditsAdvice') ? 'credits' : 'provider-quota', command, language);
    }
    const advice = t('agent.turn.outcome.compactionFailed', {}, locale).split('{summary}').at(-1);
    if (advice && stored.includes(advice)) return workTurnNote('summary', command, language);
  }
  // Older notes may combine multiple diagnoses or be truncated inside the advice.
  return hasWorkRetry(stored) ? workTurnNote('interrupted', command, language) : note;
}

/** Preserve the stored diagnosis while correcting obsolete headless instructions in the reader's language. */
export function headlessReplayNote(storedNote: string, language?: Locale): string {
  const corrections = new Set<string>();
  for (const locale of LOCALES) {
    if (storedNote.includes(t('headless.chat.legacyCreditsAdvice', {}, locale)))
      corrections.add(t('error.HEADLESS_CREDITS_REQUIRED', {}, language));
    if (storedNote.includes(t('headless.agent.legacySurfaceStopped', {}, locale)) || storedNote.includes(t('headless.agent.legacyGuardStopped', {}, locale)))
      corrections.add(t('headless.agent.surfaceStopped', {}, language));
  }
  if (!corrections.size) return storedNote;
  return [t('agent.turn.outcome.replaySavedNote', { note: storedNote }, language),
    ...Array.from(corrections, correction => t('agent.turn.outcome.replayCorrection', { correction }, language))].join('\n');
}
