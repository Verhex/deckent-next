import { persistedString } from '#platform/index.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AgentToolSpec } from '#domain/index.js';
import { EffectTargetError, type EffectApplyRequest, type EffectTarget } from '#engine/index.js';
import type { HostShellRequest, HostShellResult } from './run.js';
import { HOST_SHELL_POSTURE, hostShellRealm, type ShellRealmResolution } from './realm.js';

export const HOST_SHELL_TARGET_KIND = 'host-shell';
/** Core operation of an agent shell command (catalog data in code for the built-in Core target). Policy-gated: which commands ask is
 * the tool's classification (read-only / modify / destructive), never this descriptor. */
export const HOST_SHELL_RUN_OPERATION = Object.freeze({ schemaVersion: 1 as const, operation: Object.freeze({ id: 'host.shell.run', version: 1 }),
  targetKind: HOST_SHELL_TARGET_KIND, effectClass: 'write' as const, approval: 'policy' as const, precondition: 'none' as const,
  compensation: null, inputMaxBytes: 65_536 });
/**
 * Effect identity of one agent shell call (Astra 2113): the turn, the call's position in it (model round, index in the response) and the
 * exact arguments. A replay of the same call is the same C11 effect (never run twice); another call is another effect even with the
 * same command and a provider call id reused across responses.
 */
export const agentShellEffectCommandId = (scopeId: string, turnId: string, execution: { readonly round: number; readonly index: number }, argsDigest: string) =>
  createHash('sha256').update(`agent-shell-effect:2\0${scopeId}\0${turnId}\0${execution.round}\0${execution.index}\0${argsDigest}`).digest('hex');
/** Longest command the tool accepts. */
export const HOST_SHELL_COMMAND_MAX_CHARS = 16_384;

export const RUN_SHELL_TOOL_SPEC: AgentToolSpec = Object.freeze({ name: 'run_shell', version: 1, toolClass: 'shell' as const,
  description: 'Run a bash command in the project root on the user\'s machine and return its output (as the user; whether it runs in a sandbox is shown when it asks). '
    + 'Read-only commands (ls, cat, grep on named files, git status/diff/log) may run without asking; anything that changes files or state, '
    + 'traverses the whole tree, or is destructive is shown to the owner first. No interactive input; long output is shortened.',
  inputSchema: { type: 'object' as const, required: ['command'], properties: { command: { type: 'string', description: 'The bash command line' } } } });

const inputSchema = z.strictObject({ command: persistedString(z.string().min(1).max(HOST_SHELL_COMMAND_MAX_CHARS)) });

/**
 * The host shell as a C11 effect target (T-L4 slice 3c). Each run is its own record (the caller derives the record id from the
 * command id), so an uncertain run never blocks later ones. A shell keeps no idempotency record: after a crash the outcome of a
 * started command cannot be known, so `lookup` is always unknown and a resume never runs it again. A command that exited is the
 * effect (whatever its exit code); a cancelled or timed-out one is unknown (it may have changed things before it was stopped);
 * one that could not start was refused (nothing ran). The run's result is handed to `onResult` for the tool's answer.
 */
export class HostShellTarget implements EffectTarget {
  readonly kind = HOST_SHELL_TARGET_KIND;
  constructor(private readonly cwd: string, private readonly run: { readonly measure?: HostShellRequest['measure']; readonly timeoutMs: number; readonly extraEnv: readonly string[];
    readonly worker?: true; readonly realm?: ShellRealmResolution; readonly fixedEnv?: Readonly<Record<string, string>>; readonly signal: AbortSignal; readonly writeFloorReadOnly?: boolean; readonly projectReadOnly?: boolean;
    readonly writeSet?: { readonly upper: string; readonly work: string }; readonly open?: boolean;
    readonly onOutput: (stream: 'stdout' | 'stderr', text: string) => void; readonly onResult: (result: HostShellResult) => void }) {}
  identity() {
    // A cwd alone proves no containment. Only bind the closed worker view as local.
    const { worker, realm, open } = this.run;
    return worker && realm?.ok && realm.containment === 'sandbox' && realm.realm.kind !== 'host' && !open
      ? `worker-sandbox:${this.cwd}` : `host-shell:${this.cwd}`;
  }
  async observe() { return { version: null }; }
  async apply(request: EffectApplyRequest) {
    const parsed = inputSchema.safeParse(request.input);
    if (!parsed.success) throw new EffectTargetError('EFFECT_TARGET_REJECTED');
    const selection = this.run.realm ?? { ok: true, realm: hostShellRealm, marker: null, notice: null, posture: () => HOST_SHELL_POSTURE, containment: 'host' };
    if (!selection.ok) throw new EffectTargetError('EFFECT_TARGET_REJECTED');
    if (selection.notice) this.run.onOutput('stderr', `${selection.notice}\n`);
    const result = await selection.realm.run({ ...(this.run.measure ? { measure: this.run.measure } : {}), command: parsed.data.command, cwd: this.cwd, timeoutMs: this.run.timeoutMs, extraEnv: this.run.extraEnv,
      ...(this.run.fixedEnv ? { fixedEnv: this.run.fixedEnv } : {}), ...(this.run.writeFloorReadOnly ? { writeFloorReadOnly: true } : {}), ...(this.run.projectReadOnly ? { projectReadOnly: true } : {}),
      ...(this.run.writeSet ? { writeSet: this.run.writeSet } : {}), ...(this.run.open ? { open: true } : {}), signal: this.run.signal, onOutput: this.run.onOutput });
    this.run.onResult(result);
    if (result.status === 'exited') return { version: null };
    if (result.status === 'spawn-failed' || result.status === 'unsupported-platform') throw new EffectTargetError('EFFECT_TARGET_REJECTED', { nothingApplied: true });
    throw new EffectTargetError('EFFECT_TARGET_UNKNOWN');
  }
  async lookup() { return null; }
}
