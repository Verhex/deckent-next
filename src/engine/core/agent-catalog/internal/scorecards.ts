/** What keeping scorecards in shadow needs and has, from one read. `previewDigest` binds a card to exactly this state. */
export type ScorecardState = Readonly<{ schemaVersion: 1; scopeId: string;
  /** `blocked`: a person must settle something first; `service-pending`: saved, the running service still works with the earlier settings;
   * `service-stopped`: saved, applied at its next start; `waiting-first-result`: on, nothing recorded yet. */
  status: 'needed' | 'blocked' | 'service-pending' | 'service-stopped' | 'waiting-first-result' | 'recording';
  signer: Readonly<{ principal: Readonly<{ issuer: string; subject: string }>; state: 'none' | 'active' | 'revoked' | 'file-missing' | 'log-broken'; keyId: string | null }>;
  mode: 'off' | 'shadow' | 'on';
  /** The signing key is still needed but waits: the running service works with other settings, maybe a wider mode, and cannot be restarted from here. */
  keyWaits: boolean;
  /** Key files here that no scope's record names; whose they are cannot be proven, so they are never used or deleted. */
  unregisteredKeys: readonly string[];
  /** The settings layer the mode is written to: `global` when both layers are one file. */
  layer: 'project' | 'global';
  /** The organization approval this exact change already asked for. `refused` and `expired` are final; only a new card answer asks again. */
  approval: null | Readonly<{ approvalId: string; state: 'pending' | 'allowed' | 'refused' | 'expired' }>;
  permission: Readonly<{ enrol: boolean; mode: 'allow' | 'require-approval' | 'deny' }>;
  /** Every scope the setting reaches; `signing`: its own key is ready. `hiddenScopes`: how many more this person may not read. */
  scopes: readonly Readonly<{ scopeId: string; signing: boolean }>[]; hiddenScopes: number;
  service: Readonly<{ state: 'ready' | 'stopped' | 'managed' | 'other-build' | 'image-build' | 'unknown'; current: boolean; command: string | null }>;
  previewDigest: string }>;
/** `changed`: the shown state no longer holds, a new card is needed. `failure`: the effect that failed after the ones in `did` were kept. */
export type ScorecardResult = Readonly<{ outcome: 'applied' | 'changed' | 'approval-pending' | 'failed'; did: Readonly<{ key: boolean; mode: boolean; restart: boolean }>;
  approvalId?: string; failure?: unknown; state: ScorecardState }>;
