import { t } from './t.js';
import { LOCALES, type Locale } from './types.js';

/** Earlier v34 services appended a localized /do line after errors or empty answers, even on replay. */
export function workReplayNote(note: string | null, possibleWrite: boolean, language?: Locale): string | null {
  if (!note) return note;
  for (const locale of LOCALES) {
    const restart = t('agent.turn.outcome.legacyRestart', {}, locale);
    const offset = note.indexOf(restart);
    if (offset >= 0) return note.slice(0, offset) + t('agent.turn.outcome.restart', {}, language);
    if (note === t('agent.turn.outcome.restart', {}, locale)) return t('agent.turn.outcome.restart', {}, language);
    if (!possibleWrite) continue;
    for (const key of ['brain.sameTurn.refusedDo', 'brain.sameTurn.declinedDo'] as const) {
      const marker = t(key, { request: '' }, locale);
      if (note.startsWith(marker)) return null;
      const at = note.lastIndexOf(`\n${marker}`);
      if (at >= 0) return note.slice(0, at);
    }
  }
  return note;
}

/** Preserve the stored diagnosis while correcting obsolete headless instructions in the reader's language. */
export function headlessReplayNote(storedNote: string, toolCalls: number, language?: Locale): string {
  const corrections = new Set<string>();
  for (const locale of LOCALES) {
    if (storedNote.includes(t('headless.chat.legacyCreditsAdvice', {}, locale)))
      corrections.add(t('error.HEADLESS_CREDITS_REQUIRED', {}, language));
    if (toolCalls > 0) {
      const quota = t('headless.chat.quotaFallback', {}, locale);
      const checkEffects = t('headless.chat.quotaAfterTools', {}, locale);
      if (storedNote.includes(quota) && !storedNote.includes(`${checkEffects} ${quota}`))
        corrections.add(`${t('headless.chat.quotaAfterTools', {}, language)} ${t('headless.chat.quotaFallback', {}, language)}`);
    }
    if (storedNote.includes(t('headless.agent.legacySurfaceStopped', {}, locale)) || storedNote.includes(t('headless.agent.legacyGuardStopped', {}, locale)))
      corrections.add(t('headless.agent.surfaceStopped', {}, language));
  }
  if (!corrections.size) return storedNote;
  return [t('agent.turn.outcome.replaySavedNote', { note: storedNote }, language),
    ...Array.from(corrections, correction => t('agent.turn.outcome.replayCorrection', { correction }, language))].join('\n');
}
