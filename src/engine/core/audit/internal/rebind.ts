import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { encodeCommandProjection, type AuditEvent, type InstallationBinding, type ReadableInstallationRegistration } from '#domain/index.js';
import type { IntegrityAuthority } from '#platform/index.js';
import type { RebindAdmission, RegisteredInstallationBinding } from '#engine/core/bootstrap-identity/index.js';
import { classifyInstallationRebinding } from '#engine/core/bootstrap-identity/index.js';

type Subject = Extract<AuditEvent['subject'], { kind: 'installation-rebind' }>;
type Field = Subject['changedFields'][number];
type Change = {
  previousInstallationId: string; installationId: string;
  previousBinding: InstallationBinding | null; binding: InstallationBinding | null;
  class: Subject['class']; admission: RebindAdmission | null;
  registration?: { before: ReadableInstallationRegistration; after: ReadableInstallationRegistration };
  target?: { projectId: string; operationId: string };
};
export type RebindAudit = (project: (scopeId: string, key: IntegrityAuthority, atMs: number) => AuditEvent['subject']) => Promise<void>;

function fields(binding: InstallationBinding | null) {
  const fs = binding?.schemaVersion === 3 ? binding.filesystemIdentity : null;
  return { bindingVersion: binding?.schemaVersion, bindingStrength: binding && 'strength' in binding ? binding.strength : undefined,
    bindingSource: binding && 'source' in binding ? binding.source : undefined,
    machineDigest: binding && 'machineDigest' in binding ? binding.machineDigest : undefined,
    canonicalRoot: binding?.canonicalRoot, device: binding?.device, inode: binding?.inode,
    'filesystemIdentity.kind': fs?.kind, 'filesystemIdentity.value': fs?.value };
}
function describe(change: Change) {
  const { registration, target, previousInstallationId, installationId, admission } = change;
  const before = fields(change.previousBinding), after = fields(change.binding);
  const changedFields: Field[] = (Object.keys(after) as (keyof typeof after)[]).filter(field => before[field] !== after[field]);
  if (target) changedFields.push('attachment.location');
  if (registration) for (const field of ['projectRoot', 'layoutRoot', 'bootstrapConfigPath', 'layoutRevision', 'location'] as const)
    if (!isDeepStrictEqual(registration.before.source[field], registration.after.source[field])) changedFields.push(`source.${field}`);
  const next = registration?.after, old = registration?.before;
  const lineage = next?.schemaVersion === 3 ? next.lineage : undefined;
  const past = new Set(lineage?.pastDevices);
  const basis: Subject['admission'] = !admission ? null : admission.basis === 'human-tty' ? { basis: 'human-tty', witness: null }
    : admission.basis === 'ai-policy' ? { basis: 'ai-policy', ruleId: admission.ruleId, policyRevision: admission.policyRevision }
      : { basis: admission.basis };
  return { kind: 'installation-rebind', schemaVersion: 1, previousInstallationId, installationId,
    transition: previousInstallationId === installationId ? 'keep' : 'new', class: change.class, admission: basis,
    operationId: target?.operationId ?? lineage?.headIntentId ?? (old?.schemaVersion === 3 && old.lineage ? old.lineage.headIntentId : randomUUID()),
    part: target ? 'target' : 'source', projectId: target?.projectId ?? null, changedFields,
    attachments: next && lineage ? { waiting: next.entries.filter(entry => entry.state === 'active' && past.has(entry.attachment.location.device)).length } : null,
  } as const;
}

/** Observation never authorizes or retries an effect. Only the file owner knows when publication becomes possible. */
export async function auditRebind(audit: RebindAudit | undefined, change: Change, write: (publishing: () => void) => Promise<void>,
  unchanged?: () => Promise<void>) {
  const subject = describe(change);
  if (!audit || (!subject.changedFields.length && subject.transition === 'keep')) return write(() => {});
  const record = async (phase: Subject['phase'], failure: string | null = null) => {
    try {
      await audit((scopeId, key) => {
        const opaque = (value: InstallationBinding | null) => value && { keyId: key.keyId,
          digest: key.sign(encodeCommandProjection('installation-binding:1/' + scopeId, value)) };
        return { ...subject, phase, failure, previousBinding: opaque(change.previousBinding), binding: opaque(change.binding) };
      });
    } catch { /* Evidence failure must never mask or block the repair. */ }
  };
  await record('intent');
  let publishing = false;
  try { await write(() => { publishing = true; }); }
  catch (error) {
    const failed = !publishing || await unchanged?.().then(() => true, () => false);
    const code = change.target || change.registration ? 'PROJECT_ATTACHMENT_UNAVAILABLE' : 'INSTALLATION_IDENTITY_UNAVAILABLE';
    await record(failed ? 'failed' : 'uncertain', failed ? code : null);
    throw error;
  }
  await record('succeeded');
}

export function auditSourceRepair(audit: RebindAudit | undefined, locked: RegisteredInstallationBinding,
  before: ReadableInstallationRegistration, after: ReadableInstallationRegistration, kind: Parameters<RegisteredInstallationBinding['commit']>[0],
  publish: () => Promise<void>, unchanged: () => Promise<void>) {
  const { binding, candidate, identity, outcome, capture } = locked;
  const change = kind === 'registration-only'
    ? before.source.projectRoot === after.source.projectRoot ? 'device-only' : 'moved'
    : outcome === 'relocated' ? classifyInstallationRebinding(binding, capture) : null;
  return auditRebind(audit, { registration: { before, after }, previousInstallationId: identity.installationId, installationId: identity.installationId,
    previousBinding: binding, binding: kind === 'registration-only' ? binding : candidate, class: change,
    admission: change === 'moved' ? { class: change, basis: 'human-tty' } : { class: 'device-only', basis: 'open-class' } },
  publishing => locked.commit(kind, () => { publishing(); return publish(); }), unchanged);
}

export async function auditRebindRefusal(audit: RebindAudit | undefined) {
  await audit?.((_scope, _key, atMs) => ({ kind: 'access-refusal-summary', schemaVersion: 1, operationClass: 'authority',
    operation: { id: 'installation.rebind', version: 1 }, decisionSource: 'deckent-decision', reasonCode: 'INSTALLATION_IDENTITY_REBIND_REQUIRED',
    evidenceBasis: 'bootstrap-classifier', target: { role: 'installation', identity: null }, firstObservedAtMs: atMs, lastObservedAtMs: atMs,
    count: 1, countBasis: 'exact', samples: [], overflow: false }));
}
