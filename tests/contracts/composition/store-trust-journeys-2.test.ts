import { describe, vi } from 'vitest';
import { storeUpgradeCase } from '../support/store-upgrade.js';
import { journeys } from '../support/store-journeys.js';

storeUpgradeCase();
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
describe.skipIf(process.platform !== 'linux')('from beta.2.2 to an open store', () => { journeys(1); });
