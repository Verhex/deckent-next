import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { vi } from 'vitest';
import { AGENT_ENVIRONMENT } from '#surfaces/core/cli-human/index.js';

/** C-ADMIN: a person's terminal for a PTY-driven CLI child — the caller's environment without the AI-agent and CI markers the CLI reads
 * (an agent or CI caller is never treated as a person, so a test run by one would otherwise be refused before its prompt). */
export function personEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const markers = new Set<string>([...AGENT_ENVIRONMENT, 'CI']) // 'CI': the kit's CI marker (cli-human human.json `ciEnvironment`);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !markers.has(name)));
}

/** The same markers as explicit `undefined` entries, for an in-process call that takes an `env` object: spread it last so a marker of the
 * caller's own environment (an agent shell, a CI runner's `CI`) cannot make the product refuse a step the test walks as a person. */
export function personMarkersUnset(): Record<string, undefined> {
  return Object.fromEntries([...AGENT_ENVIRONMENT, 'CI'].map(name => [name, undefined]));
}

/** M1 + Q1: an in-process person writer checks this process's own environment too, and the runner may carry a marker (`CI=true` on hosted CI,
 * an agent's shell). A person journey (`beforeEach`) or a step the test walks as the person stubs them empty (an empty value never marks); the
 * file's `afterEach` calls `vi.unstubAllEnvs()`, as uninstall.test.ts does. */
export function unsetRunnerMarkers(): void {
  for (const name of [...AGENT_ENVIRONMENT, 'CI']) vi.stubEnv(name, '');
}

/** M1 round 10 (reviewer 3859): a variable no packaged list names. A test starts a terminal with it set, then adds it to the marker list while
 * that terminal is open (a PTY step writing `lateMarkerConfig`), so a decision taken afterwards sees a marked terminal. The installation layer
 * is used where the test owns its global home; otherwise the project layer (vitest gives every child one shared DECKENT_GLOBAL_HOME). */
export const LATE_MARKER = 'DECKENT_M1_LATE_MARK';
/** The config layer at `path` (kept when present; its directory is created) with the packaged marker list plus LATE_MARKER, as text. */
export async function lateMarkerConfig(path: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const current = await readFile(path, 'utf8').then(text => JSON.parse(text) as { cli?: object }, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return {}; throw error; });
  return JSON.stringify({ ...current, cli: { ...current.cli, agentEnvironment: [...AGENT_ENVIRONMENT, LATE_MARKER] } });
}
