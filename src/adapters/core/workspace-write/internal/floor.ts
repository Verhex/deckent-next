import { createFoldedGlobMatcher } from '#platform/index.js';
import data from '../../../../../assets/delivery-summary/permit-sensitive-paths.json' with { type: 'json' };

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * Writes that always need the owner's approval, whatever policy or mode allows (T-L4 contract §5): files that run without the person noticing or steer
 * another tool. One list with the work permit's sensitive places (`writeFloor` names its groups); reads of secret paths are denied by the workspace scope.
 */
export const WORKSPACE_WRITE_APPROVAL_FLOOR: readonly string[] = Object.freeze([...data.writeFloor.always,
  ...(data.writeFloor.groups as (keyof typeof data.groups)[]).flatMap(group => data.groups[group].patterns)]);
/** Everyday code among those places (scripts, tool configuration): the patterns that do not ask, each with the paths it leaves out. Another matching pattern still asks. A
 * nested `.github` stays an ordinary folder (GitHub reads only the root's). */
const everyday = data.writeFloor.everyday as Readonly<Record<string, readonly string[]>>;
const floored = createFoldedGlobMatcher(WORKSPACE_WRITE_APPROVAL_FLOOR.filter(pattern => !Object.hasOwn(everyday, pattern)));
const partly = Object.entries(everyday).filter(([, paths]) => !paths.includes('**')).map(([pattern, paths]) => ({ asks: createFoldedGlobMatcher([pattern]), leaves: createFoldedGlobMatcher(paths) }));
/** True when a resolved workspace-relative path is on the approval floor. */
export const isWriteApprovalFloored = (rel: string) => floored(rel) || partly.some(rule => rule.asks(rel) && !rule.leaves(rel));
/** True when a workspace-relative directory is on the approval floor by its own name or as a tree (`dir/-`: what it would hold). */
export const isDirectoryWriteApprovalFloored = (rel: string) => isWriteApprovalFloored(rel) || isWriteApprovalFloored(`${rel}/-`);

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). A2 policy data: only the running build's source repository gets this additional floor. */
export const SELF_SOURCE_WRITE_APPROVAL_FLOOR: readonly string[] = Object.freeze(['src/**', 'dist/**', 'scripts/**', 'assets/**']);
export const isSelfSourceWriteFloored = createFoldedGlobMatcher(SELF_SOURCE_WRITE_APPROVAL_FLOOR);
/** Boolean protection for sandbox/write checks; cell classification must keep the two floors distinct. */
export const isAnyWriteFloored = (rel: string) => isWriteApprovalFloored(rel) || isSelfSourceWriteFloored(rel);
