// Owner 355 matrix (interruption points x the global folder on retry), split across three files by run time: registration and language half.
import { afterEach, it, vi } from 'vitest';
import { removeProcessFixtures, interruptedRows, interruptedInstall } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

it.skipIf(process.platform !== 'linux').each(interruptedRows([['device changed', 'registration and language'], ['a folder in use', 'registration and language'], ['no recorded digest', 'registration and language']]))(
  'an interrupted first installation with %s, cut around the %s', async (variant, _half, from, to) => { await interruptedInstall(variant, from, to); }, 300_000);
