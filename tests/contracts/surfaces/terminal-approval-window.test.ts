import { approvalCardPresentation, approvalDecisionCardLines, approvalWindowLines, approvalWindowTitle, diffRows as splitDiffRows } from '#surfaces/core/terminal-approval/index.js';
import { appendFileSync } from 'node:fs';
import { snapshotKnownSecrets } from '#platform/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorklineApproval, TurnDelta } from '#surfaces/core/terminal/index.js';
import { approvalCardLines, diffRows } from '#surfaces/core/terminal-work/index.js';
import { workSurfaceLabels } from '#surfaces/core/cli/index.js';
import { createWorklineLedgerPorts } from '../support/cli-ledger-ports.js';
import { plainText, shortenHomePath, span } from '#surfaces/core/terminal-render/index.js';
import { layoutWindowLines } from '#surfaces/core/terminal-window/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

/**
 * T-APPROVAL-WINDOW: the labelled approval window per tool kind, EN and TR, from the real catalog; NO_COLOR keeps every meaning in text;
 * expiry, the reason field and the confirmation window decide nothing they must not. Full frames go to DECKENT_L1_FRAME_PROOF when set.
 */
const proof = (title: string, text: string) => { if (process.env.DECKENT_L1_FRAME_PROOF) appendFileSync(process.env.DECKENT_L1_FRAME_PROOF, `\n## ${title}\n${text}\n`); };
const NOW = 1_800_000_000_000;
const base = (patch: Partial<WorklineApproval>): WorklineApproval => ({ approvalId: '7a48a7f0-164d-4a2f-9353-3c3079009bec', runId: '-', taskId: '-', requester: '-', revision: 0,
  status: 'pending', decision: null, expiresAt: NOW + 272_000, summary: 'run_shell · npm test · 0123456789ab', ...patch });
const KINDS = {
  shell: { approval: base({ tool: 'run_shell', target: 'rm -rf build && npm test', risk: 'shell-destructive', summary: 'run_shell · rm -rf build && npm test · 0123456789ab',
    call: { kind: 'shell', command: 'rm -rf build && npm test', tier: 'destructive', reason: 'rm -rf' },
    posture: { realm: 'bubblewrap', containment: 'sandbox', project: 'writable', git: 'read-only', network: 'closed', passedOver: [] } }),
    preview: '$ rm -rf build && npm test\nrisk: destructive (rm -rf)\nRuns in the bubblewrap sandbox: the project is writable, .git is read-only, no network.' },
  edit: { approval: base({ tool: 'edit_file', target: 'src/x.ts', risk: 'edit', summary: 'edit_file · src/x.ts · 0123456789ab', call: { kind: 'edit', path: 'src/x.ts', added: 3, removed: 1 } }),
    preview: '(+3 −1 lines)\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1,2 +1,4 @@\n-const limit = 10;\n+const limit = 20;\n+const extra = 1;\n+const more = 2;\n export {};' },
  write: { approval: base({ tool: 'write_file', target: 'docs/new.md', risk: 'edit-floor', summary: 'write_file · docs/new.md · 0123456789ab', call: { kind: 'edit', path: 'docs/new.md', added: 2, removed: 0 } }),
    preview: '(+2 −0 lines)\n--- /dev/null\n+++ b/docs/new.md\n@@ -0,0 +1,2 @@\n+# New\n+text' },
  fetch: { approval: base({ tool: 'fetch_url', target: 'https://example.org/page', risk: 'fetch-unlisted', summary: 'fetch_url · https://example.org/page · 0123456789ab',
    call: { kind: 'fetch', url: 'https://example.org/page', host: 'example.org', listed: false } }),
    preview: "GET https://example.org/page\nhost: example.org (not on this installation's allowlist)\nbody: at most 1048576 bytes\nsha256(url): abc" },
  mcp: { approval: base({ tool: 'mcp__context7__query_docs', target: null, risk: 'mcp-call', summary: 'mcp__context7__query_docs · mcp:context7 · 0123456789ab',
    call: { kind: 'mcp', server: 'context7', tool: 'query_docs' } }),
    preview: 'mcp__context7__query_docs {\n  "libraryId": "/vadimdemedes/ink"\n}' },
} as const;

describe('approval window fields per tool kind (catalog EN and TR)', () => {
  for (const locale of ['en', 'tr'] as const) {
    const work = workSurfaceLabels(locale), w = work.approvalWindow;
    for (const [kind, fixture] of Object.entries(KINDS)) {
      it(`${locale} ${kind}: nine labelled fields, human risk and rule, digest only in the details`, () => {
        expect(diffRows).toBe(splitDiffRows);
        const lines = approvalCardLines(fixture.approval, work, fixture.preview, kind === 'shell' ? 'rm -rf build && npm test' : null, { project: '/home/u/acme', mode: 'standart' }, NOW);
        const text = lines.join('\n');
        proof(`model ${locale} ${kind}`, text);
        for (const field of ['what', 'where', 'onBehalf', 'scope', 'why', 'risk', 'undo', 'time'] as const) expect(text).toContain(w.field[field]);
        const value = kind === 'shell' ? w.field.command : kind === 'fetch' ? w.field.address : kind === 'mcp' ? null : w.field.file;
        if (value) expect(text).toContain(value);
        expect(text).toContain('4:32');
        expect(text).toContain(w.rule[fixture.approval.risk!]!); expect(text).toContain(w.risk[fixture.approval.risk!]!);
        expect(text).toContain(w.mode['standart']!);
        // R6a (owner D5): an AI-turn card ('-') says the AI in this chat asks on your behalf; a listed card keeps its requester.
        expect(text).toContain({ en: 'the AI in this chat, on your behalf (you decide)', tr: 'bu sohbetteki yapay zekâ, senin adına (kararı sen verirsin)' }[locale]);
        expect(approvalCardLines({ ...fixture.approval, requester: 'user-1@host-1' }, work, fixture.preview, null, { project: '/home/u/acme', mode: 'standart' }, NOW).join('\n')).not.toContain(w.onBehalfSelf);
        // F-W9: a worker's tool card names the worker of the person's Run, never the raw MCP actor principal it reached deckent as.
        const worker = { identity: { scopeId: 's', runId: 'ab12ab12-0000-4000-8000-000000000001', taskId: 'check', attemptId: 'at1', layoutRevision: 'l', generation: 1 }, tool: 'run_shell', resource: 'ls', argsDigest: 'd'.repeat(64) };
        const workerCard = approvalCardLines({ ...fixture.approval, requester: 'user-1@host-1/mcp', worker } as never, work, fixture.preview, null, { project: '/home/u/acme', mode: 'standart' }, NOW).join('\n');
        expect(workerCard).toContain({ en: 'the worker of Run ab12ab12, working for you (you decide)', tr: 'ab12ab12 işinin işçisi, senin için çalışıyor (kararı sen verirsin)' }[locale]);
        expect(workerCard).not.toContain('/mcp');
        // F-W2: a Run-create plan card (no task yet) names its Run alone, never "task -".
        const planCard = approvalCardLines({ approvalId: 'p1', runId: 'ab12ab12-0000-4000-8000-000000000001', taskId: '-', requester: 'owner', revision: 0, status: 'pending', decision: null, summary: 'Plan · tasks: 1', expiresAt: NOW + 60_000, plan: 'do' }, work, 'criteria', null, { project: '/home/u/acme' }, NOW);
        expect(planCard).toContain({ en: 'Run ab12ab12', tr: 'İş ab12ab12' }[locale]); expect(planCard.join('\n')).not.toMatch(/(task|görev) -/u);
        // Raw codes stay out of the primary rows: the digest and the policy cell appear only after the details heading.
        const details = lines.indexOf(w.field.detail);
        // What the decision rests on comes first: what, its value, where, risk, undo, then the text that changes; who, scope, rule and time follow.
        const at = (name: string) => lines.findIndex(line => line.startsWith(name)), order = [w.field.what, ...(value ? [value] : []), w.field.where, w.field.risk, w.field.undo, w.field.preview, w.field.onBehalf, w.field.scope, w.field.why, w.field.time, w.field.detail].map(at);
        expect(order).toEqual([...order].sort((a, b) => a - b)); expect(order).not.toContain(-1);
        expect(details).toBeGreaterThan(0);
        // (A hyphenated cell is a code; `edit` is also an ordinary word, so only codes are checked.)
        lines.forEach((line, index) => { if (index < details) { expect(line).not.toContain('0123456789ab'); if (fixture.approval.risk!.includes('-')) expect(line).not.toContain(fixture.approval.risk!); } });
        expect(lines.slice(details).join('\n')).toContain('0123456789ab');
        // B2: a `>` redirect (even under noclobber) is not called a delete; it says it can replace a file's contents.
        if (kind === 'shell') {
          const redirect = approvalCardLines({ ...fixture.approval, call: { kind: 'shell', command: "mkdir -p notes && (set -o noclobber; printf x > notes/a.txt)", tier: 'destructive', reason: 'shell.destructive.output-truncation' } },
            work, undefined, null, {}, NOW).join('\n');
          expect(redirect).toContain(w.risk['shell-output-truncation']!); expect(redirect).not.toContain(w.risk['shell-destructive']!);
          expect(w.risk['shell-output-truncation']).toBe({ en: "Can replace an existing file's contents (a > redirect; cannot be undone)", tr: 'Var olan bir dosyanın içeriğini değiştirebilir (> yönlendirmesi; geri alınamaz)' }[locale]);
        }
      });
    }
  }

  it('shows ordinary work only on the matching pending card without changing its sealed summary', async () => {
    const hex = 'a'.repeat(64), title = ['sk', 'SK'].join('-') + ' ve secret=true', summary = 'Plan · tasks: 1\n• [REDACTED] ve secret=[REDACTED]';
    const requester = { id: 'owner', issuer: 'test', subject: 'owner' };
    const record = { request: { schemaVersion: 3, approvalId: 'ap', scopeId: 's', subject: { kind: 'run-create', runId: 'r', commandId: 'c', inputDigest: hex, admissionDigest: hex, decisionRecordId: 'd' },
      requester, actionDigest: hex, policyRevision: 'p', summary, createdAt: NOW, expiresAt: NOW + 60_000,
      facts: { risk: { source: 'effect-class', effectClass: 'write', authority: false }, reversibility: { kind: 'none' }, onExpiry: 'nothing-runs', requiredAssurance: 'peer-session' } },
      revision: 0, status: 'pending', decision: null, keyId: 'k', mac: hex };
    const approval = { approvalId: 'ap', decisionRecordId: 'd' };
    const proposal = { scopeId: 's', runId: 'r', commandId: 'c', source: { kind: 'human' }, proposer: requester, graph: { tasks: [{ workInput: { title } }] } };
    const ledger = createWorklineLedgerPorts({ root: '/unused', scopeId: 's', options: {}, inspectWorkers: vi.fn(), inspectRun: vi.fn(), listApprovals: async () => [record],
      decideApproval: vi.fn(), approvedWork: { inspectRunProposal: async () => ({ proposal: { status: 'pending', approval, proposal } }) as never } })!;
    const read = async () => (await ledger.listApprovalPage!(null)).items[0]!;
    for (const locale of ['en', 'tr'] as const) expect.soft(approvalCardLines(await read(), workSurfaceLabels(locale), undefined, null, {}, NOW).join('\n')).toContain(title);
    expect(record.request.summary).toBe(summary);
    approval.decisionRecordId = 'other';
    expect((await read()).summary).toBe(summary);
  });

  it('a result card says that the tool already ran, what the model would see and what a no does; the list and an expired card say the same (EN and TR)', async () => {
    const { approvalRowPresentation } = await import('#surfaces/core/terminal-approval/index.js');
    const { approvalRecordSchema } = await import('#domain/index.js');
    const digest = 'a'.repeat(64), record = approvalRecordSchema.parse({ revision: 0, status: 'pending', decision: null, keyId: digest, mac: digest, request: { schemaVersion: 5, approvalId: 'result-card', scopeId: 's',
      requester: { id: 'p', issuer: 'os', subject: '1' }, actionDigest: digest, policyRevision: 'r', summary: 'write_file · a.ts · 0123456789ab', createdAt: NOW, expiresAt: NOW + 60_000,
      facts: { risk: null, reversibility: null, onExpiry: 'result-not-shown', requiredAssurance: 'turn-bound' },
      subject: { kind: 'agent-tool-call', purpose: 'show-result', turnId: 't', round: 1, index: 0, tool: 'write_file', toolVersion: 1, resource: 'a.ts', argsDigest: digest, resultDigest: digest, shownDigest: digest, displayRule: 1 } } });
    const ledger = createWorklineLedgerPorts({ root: '/', scopeId: 's', options: {}, inspectWorkers: (async () => ({})) as never, inspectRun: (async () => ({ run: null })) as never, listApprovals: async () => [record], decideApproval: async () => record })!;
    const listed = (await ledger.listApprovalPage!(null)).items[0]!;
    expect(listed).toMatchObject({ purpose: 'show-result', tool: 'write_file', target: 'a.ts' });
    for (const [locale, ran, refusal, waits, over] of [
      ['en', 'Already run: file write.', 'A no only keeps the result from the model. What the tool already did is not undone.', '1:00 left — if nobody decides, the model does not see the result', 'the model did not see the result'],
      ['tr', 'Zaten çalıştı: dosya yazma.', 'Ret yalnız sonucu modelden saklar. Aracın yaptığı iş geri alınmaz.', '1:00 içinde karar verilmezse model sonucu görmez', 'model sonucu görmedi']] as const) {
      const work = workSurfaceLabels(locale), w = work.approvalWindow, shown = '- old [hidden-unicode: 3 cp, 7-13 U+E0070..U+E006E, 0123456789ab]';
      const card = approvalCardLines({ ...listed, requester: '-' }, work, shown, null, { project: '/home/u/acme', mode: 'standart' }, NOW), text = card.join('\n');
      for (const part of [ran, refusal, waits, w.result.preview, shown, w.result.scope]) expect(text).toContain(part);
      // Nothing about a call to come: no risk, no tool rule, no "nothing runs", no missing-fields note and no elsewhere line beside the text itself.
      for (const part of [w.field.risk, w.field.why, w.time.replace('{clock}', '1:00'), w.noStructured, w.result.elsewhere, w.undo.unverified]) expect(text).not.toContain(part);
      const late = approvalCardLines(listed, work, shown, null, {}, NOW + 60_000).join('\n'); expect(late).toContain(over); expect(late).not.toContain(w.expired);
      expect(plainText(approvalWindowTitle({ ...listed, preview: shown }, w).spans)).toBe(w.result.title.replace('{tool}', w.tool.write));
      const stored = approvalCardLines(listed, work, undefined, null, {}, NOW).join('\n'); expect(stored).toContain(w.result.elsewhere); expect(stored).toContain(ran);
      expect(approvalRowPresentation(listed, 1, NOW, work).what).toContain(ran); expect(approvalCardPresentation(listed).purpose).toBe('show-result');
    }
  });

  it('a result card offers a yes only when the person can reach every character the model would get', () => {
    const digest = 'a'.repeat(64), cut = (kept: string | null) => ({ shown: 1, total: 900, bytes: 20, totalBytes: 90_000, digest, kept });
    for (const locale of ['en', 'tr'] as const) {
      const work = workSurfaceLabels(locale), item = base({ tool: 'read_file', target: 'a.txt', purpose: 'show-result', requiredAssurance: 'turn-bound', decisionCapability: 'k' });
      const offered = (preview: string | undefined, previewCut?: ReturnType<typeof cut>) => approvalDecisionCardLines(approvalCardPresentation({ ...item, ...(previewCut ? { previewCut } : {}) }), work, preview, null, undefined, {}, NOW).unavailable;
      expect(offered('plain <U+001B>]0;all shown<U+0007>')).toBeUndefined(); expect(offered('start', cut('/data/x.txt'))).toBeUndefined();
      // A sequence the terminal text drops, a shortened text kept nowhere, and a stored card without its text.
      for (const [preview, facts] of [['a\u001b]0;run rm -rf\u0007b', undefined], ['a\u0008b', undefined], ['start', cut(null)], [undefined, undefined]] as const)
        expect(offered(preview, facts), String(preview)).toMatch(locale === 'en' ? /whole text .* cannot be shown here/u : /metnin tamamı burada gösterilemiyor/u);
    }
  });

  it('the card of a call to come writes out its hidden characters, keeps the yes and the change colours', () => {
    const work = workSurfaceLabels('en'), hidden = 'a\u001b[8mb', seen = 'a<U+001B>[8mb';
    const card = (patch: Partial<WorklineApproval>, preview: string) => approvalDecisionCardLines(approvalCardPresentation(base(patch)), work, preview, null, undefined, {}, NOW);
    const write = card({ tool: 'write_file', target: `${hidden}.txt` }, `--- a\r\n+++ b\r\n-old\r\n+${hidden}\r\n`), text = write.lines.map(line => line.spans.map(part => part.text).join(''));
    expect(write.unavailable).toBeUndefined(); expect(text).toContain(`+${seen}`); expect(text.join('\n')).toContain(`${seen}.txt`); expect(text.join('\n')).not.toContain('\u001b'); expect(text.join('\n')).not.toContain('U+000D');
    expect(write.lines.find(line => line.spans.map(part => part.text).join('') === `+${seen}`)!.spans.every(part => part.role === 'diffAdded')).toBe(true);
    const shell = card({ tool: 'run_shell', target: hidden, call: { kind: 'shell', command: hidden } as never }, `$ ${hidden}`);
    expect(shell.unavailable).toBeUndefined(); expect(JSON.stringify(shell.lines)).toContain(seen);
  });

  it('a command card marks the CR of a CRLF in every field, from a live event and from a stored card', () => {
    const work = workSurfaceLabels('en'), command = 'echo one \\\r\ntouch second.txt', seen = 'echo one \\<U+000D>';
    for (const patch of [{ call: { kind: 'shell', command } as never }, {}]) {
      const lines = approvalDecisionCardLines(approvalCardPresentation(base({ tool: 'run_shell', target: command, ...patch })), work, `$ ${command}`, null, undefined, {}, NOW).lines.map(line => line.spans.map(part => part.text).join(''));
      expect(lines).toContain(seen); expect(lines).toContain(`$ ${seen}`);
    }
  });

  it('a call that no text can show safely gets a card without a yes, with the reason and no part of the call (EN and TR)', () => {
    const known = snapshotKnownSecrets([{ name: 'JOINED', value: 'abcdef' }]), command = "echo 'abc\u001b]'; touch second; echo '\u0007def'";
    for (const [locale, reason] of [['en', /Not everything this call would run can be shown/u], ['tr', /çalıştıracağı her şey güvenle gösterilemiyor/u]] as const) for (const [preview, call] of [['', undefined], [`$ ${command}`, { kind: 'shell', command }]] as const) {
      const card = approvalDecisionCardLines(approvalCardPresentation(base({ tool: 'run_shell', target: command, summary: `run_shell · ${preview ? command : '—'} · 0123456789ab`, ...(call ? { call: call as never } : {}) })), workSurfaceLabels(locale), preview, null, known, {}, NOW);
      expect(card.unavailable).toMatch(reason); expect(JSON.stringify(card.lines)).not.toMatch(/'abc|touch|second|def'/u);
      const plan = approvalDecisionCardLines(approvalCardPresentation(base({ plan: true, summary: 'plan' })), workSurfaceLabels(locale), `1. ${command}`, null, known, {}, NOW);
      expect(plan.unavailable).toMatch(reason); expect(JSON.stringify(plan.lines)).not.toMatch(/'abc|touch|second|def'/u);
    }
  });

  // L1 MCP-CORE item 6 (Astra 2435 P2): a hyphenated server's wire name (`docs-search` → `mcp__docs_search__…`) is an MCP tool, titled with its
  // real server name; the separator is the first `__` after the server, so a tool name with `_` stays whole.
  it('titles a hyphenated server\'s MCP tool as MCP with the server name restored (EN and TR)', () => {
    for (const locale of ['en', 'tr'] as const) {
      const work = workSurfaceLabels(locale), w = work.approvalWindow;
      const what = (tool: string) => approvalCardLines(base({ tool, target: null, risk: 'mcp-call', summary: `${tool} · mcp:x · 0123456789ab` }), work, `${tool} {}`, null, {}, NOW)
        .find(line => line.startsWith(w.field.what))!;
      const hyphenated = what('mcp__docs_search__query_docs');
      expect(what('mcp__docs-search__query_docs')).toBe(hyphenated);
      expect(hyphenated).toContain('query_docs'); expect(hyphenated).toContain('docs-search'); expect(hyphenated).not.toContain('mcp__docs_search__query_docs');
      expect(hyphenated).toBe(what('mcp__context7__query_docs').replace('context7', 'docs-search'));
      expect(what('mcp__a__b_c')).toBe(what('mcp__context7__query_docs').replace('context7', 'a').replace('query_docs', 'b_c'));
      expect(what('mcp__a_b__x')).toBe(what('mcp__context7__query_docs').replace('context7', 'a-b').replace('query_docs', 'x'));
      const stored = approvalCardLines(base({ tool: undefined, summary: 'mcp__docs-search__query_docs · mcp:docs-search · 0123456789ab' }), work, '', null, {}, NOW);
      expect(stored.find(line => line.startsWith(w.field.what))).toBe(hyphenated);
      expect(what(`mcp__${'a'.repeat(32)}__x`)).toBe(what('mcp__context7__query_docs').replace('context7', 'a'.repeat(32)).replace('query_docs', 'x'));
      for (const name of ['-docs', 'docs-', 'docs--search', 'Docs', '1docs', 'a'.repeat(33)]) {
        expect(what(`mcp__${name}__x`)).not.toContain(w.what.mcp.split('{')[0]!);
      }
    }
  });

  it('names the careful mode (the status row\'s ask-edits stop) under why asked, EN and TR (T2 integration)', () => {
    for (const [locale, words] of [['en', 'Mode: careful (edits ask too)'], ['tr', 'Mod: dikkatli (düzenlemeler de sorulur)']] as const) {
      const text = approvalCardLines(KINDS.edit.approval, workSurfaceLabels(locale), KINDS.edit.preview, null, { project: '/home/u/acme', mode: 'ask-edits' }, NOW).join('\n');
      expect(text).toContain(words);
    }
  });

  it('D-10: an operation names its catalog or policy under why asked, while an undeclared tool rule stays unknown (EN/TR)', () => {
    for (const [locale, reason] of [['en', "the operation's catalog entry or your policy asks before it runs"], ['tr', 'işlemin katalog kaydı ya da politikanız çalışmadan önce sorar']] as const) {
      const work = workSurfaceLabels(locale), w = work.approvalWindow;
      for (const risk of ['write', 'irreversible · authority']) {
        const lines = approvalCardLines(base({ summary: 'purchase.approve@1 · purchase/42 · 0123456789ab', risk }), work, '', null, {}, NOW);
        const why = lines.find(line => line.startsWith(w.field.why))!;
        expect(why).toContain(reason); expect(why).not.toContain(w.rule['unknown']);
        proof(`D-10 ${locale} ${risk}`, lines.join('\n'));
      }
      const unknown = approvalCardLines(base({ tool: 'fixture_tool', risk: null }), work, '', null, {}, NOW);
      expect(unknown.find(line => line.startsWith(w.field.why))).toContain(w.rule['unknown']);
      // v32: a chat proposal card whose producer names the deciding rule shows it on the first page, not the unknown wording.
      const proposal = approvalCardLines(base({ tool: 'propose_work', risk: null, rule: 'first-run-mcp-propose-work' }), work, '', null, {}, NOW);
      const named = proposal.find(line => line.startsWith(w.field.why))!;
      expect(named).toContain('first-run-mcp-propose-work'); expect(named).not.toContain(w.rule['unknown']);
      // R9e: a plan's Run-create card (no call, cell or setting) leaves out the tool rule, risk and undo rows; its summary is the what.
      const plan = approvalCardLines(base({ runId: 'r', risk: null, summary: 'Tasks: 1\nDeclared budget ceiling: $2.00' }), work, '', null, { project: '/home/u/acme', mode: 'standart' }, NOW).join('\n');
      for (const field of ['why', 'risk', 'undo'] as const) expect(plan).not.toContain(w.field[field]);
      for (const field of ['what', 'where', 'onBehalf', 'scope', 'time'] as const) expect(plan).toContain(w.field[field]);
      // L232: a plan that carries the person's input declares its risk; no tool failed to declare its undo.
      const input = approvalCardLines(base({ runId: 'r', summary: 'Tasks: 1', risk: 'read · authority', packageReview: true, preview: 'exact input' }), work, '', null, { project: '/home/u/acme', mode: 'standart' }, NOW).join('\n');
      expect(input).toContain('exact input'); expect(input).toContain(w.field.risk); expect(input).not.toContain(w.undo.unknown);
    }
  });

  it('shortens only the complete home prefix in the where field, retaining non-home paths and the source project', () => {
    for (const locale of ['en', 'tr'] as const) for (const [project, home, shown] of [
      ['/home/u/acme', '/home/u', '~/acme'], ['/home/u', '/home/u/', '~'], ['/home/user/acme', '/home/u', '/home/user/acme'],
      ['/srv/acme', '/home/u', '/srv/acme'], ['/home/u/acme', undefined, '/home/u/acme'], ['C:\\Users\\u\\acme', 'C:\\Users\\u', '~\\acme'],
    ] as const) {
      const work = workSurfaceLabels(locale), context = { project, home };
      const lines = approvalCardLines(KINDS.shell.approval, work, '', null, context, NOW);
      const where = lines.find(line => line.startsWith(work.approvalWindow.field.where))!;
      expect(where).toContain(work.approvalWindow.where.replace('{path}', shown));
      expect(context.project).toBe(project); expect(shortenHomePath(project, home)).toBe(shown);
    }
  });

  it('shell: the full command (not the 200-character call line), the structured posture under where (never the engine sentence), the session scope sentence', () => {
    const w = workSurfaceLabels('tr').approvalWindow;
    const text = approvalCardLines(KINDS.shell.approval, workSurfaceLabels('tr'), KINDS.shell.preview, 'rm -rf build && npm test', {}, NOW).join('\n');
    expect(text).toContain('Kabuk komutu çalıştırılacak'); expect(text).toContain('rm -rf build && npm test');
    expect(text).toContain('bubblewrap yalıtım alanı içinde: proje yazılabilir; deckent yetki dosyaları salt okunur, .git salt okunur, ağ kapalı'); expect(text).toContain('Silme içeriyor (geri alınamaz)');
    // The engine's English posture sentence is never parsed into a field; it stays only in the producer's preview, shown whole (Astra 2431).
    const lines = text.split('\n'), preview = lines.indexOf('Önizleme');
    expect(lines.findIndex(line => line.includes('Runs in the bubblewrap sandbox'))).toBeGreaterThan(preview);
    expect(preview).toBeGreaterThan(0);
    expect(text).toContain('Hayır — geri alınamaz');
    expect(text).toContain('Kural: silme içeren kabuk komutları her zaman onay ister · Mod: bilinmiyor');
    expect(text).toContain('4:32 içinde karar verilmezse hiçbir şey çalışmaz');
    expect(text).toContain(w.whereUnknown);
  });

  it('a cut preview says so in the catalog words; the engine marker and sha256 stay out of the primary rows', () => {
    const work = workSurfaceLabels('en'), digest = 'a'.repeat(64);
    const cut = `[Deckent: preview cut to 2 of 900 lines (120 of 90000 bytes); whole text sha256 ${digest}; complete at /data/approval-previews/x.txt]\n(+900 −0 lines)\n+one\n+two`;
    const lines = approvalCardLines(base({ tool: 'write_file', target: 'big.txt', risk: 'edit', call: { kind: 'edit', path: 'big.txt', added: 900, removed: 0 },
      previewCut: { shown: 2, total: 900, bytes: 120, totalBytes: 90000, digest, kept: '/data/approval-previews/x.txt' } }), work, cut, null, {}, NOW);
    expect(lines).toContain('Preview shortened: the first 2 of 900 lines (120 of 90000 bytes)');
    // The facts come from the event, not from the marker line; the marker stays in the producer's preview, which is shown whole.
    expect(lines.findIndex(line => line.includes('[Deckent:'))).toBeGreaterThan(lines.indexOf('Preview'));
    const details = lines.indexOf('Details');
    // The digest is not in the primary rows; it is named in the details (and stays inside the producer's marker line in the preview).
    expect(lines.findIndex(line => line.includes(digest))).toBeGreaterThan(lines.indexOf('Preview'));
    expect(lines.slice(details).some(line => line.includes(digest))).toBe(true);
    expect(lines.join('\n')).toContain('Complete text kept at: /data/approval-previews/x.txt');
  });

  it('word-level diff: the changed middle of a removed/added pair is bold, the +/- text stays for NO_COLOR', () => {
    const rows = diffRows([{ spans: [span('-const limit = 10;')], fields: [] }, { spans: [span('+const limit = 20;')], fields: [] }, { spans: [span(' same')], fields: [] }]);
    const bold = (index: number) => rows[index]!.spans.filter(part => part.bold).map(part => part.text).join('');
    expect(bold(0)).toBe('1'); expect(bold(1)).toBe('2');
    expect(rows[0]!.spans.map(part => part.text).join('')).toBe('-const limit = 10;');
    expect(rows[0]!.spans.every(part => part.role === 'diffRemoved')).toBe(true); expect(rows[1]!.spans.every(part => part.role === 'diffAdded')).toBe(true);
    expect(rows[2]!.spans.every(part => part.role === undefined)).toBe(true);
  });
});

const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });
const turn = (patch: Partial<Extract<TurnDelta, { kind: 'approval'; phase: 'requested' }>>, hold: Promise<void>) => async function* () {
  yield { kind: 'tool' as const, phase: 'started' as const, callId: 'c1', name: 'run_shell', target: 'rm -rf build', status: null, ms: null };
  yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: 'appr-w', revision: 0, summary: 'run_shell · rm -rf build · 0123456789ab',
    preview: '$ rm -rf build\nrisk: destructive (rm)\nRuns on this machine as your user.', expiresAt: Date.now() + 600_000, risk: 'shell-destructive',
    tool: 'run_shell', target: 'rm -rf build', ...patch };
  await hold;
  yield { kind: 'done' as const, finish: 'stop' as const };
};
const port = (calls: unknown[][]) => ({ scopeId: 'scope-a', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope-a', sources: [] } as never; }, async inspectRun() { return null; },
  async decideApproval(approval: { approvalId: string }, decision: string, standing?: string, reason?: string) {
    calls.push([approval.approvalId, decision, standing, reason]);
    return { approvalId: approval.approvalId, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided' as const, decision, expiresAt: 0 };
  } });


describe('approval window in the real Workline', () => {
  it('the real approval window shortens home and wraps preview words while keeping a command character-exact', async () => {
    let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
    const labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('tr') };
    const view = mountWorkline({ labels, ledger: port([]) as never, projectRoot: '/home/u/acme', homeDirectory: '/home/u',
      streamTurn: turn({ preview: 'Firstword Secondword Thirdword Fourthword', call: { kind: 'shell', command: 'echo  keep  spaces', tier: 'read-only', reason: 'read-only' } }, hold) as never }, 40); mounted.push(view.instance);
    try {
      await settle(20); view.stdin.write('go\r');
      await until(() => view.stdout.frame.includes('Firstword'), 'word-wrapped preview');
      const rows = view.stdout.frame.split('\n').map(row => row.trim());
      expect(view.stdout.frame).toContain('~/acme'); expect(view.stdout.frame).not.toContain('/home/u/acme');
      expect(rows.some(row => row.includes('Firstword Secondword Thirdword'))).toBe(true);
      expect(rows.some(row => row.includes('Fourthword'))).toBe(true);
      expect(view.stdout.frame).toContain('echo  keep  spaces');
      proof('home and word wrap TR 40', view.stdout.frame);
    } finally { release(); }
    // Exact wrapping remains available for command/pattern rows: it retains repeated whitespace.
    const exact = layoutWindowLines([{ spans: [span('echo  keep  spaces')], exact: true }], 7).map(plainText);
    expect(exact.join('')).toBe('echo  keep  spaces');
    // A run of spaces is never left invisible at the end of a row.
    expect(layoutWindowLines([{ spans: [span('echo  keep it')], exact: true }], 7).map(plainText)).toEqual(['echo  k', 'eep it']);
    // No word is cut in two while it fits a row; a longer one is, and every character stays.
    expect(layoutWindowLines([{ spans: [span('run the uygulanan plan abcdefghijkl')], exact: true }], 10).map(plainText)).toEqual(['run the ', 'uygulanan ', 'plan ', 'abcdefghij', 'kl']);
  });

  for (const locale of ['en', 'tr'] as const) it(`${locale}: literal hyphenated MCP server has an MCP approval window title`, async () => {
    let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
    const labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale) }, w = labels.work.approvalWindow;
    const view = mountWorkline({ labels, ledger: port([]) as never, streamTurn: turn({ tool: 'mcp__docs-search__query_docs', target: null,
      summary: 'mcp__docs-search__query_docs · mcp:docs-search · 0123456789ab', risk: 'mcp-call', preview: '',
      call: { kind: 'mcp', server: 'docs-search', tool: 'query_docs' } }, hold) as never }, 100); mounted.push(view.instance);
    try {
      await settle(20); view.stdin.write('go\r');
      const toolTitle = w.tool.mcp.replace('{tool}', 'query_docs').replace('{server}', 'docs-search');
      const title = w.title.replace('{tool}', toolTitle);
      await until(() => view.stdout.frame.includes(title), 'MCP approval title');
      proof(`MCP hyphen title ${locale}`, view.stdout.frame);
    } finally { release(); }
  });

  for (const locale of ['en', 'tr'] as const) {
    it(`${locale}, NO_COLOR, 40 columns: every row fits, labels carry the meaning without colour, no escape colour codes`, async () => {
      let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
      const labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale) }, w = labels.work.approvalWindow;
      const view = mountWorkline({ labels, streamTurn: turn({}, hold) as never, ledger: port([]) as never, projectRoot: '/home/u/acme' }, 40);
      mounted.push(view.instance);
      await settle(20); for (const char of 'go\r') { view.stdin.write(char); await settle(2); }
      await until(() => view.stdout.frame.includes(w.field.what), 'approval window');
      await settle(40);
      const frame = view.stdout.frame;
      proof(`workline ${locale} NO_COLOR 40 columns`, frame);
      for (const row of frame.split('\n')) expect([...row].length).toBeLessThanOrEqual(40);
      expect(frame.includes('\u001B[3')).toBe(false); expect(frame.includes('\u001B[9')).toBe(false);
      expect(frame).toContain(w.field.risk); expect(frame).toContain(w.risk['shell-destructive']!.slice(0, 12));
      expect(frame).toContain('rm -rf build');
      release();
    });
  }

  it('an approval window takes the screen from an open tasks window (one visible window), fits the terminal rows, and the tasks window returns after the decision (T3 L5)', async () => {
    let releaseA!: () => void, releaseB!: () => void;
    const gateA = new Promise<void>(resolve => { releaseA = resolve; }), holdB = new Promise<void>(resolve => { releaseB = resolve; });
    let started = 0;
    const streamTurn = () => {
      started++;
      return started === 1 ? (async function* () { await gateA; yield { kind: 'done' as const, finish: 'stop' as const }; })()
        : turn({ preview: `$ ${'x '.repeat(10)}\nrisk: destructive (rm)\n${Array.from({ length: 30 }, (_, i) => `posture ${i}`).join('\n')}` }, holdB)();
    };
    const work = workSurfaceLabels('en'), labels = { ...WORKLINE_TEST_LABELS, work };
    const calls: unknown[][] = [];
    const view = mountWorkline({ labels, streamTurn: streamTurn as never, ledger: { ...port(calls), async listWorkers() { return { schemaVersion: 1, observedAt: Date.now(), scopeId: 'scope-a', control: 'observe-only',
      sources: [{ workers: Array.from({ length: 10 }, (_, index) => ({ taskId: `t-${index}`, provider: 'claude', process: 'running', authority: 'next-ledger', files: null })) }] } as never; } } as never, pollMs: 40 }, 120, { rows: 30 });
    mounted.push(view.instance);
    await settle(20);
    // Turn one is busy; /tasks and the second turn queue behind it. When turn one ends the tasks window opens and turn two asks for approval over it.
    for (const line of ['one', '/tasks', 'two']) { for (const char of `${line}\r`) { view.stdin.write(char); await settle(2); } }
    releaseA();
    await until(() => view.stdout.frame.includes('What:'), 'approval window over the tasks window'); await settle(80);
    const frame = view.stdout.frame;
    proof('workline en 30 rows, approval over a tasks window', frame);
    expect(frame).not.toContain(work.live!.tasksHints!); // the tasks window steps aside while the approval window is up
    expect(frame).toMatch(/rows 1–\d+ of \d+/u);
    const live = frame.slice(frame.indexOf('What:') - 400);
    expect(live.split('\n').filter(Boolean).length).toBeLessThanOrEqual(30);
    view.stdin.write('\u001B'); // The card holds the keyboard by itself (slice 2); Esc denies
    await until(() => calls.length === 1, 'decision reached the port'); releaseB();
    await until(() => view.stdout.frame.includes(work.live!.tasksHints!), 'the tasks window is back after the decision');
  });

  it('/approvals rows with the catalog: what, who and how long; no approval id on the row', async () => {
    const now = Date.now();
    const items = [base({ approvalId: 'b8f1c2d3-0000-4000-8000-000000000001', tool: 'run_shell', target: 'npm test', requester: 'user-1@host-1', createdAt: now - 125_000, expiresAt: now + 600_000 }),
      base({ approvalId: 'b8f1c2d3-0000-4000-8000-000000000002', summary: 'Deploy the release', runId: 'run-1', taskId: 'task-1', requester: 'svc@host', expiresAt: now + 600_000 })];
    for (const locale of ['en', 'tr'] as const) {
      const labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale) };
      const view = mountWorkline({ labels, pollMs: 10_000, ledger: { ...port([]), async listApprovalPage() { return { items, nextAfter: null }; } } as never }, 160);
      mounted.push(view.instance);
      for (const char of '/approvals\r') { view.stdin.write(char); await settle(2); }
      await until(() => view.stdout.frame.includes(labels.work.window.approvalsTitle), `approvals window ${locale}`); await settle(40);
      const frame = view.stdout.frame;
      proof(`approvals list ${locale}`, frame);
      expect(frame).toContain(locale === 'en' ? '1. A shell command will run: npm test · requested by user-1@host-1 · waiting 2' : '1. Kabuk komutu çalıştırılacak: npm test · isteyen user-1@host-1 · 2');
      expect(frame).toContain(locale === 'en' ? '2. Deploy the release · requested by svc@host · waiting an unknown time' : '2. Deploy the release · isteyen svc@host · bilinmeyen bir süredir bekliyor');
      expect(frame).not.toContain('b8f1c2d3');
      view.stdin.write('\u001B'); await settle(40);
    }
  });

});
describe('approval window in the real Workline', () => {
  it('after expiry the window says nothing ran and y decides nothing', async () => {
    const calls: unknown[][] = [];
    let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
    const labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('en') };
    const expiresAt = Date.now() + 600_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt - 600_000);
    const view = mountWorkline({ labels, streamTurn: turn({ expiresAt }, hold) as never, ledger: port(calls) as never });
    mounted.push(view.instance);
    try {
      await settle(20); for (const char of 'go\r') { view.stdin.write(char); await settle(2); }
      await until(() => view.stdout.frame.includes('What:'), 'pending approval before expiry');
      expect(view.stdout.frame).not.toContain('Time is up — nothing ran');
      clock.mockReturnValue(expiresAt + 1);
      await until(() => view.stdout.frame.includes('Time is up — nothing ran'), 'expired window', 400);
      view.stdin.write('y'); await settle(80); view.stdin.write('\r'); await settle(80);
      expect(calls).toEqual([]);
    } finally { release(); clock.mockRestore(); }
  });

  it('Tab writes a reason (a typed y there is text, not a decision); the decision carries it to the port', async () => {
    const calls: unknown[][] = [];
    let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
    const labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('en') };
    const view = mountWorkline({ labels, streamTurn: turn({}, hold) as never, ledger: port(calls) as never });
    mounted.push(view.instance);
    await settle(20); for (const char of 'go\r') { view.stdin.write(char); await settle(2); }
    await until(() => view.stdout.frame.includes('Tab reason'), 'window'); await settle(40);
    view.stdin.write('\t'); await until(() => view.stdout.frame.includes('Reason:'), 'reason field');
    for (const char of 'yes, the build dir is stale') { view.stdin.write(char); await settle(2); }
    await settle(40);
    expect(calls).toEqual([]);
    view.stdin.write('\r'); await settle(40);
    expect(calls).toEqual([]);
    view.stdin.write('n');
    await until(() => calls.length === 1, 'decided');
    expect(calls).toEqual([['appr-w', 'deny', undefined, 'yes, the build dir is stale']]);
    release();
  });

  it('/service-restart stops only the service that ran when its card opened; a failed look is reported and restarts nothing (#274 r10)', async () => {
    const named: unknown[] = []; let instance: string | null = 'instance-a', look: (() => Promise<string | null>) | undefined;
    const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('en') }, restartService: async inspected => { named.push(inspected); return `RESTARTED-${named.length}`; },
      serviceInstance: async () => look ? look() : instance });
    mounted.push(view.instance);
    const answer = async () => {
      for (const char of '/service-restart\r') { view.stdin.write(char); await settle(2); }
      await until(() => view.stdout.frame.includes('Restart the runtime service?'), 'confirm window'); await settle(40);
      instance = 'instance-b'; view.stdin.write('y');
      await until(() => !view.stdout.frame.includes('Restart the runtime service?'), 'closed'); await settle(40);
    };
    await answer(); expect(named).toEqual(['instance-a']);
    instance = null; await answer(); expect(named).toEqual(['instance-a', null]);
    // The look ends before the card opens: a slow one delays the card, a failed one opens none.
    let release!: (seen: string) => void; look = () => new Promise(resolve => { release = resolve; });
    const type = async () => { for (const char of '/service-restart\r') { view.stdin.write(char); await settle(2); } };
    await type(); await settle(80); expect(view.stdout.frame).not.toContain('Restart the runtime service?');
    release('instance-slow'); await until(() => view.stdout.frame.includes('Restart the runtime service?'), 'card after the look'); await settle(40);
    view.stdin.write('y'); await until(() => named.length === 3, 'restart'); expect(named[2]).toBe('instance-slow'); await settle(40);
    look = async () => { throw new Error('LOOK-FAILED'); };
    await type(); await settle(120); expect(view.stdout.frame).not.toContain('Restart the runtime service?'); expect(named).toHaveLength(3);
  });

  it('/service-restart asks first: n, Enter and Esc keep the service; y restarts it once', async () => {
    let restarts = 0;
    const labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('en') };
    const view = mountWorkline({ labels, restartService: async () => { restarts++; return 'RESTARTED'; } });
    mounted.push(view.instance);
    const type = async (text: string) => { for (const char of text) { view.stdin.write(char); await settle(2); } };
    for (const key of ['n', '\r', '\u001B']) {
      await type('/service-restart\r');
      await until(() => view.stdout.frame.includes('Restart the runtime service?'), 'confirm window'); await settle(40);
      view.stdin.write(key);
      await until(() => !view.stdout.frame.includes('Restart the runtime service?'), 'closed');
    }
    expect(restarts).toBe(0);
    expect(view.stdout.text).toContain('Service restart cancelled; nothing changed.');
    await type('/service-restart\r');
    await until(() => view.stdout.frame.includes('Restart the runtime service?'), 'confirm window'); await settle(40);
    view.stdin.write('y');
    await until(() => view.stdout.text.includes('RESTARTED'), 'restarted');
    expect(restarts).toBe(1);
  });
});

describe('the decision reason reaches the decision command', () => {
  it('a typed reason replaces the default sentence; none keeps it', async () => {
    const sent: Record<string, unknown>[] = [];
    const ports = createWorklineLedgerPorts({ root: '/tmp/x', scopeId: 'scope-a', options: {} as never, locale: 'en',
      inspectWorkers: (async () => ({})) as never, inspectRun: (async () => ({ run: null })) as never, listApprovals: async () => [],
      decideApproval: async (input: unknown) => { sent.push(input as Record<string, unknown>); throw new Error('stop'); } })!;
    await ports.decideApproval!({ approvalId: 'a', revision: 0 }, 'deny', undefined, '  stale build  ').catch(() => undefined);
    await ports.decideApproval!({ approvalId: 'a', revision: 0 }, 'deny').catch(() => undefined);
    expect(sent.map(item => item['reason'])).toEqual(['stale build', 'Denied by the operator in the deckent terminal.']);
  });
});

// T2-FOLLOWUP REVERSIBILITY (owner 2026-10-07, Jev 8cc5e230) and POSTURE (L1 D2/D4): the "can it be undone" field is filled by what the call
// is, cautiously and never "reversible" without evidence; a shell call's posture is worded from structured facts, EN and TR.
describe('approval window: reversibility by call kind and structured posture (T2-FOLLOWUP)', () => {
  const undoOf = (approval: WorklineApproval, locale: 'en' | 'tr') => {
    const w = workSurfaceLabels(locale).approvalWindow;
    const row = approvalCardLines(approval, workSurfaceLabels(locale), undefined, null, {}, NOW).find(line => line.startsWith(w.field.undo))!;
    return row.slice(w.field.undo.length).trim();
  };
  it('words every kind in EN and TR: edit unverified, shell unknown, destructive shell irreversible, fetch no change, MCP as its server declares', () => {
    const cases: [Partial<WorklineApproval>, string, string][] = [
      [{ tool: 'edit_file', target: 'a', risk: 'edit', undo: 'unverified' }, 'Not checked — deckent does not keep the earlier content', 'Kontrol edilmedi — deckent önceki içeriği saklamıyor'],
      [{ tool: 'write_file', target: 'a', risk: 'edit-floor' }, 'Not checked — deckent does not keep the earlier content', 'Kontrol edilmedi — deckent önceki içeriği saklamıyor'],
      [{ tool: 'run_shell', target: 'npm test', risk: 'shell-other-modify', undo: 'may-change' }, 'Unknown (it can change the system)', 'Bilinmiyor (sistemi değiştirebilir)'],
      [{ tool: 'run_shell', target: 'rm -rf b', risk: 'shell-destructive', undo: 'irreversible' }, 'No — it cannot be undone', 'Hayır — geri alınamaz'],
      [{ tool: 'fetch_url', target: 'https://x.org', risk: 'fetch-unlisted', undo: 'no-change' }, 'Nothing to undo — it changes nothing', 'Geri alınacak bir şey yok — değişiklik yapmaz'],
      [{ tool: 'mcp__docs__query', target: null, risk: 'mcp-call', undo: 'server-read-only' }, 'The server says it changes nothing (read-only)', 'Sunucu bildiriyor: değişiklik yapmaz (salt okuma)'],
      [{ tool: 'mcp__fs__append', target: null, risk: 'mcp-call', undo: 'server-additive' }, 'The server says it only adds, never deletes or overwrites', 'Sunucu bildiriyor: yalnız ekler, silmez ya da üzerine yazmaz'],
      [{ tool: 'mcp__fs__rm', target: null, risk: 'mcp-floor', undo: 'server-destructive' }, 'The server says it can delete or overwrite (destructive)', 'Sunucu bildiriyor: silebilir ya da üzerine yazabilir (yıkıcı)'],
      [{ tool: 'mcp__x__y', target: null, risk: 'mcp-call', undo: 'server-silent' }, 'The server does not say', 'Sunucu bildirmiyor'],
      // A stored MCP card (no producer word): the server's declaration is not known here, so it is "not declared", never guessed.
      [{ tool: 'mcp__x__y', target: null, risk: 'mcp-call' }, 'not declared by the tool', 'araç bildirmedi'],
      // A catalog operation keeps its sealed facts.
      [{ undo: 'ops.rollback@1' }, 'Yes — a compensating operation exists (see Details)', 'Evet — telafi işlemi var (Ayrıntı\'da)'],
    ];
    for (const [patch, en, tr] of cases) {
      expect(undoOf(base(patch), 'en'), JSON.stringify(patch)).toBe(en);
      expect(undoOf(base(patch), 'tr'), JSON.stringify(patch)).toBe(tr);
    }
    // Never "reversible" for a tool call: no tool-call word in either catalog claims it.
    for (const locale of ['en', 'tr'] as const) {
      const words = workSurfaceLabels(locale).approvalWindow.undo;
      for (const key of ['unverified', 'may-change', 'irreversible', 'no-change', 'server-read-only', 'server-additive', 'server-destructive', 'server-silent'] as const) {
        expect(words[key]).not.toMatch(/^(Yes|Evet)\b/u);
      }
    }
    // A tool-call word never adds a compensation detail line.
    expect(approvalCardLines(base(cases[0]![0]), workSurfaceLabels('en'), undefined, null, {}, NOW).join('\n')).not.toContain(workSurfaceLabels('en').approvalWindow.detail.compensation.split('{')[0]!);
  });

  it('words the posture: host, a degraded sandbox, a passed-over realm, an open view and an unknown realm id', () => {
    const shell = (posture: NonNullable<WorklineApproval['posture']>) => base({ tool: 'run_shell', target: 'make', risk: 'shell-other-modify', posture });
    const rows = (approval: WorklineApproval, locale: 'en' | 'tr') => approvalCardLines(approval, workSurfaceLabels(locale), '$ make\nrisk: modify (x)\nENGINE SENTENCE', 'make', {}, NOW).join('\n');
    const host = shell({ realm: 'host', containment: 'host', project: 'writable', git: 'writable', network: 'reachable', passedOver: ['bubblewrap', 'landlock'] });
    expect(rows(host, 'en')).toContain('On this machine as your user — not a sandbox: files, processes and the network are reachable');
    expect(rows(host, 'tr')).toContain('Bu makinede senin kullanıcınla — yalıtım alanı değil: dosyalar, süreçler ve ağ erişilebilir');
    expect(rows(host, 'tr')).toContain('Tercih edilen yalıtım alanı kullanılamadı: bubblewrap, landlock');
    const degraded = shell({ realm: 'landlock', containment: 'degraded', project: 'read-only', git: 'read-only', network: 'closed', passedOver: [] });
    expect(rows(degraded, 'en')).toContain('In the landlock sandbox: the project is read-only, .git read-only, network off');
    expect(rows(degraded, 'tr')).toContain('Yalıtım alanı eksik korumalı (degraded)');
    const open = shell({ realm: 'bubblewrap', containment: 'sandbox', project: 'writable', git: 'writable', network: 'reachable', passedOver: [] });
    expect(rows(open, 'tr')).toContain('bubblewrap yalıtım alanı içinde: proje yazılabilir; deckent yetki dosyaları salt okunur, .git yazılabilir, ağ açık');
    const overlay = shell({ realm: 'enterprise-vm', containment: 'sandbox', project: 'write-set', git: 'read-only', network: 'closed', passedOver: [] });
    expect(rows(overlay, 'en')).toContain('In the enterprise-vm sandbox: changes are kept separate and applied after the command if policy allows. Without a private folder outside the project, the project stays read-only, .git read-only, network off');
    expect(rows(overlay, 'tr')).toContain('Proje dışında özel klasör hazırlanamazsa proje salt okunur kalır');
    // The engine sentence is never worded into the posture rows; it stays in the producer's preview below the Preview heading.
    for (const approval of [host, degraded, open, overlay]) for (const locale of ['en', 'tr'] as const) {
      const lines = rows(approval, locale).split('\n'), heading = workSurfaceLabels(locale).approvalWindow.field.preview;
      expect(lines.findIndex(line => line.includes('ENGINE SENTENCE'))).toBeGreaterThan(lines.indexOf(heading));
    }
  });
});

it('K23 worker card shows exact Run/Task/Attempt and argsDigest with witnessed-terminal wording in both catalogs', async () => {
  const { workerToolCardSummary } = await import('#capabilities/index.js');
  const summary = workerToolCardSummary({ identity: { runId: 'worker-run', taskId: 'worker-task', attemptId: 'worker-attempt', scopeId: 'scope', generation: 1, layoutRevision: 'l' },
    turnId: 'worker-turn', tool: 'write_file', resource: 'src/result.ts', argsDigest: 'f'.repeat(64) });
  const worker = (await import('#capabilities/index.js')).readWorkerToolCard(summary)!;
  for (const fields of [{ summary }, { summary: 'Human-readable worker call', worker }]) for (const locale of ['en', 'tr'] as const) {
    const lines = approvalCardLines(base({ ...fields, tool: 'write_file', target: 'src/result.ts', risk: 'edit-self-source', requiredAssurance: 'turn-bound', preview: '+exact worker content\n-last hidden payload' }),
      workSurfaceLabels(locale), undefined, null, {}, NOW).join('\n');
    for (const value of ['worker-run', 'worker-task', 'worker-attempt', 'src/result.ts', 'f'.repeat(64), '+exact worker content', '-last hidden payload']) expect(lines).toContain(value);
    expect(lines).not.toContain(locale === 'tr' ? 'burada yalnız reddedebilirsiniz' : 'here you can only deny');
    expect(lines).toContain(locale === 'tr' ? 'kişi tanığıyla' : 'witnessed terminal');
    const { workerApprovalWaitLines } = await import('../../../src/surfaces/core/terminal-work/internal/job-windows.js');
    const ledger = { scopeId: 'scope', listApprovalPage: async () => ({ items: [base({ ...fields, expiresAt: Date.now() + 60000, risk: 'edit-self-source' })], nextAfter: null }) };
    const waits = await workerApprovalWaitLines(ledger as never, 'worker-run', workSurfaceLabels(locale));
    expect(waits.map(line => plainText(line.spans)).join(' ')).toContain(locale === 'tr' ? 'Onayınız bekleniyor' : 'Waiting for your approval');
    expect(waits.map(line => plainText(line.spans)).join(' ')).toContain('worker-attempt');
    expect(await workerApprovalWaitLines(ledger as never, 'another-run', workSurfaceLabels(locale))).toEqual([]);
  }
});

it('shows the repeat warning above the action and keeps the same title with or without live tool fields', () => {
  const labels = workSurfaceLabels('en').approvalWindow, warning = 'An earlier call may already have taken effect. Check the result before approving a repeat.';
  const binding = 'write_file · src/new.ts · 0123456789ab';
  for (const fields of [{ tool: 'write_file', target: 'src/new.ts' }, {}]) {
    const original = base({ ...fields, summary: binding }), card = { ...original, summary: warning + '\n' + binding };
    expect(approvalWindowTitle(card, labels)).toEqual(approvalWindowTitle(original, labels));
    const lines = approvalWindowLines(card, labels, NOW);
    expect(plainText(lines[0]!.spans)).toBe(warning);
    expect(plainText(lines[1]!.spans)).toContain('src/new.ts');
  }
});
