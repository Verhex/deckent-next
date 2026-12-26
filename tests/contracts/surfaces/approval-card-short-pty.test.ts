import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { openPtySession } from '../support/pty-session.js';
import { personMarkersUnset } from '../support/person-env.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';

// BeUser walk 2026-12-26, RED 1: on an 18-row terminal the 35-line card said "too short", and y answered "too quick" five seconds later. The compiled
// Workline on a real terminal; every wait before a y is longer than the repeat guard, so "too quick" would always be a false reason.
const FIXTURE = resolve('tests/contracts/surfaces/approval-card-short-pty.fixture.mjs'), COLUMNS = 100, QUICK = 'Çok hızlı';
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
async function openCard(rows: number, scopes = false, inline = false, queued = 0) {
  const session = openPtySession([process.execPath, FIXTURE], process.cwd(), { ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color', PTY_ROWS: String(rows), PTY_COLUMNS: String(COLUMNS), ...(scopes ? { SCOPES: '1' } : {}), ...(inline ? { INLINE: '1' } : {}), ...(queued ? { HOLD: '4000' } : {}) });
  const screen = () => terminalBuffers(session.raw(), COLUMNS, rows).text;
  await session.waitFor('HAZIR-HEDEF'); await pause(300); await session.type('git\r');
  for (let index = 1; index <= queued; index++) { await pause(150); await session.type(`mesaj-${index}\r`); }
  if (queued) { await pause(500); expect(screen()).toContain('mesaj-1'); expect(screen()).not.toContain('Hayır (n)'); }
  await session.waitFor('Hayır (n)'); await pause(900);
  return { ...session, screen };
}

/** The card's body rows as the terminal shows them now: everything between its title row and its counter row. */
function bodyRows(screen: string): string[] {
  const lines = screen.split('\n'), title = lines.findIndex(line => line.includes('Onay gerekiyor'));
  const end = lines.findIndex((line, index) => index > title && /satır \d+–\d+ \/ \d+|Kalan metin gösterildi/u.test(line));
  expect(title, screen).toBeGreaterThan(-1); expect(end, screen).toBeGreaterThan(title);
  return lines.slice(title + 1, end).map(line => line.replace(/^│ ?| *│$/gu, ''));
}

// Each case is its own process on its own terminal and mostly waits, so the cases run side by side.
it.skipIf(process.platform === 'win32').concurrent.each([[18, false, false, 0], [18, true, false, 0], [18, false, true, 0], [20, false, false, 0], [13, false, false, 0], [15, true, false, 0],
  [13, false, false, 2], [13, false, false, 5], [18, false, false, 2], [18, false, false, 5], [24, false, false, 2], [24, false, false, 5], [18, false, true, 5], [24, false, true, 5],
] as const)('%i rows (standing answers: %s, inline layout: %s, queued messages: %i): y pages through every line and a separate y at the end approves', async (rows, scopes, inline, queued) => {
  const card = await openCard(rows, scopes, inline, queued);
  try {
    const seen: string[] = []; let next = 1, presses = 0, size = 0;
    for (;;) {
      const screen = card.screen(), body = bodyRows(screen), at = /satır (\d+)–(\d+) \/ (\d+)/u.exec(screen);
      expect(screen).not.toContain(QUICK);
      if (presses === 0) expect(screen).toContain('onay kapalı: önce metnin sonunu görün');
      if (!at) { // the last page: it overlaps the one before it and ends with the last line
        expect(screen).toContain('Kalan metin gösterildi. Onay verilmedi'); seen.push(...body.slice(body.length - (size - seen.length))); break;
      }
      const [from, to, total] = at.slice(1).map(Number) as [number, number, number]; size = total;
      expect(from, 'a whole page each time').toBe(next); expect(to - from, screen).toBeGreaterThanOrEqual(1);
      expect(body, `the card counts exactly the rows it shows\n${screen}`).toHaveLength(to - from + 1); seen.push(...body);
      next = to + 1; presses++; expect(presses).toBeLessThan(25);
      await card.type('y'); await pause(900);
    }
    expect(seen).toHaveLength(size);
    expect(seen.flatMap(row => /\bline \d+\./u.exec(row)?.[0] ?? [])).toEqual(Array.from({ length: 20 }, (_, index) => `line ${index + 1}.`));
    expect(card.text()).not.toContain('CLOSED');
    await card.type('y');
    if (queued) { await pause(1000); expect(card.screen()).not.toContain('Onay gerekiyor'); expect(card.screen()).toContain('mesaj-1'); } // the queue is back, nothing was lost
    await card.waitFor('CLOSED allow');
  } finally { await card.close(); }
}, 90_000);

it.skipIf(process.platform === 'win32').concurrent('12 rows: one readable line is not a card; it says how tall the window must be, no key says "too quick", and n and Esc answer', async () => {
  for (const [key, end] of [['n', 'deny'], ['\u001b', 'deny']] as const) {
    const card = await openCard(12);
    try {
      const said = () => card.screen().replace(/[│\s]+/gu, ' ');
      expect(said()).toContain('Pencereyi en az 13 satır yapın; Hayır (n) ve Esc çalışır.');
      for (const yes of ['y', '\u001b[A', '\r']) { await card.type(yes); await pause(900); expect(said()).not.toContain(QUICK); expect(said()).toContain('en az 13 satır'); }
      expect(card.text()).not.toContain('CLOSED');
      await card.type(key); await card.waitFor(`CLOSED ${end}`);
    } finally { await card.close(); }
  }
}, 90_000);
