import { CodedError, redactJsonFields } from '#platform/index.js';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface BridgeDelivery {
  beforeWrite?(frame: string): (() => void) | undefined;
  sent?(frame: string): void;
}

/** Protocol codes only; person-facing explanations belong to the shared reason catalogs. */
export function refuseBridge(response: ServerResponse, status: number, reason: string): void {
  if (response.headersSent) { response.destroy(); return; }
  response.writeHead(status, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify({ jsonrpc: '2.0', id: null,
    error: { code: -32000, message: reason, data: { reason } } }));
}

/** Bounded before JSON parsing, including chunked uploads; never retain a rejected body. */
export async function bridgeBody(request: IncomingMessage, maxBytes: number, count: (bytes: number) => boolean): Promise<unknown> {
  const length = request.headers['content-length'];
  if (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > maxBytes)) throw new CodedError('NATIVE_BRIDGE_BODY_LIMIT');
  const chunks: Buffer[] = []; let size = 0;
  await new Promise<void>((resolve, reject) => {
    const clean = () => { request.off('data', data); request.off('end', end); request.off('error', error); request.off('aborted', aborted); };
    const error = () => { clean(); reject(new CodedError('NATIVE_BRIDGE_BODY_LIMIT')); };
    const aborted = () => error();
    const end = () => { clean(); resolve(); };
    const data = (bytes: Buffer) => {
      size += bytes.length;
      if (size > maxBytes || !count(bytes.length)) { request.pause(); error(); return; }
      chunks.push(bytes);
    };
    request.on('data', data); request.once('end', end); request.once('error', error); request.once('aborted', aborted);
  });
  const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  // The bridge tracks one delivery per POST. Batch members would bypass that binding.
  if (Array.isArray(body)) throw new CodedError('NATIVE_BRIDGE_REQUEST_INVALID');
  return body;
}

/** Hold a complete SSE frame before forwarding it. Backpressure never grows an unbounded queue. */
export async function bridgeResponse(source: Response, target: ServerResponse, maxBytes: number, count: (bytes: number) => boolean, project: (text: string) => string, delivery: BridgeDelivery): Promise<void> {
  for (const [name, value] of source.headers) target.setHeader(name, value);
  target.writeHead(source.status); target.flushHeaders();
  if (!source.body) { target.end(); return; }
  const reader = source.body.getReader(), sse = source.headers.get('content-type')?.includes('text/event-stream');
  const close = () => { void reader.cancel().catch(() => undefined); };
  target.once('close', close);
  let pending = Buffer.alloc(0);
  const send = async (bytes: Buffer) => {
    if (target.destroyed) return;
    const frame = bytes.toString('utf8');
    const payload = (data: string) => JSON.stringify(redactJsonFields(JSON.parse(data), project));
    const projected = Buffer.from(sse ? frame.replace(/^data: (.+)$/gm, (_, data: string) => 'data: ' + payload(data)) : payload(frame));
    if (projected.length > maxBytes || !count(projected.length)) throw new Error('NATIVE_BRIDGE_TRAFFIC_LIMIT');
    const release = delivery.beforeWrite?.(frame);
    let closed = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        closed = () => reject(new Error('NATIVE_BRIDGE_CLOSED'));
        target.once('close', closed);
        target.write(projected, error => error ? reject(error) : resolve());
      });
    } finally { target.off('close', closed); release?.(); }
    if (!target.destroyed) delivery.sent?.(projected.toString('utf8'));
  };
  try {
    while (!target.destroyed) {
      const { value, done } = await reader.read(); if (done) break;
      pending = Buffer.concat([pending, value]);
      if (sse) {
        for (let at = pending.indexOf('\n\n'); at >= 0; at = pending.indexOf('\n\n')) {
          if (at + 2 > maxBytes) throw new Error('NATIVE_BRIDGE_FRAME_LIMIT');
          await send(pending.subarray(0, at + 2)); pending = pending.subarray(at + 2);
        }
      }
      if (pending.length > maxBytes) throw new Error('NATIVE_BRIDGE_FRAME_LIMIT');
    }
    if (pending.length && !target.destroyed) await send(pending);
    if (!target.destroyed) target.end();
  } finally { target.off('close', close); await reader.cancel().catch(() => undefined); }
}
