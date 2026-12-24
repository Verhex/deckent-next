import { join } from 'node:path';
import limits from '../../../../../assets/beuser/limits.json' with { type: 'json' };
import controller from '../../../../../assets/beuser/controller.json' with { type: 'json' };
import { bindGlobalFolder, type BoundGlobalFolder, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { configPanelPort, terminalConfigWrite } from '#surfaces/core/config/index.js';
import { beuserPanelPort, type BeuserLimitKey } from '#surfaces/core/terminal-beuser/index.js';
import type { TerminalLaunchContext } from './context.js';

/** Human /beuser only: inspect the private controller; writes retain its principal, scope, policy and approval path. */
export function configuredBeuserPanelPort(context: TerminalLaunchContext, options: ConfigLoadOptions, locale: Locale) {
  // The folder whose limits were shown is the one a new limit is written to.
  let shown: BoundGlobalFolder | undefined;
  const rootOf = (folder: BoundGlobalFolder) => join(folder.root, controller.folder);
  const ceiling = limits.profiles.at(-1)!;
  const keys: readonly BeuserLimitKey[] = ['maxWallMs', 'maxReruns', 'maxSteps', 'maxCost'];
  return beuserPanelPort({ inspect: () => context.inspectBeuserMonitor!(options),
    ...(context.configApplication && context.resolveConfigPrincipal ? {
      async limitConfig() {
        const folder = shown = await bindGlobalFolder(options), root = rootOf(folder), selected = { ...options, env: folder.env };
        const app = context.configApplication!(root, { ...selected, heal: false });
        if (!(await app.explain({ keyPath: 'terminal.scopeId' })).value) return null;
        const snapshot = await app.inspectValue({ keyPath: 'beuser.limits', layer: 'project' });
        const fields = (await configPanelPort(root, context, selected, locale).inspect()).fields;
        const overrides = snapshot.effective as Partial<Record<BeuserLimitKey, number>>;
        const values = Object.fromEntries(keys.map(key => [key, overrides[key] ?? ceiling[key]])) as Record<BeuserLimitKey, number>;
        return { root, expect: snapshot.digest, values, currency: ceiling.currency, revision: ceiling.revision,
          source: keys.some(key => values[key] < ceiling[key]) ? 'config' as const : 'code' as const,
          presets: keys.flatMap(key => { const field = fields.find(row => row.key === `beuser.limits.${key}`);
            return (field?.choices ?? []).flatMap(choice => typeof choice.value === 'number' && choice.value < values[key] ? [{ key, value: choice.value }] : []); }) };
      },
      async writeLimit(key: BeuserLimitKey, value: number, expect: string | null) {
        const folder = shown ?? await bindGlobalFolder(options);
        await folder.check();
        return terminalConfigWrite(rootOf(folder), { action: 'set', keyPath: `beuser.limits.${key}`, value, layer: 'project', expect }, context, { ...options, env: folder.env }, locale);
      },
    } : {}),
  }, locale);
}
