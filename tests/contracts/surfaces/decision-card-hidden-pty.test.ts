import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';
import { DRIVER, execute } from '../support/init-pty.js';
import { personMarkersUnset } from '../support/person-env.js';

// The rule of decision-card-hidden.test.ts (no key answers a card the person cannot see); it starts `dist/`, so a delivery check leaves it to CI.
// The compiled Workline on a real terminal: the card comes while the window is 5 or 12 rows tall, then the person enlarges it.
const FIXTURE = resolve('tests/contracts/surfaces/approval-card-short-pty.fixture.mjs'), WAIT = 1.2;
async function pty(steps: readonly (readonly [string, string, number])[], rows: number) {
  const env = { ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color' };
  const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify([['HAZIR-HEDEF', 'RAW:git', 0.5], ['git', 'RAW:\r', 0.5], ...steps]), JSON.stringify([process.execPath, FIXTURE]), process.cwd(), JSON.stringify([rows, 100])], { env, maxBuffer: 1 << 25 }).catch((error: { stdout: string }) => { throw new Error(error.stdout.slice(-3000)); });
  return JSON.parse(stdout) as { status: number; output: string; marks: number[] };
}
it.skipIf(process.platform === 'win32').each([5, 12])('on a real terminal of %i rows n and Esc leave the approval waiting; enlarged, the card is there and its n denies', async rows => {
  const { output, status, marks } = await pty([['Pencereyi', 'RAW:n', WAIT], ['', 'RAW:\u001b', WAIT], ['', 'RESIZE:[60, 100]', WAIT], ['Hayır (n)', 'RAW:\r', WAIT], ['', 'RAW:n', WAIT]], rows);
  expect(output.slice(0, marks[4])).not.toContain('CLOSED'); expect(terminalBuffers(output.slice(0, marks[5]), 100, 60).text).toContain('line 9.');
  expect(output).toContain('CLOSED deny'); expect(status).toBe(0);
}, 60_000);
it.skipIf(process.platform === 'win32')('on a real terminal of 5 rows Ctrl+C goes to the input, which takes text; enlarged, Ctrl+O comes back to the card', async () => {
  const { output, status, marks } = await pty([['Pencereyi', 'RAW:\u0003', WAIT], ['', 'RAW:taslak', WAIT], ['', 'RESIZE:[60, 100]', WAIT], ['', 'RAW:\u000f', WAIT], ['', 'RAW:n', WAIT]], 5);
  expect(output.slice(0, marks[6])).not.toContain('CLOSED'); const shown = terminalBuffers(output.slice(0, marks[5]), 100, 60).text; expect(shown).toContain('Onay gerekiyor'); expect(shown).toContain('taslak');
  expect(output).toContain('CLOSED deny'); expect(status).toBe(0);
}, 60_000);
