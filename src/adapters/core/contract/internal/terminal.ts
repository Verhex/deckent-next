import { persistedString, persistedInteger, modelReferenceSchema, type ModelReference } from '#domain/index.js';
import { CONFIG_CONTRACT_SINCE, ConfigValidationError, isRecord, registerConfigSection, TERMINAL_SCOPE_ID_SCHEMA } from '#platform/index.js';
import { isIP } from 'node:net';
import { z } from 'zod';
import chatDefaults from './terminal-chat-defaults.json' with { type: 'json' };
import responseStyleData from './terminal-response-styles.json' with { type: 'json' };

/** T2 presentation vocabularies (first entry = default); the workline's own copy (`TERMINAL_THEME_SETTINGS`) is tested equal. */
export const TERMINAL_THEMES = ['auto', 'dark', 'light', 'dark-daltonized', 'light-daltonized', 'dark-ansi', 'light-ansi', 'dark-high-contrast', 'light-high-contrast', 'ansi'] as const;
export const TERMINAL_BANNERS = ['full', 'compact', 'off'] as const;
/** T2 attention notices (first entry = default): the terminal bell while the window is unfocused, or nothing. */
const TERMINAL_NOTIFY = ['bell', 'off'] as const;
/** T6 response style vocabulary: registry data (`terminal-response-styles.json`); `default` is the id that adds nothing to the model-facing instructions. */
export const TERMINAL_RESPONSE_STYLES = Object.freeze(Object.keys(responseStyleData.styles)) as readonly [string, ...string[]];
const DEFAULT_RESPONSE_STYLE = responseStyleData.default;

/** Operator terminal chat is a governed model invocation: the section names a declared catalog model;
 * catalog revision and binding are read fresh per turn and enforced by the model invocation service. */
export const terminalConfigSchema = z.strictObject({
  /** Scope the interactive terminal (`deckent` with no arguments) works in; `--scope` overrides it. */
  scopeId: TERMINAL_SCOPE_ID_SCHEMA.optional(),
  /** Keep the composer's visible input history across sessions in this project (private file; pastes never stored). */
  persistHistory: z.boolean().prefault(true),
  /** Session-local /do completion records; mutable resource policy from the terminal registry defaults. */
  maxTrackedRuns: persistedInteger().min(1).max(10_000).prefault(chatDefaults.maxTrackedRuns),
  /** Interactive terminals start the runtime service when none is running (owner 2026-09-23); false only connects. */
  autostartService: z.boolean().prefault(true),
  /** Deadline for an automatically started runtime service to answer on its endpoint. */
  serviceStartTimeoutMs: persistedInteger().min(1_000).max(120_000).prefault(20_000),
  /** The terminal's colour theme (TEMA-OKUNURLUK): `auto` follows the background the terminal reports (OSC 11, else COLORFGBG; unknown: its own
   * foreground with attributes); the daltonized themes keep success and failure apart without red/green; `*-ansi` draw with the terminal's 16 colours, `ansi` = that of the background. */
  theme: z.enum(TERMINAL_THEMES).prefault(TERMINAL_THEMES[0]),
  /** T2 (T-STARTUP): the opening banner — the Deckent mark with version, project, model, mode and a hint (`full`), one line (`compact`), or none. */
  banner: z.enum(TERMINAL_BANNERS).prefault(TERMINAL_BANNERS[0]),
  /** T2 (T-STARTUP): clear the visible screen (never the scrollback) when the interactive workline opens on a terminal. */
  clearOnStart: z.boolean().prefault(true),
  /** T6 (alpha.54): how the model words its answers (`standard` adds nothing; the other ids add one line to the model-facing instructions). Read per turn. */
  responseStyle: z.enum(TERMINAL_RESPONSE_STYLES).prefault(DEFAULT_RESPONSE_STYLE),
  /** Owner 379: beside a configured worker registry the chat model still edits project files, runs commands and uses MCP tools itself, inside the
   * permission mode and policy; `false` sends every such change to the worker plan card (owner 245). Without a registry it changes nothing. Read per turn. */
  directWork: z.boolean().prefault(true),
  layout: z.enum(['fullscreen', 'inline']).prefault('fullscreen'), // TERMINAL-SABIT-DUZEN: full window, or inline (native scrollback)
  /** T2 (alpha.54): `bell` rings the terminal bell when work finishes or a card waits while the window reports it lost focus; `off` never does. */
  notify: z.enum(TERMINAL_NOTIFY).prefault(TERMINAL_NOTIFY[0]),
  viewportRows: persistedInteger().min(100).max(100_000).prefault(2_000), // rows the full-window conversation scrolls back through
  /** T4-B (owner 2026-10-08, Jev d84b248d): the person's own default terminal model — an exact catalog reference, nothing else. Only the user
   * (global) layer may hold it; precedence is in {@link resolveTerminalModel}. Additive optional key (the `readResultMaxBytes` pattern). */
  defaultModel: modelReferenceSchema.optional(),
  chat: z.strictObject({
    schemaVersion: z.literal(1),
    /** Optional since T4-B (owner 2026-10-08, Jev 77898686): a project may drop its own model so the user's `terminal.defaultModel` applies; the
     * chat settings around it stay. With no model anywhere the terminal reports `TERMINAL_CHAT_NOT_CONFIGURED`. */
    reference: modelReferenceSchema.optional(),
    maxCompletionTokens: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).prefault(chatDefaults.maxCompletionTokens),
    /** Complete-message window in line and rich modes; tool results keep their assistant call. */
    historyMessages: persistedInteger().min(2).max(1_000).prefault(chatDefaults.historyMessages),
    /** Absolute input-token compaction threshold, alongside the window and request-byte guards. */
    compactionThresholdTokens: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).prefault(chatDefaults.compactionThresholdTokens),
    /** Byte ceiling of one agent tool result (T-L5c, owner 2026-09-28): the workspace-read adapter's own default (64 KiB)
     * applies when absent; an additive field, `chat.schemaVersion` stays 1 (same pattern as `historyMessages`). */
    readResultMaxBytes: persistedInteger().min(1_024).max(1_048_576).prefault(65_536),
  }).prefault({ schemaVersion: 1 }),
  /** The agent's host shell (T-L4 slice 3c): its per-command deadline, and variable names copied from the service environment in
   * addition to the built-in allowlist (credentials never pass unless named here). */
  shell: z.strictObject({
    schemaVersion: z.literal(1),
    timeoutMs: persistedInteger().min(1_000).max(3_600_000).prefault(300_000),
    realm: z.enum(['require-sandbox', 'prefer-sandbox', 'host']).prefault('prefer-sandbox'),
    environment: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/)).max(64).prefault([]),
    /** SHELL-OVERLAY clock guard (CI-KARARLILIK, lead 2026-10-14): how far the wall clock may fall behind the monotonic clock during a call
     * (slew) before its write set is kept aside as a clock step; also the lag at the mark that names a conflict as the clock's. */
    clockStepToleranceMs: persistedInteger().min(10).max(60_000).prefault(250),
  }).optional(),
  /** The agent's scratch area (SCR-A, owner 2026-09-28): per-write, per-session and installation-wide byte ceilings of the layout's
   * `scratch` resource, how many days an unused session area is kept, and how often the running service sweeps. Data, not code. */
  scratch: z.strictObject({
    schemaVersion: z.literal(1),
    writeMaxBytes: persistedInteger().min(1_024).max(1_048_576).prefault(1_048_576),
    sessionMaxBytes: persistedInteger().min(1_024).max(1_073_741_824).prefault(67_108_864),
    installationMaxBytes: persistedInteger().min(1_024).max(17_179_869_184).prefault(536_870_912),
    retentionDays: persistedInteger().min(1).max(365).prefault(7),
    sweepIntervalMs: persistedInteger().min(60_000).max(86_400_000).prefault(3_600_000),
  }).optional(),
  /** The agent's `fetch_url` (FETCH S6, owner 2026-09-28): `none` (default: no tool, no network), `allowlist` (only the listed hosts),
   * `approval` (listed hosts at once, any other host asks the owner). Hosts are exact lowercase DNS names (no wildcard, no IP). No proxy. */
  fetch: z.strictObject({
    schemaVersion: z.literal(1),
    egress: z.enum(['none', 'allowlist', 'approval']).prefault('none'),
    allowedHosts: z.array(persistedString(z.string().max(253)).regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u)
      .refine(host => isIP(host) === 0, 'FETCH_HOST_IS_IP')).max(256).prefault([]),
    maxBytes: persistedInteger().min(1_024).max(67_108_864).prefault(4_194_304),
    timeoutMs: persistedInteger().min(1_000).max(300_000).prefault(30_000),
    maxRedirects: persistedInteger().min(0).max(10).prefault(3),
  }).optional(),
});

type TerminalConfig = z.infer<typeof terminalConfigSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type TerminalChatConfig = NonNullable<TerminalConfig['chat']>;

export function readTerminalChatConfig(config: Record<string, unknown>): TerminalChatConfig | null {
  const section = config['terminal'];
  if (section === undefined) return null;
  return terminalConfigSchema.parse(section).chat ?? null;
}

export type TerminalShellConfig = { readonly realm: 'require-sandbox' | 'prefer-sandbox' | 'host'; readonly timeoutMs: number; readonly environment: readonly string[];
  readonly clockStepToleranceMs: number };
/** The shell section, or its defaults when absent. */
export function readTerminalShellConfig(config: Record<string, unknown>): TerminalShellConfig {
  const shell = (config['terminal'] === undefined ? undefined : terminalConfigSchema.parse(config['terminal']).shell) ?? terminalConfigSchema.shape.shell.unwrap().parse({ schemaVersion: 1 });
  return Object.freeze({ realm: shell.realm, timeoutMs: shell.timeoutMs, environment: Object.freeze([...shell.environment]), clockStepToleranceMs: shell.clockStepToleranceMs });
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type TerminalScratchConfig = { readonly writeMaxBytes: number; readonly sessionMaxBytes: number; readonly installationMaxBytes: number;
  readonly retentionDays: number; readonly sweepIntervalMs: number };
/** The scratch section, or its defaults when absent (1 MiB write, 64 MiB session, 512 MiB installation, 7 days, hourly sweep). */
export function readTerminalScratchConfig(config: Record<string, unknown>): TerminalScratchConfig {
  const scratch = config['terminal'] === undefined ? undefined : terminalConfigSchema.parse(config['terminal']).scratch;
  const { writeMaxBytes, sessionMaxBytes, installationMaxBytes, retentionDays, sweepIntervalMs } = scratch
    ?? terminalConfigSchema.shape.scratch.unwrap().parse({ schemaVersion: 1 });
  return Object.freeze({ writeMaxBytes, sessionMaxBytes, installationMaxBytes, retentionDays, sweepIntervalMs });
}

export type TerminalFetchConfig = { readonly egress: 'none' | 'allowlist' | 'approval'; readonly allowedHosts: readonly string[]; readonly maxBytes: number;
  readonly timeoutMs: number; readonly maxRedirects: number };
/** The fetch section, or its defaults when absent (egress none, no hosts, 4 MiB, 30 s, 3 redirects). */
export function readTerminalFetchConfig(config: Record<string, unknown>): TerminalFetchConfig {
  const fetch = config['terminal'] === undefined ? undefined : terminalConfigSchema.parse(config['terminal']).fetch;
  const { egress, allowedHosts, maxBytes, timeoutMs, maxRedirects } = fetch ?? terminalConfigSchema.shape.fetch.unwrap().parse({ schemaVersion: 1 });
  return Object.freeze({ egress, allowedHosts: Object.freeze([...allowedHosts]), maxBytes, timeoutMs, maxRedirects });
}

/** Owner 379: whether the chat may do work itself beside a configured worker registry (`terminal.directWork`, default true). */
export function readTerminalDirectWork(config: Record<string, unknown>): boolean {
  return config['terminal'] === undefined || terminalConfigSchema.parse(config['terminal']).directWork;
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type TerminalResponseStyle = { readonly id: string; readonly instruction: string | null };
/** The configured response style with the instruction line it adds to a turn (null for the default style or an id without a line). */
export function readTerminalResponseStyle(config: Record<string, unknown>): TerminalResponseStyle {
  const id = config['terminal'] === undefined ? DEFAULT_RESPONSE_STYLE : terminalConfigSchema.parse(config['terminal']).responseStyle;
  return Object.freeze({ id, instruction: (responseStyleData.styles as Readonly<Record<string, string | null>>)[id] ?? null });
}

/** Which setting chose the terminal's model: the session's pin, the project's `terminal.chat.reference`, the user's `terminal.defaultModel`, or the
 * user layer's own `terminal.chat.reference` (the installation-configured model). */
export type TerminalModelSource = 'session' | 'project' | 'user-default' | 'user' | 'connected'; // 'connected': the only model this project declares (BeUser AYSE-13)
export type TerminalModelChoice = Readonly<{ reference: ModelReference; source: TerminalModelSource }>;
const authoredReference = (value: unknown): ModelReference | null => { const parsed = modelReferenceSchema.safeParse(value); return parsed.success ? parsed.data : null; };
const authoredTerminal = (layer: unknown): Record<string, unknown> => isRecord(layer) && isRecord(layer['terminal']) ? layer['terminal'] : {};
/**
 * The one precedence of the terminal's model (T4-B D1, Jev d84b248d): session pin > project-authored `terminal.chat.reference` (an explicit
 * project choice) > the user's `terminal.defaultModel` > the user layer's `terminal.chat.reference`. Pure over the two authored layer documents
 * (never the merged config: a merged value cannot say which layer wrote it). Null: no layer names a model.
 */
export function resolveTerminalModel(layers: Readonly<{ global: unknown; project: unknown }>, pin?: ModelReference | null, skipDefault = false): TerminalModelChoice | null {
  if (pin) return Object.freeze({ reference: pin, source: 'session' });
  const project = authoredTerminal(layers.project), global = authoredTerminal(layers.global);
  const projectChat = authoredReference(isRecord(project['chat']) ? project['chat']['reference'] : undefined);
  if (projectChat) return Object.freeze({ reference: projectChat, source: 'project' });
  const preferred = skipDefault ? null : authoredReference(global['defaultModel']); // skipped where the project does not declare it (BeUser M-08)
  if (preferred) return Object.freeze({ reference: preferred, source: 'user-default' });
  const userChat = authoredReference(isRecord(global['chat']) ? global['chat']['reference'] : undefined);
  return userChat ? Object.freeze({ reference: userChat, source: 'user' }) : null;
}

export function readTerminalConfig(config: Record<string, unknown>): TerminalConfig {
  return terminalConfigSchema.parse(config['terminal'] ?? {});
}

export function registerTerminalConfig(): void {
  registerConfigSection('terminal', terminalConfigSchema, {
    optional: true,
    secretReferences: 'forbid',
    metadata: { descriptionKey: 'config.field.terminal', tier: 'core', since: CONFIG_CONTRACT_SINCE, binding: { state: 'bound', consumers: ['src/adapters/core/contract'] }, apply: 'restart' },
    // The user's default is the person's own setting: a project document never carries it (it would silently apply to everyone in the project).
    validateLayers: (_global, project) => {
      if (isRecord(project) && project['defaultModel'] !== undefined) throw new ConfigValidationError([{ path: 'terminal.defaultModel', reason: 'TERMINAL_DEFAULT_MODEL_PROJECT_LAYER' }]);
    },
  });
}
