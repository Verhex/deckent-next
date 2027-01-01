// Runs the tests of a delivery check: an offline, read-only container without build output or native addons. It takes the core contract suites and
// every quick surface test. A file without a recorded duration (a new one) runs too. `--list` prints the selection.
import { globSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fileIdentity } from './ci-test-plan.mjs';

const CORE = ['domain', 'engine', 'evaluation', 'installation', 'platform', 'policy', 'supervisor', 'workspaces'];
const QUICK = ['surfaces'], QUICK_MS = 4000;
// The container's heap ceiling is meant for one process. Two test forks under it reached 2.9 of 3 GiB and were killed in a full run; with 1 GiB each they peak at 2.2.
const FORKS = '2', FORK_HEAP = '--max-old-space-size=1024';
// Measured in that container: these need `dist/` or the compiled addons. CI runs all of them, and tests/contracts/tooling/delivery-tests.test.ts
// refuses a new test that starts either and is missing here.
const NEEDS_BUILD = new Set([
  ...['cancellation-delivery-process', 'dispatch-store', 'effect-declaration', 'parallel-dag-capacity', 'resource-observation-process', 'run-branch', 'run-progression',
    'run-workspace-custody', 'service-shutdown-store', 'uninstall-application'].map(name => `engine/${name}`),
  'platform/config-directory-process',
  ...['beuser-rendered-screen', 'decision-card-hidden-pty', 'doctor-human', 'model-login-cli', 'person-steps-pty-process', 'policy-vocabulary', 'setup-worker-image', 'terminal-info-windows-workline'].map(name => `surfaces/${name}`),
].map(name => `tests/contracts/${name}.test.ts`));

export function deliveryTests(files, durations) {
  return files.map(fileIdentity).filter(file => {
    const suite = file.split('/')[2];
    return !NEEDS_BUILD.has(file) && (CORE.includes(suite) || QUICK.includes(suite) && (durations[file] ?? 0) <= QUICK_MS);
  }).sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = deliveryTests(globSync('tests/contracts/**/*.test.ts'), JSON.parse(readFileSync('scripts/ci-test-durations.json', 'utf8')).durationMs);
  if (!files.length) throw new Error('No delivery tests found');
  if (process.argv.includes('--list')) console.log(files.join('\n'));
  else {
    const vitest = fileURLToPath(new URL('vitest.mjs', import.meta.resolve('vitest/package.json')));
    const run = spawnSync(process.execPath, [vitest, 'run', '--configLoader', 'runner', '--cache', 'false', ...files], { stdio: 'inherit', env: { ...process.env, VITEST_MAX_FORKS: FORKS, NODE_OPTIONS: FORK_HEAP } });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  }
}
