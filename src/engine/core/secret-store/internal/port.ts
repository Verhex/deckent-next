import type { Environment } from '#platform/index.js';
import type { PersonalCustodyEvidence, PersonalCustodyOwner } from './personal.js';

/**
 * SecretStore port v1 (SECRET-K1, keyring design option B). A backend keeps named secrets for one installation user; config holds only
 * `$DECK:NAME` references and every credential read resolves through the backend the installation selected. Contract for every backend:
 * - a value never appears in an error (message, params, cause), a log line, an audit record or a listing — only names do;
 * - refusals are typed `SECRET_*` codes (`SecretStoreErrorCode`), thrown as platform `DeckentError`s;
 * - `get` of an absent name is `undefined`, never a fallback to another backend;
 * - a backend that cannot write or enumerate says so in its descriptor and refuses with `SECRET_STORE_READ_ONLY` / `SECRET_STORE_UNSUPPORTED`.
 * - a bounded backend refuses a change that would leave a store it cannot read back with `SECRET_STORE_FULL`, changing nothing;
 * The port bumps only on an incompatible change of this interface.
 */
export const SECRET_STORE_PORT_VERSION = 1;
/** The `$DECK:NAME` reference grammar with a bound; `__proto__`-like names cannot match (upper case only). */
export const SECRET_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,127}$/;
export const SECRET_VALUE_MAX_BYTES = 65_536;
/** `<namespace>.secret-store.<name>@<version>`; Core owns the `core` namespace. */
export const SECRET_STORE_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*\.secret-store\.[a-z][a-z0-9-]*@[1-9][0-9]{0,5}$/;
/** The Core backends' ids (product data ids, not provider ids): the engine ranks them, the adapters register under them (KG3 F4). */
/** The main key a scheduled or required backup is sealed with. */
export const BACKUP_PASSPHRASE_SECRET = 'BACKUP_PASSPHRASE';
export const ENV_SECRET_STORE_ID = 'core.secret-store.env@1', FILE_SECRET_STORE_ID = 'core.secret-store.file@1', ENCRYPTED_FILE_SECRET_STORE_ID = 'core.secret-store.encrypted-file@1';
export type SecretStoreErrorCode = 'SECRET_NAME_INVALID' | 'SECRET_VALUE_INVALID' | 'SECRET_STORE_UNKNOWN' | 'SECRET_STORE_UNAVAILABLE'
  | 'SECRET_STORE_TRUST_REQUIRED' | 'SECRET_STORE_UNSAFE' | 'SECRET_STORE_CORRUPT' | 'SECRET_STORE_READ_ONLY' | 'SECRET_STORE_UNSUPPORTED' | 'SECRET_STORE_FULL'
  | 'SECRET_HELPER_INVALID' | 'SECRET_HELPER_DENIED' | 'SECRET_HELPER_TIMEOUT' | 'SECRET_HELPER_OUTPUT_LIMIT' | 'SECRET_HELPER_FAILED'
  | 'SECRET_STORE_PROTECTION_REQUIRED' | 'SECRET_PROJECT_VAULT_CLAIMED';

export interface SecretStoreDescriptor {
  /** The registry id this store was opened under (the audit names the backend by it). */
  readonly id: string;
  readonly writable: boolean;
  readonly enumerable: boolean;
  /** Trusted backend capability. Absence never proves encryption; permissions alone are insufficient for renewable sessions. */
  readonly encryptedAtRest?: true;
}
/** Versioned reserved namespace for renewable credential bundles, shared by every provider/Enterprise adapter. */
export const RENEWABLE_SECRET_PREFIX = 'DECKENT_CREDENTIAL_SESSION_';
/** A non-throwing health view for `doctor`: whether the store could be read now, and the typed reason when not. */
export interface SecretStoreInspection {
  readonly status: 'ready' | 'unavailable' | 'unsafe' | 'corrupt';
  readonly code: SecretStoreErrorCode | null;
  readonly reason?: string;
  readonly scope?: string;
  /** The folder of another installation that may still use a store closed here. */
  readonly installation?: string;
  /** A person allowed this open store on a disk that deckent does not recognize. */
  readonly weakDisk?: true;
}
export interface SecretStore {
  readonly descriptor: SecretStoreDescriptor;
  get(name: string): Promise<string | undefined>;
  /** Optional single-document read. The caller selects authorized names after checking presence, before seeing any values. */
  readSelected?(select: (has: (name: string) => boolean) => readonly string[]): Promise<readonly string[]>;
  set(name: string, value: string): Promise<void>;
  /** True when a stored secret was removed, false when none existed. */
  delete(name: string): Promise<boolean>;
  /** Sorted names; never values. */
  listNames(): Promise<readonly string[]>;
  inspect(): Promise<SecretStoreInspection>;
}
/** What a backend is opened with: the caller's environment and platform, and the installation (global) root when one resolves.
 * `vault` (PRE-8 v2, additive; port v1 stays): present when the store is a project vault — the vault's directory key and its anchor
 * identities — so a backend (an Enterprise vault) can serve per-project paths; absent for the installation's main vault. */
export interface SecretStoreContext { readonly env: Environment; readonly platform: string; readonly root: string | null;
  readonly vault?: { readonly key: string; readonly installationId: string; readonly projectId: string } }
/** One registered backend. `create` must not touch the store (opening is lazy); the store it returns must carry this `id`. */
export interface SecretStoreFactory { readonly id: string; create(context: SecretStoreContext): SecretStore }

export const isSecretName = (name: unknown): name is string => typeof name === 'string' && SECRET_NAME_PATTERN.test(name);
export const isSecretValue = (value: unknown): value is string => typeof value === 'string' && value.length > 0
  && Buffer.byteLength(value, 'utf8') <= SECRET_VALUE_MAX_BYTES;

/**
 * The installation's one consistency boundary for secret mutations (SECRET-STORE-SWITCH, Astra 2456 P1-1). Every change of a stored secret
 * and every store switch (selection read, copy, read back, publish, old-copy removal, leftover cleanup) runs inside `exclusive`, so a write can
 * never interleave with a move and be removed with the old copy. The section spans processes (several runtime services and the CLI share one
 * installation store); a wait it cannot get within its bound is the typed `SECRET_STORE_BUSY`, never a hang. Reference resolution stays
 * outside: before publication the old store holds every value, after it the new one does.
 */
export interface SecretCustody {
  /** Optional trusted host proof, never config claims: local backing, exclusive personal control, OS identity bound to this
   * principal/installation/company/scope, current store generation and completed cleanup. Called inside custody on every use.
   * Missing or rejected proof forbids personal renewable credentials; encryption/mode/UID alone are insufficient. */
  assertPersonal?: (store: SecretStoreDescriptor, owner: PersonalCustodyOwner) => Promise<PersonalCustodyEvidence>;
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** The installation's selected store id, read now (an absent selection is the environment backend); called inside `exclusive`. */
  selected(): Promise<string>;
}
