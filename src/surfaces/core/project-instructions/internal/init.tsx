import { useEffect, useState } from 'react';
import { Text, useApp } from 'ink';
import { ErrorRegistry, emit, resolveLocale, colorCapability, loadConfigTerminalLaunch, sha256, type ConfigLoadOptions, type Locale, type OutputSink } from '#platform/index.js';
import { instructionImports, type ProjectInstructionPort, type InstructionInitPreview, type InstructionFileChange } from '#engine/index.js';
import { DecisionArmLabelsContext, WindowStackProvider } from '#surfaces/core/terminal-window/index.js';
import { fillTemplate, humanRecordText } from '#surfaces/core/terminal-render/index.js';
import { terminalPalette, TERMINAL_THEME_SETTINGS } from '#surfaces/core/terminal-kit/index.js';
import { runTerminalHost } from '#surfaces/core/terminal-host/index.js';
import { InstructionChoiceWindow } from './window.js';
import { projectInstructionLabels, projectSkeleton, type ProjectInstructionLabels } from './labels.js';

/** Owner 249 (changes AYSE-19): a file this card writes whole, with no `@` import, is trusted as model context by the same Confirm, for exactly
 * these bytes. A file that existed before, an import, or any later change still goes to the trust window. */
const trustedOnApply = (change: InstructionFileChange) => change.before === null && instructionImports(change.after).length === 0 ? sha256(change.after) : null;

export function InstructionInitWindow(props: { readonly port: ProjectInstructionPort; readonly initial: InstructionInitPreview; readonly labels: ProjectInstructionLabels;
  readonly skeleton: (name: string, commands: readonly string[]) => string; readonly finish: (result: unknown, error?: unknown) => void }) {
  const [applying, setApplying] = useState(false), { exit } = useApp();
  // Walk B6 F3: the closed card leaves one line with the answer (its preview and options with a stale cursor do not stay painted).
  const [closed, close] = useState<string | null>(null);
  useEffect(() => { if (closed !== null) exit(); }, [closed]);
  const done = (result: unknown, error?: unknown, answer = props.labels.confirm) => { props.finish(result, error);
    close(fillTemplate(props.labels.answered, { title: props.labels.initTitle, answer })); };
  const onChoice = async (index: number | null) => {
    if (applying) return;
    if (index !== 1) { done(null, undefined, props.labels.cancel); return; }
    setApplying(true);
    try {
      const result = await props.port.initialize(props.initial);
      // Trust follows only this card's own settled write of that path (REVISE 4019 d1); the reader then reads the file again and records trust only
      // when its digest is still the written one. Anything else (a pending, refused or uncertain write) leaves it to the trust window.
      const settled = new Set(result.filter(row => row.status === 'settled').map(row => row.path));
      let trusted = false;
      for (const change of props.initial.changes) { const digest = trustedOnApply(change);
        if (digest && settled.has(change.path)) trusted = (await props.port.trust(digest).catch(() => null))?.status === 'ready' || trusted; }
      done({ files: result, trusted });
    } catch (error) { done(null, error); }
  };
  const body = props.initial.changes.flatMap(change => { const digest = trustedOnApply(change);
    return [change.path, ...(digest ? [fillTemplate(props.labels.trustOnApply, { path: change.path, digest })] : []), ...humanRecordText(change.append).split('\n')]; });
  if (closed !== null) return <Text>{closed}</Text>;
  return <DecisionArmLabelsContext.Provider value={props.labels.decisionArm}><WindowStackProvider><InstructionChoiceWindow title={props.labels.initTitle}
    labels={props.labels} choices={applying ? [] : [props.labels.cancel, props.labels.confirm]} body={body} onChoice={index => { void onChoice(index); }}
    initial={1} /></WindowStackProvider></DecisionArmLabelsContext.Provider>; // walk A6 7: the person chose to set up instructions, so Confirm is highlighted
}

export async function instructionInitCommand(argv: readonly string[], context: { readonly root?: string; readonly env?: NodeJS.ProcessEnv; readonly stdout?: OutputSink;
  readonly stderr?: OutputSink; readonly locale?: Locale; readonly onLocale?: (locale: Locale) => void; readonly openProjectInstructions?: (root: string, options: ConfigLoadOptions) => Promise<ProjectInstructionPort>;
  /** The written line goes here instead of the terminal (onboarding: the workline says it; the screen the cards drew on is left behind). */
  readonly written?: (line: string) => void }) {
  let previewOnly = false, language: string | undefined;
  for (let index = 1; index < argv.length; index++) {
    if (argv[index] === '--preview' && !previewOnly) previewOnly = true;
    else if (argv[index] === '--lang' && language === undefined) { language = argv[++index]; if (!language) throw ErrorRegistry.createError('CLI_USAGE'); }
    else if (argv[index] !== '--no-color') throw ErrorRegistry.createError('CLI_USAGE');
  }
  if (!context.openProjectInstructions) throw ErrorRegistry.createError('CLI_USAGE');
  const locale = resolveLocale(language, context.env, context.locale), labels = projectInstructionLabels(locale); context.onLocale?.(locale);
  const port = await context.openProjectInstructions(context.root ?? process.cwd(), { env: context.env ?? process.env });
  const skeleton = projectSkeleton(locale), preview = await port.preview([], skeleton);
  const stdout = (context.stdout ?? process.stdout) as NodeJS.WriteStream;
  if (previewOnly) { emit({ schemaVersion: preview.schemaVersion, digest: preview.digest, changes: preview.changes.map(change => ({ path: change.path, append: humanRecordText(change.append) })), bridges: preview.bridges }, { stdout, json: true }); return; }
  if (!process.stdin.isTTY || !stdout.isTTY || typeof process.stdin.setRawMode !== 'function' || context.env?.['TERM'] === 'dumb') throw ErrorRegistry.createError('TERMINAL_TTY_REQUIRED');
  let result: unknown = null, failure: unknown;
  const env = context.env ?? process.env;
  const presentation = await loadConfigTerminalLaunch(context.root ?? process.cwd(), { env }).catch(() => null);
  const setting = TERMINAL_THEME_SETTINGS.find(value => value === presentation?.terminal['theme']) ?? TERMINAL_THEME_SETTINGS[0];
  const theme = { setting, capability: colorCapability({ env, isTTY: true, argv }), colorfgbg: env['COLORFGBG'] };
  await runTerminalHost({ palette: terminalPalette(setting, theme.capability, theme.colorfgbg), theme, stdout, stdin: process.stdin, clearScreen: false, fullscreen: false,
    view: () => <InstructionInitWindow port={port} initial={preview} labels={labels} skeleton={skeleton} finish={(value, error) => { result = value; failure = error; }} /> });
  if (failure) throw failure;
  if (!result) return;
  // Walk A6 7: one result line names what was written and whether it is model context now.
  const { files, trusted } = result as { files: readonly Readonly<{ path: string }>[]; trusted: boolean }, paths = files.map(file => file.path).join(', ');
  const line = paths ? fillTemplate(trusted ? labels.writtenTrusted : labels.written, { files: paths }) : labels.done;
  if (context.written) context.written(line); else emit(result, { stdout, render: () => line });
}
