import { z } from 'zod';
import { counterSchema } from '#domain/core/primitives/index.js';

/** Host accounting evidence, independent of Attempt acceptance and cost. No process or device identifiers. */
export const attemptResourceReceiptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  approximate: z.literal(true),
  source: z.enum(['cgroup-v2', 'proc-tree']).nullable(),
  userCpuUsec: counterSchema.nullable(),
  systemCpuUsec: counterSchema.nullable(),
  peakMemoryBytes: counterSchema.nullable(),
  peakKind: z.enum(['kernel', 'sampled']).nullable(),
  durationMs: counterSchema.nullable(),
}).refine(value => {
  const hasSource = value.userCpuUsec !== null || value.systemCpuUsec !== null || value.peakMemoryBytes !== null;
  const cpu = (value.userCpuUsec ?? 0) + (value.systemCpuUsec ?? 0);
  return Number.isSafeInteger(cpu) && (value.source !== null) === hasSource && (value.peakMemoryBytes === null
    ? value.peakKind === null : value.peakKind === (value.source === 'cgroup-v2' ? 'kernel' : 'sampled'));
}).readonly();
export type AttemptResourceReceipt = z.infer<typeof attemptResourceReceiptSchema>;
