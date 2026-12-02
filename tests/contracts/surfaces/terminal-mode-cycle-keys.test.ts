import { PassThrough, Writable } from 'node:stream';
import { createElement, useState } from 'react';
import { Box, render } from 'ink';
import { afterEach, describe, expect, it } from 'vitest';
import { PermissionModeKeys } from '#surfaces/core/terminal/index.js';
import { resolveWorklinePalette, WorklinePaletteProvider } from '#surfaces/core/terminal-kit-ink/index.js';
import { span } from '#surfaces/core/terminal-render/index.js';
import { Window, WindowStackProvider } from '#surfaces/core/terminal-window/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { worklineLabels } from '#surfaces/core/terminal-labels/index.js';

// T2 T-MODE-CYCLE on the real interactive workline (in-memory TTY): Shift+Tab and Alt+M step the mode through the port only while the composer
// owns the keyboard and no turn runs; a running turn keeps its mode (as a queued `/mode` does), so the status row never disagrees with it.
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const view of mounted.splice(0)) view.unmount(); });

const view = { schemaVersion: 1 as const, scopeId: 'scope', supported: true, mode: 'standart' as const, askEdits: false, revision: 'r0', eligible: true, fullAccess: true, fullAuto: true };
type Mode = 'standart' | 'full-auto' | 'full-access';
function port() {
  const calls: unknown[] = [];
  let current: typeof view = view;
  return { calls, port: { async inspect() { return current; },
    async set(mode: Mode, expectedRevision: string, askEdits?: boolean) {
      calls.push([mode, expectedRevision, askEdits]);
      const previous = current.mode;
      current = { ...current, mode, askEdits: askEdits ?? current.askEdits, revision: `r${calls.length}` };
      return { ...current, previous, changed: true };
    } } };
}

describe('Shift+Tab / Alt+M ownership (T2 T-MODE-CYCLE)', () => {
  it('steps the mode when idle; Alt+M does the same', async () => {
    const { calls, port: permissionMode } = port();
    const mountedView = mountWorkline({ permissionMode });
    mounted.push(mountedView.instance);
    await settle(40);
    mountedView.stdin.write('\u001b[Z');
    await until(() => calls.length === 1, 'first step');
    mountedView.stdin.write('\u001bm');
    await until(() => calls.length === 2, 'Alt+M step');
    expect(calls).toEqual([['standart', 'r0', true], ['full-auto', 'r1', false]]);
  });

  it('reads the mode once while idle: a re-render never re-reads it (FIX8a R28, a render ↔ service-read loop)', async () => {
    const { port: permissionMode } = port();
    let reads = 0, ready!: () => void;
    // Until the start answers and the mode is read the row says it is starting, so the first ready row already carries the mode.
    const readyRows: string[] = [], rows = (frame: string) => frame.split('\n').filter(row => row.includes('READY'));
    const mountedView = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, statusStarting: 'STARTING' }, opening: { ready: new Promise<void>(resolve => { ready = resolve; }), wait: 'OPENING-WAIT', notices: async () => [] },
      permissionMode: { ...permissionMode, inspect: () => { reads += 1; return permissionMode.inspect(); } } }, 200, { onFrame: frame => { readyRows.push(...rows(frame)); } });
    mounted.push(mountedView.instance);
    await until(() => mountedView.stdout.frame.includes('STARTING'), 'starting row');
    expect(reads).toBe(0); expect(readyRows).toEqual([]);
    ready(); await until(() => readyRows.length > 0, 'ready row');
    expect(readyRows.every(row => row.includes('standart'))).toBe(true);
    mountedView.stdin.write('abc');
    await settle(120);
    expect(reads).toBe(1);
    // A first mode read the service refuses is said on the same row (never an unread mode, never stuck on "starting"); /mode reads it again.
    let refuse = true; const unread = worklineLabels('en', '').mode!.unread!, failedRows: string[] = [];
    const refused = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, statusStarting: 'STARTING', mode: worklineLabels('en', '').mode },
      permissionMode: { ...permissionMode, inspect: async () => { if (refuse) throw new Error('MODE-READ-REFUSED'); return permissionMode.inspect(); } } },
      200, { onFrame: frame => { failedRows.push(...rows(frame)); } });
    mounted.push(refused.instance);
    await until(() => failedRows.length > 0 && failedRows.at(-1)!.includes(unread), 'ready row naming the unread mode');
    expect(failedRows.every(row => row.includes(unread) && !row.includes('standard'))).toBe(true);
    // A usage error reads nothing: the refused state stays.
    refused.stdin.write('/mode bogus\r'); await until(() => refused.stdout.text.includes(worklineLabels('en', '').mode!.usage.slice(0, 40)), 'usage answer');
    await settle(40); expect(failedRows.at(-1)).toContain(unread);
    refuse = false; refused.stdin.write('/mode\r');
    await until(() => (failedRows.at(-1) ?? '').includes('standard'), 'mode read again');
    expect(failedRows.at(-1)).not.toContain(unread);
  });

  it('does nothing while a turn runs; the mode changes only after the turn', async () => {
    const { calls, port: permissionMode } = port();
    let release!: (value: string) => void;
    const mountedView = mountWorkline({ permissionMode, completeTurn: () => new Promise<string>(resolve => { release = resolve; }) });
    mounted.push(mountedView.instance);
    await settle(40);
    mountedView.stdin.write('hello\r');
    await until(() => mountedView.stdout.text.includes('BUSY'), 'turn running');
    mountedView.stdin.write('\u001b[Z');
    await settle(60);
    expect(calls).toEqual([]);
    release('done');
    await until(() => mountedView.stdout.text.includes('READY'), 'turn finished');
    await settle(30);
    mountedView.stdin.write('\u001b[Z');
    await until(() => calls.length === 1, 'step after the turn');
  });
});

// T2 integration (TS-WINDOW x T-MODE-CYCLE): the window stack owns Shift+Tab while any window is open, not only a card or picker.
class Sink extends Writable {
  readonly isTTY = true; readonly columns = 80; readonly rows = 30;
  override _write(_chunk: Buffer, _encoding: string, done: () => void) { done(); }
}
function PlainWindow({ cycled }: { readonly cycled: string[] }) {
  const [open, setOpen] = useState(true);
  return createElement(Box, { flexDirection: 'column' },
    createElement(PermissionModeKeys, { active: true, onCycle: () => { cycled.push(open ? 'cycled-with-window' : 'cycled'); } }),
    open ? createElement(Window, { title: [span('PLAIN')], hints: 'HINTS', position: '{from}-{to}/{total}', body: [{ spans: [span('body')] }],
      onClose: () => setOpen(false) }) : null);
}

describe('Shift+Tab and the window stack (T2 integration)', () => {
  it('an open plain window (neither card nor picker) owns Shift+Tab and Alt+M; after Esc closes it the mode steps', async () => {
    const cycled: string[] = [];
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const instance = render(createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette('none'),
      children: createElement(WindowStackProvider, null, createElement(PlainWindow, { cycled })) }),
    { stdout: new Sink() as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false });
    mounted.push(instance);
    await settle(40);
    stdin.write('\u001b[Z'); await settle(40);
    stdin.write('\u001bm'); await settle(40);
    expect(cycled).toEqual([]);
    stdin.write('\u001b'); await settle(80);
    stdin.write('\u001b[Z');
    await until(() => cycled.length === 1, 'step after the window closed');
    expect(cycled).toEqual(['cycled']);
  });

  it('on the real workline, the /service-restart confirm window owns Shift+Tab; after n the mode steps', async () => {
    const { calls, port: permissionMode } = port();
    const mountedView = mountWorkline({ permissionMode, restartService: async () => 'RESTARTED' });
    mounted.push(mountedView.instance);
    await settle(40);
    mountedView.stdin.write('/service-restart\r');
    await until(() => mountedView.stdout.frame.includes('Restart the runtime service?'), 'confirm window open');
    mountedView.stdin.write('\u001b[Z');
    await settle(60);
    expect(calls).toEqual([]);
    mountedView.stdin.write('n');
    await until(() => !mountedView.stdout.frame.includes('Restart the runtime service?'), 'confirm window closed');
    await settle(30);
    mountedView.stdin.write('\u001b[Z');
    await until(() => calls.length === 1, 'step after the window');
  });
});
