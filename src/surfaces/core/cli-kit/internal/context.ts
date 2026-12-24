import type { Readable } from 'node:stream';
import { t, terminalSafeText } from '#platform/index.js';
import type { ConfigLoadOptions, Locale, OutputSink, MessageKey, Params, ProjectRootResolution } from '#platform/index.js';

/** An existing installation wins; otherwise propose the repository top, or the launch folder outside Git. */
export const offerTarget = (found: boolean, gitTop: string | null, cwd: string): string => found ? cwd : gitTop ?? cwd;

/** The encrypted store decision a person reviews (`upgrade`: adopt the existing store; `empty`: start a never written one). */
export interface StoreReview { readonly installation: string; readonly company: string; readonly scope: string; readonly path: string;
  readonly upgrade: boolean; readonly empty: boolean; readonly resuming: boolean; readonly setAside: boolean;
  /** Become one more user of a store other installations already use; `others` are their folders. */
  readonly join: boolean; readonly others: readonly string[]; readonly replaces: string | null;
  /** Bind a complete store that was signed on another computer, disk or global folder to this one; `identity`: also keep this installation's identity here. */
  readonly move: boolean; readonly identity: boolean;
  /** Where the installation and the store were recorded before, as far as their records name it. */
  readonly former: { readonly installation: { readonly folder: string; readonly computer: 'same' | 'other' | null } | null; readonly store: { readonly path: string | null; readonly place: string } | null };
  /** deckent does not recognize a disk under the store; `weakened`: it did when this installation's own record was signed. */
  readonly weak: boolean; readonly weakened: boolean;
  /** Set aside without a signed record: audit records that waited in it are lost to the ledger. */
  readonly unproven: boolean }
/** One wording of that decision for the CLI cards and the terminal window. `guide`: where to run it again, omitted on the command's own card. */
export function storeReviewText(review: StoreReview, locale: Locale) {
  const { installation, company, scope, path, upgrade, empty, others } = review;
  const { installation: from, store: kept } = review.former, target = t('store.trust.target', { installation, company, scope, path: terminalSafeText(path) }, locale);
  const former = [...from ? [t('store.trust.formerInstallation', { path: terminalSafeText(from.folder), computer: from.computer === 'other' ? t('store.trust.formerComputer.other', {}, locale) : from.computer ? t('store.trust.formerComputer.same', {}, locale) : t('store.trust.formerComputer.unknown', {}, locale) }, locale)] : [],
    ...kept ? [t('store.trust.formerStore', { path: kept.path ? terminalSafeText(kept.path) : t('store.trust.formerStorePath', {}, locale), place: kept.place.slice(0, 12) }, locale)] : []];
  const named = [...former, ...others.length ? [t('store.trust.others', { others: others.map(value => terminalSafeText(value)).join(', ') }, locale)] : []];
  // One card carries everything the confirmation does: the decision itself, the identity it keeps, and what a disk that is not recognized takes away.
  const weak = review.weak ? [t('store.trust.weakWarning', {}, locale)] : [], keeps = review.identity ? [t('store.trust.identity', {}, locale)] : [];
  if (review.weakened) return { title: t('store.trust.weakened', {}, locale), target, guide: named, warning: [...keeps, ...weak].join(' ') };
  if (review.move) return { title: t('store.trust.move', {}, locale), target,
    guide: named, warning: [t('store.trust.moveWarning', {}, locale), ...keeps, ...empty ? [t('store.trust.joinEmpty', {}, locale)] : [], ...weak].join(' ') };
  if (review.join) return { title: t('store.trust.join', {}, locale), target,
    guide: named, warning: [...keeps, t('store.trust.joinWarning', {}, locale), ...empty ? [t('store.trust.joinEmpty', {}, locale)] : [], ...review.replaces ? [t('store.trust.joinReplaces', { path: terminalSafeText(review.replaces) }, locale)] : [], ...weak].join(' ') };
  return { title: review.setAside ? t('store.trust.setAside', {}, locale) : empty ? t('store.trust.empty', {}, locale) : upgrade ? t('store.trust.upgrade', {}, locale) : t('store.trust.first', {}, locale),
    target, guide: upgrade || empty ? [t('store.trust.how', { scope }, locale)] : review.setAside ? named : [],
    warning: [...keeps, review.setAside ? [t('store.trust.setAsideWarning', {}, locale), ...review.unproven ? [t('store.trust.unproven', {}, locale)] : [], ...others.length ? [t('store.trust.setAsideOthers', {}, locale)] : []].join(' ') : empty ? t('store.trust.emptyWarning', {}, locale) : t('store.trust.warning', {}, locale), ...weak].join(' ') };
}
/** What every CLI command gets from its host: project root, environment, output sinks, stdin, cancellation and the chosen locale. */
export interface CliBaseContext {
  reviewStore?: (project: string, scopeId: string, options: ConfigLoadOptions,
    ask: (review: StoreReview) => Promise<boolean>, intent?: 'selected' | 'default' | 'switch' | 'start-empty') => Promise<'other' | 'current' | 'cancelled' | 'accepted'>;
  /** Local Git permission warning/repair; the composition verifies a person again before any chmod. */
  gitDeliveryPermission?: (root: string, options: ConfigLoadOptions, confirm?: (path: string, before: string, after: string, command: string) => Promise<boolean>) => Promise<Readonly<{ path: string; command: string; before: string; after: string }> | null>;
  /** Read-only help data, loaded only for a recognized command help request. */
  helpParams?: (key: MessageKey) => Promise<Params>;
  root?: string; env?: NodeJS.ProcessEnv; stdout?: OutputSink; stderr?: OutputSink;
  /** U7: how `root` was found from the launch folder (its folder relative to `root`, whether an installation was found, the Git top otherwise). */
  rootResolution?: ProjectRootResolution;
  stdin?: Readable & { isTTY?: boolean };
  signal?: AbortSignal;
  onLocale?: (locale: Locale) => void;
  /** L-KIT: the locale the host resolved once for this call (`resolveCliLocale`, config `language` included); read it through `commandLocale`. */
  locale?: Locale;
  /** L-KIT: exact environment variable names that mark an AI agent caller (config registry once INIT-D7 lands); absent: the kit's registry list. */
  agentEnvironment?: readonly string[];
}
