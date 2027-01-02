# Known limits

[Türkçe](known-limits.tr.md) · [Upgrade notes](upgrade-notes.md)

Faults and limits of the current version, with what you can do about each. Features that are not built yet are not
listed here; ordinary notes for daily use are in [usage notes](usage-notes.md).
deckent is a pre-release without a date promise. A fixed limit is removed from this page. Notes about moving
between versions are in the [upgrade notes](upgrade-notes.md); the longer text this page replaced on
2026-12-31 stays readable in its last version ([English](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.md), [Turkish](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.tr.md)).

## Most important

- **Other programs under your account.** deckent cannot reliably tell you from another program of the same operating-system
  account that imitates a terminal, and native programs without a sandbox can use the service as you. Such a program can answer
  approvals, change policy or identity files, run `deckent init identity --new` and confirm a moved installation. An AI tool with
  its own terminal counts as a person until you declare it in `cli.agentEnvironment`, and a policy rule that allows moved
  installations is copied with the policy. Run software and agents you do not trust under a separate account without Docker or
  sudo.
- **Accepted code is not independently checked by default.** Acceptance rests on the exit status, the kept patch and the worker's
  own checks. Edits merged automatically can still be logically wrong. Review changes, or set `execution.adoption.verification`
  with `required: true`.
- **A Run's budget is checked only before it starts.** The card says so. It does not stop the work later; one Run can use the
  whole budget of the scope. Keep that budget small and set a credit limit at your provider.
- **Subscriptions can spend paid extra usage.** If your account allows it, Claude chat continues on paid extra usage after a
  notice, and deckent cannot see the amount. `stop-at-limit` in `models.headless.paidExtraUsage` stops only after the CLI reports
  the limit, so a charge can come first or go unreported, and a crash can lose the record. To rule it out, turn extra usage off in
  your provider account. The Codex credit check covers only the moment of activation.
- **A damaged Run record keeps its places.** It counts as one place per task and is named in the Run list and in doctor; other
  work starts. New work still stops when damaged records fill the pool or when the pool of a record cannot be read. No command
  repairs a single record: raise the pool with `deckent pool set-capacity` or restore a backup.
- **macOS: saved keys cannot be read since beta.2.3.** The encrypted key store does not open there and there is no way out
  afterwards. Do not upgrade an existing Mac installation that uses that store. Keep a safe copy of every key. In a new
  installation supply keys through environment variables.
- **Chat edits have no undo.** The chat changes files directly, scripts and tool settings included, and a simultaneous write by
  another program can be lost if it lands in the last moment before deckent saves. Use version control and review the diff.
  Setting `terminal.directWork` to `false` prevents this only in a project with a configured worker registry.
- **An uncertain ERP write blocks its record.** If the target cannot confirm it (HTTP 202 counts as unconfirmed), first enable
  `idempotencyLookup` on the target and resend the same command with the same id once it can answer. Otherwise a person closes it at
  a terminal with `deckent operation declare`, a reason and an evidence file; the permission is granted by name. **Check the queue of
  the ERP first:** if it applies the old write after you closed it, a new operation can have a second effect. A declaration is final.
  The target must answer 404 only when it surely never received the key; a 404
  for a pending write makes deckent send it again. Use targets that answer 202 only in a trial environment.

## Security and secrets

- **Isolation depends on your computer.** With API or local models, shell commands run unconfined, after a notice, when no sandbox
  works; set `terminal.shell.realm` to `require-sandbox` to refuse instead. Subscription chats always need a sandbox and have no
  full access mode. Ubuntu 24.04+ can block bubblewrap; an administrator can install version 0.12+ with an AppArmor profile. With
  only Landlock, full access is refused, projects over 20,000 entries have shell commands refused, and full isolation can be
  missing. After its approval expires, an attempt whose shell command ran on the host or under weakened isolation cannot restart.
- **Cursor workers and Codex in Docker use their own tools without a question for each call.** Only the container, the checkout
  and the delivery check contain them. Prefer a connected Claude or Codex worker; its cards offer one-time approval, so repeated
  requests ask again.
- **Sign-ins inside worker containers.** A Cursor worker receives your access token, so code running there could use it. In a
  Codex Docker worker any process can spend your subscription, up to 1,024 requests per attempt, without seeing the token. Claude
  subscriptions have no Docker worker.
- **Secrets in project files.** Before work starts deckent finds recognizable key formats, and in Git history the secret values
  configured in deckent, but not plain passwords, other secrets in Git history, or data compressed inside dependency folders; in
  declared dependencies, known secret values, refused key files, and private keys or certain provider tokens inside recognized
  binary formats stop the work; other secret-like text there is only listed for you to review. An unrecognized secret you approve
  can be sent to the model provider, and a reusable approval covers later workers too; withdrawing it does not stop running ones.
  A worker may read all of these, including instruction files kept in Git history. Remove secrets from history, rotate them and
  use a secret store. A config key ending in `secret` or `token` blocks a worker even when its value is only a name: write it as a
  reference such as `${DB_PASS}` or end the key in `Name`.
- **Full access hides only known credential locations.** Custom-named keys and unusual folders in your home stay readable.
  Protecting a sign-in file does not hide the other settings in its folder. Keep such files elsewhere.
- **Workers share the host kernel**, in Docker or in the Linux sandbox; a kernel escape is not contained. Use a separate machine
  for untrusted work. Docker workers reach only their model provider, so do not bind folders that hold another service's socket.
- **External MCP clients share your AI's permissions**, including model calls within your budget; denying them also stops the
  built-in agent. Connect only clients you trust.
- **The Claude CLI's built-in plugins are trusted without inspection**, and its nonessential traffic is asked to stop, not
  verified. Plugins you installed are refused.
- **Some of your decisions carry the wrong label.** Decisions a person makes through a pipe or the SDK can be labelled `ai-policy`
  in the audit; check the recorded person and rule.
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
- **After a restore**, scheduled backups are off, and the result says so: choose `backup.schedule` again. Provider keys, sign-ins
  and the backup passphrase are not in the set; enter them again. The set does hold deckent's own authority key, encrypted. Stop
  the service first with `deckent runtime shutdown`.
- **Never run a copy beside the original.** A clone with the same machine identity and path is accepted as the original, a
  snapshot brings back withdrawn permissions, and an old computer can still open its copy of the key store. A restore without
  project identity recovers data only; external writes stay stopped.
- **A project vault that loses its ownership record stays locked.** Keep the vault folder: the keys are still in it. If you have a
  copy of its `project.json`, put it back at its exact path; no command rebuilds the record.
- **The encrypted key store needs one computer with a local disk and a machine identity.** It does not open on folders it
  recognizes as network or shared, `/mnt/c` in WSL included; inside a container that origin can be invisible and the disk then
  counts as unrecognized, so do not put the store there. In containers name a persistent file in
  `installation.machineIdentity.source`. On btrfs, xfs, virtio and other unrecognized disks a person confirms the store once, a
  swapped disk can go unnoticed and ChatGPT sign-in does not work; this was tested only with simulated disks. There is no ready
  connector for vault products. Up to 16 installations of one account can share the store, and each can read and delete every key.
- **Moving or restoring the key store.** It moves only if its files match the signed record, and cannot return to a former path
  after keys change. Stop all deckent processes before you restore its files.
- **Keep configuration folders separate and in place.** If project and installation settings share one file, project-only writes
  are refused and only a backup set of the same layout can be restored there. Restoring such a set into separate folders can write
  installation settings into the project file, and a set whose project file refers to a stored secret (`$DECK:`) can restore and
  then be refused when deckent opens. The global folder must not be a symbolic link or move during setup, sign-in or a write.
- **Deleting a memory does not delete every copy.** `deckent memory purge` leaves copies in worker output, the frozen context of
  Runs, existing backups and at the second model provider. Old text can also remain in the database's write log while other
  processes read it.

## Models, subscriptions and spending

- **Subscription use you may not see.** In Codex text chat and Brain the CLI can start helper agents whose quota use deckent does
  not see. One Codex sign-in runs at most eight workers and Claude one; separate installations do not coordinate a shared sign-in.
  After a plan limit, a process that left its group can run until the container deadline.
- **What the USD budget covers.** Each scope has one budget shared by all providers. A paid call that ends without usage data can
  keep its reserve; a person resolves it at an interactive terminal with `deckent models reconcile-spending --input <file>`.
- **What a job's spending limit covers.** It holds new paid calls deckent makes for that job; today that is only the decision about a
  lost worker. Subscription and local workers, chat and planning are outside, and a call already sent finishes. The limit of a waiting
  job cannot be raised: resume it, or close it and propose again.
- **Remote models need a verified USD price.** Zhipu GLM China is refused for this reason, and DeepSeek counts at its peak price.
- **ChatGPT browser sign-in serves chat only**, on Linux or WSL with a private local folder; for workers use the Codex CLI
  sign-in. Over SSH forward the callback port, or use the Codex CLI device code. If a sign-in is lost while a worker starts, the
  attempt can be reported as unknown; inspect it before repeating.
- **Which CLI sign-ins connect.** An npm-installed Codex connects automatically only on Linux x64 with the standard layout;
  otherwise pass a verified path with `--executable`.
- **When connecting or consenting stops half-way.** Some work kinds can stay on the old profile, and other models are not moved
  when a connection is repeated: run the repair command the result shows. JSON, MCP and SDK results do not name it.
- **Provider evidence has limits.** deckent cannot always prove which model a Codex or Cursor worker used, and sees only the
  actions Codex reports; the sandbox is the real boundary. A Codex worker in Docker can change its own model log: a
  `client-reported` model is a claim, not a check, and work can be accepted without a model name. If Cursor renames a model, its
  attempts wait until you register a new catalog; the packaged one lists only a few models.
- **MCP servers.** Remote servers that need OAuth sign-in are not supported.

## Work, approval and delivery

- **Delivery works for one configured Git repository.** Results of work on business systems are not delivered this way. Writing
  into your files needs Linux, Git 2.40+, the repository's top folder and no Git filters; otherwise set `execution.deliveryMode`
  to `reference`. The queue does not read branch protection on a remote server: list branches to protect in
  `execution.adoption.protectedTargets`. Key files such as `.pem` and `.key` are never delivered.
- **Overlapping work.** Different Runs, or a Run and you, can edit the same files; the conflict appears only at delivery. The plan
  card does not name the repository, so do not change `execution.workTargets` while a card is open.
- **After an expiry, stop or cancellation.** A restarted attempt begins without earlier edits, and a step cut short may already
  have changed files or records; it then carries a warning. The restart check sees only effects recorded by the worker, not
  deliveries or outside calls. Check the target system before repeating work, and repeat a direct delivery with its original ids.
  Protected worker verification and recovery after a killed container are not yet accepted on an assembled release.
- **A lost worker keeps its slot.** Automatic recovery starts off; release the slot with `deckent run cancel` once the process is
  gone. If the service log names an environment check container whose removal it could not confirm, remove only that one with
  `docker rm --force <name>` and restart the service. A long quiet command can look stalled; raise the silence limit for such
  work.
- **Approved but not started.** If the service stops between your approval and the start of an AI-proposed job, first check
  whether the Run was recorded: cancel it and reconcile any uncertain effect, then propose it again with new ids. If access or
  files change while you approve, check the approval status before repeating the decision.
- **Read the plan card.** Workers ignore project instructions until you trust them; with a configured Git target the version
  committed on its base branch counts, otherwise the file in the project folder counts. Queueing a job does not warn; check
  `deckent coding instructions status`. The planner can choose too wide a work class, and a worker without a report channel is
  accepted without a report, which the result says.
- **Start limits** are off by default, capped at 200 jobs and 92 days, and usable by any program of your account. Their folders
  decide what starts and is delivered unasked, not what a worker can read or change in its workspace. Turning the setting off
  blocks only new starts. After a rule change `deckent permit status` says what now asks; to renew the limit run
  `deckent permit withdraw`, which also tries to stop its open jobs, then draw a new one.
- **Delivery windows.** There is no rollback window: use `deckent task integration-rollback` with the ids shown, while files still
  hold the delivered content. The window cannot start a verification Run; start one with
  `deckent run create --verify-delivery <delivery-id>` and name its result in `deckent task integration-adopt` with
  `--verification-run <run-id>`. A single pasted `y` line can count as your yes in command-line questions.
- **Agent statistics.** A task rejected because of your environment still counts against the agent; the card says so and names the
  command that closes stopped work without a mark.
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
- **The order of chained deliveries matters.** If you deliver the later task first, delivering the earlier one brings its old
  change back. deckent warns before that and asks you; a card already open in another terminal is not refreshed. Deliver in order.
  A direct delivery into your working folder refuses a restored file instead of undoing it.
- **Stopping the service while a permitted part is being delivered.** If that delivery did not take effect, the part no longer arrives by
  itself under your permit: deckent asks you with a card.

## ERP and operations

- **No ready ERP connector is included.** The generic HTTP target sends no credentials, so an ERP that needs sign-in needs your
  own adapter. ERP results stay in the ledger, not as separate audit events.
- **Operations are basic.** You enter them as JSON (`--example` and `--schema` help), cannot list past ones, and see the fields
  sent, not a before-and-after view. A read returns only the record version. Some refusals show only a code. Keep each command id
  for `deckent operation inspect`, which policy must allow directly.
- **A lost project identity stops configured ERP writes** with `PROJECT_IDENTITY_UNAVAILABLE`. Only a verified full backup brings
  it back.
- **Hidden characters in a tool result.** Showing them to the model needs a second card, which only the terminal that started the turn
  can approve. In Desktop and for workers the result stays hidden. Asking again in the terminal runs the tool again. If the same Desktop
  turn also started a job, the explanation is not shown.
- **Secret-like text on approval cards.** If secret-like text hides part of a worker's command, yes stays closed, also for an
  ordinary sign-in header that takes its token from a variable; have the worker use a script or a settings file instead.
  When a file is written, a part of one line can still stand under `[REDACTED]`: you see the label, not the text. Read the file afterwards.

## Platforms and setup

- **The delivery queue has no measured capacity.** Try your own volume on a test installation first.
- **A toolchain update can stop** with `WORKER_IMAGE_CONSENT_MISSING`. Give consent on the worker card in `/setup`.
- **Service and computer changes.** Permissions are tied to the computer's name; after a rename restore the old name, and give
  containers a fixed `--hostname`. After setting `service.identity` stop the service once by hand. If a restart times out, no new
  service was started and the old one may still be closing: check `deckent runtime`, then run the restart again.
- **Interrupted setup.** If the first setup stops while writing its identity, leave that folder untouched and use a new one. A
  damaged shared registration is not repaired automatically and blocks the global folder; restore it from backup. A settings lock
  left by a killed command of an older version clears after ten minutes; do not delete it.

## Installation moved

- **Repairing a moved installation.** In a registered source that is still in its recorded place `--keep` and `--new` are refused
  to protect attached projects. In a moved source with attached projects `--new` is refused too. In both cases run
  `deckent terminal attach --relocate --scope <id> --apply`. In a project that is not the registered source,
  `deckent init identity --keep` is enough. An attached project on another disk can stop after a restart; run
  `deckent terminal attach --relocate --scope <id> --apply` in its own folder. A move can succeed with a gap in its audit record;
  check the audit, but do not repeat a move only to fill the gap. Without a machine identity, as in some containers, a person is
  asked at every disk number change; set `installation.machineIdentity.source`.
- **Withdrawing an attached project can be final.** After a restart or move updates the registration, a connection withdrawn with
  `--revoke` or `--detach` cannot be restored. Registering another installation after `--unregister` drops the old project list
  after a card that names them, so restore, back up or uninstall those projects first. An attached project cannot change its path.

## Core layers

- **Shadow mode is not free.** With memory verification or automatic recovery set to `shadow`, deckent still calls a model, sends
  it data and can cause cost.
- **Withdrawn publisher trust is final.** A scope cannot trust a revoked key again; its next package needs a new key.
- **An upgrade of the first agents has no way back in that scope.** An earlier version is not installed over a later one. An
  upgrade is also refused if it is signed with another key, or if you changed or retired an installed member; use another scope.
- **Worker load figures are estimates.** CPU and memory of native workers are not a basis for billing.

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
  Copying depends on your terminal and stops at 64 KiB; hold Shift and drag instead.
- **Language and wording.** A model can answer in English although your language is requested. Some build messages are English
  only, and a word can appear after the tool line.
- **Lists and monitoring.** Run lists show the newest Runs and say so when older ones are left out. Some lists hide pools you may
  not inspect. The monitor uses some CPU when idle. `deckent workers watch` cannot select a row. Commands take about half a second
  to start.
- **Commands that behave unevenly.** Work whose check was not confirmed is accepted in the terminal, not in Desktop, and only
  while its patch is kept; otherwise refuse or close it.
