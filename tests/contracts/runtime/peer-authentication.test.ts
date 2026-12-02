import { mkdtemp } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// Q1: crafted /proc environ frames for the real peer below (every other /proc read stays real).
const environ = vi.hoisted(() => ({ next: null as Buffer | null }));
vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, open: (async (path: string, flags?: string) => {
    const frame = String(path).endsWith('/environ') ? environ.next : null;
    if (!frame) return real.open(path, flags);
    let at = 0;
    return { read: async (buffer: Buffer, offset: number, length: number) => { const n = frame.copy(buffer, offset, at, Math.min(frame.length, at + length)); at += n; return { bytesRead: n, buffer }; }, close: async () => {} };
  }) as typeof real.open };
});
import { createTerminalRuntimeClient, terminalRuntimePeer } from '../support/terminal-runtime-client.js';
import { automationMarker } from '../../../src/platform/index.js';
import { LocalPeerShutdownAuthentication, classifyLocalPeerLaunch, verifyLocalPeerIdentity, readLocalOsIdentity, type LocalPeerIdentity } from '../../../src/adapters/index.js';

const os = userInfo();
const peer: LocalPeerIdentity = Object.freeze({ pid: 123, uid: os.uid, gid: os.gid, assurance: 'linux-so-peercred' });

describe('local peer shutdown authentication', () => {
  it.skipIf(process.platform === 'win32')('requires POSIX OS principal and native peer evidence — shares kernel peer identity verification without granting a policy scope', () => {
    const identity = verifyLocalPeerIdentity(peer);
    expect(identity).toEqual(readLocalOsIdentity()); expect(identity).not.toHaveProperty('scopeIds');
    expect(() => verifyLocalPeerIdentity(peer, { subject: String(peer.uid) })).toThrow('AUTHENTICATION_REQUIRED');
    expect(() => verifyLocalPeerIdentity(undefined as never)).toThrow('AUTHENTICATION_REQUIRED');
    expect(() => verifyLocalPeerIdentity({ ...peer, uid: peer.uid + 1 })).toThrow('AUTHENTICATION_REQUIRED');
    expect(() => verifyLocalPeerIdentity({ ...peer, assurance: 'client-declared' } as never)).toThrow('AUTHENTICATION_REQUIRED');
  });
  it.skipIf(process.platform === 'win32')('requires POSIX OS principal and native peer evidence — binds native peer evidence to the current OS principal and externally supplied scopes, and classifies a real peer\'s launch environment like the in-process marker rule [Linux /proc and a PTY]', async () => {
    const actor = await new LocalPeerShutdownAuthentication(peer, ['service-scope']).verify(undefined);
    expect(actor).toEqual({
      principal: { ...readLocalOsIdentity(), scopeIds: ['service-scope'] },
      evidence: { method: 'os-peer', pid: peer.pid, uid: peer.uid, gid: peer.gid },
    });
    expect(Object.isFrozen(actor)).toBe(true);
    expect(Object.isFrozen(actor.principal)).toBe(true);
    // Its launch environment: evidence without a live connection is never a class; classifying a real peer needs Linux /proc and a real PTY.
    expect(await classifyLocalPeerLaunch(peer, () => null)).toBe('unavailable');
    if (process.platform !== 'linux') return;
    // Q1: a real PTY peer (start time, terminal, live connection) is unmarked, its marker decides the class, and changing ONE property of that
    // same evidence (handle, connection, UID, pid, accept-time start) makes it unavailable, never unmarked.
    const real = await terminalRuntimePeer(createTerminalRuntimeClient(await mkdtemp(join(tmpdir(), 'deckent-peer-class-'))));
    expect(await classifyLocalPeerLaunch(real, () => null)).toBe('unmarked');
    expect(await classifyLocalPeerLaunch(real, entry => 'HOME' in entry ? 'agent' : null)).toBe('agent');
    const { isConnectionActive: ignored, ...unbound } = real; void ignored;
    for (const peerProcess of [unbound, { ...real, isConnectionActive: () => false }, { ...real, uid: os.uid + 1 }, { ...real, pid: 0 }, { ...real, processStart: '1' }]) {
      await expect(classifyLocalPeerLaunch(peerProcess, () => null)).resolves.toBe('unavailable');
    }
    // Q1 stage 4: the same live peer with a frame missing its final NUL (incomplete), and with an undecodable marker value: never a class.
    const marker = (entry: Readonly<Record<string, string>>) => 'MARK' in entry ? 'agent' as const : null;
    try {
      environ.next = Buffer.from('HOME=/home/person\0PARTIAL=1');
      expect(await classifyLocalPeerLaunch(real, () => null)).toBe('unavailable');
      environ.next = Buffer.concat([Buffer.from('MARK='), Buffer.from([0xff, 0xfe]), Buffer.from('\0')]);
      expect(await classifyLocalPeerLaunch(real, marker)).toBe('unavailable');
      environ.next = Buffer.from('HOME=/home/person\0');
      expect(await classifyLocalPeerLaunch(real, marker)).toBe('unmarked'); // control: the complete, decodable frame
      // Q1 stage 6: a value that is only U+FEFF marks in-process (non-empty), so it marks the peer too: one rule classifies both paths.
      const rule = (entry: Readonly<Record<string, string>>) => automationMarker(entry, ['MARK']);
      expect(rule({ MARK: '\uFEFF' })).toBe('agent');
      environ.next = Buffer.from('MARK=\uFEFF\0', 'utf8');
      expect(await classifyLocalPeerLaunch(real, rule)).toBe('agent');
    } finally { environ.next = null; }
  });

  it.skipIf(process.platform === 'win32')('requires POSIX OS principal and native peer evidence — rejects client credentials rather than accepting a wire-authored persona', async () => {
    const verifier = new LocalPeerShutdownAuthentication(peer, ['service-scope']);
    await expect(verifier.verify({ principal: readLocalOsIdentity() })).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
  });

  it('rejects foreign UID, forged assurance, and invalid kernel evidence', async () => {
    const invalid = [
      { ...peer, uid: peer.uid + 1 },
      { ...peer, assurance: 'client-declared' },
      { ...peer, pid: 0 },
      { ...peer, gid: -1 },
      { ...peer, pid: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const candidate of invalid) {
      const verifier = new LocalPeerShutdownAuthentication(candidate as LocalPeerIdentity, ['service-scope']);
      await expect(verifier.verify(undefined)).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    }
  });

  it('rejects invalid policy-resolved scopes instead of deriving scope from peer evidence', async () => {
    for (const scopes of [[], [''], ['valid', '']]) {
      await expect(new LocalPeerShutdownAuthentication(peer, scopes).verify(undefined))
        .rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    }
  });
});
