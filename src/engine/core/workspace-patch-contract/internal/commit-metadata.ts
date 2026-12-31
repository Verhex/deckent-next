export interface IntegrationCommitMetadata { readonly title: string; readonly acceptance: Readonly<{ phase: string; criteria: number; runRevision: number; modelUnverified: boolean;
  /** Owner 266: a person accepted a task whose worker could not confirm its check (absent otherwise, so earlier commits replay byte for byte). */ acceptedCause?: 'worker-check-unknown' }>; readonly deliveredAtMs: number;
  readonly merged?: true;
  /** Replay only: a durable candidate's exact commit, never permission to publish it. */
  readonly expectedCommit?: string }
