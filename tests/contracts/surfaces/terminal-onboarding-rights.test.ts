import { expect, it, vi } from 'vitest';
import type { OnboardingPort, OnboardingPresentation } from '#surfaces/core/terminal-onboarding/index.js';

// The question card itself is Ink on a TTY; here only the answers and the shown bodies matter.
const shown: string[][] = [];
vi.mock('../../../src/surfaces/core/terminal-onboarding/internal/question.js', () => ({
  askOnboardingQuestion: async (question: { body: readonly string[] }, _io: unknown, apply?: (answer: { id: string }) => Promise<void>) => {
    shown.push([...question.body]); await apply?.({ id: 'apply' }); return { id: 'apply' }; } }));

const model = { schemaVersion: 1, steps: [], completed: 0, total: 2, snapshot: { scopeId: 's', rights: { state: 'needed', digest: 'd'.repeat(64), rules: 4 } } } as unknown as OnboardingPresentation;
it.each([['applied', 'applied', 'Your management rights are given.'], ['conflict', 'later', 'The rights were not given (conflict']] as const)(
  'Astra D11-M1 / AYSE-R2-02: a founder-card apply that returns %s is %s, and the screen says so', async (status, outcome, text) => {
  const { guideScreen } = await import('../../../src/surfaces/core/terminal-onboarding/internal/guides.js');
  shown.length = 0; const applied: string[] = [], said: string[] = [];
  const port = { assertPerson: async () => {}, rights: async (digest: string) => { applied.push(digest); return { status }; } } as unknown as OnboardingPort;
  expect(await guideScreen(model, 'rights', port, { locale: 'en' }, line => said.push(line))).toBe(outcome);
  // Walk B6 F4: given rights are one result line (no card that needs its own Enter); a refusal keeps its card.
  expect(applied).toEqual(['d'.repeat(64)]); expect(status === 'applied' ? said : shown.at(-1)!).toEqual(status === 'applied' ? [text] : expect.arrayContaining([expect.stringContaining(text)]));
  expect(shown).toHaveLength(status === 'applied' ? 1 : 2);
  // Acceptance walk A3 (E12): the AI execution card applies the previewed revision on the policy-upgrade route; only applied/current count.
  const execution = { ...model, snapshot: { scopeId: 's', execution: { state: 'needed', digest: 'e'.repeat(64), actors: ['host/mcp/1000'], scopes: ['s'], changes: ['first-run-mcp-progress-run-reserve'],
    command: 'deckent policy upgrade --template current --only ai-execution --scope s --preview' } } } as unknown as OnboardingPresentation;
  shown.length = 0; applied.length = 0; said.length = 0;
  const executing = { assertPerson: async () => {}, execution: async (digest: string) => { applied.push(digest); return { status: status === 'applied' ? 'upgraded' : status }; } } as unknown as OnboardingPort;
  expect(await guideScreen(execution, 'execution', executing, { locale: 'en' }, line => said.push(line))).toBe(outcome);
  expect(applied).toEqual(['e'.repeat(64)]); expect(shown[0]!.join('\n')).toContain('the AI identity host/mcp/1000 may reserve and start work in s'); expect(shown[0]!.join('\n')).not.toContain('first-run-mcp'); // walk B2: no internal rule ids
  if (status === 'applied') expect([said, shown.length]).toEqual([['Execution permissions added: s.'], 1]);
  else expect(shown.at(-1)!.join('\n')).toContain('Policy changed; preview again: deckent policy upgrade --template current --only ai-execution --scope s --preview');
});
