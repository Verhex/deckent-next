import { useState } from 'react';
import { ConfigPanel, McpPanel, ModePanel, PolicyPanel, ThemePanel, type PanelKind, type PanelLabels, type PanelNotice, type PanelPorts } from '#surfaces/core/terminal-panels/index.js';
import { ModelPanel } from './model-panel.js';
import { ProviderPanel, type ProviderPanelFocus } from './provider-panel.js';

/**
 * The one open settings window of the workline (T3 L4): `/mode`, `/config`, `/mcp`, and (T4) `/model` or `/provider`. It is a layer of the window stack while open (the
 * composer and Shift+Tab wait), its finished lines go to scrollback through `push`, and a port failure is reported through `onError`.
 */
export function SettingsPanel({ kind, ports, labels, push, onError, errorText, openApproval, onClose, focus }: { readonly kind: PanelKind; readonly ports: PanelPorts;
  readonly labels: PanelLabels; readonly push: (notices: readonly PanelNotice[]) => void; readonly onError: (error: unknown) => void; readonly errorText: (error: unknown) => string;
  readonly openApproval: (approvalId: string) => void; readonly onClose: () => void; /** `/provider` opened for one connection. */ readonly focus?: ProviderPanelFocus | undefined }) {
  const [theme, setTheme] = useState(false);
  if ((kind === 'theme' || kind === 'config' && theme) && ports.theme) return <ThemePanel port={ports.theme} labels={labels} push={push}
    openApproval={openApproval} onError={onError} onClose={onClose} />;
  if (kind === 'beuser' && ports.beuser) return ports.beuser.render({ labels, push, onError, onClose, openApproval });
  if (kind === 'hub' && ports.hub) return ports.hub.render({ labels, push, onError, onClose });
  if (kind === 'mode' && ports.mode) return <ModePanel port={ports.mode} labels={labels} onError={onError} onClose={onClose} />;
  if (kind === 'policy' && ports.policy && labels.policy) return <PolicyPanel port={ports.policy} labels={labels} push={push} onError={onError} onClose={onClose} />;
  if (kind === 'config' && ports.config) return <ConfigPanel port={ports.config} labels={labels} push={push} openApproval={openApproval} onError={onError} onClose={onClose}
    {...(ports.theme ? { theme: { title: ports.theme.title, open: () => setTheme(true) } } : {})} />;
  if (kind === 'model' && ports.model) return <ModelPanel port={ports.model} labels={labels} push={push} openApproval={openApproval} onError={onError} onClose={onClose} />;
  if (kind === 'provider' && ports.provider) return <ProviderPanel port={ports.provider} model={ports.model} focus={focus} labels={labels} errorText={errorText} push={push} openApproval={openApproval} onError={onError} onClose={onClose} />;
  if (kind === 'mcp' && ports.mcp) return <McpPanel port={ports.mcp} labels={labels} push={push} onError={onError} errorText={errorText} onClose={onClose} />;
  return null;
}
