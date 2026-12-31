import { randomUUID } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isRecord } from '#platform/index.js';
import { nativeCliHeadless } from '#adapters/core/native-cli-registry/index.js';
import { buildHeadlessEnv, execJsonTransportKind, type NativeCliHeadlessDefinition } from '#capabilities/index.js';
import { resolveHeadlessExecutable, privateHeadlessDir, runHeadlessIsolated,
  type HeadlessIsolation } from '#adapters/core/native-cli-headless/index.js';
import type { ProcessLineConsumer } from '#adapters/core/process-runner/index.js';
import limits from './limits.json' with { type: 'json' };

const { timeoutMs, outputBytes } = limits;
type Credits = { hasCredits: boolean; unlimited: boolean };

/** JSON.parse keeps the last duplicate. Compare member counts before trusting any credit flag or request ID. */
function parseFrame(line: string): unknown {
  let members = 0;
  const frame: unknown = JSON.parse(line, (_, value: unknown) => {
    if (isRecord(value)) members += Object.keys(value).length;
    return value;
  });
  // In valid JSON every colon outside a string introduces exactly one member.
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '"') quoted = !quoted;
    else if (!quoted && line[i] === ':') members--;
  }
  return members === 0 ? frame : null;
}

// Experimental v2 GetAccountRateLimitsResponse (0.179.0). An unfamiliar bucket layout needs review.
const responseKeys = new Set(['accountId', 'ordinaryUsageAllowed', 'rateLimitResetCredits', 'rateLimitUpsell', 'rateLimits', 'rateLimitsByLimitId']);
const limitKeys = new Set(['credits', 'individualLimit', 'limitId', 'limitName', 'normalModelSlug', 'planType', 'primary', 'rateLimitReachedType',
  'secondary', 'spendControlReached']);
function project(result: Record<string, unknown>): Credits | null {
  if (Object.keys(result).some(key => !responseKeys.has(key))) return null;
  const others = result['rateLimitsByLimitId'] ?? {};
  if (!isRecord(others)) return null;
  const flags = { hasCredits: false, unlimited: false };
  for (const limit of [result['rateLimits'], ...Object.values(others)]) {
    if (!isRecord(limit) || Object.keys(limit).some(key => !limitKeys.has(key))) return null;
    const credits = limit['credits'];
    if (!isRecord(credits) || Object.keys(credits).some(key => !['hasCredits', 'unlimited', 'balance'].includes(key))
      || credits['balance'] != null && typeof credits['balance'] !== 'string'
      || typeof credits['hasCredits'] !== 'boolean' || typeof credits['unlimited'] !== 'boolean') return null;
    flags.hasCredits ||= credits['hasCredits'];
    flags.unlimited ||= credits['unlimited'];
  }
  return flags;
}

export async function readHeadlessCredits(definition: NativeCliHeadlessDefinition, family: string, isolation: HeadlessIsolation,
  cancel: AbortSignal): Promise<Credits | null> {
  const { configDir, stateDir, ownerUid } = definition;
  try {
    const entry = nativeCliHeadless(family), server = entry?.command.appServer, worker = entry?.command.agent;
    const accountRunDir = entry?.headless.env.accountRunDir;
    if (!entry || !server || !accountRunDir || worker?.transport.kind !== execJsonTransportKind
      || cancel.aborted || process.getuid?.() !== ownerUid || !isAbsolute(definition.executable)) return null;
    const { configFlag } = worker.transport;
    const store = worker.args.filter((arg, i) => worker.args[i - 1] === configFlag && arg.startsWith('cli_auth_credentials_store='));
    if (store.length !== 1) return null;
    const args = [...server.args, configFlag, store[0]!];
    // Reserve the runner's interrupt grace inside the deadline, including time spent waiting for the login.
    const interruptGraceMs = entry.headless.limits.killGraceMs;
    if (interruptGraceMs >= timeoutMs) return null;
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(timeoutMs - interruptGraceMs)]);
    const program = await resolveHeadlessExecutable(entry, definition.executable, ownerUid);
    await privateHeadlessDir(stateDir, ownerUid);
    const runDir = await mkdtemp(join(stateDir, 'credits-'));
    try {
      const init = randomUUID(), read = randomUUID();
      const request = JSON.stringify({ id: init, method: 'initialize', params: { clientInfo: { name: 'deckent', version: '1' } } });
      const privateReply = JSON.stringify({ method: 'initialized', params: {} }) + '\n'
        + JSON.stringify({ id: read, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } }) + '\n';
      let ready = false, credits: Credits | null = null;
      const consume: ProcessLineConsumer = line => {
        const message = parseFrame(line);
        if (!isRecord(message) || 'error' in message) return 'stop';
        if (!('id' in message) && typeof message['method'] === 'string' && !('result' in message)) return;
        const result = message['result'];
        if (Object.keys(message).some(key => key !== 'id' && key !== 'result')
          || !isRecord(result) || message['id'] !== (ready ? read : init)) return 'stop';
        if (!ready) {
          if (result['codexHome'] !== configDir || typeof result['userAgent'] !== 'string'
            || typeof result['platformFamily'] !== 'string' || typeof result['platformOs'] !== 'string') return 'stop';
          ready = true;
          return 'reply';
        }
        credits = project(result);
        return 'stop';
      };
      const outcome = await runHeadlessIsolated(entry, isolation, { program, executable: program.executable, args, runDir, stateDir,
        configDir, env: { ...buildHeadlessEnv(entry.headless, runDir, configDir), [accountRunDir]: runDir }, now: Date.now },
      { timeoutMs, interruptGraceMs, outputBytes, maxLineBytes: outputBytes, stdinBase64: Buffer.from(request + '\n').toString('base64') },
      signal, Object.assign(consume, { privateReply }));
      return !signal.aborted && outcome.reason === 'stopped' && !outcome.cleanupError ? credits : null;
    } finally { await rmdir(runDir); }
  } catch { return null; }
}
