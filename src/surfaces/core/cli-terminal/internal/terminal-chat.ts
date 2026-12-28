import type { PanelTurnBinding } from '#surfaces/core/terminal-kit/index.js';
import type { ModelReference, PermissionModeChange, PermissionModeCommand, PermissionModeQuery, PermissionModeView, ScratchClearance, ScratchQuery,
  ScratchView } from '#domain/index.js';
import type { ConfigLoadOptions, DeckentError, Locale } from '#platform/index.js';
import type { AgentChatMessage, TurnDelta, WorklineMentionAttachment } from '#surfaces/core/terminal/index.js';

type TerminalChatMessage = Readonly<{ role: 'system' | 'user' | 'assistant'; content: string }>;
export type TerminalChatPlanView = Readonly<{
  schemaVersion: 1;
  status: 'ready' | 'not-configured' | 'model-not-declared';
  reference: ModelReference | null;
  /** T4-B D1: which setting chose the model (`project`, `user-default`, `user`); absent from an older host. */
  source?: 'session' | 'project' | 'user-default' | 'user' | 'connected' | null; skippedDefault?: ModelReference; // BeUser M-08: a default not declared here
  catalogRevision: string | null;
  maxCompletionTokens: number | null;
  historyMessages: number | null;
  tools?: 'available' | 'none' | 'unknown' | 'unverified';
  /** NF-7: the last tool verification's time when only its age made `tools` unverified. */
  toolsVerifiedAtMs?: number;
  governedUse?: 'outside-installation';
  toolsDiagnostic?: DeckentError;
}>;

export type TerminalChatTurnResult = Readonly<{ text: string; truncated: boolean }>;
/** One governed invocation per turn in the caller's scope. A text-only host result carries no truncation signal. */
export type TerminalChatTurnHandler = (
  root: string,
  input: Readonly<{ scopeId: string; messages: readonly TerminalChatMessage[] }>,
  options: ConfigLoadOptions,
  signal?: AbortSignal,
) => Promise<TerminalChatTurnResult | string>;

/**
 * Streamed agent turn (runtime `chatTurn`, T-L3): deltas in order (tool lines and history messages included), exactly one `done`
 * last. Aborting the signal or leaving the loop early cancels the turn. `reasoning: 'off'` asks for no model thinking (v16); `reference` is the
 * session's pinned model (v23); `language` is the session's language (v32).
 */
export type TerminalChatStreamHandler = (
  root: string,
  input: Readonly<{ scopeId: string; messages: readonly AgentChatMessage[]; continuation?: true; reasoning?: 'off'; sessionId?: string; fullAccess?: true; reference?: ModelReference;
    language?: Locale; onTurnBound?: (binding: PanelTurnBinding) => void }>,
  options: ConfigLoadOptions,
  signal?: AbortSignal,
) => AsyncIterable<TurnDelta>;

export type TerminalChatPlanHandler = (root: string, options: ConfigLoadOptions, scopeId?: string) => Promise<TerminalChatPlanView>;
/** Composer `@file` candidates (runtime v15 `findWorkspaceFiles`): paths the service's scoped read port lists for the query. */
export type TerminalMentionFindHandler = (root: string, input: Readonly<{ scopeId: string; query: string }>, options: ConfigLoadOptions,
  signal?: AbortSignal) => Promise<readonly string[]>;
/** Attaches a line's `@path` mentions through the service (v15 `attachWorkspaceFile`): the message to send and one note per path. */
export type TerminalMentionAttachHandler = (root: string, input: Readonly<{ scopeId: string; text: string; paths: readonly string[] }>,
  options: ConfigLoadOptions, signal?: AbortSignal) => Promise<WorklineMentionAttachment>;
/** The caller's own permission mode (runtime v15 `inspectPermissionMode`, T-L4 slice 4c). */
export type TerminalPermissionModeInspectHandler = (root: string, input: PermissionModeQuery, options: ConfigLoadOptions, signal?: AbortSignal) => Promise<PermissionModeView>;
/** Sets the caller's own mode (v15 `setPermissionMode`), conditional on the revision read; the service writes, never the terminal. */
export type TerminalPermissionModeSetHandler = (root: string, input: PermissionModeCommand, options: ConfigLoadOptions) => Promise<PermissionModeChange>;
/** The caller's own scratch area of one conversation (v16 `inspectScratch` / `clearScratch`, SCR-A); the service reads and deletes, never the terminal. */
export type TerminalScratchInspectHandler = (root: string, input: ScratchQuery, options: ConfigLoadOptions, signal?: AbortSignal) => Promise<ScratchView>;
export type TerminalScratchClearHandler = (root: string, input: ScratchQuery, options: ConfigLoadOptions) => Promise<ScratchClearance>;
