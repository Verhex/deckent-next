import { t, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { humanRecordText } from '#surfaces/core/terminal-render/index.js';
import type { WorklineStartup } from '#surfaces/core/terminal/index.js';

/** Static opening facts. The mutable permission mode belongs to the live status strip (SMALL-FIXES, owner 2026-10-08). */
interface StartupFacts {
  readonly version: string;
  readonly project: string;
  readonly path: string;
  /** Null: no chat model at the start; the banner then says nothing about it (the opening's cards may choose one; the status row stays current)
   * and keeps its row empty, so the launch shell's facts do not move when the plan is read. */
  readonly model: string | null;
}

/** The banner's catalog text (terminal.banner.*): the mark (Unicode or ASCII), the title, the facts, the hint and the one-line form. The facts pass
 * the shared record projection (secrets, terminal controls) and stay on one row. */
export function terminalStartupLabels(locale: Locale, facts: StartupFacts, ascii: boolean, known?: KnownSecretSnapshot): Pick<WorklineStartup, 'logo' | 'logoLarge' | 'lines' | 'compact'> {
  const line = (text: string) => humanRecordText(text, known).replace(/\s*\n\s*/gu, ' '), project = line(facts.project);
  return {
    logo: (ascii ? t('terminal.banner.logoAscii', {}, locale) : t('terminal.banner.logo', {}, locale)).split('\n'),
    logoLarge: (ascii ? t('terminal.banner.logoAscii', {}, locale) : t('terminal.banner.logoLarge', {}, locale)).split('\n'),
    lines: [t('terminal.banner.title', { version: facts.version }, locale), t('terminal.banner.project', { name: project, path: line(facts.path) }, locale),
      facts.model === null ? ' ' : t('terminal.banner.model', { model: line(facts.model) }, locale), t('terminal.banner.hint', {}, locale)],
    compact: t('terminal.banner.compact', { version: facts.version, name: project }, locale),
  };
}
