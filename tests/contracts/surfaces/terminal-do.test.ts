import { once } from 'node:events';
import { appendFileSync } from 'node:fs';
import { setImmediate as yieldToInput } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { planRun } from '../../../src/index.js';
import { approvalRecordSchema } from '#domain/index.js';
import { DeckentError, ErrorRegistry, formatHumanError, snapshotKnownSecrets, t } from '#platform/index.js';
import { brainProviderFixture } from '../support/brain-provider.js';
import type { RunView } from '#engine/index.js';
import type { WorklineApproval, WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { brainProposalCardLines, brainProposalLines } from '#surfaces/core/run-planning/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { pendingBrainFixture } from '../support/brain-proposal.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { createWorklineLedgerPorts } from '../support/cli-ledger-ports.js';
const mounted: ReturnType<typeof mountWorkline>[] = [];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const view of mounted.splice(0)) view.instance.unmount();
  for (const close of cleanups.splice(0)) await close(); vi.restoreAllMocks(); });
const words = { planning: 'PLANNING', cancelHint: 'Esc / Ctrl+C cancel', requestHint: 'Write /do <intent>' };
const run = { schemaVersion: 3, runId: 'r', scopeId: 's', revision: 1, cancellationRequested: false, state: { kind: 'running' },
  tasks: [{ id: 'task', phase: 'pending', taskBrief: { task: 'Purchase readback', model: null }, resultBrief: null }] } as unknown as RunView;
it.skipIf(process.platform === 'win32').each(['en', 'tr'] as const)('/do displays the real inactive-model refusal in %s before provider or proposal', async locale => {
  const f = await brainProviderFixture({ model: 'inactive' }); cleanups.push(f.close);
  let failure: unknown;
  const view = mountWorkline({ errorText: error => { failure = error; return formatHumanError(error, { locale, noColor: true }); },
    doPlan: { ...words, lines: result => brainProposalLines(result, locale),
      plan: (intent, commandId, signal) => planRun(f.project, { schemaVersion: 1, scopeId: 's', commandId, intent }, f.options, signal) } });
  mounted.push(view); await settle(40); view.stdin.write('/do Prepare purchase\r');
  await until(() => view.stdout.text.includes('MODEL_NOT_ACTIVATED'), 'typed inactive-model result');
  expect(failure).toMatchObject({ code: 'MODEL_NOT_ACTIVATED', params: { scope: 's', model: f.reference.modelId } });
  expect(view.stdout.text).toContain(locale === 'tr' ? 'kapsamında etkin değil' : 'not active in scope');
  expect(view.stdout.text).toContain('deckent models activate'); expect(f.posts).toBe(0);
  if (process.env.DECKENT_L1_FRAME_PROOF) appendFileSync(process.env.DECKENT_L1_FRAME_PROOF, `\n## DO inactive ${locale}\n${view.stdout.frame}\n`);
});
const risk = {
  en: 'A path and rule name do not show whether the content is safe. If you approve an unregistered real secret, the worker can read it and send it to the model provider. You may decline.',
  tr: 'Yol ve kural adı içeriğin güvenli olup olmadığını göstermez. Sisteme kayıtlı olmayan gerçek bir sırrı onaylarsanız işçi onu okuyup model sağlayıcısına gönderebilir. Onayı reddedebilirsiniz.',
};
const reasons = {
  en: { cut: 'This approval cannot be granted because its stored package review is incomplete. If the package is too large, you can use deckent coding template --allow-dependencies --kind <kind> --scope <id> to approve reuse before requesting the work again.',
    hidden: 'Part of the package review is hidden in this window, so use deckent approval inspect --input <file|-> --json to read the stored review. Keep this card open and, while the request is pending, use /approvals or deckent approval decide in another terminal to decide. Leaving this decision card with Esc sends a denial.' },
  tr: { cut: 'Saklanan paket incelemesi eksik olduğu için bu kayıt onaylanamaz. Paket çok büyükse işi yeniden istemeden önce deckent coding template --allow-dependencies --kind <kind> --scope <id> ile yeniden kullanıma izin verebilirsiniz.',
    hidden: 'Paket incelemesinin bir bölümü bu pencerede gizlendiği için saklanan incelemeyi deckent approval inspect --input <dosya|-> --json ile okuyabilirsiniz. Karar vermek için bu kartı açık tutun ve istek hâlâ beklerken başka bir terminalde /approvals ya da deckent approval decide komutunu kullanın. Bu karar kartından Esc ile çıkmak ret gönderir.' },
};
it.each(['y', 'n'])('/do preserves the rich-terminal intent; the actual approval card %s precedes replay and Run navigation; stored reviews govern /do and /approvals decisions', async key => {
  const pending = pendingBrainFixture(), plans: { intent: string; id: string }[] = [], decisions: string[] = [];
  const history: string[] = [];
  let decision: 'allow' | 'deny' | null = null;
  const approval: WorklineApproval = { approvalId: 'brain-approval', runId: 'r', taskId: '-', requester: 'owner', revision: 0,
    status: 'pending', decision: null, summary: 'Create the proposed Run', expiresAt: pending.proposal.approval!.expiresAt };
  const ledger: WorklineLedgerPorts = { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => decision === 'allow' ? ['r'] : [],
    inspectRun: async () => decision === 'allow' ? run : null, listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', observedAt: Date.now(), sources: [] }),
    listApprovalPage: async () => ({ items: decision ? [] : [approval], nextAfter: null }),
    decideApproval: async (target, answer) => { expect(target.approvalId).toBe(approval.approvalId); decision = answer; decisions.push(answer);
      return { ...target, status: 'decided', revision: 1, decision: answer, startWork: async () => { throw new Error('/do carries its own plan through'); } }; } };
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en') }, ledger, pollMs: 60_000,
    inputHistory: { load: async () => [], append: entry => { history.push(entry.text); } }, doPlan: { ...words,
      async plan(intent, id) { plans.push({ intent, id }); return decision ? { ...pending, run: decision === 'allow' ? run : null,
        proposal: { ...pending.proposal, status: decision === 'allow' ? 'accepted' : 'rejected', approval: null } } : pending; },
      lines: result => brainProposalLines(result, 'en'), cardLines: result => brainProposalCardLines(result, 'en'), dirty: { check: async () => 'STARTS FROM LAST COMMIT', title: 'UNCOMMITTED' } } }); mounted.push(view);
  await settle(40); view.stdin.write('/do Prepare purchase api_key=sk-fixture\r');
  await until(() => view.stdout.frame.includes('Durable business evidence'), 'actual approval preview'); expect(view.quickEscape()).toBe(false);
  // Lead 2026-11-09: uncommitted changes are one line on the Run card itself (planned at once, no card before it).
  expect(view.stdout.frame).toContain('UNCOMMITTED. STARTS FROM LAST COMMIT');
  expect(decisions).toEqual([]); expect(plans).toHaveLength(1); expect(plans[0]!.intent).toBe('Prepare purchase api_key=[REDACTED]');
  expect(history).toEqual(['/do Prepare purchase api_key=[REDACTED]']);
  // F-W2: the card's title names its origin, and the /do request stands in the conversation as the person's message (redacted like history).
  expect(view.stdout.frame).toContain('Approval needed · plan from /do'); expect(view.stdout.text).toContain('│ you\n│ /do Prepare purchase api_key=[REDACTED]'); expect(view.stdout.text).not.toContain('sk-fixture');
  // R9f: the card's preview adds only what its summary does not say (criteria here); budget, scope and the plan header stay out.
  expect(view.stdout.frame).not.toContain('no total Run spending limit is enforced'); expect(view.stdout.frame).not.toContain('Plan for Run r');
  if (process.env.DECKENT_L1_FRAME_PROOF) appendFileSync(process.env.DECKENT_L1_FRAME_PROOF, `\n## DO approval ${key}\n${view.stdout.frame}\n`);
  await settle(40); view.stdin.write(key); // slice 2: the card holds the keyboard by itself; approve/deny it, then assert the effect.
  await until(() => plans.length === 2 && view.stdout.frame.includes(key === 'y' ? 'Admitted; task outcomes are not yet accepted' : 'Rejected'), 'recorded result window');
  expect(decisions).toEqual([key === 'y' ? 'allow' : 'deny']); expect(plans[1]).toEqual(plans[0]);
  if (process.env.DECKENT_L1_FRAME_PROOF) appendFileSync(process.env.DECKENT_L1_FRAME_PROOF, `\n## DO result ${key}\n${view.stdout.frame}\n`);
  await settle(40); view.stdin.write('\u000f'); await settle(40); view.stdin.write('\r'); // the automatic result window still needs Ctrl+O (not a decision)
  if (key === 'y') await until(() => view.stdout.frame.includes('Watching'), 'tasks observation after result');
  else { await until(() => !view.stdout.frame.includes('Rejected'), 'closed'); view.stdin.write('/do Revised request\r');
    await until(() => plans.length === 3, 'new request'); expect(plans[2]!.id).not.toBe(plans[0]!.id); }

  // Run the stored-review cases once across the two keyboard cases.
  if (key === 'y') {
    view.instance.unmount();
    const secret = 'f4-package-fixture-value';
    const knownSecrets = snapshotKnownSecrets([{ name: 'F4_FIXTURE', value: secret }]);
    for (const locale of ['en', 'tr'] as const) {
      expect(t('coding.dependencies.patternRisk', {}, locale)).toBe(risk[locale]);
      expect(t('terminal.approval.window.reviewIncomplete', {}, locale)).toBe(reasons[locale].cut);
      expect(t('terminal.approval.window.reviewHidden', {}, locale)).toBe(reasons[locale].hidden);
    }
    for (const [surface, locale] of [['/do', 'en'], ['/approvals', 'tr']] as const) {
      const pending = pendingBrainFixture(), work = workSurfaceLabels(locale), digest = 'd'.repeat(64);
      const rows = Array.from({ length: 4 }, (_, index) => ({ path: `pkg/check-${index}.js`, rule: 'pattern:url-userinfo', digest }));
      const preview = [t('coding.dependencies.patternRisk', {}, locale), t('coding.dependencies.patternCount', { count: rows.length }, locale),
        ...rows.map(row => t('coding.dependencies.pattern', row, locale))];
      const rowDetails = ` · pattern:url-userinfo · ${locale === 'en' ? 'SHA-256' : 'SHA-256 özeti'} ${digest}`;
      const plan = brainProposalCardLines(pending, locale)[0]!;
      const yes = locale === 'en' ? 'Yes, once' : 'Evet, bu sefer';
      const truncated = { shown: 4, total: 6, bytes: 400, totalBytes: 600, digest, kept: '/fixture/package-review.txt' };
      // /do gates each source of hidden content. The stored-review picker can show both together.
      const cases = surface === '/do' ? ['visible', 'masked', 'control', 'cut'] as const : ['reviewable', 'cut'] as const;
      for (const kind of cases) {
        const cut = kind === 'cut' ? truncated : null;
        const decisions: unknown[] = [], approval = pending.proposal.approval!;
        const visible = kind === 'visible' || kind === 'reviewable';
        const masked = kind === 'masked' || kind === 'reviewable';
        const control = kind === 'control' || kind === 'reviewable';
        const review = cut ? preview.slice(0, cut.shown) : preview;
        let text = visible ? review[0] + '\r' + review.slice(1).join('\r\n') : review.join('\n');
        if (visible) text = text.replace('pkg/check-3.js', 'pkg/check-3\uFE0F.js');
        if (masked) text = text.replace('pkg/check-1.js', `pkg/${secret}.js`);
        if (control) text = text.replace('pkg/check-2.js', 'pkg/check-2\u001b[0m.js');
        const request = { schemaVersion: 3, approvalId: approval.approvalId, scopeId: 's', createdAt: Date.now(), expiresAt: approval.expiresAt,
          policyRevision: 'p', actionDigest: digest, requester: { id: 'owner', issuer: 'fixture', subject: 'owner' }, summary: 'Create proposed Run',
          subject: { kind: 'run-create', runId: 'r', commandId: 'create', inputDigest: digest, admissionDigest: digest, decisionRecordId: approval.decisionRecordId },
          facts: { risk: { source: 'effect-class', effectClass: 'read', authority: true }, reversibility: { kind: 'none' }, onExpiry: 'nothing-runs', requiredAssurance: 'peer-session' },
          preview: { schemaVersion: 1, argsDigest: digest, text, cut } };
        const record = approvalRecordSchema.parse({ revision: 0, status: 'pending', request, decision: null, keyId: 'fixture', mac: digest });
        const ledger = createWorklineLedgerPorts({ root: '/fixture', scopeId: 's', options: {}, locale, inspectWorkers: (async () => ({})) as never,
          inspectRun: (async () => ({ run: null })) as never, listApprovals: async () => [record],
          decideApproval: async input => { decisions.push(input); throw new Error('decision captured'); } })!;
        const labels = { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work,
          render: { ...WORKLINE_TEST_LABELS.render, hiddenCount: t('terminal.safety.hiddenCount', {}, locale) } };
        const view = mountWorkline({ labels, ledger, knownSecrets, pollMs: 60_000,
          doPlan: { ...words, plan: async () => pending, lines: result => brainProposalLines(result, locale), cardLines: result => brainProposalCardLines(result, locale) } }, 280);
        mounted.push(view);
        await view.instance.waitUntilRenderFlush();
        await until(() => view.stdout.frame.includes(labels.statusReady) && view.stdin.listenerCount('readable') > 0, 'composer ready');
        if (surface === '/do') view.stdin.write('/do Prepare purchase\r');
        else {
          view.stdin.write('/approvals\r');
          await until(() => view.stdout.frame.includes('Create proposed Run') && view.stdout.frame.includes(work.window.pick), 'approval picker');
          await view.instance.waitUntilRenderFlush();
          view.stdin.write('\r');
        }
        const compact = (text: string) => text.replace(/[│┃\s]+/gu, '');
        await until(() => view.stdout.frame.includes(risk[locale]), `${surface} approval`);
        if (process.env.DECKENT_L1_FRAME_PROOF) appendFileSync(process.env.DECKENT_L1_FRAME_PROOF, `\n## ${surface} package ${locale} ${kind}\n${view.stdout.frame}\n`);
        if (surface === '/do') expect.soft(view.stdout.frame.split(plan)).toHaveLength(2);
        expect.soft(view.stdout.frame.split(risk[locale])).toHaveLength(2);
        const hidden = surface === '/do' && (masked || control);
        if (cut || hidden) {
          if (cut) expect.soft(view.stdout.frame).toContain(cut.kept);
          expect.soft(view.stdout.frame).not.toContain(yes);
          expect.soft(view.stdout.frame).toContain(locale === 'en' ? '1. Yes unavailable (y)' : '1. Evet kullanılamıyor (y)');
          expect.soft(view.stdout.frame).toContain(locale === 'en' ? '2. No (n)' : '2. Hayır (n)');
          expect.soft(compact(view.stdout.frame)).toContain(compact(reasons[locale][cut ? 'cut' : 'hidden']));
          expect.soft(compact(view.stdout.frame)).not.toContain(compact(reasons[locale][cut ? 'hidden' : 'cut']));
          const ready = locale === 'en' ? 'Enter confirm' : 'Enter onayla';
          await until(() => view.stdout.frame.includes(ready), 'armed terminal approval');
          for (const [key, move, selected] of [[locale === 'en' ? '1' : 'y', '\u001b[A', '› 1.'], [locale === 'en' ? 'y' : '1', '\u001b[B', '› 2.']] as const) {
            // A later highlight on this card shows the input flow advanced past the shortcut.
            const read = once(view.stdin, 'readable');
            view.stdin.write(key);
            await read;
            await yieldToInput();
            view.stdin.write(move);
            await until(() => view.stdout.frame.includes(selected), 'terminal approval highlight');
            expect.soft(decisions).toEqual([]);
            expect.soft(compact(view.stdout.frame)).toContain(compact(reasons[locale][cut ? 'cut' : 'hidden']));
          }
          if (cut) {
            view.stdin.write(locale === 'en' ? '2' : 'n');
            await until(() => decisions.length > 0, 'denial on the cut-review card');
            expect.soft(decisions).toEqual([expect.objectContaining({ decision: 'deny' })]);
          }
        } else {
          expect.soft(view.stdout.frame).toContain(`1. ${yes} (y)`);
          expect.soft(compact(view.stdout.frame)).not.toContain(compact(reasons[locale].hidden));
          expect.soft(compact(view.stdout.frame)).not.toContain(compact(reasons[locale].cut));
          const paths = ['pkg/check-0.js', masked ? 'pkg/‹secret:F4_FIXTURE›.js' : 'pkg/check-1.js', control ? 'pkg/check-2<U+001B>[0m.js' : 'pkg/check-2.js', 'pkg/check-3<U+FE0F>.js'];
          const renderedRows = view.stdout.frame.split('\n').filter(line => line.includes(rowDetails));
          expect.soft(renderedRows).toHaveLength(paths.length);
          for (const [index, path] of paths.entries()) expect.soft(renderedRows[index]).toContain(path + rowDetails);
          expect.soft(view.stdout.frame).toContain(locale === 'en' ? '1 hidden characters' : '1 gizli karakter');
          expect.soft(decisions).toEqual([]);
        }
        if (masked) {
          expect.soft(view.stdout.text).not.toContain(secret);
          expect.soft(view.stdout.frame).toContain('‹secret:F4_FIXTURE›');
        }
        if (control) {
          expect.soft(view.stdout.text).not.toContain('pkg/check-2\u001b[0m.js');
          expect.soft(view.stdout.frame).toContain('pkg/check-2<U+001B>[0m.js' + rowDetails);
        }
        if (hidden) {
          view.stdin.write('\u001b');
          await until(() => decisions.length > 0, 'Esc decision on the hidden-review card');
          expect.soft(decisions).toEqual([expect.objectContaining({ decision: 'deny' })]);
        }
        view.instance.unmount();
      }
    }
  }
});
it('/do planning keeps composer input; Ctrl+C aborts that request before any approval or Run path', async () => {
  let signal: AbortSignal | undefined, aborts = 0, approvals = 0;
  const view = mountWorkline({ doPlan: { ...words, lines: () => [], plan: async (_intent, _id, received) => {
    signal = received; return new Promise((_resolve, reject) => received.addEventListener('abort', () => { aborts++; reject(new Error('cancelled')); }, { once: true }));
  } }, ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listApprovalPage: async () => { approvals++; return { items: [], nextAfter: null }; } } as never,
  pollMs: 60_000, approvalPollMs: 60_000 }); mounted.push(view);
  await settle(40); view.stdin.write('/do Prepare purchase\r'); await until(() => view.stdout.frame.includes('PLANNING'), 'planning window');
  const before = approvals; await settle(40); view.stdin.write('\u0003');
  await until(() => signal?.aborted === true && !view.stdout.frame.includes('PLANNING'), 'cancelled planning');
  expect(aborts).toBe(1); expect(approvals).toBe(before);
});
it('a cancellation crossing an already-started admission does not hide its returned durable Run identity', async () => {
  const pending = pendingBrainFixture();
  let release: ((result: typeof pending) => void) | undefined, signal: AbortSignal | undefined;
  const view = mountWorkline({ doPlan: { ...words, lines: result => brainProposalLines(result, 'en'), plan: async (_intent, _id, received) => {
    signal = received; return new Promise(resolve => { release = resolve; });
  } } }); mounted.push(view);
  await settle(40); view.stdin.write('/do Prepare purchase\r'); await until(() => view.stdout.frame.includes('PLANNING'), 'handoff');
  await settle(40); view.stdin.write('\u0003'); await until(() => signal?.aborted === true, 'local cancellation');
  release!({ ...pending, run, proposal: { ...pending.proposal, status: 'accepted', reason: null, approval: null } });
  await until(() => view.stdout.text.includes('Work started (Run r).'), 'returned admission remains visible');
});
const HERE = { title: 'RUN HERE?', effect: 'NO DELIVERY CARD', run: 'RUN-HERE-ROW', setup: 'SETUP-ROW', cancel: 'CANCEL-ROW', noWorkers: 'NEEDS GIT', noModel: 'NO MODEL: use /model', prompt: 'choose', cancelled: 'NOT RUN',
  changed: 'CHANGED {files}', unchanged: 'UNCHANGED', unread: 'UNREAD' };
const windowLabels = { labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS } };
const offerHere = (code: unknown) => code === 'RUN_ADMISSION_NOT_CONFIGURED';
it.each(['BRAIN_TIER_REFUSED', 'WORKER_CHANNEL_NOT_ACTIVE', 'WORKER_ASSIGNMENT_NONE', 'RUN_POOL_HELD', 'POLICY_DENIED', 'MODEL_NOT_ACTIVATED'])(
  'owner option A (K1/K2): /do refused with %s shows its own refusal and never runs here', async code => {
  const asked: string[] = [];
  const view = mountWorkline({ ...windowLabels, errorText: error => `REFUSED ${(error as DeckentError).code}`, completeTurn: async messages => { asked.push(String(messages.at(-1)?.content)); return 'LOCAL ANSWER'; },
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere, here: HERE, lines: () => [], plan: async () => { throw new DeckentError(code, code); } } }); mounted.push(view);
  await settle(40); view.stdin.write('/do Read package.json\r');
  await until(() => view.stdout.text.includes(`REFUSED ${code}`), 'refusal shown'); await settle(80);
  expect(asked).toEqual([]); expect(view.stdout.text).not.toContain('RUN HERE?'); expect(view.stdout.text).not.toContain('RUNS HERE');
  // F7-3 (A7): the refusal is a conversation line, not a window: the next message sends at once and the refusal stays readable above it.
  view.stdin.write('next line\r'); await until(() => asked.includes('next line'), 'the next message sends at once'); expect(view.stdout.frame).toContain(`REFUSED ${code}`);
});
it('A62: nothing set up runs directly in the terminal every time, with no worker card; the refusal and its next step come first (B2)', async () => {
  const asked: string[] = [];
  const view = mountWorkline({ ...windowLabels, errorText: error => `REFUSED ${(error as DeckentError).code}`, completeTurn: async messages => { asked.push(String(messages.at(-1)?.content).split('\n')[0]!); return 'LOCAL ANSWER'; },
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere, here: HERE, lines: () => [], plan: async () => { throw new DeckentError('RUN_ADMISSION_NOT_CONFIGURED', 'x'); } } }); mounted.push(view);
  await settle(40); view.stdin.write('/do First\r'); await until(() => view.stdout.text.includes('LOCAL ANSWER'), 'direct local turn');
  expect(asked).toEqual(['First']); expect(view.stdout.text).not.toContain('RUN HERE?');
  // B2: the fallback is never silent: the admission refusal (its code and next step, through the shared error text) precedes the run-here notice.
  expect(view.stdout.text).toContain('REFUSED RUN_ADMISSION_NOT_CONFIGURED');
  expect(view.stdout.text.indexOf('REFUSED RUN_ADMISSION_NOT_CONFIGURED')).toBeLessThan(view.stdout.text.indexOf('RUNS HERE'));
  expect(view.stdout.text).toContain('NO DELIVERY CARD'); expect(view.stdout.text).toContain('RUNS HERE');
  await until(() => view.stdout.text.includes('UNREAD'), 'honest folder observation');
  // The person's own error text may hide codes: the refusal line then names the code itself.
  const plain = mountWorkline({ ...windowLabels, errorText: () => 'NOT SET UP: use /setup', completeTurn: async () => 'LOCAL ANSWER',
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere, here: HERE, lines: () => [], plan: async () => { throw new DeckentError('RUN_ADMISSION_NOT_CONFIGURED', 'x'); } } }); mounted.push(plain);
  await settle(40); plain.stdin.write('/do Third\r'); await until(() => plain.stdout.text.includes('NOT SET UP: use /setup (RUN_ADMISSION_NOT_CONFIGURED)'), 'code named');
  view.stdin.write('/do Second\r'); await until(() => asked.length === 2, 'second direct turn'); expect(asked).toEqual(['First', 'Second']);
});
it('A62: direct terminal work preserves the effect explanation and reports the observed changed paths', async () => {
  const asked: string[] = [], trees = [{ state: 'present', files: new Map([['a.txt', '1:1']]) }, { state: 'present', files: new Map([['a.txt', '2:2'], ['b.txt', '3:3']]) }];
  const effect = 'Changes are written to this folder directly: no background Run, no delivery card and no rollback. Your mode, the sandbox and approvals still apply.';
  const view = mountWorkline({ ...windowLabels, completeTurn: async messages => { asked.push(String(messages.at(-1)?.content).split('\n')[0]!); return 'LOCAL ANSWER'; },
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere, here: { ...HERE, effect }, tree: async () => trees.shift()!, lines: () => [],
      plan: async () => { throw new DeckentError('RUN_ADMISSION_NOT_CONFIGURED', 'x'); } } }, 80, { rows: 24 }); mounted.push(view);
  await settle(40); view.stdin.write('/do First\r');
  await until(() => view.stdout.text.includes('CHANGED a.txt, b.txt'), 'two tree reads'); expect(asked).toEqual(['First']);
  expect(view.stdout.text.replace(/\s+/gu, ' ')).toContain(effect); expect(view.stdout.text).not.toContain('RUN HERE?');
});
it('A62: no chat model gives its next step without a card or effect, after the admission refusal (B2)', async () => {
  const asked: string[] = [];
  const view = mountWorkline({ ...windowLabels, errorText: error => `REFUSED ${(error as DeckentError).code}`, completeTurn: async messages => { asked.push(String(messages.at(-1)?.content)); return 'LOCAL ANSWER'; },
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere, chatReady: async () => false, here: HERE, lines: () => [], plan: async () => { throw new DeckentError('RUN_ADMISSION_NOT_CONFIGURED', 'x'); } } }); mounted.push(view);
  await settle(40); view.stdin.write('/do First\r'); await until(() => view.stdout.text.includes('NO MODEL: use /model'), 'next step');
  expect(asked).toEqual([]); expect(view.stdout.text).not.toContain('RUN HERE?'); expect(view.stdout.text).toContain('REFUSED RUN_ADMISSION_NOT_CONFIGURED');
});
it('A62: the separate welcome hands a prompt to normal chat, keeps history and never plans a worker Run', async () => {
  const asked: string[] = [], plans: string[] = [];
  const view = mountWorkline({ ...windowLabels, completeTurn: async messages => { asked.push(String(messages.at(-1)?.content).split('\n')[0]!); return 'LOCAL ANSWER'; },
    onboarding: { initial: { intent: '/do list monthly spending', destination: 'chat', scopeId: 's', folder: '', commandId: 'first-job' }, open: async () => null } as never,
    doPlan: { ...words, lines: () => [], plan: async () => { plans.push('unexpected'); throw new Error('must not plan'); } } }); mounted.push(view);
  await until(() => view.stdout.text.includes('LOCAL ANSWER'), 'normal turn'); expect(asked).toEqual(['/do list monthly spending']); expect(plans).toEqual([]);
  await settle(60); view.stdin.write('\u001b[A'); await until(() => /> ?\/do list monthly spending/u.test(view.stdout.frame), 'Up recalls first job');
});
it('A62: host permission is rechecked before local execution; a model-less normal message stays a draft without opening setup', async () => {
  let offers = 0; const asked: string[] = [], opened: unknown[] = [];
  const view = mountWorkline({ ...windowLabels, onboarding: { modelDraft: 'KEPT AS DRAFT: use /provider', open: async (_signal: AbortSignal, focus?: string) => { opened.push(focus); return null; } } as never,
    completeTurn: async messages => { asked.push(String(messages.at(-1)?.content)); throw new DeckentError('TERMINAL_CHAT_NOT_CONFIGURED', 'x'); },
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere: () => ++offers === 1, here: HERE, lines: () => [], plan: async () => { throw new DeckentError('RUN_ADMISSION_NOT_CONFIGURED', 'x'); } } }); mounted.push(view);
  await settle(40); view.stdin.write('/do First\r'); await until(() => view.stdout.text.includes('NOT RUN'), 'revoked host permission'); expect(asked).toEqual([]);
  view.stdin.write('Hello model\r'); await until(() => view.stdout.text.includes('KEPT AS DRAFT: use /provider'), 'draft guidance');
  expect(opened).toEqual([]); expect(view.stdout.text).not.toContain('TERMINAL_CHAT_NOT_CONFIGURED'); expect(asked).toHaveLength(1);
  await until(() => /> ?Hello model/u.test(view.stdout.frame), 'draft retained');
});
it('H3-R: a turn refused because the service is absent starts it once and sends the line again; a second refusal is shown, not retried', async () => {
  let starts = 0; const asked: string[] = [], users: string[][] = [];
  const view = mountWorkline({ ...windowLabels, startService: async () => { starts++; return 'SERVICE STARTED'; }, attachMentions: async () => ({ attachments: 'FILES', notes: [] }),
    completeTurn: async messages => { asked.push(String(messages.at(-1)?.content)); users.push(messages.filter(message => message.role === 'user').map(message => message.content));
      throw new DeckentError('LOCAL_RUNTIME_UNAVAILABLE', 'SERVICE ABSENT'); } }); mounted.push(view);
  await settle(40); view.stdin.write('Hello @a.txt there\r'); await until(() => view.stdout.text.includes('SERVICE STARTED'), 'service started');
  await until(() => asked.length === 2, 'line sent again'); await until(() => view.stdout.text.includes('SERVICE ABSENT'), 'second refusal shown');
  expect(starts).toBe(1); expect(asked).toEqual(['Hello @a.txt there', 'Hello @a.txt there']);
  // 267: the refused line's `@file` attachment message is rolled back with it, so the resent line carries its files once.
  expect(users).toEqual([['FILES', 'Hello @a.txt there'], ['FILES', 'Hello @a.txt there']]);
});
// alpha.60 B, owner 2026-10-31 rule (b): setup is prepared after the frame; its waiting card opens by itself only while the person has typed nothing.
// Typed-ahead keys never answer it: one line names the waiting steps and the keys stay the draft.
// Astra 2858 B-R2: the condition holds across the input hand-over — a key that arrives after the opening resolved (the hand-over gap), input
// already buffered on the card's stream, or a draft carried over from the launch shell (C) all keep the card closed; nothing typed is lost.
it('alpha.60 B (rule b): the waiting setup card opens by itself only before any key; after one, a single line says how many steps wait', async () => {
  for (const variant of ['none', 'before', 'gap', 'buffered', 'carried'] as const) {
    let prepared!: (opening: unknown) => void; const shown: string[] = [], typed = variant !== 'none';
    const opening = new Promise(resolve => { prepared = resolve; });
    const view = mountWorkline({ completeTurn: async () => 'x', ...(variant === 'carried' ? { initialDraft: { text: 'carried', pastes: [] } } : {}),
      onboarding: { opening, modelDraft: 'D', waiting: (count: number) => `SETUP WAITING ${count}`, preparing: 'SETUP PREPARING', open: async () => null, ...(variant === 'buffered' ? { pending: () => true } : {}) } as never }); mounted.push(view);
    // Walk B5: an opening still preparing after the frame says that setup is coming (and that typing first leaves it for /setup).
    if (variant === 'none') await until(() => view.stdout.text.includes('SETUP PREPARING'), 'preparing line');
    await settle(40); if (variant === 'before') { view.stdin.write('ab'); await settle(40); }
    prepared({ total: 3, notice: null, show: async () => { shown.push('card'); return { intent: null, notice: { level: 'info', text: 'AFTER THE CARD' } }; } });
    // The gap: the opening's own reaction has run (the old check point) before this key is written; the key still keeps the card closed.
    if (variant === 'gap') { await Promise.resolve(); await Promise.resolve(); view.stdin.write('ab'); }
    await until(() => view.stdout.text.includes(typed ? 'SETUP WAITING 3' : 'AFTER THE CARD'), `the opening outcome (${variant})`); await settle(40);
    expect(shown, variant).toEqual(typed ? [] : ['card']); expect(view.stdout.text.includes('SETUP WAITING'), variant).toBe(typed);
    if (variant === 'before' || variant === 'gap') expect(view.stdout.frame, variant).toMatch(/> ?ab/u);
    if (variant === 'carried') expect(view.stdout.frame).toMatch(/> ?carried/u);
  }
});
it('BeUser M-07: a plan rejected because no worker can run it shows its refusal first and never runs here', async () => {
  const pending = pendingBrainFixture(), asked: string[] = [];
  const rejected = { ...pending, run: null, reasonParams: { taskId: 'T1', workClass: 'feature', skipped: 'x: WORKER_CHANNEL_NOT_ACTIVE' },
    proposal: { ...pending.proposal, status: 'rejected', reason: 'WORKER_ASSIGNMENT_NONE', approval: null } };
  const view = mountWorkline({ errorText: error => formatHumanError(error, { locale: 'en', noColor: true }),
    completeTurn: async messages => { asked.push(String(messages.at(-1)?.content)); return 'LOCAL ANSWER'; },
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere, here: HERE, lines: result => brainProposalLines(result, 'en'), plan: async () => rejected as never } }); mounted.push(view);
  await settle(40); view.stdin.write('/do Add sub\r');
  await until(() => view.stdout.text.includes('Connect one of the listed models with /provider'), 'refusal'); await settle(80);
  expect(asked).toEqual([]); expect(view.stdout.text).not.toContain('RUN HERE?');
});

it('BeUser M-32 + alpha.64 B (v31): a chat turn\'s propose_work shows /do\'s quota wait, its one Run card carries /do\'s uncommitted-changes line, and its admitted Run goes to /tasks (typed or the first task\'s chat line, C8 F1); combined package rows appear once', async () => {
  for (const via of ['typed', 'first task'] as const) {
    // Lead 2026-11-09: the uncommitted-changes text is one line on the one Run card (no card of its own), for /do (the y/n test above) and the chat AI alike.
    const dirty = { check: async () => 'STARTS FROM LAST COMMIT', title: 'UNCOMMITTED' }, plans: string[] = [], decided: string[] = [];
    const packageReview = ['Review this purchase plan', t('coding.dependencies.patternRisk', {}, 'en'), `pkg/last.js · pattern:url-userinfo · SHA-256 ${'d'.repeat(64)}`];
    let waited!: () => void, answered!: () => void; const wait = new Promise<void>(resolve => { waited = resolve; }), answer = new Promise<void>(resolve => { answered = resolve; });
    // Astra 4023 P2-2: the first task's free text may start with an absolute path; it reaches the chat whole and once, never as a slash command.
    const intent = via === 'typed' ? 'add a third line' : '/notes add a third line', asked: string[] = [];
    let turns = 0; const streamTurn = async function* (messages: readonly { content: string }[]) {
      turns++; asked.push(messages.at(-1)!.content);
      yield { kind: 'tool' as const, phase: 'started' as const, callId: 'w1', name: 'propose_work', target: null, status: null, ms: null };
      yield { kind: 'work' as const, callId: 'w1', phase: 'planning' as const, attempt: 1 };
      yield { kind: 'work' as const, callId: 'w1', phase: 'quota-wait' as const, untilMs: Date.now() + 60_000, attempt: 2, maxAttempts: 3 };
      await wait;
      yield { kind: 'work' as const, callId: 'w1', phase: 'planning' as const, attempt: 2 };
      yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'w1', approvalId: 'run-card', revision: 0, summary: 'Plan · tasks: 1',
        preview: ['Proposed by the AI in this conversation; you decide.', ...packageReview].join('\n'),
        expiresAt: Date.now() + 600_000, tool: 'propose_work', target: null };
      await answer;
      yield { kind: 'approval' as const, phase: 'settled' as const, callId: 'w1', approvalId: 'run-card', outcome: 'allow' as const };
      yield { kind: 'work' as const, callId: 'w1', phase: 'admitted' as const, runId: 'r' };
      yield { kind: 'tool' as const, phase: 'finished' as const, callId: 'w1', name: 'propose_work', target: null, status: 'ok' as const, ms: 5 };
      yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const ledger = { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => ['r'], inspectRun: async () => run, cancelRun: vi.fn(), listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', observedAt: Date.now(), sources: [] }),
      listApprovalPage: async () => ({ items: [], nextAfter: null }),
      decideApproval: async (target: { approvalId: string }, decision: string) => { decided.push(`${target.approvalId}:${decision}`); answered(); return { ...target, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided', decision, expiresAt: 0 }; } };
    const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en') }, ledger: ledger as never, pollMs: 60_000, streamTurn: streamTurn as never,
      doPlan: { ...words, dirty, quotaWait: progress => ({ body: `WAITING ${progress.attempt}/${progress.maxAttempts}`, hint: 'Esc cancel', untilText: 'soon' }), lines: () => ['PLANNED'],
        plan: async intent => { plans.push(intent); throw new DeckentError('MODEL_NOT_ACTIVATED', 'x'); } },
      ...(via === 'first task' ? { onboarding: { initial: { intent, destination: 'chat', scopeId: 's', folder: '', commandId: 'first-job' }, open: async () => null } as never } : {}) }); mounted.push(view);
    await settle(40); if (via === 'typed') view.stdin.write('add a third line\r');
    await until(() => view.stdout.frame.includes('WAITING 2/3'), 'the /do quota wait window'); waited();
    await until(() => view.stdout.frame.includes('UNCOMMITTED. STARTS FROM LAST COMMIT'), 'the line on the one Run card');
    expect(view.stdout.frame).toContain('Proposed by the AI'); expect(view.stdout.frame).not.toContain('WAITING 2/3');
    // B5 F4: the same plan card /do opens: the plan's own summary as the sentence, no tool framing.
    expect(view.stdout.frame).toContain('Plan · tasks: 1'); expect(view.stdout.frame).not.toMatch(/tool propose_work|not classified by the tool/);
    expect(view.stdout.frame).toContain('Approval needed · plan from your chat request'); // F-W2: the title names the origin
    for (const line of packageReview) expect(view.stdout.frame.split(line)).toHaveLength(2);
    expect(view.stdout.frame).toContain('Yes, once');
    await settle(40); view.stdin.write('y'); await until(() => decided.length === 1, 'decided'); expect(decided).toEqual(['run-card:allow']);
    await until(() => view.stdout.frame.includes('Watching'), 'the admitted Run handed to /tasks'); expect(plans).toEqual([]); // the chat path never runs /do's own plan
    for (const key of 'xyz ile devam et') view.stdin.write(key);
    await until(() => view.stdout.frame.includes('xyz ile devam et') || view.stdout.frame.includes('Cancel run r?'), 'typing after admission');
    expect(view.stdout.frame).toContain('> xyz ile devam et');
    expect(view.stdout.text).not.toContain('Cancel run r?');
    // C8 F1: the first task's chat destination covers its own line only; the admitted Run's /tasks hand-off is a command, never a second chat turn.
    expect(turns).toBe(1); expect(asked[0]!.split('\n')[0]).toBe(intent); expect(view.stdout.text).not.toMatch(/You\s*\n[│ ]*\/tasks/u); expect(view.stdout.text).not.toContain('The chat turn failed');
  }
});

it('RC-C1: a company/pool stop during the model preflight cancels before the local turn', async () => {
  let open = true, checking = false, release!: () => void; const asked: string[] = [];
  const view = mountWorkline({ ...windowLabels, errorText: () => 'Nothing set up', completeTurn: async messages => { asked.push(String(messages.at(-1)?.content)); return 'LOCAL ANSWER'; },
    doPlan: { ...words, localFallback: 'RUNS HERE', offerHere: () => open, chatReady: () => new Promise<boolean>(resolve => { checking = true; release = () => resolve(true); }), here: HERE, lines: () => [], plan: async () => { throw new DeckentError('RUN_ADMISSION_NOT_CONFIGURED', 'x'); } } }); mounted.push(view);
  await settle(40); view.stdin.write('/do First\r'); await until(() => checking, 'model preflight');
  open = false; release(); await until(() => view.stdout.text.includes('NOT RUN'), 'policy recheck cancels');
  expect(asked).toEqual([]); expect(view.stdout.text).not.toContain('RUNS HERE');
});

it('D1 the first /do warns once and both requests still reach planning', async () => {
  let warnings = 0, plans = 0;
  const view = mountWorkline({ doPlan: { ...words, warning: async () => { warnings++; return 'GIT FOLDER WRITABLE'; }, lines: () => ['PLANNED'],
    plan: async () => { plans++; return { ...pendingBrainFixture(), proposal: { ...pendingBrainFixture().proposal, status: 'rejected', reason: null, approval: null } }; } } });
  mounted.push(view); await settle(40);
  view.stdin.write('/do first\r'); await until(() => plans === 1, 'first planning');
  await until(() => view.stdout.text.includes('PLANNED'), 'first result'); view.stdin.write('\u000f'); await settle(60); view.stdin.write('\u001b'); await settle(100);
  view.stdin.write('/do second\r'); await until(() => plans === 2, 'second planning');
  expect(warnings).toBe(1); expect(view.stdout.text).toContain('GIT FOLDER WRITABLE');
});

it.each(['en', 'tr'] as const)('/do keeps the command visible after a lost reply in %s', async locale => {
  const calls: string[] = [];
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale) },
    errorText: error => formatHumanError(error, { locale, noColor: true }),
    doPlan: { ...words, lines: () => [], async plan(_, id) { calls.push(id); throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT'); } } });
  mounted.push(view); await settle(40); view.stdin.write('/do Prepare purchase\r');
  await until(() => view.stdout.text.includes('RUNTIME_SERVICE_TRANSPORT'), 'lost reply');
  expect(calls).toHaveLength(1);
  expect(view.stdout.text).toContain((locale === 'tr' ? 'Komut kimliği: ' : 'Command id: ') + calls[0]);
  expect(view.stdout.text).toContain(locale === 'tr' ? 'Aynı komutu' : 'same command');
});

it.each(['en', 'tr'] as const)('an unconfirmed plan decision stops /do and identifies the approval and effect to verify in %s', async locale => {
  const pending = pendingBrainFixture(), calls: string[] = [];
  const approval: WorklineApproval = { approvalId: 'brain-approval', runId: 'r', taskId: '-', requester: 'owner', revision: 0,
    status: 'pending', decision: null, summary: 'Prepare purchase', expiresAt: pending.proposal.approval!.expiresAt };
  const ledger: WorklineLedgerPorts = { scopeId: 'scope-a', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope-a', sources: [], observedAt: 0 }; },
    async inspectRun() { return null; }, async listApprovalPage() { return { items: [approval], nextAfter: null }; },
    async decideApproval() {
      if (locale === 'en') throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
      return approval;
    } };
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale) }, ledger, pollMs: 60_000,
    errorText: error => formatHumanError(error, { locale, noColor: true }),
    doPlan: { ...words, async plan(_, id) { calls.push(id); return pending; }, lines: () => ['Review purchase'] } }, 280);
  mounted.push(view); await settle(40); view.stdin.write('/do Prepare purchase\r');
  await until(() => view.stdout.frame.includes('Review purchase'), 'plan card');
  await settle(50); view.stdin.write('y');
  await until(() => view.stdout.text.includes('deckent approval inspect brain-approval --scope scope-a'), 'verify the exact decision');
  expect(view.stdout.text).toContain(locale === 'tr' ? 'Karar ve etkisi doğrulanamadı' : 'The decision and its effect could not be verified');
  expect(view.stdout.text).not.toMatch(/call did not run|çağrı çalışmadı|recorded the decision|onayı onaylandı/u);
  expect(calls).toHaveLength(1);
  expect(view.stdout.text).toContain(calls[0]);
});
