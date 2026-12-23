export { previewSuppliedInstallation } from './internal/preview.js';
export { inspectSuppliedInstallation } from './internal/evidence.js';
export { applySuppliedInstallation, resumeInstallation } from './internal/apply.js';
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ InstallationApplyChoices } from './internal/apply.js';
export { inspectRestoredInstallation, verifiedFirstPublicationPolicy, applyPolicyTemplateInstallation, inspectPolicyTemplate, inspectAnchoredPolicyTemplate, openPermissionModesInstallation, unmarkedPerson, openOwnerBaselineInstallation, inspectOwnerBaselineInstallation, previewPolicyTemplateInstallation, upgradePolicyTemplateInstallation } from './internal/policy-template.js';
export { installConfiguredExecutionPool } from './internal/pool.js';
export { applyPolicyTemplateInstallationWithSecretDefault, defaultSecretStore, inspectSetupRegistration, resumePolicyTemplateFinalSteps } from './internal/secret-default.js';
export { openOwnPermissionMode } from './internal/own-permission-mode.js';
export { previewConfiguredUninstall, applyConfiguredUninstall } from './internal/uninstall.js';

export { configuredProjectAttachment } from './internal/attachment.js';
export { executeConfiguredProjectAttachment, inspectSetupGlobalFolder } from './internal/global-folder.js';
export { assertShownFolder } from './internal/global-folder-state.js';
export { relocateConfiguredProjectAttachment } from '#composition/core/attachment-lifecycle/index.js';
