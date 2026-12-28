import { writeFile } from 'node:fs/promises';
import { PassThrough, Writable } from 'node:stream';
import { createElement, type ReactElement } from 'react';
import { render } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveWorklinePalette, WorklinePaletteProvider } from '#surfaces/core/terminal-kit-ink/index.js';
import { cells, resolveRenderGlyphs, RenderGlyphsContext } from '#surfaces/core/terminal-render-ink/index.js';
import { WindowStackProvider } from '#surfaces/core/terminal-window/index.js';
import { ConfigPanel, ConfigRecordWindow, type ConfigPanelPort } from '#surfaces/core/terminal-panels/index.js';
import { DECISION_TIMING } from '#surfaces/core/terminal-kit/index.js';
import { SettingsPanel } from '#surfaces/core/terminal-provider/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import type { ConfigRecordPort } from '#surfaces/core/config/index.js';
class Screen extends Writable {
  frame = ''; writes = 0; readonly isTTY = true;
  constructor(readonly columns: number, readonly rows: number) { super(); }
  // The confirmation step is a decision window: it turns bracketed paste on and off around its frames; that mode switch is not a frame.
  override _write(chunk: Buffer, _encoding: string, done: () => void) { const text = chunk.toString(); if (!/^(?:\u001b\[\?2004[hl])+$/u.test(text)) { this.frame = text; this.writes++; } done(); } // eslint-disable-line no-control-regex
}
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });
const pause = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));
function mount(node: ReactElement, width = 100) {
  const stdout = new Screen(width, 40), stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const tree = createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette('none'), children: createElement(RenderGlyphsContext.Provider, { value: resolveRenderGlyphs(true) }, createElement(WindowStackProvider, null, node)) });
  mounted.push(render(tree, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false }));
  // One key per drawn frame: a slow runner otherwise hands the next key to handlers that have not seen the previous key's state yet.
  // A key that draws nothing (typing at a preview) waits at most 300 ms.
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      const drawn = stdout.writes, until = Date.now() + 300; stdin.write(key);
      while (stdout.writes === drawn && Date.now() < until) await pause(5);
      await pause();
    }
  };
  return { frame: () => stdout.frame, press };
}
const ENTER = '\r', DOWN = '\u001B[B', ESC = '\u001B';
function port(key: string, calls: string[]): ConfigRecordPort {
  const field = key === 'provider_spending.budgets' ? { id: 'usd', label: 'Budget (USD)', choices: [{ id: '25', label: '25 USD', value: 25 }], stepper: { min: 1, max: 1000, step: 1, current: 5, unit: 'count' as const } }
    : key === 'inspection.workers.sources' ? { id: 'scopeId', label: 'Scope', choices: [{ id: 'scope', label: 'My company', value: 'scope' }] }
    : { id: 'branch', label: 'Git branch', choices: [{ id: 'main', label: 'Main', value: 'refs/heads/main' }] };
  return { open: async () => ({ key, layer: 'project', digest: null, members: [{ id: '0', label: 'Existing member', detail: 'Current settings' }] }),
    draft: async (_member, values) => ({ fields: [field], values: values ?? {} }), preview: async (_member, value) => { calls.push('preview'); return { token: 'token', before: '["old"]', after: JSON.stringify(value) }; },
    browse: async () => [{ path: '/tmp/import.json', label: 'import.json', kind: 'file' }], importFile: async () => { calls.push('import'); return { token: 'token', before: '[]', after: '["selected catalog"]' }; },
    commit: async () => { calls.push('commit'); return { status: 'applied', approvalId: null, lines: ['saved'] }; } };
}
describe('record window Ink render and keyboard boundary', () => {
  for (const key of ['provider_spending.budgets', 'inspection.workers.sources', 'execution.adoption.targets', 'execution.workTargets.targets', 'layout.resources']) {
    it(`${key}: selection opens a before/after preview; typing creates no value or write and its Enter commits nothing; the next Enter commits once`, async () => {
      const calls: string[] = [], outcomes: unknown[] = [], errors: unknown[] = [];
      const view = mount(createElement(ConfigRecordWindow, { port: port(key, calls), keyPath: key, title: 'Selected records', layer: 'project', labels: terminalPanelLabels('en'), onResult: outcome => { outcomes.push(outcome); }, onError: error => { errors.push(error); }, onClose: () => undefined }), 40);
      await pause(); expect(view.frame()).toContain('Add a member'); for (const line of view.frame().split('\n')) expect(cells(line)).toBeLessThanOrEqual(40);
      // The port answers asynchronously: a positive step waits (bounded) for its answer; a slow runner can need more than one pause.
      await view.press(ENTER); await vi.waitFor(() => expect(view.frame()).toContain('Select a value')); expect(view.frame()).not.toContain('New value');
      await view.press(ENTER, 'nonsense'); expect(calls).toEqual([]); await view.press(ESC, ENTER); // clear filter, choose current item
      await view.press(DOWN, ENTER); await vi.waitFor(() => expect(calls).toEqual(['preview']));
      await vi.waitFor(() => { expect(view.frame()).toContain('Before'); expect(view.frame()).toContain('After'); expect(view.frame()).toContain('Enter confirms'); });
      if (process.env['W2_RENDER_DIR']) await writeFile(`${process.env['W2_RENDER_DIR']}/${key}.txt`, view.frame());
      await view.press('123'); expect(calls).toEqual(['preview']); await view.press(ENTER); expect(calls).toEqual(['preview']); expect(view.frame()).toContain('Enter confirms');
      await view.press(ENTER); await vi.waitFor(() => expect(calls).toEqual(['preview', 'commit']));
      await vi.waitFor(() => expect(outcomes).toHaveLength(1)); expect(calls).toEqual(['preview', 'commit']); expect(errors).toEqual([]);
    });
  }
  it('TERM-PANEL: the record window draws its title once and one key-hint row, and keeps one height from the members to the form and a choice', async () => {
    const view = mount(createElement(ConfigRecordWindow, { port: port('inspection.workers.sources', []), keyPath: 'inspection.workers.sources', title: 'Selected records', layer: 'project',
      labels: terminalPanelLabels('en'), onResult: () => undefined, onError: () => undefined, onClose: () => undefined }));
    // ASCII frame: the window is the box between the first two `+---` rows.
    const shape = () => { const lines = view.frame().split('\n'), top = lines.findIndex(line => line.startsWith('+-')), bottom = lines.findIndex((line, index) => index > top && line.startsWith('+-'));
      const inside = lines.slice(top + 1, bottom);
      return { height: bottom - top + 1, titles: inside.filter(line => line.includes('Selected records')).length, hints: inside.filter(line => /Esc /u.test(line)).length }; };
    await vi.waitFor(() => expect(view.frame()).toContain('Add a member'));
    const shapes = [shape()];
    await view.press(ENTER); await vi.waitFor(() => expect(view.frame()).toContain('Select a value')); shapes.push(shape());
    await view.press(ENTER); await vi.waitFor(() => expect(view.frame()).toContain('My company')); shapes.push(shape());
    expect(shapes).toEqual(shapes.map(() => ({ height: shapes[0]!.height, titles: 1, hints: 1 })));
  });
  it('Esc closes without any write; imports offer file selection and preview only', async () => {
    const calls: string[] = []; let closed = 0;
    const view = mount(createElement(ConfigRecordWindow, { port: port('operations.targets', calls), keyPath: 'operations.targets', title: 'Operation targets', layer: 'project', labels: terminalPanelLabels('tr'), onResult: () => undefined, onError: () => undefined, onClose: () => { closed++; } }));
    await pause(); expect(view.frame()).toContain('dosyayı içe aktar'); expect(view.frame()).not.toContain('Kayıt ekle');
    await view.press(ENTER, ENTER); expect(calls).toEqual(['import']); expect(view.frame()).toContain('Önce'); expect(view.frame()).toContain('Sonra');
    await vi.waitFor(() => expect(view.frame()).toContain(terminalPanelLabels('tr').config.previewHint)); // armed: its keys count
    await view.press(ESC, ESC); expect(closed).toBe(1); expect(calls).not.toContain('commit');
  });
  it('/config integrates the record editor and pending approval leaves one system summary', async () => {
    const calls: string[] = [], notices: unknown[] = [], approvals: string[] = [];
    const records = port('execution.adoption.targets', calls); records.commit = async () => ({ status: 'approval-pending', lines: ['Nothing written'], approvalId: 'approval-1' });
    const config: ConfigPanelPort = { records, parse: () => ({ ok: false, reason: 'selection only' }), write: async () => { throw new Error('scalar writer used'); },
      inspect: async () => ({ title: 'Configuration', notes: [], fields: [{ key: 'execution.adoption.targets', section: 'execution', description: 'Adoption targets', value: '[]', source: 'project', apply: 'restart', expected: 'array', choices: [], records: true, free: false, unsettable: false, sensitive: false,
        locks: { project: { blocked: null, note: null }, global: { blocked: 'denied', note: null } } }] }) };
    const view = mount(createElement(SettingsPanel, { kind: 'config', ports: { config }, labels: terminalPanelLabels('en'), push: next => { notices.push(...next); }, onError: () => undefined, errorText: String, onClose: () => undefined, openApproval: id => { approvals.push(id); } }));
    // The layer step is a decision window (owner 108): its Enter counts once its key hints show.
    await pause(); await view.press(ENTER, ENTER, ENTER); await vi.waitFor(() => expect(view.frame()).toContain('choose scope')); await view.press(ENTER); expect(view.frame()).toContain('Add a member');
    await view.press(ENTER, ENTER, ENTER, DOWN, ENTER); await vi.waitFor(() => expect(view.frame()).toContain('Enter confirms')); await view.press(ENTER);
    await vi.waitFor(() => expect(approvals).toEqual(['approval-1'])); expect(notices).toEqual([{ level: 'warning', text: 'Config: Nothing written' }]);
  });
  it('/config draws its keys from the first view, and a read that a later one or a closed window has overtaken changes nothing', async () => {
    const open = { blocked: null, note: null }, reads: { first(view: string): void; whole(view: string): void; fail(): void }[] = [], errors: unknown[] = [], closed = vi.fn();
    const view = (value: string) => ({ title: 'Configuration', notes: [], fields: [{ key: 'language', section: 'language', description: 'Language', value, source: 'project', apply: 'live', expected: 'a language',
      choices: [{ id: 'tr', label: 'tr', value: 'tr' }], free: false, unsettable: false, sensitive: false, locks: { project: open, global: open } }] });
    const config: ConfigPanelPort = { inspect: progress => new Promise((resolve, reject) => { reads.push({ first: value => progress?.(view(value)), whole: value => { resolve(view(value)); }, fail: () => { reject(new Error('late')); } }); }),
      parse: () => ({ ok: false, reason: '' }), write: async () => ({ status: 'applied', approvalId: null, lines: ['saved'] }) };
    const window = mount(createElement(ConfigPanel, { port: config, labels: terminalPanelLabels('en'), push: () => undefined, openApproval: () => undefined, onError: error => { errors.push(error); }, onClose: closed }));
    await vi.waitFor(() => expect(reads).toHaveLength(1)); reads[0]!.first('before-write'); await pause(); await window.press(ENTER); expect(window.frame()).toContain('before-write');
    await window.press(ENTER, ENTER); await vi.waitFor(() => expect(window.frame()).toContain('choose scope')); await pause(DECISION_TIMING.repeatMs + 100); // the last test's yes key was Enter too
    await window.press(ENTER); await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1]!.whole('after-write'); await vi.waitFor(() => expect(window.frame()).toContain('after-write'));
    reads[0]!.whole('before-write'); await pause(); expect(window.frame()).toContain('after-write'); expect(window.frame()).not.toContain('before-write');
    const late = mount(createElement(ConfigPanel, { port: config, labels: terminalPanelLabels('en'), push: () => undefined, openApproval: () => undefined, onError: error => { errors.push(error); }, onClose: closed }));
    await vi.waitFor(() => expect(reads).toHaveLength(3)); reads[2]!.first('x'); await pause(); mounted.pop()!.unmount(); reads[2]!.fail(); await pause(); expect(late.frame()).toBeDefined(); expect(errors).toEqual([]); expect(closed).not.toHaveBeenCalled();
  });
});
