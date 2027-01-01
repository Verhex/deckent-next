import { expect, it, vi } from 'vitest';
import { SetupStageRegistry, type SetupObservation } from '#engine/index.js';
import { PROJECT_INSTRUCTION_SETUP_FAMILY } from '#surfaces/core/project-instructions/index.js';
import { setupInitCommand, type SetupCommandContext } from '#surfaces/core/setup/index.js';

// SA1: a finished `deckent init` ends with one line that names the first agents' own setup, only while the signed package can be installed here.
vi.mock('#surfaces/core/project-instructions/index.js', async importOriginal => ({ ...await importOriginal<object>(), mountSetupWindow: async () => undefined }));
vi.mock('#surfaces/core/cli-human/index.js', async importOriginal => { const real = await importOriginal<typeof import('#surfaces/core/cli-human/index.js')>();
  return { ...real, holdTerminalInput: () => () => undefined, lendHeldInput: () => () => undefined }; });
const observation = (check: string): SetupObservation => ({ schemaVersion: 2, environment: { platform: 'linux', node: 'supported' }, language: { configured: 'en', requested: null, system: null },
  folder: { installation: 'present', homeRoot: false, configuredScope: 'my-erp', suggestedScope: 'my-erp' }, profile: { selected: { id: 'core:solo', version: 1 }, available: [{ id: 'core:solo', version: 1 }] }, policy: { state: 'current' },
  sandbox: { realm: 'bubblewrap', selfTest: 'ok', usernsRestricted: false }, model: { connections: 1 }, check: { state: check }, families: { instructions: { file: 'present', bridges: [] } } }) as unknown as SetupObservation;
async function init(state: string, args: string[], person = false, check = 'ok', rights?: { trust: boolean; install: boolean }) {
  let out = ''; const stream = { isTTY: person, write: (text: string) => { out += text; return true; } };
  const context = { root: '/nonexistent/setup-root', env: { LANG: 'en_US.UTF-8', TERM: 'xterm' }, stdout: stream, stderr: { write: () => true }, stdin: { isTTY: person, setRawMode() {}, pause() {} },
    observeSetup: async () => ({ observation: observation(check), registry: new SetupStageRegistry([PROJECT_INSTRUCTION_SETUP_FAMILY]) }), applySetupStage: async (_root: string, stage: { id: string; operation: { id: string } }) => ({ stage: stage.id, operation: stage.operation.id, status: 'applied' as const }),
    agentPackage: { inspect: async () => { if (state === 'broken') throw new Error('unreadable'); return { state }; }, ...(rights ? { rights: async () => rights } : {}) } } as unknown as SetupCommandContext;
  await setupInitCommand(['init', ...args], context); return out;
}
const HINT = 'deckent agents setup --scope my-erp';

it('init names the setup on its last line for a person and for --yes; not in --json, in a preview, before the final check, or while nothing can be installed', async () => {
  for (const args of [['--yes', '--scope', 'my-erp']]) expect((await init('untrusted', args)).trimEnd().split('\n').at(-1)).toContain(HINT);
  expect((await init('ready', [], true)).trimEnd().split('\n').at(-1)).toContain(HINT);
  expect(await init('untrusted', ['--yes', '--scope', 'my-erp'], false, 'ok', { trust: false, install: false })).not.toContain('agents setup');
  for (const out of [await init('untrusted', ['--yes', '--scope', 'my-erp', '--json']), await init('untrusted', []), await init('untrusted', [], true, 'not-run'), await init('untrusted', ['--yes', '--scope', 'my-erp'], false, 'not-run'),
    ...await Promise.all(['unavailable', 'installed', 'invalid', 'broken'].map(state => init(state, ['--yes', '--scope', 'my-erp'])))]) expect(out).not.toContain('agents setup');
});
