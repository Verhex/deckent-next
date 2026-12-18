import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { HttpConditionalEffectTarget } from '#adapters/index.js';

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }))); });

it('bounds the whole exchange: a slowly dripping target ends as an unknown outcome within the timeout, and reports its endpoint identity; a 202 is read from its status line and a cut, oversized or corrupt reply is never absence', async () => {
  const drip = (response: ServerResponse, status: number) => { response.writeHead(status); const timer = setInterval(() => response.write('x'), 20); response.on('close', () => clearInterval(timer)); };
  const cut = (response: ServerResponse, status: number) => { response.writeHead(status, { 'content-length': '100' }); response.write('x', () => response.socket?.destroy()); };
  const replies: Record<string, (response: ServerResponse) => void> = {
    'pending-large': response => { response.writeHead(202); response.end('x'.repeat(2048)); }, 'pending-cut': response => cut(response, 202), 'pending-drip': response => drip(response, 202),
    corrupt: response => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"status":"app'); },
    'absent-large': response => { response.writeHead(404); response.end('x'.repeat(2048)); }, 'absent-cut': response => cut(response, 404),
    absent: response => { response.writeHead(404); response.end(); }, applied: response => { response.writeHead(200); response.end('{"status":"applied","version":"\\"v2\\""}'); },
  };
  const server = createServer((request, response) => {
    const key = String(request.headers['idempotency-key'] ?? decodeURIComponent(request.url?.split('/idempotency/')[1] ?? ''));
    (replies[key] ?? (() => drip(response, 200)))(response);
  });
  servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/erp/`;
  const target = new HttpConditionalEffectTarget({ kind: 'records', baseUrl, timeoutMs: 300, responseMaxBytes: 1_000_000, idempotencyLookup: true });
  expect(target.identity()).toBe(`records@http://127.0.0.1:${(server.address() as AddressInfo).port}/erp`);
  const apply = (idempotencyKey: string, via = target) => via.apply({ target: { kind: 'records', id: 'PO-1' }, operation: { id: 'post', version: 1 }, idempotencyKey, expectedVersion: null, input: null });
  const started = Date.now();
  await expect(apply('k'.repeat(64))).rejects.toMatchObject({ code: 'EFFECT_TARGET_UNKNOWN' });
  expect(Date.now() - started).toBeLessThan(2_000);
  // KC-R3 (Astra M4R-2): a pending job stays pending however its body ends; only a complete 404 is absence (it permits a resend).
  const small = new HttpConditionalEffectTarget({ kind: 'records', baseUrl, timeoutMs: 300, responseMaxBytes: 64, idempotencyLookup: true });
  const looked: Record<string, unknown> = {}, sent: Record<string, unknown> = {};
  for (const key of Object.keys(replies)) looked[key] = await small.lookup({ kind: 'records', id: 'PO-1' }, key).then(found => found?.status ?? null, () => 'error');
  for (const key of ['pending-large', 'pending-drip']) {
    sent[key] = await apply(key, small).catch((error: { code: string; cause?: unknown }) => ({ code: error.code, cause: error.cause instanceof Error ? error.cause.message : null }));
  }
  expect({ looked, sent }).toEqual({
    looked: { 'pending-large': null, 'pending-cut': null, 'pending-drip': null, corrupt: null, 'absent-large': 'error', 'absent-cut': 'error', absent: 'absent', applied: 'applied' },
    sent: { 'pending-large': { code: 'EFFECT_TARGET_UNKNOWN', cause: null }, 'pending-drip': { code: 'EFFECT_TARGET_UNKNOWN', cause: null } },
  });
});

it('refuses a `.` or `..` target id before any request: a dot segment would leave {base}/records/ after URL normalisation (SEC F38)', async () => {
  const seen: string[] = [];
  const server = createServer((request, response) => { seen.push(request.url ?? ''); response.writeHead(200, { etag: 'v1' }); response.end('{}'); });
  servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/erp/`;
  const target = new HttpConditionalEffectTarget({ kind: 'records', baseUrl, timeoutMs: 2_000, responseMaxBytes: 1_000_000, idempotencyLookup: false });
  for (const id of ['..', '.']) {
    await expect(target.apply({ target: { kind: 'records', id }, operation: { id: 'post', version: 1 }, idempotencyKey: 'k'.repeat(64), expectedVersion: null, input: null }))
      .rejects.toMatchObject({ code: 'EFFECT_TARGET_REJECTED' });
    await expect(target.observe({ kind: 'records', id })).rejects.toMatchObject({ code: 'EFFECT_TARGET_REJECTED' });
  }
  expect(seen).toEqual([]);
  // A dotted id that is not a dot segment stays an ordinary record address.
  await target.observe({ kind: 'records', id: '...' });
  expect(seen).toEqual(['/erp/records/...']);
});
