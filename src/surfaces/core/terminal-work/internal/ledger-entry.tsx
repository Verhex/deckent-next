import { runProgressionLines } from '#surfaces/core/recovery-text/index.js';
import { Box, Text } from 'ink';
import { useWorklinePalette } from '#surfaces/core/terminal-kit-ink/index.js';
import { type LedgerBuffer, type LedgerRow, type WorkLedgerEntry, fillTemplate, formatRunCardLines, formatWorkerCardLines, formatWorkerLine, type WorkerLineLabels } from '#surfaces/core/terminal-ledger/index.js';
import { projectSummaryText, AssistantUnitRow, HumanTextRow, useHumanTextSecrets, useRenderGlyphs, type AssistantRenderLabels, type ToolGroupView } from '#surfaces/core/terminal-render-ink/index.js';
import { SYSTEM_SUMMARY_ENTRY_ID, SystemSummaryLine } from '#surfaces/core/terminal-window/index.js';
import type { Locale } from '#platform/index.js';
export interface LedgerEntryLabels {
  readonly locale?: Locale;
  /** The system summary line's label (`terminal.info.systemLabel`). */
  readonly system?: string | undefined;
  readonly runCard: string;
  readonly workerCard: string;
  readonly chatUser: string;
  readonly chatAssistant: string;
  /** When present, worker cards carry the live activity line reported by the worker (as of the observation). */
  readonly workerLine?: WorkerLineLabels;
  readonly render: AssistantRenderLabels;
}
/** A finished agent tool call or a settled read group (alpha.59 L6): one step of the turn (TERM-POLISH spacing). */
export function isToolStep(entry: WorkLedgerEntry | undefined): boolean {
  return entry?.kind === 'chat' && entry.role === 'assistant' && (entry.assistant?.kind === 'tool' || entry.assistant?.kind === 'tool-group');
}

/**
 * The one spacing rule of the conversation (TERM-POLISH, owner 2026-10-20): a row gets one blank line above it when it is a tool step or
 * follows one, so a tool step stands apart from the answer text before and after it and from the next tool step. Markdown units carry
 * their block/paragraph boundary from the segmenter. T1 (alpha.54): the person's own message also gets a blank line above it when anything
 * precedes it, so a new prompt stands apart from the answer before it. The live region applies the same rule (`AssistantLive` `spaceBefore`), so a row landing never jumps.
 */
export function stepSpaceBefore(previous: WorkLedgerEntry | undefined, entry: WorkLedgerEntry): boolean {
  // Tema L6 §4.2: an answer's footer has no margin of its own; what follows it (a system line, the next prompt) gets the one blank line.
  const footer = previous?.kind === 'chat' && previous.assistant?.kind === 'footer';
  return previous !== undefined && (isToolStep(entry) || isToolStep(previous) || footer || (entry.kind === 'chat' && (entry.role === 'user' ||
    (entry.role === 'assistant' && entry.assistant !== undefined && 'spaceBefore' in entry.assistant && entry.assistant.spaceBefore === true))));
}

/** `stepSpaceBefore` for a buffered row: its neighbour from the kept history, else the bounded tail; none after `/clear`. */
export function rowSpaceBefore(buffer: LedgerBuffer, row: LedgerRow): boolean {
  const first = buffer.history[0]?.seq, kept = first !== undefined && row.seq > first ? buffer.history[row.seq - 1 - first] : undefined;
  const index = buffer.tail.length - 1 - (buffer.nextSeq - row.seq);
  return stepSpaceBefore(kept?.seq === row.seq - 1 ? kept.entry : index >= 0 ? buffer.tail[index] : undefined, row.entry);
}

/** One finished conversation row; `spaceBefore` (from `stepSpaceBefore`) puts the blank line above it; `groupView`: how a read group shows. */
export function LedgerEntryRow({ entry, labels, spaceBefore = false, groupView }: { readonly entry: WorkLedgerEntry; readonly labels: LedgerEntryLabels; readonly spaceBefore?: boolean;
  readonly groupView?: ToolGroupView }) {
  const body = <LedgerEntryBody entry={entry} labels={labels} {...(groupView ? { groupView } : {})} />;
  return spaceBefore ? <Box flexDirection="column" marginTop={1}>{body}</Box> : body;
}

function LedgerEntryBody({ entry, labels, groupView }: { readonly entry: WorkLedgerEntry; readonly labels: LedgerEntryLabels; readonly groupView?: ToolGroupView }) {
  const ink = useWorklinePalette(), glyphs = useRenderGlyphs(), known = useHumanTextSecrets();
  if (entry.kind === 'chat' && entry.role === 'assistant') {
    // A row without a unit is a complete reply: one lead unit rendered as markdown.
    return <AssistantUnitRow unit={entry.assistant ?? { kind: 'text', markdown: entry.text, lead: true }} labels={labels.render} {...(groupView ? { groupView } : {})} />;
  }
  if (entry.kind === 'chat' && entry.role === 'user') {
    // T2 T-READABLE (owner choice): a thin rail on the left, the person's label on the first line, their text in the terminal's own
    // foreground. The label carries the meaning without colour (NO_COLOR keeps "You"/"Sen" and the rail).
    return (
      <Box flexDirection="column" borderStyle={glyphs.ascii ? 'classic' : 'single'} borderTop={false} borderRight={false} borderBottom={false}
        {...(ink.userBar.color ? { borderLeftColor: ink.userBar.color } : {})} paddingLeft={1}>
        <Text {...ink.userLabel}>{labels.chatUser}</Text>
        <HumanTextRow text={entry.text} style={{}} hiddenLabel={labels.render.hiddenCount} inline />
      </Box>
    );
  }
  if (entry.kind === 'chat') {
    return <HumanTextRow text={entry.text} prefix={`${labels.chatAssistant}: `} style={ink.assistant} hiddenLabel={labels.render.hiddenCount} inline />;
  }
  // SLASH-WINDOWS: the one render point of the system summary line (secret-projected like every human text row).
  if (entry.kind === 'notice' && entry.id === SYSTEM_SUMMARY_ENTRY_ID) {
    const text = projectSummaryText(entry.text, entry.workTitle, known);
    return <SystemSummaryLine text={text} identity={entry.identity} label={labels.system ?? 'deckent'} tone={entry.level} />;
  }
  if (entry.kind === 'notice') {
    const levelWords = labels.workerLine?.card?.notice?.[entry.level];
    return <HumanTextRow work={entry.id === 'agent-work'} text={levelWords ? fillTemplate(levelWords, { text: entry.text }) : entry.text} style={entry.level === 'error' ? ink.error : entry.level === 'warning' ? ink.warning : ink.muted}
      hiddenLabel={labels.render.hiddenCount} />;
  }
  if (entry.kind === 'run') {
    // Words come from the card labels (catalog); without them the card shows its data only.
    const [head, revision, phases] = labels.workerLine?.card ? formatRunCardLines(entry, labels.workerLine.card) : [`${entry.runId} · ${entry.scopeId}`, `${entry.revision}`, entry.taskPhases];
    return (
      <Box flexDirection="column" borderStyle="single" {...(ink.accent.color ? { borderColor: ink.accent.color } : {})} paddingX={1}>
        <Text {...ink.accent}>{labels.runCard}</Text>
        <Text {...ink.muted}>{head}</Text>
        <Text>{revision}</Text>
        <Text {...ink.muted}>{phases}</Text>
        {runProgressionLines({ ...entry, state: entry.runState }, entry.progression, labels.locale ?? 'en').map((line, index) => <Text key={index}>{line}</Text>)}
      </Box>
    );
  }
  const live = entry.live && labels.workerLine ? formatWorkerLine(entry, labels.workerLine) : null;
  const [who, observed] = labels.workerLine ? formatWorkerCardLines(entry, labels.workerLine) : [`${entry.taskId} · ${entry.process}`, `${entry.provider} · ${entry.authority}`];
  return (
    <Box flexDirection="column" borderStyle="single" {...(ink.workerCard.color ? { borderColor: ink.workerCard.color } : {})} paddingX={1}>
      <Text {...ink.workerCard}>{labels.workerCard}</Text>
      <Text>{who}</Text>
      <Text {...ink.muted}>{observed}</Text>
      {live ? <Text {...(live.tone === 'error' ? ink.error : live.tone === 'muted' ? ink.muted : {})}>{live.text}</Text> : null}
    </Box>
  );
}
