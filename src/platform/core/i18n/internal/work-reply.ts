const retryAdvice = /\/do\b|\/clear\b|resend|resubmit|retry|try (?:it )?again|new (?:request|message|turn|conversation|worker attempt)|shorter request|repeat what|replay the same|(?:yeniden|tekrar) (?:gönder|deney|denemek|planla|yolla|ilet)|yeni (?:bir )?(?:tur|konuşma|ileti|mesaj|istek)|daha kısa (?:bir )?istek|tekrarlayın/iu;
export const hasWorkRetry = (text: string) => retryAdvice.test(text)
  || text.split(/[.\n]/u).some(sentence => {
    const action = sentence.search(/send|ask|submit|plan/iu);
    return action >= 0 && /again/iu.test(sentence.slice(action));
  });

/** Terminal and the native Desktop connection share this projection. Never change a history message or a receipt. */
export function workReply() {
  let pending = '', omitted = false;
  const flush = () => {
    const text = omitted || hasWorkRetry(pending) ? '' : pending;
    pending = ''; omitted = false;
    return text;
  };
  return {
    flush,
    // A legacy model can split one instruction across deltas. Hold only post-admission presentation text.
    stream<E extends { kind: string }>(event: E, possible: boolean, emit: (item: E | { kind: 'text'; text: string }) => void) {
      if (possible && event.kind === 'text' && 'text' in event && typeof event.text === 'string') {
        if (pending.length + event.text.length > 262_144) omitted = true;
        else if (!omitted) pending += event.text;
        return;
      }
      if (event.kind === 'message' || event.kind === 'tool.started') {
        const text = flush();
        if (text) emit({ kind: 'text', text });
      }
      emit(event);
    },
    review(note: string | null, answer: string | null, command: string, check: string) {
      const unsafe = !!answer && hasWorkRetry(answer);
      if (command && note && hasWorkRetry(note)) note = null;
      if ((command && !note?.includes(command)) || (unsafe && !note)) {
        note = note && note.length + check.length < 4096 ? note + ' ' + check : check;
      }
      return { answer: unsafe ? null : answer, note };
    },
  };
}
