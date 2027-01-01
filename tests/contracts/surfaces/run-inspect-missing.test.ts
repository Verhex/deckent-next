import { runViewToLedgerEntry } from '#surfaces/core/terminal-ledger/index.js';
import { runProgressionLines } from '#surfaces/core/recovery-text/index.js';
import { renderRunInspect } from '#surfaces/core/cli-run/index.js';
import { expect, it } from 'vitest';
import { main } from '#surfaces/index.js';
import { resolveProductPaths } from '#platform/index.js';
const layout = resolveProductPaths('/fixture/project', { env: { HOME: '/fixture/home' } });
const run = { runId: 'r', revision: 1, cancellationRequested: false, state: { kind: 'running' }, tasks: [], criteria: [] }; // RunView v3 (A1) always carries the Run state
function harness(value: unknown) {
  const out: string[] = []; const err: string[] = [];
  const context = { env: { NO_COLOR: '1', TERM: 'dumb' }, stdout: { write(v: string) { out.push(v); } }, stderr: { write(v: string) { err.push(v); } },
    async inspectRun() { return { schemaVersion: 1 as const, layout, run: value }; } };
  return { out, err, context: context as never };
}
it.each([['en', 'No recorded Run found: nope.'], ['tr', 'Kayıtlı iş bulunamadı: nope.']])('fails with RUN_NOT_FOUND for a missing Run (%s)', async (lang, message) => {
  const h = harness(null);
  expect(await main(['run', 'inspect', '--scope', 's', '--id', 'nope', '--lang', lang], h.context)).toBe(1);
  expect(h.out.join('')).toBe(''); expect(h.err.join('')).toContain(message);
  const j = harness(null);
  expect(await main(['run', 'inspect', '--scope', 's', '--id', 'nope', '--lang', lang, '--json'], j.context)).toBe(1);
  expect(j.out.join('')).toBe(''); expect(j.err.join('')).toContain('RUN_NOT_FOUND'); expect(j.err.join('')).toContain(message);
});
it('still prints an existing Run with exit 0; a dependency-failed Run names the cause of an unanswered worker approval and close, then /do, with the failed task and no self-pointing inspect line (L2, L3, F6)', async () => {
  const h = harness(run);
  expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', 'en'], h.context)).toBe(0);
  expect(h.out.join('')).toContain('recorded revision'); expect(h.err.join('')).toBe('');
  const failed = { ...run, runId: '9c7f9e72-0000-4000-8000-000000000001', scopeId: 's', state: { kind: 'parked', reason: 'dependency-failed', since: 1, deadline: 2 },
    tasks: [{ id: 't', kind: 'custom', phase: 'failed', profile: { id: 'p', version: 1 }, acceptanceCriteria: [], unresolvedEffects: false }] };
  // B5/A5: an approval that expired before the Run parked is a real expiry; one closed while still open (the Run parked before its deadline:
  // its worker was killed) or one whose record cannot tell names the worker ending without a result, never an approval cause.
  const left = [{ taskId: 't', approvalId: '42ada168-0000-4000-8000-000000000002', expired: true, expiresAt: 1 }, { taskId: 't', approvalId: '51bb0000-0000-4000-8000-000000000003', expired: false },
    { taskId: 'other', approvalId: '6', expired: true }, { taskId: 't', approvalId: '73cc0000-0000-4000-8000-000000000004', expired: true, expiresAt: 5 }];
  const en = renderRunInspect({ run: failed } as never, 'en', false, [], left), tr = renderRunInspect({ run: failed } as never, 'tr', false, [], left);
  expect(en).toContain('Cause: tool approval 42ada168 expired before anyone answered it; nothing ran.');
  expect(en).toContain("Cause: the worker ended without a result while its tool approval 73cc0000 was still open; that call never ran, and the worker's outcome is unknown.");
  expect(en).toContain('Cause: tool approval 51bb0000 was not answered before the worker stopped waiting.'); expect(en).not.toContain('tool approval 6 ');
  expect(en).toContain('Next: close it with `deckent run close --scope s --id 9c7f9e72`, then ask for the work again.');
  expect(tr).toContain('Neden: 42ada168 araç onayının süresi kimse cevaplamadan doldu; hiçbir şey çalışmadı.');
  expect(tr).toContain('`deckent run close --scope s --id 9c7f9e72` ile kapatın');
  // F6: the failed task is named (a graph may have no edges) and no progression diagnosis or self-pointing inspect line is shown.
  expect(en).toContain('State: parked (task t failed)'); expect(tr).toContain('Durum: bekletildi: t görevi başarısız oldu');
  expect(en).not.toMatch(/service diagnosis|Inspect again/u); expect(tr).not.toContain('deckent run inspect');
  // The service gives no diagnosis for a person's own running Run: no "diagnosis unavailable" and no self-pointing inspect line (follow-up item 1).
  const running = renderRunInspect({ run: { ...failed, state: { kind: 'running' }, tasks: [{ ...failed.tasks[0], phase: 'active' }] } } as never, 'en', false);
  expect(running).toContain('State: running'); expect(running).not.toMatch(/service diagnosis|Inspect again/u);
  // B3/246a: parked after a progression failure while its task is still active and counted by the pool: the attempt's outcome is unknown; the step
  // is the person's run cancel, which frees the slot only once the worker is proven ended (never "inspect again"); nothing is retried.
  const held = { ...failed, state: { kind: 'parked', reason: 'progression-failed', failureCode: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', since: 1, deadline: 2 },
    tasks: [{ ...failed.tasks[0], phase: 'active' }], pool: { activeDispatch: true, poolId: 'workers', occupancy: { execution: 1, inFlight: 1 }, drift: [], waiting: [] } };
  const heldEn = renderRunInspect({ run: held } as never, 'en', false), heldTr = renderRunInspect({ run: held } as never, 'tr', false);
  expect(heldEn).toContain("The attempt's outcome is unknown and it keeps a pool slot. `deckent run cancel --scope s --id 9c7f9e72` frees the slot once deckent proves the worker has ended; the outcome stays unknown and nothing is retried.");
  expect(heldTr).toContain('deckent işçinin bittiğini kanıtladığında yeri boşaltır'); expect(heldEn).not.toMatch(/Inspect again|service diagnosis/u);
  for (const locale of ['en', 'tr'] as const) for (const [failureCode, enText, trText] of [
    ['HEADLESS_PREFLIGHT_FAILED__CHECK_VERSION__REASON_TOO_OLD__2.1.354__2.1.321', 'Update the CLI and try again', 'CLI’ı güncelle'],
    ['HEADLESS_PREFLIGHT_FAILED__CHECK_AGENT_OBSERVATION_IDENTITY_UNVERIFIED', 'The recorded agent observation could not be verified against the current login metadata.', 'Kayıtlı ajan gözlemi mevcut oturum üstverisiyle doğrulanamadı.'],
    ['NATIVE_WORKER_PREPARATION_BUSY', 'Another worker held the preparation lock', 'hazırlık kilidi başka bir işçideydi'],
    ['NATIVE_AGENT_CAPABILITY_UNSEALED', 'Current verification for agent execution', 'ajan yürütmesinin güncel doğrulaması'],
    ['NATIVE_WORKER_RESERVATION_EXPIRED', 'reservation expired before dispatch', 'gönderilmeden önce rezervasyon süresi doldu'],
    ['HUB_SKILL_COPY_UNREADABLE', 'deckent agents setup --scope s', 'deckent agents setup --scope s'],
    ['NATIVE_WORKER_VERIFICATION_WAIT', 'within the verification wait limit', 'doğrulama için tanınan sürede başlayamadı'],
  ] as const) {
    const reserved = { ...held, state: { ...held.state, failureCode }, pool: { ...held.pool, activeDispatch: false } };
    const text = renderRunInspect({ run: reserved } as never, locale, false);
    expect(text).toContain(locale === 'en' ? enText : trText);
    expect(text).toContain('deckent run resume --scope s --id 9c7f9e72');
    expect(text).not.toMatch(/keeps a pool slot|işçinin bittiğini kanıtladığında|specific cause|kesin nedeni/u);
  }
  // 246a: once released on the proof, the cancellation and task lines say so and the outcome stays unknown; nothing says "not confirmed" or
  // "stays held" any more. A cancel that freed nothing (an older Run without a proof) keeps the held line.
  const released = renderRunInspect({ run: { ...held, cancellationRequested: true, tasks: [{ ...held.tasks[0], phase: 'reconciling', unresolvedEffects: true, custodyDisposition: 'released' }],
    pool: { ...held.pool, occupancy: { execution: 0, inFlight: 0 } } } } as never, 'en', false);
  expect(released).toContain("Cancellation: request recorded; the worker's process is proven gone (machine proof) and its pool slot is free.");
  expect(released).toContain('Worker outcome unknown: its process is proven gone and its slot is free');
  expect(released).not.toMatch(/termination is not confirmed|stays held|keeps a pool slot/u);
  expect(renderRunInspect({ run: { ...held, cancellationRequested: true } } as never, 'en', false)).toContain('keeps a pool slot');
  expect(renderRunInspect({ run: { ...held, pool: { ...held.pool, occupancy: { execution: 0, inFlight: 0 } } } } as never, 'en', false)).not.toContain('keeps a pool slot');
  // A4: a running task waiting for the person's tool approval says so, with where to answer it.
  const asking = renderRunInspect({ run: { ...failed, state: { kind: 'running' }, tasks: [{ ...failed.tasks[0], phase: 'active' }] } } as never, 'en', false, [],
    [{ taskId: 't', approvalId: '51bb0000-0000-4000-8000-000000000003', expired: false, tool: 'run_shell' }]);
  expect(asking).toContain('Waiting for your approval of run_shell (51bb0000): answer it with /approvals in deckent, or `deckent approval list` in a terminal.');
  // A5 #14: a denied worker call is named on the failed task, with its command, and the claims are marked unverified (EN + TR).
  const denied = [{ taskId: 't', approvalId: '3779df00-0000-4000-8000-000000000004', expired: false, tool: 'run_shell', denied: true as const, resource: 'python3 -c "print(1)"' }];
  expect(renderRunInspect({ run: failed } as never, 'en', false, [], denied)).toContain("Cause: you denied the worker's run_shell call (3779df00): `python3 -c \"print(1)\"`. It did not run, so a check the worker reports with that command did not run either; its claims above are unverified.");
  expect(renderRunInspect({ run: failed } as never, 'tr', false, [], denied)).toContain('reddettiniz');
  // An accepted task with a denied call gets the same line as a note, not a cause.
  const accepted = renderRunInspect({ run: { ...failed, state: { kind: 'terminal', outcome: 'completed', reason: 'completed' }, tasks: [{ ...failed.tasks[0], phase: 'accepted' }] } } as never, 'en', false, [], denied);
  expect(accepted).toContain("Note: you denied the worker's run_shell call (3779df00)"); expect(accepted).not.toContain('Cause: you denied');
  // A running task's waiting approval is not a cause.
  expect(renderRunInspect({ run: { ...failed, state: { kind: 'running' }, tasks: [{ ...failed.tasks[0], phase: 'active' }] } } as never, 'en', false, [], left)).not.toMatch(/Cause:|run close/u);
  // A4: a not-metered (subscription) Run shows the no-extra-cost line, not the API spending notice; a metered one keeps it (EN + TR).
  const proposal = (semantics: 'not-metered' | 'admission-check-only') => ({ ...run, scopeId: 's', proposal: { admission: { budgetSemantics: semantics } } });
  const subscription = renderRunInspect({ run: proposal('not-metered') } as never, 'en', false), api = renderRunInspect({ run: proposal('admission-check-only') } as never, 'en', false);
  expect(subscription).toContain('Workers: subscription or local model — no extra cost; budget check does not apply.'); expect(subscription).not.toContain('API —');
  expect(api).toContain('API — no total Run spending limit is enforced during execution.');
  expect(renderRunInspect({ run: proposal('not-metered') } as never, 'tr', false)).not.toContain('API —');
  // Owner 387: a subscription job whose recovery call was paid shows the cost and says that nothing approved stops it.
  const spending = { enforced: false, currency: 'USD', limitMinorUnits: null, settledExactMinorUnits: '1.5', settledMinorUnits: 2, heldMinorUnits: 3, remainingMinorUnits: null };
  expect(renderRunInspect({ run: proposal('not-metered'), spending } as never, 'en', false)).toContain('settled $0.02, reserved or not yet known $0.03. Calls made before deckent began linking paid calls to jobs are not included. No approved limit stops them for this job.');
  expect(renderRunInspect({ run: proposal('admission-check-only'), spending } as never, 'tr', false)).toContain('işlere bağlanmasından önce yapılan çağrılar bu tutarda yoktur');
  expect(renderRunInspect({ run: proposal('admission-check-only'), spending: { ...spending, enforced: true, limitMinorUnits: 10, remainingMinorUnits: 5 } } as never, 'en', false)).toContain('Approved spending limit $0.10; $0.05 left.');
});


it.each(['en', 'tr'] as const)('shows the durable progression failure code and deadline on run inspect in %s', async locale => {
  const state = { kind: 'parked', reason: 'progression-failed', failureCode: 'SUPERVISOR_OPTIONS_INVALID', since: 10, deadline: 1010 };
  const out: string[] = [];
  expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], {
    env: { NO_COLOR: '1', TERM: 'dumb' }, stdout: { write(text: string) { out.push(text); } }, stderr: { write() {} },
    async inspectRun() { return { schemaVersion: 1, layout, run: { ...run, state } }; },
  } as never)).toBe(0);
  // alpha.56 F2 (9ab5bc472): the state and its reason are words in the person's language, not the raw enum.
  expect(out.join('')).toContain('SUPERVISOR_OPTIONS_INVALID'); expect(out.join('')).toContain(locale === 'en' ? 'progression failed' : 'ilerleme başarısız');
  expect(out.join('')).toContain(locale === 'en' ? 'Progression failure: SUPERVISOR_OPTIONS_INVALID.' : 'İlerleme hatası: SUPERVISOR_OPTIONS_INVALID.');
  expect(out.join('')).not.toMatch(locale === 'en' ? /explicitly resume|live custody is retained/u : /açıkça devam|canlı yürütme sorumluluğu korunur/u);
  // The parked reason alone supplies no resume instruction or custody claim.
  expect(out.join('')).toContain(locale === 'en' ? 'The record contains the error code SUPERVISOR_OPTIONS_INVALID. The specific cause could not be determined.'
    : 'Kayıtta SUPERVISOR_OPTIONS_INVALID hata kodu var. Hatanın kesin nedeni belirlenemedi.');
  // A stored credits code shows its own sentence after the progression line, never the undetermined-cause sentence.
  const credits: string[] = [];
  expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], {
    env: { NO_COLOR: '1', TERM: 'dumb' }, stdout: { write(text: string) { credits.push(text); } }, stderr: { write() {} },
    async inspectRun() { return { schemaVersion: 1, layout, run: { ...run, state: { ...state, failureCode: 'HEADLESS_CREDITS_REQUIRED' } } }; },
  } as never)).toBe(0);
  expect.soft(credits.join('')).toContain(locale === 'en' ? 'Progression failure: HEADLESS_CREDITS_REQUIRED.\nThe subscription asks for extra credits for this request.'
    : 'İlerleme hatası: HEADLESS_CREDITS_REQUIRED.\nAbonelik bu istek için ek kredi istiyor.');
  expect(credits.join('')).not.toMatch(/specific cause could not be determined|kesin nedeni belirlenemedi/u);
  // A connected worker without `execution`: the cause and the next step (/setup or the exact config line, then resume), never the undetermined cause.
  const unconfigured: string[] = [];
  expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], {
    env: { NO_COLOR: '1', TERM: 'dumb' }, stdout: { write(text: string) { unconfigured.push(text); } }, stderr: { write() {} },
    async inspectRun() { return { schemaVersion: 1, layout, run: { ...run, scopeId: 's', state: { ...state, failureCode: 'EXECUTION_NOT_CONFIGURED' } } }; },
  } as never)).toBe(0);
  expect(unconfigured.join('')).toContain(locale === 'en' ? 'no execution settings for its worker. A person at their own terminal opens deckent and uses /setup' : 'işçisi için yürütme ayarı yok. Kendi terminalindeki kişi deckent\'i açar ve /setup');
  expect(unconfigured.join('')).toContain(`deckent config set execution '{"git":{"gitExecutable":`); expect(unconfigured.join('')).toContain('deckent run resume --id ');
  // The short resume form is a person's terminal form; the AI and script form carries the scope, a new command id and the revision.
  expect(unconfigured.join('')).toContain(locale === 'en' ? 'A person at their own terminal' : 'Kendi terminalindeki kişi');
  expect(unconfigured.join('')).toContain(`deckent run resume --scope s --id ${run.runId} --command-id <`); expect(unconfigured.join('')).toContain(`--expected-revision ${run.revision}`);
  expect(unconfigured.join('')).not.toMatch(/specific cause could not be determined|kesin nedeni belirlenemedi/u);
});

it('119-C4: EN/TR inspect preserves missing reserve and cancel, the person preview and separate recovery; stale observation is unknown', async () => {
  const now = Date.now(), observedRun = { ...run, schemaVersion: 3, scopeId: 's' };
  const progression = { schemaVersion: 1, scopeId: 's', runId: 'r', revision: 1, observedAtMs: now, validUntilMs: now + 60000, actorClass: 'ai' as const,
    state: 'blocked', reason: 'POLICY_DENIED', actor: { id: 'ai', issuer: 'local', subject: 'ai' }, policyRevision: 'p1',
    session: 'eligible', suspended: true, parkUnavailable: true,
    missing: ['reserve', 'cancel'].map(action => ({ kind: 'run', id: 'r', action, scope: 's', reason: 'NO_GRANT', code: 'POLICY_DENIED' })) };
  for (const locale of ['en', 'tr']) {
    const out: string[] = [], context = { env: { NO_COLOR: '1', TERM: 'dumb' }, stdout: { write(v: string) { out.push(v); } }, stderr: { write() {} },
      async inspectRun() { return { schemaVersion: 1, layout, run: observedRun, progression }; } };
    expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], context as never)).toBe(0);
    const text = out.join('');
    expect(text).toContain(locale === 'en' ? 'AI execution permission is missing' : 'Yapay zekâ yürütme izni eksik');
    for (const value of ['run/r/reserve', 'run/r/cancel', 'ai', 's', 'RUN_PROGRESSION_PARK_UNAVAILABLE',
      'deckent policy upgrade --template current --only ai-execution --scope s --preview', 'deckent run hold --scope s --id r', 'deckent run cancel --scope s --id r']) expect(text).toContain(value);
    const unresolved = { ...observedRun, tasks: [{ id: 't', phase: 'failed', unreconciledExitDeadline: 1 }] };
    const blocked = { ...progression, session: 'ineligible', missing: [] };
    const card = runViewToLedgerEntry({ ...unresolved, progression: blocked } as never, 'card');
    for (const view of [unresolved, card]) {
      const advice = runProgressionLines(view as never, blocked, locale === 'en' ? 'en' : 'tr').join(' ');
      expect.soft(advice).not.toMatch(/propose again|propose it again|yeniden önerin/iu);
      expect.soft(advice).toContain('RUN_PROGRESSION_PARK_UNAVAILABLE');
    }
    out.length = 0; progression.revision = 0;
    await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], context as never);
    expect(out.join('')).toContain(locale === 'en' ? 'Current service diagnosis is unavailable' : 'Güncel servis tanısı okunamadı');
    expect(out.join('')).not.toContain('--only ai-execution'); progression.revision = 1;
    out.length = 0; progression.validUntilMs = now - 1;
    await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], context as never);
    expect(out.join('')).toContain(locale === 'en' ? 'Current service diagnosis is unavailable' : 'Güncel servis tanısı okunamadı');
    expect(out.join('')).not.toContain('--only ai-execution'); progression.validUntilMs = now + 60000;
    out.length = 0; progression.missing[0]!.reason = 'DENIED';
    await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], context as never);
    expect(out.join('')).toContain(locale === 'en' ? 'authorized administrator' : 'yetkili yönetici');
    expect(out.join('')).not.toContain('--only ai-execution'); progression.missing[0]!.reason = 'NO_GRANT';
    const missing = progression.missing;
    out.length = 0; progression.state = 'maintenance-only'; progression.session = 'ineligible'; progression.missing = [];
    await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], context as never);
    expect(out.join('')).toContain(locale === 'en' ? 'Started work is under maintenance' : 'Başlamış işin bakımı');
    expect(out.join('')).not.toContain(locale === 'en' ? 'propose it again through the service' : 'servis üzerinden yeniden önerin');
    progression.state = 'blocked'; progression.session = 'eligible'; progression.missing = missing;
  }
});

it('119-C4: recovery command arguments cannot become shell syntax (an unreadable diagnosis still names the inspect command)', () => {
  for (const locale of ['en', 'tr'] as const) {
    const lines = runProgressionLines({ scopeId: 'scope;false', runId: 'run$(false)', revision: 0 }, {}, locale).join('\n');
    expect(lines).toContain("deckent run inspect --scope 'scope;false' --id 'run$(false)'");
    expect(lines).not.toContain('--scope scope;false');
    expect(runProgressionLines({ scopeId: "s'cope", runId: 'r', revision: 0 }, {}, locale).join('\n')).toContain("--scope 's'\\''cope' --id r");
  }
});


it('119-3308: terminal and cancellation-requested CLI inspection keeps state/id and JSON without progression text (EN/TR)', async () => {
  for (const locale of ['en', 'tr']) for (const state of [
    { ...run, state: { kind: 'terminal', outcome: 'completed', reason: 'completed' } },
    { ...run, cancellationRequested: true },
  ]) {
    const h = harness(state);
    expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], h.context)).toBe(0);
    const text = h.out.join('');
    expect(text).toContain(locale === 'en' ? 'Run r' : 'İş r');
    expect(text).toContain(locale === 'en' ? state.state.kind === 'terminal' ? 'Outcome unknown' : 'running' : state.state.kind === 'terminal' ? 'Sonuç belirsiz' : 'çalışıyor');
    expect(text).not.toContain(locale === 'en' ? 'Current service diagnosis is unavailable' : 'Güncel servis tanısı okunamadı');
    expect(text).not.toContain(locale === 'en' ? 'Inspect again for the current cause and next step:' : 'Güncel neden ve sonraki adım için yeniden inceleyin:');
    if (state.cancellationRequested) expect(text).toContain(locale === 'en' ? 'Cancellation: request recorded; worker termination is not confirmed.' : 'İptal: istek kaydedilmiş; işçi sonlanması doğrulanmadı.');
    expect(h.err).toEqual([]);
    const json = harness(state);
    expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--json'], json.context)).toBe(0);
    expect(JSON.parse(json.out.join('')).run).toEqual(state);
  }
});
