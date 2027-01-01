# Upgrade notes

[Türkçe](upgrade-notes.tr.md)

Moving between versions of deckent. Current limits are in [known limits](known-limits.md). Back up first: an upgraded ledger cannot be opened by an older version.

- **Upgrade in order: beta.2 → beta.2.1 → beta.2.2 → beta.2.3, without skipping a release.** beta.2 is the reader release; it creates none
  of the new-format binding, attachment, audit or native-call observation records. Those writers come in beta.2.1, except plan-usage v2 for model calls,
  which beta.2.2 writes, and the rebinding audit record, which beta.2.3 writes. The paid-usage config key and the narrow revocation edits to existing new-format records are explicit exceptions.
  beta.2.1 does not read the records of the personal secret store's second wave, of delegation that does not travel with a copy or of
  control of `init identity --new` (an earlier text said it did): their readers come in beta.2.3 with their designs, and their writers
  in beta.2.4. beta.2.2 rolls back only to beta.2.1. beta.2 cannot enforce this release order.

## Upgrading from beta.2.2

**Before step 1, if you use the encrypted key store,** make sure that you have a safe copy of every key: keys are not in backups, and beta.2.3 keeps the store closed in more cases.

- On macOS the store does not open at all. Do not upgrade an installation that uses it.
- On a network or shared disk, move the store to a local disk first.
- Without a machine identity, as in many containers, name a persistent file in `installation.machineIdentity.source` first, the same one in every installation of the account.
- During adoption, cancel a card that offers to start an empty store if you saved keys before, and cancel a card that speaks of a move if you moved nothing. Correct the machine identity instead.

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

**Going back to beta.2.2.** Let running work finish first; beta.2.2 can treat the lock file that beta.2.3 leaves beside a shared Codex sign-in as busy. Everything recorded after the backup is lost; check external effects first.

1. In every project: `deckent runtime shutdown --reason "back to beta.2.2"`.
2. Install beta.2.2.
3. In every project: `deckent backup restore --scope <scope> --set <backup-folder> --target <project-folder>`. Replaced files stay beside the new ones as `<name>.damaged-<id>`.

The keys are not part of this backup and stay in the store. Conversations saved in beta.2.3 are missing from `/resume`; see “Terminal sessions after going back a version” below.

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

## What changes with beta.2.3

- **Worker assignment and rollback.** New subscription tasks and pending proposals record the source of the CLI version. Older readers can reject a pending proposal with `RUN_PROPOSAL_CORRUPT`. After the first new subscription task, they can report `RUN_STORE_CORRUPT` even for older Runs in the same pool. This also applies when no model was skipped. A v3 assignment seal records version comparisons for skipped candidates. Back up the ledger before upgrading. To roll back, stop the service and restore the pre-upgrade backup. Later records will be lost. Reconcile external effects before resuming work.
- **Ledger v81 upgrade.** The service backs up the ledger before indexing earlier work. Allow time and disk space for the backup and indexes. Upgrade clients with the service. Older cards cannot acknowledge earlier work. For older chats, identification depends on a saved work tool call. An older service could record a normal finish after a disconnect. The upgrade cannot reconstruct delivery from that record. Check any order whose confirmation you missed before requesting it again. If neither the call nor an intent was recorded, check the original order in the target system before repeating it. Stop the service and restore the pre-upgrade backup to go back. Reconcile later work at the target first because restoring loses newer records.
- **Ledger v79** allows a worker failure code in the dispatch record. Older versions refuse this ledger with `ATTEMPT_STORE_VERSION`.
- **Ledger v80 upgrade.** Before accepting connections the service backs up an older ledger with `VACUUM INTO`. The upgrade validates every Run once, marks unreadable rows and builds a scoped list index in one transaction. Allow time and disk space for the backup, migration journal and larger ledger. A conflicting schema stops the upgrade. To downgrade, stop the service and restore the pre-upgrade backup. Later writes are lost. Reconcile external effects before restarting.
- **A running service keeps the previous model lists after an upgrade.** After fixing any conflicts, run `deckent runtime restart`
  and check the running build with `deckent runtime describe` before starting new work.
- **Custom worker candidate lists need a review when upgrading to beta.2.3.** The Core lists changed version because the 5.6 models now
  come first: `light` 2 → 3, `standard` 3 → 4, `deep` 4 → 5. An installation overlay that replaces one of them still names the old
  version, so planning is refused with `WORK_CLASS_OVERRIDE_DENIED` until you update it. Nothing is overwritten for you. *Workaround:*
  inspect `admission.registry.workClasses` with `deckent config get admission.registry.workClasses`. Compare your restrictions with
  the new Core list. In the layer where you set it, name the Core version it replaces and give your list a higher version.
  For `standard`, use `"version": 5, "override": { "previousVersion": 4 }`.
  A plan that waits for your answer during the upgrade must be planned again.
- **A custom 5.6 role row can block commands after upgrade.** Core now has that row at version 1. Even an identical row without
  a version check conflicts. `deckent doctor` reports `MODEL_ROLE_OVERRIDE_DENIED`. Inspect `deckent config get model_roles --global --json`.
  To keep your restriction, add `"override": { "previousVersion": 1 }` and a higher row version. Write the complete corrected section
  with `deckent config set model_roles '<JSON>' --global --scope <id>`, preserving other rows. To use Core’s roles instead, remove
  only the redundant row with `deckent config unset model_roles.overlays.I.models.J --global --scope <id>`. Replace I and J with the
  zero-based overlay and model indexes. If several rows conflict, correct them together. Normal permissions and approvals apply.
- **GPT-6.3 Astra role upgrade (model-roles-2026-12-18).** Existing activations now also qualify for Brain, recovery decisions and memory evaluation. On `openai-api`, if `gpt-6.1-sol` and `gpt-6.3-astra` are the two callable candidates, recovery and memory evaluation now prefer Astra. Approval, billing priority and evaluator independence still apply. With only Astra active, recovery can now incur a paid call where it previously escalated to a person. Before upgrading, review any `model_roles` override of an Astra row on `codex-cli-subscription`, `openai-api` or `openrouter-api`. An override targeting row v1 is rejected (`MODEL_ROLE_OVERRIDE_DENIED`). To keep a restriction, review the roles and set `override.previousVersion` to 2 and the replacement row version to 3.
- On upgrade with a selected encrypted store on Linux, open `/provider` or run `deckent secret store adopt --scope <scope>`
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
- On upgrade, a person must accept the existing store as current once. Check its origin first. An earlier rollback
  at that point and a whole-machine image restored with its trust record cannot be detected. Stop all newer processes
  before returning to beta.2.2. It lacks this check. Changes made there can prevent the next upgrade from opening the file; see [Upgrading from beta.2.2](#upgrading-from-beta22).
- This decision also works while the ledger still waits for its upgrade, so a backup required before the upgrade can read its passphrase.
  The audit record stays in the signed machine record until the service has upgraded the ledger. It then moves there once.
  If that backup has no saved passphrase, the refused start names the commands. `deckent secret set BACKUP_PASSPHRASE --main` works
  before the upgrade, in your own terminal and with the encrypted store. From another store, move to the encrypted store first.
- If the encrypted store is selected but was never written, the same command offers to start it empty. Cancel if you saved keys
  before, and restore the encrypted file and its key from your backup first. The offer needs a location without a store file, key,
  sign-in binding, installation receipt or machine record. If only some of them are missing, the store stays closed.
- Name the same file in every installation of the account. With a different file, or when `/etc/machine-id` appears, changes or cannot be read,
  the store looks like one from another computer and stays closed. With a different file, name the file of the installation in the message,
  run `deckent init identity --keep`, then the adoption command. Otherwise restore the earlier `/etc/machine-id` state.
- If you moved nothing, correct `/etc/machine-id` or `installation.machineIdentity.source` instead: a move closes the store for all other installations until they join.
- From beta.2.3 the record of a project vault names the computer it was written on, as the same keyed digest that the installation identity uses, and the
  disk's own identity where deckent can read it (ext4). When only the disk device number differs, the vault opens without a question if that computer is
  proven now, the known disk is the same one and the project is still in its recorded folder (linked Git worktrees count as their main one); reading never changes the record. This holds for the data folder and the Git repository, each by itself.
- A vault from an earlier version gets this record with its first allowed key or permission change, while the device number is still the recorded one.
- If such a vault has already closed (`SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE`) because the disk device number changed and it holds no computer record yet, a person runs `deckent secret handover --scope <scope>` in the project's own folder,
  at their own terminal, and confirms one card. It says that the computer cannot be proven and what is bound again. AI, pipes, `--json` and `--yes` cannot confirm it.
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
- **Upgrade check for published operations.** If an existing compensation definition declares a different
  target kind from the original operation, the catalog will not open (`OPERATION_COMPENSATION_TARGET_KIND_MISMATCH`).
  Select a compensation definition with the same target kind before upgrading.
- **Worker writes and recovery (beta.2.3).** New worker writes identify the attempt that produced them. If that attempt is lost, recovery checks its effects and requires a person's decision before continuing. Unresolved writes block memory extraction and evaluation for that attempt. Before retrying, reconcile any open worker intent recorded before the upgrade with a principal as its producer. Recovery cannot link it to the attempt automatically.
- **Verifying an audit trail that holds such an accept needs beta.2.3 or newer (version limit).** A person's accept of an
  unconfirmed worker check, and an accept or reject given for a named attempt (`--attempt`), is sealed as audit event version 3
  (the attempt, and for that accept the required and met verification levels); every other record keeps its version. beta.2.2's `deckent audit list`, `verify` and `show` stop with `AUDIT_INTEGRITY` at the first
  such record; they never skip it or report success. The same holds for the audit row of an attached project's move that a person approved. beta.2.3 also steps the ledger to version 81, which beta.2.2 refuses to open.
  *Workaround:* rolling back to beta.2.2 needs the ledger and artifact backup taken before the switch, and restoring it drops what
  beta.2.3 recorded since.
- **Previous work and rollback.** The service records command IDs before planning. A definite refusal removes only its own ID. Remaining IDs stay in `workIntent` after turn closure or interruption. The current service reads v1 and v2. Readers of v34 and earlier may report `AGENT_TURN_CORRUPT` even for finished turns. Back up the ledger before upgrading. Before rollback, close interrupted turns with the current service and check each job and its effects in the target system using the command on the card. Restoring the pre-upgrade backup loses later records. Zero recorded tool calls does not rule out admission. The [approval rules](policy-and-ai.md) use exact equality of nonempty recorded request summaries. Masking or truncation can make different inputs look alike. Direct proposals without a summary cannot be matched this way. Hidden or omitted IDs are not acknowledged. A receipt or definite refusal clears the uncertainty. Other risks are evaluated separately. Decline the second proposal unless you intend another job.
- **Terminal sessions after going back a version (267).** This version saves every terminal conversation in the session file
  format v2. The previous version does not list these sessions in `/resume` and does not delete them; it lists only sessions saved
  before the update. An older conversation that is reopened and saved after the update is saved in v2 as well and is no
  longer listed by the previous version. *Workaround:* keep the current version to continue those conversations.
- *Rollback:* an earlier version cannot open a vault with the new record. It reports `SECRET_PROJECT_VAULT_OWNERSHIP_LOST` and advises `deckent init identity --new`;
  do not follow that advice, as it leaves the vault behind. Return to beta.2.3 or later and the vault opens again.

## AI work after the beta.2.1 upgrade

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

## Builds after beta.2.3

- **Desktop protocol v36 and rollback.** A terminal, script or Desktop window of another deckent version than the running service can at most describe or stop it; every other request is refused and nothing is written. Restart the service after an update. This version reaches a service back to beta.2.3; stop an older one with its own version before the update.
- **Worker candidate lists change again.** Candidates can now name a model family, which beta.2.3 does not accept. `light` 3 → 4, `standard` 4 → 5, `deep` 5 → 6. Update your own lists as described for beta.2.3; for `standard` use
  `"version": 6, "override": { "previousVersion": 5 }`. A plan that waits for your answer must be planned again, and a start limit must be drawn again.
- **Going back to beta.2.3 needs more than the ledger version suggests.** It is 81 on both sides, but beta.2.3 cannot read newer settings, queue records, audit events, or Runs that carry a delivery permit or the note that one was left out.
  Before going back, finish or cancel held jobs, reconcile deliveries, remove `models.headless.autoActivateFamilyUpdates` and `execution.adoption.workPermit`
  from every layer that sets them, then restore the backup taken before the move together with its configuration.
  Everything recorded after that backup is lost; reconcile all later outside effects first.
- **Held jobs from before the upgrade.** If an operator held a job and its worker finished before the upgrade to this version, the job can keep its place in the pool until it is resumed or cancelled, or the hold expires. When an operator holds a job after the upgrade, it gives its place back on its own once its worker is confirmed finished and no effect is unresolved.
- **Rolling back after a worker's end cause was recorded (version limit).** When the host ends or fails a native worker, its sealed events
  carry a `worker.end` record (worker event version 6: the host's code, with the name of the check when a stream check stopped the worker, the time limit and whether the stop was confirmed). Every other
  event keeps its version and bytes, and older logs still read. A deckent version from before this record reads such a worker's sealed
  events as invalid, so its transcript and model line are unavailable there. Read from the code, not from running an older version.
  *Workaround:* return to the newer version; the log itself is unchanged.
- **The ledger becomes v83.** The first start of the new service adds one empty table for the built-in agent package; no earlier row changes. An older version cannot open the upgraded ledger: the only way back is the backup made before the upgrade, and what was recorded after it is lost.

## Going back from older betas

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
- **If you later roll back from beta.2.1 to beta.2, stop every beta.2.1 process first** (terminals, MCP servers and the runtime
  service). New-format records stay readable, and cancel/revoke, detach and unregister still work. On new-format records beta.2 refuses these: attaching a new project, registering again, restoring a cancelled attachment, granting or withdrawing only a model-use permission, `--relocate`, and a full uninstall in an attached folder. Return to beta.2.1 for them. Shared beta.2.1 backups cannot be restored on beta.2; an older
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
