# Usage notes

[Türkçe](usage-notes.tr.md) · [Known limits](known-limits.md)

Short answers for situations you can meet in daily use. These are not faults: deckent works as intended here.

## Security and secrets

- **Keys in work requests.** Deckent refuses a recognized key or configured secret value before saving the proposal.
  The message identifies the task and field, for example `t1` and `workInput.task`. Remove the value and supply it as a
  configured secret. The same check applies to your edits and answers. For an example, use a placeholder such as
  `<API_KEY>` or give the path to the file containing the value. Code such as `token === null` and language
  codes in file paths are allowed. In a model's revision reason, question or handoff note, Deckent replaces each
  match with `[REDACTED]` and passes the text on. A question still needs your answer.
  If an older job stops before a worker starts, open the job or run `deckent run inspect --scope S --id R`.
  With output access you can see `WORKER_TREE_SECRET_REFUSED`, the path and the matching rule, without the value.
- **Stored values.** In addition to references such as `$DECK:ERP_KEY` in installation settings, Deckent checks
  the values this project can use. For a project vault entry, declare `ERP_KEY=project` in `.deck`. A main vault
  entry needs a grant for this project. A failed vault read stops the operation. Check vault access before continuing.
  With no vault, the configured values and key format checks still apply.
- **Job titles.** A title such as `sk-SK ve secret=true` stays readable on the plan card, in `deckent run list`,
  `/runs`, active work, completion notices, the delivery card, `/deliver`, `deckent agents` and `/agents`.
  Records, errors and model notes keep the stricter mask.
- **Job list after an update.** If the service still uses the previous ledger version, `deckent run list` explains
  why it cannot read the jobs and exits with code 1. Run `deckent runtime restart` (or `/service-restart` in the
  terminal), then list the jobs again. If the program is older, update it first.
- **Where the global folder lives.** Keep `DECKENT_GLOBAL_HOME` outside projects; project MCP servers do not start when it points
  inside.
- **Secret scan of large trees.** On large trees raise `execution.secretGate.timeoutMs`.
- **Access keys in text.** The shared filter recognizes GitLab access, deploy, runner, CI job and pipeline trigger
  tokens, among other GitLab formats. It also recognizes Hugging Face user tokens and Grafana service account
  and Cloud access policy tokens. Filtered records show `[REDACTED]` even when a hyphen follows a complete key.
  The checks for walk evidence and Hub publication also read escaped JSON fields, including keys on a new line.
  In logs with one JSON object per line, the filter also recognizes these key formats immediately after
  `\n`, `\r` or `\t`. In notebooks, the file scan continues past large embedded images to check subsequent fields.
  If a memory candidate or Hub package is refused, remove the key and use a reference to the secret store.
- **Partial AI permissions.** If you allowed the AI only part of a permission, it still asks there. To withdraw only the AI
  proposal permission, run `deckent policy upgrade --template current --scope <id> --rollback --only ai-proposals`; without
  `--only` the newest addition, permission for AI to execute, is removed.
- **Changes only a person can make.** Secrets, protected settings, widening permissions, opening a closed mode and trusting an MCP
  server need a person at an interactive terminal. Scripts and AI are refused, and no request can be queued.
- **Files that change during a check.** Mounts and paths are checked before an action, not watched afterwards; do not swap project
  folders while deckent works. The shell guard also refuses text such as `$DECKENT_HOME/x` inside single quotes.

## Data, backup and key store

- **An upgraded ledger cannot be opened by an older deckent.** Going back means restoring the backup taken before the upgrade. The
  daily schedule takes a fresh one just before it; if that fails the upgrade goes on only when a verified set from the last 24
  hours is in the recovery folder, and stops otherwise. Choose `before-upgrade` to always stop.
- **After a key store move or a waiting upgrade.** Sign in to ChatGPT again afterwards. While a ledger upgrade waits, only a
  limited number of key decisions can be recorded; start the service to make room.
- **Secret references.** Secret references (`$DECK:`) work only in the installation configuration.
- **Processes that use the same ledger share one local database.** `ATTEMPT_STORE_BUSY` means the write was refused: retry the
  same command or raise `storage.sqlite.busyTimeoutMs`. `ATTEMPT_STORE_OUTCOME_UNKNOWN` means it may have happened: check the
  record first and keep the original command id.

## Models, subscriptions and spending

- **Reading the USD budget.** Subscriptions and local models do not count against it, and Codex and Cursor workers show no cost.
  Recorded spend can differ from your invoice. Check OpenRouter's credit limit and "Prevent overrides" setting yourself.
- **Your own model server.** A model server on another machine also needs HTTPS and a price row in the catalog.
- **An expired ChatGPT browser sign-in.** The sign-in may be unavailable for a while.
- **Sign-in folders.** A sign-in folder outside deckent's state serves only single model calls; for chat and workers sign in again
  without `--config-dir`, then connect the same model again, also without it.
- **Waiting activations.** If settings change while an activation waits, approve the new request.
- **Check marks.** "Verified" is the last recorded check. If doctor knows only a recorded Codex version, look with
  `codex --version` first.
- **Project MCP servers.** A project's `.deckent/mcp.json` reads only a few basic environment variables.

## Work, approval and delivery

- **Switching a connected Codex worker to Docker.** With the worker image installed, run
  `deckent coding template --docker --provider codex --kind coding` for the `coding` kind. Confirm the image and template.
  You can configure the image before or after connecting the worker. If Docker is not configured, replace the path and
  `sha256:...` with your Docker executable and the full ID of a trusted local worker image in
  `deckent config set execution.docker '{"executable":"/usr/bin/docker","imageId":"sha256:..."}'`.
  Check the image and the measured CLI version on the card. Use the same template command to repair an old short version after a preflight
  failure (exit 78). Use the affected task kind in place of `coding`. New jobs use the updated template.
- **Choosing a work repository.** Set `execution.workTargets` to a separate clone. To work in the project itself,
  run `deckent config unset execution.workTargets` for a project setting or `deckent config unset execution.workTargets --global`
  for a global one. If both layers specify a target, clear both. Then run `deckent runtime restart`.
- **Queuing from a plan.** Under `delivery.target`, use `{"kind":"git-ref","id":"refs/heads/work"}`, replacing
  `work` with your configured target branch. A malformed target stops the plan before approval. For an older job,
  `deckent run inspect --scope <scope> --id <id>` explains why automatic queuing is blocked.
- **When a delivery is refused.** A checked-out branch, often `main`, cannot be a target. Delivery is refused when the target
  moved, the patch is outdated or other accounts can write to the Git folder; nothing is rebased for you.
- **Permission for planning.** If policy denies a person `model-invocation/inspect-content` for the planning model, both chat
  proposals and `/do` are refused; that permission is needed.
- **Files left after a delivery.** Files named `.deckent-*.aside` can remain; delete those you do not need.
- **Inside a worker.** Git commands that write the index, such as `git restore`, fail.

## ERP and operations

- **Undoing or verifying old operations.** A compensation is refused if the target address changed or the record has no service
  binding. Old records without identity fields, or evidence over 16 MiB, cannot be verified in Desktop.

## Platforms and setup

- **When a change takes effect.** The service reads environment variables and identity only at start, so restart it after changing
  a variable: `deckent runtime restart` for a service deckent started itself, its own manager (for example systemd) otherwise;
  open terminals and MCP clients keep the old build until reopened.
- **Choosing the key store.** If setup reads keys from the environment, select the store with `deckent secret store`.

## Memory, agents and recovery

- **First agents.** The install card lists a separate `deckent agents retire` command for each agent it installs.
  Retirement stops new assignments and preserves history. The setup summary and `deckent agents setup --status`
  show how to enable independent review when the reviewer is installed and the setting is off.
- **Independent review is off by default.** To enable it for job proposals, use a terminal with a configured coding worker.
  Run `deckent coding template --provider <id> --kind independent-review --work-class review` with the installed provider ID.
  For a new review worker, deckent selects the only current subscription profile bound to a work kind for that provider
  in the configured scope. If several match, choose one of the commands shown with `--connection <profile-id>`.
  Use `deckent coding` to see the profiles. An existing review kind keeps its worker.
  Check the preview before confirming. This registers the [review class](../assets/native-coding/review-work-class.json),
  its evaluator and a worker that cannot deliver. Assign distinct eligible agents to the author class and to `review`.
  Each coding task in a new proposal gets a visible review step with up to two corrections. The catalog selects the model.
  When task details do not fit on the plan card, look for the independent review count and the task IDs that fit.
  Using the same model gives a warning. Review the plan and permissions before starting. A verdict grants no delivery rights.
  For example, the reviewer can check that a draft voids only the duplicate order and respects the operator's authority.
  A dependent task waits for the first review to pass. Its declared input still comes from the first author.
  Use an explicit dependency for ordered work. If independent edits conflict, combine them or submit separate plans.
  Local CLI workers cannot repeat corrections automatically. Read the review output, check for external effects,
  close the job and submit the correction as a new job.
  If a review stops for a correction, `deckent task inspect` on the review and `deckent task deliver` on its author's task
  both show “Revision requested”, the reason when available and how to close the job.
  On the author’s task, `deckent task inspect` shows the independent review result alongside the task’s recorded state.
  An accepted draft can still need a correction.
  To stop adding reviews to new proposals, run
  `deckent coding template --provider <id> --kind independent-review --work-class off`.
  Read and confirm the preview in your terminal. Jobs already started keep their reviews.
  Propose plans awaiting approval again after the change.
  The card names the independent reviewer and says which output the model accepted. System verification appears separately.
  If B starts from A’s accepted patch and A lands first, B’s card shows only the remaining changes, with or without review
  or a delivery permit. For example, when A wrote `a.txt` and B added `b.txt`, only `b.txt` appears, even after you commit A.
  If you deliver B first, look for “From task A · a.txt” on the preview. Check any other paths listed outside B’s scope.
  If you edited a file in the meantime, `deckent task deliver` explains the conflict above the read-only diff.
  Keep your edits and use `/do` to request the work on the current files.
  If B edits `a.txt` too, check the difference from A on B’s card. This includes deletions, executable mode changes and
  changes B undid. In the project folder, rolling back B restores the files as they were immediately before B wrote them.
  To roll back the current delivery or finish an interrupted rollback, check the files and run
  `deckent task integration-rollback --scope <scope> --run <run> --task <B>`.
  A new rollback of an already reversed delivery is refused before a card opens.
  To retrieve the original rollback receipt, supply both the same `--delivery-command-id` and the same `--command-id`.
  After a confirmed rollback, open `/deliver` or run `deckent task deliver` for the same task.
  Check the current changes on the new card. Each approved delivery has its own command ID and receipt.
  Repeating a completed command ID returns its original receipt without writing again.
  If an earlier version counted A’s file as a partial write, run `deckent task deliver --scope <scope> --run <run> --task <B>`.
  Check the original receipt. Confirm only if the remaining files appear on a new card. If the write actually stopped
  partway, compare the written and unwritten lists with your files and the saved originals before continuing.
  On a branch, adopt A first. B can then use that allowed branch as its base. Adopting B needs its own approval.
  If B undid A’s edit, the branch card shows the restoration of the original file.
  A merge or a change in the reviewed result requires a new job and review against the current target.
- **Memory and recovery.** Automatic memory learns only from `small` work. One maker is enough to collect candidates; verifying
  them automatically needs a connected model from a second maker, which receives the text. Otherwise use `deckent memory review`.
  Automatic recovery needs your own exact policy rule. The start time of hand-written standing approvals is not shown.
- **Agent work.** Open `/agents` or run `deckent agents --scope <id>`. Each task shows its recorded agent revision, why it was
  selected, its order within the job and any wait. Check the separate counts for runs, verification and delivery by agent
  and work class. Even without an agent, an order correction can appear under its work class. Use `/agents 2` or
  `deckent agents --page 2 --json` for the next page. Use `deckent agents stats <agent-id>` for the detailed scorecard.
  The first page lists plans awaiting approval separately. They have no running tasks yet.
  “Completed” counts reviews that accepted the output or requested a correction with evidence. If you close the job
  without review acceptance, the author gets no verification credit. A delivery marked “Rolled back” leaves the delivered count.
  Check `/approvals` for pending decisions and `/runs` for older jobs if the list is partial. Check your access if approval status is unavailable.
  The list limit leaves scorecards unchanged. If the metric read is partial, treat the figures as a subset. Check unreadable records with `deckent doctor`.
  With an empty catalog and no integrity key, the CLI points eligible users to first setup. If the key cannot be verified,
  existing agents stay unavailable. Agentless tasks and work classes remain visible. Use `deckent agents setup --status` to check recording.
- **Agent scorecards.** If setup stops between writing a signing key file and its record, the file stays and is never used: deckent
  cannot prove whose it is, so it only tells you. Setting changes made while an approval waits need a new request. Do not start the
  service while setup is running: it may start with a setting changed at that moment.
- **BeUser walks** need Linux with Docker. A walk cannot confirm that an action was authorized or safe, reports branches it cannot
  prepare as unknown, can call a legitimate repeat "stuck", and can stop early on estimated tokens. A sealed BeUser installation
  refuses backup, restore and ledger upgrade. Check its evidence before you treat a result as a defect.

## Interface

- **Bell and editor.** The bell needs focus reporting (`focus-events` in tmux). While an editor is open with Ctrl+G, no cards are
  shown.
