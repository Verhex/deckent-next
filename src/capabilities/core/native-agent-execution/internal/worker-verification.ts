import { CodedError } from '#platform/index.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { identitySchema, modelReferenceSchema } from '#domain/index.js';
import { nativeAgentExecutionSchema, type NativeAgentExecution } from './contract.js';
import type { NativeCliWorkerBinding } from './worker-profile.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const nativeWorkerRefusalSchema = z.enum(['NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED', 'NATIVE_WORKER_PLUGIN_UNEXPECTED']);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type NativeWorkerRefusal = z.infer<typeof nativeWorkerRefusalSchema>;
export const nativeWorkerEvidenceTargetSchema = z.strictObject({ scopeId: identitySchema, reference: modelReferenceSchema,
  connectionId: identitySchema, execution: nativeAgentExecutionSchema }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type NativeWorkerEvidenceTarget = z.infer<typeof nativeWorkerEvidenceTargetSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const nativeWorkerEvidenceSchema = z.strictObject({ schemaVersion: z.literal(1), target: nativeWorkerEvidenceTargetSchema,
  attemptId: identitySchema, checkedAtMs: z.number().int().nonnegative(), verdict: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('verified') }), z.strictObject({ state: z.literal('refused'), reason: nativeWorkerRefusalSchema })]) }).readonly();
export type NativeWorkerEvidenceVerdict = z.infer<typeof nativeWorkerEvidenceSchema>['verdict'];
export const nativeWorkerEvidenceKey = (target: NativeWorkerEvidenceTarget) => createHash('sha256').update(JSON.stringify(nativeWorkerEvidenceTargetSchema.parse(target))).digest('hex');
type Bounds = Readonly<{ waitMs: number; pollMs: number; signal?: AbortSignal | undefined }>;
export interface NativeWorkerEvidenceFile {
  read(): Promise<unknown | null>;
  busy?(): Promise<boolean>;
  claim(bounds?: Bounds): Promise<null | { release(): Promise<void> }>;
  write(record: unknown): Promise<void>;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export class NativeWorkerVerificationError extends CodedError {
  constructor(override readonly code: NativeWorkerRefusal | 'NATIVE_WORKER_F08_INVALID') { super(code); }
}
/** Unknown storage never becomes an unsealed first run. A known negative stays negative for this exact binding and seal. */
export async function readNativeWorkerEvidence(file: NativeWorkerEvidenceFile, target: NativeWorkerEvidenceTarget): Promise<NativeAgentExecution | null> {
  let value: unknown;
  try { value = await file.read(); } catch { throw new NativeWorkerVerificationError('NATIVE_WORKER_F08_INVALID'); }
  if (value === null) return null;
  const parsed = nativeWorkerEvidenceSchema.safeParse(value);
  if (!parsed.success || !isDeepStrictEqual(parsed.data.target, target)) throw new NativeWorkerVerificationError('NATIVE_WORKER_F08_INVALID');
  if (parsed.data.verdict.state === 'refused') throw new NativeWorkerVerificationError(parsed.data.verdict.reason);
  return parsed.data.target.execution;
}
export async function claimNativeWorkerVerification(file: NativeWorkerEvidenceFile, target: NativeWorkerEvidenceTarget, attemptId: string, pollMs?: number) {
  // Let a short shared probe drain, without waiting for a full verification run.
  const claim = await file.claim(pollMs === undefined ? undefined : { waitMs: pollMs * 2, pollMs }); if (!claim) return null;
  try { await readNativeWorkerEvidence(file, target); } catch (error) { await claim.release(); throw error; }
  let settled = false;
  return {
    async finish(verdict: z.infer<typeof nativeWorkerEvidenceSchema>['verdict']) {
      if (settled) return;
      await file.write(nativeWorkerEvidenceSchema.parse({ schemaVersion: 1, target, attemptId, checkedAtMs: Date.now(), verdict }));
      await claim.release(); settled = true;
    },
    async abandon() { if (!settled) { await claim.release(); settled = true; } },
  };
}
export const nativeWorkerGuardRefusal = (reason: string): NativeWorkerRefusal | null => reason === 'NATIVE_AGENT_PLUGIN_UNEXPECTED'
  ? 'NATIVE_WORKER_PLUGIN_UNEXPECTED' : reason === 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED' ? 'NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED' : null;

/** Share the evidence lifecycle through a fresh, authorized target/file port. */
export function nativeWorkerVerificationPorts(target: (scopeId: string, binding: NativeCliWorkerBinding, execution: NativeAgentExecution) =>
  Promise<{ value: NativeWorkerEvidenceTarget; file: NativeWorkerEvidenceFile; pollMs: number; shared?: Bounds | undefined }>) {
  return {
    async read(scopeId: string, binding: NativeCliWorkerBinding, execution: NativeAgentExecution) {
      const { value, file } = await target(scopeId, binding, execution); return readNativeWorkerEvidence(file, value);
    },
    verification: {
      async busy(scopeId: string, binding: NativeCliWorkerBinding, execution: NativeAgentExecution) {
        const { file } = await target(scopeId, binding, execution);
        return !!file.busy && await file.busy();
      },
      async acquire(request: { identity: { scopeId: string; attemptId: string } }, binding: NativeCliWorkerBinding, execution: NativeAgentExecution) {
        const { value, file, shared, pollMs } = await target(request.identity.scopeId, binding, execution);
        // Establish the first seal under exclusive custody. A later success cannot overwrite a concurrent refusal.
        if (shared && await readNativeWorkerEvidence(file, value)) {
          let settled = false;
          return {
            async finish(verdict: NativeWorkerEvidenceVerdict) {
              if (settled) return;
              if (verdict.state === 'refused') {
                const writer = await file.claim(shared);
                if (!writer) throw new NativeWorkerVerificationError('NATIVE_WORKER_F08_INVALID');
                try {
                  if (!await readNativeWorkerEvidence(file, value)) throw new NativeWorkerVerificationError('NATIVE_WORKER_F08_INVALID');
                  await file.write(nativeWorkerEvidenceSchema.parse({ schemaVersion: 1, target: value, attemptId: request.identity.attemptId, checkedAtMs: Date.now(), verdict }));
                } finally { await writer.release(); }
              }
              settled = true;
            },
            async abandon() { settled = true; },
          };
        }
        return claimNativeWorkerVerification(file, value, request.identity.attemptId, pollMs);
      },
    },
  };
}
