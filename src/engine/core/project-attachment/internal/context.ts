import { CodedError } from '#platform/index.js';
import { isDeepStrictEqual } from 'node:util';
import { delegationOwner, readableInstallationRegistrationSchema, readableProjectAttachmentSchema, assessAttachmentLocation, type AttachmentPerson, type ReadableInstallationRegistration as InstallationRegistration, type ReadableInstallationSource as InstallationSource, type AttachmentLocation, type ReadableAttachmentLocation, type FilesystemIdentity,
  type ReadableProjectAttachment as ProjectAttachment, type InstallationIdentity } from '#domain/index.js';
import type { InstallationIdentityRead } from '#engine/core/bootstrap-identity/index.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ProjectAttachmentErrorCode = 'PROJECT_ATTACHMENT_NEWER_RECORD' | 'PROJECT_ATTACHMENT_INVALID' | 'PROJECT_ATTACHMENT_UNAVAILABLE' | 'PROJECT_ATTACHMENT_CHANGED'
  | 'PROJECT_ATTACHMENT_TARGET_MOVED' | 'PROJECT_ATTACHMENT_DENIED' | 'PROJECT_ATTACHMENT_REVOKED' | 'PROJECT_ATTACHMENT_INCOMPLETE' | 'PROJECT_ATTACHMENT_LIFECYCLE_BLOCKED' | 'PROJECT_ATTACHMENT_SOURCE_REGISTERED'
  | 'PROJECT_ATTACHMENT_PERSON_MISMATCH' | 'MODEL_USE_NOT_ACTIVE' | 'MODEL_USE_BINDING_CHANGED' | 'MODEL_USE_REVOKED';
export class ProjectAttachmentError extends CodedError {
  // Transient local display context; general query mapping deliberately keeps only the code.
  constructor(override readonly code: ProjectAttachmentErrorCode, readonly displayRoot?: string, readonly sourceScope?: string) { super(code); this.name = 'ProjectAttachmentError'; }
}
export const attachmentFailure = (code: ProjectAttachmentErrorCode, displayRoot?: string, sourceScope?: string): never => { throw new ProjectAttachmentError(code, displayRoot, sourceScope); };
export const sameAttachmentPerson = (a: AttachmentPerson, b: AttachmentPerson) => a.issuer === b.issuer && a.subject === b.subject;
type ActiveTargetRegistration = (current: InstallationRegistration | null) => InstallationRegistration;
export interface InstallationContextPorts {
  registration(): Promise<InstallationRegistration | null>;
  attachment(): Promise<ProjectAttachment | null>;
  source(source: InstallationSource): Promise<{ readonly identity: InstallationIdentityRead; readonly source: InstallationSource }>;
  repairSource?(source: InstallationSource, requireActiveTarget: ActiveTargetRegistration): Promise<void>;
  repairTarget?(reference: ProjectAttachment, requireActiveTarget: ActiveTargetRegistration,
    refusal: 'PROJECT_ATTACHMENT_DENIED' | 'PROJECT_ATTACHMENT_CHANGED'): Promise<InstallationProjectContext>;
  target(): Promise<{ readonly canonicalRoot: string; readonly device: string; readonly inode: string; readonly projectId: string | null }>;
  observeFilesystemIdentity?(location: AttachmentLocation): Promise<FilesystemIdentity | null>;
  legacy(): Promise<InstallationIdentityRead>;
}
export interface InstallationProjectContext {
  readonly kind: 'legacy' | 'attached'; readonly identity: InstallationIdentityRead;
  readonly source: InstallationSource | null; readonly attachment: ProjectAttachment | null;
}
/** Every access revalidates both retained locations and revocation. The write port can reconcile an authorized stale pair. */
export async function resolveInstallationProjectContext(ports: InstallationContextPorts,
  request: { readonly registrationId: string | null; readonly companyId: string; readonly scopeId?: string; readonly actor?: AttachmentPerson }): Promise<InstallationProjectContext> {
  const raw = await ports.attachment();
  if (!request.registrationId) {
    if (raw) return attachmentFailure('PROJECT_ATTACHMENT_INVALID');
    return Object.freeze({ kind: 'legacy', identity: await ports.legacy(), source: null, attachment: null });
  }
  if (!raw) return attachmentFailure('PROJECT_ATTACHMENT_INCOMPLETE');
  const attachment = readableProjectAttachmentSchema.parse(raw), registry = await ports.registration();
  if (!registry || registry.unregistered) return attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE');
  const registration = readableInstallationRegistrationSchema.parse(registry);
  if (registration.registrationId !== request.registrationId || attachment.registrationId !== registration.registrationId
    || request.companyId !== registration.source.companyId || attachment.companyId !== request.companyId
    || (request.scopeId !== undefined && attachment.scopeId !== request.scopeId)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  // A workload (the MCP channel of a native chat turn) is held to the person it acts for; source scope membership still checks the workload itself.
  if (request.actor !== undefined && !sameAttachmentPerson(attachment.actor, delegationOwner(request.actor))) return attachmentFailure('PROJECT_ATTACHMENT_PERSON_MISMATCH');
  const entry = registration.entries.find(item => item.attachment.projectId === attachment.projectId);
  if (!entry) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  const sameReference = isDeepStrictEqual(entry.attachment, attachment);
  if (!sameReference && (!ports.repairTarget || !sameProjectAttachmentAuthority(entry.attachment, attachment))) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  if (entry.state === 'revoked') return attachmentFailure('PROJECT_ATTACHMENT_REVOKED');
  if (entry.state !== 'active') return attachmentFailure('PROJECT_ATTACHMENT_INCOMPLETE');
  const target = await ports.target();
  if (target.projectId !== attachment.projectId) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
  if (registration.schemaVersion === 3 && entry.attachment.location.canonicalRoot !== target.canonicalRoot)
    return attachmentFailure('PROJECT_ATTACHMENT_TARGET_MOVED', entry.attachment.location.canonicalRoot);
  const requireActiveTarget = (current: InstallationRegistration | null) => {
    if (!current || current.unregistered || current.registrationId !== registration.registrationId
      || !isDeepStrictEqual(current.entries.find(item => item.attachment.projectId === attachment.projectId), entry)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
    return current;
  };
  const here = await matchesObservedAttachmentLocation(ports, attachment.location, target);
  // A reader cannot record a new device number. It goes on only for one the source had, and only once the source proves its machine below.
  const { lineage } = { lineage: undefined, ...registration }, known = new Set([registration.source.location.device, ...lineage ? [lineage.headDevice, ...lineage.pastDevices] : []]);
  const restarted = !here && sameReference && !ports.repairTarget && sameFolder(attachment.location, target) && known.has(attachment.location.device);
  if (!sameReference || !here && !restarted) {
    const refusal = sameReference ? 'PROJECT_ATTACHMENT_CHANGED' : 'PROJECT_ATTACHMENT_DENIED';
    if (!ports.repairTarget || entry.attachment.location.canonicalRoot !== target.canonicalRoot
      || entry.attachment.location.inode !== target.inode) return attachmentFailure(refusal);
    return ports.repairTarget(raw, requireActiveTarget, refusal);
  }
  await ports.repairSource?.(registration.source, requireActiveTarget);
  const current = ports.repairSource ? requireActiveTarget(await ports.registration()) : registration;
  const observed = await ports.source(current.source).catch(() => attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE'));
  const proven = observed.identity.status === 'available' && observed.identity.binding?.strength === 'machine';
  if (restarted && (!proven || observed.source.location.device !== target.device)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
  // The installation identity has proven machine, folder and inode, so the number the registration still holds says nothing more.
  const sourceHere = await matchesObservedAttachmentSource(ports, current.source, observed.source) || (proven && sameFolder(current.source.location, observed.source.location)
    && await matchesObservedAttachmentSource(ports, { ...current.source, location: observed.source.location }, observed.source));
  if (!sourceHere || observed.identity.status !== 'available'
    || observed.identity.pendingWrite || observed.identity.value.installationId !== registration.source.installationId
    || observed.identity.value.realmSeal) return attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE');
  return Object.freeze({ kind: 'attached', identity: observed.identity, source: current.source, attachment });
}
/** The same folder and inode in a record that knows its disk only by the device number. */
const sameFolder = (retained: ReadableAttachmentLocation, observed: ReadableAttachmentLocation) => !('filesystemIdentity' in retained)
  && retained.canonicalRoot === observed.canonicalRoot && retained.inode === observed.inode;
/** Only the existing identity is returned; losing the reference target never creates a replacement. */
export function existingSharedIdentity(identity: InstallationIdentityRead, sourceRoot?: string, sourceScope?: string): InstallationIdentity {
  if (identity.status !== 'available' || identity.pendingWrite || identity.value.realmSeal) return attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE', sourceRoot, sourceScope);
  return identity.value;
}

/** Location and schema version carry no attachment authority. */
export function sameProjectAttachmentAuthority(left: ProjectAttachment, right: ProjectAttachment) {
  const { location: ignoredLeft, schemaVersion: versionLeft, ...a } = left;
  const { location: ignoredRight, schemaVersion: versionRight, ...b } = right;
  void ignoredLeft; void ignoredRight; void versionLeft; void versionRight;
  return isDeepStrictEqual(a, b);
}

export async function matchesObservedAttachmentLocation(ports: Pick<InstallationContextPorts, 'observeFilesystemIdentity'>,
  retained: ReadableAttachmentLocation, observed: AttachmentLocation) {
  return assessAttachmentLocation(retained, { ...observed, ...('filesystemIdentity' in retained
    ? { filesystemIdentity: await ports.observeFilesystemIdentity?.(observed) ?? null } : {}) });
}
export async function matchesObservedAttachmentSource(ports: Pick<InstallationContextPorts, 'observeFilesystemIdentity'>,
  retained: InstallationSource, observed: InstallationSource) {
  const { location, ...rest } = retained, { location: fresh, ...current } = observed;
  return JSON.stringify(rest) === JSON.stringify(current) && await matchesObservedAttachmentLocation(ports, location, fresh);
}
