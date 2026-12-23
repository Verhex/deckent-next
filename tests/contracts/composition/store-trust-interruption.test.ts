import { describe, vi } from 'vitest';
import { storeUpgradeCase } from '../support/store-upgrade.js';
import { interruptions } from '../support/store-interruptions.js';

storeUpgradeCase();
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => (await import('../support/store-crash.js')).interruptible(await original()));
describe.skipIf(process.platform !== 'linux')('an interruption before or after any single change', () => { interruptions(0, 3); });
