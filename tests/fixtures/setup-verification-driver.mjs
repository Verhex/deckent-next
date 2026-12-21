// Start at the wizard's selected work kind. The fixture supplies the selection and existing pool,
// plus Docker CLI version detection. Both paths use the compiled setup, card and governed writers.
import { initializeNativeCodingRegistry, approveConfiguredVerificationInput } from '../../dist/composition/core/native-coding/index.js';
import { configuredSetup } from '../../dist/composition/core/setup/index.js';
import { runForegroundStage } from '../../dist/surfaces/core/setup/index.js';
import { settleOnboardingReady } from '../../dist/surfaces/core/terminal-onboarding/index.js';
import { offerSetupVerification } from '../../dist/surfaces/core/cli-human/index.js';
import { loadComposedConfig as loadConfig } from '../../dist/composition/core/root/index.js';

const root = process.cwd(), scopeId = 's', { locale, connection } = JSON.parse(process.argv[2]);
const io = { locale, agentEnvironment: undefined };
const host = { initializeNativeCodingRegistry: (root, input, options) =>
  initializeNativeCodingRegistry(root, input, options, { detect: async () => 'codex-cli 0.159.2' }) };
const setup = configuredSetup(host);
const apply = async stage => setup.applySetupStage(root, stage, { scopeId });
const foreground = stage => runForegroundStage(host, root, stage, scopeId, locale);
const verifyInput = async digest => console.log(await offerSetupVerification(approveConfiguredVerificationInput, root, io, scopeId, digest));
const refresh = async () => {
  const config = await loadConfig(root, { force: true, heal: false });
  const source = connection ? { connection, provider: 'claude' } : { image: config.execution.docker.imageId, provider: 'codex' };
  const input = { ...source, scopeId, kind: 'coding', poolId: 'p', executionSlots: 1, inFlightSlots: 1 };
  const stages = ['execution:worker-settings', 'work:kind', 'work:pool'].map(id => id === 'work:kind' && !config.admission?.registry
    ? { id, state: 'ready', operation: { id: 'work.registry', version: 1, input } } : { id, state: 'done' });
  return { snapshot: { plan: { stages }, observation: { profile: { selected: { id: 'core:solo' } } } } };
};
if (!await settleOnboardingReady({ apply }, { foreground, verifyInput, locale }, refresh, async () => false, !!connection)) process.exitCode = 1;
