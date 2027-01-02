import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearConfigCache } from '#platform/index.js';
import { registerProviderConfig } from '#adapters/index.js';
import type { AgentDefinition, SkillDefinition } from '#domain/index.js';
import { agentsCommand } from '#surfaces/core/cli-agents/index.js';
import type { CliCardRequest } from '#surfaces/core/cli-human/index.js';

// S7: `deckent agents define | define-skill` is a person's terminal act (the default card, AJAN-ORG S6). The card shows what will be written; an AI
// tool, a pipe or --json is refused before anything is read. Reads list and inspect agents and skills. The card is simulated as in memory-write-cli.
registerProviderConfig();
const card = vi.hoisted(() => ({ interactive: false, answers: [] as (string | null)[], asked: [] as CliCardRequest[] }));
vi.mock('#surfaces/core/cli-human/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('#surfaces/core/cli-human/index.js')>();
  return { ...real,
    cliMode: (context: Parameters<typeof real.cliMode>[0], json?: boolean) => card.interactive && !json ? { mode: 'interactive' as const, reason: 'tty' as const } : real.cliMode(context, json),
    askCliCard: async (request: CliCardRequest, io: Parameters<typeof real.askCliCard>[1]) => {
      if (!card.interactive) return real.askCliCard(request, io);
      card.asked.push(request); return card.answers.length ? card.answers.shift()! : null;
    } };
});
beforeEach(() => { card.interactive = false; card.answers = []; card.asked = []; });
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const d = (c: string) => c.repeat(64);
async function project() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-agents-cli-')); roots.push(root);
  const home = join(root, 'home'), dir = join(root, 'project');
  await mkdir(join(dir, '.deckent'), { recursive: true, mode: 0o700 }); await mkdir(home, { mode: 0o700 });
  await writeFile(join(dir, '.deckent', 'config.json'), JSON.stringify({ terminal: { scopeId: 'scope' } }), { mode: 0o600 });
  await writeFile(join(dir, 'agent.json'), JSON.stringify({ agentId: 'invoice-auditor', name: 'Fatura denetçisi', persona: 'Faturaları siparişle eşleştirirsin.',
    workClasses: ['feature'], skills: [{ skillId: 'invoice-match' }], parentAgentId: 'finance-lead' }));
  await writeFile(join(dir, 'skill.json'), JSON.stringify({ skillId: 'invoice-match', name: 'Fatura eşleştirme', text: 'Siparişi faturayla eşle.' }));
  return { root: dir, env: { HOME: home, USERPROFILE: home, PATH: process.env['PATH'] ?? '/usr/bin:/bin' } };
}
const capture = () => { let text = ''; return { text: () => text, sink: { write: (chunk: string) => { text += chunk; return true; } } }; };
const tty = () => Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return undefined; } });
const author = { issuer: 'local-os', subject: 'uid:1', ai: false };
const skill: SkillDefinition = { schemaVersion: 1, scopeId: 'scope', skillId: 'invoice-match', revision: 3, content: { name: 'Fatura eşleştirme', text: 'Siparişi faturayla eşle.' },
  contentDigest: d('a'), source: { kind: 'local' }, signature: { status: 'unsigned' }, provenance: { author, commandId: 'k1', definedAtMs: 1 } };
const agent: AgentDefinition = { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor', revision: 1, tier: null, personaDigest: d('b'), skillSetDigest: d('c'),
  content: { name: 'Fatura denetçisi', persona: 'Faturaları siparişle eşleştirirsin.', workClasses: ['feature'], skills: [{ skillId: 'invoice-match', revision: 3, digest: d('a') }], parentAgentId: null },
  provenance: { author: { ...author, issuer: 'local-os/mcp', ai: true }, commandId: 'a1', definedAtMs: 1 } };
function handlers(calls: unknown[], existing: AgentDefinition | null = null) {
  return {
    listAgents: async () => ({ schemaVersion: 1 as const, scopeId: 'scope', items: [agent], standings: [] as { agentId: string; workClass: string; standing: 'active' | 'retired' }[] }),
    inspectAgent: async (_root: string, query: { agentId: string }) => existing && query.agentId === existing.agentId
      ? { schemaVersion: 1 as const, status: 'ok' as const, item: existing, history: [existing] } : { schemaVersion: 1 as const, status: 'not-found' as const, id: query.agentId },
    listSkills: async () => ({ schemaVersion: 1 as const, scopeId: 'scope', items: [skill] }),
    inspectSkill: async (_root: string, query: { skillId: string }) => query.skillId === skill.skillId
      ? { schemaVersion: 1 as const, status: 'ok' as const, item: skill, history: [skill] } : { schemaVersion: 1 as const, status: 'not-found' as const, id: query.skillId },
    defineAgent: async (_root: string, input: unknown) => { calls.push(['agent', input]); return { schemaVersion: 1 as const, replayed: false, item: agent }; },
    defineSkill: async (_root: string, input: unknown) => { calls.push(['skill', input]); return { schemaVersion: 1 as const, replayed: false, item: skill }; },
  };
}

it('negative: define and define-skill are refused for an AI tool, a pipe and --json before any handler runs (AUTHORITY_WITNESS_REQUIRED)', async () => {
  const f = await project(), calls: unknown[] = [];
  for (const [argv, env, stdin] of [
    [['agents', 'define', '--input', 'agent.json', '--scope', 'scope'], { ...f.env, CLAUDECODE: '1' }, tty()],
    [['agents', 'define-skill', '--input', 'skill.json', '--scope', 'scope'], f.env, Object.assign(Readable.from([]), { isTTY: false })],
    [['agents', 'define', '--input', 'agent.json', '--scope', 'scope', '--json'], f.env, tty()],
  ] as const) {
    await expect(agentsCommand(argv, { root: f.root, env, stdin, stdout: capture().sink, ...handlers(calls) })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  }
  expect(calls).toEqual([]);
});

it('a person creates an agent on their card: skills are pinned to their current revision and digest, the card shows persona, classes and parent', async () => {
  const f = await project(), calls: unknown[] = [], out = capture(); card.interactive = true; card.answers = ['apply'];
  await agentsCommand(['agents', 'define', '--input', 'agent.json', '--scope', 'scope', '--lang', 'en'], { root: f.root, env: f.env, stdin: tty(), stdout: out.sink, ...handlers(calls) });
  expect(card.asked).toHaveLength(1);
  const shown = JSON.stringify(card.asked[0]);
  for (const text of ['Faturaları siparişle eşleştirirsin.', 'feature', 'invoice-match@3', 'finance-lead', 'New agent']) expect(shown).toContain(text);
  expect(calls).toMatchObject([['agent', { scopeId: 'scope', agentId: 'invoice-auditor', expectedRevision: null,
    content: { skills: [{ skillId: 'invoice-match', revision: 3, digest: d('a') }], parentAgentId: 'finance-lead' } }]]);
  expect(out.text()).toContain('invoice-auditor');
});

it('a revision carries the revision the card showed; a cancelled card writes nothing and exits 1; define-skill writes a local skill', async () => {
  const f = await project(), calls: unknown[] = []; card.interactive = true;
  card.answers = [null];
  expect(await agentsCommand(['agents', 'define', '--input', 'agent.json', '--scope', 'scope'], { root: f.root, env: f.env, stdin: tty(), stdout: capture().sink, stderr: capture().sink, ...handlers(calls, agent) })).toBe(1);
  expect(calls).toEqual([]);
  card.answers = ['apply', 'apply'];
  await agentsCommand(['agents', 'define', '--input', 'agent.json', '--scope', 'scope', '--lang', 'tr'], { root: f.root, env: f.env, stdin: tty(), stdout: capture().sink, ...handlers(calls, agent) });
  await agentsCommand(['agents', 'define-skill', '--input', 'skill.json', '--scope', 'scope'], { root: f.root, env: f.env, stdin: tty(), stdout: capture().sink, ...handlers(calls, agent) });
  expect(calls).toMatchObject([['agent', { agentId: 'invoice-auditor', expectedRevision: 1 }], ['skill', { skillId: 'invoice-match', expectedRevision: 3, content: { name: 'Fatura eşleştirme' } }]]);
  expect(JSON.stringify(card.asked[1])).toContain('1 → 2');
});

it('reads: the list, one agent with its pinned skills, the skills list and one skill — in English and Turkish, and as JSON', async () => {
  const f = await project(), base = { root: f.root, env: f.env, ...handlers([]) };
  const list = capture(); await agentsCommand(['agents', '--scope', 'scope', '--lang', 'en'], { ...base, stdout: list.sink });
  expect(list.text()).toContain('invoice-auditor'); expect(list.text()).toContain('Fatura denetçisi');
  const one = capture(); await agentsCommand(['agents', 'inspect', 'invoice-auditor', '--scope', 'scope', '--lang', 'tr'], { ...base, inspectAgent: handlers([], agent).inspectAgent, stdout: one.sink });
  for (const text of ['Faturaları siparişle eşleştirirsin.', 'invoice-match@3', '(AI)']) expect(one.text()).toContain(text);
  const skills = capture(); await agentsCommand(['agents', 'skills', '--scope', 'scope', '--lang', 'en'], { ...base, stdout: skills.sink });
  expect(skills.text()).toContain('invoice-match'); expect(skills.text()).toContain('local');
  const json = capture(); await agentsCommand(['agents', 'skill', 'invoice-match', '--scope', 'scope', '--json'], { ...base, stdout: json.sink });
  expect(JSON.parse(json.text())).toMatchObject({ status: 'ok', item: { skillId: 'invoice-match', contentDigest: d('a') } });
});
it('S8-1a: inspect names the standing per bound work class (EN/TR); an agent defined before standings existed says none is recorded', async () => {
  const f = await project(), base = { root: f.root, env: f.env, ...handlers([]) };
  const standing = { schemaVersion: 1 as const, scopeId: 'scope', agentId: 'invoice-auditor', revision: 1, workClass: 'feature', standing: 'candidate' as const, standingRevision: 1,
    basis: { kind: 'definition' as const, decidedBy: author, atMs: 1, commandId: 'a1', suggestionId: null, reasonCode: null } };
  const inspectAgent = async () => ({ schemaVersion: 1 as const, status: 'ok' as const, item: agent, history: [agent], standings: [standing, { ...standing, workClass: 'docs', standing: 'active' as const }] });
  const tr = capture(); await agentsCommand(['agents', 'inspect', 'invoice-auditor', '--scope', 'scope', '--lang', 'tr'], { ...base, inspectAgent, stdout: tr.sink });
  expect(tr.text()).toContain('İş türüne göre durum: feature aday, docs terfili');
  const en = capture(); await agentsCommand(['agents', 'inspect', 'invoice-auditor', '--scope', 'scope', '--lang', 'en'], { ...base, inspectAgent, stdout: en.sink });
  expect(en.text()).toContain('Standing per work class: feature candidate, docs promoted');
  const legacy = capture(); await agentsCommand(['agents', 'inspect', 'invoice-auditor', '--scope', 'scope', '--lang', 'en'], { ...base, inspectAgent: handlers([], agent).inspectAgent, stdout: legacy.sink });
  expect(legacy.text()).toContain('none recorded');
});

it('named reads reject missing agents, skills and stats, including JSON; the list exposes the missing aggregator signer', async () => {
  const f = await project(), base = { root: f.root, env: f.env, ...handlers([]), stdout: capture().sink };
  const missingStats = { unreadable: false, scanLimited: false, catalogIssue: null, schemaVersion: 2 as const, scopeId: 'scope', status: 'not-found' as const, labels: { relation: 'association-not-causation' as const, rate: 'acceptance-rate-not-accuracy' as const },
    mode: 'shadow' as const, registry: { revision: 'r', status: 'provisional', digest: d('a') }, asOfMs: 1, rows: { read: 0, truncated: false }, lastPass: null, agents: [], workClasses: [], hidden: false, page: 1, nextPage: null, work: [] };
  for (const action of ['inspect', 'skill', 'stats']) await expect(agentsCommand(['agents', action, 'missing-agent', '--scope', 'scope', '--json'],
    { ...base, inspectAgentStats: async () => missingStats })).rejects.toMatchObject({ code: 'AGENT_CATALOG_NOT_FOUND' });
  const out = capture(); await agentsCommand(['agents', '--scope', 'scope', '--lang', 'en'], { ...base, stdout: out.sink, inspectCatalogMonitor: async () => ['catalog-aggregator-unsigned'] });
  expect(out.text()).toContain('signing key'); expect(out.text()).toContain('deckent agents signers');
  expect(out.text()).not.toMatch(/\{(?:scope|principal)\}/u);
  for (const locale of ['en', 'tr']) {
    const signed = capture();
    await agentsCommand(['agents', '--scope', 'team west', '--lang', locale], { ...base, stdout: signed.sink,
      inspectCatalogMonitor: async () => ['catalog-aggregator-unsigned:["team west","local","O\'Neil"]'] });
    expect(signed.text()).toContain("deckent agents enrol-signer --scope 'team west' --principal 'local:O'\\''Neil' --label aggregator");
  }
});
it('a cancelled scope card reports cancellation, exits 1 and reads no agents', async () => {
  const f = await project(), read = vi.fn(), err = capture(); card.interactive = true; card.answers = [null];
  await writeFile(join(f.root, '.deckent', 'config.json'), '{}'); clearConfigCache();
  expect(await agentsCommand(['agents', '--lang', 'en'], { root: f.root, env: f.env, stdin: tty(), stdout: capture().sink, stderr: err.sink,
    configChoiceSources: () => ({ list: async () => Object.freeze(Object.assign(['one', 'two'].map(value => ({ value, label: value })), { partial: false })) }), listAgents: read })).toBe(1);
  expect(err.text()).toContain('Cancelled'); expect(read).not.toHaveBeenCalled();
});

it('SA1: the only usable scope is taken without a card on a change and a read, and the notice says so; two scopes, or a default that names another, still ask', async () => {
  const f = await project(), calls: unknown[] = []; card.interactive = true;
  const run = async (scopes: string[], config: object, args = ['define', '--input', 'agent.json']) => {
    await writeFile(join(f.root, '.deckent', 'config.json'), JSON.stringify(config)); clearConfigCache(); card.asked = [];
    const out = capture();
    await agentsCommand(['agents', ...args, '--lang', 'en'], { root: f.root, env: f.env, stdin: tty(), stdout: out.sink, stderr: out.sink, ...handlers(calls),
      configChoiceSources: () => ({ list: async () => Object.freeze(Object.assign(scopes.map(value => ({ value, label: value })), { partial: false })) }) });
    return out.text();
  };
  card.answers = ['apply'];
  expect(await run(['scope'], { terminal: { scopeId: 'scope' } })).toContain('scope: scope (the only one you can use)');
  expect(card.asked.map(request => request.title)).toEqual(['New agent?']); expect(calls).toMatchObject([['agent', { scopeId: 'scope' }]]);
  await run(['scope'], {}, []); expect(card.asked).toEqual([]);
  for (const [scopes, config] of [[['scope', 'other'], {}], [['scope'], { terminal: { scopeId: 'gone' } }]] as const) {
    card.answers = [null]; await run([...scopes], config); expect(card.asked.map(request => request.title)).toEqual(['Scope for deckent agents']);
  }
  expect(calls).toHaveLength(1);
});
it('SA1: a retired agent stays in the list and says so beside its WorkClass; one with no recorded standing shows the WorkClass alone', async () => {
  const f = await project(), show = async (locale: string, standings: { agentId: string; workClass: string; standing: 'active' | 'retired' }[]) => {
    const out = capture(); await agentsCommand(['agents', '--scope', 'scope', '--lang', locale], { root: f.root, env: f.env, stdout: out.sink, ...handlers([]),
      listAgents: async () => ({ schemaVersion: 1 as const, scopeId: 'scope', items: [agent], standings }) });
    return out.text();
  };
  const row = (workClass: string, standing: 'active' | 'retired') => ({ agentId: 'invoice-auditor', workClass, standing });
  expect(await show('tr', [row('feature', 'retired')])).toMatch(/invoice-auditor.*Özellik \(emekli\)/u);
  expect(await show('en', [row('feature', 'active')])).toContain('feature (promoted)'); expect(await show('en', [])).not.toContain('feature (');
});

it('BeUser E-02: --example shows a filled file with this installation\'s WorkClasses; a bad file names its field; an unknown WorkClass lists the valid ones before any card', async () => {
  const f = await project(), calls: unknown[] = [], out = capture();
  await agentsCommand(['agents', 'define', '--example', '--lang', 'en'], { root: f.root, env: f.env, stdout: out.sink, ...handlers(calls) });
  expect(out.text()).toContain('"workClasses"'); expect(out.text()).toContain('feature');
  card.interactive = true; card.answers = ['apply'];
  await writeFile(join(f.root, 'bad.json'), JSON.stringify({ agentId: 'a', name: 'n', persona: 'p', workClasses: 'feature' }));
  await expect(agentsCommand(['agents', 'define', '--input', 'bad.json', '--scope', 'scope'], { root: f.root, env: f.env, stdin: tty(), stdout: capture().sink, ...handlers(calls) }))
    .rejects.toMatchObject({ code: 'CLI_INPUT_FIELD_INVALID', params: { field: 'workClasses' } });
  await writeFile(join(f.root, 'wc.json'), JSON.stringify({ agentId: 'a', name: 'n', persona: 'p', workClasses: ['muhasebe'] }));
  await expect(agentsCommand(['agents', 'define', '--input', 'wc.json', '--scope', 'scope'], { root: f.root, env: f.env, stdin: tty(), stdout: capture().sink, ...handlers(calls) }))
    .rejects.toMatchObject({ code: 'AGENT_WORK_CLASS_UNKNOWN', params: { known: expect.stringContaining('feature') } });
  expect(card.asked).toHaveLength(0); expect(calls).toHaveLength(0);
});

it('K13: use prepares the exact task/agent/skill pin without a witnessed write; invalid revisions and conflicts never select a replacement', async () => {
  const f = await project(), requests: unknown[] = [], writes: unknown[] = [];
  const preview = { schemaVersion: 1 as const, scopeId: 'scope', taskId: 'invoice-task', agentId: agent.agentId, revision: agent.revision,
    personaDigest: agent.personaDigest, skillSetDigest: agent.skillSetDigest, skills: agent.content.skills };
  const prepareAgentUse = async (_root: string, request: unknown) => { requests.push(request); return preview; };
  const args = ['agents', 'use', agent.agentId, '--task', 'invoice-task', '--revision', '1', '--scope', 'scope'];
  for (const locale of ['en', 'tr'] as const) {
    const out = capture();
    await agentsCommand([...args, '--lang', locale], { root: f.root, env: f.env, stdout: out.sink, ...handlers(writes), prepareAgentUse });
    expect(requests.at(-1)).toEqual({ schemaVersion: 1, scopeId: 'scope', taskId: 'invoice-task', agentId: agent.agentId, expectedRevision: 1 });
    expect(out.text()).toContain(`${skill.skillId}@3`); expect(out.text()).toContain(locale === 'en' ? 'not execution readiness or consent' : 'çalışma hazırlığı veya izin değildir');
  }
  const json = capture();
  await agentsCommand([...args, '--json'], { root: f.root, env: { ...f.env, CLAUDECODE: '1' }, stdout: json.sink, prepareAgentUse });
  expect(JSON.parse(json.text())).toEqual(preview); expect(writes).toEqual([]); expect(card.asked).toEqual([]);
  for (const revision of ['0', '-1', '1.5', '1e2', '9007199254740992']) {
    const before = requests.length;
    await expect(agentsCommand([...args.slice(0, 6), revision, '--scope', 'scope'], { root: f.root, env: f.env, prepareAgentUse })).rejects.toMatchObject({ code: 'CLI_USAGE' });
    expect(requests).toHaveLength(before);
  }
  await expect(agentsCommand(args, { root: f.root, env: f.env })).rejects.toMatchObject({ code: 'AGENT_CATALOG_UNAVAILABLE' });
});
