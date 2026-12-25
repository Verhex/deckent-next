export { installMachineTrust, sealedDocument } from './internal/encrypted.js';
export { STORE_RECEIPT_LIMITS, STORE_RECEIPT_NAME, storeReceiptBytes } from './internal/personal-registry.js';
export { machineStoreTrust, observeMachine, type MachineTrustContext } from './internal/machine-trust.js';
export { initializePrivateSecretDocument } from './internal/file.js';
export { ENV_SECRET_STORE_ID, createEnvironmentSecretStore, environmentSecretStoreFactory } from './internal/env.js';
export { FILE_SECRET_STORE_ID, FILE_SECRET_STORE_MAX_BYTES, FILE_SECRET_STORE_NAME, createPlainFileSecretStore as createFileSecretStore, fileSecretStoreFactory, type FileSecretStoreOptions } from './internal/file.js';
export { ENCRYPTED_FILE_SECRET_STORE_ID, ENCRYPTED_FILE_SECRET_STORE_KEY, ENCRYPTED_FILE_SECRET_STORE_NAME, createEncryptedFileSecretStore, encryptedFileSecretStoreFactory } from './internal/encrypted.js';
export { createSecretHelperFactory, type SecretHelperOptions } from './internal/helper.js';
export { admitProjectVault, directoryLocation, fileSecretGrantStoreFactory, handOverProjectVault, inspectProjectVaultHandover, listProjectVaults, recordProjectVaultEvidence, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ observeOwnerRoot, projectRepository, projectVaultDirectory,
  readProjectDeck, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ type ProjectRepository } from './internal/project-vault.js';

export { personalStoreAssertion, rememberPersonalStoreInstance } from './internal/personal.js';
export type { PersonalStoreContext } from './internal/personal.js';
export { inspectPersonalStoreReadiness, observePersonalStoreHost, unsafeStoreDirectory } from './internal/personal-host.js';
export type { PersonalStoreReadiness } from './internal/personal-host.js';
