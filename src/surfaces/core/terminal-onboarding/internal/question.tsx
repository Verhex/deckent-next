import { useEffect, useRef, useState } from 'react';
import { Box, Text, render, useInput, usePaste } from 'ink';
import { personAsked, t, terminalSafeText, type Locale } from '#platform/index.js';
import { cardCopyLabels, cliCardGate, type CliCardIo } from '#surfaces/core/cli-human/index.js';
import { welcomeInput } from './welcome-input.js';
import presentation from './presentation.json' with { type: 'json' };
import { fillTemplate, humanRecordText, truncateEnd, wrapCells, useSpinnerGlyph, useTerminalSize, TerminalSizeProvider } from '#surfaces/core/terminal-render-ink/index.js';
import { createWindowDrawing, DrawnText, useDrawnDecision, useRepeatGuard, WindowDrawingContext, cardCopyText, isCardCopyKey, type CardCopy } from '#surfaces/core/terminal-window/index.js';
import { streamCardCopy } from '#surfaces/core/terminal-host/index.js';
export type OnboardingQuestion = Readonly<{ title: string; body: readonly string[]; choices: readonly Readonly<{ id: string; label: string; disabled?: boolean; detail?: readonly string[] }>[];
  step: number; total: number; initial?: string | null; text?: boolean }>;
export type QuestionAnswer = Readonly<{ id: string; text?: string }>;
type CardWork = 'applying' | 'preparing';
/** `typed`: set only while cards open by themselves (the opening). Typing or a paste on such a card is the person's message, not an answer: the
 * card closes as `exit` (nothing deferred or applied) and every byte, its Enter too, goes back to the terminal for the composer. A card the
 * person opened (/setup) keeps the keys and says that typing is not possible there (owner 107). */
export type OnboardingCardIo = CliCardIo & Readonly<{ typed?: () => void }>;
/** The welcome and the opening's cards yield to typing; every onboarding card guards selection keys for `cardInputGuardMs` after it has drawn (owner 2026-11-02). */
type TypingYield = Readonly<{ typed(): void; answer: 'later' | 'exit' }>;
type CardGuard = Readonly<{ guardMs: number; openedAt(): number }>;
/** How long the copy result stays on the key line. */
const COPIED_MS = 4_000;
/** `finish` takes the one answer and says whether its apply now runs behind this card: the card then shows that it is applying and every key is
 * visibly not used (BeUser walk19R: never a silent drop, and never kept for the next card, which is another question). */
function OnboardingQuestionView({ question, locale, finish, copy = null, known, work = 'applying', yielding, guard }: { readonly question: OnboardingQuestion; readonly locale: Locale; readonly finish: (answer: QuestionAnswer) => boolean;
  readonly yielding?: TypingYield | undefined; readonly guard?: CardGuard | undefined;
  /** The process's known secrets: the Ctrl+Y copy passes the same record projection as every card's copy (`humanRecordText`). */ readonly known?: CliCardIo['known'];
  /** What the card says while that work runs: a write (`applying`) or a preview or check that writes nothing (`preparing`). */ readonly work?: CardWork;
  /** Ctrl+Y sends the step's title, body and visible option labels (never the typed text) through the host's clipboard writer; absent off a TTY. */ readonly copy?: CardCopy | null }) {
  const initial = question.initial === null ? -1 : Math.max(0, question.choices.findIndex(row => row.id === question.initial));
  const [at, select] = useState(initial), [text, setText] = useState(''), [empty, setEmpty] = useState(false), [bodyAt, scroll] = useState(0), done = useRef(false), busy = useRef(false);
  const [applying, setApplying] = useState(false), [refused, setRefused] = useState(false), [unavailable, setUnavailable] = useState(false), spinner = useSpinnerGlyph(applying);
  const ignoredTyping = useRef(false), [typingHint, setTypingHint] = useState(false);
  const size = useTerminalSize(), width = Math.max(8, size.columns - 4), height = Math.max(1, Math.min(question.choices.length || 1, Math.floor(size.rows / 3)));
  const available = size.rows - height - 9 - (question.text ? 3 : 0);
  const bodyHeight = Math.max(1, available), detail = question.choices[at]?.detail ?? [];
  const bodyLines = [...(unavailable ? [t('onboarding.session.unavailableChoice', {}, locale)] : question.body), ...detail].flatMap(line => line.split('\n')).flatMap(line => wrapCells(terminalSafeText(line), width)); // walk A4: a bullet never splits from its words
  const first = Math.min(bodyAt, Math.max(0, bodyLines.length - bodyHeight));
  const body = bodyLines.slice(first, first + bodyHeight), atEnd = first + body.length >= bodyLines.length;
  const { currentProof, report, proof } = useDrawnDecision({ content: JSON.stringify(bodyLines), selection: question.text ? text : at, subject: question, size, first, visible: body.length });
  const [revealed, setRevealed] = useState(false), [quick, setQuick] = useState(false), repeats = useRepeatGuard(question, proof);
  const send = (answer: QuestionAnswer) => { if (done.current) return; done.current = true; if (finish(answer)) { busy.current = true; setApplying(true); } };
  const yieldToTyping = () => { if (!done.current && yielding) { yielding.typed(); send({ id: yielding.answer }); } };
  const ignoreTyping = () => { ignoredTyping.current = true; setTypingHint(false); };
  const liveText = useRef('');
  const edit = (value: string) => { liveText.current = value.slice(0, 4096); setText(liveText.current); };
  usePaste(value => {
    repeats.cancel();
    if (!value) return;
    if (done.current) { if (busy.current) setRefused(true); return; }
    if (yielding) yieldToTyping();
    else if (question.text) edit(liveText.current + terminalSafeText(value));
    else ignoreTyping();
  });
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { if (copied === null) return undefined; const timer = setTimeout(() => setCopied(null), COPIED_MS); return () => clearTimeout(timer); }, [copied]);
  const start = Math.max(0, at - height + 1);
  useInput((input, key) => {
    const repeated = repeats.pressed(input, key);
    setQuick(false);
    if (done.current) { if (busy.current) setRefused(true); return; }
    if (yielding && !key.ctrl && !key.meta && /[^\p{C}]/u.test(input)) { yieldToTyping(); return; }
    if (guard && (key.upArrow || key.downArrow || key.return) && performance.now() - guard.openedAt() < guard.guardMs) { if (key.return) repeats.took(); return; }
    if (!question.text && (input.length > 1 || (!key.ctrl && !key.meta && /[^\p{C}]/u.test(input)))) { if (!yielding) ignoreTyping(); return; }
    if (copy && isCardCopyKey(input, key)) {
      // Astra 2834 R1: file names and error messages reach this body unprojected; the copy redacts like the Window cards' copy (patterns + known values).
      const text = humanRecordText(cardCopyText([{ text: question.title }], question.body.map(text => ({ spans: [{ text }] })),
        question.text ? [] : question.choices.slice(start, start + height).flatMap(row => [row.label, ...(row.detail ?? [])])), known), result = copy.write(text);
      setCopied(result.ok ? fillTemplate(copy.labels.sent, { count: [...text].length }) : result.reason === 'too-large' ? fillTemplate(copy.labels.tooLarge, { bytes: result.bytes, max: copy.maxBytes }) : copy.labels.unavailable);
      return;
    }
    if (key.return && (key.ctrl || key.meta || key.shift)) return; // a new line never answers a card (Shift+Enter too, as on every Window)
    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) { ignoredTyping.current = false; setTypingHint(false); }
    if (key.return && ignoredTyping.current) { ignoredTyping.current = false; setTypingHint(true); return; }
    if (key.escape) { send({ id: 'later' }); return; }
    if (key.ctrl && input === 'c') { send({ id: 'exit' }); return; }
    if (key.pageUp || key.pageDown || key.upArrow || key.downArrow) setRevealed(false);
    if (key.pageUp) { scroll(Math.max(0, first - bodyHeight)); return; }
    if (key.pageDown) { scroll(value => Math.min(Math.max(0, bodyLines.length - bodyHeight), value + bodyHeight)); return; }
    if (key.upArrow || key.downArrow) { select(value => key.upArrow ? Math.max(0, value - 1) : Math.min(question.choices.length - 1, value + 1)); setUnavailable(false); scroll(0); }
    else if (key.return) {
      const id = question.choices[at]?.id;
      // The window's rule: Enter before the end shows the next page and answers nothing; a later, separate press answers.
      if (repeated) { setQuick(true); return; }
      if (id !== 'later' && id !== 'exit') {
        if (!atEnd) { repeats.took(); setRevealed(true); scroll(first + bodyHeight); return; }
        if (!currentProof()) { setQuick(true); return; }
      }
      const confirm = () => {
        if (question.text) { if (text !== liveText.current) return; if (text.trim()) { repeats.took(); send({ id: 'submit', text: text.trim() }); } else setEmpty(true); }
        else if (question.choices[at] && !question.choices[at]!.disabled) { repeats.took(); send({ id: question.choices[at]!.id }); }
        else if (question.choices[at]?.disabled && detail.length) { setUnavailable(true); scroll(0); }
      };
      if (repeats.defer(() => { if (!done.current && (id === 'later' || id === 'exit' || currentProof())) confirm(); })) return;
      confirm();
    } else if (question.text && (key.backspace || key.delete)) edit(Array.from(liveText.current).slice(0, -1).join(''));
    else if (question.text && !key.ctrl && !key.meta && !input.includes('\u001b')) edit(liveText.current + terminalSafeText(input));
  });
  if (available < 1) return <Text>{t('terminal.decision.resize', {}, locale)}</Text>;
  const lock = atEnd ? null : t('terminal.decision.locked', {}, locale);
  const scrollHint = lock ? revealed ? t('terminal.decision.more', {}, locale) : t('coding.verification.scroll', {}, locale) : revealed ? t('onboarding.session.revealed', {}, locale) : bodyLines.length > bodyHeight ? t('onboarding.session.scroll', {}, locale) : ' ';
  return <Box flexDirection="column" paddingX={1} paddingY={1}>
    {question.step > 0 && <Text>{t('onboarding.session.step', { n: question.step, total: question.total }, locale)}</Text>}
    <Text> </Text><Text bold>{terminalSafeText(question.title)}</Text><Text> </Text>
    {body.map((line, index) => <Text key={index}>{truncateEnd(terminalSafeText(line), width, '…')}</Text>)}
    <DrawnText text={scrollHint} onDrawn={report}><Text>{scrollHint}</Text></DrawnText>
    {question.text ? <Box flexDirection="column">
      <Box borderStyle="single" paddingX={1}><Text>{'> '}{truncateEnd(text || t('onboarding.firstTask.freeText', {}, locale), Math.max(1, width - 6), '…')}{text ? '|' : ''}</Text></Box>
      <Text>{empty && !text.trim() ? t('onboarding.firstTask.empty', {}, locale) : ' '}</Text>
    </Box>
      : question.choices.slice(start, start + height).map((row, index) => { const locked = lock && !row.disabled && row.id !== 'later' && row.id !== 'exit';
        return <Text key={row.id} dimColor={Boolean(locked)}>{at === start + index ? '> ' : '  '}{truncateEnd(`${terminalSafeText(row.label)}${locked ? ` · ${lock}` : ''}`, width - 2, '…')}</Text>; })}
    <Text> </Text>{applying ? <Text>{spinner} {work === 'preparing' ? t('onboarding.session.preparing', {}, locale) : t('onboarding.session.applying', {}, locale)}{refused ? ` · ${t('onboarding.session.busyKey', {}, locale)}` : ''}</Text>
      : quick ? <Text>{t('terminal.decision.quick', {}, locale)}</Text>
      : typingHint ? <Text>{t('onboarding.session.typingIgnored', {}, locale)}</Text>
        : <Text>{t('onboarding.session.continue', {}, locale)} · {t('onboarding.session.later', {}, locale)}{copy ? ` · ${copied ?? copy.labels.hint}` : ''}</Text>}
  </Box>;
}
/**
 * A single input owner; unmounted before a foreground owner takes the real terminal. One live card region (walk19R): the card's frame is erased
 * when it closes, so the next card draws where it was instead of under it; what was on the terminal before the card stays. `apply` (optional)
 * runs a chosen answer (not Later or exit) while this card stays up and says it is applying; its failure rejects after the card is gone.
 */
export async function askOnboardingQuestion(question: OnboardingQuestion, io: OnboardingCardIo, apply?: (answer: QuestionAnswer) => Promise<void>, work: CardWork = 'applying', welcome?: Readonly<{ typed(): void }>): Promise<QuestionAnswer> {
  if (io.signal?.aborted) return { id: 'exit' };
  cliCardGate({ title: question.title, options: [{ id: 'later', label: '-' }] }, io);
  personAsked(); // this card is not a `Window`: whatever was selected before it is closed once, before it is drawn
  let answer: QuestionAnswer = { id: 'exit' }, applying = null as Promise<void> | null, settle = () => {};
  const answered = new Promise<void>(resolve => { settle = resolve; });
  const finish = (value: QuestionAnswer) => {
    answer = value;
    if (!apply || value.id === 'later' || value.id === 'exit') { settle(); return false; }
    applying = apply(value); applying.then(settle, settle);
    return true;
  };
  let openedAt = Infinity;
  const stdin = (io.stdin ?? process.stdin) as NodeJS.ReadStream, wrapped = !welcome && io.typed && !question.text ? welcomeInput(stdin) : null;
  const yielding: TypingYield | undefined = welcome ? { typed: welcome.typed, answer: 'later' } : wrapped ? { typed: () => { wrapped.typed(); io.typed?.(); }, answer: 'exit' } : undefined;
  const drawing = createWindowDrawing(), stdout = (io.stdout ?? process.stdout) as NodeJS.WriteStream;
  const view = render(<WindowDrawingContext.Provider value={drawing}><TerminalSizeProvider><OnboardingQuestionView question={question} locale={io.locale} finish={finish} work={work} known={io.known} yielding={yielding} guard={{ guardMs: presentation.cardInputGuardMs, openedAt: () => openedAt }}
    copy={streamCardCopy((io.stdout ?? process.stdout) as NodeJS.WriteStream, cardCopyLabels(io.locale), io.env ?? process.env)} /></TerminalSizeProvider></WindowDrawingContext.Provider>,
    { stdin: wrapped?.stdin ?? stdin, stdout, onRender: () => drawing.finish(stdout.isTTY && stdout.writable && !stdout.destroyed),
      interactive: true, patchConsole: false, exitOnCtrlC: false });
  void view.waitUntilRenderFlush().then(() => { openedAt = performance.now(); });
  // An abort closes an open question (exit); an apply already running is waited for, as before the card stayed up for it.
  const stop = () => { if (!applying) settle(); };
  io.signal?.addEventListener('abort', stop, { once: true });
  // A frame still queued by the renderer (the "applying" line of a short apply) is written first, so the erase takes it too.
  try { await Promise.race([answered, view.waitUntilExit()]); await view.waitUntilRenderFlush(); } finally { view.clear(); view.unmount(); io.signal?.removeEventListener('abort', stop); await wrapped?.close(); }
  if (applying) await applying;
  return answer;
}
