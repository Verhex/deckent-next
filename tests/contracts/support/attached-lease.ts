import { expect } from 'vitest';
import { configuredProjectAttachment, executeConfiguredProjectAttachment } from '#composition/core/installation/index.js';
import { configuredModelProfiles, resolveConfiguredModelUse } from '#composition/core/model-use/index.js';
import { revokeConfiguredModelUse } from '#composition/core/model-use-grant/index.js';
import { loadConfiguredScopeContext, type configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
import type { ProjectAttachmentApplication } from '#engine/index.js';
import { snapshotBytes } from './rebind-history.js';

interface AttachedLease { readonly f: { readonly a: string; readonly b: string; readonly options: { env: Record<string, string> } };
  readonly target: { readonly store: ReturnType<typeof configuredAttachmentStore>; readonly app: ProjectAttachmentApplication };
  readonly attached: Awaited<ReturnType<ProjectAttachmentApplication['apply']>>; readonly sourceProfile: ReturnType<typeof configuredModelProfiles>[number] }
/** The attached project's lease: detached, given back, revoked and given back under a fresh preview only. `sourceState`: the source's first image, taken before any of the steps. */
export async function exerciseAttachedLease({ f, target, attached, sourceProfile }: AttachedLease, sourceState: Awaited<ReturnType<typeof snapshotBytes>>) {
  await target.app.detach(attached.attachment.projectId);
  expect((await target.store.registration())?.entries[0]?.modelLease?.state).toBe('revoked');
  const restoreApp = await configuredProjectAttachment(f.b, f.options), restorePlan = await restoreApp.preview('target');
  await executeConfiguredProjectAttachment(f.b, { action: 'restore', projectId: attached.attachment.projectId, expect: restorePlan.planDigest }, f.options);
  const renewedContext = await loadConfiguredScopeContext(f.b, 'target', f.options, 'read'), renewed = configuredModelProfiles(renewedContext.config).find(profile => profile.scopeId === 'target')!;
  expect((await resolveConfiguredModelUse(f.b, renewed, renewedContext.principal, f.options))?.sourceProfile).toEqual(sourceProfile);
  await executeConfiguredProjectAttachment(f.b, { action: 'restore', projectId: attached.attachment.projectId, expect: restorePlan.planDigest }, f.options);
  await revokeConfiguredModelUse(f.b, attached.attachment.projectId, f.options);
  await expect(executeConfiguredProjectAttachment(f.b, { action: 'restore', projectId: attached.attachment.projectId, expect: restorePlan.planDigest }, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  const freshRestore = await restoreApp.preview('target');
  expect(freshRestore.existing).toBe('revoked');
  await executeConfiguredProjectAttachment(f.b, { action: 'restore', projectId: attached.attachment.projectId, expect: freshRestore.planDigest }, f.options);
  expect(await snapshotBytes(f.a)).toEqual(sourceState);
}
