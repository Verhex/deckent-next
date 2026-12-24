import { bindGlobalFolder, isCodedError, withCheckedLock, type ConfigLoadOptions } from '#platform/index.js';
import { OAuthConnectionError, type OAuthConnectionLock } from '#engine/index.js';
import { SIWC_REFRESH_LOCK_WAIT_MS } from './registry.js';

/** Trusted composition supplies the installation custody path; the connection id cannot escape that directory. The lock is a write of its own: it is made only
 * in the global folder `options` selected. */
export function createSiwcConnectionLock(custodyPath: string, options: Pick<ConfigLoadOptions, 'env' | 'platform'>): OAuthConnectionLock {
  return async (id, work, signal) => {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(id)) throw new OAuthConnectionError('OAUTH_CONNECTION_INVALID');
    try {
      const { check } = await bindGlobalFolder(options, { create: true });
      return await withCheckedLock(`${custodyPath}.siwc-${id}`, work, SIWC_REFRESH_LOCK_WAIT_MS, check, { signal });
    }
    catch (error) {
      if (signal.aborted) throw new OAuthConnectionError('OAUTH_CONNECTION_CANCELLED');
      if (error instanceof OAuthConnectionError || isCodedError(error, 'CONFIG_CONCURRENT_REVISION_HOLD') || isCodedError(error, 'EFFECT_OUTCOME_UNKNOWN')) throw error;
      throw new OAuthConnectionError('OAUTH_CONNECTION_UNAVAILABLE');
    }
  };
}
