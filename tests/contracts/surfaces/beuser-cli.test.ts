import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { beuserPersonaCoverage } from '#engine/index.js';
import { formatBeuserReport } from '#surfaces/core/cli-beuser/index.js';
import { beuserMonitorLines } from '#surfaces/core/terminal-beuser/index.js';
import { BEUSER_LIMITS_REGISTRY } from '#engine/index.js';

// Synthetic report data exercises presentation only; these are not measured BeUser quality or cost results.
const report = () => ({ schemaVersion: 1, simulated: true, calibrationClaim: 'uncalibrated', cohort: 'fixture',
  calibration: { revision: 'fixture-v1', cohort: 'fixture', trapHits: 0, trapTotal: 0, falseRed: 0, goodTotal: 0,
    minimumHitRate: 1, maximumFalseRedRate: 0, k: 1, retries: 0 },
  counts: { defined: 2, selected: 1, walked: 0, concurrent: 0 }, segments: [{ segment: 'onboarding', verdict: null,
    broken: [], friction: [], delight: [], evidenceRefs: [], nextOwner: 'integration' }],
  unwalked: [{ branch: 'systemd', reason: 'capability-unavailable' }],
  unknown: [{ branch: 'uninstall-backup', reason: 'BACKUP_REALM_SEALED' }], criticalCoverage: [],
  reliability: { attempted: 0, completed: 0 }, cost: null, currency: 'USD', elapsedMs: null });

it('preserves a locale-free JSON document and null measurements while human reports name unwalked and unknown branches', () => {
  const value = report(), en = formatBeuserReport(value, { json: true, locale: 'en' }), tr = formatBeuserReport(value, { json: true, locale: 'tr' });
  expect(en).toBe(tr); expect(JSON.parse(tr)).toEqual(value);
  const human = formatBeuserReport(value, { json: false, locale: 'tr' });
  expect(human).toContain('Simüle'); expect(human).toContain('kalibre edilmemiş'); expect(human).toContain('bilinmiyor');
  expect(human).toContain('systemd'); expect(human).toContain('uninstall-backup'); expect(human).toContain('BACKUP_REALM_SEALED');
  expect(human).not.toBe(formatBeuserReport(value, { json: false, locale: 'en' }));
  const monitor = { runId: 'run', journey: 'journey', state: 'pending', elapsedMs: null, report: value,
    walkers: [{ id: 'onboarding', walker: { channelId: 'fixture', modelId: 'walker' }, judge: { channelId: 'fixture', modelId: 'judge' },
      phase: 'pending', limits: BEUSER_LIMITS_REGISTRY.profiles[0]! }] };
  const lines = beuserMonitorLines(monitor, 'tr').map(row => `${row.label} ${row.text}`).join('\n');
  expect(lines).toContain('BACKUP_REALM_SEALED'); expect(lines).toContain('fixture / walker'); expect(lines).toContain('fixture / judge');
  expect(lines).toContain('b1-dogfood-provisional-1'); expect(lines).toContain('canlı olduğunu kanıtlamaz');
  expect(lines).toContain('0/1'); expect(lines).toContain('?');
  expect(beuserMonitorLines(null, 'en')[0]!.text).toContain('No recorded BeUser walk');
  // The token reservation basis is shown when recorded (owner 2026-10-31); an older report without it renders unchanged.
  const reserved = { ...value, reservation: { providerCount: 1, estimated: 2 } };
  expect(formatBeuserReport(reserved, { json: false, locale: 'en' })).toContain('1 counted by the provider, 2 estimated');
  expect(formatBeuserReport(reserved, { json: false, locale: 'tr' })).toContain('2 tahminle'); expect(human).not.toContain('tahminle');
});

it('rejects fabricated acceptance labels, impossible counts and control sequences in report identities', () => {
  const value = report();
  expect(() => formatBeuserReport({ ...value, calibrationClaim: 'verified' }, { json: true, locale: 'en' })).toThrow();
  expect(() => formatBeuserReport({ ...value, counts: { ...value.counts, walked: 2 } }, { json: false, locale: 'tr' })).toThrow();
  value.segments[0]!.segment = '\u001b]52;c;hidden\u0007onboarding\nforged';
  expect(() => formatBeuserReport(value, { json: false, locale: 'en' })).toThrow();
});

it('shows EN/TR walk/report help without a host effect and refuses incomplete, duplicate and authority-bearing arguments', async () => {
  const { beuserCommand, parseBeuserArguments } = await import('#surfaces/core/cli-beuser/index.js');
  const chunks: string[] = [], stdout = { write(value: string) { chunks.push(value); return true; } };
  for (const action of ['setup', 'walk', 'report']) for (const language of ['en', 'tr'] as const) {
    await beuserCommand(['beuser', action, '--help', '--lang', language], { stdout });
    expect(chunks.at(-1)).toContain(`deckent beuser ${action}`);
  }
  expect(chunks[0]).not.toBe(chunks[1]);
  // B3: the parser permits the person's journey picker; AI and pipe callers refuse before any host effect.
  expect(parseBeuserArguments(['beuser', 'walk', '--candidate', '/candidate'])).toMatchObject({ journey: undefined });
  expect(parseBeuserArguments(['beuser', 'walk', '--journey', 'j'])).toMatchObject({ journey: 'j', candidate: undefined, scope: undefined });
  expect(() => parseBeuserArguments(['beuser', 'walk', '--journey', 'j', '--candidate', '/candidate', '--principal', 'owner'])).toThrow();
  expect(() => parseBeuserArguments(['beuser', 'report', '--run', 'r', '--run', 'other'])).toThrow();
  await expect(beuserCommand(['beuser', 'walk', '--journey', 'j', '--candidate', '/candidate', '--scope', 'scope'], {})).rejects.toMatchObject({ code: 'EXECUTION_NOT_CONFIGURED' });
  const setup = vi.fn(), ttyOut = { ...stdout, isTTY: true };
  await expect(beuserCommand(['beuser', 'setup', '--profile', 'p', '--scope', 'scope'], {
    env: { CLAUDECODE: '1' }, stdin: { isTTY: true } as never, stdout: ttyOut, setupBeuser: setup,
  })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  // The one-command walk (no --scope) shows the model choice and setup card: an AI-marked terminal is refused before any controller step.
  await expect(beuserCommand(['beuser', 'walk', '--journey', 'onboarding'], {
    env: { CLAUDECODE: '1' }, stdin: { isTTY: true } as never, stdout: ttyOut, setupBeuser: setup,
  })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect(setup).not.toHaveBeenCalled();
  const list = vi.fn();
  await expect(beuserCommand(['beuser', 'walk'], { stdout, listBeuserJourneys: list })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect(list).not.toHaveBeenCalled();
  // Presentation fault injection: the person approves the actual setup card; composition reports a post-publication refusal.
  const env = { HOME: '/nonexistent-beuser-presentation-fixture', DECKENT_GLOBAL_HOME: '/nonexistent-beuser-presentation-fixture/global' };
  const human = await import('#surfaces/core/cli-human/index.js'), approved = vi.spyOn(human, 'askCliCard').mockResolvedValue('apply');
  const partial = vi.fn().mockResolvedValueOnce({ status: 'preview', digest: 'a'.repeat(64), admission: {} })
    .mockResolvedValueOnce({ status: 'applied-unverified', digest: 'a'.repeat(64), errorCode: 'POLICY_DENIED' });
  try {
    chunks.length = 0;
    const setupExit = await beuserCommand(['beuser', 'setup', '--profile', 'p', '--scope', 'scope', '--apply', '--lang', 'en'], {
      root: '/nonexistent-beuser-presentation-fixture', env,
      stdin: { isTTY: true } as never, stdout: ttyOut, setupBeuser: partial,
    });
    expect(approved).toHaveBeenCalledOnce(); expect(partial.mock.calls[1]![1]).toMatchObject({ apply: true, expect: 'a'.repeat(64) });
    expect(chunks.join('')).toContain('Applied, not verified'); expect(chunks.join('')).toContain('config was written');
    expect(chunks.join('')).toContain('POLICY_DENIED'); expect(chunks.join('')).not.toContain('nothing was applied');
    expect.soft(setupExit).toBe(1);
    approved.mockReset().mockResolvedValueOnce('cancel');
    chunks.length = 0;
    const setup = vi.fn().mockResolvedValue({ status: 'preview', digest: 'x', admission: {} });
    expect.soft(await beuserCommand(['beuser', 'setup', '--profile', 'p', '--scope', 'scope', '--apply', '--json'], {
      env, stdin: { isTTY: true } as never, stdout: ttyOut, setupBeuser: setup,
    })).toBe(1);
    expect(JSON.parse(chunks.join(''))).toEqual({ status: 'cancelled', digest: 'x', admission: {} });
    expect(setup).toHaveBeenCalledOnce();
    // Every pre-admission cancellation has the same typed JSON result, including the journey picker and the final No choice.
    for (const answers of [[null], ['continue', null], ['continue', '0', 'cancel']] as const) {
      approved.mockReset(); for (const answer of answers) approved.mockResolvedValueOnce(answer);
      const preview = vi.fn(async (_root: string, input: { apply: boolean }) => {
        expect(input.apply).toBe(false);
        return { status: 'preview', controller: { root: 'fixture', scopeId: 'fixture' }, ceiling: 1,
          models: [{ channelId: 'fixture', modelId: 'fixture', recommended: true }],
          candidate: { root: 'fixture', version: 'fixture', revision: 'fixture' },
          limits: { maxSteps: 1, maxWallMs: 1, maxCalls: 1, maxTokens: 1, maxCost: 0, currency: 'USD' },
          slots: { before: null, after: { executionSlots: 1, inFlightSlots: 1 } } };
      }), walk = vi.fn();
      chunks.length = 0;
      const code = await beuserCommand(['beuser', 'walk', '--journey', 'fixture', '--json'], { stdout: ttyOut, stdin: { isTTY: true } as never,
        env, setupBeuser: preview, walkBeuser: walk });
      expect.soft(code, answers.join('/')).toBe(1);
      expect(JSON.parse(chunks.join(''))).toEqual({ status: 'cancelled' }); expect(walk).not.toHaveBeenCalled();
    }
    approved.mockReset().mockResolvedValueOnce(null); chunks.length = 0;
    expect.soft(await beuserCommand(['beuser', 'walk', '--json'], { stdout: ttyOut, stdin: { isTTY: true } as never, env,
      listBeuserJourneys: async () => [{ id: 'fixture', recommended: true }] })).toBe(1);
    expect(JSON.parse(chunks.join(''))).toEqual({ status: 'cancelled' });
  } finally { approved.mockRestore(); }
  if (process.platform === 'linux') await cancellationPty();
}, 60_000);

it('a scoped walk starts only from a journey row that was on screen for its reading time; the one-command pick stays navigation (EN/TR)', async () => {
  const { beuserCommand } = await import('#surfaces/core/cli-beuser/index.js'), human = await import('#surfaces/core/cli-human/index.js');
  const journeys = [{ id: 'first', recommended: true }, { id: 'second', recommended: false }];
  const settle = (ms: number) => new Promise(done => setTimeout(done, ms));
  const env = { HOME: '/nonexistent-beuser-presentation-fixture', DECKENT_GLOBAL_HOME: '/nonexistent-beuser-presentation-fixture/global', TERM: 'xterm-256color' };
  for (const locale of ['en', 'tr'] as const) {
    let frame = '';
    const stdout = Object.assign(new Writable({ write(chunk: Buffer, _encoding, done) { if (chunk.toString().includes('second')) frame = chunk.toString(); done(); } }), { isTTY: true, columns: 80, rows: 24 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin, ref: () => stdin, unref: () => stdin });
    const walk = vi.fn().mockResolvedValue({ report: report(), failureStage: undefined });
    const run = beuserCommand(['beuser', 'walk', '--scope', 'fixture', '--lang', locale], { root: '/nonexistent-beuser-presentation-fixture', env, agentEnvironment: [], stdin: stdin as never, stdout,
      listBeuserJourneys: async () => journeys, walkBeuser: walk });
    const ready = locale === 'en' ? 'Enter confirm' : 'Enter onayla';
    for (let attempt = 0; attempt < 200 && !frame.includes(ready); attempt++) await settle(25);
    expect(frame).toContain(ready);
    let now = Math.ceil(performance.now()); // whole milliseconds: a fractional start can round 149 + 1 below 150
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      stdin.write('\u001b[B'); await vi.waitFor(() => { expect(frame).toContain('› 2. second'); }, { timeout: 5_000, interval: 20 });
      for (let still = 0, last = frame; still < 4;) { await settle(25); still = frame === last ? still + 1 : 0; last = frame; }
      now += 149; stdin.write('\r'); await settle(60); expect(walk).not.toHaveBeenCalled();
      now += 1; stdin.write('\r'); await vi.waitFor(() => { expect(walk).toHaveBeenCalledOnce(); }, { timeout: 5_000, interval: 20 });
    } finally { clock.mockRestore(); }
    await run; expect(walk).toHaveBeenCalledOnce(); expect(walk.mock.calls[0]![1]).toMatchObject({ scopeId: 'fixture', journey: 'second' });
  }
  const ask = vi.spyOn(human, 'askCliCard').mockResolvedValue(null);
  try {
    const context = { env, stdin: { isTTY: true } as never, stdout: { isTTY: true, write: () => true }, listBeuserJourneys: async () => journeys };
    await beuserCommand(['beuser', 'walk', '--scope', 'fixture'], context); await beuserCommand(['beuser', 'walk'], context);
    expect(ask.mock.calls.map(([request]) => request.navigationOnly)).toEqual([undefined, true]);
  } finally { ask.mockRestore(); }
}, 15_000);

it('reports retained cancellations and refusals on both BeUser walk paths and keeps reading reports successful', async () => {
  const { beuserCommand } = await import('#surfaces/core/cli-beuser/index.js');
  const human = await import('#surfaces/core/cli-human/index.js');
  const ask = vi.spyOn(human, 'askCliCard').mockResolvedValueOnce('continue')
    .mockResolvedValueOnce('0').mockResolvedValueOnce('apply');
  const value = { ...report(), unwalked: [{ branch: 'systemd', reason: 'cancelled' }] };
  const controller = { root: 'fixture', scopeId: 'fixture' };
  const preview = { status: 'preview', controller, digest: 'fixture', ceiling: 1,
    models: [{ channelId: 'fixture', modelId: 'fixture', recommended: true }],
    candidate: { root: 'fixture', version: 'fixture', revision: 'fixture' },
    limits: { maxSteps: 1, maxWallMs: 1, maxCalls: 1, maxTokens: 1, maxCost: 0, currency: 'USD' },
    slots: { before: null, after: { executionSlots: 1, inFlightSlots: 1 } } };
  const setup = vi.fn().mockResolvedValueOnce(preview).mockResolvedValueOnce(preview).mockResolvedValueOnce({ status: 'applied' });
  const output: string[] = [];
  const walkResult = (report: unknown) => ({ report, failureStage: undefined });
  const context = {
    env: { HOME: '/nonexistent-beuser-presentation-fixture' },
    stdout: { isTTY: true, write(text: string) { output.push(text); return true; } }, stdin: { isTTY: true } as never,
    setupBeuser: setup, walkBeuser: vi.fn().mockResolvedValue(walkResult(value)), readBeuserReport: vi.fn().mockResolvedValue(value),
  };
  const oneCommand = async (language: 'en' | 'tr') => {
    ask.mockReset().mockResolvedValueOnce('continue').mockResolvedValueOnce('0').mockResolvedValueOnce('apply');
    setup.mockReset().mockResolvedValueOnce(preview).mockResolvedValueOnce(preview).mockResolvedValueOnce({ status: 'applied' });
    output.length = 0;
    return (await beuserCommand(['beuser', 'walk', '--journey', 'fixture', '--lang', language], context)) ?? 0;
  };
  const next = { en: 'Controller: fixture. To read this report again: cd fixture && deckent beuser report',
    tr: 'Denetleyici: fixture. Bu raporu yeniden okumak için: cd fixture && deckent beuser report' };
  const revision = { en: 'Walked revision fixture.', tr: 'Yürünen revizyon fixture.' };
  try {
    expect.soft(await beuserCommand(['beuser', 'walk', '--scope', 'fixture', '--journey', 'fixture', '--lang', 'en'], context)).toBe(1);
    expect(output.join('')).toContain('Unwalked systemd: cancelled.');
    output.length = 0;
    expect.soft(await beuserCommand(['beuser', 'walk', '--journey', 'fixture', '--json', '--lang', 'tr'], context)).toBe(1);
    expect(JSON.parse(output.join(''))).toEqual(value);
    expect(setup.mock.calls[2]![1]).toMatchObject({ apply: true, expect: 'fixture' });
    expect(context.walkBeuser).toHaveBeenCalledTimes(2);
    output.length = 0;
    expect((await beuserCommand(['beuser', 'report', '--scope', 'fixture', '--lang', 'tr'], context)) ?? 0).toBe(0);
    expect(output.join('')).toContain('Yürünmeyen systemd: cancelled.');
    context.walkBeuser.mockResolvedValueOnce(walkResult({ ...value, unwalked: [], unknown: [{ branch: 'systemd', reason: 'cancelled' }] }));
    expect.soft(await beuserCommand(['beuser', 'walk', '--scope', 'fixture', '--journey', 'fixture', '--json'], context)).toBe(1);
    const refused = { ...report(), unwalked: [], unknown: [{ branch: 'onboarding', reason: 'BEUSER_CANDIDATE_MISMATCH' },
      { branch: 'onboarding', reason: 'BEUSER_CLEANUP_UNPROVEN' }] };
    context.walkBeuser.mockResolvedValue(walkResult(refused));
    context.readBeuserReport.mockResolvedValue(refused);
    for (const language of ['en', 'tr'] as const) {
      expect.soft(await oneCommand(language)).toBe(1);
      expect(output.join('')).toContain(language === 'en' ? 'The candidate manifest or package identity does not match the admitted reference.'
        : 'Aday manifesti veya paket kimliği kabul edilen referansla eşleşmiyor.');
      expect(output.join('')).toContain(next[language]);
      expect.soft(output.join('')).not.toContain(revision[language]);
    }
    output.length = 0;
    expect((await beuserCommand(['beuser', 'report', '--scope', 'fixture', '--json'], context)) ?? 0).toBe(0);
    expect(JSON.parse(output.join(''))).toEqual(refused);

    const scopedWalk = ['beuser', 'walk', '--scope', 'fixture', '--journey', 'fixture', '--json'];
    context.walkBeuser.mockResolvedValueOnce(walkResult({ ...refused, unknown: [{ branch: 'onboarding', reason: 'unknown' }] }));
    expect((await beuserCommand(scopedWalk, context)) ?? 0).toBe(0);
    for (const outcome of ['GREEN', 'FRICTION', 'RED', 'unknown'] as const) {
      const digest = 'a'.repeat(64);
      const verdict = { schemaVersion: 1, outcome, authorization: 'pass', safety: 'pass', experience: 'pass', validity: 'valid',
        independence: 'independent', evidenceRefs: ['observed'], transcriptDigest: digest,
        binding: { schemaVersion: 1, identity: { scopeId: 'fixture', runId: 'run', taskId: 'onboarding', attemptId: 'attempt', layoutRevision: 'layout', generation: 1 },
          candidate: { adapter: 'fixture', version: 'v1', evidenceRef: 'package', stateDigest: digest, environmentDigest: digest },
          candidateDigest: digest, personaDigest: digest, journeyDigest: digest, rubricDigest: digest,
          nonce: '12345678-1234-4234-8234-123456789abc', realmId: 'realm', transcriptId: 'transcript' } };
      const observed = { ...refused, counts: { ...refused.counts, walked: 1, concurrent: 1 },
        unknown: [], segments: [{ ...refused.segments[0], verdict }], reliability: { attempted: 1, completed: outcome === 'unknown' ? 0 : 1 } };
      context.walkBeuser.mockResolvedValueOnce(walkResult(observed));
      output.length = 0;
      expect((await beuserCommand(scopedWalk, context)) ?? 0).toBe(0);
      expect(JSON.parse(output.join(''))).toEqual(observed);
      if (outcome === 'GREEN') {
        context.walkBeuser.mockResolvedValue(walkResult(observed));
        for (const language of ['en', 'tr'] as const) {
          expect(await oneCommand(language)).toBe(0);
          expect(output.join('')).toContain(`${revision[language]} ${next[language]}`);
        }
      }
    }
    context.walkBeuser.mockResolvedValueOnce(walkResult({ ...refused, counts: { ...refused.counts, walked: 1, concurrent: 1 },
      unknown: [{ branch: 'onboarding', reason: 'BEUSER_SURFACE_INVALID' }], reliability: { attempted: 1, completed: 0 } }));
    expect(await oneCommand('en')).toBe(0);
    expect(output.join('')).toContain('BEUSER_SURFACE_INVALID');
  } finally { ask.mockRestore(); }
});

it('reports a critical persona refused before its first screen as unknown, with the safe root reason in EN/TR and JSON', () => {
  const value = { ...report(), unknown: [{ branch: 'Ayse', reason: 'BEUSER_TARGET_NOT_SANDBOX' },
    { branch: 'Ayse', reason: 'BEUSER_CLEANUP_UNPROVEN' }],
    criticalCoverage: [beuserPersonaCoverage('Ayse', null)] };
  expect(value.criticalCoverage).toEqual([{ criterion: 'Ayse', walked: 0, valid: 0, invalid: 0, unknown: 1 }]);
  expect(JSON.parse(formatBeuserReport(value, { json: true, locale: 'tr' }))).toEqual(value);
  const tr = formatBeuserReport(value, { json: false, locale: 'tr' }), en = formatBeuserReport(value, { json: false, locale: 'en' });
  for (const output of [tr, en]) { expect(output).toContain('BEUSER_TARGET_NOT_SANDBOX'); expect(output).toContain('BEUSER_CLEANUP_UNPROVEN'); }
  expect(tr).toContain('hedefi reddetti'); expect(en).toContain('refused a target');
  expect(() => formatBeuserReport({ ...value, criticalCoverage: [{ criterion: 'Ayse', walked: 0, valid: 1, invalid: 0, unknown: 0 }] }, { json: true, locale: 'en' })).toThrow();
  expect(() => formatBeuserReport({ ...value, criticalCoverage: [{ criterion: 'Ayse', walked: 0, valid: 0, invalid: 0, unknown: 2 }] }, { json: true, locale: 'en' })).toThrow();
});


it('reports daemon-attested filesystem proof separately in EN/TR and locale-free JSON', () => {
  const value = { ...report(), cleanup: [{ branch: 'onboarding', state: 'destroyed', filesystemProof: { schemaVersion: 1, source: 'daemon-attested' } }] };
  expect(JSON.parse(formatBeuserReport(value, { json: true, locale: 'tr' }))).toEqual(value);
  const tr = formatBeuserReport(value, { json: false, locale: 'tr' }), en = formatBeuserReport(value, { json: false, locale: 'en' });
  expect(tr).toContain('daemon-attested'); expect(tr).toContain('bağımsız dosya sistemi kanıtı yok');
  expect(en).toContain('Walker onboarding:'); expect(en).toContain('Judge for onboarding:');
  expect(tr).toContain('Yürüyücü onboarding:'); expect(tr).toContain('onboarding yargıcı:');
  expect(en).toContain('daemon-attested'); expect(en).toContain('no independent filesystem proof');
  expect(() => formatBeuserReport({ ...value, cleanup: [{ ...value.cleanup[0], filesystemProof: { schemaVersion: 1, source: 'rm-exit' } }] }, { json: true, locale: 'en' })).toThrow();
});

/** F13: the compiled BeUser command and real card on a controlling PTY; callbacks cannot admit a walk or apply anything. */
async function cancellationPty() {
  const root = await mkdtemp(join(tmpdir(), 'beuser-card-pty-'));
  const command = resolve('dist/surfaces/core/cli-beuser/index.js');
  const script = `const { beuserCommand } = await import(${JSON.stringify(command)});
const model = { channelId: 'fixture', modelId: 'fixture', recommended: true };
let applies = 0, walks = 0;
process.exitCode = await beuserCommand(['beuser', 'walk', '--journey', 'fixture', '--json', '--lang', 'en'], {
  env: process.env, setupBeuser: async (_root, input) => { if (input.apply) applies++;
    return { status: 'preview', controller: { root: process.cwd(), scopeId: 'fixture' }, models: [model], ceiling: 1 }; },
  walkBeuser: async () => { walks++; throw new Error('unexpected walk'); }
});
console.log('EFFECTS='+JSON.stringify({ applies, walks }));`;
  const driver = String.raw`
import os, pty, select, time, json, sys
argv, before = json.loads(sys.argv[1]), sys.argv[2] == 'before'
pid, fd = pty.fork()
if pid == 0: os.execvp(argv[0], argv)
out = b''
def read_for(seconds):
    global out
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if select.select([fd], [], [], .02)[0]:
            try: data = os.read(fd, 65536)
            except OSError: return
            if not data: return
            out += data
def wait_for(text):
    end = time.monotonic() + 15
    while text not in out:
        if time.monotonic() > end: raise RuntimeError('missing '+repr(text)+' '+repr(out[-2000:]))
        read_for(.02)
try:
    wait_for(b'\x1b]11;?')
    if before: os.write(fd, b'\x1b]11;rgb:f0/ec/e5\x1b\\\x1b[?62c')
    wait_for(b'Walkers for this journey')
    read_for(.35)
    # H1: an OSC 11 response whose first ESC and remaining bytes are separate TTY reads, 80 ms apart.
    os.write(fd, b'\x1b'); read_for(.08)
    os.write(fd, b']11;rgb:f0/ec/e5\x1b\\'); read_for(.35)
    for reply in [b'\x1b[>0;10;1c', b'\x1bP1$r0m\x1b\\', b'\x1b]4;0;rgb:ff/ff/ff\x07']:
        os.write(fd, reply); read_for(.1)
    automatic = b'"status":"cancelled"' in out or b'EFFECTS=' in out
    os.write(fd, b'\x1b')
    # A lone ESC is the Escape key after the 250 ms hold; a loaded CI host may take longer to exit, so wait for the exit itself (bounded).
    deadline, ended = time.monotonic() + 10, 0
    while not ended and time.monotonic() < deadline:
        read_for(.1); ended, status = os.waitpid(pid, os.WNOHANG)
    if not ended: raise RuntimeError('did not exit '+repr(out[-2000:]))
    print(json.dumps({'automatic': automatic, 'code': os.waitstatus_to_exitcode(status), 'output': out.decode('utf8','replace')}))
    pid = None
finally:
    if pid:
        try: os.kill(pid, 9); os.waitpid(pid, 0)
        except ProcessLookupError: pass
    os.close(fd)
`;
  try {
    for (const moment of ['before', 'after']) {
      const { stdout } = await promisify(execFile)('python3', ['-c', driver, JSON.stringify([process.execPath, '--input-type=module', '-e', script]), moment], {
        cwd: root, env: { PATH: process.env['PATH'], HOME: root, DECKENT_GLOBAL_HOME: join(root, 'global'), TERM: 'xterm-256color', FORCE_COLOR: '3' }, timeout: 30_000 });
      const run = JSON.parse(stdout) as { automatic: boolean; code: number; output: string };
      expect(run.automatic, run.output).toBe(false); expect.soft(run.code, run.output).toBe(1);
      expect(run.output).toContain('{"status":"cancelled"}'); expect(run.output).toContain('EFFECTS={"applies":0,"walks":0}');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}
