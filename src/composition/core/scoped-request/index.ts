export { catalogWriteFailure, withPeerInventory, ensureConfiguredTerminalIdentity, preflightConfiguredTerminalIdentity, inspectConfiguredInstallationBinding, resolveConfiguredInstallationIdentity, loadConfiguredInstallationIdentity, loadConfiguredProjectIdentity, requireConfiguredProjectIdentity, loadConfiguredScopeContext, loadScopeContextBeforeUpgrade, loadScopeContextHeldByBackup, configuredLedgerIsCurrent, loadConfiguredScopeAuthority, preflightConfiguredRunControl, loadConfiguredPeerScopeContext, withScopeAudit, type FirstUse } from './internal/context.js';
export { resolveConfiguredScopeMembership, registerConfiguredScopesAtStart } from './internal/registry.js';

export { configuredInstallationProjectContext, configuredAttachmentStore, inspectConfiguredInstallationSource } from './internal/installation-context.js';
export { openConfiguredLedger } from './internal/ledger.js';
export { plainMacosRebinding } from './internal/rebind.js';
export { personMarkerFloor, personWitness, unmarkedCaller } from './internal/person-witness.js';
export { configuredRebindAudit } from './internal/rebind-audit.js';
