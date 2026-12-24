// A fresh installation observes the same synthetic ext4 identity from the first publication onward.
import './store-machine.fixture.mjs';
import { registerHooks } from 'node:module';
registerHooks({
  load(url, context, next) {
    if (url.endsWith('/installation-files/internal/filesystem-identity.js')) {
      return { format: 'module', shortCircuit: true, source: `
        export * from '${url}?production';
        export async function inspectFilesystemIdentity() {
          return { status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } };
        }` };
    }
    return next(url, context);
  },
});
