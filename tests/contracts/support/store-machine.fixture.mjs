// Disposable child only. Supply a stable Linux disk and a private account outside
// the copied trees, even on CI's overlay filesystem. Policy, audit, person witness,
// installation, store registration, file I/O and the signed journal are real.
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
const home = join(dirname(process.env.HOME), 'machine');
mkdirSync(home, { recursive: true, mode: 0o700 });
registerHooks({
  load(url, context, next) {
    if (url.endsWith('/secret-store/internal/machine-trust.js')) {
      return { format: 'module', shortCircuit: true, source: `
        export * from '${url}?production';
        import { machineStoreTrust as actual } from '${url}?production';
        export const machineStoreTrust = input => actual(input, {
          home: ${JSON.stringify(home)}, async unsafeStoreDirectory() { return null; },
          async observe() { return { device: '1', machine: 'a'.repeat(64), disk: 'b'.repeat(64), store: 'c'.repeat(64) }; }
        });` };
    }
    return next(url, context);
  },
});
