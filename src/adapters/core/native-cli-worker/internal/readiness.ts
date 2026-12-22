import { nativeWorkerReadiness } from '#capabilities/index.js';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readHeadlessSealedVersion, buildHeadlessEnv, runHeadlessIsolated, parseHeadlessVersion, type HeadlessIsolation, readNativeAgentObservation, nativeAgentFlagSetDigest, resolveHeadlessExecutable } from '#adapters/core/native-cli-headless/index.js';
import { nativeCliAgent } from '#adapters/core/native-cli-registry/index.js';
import type { NativeCliWorkerBinding } from './profile.js';
import type { NativeCliWorkerPorts, NativeCliWorkerReadiness } from './ports.js';

// A version-only preflight uses empty HOME and config, never the worker's login, run directory or full preflight record.
export async function workerCliVersion(binding: NativeCliWorkerBinding, probe?: { isolation: HeadlessIsolation; signal: AbortSignal }) {
  const { definition, protocolFamily } = binding, { ownerUid, stateDir } = definition, entry = nativeCliAgent(protocolFamily);
  if (!entry || process.getuid?.() !== ownerUid) return null;
  const sealed = await readHeadlessSealedVersion(definition, protocolFamily);
  if (sealed || !probe || probe.signal.aborted) return sealed;
  const state = await lstat(stateDir);
  if (!state.isDirectory() || state.uid !== ownerUid || (state.mode & 0o077) !== 0) return null;
  const program = await resolveHeadlessExecutable(entry, definition.executable, ownerUid), { headless } = entry;
  const empty = await mkdtemp(join(stateDir, 'version-'));
  try {
    const result = await runHeadlessIsolated(entry, probe.isolation, { program, executable: program.executable, args: headless.preflight.versionArgs,
      stateDir, configDir: empty, runDir: empty, env: buildHeadlessEnv(headless, empty, empty), now: Date.now },
      { timeoutMs: headless.limits.preflightTimeoutMs, outputBytes: headless.limits.preflightOutputBytes }, probe.signal);
    return result.reason === 'exit' && result.exitCode === 0 && !result.limit && !result.cleanupError && !result.stdoutTruncated
      ? parseHeadlessVersion(entry, Buffer.from(result.stdoutBase64, 'base64').toString('utf8')) : null;
  } finally { await rm(empty, { recursive: true, force: true }); }
}
export async function inspectNativeCliWorker(binding: NativeCliWorkerBinding, ports: Pick<NativeCliWorkerPorts, 'readiness' | 'f08' | 'readinessPoint' | 'verification'>): Promise<NativeCliWorkerReadiness> {
  const entry = nativeCliAgent(binding.protocolFamily);
  const { executable, ownerUid } = binding.definition;
  return nativeWorkerReadiness(binding, entry ? nativeAgentFlagSetDigest(entry) : undefined,
    () => entry ? resolveHeadlessExecutable(entry, executable, ownerUid).then(program => program.executable) : Promise.resolve(null), ports);
}

/** Only for display. An aged observation can identify an existing refusal but cannot admit a worker. */
export async function readWorkerExecutionForDisplay(profile: Parameters<typeof readNativeAgentObservation>[0]) {
  return (await readNativeAgentObservation(profile, Date.now, true))?.execution;
}
