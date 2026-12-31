import { z } from 'zod';

/** Read-only setup/doctor observation, never a stored record, activation or admission decision. */
export const workerReadinessSchema = z.strictObject({ ready: z.boolean(), code: z.string(), cli: z.array(z.string()).readonly(),
  cliGap: z.strictObject({ model: z.string(), version: z.string(), minimum: z.string(), update: z.string(),
    /** Set when the version is only a recorded one: the command that shows the installed version (this observation never starts the CLI). */
    check: z.string().optional() }).readonly().optional() }).readonly();
export type WorkerReadiness = z.infer<typeof workerReadinessSchema>;
/** Owner 139: the readiness gaps a connected subscription worker repairs from /provider (models not on for workers, or a consent without `ai`). */
export function isWorkerActivationGap(code: string): boolean {
  return code === 'WORKER_CHANNEL_NOT_ACTIVE' || code === 'WORKER_MODEL_NOT_ACTIVE' || code === 'HEADLESS_DELEGATION_REFUSED';
}
