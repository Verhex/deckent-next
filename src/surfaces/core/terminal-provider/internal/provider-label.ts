import { messageText, type Locale } from '#platform/index.js';
import type { ProviderConnectHost, ProviderConnectKindView } from './context.js';
import presentation from './presentation.json' with { type: 'json' };

export function providerKindLabel(kind: ProviderConnectKindView, locale: Locale): string {
  const key = (presentation.subscriptionLabelKeys as Readonly<Record<string, string>>)[kind.labelKey];
  return (kind.headlessLogin && key ? messageText(key, locale) : undefined) ?? messageText(kind.labelKey, locale) ?? kind.id;
}

/** Registry-backed seed identity, also for a channel discovered at an address (`<kind>-<32 hex>`, adapters `providerDiscoveryChannel`; FIX9: never the hash); unknown/custom providers keep their text.
 * A connection made by signing in is named as the connection ("Claude subscription"), not by the menu's action that made it ("Sign in with Claude"). */
export function providerDisplayName(id: string, host: ProviderConnectHost | undefined, locale: Locale): string {
  const kindId = /^(.+)-[0-9a-f]{32}$/u.exec(id)?.[1], kind = host?.kinds.find(kind => kind.catalogProviderId === id || kind.id === id || kind.id === kindId);
  const connection = kind && (presentation.connectionLabelKeys as Readonly<Record<string, string>>)[kind.labelKey];
  return (connection ? messageText(connection, locale) : undefined) ?? (kind ? providerKindLabel(kind, locale) : id);
}
