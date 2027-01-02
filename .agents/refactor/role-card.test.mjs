import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX, main, readCards, summarise } from './role-card.mjs';

// The private journal directory has no Windows implementation (see jev-journal.mjs), so the tool is not run there.
const test = (name, fn) => nodeTest(name, { skip: process.platform === 'win32' && 'JEV_JOURNAL_UNSUPPORTED' }, fn);
const fresh = () => join(mkdtempSync(join(tmpdir(), 'role-card-')), 'role-card', 'cards.jsonl');
const add = (file, over = {}) => main(['add', ...Object.entries({ job: 'JOB-1', role: 'author', model: 'model-a', tool: 'tool-a', rounds: '2', serious: '1',
  result: 'done', evidence: 'proof/JOB-1/review.md', ...over }).flatMap(([key, value]) => [`--${key}`, value])], file);
const late = (file, card, defect) => main(['late', '--card', card, '--defect', defect, '--evidence', 'proof/late.md'], file);
const code = expected => error => error.code === expected;

test('a late defect is charged to the card role once and never rewrites the card', async () => {
  const file = fresh();
  assert.equal(await add(file), 'C1: JOB-1 → yazar\n');
  await add(file, { role: 'reviewer', model: 'model-b', serious: '0' });
  const before = readFileSync(file, 'utf8');
  assert.match(await late(file, 'C2', 'BUG-7'), /C2 satırına, inceleyici görevine/u);
  assert.ok(readFileSync(file, 'utf8').startsWith(before), 'existing rows stay byte for byte');
  await assert.rejects(late(file, 'C1', 'BUG-7'), code('ROLE_CARD_DEFECT_COUNTED'));
  await assert.rejects(late(file, 'C9', 'BUG-8'), code('ROLE_CARD_UNKNOWN'));
  await add(file, { job: 'JOB-2', result: 'stopped' });
  await assert.rejects(late(file, 'C3', 'BUG-8'), code('ROLE_CARD_NOT_DONE'));
  assert.deepEqual(summarise(readCards(file)), [
    { role: 'author', model: 'model-a', tool: 'tool-a', done: 1, rounds: 2, serious: 1, late: 0, returned: 0, stopped: 1 },
    { role: 'reviewer', model: 'model-b', tool: 'tool-a', done: 1, rounds: 2, serious: 0, late: 1, returned: 0, stopped: 0 },
  ], 'a stopped job adds no rounds or findings');
  assert.match(await main(['report'], file), /üstünlüğü çıkarılmaz/u);
  assert.match(await main(['report', '--cards'], file), /C2 +JOB-1 +inceleyici .*proof\/JOB-1\/review\.md +BUG-7 \(proof\/late\.md\)/u);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('free text, unknown values, a repeated job and role, and secrets of any known family are refused', async () => {
  const file = fresh(), filler = 'aB3'.repeat(16);
  for (const over of [{ job: 'a long sentence' }, { role: 'owner' }, { rounds: '1.5' }, { result: 'great' }, { evidence: 'proof/x y' },
    { model: `sk-ant-${filler}` }, { tool: `npm_${filler.slice(0, 36)}` }, { model: `AIza${filler.slice(0, 35)}` }, { evidence: `proof/ghp_${filler.slice(0, 36)}` },
    { model: `glpat-${filler.slice(0, 20)}` }, { evidence: `proof/sk_live_${filler.slice(0, 24)}` }, { tool: `ASIA${'A1B2'.repeat(4)}` },
  ]) await assert.rejects(add(file, over), code('ROLE_CARD_FIELD'), JSON.stringify(over));
  await assert.rejects(main(['add', '--note', 'x'], file), code('ROLE_CARD_USAGE'));
  assert.equal(readCards(file).cards.size, 0);
  await add(file);
  await assert.rejects(add(file, { evidence: 'proof/JOB-1/second.md' }), code('ROLE_CARD_DUPLICATE'));
});

test('a file the writer could not have produced stops both reading and writing', async () => {
  const file = fresh();
  await add(file);
  const good = readFileSync(file, 'utf8');
  const second = JSON.stringify({ ...JSON.parse(good), id: 'C2', job: 'JOB-2' });
  const orphan = JSON.stringify({ kind: 'late', at: '2027-01-02T00:00:00.000Z', card: 'C9', job: 'JOB-9', role: 'author', defect: 'BUG-1', evidence: 'proof/x.md' });
  for (const [name, text] of Object.entries({ 'missing line end': good.trimEnd(), 'blank line': `${good}\n`, 'empty object': `${good}{}\n`, 'not JSON': `${good}torn\n`,
    'repeated id': good + good, 'secret in a stored row': good.replace('"model-a"', `"glpat-${'aB3'.repeat(8)}"`), 'skipped id': `${good}${second.replace('"C2"', '"C3"')}\n`, 'late defect without its card': `${good}${orphan}\n` })) {
    writeFileSync(file, text);
    await assert.rejects(add(file, { job: 'JOB-3' }), code('ROLE_CARD_CORRUPT'), name);
    await assert.rejects(main(['report'], file), code('ROLE_CARD_CORRUPT'), name);
    assert.equal(readFileSync(file, 'utf8'), text, `${name}: nothing was appended`);
  }
});

test('a card that would pass the size limit is refused before it is written', async () => {
  const file = fresh();
  await add(file);
  const first = JSON.parse(readFileSync(file, 'utf8'));
  let text = '', next = '';
  for (let n = 1; text.length + next.length <= MAX; n++) { text += next; next = `${JSON.stringify({ ...first, id: `C${n}`, job: `JOB-${n}` })}\n`; }
  writeFileSync(file, text);
  await assert.rejects(add(file, { job: 'JOB-LAST' }), code('ROLE_CARD_FULL'));
  assert.equal(readFileSync(file, 'utf8'), text);
});
