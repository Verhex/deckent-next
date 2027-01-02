# Policy and AI: user and administrator guide

[Türkçe](policy-and-ai.tr.md) · [Architecture](architecture-overview.md) · [Compliance report](reports/ai-floor-compliance.md)

Last checked against source: 2027-01-01. Policy says which verified actor may perform an action on a
resource in a scope. A grant only lets the application consider that action. State checks, approvals,
isolation, acceptance criteria and proof of the effect still apply.
An administrator can grant only authority they hold. An AI cannot administer authority.

## Human and AI actors

| Ingress | Identity and decision meaning |
|---|---|
| Human terminal / CLI | A verified OS user (`os-user`) can make human decisions when the service attests an interactive controlling terminal. A TTY flag alone is not enough. |
| Noninteractive CLI / SDK | Not proof of a human. Such a decision needs a rule that names the actor and the action. A workload or token-verified principal counts as AI. |
| MCP | Always a separate AI actor: issuer `<host>/mcp`, same OS subject. The owner's grants, and allow rules for `principals: "all"`, do not reach it. The built-in agent and external MCP clients share this actor. |
| SDK / local service | Uses the same principal, policy and application checks. An identity, persona or channel name written by the client grants nothing. |

The classification is in [principal.ts](../src/domain/core/principal/internal/principal.ts).
**The terminal witness does not prove that a person is present.** An agent running under your OS account may create a
terminal of its own or read that account's files. Policy does not separate accounts: use a separate OS account and real
sandbox boundaries for software you do not trust. The witness exists only on Linux and WSL2; on native macOS and Windows,
actions that need it are refused.

## When does previous work affect approval?

With standing permission, different jobs can start one after another. deckent still asks for explicit approval in the
same scope when:

- an earlier outcome is unknown;
- an accepted job came from an interrupted or cancelled chat turn, or the turn's normal end is not recorded yet;
- an accepted job has the same recorded request summary.

**Check the earlier job with the command on the card before you approve.** Approve only if you want another purchase or
write. Your approval covers only the risks shown on the card. Declining, letting the card expire or running the check
acknowledges nothing. If the card cannot show every job, it counts the rest, and those can open another card later. A new
risk can replace a card you already answered.

A normal finish is recorded only after the final message was written to the connection. That does not prove you read it:
check the recorded job before you ask again.

## How many times can I use a settings approval?

Once. If your organization requires approval for `deckent config set` or `deckent config unset`, the CLI prints the
`--command-id` and `--expect` options when it opens the request. Repeating the same command without a command ID while
the request is pending shows the same card. Approval alone leaves the file unchanged. To apply the change, run the
same command again with both options from the first request.
Restoring the previous file does not restore the approval, even if it has time left.
If you see `CONFIG_APPROVAL_USED`, check the setting with `deckent config explain <key>`. If you still want the change,
request it again with a new command. Omit the old `--command-id` and `--expect` so deckent can prepare a fresh preview.

## Starting and delivering without a card each time

Two settings let one answer of yours cover more than one step. Both are off by default.

- **Start limit** (`approvals.startPermit`). You draw a limit with `deckent permit draw`. Jobs that AI tools and scripts
  propose then start without a start card while they stay inside it. High-risk work classes cannot be named, what policy
  denies stays denied, and unsettled earlier work still asks.
- **Work permit** (`execution.adoption.workPermit`). Your yes on a plan card also delivers the small parts of that job.

Only a person at a terminal can draw or withdraw. `deckent permit status` shows the limit and `deckent permit withdraw` ends it and asks
its open jobs to stop; work already delivered stays. Any program of your account can use a start limit, and its folders do not
limit what a worker can read or change in its workspace; see [known limits](known-limits.md#work-approval-and-delivery).

## Non-delegable floor

This floor is applied before ordinary grants, including an explicit allow and the full-access mode. An AI receives
`deny / AI_NON_DELEGABLE`. A human still needs policy authority and the required approval. No policy rule makes a row of
this table delegable.

The table is generated from the floor inventory of the compliance report; the code is
[ai-floor.ts](../src/domain/core/policy/internal/ai-floor.ts). "Fixture" and "future" cells stand for open-ended ids and actions;
only the published vocabulary lists real operations. The configuration row also covers everything below a listed
key and any parent whose write would replace it, such as `terminal`.

<!-- ai-floor:start -->
| Non-delegable boundary | Source cells | Why |
|---|---|---|
| Enabling a newer worker model automatically | `model-activation/fixture-target/follow-family` | Only the dedicated service identity can follow a family within a scope granted by policy. |
| Provider spend reconciliation (settle, release, write-off) | `provider-spend-account/fixture-target/reconcile` | Owner Q-SPEND (b), 2026-10-26: no AI may reconcile held spend, even with an earlier grant. Normal call settlement remains available. |
| Policy administration execute/compensate | `operation/policy.administer/execute`, `operation/policy.administer/compensate` | Grants, bindings, delegation, restrictions, duties and standing grants must not let an AI enlarge its own authority. |
| Closing an uncertain external write by declaration | `operation/policy.administer/declare`, `operation/fixture-target/declare` | The declaration is a person's own answer about a result the target cannot confirm, and it frees the target for the next write; an AI holding it could clear its own uncertain write. |
| Authority documents, authenticators and approval assurance: all mutations | `authority-document/fixture-record/write`, `authority-document/fixture-record/register`, `authority-document/fixture-record/activate`, `authority-document/fixture-record/remove`, `authority-document/fixture-record/future-mutation`, `authenticator/fixture-record/write`, `authenticator/fixture-record/register`, `authenticator/fixture-record/activate`, `authenticator/fixture-record/remove`, `authenticator/fixture-record/future-mutation`, `approval-assurance/fixture-record/write`, `approval-assurance/fixture-record/register`, `approval-assurance/fixture-record/activate`, `approval-assurance/fixture-record/remove`, `approval-assurance/fixture-record/future-mutation` | An actor cannot replace the identity or approval verifier that constrains it; inspect/list remain policy governed. |
| Backup restore | `backup/fixture-backup/restore` | A restore can replace authority data. |
| Execution environment install and installation repair | `execution-environment/fixture-target/install`, `installation/fixture-target/repair` | Both change the host outside the sandbox (Docker group membership is root-equivalent); only a person at a terminal runs them (owner 2026-10-19). Amendment 2026-11-12 (79/88/92): rebind is separate; device-only is open, moved needs the person or an explicit in-file rule. |
| Installation uninstall and purge | `installation/fixture-target/uninstall`, `installation/fixture-target/purge` | Removing the installation or purging its data cannot be undone by deckent; only the person at their own terminal confirms it (alpha.56 U10B). |
| Permission mode set, including full access | `permission-mode/standart/set`, `permission-mode/full-auto/set`, `permission-mode/full-access/set` | An AI must not choose a weaker permission mode for itself. |
| Every secret action, including read/resolve | `secret/FIXTURE_SECRET/set`, `secret/FIXTURE_SECRET/delete`, `secret/FIXTURE_SECRET/switch`, `secret/FIXTURE_SECRET/read`, `secret/FIXTURE_SECRET/resolve`, `secret/FIXTURE_SECRET/inspect`, `secret/FIXTURE_SECRET/list`, `secret/FIXTURE_SECRET/future-action` | Reading, changing or moving credentials would bypass the secret boundary; read/resolve are defensive cells, not public secret-read APIs. |
| Authority approval cards | `approval/identity-profile/decide`, `approval/policy-mcp-capability/decide`, `approval/policy-template-upgrade/decide`, `approval/audit-rebaseline/decide`, `approval/policy-recovery/decide` | Deciding an authority card is another authority-changing route. |
| Audit actions except inspect/verify | `audit/fixture-scope/rebaseline`, `audit/fixture-scope/write`, `audit/fixture-scope/delete`, `audit/fixture-scope/future-action` | An AI must not rewrite the baseline that detects authority drift. |
| edit-authority, edit-floor and mcp-floor tool-call cells | `agent-tool-call/edit-authority/invoke`, `agent-tool-call/edit-floor/invoke`, `agent-tool-call/mcp-floor/invoke` | Editing a protected boundary or running a pinned MCP floor call would otherwise circumvent the operation gate. |
| Memory verify, retire, contest and purge | `memory/fixture-target/verify`, `memory/fixture-target/retire`, `memory/fixture-target/contest`, `memory/fixture-target/purge` | Verified memory needs a person or an independent evaluation record, never the AI itself (law-audit fold 6); retiring is the same knowledge change; purging content is a person's act (S4B A11); verify and contest pass the floor only for the memory evaluator workload (S4B-3 A5), which these cells do not name. |
| Standing approval of a Nervous stop action or a lost-task continuation | `recovery-action/fixture-target/apply`, `recovery-action/fixture-target/future-action`, `recovery-action/fence-attempt/apply`, `recovery-action/fence-attempt/future-action`, `recovery-action/stop-orphan/apply`, `recovery-action/stop-orphan/future-action`, `recovery-action/hand-to-human/apply`, `recovery-action/hand-to-human/future-action`, `recovery-action/continue-new-attempt/apply`, `recovery-action/continue-new-attempt/future-action` | The recovery broker applies a sealed Nervous proposal, and the recovery system continues a lost task in a new Attempt, only under the owner's standing grant (K-B, S6R-3/S6R-4); no AI holds it, Nervous itself only proposes. |
| Promoting a Nervous rule to live | `nervous-rule/container-gone@1/promote`, `nervous-rule/container-gone@1/future-action`, `nervous-rule/fixture-target/promote`, `nervous-rule/fixture-target/future-action` | Only a person promotes an exact measured rule and version (alpha.56 G2, owner Q-A1); an AI holding this would let its own detections stop and release workers. |
| Using a job delivery permit or a start limit | `work-permit/fixture-target/use`, `work-permit/fixture-target/future-action` | The permit is a person's own answer to one job (owner 373) or to jobs inside a limit they drew (owner 375); an AI holding it would start or deliver work on its own authority. Taking it back is a person's act too. |
| Signer key enrol, add, revoke and log repair | `skill-signer/fixture-target/enrol`, `skill-signer/fixture-target/add`, `skill-signer/fixture-target/revoke`, `skill-signer/fixture-target/repair`, `skill-signer/fixture-target/future-action` | Only a person adds or revokes the keys AI and system principals sign catalog actions with (S8-5, owner 2026-10-23); an AI holding this would grant itself signing authority. |
| Hub source add and remove | `hub/fixture-target/sources.add`, `hub/fixture-target/sources.remove` | Pinning or dropping a Hub source (its root key) is a person's trust decision (BeUser E-05, owner 2026-10-28 "only the person"); an AI holding this could make itself trust any publisher. |
| Catalog suggestions and rule narrowing (every AI but the catalog aggregator) | `agent-catalog/fixture-target/suggest`, `agent-catalog/fixture-target/narrow` | Only the catalog aggregator writes suggestions and the automatic narrowing, each signed by its own key (S8-3, §9); another AI writing them could steer which agent runs without a card. |
| Protected configuration subtrees, descendants and whole-object ancestors | `policy`, `approvals`, `identity`, `security`, `storage`, `service`, `paths`, `shell`, `network`, `layout`, `execution`, `installation`, `company`, `enforce_principal_assurance`, `secrets`, `admission`, `operations`, `audit`, `memory`, `memoryAutomation`, `runRuntime.recovery`, `runRuntime.nervous`, `models.headless`, `toolchains.image`, `toolchains.currency.registryEndpoint`, `toolchains.packageAllowances`, `catalogEvolution`, `beuser`, `terminal.directWork`, `terminal.shell.realm`, `terminal.shell.environment`, `terminal.fetch.egress`, `terminal.fetch.allowedHosts` | Security, isolation, admission, operations, audit, the recovery and Nervous modes, shell environment and network egress cannot be weakened through configuration. |
<!-- ai-floor:end -->

The code also keeps these with a person: answering an expired subscription-quota wait, accepting a task whose worker could
not confirm its check, and lifting a safety hold that deckent itself placed.

Some approval cards are closed to an AI even when it holds `approval/decide`:

- It can never answer a card for an AI proposal (a job, a setting or an MCP server), a worker's tool call, a worker
  restart, package consent, showing a hidden tool result to the model, or a declaration about an uncertain write.
- It can never allow a card that touches protected files, protected configuration or authority, or a card whose
  risk is unknown. The refusal is `AI_AUTHORITY_NON_DELEGABLE`.
- It can never turn an answer into a session or standing permission.

**Moved installations are a separate rule.** `init identity --keep` repairs a changed disk number for every caller, without
policy or a terminal witness. Accepting a moved or copied installation needs a person at a terminal, or an allow in the
policy file that names the principal, the `rebind` action, the `installation` resource with the id `moved`, and
`scopes: "all"`. Roles never grant it and no template writes it. Deny, restriction and approval rules close only the rule
path; they do not stop the person. **The policy file travels with a copy, and a program of the same account can edit it.**
`init identity --new` stays open to every caller. Repair steps and limits: [Installation moved](known-limits.md#installation-moved).

## Closing an uncertain external write

If a target system cannot confirm a write, the record stays blocked for new operations. First let the target answer: enable
`idempotencyLookup` on the target if it supports it and resend the same command with the same id. **Do this only if the target answers
404 when it surely never received the key.** deckent reads a 404 as "never received" and sends the write again; a target that answers 404
for a write still in its queue gets it twice. If the target can never answer, a person can close the write with a declaration:

```sh
deckent operation declare --scope SCOPE_ID --command-id COMMAND_ID --outcome undetermined --reason "Checked in the ERP" --evidence evidence.pdf
```

`--outcome` is `applied`, `not-applied` or `undetermined`. Only the name and digest of the evidence file are recorded; keep
the file yourself.

**Check the queue of the target system first.** It can still apply the old write later, and a new operation can then have a
second effect. A declaration is final. It is your statement, not proof that the work was done. Nothing is sent to the
target, and resending the closed command sends nothing and is not reported as success.

Who may do it:

- **Only a person at their own terminal.** There is no MCP, service or SDK-script path, and the floor denies `declare` to every AI.
- **Only with a rule that names `declare`** on `operation`. A rule with `actions: "all"` does not include it, and no template or
  default gives it. Grant it to yourself for the registered operations of one scope with the card of
  `deckent init policy --scope SCOPE_ID --owner-baseline operation-declare --apply`. Run it again after you register a new operation.
- **Always with an approval card.** The permission lets you ask; it never closes the write by itself. The right to decide, the
  second-person rule and the required approval level are checked again when the write is closed.

Before the card, deckent asks the target once more, if the target can be asked. If it confirms the write, the operation settles
with that evidence and no declaration is made. Reads, authority operations and deckent's own internal writes cannot be declared.

## What can be delegated

A policy cell selects **principal (issuer + subject) × action × resource kind/id × scope**. Roles and bindings supply the same
cells; a role name in a request gives nothing. Order: deny and restriction, then `require-approval`, then allow. No grant
means deny. Scope membership is also required. An administrator cannot turn an approval requirement into a plain
allow or lift their own restriction.

| Step | Required policy cell and other checks |
|---|---|
| Hold a Run | `run/cancel`. |
| Resume / close a Run | `run-decision` / Run id / `resume` or `close`, plus `run/reserve` (resume) or `run/cancel` (close). Every resume is a decision step, also after an operator hold. The state must permit it. A person with a terminal witness needs only the second cell. |
| Accept / reject a task | `task-decision` / Task id / `accept` or `reject`, plus attempt `evaluate`. An AI request always opens an approval card, even with this cell; deciding that card needs approval `decide` and the same task step. Acceptance criteria still apply. |
| Answer a task question | `task-decision` / Task id / `answer`, plus attempt `evaluate`. |
| Decide an ordinary approval | `approval` / approval id / `decide`, with current policy, session, expiry, separation of duties and assurance. The cards listed above stay closed to an AI. |
| Reconcile held provider spend | A person only, at an interactive terminal. Normal settlement of a call continues internally. |
| Create, change or unfreeze the API budget | `provider-spend-account/budget-revision`. Every caller except MCP also needs the person's terminal witness (`AUTHORITY_WITNESS_REQUIRED`). **This is not on the floor:** an MCP client is decided by its policy grant alone. |
| Operations, pools, models, work targets and the rest | Ordinary cells from `deckent policy vocabulary --json`. Not being on the floor does not mean that every surface offers the action. |

For a decision step the allow must name the actor and the action: `principals: "all"` or `actions: "all"` delegates no step.
Use the narrowest ids and scopes. `evaluate` or `reserve` alone is not permission to accept or resume.

A fresh installation gives the installing person authority. The AI actor gets, in the installed scope:

- observation, model calls, and read and scratch tools;
- edit and shell tools behind a card;
- proposals: a Run, and the settings `language`, `output_mode` and `terminal.responseStyle`. No permission mode removes the
  card of a proposal; only a start limit you drew can start a proposed job without one.

It gets no decision step, other configuration, secret, policy, backup or uninstall authority. An older installation
that never had the proposal rules receives them once at a service start, audited; rules you removed do not return. `/policy` shows them as **AI proposals**;
turn them off there.

## Standing AI execution permission

Without this permission the AI can propose a job, but the job does not progress. It is never added at startup. A person adds
three rules for the AI identity in a scope: `run/reserve`, `run/cancel` and `attempt/execute,evaluate,read-output,recover-output`.

**It is not limited to the AI's own jobs.** The same AI identity can use these rights through MCP on your Runs and on other
actors' Runs in that scope. The service itself moves only the AI identity's own Runs forward.

`deckent init` offers the permission on its own card. To add it later, preview it in your own terminal, check the AI identity,
scopes and conflicts, then apply with the revision the preview prints:

```sh
deckent policy upgrade --template current --only ai-execution --scope SCOPE_ID --preview
deckent policy upgrade --template current --only ai-execution --scope SCOPE_ID --apply --expect REVISION
```

An AI-marked terminal, a script and CI are refused. The card preselects granting only if the history proves that the permission
was never given there. Your own changed rules and denials are never overwritten, and an allow never overrides a
deny or an approval requirement. For the installer path, which also takes other missing rules, use
`deckent init policy --scope SCOPE_ID --upgrade --preview` and the command it prints. That path publishes the other rules first
and this permission second; the two are not one atomic change. **An unknown result does not mean that the permission was not
added:** inspect the policy before you try again.

A proposal approved but not started before a service restart must be proposed again; cancel its Run first if one exists.

Withdraw it with:

```sh
deckent policy upgrade --template current --scope SCOPE_ID --rollback --preview
deckent policy upgrade --template current --scope SCOPE_ID --rollback
```

- A rule that was added for several scopes is removed from all of them. The preview lists every scope.
- You need authority for every affected scope; otherwise nothing is removed.
- Only unmodified rules whose managed addition can be proven are removed. Edit others with your own policy authority.
- Custom and role grants can still allow the same actions. Inspect what remains.
- Withdrawal does not undo past effects or stop running work. Installing an older version does not withdraw it either.

The permission does not include cancelling or reconciling an attempt, delivery, policy, secrets or decision steps. Task, pool, model,
company, approval and worker checks still apply.

## Inspect, grant and revoke

Run these in the installed project. Replace the capitalised values with values you read there. Writes need your own
authority and an interactive confirmation.

```sh
deckent policy vocabulary --json
deckent policy status --scope SCOPE_ID --json
deckent policy mcp list --scope SCOPE_ID --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
```

Take the digest from a fresh preview of the same action. A stale preview, missing authority, a floor conflict or removing the last
administrator refuses the change. On your terminal, `deckent policy mcp` and the `/policy` panel offer the same groups with a card.

- **Revoke removes only the group's managed grants.** Custom and role grants can still permit the action, so read the
  **effective** state afterwards. Past effects stay.
- A group marked `wider-earlier` holds more than its current version. Shrink it with `deckent policy mcp narrow` or revoke it.
- Registering a new operation never widens a grant you already gave.
- The default groups do not include budget changes, model activation or deleting model-call content.
- An MCP tool marked "always ask" asks on every call in every mode.

**A policy card can be too short for the whole change.** Lines that widen an AI's permissions come first. If lines are cut, the
card says how many; review the full change in the preview before you answer.

Your standing tool approvals are separate:

```sh
deckent policy grants --mine --scope SCOPE_ID --json
deckent policy revoke STANDING_GRANT_ID --scope SCOPE_ID --json
```

`deckent policy grants --all` lists everyone's and needs the read action `policy`/`inspect-standing-grants`. Revoking removes the rule
from all its scopes and needs a terminal, even with `--yes`. If the rule is too large for one preview, a policy
administrator runs `deckent policy revoke STANDING_GRANT_ID --scope SCOPE_ID --review` in an unmarked terminal, reads every page and
types the eight characters shown at the end. Keep the window size fixed while you read.

## Permission modes and provider keys

- **Modes.** `deckent init policy --scope SCOPE_ID --modes full-auto,full-access --apply` opens the named modes for the installation
  owner; `none` closes them. AI tools, pipes and CI cannot do this.
- **Keys.** A provider key lives in the main vault or in a project vault; outside a terminal, `deckent secret set` needs `--main` or
  `--project`. A project can use a main-vault key only after a person grants it with `deckent secret grant NAME --scope SCOPE_ID`.
  Running `deckent secret set` alone does not enable work text checks. For a project key, start the project's `.deck`
  file with `DECK_FORMAT=1` and declare `NAME=project` on a separate line. Keep the value out of the file.
  Each check uses current settings, declared project values and main vault values granted to this project.
- **If the vault cannot be read**, you can still list, inspect, watch, hold, close or cancel jobs.
  Work text and model reports appear as `[REDACTED]`. Fix declarations in `.deck` and check with `deckent secret list`.
  For the main vault, check access with `deckent doctor`. Restore a damaged vault from a verified backup.
  New proposals, direct jobs, model turns, worker launches and handoffs are blocked. After repair, the service
  automatically continues jobs waiting only on this check after `runRuntime.failureBackoffMs` (at least one second), under current permissions.

## Delegate decision steps to AI

List the steps first. Then check the actor, scope, resource and policy revision on the card. There is no `--yes`, and MCP
cannot change delegations.

```sh
deckent policy delegations --scope SCOPE_ID --json
deckent policy delegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy undelegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy delegate --scope SCOPE_ID --step task-accept --resource TASK_ID
```

Steps are `run-resume`, `run-close`, `task-accept`, `task-reject`, `task-answer` and `approval-decide`. The only actor is `mcp`, the AI
identity of the same person. **Without `--resource`, and always in the `/policy` panel, you delegate every such resource in the
scope.** The command never adds the other cells a step needs.

Undelegate removes only the matching managed rule; the listing shows the **managed grant** and the **effective permission**
separately. If the policy changed meanwhile, inspect and confirm again. Every change is approved, audited and archived with the
person who granted it. Never edit the protected authority files by hand.

## Examples and their limits

**"Let AI resume its own failed runs."** Select Run ids you have inspected. This is the cell the delegate command creates, not CLI
input. Grant `run/reserve` separately. There is no "own runs" condition and no automatic grant for future Runs.

```json
{
  "id": "selected-run-resume",
  "effect": "allow",
  "principals": [{ "issuer": "HOST/mcp", "subject": "SUBJECT" }],
  "actions": ["resume"],
  "scopes": ["SCOPE_ID"],
  "resource": { "kind": "run-decision", "ids": ["RUN_ID"] }
}
```

A command typed in a shell runs as the OS account, not as the MCP actor.

**"Let AI accept tasks under an amount."** Policy has no amount, risk or quality threshold. Check your business criterion yourself and
delegate `task-accept` for the specific Task ids. Do not use a whole-class grant in place of a threshold nobody enforces. Model
advice, a passing test or an allow is not business acceptance.

**"MCP as a read-only observer."** The first-run policy also lets the AI actor call models and use tools. A company deny for it on
`model-invocation` and `agent-tool` makes it an observer **but also stops the built-in agent**. Revoke write groups and the execution
permission, turn off AI proposals with `deckent policy upgrade --template current --rollback --only ai-proposals`, and check custom and
role grants: "no managed groups" does not prove read-only.

## Founder permissions

Doctor warns when the installing person lacks management permissions and prints the command. Preview them with
`deckent init policy --scope SCOPE_ID --owner-baseline mcp-delegable,decision-steps --preview`; `--apply` shows the exact cells on a card at
your terminal. If the result says `remaining`, run it again. Permissions for shared resources, such as pools, cover all scopes.
`--owner-baseline none --apply` removes your managed rules and keeps custom ones.

Three more families are given only to the named person, only for the selected scope and never by default:

- `hub-read`: inspect, search and export Hub packages.
- `hub-trust`: add and remove Hub sources, refresh, install, update and uninstall. Each write still opens its own card.
- `operation-declare`: [close an uncertain external write](#closing-an-uncertain-external-write).

Hub publish, yank and revoke are in no family. None of these change tool-call grants or permission modes.

## Decision history and integrity

A decision record says how it was authorized: "Interactive terminal" (`human-tty`), "AI via policy" (`ai-policy`), "System", or "Allowed by a
standing limit; no person was asked". Older decisions can be unknown; do not read them as human. **A person deciding through a
pipe or the SDK is labelled `ai-policy`:** check the recorded person and rule. The label says nothing about the business result.

```sh
deckent audit verify --scope SCOPE_ID --json
deckent audit verify --scope SCOPE_ID --export-checkpoint > checkpoint.json
deckent audit verify --scope SCOPE_ID --checkpoint checkpoint.json --json
deckent audit rebaseline --scope SCOPE_ID --reason "Reviewed authority change" --json
```

Verify returns non-zero for everything except a match, also when the state is unknown or no checkpoint exists. It repairs nothing.
**Keep exported checkpoints outside the account.** Someone with the same account who removes all local markers and checkpoints can
make the installation look new. Rebaseline only after you have investigated the cause: it is a person's act at a terminal, sets a new
reference, does not prove that the past was safe, and earlier exported checkpoints no longer match. See
[audit limits](architecture-overview.md#audit-integrity-and-pull-witnesses).

## What the compliance report proves

In a source checkout, `npm run report:ai-floor` regenerates the [Markdown](reports/ai-floor-compliance.md) and
[JSON](reports/ai-floor-compliance.json) reports and the floor table on this page; `npm run report:ai-floor -- --check` only checks
them. CI fails on a violation (`İHLAL`) or on drift. Expected results do not come from the production floor function.

The report tests the policy evaluator with sample identities, ids and paths. It does not test a real terminal, the service, the
secret store, OS isolation or an ERP, and it is not acceptance of business results.

Sources: [evaluator](../src/domain/core/policy/internal/evaluate.ts), [decision steps](../src/domain/core/policy/internal/decision-step.ts),
[Run and task decisions](../src/engine/core/runs/internal/decision-approval.ts), [cards closed to AI](../src/domain/core/approval/internal/ai-cells.ts),
[delegation](../src/engine/core/approval/internal/delegations.ts), [declaration](../src/engine/core/effect-declaration/internal/broker.ts),
[first-run policy](../src/domain/core/policy-template/internal/first-run-template.ts).
