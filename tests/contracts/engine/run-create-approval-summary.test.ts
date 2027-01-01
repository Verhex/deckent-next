import { expect, it } from 'vitest';
import { permitFitsCard, renderRunCreateApprovalSummary, runCreateSummaryRequest, type BoundRunAdmission, type RunCreate } from '#engine/index.js';
import { snapshotKnownSecrets } from '#platform/index.js';
import { mcpPrincipalRef, NATIVE_CLI_WORKER_ADAPTER_ID } from '#domain/index.js';
import { proposalFixture } from '../support/run-proposal.js';
import { fixtureExecution } from '../support/execution-registry.js';
const proposal = proposalFixture();
const command: BoundRunAdmission = { schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'run-business', graph: proposal.graph,
  proposal: { schemaVersion: 1, proposalId: 'p', digest: 'a'.repeat(64), budgetCeiling: proposal.budgetCeiling,
    requiredPermissions: [{ kind: 'task', action: 'execute', resourceId: 'purchase' }], admission: null } };
const create: RunCreate = { commandId: command.commandId, actor: proposal.proposer, graph: command.graph,
  identity: { scopeId: 's', runId: command.runId, layoutRevision: 'layout' }, now: 1, execution: fixtureExecution(command.graph),
  policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 2 }, ordering: ['task'] } };
const verdict = { decision: 'require-approval', revision: 'p1', ruleId: 'owner-purchase', reason: 'APPROVAL_REQUIRED' } as const;
it('119-rev F1: Docker and mixed cards attribute tool protection only to the native worker (EN/TR)', () => {
  const task = command.graph.tasks[0]!, row = create.execution.tasks[0]!;
  const docker = { ...row, profile: { ...row.profile, id: 'docker-profile', adapter: { id: 'docker', version: 2 } } };
  const native = { ...row, taskId: 'native-task', profile: { ...row.profile, id: 'native-profile', adapter: { id: NATIVE_CLI_WORKER_ADAPTER_ID, version: 1 } } };
  for (const locale of ['en', 'tr'] as const) {
    const only = renderRunCreateApprovalSummary(command, { ...create, execution: { ...create.execution, tasks: [docker], workerMode: { mode: 'standart', askEdits: false } } }, verdict, locale);
    expect(only).toContain(locale === 'en' ? 'Recorded worker ceiling: standard' : 'Kayıtlı işçi tavanı: standart');
    expect(only).toContain(locale === 'en' ? 'docker-profile: its own sandbox/profile limits apply; no per-tool mode check.' : 'docker-profile: kendi sandbox/profil sınırları geçerlidir; araç başına mod denetimi yoktur.');
    expect(only).not.toContain(locale === 'en' ? 'destructive commands always ask' : 'yıkıcı komutlar her zaman sorulur');
    const graph = { ...command.graph, tasks: [task, { ...task, id: 'native-task' }] };
    const mixed = renderRunCreateApprovalSummary({ ...command, graph }, { ...create, graph, execution: { ...create.execution, tasks: [docker, native], workerMode: { mode: 'standart', askEdits: false } } }, verdict, locale);
    // A5 #12: the native line sits under its own task and names no template id.
    expect(mixed).toContain(locale === 'en' ? 'The worker: per-tool mode check; lowering your mode applies; full access never passes; destructive commands always ask.' : 'İşçi: araç başına mod denetimi; modunuzu düşürmeniz uygulanır; tam erişim aktarılmaz; yıkıcı komutlar her zaman sorulur.');
    expect(mixed).not.toContain('native-profile');
    expect(mixed).toContain('docker-profile');
    const generated = renderRunCreateApprovalSummary({ ...command, graph }, { ...create, graph, execution: { ...create.execution,
      tasks: [docker, { ...native, profile: { ...native.profile, id: 'native-profile-' + 'a'.repeat(64) } }], workerMode: { mode: 'standart', askEdits: false } } }, verdict, locale);
    expect(generated).not.toContain('native-profile-'); expect(generated).not.toContain('a'.repeat(64));
  }
});
for (const locale of ['en', 'tr'] as const) it(`${locale}: durable summary uses titles/classes, permissions, ceiling and the exact asking rule`, () => {
  const text = renderRunCreateApprovalSummary(command, create, verdict, locale);
  expect(text).toContain(locale === 'tr' ? 'Plan · görevler: 1' : 'Plan · tasks: 1');
  expect(text).toContain('task'); expect(text).toContain('purchase'); expect(text).toContain('small');
  expect(text).toContain('task / execute / purchase'); expect(text).toContain(locale === 'tr' ? '2,00 $' : '$2.00'); expect(text).toContain('owner-purchase');
  expect(text).toContain(locale === 'tr' ? 'yalnız kabul anında' : 'only at admission');
  // F2-12: the plain approval requirement is said in words (no raw code); the head (title) comes before the details (rule, permissions, Run id).
  expect(text).not.toContain('APPROVAL_REQUIRED'); expect(text).toContain('run-business');
  expect(text.indexOf(locale === 'tr' ? 'Ayrıntılar:' : 'Details:')).toBeGreaterThan(text.indexOf('• task'));
  expect(text.indexOf(locale === 'tr' ? 'Ayrıntılar:' : 'Details:')).toBeLessThan(text.indexOf('owner-purchase'));
  // R9: a Run with a worker shows the recorded worker ceiling; without one the card has no such line.
  const line = locale === 'tr' ? 'Kayıtlı işçi tavanı: ' : 'Recorded worker ceiling: ';
  expect(text).not.toContain(line);
  const ai = renderRunCreateApprovalSummary(command, { ...create, actor: { ...create.actor, ...mcpPrincipalRef(create.actor) } }, verdict, locale);
  expect(ai).toContain(locale === 'tr' ? "İş AI'ın kendi yürütme izinleriyle başlar; bu kart eksik politika izni vermez."
    : "Work starts under the AI's own execution permissions; this card grants no missing policy permission.");
  expect(text).not.toContain(locale === 'tr' ? 'AI\'ın kendi yürütme' : "AI's own execution");
  expect(renderRunCreateApprovalSummary(command, { ...create, actor: { ...create.actor, ...mcpPrincipalRef(create.actor) },
    execution: { ...create.execution, workerMode: { mode: 'full-auto', askEdits: true } } }, verdict, locale))
    .toContain(locale === 'tr' ? 'tam otomatik, düzenlemeler için onayla' : 'full auto, with approval for edits');
  for (const [workerMode, word] of [[{ mode: 'full-auto', askEdits: false }, locale === 'tr' ? 'tam otomatik' : 'full auto'], [{ mode: 'standart', askEdits: true }, locale === 'tr' ? 'dikkatli' : 'careful']] as const)
    expect(renderRunCreateApprovalSummary(command, { ...create, execution: { ...create.execution, workerMode } }, verdict, locale)).toContain(line + word);
});
it('raw create reports undeclared permissions/ceiling/class; a registry gate is distinct from a policy rule', () => {
  const raw = { schemaVersion: command.schemaVersion, commandId: command.commandId, scopeId: command.scopeId, runId: command.runId, graph: command.graph };
  const graph = { ...raw.graph, tasks: raw.graph.tasks.map(task => ({ id: task.id, kind: task.kind, dependencies: task.dependencies, acceptanceCriteria: task.acceptanceCriteria })) };
  const noRule = { decision: verdict.decision, revision: verdict.revision, reason: verdict.reason };
  // The raw create's execution is resolved from its own graph (as admission does): since the ATAMA-0 seed every Core class freezes an
  // acceptance profile, reusing the proposal graph's execution would seal that graph's class and the card would rightly name it.
  const text = renderRunCreateApprovalSummary({ ...raw, graph }, { ...create, graph, execution: fixtureExecution(graph) }, noRule);
  expect(text).toContain('work class: not declared'); expect(text).toContain('Also mentioned by the proposal (advisory, not evaluated, grants nothing): not declared');
  expect(text).not.toContain('Checked by policy at the start');
  expect(text).toContain('Declared budget ceiling: not declared'); expect(text).toContain('no standing permission covers this work, so it asks you first'); // A5 #12: no internal registry words
});
it('redacts complete fields before cutting and again after ANSI/control reconstruction, including known secrets', () => {
  const task = command.graph.tasks[0]!;
  const hexSecret = '0123456789abcdef'.repeat(4);
  const known = snapshotKnownSecrets([{ value: 'private-fixture-value', name: 'FIXTURE' }, { value: hexSecret, name: 'HEX' }]);
  const id = 'x'.repeat(70) + 'sk-approval-fixture-token' + '\u001b[31m private-fixture-value\u001b[0m';
  const graph = { ...command.graph, tasks: [{ ...task, id }] };
  const text = renderRunCreateApprovalSummary({ ...command, graph }, { ...create, graph }, verdict, 'en', known);
  expect(text).not.toContain('sk-approval'); expect(text).not.toContain('private-fixture-value'); expect(text).not.toContain('\u001b');
  const reconstructed = { ...graph, tasks: [{ ...task, id: 'token=sk-\u001b[31mfixture-secret' }] };
  expect(renderRunCreateApprovalSummary({ ...command, graph: reconstructed }, { ...create, graph: reconstructed }, verdict)).toContain('[REDACTED]');
  expect(renderRunCreateApprovalSummary({ ...command, graph: reconstructed }, { ...create, graph: reconstructed }, verdict)).not.toContain('fixture-secret');
  const row = create.execution.tasks[0]!;
  const boundary = renderRunCreateApprovalSummary(command, { ...create, execution: { ...create.execution,
    tasks: [{ ...row, profile: { ...row.profile, id: 'profile-' + hexSecret } }], workerMode: { mode: 'standart', askEdits: false } } }, verdict, 'en', known);
  expect(boundary).toContain('profile-‹secret:HEX›:'); expect(boundary).not.toContain(hexSecret.slice(0, 8));
});
it('prefers the declared title over the instruction, masks its secrets, and preserves the input unchanged', () => {
  const graph = { ...command.graph, tasks: [{ ...command.graph.tasks[0]!, workInput: { schemaVersion: 1 as const,
    title: 'Approve purchase api_key=sk-title-fixture', task: 'Instruction that should not replace the title', scope: { paths: ['purchase'] },
    acceptance: 'Durable purchase evidence', model: { channelId: 'fixture', modelId: 'fixture-model' } } }] };
  const before = JSON.stringify(graph);
  const text = renderRunCreateApprovalSummary({ ...command, graph }, { ...create, graph }, verdict);
  expect(text).toContain('Approve purchase api_key=[REDACTED]'); expect(text).not.toContain('sk-title-fixture');
  expect(text).not.toContain('Instruction that'); expect(JSON.stringify(graph)).toBe(before);
});
it('bounds many long tasks and permissions while preserving totals, omissions, budget and decision', () => {
  const graph = { ...command.graph, tasks: Array.from({ length: 60 }, (_, i) => ({ ...command.graph.tasks[0]!, id: `task-${i}-` + 'long'.repeat(1000) })) };
  const permissions = Array.from({ length: 60 }, (_, i) => ({ kind: 'kind'.repeat(32), action: 'action'.repeat(32), resourceId: `resource-${i}-` + 'long'.repeat(1000) }));
  for (const locale of ['tr', 'en'] as const) {
    const text = renderRunCreateApprovalSummary({ ...command, graph, proposal: { ...command.proposal!, requiredPermissions: permissions } }, { ...create, graph }, verdict, locale);
    expect(text.length).toBeLessThanOrEqual(2048); expect(text).toContain('60'); expect(text).not.toContain('task-5-');
    expect(text).not.toContain('resource-3-'); expect(text).toContain('55'); expect(text).toContain('57'); expect(text).toContain(locale === 'tr' ? '2,00 $' : '$2.00');
    expect(text).toContain('owner-purchase'); expect(text).toContain('…');
  }
});

it.each(['en', 'tr'] as const)('subscription approval summary declares budget exemption without replacing approval (%s)', locale => {
  const value = { ...command, proposal: { ...command.proposal!, admission: { registryRevision: 'r', registryDigest: 'b'.repeat(64),
    standingAdmission: false, budgetSemantics: 'not-metered' as const, budget: null } } };
  const text = renderRunCreateApprovalSummary(value, create, verdict, locale);
  expect(text).toContain(locale === 'tr' ? 'İşçiler: abonelik veya ek ücret gerektirmeyen model — API bütçesi uygulanmaz' : 'Workers: subscription or local model — no extra cost; budget check does not apply');
  expect(text).toContain('owner-purchase'); expect(text).toContain('run-business');
  expect(text).not.toContain(locale === 'tr' ? 'yalnız kabul anında' : 'only at admission');
  expect(text).not.toContain(locale === 'tr' ? 'bütçe tavanı' : 'budget ceiling'); // R9d: no API ceiling row for not-metered workers
});
it.each(['en', 'tr'] as const)('the card promises a stop while the job runs only when that limit is enforced (%s)', locale => {
  const card = (budgetSemantics: 'run-ceiling' | 'admission-check-only') => renderRunCreateApprovalSummary({ ...command, proposal: { ...command.proposal!, admission: { registryRevision: 'r', registryDigest: 'b'.repeat(64),
    standingAdmission: false, budgetSemantics, budget: { budgetId: 'b', budgetRevision: 1, checkpointDigest: 'b'.repeat(64), remainingMinorUnits: 500, checkedAt: 1 } } } }, create, verdict, locale);
  const claim = locale === 'tr' ? 'bu tavan iş yürürken de geçerlidir' : 'this limit also holds while the job runs', old = locale === 'tr' ? 'yalnız kabul anında' : 'only at admission';
  expect(card('run-ceiling')).toContain(claim); expect(card('run-ceiling')).not.toContain(old);
  expect(card('admission-check-only')).toContain(old); expect(card('admission-check-only')).not.toContain(claim);
});
it('proposer-authored long titles cannot push declared permissions off the card; the authority notice stays', () => {
  const graph = { ...command.graph, tasks: Array.from({ length: 40 }, (_, i) => ({ ...command.graph.tasks[0]!, id: `harmless-read-only-check-${i}-` + 'x'.repeat(400) })) };
  const permissions = [{ kind: 'operation', action: 'execute', resourceId: 'erp-write-invoice' }, { kind: 'secret', action: 'switch', resourceId: 'live-key' },
    { kind: 'config', action: 'write', resourceId: 'policy' }];
  for (const locale of ['tr', 'en'] as const) {
    const text = renderRunCreateApprovalSummary({ ...command, graph, proposal: { ...command.proposal!, requiredPermissions: permissions } }, { ...create, graph }, verdict, locale);
    expect(text.length).toBeLessThanOrEqual(2048);
    for (const row of ['operation / execute / erp-write-invoice', 'secret / switch / live-key', 'config / write / policy']) expect(text).toContain(row);
    expect(text).toContain(locale === 'tr' ? 'yine politikayla denetlenir' : 'still checked by policy');
    expect(text).toContain(locale === 'tr' ? '2,00 $' : '$2.00'); expect(text).toContain('owner-purchase');
  }
});
it.each(['en', 'tr'] as const)('a proposal card shows the system-checked task set apart from the advisory list it never evaluates (%s)', locale => {
  const permissions = [{ kind: 'task', action: 'execute', resourceId: 'task' }, { kind: 'scope', action: 'inspect', resourceId: 'live' },
    { kind: 'model-invocation', action: 'invoke', resourceId: 'gpt-6.1-sol' }];
  const text = renderRunCreateApprovalSummary({ ...command, proposal: { ...command.proposal!, requiredPermissions: permissions } }, create, verdict, locale);
  expect(text).toContain(locale === 'tr' ? 'Başlarken politika her görevin çalıştırma iznini denetler (1 görev)' : 'Checked by policy at the start: permission to run each task (tasks: 1)');
  expect(text).toContain(locale === 'tr' ? 'Önerinin ayrıca andığı izinler (yalnız bilgi, değerlendirilmedi, yetki vermez): 2' : 'Also mentioned by the proposal (advisory, not evaluated, grants nothing): 2');
  expect(text).toContain('scope / inspect / live'); expect(text).toContain('model-invocation / invoke / gpt-6.1-sol'); expect(text).not.toContain('task / execute / task');
});

it('fits a full warning, plan and long active job in one card without acknowledging omitted references', () => {
  const info = { status: 'running' as const, informational: true as const, commandId: 'x'.repeat(256), runId: 'y'.repeat(256) };
  const display = Array.from({ length: 12 }, (_, i) => ({ status: 'unknown' as const, commandId: 'cmd-' + i, runId: 'previous-' + i }));
  for (const locale of ['en', 'tr'] as const) {
    const previous = { info, members: display.map(row => row.commandId), display, shown: [] };
    const summary = renderRunCreateApprovalSummary(command, create, verdict, locale, undefined, undefined, [], previous);
    expect(summary.length).toBeLessThanOrEqual(2048);
    expect(summary).toContain(locale === 'en' ? 'a second job' : 'ikinci bir iş');
    expect(summary).toContain('Plan ·');
    expect(summary).toContain('owner-purchase');
    expect(summary).not.toContain(info.commandId);
    expect(previous.shown.length).toBeGreaterThan(0);
    expect(previous.shown).toHaveLength(summary.match(/--command-id cmd-/gu)!.length);
  }
});

it('an unrelated active job follows the plan it does not belong to; the plan title reads back from the summary', () => {
  const info = { status: 'running' as const, informational: true as const, direct: true as const, commandId: 'create-old', runId: 'old-job' };
  for (const locale of ['en', 'tr'] as const) {
    const summary = renderRunCreateApprovalSummary(command, create, verdict, locale, undefined, undefined, [], { info, members: [], display: [], shown: [] });
    expect(summary).toMatch(/^Plan · /u); expect(summary.indexOf('create-old')).toBeGreaterThan(summary.indexOf('\n• '));
    const read = runCreateSummaryRequest(summary)!;
    expect(summary.split('\n')[1]).toBe(`• ${read.title}`); expect(read.rest).toHaveLength(summary.split('\n').length - (command.graph.tasks.length === 1 ? 1 : 0));
  }
  expect(runCreateSummaryRequest('Another producer')).toBeNull();
});

it.each([[false, true], [true, true], [true, false]])('keeps the dependency digests, permission boundary and delivery notice, or (owner 373) a whole job permit (%s, packages %s), even on a maximal warning card', (permitted, packages) => {
  const long = 'z'.repeat(255), permitRun = 'b0eae5e2'.repeat(8), runId = permitted ? permitRun : long, row = create.execution.tasks[0]!;
  const graph = { ...command.graph, schemaVersion: 5 as const, tasks: Array.from({ length: 10 }, (_, i) => ({ ...command.graph.tasks[0]!,
    id: i + long, dependencies: i ? [{ taskId: '0' + long, origin: 'scope-conflict' as const, startFrom: 'accepted-patch' as const }] : [] })) };
  const dependencies = { state: 'sealed', layout: 'node-npm', platform: 'y'.repeat(32), project: long, workTarget: long,
    listDigest: 'a'.repeat(64), lockfileDigest: 'b'.repeat(64), approval: { scopeId: 's', commandId: 'c' } };
  const execution = { ...create.execution, workerMode: { mode: 'full-auto' as const, askEdits: true }, tasks: [{ ...row,
    profile: { ...row.profile, adapter: { id: NATIVE_CLI_WORKER_ADAPTER_ID, version: 1 }, parameters: {
      schemaVersion: 2, base: { parameters: {} }, binding: {}, dependencies } } }] };
  // The longest permit that still fits: one more character and there is none, so this card is the largest that can open.
  const permitOf = (paths: readonly string[]) => ({ permit: { schemaVersion: 1 as const, kind: 'target-queue' as const, target: { kind: 'git-ref', id: 'refs/heads/dogfood/adopted' }, tasks: [graph.tasks[0]!.id], workClasses: ['small', 'feature'], requiredClasses: ['small', 'feature'], maxFiles: 10, maxLines: 300, reattempts: 1,
    maxBytes: 65_536, rule: { id: 'autonomy', version: 1, digest: 'd'.repeat(64) }, expiresAt: 1_800_000_000_000 }, runId: permitRun, graph: { ...graph, tasks: graph.tasks.map((task, i) => i ? task : { ...task, workInput: { ...task.workInput!, scope: { paths: [...paths] } } }) } });
  let paths = ['src/a.ts']; const fits = (next: readonly string[]) => next.at(-1)!.length <= 150 && permitFitsCard(permitOf(next), packages);
  for (let n = 0; n < 12; n++) { while (fits([...paths.slice(0, -1), `${paths.at(-1)!}s`])) paths = [...paths.slice(0, -1), `${paths.at(-1)!}s`]; if (fits([...paths, `src/${n}.ts`])) paths = [...paths, `src/${n}.ts`]; }
  if (!packages) Object.assign(execution.tasks[0]!.profile, { parameters: {} });
  const { permit } = permitOf(paths), shownRun = packages ? runId.slice(0, 8) : runId; expect(permitFitsCard(permitOf(paths), packages)).toBe(true); if (permitted) Object.assign(graph, permitOf(paths).graph);
  for (const locale of ['en', 'tr'] as const) { const cards = ([null, 'missing', 'restricted'] as const).map(gap => {
    const text = renderRunCreateApprovalSummary({ ...command, graph, runId, proposal: { ...command.proposal!, delivery: {
      target: { kind: 'git-ref', id: long }, mode: 'enqueue-accepted', grantedBy: create.actor }, ...(permitted ? { delivery: undefined, permit, admission: { budgetSemantics: 'not-metered' } as never } : {}) } },
    { ...create, ...(permitted ? { actor: { ...create.actor, ...mcpPrincipalRef(create.actor) } } : {}), execution, graph },
    { ...verdict, ruleId: long }, locale, undefined, undefined, graph.tasks.map(task => task.id), { members: ['hidden'], display: [], shown: [], info: undefined }, gap);
    expect(text.length).toBeLessThanOrEqual(2048);
    for (const term of [...(packages ? [dependencies.listDigest, dependencies.lockfileDigest] : []), 'Plan ·', locale === 'en' ? 'a second job' : 'ikinci bir iş',
      ...(permitted ? [[...paths].sort().join(', '), `deckent permit withdraw --run ${shownRun}`, locale === 'en' ? 'at most 1' : 'en çok 1'] : [locale === 'en' ? 'Delivery intent' : 'Teslim']), locale === 'en' ? 'grants no permissions' : 'izin vermez']) expect(text).toContain(term);
    return text; });
    for (const warned of cards) expect(warned.endsWith(cards[0]!)).toBe(true); // the AI warning only adds: no permit line or previous job gives way
  }
});

it('the AI warning never changes which previous jobs the card names and the yes acknowledges: it shortens, then steps aside', () => {
  const pad = (id: string, size: number) => ({ ...command.graph.tasks[0]!, id: `${id}${'t'.repeat(size)}`, workInput: undefined });
  const seen = new Set<string>();
  for (const locale of ['en', 'tr'] as const) for (const count of [1, 4, 8]) for (let size = 0; size <= 200; size += 5) {
    const graph = { ...command.graph, tasks: [pad('a', size), pad('b', size)] } as typeof command.graph;
    const card = (gap: 'missing' | 'restricted' | null) => {
      const display = Array.from({ length: count }, (_, i) => ({ status: 'running' as const, direct: true as const, commandId: `create-${i}-${'c'.repeat(size)}`, runId: `job-${i}-${'r'.repeat(30)}` }));
      const previous = { info: undefined, members: display.map(row => row.runId), display, shown: [] as string[] };
      return { text: renderRunCreateApprovalSummary({ ...command, graph }, { ...create, graph }, verdict, locale, undefined, undefined, [], previous, gap), previous };
    };
    const plain = card(null);
    for (const gap of ['missing', 'restricted'] as const) {
      const warned = card(gap), head = warned.text.slice(0, warned.text.length - plain.text.length);
      expect(warned.previous.shown).toEqual(plain.previous.shown); expect(warned.previous.members).toEqual(plain.previous.members);
      expect(warned.text.endsWith(plain.text)).toBe(true); expect(warned.text.length).toBeLessThanOrEqual(2048);
      seen.add(`${gap}:${!head ? 'none' : head.includes('deckent doctor') ? 'brief' : 'full'}`);
    }
    expect(plain.previous.shown.length).toBeGreaterThan(0);
  }
  expect([...seen].sort()).toEqual(['missing:brief', 'missing:full', 'missing:none', 'restricted:full', 'restricted:none']);
});

it('a mixed plan names the parts its permit leaves out while there is room, then only counts them, and the card always opens', () => {
  const base = command.graph.tasks[0]!, tasks = (count: number, title: string) => Array.from({ length: count }, (_, n) => ({ ...base, id: `t${n}`, kind: 'claude-coding', workInput: { schemaVersion: 1, title: `${title} ${n}`, task: 'x', acceptance: 'y', scope: { paths: ['src/**'] } } }));
  const card = (count: number, title: string, locale: 'en' | 'tr', on = true, kinds = 1) => { const graph = { ...command.graph, tasks: tasks(count, title).map((row, n) => ({ ...row, kind: kinds > 1 ? `kind-${n}` : row.kind })) } as never as typeof command.graph;
    const gaps = { job: null, parts: graph.tasks.map(row => ({ taskId: row.id, kind: row.kind, reason: 'kind' as const })) };
    return renderRunCreateApprovalSummary({ ...command, graph }, { ...create, graph, execution: fixtureExecution(command.graph) }, verdict, locale, undefined, undefined, [], undefined, null, null, false, on ? gaps : null); };
  for (const locale of ['en', 'tr'] as const) {
    expect(card(2, 'Part', locale)).toContain('deckent coding template --kind claude-coding --work-class feature'); expect(card(2, 'Part', locale)).toContain('Part 0, Part 1');
    expect(card(12, 'A long title '.repeat(8), locale).length).toBeLessThanOrEqual(2048);
    const long = card(12, 'A long title '.repeat(8), locale, true, 12); expect(long.length).toBeLessThanOrEqual(2048); expect(long).toMatch(locale === 'en' ? /12 of 12 parts are not covered/u : /12 parçanın 12 tanesi teslim izninin dışında/u);
    expect(card(2, 'Part', locale, false)).not.toContain('coding template');
  }
});
it('a class label that differs from the registered class of the task kind is shown with it', () => {
  const graph = { ...command.graph, tasks: command.graph.tasks.map(row => ({ ...row, kind: 'coding', workClass: 'small' })) };
  const bare = { ...create, graph, execution: { ...create.execution, tasks: create.execution.tasks.map(({ acceptance: _acceptance, ...row }) => { void _acceptance; return row; }) } } as RunCreate;
  expect(renderRunCreateApprovalSummary({ ...command, graph }, bare, verdict, 'en')).toContain('work class: small (task kind: feature)');
  expect(renderRunCreateApprovalSummary({ ...command, graph }, bare, verdict, 'tr')).toContain('iş sınıfı: small (görev türü: feature)');
});
it('a task kind that matches a known secret is masked in the printed command as in the sentence, so the stored card never holds it', () => {
  const secret = 'fictitious-opaque-value', known = snapshotKnownSecrets([{ name: 'KIND_TEST', value: secret }]);
  const graph = { ...command.graph, tasks: command.graph.tasks.map(row => ({ ...row, kind: secret })) };
  const gaps = { job: null, coding: [secret], parts: graph.tasks.map(row => ({ taskId: row.id, kind: row.kind, reason: 'kind' as const })) };
  for (const locale of ['en', 'tr'] as const) {
    const card = renderRunCreateApprovalSummary({ ...command, graph }, { ...create, graph, execution: fixtureExecution(command.graph) }, verdict, locale, known, undefined, [], undefined, null, null, false, gaps);
    expect(card).toContain('deckent coding template --kind'); expect(card).not.toContain(secret);
  }
});
