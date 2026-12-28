import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { DECISION_CARRIED_MS } from '#surfaces/core/terminal-window/index.js';
import { openPtySession } from '../support/pty-session.js';
import { personMarkersUnset } from '../support/person-env.js';

// Owner report 2026-12-25: `approval decide` drew 18 of 20 lines; y did nothing and said nothing. The compiled card on a real terminal (50 rows).
const FIXTURE = resolve('tests/contracts/surfaces/approval-card-unread-pty.fixture.mjs');
const open = (body: number, cards = 1) => openPtySession([process.execPath, FIXTURE], process.cwd(), { ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color', BODY: String(body), CARDS: String(cards) });
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

it.skipIf(process.platform === 'win32')('a body two lines taller than its window: the first y shows the rest, the second approves; n and Esc answer at once', async () => {
  // A long first card measures how many lines this terminal shows and how many lines the card adds around the summary.
  const probe = open(80);
  const [shown, around] = await (async () => {
    await probe.waitFor('Enter onayla'); const [, to, total] = /1-(\d+)\/(\d+)/u.exec(probe.flat())!;
    return [Number(to), Number(total) - 80] as const;
  })().finally(() => probe.close());
  const body = shown + 2 - around;
  for (const [first, end] of [['y', 'allow'], ['n', 'deny'], ['\u001b', null]] as const) {
    const card = open(body);
    try {
      await card.waitFor('Enter onayla');
      expect(card.flat()).toContain(`1-${shown}/${shown + 2}`); expect(card.flat()).toContain('Evet, bu sefer (y) · onay kapalı: önce metnin sonunu görün');
      const mark = card.mark(); await card.type(first);
      if (first === 'y') {
        await card.waitFor('Kalan metin gösterildi. Onay verilmedi', mark);
        expect(card.flat(mark)).toContain(`line ${body}.`); expect(card.text()).not.toContain('DECIDED');
        await pause(900); await card.type('y');
      }
      await card.waitFor('CLOSED', mark);
      if (end === null) expect(card.text()).not.toContain('DECIDED'); else expect(card.text()).toContain(`DECIDED ${end}`);
    } finally { await card.close(); }
  }
}, 120_000);

it.skipIf(process.platform === 'win32')('a held y decides one card only: its delayed first repeat and the fast ones after it leave the next card waiting, and say why', async () => {
  const cards = open(2, 2), decided = () => cards.text().split('DECIDED allow').length - 1;
  try {
    await cards.waitFor('Enter onayla'); await pause(300);
    const mark = cards.mark(); await cards.type('y'); await cards.waitFor('CARD 2', mark); await pause(200); // waitFor adds 300 ms: about a keyboard's repeat delay
    for (let i = 0; i < 25; i++) { await cards.type('y'); await pause(30); }
    await cards.waitFor('Çok hızlı: bir an bekleyip yeniden basın', mark); expect(decided()).toBe(1);
    await pause(DECISION_CARRIED_MS + 80); await cards.type('y'); await cards.waitFor(/CLOSED[\s\S]*CLOSED/u, mark); expect(decided()).toBe(2);
  } finally { await cards.close(); }
}, 60_000);
