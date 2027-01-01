# Usage notes

[Türkçe](usage-notes.tr.md) · [Known limits](known-limits.md)

Short answers for situations you can meet in daily use. These are not faults: deckent works as intended here.

## Security and secrets

- **Where the global folder lives.** Keep `DECKENT_GLOBAL_HOME` outside projects; project MCP servers do not start when it points
  inside.
- **Secret scan of large trees.** On large trees raise `execution.secretGate.timeoutMs`.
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

- **Memory and recovery.** Automatic memory learns only from `small` work. One maker is enough to collect candidates; verifying
  them automatically needs a connected model from a second maker, which receives the text. Otherwise use `deckent memory review`.
  Automatic recovery needs your own exact policy rule. The start time of hand-written standing approvals is not shown.
- **Agent scorecards.** If setup stops between writing a signing key file and its record, the file stays and is never used: deckent
  cannot prove whose it is, so it only tells you. Setting changes made while an approval waits need a new request. Do not start the
  service while setup is running: it may start with a setting changed at that moment.
- **BeUser walks** need Linux with Docker. A walk cannot confirm that an action was authorized or safe, reports branches it cannot
  prepare as unknown, can call a legitimate repeat "stuck", and can stop early on estimated tokens. A sealed BeUser installation
  refuses backup, restore and ledger upgrade. Check its evidence before you treat a result as a defect.

## Interface

- **Bell and editor.** The bell needs focus reporting (`focus-events` in tmux). While an editor is open with Ctrl+G, no cards are
  shown.
