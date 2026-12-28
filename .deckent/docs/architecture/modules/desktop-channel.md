# Desktop runtime channel (protocol v33–v36) — module note

The Desktop channel and Desktop inspection protocol packages (moved from ARCHITECTURE.md "Modules, protocol and version compatibility"
during the S1 Desktop integration with main, 2026-12-17, to keep ARCHITECTURE.md within its line budget).
Source: ARCHITECTURE.md as merged on `desktop/s1-l` @7de5dfcae with main @30bfaeb48; updated for the optional cancellation status read.

- **v36 (steps the model asks the person's terminal to open, owner 379).** Lifecycle window [36, 35]: the last published release (beta.2.3) speaks v35. `chatTurn` gains `personSteps: true`, sent only by a client
  that opens windows and cards for the person after the turn, and the stream gains `person-step` (`callId`, `named`, `step`). A step is a request, never an authority: the
  service checks both actors' grants and that the person typed something for this turn; `named: false` means the person's own message did not name the step, and the client says
  so and asks first. The step carries references, a connection id, an address the person typed or a Run id, never a secret or an answer. Desktop does not send the flag, so its
  model is offered no step.
- **v35 (the caller's global folder).** Lifecycle window was [35, 34, 33, 32]: every version down to the one the last published release speaks (`RUNTIME_SERVICE_LAST_PUBLISHED`), so an update can always stop the service it replaces. A service of v33 or later names its version in a typed refusal; a v32 one closes a newer envelope unanswered, so the client then asks once in v32 (two attempts at most, one deadline). The socket is found from the project, so a client and the service that answers can use different global
  folders. An operation `global-folder.ts` marks `global` carries `globalFolder` inside its input: the canonical path and, once the folder exists, its device and inode
  (`null` when the environment names none). The service compares it with its own after the authority check and before admission, then runs the operation with that same folder
  selected. A different, missing or unreadable value is `RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH` and nothing is written. The value is in the input, not the envelope, so an
  older service still answers its typed version refusal. Desktop does not resolve the folder itself: it sends the `globalFolder` of `deckent paths --json` with `chatTurn`
  and `steerChatTurn`.
- **v34 (Desktop inspection).** Lifecycle window was [34, 33]. Only `describeService` (including `startedAt` and `limits`) and authorized `shutdownService` admit v33. Ordinary requests never downgrade.
  Valid incompatible envelopes receive a refusal in the caller's version. Malformed envelopes close without dispatch. Desktop has no shutdown or terminal witness.
  - The complete Desktop allow list (19 operations) is `describeService`, `listProjects`, `chatTurn`, `cancelChatTurn`, `steerChatTurn`, `listApprovals`, `inspectApproval`, `inspectRun`, `inspectInventory`, `inspectRunProposal`,
    `inspectWorkers`, `followSurfaceEvents`, `inspectTargetQueue`, `listTargetQueue`, `findWorkspaceFiles`, `attachWorkspaceFile`, `requestRunCancellation`, `inspectOperation` and `listRuns`.
    Desktop operation inspection uses the authorized read-only masked projection under `delivery.maxResultBytes`. It cannot request a raw effect record, execute or compensate an operation, decide approval or deliver cancellation to a worker.
  - `listRuns` takes `{schemaVersion:1,scopeId,filter,limit,after}` under `delivery.maxResultBytes` and `inspection.maxPageSize` (`RUN_LIST_LIMIT`). Desktop, MCP and unlabelled peers share this read with their own actor, inventory access and per-Run inspection policy.
    It returns `{schemaVersion:1,scopeId,filter,runs,total,truncated,nextAfter,workers,unreadable}`. Rows expose only `runId,revision,state,blocker,unresolvedEffects,attention`. Approval cards stay with `listApprovals`. Worker coverage is `complete`, `truncated` or `unavailable`. Denied inventory refuses the scope.
    `all` includes listable Runs. `attention` selects blocked, parked, failed, incomplete, human decision or approval waits and unresolved effects even during cancellation. Missing worker or pool evidence alone yields `unknown` without attention. No cross-scope pool aggregation.
    Open Runs come first, newest insertion first per section. Pass `nextAfter` (`{scopeId,filter,section,runId,openSet,tag}`) unchanged. A bounded, process-local chain of delivered ids prevents repeats across section changes. Lost history or a changed ledger or access set returns `RUN_LIST_CURSOR_STALE`. Edited, cross-process or inaccessible cursors return `RUN_LIST_CURSOR_INVALID`.
    The first page fixes an insertion frontier. Each page scans the scope's covering index once in descending insertion order. The reader validates visible page snapshots and policies against the stored binding and uses the monitor derivation. It also checks bound dispatches, task approvals and any open Run whose Attention membership needs live evidence.
    Without admission, immediate pending tasks with no binding, cancellation, unresolved effect or pinned channel have a ready root awaiting approval or admission. Both need attention. Access, admission, workers, quota and approvals remain read-time inputs. No transaction spans a yield. [Known limits](../../../../docs/known-limits.md) describe concurrent transitions and `unreadable` counts for `runs`, `approvals` and `dispatches`.
  - Desktop can add `projection: "cancellation"` to the v1 `inspectRun` input. The same authorized inspection returns only `{schemaVersion:1,scopeId,runId,revision,cancellationRequested}` or null for an absent Run. Other requests retain the full response. A missing or invalid status never clears uncertainty. The projection bounds response size only.
    An uncertain ledger commit returns `ATTEMPT_STORE_OUTCOME_UNKNOWN`. When an earlier v34 service returns `INVENTORY_UNAVAILABLE` for a cancellation write, Desktop keeps the command ID and requires a fresh read. Inventory reads retain their own error. Older TypeScript clients fall back to `RUNTIME_SERVICE_TRANSPORT`. Earlier Desktop clients can show a refusal. See [known limits](../../../../docs/known-limits.md).
  - `inspectRun.observation` is a read-time attachment matched by scope, Run and revision. It separates a cancellation request, per-attempt delivery, terminal evidence and reservation occupancy.
    Silence uses the frozen task threshold and the later of launch grant and host-received activity. Worker stop reasons use typed failure and interrupt evidence only.
  - `chatTurn` reports a closed error reason separately from notes and MCP notices. Replay without retained classification reports unknown. Show that fallback only without a note. A classified reason precedes the note.
    Cancellation responses keep their shape. The stored-receipt byte comparison covers only `run_receipts` and `agent_turns`.
  - **Ledger v79–80.** v79 accepts `dispatches.record.terminal.failureCode` and adds `runs_terminal` and `runs_terminal_attention` without rewriting rows. Ledger v80 adds the insertion order (`list_order`) and a validated list class bound by SHA-256 to scope, id, revision, exact snapshot and policy (`list_v1`). The snapshot remains authoritative.
    The v80 migration restores all five missing NOT NULL constraints on the legacy Run layout in place. Mixed declarations and actual NULLs abort the upgrade. It validates each existing Run once and marks unreadable rows. Each writer requests a fresh binding with `list_v1=NULL`. SQL triggers require the rewrite and regenerate both fields in the same statement using the ledger connection's validator. Version and backfill any change in semantics. Older binaries refuse with `ATTEMPT_STORE_VERSION`. Rollback needs the pre-switch ledger backup. Later records are lost and external effects need reconciliation.
  - Masked reads use the service's persistent read-only SQLite anchor, independent of writers. If no ledger exists at startup, the first service writer opens the anchor or the first verified live WAL read supplies it.
    R6: no transaction is ever held across an await. Reads use autocommit. Before returning, one synchronous read transaction per ledger rechecks its version and every selected byte.
    Only SQLite reader marks and locks at SHM offsets 100–127 may change. Detached WAL-mode ledgers without sidecars use the immutable path. Missing or incomplete files fail closed.
    Both inspections reject command or scope mismatches with `EFFECT_CORRUPT` internally. Desktop receives only a typed refusal. Ledger inspection limits bound evidence and delivery bytes.
  - Invalid observations or more than `inspection.workers.maxEntries` bindings omit the attachment. Invalid or over-limit delivery stays unknown.
    Worker and attempt stop reasons share dispatch evidence. Only a parked Run currently evidences seal refusal.
- **v33 (the Desktop channel, owner Desktop S1 card v5).** Lifecycle window [33, 32]. Additions, one writer (`engine/core/runtime/internal/service-protocol.ts`
  and the composition dispatch):
  - *Version refusal.* A well-formed envelope of another version is answered, never dispatched, with `RUNTIME_SERVICE_VERSION_UNSUPPORTED {service, client}`
    in the caller's own envelope version (EN/TR next step: reopen the terminal or app on the installed build); anything malformed is still closed.
    Lifecycle retries treat it like a closed connection. *v32 boundary:* an unchanged v32 client still describes a v33 service in its window
    (the describe result drops the v33 `startedAt` and `limits`, so the strict v32 descriptor parses and the v32 terminal shows its `terminal.service.buildSkew`
    line); its other requests get the refusal, whose code it does not know, so it prints its generic `RUNTIME_SERVICE_TRANSPORT` text and no run state.
  - *`describeService`* carries `startedAt` (epoch ms, optional for descriptors written before v33) and `limits` (the configured
    `service.responseMaxBytes`, `headerTimeoutMs`, `responseTimeoutMs`): a Desktop client reads only that first describe with a bounded bootstrap cap.
  - *`desktop` label.* `channel: 'desktop'` is a label, not an actor: the request runs as the person's own host actor (the MCP actor is never selected
    by it), a closed server-side allow list (`RUNTIME_SERVICE_DESKTOP_OPERATIONS`, the same list as the Desktop client) refuses anything else first
    with `RUNTIME_SERVICE_CHANNEL_REFUSED`, and under the label `captureLocalInteractiveTerminal` yields no terminal witness for any process, nested
    principal contexts (a `chatTurn`'s sub-tools) included, so witness-requiring operations and person-witness grades never pass and every sub-tool
    keeps its policy. Plan, approval and other authority decisions stay in the terminal. The label is not persisted in audit records.
  - *`listProjects`* (bounded): this service's project (scope = configured terminal default, null when none) and active attached projects whose
    scope the caller may read; others are counted as `hidden`. *`inspectWorkers`* (bounded): the existing authorized worker/attempt snapshot.
  - *`followSurfaceEvents`* `{scopeId, position|null}`: one long-lived subscription per connection, `surface` frames of id-only events
    (`snapshot` start|gap|overflow, `resumed`, `change` of kind approval|run|worker|delivery|operation, `heartbeat`), ended by one response
    `{end: stopping|denied, position}`. Capacity is a separate share of the connection limit, `service.maxConnections - service.maxConcurrentRequests`
    (no new key; full: `RUNTIME_SERVICE_SUBSCRIPTIONS_FULL`), so ordinary requests keep their slots. Authorization (the in-process follower's scope
    read decision) runs before any ledger read, again on every reconnect and before every delivered batch or heartbeat; a narrowed grant ends it
    `denied`. Positions are `epoch.seq.bindingTag` of a bounded journal per opened source (company, ledger as resolved for the caller at
    subscribe time, scope; `inspection.workers.maxEntries`, ledger tail paced by `inspection.workers.heartbeatMs`); a source that resolves
    differently later ends the subscriptions held on the earlier one `denied` and never reuses its tail. When its last subscriber leaves, the
    tail closes and the journal is dropped. An unknown, expired, evicted, other-instance or other-principal position gets an explicit `gap`
    snapshot; a consumer that falls behind the ring gets an `overflow` snapshot and its position, never silently lost rows; a publication whose
    run skipped revisions is a `gap` snapshot, never a seamless change. A required frame that cannot fit (even an empty snapshot, or one change)
    ends the request with `RUNTIME_SERVICE_RESPONSE_LIMIT`, never `stopping`.
    Snapshots hold the newest ids per kind (`inspection.maxPageSize`) that fit one frame, `truncated` otherwise. Shutdown never waits for a
    subscription (it ends `stopping`); a closed peer frees its slot at the next heartbeat write. An open subscription keeps an auto-started
    service from idling out. Wire field names avoid one vendor-slug word (lint rule), hence `position`.
