import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, expect, it } from 'vitest';
import { createMcpServer } from '#surfaces/core/mcp/index.js';
import { brainProposalCardLines } from '#surfaces/core/run-planning/index.js';
import { ErrorRegistry, t } from '#platform/index.js';
import { main } from '../../fixtures/cli-input.js';
import { pendingBrainFixture } from '../support/brain-proposal.js';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const command = { schemaVersion: 1, scopeId: 's', commandId: 'brain', intent: 'Plan purchase readback' };
it('explains a refused private read in both terminal languages', () => {
  // F-R1: the cause only; its one next step (`/do <request>` on its own line) follows it in the turn's note (same-turn-planning, read-refused rows).
  expect(t('brain.sameTurn.readRefused', {}, 'en')).toBe('The system could not verify access to the saved reply for this chat. No plan was sent for approval and no Run started.');
  expect(t('brain.sameTurn.readRefused', {}, 'tr')).toBe('Sistem bu sohbetin kayıtlı yanıtına erişimi doğrulayamadı. Plan onaya sunulmadı ve iş başlamadı.');
  for (const locale of ['en', 'tr'] as const) expect(t('brain.sameTurn.readRefused', {}, locale)).not.toContain('/do');
});
it('CLI do passes one intent contract and returns pending JSON or human TR/EN preview without an approve flag', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-brain-cli-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.deckent')); await writeFile(join(root, '.deckent/config.json'), '{}');
  const calls: unknown[] = [], output: string[] = [], result = pendingBrainFixture();
  const context = { root, env: { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') },
    stdout: { write(text: string) { output.push(text); } }, stderr: { write(text: string) { output.push(text); } }, async planRun(_root: string, input: unknown) { calls.push(input); return result; } };
  const args = ['do', '--request', command.intent, '--scope', 's', '--command-id', 'brain'];
  expect(await main([...args, '--json'], context)).toBe(0); expect(JSON.parse(output.pop()!)).toEqual(result); expect(calls.pop()).toEqual(command);
  expect(await main([...args, '--lang', 'tr'], context)).toBe(0); const tr = output.pop()!;
  expect(tr).toContain('Komut kimliği: brain'); expect(tr).toContain('Durable business evidence'); expect(tr).toContain('Onay'); expect(tr).toContain('toplam iş harcaması henüz sınırlanmıyor');
  expect(tr).toContain('Başkası onaylarsa bu komutu --command-id brain ile çalıştırın');
  expect(await main([...args, '--lang', 'en'], context)).toBe(0); const en = output.pop()!; expect(en).toContain('no total Run spending limit is enforced');
  expect(en).toContain('If you answer yes in a deckent terminal, the job starts by itself. If someone else approves it, run this same command with --command-id brain');
  const before = calls.length;
  for (const flag of ['--approve', '--yes']) { expect(await main([...args, flag, '--json'], context)).not.toBe(0); expect(output.pop()).toContain('CLI_USAGE'); }
  expect(calls).toHaveLength(before);
  expect(await main(['do', '--request', command.intent, '--lang', 'tr'], context)).toBe(2);
  expect(output.pop()).toContain('CLI_SCOPE_REQUIRED'); expect(calls).toHaveLength(before);
  expect(await main(['do', '--request', '--lang', 'tr'], context)).toBe(2);
  const missingValue = output.pop()!; expect(missingValue).toContain('geçersiz'); expect(missingValue).not.toContain('Usage:');
});
it('CLI do shows the generated command id on an unconfirmed admission without repeating the request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-brain-cli-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.deckent')); await writeFile(join(root, '.deckent/config.json'), '{}');
  const errors: string[] = [], calls: string[] = [];
  const exit = await main(['do', '--request', command.intent, '--scope', 's', '--lang', 'tr'], {
    root, env: { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') }, stderr: { write(text: string) { errors.push(text); } },
    async planRun(_root, input) { calls.push(input.commandId); throw ErrorRegistry.createError('ATTEMPT_STORE_OUTCOME_UNKNOWN'); },
  });
  expect(exit).not.toBe(0);
  expect(calls).toHaveLength(1);
  expect(errors.join('')).toContain('Komut kimliği: ' + calls[0]);
  expect(errors.join('')).toContain('kaydedilmiş olabilir');
  expect(errors.join('')).toContain('Aynı komutu');
  expect(errors.join('')).not.toContain('/do');
});
it('MCP plan_run shares the contract, rejects decision fields and has no approval mutator', async () => {
  const calls: unknown[] = [], result = pendingBrainFixture();
  const server = createMcpServer({ inspectRun: async () => ({}), inspectInventory: async () => ({}), planRun: async input => { calls.push(input); return result; } },
    { maxConcurrentCalls: 2, responseMaxBytes: 65536 }, 'tr');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair(); await server.connect(serverTransport);
  const client = new Client({ name: 'brain-test', version: '1' }); await client.connect(clientTransport);
  cleanup.push(async () => { await client.close(); await server.close(); });
  const tools = (await client.listTools()).tools;
  expect(tools.find(tool => tool.name === 'plan_run')!.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true });
  expect((await client.callTool({ name: 'plan_run', arguments: command })).structuredContent).toEqual(result); expect(calls.pop()).toEqual(command);
  expect(JSON.stringify(await client.callTool({ name: 'plan_run', arguments: { ...command, decision: 'allow' } }))).toContain('MCP_INPUT_INVALID');
  expect(JSON.stringify(await client.callTool({ name: 'decide_approval', arguments: { scopeId: 's', decision: 'allow' } }))).toContain('MCP_TOOL_UNKNOWN');
  expect(tools.map(tool => tool.name)).not.toContain('decide_approval'); expect(calls).toEqual([]);
});

it('D1 CLI do warns before planning, also in JSON, and never offers permission repair', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-do-permission-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.deckent')); await writeFile(join(root, '.deckent/config.json'), '{}');
  for (const command of ["chmod go-w -- '/project/.git'", '']) for (const locale of ['en', 'tr']) {
    const order: string[] = [], output: string[] = [], errors: string[] = [], result = pendingBrainFixture();
    const context = { root, env: { HOME: join(root, 'home') }, stdout: { write: (text: string) => output.push(text) }, stderr: { write: (text: string) => { order.push('warning'); errors.push(text); } },
      gitDeliveryPermission: async (_root: string, _options: unknown, confirm?: unknown) => { expect(confirm).toBeUndefined(); return { path: '/project/.git', command, before: '0775', after: '0755' }; },
      planRun: async () => { order.push('plan'); return result; } };
    expect(await main(['do', '--scope', 's', '--request', 'Write the file', '--json', '--lang', locale], context)).toBe(0);
    expect(order).toEqual(['warning', 'plan']); expect(errors.join('')).toContain(command || (locale === 'en' ? 'no command is offered' : 'komut sunulmuyor'));
    if (!command) expect(errors.join('')).not.toContain('chmod');
    expect(JSON.parse(output.join(''))).toEqual(result);
  }
  // Acceptance walk B (L6): no saved default model (one chosen for a session only): the refusal keeps its code and the step is named.
  for (const locale of ['en', 'tr'] as const) {
    const errors: string[] = [];
    const context = { root, env: { HOME: join(root, 'home') }, stdout: { write: () => true }, stderr: { write: (text: string) => { errors.push(text); return true; } },
      planRun: async () => { throw ErrorRegistry.createError('TERMINAL_CHAT_NOT_CONFIGURED'); } };
    expect(await main(['do', '--scope', 's', '--request', 'Write the file', '--lang', locale], context)).not.toBe(0);
    expect(errors.join('')).toContain('TERMINAL_CHAT_NOT_CONFIGURED'); expect(errors.join('')).toContain(t('tui.panel.model.sessionAndDefault', {}, locale));
  }
});

it('attributes a same-turn draft to its chat sign-in and keeps a separate Brain card distinct in both languages', () => {
  const pending = pendingBrainFixture(), digest = 'a'.repeat(64);
  const source = { kind: 'model' as const, receipt: { commandId: 'chat', invocationId: 'one', responseDigest: digest,
    reference: { providerId: 'team-subscription', providerVersion: 1, modelId: 'chat-model', modelVersion: 1 } },
    contribution: { schemaVersion: 2 as const, billingAxis: 'subscription' as const, activationRevision: 1, requestDigest: digest,
      bindingDigest: digest, template: { id: 'planning', version: 1, digest }, inputDigest: digest, contextDigest: digest, outputDigest: digest,
      inputSummary: 'Purchase', outputSummary: 'Readback', usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } } };
  const view = { ...pending, proposal: { ...pending.proposal, proposal: { ...pending.proposal.proposal, source } } };
  for (const locale of ['en', 'tr'] as const) {
    const card = brainProposalCardLines(view, locale, undefined, { invocationId: 'one', chosenBrain: 'chosen-model' }).join('\n');
    for (const word of ['chat-model', 'team-subscription', 'chosen-model', '/do', '15', 'Durable business evidence']) expect(card).toContain(word);
    expect(card).toContain(locale === 'tr'
      ? 'team-subscription sağlayıcısındaki chat-model, bu planı bu sohbetin abonelik girişiyle hazırladı.'
      : 'chat-model from team-subscription drafted this plan using the subscription sign-in for this chat.');
    expect(card).toContain(locale === 'tr' ? 'Planın amacınıza ulaşacağını doğrulamadı' : 'did not verify that the plan will achieve your goal');
    expect(card).toContain(locale === 'tr' ? 'aynı girişi paylaştığı için kullanılmadı' : 'was not used because it shares this sign-in');
    expect(brainProposalCardLines(view, locale, undefined, { invocationId: 'one', chosenBrain: null }).join('\n')).not.toContain('/do');
    expect(brainProposalCardLines(view, locale).join('\n')).not.toContain(locale === 'tr' ? 'tek abonelik çağrısında' : 'one subscription call');
    expect(brainProposalCardLines(view, locale, undefined, { invocationId: 'different-turn', chosenBrain: 'chosen-model' }))
      .toEqual(brainProposalCardLines(view, locale));
    const unknownUsage = { ...source, contribution: { ...source.contribution, usage: null } };
    const unknown = { ...pending, proposal: { ...pending.proposal, proposal: { ...pending.proposal.proposal, source: unknownUsage } } };
    expect(brainProposalCardLines(unknown, locale, undefined, { invocationId: 'one', chosenBrain: null }).join('\n'))
      .toContain(locale === 'tr' ? 'Toplam token sayısı bildirilmedi' : 'token total is unavailable');
    expect(ErrorRegistry.createError('BRAIN_SAME_TURN_REFUSED', { locale }).message).toContain('/do');
    expect(ErrorRegistry.createError('RUN_PROPOSAL_OUTCOME_UNKNOWN', { locale }).message)
      .toContain(locale === 'tr' ? 'Aynı komutu' : 'same command');
  }
});

it('masks the supplied command id on both successful and uncertain do output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-brain-cli-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.deckent')); await writeFile(join(root, '.deckent/config.json'), '{}');
  const id = 'sk-' + 'q'.repeat(48);
  for (const mode of ['fail', 'human', 'json']) {
    const output: string[] = [], sink = { write: (text: string) => output.push(text) };
    await main(['do', '--request', command.intent, '--scope', 's', '--command-id', id, ...(mode === 'json' ? ['--json'] : [])], {
      root, env: { HOME: join(root, 'home') }, stdout: sink, stderr: sink, async planRun(_root, input) {
        expect(input.commandId).toBe(id);
        if (mode === 'fail') throw ErrorRegistry.createError('ATTEMPT_STORE_OUTCOME_UNKNOWN');
        const value = pendingBrainFixture();
        return { ...value, proposal: { ...value.proposal, proposal: { ...value.proposal.proposal, commandId: id } } };
      },
    });
    if (mode === 'json') expect(JSON.parse(output.join('')).proposal.proposal.commandId).toBe('[REDACTED]');
    else { expect(output.join('')).toContain('Use the original command id'); expect(output.join('')).not.toMatch(/--command-id \S*REDACTED/u); }
    expect(output.join('')).not.toContain(id);
    expect(output.join('')).toContain('[REDACTED]');
  }
});
