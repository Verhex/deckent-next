import { join } from 'node:path';
import { sealedDocument } from '#adapters/core/secret-store/index.js';
import { withPrivateKeyFile } from '#adapters/core/local-keyring/index.js';
import { sha256, writeTextAtomic } from '#platform/index.js';

/** Codec-only fixture for legacy envelopes. Never registered as a host trust source. */
export function legacyEnvelope(root: string, platform: string = process.platform) {
  return sealedDocument({ root, platform }, {
    async check(directory, data) {
      // A missing/unsafe key still reaches the codec's typed key-custody check.
      return data && await withPrivateKeyFile(directory, 'secrets.key', false, key => sha256(key)).catch(() => 'absent');
    },
    async publish(_root, _data, encode, write) { await write(await encode()); },
    async confirms() { return false; },
    async weak() { return false; },
    async bind(text) { await writeTextAtomic(join(root, 'personal-store-binding.v1.json'), text); },
  });
}
