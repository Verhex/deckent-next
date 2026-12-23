import { expect, it } from 'vitest';
import { createRuntimeRequestTransport, isRuntimeServiceBoundedResultOperation, runtimeServiceOperationSchema, type RuntimeServiceOperation } from '#engine/index.js';
import { ErrorRegistry, isCodedError, type DeckentError } from '#platform/index.js';

type Reply = 'closed' | 'answers' | 'busy' | 'refuses';
/** What answers at the endpoint after a request was written and its connection dropped, as its replies to describe in each protocol. `delivered`: a stream
 * that already gave a first part. Whether that service is the one that took the request is not known here, as in the product. */
function service(replies: Readonly<Record<number, Reply>>, delivered = false) {
  const lost = () => ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT'), sent: string[] = [];
  const drop = async (_context: unknown, request: { operation: string }, sink?: (parts: readonly never[]) => void) => { sent.push(request.operation); if (delivered && typeof sink === 'function') sink([]); throw lost(); };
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
    expect([operation, isCodedError(error, 'LOCAL_RUNTIME_TRANSPORT'), (error as DeckentError).params?.['service']]).toEqual([operation, true, undefined]); expect(current.sent).toEqual([operation]);
  }
});
// The review's case: a v35 service accepts the request, its connection drops, and a v32 service answers at that endpoint. The answers prove who listens
// now, never who took the request: every operation (one answer, or a stream before or after its first part) stays unknown and only names what it saw.
it.each([false, true])('an older service that answers later never turns a written request into "nothing was run" (stream delivered: %s)', async delivered => {
  for (const operation of operations) {
    const later = service({ 32: 'answers', 31: 'answers' }, delivered), error = await later.fail(operation) as DeckentError;
    expect([operation, error]).toMatchObject([operation, { code: 'LOCAL_RUNTIME_TRANSPORT', params: { service: 32, client: 35 } }]); expect(later.sent).toEqual([operation]);
    for (const [locale, first, claim] of [['en', 'check the recorded work', /nothing was run/iu], ['tr', 'kayıtlı işleri kontrol edin', /hiçbir şey çalıştırılmadı/iu]] as const) {
      const { message } = error.localize!(locale);
      expect(message.indexOf(first)).toBeGreaterThan(0); expect(message.indexOf('deckent runtime restart')).toBeGreaterThan(message.indexOf(first)); expect(message).not.toMatch(claim);
    }
  }
});
