import * as fs from 'node:fs/promises';
import { vi } from 'vitest';

// A renumbered directory has the same device through its path and an open descriptor.
export function simulateDevices(actual: typeof fs, observeDevice: (path: unknown) => bigint | null) {
  vi.mocked(fs.lstat).mockImplementation(async (...args) => {
    const info = await actual.lstat(...args), device = observeDevice(args[0]);
    return device !== null && typeof info.dev === 'bigint' ? Object.assign(info, { dev: device }) : info;
  });
  vi.mocked(fs.stat).mockImplementation(async (...args) => {
    const info = await actual.stat(...args), device = observeDevice(args[0]);
    return device !== null && typeof info.dev === 'bigint' ? Object.assign(info, { dev: device }) : info;
  });
  vi.mocked(fs.open).mockImplementation(async (...args) => {
    const handle = await actual.open(...args), device = observeDevice(args[0]);
    if (device !== null) {
      const stat = handle.stat.bind(handle);
      vi.spyOn(handle, 'stat').mockImplementation(async options => {
        const info = await stat(options);
        return typeof info.dev === 'bigint' ? Object.assign(info, { dev: device }) : info;
      });
    }
    return handle;
  });
}
