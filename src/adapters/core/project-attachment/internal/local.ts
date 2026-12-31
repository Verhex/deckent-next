import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { attachmentFailure, assertAuthorityWitness, sameProjectAttachmentAuthority, type ProjectAttachmentPorts } from '#engine/index.js';
import { FileProjectIdentityStore, FileInstallationIdentityStore, readInstallationFile } from '#adapters/core/installation-files/index.js';
import { readLocalOsIdentity, localPrincipalChannel, localPrincipalPeer, attestLocalInteractiveTerminal } from '#adapters/core/local-principal/index.js';
import { automationMarker, productResourcePath, type ResolvedConfig, type ConfigLoadOptions } from '#platform/index.js';
import { readAttachmentBootstrapConfig } from './bootstrap.js';
import { FileProjectAttachmentStore, captureAttachmentLocation, observeAttachmentFilesystemIdentity, standsWhereRecorded } from './store.js';
/** Only metadata/bootstrap ports. Provider, policy and config mutation stay with their existing applications. */
export function localProjectAttachmentPorts(config: ResolvedConfig, options: ConfigLoadOptions, store: FileProjectAttachmentStore): Pick<ProjectAttachmentPorts, 'actor' | 'authorize' | 'target' | 'ensureProject' | 'retainsAttachment' | 'observeFilesystemIdentity'> {
  const root = config.projectRoot, { issuer, subject } = readLocalOsIdentity();
  return { observeFilesystemIdentity: observeAttachmentFilesystemIdentity, actor: { issuer, subject },
    async authorize() {
      const env = options.env ?? process.env;
      await assertAuthorityWitness('project.attach', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), { attest: async () =>
        !automationMarker(process.env, config.cli.agentEnvironment) && !automationMarker(env, config.cli.agentEnvironment) && await attestLocalInteractiveTerminal() });
      await FileInstallationIdentityStore.assertTransferAllowed();
    },
    async target(registration) {
      const location = await captureAttachmentLocation(root), fresh = await readAttachmentBootstrapConfig(root, options);
      const project = await new FileProjectIdentityStore(root, config.configFile.writeLockTimeoutMs).read();
      const entry = registration.entries.find(item => item.attachment.location.canonicalRoot === location.canonicalRoot);
      const bytes = await Promise.all((['config', 'policy', 'bindings', 'projectAttachment'] as const).map(resource => {
        const path = productResourcePath(fresh.productLayout, resource);
        return readInstallationFile({ root: dirname(path), path, maxBytes: config.installation.profileMaxBytes });
      }));
      const differentProject = registration.schemaVersion === 3 && project.status === 'available' && entry?.attachment.projectId !== project.value.projectId;
      if ((!entry || differentProject) && bytes.some(value => value !== null)) {
        if (registration.schemaVersion === 3 && project.status === 'available' && fresh.installation.sharedRegistrationId === registration.registrationId) {
          const previous = registration.entries.find(item => item.attachment.projectId === project.value.projectId);
          const local = await store.attachment();
          if (previous?.state === 'active' && local && local.companyId === fresh.company.id && sameProjectAttachmentAuthority(previous.attachment, local))
            return attachmentFailure('PROJECT_ATTACHMENT_TARGET_MOVED', previous.attachment.location.canonicalRoot);
        }
        return attachmentFailure('PROJECT_ATTACHMENT_INVALID');
      }
      if (await lstat(productResourcePath(fresh.productLayout, 'installationIdentity')).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; })) return attachmentFailure('PROJECT_ATTACHMENT_INVALID');
      return { location, projectId: project.status === 'available' ? project.value.projectId : null, companyId: fresh.company.id, writeRoot: fresh.productLayout.root,
        configDigest: createHash('sha256').update(JSON.stringify([fresh.productLayout.revision, bytes])).digest('hex') };
    },
    async retainsAttachment(location) {
      const present = (path: string) => lstat(path).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; });
      // A folder that is not the recorded one (missing, or the empty mount point of a disk that is not connected) or cannot be read counts as one that still has its record: the person is told rather than not.
      try { return !await standsWhereRecorded(location) || await present(productResourcePath((await readAttachmentBootstrapConfig(location.canonicalRoot, options)).productLayout, 'projectAttachment')); }
      catch { return true; }
    },
    async ensureProject(projectId) {
      const project = await new FileProjectIdentityStore(root, config.configFile.writeLockTimeoutMs, projectId).loadOrCreate();
      if (project.projectId !== projectId) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
    },
  };
}
