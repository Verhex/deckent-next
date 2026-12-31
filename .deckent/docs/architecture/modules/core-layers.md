# Core layers (alpha.55) — module note

This note describes the seven core layers that alpha.55 adds before the beta (owner 2026-10-23): system assignment and model roles,
memory, the Auditor's sealed decisions, Nervous detection, lost-worker recovery, the headless subscription Brain and the agent
catalog with its statistics and signer keys. It states what the code does today, which switch turns each part on, and what stays
open. Owner decisions: [core layers](../../decisions/owner-decisions.md#cekirdek-katmanlar-2026-10-23),
[S6R recovery](../../decisions/owner-decisions.md#s6r-kayip-calisan-2026-10-23) and
[S4B memory](../../decisions/owner-decisions.md#s4b-hafiza-dolsun-2026-10-23). Designs and acceptance packs are external
(`proof/ORCHESTRATION-2026-10-23/`, `proof/ALPHA54-2026-10-23/S6R-ACCEPTANCE.md`, `S4B-ACCEPTANCE.md`).

## One rule for every switched layer: off until a person turns it on

Every switched behaviour ships shadow first and off. A shadow mode computes and seals what it would do and applies nothing. Memory-verification
shadow and recovery shadow still call their configured model (the candidate text or sealed evidence goes to that provider; calls count against
the daily caps); Nervous and agent-statistics shadow only write sealed records. The
headless Brain has no switch: S3-5 retired its preview key, so its connect kind is offered once the realm exists and is used only after
the person's own login, connect and consent (see Headless subscription Brain). The switches
are protected configuration: no AI principal and no MCP actor may write them (`PROTECTED_CONFIG_PATHS`,
`src/domain/core/policy/internal/ai-floor.ts:71`). Bounds and thresholds are versioned registry data marked `provisional` until they
are measured on N1; no number is a literal in logic.

| Switch | Modes (default first) | What turns on |
|---|---|---|
| `memoryAutomation.extraction.mode` | off, shadow, on | memory candidates written from accepted work |
| `memoryAutomation.verification.mode` | off, shadow, on | the independent evaluator verifies candidates |
| `memoryAutomation.context.mode` | off, shadow, on | verified memory reaches the worker prompt and the Brain context |
| `runRuntime.nervous.mode` | off, shadow, live | Nervous detection; `live` runs a measured rule's stop step |
| `runRuntime.recovery.mode` | off, shadow, live | the recovery decision for a lost worker |
| `catalogEvolution.mode` | off, shadow, on | the agent statistics pass |

Extraction, verification, Nervous and catalog aggregation mode changes take effect after the runtime service restarts.
Memory context mode is read at each Run admission. The rollout status shows the last consecutively reached phase in
`assets/memory/rollout.json` order; later switches remain visible, but cannot make an earlier missing phase appear complete.
The evaluator listing excludes inactive catalog channels/models, groups equal maker/price explanations and formats money in the viewer's locale.
An unsigned catalog aggregator writes nothing even in shadow; `deckent doctor` and `deckent agents` name the missing key and the person's
`deckent agents enrol-signer` command. A failed post-turn policy audit appears in the service log and the turn's result note; it does not change decisions or completed effects.

The memory switches are declared in `src/platform/core/config-fields/internal/fields.ts` (`MEMORY_AUTOMATION_MODES`), and a newly set
memory phase 3 or 4 is refused with `MEMORY_ROLLOUT_CRITERIA_UNMET` until its measured criteria hold (see Memory). The policy template
that introduced the new identities' exact rights was first-run template v15 (alpha.55). The current constant is v20
(`FIRST_RUN_POLICY_TEMPLATE_VERSION`, `src/domain/core/policy-template/internal/first-run-template.ts`). A fresh install gets
template v20 directly. The owner's full upgrade is previewed first and then applied: a policy installed from the first-run template upgrades with
`deckent policy upgrade --template current --scope <id> --preview`, then `--apply`; a hand-written policy upgrades with
`deckent init policy --scope <id> --upgrade --person <issuer>/<subject> --preview`, then `--apply` (without `--person` it refuses and
names the people of the scope).

## System assignment and model roles (S0, S1, S2, M2–M5)

The Brain plans tasks and names each task's WorkClass; it no longer chooses the worker model. A reply that names a model or an effort
is refused with `BRAIN_ASSIGNMENT_REFUSED` before any proposal exists (Brain template v3 and later; the selected template is
`run-proposal` v6, `src/capabilities/core/run-planner/internal/templates.json`; historical v3/v4 templates retain their contracts). At Run admission the system walks the WorkClass's
ordered candidate list (Core seed `assets/native-coding/work-classes.json`, registry v5) using the same admission check as a pinned model.
It chooses the first candidate that passes without a warning. During an image refresh, the seal records `WORKER_IMAGE_REFRESHING`
for each earlier candidate skipped for that warning. If all passing candidates warn, the first one wins and the Run carries its warning.
Explicit pins stay fixed. If no candidate passes, `WORKER_ASSIGNMENT_NONE` reports the reasons. The choice (channel, exact model,
effort, list position, catalog and WorkClass revisions) is sealed
per task, and metrics v2 rows carry it. Each entry is an exact id or a role selector with optional tier, maker, channel,
family and effort fields. Every selected model must hold the `worker` role.

Catalog v2 and v3 model rows may declare `familyId` and `generation` together. The generation is a pair of nonnegative
safe integers, so `[6, 10]` follows `[6, 9]`. Record `version` and model names have no part in generation ordering.
Selection uses a registered family and generation first. For rows without them, the domain looks up just those two
fields in the validated packaged catalogs by channel and exact native ID. Unmatched rows stay unclassified.
This lookup never adds candidates to the ledger, changes revisions or binding digests, or grants activation.
Once the terminal is ready, the scoped model inspection can suggest a newer Codex or Claude subscription model.
Only the packaged channel, exact identity, family and generation classify either sibling for this suggestion. The
`/model` window (also `/models`) reuses its own inspection. The chat step `provider.connect` accepts `new-model` as a
window request. Only the person's message can name the target. The existing sign-in and delegation cards use
`models.connect` with a single seed ID and the same login, rechecked before submission.
Dismissal hides automatic suggestions at startup and in `/models` for this terminal. Explicit chat requests include
dismissed suggestions, respect a named subscription and require a single match. Ambiguity leads back to `/models`.
A selector with `familyId` tries matching registered rows in descending generation order. Ties retain input order.
Inactive, role-refused, retired and CLI-incompatible attempts leave reasons in the assignment seal. Approval details
show the first skip within the selected entry. Ordinary role selectors preserve the registry positions of each channel and family,
ordering active siblings within those positions newest first. They can still select rows without family data. The Core lists retain the exact Cursor entries and end with those ordinary selectors.
A native template supplies the login. For an open request, the assigned model uses its own connected profile on that
login. Explicit request pins, prepared profiles and replayed Runs retain their exact models. Registering new family data
updates changed catalog rows without changing the channel or model activation rows or the v1 binding definition.

**Worker family follow.** The protected `models.headless.autoActivateFamilyUpdates` switch defaults off. An explicit installation
`false` prevents a project opt-in. An absent installation value leaves that choice to the project. The runtime
service checks its registered scopes serially after listening and on the toolchain interval independently of image builds.
It joins the cancelled loop before releasing custody. The local scope owner must be able to inspect the channel.
Only the composition-issued workload (owner issuer plus `/family-follow`, same subject) may use the scoped
`model-activation / follow-family` grant on the catalog target digest. Its floor refuses every other operation.
No client action, witness exemption on manual commands or implicit policy grant is added.

The service compares generations against the highest active sibling in that scope and subscription channel.
Only the packaged catalog establishes either family and generation, keyed by channel and exact native model ID.
Missing entries cannot qualify. Both catalogs must allow the lifecycle and subscription, and the higher CLI minimum applies.
Dispatch keeps its existing registered-family precedence.
Both rows need a current lifecycle, worker role, matching source-bound profiles with AI consent and the same login
capacity key and executable. Both login and run state must be inside the installation.
A sealed CLI measurement must meet the new minimum. Only after these checks does the service query a Codex
candidate. Catalog and panel reads never start the service probe. The connected absolute executable is resolved
and pinned under the existing headless isolation rules. The login lock covers the isolated process, which runs
in a fresh private directory. Only this probe sets `CODEX_SQLITE_HOME` to that directory so repeated reads
avoid masked state files in the login directory. It reuses the worker's file credential store override.
Codex 0.179.0 reads an explicit `sqlite_home` before the environment and lacks `--ignore-user-config` for
`app-server`. The experimental stdio sequence is `initialize`, `initialized`, `account/rateLimits/read`.
The 0.179.0 schema requires `rateLimits` and permits a null or absent `rateLimitsByLimitId`. The main snapshot
and every supplied bucket must each report `hasCredits: false` and `unlimited: false`. Unknown credit shapes,
mismatched responses, cancellation, errors including failed cleanup, a timeout or output over 256 KiB across
both streams leave the candidate waiting. The 10 second budget includes 3 seconds for shutdown after
interrupting the process group on timeout or cancellation. The runner retains neither stream. Only two flags
reach the application. No model turn starts. Quota consumption is unmeasured and the check cannot establish
the balance at a later dispatch.
The sealed audit decision precedes the v43 command. Under the writer lock, the catalog store rechecks the channel,
source and target revisions, retirement and any explicit chat shutdown. Only an absent worker row can advance.
The v43 receipt records the activation, workload and policy grant. Only a new write emits the service notice.
A failed candidate check emits at most one diagnostic per scope per sweep through the service error observer.
It carries only a registered code, a random diagnostic ID and the fixed operation name. Cancellation emits none.
The panel identifies the current first revision by its receipt. No profile, consent, chat or payment record changes.

Class and folder limits and delivery permits remain sealed. Open assignments inside a valid start limit can select a
new worker. The spending digest covers the selected profiles, so a changed assignment invalidates a pending proposal's
old admission basis. Already admitted work and explicit pins retain their models.

Tier and role live in one versioned registry, `assets/model-roles/model-roles.json` (roles `brain`, `worker`, `recovery-decision`,
`memory-evaluator`; tiers `worker` and `frontier`; the BeUser walker and evaluator roles declare `admits: "connected"` instead of a
tier, so every catalog model the scope has active serves them, see [BeUser](beuser.md)). Activation is permission. For the Brain,
owner 2026-11-06 replaced the frontier-only gate: every connected active model may plan by default; below-recommended models
receive a note, without substitution. An authored organization `model_roles` overlay still binds, and inactive models or a
model explicitly excluded with the per-model Brain switch remain refused. The shipped role table and the person's own `/roles`
assignments are recommendations for Brain; other tiered roles retain their eligibility gates. A model without a role row is
shown as pending ("new model: role pending") in `deckent doctor`, the monitor and `/roles`; a person may assign it with
`deckent models roles set` on their own terminal card. The write is one
compare-and-set row in the global `model_roles` overlay, audited like other governed config writes. API-channel models connect from a
registered catalog row (`connect.tariff`, `connect.route`): a model the release does not list needs no source change, and a row
without usable terms is refused, never priced by guess. A model-family word in a source string literal fails the architecture check
(rule G5).

Metrics v2 (ledger v60) records effort, the reported model with its evidence label, duration, evidence kinds, human-decision and
quota-park rows, the sealed assignment, and (S8-1b) the agent and the failure cause. Standing admission of proposals stays off for
every WorkClass until the A8 consistency measurement on N1.

## Memory (S4, S4B-1…S4B-7)

The journal (ledger v61) keeps facts and lessons per scope with one writer, a full-text index behind a search port, and the life cycle
candidate → verified → retired; nothing is deleted except by purge. A read failure after authorization is a typed hold, never an empty
memory. "Verified" needs a person or an independent evaluation record; the AI that wrote an entry never verifies it, and memory
verify, retire and purge are on the AI hard floor except for the evaluator's own verify and contest.

- **Write.** The `<owner>/memory-distiller` identity reads accepted work's sealed evidence off the hot path and writes candidates. Only
  WorkClasses with a declared retention and "no personal data" produce candidates; the Core registry (`assets/memory/automation.json`)
  declares only `small`, with a provisional 90-day retention. Workers may add a bounded `lessons` claim to their report; it is
  candidate input only and is never shown to a worker or the Brain. Text that looks like a secret or hidden characters is screened out.
- **Verify.** The `<owner>/memory-evaluator` identity asks one model whose catalog maker differs from the maker of every model that did
  the source work (re-derived from the sealed Runs). The model comes only from active `memory-evaluator` role rows; with none, nothing is
  evaluated and entries stay candidates. Calls, spend and contests per scope per day are registry bounds; a subscription row needs the
  owner's delegated-use consent. `deckent memory` shows which evaluator would serve and what its answers can cost a day.
- **Review and purge.** `deckent memory review`, `verify`, `retire`, `purge` and contest resolution are person-only terminal cards.
  Purge writes a sealed journal first, tombstones every revision and the search row, deletes the evaluator calls' content, and is
  replayed after a backup restore; reads hold with `MEMORY_PURGE_REPLAY_HELD` until it is. The card says what purge does not delete.
- **Read.** At Run admission verified entries of the Run's scope, WorkClass family and target, readable by the admitting person, are
  frozen as a labelled data part of the worker prompt (`MEMORY_CONTEXT_HELD` on a failed read; a part without room is withheld with a
  warning). The Brain's planning context gets the same selection (`BRAIN_MEMORY_CONTEXT_HELD`). Auto-verified entries are used only for
  low-risk WorkClasses.
- **Rollout.** `deckent memory rollout` shows the phase, every criterion with its numbers and the exact next command. Phases follow
  `assets/memory/rollout.json` (provisional): extraction on, verification shadow, context shadow, then context on (phase 3, after 20 fitting
  shadow admissions and clean overflow, integrity, secret and purge checks) and verification on (phase 4, after evaluator agreement of at
  least 90 % over 20 blind decisions, 30 decisions since the last false pass, the injection corpus passed, zero independence violations
  and a contest rate of at most 10 %).

## Auditor and safety holds (S5, S5b)

Every refused agent tool decision and every plain allow that ran is sealed in at most one `policy-turn` record per turn (none when the
turn decided nothing; lists bounded, counts exact; mode relaxations, standing and full-access allows have their own audit events). The
record is written after the turn, best effort: a refused write does not fail the turn and is not reported. AuditFollow reads
verified events after a sequence and reports gaps; it has no runtime operation yet (that waits for the next protocol step). The
`<issuer>/auditor` identity may only inspect, list and verify. A hold now carries its source: an operator hold, or a Nervous or Auditor
safety hold that only a person at an interactive terminal lifts (`RUN_HOLD_PERSON_REQUIRED`); every resume is a sealed decision.

### Access refusal summaries (reader beta.2, writer beta.2.1)

The shared strict audit subject union reads `access-refusal-summary` v1 through store decode, seal verification, list/show/export,
AuditFollow and Nervous re-parsing. Since beta.2.1 the audit application writer and the seal producer accept this subject only for a
refusal deckent itself decided (`deckent-decision`) on a local basis at a chat or worker tool call (`canWriteAuditSubject`); CLI- and
adapter-reported refusals are not written, and nothing is backfilled. Existing subjects retain their schema and canonical bytes.
Refusals remain best effort and add no seal-before-response or stop behaviour.
A missing `old_string` is an ordinary planning error outside this refusal summary. The default `deckent-worker-core@9`
asks for one reread and corrected retry in that case. The [edit tool](agent-tools.md) still requires an exact match,
including line endings. Its retry hint accounts for the LF display of CRLF and CR in `read_file`.
Previously pinned worker instructions retain their original text and version.
Beta.2.3 writes the `installation-rebind` v1 contract readable since beta.2. Under existing file custody, the repair owner supplies
the locked change to the audit application before publication and reports each source or project outcome separately. The operation
follows the published lineage head where available. Each company-pinned scope receives its own seal and keyed binding projection.
Only the exact `installation.rebind` v1 bootstrap refusal also enters the local refusal writer. Missing evidence never blocks repair.

The subject carries `operationClass` (read/write/execute/invoke/connect/authority), optional registered `operation {id, version}` and
`tool {name, version}`, `decisionSource` (deckent-decision/cli-reported/adapter-reported), open pattern-bounded `reasonCode` and
`evidenceBasis`, and `target {role, identity: {keyId, digest} | null}`. Codes and role/key references accept ASCII catalog tokens
(`[A-Za-z0-9][A-Za-z0-9_.:-]*`, length from the audit limits registry); they are not names, paths or diagnostic text. The digest is
64 lowercase hex characters, a scope/domain-separated keyed identity, never a plain target hash. Key ownership and authorised
resolution arrive with beta.2.1: the writer keys the target with the installation's local integrity key, and an OS-user reader in the
same installation, company and scope can match one stored invocation against it; anything else, and a null identity, renders “Target not resolvable.”

`firstObservedAtMs`/`lastObservedAtMs` are observation times, distinct from the envelope's flush time; `count` is positive and
`countBasis` exact/at-least distinguishes a total from a lower bound. `samples` holds at most the audit registry's refused-call limit
of full call references; `overflow` reports omitted observations, never a claim of complete detail. Optional `turnId`, `call`,
`runId`/`taskId`/`attemptId`, `generation`, `invocationId` and `commandId` refer to existing identities. Task requires Run; Attempt requires Task; generation requires Attempt; a supplied turn must match its
call samples. All nested objects are strict. Reason, evidence, resource-role and operation/tool tokens stay open so an Enterprise
adapter can use registered codes without another Core reader release. Source/class/count-basis enums are protocol semantics.

Human list rows show class, source and target role. “CLI reported a refusal; Deckent did not decide (cli-reported)” is an attributed
CLI report, not a Deckent policy decision. `adapter-reported` similarly attributes an adapter; `deckent-decision` identifies Deckent's
own decision. Show renders all fields plus lower-bound counts and unresolved targets; `--json` exports original events unchanged.
The list projection may carry `related` records and `correlationLimited`; these are read-only context, outside the sealed events.
A matching policy allow and refusal are displayed as “Allowed by policy, refused at the boundary”: scope, principal, turn, round,
index and call id must all match. Lookup works in both directions across pages, verifies every candidate and uses configured
`audit.pageSize`/`audit.maxRecords`; reaching the bound is visible and never proves absence. Truncated policy/call samples can leave
an unprovable relation. AuditFollow continues to export unchanged events, sequences and gaps; its wire shape has no new fields.

## Nervous and lost-worker recovery (S6, S6R-1…S6R-6)

Nervous (`src/engine/core/nervous/`) evaluates deterministic rules (`rules.json`, revision `core-2026-10-23`) over existing signals:
container gone, dead launcher with or without its container, Docker unavailable, crash loop, policy-refusal flood. Each case gives one
sealed `recovery-detection` proposal from the owner's standing list (fence the Attempt or hold the Run, stop an orphan container,
restart a service component, alert the Brain, hand to a person); Nervous itself writes no state and calls no model. In `live` mode the
broker runs a proposal only when its rule is marked `live`, the owner holds a standing policy grant (`recovery-action`/`apply`, never
grantable to an AI) and an executor exists (`src/engine/core/nervous/internal/broker.ts:43`). Every rule in the Core seed is
`provisional`, so `live` seals proposals and executes nothing until the owner promotes a measured rule by its exact id and version.
alpha.55 has no rule-promotion command and no card for the `recovery-action/apply` grant, so in alpha.55 live Nervous and automatic
recovery cannot act, and recovery shadow produces no data while Nervous is shadow (recovery reads only executed stop steps,
`src/composition/core/runs/internal/recovery.ts:80-81`). The promotion card is planned for alpha.56.

When a fence and stop do run, the slot is released only with termination proof bound to the same worker (the container id stored at
create and the incarnation seen at the first running observation); without proof the Run gets a Nervous safety hold. Recovery then
decides the case (`recovery_cases`, ledger v66): an effect gate checks that every effect of the lost Attempt is settled, a
`recovery-decision` role model (frontier tier) reads the sealed evidence and chooses between a continuation in a new Attempt and a
person, and `continueLostTask` opens the new Attempt only with the owner's grant `recovery-action`/`apply` `continue-new-attempt`.
Recovery reads only cases whose Nervous stop step was executed (`src/composition/core/runs/internal/recovery.ts:59`), so no automatic
continuation happens before a Nervous rule is live. Bounds (`src/domain/core/recovery/internal/policy.json`, provisional): one automatic
continuation per lost task, three Attempts per task across stall, loss and retry, four recovery actions per Run. An uncertain effect is
never sent to a model; it goes to a person. Isolation (alpha.56 D2, owner `invariant_now`): every effect intent is principal-produced
(S6R-1 producer gap: no surface stamps an Attempt producer), which is honest only because a worker has no route to a customer system.
The dispatch record declares this per Attempt: the Docker profile v3 records an isolation block (`network: none`, egress `none` or
`provider-gateway` with the catalog provider; it must equal the block its options derive), and the proof is the create-time refusal:
the supervisor starts a container only after the daemon reports that network mode (`SUPERVISOR_ISOLATION_MISMATCH` otherwise). Network
scope only: unix sockets inside dependency read-only binds are not checked. The native worker bootstrap additionally requires its per-launch capability, delivered as a private read-only file mount (no key in argv, environment, profile or logs), before the one credential read; the supervisor verifies that capability mount with the socket and bootstrap. Long socket paths use the private IPC root hidden by every open shell sandbox, including sockets opened after spawn. A lost Attempt whose record carries no block (written before alpha.56), an unreadable one
or a wider one is held for a person (`isolation-unproven`), never continued. A worker route to customer systems is new owner-admitted
scope (a governed worker operation route that stamps the Attempt producer); a non-Docker adapter must record the same block when it lands.

For each contained native worker shell, the bubblewrap adapter intersects the current file masks with the
workspace deny rules and exact tracked paths. A hard link alone never qualifies. Ordinary calls and calls with
input mounts use the same preparation. Git runs directly in a separate bubblewrap sandbox with read-only clone
metadata and a private directory beside the checkout. It marks those paths `assume-unchanged` in a copy of the
index, preserving sparse checkout entries. The shell sees only the copy mounted read-only at `.git/index`.
Other repositories use their own indexes. The adapter removes the temporary files after the call. If preparation
fails, all masks and the original read-only index remain in place.

The clone keeps its original index. Patch capture and `run_check` compare the host tree with the base under
the existing patch exclusions. Credential paths such as `.npmrc` stay excluded. The worker tree gate scans
the actual files independently, and delivery applies the retained changes to its own base.

A circuit breaker counted from sealed decisions survives a restart, and a case already
decided in shadow is not asked again after the switch to live. Every escalation and Nervous hold code is shown in words (EN/TR) on
`run inspect`, `/runs`, the monitor and the hold card; `deckent doctor` names both modes and the grant state.

## Headless subscription Brain and quota (S3-1…S3-5, S9, F3, F4)

For a separate Brain call, the connect kind `claude-cli-subscription` runs the official `claude -p` as the person's own OS user with the Brain's own deckent-owned
login (s3c, owner 2026-10-24: layout resource `headlessLogins`, `headless/logins/claude` under the global state root, 0700, never backed
up, never read by deckent; signed in by the person's `deckent models login --connection claude-cli-subscription [--sso]`, the CLI's own
sign-in at their terminal; the person's `~/.claude` is not used, and `--config-dir` is the person's override): one turn, no tools, no MCP,
`--safe-mode --restricted`, `HOME` set to an emptied run directory and the login directory as `CLAUDE_CONFIG_DIR`, the system prompt in a 0600 file and the message on stdin, never in argv. A preflight without a model call checks
the binary, its version range, required flags (help-hidden flags proven by a parser refusal in an empty temporary config directory) and
the login fields. Guards stop the process group when the CLI reports an API key source, a tool, an MCP server, a plugin outside the
registry builtin provenance class or a model other than the pinned one; every refusal is typed and nothing falls back to an API. Every inference and
preflight spawn runs inside a bubblewrap realm (the person's own sign-in, `deckent models login`, runs outside it at their terminal because
it needs their browser, and holds the login lock): system prefixes read-only, the login directory the only writable host directory, an empty network
namespace whose one way out is a relay to the provider's allow-listed gateway, and file-size, descriptor and core-dump limits. Without a
usable realm the kind is refused with `HEADLESS_ISOLATION_UNAVAILABLE`; there is no unisolated path, so the kind is available to
customers wherever the realm works. One call is in flight per connection. An AI/MCP actor or a background role (recovery decision,
memory evaluator) uses the subscription only after the owner's consent on the connection (`--delegate ai,system`); otherwise
`HEADLESS_DELEGATION_REFUSED`.
Inside the realm the registry's limiter (util-linux `prlimit`) sets per-process CPU time (soft limit SIGXCPU, hard limit SIGKILL), data
size (`RLIMIT_DATA`, which covers `mmap` since Linux 4.7) and the realm's task count (`RLIMIT_NPROC`, counted per user namespace since
Linux 5.14) before the relay starts; the relay checks those bounds on itself, samples the realm, and names a bound that stopped the CLI by
a reserved exit code. A named bound becomes a rejected receipt (`resource-limit`, field `cpu-time`, `processes` or `memory`; Brain:
`HEADLESS_LIMIT_REACHED`); an interrupted turn is never named a bound, and data and task attribution is sampled, not kernel-reported.
The gateway keeps its refusals as counts and DNS host names (bounded by `providers.json`): each call's record carries them (the responded
`headless.egress` block or the rejected body; shown by `deckent models invocation` when content is retained), and a 0600 `egress.json`
beside the preflight record feeds the doctor Brain-login line. The CLI's OAuth refresh lock is a name beside its login in the login
directory (registry `refreshLock.names`; none exists at rest and none appeared during in-realm `--version`, `--help` and `auth status`); the
realm binds that directory itself, so file exclusion is shared with the person's own sessions, but a process-id staleness check would see
across PID namespaces wrongly, and deckent cannot serialize sessions it does not start. deckent therefore starts no spawn while such a name
exists and serializes its own spawns per login directory with a 0600 lock in the global headless root; past the registry wait it refuses
with `HEADLESS_LOGIN_BUSY`. The S3-3 switch `models.headless.preview` is retired: the key still parses and is no longer offered.

The Codex CLI has the same headless step (owner 2026-10-31). Its connect kind `codex-cli-subscription` stays a worker kind and, with
`connect.headless`, writes the declaration, a `native-cli-headless` profile in the catalog family `codex-jsonl` (registry
`headless.protocolFamily`), the consent and the chat activation whether or not a worker image exists. The admitted worker image gates only the
worker model activation (owner 2026-10-31, narrowed): without one the connect takes the chat activation alone, activates no worker model and
says so (result `worker: image-required`); with one it also activates the worker model, as before. `deckent
models login --connection codex-cli-subscription` signs the Brain's own `headless/logins/codex` in with `codex login` (ChatGPT, file
credential store). The call is one `codex exec --json` turn with the read-only sandbox, approvals never, no persisted session, user config
and execpolicy rules ignored, every documented tool switch off and the system prompt as `model_instructions_file`; the message is on stdin
and `CODEX_HOME` is the login directory. Codex has no turn flag and no tool-disable flag for `apply_patch`, so the line guard enforces one
thread and one turn and stops the process on any item other than the answer, its reasoning and the bounded startup notice below (a tool item is `guard`, field
`item.<type>`); an error line is `quota` (the worker's `providers.json` patterns), `login-required` (registry patterns) or `invalid-output`.
The guard acts on an event the CLI reports, so it is not a pre-effect block: the read-only sandbox and the realm bound what could already
have run, and the realm still leaves its private memory and the login directory's state writable. The completed turn is final (any later
non-blank line, parsed or not, is `guard`, field `after-turn`), and its usage must carry valid input and output counters, with cache counts within the input total;
a missing, empty or malformed record is `guard`, field `usage` (the Claude result's four counters likewise), so an unknown consumption
never settles a reservation as zero; per-model counters that are missing or invalid stay absent, never a provider-reported zero.
The preflight reads `codex login status` (exit 0 and `Logged in using ChatGPT` on stderr; an API key is `HEADLESS_LOGIN_REQUIRED`). The
stream names no model, so the answer is attributed to the argv-pinned id (`modelEvidence: argv`), weaker than the Claude guard; the
worker's rollout reader does not apply because the call keeps no session file. The flags are sourced from `codex exec --help` 0.166.0 and
learn.chatgpt.com; the realm bounds are the Claude ones and the step is unmeasured against a real Codex turn. Revision `-r2` (owner S12
probe: the exact argv, an empty `CODEX_HOME`, no network, no login) replaced `tools.view_image`, which 0.166.0 `--strict-config` refuses
as an unknown field (the WALK21 unknown calls), with the feature switch `features.view_image`; the preflight proves `--` flags by help but
not `-c` keys, so such drift is visible only as the evidence below. The CLI's own counted stream retries arrive as error lines
`Reconnecting... <n>/<max>`; a line matching the registry `reconnectPatterns` is a notice, tolerated up to `maxReconnects` (the CLI default,
5) per call, and past that bound it is `invalid-output` (`reconnect-limit`); any other error line and `turn.failed` still refuse. Even with
`--ephemeral` and memories and history off, the CLI writes its own state databases and `installation_id` into `CODEX_HOME`; that is the
Brain's own separate login directory, so this is accepted (lead 2026-10-31).
Revision `-r4` (F14 R2, 2026-11-01) also disables `features.code_mode_host`. Only an item of type `error` whose complete,
case-sensitive text matches the registry's anchored Code Mode fail-closed `noticePatterns` may continue, up to `maxNotices` (1)
per invocation; another is `invalid-output` (`notice-limit`). The notice emits no answer and cannot complete a turn. All other
item errors, top-level errors (apart from counted reconnects) and `turn.failed` refuse. The empty-login, network-isolated 0.166.0
parser probe reached `turn.started` with `--strict-config`; it proves key acceptance, not a completed model call.

A CLI of either family that ends by itself before a complete turn (a crash, a missing result, a refused argv) settles as incomplete
evidence (`interrupted`, `complete: false`), so the receipt stays `unknown` (`transport-error`, ledger v73 unchanged) and keeps an adapter
body `process-exit` (schema version 4, read by `readHeadlessRejection`, owner-approved) with the exit code, the signal and a stderr summary,
the only CLI text a body may carry. The summary is an allowlist (Astra 2875/2878 R1): a whole line matching one of the CLI's registry
`stderrAllow` rules (parser and connection diagnostics from the probe captures) is stored only as the rule's fixed `keep` text with
identifier-shaped captures (a flag or field name, never an echoed value), still redacted with the call's known secrets, newest first within
`stderrSummaryBytes`; every other line is withheld and counted (`[N stderr lines withheld]`). Timeout and cancellation still throw. When `send` throws a
registered error code after the claim, the engine keeps only that code as the unknown receipt's evidence. S7 (owner 2026-10-31): connect
keeps the executable path the person gave or PATH found (a path with `.`/`..` segments by its realpath) and every call resolves it again;
a changed realpath, size, mtime or inode runs the preflight once, every spawn binds the resolved file, the preflight record keeps
`updatedFrom` while the version differs (`readHeadlessLogins` `cliUpdated`, catalog `doctor.headless.updated`), and a path that leads to
no executable file is `HEADLESS_CLI_UNAVAILABLE`, whose text names the reconnect command. Profiles sealed with a realpath stay valid.

In an eligible native chat, `propose_work` prepares a draft for the chat model to return
within its existing tool session. This uses the chat sign-in, the authorized preparation
result and a normal CLI close. The [same-turn finalizer](run-planning.md) verifies the
retained answer in a private read before any proposal reaches the person's approval card.
A Brain on another sign-in or API connection, chat without a native planning session,
explicit `/do` and external MCP and SDK planning keep the separate planner.

When a separate Brain call exhausts its subscription quota, the Brain waits visibly and cancellably if the known reset is within
`brain_planner.quotaWait.maxWaitMs` (15 minutes, provisional, at most two attempts) and then plans once more under a new derived command
id; otherwise it returns `HEADLESS_QUOTA_EXHAUSTED` with the reset time. The wait appears in the standalone monitor and MCP
`inspect_monitor` before a Run exists. A worker Run parked on a quota waits at most `runRuntime.quotaRecovery.maxWaitMs` (default 5 hours)
and then asks the person (`quota-ask`: keep waiting or use the next candidate); it is never cancelled on its own, and an AI cannot answer.

## Agents, standing, statistics, suggestions and signer keys (S7, S8-1a…S8-5)

An agent definition (ledger v64) is versioned data: persona text, WorkClass bindings, skills pinned by id, revision and digest, and an
optional manager that forms an org tree (cycles and depth over the registry bound refused). The tier field stays empty (owner A4).
Agents and local skills are defined on the person's terminal card; an imported skill needs its declared pin to match the received bytes
and a valid signature (hard floor in versioned code, no AI can relax it). The system, never the Brain or a model, selects each task's
agent from its WorkClass binding and standing (ledger v67: candidate, active, redesign-required, retired), seals the agent, revision and
skill-set digest, and a candidate agent always needs the Run card. `deckent agents stats` and MCP `inspect_agent_stats` show acceptance
with integer Wilson bounds over non-overlapping windows; only failures attributable to the worker or the evaluator count, and every line
says "association, not causation". Signer keys (ledger v68) give each AI or system principal its own Ed25519 key, which only a person
enrols, adds or revokes; every AI or system catalog write carries a `catalog-action:1` signature verified inside the write transaction,
and the HMAC-chained `revocations.log` re-applies revocations at start-up. Private keys stay in the non-backed-up `signers` resource.

The `<owner>/catalog-aggregator` pass (incremental, off the hot path) applies registry rules to those statistics and seals suggestions
(ledger v70: promote, redesign, revise, a new agent, a new skill) signed by its own key; a suggestion changes nothing by itself, and an
overlay of `catalogEvolution.overlay.suggestions` may only lower its bounds. A person decides on terminal cards: `deckent agents
promote|demote|restore|retire <agent-id> --work-class <id>`, `dismiss <suggestion-id>`, `standing reset --work-class <id>` and
`define|define-skill --from-suggestion <id>`, whose draft is rendered at card time through that person's memory read filter and is
never stored or returned over MCP (a skill drafted from lessons is marked as AI output). An AI principal with its own active key and a
scoped grant may do the same through the signed MCP tools `define_agent`, `define_skill`, `import_skill`, `change_agent_standing` and
`dismiss_agent_suggestion`; the transition table in versioned code refuses a suggestion's producer deciding it and an AI promoting or
restoring a revision it authored (`src/domain/core/agent-catalog/internal/standing.ts:71`). A person-authored revision with the same
skill set inherits its promotion ("carried over"); an AI-authored revision starts as a candidate. Automatic narrowing happens only for
a `calibrated` rule in mode `on` (`src/engine/core/catalog-evolution/internal/pass.ts:110`); every Core rule is provisional. The
monitor shows open suggestions, a revoked signer whose promotions are still in effect, an aggregator without a signing key and an
unavailable registry; the revoke card demotes a revoked key's promotions in one step.

## Ledger steps and read compatibility

alpha.55 moves the ledger from v59 to v70 (`CURRENT_LEDGER_VERSION`, `src/adapters/core/sqlite-ledger/internal/schema.ts:18`; the lead
renumbers at landing if needed). Every step is additive; no earlier row is read or rewritten. The local runtime protocol stays v29.

| Step | Adds |
|---|---|
| v60 | metrics v2 rows |
| v61 | memory journal and its search index |
| v62 | version step for system assignment (work input v2, sealed assignment) |
| v63 | effect-producer index |
| v64 | agent and skill catalog |
| v65 | memory automation tables (support, extraction, evaluations, contests, purges) |
| v66 | recovery cases |
| v67 | agent standings |
| v68 | signer keys |
| v69 | agent statistics pass position |
| v70 | catalog suggestions, their state history and the aggregator's window cache |

An older build refuses a newer ledger, so going back to alpha.54 means restoring the backup taken before the switch; the switch and
rollback notes are in [known limits](../../../../docs/known-limits.md#core-layers).


### Reading delivery responsibility in the terminal

The terminal uses the authorized Run view. It shows a pending delivery as queued only when the view is complete and
the newest ticket for every pending part matches its current Attempt and says the service owns the next step.
This read grants no permit. After the final yes, progress and results leave input in the composer.
The terminal follows one part at a time by scope, Run and Task. A complete Run queue view identifies a successor
in submission order. A conflict retry follows the service's enqueued Run and command IDs, one hop per poll.
The terminal checks the same scope, task and target, rejects cycles and stops at 32 hops per chain
(`terminal-delivery/internal/window.json`). The new job gets its own card and consent. A refused, failed or
exhausted retry ends polling. After a lost execution response the terminal reads the ticket without resending.
Reconciliation continues in the background.
A human decision appears once and returns the part to the strip even when the permit watch is off.
Preparing a ticket with `y` in this terminal also opens its question once when ready, including on a verified retry in a new job.
Service work releases the window. A draft or another window keeps focus until the person switches to the card with Ctrl+O.
Closing the card with Esc leaves it available through `/deliver`.
When another delivery passes, the terminal discards a rejected yes and reads the current question in the same window.
It bounds retries during preparation, arms the new card afresh and never resends a decision. An explicit no keeps its original scope and ends the card.
Returned batch outcomes precede the current part status. Only a confirmed delivery gets a success line.
Job numbers expand on collisions among observed jobs. Reads and decisions still use the full scoped identity.

### Subscription source binding (alpha.63 K18 author candidate)

The native headless v1 definition expands with optional `sourceBinding@1`: installation, company, scope and owning principal.
Legacy definitions still parse. Connect reads catalog and activation facts through their existing policy-protected read-only owners,
without treating a legacy profile as invocation authority. Only the person-witnessed connect writer establishes a missing binding; inspection and invocation
refuse an unbound legacy profile with `NATIVE_AGENT_RECONNECT_REQUIRED`, without writing authority. Reconnect cannot move an already
bound profile across these identities. Keeping an identical binding does not require a new witness; existing consent
withdrawal and narrowing stay available, while extending consent still requires its own witness. Fresh direct subscription resolution checks the persisted source; ONCE use checks that same
source in its original context before honoring the current target lease. Profile digests seal the full binding.

Capacity identity is separate from authority. On first admitted legacy invocation, the existing ledger v74 resource writer may bind
its sealed UID and canonical login directory using registry capacity, without reading credentials or granting consent. Missing,
moved or invalid directory metadata gives the reconnect refusal, never a capacity-exhaustion diagnosis. The claim transaction owns
this metadata write; occupancy observations do not bind resources. A failed claim rolls back a newly established resource.
Author fixture evidence lives in external `proof/ALPHA63/k18`; assembled release, independent and live acceptance remain separate.

## Terminal delivery order (2026-12-30)

The terminal marks a fresh keyboard order in the optional v36 card capabilities. Before the model runs the service checks the last line and terminal witness, then snapshots visible tickets and retained patches. A recorded, completed, unsteered turn can use that snapshot once through `deliveries.open`. The model supplies no decision or target. Other requests keep the read-only view.

Owner 380 lets `RunLifecycleApplication` record a person's acceptance of a worker's unknown check against the retained patch with `patchShown: false` when system verification is configured. The queue accepts the resulting revision as usual. Ordinary accepted work with no unknown check follows the same criteria as a card, including installations without an extra system check. A merged patch requires configured system verification for both permit and sentence delivery. Acceptance, enqueue and seal are separate writes. An interruption can leave accepted work or a waiting ticket without automatic delivery.

`WorkPermitApplication` seals a v6 `delivery-sentence` event for each eligible ticket. Its digest binds the request including actor, attempt, patch, target, policy and deadline. The seal expires within 24 hours of capture or at a shorter configured permit limit. Queue waiting uses this window. For a ticket ordered while queued, the service counts `targetQueue.ttlMs` and `targetQueue.verificationTimeoutMs` from the persisted start of that ticket's verification. A repeated sentence reports an active order without renewing it. After a pre-effect timeout or expiry, a fresh typed order can submit a new ticket for the same accepted patch unless the person declined it. The next service owner can reclaim the identical pre-effect ticket under a higher epoch. After queue verification the application checks withdrawals, current policy, dependencies and changed paths, then records `delivery-sentence-used` with the candidate and evidence before the existing single-ticket executor starts. Publication and adoption each recheck consent. Interrupted effects follow queue reconciliation. The terminal reads recent outcomes through the existing waiting query. A newer ticket supersedes stale notices. The terminal remembers a bounded set of notice digests per person and scope with its private session history. This presentation state grants no authority. Work outside the allowed classes remains in `/deliver`.

A typed order can pass an unanswered card without consuming a work permit pass. The queue groups at most `targetQueue.batchSize` consecutive independent parts from that order. A recorded yes stays first. The ticket keeps its identity and gets a fresh verification window when its turn returns. A rejected publication or adoption yes reopens the current question once, with no automatic answer.

Under [owner 381](../approval-and-delivery.md#sensitive-deliveries-after-a-terminal-order-owner-381-2026-12-30), the same order offers sensitive changes in one terminal card. The service uses the batch witness and sealed decision for the displayed set. A single yes permits both effects through each matching ticket’s order. The terminal keeps the read-only details with the question in its conversation. Neither model nor MCP has an answer port.

A delivery card's explicit no seals every ticket ID, target key and patch digest together in one v6 `target-batch-decision`. A revision change blocks a yes while a witnessed no on the still-live card covers its original parts. Closing or timing out sends no answer. The service parks waiting tickets if recording the no fails. Before submission, sealing and each effect, the order checks all matching tickets for the attempt, including expired ones. Legacy digest-only decisions conservatively cover tickets whose lifetimes overlap the decision. Incomplete history blocks the order. A declined patch can return on its own card for a fresh human decision.
