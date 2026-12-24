import { globalConfigOptions, shellCommand, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import type { McpChoice, McpPanelList, McpPanelPort, McpPanelState, McpServerDraft, McpTrustAsk, PanelLine } from '#surfaces/core/terminal-panels/index.js';
import type { SecretGrantCardPort } from '#surfaces/core/terminal-kit/index.js';
type Scope = 'local' | 'project' | 'user';
type McpSelection = McpPanelList['servers'][number]['selected'];
/** KER-17/D11-R1: why a `$DECK:` entry cannot launch, as the registry summary carries it (`refusal`, the adapter's typed field; `reason` is only its string form). */
type SecretRefusal = { readonly kind: 'secret-refused'; readonly code: string; readonly key: string } | { readonly kind: 'secret-unresolved'; readonly key: string } | { readonly kind: 'secret-reference-in-project-file' };
/** The key a person may allow on the first-use card: only a server refused for a missing grant (`/mcp` and the after-turn offer). */
export const mcpGrantKey = (server: { readonly refusal?: SecretRefusal | undefined }): string | undefined =>
  server.refusal?.kind === 'secret-refused' && server.refusal.code === 'SECRET_GRANT_REQUIRED' ? server.refusal.key : undefined;
/** The registry commands the terminal's `/mcp` window runs (the same `deckent mcp` handler; this unit never imports the CLI or the adapter). */
export type McpPanelRequest = { readonly verb: 'list'; readonly health?: boolean } | { readonly verb: 'get'; readonly name: string }
  | { readonly verb: 'add'; readonly scope: Scope; readonly name: string; readonly entry: unknown; readonly approve?: boolean }
  | { readonly verb: 'remove'; readonly name: string; readonly scope?: Scope; readonly selected?: McpSelection }
  | { readonly verb: 'approve'; readonly name: string; readonly alwaysAsk?: readonly string[] | undefined }
  | { readonly verb: 'reset' | 'reconnect'; readonly name: string }
  | { readonly verb: 'revoke'; readonly name: string; readonly selected?: McpSelection };
/** The host's MCP registry command (`McpCommandHandler`): `ask` answers one trust card (yes, no, or null: no answer, nothing recorded). */
export type McpPanelRun = (root: string, request: McpPanelRequest, options: ConfigLoadOptions, ask: (card: unknown) => Promise<boolean | null>, locale?: Locale, signal?: AbortSignal) => Promise<unknown>;
/** Trust withdrawal and policy-grant removal settle independently. */
export function mcpRevokeLines(value: unknown, locale: Locale): string[] {
  const { revoked } = (value ?? {}) as { revoked?: { name: string } };
  const lines = revoked ? [t('cli.mcp.revoke.trustRemoved', { name: revoked.name }, locale)] : [];
  lines.push(mcpGrantWithdrawalLine(value, locale) ?? t('cli.mcp.revoke.grantUnchanged', {}, locale));
  return lines;
}

export function mcpRemoveLines(value: unknown, locale: Locale, name?: string): string[] {
  const { removed } = (value ?? {}) as { removed?: { name?: string; scope?: string } };
  const lines = [t('terminal.mcp.removed', { name: name ?? removed?.name ?? '-', scope: scopeWord(removed?.scope ?? '-', locale) }, locale)];
  const withdrawal = mcpGrantWithdrawalLine(value, locale);
  if (withdrawal) lines.push(withdrawal);
  return lines;
}

type McpGrantOutcome = { status: string; reason?: string };
export function mcpGrantWithdrawalLine(value: unknown, locale: Locale): string | null {
  const { grant } = (value ?? {}) as { grant?: McpGrantOutcome };
  if (grant?.status === 'revoked') return t('cli.mcp.grant.revoked', {}, locale);
  if (grant?.status !== 'refused') return null;
  const witnessRequired = grant.reason === 'AUTHORITY_WITNESS_REQUIRED' || grant.reason === 'APPROVAL_INTERACTIVE_REQUIRED';
  return witnessRequired ? t('cli.mcp.revoke.grantWitness', {}, locale) : t('cli.mcp.revoke.grantRefused', {}, locale);
}

/** The K1 grant outcome in the person's words (null: none to say). */
export function mcpGrantLine(grant: unknown, locale: Locale, context: 'write' | 'withdrawal' = 'write'): string | null {
  const value = grant as { status?: unknown; reason?: unknown } | null | undefined;
  if (!value || typeof value !== 'object') return null;
  if (context === 'withdrawal') return value.status === 'none'
    ? t('cli.mcp.revoke.grantUnchanged', {}, locale) : mcpGrantWithdrawalLine({ grant }, locale);
  if (value.status === 'granted') return t('cli.mcp.grant.granted', {}, locale);
  if (value.status === 'revoked') return t('cli.mcp.grant.revoked', {}, locale);
  if (value.status !== 'refused') return null;
  const reason = value.reason === 'delegation' ? t('mcp.grant.reason.delegation', {}, locale) : value.reason === 'administer' ? t('mcp.grant.reason.administer', {}, locale)
    : value.reason === 'unsupported' ? t('mcp.grant.reason.unsupported', {}, locale) : value.reason === 'principal' ? t('mcp.grant.reason.principal', {}, locale) : String(value.reason ?? '-');
  return t('cli.mcp.grant.refused', { reason }, locale);
}
type ServerSummary = { health?: 'connected' | 'not-started' | 'failed' | 'tools-changed' | 'timed-out'; failure?: string; detail?: string; name: string; scope: string; file?: string; status: string; reason?: string; refusal?: SecretRefusal; realm?: string | null; transport?: string; command?: string; args?: string[]; envNames?: string[];
  headerNames?: string[]; pinnedTools?: number; definitionDigest?: string; lastStart?: { text?: string; phase?: string };
  grant?: { status: 'granted'; scopes: 'all' | string[] } | { status: 'none' } };
type TrustCard = { phase?: string; name?: string; scope?: string; file?: string; definitionDigest?: string; transport?: string; command?: string; args?: string[];
  variables?: { name: string; set: boolean }[]; envNames?: string[]; headerNames?: string[]; realm?: string;
  tools?: { name: string; digest: string; description: string | null; alwaysAsk: boolean }[] };
const array = <T>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];
const digest12 = (value: unknown) => typeof value === 'string' ? value.slice(0, 12) : '-';
/** A server's state in words, one renderer for `deckent mcp list|get` and the `/mcp` window (YTK-40: both read the same trust record the same way);
 * a record trusted before alpha.48 (SEC-2 D6, `trust-moved`) is approved again on its card; an unknown status stays its typed name. */
export function mcpServerStateWord(server: { readonly status: string; readonly reason?: string | undefined; readonly refusal?: SecretRefusal | undefined }, locale: Locale): string {
  const refusal = server.refusal;
  if (refusal?.kind === 'secret-unresolved') return t('terminal.mcp.status.secretUnresolved', { key: refusal.key }, locale);
  if (server.reason === 'trust-moved') return t('climodels.mcp.state.moved', {}, locale);
  if (server.reason === 'trust-store-in-project') return t('climodels.mcp.state.storeInProject', {}, locale); if (refusal?.kind === 'secret-refused') { const { code, key } = refusal; return code === 'SECRET_PROJECT_MISSING' ? t('terminal.mcp.status.secretProjectMissing', { key }, locale) : code === 'DECK_DECLARATION_REQUIRED' ? t('terminal.mcp.status.secretUndeclared', { key }, locale) : code === 'SECRET_PROJECT_IDENTITY_REQUIRED' ? t('terminal.mcp.status.secretNoIdentity', { key }, locale) : t('terminal.mcp.status.secretRefused', { key }, locale); } // KER-17
  switch (server.status) {
    case 'trusted': return t('terminal.mcp.status.trusted', {}, locale);
    case 'pending-approval': return t('terminal.mcp.status.pending', {}, locale);
    case 'changed': return t('terminal.mcp.status.changed', {}, locale);
    case 'declined': return t('terminal.mcp.status.declined', {}, locale);
    case 'invalid-launch': return t('terminal.mcp.status.invalidLaunch', {}, locale);
    case 'trust-store-unavailable': return t('terminal.mcp.status.trustUnreadable', {}, locale);
    default: return server.status;
  }
}
/** Health is evidence from this check, never inferred from a trust decision or a localized word. */
function panelState(server: ServerSummary): McpPanelState {
  if (server.refusal?.kind === 'secret-unresolved') return 'secret-unresolved';
  if (server.refusal?.kind === 'secret-refused') {
    const code = server.refusal.code;
    return code === 'SECRET_PROJECT_MISSING' ? 'secret-project-missing' : code === 'DECK_DECLARATION_REQUIRED' ? 'secret-undeclared'
      : code === 'SECRET_PROJECT_IDENTITY_REQUIRED' ? 'secret-no-identity' : 'secret-refused';
  }
  switch (server.status) {
    case 'trusted': return (server.health !== 'not-started' ? server.health : undefined) ?? (server.lastStart?.phase === 'tools' ? 'tools-changed' : server.lastStart ? 'failed' : 'not-started');
    case 'pending-approval': case 'changed': case 'declined': case 'invalid-launch': case 'trust-store-unavailable': return server.status;
    default: return 'unknown';
  }
}
function panelWord(server: ServerSummary, state: McpPanelState, locale: Locale): string {
  switch (state) {
    case 'connected': return t('terminal.mcp.status.connected', {}, locale);
    case 'checking': return t('terminal.mcp.status.checking', {}, locale);
    case 'not-started': return t('terminal.mcp.status.not-started', {}, locale);
    case 'timed-out': return t('terminal.mcp.status.timed-out', {}, locale);
    case 'unknown': return t('terminal.mcp.status.unknown', {}, locale);
    case 'failed': return t('terminal.mcp.status.failed', { reason: server.detail ?? server.lastStart?.text ?? server.failure ?? '' }, locale);
    case 'tools-changed': return t('terminal.mcp.status.tools-changed', { reason: server.detail ?? server.lastStart?.text ?? '' }, locale);
    default: return t('terminal.mcp.status.disconnected', { reason: mcpServerStateWord(server, locale) }, locale);
  }
}
function scopeWord(scope: string, locale: Locale) {
  return scope === 'local' ? t('terminal.mcp.scope.local', {}, locale) : scope === 'project' ? t('terminal.mcp.scope.project', {}, locale)
    : scope === 'user' ? t('terminal.mcp.scope.user', {}, locale) : scope;
}
/** Where a server runs, in words: K4 (Jev 68a10d1a) — a stdio entry that names no realm runs in `sandbox-net`; an HTTP server runs nowhere here. */
function realmWord(realm: string | null | undefined, locale: Locale) {
  return realm === null || realm === 'none' ? t('tui.panel.mcp.realm.remote', {}, locale) : realm === 'host' ? t('tui.panel.mcp.realm.host', {}, locale)
    : realm === 'require-sandbox' ? t('tui.panel.mcp.realm.require', {}, locale) : realm === 'prefer-sandbox' ? t('tui.panel.mcp.realm.prefer', {}, locale)
    : t('tui.panel.mcp.realm.net', {}, locale);
}
/** The person's `mcp-server` grant of a server (owner 2026-10-07), or what trusting it would do. */
function grantWord(grant: ServerSummary['grant'], locale: Locale) {
  if (!grant || grant.status !== 'granted') return t('tui.panel.mcp.grant.none', {}, locale);
  return grant.scopes === 'all' ? t('tui.panel.mcp.grant.user', {}, locale) : t('tui.panel.mcp.grant.project', { scopes: grant.scopes.join(', ') }, locale);
}
function toolsWord(count: number, locale: Locale) { return count === 1 ? t('terminal.mcp.toolOne', {}, locale) : t('terminal.mcp.tools', { count }, locale); }
/** One trust card (launch, then tools) as the window's question, field by field in the person's language; producer values are projected by the window. */
export function mcpTrustQuestion(raw: unknown, locale: Locale) {
  const card = (raw ?? {}) as TrustCard, tools = card.tools ? array<NonNullable<TrustCard['tools']>[number]>(card.tools) : null;
  const variables = array<{ name: string; set: boolean }>(card.variables).map(item => item.set ? item.name : t('tui.panel.mcp.trust.unset', { name: item.name }, locale)).join(', ');
  const http = card.transport === 'http';
  const lines: PanelLine[] = [
    { label: t('tui.panel.mcp.field.scope', {}, locale), text: `${scopeWord(card.scope ?? '-', locale)} · ${card.file ?? '-'}` },
    { label: http ? t('tui.panel.mcp.field.url', {}, locale) : t('tui.panel.mcp.field.command', {}, locale), text: http ? card.command ?? '' : shellCommand([card.command ?? '', ...array<string>(card.args)]) },
    ...(variables ? [{ label: t('tui.panel.mcp.field.variables', {}, locale), text: variables }] : []),
    http ? { label: t('tui.panel.mcp.field.headers', {}, locale), text: array<string>(card.headerNames).join(', ') || t('tui.panel.mcp.none', {}, locale) }
      : { label: t('tui.panel.mcp.field.env', {}, locale), text: array<string>(card.envNames).join(', ') || t('tui.panel.mcp.none', {}, locale) },
    { label: t('tui.panel.mcp.field.realm', {}, locale), text: realmWord(http ? null : card.realm, locale), ...(card.realm === 'host' ? { tone: 'warning' as const } : {}) },
    { label: t('tui.panel.mcp.field.definition', {}, locale), text: digest12(card.definitionDigest), tone: 'muted' },
    ...(tools ? [{ label: t('tui.panel.mcp.field.tools', {}, locale), text: toolsWord(tools.length, locale) },
      ...tools.map(tool => ({ label: '', text: `${tool.name} ${digest12(tool.digest)}${tool.alwaysAsk ? ` · ${t('tui.panel.mcp.trust.alwaysAsk', {}, locale)}` : ''}${tool.description ? ` — ${tool.description}` : ''}` }))] : [])];
  const title = card.phase === 'tools' ? t('tui.panel.mcp.trust.toolsTitle', { name: card.name ?? '-' }, locale) : t('tui.panel.mcp.trust.launchTitle', { name: card.name ?? '-' }, locale);
  return { title, lines, prompt: t('tui.panel.mcp.trust.keys', {}, locale) };
}
/**
 * The terminal `/mcp` window's port (T3 L4, wired to L1 MCP-CORE in the integration) over the host's registry command — the same engine as
 * `deckent mcp`: list and detail read the registry, trust and the person's grant (nothing starts), revoke takes trust and the grant together,
 * approve and add show their trust cards in the window (`ask`). An HTTP server (Streamable HTTP) takes a URL and headers; the registry refuses
 * plain http to another machine (https only; http only on this machine) and a `$DECK:` header in a project file.
 */
export function mcpPanelPort(root: string, run: McpPanelRun, options: ConfigLoadOptions, locale: Locale, card?: SecretGrantCardPort): McpPanelPort {
  const call = (request: McpPanelRequest, ask: (card: unknown) => Promise<boolean | null> = async () => null, signal?: AbortSignal, from = options) => run(root, request, from, ask, locale, signal);
  // The global folder each listed row was read from: what the person picks in the list is changed there or nowhere.
  const listedFrom = new WeakMap<object, ConfigLoadOptions>(), origin = (selected?: McpSelection) => selected && listedFrom.get(selected);
  const asking = (ask: McpTrustAsk) => (card: unknown) => ask(mcpTrustQuestion(card, locale));
  const choice = (id: string, label: string, detail: string, blocked?: string): McpChoice => ({ id, label, detail, ...(blocked ? { blocked } : {}) });
  return {
    async list(input = {}): Promise<McpPanelList> {
      input.signal?.throwIfAborted();
      const from = await globalConfigOptions(options), listed = (await call({ verb: 'list', health: input.health ?? false }, undefined, input.signal, from)) as { servers?: unknown; problems?: unknown };
      const servers = array<ServerSummary & { definitionDigest: string }>(listed.servers).map(server => { const previous = panelState(server), state = input.checking && server.status === 'trusted' ? 'checking' : previous, grantKey = card ? mcpGrantKey(server) : undefined; return { state, name: server.name, scope: scopeWord(server.scope, locale), status: state === 'checking' ? `${panelWord(server, state, locale)} · ${panelWord(server, previous, locale)}` : panelWord(server, state, locale),
        attention: state !== 'connected', tools: server.pinnedTools ? toolsWord(server.pinnedTools, locale) : '',
        realm: realmWord(server.realm, locale).split(':')[0]!, launch: server.transport === 'http' ? server.command ?? '' : shellCommand([server.command ?? '', ...array<string>(server.args)]), trusted: server.status === 'trusted',
        selected: { scope: server.scope, definitionDigest: server.definitionDigest },
        ...(grantKey ? { grantKey } : {}) }; });
      const problems = array<{ name: string | null; scope: string; reason: string }>(listed.problems).map(problem => problem.name === null
        ? t('terminal.mcp.problemFile', { scope: scopeWord(problem.scope, locale), reason: problem.reason }, locale)
        : t('terminal.mcp.problemServer', { name: problem.name, scope: scopeWord(problem.scope, locale), reason: problem.reason }, locale));
      for (const { selected } of servers) listedFrom.set(selected, from);
      return { servers, problems };
    },
    async detail(name) {
      const got = (await call({ verb: 'get', name })) as { server?: ServerSummary & { trust?: { tools?: { name: string; digest: string; alwaysAsk?: boolean }[] } | null } };
      const server = got.server ?? { name, scope: '-', status: '-' }, pins = array<{ name: string; digest: string; alwaysAsk?: boolean }>(server.trust?.tools);
      const http = server.transport === 'http';
      return [
        { label: t('tui.panel.mcp.field.status', {}, locale), text: mcpServerStateWord(server, locale), ...(server.status === 'trusted' ? {} : { tone: 'warning' as const }) },
        { label: t('tui.panel.mcp.field.scope', {}, locale), text: `${scopeWord(server.scope, locale)} · ${server.file ?? '-'}` },
        { label: http ? t('tui.panel.mcp.field.url', {}, locale) : t('tui.panel.mcp.field.command', {}, locale), text: server.transport === 'http' ? server.command ?? '' : shellCommand([server.command ?? '', ...array<string>(server.args)]) },
        http ? { label: t('tui.panel.mcp.field.headers', {}, locale), text: array<string>(server.headerNames).join(', ') || t('tui.panel.mcp.none', {}, locale) }
          : { label: t('tui.panel.mcp.field.env', {}, locale), text: array<string>(server.envNames).join(', ') || t('tui.panel.mcp.none', {}, locale) },
        { label: t('tui.panel.mcp.field.realm', {}, locale), text: realmWord(server.realm, locale), ...(server.realm === 'host' ? { tone: 'warning' as const } : {}) },
        { label: t('tui.panel.mcp.field.tools', {}, locale), text: pins.length ? toolsWord(pins.length, locale) : t('tui.panel.mcp.noPins', {}, locale) },
        ...pins.map(pin => ({ label: '', text: `${pin.name} ${digest12(pin.digest)}${pin.alwaysAsk ? ` · ${t('tui.panel.mcp.trust.alwaysAsk', {}, locale)}` : ''}` })),
        { label: t('tui.panel.mcp.field.lastStart', {}, locale), text: server.lastStart?.text ?? t('tui.panel.mcp.none', {}, locale), ...(server.lastStart ? { tone: 'warning' as const } : {}) },
        { label: t('tui.panel.mcp.field.grant', {}, locale), text: grantWord(server.grant, locale), ...(server.grant?.status === 'granted' ? {} : { tone: 'muted' as const }) },
        { label: t('tui.panel.mcp.field.definition', {}, locale), text: digest12(server.definitionDigest), tone: 'muted' as const }];
    },
    async revoke(name, selected) { return mcpRevokeLines(await call({ verb: 'revoke', name, selected }, undefined, undefined, origin(selected)), locale); },
    async approve(name, ask) {
      const result = (await call({ verb: 'approve', name }, asking(ask))) as { approved?: boolean; pinnedTools?: number; grant?: McpGrantOutcome };
      const trust = result.approved ? t('tui.panel.mcp.approved', { name, tools: toolsWord(result.pinnedTools ?? 0, locale) }, locale) : t('tui.panel.mcp.notApproved', { name }, locale);
      const grant = result.approved
        ? result.grant?.status === 'refused' ? mcpGrantLine(result.grant, locale) : null
        : mcpGrantLine(result.grant, locale, 'withdrawal');
      return grant ? [trust, grant] : [trust];
    },
    ...(card ? { async grantKey(name: string, key: string, ask: McpTrustAsk) { if (!await card.offer()) return [t('terminal.mcp.status.secretRefused', { key }, locale)]; // KER-17 audit: the person-only first-use card
      if (await ask(await card.question(key, root)) !== true) return [t('mcp.grant.notNow', { key }, locale)]; await card.grant(key); return [t('mcp.grant.given', { key, name }, locale)]; } } : {}),
    async reconnect(name) { await call({ verb: 'reconnect', name }); return [t('terminal.mcp.reconnect', { name }, locale)]; },
    async remove(name, selected) { return mcpRemoveLines(await call({ verb: 'remove', name, selected }, undefined, undefined, origin(selected)), locale, name); },
    async add(draft: McpServerDraft, ask) {
      // The registry command validates the entry (https only; plain http only on this machine; no `$DECK:` header in a project file).
      const entry = draft.transport === 'http' ? { type: 'http', url: draft.target, ...(Object.keys(draft.headers).length ? { headers: draft.headers } : {}) }
        : { type: 'stdio', command: draft.target, ...(draft.args.length ? { args: draft.args } : {}), ...(Object.keys(draft.env).length ? { env: draft.env } : {}),
          ...(draft.realm ? { realm: draft.realm } : {}) };
      const result = (await call({ verb: 'add', scope: draft.scope, name: draft.name, entry, approve: true }, asking(ask))) as
        { added?: { name: string; scope: string; file: string }; trust?: string; pinnedTools?: number; grant?: McpGrantOutcome };
      const trust = result.trust === 'trusted' ? t('tui.panel.mcp.approved', { name: draft.name, tools: toolsWord(result.pinnedTools ?? 0, locale) }, locale)
        : result.trust === 'declined' ? t('tui.panel.mcp.addedDeclined', {}, locale) : t('tui.panel.mcp.addedPending', {}, locale);
      const added = t('tui.panel.mcp.added', { name: draft.name, scope: scopeWord(draft.scope, locale), file: result.added?.file ?? '-' }, locale);
      const grant = result.trust === 'declined' || result.trust === 'unanswered' ? mcpGrantLine(result.grant, locale, 'withdrawal')
        : result.grant?.status === 'refused' ? mcpGrantLine(result.grant, locale) : null;
      return grant ? [added, trust, grant] : [added, trust];
    },
    transports: [choice('stdio', t('tui.panel.mcp.transport.stdio', {}, locale), t('tui.panel.mcp.transport.stdioDetail', {}, locale)),
      choice('http', t('tui.panel.mcp.transport.http', {}, locale), t('tui.panel.mcp.transport.httpDetail', {}, locale))],
    // K4 (Jev 68a10d1a): the networked sandbox first (the default an entry without a realm gets), host last with its warning.
    realms: [choice('sandbox-net', t('tui.panel.mcp.realm.netLabel', {}, locale), t('tui.panel.mcp.realm.net', {}, locale)),
      choice('require-sandbox', t('tui.panel.mcp.realm.requireLabel', {}, locale), t('tui.panel.mcp.realm.require', {}, locale)),
      choice('prefer-sandbox', t('tui.panel.mcp.realm.preferLabel', {}, locale), t('tui.panel.mcp.realm.prefer', {}, locale)),
      choice('host', t('tui.panel.mcp.realm.hostLabel', {}, locale), t('tui.panel.mcp.realm.host', {}, locale))],
    scopes: [choice('local', t('terminal.mcp.scope.local', {}, locale), t('tui.panel.mcp.scopeDetail.local', {}, locale)), choice('project', t('terminal.mcp.scope.project', {}, locale), t('tui.panel.mcp.scopeDetail.project', {}, locale)),
      choice('user', t('terminal.mcp.scope.user', {}, locale), t('tui.panel.mcp.scopeDetail.user', {}, locale))],
  };
}
