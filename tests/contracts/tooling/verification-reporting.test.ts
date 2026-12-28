import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import VerificationReporter from '../../../scripts/verification-reporter.mjs';
import { verificationSummary } from '../../../scripts/ci-verification-summary.mjs';
import { currentShards } from '../../../scripts/ci-test-plan.mjs';

describe('hosted verification evidence', () => {
  it('preserves failing tests, collection errors, typed skips and real counts from the reporter', () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (line: string) => { lines.push(line); };
    try {
      new VerificationReporter().onTestRunEnd([{ relativeModuleId: 'tests/example.test.ts',
        state: () => 'failed', diagnostic: () => ({ duration: 0 }),
        errors: () => [{ name: 'ImportError' }], children: { allTests: () => [
          { fullName: 'fails', result: () => ({ state: 'failed' }) },
          { fullName: 'unsupported', result: () => ({ state: 'skipped', note: 'NATIVE_PLATFORM_UNSUPPORTED: fixture requires Linux' }) },
          { fullName: 'passes', result: () => ({ state: 'passed' }) },
        ] } }], [], 'failed');
    } finally { console.log = original; }
    const summary = verificationSummary(lines.join('\n'), 'failure', { sha: 'candidate' });
    expect(summary).toMatchObject({ collection: 'reported', verifyStepOutcome: 'failure', identity: { sha: 'candidate' },
      evidence: { counts: { passed: 1, failed: 1, skipped: 1, pending: 0 }, collectionErrors: 1 },
      failedTests: [{ file: 'tests/example.test.ts', test: null, state: 'collection-error', reason: 'ImportError' },
        { file: 'tests/example.test.ts', test: 'fails', state: 'failed' }],
      notRun: [{ reason: 'NATIVE_PLATFORM_UNSUPPORTED: fixture requires Linux' }] });
  });

  it('marks preparation/build interruption as unreported instead of successful zero tests', () => {
    expect(verificationSummary('build failed\n', 'skipped')).toMatchObject({ collection: 'not-reported',
      evidence: null, verifyStepOutcome: 'skipped', failedTests: [], reason: expect.stringContaining('VERIFY_OUTCOMES_UNAVAILABLE') });
    expect(() => verificationSummary('verify-evidence: {bad}', 'failure')).toThrow();
    expect(verificationSummary('not ok 2 - host journal refuses aliases\n', 'failure').failedTests)
      .toEqual([{ file: null, test: 'host journal refuses aliases', state: 'failed', runner: 'node-test' }]);
    expect(verificationSummary('ok 2 - private journal # SKIP JEV_JOURNAL_UNSUPPORTED: Windows\n', 'success').notRun)
      .toMatchObject([{ test: 'private journal', reason: 'JEV_JOURNAL_UNSUPPORTED: Windows', runner: 'node-test' }]);
    expect(verificationSummary('# verify-not-run: {"reason":"CAPABILITY_UNSUPPORTED"}\n', 'failure').notRun)
      .toEqual([{ reason: 'CAPABILITY_UNSUPPORTED' }]);
  });
});

const workflow = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const job = (name: string) => workflow.match(new RegExp(`^  ${name}:\\n(?:    .*\\n|\\n)*`, 'mu'))?.[0] ?? '';
const verify = job('verify');

it('keeps both required checks and lint, and gates the shard matrix and all aggregate steps', () => {
  expect(workflow).toContain('  pull_request:\n  merge_group:\n  push: { branches: [main] }\n  workflow_dispatch:\n  schedule:');
  expect(job('classify')).toContain('PR_BASE: ${{ github.event.pull_request.base.sha }}');
  expect(job('classify')).toContain('PR_HEAD: ${{ github.event.pull_request.head.sha }}');
  expect(job('classify')).toContain('node scripts/ci-docs-only.mjs >> "$GITHUB_OUTPUT"');
  expect(job('classify')).toContain('fetch-depth: 2');
  expect(job('classify')).toContain('mode: ${{ steps.route.outputs.mode }}');
  expect(job('prepare')).toContain("needs: classify\n    if: needs.classify.outputs.mode == 'full'");
  expect(job('lint')).not.toMatch(/^ {4}(?:needs|if):/mu);
  expect(job('lint')).toContain('run: npm run lint:checks');
  for (const name of ['tests', 'journey', 'desktop']) expect(job(name)).toContain('needs: prepare\n');
  expect(job('tests')).toContain("if: needs.prepare.result == 'success'");
  expect(verify).toContain('name: required verify (ubuntu-latest, node ${{ matrix.node }})');
  expect(verify).toContain("node: ['24', '26']");
  expect(verify).toContain('if: always()\n    needs: [classify, prepare, lint, tests, journey]');
  for (const name of ['classify', 'prepare', 'lint', 'tests', 'journey'])
    expect(verify).toContain(`${name.toUpperCase()}: '\${{ needs.${name}.result }}'`);
  expect(verify).toContain("MODE: '${{ needs.classify.outputs.mode }}'");
  const steps = verify.split('\n      - ').slice(2);
  expect(steps.at(-1)).toContain('run: node scripts/ci-aggregate.mjs .pack/shards');
  for (const step of steps) expect(step).toMatch(/^if: needs\.classify\.outputs\.mode == 'full'(?: && steps\.checkout\.outcome == 'failure')?\n/u);
});

it('ends a silent git transfer on every job so checkout can try it again', () => {
  expect(workflow.slice(0, workflow.indexOf('\njobs:\n'))).toMatch(/^env:\n(?: {2}.*\n)* {2}GIT_HTTP_LOW_SPEED_LIMIT: '1000'\n {2}GIT_HTTP_LOW_SPEED_TIME: '30'$/mu);
});

it('ends every checkout after a minute and runs it exactly once more, with the same inputs; no other step of a required job may fail quietly', () => {
  const steps = (name: string) => job(name).split('\n      - ').slice(1), isCheckout = (step: string) => step.includes('uses: actions/checkout@');
  const inputs = (step: string) => step.match(/^ {8}with: (.*)$/mu)?.[1];
  for (const [name, count] of [['classify', 1], ['prepare', 1], ['lint', 1], ['tests', 1], ['journey', 1], ['desktop', 2], ['weights', 1], ['verify', 1]] as const) {
    const checkouts = steps(name).filter(isCheckout); expect(checkouts, name).toHaveLength(2 * count);
    for (let index = 0; index < checkouts.length; index += 2) {
      const first = checkouts[index]!, again = checkouts[index + 1]!, id = first.match(/^ {8}id: (\w+)$/mu)?.[1];
      expect(first, name).toMatch(/^ {8}timeout-minutes: 1\n {8}continue-on-error: true$/mu); expect(again, name).toMatch(/^ {8}timeout-minutes: 1$/mu);
      expect(again.split('\n')[0], name).toContain(`steps.${id}.outcome == 'failure'`); expect(again, name).not.toContain('continue-on-error');
      expect(inputs(again), name).toBe(inputs(first)); expect(steps(name).indexOf(again), name).toBe(steps(name).indexOf(first) + 1);
    }
  }
  expect(workflow.match(/uses: actions\/checkout@/gu)).toHaveLength(18);
  for (const name of ['classify', 'prepare', 'lint', 'tests', 'journey', 'verify']) for (const step of steps(name).filter(text => !isCheckout(text))) expect(step, name).not.toContain('continue-on-error');
});

it('checks out one commit where no history is read and requires the history case in lint, which keeps the full history', () => {
  for (const name of ['prepare', 'tests', 'journey', 'desktop']) expect(job(name), name).not.toContain('fetch-depth');
  expect(job('tests')).toContain('DECKENT_TEST_GIT_HISTORY: delegated\n');
  expect(job('lint')).toContain('with: { persist-credentials: false, fetch-depth: 0 }');
  expect(job('lint')).toContain('run: npx vitest run --configLoader runner tests/contracts/tooling/hardcode-ratchet.test.ts\n        env: { DECKENT_TEST_GIT_HISTORY: required }');
  for (const step of job('lint').split('\n      - ').slice(1).filter(text => !text.includes('uses: actions/checkout@'))) expect(step).not.toMatch(/continue-on-error|^(?: {8})?if:/mu);
  expect(workflow.match(/DECKENT_TEST_GIT_HISTORY/gu)).toHaveLength(2);
});

it('executes the actual verify shell for every combination of prerequisite results on both routes', context => {
  if (process.platform === 'win32') {
    console.log('verify-not-run: CI_VERIFY_BASH_REQUIRED'); context.skip(); return;
  }
  const gate = verify.match(/run: \|\n((?: {10}.*\n)+)/u)?.[1];
  expect(gate).toBeTruthy();
  const inputs = ['CLASSIFY', 'PREPARE', 'LINT', 'TESTS', 'JOURNEY'];
  const loops = inputs.map(key => `for ${key} in success failure cancelled skipped; do`).join('\n');
  const script = `GITHUB_EVENT_NAME=pull_request
  for MODE in full docs unknown ''; do
    ${loops}
    (set -e
    ${gate}
    )
    if [ $? -eq 0 ]; then echo "$MODE $CLASSIFY $PREPARE $LINT $TESTS $JOURNEY"; fi
    ${'done\n'.repeat(inputs.length)}
  done`;
  expect(execFileSync('bash', ['-c', script], { encoding: 'utf8', timeout: 15000 }).trim().split('\n')).toEqual([
    'full success success success success success',
    'docs success skipped success skipped skipped',
  ]);
}, 20000);

it('a re-run of one failed job reads the build and shards of the attempt that made them, and never an older result', () => {
  const picked = (names: string[], first: string | undefined, last: string | undefined) => currentShards(names, first, last).map(row => row.name);
  // Only shard 2 (or only the aggregate) ran again: the untouched shard keeps its first receipt.
  expect(picked(['shard-node24-1-1', 'shard-node24-2-1', 'shard-node24-2-2'], '1', '2')).toEqual(['shard-node24-1-1', 'shard-node24-2-2']);
  expect(picked(['shard-node24-1-9', 'shard-node24-1-10'], '1', '10')).toEqual(['shard-node24-1-10']);
  // A build made again invalidates every shard before it: shard 1 is then missing, not reused.
  expect(picked(['shard-node24-1-1', 'shard-node24-2-2'], '2', '2')).toEqual(['shard-node24-2-2']);
  for (const range of [[undefined, '1'], ['', '1'], ['2', '1'], ['x', '1']] as const) expect(() => picked([], range[0], range[1])).toThrow('Run attempts unavailable');
  expect(() => picked(['other'], '1', '1')).toThrow('Unexpected shard artifact');
  const attempt = "${{ needs.prepare.outputs[format('attempt-node{0}', matrix.node)] }}";
  expect(verify).toContain(`PREPARE_ATTEMPT: ${attempt}`);
  for (const name of ['tests', 'verify']) expect(job(name)).toContain(`name: build-node\${{ matrix.node }}-${attempt}`);
  for (const node of ['24', '26']) expect(job('prepare')).toContain(`attempt-node${node}: \${{ steps.attempt.outputs.node${node} }}`);
  // No reader asks for this attempt's artifact: an untouched job left it under an earlier one.
  for (const step of workflow.split('\n      - ').filter(text => text.includes('download-artifact@'))) expect(step).not.toContain('github.run_attempt');
});
