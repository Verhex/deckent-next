import { t, type Locale } from '#platform/index.js';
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

/** The banner's catalog text (terminal.banner.*): the mark (Unicode or ASCII), the title, the facts, the hint and the one-line form. */
export function terminalStartupLabels(locale: Locale, facts: StartupFacts, ascii: boolean): Pick<WorklineStartup, 'logo' | 'logoLarge' | 'lines' | 'compact'> {
  return {
    logo: (ascii ? t('terminal.banner.logoAscii', {}, locale) : t('terminal.banner.logo', {}, locale)).split('\n'),
    logoLarge: (ascii ? t('terminal.banner.logoAscii', {}, locale) : t('terminal.banner.logoLarge', {}, locale)).split('\n'),
    lines: [t('terminal.banner.title', { version: facts.version }, locale), t('terminal.banner.project', { name: facts.project, path: facts.path }, locale),
      facts.model === null ? ' ' : t('terminal.banner.model', { model: facts.model }, locale), t('terminal.banner.hint', {}, locale)],
    compact: t('terminal.banner.compact', { version: facts.version, name: facts.project }, locale),
  };
}
