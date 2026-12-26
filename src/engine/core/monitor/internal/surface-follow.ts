/** Read-only in-process publications. Access results are control messages, never ledger events/cursors. */
export type SurfacePublicationKind = 'approval' | 'run' | 'worker';
export type SurfacePublicationEvent = {
  readonly kind: SurfacePublicationKind;
  readonly scopeId: string;
  readonly sequence: number;
  readonly id: string;
  readonly text: string;
};
export type SurfaceAccessDenied = {
  readonly access: 'denied';
  readonly scopeId: string;
  readonly kinds: readonly SurfacePublicationKind[];
  readonly stopped: boolean;
};
export type SurfaceNotInitialized = {
  readonly access: 'not-initialized';
  readonly scopeId: string;
  readonly stopped: true;
};
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Each newly opened producer starts at these cursors after capturing its baseline. */
export type SurfaceStreamStart = {
  readonly control: 'start'; readonly scopeId: string;
  readonly cursors: Readonly<Record<SurfacePublicationKind, number>>;
};
export type SurfaceFollowEvent = SurfacePublicationEvent | SurfaceAccessDenied | SurfaceNotInitialized | SurfaceStreamStart;

/** Opaque principal/company/ledger binding; fresh permission results never grant a different capture. */
/** `policy`: the content of the policy this admission used; a view shown under another one is never shown again without a new read. */
export type SurfaceSnapshotAccess = { readonly binding: string; readonly policy?: string; readonly kinds: readonly SurfacePublicationKind[] };
