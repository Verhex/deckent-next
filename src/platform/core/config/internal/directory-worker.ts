import { basename } from 'node:path';
import { DeckentError } from '#platform/core/errors/index.js';
import type { Locale } from '#platform/core/i18n/index.js';
import { changed, openConfigParent, type ConfigTarget } from './target.js';
import { assertLockOwner, lockAt } from './lock.js';
import { publishAt, type ConfigPublication } from './publication.js';
import type { DirectoryReply } from './directory-process.js';

const send = (reply: DirectoryReply) => { if (process.connected) process.send!(reply); };
const controller = new AbortController();
const signal = controller.signal;
let release!: () => void;
const released = new Promise<void>(resolve => { release = resolve; });
let publish!: (input: ConfigPublication | null) => void;
const publication = new Promise<ConfigPublication | null>(resolve => { publish = resolve; });
function finish() { publish(null); release(); }
process.once('disconnect', () => { controller.abort(); finish(); });

function failed(error: unknown) {
  const causeCode = error instanceof DeckentError ? (error.cause as NodeJS.ErrnoException | undefined)?.code : undefined;
  send(error instanceof DeckentError ? { failed: error.code, params: error.params ?? {}, ...(causeCode ? { causeCode } : {}) }
    : { failed: 'CONFIG_READ_IO_HOLD' });
}

async function run({ target, timeoutMs, locale }: { target: ConfigTarget; timeoutMs: number; locale?: Locale }) {
  const name = basename(target.path);
  const parent = await openConfigParent(name);
  try {
    if (parent.identity !== target.identity) changed();
    await lockAt(name, target.path, async nonce => {
      send({ ready: true, nonce });
      const input = await publication;
      if (input) {
        try { send({ backup: await publishAt(name, input, signal, () => assertLockOwner(name, nonce, process.pid)) }); }
        catch (error) { failed(error); }
      }
      // A failed publication may still leave caller cleanup inside the protected callback.
      await released;
    }, timeoutMs, { signal, ...(locale ? { locale } : {}), onWarning: warning => send({ warning }) });
  } finally { await parent.handle.close(); }
  send({ released: true });
}

process.once('message', (initial: Parameters<typeof run>[0]) => {
  process.on('message', (request: { publish?: ConfigPublication; abort?: boolean }) => {
    if (request.abort) controller.abort();
    else if (request.publish) publish(request.publish);
    else finish();
  });
  void run(initial).catch(failed).finally(() => { if (process.connected) process.disconnect(); });
});
