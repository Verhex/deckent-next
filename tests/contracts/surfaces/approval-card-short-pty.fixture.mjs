// The compiled full-window Workline (TR) on this process's own terminal with one 40-line approval card; SCOPES=1 also offers the standing answers, INLINE=1 takes the main-screen layout, HOLD waits (ms) before the card
// so that the person can queue messages, which stay queued after the answer. The parent test is the person.
import { runTerminalWorkline, resolveWorklinePalette } from '#surfaces/core/terminal/index.js';
import { worklineLabels } from '#surfaces/core/terminal-labels/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';

const abort = new AbortController(), context = { installationId: 'i', projectId: 'p', scopeId: 's' };
let decided = 'none';
await runTerminalWorkline({ labels: { ...worklineLabels('tr', '-'), work: workSurfaceLabels('tr') }, palette: resolveWorklinePalette('none'), signal: abort.signal, context, target: 'HAZIR-HEDEF',
  systemPrompt: 'S', historyMessages: 10, errorText: error => String(error), completeTurn: async () => 'x', fullscreen: !process.env.INLINE,
  ledger: { scopeId: 's', async listWorkers() { return { schemaVersion: 1, scopeId: 's', sources: [] }; }, async inspectRun() { return null; },
    async decideApproval(approval, decision) {
      decided = decision; setTimeout(() => abort.abort(), process.env.HOLD ? 2500 : 50);
      return { approvalId: approval.approvalId, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided', decision, expiresAt: 0 };
    } },
  async *streamTurn(_messages, _signal, turn) {
    turn?.onTurnBound?.({ scopeId: 's', sessionId: turn.sessionId ?? null, turnId: 't', phase: 'command-generated' });
    yield { kind: 'tool', phase: 'started', callId: 'c1', name: 'run_shell', target: 'rm -rf build', status: null, ms: null };
    if (process.env.HOLD) await new Promise(resolve => setTimeout(resolve, Number(process.env.HOLD)));
    yield { kind: 'approval', phase: 'requested', callId: 'c1', approvalId: 'appr-long', revision: 0, summary: 'run_shell · rm -rf build · 0123456789ab',
      preview: Array.from({ length: 20 }, (_, index) => `line ${index + 1}.`).join('\n'), expiresAt: Date.now() + 600_000, risk: 'shell-destructive', tool: 'run_shell', target: 'rm -rf build',
      ...(process.env.SCOPES ? { standing: { scopes: ['session', 'always'], pattern: 'rm *' } } : {}) };
    await new Promise(resolve => abort.signal.addEventListener('abort', resolve, { once: true }));
    yield { kind: 'done', finish: 'stop' };
  } });
process.stdout.write(`CLOSED ${decided}\n`);
process.exit(0);
