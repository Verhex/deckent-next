# Policy and AI: user and administrator guide

[Türkçe](policy-and-ai.tr.md) · [Architecture](architecture-overview.md) · [Compliance report](reports/ai-floor-compliance.md)

Last checked against source: 2026-11-17. Policy says which verified actor may perform an action on a
resource in a scope. A grant permits an application to consider that action; it does not
skip state checks, approvals, isolation, acceptance criteria or durable effect evidence.
An administrator grants only authority they hold. AI actors cannot administer authority.

## Human and AI actors

| Ingress | Identity and decision meaning |
|---|---|
| Human terminal / CLI | A verified OS user (`os-user`) can make human decisions with a service-attested interactive controlling terminal. A TTY flag alone is insufficient. |
| Noninteractive CLI / SDK | The transport name is not proof of a human. Noninteractive decisions need an explicit actor/action cell. A workload or token-verified principal is classified as AI. |
| MCP | Always a separate AI actor: issuer `<host>/mcp`, same OS subject, workload assurance. Even a legacy MCP principal claiming `os-user` remains AI. Owner grants do not become MCP grants. |
| SDK / local service | Uses the same verified principal, policy and application gates. Client-authored identity, persona or channel metadata grants nothing. |

Actor classification is defined in [principal.ts](../src/domain/core/principal/internal/principal.ts).
The service witness checks the peer, controlling terminal and process identity; it does not
prove that a biological person is present. An agent running under the owner's OS account
can potentially manufacture a PTY or access that account's files. Separate OS identities,
secret custody and actual sandbox boundaries matter; policy is not account isolation.

## When does previous work affect approval?

With standing permission, different jobs can start in succession. After a normal turn,
a different job still in progress gets one information line on a card opened for another reason.
Finished, unrelated jobs stay off the card. AI proposals and other approval rules keep their existing gates.

Deckent asks for explicit approval in the same scope if an earlier outcome is unknown,
if an accepted job came from an interrupted or cancelled turn, or if an accepted job has
the same recorded request summary. Check the previous purchase with the command on the card.
Approve only if you intend another purchase. Approval acknowledges only the risks shown on the card.
If a job you reviewed finishes, that alone does not require another card.
Declining, letting the card expire or running the check leaves them unacknowledged.
New uncertainty requires another decision.

An interruption takes effect as soon as the service receives it, even while admission is
returning. The service waits for the final message to reach the connection before recording
a normal finish. A failed write leaves the earlier job on the next approval card. A successful
write cannot confirm that you read the message. Check the recorded job before asking again.

Until Deckent records a normal end to the chat turn, even a different job from another
screen needs approval despite standing permission. If Deckent cannot show all
the references, it counts the others. Those jobs can prompt another warning on your next
request. A new risk can replace the card even after you answer it. For example, you
may have seen an order before planning. If its own approval later goes through but the
admission receipt is missing, you must check it again.
Resolving an uncertainty alone does not invalidate your approval.

## Non-delegable floor

This versioned security floor applies before ordinary grants, including an explicit allow
or a full-access preference. An AI receives `deny / AI_NON_DELEGABLE`. A human still needs
policy authority and the relevant witnessed approval. Nothing in the following table is
made delegable by adding a policy rule.

The table is generated from the independent floor inventory used by the compliance report,
transcribed from [ai-floor.ts](../src/domain/core/policy/internal/ai-floor.ts). Listed mutation
and future-action cases represent open-ended guards; only the published vocabulary denotes
implemented public operations. The configuration rule also covers empty/root writes, array
entries, descendants and whole-object parents such as `terminal`, `terminal.shell` and
`terminal.fetch`; names that merely start similarly do not match.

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

Rebinding is separate from installation repair (owner 2026-11-12, answers 79/88/92/94). `init identity --keep`
opens device-only repair to every caller without policy or a terminal witness. Moved/copy acceptance needs the
person or an explicit direct allow in the policy file: named principal, named `rebind` action, `installation`
resource, ids array containing `moved`, and `scopes: "all"`. Roles never grant it; matching deny, restriction and
require-approval rules at any scope close only the rule path. Neither deny nor organization policy stops the
person or device-only repair in beta.2. No default or template writes the rule. `init identity --new` stays open.
The policy file travels with copies and a same-account process can edit it. Class/basis are output only in beta.2,
beta.2.1 and beta.2.2; beta.2.3 also writes them to the rebinding audit record; the durable record retains OS account and time. The macOS plain-project exception and all copy/weak-binding,
snapshot, direct-edit and rollback limits are listed in [Installation moved](known-limits.md#installation-moved).


There is also an application gate when deciding cards: AI/noninteractive callers cannot
allow `edit-floor`, `edit-authority`, `mcp-floor`, an authority-effect card, a protected
configuration card, an undeclared tool-risk card, or a legacy card with unknown facts.
The last cases fail with `AI_AUTHORITY_NON_DELEGABLE`; they are not all simple evaluator
resource cells. These require the witnessed human path and its existing assurance checks.
AI cannot remember a protected call as a session/standing permission to bypass this floor.
The report covers pure policy cells; application-card protection has separate security tests.

## What can be delegated

A cell selects **principal (issuer + subject) × action × resource kind/id × scope**. Roles
and bindings supply the same cells; role names in a request confer no authority. Denies and
restrictions win, then `require-approval`, then allow; missing grant means deny. Scope
membership is also required. `delegationWithin` checks every cell touched by administration,
including both sides of replacements and revocations; it cannot turn an approval requirement
into an unconditional allow or lift the administrator's own restriction.

| Step | Required policy cell and other checks |
|---|---|
| Resume after failure / close | Explicit `run-decision` / Run id / `resume` or `close`, plus `run/reserve` or `run/cancel`. State and revision must permit the transition. |
| Accept / reject task | Explicit `task-decision` / Task id / `accept` or `reject`, plus attempt `evaluate`. AI requests still open a command-bound approval card; deciding it requires approval `decide` and the matching task step. Acceptance criteria remain enforced. |
| Answer a task question | Explicit `task-decision` / Task id / `answer`, plus attempt `evaluate`; the pending question, answer and revision are validated. |
| Ordinary approval | Explicit `approval` / approval id / `decide`, with current policy, session, request digest, expiry, separation of duties and assurance. Protected/unknown-risk cards remain on the floor. |
| Hold / resume an operator hold | Ordinary operator control uses `run/cancel` or `run/reserve`; resuming failure is a separate decision step. |
| Reconcile held provider spend (settle, release, write-off) | `provider-spend-account/reconcile` is a code floor for every AI actor, including earlier v1 spend grants (owner Q-SPEND (b), 2026-10-26). A person uses the governed reconciliation path; normal call settlement continues internally. |
| Create, change or unfreeze the API budget; reconcile held spend | `provider-spend-account/budget-revision` (and `reconcile`) are policy cells, and every non-MCP caller (CLI, terminal, SDK) also needs the person's terminal witness at the runtime service (2026-10-27): an AI tool in a shell, CI, a pipe or `--json` is refused with `AUTHORITY_WITNESS_REQUIRED` and nothing changes. An MCP client is decided by its policy grant (budget revision is not on the floor). |
| Admission, operations, pools, models, other spending actions, work targets | Ordinary cells from `deckent policy vocabulary --json`. Not on the floor does not guarantee every transport exposes the action or that its application allows it. |

For decision steps, the allow must name the actor and action explicitly: `principals: "all"`
or `actions: "all"` does not delegate a step. Resource ids/scopes can be selected; use the
narrowest set. Generic `evaluate` or `reserve` is not permission to accept or resume failure.

Fresh first-run policy gives the installing human authority and the MCP actor observation
rules plus, since template v19 (owner 2026-11-05), the person's own tool rules in the installed
scope: model calls, read and scratch tools, edit/shell tools behind the card, and their three
operations. Since template v20 (owner 2026-11-09) the actor may also propose a Run and one of three
settings (`language`, `output_mode`, `terminal.responseStyle`), both `require-approval` with no mode
eligibility, so the person's `/do` plan card or `/config` before/after card opens in every mode;
the proposed Run's pool and work target are `allow` (inert without that card). Existing installations
get these four rules at their next service start, once and audited, except a rule whose whole cell
one allow of the actor (a role binding too) already covers; `/policy` shows them as one **AI proposals**
row to turn off or on, and names the existing grant that covers them.
The native agent and external MCP clients share this actor. No AI decision step,
other configuration, secret, policy, backup or uninstall authority is delegated by default. Existing
custom installations keep their own grants; an upgrade preview is not a reset or grant.

## Optional standing AI execution permissions (family 21)

The first-run template is baseline v20: it includes its proposal rules and carries
no standing AI execution permission.
Plain policy install, setup and attachment share this baseline; supplied profiles
without a witness stay within the same authority bound. A person at a terminal can
separately add family 21, three explicit MCP rules in the installed scope: `run/reserve`,
`run/cancel`, and `attempt/execute,evaluate,read-output,recover-output`. There is no
ownership condition: the same AI identity can use its MCP tools on your or another
actor's Runs in that scope, including trying old stuck work, reading output, preparing
patches, requesting cancellation and holding work. The service itself does not start
old stuck AI Runs. A proposal approved but not started before restart must be proposed
again; cancel its Run first if one exists. A still-pending older card can be answered
fresh in the new service session, subject to current checks.

At a markerless interactive terminal, `deckent init` offers one separate execution
permission card after reading the installed baseline and before starting permissions.
Its full body names the AI identity, scopes, permission cells and withdrawal command.
A verified never-granted history preselects **Grant permission and continue**; a
witnessed earlier withdrawal or an unverified history preselects **Not now** and says
why. A plain **Not now** is not saved, so a later init can offer again. Esc and Ctrl+C
continue without granting. Scripts, AI-marked terminals, `--yes` and `--json` never
accept this card. Accepting uses the existing witnessed administrator path and the
exact preview revision; a changed or unknown result is reported without retry.

When earlier permission state cannot be verified (older or profile-based installations, a moved project, or a damaged archive), the card preselects "Not now".

Startup never adds family 21, and never restores revoked v20 proposal permissions. Existing installations receive no v21 execution permission at startup. The person
previews `deckent init policy --scope SCOPE_ID --upgrade --preview`, checks the named
AI identity, scopes, cells, conflicts and existing coverage, then repeats the exact
printed apply command and `--expect` token at their own terminal. Hand-built policies
require the explicitly named person. The governed administrator alternative is
`deckent policy upgrade --template current --scope SCOPE_ID`, followed by `--apply
--expect REVISION`. On a person's interactive terminal that supports cards, a text
apply that adds family 21 shows the whole plan, including other families. `--json`
uses the direct path on the same terminal. `TERM=dumb` uses plain text output.
The card preselects granting only when the history proves this permission was never
given in any scope the plan grants it to. A withdrawal or unverified history in any
of those scopes preselects keeping the current policy and shows the reason. Ordinary
previews read the archive. The card can also use a verified first publication.
The person can change the selection and press Enter to confirm. Declining or cancelling
keeps the policy and archive untouched. If the plan or revision changes before
publication, the command asks for a fresh preview. AI cannot apply or roll back.
Same-id changes and custom denials remain visible and are never overridden.
An allow or role coverage does not override a deny or an approval requirement.

The governed command accepts `--only ai-execution` for just the three execution
rules, or `--only ai-proposals` for the v20 family. An installer upgrade with a baseline
or system-row update publishes that update first, then family 21 separately, with its
own version-21 archive key. These two publications are not atomic together: the second
starts only after the first is verified, on its verified state. A foreign change between
them causes a conflict. If the second step is proven absent or refused before writing,
the baseline stays; preview again before adding the missing permission. An interrupted
write is reconciled by the same archive key: proven applied means added; an unknown
outcome never means permission was not added. Inspect the retained evidence before
trying again; there is no automatic rewrite. A hand edit, supplied profile or combined older
candidate publication does not establish managed family-21 custody; use authorized
policy editing when the managed rollback cannot prove its lineage.

`deckent policy upgrade --template current --scope SCOPE_ID --rollback --preview` reads the current withdrawal scopes without writing.
CLI and `/policy` show each complete id as a quoted record on its own line, escaping invisible and directional marks.
The persisted short card states only the scope count and current read command; it makes no claim about an earlier printed list.

`deckent policy upgrade --template current --scope SCOPE_ID --rollback` removes only
unmodified, provably managed family-21 execution rules through the person's existing
approval route. A managed rule added for several scopes is removed with all its scopes,
including scopes other than `SCOPE_ID`; the preview and decision card name them.
The person's current delegation authority must cover every affected scope; a missing
grant, deny or restriction in any of them refuses the whole removal without writing.
Each rule needs its own retained proof of the managed addition. Changing today's
scope configuration does not narrow the affected scopes of a previously added rule.
It preserves v20 proposals, pool/target use and all earlier rules.
The **AI proposals** toggle remains v20; CLI rollback of that family uses `--rollback
--only ai-proposals`. Revoking it remains off after restart. Custom or role grants can
still allow the same cells; inspect the remaining authority. Rollback does not undo
past effects or kill running work, and downgrading the binary does not revoke policy.
Neither family grants attempt cancel/release/reconcile, integration/adoption, policy
administration, secrets or additional decision steps. Direct patch preparation may
still refuse its separate custody release; evaluation patch preparation does not
promise that release. Existing task, target, pool, model, tool, company, approval and
worker-mode checks still apply.

## Inspect, grant and revoke using available surfaces

Run from the installed project. Replace `SCOPE_ID`, `GROUP_ID`, `PREVIEW_DIGEST` and grant ids
with values inspected in that installation; these are placeholders. Writes require the
administrator's own authority and an interactive confirmation. Inspect before applying.

```sh
deckent policy vocabulary --json
deckent policy status --scope SCOPE_ID --json
deckent policy mcp list --scope SCOPE_ID --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
```

Use the digest from that action's fresh preview. A stale snapshot, insufficient authority,
floor conflict or last-administrator violation refuses the change. The terminal `/policy`
panel offers the same registered MCP groups and preview/confirm path; it is not an arbitrary
policy editor. Group availability and effective state come from `list`, not a copied example.
A revoke removes that group's managed grants only: custom/role grants can still permit the
action. Inspect the **effective** state after revocation. No revocation erases past effects.
Since beta.2.1, the MCP grant result states that a tool marked “always ask” still
asks on every call in every mode. Calls remain audited.

Policy approval cards keep their 2048-character bound. Changes that grant or widen an AI
identity's permissions come first; other lines keep their submitted order. The stored
change still executes in submitted order. A card that omits or cuts lines says how many
changes are not shown in full and asks you to review the full change before answering.
AI lines alone can exceed the card, so this is no guarantee that every AI permission is
visible there. Both upgrade previews above show every change line; values within a line
remain shortened to 48 characters and lists to six entries plus a count. The breadth
explanation is appended to the sealed card only if it fits whole after the change.

Standing tool permissions and template maintenance have separate commands:

```sh
deckent policy grants --mine --scope SCOPE_ID --json
deckent policy revoke STANDING_GRANT_ID --scope SCOPE_ID --json
deckent policy upgrade --template current --scope SCOPE_ID --preview --json
```

`grants` (with or without `--mine`) lists your standing tool approvals, not every delegation cell; everyone's
grants (`deckent policy grants --all [--after PAGE_MARK]`) need the grantable read action `policy`/`inspect-standing-grants`
(first-run template v13 gives it to the installing person; no AI actor gets it unless a policy rule names it). The policy decides
first; without the action the command refuses with `CLI_POLICY_GRANTS_ALL_UNAVAILABLE` and reads nothing else. Allowed, it shows
one bounded page (person, rule, tool, masked pattern, scope, since: the sealed audit change that created the rule, "—" for a
hand-written one) and the command for the next page.
On your own terminal `deckent policy` summarises the scope (administrators, your grants, AI steps and MCP groups
on/off), and `deckent policy mcp` / `deckent policy delegations` let you pick a group or step, read the change's
preview on a card and apply it through the same governed change as the commands above. `policy revoke`
removes your own standing rule across all its scopes. Even with `--yes`, removal requires a terminal.
If the rule is too large for one preview, `--yes --json` returns `revoked: false`, a code, a message and a
`nextStep`. As a policy administrator, run `deckent policy revoke <id> --scope <scope> --review` yourself
in an unmarked terminal without `--yes` or `--json`. Press Enter to read each page or type q and press Enter
to stop. On the last page, leave the answer blank to keep the rule or type the eight displayed characters
to remove it. The fingerprint covers the displayed rule, including its language and line breaks, and the
policy version. A mismatch or change stops removal. If the terminal is too small, enlarge it and run
`--review` again. Keep its size fixed until you finish.

## Opening modes and sharing provider keys

Two actions stay with a person at their own terminal. `deckent init policy --scope <id> --modes <list>|none` opens or closes
full-auto and full-access for the installation owner; AI tools, pipes and CI cannot. Provider keys live in a main vault (the
installation's) or a project vault. Outside a terminal, `deckent secret set NAME` needs `--main` or `--project`. A main-vault key
is used in a project only after a grant: a card at a solo terminal, or `deckent secret grant NAME --scope <id>`. Project keys need a
`.deck` file, which holds references only. Limits (no terminal witness on native macOS and Windows, rollback to alpha.50) are
in [known limits](known-limits.md).

## Delegate human steps to AI

The CLI and the terminal `/policy` → **AI delegation** section share one versioned command.
List first; select a step from that inventory, then confirm its actor, scope, resource class/id
and policy revision on the card. The CLI card is answered with the arrow keys or `y`/`n` (the change re-reads the
view, and the card shows exactly that); the terminal card uses `y`.
Enter, N and Escape cancel the terminal card. Writes require verified interactive stdin/output;
there is no `--yes` bypass. SDK `inspectConfiguredDecisionDelegations(root, query, options)` is
read-only. No MCP mutation or new decision tool is exposed.

```sh
deckent policy delegations --scope SCOPE_ID --json
deckent policy delegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy undelegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy delegate --scope SCOPE_ID --step task-accept --resource TASK_ID
```

Steps are `run-resume`, `run-close`, `task-accept`, `task-reject`, `task-answer` and
`approval-decide`. The default and only supported `--actor` is `mcp`, bound to the verified
human's MCP principal. `--resource` narrows the cell to one Run, Task or approval id; omit it
only when you intend to delegate the whole resource class in that scope. The terminal section
uses that scope-wide class. Protected steps are absent, protected approval ids are refused,
and the floor remains enforced even for a class-wide grant. Other execution/approval cells
must already exist; this command never adds them implicitly.

The listing separates the **managed grant** from **effective permission**. Undelegate removes
only the matching managed rule at the same scope, step and resource selection; a custom or role
rule can still allow the step. A concurrent policy change refuses the old card; inspect and
confirm again. Every applied change uses `policy.administer@1`, its expected revision,
approval, authority bound, audit and archive; the approval/audit names the human granter.
Generic `deckent operation execute` and public SDK execution still refuse `policy.administer@1`
with `OPERATION_SURFACE_RESTRICTED`. Never hand-edit protected authority files.

## Examples and their limits

**“Let AI resume its own failed runs.”** Select the AI principal, scope and already inspected
Run ids. The JSON below illustrates the cell created by the dedicated delegation command; it is not
CLI input. Give `run/reserve` separately; use undelegate with the same resource selection
to revoke. There is no dynamic “own runs” predicate or automatic grant for future Run ids.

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

Once the required cells have been granted, the existing CLI
transition is `deckent run resume --scope SCOPE_ID --id RUN_ID --command-id COMMAND_ID --expected-revision REVISION --json`.
This command uses the invoking CLI actor; it does not impersonate MCP. A witnessed human can
resume without an AI delegation cell, while the shared AI ingress needs the explicit cell.

**“Let AI accept tasks under N.”** There is no numeric amount/risk/quality-threshold predicate
in policy cells. Define the business criterion separately, inspect durable evidence, then
select specific Task ids and `task-decision/accept`; also supply attempt `evaluate` and
approval `decide`. Do not use a wildcard as a substitute for an unenforced threshold. AI
accept/reject still routes through its card; model advice, test success or policy allow alone
is not business acceptance. The existing CLI is
`deckent task accept --scope SCOPE_ID --run RUN_ID --task TASK_ID --command-id COMMAND_ID --expected-revision REVISION --json`
(`reject` has the same flags). Approval inspection/decisions use versioned JSON, for example
`deckent approval inspect --input approval-query.json --json`; query shape is
`{"schemaVersion":1,"scopeId":"SCOPE_ID","approvalId":"APPROVAL_ID"}`.

**“MCP read-only observer.”** Since template v19 the first-run policy also lets the MCP actor
call models and use agent tools; a company deny for the MCP actor on `model-invocation` and
`agent-tool` keeps it an observer but also stops the native agent; `deckent policy upgrade --template current --rollback --only ai-proposals` on your card removes exactly the v20 proposal AI-actor rules (fresh installs too). Inspect `policy mcp list` and grant
no write groups. On an existing installation revoke each unwanted managed group
with the preview/apply sequence above and review custom/role grants too. “No managed groups”
does not prove read-only when other grants exist. Tool discovery is not authority; ordinary
inspection still needs the applicable scope and grants. MCP exposes no approval-decision tool.

## Decision history and integrity

Decision record v4 carries `deciderClass`: `human-tty`, `ai-policy` or `system`. The UI renders
“Interactive terminal”, “AI via policy” or “System”; older decisions can be unknown and must
not be called human. The record also preserves the actor, reason, request binding and policy
revision. Run lifecycle evidence/audit records the class and rule or approval id. A class
describes how a decision was authorized, not whether the business outcome was correct.

```sh
deckent audit verify --scope SCOPE_ID --json
deckent audit verify --scope SCOPE_ID --export-checkpoint > checkpoint.json
deckent audit verify --scope SCOPE_ID --checkpoint checkpoint.json --json
deckent audit rebaseline --scope SCOPE_ID --reason "Reviewed authority change" --json
```

Verify returns non-zero for every non-match, including unknown/unavailable/no checkpoint.
Reads do not heal or create a baseline. Policy/producer drift, broken chains and some wipes
are detected by sealed checkpoints. Retain exported witnesses outside the writable account:
an attacker with the same account who removes both all markers and checkpoints can look
like a fresh installation locally. Rebaseline is a witnessed human y/N action, on the AI floor,
after investigating the cause; it establishes a new reference, not proof the past was safe.
Hardware-backed FIDO2 confirmation and signed policy bundles are post-beta work, not current
protection. See [audit limits](architecture-overview.md#audit-integrity-and-pull-witnesses).

## What the compliance report proves

From a source checkout with locked development dependencies, run `npm run report:ai-floor`
to regenerate the [Markdown](reports/ai-floor-compliance.md) and [JSON](reports/ai-floor-compliance.json),
or `npm run report:ai-floor -- --check` to reject drift without writing. Floor tables here and
in Turkish are generated from the same bilingual inventory. The contract test prints one
`ai-floor:` summary in CI and fails on any `İHLAL` or committed-artifact drift. Expected
results are independent of the production floor function; deleting its secret guard is tested
in an isolated source-loader mutation and must produce violations and a failing exit.

Every published vocabulary action and floor family is evaluated for AI without a cell, AI
with a named granting cell and a human `os-user` fixture; legacy MCP, workload and token actors
are also checked. Explicit step tests cover wildcard/nonexistent/revoked/out-of-scope grants,
deny and approval requirements. Open-ended ids and configuration paths use boundary examples.
These are pure evaluator checks, not real TTY, service, secret-store, OS-isolation, ERP or live
acceptance evidence. Application-card security is checked separately. For dogfood, Git tests
are one adapter's evidence; customers accept ERP/CRM outcomes against business criteria and
durable receipts using the same principal/scope/operation/approval contracts.

Command sources: [policy grants/status/upgrade](../src/surfaces/core/cli-approval/internal/policy-grants.ts),
[MCP policy](../src/surfaces/core/cli-approval/internal/policy-mcp.ts), [Run](../src/surfaces/core/cli-run/internal/run.ts),
[Task](../src/surfaces/core/cli-task/internal/task.ts), [approvals](../src/surfaces/core/cli-approval/internal/approvals.ts),
[audit](../src/surfaces/core/cli-admin/internal/audit.ts). Decision rules:
[step grant](../src/domain/core/policy/internal/decision-step.ts),
[lifecycle broker](../src/engine/core/runs/internal/decision-approval.ts),
[card authority](../src/engine/core/approval/internal/application.ts).

Delegation sources: [CLI](../src/surfaces/core/cli-approval/internal/policy-delegations.ts), [application](../src/engine/core/approval/internal/delegations.ts), [inventory](../src/domain/core/policy/internal/delegations.ts).

## Managed founder baseline and earlier MCP grants

The installation owner can preview missing founder cells with
`deckent init policy --scope <scope> --owner-baseline mcp-delegable,decision-steps --preview`.
`--apply` presents the exact cells on an attested person's terminal and binds the
policy revision and registry-derived plan. Existing installations change only after
that card. `--owner-baseline none --apply` removes this person's managed baseline
rules; custom grants remain. Each batch contains at most one policy change's limit;
`remaining` identifies further cells for the next card. Installation cells cover all
scopes, including shared pools and the model catalog.

Two person-only families are applied the same way but never by default: `hub-read`
(`hub` inspect, search, export) and `hub-trust` (`hub` sources.add, sources.remove,
refresh, install, update, uninstall), each written only to the named person for the
selected scope (owner 2026-10-28). Publish, yank and revoke are in no family. Every Hub
write still opens its own person card, and `hub` sources.add/remove is on the AI floor,
so no AI or MCP actor can hold or be delegated a source change. Doctor warns while the
default founder cells are missing and prints the card's command.

The baseline never changes tool-call grants, permission modes or the evaluator.
Operations enumerate the reachable registered catalog and exclude descriptors with
`surface: authority`; later registrations require another card. Model-call content
purging is outside the default models group, but a person can delegate it separately.
Default spend/model MCP groups do not grant budget changes or model activation;
a separate governed policy may delegate those actions. AI spend **reconciliation**
(settle, release and write-off) is a code floor even under an old v1 spend grant.
Normal settlement of a model call continues through its existing internal path.
An Enterprise AI finance agent cannot be delegated reconciliation without a Core
change; budget creation/revision remains a separate policy decision.

Earlier wider MCP grants are shown as `wider-earlier`, including removed catalog
and config cells. The person's card can narrow them to the current group or revoke
them. Dynamic operation selections are content addressed and split into bounded
rules; installing a new operation never silently extends the held grant. A custom
rule with an unknown shape remains a conflict. Before rolling back to alpha.55,
revoke narrowed model/spend/operation group rules on the newer version: the old
reader can evaluate them but its group editor may report a conflict.
