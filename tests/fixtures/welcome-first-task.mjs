// The built first-open welcome on a real pseudo-terminal: "Write your first task" must read the keys typed after the welcome card closes.
import { loadOnboardingScreens } from '../../dist/surfaces/core/terminal-onboarding/index.js';

const { welcomeScreen } = await loadOnboardingScreens();

const snapshot = { modelUsable: true, folderFacts: { kind: 'empty', entries: [] }, scopeId: 's', folder: process.cwd() };
const intent = await welcomeScreen({ schemaVersion: 1, completed: 0, total: 0, steps: [], snapshot }, { locale: 'en', env: process.env });
process.stdout.write(`\n${JSON.stringify({ intent })}\n`);
process.exit(0);
