export { withSharedFileLock, withExclusiveFileLock, withDatabaseFileLock, type ExclusiveFileLock } from './internal/lock.js';
export { barrier, enterSharedFile, releaseGuard, acquisitionFailed, runUnderGuard } from './internal/shared.js';
export { ensurePrivateLockDirectory, cliLockHeld, legacyBusy, removeOwnMarker, type LegacyBusy } from './internal/marker.js';
