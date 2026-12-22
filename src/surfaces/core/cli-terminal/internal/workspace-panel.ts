import { globalConfigOptions, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import type { ConfigCommandContext } from '#surfaces/core/config/index.js';
import type { WorkspacePanelPort } from '#surfaces/core/terminal-panels/index.js';
import type { TerminalLaunchContext } from './context.js';

const terminalConfigWrite = async (...args: Parameters<typeof import('#surfaces/core/config/index.js').terminalConfigWrite>) =>
  (await import('#surfaces/core/config/index.js')).terminalConfigWrite(...args);
type Host = Required<Pick<TerminalLaunchContext, 'openProviderWorkspaces'>> & Pick<ConfigCommandContext, 'configApplication' | 'resolveConfigPrincipal' | 'describeRuntimeService'>;

export function workspacePanelPort(root: string, scopeId: string, host: Host, options: ConfigLoadOptions, locale: Locale): WorkspacePanelPort {
  let session: { port: Awaited<ReturnType<Host['openProviderWorkspaces']>>; options: ConfigLoadOptions } | null = null;
  return {
    async inspect() {
      const selected = await globalConfigOptions(options);
      const port = await host.openProviderWorkspaces(root, scopeId, selected);
      session = { port, options: selected };
      return port.profiles.map(profile => ({ id: profile.id, label: profile.reference.modelId, detail: profile.workspaceId ?? t('tui.workspace.unselected', {}, locale) }));
    },
    async list(id) { if (!session) throw new Error(t('tui.workspace.changed', {}, locale)); return session.port.list(id); },
    async apply(id, workspaceId) {
      if (!session) throw new Error(t('tui.workspace.changed', {}, locale));
      const { port, options } = session;
      const plan = await port.plan(id, workspaceId);
      if (plan.shared.length) throw new Error(t('tui.workspace.shared', {}, locale));
      const lines: string[] = [];
      for (const write of plan.writes) {
        const result = await terminalConfigWrite(root, { action: 'set', keyPath: 'provider_invocation_profiles', layer: write.layer, value: write.value, expect: write.expect }, host, options, locale);
        lines.push(...result.lines);
        if (result.status === 'approval-pending') return { ...result, lines };
      }
      return { status: 'applied', lines: [t('tui.workspace.applied', { id: workspaceId }, locale), ...lines], approvalId: null };
    },
  };
}
