import { automationMarker, type ConfigLoadOptions } from '#platform/index.js';
import type { AuthorityWitness } from '#engine/index.js';
import { attestLocalInteractiveTerminal, classifyLocalPeerLaunch, localPrincipalPeer } from '#adapters/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';

type PeerProcess = Parameters<typeof classifyLocalPeerLaunch>[0];
/** Owner Answer 205: the AI-agent marker floor of an authority decision, read fresh (K3). A failed read, or a corrupt installation file the
 * loader reads as empty (the default floor), is no person evidence: null. */
export async function personMarkerFloor(root: string, options: ConfigLoadOptions): Promise<readonly string[] | null> {
  try {
    return (await loadComposedConfig(root, { ...options, heal: false, force: true, globalOnly: false, // installation and target project, always
      onWarning: warning => { if (warning.code === 'CONFIG_GLOBAL_CORRUPT') throw new Error(warning.code); options.onWarning?.(warning); } })).cli.agentEnvironment;
  } catch { return null; }
}
const witness = (root: string, options: ConfigLoadOptions, peer: PeerProcess | undefined, terminal: boolean): AuthorityWitness => ({ attest: async () => {
  const floor = await personMarkerFloor(root, options);
  if (!floor) return false;
  if (peer) return await classifyLocalPeerLaunch(peer, entry => automationMarker(entry, floor)) === 'unmarked';
  return automationMarker(process.env, floor) === null && automationMarker(options.env ?? process.env, floor) === null && (!terminal || await attestLocalInteractiveTerminal());
} });
/** The person witness of every person-reserved writer: a service peer (given, or the request-local one) must classify `unmarked` (its terminal
 * included); a caller in this process needs no agent or CI marker (its own or the supplied environment) and its controlling terminal. */
export const personWitness = (root: string, options: ConfigLoadOptions, peer: PeerProcess | undefined = localPrincipalPeer()) => witness(root, options, peer, true);
/** The same class without this process's terminal, for a writer whose own later step asks for it with its existing code (a policy card). */
export const unmarkedCaller = (root: string, options: ConfigLoadOptions, peer: PeerProcess | undefined = localPrincipalPeer()) => witness(root, options, peer, false);
