import { afterEach, describe, expect, it } from 'vitest';
import { endpointMayCarryKey } from '#domain/index.js';
import { createServer, type Server } from 'node:http';
import { PROVIDER_CONNECT_KINDS, PROVIDER_CONNECT_REGISTRY, parseProviderConnectRegistry, ProviderProbeError, probeProviderConnection, providerConnectKind, providerConnectSecretName, providerEndpoint, providerProbeRejection,
  connectionAdapter, providerConnectModelPriced, readProviderConnectSeed, type ProviderProbeFetch } from '#adapters/core/provider-connect/index.js';

// T4 PROVIDER-CONNECT: the connection check is one free request that needs the key, mapped to the secret lane's rejection kinds. The key is a
// canary: it may reach only the request header, never a result, an error or anything the caller could print.
const CANARY = 'sk-canary-T4-6f1d2e9c0b7a';
const servers: Server[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve())); });

function fakeFetch(status: number, body = '', seen: { url: string; headers: Record<string, string>; redirect: string }[] = []): ProviderProbeFetch {
  return async (url, init) => { seen.push({ url, headers: init.headers, redirect: init.redirect }); return new Response(body || null, { status }); };
}

describe('provider connection check', () => {
  it.each(['localhost', '192.168.1.5', '172.28.64.1'])('refuses HTTP to %s before any request; HTTPS still validates', async host => {
    expect(providerEndpoint(`http://${host}:8000/v1`)).toEqual({ ok: false, reason: 'url-insecure-remote' });
    expect(providerEndpoint(`https://${host}:8000/v1`)).toEqual({ ok: true, base: `https://${host}:8000` });
    const seen: { url: string; headers: Record<string, string>; redirect: string }[] = [];
    await expect(probeProviderConnection({ kind: 'local-openai', endpoint: `http://${host}:8000/v1`, key: null },
      { fetch: fakeFetch(200, '{}', seen) })).rejects.toMatchObject({ code: 'PROVIDER_ENDPOINT_INVALID' });
    expect(seen).toEqual([]);
  });

  it.each(['127.0.0.1', '[::1]'])('accepts plain HTTP only at literal loopback %s', host => {
    expect(providerEndpoint(`http://${host}:8000/v1`)).toEqual({ ok: true, base: `http://${host}:8000` });
  });

  it('lists the vendor rows, the generic and local rows and ChatGPT sign-in open for chat (FIX8b), each with its own store name (T4-B, Jev da5312fb)', () => {
    expect(PROVIDER_CONNECT_KINDS.map(kind => [kind.id, kind.available])).toEqual([['claude-cli-subscription', true], ['chatgpt-login', true], ['codex-cli-subscription', true], ['cursor-cli-subscription', true], ['local-openai', true], ['anthropic-api', true], ['openai-api', true], ['deepseek-api', true], ['zai-api', true],
      ['zai-cn-api', true], ['openrouter', true], ['openai-compatible', true]]);
    const fixed = PROVIDER_CONNECT_KINDS.filter(item => item.available && item.key?.secretName).map(kind => kind.key!.secretName!);
    // Every vendor keeps its own key: connecting one never overwrites another's.
    expect(new Set(fixed).size).toBe(fixed.length);
    for (const name of fixed) expect(name).toMatch(/^DECKENT_[A-Z_]+$/u);
    // Z.ai documents no free read (no models list): its rows have no probe; the subscription CLI row has no key to check (its preflight proves the
    // login without a model call); every other available row has one.
    expect(PROVIDER_CONNECT_KINDS.filter(kind => kind.available && kind.probe === null).map(kind => kind.id)).toEqual(['claude-cli-subscription', 'chatgpt-login', 'codex-cli-subscription', 'cursor-cli-subscription', 'zai-api', 'zai-cn-api']);
    for (const kind of PROVIDER_CONNECT_KINDS.filter(item => item.available && item.probe)) expect(kind.probe!.path).toMatch(/^\/(v1\/models|models|api\/v1\/key)/u);
    expect(PROVIDER_CONNECT_KINDS.filter(kind => kind.connect?.seed).map(kind => [kind.id, kind.connect!.seed]))
      .toEqual([['claude-cli-subscription', 'claude-cli-subscription'], ['codex-cli-subscription', 'codex-cli-subscription'], ['cursor-cli-subscription', 'cursor-cli-subscription'], ['anthropic-api', 'anthropic-api'], ['openai-api', 'openai-api'], ['deepseek-api', 'deepseek-api'], ['zai-api', 'zai-api'], ['zai-cn-api', 'zai-cn-api'], ['openrouter', 'openrouter-api']]);
  });

  it('the generic row derives one key name per endpoint host, shown before saving; vendor rows keep their fixed name', () => {
    const generic = providerConnectKind('openai-compatible')!;
    expect(providerConnectSecretName(generic, 'https://llm.example.com/v1')).toBe('DECKENT_OAICOMPAT_LLM_EXAMPLE_COM');
    expect(providerConnectSecretName(generic, 'https://llm.example.com:8443')).toBe('DECKENT_OAICOMPAT_LLM_EXAMPLE_COM_8443');
    expect(providerConnectSecretName(generic, 'https://gw-1.corp.example/openai/v1')).toBe('DECKENT_OAICOMPAT_GW_1_CORP_EXAMPLE');
    expect(providerConnectSecretName(generic, 'http://127.0.0.1:8000')).toBe('DECKENT_OAICOMPAT_127_0_0_1_8000');
    expect(providerConnectSecretName(generic, 'http://[::1]:9000')).toBe('DECKENT_OAICOMPAT_1_9000');
    // Not a valid address, or none yet: no name (nothing can be saved).
    expect(providerConnectSecretName(generic, 'http://10.0.0.2:8000')).toBeNull();
    expect(providerConnectSecretName(generic, null)).toBeNull();
    const long = providerConnectSecretName(generic, `https://${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.example`)!;
    expect(long.length).toBeLessThanOrEqual(128); expect(long).toMatch(/^DECKENT_OAICOMPAT_A+_B+/u);
    expect(providerConnectSecretName(providerConnectKind('deepseek-api')!, 'https://anything.example')).toBe('DECKENT_DEEPSEEK_KEY');
  });

  it('every packaged seed parses; each model builds a valid profile adapter with its published tariff, or is refused when no verified price exists', async () => {
    // A CLI kind (no address, no key) builds its adapter part in its own connect step (model-connect-headless.test.ts); here it is refused.
    for (const kind of PROVIDER_CONNECT_KINDS.filter(item => item.connect?.seed && item.connect.chatPath === null)) {
      expect(() => connectionAdapter(kind, { endpoint: '', credentialRef: null, nativeId: 'x', maxOutputTokens: 1, currency: 'USD' })).toThrow('MODEL_CONNECT_DEFINITION_INVALID');
    }
    for (const kind of PROVIDER_CONNECT_KINDS.filter(item => item.connect?.seed && item.connect.chatPath !== null)) {
      const seed = await readProviderConnectSeed(kind.connect!.seed!), checked = providerEndpoint(kind.endpoint.default!);
      if (!checked.ok) throw new Error(kind.id);
      for (const model of seed.providers.flatMap(provider => provider.models)) {
        const build = () => connectionAdapter(kind, { endpoint: `${checked.base}${kind.connect!.chatPath}`, credentialRef: kind.key!.secretName, nativeId: model.nativeId,
          maxOutputTokens: (model as { maxOutputTokens?: number | null }).maxOutputTokens ?? 32768, currency: 'USD' });
        // Stage 1: a remote model is connected only with a verified published price (the table is pinned in provider-connect-tariff.test.ts).
        if (!providerConnectModelPriced(kind, model.nativeId)) {
          // Anthropic's existing refusal for an unknown tariff also applies to retiring catalog-only rows.
          expect(build).toThrow(kind.connect!.adapter === 'anthropic-messages-http' ? 'MODEL_CONNECT_TARIFF_UNKNOWN' : 'MODEL_CONNECT_TARIFF_UNVERIFIED');
          continue;
        }
        const built = build();
        expect(built.tariff).toBe('published');
        if (['anthropic/claude-opus-5.6', 'anthropic/claude-sonnet-5.6'].includes(model.nativeId))
          expect(built.adapter.definition).toMatchObject({ maxOutputTokens: 128000, dialect: { tokenLimitField: 'max_tokens' },
            tariff: { kind: 'openrouter-endpoint', endpointTag: 'anthropic', metadataEndpoint: `https://openrouter.ai/api/v1/models/${model.nativeId}/endpoints` } });
        if (model.nativeId === 'gpt-6.3-astra') expect(built.adapter.definition).toMatchObject({ endpoint: 'https://api.openai.com/v1/responses',
          maxOutputTokens: 128000, dialect: { protocol: 'responses', reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], reasoningEffort: 'medium' } });
        // FABLE52: connecting the new exact id uses the verified 2026-11-09 prices and its full output bound.
        if (model.nativeId === 'claude-fable-5-2') expect(built.adapter.definition).toMatchObject({ maxOutputTokens: 128_000,
          tariff: { modelId: model.nativeId, usdPerMTok: { input: '8', cacheWrite5m: '10', cacheWrite1h: '16', cacheRead: '0.2', output: '40' } } });
        expect(JSON.stringify(built.adapter.definition)).toContain(kind.key!.secretName!);
      }
    }
    await expect(readProviderConnectSeed('../policy')).rejects.toMatchObject({ code: 'MODEL_CONNECT_SEED_UNAVAILABLE' });
    // K4: the OpenRouter seed (verified exact ids) parses as a catalog document; it also connects through the OpenAI-chat v5 row.
    const openrouter = await readProviderConnectSeed('openrouter-api');
    expect(openrouter.providers[0]!.models.map(model => model.nativeId)).toEqual(['anthropic/claude-fable-5.1', 'anthropic/claude-haiku-5.5', 'anthropic/claude-opus-5.5',
      'anthropic/claude-opus-5.6', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-5.6', 'deepseek/deepseek-v4.1-flash', 'openai/gpt-6-astra', 'openai/gpt-6-luna', 'openai/gpt-6.1-sol', 'openai/gpt-6.3-astra', 'z-ai/glm-5.3']);
  });

  it('a provider without a free read sends nothing: the key is kept unverified', async () => {
    const seen: Parameters<typeof fakeFetch>[2] = [];
    expect(await probeProviderConnection({ kind: 'zai-api', endpoint: null, key: CANARY }, { fetch: fakeFetch(200, '{}', seen) }))
      .toEqual({ outcome: 'ok', httpStatus: null, key: 'unverified' });
    expect(seen).toEqual([]);
  });

  it('sends the key only in the kind\'s own header, to its own endpoint, without following redirects', async () => {
    const seen: Parameters<typeof fakeFetch>[2] = [];
    expect(await probeProviderConnection({ kind: 'anthropic-api', endpoint: 'https://evil.example', key: CANARY }, { fetch: fakeFetch(200, '{}', seen) }))
      .toEqual({ outcome: 'ok', httpStatus: 200, key: 'verified' });
    expect(await probeProviderConnection({ kind: 'openrouter', endpoint: null, key: CANARY }, { fetch: fakeFetch(200, '{}', seen) })).toMatchObject({ outcome: 'ok' });
    expect(seen[0]).toEqual({ url: 'https://api.anthropic.com/v1/models?limit=1', redirect: 'manual',
      headers: { accept: 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': CANARY } });
    expect(seen[1]).toEqual({ url: 'https://openrouter.ai/api/v1/key', redirect: 'manual', headers: { accept: 'application/json', authorization: `Bearer ${CANARY}` } });
  });

  it('maps every refusal to its typed kind and never returns the key or the body', async () => {
    const cases: [number, string, string][] = [[401, '', 'credential-rejected'], [403, '', 'access-denied'], [402, '', 'spend-limit'],
      [429, '{"error":{"type":"rate_limit_error","details":{"error_code":"enforced_spend_limit_reached"}}}', 'spend-limit'],
      [429, '{"error":{"code":"insufficient_quota"}}', 'spend-limit'], [429, '{"error":{"type":"rate_limit_error"}}', 'rate-limit'], [429, '{"error":{"code":"rate_limit_exceeded"}}', 'rate-limit'], [429, '', 'limit-reached'],
      // Astra 2026-10-08: a 429 whose body is unreadable or names no known limit is an unknown limit, never guessed as a rate limit.
      [429, 'not json', 'limit-reached'], [429, '{"error":{"type":"overloaded"}}', 'limit-reached'],
      [400, '{"error":{"type":"invalid_request_error","message":"You have reached your specified workspace API usage limits until 2026-11-01"}}', 'spend-limit'], [400, '{}', 'unexpected'],
      [302, '', 'unexpected'], [404, '', 'unexpected'], [503, '', 'unreachable']];
    for (const [status, body, outcome] of cases) {
      const result = await probeProviderConnection({ kind: 'openai-api', endpoint: null, key: CANARY }, { fetch: fakeFetch(status, body) });
      expect(result).toEqual({ outcome, httpStatus: status, key: 'unverified', cause: status === 302 ? 'redirect' : outcome === 'unexpected' || outcome === 'unreachable' ? 'http-status' : outcome });
      expect(JSON.stringify(result)).not.toContain(CANARY);
    }
    expect(providerProbeRejection(429, null)).toBe('limit-reached');
    // A body that echoes the key is read for its error code only; nothing of it comes back.
    const echoed = await probeProviderConnection({ kind: 'openai-api', endpoint: null, key: CANARY },
      { fetch: fakeFetch(429, `{"error":{"type":"rate_limit_error","message":"key ${CANARY} is rate limited"}}`) });
    expect(echoed).toEqual({ outcome: 'rate-limit', httpStatus: 429, key: 'unverified', cause: 'rate-limit' }); expect(JSON.stringify(echoed)).not.toContain(CANARY);
  });

  it('a network failure or a timeout is unreachable without any detail; a caller abort is the caller\'s', async () => {
    const failing: ProviderProbeFetch = async () => { throw new Error(`connect ECONNREFUSED with ${CANARY}`); };
    const result = await probeProviderConnection({ kind: 'openai-api', endpoint: null, key: CANARY }, { fetch: failing });
    expect(result).toEqual({ outcome: 'unreachable', httpStatus: null, key: 'unverified', cause: 'network' }); expect(JSON.stringify(result)).not.toContain(CANARY);
    const abort = new AbortController(); abort.abort();
    await expect(probeProviderConnection({ kind: 'openai-api', endpoint: null, key: CANARY }, { fetch: failing, signal: abort.signal })).rejects.toThrow();
  });

  it('refuses before any request: an unavailable kind, a missing required key, an endpoint that would leak the key', async () => {
    const seen: Parameters<typeof fakeFetch>[2] = [];
    const refused = async (input: Parameters<typeof probeProviderConnection>[0]) => {
      const error = await probeProviderConnection(input, { fetch: fakeFetch(200, '', seen) }).then(() => null, (caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProviderProbeError); expect(String((error as Error).message) + JSON.stringify(error)).not.toContain(CANARY);
      return (error as ProviderProbeError).code;
    };
    expect(await refused({ kind: 'chatgpt-login', endpoint: null, key: CANARY })).toBe('PROVIDER_KIND_UNAVAILABLE');
    expect(await refused({ kind: 'nope', endpoint: null, key: CANARY })).toBe('PROVIDER_KIND_UNAVAILABLE');
    expect(await refused({ kind: 'anthropic-api', endpoint: null, key: '' })).toBe('PROVIDER_KEY_REQUIRED');
    expect(await refused({ kind: 'local-openai', endpoint: 'http://192.168.1.5:8000', key: CANARY })).toBe('PROVIDER_ENDPOINT_INVALID');
    expect(await refused({ kind: 'local-openai', endpoint: 'https://user:pw@host.example', key: CANARY })).toBe('PROVIDER_ENDPOINT_INVALID');
    expect(await refused({ kind: 'local-openai', endpoint: null, key: null })).toBe('PROVIDER_ENDPOINT_INVALID');
    expect(seen).toEqual([]);
    expect(providerEndpoint('http://127.0.0.1:8000/v1/')).toEqual({ ok: true, base: 'http://127.0.0.1:8000' });
    expect(providerEndpoint('https://gw.example/openai/v1')).toEqual({ ok: true, base: 'https://gw.example/openai' });
    expect(providerEndpoint('https://gw.example/v1?key=x')).toEqual({ ok: false, reason: 'url-query' });
    // G2-7: the one rule every key path asks — https only; plain http (literal loopback included) and an unparsable address never carry a key.
    expect(['https://api.example', 'https://127.0.0.1:8443/v1'].map(url => endpointMayCarryKey(url))).toEqual([true, true]);
    expect(['http://127.0.0.1:8000', 'http://[::1]:8000/v1', 'http://api.example', 'not a url', 'ftp://x'].map(url => endpointMayCarryKey(url))).toEqual([false, false, false, false, false]);
  });

  // G2-7 (owner 2026-10-18, "no key over plain http"): the one key rule (`endpointMayCarryKey`) — the check sends no key to a plain-http server,
  // loopback included, like discovery, the invocation profile and the call; a key given for one is refused before any request.
  it('checks a real local server over loopback without a key; a key for it is refused before any request reaches the server', async () => {
    const server = createServer((req, res) => {
      const auth = req.headers['authorization'];
      if (req.url !== '/v1/models') { res.writeHead(404).end(); return; }
      if (auth === undefined) { res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}'); return; }
      res.writeHead(auth === `Bearer ${CANARY}` ? 200 : 401, { 'content-type': 'application/json' }).end('{"data":[]}');
    });
    servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('FIXTURE_ADDRESS');
    const endpoint = `http://127.0.0.1:${address.port}/v1`;
    let requests = 0; server.on('request', () => { requests++; });
    for (const key of [CANARY, 'wrong']) {
      await expect(probeProviderConnection({ kind: 'local-openai', endpoint, key })).rejects.toMatchObject({ code: 'PROVIDER_KEY_INSECURE' });
    }
    expect(requests).toBe(0);
    expect(await probeProviderConnection({ kind: 'local-openai', endpoint, key: null })).toEqual({ outcome: 'ok', httpStatus: 200, key: 'none' });
    expect(await probeProviderConnection({ kind: 'local-openai', endpoint, key: '' })).toEqual({ outcome: 'ok', httpStatus: 200, key: 'none' }); // an empty field is no key
    expect(requests).toBe(2);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve())); servers.splice(0);
    expect(await probeProviderConnection({ kind: 'local-openai', endpoint, key: null }, { timeoutMs: 2000 })).toMatchObject({ outcome: 'unreachable', httpStatus: null });
  });
});

it('reads v2 overlays as v4 and orders billing classes from registry data with a conservative missing class', () => {
  const registry = JSON.parse(JSON.stringify(PROVIDER_CONNECT_REGISTRY)); registry.schemaVersion = 2;
  delete registry.billingOrder;
  for (const kind of registry.kinds) delete kind.billing;
  const legacy = parseProviderConnectRegistry(registry);
  expect(legacy.schemaVersion).toBe(4); expect(legacy.kinds.every(kind => kind.billing === 'metered')).toBe(true);
  expect(PROVIDER_CONNECT_KINDS.filter(kind => kind.billing === 'subscription' && kind.presentation === 'listed').map(kind => kind.id))
    .toEqual(['claude-cli-subscription']);
  expect(providerConnectKind('chatgpt-login')).toMatchObject({ available: true, presentation: 'beta' });
  expect(providerConnectKind('codex-cli-subscription')).toMatchObject({ available: true, presentation: 'hidden' });
  expect(providerConnectKind('cursor-cli-subscription')).toMatchObject({ available: true, presentation: 'beta' });
  const swapped = parseProviderConnectRegistry({ ...PROVIDER_CONNECT_REGISTRY, billingOrder: ['metered', 'local', 'subscription'] });
  expect(swapped.kinds[0]!.id).toBe('anthropic-api');
});
