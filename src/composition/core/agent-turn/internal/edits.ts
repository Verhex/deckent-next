import type { LocalRefusal } from './refusal-audit.js';
import { effectToolError, isRefusedEffect } from './effect-error.js';
import { agentToolResult, projectModelIngressField } from '#engine/index.js';
import { openConfiguredLedger } from '#composition/core/scoped-request/index.js';
import { PRINCIPAL_EFFECT_PRODUCER, EffectError, type AgentToolOutcome, type EffectProducer, type EffectCommand } from '#domain/index.js';
import { EffectApplication, OperationPolicyAuthorization, SessionAuthenticationError, type SessionVerifier, type SessionAuthority, agentToolArgumentsDigest, type EffectApprovalGate } from '#engine/index.js';
import { getConfigKnownSecrets, SystemTrustedClock, prepareProductDirectory, t, type Locale } from '#platform/index.js';
import { agentFileEffectCommandId, createLocalPeerSession, type LocalPeerIdentity, shownChange, type WorkspaceEditArea, type WorkspaceEditPlan, type WorkspaceSeenTurn } from '#adapters/index.js';
import type { loadPeerInvocationContext } from '#composition/core/model-invocation/index.js';
/** Bounds of the change shown after an edit: inside the terminal's live output tail (2 048 characters), the last line's count included. */
const CHANGE_VIEW = Object.freeze({ lines: 40, lineChars: 300, chars: 1_900 });
/** Why a whole-file write of an existing file is refused, and the step that lets the model go on by itself (protocol text). */
const UNSEEN = Object.freeze({ changed: 'the file changed after this conversation last read or wrote it (a delivery, a command or the person); nothing was written. Read the whole file again, keep the new content and retry',
  unread: 'the file exists and this conversation has not read it; nothing was written. Read the whole file first; a file whose lines come back shortened or marked can only be changed with edit_file',
  unconfirmed: 'the file was read in this same turn and this call does not say that its content is based on that read; nothing was written. Base the content on the read_file result and pass its version= value as version',
  partial: 'only a part of the file was read; nothing was written. Read the remaining lines first (startLine), or change a part with edit_file' });
/**
 * Agent file edits of one turn in one area (T-L4 slice 2; SCR-A: the project, or the conversation's scratch area): the plan (version +
 * diff) is computed before authority is asked and reused for the write, so the owner approves exactly the diff that is written; the
 * write is a C11 effect of the area's Core operation (`workspace.file.write` / `workspace.scratch.write`) on its target — session,
 * operation policy, intent before effect, conditional atomic write on the planned version, evidence-based settlement and a typed
 * unknown outcome. The effect's approval gate is the caller's: it verifies the durable approval record of exactly this call (C12 G3);
 * nothing here admits a write by itself.
 */
export function createAgentFileEdits(input: { readonly area: WorkspaceEditArea; readonly peer?: LocalPeerIdentity; readonly sessions?: () => Promise<SessionVerifier & SessionAuthority>;
  readonly context: Awaited<ReturnType<typeof loadPeerInvocationContext>>; readonly producer?: EffectProducer; readonly scopeId: string; readonly turnId: string;
  /** MODES-3: the area's paths that decide authority (the installation's configuration file): a write there asks in every mode. */
  readonly authority?: (rel: string) => boolean; readonly selfSource?: (rel: string) => boolean; /** Files a trusted MCP server starts: on the approval floor. */ readonly launched?: (rel: string) => boolean;
  /** REV-376 P1: the versions this turn's model could see; given, a whole-file write of an existing file replaces only a version it saw whole. */
  readonly seen?: WorkspaceSeenTurn;
  /** The person's language for the card preview's count line (F2-10); the model-facing tool result stays the protocol's English. */ readonly locale?: Locale }) {
  const { area, context, scopeId, turnId } = input, descriptor = area.operation;
  const plans = new Map<string, WorkspaceEditPlan>();
  const key = (tool: string, args: Record<string, unknown>) => agentToolArgumentsDigest(tool, args);
  const plan = async (tool: string, args: Record<string, unknown>, observe?: (refusal: LocalRefusal) => void) => {
    const planned = await area.plan(tool, args);
    const known = planned.ok && tool === 'write_file' ? input.seen?.state(planned.rel, planned.beforeVersion, args['version']) ?? 'whole' : 'whole';
    if (known !== 'whole') { plans.delete(key(tool, args)); return agentToolResult({ ok: false as const, error: UNSEEN[known] }, 'ordinary'); }
    if (planned.ok) { plans.set(key(tool, args), planned); return planned; }
    plans.delete(key(tool, args));
    if (['protected-state', 'denied', 'outside-workspace', 'parent-path-denied', 'parent-path-outside-workspace', 'parent-is-link', 'is-link', 'hard-linked'].includes(planned.error))
      observe?.({ basis: 'workspace-edit-guard', reason: planned.error, role: tool === 'scratch_write' ? 'session-scratch' : 'workspace-path',
        operationClass: 'write', operation: descriptor.operation });
    if (planned.error === 'protected-state') return agentToolResult({ ...planned, error: 'denied: ' + t('agent.edit.stateRefused', undefined, input.locale ?? 'en') }, planned);
    // Only a folder that is itself a protected place is not made with its file (`.vscode/`, `.github/`): the card would not show it as one.
    if (planned.error === 'parent-not-found' && tool === 'write_file') return agentToolResult({ ...planned, error: 'parent-not-found: the folder does not exist and is a protected place; nothing was written. Create the folder first (mkdir asks the person) or ask the person to create it, then retry' }, planned);
    return planned;
  };
  const heading = (planned: Extract<WorkspaceEditPlan, { ok: true }>) => {
    const folders = planned.folders?.length ? `${t('agent.edit.createsFolders', { folders: planned.folders.map(folder => `${area.shown(folder)}/`).join(', ') }, input.locale ?? 'en')}\n` : '';
    return `${t('agent.edit.previewCounts', { added: planned.added, removed: planned.removed }, input.locale ?? 'en')}\n${folders}`;
  };
  return {
    /** The area's Core operation (one side of the call's decision). */
    operation: descriptor.operation,
    /** D1: the operation's effect class (the chat's routing criterion reads it, never a tool name). */
    effectClass: descriptor.effectClass,
    /** True when the planned call writes a path of the approval floor (prepare plans before authorize, on the resolved path). */
    floored(tool: string, args: Record<string, unknown>): boolean {
      const planned = plans.get(key(tool, args));
      return planned?.ok === true && (area.floored(planned.rel) || input.launched?.(planned.rel) === true);
    },
    /** F1 (B5): the folders the planned call creates (what the card and the audit name); empty when none. */
    folders(tool: string, args: Record<string, unknown>): readonly string[] { const planned = plans.get(key(tool, args)); return planned?.ok ? planned.folders ?? [] : []; },
    /** True when the planned call writes an authority path (`edit-authority`: never lowered, full access included). */
    authority(tool: string, args: Record<string, unknown>): boolean { const planned = plans.get(key(tool, args)); return planned?.ok === true && input.authority?.(planned.rel) === true; },
    selfSource(tool: string, args: Record<string, unknown>): boolean { const planned = plans.get(key(tool, args)); return planned?.ok === true && input.selfSource?.(planned.rel) === true; },
    /** The planned call's resolved workspace-relative path (what an audit event names), or null when it was not planned. */
    target(tool: string, args: Record<string, unknown>): string | null { const planned = plans.get(key(tool, args)); return planned?.ok ? planned.rel : null; },
    plan,
    /** The approval card's preview: the line counts first (always visible on the card), then the planned diff. */
    preview(tool: string, args: Record<string, unknown>): string | undefined {
      const planned = plans.get(key(tool, args));
      if (!planned?.ok) return undefined;
      return heading(planned) + planned.preview;
    },
    /** Owner 379: the applied change for the person's screen — the card preview, projected as every displayed text is, cut to whole lines with a count
     * of the rest so the terminal's bounded live output keeps all of it. */
    change(tool: string, args: Record<string, unknown>): string | undefined {
      const planned = plans.get(key(tool, args));
      if (!planned?.ok) return undefined;
      const lines = projectModelIngressField(heading(planned) + shownChange(planned, getConfigKnownSecrets(context.config))).modelText.split('\n').map(line => line.length > CHANGE_VIEW.lineChars ? `${line.slice(0, CHANGE_VIEW.lineChars).replace(/\p{Cs}$/u, '')}…` : line);
      let kept = 0, size = 0;
      while (kept < lines.length && kept < CHANGE_VIEW.lines && size + lines[kept]!.length + 1 <= CHANGE_VIEW.chars) size += lines[kept++]!.length + 1;
      return [...lines.slice(0, kept), ...(kept < lines.length ? [t('agent.edit.moreLines', { count: lines.length - kept }, input.locale ?? 'en')] : [])].join('\n') + '\n';
    },
    /** Astra 2431: the card's fields as data — the target and the planned line counts (undefined when not planned). */
    cardCall(tool: string, args: Record<string, unknown>): { readonly kind: 'edit'; readonly path: string; readonly added: number; readonly removed: number } | undefined {
      const planned = plans.get(key(tool, args));
      return planned?.ok ? { kind: 'edit', path: planned.rel, added: planned.added, removed: planned.removed } : undefined;
    },
    async apply(tool: string, args: Record<string, unknown>, execution: { readonly round: number; readonly index: number }, gate: EffectApprovalGate): Promise<AgentToolOutcome> {
      const callKey = key(tool, args);
      const planned = plans.get(callKey) ?? await plan(tool, args);
      if (!planned.ok) return agentToolResult({ status: 'error' as const, text: `[deckent] ${tool}: error=${planned.error}` }, planned);
      const commandId = agentFileEffectCommandId(scopeId, turnId, execution, callKey, planned.beforeVersion);
      const command: EffectCommand = { schemaVersion: 1, commandId, scopeId, operation: descriptor.operation,
        target: { kind: descriptor.targetKind, id: area.targetId(planned.rel) }, idempotencyKey: commandId, input: { content: planned.after, ...(planned.folders?.length ? { folders: planned.folders } : {}) },
        expectedVersion: planned.beforeVersion };
      const clock = new SystemTrustedClock();
      const sessions = await (input.sessions ? input.sessions() : input.peer ? createLocalPeerSession(input.peer, context.principal.scopeIds, context.config.approvals.sessionTtlMs, clock) : Promise.reject(new SessionAuthenticationError('SESSION_REQUIRED')));
      const target = area.target(await prepareProductDirectory(context.layout, 'fileEffects'));
      const store = await openConfiguredLedger(context, { migration: 'forbid' });
      try {
        const effects = new EffectApplication({ async resolve(ref) {
          return ref.id === descriptor.operation.id && ref.version === descriptor.operation.version ? descriptor : null;
        } }, { resolve: kind => kind === descriptor.targetKind ? target : null }, store, gate, sessions,
        new OperationPolicyAuthorization(context.policy), clock, { producer: input.producer ?? PRINCIPAL_EFFECT_PRODUCER });
        const result = await effects.execute(command);
        const made = planned.folders?.length ? `, created folder ${planned.folders.map(folder => `${area.shown(folder)}/`).join(', ')}` : '';
        const text = `[deckent] ${tool}: wrote ${area.shown(planned.rel)} (+${planned.added} −${planned.removed} lines${made}, version ${String(result.version).slice(0, 12)})`;
        input.seen?.wrote(planned.rel, planned.beforeVersion, String(result.version), tool === 'write_file', text);
        return { status: 'ok', text };
      } catch (error) {
        const code = error instanceof EffectError ? error.code : (error as { code?: unknown })?.code;
        const why = code === 'EFFECT_PRECONDITION_CHANGED' ? 'the file changed since it was read; read it again and retry'
          : code === 'EFFECT_OUTCOME_UNKNOWN' ? 'the outcome of the write is unknown; read the file to see its state'
          : code === 'POLICY_DENIED' ? `denied by policy (operation ${descriptor.operation.id})`
          : code === 'EFFECT_APPROVAL_REQUIRED' ? 'the write needs an approval that was not given'
          : typeof code === 'string' && code.startsWith('APPROVAL_') ? `the approval for this call could not be verified (${code}); nothing was written`
          : typeof code === 'string' ? code : 'failed';
        return agentToolResult({ status: 'error' as const, text: `[deckent] ${tool}: error=${why} (${planned.rel})` }, effectToolError(error), isRefusedEffect(error));
      } finally { store.close(); }
    },
  };
}
