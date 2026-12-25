import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { createElement } from 'react';
import { render } from 'ink';
import { afterEach, describe, expect, it } from 'vitest';
import { openProjectInstructionReader, previewProjectInstructions, registerProviderConfig } from '#adapters/index.js';
import type { ProjectInstructionPort } from '#engine/index.js';
import { lineInstructionContext, instructionModelContext, projectInstructionLabels, projectSkeleton, InstructionInitWindow } from '#surfaces/core/project-instructions/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { main } from '#surfaces/index.js';
import { clearConfigCache } from '#platform/index.js';
import { homeEnv } from '../support/host-platform.js';
const roots: string[] = [], mounted: ReturnType<typeof mountWorkline>[] = [];
const cleanup: (() => void)[] = [];
// Native Windows cannot verify an owner-private trust directory: the product keeps consent in the session there (no directory).
const persistedTrust = process.platform !== 'win32';
async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'instruction-window-')); roots.push(folder);
  const root = join(folder, 'project'), trust = join(folder, 'trust'); await mkdir(root); await mkdir(trust, { mode: 0o700 });
  await writeFile(join(root, 'DECKENT.md'), 'PROJECT-ONLY-CONTEXT');
  const reader = await openProjectInstructionReader(root, persistedTrust ? trust : null);
  const port: ProjectInstructionPort = { ...reader, preview: async () => { throw new Error('unused'); }, initialize: async () => [] };
  return { root, trust, port };
}
afterEach(async () => {
  clearConfigCache();
  for (const close of cleanup.splice(0)) close();
  for (const view of mounted.splice(0)) { view.instance.unmount(); view.stdin.end(); }
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
describe('project instruction trust on the real Ink workline', () => {
  it('renders source/size in a window before model delivery; Esc sends the turn without untrusted content', async () => {
    const f = await fixture(), calls: string[] = [];
    const view = mountWorkline({ projectInstructions: { port: f.port, labels: projectInstructionLabels('en') }, completeTurn: async messages => { calls.push(JSON.stringify(messages)); return 'done'; } }); mounted.push(view);
    await settle(60); view.stdin.write('hello\r');
    await until(() => view.stdout.frame.includes('Project instruction trust'), 'trust window');
    expect(view.stdout.frame).toContain('DECKENT.md'); expect(view.stdout.frame).toContain('20 bytes'); expect(calls).toEqual([]);
    expect(view.stdout.frame).toContain('> Continue without this file'); // the trust window keeps its safe default (only the init card defaults to Confirm)
    view.stdin.write('\u001b'); await until(() => calls.length === 1, 'declined turn');
    expect(calls[0]).not.toContain('PROJECT-ONLY-CONTEXT'); expect(await f.port.inspect()).toMatchObject({ status: 'trust-required' });
    await writeFile(join(f.root, 'AGENTS.md'), '@../outside.md'); await writeFile(join(f.root, '../outside.md'), 'EXTERNAL-CONTEXT');
    await settle(80); view.stdin.write('external\r');
    await until(() => view.stdout.frame.includes('EXTERNAL-CONTEXT'), 'external import trust window');
    expect(view.stdout.frame).toContain('Trust applies only to this session');
    expect(view.stdout.frame).toContain('outside.md'); expect(calls).toHaveLength(1);
    view.stdin.write('\u001b'); await until(() => calls.length === 2, 'declined external turn');
    expect(calls[1]).not.toContain('EXTERNAL-CONTEXT');
    // A5 #15: with the live /tasks window open, the trust card covers it (it holds the keys), so Esc answers the card the person sees.
    const work = workSurfaceLabels('en'), ledger = { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => [], inspectRun: async () => null,
      listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) } as never;
    const g = await fixture(), later: string[] = [];
    const both = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work }, ledger, pollMs: 25, projectInstructions: { port: g.port, labels: projectInstructionLabels('en') },
      completeTurn: async messages => { later.push(JSON.stringify(messages)); return 'done'; } }); mounted.push(both);
    await settle(60); both.stdin.write('/tasks\r'); await until(() => both.stdout.frame.includes(work.live!.tasksTitle), 'live window');
    both.stdin.write('\u000f'); await settle(40); both.stdin.write('hello\r');
    await until(() => both.stdout.frame.includes('Project instruction trust'), 'trust card over the live window');
    expect(both.stdout.frame).not.toContain(work.live!.tasksTitle);
    both.stdin.write('\u001b'); await until(() => later.length === 1, 'Esc answered the visible card');
    await until(() => both.stdout.frame.includes(work.live!.tasksTitle), 'the live window comes back');
  });
  it.skipIf(process.platform === 'win32')('[unsupported on Windows: project instruction trust cache] Down then Enter accepts exact content, persists its digest and changed content asks again before the next model turn', async () => {
    const f = await fixture(), calls: string[] = [];
    const view = mountWorkline({ projectInstructions: { port: f.port, labels: projectInstructionLabels('en') }, completeTurn: async messages => { calls.push(JSON.stringify(messages)); return 'done'; } }); mounted.push(view);
    await settle(60); view.stdin.write('hello\r'); await until(() => view.stdout.frame.includes('Project instruction trust'), 'trust window');
    // Owner 108 (every card): text typed here and its Enter choose nothing, not even the highlighted "skip"; the turn keeps waiting.
    view.stdin.write('o'); await settle(); view.stdin.write('k'); await settle(); view.stdin.write('\r');
    await until(() => view.stdout.frame.includes('Nothing was chosen.'), 'typed text chose nothing'); expect(calls).toEqual([]);
    expect(await f.port.inspect()).toMatchObject({ status: 'trust-required' });
    view.stdin.write('\u001b[B'); await settle(); view.stdin.write('\r'); await until(() => calls.length === 1, 'accepted turn');
    expect(calls[0]).toContain('PROJECT-ONLY-CONTEXT');
    expect(await (await openProjectInstructionReader(f.root, f.trust)).inspect()).toMatchObject({ status: 'ready' });
    await settle(80); view.stdin.write('/context\r');
    await until(() => view.stdout.frame.includes('Project instructions:'), 'context source');
    expect(view.stdout.frame).toContain(join(await realpath(f.root), 'DECKENT.md')); expect(calls).toHaveLength(1);
    await settle(80); await writeFile(join(f.root, 'DECKENT.md'), 'CHANGED-PROJECT'); view.stdin.write('second\r');
    await until(() => view.stdout.frame.includes('CHANGED-PROJECT'), 'changed trust window'); expect(calls).toHaveLength(1);
    view.stdin.write('\u001b'); await until(() => calls.length === 2, 'declined changed turn');
    expect(calls[1]).not.toContain('CHANGED-PROJECT'); expect(calls[1]).not.toContain('PROJECT-ONLY-CONTEXT');
  });
  it('line mode requires an explicit matching digest, and a changed file cannot reuse that flag', async () => {
    const f = await fixture(), view = await f.port.inspect(); if (!('source' in view)) throw new Error('source');
    expect(instructionModelContext(await lineInstructionContext(f.port))).toBe('');
    expect(instructionModelContext(await lineInstructionContext(f.port, '0'.repeat(64)))).toBe('');
    expect(instructionModelContext(await lineInstructionContext(f.port, view.source.digest))).toContain('PROJECT-ONLY-CONTEXT');
    await writeFile(join(f.root, 'DECKENT.md'), 'changed');
    expect(instructionModelContext(await lineInstructionContext(f.port, view.source.digest))).toBe('');
    await writeFile(join(f.root, 'AGENTS.md'), '@../outside.md'); await writeFile(join(f.root, '../outside.md'), 'EXTERNAL');
    const external = await f.port.inspect(); if (!('source' in external)) throw new Error('source');
    expect(external.source.external).toBe(true);
    expect(instructionModelContext(await lineInstructionContext(f.port, external.source.digest))).toBe('');

  });
  it('the CLI line entry sends only trusted context and /context prints its real source and size locally', async () => {
    registerProviderConfig();
    const f = await fixture(); await mkdir(join(f.root, '.deckent'), { mode: 0o700 });
    await writeFile(join(f.root, '.deckent/config.json'), JSON.stringify({ terminal: { scopeId: 'installation' } }), { mode: 0o600 });
    const source = await f.port.inspect(); if (!('source' in source)) throw new Error('source');
    const calls: string[] = []; let output = '';
    const stdout = new Writable({ write(chunk: Buffer, _encoding, done) { output += chunk.toString(); done(); } });
    const invoke = async (digest?: string) => main(['terminal', 'session', ...(digest ? ['--trust-instructions', digest] : [])], {
      root: f.root, env: { ...homeEnv(f.trust), DECKENT_TEST_SKIP_PUBLISH_LOCK: '1' }, stdin: Readable.from(['hello\n/context\n']), stdout, stderr: stdout,
      openProjectInstructions: async () => f.port, completeTerminalChat: async (_root, input) => { calls.push(JSON.stringify(input.messages)); return 'done'; } });
    expect({ code: await invoke(), output }).toMatchObject({ code: 0 }); expect(calls[0]).not.toContain('PROJECT-ONLY-CONTEXT'); expect(output).toContain('--trust-instructions');
    output = ''; expect(await invoke(source.source.digest)).toBe(0); expect(calls[1]).toContain('PROJECT-ONLY-CONTEXT');
    expect(output).toContain(join(await realpath(f.root), 'DECKENT.md')); expect(output).toContain('20 bytes'); expect(calls).toHaveLength(2);
  });
  it('init renders a generated preview before confirmation, Esc performs no write, and Confirm trusts exactly the written bytes (owner 249)', async () => {
    const f = await fixture(); await rm(join(f.root, 'DECKENT.md'));
    await writeFile(join(f.root, 'package.json'), JSON.stringify({ name: 'init-derived', scripts: { test: 'never execute this' } }));
    const skeleton = projectSkeleton('en'), initial = await previewProjectInstructions(f.root, [], skeleton), [change] = initial.changes;
    const digest = createHash('sha256').update(change!.after).digest('hex');
    const mount = (port: ProjectInstructionPort) => {
      let frame = '', all = '', finished = false, outcome: unknown = null;
      const stdout = Object.assign(new Writable({ write(chunk: Buffer, _encoding, done) { frame = chunk.toString(); all += frame; done(); } }), { isTTY: true, columns: 180, rows: 50 });
      const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
      const view = render(createElement(InstructionInitWindow, { port, initial, skeleton, labels: projectInstructionLabels('en'), finish: value => { finished = true; outcome = value; } }),
        { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, interactive: true, exitOnCtrlC: false, patchConsole: false });
      cleanup.push(() => { view.unmount(); stdin.end(); });
      return { stdin, frame: () => frame, all: () => all, finished: () => finished, outcome: () => outcome };
    };
    const written: unknown[] = [];
    const escaped = mount({ ...f.port, preview: bridges => previewProjectInstructions(f.root, bridges, skeleton), initialize: async preview => { written.push(preview); return []; } });
    await until(() => escaped.frame().includes('Preview project instructions'), 'init preview');
    expect(escaped.frame()).toContain('init-derived'); expect(escaped.frame()).toContain('npm run test'); expect(written).toEqual([]);
    // The card where setup writes the file names it, its digest and that it becomes model context on the same Confirm.
    expect(escaped.frame()).toContain(`AGENTS.md (digest ${digest}) will be used as model context`);
    expect(escaped.frame()).toContain('> Confirm these changes'); // walk A6 7: the person chose to set up instructions, so Confirm is highlighted
    // The standalone window is a decision card too: once its keys count, text typed here and its Enter are not "cancel" (the highlighted row).
    const labels = projectInstructionLabels('en'); await until(() => escaped.frame().includes(labels.hints), 'init window armed');
    escaped.stdin.write('x'); await until(() => escaped.frame().includes(labels.decisionArm.typedText), 'typed text row'); escaped.stdin.write('\r');
    await until(() => escaped.frame().includes(labels.decisionArm.unchosen), 'nothing chosen'); expect(escaped.finished()).toBe(false);
    escaped.stdin.write('\u001b'); await until(() => escaped.finished(), 'init escaped'); expect(written).toEqual([]);
    // Walk B6 F3: the closed card leaves one answered line, not its preview and options with a stale cursor.
    await until(() => escaped.all().includes('Preview project instructions · answered: Cancel'), 'collapsed card');
    expect(escaped.all().slice(escaped.all().lastIndexOf('init-derived'))).toContain('Preview project instructions · answered: Cancel');
    expect(await f.port.inspect()).toMatchObject({ status: 'absent' });
    // Confirm: the written bytes are trusted only when this card's own write settled; bytes that differ from the preview (a change before the read)
    // and the previewed bytes on disk after a write that did not settle (REVISE 4019 d1) are not trusted, and go to the trust window.
    for (const [bytes, status] of [['changed after the preview', 'settled'], [change!.after, 'approval-pending'], [change!.after, 'settled']] as const) {
      const confirmed = mount({ ...f.port, preview: bridges => previewProjectInstructions(f.root, bridges, skeleton), initialize: async () => { await writeFile(join(f.root, 'AGENTS.md'), bytes); return [{ path: 'AGENTS.md', status }]; } });
      await until(() => confirmed.frame().includes(labels.hints), 'confirm window armed'); await new Promise(done => setTimeout(done, 750)); // a separate press after the previous card's
      confirmed.stdin.write('\r'); await until(() => confirmed.finished(), 'init confirmed');
      const trusted = bytes === change!.after && status === 'settled';
      expect(await f.port.inspect()).toMatchObject({ status: trusted ? 'ready' : 'trust-required' });
      expect(confirmed.outcome()).toEqual({ files: [{ path: 'AGENTS.md', status }], trusted });
    }
    if (persistedTrust) expect(await (await openProjectInstructionReader(f.root, f.trust)).inspect()).toMatchObject({ status: 'ready', source: { digest } });
  });
});
