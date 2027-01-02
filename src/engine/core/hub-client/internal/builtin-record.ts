import { z } from 'zod';
import { catalogIdSchema, hubDigestSchema, hubPackageIdSchema, hubVersionSchema, identitySchema, signerPublicKeySchema } from '#domain/index.js';
import seed from './first-agents.json' with { type: 'json' };

const member = z.strictObject({ kind: z.enum(['agent', 'skill']), id: catalogIdSchema, version: z.number().int().positive(), purposeKey: identitySchema,
  availability: z.enum(['ready', 'waits-reviewer-step', 'waits-walker-step']) }).readonly();
/**
 * SA1 (owner 389): the product's own record of its built-in agent package. The accepted key and digest are versioned source (the build identity
 * covers them) and are never learned from the package. No key = nothing is offered; there is no setting, flag or environment value for another one.
 */
export const builtinAgentPackageSchema = z.strictObject({ $comment: z.string().optional(), schemaVersion: z.literal(1), packageId: hubPackageIdSchema, version: hubVersionSchema,
  manifestDigest: hubDigestSchema.nullable(), publisher: z.strictObject({ name: z.string().trim().min(1).max(128), publicKey: signerPublicKeySchema }).readonly().nullable(),
  revoked: z.strictObject({ keyIds: z.array(hubDigestSchema).readonly(), packages: z.array(z.string().regex(/^[^@]+@[^@]+$/u)).readonly() }).readonly(),
  firstKindHint: identitySchema, members: z.array(member).min(1).readonly() })
  .refine(row => (row.publisher === null) === (row.manifestDigest === null) && new Set(row.members.map(item => `${item.kind}/${item.id}`)).size === row.members.length).readonly();
export type BuiltinAgentPackage = z.infer<typeof builtinAgentPackageSchema>;
export const FIRST_AGENT_PACKAGE: BuiltinAgentPackage = builtinAgentPackageSchema.parse(seed);
/** A release withdraws a publisher key or a package version: no new install and no new selection; installed rows stay readable. */
export const builtinPackageRevoked = (revoked: BuiltinAgentPackage['revoked'], row: { readonly keyId: string; readonly packageId: string; readonly version: string }): boolean =>
  revoked.keyIds.includes(row.keyId) || revoked.packages.includes(`${row.packageId}@${row.version}`);

/** One member as a card shows it. `version`: the definition's own version in the product record; `workClasses`: what an install binds here (a waiting agent binds none). */
export interface PackageMember { readonly kind: 'agent' | 'skill'; readonly id: string; readonly version: number; readonly purposeKey: string; readonly workClasses: readonly string[];
  readonly availability: 'ready' | 'waits-reviewer-step' | 'waits-walker-step';
  /** Only over an earlier version: how this member's signed text differs from the installed one. */ readonly change?: 'new' | 'changed' | 'same' }
/** The one path whose permission alone is wrong, and the permission that puts it right. */
export type CopyFix = Readonly<{ path: string; mode: '600' | '700' }>;
/** `conflicts` names what stands in the way: `skill/<id>`, `agent/<id>`, `package/<id>@<version>` (a later version is installed), `copy/<id>@<version>` (this version, signed again), `signer/<key id>`, `work-class/<id>`,
 * `publisher/<key id>` (the installed version was signed with that other key), or what a person did to the installed version's own member: `edited-skill/<id>`, `edited-agent/<id>`, `retired-agent/<id>`. */
export interface FirstPackageState { readonly schemaVersion: 1; readonly scopeId: string;
  readonly state: 'unavailable' | 'invalid' | 'untrusted' | 'ready' | 'upgrade' | 'installed' | 'conflict' | 'revoked';
  readonly package: null | { readonly id: string; readonly version: string; readonly digest: string; readonly publisher: { readonly name: string; readonly keyId: string } };
  readonly members: readonly PackageMember[]; readonly conflicts: readonly string[]; readonly previewDigest: string | null;
  /** The version that is installed while this build ships another one; it goes on working until an upgrade is applied. `kept`: its members the new version no longer has. */
  readonly installed?: { readonly version: string; readonly kept: readonly string[] };
  /** The installed package's kept copy, which every job with its skills reads; only on an installed package. `damaged` (missing or altered): such jobs cannot start; `busy`: another command holds the package store, so it is not known now;
   * `unsafe`: a file or folder of the store has another owner, permission or link than required, so it is neither read nor touched; `copyFix` names it only when
   * it is the person's own, single, and nothing but its permission is wrong. `too-large`: over this installation's `artifacts.maxBytes`, not read. An
   * `installed` state with a preview digest then means that `install` puts the same signed bytes back, with no new revision or ledger row. */
  readonly storedCopy?: 'present' | 'damaged' | 'busy' | 'unsafe' | 'too-large'; readonly copyFix?: CopyFix }
