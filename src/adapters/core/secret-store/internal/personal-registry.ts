import { persistedString, persistedInteger, persistedUrl } from '#platform/index.js';
import { z } from 'zod';
import asset from './custody-registry.json' with { type: 'json' };
const positive = persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
export const PERSONAL_CUSTODY_REGISTRY = z.strictObject({ schemaVersion: z.literal(1), bindingFile: z.string().regex(/^[a-z][a-z0-9.-]+$/u),
  receipt: z.strictObject({ maxBytes: positive, maxStagingEntries: positive }).readonly(),
  probeTimeoutMs: positive, metadataMaxBytes: positive, recordMaxBytes: positive, ownersMax: positive, ownerPathMax: positive, waitingRefusalsMax: positive, waitingOtherMax: positive, hostMaxBytes: positive, deviceMaxDepth: positive, filesystemTypes: z.record(persistedString(z.string().min(1)), positive),
  /** Filesystem types by prefix, and NVMe controller transports, whose data lies on another computer or is shared by one. */
  remoteFilesystems: z.array(z.string().min(2)).min(1), remoteTransports: z.array(z.string().min(2)).min(1),
  localDevicePaths: z.array(z.string().startsWith('/')).min(1), remoteDevicePatterns: z.array(z.string().startsWith('/')).min(1),
  /** Whole names below `/dev/` that the kernel or udev gives network block devices and their partitions (`nbd0p1`, `rbd/pool/image`). A name that only
   * starts like one is a person's own. */
  remoteDeviceNames: z.array(z.string().regex(/^[a-z]+[\\/]/u)).min(1),
  source: persistedUrl(), observedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u) }).readonly().parse(asset);
export const STORE_RECEIPT_LIMITS = PERSONAL_CUSTODY_REGISTRY.receipt;
/** An installation's store-use receipt beside its identity: the digest of the canonical global folder whose store it used. */
export const STORE_RECEIPT_NAME = 'store-use.v1.json', storeReceiptBytes = (root: string) => Buffer.from(JSON.stringify({ schemaVersion: 1, root }));
