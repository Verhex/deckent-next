import { HUB_LIMITS, HubError, taskAgentSealSchema, type TaskAgentSeal } from '#domain/index.js';
import type { ArtifactReceipt, ArtifactStore } from '#capabilities/index.js';
import { isCodedError, sha256 } from '#platform/index.js';
import { skillContentV2Digest, verifyHubPackageFiles } from '#engine/core/hub/index.js';
import { HubClientError, type HubClientStore } from './contract.js';
import { decodeHubBundle } from './bundle.js';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface SelectedSkillFile { readonly path: string; readonly bytes: Uint8Array; readonly digest: string; readonly entry: boolean }
/** Why a kept package copy could not be read, or null for a failure that says nothing about the copy. `damaged`: missing or altered, the only one
 * a fresh copy puts right. `unsafe`: its owner, permission or links are not what the store requires. `too-large`: over `artifacts.maxBytes`, unread. */
export function keptCopyProblem(error: unknown): 'damaged' | 'unsafe' | 'too-large' | 'busy' | null {
  if (isCodedError(error, 'CONFIG_WRITE_LOCKED')) return 'busy';
  const code = String((error as { code?: unknown } | null)?.code);
  return ['ARTIFACT_CORRUPT', 'ENOENT', 'MANAGED_FILE_MISSING'].includes(code) ? 'damaged' : ['ARTIFACT_UNSAFE', 'EACCES', 'EPERM'].includes(code) ? 'unsafe'
    : code === 'ARTIFACT_TOO_LARGE' ? 'too-large' : null;
}
const COPY_REFUSALS = { damaged: 'HUB_SKILL_COPY_DAMAGED', unsafe: 'HUB_SKILL_COPY_UNSAFE', 'too-large': 'HUB_SKILL_COPY_TOO_LARGE', busy: 'HUB_SKILL_COPY_BUSY' } as const;
/** The code a start that could not take its skill files is refused with: the kept copy's own reason when that stopped it. */
export const skillFilesRefusal = (error: unknown) => error instanceof HubClientError && error.code.startsWith('HUB_SKILL_COPY_') ? error.code : 'HUB_SKILL_FILES_UNAVAILABLE';
/** `HUB_SKILL_COPY_UNREADABLE`: a damaged copy of the built-in package, the one `deckent agents setup` puts back. */
async function readKeptCopy(store: Pick<HubClientStore, 'builtinInstalls'>, artifacts: Pick<ArtifactStore, 'read'>, scopeId: string, receipt: ArtifactReceipt): Promise<Uint8Array> {
  try { return await artifacts.read(scopeId, receipt); }
  catch (error) {
    const problem = keptCopyProblem(error); if (!problem) throw error;
    const builtin = problem === 'damaged' && (await store.builtinInstalls(scopeId)).some(row => row.bundle.digest === receipt.digest);
    throw Object.assign(new HubClientError(builtin ? 'HUB_SKILL_COPY_UNREADABLE' : COPY_REFUSALS[problem]), { cause: error });
  }
}
/** Only the admitted task's frozen pins, never current selection or an eager catalog scan. No network and no standing change. */
export async function selectedHubSkillFiles(store: Pick<HubClientStore, 'loadSkill' | 'skillBundle' | 'builtinInstalls'>, artifacts: Pick<ArtifactStore, 'read'>,
  scopeId: string, input: TaskAgentSeal | undefined): Promise<readonly SelectedSkillFile[]> {
  if (!input) return [];
  const seal = taskAgentSealSchema.parse(input), out: SelectedSkillFile[] = [];
  let total = 0;
  for (const ref of seal.skills) {
    const row = await store.loadSkill(scopeId, ref.skillId, ref.revision);
    if (!row || row.scopeId !== scopeId || row.skillId !== ref.skillId || row.revision !== ref.revision || row.contentDigest !== ref.digest) throw new HubClientError('HUB_STORE_CORRUPT');
    if (row.schemaVersion === 1) continue;
    if (skillContentV2Digest(row.content) !== ref.digest) throw new HubClientError('HUB_STORE_CORRUPT');
    if ((total += row.content.files.reduce((n, file) => n + file.size, 0)) > HUB_LIMITS.skillFilesMaxBytes) throw new HubError('HUB_LIMIT_EXCEEDED');
    const receipt = await store.skillBundle(scopeId, ref.skillId, ref.revision, ref.digest);
    if (!receipt) throw new HubClientError('HUB_STORE_CORRUPT');
    const bundle = decodeHubBundle(await readKeptCopy(store, artifacts, scopeId, receipt));
    verifyHubPackageFiles(bundle.manifest, bundle.files);
    const item = bundle.manifest.items.find(item => item.kind === 'skill' && item.skillId === ref.skillId);
    if (!item || item.kind !== 'skill' || item.name !== row.content.name || item.description !== row.content.description
      || skillContentV2Digest({ ...row.content, files: item.files }) !== ref.digest) throw new HubClientError('HUB_STORE_CORRUPT');
    // The id/revision namespace avoids two selected skills with the same portable name colliding.
    for (const file of row.content.files) {
      const bytes = bundle.files.find(candidate => candidate.path === `skills/${item.name}/${file.path}`)?.bytes;
      if (!bytes || bytes.byteLength !== file.size || sha256(bytes) !== file.digest) throw new HubError('HUB_DIGEST_MISMATCH');
      out.push({ path: `${row.skillId}/${row.revision}/${item.name}/${file.path}`, bytes, digest: file.digest, entry: file.path === 'SKILL.md' });
    }
  }
  return out;
}
