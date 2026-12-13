export { ServiceFrameDecoder, ServiceFrameError, ServiceFrameStreamDecoder, encodeServiceFrame } from './internal/framing.js';
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ ServiceFrameErrorCode } from './internal/framing.js';
export { LocalRuntimeSocketError } from './internal/endpoint.js';
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ LocalRuntimeSocketErrorCode, LocalRuntimeSocketOptions } from './internal/endpoint.js';
export { acquireLocalRuntimeSocketGuard, startLocalRuntimeSocketServer } from './internal/server.js';
export type { LocalRuntimeSocketGuard, LocalRuntimeSocketServer, RuntimeServiceHandler } from './internal/server.js';
export type { RuntimeServiceStreamChannel } from './internal/stream-channel.js';
export type { RuntimeServiceTurnChannel, RuntimeServiceSurfaceChannel } from './internal/event-channel.js';
export { createServerTurnChannel } from './internal/event-channel.js';
export { requestLocalRuntime, streamLocalRuntime, turnLocalRuntime, followLocalRuntime } from './internal/client.js';
export type { LocalPeerIdentity } from './internal/peer.js';
export { LocalPeerShutdownAuthentication, verifyLocalPeerIdentity } from './internal/authentication.js';
export { createLocalPeerSession } from './internal/authentication.js';
export { acquireSharedFileLock, acquireLedgerLock, type LedgerLock } from './internal/ledger-lock.js';
export { nativeFilesystemIdentity, type NativeFilesystemStat } from './internal/filesystem-identity.js';
export { listenForContainerPeer, localPeerNativePath } from './internal/container-peer.js';
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ ContainerPeer } from './internal/container-peer.js';

export { runtimeSocketLocation, prepareRuntimeSocket, runtimeSocketHealable, observeRuntimeSocket } from './internal/location.js';
