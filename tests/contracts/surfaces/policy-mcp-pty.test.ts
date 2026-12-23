import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';
import { personMarkersUnset } from '../support/person-env.js'; // Q1: the person at these PTYs carries no runner AI/CI marker
import { FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, firstRunPolicyTemplate, getPolicyVocabulary, installationOwnerPermissions } from '#domain/index.js';
import { clearConfigCache } from '#platform/index.js';
import { inspectConfiguredDecisionDelegations, inspectConfiguredMcpCapabilities } from '#composition/core/approvals/index.js';
import { me, runtime } from '../support/mcp-capability-harness.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';

const DRIVER = String.raw`
import fcntl, json, os, pty, select, struct, sys, termios, time
steps = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[3], sys.argv[3:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, int(sys.argv[2]), 0, 0))
out = b''
frames = []
def read_for(seconds):
    global out
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try: chunk = os.read(fd, 65536)
            except OSError: return False
            if not chunk: return False
            out += chunk
    return True
for wait, send, label in steps:
    mark = len(out)
    deadline = time.time() + 20
    while wait.encode() not in out[mark if label.startswith('+') else 0:]:
        if time.time() > deadline or not read_for(0.1):
            try: os.kill(pid, 9)
            except ProcessLookupError: pass
            sys.stdout.write(json.dumps({'timeout': wait, 'output': out.decode('utf8', 'replace'), 'frames': frames})); sys.exit(3)
    read_for(0.4)
    frames.append([label, out.decode('utf8', 'replace')])
    # send is a list of whole keys here (one write each, escape sequences intact).
    for char in send:
        os.write(fd, char.encode()); time.sleep(0.06)
os.write(fd, b'\x03'); time.sleep(0.2); os.write(fd, b'\x03')
deadline = time.time() + 15
status = None
while status is None and time.time() < deadline:
    read_for(0.1)
    finished, code = os.waitpid(pid, os.WNOHANG)
    if finished: status = os.waitstatus_to_exitcode(code)
if status is None:
    os.kill(pid, 9); status = 'killed'
sys.stdout.write(json.dumps({'status': status, 'output': out.decode('utf8', 'replace'), 'frames': frames}))
`;
const fixturePath = resolve('tests/contracts/surfaces/policy-mcp-pty.fixture.mjs');
const DOWN = '\u001b[B', ESC = '\u001b', ENTER = '\r';
const ANY_COLOR = new RegExp(`${ESC}\\[(?:\\d+;)*(?:3[0-7]|38;)\\d*m`, 'u');
const COLOR_256 = new RegExp(`${ESC}\\[(?:\\d+;)*38;5;\\d+m`, 'u');
const words = {
  en: { scope: 'Choose an existing scope', groups: 'Capability groups', group: 'Spending', action: 'Grant this group',
    applied: 'Applied through policy administration', granted: 'Group granted', none: 'No group grant' },
  tr: { scope: 'Mevcut kapsamı seçin', groups: 'Yetki grupları', group: 'Harcama', action: 'Bu gruba izin ver',
    applied: 'Politika yönetimi', granted: 'Grup izni var', none: 'Grup izni yok' },
};
describe.skipIf(process.platform !== 'linux')('MCP permissions on the real Workline PTY and governed composition', () => {
  for (const [locale, width, color] of [['en', 100, false], ['tr', 100, false], ['tr', 100, true], ['en', 40, false]] as const) {
    it(`${locale}, ${width} columns, ${color ? 'theme colours' : 'NO_COLOR'}: slash selection, exact preview, grant and revoke without text fields`, async () => {
      const f = await runtime(), w = words[locale];
      const template = firstRunPolicyTemplate({ scopeId: 'scope', principal: me[0]!, readToolNames: ['read_file'], scratchToolNames: ['scratch_write'],
        scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['write_file'], writeOperationId: 'workspace.file.write',
        shellOperationId: 'host.shell.run', proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
      await writeFile(join(f.data, 'policy.json'), JSON.stringify({ ...template.policy,
        roles: [{ id: 'owner', permissions: installationOwnerPermissions(getPolicyVocabulary().resources.map(resource => resource.kind)) }] }), { mode: 0o600 });
      await writeFile(join(f.data, 'bindings.json'), JSON.stringify({ ...template.bindings,
        bindings: [{ id: 'owner', principals: me, roles: ['owner'], scopes: 'all' }] }), { mode: 0o600 });
      const configPath = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(configPath, 'utf8'));
      delete config.provider_spending; await writeFile(configPath, JSON.stringify(config)); clearConfigCache();
      const steps = [
        ['READY', [...'/policy', ENTER], 'start'],
        ['> scope', [ENTER], '+scopes'],
        [w.groups, [DOWN, DOWN, DOWN, DOWN, ENTER], '+groups'],
        [w.action, [ENTER], '+action'],
        ['mcp-cap-', ['ignored-text', '\u001b[6~', '\u001b[5~', ENTER], '+grant preview'],
        [w.groups, [DOWN, DOWN, DOWN, DOWN], '+granted groups'],
        [w.granted, [ENTER], '+grant state'],
        [w.action, [DOWN, ENTER], '+revoke action'],
        ['mcp-cap-', [ENTER], '+revoke preview'],
        [w.groups, [DOWN, DOWN, DOWN, DOWN], '+revoked groups'],
        [w.none, [ESC, ESC], '+revoked state'],
        ['READY', [], '+closed'],
      ];
      const env = { ...process.env, ...f.env, TERM: 'xterm-256color', ...(color ? { FORCE_COLOR: '3', NO_COLOR: '' } : { NO_COLOR: '1', FORCE_COLOR: '' }), ...personMarkersUnset() }; // Q1: the person's terminal
      const result = await promisify(execFile)('python3', ['-c', DRIVER, JSON.stringify(steps), String(width), process.execPath, fixturePath, locale, f.project, color ? 'ansi256' : 'none'],
        { env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }).catch(error => ({ stdout: String(error.stdout ?? '') }));
      const value = JSON.parse(result.stdout) as { timeout?: string; output: string; frames: [string, string][] };
      expect(value.timeout, value.output.slice(-3000)).toBeUndefined();
      const text = stripVTControlCharacters(value.output).replace(/\r/gu, '');
      expect(text).not.toMatch(/ERR:|TypeError|Error:/u);
      // U2-S6b: `spend` v2 previews only inspect and audit; budget revision and reconcile stay with the person (U1U2 §3, Q-SPEND).
      expect(text).toContain('provider-spend-account'); expect(text).toContain('inspect, audit'); expect(text).not.toMatch(/\b(?:budget-revision|reconcile)\b/u);
      expect(text).toContain('> ' + w.group);
      const lines = text.split('\n'), borders: string[] = [];
      for (let index = 1; index < lines.length; index++) {
        if (!lines[index]!.includes(locale === 'tr' ? 'MCP izinleri' : 'MCP permissions') || !lines[index - 1]!.startsWith('╭')) continue;
        borders.push(lines[index - 1]!);
        for (let next = index; next < lines.length; next++) { borders.push(lines[next]!); if (lines[next]!.startsWith('╰')) break; }
      }
      expect(borders.some(line => line.startsWith('╭'))).toBe(true);
      expect(Math.max(...borders.map(line => Array.from(line).length))).toBeLessThanOrEqual(Math.min(width, 80));
      if (!color) expect(value.output).not.toMatch(ANY_COLOR);
      else expect(value.output).toMatch(COLOR_256);
      const current = await inspectConfiguredMcpCapabilities(f.project, 'scope', { env: f.env });
      expect(current.groups.find(group => group.group.id === 'spend')).toMatchObject({ managed: 'none', effective: 'denied' });
      const changes = f.rows('SELECT record FROM audit_events').map(row => JSON.parse(String(row['record'])))
        .filter(row => row.event.subject.kind === 'authority-change'); expect(changes).toHaveLength(2);
      const directory = process.env['DECKENT_MCP_GRANT_FRAMES'];
      if (directory) { await mkdir(directory, { recursive: true }); await writeFile(join(directory, `${locale}-${width}-${color}.txt`), text); }
    }, 120_000);
  }
});

// Requires a fresh product build. Kept with the existing PTY driver to exercise the real Workline and authority composition.
describe.skipIf(process.platform !== 'linux')('AI delegation in /policy', () => {
  for (const locale of ['en', 'tr'] as const) it(`${locale}: Enter cancels, y grants and revokes through witnessed audited administration`, async () => {
    const f = await runtime(), w = words[locale];
    const template = firstRunPolicyTemplate({ scopeId: 'scope', principal: me[0]!, readToolNames: ['read_file'], scratchToolNames: ['scratch_write'],
      scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['write_file'], writeOperationId: 'workspace.file.write',
      shellOperationId: 'host.shell.run', proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
    await writeFile(join(f.data, 'policy.json'), JSON.stringify({ ...template.policy,
      roles: [{ id: 'owner', permissions: installationOwnerPermissions(getPolicyVocabulary().resources.map(resource => resource.kind)) }] }), { mode: 0o600 });
    await writeFile(join(f.data, 'bindings.json'), JSON.stringify({ ...template.bindings,
      bindings: [{ id: 'owner', principals: me, roles: ['owner'], scopes: 'all' }] }), { mode: 0o600 });
    const title = locale === 'tr' ? 'Yapay zekâya devir' : 'AI delegation', keys = locale === 'tr' ? 'y: onayla' : 'y: confirm', grantAction = locale === 'tr' ? 'Bu adımı devret' : 'Delegate this step';
    // alpha.64 (owner S6): the AI proposals row, after the groups: off removes exactly the v20 rules (`--rollback`), on restores only them, both governed.
    const ai = locale === 'tr' ? { row: 'Yapay zekâ önerileri', on: 'açık', off: 'kapalı', offCard: 'Kapat: şu kuralları', onCard: 'Aç: yalnız şu kuralları' }
      : { row: 'AI proposals', on: 'on', off: 'off', offCard: 'Turn off: removes these rules', onCard: 'Turn on: adds only these rules' };
    const steps = [
      ['READY', [...'/policy', ENTER], 'start'], ['> scope', [ENTER], '+scopes'],
      // Nine capability groups (S4 added `memory`, S7 `agents`) and the AI proposals row sit above the AI delegation entry; the opt-in `dogfood-worker`
      // group is not listed unless held or named in policy.mcp.optInGroups (alpha.56 U5-S2, d3fca0899).
      [w.groups, Array.from({ length: 9 }, () => DOWN), '+groups'], [`${ai.row} · ${ai.on}`, [ENTER], '+ai row'], [w.action, [DOWN, ENTER], '+ai off action'],
      [ai.offCard, [ESC], '+ai off decline'], [w.groups, Array.from({ length: 9 }, () => DOWN), '+groups after decline'],
      [`${ai.row} · ${ai.on}`, [ENTER], '+ai still on'], [w.action, [DOWN, ENTER], '+ai off again'],
      [ai.offCard, [ENTER], '+ai off card'], [w.groups, Array.from({ length: 9 }, () => DOWN), '+groups after off'], [`${ai.row} · ${ai.off}`, [ENTER], '+ai row off'],
      [w.action, [ENTER], '+ai on action'], [ai.onCard, [ENTER], '+ai on card'], [w.groups, Array.from({ length: 9 }, () => DOWN), '+groups after on'],
      [`${ai.row} · ${ai.on}`, [DOWN, ENTER], '+ai row on'],
      [title, [ENTER], '+delegation list'], [grantAction, [ENTER], '+grant action'],
      [keys, [ENTER], '+default cancel'], [title, [ENTER], '+cancelled list'],
      [grantAction, [ENTER], '+grant again'], [keys, ['y'], '+grant card'],
      [title, [ENTER], '+granted list'], [grantAction, [DOWN, ENTER], '+revoke action'],
      [keys, ['y'], '+revoke card'], [title, [ESC, ESC], '+revoked list'], ['READY', [], '+closed'],
    ];
    const result = await promisify(execFile)('python3', ['-c', DRIVER, JSON.stringify(steps), '100', process.execPath, fixturePath, locale, f.project, 'none'],
      { env: { ...process.env, ...f.env, TERM: 'xterm-256color', NO_COLOR: '1', FORCE_COLOR: '', ...personMarkersUnset() }, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })
      .catch(error => ({ stdout: String(error.stdout ?? '') }));
    const value = JSON.parse(result.stdout) as { timeout?: string; output: string; frames: [string, string][] };
    expect(value.timeout, value.output.slice(-3000)).toBeUndefined();
    const text = stripVTControlCharacters(value.output);
    expect(text).not.toMatch(/ERR:|TypeError|Error:/u);
    const offFrame = value.frames.find(([label]) => label === '+ai off decline')![1];
    const offScreen = terminalBuffers(offFrame, 100, 40).text;
    const affected = locale === 'en' ? 'Also named explicitly (1):' : 'Ayrıca adıyla belirtilen kapsamlar (1):';
    expect(offScreen).toContain(affected);
    expect(offScreen).not.toContain(locale === 'en' ? 'Affected scopes (1), full list:' : 'Etkilenen kapsamlar (1), tam liste:');
    expect(offScreen).toContain(locale === 'en' ? 'All scopes' : 'Tüm kapsamlar');
    expect(offScreen).not.toContain('"*"');
    for (const shown of ['"scope"']) {
      const line = offScreen.split('\n').find(line => line.includes(shown));
      expect(line, shown).toBeDefined(); expect(line!.match(/".*"/u)?.[0]).toBe(shown);
    }
    expect(offScreen.indexOf(affected)).toBeLessThan(offScreen.indexOf(ai.offCard));
    const view = await inspectConfiguredDecisionDelegations(f.project, { schemaVersion: 1, scopeId: 'scope' }, { env: f.env });
    expect(view.steps[0]).toMatchObject({ step: { id: 'run-resume' }, managed: 'none', effective: 'denied' });
    const changes = f.rows('SELECT record FROM audit_events').map(row => JSON.parse(String(row['record'])))
      .filter(row => row.event.subject.kind === 'authority-change');
    expect(changes).toHaveLength(4); // the AI proposals off and on, then the delegation grant and revoke
    for (const row of changes) expect(row.event.subject.decider).toEqual(me[0]);
    const grants = JSON.parse(await readFile(join(f.data, 'policy.json'), 'utf8')).grants as { id: string }[];
    const proposalIds: readonly string[] = FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, executionIds: readonly string[] = FIRST_RUN_CURRENT_UPGRADE_RULE_IDS;
    expect(grants.filter(rule => proposalIds.includes(rule.id))).toEqual(template.policy.grants.filter(rule => proposalIds.includes(rule.id)));
    expect(grants.filter(rule => executionIds.includes(rule.id))).toEqual(template.policy.grants.filter(rule => executionIds.includes(rule.id)));
    for (const id of proposalIds) expect(text).toContain(id); // the off card names only the v20 rules it removes
    for (const id of executionIds) expect(text).not.toContain(id); // the v20 toggle never offers to revoke v21 execution
    const directory = process.env['DECKENT_MCP_GRANT_FRAMES'];
    if (directory) { await mkdir(directory, { recursive: true }); await writeFile(join(directory, `delegation-${locale}.txt`), text); }
  }, 120_000);
});


// One real CLI session per test: together they exceeded one test's time limit on a slow hosted runner.
it.skipIf(process.platform !== 'linux').each((['en', 'tr'] as const).flatMap(locale => ['scope,west', 'scope\u202eabc', 'scope\u200babc', '*'].map(scopeId => ({ locale, scopeId, name: JSON.stringify(scopeId).replace(/[\u202e\u200b]/gu, mark => `\\u${mark.charCodeAt(0).toString(16)}`) }))))(
  '3286 F4: the real /policy decision window distinguishes comma, bidi and zero-width scope ids ($locale $name)', async ({ locale, scopeId }) => {
  const f = await runtime();
  const template = firstRunPolicyTemplate({ scopeId, principal: me[0]!, readToolNames: ['read_file'], scratchToolNames: ['scratch_write'],
    scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['write_file'], writeOperationId: 'workspace.file.write',
    shellOperationId: 'host.shell.run', proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
  await writeFile(join(f.data, 'policy.json'), JSON.stringify({ ...template.policy,
    roles: [{ id: 'owner', permissions: installationOwnerPermissions(getPolicyVocabulary().resources.map(resource => resource.kind)) }] }), { mode: 0o600 });
  await writeFile(join(f.data, 'bindings.json'), JSON.stringify({ ...template.bindings,
    bindings: [{ id: 'owner', principals: me, roles: ['owner'], scopes: [scopeId] }] }), { mode: 0o600 });
  const configPath = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(configPath, 'utf8'));
  config.cancellationRuntime.scopeIds = [scopeId]; await writeFile(configPath, JSON.stringify(config)); clearConfigCache();
  const ai = locale === 'en' ? 'AI proposals' : 'Yapay zekâ önerileri', off = locale === 'en' ? 'Turn off: removes these rules' : 'Kapat: şu kuralları';
  const steps = [['READY', [...'/policy', ENTER], 'start'], [scopeId === '*' ? '> *' : '> scope', [ENTER], '+scopes'],
    [words[locale].groups, Array.from({ length: 9 }, () => DOWN), '+groups'], [ai, [ENTER], '+ai'],
    [words[locale].action, [DOWN, ENTER], '+action'], [off, [ESC, ESC, ESC], '+decision']];
  const result = await promisify(execFile)('python3', ['-c', DRIVER, JSON.stringify(steps), '100', process.execPath, fixturePath, locale, f.project, 'none', scopeId],
    { env: { ...process.env, ...f.env, TERM: 'xterm-256color', NO_COLOR: '1', FORCE_COLOR: '', ...personMarkersUnset() }, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })
    .catch(error => ({ stdout: String(error.stdout ?? '') }));
  const value = JSON.parse(result.stdout) as { timeout?: string; output: string; frames: [string, string][] };
  expect(value.timeout, value.output.slice(-3000)).toBeUndefined();
  const frame = value.frames.find(([label]) => label === '+decision')![1], screen = terminalBuffers(frame, 100, 40).text;
  const shown = JSON.stringify(scopeId).replace(/\u202e/gu, '\\u202e').replace(/\u200b/gu, '\\u200b');
  expect(screen).toContain(locale === 'en' ? 'All scopes' : 'Tüm kapsamlar');
  if (scopeId !== '*') expect(screen).not.toContain('"*"');
  for (const record of [shown]) {
    const line = screen.split('\n').find(line => line.includes(record));
    expect(line, screen).toBeDefined(); expect(line!.match(/".*"/u)?.[0]).toBe(record);
  }
  expect(screen).not.toMatch(/[\u202e\u200b]/u);
  expect(screen.indexOf(shown)).toBeLessThan(screen.indexOf(off));
  expect(JSON.parse(await readFile(join(f.data, 'policy.json'), 'utf8')).grants).toEqual(template.policy.grants);
  expect(f.rows('SELECT record FROM audit_events').map(row => JSON.parse(String(row['record']))).filter(row => row.event.subject.kind === 'authority-change')).toEqual([]);
}, 120_000);
