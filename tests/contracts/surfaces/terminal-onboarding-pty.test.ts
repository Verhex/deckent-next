import { execFile } from 'node:child_process';
import { cp, lstat, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify, stripVTControlCharacters } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { openConfiguredTerminalSessions } from '#composition/core/cli/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { observeSetupPermissions } from '#composition/core/setup/index.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';
/** Requires a fresh dist binary; synthetic-person PTYs use only their own disposable installs. No paid calls. */
const execute = promisify(execFile), roots: string[] = [], cli = resolve('dist/composition/core/cli/internal/entry.js');
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const DRIVER = String.raw`
import fcntl, json, os, pty, select, struct, sys, termios, time
argv, steps, cwd = json.loads(sys.argv[1]), json.loads(sys.argv[2]), sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd); os.execvp(argv[0], argv)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 32, 80, 0, 0))
out = b''
def read_once():
    global out
    if select.select([fd], [], [], .05)[0]:
        try: data = os.read(fd, 65536)
        except OSError: return False
        if not data: return False
        out += data
    return True
since = 0; sent = time.monotonic()
for step in steps:
    wanted, key = step[:2]
    end = time.monotonic() + 30
    while wanted.encode() not in out[since:]:
        if time.monotonic() > end or not read_once():
            os.kill(pid, 9); raise RuntimeError('missing: '+wanted+'\n'+out.decode('utf8','replace'))
    while termios.tcgetattr(fd)[3] & termios.ICANON:
        if time.monotonic() > end: os.kill(pid,9); raise RuntimeError('not raw')
        read_once()
    time.sleep(step[2] if len(step)>2 else .15); since=len(out); os.write(fd,key.encode()); sent=time.monotonic()
end=time.monotonic()+30
while time.monotonic()<end:
    read_once()
    ended,status=os.waitpid(pid,os.WNOHANG)
    if ended:
        def sid(p):
            try: return int(open('/proc/'+p+'/stat').read().rsplit(')',1)[1].split()[3])
            except Exception: return None
        left=[p for p in os.listdir('/proc') if p.isdigit() and sid(p)==pid]  # anything the terminal left running in its session
        print(json.dumps({'code':os.waitstatus_to_exitcode(status),'output':out.decode('utf8','replace'),'exitMs':round((time.monotonic()-sent)*1000),'left':left})); sys.exit(0)
os.kill(pid,9); raise RuntimeError('child did not exit')
`;
it.skipIf(process.platform !== 'linux').each(['tr', 'en'] as const)('U4-2 PTY %s: sequential screens open on the Workline frame, Esc defers and /setup restores focus without policy/budget writes; /exit at the frame ends at once; a moved copy is refused after the frame unchanged', async locale => {
  const base = await mkdtemp(join(tmpdir(), 'onboarding-pty-')); roots.push(base);
  const root = join(base, 'customer'), home = join(base, 'home'); await mkdir(root); await mkdir(home);
  const env = { PATH: process.env['PATH'], HOME: home, DECKENT_GLOBAL_HOME: join(home, 'global'), TERM: 'xterm-256color', LANG: 'tr_TR.UTF-8', NO_COLOR: '1' };
  await applyPolicyTemplateInstallation(root, 's', { env });
  const configPath = join(root, '.deckent/config.json'), config = JSON.parse(await readFile(configPath, 'utf8'));
  config.language = locale; config.terminal = { ...config.terminal, scopeId: 's', autostartService: false, layout: 'inline', notify: 'off' };
  await writeFile(configPath, JSON.stringify(config)); const before = await readFile(configPath, 'utf8');
  const step = locale === 'tr' ? 'Adım 1/' : 'Step 1/', permission = locale === 'tr' ? 'İzin ayarları' : 'Permission settings', next = locale === 'tr' ? 'Başlamak için /provider' : 'Connect a model with /provider', hint = locale === 'tr' ? 'Enter gönder' : 'Enter send';
  // A fresh non-Git folder installed without a person (no saved profile, as after `init --yes`): U4E G2 puts the pending profile/permission
  // screen first, before the model step (Esc = later, nothing written), then model, project instructions (no DECKENT.md yet), then Ready.
  const instructions = locale === 'tr' ? 'Proje yönergeleri' : 'Project instructions', second = locale === 'tr' ? 'Adım 2/' : 'Step 2/', third = locale === 'tr' ? 'Adım 3/' : 'Step 3/';
  // Waits name the step counter: the Workline's deferred note also names the screen titles. BeUser ZEY-02: step 2 is the person's management rights.
  // On this CLI-made install /setup (not the first open) also offers the AI execution permission as step 3, so the model card is step 4 there.
  const rights = locale === 'tr' ? 'Yönetim haklarınız' : 'Your management rights', fourth = locale === 'tr' ? 'Adım 4/' : 'Step 4/';
  const ai = locale === 'tr' ? 'Yapay zekâya işleri yürütme izni verilsin mi?' : 'Let AI carry out work?';
  const steps = [[step, '\u001b'], [rights, '\u001b'], [third, '\u001b'], [instructions, '\u001b'], [next, '/setup\r'], [step, '\u001b'],
    [rights, '\u001b'], [third, '\u001b'], [fourth, '\u001b'], [instructions, '\u001b'], [hint, '/exit\r']];
  const result = await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli]), JSON.stringify(steps), root], { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  const run = JSON.parse(result.stdout) as { code: number; output: string };
  expect(run.code).toBe(0); expect(run.output.indexOf(step)).toBeLessThan(run.output.indexOf(next));
  expect(run.output.indexOf(step)).toBeLessThan(run.output.indexOf(permission)); expect(run.output.indexOf(permission)).toBeLessThan(run.output.indexOf(second));
  expect(run.output).not.toContain('^['); expect(await readFile(configPath, 'utf8')).toBe(before); expect(run.output.indexOf(ai)).toBeGreaterThan(run.output.indexOf(next));
  const history = JSON.parse(await readFile(join(root, '.deckent/state/onboarding.json'), 'utf8'));
  expect(history.schemaVersion).toBe(2); expect(history.entries.every((row: { folder: string }) => row.folder === '')).toBe(true);
  // walk19R: one live card region: every answered card erased its own frame, so no step card is left stacked on the main screen or its scrollback.
  expect(terminalBuffers(run.output, 80, 32).main).not.toContain(step);
  // alpha.60 B: /exit at the frame, while the opening's setup observation still runs, ends the process at once (that observation used to keep it
  // alive about 1.3 s) and leaves no probe running in its session.
  const quick = JSON.parse((await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli]), JSON.stringify([[hint, '/exit\r']]), root], { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })).stdout) as { code: number; exitMs: number; left: string[] };
  expect(quick.code).toBe(0); expect(quick.exitMs).toBeLessThan(700); expect(quick.left).toEqual([]);
  // alpha.60 C: a moved copy is refused after the launch shell's frame: the full window is left (1049l) before the same refusal text as the old
  // path (`deckent terminal`), exit 78, and the copy stays exactly as it was (no service, session or history).
  const moved = join(base, 'moved'); await cp(root, moved, { recursive: true });
  const movedConfig = JSON.parse(await readFile(join(moved, '.deckent/config.json'), 'utf8')); delete movedConfig.terminal.layout; // the full window: the shell's path
  await writeFile(join(moved, '.deckent/config.json'), JSON.stringify(movedConfig));
  const listing = async () => JSON.stringify(await Promise.all((await readdir(moved, { recursive: true })).sort().map(async name =>
    [name, (await lstat(join(moved, name))).isFile() ? (await readFile(join(moved, name))).toString('base64') : 'dir'])));
  const copied = await listing(), launch = async (args: readonly string[]) => JSON.parse((await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli, ...args]), '[]', moved],
    { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })).stdout) as { code: number; output: string };
  const refused = await launch([]), old = await launch(['terminal']), words = (text: string) => stripVTControlCharacters(text).split(/\s+/u).filter(Boolean).join(' ');
  const left = refused.output.lastIndexOf('\u001b[?1049l'), at = refused.output.indexOf('INSTALLATION_IDENTITY_RELOCATED');
  expect([refused.code, old.code]).toEqual([78, 78]); expect(refused.output).toContain('\u001b[?1049h'); expect(left).toBeGreaterThan(-1); expect(left).toBeLessThan(at);
  expect(words(refused.output.slice(left))).toContain(words(old.output)); expect(words(old.output)).toContain(locale === 'tr' ? 'Asıl kurulum hâlâ kullanılıyorsa' : 'same installation');
  expect(await listing()).toBe(copied);
}, 180_000);
it.skipIf(process.platform !== 'linux')('107/N1 PTY: /help then Enter on Solo permissions shows the hint without mode/audit writes; Esc defers, keys never reach the composer', async () => {
  const base = await mkdtemp(join(tmpdir(), 'onboarding-pty-')); roots.push(base);
  const root = join(base, 'customer'), home = join(base, 'home'); await mkdir(root); await mkdir(home);
  const env = { PATH: process.env['PATH'], HOME: home, DECKENT_GLOBAL_HOME: join(home, 'global'), TERM: 'xterm-256color', LANG: 'en_US.UTF-8', NO_COLOR: '1' };
  await applyPolicyTemplateInstallation(root, 's', { env });
  await mkdir(env.DECKENT_GLOBAL_HOME, { recursive: true });
  await writeFile(join(env.DECKENT_GLOBAL_HOME, 'config.json'), JSON.stringify({ identity: { profile: { id: 'core:solo', version: 1 } } }));
  const before = await observeSetupPermissions(root, 's', { env });
  expect(before).toMatchObject({ state: 'needs-confirmation', currentMode: 'standart', mode: 'full-auto' });
  const auditCount = () => { const db = new DatabaseSync(join(root, '.deckent/state/ledger.db'), { readOnly: true });
    try { return Number(db.prepare('SELECT count(*) AS n FROM audit_events').get()!['n']); } finally { db.close(); } };
  const beforeAudit = auditCount();
  const configPath = join(root, '.deckent/config.json'), config = JSON.parse(await readFile(configPath, 'utf8'));
  // Attention notices stay on (the default): the Workline then reads the TTY through the filtered input the leak went through.
  config.language = 'en'; config.terminal = { ...config.terminal, scopeId: 's', autostartService: false, layout: 'inline' };
  await writeFile(configPath, JSON.stringify(config));
  const steps = [['Step 1/', '\u001b'], ['Your management rights', '\u001b'], ['Step 3/', '\u001b'], ['Project instructions', '\u001b'], ['Connect a model with /provider', '/setup\r'],
    ['Step 1/', '/help', .7], ['', '\r'], ['Typing is not possible on this card.', '\u001b'],
    ['Your management rights', '\u001b'], ['Step 3/', '\u001b'], ['Step 4/', '\u001b'], ['Project instructions', '\u001b'], ['Enter send', '\r'], ['', '/exit\r']];
  const result = await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli]), JSON.stringify(steps), root], { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  const run = JSON.parse(result.stdout) as { code: number; output: string };
  expect(run.code).toBe(0);
  expect(run.output).toContain('Typing is not possible on this card.');
  expect(await observeSetupPermissions(root, 's', { env })).toMatchObject({ state: 'needs-confirmation', currentMode: 'standart' });
  expect(auditCount()).toBe(beforeAudit);
  // Everything after the reopened window closed is the Workline: the typed text is not in its composer and no turn was sent.
  expect(run.output.slice(run.output.lastIndexOf('Project instructions'))).not.toContain('/help');
}, 180_000);

it.skipIf(process.platform !== 'linux')('A62 PTY: models absent get /provider without first work in setup; saved conversations retain their return path in EN/TR', async () => {
  for (const locale of ['en', 'tr'] as const) {
    const base = await mkdtemp(join(tmpdir(), 'onboarding-return-')); roots.push(base);
    const root = join(base, 'customer'), home = join(base, 'home'); await mkdir(root); await mkdir(home);
    const env = { PATH: process.env['PATH'], HOME: home, DECKENT_GLOBAL_HOME: join(home, 'global'), TERM: 'xterm-256color', LANG: 'C.UTF-8', NO_COLOR: '1' };
    await applyPolicyTemplateInstallation(root, 's', { env });
    const configPath = join(root, '.deckent/config.json'), config = JSON.parse(await readFile(configPath, 'utf8'));
    config.language = locale; config.terminal = { ...config.terminal, scopeId: 's', autostartService: false, layout: 'inline', notify: 'off' };
    await writeFile(configPath, JSON.stringify(config));
    const tr = locale === 'tr', first = tr ? 'Adım 1/' : 'Step 1/', second = tr ? 'Adım 2/' : 'Step 2/', third = tr ? 'Adım 3/' : 'Step 3/';
    const next = tr ? 'Başlamak için /provider' : 'Connect a model with /provider', instructions = tr ? 'Proje yönergeleri' : 'Project instructions';
    const steps = [[first, '\u001b'], [second, '\u001b'], [third, '\u001b'], [instructions, '\u001b'], [next, '/exit\r']];
    const run = JSON.parse((await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli]), JSON.stringify(steps), root],
      { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })).stdout) as { code: number; output: string };
    expect(run.code).toBe(0); expect(run.output).toContain(next); expect(run.output).not.toMatch(/Ready!|Hazır!|RUN_ADMISSION_NOT_CONFIGURED/u);
    expect(run.output).not.toContain(tr ? 'Bu klasörde kayıtlı bir konuşmanız var' : 'A saved conversation is available');
    expect(run.output).toContain(tr ? 'Geri dönmek için' : 'To come back');
    const store = await openConfiguredTerminalSessions(root, { env }); expect(store).not.toBeNull();
    await store!.save({ schemaVersion: 1, scopeId: 's', sessionId: '11111111-2222-4333-8444-555555555555', updatedAtMs: Date.now(),
      messages: [{ role: 'user', content: 'Yesterday request' }, { role: 'assistant', content: 'Saved reply', toolCalls: [] }] });
    const again = JSON.parse((await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli]), JSON.stringify([
      [tr ? 'Bu klasörde kayıtlı bir konuşmanız var' : 'A saved conversation is available', '/resume\r'], ['Yesterday request', '\r'],
      [tr ? 'mesajıyla devam ediliyor.' : 'Resumed', '/exit\r']]), root], { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })).stdout) as { code: number; output: string };
    // Owner 2026-10-30: "Esc · Later" on the model card is persistent; the next open goes straight to the Workline.
    expect(again.code).toBe(0); expect(again.output).toContain('Saved reply'); expect(again.output).not.toContain(first);
  }
}, 180_000);
