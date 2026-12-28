# Brain Run planning

DO-DILIM-B, 2026-10-12, based on `4cd6837f`; landed in alpha.31 (`/do`, `deckent do`, SDK, MCP). This contract
describes the planning behaviour; it does not by itself record independent review or live acceptance.
The owner-admitted `do` boundary is defined in [ARCHITECTURE.md](../../../../ARCHITECTURE.md).

`BrainPlanCommand` v1 carries intent, scope and command identity, with an optional
exact model reference. SDK `planRun`, CLI `do --request ... --json`, MCP `plan_run`
and terminal `/do <intent>` share one Brain planning application. Versioned
`brain_planner` configuration selects the prompt template. Capabilities derives
the JSON schema from the existing RunProposal contract and stages JSON, schema
and task-graph parse failures. Graph failures retain a safe typed rule (criterion id, dependency, cycle or unregistered kind), never provider diagnostics. The model proposes a graph; the authenticated
principal and existing engine admission own authority.

The existing connected-model invocation owns activation, binding, credentials,
spending, claim and response custody. Separate Brain planning has one model step, no tool loop
and no blind retry; a subscription quota refusal with a known reset within
`brain_planner.quotaWait.maxWaitMs` (15 minutes) waits visibly and plans once more
under a new derived command id (at most two attempts). A correctable refusal (an unregistered
task kind; unparsable or off-schema JSON) re-plans at most `brain_planner.correctionRetries`
times (registry default 1, ceiling 1, 0 disables; D-02 amendment 2026-10-28): the previous answer
(secrets redacted, bounded) and the refusal are appended to the one user message (the shape every
Brain adapter, the headless CLI included, takes) under a command id derived from the refused call;
each call is spent and budget-gated as any Brain call and the last receipt is sealed. A second
failure is the typed refusal naming the kinds, with the rejected draft's tasks as its detail. Before metered invocation, the ledger-first scope budget
(with configured fallback) must exist and have available capacity. A literal-zero
tariff on exclusively literal-loopback endpoints needs no money budget; the
invocation still owns validation, quote, freeze checks and reservations.
Prompt context carries a budget (currency and limit, never the moving remaining
amount, so a retried plan resends the identical request) only when applicable.
The system, not the model, bounds the declared ceiling (owner 2026-10-17): after
the planning call the Brain application caps it at the scope's remaining money;
the model's number can only narrow it, and source verification accepts a
proposal ceiling at most the retained draft's in the same currency with the
exact graph and permissions. A ceiling refusal names the money left (EN/TR) on
the response that recorded it. Selected subscription-only or explicitly local
(`billingAxis: 'local'` on a Docker task profile without a subscription binding,
Jev d8b2a0ce) worker bindings carry `budgetSemantics: not-metered` into the
sealed admission; undeclared/unknown/mixed/API profiles keep the admission
ceiling check. No total Run spending ceiling is enforced during execution. Since alpha.55 the
`claude-cli-subscription` headless transport plans through the same invocation authority and gates (see
[core layers](core-layers.md#headless-subscription-brain-and-quota-s3-1s3-5-s9-f3-f4)).

The system, not the proposer, decides which permissions admission evaluates
(a model's invented `scope/inspect` and `model-invocation`
entries refused its plan). `evaluatePermissions` derives one `task/execute` per
graph task and reads it as execution-time `TaskApprovalAdmission` does: an
explicit deny refuses the plan early and `NO_GRANT` means the optional task
restriction is absent. A task-level require-approval is not a plan decision
(g4-cift-onay, owner-approved 2026-10-18): it never raises the Run-create
verdict; `TaskApprovalAdmission` asks it once, at reservation, on the policy
current then, and the plan card names those tasks ("Asked once, just before it
runs (task approval on the policy current then): {tasks}"). Run create stays the
create decision itself; reserve, attempt execute, pool and work-target use keep
their own gates at the real action (attempt ids do not exist at plan time). The
proposal's `requiredPermissions` stays stored exactly as authored, so digests,
source verification and v1/v2 replay are unchanged, but it is advisory only:
entries outside the derived set are shown once each on the `/do` card and the
approval summary as "also mentioned (advisory, not evaluated, grants nothing)"
and are never evaluated or granted. accept_mark (owner 2026-10-18, Jev
2f191a60): a model's unregistered kind/action or repeated entry is marked "not
recognised by this installation" (response-only `unrecognisedPermissions`,
derived from the current registry, never stored) instead of refusing the plan;
a person's own list is still refused (`RUN_PROPOSAL_PERMISSION_UNKNOWN`). One
catalog (`runProposalPermissionCatalog`: policy vocabulary + registry proposal
permissions) serves both paths. A plain Run create without a proposal is
unchanged.

A successful repeated command/input reads its recorded proposal and sends no
second model request. Failed or interrupted invocation claims also forbid a
second send. Configuration drift can conflict. A planning-capable native subscription
chat uses its actual chat model when Brain is unset or shares the login's capacity
binding. The approval card identifies the actual model and discloses a different
selected Brain on that login. The same-turn finalizer checks the framed draft after
native close and binds the proposal source to the chat invocation. Under owner 167,
the MCP actor's inspect check and the durable receipt match precede any body access.
The person verified on that exact chat connection must have current content-read
permission in the same installation and scope. A fresh read-only SQLite transaction
matches the receipt and checks the live connection and turn pin before fetching and
verifying the body once. The body goes to the single private finalizer. The source
check verifies the draft and admission rechecks retained metadata under the actor's
authority. A refused read ends the step and points the person to `/do`. The same-turn
finalizer has no quota or correction retry. Its v2 contribution adds the billing axis to the original contribution
fields: template/version/digest, input/context/output/request digests,
binding, activation, normalized usage and bounded masked summaries. Intent and
context are redacted before invocation; graph text and summaries are redacted
before proposal storage. Same-turn usage covers the whole chat invocation, including planning.
Agent-turn system prompt v15 (B7: a real Codex chat model summarised the tool result
instead of writing the plan) also tells the chat model that a `propose_work` result
starting with the challenge line asks for the plan as its next and last message.
A refused plan ends the turn with its cause and the person's own words as the `/do`
step. The footer then adds no stream-error words. A lost admission reply keeps the original
command ID for inspection in both the live response and the stored turn, even if the final answer omits it.
The final model answer is preserved, including on replay. It cannot authorize another job.
Zero settled tool calls can coexist with a committed admission. Terminal, Desktop, CLI, SDK
and MCP proposals meet the same check in Run creation. CLI `do` masks the command ID on output.

The approval request seals a versioned digest of the sorted set of risk occurrences in its
scope. Each member identifies the command and Run, with the turn and call-derived command,
proposal revision or approval and decision IDs that produced the risk. Completing a Run
does not change that occurrence. Ledger v81 indexes turn commands, outstanding decisions,
matching request summaries and active jobs. The current decision is matched by command even
if the link to a replacement card has not been saved. For v80 turns without an intent,
the migration derives the command from stored work tool calls. It cannot recover a call
with no durable trace. The private set is stored with the card. Only
inspectable, unmasked references that fit in full are shown. The card counts omitted jobs.
Only the shown members of a verified person Allow on another command count as acknowledged.
An older card without a set cannot acknowledge a risk. A missing receipt or unconfirmed
admission requires approval. For an accepted job, only a recorded `stop` establishes normal
completion. Until then a new request requires approval, even while the earlier turn is still
running. Identical nonempty stored request summaries always require approval.
A different active job may add one information line if the plan and warning leave space.

Before admission, every remaining risk must belong to the sealed set. Verify a prior
acknowledgment before loading proposal and Run details. The Run writer checks the scope's
work revision against that sample. A change invalidates the sample.
Recompute outside the lock, with at most one retry of a transaction aborted before the
Run write. A resolved risk can disappear. New evidence of risk requires a replacement
card even when the summary looks identical. A committed command replays its receipt.
A lost Brain planning
reply precedes admission and points to the invocation receipt.
CLI and Terminal accept a decision receipt only for the same scope, approval, next revision,
command ID and decision. On a missing or mismatched reply, Terminal directs the person to
inspect that approval and check the effect at its target before retrying. A definitive refusal of
session permission leaves the pending approval card available for another decision.
The same v15 line (B9) asks the chat model to call `propose_work` at once for a
change request, since the plan card is the person's confirmation. A routed turn that
offered the work tool and ended with no tool call also ends with that `/do` step.
Since owner 379 both hold only when `terminal.directWork` is `false`; otherwise the v16 prompt
keeps small changes in the chat and `propose_work` is for large or parallel work.
Brain template run-proposal v8 asks coding criteria for the files' state (paths and
bytes changed, nothing else), never a Git representation such as a rename record.
A2 source verification for separate plans consumes retained response content under
existing model `inspect-content` permission, revalidating its parsed output digest.
Purged or unavailable content cannot authorize a fresh Run.
Template/input summaries are planner attribution bound into the proposal, not a
reconstructed prompt trace. A full prompt/response trace store is separate work.

CLI and MCP return pending approvals without deciding them. The terminal previews
the original approval card and uses existing interactive TTY authority; rejecting
then submitting a revised request creates a new command. Registry standing
admission remains subject to scope and policy gates. Admitted Runs link to `/tasks`.
Graphs and durable acceptance criteria serve both dogfood and customer business
processes; the planner introduces no Git/ERP-specific execution or acceptance flow.

Aborting the model wait prevents proposal/Run handoff. It cannot prove remote
provider cancellation or zero charge. After atomic admission begins, the existing
admission/uncertain-outcome contract owns reconciliation; the terminal preserves
a returned Run identity even if local cancellation races with that handoff.
Author evidence and independent/live limits are in external
`proof/DO-DILIM-B-2026-10-12/WORKER.md`.

## Subscription quota recovery (KOTA-D1)

Native worker events carry an additive `quota-exhausted` hint with optional window,
nullable reset time and adapter source. Claude emits it only for the documented
rejected status; allowed/overage warnings remain observational. Codex error
matching comes from the adapter JSON registry. These hints never prove process
termination or authorize an API fallback.

The existing Task evaluation ingress verifies exact Attempt output custody, a
definite nonzero uninterrupted exit and sealed model evidence before recording
quota exhaustion. Model substitution retains its failure consequence. A quota
evaluation atomically classifies the finished Attempt, leaves its Task pending,
parks the Run and retains channel, reset/deadline, evidence digest and configured
retry bound in the immutable evaluation receipt and Run snapshot. It records no
acceptance metric and executes no business criterion or Git-specific retry flow.

`runRuntime.quotaRecovery` v1 supplies `maxResumes` (zero disables automatic
recovery; the shipped registry default allows one). A known future structured reset time within `runRuntime.quotaRecovery.maxWaitMs`
(registry default: 5 hours) sets the deadline. A reset beyond that bound records `resetBoundExceeded` in the Run wait and
classified Attempt observation, never grants automatic recovery and asks a person at once; an unknown or stale reset waits the bound.
When the wait ends the Run parks as `quota-ask` and is never cancelled on its own: the person keeps waiting (at most
`maxRewaits`, 3 times) or takes the next candidate; an AI cannot answer. Elapsed waiting is not reset evidence. After a
known reset, lifecycle advancement moves the finished binding to retained history
once and allows a fresh generation with the exact frozen profile. Fresh admission,
policy, approvals and launch authority still apply. Uncertain effects and
cancellation forbid automatic recovery. Multiple waits keep the latest deadline.

Only `claude-rate-limit` signals with a known future reset within the configured
bound open installation-wide channel holds. Weak `codex-text`/`exit-text` and
unknown/stale/over-bound resets park only their own Task/Run. Codex exhaustion
patterns are narrowed and explicitly marked `unverified` with source/date metadata;
fixtures are not observations of a vendor CLI version.

Installation ledger channel holds exclude matching tasks at reservation and
atomically refuse new dispatch claims, including already reserved tasks. Existing
dispatch custody continues under its original grant/claim; no claim is stolen or
replayed into a fresh launch. Holds survive cancellation/terminal Run state until
their deadline or an explicit operator release. Ledger v54 projects Run waits
transactionally into `run_quota_waits`; active channel/deadline indexes serve
reservation, dispatch and inspection, which uses the current clock. The v53→v54
migration backfills historical waits once without rewriting retained snapshots.

CLI `deckent pool quota-release --channel <id> --scope <scope>` and SDK `releaseQuota`
use one application and the separate installation-level `pool/release-quota` policy cell.
MCP does not advertise `release_quota` until the post-beta delegation slice (owner
2026-10-18, hide_until_slice); no MCP capability group grants it. The selected pool must exist and be authorized; each
pool assigned to a Run with matching active waits also needs installation-level
release-quota authority; resume alone never grants it. Any denied pool produces a sealed refusal without changing any
Run. The writer re-reads the affected pool set under `BEGIN IMMEDIATE` and refuses
`RUN_STORE_CONFLICT` before writing if an unauthorized pool appeared during the
policy checks; a new wait on an already authorized pool is covered. Default MCP
grants do not permit it. A release ends matching active waits across the installation,
including local weak-signal waits, without changing provider reset timestamps
or the pool hold. Snapshot revisions, replay receipt and sealed audit commit
atomically. The receipt and audit carry the affected `poolIds`; the audit also
identifies the pool whose decision it records. Replay reauthorizes the original
affected pools and never releases later waits. Historical receipts without a pool
list refuse replay with `RUN_COMMAND_CONFLICT` rather than guessing their authority
scope; historical audit records remain readable. Cancelled/terminal Runs remain terminal; an operator hold remains
held. Pending quota bindings move to history so fresh reservation is possible;
normal admission/policy/approval/dispatch gates still apply. Exact replay does
not release later waits. Failure to seal audit rolls back the change.

Inspect and monitor expose only the target task and wait metadata,
not another scope's identities or output. Inspection wait projections also omit
channel identities and evidence digests; canonical records retain both. EN/TR labels distinguish a known reset,
an unknown reset and exhausted automatic retries, show the date beyond 24 hours,
and include the quota-release command hint. Completion summaries show code patch
counts only when positive; generic business Runs do not acquire a Git delivery counter.

The quota payload/config are versioned additions to existing JSON contracts;
legacy snapshots remain byte-equivalent on read and during v54 backfill. Ledger
v54 adds quota wait indexes/projection and release receipts through the existing
explicit migration and versioned service-start backup path. Read/normal client
paths do not migrate. An older binary must not reopen the newer ledger.
Author fixture/check evidence is outside Git in KOTA-D1 proof; paid, live, N1,
browser, hosted and independent acceptance were not performed by this lane.


BRAIN-BAGLAM (2026-10-13; landed in alpha.32; the worker-model choices below apply to the legacy templates v1/v2 only:
since alpha.55 the selected template v4 names WorkClasses and the system assigns models, see
[core layers](core-layers.md#system-assignment-and-model-roles-s0-s1-s2-m2m5)): context projection v2 replaces raw
execution-registry serialization. It carries sorted kinds with `template`/`prepared`
pairing and template provider, merged WorkClasses, installed evaluator parameter
JSON schemas, policy vocabulary, applicable budget and scoped worker-model choices.
Prepared parameters, argv, task prompts and prompt composition are excluded.
Evaluator schemas come from the same installed Zod parameter schemas used by
admission; the planner owns their JSON Schema rendering. Each template's model
options reuse worker admission checks for exact ids, channel/provider, activation,
lifecycle and pinned CLI minimum (including the existing image-refresh caveat).
An option carries `(channelId, modelId, auxiliaryModelIds)`, template profile,
billing (`null` for older catalog metadata) and supported efforts. The default
auxiliary list is empty; `availableAuxiliaryModelIds` is the same channel's admitted
set from which the existing bounded workInput contract may select helper ids.
This avoids enumerating combinations; admission still verifies the final compiled
pin and effort and remains the authority. Truncated choices are not an admission
promise. No models are activated or substituted by context preparation.

`brain_planner.context` config owns `maxKinds`, `maxModels`, `maxEvaluators`,
`maxBytes`, `requestMaxBytes` and `tokenFramingAllowance`; shipped defaults live in
the versioned planner asset. Count limits apply first, then complete entries are
removed until the full scope/WorkClass/context envelope fits UTF-8 `maxBytes`.
`truncation` records reason and omitted counts; metadata that cannot fit yields
`BRAIN_CONTEXT_TOO_LARGE`. Redacted context and the complete request have final
byte guards. Context declares paths `not-inspected`: this slice discovers no files,
and v2 forbids invented paths beyond those explicitly supplied in intent.

The selected `run-proposal` template is v4 (context v3 with memory); v1–v3 stay selectable and the
v1 digest is unchanged (v2 was the selected template when this slice landed). Task `acceptanceCriteria` is described as criterionDefinitions ids.
Projection version participates in contextDigest; contribution/input/output/receipt
versions and successful replay semantics stay unchanged. A retained v1 proposal
replays after v2 selection without another token count or model send.

Before a model send, the existing governed invocation measurement path counts the
exact prompt when binding capability and profile endpoint provide a counter. No
claim, spending or model execution occurs at measurement. Input count plus the
prepared completion cap must fit the narrower profile/served window. Without a
counter, UTF-8 request bytes plus configured framing is a tagged conservative
estimate; without a known window only the byte cap is asserted. The estimate is
not a tokenizer or a guarantee for arbitrary custom chat templates. Overflow is
`BRAIN_CONTEXT_TOO_LARGE`, with an EN/TR next action. A complete provider rejection
is `BRAIN_PROVIDER_REJECTED`, carrying only the typed reason and HTTP status;
incomplete/unknown outcomes remain unknown. Raw provider bodies never enter
Brain error parameters. No automatic retry or new acceptance/effect flow is added.
Yazar kanıtı ve açık sınırlar dış `proof/BRAIN-BAGLAM-2026-10-13/WORKER.md` içindedir.

BRAIN-DUSUNME (2026-10-13; landed in alpha.33): `brain_planner.maxCompletionTokens`
selects the planning call's completion cap independently of terminal chat.
Omitted or `null` inherits the effective terminal cap, including its profile limit;
an explicit positive safe integer is not silently narrowed. The native adapter
still rejects a cap beyond profile `maxOutputTokens`. Profile request/response
byte limits and context windows remain binding; raise the planner cap only within
those declared limits. Shipped defaults are registry data, with no universal
claim that one token budget suffices for every model or intent.

`brain_planner.reasoning` is `model-default` (shipped default) or `off`.
The default sends no thinking override. Explicit `off` requires supported
`chat-template-enable-thinking@1` on the current OpenAI chat binding and sends
`chat_template_kwargs: { enable_thinking: false }`; otherwise it refuses with
`MODEL_INVOCATION_REASONING_UNSUPPORTED` before token measurement or model POST.
This does not select another model or change activation, policy or approval.

The final request, including the planner cap and template switch, is used for
token measurement, context fit and the existing governed invocation. Its spending
quote reserves from that same completion cap. The existing profile `responseMaxBytes`,
delivery checks and `MODEL_ACTIVATION_DELIVERY_UNFIT` rule remain unchanged; token
budget selection does not enlarge transport capacity.

A length finish with empty or whitespace-only answer yields
`BRAIN_OUTPUT_TRUNCATED` in EN/TR, naming the effective cap and the planner budget
or supported thinking-off setting. Reasoning text is never an answer. Other empty
responses retain `BRAIN_OUTPUT_INVALID stage=content`. No proposal or Run is stored
for these failures. Failed invocation replay never resends; after changing settings,
submit a new request/command identity. Successful proposal replay still returns
the recorded proposal even after settings change, without measurement or POST.
Templates, context and contribution versions/digests are unchanged; the existing
request digest binds the added native settings. Author checks and open limits are
in external `proof/BRAIN-DUSUNME-2026-10-13/WORKER.md`; independent, hosted and
live/N1 acceptance are separate.

KUCUK-DUZELTMELER (2026-10-14; landed in alpha.36): `RunProposalResult` optionally
projects `planningSpending` from the source invocation's authorized read-only
inspection. It carries spending class, currency, settled minor-unit amount and
evidence (`measured-tariff`, `provider-reported`, `settled-local`, `held`, `unknown`).
The existing receipt binds command, invocation, model, actor and response; no new
model call or money settlement is introduced. Denied/unavailable inspection stays
unknown without invalidating an already recorded proposal. A held or missing
measurement never becomes zero or an estimated actual charge. Local literal-zero
planning without a reservation shows the pinned free class and unrecorded money.
CLI proposal and shared `/do` previews render a separate planning line; worker
subscription/free exemption is explicitly labelled as worker spending. Declared
ceilings use the shared currency formatter in proposal and approval summaries.
A returned admitted Run leads the shared preview with its durable identity and
next observation command, so additional budget/planning text cannot push that
identity behind the details in a cancelled planning summary.
Author evidence: external `proof/KUCUK-DUZELTMELER-2026-10-14/`; independent,
hosted, built binary and live/N1 acceptance remain open.

Quota re-waits and shared holds (K07–K08, beta.2.3):
A personal quota re-wait preserves the original reset classification. Shared holds end no later than the provider reset,
even if the Run waits longer. For older answers that lost the over-limit flag, the shared hold query checks the original
Attempt classification before selecting a hold. The lifecycle writer restores that flag before deciding automatic recovery.
Historical receipts and deadlines stay intact. Releasing the last bound quota wait clears its question and preserves any independent hold.
An explicit resume can reconcile an older orphaned question with a recorded release and no remaining quota binding.

## alpha.55 additions

alpha.55 adds four planning facts; [core layers](core-layers.md) holds the details. The Brain model must hold the `brain` role and be
active in the scope, otherwise `BRAIN_TIER_REFUSED` before any budget read or model call. A reply that names a worker model or effort is
refused with `BRAIN_ASSIGNMENT_REFUSED`; the system assigns models from the WorkClass candidate list. Templates written for context v3
(v4 at that release) receive the scope's verified memory as a labelled data part (`BRAIN_MEMORY_CONTEXT_HELD` on a failed read). A
subscription quota refusal waits visibly within `brain_planner.quotaWait` and is shown in the monitor before a Run exists.

**Amendment (owner 2026-11-06; reconciled 2026-11-11).** The alpha.55 Brain role gate above is historical. Every connected active
model may plan by default; below-recommended is a note. Authored organization role restrictions, inactive models and explicit
per-model Brain exclusions still bind; no model is silently substituted. The shipped selection is `run-proposal` v6
(`src/capabilities/core/run-planner/internal/templates.json`); historical v3/v4 templates retain their original contracts.
See [the owner amendment](../../decisions/owner-decisions.md#owner-kararlari-2026-11-04-06).
