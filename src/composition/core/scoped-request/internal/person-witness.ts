import { automationMarker, type ConfigLoadOptions } from '#platform/index.js';
import type { AuthorityWitness } from '#engine/index.js';
import { attestLocalInteractiveTerminal, classifyLocalPeerLaunch, localPrincipalPeer } from '#adapters/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';

type PeerProcess = Parameters<typeof classifyLocalPeerLaunch>[0];
/** Owner Answer 205: the AI-agent marker floor of an authority decision, read fresh (K3). A failed read, or a corrupt installation file the
 * loader reads as empty (the default floor), is no person evidence: null. */
export async function personMarkerFloor(root: string, options: ConfigLoadOptions): Promise<readonly string[] | null> {
  try {
    return (await loadComposedConfig(root, { ...options, heal: false, force: true, globalOnly: false, secretResolver: async () => undefined, // installation and target project, always; names only, so a closed secret store is no missing person
      onWarning: warning => { if (warning.code === 'CONFIG_GLOBAL_CORRUPT') throw new Error(warning.code); options.onWarning?.(warning); } })).cli.agentEnvironment;
  } catch { return null; }
}
/** `person`: the witness holds; `marked-terminal`: a service peer at a real terminal whose launch carries an AI-agent or CI marker (it may only
 * narrow its own mode); `none`: no person evidence. One classification answers both questions. */
export type PersonWitnessGrade = 'person' | 'marked-terminal' | 'none';
const witness = (root: string, options: ConfigLoadOptions, peer: PeerProcess | undefined, terminal: boolean): AuthorityWitness & { grade(): Promise<PersonWitnessGrade> } => {
  const grade = async (): Promise<PersonWitnessGrade> => {
    const floor = await personMarkerFloor(root, options);
    if (!floor) return 'none';
    if (peer) {
      // `agent` and `ci` come only from a peer whose controlling terminal was observed before and after the read.
      const launch = await classifyLocalPeerLaunch(peer, entry => automationMarker(entry, floor));
      return launch === 'unmarked' ? 'person' : launch === 'agent' || launch === 'ci' ? 'marked-terminal' : 'none';
    }
    return automationMarker(process.env, floor) === null && automationMarker(options.env ?? process.env, floor) === null && (!terminal || await attestLocalInteractiveTerminal())
      ? 'person' : 'none';
  };
  return { attest: async () => await grade() === 'person', grade };
};
/** The person witness of every person-reserved writer: a service peer (given, or the request-local one) must classify `unmarked` (its terminal
 * included); a caller in this process needs no agent or CI marker (its own or the supplied environment) and its controlling terminal. */
export const personWitness = (root: string, options: ConfigLoadOptions, peer: PeerProcess | undefined = localPrincipalPeer()) => witness(root, options, peer, true);
/** The same class without this process's terminal, for a writer whose own later step asks for it with its existing code (a policy card). */
export const unmarkedCaller = (root: string, options: ConfigLoadOptions, peer: PeerProcess | undefined = localPrincipalPeer()) => witness(root, options, peer, false);
