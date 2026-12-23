import { expect, it } from 'vitest';
import { createRuntimeRequestTransport, isRuntimeServiceBoundedResultOperation, runtimeServiceOperationSchema, type RuntimeServiceOperation } from '#engine/index.js';
import { ErrorRegistry, isCodedError } from '#platform/index.js';

// The last published service (v32) closes every newer envelope unanswered and answers its own describe and v31's.
function transport(delivered: boolean) {
  const lost = () => ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT'), versions: number[] = [];
  const send = createRuntimeRequestTransport({ globalFolder: async () => null, channel: () => undefined, failure: error => error,
    prepare: async () => ({ service: { responseMaxBytes: 65536, inputMaxBytes: 65536, headerTimeoutMs: 1000 } }),
    request: async (_context, request) => {
      versions.push(request.schemaVersion);
      if (Number(request.schemaVersion) > 32) throw lost();
      return { schemaVersion: request.schemaVersion, requestId: request.requestId, ok: true, result: {} } as never;
    },
    stream: async (_context, _request, sink) => { if (delivered) sink([]); throw lost(); },
    turn: async (_context, _request, sink) => { if (delivered) sink([]); throw lost(); } });
  const failure = (stream: boolean) => send(stream ? 'invokeModelStream' : 'chatTurn', {}, { maxResultBytes: 1024 }, undefined, stream ? () => undefined : undefined, undefined, stream ? undefined : () => undefined)
    .then(() => null, (error: unknown) => error);
  return { failure, versions };
}

it.each([true, false])('says "nothing was run" for an older service only while nothing was delivered (stream: %s)', async stream => {
  const refused = transport(false);
  expect(await refused.failure(stream)).toMatchObject({ code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', params: { service: 32, client: 35 } });
  // A turn that already spoke was admitted: its lost end stays unknown, even when an older service answers a moment later.
  const interrupted = transport(true), error = await interrupted.failure(stream);
  expect(isCodedError(error, 'LOCAL_RUNTIME_TRANSPORT')).toBe(true); expect(interrupted.versions).toEqual([]);
});

type Reply = 'closed' | 'answers' | 'busy' | 'refuses';
/** One service as its answers to describe in each protocol; every other request is accepted and its connection then drops. */
function service(replies: Readonly<Record<number, Reply>>) {
  const lost = () => ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT'), sent: string[] = [];
  const drop = async (_context: unknown, request: { operation: string }) => { sent.push(request.operation); throw lost(); };
  const send = createRuntimeRequestTransport({ globalFolder: async () => null, channel: () => undefined, failure: error => error,
    prepare: async () => ({ service: { responseMaxBytes: 65536, inputMaxBytes: 65536, headerTimeoutMs: 1000 } }),
    request: async (context, request) => {
      if (request.operation !== 'describeService') return drop(context, request);
      const reply = replies[request.schemaVersion] ?? 'closed', head = { schemaVersion: request.schemaVersion, requestId: request.requestId };
      if (reply === 'closed') throw lost();
      return (reply === 'answers' ? { ...head, ok: true, result: {} } : { ...head, ok: false, error: reply === 'busy' ? { code: 'RUNTIME_SERVICE_BUSY', category: 'error' }
        : { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', category: 'error', params: { service: 35, client: request.schemaVersion } } }) as never;
    }, stream: drop, turn: drop });
  return { sent, fail: (operation: RuntimeServiceOperation) => send(operation, {}, isRuntimeServiceBoundedResultOperation(operation) ? { maxResultBytes: 1024 } : undefined, undefined,
    operation === 'invokeModelStream' ? () => undefined : undefined, undefined, operation === 'chatTurn' ? () => undefined : undefined).then(() => null, (error: unknown) => error) };
}
const operations = runtimeServiceOperationSchema.options.filter(operation => operation !== 'describeService' && operation !== 'shutdownService');
// A v35 service also answers a v32 describe: it accepted the request and lost its connection, so what it did is unknown whatever its next answers are.
it.each([
  ['is busy', { 35: 'busy', 32: 'answers', 31: 'refuses' }],
  ['answers', { 35: 'answers', 32: 'answers', 31: 'refuses' }],
  ['refuses', { 35: 'refuses', 32: 'answers', 31: 'refuses' }],
  ['drops one more connection', { 32: 'answers', 31: 'refuses' }],
  ['drops every connection but one', { 32: 'answers' }],
] satisfies [string, Record<number, Reply>][])('keeps the outcome unknown for every operation when the current service then %s', async (_name, replies) => {
  for (const operation of operations) {
    const current = service(replies), error = await current.fail(operation);
    expect([operation, isCodedError(error, 'LOCAL_RUNTIME_TRANSPORT')]).toEqual([operation, true]); expect(current.sent).toEqual([operation]);
  }
});
it('names a real v32 service for every operation, also while it is busy', async () => {
  for (const reply of ['answers', 'busy'] as const) for (const operation of operations)
    expect([operation, await service({ 32: reply, 31: reply }).fail(operation)]).toMatchObject([operation, { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', params: { service: 32, client: 35 } }]);
});
