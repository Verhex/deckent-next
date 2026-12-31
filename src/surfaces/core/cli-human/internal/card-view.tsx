import { useEffect, useRef, useState } from 'react';
import { Text, useApp, type Key } from 'ink';
import { colorCapability, loadConfigTerminalLaunch, t, terminalSafeText, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { terminalPalette, TERMINAL_THEME_SETTINGS } from '#surfaces/core/terminal-kit/index.js';
import { humanRecordText, prefersAsciiGlyphs, projectHumanText, span } from '#surfaces/core/terminal-render/index.js';
import { CardCopyContext, DecisionArmLabelsContext, QuestionRows, Window, WindowStackProvider, WINDOW_PRIORITY, explicitDecisionStep, questionGuard, questionStep, type QuestionState } from '#surfaces/core/terminal-window/index.js';
import { openTerminalHost, streamCardCopy } from '#surfaces/core/terminal-host/index.js';
import { decisionArmLabels, cardCopyLabels, type CliCardRequest } from './card.js';

/** The card body: the terminal's bounded window and question rows, answered once; Esc, Ctrl+C or the window's close give no answer. */
function CliCard({ request, hints, locale, known, finish }: { readonly request: CliCardRequest; readonly hints: string; readonly locale: Locale; readonly known?: KnownSecretSnapshot | undefined;
  readonly finish: (id: string | null) => void }) {
  const { exit } = useApp(), done = useRef(false);
  const [state, setState] = useState<QuestionState>({ at: request.options.findIndex(option => option.id === request.initial), ticked: [] });
  const [diff, showDiff] = useState(false);
  const current = useRef(state); current.current = state;
  // Walk B6 F3: an answered card leaves one line (title and answer) instead of its options with a stale cursor; it exits after that frame is drawn.
  const [closed, close] = useState<string | null>(null);
  useEffect(() => { if (closed !== null) exit(); }, [closed]);
  const answer = (id: string | null) => {
    if (done.current) return; done.current = true; finish(id);
    const title = humanRecordText(request.title, known), label = id === null ? undefined : options.find(option => option.id === id)?.label;
    close(label === undefined ? t('cli.human.card.unanswered', { title }, locale) : t('cli.human.card.answered', { title, answer: label }, locale));
  };
  // J2e (lead, C-APPROVE note): option labels are drawn through the terminal-safe text rule like the title and body, so a label built from a stored
  // record (a server, Run or approval name) can never carry a control sequence onto the person's terminal, whatever the caller did.
  const options = request.options.map(option => ({ ...option, label: request.explicitDecision ? humanRecordText(option.label, known) : terminalSafeText(option.label) }));
  const body = (diff ? request.diffBody ?? [] : request.body ?? []).flatMap(line => {
    if (!request.markHiddenBody && !diff) return [{ spans: [span(humanRecordText(line, known))], exact: request.exactBody === true }];
    const { spans, hiddenCount } = projectHumanText(line, 'exact', known);
    return [{ spans, exact: true }, ...(hiddenCount ? [{ spans: [span(t('terminal.safety.hiddenCount', { count: hiddenCount }, locale), { role: 'warning' })], exact: false }] : [])];
  });
  const review = !diff && (request.reviewToEnd || request.explicitDecision);
  const guard = questionGuard(options, state);
  const answers = diff ? null : request.explicitDecision ? (input: string, key: Key) => { const step = explicitDecisionStep(options, input, key); return step.kind === 'submit' && (request.recordNo || step.ids[0] !== options.find(option => option.role === 'no')?.id); } : guard.answers;
  const choices = (atEnd?: boolean) => review && !atEnd
    ? options.map(option => option.role === 'yes' || request.recordNo && option.role === 'no' ? { ...option, disabled: true } : option) : options;
  if (closed !== null) return <Text>{closed}</Text>;
  return <Window key={diff ? 'diff' : 'card'} title={[span(humanRecordText(request.title, known))]} body={body} notice={request.notice}
    letterKeys={diff ? '' : request.explicitDecision ? (request.diffBody ? 'ynd' : 'yn') : guard.letterKeys}
    inputRevision={diff ? 1 : 0} hints={diff ? t('cli.task.deliver.diffBack', {}, locale) : request.hints === undefined ? hints : humanRecordText(hints, known)} position="{from}-{to}/{total}" decision priority={WINDOW_PRIORITY.approval} footerRows={request.explicitDecision ? 0 : request.options.length}
    scrollHint={diff ? t('onboarding.session.scroll', {}, locale) : undefined}
    navigationOnly={request.navigationOnly === true && !review && !options.some(option => option.role)} selection={guard.selection} answers={answers} nonCommit={(input, key) => !request.recordNo && guard.nonCommit(input, key) || Boolean(request.diffBody && input === 'd')}
    footer={owns => request.explicitDecision ? null : <QuestionRows kind="single" options={options} state={state} focused={owns} />} onClose={() => answer(null)}
    onInput={(input, key, meta) => {
      // A burst read (several key events at once) is never an answer, as on the terminal's decision cards.
      if (done.current || meta?.burst) return true;
      if (key.ctrl && (input === 'd' || input === '\u0004')) { answer(null); return true; }
      if (review && key.end) return true;
      if (request.explicitDecision) {
        if (diff) {
          if (key.escape) { showDiff(false); return true; }
          if (key.ctrl && input === 'c') { answer(null); return true; }
          return !(key.upArrow || key.downArrow || key.pageUp || key.pageDown || key.home || key.end);
        }
        if (request.diffBody && input === 'd' && !key.ctrl && !key.meta) { showDiff(true); return true; }
        const step = explicitDecisionStep(choices(meta?.atEnd), input, key);
        if (step.kind === 'submit' || step.kind === 'cancel') { answer(step.kind === 'submit' ? step.ids[0] ?? null : null); return true; }
        return !(key.upArrow || key.downArrow || key.pageUp || key.pageDown || key.home || key.end);
      }
      const step = questionStep('single', choices(meta?.atEnd && state === current.current), current.current, input, key);
      if (step.kind === 'move') { current.current = step.state; setState(step.state); return true; }
      if (step.kind === 'submit' || step.kind === 'cancel') { answer(step.kind === 'submit' ? step.ids[0] ?? null : null); return true; }
      return step.kind === 'unavailable' || key.tab;
    }} />;
}

export async function mountCliCard(request: CliCardRequest, io: Readonly<{ stdin: NodeJS.ReadStream; stdout: NodeJS.WriteStream; env: NodeJS.ProcessEnv;
  root?: string; locale: Locale; hints: string; signal?: AbortSignal; known?: KnownSecretSnapshot }>): Promise<string | null> {
  let chosen: string | null = null, ended = false;
  // An abort event fires once: a signal already aborted at mount is never heard by a later listener, so exit before drawing (Astra 2661 P2).
  if (io.signal?.aborted || io.stdin.readableEnded || io.stdin.destroyed) return null;
  const presentation = await loadConfigTerminalLaunch(io.root ?? process.cwd(), { env: io.env }).catch(() => null);
  if (io.signal?.aborted || io.stdin.readableEnded || io.stdin.destroyed) return null;
  const setting = TERMINAL_THEME_SETTINGS.find(value => value === presentation?.terminal['theme']) ?? TERMINAL_THEME_SETTINGS[0];
  const theme = { setting, capability: colorCapability({ env: io.env, isTTY: true, argv: process.argv }), colorfgbg: io.env['COLORFGBG'] };
  const host = await openTerminalHost({ palette: terminalPalette(setting, theme.capability, theme.colorfgbg), theme, stdout: io.stdout, stdin: io.stdin,
    ...(io.signal ? { signal: io.signal } : {}), ascii: prefersAsciiGlyphs(io.env), clearScreen: false, fullscreen: false,
    view: () => <CardCopyContext.Provider value={streamCardCopy(io.stdout, cardCopyLabels(io.locale), io.env)}>
      <DecisionArmLabelsContext.Provider value={decisionArmLabels(io.locale)}><WindowStackProvider><CliCard request={request} hints={io.hints} locale={io.locale} known={io.known} finish={id => { chosen = id; }} /></WindowStackProvider></DecisionArmLabelsContext.Provider>
    </CardCopyContext.Provider> });
  const eof = () => { ended = true; chosen = null; void host.close(); };
  io.stdin.once('end', eof); io.stdin.once('close', eof);
  if (io.stdin.readableEnded || io.stdin.destroyed) eof();
  try { await host.wait(); } finally { io.stdin.off('end', eof); io.stdin.off('close', eof); await host.close(); }
  return io.signal?.aborted || ended ? null : chosen;
}
