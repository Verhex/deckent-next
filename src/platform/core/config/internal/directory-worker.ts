import { basename } from 'node:path';
import { DeckentError } from '#platform/core/errors/index.js';
import type { Locale } from '#platform/core/i18n/index.js';
import { changed, openConfigParent, type ConfigTarget } from './target.js';
import { lockAt } from './lock.js';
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

async function run({ target, timeoutMs, locale }: { target: ConfigTarget; timeoutMs: number; locale?: Locale }) {
  const name = basename(target.path);
  const parent = await openConfigParent(name);
  try {
    if (parent.identity !== target.identity) changed();
    await lockAt(name, target.path, async () => {
      send({ ready: true });
      const input = await publication;
      if (input) send({ backup: await publishAt(name, input, signal) });
      await released;
    }, timeoutMs, { signal, ...(locale ? { locale } : {}), onWarning: warning => send({ warning }) });
  } finally { await parent.handle.close(); }
  send({ released: true });
}

process.once('message', (initial: Parameters<typeof run>[0]) => {
  process.on('message', (request: { publish?: ConfigPublication; abort?: boolean }) => {
    if (request.abort) controller.abort();
    if (request.publish) publish(request.publish);
    else finish();
  });
  void run(initial).catch(error => {
    const causeCode = (error?.cause as NodeJS.ErrnoException | undefined)?.code;
    send(error instanceof DeckentError ? { failed: error.code, params: error.params ?? {}, ...(causeCode ? { causeCode } : {}) }
      : { failed: 'CONFIG_READ_IO_HOLD' });
  }).finally(() => { if (process.connected) process.disconnect(); });
});
