import { codexWorkerLimit, providerConnectHelpKinds } from '#adapters/index.js';
/** Help-only metadata through the public adapter boundary; no host initialization. */
export const modelConnectHelpKinds = providerConnectHelpKinds;
export const loginHelpParams = () => ({ workers: codexWorkerLimit() });
