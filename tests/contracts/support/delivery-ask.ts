import { deliveryAskClient } from '#engine/index.js';

const never = async () => { throw new Error('a job without a permit reaches neither the service nor the record'); };
/** The production answer for a part whose job carries no delivery permit: there is nothing to record and its card may open. */
export const unpermittedAsk = deliveryAskClient({ carriesPermit: async () => false, queued: async () => false, interactive: never, direct: never, carries: async () => null, call: never });
