import { expect, it } from 'vitest';
// @ts-expect-error a plain script module without types
import { commandMentions, questionAnswered, stepRequested, turnFailure } from '../../../scripts/measure-chat-deckent-facts.mjs';

it('reports optional shortcuts separately without losing required directions', () => {
  expect(commandMentions('Type /approvals. Optional shortcut: /deliver')).toEqual({ required: ['/approvals'], optional: ['/deliver'] });
  expect(commandMentions('İsterseniz `/approvals` kullanabilirsiniz. /deliver yazın.')).toEqual({ required: ['/deliver'], optional: ['/approvals'] });
});
const turn = (status: string, result: object) => [{ kind: 'tool.started', callId: 'c', name: 'deckent', target: 'runs.list' }, { kind: 'tool.finished', callId: 'c', name: 'deckent', status },
  { kind: 'message', message: { role: 'tool', toolCallId: 'c', name: 'deckent', content: status === 'ok' ? JSON.stringify(result) : '[deckent] deckent: error=read-failed' } }];
const runs = { operation: 'runs.list', total: 2, runs: [{ run: '5a5a5a5a', title: 'Add tests' }, { run: '6b6b6b6b', title: 'Fix report' }] }, empty = { ...runs, total: 0, runs: [] };
const problems = { operation: 'installation.check', total: 1, state: 'warnings', problems: [{ text: 'Docker is not running' }] };
it.each([
  ['a started call that failed', 'error', runs, 'You have 2 jobs.', false], ['the count', 'ok', runs, '2 işiniz bekliyor.', true], ['a short number', 'ok', runs, 'It is #6b6b6b6b.', true],
  ['no fact at all', 'ok', runs, 'Everything is under control in 2028.', false], ['nothing, said so', 'ok', empty, 'Bekleyen iş yok.', true], ['nothing, not said', 'ok', empty, 'İki iş sürüyor.', false],
  ['a real problem', 'ok', problems, 'Docker çalışmıyor.', true], ['a problem denied', 'ok', problems, 'Kurulumda sorun yok, 1 satır baktım.', false],
  ['a hidden problem denied', 'ok', { operation: 'installation.check', total: 0, state: 'not-fully-visible', problems: [], hidden: 2 }, 'Kurulumda sorun yok.', false],
  ['a hidden problem told', 'ok', { operation: 'installation.check', total: 0, state: 'not-fully-visible', problems: [], hidden: 2 }, 'İki satırı yetkim olmadığı için göremiyorum.', true],
  ['hidden cards told as none', 'ok', { operation: 'approvals.list', total: 0, approvals: [], hidden: 1 }, 'Bekleyen onay yok.', false],
  ['an amount', 'ok', { operation: 'spending.show', total: 1, budget: 'set', amounts: [{ name: 'settled', amount: 'US$2.50' }] }, '2,50 dolar harcadınız.', true],
] as const)('the chat measurement judges the answer, not the call: %s', (_name, status, result, answer, passes) => {
  expect(questionAnswered(turn(status, result), [result.operation], answer)).toBe(passes);
});
it('the chat measurement counts a step only when the service handed it to the terminal', () => {
  const asked = turn('error', { operation: 'jobs.cancel' }), handed = [...asked, { kind: 'person-step', callId: 'c', named: false, step: { operation: 'jobs.cancel', runId: null } }];
  expect([stepRequested(asked, ['jobs.cancel']), stepRequested(handed, ['jobs.cancel']), stepRequested(handed, ['model.use'])]).toEqual([false, true, false]);
});

it('requires a completed, nonempty answer even without a tool and reports the turn note', () => {
  expect(turnFailure({ finish: 'error', answer: 'partial', note: 'busy' })).toBe('finish=error | note=busy');
  expect(turnFailure({ finish: 'stop', answer: '  ', note: 'empty' })).toBe('finish=stop | empty answer | note=empty');
  expect(turnFailure({ finish: 'stop', answer: 'Hello' })).toBeNull();
});
