/** What keeping scorecards in shadow needs and has, from one read. `previewDigest` binds a card to exactly this state. */
export type ScorecardState = Readonly<{ schemaVersion: 1; scopeId: string;
  /** `scope-not-watched`: the service's loop passes this scope over, so nothing would be recorded in it; `blocked`: a person must settle something first; `service-pending`: saved, the running service still works with the earlier settings;
   * `service-stopped`: saved, applied at its next start; `waiting-first-result`: on, nothing recorded yet. */
  status: 'needed' | 'scope-not-watched' | 'blocked' | 'service-pending' | 'service-stopped' | 'waiting-first-result' | 'recording';
  signer: Readonly<{ principal: Readonly<{ issuer: string; subject: string }>; state: 'none' | 'active' | 'revoked' | 'file-missing' | 'log-broken'; keyId: string | null }>;
  mode: 'off' | 'shadow' | 'on';
  /** The signing key is still needed but waits: the running service works with other settings, maybe a wider mode, and cannot be restarted from here. */
  keyWaits: boolean;
  /** There are key files here that no scope's record names. Whose they are cannot be proven: they are never used, deleted or identified. */
  unregisteredKeys: boolean;
  /** The settings layer the mode is written to: `global` when both layers are one file. */
  layer: 'project' | 'global';
  /** The organization approval this exact change already asked for. `refused`, `expired` and `used` (a write was already made under it) are final; only a new card answer asks again. */
  approval: null | Readonly<{ approvalId: string; state: 'pending' | 'allowed' | 'refused' | 'expired' | 'used' }>;
  permission: Readonly<{ enrol: boolean; mode: 'allow' | 'require-approval' | 'deny' }>;
  /** Every scope the setting reaches; `signing`: its own key is ready. `hiddenScopes`: how many more this person may not read. */
  scopes: readonly Readonly<{ scopeId: string; signing: boolean }>[]; hiddenScopes: number;
  service: Readonly<{ state: 'ready' | 'stopped' | 'managed' | 'other-build' | 'image-build' | 'unknown'; current: boolean; command: string | null }>;
  previewDigest: string }>;
/** `changed`: the shown state no longer holds, a new card is needed. `failure`: the effect that failed after the ones in `did` were kept. */
export type ScorecardResult = Readonly<{ outcome: 'applied' | 'changed' | 'approval-pending' | 'failed'; did: Readonly<{ key: boolean; mode: boolean; restart: boolean }>;
  approvalId?: string; failure?: unknown; state: ScorecardState }>;
