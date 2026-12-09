import { t, terminalSafeText, type Locale } from '#platform/index.js';

/** F-W9: what is not committed, named (at most five, then a count) and terminal-safe, for the plan card's uncommitted-changes line. */
export const dirtyFilesText = (files: readonly string[], locale: Locale) => t('brain.dirty.files', { files: files.slice(0, 5).map(file => terminalSafeText(file)).join(', ')
  + (files.length > 5 ? ` (+${files.length - 5})` : '') }, locale);
