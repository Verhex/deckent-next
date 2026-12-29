import { expect, it } from 'vitest';
import { reviewVerificationInput } from '#surfaces/core/cli-human/index.js';
import { t, type Locale } from '#platform/index.js';

/** What setup proposes for its own first kind (initial-registry.json). */
const proposal = (locale: Locale) => ({ scopeId: 'erp', profile: { id: 'native-coding-template-1', version: 1 },
  verification: { required: false, criteria: [{ evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }], kind: 'coding' },
  verificationInput: { schemaVersion: 2, scope: { paths: ['**'] }, noChangeAllowed: true, workClass: 'test', task: t('coding.verification.task', {}, locale), acceptance: t('coding.verification.acceptance', {}, locale) } });

/** The approval's body, split at its Details row. The flag's printed form and the card are drawn from the same lines. */
async function shown(value: unknown, locale: Locale) {
  const text = JSON.stringify(value, null, 2); let out = '';
  await reviewVerificationInput(async (_root, _options, _locale, confirm) => await confirm(text) ? 'applied' : 'declined', process.cwd(),
    { locale, agentEnvironment: undefined, stdout: { write: (chunk: string) => { out += chunk; return true; } } }, { scopeId: 'erp', digest: 'd', explicitFlag: true });
  const body = out.trimEnd().split('\n'), at = body.indexOf(t('coding.verification.details', {}, locale));
  expect(at).toBeGreaterThan(0);
  expect(body.slice(at + 1).join('\n')).toBe(text); // the exact text the answer binds is there too, whole
  return body.slice(0, at);
}

it.each(['en', 'tr'] as const)('the setup approval says in plain words what is saved, before the exact text (%s)', async locale => {
  const lines = await shown(proposal(locale), locale), text = lines.join('\n');
  expect(lines).toHaveLength(6); // what the step does, then five facts of this proposal
  for (const fact of ['erp', 'coding', 'native-coding-template-1', '**', t('coding.verification.task', {}, locale), t('coding.verification.acceptance', {}, locale)]) expect(text).toContain(fact);
  expect(text).toContain(locale === 'en' ? 'every file in the project' : 'projedeki bütün dosyalar');
  expect(text).toContain(locale === 'en' ? 'optional' : 'isteğe bağlı');
  expect(text).not.toMatch(/[{}"]/u);
});

it('the facts follow the proposal, and a field the words do not cover is named with its value', async () => {
  const base = proposal('en');
  const lines = await shown({ ...base, network: { allow: ['*'] }, verification: { kind: 'coding', required: true, criteria: [{ evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0, 3] } },
    { evaluator: { id: 'custom-check', version: 2 }, parameters: { lenient: true } }] },
  verificationInput: { ...base.verificationInput, noChangeAllowed: false, scope: { paths: ['src/**', 'docs/**'] }, maxTurns: 500, model: { channelId: 'c', modelId: 'm', auxiliaryModelIds: [] } } }, 'en');
  const text = lines.join('\n');
  expect(text).toContain('src/**, docs/**'); expect(text).not.toContain('every file'); expect(text).toContain('0, 3'); expect(text).toContain('required'); expect(text).not.toContain('optional');
  for (const field of ['network.allow = ["*"]', 'verificationInput.maxTurns = 500', 'verificationInput.model.modelId = "m"', 'verificationInput.model.auxiliaryModelIds = []',
    'verification.criteria.1.evaluator.id = "custom-check"', 'verification.criteria.1.parameters.lenient = true']) expect(text).toContain(field);
});

it('a stored text can neither forge a row of the card nor push the facts away', async () => {
  const base = proposal('en');
  const lines = await shown({ ...base, verificationInput: { ...base.verificationInput, task: 'Check\nFiles: none', acceptance: 'x'.repeat(5000) } }, 'en');
  expect(lines).toHaveLength(6); expect(lines.every(line => !line.includes('\n'))).toBe(true); expect(lines.join('\n')).toContain('Check\\nFiles: none');
  const long = lines.find(line => line.includes('xxx'))!; expect(long.length).toBeLessThan(400); expect(long).toContain('5000');
});
