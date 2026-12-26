import { execFile } from 'node:child_process';
import { readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { hostname, userInfo } from 'node:os';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliverConfiguredWorkspaceIntegration, evaluateTask, inspectConfiguredWorkspaceIntegration } from '../../../src/index.js';
import { DatabaseSync } from 'node:sqlite';
import { DockerSupervisor, openSqliteAuditStore } from '#adapters/index.js';
import { gitBlobOid } from '#engine/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { readyDeliveryFixture, type FixtureTracker } from '../support/workspace-patch-fixture.js';
import { DRIVER, inPty as runInPty, type Step } from '../support/pty-steps.js';
import { LATE_MARKER, lateMarkerConfig, personEnv, personMarkersUnset } from '../support/person-env.js';

// TESLIM-PENCERESI at the real boundary: the built Workline on its own controlling PTY with the built delivery port over the real configured
// composition and real Git (Docker executes the coding attempt). Only the Run view that triggers the window is a fixture ledger port.
const execute = promisify(execFile);
const program = resolve('tests/fixtures/delivery-window-application.mjs');
// M1: the person's own terminal carries no AI-agent or CI marker of the runner's environment.
const inPty = (project: string, env: NodeJS.ProcessEnv, mode: string, steps: readonly Step[], stdin = 'tty') => runInPty(program, project, { ...env, ...personMarkersUnset() }, mode, steps, stdin);
const track: FixtureTracker = { roots: [], cleanup: [] };
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of track.cleanup.splice(0).reverse()) await close();
  clearConfigCache(); for (const root of track.roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const CTRL_O = '\u000f';
const WINDOW = 'Delivery · Ship useful change', READY_HINT = 'y check, prepare and deliver';
const CONFIRM_BODY = 'The confirmation card differs from what was shown';
/** /do admits the fixture Run; its result window closes by itself once the Run settles (A5 #11), and the delivery window then appears by itself
 * (composer keeps focus). */
const opening: readonly Step[] = [['READY', '/do ship it\r']];

/** Ctrl+O moves focus to the waiting window; the decision key is typed only once the window counts keys again: after the switch it re-arms and
 * shows its key hints only then (TERMINAL-SABIT-DUZEN slice 2; `fresh`: after this Ctrl+O). */
const decide = (key: string, after = WINDOW, armed = READY_HINT): readonly Step[] => [[after, CTRL_O], [armed, key, 'fresh']];

/** The fixture's grants plus `inspect` on the scope: the window resolves the newest attempt through the inventory, as `deckent task … --run --task` does. */
async function grant(f: Awaited<ReturnType<typeof readyDeliveryFixture>>, attempt: readonly string[]) {
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  await writeFile(productResourcePath(f.runtime.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'delivery-window', restrictions: [], grants: [
    { id: 'run', effect: 'allow', actions: ['create', 'reserve', 'inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r'] } },
    { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
    { id: 'attempt', effect: 'allow', actions: attempt, scopes: ['s'], principals, resource: { kind: 'attempt', ids: 'all' } },
    { id: 'permission', effect: 'allow', actions: ['write'], scopes: ['s'], principals, resource: { kind: 'config', ids: ['project:execution.adoption.targets'] } },
    { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
  ] }), { mode: 0o600 });
}
async function fixture(options: Parameters<typeof readyDeliveryFixture>[1] = {}) {
  const f = await readyDeliveryFixture(track, options);
  await grant(f, ['read-output', 'prepare-integration', 'deliver-integration']);
  const refs = async () => ({ refs: await f.git('for-each-ref', '--format=%(refname) %(objectname)'), objects: await f.git('count-objects', '-v') });
  const source = async () => ({ head: await f.git('rev-parse', 'HEAD'), index: (await readFile(join(f.project, '.git/index'))).toString('base64'),
    status: await f.git('--no-optional-locks', 'status', '--porcelain') });
  const deliveries = async () => (await f.git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/deckent/deliveries/')).split('\n').filter(Boolean);
  return { ...f, refs, source, deliveries };
}

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('terminal delivery window — real controlling PTY, composition and Git', { timeout: 240_000 }, () => {
  it('appears by itself; Ctrl+O then y checks, prepares and delivers one dedicated ref; source HEAD, index and worktree unchanged', async () => {
    const f = await fixture(), before = await f.source();
    expect(await f.deliveries()).toEqual([]);
    const result = await inPty(f.project, f.options.env, 'window', [...opening, ...decide('y'), ['branches and working tree unchanged.', '']]);
    expect(result.output).toContain(WINDOW); expect(result.output).toContain('Integration check: affected files match base');
    expect(result.output).toContain('note.txt | +1 -1'); expect(result.output).toContain('Writes only a dedicated reference under refs/deckent/deliveries/');
    expect(result.output).not.toContain('y adopt into the selected branch'); // no execution.adoption.targets: no branch choice
    // DECISIONS §1 on real data: the port's card (Git-described file set, effective base) matched the shown one, so one y sufficed.
    expect(result.output).not.toContain(CONFIRM_BODY);
    const [line] = await f.deliveries(); expect(line).toBeDefined();
    const [ref, commit] = line!.split(' ');
    expect(result.output).toContain(`Delivered: commit ${commit} → ${ref}`);
    expect(await f.git('rev-parse', `${commit}^`)).toBe(f.base);
    expect((await f.git('show', '--name-only', '--format=', commit!)).split('\n').sort()).toEqual(['added.txt', 'note.txt', 'removed.txt']);
    expect(await f.source()).toEqual(before);
    const cli = await fixture(), cliBefore = await cli.source();
    const shell = await runInPty(program, cli.project, { ...cli.options.env, ...personMarkersUnset() }, 'cli-deliver',
      [['d diff', 'd'], ['Esc back to delivery', '\u001b', 'fresh'], ['d diff', 'y', 'fresh']], 'tty', true);
    expect(shell.status).toBe(0);
    const output = stripVTControlCharacters(shell.output);
    expect(output).not.toContain('Write refs/deckent/deliveries/');
    const candidate = /candidate (cli-candidate-[a-f0-9-]{36})/u.exec(output)?.[1];
    const delivery = /Delivery receipt (cli-delivery-[a-f0-9-]{36})/u.exec(output)?.[1];
    expect(candidate).toBeDefined(); expect(delivery).toBeDefined();
    expect(await cli.deliveries()).toHaveLength(1);
    const receipt = await deliverConfiguredWorkspaceIntegration(cli.project,
      { schemaVersion: 1, commandId: delivery!, identity: cli.identity, integrationCommandId: candidate! }, cli.options);
    expect(await cli.deliveries()).toEqual([`${receipt.plan.ref} ${receipt.plan.commit}`]);
    expect(await cli.source()).toEqual(cliBefore);
    // Model a missing finish after Git publication. Start new terminal and CLI processes against the same fixture.
    const db = new DatabaseSync(productResourcePath(cli.runtime.layout, 'ledger'));
    try {
      db.exec('UPDATE workspace_deliveries SET delivered=0');
      const restarted = await inPty(cli.project, cli.options.env, 'window', [...opening, ['ERR RUN_STORE_CONFLICT', '']]);
      expect(restarted.output).not.toContain(READY_HINT);
      const check = (answer: string) => runInPty(program, cli.project, { ...cli.options.env, ...personMarkersUnset() },
        'cli-deliver', [['Check the original delivery', answer]], 'tty', true);
      const pending = await check('n');
      expect(pending.status).toBe(1);
      expect(pending.output).toContain(delivery!);
      expect(pending.output).toContain('remains open');
      expect(pending.output).toContain('deckent task deliver --scope s --run r --task t');
      expect(pending.output).not.toContain('deckent task integration-deliver');
      expect(await cli.deliveries()).toHaveLength(1);
      expect(db.prepare('SELECT command_id,delivered FROM workspace_deliveries').all()).toEqual([{ command_id: delivery, delivered: 0 }]);
      const reopened = await inPty(cli.project, cli.options.env, 'restart', [['READY', '/deliver\r'],
        ['r Check original delivery', 'r'], ['branches and working tree unchanged.', '']]);
      expect(reopened.output).toContain(delivery!);
      expect(reopened.output).not.toContain(READY_HINT);
      expect(db.prepare('SELECT command_id,delivered FROM workspace_deliveries').all()).toEqual([{ command_id: delivery, delivered: 1 }]);
      db.exec('UPDATE workspace_deliveries SET delivered=0');
      const verified = await check('y');
      expect(verified.status).toBe(0);
      expect(verified.output).toContain(`Delivery receipt ${delivery}`);
      expect(await cli.deliveries()).toEqual([`${receipt.plan.ref} ${receipt.plan.commit}`]);
      expect(await cli.source()).toEqual(cliBefore);
      expect(db.prepare('SELECT command_id,delivered FROM workspace_deliveries').all()).toEqual([{ command_id: delivery, delivered: 1 }]);
    } finally { db.close(); }

    for (const [lang, check, uncertain, absent, drop, ready, done] of [
      ['en', 'r Check original delivery', 'still unknown', 'never started', 'd Drop command', READY_HINT, 'Delivered: commit'],
      ['tr', 'r İlk teslimi kontrol et', 'hâlâ belirsiz', 'hiç başlamadı', 'd Komutu bırak', 'y kontrol et, hazırla', 'Teslim edildi: commit'],
    ] as const) {
      const interrupted = await fixture(), original = await interrupted.source();
      const launch = (mode: string, steps: readonly Step[]) => runInPty(program, interrupted.project,
        { ...interrupted.options.env, ...personMarkersUnset() }, mode, steps, 'tty', true);
      const journal = new DatabaseSync(productResourcePath(interrupted.runtime.layout, 'ledger'));
      try {
        const records = () => journal.prepare('SELECT command_id, intent, delivered FROM workspace_deliveries').all();
        const restart = (steps: readonly Step[]) => inPty(interrupted.project, { ...interrupted.options.env, TEST_LANGUAGE: lang }, 'restart',
          [['READY', '/deliver\r'], [check, 'r'], ...steps]);
        const checkWhilePublishing = async () => {
          try {
            await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000 });
            const live = await restart([[uncertain, '', 'fresh']]);
            expect(live.output).toContain(lang === 'en' ? 'Another publisher may be active' : 'Başka bir süreç yayın yapıyor olabilir');
            expect(live.output).not.toContain(drop);
            expect(live.output).not.toContain(absent);
            expect(live.output).not.toContain(ready);
          } finally { await writeFile(join(interrupted.root, 'interrupt'), ''); }
        };
        const [publisher] = await Promise.all([launch('interrupt-before-ref', [['d diff', 'y']]), checkWhilePublishing()]);
        expect(publisher.status).toBe(-9);
        const initial = records();
        expect(initial).toEqual([{ command_id: expect.any(String), intent: expect.any(String), delivered: 0 }]);
        const { ref, commit } = JSON.parse(String(initial[0]!.intent)).plan;
        expect(await interrupted.deliveries()).toEqual([]);
        await expect(interrupted.git('cat-file', '-e', commit)).rejects.toMatchObject({ code: 1 });
        if (lang === 'en') {
          const marked = await runInPty(program, interrupted.project, { ...interrupted.options.env, ...personMarkersUnset(), AI_AGENT: '1' },
            'restart', [['READY', '/deliver\r'], [check, 'r'], ['DELIVERY_INTERACTIVE_REQUIRED', '', 'fresh']]);
          expect(marked.output).not.toContain(drop);
        }
        const released = await restart([[drop, 'd', 'fresh'], [ready, '', 'fresh']]);
        expect(released.output).toContain(absent);
        expect(records()).toEqual(initial);
        expect(await interrupted.deliveries()).toEqual([]);
        const result = await launch('cli-deliver', [['Check the original delivery', 'y']]);
        expect(result.status).toBe(1);
        expect(result.output).toContain('never started');
        expect(result.output).toContain('/deliver');
        expect(await interrupted.deliveries()).toEqual([]);
        await restart([[drop, 'd', 'fresh'], [ready, 'y', 'fresh'], [done, '', 'fresh']]);
        expect(records()).toEqual([{ ...initial[0], delivered: 1 }]);
        expect(await interrupted.deliveries()).toEqual([`${ref} ${commit}`]);
        expect(await interrupted.source()).toEqual(original);
        if (lang === 'en') {
          // Losing the reference after publication leaves the commit in the source. Never offer a retry.
          journal.exec('UPDATE workspace_deliveries SET delivered=0');
          await interrupted.git('update-ref', '-d', ref);
          const unknown = await launch('cli-deliver', [['Check the original delivery', 'y']]);
          const window = await restart([['still unknown', '', 'fresh']]);
          for (const view of [unknown, window]) {
            const text = stripVTControlCharacters(view.output).replace(/[│┃\s]+/gu, '');
            for (const part of [String(initial[0]!.command_id), commit, `git -C ${interrupted.project} rev-parse --verify ${ref}`,
              'deckent run inspect --scope s --id r', 'target could not be verified', 'still unknown']) expect(text).toContain(part.replace(/\s/gu, ''));
            expect(text).not.toContain('Anotherpublisher');
            expect(view.output).not.toContain(drop);
          }
          expect(records()).toEqual(initial);
          expect(await interrupted.deliveries()).toEqual([]);
        }
      } finally { journal.close(); }
    }
  });

  it('working-tree mode (R9n/R9p): the worker starts from the uncommitted files without the secrets; a company deny is a typed refusal; y writes onto the WIP line with the Run\'s own mode', async () => {
    const secrets = { '.env': 'TOKEN=synthetic-env\n', 'secret.pem': 'synthetic-pem\n' };
    const f = await fixture({ deliveryMode: 'working-tree', beforeRun: async project => { await writeFile(join(project, 'todo.txt'), 'untracked\n');
      for (const [path, text] of Object.entries(secrets)) await writeFile(join(project, path), text); await symlink('/etc/hostname', join(project, 'link.txt')); } });
    const before = await f.refs(), head = await f.git('rev-parse', 'HEAD'), index = await readFile(join(f.project, '.git/index'));
    // The Run's private base: the WIP line and the untracked file; no withheld content there or in the person's repository (audited, never hashed).
    const runBase = join(productResourcePath(f.runtime.layout, 'workspaces'), 'run-bases', createHash('sha256').update(JSON.stringify({ scopeId: 's', runId: 'r' })).digest('hex'));
    expect(await execute('/usr/bin/git', ['-C', runBase, 'show', 'HEAD:note.txt']).then(out => out.stdout)).toBe('owner-wip\n');
    expect(await execute('/usr/bin/git', ['-C', runBase, 'show', 'HEAD:todo.txt']).then(out => out.stdout)).toBe('untracked\n');
    for (const text of Object.values(secrets)) for (const root of [runBase, f.project]) await expect(execute('/usr/bin/git', ['-C', root, 'cat-file', '-e', gitBlobOid(Buffer.from(text), 'sha1')])).rejects.toBeDefined();
    const audit = await openSqliteAuditStore(productResourcePath(f.runtime.layout, 'ledger'), { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' });
    try { expect(audit.page('s', 0, 100).map(record => record.event.subject).filter(subject => subject.kind === 'worker-tree-excluded').flatMap(subject => 'entries' in subject ? subject.entries : [])
      .filter(entry => entry.by === 'working-tree-base' && !entry.path.startsWith('.deckent/')).map(entry => entry.path).sort()).toEqual(['.env', 'link.txt', 'secret.pem']); } finally { audit.close(); }
    // Owner "ayar + şirket politikası": a company deny of deliver-working-tree refuses typed; nothing is written, no fallback to a reference.
    const grants = JSON.parse(await readFile(productResourcePath(f.runtime.layout, 'policy'), 'utf8'));
    await writeFile(productResourcePath(f.runtime.layout, 'policy'), JSON.stringify({ ...grants, restrictions: [{ id: 'no-files', actions: ['deliver-working-tree'], scopes: 'all', principals: 'all', resource: { kind: 'attempt', ids: 'all' } }] }), { mode: 0o600 });
    await expect(deliverConfiguredWorkspaceIntegration(f.project, { schemaVersion: 1, commandId: 'denied', identity: f.identity, integrationCommandId: 'candidate' }, f.options)).rejects.toMatchObject({ code: 'DELIVERY_WORKING_TREE_DENIED' });
    // L1c: a company require-approval on it has no approval path here: a typed refusal, never silently ignored.
    await writeFile(productResourcePath(f.runtime.layout, 'policy'), JSON.stringify({ ...grants, grants: [...grants.grants, { id: 'ask-files', effect: 'require-approval', actions: ['deliver-working-tree'], scopes: 'all', principals: 'all', resource: { kind: 'attempt', ids: 'all' } }] }), { mode: 0o600 });
    await expect(deliverConfiguredWorkspaceIntegration(f.project, { schemaVersion: 1, commandId: 'asked', identity: f.identity, integrationCommandId: 'candidate' }, f.options)).rejects.toMatchObject({ code: 'DELIVERY_WORKING_TREE_APPROVAL_UNSUPPORTED' });
    await writeFile(productResourcePath(f.runtime.layout, 'policy'), JSON.stringify(grants), { mode: 0o600 });
    // Mode pinning: the config changes back to reference after the Run began; the Run still delivers into the files.
    await writeFile(f.configPath, JSON.stringify({ ...JSON.parse(await readFile(f.configPath, 'utf8')), execution: { ...JSON.parse(await readFile(f.configPath, 'utf8')).execution, deliveryMode: 'reference' } })); clearConfigCache();
    expect(await readFile(join(f.project, 'note.txt'), 'utf8')).toBe('owner-wip\n');
    const result = await inPty(f.project, f.options.env, 'window', [...opening, ...decide('y'), ['no commit, index and branches unchanged.', '']]);
    expect(result.output).toContain('Yes: the change is written into your files (no commit'); expect(result.output).not.toContain('refs/deckent/deliveries/');
    expect(result.output).not.toContain('Adopt commit'); expect(result.output).toContain('Written into your files (no commit)');
    expect(await readFile(join(f.project, 'note.txt'), 'utf8')).toBe('after\n'); expect(await readFile(join(f.project, 'added.txt'), 'utf8')).toBe('new\n');
    await expect(readFile(join(f.project, 'removed.txt'))).rejects.toMatchObject({ code: 'ENOENT' }); expect(await readFile(join(f.project, 'todo.txt'), 'utf8')).toBe('untracked\n');
    expect(await f.refs()).toEqual(before); expect(await f.git('rev-parse', 'HEAD')).toBe(head); expect(await readFile(join(f.project, '.git/index'))).toEqual(index);
    // L1c: the delivered row names the rollback. This fixture's ledger Run is still `running` (only its view is finished), so its private base is kept:
    // a base goes only once the Run is terminal and nothing of it awaits delivery.
    expect(result.output.replace(/[│┃\s]+/gu, '')).toContain('toputthefilesback,run:deckenttaskintegration-rollback--scopes--runr--taskt'); // F-W10: the command on its own line, no backticks
    expect(JSON.parse(await readFile(join(runBase, 'deckent-base.json'), 'utf8'))).toMatchObject({ run: { scopeId: 's', runId: 'r' } });
  });

  it('n writes nothing: no candidate, no reference, no object', async () => {
    const f = await fixture(), before = await f.refs(), source = await f.source();
    const result = await inPty(f.project, f.options.env, 'window', [...opening, ...decide('n'), ['Delivery left waiting: Ship useful change', '']]);
    expect(result.output).toContain(WINDOW);
    expect(await f.refs()).toEqual(before); expect(await f.source()).toEqual(source);
    const shell = await runInPty(program, f.project, { ...f.options.env, ...personMarkersUnset() }, 'cli-deliver', [['d diff', 'n']], 'tty', true);
    expect(shell.status).toBe(1);
    expect(shell.output).toContain('Delivery left waiting');
    expect(await f.refs()).toEqual(before); expect(await f.source()).toEqual(source);
    // A local claim refused after yes leaves the candidate intact. Dropping it only opens a preview.
    const db = new DatabaseSync(productResourcePath(f.runtime.layout, 'ledger'));
    try {
      db.exec("CREATE TRIGGER refuse_claim BEFORE INSERT ON workspace_deliveries BEGIN SELECT RAISE(ABORT,'fixture'); END");
      const dropped = await inPty(f.project, f.options.env, 'window', [...opening, ...decide('y'),
        ['r show its record', 'r', 'fresh'], ['Drop command', 'd', 'fresh'], [READY_HINT, '', 'fresh']]);
      expect(dropped.output).toContain('never started');
      expect(db.prepare('SELECT command_id FROM workspace_integrations WHERE manifest IS NOT NULL').all()).toHaveLength(1);
      expect(db.prepare('SELECT command_id FROM workspace_deliveries').all()).toEqual([]);
      expect(await f.deliveries()).toEqual([]);
    } finally { db.close(); }
  });

  it('a source changed after the patch is refused in human words with the next step; nothing is written', async () => {
    const f = await fixture();
    // The owner commits a change to an affected file after the patch was made: the base the patch was made on is no longer the source.
    await writeFile(join(f.project, 'note.txt'), 'changed by the owner\n'); await f.git('-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'moved base');
    const before = await f.refs();
    const result = await inPty(f.project, f.options.env, 'window', [...opening, [WINDOW, ''], ...decide('y', 'Next: ', 'Esc close'), ['Esc close', '']]);
    expect(result.output).toMatch(/ERR PATCH_(?:BASE_ADVANCED|CONFLICT)/u);
    expect(await f.refs()).toEqual(before); expect(await f.deliveries()).toEqual([]);
    // M-32 keeps the patch's read-only diff list on failure: Enter inspects, Esc closes. No queue is composed, so no re-prepare key.
    expect(result.output).not.toContain('r: re-prepare on current base');
  });

  it('with a configured target, adoption needs a second y: n keeps the branch, y moves it to the delivered commit', async () => {
    for (const answer of ['n', 'y', 'grant', 'required', 'newly-required'] as const) {
      const branch = answer === 'grant' ? 'review' : 'adopted', target = 'refs/heads/' + branch, moves = answer === 'y' || answer === 'grant';
      const f = await fixture({ adoptionTargets: answer === 'grant' ? [] : [target] });
      await f.git('branch', branch, f.base);
      // The coding attempt is evaluated (accepted) first: adoption requires the accepted Task, as on the CLI.
      await grant(f, ['read-output', 'evaluate']);
      await evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluation', identity: f.identity, expectedRevision: (await f.runtime.store.loadRun('s', 'r'))!.revision }, f.options);
      await grant(f, ['read-output', 'prepare-integration', 'deliver-integration', 'adopt-integration']);
      // The original Run is the only coding Run. A new requirement after preview is checked before the branch can move.
      const config = JSON.parse(await readFile(f.configPath, 'utf8'));
      config.execution.adoption.verification = { kind: 'coding', required: true, criteria: [{ evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };
      if (answer === 'required') await writeFile(f.configPath, JSON.stringify(config));
      const source = await f.source(), choose = 'y adopt into the selected branch';
      const steps: Step[] = [...opening, ...decide('y')];
      if (answer === 'n') {
        const db = new DatabaseSync(productResourcePath(f.runtime.layout, 'ledger'));
        try { db.exec("CREATE TRIGGER refuse_adoption BEFORE INSERT ON workspace_adoptions BEGIN SELECT RAISE(ABORT,'fixture'); END"); }
        finally { db.close(); }
        steps.push([choose, 'y'], ['r show its record', 'r', 'fresh'], ['Drop command', 'd', 'fresh']);
      }
      if (answer === 'grant') steps.push(['p review permission', 'p', 'fresh'], ['y allow this target', 'y', 'fresh']);
      if (answer === 'newly-required') steps.push([choose, 'y', 'fresh', [f.configPath, JSON.stringify(config)]], ['deckent task integration-adopt', '']);
      else if (answer === 'required') steps.push([choose, 'y'], ['deckent run create', '']);
      else steps.push([choose, moves ? 'y' : 'n', 'fresh'], moves ? ['Adopted into ' + target, ''] : ['Not adopted into a branch; the delivery is recorded at', '']);
      const result = await inPty(f.project, f.options.env, 'window', steps);
      if (answer === 'n') expect(result.output).toContain('never started');
      if (answer === 'grant') {
        expect(result.output).toContain('Allow refs/heads/review for adoption?');
        const audit = new DatabaseSync(productResourcePath(f.runtime.layout, 'ledger'), { readOnly: true });
        try {
          const events = audit.prepare('SELECT record FROM audit_events').all().map(row => JSON.parse(String(row['record'])).event);
          expect(events.filter(event => event.subject.kind === 'config-change' && event.subject.keyPath === 'execution.adoption.targets'))
            .toEqual([expect.objectContaining({ scopeId: 's', policyRevision: 'delivery-window' })]);
        } finally { audit.close(); }
        expect(JSON.parse(await readFile(f.configPath, 'utf8')).execution.adoption.targets).toEqual([target]);
      } else expect(result.output).toContain('After delivery, adopting into a branch is a separate choice: refs/heads/adopted');
      const [line] = await f.deliveries(); const commit = line!.split(' ')[1]!;
      expect(await f.git('rev-parse', target)).toBe(moves ? commit : f.base);
      if (answer === 'required' || answer === 'newly-required') {
        expect(result.output).toContain(answer === 'required' ? '--verify-delivery' : '--delivery-command-id');
        expect(result.output).not.toMatch(/<delivery>|<branch>|<run>|<new-id>/u);
      }
      if (moves) expect(result.output).toContain(`Adopted: ${target} ${f.base} → ${commit}`);
      expect(result.output).not.toContain(CONFIRM_BODY); // both port cards matched the window's shown consent
      expect((await f.source()).head).toBe(source.head); expect((await f.source()).status).toBe(source.status);
      for (const close of track.cleanup.splice(0).reverse()) await close();
    }
  });

  it('Y1: a required verification is chosen in the window; the real adoption binds that Run and shows the command ids for rollback', async () => {
    const target = 'refs/heads/adopted', f = await fixture({ adoptionTargets: [target] });
    await f.git('branch', 'adopted', f.base);
    await grant(f, ['read-output', 'evaluate']);
    await evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluation', identity: f.identity, expectedRevision: (await f.runtime.store.loadRun('s', 'r'))!.revision }, f.options);
    // The installation requires a verification Run of kind `verify` (process exit 0); the kind runs on the same pinned image.
    const config = JSON.parse(await readFile(f.configPath, 'utf8'));
    const profile = structuredClone(config.admission.registry.profiles[0]); profile.id = 'fixture-verify'; profile.parameters.argv = ['node', '-e', 'process.exit(0)'];
    config.admission.registry.profiles.push(profile); config.admission.registry.kinds.push({ kind: 'verify', profile: { id: profile.id, version: 1 } });
    config.execution.adoption.verification = { kind: 'verify', required: true, criteria: [{ evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };
    await writeFile(f.configPath, JSON.stringify(config)); clearConfigCache();
    const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
    await writeFile(productResourcePath(f.runtime.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'verify-window', restrictions: [], grants: [
      { id: 'run', effect: 'allow', actions: ['create', 'reserve', 'inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r', 'v'] } },
      { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
      { id: 'attempt', effect: 'allow', actions: ['execute', 'read-output', 'evaluate', 'prepare-integration', 'deliver-integration', 'adopt-integration'], scopes: ['s'], principals,
        resource: { kind: 'attempt', ids: 'all' } },
      { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
    ] }), { mode: 0o600 });
    track.cleanup.push(async () => {
      const bound = (await f.runtime.store.loadRun('s', 'v'))?.bindings[0]?.identity, record = bound && await f.runtime.store.loadBoundDispatch(bound);
      if (record) { const supervisor = await DockerSupervisor.restoreProfile(record.profile); await supervisor.cancel(record.request); await supervisor.release(record.request); }
    });
    const result = await inPty(f.project, f.options.env, 'verify', [...opening, ...decide('y'), ['y adopt into the selected branch', 'y'],
      // No Run is recorded for this delivery, so none is preset: the person picks the row, then says yes.
      ['No row is chosen', '\x1b[B'], ['› Run v · task check · accepted', 'y', 'fresh'], ['Adopted: refs/heads/adopted', '']]);
    const dir = process.env['Y1_CAPTURE_DIR'];
    if (dir) await writeFile(join(dir, 'deliver-adopt-verified-en.txt'), stripVTControlCharacters(result.output));
    const [line] = await f.deliveries(), commit = line!.split(' ')[1]!;
    expect(await f.git('rev-parse', target)).toBe(commit);
    expect(result.output).toContain('Verification for refs/heads/adopted: choose an accepted Run of kind verify');
    const db = new DatabaseSync(productResourcePath(f.runtime.layout, 'ledger'), { readOnly: true });
    let rows: { command_id: string; intent: string }[];
    try { rows = db.prepare('SELECT command_id, intent FROM workspace_adoptions').all() as never; } finally { db.close(); }
    expect(rows).toHaveLength(1);
    const intent = JSON.parse(rows[0]!.intent), adoptionId = rows[0]!.command_id;
    expect(intent).toMatchObject({ command: { verificationRunId: 'v', verificationKind: 'verify', targetRef: target }, verification: { runId: 'v', kind: 'verify', commit } });
    // BETA-BELGE rollback gap: the adoption's own command id (and the delivery's) are in the window's result line.
    const flat = stripVTControlCharacters(result.output).replace(/[│┃\s]+/gu, '');
    expect(adoptionId).toMatch(/^terminal-adopt-/u);
    expect(flat).toContain(`verifiedbyRunv·adoptioncommand${adoptionId}`);
    expect(flat).toContain(`deliverycommand${intent.command.deliveryCommandId}`);
  });

  it('a session that is not a verified terminal is refused before any candidate is prepared, even when the answer would be yes', async () => {
    const f = await fixture(), before = await f.refs();
    // Piped input (without the runner's markers, so only the pipe refuses), then (M1) a real PTY whose process carries an AI-agent marker:
    // the preview is read, the delivery is refused.
    for (const [stdin, marker] of [['piped-input', {}], ['tty', { CLAUDECODE: '1' }]] as const) {
      const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, program, 'port-direct']), JSON.stringify([['"response"', '']]), stdin],
        { cwd: f.project, env: { ...personEnv({ ...process.env, ...f.options.env }), ...marker }, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
      const output = (JSON.parse(stdout) as { output: string }).output, line = output.split(/\r?\n/u).find(value => value.startsWith('{"response"'));
      expect(JSON.parse(line!)).toEqual({ response: { ok: false, code: 'DELIVERY_INTERACTIVE_REQUIRED' } });
      expect(await f.refs()).toEqual(before);
      expect((await inspectConfiguredWorkspaceIntegration(f.project, { schemaVersion: 1, identity: f.identity, commandId: 'direct-candidate' }, f.options)).status).toBe('absent');
    }
    // M1 round 2 + round 10 (reviewer 3859): the marker list changes while the Workline is open (this project's layer; the installation layer is
    // the run's shared test home) and now names a variable this terminal carries. The window shows the worker's changes and the refusal before
    // any delivery question; no y is taken.
    const projectConfig = join(f.project, '.deckent/config.json');
    const marked = await runInPty(program, f.project, { ...f.options.env, ...personMarkersUnset(), [LATE_MARKER]: '1' }, 'window',
      [[opening[0]![0], opening[0]![1], 'fresh', [projectConfig, await lateMarkerConfig(projectConfig)]], ...opening.slice(1), [WINDOW, CTRL_O], ['To confirm a new delivery', '']]);
    expect([marked.output.includes('note.txt | +1 -1'), marked.output.includes(READY_HINT), await f.refs(), await f.deliveries()]).toEqual([true, false, before, []]);
  });
});
