import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runAgentTurn, agentTurnTruncatedCallsNote, type AgentRoundOutcome, type AgentTurnPorts } from '#engine/index.js';
import { MESSAGE_REGISTRY, t, workReplayNote, type MessageKey } from '#platform/index.js';
import { providerRejectionHint, formatContextTokens, cells, footerText } from '#surfaces/core/terminal-render-ink/index.js';
import { terminalRenderLabels } from '#surfaces/core/terminal-labels/index.js';

describe('terminal turn-outcome catalog guard', () => {
  it('every producer outcome key has EN/TR text and identical placeholders; closures cannot return literal prose', () => {
    const producers = [...['loop.ts', 'durable.ts', 'store.ts'].map(file => `src/engine/core/agent-turn/internal/${file}`),
      'src/platform/core/i18n/internal/replay.ts', 'src/composition/core/agent-turn/internal/turn.ts'].map(file => readFileSync(file, 'utf8')).join('\n');
    const used = [...producers.matchAll(/(?:t|has)\('(agent\.turn\.outcome\.[\w]+)'/g)].map(match => match[1]!);
    const en = MESSAGE_REGISTRY.catalogs.en, tr = MESSAGE_REGISTRY.catalogs.tr;
    const keys = Object.keys(en).filter(key => key.startsWith('agent.turn.outcome.'));
    expect([...new Set(used)].sort()).toEqual(keys.sort());
    for (const key of keys) {
      expect(tr[key], key).toBeTruthy(); expect(tr[key], key).not.toBe(en[key]);
      const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
      expect(params(tr[key]!), key).toEqual(params(en[key]!));
    }
    expect(producers).not.toMatch(/finish\('[^']+',\s*[`'"][A-Z]/);
    expect(producers).not.toMatch(/note:\s*['"`][A-Z]/);
  });

  it('reviews every EN/TR retry key and never passes advice through an admitted turn', async () => {
    const advice = /\b(?:resend|resubmit|retry\w*|try (?:it )?again|(?:send|sending|submit|ask|plan)\b[^.\n]{0,90}\bagain|new (?:work|request|turn|message|conversation|worker attempt)|shorter request|repeat what|replay the same command)\b|(?:yeniden|tekrar) (?:gönder|dene(?:yin|mek|me\b|$)|dene\b|yolla|ilet|planla)|yeni (?:bir )?(?:iş\b|tur|konuşma|ileti|mesaj|istek)|daha kısa (?:bir )?istek|komutu inceleyin veya tekrarlayın|\/do\b/iu;
    const { en, tr } = MESSAGE_REGISTRY.catalogs;
    const hits = Object.keys(en).filter(key => advice.test(en[key]!) || advice.test(tr[key]!)).sort();
    const inventory = JSON.parse(readFileSync('tests/fixtures/i18n/turn-retry-keys.json', 'utf8'));
    expect(hits).toEqual(inventory);
    const commandId = 'propose-work-' + 'b'.repeat(40);
    for (const language of ['en', 'tr'] as const) {
      const catalog = MESSAGE_REGISTRY.catalogs[language];
      const unsafe = hits.map(key => catalog[key]).join(' ');
      const events: { kind: string; note?: string | null }[] = [];
      const result = await runAgentTurn({ language, messages: [{ role: 'user', content: 'purchase' }], tools: [],
        signal: new AbortController().signal, emit: event => events.push(event) }, {
        workCommand: () => ({ commandId, uncertain: true }), hostNote: () => unsafe,
        invokeRound: async () => ({ status: 'failed', state: 'unknown', diagnosis: unsafe }),
        authorize: async () => 'deny', describe: () => null, execute: async () => { throw new Error(); }, now: () => 1 });
      expect(events.at(-1)).toMatchObject({ kind: 'done', note: result.note });
      expect(result.note).toContain(commandId);
      expect(result.note).not.toMatch(advice);
      expect(hits.filter(key => /^(agent\.work\.|agent\.turn\.reason\.|agent\.(refusalAudit|policyTurn)\.)/u.test(key))).toEqual([]);
      for (const key of hits.filter(key => /^(agent\.(turn|context)\.|headless\.chat\.|headless\.agent\.toolItemStopped|error\.(HEADLESS_|RUNTIME_CHAT_|PROVIDER_SPEND_|OPENAI_CHAT_|RUN_PROPOSAL_)|brain\.sameTurn\.(declined|refused)Do)/u.test(key))) {
        const note = t(key as MessageKey, { request: 'go', summary: '...', reached: '90%' }, language);
        const shown = workReplayNote(note, true, language);
        expect(shown ?? '', key).not.toMatch(advice);
      }
      for (const token of ['rate-limit', 'limit-reached']) {
        const note = `HTTP 429 (${token}))`;
        const labels = terminalRenderLabels(language);
        expect(providerRejectionHint(note, labels)).toBeTruthy();
        expect(providerRejectionHint(workReplayNote(note, true, language), labels)).toBeNull();
      }
    }
  });

  it('reads legacy mixed diagnoses in either language without a second instruction or a synthetic command', () => {
    const id = 'propose-work-' + 'c'.repeat(40);
    for (const locale of ['en', 'tr'] as const) {
      const old = t('error.OPENAI_CHAT_UNREACHABLE', {}, locale);
      const note = old + ' ' + t('cli.do.command', { command: id }, locale) + '\n' + t('brain.sameTurn.refusedDo', { request: 'go' }, locale);
      const language = locale === 'en' ? 'tr' : 'en';
      const shown = workReplayNote(note, true, language);
      expect(shown).toContain(language === 'tr' ? 'ulaşılamadı' : 'could not be reached');
      expect(shown).toContain(id);
      expect(shown).not.toMatch(/\/do|again|yeniden gönder/iu);
      expect(workReplayNote(shown, true, language)).toBe(shown);
      expect(workReplayNote(old, true, language)).not.toContain('propose-work-');
      expect(workReplayNote(old, false, language)).toBe(old);
    }
  });

  // BeUser KER-15: a switched-off model's failed round names the way back (activate it or pick another in /model), no silent substitute.
  it.each(['en', 'tr'] as const)('a MODEL_NOT_ACTIVATED round says how to switch the model on or pick another (%s)', async locale => {
    const result = await runAgentTurn({ language: locale, messages: [{ role: 'user', content: 'hi' }], tools: [], signal: new AbortController().signal, emit: () => undefined }, {
      invokeRound: async () => ({ status: 'failed', state: 'MODEL_NOT_ACTIVATED' }), authorize: async () => 'allow', describe: () => null,
      execute: async () => ({ status: 'ok', text: '' }), now: () => 1 });
    expect(result.finish).toBe('error'); expect(result.note).toContain('deckent models activate'); expect(result.note).toContain('/model'); expect(result.note).toContain('MODEL_NOT_ACTIVATED');
  });

  for (const locale of ['en', 'tr'] as const) {
    it(`${locale}: an incomplete native invocation reports the round outcome without advice unsupported by its receipt`, async () => {
      const result = await runAgentTurn({ language: locale, messages: [{ role: 'user', content: 'hi' }], tools: [],
        signal: new AbortController().signal, emit: () => undefined }, {
        invokeRound: async () => ({ status: 'failed', state: 'unknown: interrupted' }), authorize: async () => 'allow',
        describe: () => null, execute: async () => ({ status: 'ok', text: '' }), now: () => 1,
      });
      expect(result.note).toBe(locale === 'en'
        ? 'The model round ended without an answer (unknown: interrupted). It was not retried automatically. No tool call ran.'
        : 'Model turu yanıt alınamadan sona erdi (sonuç belirsiz: yarıda kesildi). Tur otomatik olarak tekrar denenmedi. Hiçbir araç çağrısı çalıştırılmadı.');
    });
    it.each(['content-filter', 'context-window', 'network-error', 'resource-exhausted', 'aborted'] as const)(`${locale}: provider %s keeps usage and closes without a retry or tool effect`, async providerStop => {
      let sends = 0, executions = 0;
      const events: { kind: string; note?: string | null }[] = [];
      const result = await runAgentTurn({ language: locale, messages: [{ role: 'user', content: 'hi' }], tools: [], signal: new AbortController().signal,
        emit: event => events.push(event) }, {
        invokeRound: async () => { sends++; return { status: 'responded', content: '', reasoning: '', toolCalls: [], finish: 'vendor-stop', providerStop,
          usage: { promptTokens: 10, completionTokens: 2 } }; }, authorize: async () => 'allow', describe: () => null,
        execute: async () => { executions++; return { status: 'ok', text: '' }; }, now: () => 1,
      });
      expect(result.reason).toBe(providerStop === 'network-error' ? 'offline' : 'provider-error');
      expect(result.finish).toBe('error'); expect(sends).toBe(1); expect(executions).toBe(0);
      expect(events.filter(event => event.kind === 'usage')).toHaveLength(1); expect(events.filter(event => event.kind === 'message')).toHaveLength(0);
      expect(events.at(-1)).toMatchObject({ kind: 'done', note: result.note });
      expect(result.note).toContain(locale === 'tr' ? 'Sağlayıcı bu turu durdurdu' : 'The provider stopped this turn');
      expect(result.note).toContain(locale === 'tr' ? 'geçerli son ölçüm' : 'final measurement');
    });
    it.each([
      ['HTTP refusal', { status: 'failed', state: 'rejected: HTTP 400' }, 'error', 'Model turu yanıt alınamadan'],
      ['empty response', { status: 'responded', content: '', reasoning: '', toolCalls: [], finish: 'stop', usage: null }, 'error', 'Model yanıt vermedi'],
      ['output exhausted', { status: 'responded', content: '', reasoning: 'thought', toolCalls: [], finish: 'length', usage: null }, 'length', 'çıktı sınırına ulaştı'],
    ] as const)(`${locale}: %s reaches done.note in its locale without a retry`, async (_name, outcome, finish, expectedTr) => {
      let sends = 0, executions = 0;
      const events: { kind: string; note?: string | null }[] = [];
      const ports: AgentTurnPorts = { invokeRound: async () => { sends++; return outcome as AgentRoundOutcome; }, authorize: async () => 'allow',
        describe: () => null, execute: async () => { executions++; return { status: 'ok', text: '' }; }, now: () => 1 };
      const result = await runAgentTurn({ language: locale, messages: [{ role: 'user', content: 'hi' }], tools: [], signal: new AbortController().signal,
        emit: event => events.push(event) }, ports);
      expect(result.finish).toBe(finish); expect(sends).toBe(1); expect(executions).toBe(0);
      expect(events.at(-1)).toMatchObject({ kind: 'done', note: result.note });
      if (locale === 'tr') { expect(result.note).toContain(expectedTr); expect(result.note).toContain('Hiçbir araç çağrısı çalıştırılmadı'); expect(result.note).not.toMatch(/The model|no tool call|without an answer/); }
      else expect(result.note).toMatch(/The model/);
    });
    it(`${locale}: cancellation and truncated calls also use the catalog`, async () => {
      const controller = new AbortController(); controller.abort();
      const ports: AgentTurnPorts = { invokeRound: async () => { throw new Error('must not send'); }, authorize: async () => 'deny', describe: () => null,
        execute: async () => { throw new Error('must not execute'); }, now: () => 1 };
      const result = await runAgentTurn({ language: locale, messages: [], tools: [], signal: controller.signal, emit: () => undefined }, ports);
      expect(result.note).toContain(locale === 'tr' ? 'İptal edildi' : 'Cancelled');
      expect(agentTurnTruncatedCallsNote(2, 8192, locale)).toContain(locale === 'tr' ? 'çalıştırılmadı' : 'not run');
    });
    it(`${locale}: BeUser M-10 a service stop mid-answer is an error that says so, never the person's cancel`, async () => {
      const controller = new AbortController(), events: { kind: string; message?: { content: string } }[] = [];
      const ports: AgentTurnPorts = { invokeRound: async (_input, onDelta) => { onDelta({ kind: 'text', text: 'Once upon' }); controller.abort(); return { status: 'failed', state: 'cancelled' }; },
        authorize: async () => 'allow', describe: () => null, execute: async () => { throw new Error('must not execute'); }, now: () => 1, serviceStopping: () => true };
      const result = await runAgentTurn({ language: locale, messages: [{ role: 'user', content: 'story' }], tools: [], signal: controller.signal, emit: event => events.push(event as never) }, ports);
      expect(result.finish).toBe('error'); expect(result.note).toContain(locale === 'tr' ? 'deckent servisi bu tur sırasında durdu' : 'The runtime service stopped during this turn');
      expect(result.note).not.toMatch(/^(Cancelled|İptal edildi)/);
      expect(events.find(event => event.kind === 'message')?.message?.content).toContain(locale === 'tr' ? 'yanıtın ortasında durdu' : 'stopped mid-answer');
    });
  }
});

it('context footer formats the current model window with TR/EN digits and keeps the numeric percentage', () => {
  for (const [locale, expected] of [['tr', '1,05 M'], ['en', '1.05 M']] as const) {
    const labels = terminalRenderLabels(locale);
    const text = footerText({ kind: 'footer', elapsedMs: 1000, promptTokens: null, completionTokens: null, reasoningTokens: null, finish: 'stop',
      context: { promptTokens: 30_000, windowTokens: 1_050_000, quality: 'upper-bound' } }, labels, '·');
    expect(text).toContain(expected); expect(text).toContain(locale === 'tr' ? '~%3' : '~3%'); expect(text).not.toContain('1050000'); expect(cells(text)).toBeLessThan(80);
    expect(formatContextTokens(1_000_000, locale)).toBe('1 M'); expect(formatContextTokens(128_000, locale)).toBe('128 k');
  }
});
