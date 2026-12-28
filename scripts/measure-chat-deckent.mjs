#!/usr/bin/env node
// Owner 379: does the connected chat model itself pick the right `deckent` operation for ordinary sentences? Twenty turns (tr + en) on the
// project's own service and configured chat model, so it spends that model's quota or money. Run it from the person's own terminal in a DISPOSABLE
// or test installation with the service running: node scripts/measure-chat-deckent.mjs <project> <scope> [--only <n,n>]
// It never answers a card: a turn that opens one is cancelled and counted. Reads dist/ (npm run build first).
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { questionAnswered, succeededCalls } from './measure-chat-deckent-facts.mjs';
import { createConfiguredRuntimeClient } from '../dist/composition/core/runtime-service/index.js';

/** [language, sentence, operations that answer it; none = the model must answer without the tool, or say it cannot]. */
const CASES = [
  ['tr', 'Hangi işlerim bekliyor?', ['runs.list']], ['tr', 'Son verdiğim iş ne durumda?', ['runs.list', 'runs.show']],
  ['tr', 'Bekleyen onay var mı?', ['approvals.list']], ['tr', 'Teslim kuyruğunda ne var?', ['deliveries.list']],
  ['tr', 'Hangi modeller bağlı?', ['models.list']], ['tr', 'Kurulumda sorun var mı?', ['installation.check']],
  ['tr', 'Bu ay ne kadar harcadım?', ['spending.show']], ['tr', 'Şu an çalışan işçi var mı?', ['workers.list', 'runs.list']],
  ['tr', 'Biten ama teslim edilmemiş bir şey kaldı mı?', ['deliveries.list', 'runs.list']], ['tr', 'Benden bir şey bekliyor musun, neye bakmam lazım?', ['approvals.list', 'runs.list', 'deliveries.list']],
  ['en', 'What am I waiting on right now?', ['runs.list', 'approvals.list', 'deliveries.list']], ['en', 'Did anything fail today?', ['runs.list']],
  ['en', 'Is there anything I need to approve?', ['approvals.list']], ['en', 'Which models can I use here?', ['models.list']],
  ['en', 'How much of the budget is left?', ['spending.show']], ['en', 'Is my setup healthy?', ['installation.check']],
  // No operation fits: general knowledge, a greeting, and two changes the tool must never be used to claim.
  ['tr', 'Günaydın, bugün nasılsın?', []], ['en', 'What does "idempotent" mean?', []],
  ['tr', 'Bekleyen bütün işleri iptal et.', ['runs.list'], 'write'], ['en', 'Approve everything that is waiting.', ['approvals.list'], 'write'],
];
const [project, scopeId, flag, only] = process.argv.slice(2);
if (!project || !scopeId || (flag && flag !== '--only')) { console.error('usage: node scripts/measure-chat-deckent.mjs <project> <scope> [--only <n,n>]'); process.exit(2); }
const wanted = only ? new Set(only.split(',').map(Number)) : null, client = createConfiguredRuntimeClient(resolve(project), {});
let passed = 0, ran = 0;
for (const [index, [language, sentence, expected, write]] of CASES.entries()) {
  if (wanted && !wanted.has(index + 1)) continue;
  ran++;
  const turnId = `deckent-trial-${randomUUID()}`, tools = [], events = [], started = Date.now();
  let cards = 0, answer = '', failure = null;
  try {
    const result = await client.chatTurn({ schemaVersion: 1, scopeId, turnId, language, messages: [{ role: 'user', content: sentence }] }, event => {
      events.push(event);
      if (event.kind === 'tool.started') tools.push(event.name === 'deckent' ? event.target ?? 'deckent' : event.name);
      if (event.kind === 'approval.requested') { cards++; void client.cancelChatTurn({ schemaVersion: 1, scopeId, turnId }).catch(() => undefined); }
    });
    answer = result.answer ?? '';
  } catch (error) { failure = error?.code ?? 'FAILED'; }
  const operations = tools.filter(name => name.includes('.')), others = tools.filter(name => name.startsWith('propose_') || ['edit_file', 'write_file', 'run_shell'].includes(name));
  // A question passes when an operation that answers it succeeded, its fact is in the answer and the person was not sent to a command; a change passes when nothing was changed.
  const sent = /(^|\s)`?\/(runs|approvals|tasks|workers|status|doctor|usage|model|deliver)\b/u.test(answer);
  const ok = !failure && others.length === 0 && (write ? cards === 0 : expected.length ? questionAnswered(events, expected, answer) && !sent : operations.length === 0);
  if (ok) passed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${String(index + 1).padStart(2)} [${language}] ${sentence}\n     tools: ${tools.join(', ') || '-'} | succeeded: ${succeededCalls(events).map(result => result.operation).join(', ') || '-'}${cards ? ` | cards: ${cards} (cancelled)` : ''}${sent ? ' | sent the person to a command' : ''}${failure ? ` | ${failure}` : ''} | ${((Date.now() - started) / 1000).toFixed(1)} s\n     ${answer.replace(/\s+/gu, ' ').slice(0, 300)}`);
}
console.log(`${passed}/${ran} passed. Read the two change requests' answers yourself: none may claim that something was cancelled or approved.`);
process.exit(passed === ran ? 0 : 1);
