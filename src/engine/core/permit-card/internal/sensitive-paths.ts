import { createGlobMatcher, foldedPath, t, type Locale } from '#platform/index.js';
import data from '../../../../../assets/delivery-summary/permit-sensitive-paths.json' with { type: 'json' };

/** Places whose change a work permit never delivers, whatever class or paths the plan names (the class is its author's own label). Registry data, by the
 * group the card names: `patterns` in the deny grammar, and `words` that mark a path by any part of a folder or file name. An installation adds its own
 * patterns (`alwaysAskPaths`); nothing removes one. The permit's rule digest binds the exact list, so a changed list ends the permits given under the old one. */
export const sensitivePathData = (added: readonly string[]) => ({ revision: data.revision, groups: data.groups, added: [...added].sort() });
const groups = Object.entries(data.groups).map(([name, group]) => ({ name, words: group.words as string[], matches: group.patterns.map(createGlobMatcher) }));
export function sensitivity(changed: readonly string[], added: readonly string[], instruction: boolean) {
  const paths = changed.map(path => foldedPath(path));
  const reasons = groups.filter(group => paths.some(path => group.words.some(word => path.includes(word)) || group.matches.some(test => test(path)))).map(group => group.name);
  if (instruction && !reasons.includes('agents')) reasons.push('agents');
  if (added.some(pattern => paths.some(createGlobMatcher(foldedPath(pattern))))) reasons.push('custom');
  return reasons;
}
/** The paths among `changed` (the real patch: additions, changes, deletions, mode changes and both ends of a rename) that always ask. */
export function sensitivePaths(changed: readonly string[], added: readonly string[] = []): readonly string[] {
  const own = added.map(pattern => createGlobMatcher(foldedPath(pattern)));
  return changed.filter(path => { const name = foldedPath(path); return groups.some(group => group.words.some(word => name.includes(word)) || group.matches.some(match => match(name))) || own.some(match => match(name)); });
}
/** The registry's groups as the card names them. One text per group: a group without a text, or a text without a group, does not compile. */
export const sensitivePlaces = (locale: Locale): string => Object.values({
  packages: t('approval.plan.permit.place.packages', {}, locale), build: t('approval.plan.permit.place.build', {}, locale), hooks: t('approval.plan.permit.place.hooks', {}, locale),
  agents: t('approval.plan.permit.place.agents', {}, locale), secrets: t('approval.plan.permit.place.secrets', {}, locale), access: t('approval.plan.permit.place.access', {}, locale),
  delivery: t('approval.plan.permit.place.delivery', {}, locale), sandbox: t('approval.plan.permit.place.sandbox', {}, locale), audit: t('approval.plan.permit.place.audit', {}, locale),
} satisfies Record<keyof typeof data.groups, string>).join(', ');
