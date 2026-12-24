import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { REBIND_CLASS, delegationOwner, readableInstallationRegistrationSchema, type AttachmentPerson, type InstallationSource,
  type ReadableInstallationRegistration, type ReadableProjectAttachment } from '#domain/index.js';
import { lstat } from 'node:fs/promises';
import { auditRebind, auditRebindRefusal, auditSourceRepair, type RebindAudit, attachmentBindingKey, attachmentFailure, classifyInstallationRebinding, InstallationIdentityError, planSourceRepair, planTargetRepair, ProjectAttachmentRelocationApplication,
  type AttachmentRelocationPorts, type InstallationContextPorts, type InstallationProjectContext, type InstallationIdentityRead, type RegisteredInstallationBinding, type SourceRepairKind } from '#engine/index.js';
import { FileInstallationIdentityStore, FileProjectIdentityStore, sameRecordedDisk } from '#adapters/core/installation-files/index.js';
import type { ConfigLoadOptions, ResolvedConfig } from '#platform/index.js';
import { FileProjectAttachmentStore, captureAttachmentLocation, observeAttachmentFilesystemIdentity } from './store.js';
import { localProjectAttachmentPorts } from './local.js';
import { readAttachmentBootstrapConfig } from './bootstrap.js';
import { relocateProjectAttachment } from './relocate.js';
type InspectSource = (root: string, scopeId: string, actor: AttachmentPerson, locked?: RegisteredInstallationBinding) => Promise<{ source: InstallationSource }>;
type TargetBinding = Pick<RegisteredInstallationBinding, 'binding' | 'capture' | 'outcome' | 'identity'>;
type SourceRepairTarget = {
  fits(next: ReadableInstallationRegistration): boolean;
  prepare(next: ReadableInstallationRegistration, matched: TargetBinding, source: InstallationSource): Promise<() => Promise<void>>;
  committed(kind: SourceRepairKind): void;
};
export type AttachmentContextWrite = { readonly actor: AttachmentPerson;
  readonly scopeId?: string;
  audit?(config: ResolvedConfig, target?: boolean): RebindAudit;
  loadSource(root: string): Promise<ResolvedConfig>;
  inspectSource(root: string, scope: string, actor: AttachmentPerson, locked?: RegisteredInstallationBinding):
    Promise<{ source: InstallationSource; identity: InstallationIdentityRead }>;
  admitTarget(sourceRepair?: SourceRepairKind): Promise<void>;
  admitSource(config: ResolvedConfig, scope: string): Promise<void>;
};
const exists = (path: string) => lstat(path).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; });

export async function repairAttachedProject(store: FileProjectAttachmentStore, target: InstallationContextPorts['target'],
  reference: ReadableProjectAttachment, requireActiveTarget: Parameters<NonNullable<InstallationContextPorts['repairTarget']>>[1],
  refusal: 'PROJECT_ATTACHMENT_DENIED' | 'PROJECT_ATTACHMENT_CHANGED', write: AttachmentContextWrite): Promise<InstallationProjectContext> {
  return store.hold(async () => {
    const before = requireActiveTarget(await store.registration());
    await store.checkTarget(before, reference);
    const { projectRoot, scopeId } = before.source, { actor } = write;
    const config = await write.loadSource(projectRoot);
    const sourceStore = config.installation.profileMaxBytes < store.maxBytes
      ? new FileProjectAttachmentStore(config.productLayout, store.options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs) : null;
    const plan = async (registration: ReadableInstallationRegistration, locked: TargetBinding, source: InstallationSource) => {
      const observed = await target();
      const filesystemIdentity = await observeAttachmentFilesystemIdentity(observed);
      return planTargetRepair(registration, reference, locked, source, { ...observed, filesystemIdentity },
        (local, next) => store.fitsTarget(local, next) && (!sourceStore || sourceStore.fitsJoined(next))) ?? attachmentFailure(refusal);
    };

    // Keep the registration hold across A1 and A2. Check the prospective target before allowing an A1 effect.
    let sourceRepair: SourceRepairKind | undefined;
    await repairRegisteredInstallationSource(config, store.options, actor, scopeId, write.inspectSource,
      () => write.admitSource(config, scopeId), requireActiveTarget, {
        fits: next => store.fitsJoined(next),
        prepare: async (next, matched, source) => {
          await plan(next, matched, source);
          await store.checkTarget(before, reference);
          return () => store.checkTarget(before, reference);
        },
        committed: kind => { sourceRepair = kind; },
      }, write.audit?.(config));
    const current = requireActiveTarget(await store.registration());
    await store.checkTarget(current, reference);
    const installation = new FileInstallationIdentityStore(config.productLayout, config.configFile.writeLockTimeoutMs, undefined, config.installation);
    return installation.withRegisteredBinding(actor, async locked => {
      const observed = await write.inspectSource(projectRoot, scopeId, actor, locked).catch(() => attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE'));
      const next = await plan(current, locked, observed.source);
      await store.checkTarget(current, reference);
      await write.admitTarget(sourceRepair);
      const publish = () => store.writeTarget(current, reference, next.attachment, next.registration);
      const installationId = current.source.installationId;
      if (!next.registration && isDeepStrictEqual(reference.location, next.attachment.location)) await locked.commit('registration-only', publish);
      else await auditRebind(write.audit?.(config, true), { previousInstallationId: installationId, installationId, previousBinding: null, binding: null,
        class: REBIND_CLASS.deviceOnly, admission: { class: REBIND_CLASS.deviceOnly, basis: 'open-class' },
        target: { projectId: reference.projectId, operationId: next.operationId } },
      publishing => locked.commit('registration-only', () => { publishing(); return publish(); }), () => store.checkTarget(current, reference));
      return Object.freeze({ kind: 'attached', identity: observed.identity, source: current.source, attachment: next.attachment });
    });
  });
}

/** Whether every project still attached to a source is recorded where it stands now. One that moved along relocates before its source does, because a
 * reconciled registration takes no new file of the same path. */
export async function attachedProjectsArrived(registration: ReadableInstallationRegistration) {
  for (const { state, attachment: { location } } of registration.entries) {
    if (state === 'revoked') continue;
    const now = await captureAttachmentLocation(location.canonicalRoot).catch(() => null);
    if (!now || now.canonicalRoot !== location.canonicalRoot || now.inode !== location.inode
      || !('filesystemIdentity' in location ? await sameRecordedDisk(location, now.canonicalRoot) : now.device === location.device)) return false;
  }
  return true;
}
/** `approved`: asked under the registration's and the identity's lock, right before a source is recorded at its new place. */
export async function relocateInstallationProjectReference(root: string, scopeId: string, options: ConfigLoadOptions, source: InspectSource, witnessed = false,
  audit?: (config: ResolvedConfig, actor: AttachmentPerson) => RebindAudit, reconcileTarget?: AttachmentRelocationPorts['reconcileTarget'], approved?: () => Promise<void>,
  approval?: { readonly expect: string; admit(registry: ReadableInstallationRegistration, actor: AttachmentPerson): Promise<RebindAudit> }) {
  const config = await readAttachmentBootstrapConfig(root, options), store = new FileProjectAttachmentStore(config.productLayout, options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs);
  const local = localProjectAttachmentPorts(config, options, store); let approvedAudit: RebindAudit | undefined;
  return new ProjectAttachmentRelocationApplication({ config, store, actor: local.actor, authorize: local.authorize,
    location: () => captureAttachmentLocation(root), projectId: async () => { const project = await new FileProjectIdentityStore(root, config.configFile.writeLockTimeoutMs).read(); return project.status === 'available' ? project.value.projectId : null; },
    exists, ...(reconcileTarget ? { reconcileTarget } : {}),
    publish: (before, after, settle) => relocateProjectAttachment(config, before, after, settle),
    ...(approval ? { admitApproved: async (registry: ReadableInstallationRegistration) => { approvedAudit = await approval.admit(registry, local.actor); } } : {}),
    async publishTarget(registry, reference, after, next, check) {
      const { installationId } = registry.source;
      await auditRebind(approvedAudit, { previousInstallationId: installationId, installationId, previousBinding: null, binding: null,
        class: REBIND_CLASS.moved, admission: { class: REBIND_CLASS.moved, basis: 'human-tty' }, target: { projectId: reference.projectId, operationId: randomUUID() } },
      async publishing => { await check(); await store.checkTarget(registry, reference); publishing(); await store.writeTarget(registry, reference, after, next); }, () => store.checkTarget(registry, reference));
    },
    reconcileSource: (registration, restore) => reconcileSource(config, store, registration, local.actor, source, restore ? 'restore' : 'person', approved, undefined, audit?.(config, local.actor)),
  }).apply(scopeId, witnessed, approval?.expect);
}

/** Called only from write entries after the target's principal/scope/reference checks. */
export async function repairRegisteredInstallationSource(config: ResolvedConfig, options: ConfigLoadOptions, actor: AttachmentPerson, scopeId: string,
  source: InspectSource, admit: () => Promise<void>, requireActiveTarget?: (current: ReadableInstallationRegistration | null) => void,
  targetRepair?: SourceRepairTarget, audit?: RebindAudit) {
  const store = new FileProjectAttachmentStore(config.productLayout, options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs);
  const matches = (record: ReadableInstallationRegistration | null): record is ReadableInstallationRegistration =>
    !!record && !record.unregistered && record.source.projectRoot === config.projectRoot && record.source.scopeId === scopeId
      && record.source.companyId === config.company.id && record.source.owner.issuer === delegationOwner(actor).issuer
      && record.source.owner.subject === delegationOwner(actor).subject;
  const observed = await store.registration().catch(() => null);
  if (!matches(observed) || await store.attachment()) return;
  if (observed.schemaVersion !== 3 || !observed.lineage) {
    const before = observed.source.location, current = await captureAttachmentLocation(config.productLayout.root).catch(() => null);
    // With no lineage, only a changed L1 source can take S1 or S2.
    if (!current || 'filesystemIdentity' in before || (before.canonicalRoot === current.canonicalRoot
      && before.inode === current.inode && before.device === current.device)) return;
  }
  await store.hold(async () => {
    const registration = await store.registration();
    requireActiveTarget?.(registration);
    if (!matches(registration) || await store.attachment()) return;
    await reconcileSource(config, store, registration, actor, source, 'automatic', admit, targetRepair, audit);
  });
}

async function reconcileSource(config: ResolvedConfig, store: FileProjectAttachmentStore, registration: ReadableInstallationRegistration,
  actor: AttachmentPerson, inspect: InspectSource, mode: 'automatic' | 'restore' | 'person', admit?: () => Promise<void>,
  targetRepair?: SourceRepairTarget, audit?: RebindAudit) {
  const installation = new FileInstallationIdentityStore(config.productLayout, config.configFile.writeLockTimeoutMs, undefined, config.installation);
  return installation.withRegisteredBinding(actor, async locked => {
    const before = registration.source;
    if (locked.identity.installationId !== before.installationId) {
      if (mode === 'automatic') return;
      return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
    }
    if (mode === 'automatic' && locked.outcome !== 'match'
      && (locked.outcome !== 'relocated' || classifyInstallationRebinding(locked.binding, locked.capture) !== REBIND_CLASS.deviceOnly)) return;
    if (mode === 'restore' && locked.outcome !== 'match'
      && classifyInstallationRebinding(locked.binding, locked.capture) !== REBIND_CLASS.deviceOnly) {
      await auditRebindRefusal(audit);
      throw new InstallationIdentityError('INSTALLATION_IDENTITY_REBIND_REQUIRED');
    }
    const { canonicalRoot, device, inode } = locked.capture;
    const expected = { ...before, location: { canonicalRoot, device, inode } };
    const planned = planSourceRepair(registration, locked, expected, candidate => store.fitsJoined(candidate)
      && (!targetRepair || targetRepair.fits(candidate)));
    if (mode === 'automatic' && !planned) return;
    const { source } = await inspect(config.projectRoot, before.scopeId, actor, locked);
    if (source.projectId !== before.projectId || source.companyId !== before.companyId || source.scopeId !== before.scopeId
      || source.owner.issuer !== before.owner.issuer || source.owner.subject !== before.owner.subject) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
    if (planned) {
      if (JSON.stringify(source) !== JSON.stringify(expected)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
      const lineage = registration.schemaVersion === 3 ? registration.lineage : undefined;
      if (targetRepair && lineage) {
        const key = locked.binding && attachmentBindingKey(locked.binding);
        if (lineage.fromBinding !== key && lineage.toBinding !== key) return;
      }
      const checkTarget = await targetRepair?.prepare(planned.next, {
        identity: locked.identity, capture: locked.capture, binding: planned.kind === 'registration-only' ? locked.binding : locked.candidate, outcome: 'match',
      }, source);
      await admit?.();
      await checkTarget?.();
      await auditSourceRepair(audit, locked, registration, planned.next, planned.kind, () => store.writeJoined(registration, planned.next), () => store.checkRegistration(registration));
      targetRepair?.committed(planned.kind);
    } else if (mode !== 'automatic') {
      // At a moved source, the old root and the retained binding's root both have to be absent.
      if (before.projectRoot !== source.projectRoot && await exists(before.projectRoot)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
      if (locked.binding && locked.binding.canonicalRoot !== source.location.canonicalRoot && await exists(locked.binding.canonicalRoot))
        return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
      await admit?.();
      const { lineage: ignored, ...retained } = { lineage: undefined, ...registration }; void ignored;
      const next = readableInstallationRegistrationSchema.parse({ ...retained, schemaVersion: 3, source });
      await auditSourceRepair(audit, locked, registration, next, locked.outcome === 'match' ? 'registration-only' : mode === 'restore' ? 'device-only' : 'person',
        () => store.writeJoined(registration, next), () => store.checkRegistration(registration));
    }
    return { schemaVersion: 1, status: 'relocated', installationId: before.installationId };
  });
}
