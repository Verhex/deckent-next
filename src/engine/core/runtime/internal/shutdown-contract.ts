import { persistedString, persistedInteger, clientCommandIdSchema, counterSchema, identitySchema, isMcpPrincipal, verifiedPrincipalSchema } from '#domain/index.js';
import { z } from 'zod';

const reasonSchema = persistedString(z.string().max(1024)).refine(value => value.trim().length > 0, 'SHUTDOWN_REASON_BLANK');
const peerEvidenceSchema = z.strictObject({
  method: z.literal('os-peer'),
  pid: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  uid: counterSchema,
  gid: counterSchema,
}).readonly();

const serviceIdentityShape = {
  scopeId: identitySchema,
  serviceId: identitySchema,
} as const;
const serviceInstanceShape = { ...serviceIdentityShape, instanceId: identitySchema } as const;

export const serviceIdentitySchema = z.strictObject(serviceIdentityShape).readonly();

export const serviceInstanceSchema = z.strictObject(serviceInstanceShape).readonly();

export const shutdownCommandSchema = z.strictObject({
  schemaVersion: z.literal(1),
  commandId: clientCommandIdSchema,
  serviceId: identitySchema,
  instanceId: identitySchema,
  reason: reasonSchema,
}).readonly();

export const serviceActorSchema = z.strictObject({
  principal: verifiedPrincipalSchema,
  evidence: peerEvidenceSchema,
}).superRefine((actor, context) => {
  // Structural consistency only; the transport verifier must still supply the actual kernel evidence. The local MCP actor (MCP-AI-AKTOR) is the
  // same OS peer with workload assurance: it stays a separate, policy-governed principal, never refused here as a different identity.
  const mcpActor = isMcpPrincipal(actor.principal) && actor.principal.assurance === 'workload-verified';
  if ((actor.principal.assurance !== 'os-user' && !mcpActor) || actor.principal.subject !== String(actor.evidence.uid)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'SHUTDOWN_PEER_IDENTITY_MISMATCH' });
  }
}).readonly();

export const shutdownAdmissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  scopeId: identitySchema,
  command: shutdownCommandSchema,
  actor: serviceActorSchema,
  authorization: z.strictObject({ revision: identitySchema, ruleId: identitySchema }).readonly(),
  admittedAtMs: counterSchema,
}).readonly();

export const shutdownOutcomeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  scopeId: identitySchema,
  serviceId: identitySchema,
  instanceId: identitySchema,
  commandId: identitySchema,
  state: z.enum(['clean', 'incomplete']),
  remainingRequests: counterSchema,
  recoveryPending: z.boolean(),
  observedAtMs: counterSchema,
}).superRefine((outcome, context) => {
  if (outcome.state === 'clean' && (outcome.remainingRequests !== 0 || outcome.recoveryPending)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'SHUTDOWN_CLEAN_INVARIANT' });
  }
}).readonly();

// Unconfigured installations expose no invented service/scope identity or implied shutdown grant.
/** The source the service runs from; one started from TypeScript source names that source's content. Absent from a service that cannot read it, and from an older one. */
const serviceBuildSchema = z.strictObject({ sourceTreeSha256: z.string().regex(/^[0-9a-f]{64}$/),
  sourceCommit: z.string().regex(/^[0-9a-f]{40,64}$/).nullable() }).readonly();
/** `processId` lets a launcher tell its own process from a concurrent winner on the same endpoint (Astra 2054 R2). */
const processIdSchema = persistedInteger().positive().optional();
/** Restart-apply configuration fingerprint (`restartConfigDigest`), whether this service was started automatically by a terminal, and its
 * idle stop period (K6 = A). Absent from a service built before these fields: observers report unknown, never stale. */
const configDigestSchema = z.string().regex(/^[0-9a-f]{64}$/).optional();
const autoStartedSchema = z.boolean().optional();
const idleStopMsSchema = persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).nullable().optional();
/** v33: when this instance started (epoch ms), so a client can tell a restarted service from the one it saw. */
const startedAtSchema = persistedInteger().nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).optional();
const releaseSchema = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/).optional(); // v36: the running program's package version
/** v33: the configured socket limits (`service.*`), so a client sizes its reads and timeouts from the service instead of literals. */
const limitSchema = persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); // the config fields bound each value
const limitsSchema = z.strictObject({ responseMaxBytes: limitSchema, headerTimeoutMs: limitSchema, responseTimeoutMs: limitSchema }).optional();
export const runtimeServiceDescriptorSchema = z.discriminatedUnion('shutdownAvailable', [
  z.strictObject({ schemaVersion: z.literal(1), instanceId: identitySchema,
    shutdownAvailable: z.literal(false), identity: z.null(), build: serviceBuildSchema.optional(), processId: processIdSchema,
    configDigest: configDigestSchema, autoStarted: autoStartedSchema, idleStopMs: idleStopMsSchema, startedAt: startedAtSchema, release: releaseSchema, limits: limitsSchema }),
  z.strictObject({ schemaVersion: z.literal(1), instanceId: identitySchema,
    shutdownAvailable: z.literal(true), identity: serviceIdentitySchema, build: serviceBuildSchema.optional(), processId: processIdSchema,
    configDigest: configDigestSchema, autoStarted: autoStartedSchema, idleStopMs: idleStopMsSchema, startedAt: startedAtSchema, release: releaseSchema, limits: limitsSchema }),
]).readonly();

export type ServiceIdentity = z.infer<typeof serviceIdentitySchema>;
export type ServiceInstance = z.infer<typeof serviceInstanceSchema>;
export type ShutdownCommand = z.infer<typeof shutdownCommandSchema>;
export type ServiceActor = z.infer<typeof serviceActorSchema>;
export type ShutdownAdmission = z.infer<typeof shutdownAdmissionSchema>;
export type ShutdownOutcome = z.infer<typeof shutdownOutcomeSchema>;
export type RuntimeServiceDescriptor = z.infer<typeof runtimeServiceDescriptorSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type StableShutdownActor = Readonly<Pick<ServiceActor['principal'], 'issuer' | 'subject' | 'assurance'>>;

export function stableShutdownActor(actor: ServiceActor): StableShutdownActor {
  const principal = serviceActorSchema.parse(actor).principal;
  return Object.freeze({ issuer: principal.issuer, subject: principal.subject, assurance: principal.assurance });
}

/** Fresh peer evidence, authorization and time never rewrite or invalidate the original admission audit. */
export function sameShutdownAdmission(existing: unknown, incoming: unknown): boolean {
  const left = shutdownAdmissionSchema.parse(existing), right = shutdownAdmissionSchema.parse(incoming);
  const leftActor = stableShutdownActor(left.actor), rightActor = stableShutdownActor(right.actor);
  return left.scopeId === right.scopeId
    && left.command.schemaVersion === right.command.schemaVersion
    && left.command.commandId === right.command.commandId
    && left.command.serviceId === right.command.serviceId
    && left.command.instanceId === right.command.instanceId
    && left.command.reason === right.command.reason
    && leftActor.issuer === rightActor.issuer
    && leftActor.subject === rightActor.subject
    && leftActor.assurance === rightActor.assurance;
}
