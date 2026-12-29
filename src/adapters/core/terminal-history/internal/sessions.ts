import { persistedString, ManagedFileError, redactBounded, redactForRecord, terminalSafeText, type KnownSecretSnapshot } from '#platform/index.js';
import { constants } from 'node:fs';
import { open, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { counterSchema, isAgentContextSummary, messageWithoutFileTokens, agentTurnMessageSchema, type AgentTurnMessage } from '#domain/index.js';
import titleLimits from './session-title-limits.json' with { type: 'json' };
import { sessionOriginMatches, writeSessionOrigin, type TerminalSessionFilter, type TerminalSessionOrigin } from './session-origin.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const TERMINAL_SESSION_LIMITS = Object.freeze({ maxSessions: 50, maxFileBytes: 16 * 1024 * 1024, previewChars: 120 });
const sessionIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
/** 267: the terminal's `@file` attachment message, the blocks it sent as their own user message just before the person's typed line. */
const attachmentMessageSchema = z.strictObject({ role: z.literal('user'), content: persistedString(z.string().min(1)), attachment: z.literal(true) });
const snapshotFields = { sessionId: sessionIdSchema, scopeId: persistedString(z.string().min(1).max(256)), updatedAtMs: counterSchema };
/** v1: wire messages only. v2 (267): a user message may carry the attachment mark. Every snapshot is written as v2, so an unmarked message is
 * always the person's whole text; the previous release does not list a v2 file (it keeps it). Only a v1 file is read with the shape before 267:
 * a user message with its typed text, then its file blocks, loads as the marked attachment message and the typed line after it. */
const snapshotSchema = z.discriminatedUnion('schemaVersion', [
  z.strictObject({ schemaVersion: z.literal(1), ...snapshotFields, messages: z.array(agentTurnMessageSchema).max(100_000) }),
  z.strictObject({ schemaVersion: z.literal(2), ...snapshotFields, messages: z.array(z.union([agentTurnMessageSchema, attachmentMessageSchema])).max(100_000) })]);
type TerminalSessionMessage = AgentTurnMessage | z.infer<typeof attachmentMessageSchema>;
const marked = (message: TerminalSessionMessage) => 'attachment' in message && message.attachment === true;
const LEGACY_ATTACHED = '\n\n--- attached file ';
/** The v1 read boundary: a combined message from before 267 becomes the pair a current turn sends (its trailing session note stays with the files). */
const legacyPair = (message: AgentTurnMessage): TerminalSessionMessage[] => {
  const at = message.role === 'user' ? message.content.indexOf(LEGACY_ATTACHED) : -1;
  return at <= 0 ? [message] : [{ role: 'user', content: message.content.slice(at + 2), attachment: true }, { role: 'user', content: message.content.slice(0, at) }];
};
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type TerminalSessionSnapshot = z.infer<typeof snapshotSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface TerminalSessionSummary {
  readonly sessionId: string; readonly updatedAtMs: number; readonly messages: number; readonly preview: string;
  /** The name the person gave with `/rename` (T5); absent: the picker shows the first message. */
  readonly title?: string;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface TerminalSessionStore {
  /** The store writes snapshot v2; a version the caller names is not used. */
  save(snapshot: Readonly<{ schemaVersion?: 1 | 2; sessionId: string; scopeId: string; updatedAtMs: number; messages: readonly TerminalSessionMessage[] }>, origin?: TerminalSessionOrigin): Promise<void>;
  /** Newest first, only this scope's sessions. */
  list(scopeId: string, filter?: TerminalSessionFilter): Promise<readonly TerminalSessionSummary[]>;
  load(scopeId: string, sessionId: string): Promise<readonly TerminalSessionMessage[] | null>;
  /** Names one saved session of this scope; false when no such snapshot exists (nothing is written then). A title is display text, never authority. */
  rename(scopeId: string, sessionId: string, title: string): Promise<boolean>;
}
const TITLE_SUFFIX = '.title';

// Known secret shapes and control characters only; the text is never shortened here (the store bounds the file instead).
const scrub = (text: string) => redactBounded(text);
/** One line, control characters and known secret shapes out, bounded; empty means "no usable title". */
const cleanTitle = (text: string) => terminalSafeText(scrub(text)).replace(/\s+/g, ' ').trim().slice(0, titleLimits.titleChars);
const redacted = (message: TerminalSessionMessage): TerminalSessionMessage => message.role === 'assistant'
  ? { ...message, content: scrub(message.content), toolCalls: message.toolCalls.map(call => ({ ...call, argumentsJson: scrub(call.argumentsJson) })) }
  : { ...message, content: scrub(message.content) };

/**
 * Private per-project conversation snapshots (T-L5c, Jev 9ae569b1): one file per session holding the whole current history
 * (system prompt excluded), rewritten atomically after every turn — a compaction simply rewrites it, so a resumed session can
 * never carry pre-compaction messages twice (legacy defect). Owner-only (0600, no-follow), known secret shapes redacted before
 * writing, bounded in count (oldest removed) and size. Snapshots are context for a later turn, never authority.
 */
export function openTerminalSessionStore(directory: string, limits = TERMINAL_SESSION_LIMITS, displaySecrets?: KnownSecretSnapshot): TerminalSessionStore {
  if (process.platform === 'win32' || !constants.O_NOFOLLOW) throw new ManagedFileError('MANAGED_FILE_UNSUPPORTED');
  const pathOf = (sessionId: string) => join(directory, `${sessionIdSchema.parse(sessionId)}.json`);
  const read = async (path: string): Promise<TerminalSessionSnapshot | null> => {
    let handle;
    try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limits.maxFileBytes) return null;
      const parsed = snapshotSchema.safeParse(JSON.parse(await handle.readFile({ encoding: 'utf8' })));
      if (!parsed.success) return null;
      // REV-376: a saved conversation is redacted, so what it shows of a file never lets the model replace the file; also for files written before the save dropped tokens.
      const messages = (parsed.data.schemaVersion === 1 ? parsed.data.messages.flatMap(legacyPair) : parsed.data.messages).map(message => messageWithoutFileTokens(message));
      return { ...parsed.data, schemaVersion: 2, messages };
    } catch { return null; } finally { await handle.close(); }
  };
  const titlePath = (sessionId: string) => `${pathOf(sessionId)}${TITLE_SUFFIX}`;
  // The title is a sidecar next to the snapshot, so the snapshot file keeps the shape the previous release reads (its listing only looks at `*.json`).
  const readTitle = async (sessionId: string): Promise<string | undefined> => {
    let handle;
    try { handle = await open(titlePath(sessionId), constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return undefined; }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > titleLimits.titleFileMaxBytes) return undefined;
      const text = cleanTitle(await handle.readFile({ encoding: 'utf8' }));
      return text || undefined;
    } catch { return undefined; } finally { await handle.close(); }
  };
  const all = async (): Promise<TerminalSessionSnapshot[]> => {
    let names: string[];
    try { names = (await readdir(directory)).filter(name => name.endsWith('.json')); } catch { return []; }
    const snapshots = await Promise.all(names.map(name => read(join(directory, name))));
    return snapshots.filter((value): value is TerminalSessionSnapshot => value !== null).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  };
  const store: TerminalSessionStore = {
    async save(input, origin) {
      // An oversized history is refused before any redaction work (redaction never grows text beyond a small constant).
      if (Buffer.byteLength(JSON.stringify(input.messages), 'utf8') > limits.maxFileBytes) throw new RangeError('TERMINAL_SESSION_TOO_LARGE');
      const messages = input.messages.filter(message => message.role !== 'system' && (message.role !== 'assistant' || message.content.trim() || message.toolCalls.length)).map(message => messageWithoutFileTokens(redacted(message)));
      const snapshot = snapshotSchema.parse({ ...input, schemaVersion: 2, messages });
      const body = JSON.stringify(snapshot);
      if (Buffer.byteLength(body, 'utf8') > limits.maxFileBytes) throw new RangeError('TERMINAL_SESSION_TOO_LARGE');
      const target = pathOf(snapshot.sessionId), temporary = `${target}.${process.pid}.tmp`;
      if (origin && !(await read(target))) await writeSessionOrigin(`${target}${titleLimits.originSuffix}`, origin);
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, target);
      // The cap is per scope: only this scope's readable snapshots are ever pruned.
      const kept = (await all()).filter(other => other.scopeId === snapshot.scopeId);
      await Promise.all(kept.slice(limits.maxSessions).flatMap(old => [unlink(pathOf(old.sessionId)), unlink(titlePath(old.sessionId)), unlink(`${pathOf(old.sessionId)}${titleLimits.originSuffix}`)].map(removal => removal.catch(() => undefined))));
    },
    async list(scopeId, filter) {
      const scoped = (await all()).filter(snapshot => snapshot.scopeId === scopeId);
      const matches = await Promise.all(scoped.map(snapshot => sessionOriginMatches(pathOf(snapshot.sessionId), filter)));
      const own = scoped.filter((_, index) => matches[index]);
      const titles = await Promise.all(own.map(snapshot => readTitle(snapshot.sessionId)));
      return Object.freeze(own.map((snapshot, index) => {
        const first = snapshot.messages.find(message => message.role === 'user' && !marked(message) && !isAgentContextSummary(message.content)), title = titles[index];
        return Object.freeze({ sessionId: snapshot.sessionId, updatedAtMs: snapshot.updatedAtMs, messages: snapshot.messages.length,
          preview: redactForRecord(terminalSafeText(redactForRecord(first?.content ?? '', displaySecrets)).replace(/\s+/g, ' '), displaySecrets).slice(0, limits.previewChars),
          ...(title ? { title: redactForRecord(title, displaySecrets) } : {}) });
      }));
    },
    async load(scopeId, sessionId) {
      if (!sessionIdSchema.safeParse(sessionId).success) return null;
      const snapshot = await read(pathOf(sessionId));
      return snapshot && snapshot.scopeId === scopeId && snapshot.sessionId === sessionId ? Object.freeze(snapshot.messages.filter(message => message.role !== 'assistant' || message.content.trim() || message.toolCalls.length)) : null;
    },
    async rename(scopeId, sessionId, title) {
      if (!sessionIdSchema.safeParse(sessionId).success) return false;
      const snapshot = await read(pathOf(sessionId));
      if (!snapshot || snapshot.scopeId !== scopeId || snapshot.sessionId !== sessionId) return false;
      const clean = cleanTitle(title);
      if (!clean) return false;
      const target = titlePath(sessionId), temporary = `${target}.${process.pid}.tmp`;
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(clean); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, target);
      return true;
    },
  };
  return Object.freeze(store);
}
