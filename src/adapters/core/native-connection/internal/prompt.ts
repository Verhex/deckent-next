import { persistedString, workerPromptDeliveryShape } from '#domain/index.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const text = persistedString(z.string().min(1)).refine(value => !value.includes('\0') && Buffer.byteLength(value) <= 49152);
export const nativePromptDeliverySchema = z.strictObject({ schemaVersion: z.literal(1),
  channel: z.enum(['claude-system-prompt', 'codex-instructions-file', 'inline']), core: text, task: text, segments: workerPromptDeliveryShape.segments, sha256: hash, argvSha256: hash,
}).refine(value => {
  const body = { schemaVersion: value.schemaVersion, channel: value.channel, core: value.core, task: value.task, segments: value.segments };
  return Buffer.byteLength(JSON.stringify(value)) <= 65536
    && createHash('sha256').update(JSON.stringify(body)).digest('hex') === value.sha256;
}).readonly();
