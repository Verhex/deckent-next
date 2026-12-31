# Task approval, live sessions and isolated delivery

Full contracts (moved from ARCHITECTURE.md 2026-10-05; the short contract summary stays in ARCHITECTURE.md).
Kaynak/Source: ARCHITECTURE.md @58537c7f lines 2566–3344; original contract text below is verbatim; subsequent dated additions are marked separately.


Task admission approval is an additional restriction before scheduling's capacity-limited candidate
selection, rechecked under the reservation transaction. Composition installs this additional gate when
the policy has task-resource rules; absent task restriction is not an execution grant. It does not
replace execution policy or the pure launch reducer. Durable requests/decisions/receipts use the shared ledger (table since v31, rebuilt in v38 and v40), scoped MAC
custody, explicit expiry renewal and one application across SDK/CLI/MCP. `task-admission:2` binds the
validated policy content as well as immutable Run/task/execution/requester identity. Pending requests
consume no reservation slot; approval requires a new reservation command. Old receipts never expand.
Request expiry bounds decision time; current policy can block future reservations. Notification
consumption, a separate approval-revocation surface and worker-native callback approval remain open.

A verified principal and a live session are distinct contracts. Local privileged decisions bind the
OS process birth/TTY/session evidence and, through the native runtime socket, its connection lifetime. A zero-timeout kernel poll and exact SO_PEERCRED check distinguish
normal request half-close from full disconnect before delayed Node socket events.
Wall and monotonic deadlines plus revocation are checked before mutation. The trusted wall clock never runs backward within
one process (a floor over observed time; WSL2 was measured stepping back ~2.1 s every ~30 s) and a decision is never
earlier than its approval's creation; this orders local records only — it does not synchronize processes or keep expiry
advancing during a backward step, so elapsed-time limits use monotonic deadlines and cross-process skew stays explicit.
**Time contract (I40).** Core components that compare wall times read the platform `SystemTrustedClock`, never raw
`Date.now`: composition wires it once per operation into tariff acquisition, preparation, quote and send, invocation
records (claim/permit/outcome, cancel, purge), Run reservation and the installation journal (`init policy --apply`, Docker-gated
apply/resume); adapters keep their `now: () => number` port. Installation journal updates are also record-local monotonic
(`updatedAtMs = max(record.updatedAtMs, now)`), so a backward host step or a retry in a process whose clock is behind the persisted
`createdAtMs` keeps the journal's exact `TIME_ORDER` rule (SECRET-WRITE-CLOCK, batch 22).
Tariff observations are process-bound (WeakSet provenance), so the floor alone orders them; tariff expiry
(`now >= expiresAtMs`) stays exact and the floor only moves forward (during a backward step expiry is noticed up to
one step late, as before). Records written by another local process may lead this one by an independent step:
task-approval admission tolerates a decision time at most `MAX_WALL_SKEW_MS` (5000 ms, a versioned platform invariant,
not configuration) ahead of the reservation time. The allowance orders records only: it never extends request or
tariff expiry and never bypasses MAC integrity or `requestDigest` checks. Cancellation delivery and recovery read the trusted clock; a persisted `claimUntil` / `nextEligibleAt` of another process is
taken over only when it is at most `now − MAX_WALL_SKEW_MS`, in the atomic claim decision for every entry point (I40-b; cost: every
retry waits retryDelayMs + 5 s, including a process's own). Config write-lock waits and in-process failure backoff are monotonic;
lock age subtracts the allowance before age-based reclaim; worker heartbeat age is `max(0, now − mtime − MAX_WALL_SKEW_MS)`.
W3-AUTHORITY requires nonzero controlling-TTY evidence and matching terminal character devices on the peer's fd0/fd1 for **both** human
allow and deny; a client-declared channel or a turn capability does not bypass this. `APPROVAL_INTERACTIVE_REQUIRED` leaves the request
pending and adds no decision. The session rechecks terminal evidence before privileged settlement. Hard-floor allow still requires
at least turn-bound assurance (Core attests it with the initiating process's capability; selected extension producers may attest a stronger level). There is no automation exception; TTY attestation cannot prove human presence against a same-UID
process that allocates its own PTY. MCP handlers run under the separate `<host>/mcp` actor; protocol v26 introduced that actor context on
service calls (lifecycle `[26,25]` at the time) and the current runtime protocol (v32) still carries it; model/spend mutations require a rule explicitly naming that actor. Template v9 adds only MCP observation,
including through add-only custom-policy upgrades; that is the historical v9 default. The v19/v20 template now gives the
shared AI actor scoped model-call, read and scratch rights, mode-eligible edit/shell rules, and proposal rules that require
a person's card in every mode. Consent, budget/quota and sandbox checks still bind. MCP has no approval-decision tool.
See [the v19 amendment](../decisions/owner-decisions.md#owner-kararlari-2026-11-04-06) and the current template in
`src/domain/core/policy-template/internal/first-run-template.ts`; existing owner rules/terminal spending authority are preserved.


CI-FIX-R5 (`lane/ci-fix-r5`, 2026-10-04; landed in alpha.5): nonempty stale config-lock recovery retains the
existing generation tombstone, verifies that the observed generation moved and is no longer named at the lock,
then exclusively creates a sibling `.reclaimed` receipt before emitting the typed warning. Two successful Windows
rename returns therefore cannot elect two warning claimants; a same-generation no-op remains bounded contention.
The receipt cannot block a new lock owner. A receipt IO failure propagates after movement, retaining the tombstone;
a later caller can acquire the free lock. A crash between movement/receipt and warning can omit the warning;
this is not an exactly-once notification guarantee across crashes. Live, foreign and unreadable owners remain holds.
Receipts and tombstones remain retained without automatic pruning. Evidence and exact candidate identity:
external `proof/CI-FIX-R5-2026-10-04/README.md`; exact ff871b73 source/evidence review passed (assigned2331 plus supplementary review), while hosted platform acceptance and landing remain open. Owner published PR1. Hosted run37227979617 finished5/6 with a WindowsNode26 migration fixture30s timeout. CI-R6 ac431a26 has bounded independent three-file source/docs/evidencePASS and owner publication to PR1; it separates three unchanged corruption checks into independent fixtures under the existing30s budget. PR body was repaired through REST with exact readback after the old CLI failed. Luna final report for hosted37229533893 records all six required jobs SUCCESS; every artifact pins tested PR merge e9ad0f0d28549ed0bf370e1cc9b146c2af53b21b, distinct from headac431a26. PR1 was squash-merged on2026-10-04 to remote main99edf8f50ae2ea1b18e3b305a48c2992d7c7749b; its tree is identical to reviewed R6ac431a26. New-main push run37233301305 on exact99edf8f5 concluded2/6 required jobs successful: Ubuntu24/26 SUCCESS, macOS24/26 and Windows24/26 FAILURE; all six artifacts bind that commit/run. PR green evidence is not a new-main result. Four isolated CI diagnostic/fix lanes preserve validation/security/disposal invariants. Live remains owner-only. Protected dirty local main was not switched. No config-lock/product authority changed.

Remaining raw-`Date.now` comparisons across
processes (record-only timestamps) are listed in the I40 review and are not yet on this contract. Agent tool approvals (I40-c B, owner 2026-09-27): request and turn timestamps read the trusted clock, and only the requesting process determines expiry, using its floored wall clock and the monotonic TTL anchored at request creation. The deciding application authenticates, authorizes, seals and persists the decision without independently expiring tool-call requests; a record already expired is still refused. The producer checks expiry while waiting, after asynchronous policy work and immediately before the effect claim. A recorded allow is decision history, not evidence of execution nor an extension. The record schema permits `decidedAt >= expiresAt` only for `agent-tool-call` subjects (createdAt lower bound and task/operation expiry bounds unchanged); an older build refuses such a record with `APPROVAL_INTEGRITY`, and mixed reading is prevented because the same batch moves the ledger to v41, which older builds refuse.
This Linux local witness
is not remote bearer authentication; `token-verified` remains an extension port, not a shipped verifier.

**Operation approval broker (C12 G1/G2, ledger v40).** A catalog operation whose policy answers `require-approval` no longer stops
with `EFFECT_APPROVAL_REQUIRED`: the approval subject `operation` {operation id@version, target, commandId, input digest, target
binding, expected version, compensates} is opened (producer integrity, `approvals.requestTtlMs`) and the first submission returns
an `approval-pending` outcome (EffectApprovalPending, schemaVersion 2; settled EffectResult v1 unchanged byte-for-byte) — no intent,
no effect (owner Q1: approval → intent → effect). After an `allow`, resubmitting the same command applies the effect once: the
intent carries `approval {approvalId, actionDigest}` and consumes it; another commandId or input is another request; the allow is
usable only within `admitWithinMs` (descriptor data, default `approvals.requestTtlMs`; owner Q3) and a decision time beyond
`now + MAX_WALL_SKEW_MS` is refused. The core never blocks; SDK `awaitApproval` / CLI `deckent operation … --wait <ms>` poll and
resubmit once (owner Q2). Ledger v40 adds `operation` to the approvals subject CHECK (backed-up migration; a v39 build refuses
v40). Since protocol v15 (2026-09-27) runtime clients receive operation-subject
approvals: the terminal `/approvals` lists them (run/task `-`, request summary) and decides them on the y/N card; a v14 client cannot
reach approval operations at all (current version only). The hidden-subject view for versions below 15 remains the engine contract
(excluded in page selection before LIMIT, Astra 2128), tested in process. **Runtime operations and MCP operation tools (C12 G4, protocol v15).** `executeOperation`, `compensateOperation` (input: the effect
command) and `inspectOperation` (`{schemaVersion: 1, scopeId, commandId}` → `{schemaVersion: 1, record}`) are v15 control operations,
current version only, bounded by `delivery` (an inspected record carries the command input; an answer beyond the delivery is
`RUNTIME_SERVICE_RESPONSE_LIMIT`, an execute outcome is durable first and replays by `commandId`). The service runs them through the
same composition function as the CLI/SDK (`withEffects`), with the kernel-verified socket peer as principal and that connection's
live witness as session (the `configuredApproval` pattern): same scope membership/company (`SCOPE_UNKNOWN`, code only), policy,
broker and effect contract. Inspection of an existing record requires an allow. There is no inspection approval workflow,
so `require-approval` returns `POLICY_APPROVAL_UNSUPPORTED` without record details. A missing record still returns null.
For execution and compensation a required approval answers `approval-pending`; the same command resubmitted after an
allow settles once (no wait over the socket). The client validates and correlates every answer. MCP `execute_operation`,
`compensate_operation`, `inspect_operation` use the runtime client; their hints are derived from the installation's reachable
catalog (unified catalog restricted to configured target kinds): read-only iff every reachable operation reads, destructive iff
any writes or is irreversible, open-world iff any exists; compensation is bounded by the whole reachable catalog (Astra 2139 R2: the compensating operation resolves from the current catalog
while the pairing comes from the original intent's pinned descriptor, so any reachable operation may be a pinned compensation;
compensate hints ≡ execute hints); idempotent from the
engine's commandId replay; inspect is a read-only ledger query. Approval tools and their live-session and four-eyes rules are
unchanged (no MCP self-approval relaxation). CLI `deckent operation` stays on the direct path (no service fallback). A v14 envelope
for these operations is dropped before dispatch (the client sees a transport failure; no dedicated version code).
A tool's JSON result is sent as text and, only when it is a JSON object, also as `structuredContent` (the protocol requires an object);
a list result (`list_approvals`) travels as text only — before C12 G4 a validating MCP client rejected it (`expected record, received array`). Authorization points outside the catalog answer `require-approval` with typed `POLICY_APPROVAL_UNSUPPORTED` (still a
refusal; owner Q8), and cancellation recovery and its classifiers treat it and `SCOPE_UNKNOWN` as denials, never as a crashed page. Installation's two require-approval points (pool grant, shutdown grant) use their own `INSTALLATION_PROFILE_APPROVAL_UNSUPPORTED` (config, exit 78; owner 2026-09-27), like their `INSTALLATION_PROFILE_*` siblings; `init preview` is proven with the compiled CLI, `init apply` shares the same preparation call (inspection only).
C12 G3: agent edit/shell effects verify their `agent-tool-call` record at the effect (same pin-in-intent consumption); the terminal flow, protocol and ledger are unchanged by G3. Refusals are typed tool results (`APPROVAL_REQUIRED`, `_DENIED`, `_EXPIRED`, `_CONFLICT`, `_MISSING`, `_INTEGRITY`), nothing written or run.

**General Core audit port, first slice (AUDIT-PORT, ledger v41; owner 2026-09-27 q4/q5).** Silent decisions Core makes get a durable, sealed audit record through one port: `domain/core/audit` (event v1: `eventId`, `scopeId`, principal issuer/subject, policy revision, caller-supplied `atMs`, typed `subject` — first kind `permission-mode`: mode, cell, tool, turn/round/index/call, derived company and person grant ids, `require-approval → allow`, and a bounded summary: workspace-relative path or the first 200 characters of the shell head plus `argsDigest`; never the raw command or file content), `engine/core/audit` (`AuditStore` port, `sealAuditRecord`/`verifyAuditRecord` on the approval MAC line — `audit-record:1` over event + scope-local sequence + keyId — and `AuditApplication`: `record` returns only after the store wrote the sealed record, committed by the store or inside the caller's open transaction; any failure is typed `AUDIT_UNAVAILABLE`/`AUDIT_INVALID`/`AUDIT_CONFLICT` and the caller applies no effect — "no audit, no effect"; `list` verifies every seal, row identity and sequence continuity within one scope; `count`/`counters` are q5 summary totals) and `adapters/core/audit-store` on the shared ledger. Ledger v41 adds `audit_events` (PK scope+sequence, UNIQUE scope+event id; `BEFORE UPDATE`/`BEFORE DELETE` triggers abort with `AUDIT_APPEND_ONLY`, so append-only is a database guarantee) and `audit_counters` (mutable summaries, no seal). The service-start upgrade backs up v40 (0600) and migrates in one transaction; a v40 build refuses a v41 ledger (`ATTEMPT_STORE_VERSION`). Not yet: a SIEM/export adapter reading the port, sealed counters, retention. Clarification, owner 2026-10-01 (D4 A, Jev ae7a999e): the per-record MAC, per-scope sequence continuity and append-only triggers are the accepted form of the 2026-09-22 audit decision's "HMAC chain" (PLAN governance row, (3)); no previous-record digest is added. AUDIT-CHECKPOINT (2026-10-15; landed in alpha.39) adds per-scope sealed checkpoints in ledger v56 (lane v55; renumbered after billing ledger v55 at the pre-beta wave integration): canonical audit head (sequence + SHA-256 fold), effective policy digest (including same-revision content rewrites), compiled local authenticator/approval-assurance inventory digest, installation id, timestamp and the previous checkpoint digest. Existing v1 event records and seals stay byte-identical. The service checks before its maintenance and on `audit.checkpointIntervalMs`; a changed policy/producer list, broken chain or missing retained head is reported without replacing the baseline. `AuditCheckpointMonitor` owns non-overlapping scheduling and drains on stop; a failed cycle emits typed degraded status and does not brick service startup. Wave security fix (2026-10-15): each checkpoint is written with a sealed `audit-checkpoint` marker event in the same transaction (the marker is the checkpoint head); a marker without its checkpoint is `possible-wipe`/`checkpoints-missing`, a dropped table on a v56+ ledger is `chain-broken`, and neither is auto re-baselined (only the explicit `deckent audit rebaseline` described below re-bases). A cycle with no new event writes nothing. `audit verify` exits 1 unless `match`. Not verified is never healthy: a service that verified no scope (not yet run, empty ledger) is `degraded/not-verified`, a throwing or unavailable verifier is `unknown/unavailable`, nothing recorded yet is `unknown/no-checkpoint-yet`; doctor is degraded for each and the runtime line names the reason. There is no configuration that disables checkpointing. Lead decision 2026-10-15: governed policy writes (`policy.administer`, `/mode`, installer template upgrade) seal `policyDigestBefore`/`policyDigest` (the effective policy they changed and produced) in their audit event; verification accepts the current policy only along an unbroken chain of governed writes from the checkpoint (no laundering of an earlier out-of-band edit; a missing digest fails closed). The re-baseline write is bound to the confirmed status, audit head and policy/producer digests (`AUDIT_REBASELINE_STALE`, asked again up to three cards); the `audit-rebaseline` decide authority is decided again on every card, on the policy read after the answer and inside the write (REVIEW2561 R2). The producer digest summarises the real D1 registry (every registered manifest with its active flag) and the configured `approvals.assuranceProducers` selection, so adding, removing, re-versioning or re-selecting a producer reads `producers-changed` (R3). `deckent audit rebaseline --scope --reason` (approval `decide` on `audit-rebaseline`, on the AI floor; witnessed interactive terminal; y/N) re-bases only a policy/producer drift or a possible wipe; its marker carries the reason and supersedes earlier markers from its sequence on. CLI/SDK/read-only MCP and doctor use the same scoped verification application under existing approval-inspect policy authority. Reads do not heal, migrate, create keys/identities or write checkpoints. Old v41–v55 ledgers with no checkpoints return `unknown / no-checkpoint-yet`; service migration creates the empty checkpoint table without inventing old proof. Full verification pages are bounded by config; exceeding event/checkpoint/scope budgets is unknown/limit, never a verified match. See the public architecture overview for the v1 pull export contract. Source/author checks are not independent review, host-service or live acceptance.

**Roles, bindings and four-eyes (H34 S2, policy v2).** Policy documents are v1 or v2; v2 adds `roles` (role → permission rules) and
`separationOfDuties` (`requester-cannot-approve` over scopes). Role membership lives in a separate `bindings` layout resource
(`bindings.json`, same owner/mode/link/size guarantees as the policy file; owner H34 d): principals → roles over scopes. The source
merges both into one effective document (revision = policy + bindings), so every existing gate evaluates roles; order stays
scope → deny/restriction → require-approval → allow → NO_GRANT; role rules are derived per request for that principal only (exact
issuer + subject); a role is never a call parameter; a binding grants membership in a pinned scope but never declares or pins one.
v1 parsing is unchanged (bindings are not read); an older reader refuses v2. Four-eyes is enforced in `ApprovalApplication.decide`
on `allow` only (the requester's own allow → `APPROVAL_DENIED`). Roles may target `task` rules (2026-09-27): Run reservation wires
the task-admission filter whenever any explicit or role-derived task rule exists in the effective document (`policyGatesTaskAdmission`);
the per-principal decision stays exact, the wiring check is document-wide (unrelated principals may see the approval journal opened). A Run proposal no longer asks a task-level require-approval at plan time (g4-cift-onay, owner-approved 2026-10-18): the plan card names the task, and this reservation filter is the single place that asks it, once, on the then-current policy. An MCP/AI principal still cannot decide it (MCP-NO-DECIDE unchanged). Adding the `bindings` resource changes every installation's layout revision:
admitted but unexecuted Runs from before the update get `RUN_STORE_CONFLICT` at execution (same as earlier resource additions).
Scope access mode is stated at every call (Astra 2126 R1): queries pass `read` and never pin a scope; only write admissions pin.
The sealed adapter registry holds immutable snapshots of factories and manifests (Astra 2126 R2).

**Governed policy administration (POLICY-ADMIN P1–P3, lead decision A1, 2026-09-28).** One Core catalog operation
`policy.administer@1` (target kind `authority-document`, record `installation` = policy.json + bindings.json, version = the effective
`policy+bindings` revision; `effectClass: write`, **`approval: required`**, `precondition: record-version`, no compensation — a revert is
a new change). Input v1: 1–32 typed changes `grant.add|remove|replace`, `binding.add|remove|replace` (`domain/core/policy`
`planPolicyChange`); roles, restrictions, separation of duties and persons' modes are not change kinds yet. **Delegation bound**
(`delegationWithin`, pure): every touched rule — added, removed, both sides of a replacement; a binding touches each permission of each
named role at its scopes — must lie in the bounding principal's own authority cell by cell (action × id × scope; `'all'` is one cell),
in the evaluator's order: a deny/restriction meeting the cell refuses; no allow/require-approval covering it refuses; require-approval
stays at most require-approval; `modeEligible` only from eligible rules; ≤ 4096 cells. The owner root is data: role
`installation-owner` whose permissions `installationOwnerPermissions(kinds)` lists every kind (U2 form); kind matching is the single
`kindCovers` (exact today; the joker kind of S2 = U1 changes only it). No evaluator branch for the owner; a restriction binds it too.
**Never silent (owner M3):** `approval: required` opens a C12 request even on an allow grant, in every permission mode. **I3:** the
bound is the decider's authority — `DelegationBoundGate` (engine/core/approval) loads the sealed approval, refuses a decider without
the authority before any claim (`POLICY_DELEGATION_EXCEEDS`), and the target checks the bound again inside the store's write window on
the exact snapshot it replaces (a claimed command is refused terminally there). **Surface class (I5-i):** descriptor field
`surface: 'authority'`; `EffectApplication` is generic by default and refuses such a descriptor right after catalog resolution, before
target/policy/approval/ledger access (`OPERATION_SURFACE_RESTRICTED`) — CLI `deckent operation`, SDK, the runtime service behind MCP
`execute_operation` and the agent producers (including the MCP client's `mcp.tool.call@1` producer, whose one-entry catalog never
resolves it); only `PolicyAdministrationApplication` passes `{ surface: 'authority' }`; generic `inspect` stays readable. **Audit:**
subject `authority-change` (event v1 union, ledger unchanged): operation, commandId, approvalId, decider, input digest, revision
before/after, change counts — recorded before any file changes. **Writer (P2):** `FilePolicySource.updateAuthority` is the one writer of
both files for every product path (`/mode` included; its wire, grant rules, `permission-mode-change` event and `m-` revisions are
unchanged): both files read under the usual guards, O_EXCL temporaries + fsync, identity of both files re-checked before each rename,
order bindings→policy when the change removes/replaces, else policy→bindings (both intermediate states validated first), chained `a-`
revisions, an archive record per write under the registered `audit` resource (`audit/authority-revisions`, `prepared` before the first
rename, `committed` after the last, full documents before/after; keyed by the C11 wire key for `lookup`: committed or files at `after` →
applied, files at `before` → absent, anything else → unknown), and a cross-process lock injected by composition (the platform directory
lock `policy.json.write-lock`, 5 s bounded wait, typed `CONFIG_WRITE_LOCKED`). Measured (2–4 OS processes, 400–600 writes): without the
lock 39–70 lost updates, with it 0. The `POLICY_*` refusal codes have en/tr texts but no surface maps them yet. Not yet: any surface
(`/policy`, `deckent policy`, protocol v17), refusal audit events, last-owner guard, external-change detection, a sealed archive. MCP approval decisions were removed by owner amendment 2026-10-02.
(Since POLICY-ADMIN P4/P5 the `deckent policy` family and the terminal `/policy` window exist, and the last-admin invariant refuses with
`POLICY_LAST_ADMIN`; see "POLITIKA-P0" below.)

Policy change descriptions put AI widenings first, including lost AI deny or require-approval coverage in a replacement or removal; this order grants no authority.
The wizard claims execution permission was never given only over a proved continuous history with no unexplained canonical grant
in any state; distinct keyless mode writes remain ordinary history edges. Managed rollback has a read-only removal preview using
its existing provenance and delegation checks. Before an interactive CLI rollback decision (and the `/policy` proposal withdrawal),
the surface shows all affected scopes from the current bodies of the proven removal ids as one lossless quoted record per line, with invisible and directional marks escaped; the later apply uses
the same change and preview revision. The `/policy` decision window carries the list in its scrollable body, including `*` for an
all-scopes rule. A narrowed read anchor never narrows the removal list. The sealed summary
keeps the real diff's whole 2048-character budget and appends a whole withdrawal notice, or a whole scope-count notice if it fits.
The persisted count notice points to the current read-only `--rollback --preview` command; it never claims a list was printed.
JSON rollback results include the full validated scope array; the installer has no rollback command of its own.

**Authority hardening (POLICY-HARDEN P3-R, seventh batch).** `ApprovalApplication` takes a `restriction { catalog, surface?, refused? }`:
an approval of an operation whose descriptor is `surface: 'authority'` is allowed only by the application built with `surface: 'authority'`;
every general surface (SDK, CLI through the runtime service, the terminal) gets `APPROVAL_SURFACE_RESTRICTED` (registered,
so the runtime client sees the code); a deny stays open on these decision surfaces. MCP exposes no approval decision tool (owner 2026-10-02). A claimed intent whose authority is gone at settle is
refused terminally (`POLICY_DENIED` → `refused/EFFECT_REJECTED`; no new refusal value). Audit event v1 gains `authority-refusal` (`stage
decide|submit|settle`, code, command/approval ids; no change content). The approval summary of an authority operation is a redacted,
human-readable diff (`describePolicyChange`, ≤ 2048 characters, cut by code point) through `OperationApprovalBroker`'s `describe`; no
protocol field. Remaining: P4 installation root, P5 authority surface, model tool M3, ledger v44+ archive
(v43 is the model catalog since WORKER-CURRENCY-1, sixteenth batch; see "Worker model currency, slice 1" below).

**Company scope registry (H34 S1, ledger v39).** Every request scope resolves to a company or is refused with typed `SCOPE_UNKNOWN`;
no flag relaxes this. Ledger v39 adds `companies(company_id)` and `scope_registry(scope_id PK, company_id FK, origin
'migration'|'start'|'admission')`: one company per scope, insert-only pins, so the company of every scope-partitioned record is the
join through its `scope_id` (no per-table company column). A scope named explicitly in an allow grant of the trusted company policy
is pinned to the configured `company.id` at its first write admission, before any scoped record is admitted; reads never write (an
unpinned declared scope resolves for that read only and holds no records); `scopes: 'all'` reaches pinned scopes only and never
declares one. Once pinned a scope never moves: another `company.id` answers `SCOPE_UNKNOWN` (no disclosure; Astra 2122/2123). No
trusted grant → `POLICY_DENIED` before any ledger access. One composition function (`scoped-request`) serves CLI/SDK/MCP, the runtime
socket peer path, inventory and governed shutdown. Config `company.id` (default `default`, `^[a-z0-9][a-z0-9-]{0,62}$`) is shown by
`doctor --json` as `company.companyId`. `runtime serve` pins the configured company and the installation's own scopes at start; the
v38 → v39 upgrade (0600 backup first, one transaction) pins scopes already in the ledger; a v38 build refuses a v39 ledger. Company-aware
authorization at every port (H34 S3): the membership rule is the one company check; every port's first policy check (`principal.scopeIds`, reason `SCOPE`) consumes its result. Where one installation reads another's records (a `next-project` worker source), the target resolves the scope for its own company and the bridge refuses unless that equals the request's company (`assertRequestCompany`, before any target record is read). A `SCOPE_UNKNOWN` refusal carries an internal typed reason (`COMPANY` | `UNREGISTERED`) on `PolicyAuthorizationError`; surfaces carry the code only, so another company's scope stays indistinguishable from an unknown one. Role bindings never reach a scope pinned to another company; governed shutdown and runtime loops re-enter the same membership per admission/page. H34 S4 removed the retired scope fields: config schema 3, layout registry 3, doctor JSON 2 (config 2 → `CONFIG_VERSION_UNSUPPORTED`, an older layout snapshot → `LAYOUT_VERSION_UNSUPPORTED`; no conversion or alias); the vocabulary gate forbids the retired word everywhere except the HARVEST record. The layout revision changes, so Runs admitted before the update are not claimed compatible. `runtime serve` refuses to start (typed `RUNTIME_SERVICE_SCOPE_FOREIGN`, category `config`, exit 78; no company identity disclosed) when one of its own scopes — its configured identity/loop scopes or any scope the trusted policy declares — is already pinned to another company (owner 2026-09-27 evening decision 6); a read-only precheck runs before any write, so a refused start leaves the ledger unchanged, and the post-write `pinnedElsewhere` check remains a backstop for the admission race. Consequence: an installation cannot change its own `company.id` after its scopes were pinned at a prior start (no company migration operation exists yet). Not yet: run-progression lists runs of foreign-pinned scopes each poll (S3 Q2); a company migration operation.

**Operation target adapter registry (A04-1).** Operation targets resolve through a registry, not a literal: `domain/core/adapter-registry`
(manifest v1: `module {id, version, tier, namespace|null}`, `requires.coreApi {min,max}` against `CORE_API_VERSION` 1,
`provides.targetAdapters`, `provides.operations`, `signature|null`) and `engine/core/adapter-registry` (`AdapterRegistry`: Core
entries at construction own the root namespace, overlays register under their own dotted namespace, sealed after config
registration). Tier and namespace claims grant nothing; a namespace may not equal, nest under or over another or a root id; duplicate
`id@version` and adapter ids are refused; a manifest may add operations but never redefine one (owner Q5, adds-only); a non-null
signature is refused until verification exists (A04-3, owner Q7). Config shape is unchanged (`operations.targets[].adapter` is a
registry identity; `http-conditional` is the Core entry `core.http-conditional-effect@1`). Not yet: module
loading, signature verification and a separately distributed Enterprise package (A04-3), public SDK export of module registration.

**Standard Schema boundary (DEPS-SCHEMA, owner 2026-09-29; eighth batch).** A target adapter factory's `optionsSchema` is a
`StandardSchemaV1<unknown, { kind }>` (Standard Schema 1.1.0, https://standardschema.dev; types vendored verbatim under
`platform/core/validate`, MIT, not an npm dependency), not a zod type: an Enterprise/ERP module may use zod 3.25+, Valibot, ArkType or a
hand-written validator; Core internals keep zod. The registry is the one validation owner (`AdapterRegistry.targetOptions`, used by config
validation, `resolveOperationCatalog` and `targets`). Validation is synchronous: a Promise result is refused
(`OPERATION_TARGET_OPTIONS_ASYNC` in config, `REGISTRY_OPTIONS_ASYNC` at construction; the rejection is consumed); a result without a
non-empty string `kind` is invalid whatever the vendor's declared type. Admission requires `~standard.version === 1` and a `validate`
function (`REGISTRY_FACTORY_MISMATCH`) and snapshots `~standard.validate`, so reassigning it after seal changes nothing. `CORE_API_VERSION`
stays 1 (the change widens what a module may pass; zod 3.25 schemas already satisfy it). The SDK exports the Standard Schema types and
`isStandardSchemaV1`/`validateStandardSchemaSync` through `platform`. Not yet: config sections (`registerConfigSection`) still take a strict
zod object (owner checkpoint C1); the SDK entry still publishes six live zod schema values and 44 `z.infer` types (owner checkpoint C2);
Standard JSON Schema is vendored but unused until zod ≥ 4.2. The MCP `tools/list` inputSchema dialect is pinned by
`tests/fixtures/mcp-wire/tool-input-schemas.json` (draft-07 today; ZOD4-PREP, ninth batch); a dialect change happens only through a reviewed
diff of that fixture. A root union or intersection of object variants is advertised as one merged object (`rootObjectSchema`, alpha.56 F3
Ek A: clients that forward the schema to a model API keep a single root variant); each call is still parsed by the tool's exact zod schema.
Every MCP tool error answers `{schemaVersion: 1, code, message}` (plus `note`/`params` where already given): the localized catalog message
in the installation language, a deckent error through its own localizer and redaction, a zod or unexpected failure with catalog text only
(registered `MCP_INPUT_INVALID`, `MCP_TOOL_FAILED`, `MCP_BUSY`, `MCP_RESPONSE_LIMIT`); an error that would not fit drops back to the code.

**Unified operation catalog (A04-2).** Every producer resolves operations from one catalog: `AdapterRegistry.catalog(configCatalog, configTargetKinds)` unifies the Core code operations (`workspace.file.write@1`, `host.shell.run@1`, `workspace.scratch.write@1`, `network.fetch@1`, `policy.administer@1`, `mcp.tool.call@1` — root registry entries `core.workspace-write@1` / `core.host-shell@1` / `core.scratch-write@1` / `core.network-fetch@1` / `core.policy-administer@1` / `core.mcp-tool-call@1` with no config-built adapter), registered module `provides.operations` and the validated `operations.catalog`, through the pure `unifyOperationCatalog`. Provenance (`core`, recorded by the registry itself; `module`; `config`) is inspection data and grants nothing. Typed refusals, in order: a config target claiming a Core operation's target kind (`OPERATION_TARGET_KIND_RESERVED`), a config entry using a Core operation id at any version (`OPERATION_CORE_REDEFINED`), the same `id@version` from two sources (`OPERATION_CATALOG_CONFLICT`), a config id inside a registered module's namespace — root or overlay, and everything under it — that the module never declared (`OPERATION_NAMESPACE_RESERVED`, owner 2026-09-27 decision 7; checked after an exact `id@version` conflict), a module compensation absent from the unified catalog (`OPERATION_COMPENSATION_UNKNOWN`). Config validation and the composition resolver call the same function, so a configuration that loads cannot resolve differently later; the section-level refusal stays `OPERATIONS_INVALID`. Config shape is unchanged; `findOperation` is gone. CLI `deckent operation`, SDK and the runtime service (MCP) share the one operation producer. The Core ids close the `workspace`, `workspace.file`, `workspace.scratch`, `host`, `network`, `policy` and `mcp` namespaces to overlays. Not yet: the terminal edit/shell producers still hold their own one-entry catalogs over the same descriptor objects; a module `targetKind` without a configured target fails at execution (`EFFECT_OPERATION_UNKNOWN`), not at config time; config entries inside a namespace no registered module owns are still allowed (open).

**Secret store (SECRET-K1, keyring option B, owner 2026-09-29 S1/S2/S5; tenth batch).** Config keeps only `$DECK:NAME` references; every
credential read — config interpolation (`layers.ts`), the model invocation credential and both MCP registry secret sites — goes through one
platform function, `configuredSecretResolver`: an explicit `secretResolver` (tests, SDK callers) wins, else the backend the installation
selected, else the environment. The backend is `SecretStore` port v1 (`src/engine/core/secret-store`: get/set/delete/listNames/inspect, `$DECK`
name grammar ≤128, typed `SECRET_*` refusals whose params/cause never carry a value or store content), chosen from a `SecretStoreRegistry` by
id `<namespace>.secret-store.<name>@<n>`: Core ships `core.secret-store.env@1` (default; read-only, not enumerable — exactly the previous
behaviour) and `core.secret-store.file@1` (`<global root>/secrets.json`, schemaVersion 1; directory owner-only, file owner-only, single-linked,
opened with `O_NOFOLLOW`, re-checked by `lstat`; unsafe → `SECRET_STORE_UNSAFE`, nothing read or repaired; writes under the config writer lock
of that path with atomic 0600 replace + fsync, admitted only when the whole new document (the exact UTF-8 text written, after JSON
escaping) fits `FILE_SECRET_STORE_MAX_BYTES` (1 MiB), the bound the reader enforces — over it `SECRET_STORE_FULL {backend, maxBytes}`, the old
file byte-identical (Astra 2185 R5); corrupt or over the bound on read → `SECRET_STORE_CORRUPT` without cause; POSIX only) and
`core.secret-store.encrypted-file@1` (SECRET-AT-REST, owner 2026-10-08: the same custody core — `createFileSecretStore(options, spec)` with a
codec — sealing the same document v1 as one AES-256-GCM envelope `{schemaVersion 1, algorithm, iv, tag, ciphertext}` in
`<global root>/secrets.sealed.json`, fresh 12-byte IV per write, AAD = backend id + envelope version, under a 256-bit `secrets.key` in the
same root with local-key custody (`withPrivateKeyFile`: 0600, owner, one link, `O_NOFOLLOW`, exactly 32 bytes, created `O_EXCL` on the first
write only). No passphrase: it protects a copied, synced, grepped, printed or git-added store file, not a same-user process that reads both
files or a backup of the whole root — K2 (OS keyring) wraps the key later. A missing key beside an existing store, a wrong key or any changed
byte → `SECRET_STORE_CORRUPT`; nothing is re-keyed or repaired; it never reads `secrets.json`. `doctor` prints one transparency line per
Core backend (who can read the keys); native Windows is `SECRET_STORE_UNAVAILABLE` like the file backend). **Store switch
(SECRET-STORE-SWITCH, owner 2026-10-08 option B, Jev a0284b73; protocol v24 `switchSecretStore`):** the selection is secret custody, not
configuration — the config engine keeps refusing the `secrets` section; one governed operation (`SecretStoreSwitch`, engine) moves every
name of the selected store into another registered store and selects it: input checks (known target, a weaker target only with
`confirmDowngrade` — Core ranks env < file < encrypted-file, an unranked store always asks — and a writable target when something moves) →
the `secret`/`switch` decision (resource id `secret-store`; template v6 `first-run-secret-switch`, v4/v5 and hand-built policies gain it
through `init policy --upgrade [--person]`) → a `secret-store-switch` audit event `{from, to, entries, downgrade, decision}` → copy → read every
copy back (`SECRET_STORE_SWITCH_UNVERIFIED`, selection untouched) → publish `secrets.store` on the exact installation-config document read
(`createInstallationSecretStoreSelection`, digest re-checked under the config writer lock) → delete each moved name from the old store.
Publication before deletion is the crash-safe order (the owner's stated order deleted first; intent kept): a crash afterwards leaves the keys
reachable and `cleaned: false`; the same switch again (`status: current`) deletes copies elsewhere that are identical to the selected ones.
The running service resolves through the new selection without a restart. `deckent secret store` picks from the registered stores on a
terminal (numbered list, y/N for a downgrade) or takes `--to <store>` / `--confirm-downgrade` / `--list`; `doctor` names leftover entries in a
non-selected Core store (counts only) and a non-selected store it cannot list now as unverified (never as empty); a cleanup that cannot
check a store returns `cleaned: false` (Astra 2456 N2). Fresh installs on Linux/WSL (on macOS the store stays closed from beta.2.3 on) through `init policy --apply` (no policy before)
and through the Docker `init apply` path run the same switch with zero entries; with no ledger yet its record is the command result (owner 2026-10-08, Jev 0950f08e). Concurrency (Astra 2456 P1-1, Jev ddfbc6b4): every
secret mutation runs inside the installation's custody section (`SecretCustody` port; adapter `createInstallationSecretCustody`: the
cross-process config writer lock on `<installation config>.secret-custody`, dead owners reclaimed, the directory created owner-only) — the
whole switch from the selection read to the last removal, and each set/delete, which re-reads the selection there and refuses
`SECRET_STORE_CHANGED` when the store it opened is no longer selected; a wait past 5 s is `SECRET_STORE_BUSY`. Lock order custody → store
document → config document. Reference resolution stays lock-free (before publication the old store holds every value, after it the new
one). A v18 secret change
whose known answer cannot fit the delivery budget is refused (`RUNTIME_SERVICE_RESPONSE_LIMIT`) before the policy decision, audit or write
(Astra 2185 R6). Enterprise/custom backends
(vaults, KMS) register through `registerSecretStoreBackend` before `composeCore()` seals the registry (`sealExtensionRegistries`) — no Core edit; `core.` is
reserved. Selection: config section `secrets.store`, installation (global) layer only (a project file carrying `secrets` is refused,
`SECRETS_PROJECT_LAYER_FORBIDDEN`), absent by default so a healed/default-filled project file never carries one, never a `$DECK` reference,
unknown id `SECRET_STORE_UNKNOWN` at load. An explicitly selected backend never falls back to the environment (owner S1: no silent
fallback). Interpolation keeps a backend's `SECRET_STORE_*` code (other resolver failures stay the content-free `SECRET_RESOLUTION_FAILED`).
Surfaces: `doctor` (`--json` `secretStore {schemaVersion, backend, writable, enumerable, status, code}` and a human `Secret store:` line; read
for the selection only, no reference resolved; an unsafe/corrupt/unavailable store is reported, not thrown); `deckent secret list [--json]`
(names only; env backend → `SECRET_STORE_UNSUPPORTED`). The `SECRET_*` catalog texts never contain "secret" followed by whitespace and a word:
the error redactor would mask the next word as a value (observed at integration). Governed changes (SECRET-WRITE, owner 2026-09-29 SECRET-K1
§5 option A + S3 = service socket, twelfth batch): the policy vocabulary (schema 1, additive) has resource kind `secret` with actions
`set`/`delete`; the resource id is the secret's name (`$DECK:NAME` grammar, `ids: 'all'` for every name). The runtime service owns the
change: protocol v18 (introduced for these two operations, see the versioning rule) `setSecret {schemaVersion 1, scopeId, name, value}` and `deleteSecret
{schemaVersion 1, scopeId, name}` (delivery required, current version only, no actor field — the socket peer is the principal; scope
admission `write`) → `{schemaVersion 1, scopeId, name, action, backend, removed}`. `SecretStoreAdministration`: input (name grammar, value 1
B–64 KiB, a writable backend — the env backend is `SECRET_STORE_READ_ONLY` before any decision) → `policySecretChangeAuthorization` (engine;
`evaluatePolicy` for the verified principal only; a request naming another principal is refused) → a sealed `secret-change` audit event for
**every** decision (`decision {effect, ruleId}`, required; never value, digest or length) in the installation's own ledger — the ledger of
the layout whose policy decided (the MCP user-trust precedent; no global-root ledger exists) → the store write only on `allow`. `deny`/no
grant → `SECRET_CHANGE_DENIED {action, name}` (text names the grant to add), `require-approval` → `POLICY_APPROVAL_UNSUPPORTED` (no approval
card for a value-carrying change); an unrecordable refusal is still a refusal; an allowed change whose record fails is not applied; an
allowed record followed by a failed write (e.g. the store's write lock held, `CONFIG_WRITE_LOCKED`) is an intent without effect. First-run
policy template v2 grants the installing principal `first-run-secret-store` (allow set/delete, ids all, installed scope); doctor recognizes
template versions 1..2; an existing installation gains the grant only by editing policy.json by hand until `/policy` (POLICY-ADMIN P5)
exists. CLI `deckent secret set <NAME> [--scope <id>] [--json]` reads the value from piped stdin (one trailing LF/CRLF dropped, ≤ 64 KiB) or
a no-echo raw-mode prompt on stderr (Enter ends, Backspace edits, Ctrl-C `SECRET_INPUT_CANCELLED`); a value on argv is `CLI_USAGE`; `deckent
secret delete <NAME>`; the scope is `--scope` or `terminal.scopeId`. No MCP tool, no SDK surface, no terminal `/secret` yet. A catalog test
renders every `error.*` template (en/tr) with sample parameters — a secret's `{name}` as `OPENAI_API_KEY` — and requires `redactSensitive`
to leave it unchanged. The approval/audit HMAC key stays in its 0600 file (S2). Not yet: OS keyring backend (K2, `@napi-rs/keyring`, S5),
per-scope namespace (S4), a grant-editing surface for existing installations (`/policy`, POLICY-ADMIN P5).
(Since SEC-1, alpha.48: `deckent secret set` runs only on a person's terminal; a pipe, script, agent or CI caller is refused with
`SECRET_SET_TERMINAL_REQUIRED` before stdin is read, and `set` names its vault. Grants for existing installations go through
`deckent secret grant|revoke` and `deckent policy upgrade` on the person's terminal, not by hand-editing policy.json.)
**MCP client (MCP-CLIENT, owner 2026-09-28 S6 a; scoped registry files owner 2026-09-28).** deckent is an MCP client of the owner's
local stdio servers, managed like Claude Code's scoped files (code.claude.com/docs/en/mcp, checked 2026-09-28: local/project/user,
managed on top, `mcp add|add-json|list|get|remove`), never in configuration: project `<project>/.deckent/mcp.json` (shared;
Claude-compatible `mcpServers`, plus deckent `realm`/`timeoutMs`), personal `<deckent global root>/mcp.json` (0600; top-level
`mcpServers` = user, `projects.<real project path>.mcpServers` = local). The same name connects once from its highest scope, whole entry:
managed > local > project > user; an invalid override blocks the name. The company policy is a read interface (`ManagedMcpPolicy`:
servers, allowed, denied; no Core source yet). `${VAR}`/`${VAR:-default}` expand in command, args and env; a project file reads only the
allowlisted non-secret variables of `adapters/core/mcp-trust/internal/registry.json` (SEC-2 F30: any other name reads as its default or empty;
an allowlisted value with URL user info or a credential pattern refuses the entry; the project digest also binds those values) and may not
use `$DECK:NAME` (personal files may). Command, args and url refuse control characters and bidi overrides at load (F28). Trust and tool pins
are product state in unit `adapters/core/mcp-trust` (SEC-2 F29: project/local trust in `<global root>/mcp-project-trust/<sha256(real project
path, dev, ino)>/mcp-trust.json`, never inside the project tree — an in-project or non-private directory is `trust-store-unavailable`; the
file is 0600, owner, one link, ≤ `trustMaxBytes`, atomic), bound to the entry's definition digest (stricter
than Claude Code, which binds approval to the name and asks only for project servers): an unapproved or changed server is never started nor
offered; `deckent mcp approve` starts it in its realm, shows the card (the registry template, never an expanded `${VAR}`) and pins its
tools; every scope needs approval (no silent trust on first use). The agent's read floor protects `.deckent/mcp.json` (read tools, shell
classification, bubblewrap mask, Landlock). The service owns one pool (`RuntimeChatTurnHost.mcp`): a server starts with the first turn that
needs it, negotiates the era with SDK `versionNegotiation: auto` (2026-07-28 via `server/discover`, else the `initialize` handshake offering 2025-11-25 and accepting a server's
answer of 2025-06-18, 2025-03-26 or 2024-11-05, YTK-40; on stdio the SDK probes with a sibling process), is listed every turn and kept for the service's life; the client SDK loads with the first
server start; a crash restarts on next use at most `maxRestarts` times; service stop awaits closing all of them (stdin, then
SIGTERM/SIGKILL) before the endpoint and ledger custody are released. Realm per stdio server (K4): the default is `sandbox-net`
(bubblewrap wraps the long-lived process through the optional `ShellSandbox.usable().launch`, with network and a private persistent HOME
for that server, the project read-only, and the user's HOME, project secrets and deckent state hidden; without a usable sandbox it does
not start); `prefer-sandbox`, `require-sandbox` and `host` are explicit choices, and only `prefer-sandbox` may run on the host, saying so;
Landlock is not offered for MCP servers; an HTTP server has no local process and no realm. A launch-capable provider that wins after a preferred one
was passed over adds the same `… instead of …` line to the server's posture (tools card, per-call approval card); the host fallback and a
`require-sandbox` refusal name every reason with the same bound (REALM-NOTICE). With the shipped providers this path is not reachable
today (Landlock has no long-lived launch: a refused bubblewrap means host or refusal, both already named). Open: the pre-start launch
card (`mcpRealmPosture`) still says only what the realm means ("said at the start"); the actual selection and any fallback appear after
the start, on the tools card and every call card (options: pre-select with `usable()` on the launch card, or keep — lead/owner). A sandboxed start that fails is diagnosed in the same view
(MCP-SANDBOX-PATHS, 2026-09-29; `mcp-start-diagnosis/internal/diagnose.ts`): the command is resolved on this machine with the server's PATH (not found
→ `start-failed` "command not found", no name), then it and every existing absolute-path argument (≤ 16) are probed through the launcher's
own prefix (`bwrap <view> -- /bin/sh -c '[ -e … ]'`; our `sh`/`test` only, never server code; 5 s bound; a failed probe leaves the SDK
reason). The first path the view hides is named (`sandbox-unreachable`, `path-hidden` with role command/argument and the link target when
it differs); without one, a package runner (npx, pnpx, bunx, uvx, pipx: no network, empty HOME) or container client (docker, podman,
nerdctl: daemon socket outside the view) is named by the command's own name. Never parsed from the server's stderr (untrusted). The
outcome is unchanged: a failure, never a start on the host (prefer-sandbox falls back only when no sandbox is usable, as before). `mcp
add|approve` raise `MCP_SANDBOX_COMMAND_UNREACHABLE` (params name, kind, role, path, target, runner; a `${VAR}` path is shown as the
template, without target; the message is one catalog sentence per kind, `error.MCP_SANDBOX_COMMAND_UNREACHABLE.*`); `mcp list` adds
`detail` and `diagnosis` to a failed health. Measured on this machine: +10–30 ms on a failed start only. No MCP failure is silent (lead
follow-up, `0b24ead`): a server a turn could not decide or start is named in the turn's result note (protocol v17's `note`; MCP notices
first, the engine's note kept whole, the MCP part shortened to 4096) with its display-safe diagnosis; a start failure is recorded per
project in `integrations/mcp-start-failures.json` (0600, atomic, config write lock; key scope + name + definition digest; advisory only —
it suppresses a repeated first-use card and never offers or trusts anything), removed by `/mcp approve|reconnect|remove`, a successful
approval or start; `mcp list` carries `lastStart` and `/mcp` prints it. The adapter returns a structured notice (`McpStartNotice`:
start-failed, not-recorded, not-decided) and never renders owner text; composition's one renderer (`renderMcpStartNotice`, catalog
`mcp.start.*`) writes the turn note in the service's locale (its environment, then `language`) and `lastStart.text` in the calling
surface's locale (`/mcp`, `mcp list|get --lang`). Open: the notice arrives at the turn's end (a start-of-turn notice needs a new stream
event kind, a later protocol version); the view's toolchain comes from the service environment's PATH while the server's PATH comes from the service process
or the entry's `env.PATH` (an entry that sets PATH can search a directory the view did not bind). Pin digest = sha256 over name, title, description,
input/output schema, annotations; only pinned tools whose live definition matches are offered (`mcp__<server>__<tool>`; display and audit
`mcp:<server>/<tool>`); a changed definition is withdrawn until re-approved. A call is a C11 effect of `mcp.tool.call@1` on `mcp-tool` (input:
server, tool, digest, arguments), decided by `decideAgentToolCall` over `agent-tool/invoke` ∧ `operation/execute`; cells `mcp-call`
(raising; relaxable in full-auto only) and `mcp-floor` (pin `alwaysAsk` or pinned `destructiveHint: true`; never relaxed). Nothing is sent
before the decision; after sending, timeout/cancel/crash is `unknown` and never resent; answers are cut at the agent's tool-result limit and
pass `redactText`; the model is told they are untrusted data. The audit contract gained the additive `mcp-call` cell and
`{kind: 'mcp', tool, argsDigest}` summary (event schema version 1). CLI: `deckent mcp add|add-json|list|get|remove|approve` (`list`
reports connected/drifted/failed for approved servers and "pending approval" without starting others; `get` never starts). Not yet:
a separate approval subject kind (the first-use card reuses `agent-tool-call`), `/mcp` texts beyond the catalog lines, company policy source (POLICY-ADMIN), SSE and OAuth (Streamable HTTP servers with static headers exist since K4), MRTR input
requests from servers (no elicitation/sampling/roots handler; an `input_required` server is untested), `subscriptions/listen`/listChanged
(the list is re-read each turn),
signed server bundles. The tool list is read with all its pages (SDK 2.2.0 follows `nextCursor`; at most 16 pages and 512 tools, more is
`too-many-tools`; pins apply over every page). Trust decisions (owner 2026-09-28, `db5121d`): adding a local/user server is its trust
decision (its card on a real terminal, where `--yes` no longer skips the card; off a terminal the CLI refuses with `MCP_APPROVAL_NEEDS_TERMINAL`, owner A48-D5/D6; `--no-approve` skips and the server asks on first use); a project entry is decided on its first use. Cards come in two phases — `launch`
(definition as written, variables set/unset, env names, realm; nothing runs before yes) and `tools` (started in its realm; live tools with
digests; yes pins them); no records `declined` for that definition; an unanswered card records nothing. User trust lives beside the
personal registry (`<global root>/mcp-trust.json`) and holds in every project; project/local trust in the global root's project directory.
A record left in the alpha.47 place (`<data root>/integrations/mcp-trust.json`) is never trust: its server is `pending-approval` with reason
`trust-moved`, re-approved once on its card (owner A48-D6; `deckent mcp approve` shows the card on a terminal even with `--yes`, and off a terminal the CLI refuses with `MCP_APPROVAL_NEEDS_TERMINAL`; `MCP_TRUST_NEEDS_CARD` is the adapter's guard that refuses an unattended migration approval, nothing written). The
card is one field per line (each argument its own line; escapes removed, line breaks shown), a tool description one bounded line. Trust and registry
writes run in the config write lock (`withConfigWriteLock`). Every change (trust, decline, reset, revoke, reconnect) is a sealed `mcp-trust`
audit event written first. The turn asks first-use cards on the C12 approval path as an `agent-tool-call` subject with the reserved tool
`mcp_trust` (no approval schema change). `/mcp` lists servers and trust state and does approve (reset), reconnect (record counter; the
service replaces the process on next use) and remove. The compiled `deckent-mcp` stdio entry serves both eras (`serveStdio`), proven with SDK clients in legacy, auto and
pinned-2026 modes (`mcp-eras-process.test.ts`).
A sandboxed MCP server's long-lived bubblewrap view keeps the whole project read-only (C5, `longLivedWritePosture`: third-party code whose
writes no card approves); the host realm is unchanged.
The pool builds the SDK `Client` with `jsonSchemaValidator: new DeckentJsonSchemaValidator()` (deckent's own validator,
`src/platform/core/validate`; MCP-SCHEMA-VALIDATOR, eleventh batch, owner 2026-09-29 "problematic dependencies are not accepted"): a server's
`outputSchema` is untrusted input and reaches neither the ajv 8.18 + fast-uri 3.1.0 copy bundled inside SDK 2.2.0 nor the SDK's
@cfworker/json-schema provider (MCP-VALIDATOR, seventh batch, had used cf-worker). The validator implements the SDK's synchronous
`jsonSchemaValidator` provider shape for JSON Schema 2020-12 (default, SEP-1613) and draft-07 (draft-06 read as draft-07): the whole reachable
schema compiles eagerly into closures (no code generation, the schema is never written); `$ref` resolves only inside the document; everything
not implemented exactly is a typed compile-time refusal (`JsonSchemaRefusal`: `$dynamicRef`/`$recursiveRef`/`$vocabulary`, embedded `$id`,
remote or relative `$ref`, unknown and cross-dialect keywords, 2019-09 and other dialects, in-place `$ref` cycles, backreference/lookaround
patterns, size limits) — the pool then refuses the call before sending (`invalid-output-schema`; Astra 2180 R2: a `$dynamicRef` schema that
cf-worker ignored and answered fail-open is now refused, `astra-2180-dynamic-ref.test.ts`; recursion through a plain `$ref` validates).
`pattern`/`patternProperties` run on a linear-time Thompson-NFA engine (single-code-point atoms keep V8's u-mode meaning), so a server
controlling both pattern and instance cannot block the service (27-char `^(a+)+$`: 0.4 ms vs 1.46 s on cf-worker). Compilation is bounded
too (SEC-6 F2): a body that emits no state (`(?:)`, `a{0}`) folds to nothing before generation, and every generator visit is charged against a
fixed multiple of the states limit, so a nested empty-body repetition cannot hang the service. Validation is bounded by
a weighted step budget (5 000 000; historical ≈ 50 ms on the calibration machine, not a portable wall-time guarantee) and instance/evaluation depth; an exhausted bound is `valid: false`
(fail closed; CI-FIX-R3 tests retain the 50/500ms timing floors, scale only the test guards using
an independent 5-million-iteration CPU control against its measured 6ms lane reference, log calibration and
fail if the factor exceeds 10; deterministic NFA step-growth checks remain independent of host timing.
No production step/depth/pattern limit changes. The SDK reports -32602, `kind: 'output-schema'`, answered, never re-sent). `format` is an annotation unless a checker is
registered (none in deckent's wiring) — a relaxation against cf-worker, which asserted formats; owner decision 2026-09-29 (Astra 2183 R4): keep the JSON Schema 2020-12 default (annotation only). The development tree still
installs the SDK's bundled ajv/fast-uri copy (not loaded by deckent). Since FASTURI-OUT (tenth batch) the published package does not contain
that copy at all: `scripts/build-dist.mjs` loads the SDK's `_shims` and `validators/ajv` public subpaths with the one `ajvProvider` import
turned into a stub that throws `DeckentRemovedValidatorError` (`MCP_DEFAULT_VALIDATOR_REMOVED`); the build fails when the stub is not applied
or when ajv/ajv-formats/fast-uri/json-schema-traverse or @cfworker/json-schema appear in the metafile, the shipped packages or the embedded
components. Every SDK `Client` and `Server` is built with deckent's validator (contract test
`tests/contracts/surfaces/mcp-json-schema-validator.test.ts`). Every `tools/call` carries the pinned
definition (MCP-PIN-DEF, eighth batch, Jev 12e80d38, 2026-09-29): the pool keeps, per listing, the frozen digest-covered projection of each tool
(name, title, description, input/output schema, annotations — nothing unpinned reaches the SDK) and passes a fresh copy as
`callTool(..., { toolDefinition })` (SDK ≥ 2.2). The SDK then neither consults its response cache nor re-lists, so a HEADER_MISMATCH
(-32020, SEP-2243) is answered as a typed error (`kind: 'header-mismatch'`) and never re-sent (C11; a deliberate deviation from spec
2026-07-28's "SHOULD re-list and retry" — a retry is a new call with a new decision; a changed definition is re-pinned with
`deckent mcp approve`). structuredContent is validated with deckent's validator against the pinned outputSchema (MCP SHOULD): a result
that does not conform, or is missing where an outputSchema is declared, is an answered -32602 error (`kind: 'output-schema'`; the SDK raises
-32600 for "missing", normalized to -32602) — the server answered, so the effect may have happened: the C11 record settles as answered, the
call is never retried and the model is told the result was withheld. A pinned outputSchema the validator cannot compile is refused before
sending (`invalid-output-schema`; the SDK would otherwise throw its pre-send -32602, which would look answered). The classification of the
SDK's post-send checks relies on SDK 2.2.0's message texts (a changed text degrades to `kind: 'server'`, still answered, never resent;
tripwire: the `mcp-client.test.ts` -32602 cases). Not yet: a tool with an uncompilable pinned outputSchema is still offered (refused per
call, not marked `unmappable` at open); with `toolDefinition` the SDK also scans the pinned inputSchema for `x-mcp-header` on every
modern-era call (headers are ignored on stdio; untested path). The MCP server side validates schemas only in
`elicitInput`, which deckent does not use. The MCP server is given the same validator (`createMcpServer`); every `tools/list` inputSchema
deckent publishes compiles with it (contract test).
**Send authority (MCP-REVOKE, Astra 2174–2176, 2026-09-29).** A one-shot approval of a tool call never stands in for the server's trust.
`McpToolTarget` (the one dispatch owner) requires an `admit` authority that `pool.call` asks last — after the approval wait and every local
pre-send check, right before the request is handed to the SDK. `mcpSendAuthority` re-reads both registry files and the scope's trust record
(user trust in the global root, project/local in its project directory there) under that record's config write lock (the lock `reset`/`remove`/`approve`
take) and admits only while the server is still `trusted` as exactly the scope and definition digest the turn offered it under (`binding`,
carried by the registry view's launch settings, not part of the launch key) and the tool's pin is that digest. Otherwise nothing is sent:
`trust-revoked` | `definition-changed` | `pin-revoked` | `trust-unavailable` (fail closed), ledger `refused` (`EFFECT_REJECTED`). The lock is
not held across the RPC (a 120 s call must not make `reset` fail with `CONFIG_WRITE_LOCKED`): a trust change completed before the check is always
seen; a later change can race the actual send (the lock is released before `pool.call` → SDK `callTool` → send options → `stdin.write`); hand edits of
`mcp.json` and the registry half of `remove` are caught only by the re-read. A revoked or changed server's process is retired from the service
pool (at the refused call and at every turn start, `pool.retain`), so its next trusted use starts it after the cards. A sandboxed server sees the
project read-only (C5, above); a failed answer (`isError` or a server JSON-RPC error) of such a server carries `MCP_PROJECT_READ_ONLY_NOTE`,
decided from the typed `projectReadOnly` on `McpServerOpen`/`McpOfferedTool`, never from the answer text; the launch card carries a posture
line (`mcpRealmPosture`). Not yet: a typed diagnosis for a server that crashes at start while writing the project.
`runConfiguredMcpCommand` (the one host boundary of CLI `mcp *` and terminal `/mcp`) maps a `ManagedFileError` through `queryFailure`
(registry code + diagnosis params, caller's locale, exit 1, no crash report); any other error is unchanged (LANG-CRASH).
Open (LANG-CRASH finding): `mcp add`/`mcp remove` write the registry file before the trust audit; when the audit refuses, the registry has
already changed, and after `remove` the trust record stays (the same definition added again can look trusted without a card).

**MCP kayıt denetimi (MCP-KAYIT-DENETİMİ, 2026-10-06).** Kayıt dosyası ancak denetlenmiş güven kararından sonra yazılır; `mcp add`/`remove` audit reddi kayıt dosyasını ve güven kaydını değiştirmez; proje kapsamlı `add` `reset` audit'i üretir; kayıt yazımı karardan sonra başarısız olursa karar audit'li revoke ile geri alınır.


**MCP 2026-07-28 alignment (sources checked 2026-09-28).** Spec revision 2026-07-28 (published 2026-07-28, modelcontextprotocol.io
changelog) makes the core stateless (`server/discover`, per-request `_meta` protocol version and client capabilities, `resultType`,
`ttlMs`/`cacheScope` on lists, `subscriptions/listen`, MRTR, Tasks as an extension). deckent pins `@modelcontextprotocol/server` and
`client` 2.2.0 (npm 2026-09-28T19:09Z; `core` 2.2.0 transitively; MCP-SDK-22). Since 2.1.0 (2026-09-23): stdio server transport closes on
stdin EOF and drops in-flight requests, HTTP gets a 4 MiB body limit and requires `MCP-Protocol-Version` on 2026-07-28 POSTs, DPoP and
OAuth scope challenges are added; 2.2.0: `listTools()` follows `nextCursor` (bounded by `listMaxPages`), no unhandled rejection when
notifying on a closed connection, OAuth issuer binding. Implemented: stdio server both eras; stdio client `auto` negotiation. Not implemented: HTTP server/client in either era,
`input_required`/MRTR, `subscriptions/listen`, Tasks, resources/prompts.

A replacement integration command explicitly names its predecessor and prepares a separate candidate;
it never adopts the old directory or declares its writer dead. Git delivery (TESLIM-GUVENLIK, landed in alpha.36)
requires its own policy action, live session and explicit verified-human-terminal confirmation. A private index
prepares objects only in the candidate; refusal writes no source objects or intent. After consent, ledger v32
freezes the first trusted-clock commit plan and bounded local plumbing copies that exact tree/commit before
atomically creating `refs/deckent/deliveries/` while verifying the pinned source base. Patch/snapshot digests
remain deterministic; clock time intentionally participates in the new commit identity. Source branch, index and working files are not modified. Exact ref/commit
custody reconciles a crash after Git publication before ledger settlement. Receipt replay is historical
evidence, not verification of today's ref. Checked-out branch adoption and live-worktree merge remain
separate operations; `reference-only` delivery does not claim either or accept the Task.

Branch adoption (B06-1, ledger v33) moves one operator-listed branch (`execution.adoption.targets`, empty by default) from
the delivery base to the delivered commit with a Git compare-and-swap. It requires the completed delivery with its reference
intact, the recorded Task acceptance of that exact attempt, an existing branch at the base that no worktree has checked out
(checked explicitly: `update-ref` does not refuse it), its own policy action and a live session. A changed base is refused.
Intent precedes the Git effect and an unsettled record blocks the target. Each target has a fence reference
(`refs/deckent/adoption-fences/<sha256(target)>` → deterministic blob naming target, sequence and command); one `update-ref`
transaction moves the branch and advances the fence from the previous sequence, so a stale duplicate of deckent's own command
cannot move the branch after newer records (Astra 2039). Crash settlement reads exact fence ownership: this record's fence →
settle only; previous fence with the branch at the base → move; anything else, including a foreign writer placing the same
commit, is a conflict. A new effect re-checks the current allow-list. Rollback CASes back to the previous tip only while the
adopted commit is still the tip and no later record exists. The basis is Task acceptance; an adoption reports `verification: not-verified` unless it binds a verification Run (B06-2b below).
Live checkout/runtime activation (B07) is separate. Git writers outside
deckent under the same OS user and a checkout racing the observe→update-ref window are not fenced; a record that can no longer
complete keeps the target blocked until operator recovery (no abandon command yet).

**Repository identity (BENIMSEME-DEPO-KIMLIGI, ledger v58).** The journal numbers adoptions per (repository, target), not per ref
name: the repository identity is the SHA-256 of the canonical Git common directory and its inode (not the device number, which some
hosts renumber across restarts). A `git clone` is a new directory and never copies `refs/deckent/*`, so a re-registered clone starts
its own chain at sequence 1. v58 rebuilds `workspace_adoptions` with a `repository` column and `UNIQUE(repository,target_ref,sequence)`
over unreleased rows; every older row is kept byte for byte with repository `pre-v58`, because a ledger migration cannot observe Git and
"the project repository" does not hold when the claim was made in a separate clone. A `pre-v58` chain is attributed by
the only evidence that exists: the repository whose fence names its latest applied record continues it under its own identity; an
unsettled `pre-v58` row blocks every repository of that target until resolved; no claim ever writes `pre-v58`. A claim, and the queue
before publication, refuse with `ADOPTION_FENCE_MISMATCH` when the repository's fence does not name the journal's latest applied record
there (no fence = no record). `settled = 2` marks an intent released as not applied; it never settles, resumes (`ADOPTION_RELEASED`) or
counts as a chain head. A claimed intent moves only in the repository it was claimed in: a resume, the re-observation after the human
answer and a replayed claim refuse another repository with `ADOPTION_REPOSITORY_CHANGED` (Astra 2616 F2); a `pre-v58` intent recorded no
repository and so never starts a new move (it can still settle where its own fence proves the move). Downgrade = restore the pre-switch backup.

**Delivery-pinned Run (B06-2a, no version change).** `createDeliveryRun` (SDK; composition `createConfiguredDeliveryRun`, not a
runtime-service operation) admits the same Run contract as `createRun` plus `deliveryCommandId`. After `run:create`, trusted
composition resolves the completed delivery of the same scope with its reference still naming the delivered commit (the
predicate `requireDelivered` is shared with adoption), requires `attempt:read-output` on the delivered attempt, and captures
the Git source at that exact commit. The Run row, its automatic-progression intent and its workspace custody
(`baseRevision` = delivered commit, record v1 in the v9 `run_workspace_custody` table) commit in one transaction, so a
progression turn never samples the moving source HEAD first. The per-attempt clone checks out the commit even though
`refs/deckent/deliveries/*` is not cloned (`clone --local` copies the object store; proven loose and packed). The receipt
command and Run snapshot are unchanged; a pinned replay must match the recorded custody exactly (source and commit), else
`RUN_COMMAND_CONFLICT`, and a plain Run can never be claimed as pinned. Like adoption's resume, a replay is answered from the recorded state before the delivery reference check (candidate from the ledger's delivered `plan.commit`), so a deleted or moved reference does not change it; a first admission always runs the full check (owner 2026-09-27 night). Refusals reuse existing codes: unknown/incomplete
delivery or missing reference `ADOPTION_NOT_DELIVERED`, moved reference `PATCH_CONFLICT`, foreign company `SCOPE_UNKNOWN`,
missing grant `POLICY_DENIED`. Adoption binds such a Run as verification evidence (B06-2b); the task kind still comes from the caller (config-derived verification
kind and CLI in B06-2c).

**Adoption verification binding (B06-2b, ledger v42).** The adoption command is v2: optional `verificationRunId` +
`verificationKind` (both or neither; v1 commands are no longer accepted, CLI sends v2 without them). With a binding, after the
delivery and the attempt's Task acceptance checks and before the target check, one engine owner (`workspace-patch/verification`)
requires: `run:inspect` on the Run (`POLICY_DENIED`), the Run in the adoption's scope with exactly one task of the named kind, its
workspace custody on the delivered commit from the adoption's own Git source (fresh `captureSource(commit)`), and its pinned
profile bound to the installation's current `admission.registry` definition for that kind. Direct profiles must match by
canonical profile encoding v1. For a native coding template the installation must set
`admission.registry.kinds[].verificationInput` to the exact approved `workInput` object for that kind. Use a v2 input
without a model for policy assignment, or specify the exact channel, model and auxiliary models.

On a person's terminal, `deckent coding template --approve-verification` shows the scope, registered profile reference,
verification requirement and complete proposed input. Five plain rows come first, read from that exact text by
`verificationSummary`: where it is saved, the task, the acceptance, the files the worker may change and when it passes.
Any field these rows do not use is named with its value, and the whole text follows under Details; the answer binds that
text alone. The administrator can decline at any time. Approval takes
an explicit **y** with the last row in view. PageUp/PageDown scroll an overflowing proposal. The command accepts no
task text, model or overrides. The default check asks for evidence without file changes and uses the registered work
class. With one native template and no verification requirement, the card also proposes optional verification with
the initial process-exit criterion. Saving uses the protected project configuration writer, a fresh person witness,
the reviewed revision and a single audited publication. Existing requirements and allowed branches stay unchanged.
An AI-marked terminal, pipe, hidden input or stale preview cannot approve the change.

The first work template is selected in the setup wizard that follows installation (first open or `/setup`).
After the first Solo connected CLI or Docker template is written, the wizard presents the same full delivery check.
Yes is highlighted. If the check overflows, PageUp/PageDown scroll the text. Yes is disabled until the last
row is visible, including Enter, **y** and the numbered shortcut. **n** at any time keeps the template and shows
`deckent coding template --approve-verification` for later. If the approval period expires, the wizard says why the
card closed and that the input was not saved. An existing registry, a repair and a second provider never trigger
this prompt. The approval is bound to the new registry and scope. A later refusal leaves the first
template in place.

Plain `deckent init --yes --scope <id>` does not choose a template or approve its input. To select the first
coding template and approve its default check without a prompt, run
`deckent init --yes --scope <id> --provider <cli> [--connection <profile-id>] --approve-verification-input`.
The human output of `deckent coding` lists the scope and `--connection` value for each connected subscription.
Supply an existing connected CLI profile for Solo, or omit the connection to use an already configured Docker
worker image. The command uses the wizard's initial work kind and pool settings. It prints the proposal and
requires the person's terminal, including a fresh witness at publication. JSON, a pipe, CI and marked agents
cannot supply this consent. No approval is stored for future templates.

For a completed reference delivery, run `deckent run create --scope <scope> --verify-delivery <delivery-id>`.
The command generates the Run and command IDs unless both are provided. It uses every configured criterion, the
verification kind and its approved input to create one task through the existing delivery admission path. It accepts
no graph or branch override. In the delivery window, refresh with `r` after approval and again after Run acceptance.
A person using `task deliver` can reopen the choice. Its final adoption card repeats the verification choice.
In `/deliver`, the arrows bring the selected branch or verification into view. The branch, verification choice
and any refusal must fit together in the visible rows for **y** to adopt. Paging away disables approval.
On a delivery preview or confirmation card, **y** requires the last row in view.
These reviews and choices accept a positive key only if the terminal has already drawn the current question,
selection, refusal and scroll position at the current size when the key arrives. A later frame cannot validate
an earlier key. If the decision does not fit, the card asks for a larger terminal and keeps Esc and **n** available.

Terminal windows with an input handler protect decisions by default. This includes CLI cards, setup,
approval scopes, numeric shortcuts and final Enter selections. A positive key requires the last body row
or all marked decision rows to have stayed in view for `drawnMs` (150 ms, `decision.json`).
That interval overlaps the existing quiet opening period. A new question, selection, page or size
requires a new drawing. A status tick with the same deadline preserves reading time.
Read-only and navigation handlers can opt out. Text editing and filtering stay responsive, while
submitting the resulting selection requires its own drawn frame. Refusal and cancellation do not
require scrolling. These input rules leave identity, policy, expiry and witness checks in force.

For a delivery-pinned Run matching the generated check exactly, execution snapshot v1 records the optional
`verificationFor` delivery command ID at admission. An authorized result brief can show it after acceptance.
These checks stay out of the pending delivery list. Within the bounded inventory scan, both pickers prefer
accepted checks for this delivery and omit checks linked to other deliveries. Unmarked Runs, including older
records, remain available after the matches. The link never replaces the adoption checks.
A supplied graph on the general `run create --delivery-command-id` path must use the exact input for verification,
with no task-level `workClass` or upstream inputs.
An unapproved input or explicit agent selection can still run as ordinary work but cannot verify a delivery.
The system selects eligible agents from the scope catalog using the approved work class.

Admission checks the complete input, the registered or assigned model and the compiled worker parameters before
issuing a binding. Only the system's connection and package pins may wrap the compiled task. A prepared worker keeps
its registered model and uses the installation's effort policy. Before approval the execution snapshot v1 task stores
`profileBinding` as SHA-256 over four LF-separated fields: `execution-profile-binding:2`, canonical Deckent JSON
`{kind, verificationInput}` (null input for prepared workers), the registered profile and the final pinned profile
(both profile encoding v1). Adoption repeats the policy check with the current kind and stored graph and records the
executed profile's fingerprint. A transformed Run with an older or missing binding must be recreated on the delivery.
Existing adoption receipts still replay. A mismatch returns
`ADOPTION_VERIFICATION_MISMATCH`. Only then is phase considered: `accepted` verifies, `failed` →
`_FAILED`, `pending|active|evaluating` → `_PENDING`, `reconciling` → `_UNSETTLED`, `cancelled` → `_CANCELLED`. Evidence
identity precedes phase: a failed Run on another commit is a mismatch. No refusal writes a record or moves branch or fence.
The adopt intent is v2 (`verification: null | {runId, taskId, attemptId, kind, runRevision, commit, profileFingerprint,
criteria[]}`, checked consistent with the command and `toCommit`); rollback intents stay v1. The result is v2:
`verification: {status: 'not-verified'} | {status: 'verified', …binding}`. `verified` means only "one task of this kind, run on
this exact commit with this profile, ended accepted by its recorded criteria" — not independent review, live activation or product
acceptance. A replay answers from the record; the same command id with another Run or kind is `ADOPTION_CONFLICT`. Criteria are
recorded, not checked (the Run creator chooses them until B06-2c policy). Ledger v42 changes no table: the service-start upgrade
backs up v41 (0600) and, in one transaction, rewrites every exact v1 adopt record whose columns agree into its canonical v2 text
(`verification: null`, command schema 2), so pre-upgrade adoptions replay, settle and roll back; other records stay byte for byte
(still `ADOPTION_CORRUPT` if unreadable). A v41 build refuses a v42 ledger (`ATTEMPT_STORE_VERSION`, proven with the real `de2f30f`
build; rows written by that build migrate and an interrupted one settles afterwards). Not yet: config precondition (`execution.adoption.verification`), CLI flags and verified text, criteria policy, audit subject.

The delivery queue uses the same source for a verification kind on a coding template: its graph carries the approved
`verificationInput` of the registry kind, never the delivered work's input or work class, and its evidence must carry the sealed
profile binding above. Without an approved input the ticket ends with `ADOPTION_VERIFICATION_NOT_CONFIGURED`, whose text names
`deckent coding template --approve-verification`. Queue the work again after the approval.

**Adoption verification precondition (B06-2c, config schema 3, no ledger/protocol change).** Config `execution.adoption.verification`
(`null` default | `{kind, required, criteria[1..16]}`, each criterion `{evaluator:{id,version}, parameters}`) is the installation's bar. The one
owner is `verifyAdoption` (engine `workspace-patch/verification.ts`), after Task acceptance and before the target check: no verification Run
named → `ADOPTION_NOT_VERIFIED` when `required`, otherwise `not-verified` as before; a named Run must be of the configured kind
(`ADOPTION_VERIFICATION_MISMATCH`) and, after the B06-2b identity/profile checks and **before its phase**, meet every required criterion with
one of its task's acceptance criteria of the same evaluator that is not weaker under the Run's pinned evaluator implementation
(`ADOPTION_VERIFICATION_CRITERIA_WEAKER`). "Not weaker" is evaluator code in `capabilities/evaluation-evidence` (`criterionWithin`;
`process-exit@1`: accepted exit codes ⊆ the bar's); an implementation without a rule fails closed — Enterprise evaluators add theirs under
their implementation identity. Without the section B06-2b behavior is unchanged (caller kind, no bar). A settled adoption replays from its
record even if `required` was switched on later (B06-1 replay contract). The applied bar is not written into the adoption record (the
verification block already carries kind, profile and criteria fingerprints; recording the bar would be an intent v3 = ledger change).
CLI: `task integration-adopt … --verification-run <run>` takes the kind from config (`ADOPTION_VERIFICATION_NOT_CONFIGURED`, category
config, when absent; the engine re-checks it); `run create … --delivery-command-id <id>` admits a delivery-pinned Run through the local
composition path (`createConfiguredDeliveryRun`, not a runtime-service operation; protocol unchanged). Not yet: an `adoption-verification` audit subject, CLI `--wait`.

**Read-only dependency binds (B06-2c, owner 2026-09-27 evening (4)).** A Docker task profile may declare `readOnlyMounts`
(`[{source, target}]`, ≤ 8) — profile data, pinned with the Run and part of its profile fingerprint. `source` is relative to the trusted
project root (normalized; no `..`/`.`/empty, `.git` or `.deckent` segment); composition resolves it before any dispatch and refuses
(`EXECUTION_PROFILE_INVALID`) a path that is not a real directory (any link on its path), or that contains or lies inside the product layout
root or any layout resource. `target` is an absolute normalized container path outside `/workspace`, `/tmp`, `/deckent`, `/run`, `/proc`,
`/sys`, `/dev` (a bind can never overlay the delivered tree, which must stay exactly the verified commit). The supervisor re-checks the
source at launch (real directory, outside the workspaces root) and always adds `readonly`; there is no writable form. `--network none`,
`--read-only`, cap-drop, user and `/workspace` are unchanged. Supervisor option `readOnlyMounts` is additive (adapter version 2, like
`inputs`/`connection`); a build without it refuses such a dispatch profile (`SUPERVISOR_PROFILE_INVALID`). Customer installations use a
verification image with its dependencies instead (owner); host-prepared dependencies may drift from the delivered lockfile (stale deps can
fail or, in principle, mask a lockfile change — known limit). A bind may declare `dependencyTree: { lockfile }` (a path inside it): the S6
secret gate then treats it as third-party content (pattern hits become audited exceptions, native binaries above the scan bound are
hash-classified; deny paths and configured values still refuse; see record-redaction-and-safe-approval, S6 dependency class).

### Cancellation settlement — owner 2026-09-22 (implemented)

Cancellation is durable intent plus a deterministic terminal transition owned by the run reducer. `cancelRun`
propagates intent to bound attempts and, in the same transaction, prevents attempts that have no dispatch record
(`preventRunAttempt`, reason prevented-before-launch) and settles attempts that already exited but were not yet
evaluated (`settleCancelledRunAttempt`). A worker killed after cancellation settles to `cancelled` when its
terminal exit is projected (`finishDispatch`), never on the kill command alone. Claimed-but-ungranted dispatches
are prevented by the launch decision; running, unknown or unresolved-effect attempts stay with delivery and the
reconciler. `reconcileAttempt` and cancellation delivery apply the same idempotent store settlement and report it
as `settlement`; accepted/failed tasks are never re-marked; no observation is fabricated and nothing is retried.
Pool occupancy counts only active/evaluating/uncertain tasks, so `cancelled` releases capacity. Still-pending tasks
that were never reserved close as `cancelled` in the same transition (`requestRunCancellation`, `domain/core/run/internal/reduce.ts`).

### Worker toolchain currency — owner 2026-09-22 (report slice implemented)

Workers must run the current version of the interface that invokes them; the first slice is an honest report, not an
update. A versioned catalog (`engine/core/toolchain-currency/internal/catalog.json`) names each provider's distribution
mechanism: Codex and Claude Code are npm packages with documented self-update controls (`check_for_update_on_startup=false`,
`DISABLE_AUTOUPDATER=1`); Cursor is an installer script with auto-update on and no documented version endpoint, so its
currency is `unsupported` until a vendor mechanism exists. Admitted versions are the durable preflight pins of prepared native
profiles in the admission registry. `doctor --toolchains` (CLI), `inspect_toolchain_currency` (MCP) and
`inspectToolchainCurrency` (SDK) read `<toolchains.currency.registryEndpoint>/<package>/latest` once per package with a
timeout and response cap, no credentials, only when `toolchains.currency.mode` is `report`; default `doctor` stays network-free.
Statuses: `fresh | stale | ahead | unparsed | unknown-offline | unsupported | disabled | not-admitted`; failures carry a bounded
reason code. Nothing here activates, rebuilds or updates a worker; policy-driven rebuild (next image version, preflight, new
profile revision, in-flight Runs keep their imageId) and API capability snapshots are the following slices.

### Worker toolchain update policy — owner 2026-09-22 (propose/auto slice implemented)

`toolchains.update` is policy data: `mode off | propose | auto` (default auto), `buildTimeoutMs`, `outputBytes`, `atStartup`.
`toolchains update [--apply]` (CLI), `update_toolchains` (MCP) and `updateToolchains` (SDK) run the currency report and, when an
npm provider is stale, plan exactly one next image version (`r<N+1>-<day>`, newest-first history line, recipe delta) as a typed plan
under `<workspaces>/toolchains/plans/`. WORKER-IMAGE-R5 (owner 2026-10-03; landed, `97590485`): the packaged lineage is reconciled
to r4-20260930 using the retained recipe/Dockerfile hashes in its build receipt. With explicit apply (a manual update in every mode; the service's own refresh under `auto`),
before writing a plan artifact or creating a build context, the installed builder runs its read-only `--held-version` mode
against the exact repository on the selected daemon and reports the highest held r<N> tag. ISCI-IMAJ-SAYAC (2026-10-17):
installations sharing one daemon share its `deckent/worker:r<N>-<day>` tag namespace, so the planned counter is
`max(own lineage, daemon-held) + 1`, while `previousVersion`/`supersedes` stay the installation's own lineage and the history
line records `counter past daemon-held <tag>`; another installation's image is skipped, never adopted, and each installation
pins only the imageId of its own verified receipt. A failed/unavailable/timed-out/malformed check creates no context.
Propose-only stays recipe-based without Docker access. The builder's shared `assertVersionAdvances` guard still refuses a
counter at or below any held tag before its actual build (`WORKER_VERSION_COUNTER_TAKEN`, for a tag another installation took
after the check; the next check plans past it), and an inconsistent recipe/Dockerfile history still fails closed;
preflight is an observation, not a lock or a promise of build success. A builder refusal prints one `Error: WORKER_<CODE>: …`
line without a stack, also when `npm run worker:image` is run directly. Known builder failures are shared `DeckentError`
codes across SDK/MCP/CLI, localized EN/TR; CLI JSON carries a maximum 512-byte redacted `params.detail` excerpt, never raw
process buffers or a full stack. Unrecognized reasons retain typed build/check failure codes; timeout retains precedence.
After a successful preflight, the shipped builder files are copied into an
exclusive private context `<workspaces>/toolchains/builds/<version>/` with the edited Dockerfile/recipe, run through the bounded
process runner (environment allowlist, timeout, output cap), and the builder's receipt (`receipts/<version>.json`) yields a
profile-revision proposal (`proposals/<version>.json`): exact `cliVersion`/`imageId` changes per affected native profile, marked
`not-applied`. Installed config, policy and package bytes are never modified; the proposal is applied through a new installation
profile revision, so in-flight Runs keep their imageId and previous versions remain for rollback. No new layout resource is added
because the layout revision (part of attempt identity) hashes the resource registry; the toolchains custody lives beside integration
candidates under the workspaces resource. `atStartup` emits the read-only currency report after `runtime serve` is ready and never
builds. Codex workers now run with `-c check_for_update_on_startup=false`; Claude workers keep `DISABLE_AUTOUPDATER=1`; Cursor stays an
explicit unsupported exception.

**Otonom worker imajı yenilemesi (WORKER-AUTO-REFRESH, owner 2026-10-06 K2; kod wave/1'de).** Varsayılanlar `toolchains.update.mode` `propose` → `auto`, `atStartup` `false` → `true` oldu (açık yazılmış değerler korunur); `intervalMs` (varsayılan 86 400 000 = 24 sa, `0` = periyodik kapalı) ve `failedContextsKept` (varsayılan 3, en az 1) eklendi. `engine/core/toolchain-currency` saf yenileme politikasını taşır (`refreshTriggerAllowed`, `refreshInProgress`, `refreshStatus`, `unverifiedReason`, `reviseRegistryForProposal`); kabul edilmiş toolchain yalnız bir task kind'ın işaret ettiği profil sürümüdür, eski sürümler rollback için kayıtlı kalır. `composition/core/toolchains` `refreshConfiguredToolchains` (tek uçuşta, proje başına) ve `startToolchainRefresh` (servis zamanlayıcısı, AbortSignal ile iptal) sağlar; durable işaret `workspaces/toolchains/refresh-state.json` (`updating` yalnız build kesinleşince; `expiresAt` = `buildTimeoutMs` + 60 sn), her deneme `refreshes/<ts>-<trigger>.json` audit'i bırakır; profil revizyonu yönetilen `ConfigApplication.set(admission.registry)` ile (principal + policy + ledger audit) yazılır, kind'lar yeni sürüme taşınır, eski sürüm ve kabul edilmiş Run'lar dokunulmaz. Yenileme sürerken `WORKER_MODEL_CLI_TOO_OLD` yerine tipli `WORKER_IMAGE_REFRESHING` uyarısı `createRun` sonucunun `warnings[]` alanında gelir; build yokken ret aynen kalır. Başarısız build eski imajı korur, sonraki periyotta yeniden denenir; bağlam `<sürüm>.failed-<ms>` adıyla kanıt olarak kalır (en son `failedContextsKept` tane). Görünürlük: monitor install diagnostics (`info:image-updating`, `info:image-current[:<v>]` — sürüm kaydı yoksa yalnız kod, `image-refresh-failed:<kod>`), `doctor` `imageRefresh` (JSON + satır), runtime serve olayı `onToolchainRefresh`. Elle `toolchains update` (CLI/MCP/SDK) her modda yalnız `--apply` ile build eder; `mode=auto` yalnız servisin otonom yenilemesini açar. Servis durunca süren builder süreci worker-image adapter'ına geçirilen AbortSignal ile sonlandırılır; bağlam `failed-` kalır, registry yazılmaz. Açık sınırlar: yalnız Docker execution'lı kurulumlarda çalışır; Windows'ta config yazımı için `LOCAL_OS_PRINCIPAL` yok (tipli failed); registry yazımı yalnız proje katmanına yapılır, global katmanda tanımlı registry'yi proje kopyası gölgeler (K6 izleme maddesi; global katman ayrı kart).

**WORKER-AUTO-REFRESH düzeltmeleri (Astra 2371/2375/2388, wave/1).** Sürüm soyu kurulumun en yeni doğrulanmış build'inden sürer (`selectWorkerLineage`); sayaç/tag koruması değişmez. Registry revizyonu yalnız proje katmanı belgesinden, aynı okumanın digest'iyle `expect` (CAS) ile yazılır; global katman `admission.registry`'ye katkı veriyorsa veya proje registry tanımlamıyorsa otomatik yazma yapılmaz (tipli `TOOLCHAIN_REGISTRY_LAYER_HOLD` / `TOOLCHAIN_REGISTRY_NOT_IN_PROJECT`, doctor/monitor'da görünür) — önceki paragraftaki 'proje kopyası gölgeler' sınırı bu hold ile kapanmıştır. Tetik/Docker/iptal kapısı `workspaces` altında herhangi bir dizin yazımından önce gelir; servis durdurma, custody bırakılmadan önce başlattığı yenilemenin bitmesini (`refresh.done`) bekler ve durdurma sinyali Docker daemon ön kontrolü dahil her adıma geçer.

### Worker model currency, slice 1 (WORKER-CURRENCY-1, ledger v43; owner 2026-09-30, sixteenth batch)

Models are pinned by exact API model id; aliases are refused, never resolved. The model catalog lives in the ledger (v43):
`model_catalog_channels(channel_id)` and `model_catalog_models(channel_id, model_id)` are installation-wide facts written from a
provider catalog **document** (schemaVersion 2: channel `{kind native-cli|http-api|local-server, cli, aliases}`, per model exact
`nativeId`, `lifecycle {state active|legacy|deprecated|retired, deprecatedOn, retireNotBefore, retiredOn, source{url, observedOn}}`,
`minCliVersion`, `efforts`, `aliases`); `model_catalog_activations(scope_id, channel_id, model_id)` is per-scope, hierarchical activation
(channel row = empty model id); `model_catalog_receipts(scope_id, command_id)`. One governed command (`register | activate | deactivate`,
SDK `applyModelCatalog`) with receipt; authority = the existing `model-activation` policy resource; `register` writes installation-wide facts and needs
installation-level authority: the scoped `activate` decision **and** the policy.administer delegation bound over `scopes: 'all'` for each
channel target on the same policy snapshot (a deny/restriction in any scope refuses; scopes registered later are covered — catalog
administrators need a `model-activation` grant with `scopes: "all"`); `activate`/`deactivate` are scope-level; receipts record
`level: installation|scope` (Astra 2197 WC-R1; target id = sha256 of `deckent.model-catalog-target.v1`). A pinned native profile's executed
argv is bound to its catalog pin by the native-coding adapter (`assertNativeWorkerBinding`: compiler shape only, one `<model flag> <exact
id>` immediately before `--`); Run admission refuses divergence with `WORKER_MODEL_BINDING_MISMATCH` before any write (WC-R2). `register`
validates the final merged channel (kept + written models): alias ≠ exact id, aliases unique (`MODEL_CATALOG_ALIAS_CONFLICT`, full
rollback; WC-R3). v43 is additive and shape-checked (IF NOT EXISTS
like v39/v41); the service-start upgrade backs up v42; a v42 build refuses v43 (`ATTEMPT_STORE_VERSION`). The chat catalog (config
`provider_catalog` v1) and chat activation are unchanged (golden binding digest test); chat moves onto the ledger copy in a later slice.
Native coding invocation v4 pins `{channelId, modelId, auxiliaryModelIds}`; `nativeSubscription` v2 carries it; argv carries only the
exact id (never a fallback model). `coding prepare` refuses CLI aliases (adapter data `commands.json#modelAliases`) and `-latest` names
(`WORKER_MODEL_ALIAS_REFUSED`). New Run admission (composition resolve hook, read-only ledger view, before any write) refuses native
tasks with typed codes: `WORKER_MODEL_UNPINNED` (v1 profile), `WORKER_MODEL_ALIAS_REFUSED`, `WORKER_CHANNEL_NOT_ACTIVE`,
`WORKER_CHANNEL_MISMATCH`, `WORKER_MODEL_UNKNOWN`, `WORKER_MODEL_RETIRED` (state retired or `retiredOn` day passed),
`WORKER_MODEL_NOT_CURRENT` (legacy/deprecated), `WORKER_MODEL_NOT_ACTIVE`, `WORKER_MODEL_CLI_TOO_OLD` (profile preflight CLI pin, which
the container preflight enforces equal to the image CLI, < catalog `minCliVersion`) — for the model and every declared helper model.
Admitted Runs are untouched (replay/inspect/reserve read the frozen snapshot). Post-run: Claude `session.ended.models` = `result.modelUsage`
keys; after the gateway closes the host seals one `model.verification` event (`verified` | `substituted` + unexpected ids | `unverified`
for Codex/Cursor, v1 profiles or missing usage); a worker-sent verdict is dropped. Slice 1 alone did not gate acceptance; slice 2 does (below). Landing
consequence: existing native profiles (`nativeSubscription` v1, alias models such as `--model sonnet`) are refused with
`WORKER_MODEL_UNPINNED` on their next new Run until re-prepared against the catalog (operational note, WORKER-IMAGE-R4 docs-delta).

### Worker model currency, slice 2 (WORKER-CURRENCY-2; owner 2026-09-30 rule A, seventeenth batch)

Owner rule A: a profile declares its main model and its helper (auxiliary) models; a declared helper is allowed, an undeclared model
makes the attempt not accepted, and model calls stay visible. The consequence lives in the existing acceptance owner, not a new flow.
`TaskEvaluationApplication` reads the host-sealed worker event log of an attempt whose frozen Run profile pins a model
(`nativeSubscription.model`) and records typed model evidence with the evaluation (`TaskEvaluation.model`: provider, requested pin, init =
`session.started.model`, usage = `session.ended.models`, verdict `verified|substituted|unverified`, unexpected ids, evidence
`sealed|absent`, evidence capability; additive optional field, tasks without a pin keep identical bytes). Domain conclusion (`taskModelConclusion`):
`substituted` → Task **failed**; a pinned **session-events capability** attempt (shipped Claude) without a sealed `verified` verdict (no log, log without verdict, sealed
`unverified`) → **held** (`evaluating`, re-evaluable after sealing; Jev 933e43f2, 58ffe1c9); Codex/Cursor → accepted by their
criteria, visibly `unverified`. A present but invalid sealed log refuses evaluation (`TASK_EVIDENCE_INVALID`, nothing written). The
engine transition, re-run by the ledger commit, requires model evidence exactly for pinned tasks and for the Run's own pin. The verdict
compares **worker-reported** usage received by the host with the pin; it is not provider attestation (withholding usage holds a Claude
attempt, it never passes it). A hold waits for an operator (`task evaluate` with a new command id once the log is sealed, or
`run cancel`); automatic progression evaluates once per attempt revision, so it never loops; a lost seal shows as `evidence absent`.

Visibility (one typed row, domain `viewWorkerModels`: requested → init → usage → verdict + evidence `sealed|invalid|live|none|denied`):
`workers list|watch` (sealed verdict, else live `pending`), `run inspect` (`models[]`; each attempt needs `read-output`, else `denied`),
the `task transcript` report view, SDK/MCP through the same composition. Catalog operator surface, one application
(`ModelCatalogApplication.apply|inspect`): CLI `models catalog list|register|activate|deactivate`, MCP `inspect_model_catalog`
(read-only) / `apply_model_catalog` (destructive, idempotent by the (scope, commandId) receipt), SDK `applyModelCatalog` /
`inspectModelCatalog`; listing needs the scoped `model-activation` `inspect` decision per channel (else `denied`); `register --seed
<name>` reads the packaged `assets/model-catalog/<name>.json`, `--file PATH|-` an operator document. Authority unchanged from WC-R1.
CATALOG-V3 adds `catalog` and both packaged seed names to en/tr help; CLI-HELP keeps them as a separate `models catalog --help`
line with both locale snapshots (i18n fixture reconciled in batch 27).
Open: terminal `/models` read-only view and the `/workers` verdict word; chat path
onto the ledger catalog; Codex/Cursor output-side model evidence (none documented); a real Claude run showing `verified` with a helper.

### Work targets, slice 1 (WORK-TARGETS; owner 2026-09-30 K1 = W2, K2 = A, K4 = A; Jev a2053c1c; seventeenth batch)

- **Registry.** `execution.workTargets` `{ schemaVersion: 1, targets: [{ id, kind: 'git', path, baseRef }] }`, optional, one target in
  slice 1 (`max(1)`), additive under config schema 3. Execution stays strict, so a build without this field refuses such a config
  instead of silently targeting the project root. `kind` is the extension seam; business systems (ERP) are not work targets — their
  effects stay on the C11 operation catalog / EffectTarget port. A future non-Git workspace kind is another adapter producing the same
  `WorkTargetObservation`.
- **One resolver.** `resolveGitWorkTarget(projectRoot, execution, layout)` (adapter `git-workspace`) is the only source of the Git source
  root for Run base capture, execution, patch preparation, integration, delivery, adoption, delivery-pinned Runs and
  `openConfiguredWorkspaceBroker`, and runs at service start. Absent config: returns the project root unchanged, no Git call.
- **Typed refusals** (engine `assertWorkTarget`, fixed order; service start before any custody/write and every acquisition):
  `WORK_TARGET_PATH_INVALID`, `WORK_TARGET_UNSAFE` (not owned by the service user, or group/other-writable), `WORK_TARGET_IN_DATA_ROOT`,
  `WORK_TARGET_IS_PROJECT`, `WORK_TARGET_NOT_WORKTREE`, `WORK_TARGET_SHARES_PROJECT_REPOSITORY` (same Git common dir as the running
  project: deckent never targets its running source), `WORK_TARGET_ALTERNATES`, `WORK_TARGET_BASE_MISSING`. Git runs only inside a
  canonical, owned, not group/other-writable directory, with the shared local invocation (no network/hooks/fsmonitor/system+global
  config; now owned by `git-workspace`, re-exported by `git-patch`).
- **Named baseRef.** Run base = `baseRef` tip (not checkout HEAD); delivery `update-ref` verifies `baseRef`; the integration observation
  compares the `baseRef` tip and does not read the target checkout's index or files. DOGFOOD-PARALLEL-DELIVERY (2026-10-10): the same
  approved immutable patch may be prepared again on a descendant tip when every touched before-mode/blob identity is unchanged; candidate
  manifest / delivery plan v2 record the original `baseCommit` and the `effectiveBaseCommit` (v1 evidence stays readable; earlier v1-only
  binaries cannot read v2), and adoption CAS and the delivery commit parent use the effective base. Prepared/verified candidates stay pinned
  (another tip movement needs a fresh candidate, reverified). Unresolved overlap, rewritten history, a stale prepared candidate or a publication race is
  the typed `PATCH_BASE_ADVANCED` (observation and delivery) instead of `PATCH_CONFLICT`, with no new delivery-reference effect; recovery =
  historically a new Run on the current base; the source-candidate queue below adds current-base private preparation. No new legacy transition/effect flow, policy bypass or approval relaxation; ledger unchanged. K4 = A: for a
  self/dogfood target `baseRef` is the adoption target branch and the target checkout HEAD is detached; the fenced adoption advances the
  base and the next Run starts from the adopted commit (proven).
- **Policy.** Vocabulary (schema 1, additive) `work-target {use, adopt}`, resource id = target id. `use` at Run admission and reservation
  next to `pool:use`; `adopt` for adoption and rollback at the engine's first check and the re-check before the effect. No target
  configured: no work-target check. Installed policies need a grant before a configured target can be used.
- **Versions.** Config schema 3, policy vocabulary schema 1 (additive kind), runtime protocol v18, ledger 43, Run snapshot unchanged;
  `WorkspacePatchError` +`PATCH_BASE_ADVANCED`; error registry +9 codes.
- **Open limits.** The Run does not record its target id (a config change between admission and first acquisition retargets a pending
  Run; re-authorized at reservation, custody fingerprint binds it from first acquisition) — next slice with more than one target.
  Adoption is local SDK/CLI only. `merge-tree` "update branch" is a later slice. The foreign-owner refusal is exercised through the
  group/other-writable branch only. Node 26 not measured.
- **U1 (owner 2026-09-30).** Builds and verification run away from the running installation. The governed update requires full verification, independent review and an authorized restart.
  U2 uses versioned side-by-side installation to enforce this rule (owner option C).
- **DEV-U2-0 versioned dev releases (2026-09-30; host tooling only).** The maintainers keep their deployment steps in the private record.
  The tool requires Linux `/proc` process custody and util-linux `flock`; its command entry refuses other platforms with
  `DEV_RELEASE_PLATFORM_UNSUPPORTED` before installation reads or writes (CI-FULL, 2026-10-01). Portable layout checks remain exercised.
  Releases are versioned and validated, and a running process keeps its own version. An invalid selection is refused with `NEXT_ENTRY_CURRENT_INVALID`.
  The previous service must stop under its own authority. Verify the replacement against its expected source commit. If the ledger has already advanced, a failed switch can require operator recovery (`DEV_RELEASE_OPERATOR_REQUIRED`).
  Before an upgrade, keep a verified ledger backup. If the old binary cannot read the new ledger, stop the service, review the potential loss and restore the compatible pre-upgrade backup before starting the old version.
  A restore that can lose data first reports the potential loss, proceeds only with explicit confirmation bound to the reported ledger and backup state, and revalidates that confirmation under the ledger lock, refusing the restore if either has changed since the report.
  After an upgrade, reopen terminal and MCP host sessions. Use the updated terminal for service operations.

### ACCEPT-EVIDENCE (2026-10-03; lane/accept-evidence, base 9740baae; landed in batch 32, alpha.4 line)

Coding `workInput` adds optional `noChangeAllowed`; only explicit `true` allows an empty verified workspace patch.
This is task policy frozen in the existing graph contract; registry-selected process-exit criteria remain pure and unchanged.
The TaskEvaluation owner composes those criteria with `workspaceChange` v1 (`patchDigest`, `changedFiles`), read from the
same bounded, exact-identity retained patch used for delivery, never from a worker report. Empty patch without the exception
means task `failed` with `notAcceptedReason: no-change-produced`; absent evidence parks as evaluation-not-ready; corrupt
or foreign evidence refuses evaluation. The existing patch owner prepares missing evidence with read-output/recover-output
and work-target policy, without custody release; replay returns the receipt without recapture. Patch digest is a third bounded
recovery token alongside output/model seal, enabling one return after patch preparation. Inspect and monitor render EN/TR.
Graph v2 and tasks without workInput keep their existing criteria; analysis-type policy and migration of fixed native profiles
are not inferred. Legacy evaluation receipts replay unchanged. New fields are additive to current strict schemas; older builds
refuse records carrying these fields, so downgrades across new evidence require the existing governed backup/restore path.

### REPORT-REQUIRED (alpha.47 R5, owner D5a, 2026-10-18)

A work task (`workInput`) that exits 0 must also leave a valid structured result report. The evaluation application records the
host-read report status as optional `report` (`reported | missing | invalid | oversized | unsupported`) only for a clean exit of a
work task that did not ask for input; the transition refuses it on any other exit. The domain floor fails `missing` as
`notAcceptedReason: report-missing` and `invalid`/`oversized` as `report-invalid`, whether or not a work class is bound; with a
bound profile the same absence also raises the `missing-evidence` ceiling. The report stays a claim: a valid report removes only
this floor, never the patch, criterion, model or profile gates. Report checks may carry optional `checkId` and
`role: acceptance | exploratory`; an acceptance check whose last outcome is not `passed` fails as `declared-check-not-passed`,
exploratory and untyped checks never fail. Reasons have one owner (`inspectTaskEvaluation`); the report reason precedes
`no-change-produced`. `worker-stalled` is reserved for the R3 silence retry. Report reasons are retry-classifiable; the bounded
retry belongs to the run recovery owner (R3), not to evaluation. `unsupported` (a CLI without a structured result channel; none of the
packaged CLIs since alpha.52, where Cursor uses `final-text-json`) is not gated and stays visible on the evaluation. Legacy receipts without `report` replay unchanged. Generic by design:
for an ERP/CRM operation the report is the worker's structured result, with no Git or test assumption. Since alpha.50 (PRE-1)
the container bridge offers `checkId`/`role` in the CLI report schema (strict schemas: required nullable, null becomes absence before
sealing), and the worker core prompt (`deckent-worker-core@2`) asks workers to type acceptance checks; an installed template that
supplies its own core part must carry the same rule. An exit-code acceptance is labelled where its evaluation is shown (one owner,
`cli-human` `acceptanceEvidenceQualifier`); counts are not qualified. PRE-7 ORTAM-HAZIR (alpha.50): a Docker task profile may declare
`environment.requirements` (generic `{id, kind, target, expect?}`, domain `environmentRequirementsSchema`). Engine `assertTaskEnvironment`
checks them before handoff through the probe-kind registry: Core adapter kinds (native-coding `environment-probes.json`, with
`templateDefaults` for `coding template`) plus dotted kinds registered via `deckent/extensions` `registerEnvironmentProbeKind`, sealed by
composeCore. `DockerSupervisor.probe` runs on the worker floor without workspace, connection, credential or model, under a deterministic installation-scoped identity (labels `deckent.preflight`, `deckent.preflight.root`); it answers met/unmet only after the container is proven removed, `timed-out` when its own deadline stopped it (alpha.53 E1: no answer, nothing recorded on the attempt; `EXECUTION_ENVIRONMENT_TIMED_OUT` holds the running Run through the existing progression park with that failure code, never an installation-defect park, never retried automatically; `deckent run resume` prepares the same reserved attempt and probes again; the pool slot stays until then), otherwise `uncertain` (EXECUTION_ENVIRONMENT_UNCERTAIN, no launch, no duplicate probe), and service start sweeps this installation's labelled probes (`releaseConfiguredPreflightProbes`, proven gone or journaled). An uncertain refusal records the probe name on `launch-refused`; the task stays pending with `unresolvedEffects=true`, so pool occupancy keeps the slot through cancel, park deadline, close and resume (`RUN_DECISION_NOT_READY`) until `DockerSupervisor.removePreflightProbe` proves it removed (every service start; a Run's own progression turn only when one runs, since ordinary discovery skips environment-parked and cancel-requested Runs); `commitEnvironmentProbeSettlement` releases it exactly once (CAS on the current Run revision with the exact hold — identity, probe set, kind — re-checked in the transaction, so several holds of one Run settle in one pass; receipt keyed by attempt and listed revision; a hold that fails to settle is reported held and never stops the others). REVISE 2695: custody starts before the first probe container: one CAS transaction (`writeEnvironmentProbeCustody`) marks the active task `unresolvedEffects=true` and records every covered deterministic probe name on its binding (`probes`, additive v59), so cancellation cannot prevent or settle it. The end of the probe path transitions it once: all met → cleared (a cancel requested meanwhile closes the task cancelled, checkout released, no handoff or claim); an answer → its closure (`observeRunAttemptClosure` accepts the custody); any other failure → uncertain unless its container is proven removed. A controller death leaves the custody until the next service start proves every covered name removed (the task returns to active for the same attempt under the dispatch-preparation breaker, or cancelled); a progression turn never touches it. An unmet requirement
closes the attempt `launch-refused` (EXECUTION_ENVIRONMENT_NOT_READY + requirement); `observeRunAttemptClosure` parks the Run
`environment-not-ready` (failure code = requirement, park deadline); resume (run-decision) checks again on a new generation; no automatic
retry and no manual acceptance from the park. Report evidence `not-run` → task reason `acceptance-check-not-run` (a worker claim;
`failed`/`unknown` outrank it). Worker core `deckent-worker-core@4` (R9 2026-11-05: read and edit tools for files, the shell only when the work needs it). Ledger v59 is an additive version step.

### SILENT-WORKER WATCHDOG (alpha.47 R3, owner D4a/D5a, 2026-10-18)

Policy: `runRuntime.stallRecovery` (`warnAfterMs` 180000, `stopAfterMs` 3600000, `maxRetries` 1, `backoffMs` 30000; defaults in
`stall-policy.json`); a v2/v3 work class may override warn/stop with `inactivity`. Admission freezes
`execution.tasks[].stall {warnAfterMs, stopAfterMs, maxRetries}` only for a profile with a host-observed liveness channel (the
native gateway; `dockerTaskSilenceDeadline`) whose deadline comes later. An explicit class policy that cannot stop before the deadline
is refused (`WORKER_INACTIVITY_POLICY_INVALID`); the installation default simply does not apply to such a task. Older Runs carry no
policy and keep only the deadline bound.
The stop default is 1 hour (owner 2026-10-18, was 10 minutes): a single long tool call (build, test, lock wait) sends no worker
event and no model traffic, so a short stop cut healthy workers. Consequences: a profile whose deadline is under an hour gets no frozen
policy (no watchdog, no `worker-silent` warning; its deadline bounds it), and a silent watched worker can hold its slot up to the stop.
Detection is pure (`inactivityVerdict`): silence counts from the dispatch start, the host receipt of the last worker event batch
(accepted, dropped or refused) and the last host-side model traffic through the gateway; heartbeat freshness is not an input. The
execution composition samples these gateway counters on the existing observation tick and aborts the execute signal with reason
`inactivity`; the existing kill path follows (`docker kill`, then inspect). The dispatch terminal records the additive
`interruptCause: deadline | inactivity | cancel` (absent on older records, read as none). `deadline` means interrupted without an
abort (the profile deadline or a supervisor CLI failure); `cancel` is any other abort reason and has no caller yet. The cause is the
FIRST stop, fixed where the supervisor decides it (the Docker command boundary records whether its deadline or the execute signal
fired first, via `AbortSignal.any`) and carried on the sandbox result (`sandboxInterruptCause`); the dispatch never re-reads the signal
after cleanup or output retention, so a later watchdog abort cannot relabel a deadline stop (Astra 2642 F1). A supervisor that reports
no cause leaves none, which is never retried.
Retry owner: `recoverStalledTask` (domain), reached only through the evaluation commit that the ledger re-runs. Under the frozen bound
the binding moves to `previousBindings` as `observedKind: stalled` with `stallCause`, and the task returns to `pending` with a
`not-before` backoff; the next Attempt is a new generation with a new id and lease. Over the bound the task fails with
`worker-stalled` (or keeps `report-missing`/`report-invalid`) and never parks for a decision. Only `inactivity` stops and
`report-missing`/`report-invalid` clean exits (D5a) share the bound; `deadline`, legacy and other interruptions keep today's
evaluation-not-ready hold, and accepting it stays `RUN_DECISION_NOT_READY`. The evaluation readiness carve-out is keyed on the
host-recorded cause and only allows the retry/fail transition, never a pass; the stopped worker's partial output is never read.
Effect gate: a retry needs settled effects (`unresolvedEffects === false`), the one adapter classifier saying workspace-only
(`classifyDockerTaskEffects`, shared with the delivery re-attempt) and no criterion that reads business operation settlements
(`operation-evidence`). Anything else, for example an ERP/CRM task with external effects, keeps the existing hold and
reconciliation path. Monitor: `worker-silent` (warn) when a fresh-heartbeat worker's last host-received event is older than the
frozen warn bound; details `WORKER_INACTIVITY_STOPPED` (a stop awaiting evaluation) and `TASK_STALL_RETRY_EXHAUSTED` (a Run parked
because the bound was used). The superseded Attempt's clone is not released automatically: EXEC-RELEASE treats an unbound Attempt as
held, as for a quota resume.

Docker terminal observations add `container` v1 to the existing dispatch terminal: immutable container Id, image digest,
nullable daemon start/end timestamps (nanoseconds preserved), and the frozen CPU/memory/pids/tmp resource profile.
The labelled exact-request observation is carried by execute/cancel/reconcile into the same attempt-bound dispatch record.
A conflicting later descriptor is refused; missing historical evidence is not fabricated. Container/workspace release never
removes that dispatch record. Inspect workers/inventory and monitor lastAttempt expose it after release/reopen. The record
contains no argv, mounts, environment, endpoint or secrets; one bounded descriptor per dispatch, no new history table or
sampling loop. Existing ledger storage has no attempt-row age/count prune; existing custody sweep/page/monitor limits stay
unchanged. This adds constant bytes to already retained rows, not a claim of globally bounded ledger growth. It enables
joining externally sampled metrics, but does not itself measure CPU/memory or prove engine attribution.

Author evidence and open checks: external `proof/ACCEPT-EVIDENCE-2026-10-03/review.md`. Independent review, lead landing,
hosted OS coverage and real Docker producer/custody checks remain distinct from deterministic adapter tests. No N1 command
or live service mutation is admitted by this source change.

BATCH32-ACCEPT-R (2026-10-03; dirty candidate on `54849915`): the retained lead cancel failure has a root-level
container-schema chronology rejection. Optional evidence validation must not throw through a known terminal observation.
Docker projection validates only the whitelist; invalid or reversed daemon times fall back to both timestamps unknown
(`null`), retaining valid immutable ids and the frozen resource profile. Invalid ids/profile omit the optional descriptor;
exit/unknown truth remains independently observed. The strict shared schema and whole-descriptor monotonic merge stay
unchanged; no timestamp clamping, invented duration or later descriptor overwrite. Exact failing host time strings are
not present in the retained log; sandbox Docker socket EPERM prevents capture. Regression/check evidence and remaining
lead real-Docker rerun are tracked in `proof/BATCH32-2026-10-03/accept-r.md`; independent acceptance remains open.

### Worker exit evidence (K07–K09, beta.2.3)

For the same exit, the writer retains the supervisor's interruption cause and worker approval expiry proof in either arrival order.
An observer-only exit (`interrupted: null`) lacks interruption and approval details. The journal pins the deadline at observation
plus `runRuntime.exitEvidenceTimeoutMs` (default 120,000 ms). Older records start once at the first authorized check. Neither restart
nor duplicate observations extend it. Run inspection and the monitor show it without output access. Manual evaluation refuses with
`TASK_EVALUATION_NOT_READY` while details are missing. Progression checks inspection, evaluation and artifact directory safety.
Waiting consumes no failure budget. Turns reread unchanged revisions. Service polls also check open turns serially under fresh
maintenance authority, even at full capacity. These checks cannot launch, read output or apply criteria. The original call still drains.
At the first authorized check when due, `park-task` rechecks the same bound observer exit and deadline under lock. Enrichment
racing the write defers to a fresh read. Missing details yield `awaiting-decision` with `evaluation-not-ready` and `exitEvidenceDeadline`.
The binding, effect custody and same-Run resource exclusions remain during the decision. The unfinished-work slot is released.
Before the decision expires, explicit `task evaluate` with complete output and verified approval expiry on this attempt returns
the task to `worker-approval-expired` with its original decision deadline. No acceptance or retry. Expiry, rejection or close
retains `unreconciledExitDeadline` on the failed task. Late writes cannot clear it or reopen the task. CLI, Terminal and the service journal advise reconciling effects with the target. Authorized close remains available on a dependency failure.
After a failed park or missing automatic start record, the journal suggests a new proposal only if authorized Run inspection finds no exit reconciliation pending. An unavailable read directs the operator to inspect the Run. JSON stays unchanged.
Restart and `reconcile_attempt` cannot reconstruct missing details. An older `progression-failed` receipt identifies no individual
missing evidence. After verified approval evidence, use authorized resume to reclassify that park before its deadline.
Conflicting known details fail with `DISPATCH_CONFLICT`. Enrichment does not advance the Attempt a second time.

### Typed work input and coding templates (K3 = A; owner 2026-09-30, Jev 97e59d70; lane Jev 22ea0d2c; nineteenth batch)

- **Graph v5 (alpha.47 S6 R4-a, owner D7a).** Additive: a task may declare business-record `resources` (`{kind, id}`, the queue's
  target ref shape) and the system, never an author, inserts `{ taskId, startFrom: 'accepted-patch', origin: 'scope-conflict' }` order
  edges between tasks whose conflict keys intersect (work-input scope paths with a glob reduced to its static prefix, and exact record
  keys; the path rule is the delivery revalidation's `patchPathsIntersect`). Run create and proposal admission insert them once at
  ingress (a branch Run keeps its compiled diamond); an authored system edge is refused; the card lists them and the sealed admission
  input binds them, while the proposal keeps the authored graph. A conflict edge only orders work: a failed, cancelled or skipped
  predecessor releases the dependent from base, an accepted one without a workspace patch adds nothing, and the re-attempt eligibility
  ignores it. `planSchedulingWave` additionally excludes a ready task that intersects in-flight work of its Run (or an earlier
  candidate) through the same exclusion set; the monitor names it `waiting-scope-conflict`. Authors write v4 (v5 only to declare
  `resources`); the system raises a graph to v5 only when it inserts an edge.
- **Graph v4 (AOF-HANDOFF).** `TASK_GRAPH_SCHEMA_VERSION = 4`; the graph schema accepts 2, 3 and 4 side by side. v4 adds explicit accepted-patch dependency edges (see AOF-HANDOFF above). v3 adds optional
  `tasks[].workInput` `{ schemaVersion: 1, task, scope: { paths[1..64] }, acceptance, model: { channelId, modelId,
  auxiliaryModelIds[<=8] }, effort?, maxTurns? }` (domain `workInputSchema`; texts <=16 KiB; paths repository-relative POSIX/glob,
  no absolute/`..`/`.`/empty/control segment, unique; model ids use the catalog `exactModelIdSchema`; effort enum = catalog
  `REASONING_EFFORTS`). A v2 graph never carries a work input (`TASK_GRAPH_INVALID`). Every surface takes it through the one
  `runAdmissionSchema` (CLI `run create --graph`, SDK `createRun`, MCP `create_run`, runtime-service `createRun`).
- **Template.** A reusable coding template is an ordinary v1 registry profile with adapter `native-coding-template` v1:
  `parameters { schemaVersion: 1, docker: <docker v2 task params, no argv/nativeSubscription>, invocation: <native invocation
  without schemaVersion/model/prompt/composition task text; optional maxTurns and prompt parts core/persona/skills/context> }`.
  The Docker resolver refuses this adapter identity, so a template never runs by itself. Task text never enters the registry.
- **Admission (one owner).** Engine `resolveExecutionRegistry` decides the pairing before any validator: template kind without
  work input → `WORK_INPUT_REQUIRED`; work input on a non-template kind → `WORK_INPUT_TEMPLATE_REQUIRED`. The adapter
  (`compileNativeCodingWorkInput`) builds invocation v4 (exact pin, work input `maxTurns` else the template's, template parts +
  task/scope/acceptance with scope = one path per line) and reuses `compileNativeCodingDockerProfile`; the compiled profile keeps
  the template id/version and must pass the installed validators (WC-R2 `assertNativeWorkerBinding`, Docker) and
  `admitWorkerModels` (existing typed codes; plus the compiled pin must equal the requested one → `WORKER_MODEL_BINDING_MISMATCH`,
  and a requested effort must be declared by the catalog for the main model → `WORKER_EFFORT_UNSUPPORTED`). CLI aliases →
  `WORKER_MODEL_ALIAS_REFUSED`; a turn limit for a CLI without one → `WORK_INPUT_TURN_LIMIT_UNSUPPORTED`. All before any write.
- **Frozen.** The compiled profile is stored in the Run execution snapshot (v1, unchanged); admission replay returns before
  resolve, so replay/inspect/reserve use the frozen profile even after catalog changes. Provenance is derived: template = profile
  id/version; input = the stored Run graph + prompt-delivery segment hashes.
- **Effort.** Validated and recorded in the Run graph only; no CLI adapter passes it (Claude Code documents `--effort
  low|medium|high|xhigh|max`, Codex `-c model_reasoning_effort=…`; a mapping changes argv, the WC-R2 binding and preflight
  flags — separate slice).
- **Also.** Installation preview validates a template through its Docker base (image id); toolchain currency lists template CLI
  pins (`parameters.invocation`) next to prepared profiles.
- **Versions.** Task graph 2 → 3 (side by side); registry v1, Run execution snapshot v1, ledger 43, runtime protocol 18, config 3,
  prompt delivery v1 unchanged. An older build refuses a v3 graph (strict parse, observed as the generic inventory refusal) and
  refuses to execute a template. Error registry +4 codes.
- **Open.** RunProposal v1 (D15b) and `run retry` not in this slice; no `run create --card` convenience (would change CLI help
  templates / i18n parity snapshot); scope paths are classified at patch preparation and enforced per work target (K6); effort has no execution effect; the
  snapshot does not name the template/input digest explicitly (a later snapshot v2 if RunProposal/retry need it); toolchain
  update proposals list templates but applying a revision is still manual; template validity (installation preview) is not
  compilability — e.g. a Codex template without explicit `discovery` defaults to `disabled`, which the compiler refuses, so every
  admission refuses it with the generic `EXECUTION_PROFILE_INVALID` before any write (follow-up: dry-compile in template validation).

### Typed execution pool hold (K5 = A; owner 2026-09-30, Jev f01a710f; lane Jev 2e7be700; twentieth batch)

- **Semantics.** A held pool admits no new task reservation: the ledger refuses with `RUN_POOL_HELD` inside the reservation transaction
  (after replay, revision, cancel, wave and candidate checks; before capacity and before any write). Run admission is not gated; attempts
  reserved before the hold still pass dispatch admission, run, finish and are evaluated; an immediate stop stays `run cancel`. `resume`
  re-enables reservation. The runtime progression maps `RUN_POOL_HELD` to a quiet `waiting` through the one engine mapping
  `reservationRefusalOutcome` (no error, no back-off).
- **Granularity.** The pool is installation-wide (`execution_pools` has no scope column), so the hold is too. Per-scope holds are a later layer.
- **Authority.** Vocabulary `pool {use, hold, resume, inspect, set-capacity, release-quota}` (schema 1, additive). `hold`/`resume` need the scoped decision **and** the
  delegation bound over `scopes: 'all'` on the same policy snapshot (WC-R1 pattern; a deny/restriction in any scope refuses); `inspect` the
  scoped decision. The v11 first-run template grants use/inspect and separate release-quota, never hold/resume/set-capacity.
- **State and owner.** Ledger v44: `execution_pool_holds(pool_id → execution_pools, revision, state, record)` (no row = open) and
  `execution_pool_hold_receipts(scope_id, command_id, record)`. The hold never lives in `execution_pools.policy` (installer replay compares it
  byte for byte). Engine `decidePoolHold` is the pure transition; `SqlitePoolHoldJournal.applyPoolHold` the only writer (replay, pool
  requirement, transition, row, receipt and sealed audit in one `BEGIN IMMEDIATE`). Replay of a (scope, command) returns its receipt;
  a different body is `RUN_COMMAND_CONFLICT`; hold-while-held / resume-while-open are recorded no-ops (`changed: false`).
- **Audit.** Subject `pool-hold` (audit schema 1, additive): action, pool, command, decision `{effect, ruleId}`, `state {previous, next}`
  (null for a refusal). Every decision is sealed, refusals too; the operator's reason stays in the hold record, not the audit event.
- **Status.** `{ state, hold, occupancy {execution, inFlight}, drained }`; `drained` = held and no reserved, running, uncertain or
  evaluating task on the pool. One application (`ExecutionPoolHoldApplication`) behind CLI `pool status|hold|resume`, MCP
  `inspect_pool_hold` / `apply_pool_hold`, SDK `inspectPoolHold` / `applyPoolHold`; a local composition operation (model-catalog precedent),
  not a runtime-service operation: the service reads the hold from the ledger at every reservation.
- **Versions.** Ledger 43 → 44 (additive, shape-checked; v43 build refuses v44; service-start upgrade backs up v43); policy vocabulary 1,
  audit 1 (additive); runtime protocol 18, config 3, Run snapshot 1, graph 3 unchanged; error registry +1 (`RUN_POOL_HELD`).
- **Open.** First v44 switch cannot drain (the v43 build has no hold); `drained` never becomes true while a pinned Claude attempt waits for
  an operator evaluation (use `occupancy.execution === 0` to see "nothing running"); no per-scope hold; no terminal `/pause`, no
  dev-release drain integration not implemented. Pool wait inspection is added by POOL-CAPACITY below (landed). CLI-HELP exposes `pool` in the top-level work group.

### Execution pool capacity and waiting observation (POOL-CAPACITY; owner 2026-10-03; landed in batch 30, `1a5b3c4f`)

- **Operation and authority.** One `ExecutionPoolCapacityApplication` behind CLI `pool set-capacity --execution-slots <n> --in-flight-slots <n>`,
  MCP `apply_pool_capacity` / `inspect_pool_capacity`, SDK `applyPoolCapacity` / `inspectPoolCapacity`. Catalogs expose the same typed
  schema; `pool:set-capacity` is additive policy-vocabulary v1 data. Authenticate scope membership and require both the scoped decision
  and `scopes: all` delegation over the same pool/policy snapshot, exactly as hold/resume; persona grants nothing. No default control grant.
  Refused policy decisions use the existing sealed refusal-audit path. CLI offers en/tr human and JSON, status shows the latest change receipt.
- **Capacity and custody.** Positive safe integer execution/in-flight slots, bounded by the existing pool counter schema
  (`Number.MAX_SAFE_INTEGER`), no new product limit. Reject either dimension below the current installation-wide occupancy with
  `RUN_POOL_CAPACITY_OCCUPIED`; executing, evaluating, reconciling and uncertain effects retain their existing occupancy semantics.
  This avoids accepting an operator target already incompatible with retained work; retry after drainage is explicit. Equal values record
  `changed: false`; identical resolved (scope, command, actor, capacity) replay returns the original receipt, conflicting bodies refuse.
- **Ledger owner and receipt.** Additive forward-only v46 → v47: `execution_pool_capacities` (one effective override per pool) and
  `execution_pool_capacity_receipts` (immutable scope/command record). Preserve original `execution_pools.policy` bytes, so installer exact
  replay and original provisioning truth survive resizing. `SqlitePoolCapacityJournal` is the only writer: `BEGIN IMMEDIATE` covers replay,
  pool lookup, all-scope occupancy check, transition, override, receipt and sealed `pool-capacity` audit (actor, scope, time, policy decision,
  previous → next). No audit means rollback; lost commit acknowledgement is outcome-unknown and same-command replay resolves it.
  The existing service upgrade creates its versioned 0600 backup; clients never migrate. Migration checks exact CREATE shapes and rolls
  back a same-name incompatible table. Reservation, dispatch admission and monitor capacity readers use the effective override.
- **Read-only observation.** Additive optional `RunView v3.pool` carries raw/effective capacity (the `max_workers` ceiling stays explicit),
  occupancy, `POOL_ADMISSION_CAPACITY_DRIFT` for persisted per-Run limits above the raw pool capacity; current config admission limits contribute
  only when their `poolId` matches the observed Run pool (BATCH30-R / REVIEW2294 R3). It also carries every dependency-ready,
  automatically admitted pending task's `waiting-pool-slot` / `pool-held` reason. Run snapshot/state is unchanged. Run, policy, pool, hold and
  occupancy share a deferred read snapshot. Cancelled, parked, terminal, delayed, dependency-waiting and not-admitted work is not called a pool wait.
  Full-pool `sinceMs` is unknown/null; hold uses its recorded change time. These are current conditions, not historical refusal receipts.
  Monitor blocker and task data carry the same pool wait contract, with pool id, occupancy, raw and effective capacities. `doctor` uses the
  policy-checked pool inspection for configured `terminal.scopeId`; missing scope/policy/ledger stays explicitly unavailable. Drift is a degraded
  diagnostic, never an implicit clamp or configuration rewrite. No per-poll wait writes, retry/budget change or new blocking progression step.
- **Versions and limits (historical slice).** Runtime protocol 19 unchanged at this slice (20 since S02-W2): capacity controls remain local composition operations like hold/resume; RunView and
  monitor changes are additive observation fields. Config and Run storage versions unchanged. Author checks and temporary binary proof live in
  external `proof/POOL-CAPACITY-2026-10-03/review.md`; R1 Windows fixture/refusal and R3 identity correction evidence is in `batch30-r.md` in the same folder.
  Independent review of the corrected candidate, lead landing, hosted/live acceptance and ≥8 native-worker throughput remain open.

### Patch scope classification (K6 = A; owner 2026-09-30, Jev ddbcaacd; lane Jev c93ceea4 / 4c772497 / bc205c7c)

- **Classification.** Engine `classifyPatchScope` matches every changed path of the host-produced patch (both sides of a rename, deletions,
  mode-only changes) against `workInput.scope.paths` of the Run-bound task: `{ schemaVersion 1, matcher 1, mode, status: unscoped | in-scope |
  out-of-scope, declared, outOfScope }`. No work input (v2 graph, prepared profile) = `unscoped`, never in scope. Derived from the immutable patch
  artifact and the Run snapshot frozen at admission (port `RunBoundTaskStore.loadBoundTask`, exact binding); nothing persisted.
- **Matching (`matcher: 1`).** The platform deny grammar on the full path (`*`/`?` within a segment, `**` across segments, `**/` zero or more
  directories, brackets/braces literal); a literal is one file, a directory is `dir/**`. `createGlobMatcher` lives in `platform/core/common`
  (moved unchanged from `workspace-read`, which re-exports it): one grammar, one matcher for the deny language, sandbox anchors and K6.
  Any change of match semantics bumps `matcher`.
- **Switch.** `execution.workTargets` schemaVersion 2 `targets[].scope.mode` `warn | enforce` (optional; absent, v1 or no target = warn),
  re-read per operation. v1 is released (source `21110d09`) and stays unchanged: a v1 target with `scope` is refused.
- **Gates.** Patch prepare/preview and integration check always succeed and show the classification. In enforce, integration prepare refuses
  before the intent claim and delivery before the delivery claim: `PATCH_SCOPE_VIOLATION` (count, first 16 paths, omitted) or
  `PATCH_SCOPE_UNDECLARED`. No bypass flag; override = a new Run whose work input declares the paths. Published deliveries still settle.
  Instruction-surface floor (alpha.53 G1, every mode and provider): a changed path in the Run's instruction surface (frozen checkout set, else
  the registry `instructionSurface`) that the scope does not name exactly or by a literal `dir/**` inside it refuses first: `PATCH_INSTRUCTION_SURFACE_WRITE`.
- **Versions.** Patch artifact v1, ledger 43, protocol 18, Run snapshot, task graph 3 unchanged; SDK/CLI results gain an additive `scope`;
  `execution.workTargets` schemaVersion 1 → 2 (v2 = v1 + optional `scope`; an older build refuses v2); error registry +2.
- **Decided (owner 2026-10-01).** O1 (D9 C, Jev abee3e49): exact matching stays (`matcher 1` unchanged, a directory is `dir/**`); an
  additive derived hint suggests `dir/**` when a declared literal is the parent directory of an out-of-scope path (PLAN K6-HINT, not yet
  implemented). O2 (D10 A, Jev f01a3d7d): unscoped work is refused in enforce (`PATCH_SCOPE_UNDECLARED`), as shipped.
- **Open.** Delivery/inspect/report surfaces do not repeat the
  classification; real template-worker path unproven in tests (stored-graph stand-in); gitignored files still enter patches (PATCH-IGNORE card).

### CATALOG-V3 (owner 2026-10-02; Sol 2247 bounded PASS on a8a7c9d7; batch 26, on main at `dfb1b68f`)

Channel identity is client × billing/access path. Row key stays (channelId, exact channel model id); aliases are refused, never resolved. Document v3 adds vendorId/canonicalModelId, channel billing/protocol/provenance, limits, reasoning, capabilities and pricing in record; v2 remains readable. Canonical identity links models across channels without resolving an invocation to another channel. No SQL migration is needed for this slice: there is no canonical lookup operation; readers already load records. v13 model_activations remains the chat/profile authority, v43 model_catalog_activations the scoped worker authority. Recommended activation sets are documentation data, never registration effects. Unknown limits remain null and capabilities unknown.

V3 retains the v2 admission names (`nativeId`, `minCliVersion`, `efforts`, channel `cli`/`aliases`) and strictly requires equality with `channelModelId`, `minClientVersion`, `reasoning.supportedEfforts`, `client`/`aliasesRefused`; divergent records are refused. The envelope record version stays 1 because it accepts either validated shape; document version is 3. Reasoning vocabulary includes `ultra`. Decimal USD-per-million prices are strings; subscription seeds contain no per-token estimates. Monitor includes vendor/billing (null for v2) and marks a model active only if both channel and model activations exist in the same scope. Its boolean summarizes activation, not lifecycle/client eligibility or live provider availability. CLI human list renders vendor/canonical/billing/context/efforts/lifecycle and scoped activation in en/tr.

Validation: 12 targeted files 106/106; additional bounded composition admission 11 passed, 3 runtime-socket tests excluded after two transport-unavailable failures in the initial run. Six real mutations killed and restored; typecheck/eslint/lint-arch/core-memory passed. No full verify/build/live action. External evidence: `proof/MODEL-CATALOG-2026-10-02/review.md`. Broader CATALOG-SEED adapter tariff migration, refresh/lint changes and activation unification remain separate work.

### Attempt kapanışı ve monitor teslim görünümü (RUN-YAŞAM, MONITOR-M2M3; 2026-10-06, `wave/2`)

- Attempt gözlemine tek tipli kapanış türü `launch-refused {code}` (`identitySchema`, Enterprise ön-kontrolleri yeni kod ekleyebilir; yalnız `reserved`'dan) eklenir; handoff-refused aynı yoldan geçer. Kapanış türü çıkış değildir; görev `failed`, bağımlılar aynı projeksiyon işleminde `skipped (dependency-failed)`. Ortak kaydedici `recordAttemptClosure` (engine/core/runs). Başlatılmış (granted) deneme için kapanış türü yoktur: `abandoned` gözlemi ve `abandoned → failed` yolu kaldırıldı (Astra 2382 P1-1/P1-2). Ledger 47 değişmedi; yeni türler JSON snapshot değeridir (eski binary okuyamaz, handoff-refused ile aynı).
- Kalıcı/geçici ayrım engine `classifyLaunchRefusal`: kalıcı kodlar `EXECUTION_NOT_CONFIGURED`, `EXECUTION_HOST_UNSUPPORTED`, `EXECUTION_PROFILE_INVALID`, `DISPATCH_ARTIFACT_REQUIRED`; geçici retler (örn. `POLICY_DENIED`, credential, daemon, workspace) kayıt yazmaz, runtime `failureBackoffMs` geçerli. Hata yine çağırana fırlatılır.
- `deckent task mark-lost` takip kartına ertelendi (owner 2026-10-06, Astra 2384): `unknown` gözlem commit'i ile Run projeksiyonu ayrı işlemlerdi; aradaki kesintide geç `finishDispatch` hold'u açabiliyordu. Takip kartı: atomik mark-lost (attempt `unknown` gözlemi ve Run `reconciling/unresolvedEffects` aynı işlemde, ya da terminal projeksiyonun önceki kalıcı `unknown`'ı kaybetmesinin engellenmesi) + KARAR 12 (slot bırakma: tipli manuel inceleme/yerleşim kararı veya dispatch fence + sonlanma kanıtı). O zamana kadar granted + terminal yok deneme main davranışında: görev `active`, slot tutulur, başarısız sayılmaz (`tests/contracts/composition/unresolved-launch.test.ts`).
- Monitor: worker anlatısı (başlangıç/bitiş/süre/tur/kapanış nedeni/oturum sonucu) yalnız ledger dispatch terminal kaydı ve mühürlü worker olaylarından; kanıt yoksa parça yazılmaz. `MonitorAttempt` opsiyonel `closeReason|turns|sessionOutcome|failedTests`; `MonitorRun.deliveryOutlook` (`none|patch-not-prepared|awaiting-delivery`, integrate/deliver/adopt makbuzu her zaman öncelikli); `MonitorLedgerDispatch.patchRecorded`; blocker detayı `patch-missing`; `ResultBrief` opsiyonel `failedTests`/`deliveryOutlook` (run inspect ile paylaşılır); `display-limits.json` `maxFailedTests`; düşen testler `scripts/verification-reporter.mjs` `verify-failed-test:` satırlarından read-output kapısı + 8 MiB sınırı altında (worker stdout'u untrusted: yalnız gösterim kanıtı, kabulü etkilemez). PATCH_LIMIT sebebi/değeri/alanı kayıtlı değil; "kayıtlı değil" denir, patch-prepare reddi tipli makbuz kartı açık.

## POLITIKA-P0 (2026-10-13; landed in alpha.35)

`assertPolicyAdministrationPreserved` is a pure capability invariant; engine `validateAuthorityWrite`
is its one application checkpoint in the locked `FilePolicySource` writer. It covers v1/v2 change
inputs, profiles, installer upgrades and permission modes, including role/restriction/SoD/assurance
changes at the authority port. Each previously administered scope partition retains a named non-MCP
principal able to request `policy.administer` and inspect/decide new approval records. The existing
pure policy evaluator probes an approval id outside every explicit selector: a deny, restriction or
require-approval on an old id affects that id only; general blockers still win. SoD needs a different authorized requester. Core authority cards support
`peer-session`; injected decision-producer availability allows Enterprise assurance without an owner
role-name bypass. Modes cannot create admin capability. Zero or uncomputable before authority never
exempts a reduction. Headless repair preserves existing positive administration rules and adds no
new blockers; rule rewrites whose monotonicity cannot be proven refuse with `POLICY_LAST_ADMIN`.
Unrelated changes and additive authority repairs remain available; malformed snapshots fail closed.
The writer checks final and intermediate snapshots before invoking `AuthorityWrite.beforePublish`
(the producer's synchronous audit callback), then retains existing conditional writes and archives.

`PolicyAdministrationInspection` shares one read-only scope-inspector/admin contract across CLI
`policy status`, SDK `inspectPolicyAdministration`, MCP `inspect_policy_administration` and doctor.
It returns policy-capable principal refs/count, revision, template revision recognition or deviation,
bootstrap/recovery indicators and explicitly unverified external identity/custody. Template revision
recognition is metadata, not a guarantee of untampered policy content. No approval decision is exposed
through MCP. Rollback uses current-version expected content and a bounded complete revision chain
of committed authority archives; it excludes fresh-install rules and changed-then-restored rules,
keeps modified rules as conflicts, and refuses unavailable history. The archive read has no healing
or write side effects and shares the configured policy byte budget. Local-owner archives are not
signed. Author controls and open acceptance limits live in external POLITIKA-P0 proof; no live claim.


## First-run template v11 (SABLON-V11, owner 2026-10-13)

(This section records the v11 delta. The current template is v20; see the
[operator upgrade reference](operator-reference.md#first-run-setup) for the full upgrade paths.)

Fresh installs and installer `init policy --upgrade` add three named-person rules:
`first-run-quota-release` grants pool `release-quota` for all ids and all scopes;
`first-run-integration` grants attempt `prepare-integration`, `deliver-integration`,
`adopt-integration`, `rollback-integration` for all ids in the installed scope;
`first-run-work-target-adopt` grants target `adopt` for all ids in that scope.
MCP retains observation only. Pool hold/resume/set-capacity remain separate; resume
holders must explicitly obtain release-quota. Each selected/affected pool still
requires its own scoped decision and installation delegation on one revision;
any denial leaves all Run/binding/wait/receipt state unchanged, with sealed refusal audit.

Exact v4–v10 templates upgrade to v11. Edited first-run and explicitly named-person
hand-built policies use add-only plans, preserving same-id customizations as conflicts.
Installer preview lists the three rules before revision-bound apply and archived audit.
Governed upgrades still enforce I2 and their operation approval card; v11 does not
add an integration approval broker. Adoption still requires configured
`execution.adoption.targets` (empty means denied), target policy and existing effect guards.
Rollback targets only content-equal v11 delta rules with proven current-version upgrade
origin and unchanged archive lineage; fresh-install/modified/changed-then-restored rules
stay. v10 execution and older administration/observation rules remain. The locked
last-admin invariant is unchanged. Binary, hosted and live acceptance are separate gates.

## Human delivery confirmation — landed in alpha.36 (2026-10-14)

Owner TESLIM-GUVENLIK admits a shared typed effect confirmation port before new delivery publication, adoption moves and rollback moves (every action that moves a branch asks y/N; rollback's card is `rollback-integration`, branch, current → previous commit, asked before its journal claim and again for a resumed unfinished rollback). CLI composition installs the verified controlling-terminal witness and one y/N card; the answer is typed `yes`, `no`, `expired` or `closed` (`EffectAnswer`), only `no` (a typed n) reaches a service or the ledger as a refusal, and an expired or closed card fails with `DELIVERY_CONFIRMATION_UNANSWERED` and changes no ticket; public SDK/MCP input carries no answer capability. Policy allow and configured adoption targets are necessary but never substitute for that answer. Confirmed effects recheck session, policy and Git custody/CAS. Completed replay and already-published exact-custody settlement remain non-effectful. A pending, unpublished intent needs fresh confirmation. Candidate content digests remain deterministic; trusted-clock commit time is frozen with the first claimed delivery plan. The terminal delivery window (TESLIM-PENCERESI, landed in alpha.36) is wired to this port: `y` in a focused window records one-use consent bound to the shown operation, ids, command, file set and base; composer keys never confirm. Registry-configured autonomous rules remain future work.

For an interrupted personal reference delivery, the original actor can check the journal from a verified terminal.
The Run's recorded source fingerprint binds the configured repository path. A personal publisher takes an exclusive
kernel lock keyed by the delivery ref in the installation's private workspace lock directory before confirmation and
the first journal claim. It holds the lock through revalidation, publication and receipt settlement. An unfinished
delivery takes the same lock before checking for an exact ref and commit to settle the receipt. Process exit releases
the lock. A busy or unverifiable lock leaves the outcome unknown and the hold in place.
Publication copies the candidate commit into that repository before creating the reference. Recovery must hold the
same lock while Git positively reports both missing before offering **d**. Pressing **d** repeats the check before
reopening the preview. An unreadable or changed source, a conflicting ref or a retained commit without its ref
leaves the outcome unknown. The receipt stays reserved.
The preview requires fresh consent and reuses the original command, candidate, commit and create-only ref.
This inference assumes intact repository history and lock files, with every publisher using the same locking
protocol. It does not apply to file writes, adoption or queue tickets.

## Approval assurance producers

**ONAY-URETICI D1, 2026-10-15; landed in alpha.39.** `deckent/extensions.registerApprovalAssuranceProducer`
  admits an add-only v1 manifest (`id`, `version`, `level`, `rank`) and trusted synchronous attester factory before `composeCore` seals.
  `approvals.assuranceProducers` selects exact id/version pairs (default `core.turn-bound@1`; empty disables the ring, never the floor).
  Custom producer ids are namespaced; levels use the existing assurance wire grammar and ranks exceed Core turn-bound; duplicates, Core replacement and later registration are refused.
  Hard-floor paths select the Core ring alongside a stronger custom producer: disabling the Core floor producer keeps its rank unsatisfiable.
  Only selected, available producers enter the existing ApprovalApplication. Missing/inactive levels remain unsatisfiable; policy only
  raises the Core class minimum. A client cannot claim assurance. The peer-session baseline still requires verified session evidence,
  and real interactive-terminal checks remain mandatory. Factories are trusted distribution code, not a sandbox or proof of a human.
  Before each composed decision, the existing sealed append-only audit records the v1 registration inventory and active flags; audit
  failure prevents construction/activation. Secrets/capabilities never enter that event. The additive v1 audit subject needs no DDL;
  legacy sealed approvals and audit records keep their bytes. Public SDK exports and approval wire versions stay unchanged.
  No new user surface. Host PTY/service/distribution replay, independent review and live acceptance are separate; external proof
  `proof/ONAY-URETICI-D1-2026-10-15/` contains the author checks and remaining host commands.

## Policy-governed AI decisions — MCP-AI-AKTOR (owner 2026-10-15; landed in alpha.39)

MCP is always AI, including legacy os-user identity projections. A human-step cell is a named actor plus an explicit action on task-decision (accept/reject/answer) or run-decision (resume/close). Deny/restriction/require-approval still win; evaluate/reserve and wildcard actions do not delegate that step. Holding an already parked Run preserves its reason, timing, failureCode and deadline; a versioned operatorHold subrecord retains the extra operator wait. Authorized resume removes that overlay first, returning to the original reason. Answer/quota release keeps the operator wait after clearing the underlying cause; automatic quota reset cannot bypass it.

Noninteractive accept/reject opens a shared task-subject approval, whose digest binds the full command, actor and expected revision. Its producer facts name the exact decision action. Pending/denied/expired/stale cards change no Task; a decided card admits only that same command, and the Run CAS, receipt and sealed audit remain atomic. A committed replay verifies consumed custody rather than opening another request. An AI decider needs both scoped approval decision permission and the exact task-decision cell. Terminal y/N remains the human decision surface.

Y4 v1 is versioned code: AI may not write authority policy, widen permission mode, read/switch secret values, restore authority through backup, change security configuration or approve edit-floor/edit-authority/mcp-floor/authority-surface cards. Policy allow, standing approval and full access cannot open this floor. Public MCP tool inventory is unchanged; policy delegation is enforced by the shared SDK/runtime ingress. REVIEW2561 R1: the config floor protects real boundary keys and every ancestor whose whole-object write replaces them — `terminal.shell.realm`, `terminal.shell.environment`, `terminal.fetch.egress`, `terminal.fetch.allowedHosts`, the whole `execution` tree (Docker, `secretGate`), approvals, identity, admission, operations and audit — on the direct write and the config-change approval path; ordinary keys such as `terminal.theme` stay policy-governed. Lead decision 2026-10-15: the service shutdown actor admits the local MCP actor (issuer `/mcp`, workload assurance, same peer uid) as itself, so policy decides an MCP shutdown (AI acts only through policy). The smallest `mcp.responseMaxBytes` preset is 131,072 bytes (tools/list must fit; tested); the default stays 1 MiB. Wave security fix (2026-10-15): the floor also refuses every `secret` action (set/delete as well as read/switch), deciding the identity-profile, MCP-capability and template-upgrade cards, any `audit` action except inspect/verify (future re-baseline), and AI "this session" standing answers; `execution.secretGate` writes were already floored by the `execution` config prefix (now tested). A legacy request without facts (unknown risk) is allowed only by a witnessed human terminal; a legacy decision without a decider class reads as `unknown`, never human.

Approval decision v4 seals deciderClass (human-tty / ai-policy / system); AI assurance is ai-policy. Lifecycle writes carry a versioned decision-evidence subrecord, and their sealed audit carries class and rule/approval identity. Existing unversioned/v2/v3 approvals and older lifecycle/audit records remain readable without payload rewriting or re-sealing; historical class is unknown. There is no table/schema migration or old-MAC normalization. TTY witness means interactive terminal, never human proven; stronger Enterprise producers still register their own assurance levels. Older strict clients refuse unknown v4 decision records; they must upgrade to read new decisions.

Author proof lives in external MCP-AI-AKTOR-2026-10-15. Targeted checks, real SQLite fixtures and simulated witnesses are separate from host PTY/socket/process acceptance, independent review, packaged binary and live/N1 acceptance.

## Target delivery queue (TESLIM-KUYRUGU, released in alpha.43)

TESLIM-KUYRUGU phase 2 round 2 connects the retained ledger v57 queue to runtime protocol v29. It does not rewrite historical sealed
integration/delivery/adoption records. Config `targetQueue` supplies bounded policy; `execution.adoption.protectedTargets` extends
main/master, repository default and remote-HEAD protection. A registered target/common-directory producer supplies physical identity:
the adoption journal's repository identity (canonical common directory + inode, no device number; QUEUE-SMALL). A queue generation
written under the earlier device-bound key is refused for the new key; with that target's queue terminal, delete it once at upgrade.
Scope-local positions count only authorized tickets; physical ordinals and other scopes are never read projections.

A ticket pins the exact accepted Attempt and retained patch. Revalidation examines every intervening commit, conservatively including
rename endpoints, mode changes, directory prefixes and changed-then-restored paths. History paths are checked for shape only: a path the
patch may never write (such as a tracked `.deckent/` file) changed by others is touched, and conflicts (`PATCH_BASE_ADVANCED`) only when it
intersects a patch path; the patch's own paths keep the full exclusion rules (`PATCH_UNSAFE`). It never rebases/merges a user's branch. An allowed
drift creates a new integration command (optional `replacesCommandId` must resolve the same retained patch). Private prefix objects
move through bounded object-only transport between private repositories, without publishing source refs. Zero configured revalidation
budget refuses drift. An unresolved preparation/admission is not automatically retried with a new identity. A failed verification
admission parks the ticket at once with its typed code (`QUEUE_VERIFICATION_NOT_ADMITTED` when untyped) and next action `prepare-current`.
A refused re-preparation settles with its outcome and its typed code on the ticket, view and audit (`QUEUE_PREPARATION_REFUSED` when
untyped); the status window shows that code's text next to the outcome.

**Same-file queue delivery.** On a registered Git ref, only the queue may defer an exact path intersection to private preparation.
The original blob must match the retained before image. Intervening versions must remain regular UTF-8 text blobs of the same mode.
A changed path restored to the original, a path prefix conflict, a rename endpoint or a change to an applicable attributes file
in the patch still stops preparation. Accepted starts retain their exact ordered identity checks. Direct and working-tree delivery
retain their existing rules.

The Git adapter checks the original and effective trees and intervening attribute changes, then runs Git's built-in `merge-file --object-id` on
current, original and accepted blobs. Before claiming the integration it tests the merge in a temporary private object directory
and checks the effective scope. A conflict, unsupported attributes (including `text=auto` and `diff`), unavailable merge tools
or an exceeded merge budget return `PATCH_BASE_ADVANCED` without allocating a candidate. Unsafe or corrupt input keeps its own
refusal. The winner repeats the check in the private candidate. Only a clean result qualifies. The ordered signed lines of
the two zero-context blob diffs must match, including duplicates, whitespace and missing final newlines. The adapter disables
external diff and text conversion. Only preparation writes merge inputs and results. Reads recompute the merge from private objects.
The v2 manifest still binds the original patch receipt, both bases and the resulting snapshot. The candidate commit records the
three-way merge, both base IDs and the accepted patch digest. The queue, verification source and publication reconstruct the same
tree. Cards and permit decisions use its effective change, including scope, size and always-ask paths. Without a configured
`execution.adoption.verification` the merge needs a person even if the original criteria pass. The queue still requires accepted
evidence on that exact candidate. No ledger or wire format changes. Older binaries can read the records but cannot recreate
a pending merged candidate. Finish or cancel pending tickets before switching back.

The private-candidate Run uses normal create/reserve/execute/evaluate authority. Its graph retains original evaluator definitions and
pinned evaluator implementations and conjunctively adds the current adoption bar; a verification profile must be installed. A policy
that requires Run-create approval refuses that admission (`RUN_APPROVAL_REQUIRED`); the ticket parks with that reason (QUEUE-SMALL).
The queue does not yet replay an approved verification admission (open); never weaken that policy. Missing/failed/cancelled/unknown verification cannot publish. The exact private commit, original source,
criteria/profile and receipt are checked again before effects. Legacy delivery-pinned Run admission stays readable.

`deckent task integration-queue-enqueue --input FILE` accepts `{schemaVersion:1,commandId,identity,target:{kind:"git-ref",id:"refs/heads/..."}}`
and an optional `deliveryIntent:"service-reattempt"` (below).
Use `integration-queue-list --scope ID` or `integration-queue-inspect --scope ID --command-id TICKET` to read. The human list is a
table (task, target, state or outcome, next step, ticket; tickets in flight first, then the rest, each group in the service's page order:
the protocol v29 view carries no submission time, so newest-first waits for a protocol bump (Astra 2661 R2); the ticket is the shortest
prefix unique on the page, `--verbose` prints full ids; a typed reason such as
a parked ticket's on its own line); `--json` prints the unchanged page. The verified terminal's
`integration-queue-confirm` obtains separate publish and adoption cards (the adoption card asks "Move <branch> to the verified commit?";
each action refuses flags it does not take; output follows `--lang`, then config `language`, then LANG); the second card is derived from the first frozen prefix,
so a later arrival never enters its consent. Capability values are service-issued and never printed as product output. MCP exposes
only `inspect_delivery_queue`/`list_delivery_queue`; submission, rollback, decision and execution RPC on the MCP channel are refused
before opening a scope or writer. The SDK runtime client carries inspect/list only; the CLI/Terminal composition installs submission.
The registered-target `/deliver` flow enqueues (no work target: `QUEUE_WORK_TARGET_REQUIRED` names `execution.workTargets`); after drift the refused preview asks again and only `y` prepares on the current base; `r` reads the preview or the last-known queue state again.
`/runs` detail projects authorized positions, ownership and outcome. Neither view is acceptance authority.

**Bounded delivery re-attempt (alpha.47 S5b; owner D1a + D2b, 2026-10-18).** It amends DESIGN §6 for one case only. The human may enqueue
with `deliveryIntent:"service-reattempt"`: an explicit per-Run delivery intent naming this ticket's Run and target, recorded in the
request (payload digest, audit). It is set only by the human's own enqueue; the MCP channel stays read-only. The verified-terminal
`/deliver` window always sends it on its queue enqueue (owner 2026-10-18, option A; no per-delivery key) and shows one catalog line
(`terminal.delivery.reattempt`) before the `y` that enqueues, and on a refused preview before the `y` that prepares on the current
base (the port's read-only `queue.reattempt()`); with `targetQueue.reattempts` 0 it sends no intent and shows no line, so the
record states the truth. The owner's delivery and adopt cards are unchanged. When such a ticket settles `conflict-needs-reattempt` with `PATCH_BASE_ADVANCED`, the service:
- waits until the live target base actually moved past the original output (the work target's own integration check of that output
  refuses it; a refusal against an earlier, not yet adopted candidate of the same batch only waits);
- admits the same frozen Task (kind, work class, work input, criteria) as a single-task Run `queue-reattempt-<digest>` through normal
  Run admission as the delegating human: policy, pool, ceilings and a Run-create card are unchanged, and only the proposal path has a
  money budget gate (`budgetSemantics`), so a plain Run admission checks none, as before;
- lets its own Run progression execute and evaluate that Run on the current base, and retains the accepted Attempt's patch when
  evaluation did not (a kind without work input), as a human `patch-prepare` would;
- enqueues the accepted Attempt as ticket `queue-reattempt-ticket-<digest>`, whose actor is the human's service principal (issuer
  `<issuer>/service`, provenance only) with `reattempt {sourceCommandId, intentCommandId, count, cause, approvedBy}`.
`TargetQueueApplication.submitReattempt` is the one owner of that transition: the source must be the approver's settled, base-advanced
ticket of the same target under intent, the count exactly one more, and policy/validation run as the approver (never MCP/workload).
Background work for that ticket runs as the approver. Its actor differs, so it forms its own batch with the same two owner cards.
Never re-attempted (typed view reason): no intent; failed verification, stale, protected or parked tickets; a started effect; a Task
whose accepted Attempt did not exit cleanly or has unresolved effects; a profile the installed Docker adapter (`--network none`) does
not prove workspace-only (`DELIVERY_REATTEMPT_EFFECTS`); cross-task `inputs`, or an `accepted-patch` predecessor not adopted on this
target (`DELIVERY_REATTEMPT_NOT_ELIGIBLE`). A chained dependent is re-run alone after its predecessor is adopted (no lineage acceptance;
the lineage rule of S5a stays post-beta). Config `targetQueue.reattempts` (default 1, 0 disables) bounds the lineage. A ticket over it
settles `DELIVERY_REATTEMPT_EXHAUSTED` (human, `new-attempt`); a failed re-attempt Run reads `DELIVERY_REATTEMPT_FAILED`.
`targetQueue.reattemptWindowMs` (default 6 h after the human's enqueue) bounds the service's work list. The view field `reattempt`
reports `waiting-base | awaiting-approval | running | enqueued | refused | failed | exhausted` with count, bound, cause, Run and ticket.
A pending Run-create card shows `approve-run`; that state and a typed admission refusal are the service's in-memory last-known step,
recomputed after a restart. For a non-Git target the same contract applies: "base advanced" is the adapter's own optimistic-concurrency
refusal of the recorded target version.

**Run delivery intent (alpha.47 S6 R4-b, owner D2b).** A proposal may carry `delivery: { target, mode: 'enqueue-accepted' }` (one Run,
one target; additive in proposal v1, so the proposal digest covers it). Only a verified human (`os-user`, non-MCP) proposer grants it
(`DELIVERY_INTENT_NOT_ADMITTED` otherwise, before any record); the binding retains it with `grantedBy` = that proposer, and such a
Run always asks the Run-create card, even for a standing low-risk class. The queue service's existing scan (one pass per lease, same
cadence as the re-attempt) reads Runs whose binding carries an intent and, as the grantor (`withActor`), submits each accepted,
workspace-delivering Attempt once through `TargetQueueApplication.submitDelegated`: actor = the grantor's service principal, `deliveryIntent:
'service-reattempt'` (so a base-advanced conflict goes to the bounded re-attempt above), `delegation { intentRef: {runId, proposalId,
digest}, grantedBy, requeue? }`. Every admission re-proves the intent on the Run (`assertRunDeliveryIntent`: intent, target, grantor,
proposal digest, consumed card). A delegated ticket that stopped before any effect (`parked` with no batch digest, or `expired`) is
re-queued under a new command id with `requeue {sourceCommandId, count, cause, reason?}` up to `targetQueue.requeueMax` (default 2),
plus one for each stop in its lineage as `QUEUE_BASE_MOVED` (the target moved before the yes), at most `targetQueue.revalidations` (default 2) of those;
past it the view reads `QUEUE_REQUEUE_EXHAUSTED` (human, `prepare-current`) and the application refuses a forged hop. Refusals
(`verification-failed`, `stale-refused`, `target-protected`), started effects, cancelled tickets and the human's own tickets are never
re-queued. A ticket behind one that left the queue parks as `QUEUE_AHEAD_REMOVED`; one whose verification still has no result after
`verificationTimeoutMs`, counted from the durable `verifyingSince`, as `QUEUE_VERIFICATION_TIMED_OUT`; one past its request's deadline as `QUEUE_DEADLINE_PASSED`. None of them adds a re-queue; a person's own ticket parked before any effect reads
`human`, `prepare-current`, and the delivery window leaves it for a new question on `r` or a reopen. The view carries `delegation {grantedBy, runId, requeues}`; the terminal status adds "Submitted for <human> by the delivery
intent of Run <run>". Publish/adopt remain the human's two terminal cards, except under a work permit (next paragraph); MCP stays read-only and has
no path to an intent.

**Work permit (owner 373 and 375, slice 1; off by default).** `execution.adoption.workPermit` `{schemaVersion: 1, enabled, validityMs, coveredClasses?, alwaysAskPaths?}` lets the person's
Run-create yes also answer the publish and adopt cards of that Run's small parts, and of its `feature` parts where the installation set `coveredClasses: small-and-feature`
(a closed list; no high-risk class). When it is on, a Run proposal gets
an additive `permit` in its binding (the registered, unprotected target, its covered tasks, their work classes, size bounds, rule version, end time) if at least one part is of a covered class and
names its paths, no model is metered and the proposal carries no explicit delivery intent of its own. The system computes it; a person or AI
proposer states none of it. The rule digest binds the classes, so a later setting can narrow a sealed permit, never widen it:
`requiredClasses` seals the parts' classes and the registered classes of their task kinds, and every check compares them, the parts' classes under the current
registry, the size bounds, the target and the rule data with this installation as it is now, for a delivery and for a re-attempt. The card names the classes, always asks, and also offers "start, ask me at each delivery". The proposal and
admission digests cover it, so the sealed `human-tty` decision is its only grant; there is no second permit record. While a person's terminal is
open, it asks the service (`queueExecuteSchema`, `permit: true`, no consent in it) for one waiting delegated ticket at a time.
A ticket the service holds for this person is named once by every such terminal that shows no card for it, and a window open on the part's preview says so and stays as it is until the person's `r` opens the current card; neither records an answer. A window that shows the part's own ticket reads it again every `inspection.workers.heartbeatMs` while the service works on it, so its question comes by itself, with the usual quiet time: a key pressed before that answers nothing. When the person asks again about a stopped ticket, the window first reads the part as the Run offers it now (the ticket's preparation left its candidate there); an older card keeps its own selection, and `checkFresh` still refuses its yes. The line needs a hold whose reason proves the permit is this person's and that only their answer ends (`permit-watch.ts`); every other hold is silent there and `/deliver` lists the ticket.
`engine/core/work-permit` decides from facts read at that moment: sealed grant, setting, target, withdrawal, end time, policy
(`work-permit`/`use`: a company can only narrow), Run and part state, rule version and a fresh `autonomy@1` evaluation; the shadow record is
never read. The decision is appended to the sealed audit as `work-permit-decision` with actor `system` before the effect, and the
checks run again before publish and before adopt. Any miss is `WORK_PERMIT_HOLD` with a reason and the card asks; a withdrawal between publish and
adopt parks the ticket with its branch unmoved. `deckent permit withdraw --run <id>` (person at a terminal) appends
`work-permit-withdrawn`; a job that does not exist or that the person may not inspect is `RUN_NOT_FOUND` and nothing is written. The AI floor refuses `work-permit` and the setting to every AI principal. Rollback, publication, protected and checked-out
branches never use a permit. A part is covered only if its task kind's own class is covered and every accepted-patch predecessor is (authored or
scope-conflict edges, transitively: its patch carries theirs); at delivery each predecessor must be adopted on this target and not rolled back. Before any
delivery question is drawn, `work-permit-refused` with cause `asked` is appended for that Run and Task. The service owns that record: a surface calls the terminal-only
`ask` variant of `challengeTargetQueue` (`engine/core/effect/internal/delivery-ask.ts`) and receives `asked` (with the hold reason and the part's open ticket), `delivering` or
`delivered`. `AskedDelivery`, the type every delivery card is built from (`askedCard`), is made only from the first answer; the queue's own challenge records before it returns its view.
`offer` (a card that would open by itself) records only when the permit will not deliver the part; `person` always records unless the delivery has started. In the service one part is either
asked about or delivered, never both (`deliveryParts`). A Run without a permit needs no record and no service; without a work target there is no queue to race and the record is written directly. Setting the result aside appends cause `set-aside`. It is read at every check and never undone, so only the person delivers the part from then on. If it
cannot be kept no card opens (`QUEUE_ASK_NOT_RECORDED`). List and inspect write nothing. The permit seals `reattempts`; a later setting can lower the bound, never raise it. The plan card states every covered path whole
(`engine/core/permit-card`, bounds in its `card-limits.json`), or the binding carries `permitOmitted` and the card one reason line. A real patch (additions, changes, deletions, modes, both rename ends; letter case folded) that touches
`assets/delivery-summary/permit-sensitive-paths.json` or the installation's additive `alwaysAskPaths` holds as `sensitive`, even when the plan names the path; the rule digest binds both lists. A held Run (`readRunHold`), changed text above the sealed `maxBytes`
(`work-permit-limits.json`) and a base-advanced re-attempt whose source permit no longer covers the part also stop. The queue view marks a ticket the permit delivered (`delegation.permit`). No ledger migration and no protocol number: an older service refuses the request and the card asks.

**Passing an unanswered ticket.** Under the target lock the driver checks the oldest eligible independent part for the same
person, scope and policy. It prepares and verifies the part alone on the live base. A permit needs a live terminal request and a fresh permit check. A sealed delivery
order can also give priority to its verified part. Up to `targetQueue.batchSize` consecutive independent parts of that order share a turn without spending a permit pass.
Each part still needs its own verification and authority for each effect. A refusal before publication releases priority under the same lock. A service turn
returns an interrupted promotion when the permit no longer checks out or the lease expires. Unmet patch predecessors, rollback and uncertain effects cannot pass. A recorded yes takes precedence. The usual
terminal, permit, authority, generation and branch checks still gate publication and adoption.
The SQLite transaction compares the prefix, records priority, invalidates superseded candidates and audits each revision.
Ordinals, original requests and issued consent deadlines stay fixed. A typed order protects the waiting prefix through the probe
and priority group with a bounded `deferredDeadline`. The next verification caps it at one original ticket lifetime from that check. Queue records migrate from v1 to v2 on first rescheduling, with a preparation generation,
role and persistent permit pass count bounded by the lower of two and `targetQueue.revalidations`. New generations have distinct command and verification
Run IDs. A passed ticket gets a fresh candidate, checks and cards on the resulting base. A changed revision rejects an old yes. Until expiry, a witnessed no still seals the original
card's parts in `declinedParts`. The service parks pre-effect tickets under the answer lock if that write fails.
After a successful seal it releases the lock before taking it again to remove declined tickets.

**Standing start limit (owner 375; off by default).** `approvals.startPermit` `{schemaVersion: 1, enabled}`. A person at a terminal seals one limit per scope as a
`work-permit-granted` audit event (classes with the registry digest, jobs in all / per day in a sealed time zone / open at once, tasks per job, end, optional delivery terms); it
is never edited, only withdrawn (`work-permit-withdrawn` with `permitId`) and drawn again. Grants of a scope have deterministic, gap-free ids, so the newest is found by keyed
reads and two drawings cannot both win. `engine/core/work-permit` (`start-permit.ts`) is its one owner; Run admission sees only the `StandingStarts` port of
`engine/core/run-approval`. The proposal binding records `origin`, graded by the service from the calling
process (socket peer, its terminal and launch markers) when the proposal is first recorded, never from input or from the channel the client names; only `no-person-witness` and
`marked-automation` can use a limit, so an MCP host at an unmarked terminal gets the card. `RunCreationAuthority.prepare` asks the port only when the verdict is `require-approval`
(a deny was already thrown) and again, inside the Run's own write, in `assert`; if it no longer holds, nothing is written and the command gets the ordinary card with that reason.
One clock sample decides total, day, open count and end inside the write and is stored as the Run's `admitted_at`, which later counts read. Any worker profile with package input is outside, whether or not a reusable
allowance answers its package card. Taking back names the shown permit id and digest; another newest limit refuses with `APPROVAL_STALE`, and the jobs to stop are read by that permit id only.
The start is approval decision v5: actor `system`, basis `standing-permit`, `grantedBy`, permit id and digest; it says that the limit allows the job, not that it started. It is inserted and decided in one transaction, so no card is ever open and no
request is announced. `decidedRefusal` refuses v5 for every reader except the Run start; it is no `human-tty` decision, carries no worker-mode ceiling, and replay checks its seal and permit digest, not the
limit's current validity. Counts are the committed Runs whose approval id carries the permit's prefix (primary-key range; no migration). `verifyWorkPermitGrant` accepts v5 only within the sealed delivery terms, takes the grantor from
the limit, and a withdrawn or ended limit holds those deliveries. The policy is asked about the grantor (`approval`/`decide`, `work-permit`/`use`, minimum assurance, four eyes) on every
start: a company can only narrow. The AI floor refuses `work-permit` and the `approvals` setting to every AI principal.

A Git generation ref lives in the target repository's namespace, keyed by the full target ref; its payload binds queue key, instance
and epoch. Only a consented execution (both cards answered) or startup recovery of work whose effect may be in flight writes it, always
with an owner/epoch the ledger recorded first (reservation or recovery). Admission, re-preparation, verification, a conflict and a
declined or expired card write no ref, object, HEAD or checkout in the target. Publishing, adopting and rolling back verify that
generation in the same ref transaction; an older epoch, or another owner at the same epoch, is refused. A legacy entry point in this
upgraded binary verifies that the generation is absent. A suspended command using that guard cannot cross queue activation; a
pre-upgrade binary has no such guard and must be drained before switching. Activation is the first consented queue execution on the
target; afterwards direct legacy writes are refused: use the service queue. A legacy write before it that moves the target makes a
waiting ticket stale at its pre-effect revalidation (typed refusal, no queue effect). A queued rollback names a settled queue ticket via `integration-queue-rollback --scope ID
--source-command-id TICKET --command-id UNDO`, then uses `integration-queue-confirm` for its own exact card. It refuses a busy target
and delegates to the existing latest-adoption rollback owner; no automatic rollback of a partially adopted batch occurs.

Startup raises durable ownership in the ledger. The CAS that enters publishing or adopting also records the consented batch digest,
so a ticket without one never started an effect. Recovery retains verified v2 tickets and the waiting prefix during a probe. It parks other
pre-effect tickets in the same ledger transition that raises ownership, without a target write. No card survives restart. A failed or interrupted recovery therefore leaves it unchanged, or (after an older two-step recovery) reconciling
without a batch digest, which the next start also parks from the ledger. Work whose effect may have started (a batch digest is
present) is physically fenced before its exact adoption/rollback fence lookup. An unattributed publication/move stays reconciling and blocks that target.
BENIMSEME-DEPO-KIMLIGI: a failed publish/adopt keeps its typed code on the ticket (`reason`, also in its `target-queue` audit event) and is
reconciled at once; the first item's fence/journal agreement is checked before the generation is written. Reconciliation runs at start
and periodically from `tick()` (per target, backoff doubling from the batch window up to the lease). `adoptionNotApplied` decides: a ticket
with no journal intent was never claimed and so never moved, whatever the tip (QUEUE-SMALL); with an intent, the fenced observation must
show the branch still at the ticket's base, no fence of this record and the intent unsettled or released, and the observation must come
from the repository the intent was claimed in (Astra 2616 F1): its recorded repository, or for a `pre-v58` intent the ticket's revalidated
target binding (current formula or the pre-QUEUE-SMALL 2 binding with the device number). Another repository's state proves nothing about
the one that may have moved, so without that evidence the ticket stays reconciling (re-registering the claiming repository settles it). Then the
intent (if any) is released (receipt in the artifact store) and the ticket parks with a typed reason and next action
`new-attempt`; release precedes the park and both are idempotent. A settled record, this record's fence or a moved branch under a recorded intent never releases.
TTL never proves a writer dead. A failed
fence leaves an open reconciliation blocker. No historical record is turned into a successful new effect. Native process kill/restart,
actual terminal-to-effect, hosted CI and N1 load acceptance remain separate evidence gates. Before upgrading to ledger v57/v58, use and verify the
existing ledger backup. Rollback of the schema requires stopping the service and restoring the pre-switch backup, not starting older
source against the upgraded ledger.

## Delivery card summary and autonomy shadow (alpha.53; TESLIM-KARTI-OZET, OTONOM-TESLIM shadow)

`DeliverySummary` v1 (`src/engine/core/delivery-summary`) is the one generic envelope every delivery, adoption and rollback card renders:
operation, subject, target (id, protected), title (work-input title, else first instruction line, else untitled), the worker's own outcome
(a claim, never acceptance), acceptance (verdict, criteria count, evidence kind and whether it is independent), tests (worker-reported
claim versus the system's verification Run phase), model verdict, risk class and flags, the typed `yes`/`no` action keys, and a `change`
section filled by the target's adapter (Git workspace: files, +/−, top paths, out-of-scope; an ERP adapter fills its own). Each optional
section is `available | withheld | unavailable`; one engine application builds it from authorized reads, strings are redacted (patterns and
the scope config's known secrets, before bounding) and bounded by code point, the unit the envelope schema counts, cut at a grapheme boundary;
one card whose request, read or projection fails shows "not available" alone, never blanking the other cards. Surfaces only render it. It is a read projection: never on the protocol wire (runtime protocol v29 and ledger v59 unchanged), never an
authority or acceptance input. The queue commit title is the work-input title, else the task id; a candidate bound before alpha.53 is
replayed once with its task-id title when the current title does not match.

Rule `autonomy@1` (asset `assets/delivery-summary/autonomy-1.json`: operations, risk classes, acceptance verdicts, verification phases,
eligible model verdicts, size bucket, out-of-scope bound; data, not code) evaluates generic facts of a summary to `would-deliver` or
`would-hold` plus typed reasons. Owner Q1 2026-10-23: eligible model verdicts are `verified` and `start-name-matched`; provider-chosen,
unverified and substituted hold. The queue service evaluates it as actor `system` (no principal grant) once per ticket revision that
reaches awaiting-confirmation and appends a record (`autonomy-shadow:<scopeId>:<commandId>:<revision>`, per-line sha256, summary digest, idempotent per scope, commandId and
revision; a line written by ad02fc7ea without the scope stays readable as the scope its own field names and never blocks another scope)
to the bounded append-only store `state/autonomy-shadow` (`autonomy-shadow.jsonl`; limits: 4096 entries, 1 MiB file, 4096 bytes per line)
outside the audit chain, so an older binary's audit verification is unaffected. It is advice only: deliver, adopt, rollback, consent
digests and queue state never read it, deleting or altering records changes none of them, and it must never appear on the y/N consent prompt
(the shadow appears only as the `integration-queue-list` Rule column and an `integration-queue-inspect` line; no consent path accepts it). A later comparison joins it to the `target-batch-decision` audit by
commandId; opening the rule (acting on it) is a separate owner decision. Owner 373 opened it only for a Run's work permit (above), which
evaluates the rule afresh and never reads these records.

## Core layers additions (alpha.55)

alpha.55 adds three approval and audit facts; [core layers](modules/core-layers.md) holds the details. A Nervous or Auditor safety hold
is a person's to lift: resuming a Run held by any source other than the public `operator` control is on the AI hard floor
(`src/domain/core/policy/internal/ai-floor.ts:66`) and needs a person at an interactive terminal (`RUN_HOLD_PERSON_REQUIRED`). Refused and
plainly allowed agent tool decisions are summarised in at most one `policy-turn` audit record per turn, written best effort after the
turn. The new system identities (`<person>/memory-distiller`, `<person>/memory-evaluator`, `<person>/recovery` and
`<person>/catalog-aggregator`) get only their exact rights through first-run template v15.

## Working-tree delivery (R9p, owner 2026-11-05; alpha.63 L1)

`execution.deliveryMode` chooses where a person's delivery yes lands. Unset, it is derived: a work target or a non-empty
`execution.adoption.targets` means `reference` (the Git reference path above, unchanged), otherwise
`working-tree`; a work target is always `reference`. In `working-tree` the composition picks `GitWorkingTreeDelivery`, a separate
`IntegrationDeliveryTarget` (`application: 'working-tree'`): the engine stays generic and only reports the target's result
(`working-tree-delivered`) and binds every path's before/after digest into the confirmation view (`changes`), which the terminal consent
also compares. The integration check reads the checkout's touched files (descriptor-relative, `O_NOFOLLOW`, owned plain files) against
the Run's base and never the person's index or HEAD. Publication is Linux only (typed refusal elsewhere), serialized per checkout by the
shared kernel file lock (`withExclusiveFileLock`, owner B1-12 2026-11-09) on `working-tree-locks/<checkout>` in deckent's workspace root
(bounded wait, then PATCH_WORKING_TREE_BUSY; the kernel frees the lock when its holder dies, a live holder is never displaced). Before its
journal reads `writing`, a writer enters durable custody (`working-tree-pending/<checkout>/<journal>`, directory fsynced) and leaves it once
the journal reads `written` or `partial`; so under the lock a `writing` journal is a dead holder's, and every holder, before its own work,
recovers and classifies each custody journal still `writing` from the files: all `before` = nothing written, all `after` = written, a mix =
PATCH_WORKING_TREE_PARTIAL with both lists, and the entry goes only once its journal no longer reads `writing`, so a holder that dies too
leaves the operation for the next one (Astra 3017 R2), and custody that cannot be read (anything but absent) stops the work (Astra 3019).
A journal is read private (no group or other bits) and bounded, and every path in it must be a patch path and every token a UUID before any
of them is walked (A6-5). An unsupported journal version or form (reads v2 and v3, writes v3 for new deliveries and rollbacks)
causes `PATCH_WORKING_TREE_RECORD_UNSUPPORTED`. The message identifies the path and asks the person to keep the journal as evidence.
If the lock path is a directory from an earlier version, delivery and rollback stop with `PATCH_WORKING_TREE_LEGACY_LOCK`
before acquiring the file lock or settling pending writes. The message names the directory. Leave it in place until you
verify that no live writer holds the lock and determine which writes completed, which stopped partway and which never began.
Delivery writes nothing to the person's repository: no
reference, no object, index and HEAD untouched. All touched paths are read first: all `before` = write, all `after` = already written,
anything else = PATCH_CONFLICT with nothing written; a `before`/`after` mix is an interrupted delivery and is refused as
PATCH_WORKING_TREE_PARTIAL naming written and unwritten paths, never completed blindly. The replaced bytes are kept in deckent's
`working-tree-deliveries/<id>/` beside a journal (`writing` → `written`, or `partial`) that keeps each path's full `before`/`after` state
(absent, or content digest and Git mode plus local permission bits in v3) and the token naming what it moves aside.
A path already at its destination when first seen supplies no original permissions. For an actual write both sides are
known before taking the file. A content-only edit preserves the exact bits, while an explicit Git executable-mode
change still sets or clears execute bits. The writer checks the recorded bits when comparing files and crash settling uses the writer's own equality, so a
mode-only change is never taken as written (Astra 3015 F2). Each path is written without ever writing over or unlinking a file the person
saved meanwhile (Astra 3015 F1): the new bytes go to a same-directory temporary file (fsynced); the path's file is then taken aside by an
atomic rename (whatever is there at that instant keeps its inode) and compared; the new file goes in only by a no-clobber link. The person's
file found at the take or saved into the empty name goes back or stays (link back, EEXIST leaves theirs in place) and the result is
PATCH_CONFLICT; a write into the taken file through an editor's open handle is caught by a second comparison and the person's file returns
over deckent's. A taken file that cannot return because a newer file of the person's took its name is kept beside it and named
(PATCH_WORKING_TREE_KEPT). A taken file that still holds `before` leaves the checkout by a rename into the journal directory (the inode
itself, so a write through a handle opened before the take still lands there). On another filesystem (EXDEV, e.g. a WSL `/mnt/c` project;
never a refusal) it is never unlinked (Astra 3017 R1): it stays beside its name as `.deckent-<uuid>.aside`, the journal records its path,
the state it was compared at and the time (`setAside`), and the result returns it so the terminal and CLI tell the person what it is; a
stop names it with PATCH_WORKING_TREE_KEPT, whose text says only which version sits where. deckent never deletes it (no automatic cleanup,
Astra 3019; the note says so): it stays until the person deletes it. A removal is the same take, comparison and
departure. Settling a crashed journal first puts a taken file back into its empty name and removes deckent's temporary name. A file
with a setuid, setgid or sticky bit is refused before anything is written (PATCH_UNSAFE, owner B2-6
2026-11-09). The trace is the deckent delivery record and that journal.

Rollback (alpha.63 L1c): `deckent task integration-rollback --scope --run [--task]` (no `--adoption-command-id`; the delivered task, its
attempt and delivery are found as for the light adoption) puts a written delivery's `before` contents back through the same lock and writer
(`WorkingTreeRollbackApplication`, engine unit `working-tree-rollback`). The same authority (`deliver-integration` plus the
`deliver-working-tree` lever), session and terminal card as the delivery; the card's `changes` show every path going from `after` back to
`before`. Rollback matches the journal to the delivery reference, commit, paths, digests and Git modes. It restores the recorded
original permissions, including for deleted files. Without that evidence (including v2), a content-only rollback keeps
the current bits. A deletion or mode change stops rollback with `PATCH_WORKING_TREE_RECORD_UNSUPPORTED` even if the person
has already restored the original content and Git mode. The refusal leaves the delivery journal intact and creates
neither a rollback journal nor a `delivery-rolled-back` event.
It writes only while every path still holds the delivery's `after`, including recorded bits. A changed path refuses typed
(PATCH_WORKING_TREE_CHANGED) and nothing is written. Its journal is `working-tree-deliveries/<id>.rollback/`; a repeat is a no-op; the
ledger delivery stays delivered and the rollback is sealed as the `delivery-rolled-back` audit event. The terminal's delivered row names the
command. A company `require-approval` on `deliver-working-tree` is refused typed (DELIVERY_WORKING_TREE_APPROVAL_UNSUPPORTED): a second
approver has no path here, and the rule is never ignored.

A working-tree conflict in the delivery window says the person's file changed while the worker ran; `r` puts `/do <the task's recorded
request>` into the composer (owner "güncel hâle göre yeniden yap sunar"): Enter shows a new plan card, nothing starts by itself. `/deliver`
offers a delivered result for adoption from its own Run's pinned mode, never from today's config.

## Working-tree base (R9n, owner 2026-11-05; alpha.63 L1b)

A Run that starts in `working-tree` mode (no recorded custody yet and the config derives `working-tree`; never a queue verification Run)
gets its base from the person's current files, not HEAD: `captureWorkingTreeBase` builds one private bare repository per Run under the
workspace root (`run-bases/<sha256(scope, run)>`). Only the objects reachable from HEAD are streamed in (`pack-objects --revs` into
`index-pack`, at most `execution.git.copyBytes`, else the permanent launch refusal PATCH_WORKING_TREE_COPY_LIMIT (A6-6); the person's unreachable objects never travel). A6-1 (alpha.64, owner 2026-11-07/08): Git never hashes the person's
files, so no clean, smudge or process filter driver runs in the service. Every HEAD file (`ls-tree -l`), index entry (`ls-files --stage`;
gitlinks keep HEAD) and untracked file outside `.gitignore`/`.git/info/exclude` (`ls-files --others --exclude-standard`; the person's
global excludes file is not read) is opened through `readTreeFile` (descriptor-relative, `O_NOFOLLOW`, owner, one link, regular file); a
file of its HEAD entry's mode and size is stream-hashed by deckent (Git's blob id, not charged to the byte budget) and stays HEAD's entry
when equal; any other file is read and written into that repository only (`hash-object --no-filters --stdin`); the detached HEAD there
is the base commit (HEAD itself on a clean tree). A filtered path (K-1 "Son commit'teki hâli"; M2 union: its `filter` attribute set in
HEAD's `.gitattributes`, read by `check-attr --source <head>` inside the private repository, where neither the person's worktree,
`.git/info/attributes` nor `core.attributesFile` apply, or in the person's own attribute view) is never opened: it keeps its HEAD blob
(ciphertext, LFS pointer) and is withheld as `filter:<driver>`; a working-tree patch writing one is refused when delivery observes the
checkout (`PATCH_WORKING_TREE_FILTERED`). A `filter.*` driver the repository's configuration defines but no attribute view names refuses
the base (`PATCH_WORKING_TREE_FILTER`: its paths would come from an attribute file deckent's Git does not read, such as the global one),
and so does a Git below 2.40.0, the first with `check-attr --source` (`PATCH_WORKING_TREE_GIT_VERSION`). A path on the S6 deny list
(`workerTreeDenied`), under a patch exclusion, under a product-state root (layout root, configuration directory), a nested repository, a
symlink, hard link, foreign-owned or special file, or one over the snapshot budget (`artifacts.maxBytes`, `patchPreview.maxEntries`) is
withheld: never read or hashed anywhere; a tracked one keeps its HEAD version and is listed even when unchanged, an untracked one is
absent. Each withheld path (path and
rule) is audited as `worker-tree-excluded` with `by: working-tree-base` before the launch and reaches the worker as one data line
`{"kind":"workspace-files-withheld",…}` after its context (workers that take deckent's prompt context). The person's repository gets no
object, reference or index write. Concurrent first attempts build in fresh directories and rename into place; the loser uses the winner.

The base's adapter version is 2 (`workingTreeSource`); the Run custody, the attempt lease and every patch carry it, so the mode is pinned
for the Run's life: the broker, patch capture (`listBase`/`readBaseBlobs`/`completeHiddenBase`), predecessor patches, the integration
candidate clone, delivery planning and the delivery card read the base from the Run's private repository and choose the delivery target
from the custody or patch, never from today's config. A later config change keeps the Run on its own mode. The working-tree delivery
compares each touched file with the base content (the person's uncommitted bytes), so a yes writes onto an uncommitted line; a file the
person saved again meanwhile is PATCH_CONFLICT, as before.

Company policy can close file delivery: a deny grant or restriction on the attempt action `deliver-working-tree` refuses a working-tree
Run's delivery at every `deliver-integration` check with the typed `DELIVERY_WORKING_TREE_DENIED` (EN/TR text); nothing is written and
there is no fall back to a reference. The action needs no grant (default open: it rides on `deliver-integration`), so no template version
or upgrade step exists for it. Reference mode (work target or adoption targets) is unchanged: base HEAD of the person's
repository, adapter version 1.

Lifecycle and refusals (alpha.63 L1c). A Run's private base is deckent data (uninstall classifies `workspaces/run-bases`,
`working-tree-deliveries` and `working-tree-locks` as archive members). It is removed (verified private, owned, its record naming this Run;
detached by rename, then removed recursively) once nothing of its Run can still be delivered: right after a working-tree delivery of a
terminal Run whose other accepted tasks with work input have no retained patch, and at service start (bounded by
`execution.retention.sweepLimit`) for every recorded base whose Run is terminal and settled on positive evidence: closed (not completed), or
every accepted task delivered, owing nothing, or set aside longer than `execution.retention.setAsideDays` (default 14) ago; an unknown outcome
keeps it. A set-aside result therefore keeps its base through the M-33 return window: brought back, it still delivers. The same start sweep
removes capture/removal remnants `run-bases/.<uuid>` older than `baseStaleAfterGitTimeouts` × `execution.git.timeoutMs`. A later use of a
removed base is the typed WORKSPACE_RUN_BASE_REMOVED with the `/do` next step. A project below its repository's top folder (PATCH_WORKING_TREE_SUBFOLDER), an unignored
changed/untracked file list over `execution.git.outputBytes` (PATCH_WORKING_TREE_LISTING_LIMIT, naming `.gitignore`) and a non-Linux host
(PATCH_WORKING_TREE_UNSUPPORTED) refuse the base before anything is read; all three are permanent launch refusals (the attempt closes, no
retry loop). A subfolder is refused rather than supported: Git lists changed paths from the top folder while the reader, writer and patch
paths are rooted at the project folder, so support needs a path-prefix mapping through every site.

## Delivery refusals and fresh decisions

Since beta.2.1 (PR #166), a group- or other-writable Git custody directory causes `PATCH_UNSAFE`
with reason `git-directory-write`. Init, doctor and the first `/do` use the delivery check for their warning.
Interactive init and delivery can offer a witnessed card to remove group and other write bits on that
directory. The adapter pins the directory and rechecks custody before changing its mode. Displayed paths
are sanitized. The command is shell-quoted when the path can be displayed faithfully and omitted otherwise.
Refusing the card leaves delivery blocked. After the confirmed change and a successful recheck, delivery
can retry the same command once. A prepared integration remains selectable until a delivery receipt settles it.

Each new effect, permission, verification or queue question in `/deliver` starts a fresh quiet-input period,
including a changed question of the same kind. Refreshing an identical ordered verification list preserves
the selection, including the optional empty choice. A changed list resets the selection and re-arms the question.

## Working-tree delivery permissions (K03–K04, beta.2.3)

Working-tree delivery records local permission bits in its private v3 journal. Content edits preserve those bits.
Rollback checks the delivered permissions and restores the original ones, including on deleted files. Without
evidence of the original permissions, it refuses rollback of a deletion or mode change even when the original
content and Git mode already match. A legacy lock directory blocks both delivery and rollback with
`PATCH_WORKING_TREE_LEGACY_LOCK` before pending writes are settled. A refusal records no rollback success event.

## External effect keys (beta.2.3)

Moved from ARCHITECTURE.md (2026-12-18, line budget); the effect section there keeps a pointer to this section, and the restore
section none (the KC-R4 restore guard is below).

HTTP 202 acknowledges a queued request. Even with an ETag, it follows the uncertain-outcome path. Only an
`applied` record for the wire key proves completion. A pending key must remain visible to lookup because 404
declares absence and permits resubmission with the same key. An unsupported rejection reply leaves the effect open.
The unified catalog rejects a missing compensation with `OPERATION_COMPENSATION_UNKNOWN` and an existing
compensation on a different target kind with `OPERATION_COMPENSATION_TARGET_KIND_MISMATCH`. Before target access, a new or open
compensation must reproduce the original binding using the stored original descriptor and the current endpoint
identity. A missing or mismatched binding stops it with `EFFECT_TARGET_CHANGED`. The compensation retains its own
descriptor, approval and binding.

A first setup left pending by an older release completes on a later one: its journal names the ledger version it was planned at, and any
version from beta.2.2 (75) to the current one is resumed. A ledger it had already created goes through the governed upgrade (backup first);
a newer version is refused (`INSTALLATION_PUBLICATION_NEWER`) and nothing changes. A committed installation upgrades as any other: at the
runtime service's start.

**KC-R4 installation-scoped effect keys (beta.2.3, KC-R4-DESIGN rev. 2).** A first claim through the configured resolver
(`EffectTargets.requiresInstallationKey`, set by the adapter registry) stores `effect-key:2` = SHA-256 over the NUL-joined
installation ID, project ID and the v1 fields; the input never enters the key. The pair comes from the scoped context that
supplies the ledger, policy and principal (`firstUse: 'require'`, no identity creation on a configured write) and is
revalidated before the claim and before the external write. An open record is addressed only by its stored key: the frozen
v1 derivation or v2 for the current pair, otherwise `EFFECT_TARGET_CHANGED`; only an explicit `absent` lookup permits the
ordinary resend. The operation approval broker binds configured requests with D2 = `operation-approval:2` over the
subject, requester, pair and exact wire key, so an allow decided under another pair (or an unused pre-upgrade D1 allow)
admits nothing; a consumed v1 pin keeps D1. A plain project's catalog eligibility is a private guard
(`catalog-project.v1.json`, `{projectId: P | null}`) under the installation identity directory, pinned by a verified fresh
installation or enrolled once on the first policy-permitted write of an unflagged pre-upgrade pair. A project identity
published elsewhere carries `catalog-unproven.v1.json`, never eligible; a missing project under a positive guard is never re-created.
A committed `deckent init` replay (either init path, with or without a ledger of its own) only reads the installation identity
(KC-R7/R8): a missing one stops with `INSTALLATION_IDENTITY_UNAVAILABLE` and the recovery text, and nothing re-creates it.
When that replay bound no project (its ledger predates the installation), the project identity is only read as well (KC-R9): a
lost one stops with `PROJECT_IDENTITY_UNAVAILABLE` (unproven) and is never re-created. Such an installation publishes both
identities before its commit (KC-R10; the project one incidental and flagged unproven, no guard), so an interrupted run resumes
with the same command and keeps the identity it already published. When the installation identity is absent at open, the pending
record (policy-template recovery v3) reserves its identifier and source path, and the transaction publishes the identity with exactly
that identifier. The reservation also binds a digest of the global directory's device and inode, without adding its path.
A rename on the same filesystem preserves the binding. An identity that already exists at open records the same digest, without a
reservation; the inode alone is digested beside it, so a renumbered device is told apart from another directory. The digest governs
every automatic write to the global folder (owner 355). When it does not match, or was never recorded (an intermediate v3 record, or an
older pending record: it is recognized from its first read, and the run that resumes it marks it `globalFolder: unproven`), the installation still completes: a pending
store default ends `not-set`, a pending registration ends `unproven`, the record lists those skips in `globalFolderSkipped`, `init --yes`
does not save the language, and a setup observation does not read project instructions, because that seals a trust record in the folder.
What the folder holds proves nothing. Every surface (plain lines, `--json`, the window, the setup's instruction stage) says why and names
the next command. A renumbered device alone holds nothing once that setup left nothing undone, so a finished installation is not held
again after a restart.

A person leaves the hold with the same explicit command, `terminal attach --register --scope <id> --apply`: its preview carries the folder,
the installations registered there, the reason and what will be written, and `expect` is the digest of those facts. Only a person's own
terminal passes the witness (a pipe, an AI or CI marker and any other channel are refused; `init --yes` never approves). The approval is
written into the committed journal as `globalFolderApproval` (digests, reason, time, person), which replaces the recorded digest; then the
key store, the registration and the language are completed as an uninterrupted setup would. It registers only an identity that this setup
itself published and only when the folder holds no other record: an installation of unverified origin, or one beside another
installation's registration, is approved without being registered, and the card and its title say so. A removed registration that
registration itself would refuse (other installation or project identity, a changed source location, a newer record format) is judged by
the registration application's own preview and write admission: it is kept unchanged, the card promises no registration, the other steps
complete (`registration: preserved`), and the same command afterwards reports that without writing. The approval is recorded as not done
until its steps finish; a lost run keeps the hold and the same command completes it. A different directory (another inode) cannot be approved
(`INSTALLATION_GLOBAL_FOLDER_DIFFERENT`), and an unsafe owner, mode or symbolic link is refused by the file checks. In the guided window a
person sees the folder on every view and applying a choice there is the person's decision, not an automatic write; the folder is read again
for each card and before each Apply line, and a card that no longer names the folder in use is shown again instead of applied. A record with
no folder digest or inode cannot tell the first setup's folder from another one, and the card says that this cannot be proven (owner 357).
The registration step
also checks the target again under the registration lock before writing. Only an absent record can be created automatically.
Only explicit registration can reactivate a source a person removed. The record also holds the fresh installation's final steps, the secret-store
default and the shared-source registration, as `pending` step states that the commit carries (owner C, 2026-12-19). The run that
commits, or a replay after a loss after the commit, completes each pending step once. Guided `deckent init` checks for committed
pending steps before offering AI execution permission, even when the Permissions stage is already done. Both it and
`deckent init policy --apply` verify the committed publication and its project binding. While a final step is pending, a sealed chain
of governed policy changes proves publication continuity without writing the template again. A step reads the effect first (a chosen store or an
existing registration is `kept`, so nothing runs twice), then records the outcome under a short journal lock that is never held while
a step waits for its witness. The registration runs only when the identity read then has the reserved identifier at the reserved path;
an identity already present at open has no reservation and no registration step. A different identity published during
installation or substituted after commit ends a pending registration as `unproven` without registering it. The registration's
own preview is bound to the same reservation (REVISE-2). Its source must carry the reserved identifier in the reserved
layout, and the digest it registers under the registration lock comes from that preview, so
an identity that changes after the check is `unproven` as well. `witness-required` records an attempt and ends the automatic step.
Setup and `deckent init policy --apply` report an unproven origin or return the status and the scoped registration command when a witness is needed. Guided and unattended setup
summaries read the committed step for this scope and the current shared source. An active registration clears the reminder
only when its project root, scope and installation ID match the current installation, even if a person registered a replacement
identity. A mismatch or an unverifiable identity gets an explanation without a command. With no active registration and
a verified reserved identity, a missing witness or an unproven registration gives the person the shell-quoted, scoped
`deckent terminal attach --register --scope <id> --apply` command. Neither observation retries registration.
A setup that finishes a pending first publication also reports the interruption. Only `deckent init policy --apply`
and setup, which run these steps, open such a record. Any other record (recovery v1, or v2
from an older version) has no step states, completes nothing on
replay and registers nothing automatically (RESUME-REGISTER, ONCE D2). The guarantee is at most one effect per step, not exactly one
call.

**KC-R4 project guard at restore.** Under ledger custody, before staging, restore compares the authenticated set's project
identity and guard with the target's retained project and guard (same root and confirmed targets too): another project, a
quarantined target or a positive archived guard without its project refuse; a set without the project stages a null guard (data
recovery only), an unflagged complete legacy set stages its project's guard.

## Sensitive deliveries after a terminal order (owner 381, 2026-12-30)

The order under 380 still covers ordinary changes directly. Its captured attempts that require a sensitive-path or instruction
decision form one `deliver` manifest in `TargetBatchConfirmation`. It includes the person’s order, policy revision, target binding,
attempt identities, retained output digests, reasons and the exact displayed list. The service reads the paths from the retained
patch and the reasons from the permit registry and installation rules. It records the question for parts with a permit.
Only the originating witnessed terminal can take the question once through `challengeTargetQueue`. The capability stays outside
the chat. The ordinary decision window guards focus, quiet input, paste, repeats and display through the last page.
The details key and a local request for details in the same conversation display the same snapshot and never send an answer.

`answerTargetQueue` consumes the challenge once and seals a v6 `target-batch-decision`. A no uses the same declined parts
with an attempt-derived identifier for jobs that may have no ticket yet. A yes re-reads the captured jobs and compares each
patch, risk and target. A changed item needs a fresh card. Later jobs cannot join. The existing per-ticket order references the
sealed yes and binds the reason and paths. The normal queue verifies each candidate and checks that order again immediately
before publication and adoption. No additional human answer is needed. A failed check still stops delivery.
Unanswered cards disappear on service restart. Sealed orders follow the same recovery rules as 380.
The terminal distinguishes queued work from completed work and groups the observed outcomes of the sensitive batch.
