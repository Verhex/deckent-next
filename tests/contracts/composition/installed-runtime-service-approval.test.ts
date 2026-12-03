import { it } from 'vitest';
import { installedScenario } from '../support/installed-runtime-harness.js';

it.skipIf(process.platform !== 'linux').each(['approval'])('runs installed mode=%s across SDK, CLI and MCP through the configured service', async mode => {
  await installedScenario(mode);
}, 120_000); // hosted shards under load exceeded 60 s (init apply's tamper-check measurements); the 50 s init apply hang guard stays inside
