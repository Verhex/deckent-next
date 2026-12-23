import { expect, it } from 'vitest';
import { createRuntimeRequestTransport } from '#engine/index.js';
import { ErrorRegistry, isCodedError } from '#platform/index.js';

// The last published service (v32) closes every newer envelope unanswered and answers its own describe.
function transport(delivered: boolean) {
  const lost = () => ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT'), versions: number[] = [];
  const send = createRuntimeRequestTransport({ globalFolder: async () => null, channel: () => undefined, failure: error => error,
    prepare: async () => ({ service: { responseMaxBytes: 65536, inputMaxBytes: 65536, headerTimeoutMs: 1000 } }),
    request: async (_context, request) => {
      versions.push(request.schemaVersion);
      if (Number(request.schemaVersion) !== 32) throw lost();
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
