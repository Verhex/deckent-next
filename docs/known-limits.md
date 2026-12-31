# Known limits

- **Follow a worker family.** `models.headless.autoActivateFamilyUpdates` defaults to `false`. Enabling it also requires a scoped `model-activation / follow-family` policy grant for the service (the local owner's issuer with `/family-follow` appended and the same subject). No grant is installed automatically. An allow rule with `principals: all` and `actions: all` also covers the service if the scope and resource match and no restriction blocks it. A project cannot override an explicit installation setting of `false`. Before rolling back, remove this key from every configuration file, even if it is set to `false`. The older versions that predate this key cannot load a configuration containing it. The service checks at startup and every `toolchains.update.intervalMs` (zero disables repeat checks). It enables only a newer registered worker on the same subscription and connected sign-in within this installation, with existing AI consent, a worker role and a verified compatible CLI. Both models must appear in the packaged catalog under their exact channel and model IDs. For automatically enabled Claude models, Deckent stops when the CLI reports paid extra usage. Charges may start before that report or go unreported. For an otherwise eligible Codex worker the service asks the connected CLI for account limits. For every limit, Codex must explicitly report that the account has no credits and no unlimited use. A missing or unclear answer, an error or a timeout leaves the worker waiting. This experimental check starts no model turn. The check uses the worker’s file credential store and directs SQLite to a temporary directory. In Codex 0.179.0 an explicit `sqlite_home` setting takes precedence. Its quota use is unmeasured. The result describes the account at activation time only. See `/models` for status. Turning the setting off stops future activations. A model you turn off stays off.
  A new job within an existing start limit can select the newer worker. The limit, delivery permission, pinned models, admitted jobs and chat choices stay unchanged. A pending proposal whose selected worker changes needs a fresh spending check and may need a new proposal.
- **New subscription models.** The terminal suggests newer Codex and Claude models in the catalog shipped with deckent. Say “add the new model” in a chat that can open windows or choose the suggestion in `/models`. Review the existing sign-in and who may use it. Workers still need your permission and a compatible CLI. Codex also needs an approved worker image. “Not now” or Esc hides the automatic suggestion in this terminal, including in `/models`. Ask again in chat to reopen it. If several suggestions match, name one model.
- **Worker model families.** New tasks with an open model try the newest eligible generation in each listed family on the specified channel. The registered row takes precedence. If it lacks family data, selection uses the family and generation from the bundled catalog only for the same channel and exact model ID. No re-registration is needed. Unmatched rows remain available to exact pins and ordinary role selectors. Worker role, activation and CLI compatibility checks still apply. Recommendations do not turn models on. Recheck local list overrides against `light` v4, `standard` v5 and `deep` v6. Stale overrides fail with `WORK_CLASS_OVERRIDE_DENIED`. A plan still waiting for your answer at the upgrade must be planned again, and a standing permission to start work must be drawn again: both name the lists they were made with. When no newer family member is usable, an older one is chosen before another family (`gpt-5.6-luna` before `gpt-6-sol` for small work). Older readers can reject catalog records containing family data. Restore a pre-update backup before rolling back and reconcile subsequent work.
- **Worker assignment and rollback.** New subscription tasks and pending proposals record the source of the CLI version. Older readers can reject a pending proposal with `RUN_PROPOSAL_CORRUPT`. After the first new subscription task, they can report `RUN_STORE_CORRUPT` even for older Runs in the same pool. This also applies when no model was skipped. A v3 assignment seal records version comparisons for skipped candidates. Back up the ledger before upgrading. To roll back, stop the service and restore the pre-upgrade backup. Later records will be lost. Reconcile external effects before resuming work.
- **Subscription CLI checks.** New Runs check the connected executable in isolation. If the check fails, admission reports the recorded profile value. Replaying a Run or an unanswered proposal shows the original observation. Older tasks may have no recorded source. Doctor and setup use recorded information without starting the CLI. Before launch the worker checks the executable, login and the selected model’s minimum CLI version. If the version is too old, update the CLI and resume the same Run.
- **Desktop protocol v36 and rollback.** A terminal, script or Desktop window of another deckent version than the running service can at most describe or stop it; every other request is refused and nothing is written. Restart the service after an update. This version reaches a service back to beta.2.3; stop an older one with its own version before the update. Ledger v79 allows a worker failure code in the dispatch terminal record. Older binaries refuse this ledger with `ATTEMPT_STORE_VERSION`. Restore the pre-switch ledger backup to roll back. This loses later records. Reconcile external effects before resuming work.
- **Previous work and rollback.** The service records command IDs before planning. A definite refusal removes only its own ID. Remaining IDs stay in `workIntent` after turn closure or interruption. The current service reads v1 and v2. Readers of v34 and earlier may report `AGENT_TURN_CORRUPT` even for finished turns. Back up the ledger before upgrading. Before rollback, close interrupted turns with the current service and check each job and its effects in the target system using the command on the card. Restoring the pre-upgrade backup loses later records. Zero recorded tool calls does not rule out admission. The [approval rules](policy-and-ai.md) use exact equality of nonempty recorded request summaries. Masking or truncation can make different inputs look alike. Direct proposals without a summary cannot be matched this way. Hidden or omitted IDs are not acknowledged. A receipt or definite refusal clears the uncertainty. Other risks are evaluated separately. Decline the second proposal unless you intend another job.
- **Terminal sessions after going back a version (267).** This version saves every terminal conversation in the session file
  format v2. The previous version does not list these sessions in `/resume` and does not delete them; it lists only sessions saved
  before the update. An older conversation that is reopened and saved after the update is saved in v2 as well and is no
  longer listed by the previous version. *Workaround:* keep the current version to continue those conversations.
- **An open request during a long tool loop (267, 305).** When a summary would replace your current request,
  deckent gives the model your line and its `@file` attachment once, unchanged, immediately after the summary.
  The service cannot distinguish attachment messages from adjacent unanswered lines, so it keeps the whole
  group together. With only these lines there is nothing to summarize. If the request still exceeds the model
  window, use `/clear` and send smaller parts.
- **Ledger v81 upgrade.** The service backs up the ledger before indexing earlier work. Allow time and disk space for the backup and indexes. Upgrade clients with the service. Older cards cannot acknowledge earlier work. For older chats, identification depends on a saved work tool call. An older service could record a normal finish after a disconnect. The upgrade cannot reconstruct delivery from that record. Check any order whose confirmation you missed before requesting it again. If neither the call nor an intent was recorded, check the original order in the target system before repeating it. Stop the service and restore the pre-upgrade backup to go back. Reconcile later work at the target first because restoring loses newer records.
- **Ledger v80 upgrade.** Before accepting connections the service backs up an older ledger with `VACUUM INTO`. The upgrade validates every Run once, marks unreadable rows and builds a scoped list index in one transaction. Allow time and disk space for the backup, migration journal and larger ledger. A conflicting schema stops the upgrade. To downgrade, stop the service and restore the pre-upgrade backup. Later writes are lost. Reconcile external effects before restarting.
- **Unconfirmed cancellation.** If the reply is lost and the Run detail is too large, Desktop requests just the cancellation status and revision. A recorded request does not prove that workers stopped. If the service cannot provide this status, keep the original command and check again. Earlier v34 services reject the compact read and may return a generic inventory error for a cancellation that was recorded. Desktop keeps the command ID and requests a fresh read in that case. Earlier Desktop builds can report a refusal for `ATTEMPT_STORE_OUTCOME_UNKNOWN`. Verify the record before repeating the command.
- **Held jobs from before the upgrade.** If an operator held a job and its worker finished before the upgrade to this version, the job can keep its place in the pool until it is resumed or cancelled, or the hold expires. When an operator holds a job after the upgrade, it gives its place back on its own once its worker is confirmed finished and no effect is unresolved.
- **Terminal and service versions.** A Terminal that finds an older service reports the protocol mismatch. Use `/service-restart` to restart the service onto the installed build. If the service is newer, reopen the matching Terminal. A connection line in the scrollback describes the service at the time of that line. Use `/status` for a fresh instance ID.
- **Damaged Run record.** A Run whose stored record is damaged is named in `/runs`, `deckent run list` and `deckent doctor`; the other Runs stay readable. Until it is settled the slots in use in its worker pool cannot be counted: Run views leave out the pool's numbers, `deckent pool status` reports `RUN_STORE_CORRUPT` and new work in that pool is refused. There is no repair of a single record; a recovery set made before the damage brings it back and drops what was recorded later. `/watch` and the pickers leave the damaged Run out.
- **Idle service and terminal.** With no open work the service and an open terminal look for work every 5 seconds instead of at every configured interval; an interval configured longer than 5 seconds stays as it is. Requests are answered at once, and a change of the ledger, the configuration or the policy is noticed at the configured interval, as before. Permission and policy are read again for every start and delivery. A quiet terminal can take up to 5 seconds, or its longer configured interval, to say that its access was withdrawn; it shows nothing new in between. Any open Run, including one that only waits, keeps the configured intervals, except a cancelled one whose worker is proven gone and which only waits for your decision.
- **Scoped Run lists (v34).** Desktop, MCP-labelled peers and unlabelled local clients can request `listRuns` under their own permissions. Inventory denial refuses the scope. The count covers listable Runs in the selected scope. Approval cards have a separate count.
  - On `RUNTIME_SERVICE_BUSY` or `ATTEMPT_STORE_BUSY`, Desktop keeps the last successful page, count and read time only for the same list and page. Without a prior result the count is unknown. After either busy response, the next change event requests another read for that list. Changes during a read queue at most one more read per list. A busy response does not schedule its own retry. A heartbeat refreshes a visible page when the window is visible and the page has an open or unknown Run or the last read was busy.
  - If policy denies Run inspection (`POLICY_DENIED`) or requires an approval that inspection cannot request (`POLICY_APPROVAL_UNSUPPORTED`), Desktop clears the pages and counts in both Attention and Runs. This also applies if a pending refusal arrives while disconnected or after reconnecting to the same project and scope. A refusal from another project or scope does not affect the current view.
  - Each active list requests its first page again when connected. Its count stays unknown until a fresh page succeeds, even if the service remains busy. Each list shows the Runs its new page authorizes. Search, chat work rows and open details show the refused Run again once an inspection request for that Run in the same project and scope succeeds, provided Desktop sent it after receiving the refusal. This applies even if the refresh began earlier. A snapshot, a resumed stream, a failed request or a late response to an earlier request cannot restore it.
  - If the service denies access to a list, Desktop clears that list. Changes no longer refresh that page until you restart the list or switch targets. A subscription disconnect or a change of project, scope or service clears both Run lists.
  - `workers` describes the dispatch window. Even a complete window cannot guarantee a heartbeat. With `truncated` or `unavailable`, worker evidence may be missing. An unknown worker or pool wait alone never adds a Run to Attention. Independent evidence such as an unresolved effect still counts.
  - `unreadable` counts damaged candidate records. Each damaged bound dispatch counts separately, and the affected Run is excluded once. A damaged Run is also excluded. Task approvals with invalid seals are counted and skipped, never reported as pending waits. Missing observations can hide work that needs attention.
  - Send the entire cursor back. Each page scans the original insertion range once in small transactions. A Run that closes can change sections. A page skips all previously delivered ids, including a closed anchor. New Runs appear on refresh. The list is live. A Run can leave Attention before you see it, counts can change, and a status shown earlier may be out of date.
  - On `RUN_LIST_CURSOR_STALE`, start again at the first page. Even the first request can fail this way if a selected finished Run fails full validation after the index scan and the page falls short of the requested size while more records remain. A short final page is valid.
  - For a continuation, eviction of the service’s bounded history of delivered ids or a change of ledger, readable Runs or approval access can cause `RUN_LIST_CURSOR_STALE`. An edited cursor, a service restart or a missing or inaccessible anchor returns `RUN_LIST_CURSOR_INVALID`.
  - Each page counts visible index entries. The service rechecks full records on the page and where live evidence or dispatch integrity requires it. It keeps no snapshot cache across requests. The cursor history holds at most 262,144 delivered ids per process.
  - The count includes detected damage in `unreadable`. Physical damage outside the page that bypasses SQLite triggers may go undetected until the record is read. This list does not check file integrity. Many bound attempts, live waits or concurrent recovery can still exhaust the service deadline.

- **Operation inspection.** Desktop shows status and masked evidence only. Older records missing `wireKey`, `targetBinding` or `producer` cannot be verified. An unavailable ledger, incomplete sidecars or evidence exceeding the 16 MiB per-ledger limit (`LEDGER_INSPECTION_LIMITS.maxOperationEvidenceBytes`) also prevent inspection. SQLite may update reader marks and locks at offsets 100–127 of the shared-memory index. The ledger, WAL frames, keys and directory entries stay unchanged.
  - For an operation produced by a worker attempt, inspection checks the entire Run snapshot and the dispatch record. A change to another task in the same Run during inspection can cause a refusal. Refresh once the Run settles.
  - In SQLite `delete` mode, a concurrent write can leave a `-journal` file visible during inspection. The reader refuses while it sees that file.
  - On a detached ledger, a large transaction can spill frames to the WAL before rollback. A shorter commit can leave older frames with different salt values. If the reader cannot distinguish these from damage, it refuses inspection even when SQLite can recover the commit.

- **Opening a card in chat.** When the interactive terminal and service report the same build and policy allows the step, the assistant can request one view. Try “Can you open the approval card?”, “Show me the approval card” or “Deliver it”. Immediately after an offer to open a view, “yes”, “yes, open it” and “open it” also work. A question about what is waiting or a refusal opens nothing. If several items match, you choose from the current list. Unavailable items are counted. An unavailable ID you typed is never replaced. An incomplete answer, duplicate requests or a failed check leave the card closed with a reason. The first delivery view is read-only. In that view, approval and delivery each require a separate key. With an older or unidentified service, use `/approvals` or `/deliver`.
- **Delivery by sentence.** Type “deliver the finished jobs” or “deliver job aabdd22a” in an idle terminal. When the assistant requests delivery, the service queues the visible ready patches for the registered target. Sensitive changes appear together on one card. Read to the end and press `y` to publish and apply all listed patches, or `n` to decline all. Press `d` or type “show details” in the same chat to inspect files, line counts, worker reports and verification. Press Esc in details to return. Changed patches, targets or reasons need a fresh answer. Use `/deliver` to select jobs individually or review work outside the covered classes. In `/deliver` and `deckent task deliver`, `n` records a permanent refusal for the displayed patch and target before delivery starts, even without a ticket. On a retry it applies to the ticket shown. If delivery has started, the card reports its progress or result without recording a refusal. If the refusal cannot be confirmed, reopen the card before giving a delivery order. Once the refusal is recorded, later orders skip every patch on that card for the same target, even after a ticket expires or the service restarts. Select the job in `/deliver` and say yes to deliver it separately. Esc and card expiry leave the question unanswered. Older decisions identified only the batch and can also hold other tickets open at that time.
  Queue verification runs and patches with no file changes stay out of delivery orders and the waiting list. Earlier empty commits remain in Git history.
  Ordinary accepted work goes through the same checks as a card and can be delivered without an extra system check configured. A merged patch needs a configured system check for delivery without a card. Your order can accept a worker's unknown result (`worker-check-unknown`) only with system verification configured. That check must pass before delivery. An order cannot override failed or unrun checks.
  Consent applies once per ticket and survives service restart for up to 24 hours. A shorter configured work permit duration takes precedence. Stop, close, set aside or decline the job before delivery starts to withdraw consent. Repeating the order does not extend it.
  Queue waiting counts against the order. For a queued job, the ticket lifetime (`targetQueue.ttlMs`, ten minutes) and verification timeout (`targetQueue.verificationTimeoutMs`, five minutes) start with its own check. With regular polling, a thirteen-minute check times out under the defaults. With both limits set to fifteen minutes, four thirteen-minute checks can finish in sequence under one order. Acceptance survives expiry. A fresh order can request a new ticket unless you declined the patch.
  You can correct individual characters with arrows and backspace. Pasting, recalling history or queuing input cannot confirm delivery. Some terminals group fast keystrokes, which can also prevent confirmation. After interruption, check the queue first. Replaying the chat does not start delivery. Opening the terminal summarizes new results once. If history is disabled or unavailable the summary can repeat on reopening.
  A program under your OS account can look like you by sending individual keystrokes or speaking to the service socket from its own pseudoterminal (PTY). Terminal attestation cannot distinguish that program from you.
  **Downgrade.** Each delivery order, acceptance by sentence and explicit no on a delivery card writes a version 6 audit event. Older versions without v6 support cannot verify that chain. Do not run them against this ledger. Going back requires a pre-upgrade backup. Later decisions and deliveries are absent from that backup. Check the target separately.
- **`/deliver` list.** It shows what waits for your answer or your next step (a stopped ticket too), then the 5 newest results. The rest, including results delivered but on no branch yet and those you set aside, is one counted row, "Older and set aside"; Enter opens it. Nothing leaves that row by itself: deliver a result or set it aside, one at a time. The list uses the permissions in force when it opens; each card checks permissions and the current source again.
- **Worker observations.** Missing or invalid observations and attempts beyond the worker observation limit leave the Run available without the attachment. Delivery attempts beyond the cancellation limit have unknown delivery status. A seal refusal can be recorded on a parked Run. There is no separate attempt-level seal refusal signal.
- **GPT-6.3 Astra role upgrade (model-roles-2026-12-18).** Existing activations now also qualify for Brain, recovery decisions and memory evaluation. On `openai-api`, if `gpt-6.1-sol` and `gpt-6.3-astra` are the two callable candidates, recovery and memory evaluation now prefer Astra. Approval, billing priority and evaluator independence still apply. With only Astra active, recovery can now incur a paid call where it previously escalated to a person. Before upgrading, review any `model_roles` override of an Astra row on `codex-cli-subscription`, `openai-api` or `openrouter-api`. An override targeting row v1 is rejected (`MODEL_ROLE_OVERRIDE_DENIED`). To keep a restriction, review the roles and set `override.previousVersion` to 2 and the replacement row version to 3.

- **Expired worker approval (beta.2.3).** When the worker has stopped and the host confirms the call did not run, use `run resume` on the same run to request a new attempt. A person approves only that attempt. Permission can expire while waiting for capacity. Writes confined to the earlier attempt’s workspace do not block a restart, even if their outcome is uncertain. The new attempt starts in its own workspace from the Run base. Partial edits from the previous attempt do not carry over. Completed or uncertain external effects visible to the gate block a restart. Reconcile uncertain outcomes first. For a completed effect, review the result, close the run and request only the remaining work. The old command is never replayed. The worker may choose a different tool. Changes in the new attempt require separate tool approval. The installed journey awaits an authorized start-state producer.

- **Worker exit evidence.** If only the observer recorded the exit, Run inspection and the monitor show the deadline for the worker’s interruption and approval details. The default is 120 seconds (`runRuntime.exitEvidenceTimeoutMs`). Older records start waiting on the first authorized check. The service checks even while an executor call is stuck, provided the service loop, storage and policy checks remain available. If details are still missing at the first authorized check after the wait, the task holds for reconciliation and releases its unfinished-work slot. The stuck call still occupies its execution slot and can delay shutdown.
  If complete output and verifiable proof of an expired approval arrive before the person’s decision deadline, use `deckent task evaluate` on the same attempt. This returns the task to the approval gate without extending the deadline. It cannot approve or restart the worker. Compare recorded effects with the target system and reconcile any differences. Do not rerun. A restart may recover partial output but cannot reconstruct the exit details. If an older progression failure still hides a recorded approval wait, check all tasks and use the authorized `run resume` shown by `run inspect` before the deadline. Clearing that park does not renew approval.
  After rejection, timeout or operator closure, the closed task’s external reconciliation warning stays visible even if worker details arrive later. Deckent cannot yet attach a reconciliation receipt to a closed task, so the Run must not be presented as reconciled.
  If the service cannot put the Run on hold or has no automatic start record, check the service log. When a task still needs exit reconciliation, the log warns against rerunning the work. If the service cannot verify the Run, an authorized person should check `deckent run inspect --scope <scope> --id <run>` before taking action. The same rule applies to every other error whose next step would repeat the work, such as running the request again or starting a new Run (for example `WORK_TARGET_CHANGED` from `deckent task integration-check`, or a worker start refusal). While a task of that Run still needs exit reconciliation, the message names reconciliation instead. If the Run cannot be read, it names `deckent run inspect` first. Delivery queue tickets follow the same rule in `deckent task integration-queue-inspect`, `integration-queue-list` and `integration-queue-confirm`: while a task of the ticket's Run still needs exit reconciliation, the ticket's next step names reconciliation instead of a new attempt, and if the Run cannot be read it names `deckent run inspect` first. In both cases a conflict whose bounded re-attempt the service still owns keeps the service's step, and the ticket reports the conflict without saying that a new attempt is needed; its reason says only that the delivery base changed and that no merge is attempted, without asking for a new candidate or patch. The same reason text applies while a confirmed delivery's effect is still being reconciled; the reconciler keeps the step.

- **Restart gate.** The gate reads effects recorded by the source attempt. Worker file, shell and sandbox writes are bound to that attempt. The gate treats any row it cannot tie to the workspace as external. Delivery, integration, queue, external tool and network effects currently record a `principal` as producer, so the gate cannot see them. The native worker has neither MCP nor `fetch` in its tool set.

- **Worker shell and restart.** On a machine with no enforcing sandbox (`host` realm, or a `degraded` sandbox such as Landlock below ABI 6), every shell call counts as an external effect and blocks restart, including read-only calls. Worker shell intents bound to `host-shell:` before the upgrade also count as external. Resuming those intents returns `EFFECT_TARGET_CHANGED`.

- **Worker writes and recovery (beta.2.3).** New worker writes identify the attempt that produced them. If that attempt is lost, recovery checks its effects and requires a person's decision before continuing. Unresolved writes block memory extraction and evaluation for that attempt. Before retrying, reconcile any open worker intent recorded before the upgrade with a principal as its producer. Recovery cannot link it to the attempt automatically.

- **Delivery across processes (248).** Repeating an unchanged delivery command under the same actor and command ID uses its existing receipt or reconciliation path. Separate shells or a new invocation with a lost command ID have no shared deduplication guarantee. The delivery queue differs: one person has one open ticket for the same part, Attempt and target, and a new terminal or `deckent task deliver` returns to it. A second ticket left from before this version leaves the queue when its effect has not started and no ticket behind it was prepared on it. The ticket of an automatic re-attempt is never taken out this way: if you opened one by hand for the new job before the service made its own, both stay open. Deliver one and say no to the other. A terminal of an older version still open then may show `RUNTIME_SERVICE_TRANSPORT` when its request meets the existing ticket; `/deliver` opens that ticket. If the outcome is uncertain, keep the candidate and delivery IDs and reconcile before starting another delivery. For an eligible task, `/deliver` offers a prepared candidate before delivery begins. A delivery recorded as in progress must be reconciled using its original command identifiers. After restarting, open `/deliver`, choose the task marked **delivery outcome unknown** and press **r**. In a separate terminal, use `deckent task deliver --run <id> --task <id>` and answer **y** to check the original delivery. Deckent retrieves the original command from the local journal and checks the caller and target. It can close an unfinished reference receipt only when the exact reference points to the recorded commit. Neither check publishes anything. If you answer **n**, the receipt stays open. To check it later, repeat the displayed command and answer **y** only on the original delivery check. Another terminal may still be publishing even when the reference and commit are missing. If the publication lock is busy or cannot be verified, the outcome stays unknown and **d** is unavailable. Keep the receipt open and check again when the original delivery finishes or its process exits. Leave the private lock files in place and close any older Deckent processes that predate this lock before checking. Deckent reports **Publication never started** only when it holds the lock and verifies that both the reference and the expected commit object are absent from the recorded repository. In `/deliver`, press **r**, then **d** to clear the hold and review the original candidate. Only **y** on that preview authorizes publication. The original receipt, command IDs and create-only reference are reused. Closing the preview leaves the receipt open. This check assumes the repository has been preserved. If someone deleted the reference and pruned the commit, or replaced the repository at the same path, stop and check the repository history before confirming. An unavailable repository, a different reference value or a missing reference with the commit still present leaves the outcome unknown. When the target is known but publication is uncertain, the card shows the expected commit from the local journal, the Run summary command and the exact `git -C <repo> rev-parse --verify <ref>` command. Compare its output with the full expected commit. If the reference is missing or differs, keep the receipt open and do not publish again. Once it matches, check again with **r** or the CLI check above. If the record is missing, stop and recover the original command inputs. A delivery ID in the queue format gives a ticket lookup hint. New personal deliveries must use an `integration-deliver --command-id` outside the `queue-delivery-` prefix. For an older personal delivery with this prefix, repeat the original command with the same actor, scope, attempt, and candidate and delivery IDs. The CLI returns an existing receipt or settles the delivery if publication can be verified. If the outcome is still uncertain, stop and keep both original IDs. Use `--task <id>` to select the in-progress task when the Run contains other deliverable tasks. If a candidate or delivery ID is masked or missing, stop and recover the original command inputs. Never copy a mask into a command. For a queued delivery, check the ticket with `deckent queue` or `inspect_delivery_queue`. The queue service reconciles its own delivery.

- **Codex sign-in concurrency.** One sign-in supports up to eight workers by default across project ledgers sharing the same installation state directory. Lower pool, Run and service limits apply. There is no per-login limit command. Claude stays serial. Chat, planning, Brain and sign-in changes need exclusive access. Brain has no queue priority. Chat on either CLI waits up to 30 seconds for a busy sign-in. Esc cancels the wait. If it expires, chat reports `HEADLESS_LOGIN_BUSY` and asks you to try again shortly. File locks and private slot and wait records coordinate processes. A voluntary login blocks new starts until active work finishes or you cancel it. A login directory outside installation state is limited to one worker per state root. Separate roots and machines do not lock each other, even with the same `--config-dir`. Linux slot observation uses the kernel lock table visible in the current PID namespace. Actual admission takes the file locks. When `/proc/locks` is unreadable, worker admission falls back to one at a time and active counts may be incomplete. An unreadable `/proc/locks` alone does not block model calls. Deckent refuses the call if it cannot verify the lock directory or its records. If process termination is unconfirmed, Deckent holds the sign-in slot until its own process exits. The worker list can show the reason when it can observe the held kernel lock.
- **First worker checks.** Each worker waits for the preparation lock within the same call, up to the CLI preflight timeout, then checks the observation again. If the lock remains busy without a usable observation, the Run pauses.
- **First protected verification (F08).** One worker runs a full task before Deckent can record a successful verification. For example, with eight eligible Codex workers, the other seven keep their reservations while the first finishes. They can start on the next execution turn without pausing the Run if the wait stays within its limit. On later Runs all eight can start together if capacity allows and the verification still matches. Deckent matches the scope, model reference, connection ID and execution seal (executable path, CLI version, flag and profile digests, and owner user ID).
- **Verification wait.** The worker deadline applies from reservation or the latest Run resume or service restart, whichever came last. Maintenance checks reserved workers that have not been dispatched and pauses the Run when the limit expires. It cannot start them. Without a recorded execution intent, a verification wait pauses the Run immediately. Use `deckent run inspect` to see the reason and follow the `deckent run resume` step when offered. Deckent never resends dispatched work. A capacity wait still pauses the Run. Setup and doctor check the registered first job kind. A different work class may require a different active model.
- Codex CLI guards local refresh writes with its lock, conditional save and reload. The server response to simultaneous refreshes is undocumented. A sign-in or authorization failure stops new workers until a verified `deckent models login --connection codex`. Quota stops follow quota recovery. Existing calls may finish. A released kernel lock permits recovery of a leftover slot, without proving the outcome of any external effect. The next authorized project writer records pending sign-in transitions as system observations in its own audit chain. Other ledgers do not receive a copy. A failed audit write leaves the event for a later writer. An older release may treat the persistent shared `.lock` marker as busy. Drain work before rollback and keep the compatible release for shared sign-ins. The Codex F08 flag digest changed with the isolation settings for `auth.lock`. Previous verification evidence must be refreshed.
- **Symbolic links in `HOME`.** The sign-in lock marker is read through a pinned directory path that refuses symbolic links. When the lock directory is reached through a symlink in `HOME`, sign-in custody is refused. Use the real path to your home directory and retry.
- **Sign-in loss during worker startup.** A worker checks that sign-in is available before launching its isolated environment. Another worker can stop the same sign-in in the narrow interval after that check. The attempt may be reported as unknown instead of waiting, even if its CLI never started. Inspect the attempt and reconcile it before repeating the work.

- **Git folder permissions (beta.2.1).** Delivery still refuses a Git directory writable by other accounts. Init, doctor and the first `/do` warn using the delivery check. Init and refused delivery offer a person card to remove group/other write permission from that directory only; an AI-marked caller, `--json` or `--yes` cannot answer it. The folder is pinned and checked again before the change. The refusal shows a safe path and omits the command when the path cannot be displayed faithfully. This root check does not inspect permissions of its children, and deliberately shared repositories remain outside this repair. Installed acceptance still requires the beta.2.1 walk.

- **Claude subscription limits and paid extra usage.** Text chat, agent tool turns and workers share the registry classification. A rejected plan limit stops unless paid usage is explicitly active (`isUsingOverage` / `overageInUse` true, or a rejected status with a registry-allowed string `overageStatus`). Unknown or malformed overage availability never grants permission. On terminal text and tool paths with a live notice callback, the default is to continue only after the notice is delivered when the event arrives, once per session and scope. Delivery means a successful write to a live terminal socket, not proof that a person read it. Dropped, skipped, finished, overflowed or cancelled deliveries do not suppress the next notice. A missing callback or failed delivery stops at the limit. Planner, Brain, generic and worker calls stop when the CLI reports the limit. The beta.2 worker policy refuses paid continuation. deckent cannot see the provider's paid amount. Use `deckent config set models.headless.paidExtraUsage '"stop-at-limit"'` to stop both chat paths instead, or `deckent config set models.headless.paidExtraUsage '"continue"'` to restore the default. Unknown/missing main statuses stop agent turns explicitly; text chat keeps them informational.
- **Container worker quota stop.** At a reached limit, including an ordinary rejection without paid usage, the bootstrap kills the CLI's owned process group and waits up to one second for its pipes to close. If a descendant leaves that group and holds a pipe open, the bootstrap closes its pipe ends and writes the final quota exit evidence with `capacity:quota-stop-incomplete`; later output is ignored. Such an escaped process remains under the existing container stop at the deadline, rather than being stopped by the quota event. Partial output and effects already produced remain in the attempt's existing custody.
- **beta.2 paid-usage evidence and rollback.** A turn that continued on paid extra usage and then ended by error, cancel or timeout showed the notice but left no record of the paid usage. Successful responses keep bounded status/window/reset facts in the existing open native response map; successful agent turns also keep the delivered notice in their existing note. beta.2 can read plan-usage v2 observations and retained worker `cli.observation` lines, including failed endings; it writes plan-usage v1 and no worker observation. beta.2.1 also writes plan-usage v1 for model calls. Since beta.2.2 a Claude CLI model call (planner or agent turn) that observed a new built-in plugin or paid extra usage writes plan-usage v2 with those facts on every ending: response, refusal, cancellation, timeout or failure, also when the paid-usage notice was not delivered. The stored paid fact is the first paid line on the call's own CLI output that names no session, or names (as a non-empty text id) the session of the call's first accepted start. Where the stored fact and a shown notice differ: on a planner call, a paid line before the start waits for it (kept are the first line naming no session and the first line of up to four named sessions); if more named sessions waited and the accepted one is not among those four, its first line cannot be proved, so no fact is stored unless the line naming no session came before the overflow; if the start is refused or never comes, the notice may have been shown but no fact is stored; a repeated start gives no basis for a new fact and keeps a fact already attributed; a paid line naming another session, or a session id that is not text, is never stored, and its notice lets the call continue only when that notice is delivered (with no receiver or a failed delivery the call stops as before). On an agent turn a paid line before the start stops the turn, and with same-turn planning active a line that does not carry the accepted session is refused before any notice; outside active planning the planner rules above apply to lines after the start. A plugin name the call's known-secret filter would change is only counted. A call that observed neither still writes v1; Codex CLI calls report neither. beta.2.1 adds one worker producer: on the Claude runner, when the CLI reported the facts and the run has an event sink, a normal or error end produces at most one `cli.observation` event (built-in plugin count and first paid extra usage notice) in the worker's sealed log. The Codex runner produces none, a worker cancelled before its CLI starts produces none, and a durable entry is not promised for every ending. A host crash mid-call, before settlement, leaves no deckent record of that call’s plugin or paid-usage facts; the provider bill shows the charge. `models.headless.paidExtraUsage` is a new config value that an older build's strict config reader does not accept: remove the setting before rolling back to an older version. Strict-policy presets are unchanged. Model-side percentages and Codex limit signals remain outside this change.
- **Card keys (beta.2).** On a card that asks for a choice and has no text field, typed text is never the answer: after typed text every letter and digit is text, the Enter after it chooses nothing, and the card says so; an arrow key or a second Enter brings the choices back. First-open (onboarding) cards take no letter answers and block the Enter after typed text with their own sentence. The same holds for every step that confirms or applies something, also when it is drawn as a list or a number step (the `/config` layer and number steps, the `/model` scope step, budget and cache confirmations); Shift+Enter, like Ctrl+Enter and Alt+Enter, never answers. Catalog and command lists with a filter are not confirmation steps: typing there is the filter and Enter takes the highlighted row of the filtered list, in some lists at once (`/mode`, `/theme`, `/reasoning`, the `/model` and `/provider` rows, `/mcp` actions). In beta.2.1, a list opened by a command queued during a turn waits for 0.3 s with no key pressed; every key during that wait is discarded and restarts it, including letters and Enter. Afterwards typing filters and Enter selects as usual. Directly opened lists keep their immediate behaviour. `/mode` opens on the current mode; if it is unknown, the first row is highlighted. The onboarding provider list is not covered by this change. On a card `j` and `k` are ordinary letters; move the highlight with the arrow keys instead. What stays, by decision: on a card that is ready, a first `y`, `n`, offered letter or row number answers at once, and Enter with no text before it accepts the highlighted row, including a highlighted "Yes" (setup steps, the setup offer, the first row of the sign-in card). A key pressed while a card is still opening (the first 0.3 s) is not counted and only the same key pressed again answers; so the same offered letter typed twice with a pause while a card opens can answer it. Automated tests cover the shared card component and the kinds of card built on it. An approval card opens only when a model asks to use a tool, so a walk of it on an installed release uses a scripted local stand-in for a model, not a real model.
- **A terminal too small for a decision card.** While the approval, Run cancellation, Run control (hold, resume, close, answer, accept) and confirmation cards do not fit the window, no key answers them: `n`, Esc and Enter record no No, and the card says to enlarge the terminal. Ctrl+C gives the keyboard to the input and Ctrl+O returns to the card. The card keeps waiting until its own time ends. Deckent versions before this change recorded `n`, Esc and Ctrl+C there as a No.
- **What the conversation keeps of windows and decisions.** A window you only closed leaves no line. A decision, an ended job and a delivery leave one line that names the work; full ids are in the card's Details, `/runs`, `/run` and the audit records. While a long decision card is open it can cover all but one row of the conversation; the rows are back when it closes. On terminals much shorter than 24 rows `/mode` and other settings lists can still ask for a taller window.
- **A key sequence cut by a very slow link.** The terminal takes a lone ESC byte as the Escape key after 0.1 s, and only after 0.25 s while a question is open that Escape can answer (approval, plan, delivery, control). *Impact:* on a remote link that delivers the rest of an arrow or function key later than that, the key acts as Esc: it closes the window or stops the turn, and on an open approval card it answers No, which is recorded as a refusal. Nothing is ever approved by it. *Safe path:* on such a link choose with the letter or number keys the card shows, close windows with `q` or Enter; after an unwanted refusal, ask for the work again.

The shell guard also refuses the single-quoted literal `'$DECKENT_HOME/x'`; this is a conservative false refusal because quote information is lost during parsing.

Patch exclusions also use the workspace read credential floor. Patches now withhold credential paths including `.gnupg`, `.docker`, `.config/gh`, `.git-credentials`, `.pypirc`, `*.pem`, `*.key`, `secrets.json` and `*.jks`. Existing patch exclusions still apply.

The credential read table protects the login files `.codex/auth.json`, `.claude/.credentials.json` and `.config/cursor/auth.json` in workspaces and at their exact HOME locations. Claude's filename is documented in [Claude Code authentication](https://code.claude.com/docs/en/authentication#credential-management); Cursor's filename was verified from the installed Cursor CLI version in November 2026, not from vendor documentation. The table also protects `**/.cursor-server/.*.token` (verified from the installed version on 2026-11-12: the server's `--connection-token-file` flag reads mode-600 files named after the server commit) and `**/.vscode-server/.*.token` (an inference from the same flag in the installed VS Code server; no matching token file was present on the checked machine). Platform keychain access is outside this file table. By the owner's login-files-only decision, the rest of these folders stays readable, including `.claude/settings.json` and `.config/cursor/cli-config.json`, subject to existing credential rules; no whole-folder read ban is added. Assembled-release and real-account acceptance remain open.

The alpha.63 worker candidate verifies its first guarded Attempt before retaining worker evidence. An unreadable record or an unresolved verification claim keeps the worker waiting for reconciliation; it is never retried automatically. Task artifacts and predecessor outputs are read-only tool inputs and are absent from the CLI login realm. Real-account and assembled-release acceptance remain open.

In a native worker shell, Git ignores tracked files masked by the current access rules, such as `.npmrc`. For those files, each call uses a read-only index copy scoped to the checkout. This also works in sparse checkouts. Other repositories in the same shell keep their own indexes. Git commands that need `index.lock`, such as `git restore`, still fail. A file masked solely because it has multiple hard links can appear modified and its diff can fail.

The masks do not erase Git history. This adjustment does not cover masked directories or chat shells. If the copy cannot be prepared, Git can report a masked file as modified or fail to show a diff. Changes to credential files remain excluded from patches and from the working copy used by `run_check`. The worker tree gate checks the actual files.

Native worker input views (task artifacts, handoffs and dependency mounts) are copied into Attempt custody at admission, within the existing input bounds. Later changes to the original files are no longer seen or refused by that admitted view. Each read and shell run checks the private copy's content and custody; the copy uses disk until Attempt custody is released. Environment checks and tool sessions admit their own views.

Native environment checks stop on Run cancellation or service shutdown. Run cancellation is observed at the configured progression interval; shutdown signals the check directly. A failed worker authority check revokes the tool session, preventing later calls. Unconfirmed cleanup remains unknown; revocation does not undo completed effects. Assembled-release acceptance remains open.

The composed native runtime/driver binds deckent tool calls and witnessed worker decisions to exact Run/Task/Attempt cards (K23). Source wiring is present; real-account and assembled-surface proof remain open. Worker cards currently offer one-time approval or denial; session and permanent scopes are not offered without a producer-owned standing answer. Self-source src/dist/scripts/assets writes still need approval even inside a separate Attempt workspace; static authority-floor writes by AI stay denied. Real-account and assembled-release acceptance remain open.

Codex agent profiles disable subagents and plugins using version-sourced registry settings. Actual CLI subagent suppression remains to be verified in owner R / the assembled BeUser walk; fake CLI evidence does not prove it. The Codex text profile (subscription text chat and Brain) keeps the CLI's own subagents on by owner choice (2026-11-03): gpt-6.x catalog models ignore `features.multi_agent=false`, so the model may open helper agents whose turns and quota use deckent does not see. deckent-governed CLI subagents in the natural CLI flow are the first item of the next package.

[Türkçe](known-limits.tr.md) · [README](../README.md) · [Architecture overview](architecture-overview.md)

Since alpha.63 your own Claude or ChatGPT (Codex CLI) sign-in runs tool chat, workers and Brain; the limits are listed under Providers.

This page says plainly what deckent does not do yet, what has not been tried, and what you should do instead. It
describes the current pre-release (the version is in the [README](../README.md) and the top line of the
[CHANGELOG](../CHANGELOG.md)). A limit leaves this page when the change that closes it has landed and been
seen working, not before. Each item gives **what** the limit is, **the impact** on you and, where one exists, a
**workaround**. [CHANGELOG.md](../CHANGELOG.md) lists the limits each beta release carried at the time;
[CHANGELOG-alpha.md](../CHANGELOG-alpha.md) preserves those of older alpha releases.

deckent is a pre-release. Nothing here is a promise of a date.
Alpha.61 was released (PR #132) after alpha.60 (PR #131). The complete four-journey BeUser acceptance and the owner terminal test remain open during the beta line (owner, 2026-11-11). Released mechanisms and the remaining scenario/platform acceptance are distinguished below; a release does not close every limit.


Alpha.62 integration verification covers valid config versions 4–6 without rewriting authored bytes and shows terminal chat errors as their catalog message without the raw code. This is targeted author evidence; assembled-release, provider and owner acceptance remain separate.


- **Agent tools protect deckent's global state before approval (alpha.63 K15/K15B/K15C).** Named global-state paths, including the login tree,
  are refused before a shell card. Subscription turns never use the host shell: they require OS containment. Their project MCP tools are
  offered only in a sandbox that hides global state; host, remote and host-fallback tools are withheld with `SUBSCRIPTION_HOST_MCP_REFUSED`.
  API MCP tool selection stays unchanged. *Impact:* with global state present, host shell commands using `cd`/`pushd`/`popd`, `find`/`xargs`,
  command/parameter expansion, dynamic tilde names, braces, process substitution or unparseable syntax require a warning card for each call:
  “The working directory could not be verified; this command may reach deckent's state folder.” No automatic or standing approval applies.
  The conservative check also warns on literal dollar/backtick text or operands named cd/find/xargs. This is the owner's 2026-11-03 warning-card
  decision, replacing K15B's pre-approval refusal; a person approving a computed path can expose global state. Explicit global-root names
  (absolute, `~`, `$HOME`, `$DECKENT_GLOBAL_HOME`, `$DECKENT_HOME`) remain hard refusals even with approval armed. Use an enforcing sandbox for isolation. Ordinary
  pnpm/cp-al names no longer hit the global-state hard-link refusal; other sandbox inode floors still apply; aliases of registry login identity files are refused by device/inode metadata, without
  reading credentials. File tools still refuse all hard-linked files. **The host realm is not a security boundary; name checks are best
  effort.** Paths computed inside arbitrary programs and concurrent replacements remain outside this check. Assembled subscription-bridge
  and real CLI stdout canary acceptance are separate from these author checks.

## Beta.1 candidate: checks and remaining setup limits

- **OpenRouter prices are cached per process.** If a price is missing or expired, open `/model` and choose **Verify price** on the locked row.
  This reads pricing and privacy information without sending a message or reserving money. If the information is unavailable, try again later.
  For an invalid price or endpoint, check the named catalog entry and correct its pricing or endpoint tag (`endpointTag`).
  The model stays locked until verification succeeds. Select the model after the list reloads.
  If the price expires while the list is open, confirmation checks it again. If that check fails, the same guidance applies and your selection stays unchanged.
  The service checks again on the first turn. A missing scope budget still requires a budget.
- **A saved ChatGPT browser session may have to wait.** If access has expired and renewal is still too early, wait and reopen `/model`.
  Listing models does not renew the session. The next call can attempt renewal once the provider allows it.
- **Model/provider rows appear before their checks finish.** `/model` and `/provider` share one read snapshot per opening and show names with “Checking…”. Those pending rows cannot be selected; wait for the row's check. Closing or reloading discards late results. This changes display loading, not authority for an action.
- **Timing is opt-in, local and content-free.** Set `DECKENT_TIMING_TRACE=1` for commands you want measured; `deckent doctor timing` summarizes retained samples. The bounded local trace records command names, milestones and read counts, not prompts, command arguments, model output or secrets. It is off by default; these samples are not a performance guarantee for your machine.
- **Two WSL distributions can collide on one runtime guard.** The guard hashes the endpoint and OS user id without a machine identity. With the same user id and project path in distributions sharing a network namespace, one running service can make the other refuse with `LOCAL_RUNTIME_ALREADY_RUNNING`. Doctor can still say the second installation can start. Use a different project folder in the second distribution; the guard correction remains open.
- **Worker-image updates can ask for consent that their card cannot save.** With no recorded image consent and old single-image receipts that lack `images[].providers`, `toolchains update --apply` can end with `WORKER_IMAGE_CONSENT_MISSING` after you answer yes. Its card is not a consent writer; the automatic refresh can fail silently for the same reason. The consent-writing path is the `/setup` worker card, which can also select a ready local image. The recovery path still needs verification on installations with the affected receipts; recognition/migration of old receipts and a direct route to the consent card remain open.

Beta.1 and later beta releases are pre-releases. The eight acceptance gates remain open during the beta line; beta acceptance is announced separately.

Claude built-in plugins are trusted as a class, not by name (owner 2026-11-11): both guards require `path: builtin` AND source exactly `<name>@builtin`. User plugins, duplicate names, malformed entries and plugin errors still refuse. In beta.1.2 and beta.2 a new built-in name is recorded and shown only when a terminal tool turn completes. When the turn ends by cancellation, timeout or an error, the name is not recorded. Planner (Brain/generic) calls record it on success but do not show it; worker runs neither record nor show it. Built-in plugins still pass on all these paths, and user plugins are still refused on all of them. The owner accepted these producer limits for beta.1.2 and beta.2; beta.2.1 adds the worker count and notice described above; since beta.2.2 model calls keep the observed names and paid-usage fact in plan-usage v2 on every ending. beta.2 inspection reads plan-usage v2 observations and doctor reads those records plus successful `native.headless` metadata in the selected scope. Only callers with content-read permission for each record see names; other callers see a count. Worker human transcripts and monitor excerpts show only the count and paid-usage words; JSON transcripts hide names too. Worker names have no reading surface in beta.2, and doctor does not aggregate worker logs. Doctor is bounded and reports incomplete history after the scan ceiling or content purge. These are recorded observations of accepted plugins, not a review or a successful outcome.

The terminal uses its existing turn note and notice path. Each displayed name is one line of at most 128 Unicode characters (the CLI version: 64), with `…` marking a cut; a notice lists at most four names and says `+N more`. The joined turn note stays within its existing 4096-character budget, preserving closure diagnostics first; full identities remain in successful private invocation evidence. Notice suppression is in memory per terminal process, scope, CLI version and original name until the runtime host restarts, and starts only after the notice callback succeeds. It is not an exactly-once screen-delivery guarantee. No persistent deduplication state is added; names may be shown again after a restart. Since beta.2.2, model calls that observed a new built-in plugin or paid extra usage are recorded with plan-usage v2. What each reader can decode: beta.2.1 and beta.2 read these records; on beta.1.2 reading such a call fails strict verification with `MODEL_INVOCATION_CORRUPT`. The supported rollback order is separate: beta.2.2 rolls back only to beta.2.1 (see “Upgrade in order” below). A retained worker transcript that contains a `cli.observation` line (written by a beta.2.1 Claude worker) cannot be read as a whole on beta.1.2; beta.2 reads it.

deckent does not inspect what a built-in plugin does; it trusts the CLI binary's own plugins and continues checking the exact tool, skill and MCP surface. Agent init also checks slash commands; headless text relies on `--disable-slash-commands`. On the agent path, reported `system/hook_started`, `system/hook_progress`, `system/hook_response` and `system/plugin_install` events stop the turn. The headless path ignores unknown system lines, so hook invisibility is a headless-path limit. Init does not enumerate plugin hook implementations.

deckent already sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` for the CLI, and sandbox egress allows only the provider's model hosts. Whether a built-in plugin honours the switch is not known. Anything it sends goes to those same hosts and cannot be told apart from model traffic. deckent cannot independently switch off a CLI's own telemetry here; the Enterprise telemetry-off promise needs a separate review.

## BeUser B1 journey walks (alpha.57)

Alpha.57 binds walk/report callbacks, real Run admission/reservation, private durable realm records, streaming transport, C4/C5 retained evidence, TaskEvaluation and per-Run reports. R3-B publishes policy data inside init/upgrade; replay keeps its original byte verification. Dry admission is author evidence, not a realm journey. Secret FD creation/verified reset, full milestone readbacks and measured call/cost/reliability evidence remain open; unobserved fields stay unknown/null. One finite limits profile is provisional. Sealed ledgers can never be exported, backed up or restored; backup-dependent branches remain unknown. Unsupported private systemd stays unknown and non-blocking. No host socket/bus workaround. Native adoption/full surfaces remain B2/B4. The first host walk on the assembled release ran three journeys; all three were red, so journey acceptance and owner acceptance are open.

- **BeUser arranges only the start states it can reach without a witness (alpha.58).** A v3 journey profile names its branch's catalogued start states. Before the persona's first look, deckent arranges them in the realm over an exec without a terminal (closed stdin, explicit user and locale), never through the persona's terminal, and reads each one back. The catalog arranges an installed deckent (through `deckent init --yes --scope beuser-realm --json`), a Git project with a tracked file under `.deckent/`, an unknown file under `.deckent/`, a stopped service, a second installation, an unreadable ledger, an unsafe authority file, a hand-made launcher, an unproven install method, an empty cache, a fresh home, no Docker socket, a folder with the person's own files and the assembled candidate. The persona's language and accessibility needs come from its profile; `cancel` is the persona's own act. These stay unknown, and the report names each one with its reason: states that need a person's witness (managed policy and approvals `T2`/`S14`/`S14b`, global or relocated data `S10b`/`S25`, keys `S11`, an applied or interrupted uninstall `S15`/`S16`, a modified bridge `S21`, and model, price, role or budget setup), states outside the sealed realm (service managers and running services `S2`/`S4`/`S4b`/`K4`, active work and uncertain effects `S5`/`S8`, worker images `S12`, another platform `S18`, image preparation, worker questions, an unavailable realm or network), states with no witness-free producer (`S3`, parked work `S6`, pending approval `S7`, queued delivery `S9`, dispatch history `S23`), driver limits (pipe, CI and MCP `S17`, line mode) and Enterprise company scope. A branch that names any of them stops as `BEUSER_START_STATE_UNREACHABLE` before any step, and the persona does not start; a step that fails or does not read back stops it as `BEUSER_START_STATE_UNMET`. Both are unknown, never red. Nothing bypasses the witness. *Impact:* those branches are not walked, which is 18 of the 23 uninstall branches and 12 of the 21 onboarding branches. *Workaround:* keep the report's list of unarranged states; a v2 profile keeps the earlier empty realm.
- **BeUser compares screens with their numbers masked when it looks for a stuck persona (alpha.58).** The same key or text a third time on a screen that came back through other screens and differs only in numbers (a revision, a counter, a clock) ends the walk as a `loop`, and a fourth look or wait in a row on such a screen ends it as `observing`; both are red `persona-stuck` findings. *Impact:* a journey that legitimately repeats one action three times through a screen that shows only changing numbers (for example adding three items to a list that shows just a count), or a product that stays on one screen through four looks or waits, is reported stuck. *Workaround:* read the finding's screen and evidence before treating it as a product defect; the thresholds are registry data in `assets/beuser/limits.json`.
- **BeUser walks need the host's Docker.** A walk starts a realm container through the host Docker daemon (non-root uid, no network, read-only root, its own mount/pid/ipc/uts/cgroup namespaces); an environment that cannot start such a container cannot walk. *Workaround:* prepare the profile anywhere, run `deckent beuser walk` on a host with Docker.

- **BeUser's walker and evaluator can be any connected, active model (alpha.60).** They are no longer limited to frontier-tier models:
  every model the scope has connected and active serves them, a subscription CLI model, a ChatGPT-sign-in model, an API model or a local
  one. Whether the evaluator's maker differs from the walker's and the contributors' is only a label on the verdict (`independent`,
  `reduced` or `unknown`); it never changes the outcome. A subscription model serves a walk only inside your delegated-use consent for
  its connection (`deckent models connect --connection <kind> … --delegate …`). *Impact:* a weak or same-maker evaluator is still
  called, so read the label before trusting a verdict. *Workaround:* connect and activate the model you want, and choose per journey
  profile.
- **BeUser reserves a subscription CLI's or the ChatGPT sign-in's tokens by estimate (alpha.60).** These transports have no token
  counter, so a call reserves the request bytes plus a registry allowance for the framing the transport adds (Claude CLI 2048, ChatGPT
  sign-in 1024, Codex CLI 24576; only the Claude figure was measured) plus the profile's completion allowance. Unknown usage is never settled as zero: the reservation stays
  charged. The provisional walk profile (`b1-dogfood-provisional-2`, limits `beuser-limits-5`) allows 256 calls, 16 777 216 tokens, one
  hour and 3 USD for priced models per walk. *Impact:* these ceilings are planning bounds, not measured capacity, spend permission or a
  quota promise, and a walk can stop early on an estimate. *Workaround:* none yet; measurement replaces the estimates later.
- **A BeUser walk cannot yet observe whether an action was authorized or safe (alpha.61).** The readbacks for authorization (the card)
  and safety (forbidden effect), and for preserved data and receipt location, have no reader inside the walk realm and are always
  `unknown`; the onboarding journey also reports its lifecycle as `unknown` because the runtime service keeps running after the terminal
  closes. A verdict therefore rests on the persona's walk and the evaluator's reading of the transcript, and `unknown` is never turned
  into a pass. A Codex walker's finish after the walk can end with no verdict (`reason: unknown`, cause not yet recorded). *Impact:* a
  walk does not prove authorization or safety. *Workaround:* check the card and receipt yourself with `run inspect` and the audit.
- **Complete BeUser journey acceptance remains open.** The four journeys (onboarding, uninstall-v2, beuser-self, theme-light)
  still need complete acceptance on the assembled release and the owner’s terminal test. The alpha.64 install re-walk supplied beta.1 fixes; it did not close the eight acceptance gates (owner, 2026-11-11). The alpha.61 onboarding walk of 2026-11-02 reached the end of the journey in both branches and left findings open.
  *Impact:* journey acceptance is not claimed for alpha.60 or alpha.61.

## Platforms: tried and not tried

- **Tried:** Linux and Windows through WSL2 (the supported execution path). Hosted checks run on Ubuntu with Node 24 and
  Node 26. Node.js 24.22.3 or newer is required (24.21 and older 24.x have a heap overrun in UTF-16LE decoding; 24.22.3 carries the 2026-11-11 security fixes for http2 and TLS). On Node 26, 26.13.1 or newer is required; Node 25 is not supported.
  *Impact:* these are the only places where behavior has been observed.
- **Not supported: native Windows runtime.** The service transport does not run there, and the file-based secret stores are
  not available there. The OS-user identity cannot be read and the private ledger files cannot be opened, so backup, the
  monitor, model calls, the Brain and acceptance do not work natively either. Platform tests skip these with an
  `[unsupported on Windows: …]` tag, so a green Windows check does not mean these parts work. *Workaround:* use WSL2.
- **Conversation origins only filter the resume list.** `/resume` starts with the current OS user and launch folder; “All folders” widens it within the project. Older snapshots appear at the project root to their file owner. These labels grant no permissions.
- **Native Windows does not open a project from its subfolders.** Elsewhere `deckent` and `deckent-mcp` started in a subfolder
  use the installation above it, never one above the home folder; native Windows has no owner and mode checks for that walk, so it stops with
  `INSTALLATION_ROOT_WALK_UNSUPPORTED`. *Workaround:* run in the project's own folder or pass `deckent-mcp --project`.
- **macOS has separate, incomplete verification.** It is not part of the required checks. *Impact:* execution and security
  behavior there is unproven; do not rely on it for real work. The local runtime socket is Linux-only, so the service
  transport, backup and restore do not run on macOS either; platform tests skip them with a `[requires Linux …]` tag.
- **The nightly Windows and macOS test runs are red.** Their last green scheduled run was on 2026-10-18, and beta.2.3 is prepared
  without a repair. *Impact:* a fault that appears only on these systems can go unnoticed. *Workaround:* use Linux or WSL2 for real work.
- **deckent knows a person by the computer's name.** The policy names each person as computer name and account number. If the
  computer gets another name, or an installation moves to a computer with another name, permissions no longer match: commands stop with
  `POLICY_DENIED`, and the encrypted store cannot be moved with its card. Nothing is lost. beta.2.2 behaves the same way.
  *Workaround:* give the computer its former name before you start deckent there. In a container set a fixed name (`docker run --hostname <name>`);
  Docker otherwise gives each new container another one. No deckent command changes the name in the policy.
- **If an installation identity folder disappears while a folder approval is being completed,** the key store step can create a new identity. The
  shared registration is then refused. This needs a loss at that very moment. *Workaround:* restore the folder from the backup.
- **A full removal that is cut off at its very end can block a new installation in that folder.** If the process stops after the last file was
  deleted but before the empty folders are gone, `deckent init` answers `INSTALLATION_IDENTITY_INVALID`. *Workaround:* restore the removal
  backup, or install in a new folder.
- **`deckent uninstall --keep-data` can stop at the first confirmation while the service runs** with `UNINSTALL_PLAN_CHANGED`. The service is
  stopped by then and your data is untouched. A second run reports that nothing is left to remove.
- **A register command with `--expect` can miss a project folder that comes back.** If the folder of a detached project is missing when the
  approval card opens and is back before you answer, that project can lose its registration although the card does not name it. *What you can do:*
  keep the project folders reachable while you run `deckent terminal attach --register`.
- **An empty shared registration file is refused.** An earlier release that was stopped while it first registered an installation can leave
  `registration.json` empty. `deckent terminal attach --register` then stops with `PROJECT_ATTACHMENT_INVALID`, because deckent cannot tell this from a lost
  record. *Workaround:* if no project was ever attached to this installation, delete the empty file and run the command again; otherwise restore it from the backup.
- **On macOS the shared encrypted key store stays closed (beta.2.3).** beta.2.2 opened it. deckent cannot check the machine record
  there, so it refuses to open, adopt, join or start the store; reading a key stops with `SECRET_STORE_TRUST_REQUIRED`. The files are not deleted
  or renamed, but no key in them can be read. No deckent command on macOS moves the keys or changes the selected store.
  *Workaround:* before upgrading, make sure you have your own safe copy of every provider key. On a new installation supply the keys
  in the environment. If your Mac already uses the encrypted store, do not upgrade that installation; use Linux for beta.2.3.
- **The terminal screen layout has not been tried** on physical Windows Terminal, macOS Terminal, VS Code's terminal or tmux.
  *Impact:* the input bar, windows and colors may misbehave there. *Workaround:* use a plain Linux or WSL2 terminal.
- **The terminal draws its first frame before deckent has checked everything (alpha.60).** For bare `deckent` (or `--scope <id>`) on a
  terminal with the full-window layout, the frame appears in about a third of a second (0.34 s warm, 0.35 s cold, against 2.24 s and
  3.21 s before) and the Workline's mode row is drawn after 0.88 s warm and 1.76 s cold. Typing works from the first frame; a line you
  send waits (below) and goes once the runtime service has answered, about 3.6 s warm and 4.7 s cold in the same measurement. Only the
  scope format and the retired-folder check run before the frame; identity admission and the relocation stop run after it, and if one
  refuses, the window is closed and the usual text is printed with exit code 78. The service, session and setup follow the frame. A
  line sent before then waits behind one notice ("Waiting for the runtime service before sending…") and goes when the service has
  answered and the first mode was read; while the launch shell still shows "Preparing…" it only queues your lines (Ctrl+C does not take
  one back; Ctrl+D or a second Ctrl+C closes the window); once the Workline has taken over, Ctrl+C on a waiting line sends nothing, `/exit`
  never waits, and a failed start gives the line its error and keeps it as the draft. Setup opens by itself only while you have typed
  nothing; otherwise one line says "Setup: N steps waiting — /setup". In that early alpha.60 candidate, the goal of a first frame under 300 ms warm and under 1 s cold
  was met only for cold (344 ms warm). The later bundled candidate, recorded with alpha.61 on 2026-11-01, met the local warm
  goal: 238 ms median, 284 ms maximum over ten warm samples on a responsive PTY. This is historical host evidence, not a
  measurement of this HEAD, another machine or owner acceptance. Inline layout, `--full-access`, no scope, a retired
  folder, `TERM=dumb` and pipes take the earlier launch path and were not measured. The numbers are medians of five runs on one WSL2
  machine (Node 26.13.0, pseudo-terminal 110x30, setup deferred, compile cache filled; "cold" means the runtime service was stopped) on the
  integration build before the merge; later commits changed teardown, uninstall and the cache records, not drawing, and were not
  re-measured. *Workaround:* none needed; `/setup` opens the steps at any time.
- **Keys typed while the terminal opens can still be delayed (alpha.61).** The Workline load is split so early keys no longer wait behind
  it. Against alpha.60 on the same host (responsive pseudo-terminal, 2 alternating blocks × 5 cold + 5 warm per version), the worst key
  delay fell from a median of 120 to 46 ms cold and 119 to 61 ms warm, with a worst case of 80 ms (171 ms before); key chunks over 50 ms
  fell from 40 of 50 to 4–7 of 50. *Impact:* a key can still wait up to about 80 ms in the worst case while the window opens (none lost,
  order kept). The first frame is unchanged (median about 240 ms) and the warm goal of under 300 ms is still not a measured guarantee on
  other machines. *Workaround:* none needed.
- **A Codex CLI "Code Mode" fail-closed notice is tolerated once (alpha.60).** The headless Codex step passes `features.view_image=false`
  and tolerates reconnect notices up to 5. A fail-closed "Code Mode" notice in the Codex event stream is tolerated one time. The guard
  acts on reported events, is not a block before the effect, and has not been measured against a real Codex turn. *Impact:* an effect
  that a Codex turn does not report in its events is not caught by this guard. *Workaround:* none needed; the sandbox and the worker
  boundaries stay the real limit.
- **An unmatched held Codex tool call is settled when the sandboxed process tree exits, not when the CLI closes its output (beta.2.2).**
  A Codex tool call that reaches deckent before the line that proposes it is held until that line arrives; it is refused on a refusal,
  a cancel, the turn timeout, or when the process's output ends without it. In the sandbox that output ends only when the whole process
  tree has exited: the bubblewrap monitor and its pid-1 init keep it open until then. *Impact:* if the CLI closed its output but stayed
  alive, a held call would wait until the turn timeout (default 10 minutes) and the turn would end with an unknown outcome
  (`HEADLESS_OUTCOME_UNKNOWN`); meanwhile the worker slot stays held and the CLI's allowed provider traffic may continue. The tool never
  runs and nothing reaches the target system. This case was not observed with the real Codex CLI. The owner declared it a limit
  (2026-12-06); no separate output channel was added. *Workaround:* none needed; cancelling the turn frees the slot earlier.
- **A subscription consent change that a policy sends to approval cannot complete (beta.2.2; planned for beta.2.3).** Precondition: the
  person's connect changes a subscription login's consent (`deckent models connect … --delegate …` or the /provider consent card) and the
  active policy answers `require-approval` for writing `provider_invocation_profiles`. The consent records the time it was given, so each
  retry of the same command plans a new value: the first card's approval never matches, and every retry opens a new card. *Impact:* under
  such a policy the consent change does not complete. *Workaround:* let the policy allow that write for the person, then connect again.
- **A consent change does not move every bound work kind, and only the CLI and the terminal say so (beta.2.2).** A consent-only reconnect
  moves the coding-template kinds bound to that profile in the same write, but not when the profiles and the kind's registry sit in
  different config layers, or when the registry write would need approval (the consent is then written alone). The kind keeps running on
  the login's current profile. `deckent models connect` and /provider name each such recorded binding with its repair step (`deckent coding
  template --connection <profile-id> --kind <kind> --apply`, one line per choice when several profiles qualify; a binding of another scope gets
  no command, only that scope and `/setup` there), which moves only that binding, keeps the template's persona, skills and limits, and writes
  nothing when repeated. That step writes `admission.registry` directly in the project configuration, so it works
  only where the policy allows that write without approval and the registry is not kept in the global configuration; otherwise the binding
  stays as recorded. `--json`, MCP `connect_model` and the SDK result carry no such note.
- **A bulk connect whose models carry different consents shows one model's consent (beta.2.2).** Precondition: one `deckent models connect`
  covers several models of the same subscription login, and their recorded consents differ. The worker warning and its consent step come
  from the reference model's own profile, while the summary line under them shows the consent of the whole connect. When the reference
  model already allows `ai` but the model a work kind runs on does not, no warning appears; when the reference profile cannot be verified
  and the connect already gives `ai`, the missing-information note does not appear either. *Impact:* display only. The consent step names
  one model and never changes another model's consent, and nothing is written automatically; whether a worker may run is still decided when
  the Run starts, from the kind's assigned model and that model's own consent. *Workaround:* connect the model in question on its own
  (`--model <id>`) to see its consent and its exact step.
- **A config change while a bind's worker activation waits for approval needs a new approval (beta.2.2).** Precondition: binding a work
  kind to a subscription connection (`deckent init registry --connection …`, `deckent coding template --connection … --apply` or the
  /setup ready card) turns that login's models on for workers through `deckent models connect`, and the active policy answers
  `require-approval` for that connect's configuration write. The approval covers exactly that command, key and value, previewed against
  the configuration layer as it was then; if that layer changes before the write, the approval no longer matches, although the notice says
  the same command id reuses it. *Impact:* after such a change the continuation the notice shows (`deckent models connect … --command-id
  bind-worker-…`) opens a new approval and again reports that it waits for approval. If the layer changes while that run is writing, it
  stops with `CONFIG_APPROVAL_STALE`. The work kind stays bound and nothing else is written. *Workaround:* have the new approval allowed,
  then run the same continuation command again; it previews against the current configuration.
- **The chat changes your files itself, and there is no undo yet (beta.2.3, owner 379; amends 245 and 245a).** With a worker registry
  configured the chat still edits project files, runs shell commands and calls connected MCP tools, inside your permission mode and the
  policy; large or parallel work goes to a `propose_work` plan card. *Impact:* in standart, ordinary file edits are written at once and the
  change is shown under the edit's line, up to 40 lines (a resumed conversation shows only the line). There is no command that takes an edit
  back: use your version control. Replacing a whole existing file (`write_file`)
  needs the version of its current content. The model gets that version only from a read that showed the whole file in one result, or from its
  own last whole write; after a delivery, a command or your own edit in between, the write is refused and the model reads the file again.
  A partial read, an outline, a search, and a file with shortened very long lines, hidden characters or (through a subscription CLI) a masked
  secret give no version: such a file, and one too large for one read, can only be changed with `edit_file`. Through a Codex subscription this
  already applies from about 8 KB, because Codex cuts the middle out of longer results. Codex can also read and write in one script of its own; the version then passes from the
  read to the write without the model having looked at the text, which Deckent cannot see. A resumed conversation reads the file again too. After older messages are compacted the file is read again. `edit_file` needs its exact old text to be in the current
  file once and keeps everything else, so it also works on a file that changed elsewhere. If the old text is missing,
  the tool leaves the file untouched and suggests line numbers to reread or a search with `read_file`. The hint contains no file text.
  `read_file` displays CRLF and CR as LF. For multiline edits, use the line endings in the hint or edit one line at a time.
  `edit_file` never converts line endings automatically.
  A worker delivery is written only while the files
  still have the content its plan started from. Two limits remain: the last check and the write are not one step, so a write by another program in that
  very short moment can be lost; and nothing reserves a file, so a chat edit can make a running worker's delivery conflict. This applies to
  the edit tools; a shell command (for example `cat > file`) writes as any program does and is not checked against what the chat read. *To keep the earlier behaviour:* set `terminal.directWork` to `false`
  (`/config`; only a person can change it). The chat then offers no edit, shell or MCP tool and starts no MCP server, a change request
  becomes the plan card, and a turn that ends in an error or without an answer names `/do` with your request. Line mode has no plan card.
  There, a plan that failed or that you declined also ends with a `/do` line; with direct work open the turn asks you to send the request
  here again, or only what is left of it when part of it may already be done.
  A project's setting overrides the installation's, so a company closes direct work for good with policy: deny these tools, or deny writing
  the setting. Without a worker registry the setting changes nothing.
- **Commands in a chat on a Claude or Codex subscription (beta.2.3, owner 379).** Commands run only in a sandbox on this computer: bubblewrap
  or Landlock. Docker isolates workers, not chat commands. *Impact:* without a usable sandbox, or with `terminal.shell.realm` set to `host`,
  every command is refused and the refusal names what is missing. In standart each command asks; in full-auto, commands such as `git status`
  or `touch` run at once, while interpreters and package managers (`node script.mjs`, `npm test`) still ask. Full access is not available in
  a subscription chat: the turn is refused before it starts. *Workaround:* install bubblewrap (`deckent doctor` shows the state) and use
  full-auto.
- **Files the chat asks about before changing them (beta.2.3, owner 379).** Files that run without you noticing or steer another tool ask in standart
  and full-auto: package manifests and lock files, CI definitions, Git and editor hooks, `.vscode`, `.idea`, `.zed`, `.mcp.json`, agent instruction files in any
  folder, and a file that a trusted MCP server's command or arguments name. A subscription chat cannot change them itself and offers a plan
  card. *Impact:* `scripts/`, `tests/` and tool configuration (`*.config.*`, `tsconfig*.json`, `.eslintrc*`, `*.sh`) are everyday code and do
  not ask, although they can run later through your own command. Files that such a script or an MCP server loads in turn are not followed.
  In a subscription chat, your yes to an interpreter or package manager (`npm install`) covers the protected files it writes; a shell line that
  hides such a file's name in a variable leaves that file out and says so.
  The chat does not create a protected folder that is missing (for example `.vscode/`). *Workaround:* review the change shown under the edit
  or your version control's diff before you run such a file; create the missing folder yourself or let the chat run `mkdir`.
- **Codex worker execution errors (beta.2.3).** During a turn, Codex may report a nonfatal error and continue within the notice limit.
  A failed tool call with matching identity and no result, an early execution error or too many notices fails the attempt
  without changing the shared worker seal. CLI error text is redacted and limited to 200 characters.
  A tool or plugin verification refusal persists for the same connection and CLI version. Older records do not distinguish
  the cause. With an observation for that executable, `deckent doctor` and onboarding show the refusal. Run `codex update`.
  The first worker on the new version verifies the tools again. Reinstalling the same version leaves the refusal in force.
  If an effect remains unresolved, the
  launched attempt's outcome is unknown and it keeps its pool slot in that project's ledger; other projects' pools are unaffected. `run
  inspect`, `deckent doctor`, the status line and the conversation say the outcome is unknown and the slot is kept. *Workaround (246a):* the
  person's `deckent run cancel --scope <scope> --id <run>` frees the slot once deckent proves the worker has ended: the worker's realm runs
  in its own PID namespace and its launcher (pid and kernel start time, recorded at spawn) must be gone. The outcome stays unknown and
  nothing is retried. An MCP or AI actor's cancel only cancels; a launcher still running, or a pid now held by another process, keeps the
  slot; a Run dispatched before this version recorded no launcher and keeps its slot.
- **Rolling back to beta.2.1 after beta.2.2 wrote records (version limit).** beta.2.2 writes three record shapes that beta.2.1's strict
  schemas refuse, each under its own version: a native worker's dispatch record version 3 (its launcher pid and start time, 246a), a
  failed worker tool call's `tool.result.reason` in the sealed worker events (worker event version 5), and the `folders` a `write_file`
  created, in the audit edit summary (audit event version 2). Each is written only when that field is present; every other record keeps
  its beta.2.1 version and bytes, and beta.2.2 reads both. The edit effect's `folders` input is stored only as a digest and does not
  matter. Records written by pre-release beta.2.2 builds before these versions (disposable walk installs only) are not readable. Read from the beta.2.1 code (1.0.0-beta.2.1, 90497be09), not from running it:
  `deckent audit list`, `verify` and `show` stop with `AUDIT_INTEGRITY` at the first such audit record (new audit records still append);
  loading a version-3 dispatch record, and the dispatch inventory page that holds one, stop with `DISPATCH_CORRUPT`; a worker's transcript
  and model line read its sealed events as invalid. *Workaround:* none in beta.2.1; rolling back needs the ledger and artifact backup taken
  before the switch, and restoring it drops what beta.2.2 recorded since.
- **Rolling back after a worker's end cause was recorded (version limit).** When the host ends or fails a native worker, its sealed events
  carry a `worker.end` record (worker event version 6: the host's code, with the name of the check when a stream check stopped the worker, the time limit and whether the stop was confirmed). Every other
  event keeps its version and bytes, and older logs still read. A deckent version from before this record reads such a worker's sealed
  events as invalid, so its transcript and model line are unavailable there. Read from the code, not from running an older version.
  *Workaround:* return to the newer version; the log itself is unchanged.
- **Copying with the mouse, card copy (Ctrl+Y or a drag over a card, alpha.59) and `/copy [n]` use your terminal's clipboard sequence
  (OSC 52)** and were proven only on a Linux pseudo-terminal (a click on a collapsed tool-call line, alpha.59, only in an in-process
  terminal test), not on physical Windows Terminal, WSL inside it, xterm, tmux or iTerm2. Some terminals block it (iTerm2 until
  "Applications in terminal may access clipboard" is on; tmux needs `set -g set-clipboard on`, and for `/copy` also
  `allow-passthrough on`). deckent cannot ask the terminal whether it took the text, so `/copy` says "sent", never "copied". One
  request carries at most 64 KiB and `/copy` reaches back at most 99 answers; a larger answer is refused, and off an interactive
  terminal nothing is sent. Drag selection has no autoscroll and no double/triple click. When the window's width changes, a selection that
  starts or ends inside a wrapped paragraph can cover other characters than before; select again.
  *Impact:* after "Copied … characters" or "Sent answer …" the paste may be empty. *Workaround:* hold Shift (Option in iTerm2) and drag to use the
  terminal's own selection, or set `terminal.layout` to `inline`. The full window prints no unbroken plain sign-in link (owner choice):
  there the link is an OSC 8 link split over the card's rows; use Ctrl+Y, or the inline layout, where it is printed once unbroken.
  Ctrl+Y includes the title, body and currently visible option labels; entry values (including masked inputs) stay excluded.
  Dragging over a card selects its body only; mouse selection of options is deferred.

- **arm64 is not shipped.** The locked bubblewrap bundle ships for x86_64; an arm64 build check is not arm64 runtime proof.
  *Workaround:* use x86_64.
- **No npm package yet.** You install from source (see [Get started](../README.md#get-started)).
- **Some install-time messages are English only** (build and sandbox preparation messages appear before translation exists).
- **`deckent init` installs only.** Language is the first step; the profile is answered before permissions and saved through the
  existing configuration owner once installation exists. Model, execution, work and instruction stages are onboarding; init neither asks
  nor applies them. `init --json` is schema v2 with `phase`, without `firstJob`; `init --json --phase onboarding` is read-only.
  The interactive first-open onboarding is a separate integration; the phase document alone does not prove that journey works.
  `--yes --scope <id>` applies only fresh permissions and language, never read-only checks or person-only stages. It does not save the profile.
  The final check settles only over install stages; a completed check with warnings can be done, with warnings visible. A repeat `--yes`
  applies no already-settled work. Doctor derives work guidance from the setup stage evaluators and points onboarding work to `deckent` / `/setup`.
  The setup language is saved as a global personal default; existing project language overrides keep precedence and are not migrated.
  Language preference alone grants no connection authority. A later language change takes effect when you close and reopen the terminal: type `/exit`, then run `deckent` again. The config result names this step.
- **Registered source and new folder.** Bare `deckent` offers a TR/EN session card when a healthy source is explicitly registered;
  acceptance creates separate project policy/ledger and revocable use of current source connections. Tokens are not copied.
  Existing projects are not migrated. One personal global registry selects one source; a lost/broken source is never replaced with a new identity.
  Read-only SQLite views include WAL and obey the configured aggregate file limit; exceeding it or finding a rollback journal requires recovery.
  `terminal attach --lease-revoke <project> --apply` withdraws model use; `--detach <project> --apply` withdraws attachment and use, retaining data.
  Source `--unregister --apply` refuses until every dependent project is detached. Source backup remains available.
  Full target removal revokes inventory; encrypted restore does not reauthorize it. On the target, `--scope <id> --preview` then
  `--restore <project> --expect <digest> --apply` grants new use through current policy. Once the source's registration was reconciled (after a restart or a move) this gives back
  only a model permission: a connection withdrawn with `--revoke` or `--detach` cannot be restored in this version.
  `--relocate --scope <id> --apply` reconciles a move, refusing a copy at another path while the old folder survives. A copy at the same path cannot be told from a move.
  Default layouts stay portable after restore; explicit custom roots retain their exact paths. An interrupted uninstall with no started
  effects can replan only after fresh person confirmation and authentication of the whole empty effect store; missing, corrupt or started records stay held.
  API templates create separate empty scope accounts without resetting existing accounts. Subscription/local connections have no monetary gate.
  Author evidence is limited to Linux/WSL synthetic PTY and a local fake model; real providers, other platforms and assembled-release acceptance remain separate.
- **Docker Engine install from setup is new** (alpha.48 I-D2; an onboarding stage, excluded from `deckent init`, only to a
  person at a real terminal). It installs only from Docker's official apt repository on the Ubuntu and Debian releases Docker
  lists (checked 2026-10-19), with Docker's signing key shipped in deckent. Unknown future codenames are refused with
  guidance to update deckent or check Docker's current support and install manually; they are never mapped to an older release.
  Everything else (native Windows/macOS, Docker
  Desktop on WSL, derivatives such as Linux Mint, conflicting `docker.io`/`containerd`/`runc` packages, an older
  `docker.list`, no network) only prints the next step. *Impact:* a real install has only been rehearsed with a recording
  fake `sudo`, never run by deckent's tests. If Docker changes its key, apt refuses the repository until a deckent update
  ships the new key (fail closed). The key and source files are staged in a private folder under `$TMPDIR` that stays
  after a declined or print-only run. On WSL without systemd the engine may not start after the install; the next check
  then says the service is stopped. The Docker Desktop check on WSL looks for the Windows-side program (an observed
  convention, not a documented contract). The terminal-witness refusal text does not name this install yet. The window
  closes while the install runs (sudo asks on the plain terminal) and reopens afterwards.
  *Workaround:* follow the printed commands, start the service, log out and in again for the `docker` group.

## Isolation

- **Docker tasks get a Node heap ceiling of 75 % of their memory limit.** deckent sets `NODE_OPTIONS=--max-old-space-size` so Node-based
  checks (for example `tsc`) use the memory the container has. A task command that sets `NODE_OPTIONS` itself wins; an image that sets
  `NODE_OPTIONS` in its own environment is overridden. Several Node processes in one container share the limit and can still be stopped
  by it (exit 137).
- **A Docker worker is not a virtual machine.** It shares the host kernel. *Impact:* a kernel-level escape is not
  contained by deckent. A microVM sandbox is planned, not built.
- **A coding worker's own tools sit outside deckent's model ingress.** Claude Code, Codex and Cursor use their own tools
  inside the container. *Impact:* those tool calls are not decided by deckent's per-call approval windows; what contains
  them is the container, the checkout and the delivery gate. *Workaround:* give workers only the checkout and the
  permissions the job needs.
- **Ubuntu 24.04 and later can block the sandbox.** If `kernel.apparmor_restrict_unprivileged_userns` is `1`, bubblewrap cannot
  start; deckent falls back to Landlock visibly and refuses full-access shell calls. *Workaround:* an administrator installs
  bubblewrap root-owned as `/usr/local/bin/bwrap` with an AppArmor profile that allows `userns` for it (see
  [Get started](../README.md#get-started)).
- **On a Landlock-only host a large `.gitignore`d folder can refuse the shell.** Landlock now checks folders named in
  `.gitignore` for credential files like bubblewrap does, so they count toward its 20,000-entry limit (bubblewrap: 50,000).
  *Impact:* a project over the limit gets the shell refused with a visible reason instead of running. *Workaround:* make
  bubblewrap usable, or keep large generated folders out of the project folder.
- **The `prefer-sandbox` host fallback has no enforced filesystem boundary.** In the closed modes, when no sandbox is
  usable the call may run on the host. *Workaround:* set `require-sandbox` when confinement is required.
- **Credential and home-folder hiding is bounded.** The shared registry covers gh, Docker, kube, Codex, Git credentials and
  common cloud CLIs; hiding stops at depth 3 and 20,000 entries. *Impact:* custom locations and unusual file names are not
  masked. *Workaround:* keep such files out of the home folder the sandbox sees, or isolate separately.
- **The runtime service sees only the environment names it is started with (alpha.63.2).** The terminal's autostart passes the
  service base (path, home, locale, user, session bus, Node's CA file), every `DECKENT_` name, the agent and CI markers, the Docker
  client and native CLI home names, the names config fields read, the agent shell's `terminal.shell.environment` names, the names granted
  to this project's main vault and the secret names the installation config references with `$DECK:`; deckent's child processes
  get only the names they need, except the person's own editor, sign-in browser and init first commit. *Impact:* with the environment
  secret store, a `$DECK:` reference, grant or shell environment name added after the service started takes effect only after a restart; a tool that relied on another
  inherited variable no longer sees it. *Workaround:* `deckent runtime restart` after adding a reference; use the encrypted-file store.
- **Only the installation config may name a secret.** A `$DECK:NAME` reference in the project config (`.deckent/config.json`)
  refuses the whole config load with `SECRET_REFERENCE_PROJECT_LAYER`, and the delivery commit author may not be a reference
  in any config (`SECRET_REFERENCE_LEAVES_HOST`). *Impact:* a project file written before alpha.48 that used `$DECK:` stops
  loading until it is changed. *Workaround:* move the reference into the installation config, or write the plain value.
- **A shared config file only accepts installation writes.** This happens when you run a project in your home folder with the
  default installation folder, when `DECKENT_GLOBAL_HOME` (or, if unset, `DECKENT_HOME`) points to the project's `.deckent`
  folder, or when a linked parent folder or bind mount leads both paths to the same file. Deckent reads it once as installation
  config. A project write can fail with `CONFIG_LAYER_INVALID` even after a preview. *Workaround:* for an installation-wide
  change, use `deckent config set <key> <value> --global` with installation write permission. For project-only changes, keep
  the project and installation config folders separate.
  For shared settings, approve packages for one Run at a time. To withdraw an existing reusable allowance or remove
  an inactive entry left by an interrupted grant, run
  `deckent coding template --withdraw-dependencies --kind <kind> --scope <id>` with both the usual withdrawal
  permission and installation write permission. If interrupted, retry with the same command ID (`--command-id <uuid>`).
- **Other names for state folders.** A symbolic link in the installation path, including a link to a relocated home,
  can select the global config folder. Governed global writes, including `/config` and `model_roles` repairs, use that
  resolved path for identity, policy, locking, backup and replacement. A detected link change stops the write.
  A global config approval applies only to the selected path and the reviewed contents. After a path change or an
  upgrade from approvals without a path binding, review the new request before applying the change.
  The SDK's `saveGlobalConfig` also checks the path. It is a direct file operation without the policy or approval flow.
- **A config write can finish after its folder moves.** Deckent keeps writing in the folder it locked. If the path changes
  after replacement, you may see `EFFECT_OUTCOME_UNKNOWN`. *Workaround:* keep the folder and its parents in place during a
  write. Check the original folder and the current path before retrying.
- **A changed global folder stops the action.** Secrets, shared project records, MCP and instruction trust, subscription sign-in
  and the BeUser and image-build steps write only to the global folder that was selected when the action started. If that folder
  is replaced, or another program creates it while your first card is open, the action is refused. *Workaround:* check the
  installation and prepare the action again. A card you cancel can leave a new, empty global folder.
  A few gaps remain. A background step can create a deleted folder again. A read by the Linux sandbox, or a read on macOS,
  has a short gap between the folder check and the read. Project instructions are read without a second folder check. If the
  lock cannot be released after a key grant is saved, the answer can say there is no grant; run the command again to see the
  real state. If the global folder is the project's own `.deckent` folder, setup leaves the secret store unset
  (`not-set`): set `DECKENT_GLOBAL_HOME` to another folder before setup.
  Do not copy or exchange the global folder during these steps, because three checks are missing. A project connection that
  stopped halfway can be finished in a copy of the folder. During first setup, the automatic registration selects the folder
  again after the secret store is set. The lock of a ChatGPT connection can be made in the new folder; the action itself
  still stops.
  A very small gap between the last check and the write remains for the BeUser panel's limits and a project's MCP file.
  On macOS the secret write is tested only as a fixture on Linux, not on a Mac.
- **Linux mounts and shell writes.** The AI file editor and Bubblewrap change transfer recheck the destination before
  applying an edit. They check other mounts of protected folders and of visible filesystems mounted beneath them,
  including `installation/`. A mount hidden under another one does not count as visible. Landlock and Bubblewrap use the
  mount view at setup and can refuse to start. Keep mounts stable during a call. There is no continuous monitoring of
  later mounts or protection against a path being replaced between the last check and the filesystem operation.
  Change transfer needs a private folder outside the project. The global folder can be linked, but links inside its
  change storage are refused. Open Bubblewrap still requires unlinked state paths. Direct host shells have no such isolation.
- **A backup of a one-file config folder archives that file as both layers.** When the project config and the installation config
  are one file (the layouts above), a backup (v2 set) reads the two config paths separately and archives the whole file as both the
  installation layer and the project layer. Restoring it drops from the project layer the sections a project config may not hold
  (for example the `secrets` section, the secret store choice; `$DECK:` references inside other fields are not removed) and rewrites the layout and backup schedule fields, so installation settings that a project may
  hold can still land in the project file of a folder with two config files. Restoring into a folder whose two config paths are one
  file is not a safe workaround either: the installation plan is applied first and the project config is published after it, so the
  second write can cover the first. *Workaround:* none that is safe in general; where the project config and the installation
  config are two separate files, compare the project file with the installation file after such a restore before editing either.
- **A refused model-use grant keeps its pending lease.** Granting model use to an attached project records a pending lease in the
  registration before it writes the target's config. When one of those config writes is then refused (for example because the
  target's config changed meanwhile), the pending lease stays. It grants no model use by itself. Running the same grant again
  continues it only when the same command, preparation and profile checks pass again. `deckent terminal attach --lease-revoke
  <project> --apply` withdraws it. On a v3 registration `deckent terminal attach --preview --scope <scope>` also shows the `--restore`
  command that gives the permission anew.
- **The secret gate does not scan Git history.** Before dispatch it scans everything the worker receives (checkout, `.git`
  metadata, binds, task inputs, prompt context) and refuses on a hit; past commits in the object store are not scanned.
  Exclusions are configured paths or a declared dependency tree only, audited and shown on the Run card. *Workaround:*
  remove committed secrets from history and rotate them; never put credentials into a request, a prompt or `DECKENT.md`.
- **A declared dependency tree is trusted for content patterns.** A read-only bind the task profile declares
  `dependencyTree` (for example `node_modules`) whose real path lies outside the attempt workspace and the work-target
  checkout is third-party content (without a separate work target the project root is the checkout, so a bind inside it
  keeps the normal rules): credential-shaped text in it (test fixtures, type
  definitions, READMEs) passes as an audited exception instead of refusing, and a native binary above
  `execution.secretGate.maxFileBytes` is read in bounded windows and listed by its SHA-256 digest. In a file whose header
  claims a native format, private keys and provider or cloud tokens refuse. Deny-listed
  files (`.npmrc`, `.env`, keys) and configured secret values still refuse there; archives and any other oversized file
  are still unscannable; oversized binaries are read only in 1 MiB windows, and one whose window carry cannot be bounded
  (more than 1 MiB) or that holds an archive anywhere in its body (an appended zip, an embedded gzip member) is unscannable.
  Archive detection follows each container's most lenient common extractor (a zip end record anywhere in the body, judged without its stated
  offsets, gzip with reserved flag bits, a signed tar checksum), but compressed or encoded data without a container header (raw
  deflate, zlib, brotli, LZMA-alone, lz4, a custom encoding) cannot be told apart from machine code: it passes inside the
  binary's digest exception, and a worker can decompress it at a known offset (for example with Node's own zlib). A native binary at or below `maxFileBytes` is read whole and an archive is recognised only at its start, so an archive embedded later in such a binary passes (closing it would refuse common dependency binaries such as esbuild; during beta this moves to scanning every offset with lockfile-pinned digest exceptions). Pattern results are cached per file content under the product's `state/tree-scan-cache`; a changed lockfile
  or release starts over, and the unsigned cache can change only which exceptions are listed, never a decision.
  The tree is scanned on the host and bound live, read-only: a change made on
  the host after the scan reaches the worker unscanned (as for any bind).
  *Impact:* a real token planted in a dependency package as plain text reaches the worker, visible only as an exception.
  *Workaround:* declare only trees installed from a lockfile you trust, and review the exceptions on the Run card.
- **Concurrent dispatches share one secret scan of an identical dependency tree only inside one process.** The runtime service admits
  `execution.secretGate.maxConcurrentScans` scans at a time, and dispatches whose declared dependency bind has the same source, target,
  lockfile bytes and configuration await the scan already in flight. A separate CLI `execute` process scans on its own, a bind without a
  readable lockfile is never shared, and a dispatch that joins a scan in flight relies on files that scan read before the dispatch arrived
  (the same window as any change after a scan). Bounds now apply to the dispatch's own views and to the shared binds separately. A scan
  that runs out of time under load is retried up to `maxTimeRefusals` times per attempt before the attempt is refused.
  *Workaround:* raise `maxConcurrentScans` or `timeoutMs` for large trees; run the service rather than parallel CLI executions.
- **The secret gate's config rule covers config-like files only.** A password written into ordinary source code is not
  detected. *Workaround:* keep secrets in a secret store, never in source.

- **Authority changes need a person at a terminal.** Opening a closed permission mode (see "Opening full-auto or full-access" below), setting or deleting a secret, switching
  the secret store, or (alpha.55.1) changing a protected setting with `deckent config set|unset`, the terminal's `/config`,
  `init registry --apply` or `coding template --apply` is refused
  with `AUTHORITY_WITNESS_REQUIRED` unless the requesting process has its input and output on an interactive terminal and carries no
  AI-agent marker; the MCP actor is always refused, and nothing is decided, audited or written. Switching between modes that are already
  open goes through the runtime service, which refuses a wider switch from a requesting process whose launch environment carries an AI-agent or CI marker. Since beta.2.2 such a
  marked process at a real terminal may still make its own mode stricter (a mode no wider than the current one, from a stored full-access start
  mode only standart, "ask for edits too" not turned off, never a session full-access switch); that switch is audited like any other. *Impact:*
  `echo KEY | deckent secret set NAME`, `deckent config set <protected key>` from a script, a pipe or with `--json`, the SDK called from a
  script and AI tools can no longer make these changes, and there is no approval-request path for them yet. *Workaround:* run
  `deckent secret set NAME --main` (or `--project`; hidden prompt), `deckent secret store`, `deckent config set <key> <value>` or the
  terminal's `/provider`, `/config` and mode switch in your own interactive terminal.
- **A fresh install sets up its own starting authority without a witness; changing it later needs one.** Headless
  `deckent init --yes` (or `init policy --apply`) on a fresh project writes the product-fixed first-run policy and bindings, creates
  the installation and project identities and tries to select the encrypted store without a person at a terminal. The
  switch is decided by the template's own `first-run-secret-switch` rule, written by the same install a moment earlier: before it
  there is no authority to protect, and the content is fixed by the product, not chosen by the caller. Profile and mode authority
  stay pending until the person's first witnessed terminal open. Afterwards `deckent secret store` (the runtime store switch) is an
  authority change and needs the terminal witness like the changes above. A supplied profile (`deckent init apply --profile`, or
  `init resume`) is published without a witness only while every rule it carries stays inside what the template would give the
  installing person; anything wider (edit or shell tools allowed without asking, MCP actor grants beyond the template's own v19 and v20 rules, or grants to everyone) is refused
  with `AUTHORITY_WITNESS_REQUIRED` off an interactive terminal, before any evidence step or write. *Impact:* whoever can run a first
  install on a fresh project gets the template's starting authority (never more), and an agent can still run a template-bounded
  supplied install unattended; a wider profile needs both the terminal and no AI-agent marker of the installation's settled list, as `init policy --upgrade --apply` does.
  *Workaround:* run first installs yourself; apply a wider supplied profile in your own interactive terminal.
- **The runtime socket refuses sandboxed processes, not other processes of your account.** The runtime service refuses a
  peer outside its own PID, mount and user namespaces, the full-access bubblewrap view hides the runtime socket directories,
  and the Landlock realm cannot open a unix socket at all. A process your account runs outside a sandbox (a host-realm call
  approved in a full-access turn, an MCP server run on the host, another agent) still reaches the socket and acts as you for
  everything except the authority changes above. *Workaround:* run untrusted servers and agents in a sandbox or under a
  separate account.
- **An AI agent running on your own operating-system account is not contained by deckent's approvals.** Approval and
  audit records are sealed with a key stored in your account, the interactive-terminal check proves a terminal rather than
  a person, and your account can write the policy file. Where your account can use Docker or sudo, such an agent can in
  practice do anything. *Impact:* approvals and policy hold against deckent's own sandboxed workers, not against other
  agents you run as yourself. Audit checkpoints (`deckent audit verify`) show a changed policy or producer set and a cut
  or wiped audit trail; undoing both local histories together on your own account is only caught by a checkpoint export
  kept on a separate device. A separate approval channel, a fixed audit floor and the design for remote decisions are worked on during the beta process; hardware-key signed policy and approvals follow after beta. *Workaround:* run other AI agents under a
  separate account without Docker or sudo, and keep deckent's workers in their sandbox.
- **Opening full-auto or full-access is a person's act at their own terminal.** `deckent init policy --scope <id> --modes <list>|none`
  opens or closes the modes for the installation owner; the terminal also offers to open a closed mode (the `/mode` window,
  `/mode start full-access`; Shift+Tab and Alt+M pass over a closed mode) and so does `deckent --full-access`. Each needs an interactive
  terminal whose process carries no AI-agent or CI marker (the installation's `cli.agentEnvironment` list and the CI marker). In a
  marked terminal the opening is refused with `AUTHORITY_WITNESS_REQUIRED` before its question. In a terminal that is already open, the
  terminal stays open and the previous mode and policy revision stay in effect. `deckent --full-access` is refused at startup (it no
  longer says `TERMINAL_TTY_REQUIRED` there) and no terminal session starts. Open the mode from an unmarked terminal. AI tools, pipes and
  CI cannot. After an apply the policy has a new `a-…`
  revision, so `deckent doctor` no longer names it `first-run-template-v13` and a later `init policy --upgrade` takes the add-only path.
  The terminal witness is the controlling terminal and the marker check reads the process's environment: a same-UID process can
  manufacture a pseudo-terminal or drop its marker variables (the SEC-1 limit; an Enterprise composition can pass a stronger witness); an AI
  agent's shell is refused by the agent marker and the CLI card gate, not by the witness alone, when its environment gives a name of the
  effective marker list (`cli.agentEnvironment`) a value that counts: an empty value does not, nor `0` or `false` after trimming and
  lower-casing, while a value of only spaces does. This command's person check and its card read the same list: the installation's list (the
  built-in list when the installation sets none; an empty installation list counts as set), to which a project file can add names but from
  which it cannot remove them. The installation setting itself can still be shortened, and a process of your account can unset its own marker
  variable or imitate a terminal (the SEC-1 limit), so the marker is never a security boundary. Closing a mode keeps the stored full-auto
  entry in the person's bindings but not in effect: every call re-checks the grant.
- **Removing your own standing permission.** In this source tree, `deckent policy grants --mine` and the
  `deckent policy revoke <id>` prompt show the whole rule, including all its targets and scopes. Removing it affects
  every scope shown, even when you selected one with `--scope`. A rule that cannot be shown safely in full is kept.
  A change to the rule or revision stops removal. Review the current list before deciding again. `--yes` skips the
  question but keeps these checks and the terminal requirement. A marked terminal can still remove your own
  allow rule when the preview fits. For an oversized rule, a policy administrator can review their own rule
  page by page with `deckent policy revoke <id> --scope <scope> --review` at an unmarked terminal.
  The final page requires the displayed fingerprint. Rules containing secrets or unsafe characters stay hidden.
- **Person-only decisions.** Thirteen of the fifteen gaps documented for beta.2.1 remain in this source tree.
  - On Linux, if the process that connected to the runtime socket exits and its process id is reused by another process of the same
    account before the service's first `/proc` read, while the socket still looks alive, the service judges the new process's namespaces
    and terminal as the caller's person evidence.
  - With service decision capabilities on, an `allow` sent through the runtime socket without a decision capability (a person's from a
    real terminal included) stops with `INSTALLATION_IDENTITY_RELOCATED` when the caller is a member of the approval's scope and the plain
    read of the registered source then fails with exactly that code although an authorised write could repair it, because the service
    reads the approval before the decision's write admission runs (before the approval's own `inspect` authority is checked, so a caller
    without that authority gets the same code).
  - In the same socket case (service decision capabilities on, an `allow` without a decision capability), when the caller's `inspect`
    authority passes, the full read context succeeds, the existing integrity key opens, the
    ledger is at the current version and SQLite applies the journal-mode change, the service's inner `inspect` opens the ledger for
    writing and switches a journal mode that differs from the configured `storage.sqlite.journalMode` before the decision's own `decide`
    pre-check runs, so a decision refused afterwards still leaves the ledger in the configured mode.
  - A decision, a renewal and an audit re-baseline (`deckent audit rebaseline`) first check the person's authority without repairing
    anything, then load their full write context; in the same socket case the service also loads that write context, after its inner
    `inspect` and before the decision's own repair-free check. Before the loaded context's own `decide`, `renew` or re-baseline authority
    check runs (for the socket step, before any check of the decision), this load can create or finish a missing or unfinished
    installation identity and, when the caller is a write member of the scope, repair a registered source or this folder's attachment,
    record a declared scope that is not yet in the ledger for the company, upgrade the installation binding, or create or finish the
    project identity. A decision's first, replay and final authority checks and a renewal's authority check reload the same write
    context, so these writes can also happen there; they remain when the request is refused afterwards (for example when the authority is
    withdrawn in between). The final check of a shared "this session" answer reads its context without a repair, publication, pin, scope
    record, journal-mode change, key creation, or approval, audit or expiry row. The first repair-free check creates no SQLite file next
    to the ledger either: when the ledger is in WAL mode and its `-wal` or `-shm` file is missing, that check reads the ledger file as it
    stands, so changes kept only in a `-wal` file whose `-shm` file is missing are not part of it (the full context reads them), and a
    write by another process to the ledger file during that read can make the first check refuse the request.
  - A decision's last authority and session check and the SQLite transaction that records it are separate steps: an authority withdrawn or
    a session that ends after that check but before the transaction does not stop the decision, because the transaction re-checks only the
    approval row and the command receipt.
  - Repeating a decision with the matching command fingerprint of the same decision and a valid receipt returns the recorded result after
    checking the decider's live session, identity and current authority, without running again the four-eyes rule, the assurance minimum,
    the "this session" guard or the size check of a fresh decision.
  - The size limit of a decision's or renewal's answer (`service.responseMaxBytes` or the client's own) is checked again on the real
    result after it is recorded, so an answer refused for its size can still leave the decision, renewal, expiry or audit record written.
  - In the first-run onboarding of an interactive `deckent` terminal, the worker-image consent is written after checking that its preview
    is unchanged and that the process still has its controlling terminal, without reclassifying the process against the current
    effective AI-agent marker list (`cli.agentEnvironment`). When that list is changed after the terminal started so that a variable of the running process now
    counts as a marker, a consent confirmed afterwards in the same onboarding, with an unchanged preview, the same person and the ordinary
    configuration authority, is still recorded.
  - The check that the full context of a decision, renewal or audit re-baseline names the same ledger as its first repair-free check
    reads the file identity (`dev:ino`) at the ledger path on each side at that comparison, one after the other, not the file the first
    check read. When the ledger file is replaced at the same path after the first check has read it and before both of those reads (for
    example a process of your account renaming another file onto it), the replacement stays in place until the action opens the ledger,
    and the other compared fields (company, key, ledger and policy paths, actor and scopes) are equal, the comparison passes and the
    action's own checks run on the replacement; the first check's result then belongs to a file the action no longer uses. A replacement
    between the two reads stops the action with `RUN_CONTROL_BINDING_CHANGED`. The later policy reads of a decision or renewal compare
    the ledger they read against the identity read at that comparison, so they detect a replacement made after it, not one made before.
  - An audit re-baseline checks the person evidence (the process carries no AI-agent marker of the current list and keeps its
    controlling terminal) only before its first confirmation is shown, on its first repair-free check and again on its write context,
    and not after any answer. When that list changes so that a variable of the process now counts as a marker, or the process loses its
    controlling terminal, while a confirmation is open, a confirmation given afterwards still records the re-baseline as long as the
    current policy still grants it and the audit status, the audit head's sequence and full digest, and the full policy and producers
    digests are the same as when that confirmation was shown (the CLI card shows those digests shortened to 12 characters).
  - A "this session" answer that repeats one already sent, with the same command id and content, can find its card closed because the
    card closed while the runtime service was still checking the request (the location and person checks beta.2.1 adds run before the
    answer looks at its card). It then gets the verified past decision with "session permission could not be confirmed": the approval is
    confirmed, but the answer does not show whether the permission for this session is still in effect. While the card is open, only the
    card's own person from the same process id can send such a repeat; after it has closed, another authorised process of the same person
    can, with the same command id and content. Answering a card again in the Workline sends a new command id, so it is not such a repeat.
    The same answer occurred before beta.2.1 when the card closed before the service looked it up; the checks beta.2.1 adds first make
    that window longer. How often it happens has not been measured.
  - The process whose "this session" answer decides first gets its result without a last check of its authority after the permission
    is recorded: when its person evidence or its `decide` authority changes while the permission for this session is being recorded, it
    still receives its result, while a repeat of the same answer sent at that moment is refused by its own last check.
  - `--full-access` on an open company grant writes nothing and checks the terminal process's launch environment (read from
    `/proc/<pid>/environ`, so removing a marker after launch does not pass) for an AI-agent or CI marker of the current list, and its
    controlling terminal; when that launch record cannot be read, the start is refused with `AUTHORITY_WITNESS_REQUIRED`. A process of
    your account that changes its own deckent client or imitates a terminal can still pass this check, as with every marker check. A
    terminal that opens in full access from the person's stored full-access start mode (without `--full-access`) does so on the company
    grant alone, without this check at start. Every full-access turn and call still checks the company grant and is audited.

- **Native Node dependency inputs.** Install the npm v3 packages at the selected Git work target and commit
  `package-lock.json`. Run `deckent coding template --produce-dependencies` to write `deckent-package-files.json`.
  Deckent works offline. It matches npm archive bytes to the committed lockfile and checks installed files against
  each archive's inventory. It uses `~/.npm/_cacache` by default. Use `--npm-cache <directory>` to supply another
  `_cacache` directory. To use that directory for later inspection and admission, an authorised operator sets
  `installation.npmPackageCache` to its absolute path. If an archive is missing or mismatched, run your package
  installation again and retry. The list excludes npm bookkeeping and test caches. It includes proved executable
  links and copies each proved hard name independently when sealing. Review the full list and every match row in
  the command output, then commit the generated list. The same Deckent verifier checks production and admission,
  so a shared implementation error can pass both checks. The person's approval records the reviewed choice.

  Declare the layout with `deckent coding template --connection <profile-id> --kind <kind> --node-dependencies`.
  Run `deckent coding template --inspect-dependencies` to review the exact list and both SHA-256 digests. The Run card
  shows every pattern match as a path, rule and content digest. A path and rule name do not show whether the content
  is safe. If you approve a real secret that Deckent does not know, the worker can read it and send it to the model
  provider. You may decline. A registered secret, unsafe path, unreadable file, archive or incomplete scan prevents
  approval. Changed bytes or matching rules require new approval. An authorized operator can raise
  `execution.secretGate.maxFileBytes` in the effective execution configuration. This affects all scans that use
  that configuration. Total bytes, file count and timeout limits still apply.

  The sealed package store has a shared 2 GiB bound per installation. It counts retained copies, private stages
  and abandoned partial copies. If the next copy does not fit, Deckent shows the bound, accounted bytes in use
  and bytes needed. An authorised person can raise `installation.sealedPackageStoreMaxBytes` using
  `deckent config set --global`. A verified copy can be reused at the bound. Deckent keeps retained copies.

  Each shell check has its own approval. The worker gets the read-only `node_modules` mount and a bounded private
  `/tmp` for temporary files and caches. Add `--run <id>` to the inspection command to see the recorded checkout mount
  and digests. Run checks from the checkout. For Vitest with a filesystem module cache, use
  `--configLoader runner --no-cache --fsModuleCachePath /tmp/vitest-fs`. Record an unavailable required check as
  `not-run` with its reason. A lost copy or changed lockfile requires a new admission.

- **Reusable package approval.** From the project, run
  `deckent coding template --allow-dependencies --kind <kind> --scope <id>`. A terminal-verified person with
  configuration and work-target authority reviews the complete list and every pattern match. The allowance
  applies only to that exact version in the same installation, company, scope, project, Git target and profile.
  Runs without an allowance still use the per-Run package card. Each Run and Attempt has its own authority checks.
  An unregistered secret approved by mistake can be read by later authorised workers and sent to a model provider.

  A per-Run approval holds up to 16,384 UTF-16 units of package review. If the complete review exceeds that
  limit, an authorised person may grant the reusable allowance above. Without it, the Run cannot start with
  that list. If only the combined plan and review exceed the chat card's 65,536-unit limit, chat stops before
  opening an approval. Start a new request under your own authority with
  `deckent do --scope <scope> --request "<request>"` or `/do <request>`. If approval is requested, read the
  package risk warning and every match row in `/approvals` or with `deckent approval inspect`.

  The still-authorised approver or a scope administrator can withdraw the allowance. Withdrawal stops the next
  admission or package opening that relies on it. Running processes and historical evidence are kept.
  `deckent coding template --inspect-dependencies --scope <id> --run <id>` shows the recorded decision and,
  when the version was retired, the reason and time. The final checks are ordered with the managed policy writer
  and the selected, enumerable installation-managed secret store. Project vault changes, out-of-band writes to
  external backends, manual file edits and process environment changes are outside that ordering guarantee.

  A verified change in the authoritative Git source permanently ends the grant generation once the retirement
  event is written. An incompatible pinned revision is refused on its own. If deckent is interrupted after
  verifying a change and before writing retirement, and the approved version returns before the retry,
  the allowance can still be used for that exact version under current policy and secret checks. A source that
  stays changed is refused on retry. Once retirement is recorded, returning to the old version requires a new approval.
- **A worker sees the project's instruction snapshot only after a person trusts it.** A Run snapshots one project instruction file
  (`.deckent/worker-instructions.md` by default, or `AGENTS.md`, or none; `execution.workerInstructions.source`) at the Git work target
  root. With a configured work target the file is read from the commit the target's base ref names (alpha.54), not from the folder:
  an uncommitted or modified copy is never used, a file that exists only in the folder reads as absent, and a link, a submodule or a
  non-tree parent is left out as unsafe. Trust binds the folder, the ref and the file's content: the same bytes on another ref or in
  the folder itself need their own trust, and taking trust back on one ref leaves another ref's trust in place. The commit is shown
  (`ref@commit` in `status`, on the card and in the worker prompt) and recorded but not compared, so a branch that moves on with the
  same bytes stays trusted. Trust given on alpha.53 (folder and content) still counts at any ref of that folder with those bytes:
  alpha.54 seals the list of those older records the first time it opens the trust folder. A folder-and-content trust given later
  (for the folder's own file without a configured target, or in the terminal) never opens a ref. Taking trust back at a ref ends that
  ref's trust and its alpha.53 trust, and keeps the folder's own trust. Without a configured target the folder's file is read and trusted by folder and content as before. *Impact:* commit the file before you trust it; a change you have not committed does not
  reach workers. Back on alpha.53, trust given at a ref on alpha.54 is not seen and is asked again. Until `deckent coding instructions trust` is confirmed at the person's own terminal for that exact content, workers get the task
  text only and `run create`, MCP and `--json` carry the warning `WORKER_INSTRUCTIONS_WITHHELD`; `/do` and queue admissions show no such
  warning. Any change to the file makes it untrusted again. A non-Git target has no snapshot (explicit no-op).
- **Hiding instruction files from a worker is not confidentiality.** Codex discovery is `disabled` by strict-config keys that are
  proven at preflight by hidden probes; the keys were verified on Codex 0.163.0 only, so re-probe after a Codex update (an unknown key
  that is silently ignored fails the probe, not the Run). Cursor has no suppression flag, so its checkout is sparse: `AGENTS.md`,
  `CLAUDE.md`, `.agents`, `.claude`, `.codex`, `.cursor`, `DECKENT.md` and the worker file are absent from the worker's clone, with the
  same retained patch as a full checkout. The objects stay in the clone (`git show HEAD:AGENTS.md` works). The hidden-path list can be
  replaced per project only in a template's `invocation.discovery.hiddenPaths`; there is no CLI for it yet. `.claude`, `.codex`,
  `.cursor` and `.deckent` were already excluded from patches. Queue verification keeps the full tree. A change to one of these
  instruction paths by any worker is refused at delivery (`PATCH_INSTRUCTION_SURFACE_WRITE`) unless the task scope names the file, or
  its directory as `dir/**`; the task itself still reads as accepted, and only the delivery or queue ticket is refused.

## Providers and subscriptions

- **Claude subscription chat (A62, tools since alpha.63):** `/model` uses the isolated Claude CLI connection for streamed replies,
  conversation history and cancellation without an API budget. Since alpha.63 the CLI's own tools stay off and it works only through
  deckent's tools, under deckent's approvals, sandbox, policy and audit. Use your own account with Anthropic's unmodified binary and its own sign-in flow. deckent does not collect, read,
  store or intermediate OAuth/session tokens, share the profile with another principal, resell usage or bill on others' behalf.
  Existing person witnesses and delegated-use checks still apply. See [Anthropic's conditions](https://code.claude.com/docs/en/legal-and-compliance).
  Linux fixture/PTY checks are author evidence; real account access and assembled-release acceptance remain separate.

- **Docker subscription workers (alpha.64, owner 2026-11-08).** Claude has no Docker subscription worker: deckent no longer reads the local
  Claude CLI login or serves its token into a container ([Anthropic's conditions](https://code.claude.com/docs/en/legal-and-compliance)).
  New Claude Docker templates and prepared profiles are refused, and an existing Claude Docker template refuses at Run admission with
  `NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE`. *Workaround:* bind the template to the tokenless worker with
  `deckent coding template --connection <profile>`. A Codex Docker worker no longer receives the login: its CLI sends a placeholder to a loopback
  shim, and the Attempt's host relay attaches the token and account id for the two Codex routes only, for the admitted model, with no CONNECT
  tunnel. Other processes in the same container (the worker's tools, anything a prompt injection runs) can still reach that shim for the
  Attempt's lifetime and spend the subscription through the same two routes, never the token: the placeholder is not bound to the CLI process,
  because Codex's `auth.command` has no private channel to its child (only command, args and working directory; stdin closed) and runs once per
  client, twice in one `codex exec`. The host relay bounds that spend: one model call (`POST responses`) in flight per Attempt and at most
  `maxRequests` relayed requests per Attempt (registry data); more are refused with `NATIVE_RELAY_LIMIT`. A model call the client drops before its answer ends counts against `maxAbandoned` (4); after that, the Attempt's model calls are refused the same way. A process that keeps the one model call busy
  can stall the CLI, which then fails its Attempt visibly. The relay serves only Runs admitted by the person whose login it is (the account the runtime runs as) or by that person's AI under the default
  delegated use (`ai`, as `models connect` prints it); another person's Run, or a class without consent (a system workload), is refused at
  admission and again before dispatch with `NATIVE_SUBSCRIPTION_OTHER_PERSON` and can use an API-key connection instead. Subscription logins are not shared across people; widening this is an owner decision. Proven with codex-cli 0.167.0
  and a fake origin; a real-account walk is still open.
- **ChatGPT has two sign-ins.** The Codex CLI sign-in (alpha.63) runs tool chat, workers and Brain like Claude; the browser sign-in
  (SIWC) stays beta with its note and its worker still needs Docker.
- **First installation and new folders (A62):** a fresh installation completed with the person's witness becomes the source when no global
  source is registered. Existing installations are not registered automatically. From the installed folder, run
  `deckent terminal attach --register --scope <id> --apply`, confirm the source, then open `deckent` in the new folder. An existing source is kept.
  After `--unregister`, another installation of the same person can register in its place: a new installation does so by itself when the
  removed record lists no project, otherwise run `--register`, whose card names the folders concerned. The new record drops the old project list, so projects detached from the old source
  can then no longer be restored, backed up or uninstalled by deckent (`PROJECT_ATTACHMENT_CHANGED`); back up or uninstall them first.
  A project uninstalled with deckent before that can be attached to the new source.
- **Provider sign-in menu:** **Sign in with Claude** and **Sign in with ChatGPT (Codex CLI)** use the
  person's CLI flow; once connected, Claude's model rows name the connection (Claude subscription). Nothing is verified at connect:
  until its first use, a scope and model's row says readiness is verified on first use. The separate browser SIWC route is not the Codex CLI connection. First subscription consent defaults
  to you and AI actors; connected MCP clients use that same AI identity. You may restrict use to yourself; background/system
  use needs separate consent. **Connect with an API key** keeps masked entry, custody, grants and priced-call budgets.
  Real-account login and Windows Terminal acceptance still need the assembled-release walk.
- **Codex CLI installed with npm (beta.2.1):** on Linux x64, the verified global `@openai/codex` layout uses
  `<prefix>/bin/codex`, the package launcher `bin/codex.js`, and the platform package's
  `vendor/x86_64-unknown-linux-musl/bin/codex`. Connect keeps the selected path and checks the native executable again
  before use. Only that executable from the package is available in the isolated CLI process. If your layout differs,
  you can select a verified Linux x64 ELF executable directly, including the native file inside the package, with `deckent models connect --connection codex-cli-subscription --executable <path>`.
  Automatic selection refuses a group-writable npm installation. Choose a program file you have verified with `--executable`.
- **Codex CLI subscription (alpha.60):** the Brain can also plan with your own Codex CLI (ChatGPT plan) through the isolated
  `codex-cli-subscription` connection, one `codex exec` turn at a time. Sign in with `deckent models login --connection
  codex-cli-subscription` (it runs `codex login` into its own deckent-owned directory, `headless/logins/codex`; `--config-dir` and
  `--executable` name another login directory or binary; there is no `--sso`). Then `deckent models connect --connection
  codex-cli-subscription --executable <path> --config-dir <dir> --delegate system` connects it: without `--executable` the first `codex`
  on the PATH is used, without `--config-dir` the Brain's own login, and `--delegate none|ai|system|ai,system` states who besides you may
  use the login (absent keeps your earlier choice). Connecting does not need a worker image: without an admitted one it writes the invocation profile and the chat activation for
  tool-less one-shot model calls (for example BeUser). That one-shot activation alone does not prove a worker ready. For a
  connected native worker, find the profile in `deckent coding`, then bind with `deckent coding template --connection <profile-id>`
  or `deckent init registry --scope <id> --provider <cli-id> --connection <profile-id> --kind coding --pool <pool-id>
  --execution-slots <n> --in-flight-slots <n> --preview`; readiness/F08 checks still apply. Image/reconnect
  guidance applies only to eligible Docker activation, not Claude Docker (refused). The same bubblewrap sandbox, consent and one-spawn-per-login rules as the Claude connection apply (below), against your ChatGPT
  plan's quota; deckent does not observe the refresh lock of a Codex session you run yourself. *Impact:*
  deckent stops the Codex process when its output line shows more than the answer, but it acts on events the CLI reports, so this is
  not a block before the effect: the read-only sandbox and deckent's realm bound what could already have run. The model name is the one
  deckent passed, not one Codex reported, and the step has not been measured against a real Codex turn. Do not read a successful sign-in as proof that a Codex worker is available.
- **Claude subscription:** a Claude Code worker runs with your own Claude login. Since alpha.55 the Brain (the planner behind `/do`)
  can also plan with your own Claude subscription through the isolated `claude-cli-subscription` connection. It signs in to its own
  deckent-owned login directory (`headless/logins/claude`, never backed up) with `deckent models login --connection
  claude-cli-subscription`, not your `~/.claude`; `--config-dir` names another directory. The terminal's `/provider` does the same
  (alpha.60): it shows the login directory first, hands the terminal to the CLI's own sign-in (Ctrl+C stops it; the registry time
  bound ends it), connects (or, from beta.2.2, its own menu action "Connect the existing sign-in (no new sign-in)" connects the sign-in already in
  deckent's directory, as `deckent models connect --connection claude-cli-subscription` does, the shell line it shows; a directory you name still signs in, `--config-dir` is the CLI route), then asks who besides you may use the login (first connect defaults to you + AI; connected MCP
  clients share that AI actor; you may narrow to person-only, and system needs its own consent). It runs only where
  deckent's bubblewrap sandbox works (Linux and WSL), see [core layers](#core-layers); without it `/provider` shows the Claude
  sign-in row disabled with that reason and lists the providers usable instead. Alpha.62 added text chat; since alpha.63
  subscription chat uses deckent tools under policy and approval. The CLI's built-in tools stay disabled; the deckent MCP bridge is available after verification. *Workaround where the sandbox is missing:* use an Anthropic API key.
- **A subscription sign-in folder outside deckent’s state can serve isolated one-shot model calls.** `deckent models connect --config-dir`
  accepts the folder after its usual preflight. Governed chat with tools and workers require a sign-in folder inside deckent’s state.
  From the owning person’s terminal, run `deckent models login --connection <connection>` without `--config-dir`, then reconnect the same
  model with `deckent models connect` without `--config-dir`.
- **Terminal chat needs a model connection and, for a paid API, a budget.** Claude and ChatGPT (Codex CLI) subscriptions support deckent tool chat;
  a paid API turn without a scope budget is refused. *Workaround:* sign in with Claude or ChatGPT in `/provider`, or
  connect an API key there, set a budget and choose `/model`.
- **Codex subscription workers have not produced a change on the tool path in the runs on record; a Claude worker delivery is documented on a recording installation.** The CLI of a
  subscription worker runs read-only on purpose and changes files only through deckent's tools. Codex: three write attempts on a
  beta.1.2 recording installation (2026-11-12) produced no file: the first made read calls and then ended in an error, the other two
  were recorded as refused with no worker event visible; a later parallel attempt there was refused as well. In one run on a
  real-account beta.2 installation (2026-11-16) the worker called no write tool and reported a read-only workspace. Claude: on the beta.1.2 recording installation a worker's file was accepted on exit code and delivered (the third
  recording in the README); that run's tool calls were not verified from a transcript, and no Claude worker run on beta.2 is on record. Source reading, not seen in a run: on the
  Codex path a worker run ends at its ninth tool call in beta.2 (the Claude path is unverified). In beta.2.1,
  worker instruction v6 tells the worker to use deckent’s tools in its work area and to report the actual result of a refused
  or waiting call. The bridge reserves 128 one-MiB call frames. These limits describe the configured budget. The examined
  work tree lacked `node_modules`, so the check commands that need it could not run there; `npm` and `node` commands of a worker ask for a card that only a person at an interactive terminal can answer, inside the
  worker's own time. A Run parked before its worker started keeps the sign-in's single slot until it is cancelled (`deckent run cancel`);
  chat and planning on that sign-in stop meanwhile.
- **Native worker read limit.** In beta.2, a `service.responseMaxBytes` above 1 MiB prevents native CLI workers from
  starting. In beta.2, set the limit to 1 MiB and restart the service. This limits service responses to 1 MiB. beta.2.1 caps native worker read-tool results at 1 MiB while using the configured service limit
  for transport. See the [first-worker check](ai-install.md#prepare-and-install) for readiness.
- **Work proposed by the AI is admitted but not started (beta.2; fixed in beta.2.1).** When the chat AI or an AI client over MCP
  proposes work and you approve the card, the Run is admitted and listed, but the service does not advance it (the chat case was shown by a throwaway source probe that is not in the
  repository; the MCP case is a source reading; neither was tried on an installed release). Start the work with `/do` in the terminal or `deckent do --request` instead.
- **Subscription workers without Docker (alpha.63, R8b; author evidence, real-account and BeUser acceptance open).** A Claude or Codex CLI
  worker bound to your connection runs in deckent's bubblewrap sandbox, so `execution.docker` may be absent; it needs Linux (or WSL) with
  bubblewrap, otherwise the worker is refused (`HEADLESS_ISOLATION_UNAVAILABLE`). Plain Docker workers and the ChatGPT browser sign-in (SIWC)
  worker still need Docker settings and an image (`EXECUTION_NOT_CONFIGURED`). *Impact:* adding a second provider from setup
  (`work.profile-add`) still needs a worker image; `deckent coding template --connection <profile> --image <id>` ignores the image when
  `execution` has no Docker settings; the installation profile preview refuses a template without an image (`INSTALLATION_PROFILE_ADAPTER`).
  *Workaround:* for a second provider or a Docker worker, set up Docker and its image in `/setup`.
- **/provider and /model show the last tool verification.** A subscription's ready mark is the verification a chat turn last recorded;
  it does not age out on screen and ignores the CLI's own login-file writes. Each turn and each worker still verifies again before it runs.
  *Impact:* "verified" on screen is not a check made now; a later turn can still stop with a typed reason.
- **`deckent doctor` can ask for a Codex update you already made.** Doctor does not start the CLI. If it has no valid check of the installed
  Codex program, for example right after an update, it compares the version saved in the worker template. A new job checks the installed
  version itself. If `codex --version` shows at least the version doctor asks for, you can ignore that line. If the check at job start
  fails, the saved version is used and the job can still be refused for an old CLI.
- **Model text can split around a tool line (alpha.63, R5d; owner 2026-11-06).** The display's secret filter holds the last word of a
  text block, because it may be the start of a secret; keeping that context across tools is a security floor (Astra 3030). Since beta.2.4 a
  word that ends its sentence (`.`, `:`, `!`, `?`, `,`, `;`, `…`) is written before the tool line. Only a last word without such an end, or one
  that may still become a secret, can follow the tool line. The text itself never changes: the filter only decides when it is shown. Alpha.64 starts the sign-in token with `~`, fixing ordinary answer endings
  masked because their last character happened to match the token's first base64url character. The secret filter keeps its context.
- **Brain plans and worker reports in your language are requested, not guaranteed (alpha.63, D4).** Brain template v5 (v6 keeps it) and the worker report
  instruction ask for titles, task text, criterion descriptions and the report summary in your language; JSON keys and ids stay unchanged.
  This has not been measured on real models. *Impact:* a model may still answer in English; deckent does not translate model text.
- **A chat session's language does not reach a setting proposal's sealed summary (beta.2.2).** A terminal started with `--lang` sends its
  session language with every chat turn: the reply language, the chat's notices, the proposal cards and a `propose_work` plan (its Brain
  request and its sealed summary) use it. A `propose_setting` card's approval summary, under Details and in `/approvals`, is written once into
  the approval record in the installation language and stays in it. *Impact:* those lines of a setting card can be in another language than
  the chat. *Workaround:* set the installation language
  (`deckent config set language '"en"' --global`, or `'"tr"'`).
- **The Brain chooses each task's WorkClass (F2-11, 2026-11-08).** Brain template v6 reads each WorkClass's planning description from the
  registry and asks for the narrowest class that fits; nothing checks the size of a task before it runs, and a kind's binding (`coding` →
  `feature`) is only the default. *Impact:* a model may still choose a wider class, and then an agent defined for a narrower class (for
  example `small`) is not bound; the plan card shows the class and any bound agent with its skill revisions before you approve.
- **The below-recommended Brain note follows the first model (alpha.63).** Every active model can plan; when the planning model is below the
  recommended class, the plan card and `deckent do` add a note. When a subscription quota refusal continues on an API model you allowed
  (`continueBilling`), the note is still decided from the first chosen model, not the continuation model.
- **A worker that does not see its Git repository (R9o) was not reproduced.** One owner-walk Attempt reported "not a git repository" with
  `.git` present; a hermetic worker-shell check (`git rev-parse --is-inside-work-tree` in the contained view) passes. *Impact:* the cause is
  not known. *Workaround:* if you see it, keep the Run id and the worker's stderr and report it.
- **Subscription custody depends on the route.** Connected Claude/Codex workers keep login inside the CLI's own realm;
  deckent does not read their tokens. Claude Docker is refused. Codex Docker keeps the real token on its host relay;
  Cursor retains its bounded credential projection. See the route-specific alpha.64 limits above, including same-account
  risk and subscription spend through the allowed relay. No universal token-copy or token-invisibility claim applies.
- **Separate ChatGPT browser sign-in (SIWC) serves chat; its worker is still held.** Alpha.56 opens person sign-in for terminal
  chat and deckent's own features (`/provider` → ChatGPT, or `deckent models connect --connection chatgpt-login`, from your own
  terminal). The session stays only in your own local encrypted store: Linux or WSL, a folder only you can open (0700) on this
  computer's local disk. A shared team host, a store on a network share or `/mnt/c`, or a folder other users can open is refused
  before the browser opens; `deckent doctor` names the folder and the fix (for example `chmod 700 <folder>`), and deckent never
  changes permissions itself. macOS and native Windows are not supported yet. One sign-in per project; OpenAI offers no plan-limit
  query, so deckent shows only its own 30-day usage. Tools connected over MCP cannot use the plan as a raw API.
  The Codex app-server runs inside the isolated worker; the host app-server route was rejected.
  Worker activation stays on HOLD until real-binary N1 proof (`SIWC_APP_SERVER_AUTH_UNAVAILABLE`, reason `activation-hold`);
  missing isolation is a typed refusal, never a host/token-file fallback. While held, no Run is assigned this route and a
  Codex worker keeps its existing connection; a Run frozen on it closes `launch-refused` before any workspace or container.
  OpenAI's documentation marks the Codex app-server command and its WebSocket transport as experimental; deckent's boundary
  proof for the pinned binary and transport is not vendor production support or a compliance approval of this combination,
  and an unsupported combination stops with a typed refusal before any authenticated work. *Workaround:* use an already
  supported connection; do not treat successful sign-in as proof that a Codex worker is available.

- **ChatGPT sign-in over SSH needs callback forwarding.** The CLI and terminal show the login URL, but the callback
  still returns to loopback on the machine running deckent; no device-code flow is provided. *Workaround:* forward that
  callback port from your browser's machine, or sign in locally on the deckent host.

- **No automatic fallback from a subscription to an API model.** deckent never switches to a paid API by itself when a subscription
  window is used up. Exception: a ChatGPT sign-in where you explicitly enabled continuation and chose an API model at connect may
  continue on that model from your budget at a confirmed plan limit; every switch is shown and recorded, and the permission is
  revocable. Temporary errors never switch billing paths. The Claude subscription never switches.
- **Worker quota waits.** A reset beyond the automatic wait limit (`runRuntime.quotaRecovery.maxWaitMs`, 5 hours by default)
  prompts you immediately. If a wait ends without automatic recovery, deckent asks you what to do and never cancels the Run on its own.
  Choosing to wait can extend this Run's wait until the reported reset. It cannot extend a shared channel hold
  or make an over-limit reset eligible for automatic recovery. For answers made before the upgrade, deckent uses the original
  attempt's recorded limit decision when available. It never recalculates a past limit from current settings. Only a person can answer. Releasing the last active quota binding
  clears the question and leaves any separate operator hold in place. If an older release left a question with no binding,
  use `deckent run resume` on that Run. A Run parked before alpha.55 keeps the deadline it
  sealed then (the old default was 7 days). *Workaround:* answer with `deckent run resume --quota wait` or
  `deckent run resume --quota next-candidate`, or connect an API model yourself and choose it.
- **A remote model without a verified published price is locked.** Zhipu GLM China stays locked because its prices are in
  CNY. DeepSeek settles at the published peak price, labelled an upper bound. *Workaround:* use a priced model or a local
  one.
- **A model server on another machine needs a registered price.** Plain `http` is accepted only on this machine
  (`127.0.0.1` or `[::1]`). A remote HTTPS OpenAI-compatible server connects when a published price row or a registered
  catalog row with `connect.tariff` covers that model; without usable terms it is refused (`MODEL_CONNECT_PRICE_REQUIRED` or
  `MODEL_CONNECT_TARIFF_UNVERIFIED`), never priced by guess. *Workaround:* register a catalog row with its price, or run the
  model server on this machine.
- **Codex model evidence depends on how the worker runs.** For a new connected subscription worker, deckent compares the
  provider-reported model in received WebSocket responses with the pinned name. Matching starts and completions give
  `verified`. A different name or a Codex reroute notice gives `substituted`. This relies on the installed CLI's diagnostics
  and does not prove the provider's internal routing. A format change, HTTPS streaming (SSE), a diagnostic limit or a token
  count mismatch can leave the evidence incomplete. Without a different name or reroute notice, the model stays `unverified`.
  The task can pass its criteria, but delivery requires confirmation. The reader discards the trace, including prompts and response bodies.
  Older profiles retain their evidence capability.
  An older deckent cannot read the records of jobs that started with the new capability. Claude Code reports per-model usage.
  **In Docker**, Codex writes the model it resolved into its own session log inside the container. deckent reads the
  first turn's model from that log (bounded, no links followed; only the model and the Codex version leave the container) and records
  `client-reported` (Turkish: "istemci beyanı"). The admitted model, by its exact id or a catalog name of it, is accepted by its criteria
  with that label; another name reads `client-reported-mismatch` and the attempt is held for a person; no name stays `unverified` and is
  accepted by its criteria as before. The worker can rewrite that log, so this is never `verified` and never a substitution failure.
  The Codex names were measured from Codex 0.163.0. Cursor reports only the
  model's display-style name at session start: a name the catalog records for the chosen model reads `start-name-matched` and is
  accepted by its criteria; a name the catalog records for another model reads `substituted` and fails; no name or an unknown
  name reads `unverified` and the attempt is held for a human, never accepted silently. A Cursor catalog entry with
  `selection: provider` (`auto`) leaves the model choice to Cursor and reads `provider-chosen`; it never claims a model match.
  *Impact:* a client-reported or matched name is weaker evidence than Claude's per-model usage, and a Docker Codex worker that rewrites its
  own log can hide another model.
- **Cursor renames can hold every Cursor attempt on that model.** The packaged names were measured from Cursor
  2026.10.19-6bbf2c4, and the worker image records the installed Cursor version but does not pin it. If an update renames a
  model, each Cursor attempt on it is held as `unverified` until the catalog names are measured again. *Workaround:* re-measure
  with `cursor-agent -p --output-format stream-json` and register an updated catalog.
- **Codex and Cursor workers report less about their run.** A Codex attempt shows its turns and measured tokens (fresh input, cache
  reads, cache writes, output and reasoning), but no cost because it runs on a subscription. A Cursor attempt
  shows derived turns (the number of assistant messages, not a provider count), tokens, duration and tool calls, but no cost
  because it runs on a subscription. *Impact:* their effort and cost are not comparable with Claude Code's. *Workaround:* judge
  them by the delivered result.
- **Cursor's packaged catalog is a measured seed you register yourself.** `deckent models catalog register --seed
  cursor-cli-subscription`, then activate it, admits `composer-2.5`, `claude-opus-5-thinking-high`,
  `claude-sonnet-5-thinking-high` and `-xhigh`, `gpt-5.6-sol-high` and `-xhigh`, and `auto`. A worker is admitted only on an
  active `native-cli` catalog channel. *Workaround for other models:* write a catalog and register it with
  `deckent models catalog register --file`.
- **deckent cannot see provider-side settings.** For OpenRouter it cannot see the "Prevent overrides" plugin setting or your
  OpenRouter credit limit. *Workaround:* check both yourself before the first paid call.
- **Running a stopped connect again does not finish what it left (beta.2.1).** A connect that changes the catalog moves this scope's other
  active models to the new catalog revision. If it stops part-way, a model can stay on at the older revision. Running the same connect
  again completes only its own steps (for example its model's missing profile or activation); it does not move that other model. When the
  connect completes, its result names each model of the connected channel left behind that was read successfully under your own inspect
  permission, with what the `deckent models activate …` command needs: the CLI and the terminal's provider window show the command,
  `--json` and MCP give its values. Each row is re-read with your own permission just before it is added to the result (rows are not
  checked at one common instant): a model is named only if that direct read still shows it on at the same activation revision and its
  current binding still has the shown catalog revision and digest; a refusal, a failed read or any difference leaves it out. It cannot say why the earlier connect stopped. When the earlier connect stopped before its own audit record, that
  record stays missing. Models of other channels are not named there; `/model` shows the ones you may see. Over MCP the longer result can
  pass the configured response size: the connect has still completed, but the caller gets `MCP_RESPONSE_LIMIT` instead of the result.
  *Workaround:* run the named `deckent models activate` command. After `MCP_RESPONSE_LIMIT`, read the model's activation
  (`inspect_model_activation`) and its current binding (`inspect_model_binding`: the current catalog revision and binding digest the
  command needs), or use `/model`.
- **A flag value that starts with `-` is refused by `deckent models activate` and `models connect`.** Scope, provider and model ids may
  start with `-`, but the command-line parser takes a separate argument value that starts with `-` (such as `--scope -ops` or
  `--model -m`) for a flag and refuses it with `CLI_USAGE`, so a shown activate command for such an id does not run. A value that only
  contains such an id, as in `models connect --reference provider@1/-model@1`, is accepted. *Workaround:* call the SDK's
  `admitModelActivation` as the person at an unmarked terminal. In the `/model` panel, Turn off and then Turn on also works, but only
  while the stored activation's binding digest is still the current one; otherwise Turn off is refused with
  `MODEL_ACTIVATION_BINDING_CONFLICT` (the panel offers Turn on only for a model that is off). MCP `admit_model_activation` is not a
  route: it needs the terminal witness, which MCP cannot give.
- **MCP trust from before alpha.48 is asked again once.** Trust for project and local MCP servers moved out of the project
  folder into the deckent global root, so a repository can no longer ship it. A server trusted before alpha.48 waits for its
  card (`mcp list` reason `trust-moved`); `deckent mcp approve <name>` on a terminal shows it (`--yes` does not skip it), and
  off a terminal it is refused with `MCP_APPROVAL_NEEDS_TERMINAL`. The old `integrations/mcp-trust.json` in the data folder is
  left in place and never read as trust. *Workaround:* answer the card on first use in the terminal, or run `deckent mcp approve
  <name>` in a terminal; then delete the old file if you like.
- **A project MCP file reads only a few environment variables.** `${VAR}` in a project `.deckent/mcp.json` reads only `HOME`,
  `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `TZ` and `TMPDIR`; any other name reads as its written default or empty, and a value
  that carries a credential refuses the server. Known installation secrets are not yet compared (credential patterns only).
  *Workaround:* put a server that needs other variables in your local or user scope (`deckent mcp add`).
- **Project MCP trust needs a global root outside the project.** When `DECKENT_GLOBAL_HOME` (or, without it, `DECKENT_HOME`)
  points inside the project, project and local servers show `trust-store-unavailable` and never start. *Workaround:* point
  `DECKENT_GLOBAL_HOME` outside the project.
- **Trusting an MCP server needs a person at a terminal.** `deckent mcp approve` and `deckent mcp add` to a local or user scope
  show their card only on a real terminal; from a pipe, CI or an AI tool they are refused (`MCP_APPROVAL_NEEDS_TERMINAL`), and
  `--yes` no longer skips the card. *Workaround:* add the server with `--no-approve` from a script; it asks on first use.
- **`deckent mcp import` takes every server of the chosen client.** On a terminal you pick the client; picking single servers is
  not offered yet. Imported servers stay untrusted. *Workaround:* `deckent mcp remove <name>` after the import.
- **MCP servers over OAuth are not supported.** Streamable HTTP servers work without OAuth. *Workaround:* use a local stdio server or an
  HTTP server that does not need OAuth.
- **Provider keys live in a main vault (installation) or a project vault, and a main key is used in a project only after a grant.**
  Non-terminal `deckent secret set` needs `--main` or `--project`; project keys need a `.deck` file (references only); a main key needs
  a grant per project (a card on a solo terminal, or `deckent secret grant NAME --scope S`). A grant serves the whole project:
  `--scope` names the scope the decision is made and recorded in, it does not narrow where the key is used (owner B1-6). *Limits:* rolling back to alpha.50 lifts
  the grant floor (the old binary uses main-vault keys as before and does not see project-vault keys). Native macOS and Windows have
  no terminal witness: no first-use card, and `secret grant` is refused there (a Linux terminal or an admin grants). The first-use key
  card appears only in the streamed terminal on Linux, at the person's own terminal on a solo installation. Agent turns never escape
  this: a full-access agent turn runs only in a real open sandbox (the host realm is refused there) where the vaults are out of reach,
  and an agent's own authority commands ask a person's card in every mode (an interpreter's inline program counts when its text names
  the product; program text built from character codes or encodings is not recognised — the open sandbox and the vault floor remain the
  boundary). The remaining limit is outside agent turns: on the person's
  own account, any same-user process with a terminal (a pty wrapper such as `script` included) passes the same terminal witness as
  `approval decide`. Worktrees of a bare repository each get their own project vault (no main working tree to share). `.deck` is closed to agent tools but does not stop a worker.
- **A customer config key whose name contains secret, token or password and whose value looks like a literal is still refused**, even
  when the value is a secret NAME reference (for example `"secretName": "DB_PASS"`). *Workaround:* rename the key or acknowledge the path.
- **The AI actor's model and tool rules (template v19) are shared by the native agent and every external MCP client.** Since v19
  the first-run policy lets the person's MCP actor (`<host>/mcp`) call models and use the read, scratch, edit and shell tools in the
  installed scope; an existing installation gets them only from the person's own `policy upgrade` card. The same actor serves
  `deckent-mcp`, so an external MCP client can also call `invoke_model`, inside the budget, the subscription quota and the `ai`
  delegation consent. The edit/shell rule is mode-eligible: a native chat turn follows the mode of the person who started it (in
  the default `standart` an ordinary project edit runs without a card and is audited as a mode relaxation; with "ask for edits too"
  it shows the card). A native worker follows the mode of the installation's person who owns its AI actor the same way. An AI
  actor without its owning person gets no mode relaxation at all. The actor may call models and read their metadata, but it
  cannot read another principal's model content or cancel its calls. Shell commands, the write floor and every other hard-floor
  cell still ask or refuse. Turning these rules off also stops the native agent. *Workaround:* since v20 `deckent policy upgrade --template
  current --rollback` removes only the newest delta (the v20 proposal rules below); there is no self-service command for the v19 rules
  today, so a company deny on `model-invocation`/`agent-tool` for `<host>/mcp` is the way, or do not connect an MCP client you do not want to call models.
- **The chat model reads deckent's state itself and asks for a few steps you decide (owner 2026-12-28).** Ask in your own words ("Which jobs are
  waiting?", "Is anything wrong with the installation?") and the model uses its `deckent` tool: jobs, one job, running workers, waiting
  approvals, deliveries, models, spending and the doctor's open problems. `/runs`, `/approvals` and the other commands stay as optional
  shortcuts. An operation is offered only while both the AI actor (`<host>/mcp`) and you hold its inspect rights, checked again at every call
  (the job list, delivery state and running workers are read with your own `attempt/read-output`, then cut to the jobs the AI actor may
  inspect; for each such job it hears metadata only: short name, state, running / finished / awaiting delivery; anything a worker's output
  could reach (its verdict, reasons, open issues, the call it asks about) needs an `attempt/read-output` ALLOW for the AI actor, and an
  explicit rule against it also hides the worker, delivery and card);
  an `agent-tool` deny or `require-approval` rule for `deckent` closes the tool. The tool itself changes nothing. In the interactive terminal it can also ask for six
  steps, which open when the answer ends (at most three per message, each once): use another ready model, connect a provider, cancel, hold or
  resume a job, change the permission mode. You sign in, enter a key or press `y` in the window that already exists; no key, code or window
  content reaches the model, only connected / closed / failed. Only a plain order that names the one ready model ("use Opus 5.6") switches this session without a
  question, and the screen says how to go back; a question, a refusal, a quotation, any other wording, a model paid per use or a large conversation
  asks once. When your words fit several ready models ("use Claude"), your default is taken if it is one of them; otherwise you choose. An address with a path or a protocol you did not type is shown on a card first. A step your message did not ask for says "the model suggests this" with nothing preselected. A connection window starts nothing before your first choice in it; whether this host can run a CLI subscription isolated is also tried out only then, so the reason it cannot appears after that choice, not before. A short text you paste counts as your own words. The connection window itself asks once whether to use the new model now (when it could not ask, a card asks after it); without your yes the model never changes, however the window closed. If you say yes, the terminal starts
  one short turn for everything that message connected, on the new model, and returns to the earlier one if that turn fails or you stop it. If you moved to another
  conversation or chose another model first, no turn starts and your choice stays. That choice holds for this session; if you never chose a default, the terminal then asks once whether new sessions use this model too. An existing default
  never changes that way. Without a default and with two or more connected models a new session asks for one in `/model`. In a project with a worker registry and `terminal.directWork` off the chat offers no MCP tools: a server added there stays without its trust question, and the terminal says so. Line mode, headless use, Desktop and MCP clients open no window
  and say so. An `agent-tool` rule for `deckent.<step>` closes one step. Approving, delivering and other settings stay on your card or command. The first-run rules cover every operation. What it may not see is counted, never named: `installation.check` leaves out
  rows about other scopes, closed jobs, secret names and policy (`deckent doctor` shows you all), and a delivery state it cannot see is
  told as such, not as an empty list. Because the delivery list walks your unfinished jobs, an accepted job that still appears there also
  tells the model that its delivery is open, even when the state itself is closed to it. With a Docker endpoint on another machine the
  chat does not ask it and says that Docker was not tested. A result carries at most 12 KiB and says how much was left out; the
  delivery list looks at your 50 newest unfinished jobs; a count that stopped at a bound reads "at least N". A model that cannot use tools gets none of this. Asking the same thing twice
  inside one turn returns the first answer; ask again in a new message for a fresh one. *Workaround:* `/monitor`, `/runs`, `/usage` and `deckent doctor` show everything you may see yourself.
- **The chat AI proposes work and three settings only on your card (template v20, owner 2026-11-09).** Since v20 the AI actor
  (`<host>/mcp`: the chat agent and every external MCP client) holds two `require-approval` rules with no mode eligibility: create a
  Run, and write `language`, `output_mode` or `terminal.responseStyle` (project or global layer). No mode, full access included,
  lowers them: `propose_setting` opens the same before/after card as `/config`, `propose_work` the same plan card as `/do`, and only
  your yes has an effect; the tools are offered only while these rules hold (a company `agent-tool` deny closes them too). Run
  admission also checks the requester's pool and work target, so v20 adds two `allow` rules for the AI actor (`pool/use`,
  `work-target/use`, installed scope); without the Run card they admit nothing, and the Run card is still the one card you see. Models and
  the Brain model stay in `/model`, every other setting in its own window. An existing installation gets the four rules
  automatically at its first service start on this release, with no card (owner decision), when the service runs as the person who
  owns the policy files and a rule names that person in the configured service scope (or a first-run read rule does): the start writes
  an `authority-change` audit record and an archived revision under the installer's upgrade key, once. A rule whose whole cell one
  allow of the AI actor already covers (the same or a wider action, scope and resource selection, a role binding of the actor included;
  for example the MCP `work` group's run rule) is not added, so ordinary operations keep that allow. Proposals still require
  your card regardless of existing grants or standing admission. Only a witnessed person can allow or deny a proposal card,
  including pending AI Run proposals from alpha.63.3. If policy also requires approval of the `propose_mcp_server` tool call,
  you can answer that card in your own chat turn; allowing it opens the separate MCP proposal card. The record names each such rule and the rule that holds it.
  An allow on part of the cell (one pool, for example) covers nothing, so the rule is added. `/policy` shows the four
  rules as one row, **AI proposals** (on, off, partly on, or covered by an existing grant, which it names): off removes them on your card
  (`deckent policy upgrade --template current --rollback`), on adds back only them (`--apply --only ai-proposals`); after you turn them
  off the start never adds them again. A chat-started plan shows `/do`'s quota-wait window, its Run card carries `/do`'s uncommitted-changes
  line, and its admitted Run opens `/tasks` when the turn ends. A model that cannot use tools still needs `/do`. *Workaround:* start
  work with `/do`.
- **A coverage gap of the AI proposal rules can still lower an existing narrower allow to a card.** The start upgrade skips a v20 rule only
  when one allow covers its whole cell. When an allow of the AI actor covers part of the Run-create or setting cell (one Run id, one
  setting), the `require-approval` rule is added and, because `require-approval` wins over `allow`, that part now asks on the card too.
  *Workaround:* widen the allow to the whole cell before the upgrade, or turn the row off in `/policy`.
- **A Brain plan's source check reads the planning answer as the installation person.** The AI actor holds no `inspect-content`; when it
  proposes work (`propose_work`) the Run proposal's source check, and a refused planning call's typed refusal (the quota wait), read the
  retained planning answer through the person's own model-invocation policy, and only the check's verdict reaches the AI. A company rule
  that denies the person `inspect-content` therefore refuses chat-proposed Brain plans too. *Workaround:* use `/do`, or allow the person
  `model-invocation/inspect-content`.
- **The Run card does not bind the work target yet.** A Run's card is bound to its plan, pool and execution profile, not to the
  configured work target's id (the Run does not record it; Slice 1 of work targets). A target changed in configuration between the card and
  admission is checked again (`work-target/use`) but is not named on the card. *Workaround:* do not change `execution.workTargets` while a
  Run card is open.
- **In beta.2, work proposed in chat produces no card when chat and the planner (Brain) share one single-slot subscription sign-in.**
  By source reading, the running chat turn holds that sign-in's only slot, so the planner's own call inside the turn is
  refused and no card or Run appears. Seen once in a sandbox walk on a build of main (not on installed beta.2): of two
  attempts, one stopped on configuration and one on this capacity refusal; the person saw a general tool error. `/do` is a
  separate call outside a chat turn and is not part of this nesting. A Brain on another sign-in or on an API connection
  avoids the clash by source reading; that path has not been walked. beta.2.1 plans such work inside the chat turn when the
  chat's model supports it: one call, one draft, one card; installed acceptance remains open. *Workaround on beta.2 (not walked):* use `/do`, or set the Brain to a model on another sign-in or API connection.

## Budgets and spend

- **There is no spend ceiling for a whole Run.** Each paid model call is reserved against the scope's USD budget at the
  dearest applicable price, but there is no limit on the total a long-running API worker may spend. *Impact:* a Run on an
  API worker can use up the scope budget. *Workaround:* set a small scope budget and a credit limit at your provider.
- **Subscription and local models are not metered by the USD budget.** A subscription or local model keeps working with no
  budget. *Impact:* their limits are your provider plan's limits, not deckent's.
- **Per-provider spend limits are not built.** There is one shared USD budget per scope. *Workaround:* set limits in each
  provider account.
- **Settled spend is deckent's own calculation,** from the usage the provider reports times a verified price (OpenRouter
  calls settle from the cost OpenRouter reports). It is not the provider's invoice.
- **A call that never reported final usage stays held** until you resolve it with `deckent models reconcile-spending`.

## Delivery and adoption

- **A task whose worker could not confirm its acceptance check waits for you, and only you can accept it, at a terminal (beta.2.3,
  owner decision 266).** When the worker reports a check as `unknown` (it ran but the result could not be confirmed), the task waits
  for your decision (`worker-check-unknown`) instead of failing. Under decision 380 a typed delivery order can also accept the retained patch when system verification is configured. The record says the patch was not shown. Verification must pass before delivery. `/runs` (`k`), `deckent task` and `deckent task accept` show the
  retained patch of the attempt first and ask; the accept is bound to that attempt and to the Run revision you saw. No AI, MCP client,
  SDK call, script, policy cell or approval card can accept it, and a policy that requires a higher verification level than the
  terminal witness refuses it, also when it changes just before the write. The accept is recorded at the terminal witness's level
  and shown as "declared, not verified". The witness is the live terminal connection, checked at the moment of the write; no witness
  is stored, so none can be reused later or expire. The accept reads the retained patch again and writes nothing if it cannot be
  read, if it is not the patch you were shown, or if the project now points at another installation or ledger than the one it was
  shown from. The decision deadline is checked when the ledger is locked for the write, and the audit records that time. With no retained patch the task still waits as `worker-check-unknown` and can only be rejected. Reject, expiry and close fail
  the task as `worker-check-unknown`; nothing is retried by itself. The accepted task reads "accepted by you; the worker could not
  confirm its check" with the model evidence as recorded, never as a plain accept. A failed or not-run check still rejects as before.
  *Impact:* only work tasks with a worker report reach this decision; a task without a worker report (for example an operation task)
  never does. *Workaround:* none needed; to have the work redone, reject it and ask again.
- **The Desktop app cannot give this accept (beta.2.3).** Accepting an unconfirmed worker check needs a person at a terminal; the
  Desktop app gets it only once it can witness a person (planned for Desktop S2). *Workaround:* accept in the terminal (`/runs`)
  or with `deckent task accept`.
- **An `unknown` check caused by your environment still counts against the agent when you reject it (beta.2.3).** If the check
  could not be confirmed because of the machine (a missing tool, no network) rather than the worker's change, your reject is still
  recorded as `human-rejected` in the agent's statistics. *Workaround:* when the environment is the cause, fix it and ask for the
  work again; keep it in mind when you read the agent's statistics.
- **Verifying an audit trail that holds such an accept needs beta.2.3 or newer (version limit).** A person's accept of an
  unconfirmed worker check, and an accept or reject given for a named attempt (`--attempt`), is sealed as audit event version 3
  (the attempt, and for that accept the required and met verification levels); every other record keeps its version. beta.2.2's `deckent audit list`, `verify` and `show` stop with `AUDIT_INTEGRITY` at the first
  such record; they never skip it or report success. The same holds for the audit row of an attached project's move that a person approved. beta.2.3 also steps the ledger to version 81, which beta.2.2 refuses to open.
  *Workaround:* rolling back to beta.2.2 needs the ledger and artifact backup taken before the switch, and restoring it drops what
  beta.2.3 recorded since.

- **A work task needs a valid result report, but a worker CLI without one is not checked.** Since 1.0.0-alpha.47 a work task that
  exits 0 without a valid report fails as `report-missing` or `report-invalid`. Since 1.0.0-alpha.52 this includes Cursor workers, which end with the report JSON as their final answer (`final-text-json`). A CLI whose installed
  version no longer offers its result channel reads `unsupported` and is not gated. Since 1.0.0-alpha.50 a worker
  can mark a report check with `checkId` and `role: acceptance`, and the worker instructions ask it to; an acceptance check whose last
  result is not `passed` refuses the task (`declared-check-not-passed`). Checks not marked as acceptance are not gated:
  exploratory checks remain claims; checks explicitly marked `role: acceptance` are gated even without a `checkId`. *Workaround:* prefer Claude or Codex workers for tasks
  whose completion must be proven.
- **Coding content is not independently verified.** Acceptance checks process outcome, required retained output/patch,
  result-report support and declared acceptance-check results. The `process-exit` evaluator does not independently judge
  semantic content or an arbitrary readback demanded in prose. Since alpha.50 surfaces qualify this as content not
  independently verified; aggregate “1/1 accepted” counts remain unqualified. An independent semantic evaluator is beta work.
- **deckent checks only the environment requirements a task declares** (since 1.0.0-alpha.50). A task profile or template may declare
  `environment.requirements`; deckent checks them before the worker starts and parks the Run as "environment not ready: <id>" when one
  is unmet (no worker, no model call; fix it, then resume, which checks again). An undeclared missing tool is reported as a check that
  could not run (`acceptance-check-not-run`); that is the worker's claim, not proof of an environment defect. Requirements are frozen
  with the Run, so one added to the registry applies to new Runs after `deckent runtime restart`. Core ships coding probe kinds
  (executable, path-readable, node-heap); connector or credential kinds come from Enterprise/ERP packages through
  `deckent/extensions`, and a kind nobody registered refuses the launch. Each probe starts one short container and proves it removed before
  answering (about 0.85 s on the reference host); when removal cannot be proven the Run parks as uncertain (the attempt code
  `EXECUTION_ENVIRONMENT_UNCERTAIN`, shown in monitor and `run inspect` like any environment park), and the next service start removes
  this installation's leftover probe containers. While a probe's removal is unproven, its Run keeps its pool slot and cannot be closed
  or resumed (`RUN_DECISION_NOT_READY`); cancel and the park deadline do not free it. A probe that can never be proven gone holds the
  slot indefinitely; the service journal names it at every start, and after `docker rm --force <name>` the next service start
  releases the slot once (a progression turn of that Run does so only when one runs; ordinary progression skips Runs parked for the
  environment or cancelled). If a probe is proven removed but the ledger write that releases its slot fails, the start journal says so with the error code (not "not proven removed"); the slot stays held until the next start. The slot is held from before the first probe container starts: cancelling a Run while its probe runs frees
  nothing until the probe ends, and if the service dies mid-probe the slot stays held until the next service start proves the probes removed. `deckent coding template` declares defaults (node, the Node heap ceiling; the typescript path only for a template
  with a `/node_modules` dependency mount); an existing task kind keeps its template (re-running the command for it is refused with
  `CODING_TEMPLATE_KIND_CONFLICT`), so adding a requirement to it today means editing `admission.registry` with `deckent config set`.
  doctor does not list Runs parked for the environment yet; `monitor` and `run inspect` do.
- **Silent workers and pending reads.** For newly admitted tasks with a worker activity channel, the monitor warns after
  three minutes without events by default. It cannot see model traffic. The watchdog checks activity on each heartbeat.
  If the installation stop limit (`runRuntime.stallRecovery.stopAfterMs`, one hour by default) reaches or exceeds the
  profile deadline, Deckent reserves up to one warning interval before the deadline. With a 20-minute deadline the stop
  threshold is 17 minutes of silence. The deadline still applies if activity resumes. Very short deadlines without room
  for both thresholds and workers without an activity channel keep the deadline alone. Explicit work class limits must
  fit the deadline. Long commands and approval waits can look silent. Check the transcript and pending approvals.
  Existing recovery rules allow one retry by default only when the effects are safe to repeat. Check unresolved effects
  before restarting a failed task. The stopped attempt's workspace stays held.
- **Native worker tool calls.** The bridge waits up to `runRuntime.readToolTimeoutMs` (default 120000 ms) for
  `read_file`, `list_dir`, `grep` and `glob` without approval. An approval request keeps its approval window.
  The short timer starts after the queue, policy check and preparation confirm that no approval is needed.
  Codex has one timeout per MCP server, including read-only sessions (the approval timeout, normally 600 seconds).
  It starts before the bridge receives the request and may expire during a long queue or approval wait.
  The worker allows five extra seconds for delivery after the short limit. A request that never reaches the bridge
  has the same limit plus delivery time from the stream start. A missing result stops the worker through existing
  inactivity recovery where configured. Without a frozen stall policy the attempt fails normally. In the attempt transcript, `NATIVE_WORKER_READ_CALL_UNANSWERED` includes the stream item ID
  and whether a matching bridge receipt was observed (`received=true` or `received=false`). The bounded worker log
  records admitted calls as `received`, `started` and `settled` with a bridge call ID, plus MCP request and refusal
  counts and redacted CLI errors. A timeout settles the bridge wait only. Check dropped events before inferring that
  a call never arrived. These diagnostics cannot prove delivery or the outcome of a business operation.
- **The target queue is available and awaits beta acceptance.** It was released in 1.0.0-alpha.43. It connects registered Git targets, private
  combined-candidate verification, separate publish/adopt batch cards and a separately confirmed rollback. Runtime protocol
  v31 and the current ledger (v75; the queue arrived with ledger v57–v59 and protocol v29) need a rebuilt binary and a verified pre-switch ledger
  backup. Native terminal/socket/crash and N1 load
  acceptance are still separate gates; there is no measured capacity claim. Queue inspection reports last-known state, and
  position counts this authorized scope only. While the terminal stays open, it follows the part in the background during service work and reconciliation.
  The terminal follows a replacement ticket for the same part. If a conflict starts a new job, it follows the new job and ticket named by the service, up to 32 job changes per chain. It stops if the link cannot be verified or the retry ends without a ticket. It also stops when the service declines a retry or the new job needs its own approval first; a ticket that comes later is listed under `/deliver` without a notice. After a connection loss during delivery it checks the outcome again without resending your answer.
  A change that needs your answer appears once in the conversation and in the work strip, even with work permits off.
  If you pressed `y` in this terminal to prepare the ticket, its card opens once when ready. This also applies when the service retries the part in a new job.
  If you are typing or another window is open, the card waits in the background. Use Ctrl+O to focus it when visible. After Esc, use `/deliver` to reopen it.
  A ticket waiting for a person can still block a later ticket covered by a permit.
  The job list says “Queued” when every pending part has a current ticket waiting for the service and the queue view is complete.
  A ticket prepared on top of another part stops when that part leaves the queue (`QUEUE_AHEAD_REMOVED`). The service prepares its own tickets again, within `targetQueue.requeueMax`; one you made
  yourself is yours: `r` on it, or `/deliver` again, opens the part's current ticket or a new preview, and nothing is prepared before your new yes, also when that preview is refused because the target moved: `y` there prepares a new ticket, `r` only reads again.
  If you reopen a part whose ticket the service made stopped before the service made the next one, the window can open a new preview instead of that ticket; your yes there makes the ticket yours. An expired or cancelled ticket still needs `/deliver` in a new terminal
  when its window made it. The verification bound (`targetQueue.verificationTimeoutMs`, 5 minutes by default) counts from the start of the ticket's
  verification; when the service looks after it and there is still no result, the ticket stops with `QUEUE_VERIFICATION_TIMED_OUT`, and a result that is there by then is used. Outside a delivery order, the wait in the queue counts only against the ticket's own deadline (`targetQueue.ttlMs`, 10 minutes by default), which stops it with
  `QUEUE_DEADLINE_PASSED`, or as expired while it is still queued. A ticket whose verification began under an older version still counts from when it was queued. A service that restarts takes back tickets it was preparing without a valid delivery order, without a reason in its view.
  An older deckent cannot read a ticket whose verification began under this version and refuses the queue (`QUEUE_CORRUPT`): going back needs a ledger backup from before the upgrade.
- **Queue verification needs an installed profile and normal Run authority.** The original evaluator criteria and the current
  adoption bar are conjunctive. An unsupported profile/changed evaluator refuses; a Run-create approval can leave the ticket
  waiting. After answering that ordinary approval, replay the same enqueue command; no policy is bypassed. Unknown effects
  stay reconciling; elapsed TTL does not prove an old process ended.
- **Queue generation blocks direct legacy writes.** Activation is the first consented queue execution on a target; enqueue,
  preparation, verification, a conflict and a declined or expired card write nothing to it, and a direct write before
  activation only makes a waiting ticket stale (typed refusal). After activation use the queue command family, including
  `integration-queue-rollback` plus `integration-queue-confirm`; a busy target refuses rollback. Existing direct-path limits
  below describe historical/direct integrations, not a weaker way around the queue. No remote-host branch-protection lookup
  is performed: protection uses registered policy and local repository/remote-HEAD metadata.


- **Delivery and adoption are Git only.** A work target is one Git repository (exactly one is supported). *Impact:* work on a
  business system has no delivery surface; its results are not delivered like a patch.
- **A checked-out branch cannot be adopted into.** Adoption only moves a branch no worktree uses, so the branch you are
  working on (often `main`) is refused. *Workaround:* create a separate branch (`git branch deckent/first-job HEAD`),
  list it in `execution.adoption.targets`, and merge it yourself.
- **A stale prepared direct delivery to the same branch is refused** unless the branch is still at the delivery base
  (`ADOPTION_BASE_CHANGED`). Deckent never rebases or merges your branch. *Workaround:* deliver again on the current base.
- **A patch made on a stale checkout can fail to apply.** The delivery check stops it before anything is written.
  *Workaround:* re-run the request on the current source.
- **No rollback from alpha.64 to alpha.63.3 (owner 2026-11-09; last alpha).** Alpha.64 writes approval origin, delivery mode,
  Brain origin and resource-key records; alpha.63.3 cannot read them. Recovery requires a forward fix.
- **The alpha.64 data upgrade is not evidence of a live switch.** Installation ledger v74 → v75 adds 15 indexes, the invocation
  resource key and `ledger_extensions`; the separate Hub server store v3 → v4 adds four query indexes; runtime protocol changes
  from v30 to v31. Retained offline upgrade checks on ledger copies verify old-row preservation, integrity and reopen; live upgrade acceptance is
  separate. Old v30 clients are compatible only for lifecycle operations; reopen the current terminal for ordinary work.
- **An older delivery consent without per-file digests needs a fresh yes (alpha.64).** If the confirmation card carries
  change digests but the pending consent does not, the terminal asks you to confirm the exact card again after upgrading.
- **An unreadable retained patch blocks the delivered-result preview (alpha.64).** The terminal shows the read error;
  today's delivery setting cannot establish how that Run delivered. *Workaround:* restore access to the retained patch.
- **There is no rollback window in the terminal.** Rolling back an adoption is a command-line step; the terminal shows the
  adoption's command id and the `deckent task integration-rollback --adoption-command-id` hint. *Workaround:* run that
  command, or move the branch back with Git yourself, using the commit shown in the `Adopted:` line. A working-tree delivery is
  rolled back with `deckent task integration-rollback --scope <id> --run <id> --task <id>` (the delivered row prints it; `--task` may be
  left out only when the Run has one delivered task); it writes only while
  every file still holds the delivered content.
  New deliveries also check for permission changes. Content edits preserve the file's permissions. Rollback restores
  the original permissions even after deletion. A v2 journal lacks those permissions. With that journal, deckent
  refuses to roll back a deletion or a change to the executable flag even if you already restored the original
  contents and Git mode. Keep the journal and check the original permissions in a trusted backup before restoring them manually.
- **A delivery lock directory from an older version blocks working-tree delivery and rollback.** Repeating the command
  leaves the lock in place (`PATCH_WORKING_TREE_LEGACY_LOCK`). Verify that no running process holds the lock, then compare
  the affected files with the expected changes to identify completed, partial and missing writes. If either check is
  inconclusive, leave the directory in place. Once both checks are complete, remove only the lock directory shown in the error.
- **A delivery window keeps an unknown outcome only for its terminal session.** In the `/deliver` window a delivery or adoption
  is held when its call ends with an error after you answered yes to its card, or when a repeat of a held one ends with an
  error. A queue preparation starts with `y` on its ready step when a work target is configured, or with `y` after a moved-base
  refusal while no command of that result is held and the queue can take it (a work target is configured and its branch is not
  one the queue refuses; a files conflict whose task request is recorded sends `r` to `/do` instead); it is held from the moment
  the window hands its request to the runtime client: every error after that keeps it held, `RUNTIME_SERVICE_STOPPING` and a
  client that never reached the service included; only the runtime service refusing that first send as busy
  (`RUNTIME_SERVICE_BUSY`) does not. While a command is held nothing else starts for that result: its own step (opened again by
  `/deliver`, whose row and window title name the task and that its outcome is not known yet) shows what its `y` sends again (a
  delivery's files with the last card answered yes in this terminal, named as that card and not as a write: for a delivery to a
  reference its reference, base and commit, for a delivery into your files its base and preview; below them, when its preview
  had them, the worker report, acceptance, verification, model and risk lines of that earlier preview, labelled as from it and
  not read again; an adoption's branch and delivered commit, named as the adoption request `y` repeats, with the verification
  Run and its kind that its first send carried, or "Sent without a verification Run." when that send named none (the
  installation configures no verification, or it is optional and adopting without a Run was chosen); a queue preparation's
  Attempt, branch and re-attempt intent, handed to the runtime client, and below them the preview or the worker's retained patch
  that the window showed before it was sent, headed with its own Attempt and, when the request names another Attempt, a line
  naming both; nothing more when it showed neither) and `y` repeats that same command; the step shows no fresh yes/no line,
  because its effect may already have happened; after a refusal use `r` to read the record or Esc to close and keep the command.
  Reopen with `/deliver` to repeat it after the person check. A read never releases a command.

  For direct delivery and adoption, `r` checks the local journal after the call ends. It distinguishes a started command,
  a recorded outcome and an unreadable record. Only when the command never started can you choose **d Drop command**.
  Deckent checks again and opens a new preview or branch choice. This clears only the local hold. It keeps the prepared
  candidate, undoes no change and sends nothing until you confirm again. A started adoption recorded as unapplied still
  counts as started. An unavailable record or a queue ticket cannot prove absence. A missing ticket may still arrive,
  and a visible ticket omits the re-attempt intent. Keep the original request.

  Restarting loses the local hold and does not settle an earlier effect. Both `/deliver` and `deckent task deliver`
  withhold a new delivery while that Attempt has an unfinished delivery, even when another receipt is shown first.
  As the original caller, press **r** on the unfinished delivery or confirm the CLI check. Deckent reads the
  original delivery and candidate IDs from the journal without sending a new delivery. If another process may still publish,
  the outcome stays unknown. When Deckent verifies under the publication lock that both the ref and commit are absent,
  **d** rechecks the evidence under the same lock and reopens the preview. A fresh **y** resumes that same delivery. A completed file delivery is not offered again. A delivered reference can be offered for adoption
  with its own branch and verification choice. An adoption in progress is withheld.
- **Delivery window and queue confirmation: remaining limits.** A queue preparation's first send resolves the task's latest
  Attempt, the work target branch and the re-attempt setting when it starts (`y` above), not when its step was drawn; the
  ready step says that all three are read again, names the branch it read and shows the re-attempt setting as the preview read it, and the later publication and adoption cards show their exact target.
  After the last yes the card closes. A single line shows “Delivering…” while you can type. For a partial or uncertain batch,
  the conversation keeps each returned outcome. There is no result for tickets the batch never reached. The latest status of
  the selected part follows those outcomes. A failed read cannot confirm delivery. You can reopen the part with `/deliver`.
  Notices for ready, waiting and delivered parts show the job number and part title, or the part ID if the title is unavailable.
  The terminal extends matching short job numbers to distinguish jobs it has seen.
  The verification step's Run search stops at a limit of 200 Runs
  of the scope (not chosen by age) and says when it reached that limit; more accepted Runs may exist in the scope and are not listed
  there (`deckent task integration-adopt --verification-run` names one directly).
- **Working-tree delivery (solo projects) has open limits.** With no work target and no adoption targets, a delivery yes writes
  into your files (`execution.deliveryMode`; set `reference` to keep the Git reference path). It runs only on Linux and only when
  the project folder is the repository's top folder; elsewhere the Run is refused before it starts (`PATCH_WORKING_TREE_UNSUPPORTED`,
  `PATCH_WORKING_TREE_SUBFOLDER`). No trace reference is written in your repository: the trace is deckent's delivery record and its
  journal (owner decision 2026-11-06). The Run's base is built from your
  current files with the repository's `.gitignore` and `.git/info/exclude`; your global excludes file (`core.excludesFile`) is not
  read, so a file ignored only there enters the base unless the deny list or a size limit keeps it out. The names (not the contents)
  of withheld files reach the worker as one note line. A set-aside delivery result keeps its Run's private base through a return window of
  `execution.retention.setAsideDays` (default 14) days; after that, the start-of-service cleanup may remove the base when no other
  pending work still needs it. A result brought back after its base was removed can no longer be delivered
  (`WORKSPACE_RUN_BASE_REMOVED`; ask again with `/do`). A closed or cancelled Run's base has no such window. deckent builds the base without Git
  hashing your files (alpha.64), so no filter driver (Git LFS, git-crypt) runs in its service. A file your repository keeps
  through a Git filter (its `filter` attribute set in the last commit's `.gitattributes`, in your current `.gitattributes`,
  `.git/info/attributes` or `core.attributesFile`) enters the base as it is in the last commit: the LFS pointer or the encrypted
  text, never its current content. Its name is one of the withheld files (`filter:<driver>`), and a change that writes it is
  refused at delivery (`PATCH_WORKING_TREE_FILTERED`). A filter attribute set only in your global attributes file
  (`~/.config/git/attributes`) is not read; a filter driver your repository's Git configuration defines but no attribute file
  above names refuses the Run (`PATCH_WORKING_TREE_FILTER`). A commit that removes the filter from `.gitattributes` makes the
  repository keep those files unfiltered, and deckent follows it. Starting from your current files needs Git 2.40.0 or later
  (`PATCH_WORKING_TREE_GIT_VERSION`). The private base copies all of HEAD's history; a history over `execution.git.copyBytes`
  (unset: 8 GiB) refuses the Run (`PATCH_WORKING_TREE_COPY_LIMIT`). A file with a setuid, setgid or sticky bit is never delivered into
  (`PATCH_UNSAFE`, alpha.64). *Workaround:* `deckent config set execution.deliveryMode reference`.
- **A `.git` folder that group or others may write refuses delivery, and installed beta.2 does not say why.** Delivery into
  your working tree stops with `PATCH_UNSAFE` when the repository's Git directory is writable by group or others (for example
  an account whose umask is 0002). The check is deliberate and stays. In beta.2.1 the refusal names the folder
  and the terminal offers the person one card to narrow the root folder's permissions; deckent never narrows them for an AI
  caller. Seen in one sandbox walk on a Codex worker; not walked again on an installed build. *Workaround:*
  `chmod go-w <repository>/.git`.
- **A cross-device aside is never deleted for you.** When deckent's state and the project are on different filesystems (for
  example a WSL project under `/mnt/c`), the file a delivery or rollback replaces stays beside it as a hidden
  `.deckent-<uuid>.aside`, and the note names it. deckent never deletes it, so these files accumulate and show as untracked in
  `git status`. A delivery resumed after a crash does not repeat the note; the journal still names the file. *Workaround:* delete
  the aside files you do not need yourself.
- **The adoption window cannot pre-filter verification Runs by commit.** It lists accepted verification Runs of the configured
  kind; one that verified a different commit is refused at adoption and the window returns to the choice.
- **A verification Run cannot be created from the terminal.** *Workaround:* run the `deckent run create ...
  --delivery-command-id <id>` command the window shows from another shell, then press `r` in the window.
- **By default adoption rests on recorded acceptance, not verification.** The `Adopted:` line says so. *Workaround:* configure
  `execution.adoption.verification` so a verification Run is required.
- **The approval card for creating a Run does not fill every line.** Its Risk and Undo lines say the tool did not classify or
  declare them. *Workaround:* read the plan and its acceptance criterion; approving creating a Run does not accept its result.
- **`deckent do` on the command line does not continue after you approve.** It plans and records the proposal, then you
  repeat the same command with the same `--command-id` after the decision; the id is not printed, so pass your own with
  `--command-id`. In the terminal `/do` continues by itself.
- **Answering a worker's question.** In `/runs` press `a` on the Run: Tab writes the answer and a single `y` sends it. On the
  command line: `deckent run resume --scope <id> --id <run> --command-id <id> --expected-revision <n> --task <id> --answer <text>`.
- **Plain command-line questions count keys only from their last word on.** The delivery, adoption, rollback and queue questions and
  `deckent policy revoke` (with `--review` too) discard every key pressed before `y/N:` or `>` appears, about 0.3 s (0.5 s after a lone Esc) after the card is
  written and the keyboard is quiet, and say so on the question's line. Backspace and Ctrl+U edit the answer; any other editing key, such as an
  arrow, Delete or Ctrl+W, makes that line count as no answer, which the line says: press Enter and run the command again. A paste of several lines is no answer. One pasted `y` with a single
  line end looks like typing and counts, and so may a paste whose lines arrive more than 0.15 s apart. deckent cannot know that you read the card.
  Ctrl+C now closes these questions as unanswered. Tried on a Linux terminal; not tried on macOS or Windows.
- **Autonomous delivery is designed but off.** Every new delivery, adoption and rollback needs your `y` at an interactive terminal
  whose process carries no AI-agent or CI marker: `deckent task integration-deliver|integration-adopt|integration-rollback`,
  `deckent task integration-queue-confirm` and the terminal's `/deliver` window. In a marked terminal you can still preview a delivery,
  prepare a queue ticket and read its status; the `/deliver` window there shows the refusal instead of the delivery or adoption
  question, and a direct delivery's changes stay viewable. Confirm the same ticket from your own unmarked terminal. A queued delivery still asks
  twice (publish, then adopt) and a rollback ticket once. An effect that was already published settles its receipt without a new
  answer. In the queue the deckent client checks the marker; the runtime service verifies the connecting process's terminal, identity
  and single-use challenge but cannot see its marker, so a process of your account that drops its marker or imitates a terminal is not
  stopped there.
- **An operator hold stops new starts.** A reservation alone cannot start a worker while the job is held. A worker whose
  dispatch claim is already recorded can start and finish. A live worker, an uncertain exit or unresolved effects keep the slot.
  Once the dispatch record confirms the exit with no unresolved effects, the held task frees its pool and resource slots.
  Another job can use them immediately. Resuming evaluates the retained result without reserving a second slot. While such a job waits, a version before
  this one cannot read it (`RUN_STORE_CORRUPT`) and cannot start new work in that pool. Before going back, resume held jobs
  and let their evaluation finish, or cancel them.
  If a sibling task parks the Run for another reason, the running worker still stops.
  Deckent retains the worker’s output and any patch. If `runRuntime.parking.timeoutMs` is set below the worker’s own time limit
  and the hold expires first, the worker stops at its next tool call. Automatic evaluation continues when you resume. `/runs`, the `/run`
  picker and `deckent run list` show the park reason and, for a hold laid over another park, "also held by an operator". A probe
  stopped by its own deadline gives no answer: the Run is held with `EXECUTION_ENVIRONMENT_TIMED_OUT` (not parked as an installation
  defect, never retried automatically) and `deckent run resume` probes again; until then its slot stays held, and the lists show this
  hold as "progression failed", not by its own code. Image probe failures keep a bounded cause (deadline, exit, signal, parse).
- **The delivery card summary is a projection, not evidence.** Queue, delivery and adoption cards show title, what changed, why it was
  accepted, model verdict, risk and what yes/no does. The worker's own report is shown as a claim; the Git change facts (files, +/−,
  out-of-scope) are filled by the Git workspace adapter. Queue ordering is unchanged (in flight first, parked last).
- **The autonomy shadow is advice only.** Rule `autonomy@1` records `would-deliver` or `would-hold` with reasons per queue ticket at
  awaiting-confirmation (`state/autonomy-shadow`, outside the audit chain). Nothing acts on it; every delivery, adoption and rollback
  still needs your `y`, and it is not shown on the `y/N` prompt. A crash between the ticket transition and the append leaves no
  record for that revision. Comparing it with your decisions is a later owner decision. A job's delivery permit (next item) uses the
  same rule but evaluates it afresh; it never reads this record.
- **One yes for a job's limited deliveries is off by default and narrow.** With `execution.adoption.workPermit` on, your yes on a job's card
  also covers delivery of its small parts with declared paths to the registered, unprotected delivery branch, until the shown time. With
  `coveredClasses: small-and-feature` it also covers parts of class `feature`, under the same limits (10 files, 300 lines, 64 KiB of changed text); higher classes cannot be
  chosen. The class is a label the plan's author gives, often an AI; the size, folder and test checks do not depend on it. Because
  of that, a part whose real change touches a sensitive file always asks, even if the plan names the file: package and lock files, build, install and CI
  files, hooks, agent instructions, `.deckent`, key files, `arch.json` and `dependencies.json` at the root of the work target (not files of the same name below it), and any path with a word such as policy, approval, principal, secret, audit, permission, delivery, identity, sandbox, login or crypto in it (the list is
  `assets/delivery-summary/permit-sensitive-paths.json`). `alwaysAskPaths` in the setting adds your own patterns and cannot remove any. The list looks at file and
  folder names, not at content: add the places that matter in your project, for example `src/billing/**`. The
  time counts from the proposal, not from your yes. It works only while your deckent terminal is open; a terminal
  that was open before you turned the setting on uses it after it shows such a plan card or is reopened. A job whose parts are all of a class
  not covered, that uses a metered model or that carries its own `delivery` field gets no permit and keeps every card. A task kind bound to a class
  the setting does not cover stays out even when the part is labelled small: with small only, that is every part of the shipped kind `coding`
  (bound to `feature`). A task kind of your own, for example one added with `deckent coding template --kind claude-coding`, has no work class until a person chooses one at a terminal:
  `deckent coding template --kind claude-coding --work-class feature`. Without a class no permit and no start limit covers it, whatever label the plan gives. The card shows the current class, the new one and
  what changes, also with `--apply`; on a kind that is already registered it writes only the class. `deckent config set` opens the same card when
  a value moves a task kind to another class; the `/config` window and a typed `/config set` refuse such a value and name the command. For the global layer the card compares that layer's own bindings over Core's; a project that adds its own classes, or a complete version 1 list, can end up with another class than the card shows, or change with no card when that comparison shows no difference. If the permit setting or the registry changes while the card is open, nothing is written: run the command again. The class also decides worker models, effort and acceptance rules for new work that names no class itself. A changed class ends a start limit drawn before: draw it
  again. The command does not change a complete version 1 class list of your own and does not take a class away. With the setting on, the plan card, `deckent doctor` and the config change that turns it on say what stays outside and the next step; on a
  full card only the number of parts is shown, or nothing when even that does not fit. An installation whose registry holds only such a class choice (`classes` is empty) is refused by an older deckent: before going back, restore a configuration backup from before the choice.
  The card shows every covered path whole, at most 12, and fewer when paths are long or the card also lists sealed packages, and the target branch whole, at most 160 characters;
  if one does not fit there is no permit and the card says so. A part that starts from another part's change is covered only if that part is, and follows it once that
  part is on the branch, delivered by the permit or by your yes. Its card, the size, place and always-ask checks and the delivery then all use what it changes on that branch, also when it touches the same file again. When the branch no longer holds that part's exact
  content (it was put back, or holds only some of its files), the permit does not deliver: a card prepared on the branch as it is counts everything a yes would write. A ticket that was ready before the branch changed leaves the queue on the service's next turn
  (`QUEUE_BASE_MOVED`) and the service prepares the part again on the branch as it is, at its next scan (`targetQueue.leaseMs`, 1 minute by default); a card still open from before then moves nothing: its yes is refused with `QUEUE_CONFLICT`, open the part again with `/deliver`. One such move does not
  use up the `targetQueue.requeueMax` re-queues: up to `targetQueue.revalidations` (2 by default) more are allowed for moves; on a branch that keeps moving the part then stays with you. What you were asked about or said no to stays yours after a move. A delivery you put in the queue yourself, without a permit, is not made again: prepare it again with `/deliver`. When another change touched one of its files in between, the patch no longer applies: where the worker ran in Docker without a
  network, the service runs it again once as a new Run (`targetQueue.reattempts`) and asks you on its card; any other worker, such as a coding worker on your own login, is not run again: the card then has no Yes and says so; ask for that work again with `/do` (`r` puts the request into the composer). The other parts do
  not wait for it. deckent reads such a part's change from Git for its card, at most 10 seconds per read. That needs your right to read the output of each part it was built on and to use the work target; if the read fails or a right is missing, no card with a Yes opens and the error says which of the two it was (`PATCH_UNAVAILABLE`, `POLICY_DENIED`). An accepted part is delivered, or asks, also when another part of the job failed or the job was closed; `/deliver` lists it. When the check job of a queued part parks on an error, it keeps its worker place until you cancel it: `deckent run cancel --scope <scope> --id <id>`. While the permit can deliver a finished part, no card opens by itself: the terminal says that the part is being prepared, then that it was delivered. A card opens
  by itself only when the permit will not deliver the part, and says why. Before any delivery card opens (by itself, in `/deliver`, in the queue or in
  `deckent task deliver`) the service records that you are asked, and that ends the permit for
  that part, also when you open the card of a part the permit would have delivered: from then on only your yes delivers it, whatever happens to the card (a no, no answer, a killed terminal, a new ticket or Attempt, a service
  restart). Setting a result aside does the same, also after you bring it back. Listing or inspecting parts ends nothing. If deckent cannot save that it is asking you, for example because the runtime service is stopped, the card does not open and it says so. If the delivery under the permit has already started, no card opens either; the terminal says that it is under way. A job on hold delivers nothing. A part whose model is not proven, or that misses any other rule, asks as before; the open
  terminal tries that ticket again after a growing pause (at most every 16 looks), so a job you held and resumed goes on unless a card already asked you. In such a job each delivery card names one
  part only, and your yes delivers no other. Only n is a no to a part (on its queue ticket or on a delivery card); it takes that part's ticket out of the queue, and the parts behind it are prepared again and go on; `/deliver` makes a new
  ticket for it, the service never does. A ticket you made yourself for a part behind it also stops then and is not prepared again by itself: open that part with `/deliver` again. Setting a part aside does the same. If its delivery had already started, nothing is stopped and the terminal says so. An answer of no waits up to about 10 seconds for the service. Esc, Enter alone, Ctrl+C, another window taking the card's place, a card whose time ran out and a terminal that is closed or killed are no answer: nothing is refused, the ticket keeps waiting until its own time ends, and the permit does not deliver that part.
  An exact card shows the time left (`approvals.sessionTtlMs`, 1 minute by default, from the moment the card is first shown, or the service's own earlier end). When it runs out, the card in the terminal stays open to read but takes no answer, and `r` opens the current card; it never renews itself. Another terminal of yours, open or opened later, then shows the short job number and the waiting part’s title once, using the short part ID if the title cannot be read (while the setting was on when that terminal opened, only for the part whose turn it is, and only when the service could verify that its permit is yours; a part that a stopped job, a setting or a policy holds gets no line); `/deliver` shows it too. On an installation that delivers through the queue, also with the setting off, your terminal says two more things once: a ticket of yours that is first in the queue, waits for your answer and holds others behind it (also one you made by hand), and a ready part the service makes no ticket for (your start limit does not cover deliveries, you took the permit back, it ended, it was given before a restore or by an older version, or you chose to be asked each time; also when its earlier ticket stopped). More than three new ones are counted in one line. A line appears only when the job's permit or the ticket is yours; reading it makes no ticket, permit or answer. It makes no key, identity or scope record either: while the installation's key, its identity or the scope's record is missing, or the project's attachment to a shared installation no longer holds, you are told nothing. A ticket that the permit still covers gets no such line, even when its change will need your answer (a sensitive file, its size), until a terminal opened with the setting on has asked for it. If someone else drew the start limit, you are told nothing. An older service does not know this question, and then there is no line. When you close a part's waiting ticket without an answer, the terminal says that the part waits, that its state could not be read, or, when the ticket has stopped meanwhile, its state and next step. Each ticket taken out by a no or a set-aside uses one of the
  `targetQueue.requeueMax` re-queues (2 by default) of the parts behind it; after that they ask you too. A part that starts from the change of a part you said no to or set aside still carries that change: each delivery card of it
  says so by the part's name before your yes (or that this is unknown, when the record cannot be read), and your yes there delivers it too. These records are read again right before each effect: if they no longer match
  what the card said, for example because you said no in another terminal meanwhile, nothing is delivered and the current card asks you again; between publishing and moving the branch, the branch does not move and the ticket stops. A no given after that last read, in the few milliseconds the effect itself takes, is not seen and that delivery goes through. In a job without a permit no such line is shown; the card only lists the files.
  While you decide, the oldest independent part covered by your permit can pass when an open terminal requests its delivery.
  A delivery order sealed in your terminal can also pass after you close it. Each turn covers up to `targetQueue.batchSize` consecutive independent jobs from the same order (16 by default).
  These turns leave the permit’s pass count unchanged. The reply names the waiting card. When its ticket is checked again, its lifetime starts afresh. The old card still expires on time.
  Each job still needs its own verification and permission at delivery. A recorded yes goes first.
  After a pass, the old card rejects `y`. The terminal briefly waits for the target and opens the current card once in the same window. It requires a fresh keypress. Until the card expires, `n` still records a refusal for every patch shown. If the service cannot save your no, it stops pending tickets on that card. Check them in `/deliver`. Without a typed order, a work permit can pass a ticket at most twice.
  A lower `targetQueue.revalidations` reduces this limit (zero disables permit passes). deckent prepares and checks your part again. If you closed the card,
  reopen it with `/deliver` and review the change before pressing `y`. Older versions cannot read v2 queue records, a ticket whose lifetime was renewed this way, or the audit record of an answer to the shared card, even after delivery.
  Before downgrading, reconcile deliveries and restore a verified backup from before the first rescheduling.
  In a job without a permit a no leaves the ticket waiting and one card can still name several
  parts, as before, but never one that is set aside; the ticket of a set-aside part stays in the queue there and can hold up the parts behind it. A re-attempt job is not covered;
  the card states how many re-attempts a conflict may start, and raising `targetQueue.reattempts` later does not raise it for that job. Narrowing the setting later
  (classes, branch, `alwaysAskPaths`, off) also stops permits already given; widening it does not widen them. Shortening `validityMs` does not shorten them either: each ends at the time its card showed. The plain `deckent approval` card has
  no third answer: use `deckent permit withdraw --scope <scope> --run <id>` to take the permit back. It finds no job until the job exists; run it again once the job starts. If you withdraw between publishing and moving
  the branch, the branch does not move, the ticket stops and you prepare it again. The delivery journal names your session as the
  one that ran it; the permit row in the audit says `system`. A program running as the same operating-system user can imitate your
  terminal. Another program of the same account can also trigger a ready delivery that is inside the limits while the terminal is open; it cannot widen
  them. A part delivered under the permit may change test files that check later work. The limits hold per part; there is no limit on the total lines of
  a job. An older deckent refuses a configuration file with this setting. It also cannot read a job created with a permit, a job whose card said
  that no permit fits (`permitOmitted`), or an audit that holds a permit record, even only a withdrawal (`work-permit-withdrawn`): before going back,
  remove the setting and restore a backup taken before you first turned it on or used `deckent permit withdraw`. A restore from a backup,
  `deckent init identity --keep` or `--new`, and this upgrade end permits already given: see "Starting jobs inside a limit you drew" below.

## ERP and operations

- **A yes starts a job proposed over MCP only while the service that recorded it runs.** After your yes the service checks the job again
  and starts it once; the proposing client may be closed. A changed policy, budget or catalog, or withdrawn authority of the proposer, stops
  it: you read that the approval is recorded and the job did not start, or a new card opens. If the service stops between your yes and the
  start, no later service starts that job: send it again as a new request with every id new (`commandId` and, where the request carries them, `proposalId` and `runId`;
  `plan_run` makes the other two itself) and approve the new card. If the old request is repeated, the job is accepted but does not progress: cancel it and do the same. A service still running from an older version may only record your yes; after you renew it, the way is the same. A Run created directly with MCP `create_run` stores no
  proposal, so its client still repeats the same command after your yes. When the service could not finish the start, its reason is in the
  service log, not in the answer you read. Your surface waits, without a time limit, until the service has recorded your yes
  and finished that one start; the service's answer timeout counts only the sending of its answer. If the connection breaks while you wait, your
  yes reads as unconfirmed although it may be recorded: look at the approval before you answer again. A yes accepts the job; it runs only if the AI
  has permission to run work, which a new installation does not give. You then read that the job was accepted but cannot progress, and the command for it.
- **`deckent permit status` can show a limit as active after its delivery rule changed.** If an update or setting changes which places
  always require approval, a limit you drew earlier with `--delivery` still starts jobs, but their deliveries ask you. The status command
  does not show this. To deliver new jobs without asking again, withdraw the limit and draw a new one with `--delivery`. Withdrawing also asks the limit's
  open jobs to stop, except one you name with `--keep`; deliveries of jobs started under the old limit keep asking.
- **Starting jobs inside a limit you drew is off by default and narrow.** With `approvals.startPermit` on, `deckent permit draw` at your terminal
  seals one limit per scope: work classes, folders, jobs in all, per day and open at once, parts per job, and a last day in a named time zone. A job that an AI
  tool, a script or another caller without a person at a terminal proposes inside it starts with that one call and opens no start card. Bounds: 200 jobs, 16 at
  once, 32 parts per job, 92 days. Only classes with a declared low or normal risk can be named. The class is a label the plan's author gives, often an AI.
  The class its task kind is bound to counts too: every part of the shipped kind `coding` (bound to `feature`) needs `--class small,feature`.
  A task kind your settings bind to no class is outside: its job asks, and no job delivery permit covers it, whatever its label says.
  Name 1 to 12 folders with `--path`, each up to 160 characters, from the project root and without patterns; the card and `deckent permit status` show all of them. Every part of a job must name only
  places that are surely inside; one place outside, or a pattern that could reach outside, makes the whole job ask. `src/ui` does not include `src/ui2`, and
  capital letters count. At delivery the files the part really changed are checked too, both names of a renamed file. The folders
  limit what may start and be delivered unasked; they do not limit what a worker can read or change in its own workspace.
  Every restore from a backup, into the same or another folder, and every `deckent init identity --keep` or `--new` ends the start limits and job delivery permits given before.
  Those given by an older version that did not yet tie them to this installation, and start limits without folders, also stop counting once a newer version's service runs; an upgrade that keeps the form of the permits ends none. If it changes the work classes or the delivery rule a limit was drawn under, what stood on that asks you. Ended ones stay readable in the history, `deckent permit status` says why, and you draw a new limit; deliveries that were waiting ask you. If deckent cannot record
  this, the restore stays unfinished, or the identity unsettled, and the installation closed until it succeeds. A ledger file you put back by hand, without `deckent backup restore`, is not a restore: a limit in it
  that you had taken back works again. So it is with an older disk or virtual machine image put back under the same path: deckent sees at most a new device number, which also changes in ordinary restarts, and ends no permit. The same holds for a copied installation that other projects are attached to and that you accept with `deckent terminal attach --relocate`. Take the limit back there with `deckent permit withdraw`.
  After an upgrade, a service still running from the older version follows its own rules until it is restarted. A newer terminal, command, SDK or MCP server gives such a service no new job and no delivery under a permit,
  and `deckent permit status` says so. That cannot stop terminals and MCP servers left open from the older version, a chat that proposes work in the service, work the service already carries, or a service exchanged in
  the instant between the check and the request: stop the service before you upgrade, or run `deckent runtime restart` right after, and reopen those programs.
  If you approve a job you asked for yourself while such a service runs, your approval is recorded but the job does not start; you read why, and after the restart you send the same request with the same command id.
  If the system clock is set back, the daily count and the last day can be passed; the count of jobs in all still holds.
  A policy restriction saved in the instant after a start's last policy check does not stop that one job; it holds for the next one.
  Any program running under your operating-system account can use the limit; it cannot tell one such program from another.
  An AI tool that runs in your own terminal without a marker deckent knows (`cli.agentEnvironment`) counts as you, and its jobs ask.
  What the policy denies stays denied. Your own jobs, chat plans, Desktop requests, plans with a metered or unknown model, their own `delivery` field, package input (also when you allowed those packages for reuse), a
  new or changed agent, a proposer the policy does not let carry the work out, or unsettled earlier work still open the card; so does a request that already had one, and a limit that cannot be read. When a
  limit exists and does not cover the job, the card says why. Two proposals sent at the same moment can see each other as unsettled work, and then one asks. The limit covers no
  delivery unless you draw it with `--delivery` while the job delivery permit (next to this item) is on; it can never deliver more than that permit does, and only while your terminal is open. Work started
  this way is recorded as allowed by your limit with no person asked, never as approved by you. A job counts when its Run is recorded.
  Nobody answers questions inside such a job. A worker's command or edit that would ask you is refused at once, opens no card, and the worker goes on and reports what it could not do. Content with
  hidden instructions is withheld from it. If deckent cannot read how a job was started, its worker's calls are refused in the same way. With `execution.adoption.workerCheck` naming a plain Docker profile from `admission.registry.profiles`, a limit drawn after that lets the workers of its jobs run that one
  check (`run_check`); the card and `deckent permit status` show its name, version and the start of its command. It runs without network on a read-only copy of the worker's changes, so a command that writes into the project
  fails there, and it must end within the profile's deadline and `approvals.requestTtlMs`. The copy passes the worker's secret scan first; with a finding, also in the profile's read-only folders, the check does not run. Without Docker the worker is told that it did not run; nothing runs on the host. Changing the profile, also its image, ends the check
  for limits already drawn: draw a new one. A passed check is only the worker's own evidence and never replaces the delivery check. An acceptance check the worker could not run stays not run, and the task is
  not accepted. If the check's container cannot be proven removed, the work ends as unknown and the check does not start again meanwhile. The check's script is the worker's copy of the project, not a pinned one: when the job changed the script
  the command names, a file beside it or `package.json`, the result says so; a change in code loaded from elsewhere is not noticed. An older deckent version refuses the setting and cannot verify the audit record of such a limit. A job you started on its own card asks as before, and so does a part you restarted on a card.
  If the service restarts before any part of such a job began, the job does not go on by itself: cancel it and have it proposed again. It has used one of the limit's jobs.
  `deckent permit withdraw` ends the limit it shows you (if another one was drawn meanwhile, it changes nothing and says so), holds the deliveries that stood on it and asks its open jobs to stop, except one named with `--keep`; if a job cannot be asked to stop the
  command names it and ends with an error. Turning the setting off stops new starts only: it does not take the limit back, and deliveries of jobs already started continue to follow it. A changed
  list of work classes ends the starts until you draw again. A start limit cannot be drawn in Desktop or in the terminal window's own commands yet. beta.2.3 and older cannot read the new records: do not go back to them on an
  installation where the setting was used.
- **There are no ERP connectors.** The operation contract (intent, conditional write, idempotent resend, evidence-based
  acceptance, compensation) and the extension entry exist; IFS, SAP, Oracle, Microsoft, Uyumsoft or Logo adapters do not.
  The only worked target is a test fixture. Core also ships a generic `http-conditional` REST target (ETag, `If-Match`,
  `Idempotency-Key`; its operations are declared in config); it sends no credentials. *Impact:* you must write your own
  adapter to run ERP effects, including any ERP that requires authentication.
- **Operation inspection has no approval workflow.** If policy requires approval to inspect a record, the SDK,
  CLI, MCP and runtime service return `POLICY_APPROVAL_UNSUPPORTED` without showing the record; Desktop hides the record
  and shows `INVENTORY_UNAVAILABLE`. Approval to execute the operation does not grant access to its details.
- **There is no `deckent operation list`.** You can look up one operation with `deckent operation inspect --scope <id>
  --command-id <id>`, so you must keep the command ids you used. *Impact:* pending and uncertain effects cannot be listed.
  (`deckent operation` alone lists the configured operation catalog, not the commands that ran.)
- **`deckent operation execute` takes the command as JSON on a terminal too.** There is no guided flow yet (catalog operation →
  target → parameters from a schema → preview → approval → wait on one screen); `--schema` prints the contract and a bad document
  names its field; `--example` writes a starting command for this catalog. *Impact:* a person edits a JSON document.
- **An uncertain ERP write has no exit except a resend.** If the target cannot say whether the write happened, deckent does not
  retry it by itself and the record keeps the target busy. When the target can confirm afterwards, resend the same command id and
  its evidence settles the record; if it cannot, the record stays unresolved. `EFFECT_OUTCOME_UNKNOWN` names this next step and
  `deckent operation inspect` shows it for an unknown or claimed record. `EFFECT_TARGET_BUSY` says an earlier operation on the same
  record must settle first, but it cannot name that earlier command: you must know its command id. *Impact:* a person cannot close
  an unresolved record yet. Closing
  it with a human declaration (with attached evidence, not counted as acceptance) is planned.
- **HTTP 202 leaves the operation open until the service confirms application.** A job ETag does not prove a
  record change. A service that returns 202 must expose `GET {base}/idempotency/{key}` for the received
  `Idempotency-Key`. Enable `idempotencyLookup` on the target. Keep pending keys visible and return 404 only
  for definite absence, because 404 permits a resend with the same key. Without lookup, even an applied write
  cannot be confirmed. A later rejection has no terminal lookup result in this protocol. Without an `applied`
  record for that key, the outcome stays `unknown` and blocks other writes to the record. Explain this limit
  to each new ERP integration team before rollout.
- **No staged rollout to a customer target that returns HTTP 202 before M4 (owner, 2026-12-17).** A 202 means
  accepted, not yet applied: the outcome of such a write stays unknown until reconciliation, and each installation sends
  its own keys. Until the M4 external evidence work lands, keep 202-returning customer services in test environments
  only.
- **Each installation and project has its own external effect keys (beta.2.3).** A new configured operation sends a key
  derived from the installation ID, the project ID, the scope, the target, the operation and the caller key. Two
  installations or two projects that reuse a scope name and caller key on the same record service no longer settle each
  other's writes. An effect recorded before beta.2.3 keeps its stored key for lookup, settlement and any ordinary resend;
  upgrading sends nothing. A deliberate cross-installation deduplication rule must live in the business service.
  *Upgrade costs:* an approval that was decided but not yet used before the upgrade needs a fresh decision, because the
  approval now also binds the installation, the project and the exact key. A configured write needs both identities: a
  fresh `deckent init` in an empty folder creates and pins them, and an upgraded setup that already holds both is
  enrolled on its first permitted write. A project identity that was published outside a verified fresh
  installation (for example by a service start), restored from a set that did not hold it, or replaced, stops configured
  writes with `PROJECT_IDENTITY_UNAVAILABLE`; inspection and other work continue. Recover with a verified complete set
  that holds the original project and ledger, restored into an empty folder with the earlier writer retired. Never use
  `deckent init identity --new` to rebuild a project. A fresh `deckent init` reports success only after it has
  recorded and verified its project: if that record cannot be written or checked, it stops with
  `PROJECT_IDENTITY_UNAVAILABLE` and the same command resumes the same installation. Running `deckent init` again
  never re-creates a project that was lost after installation. A fresh `deckent init` with a new ledger adopts a
  project identity already in the folder (for example a cloned project folder); each installation still sends its own
  keys. A project identity published outside a verified installation stops it the same way; start that installation in
  a new folder. An SDK call that waits for an approval reopens the
  installation after the decision; if the installation, the project, the ledger location or file, or the operation's
  target changed while it waited, it stops before anything is recorded or sent, usually with
  `OPERATION_CONTEXT_CHANGED`; a moved data root can stop it earlier with the installation identity's own relocation
  refusal. Submit it again under the current settings. Running `deckent init` again after a completed installation
  only reads the installation identity: if it is missing, init stops with `INSTALLATION_IDENTITY_UNAVAILABLE` and
  creates none. To recover, stop every writer, copy the project and data folders aside, restore a complete set into an
  empty folder with `deckent backup restore`, keep its identity there with `deckent init identity --keep` at a terminal
  and reconcile every operation made after the backup; or start a fresh installation in a new folder, which does not
  take over open work. Quiesce older writers before the upgrade: an older binary creates
  old keys for new work and lacks the new checks.
- **Finishing setup with the previous version.** The journal can still show the key store and shared registration as `pending`.
  Rerun the original setup command in the same folder and scope with this version. It keeps the selected store and checks the
  reserved identity and the original global folder before writing. If that folder cannot be confirmed (another folder, a changed
  disk device number, or an older journal that recorded none), setup still completes but writes nothing to the global folder on its
  own: keys are read from environment variables, the installation is not registered, `init --yes` does not save the language and setup
  does not read project instructions. deckent says why. For a changed device number or a journal that recorded none, run
  `deckent terminal attach --register --scope <id> --apply` on your own terminal and approve the folder; the steps then finish. A
  different folder cannot be approved: point `DECKENT_GLOBAL_HOME` back to the original one. If a recorded original folder no longer exists,
  you can still set the key store and language yourself, but this installation cannot be approved for the new folder. Approval does
  not register an installation whose identity origin is unverified, or one whose folder already registers another installation.
  If an approval is interrupted, run the same command again.
  Setup never reactivates a removed source. A new installation takes the place of another one's removed registration only when that lists no project.
  If setup began on the previous version, use `deckent terminal attach --register --scope <id> --preview`
  in that folder and confirm only a source you recognize. Check the key store with `deckent doctor` if setup stopped after commit.
- **beta.2.2 setup cut between its last journal write and the identities.** If beta.2.2 was stopped after its setup journal
  said `committed` but before it published the installation and project identities, no command of this version completes
  that folder: `init policy --apply` keeps refusing (`ATTEMPT_STORE_VERSION`, or an identity refusal after `runtime serve`
  upgraded the ledger). This version cannot safely complete the old identity binding, because it cannot tell an identity that
  was never published from one that was lost (`runtime serve` can still create a project identity marked as unverified, which
  does not complete the setup). *What you can do:* leave that folder untouched and set up deckent in a new, empty folder.
  The new installation does not take over the old folder's records.
- **A first setup cut while it was writing an identity.** If the first setup stops after it created an identity folder but
  before the record was in place, or while its catalog guard file was only half published, running the same command again refuses with an identity error: deckent
  does not fill an identity folder that has no record, and does not delete what another writer left in it. *What you can do:*
  leave that folder untouched and set up deckent in a new, empty folder.
- **An unreadable shared registration.** If `installation/registration.json` in the global folder (`DECKENT_GLOBAL_HOME`) has content
  that cannot be read as a registration, deckent never overwrites it, and approving the global folder stops with `PROJECT_ATTACHMENT_INVALID`.
  A record from a newer version or one over the size limit is also left as it is, with `PROJECT_ATTACHMENT_NEWER_RECORD` or
  `INSTALLATION_FILE_UNSAFE`. No command repairs the file. *What you can do:* stop deckent, keep a copy of the file, and restore it from your own copy
  of that folder. If only this installation uses that global folder, you can instead move the file aside under another name
  (do not delete it) and run the same approval command again.
- **A global folder that was already there gets no key store by itself.** When a first setup is resumed, or a person approves a
  global folder that existed before this installation's identity, setup completes and keys are read from environment variables.
  *Workaround:* with the service running (`deckent runtime restart`), run
  `deckent secret store --to core.secret-store.encrypted-file@1 --scope <id>` and answer its card.
- **A folder swapped just before the lock.** A write that uses the shared lock helper checks its folder, then creates the lock file.
  If another process of your account replaces the folder between those two steps, a short-lived lock file can appear in the other folder.
  It holds a process id, the host name and a time, and no secret. This applies to every writer that uses the helper.
- **Upgrade check for published operations.** If an existing compensation definition declares a different
  target kind from the original operation, the catalog will not open (`OPERATION_COMPENSATION_TARGET_KIND_MISMATCH`).
  Select a compensation definition with the same target kind before upgrading.
- **Compensation requires the original service.** The catalog requires the same target kind. If its endpoint changes
  or the original record lacks a binding, `EFFECT_TARGET_CHANGED` blocks a new or unfinished compensation. Check
  the original service before resubmitting. Matching record ids and versions alone cannot identify the service.
- **The approval card for an operation lists the input fields as sent, not the target's resulting record.** Each top-level
  field is one line (named by the catalog's optional `inputLabels`, credentials redacted, long inputs counted); the input digest
  stays on the first line. *Impact:* you see what is sent, not a computed before/after of the ERP record.
- **Ten of the seventeen reasons an ERP result may be not accepted have no readable text** (six about evidence, four
  about compensation); you see the code.
- **A read operation returns only the record version,** not the business data.
- **Each operation is a hand-written JSON command** with its own command id, idempotency key and expected version, . `deckent operation --example`
  prints a filled catalog and target with every field explained, and `deckent operation execute --example` a command for it.
- **ERP effect results are not yet written to the audit trail as their own events.** Authority and policy changes are audited;
  the generic effect path records its result in the ledger.
- **The paid Team and Enterprise packages are not available yet.** Enterprise SSO, fleet management and the central
  policy service are not available. The policy module's remaining parts (founder-admin recovery with a card, two-person
  handover, role editing, signed packages) are not built; role editing, the person directory and handover screens are
  planned for Team, the rest for Core.
- **`deckent policy grants --all` shows a start time only for governed standing approvals.** The "since" column comes from the
  sealed audit change that created the rule; a rule written by hand or before the audit existed shows "—", and only the
  first 10 000 policy changes of a scope are searched (the page then says the times are partial). People are shown as
  issuer/subject: Core keeps no display names.

## Installation moved

A project folder moved away while the runtime service runs is reported, not re-created (beta.2.2). The service's
background passes (cancellation, model-call cancellation, reconciliation and its passes, Run progression, the delivery
queue, the daily backup, the toolchain refresh and worker image acquisition) create no identity and no folder at the old
path. This also holds when the folder moves while a step of a pass is already running (a reservation, a task, an
evaluation, a delivery, a recovery decision, a backup that has already chosen its set, an image acquisition recording its
state) and for a backup or refresh pass that starts after the move, also when the global settings turn it on. Each pass
or step stops with a typed refusal (for example `PROJECT_IDENTITY_UNAVAILABLE`) until the service is started again from
the new folder. The service output prints it for cancellation, reconciliation, Run
progression, the daily backup and the toolchain refresh; the model-call cancellation and delivery queue passes refuse
without a printed line. These
passes publish no missing installation identity and carry out no pending binding change, and neither does the service
start: it opens the project identity for writing but only reads the installation identity. Only a permitted foreground
write completes either one: `deckent init`, or a terminal or client request that writes to the project's scope (the
scoped-request write path). When the machine evidence a binding change needs is missing, that write is not promised to succeed either.
*Limit:* folders that an external program started by a step creates on its own (for example Git while it prepares a
task workspace, or Docker during an image build) can still appear at the old path if the folder moves at that moment;
Deckent's own writers never create them.

Beta.2 also reads attachment v2 and registration v3 (including lineage) without repairing them. L2 locations require the same root, inode and filesystem identity; a missing producer never falls back to the device number. After rollback, revoke, detach and unregister remain available on v3 records, preserving their version and other fields. Attaching a new project, relocation (`--relocate`), re-registering after unregister, restoring a revoked project, changing model leases (including a lease-only revoke), tier-`all` uninstall in an attached folder and shared backup restore are refused with `PROJECT_ATTACHMENT_NEWER_RECORD`; use the newer version for these steps. A half-reconciled local reference still refuses with `PROJECT_ATTACHMENT_DENIED`. Stop all newer-version processes before rolling back. A disk renumbering still requires the person for a source with attached folders in beta.2; in beta.2.1 an authorized write reconciles a supported device-only change at such a source, while repeated-target repair and installer replay across a reconciled target remain open. The existing legacy v1/v2 size limit is unchanged: a near-cap record can still refuse revoke/detach (+1 byte per active state) or unregister (+24 bytes for an absent member).

beta.2 is the reader release (R): the existing device-number rule and F1 interruption remain unchanged. It can read the machine-strength binding v3 prepared for beta.2.1 (R+1), comparing the persistent filesystem identity only where its producer is proven (Linux ext4). beta.2 never writes v3. After rolling back from R+1, a matching v3 record is read without rewriting it; `init identity --keep/--new` refuses it with `INSTALLATION_IDENTITY_NEWER_BINDING`. Use the newer version or restore the older identity record from backup. Doctor reports filesystem identity availability; it does not enable the new writer.

From beta.2.3 a restart that only renumbers the disk stops nothing while the binding has machine strength and the machine digest,
canonical root and inode are the same. Reads go on, a service starts, and the next authorized write in the installation's own scope
records the new number and the audit row. A source with attached projects records its own number and the registration together; attached
projects go on as well. *Limits:* an attached project on another disk than its source still needs `deckent terminal attach --relocate`
when that disk is renumbered. A project's own vault follows its own record, as described below. A source registration that knows the disk's own identity (ext4)
also stops when it finds another disk. A weak binding, another machine, root or inode still stops. The next paragraphs describe beta.2.

On WSL, restarting can attach distro disks in a different order. The installation binding records the disk device
number, so this can stop commands with `INSTALLATION_IDENTITY_RELOCATED` even when the project has not moved.
In an unattached project that is not the registered source, `deckent init identity --keep` updates the binding.
In beta.2, `--keep` accepts a machine-strength device-only change for every caller, including scripts and
AI-marked callers, without a witness or policy read. The machine digest, canonical root and inode must stay equal;
only device differs. Binding v1 is machine strength; v2 must explicitly be machine strength. Weak bindings,
a missing binding, another root/inode/digest or unsupported capture are moved-class evidence. A newer v3 binding
keeps its existing refusal. Bind and strengthen transitions stay automatic.

A moved or copied installation needs the person at a terminal or a direct, explicit rule in the policy file.
The rule must name the caller (issuer and subject), action `rebind`, resource kind `installation`, an ids array
containing `moved`, effect `allow` and `scopes: "all"`. Wildcards, scoped-only and role-derived permissions do
not grant this. Any matching deny, restriction or require-approval rule, including wildcard and role-derived
refusals at any scope, closes the rule path. Policy is loaded with its existing ownership/mode/link guards,
without scope membership or ledger access. No template or default opens the rule; beta.2 has no managed writer.
A failed passive terminal witness falls through to that rule, then the static macOS plain-project exception;
there is no new prompt. The writer repeats classification with a fresh capture under its lock.
CLI JSON adds `class` and `basis` as output siblings only (`class: null` for bind/strengthen); the durable
`lastResolution` format is unchanged. `--new` stays open to every caller.

In the registered source project, both `deckent init identity --keep` and `--new` are refused with
`PROJECT_ATTACHMENT_SOURCE_REGISTERED`, with separate English/Turkish explanations instead of the raw `UNKNOWN` error.
Nothing is changed. Creating a new identity would break the project references; `--keep` cannot yet reconcile them.
An attachment refused because its source cannot be verified names the registered source folder locally.
When the source has **no attached project** (none active or pending), run these commands in that folder, in this order:

```sh
deckent terminal attach --unregister --apply
deckent init identity --keep
```

The source project then works again. To attach other folders to it, register it again with
`deckent terminal attach --register --scope <sourceScope> --apply`; this writes a new registration.

When the source **has attached projects**, the first command is refused with `PROJECT_ATTACHMENT_SOURCE_REGISTERED` until
each one is detached (`deckent terminal attach --detach <projectId> --apply`). That path has not been confirmed for a moved
installation; beta.2 may offer no way out there short of restoring a backup. The guard stays as it is. In beta.2.1
a genuine move can keep the source through the witnessed relocation below; beta.2 does not repair registered-source recovery.


### Beta.2.1 binding writer

An authorized scoped write can upgrade a matching retained binding when the capture includes both machine and verified filesystem identity. The installation ID is preserved. A refused scoped write keeps the identity bytes and creates no first copy. The first compatible record is retained as `identity.pre-v3.json` beside `identity.json`. Ordinary backup and restore carry both files. Deeper rollback requires the writer-capable release, a stopped plain installation, verified current and first-copy digests, and evidence that the selected older reader accepts the retained record. Managed replacement requires the same installation ID in both files. A `--new` copy cannot restore its predecessor's ID.

A witnessed `deckent terminal attach --relocate --scope <sourceScope> --apply` keeps the registered source ID after a genuine move. Authorized source writes can also reconcile supported device-only changes. A later attachment uses the reconciled source. A crash between publication of registration and identity can leave the source unavailable on beta.2. On that half-written state, beta.2 refuses `--keep` at the registered source and `--relocate` on the v3 registration. Return to beta.2.1 for recovery against the fresh source evidence. A witnessed move interrupted at the same point can be retried through the witnessed relocation command once the old root is proved absent.

Repeated-target repair and installer replay across a reconciled target remain separate work. The beta.2 binary switch and installed recovery walks require release acceptance.

**Protected moves on a one-step return to beta.2.3.** Only beta.2.4 writes the new controls.
For a protected move, `deckent init identity --keep` needs a terminal witness or both the explicit
policy rule and a current private permission on the designated target. A copied folder or backup
does not carry that permission. The plain macOS exception does not apply. If automation stops,
the permission file is located at `~/.deckent-rebind/<installationId>.json` in the target OS account's
home directory. If the permission is current for this account and machine but the target differs,
the message and JSON `params.dataRoot` show the data folder named in the permission. Confirm the target
project folder before continuing. In the default layout, `.deckent` is directly inside the project,
but even a path like `/data/sales/.deckent` can be a custom data folder for `/work/app`.
If the file is missing (`params.permission` is `missing`), confirm where you moved the project. A copy alone cannot identify the target.
Only if the original is no longer in use, open a supported local terminal in the target project
folder and run `deckent init identity --keep` yourself without automation. For missing or inconsistent controls or
a new identity, use beta.2.4 and preserve both records. Device-only repairs and registered source
guards are unchanged. Same-account edits and whole-machine rollback remain outside this protection.
Fixture checks leave a real beta.2.4 writer rollback unverified. Do not roll these records back to beta.2.2.

Beta.2 rebinding limits for legacy installations (owner answers 79/81/82/88/89/92/93/94):

- Any copy retaining machine id (including a configured identity file), path and root inode passes as device-only:
  whole-disk clones, VM/WSL/container images on another computer, volume snapshots/clones and a folder that is a
  mount point with a constant root inode. A same-machine snapshot rollback also restores revoked policy grants.
- The moved rule travels in the policy file: a copy carrying it accepts itself; a same-account process can write it.
- An unmarked same-account agent with its own terminal passes the person witness. Both that agent and a person are
  durably recorded as the same OS account plus time. The beta.2.3 audit record adds the class, admission basis and applicable rule id.
- On macOS without a witness producer only a plain project has witness-less moved rebinding, including AI callers.
  Plain means no attachment reference, no sharedRegistrationId, and no per-user registration naming this installation
  or folder (source or entry), including unregistered history. An unrelated source for the same user does not block it.
  A previously shared project cannot use this exception; the explicit rule applies where existing attachment guards permit identity rebinding,
  but moved source reconciliation still needs a witness unavailable on macOS.
- `init identity --new` stays open to every caller. A same-host copy with a new identity runs under copied policy
  grants; vault and model use do not carry over.
- Without a machine id (many containers), a weak binding always needs the person or the rule after device changes.
- Same-account processes can directly rewrite identity.json or policy.json. Rolling back to an older build removes
  the gate. A rule names a principal whose issuer is the host name; changing pod host names may break it [not verified].
- At its recorded folder a registered source still refuses `init identity --keep`; device-only source repair is a
  separate card. Moved/copied to another folder it is moved: the person or the in-file rule rebinds the identity,
  leaving attachment records unreconciled until `deckent terminal attach --relocate`.
- A policy deny stops neither device-only repair nor the person at a terminal: organization policy cannot narrow
  rebinding in beta.2, and role-based permissions cannot grant it.

From beta.2.3 the record of a project vault names the computer it was written on, as the same keyed digest that the installation identity uses, and the
disk's own identity where deckent can read it (ext4). When only the disk device number differs, the vault opens without a question if that computer is
proven now, the known disk is the same one and the project is still in its recorded folder (linked Git worktrees count as their main one); reading never changes the record. This holds for the data folder and the Git repository, each by itself.
- A vault from an earlier version gets this record with its first allowed key or permission change, while the device number is still the recorded one.
- If such a vault has already closed (`SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE`), a person runs `deckent secret handover --scope <scope>` in the project's own folder,
  at their own terminal, and confirms one card. It says that the computer cannot be proven and what is bound again. AI, pipes, `--json` and `--yes` cannot confirm it.
- Without a machine identity (some containers) nothing can be recorded, so the vault closes and asks for that card after every renumbering. Give the container
  a machine identity (`installation.machineIdentity.source`) to avoid it. There the installation itself can stop first (`INSTALLATION_IDENTITY_RELOCATED`); then `deckent init identity --keep` comes before the card.
- A vault whose record names another computer or disk gets no card when the device number differs. Use it on its own computer and disk. This happens when a disk or its
  image moves to another computer and everything keeps its path. If the project came there for good, move it together with its data folder to another path. In the new folder keep the identity
  (`deckent init identity --keep`, or `deckent terminal attach --relocate --scope <scope> --apply` for an installation that serves other projects or was set up with `deckent init policy`),
  then a person runs `deckent secret handover --scope <scope>` at their own terminal and confirms the card. The keys and grants come along. If no other project is attached to
  this installation, you can start with an empty vault instead: run `deckent init identity --new` in the new folder in place of these steps and store the keys again. In the old place that
  command is refused once the identity was kept. Never run it in a moved source that serves other projects: deckent does not refuse it there, and those projects lose their source. Projects attached to a moved source stay attached; rename the source's folders, do not copy them. An attached project itself cannot change its path. Stop deckent, rename its
  data folder (`.deckent`), put a copy in its place (`cp -a`), and run only the handover there. Delete the renamed folder after the keys open.
- *Rollback:* an earlier version cannot open a vault with the new record. It reports `SECRET_PROJECT_VAULT_OWNERSHIP_LOST` and advises `deckent init identity --new`;
  do not follow that advice, as it leaves the vault behind. Return to beta.2.3 or later and the vault opens again.
- The same message at the project's recorded place means that the ownership record inside the vault folder is missing or damaged. There `deckent init identity --new` is refused and
  changes nothing, and this version has no command that repairs the record. Keep the vault folder: its keys are still in it.

A missing owner path or another inode keeps the existing handover rules. This does not repair the personal secret store
or renew project trust.

### Personal store and data restores

Check the selected store with `deckent secret store --list`. Adoption applies to the selected encrypted store.
Switching to the encrypted store asks for the same decision before anything moves.
On a fresh installation, confirm the first write in your terminal. If the environment store is selected instead,
supply the key in the service environment. Deckent cannot write keys to that store.
The store folders must be private directories (0700). Their parents must belong to you or root and exclude group and other writes.

On upgrade with a selected encrypted store on Linux, open `/provider` or run `deckent secret store adopt --scope <scope>`
from a person's terminal. Check the installation, company, scope and path. Cancel if the origin is uncertain.
An administrator with store-switch permission can also review this before the first main key or subscription.
A new installation needs an exclusively reserved directory. An existing empty folder cannot prove first use.
The check covers Deckent's project, bootstrap, global and data trees, including scheduled backup and restore locations.
Deckent cannot discover external copies of the entire account.
Keep the private `.deckent-trust` folder in the OS account's home outside installation copies, data backups and restores.
Do not remove or replace it on repair, uninstall or downgrade. The check keeps the shared encrypted file closed
when separation or the current record cannot be verified. This can stop other keys, chat, settings and scheduled backups.
If the required backup cannot run, stop before upgrading. Ask the administrator to check the original disk, account,
permissions and record. Signing in again cannot repair the store.

On upgrade, a person must accept the existing store as current once. Check its origin first. An earlier rollback
at that point and a whole-machine image restored with its trust record cannot be detected. Stop all newer processes
before returning to beta.2.2. It lacks this check. Changes made there can prevent the next upgrade from opening the file; see [Upgrading from beta.2.2](#upgrading-from-beta22).

This decision also works while the ledger still waits for its upgrade, so a backup required before the upgrade can read its passphrase.
The audit record stays in the signed machine record until the service has upgraded the ledger. It then moves there once.
If that backup has no saved passphrase, the refused start names the commands. `deckent secret set BACKUP_PASSPHRASE --main` works
before the upgrade, in your own terminal and with the encrypted store. From another store, move to the encrypted store first.

If the encrypted store is selected but was never written, the same command offers to start it empty. Cancel if you saved keys
before, and restore the encrypted file and its key from your backup first. The offer needs a location without a store file, key,
sign-in binding, installation receipt or machine record. If only some of them are missing, the store stays closed.

The trust record is not part of any Deckent backup. If `.deckent-trust` is deleted or the store files change, the store stays closed and
adoption is refused; moving the complete account is described below. **On a new server that is restored from a Deckent backup alone, every key must be
entered again.** Restore the original files and record together if you can. Otherwise run `deckent secret store start-empty --scope <scope>` in your own terminal. It renames the old
file, key and sign-in binding with a `.set-aside` suffix, never opens them again, and starts an empty store. Enter every key
again and sign in to subscriptions again. Keep a separate safe copy of your provider keys. The decision enters the audit log.
The command refuses a store that opens and one that adoption or joining can still open. It also refuses while the files match the signed
record and the folder of another listed installation exists, whatever this installation sees of the machine. The message names that folder.
It sets a shared store aside when the files are damaged, or when no other listed folder exists. Each other installation must then join the new store.

Several installations of one operating system account can use the same encrypted store. The first one adopts it. Each further one,
a reinstalled one and one whose folder moved join it with the same `deckent secret store adopt --scope <scope>` command. The card names
the installations that already use the store. After joining, all of them read, change and delete every key. Joining changes no key,
and is possible only while the files match the signed record exactly. The record lists at most 16 installations. When it is full, joining
replaces the first one whose folder no longer exists. If that folder returns, for example from an unmounted disk, it joins again.
A subscription sign-in stays with the project or installation that made it. Another one, including a reinstalled one, cannot use it. It never
stops the adoption of the other keys. If its place no longer matches, disconnect it and sign in again there.

The store needs a machine identity: `/etc/machine-id`, or the file named in `installation.machineIdentity.source` where the computer has none.
Without either, the shared encrypted store stays closed. This is a change from beta.2.2, which opened the store without a machine identity.
It mostly affects containers, whose images often have no `/etc/machine-id` or an empty one. To open the store there, keep one identity file
on a persistent volume, name it in `installation.machineIdentity.source`, run `deckent init identity --keep`, then `deckent secret store adopt --scope <scope>`.
A file that is created anew with each container gives a new identity each time and closes the store again. Keep the installation folder, the global folder
and the account's home, which holds `.deckent-trust`, on persistent volumes too. Without that record a new container finds the store closed.
Without a persistent identity file, use the environment store and supply the keys in the service environment.

**Disks.** The installation folder, the global folder and the account's home can lie on any disk of this computer. Three cases differ:
- *Recognized:* ext4, mounted from its root, on a SATA, PCIe NVMe or Hyper-V/WSL disk. Deckent checks the identity of the filesystem on every access.
- *Not recognized:* for example btrfs, xfs, virtio disks of virtual machines and cloud servers, SD cards, USB and Xen disks, image files, container layers (overlay),
  Docker volumes and bind mounts. The adoption card says so, and one confirmation of a person in a terminal opens the store. AI, MCP and pipes cannot confirm it.
  Deckent then cannot tell whether the disk is remote and might not notice a disk replaced by a copy. On filesystems other than ext4, xfs and btrfs
  it also does not check the inode numbers of the folders. The machine identity, the signed record and the refusal of old, changed or half-written files stay the same.
  `deckent doctor` keeps showing the weaker check. A cloud disk that looks like a local one cannot be told apart from it.
- *Remote or shared:* NFS, SMB/CIFS, 9p (including `/mnt/c` in WSL), FUSE, virtiofs, VirtualBox and VMware folders, Ceph and other cluster filesystems, and iSCSI, RBD, NBD, DRBD,
  Fibre Channel and NVMe over a network. The store never opens there, and no confirmation changes that. FUSE is refused even where it shows a local disk, such as NTFS.
  beta.2.2 did not check this. Before the upgrade, move the folders to a disk of this computer or switch to the environment store. A container cannot always see
  that a volume comes from a network; then the disk counts as not recognized.

If a recognized disk is not recognized any more, for example after a move to a virtio disk, the store closes until a person confirms the same card again.
Each installation confirms this for its own folder. The keys stay, and changed files are still refused. A setup without a person's confirmation never opens a store on such a disk: the first key asks.
On btrfs and in containers a restart can give the disk another device number. Neither the store nor the installation's own identity depends on it, so nobody has to do anything for them. A project's own vault opens as well when its record names this computer; an earlier vault may ask for one card. One exception: an installation set up with `deckent init policy` alone records no language in the global folder. If that folder gets another device number, deckent asks you to approve it once (`deckent terminal attach --register --scope <scope> --apply`, at a terminal). Commands keep running meanwhile.
The rules for btrfs, xfs and virtio were checked with test disks, simulated disk data and containers, not on a real computer or cloud server that runs on them.
ChatGPT sign-in keeps its own stricter rule, which it already had in beta.2.2: it works only on a disk of this computer that deckent recognizes, and the card above does not change that.

Name the same file in every installation of the account. With a different file, or when `/etc/machine-id` appears, changes or cannot be read,
the store looks like one from another computer and stays closed. With a different file, name the file of the installation in the message,
run `deckent init identity --keep`, then the adoption command. Otherwise restore the earlier `/etc/machine-id` state.

**Moving to another computer, disk or global folder.** The new computer needs the same computer name as the old one. Stop deckent on the old computer. Copy the installation folders, the global folder and `.deckent-trust`
from the home folder together, each to the same path (the global folder may get another path), with their owner and modes. On the new computer run
`deckent secret store adopt --scope <scope>` in your own terminal. One card keeps the installation's identity and moves the store with every key; if you ran
`deckent init identity --keep` before, the card is about the store alone. It needs both the right to keep the identity and the policy permission to change the store. AI, MCP, pipes and
`--yes` cannot confirm it. Every other installation then runs the same command once and joins. The card names the former place as far as the records keep it. The audit log says who moved the store, when, and from which place to which (as digests).
If the move stops halfway, run the command again. Then:
- If the old copy stays on another computer, shut that computer down. deckent cannot tell a move from a copy, and the old copy still opens its store. Renew the provider keys if you are in doubt.
- Sign in to ChatGPT again. A project with its own vault takes it along with `deckent secret handover`, as before. If that is refused with `SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE`, follow the way out described above; a project that is attached to another installation keeps its path.
- With attached projects keep this order: `deckent terminal attach --relocate --scope <scope> --apply` in each attached project, then the adoption command in the source, whose one card
  also updates the source's registration. Before every attached project is relocated the source refuses.
  This also works after an earlier move or restart, and when the source ran `--relocate` first: one command and one card for each project. Its keys and its model permission stay.
  The card is about the folder and the records as they are at that moment. If either changes meanwhile, the command stops with `PROJECT_ATTACHMENT_CHANGED`; run it again.
  Right after an update, while a project's records still wait for the service's upgrade, this works too.
  *Limit:* those records cannot take the move's audit entry yet. The command warns once that the audit record is incomplete, and the entry is not added later.
  A project whose records still have the older format gets no audit entry for `--relocate` either, and no warning.
  *Limits:* the project must be at the same path; at another one the refusal names the recorded path. Only you in your own terminal can approve new files; the repair without a person
  still takes only a new device number of the same folder. deckent cannot tell a move from a copy at the same path.
  A model permission withdrawn with `terminal attach --lease-revoke` comes back with the `--restore` command that `terminal attach --preview --scope <scope>` shows. A connection
  withdrawn with `--revoke` or `--detach` cannot be restored in this version once the source's registration was reconciled.

Only files that match the signed record exactly can move. Changed, older or partly copied files, another key and an unfinished write are refused; finish the write by opening the store once
on the old computer. deckent cannot see that a newer complete copy exists elsewhere. A global folder with another path is found through the installation's own receipt; without it the move is
not offered. *Limit:* the global folder cannot go back to a former path once its keys changed at the new one: the trust record that stayed there is preferred, and the move stops.
*Limit:* the audit row of a move records the person's decision before the store is moved; it does not prove that the move finished.

If you moved nothing, correct `/etc/machine-id` or `installation.machineIdentity.source` instead: a move closes the store for all other installations until they join.

**Containers and several servers.** The encrypted store belongs to one computer. When containers are replaced or several servers run the same work, keep the keys in an external source and
give them to deckent through the environment store, or through a read-only helper of your own that sets the service's environment. deckent has no ready connector for a vault product.

The record names the folder itself, not the way its path is written: a trailing `/` and a symbolic link above the global folder open the same store.
As in beta.2.2, the global folder must not itself be a symbolic link, and with a link above it the installer, `deckent init identity`, attached projects
and ChatGPT sign-in refuse the path; name the physical folder in `DECKENT_GLOBAL_HOME` there. While a first setup's global folder waits for
approval and the folder is a link, `terminal attach --register` is refused (`INSTALLATION_FILE_UNSAFE`); set `DECKENT_GLOBAL_HOME` to the physical folder. While the service runs on another global folder, every store decision is refused before
anything is written; the service is asked again after the person confirms, last right before the decision is recorded. One that starts in the moment after that is not seen. An older service, or one that does not answer, cannot name its folder: setting a key
or moving the store is still refused then, but `adopt`, `start-empty` and a subscription sign-in go on. Stop or update that service first when it may use
another global folder. A service that accepts the connection but never answers also uses up the card's time (one minute by default). `adopt`, `start-empty` and a subscription sign-in
can then expire although you confirmed, and another key command can answer `SECRET_STORE_BUSY`. Stop that service and run the command again. The first installation (`deckent init policy --apply`) prepares its new record without checking that the global folder was exchanged
while the command ran. If the store then stays closed, no key is lost, and the message names the next command.

The decision belongs to the installation: all its scopes and its attached projects use the store after one decision,
and policy still decides which scope may read, set or delete a key. After an upgrade, start the service of the
source installation first (`deckent runtime restart` in its folder). Until its ledger is upgraded, its attached projects stay stopped. To keep keys apart, use the project
vault: `deckent secret set <NAME> --project --scope <scope>`.

If an upgrade stops after the machine record is signed but before the installation receipt is written,
run the same adoption command again. Confirm only the same installation, scope and store. A changed store or an
unrelated record cannot authorize a new adoption. `start-empty` remains available. If only the receipt is missing or damaged
and the store still matches its record, the same command confirms it again and keeps the keys.

If the computer or the process stops while a key is being set or deleted, the store goes on with the old or the new content, whichever is complete.
The old content is accepted only while the signed record still holds that write as unfinished, and only if it is exactly the content before it. Any other older copy is refused.

If `start-empty` itself stops, run it again: it continues from the folder it left, and waiting audit records move with it.
A record whose signature is valid but whose place does not match gives only its audit records, never its trust. Records without
a valid signature stay in the set-aside folder, and the card says so. A record or store file that cannot be read closes the store
as unreadable and moves nothing. Correct the permissions or the disk, then repeat the command.
While a ledger waits for its upgrade, every decision waits unchanged in the machine record until the service moves it into the ledger.
The record holds at most 256 refusals of all projects together. Further refusals are still refused, but not recorded until a service
start makes room. Other permitted changes have their own limit of 64 and stop with the next step when it is reached. Adoption, `start-empty`, the move to the encrypted store and saving the backup passphrase have no count limit. The
record file may grow to 64 MiB. At that size these recovery commands stop too, because their decision could not be recorded. A project
whose service can still start makes room. A project that must first correct its backup passphrase cannot.

Stop all Deckent writers before restoring files. The encrypted writer rechecks the original directory and
file immediately before replacement. Another program outside Deckent's lock can still replace a path between
that final check and the operating system's rename. The check and rename are separate operations. A conflicting
restore can be lost in that interval. If a pending write cannot be verified, keep the original files and
machine record together and ask the administrator to inspect the interrupted operation.

### Rebinding audit reader and rollback

Beta.2.3 writes `installation-rebind` v1. The beta.2, beta.2.1 and beta.2.2 readers can verify these records, except the
row of an attached project's move that a person approved: only beta.2.3 or newer accepts it. beta.2.2 refuses to open the newer ledger at all.
Use `deckent audit list --scope S` and `deckent audit show N --scope S` with audit inspection access. Each scope registered to the
company in the ledger receives its own sealed copy, up to `audit.maxScopes`. Missing policy, key, scope or write access can leave
gaps. The warning does not stop the repair. Check the source and access before acting. Never repeat a repair just to fill a gap.
Doctor can flag a last resolution newer than the recorded source history in the configured scope. Automatic repair may leave
that timestamp unchanged. An intent alone proves only that work started. An uncertain outcome requires inspection.
Source success covers only the source. For a device change, the source audit list and details show a snapshot of active
projects still recorded on earlier devices. A folder move without device history records no count. This does not mean zero.
Once the installation lists the folder, `terminal attach --preview` no longer offers a second attachment.
A pending attachment needs the original command. For an active entry, check the connection with `deckent doctor`.
After moving a registered source, run `deckent terminal attach --relocate --scope <id> --apply` in the attached folder
with its own scope. The CLI checks that scope before asking for confirmation and checks it again before writing.
A matching project needs no update and produces no target event. After a device change, run `deckent doctor`
in the registered source to see each mismatched folder and its quoted project scope. Use the suggested command
only after checking the folder and confirming that only the device number changed.
If you also moved the attached project, the v3 registration cannot follow a changed project path
(`PROJECT_ATTACHMENT_TARGET_MOVED`). The local CLI shows the original path from the active registration.
Use the original folder if it still exists. Otherwise move the original project
back to its registered path without overwriting files, run `deckent doctor` there and check the connection as above.
A supported device change uses the
same scoped repair as other authorized writes. A missing per-project (target) record cannot be detected after a restart. The
binding identities are opaque and are not resolved by this reader. A rollback to beta.1.2 fails the whole audit
page with `AUDIT_INTEGRITY`; never prune these records. A policy rule id appears in the audit trail as written
in the policy file, as in every other audit record; do not put private text in rule ids.

## Recovery and upgrades

- **A restore that cannot prove the project recovers data only (beta.2.3).** A set taken before the project identity
  existed restores into an empty target, but configured external writes stay stopped there, also after restarts and new
  backups. A set never replaces a target that holds another project, even with the same installation ID and a confirmed
  target (`BACKUP_TARGET_IDENTITY_MISMATCH`); choose a separate empty target. Keeping the installation ID is for replacing
  the original only: a parallel copy needs `deckent init identity --new`, and inherited open work must be reconciled on
  the original first. Two byte-identical copies remain indistinguishable (decision 78): never run both.
- **Before switching from beta.2.1 to beta.2, withdraw reusable package allowances while on beta.2.1.**
  From each affected project with the approved work target and profile selected, run these commands with
  the affected scope and task kind. Complete the withdrawal card and repeat for each allowance.

  ```sh
  deckent config get toolchains.packageAllowances --json
  deckent coding template --withdraw-dependencies --kind <kind> --scope <id>
  deckent config get toolchains.packageAllowances --json
  ```

  The last withdrawal removes `toolchains.packageAllowances` from the managed project setting. Verify that the
  setting is absent before switching binaries. For an exact retry of withdrawal, pass the same UUID with
  `--command-id <uuid>`. If a setting remains or the original target or profile cannot be selected, keep beta.2.1
  while resolving the cleanup. beta.2 refuses the new setting on load. After cleanup, the open Run and
  historical evidence remain, and beta.2 refuses execution of the package-bearing Attempt.

- **Before rolling back from beta.2 to beta.1.2, remove the paid-usage key while still on beta.2.** In each project where you set it, run:

  ```sh
  deckent config unset models.headless.paidExtraUsage --scope <id>
  ```

  If you set it globally, also run `deckent config unset models.headless.paidExtraUsage --global --scope <id>`.
  Use your installed scope id and complete any required approval before switching. `unset` removes the key from that
  authored layer; setting it to its default (`"continue"`) leaves the key present. beta.1.2 rejects the key and does not run
  until it is removed from every config layer that supplies it. This rollback step is needed even though the ledger remains
  v75 and the runtime protocol remains v31.
- **A command that is killed while it takes the configuration lock can block settings for ten minutes.** Until then, changes stop with
  `CONFIG_WRITE_LOCKED`; afterwards deckent clears the lock itself. *Workaround:* wait, then run the command again. Do not delete the lock by hand.
- **Upgrade in order: beta.2 → beta.2.1 → beta.2.2 → beta.2.3, without skipping a release.** beta.2 is the reader release; it creates none
  of the new-format binding, attachment, audit or native-call observation records. Those writers come in beta.2.1, except plan-usage v2 for model calls,
  which beta.2.2 writes, and the rebinding audit record, which beta.2.3 writes. The paid-usage config key and the narrow revocation edits to existing new-format records are explicit exceptions.
  beta.2.1 does not read the records of the personal secret store's second wave, of delegation that does not travel with a copy or of
  control of `init identity --new` (an earlier text said it did): their readers come in beta.2.3 with their designs, and their writers
  in beta.2.4. beta.2.2 rolls back only to beta.2.1. beta.2 cannot enforce this release order.
- **If you later roll back from beta.2.1 to beta.2, stop every beta.2.1 process first** (terminals, MCP servers and the runtime
  service). New-format records stay readable, and cancel/revoke, detach and unregister still work. The refused changes are
  listed under “Installation moved”; they need beta.2.1 again. Shared beta.2.1 backups cannot be restored on beta.2; an older
  shared backup is also refused if the current registration is v3. An uninstall begun on beta.2.1 with its last step pending
  keeps its hold. A crash between the registration and identity writes can leave the installation unusable on beta.2 until
  beta.2.1 returns; a half-reconciled attached folder refuses with `PROJECT_ATTACHMENT_DENIED`. Re-running
  `deckent init policy --scope <id> --apply` in an attached folder whose first publication completed with a valid
  shared-registration configuration is refused with `INSTALLATION_PUBLICATION_CONFLICT` (exit 78) on beta.2 and on beta.2.1 alike;
  an interrupted publication can report another error. The attached folder's route is `deckent terminal attach`; applying the
  attachment can also be refused on a target whose disk number was repaired, even where its preview succeeds.
  Going further back to beta.1.2 makes every invocation recorded
  with plan-usage v2 fail on read with `MODEL_INVOCATION_CORRUPT`, whole audit pages with the new subjects fail with
  `AUDIT_INTEGRITY`, and worker transcripts containing `cli.observation` fail as a whole. Never prune the new audit records.
- **The setup wizard's execution-permission preview can leave SQLite sidecar files.** Its own scoped read opens the source and target
  ledgers; beside a cleanly closed ledger it can leave `ledger.db-shm` and an empty `ledger.db-wal`. This is the preview's read, not
  the first-publication witness (which reads a private copy), and it changes no record.

- **A configuration without Docker settings cannot be read by an older build (alpha.63, R8b).** Once `execution` holds only `git`, a build
  before alpha.63 refuses the config with its strict schema and does not open. *Workaround:* to go back, restore the pre-upgrade backup.
- **After the alpha.56.1 upgrade, a personal MCP server whose entry names a main-vault key (`$DECK:NAME`) needs that key granted to each
  project** (KER-17, 2026-10-28): the key is now used under the same project grant as a provider key, so the server does not start in a
  project without it and the turn says which key. *Workaround:* `deckent doctor` lists each such key with its command; run
  `deckent secret grant NAME --scope <id>` once per project at your own terminal (a card; AI sessions cannot answer it).
- **A local model connected before alpha.56.1 has no tool-call declaration, so the terminal offers it no file tools** (AYSE-16,
  2026-10-28): the connect step now asks a keyless local server once whether it accepts a tool call and declares it. *Workaround:*
  reconnect the server once in `deckent` → /provider (the same address); a vLLM started without `--enable-auto-tool-choice
  --tool-call-parser <parser>` stays without tools, and the terminal says so.
- **First work is separate from setup (owner 2026-11-02).** With a connected chat model the post-setup welcome offers a project
  description, a scan for suggested configuration when files exist, or a typed first task. Suggestions use ordinary chat and create
  no new write authority. Typing or pasting on this welcome closes it as Later and preserves the input in the chat line;
  every onboarding card ignores arrows and Enter for a short registry-defined guard (initially 500 ms) after it is drawn.
  Esc still means Later. Permission and security cards stay open on typing and keep their authority and confirmation rules.
  This is targeted author evidence; native-platform and assembled-release acceptance remain open.
  Without a model, connect one with `/provider`; unsent messages stay as drafts. Subscription and local
  connections need no setup budget; metered API calls keep their budget and spending rules. A `/do` refused solely because nothing
  is set up can run directly in the terminal when the host's policy, profile and pool-pause checks permit it. Changes go straight to
  the folder, without background delivery or rollback; normal sandbox, mode and tool approvals remain. Other refusals keep their own
  next step. *Workaround:* set up `/setup` worker steps for background work. Detailed project self-configuration is still to be decided
  through use; assembled release acceptance remains open.
- **A step shown as `cancelled` may already have taken effect** (owner 2026-10-21: fix planned in beta). When a turn is cancelled
  (disconnect, explicit cancel, shutdown) after an approved tool call finished, the call is still reported `cancelled`; a write set
  stopped by the cancellation can be partly applied. The result text lists what was written. *Workaround:* before running a cancelled
  step again, check its result text and the files or records it targets; do not assume nothing happened.
- **Backup permissions cover the whole installation.** Create, verify and restore each require an all-scopes grant.
  An earlier grant for a single scope does not override a grant for all scopes.
  A denial or approval requirement in any scope blocks that operation even when started elsewhere. Backup cannot collect approvals.
- **Backup sets are not fully encrypted.** Only the authority key inside a set is encrypted with your passphrase; the ledger and
  the state archive are plain files. *Workaround:* store sets on encrypted storage and keep the passphrase apart.
- **A restore turns the backup schedule off,** and provider keys and the backup passphrase are not in the set. *Workaround:*
  after a restore, choose `backup.schedule` again and run `deckent secret set` for each key.
- **A restore needs the service stopped,** and the message does not name the command. *Workaround:* `deckent runtime shutdown`
  (on a terminal it asks on a card; elsewhere add `--reason <text>`; the long form with `--service`, `--instance`, `--command-id`
  and `--reason` also works), close open terminals, then run the restore again. On a terminal `deckent backup restore` checks this
  before asking for the passphrase.
- **`deckent backup` lists only the default recovery folder** (`state/backups/recovery`); sets made elsewhere with `--set` are not
  listed. "Last verified" comes only from this installation's sealed backup audit records for the same absolute set path, so a set
  verified under another spelling of its path shows "not on record". *Workaround:* name such a set with `--set`.
- **A relative backup path with `..` after a folder name (`disk/../set`) is refused** with a message that does not name this cause.
  Other relative paths start at the folder the command runs in. *Workaround:* use an absolute path.
- **You cannot go back to an older deckent after a ledger upgrade** without restoring the backup taken before the upgrade
  (newer ledger versions cannot be opened by older builds).
- **Rollback from alpha.64 to alpha.63.3 is unsupported.** Alpha.64 writes the new persisted fields; recovery uses forward fixes.
  Keep the pre-upgrade backup for data recovery; it does not make a release downgrade supported.
- **The daily backup schedule takes no backup right before a ledger upgrade.** `backup.schedule` holds one value (off, daily or
  before-upgrade), so with daily the upgrade starts without a fresh set and the way back is the newest daily set, up to about a
  day old. *Workaround:* before an upgrade run `deckent backup create --scope <id> --set <absolute path>` yourself, or choose
  before-upgrade instead of daily.
- **Downgrading from alpha.56 requires the pre-switch backup.** Alpha.55.1 refuses the v73 installation ledger before
  writing (`ATTEMPT_STORE_VERSION`); it cannot open the upgraded database. An existing Hub v1/v2/v3 store keeps an exclusive private pre-switch backup when it
  is upgraded to v4, which adds query indexes without rewriting records; a new v4 store has nothing to back up. Older Hub binaries refuse v4; restore the matching backup rather than lowering the schema version. A policy rollback removes only the content-equal v18 delta, leaving earlier v16/v17 grants and
  customized rows. *Workaround:* restore the matching pre-switch data and policy; switching a binary alone is insufficient.
- **A lost worker can keep its slot until custody is resolved.** Nervous and recovery start `off`; seed rules stay
  provisional until a person promotes a measured rule and grants its recovery action. Alpha.56 supplies
  `deckent policy recovery` and blind case review through `deckent recovery review`; its recovery shadow also consumes
  sealed would-stop records without actually stopping a worker. Shadow decisions can call the configured model and spend
  money; they apply no recovery effect. *Workaround:* inspect the Run's frozen mode and watch with `deckent monitor`;
  release still needs the required fence and termination proof. N1 scenario/owner acceptance remains open.

- **A worker has no network route of its own, and recovery relies on that.** Each worker container runs with no network; its one way
  out is the host gateway, which reaches only the hosts of the worker's model provider. Changes to outside systems (ERP, CRM, an HTTP
  target) are made by governed operations of a person or an approved agent. From alpha.56 each worker's dispatch record declares this,
  the worker starts only when Docker reports that network mode, and automatic recovery continues a lost worker only with that record;
  a lost worker started before alpha.56 has no such record and goes to a person (`isolation-unproven`). This covers the network only:
  a unix socket inside a read-only folder bound into the worker is not checked. *Workaround:* do not bind folders that hold another
  service's socket. Letting workers act on outside systems themselves is not offered yet.
- **Recovery is turned on only through your own exact policy cells.** Template v16 introduced the named person's
  require-approval recovery-action and Nervous-promotion cells; current template v20 retains them, v17's first-commit
  grant, v18's uninstall grants and v19's MCP actor tool rules, and adds v20's proposal rules. The recovery card refuses `RECOVERY_CELL_NOT_OWN` for role-derived, broad/shared or
  overlapping require-approval cells. Old installations change only through explicit upgrade; use the witnessed
  `deckent init policy --upgrade` path when the managed `deckent policy upgrade` path cannot add authority the caller lacks.
  Current rollback removes only the content-equal v20 delta, not historical v16–v19 grants; customized rows are kept
  and reported. Adding a Nervous/recovery rule or version still needs a template version and policy upgrade: this remains
  an OPEN owner issue, also after v17–v20. Measured-exit rechecks bind the policy revision, not later sealed measurements.
  Lost workers dispatched before alpha.56 have no isolation record; they go to a person and shadow measurement restarts.

- **Full clean-machine acceptance remains open.** The 2026-10-15/16 rehearsal stopped before the model/first-job chain.
  Alpha.56 later exercised packaged setup and chat surfaces with controlled inputs, but that does not prove a cold Docker
  image build, a real first commit and the whole `init` → `/do` → delivery journey without assistance.
  *Workaround:* follow the README first-job path and report what differs.

- **Restart recovery has not had an independent review** with a real container kill and service restart.
- **After an upgrade that sets `service.identity`, a running service needs one manual stop** (Ctrl+C on `deckent runtime serve`,
  or its idle stop) before `runtime restart` works: a service reads its identity only when it starts.
- **The service identity and the clock.** A rare window remains at first publication of the installation identity; a slow
  clock drift inside the tolerance is not detected; one overlay case where a stopped run reports `cancelled` is not reproduced.
- **A /do plan that is still waiting for approval from before this release, and that was waiting only because of a task-level
  approval rule, does not continue after the upgrade:** resubmitting it parks it (`APPROVAL_CONFLICT`). *Workaround:* start a new
  /do; the task approval is then asked once, just before the task runs. Installations without a `task` rule in their policy are not
  affected.
- **Service shutdown during chat.** On planned shutdown or SIGTERM, the service refuses new turns and waits up to
  `service.shutdownGraceMs` for active turns and tools. The service, chat and stop or restart command show the number of
  replies pending and the wait limit. During this wait you can still inspect and answer an active turn's open card under
  the usual checks. Other cards and new requests stay closed. At the deadline the service interrupts the remaining turns.
  Cleanup has a separate wait of the same length. After a crash the terminal may only know that the connection was lost. The open terminal keeps
  received text and tool results in the conversation. Disk persistence depends on `terminal.persistHistory` and the usual
  session limits. Undelivered output cannot be recovered. The terminal reconnects when the service returns.
  Press **y** to start a new turn from that conversation, even on a different build with a compatible protocol. The usual
  tools, permissions, policy and approval cards apply. The model sees completed results and may still repeat an action.
  A missing result after a tool starts, cancellation during execution or unverified cleanup can leave an effect unknown.
  An unanswered card, a call that never ran or a command that exited with a nonzero status alone does not. Check the
  target before approving a repeat. In any mode, the same tool and arguments require a decision while the interruption
  note remains in history without a later definite result for that call. Enter, n or Esc stops here.
  If the protocols differ, reopen the terminal with the installed version. The latest saved interrupted conversation
  offers continuation on opening. Use `/resume` to select an earlier one. Start the service yourself if autostart is off.
- **`runtime restart` waits for running work, but not without limit.** It starts the new service only after the old one has ended, for at most
  `2 × service.shutdownGraceMs + terminal.serviceStartTimeoutMs` (60 + 20 s by default, read from the current settings, while the old service
  keeps the grace it started with). When that runs out no service is started and the message says so. While the old service is still
  stopping, a new terminal or `run create` does not wait this way and can report that the service could not be started. In the terminal,
  Ctrl+C after confirming `/service-restart` does not end the wait: the restart goes on in the background. *Workaround:* run
  `deckent runtime restart` again; it waits for the same service.
- **Restart fingerprint.** `restart-exempt.json` lists members of restart sections that every request re-reads (`admission.registry`); changing them never reports a stale service. A member is added only after proving no start-time capture.
- **`runtime restart`, the terminal's `/service-restart`, `runtime shutdown` (unless `--force`), the MCP tool `shutdown_runtime_service` and the SDK client's `shutdownService` refuse a service that systemd runs only when systemd confirms it** (Linux): the service process's control group names a candidate `.service` unit, and the restart is refused, naming `systemctl [--user] restart <unit>` (a shutdown names `systemctl [--user] stop <unit>`), only when systemd reports that process as the unit's MainPID (`systemctl show -p MainPID`, 2 s bound; the target service process's environment is never read). A user unit is asked through the caller's `XDG_RUNTIME_DIR`, or `/run/user/<uid>` when a launcher cleared the environment (alpha.56.1). Without a reachable systemd bus, or with no answer, the check is off and the restart proceeds; a unit whose ExecStart wrapper does not `exec` the runtime is not detected. Other service managers and non-Linux hosts are not detected. The MCP and SDK refusals are new in the alpha.58 candidate; those callers have no `--force` override, and on those surfaces an unreadable service descriptor sends nothing. *Workaround:* restart a systemd-run service with `systemctl [--user] restart <unit>`. It starts again on the global folder its unit sets; if a request was refused because the folders differ, set `DECKENT_GLOBAL_HOME` in the unit first.
- **The local runtime socket's peer liveness witness** observes HUP/ERR/NVAL with one zero-duration `ppoll` that blocks catchable signals for the call: a handled signal such as SIGCHLD no longer reads as a disconnected client. A tool call that finished before a genuine turn cancellation is still reported `cancelled`; its result text carries the applied write set (the owner decision on a completeness flag or a new status is open).
- **MCP and terminal processes started before a switch to a new release keep running the previous build.** A switch replaces the
  installed build, but an MCP server or a `deckent` terminal that a client started earlier keeps the code it loaded until that client
  restarts it. *Workaround:* after a switch, restart the client (the Claude Code session, or close and reopen the terminal);
  `deckent runtime describe` shows which build the service runs.

- **Custom worker candidate lists need a review when upgrading to beta.2.3.** The Core lists changed version because the 5.6 models now
  come first and candidates name families: `light` 2 → 4, `standard` 3 → 5, `deep` 4 → 6. An installation overlay that replaces one of them still names the old
  version, so planning is refused with `WORK_CLASS_OVERRIDE_DENIED` until you update it. Nothing is overwritten for you. *Workaround:*
  inspect `admission.registry.workClasses` with `deckent config get admission.registry.workClasses`. Compare your restrictions with
  the new Core list. In the layer where you set it, name the Core version it replaces and give your list a higher version.
  For `standard`, use `"version": 6, "override": { "previousVersion": 5 }`.
- **A custom 5.6 role row can block commands after upgrade.** Core now has that row at version 1. Even an identical row without
  a version check conflicts. `deckent doctor` reports `MODEL_ROLE_OVERRIDE_DENIED`. Inspect `deckent config get model_roles --global --json`.
  To keep your restriction, add `"override": { "previousVersion": 1 }` and a higher row version. Write the complete corrected section
  with `deckent config set model_roles '<JSON>' --global --scope <id>`, preserving other rows. To use Core’s roles instead, remove
  only the redundant row with `deckent config unset model_roles.overlays.I.models.J --global --scope <id>`. Replace I and J with the
  zero-based overlay and model indexes. If several rows conflict, correct them together. Normal permissions and approvals apply.
- **A running service keeps the previous model lists after an upgrade.** After fixing any conflicts, run `deckent runtime restart`
  and check the running build with `deckent runtime describe` before starting new work.
- **Switching to alpha.55 and back needs care.** The ledger moves from v59 to v70 and alpha.54 cannot open it, so going back means
  restoring the backup taken right before the switch (with the daily schedule no fresh set is taken; run `deckent backup create`
  yourself). Before going back, also unset the settings alpha.54 does not know: `memoryAutomation`, `catalogEvolution`,
  `runRuntime.nervous`, `runRuntime.recovery`, `runRuntime.quotaRecovery.maxRewaits`, `model_roles`, `models.headless` and
  `brain_planner.quotaWait`. At the switch: a Brain whose model is not a frontier row of the model role registry is refused with
  `BRAIN_TIER_REFUSED` (check `deckent models roles`); a `brain_planner.selected` pinned to an older template keeps the Brain choosing
  worker models, so system assignment does not run; a WorkClass overlay written against a Core candidate list of version 1 is refused
  with `WORK_CLASS_OVERRIDE_DENIED` because those lists are version 2 now; the new identities (memory distiller and evaluator, recovery)
  get their rights only after the owner applies policy template v15. Runtime protocol v29 did not change.
- **Switching to alpha.54 and back needs care.** Codex worker profiles pinned before alpha.54 carry the old `none` evidence stamp and
  are refused with `WORKER_MODEL_BINDING_MISMATCH` when a Run is created or its budget is planned: finish the waiting Codex work before
  the switch and declare the Codex profiles again after it. Going back to alpha.53: unset `terminal.responseStyle` and
  `terminal.notify` (alpha.53 refuses a `terminal` section with keys it does not know); Codex profiles declared on alpha.54 carry the
  `client-reported` stamp, which alpha.53 refuses, and alpha.53 cannot read the `client-reported` and `client-reported-mismatch` model
  verdicts. Instruction trust keeps the same key, so it stays valid in both directions, and alpha.53 again reads the file from the
  folder. A `/rename` title is a separate file that alpha.53 ignores. Ledger v59 and runtime protocol v29 did not change.
- **Rolling back from alpha.53 to alpha.52 needs care.** Unset `execution.workerInstructions`; finish or release Cursor attempts (their
  clones are sparse); Codex and Cursor `disabled` kinds are refused by alpha.52; have an empty delivery queue at the switch (tickets
  are titled differently); the alpha.52 audit verify does not see the shadow store (it is outside the chain). If the Cursor catalog was
  registered for alpha.53 profiles, restore the backup. Ledger v59 and runtime protocol v29 did not change.

### Upgrading from beta.2.2

Do this in your own terminal. A project attached to another installation has its own ledger, so it needs its own backup and its own restart.
Without `--scope`, `backup create` offers the scope to choose; note it for a possible restore.

1. **Before the update**, in every project folder: `deckent backup create --scope <scope> --set <backup-folder>`. Give an absolute path to a separate folder outside the project for each. Remember the passphrase.
2. Install beta.2.3.
3. In the source project first, then in every attached project: `deckent runtime restart`. This upgrades that project's ledger.
4. Only in the source project, once, if the encrypted key store is selected: `deckent secret store adopt --scope <scope>`. Attached projects need no card of their own.

If `backup.schedule` is `before-upgrade` and the encrypted key store is selected, do step 4 before step 3: the required backup reads its passphrase
from that store, and until it is adopted the restart stops with `SECRET_STORE_TRUST_REQUIRED` and upgrades nothing.

**A beta.2.2 setup that was cut off.** Run `deckent init` again. If it answers `ATTEMPT_STORE_VERSION`, beta.2.2 had already written the ledger: open `deckent` once,
which starts the service and upgrades the ledger, leave it with `/exit`, then run `deckent init` again.
If it still refuses, beta.2.2 stopped before it wrote the identities: leave that folder untouched and set up deckent in a new, empty folder.

**Going back to beta.2.2.** Everything recorded after the backup is lost; check external effects first.

1. In every project: `deckent runtime shutdown --reason "back to beta.2.2"`.
2. Install beta.2.2.
3. In every project: `deckent backup restore --scope <scope> --set <backup-folder> --target <project-folder>`. Replaced files stay beside the new ones as `<name>.damaged-<id>`.

The keys are not part of this backup and stay in the store. Conversations saved in beta.2.3 are missing from `/resume`; see “Terminal sessions after going back a version” at the top of this page.

**Do not set or delete keys while you are back on beta.2.2.** Then a later upgrade needs only the steps above, and the adoption card joins the store again.
If beta.2.2 changed the encrypted store, beta.2.3 keeps it closed with `SECRET_STORE_TRUST_REQUIRED`. No file is deleted, but `start-empty` alone means entering every key again.
This longer way keeps the main keys when they are API keys. **From step 2 to step 5 they lie unencrypted in a file that only your account can read.**

1. Go back to beta.2.2 once more as described above and run `deckent runtime restart`.
2. `deckent secret store --to core.secret-store.file@1 --scope <scope>`, and confirm the weaker protection. If this answers
   `SECRET_STORE_PROTECTION_REQUIRED`, the store holds a subscription sign-in such as ChatGPT, which is never written to a plain file. This way ends
   here and nothing was moved. Stay on beta.2.2. Or, only when you have every key at hand: install beta.2.3, run `deckent runtime restart` and
   `deckent secret store start-empty --scope <scope>`, then enter every key and sign in again.
3. Install beta.2.3 and run `deckent runtime restart`.
4. `deckent secret store start-empty --scope <scope>`. The card says that you must enter all keys again; here they wait in the plain file.
5. `deckent secret store --to core.secret-store.encrypted-file@1 --scope <scope>`. This moves the keys back. Read its answer: only "the old store was cleaned"
   means that no plain copy is left. If it says that the old store still holds copies, run the same command again; it
   removes the matching copies. `deckent doctor` shows any that remain.
6. Check the names with `deckent secret list`. Then restart the attached projects. Other installations that share the store join it again with `adopt`.

*Limit:* this way was tried with one installation and API keys, not with subscription sign-ins, attached projects or a shared store (step 6).

### AI work after the beta.2.1 upgrade

The first policy does not grant AI execution permission. When a service Run diagnosis says that permission is missing,
a person should preview it at their own plain terminal (outside an AI tool's terminal):

```sh
deckent policy upgrade --template current --only ai-execution --scope SCOPE_ID --preview
```

Check the named AI identity, scopes and broad permission before using the same command with `--apply`
in place of `--preview`. An explicit company denial or approval requirement needs an authorized administrator's review;
adding an allow may not resolve it. This permission is not restricted to the AI's own proposals.

Use `/runs` (Enter for details), `deckent run inspect --scope SCOPE_ID --id RUN_ID` or `deckent doctor` to read the
current service observation. The cause includes actor, scope and missing permission cells. `attempt/all` is coverage for
not-yet-reserved attempts, not an invented Attempt id. A missing, stale or unavailable observation says unknown;
recorded Run state remains separate. No observation is stored in the Run record. Eligible means current progression
prerequisites, not proof of launch or acceptance; model, login and network checks remain separate.

An AI proposal approved but not started before a service restart must be proposed again. If a Run was recorded,
cancel it under your own permissions with `deckent run cancel --scope SCOPE_ID --id RUN_ID`, then make a new proposal
through the service and answer the new card. A missing service-session start record does not establish when the Run
was created. A card opened earlier but genuinely answered fresh through the new service can still admit fresh work.
If AI cancel permission is also missing, the service may be unable to park the Run durably; applying permission alone
does not restart that suspended Run. Your hold (`h` or `deckent run hold --scope SCOPE_ID --id RUN_ID`) and cancel
use your own current permissions and can themselves be refused. Started or uncertain work stays under maintenance;
cancellation neither proves worker termination nor settles uncertain effects. Revocation does not undo past effects.
Assembled-release and real-account journey acceptance remain open.

## Core layers

alpha.55 adds the core layers (memory, system assignment and model roles, the Auditor's sealed decisions, Nervous and recovery, the
headless subscription Brain, agents). They are code, not yet accepted behaviour: each switch starts off and each layer has been tried with tests and
fakes (the subscription Brain also with real isolated calls by the lead), not yet in real N1 use. Detail: [core layers](../.deckent/docs/architecture/modules/core-layers.md).

- **Every core-layer switch starts off, and only a person turns it on.** The switches (`memoryAutomation.extraction|verification|context.mode`,
  `runRuntime.nervous.mode`, `runRuntime.recovery.mode`, `catalogEvolution.mode`) are protected: no AI and no MCP actor may write them,
  and since alpha.55.1 a person writes them only at their own interactive terminal (an AI tool, script, pipe or `--json` is refused).
  The headless Brain has no switch (S3-5 retired its preview key): it works only after the person's own login, connect and consent.
  A `shadow` mode records what it would do and applies nothing; memory-verification and recovery shadow still call their model (data
  goes to that provider and the call is spent). The new identities get their exact rights only from policy template v15, which a fresh
  installation gets directly. *Workaround:* a policy installed from the first-run template upgrades with
  `deckent policy upgrade --template current --scope <id> --preview`, then `--apply`; a hand-written policy upgrades with
  `deckent init policy --scope <id> --upgrade --person <issuer>/<subject> --preview`, then `--apply` (without `--person` it changes
  nothing and names the people of the scope). Turn a layer to shadow first, for example
  `deckent config set memoryAutomation.extraction.mode '"shadow"' --scope <id>`.
- **The numbers are seed values, not measurements.** Nervous/recovery bounds, memory/retention defaults and agent
  statistics thresholds remain provisional until measured on N1. Alpha.56 supplies the recovery promotion/grant cards and
  would-stop shadow input; it does not certify the numeric exits, activate recovery or prove production safety.

- **Memory fills from one work kind only.** The Core registry lets only the `small` WorkClass (provisional 90-day retention, no personal
  data) produce memory candidates; accepted work of other kinds adds nothing until its retention is declared.
- **Automatic memory verification needs a second model maker.** The evaluator's model must come from a different maker than every
  model that did the source work, and must hold the `memory-evaluator` role and be active. With only one maker connected nothing is
  verified automatically and entries stay candidates. When verification is `shadow` or `on`, the candidate text is sent to that
  second provider; only `on` verifies or contests.
  Calls, spend and contests per scope per day are capped. *Workaround:* review and verify entries yourself with `deckent memory review`.
- **Purge does not delete every copy.** `deckent memory purge` removes the entry's text, its search row and its evaluator calls'
  content, and is applied again after a backup restore (reads wait with `MEMORY_PURGE_REPLAY_HELD` until then). It does not delete
  worker output, the copy frozen into a Run's context, existing backups or the second provider's copy; the evaluator call receipt keeps
  a plain digest of its request. The database's write-ahead log is cleared on a best-effort basis.
- **Memory phases 3 and 4 open only after measurement.** Turning context or verification fully on is refused with
  `MEMORY_ROLLOUT_CRITERIA_UNMET` until the sealed records meet the criteria (for example 20 shadow admissions, or evaluator agreement of
  at least 90 % over 20 blind decisions). *Workaround:* `deckent memory rollout` shows each criterion with its numbers and the next command.
- **The subscription Brain needs bubblewrap and shares your quota.** The `claude-cli-subscription` and `codex-cli-subscription` connections run only inside deckent's
  bubblewrap sandbox; without it the connection is refused (`HEADLESS_ISOLATION_UNAVAILABLE`), so native Windows and macOS cannot use it.
  It allows one call at a time per connection, and it uses the same subscription quota and login refresh as your own Claude sessions.
  deckent buys no credit and stops when the CLI reports that credits are required, but if extra usage is enabled on your account the CLI
  may draw on it and deckent cannot see that. AI or MCP planning and background roles use it only after your `--delegate` consent.
  The sandbox limits file size, open files, core dumps, CPU time (60 s per process), memory (2 GiB per process) and the number of
  processes (64); a CLI stopped by a bound is refused with `HEADLESS_LIMIT_REACHED`, and the turn may already count against your quota.
  These bounds come from measuring `--help` and `auth status`; a full turn's peak has not been measured yet. Connections the gateway
  refused are counted with their host names on the `deckent doctor` Brain-login line. deckent does not start the CLI while your own
  Claude session is renewing its login (its refresh lock is in the login directory) and runs one spawn per login directory at a time, so
  parallel Brain calls on one login wait and, past the wait, are refused with `HEADLESS_LOGIN_BUSY`; a lock left by a crashed Claude
  session blocks it until you remove that lock, because deckent never touches the login directory. Whether the CLI's own lock check is
  safe across the sandbox's process namespace is not verified.
  *Workaround:* keep extra usage off in your Claude account if you do not want it used.
- **The Brain's quota wait is short and only on a watching surface.** When the subscription quota is exhausted, `/do` and `deckent do`
  wait at most 15 minutes for the known reset (two attempts, provisional) and then plan once more; a longer reset, an unknown reset or
  MCP `plan_run` gets the typed refusal `HEADLESS_QUOTA_EXHAUSTED` with the reset time at once.
- **Agent promotion is manual until the rules are measured.** A newly defined agent starts as a candidate and always needs the Run
  card; a person promotes it on a card (`deckent agents promote`), or a separately keyed and granted AI does so through a signed MCP
  command (never for a revision that AI wrote, so an installation with one AI principal cannot use this path). The suggestion rules are
  provisional and automatic narrowing runs only for a calibrated rule with `catalogEvolution.mode` `on`, so nothing narrows today.
  Agent statistics count only failures attributable to the worker or the evaluator, are an association and not a cause, and do not
  include tokens for CLI workers (effort is time, API cost and quota parks). A suggestion whose producer key was revoked is refused
  with `CATALOG_SUGGESTION_STALE`, also when the revoke lands after the card was shown; a suggestion written in shadow mode cannot be
  acted on (`CATALOG_SUGGESTION_SHADOW`). *Workaround:* `deckent agents suggestions` lists what the aggregator sealed; decide each on
  its card.
- **Signer keys need the host key store.** AI and system catalog writes need a signer key that a person enrolled; on native Windows
  the host key store is not available and these writes are refused. Revoking a key stops its new and pending actions, but promotions it
  already made stay until a person demotes them (owner's choice). Skills can be imported only with an import key a person added.
  Alpha.56 supplies signed Hub packages; public network use remains bounded below.
- **The Auditor has no live reader or classifier yet.** Policy-turn records are sealed, but the follow-reader has no runtime operation
  (it waits for the next protocol step), and the Auditor's shadow classifier and the K-C sentinels are not built (the owner gave their
  direction on 2026-10-24; design and ordering are pending, with no code yet).

## Hub packages and uninstall

- **Hub networking needs distribution wiring.** Alpha.56 supplies signed packages, local source/trust cards,
  cached offline verification and governed transport ports. Search, remote inspection and publication refuse
  `HUB_CONNECTION_UNAVAILABLE` without the bound first-use, authentication and trust services. No public Hub/source is
  enabled by default; public opening remains a separate owner gate. *Workaround:* grant yourself the Hub cells with
  `deckent init policy --scope <id> --owner-baseline hub-read,hub-trust --apply` (a card), then use verified offline bundles
  and the [signed Hub guide](architecture-overview.md#signed-hub-packages); installing a package grants no tools or policy.
- **Hub online keys need a root-signed delegation.** Bundles and revocation feeds carry `hub-key-delegation:1`, scoped
  to attestation/feed purpose and a validity window (registry defaults: at most 90 days and 5 min clock skew). New content
  needs the trusted clock inside that window; skew does not extend it, and a yanked/revoked key cannot sign new content.
  Stored packages retain their historical validation rules; an expired or untrusted feed withdraws selection.
  *Workaround:* obtain fresh delegated feed evidence from the trusted source; never replace the pinned root to bypass refusal.
- **Skills with support files are refused by owner decision (2026-10-26, H6).** SKILL.md-only skills may be used; a skill
  requiring additional files cannot run. *Impact:* package verification/install does not prove the skill is executable.
  *Workaround:* use a SKILL.md-only alternative; reopening support-file execution needs a new owner decision.
- **Uninstall keeps images and protected data.** `deckent uninstall --dry-run --json` previews any tier; application needs the
  person's real-terminal card. Keep-data removes only caches, stops the service and retires the folder: the service stays down
  until the person opens `deckent` there and chooses Continue. Images remain until a complete usage-reference contract exists;
  the card provides the exact manual step. macOS/Windows service removal is manual. If you cancel the backup passphrase after the service stopped, the cancellation message names the stop and `deckent runtime start` to start it again.
  *Workaround:* follow the plan's per-item instructions, then the printed program command; see the
  [AI installation guide](ai-install.md#uninstall).
- **Delete everything is complete only for a project-folder installation.** In a project's own `.deckent`, `--all` archives
  (encrypted, verified before the first removal) and deletes the files whose names their deckent owner writes. It also removes
  `DECKENT.md` and the bridge init wrote: a file init created whole goes whole, otherwise only that exact line goes and every other
  byte stays. This folder's unshared vault slice (its own files) and its records in the instruction-trust store go too. Any
  other file under a deckent folder, and Git-tracked, linked or changed files, stay and are listed (and keep their folder). An
  installation whose data root is the shared global home keeps the alpha.56 behaviour: only the backed-up authority files go.
  Instruction-trust records tied to a ref that no configured target names stay. This folder's entries in the shared legacy trust
  snapshot are forgotten and a restore does not bring them back: that trust is asked again. The ledger lock file goes only when Git
  does not track it and it is empty. Keep-work keeps earlier ledger backups where they are; it archives and deletes config backups
  and a worker workspace only when the ledger proves it idle: its lease has the workspace owner's form and names this exact attempt,
  whose Run is terminal, and its delivery is not owed or was adopted. Any other workspace (no such Run, another scope, output not yet
  delivered, an unreadable lease) is kept, listed and counted as possibly pending work, so the menu offers keep-work.
  Delete everything treats it as pending work: refused without `--force`; with `--force` it is archived in the encrypted backup,
  then deleted, and the card names how many. Files that worker-image builds
  and toolchain updates write under `workspaces/toolchains` are members; other files there stay and are listed.
  `deckent backup restore --set <path>` brings files and the bridge line back. It never writes over a file that exists again with
  other content, nor through a link: such a file is kept and named.
  Keep the sibling `.archive` and `.archive.json` files with the set and restore to the original project folder. A missing
  required file or another target stops restore before publication. Older versions cannot read sets with the new coverage marker.
  For older sets without the marker, loss of both siblings cannot be detected without a matching pending removal record.
  For marked sets, `deckent backup verify` checks both files and their contents without restoring them.
  If publication stops partway through, the installation remains held until restore completes.
  If the interruption occurred after the removal receipt was archived, retry with the same account, set path and project folder.
  *Workaround:* review the listed files; move a kept file aside and run the same restore again.
- **Force and the service have bounded reach.** `--force` cancels runs, rejects approvals and withdraws queued deliveries with
  the person's own authority. Every step's owner decision (runs, approvals, each delivery, the removals and their approval) is
  taken before the card, without writing anything: a removal approval is refused before the card when the person's decide grant
  names approval ids one by one, a four-eyes rule applies, or a policy raises its assurance above what the card attests (the
  peer level). Queue withdrawal preflight uses the queue owner's typed identity in the approved plan and the same policy
  authorization, without opening SQLite or creating its sidecars; after the card the existing queue owner rechecks and cancels
  with CAS and audit. A missing identity or denied authority names the delivery, its scope and next step.
  Unknown results are never closed. `--disable-unit` separately approves a user unit only when the running manager's
  fragment, search path, reload state and disable dry-run links agree with the card, with no Also/Alias or drop-ins and no
  other cgroup process. After governed shutdown, exclusive ledger custody fences new startup through disable and removal.
  A new instance or changed evidence refuses with the exact manual command. The fragment stays; receipts record the actual
  changed links and exact link-restoration commands, without restarting the service. Hand-made launchers are found only in `~/.local/bin` and `~/bin` when they name this folder. Uninstall
  refuses a `require-approval` policy decision (`POLICY_APPROVAL_UNSUPPORTED`): approved removal cannot be modelled yet. An AI
  agent or CI caller (marker variables) is refused through the SDK as through the CLI.
  *Workaround:* stop the unit yourself, or ask the administrator for a direct allow.
- **A partial deletion resumes only after re-verification.** Moved/unsafe authority files stop the data tier before it starts;
  since alpha.58 an unsafe `policy.json` or `bindings.json` stops every tier as `UNINSTALL_POLICY_UNREADABLE` naming the
  file, with data kept and the file never repaired;
  when Git tracking cannot be read, every project file counts as possibly tracked and stays. A partial final deletion resumes
  only after the remaining bytes, Git tracking, the archive and delete authority are verified again; otherwise files stay and
  managed backup restore remains available. An unknown step stays unknown. The recovery location must be private and lie outside
  every folder the removal changes; otherwise nothing starts.
  *Workaround:* choose the data-keeping uninstall or resolve the stated blocker; never delete by guessed paths.
- **Removing the compile cache can race a starting process (alpha.60).** The faster start fills a cache under the conventional global
  root (`state/compile-cache`); uninstall removes it only after every recorded writer has ended. A process that records itself just
  after the removal's final scan can leave that folder non-empty, so one uninstall ends `EFFECT_TARGET_UNKNOWN` with the cache partly
  removed. That removal touches nothing outside the cache and claims no completion. *Workaround:* run the uninstall again; it re-checks the
  writers and continues, and an unknown result is never a completion. A
  non-default global root runs without the cache.

## Desktop and other surfaces

- **There is no Desktop app, no Dashboard and no remote HTTP API.** Use the terminal, the `deckent` command, MCP or the SDK.
  `deckent monitor` is a read-only live view. Desktop app development starts during the beta, after the core layers are in
  place; it is not shipped today.
- **Planned for Desktop approvals (after beta.2.3): an unverified one-person installation records a declared decision.** In a
  one-person installation with no verification and no organization policy, a person-reserved decision taken in the app will be
  recorded as declared, not verified; a program under the same operating system account cannot be told apart from the person.
  Turning on verification is the protection; lowering a level then needs the level in force. Today the Desktop app cannot take
  these decisions.
- **`deckent runtime` does not show since when the service runs.** The current runtime protocol (v32) carries no start time; it waits for
  the next protocol version. The status shows build, configuration, running work and socket only.
- **The monitor shows only the pools you may inspect** (`pool inspect`); other pools appear as one count ("Other work: N
  pool(s) not shown to you"), with no name, capacity or holder. *Impact:* a Run you can see that waits in a pool you cannot inspect
  shows no pool-wait reason. Before first-run template v13 the MCP actor's rules include no `pool inspect`, so `inspect_monitor` over
  MCP shows only that count; v13 (fresh, or after `deckent init policy --upgrade`) gives it `pool inspect` in the installed scope. *Workaround:* ask an administrator for `pool inspect` on that pool; `deckent pool status` uses the same decision.
- **The config window loads choices before its first frame.** With Docker on the path it waits for the local image list (about 0.7 s for
  43 images here, 2.2 s first frame in total); choices are not loaded when a key is opened yet. When the list runs out of time the
  images proven so far are offered and the key says the list is partial ("Showing the N found before the time limit"); a list cut by a size bound
  (`inspection.maxPageSize` images or directory entries, 256 PATH directories) says "Showing the N found before the size limit"; off a
  terminal, `deckent config set <key>` without a value says the same in its refusal and `--json` carries `params.partial` (`time` | `size`)
  and `params.found`; branch and pool lists are still cut at `inspection.maxPageSize` without saying so; a busy
  daemon at the second identity read offers none. *Workaround:* `deckent config set execution.docker.imageId '"sha256:…"'` sets an
  image the list did not reach; `deckent config explain execution` shows the schema.
- **The setup offer is made only for bare `deckent`** (with or without `--lang`, which the guided setup keeps). In a folder with no installation, `deckent --full-access` and `deckent terminal`
  keep `TERMINAL_SCOPE_REQUIRED`. *Workaround:* run bare `deckent` or `deckent init`.
- **The monitor names a scope it could not read only to a viewer holding `monitor inspect-scope-diagnostics`.** That viewer (v13:
  the founding administrator, fresh or after `deckent init policy --upgrade`) sees each refused or failed scope by id and reason (in the text and the window the first five, then one "…and K more" line
  pointing to `deckent monitor --verbose`; `--verbose` and `--json` list every one); everyone else, the MCP actor included, sees counts ("access to N scope(s) was refused", "N scope(s) could not be read (<code>)").
  If the permission check itself fails, everyone sees counts and one "scope names could not be checked" line. *Workaround:* the rule
  (`first-run-monitor-scope-diagnostics`) is ordinary policy data; an administrator grants or revokes it through a governed policy
  change. For a failed check, `deckent doctor` and the code.
- **The monitor shows no build time and no release number for a service.** The service reports only its commit and source tree, so
  Installs shows `build <commit> · source tree <hash>`. *Workaround:* `deckent --version` on the machine that runs the service.
- **The interactive `deckent monitor` still uses some CPU while idle, and as much as before while work changes the ledger.** It
  re-reads Runs, workers and permission decisions only after the ledger, policy, bindings or configuration changed (and once
  more in the refresh after a change). Worker files, process state and model availability are still read on every refresh
  (`inspection.workers.heartbeatMs`, default 2 s), and the Config tab only while it is shown. Measured on a test installation
  with 2,000 Runs: about 9–10 % of one core while nothing changes (it was 31–34 %); a live installation was not measured. The
  terminal's `/monitor` window, `--once`, `--json` and MCP read everything on each call. *Workaround:* press `p` to pause it,
  `r` for a full re-read, or use `deckent monitor --once`.
- **Acceptance and delivery.** A job can finish executing while a change still needs your decision. In the terminal, use
  `/deliver` to review a pending delivery. “No patch” means the record contains no saved patch and does not say why.
  Open the job in `/runs` for details. In machine output, `state` describes execution. Check `deliveryStatus` for the result.
  An absent, hidden or unknown result provides no proof of delivery.
  When `noChangeAllowed` is true, even a saved empty patch can appear as “Delivery pending”.
- **`deckent run list`, `report` and the Run pickers show only the Runs the `/runs` query returns** (newest first, at most
  `inspection.workers.maxEntries`) and read each of them once, as `/runs` does; a short id resolves only among those Runs, so an
  older Run needs its full id. Not measured on a large scope. *Workaround:* `deckent run inspect --id <full id>`; `deckent
  inventory` pages every stored record.
- **`deckent doctor` checks Docker the way `deckent init` does** (CLI on PATH, service reachable, your permission) and is read-only:
  it never installs, starts or pulls anything. Not reachable is an error only when the `execution` section is configured, otherwise a
  warning; no answer within the detection deadline reads "not tested". `deckent init`'s own final check does not repeat this probe.
  The interactive doctor offers only fixes that an existing product command applies (today: the worker tool update); making the
  installation folder private waits for its policy action, so that row shows the `chmod 700 <folder>` step to run yourself.
  The opening summary in text, JSON and `/doctor` reports installation health and first-worker readiness separately. When there is
  no worker pool, run `deckent` and open `/setup`. If the registry already names a pool, preview its setup with
  `deckent init pool --scope <scope> --preview` and follow the apply step it prints.
- **Commands that read the installation start in about 0.45–0.6 s** (`doctor`, `config`, `operation`, `approval`, `run`, the terminal)
  on a 16-core host, because Node loads ~1400 modules; `--version` and help start in about 0.12 s. Faster starts for the other
  commands are an open owner decision after beta (bundling or a module-boundary change).
- **`deckent monitor --once` is a summary.** It prints the counts, the tables and why each stopped Run stopped; a worker's full
  detail (task text, report claims, transcript excerpt) is printed with `--once --verbose` (`/monitor --verbose` in the terminal).
  A worker that waits for a person always shows its detail. `--json` is unchanged and carries everything.
- **A Run without a recorded title** (a delivery-queue verify Run records none) is shown as its task and kind, e.g.
  `readme-clone-note (verify task)`; the terminal `/runs` window still says "Untitled run".
- **`deckent terminal status` does not contact the chat model**, so its reachability reads "not tested"; the first answer in
  `deckent` or the `/provider` check shows it. The context window reads "?" until the first answer is measured.
- **The background bell needs focus reports from your terminal.** With `terminal.notify` at `bell` (the default) deckent asks the
  terminal for focus reports (mode 1004) and rings the bell when work ends or a card waits, only after the window reported that it
  lost focus. A terminal or multiplexer that sends no reports (tmux without `focus-events on`) never rings; whether the bell sounds,
  flashes or does nothing is your terminal's setting. *Workaround:* `terminal.notify` `off` turns it off.
- **Ctrl+G stops the terminal while your editor runs.** The draft goes to a private temporary file (folder 0700, file 0600) and
  `$VISUAL`, else `$EDITOR`, runs on it with no shell. Until the editor exits, deckent reads no key and draws nothing, so progress,
  answers and cards appear only afterwards. An editor that returns at once (a GUI editor without its wait flag, such as `code`
  without `--wait`) gives the draft back unchanged; with neither variable set, after an editor error or above 1 MiB the draft is
  unchanged. *Workaround:* set `EDITOR` to a terminal editor or a GUI editor with its wait flag.
- **`terminal.responseStyle` is a request to the model, not a rule.** `concise` and `explanatory` add one line to the terminal chat
  model's instructions (`standard` adds nothing); the model may not follow it, and it does not change workers or `/do` plans.
- **`deckent workers watch` has no row selection.** It redraws one window on a terminal (Esc or q closes); details come from
  `deckent workers --verbose`. `--json` returns the whole observation report, history included, whatever `--all` says.
- **The SDK still exports raw writers** next to the managed ones; a later versioned SDK contract is meant to keep only the
  managed ones.

## Concurrency and scale

- **Nothing here is measured at scale.** Local checks do not establish fleet-scale performance. The worker pool has a
  configured slot count (`executionSlots`, `inFlightSlots`).
- **Conflicts between workers are caught at delivery, not prevented while they work.** Two workers, or a worker and a person,
  editing the same files meet at the patch base check. A source lock does not stop an outside person or an ERP writer.
  Inside one Run, tasks whose declared scope paths or business records overlap now run one after another (the card shows the
  order); tasks of different Runs, and a branch Run's tasks before they start, still meet only at delivery. Declared record
  `resources` order work but are not enforced on the worker yet.
- **Separate edits in one text file can travel together.** For example, if two jobs add items in different sections, the
  delivery queue combines them in a private Git candidate. It checks that the second job still adds and removes exactly the
  accepted lines and runs verification on the combined result. Two edits on different lines can still break each other.
  For example, they can add the same item twice. Only a check that covers that case can catch it. A failed check blocks delivery.
  If `execution.adoption.verification` is unset, a merged candidate needs your approval even with a permit.
  The usual size, scope and always-ask rules still apply. Your checkout stays untouched.
  Git may reject adjacent edits. Conflicts, binary files, deletions, renames, mode or type changes, filters and custom merge
  drivers cannot use this path. Neither can files with `text=auto` or a `diff` attribute, or patches that change an applicable
  `.gitattributes` file. Git must support `check-attr --source` and `merge-file --object-id`. Each Git command's output must fit
  `execution.git.outputBytes`. The versions read during the merge and the merged results together must fit `artifacts.maxBytes`.
  Even a one-line edit can exceed these limits in a large file. If the merge cannot run, the queue treats it as a conflict.
  Finish or cancel pending merged tickets before downgrading. An older version cannot rebuild them.
- **A remaining conflict can trigger one re-attempt under your delivery intent.** Enqueue with
  `deliveryIntent: "service-reattempt"` and the service re-runs that task once as a new Run on the current base. A chained task
  is re-run after its predecessor is adopted. The re-run task gets the same two delivery cards. Without the intent, or past the
  bound (`targetQueue.reattempts`, default 1), you create the new attempt yourself. A re-attempt costs a
  second worker run. Tasks with unproven or unresolved effects are never re-run. The `/deliver` window always sends the intent and says so in one
  line, also on the refused-preview screen where `y` prepares on the current base; with `targetQueue.reattempts` 0 it sends none
  and shows no line. If that setting changes between the line and your key, the request follows the setting at that moment.
- **A chained task that puts a file back exactly as it was at the Run's first base does not undo it.** Its patch does not list that file, so after its
  predecessor was delivered the file stays as the predecessor left it. *Workaround:* ask for that change as a new Run on the current base.
- **A Run's delivery intent can be given only in the proposal JSON, by you.** `deckent run propose` with `delivery: { target,
  mode: "enqueue-accepted" }` asks your Run card and then lets the service queue each accepted task for your cards, re-queue one
  that stopped before any effect (up to `targetQueue.requeueMax`, default 2) and re-attempt once on a conflict. `/do` has no
  option for it yet; an AI (MCP) proposer can never carry one (MCP `propose_run` does not accept the field), and an AI-proposed plan cannot get one through your approval yet.
  A re-attempt Run's own tickets are not re-queued. The service reads the intent Runs once per queue lease.
- **Local native worker accounting is approximate.** On Linux (including WSL2) it can use a delegated cgroup v2 per attempt or
  sample the worker's own process tree. Sampling can miss short-lived children and can count shared memory more than once.
  Another process under the same operating-system user can potentially contaminate the measurement. Disk I/O is omitted when
  its accounting scope is unknown. These receipts are for observation only. Billing, quota and acceptance use their own records.
  Exact accounting with a separate supervisor identity is tracked as R1b.
  The cgroup path requires a user service manually configured with `Delegate=yes`. It is unverified on a real service.
  The model CLI and managed shell commands are measured separately. In-process file edits contribute elapsed time only.
  CPU is the measured subtotal, memory the highest individual peak and attempt duration the elapsed wall time.
  On Linux, managed commands report waited CPU time through a private channel at exit. Memory still needs a sample
  (first tool sample after up to 250 ms by default, set by `resourceObservation.toolFirstSampleMs`). The waiting parent is excluded.
  If a command leaves group members running or its waited counters are lower than a sample, the receipt retains the
  observed CPU and reports the unsampled tail. Native attempts default to 1 second (`resourceObservation.attemptSampleIntervalMs`).
  Docker and trace collection default to 5 seconds (`resourceObservation.intervalMs`).
  Model CPU can include the final parent counter delta only when attributable to one child.
  With overlapping processes, sampling can leave a gap. Summaries show the uncovered time and missing model CPU.
  Agent subtotals cover authorized receipts for the displayed revision. An incomplete window marks an exhausted scan budget.
  `resourceObservation.enabled` controls both native and Docker observation.
  After any post-upgrade durable write or external effect, keep the current ledger and set `resourceObservation.enabled` to
  `false` to stop collecting. A pre-upgrade backup is usable only while admissions stayed closed and the absence of such writes
  and effects can be proved.
- **The ledger is one local SQLite file shared by every process.** Writes are serialized; a write that waits longer than
  `storage.sqlite.busyTimeoutMs` (default 5 seconds) is refused with `ATTEMPT_STORE_BUSY` and nothing is written. A write that fails
  at its commit may have been written, so it is refused with `ATTEMPT_STORE_OUTCOME_UNKNOWN` instead. *Workaround:* retry the same
  command (a command that did commit replays its receipt); on a slow or heavily loaded host raise the timeout in `.deckent/config.json`. Opens no longer wait for the write
  lock and the running service keeps the ledger's side files in place; this was measured on one loaded core, not at fleet scale.

A founder who explicitly accepts the managed `decision-steps` baseline can make
unwitnessed pipe/SDK decisions for an operator hold, close or answer. These currently
retain the `ai-policy` audit label with the person's principal and rule id; a separate
versioned decision-evidence migration remains required before beta.1. Safety holds,
quota answers and scripted accept/reject keep their existing person/card floors.
Agent shell authority commands keep the person's card in every mode; a same-user
process launched outside deckent remains part of the operating-system trust boundary.
