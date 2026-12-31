import anthropicApi from '../../../../../assets/model-catalog/anthropic-api.json' with { type: 'json' };
import claudeCliSubscription from '../../../../../assets/model-catalog/claude-cli-subscription.json' with { type: 'json' };
import codexCliSubscription from '../../../../../assets/model-catalog/codex-cli-subscription.json' with { type: 'json' };
import cursorCliSubscription from '../../../../../assets/model-catalog/cursor-cli-subscription.json' with { type: 'json' };
import deepseekApi from '../../../../../assets/model-catalog/deepseek-api.json' with { type: 'json' };
import openaiApi from '../../../../../assets/model-catalog/openai-api.json' with { type: 'json' };
import openrouterApi from '../../../../../assets/model-catalog/openrouter-api.json' with { type: 'json' };
import zaiApi from '../../../../../assets/model-catalog/zai-api.json' with { type: 'json' };
import zaiCnApi from '../../../../../assets/model-catalog/zai-cn-api.json' with { type: 'json' };
import { parseProviderCatalogDocument, type CatalogModel } from './catalog-document.js';
import { roleModelKey } from './model-role.js';

type Member = { channelId: string; model: CatalogModel };
type Family = Pick<CatalogModel, 'familyId' | 'generation'>;

function packagedFamilies() {
  const families = new Map<string, CatalogModel>();
  for (const seed of [anthropicApi, claudeCliSubscription, codexCliSubscription, cursorCliSubscription, deepseekApi, openaiApi, openrouterApi, zaiApi, zaiCnApi]) {
    for (const { id: channelId, models } of parseProviderCatalogDocument(seed).providers) {
      for (const model of models) {
        if (model.familyId !== undefined) families.set(roleModelKey({ channelId, modelId: model.nativeId }), model);
      }
    }
  }
  return families;
}
let packaged: ReadonlyMap<string, CatalogModel> | undefined;
export function packagedFamilyModel(channelId: string, modelId: string) {
  packaged ??= packagedFamilies();
  return packaged.get(roleModelKey({ channelId, modelId }));
}
export function familyOf({ channelId, model }: Member): Family {
  if (model.familyId !== undefined) return model;
  const seed = packagedFamilyModel(channelId, model.nativeId);
  return seed ? { familyId: seed.familyId, generation: seed.generation } : model;
}

let subscriptions: readonly ReturnType<typeof parseProviderCatalogDocument>['providers'][number][] | undefined;
/** Offers must never inherit a family or generation from a registered row. */
export function packagedSubscriptions() {
  return subscriptions ??= [codexCliSubscription, claudeCliSubscription].flatMap(seed => parseProviderCatalogDocument(seed).providers);
}

/** Explicit families compete across the selected channels. A general role list keeps each channel and family's slots. */
export function orderCatalogFamilies<T extends Member>(rows: readonly T[], familyId?: string): T[] {
  const latest = (left: T, right: T) => {
    const a = familyOf(left).generation!, b = familyOf(right).generation!;
    return b[0] - a[0] || b[1] - a[1];
  };
  if (familyId !== undefined) return rows.filter(row => familyOf(row).familyId === familyId).sort(latest);
  const groups = new Map<string, number[]>(), ordered = [...rows];
  rows.forEach((row, index) => {
    const family = familyOf(row).familyId;
    if (!family) return;
    const key = JSON.stringify([row.channelId, family]);
    const slots = groups.get(key) ?? [];
    slots.push(index); groups.set(key, slots);
  });
  for (const slots of groups.values()) {
    const sorted = slots.map(index => rows[index]!).sort(latest);
    slots.forEach((slot, index) => { ordered[slot] = sorted[index]!; });
  }
  return ordered;
}
