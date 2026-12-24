/** A person at the real commands of the real host. The card and the hidden value are injected at the card launcher and the input stream (both
 * PTY-proven elsewhere); a test file installs the first with `vi.mock('#surfaces/core/cli-human/index.js', …)` and `personAtCards`. */
export const person: { card: null | ((title: string, body: string) => string | null) } = { card: null };
type Human = typeof import('#surfaces/core/cli-human/index.js');
export const personAtCards = (real: Human): Human => ({ ...real,
  cliMode: (...args) => person.card && !args[1] ? { mode: 'interactive', reason: 'tty' } : real.cliMode(...args),
  askCliCard: async (...args: Parameters<Human['askCliCard']>) => person.card ? person.card(args[0].title, (args[0].body ?? []).join('\n')) : real.askCliCard(...args) } as Human);
