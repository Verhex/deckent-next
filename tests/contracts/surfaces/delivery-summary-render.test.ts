import { unpermittedAsk } from '../support/delivery-ask.js';
import { deliveryCardText } from '#surfaces/core/effect-confirmation/index.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectDeliverySummary, AUTONOMY_HOLD_REASONS, DELIVERY_MODEL_VERDICTS, DELIVERY_RISK_FLAGS, DELIVERY_SUMMARY_ACTIONS, deliverySummarySchema, targetQueueViewSchema,
  type DeliverySummary, type QueueConsent } from '#engine/index.js';
import { ErrorRegistry, MESSAGE_KEYS } from '#platform/index.js';
import { deliveryLines } from '#surfaces/core/terminal-delivery/index.js';
import { terminalDeliveryPort, type DeliveryPreview } from '#surfaces/core/delivery-port/index.js';
import { deliveryWindowLabels } from '#surfaces/core/work-labels/index.js';
import { deliverySummaryFixture } from '../support/delivery-summary-fixture.js';
import { homeEnv } from '../support/host-platform.js';
import { consentSummaryLines, consentSummaryOperation, queueSummaryRequest, readConsentSummaries, renderAutonomyShadow, renderDeliverySummary, summaryListCells,
  DELIVERY_RENDER_LIMITS } from '#surfaces/core/delivery-summary/index.js';

/** TESLIM-KARTI-OZET renderer (alpha.53 A2): bounded human lines in EN/TR, claims vs system, honest withheld/unavailable, no shadow on the card. */
const identity = { scopeId: 'scope', runId: 'run', layoutRevision: 'layout', taskId: 'task', attemptId: 'attempt', generation: 1 };
const evidence = { evaluator: { id: 'process-exit', version: 1 }, kind: 'exit-code', independent: false } as const;
function summary(patch: Partial<DeliverySummary> = {}): DeliverySummary {
  return deliverySummarySchema.parse({ schemaVersion: 1, operation: 'deliver', subject: identity, target: { state: 'available', id: 'refs/heads/feature', protected: false },
    title: { source: 'work-input', text: 'Login banner fix' }, outcome: { state: 'available', claim: true, summary: 'Banner fixed.', truncated: false },
    acceptance: { verdict: 'accepted', criteriaCount: 2, evidence: [evidence] },
    tests: { worker: { state: 'available', claim: true, passed: 2, failed: 0, notRun: 1, unknown: 0 },
      verification: { state: 'available', runId: 'queue-verify-1', phase: 'accepted', evidence: [evidence] } },
    model: { state: 'available', requested: { channelId: 'channel', modelId: 'model-x' }, verdict: 'verified' },
    risk: { class: 'small', workClass: 'small', protectedTarget: false, sizeBucket: 'tiny', flags: ['evidence-not-independent'] },
    actions: DELIVERY_SUMMARY_ACTIONS.deliver,
    change: { state: 'available', adapter: 'workspace-patch', files: 2, added: 10, removed: 2, topPaths: ['src/a.ts', 'src/b.ts'], topPathsOmitted: 3, scope: 'in-scope', outOfScope: [], outOfScopeCount: 0 },
    ...patch });
}
describe('renderDeliverySummary', () => {
  it('renders the full card in English with claims labelled and the system verification named', () => {
    expect(renderDeliverySummary(summary(), 'en')).toEqual([
      'Work: Login banner fix', 'Deliver this result to refs/heads/feature',
      "Worker's own report (a claim, not checked): Banner fixed.",
      'Changed: 2 files, +10 −2', 'Main paths: src/a.ts, src/b.ts (+3 more)',
      'Accepted · 2 criteria · on: exit code · content not independently verified',
      'Worker-reported checks (claim): 2 passed, 0 failed, 1 not run, 0 unknown',
      'System verification (queue-verify-1): accepted · on: exit code · content not independently verified',
      'Model channel/model-x: verified', 'Risk: small task · the change is very small · proof only from the worker; check it yourself',
      'Yes: the result is published · No: nothing is published']);
  });
  it('renders Turkish for the same card', () => {
    const lines = renderDeliverySummary(summary(), 'tr');
    expect(lines[0]).toBe('İş: Login banner fix');
    expect(lines).toContain('Kabul edildi · 2 ölçüt · dayanak: ' + lines[5]!.split('dayanak: ')[1]);
    expect(lines.at(-1)).toBe('Evet: sonuç yayımlanır · Hayır: hiçbir şey yayımlanmaz');
    expect(lines[2]).toContain('beyan');
    // R9q (owner D5): risk words say what it is and what to do, without internal terms.
    expect(lines).toContain('Risk durumu: küçük iş · değişiklik çok küçük · kanıt yalnız işçiden; sonucu kendin kontrol et');
    // F2-2: a task not classed small with a tiny change says both in one sentence, in Turkish, without the raw bucket id.
    expect(renderDeliverySummary(summary({ risk: { ...summary().risk, class: 'other', workClass: 'feature' } }), 'tr').at(-2)).toBe('Risk durumu: değişiklik çok küçük, ama iş küçük iş sınıfında değil · kanıt yalnız işçiden; sonucu kendin kontrol et');
  });
  it('says plainly when sections are withheld or unavailable', () => {
    const lines = renderDeliverySummary(summary({ outcome: { state: 'withheld' }, change: { state: 'withheld' }, model: { state: 'unavailable' },
      title: { source: 'untitled' }, target: { state: 'unavailable' }, tests: { worker: { state: 'unavailable' }, verification: { state: 'withheld' } } }), 'en').join('\n');
    expect(lines).toContain('Work: (no title recorded)'); expect(lines).toContain('the target (not known)');
    expect(lines).toContain('Worker\'s own report: not shown (you may not read it)'); expect(lines).toContain('Changed: not shown (you may not read it)');
    expect(lines).toContain('Model: unknown'); expect(lines).toContain('Worker-reported checks: none recorded'); expect(lines).toContain('System verification: not shown');
    expect(renderDeliverySummary(summary({ change: { state: 'unavailable' } }), 'tr').join('\n')).toContain('Değişen: bilinmiyor');
  });
  it('names out-of-scope paths, unscoped work and unverified acceptance with its flags', () => {
    const lines = renderDeliverySummary(summary({ acceptance: { verdict: 'accepted-unverified', criteriaCount: 0, evidence: [] },
      risk: { class: 'other', workClass: null, protectedTarget: true, sizeBucket: null, flags: ['out-of-scope', 'protected-target'] },
      change: { state: 'available', adapter: 'workspace-patch', files: 1, added: 1, removed: 0, topPaths: ['x.ts'], topPathsOmitted: 0, scope: 'out-of-scope', outOfScope: ['x.ts'], outOfScopeCount: 4 } }), 'en').join('\n');
    expect(lines).toContain('Outside the allowed scope (4): x.ts (+3 more)'); expect(lines).toContain('Accepted, but the content was not independently verified · 0 criteria · on: no evidence recorded');
    // A5 #12: one file and one criterion are singular (EN).
    expect(lines).toContain('Changed: 1 file, +1 −0');
    const card = (count: number) => deliveryCardText({ operation: 'deliver-integration', title: 'T', runId: 'r', taskId: 't', resource: 'refs/x', from: 'a', to: 'b', changes: true,
      files: Array.from({ length: count }, (_, index) => ({ path: `f${index}` })), added: 1, removed: 0 } as never, 'en', [], 0);
    expect(card(1)).toContain('1 file; +1 / -0 lines'); expect(card(2)).toContain('2 files; +1 / -0 lines');
    expect(renderDeliverySummary(summary({ acceptance: { verdict: 'accepted', criteriaCount: 1, evidence: [] } }), 'en').join('\n')).toContain('Accepted · 1 criterion · on:');
    expect(lines).toContain('Risk: the task is not classed as small work; look over the change · protected target · files outside the asked area changed; check them · protected target; approve with care');
    expect(renderDeliverySummary(summary({ change: { state: 'available', adapter: 'workspace-patch', files: 1, added: 0, removed: 0, topPaths: [], topPathsOmitted: 0, scope: 'unscoped', outOfScope: [], outOfScopeCount: 0 } }), 'en')).toContain('No scope was declared for this work');
  });
  it('renders every model verdict (incl. start-name-matched and provider-chosen), operation and flag in both locales without unresolved keys or placeholders', () => {
    for (const locale of ['en', 'tr'] as const) {
      for (const verdict of DELIVERY_MODEL_VERDICTS) {
        const text = renderDeliverySummary(summary({ model: { state: 'available', requested: { channelId: 'cursor', modelId: 'm' }, verdict } }), locale).join('\n');
        expect(text).not.toMatch(/\{\w+\}|cli\.worker|delivery\./);
      }
      for (const operation of ['deliver', 'adopt', 'rollback'] as const) {
        const text = renderDeliverySummary(summary({ operation, actions: DELIVERY_SUMMARY_ACTIONS[operation] }), locale).join('\n');
        expect(text).not.toMatch(/\{\w+\}|delivery\./);
      }
      expect(renderDeliverySummary(summary({ risk: { class: 'other', workClass: null, protectedTarget: null, sizeBucket: null, flags: [...DELIVERY_RISK_FLAGS] } }), locale).join('\n')).not.toMatch(/delivery\./);
      // R9q: the usual subscription-worker flags fit one risk line uncut at every change size, so each one's advice stays visible.
      for (const sizeBucket of ['tiny', 'small', 'medium', 'large'] as const) {
        const usual = renderDeliverySummary(summary({ risk: { class: 'other', workClass: null, protectedTarget: null, sizeBucket, flags: ['evidence-not-independent', 'model-not-verified', 'verification-missing'] } }), locale).at(-2)!;
        expect(usual.endsWith('…')).toBe(false); expect(usual).toContain(locale === 'en' ? 'try it first' : 'önce sen dene');
      }
    }
    const provider = renderDeliverySummary(summary({ model: { state: 'available', requested: { channelId: 'cursor', modelId: 'm' }, verdict: 'provider-chosen' } }), 'en').join('\n');
    expect(provider).toContain('left to the provider (cursor)');
  });
  it('bounds long values, strips terminal control sequences and redacts secrets', () => {
    const lines = renderDeliverySummary(summary({ title: { source: 'work-input', text: 'a\u001b[31mred\u001b[0m' }, outcome: { state: 'available', claim: true, summary: 'x'.repeat(240), truncated: true } }), 'en', { maxLineChars: 80 });
    for (const line of lines) { expect([...line].length).toBeLessThanOrEqual(80); expect(line).not.toContain('\u001b'); }
    expect(lines[2]!.endsWith('…')).toBe(true);
  });
  it('is deterministic and does not mutate the summary', () => {
    const input = summary(); const before = JSON.stringify(input);
    expect(renderDeliverySummary(input, 'en')).toEqual(renderDeliverySummary(input, 'en')); expect(JSON.stringify(input)).toBe(before);
  });
});
describe('renderAutonomyShadow', () => {
  it('renders the would-deliver and would-hold one-liners with every hold reason in both locales', () => {
    expect(renderAutonomyShadow({ verdict: 'would-deliver', reasons: [] }, 'en')).toBe('Rule off · would have delivered');
    expect(renderAutonomyShadow({ verdict: 'would-deliver', reasons: [] }, 'tr')).toBe('Kural kapalı · teslim ederdi');
    expect(renderAutonomyShadow({ verdict: 'would-hold', reasons: ['target-protected', 'size-over-bound'] }, 'tr')).toBe('Kural kapalı · bekletirdi: korumalı hedef, değişiklik çok büyük');
    for (const locale of ['en', 'tr'] as const) expect(renderAutonomyShadow({ verdict: 'would-hold', reasons: AUTONOMY_HOLD_REASONS }, locale, { maxLineChars: 5000 })).not.toMatch(/delivery\.|\{/);
  });
  it('is never part of the card lines (the consent prompt shows the card only)', () => {
    expect(renderDeliverySummary(summary(), 'en').join('\n')).not.toMatch(/Rule off/);
    expect(MESSAGE_KEYS.filter(key => key.startsWith('delivery.shadow.')).length).toBeGreaterThan(0);
  });
});

/** alpha.53 A3: the card helpers every surface shares (request facts, consent block, list cells, brief window lines). */
describe('delivery card helpers (alpha.53 A3)', () => {
  const view = (over: Record<string, unknown> = {}) => targetQueueViewSchema.parse({ schemaVersion: 1, commandId: 'q1', identity, operation: 'delivery',
    target: { kind: 'git-ref', id: 'refs/heads/integration' }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
    state: 'awaiting-confirmation', outcome: null, revision: 1, observedAt: 1, freshness: 'last-known', position: 1, nextAction: 'confirm-batch', responsibility: 'human',
    basis: { observed: 'o', effective: 'e', candidate: 'c' }, verification: null, evidenceRefs: [], reason: null, ...over });
  it('a queue ticket asks for its own verification Run and the git verdict the ticket already carries (protected / passed preparation / unknown)', () => {
    expect(queueSummaryRequest(view(), 8)).toEqual({ schemaVersion: 1, identity, operation: 'adopt', target: { id: 'refs/heads/integration', protected: false },
      verificationRunId: null, ticketCommandId: 'q1', topPaths: 8 });
    expect(queueSummaryRequest(view({ basis: null }), 8).target).toEqual({ id: 'refs/heads/integration', protected: null });
    expect(queueSummaryRequest(view({ basis: null, state: 'settled', outcome: 'target-protected', nextAction: 'select-target' }), 8).target?.protected).toBe(true);
    expect(queueSummaryRequest(view({ operation: 'rollback' }), 8).operation).toBe('rollback');
    expect(queueSummaryRequest(view(), 0, consentSummaryOperation('publish')).operation).toBe('deliver');
    expect(consentSummaryOperation('adopt')).toBe('adopt'); expect(consentSummaryOperation('rollback')).toBe('rollback');
  });
  it('consent summaries keep item order; an unreadable ticket is null; a failed reader degrades to nulls; no paths are asked for', async () => {
    const consent = { operation: 'publish' as const, items: ['q1', 'gone', 'q3'].map(commandId => ({ commandId, from: 'a', to: 'b', candidateDigest: 'c'.repeat(64), verificationReceipt: 'd'.repeat(64), changes: [] })) };
    const asked: unknown[] = [], inspect = async (id: string) => id === 'gone' ? null : view({ commandId: id });
    const read = await readConsentSummaries(consent, inspect, async requests => { asked.push(...requests); return requests.map(request => summary({ title: { source: 'work-input', text: request.ticketCommandId! } })); });
    expect(read.map(row => row?.title)).toEqual([{ source: 'work-input', text: 'q1' }, undefined, { source: 'work-input', text: 'q3' }]);
    expect(read[1]).toBeNull(); expect(asked).toMatchObject([{ operation: 'deliver', topPaths: 0 }, { operation: 'deliver', topPaths: 0 }]);
    expect(await readConsentSummaries(consent, inspect, async () => { throw new Error('ledger-gone'); })).toEqual([null, null, null]);
    // A change that is there but could not be read opens no card; one with no evidence at all is said on it, as before.
    await expect(readConsentSummaries(consent, inspect, async requests => requests.map(() => summary({ change: { state: 'unavailable', unread: true } })))).rejects.toMatchObject({ code: 'PATCH_UNAVAILABLE' });
    await expect(readConsentSummaries(consent, inspect, async requests => requests.map(() => summary({ change: { state: 'withheld', unread: true } })))).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(readConsentSummaries(consent, inspect, async requests => requests.map(() => summary({ change: { state: 'withheld' } })))).resolves.toBeDefined();
    await expect(readConsentSummaries(consent, inspect, async requests => requests.map(() => summary({ change: { state: 'unavailable' } })))).resolves.toBeDefined();
    expect(await readConsentSummaries(consent, async () => { throw new Error('socket'); }, async () => { throw new Error('not-called'); })).toEqual([null, null, null]);
  });
  it('the consent block names what the yes approves, one block per ticket, and has no shadow words', () => {
    expect(consentSummaryLines([], 'en')).toEqual([]);
    const lines = consentSummaryLines([summary(), null], 'tr');
    expect(lines[0]).toBe('Özet (evetiniz yalnızca aşağıdaki kesin kartı onaylar):'); expect(lines[1]).toBe('İş: Login banner fix');
    expect(lines.at(-1)).toBe('Özet: gösterilemez (yetki ya da kayıt yok)'); expect(lines.join('\n')).not.toMatch(/Kural kapalı/u);
  });
  it('a brief block leaves out title, operation and files (the window shows them) but never acceptance, risk or actions', () => {
    const brief = renderDeliverySummary(summary(), 'en', { omit: ['title', 'operation', 'change'] });
    expect(brief.join('\n')).not.toMatch(/Work:|Deliver this result|Changed:|Main paths/u);
    expect(brief[0]).toContain("Worker's own report"); expect(brief.at(-2)).toMatch(/^Risk: /u); expect(brief.at(-1)).toMatch(/^Yes: /u);
  });
  it('list cells: a bounded title, one risk word and the shadow word; a missing summary or shadow is a dash', () => {
    const long = summary({ title: { source: 'work-input', text: 'x'.repeat(80) } }), cells = summaryListCells(long, { verdict: 'would-deliver', reasons: [] }, 'tr');
    expect([...cells.title]).toHaveLength(DELIVERY_RENDER_LIMITS.listTitleChars); expect(cells.title.endsWith('…')).toBe(true);
    expect(cells).toMatchObject({ risk: 'küçük', shadow: 'teslim ederdi' });
    expect(summaryListCells(summary({ risk: { ...summary().risk, class: 'other' } }), { verdict: 'would-hold', reasons: ['size-unknown'] }, 'en')).toMatchObject({ risk: 'other', shadow: 'would hold' });
    expect(summaryListCells(null, null, 'en')).toEqual({ title: '—', risk: '—', shadow: '—' });
  });
});

// The delivery window's summary rows (moved from terminal-delivery-window.test.ts, which keeps the window's interaction rows).
const BASE = 'b'.repeat(40), COMMIT = 'c'.repeat(40), REF = `refs/deckent/deliveries/${'d'.repeat(64)}`, WORDS = deliveryWindowLabels('en');
// alpha.53 A3 (TESLIM-KARTI-OZET): the window and its port carry the shared summary ABOVE every exact card; no shadow line ever reaches a consent card.
describe('delivery card summaries in the window and its port (alpha.53 A3)', () => {
  const target = { key: 'k', scopeId: 's', runId: 'r', taskId: 'task', title: 't' }, identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 };
  const preview: DeliveryPreview = { target, identity, files: [{ path: 'note.txt', added: 1, removed: 1 }], added: 1, removed: 1, source: 'SRC', base: BASE, proposal: 'PROP',
    outOfScope: [], adoptionTargets: [], verification: null };
  const ticket = targetQueueViewSchema.parse({ schemaVersion: 1, commandId: 'q1', identity, operation: 'delivery', target: { kind: 'git-ref', id: 'refs/heads/integration' },
    display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
    state: 'awaiting-confirmation', outcome: null, revision: 1, observedAt: 1, freshness: 'last-known', position: 1, nextAction: 'confirm-batch', responsibility: 'human',
    basis: { observed: 'o', effective: 'e', candidate: 'c' }, verification: null, evidenceRefs: [], reason: null });
  const consent: Omit<QueueConsent, 'capability'> = { schemaVersion: 1, digest: 'd'.repeat(64), operation: 'publish', expiresAt: 2_000_000_000_000, target: ticket.target, display: ticket.display,
    items: [{ commandId: 'q1', from: BASE, to: COMMIT, candidateDigest: 'c'.repeat(64), verificationReceipt: 'e'.repeat(64), changes: ['note.txt'] }] };
  const texts = (entry: Parameters<typeof deliveryLines>[0], locale: 'en' | 'tr' = 'en') => deliveryLines(entry, deliveryWindowLabels(locale)).map(row => row.spans.map(part => part.text).join(''));
  const base = { target, delivered: null, adopted: null, selected: 0 };
  it('F3: the actual delivery card separates an output-bound review from system verification', () => {
    const card = (locale: 'en' | 'tr', reviewed: boolean, bound = identity, acceptedCause?: string) => {
      const run = { graph: { tasks: [{ id: 'task', dependencies: [], acceptanceCriteria: ['exit'], workInput: { task: 'Write' } },
        { id: 'r', dependencies: ['task'], acceptanceCriteria: ['review'] }], criterionDefinitions: [
        { id: 'exit', evaluator: evidence.evaluator }, { id: 'review', evaluator: { id: 'independent-review', version: 1 }, parameters: { maxCorrections: 1 } }] },
        execution: { tasks: [{ taskId: 'r', agent: { agentId: 'judge', name: 'Deniz' } }] }, bindings: [{ identity: bound }],
        progress: [{ taskId: 'task', phase: 'accepted', acceptedCause }, { taskId: 'r', phase: reviewed ? 'accepted' : 'failed' }] };
      const summary = projectDeliverySummary({ identity, operation: 'deliver', run: run as never, target: null, verification: null, model: null, change: null, report: null });
      return texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview, workingTree: true, summary } }, locale).join('\n');
    };
    const en = card('en', true), tr = card('tr', true);
    expect(en).toContain('Independent reviewer Deniz (judge) accepted this output');
    expect(tr).toContain('Bağımsız inceleyici Deniz (judge) bu çıktıyı kabul etti');
    expect(en).toContain('Model judgment bound to this output');
    expect(tr).toContain('Bu çıktıya bağlı model hükmü');
    expect(en + tr).not.toMatch(/not independently verified|bağımsız doğrulanmadı|proof only from the worker|kanıt yalnız işçiden|System verification.*accepted/);
    const personal = card('en', true, identity, 'worker-unverified');
    expect(personal).toContain('accepted by a person');
    expect(personal).not.toContain('not independently verified');
    expect(card('en', false)).toContain('content not independently verified');
    expect(card('tr', true, { ...identity, generation: 2 })).not.toContain('Deniz');
  });
  it('ready: the brief summary (claim, acceptance, checks, model, risk, yes/no) stands above "where"; title and files are the window\'s own rows', () => {
    const rows = texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview, summary: deliverySummaryFixture() } });
    const claim = rows.findIndex(row => row.startsWith("Worker's own report")), where = rows.indexOf(WORDS.where);
    expect(claim).toBeGreaterThan(rows.findIndex(row => row.includes('note.txt'))); expect(where).toBeGreaterThan(claim);
    expect(rows.slice(claim, where).at(-1)).toBe('Yes: the target moves to this result · No: the target stays as it is');
    // F2-4: a working-tree delivery says yes/no once, in its own sentence (no second "Yes:" from the summary).
    const tree = texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview, workingTree: true, summary: deliverySummaryFixture() } as DeliveryPreview });
    expect(tree.filter(row => row.startsWith('Yes: '))).toEqual([WORDS.whereFiles]);
    const files = { ...preview, workingTree: true, summary: deliverySummaryFixture() } as DeliveryPreview, card = { resource: REF, from: BASE, to: 'PREVIEW', files: true }; // DW round 6: a held files card
    const heldRows = texts({ ...base, stage: { kind: 'ready' }, preview: files, uncertain: 'd1', sent: { delivery: { candidate: 'c1', delivery: 'd1', preview: files, card } } });
    expect(heldRows).toContain(`The last card answered yes in this terminal: Writes into your files (no commit) · base ${BASE} · preview PREVIEW`); expect(heldRows.filter(row => /Yes: |No: |Written into/u.test(row))).toEqual([]); expect(heldRows).toContain('From the earlier preview of Attempt a#1 (not read again):'); const evidence = heldRows.slice(heldRows.indexOf('From the earlier preview of Attempt a#1 (not read again):') + 1); // DW round 7/8: its evidence, labelled with its Attempt
    for (const start of ["Worker's own report", 'Accepted · 2 criteria', 'System verification (queue-verify-1)', 'Model channel/model-x', 'Risk: ']) expect(evidence.filter(row => row.startsWith(start)), start).toHaveLength(1);
    expect(rows.join('\n')).not.toMatch(/Work: |Changed: |Main paths/u);
    expect(texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview, summary: null } })).toContain('Summary: not available (no permission or no record)');
    // B22-8 (c): loading an already-delivered result names that read, not the patch check.
    const delivered = { ref: REF, commit: COMMIT, commandId: 'd1' };
    expect(texts({ ...base, stage: { kind: 'loading' }, preview: null, delivered }).at(-1)).toBe('Reading the delivered result…');
    // B22-8 (i): a declined or timed-out adoption card of a recorded delivery never says that nothing was written.
    const declined = texts({ ...base, stage: { kind: 'failed', error: 'DECLINED', code: 'DELIVERY_CONFIRMATION_DECLINED' }, preview: { ...preview, adoptionTargets: ['refs/heads/main'] }, delivered });
    expect(declined).not.toContain(WORDS.next['DELIVERY_CONFIRMATION_DECLINED']); expect(declined).toContain('No branch moved; delivery d1 stays recorded. /deliver opens its adoption step again.');
    // B22-8 (j, k): the verification step is headed with the kind its Run list read; a failed read never says that none exists; a capped read says so.
    const verifying = (verify: NonNullable<Parameters<typeof deliveryLines>[0]['verify']>) => texts({ ...base, stage: { kind: 'verify' }, delivered,
      preview: { ...preview, adoptionTargets: ['refs/heads/main'], verification: { kind: 'drawn-kind', required: true } }, verify });
    const listed = verifying({ runs: [], selected: 0, status: '', kind: 'listed-kind', capped: 200 });
    expect(listed).toContain('Verification for refs/heads/main: choose an accepted Run of kind listed-kind'); expect(listed.join('\n')).not.toContain('drawn-kind');
    // A capped search says only that it reached its limit (the inventory order is not by age): no "newest" claim, more may exist.
    expect(listed).toContain('No accepted Run of kind listed-kind was found before the search stopped at its limit of 200 Runs started on the delivered commit; one may still exist on it.');
    const cappedSome = verifying({ runs: [{ runId: 'v1', taskId: 't' }], selected: 0, status: '', kind: 'listed-kind', capped: 200 }).join('\n');
    expect(cappedSome).toContain('The search stopped at its limit of 200 Runs started on the delivered commit; more accepted Runs of kind listed-kind may exist on it and are not listed here.');
    for (const locale of ['en', 'tr'] as const) expect(JSON.stringify(deliveryWindowLabels(locale))).not.toMatch(/newest|en yeni/u);
    expect(verifying({ runs: [], selected: 0, status: 'RUNS-READ-FAILED', kind: 'listed-kind', unread: true }).join('\n')).not.toMatch(/No accepted Run/u);
    expect(texts({ ...base, stage: { kind: 'ready' }, preview })).toEqual(texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview } }));
  });
  it('queue consent: the summary block is above the exact card, the card rows are unchanged and exact, and no shadow words appear', () => {
    const stage = { kind: 'queue-confirm' as const, view: consent, resolve: () => undefined };
    const plain = deliveryLines({ ...base, stage, preview: null }, WORDS), withSummary = deliveryLines({ ...base, stage: { ...stage, summaries: [deliverySummaryFixture()] }, preview: null }, WORDS);
    const card = WORDS.queue!.card(consent).split('\n');
    expect(withSummary.slice(-card.length).map(row => row.spans.map(part => part.text).join(''))).toEqual(plain.slice(-card.length).map(row => row.spans.map(part => part.text).join('')));
    expect(withSummary.slice(-card.length).every(row => row.exact)).toBe(true);
    const shown = withSummary.map(row => row.spans.map(part => part.text).join(''));
    expect(shown[1]).toBe('Summary (your yes approves the exact card below, nothing else):'); expect(shown[2]).toBe('Work: Login banner fix');
    expect(shown.join('\n')).not.toMatch(/Rule off|would have/u);
  });
  it('queue status: the ticket summary stands above the status card once read; a failed read says its error, the ticket and returned outcomes only; loading names the read', () => {
    const rows = texts({ ...base, stage: { kind: 'queue' }, preview: null, queue: ticket, queueSummary: deliverySummaryFixture() }, 'tr');
    expect(rows[1]).toBe('İş: Login banner fix'); expect(rows.indexOf(deliveryWindowLabels('tr').queue!.status(ticket).split('\n')[0]!)).toBeGreaterThan(1);
    expect(texts({ ...base, stage: { kind: 'queue' }, preview: null, queue: ticket }, 'tr')[1]).not.toBe('İş: Login banner fix');
    // B22-8 (h): while the ticket awaits confirmation, y opens the exact publication card (the window's own line); the summary's yes/no line is not shown.
    const awaiting = texts({ ...base, stage: { kind: 'queue' }, preview: null, queue: ticket, queueSummary: deliverySummaryFixture() });
    expect(awaiting.filter(row => row.startsWith('Yes: '))).toEqual([]); expect(awaiting).toContain(WORDS.ticketYes);
    expect(texts({ ...base, stage: { kind: 'queue' }, preview: null, queue: { ...ticket, state: 'queued', nextAction: 'wait-service' }, queueSummary: deliverySummaryFixture() })).not.toContain(WORDS.ticketYes);
    // B22-8 (e): while a confirmation or preparation runs, the step does not say to press r (r reads nothing until that call ends).
    const running = texts({ ...base, stage: { kind: 'queue-working' }, preview: null, queue: ticket });
    expect(running.at(-1)).toBe('Waiting for the service or verification…'); expect(running.join('\n')).not.toMatch(/press r/iu);
    const lostRead = [{ preview, queueResult: 'RETURNED-OUTCOME' }, { preview: null, patch: { ...preview, diffs: [{ path: 'src.js', lines: ['+W'], hidden: 0, unavailable: null }] } }].map(extra => texts({ ...base, stage: { kind: 'failed', error: 'READ-LOST', code: 'QUEUE_UNAVAILABLE', read: true }, queue: ticket, ...extra }).join('\n'));
    expect(lostRead[0]).toContain('RETURNED-OUTCOME'); for (const shown of lostRead) expect(shown).not.toMatch(/stay unchanged|nothing (more )?was written|note\.txt|src\.js/iu);
    for (const shown of lostRead) expect(shown).toMatch(/READ-LOST\nIntegration target: refs\/heads\/integration\n[^]*\nQueue q1 · [^\n]* · Awaiting human confirmation · /u); // DW round 8: the error and the ticket as last read
    // DW round 8: a refused confirmation keeps the earlier preview under its Attempt with no consent or no-write line; a later one keeps the saved outcomes and its typed next step, unless that step says nothing was written; a settled ticket's returned reason stays on its line.
    const refused = (code: string, extra = {}) => texts({ ...base, stage: { kind: 'failed', error: 'CONFIRM-REFUSED', code }, queue: ticket, preview: { ...preview, summary: deliverySummaryFixture() }, ...extra });
    const first = refused('QUEUE_UNAVAILABLE'), later = refused('DELIVERY_INTERACTIVE_REQUIRED', { queueResult: 'RETURNED-OUTCOME' }).join('\n'), stale = refused('PATCH_BASE_ADVANCED').join('\n');
    expect(later).toContain('RETURNED-OUTCOME'); expect(later).toContain('Next: to confirm a new delivery, adoption or rollback, open an unmarked interactive terminal');
    for (const shown of ['From the earlier preview of Attempt a#1 (not read again):', 'note.txt | +1 -1', 'Risk: small task']) expect(first.find(row => row.startsWith(shown)), shown).toBeDefined();
    for (const shown of [first.join('\n'), later, stale]) expect(shown).not.toMatch(/stay unchanged|nothing (more )?was written|Yes: |SRC/iu);
    expect([texts({ ...base, stage: { kind: 'loading' }, preview: null, queue: ticket }).at(-1), texts({ ...base, stage: { kind: 'loading' }, preview: null, uncertain: 'd1' })[1]]).toEqual(['Reading the queue ticket…', 'Checking that a person can answer in this terminal…']);
    expect(WORDS.queue!.result({ settledPrefix: 1, items: [{ commandId: 'q1', published: true, state: 'settled', reason: 'QUEUE_CONFLICT' }] })).toContain(`q1: settled (published). ${ErrorRegistry.createError('QUEUE_CONFLICT', { locale: 'en' }).message}`);
  });
  it('the card of a part built on parts that are already there shows what its yes changes on the current base, not its stored patch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'deckent-effective-port-')); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}');
    const source = { adapter: { id: 'git', version: 1 } }, file = (text: string) => ({ mode: '100644', digest: text, text }), stored = { source, changes: [{ path: 'a.txt', before: null, after: file('new') }, { path: 'theirs.txt', before: null, after: file('theirs') }] }, effective = { source, changes: [{ path: 'a.txt', before: file('old'), after: file('new') }] };
    const port = (more: object) => terminalDeliveryPort(root, { inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }), previewWorkspacePatch: async () => ({ patch: stored }),
      checkWorkspaceIntegration: async () => ({ observation: { source: 'SRC', head: BASE }, proposal: 'PROP', scope: { status: 'in-scope' }, ...more }), prepareWorkspaceIntegration: async () => ({}),
      renderUnifiedDiff: (path: string, before: string | null, after: string | null) => [`--- ${path}`, `+++ ${path}`, ...before === null ? [] : [`-${before}`], ...after === null ? [] : [`+${after}`]].join('\n'), interactiveDelivery: () => ({}), askDelivery: unpermittedAsk } as never, { env: homeEnv(join(root, 'home')) })!;
    expect(await port({ effective }).preview(target)).toMatchObject({ files: [{ path: 'a.txt', added: 1, removed: 1 }], added: 1, removed: 1, diffs: [{ path: 'a.txt' }] });
    expect(await port({}).preview(target)).toMatchObject({ files: [{ path: 'a.txt', added: 1, removed: 0 }, { path: 'theirs.txt', added: 1, removed: 0 }], added: 2, removed: 0 });
  });
  it('the port reads summaries only with a reader bound: the preview asks for the direct delivery facts, consent asks per ticket, status per ticket', async () => {
    const asked: unknown[] = [];
    const reader = async (_root: string, requests: readonly { verificationRunId: string | null }[]) => { asked.push(...requests); return requests.map(() => deliverySummaryFixture()); };
    const root = mkdtempSync(join(tmpdir(), 'deckent-summary-port-')); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}');
    const handlers = (describe?: typeof reader) => ({ inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }),
      previewWorkspacePatch: async () => ({ patch: { changes: [] } }), checkWorkspaceIntegration: async () => ({ observation: { source: 'SRC', head: BASE }, proposal: 'PROP', scope: { status: 'in-scope' } }),
      prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: () => '', interactiveDelivery: () => ({}), askDelivery: unpermittedAsk,
      deliveryQueue: { inspectTargetQueue: async () => ({ schemaVersion: 1, record: ticket }) },
      confirmDeliveryQueue: async (_query: unknown, ask: (view: unknown) => Promise<string>) => { await ask(consent); return { settledPrefix: 0, items: [] }; },
      ...(describe ? { describeDeliverySummaries: describe } : {}) });
    const options = { env: homeEnv(join(root, 'home')) }, bound = terminalDeliveryPort(root, handlers(reader) as never, options)!, unbound = terminalDeliveryPort(root, handlers() as never, options)!;
    expect((await bound.preview(target)).summary).toMatchObject({ title: { text: 'Login banner fix' } });
    expect(asked.shift()).toEqual({ schemaVersion: 1, identity, operation: 'deliver', target: null, verificationRunId: null, topPaths: 0 });
    let seen: readonly unknown[] = ['unset'];
    await bound.queue!.confirm('s', 'q1', async (_view, summaries) => { seen = summaries; return 'closed'; });
    expect(seen).toHaveLength(1); expect(asked.shift()).toMatchObject({ operation: 'deliver', topPaths: 0, target: { id: 'refs/heads/integration', protected: false } });
    expect(await bound.queue!.summary!(ticket)).toMatchObject({ schemaVersion: 1 }); expect(asked.shift()).toMatchObject({ operation: 'adopt', topPaths: DELIVERY_RENDER_LIMITS.cardTopPaths });
    expect(await unbound.preview(target)).not.toHaveProperty('summary'); expect(unbound.queue!.summary).toBeUndefined();
    await unbound.queue!.confirm('s', 'q1', async (_view, summaries) => { seen = summaries; return 'closed'; }); expect(seen).toEqual([]);
  });
  it('whether parts wait behind a ticket comes from one bounded read; what a long history hides is not claimed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'deckent-behind-port-')); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}');
    let reads = 0, page: (limit: number) => object[] = () => []; const row = (position: number | null, id = 'refs/heads/integration') => ({ commandId: `q-${position}`, target: { kind: 'git-ref', id }, position }), mine = { ...row(1), identity: { scopeId: 's' } } as never;
    const queue = terminalDeliveryPort(root, { inspectInventory: async () => ({}), previewWorkspacePatch: async () => ({}), checkWorkspaceIntegration: async () => ({}), prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: () => '', interactiveDelivery: () => ({}), askDelivery: unpermittedAsk,
      confirmDeliveryQueue: async () => ({}), deliveryQueue: { listTargetQueue: async (input: { limit: number }) => { reads++; return { schemaVersion: 1, records: page(input.limit) }; } } } as never, { env: homeEnv(join(root, 'home')) })!.queue!;
    for (const [rows, behind] of [[[row(1), row(2)], true], [[row(1), row(null), row(2, 'refs/heads/other')], false]] as const) { page = () => [...rows]; expect(await queue.behind!(mine)).toBe(behind); }
    reads = 0; page = limit => reads > 1 ? [row(2)] : Array.from({ length: limit }, () => row(null)); expect(await queue.behind!(mine)).toBe(false); expect(reads).toBe(1);
  });
});
