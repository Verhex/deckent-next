import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { openPtySession } from '../support/pty-session.js';
import { personMarkersUnset } from '../support/person-env.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';

// BeUser walk 2026-12-26, RED 1: on an 18-row terminal the 35-line card said "too short", and y answered "too quick" five seconds later. The compiled
// Workline on a real terminal; every wait before a y is longer than the repeat guard, so "too quick" would always be a false reason.
const FIXTURE = resolve('tests/contracts/surfaces/approval-card-short-pty.fixture.mjs'), COLUMNS = 100, QUICK = 'Çok hızlı';
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
async function openCard(rows: number, scopes = false, inline = false) {
  const session = openPtySession([process.execPath, FIXTURE], process.cwd(), { ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color', PTY_ROWS: String(rows), PTY_COLUMNS: String(COLUMNS), ...(scopes ? { SCOPES: '1' } : {}), ...(inline ? { INLINE: '1' } : {}) });
  const screen = () => terminalBuffers(session.raw(), COLUMNS, rows).text;
  await session.waitFor('HAZIR-HEDEF'); await pause(300); await session.type('git\r');
  await session.waitFor('Hayır (n)'); await pause(900);
  return { ...session, screen };
}

it.skipIf(process.platform === 'win32').each([[18, false, false], [18, true, false], [18, false, true], [20, false, false], [13, false, false], [15, true, false]] as const)('%i rows (standing answers: %s, inline layout: %s): y pages through every line and a separate y at the end approves', async (rows, scopes, inline) => {
  const card = await openCard(rows, scopes, inline);
  try {
    let next = 1, presses = 0;
    for (;;) {
      const screen = card.screen(), at = /satır (\d+)–(\d+) \/ (\d+)/u.exec(screen);
      expect(screen).not.toContain(QUICK); expect(screen).toContain('Onay gerekiyor');
      if (presses === 0) expect(screen).toContain('onay kapalı: önce metnin sonunu görün');
      if (!at) { expect(screen).toContain('Kalan metin gösterildi. Onay verilmedi'); break; } // the last page
      const [from, to, total] = at.slice(1).map(Number) as [number, number, number];
      expect(from, screen).toBeLessThanOrEqual(next); expect(to - from, screen).toBeGreaterThanOrEqual(1);
      if (to < total) expect(from, 'a whole page each time').toBe(next);
      next = to + 1; presses++; expect(presses).toBeLessThan(25);
      await card.type('y'); await pause(900);
    }
    expect(card.text()).not.toContain('CLOSED');
    await card.type('y'); await card.waitFor('CLOSED allow');
  } finally { await card.close(); }
}, 90_000);

it.skipIf(process.platform === 'win32')('12 rows: one readable line is not a card; it says how tall the window must be, no key says "too quick", and n and Esc answer', async () => {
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
