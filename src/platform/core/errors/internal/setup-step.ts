/** The first-run policy command: setup's own policy step and the refusals' fresh-project step share it. */
export const initPolicyArgv = (scopeId: string): readonly string[] => ['deckent', 'init', 'policy', '--scope', scopeId, '--apply'];
/** The setup step a refusal names: the first-run policy command for a known scope it fits, otherwise the guided `deckent init` (it asks the scope). */
export const setupInitCommand = (fittingScope: string | null): string => (fittingScope ? initPolicyArgv(fittingScope) : ['deckent', 'init']).join(' ');
