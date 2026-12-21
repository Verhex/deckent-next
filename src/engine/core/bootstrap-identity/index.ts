export { relocationControl, verifyMove, type MoveCheck } from './internal/relocation-control.js';
export { InstallationIdentityError } from './internal/installation-identity.js';
export { assessInstallationBinding, classifyInstallationRebinding, policyRebindAdmission } from './internal/installation-identity.js';
export type { RebindAdmission, InstallationIdentityResolutionInput, InstallationIdentityResolutionView, RegisteredInstallationBinding, SourceRepairKind } from './internal/installation-identity.js';
export type { InstallationIdentityStore, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ InstallationIdentityErrorCode, InstallationBindingSource, InstallationBindingCapability, InstallationIdentityRead,
  /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ InstallationBindingObservation, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ InstallationBindingAssessment } from './internal/installation-identity.js';
export { ProjectIdentityError } from './internal/project-identity.js';
export type { ProjectIdentityStore, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ ProjectIdentityErrorCode, IdentityRead } from './internal/project-identity.js';
