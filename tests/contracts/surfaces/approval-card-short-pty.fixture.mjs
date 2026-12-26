// The compiled full-window Workline (TR) on this process's own terminal with one 40-line approval card; SCOPES=1 also offers the standing answers, INLINE=1 takes the main-screen layout, HOLD names a file: the card waits
// until the parent test writes it, so that the person can queue messages first; they stay queued after the answer.
// DELIVERY=1: no approval; one finished Run whose 25 changed files await delivery (/deliver opens its card, answered within the default 60 s); DELIVERY=done: the delivery succeeds and its result stays on screen. The parent test is the person.
import { existsSync } from 'node:fs';
import { runTerminalWorkline, resolveWorklinePalette } from '#surfaces/core/terminal/index.js';
import { worklineLabels } from '#surfaces/core/terminal-labels/index.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { awaiting } from '../support/delivery-window-runs.ts';
import { COMMIT, recordingPort, REF } from '../support/recording-delivery-port.ts';

const abort = new AbortController(), context = { installationId: 'i', projectId: 'p', scopeId: 's' };
let decided = 'none';
const runs = process.env.DELIVERY ? [awaiting()] : [], files = Array.from({ length: 25 }, (_, index) => ({ path: `dosya-${index + 1}.txt`, lines: ['+x'], hidden: 0, unavailable: null }));
const base = recordingPort({ diffs: files }).port;
const port = { ...base, async preview(target) { return { ...await base.preview(target), workingTree: true, permissionTarget: 'refs/heads/review' }; }, // the walk's card: its hint line is the longest
  async deliver(_preview, ids) { if (process.env.DELIVERY === 'done') return { ref: REF, commit: COMMIT, commandId: ids.delivery }; decided = 'deliver'; abort.abort(); return new Promise(() => {}); } };
await runTerminalWorkline({ labels: { ...worklineLabels('tr', '-'), work: workSurfaceLabels('tr'), delivery: deliveryWindowLabels('tr') }, palette: resolveWorklinePalette('none'), signal: abort.signal, context, target: 'HAZIR-HEDEF',
  systemPrompt: 'S', historyMessages: 10, errorText: error => String(error), completeTurn: async () => 'x', fullscreen: !process.env.INLINE,
  ...(runs.length ? { delivery: { port, confirmTimeoutMs: 60_000 } } : {}),
  ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => runs.map(run => run.runId), listApprovalPage: async () => ({ items: [], nextAfter: null }), async listWorkers() { return { schemaVersion: 1, scopeId: 's', sources: [] }; }, async inspectRun(id) { return runs.find(run => run.runId === id) ?? null; },
    async decideApproval(approval, decision) {
      decided = decision; setTimeout(() => abort.abort(), process.env.HOLD ? 2500 : 50);
      return { approvalId: approval.approvalId, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided', decision, expiresAt: 0 };
    } },
  async *streamTurn(_messages, _signal, turn) {
    turn?.onTurnBound?.({ scopeId: 's', sessionId: turn.sessionId ?? null, turnId: 't', phase: 'command-generated' });
    yield { kind: 'tool', phase: 'started', callId: 'c1', name: 'run_shell', target: 'rm -rf build', status: null, ms: null };
    while (process.env.HOLD && !existsSync(process.env.HOLD)) await new Promise(resolve => setTimeout(resolve, 50));
    yield { kind: 'approval', phase: 'requested', callId: 'c1', approvalId: 'appr-long', revision: 0, summary: 'run_shell · rm -rf build · 0123456789ab',
      preview: Array.from({ length: 20 }, (_, index) => `line ${index + 1}.`).join('\n'), expiresAt: Date.now() + 600_000, risk: 'shell-destructive', tool: 'run_shell', target: 'rm -rf build',
      ...(process.env.SCOPES ? { standing: { scopes: ['session', 'always'], pattern: 'rm *' } } : {}) };
    await new Promise(resolve => abort.signal.addEventListener('abort', resolve, { once: true }));
    yield { kind: 'done', finish: 'stop' };
  } });
process.stdout.write(`CLOSED ${decided}\n`);
process.exit(0);
