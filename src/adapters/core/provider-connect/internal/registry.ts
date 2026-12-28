import { nativeCliHeadless, nativeCliAgent } from '#adapters/core/native-cli-registry/index.js';
import { persistedString, persistedInteger, persistedUrl, NATIVE_CLI_WORKER_ADAPTER_ID } from '#domain/index.js';
import { isLiteralLoopbackHostname } from '#platform/index.js';
import { z } from 'zod';
import asset from './registry.json' with { type: 'json' };
import { openAiChatDialectSchema } from '#adapters/core/provider-openai-chat/index.js';
/**
 * The connection kinds the terminal `/provider` window offers (T4 PROVIDER-CONNECT): where each kind is reached, which free request proves
 * a key (a model list or the key's own record — never a billed call), how the key is sent, and the secret-store name it is kept under. Vendor
 * endpoints are versioned data here, not code (ARCHITECTURE literal rule); a kind with `available: false` is listed with its reason only.
 */
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The invocation adapters a connection can be bound to (adapter ids, not vendors): Anthropic Messages and OpenAI chat completions. */
export const PROVIDER_CONNECT_ADAPTERS = ['anthropic-messages-http', 'openai-chat-http', 'native-cli-headless', NATIVE_CLI_WORKER_ADAPTER_ID, 'siwc-responses'] as const;
/** İ-12: the order kinds are offered in — no-spend paths first (subscriptions, then local servers), then metered APIs; file order within a class. */
const PROVIDER_CONNECT_BILLING = ['subscription', 'local', 'metered'] as const;
const SECRET_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/u;
const secretNameSchema = z.string().regex(SECRET_NAME);
const header = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/u);
/** A route path stays on the connection's origin (security review M4): one leading `/`, non-empty segments of unreserved characters that never
 * start with `.` — so no `//` authority, scheme, `.`/`..` segment, percent-encoding, backslash, query or fragment can move a keyed request. */
const routePathSchema = persistedString(z.string().max(128)).regex(/^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/u);
/** One model's Responses wire route (path under the endpoint, documented dialect, source). The registry's shipped rows and (M4) a registered
 * catalog row's `connect.route` (the model id then comes from the row) are parsed by this one schema. */
export const providerProtocolRouteSchema = z.strictObject({ modelId: persistedString(z.string().min(1)), path: routePathSchema,
  dialect: openAiChatDialectSchema.refine(d => d.protocol === 'responses'),
  source: z.strictObject({ url: persistedUrl().startsWith('https://'), observedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u) }) });
/** One metadata-priced model's verified first-party endpoint tag and token field (shipped rows and, M4, a catalog row's `connect.route`). */
export const providerMetadataRouteSchema = z.strictObject({ modelId: persistedString(z.string().min(1)), endpointTag: persistedString(z.string().min(1)),
  tokenLimitField: z.enum(['max_tokens', 'max_completion_tokens']), sourceUrl: persistedUrl().startsWith('https:'),
  observedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u) });
const kindSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u),
  /** The catalog key of the kind's name (a surface resolves it in the person's language). */
  labelKey: z.string().regex(/^tui\.provider\.kind\.[A-Za-z]+$/u),
  available: z.boolean(),
  /** Menu projection only: connection ids and persisted profiles are unchanged. */
  presentation: z.enum(['listed', 'hidden', 'beta']).prefault('listed'),
  /** İ-12 (owner 2026-10-25, v3): what using the kind costs — a subscription, a local server, or metered API money. Surfaces list the no-spend
   * classes first (`PROVIDER_CONNECT_BILLING` order). A row that names none is treated as metered (the class that needs a budget). */
  billing: z.enum(PROVIDER_CONNECT_BILLING).prefault('metered'),
  /** `choices`: known addresses offered as a list (owner 2026-10-08: values are chosen; a typed address is the last row's narrow exception). */
  endpoint: z.strictObject({ default: persistedUrl().startsWith('https://').nullable(), editable: z.boolean(),
    choices: z.array(z.strictObject({ id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u), labelKey: z.string().regex(/^tui\.provider\.endpoint\.choice\.[A-Za-z]+$/u),
      // Every listed address passes the same rule as a typed one (https, or plain http only to this machine).
      url: persistedUrl().refine(url => providerEndpoint(url).ok) }).readonly()).readonly().prefault([]) }),
  probe: z.strictObject({ path: persistedString(z.string().startsWith('/').max(128)), auth: z.discriminatedUnion('type', [z.strictObject({ type: z.literal('bearer') }),
    z.strictObject({ type: z.literal('header'), name: header })]), headers: z.record(header, persistedString(z.string().max(128))), listsModels: z.boolean(), page: z.strictObject({ limitParam: z.string().regex(/^[a-z_]+$/u), max: positiveLimit() }).optional() }).nullable(),
  /** The secret-store name of the key: fixed per vendor row, or (the generic row, Jev da5312fb) derived per connection from the endpoint's host. */
  key: z.strictObject({ required: z.boolean(), secretName: secretNameSchema.nullable(),
    derive: z.strictObject({ from: z.literal('endpoint-host'), prefix: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}_$/u) }).optional() })
    .refine(key => (key.secretName === null) === (key.derive !== undefined)).nullable(),
  /** `models connect`: adapter, chat path and seed (seed null: bounded endpoint model discovery or an already declared exact reference).
   * Connect null: the kind stores a key but cannot bind a model. */
  connect: z.strictObject({ adapter: z.enum(PROVIDER_CONNECT_ADAPTERS), chatPath: z.string().regex(/^\/[A-Za-z0-9/._-]{1,127}$/u).nullable(),
    /** S3-3 (CLI kinds only): the CLI's event-stream family and a person-only connection (never an AI/MCP actor). S3-5: no preview switch — the
     * adapter connects only where its isolation realm is usable, on every installation alike. */
    catalogOnly: z.boolean().prefault(false), protocolFamily: persistedString(z.string().min(1).max(64)).optional(), personOnly: z.boolean().prefault(false),
    /** Codex headless (owner 2026-10-31): a worker CLI kind that also writes a headless invocation profile per connected model (its CLI registry entry
     * declares the headless step for `protocolFamily`); the worker image gate and worker activation stay as they are. */
    headless: z.boolean().prefault(false),
    /** Explicit text-only terminal admission; never inferred from role availability. */
    terminalTextChat: z.boolean().optional(),
    rawUse: z.literal('person').optional(), preview: z.boolean().prefault(false),
    pull: z.enum(['available', 'pick']).prefault('available'),
    seed: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u).nullable(),
    /** Optional provider counter on the same endpoint origin; only Anthropic exposes this connection path here. */
    tokenCountPath: z.string().regex(/^\/[A-Za-z0-9/._-]{1,127}$/u).optional(),
    /** CACHE-SLICE1 (owner 2026-10-09): the prompt-cache TTL a NEW profile of this kind starts with (Anthropic only; 5m is the only paid TTL
     * this slice admits, `none` keeps caching off). An existing profile keeps its own value, an absent one stays absent (no silent migration). */
    cacheDefault: z.enum(['none', '5m']).optional(),
    /** Owner W5: an unpriced remote model is refused with MODEL_CONNECT_PRICE_REQUIRED; loopback and verified published rows remain allowed.
     * A user price-declaration path needs its own owner decision. */
    priceRequired: z.boolean().prefault(false),
    /** K1: the provider's documented request dialect (OpenAI chat adapter v5; required for that adapter, refused for the Anthropic one). */
    dialect: openAiChatDialectSchema.optional(),
    rejectionCodes: z.record(z.string(), z.enum(['spend-limit', 'rate-limit'])).optional(),
    workspaceList: z.strictObject({ path: z.string().startsWith('/'), pageSize: positiveLimit(), maxPages: positiveLimit(), maxResponseBytes: positiveLimit(),
      requiredError: z.strictObject({ type: persistedString(z.string().min(1)), messagePrefix: persistedString(z.string().min(1)) }) }).optional(),
    /** Per-model wire selection; endpoints and effort choices are sourced registry data, never model-name branches. */
    protocolRoutes: z.array(providerProtocolRouteSchema)
      .min(1).refine(rows => new Set(rows.map(row => row.modelId)).size === rows.length).readonly().optional(),
    /** Verified first-party endpoint tags and token fields for metadata-priced chat; no provider/model guessing in code. */
    metadataPricing: z.strictObject({ maxAgeMs: positiveLimit(), maxResponseBytes: positiveLimit(), timeoutMs: positiveLimit(),
      routes: z.array(providerMetadataRouteSchema).min(1)
        .refine(routes => new Set(routes.map(route => route.modelId)).size === routes.length).readonly() }).optional() })
    .refine(connect => (connect.adapter === 'openai-chat-http') === (connect.dialect !== undefined))
    .refine(connect => ['native-cli-headless', NATIVE_CLI_WORKER_ADAPTER_ID].includes(connect.adapter)
      ? connect.chatPath === null && connect.protocolFamily !== undefined
      : connect.adapter === 'siwc-responses' ? connect.chatPath === null && connect.protocolFamily === undefined
        && connect.personOnly && connect.rawUse === 'person' && connect.preview === true && connect.seed === null
        : connect.chatPath !== null && connect.protocolFamily === undefined)
    .refine(connect => connect.catalogOnly === (connect.adapter === NATIVE_CLI_WORKER_ADAPTER_ID))
    .refine(connect => !connect.terminalTextChat || (connect.personOnly && connect.protocolFamily !== undefined && (connect.adapter === 'native-cli-headless' || connect.headless)))
    .refine(connect => !connect.headless || (connect.catalogOnly && connect.personOnly && connect.protocolFamily !== undefined))
    .refine(connect => connect.tokenCountPath === undefined || connect.adapter === 'anthropic-messages-http')
    .refine(connect => connect.protocolRoutes === undefined || connect.adapter === 'openai-chat-http')
    .refine(connect => connect.cacheDefault === undefined || connect.adapter === 'anthropic-messages-http').nullable().prefault(null),
}).readonly();
function positiveLimit() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); }
const positive = persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const registrySchema = z.strictObject({ schemaVersion: z.union([z.literal(2), z.literal(3), z.literal(4)]).transform(() => 4 as const), retrievedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u), note: z.string(),
  limits: z.strictObject({ timeoutMs: positive, bodyPrefixBytes: positive,
    modelListBytes: positive.prefault(asset.limits.modelListBytes), modelListCount: positive.prefault(asset.limits.modelListCount) }),
  toolRejection: z.strictObject({ parameters: z.array(persistedString(z.string().min(1))).min(1), messagePatterns: z.array(persistedString(z.string().min(1))).min(1), note: z.string(),
    sources: z.array(z.strictObject({ url: persistedUrl().startsWith('https://'), observedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u) })).min(1) }).prefault(asset.toolRejection),
  /** Key names an earlier release stored that no row uses any more (T4-A's shared OpenAI-compatible slot): `/provider` warns and offers removal. */
  legacyKeys: z.array(z.strictObject({ secretName: secretNameSchema, moveTo: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u) })).max(16).readonly().prefault([]),
  /** What a connected model's invocation profile starts with (data; the person can change the written profile on the governed config path). */
  profileDefaults: z.strictObject({ requestMaxBytes: positive, responseMaxBytes: positive, timeoutMs: positive, maxInFlight: positive,
    maxOutputTokens: positive, currency: z.string().regex(/^[A-Z]{3}$/u), deliveryHeadroomBytes: positive }),
  billingOrder: z.array(z.enum(PROVIDER_CONNECT_BILLING)).length(PROVIDER_CONNECT_BILLING.length).refine(rows => new Set(rows).size === rows.length).prefault(asset.billingOrder as (typeof PROVIDER_CONNECT_BILLING[number])[]),
  kinds: z.array(kindSchema).min(1).readonly() }).readonly();
export type ProviderConnectKind = z.infer<typeof kindSchema>;
export type ProviderConnectRegistry = z.infer<typeof registrySchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const PROVIDER_CONNECT_REGISTRY_VERSION = 4;
const billingFirst = (input: ProviderConnectRegistry): ProviderConnectRegistry => Object.freeze({ ...input,
  kinds: Object.freeze([...input.kinds].sort((a, b) => input.billingOrder.indexOf(a.billing) - input.billingOrder.indexOf(b.billing))) });
/** Parsed once at load: a malformed data file fails the import, never a later connect. */
const registry = billingFirst(registrySchema.parse(asset));
export const PROVIDER_CONNECT_KINDS: readonly ProviderConnectKind[] = Object.freeze(registry.kinds);
/** A CLI subscription a person signs in to through that CLI itself. */
export const providerHeadlessLogin = (kind: ProviderConnectKind): boolean => Boolean(kind.connect?.personOnly && (kind.connect.adapter === 'native-cli-headless' || kind.connect.headless));
/** The rows a person can choose in `/provider`, by the window's own rule; the chat offers the same ones. */
export const PROVIDER_CONNECT_LISTED = Object.freeze(PROVIDER_CONNECT_KINDS.filter(kind => providerHeadlessLogin(kind) || kind.presentation === 'listed'));
/** The check's time bound and how much of a refusal body is read to classify it (data, not code). */
export const PROVIDER_CONNECT_LIMITS = Object.freeze({ ...registry.limits });
export const PROVIDER_CONNECT_LEGACY_KEYS = registry.legacyKeys;
/** The shipped registry (T4-B `models connect` reads kinds and profile defaults from it; a test may hand its own through the composition port). */
export const PROVIDER_CONNECT_REGISTRY: ProviderConnectRegistry = registry;
/** A registry document parsed by the same schema (test and Enterprise overlays use it; a malformed one throws). */
export function parseProviderConnectRegistry(input: unknown): ProviderConnectRegistry { return billingFirst(registrySchema.parse(input)); }
export function providerConnectKind(id: string): ProviderConnectKind | null {
  return PROVIDER_CONNECT_KINDS.find(kind => kind.id === id) ?? null;
}
/**
 * The secret-store name of one connection's key (Jev da5312fb): a vendor row's own fixed name, or for the generic row the prefix plus the chosen
 * endpoint's host (and a non-default port), upper-cased with every other character as `_` — e.g. `https://llm.example.com:8443/v1` →
 * `DECKENT_OAICOMPAT_LLM_EXAMPLE_COM_8443`. Shown before anything is saved; null when the kind keeps no key or the address is not valid.
 */
export function providerConnectSecretName(kind: ProviderConnectKind, endpoint: string | null): string | null {
  if (!kind.key) return null;
  if (kind.key.secretName !== null) return kind.key.secretName;
  const derive = kind.key.derive;
  if (!derive || endpoint === null) return null;
  const checked = providerEndpoint(endpoint);
  if (!checked.ok) return null;
  const url = new URL(checked.base);
  const host = `${url.hostname.replace(/^\[|\]$/gu, '')}${url.port ? `_${url.port}` : ''}`.toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
  const name = `${derive.prefix}${host}`.slice(0, 128).replace(/_+$/u, '');
  return SECRET_NAME.test(name) && name.length > derive.prefix.length ? name : null;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ProviderEndpointRefusal = 'url-invalid' | 'url-credentials' | 'url-query' | 'url-insecure-remote' | 'url-scheme-refused';
/**
 * The endpoint rule of a typed base URL: https anywhere, plain http only to literal 127.0.0.1 / [::1];
 * no credentials, query or fragment in the URL (the key travels only in its header). Returns the canonical base without a trailing slash.
 */
export function providerEndpoint(text: string): Readonly<{ ok: true; base: string }> | Readonly<{ ok: false; reason: ProviderEndpointRefusal }> {
  let parsed: URL;
  try { parsed = new URL(text.trim()); } catch { return { ok: false, reason: 'url-invalid' }; }
  if (parsed.username || parsed.password) return { ok: false, reason: 'url-credentials' };
  if (parsed.search || parsed.hash || text.includes('?') || text.includes('#')) return { ok: false, reason: 'url-query' };
  if (parsed.protocol === 'http:' && !isLiteralLoopbackHostname(parsed.hostname)) return { ok: false, reason: 'url-insecure-remote' };
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false, reason: 'url-scheme-refused' };
  const path = parsed.pathname.replace(/\/+$/u, '');
  // An OpenAI-compatible base is often given with its `/v1`; the probe path already carries it.
  return { ok: true, base: `${parsed.origin}${path.endsWith('/v1') ? path.slice(0, -3) : path}` };
}

/** Terminal text chat requires explicit connection-registry admission; a role connection alone never grants it. */
export const terminalTextChatFamilies: readonly string[] = Object.freeze(PROVIDER_CONNECT_KINDS.flatMap(kind =>
  kind.connect?.protocolFamily && (kind.connect.terminalTextChat || nativeCliHeadless(kind.connect.protocolFamily) && nativeCliAgent(kind.connect.protocolFamily)) ? [kind.connect.protocolFamily] : []));
