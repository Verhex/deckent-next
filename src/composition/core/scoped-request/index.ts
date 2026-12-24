export { catalogWriteFailure, withPeerInventory, ensureConfiguredTerminalIdentity, preflightConfiguredTerminalIdentity, inspectConfiguredInstallationBinding, resolveConfiguredInstallationIdentity, loadConfiguredInstallationIdentity, loadConfiguredProjectIdentity, requireConfiguredProjectIdentity, loadConfiguredScopeContext, loadScopeContextBeforeUpgrade, loadScopeAuthorityBeforeUpgrade, loadRelocationContext, inspectSourceBeforeUpgrade, loadMovedInstallation, loadScopeContextHeldByBackup, heldByRequiredBackup, configuredLedgerIsCurrent, loadConfiguredScopeAuthority, preflightConfiguredRunControl, loadConfiguredPeerScopeContext, withScopeAudit, type FirstUse } from './internal/context.js';
export { registerConfiguredScopesAtStart } from './internal/registry.js';
export { configuredInstallationProjectContext, configuredAttachmentStore, configuredRebindAudit, inspectConfiguredInstallationSource, resolveConfiguredScopeMembership } from '#composition/core/root/index.js';
export { openConfiguredLedger } from './internal/ledger.js';
export { plainMacosRebinding } from './internal/rebind.js';
export { personMarkerFloor, personWitness, unmarkedCaller } from './internal/person-witness.js';
