import { EntryWindow } from '#surfaces/core/terminal-panels/index.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { createElement, Fragment, useState, type ReactElement } from 'react';
import { Box, render, Text, useInput, usePaste } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveWorklinePalette, WorklinePaletteProvider } from '#surfaces/core/terminal-kit-ink/index.js';
import { cells, plainText, resolveRenderGlyphs, span, HumanTextContext, RenderGlyphsContext } from '#surfaces/core/terminal-render-ink/index.js';
import { CardLetterDelay, WindowFocusHint, createWindowDrawing, DecisionArmContext, WindowDrawingContext, CardCopyContext, DECISION_ARM_DEFAULT, DECISION_CARRIED_MS, DECISION_REPEAT_MS, DecisionArmLabelsContext, QuestionRows, questionGuard, cardCopyText, Window, WindowStackProvider, WINDOW_PRIORITY, layoutWindowLines, scrollBy, topWindowLayer, useFocusOwner, type WindowLine } from '#surfaces/core/terminal-window/index.js';

import { ArrowPicker, ListPicker } from '#surfaces/core/terminal-picker/index.js';
import { useOrderCard } from '#surfaces/core/terminal-delivery/index.js';
import { clipboardRequest } from '#surfaces/core/terminal-host/index.js';
import { pickerLabels } from '#surfaces/core/work-labels/index.js';
import { snapshotKnownSecrets } from '#platform/index.js';

class Screen extends Writable {
  frame = '';
  readonly isTTY = true;
  constructor(readonly columns: number, readonly rows: number) { super(); }
  override _write(chunk: Buffer, _encoding: string, done: () => void) { this.frame = chunk.toString('utf8'); done(); }
}
function keyboard() {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  return stdin;
}
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const ESC = '\u001B', DOWN = '\u001B[B', PAGE_DOWN = '\u001B[6~', END = '\u001B[F', HOME = '\u001B[H';
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });

function mount(node: ReactElement, columns = 100, rows = 40, ascii = false) {
  const stdout = new Screen(columns, rows), stdin = keyboard();
  const tree = createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette('none'),
    children: createElement(RenderGlyphsContext.Provider, { value: resolveRenderGlyphs(ascii) }, createElement(WindowStackProvider, null, node)) });
  const instance = render(createElement(CardLetterDelay.Provider, { value: 10 }, tree), { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false });
  mounted.push(instance);
  const press = async (keys: string) => { stdin.write(keys); await settle(); };
  return { stdin, stdout, press, frame: () => stdout.frame };
}

/** A stand-in composer: it types only while no window is open, exactly as the workline composer's `active` is wired. */
function Composer({ typed }: { readonly typed: string[] }) {
  const owner = useFocusOwner();
  useInput(input => { typed.push(input); }, { isActive: owner.idle });
  return createElement(Text, null, owner.idle ? 'COMPOSER-ACTIVE' : 'COMPOSER-IDLE');
}

function Stacked({ log, typed }: { readonly log: string[]; readonly typed: string[] }) {
  const [open, setOpen] = useState({ a: true, b: true });
  return createElement(Box, { flexDirection: 'column' },
    open.a ? createElement(Window, { decision: false, title: [span('WINDOW-A')], hints: 'A-HINTS', position: '{from}-{to}/{total}', body: [{ spans: [span('a body')] }],
      onInput: (input: string) => { if (input === 'x') { log.push('a:x'); return true; } return false; }, onClose: () => { log.push('a:close'); setOpen(state => ({ ...state, a: false })); } }) : null,
    open.b ? createElement(Window, { decision: false, title: [span('WINDOW-B')], hints: 'B-HINTS', position: '{from}-{to}/{total}', body: [{ spans: [span('b body')] }],
      onInput: (input: string) => { if (input === 'x') { log.push('b:x'); return true; } return false; }, onClose: () => { log.push('b:close'); setOpen(state => ({ ...state, b: false })); } }) : null,
    createElement(Composer, { typed }));
}

describe('terminal window stack', () => {
  it('108: every navigation key ends typed text; Tab, Esc and Ctrl+C retain their owner meaning', async () => {
    const answers: string[] = [], seen: string[] = [];
    const view = mount(createElement(DecisionArmLabelsContext.Provider, { value: { arming: 'ARMING', ignored: 'IGNORED', typedText: 'TEXT-IS-NOT-AN-ANSWER', unchosen: 'NOTHING-CHOSEN' } },
      createElement(Window, { title: [span('Decision')], hints: 'CHOICES', position: '', decision: true,
        body: Array.from({ length: 40 }, (_, index) => ({ spans: [span(`ROW-${index}`)] })), onClose: () => { answers.push('closed'); },
        onInput: (input, key) => { if (key.tab) { seen.push('tab'); return true; } if (key.ctrl && input === 'c') { answers.push('no'); return true; }
          if (input === 'y') { answers.push('yes'); return true; } if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.pageUp || key.pageDown || key.home || key.end) seen.push('navigation'); return false; } })), 100, 60);
    await settle(DECISION_ARM_DEFAULT + 100); expect(view.frame()).toContain('CHOICES');
    for (const recovery of ['\u001b[A', DOWN, '\u001b[C', '\u001b[D', '\u001b[5~', PAGE_DOWN, HOME, END]) {
      const count = answers.length;
      await view.press('/'); expect(view.frame()).toContain('TEXT-IS-NOT-AN-ANSWER');
      for (const text of 'ynsaq12jk ') await view.press(text);
      expect(answers).toHaveLength(count);
      await view.press('\t'); expect(seen.at(-1)).toBe('tab');
      await view.press(recovery); expect(seen.at(-1)).toBe('navigation');
      await view.press('y'); expect(answers).toHaveLength(count + 1);
    }
    await view.press('/'); await view.press('\r'); expect(view.frame()).toContain('NOTHING-CHOSEN'); expect(view.frame()).toContain('CHOICES');
    await view.press('\u001bz'); expect(view.frame()).toContain('NOTHING-CHOSEN'); // An unhandled control chord does not clear the note.
    await view.press('\t'); expect(view.frame()).not.toContain('NOTHING-CHOSEN'); // A taken key clears it.
    await view.press('/'); await view.press(DOWN); expect(view.frame()).toContain('CHOICES'); expect(view.frame()).not.toContain('NOTHING-CHOSEN');
    await view.press('/'); await view.press(ESC); expect(answers.at(-1)).toBe('closed');
    await view.press('\u0003'); expect(answers.at(-1)).toBe('no');
  });
  it('two windows stack: Esc closes the top first, focus returns to the one below, then to the composer', async () => {
    const log: string[] = [], typed: string[] = [];
    const view = mount(createElement(Stacked, { log, typed }));
    await settle(60);
    expect(view.frame()).toContain('WINDOW-A');
    expect(view.frame()).toContain('WINDOW-B');
    expect(view.frame()).toContain('COMPOSER-IDLE');
    await view.press('x');
    expect(log).toEqual(['b:x']);
    await view.press(ESC);
    expect(log).toEqual(['b:x', 'b:close']);
    expect(view.frame()).not.toContain('WINDOW-B');
    await view.press('x');
    expect(log).toEqual(['b:x', 'b:close', 'a:x']);
    await view.press(ESC);
    expect(log.at(-1)).toBe('a:close');
    expect(view.frame()).toContain('COMPOSER-ACTIVE');
    // Nothing reached the composer while a window was open.
    expect(typed).toEqual([]);
    await view.press('z');
    expect(typed).toEqual(['z']);
  });

  it('an approval-priority window owns input even when opened below a newer ordinary window', () => {
    const layers = [{ id: 'approval', priority: WINDOW_PRIORITY.approval, sequence: 1 }, { id: 'monitor', priority: WINDOW_PRIORITY.window, sequence: 2 }];
    expect(topWindowLayer(layers)?.id).toBe('approval');
    expect(topWindowLayer([layers[1]!])?.id).toBe('monitor');
    expect(topWindowLayer([])).toBeNull();
  });
});

describe('terminal window frame', () => {
  const body: WindowLine[] = Array.from({ length: 30 }, (_, index) => ({ spans: [span(`row ${index + 1}`)] }));

  it('caps and scrolls the body and only accepts the end of a review after the host draws it', async () => {
    // 24 rows: 8 reserved for the rest of the live area, 4 frame rows → 12 body rows, one of them the position line.
    const view = mount(createElement(Window, { title: [span('SCROLL')], hints: 'HINTS', position: 'POS {from}-{to}/{total}', body }), 60, 24);
    await settle(60);
    expect(view.frame()).toContain('POS 1-11/30');
    expect(view.frame()).toContain('row 11');
    expect(view.frame()).not.toContain('row 12');
    await view.press(DOWN);
    expect(view.frame()).toContain('POS 2-12/30');
    await view.press(PAGE_DOWN);
    expect(view.frame()).toContain('POS 12-22/30');
    await view.press(END);
    expect(view.frame()).toContain('POS 20-30/30');
    expect(view.frame()).toContain('row 30');
    await view.press(DOWN);
    expect(view.frame()).toContain('POS 20-30/30');
    await view.press(HOME);
    expect(view.frame()).toContain('POS 1-11/30');
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(24 - 8);
    // Hold the host's frame notification across separate input reads, independent of Ink's frame rate.
    const drawing = createWindowDrawing(), answers: boolean[] = [], exits: string[] = [], question = {};
    const card = mount(createElement(WindowDrawingContext.Provider, { value: drawing },
      createElement(DecisionArmContext.Provider, { value: 0 }, createElement(Window, {
        title: [span('Review')], body: body.slice(0, 14), hints: 'YES', position: '{to}', decision: true,
        consent: { subject: question, resize: 'Enlarge terminal' },
        onInput: (input, key, meta) => {
          if (input === 'n' || key.escape) { exits.push(key.escape ? 'escape' : input); return true; }
          if (input !== 'y' && !key.return && input !== '1') return false;
          answers.push(meta?.atEnd === true); return true;
        },
      }))), 80, 24);
    await settle(); drawing.finish(true);
    await card.press(PAGE_DOWN);
    for (const key of ['y', '\r', '1']) await card.press(key);
    expect(answers).toEqual([]);
    // The frame lands after Ink has dispatched the key but before the window flushes that read.
    card.stdin.once('readable', () => drawing.finish(true));
    await card.press('y'); expect(answers).toEqual([]);
    await card.press('y'); expect(answers).toEqual([true]);
    Object.assign(card.stdout, { columns: 100 }); card.stdout.emit('resize');
    await card.press('y'); expect(answers).toEqual([true]);
    drawing.finish(true); await card.press('y'); expect(answers).toEqual([true, true]);
    drawing.finish(false); await card.press('y'); expect(answers).toEqual([true, true]);
    Object.assign(card.stdout, { columns: 20, rows: 10 }); card.stdout.emit('resize');
    await settle(); drawing.finish(true); expect(card.frame()).toContain('Enlarge terminal');
    await card.press('y'); expect(answers).toEqual([true, true]);
    await card.press('n'); await card.press(ESC); expect(exits).toEqual(['n', 'escape']);
  });

  it('an approval counts only once the drawn decision has stayed on screen, also after a resize', async () => {
    const drawing = createWindowDrawing(), answers: boolean[] = [], question = {}, clock = vi.spyOn(performance, 'now');
    try {
      let now = 1000; clock.mockImplementation(() => now);
      const card = mount(createElement(WindowDrawingContext.Provider, { value: drawing }, createElement(Window, {
        title: [span('Review')], body: body.slice(0, 14), hints: 'YES', position: '{to}', decision: true, consent: { subject: question, resize: 'Enlarge terminal' },
        onInput: (input, _key, meta) => { if (input !== 'y') return false; answers.push(meta?.atEnd === true); return true; },
      })), 80, 24);
      await settle(DECISION_ARM_DEFAULT + 60); drawing.finish(true);
      await card.press(PAGE_DOWN); drawing.finish(true);
      now += 149; await card.press('y'); expect(answers).toEqual([]);
      now += 1; await card.press('y'); expect(answers).toEqual([true]);
      Object.assign(card.stdout, { rows: 40 }); card.stdout.emit('resize');
      await settle(); drawing.finish(true);
      now += DECISION_CARRIED_MS; Object.assign(card.stdout, { rows: 41 }); card.stdout.emit('resize'); await settle(); drawing.finish(true); // past the accepted y
      now += 149; await card.press('y'); expect(answers).toEqual([true]);
      now += 1; await card.press('y'); expect(answers).toEqual([true, true]);
    } finally { clock.mockRestore(); }
  });

  it('a window that takes answers is drawn alone: another window beside it, which would clip its rows, is not drawn meanwhile', async () => {
    const pair = (open: boolean) => createElement(Fragment, null,
      open ? createElement(Window, { title: [span('CARD')], hints: 'H', position: '', priority: WINDOW_PRIORITY.approval, onInput: () => true }) : null,
      createElement(Window, { title: [span('WATCH')], hints: 'H', position: '', interactive: false, body: body.slice(0, 2) }));
    const alone = mount(pair(true)); await settle(DECISION_ARM_DEFAULT + 60);
    expect(alone.frame()).toContain('CARD'); expect(alone.frame()).not.toContain('WATCH');
    const after = mount(pair(false)); await settle(60); expect(after.frame()).toContain('WATCH');
  });

  it('keeps new keyboard owners and consent exceptions visible for review', () => {
    const root = 'src/surfaces/core';
    const exceptions: string[] = [];
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/u.test(file)) continue;
      const source = readFileSync(join(root, file), 'utf8');
      // Bare Window inputs are protected. Audit bypasses and independent Ink input handlers, including new ones in existing files.
      const sites = source.match(/\buseInput\s*\(|\b(?:burstText|navigationOnly)\b|\b(?:decision|navigationIds)\s*=\s*\{|\bnonCommit\s*(?:=|:|\()|<Window\b[^>]*?\sreadOnly\b|createElement\(Window,/gu);
      if (sites) exceptions.push(`${file.replaceAll('\\', '/').replace('/internal/', '/')}: ${sites.length}`);
    }
    expect(exceptions.sort()).toEqual([
      'approval-presentation-ink/card.tsx: 2', 'cli-beuser/command.ts: 3', 'cli-human/card-view.tsx: 4', 'cli-human/card.ts: 1', 'monitor/app.tsx: 1', 'monitor/command.ts: 1', 'project-instructions/setup-window.tsx: 3', 'setup/controller.ts: 1', 'terminal-admin/spend-recovery.ts: 5',
      'terminal-approval/approval-decision-view.tsx: 1', 'terminal-beuser/panel.tsx: 2',
      'terminal-composer/composer.tsx: 1', 'terminal-delivery/order-card.tsx: 1', 'terminal-delivery/window.tsx: 2', 'terminal-kit-ink/card-text.ts: 3', 'terminal-onboarding/handoff.ts: 1', 'terminal-onboarding/question.tsx: 1',
      'terminal-panels/config-records.tsx: 1', 'terminal-panels/config-stepper.tsx: 1', 'terminal-panels/entry.tsx: 2', 'terminal-panels/lines.tsx: 2', 'terminal-panels/picker-window.tsx: 5', 'terminal-panels/policy-panel.tsx: 3',
      'terminal-picker/arrow-picker.tsx: 1', 'terminal-picker/list-picker.tsx: 1',
      'terminal-provider/model-panel.tsx: 1', 'terminal-provider/provider-panel.tsx: 1', 'terminal-provider/subscription-window.tsx: 1', 'terminal-session/workline-windows.tsx: 2',
      'terminal-window/fullscreen-workline.tsx: 2', 'terminal-window/info-model.ts: 1', 'terminal-window/info-window.tsx: 4', 'terminal-window/question.tsx: 1', 'terminal-window/window-stack.tsx: 2',
      'terminal-window/window.tsx: 17', 'terminal-work/active-work.tsx: 2', 'terminal-work/live-windows.tsx: 2', 'terminal-work/run-control.tsx: 1',
      'terminal/workline-mode.ts: 1', 'terminal/workline.tsx: 2',
    ]);
  });

  it('a yes before the end shows the rest and answers nothing; a separate later yes answers, a held key does not, and no answers at once', async () => {
    const labels = { arming: 'ARMING', ignored: 'IGNORED', typedText: 'TEXT', unchosen: 'UNCHOSEN', locked: 'LOCKED', revealed: 'REST-SHOWN', more: 'MORE-FOLLOWS', quick: 'TOO-QUICK' };
    const options = [{ id: 'yes', role: 'yes' as const, label: 'Yes' }, { id: 'always', key: 'a', label: 'Always' }, { id: 'no', role: 'no' as const, label: 'No' }];
    for (const listed of [true, false]) for (const key of ['y', '\r']) {
      const answers: string[] = [], state = { at: 0, ticked: [] };
      const card = () => mount(createElement(DecisionArmLabelsContext.Provider, { value: labels }, createElement(Window, { title: [span('Review')], position: 'POS {to}/{total}', hints: 'HINTS', decision: true,
        body: body.slice(0, 14), ...(listed ? { ...questionGuard(options, state), footerRows: 3, footer: () => createElement(QuestionRows, { kind: 'single', options, state, focused: true }) } : {}),
        onInput: (input, pressed) => { if (pressed.pageUp) return false; answers.push(pressed.return ? 'enter' : input); return true; }, onClose: () => { answers.push('closed'); } })), 80, 24);
      const view = card();
      await settle(DECISION_ARM_DEFAULT + 180);
      expect(view.frame()).toContain('POS'); expect(view.frame()).not.toContain('row 14');
      if (listed) { expect(view.frame()).toContain('1. Yes (y) · LOCKED'); expect(view.frame()).toContain('2. Always (a) · LOCKED'); expect(view.frame()).not.toContain('No (n) · LOCKED'); }
      else expect(view.frame()).toMatch(/POS \d+\/14 · LOCKED/u);
      await view.press(key);
      expect(answers).toEqual([]); expect(view.frame()).toContain('row 14'); expect(view.frame()).toContain('REST-SHOWN'); expect(view.frame()).not.toContain('LOCKED');
      await settle(500); await view.press(key); await settle(60); await view.press(key); await settle(200); await view.press(key); // a held key keeps repeating
      expect(answers).toEqual([]); expect(view.frame()).toContain('TOO-QUICK');
      await settle(DECISION_REPEAT_MS); await view.press(key); await settle(250);
      expect(answers).toEqual([key === 'y' ? 'y' : 'enter']);
      const long = mount(createElement(DecisionArmLabelsContext.Provider, { value: labels }, createElement(Window, { title: [span('Review')], position: 'POS {to}/{total}', hints: 'HINTS', decision: true, body, onInput: input => { answers.push(input); return true; } })), 80, 24);
      await settle(DECISION_ARM_DEFAULT + 60); await long.press(key); // several pages: a whole page each time, and its first line follows the last one shown (row 11)
      expect(long.frame()).toContain('MORE-FOLLOWS'); expect(long.frame()).toMatch(/Review[^a-z]+row 12 /u); expect(long.frame()).not.toContain('row 30'); expect(answers).toHaveLength(1);
      const refusal = card(); await settle(DECISION_ARM_DEFAULT + 60);
      await refusal.press('n'); await refusal.press(ESC);
      expect(answers).toHaveLength(3); expect(answers[1]).toBe('n');
    }
  });

  it('distinguishes refusals from actions with an n shortcut, including numeric and highlighted choices', async () => {
    const options = [{ id: 'not-lost', key: 'n', label: 'Record recovery' }, { id: 'cancel', role: 'no' as const, label: 'Cancel' }];
    const answers: string[] = [];
    const view = mount(createElement(Window, { title: [span('Review')], position: '{to}', hints: 'Decide', body,
      ...questionGuard(options, { at: 1, ticked: [] }), onInput: (input, key) => { answers.push(key.return ? 'enter' : input); return true; } }), 80, 24);
    await settle(DECISION_ARM_DEFAULT + 80);
    for (const input of ['n', '1', '2', '\r']) await view.press(input);
    expect(answers).toEqual(['2', 'enter']);
  });

  it('guards an unannotated input owner and invalidates the same-sized replacement, not a status refresh', async () => {
    const answers: string[] = [];
    let update!: (next: string) => void;
    function Card() {
      const [value, set] = useState('A0');
      update = set;
      return createElement(Window, { title: [span('Review')], status: [span(value.slice(1))], position: '{to}', hints: 'Decide',
        body: [{ spans: [span(value.slice(1))], countdownUntil: 1000 }, ...body.slice(0, 12), { spans: [span(value.slice(0, 1))] }],
        onInput: (input, key) => {
          if (key.pageDown) return false;
          answers.push(key.return ? 'enter' : input); return true;
        } });
    }
    const view = mount(createElement(Card), 80, 24);
    await settle(DECISION_ARM_DEFAULT + 70);
    for (const input of ['s', 'a', '1', 'n']) await view.press(input); // a yes key here shows the rest (its own test)
    expect(answers).toEqual(['n']);
    await view.press(PAGE_DOWN); await view.press('y');
    expect(answers).toEqual(['n']);
    await settle(180); update('A1'); await settle(); await view.press('s');
    update('B1'); await settle(); await view.press('a');
    expect(answers).toEqual(['n', 's']);
    await settle(180); await view.press('a');
    expect(answers).toEqual(['n', 's', 'a']);
  });

  it('a 40-column terminal: every frame row fits, labels move to their own row, long values wrap', async () => {
    const lines: WindowLine[] = [{ label: [span('Command:')], spans: [span('npm test -- --run tests/contracts/surfaces/terminal-window.test.ts --reporter=verbose')] },
      { label: [span('Where:')], spans: [span('/home/user/projects/deckent-next')] }];
    const view = mount(createElement(Window, { title: [span('Approval needed · shell command with a long title')], status: [span('4:32')], hints: 'y once · n deny · Tab reason', position: '{from}-{to}/{total}', body: lines }), 40, 30);
    await settle(60);
    const rows = view.frame().split('\n').filter(row => row.length);
    for (const row of rows) expect(cells(row)).toBeLessThanOrEqual(40);
    expect(view.frame()).toContain('Command:');
    expect(view.frame()).toContain('4:32');
    expect(view.frame()).toContain('window.test.ts --reporter=verbose');
  });

  it('ASCII glyphs draw a classic frame', async () => {
    const view = mount(createElement(Window, { title: [span('ASCII')], hints: 'H', position: '', body: [{ spans: [span('x')] }] }), 40, 20, true);
    await settle(60);
    expect(view.frame()).toMatch(/^\+-+\+/mu);
    expect(view.frame()).not.toMatch(/[╭╮╰╯│]/u);
  });
});

describe('window layout and scroll model', () => {
  it('a wrapped row never passes the cell limit and never loses a character, whatever the width and the text', () => {
    const wrap = (text: string, width: number) => layoutWindowLines([{ spans: [span(text)], exact: true }], width).map(row => plainText(row));
    const wide = ` ${'a'.repeat(75)}界b`;
    expect(wrap(wide, 76).map(row => cells(row)).every(size => size <= 76)).toBe(true); expect(wrap(wide, 76).join('')).toBe(wide);
    let seed = 377; const next = (below: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return (seed >>> 8) % below; };
    const parts = [' ', ' ', '  ', 'a', 'kart', 'ş', '界', '한글', '👩‍💻', 'e\u0301', '-', 'x'.repeat(9)];
    for (let run = 0; run < 3000; run++) {
      const width = 2 + next(40), text = Array.from({ length: 1 + next(30) }, () => parts[next(parts.length)]!).join(''), rows = wrap(text, width);
      expect(rows.join(''), `${run}: ${JSON.stringify(text)} @${width}`).toBe(text);
      for (const row of rows) expect(cells(row), `${run}: ${JSON.stringify(row)} @${width}`).toBeLessThanOrEqual(width);
    }
  });

  it('labelled rows share one value column on a wide terminal', () => {
    const rows = layoutWindowLines([{ label: [span('What:')], spans: [span('run a shell command')] }, { label: [span('Expires:')], spans: [span('4:32')] }], 80)
      .map(row => row.map(part => part.text).join(''));
    expect(rows).toEqual(['What:    run a shell command', 'Expires: 4:32']);
  });
  it('scroll never leaves the content', () => {
    expect(scrollBy(0, 'up', 30, 10)).toBe(0);
    expect(scrollBy(0, 'end', 30, 10)).toBe(20);
    expect(scrollBy(19, 'pageDown', 30, 10)).toBe(20);
    expect(scrollBy(0, 'down', 5, 10)).toBe(0);
  });
});


it('card copy follows visible option labels across question/list/arrow/custom footers, projects secrets, excludes entries and keeps the byte cap', async () => {
  const copies: string[] = [], known = 'option-canary-7db54', token = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const writer = { write: (text: string) => { copies.push(text); return { ok: true as const, bytes: Buffer.byteLength(text) }; }, maxBytes: 65_536,
    labels: { hint: 'COPY', sent: 'SENT {count}', tooLarge: 'BIG {bytes}/{max}', unavailable: 'UNAVAILABLE' } };
  function Card() {
    const [mode, setMode] = useState(0);
    return createElement(Window, { decision: false, title: [span('CARD')], body: [{ spans: [span('BODY')] }], hints: 'HINTS', position: '',
      copyOptions: mode === 3 ? ['Custom visible choice'] : [],
      onInput: (_input, key) => { if (key.ctrl && _input === 'n') { setMode(value => value + 1); return true; } return false; },
      footer: () => createElement(Box, { flexDirection: 'column' }, createElement(Text, null, 'ENTRY-MUST-NOT-COPY ••••'),
        mode === 0 ? createElement(QuestionRows, { kind: 'single', options: [{ id: 'authority-id-not-a-label', label: `Question ${known} ${token}` }], state: { at: 0, ticked: [] }, focused: true })
          : mode === 1 ? createElement(ListPicker, { embedded: true, maxRows: 3, tree: { title: 'List', items: Array.from({ length: 8 }, (_, i) => ({ id: `id-${i}`, label: `List ${i}` })) }, labels: pickerLabels('en'), onResult: () => {} })
            : mode === 2 ? createElement(ArrowPicker, { rows: ['Arrow A', 'Arrow B'], filter: { prompt: text => `FILTER ${text}`, none: 'NONE' }, onSelect: () => {}, onCancel: () => {} })
              : createElement(Text, null, 'Custom visible choice')) });
  }
  const view = mount(createElement(HumanTextContext.Provider, { value: snapshotKnownSecrets([{ name: 'OPTION', value: known }]) },
    createElement(CardCopyContext.Provider, { value: writer }, createElement(Card))));
  await settle(60); await view.press('\u0019');
  expect(copies[0]).toContain('Question ‹secret:OPTION› [REDACTED]');
  expect(copies[0]).not.toContain(known); expect(copies[0]).not.toContain(token); expect(copies[0]).not.toContain('authority-id');
  await view.press('\u000e'); await view.press('\u0019');
  expect(copies[1]).toBe('CARD\nBODY\nList 0\nList 1\nList 2');
  await view.press('\u001b[F'); await view.press('\u0019');
  expect(copies[2]).toContain('List 7'); expect(copies[2]).not.toContain('List 0');
  await view.press('\u000e'); await view.press('B'); await view.press('\u0019');
  expect(copies[3]).toBe('CARD\nBODY\nArrow B');
  await view.press('\u000e'); await view.press('\u0019');
  expect(copies[4]).toBe('CARD\nBODY\nCustom visible choice');
  expect(copies.join('')).not.toMatch(/ENTRY-MUST-NOT-COPY|••••|id-\d/u);
  expect(view.frame()).toContain(`SENT ${[...copies[4]!].length}`);
  expect(clipboardRequest(cardCopyText([span('T')], [], ['€€€€']), {}, 10)).toEqual({ ok: false, reason: 'too-large', bytes: 14 });
});

it('retires the old session while a sensitive answer is pending, including its status and any later result', async () => {
  const late = Promise.withResolvers<void>(), say = vi.fn(), ask = vi.fn(async () => 'yes');
  const read = vi.fn(async () => ({ view: { digest: 'a'.repeat(64), target: 'test', expiresAt: Date.now() + 60_000, items: [] },
    answer: async () => { await late.promise; return { changed: true, delivered: ['old'], stopped: [], queued: [], unknown: [] }; } }));
  let open!: () => Promise<void>, switchSession!: () => void;
  function Session() {
    const [id, select] = useState('first');
    const card = useOrderCard({ read, session: () => id, scopeId: 's', locale: 'tr', known: undefined, timeoutMs: 60_000,
      ready: () => true, slot: { ask, close: vi.fn() }, say, position: '' });
    open = () => card.open(new AbortController().signal);
    switchSession = () => select('second');
    return createElement(Text, null, id, card.progress);
  }
  const view = mount(createElement(Session));
  await settle(); const turn = open(); await settle(80);
  expect(view.frame()).toContain('Yanıt kontrol ediliyor');
  switchSession(); await settle(80);
  expect(view.frame().trim()).toBe('second');
  late.resolve(); await turn;
  expect(say).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledOnce();
  expect(ask).toHaveBeenCalledOnce();
});

it('binds pending letters to the shown question, session and lifetime', async () => {
  const answer = vi.fn();
  let change!: (revision: number) => void;
  const subjects = [{}, {}, {}, {}];
  function Session() {
    const [revision, update] = useState(0);
    change = update;
    return createElement(WindowStackProvider, { messages: true }, revision === 3 ? null : createElement(Window, {
      key: revision < 2 ? 'session-A' : 'session-B', consent: { subject: subjects[revision]!, resize: 'resize' },
      letterKeys: 'yn', title: [span('Same title')], hints: 'Choose', position: '', onInput: answer,
    }));
  }
  const view = mount(createElement(CardLetterDelay.Provider, { value: 160 },
    createElement(DecisionArmContext.Provider, { value: 0 }, createElement(Session))));
  for (const revision of [1, 2, 3]) {
    await settle(80);
    await view.press(revision === 2 ? 'n' : 'y');
    expect(view.frame()).not.toContain('Choose');
    change(revision); await settle(200);
    expect(answer).not.toHaveBeenCalled();
  }
});

it('never hands typing above a masked entry to an unmasked composer', async () => {
  const plain: string[] = [], answer = vi.fn();
  function Input() {
    const owner = useFocusOwner();
    usePaste(text => { if (owner.composing) plain.push(text); });
    useInput(text => { if (owner.composing) plain.push(text); });
    return null;
  }
  let close!: () => void;
  function Overlay() {
    const [open, show] = useState(true);
    close = () => show(false);
    return open ? createElement(Window, { priority: WINDOW_PRIORITY.approval, letterKeys: 'yn', title: [span('Allow?')], hints: 'Choose', position: '', onInput: answer }) : null;
  }
  const view = mount(createElement(CardLetterDelay.Provider, { value: 1000 }, createElement(DecisionArmContext.Provider, { value: 0 },
    createElement(WindowStackProvider, { messages: true, composerDefault: true },
      createElement(EntryWindow, { masked: true, title: 'Key', hints: 'Enter', position: '', onSubmit: async () => null, onCancel: vi.fn() }),
      createElement(Overlay), createElement(Input)))));
  await settle(80);
  expect(view.frame()).toContain('Allow?');
  for (const key of 'yfixture') await view.press(key);
  close(); await settle(80);
  await view.press('tail');
  expect(view.frame()).toContain('Key'); expect(view.frame()).not.toContain('tail');
  expect(plain).toEqual([]); expect(answer).not.toHaveBeenCalled();
});

it('offers y/n only while both apply and forgets expired keys without losing a quick sentence', async () => {
  const messages: string[] = [], keys: string[] = [];
  const labels = { arming: 'Wait', ignored: 'Ignored', typedText: 'Text', unchosen: 'None', cardInput: 'Type or y/n' };
  let expire!: () => void;
  function Card() {
    const [live, setLive] = useState(true);
    expire = () => setLive(false);
    usePaste(text => { messages.push(text); });
    return createElement(Fragment, null, createElement(Window, {
      letterKeys: 'ynpr', title: [span('Ticket')], hints: 'Keys', position: '', answers: live ? text => text === 'y' : null,
      nonCommit: text => text === 'r' || text === 'p', onInput: text => { keys.push(text); return true; },
    }), createElement(WindowFocusHint, { fallback: 'Input' }));
  }
  const view = mount(createElement(CardLetterDelay.Provider, { value: 120 },
    createElement(DecisionArmContext.Provider, { value: 0 }, createElement(DecisionArmLabelsContext.Provider, { value: labels },
      createElement(WindowStackProvider, { messages: true }, createElement(Card))))));
  await settle(80); expect(view.frame()).toContain(labels.cardInput);
  expire(); await settle(50); expect(view.frame()).not.toContain(labels.cardInput);
  for (const key of 'ynpr') { await view.press(key); await settle(150); }
  expect(messages).toEqual([]); expect(keys).toEqual(['p', 'r']);
  await view.press('y'); await view.press('arın');
  expect(messages).toEqual(['yarın']);
});
