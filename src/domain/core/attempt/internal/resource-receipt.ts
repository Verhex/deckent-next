import { z } from 'zod';
import { counterSchema } from '#domain/core/primitives/index.js';

/** Host accounting evidence, independent of Attempt acceptance and cost. No process or device identifiers. */
const part = z.strictObject({
  schemaVersion: z.literal(1),
  approximate: z.literal(true),
  source: z.enum(['cgroup-v2', 'proc-tree', 'mixed']).nullable(),
  userCpuUsec: counterSchema.nullable(),
  systemCpuUsec: counterSchema.nullable(),
  peakMemoryBytes: counterSchema.nullable(),
  peakKind: z.enum(['kernel', 'sampled']).nullable(),
  tailGapMs: counterSchema.optional(),
  durationMs: counterSchema.nullable(),
});
function valid(value: z.infer<typeof part>) {
  const hasSource = value.userCpuUsec !== null || value.systemCpuUsec !== null || value.peakMemoryBytes !== null;
  const cpu = (value.userCpuUsec ?? 0) + (value.systemCpuUsec ?? 0);
  return Number.isSafeInteger(cpu) && (value.source !== null) === hasSource && (value.peakMemoryBytes === null
    ? value.peakKind === null : value.source === 'mixed' ? value.peakKind !== null : value.peakKind === (value.source === 'cgroup-v2' ? 'kernel' : 'sampled'));
}
export const attemptResourceReceiptSchema = part.extend({
  breakdown: z.strictObject({
    model: part.refine(valid).readonly(),
    tools: part.extend({ commands: counterSchema, edits: counterSchema, unmeasured: counterSchema, pending: counterSchema }).refine(valid).readonly(),
  }).readonly().optional(),
}).refine(valid).readonly();
export type AttemptResourceReceipt = z.infer<typeof attemptResourceReceiptSchema>;
