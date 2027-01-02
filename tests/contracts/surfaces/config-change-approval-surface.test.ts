import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { approvalRequestSchema } from '#domain/index.js';
import { configChangeApprovalFacts, sealApproval, type ConfigChangeOutcome } from '#engine/index.js';
import { createHmacIntegrity } from '#platform/index.js';
import { approvalCardLines } from '#surfaces/core/terminal-work/index.js';
import { workSurfaceLabels } from '#surfaces/core/cli/index.js';
import { createWorklineLedgerPorts } from '../support/cli-ledger-ports.js';
import { configCommand, configSlash, type ConfigCommandContext } from '#surfaces/core/config/index.js';
import { composeCore } from '#composition/core/root/index.js';

// T3 L2 CONFIG-APPROVAL surfaces: a sealed config-change record reaches the existing approval window and /approvals page through the same
// workline port as every approval ("What: setting will change: …"), and the CLI / terminal write routes say that nothing was written.
const NOW = 1_800_000_000_000;
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const integrity = createHmacIntegrity('key', randomBytes(32));
function record(summary: string) {
  return sealApproval({ request: approvalRequestSchema.parse({ schemaVersion: 3, approvalId: '7a48a7f0-164d-4a2f-9353-3c3079009bec', scopeId: 'scope',
    subject: { kind: 'config-change', commandId: 'cmd-1', action: 'set', layer: 'project', keyPath: 'terminal.theme', before: '"auto"', after: '"dark"',
      expectDigest: digest('layer'), valueDigest: digest('dark'), ruleId: 'company-config-approval' },
    requester: { id: 'owner', issuer: 'host', subject: '1000' }, actionDigest: digest('action'), policyRevision: 'p1', summary, createdAt: NOW - 10_000, expiresAt: NOW + 590_000,
    facts: configChangeApprovalFacts(null, 'scope') }), revision: 0, status: 'pending', decision: null }, integrity);
}

describe('config-change approval in the existing approval window and /approvals page', () => {
  for (const [locale, summary, what, risk] of [
    ['en', 'Setting will change: terminal.theme auto → dark (project)', 'What', 'Writes'],
    ['tr', 'ayar değişecek: terminal.theme auto → dark (proje)', 'Ne', 'Veri yazar'],
  ] as const) {
    it(`${locale}: the page lists it; the window's first field is the sentence, never a run or a tool`, async () => {
      const ports = createWorklineLedgerPorts({ root: '/p', scopeId: 'scope', options: {}, locale, inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never,
        listApprovals: async () => [record(summary)], decideApproval: async () => ({}) })!;
      const page = await ports.listApprovalPage!(null);
      expect(page.items).toHaveLength(1);
      const [item] = page.items;
      expect(item).toMatchObject({ summary, runId: '-', taskId: '-', risk: 'write', undo: null, requiredAssurance: 'peer-session' });
      const text = approvalCardLines(item!, workSurfaceLabels(locale), '', null, { project: '/home/u/acme', mode: 'standart' }, NOW).join('\n');
      expect(text).toContain(summary);
      expect(text.split('\n').find(line => line.includes(summary))).toMatch(new RegExp(`^\\s*${what}\\b`));
      expect(text).toContain(risk);
      expect(text).not.toMatch(/run_shell|edit_file/);
    });
  }
});

describe('config write routes: pending writes nothing and says how it applies', () => {
  const pending: ConfigChangeOutcome = { status: 'approval-pending', commandId: 'cmd-1', expect: digest('layer'), keyPath: 'max_workers', layer: 'project',
    approval: { approvalId: 'appr-1', revision: 0, expiresAt: NOW, summary: 'ayar değişecek: max_workers auto → 2 (proje)' } };
  function context(outcome: ConfigChangeOutcome, seen: unknown[], output: string[] = []): ConfigCommandContext {
    const app = { submit: async (action: string, input: unknown) => { seen.push({ action, input }); return outcome; },
      explain: async () => ({ apply: 'live' }), inspect: async () => ({ schemaVersion: 1, digest: null, layer: 'project', fields: [] }) };
    return { root: '/nonexistent-deckent-root', env: { DECKENT_LANGUAGE: 'tr' }, configApplication: () => app as never,
      resolveConfigPrincipal: async () => ({ id: 'owner', issuer: 'host', subject: '1000', scopeIds: ['scope'] }) as never,
      stdout: { write: (value: string) => { output.push(value); } } } as ConfigCommandContext;
  }
  it('CLI: set prints the pending approval, the sentence and the exact resubmission (command id + previewed digest); nothing claims "saved"', async () => {
    const seen: unknown[] = [], output: string[] = [];
    await configCommand(['config', 'set', 'max_workers', '2', '--scope', 'scope', '--command-id', 'cmd-1', '--lang', 'tr'], context(pending, seen, output));
    const text = output.join('');
    expect(text).toContain('Hiçbir şey yazılmadı; appr-1 onayı bekliyor. Ne: ayar değişecek: max_workers auto → 2 (proje)');
    expect(text).toContain(`--command-id cmd-1 --expect ${digest('layer')}`);
    expect(text).not.toContain('kaydedildi');
    expect(seen).toEqual([{ action: 'set', input: expect.objectContaining({ keyPath: 'max_workers', value: 2, scopeId: 'scope', commandId: 'cmd-1', layer: 'project' }) }]);
  });
  it('terminal /config set: the principal\'d write port; typing the same change again resubmits the pending command (same id and digest)', async () => {
    composeCore(); // the terminal config section (`terminal.scopeId`) is registered by composition, as in the running terminal
    const root = await mkdtemp(join(tmpdir(), 'config-slash-')); roots.push(root);
    await mkdir(join(root, '.deckent'), { recursive: true }); await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ terminal: { scopeId: 'scope' } }));
    const seen: { action: string; input: Record<string, unknown> }[] = [];
    const ctx = context(pending, seen), options = { env: { HOME: root, DECKENT_GLOBAL_HOME: join(root, 'global'), DECKENT_LANGUAGE: 'tr' }, heal: false };
    const first = await configSlash(root, 'set max_workers 2', ctx, options, 'tr', 80);
    expect(first.join('\n')).toContain('Hiçbir şey yazılmadı; appr-1 onayı bekliyor.'); expect(first.join('\n')).toContain('/approvals');
    await configSlash(root, 'set max_workers 2', ctx, options, 'tr', 80);
    expect(seen.map(item => item.action)).toEqual(['set', 'set']);
    expect(seen[0]!.input).toMatchObject({ keyPath: 'max_workers', value: 2, scopeId: 'scope', layer: 'project' }); expect(seen[0]!.input['expect']).toBeUndefined();
    expect(seen[1]!.input).toMatchObject({ commandId: pending.commandId, expect: digest('layer') }); // the pending command, as the engine reported it
    // A different value is a different change: a new command, no previewed digest carried over.
    await configSlash(root, 'set max_workers 3', ctx, options, 'tr', 80);
    expect(seen[2]!.input['commandId']).not.toBe(pending.commandId); expect(seen[2]!.input['expect']).toBeUndefined();
  });
  it('terminal /config: usage names the write routes in both languages', async () => {
    const ctx = context(pending, []);
    for (const locale of ['en', 'tr'] as const) {
      const [usage] = await configSlash('/x', 'set', ctx, {}, locale, 80);
      expect(usage).toMatch(/\/config set <[^>]+> <json>/);
    }
  });
});

describe('the model cannot reach a config write', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : [path]; });
  it('only human surfaces (CLI entry, coding template, terminal /config and its window, the monitor\'s settings view, toolchain refresh) and the governed models.connect operation compose the config write path; no agent tool and no MCP config tool does', () => {
    // T3 L4: the `/config` window is a new caller — the list grows by exactly its files, and the pattern also catches a non-null-asserted
    // factory call (`configApplication!(`), the terminal write (`terminalConfigWrite(`) and the window port (`configPanelPort(`).
    // T4-B D2 (owner 2026-10-08, ARCHITECTURE `models.connect`): the one `models.connect` operation (CLI, MCP `connect_model`, SDK, terminal
    // `/provider`) writes its catalog/profile/default-model keys only through the governed `/config` writer (policy, approval card, audit), and the
    // terminal `/model` window writes the default model the same way. The terminal agent loop still has no route; MCP has no config tool of its own.
    const writers = files('src').filter(path => /\.(ts|tsx)$/.test(path))
      .filter(path => /createConfiguredConfigApplication|configApplication!?\(|configWrite\(|terminalConfigWrite\(|configPanelPort\(/.test(readFileSync(path, 'utf8')))
      .map(path => path.replaceAll('\\', '/')).sort();
    // COLDSTART: the human CLI entry's host wiring lives in its host module (loaded only when a command runs).
    expect(writers).toEqual([
      // SA1 `deckent agents setup`: the person's scorecards card sets `catalogEvolution.mode` to shadow through the same governed writer, after the
      // `agents.setup` person witness; an AI channel is refused before any read (agents-scorecards.test.ts). Reached from the human CLI host only.
      'src/composition/core/agent-catalog/internal/scorecards.ts',
      // B1 (11978e6db): person-witnessed setup, through the same policy/approval/digest/audit writer; AI and MCP are refused before reads.
      'src/composition/core/beuser/internal/setup.ts',
      'src/composition/core/cli/internal/host.ts', 'src/composition/core/config/index.ts', 'src/composition/core/config/internal/configured.ts',
      // Owner 355: a person's approval of the first setup's global folder saves the unsaved language through the same governed writer,
      // after the `project.attach` person witness; reached from the human CLI entry only.
      'src/composition/core/installation/internal/global-folder.ts',
      // POLICY-V12: `init policy --apply|--upgrade` writes a missing `service.identity` through the same governed writer (the person's own config
      // grant, digest CAS, audited). Reached only from the human CLI entry (asserted below): no SDK export, no MCP tool, no agent unit.
      'src/composition/core/installation/internal/policy-template.ts',
      // M2 (alpha.55): `deckent models roles set` writes `model_roles` on the global layer through the same governed writer (`submit('set')`:
      // policy, approval card, sealed config-change audit, compare-and-set on the card's digest) after the terminal witness; MCP is refused
      // before anything is read, and only the human CLI host names the write (asserted below).
      'src/composition/core/model-activation/internal/model-roles.ts',
      'src/composition/core/model-connect/internal/connect.ts',
      'src/composition/core/model-use-grant/internal/configured.ts', // ONCE: person-witnessed attachment, same governed config writer.
      'src/composition/core/native-coding/internal/template.ts', // RUN-HAZIR-B: human coding CLI only, through the governed writer
      // alpha.64 C (owner S5/S6 2026-11-09): the chat AI's `propose_setting` submits one of three registry keys as the AI actor through the same governed
      // writer; its v20 `require-approval` rule (no `modeEligible`) opens the person's before/after card in every mode and only their yes writes.
      'src/composition/core/same-turn-planning/internal/proposals.ts',
      // alpha.56 U4E (G2): the install permission carrier saves a missing identity profile through the same governed writer after the
      // `policyPermissionModes` person witness; reached from init and terminal onboarding only, never from the SDK, MCP or an agent unit.
      'src/composition/core/setup/internal/permissions.ts',
      // I-S3 (alpha.48): `deckent init` applies the language and the team/enterprise profile selection through the same governed writer;
      // reached only from the human CLI entry (asserted below), never from the SDK, MCP or an agent unit.
      'src/composition/core/setup/internal/wiring.ts',
      // alpha.56 U6-S3 (714507ada): the worker-image consent record is appended through the same governed writer after the person witness
      // (`configPersonWitness('workerImage')`); no SDK export, no MCP tool, no agent unit names it.
      'src/composition/core/toolchains/internal/consent.ts',
      'src/composition/core/toolchains/internal/refresh.ts',
      'src/composition/core/workspace-patch/internal/target-permission.ts', // Local delivery and config cards only, through the protected config writer.
      'src/surfaces/core/cli-terminal/internal/beuser-panel.ts', // BS-B7: person-only /beuser preset/card, same ConfigApplication submit; no AI/MCP route
      'src/surfaces/core/cli-terminal/internal/cache-panel.ts', // CACHE-SLICE1 (34270fae): the terminal cache-choice window writes profiles through the same writer
      'src/surfaces/core/cli-terminal/internal/model-panel.ts',
      'src/surfaces/core/cli-terminal/internal/protocol-panel.ts', // OPENAI-RESPONSES: the terminal /model protocol-migration window writes profiles through the same governed writer (as cache-panel)
      'src/surfaces/core/cli-terminal/internal/terminal.ts',
      'src/surfaces/core/cli-terminal/internal/theme-panel.ts', // TH-A L4: human /theme picker only, same principal/policy/approval/digest writer; no agent/MCP entry
      'src/surfaces/core/cli-terminal/internal/workspace-panel.ts', // W9-PROVIDER-ERRORS N13: the terminal /model workspace window writes the selected workspace through the same governed writer
      // alpha.64 (44deaf8b3, owner 2026-11-06): the person's /model "can be Brain" switch writes `brain_planner.excluded` through the same terminal config writer.
      'src/surfaces/core/config/internal/brain-offer.ts',
      'src/surfaces/core/config/internal/command.ts', 'src/surfaces/core/config/internal/panel.ts',
      'src/surfaces/core/config/internal/records.ts', 'src/surfaces/core/monitor/internal/command.ts']); // records.ts: the /config window's selection-only record editors (8ce20e6f)
    // The one agent writer is the AI proposal above (its card decides); no other agent tool and no MCP unit composes it.
    for (const path of writers.filter(path => path !== 'src/composition/core/same-turn-planning/internal/proposals.ts')) expect(path).not.toMatch(/agent-turn|agent-tool|same-turn-planning|\/mcp\//);
    const targetCallers = files('src').filter(path => /\.tsx?$/.test(path) && /allowConfiguredAdoptionTarget/.test(readFileSync(path, 'utf8')));
    expect(targetCallers.map(path => path.replaceAll('\\', '/')).sort()).toEqual(['src/composition/core/cli/internal/host.ts',
      'src/composition/core/workspace-patch/index.ts', 'src/composition/core/workspace-patch/internal/target-permission.ts']);
    const beuserSetup = readFileSync('src/composition/core/beuser/internal/setup.ts', 'utf8');
    expect(beuserSetup.indexOf("await configPersonWitness()('beuser setup')")).toBeGreaterThan(-1);
    expect(beuserSetup.indexOf("await configPersonWitness()('beuser setup')")).toBeLessThan(beuserSetup.indexOf('await snapshotConfiguredConfig('));
    expect(files('src').filter(path => /agent-turn|agent-tool|same-turn-planning|\/mcp\//.test(path.replaceAll('\\', '/')) && /\.(ts|tsx)$/.test(path))
      .filter(path => /setupConfiguredBeuser|beuserSetup/.test(readFileSync(path, 'utf8')))).toEqual([]);
    expect(readFileSync('src/index.ts', 'utf8')).not.toMatch(/setupConfiguredBeuser|beuserSetup|configuredBeuserPanelPort/);
    expect(files('src').filter(path => /agent-turn|agent-tool|same-turn-planning|\/mcp\//.test(path.replaceAll('\\', '/')) && /\.(ts|tsx)$/.test(path))
      .filter(path => /configuredBeuserPanelPort|writeLimit/.test(readFileSync(path, 'utf8')))).toEqual([]);
    // The governed models.connect route is not reachable from the agent loop either: no agent unit names it.
    expect(files('src').filter(path => /agent-turn|agent-tool|same-turn-planning/.test(path) && /\.(ts|tsx)$/.test(path))
      .filter(path => /connectConfiguredModel|connectModel|model-connect/.test(readFileSync(path, 'utf8')))).toEqual([]);
    expect(files('src').filter(path => /agent-turn|agent-tool|same-turn-planning|\/mcp\//.test(path.replaceAll('\\', '/')) && /\.(ts|tsx)$/.test(path))
      .filter(path => /consentConfiguredWorkerImage/.test(readFileSync(path, 'utf8')))).toEqual([]);
    expect(readFileSync('src/index.ts', 'utf8')).not.toMatch(/consentConfiguredWorkerImage/);
    // M2: the tier/role write is composed only by the human CLI host; no MCP, agent or SDK unit names it (the SDK exports the read view only).
    expect(files('src').filter(path => /\.(ts|tsx)$/.test(path) && !path.replaceAll('\\', '/').startsWith('src/composition/core/model-activation/'))
      .filter(path => /assignConfiguredModelRole/.test(readFileSync(path, 'utf8'))).map(path => path.replaceAll('\\', '/')).sort())
      .toEqual(['src/composition/core/cli/internal/host.ts', 'src/composition/index.ts']);
    expect(files('src').filter(path => /agent-turn|agent-tool|same-turn-planning|\/mcp\//.test(path.replaceAll('\\', '/')) && /\.(ts|tsx)$/.test(path))
      .filter(path => /assignConfiguredModelRole|assignModelRole/.test(readFileSync(path, 'utf8')))).toEqual([]);
    expect(readFileSync('src/index.ts', 'utf8')).not.toMatch(/assignConfiguredModelRole|assignModelRole/);
    expect(readFileSync('src/composition/core/model-activation/internal/model-roles.ts', 'utf8')).toMatch(/assertAuthorityWitness\('models\.roles\.set'/);
    // Coding-template configuration remains internal to the human CLI; neither agent nor MCP dispatch can reach it.
    expect(files('src').filter(path => /agent-turn|agent-tool|same-turn-planning|\/mcp\//.test(path) && /\.(ts|tsx)$/.test(path))
      .filter(path => /configureNativeCodingTemplate|configureCodingTemplate|native-coding/.test(readFileSync(path, 'utf8')))).toEqual([]);
    // POLICY-V12: the installer's identity write is reachable from the human CLI entry only — neither the SDK nor MCP nor an agent unit names it.
    const installer = /PolicyTemplateInstallation|composition\/core\/installation\/internal\/policy-template/;
    // Only composition and surfaces can call composition (engine's own `PolicyTemplateInstallationApplication` is a name match, not a caller).
    expect([...files('src/composition'), ...files('src/surfaces')].filter(path => /\.(ts|tsx)$/.test(path) && !path.replaceAll('\\', '/').startsWith('src/composition/core/installation/'))
      .filter(path => installer.test(readFileSync(path, 'utf8'))).map(path => path.replaceAll('\\', '/')).sort())
      .toEqual(['src/composition/core/cli/internal/host.ts',
        // I-S3 (alpha.48): `deckent init`'s permissions stage reaches the same installer through the setup wiring and the setup window's
        // foreground owner, on a person's terminal only; no agent or MCP unit names the setup surface (asserted below).
        'src/composition/core/setup/internal/wiring.ts',
        'src/surfaces/core/cli-installation/internal/context.ts', 'src/surfaces/core/cli-installation/internal/init.ts',
        'src/surfaces/core/setup/internal/contract.ts', 'src/surfaces/core/setup/internal/foreground.ts']);
    expect(files('src').filter(path => /agent-turn|agent-tool|same-turn-planning|\/mcp\//.test(path.replaceAll('\\', '/')) && /\.(ts|tsx)$/.test(path))
      .filter(path => /surfaces\/core\/setup|setupInitCommand/.test(readFileSync(path, 'utf8')))).toEqual([]);
    expect(readFileSync('src/index.ts', 'utf8') + readFileSync('src/composition/index.ts', 'utf8')).not.toMatch(installer);
    // I-S3: the setup wiring is composed only by the CLI entry; no SDK/composition export and no agent or MCP unit names it.
    expect(files('src').filter(path => /\.(ts|tsx)$/.test(path) && !path.replaceAll('\\', '/').startsWith('src/composition/core/setup/'))
      .filter(path => /configuredSetup\b/.test(readFileSync(path, 'utf8'))).map(path => path.replaceAll('\\', '/'))).toEqual(['src/composition/core/cli/internal/host.ts']);
    expect(readFileSync('src/index.ts', 'utf8') + readFileSync('src/composition/index.ts', 'utf8')).not.toMatch(/composition\/core\/setup|configuredSetup/);
    const mcp = readFileSync('src/surfaces/core/mcp/internal/server.ts', 'utf8');
    expect([...mcp.matchAll(/name: '([a-z_]+)'/g)].map(match => match[1]).filter(name => /config/.test(name!))).toEqual([]);
  });
});
