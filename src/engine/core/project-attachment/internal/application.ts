import { attachmentRelocationDigest, requireRegisteredScope } from './relocation.js';
import { isCodedError } from '#platform/index.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { installationRegistrationSchema, readableInstallationRegistrationSchema, projectAttachmentSchema, identitySchema, persistedUuid, isNewAttachmentRegistration, isNewAttachment, type AttachmentRevocation, type FilesystemIdentity, type ReadableInstallationRegistration as InstallationRegistration, type InstallationSource,
  type ProjectAttachment, type AttachmentLocation, type AttachmentPerson, type AttachmentPreparation } from '#domain/index.js';
import { attachmentFailure, existingSharedIdentity, sameAttachmentPerson, matchesObservedAttachmentLocation, matchesObservedAttachmentSource, type InstallationProjectContext } from './context.js';
import type { InstallationIdentityRead } from '#engine/core/bootstrap-identity/index.js';

export interface AttachmentRegistryPort {
  registration(): Promise<InstallationRegistration | null>;
  hold<T>(work: () => Promise<T>): Promise<T>;
  writeRevocation(expected: InstallationRegistration, change: AttachmentRevocation): Promise<void>;
  attachment?(): Promise<import('#domain/index.js').ReadableProjectAttachment | null>;
  write(expected: InstallationRegistration | null, next: InstallationRegistration, targetDigest?: string): Promise<void>;
  writeJoined?(expected: InstallationRegistration, next: InstallationRegistration): Promise<void>;
  /** Under the hold: a first record in place of exactly this removed one, of any readable version. */
  replaceRemoved(expected: InstallationRegistration, next: InstallationRegistration, targetDigest?: string): Promise<void>;
}
/** A removed record that connects nothing any more: only its own person may register another source in its place. */
export const isRemovedRegistration = (record: InstallationRegistration, actor: AttachmentPerson) => record.unregistered === true
  && sameAttachmentPerson(record.source.owner, actor) && record.entries.every(entry => entry.state === 'revoked');
export interface ProjectAttachmentPorts {
  readonly store: AttachmentRegistryPort;
  /** The folder that holds the registry when this application was opened (its file identity, or its path while it does not exist); part of every plan a person approves. */
  readonly folder?: string | null;
  readonly actor: AttachmentPerson;
  observeFilesystemIdentity?(location: AttachmentLocation): Promise<FilesystemIdentity | null>;
  observe?<T>(work: () => Promise<T>): Promise<T>;
  authorize(): Promise<void>;
  source(root: string, scopeId: string, actor: AttachmentPerson): Promise<{ readonly source: InstallationSource; readonly identity: InstallationIdentityRead }>;
  target(registration: InstallationRegistration): Promise<{ readonly location: AttachmentLocation; readonly projectId: string | null; readonly companyId: string; readonly configDigest: string; readonly writeRoot?: string }>;
  preparation?(source: InstallationSource): Promise<AttachmentPreparation>;
  ensureProject(projectId: string): Promise<void>;
  /** Whether the recorded project folder still holds its own attachment record, or cannot be asked now. */
  retainsAttachment?(location: InstallationRegistration['entries'][number]['attachment']['location']): Promise<boolean>;
  verify?(attachment: Pick<ProjectAttachment, 'scopeId'>): Promise<unknown>;
  /** The ordinary scoped read of the project here: its proven connection, or null where it is not an attached project. */
  attached?(scopeId: string): Promise<InstallationProjectContext | null>;
  install(attachment: ProjectAttachment, identity: () => Promise<InstallationIdentityRead>): Promise<unknown>;
}
/** In a v3 record a person gives back only model permission: the binding stands, and its lease was withdrawn or never finished. */
const lacksModelUse = (entry: InstallationRegistration['entries'][number]) => entry.state === 'active' && entry.modelLease?.state !== 'active';
type AttachmentTarget = Awaited<ReturnType<ProjectAttachmentPorts['target']>>;
async function existingConnection(ports: ProjectAttachmentPorts, registration: InstallationRegistration, target: AttachmentTarget, scopeId: string, proven: boolean | null) {
  const { actor } = ports, joined = registration.schemaVersion === 3 && !!ports.store.writeJoined;
  const entry = registration.entries.find(item => item.attachment.location.canonicalRoot === target.location.canonicalRoot);
  if (!entry) return;
  if (entry.attachment.scopeId !== scopeId) return 'wrong-scope';
  if (entry.state === 'pending') return 'pending';
  const mine = sameAttachmentPerson(entry.attachment.actor, actor), withdrawn = entry.modelLease?.state === 'revoked';
  const here = entry.attachment.projectId === target.projectId && (proven ?? await matchesObservedAttachmentLocation(ports, entry.attachment.location, target.location));
  if (entry.state === 'revoked' || withdrawn) {
    if (isNewAttachmentRegistration(registration) && !(joined && lacksModelUse(entry))) return 'fenced';
    if (!mine) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    return here ? 'revoked' : attachmentFailure('PROJECT_ATTACHMENT_INVALID');
  }
  if (joined && lacksModelUse(entry) && mine && here) return 'no-model-use';
  return 'active';
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Inventory and project journal are separate settlements. Pending inventory never authorizes a session. */
export class ProjectAttachmentApplication {
  constructor(private readonly ports: ProjectAttachmentPorts) {}
  /** Read only before the CLI card. The writer checks again under the registration lock, for a v3 record against the returned digest. */
  async checkRelocationScope(scopeId: string) {
    const { store, actor } = this.ports, registry = await store.registration();
    if (!registry || !sameAttachmentPerson(registry.source.owner, actor)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    const reference = await store.attachment?.();
    if (reference && (reference.registrationId !== registry.registrationId || !sameAttachmentPerson(reference.actor, actor)))
      return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    requireRegisteredScope((reference ?? registry.source).scopeId, scopeId);
    return reference && registry.schemaVersion === 3 ? attachmentRelocationDigest(registry, reference, (await this.ports.target(registry)).location) : undefined;
  }
  private async currentSource(registration: InstallationRegistration) {
    if (!sameAttachmentPerson(registration.source.owner, this.ports.actor)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    const { projectRoot, scopeId } = registration.source;
    const observed = await this.ports.source(projectRoot, scopeId, this.ports.actor).catch((error: unknown) => {
      if (isCodedError(error, 'PROJECT_ATTACHMENT_READ_LIMIT')) throw error;
      return attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE', projectRoot, scopeId);
    });
    if (!await matchesObservedAttachmentSource(this.ports, registration.source, observed.source)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED', projectRoot, scopeId);
    existingSharedIdentity(observed.identity, projectRoot, scopeId);
    return observed.identity;
  }
  private async assertWritable(registration: InstallationRegistration | null, attach = false) {
    if ((isNewAttachmentRegistration(registration) && !(attach && this.ports.store.writeJoined))
      || isNewAttachment(await this.ports.store.attachment?.())) return attachmentFailure('PROJECT_ATTACHMENT_NEWER_RECORD');
  }
  /** Whether a binding of a v3 record that lacks model permission is the one in force here; null for any other. The ordinary scoped read decides, also before a
   * write records a restart's new device number: it proves machine, folder and membership of the project and its source. What it read is this very record. */
  private async proven(registration: InstallationRegistration, { projectId }: AttachmentTarget) {
    const entry = registration.entries.find(item => item.attachment.projectId === projectId), { attached } = this.ports;
    if (registration.schemaVersion !== 3 || !attached || !entry || !lacksModelUse(entry)) return null;
    await this.ports.store.attachment?.(); // a reference in a format this version does not know is named as such
    const here = await attached(entry.attachment.scopeId).catch(() => null);
    return here?.kind === 'attached' && isDeepStrictEqual(here.attachment, entry.attachment) && isDeepStrictEqual(here.source, registration.source)
      && here.identity.status === 'available' && here.identity.value.installationId === registration.source.installationId;
  }
  registrationPreview(root: string, scopeId: string) { return this.ports.observe ? this.ports.observe(() => this.registrationPreviewCore(root, scopeId)) : this.registrationPreviewCore(root, scopeId); }
  private async registrationPreviewCore(root: string, scopeId: string) {
    const observed = await this.ports.source(root, scopeId, this.ports.actor);
    existingSharedIdentity(observed.identity);
    const current = await this.ports.store.registration();
    const replaces = !!current && await this.replaces(current, observed.source), dropsProjects: string[] = [];
    if (current && !replaces && !await matchesObservedAttachmentSource(this.ports, current.source, observed.source)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
    // The person sees which folders lose their registration: a project removed by deckent before has nothing left to lose.
    if (replaces) for (const { attachment: { location } } of current!.entries)
      if (await this.ports.retainsAttachment?.(location) ?? true) dropsProjects.push(location.canonicalRoot);
    return Object.freeze({ schemaVersion: 1 as const, status: 'preview' as const, source: observed.source, ...(dropsProjects.length ? { dropsProjects } : {}),
      planDigest: digest({ operation: 'installation.register.v1', source: observed.source, current, folder: this.ports.folder, ...(dropsProjects.length ? { dropsProjects } : {}) }) });
  }
  /** `freshTarget`: the automatic registration (it never reactivates a record) and its folder; `target`: the folder a person was shown. */
  async register(root: string, scopeId: string, expect: string, freshTarget?: string, target?: string) {
    await this.ports.authorize();
    // Refuse invalid source before creating the global lock or state directory.
    const preview = await this.registrationPreview(root, scopeId);
    if (preview.planDigest !== expect) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
    return this.ports.store.hold(async () => {
      const currentPreview = await this.registrationPreview(root, scopeId);
      if (currentPreview.planDigest !== expect) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
      const current = await this.ports.store.registration();
      const { source } = preview, replaces = !!current && await this.replaces(current, source);
      // Unasked, a record gives way only when it is another installation's and lists no project: a removed source is never reactivated here.
      if (current && freshTarget !== undefined && (!replaces || current.entries.length || current.source.installationId === source.installationId)) return null;
      if (!await this.registrationWrites(current, source)) return current;
      if (current && !replaces) {
        const next = installationRegistrationSchema.parse({ ...current, unregistered: false }); await this.ports.store.write(current, next, target); return next; }
      const next = installationRegistrationSchema.parse({ schemaVersion: 1, registrationId: randomUUID(), source, entries: [] });
      await (current ? this.ports.store.replaceRemoved(current, next, freshTarget ?? target) : this.ports.store.write(null, next, freshTarget ?? target)); return next;
    });
  }
  /** Another source takes the place of a removed record; the same source reactivates its own. */
  private async replaces(current: InstallationRegistration, source: InstallationSource) {
    return isRemovedRegistration(current, this.ports.actor) && !await matchesObservedAttachmentSource(this.ports, current.source, source);
  }
  /** Whether `register` writes over this record: a live one stays as it is; an absent or removed one must be admitted. */
  private async registrationWrites(current: InstallationRegistration | null, source: InstallationSource) {
    if (current && !current.unregistered) return false;
    await this.assertWritable(current && await this.replaces(current, source) ? null : current);
    return true;
  }
  /** The code `register` would refuse this source with, by its own preview and admission; `null` when it would not. Writes nothing. */
  async registrationRefusal(root: string, scopeId: string) {
    try {
      const { source } = await this.registrationPreview(root, scopeId);
      await this.registrationWrites(await this.ports.store.registration(), source);
      return null;
    } catch (error) {
      if (isCodedError(error, 'PROJECT_ATTACHMENT_CHANGED') || isCodedError(error, 'PROJECT_ATTACHMENT_NEWER_RECORD')) return error.code;
      throw error;
    }
  }
  preview(scopeId: string) { return this.inspect(scopeId); }
  private inspect(scopeId: string, held?: InstallationRegistration) {
    const read = () => this.previewCore(scopeId, held);
    return this.ports.observe ? this.ports.observe(read) : read();
  }
  private async previewCore(scopeId: string, held?: InstallationRegistration) {
    identitySchema.parse(scopeId);
    const registration = held ?? await this.ports.store.registration();
    if (!registration || registration.unregistered) return attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE');
    const unlike = await this.currentSource(registration).then(() => null, (error: unknown) => ({ error }));
    if (unlike && !(registration.schemaVersion === 3 && isCodedError(unlike.error, 'PROJECT_ATTACHMENT_CHANGED'))) throw unlike.error;
    const target = await this.ports.target(registration), proven = await this.proven(registration, target);
    if (unlike && !proven) throw unlike.error;
    const preparation = this.ports.preparation ? await this.ports.preparation(registration.source) : null;
    if (target.location.canonicalRoot === registration.source.projectRoot || target.companyId !== registration.source.companyId) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    const existing = await existingConnection(this.ports, registration, target, scopeId, proven);
    return Object.freeze({ schemaVersion: 1 as const, status: 'preview' as const, ...(existing && { existing }), scopeId, actor: this.ports.actor,
      registrationId: registration.registrationId, source: registration.source, target, preparation,
      planDigest: digest({ operation: 'project.attach.v1', registration, target, scopeId, actor: this.ports.actor, preparation, folder: this.ports.folder }) });
  }
  async offer(scopeId: string) {
    const registry = await this.ports.store.registration(); if (!registry || registry.unregistered) return { kind: 'none' as const };
    const preview = await this.inspect(scopeId, registry);
    if (preview.existing) return { kind: 'none' as const };
    if (!preview.preparation) return attachmentFailure('PROJECT_ATTACHMENT_INVALID');
    return { kind: 'ready' as const, scopeId, path: preview.target.location.canonicalRoot, writeRoot: preview.target.writeRoot ?? preview.target.location.canonicalRoot,
      planDigest: preview.planDigest, preparation: preview.preparation };
  }
  async apply(scopeId: string, expect: string, commandId: string) {
    persistedUuid().parse(commandId);
    if (!/^[a-f0-9]{64}$/.test(expect)) return attachmentFailure('PROJECT_ATTACHMENT_INVALID');
    await this.ports.authorize();
    const initial = await this.preview(scopeId);
    const resume = (await this.ports.store.registration())?.entries.find(item => item.attachment.commandId === commandId);
    if (!resume && initial.planDigest !== expect) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
    return this.ports.store.hold(async () => {
      let registration = await this.ports.store.registration();
      if (!registration || registration.unregistered) return attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE');
      await this.assertWritable(registration, true);
      const current = await this.inspect(scopeId, registration);
      const write = async (expected: InstallationRegistration, next: InstallationRegistration) => {
        if (expected.schemaVersion === 3 && this.ports.store.writeJoined) await this.ports.store.writeJoined(expected, next);
        else await this.ports.store.write(expected, next);
      };
      let entry = registration.entries.find(item => item.attachment.commandId === commandId);
      if (entry) {
        if (entry.preparationDigest && entry.preparationDigest !== current.preparation?.digest) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
        if (entry.planDigest !== expect || entry.attachment.scopeId !== scopeId || !sameAttachmentPerson(entry.attachment.actor, this.ports.actor)
          || JSON.stringify(entry.attachment.location) !== JSON.stringify(current.target.location)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
        if (entry.state === 'revoked') return attachmentFailure('PROJECT_ATTACHMENT_REVOKED');
      } else {
        if (current.planDigest !== expect || current.existing) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
        entry = { attachment: projectAttachmentSchema.parse({ schemaVersion: 1, registrationId: registration.registrationId,
          projectId: current.target.projectId ?? randomUUID(), companyId: registration.source.companyId, scopeId, actor: this.ports.actor,
          location: current.target.location, commandId }), planDigest: expect, state: 'pending' as const, ...(current.preparation ? { preparationDigest: current.preparation.digest } : {}) };
        const next = readableInstallationRegistrationSchema.parse({ ...registration,
          ...(current.preparation && registration.schemaVersion === 1 ? { schemaVersion: 2 } : {}), entries: [...registration.entries, entry] });
        await write(registration, next); registration = next;
      }
      const attachment = projectAttachmentSchema.parse(entry.attachment);
      await this.ports.ensureProject(attachment.projectId);
      await this.currentSource(registration);
      const result = entry.state === 'active' && this.ports.verify ? await this.ports.verify(attachment) : await this.ports.install(attachment, () => this.currentSource(registration!));
      await this.currentSource(registration);
      if (entry.state !== 'active') {
        await write(registration, readableInstallationRegistrationSchema.parse({ ...registration,
          entries: registration.entries.map(item => item.attachment.projectId === attachment.projectId ? { ...item, state: 'active' } : item) }));
      }
      return Object.freeze({ schemaVersion: 1 as const, status: 'attached' as const, attachment, installationId: registration.source.installationId, result, preparation: current.preparation });
    });
  }
  async revoke(projectId: string) {
    await this.ports.authorize();
    return this.ports.store.hold(async () => {
      const current = await this.ports.store.registration();
      if (!current) return attachmentFailure('PROJECT_ATTACHMENT_UNAVAILABLE');
      await this.currentSource(current);
      if (!current.entries.some(item => item.attachment.projectId === projectId)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
      if (current.schemaVersion === 3) { await this.ports.store.writeRevocation(current, { action: 'revoke', projectId }); return { schemaVersion: 1 as const, status: 'revoked' as const, projectId }; }
      const next = installationRegistrationSchema.parse({ ...current, entries: current.entries.map(item => item.attachment.projectId === projectId ? { ...item, state: 'revoked' } : item) });
      await this.ports.store.write(current, next); return { schemaVersion: 1 as const, status: 'revoked' as const, projectId };
    });
  }
  async restore(projectId: string, expect: string) {
    await this.ports.authorize();
    return this.ports.store.hold(async () => {
      const registry = await this.ports.store.registration(), entry = registry?.entries.find(item => item.attachment.projectId === projectId);
      if (!registry || registry.unregistered || !entry || !sameAttachmentPerson(entry.attachment.actor, this.ports.actor)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
      const replay = entry.restoreDigest === expect && entry.state === 'active' && entry.modelLease?.state !== 'revoked';
      const joined = registry.schemaVersion === 3 && !!this.ports.store.writeJoined && (replay || lacksModelUse(entry));
      if (registry.schemaVersion === 3 && this.ports.store.writeJoined && entry.state === 'revoked') return attachmentFailure('PROJECT_ATTACHMENT_REVOKED');
      if (!joined) await this.assertWritable(registry);
      await this.ports.store.attachment?.(); // a reference in a format this version does not know refuses before the first write
      const current = await this.inspect(entry.attachment.scopeId, registry);
      if (!(await this.proven(registry, current.target) ?? await matchesObservedAttachmentLocation(this.ports, entry.attachment.location, current.target.location)) || current.target.projectId !== projectId) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
      if (replay ? entry.preparationDigest !== current.preparation?.digest : current.planDigest !== expect) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
      if (!replay) { const { modelLease: ignored, ...retained } = entry; void ignored;
        const next = readableInstallationRegistrationSchema.parse({ ...registry, schemaVersion: joined ? 3 : 2, entries: registry.entries.map(item => item === entry ? { ...retained,
          state: 'active', restoreDigest: expect, ...(current.preparation ? { preparationDigest: current.preparation.digest } : {}) } : item) });
        if (joined) await this.ports.store.writeJoined!(registry, next); else await this.ports.store.write(registry, next); }
      return Object.freeze({ schemaVersion: 1 as const, status: 'attached' as const, attachment: entry.attachment, installationId: registry.source.installationId,
        preparation: current.preparation, result: { status: 'restored' } });
    });
  }
  async detach(projectId: string) {
    await this.ports.authorize();
    return this.ports.store.hold(async () => {
      const current = await this.ports.store.registration();
      if (!current || !sameAttachmentPerson(current.source.owner, this.ports.actor)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
      const entry = current.entries.find(item => item.attachment.projectId === projectId);
      if (!entry || !sameAttachmentPerson(entry.attachment.actor, this.ports.actor)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
      if (current.schemaVersion === 3) { await this.ports.store.writeRevocation(current, { action: 'detach', projectId }); return { schemaVersion: 1, status: 'detached', projectId }; }
      const next = installationRegistrationSchema.parse({ ...current, schemaVersion: 2, entries: current.entries.map(item => item === entry ? { ...item, state: 'revoked',
        ...(item.modelLease ? { modelLease: { ...item.modelLease, state: 'revoked' } } : {}) } : item) });
      await this.ports.store.write(current, next); return { schemaVersion: 1, status: 'detached', projectId };
    });
  }
  async unregister() {
    await this.ports.authorize();
    return this.ports.store.hold(async () => {
      const current = await this.ports.store.registration();
      if (!current || !sameAttachmentPerson(current.source.owner, this.ports.actor)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
      if (current.entries.some(item => item.state !== 'revoked')) return attachmentFailure('PROJECT_ATTACHMENT_SOURCE_REGISTERED');
      if (current.schemaVersion === 3) { await this.ports.store.writeRevocation(current, { action: 'unregister' }); return { schemaVersion: 1, status: 'unregistered' }; }
      const next = installationRegistrationSchema.parse({ ...current, schemaVersion: 2, unregistered: true });
      await this.ports.store.write(current, next); return { schemaVersion: 1, status: 'unregistered' };
    });
  }

}
