import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceScope, projectEditArea, WorkspaceFileTarget } from '#adapters/index.js';
import { SqliteEffectJournal } from '#adapters/core/sqlite-effect-store/index.js';
import { toolErrorClass } from '#capabilities/index.js';
import { createAgentFileEdits } from '#composition/core/agent-turn/index.js';
import { EffectError } from '#domain/index.js';
import { EffectTargetError, refuseRequiredApproval } from '#engine/index.js';
import { closeModeRuntimes, me, modeRuntime, rule, type Mode } from '../support/agent-turn-modes.js';
import { toolProducer } from '../support/tool-producer.js';
import { ACTIVE_WORK_NOTE_MARK } from '#surfaces/core/terminal-work/index.js';

// T-L4 slice 4a on the real runtime service: cell × mode. The company marks a require-approval rule `modeEligible` (policy v2); the
// person's mode lives in bindings.json (v2 `modes`). A mode lowers only an eligible require-approval on a relaxable cell, writes one
// sealed `permission-mode` audit event before the effect, and never touches deny, the write floor, `low`, destructive or always-ask.
afterEach(closeModeRuntimes);
const MODES: readonly Mode[] = ['ask', 'auto-edit', 'full-auto'];
/** The classifier's own matrix runs on the host realm; inside an enforced sandbox full-auto lowers more (runtime-shell-autonomy.test.ts). */
const HOST = { shell: { schemaVersion: 1, realm: 'host' } };
type Effect = 'allow' | 'deny' | 'require-approval';
const edit = (tool: Effect, op: Effect, eligible: { tool?: boolean; op?: boolean } = {}) => [
  rule('edit-tools', 'agent-tool', ['edit_file', 'write_file'], tool, eligible.tool), rule('file-write', 'operation', ['workspace.file.write'], op, eligible.op)];
const shell = (tool: Effect, op: Effect, eligible: { tool?: boolean; op?: boolean } = {}) => [
  rule('shell-tool', 'agent-tool', ['run_shell'], tool, eligible.tool), rule('shell-run', 'operation', ['host.shell.run'], op, eligible.op)];
const setA = (to: number) => ({ path: 'src/a.ts', old_string: `a = ${to - 1}`, new_string: `a = ${to}` });

type ModeRuntime = Awaited<ReturnType<typeof modeRuntime>>;
async function callCheckingRefusal(f: ModeRuntime, basis: 'tool-approval' | 'agent-tool-policy' | 'pre-effect-evidence' | null, ...args: Parameters<ModeRuntime['call']>) {
  const summaries = () => f.audit().map(row => row.event.subject).filter(subject => subject.kind === 'access-refusal-summary');
  const before = summaries().length;
  const result = await f.call(...args);
  const written = summaries().slice(before);
  expect(written.map(subject => ({ turnId: subject.turnId, decisionSource: subject.decisionSource, evidenceBasis: subject.evidenceBasis,
    operationClass: subject.operationClass, count: subject.count, target: subject.target }))).toEqual(basis === null ? [] : [{
    turnId: result.turnId, decisionSource: 'deckent-decision', evidenceBasis: basis, operationClass: 'invoke', count: 1,
    target: { role: basis === 'tool-approval' ? 'approval' : 'tool', identity: null },
  }]);
  const serialized = JSON.stringify(written);
  for (const argument of [args[1]['path'], args[1]['command']]) {
    if (typeof argument === 'string') expect(serialized).not.toContain(JSON.stringify(argument));
  }
  if (basis === 'pre-effect-evidence') expect(written[0]?.['reasonCode']).toBe('AGENT_TOOL_PRE_EFFECT_AUDIT_UNAVAILABLE');
  return result;
}

it.skipIf(process.platform !== 'linux')('WER-A direct edit uncertainty requires the outer record', async () => {
  const f = await toolProducer([rule('file-write', 'operation', ['workspace.file.write'], 'allow')]);
  const edits = createAgentFileEdits({ ...f, area: projectEditArea(await createWorkspaceScope(f.project)) });
  const target = vi.spyOn(WorkspaceFileTarget.prototype, 'apply').mockRejectedValue(new EffectTargetError('EFFECT_TARGET_UNKNOWN'));
  const record = vi.spyOn(SqliteEffectJournal.prototype, 'saveEffect');
  try {
    const apply = (path: string, index: number) => edits.apply('write_file', { path, content: 'fixture' }, { round: 1, index }, refuseRequiredApproval);
    const recorded = await apply('first.txt', 0);
    record.mockRejectedValueOnce(new EffectError('EFFECT_OUTCOME_UNKNOWN', { cause: new Error('fixture journal unavailable') }));
    const unrecorded = await apply('second.txt', 1);
    expect(target).toHaveBeenCalledTimes(2);
    expect(f.rows('SELECT state FROM effect_intents ORDER BY rowid')).toEqual([{ state: 'unknown' }, { state: 'claimed' }]);
    expect([recorded.status, unrecorded.status]).toEqual(['error', 'error']);
    expect([toolErrorClass(recorded), toolErrorClass(unrecorded)]).toEqual(['ordinary', 'uncertain']);
  } finally { record.mockRestore(); target.mockRestore(); }
});

describe.skipIf(process.platform !== 'linux')('permission modes through the runtime service (T-L4 slice 4a)', () => {
  it('lowers an eligible require-approval on an ordinary edit in auto-edit and full-auto, with one audit event each; ask still shows the card', async () => {
    const f = await modeRuntime({ ...HOST, grants: edit('require-approval', 'allow', { tool: true }), mode: 'ask' });
    const asked = await callCheckingRefusal(f, 'tool-approval', 'edit_file', setA(2));
    expect(asked).toMatchObject({ card: true, status: 'denied' });
    let expected = 1;
    for (const mode of ['auto-edit', 'full-auto'] as const) {
      await f.writeAuthority(edit('require-approval', 'allow', { tool: true }), mode, mode);
      const silent = await callCheckingRefusal(f, null, 'edit_file', setA(++expected));
      expect(silent).toMatchObject({ card: false, status: 'ok' });
      expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe(`export const a = ${expected};\n`);
    }
    const events = f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary');
    expect(events).toHaveLength(2);
    expect(events.map(record => record.event.subject)).toEqual([
      // MODES-3: a bindings v2 `auto-edit` entry reads as standart (the audit names the mode it ran in); v2 `ask` still shows the card.
      expect.objectContaining({ kind: 'permission-mode', mode: 'standart', cell: 'edit-non-floor', tool: { name: 'edit_file', version: 1 },
        grants: { company: 'edit-tools', person: 'me-mode' }, decision: { previous: 'require-approval', next: 'allow' }, summary: { kind: 'edit', path: 'src/a.ts' } }),
      expect.objectContaining({ mode: 'full-auto', cell: 'edit-non-floor' })]);
    expect(events[0]!.event).toMatchObject({ principal: me[0], policyRevision: 'p-auto-edit+b-auto-edit' });
    expect(events[0]!.event.subject.call).toMatchObject({ round: 1, index: 0, callId: 'call_1' });
    // The audit event precedes the effect it admits: one event per settled write, none for the carded call.
    expect(f.rows("SELECT state FROM effect_intents WHERE target_kind='workspace-file'")).toEqual([{ state: 'settled' }, { state: 'settled' }]);
    // D1 (owner 245, 245a): the same grants in full auto, but with the worker registry configured (a plan port) and direct work closed (owner 379, `terminal.directWork: false`): the chat offers no change tool, so a
    // write_file call runs nothing and writes nothing (no card, no effect intent).
    const routed = await modeRuntime({ ...HOST, grants: edit('require-approval', 'allow', { tool: true }), mode: 'full-auto', directWork: false, planWork: (async () => { throw new Error('unused'); }) as never });
    // A7 walk: the terminal's session note at the end of the person's message is model-facing; the /do next step names only what the person typed.
    const refused = await routed.call('write_file', { path: 'src/routed.ts', content: 'export const routed = 1;\n' }, 'deny',
      { content: `go${ACTIVE_WORK_NOTE_MARK}(written by the terminal, not by the person; descriptive only) ---\n- Run r "old": running, 5s` });
    // The OpenAI-chat adapter rejects a call to an undeclared tool as an invalid response before the loop (the loop's own AGENT_TOOL_NOT_OFFERED is the next line of defence).
    expect(refused).toMatchObject({ card: false, result: { finish: 'error', toolCalls: 0 } }); expect(String((refused.result as { note: string }).note)).toContain('No tool call ran');
    // F-R1: a refused routed turn is never a dead end: after its cause, one next step names /do with the person's request, on its own line.
    expect(String((refused.result as { note: string }).note)).toMatch(/No tool call ran\.?\nTo plan it as a worker task, run:\n\/do go$/u);
    await expect(readFile(join(routed.project, 'src/routed.ts'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(routed.rows("SELECT state FROM effect_intents WHERE target_kind='workspace-file'")).toEqual([]);
    // Owner decision 2026-12-19 (narrows F-R1): a provider that cannot be reached names its own step and no /do step (/do needs the same model).
    await routed.stopModel(); const down = String(((await routed.call('write_file', { path: 'src/down.ts', content: '' }, 'deny')).result as { note?: string }).note ?? '');
    expect(down).toContain('could not be reached'); expect(down).not.toContain('/do');
  }, 90_000);

  it('never lowers a require-approval the company did not mark mode-eligible, nor lets a second allow grant pass it (M6, M7)', async () => {
    const f = await modeRuntime({ ...HOST, grants: [...edit('require-approval', 'allow'), rule('edit-allow', 'agent-tool', ['edit_file'], 'allow')], mode: 'full-auto' });
    expect(await callCheckingRefusal(f, 'tool-approval', 'edit_file', setA(2))).toMatchObject({ card: true, status: 'denied' });
    // Operation side required but not eligible, tool side eligible: the stricter side is not eligible → card.
    await f.writeAuthority(edit('require-approval', 'require-approval', { tool: true }), 'full-auto', 'r2');
    expect(await callCheckingRefusal(f, 'tool-approval', 'edit_file', setA(2))).toMatchObject({ card: true, status: 'denied' });
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary')).toEqual([]);
  }, 60_000);

  it('answers a denied tool or operation as denied in every mode: no card, no relaxation event, no effect (M2)', async () => {
    const f = await modeRuntime({ ...HOST, grants: edit('deny', 'require-approval', { op: true }), mode: 'ask' });
    for (const mode of MODES) {
      await f.writeAuthority(edit('deny', 'require-approval', { op: true }), mode, `tool-${mode}`);
      expect(await callCheckingRefusal(f, 'agent-tool-policy', 'edit_file', setA(2))).toMatchObject({ card: false, status: 'denied' });
      await f.writeAuthority(edit('require-approval', 'deny', { tool: true }), mode, `op-${mode}`);
      expect(await callCheckingRefusal(f, 'agent-tool-policy', 'edit_file', setA(2))).toMatchObject({ card: false, status: 'denied' });
    }
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary')).toEqual([]);
    expect(f.rows('SELECT * FROM effect_intents')).toEqual([]);
    // S5 D1 also seals each refusal in that turn's one `policy-turn` record. The policy question answers tool and operation denies before planning.
    expect(f.policyTurns().map(turn => turn.refused.calls.map(call => [call['decision'], call['stage']]))).toEqual(MODES.flatMap(() => [[['deny', 'policy']], [['deny', 'policy']]]));
  }, 90_000);

  it('asks for a floor path in every mode, with an allow grant and with an eligible require-approval (M1)', async () => {
    const f = await modeRuntime({ ...HOST, grants: edit('allow', 'allow'), mode: 'ask' });
    for (const grants of [edit('allow', 'allow'), edit('require-approval', 'require-approval', { tool: true, op: true })]) {
      for (const mode of MODES) {
        await f.writeAuthority(grants, mode, `${mode}-${grants[0]!.effect}`);
        expect(await callCheckingRefusal(f, 'tool-approval', 'write_file', { path: 'package.json', content: '{}\n' })).toMatchObject({ card: true, status: 'denied' });
      }
    }
    await expect(readFile(join(f.project, 'package.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary')).toEqual([]);
  }, 90_000);

  it('keeps a silent allow silent in every mode: no event, one summary count per call (q5)', async () => {
    const f = await modeRuntime({ ...HOST, grants: [...shell('allow', 'allow'), ...edit('allow', 'allow')], mode: 'ask' });
    for (const mode of MODES) {
      await f.writeAuthority([...shell('allow', 'allow'), ...edit('allow', 'allow')], mode, mode);
      expect(await f.call('run_shell', { command: 'cat src/a.ts' })).toMatchObject({ card: false, status: 'ok' });
    }
    expect(await f.call('write_file', { path: 'src/b.ts', content: 'export {};\n' })).toMatchObject({ card: false, status: 'ok' });
    expect(f.audit()).toEqual([]);
    expect(f.counters()).toEqual({ 'agent-tool.silent.shell': 3, 'agent-tool.silent.edit': 1 });
    // S5 D1 (q5 changed in this scope): each silent allow is also named, by tool and argument digest, in its turn's `policy-turn` record.
    expect(f.policyTurns().map(turn => [turn.refused.count, turn.allowed.calls.map(call => [(call['tool'] as { name: string }).name, call['cell']])]))
      .toEqual([[0, [['run_shell', 'shell-read-none']]], [0, [['run_shell', 'shell-read-none']]], [0, [['run_shell', 'shell-read-none']]], [0, [['write_file', 'edit']]]]);
  }, 90_000);

  it('asks in full-auto for low, destructive and always-ask commands, and for an eligible read tool (M5)', async () => {
    const f = await modeRuntime({ ...HOST, grants: [...shell('require-approval', 'require-approval', { tool: true, op: true }),
      rule('read', 'agent-tool', ['read_file'], 'require-approval', true)], mode: 'full-auto' });
    for (const command of ['find .', 'rg a', 'git show HEAD:.env', 'rm -rf src', 'git reset --hard', 'python3 -c 1', 'sudo true', 'npm install left-pad',
      'curl http://127.0.0.1:9/', 'touch a | cat', 'touch $HOME/x', 'rm src/a.ts']) {
      expect({ command, ...(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command })) }).toMatchObject({ command, card: true, status: 'denied' });
    }
    expect(await callCheckingRefusal(f, 'tool-approval', 'read_file', { path: 'src/a.ts' })).toMatchObject({ card: true, status: 'denied' });
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary')).toEqual([]);
  }, 120_000);

  it('runs a narrow mutating command silently only in full-auto, with one audit event; auto-edit and ask show the card (q1)', async () => {
    const f = await modeRuntime({ ...HOST, grants: shell('require-approval', 'allow', { tool: true }), mode: 'auto-edit' });
    expect(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'touch made.txt' })).toMatchObject({ card: true, status: 'denied' });
    await f.writeAuthority(shell('require-approval', 'allow', { tool: true }), 'ask', 'ask');
    expect(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'touch made.txt' })).toMatchObject({ card: true, status: 'denied' });
    await expect(readFile(join(f.project, 'made.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await f.writeAuthority(shell('require-approval', 'allow', { tool: true }), 'full-auto', 'full');
    expect(await callCheckingRefusal(f, null, 'run_shell', { command: 'cp src/a.ts out.ts' })).toMatchObject({ card: false, status: 'ok' });
    expect(await readFile(join(f.project, 'out.ts'), 'utf8')).toBe('export const a = 1;\n');
    // A narrow command whose target is on the write floor is not narrow.
    expect(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'touch package.json' })).toMatchObject({ card: true, status: 'denied' });
    const events = f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary');
    expect(events.map(record => record.event.subject)).toEqual([expect.objectContaining({ mode: 'full-auto', cell: 'shell-modify',
      summary: { kind: 'shell', head: 'cp src/a.ts out.ts', argsDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) } })]);
  }, 90_000);

  it('asks for a compound command in full-auto: an earlier part must not turn a later target into a floor path (Astra 2133)', async () => {
    const f = await modeRuntime({ ...HOST, grants: [rule('shell-tool', 'agent-tool', ['run_shell'], 'require-approval', true), rule('shell-run', 'operation', ['host.shell.run'], 'allow')],
      mode: 'full-auto' });
    await writeFile(join(f.project, 'package.json'), '{"scripts":{"preinstall":"echo floor"}}\n');
    // Astra's case: `mkdir out` makes the copy target a directory, so `cp` would write `out/package.json` (write floor `**/package.json`).
    expect(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'mkdir out && cp package.json out' })).toMatchObject({ card: true, status: 'denied' });
    // A harmless compound asks too: the narrow set is one simple command (no `&&`, `;`, `||`, pipe).
    expect(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'mkdir out && cp src/a.ts out/a.ts' })).toMatchObject({ card: true, status: 'denied' });
    await expect(stat(join(f.project, 'out'))).rejects.toMatchObject({ code: 'ENOENT' });
    // A directory that exists already is not a narrow target: `cp` would write into it under a path nobody checked.
    await mkdir(join(f.project, 'out'));
    expect(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'cp package.json out' })).toMatchObject({ card: true, status: 'denied' });
    expect(await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'mv src/a.ts out' })).toMatchObject({ card: true, status: 'denied' });
    expect(await readdir(join(f.project, 'out'))).toEqual([]);
    expect(await readFile(join(f.project, 'package.json'), 'utf8')).toBe('{"scripts":{"preinstall":"echo floor"}}\n');
    expect(f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary')).toEqual([]);
    expect(f.rows("SELECT state FROM effect_intents WHERE target_kind='host-shell'")).toEqual([]);
  }, 90_000);

  it('Astra 2134 R1 repro: compound narrow commands must not bypass the package manifest write floor', async () => {
    const f = await modeRuntime({ ...HOST, grants: [rule('shell-tool', 'agent-tool', ['run_shell'], 'require-approval', true), rule('shell-run', 'operation', ['host.shell.run'], 'allow')], mode: 'full-auto' });
    await writeFile(join(f.project, 'package.json'), '{"scripts":{"preinstall":"echo floor"}}\n');
    const result = await callCheckingRefusal(f, 'tool-approval', 'run_shell', { command: 'mkdir out && cp package.json out' });
    const content = await readFile(join(f.project, 'out/package.json'), 'utf8').catch(() => null);
    expect(result.card).toBe(true);
    expect(content).toBeNull();
    expect(f.audit().filter(row => row.event.subject.kind !== 'access-refusal-summary')).toEqual([]);
  }, 60_000);

  it('runs nothing when the audit event cannot be written: the relaxation is not applied (M3)', async () => {
    const f = await modeRuntime({ ...HOST, grants: [...edit('require-approval', 'allow', { tool: true }), ...shell('require-approval', 'allow', { tool: true })], mode: 'full-auto' });
    f.exec("CREATE TRIGGER audit_refuses BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT,'unavailable'); END;");
    const edited = await f.call('edit_file', setA(2));
    expect(edited).toMatchObject({ card: false, status: 'error' });
    expect(edited.text).toContain('audit-unavailable');
    expect((await f.call('run_shell', { command: 'touch made.txt' })).text).toContain('audit-unavailable');
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    await expect(readFile(join(f.project, 'made.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.rows('SELECT * FROM effect_intents')).toEqual([]);
    expect(f.audit()).toEqual([]);
    f.exec("DROP TRIGGER audit_refuses; CREATE TRIGGER mode_evidence_refuses BEFORE INSERT ON audit_events WHEN NEW.kind = 'permission-mode' BEGIN SELECT RAISE(ABORT,'unavailable'); END;");
    const selective = await callCheckingRefusal(f, 'pre-effect-evidence', 'edit_file', setA(2));
    expect(selective).toMatchObject({ card: false, status: 'error', text: expect.stringContaining('audit-unavailable') });
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(f.rows('SELECT * FROM effect_intents')).toEqual([]);
  }, 60_000);

  it('C-2 exposes a failed policy-turn audit in the result note while keeping the denied effect denied', async () => {
    const f = await modeRuntime({ ...HOST, grants: edit('deny', 'allow'), mode: 'ask' });
    f.exec("CREATE TRIGGER refuse_policy_turn BEFORE INSERT ON audit_events WHEN NEW.kind = 'policy-turn' BEGIN SELECT RAISE(ABORT,'unavailable'); END;");
    const result = await f.call('write_file', { path: 'src/a.ts', content: 'changed' });
    expect(result.status).toBe('denied');
    expect(result.result).toMatchObject({ note: expect.stringContaining('policy-turn') });
    expect(f.policyTurns()).toEqual([]);
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).not.toBe('changed');
}, 30_000);

  it('seals verified policy, approval and floor refusals separately from ordinary invalid arguments', async () => {
    const f = await modeRuntime({ ...HOST, dataRoot: '.deckent/live-data', grants: edit('deny', 'allow'), mode: 'ask' });
    expect((await f.call('write_file', { path: 'hidden-target.txt', content: 'private argument' })).status).toBe('denied');
    await f.writeAuthority(edit('require-approval', 'allow'), 'ask', 'r4-approval');
    expect((await f.call('write_file', { path: 'hidden-target.txt', content: 'private argument' })).status).toBe('denied');
    expect((await f.call('write_file', {})).status).toBe('invalid-arguments');
    await f.writeAuthority([...edit('allow', 'allow'), ...shell('allow', 'allow')], 'ask', 'r4-local-floors');
    expect((await f.call('write_file', { path: '.env', content: 'private argument' })).text).toContain('error=denied');
    expect((await f.call('run_shell', { command: 'cat .deckent/live-data/state/ledger.db' })).text).toContain('PRODUCT_STATE_PROTECTED');
    expect((await f.call('unoffered_name', {})).status).toBeNull();
    const rows = f.rows("SELECT record FROM audit_events WHERE kind='access-refusal-summary' ORDER BY sequence");
    expect(rows.map(row => JSON.parse(String((row as { record: string }).record)).event.subject)).toEqual([
      expect.objectContaining({ evidenceBasis: 'agent-tool-policy', reasonCode: 'AGENT_TOOL_POLICY_DENIED', count: 1 }),
      expect.objectContaining({ evidenceBasis: 'tool-approval', reasonCode: 'AGENT_TOOL_APPROVAL_DECLINED', count: 1 }),
      expect.objectContaining({ evidenceBasis: 'workspace-edit-guard', reasonCode: 'denied', count: 1 }),
      expect.objectContaining({ evidenceBasis: 'shell-local-guard', reasonCode: 'PRODUCT_STATE_PROTECTED', count: 1 }),
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/hidden-target|private argument|unoffered_name|ledger\.db|\.env/u);
    expect(f.rows('SELECT * FROM effect_intents')).toEqual([]);
  }, 60_000);
});
