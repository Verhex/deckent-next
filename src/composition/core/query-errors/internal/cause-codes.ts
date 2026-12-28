const PLAIN_CLASSES: ReadonlySet<string> = new Set(['TypeError', 'RangeError', 'SyntaxError', 'AggregateError', 'SqliteError']);
/** What a typed failure came from, for the service log and a failed journey: the codes of its cause chain, never a message, a path or an arbitrary name. */
export function errorCauseCodes(error: unknown): string {
  const codes: string[] = [];
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    const { code, errcode } = current as { code?: unknown; errcode?: unknown };
    const name = typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/u.test(code) ? code : PLAIN_CLASSES.has(current.name) ? current.name : 'Error';
    codes.push(Number.isSafeInteger(errcode) ? `${name}(${String(errcode)})` : name);
  }
  return codes.join(' < ');
}
