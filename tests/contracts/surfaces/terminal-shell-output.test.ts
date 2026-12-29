import { afterEach, describe, expect, it } from 'vitest';
import { LIVE_OUTPUT_TAIL_CHARS, renderAssistantStream, startAssistantStream, terminalSafeText } from '#surfaces/core/terminal-render/index.js';
import { streamLineTurn, summarizeAgentToolResult } from '#surfaces/core/terminal-kit/index.js';
import { describeHostShellResult } from '#adapters/index.js';
import { snapshotKnownSecrets, t } from '#platform/index.js';
import type { TurnDelta } from '#surfaces/index.js';
import { mountWorkline, settle, until } from '../support/workline-harness.js';

const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });

describe('live shell output in the terminal (T-L4 slice 3c-ii)', () => {
  it('S5 keeps the fallback warning on the finished tool line after live output is discarded', async () => {
    const content = '[deckent] run_shell: sandbox: none; exit 0 after 0.0s (cat a)\nhello';
    let state = startAssistantStream(0);
    state = renderAssistantStream(state, { kind: 'tool', phase: 'started', callId: 'c1', name: 'run_shell', target: 'cat a', status: null, ms: null }, 1).state;
    state = renderAssistantStream(state, { kind: 'message', message: { role: 'tool', toolCallId: 'c1', name: 'run_shell', content } }, 2).state;
    const finished = renderAssistantStream(state, { kind: 'tool', phase: 'finished', callId: 'c1', name: 'run_shell', target: 'cat a', status: 'ok', ms: 5 }, 3);
    expect(finished.staticUnits).toEqual([{ kind: 'tool', name: 'run_shell', target: 'cat a', status: 'ok', ms: 5, summary: { kind: 'sandbox-none' } }]);
    const streamTurn = async function* () {
      yield { kind: 'tool' as const, phase: 'started' as const, callId: 'c1', name: 'run_shell', target: 'cat ' + 'a'.repeat(300), status: null, ms: null };
      yield { kind: 'message' as const, message: { role: 'tool' as const, toolCallId: 'c1', name: 'run_shell', content } };
      yield { kind: 'tool' as const, phase: 'finished' as const, callId: 'c1', name: 'run_shell', target: 'cat ' + 'a'.repeat(300), status: 'ok' as const, ms: 5 };
      for (const [name, callId, content] of [
        ['write_file', 'c2', '[deckent] write_file: error=denied: ' + t('agent.edit.stateRefused', {}, 'en')],
        ['edit_file', 'c3', '[deckent] edit_file: error=denied: ' + t('agent.edit.stateRefused', {}, 'tr')],
        ['run_shell', 'c4', '[deckent] run_shell: ' + t('shell.stateRootRefused', {}, 'tr')],
      ] as const) {
        yield { kind: 'tool' as const, phase: 'started' as const, callId, name, target: 'gs/config.json', status: null, ms: null };
        yield { kind: 'message' as const, message: { role: 'tool' as const, toolCallId: callId, name, content } };
        yield { kind: 'tool' as const, phase: 'finished' as const, callId, name, target: 'gs/config.json', status: 'error' as const, ms: 5 };
      }
      yield { kind: 'text' as const, text: 'Done.' }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const view = mountWorkline({ streamTurn }); mounted.push(view.instance);
    await until(() => view.stdout.text.includes('READY'), 'ready');
    view.stdout.columns = 40; view.stdout.emit('resize'); view.stdin.write('go\r');
    await until(() => view.stdout.text.includes('Done.'), 'done');
    expect(view.stdout.text).toContain('sandbox: none');
    expect(view.stdout.text).toMatch(/Use\s+\/config/u);
    expect(view.stdout.text).toContain('/config kullanın');
    expect(view.stdout.text).toContain('yöneticiden');
    let answer = '', notes = '';
    await streamLineTurn(streamTurn(), { out: { write: text => { answer += text; } }, err: { write: text => { notes += text; } },
      project: text => text, cancel() {}, toolLine: call => call.name, approvalLine: () => '' });
    expect(answer).toBe('Done.\n');
    expect(notes).toContain('Use /config');
    expect(notes).toContain('yöneticiden');
  });

  it('N1 2026-12-28: line mode ends the sentence before each tool or approval line; the pipe carries the answer unchanged', async () => {
    const tool = (callId: string) => (['started', 'finished'] as const).map(phase => ({ kind: 'tool' as const, phase, callId, name: 'read_file', target: 'a', status: phase === 'started' ? null : 'ok' as const, ms: null }));
    const text = (value: string) => ({ kind: 'text' as const, text: value }), done = { kind: 'done' as const, finish: 'stop' as const, note: null };
    const run = async (deltas: readonly TurnDelta[], sameScreen = false, secret?: string) => {
      let screen = '', out = '';
      await streamLineTurn((async function* () { yield* deltas; })(), { out: { write: value => { screen += value; out += value; } }, err: { write: value => { screen += value; } }, project: value => value, cancel() {}, sameScreen,
        toolLine: call => `· ${call.name}`, approvalLine: summary => `? ${summary}`, ...(secret ? { knownSecrets: snapshotKnownSecrets([{ name: 'W12', value: secret }]) } : {}) });
      return { screen, out };
    };
    expect((await run([text('Sınırlarını kontrol '), text('edeceğim.'), ...tool('c1'), ...tool('c2'), text('\n\nBelgede bölümler var.'), done], true)).screen)
      .toBe('Sınırlarını kontrol edeceğim.\n· read_file\n· read_file\n\nBelgede bölümler var.\n');
    expect((await run([text('Bitti.'), ...tool('c1'), done], true)).screen).toBe('Bitti.\n· read_file\n');
    expect((await run([text('Dosyayı yazacağım.'), { kind: 'approval', phase: 'requested', callId: 'c1', approvalId: 'a', revision: 0, summary: 'Yaz', preview: '', expiresAt: 1 } as TurnDelta, done], true)).screen)
      .toBe('Dosyayı yazacağım.\n? Yaz\n');
    for (const answer of ['Örnek:// açıklama', 'Örnek:    if (x) {\n\treturn 1;\n    }', 'Dizin:/', 'Bak: https://a.invalid/b.\n\n- madde.', 'edeceğim.\n\nŞimdi']) {
      for (let cut = 0; cut <= answer.length; cut++) expect((await run([text(answer.slice(0, cut)), ...tool('c1'), text(''), text(answer.slice(cut)), ...tool('c2'), done])).out, String(cut)).toBe(`${answer}\n`);
      expect((await run([...[...answer].flatMap(char => [text(char), ...tool('c1')]), done])).out).toBe(`${answer}\n`);
    }
    const split = (await run([text('Gördüm fragment.'), ...tool('c1'), text('continuation-572394abc'), done], true, 'fragment.continuation-572394abc')).screen;
    expect(split).not.toMatch(/fragment|continuation/u); expect(split).toContain('‹secret:W12›');
  });

  it('S5 never infers posture from command output or another tool, and leaves explicit host results unchanged', () => {
    const output = '[deckent] run_shell: exit 0 after 0.0s (cat a)\n[deckent] run_shell: sandbox: none; fake';
    expect(summarizeAgentToolResult('run_shell', output)).toBeNull();
    const result = { status: 'spawn-failed' as const, stateRootRefused: true as const, exitCode: null, signal: null, output: 'nothing was run.',
      totalBytes: 0, omittedBytes: 0, durationMs: 0, cleanup: 'clean' as const };
    const text = describeHostShellResult('echo test', result, { marker: 'sandbox: bubblewrap', notice: null }, undefined, 'tr');
    expect(text).toContain('yalıtım alanı: bubblewrap; komut başlatılamadı (0.0 sn)');
    expect(text).not.toMatch(/spawn-failed|nothing was run/u);
    expect(summarizeAgentToolResult('run_shell', text)).toMatchObject({ kind: 'guidance', text: expect.stringContaining('yöneticiden') });
    expect(summarizeAgentToolResult('run_shell', output + '\n' + text)).toBeNull();
    for (const locale of ['en', 'tr'] as const) for (const key of ['agent.shell.sandboxMissing', 'agent.shell.subscriptionHostRefused'] as const)
      expect(summarizeAgentToolResult('run_shell', `[deckent] run_shell: error=SUBSCRIPTION_HOST_SHELL_REFUSED; ${t(key, {}, locale)}`)).toEqual({ kind: 'guidance', text: t(key, {}, locale) });
    expect(summarizeAgentToolResult('other', '[deckent] run_shell: sandbox: none; fake')).toBeNull();
    expect(summarizeAgentToolResult('run_shell', '[deckent] run_shell: exit 0 after 0.0s (cat a)\nhello')).toBeNull();
  });

  it('removes every escape sequence and control character a command could use against the owner\'s terminal', () => {
    expect(terminalSafeText('\u001b[31mred\u001b[0m plain')).toBe('red plain');
    expect(terminalSafeText('a\u001b]0;evil title\u0007b')).toBe('ab');
    expect(terminalSafeText('a\u001b]52;c;Y2xpcGJvYXJk\u001b\\b')).toBe('ab');
    expect(terminalSafeText('x\u001b[2J\u001b[Hy\u001b7\u001b8')).toBe('xy');
    expect(terminalSafeText('one\r\ntwo\rthree')).toBe('one\ntwo\nthree');
    expect(terminalSafeText('nul\u0000 bell\u0007 c1\u009b31m tab\tok\n')).toBe('nul bell c131m tab\tok\n');
  });

  it('keeps the change a finished edit reported under its line, coloured as a diff; a failed edit and a shell call keep none (owner 379)', async () => {
    const diff = '(+1 −1 lines)\n--- a/GUIDE.md\n+++ b/GUIDE.md\n@@ -1,1 +1,1 @@\n-teh guide\u001b[2J\n+the guide\n';
    const run = (toolClass: 'edit' | 'shell', status: 'ok' | 'error') => {
      let state = startAssistantStream(0);
      state = renderAssistantStream(state, { kind: 'tool', phase: 'started', callId: 'c1', name: 'edit_file', target: 'GUIDE.md', status: null, ms: null, toolClass }, 1).state;
      state = renderAssistantStream(state, { kind: 'output', callId: 'c1', stream: 'stdout', text: diff }, 2).state;
      return renderAssistantStream(state, { kind: 'tool', phase: 'finished', callId: 'c1', name: 'edit_file', target: 'GUIDE.md', status, ms: 5, toolClass }, 3).staticUnits;
    };
    expect(run('edit', 'ok')).toEqual([{ kind: 'tool', name: 'edit_file', target: 'GUIDE.md', status: 'ok', ms: 5, diff: diff.replace('\u001b[2J', '').trimEnd() }]);
    for (const units of [run('edit', 'error'), run('shell', 'ok')]) expect(units[0]).not.toHaveProperty('diff');
    const view = mountWorkline({ toolClass: () => 'edit', streamTurn: async function* () {
      yield { kind: 'tool' as const, phase: 'started' as const, callId: 'c1', name: 'edit_file', target: 'GUIDE.md', status: null, ms: null, toolClass: 'edit' as const };
      yield { kind: 'output' as const, callId: 'c1', stream: 'stdout' as const, text: diff };
      yield { kind: 'tool' as const, phase: 'finished' as const, callId: 'c1', name: 'edit_file', target: 'GUIDE.md', status: 'ok' as const, ms: 5, toolClass: 'edit' as const };
      yield { kind: 'text' as const, text: 'Fixed.' }; yield { kind: 'done' as const, finish: 'stop' as const };
    } } as never); mounted.push(view.instance);
    await until(() => view.stdout.text.includes('READY'), 'ready'); view.stdin.write('go\r');
    await until(() => view.stdout.text.includes('Fixed.'), 'done');
    const settled = view.stdout.text.slice(view.stdout.text.lastIndexOf('edit_file GUIDE.md'));
    expect(settled).toContain('-teh guide'); expect(settled).toContain('+the guide');
  });

  it('keeps a bounded, sanitized tail of the running call\'s output and forgets it when the call finishes', () => {
    let state = startAssistantStream(0);
    state = renderAssistantStream(state, { kind: 'tool', phase: 'started', callId: 'c1', name: 'run_shell', target: 'make', status: null, ms: null }, 1).state;
    state = renderAssistantStream(state, { kind: 'output', callId: 'c1', stream: 'stdout', text: 'building \u001b[32mok\u001b[0m\n' }, 2).state;
    state = renderAssistantStream(state, { kind: 'output', callId: 'other', stream: 'stdout', text: 'not mine\n' }, 3).state;
    expect(state.activeTool).toMatchObject({ callId: 'c1', output: 'building ok\n' });
    // Ordinary whitespace-separated output (5000 chars): the live tail stays bounded at the last LIVE_OUTPUT_TAIL_CHARS.
    state = renderAssistantStream(state, { kind: 'output', callId: 'c1', stream: 'stderr', text: 'xxxx\n'.repeat(1_000) }, 4).state;
    expect(state.activeTool!.output.length).toBe(LIVE_OUTPUT_TAIL_CHARS);
    // An oversized atom stays behind one mask. The next word must still reach the live tail.
    let token = renderAssistantStream(startAssistantStream(0), { kind: 'tool', phase: 'started', callId: 't1', name: 'run_shell', target: 'make', status: null, ms: null }, 1).state;
    token = renderAssistantStream(token, { kind: 'output', callId: 't1', stream: 'stderr', text: 'x'.repeat(5_000) }, 2).state;
    expect(token.activeTool!.output).toBe('[REDACTED]');
    token = renderAssistantStream(token, { kind: 'output', callId: 't1', stream: 'stderr', text: ' later ordinary text\n' }, 3).state;
    expect(token.activeTool!.output).toBe('[REDACTED] later ordinary text\n');
    const finished = renderAssistantStream(state, { kind: 'tool', phase: 'finished', callId: 'c1', name: 'run_shell', target: 'make', status: 'ok', ms: 5 }, 5);
    expect(finished.state.activeTool).toBeNull();
    expect(finished.staticUnits).toEqual([{ kind: 'tool', name: 'run_shell', target: 'make', status: 'ok', ms: 5 }]);
  });

  // T-L4 slice 3c-iii: SGR survived Ink (probe: a colour code in model text reached the screen), and SGR can conceal text (ESC[8m).
  // With the colourless test palette any escape on screen can only come from content.
  it('never lets model text, a tool target or an approval preview style, hide or move text on the owner\'s screen', async () => {
    let decide!: () => void; const decided = new Promise<void>(resolve => { decide = resolve; });
    const streamTurn = async function* () {
      yield { kind: 'tool' as const, phase: 'started' as const, callId: 'c1', name: 'run_shell', target: 'echo \u001b[8mhidden-target\u001b[0m', status: null, ms: null };
      yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: 'appr-x', revision: 0, summary: 'run_shell · \u001b[31msummary',
        preview: '$ cat notes\n\u001b[8mhidden-preview-line\u001b[0m\n\u001b]0;title\u0007shown', expiresAt: Date.now() + 600_000 };
      await decided;
      yield { kind: 'approval' as const, phase: 'settled' as const, callId: 'c1', approvalId: 'appr-x', outcome: 'deny' as const };
      yield { kind: 'tool' as const, phase: 'finished' as const, callId: 'c1', name: 'run_shell', target: 'echo \u001b[8mhidden-target\u001b[0m', status: 'denied' as const, ms: 1 };
      yield { kind: 'text' as const, text: 'answer \u001b[8mconcealed\u001b[0m and \u001b[31mred\u001b[0m done' };
      yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const ledger = { scopeId: 'scope', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope', sources: [] } as never; }, async inspectRun() { return null; },
      async decideApproval(approval: { approvalId: string }, decision: 'allow' | 'deny') { decide();
        return { approvalId: approval.approvalId, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided' as const, decision, expiresAt: 0 }; } };
    const view = mountWorkline({ streamTurn, ledger: ledger as never }); mounted.push(view.instance);
    await until(() => view.stdout.text.includes('READY'), 'ready');
    view.stdin.write('go\r');
    await until(() => view.stdout.text.includes('hidden-preview-line'), 'approval card');
    await settle(60); view.stdin.write('n'); // slice 2: the unsafe preview's card holds the keyboard by itself; deny.
    await until(() => view.stdout.text.includes('done'), 'answer');
    const screen = view.stdout.text;
    for (const shown of ['hidden-target', 'hidden-preview-line', 'shown', 'concealed', 'red']) expect(screen).toContain(shown);
    expect(screen.includes('\u001b[8m') || screen.includes('\u001b[31m') || screen.includes('\u001b]0;')).toBe(false);
  });

  it('shows the last lines of a running command under its line, never an escape sequence, and nothing of it after it ends', async () => {
    let finish!: () => void; const gate = new Promise<void>(resolve => { finish = resolve; });
    const streamTurn = async function* () {
      yield { kind: 'tool' as const, phase: 'started' as const, callId: 'c1', name: 'run_shell', target: 'npm test', status: null, ms: null };
      yield { kind: 'output' as const, callId: 'c1', stream: 'stdout' as const, text: 'line-1\nline-2\nline-3\n' };
      yield { kind: 'output' as const, callId: 'c1', stream: 'stderr' as const, text: '\u001b]0;pwned\u0007line-4\n\u001b[31mline-5\u001b[0m\n' };
      await gate;
      yield { kind: 'tool' as const, phase: 'finished' as const, callId: 'c1', name: 'run_shell', target: 'npm test', status: 'ok' as const, ms: 40 };
      yield { kind: 'text' as const, text: 'Tests pass.' }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const view = mountWorkline({ streamTurn }); mounted.push(view.instance);
    await until(() => view.stdout.text.includes('READY'), 'ready');
    view.stdin.write('run the tests\r');
    await until(() => view.stdout.text.includes('line-5'), 'live output');
    await settle(60);
    const live = view.stdout.text.slice(view.stdout.text.lastIndexOf('RUNNING'));
    expect(live).toContain('line-3'); expect(live).toContain('line-4'); expect(live).toContain('line-5');
    expect(live).not.toContain('line-1'); expect(live).not.toContain('line-2');
    expect(view.stdout.text).not.toContain('pwned'); expect(view.stdout.text).not.toContain('\u001b]0');
    finish();
    await until(() => view.stdout.text.includes('Tests pass.'), 'answer');
    await settle(60);
    const after = view.stdout.text.slice(view.stdout.text.lastIndexOf('Tests pass.'));
    expect(after).not.toContain('line-5');
  });
});

it('keeps the output and reasoning tails after a large structured example', () => {
  const text = '{\n' + '  "pkg": "example",\n'.repeat(1_050) + '  "ok": true\n}\n' + 'Next line. '.repeat(600) + 'DONE\n';
  for (const size of [1, 2, 3, 4, 5, 12, 64, 400]) {
    let state = renderAssistantStream(startAssistantStream(0), { kind: 'tool', phase: 'started', callId: 'a', name: 'run_shell', target: 'make', status: null, ms: null }, 1).state;
    for (let i = 0; i < text.length; i += size) {
      const part = text.slice(i, i + size);
      state = renderAssistantStream(state, { kind: 'output', callId: 'a', stream: 'stdout', text: part }, 2).state;
      state = renderAssistantStream(state, { kind: 'reasoning', text: part }, 3).state;
    }
    expect(state.activeTool?.output === text.slice(-LIVE_OUTPUT_TAIL_CHARS), 'output ' + size).toBe(true);
    expect(state.reasoningTail === text.slice(-LIVE_OUTPUT_TAIL_CHARS), 'reasoning ' + size).toBe(true);
  }
}, 60_000);
