import { currentTiming, flushTiming } from '#platform/index.js';
import './production-mode.js'; // First: NODE_ENV is settled before any module below loads React.
import { main as runCli, resolveCliLocale, prepareTerminalSurface } from '#surfaces/index.js';
import { envValue, loadConfigLanguage, loadConfigAgentEnvironment, resolveProjectRoot, DeckentError, formatHumanError, exitCodeFor, type Locale, type ProjectRootResolution } from '#platform/index.js';
/** L-KIT: the call's locale, resolved once here and handed to every command (`context.locale`): `--lang`, DECKENT_LANGUAGE/DECKENT_LANG,
 * config `language`, LC_ALL, LC_MESSAGES, LANG. Presentation only: a config that cannot be read falls back to the environment, never blocks. */
export async function hostLocale(argv: readonly string[], root: string, env: NodeJS.ProcessEnv = process.env): Promise<Locale> {
  const at = argv.indexOf('--lang'), flag = at >= 0 && !argv[at + 1]?.startsWith('-') ? argv[at + 1] : undefined;
  // A supported flag or DECKENT_LANGUAGE/DECKENT_LANG outranks config: no config read is needed then (an unsupported value is passed over).
  const decisive = [flag, envValue(env, 'DECKENT_LANGUAGE'), envValue(env, 'DECKENT_LANG')]
    .some(value => !!value && resolveCliLocale({ flag: value, env: {} }) === value.slice(0, 2).toLowerCase());
  if (decisive) return resolveCliLocale({ flag, env });
  let configLanguage: string | undefined;
  try { configLanguage = await loadConfigLanguage(root, { env }); } catch { /* unreadable or invalid config: the environment chain decides */ }
  return resolveCliLocale({ flag, env, configLanguage });
}
/** The long-running commands whose SIGINT/SIGTERM cancel the call (besides `runtime serve`); a cli-grouped-help test pins each name to the catalog. */
export const SIGNAL_COMMANDS: readonly (readonly [string, string?])[] = Object.freeze([['beuser', 'walk'], ['do'], ['workers', 'watch'], ['decide', 'ask'],
  ['task', 'integration-deliver'], ['task', 'integration-adopt'], ['task', 'integration-rollback']]);
/** INIT-D7 + K3: the effective `cli.agentEnvironment` (installation floor plus project names), read like the language (presentation only); a bad
 * project file keeps the floor, an unreadable or invalid installation file → the kit default. */
export const hostAgentEnvironment = (root: string, env: NodeJS.ProcessEnv = process.env) => loadConfigAgentEnvironment(root, { env }).catch(() => undefined);
/** U7-1: the project this call belongs to, walked up from the launch folder; `init --here` keeps the exact folder (a nested installation).
 * Git is asked (lazily, read-only) only when an installation above the folder lies in a work tree. A refusal is printed in the caller's language. */
async function hostProjectRoot(argv: readonly string[], start: string, env: NodeJS.ProcessEnv = process.env): Promise<ProjectRootResolution> {
  return resolveProjectRoot(start, env, { exact: argv[0] === 'init' && argv.includes('--here'),
    ports: { tracked: async (directory, paths) => (await import('./git-tracked.js')).gitTracksPaths(directory, paths, env) } });
}
export async function main(argv: readonly string[] = process.argv.slice(2), serviceEntry?: string) {
  let resolution: ProjectRootResolution;
  try { resolution = await hostProjectRoot(argv, process.cwd()); }
  catch (error) {
    if (!(error instanceof DeckentError)) throw error;
    process.stderr.write(`${formatHumanError(error, { locale: await hostLocale(argv, process.cwd()), env: process.env, isTTY: Boolean(process.stderr.isTTY) })}\n`);
    return exitCodeFor(error);
  }
  const root = resolution.root, [locale, agentEnvironment] = await Promise.all([hostLocale(argv, resolution.root), hostAgentEnvironment(resolution.root)]);
  const isRuntimeServe = argv[0] === 'runtime' && argv[1] === 'serve', handlesSignals = isRuntimeServe || SIGNAL_COMMANDS.some(([family, action]) => argv[0] === family && (action === undefined || argv[1] === action));
  const controller = new AbortController(), stop = () => controller.abort();
  if (handlesSignals) { process.once('SIGINT', stop); process.once('SIGTERM', stop); }
  const base = { root, rootResolution: resolution, locale, ...(agentEnvironment ? { agentEnvironment } : {}), signal: controller.signal };
  try { return await runCli(argv, { ...base, helpParams: async key => key === 'headless.help.login' ? (await import('./model-help.js')).loginHelpParams()
      : key !== 'cli.help.modelsConnect' ? {} : { kinds: (await import('./model-help.js')).modelConnectHelpKinds() },
    loadHost: async yieldToInput => {
      if (yieldToInput) await prepareTerminalSurface(yieldToInput);
      // Evaluate existing host dependencies in pieces while the launch composer owns input.
      if (yieldToInput) for (const load of [() => import('#composition/core/query-errors/index.js'), () => import('#composition/core/scoped-request/index.js'),
        () => import('#composition/core/model-connect/index.js')]) { await load(); await yieldToInput(); }
      return (await import('./host.js')).createCliHost(base, serviceEntry); } }); }
  finally { if (handlesSignals) { process.off('SIGINT', stop); process.off('SIGTERM', stop); } }
}
const CLOSED_PIPE_EXIT = 141; // A reader that closed the pipe (`deckent … | head`) is a SIGPIPE: 128 + 13, the code a shell reports for `cat`, `git`, `yes`.
export function startCli(): void { // The bootstrap (entry.ts, P5a) runs this process as the `deckent` executable.
  // KUR-55: Node ignores SIGPIPE, so a closed reader surfaces as an unhandled EPIPE stack trace. The call stops quietly instead, before another
  // write; `runtime serve` keeps running (its output is a log, never the reason to stop a service). Any other stream error still surfaces.
  if (!(process.argv[2] === 'runtime' && process.argv[3] === 'serve')) for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') throw error; process.exit(CLOSED_PIPE_EXIT); });
  }
  void main().then(async code => { if (code !== 0) currentTiming()?.fail(); currentTiming()?.phase('exit', code === 0 ? 'ok' : 'error'); currentTiming()?.finish(); await flushTiming(); if (process.argv[2] === 'runtime' && process.argv[3] === 'serve' && code !== 0) process.exit(code); else process.exitCode = code; });
}
