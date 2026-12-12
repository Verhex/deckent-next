import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { CODEX_TOOL_ITEM_RESERVATION } from '#capabilities/index.js';
import { jsonRecordDirectory, type JsonRecordFile } from '#platform/index.js';
import { sameSandboxRequest, sandboxRequestSchema, sandboxResultSchema, SupervisorError, type ExecutionSupervisor,
  type SupervisorProfile, type SupervisorProfileSource, type SandboxRequest } from '#engine/index.js';
import { collectDockerOutputFiles } from '#adapters/core/docker-supervisor/index.js';
import { nativeWorkerTermination, validateNativeCliWorkerSupervisorProfile } from './supervisor.js';
import { NATIVE_CLI_WORKER_ADAPTER, resolveNativeCliWorkerProfile } from './profile.js';

const active = new Map<string, ExecutionSupervisor & SupervisorProfileSource>();
const key = (request: SandboxRequest) => createHash('sha256').update(JSON.stringify(sandboxRequestSchema.parse(request))).digest('hex');
const digest = (profile: SupervisorProfile) => createHash('sha256').update(JSON.stringify(profile)).digest('hex');
/** The one handle a native worker's Attempt has, live or recovered. */
export const nativeCliWorkerHandle = (identity: SandboxRequest['identity']) => `${NATIVE_CLI_WORKER_ADAPTER.id}-${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
const recordSchema = z.strictObject({ schemaVersion: z.literal(1), request: sandboxRequestSchema, profileDigest: z.string(), result: sandboxResultSchema });
/** This record is outside the tool workspace; it contains redacted, process-confirmed output only. No PID inference or relaunch. */
export const nativeWorkerCustodyFile = (request: SandboxRequest) => jsonRecordDirectory(dirname(request.workspace))('native-worker-custody');
export function retainActiveNativeWorker(request: SandboxRequest, supervisor: ExecutionSupervisor & SupervisorProfileSource) {
  const id = key(request);
  if (active.has(id)) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
  active.set(id, supervisor);
  return () => { if (active.get(id) === supervisor) active.delete(id); };
}
export async function retainNativeWorkerResult(file: JsonRecordFile, request: SandboxRequest, profile: SupervisorProfile, result: unknown) {
  await file.write(recordSchema.parse({ schemaVersion: 1, request, profileDigest: digest(profile), result }));
}
export function nativeWorkerReservationDiagnostics(output: { stdout: string; stderr: string }):
  [] | [typeof CODEX_TOOL_ITEM_RESERVATION] | [typeof CODEX_TOOL_ITEM_RESERVATION, 'APPROVAL_EXPIRED'] {
  if (output.stderr !== CODEX_TOOL_ITEM_RESERVATION) return [];
  return output.stdout === 'APPROVAL_EXPIRED' ? [CODEX_TOOL_ITEM_RESERVATION, output.stdout] : [CODEX_TOOL_ITEM_RESERVATION];
}
/** Read saved custody bound to this exact request and profile, with no live observation. */
export async function readRecordedNativeWorkerResult(profile: SupervisorProfile, request: SandboxRequest) {
  const record = await nativeWorkerCustodyFile(request).read();
  if (record.kind !== 'ready') return null;
  const checked = recordSchema.safeParse(record.value);
  if (!checked.success || !sameSandboxRequest(checked.data.request, request) || checked.data.profileDigest !== digest(profile)) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
  return checked.data.result;
}

/** Same-process cancel reaches its actual owner. Restart can recover confirmed retained output; missing custody stays unknown. */
export function recordedNativeCliWorkerSupervisor(profile: SupervisorProfile): ExecutionSupervisor & SupervisorProfileSource & {
  inspectActivity(request: SandboxRequest): Promise<{ state: 'running' | 'exited' | 'unknown'; handle: string | null; diagnostic?: typeof CODEX_TOOL_ITEM_RESERVATION }>;
} {
  validateNativeCliWorkerSupervisorProfile(profile);
  const resolved = resolveNativeCliWorkerProfile(profile.parameters['task'] as import('#domain/index.js').ExecutionProfileDefinition);
  const read = (request: SandboxRequest) => readRecordedNativeWorkerResult(profile, request);
  const get = async (request: SandboxRequest) => {
    const owner = active.get(key(request));
    if (owner && !isDeepStrictEqual(await owner.captureProfile(), profile)) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
    return owner;
  };
  const unknown = (request: SandboxRequest) => ({ handle: nativeCliWorkerHandle(request.identity),
    result: { kind: 'unknown' as const, reasonCode: 'NATIVE_WORKER_CUSTODY_UNKNOWN' } });
  const observe = async (request: SandboxRequest) => {
    const owner = await get(request); if (owner) return owner.observe(request);
    const result = await read(request) ?? unknown(request); return { handle: result.handle, result: result.result };
  };
  return {
    captureProfile: async () => profile,
    async execute() { throw new SupervisorError('SUPERVISOR_REQUEST_INVALID'); },
    observe,
    async inspectActivity(request) {
      const owner = await get(request), result = owner ? await owner.observe(request) : await read(request);
      const stderr = result && 'stderr' in result ? result.stderr : (await owner?.recoverOutput(request))?.stderr;
      return { state: result?.result.kind === 'exited' ? 'exited' : 'unknown', handle: result?.handle ?? nativeCliWorkerHandle(request.identity),
        ...(stderr === CODEX_TOOL_ITEM_RESERVATION ? { diagnostic: CODEX_TOOL_ITEM_RESERVATION } : {}) };
    },
    async cancel(request) { const owner = await get(request); return owner ? owner.cancel(request) : observe(request); },
    async readResourceReceipt(request) { return (await get(request))?.readResourceReceipt?.(request) ?? null; },
    // 246a: the machine proof that the recorded launcher is gone (no caller can supply it); a live owner in this process answers for itself.
    async observeTermination(request, worker) { const owner = await get(request); return owner ? owner.observeTermination?.(request, worker) ?? null : nativeWorkerTermination(worker); },
    async recoverOutput(request) {
      const owner = await get(request); if (owner) return owner.recoverOutput(request);
      const result = await read(request); return { stdout: result?.stdout ?? '', stderr: result?.stderr ?? '', completeness: 'partial' };
    },
    async collectOutputFiles(request) {
      if ((await observe(request)).result.kind !== 'exited') throw new SupervisorError('SUPERVISOR_NOT_TERMINAL');
      return resolved.options.outputFiles ? collectDockerOutputFiles(request.workspace, resolved.options.outputFiles) : [];
    },
    async release(request) {
      const owner = await get(request); if (owner) return owner.release(request);
      if ((await observe(request)).result.kind !== 'exited') throw new SupervisorError('SUPERVISOR_RELEASE_UNCONFIRMED');
      return 'absent';
    },
  };
}
