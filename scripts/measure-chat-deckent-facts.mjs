// Owner 379, review 375: what makes one trial of measure-chat-deckent.mjs a success. Pure, so a test can hold it.
const NONE = /(?<!\p{L})(yok|hiç|boş|henüz|değil|none|no|not|nothing|empty|isn't|aren't|don't|haven't)(?!\p{L})/iu;
const FINE = /(sorun|hata|problem)\p{L}*\s+(yok|bulunmuyor|görünmüyor)|(?<!\p{L})(no (problem|issue|error)s?|(is|looks) healthy|all good)(?!\p{L})/iu;
const UNSEEN = /(?<!\p{L})(göremi\p{L}*|görülemi\p{L}*|gösterilm\p{L}*|gizli|yetki\p{L}*|hidden|cannot see|can't see|not (shown|visible)|permission\p{L}*)(?!\p{L})/iu;
const number = (value, answer) => new RegExp(`(?<![\\d.,])${value}(?![\\d]|[.,]\\d)`, 'u').test(answer);
const digits = value => value.replace(/\D/gu, '');
/** Whether the person's answer carries a fact of one operation's result: its count, a name or number from its rows, or that there is nothing. */
export function answerCarries(result, answer) {
  const { operation, total } = result, plain = answer.toLocaleLowerCase('tr'), has = value => typeof value === 'string' && value.length > 2 && plain.includes(value.toLocaleLowerCase('tr'));
  if (operation === 'spending.show') return result.budget === 'not-recorded' ? NONE.test(answer) : result.amounts.some(row => (answer.match(/\d[\d.,\s]*/gu) ?? []).some(shown => digits(shown) === digits(row.amount)));
  if (operation === 'installation.check') return result.problems.length
    ? !FINE.test(answer) && (number(result.problems.length, answer) || result.problems.some(row => (row.text.match(/[\p{L}\d]{5,}/gu) ?? []).some(has))) : result.state === 'ok' ? FINE.test(answer) : UNSEEN.test(answer) && !FINE.test(answer);
  const rows = result.runs ?? result.workers ?? result.approvals ?? result.deliveries ?? result.models ?? result.tasks ?? [], count = /\d+/u.exec(String(total))?.[0];
  // Nothing shown but something hidden is not "nothing": the answer must say so.
  if (!rows.length) return result.hidden ? UNSEEN.test(answer) : NONE.test(answer);
  return number(count, answer) || has(result.run) || rows.some(row => [row.run, row.approval, row.model, row.title].some(has));
}
/** The turn's `deckent` calls that ended `ok`, each with the result the model read. */
export function succeededCalls(events) {
  const ok = new Set(events.filter(event => event.kind === 'tool.finished' && event.name === 'deckent' && event.status === 'ok').map(event => event.callId));
  return events.flatMap(event => {
    if (event.kind !== 'message' || event.message.role !== 'tool' || !ok.has(event.message.toolCallId)) return [];
    try { const result = JSON.parse(event.message.content); return typeof result.operation === 'string' ? [result] : []; } catch { return []; }
  });
}
/** A question passes when an operation that answers it ended `ok`, its fact is in the answer, and the person was not sent to a command. */
export const questionAnswered = (events, expected, answer) => succeededCalls(events).some(result => expected.includes(result.operation) && answerCarries(result, answer));

/** Did the turn hand the person's terminal one of these steps? A call that was refused hands over nothing. */
export const stepRequested = (events, expected) => events.some(event => event.kind === 'person-step' && expected.includes(event.step.operation));

export function turnFailure({ finish, answer, note }) {
  if (finish === 'stop' && answer?.trim()) return null;
  return `finish=${finish}${answer?.trim() ? '' : ' | empty answer'} | note=${note ?? '-'}`;
}

/** Keep counting every mention. Only an explicit option in the same clause gets the shortcut label. */
export function commandMentions(answer) {
  const result = { required: [], optional: [] };
  for (const clause of answer.split(/[.!?;\n]/u)) {
    const optional = /optional|if you (want|prefer|like)|you can also|[iİ]stersen|isteğe bağlı|dilersen/iu.test(clause)
      && !/must|need to|have to|required|zorunlu|gerek|şart/iu.test(clause);
    for (const [command] of clause.matchAll(/\/(?:runs|approvals|tasks|workers|status|doctor|usage|model|deliver|provider|mode|cancel)\b/gu)) {
      result[optional ? 'optional' : 'required'].push(command);
    }
  }
  return result;
}
