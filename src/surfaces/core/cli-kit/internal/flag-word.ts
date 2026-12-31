/** One argument read as a flag. `--flag=value` carries its value inline, the only form in which a value may start with `-`; it is read for `valued`
 * flags only, so any other argument stays whole and the command refuses it by name. */
export function readFlagWord(word: string, valued: readonly string[]): { readonly flag: string; readonly inline?: string } {
  const at = word.indexOf('='), flag = word.slice(0, at);
  return at > 0 && valued.includes(flag) ? { flag, inline: word.slice(at + 1) } : { flag: word };
}
