import { NATIVE_CLI_CHANNELS, packagedSubscriptions } from '#domain/index.js';
import { namesStep } from '#engine/index.js';
import type { ModelOfferRequest, ModelPanelSource, PanelNotice } from '#surfaces/core/terminal-panels/index.js';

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

const normalize = (value: string) => value.replaceAll('İ', 'i').toLowerCase().replace(/['’]y?[ıiuü](?!\p{L})/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/(?<=\d) (?=\d)/gu, '.');

/** Resolve only what the person named. Keep versions whole so 6.20 never matches 6.2 or 6. */
export function requestedModel(words: string): ModelOfferRequest | 'unknown' | 'ambiguous' | 'ignore' {
  if (!namesStep('provider.connect', words)) return 'ignore';
  const seeds = packagedSubscriptions(), text = ` ${normalize(words)} `, tokens = text.trim().split(' ');
  const providers = seeds.map(seed => ({
    id: seed.id, cli: seed.channel.cli,
    names: new Set([seed.channel.cli, ...seed.models.map(model => 'vendorId' in model ? model.vendorId : null)]),
  })).filter(seed => tokens.some(word => seed.names.has(word)));
  const provider = providers[0];
  if (providers.length > 1 || NATIVE_CLI_CHANNELS.some(cli => tokens.includes(cli) && cli !== provider?.cli)) return 'ambiguous';
  const families = new Set(seeds.flatMap(seed => seed.models.map(model => model.familyId?.split('.').at(-1))));
  const mentioned = tokens.filter(word => families.has(word)), versions = tokens.filter(word => /^\d/u.test(word));
  if (mentioned.length > 1 || versions.length > 1) return 'ambiguous';
  if (!versions.length) {
    // A bare family or an unfamiliar qualifier could refer to a different model or provider.
    const generic = tokens.every(word => /^(?:yeni|en|model|modeli|modelini|lütfen|bana|misin|misiniz|bir|new|newest|latest|the|a|please|can|could|would|you)$/u.test(word)
      || namesStep('provider.connect', word) || provider?.names.has(word));
    if (!generic || !tokens.some(word => word.startsWith('model'))) return 'ambiguous';
    return provider ? { channelId: provider.id } : {};
  }
  const compounds = (words.match(/[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)+/gu) ?? []).map(normalize);
  const matches = seeds.flatMap(seed => seed.models.flatMap(model => {
    const names = [model.nativeId, model.id];
    if ('displayName' in model) names.push(model.displayName);
    if (model.familyId && model.generation) {
      const family = model.familyId.split('.').at(-1), generation = model.generation.join('.');
      names.push(`${family} ${generation}`, `${generation} ${family}`);
      if (!model.generation[1]) names.push(`${family} ${model.generation[0]}`, `${model.generation[0]} ${family}`);
    }
    const aliases = names.map(normalize);
    return aliases.some(name => text.includes(` ${name} `)) ? [{ channelId: seed.id, nativeId: model.nativeId, aliases }] : [];
  }));
  const family = mentioned[0], version = versions[0];
  if (!matches.length && family && version && /^\d+(?:\.\d+)*$/u.test(version) && (text.includes(` ${family} ${version} `) || text.includes(` ${version} ${family} `))) return 'unknown';
  const match = matches[0];
  if (!match || matches.length > 1 || provider && provider.id !== match.channelId) return 'ambiguous';
  if (compounds.some(part => !match.aliases.some(name => ` ${name} `.includes(` ${part} `)))) return 'ambiguous';
  return { channelId: match.channelId, nativeId: match.nativeId };
}
