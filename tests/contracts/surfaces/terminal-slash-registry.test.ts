import { pendingBrainFixture } from '../support/brain-proposal.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSlashLine, WORKLINE_SLASH_COMMANDS, type WorklineProps } from '#surfaces/core/terminal/index.js';
import { nearestSlashCommand, RESERVED_SLASH_COMMAND_NAMES, slashCommandRow, slashMenuKey, slashMenuRow, slashHelpText, SLASH_GROUPS, SLASH_HELP_TITLE_KEY, slashSearchKey, searchSlashCommands } from '#surfaces/core/terminal-kit/index.js';
import { paletteCommand, slashMatches } from '#surfaces/core/terminal-composer/index.js';
import { terminalComposerLabels } from '#surfaces/core/terminal-labels/index.js';
import { cells } from '#surfaces/core/terminal-render/index.js';
import { snapshotKnownSecrets, t } from '#platform/index.js';
import { mountWorkline, settle, until as harnessUntil, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

const until = (check: () => boolean, label: string) => harnessUntil(check, label, 200);

async function type(view: ReturnType<typeof mountWorkline>, text: string) {
  for (const char of text) { view.stdin.write(char); await settle(2); }
}

// Simulate registry/handler drift without adding a product handler or mutating the frozen production registry.
vi.mock('#surfaces/core/terminal-kit/index.js', async importOriginal => {
  const original = await importOriginal<typeof import('#surfaces/core/terminal-kit/index.js')>();
  return { ...original, WORKLINE_SLASH_COMMANDS: Object.freeze([...original.WORKLINE_SLASH_COMMANDS,
    { name: 'registered-unhandled', descriptionKey: 'terminal.slash.help', argumentKey: 'terminal.slash.resumeArgument' }]) };
});

const views: Array<ReturnType<typeof mountWorkline>> = [];
afterEach(() => { for (const view of views.splice(0)) view.instance.unmount(); });
async function open(props: Partial<WorklineProps> = {}) {
  const view = mountWorkline(props);
  views.push(view);
  await until(() => view.stdout.frame.includes('READY'), 'workline ready');
  return view;
}

describe('terminal slash registry', () => {
  it('lists core commands and parses slash lines', () => {
    expect(WORKLINE_SLASH_COMMANDS.find(cmd => cmd.name === 'beuser')).toEqual({ name: 'beuser', group: 'settings', descriptionKey: 'tui.beuser.slash' });
    expect(parseSlashLine('/beuser')).toEqual({ command: 'beuser', args: '' });
    expect(parseSlashLine('/status')).toEqual({ command: 'status', args: '' });
    expect(parseSlashLine('  /help  ')).toEqual({ command: 'help', args: '' });
    expect(parseSlashLine('/exit now')).toEqual({ command: 'exit', args: 'now' });
    expect(parseSlashLine('hello')).toBeNull();
    expect(WORKLINE_SLASH_COMMANDS.some(cmd => cmd.name === 'help')).toBe(true);
    expect(WORKLINE_SLASH_COMMANDS.some(cmd => cmd.name === 'workers')).toBe(true);
    expect(WORKLINE_SLASH_COMMANDS.some(cmd => cmd.name === 'run')).toBe(true);
    expect(WORKLINE_SLASH_COMMANDS.some(cmd => cmd.name === 'runs')).toBe(true);
    // Owner S4: names are English only (no alias in another language); /uninstall hands its shell command over. An unknown name gets exactly
    // one nearest command (prefix, else at most the registry's edit distance) or none: never a guess for a tie, a short stray word or Turkish.
    expect(WORKLINE_SLASH_COMMANDS.every(cmd => /^[a-z-]+$/u.test(cmd.name))).toBe(true);
    expect(WORKLINE_SLASH_COMMANDS.find(cmd => cmd.name === 'uninstall')).toMatchObject({ shellCommand: 'deckent uninstall' });
    for (const typed of ['unistall', 'unintsall', 'uni', 'UNINSTAL']) expect(nearestSlashCommand(typed)?.name, typed).toBe('uninstall');
    for (const typed of ['kaldır', 'kaldir', 'xyzzy', 'zz', 're']) expect(nearestSlashCommand(typed), typed).toBeNull();
    for (const [locale, words] of [['tr', ['kaldır', 'KALDIR', 'kaldir', 'sil']], ['en', ['remove', 'uninstall', 'delete']]] as const) {
      const labels = terminalComposerLabels(locale).slash;
      for (const word of words) {
        expect(searchSlashCommands(word, labels)[0]?.name, word).toBe('uninstall');
        expect(nearestSlashCommand(word, WORKLINE_SLASH_COMMANDS, labels)?.name, word).toBe('uninstall');
      }
      expect(searchSlashCommands('no-such-command', labels)).toEqual([]);
      expect(nearestSlashCommand('xyzzy', WORKLINE_SLASH_COMMANDS, labels)).toBeNull();
      const synthetic = [{ name: 'one', descriptionKey: 'one' }, { name: 'two', descriptionKey: 'two' }];
      expect(nearestSlashCommand('erase', synthetic, { 'command.search.one': 'erase', 'command.search.two': 'erase' })).toBeNull();
    }
  });

  it('reserves no name now that /copy and /rename are registered', () => {
    expect(RESERVED_SLASH_COMMAND_NAMES).toEqual([]);
    for (const name of RESERVED_SLASH_COMMAND_NAMES) expect(WORKLINE_SLASH_COMMANDS.some(cmd => cmd.name === name)).toBe(false);
  });

  it.each(['en', 'tr'] as const)('%s labels cover exactly the registry description, menu and argument keys, including mcp/config', locale => {
    const labels = terminalComposerLabels(locale).slash;
    const keys = [...new Set([...WORKLINE_SLASH_COMMANDS.flatMap(command => [command.descriptionKey, ...(command.argumentKey ? [command.argumentKey] : []), ...(command.name === 'uninstall' ? [slashSearchKey(command.name)] : [])]), ...SLASH_GROUPS.map(group => group.labelKey), SLASH_HELP_TITLE_KEY])];
    keys.push(...WORKLINE_SLASH_COMMANDS.filter(command => command.name !== 'registered-unhandled').map(command => slashMenuKey(command.name)));
    expect(Object.keys(labels).sort()).toEqual(keys.sort());
    for (const key of keys) {
      expect(labels[key]).toBe(t(key, {}, locale));
      expect(labels[key]).not.toBe(key);
      expect(labels[key]!.length).toBeGreaterThan(0);
      expect(labels[key]).not.toMatch(/\{\w+\}/u);
    }
    expect(labels['config.surface.slashDescription']).toBe(locale === 'en' ? 'Inspect configuration, sources and bindings' : 'Ayarları, kaynakları ve bağları incele');
    expect(labels['terminal.slash.mcp']).toBeTruthy();
  });

  it('formats presentation only: arguments and aliases retain their registry identity', () => {
    expect(parseSlashLine(' /RUN  r-1  extra ')).toEqual({ command: 'run', args: 'r-1  extra' });
    expect(parseSlashLine('/QuIt now')).toEqual({ command: 'quit', args: 'now' });
    const run = WORKLINE_SLASH_COMMANDS.find(command => command.name === 'run')!;
    expect(slashCommandRow(run, {})).toEqual({ name: '/run', detail: '' });
    const en = terminalComposerLabels('en').slash, tr = terminalComposerLabels('tr').slash;
    expect(slashCommandRow(run, en).name).toBe('/run <runId>');
    expect(slashCommandRow(run, tr).name).toBe('/run <run-kimliği>');
    for (const locale of ['en', 'tr'] as const) {
      const labels = terminalComposerLabels(locale).slash;
      const exit = slashCommandRow(WORKLINE_SLASH_COMMANDS.find(command => command.name === 'exit')!, labels);
      const quit = slashCommandRow(WORKLINE_SLASH_COMMANDS.find(command => command.name === 'quit')!, labels);
      expect(quit.detail).toBe(exit.detail);
      expect(quit.name).toBe('/quit');
    }
    expect(run).toEqual({ name: 'run', group: 'work', descriptionKey: 'terminal.slash.run', argumentKey: 'terminal.slash.runArgument' });
  });

  it.each(['en', 'tr'] as const)('%s: every command has a menu line of at most 40 cells', locale => {
    const labels = terminalComposerLabels(locale).slash;
    for (const command of WORKLINE_SLASH_COMMANDS.filter(item => item.name !== 'registered-unhandled')) {
      const { detail } = slashMenuRow(command, labels);
      expect(detail, command.name).not.toBe(''); expect(cells(detail), command.name).toBeLessThanOrEqual(40);
    }
  });

  it('a bare / lists the frequent commands first (registry data) and keeps every other one; a typed name still finds its command first', () => {
    const names = slashMatches('/').map(command => command.name);
    expect(names.slice(0, 11)).toEqual(['model', 'provider', 'runs', 'mode', 'mcp', 'resume', 'clear', 'config', 'status', 'help', 'exit']);
    expect([...names].sort()).toEqual(WORKLINE_SLASH_COMMANDS.map(command => command.name).sort());
    for (const command of WORKLINE_SLASH_COMMANDS) expect(slashMatches(`/${command.name}`)[0]?.name).toBe(command.name);
  });

  it.each(['en', 'tr'] as const)('%s actual palette and /help show the same registry commands', async locale => {
    const composer = terminalComposerLabels(locale);
    const view = await open({ labels: { ...WORKLINE_TEST_LABELS, composer } });
    // Every row is selected by its exact prefix through the real composer, including the injected unhandled row.
    for (const command of WORKLINE_SLASH_COMMANDS) {
      await type(view, `/${command.name}`);
      // The palette row carries no argument hint (SLASH-WINDOWS); /help keeps the registry's full row below.
      const row = slashMenuRow(paletteCommand(command), composer.slash);
      await until(() => view.stdout.frame.includes(`> ${row.name}`) && view.stdout.frame.includes(row.detail), `palette ${locale}/${command.name}`);
      await type(view, '\u0015');
      await until(() => !view.stdout.frame.includes(`> ${row.name}`), 'clear draft');
    }
    const mark = view.stdout.text.length;
    await type(view, '/help\r');
    await until(() => view.stdout.text.slice(mark).includes(slashHelpText(composer.slash, WORKLINE_SLASH_COMMANDS)), 'complete help notice');
    for (const command of WORKLINE_SLASH_COMMANDS) {
      const row = slashCommandRow(command, composer.slash);
      expect(view.stdout.text.slice(mark)).toContain(`${row.name}  ${row.detail}`);
    }
    const help = slashHelpText(composer.slash, WORKLINE_SLASH_COMMANDS);
    expect(help.split('\n')[0]).toBe(composer.slash['terminal.slash.helpTitle']);
    const listed = help.split('\n').filter(line => line.startsWith('  /')).map(line => line.trim().split(' ')[0]);
    expect([...listed].sort()).toEqual(WORKLINE_SLASH_COMMANDS.map(command => `/${command.name}`).sort());
    expect(help.split('\n').slice(1).join('\n').split('\n\n').map(section => section.split('\n')[0])).toEqual(['group.info', 'group.work', 'group.approvals', 'group.settings', 'group.session', 'group.other'].map(key => composer.slash[`terminal.slash.${key}`]));
  });

  it('a registered but unhandled command remains unknown and never reaches the chat producer', async () => {
    const completeTurn = vi.fn(async () => 'unexpected');
    const view = await open({ completeTurn });
    await type(view, '/registered-unhandled arg\r');
    await until(() => view.stdout.text.includes('UNKNOWN: /registered-unhandled'), 'unhandled refusal');
    expect(completeTurn).not.toHaveBeenCalled();
  });

  it.each(WORKLINE_SLASH_COMMANDS.filter(command => !['exit', 'quit', 'registered-unhandled'].includes(command.name)))('existing /$name dispatch remains handled, even with unavailable ports', async command => {
    const completeTurn = vi.fn(async () => 'unexpected');
    const view = await open({ completeTurn });
    // A trailing space closes the palette, so arg-less commands submit literally rather than selecting a different row. A command that answers in
    // a window (SLASH-WINDOWS) holds the input line until Esc closes it; Esc on an empty composer changes nothing.
    await type(view, `/${command.name}${command.argumentKey ? ' fixture-id' : ' '}\r`);
    await settle(60); view.stdin.write('\u001B'); await settle(60);
    await type(view, '/status \r');
    await until(() => view.stdout.text.includes('STATUS-LINE'), `dispatch ${command.name} then status`);
    expect(view.stdout.text).not.toContain('UNKNOWN');
    if (command.name === 'do' || command.name === 'beuser') {
      expect(view.stdout.text).toContain(`NO-PORT ${command.name}`);
      expect(view.stdout.text).not.toContain('NO-PORT {part}');
    }
    expect(completeTurn).not.toHaveBeenCalled();
  });

  it.each(['exit', 'quit'])('/%s closes through the existing exit handler without a chat turn', async command => {
    const completeTurn = vi.fn(async () => 'unexpected');
    const view = await open({ completeTurn });
    await type(view, `/${command}\r`);
    await view.instance.waitUntilExit();
    expect(completeTurn).not.toHaveBeenCalled();
  });

  it('Enter on a bare /run runs it at once (no typed argument) and /config and /mcp still forward typed arguments in text mode', async () => {
    const config = vi.fn(async (args: string) => [`CONFIG-READ ${args}`]), mcp = vi.fn(async (args: string) => [`MCP-READ ${args}`]);
    const inspectRun = vi.fn(async () => null);
    const view = await open({ config, mcp, labels: { ...WORKLINE_TEST_LABELS, composer: terminalComposerLabels('tr') },
      ledger: { scopeId: 's', async listWorkers() { return { schemaVersion: 1, scopeId: 's', sources: [] } as never; }, inspectRun } });
    await type(view, '/ru\r');
    // SW-2: the bare command answers at once in its window (here "not wired": this ledger cannot list runs); Esc closes it.
    await until(() => view.stdout.frame.includes('UNWIRED'), 'bare /run runs at once and answers in its window');
    expect(view.stdout.frame).not.toContain('<run-kimliği>');
    expect(inspectRun).not.toHaveBeenCalled();
    await settle(40); view.stdin.write('\u001B'); await settle(60);
    await type(view, '/config terminal.chat\r/mcp reconnect server-1\r');
    await until(() => config.mock.calls.length === 1 && mcp.mock.calls.length === 1, 'config/mcp args');
    expect(config.mock.calls[0]).toEqual(['terminal.chat']);
    expect(mcp.mock.calls[0]).toEqual(['reconnect server-1']);
  });

  it.each([200, 55])('palette and help project complete labels before display cuts (%s columns)', async columns => {
    const canary = 'fictitious-s08-known-0123456789';
    const split = `${canary.slice(0, 12)}\u001b[31m${canary.slice(12)}`;
    const raw = `LABEL ${split} \u202e \u2066`;
    const composer = { ...terminalComposerLabels('tr'), slash: { ...terminalComposerLabels('tr').slash,
      'terminal.slash.help': raw, [slashMenuKey('help')]: raw, 'terminal.slash.runArgument': raw } };
    const props = { labels: { ...WORKLINE_TEST_LABELS, composer }, knownSecrets: snapshotKnownSecrets([{ name: 'S08_TEST', value: canary }]) };
    const view = mountWorkline(props, columns); views.push(view);
    await until(() => view.stdout.frame.includes('READY'), 'ready');
    await type(view, '/hel');
    await until(() => view.stdout.frame.includes('‹secret:S08_TEST›'), 'palette redacted');
    if (columns === 200) expect(view.stdout.frame).toContain('<U+202E> <U+2066>');
    await type(view, '\u0015/help\r');
    await until(() => view.stdout.text.includes('/help  LABEL ‹secret:S08_TEST›'), 'help projected');
    expect(view.stdout.text).toContain('<U+202E>');
    expect(view.stdout.text).toContain('<U+2066>');
    expect(view.stdout.text).not.toContain(canary);
    expect(view.stdout.text).not.toContain('\u202e');
    expect(view.stdout.text).not.toContain('\u2066');
    expect(view.stdout.text).not.toContain('\u001b[31m');
    expect(composer.slash['terminal.slash.help']).toBe(raw);
    await settle();
  });
});

it('U4-2: first-task and /setup handoffs traverse ordinary /do once with their original command identities', async () => {
  const kept = pendingBrainFixture(), completeTurn = vi.fn(async () => 'must not chat');
  const result = { ...kept, proposal: { ...kept.proposal, status: 'parked' as const, approval: null, reason: 'WORKER_SETUP_PENDING' } };
  const plan = vi.fn(async () => result), openSetup = vi.fn(async () => ({ commandId: 'second-choice', scopeId: 's', folder: '', intent: 'Inspect the orders' }));
  const inspect = vi.fn(async () => ({ schemaVersion: 1 as const, scopeId: 's', eligible: true, supported: true, mode: openSetup.mock.calls.length ? 'full-auto' as const : 'standart' as const,
    askEdits: false, fullAuto: true, fullAccess: false, revision: 'r1' }));
  const view = mountWorkline({ completeTurn, onboarding: { initial: { commandId: 'first-choice', scopeId: 's', folder: '', intent: 'Inspect the folder' }, open: openSetup },
    permissionMode: { inspect, set: async () => { throw new Error('not a mode write'); } },
    doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', plan, lines: () => ['DURABLE-WAIT'] } });
  views.push(view);
  await until(() => view.stdout.text.includes('DURABLE-WAIT'), 'normal do result');
  expect(plan).toHaveBeenCalledTimes(1); expect(plan.mock.calls[0]?.[0]).toBe('Inspect the folder'); expect(plan.mock.calls[0]?.[1]).toBe('first-choice');
  view.stdin.write('\u001b'); await settle(60);
  await type(view, '/setup \r');
  await until(() => plan.mock.calls.length === 2, 'setup return to do');
  expect(openSetup).toHaveBeenCalledTimes(1); expect(plan.mock.calls[1]?.[1]).toBe('second-choice');
  await until(() => view.stdout.frame.includes('full-auto'), 'setup mode read-back in status row');
  expect(completeTurn).not.toHaveBeenCalled(); view.stdin.write('\u001b'); await settle(60);
  await type(view, '/status \r'); await settle(60); expect(plan).toHaveBeenCalledTimes(2);
});
