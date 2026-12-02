import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import { immutableJsonObjectSchema } from '#domain/index.js';
import { getConfigFieldDefault, validateConfig, versionedConfig } from '#platform/index.js';
import { applyInstallation, inspectInstallation, resumeInstallation } from '../../../src/index.js';
import { fixture, rehash, unsupported } from './installation-apply-process.fixture.js';
import { hostBound } from '../support/host-bounds.js';


it.skipIf(unsupported)('adopts exact approved config and policy bytes without replacing their files', async () => {
  const f = await fixture(), control = { allowShutdown: false, dockerExecutable: '/usr/bin/docker' };
  const evidence = await inspectInstallation(f.project, f.profile, control);
  const content = (value: unknown) => `${JSON.stringify(immutableJsonObjectSchema.parse(value))}\n`;
  const selected = ([
    { resource: 'config' as const, path: evidence.preview.paths.config,
      content: content(validateConfig(versionedConfig(f.profile.configuration)).config) },
    { resource: 'policy' as const, path: evidence.preview.paths.policy, content: content(f.profile.policy) },
  ]).map(target => ({ ...target, digest: createHash('sha256').update(target.content, 'utf8').digest('hex') }));
  for (const target of selected) {
    await mkdir(resolve(target.path, '..'), { recursive: true, mode: 0o700 });
    await writeFile(target.path, target.content, { mode: 0o600 });
  }
  const before = new Map(await Promise.all(selected.map(async target => [target.resource,
    { bytes: await readFile(target.path), stat: await lstat(target.path) }] as const)));

  const installed = await applyInstallation(f.project, f.profile, { ...control, proposalDigest: evidence.proposalDigest, acceptCustom: true });
  expect(installed.status).toBe('installed');
  const journal = JSON.parse(await readFile(join(f.project, '.deckent/installation/journal.json'), 'utf8'));
  for (const target of selected) {
    const prior = before.get(target.resource)!; const after = await lstat(target.path);
    expect(await readFile(target.path)).toEqual(prior.bytes);
    expect([after.dev, after.ino]).toEqual([prior.stat.dev, prior.stat.ino]);
    expect(journal.resources).toContainEqual(expect.objectContaining({ resource: target.resource,
      preimageDigest: target.digest, targetDigest: target.digest, state: 'published' }));
  }

  // Reviewer 3853 (K3 join): a verified pre-existing config at the pending target of a widening profile keeps its marker list on the first call
  // and, from the journal's config preimage, on resume: as the installation config when the global root is the project bootstrap directory
  // (its own list, here the default removed), else as the project config (its names added to the installation floor). Absent-file case:
  // installation-apply-resume-process.
  const marker = 'DECKENT_TEST_INSTALL_OPERATOR', defaultMarker = getConfigFieldDefault('cli').agentEnvironment[0]!;
  const marked = async <T>(name: string, run: () => Promise<T>) => { vi.stubEnv(name, '1'); try { return await run(); } finally { vi.stubEnv(name, undefined); } };
  const terminal = vi.spyOn(adapters, 'attestLocalInteractiveTerminal');
  try {
    for (const { globalIsTarget, unmarked, resumed } of [{ globalIsTarget: true, unmarked: defaultMarker, resumed: [[marker, 0], [defaultMarker, 1]] },
      { globalIsTarget: false, unmarked: undefined, resumed: [[marker, 0], [defaultMarker, 0]] }] as const) {
      const g = await fixture(); terminal.mockResolvedValue(true);
      g.profile.policy.grants.push({ ...g.profile.policy.grants[0]!, id: 'edit', actions: ['invoke'], resource: { kind: 'agent-tool', ids: ['edit_file'] } });
      Object.assign(g.profile.configuration, { cli: { agentEnvironment: [marker] } });
      rehash(g.profile);
      vi.stubEnv('HOME', resolve(g.root, 'home')); vi.stubEnv('DECKENT_GLOBAL_HOME', globalIsTarget ? join(g.project, '.deckent') : undefined); vi.stubEnv('DECKENT_HOME', undefined);
      for (const name of [...getConfigFieldDefault('cli').agentEnvironment, marker, 'CI']) vi.stubEnv(name, undefined);
      const proposal = await inspectInstallation(g.project, g.profile, control), choices = { ...control, proposalDigest: proposal.proposalDigest, acceptCustom: true };
      const apply = () => applyInstallation(g.project, g.profile, choices);
      await mkdir(resolve(proposal.preview.paths.config, '..'), { recursive: true, mode: 0o700 });
      await writeFile(proposal.preview.paths.config, content(validateConfig(versionedConfig(g.profile.configuration)).config), { mode: 0o600 });
      await expect(marked(marker, apply)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      vi.spyOn(adapters, 'initializeInstallationLedger').mockRejectedValueOnce(new Error('SIMULATED_CRASH'));
      await expect(unmarked ? marked(unmarked, apply) : apply()).rejects.toThrow('SIMULATED_CRASH');
      // Resume: a listed marker refuses before the terminal is asked; the removed default is no marker, so that check reaches the terminal.
      for (const [name, asked] of resumed) {
        terminal.mockClear().mockResolvedValue(false);
        await expect(marked(name, () => resumeInstallation(g.project, choices))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
        expect(terminal, `${name} on resume (global root on the target: ${globalIsTarget})`).toHaveBeenCalledTimes(asked);
      }
    }
  } finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); }
}, hostBound(90_000)); // a real compiled installer run (11–29 s on hosted Linux runners) plus two interrupted ones: 82 s on the WSL host (2026-11-29)
