import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openPtySession } from '../support/pty-session.js';
import { personMarkersUnset } from '../support/person-env.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';

// BeUser walk 2026-12-26, RED 1: on an 18-row terminal the 35-line card said "too short", and y answered "too quick" five seconds later. The compiled
// Workline on a real terminal; every wait before a y is longer than the repeat guard, so "too quick" would always be a false reason.
const FIXTURE = resolve('tests/contracts/surfaces/approval-card-short-pty.fixture.mjs'), COLUMNS = 100, QUICK = 'Çok hızlı';
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
async function openCard(rows: number, scopes = false, inline = false, queued = 0) {
  const hold = queued ? join(await mkdtemp(join(tmpdir(), 'card-hold-')), 'show') : null;
  const session = openPtySession([process.execPath, FIXTURE], process.cwd(), { ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color', PTY_ROWS: String(rows), PTY_COLUMNS: String(COLUMNS), ...(scopes ? { SCOPES: '1' } : {}), ...(inline ? { INLINE: '1' } : {}), ...(hold ? { HOLD: hold } : {}) });
  const screen = () => terminalBuffers(session.raw(), COLUMNS, rows).text;
  await session.waitFor('HAZIR-HEDEF'); await pause(300); await session.type('git\r');
  for (let index = 1; index <= queued; index++) { await pause(150); await session.type(`mesaj-${index}\r`); }
  if (hold) { await vi.waitFor(() => expect(screen()).toContain('mesaj-1'), { timeout: 20_000, interval: 100 }); await pause(500); expect(screen()).not.toContain('Hayır (n)'); await writeFile(hold, ''); } // the card comes only now, however slow the machine is
  await session.waitFor('Hayır (n)'); await pause(780);
  return { ...session, screen, /** What stands after the answer was seen: the program may end now. */ seen: async () => { if (hold) await writeFile(`${hold}.seen`, ''); } };
}

/** The card's body rows as the terminal shows them now: everything between its title row and its counter row. */
function bodyRows(screen: string): string[] {
  const lines = screen.split('\n'), title = lines.findIndex(line => line.includes('Onay gerekiyor'));
  const end = lines.findIndex((line, index) => index > title && /satır \d+–\d+ \/ \d+|Kalan metin gösterildi/u.test(line));
  expect(title, screen).toBeGreaterThan(-1); expect(end, screen).toBeGreaterThan(title);
  return lines.slice(title + 1, end).map(line => line.replace(/^│ ?| *│$/gu, ''));
}

// Each case is its own process on its own terminal and mostly waits, so the cases run side by side.
vi.setConfig({ maxConcurrency: 3 });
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
      await card.type('y'); await pause(1300);
    }
    expect(seen).toHaveLength(size);
    expect(seen.flatMap(row => /\bline \d+\./u.exec(row)?.[0] ?? [])).toEqual(Array.from({ length: 20 }, (_, index) => `line ${index + 1}.`));
    expect(card.text()).not.toContain('CLOSED');
    await card.type('y');
    // The queue is back, nothing was lost. The program ends only after this was seen: when it ended 2.5 s after the answer, it could draw the queue and
    // be gone while this process was still replaying another case's screen (CI runs 52211028513 and 52239070780).
    if (queued) { await vi.waitFor(() => { const now = card.screen(); expect(now).not.toContain('Onay gerekiyor'); expect(now).toContain('mesaj-1'); }, { timeout: 20_000, interval: 100 }); await card.seen(); }
    await card.waitFor('CLOSED allow');
  } finally { await card.close(); }
}, 90_000);

it.skipIf(process.platform === 'win32').concurrent('12 rows: one readable line is not a card; it says how tall the window must be, no key says "too quick", and n and Esc record no answer either', async () => {
  for (const no of ['n', '\u001b']) {
    const card = await openCard(12);
    try {
      const said = () => card.screen().replace(/[│\s]+/gu, ' ');
      expect(said()).toContain('Pencereyi en az 13 satır yapın; o zamana kadar hiçbir tuş yanıt sayılmaz.');
      for (const yes of ['y', '\u001b[A', '\r']) { await card.type(yes); await pause(780); expect(said()).not.toContain(QUICK); expect(said()).toContain('en az 13 satır'); }
      await card.type(no); await pause(780); expect(said()).toContain('en az 13 satır');
      expect(card.text()).not.toContain('CLOSED');
    } finally { await card.close(); }
  }
}, 90_000);

/** The delivery card of a 25-file result, opened as a person does. */
async function openDelivery(rows: number, inline = false, done = false, held = '', ticket = false, carries = '') {
  const session = openPtySession([process.execPath, FIXTURE], process.cwd(), { ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color', PTY_ROWS: String(rows), PTY_COLUMNS: String(COLUMNS), DELIVERY: done ? 'done' : '1', ...(held ? { HELD: held } : {}), ...(ticket ? { TICKET: '1' } : {}), ...(carries ? { CARRIES: carries } : {}), ...(inline ? { INLINE: '1' } : {}) });
  const screen = () => terminalBuffers(session.raw(), COLUMNS, rows).text;
  await session.waitFor('HAZIR-HEDEF'); await pause(300); await session.type('/deliver\r');
  await session.waitFor(/Teslim ·|en az/u); await pause(780);
  return { ...session, screen };
}

it.skipIf(process.platform === 'win32').concurrent.each([18, 12])('%i rows: a waiting ticket of a job with a permit shows why it asks, pages with y and opens its exact card at the end', async rows => {
  const card = await openDelivery(rows, false, false, 'ended', true);
  try {
    const screen = card.screen(); expect(screen.replace(/[│\s]+/gu, ' '), screen).toContain('Kararı siz verirsiniz.'); expect(screen, screen).toContain('hayır, kuyruktan çıkar');
    for (let presses = 0; presses < 12 && !card.text().includes('CLOSED'); presses++) { await card.type('y'); await pause(1300); } // a y pages first; the one at the end opens the exact card
    await card.waitFor('CLOSED ticket');
  } finally { await card.close(); }
}, 60_000);

// Owner decision 12: what a yes delivers besides the part itself is whole on the first page, before any key.
it.skipIf(process.platform === 'win32').concurrent.each([[18, 'declined'], [12, 'declined'], [12, 'set-aside'], [12, 'unknown']] as const)('%i rows (%s): the first page says what refused change the part carries', async (rows, carries) => {
  const card = await openDelivery(rows, false, false, 'ended', false, carries);
  try { expect(card.screen().replace(/[│\s]+/gu, ' '), card.screen()).toContain(carries === 'declined' ? 'Bu parça, Hayır dediğiniz ilk değişikliğini de içerir: evetiniz onu da teslim eder.'
    : carries === 'set-aside' ? 'Bu parça, kenara koyduğunuz ilk değişikliğini de içerir: evetiniz onu da teslim eder.' : 'Bilinmiyor: bu parça, Hayır dediğiniz ya da kenara koyduğunuz bir değişikliği içeriyor veya sonraki bir parçanın geri aldığını yeniden getiriyor olabilir. Kayıt okunamadı.'); } finally { await card.close(); }
}, 60_000);

// BeUser walk R2, RED 1b: 18 rows showed one of the delivery card's 40 lines at a time; 39 presses outlived the 60 s the preview may be answered in.
it.skipIf(process.platform === 'win32').concurrent.each([[18, false, ''], [18, true, ''], [10, false, ''], [24, false, ''], [18, false, 'ended'], [12, false, 'ended'], [18, true, 'ended']] as const)('%i rows (inline layout: %s, permit held: %s): the delivery card pages through every line and a separate y at the end delivers', async (rows, inline, held) => {
  const card = await openDelivery(rows, inline, false, held);
  try {
    const seen: string[] = []; let next = 1, presses = 0;
    for (;;) {
      const screen = card.screen(), lines = screen.split('\n'), title = lines.findIndex(line => line.includes('Teslim ·')), at = /satır (\d+)–(\d+) \/ (\d+)/u.exec(screen);
      expect(title, screen).toBeGreaterThan(-1); expect(screen).not.toContain(QUICK);
      const end = lines.findIndex((line, index) => index > title && /satır \d+–\d+ \/ \d+|Kalan metin gösterildi/u.test(line)); seen.push(...lines.slice(title + 1, end));
      if (!at) { expect(screen).toContain('Kalan metin gösterildi. Onay verilmedi'); break; }
      const [from, to] = at.slice(1).map(Number) as [number, number];
      expect(from, 'a whole page each time').toBe(next); expect(end - title - 1, screen).toBe(to - from + 1);
      if (rows >= 18) expect(to - from + 1, screen).toBeGreaterThanOrEqual(4);
      // Why the job's permit did not deliver this part is whole on the first page, before any key.
      if (held && presses === 0) expect(screen.replace(/[│\s]+/gu, ' ')).toContain('İş izniniz bu parçayı teslim etmedi: teslim bileti durdu ya da hiç hazırlanamadı. Tabanı değiştiyse bu işi /do ile yeniden isteyin. Kararı siz verirsiniz.');
      next = to + 1; presses++; expect(presses).toBeLessThan(25);
      await card.type('y'); await pause(1300);
    }
    const names = seen.flatMap(row => /dosya-\d+\.txt/u.exec(row)?.[0] ?? []), shown = [...new Set(names)];
    expect(shown.length).toBeGreaterThanOrEqual(12); expect(shown).toEqual(Array.from({ length: shown.length }, (_, index) => `dosya-${index + 1}.txt`));
    expect(card.text()).not.toContain('CLOSED');
    await card.type('y'); await card.waitFor('CLOSED deliver');
  } finally { await card.close(); }
}, 90_000);

it.skipIf(process.platform === 'win32').concurrent('9 rows: the delivery card says how tall the window must be; y delivers nothing and n closes it', async () => {
  const card = await openDelivery(9);
  try {
    const said = () => card.screen().replace(/[│\s]+/gu, ' ');
    expect(said()).toContain('Pencereyi en az 10 satır yapın; n ve Esc kapatır.');
    await card.type('y'); await pause(1300); expect(said()).toContain('en az 10 satır'); expect(said()).not.toContain(QUICK);
    await card.type('n'); await pause(1300); expect(said()).not.toContain('en az 10 satır'); expect(card.text()).not.toContain('CLOSED');
  } finally { await card.close(); }
}, 90_000);

// PR #326 review: the finished delivery took the "too short, the result keeps waiting" text in place of its result and its rollback command.
it.skipIf(process.platform === 'win32').concurrent('12 rows: once the files are written the card shows its result and rollback, never that it waits; the input bar is back and Ctrl+O reads every line', async () => {
  const card = await openDelivery(12, false, true);
  try {
    const flat = (text: string) => text.replace(/[│\s]+/gu, ' '), waits = /beklemeye devam|en az \d+ satır|Onay verilmedi/u;
    for (let presses = 0; !card.screen().includes('Kalan metin gösterildi'); presses++) { expect(presses).toBeLessThan(25); await card.type('y'); await pause(1300); }
    await card.type('y'); await pause(1500);
    expect(flat(card.screen())).not.toMatch(waits);
    await card.type('yaz'); await pause(300); expect(card.screen(), 'the input bar has the keyboard').toMatch(/│ yaz/u);
    await card.type('\u0015'); await card.type('\u000f'); await pause(780); await card.type('\u001b[H'); await pause(300);
    const seen: string[] = []; let last = 0;
    for (let presses = 0; ; presses++) {
      const screen = card.screen(), lines = screen.split('\n'), title = lines.findIndex(line => line.includes('Teslim ·')), end = lines.findIndex(line => /satır \d+–\d+ \/ \d+/u.test(line));
      expect(title, screen).toBeGreaterThan(-1); expect(end, screen).toBeGreaterThan(title); expect(flat(screen)).not.toMatch(waits);
      const [from, to, total] = /satır (\d+)–(\d+) \/ (\d+)/u.exec(screen)!.slice(1).map(Number) as [number, number, number];
      expect(from, screen).toBeLessThanOrEqual(last + 1); seen.push(...lines.slice(title + 1, end).slice(last + 1 - from)); last = to;
      if (to === total) break;
      expect(presses).toBeLessThan(50); await card.type('\u001b[6~'); await pause(120);
    }
    const said = flat(seen.join(' ')); expect(said).toContain('Dosyalarınıza yazıldı (commit atılmadı)'); expect(said).toContain('deckent task integration-rollback --scope');
    await card.type('\u001b'); await pause(400); expect(card.screen()).not.toContain('Teslim ·');
  } finally { await card.close(); }
}, 90_000);

it.skipIf(process.platform === 'win32').each(['poll', 'immediate', 'timer'])('reads the rest of a sentence after a stall in %s before accepting y', async phase => {
  const session = openPtySession([process.execPath, FIXTURE], process.cwd(), {
    ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color', PTY_ROWS: '60', PTY_COLUMNS: '120', STALL: phase,
  });
  try {
    await session.waitFor('HAZIR-HEDEF'); await session.type('git\r');
    await session.waitFor('Hayır (n)'); await pause(500);
    await session.type('y'); await session.waitFor('STALL', 0, 3000);
    await session.type('arın'); await pause(1400);
    expect(session.text()).not.toContain('CLOSED');
    expect(terminalBuffers(session.raw(), 120, 60).text).toContain('yarın');
  } finally { await session.close(); }
});
