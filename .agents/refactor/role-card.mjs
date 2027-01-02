#!/usr/bin/env node
// Role card (owner 2027-01-02): what each finished job cost per role, and which defects surfaced later.
// Host tooling only: never product state, never a gate, a PASS or a model selection rule. Model and tool are recorded
// as data about the job that was done.
//
//   node role-card.mjs add  --job ID --role ROLE --model MODEL --tool TOOL --rounds N --serious N --result RESULT --evidence PATH
//   node role-card.mjs late --card C1 --defect ID --evidence PATH    a defect found later in a finished job
//   node role-card.mjs report [--cards]                              counts per role, model and tool; --cards lists every card
//
// Append-only JSONL at .deckent/host/role-card/cards.jsonl of the checkout that holds this file, like the process board:
// run it from the main checkout. Every field is an identifier, a count or a path; free text is refused.
// Skill usage is measured by skill-usage.mjs, not here.
import { appendFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
// The product's own secret check, read from source: the package index needs a build, and this tool runs in checkouts without one.
// eslint-disable-next-line no-restricted-imports
import { hasSecret, REDACTION_GATE_PATTERNS } from '../../src/platform/core/redaction/internal/redact.ts';
import { locked, safeRead } from './board.mjs';
import { privateDirectory } from './jev-journal.mjs';

export const ROLES = ['planner', 'author', 'reviewer', 'walker', 'designer'];
export const RESULTS = ['done', 'returned', 'stopped'];
export const MAX = 4 * 1024 * 1024;
const fail = (code, detail) => Object.assign(new Error(code), { code, detail });
const GATES = REDACTION_GATE_PATTERNS.map(row => new RegExp(row.source, row.flags));
const secret = value => hasSecret(value) || GATES.some(gate => gate.test(value));
const matches = pattern => value => typeof value === 'string' && pattern.test(value) && !secret(value);
const ID = matches(/^[A-Za-z0-9][A-Za-z0-9._#-]{0,63}$/u), NAME = matches(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/u), PATH = matches(/^[A-Za-z0-9~._/-]{1,240}$/u);
const TIME = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const COUNT = value => Number.isInteger(value) && value >= 0 && value <= 999;
const ROLE = value => ROLES.includes(value);
const SCHEMA = {
  card: { id: ID, at: TIME, job: ID, role: ROLE, model: NAME, tool: NAME, rounds: COUNT, serious: COUNT, result: value => RESULTS.includes(value), evidence: PATH },
  late: { at: TIME, card: ID, job: ID, role: ROLE, defect: ID, evidence: PATH },
};

const empty = () => ({ cards: new Map(), late: new Map(), jobs: new Set() });
/** The one gate for every row, read or about to be written: shape first, then its place among the rows before it. */
function accept(state, row) {
  const schema = row && Object.hasOwn(SCHEMA, row.kind) ? SCHEMA[row.kind] : null;
  if (!schema) throw fail('ROLE_CARD_FIELD', 'kind');
  for (const [name, valid] of Object.entries(schema)) if (!valid(row[name])) throw fail('ROLE_CARD_FIELD', name);
  if (Object.keys(row).length !== Object.keys(schema).length + 1) throw fail('ROLE_CARD_FIELD', 'unknown field');
  if (row.kind === 'card') {
    const key = `${row.job} ${row.role}`;
    if (row.id !== `C${state.cards.size + 1}`) throw fail('ROLE_CARD_FIELD', 'id');
    if (state.jobs.has(key)) throw fail('ROLE_CARD_DUPLICATE', key);
    state.jobs.add(key); state.cards.set(row.id, row);
    return;
  }
  const card = state.cards.get(row.card);
  if (!card) throw fail('ROLE_CARD_UNKNOWN', 'card');
  if (card.result !== 'done') throw fail('ROLE_CARD_NOT_DONE', card.id);
  if (card.job !== row.job || card.role !== row.role) throw fail('ROLE_CARD_FIELD', 'card');
  if (state.late.has(row.defect)) throw fail('ROLE_CARD_DEFECT_COUNTED', `${row.defect} → ${state.late.get(row.defect).card}`);
  state.late.set(row.defect, row);
}

/** A torn, foreign or inconsistent line stops the tool instead of being skipped, so counts are never silently wrong. */
export function readCards(file) {
  const state = empty();
  let text;
  try { text = safeRead(file, MAX); } catch (error) { if (error.code === 'ENOENT') return { ...state, bytes: 0 }; throw error; }
  const lines = text.split('\n');
  if (text && lines.pop() !== '') throw fail('ROLE_CARD_CORRUPT', 'last line has no line end');
  if (text) for (const [index, line] of lines.entries()) {
    try { accept(state, JSON.parse(line)); } catch (error) { throw fail('ROLE_CARD_CORRUPT', `line ${index + 1}: ${error.code ?? 'not JSON'}`); }
  }
  return { ...state, bytes: Buffer.byteLength(text) };
}
async function append(file, build) {
  await privateDirectory(dirname(file));
  return locked(file, () => {
    const state = readCards(file);
    const row = build(state);
    accept(state, row);
    const line = `${JSON.stringify(row)}\n`;
    if (state.bytes + Buffer.byteLength(line) > MAX) throw fail('ROLE_CARD_FULL', `${MAX} bytes`);
    appendFileSync(file, line, { mode: 0o600 });
    return row;
  });
}
const number = value => /^\d{1,3}$/u.test(value ?? '') ? Number(value) : null;

export const addCard = (file, input, now = new Date()) => append(file, state => ({ kind: 'card', id: `C${state.cards.size + 1}`, at: now.toISOString(),
  job: input.job, role: input.role, model: input.model, tool: input.tool, rounds: number(input.rounds), serious: number(input.serious), result: input.result, evidence: input.evidence }));
/** Binds a later defect to one finished card; the card itself never changes and a defect id counts once. */
export const addLate = (file, input, now = new Date()) => append(file, state => {
  const card = state.cards.get(input.card);
  if (!card) throw fail('ROLE_CARD_UNKNOWN', 'card');
  return { kind: 'late', at: now.toISOString(), card: card.id, job: card.job, role: card.role, defect: input.defect, evidence: input.evidence };
});

/** Plain counts per role, model and tool. Rounds and findings come from done jobs only. No rate, rank or winner. */
export function summarise({ cards, late }) {
  const groups = new Map();
  for (const card of cards.values()) {
    const key = JSON.stringify([card.role, card.model, card.tool]);
    const group = groups.get(key) ?? { role: card.role, model: card.model, tool: card.tool, done: 0, rounds: 0, serious: 0, late: 0, returned: 0, stopped: 0 };
    group[card.result]++;
    if (card.result === 'done') { group.rounds += card.rounds; group.serious += card.serious; }
    group.late += [...late.values()].filter(row => row.card === card.id).length;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.model.localeCompare(b.model) || a.tool.localeCompare(b.tool));
}
const ROLE_TR = { planner: 'planlayıcı', author: 'yazar', reviewer: 'inceleyici', walker: 'yürüyüşçü', designer: 'tasarımcı' };
const RESULT_TR = { done: 'bitti', returned: 'iade', stopped: 'durdu' };
function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map(row => String(row[column]).length)));
  return rows.map(row => row.map((cell, column) => String(cell).padEnd(widths[column])).join('  ').trimEnd()).join('\n');
}
export function renderReport(state, cards = false) {
  if (!state.cards.size) return 'Karne boş: kayıtlı iş yok.\n';
  if (cards) return `${table([['kart', 'iş', 'görev', 'model', 'araç', 'sonuç', 'tur', 'ciddi bulgu', 'kanıt', 'geç hata'],
    ...[...state.cards.values()].map(c => [c.id, c.job, ROLE_TR[c.role], c.model, c.tool, RESULT_TR[c.result], c.rounds, c.serious, c.evidence,
      [...state.late.values()].filter(row => row.card === c.id).map(row => `${row.defect} (${row.evidence})`).join(', ') || '-'])])}\n`;
  return `${table([['görev', 'model', 'araç', 'biten iş', 'tur', 'ciddi bulgu', 'geç hata', 'iade', 'durdu'],
    ...summarise(state).map(g => [ROLE_TR[g.role], g.model, g.tool, g.done, g.rounds, g.serious, g.late, g.returned, g.stopped])])}
Tur, ciddi bulgu ve geç hata yalnız biten işlerden sayılır. İş sayısı az olan satırdan görev ya da model üstünlüğü çıkarılmaz; "ciddi bulgu" her görevde başka şeyi sayar.
Kartlar ve kanıt: report --cards. Beceri kullanımı: node .agents/refactor/skill-usage.mjs report\n`;
}

const TEXT = names => Object.fromEntries(names.map(name => [name, { type: 'string' }]));
const FLAGS = { add: TEXT(['job', 'role', 'model', 'tool', 'rounds', 'serious', 'result', 'evidence']), late: TEXT(['card', 'defect', 'evidence']), report: { cards: { type: 'boolean' } } };
export async function main(args, file) {
  const [command, ...rest] = args;
  if (!Object.hasOwn(FLAGS, command ?? '')) throw fail('ROLE_CARD_USAGE', 'add | late | report');
  let values;
  try { ({ values } = parseArgs({ args: rest, options: FLAGS[command] })); }
  catch { throw fail('ROLE_CARD_USAGE', `${command} ${Object.keys(FLAGS[command]).map(name => `--${name}`).join(' ')}`); }
  if (command === 'report') return renderReport(readCards(file), values.cards);
  if (command === 'add') { const row = await addCard(file, values); return `${row.id}: ${row.job} → ${ROLE_TR[row.role]}\n`; }
  const row = await addLate(file, values);
  return `${row.defect}: geç hata ${row.card} satırına, ${ROLE_TR[row.role]} görevine yazıldı\n`;
}
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), join(dirname(fileURLToPath(import.meta.url)), '../../.deckent/host/role-card/cards.jsonl')).then(text => process.stdout.write(text))
    .catch(error => { process.stderr.write(`${JSON.stringify({ error: error.code ?? error.message, detail: error.detail ?? null })}\n`); process.exitCode = 1; });
}
