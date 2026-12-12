import { AsyncLocalStorage } from 'node:async_hooks';

type ProcessWitness = Readonly<{ pid: number; uid: number; connection?: AbortSignal; isConnectionActive?: () => boolean }>;
const channels = new AsyncLocalStorage<{ channel: 'mcp' | undefined; peer: ProcessWitness | undefined; surface: 'desktop' | undefined }>();
/** Code-only composition context. Neither configuration nor command input may select an actor. */
export const localPrincipalChannel = () => channels.getStore()?.channel;
export const localPrincipalPeer = () => channels.getStore()?.peer;
/** v33 `desktop` label (no actor): work started by such a request, nested contexts included, never yields a terminal witness. */
export const localPrincipalSurface = () => channels.getStore()?.surface;
export const withLocalPrincipalChannel = <T>(channel: 'mcp' | undefined, work: () => T, peer?: ProcessWitness, surface?: 'desktop'): T =>
  channels.run({ channel, peer, surface: surface ?? channels.getStore()?.surface }, work);
export const withMcpPrincipal = <T>(work: () => T): T => withLocalPrincipalChannel('mcp', work, localPrincipalPeer());
