import { personalCustodyCheck } from '#surfaces/core/doctor/index.js';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerProviderConfig } from '#adapters/index.js';
import { clearConfigCache, ErrorRegistry, PACKAGE_VERSION, t } from '#platform/index.js';
import { runKernelCommand } from '#surfaces/core/cli/index.js';
import { terminalAdminPorts, type TerminalAdminContext } from '#surfaces/core/terminal-admin/index.js';
import { terminalComposerLabels, worklineLabels, slashWindowLabels } from '#surfaces/core/terminal-labels/index.js';
import { EMPTY_SESSION_USAGE, WORKLINE_SLASH_COMMANDS } from '#surfaces/core/terminal-kit/index.js';
import { infoModelText, type InfoSurfaceLabels } from '#surfaces/core/terminal-window/index.js';
import type { WorklineProps } from '#surfaces/core/terminal/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { homeEnv } from '../support/host-platform.js';
import { createProviderSpendAccount, createProviderSpendCheckpoint } from '#engine/core/provider-spend/index.js';

// SW-1 (owner 2026-10-08): bare /help /status /usage /doctor /scope /context open information windows on the real workline. Nothing reaches the
// chat stream while they are open; on close exactly one framed system summary line stays; identities are never the primary label.
const ESC = '\u001B', DOWN = '\u001B[B';
const INSTALLATION = '7d1e2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b', PROJECT = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d', COMMIT = '3f9a2c71e4b8d0aa55c1e2f3a4b5c6d7e8f90123';
const MARK = '◆ deckent';
const roots: string[] = [], views: Array<ReturnType<typeof mountWorkline>> = [];
afterEach(async () => { for (const view of views.splice(0)) view.instance.unmount(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const count = (text: string, part: string) => text.split(part).length - 1;
async function type(view: ReturnType<typeof mountWorkline>, text: string) { for (const char of text) { view.stdin.write(char); await settle(2); } }
async function project(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dn-sw1-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true });
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'd') }, ...config }));
  return root;
}
function admin(root: string, context: TerminalAdminContext, extra: Partial<Parameters<typeof terminalAdminPorts>[0]> = {}) {
  return terminalAdminPorts({ root, scopeId: 's', installationId: INSTALLATION, projectId: PROJECT, options: { env: homeEnv(join(root, 'h')) }, locale: 'en', context,
    status: async () => 'Terminal: stdin yes', doctor: async sink => { sink.write('DOCTOR-TEXT-1\nDOCTOR-TEXT-2\n'); }, principalName: 'user-1', ...extra });
}
async function open(props: Partial<WorklineProps>) {
  const view = mountWorkline({ ...props, labels: { ...WORKLINE_TEST_LABELS, composer: { ...WORKLINE_TEST_LABELS.composer, slash: terminalComposerLabels('en').slash } } });
  views.push(view);
  await until(() => view.stdout.frame.includes('READY'), 'workline ready');
  return view;
}
const running: TerminalAdminContext = { describeRuntimeService: async () => ({ instanceId: '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b', processId: 4242, build: { sourceCommit: COMMIT } }),
  describeTerminalChatPlan: async () => ({ status: 'ready', reference: { providerId: 'claude', providerVersion: 1, modelId: 'opus-5-5', modelVersion: 1 } as never }) };
async function expectFrozenRemaining(root: string) {
  const checkpoint = createProviderSpendCheckpoint({ ...createProviderSpendAccount({ schemaVersion: 1, scopeId: 's', budgetId: 'team-budget', revision: 3, currency: 'USD', limitMinorUnits: 50000 }),
    reservedMinorUnits: 100, settledMinorUnits: 49901, settledExactMinorUnits: '49900.5', frozen: true }, 1, 0);
  const frozen = await admin(root, { inspectProviderSpendAccount: (async () => ({ schemaVersion: 2, scopeId: 's', budgetId: 'team-budget', budgetRevision: 3,
    checkpoint, audit: null, spendingHistoryIntegrity: 'not-recorded' })) as never }).info.ports.usage!({ usage: EMPTY_SESSION_USAGE });
  expect(infoModelText(frozen.model).join('\n')).toMatch(/Available after reservations[^\n]*0\.00 USD/u);
}

describe('information windows on the real workline (SW-1)', () => {
  it('help opens during startup but its selected command waits under its own name, including cancellation', async () => {
    const root = await project();
    let ready!: () => void, reads = 0;
    const info = admin(root, running).info, status = info.ports.status!;
    const view = await open({ opening: { ready: new Promise<void>(resolve => { ready = resolve; }), wait: 'OPENING-WAIT' },
      info: { ...info, ports: { ...info.ports, status: async input => { reads++; return status(input); } } } });
    const selectStatus = async () => {
      await type(view, '/help\r'); await until(() => view.stdout.frame.includes('>   /status'), 'help before readiness');
      await type(view, '\r');
    };
    await selectStatus(); await settle(60);
    expect(view.stdout.frame).toContain('OPENING-WAIT'); expect(reads).toBe(0);
    view.stdin.write('\u0003'); await until(() => view.stdout.frame.includes('READY'), 'cancel selected command');
    expect(reads).toBe(0);
    await selectStatus(); await settle(60); expect(reads).toBe(0);
    ready(); await until(() => view.stdout.frame.includes('▸ Runtime service'), 'selected command after readiness');
    expect(reads).toBe(1);
    await type(view, ESC); await until(() => view.stdout.frame.includes(MARK), 'status closes');
    await selectStatus(); await until(() => reads === 2, 'help selection once ready');
  });

  it('/status opens a window, holds the composer, and leaves exactly one system summary line on Esc', async () => {
    const root = await project();
    const view = await open({ info: admin(root, running).info });
    await type(view, '/status\r');
    await until(() => view.stdout.frame.includes('▸ Runtime service'), 'status window');
    const window = view.stdout.frame;
    expect(window).toContain('[✓ running]'); expect(window).toContain('pid 4242'); expect(window).toContain('current instance 5e6f7a8b…');
    expect(window).toContain('source commit 3f9a2c71…'); expect(window).not.toContain(COMMIT); expect(window).not.toContain(INSTALLATION);
    expect(window).toMatch(new RegExp(`│ Version +${PACKAGE_VERSION.replace(/\./gu, '\\.')} `, 'u')); expect(count(window, MARK)).toBe(0);
    // Negative: a line typed while the window is open never reaches the chat (the window owns the keyboard; Enter closes it).
    await type(view, 'hello\r');
    await until(() => view.stdout.frame.includes(MARK), 'summary line');
    await settle(40);
    const after = view.stdout.frame;
    expect(count(after, MARK)).toBe(1);
    expect(after).toContain(`${MARK} · Status: deckent is running · ${PACKAGE_VERSION}`);
    for (const body of ['▸ Runtime service', 'current instance', 'pid 4242', 'Terminal: stdin yes', 'Info:']) expect(after, body).not.toContain(body);
    expect(after).not.toMatch(/\byou\b[\s\S]*hello/u);
    await type(view, '/status\r'); await until(() => view.stdout.frame.includes('▸ Runtime service'), 'status again');
    await type(view, ESC); await until(() => count(view.stdout.frame, MARK) === 2, 'second summary');
  });

  it('/doctor draws its window before the report is read; Esc leaves it and the late report opens nothing', async () => {
    const root = await project(), report = Promise.withResolvers<void>();
    const view = await open({ info: admin(root, running, { doctorReport: async () => { await report.promise; } }).info });
    await type(view, '/doctor\r'); await until(() => view.stdout.frame.includes('Loading…'), 'window before the report');
    expect(view.stdout.frame).toContain('/doctor');
    await type(view, ESC); await until(() => !view.stdout.frame.includes('Loading…'), 'left');
    report.resolve(); await settle(60);
    expect(view.stdout.frame).not.toContain('DOCTOR-TEXT-1'); expect(count(view.stdout.frame, MARK)).toBe(0);
    await type(view, '/doctor\r'); await until(() => view.stdout.frame.includes('DOCTOR-TEXT-1'), 'report');
    expect(view.stdout.frame).not.toContain('Loading…');
  });

  it.each(['status', 'doctor', 'usage', 'scope'] as const)('/%s leaves the keyboard to the input until it is read: a line typed meanwhile is sent once, after the window', async name => {
    const root = await project(), gate = Promise.withResolvers<void>(), sent: string[] = [], { info } = admin(root, running), port = info.ports[name]!;
    const view = await open({ info: { ...info, ports: { ...info.ports, [name]: async (input: never) => { await gate.promise; return port(input); } } },
      completeTurn: async messages => { sent.push(String(messages.at(-1)!.content)); return 'REPLY'; } });
    await type(view, `/${name}\r`); await until(() => view.stdout.frame.includes('Loading…'), 'loading window'); expect(view.stdout.frame).toContain('Esc cancels');
    await type(view, 'after\r'); await until(() => view.stdout.frame.includes('• after'), 'line queued'); expect(sent).toEqual([]);
    gate.resolve(); await until(() => !view.stdout.frame.includes('Loading…'), 'data'); await settle(60);
    await type(view, 'zz'); await settle(40); expect(view.stdout.frame).not.toContain('> zz'); expect(sent).toEqual([]);
    await type(view, ESC); await until(() => sent.length === 1, 'queued line sent'); await settle(60); expect(sent).toEqual(['after']);
  });

  it('/help lists the commands by group; Enter runs the highlighted command (no typed argument), Esc leaves the help summary', async () => {
    const root = await project();
    const view = await open({ info: admin(root, running).info });
    await type(view, '/help\r');
    await until(() => view.stdout.frame.includes('>   /status'), 'help window');
    expect(view.stdout.frame).toContain('Info');
    for (const key of ['\u001b[6~', '\u001b[5~', '\u001b[F', '\u001b[H', DOWN, '\u001b[A']) {
      view.stdin.write(key); await settle(40);
      const selected = view.stdout.frame.split('\n').filter(line => /[│|] > {3}\//u.test(line));
      expect(selected.length).toBe(1); expect(selected[0]).toMatch(/> {3}\/[a-z-]+/u);
      expect(view.stdout.frame).not.toMatch(/[│|] > +(Info|Jobs|Approvals|Settings|Session) +[│|]/u);
    }
    view.stdin.write('uninstall'); await settle(40);
    await until(() => view.stdout.frame.includes('>   /uninstall'), 'type to filter');
    view.stdin.write('zzz'); await settle(40);
    expect(view.stdout.frame).toContain('No match');
    await type(view, '\r'); expect(view.stdout.frame).toContain('No match');
    view.stdin.write('\u007f\u007f\u007f'); await settle(40);
    await until(() => view.stdout.frame.includes('>   /uninstall'), 'backspace widens filter');
    await type(view, ESC); await until(() => view.stdout.frame.includes('>   /status'), 'Esc clears filter');
    await type(view, ESC);
    await until(() => view.stdout.frame.includes(`${MARK} · Help: ${WORKLINE_SLASH_COMMANDS.length} commands`), 'help summary');
    await type(view, '/help context\r'); await until(() => view.stdout.frame.includes('>   /context'), 'argument seeds the filter');
    await type(view, '\r');
    await until(() => view.stdout.frame.includes('▸ Window'), 'context window opened from help');
    await type(view, 'q');
    await until(() => view.stdout.frame.includes(`${MARK} · Context: not measured yet · 0 messages`), 'context summary');
    // The help window that ran a command leaves no line of its own: one help summary (the first Esc) and one context summary.
    expect(count(view.stdout.frame, MARK)).toBe(2);
    const tr = mountWorkline({ info: admin(root, running).info, labels: { ...worklineLabels('tr', 'TR-STATUS'), windows: slashWindowLabels('tr') } }); views.push(tr);
    await until(() => tr.stdout.frame.includes('Hazır'), 'TR ready');
    await type(tr, '/help kaldır\r');
    await until(() => tr.stdout.frame.includes('>   /uninstall'), 'localized help argument');
    expect(tr.stdout.frame).not.toContain('Terminalde argüman kullanılmaz');
    await type(tr, '\r'); await until(() => tr.stdout.frame.includes('deckent uninstall'), 'help opens existing shell-command card');
    await type(tr, ESC); await settle(50);
    await type(tr, '/kaldır \r');
    await until(() => tr.stdout.frame.includes('>   /uninstall'), 'localized unknown-command suggestion');
    expect(tr.stdout.frame).not.toContain('Yakın bir eşleşme yok');
    await type(tr, '\r'); await until(() => tr.stdout.frame.includes('deckent uninstall'), 'suggestion opens existing shell-command card');
    await type(tr, ESC);
  });

  it('/usage picks a budget from the scope configuration (no typed id or revision) and reads its account through the typed query', async () => {
    registerProviderConfig();
    const root = await project({ provider_spending: { schemaVersion: 1, budgets: [{ schemaVersion: 1, scopeId: 's', budgetId: 'team-budget', revision: 3, currency: 'USD', limitMinorUnits: 50000 }] } });
    const calls: unknown[] = [];
    const context: TerminalAdminContext = { inspectProviderSpendAccount: (async (_root: string, query: unknown) => { calls.push(query);
      return { schemaVersion: 2, scopeId: 's', budgetId: 'team-budget', budgetRevision: 3, checkpoint: null, audit: null, spendingHistoryIntegrity: 'not-recorded' }; }) as never };
    const view = await open({ info: admin(root, context).info });
    await type(view, '/usage\r');
    await until(() => view.stdout.frame.includes('› team-budget · limit 500.00 USD'), 'budget choice');
    expect(view.stdout.frame).toContain('No token usage reported yet');
    await type(view, '\r');
    await until(() => view.stdout.frame.includes('▸ Spend account · team-budget [! no snapshot]'), 'account section');
    expect(calls).toEqual([{ schemaVersion: 1, scopeId: 's', current: true }, { schemaVersion: 1, scopeId: 's', budgetId: 'team-budget', budgetRevision: 3 }]);
    await type(view, ESC);
    await until(() => view.stdout.frame.includes(`${MARK} · Usage: nothing reported yet in this conversation`), 'usage summary');
    expect(count(view.stdout.frame, MARK)).toBe(1); await expectFrozenRemaining(root);
  });

  it('/doctor groups the structured doctor report by area with chips; without it the doctor text is one section', async () => {
    const root = await project();
    const report = { schemaVersion: 2, scope: 'kernel', platform: 'linux', status: 'degraded', summary: { ok: 3, check: 1, failed: 1, untested: 0 }, host: { cpuCores: 8, totalMemMB: 16000, recommendedMaxWorkers: 4 },
      company: { companyId: 'default' }, principal: { id: 'host:1000' }, secretStore: { backend: 'core.secret-store.encrypted-file@1', status: 'ready', code: null,
        globalRoot: { path: '/tmp/h/.deckent', mode: '0700' }, personalCustody: { status: 'refused', reason: 'unsafe-root', path: '/tmp', mode: '1777', folder: 'parent' } },
      serviceConfig: 'stale', imageRefresh: { status: 'failed', reason: 'network', imageVersion: null }, installationBinding: { capability: 'supported', strength: 'machine', source: 'platform',
        filesystemIdentity: { status: 'available', kind: 'linux.ext4.statfs-fsid.v1' } },
      poolReadiness: { status: 'ready', drift: null }, shellRealm: null };
    const ports = admin(root, {}, { doctorReport: async sink => { sink.write(`${JSON.stringify({ message: 'a config warning' })}\n${JSON.stringify(report)}\n`); } });
    const view = await open({ info: ports.info });
    await type(view, '/doctor\r');
    await until(() => view.stdout.frame.includes('▸ Worker image [✗ failed]'), 'doctor window');
    const frame = view.stdout.frame;
    expect(frame).toContain('[✓ 3 ok] [! 1 check] [✗ 1 failed]'); expect(frame).toContain('▸ Secret store [✓ ok]'); expect(frame).toContain('▸ Runtime service [! check]');
    expect(frame).toContain('Memory'); expect(frame).toContain('16000 MB');
    expect(frame).toContain("deckent's workers and sandbox cannot read them; other programs running as your user can.");
    const tr = (await admin(root, {}, { locale: 'tr', doctorReport: async sink => { sink.write(JSON.stringify(report)); } }).info.ports.doctor!({ usage: EMPTY_SESSION_USAGE })).model;
    expect(infoModelText(tr).join('\n')).toContain("deckent'in işçileri ve yalıtım alanı bu anahtarları okuyamaz; sizin hesabınızla çalışan diğer programlar okuyabilir.");
    // B2: the ChatGPT sign-in custody refusal is the same row as `deckent doctor` (its folder, mode and next step), EN and TR.
    const custody = personalCustodyCheck(report.secretStore as never, 'en')!, custodyTr = personalCustodyCheck(report.secretStore as never, 'tr')!;
    expect(custody.state).toBe('warning'); expect(custody.text).toContain('/tmp (mode 1777)');
    expect(infoModelText((await ports.info.ports.doctor!({ usage: EMPTY_SESSION_USAGE })).model).join('\n')).toContain(`${custody.text} · ${custody.next}`);
    expect(infoModelText(tr).join('\n')).toContain(custodyTr.text);
    expect(frame).toContain('Filesystem identity: available (linux.ext4.statfs-fsid.v1)');
    await type(view, ESC);
    await until(() => view.stdout.frame.includes(`${MARK} · Status: needs attention · Health: 3 ok · 1 to check · 1 failed`), 'doctor summary');
    const text = (await admin(root, {}).info.ports.doctor!({ usage: EMPTY_SESSION_USAGE })).model;
    expect(infoModelText(text)).toEqual(expect.arrayContaining(['  - DOCTOR-TEXT-1', 'The structured report could not be read; this is the doctor text.']));
  });

  it('/doctor names the I-S7 pool state in words (registry present, pool not set up yet), never the raw status', async () => {
    const root = await project();
    const report = { schemaVersion: 2, scope: 'kernel', platform: 'linux', status: 'ready', host: { cpuCores: 8, totalMemMB: 16000, recommendedMaxWorkers: 4 },
      company: { companyId: 'default' }, principal: { id: 'host:1000' }, poolReadiness: { status: 'missing', code: 'RUN_POOL_REQUIRED', drift: null }, shellRealm: null };
    const ports = admin(root, {}, { doctorReport: async sink => { sink.write(`${JSON.stringify(report)}\n`); } });
    const model = (await ports.info.ports.doctor!({ usage: EMPTY_SESSION_USAGE })).model;
    const text = infoModelText(model).join('\n');
    expect(text).toContain('configured, not set up yet');
    expect(model.sections.find(section => section.title === 'Pools')?.rows).toEqual([
      expect.objectContaining({ key: 'Readiness', value: 'configured, not set up yet' }),
    ]);
    expect(text).toContain('Open /setup');
    expect(text).toContain('deckent doctor');
  });

  it('the real doctor command shares its check counts with the window when the pool is unconfigured (EN/TR)', async () => {
    const root = await project(), env = { HOME: join(root, 'h'), USERPROFILE: join(root, 'h') };
    for (const locale of ['en', 'tr'] as const) {
      let json = '', human = '';
      await runKernelCommand(['doctor', '--json', '--lang', locale], { root, env, stdout: { write: chunk => { json += chunk; } } });
      const report = JSON.parse(json.trim().split('\n').at(-1)!);
      expect(report.poolReadiness.status).toBe('unconfigured');
      expect(report.summary.check).toBeGreaterThan(0);
      const firstWorker = locale === 'en' ? 'The first worker cannot start because no worker pool is set up.'
        : 'İşçi havuzu kurulmadığı için ilk işçi başlatılamıyor.';
      const next = locale === 'en' ? 'Run deckent, then open /setup.' : 'deckent komutunu çalıştırın, ardından /setup açın.';
      expect(report.summary.checks[0]).toMatchObject({ id: 'work.firstWorker', state: 'warning', text: firstWorker, next });
      await runKernelCommand(['doctor', '--lang', locale], { root, env, stdout: { write: chunk => { human += chunk; } } });
      expect(human).toContain(t('doctor.summary.warnings', { n: report.summary.check }, locale));
      const ports = admin(root, {}, { locale, doctorReport: sink => runKernelCommand(['doctor', '--json', '--lang', locale], { root, env, stdout: sink, stderr: sink }) });
      const model = (await ports.info.ports.doctor!({ usage: EMPTY_SESSION_USAGE })).model;
      // B2: the JSON status keeps its rule, but no surface says "ready" next to a first worker that cannot start.
      const health = locale === 'en' ? 'Installation health: needs attention' : 'Kurulum sağlığı: ilgi bekliyor';
      expect(report.status).toBe('ready');
      expect(human.split('\n')[0]).toContain(health);
      expect(model.summary).toBe(`${health} · ${t('terminal.info.doctor.summary', report.summary, locale)} · ${t('terminal.info.doctor.untestedWhere', { n: report.summary.untested }, locale)}`);
      expect(model.sections.find(section => section.title === t('terminal.info.doctor.section.pools', {}, locale))?.chip?.state).toBe('warn');
      expect(human.split('\n').slice(0, 4).join('\n')).toContain(firstWorker);
      expect(infoModelText(model).slice(0, 7)).toEqual(expect.arrayContaining([firstWorker, next]));
      expect(infoModelText(model).join('\n')).not.toContain('could not be read');
    }
  });

  it('/scope shows human labels with identities muted after them, and names a part it could not read', async () => {
    const root = await project();
    const context: TerminalAdminContext = { inspectPermissionMode: async () => { throw ErrorRegistry.createError('POLICY_DENIED' as never); },
      inspectSurfaceAccess: async () => ({ binding: 'b', kinds: ['run', 'worker'] }) };
    const model = (await admin(root, context).info.ports.scope!({ usage: EMPTY_SESSION_USAGE })).model;
    const text = infoModelText(model);
    expect(text).toEqual(expect.arrayContaining(['Installation   this installation 7d1e2c3b...', 'Project        project identity 0a1b2c3d...', 'Surface access runs, workers']));
    expect(text.find(line => line.startsWith('Mode'))).toMatch(/Permission mode: not read.*POLICY_DENIED.*\[x not read\]/u);
    expect(text.join('\n')).not.toContain(INSTALLATION);
    // No row of any window starts with an identity: the key column is a word.
    for (const line of text) expect(line).not.toMatch(/^[0-9a-f]{8}/u);
  });

  it('/context opens the window from the measured turn; typed arguments of /usage keep the text answer', async () => {
    const root = await project();
    const streamTurn = async function* () {
      yield { kind: 'context' as const, round: 1, promptTokens: 4_000, windowTokens: 5_000, quality: 'provider-count' as const };
      yield { kind: 'text' as const, text: 'ok' }; yield { kind: 'done' as const, finish: 'stop' as const, note: null };
    };
    const ports = admin(root, {});
    const view = await open({ info: ports.info, inspect: ports.inspect, streamTurn: streamTurn as never, sessions: { async save() {}, async list() { return []; }, async load() { return null; } },
      labels: { ...WORKLINE_TEST_LABELS, composer: { ...WORKLINE_TEST_LABELS.composer, slash: terminalComposerLabels('en').slash } } });
    await type(view, 'go\r'); await until(() => view.stdout.frame.includes('ok'), 'turn');
    await settle(40);
    await type(view, '/context\r');
    await until(() => view.stdout.frame.includes('▸ Window [! filling up]'), 'context window');
    expect(view.stdout.frame).toContain('80%'); expect(view.stdout.frame).toContain('4,000 of 5,000 tokens'); // MODEL-SWITCH: locale-aware token units
    await type(view, ESC);
    await until(() => view.stdout.frame.includes(`${MARK} · Context: 80% full · 2 messages`), 'context summary');
    await type(view, '/usage b1 2\r');
    await until(() => view.stdout.frame.includes('Provider spend account: not available'), 'typed /usage keeps the text command');
  });
});

describe('information window words (SW-1)', () => {
  it('carries every catalog word in both languages', () => {
    const ports = (locale: 'en' | 'tr'): InfoSurfaceLabels => terminalAdminPorts({ root: '/x', scopeId: 's', installationId: 'i', projectId: 'p', options: {}, locale, context: {},
      status: async () => '', doctor: async () => undefined }).info.labels;
    for (const locale of ['en', 'tr'] as const) {
      const words = JSON.stringify(ports(locale));
      expect(words).not.toMatch(/"terminal\.info\./u);
    }
    expect(ports('tr').systemLabel).toBe('deckent');
  });
});

describe('doctor verdict in the open window (3315)', () => {
  async function check(worker: 'not-ready' | 'unknown' | 'ready') {
    const root = await project();
    for (const locale of ['en', 'tr'] as const) {
      const report = { schemaVersion: 2, scope: 'kernel', status: worker === 'ready' ? 'ready' : 'degraded',
        summary: { ok: worker === 'ready' ? 1 : 0, check: worker === 'not-ready' ? 1 : 0, failed: 0, untested: worker === 'unknown' ? 1 : 0 },
        poolReadiness: { status: 'ready', drift: null } };
      const info = admin(root, {}, { locale, doctorReport: async sink => { sink.write(JSON.stringify(report)); } }).info;
      const view = mountWorkline({ info, labels: { ...worklineLabels(locale, 'FIXTURE-STATUS'), windows: slashWindowLabels(locale),
        composer: { ...worklineLabels(locale, '').composer, slash: terminalComposerLabels(locale).slash } } }, 80);
      views.push(view);
      await until(() => view.stdout.frame.includes(locale === 'en' ? 'Ready' : 'Hazır'), 'workline ready');
      await type(view, '/doctor\r');
      await until(() => view.stdout.frame.includes(locale === 'en' ? '▸ Pools' : '▸ Havuzlar'), 'open doctor window');
      const frame = view.stdout.frame;
      expect(frame).not.toContain('◆ deckent');
      expect(frame).toContain(locale === 'en' ? 'Readiness' : 'Hazırlık');
      expect(frame).toContain(locale === 'en' ? '▸ Pools [✓ ok]' : '▸ Havuzlar [✓ tamam]');
      expect(frame).toContain(locale === 'en'
        ? `[✓ ${report.summary.ok} ok] [! ${report.summary.check} check] [✗ 0 failed]`
        : `[✓ ${report.summary.ok} tamam] [! ${report.summary.check} kontrol et] [✗ 0 hata]`);
      const verdict = locale === 'en' ? worker === 'ready' ? 'Status: ready' : 'Status: needs attention'
        : worker === 'ready' ? 'Durum: hazır' : 'Durum: ilgi bekliyor';
      expect(frame).toContain(worker === 'unknown' ? `${verdict} · ${locale === 'en' ? '1 not tested' : '1 sınanmadı'}` : verdict);
      if (worker !== 'unknown') expect(frame).not.toContain(locale === 'en' ? 'not tested' : 'sınanmadı');
      await type(view, ESC);
      await until(() => view.stdout.frame.includes('◆ deckent'), 'doctor closes');
    }
  }
  it('shows the overall verdict before Esc when the first worker is not ready (EN/TR, 80 columns)', async () => { await check('not-ready'); });
  it('shows the verdict and untested count before Esc when the first worker is unmeasured (EN/TR, 80 columns)', async () => { await check('unknown'); });
  it('keeps ready counts and pool capacity while showing the ready verdict before Esc (EN/TR, 80 columns)', async () => { await check('ready'); });
});
