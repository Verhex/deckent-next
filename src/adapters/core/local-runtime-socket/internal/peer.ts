import { createRequire } from 'node:module';
import { closeSync, readFileSync, readlinkSync } from 'node:fs';
import { Socket } from 'node:net';
import { LocalRuntimeSocketError } from './endpoint.js';

export type LocalPeerIdentity = Readonly<{ pid: number; uid: number; gid: number; assurance: 'linux-so-peercred'; connection?: AbortSignal; isConnectionActive?: () => boolean;
  /** The connecting process's start time read at accept (in memory only), so a later reuse of its pid is not read as this peer. */
  processStart?: string }>;
interface PeerHandoff { peer: { pid: number; uid: number; gid: number }; takeFd(): number }
export type PeerClosure = Readonly<{ state: 'closed'; reason: 'requested' | 'poll-failed' | 'accept-failed' }>;
interface PeerAcceptor { close(): void; removeEndpoint(): void }
interface PeerModule { isConnectionActive(fd: number, pid: number, uid: number, gid: number): boolean; createListener(endpoint: string, backlog: number, onConnection: (handoff: PeerHandoff) => void, onLifecycle: (event: PeerClosure) => void, retryDelayMs: number, retryLimit: number): PeerAcceptor }

/** SEC-1 (F27): the namespaces a peer must share with the service. A sandbox (bubblewrap unshares all of them) is another principal
 * context even with the owner's uid; an unreadable namespace refuses the peer (fail closed). */
const PEER_NAMESPACES = ['pid', 'mnt', 'user'] as const;
function namespaces(pid: number | 'self'): string | null {
  try { return PEER_NAMESPACES.map(kind => readlinkSync(`/proc/${pid}/ns/${kind}`)).join('\0'); } catch { return null; }
}
const startTime = (pid: number) => { try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19]; } catch { return undefined; } };

/** The native adapter owns accept and SO_PEERCRED; no private Node Socket fields are accessed. */
export function listenWithPeerIdentity(endpoint: string, maxConnections: number,
  onConnection: (socket: Socket, peer: LocalPeerIdentity) => void, retryDelayMs: number, retryLimit: number) {
  let native: PeerModule;
  try { native = createRequire(import.meta.url)('../native/build/Release/peer_credentials.node') as PeerModule; }
  catch (error) { throw new LocalRuntimeSocketError('LOCAL_RUNTIME_NATIVE_UNAVAILABLE', { cause: error }); }
  const clients = new Set<Socket>(), service = namespaces('self');
  let stopped = false; let finish: (() => void) | undefined;
  const drained = new Promise<void>(resolve => { finish = resolve; });
  let settle!: (event: PeerClosure) => void;
  const settled = new Promise<PeerClosure>(resolve => { settle = resolve; });
  const listener = native.createListener(endpoint, maxConnections, handoff => {
    const { pid, uid, gid } = handoff.peer;
    // Local socket owner is the sole allowed OS principal; root is not implicitly granted access.
    if (stopped || clients.size >= maxConnections || uid !== process.getuid?.()
      || ![pid, uid, gid].every(value => Number.isSafeInteger(value) && value >= 0) || pid === 0) return;
    const fd = handoff.takeFd();
    // Same namespaces as the service, read after accept and confirmed against the still-connected peer (a reused pid fails the witness).
    let admitted = false, processStart: string | undefined;
    // The start time on both sides of the live-connection check; a change means the pid moved (residual: a reuse before the first read).
    try { processStart = startTime(pid); admitted = service !== null && namespaces(pid) === service && native.isConnectionActive(fd, pid, uid, gid); if (startTime(pid) !== processStart) processStart = undefined; } catch { /* refused below */ }
    if (!admitted) { closeSync(fd); return; }
    let socket: Socket;
    try { socket = new Socket({ fd, readable: true, writable: true, allowHalfOpen: true }); }
    catch { closeSync(fd); return; }
    const connection = new AbortController();
    socket.once('close', () => connection.abort());
    socket.once('error', () => connection.abort());
    clients.add(socket);
    socket.once('close', () => { clients.delete(socket); if (stopped && !clients.size) finish?.(); });
    socket.on('error', () => undefined);
    try {
      const identity = Object.defineProperties({ pid, uid, gid, assurance: 'linux-so-peercred' as const, ...(processStart ? { processStart } : {}) }, {
        connection: { value: connection.signal },
        isConnectionActive: { value: () => !socket.destroyed && !connection.signal.aborted && native.isConnectionActive(fd, pid, uid, gid) },
      });
      onConnection(socket, Object.freeze(identity));
    }
    catch { socket.destroy(); }
  }, event => {
    stopped = true; if (!clients.size) finish?.();
    settle(Object.freeze({ state: event.state, reason: event.reason }));
  }, retryDelayMs, retryLimit);
  return Object.freeze({
    stopAccepting() { if (!stopped) { stopped = true; listener.close(); if (!clients.size) finish?.(); } },
    disconnectClients() { for (const socket of clients) socket.destroy(); },
    removeEndpoint() {
      try { listener.removeEndpoint(); }
      catch (cause) { throw new LocalRuntimeSocketError('LOCAL_RUNTIME_ENDPOINT_UNSAFE', { cause }, undefined, 'endpoint-remove'); }
    },
    drained, settled,
  });
}
