import { PassThrough } from 'node:stream';
import { expect, vi } from 'vitest';
import * as platform from '#platform/index.js';
import { main } from '#surfaces/core/cli/index.js';
import { person } from './store-cards.js';
import { PHRASE, type Project } from './store-upgrade.js';

type Answers = Readonly<{ card?: (title: string, body: string) => string | null; value?: string; env?: Record<string, string> }>;
export async function cli(p: Project, args: readonly string[], { card = () => 'apply', value = '', env = {} }: Answers = {}) {
  const cards: string[] = [], all = { ...p.env, ...env }; let text = '';
  for (const [name, content] of Object.entries(all)) vi.stubEnv(name, content);
  // The person's own shell carries no agent or CI marker.
  for (const name of [...(await platform.loadConfig(p.root, { env: p.env, force: true, secretResolver: async () => undefined })).cli.agentEnvironment, 'CI']) vi.stubEnv(name, undefined);
  const sink = { write: (chunk: string) => { text += chunk; return true; } }, stdin = Object.assign(new PassThrough(), { isTTY: false }); stdin.end(value);
  person.card = (title, body) => { cards.push(title); return card(title, body); };
  platform.clearConfigCache();
  try {
    const { createCliHost } = await import('#composition/core/cli/internal/host.js'); // the real host, loaded as the CLI entry loads it
    const host = createCliHost({ root: p.root, locale: 'en', signal: new AbortController().signal });
    const exit = await main([...args], { ...host, root: p.root, env: all, locale: 'en', stdin, stdout: sink, stderr: sink });
    expect(text).not.toContain(PHRASE); return { exit, text, cards };
  } finally { person.card = null; vi.unstubAllEnvs(); }
}
export const succeed = async (...args: Parameters<typeof cli>) => { const done = await cli(...args); expect(done.exit, `${args[1].join(' ')}\n${done.text}`).toBe(0); return done; };
/** The next command a closed product names; the person types it as it stands. Of the two identity choices a moved installation names, `identity` is the person's. */
export const named = (text: string, identity = '--keep') => text.includes('[INSTALLATION_IDENTITY_RELOCATED]') || text.includes('deckent init identity --keep (')
  ? (expect(text).toContain('deckent init identity ' + identity), ['init', 'identity', identity]) : /deckent (secret (?:store (?:adopt|start-empty|--to \S+)|set BACKUP_PASSPHRASE --main) --scope [\w-]+)/u.exec(text)?.[1]!.split(' ');
const message = (error: unknown) => (error as platform.DeckentError).localize?.('en').message ?? String(error);
/** Starts the service; while it refuses, runs exactly the command its text names. */
export async function untilStarted(p: Project, env: Record<string, string> = {}, identity?: string) {
  const walked: string[] = [];
  for (let turn = 0; turn < 5; turn++) {
    const service = await p.start(env).catch(error => message(error));
    if (typeof service !== 'string') return { service, walked };
    const next = named(service, identity); expect(next, service).toBeDefined();
    walked.push(next!.slice(0, 3).join(' ')); await succeed(p, next!, { value: PHRASE, env });
  }
  throw new Error('no way out: ' + walked.join(' → '));
}
