# Known limits

[Türkçe](known-limits.tr.md) · [Upgrade notes](upgrade-notes.md)

What does not work, is not proven, or needs care in the current version, with what you can do about it.
deckent is a pre-release without a date promise. A fixed limit is removed from this page. Notes about moving
between versions are in the [upgrade notes](upgrade-notes.md); the longer text this page replaced on
2026-12-31 stays readable in its last version ([English](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.md), [Turkish](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.tr.md)).

## Most important

- **Other programs under your account.** deckent cannot reliably tell you from another program of the same operating-system
  account that imitates a terminal. Such a program can answer approvals, use the service and change policy or identity files. Run
  software and agents you do not trust under a separate account without Docker or sudo.
- **Accepted code is not independently checked by default.** Acceptance rests on the exit status, the kept patch and the worker's
  own checks. Edits merged automatically can still be logically wrong. Review changes, or set `execution.adoption.verification`
  with `required: true`.
- **An undone change can come back.** If a later task in a chain restores a file to its original content, delivery does not undo
  the earlier change. Check the delivered files and request that change as a new Run.
- **A Run's budget is checked only before it starts.** It does not stop the work later; one Run can use the whole budget of the
  scope. Keep that budget small and set a credit limit at your provider.
- **Subscriptions can spend paid extra usage.** If your account allows it, Claude chat continues on paid extra usage after a
  notice, and deckent cannot see the amount. `stop-at-limit` in `models.headless.paidExtraUsage` stops only after the CLI reports
  the limit, so a charge can come first or go unreported, and a crash can lose the record. To rule it out, turn extra usage off in
  your provider account. The Codex credit check covers only the moment of activation.
- **One damaged Run record blocks its worker pool.** New work there is refused and a single record cannot be repaired. A recovery
  set made before the damage brings the pool back, but later records are lost.
- **macOS: saved keys cannot be read since beta.2.3.** The encrypted key store does not open there and there is no way out
  afterwards. Do not upgrade an existing Mac installation that uses that store. Keep a safe copy of every key. In a new
  installation supply keys through environment variables.
- **Do not run `deckent init identity --new` in a moved source with attached projects.** It is not refused, and those projects
  lose their source. Use `deckent terminal attach --relocate --scope <id> --apply`. Any program under your account can run
  `--new`.
- **Chat edits have no undo.** The chat changes files directly, scripts and tool settings included, and a simultaneous write by
  another program can be lost. Use version control and review the diff. Setting `terminal.directWork` to `false` prevents this
  only in a project with a configured worker registry.
- **An uncertain ERP write blocks its record.** If the target cannot confirm it (HTTP 202 counts as unconfirmed), nobody can close
  it by hand. Enable `idempotencyLookup` on the target and resend the same command with the same id once it can answer. The target
  must answer 404 only when it surely never received the key; a 404 for a pending write makes deckent send it again. Use targets
  that answer 202 only in a trial environment.

## Security and secrets

- **Isolation depends on your computer.** With API or local models, shell commands run unconfined, after a notice, when no sandbox
  works; set `terminal.shell.realm` to `require-sandbox` to refuse instead. Subscription chats always need a sandbox and have no
  full access mode. Ubuntu 24.04+ can block bubblewrap; an administrator can install version 0.12+ with an AppArmor profile. With
  only Landlock, full access is refused, projects over 20,000 entries have shell commands refused, and full isolation can be
  missing. After its approval expires, an attempt whose shell command ran on the host or under weakened isolation cannot restart.
- **Unsandboxed programs can use the service as you**, except for changes reserved for a person. Keep `DECKENT_GLOBAL_HOME`
  outside projects; project MCP servers do not start when it points inside.
- **Cursor workers and Codex in Docker use their own tools without a question for each call.** Only the container, the checkout
  and the delivery check contain them. Prefer a connected Claude or Codex worker; its cards offer one-time approval, so repeated
  requests ask again.
- **Sign-ins inside worker containers.** A Cursor worker receives your access token, so code running there could use it. In a
  Codex Docker worker any process can spend your subscription, up to 1,024 requests per attempt, without seeing the token. Claude
  subscriptions have no Docker worker.
- **Secrets in project files.** Before work starts deckent finds recognizable key formats, but not plain passwords, secrets in Git
  history, or data compressed inside dependency folders; in declared dependencies, known secret values, refused key files, and
  private keys or certain provider tokens inside recognized binary formats stop the work; other secret-like text there is only
  listed for you to review. An unrecognized secret you approve can be sent to the model provider, and a reusable approval covers
  later workers too; withdrawing it does not stop running ones. A worker may read all of these, including instruction files kept
  in Git history. Remove secrets from history, rotate them and use a secret store. A config key ending in `secret` or `token` can
  block a worker even when its value is only a name. On large trees raise `execution.secretGate.timeoutMs`.
- **Full access hides only known credential locations.** Custom-named keys and unusual folders in your home stay readable.
  Protecting a sign-in file does not hide the other settings in its folder. Keep such files elsewhere.
- **Workers share the host kernel**, in Docker or in the Linux sandbox; a kernel escape is not contained. Use a separate machine
  for untrusted work. Docker workers reach only their model provider, so do not bind folders that hold another service's socket.
- **External MCP clients share your AI's permissions**, including model calls within your budget; denying them also stops the
  built-in agent. Connect only clients you trust. If you allowed the AI only part of a permission, it still asks there. To
  withdraw only the AI proposal permission, run
  `deckent policy upgrade --template current --scope <id> --rollback --only ai-proposals`; without `--only` the newest addition,
  permission for AI to execute, is removed.
- **The Claude CLI's built-in plugins are trusted without inspection**, and its nonessential traffic is asked to stop, not
  verified. Plugins you installed are refused.
- **Some changes need a person at an interactive terminal**: secrets, protected settings, widening permissions or opening a closed
  mode, and trusting an MCP server. Scripts and AI are refused, and no request can be queued. Some decisions a person makes
  through a pipe or the SDK are labelled `ai-policy` in the audit; check the recorded person and rule.
- **Files that change during a check.** Mounts and paths are checked before an action, not watched afterwards; do not swap project
  folders while deckent works. The shell guard also refuses text such as `$DECKENT_HOME/x` inside single quotes.
- **A rolled-back audit history can go unnoticed.** A program under your account could restore an older history together with its
  local checkpoint. Export checkpoints with `deckent audit verify --export-checkpoint`, keep them on another device and compare.
- **Package approval has size limits.** A review over 16,384 UTF-16 code units cannot be approved for a single Run; it needs the
  reusable approval, which is refused while project and installation settings share one file. Sealed packages share a 2 GiB store
  by default (`installation.sealedPackageStoreMaxBytes`).

## Data, backup and key store

- **Backups are only partly encrypted.** The ledger and the state archive are readable files; store sets on encrypted storage and
  keep the passphrase apart. Every attached project has its own ledger and needs its own backup. Creating, verifying and restoring
  need one permission that covers all scopes; a refusal or an approval rule in any scope stops them. `deckent backup` lists only
  the default folder; name other sets with `--set` and an absolute path.
- **After a restore**, scheduled backups are off: choose `backup.schedule` again. Provider keys, sign-ins and the backup
  passphrase are not in the set; enter them again. The set does hold deckent's own authority key, encrypted. Stop the service
  first with `deckent runtime shutdown`.
- **Never run a copy beside the original.** A clone with the same machine identity and path is accepted as the original, a
  snapshot brings back withdrawn permissions, and an old computer can still open its copy of the key store. A restore without
  project identity recovers data only; external writes stay stopped.
- **An upgraded ledger cannot be opened by an older deckent.** Going back means restoring the backup taken before the upgrade. The
  daily schedule takes no fresh one, so create a backup yourself or choose `before-upgrade`.
- **A project vault that loses its ownership record stays locked** and no command repairs it. Keep the vault folder: the keys are
  still in it.
- **The encrypted key store needs one computer with a local disk and a machine identity.** It does not open on folders it
  recognizes as network or shared, `/mnt/c` in WSL included; inside a container that origin can be invisible and the disk then
  counts as unrecognized, so do not put the store there. In containers name a persistent file in
  `installation.machineIdentity.source`. On btrfs, xfs, virtio and other unrecognized disks a person confirms the store once, a
  swapped disk can go unnoticed and ChatGPT sign-in does not work; this was tested only with simulated disks. There is no ready
  connector for vault products. Up to 16 installations of one account can share the store, and each can read and delete every key.
- **Moving or restoring the key store.** It moves only if its files match the signed record, and cannot return to a former path
  after keys change. Sign in to ChatGPT again afterwards. Stop all deckent processes before you restore its files. While a ledger
  upgrade waits, only a limited number of key decisions can be recorded; start the service to make room.
- **Keep configuration folders separate and in place.** If project and installation settings share one file, a restore can mix
  them and project-only writes are refused. The global folder must not be a symbolic link or move during setup, sign-in or a
  write. Secret references (`$DECK:`) work only in the installation configuration.
- **Deleting a memory does not delete every copy.** `deckent memory purge` leaves copies in worker output, the frozen context of
  Runs, existing backups and at the second model provider. Old text can also remain in the database's write log while other
  processes read it.
- **Processes that use the same ledger share one local database.** `ATTEMPT_STORE_BUSY` means the write was refused: retry the
  same command or raise `storage.sqlite.busyTimeoutMs`. `ATTEMPT_STORE_OUTCOME_UNKNOWN` means it may have happened: check the
  record first and keep the original command id.

## Models, subscriptions and spending

- **Subscription use you may not see.** In Codex text chat and Brain the CLI can start helper agents whose quota use deckent does
  not see. One Codex sign-in runs at most eight workers and Claude one; separate installations do not coordinate a shared sign-in.
  After a plan limit, a process that left its group can run until the container deadline.
- **What the USD budget covers.** Each scope has one budget shared by all providers. Subscriptions and local models do not count
  against it, and Codex and Cursor workers show no cost. Recorded spend can differ from your invoice. A paid call that ends
  without usage data can keep its reserve; a person resolves it at an interactive terminal with
  `deckent models reconcile-spending --input <file>`. Check OpenRouter's credit limit and "Prevent overrides" setting yourself.
- **Remote models need a verified USD price.** Zhipu GLM China is refused for this reason, and DeepSeek counts at its peak price.
  A model server on another machine also needs HTTPS and a price row in the catalog.
- **ChatGPT browser sign-in serves chat only**, on Linux or WSL with a private local folder; for workers use the Codex CLI
  sign-in. Over SSH forward the callback port, or use the Codex CLI device code. After it expires the sign-in may be unavailable
  for a while. If a sign-in is lost while a worker starts, the attempt can be reported as unknown; inspect it before repeating.
- **Which CLI sign-ins connect.** An npm-installed Codex connects automatically only on Linux x64 with the standard layout;
  otherwise pass a verified path with `--executable`. A sign-in folder outside deckent's state serves only single model calls; for
  chat and workers sign in again without `--config-dir`, then connect the same model again, also without it.
- **When connecting or consenting stops half-way.** If policy requires approval for connection profiles, a consent change never
  completes; allow that write and reconnect. Some work kinds can stay on the old profile, and other models are not moved when a
  connection is repeated: run the repair command the result shows. JSON, MCP and SDK results do not name it. If settings change
  while an activation waits, approve the new request.
- **Provider evidence has limits.** deckent cannot always prove which model a Codex or Cursor worker used, and sees only the
  actions Codex reports; the sandbox is the real boundary. A Codex worker in Docker can change its own model log: a
  `client-reported` model is a claim, not a check, and work can be accepted without a model name. If Cursor renames a model, its
  attempts wait until you register a new catalog; the packaged one lists only a few models. "Verified" is the last recorded check,
  and doctor may ask for a Codex update you already made.
- **MCP servers.** Remote servers that need OAuth sign-in are not supported. A project's `.deckent/mcp.json` reads only a few
  basic environment variables. `deckent mcp import` takes every server of the chosen client; remove the extras with
  `deckent mcp remove`.
- **Shadow mode is not free.** With memory verification or automatic recovery set to `shadow`, deckent still calls a model, sends
  it data and can cause cost.

## Work, approval and delivery

- **Delivery works for one configured Git repository.** Results of work on business systems are not delivered this way. Writing
  into your files needs Linux, Git 2.40+, the repository's top folder and no Git filters; otherwise set `execution.deliveryMode`
  to `reference`. A checked-out branch, often `main`, cannot be a target. Delivery is refused when the target moved, the patch is
  outdated or other accounts can write to the Git folder; nothing is rebased for you. The queue does not read branch protection on
  a remote server: list branches to protect in `execution.adoption.protectedTargets`. Key files such as `.pem` and `.key` are
  never delivered.
- **Overlapping work.** Different Runs, or a Run and you, can edit the same files; the conflict appears only at delivery. The plan
  card does not name the repository, so do not change `execution.workTargets` while a card is open.
- **After an expiry, stop or cancellation.** A restarted attempt begins without earlier edits, and a step shown as cancelled may
  already have changed files or records. The restart check sees only effects recorded by the worker, not deliveries or outside
  calls. Check the target system before repeating work, and repeat a direct delivery with its original ids. Protected worker
  verification and recovery after a killed container are not yet accepted on an assembled release.
- **A lost worker keeps its slot.** Automatic recovery starts off; release the slot with `deckent run cancel` once the process is
  gone. If the service log names an environment check container whose removal it could not confirm, remove only that one with
  `docker rm --force <name>` and restart the service. A long quiet command can look stalled; raise the silence limit for such
  work.
- **Approved but not started.** If the service stops between your approval and the start of an AI-proposed job, first check
  whether the Run was recorded: cancel it and reconcile any uncertain effect, then propose it again with new ids. If access or
  files change while you approve, check the approval status before repeating the decision.
- **Read the plan card.** Workers ignore project instructions until you trust them; with a configured Git target the version
  committed on its base branch counts, otherwise the file in the project folder. and `/do` does not warn; check
  `deckent coding instructions status`. The planner can choose too wide a work class, cards usually do not declare risk and undo,
  and a worker without a report channel can be accepted without a report.
- **Start limits** are off by default, capped at 200 jobs and 92 days, and usable by any program of your account. Their folders
  decide what starts and is delivered unasked, not what a worker can read or change in its workspace. Turning the setting off
  blocks only new starts. After a rule change an old limit can still look active: run `deckent permit withdraw`, which also tries
  to stop its open jobs, then draw a new one. If policy denies a person `model-invocation/inspect-content` for the planning model,
  both chat proposals and `/do` are refused; that permission is needed.
- **Delivery windows.** There is no rollback window: use `deckent task integration-rollback` with the ids shown, while files still
  hold the delivered content. The window cannot start a verification Run, searches only 200 and may list unrelated ones; start one
  with `deckent run create --verify-delivery <delivery-id>` and name its result in `deckent task integration-adopt` with
  `--verification-run <run-id>`. A single pasted `y` line can count as your yes in command-line questions. Files named
  `.deckent-*.aside` can remain; delete those you do not need.
- **Inside a worker.** Git commands that write the index, such as `git restore`, fail. A task rejected because of your environment
  still counts against the agent's statistics.
- **Two ways to deliver without a card for each patch.** `execution.adoption.workPermit` (off by default) lets the yes on a plan
  also deliver its small parts. A delivery order typed in the terminal can last after the terminal closes, until it expires or is
  withdrawn, and with a configured system check it accepts work whose own check was unconfirmed without showing the patch. Before
  a delivery starts you can withdraw it by holding, setting aside, closing or refusing the job. A `delivery` field in proposal
  JSON queues the accepted parts, can queue a delivery that stopped before any effect again within a limit, and can start one more
  worker after a conflict: only a person can send it and each delivery still asks.
- **The sensitive-file check reads names, not content.** Add your own places to `alwaysAskPaths`. Size limits apply to each part,
  there is no total for the job, and a change you refused can arrive with a later part built on it; review dependent patches too.
- **A delivery conflict can run a second worker.** After `/deliver` or a `delivery` field in proposal JSON, a suitable task is
  tried once more by default and uses extra quota or money. Set `targetQueue.reattempts` to `0` to prevent it.

## ERP and operations

- **No ready ERP connector is included.** The generic HTTP target sends no credentials, so an ERP that needs sign-in needs your
  own adapter. Team and Enterprise packages (SSO, fleet management, central policy, two-person handover) are not available yet.
  ERP results stay in the ledger, not as separate audit events.
- **Operations are basic.** You enter them as JSON (`--example` and `--schema` help), cannot list past ones, and see the fields
  sent, not a before-and-after view. A read returns only the record version. Some refusals show only a code. Keep each command id
  for `deckent operation inspect`, which policy must allow directly.
- **Undoing or verifying old operations.** A compensation is refused if the target address changed or the record has no service
  binding. Old records without identity fields, or evidence over 16 MiB, cannot be verified in Desktop.
- **A lost project identity stops configured ERP writes** with `PROJECT_IDENTITY_UNAVAILABLE`. Only a verified full backup brings
  it back.

## Platforms and setup

- **Supported: Linux x86_64, and Windows through WSL2**, with Node.js 24.22.3+ or 26.13.1+ (not 25). Native Windows, macOS and
  arm64 are not supported: the service, backup and sandbox do not work or are unproven there, and macOS cannot verify a person at
  the terminal.
- **Not released yet:** an npm package, a Desktop app, a Dashboard, a remote HTTP API, and Hub search or publishing. Install from
  source, use the terminal, the command line, MCP or the SDK, and verified offline bundles. Skills that need files besides
  `SKILL.md` do not run.
- **Not proven yet:** full acceptance of the main journeys on an assembled release, first use on a clean machine without help,
  large scale and queue load, and long real use of memory, agent evolution and automatic recovery (off by default, with
  provisional thresholds). The terminal was not tried on physical Windows Terminal, macOS Terminal, VS Code or tmux. Try your own
  volume on a test installation first.
- **Docker is still needed** for a second provider in setup and for Docker workers. Installing Docker from setup covers only
  listed Ubuntu and Debian releases and was not tried with a real install. If a toolchain update stops with
  `WORKER_IMAGE_CONSENT_MISSING`, give consent on the worker card in `/setup`.
- **Service and computer changes.** Permissions are tied to the computer's name; after a rename restore the old name, and give
  containers a fixed `--hostname`. Two WSL distributions with the same user id and project path block each other. The service
  reads environment variables and identity only at start, so run `deckent runtime restart` after changing a variable; after
  setting `service.identity` stop it once by hand. If a restart times out, run it again. Services not run by systemd are restarted
  through their own manager, and open terminals and MCP clients keep the old build until reopened.
- **Interrupted setup.** If the first setup stops while writing its identity, leave that folder untouched and use a new one. A
  damaged shared registration is not repaired automatically and blocks the global folder; restore it from backup. If setup reads
  keys from the environment, select the store with `deckent secret store`. `CONFIG_WRITE_LOCKED` clears after ten minutes; do not
  delete the lock.

## Installation moved

- **Repairing a moved installation.** In a registered source that is still in its recorded place `--keep` and `--new` are refused
  to protect attached projects. In a moved source `--new` is not refused and must not be used. In both cases run
  `deckent terminal attach --relocate --scope <id> --apply`. In a project that is not the registered source,
  `deckent init identity --keep` is enough. An attached project on another disk can stop after a restart; run
  `deckent terminal attach --relocate --scope <id> --apply` in its own folder. A move can succeed with a gap in its audit record;
  check the audit, but do not repeat a move only to fill the gap. Without a machine identity, as in some containers, a person is
  asked at every disk number change; set `installation.machineIdentity.source`.
- **Withdrawing an attached project can be final.** After a restart or move updates the registration, a connection withdrawn with
  `--revoke` or `--detach` cannot be restored. Registering another installation after `--unregister` drops the old project list,
  so restore, back up or uninstall those projects first. `--register --expect` can drop a project whose folder reappears while the
  card is open. An attached project cannot change its path.
- **Who can confirm a move.** A policy rule that allows moved installations is copied with the policy, so a copy can accept
  itself; add it only when needed. An AI tool with its own terminal and no known marker counts as a person; declare it in
  `cli.agentEnvironment`. Company policy cannot stop a person at a terminal from keeping the identity.

## Core layers

- **Memory, agents and recovery.** Automatic memory learns only from `small` work. One maker is enough to collect candidates;
  verifying them automatically needs a connected model from a second maker, which receives the text. Otherwise use
  `deckent memory review`. A person promotes each new agent and nothing is narrowed automatically yet. Automatic recovery needs
  your own exact policy rule. Policy decisions are recorded, but nothing reviews them live. The start time of hand-written
  standing approvals is not shown.
- **BeUser walks** need Linux with Docker. A walk cannot confirm that an action was authorized or safe, reports branches it cannot
  prepare as unknown, can call a legitimate repeat "stuck", and can stop early on estimated tokens. A sealed BeUser installation
  refuses backup, restore and ledger upgrade. Check its evidence before you treat a result as a defect.
- **For integrators.** The SDK still exports low-level configuration writers; use only the managed functions. CPU and memory
  figures of native workers are estimates, not a basis for billing.

## Hub packages and uninstall

- **Uninstall runs only on Linux.** "Delete everything" is complete only when the data is inside the project folder; changed,
  unknown and Git-tracked files and shared worker images stay and are listed. A policy that requires approval refuses it; ask for
  a direct allow. With `--all --force` open Runs are cancelled, approvals refused, queued deliveries withdrawn and waiting
  workspaces archived and removed; uncertain outside effects are not resolved. Keep the `.archive` and `.archive.json` files
  beside the removal backup and restore into the original project folder, or the restore can stop. If it ends with
  `UNINSTALL_PLAN_CHANGED` or an unknown result, run it again.

## Reported, cause not confirmed

- **Rare reports.** A worker once said "not a git repository" although one was there, and a stopped Run once showed `cancelled`. A
  race while the installation identity is first published, a slow clock drift, and running setup again on a repaired moved
  installation are not tested. If you meet one, keep the Run id and the worker's output and report it.

## Small defects in the interface

- **Keys and clipboard.** On a slow remote link an arrow key can arrive as Esc and refuse a card; use letter or number keys.
  Copying depends on your terminal and stops at 64 KiB; hold Shift and drag instead. The bell needs focus reporting
  (`focus-events` in tmux). While an editor is open with Ctrl+G, no cards are shown.
- **Language and wording.** A model can answer in English although your language is requested. Stored card summaries use the
  installation language and some build messages are English only. After a switch to another planner the quality note can name the
  first model, and a word can appear after the tool line.
- **Lists and monitoring.** Run lists and short ids cover recent Runs only; use the full id for older ones. Some lists show
  "Untitled run", leave out branches and pools beyond their limit without saying so, or hide pools you may not inspect. The
  monitor shows a Git commit, not a release or start time, and uses some CPU when idle. `deckent workers watch` cannot select a
  row. Commands take about half a second to start.
- **Commands that behave unevenly.** In a folder without an installation only plain `deckent` offers setup. `models connect` and
  `models activate` refuse ids that start with `-`; use `/model` or the SDK. Work whose check was not confirmed is accepted in the
  terminal, not in Desktop, and only while its patch is kept; otherwise refuse or close it.
