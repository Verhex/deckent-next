import { loadedRunSchema, type RunSnapshot } from '#domain/index.js';
import { RunStoreError } from '#engine/index.js';
import { decodeStored } from './options.js';
/** One canonical row decoder for Run writers and cross-scope resource occupancy readers: identity always, plus the caller's checks and code. */
export const decodeLedgerRunSnapshot = (snapshot: unknown, scopeId: string, runId: string, error: () => Error = () => new RunStoreError('RUN_STORE_CORRUPT'),
  matches: (run: RunSnapshot) => boolean = () => true) =>
  decodeStored(loadedRunSchema, snapshot, error, value => value.identity.scopeId === scopeId && value.identity.runId === runId && matches(value));
/** The slots a Run whose record cannot be read may still hold: one for each of its tasks, never released on a guess. None once its list class,
 * derived by the writer of its last readable record, says that it ended (a terminal Run holds no open task). */
export const damagedRunSlots = (tasks: number, listClass: unknown) => typeof listClass === 'string' && /^(?:closed|failed):/u.test(listClass) ? 0 : tasks;
