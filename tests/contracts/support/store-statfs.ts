import type { FileHandle } from 'node:fs/promises';
/** What stat(2) and statfs(2) report. A test file installs it with `vi.mock('node:fs/promises', …)`: `type` because a case may not depend on the
 * filesystem of the test machine, `boot` for a restart that gives the same disk another device number. */
export const kernelStat: { type: number | null; boot: number } = { type: null, boot: 0 };
type Files = typeof import('node:fs/promises');
const restarted = <T>(info: T): T => {
  const found = info as { dev?: number | bigint };
  if (kernelStat.boot && found.dev !== undefined) found.dev = typeof found.dev === 'bigint' ? found.dev + BigInt(kernelStat.boot) : found.dev + kernelStat.boot;
  return info;
};
export const withKernelStat = (real: Files): Files => ({ ...real,
  stat: (async (...args: Parameters<Files['stat']>) => restarted(await real.stat(...args))) as Files['stat'],
  lstat: (async (...args: Parameters<Files['lstat']>) => {
    const info = restarted(await real.lstat(...args));
    // The cases lie here, because the product refuses /tmp; an account's home has no parent that everybody can write.
    return args[0] === '/dev/shm' && typeof info.mode === 'number' ? Object.assign(info, { mode: info.mode & ~0o1022 }) : info;
  }) as Files['lstat'],
  open: async (...args) => {
    const handle: FileHandle = await real.open(...args), stat = handle.stat.bind(handle) as (...options: unknown[]) => Promise<unknown>;
    return Object.assign(handle, { stat: async (...options: unknown[]) => restarted(await stat(...options)) }) as FileHandle;
  },
  statfs: (async (...args: Parameters<Files['statfs']>) => Object.assign(await real.statfs(...args), kernelStat.type === null ? {} : { type: kernelStat.type })) as Files['statfs'] });
