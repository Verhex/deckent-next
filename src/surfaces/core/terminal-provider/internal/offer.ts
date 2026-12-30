import { packagedSubscriptions } from '#domain/index.js';
import type { ModelPanelSource, PanelNotice } from '#surfaces/core/terminal-panels/index.js';

/** Keep the inspection out of the terminal's opening path, even when the service is slow. */
export function showNewer(opened: Promise<unknown>, model: ModelPanelSource | undefined, show: (lines: readonly PanelNotice[]) => void) {
  const newer = model?.newer;
  if (!newer) return;
  const abort = new AbortController();
  void opened.then(() => abort.signal.aborted ? [] : newer(abort.signal)).then(rows => {
    if (!abort.signal.aborted && rows[0]) show([{ level: 'info', text: rows[0].notice }]);
  }, () => undefined);
  return () => abort.abort();
}

/** Only a generic request picks the first suggestion. An unknown name never falls back to another model. */
export function requestedModel(words: string) {
  const text = words.replaceAll('İ', 'i').toLowerCase().trim().replace(/\s+/gu, ' ').replace(/[.!?]+$/u, '');
  if (/^(?:yeni modeli? ekle|add (?:the |a )?(?:new|latest) model)$/u.test(text)) return null;
  const name = text.replace(/^add (?:the )?/u, '').replace(/(?:['’]y?[ıiuü])? ekle$/u, '');
  const normalize = (value: string) => value.toLowerCase().replace(/[-. ]+/gu, ' ');
  const matches = packagedSubscriptions().flatMap(seed => seed.models.filter(model => {
    const names = [model.nativeId, model.id];
    if ('displayName' in model && typeof model.displayName === 'string') names.push(model.displayName);
    if (model.familyId && model.generation) {
      const family = model.familyId.split('.').at(-1);
      names.push(`${family} ${model.generation.join('.')}`);
      if (!model.generation[1]) names.push(`${family} ${model.generation[0]}`);
    }
    return names.some(id => normalize(id) === normalize(name));
  }));
  return matches.length === 1 ? matches[0]!.nativeId : undefined;
}
