# Architecture

Current architecture contracts of deckent Next: what each part guarantees and which component owns each state transition. Read the product
direction (Northstar) first, then the document map, then contracts by area (including [BeUser B1 source integration, start-state arrangement and open C6/C7 proof](.deckent/docs/architecture/modules/beuser.md)). Finished work is in COMPLETED-PLAN.md; reasons are in the decision log.

## Northstar — owner 2026-09-17

Ortak ürün/geliştirme ölçütü: [.deckent/docs/core-memory/project_product_north_star.md](.deckent/docs/core-memory/project_product_north_star.md).
Owner 2026-09-21: dar dilimler ürün hedefini küçültmez; mevcut kararlar yeni kanıt olmadan yeniden açılmaz.

deckent, müşterinin kendi altyapısına kurulan bir Agent Control & Execution Plane'dir (owner 2026-10-07; önceki adı "Agent OS"): insan ve AI ajanlarının her eylemini yetkilendirir, yalıtır, çalıştırır ve kanıtlar; niyeti güvenli, paralel ve doğrulanmış işe dönüştürür. Alt etiketler: policy-driven agent runtime, governed execution, self-hosted agent control plane.
- **Ürün:** basit sohbetten solo/team/on-prem/air-gapped kullanıma; güvenli ve ücretsiz Core (Masaüstü dahil), ayrı dağıtılan ücretli Team ve Enterprise paketleri (owner 2026-12-11; paketler planlı).
- **İş:** Task iş, Run yürütme, Mission opsiyonel hedef koordinasyonu; tek uygulama ve durum otoritesi.
- **AI:** provider-native message/tool/stream/usage/effort yetenekleri sürümlü adapter sözleşmeleriyle korunur;
  desteklenmeyen özellik açık sonuç verir. Sabit model/fiyat/efor eşlemesi ve sessiz semantik kayıp yok.
- **MultiX:** kaynak, bağımlılık, etki çatışması ve provider kapasitesiyle sınırlı paralellik; iptal/backpressure/uzlaştırma.
- **Yüzey:** SDK, MCP ve CLI aynı tipli komut/sorgu/olayları sunar; aynı kimlik, hata, onay ve sonuç anlamı.
- **Mimari:** modüler paketler, açık katman/port ve sürüm sınırları; değişebilir politika registry/config verisi.
  TypeScript korunur; Go yalnız ölçülmüş sınır kazancıyla. Legacy alias/uyumluluk yükü yok.
- **Kanıt:** iş kabul oranı, uçtan uca ve kuyruk p95/p99, throughput/aktif paralellik, provider TTFT/token/usage/maliyet,
  retry/iptal/kurtarma, izolasyon ihlali ve belirsiz/çift etki izlenir. Her ölçüm workload/sürüm/ortam taşır;
  tahmin ve gerçek kullanım ayrılır, eksik ölçüm sıfır sayılmaz; hassas içerik veya sınırsız kimlik metric etiketi olmaz.
- **Teslim:** Brain kabul, Auditor bağımsız denetim, Nervous gözlem/öneri; öğrenme kanıt/eval/geri dönüşle ilerler.
  Her küçük dilim gerçek yüzey kanıtı ve Türkçe owner raporuyla kapanır; hedef enterprise-grade ürün.

Owner 2026-09-17: first workspace implementation is Git-backed worktree/path allocation; non-Git
workspace adapters remain an extension boundary. Worktree separation is never the sandbox security proof.

The package and gate sections below describe the current implementation. The 2026-09-17 owner amendment
records the accepted target and its transition work in PLAN.md. Target decisions are not implemented gates:
arch.json and the current source layout change together in that work. Existing WIP and proof are preserved.
scripts/lint-arch.mjs enforces the current machine rules; historical decisions remain in the log.
No baseline or silent exception is introduced; rule changes remain explicit and versioned.

## Document map (2026-10-05 simplification)

This file keeps the current contracts only. Detail moved verbatim (owner request 2026-10-05; `scripts/check-doc-preservation.mjs` proves no line was lost):
[Packages detail](#packages-current-implementation) → `.deckent/docs/architecture/modules/`; decision log → [decisions.md](.deckent/docs/architecture/decisions.md); approval/delivery contracts → [approval-and-delivery.md](.deckent/docs/architecture/approval-and-delivery.md); TESLIM-KUYRUGU (ledger v57 / protocol v29; released in alpha.43; BENIMSEME-DEPO-KIMLIGI ledger v58 since alpha.44; PRE-7 ORTAM-HAZIR ledger v59 in alpha.50, detail in approval-and-delivery) connects registered-target FIFO, private prefix verification, exact TTY batches and generation/recovery; native/hosted/live acceptance remains open (see the queue contract there); landed candidates (MONITOR-H1, AOF-DECISION-PORT, RUN-PROGRESSION-CONCURRENT, WORKER-EFFORT) and the landing cadence → [COMPLETED-PLAN 2026-10-05](COMPLETED-PLAN.md#2026-10-05--ssot-sadeleştirmesinde-taşınanlar); owner decisions history → [owner-decisions.md](.deckent/docs/decisions/owner-decisions.md). AUDIT-CHECKPOINT (owner card 2026-10-15; landed in alpha.39): ledger v56 adds a per-scope sealed audit-head/policy/producer checkpoint chain, service startup/configured schedule with typed degradation and stop drain, and one scoped read-only CLI/SDK/MCP/doctor verification path. No read-time migration/key/identity/checkpoint writes or automatic drift reset (governed policy changes seal their digest; `deckent audit rebaseline` is the witnessed, audited re-baseline); limits remain unknown. Pull-witness contract and same-account detection limits are in the approval/delivery contract and public overview; external pull device and FIDO2-signed policy bundle (first post-beta item) remain post-beta. Author verification is separate from host/live/independent acceptance.

## Spend settlement — owner 2026-10-08, landed in alpha.16 (PRs #47/#48) and alpha.17 (PR #49)

Accepted: `measured-tariff` records provider usage × a pinned published/operator tariff with exact bigint arithmetic, usage dimensions, tier and tariff digest; it never means provider-reported money. Reservation v3 / ledger49 migration follows the existing service-start backup contract. Unknown/cancelled calls settle only from the final event's own usage (Anthropic final `message_delta` carrying its own `output_tokens`; OpenAI-compatible usage on the finish chunk or a later usage-only chunk); an interim count is never promoted by a later finish marker, so the held reservation remains reconcilable, and a completed stream without its own final usage is an invalid response (Astra 2459 R1, 2462 R1). Governed, policy-checked `spend reconcile` records a settle/release/write-off receipt, preserves original hold evidence and cannot alter settled charges except the owner-admitted, explicitly labelled DeepSeek upper-bound reduction with retained evidence. Governed budget revision preserves history, increments the scope budget revision (re-confirming the same amount with no freeze to lift records no revision and says so on the CLI, terminal, admin and onboarding surfaces, alpha.58), permits lowering below outstanding spending (new sends refuse), and explicitly unfreezes. Paid OpenAI-compatible endpoints require verified vendor or declared versioned tariffs; legacy zero applies only to loopback. Account folds exact charges once; a correction above the reserved maximum freezes admission. Management receipts are immutable and capacity is checked before their transaction commits. CLI `models reconcile-spending` / `models revise-budget`, SDK `manageProviderSpend`, MCP `manage_provider_spending` share one command and policy cells `provider-spend-account/reconcile|budget-revision`; template v7 upgrades the installing owner only. PRICING (owner 2026-10-08, `lane/pricing`; landed in alpha.17, `8cc60c2d`, PR #49, Astra 2469): DeepSeek peak/off-peak rows reserve peak and settle missing-tier usage at peak as measured-tariff, tier `upper-bound`, never provider-reported money; governed reconciliation may lower once while preserving the original measurement. OpenAI published tariff v2 prices exact seeded `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6-luna` with exclusive input/cached/write/output classes, Standard/Flex/Fast and the official 272000-input-token context boundary. Reservation selects the request/expected processing tier and its prompt context band, reserves uncached input plus the effective output cap and a registry-configured exact safety margin; omitted OpenAI tier is pinned to the expected default on the wire, explicit auto retains the expected-tier estimate and existing overrun freeze; settlement uses returned usage/service tier (a stream reports both only with its final usage; a conflicting tier is an invalid response, and any contradiction detected after the final usage withdraws it, so even a retention-capped refusal stays held — Astra 2467), and a missing or null cache split/tier remains held. Old v1 rows remain supported. Z.ai global `glm-5.3` and verified vendor-zero `glm-4.7-flash` rows connect (`glm-4.7` unchanged); Zhipu China remains locked because CNY prices cannot settle USD budgets. Evidence: `proof/PRICING-2026-10-08/`. T4-B consumes `lookupOpenAiCompatibleTariff(endpoint, modelId)` from `provider-openai-chat`. **Stage 1 (owner 2026-10-08, Jev 459611ed, `wave/stage1`):** `budget-create` writes a scope's first ledger account at revision 1 (one shared USD limit across every API provider; CLI/terminal use budget id `scope-budget`) under the same policy cell `provider-spend-account/budget-revision`; its receipt has no prior checkpoint and the account carries the command digest/id. A second create, or one beside a configured `provider_spending` budget, is `PROVIDER_SPEND_BUDGET_EXISTS` (next: revise). Admission resolves the budget ledger-first: the scope's account wins, a configured budget alone still opens the first account, neither is `PROVIDER_SPEND_UNAVAILABLE`. The account query's `current` form returns the scope's account whatever id/revision it holds (none: `scope-budget`/1 without checkpoint); MCP `inspect_provider_spending` keeps the exact form. CLI `models create-budget|revise-budget --scope --usd [--unfreeze]` and the `/model`·`/provider` budget window (presets 5/10/25/50/100, bounded stepper 1–1000, confirm, one system line; data `cli-models/internal/budget-choices.json`) build the same command. Landed in alpha.16 (PRs #47/#48, Astra 2463/2465); proof: `proof/SPEND-SETTLEMENT-2026-10-08/`, `proof/STAGE1-2026-10-08/`. OpenRouter v5 (OPENROUTER-TERMINAL, W2, alpha.21 `4afa7c81`, PR #60) reuses the common tools/stream transport with a metadata-priced quote and raw final `usage.cost` provider-reported settlement; the v2 OpenRouter gate bounds provider variants and conditional prices (details under provider-connect below; account-enforced plugin authority, independent batch review and live acceptance remain open).

**SPEND-HOLDS (owner 2026-10-09, `lane/spend-holds`, base `1c602d94`; landed in alpha.23):** the transport certifies `not-sent` only before constructing the POST, with no HTTP status and an empty complete body. Atomic outcome/account settlement releases that rejection and complete admission HTTP 4xx refusals (excluding uncertain 408/409/499); since batch E2 (CORE-BUDGET-HOLD) a live 4xx releases money only at an exact certified vendor endpoint/status (packaged `no-charge-policy.json` seed plus add-only, namespaced `deckent/extensions` registrations sealed by composeCore; an overlay cannot widen an existing certification), every other endpoint keeps the hold; 5xx, incomplete errors and transport failures retain a reconcilable hold. `released-no-charge` uses reservation v4; v2/v3 history remains readable and unchanged. Ledger50 adds only a partial scope/cursor index for unreconciled holds, through the existing service-start backup/migration. An opt-in account query v2 returns inspection v3 with at most 20 compact hold entries per page (id, amount, reason, evidence digest), under the same principal/scope/inspect policy; v1 queries keep inspection v2. Restart recovery marks only a permitted send whose endpoint owner is proven ended as unknown and releases its call slot, retaining money; another endpoint and an unpermitted claim without owner custody are not auto-released. Model switches preserve prior charges and holds. Terminal `/usage` and spend refusal show exact settled/active-and-held totals and selections to reconcile or revise a budget. Shared account figures require a fresh `provider-spend-account/inspect` grant independently of invocation authority; a denied or unavailable read retains the generic refusal without totals. Selecting one hold requires an explicit, policy-checked operator write-off acknowledgement, the exact checkpoint and evidence digest; it does not certify no provider charge, and the immutable management receipt preserves the original uncertainty. Budget presets reuse the existing revision command and do not implicitly unfreeze. Terminal plain/agent turns pass one effective output cap to admission, prompt, wire and tariff quote: registry default 16384, narrowed by registry effort policy and adapter limit; an explicitly larger configured cap is respected within that limit. Effort token values are deckent policy, not vendor guarantees. Tests and open verification limits: external `proof/SPEND-HOLDS-2026-10-09/WORKER.md`.

**CORE-BUDGET-HOLD (owner 2026-10-09, W9; landed in alpha.25):** literal zero tariffs, verified from the pinned quote rather than amount alone, require no monetary budget, capacity check or reservation; invocation policy, binding, allocation and cancellation remain governed. Paid settlement still uses provider-reported money where available and provider usage × the pinned tariff otherwise. Service startup under existing endpoint/ledger custody runs a typed recovery port, one transaction per verified unreconciled hold. Only certified pre-POST refusals or complete retained HTTP admission rejections at exact vendor endpoints/statuses in the sealed no-charge registry (packaged `no-charge-policy.json` seed plus add-only `deckent/extensions` rows, each dated by `retrievedAt`, on hosts no other row certifies) release paid history; incomplete/purged bodies, unknown endpoints, uncertain statuses, overrun and reconciled holds remain unchanged. Historical verified zero-tariff holds settle to zero. Reservation v5 retains the original disposition and checksum plus a versioned recovery audit (time, certification and audit digest); original invocation/evidence and history count stay readable. Account checkpoint and release audit commit together, replay is a no-op, and integrity checks cover the retained history. Existing ledger50 tables and service-start backup contract remain; v2/v3/v4 reservation readers stay supported, older binaries cannot read v5 rows. `/model` delegates the money requirement to typed readiness, so verified zero-tariff chat and decision calls remain available without a money budget; priced calls retain the typed budget refusal. `/usage` and the exhaustion window consume the same authorized account totals; reserved means active plus held. Evidence and limits: `proof/BUDGET-HOLD-REDESIGN-2026-10-10/`, no live or independent acceptance. BILLING-EKSENI N2-0 adds profile v2, non-monetary plan usage and ledger55; see the [billing axis contract](.deckent/docs/architecture/model-invocation-billing.md) (landed in alpha.39).

## Owner decision — 2026-09-22: Mission target accepted, implementation pending

The 2026-09-21 O4 reopening is superseded by Mission → Run → Task → Attempt after APPROVAL and POLICY-EFFECT-VERDICT prerequisites. Mission owns bounded rounds with mandatory maxRounds and an invocation checkpoint per (mission, round, purpose); it calls existing Run applications, never writes their state or adds a scheduler. Backlog/reactive inputs are versioned Mission sources; periodic autonomy follows DOGFOOD. Mission implementation/vocabulary remain pending; this neither restores the legacy seven-level hierarchy nor decides Goal/Flow/Operation aggregates.

## M5 design — owner 2026-10-11 (accepted target; alpha.29 implements the binding slice)

Source: owner K-A..K-E and K-F S1–S9 answers (2026-10-11), design note v2. alpha.55 implements the core layers (next section); before it nothing below was implemented except the alpha.29
binding slice (released with alpha.29 on 2026-10-11): ledger v51 `acceptance_metrics` keyed `(scope_id, producer_command_id)`, written with the evaluation and its producer receipt in one
transaction; domain `workerCustody` (absent = held) moved only by `releaseWorkerCustody` on fence plus termination proof; fence with reserved command ids
(`DISPATCH_FENCED`/`DISPATCH_CORRUPT`); operation-evidence evaluator (settled no earlier than the launch grant, Run principal chain, same Run only, `OPERATION_EVIDENCE_OTHER_RUN`); without trusted effect-to-Attempt provenance or an exact settlement digest already accepted by a Task of this Run, a pre-grant settlement remains `unknown` with `OPERATION_EVIDENCE_EARLIER`, including the wall-skew window. Evaluation returns a complete Run view and requires Run `inspect` before mutation or replay; denial writes no evaluation. Evaluation reply and Run inspection share result briefs and delivery outlook under per-Attempt `read-output` authority; a denied Attempt has no `resultBrief` or delivery observation (replay pins the receipt snapshot). Delivery receipts retain producer Attempt identity and are filtered by that producer's read-output authority before aggregation; unattributed receipts are withheld, and output-derived Run outlook is withheld without every bound producer's authority. Internal lost-dispatch recovery revalidates binding, fence and termination against the current Run snapshot and releases custody with its revision CAS; absent Run/Attempt rows refuse with `DISPATCH_NOT_ADMITTED`. Owner 2026-10-23 (S6R, KARAR 12 closed) assigns the first fence to the Nervous broker in `live` mode (S6R-3): it writes the fence when a measured (`live`) rule fires under the owner's standing `recovery-action` grant; Core seed rules start `provisional`; alpha.56 adds the person-only measured-rule promotion and recovery-action cards, while production fencing still requires promotion, grant and live mode (see core layers); every new effect intent records a mandatory `producer` (Attempt identity or `principal`, S6R-1; older intents read as absent).

- **Roles are proposals on one ledger, not engines.** The Run ledger is the single source of truth; each transition keeps
  one owner (scheduler, evaluator, approval broker); roles write proposals, never state.
  - Brain proposes a versioned RunProposal (task graph, criterion, WorkClass, budget ceiling, advisory permissions: admission evaluates
    only the system-derived task set). K-A: with the owner's standing admission, low-risk WorkClass proposals pass directly; others ask.
  - Auditor is a deterministic, LLM-free evaluator (`unknown` is never `pass`) plus an advisory independent verifier
    (other provider/model, cannot approve its own work, result is a recorded recommendation).
  - Nervous is proposals-only (one per situation, never watches its own events). K-B as updated 2026-10-23 (S6R): a broker runs
    the standing stop list only under the owner's grant (fence the Attempt or hold the Run, stop an orphan container, restart a
    service component, alert the Brain, hand to a person); a lost worker's new Attempt comes only from the bounded recovery decision.
- **Memory:** execution state (ledger), curated knowledge (scoped single-writer journal, FTS5 behind a search port) and
  lessons (source → cause → correction → evidence; candidate → verified → retired, no delete; a person's purge leaves a keyed tombstone). Scope chain installation > company >
  site/unit > project > session; a read failure holds, never an empty memory. K-D: fresh journal plus a one-time import of
  legacy records as candidate lessons only, with review.
- **"Deterministic" (S1):** same recorded input gives the same decision and every decision has an immutable basis; replay
  (recovery, review, regression with recorded model decisions fed back and tools really run) builds on it. Model quality
  is measured by scheduled live evaluation off the critical path.
- **Two-layer record (S1):** a thin decision ledger (synchronous, sealed before the effect) and a detailed trace store
  (asynchronous, content-addressed, tiered retention; expired detail is deleted, its digest stays). Invariants: if the
  decision record cannot be written the effect is not applied; a trace write never blocks work and a gap becomes an explicit
  "trace gap" record; no unsealed effect ever exists. The internal schema is canonical; OpenTelemetry GenAI is an export
  projection only (Development status, version pinned). Traces feed golden cases, lessons, the D4 ledger and evaluator tuning
  (consent and terms-of-use gates apply).
- **Reperformance and inspection (S2):** the deterministic gate is reperformable (recorded input snapshot plus rule,
  threshold and policy versions give the same result); the model contribution is inspectable (input digest, full prompt and
  response in the trace store, rule/persona/threshold versions). A model never decides alone; the basis package carries
  versions, input digest and authority (principal, scope, policy, approval receipt, four-eyes). Core gets an audit-package
  export; Enterprise maps it to SIEM/audit tools.
- **Reasoning capture (S3):** provider thought summary (raw thought for local models), tool calls and results, intermediate
  messages and answer go to the trace store; secrets masked before writing; content stays in customer infrastructure;
  reading needs a separate permission; retention from the registry; per-WorkClass switch-off; deckent-core-1 training use
  needs a separate explicit permission (default no). Encrypted thought (`signature`, `encrypted_content`) only continues the
  conversation. This reverses the digest-only tool-result decision (Jev 9df04efb).
- **Degraded mode (S4):** if the ledger cannot be written, detection continues, decisions go to an append-only spool, no
  corrective effect is applied, only a health warning goes out through Nervous (also spooled). On recovery the spool moves
  to the ledger in order and pending decisions pass the gate again. A registry time/size limit gives a typed park; if the
  spool fails the agent stops and the gap is marked. Brief bounded retry on a transient lock is not a job retry.
- **Interval chains (S5):** "no change" rounds are interval records (start, last round, count, chain digest); each round
  joins a hash chain; round detail stays briefly in the trace store. Open intervals are sealed at registry heartbeat
  intervals and close on a result change, a rule/persona/threshold version change or a skipped round ("round skipped").
  "No change" and "could not check" never mix.
- **Retention (S6):** versioned Core default per record kind (registry data); customer administrator adjustment (versioned,
  audited, authorised); compliance profiles set lower/upper bounds (typed refusal outside). Legal hold (A8) overrides all.
  The decision ledger is not deleted automatically; detail expires in tiers with digests kept; the spool is deleted after
  transfer. AI Act Art. 19 six-month and KVKK/GDPR upper-bound profiles are offered, not mandatory (legal confirmation needed).
- **Provider witness (S7):** the deckent ledger and trace store are the truth; provider records (OpenAI store/tracing,
  Anthropic Managed Agents sessions) are only an independent witness for spend reconciliation and a "at provider, not at us"
  alarm (Nervous proposes); never a decision basis; default export off; ZDR is marked "no witness".
- **Measurement (S8):** retention defaults, heartbeat interval, spool limit and the critical-path p99 target come from
  read-only dogfood/live measurement before defaults freeze; no unmeasured default and no "does not slow work" claim.
- **WorkClass registry fields (S9)** extend the D1 acceptance profile: risk class (low/medium/high/critical + `ext:`),
  standing-admission eligibility, trace depth (full/decisions/off), reasoning and tool-result capture, sensitive-data class,
  retention profile, live-evaluation sampling, training-use permission (default no). Only an authorised administrator or
  compliance profile sets risk class, never Brain, persona or agent. Unknown `ext:` takes the most restrictive behaviour; the
  stricter wins on conflict; unclassified = medium risk, full trace, no standing admission. Heartbeat and round-detail
  retention live in the agent definition.
- **Agent types (K-C, target; the owner will detail further, no code before):** sentinel (event-action; checks a dedicated
  state at periods; starts work past a threshold set by rule and persona; correction, analysis or notification; alive 24 h)
  and routine (scheduled; deterministically reports "no change"). Detection is LLM-free over a change digest, the LLM runs
  only past the threshold; both are manageable without a trigger. Persona never grants authority; thresholds and rules are
  versioned registry data; every action passes principal, scope, policy and standing admission; deckent supervises them.
- **Canonical agent definition (K-E, target):** one versioned record (identity/persona, hashed instruction reference, exact
  model binding, requested tools/MCP, skills, sub-agents with delegate and handoff as separate types, output schema, memory
  scope, budget, lifecycle, provenance). Claude/Agent SDK, OpenAI Agents SDK, Claude Code and Codex forms are projections via
  registry adapters; export first, then import, Managed Agents last. Import never grants authority (permission, sandbox and
  tool fields are requests; unknown fields kept but never run; bypass/full-access never exported). No Agent Builder target
  (closing 2026-11-30).

## Core layers — alpha.55 (switches start off)

Owner 2026-10-23 put seven core layers before the beta; alpha.55 implements them. Memory, Nervous, recovery and the agent statistics
pass each sit behind a protected switch that no AI writes and that starts `off`, with a `shadow` mode that applies nothing and seals what it
would do. Memory-verification shadow and recovery shadow still call their configured model (the candidate text or the sealed evidence
goes to that model's provider and the call is spent and sealed); Nervous and agent-statistics shadow only write their sealed records.
The headless Brain has no preview switch (S3-5 removed it): its connect kind is offered once the bubblewrap realm
exists and is used only after the person's own login, connect and consent. System assignment: the Brain plans tasks
and WorkClasses only and the system picks channel, model and effort from the WorkClass candidate list, sealed at admission; tier and
role come from one versioned model role registry (`model_roles` overlay, `deckent models roles`). Memory: a scoped journal whose
candidates come from accepted work, are verified only by a person or an independent other-maker evaluator, and reach worker and
Brain context as sealed data (`memoryAutomation.*`, `deckent memory rollout`). Auditor: each agent turn that decided a tool call seals
at most one `policy-turn` record (refusals and plain allows that ran; bounded lists with exact counts); a turn with no decision writes
none, and the record is written after the turn, best effort: a refused audit write does not fail the turn. Beta.2 additionally reads strict v1 `access-refusal-summary` records (operation class, source, reason/evidence codes, role + keyed opaque target,
observation times, exact/lower-bound counts, bounded call samples and overflow); since beta.2.1 they are written only for refusals deckent itself decides at a chat or worker tool call, with no backfill.
Beta.2 reads `installation-rebind` v1 (four bases, fresh class, keyed opaque bindings, per-scope copies); no release writes it yet, beta.2.1 included.
`audit list/show` distinguish `deckent-decision`, `cli-reported` (the CLI reported it; Deckent did not decide) and `adapter-reported`.
Verified call identities join policy allows with boundary refusals without rewriting either sealed row; unresolved targets are explicit.
A read-only auditor identity; safety holds only a person lifts. Nervous and recovery: deterministic detection, a broker that runs
measured rules under the owner's grant, and a role-model decision that may continue a lost task in a new Attempt within registry
bounds (`runRuntime.nervous.mode`, `runRuntime.recovery.mode`). Headless Brain: the person's connected Claude/Codex CLI
subscription in a bubblewrap realm, with consent for its use. First connect defaults to person + AI (native chat and
connected MCP clients share the AI actor); background/system use needs its own consent. Native tool turns use the
deckent bridge described below; one-shot planning keeps its separate restricted transport. Agents: versioned agent and skill
rows, system agent selection by standing, sealed statistics with Wilson bounds, suggestions decided on person cards or signed AI
commands, and person-enrolled signer keys for AI and system writes. Alpha.55 introduced ledger v70; alpha.56 used v73 and runtime protocol v29 (alpha.60: v30, lifecycle window [30, 29]), adding person recovery promotion/grant/review cards and sealed would-stop shadow input (no recovery effect), with modes still off by default. Detail, switches and bounds:
[core-layers](.deckent/docs/architecture/modules/core-layers.md); owner record:
[decisions](.deckent/docs/decisions/owner-decisions.md#cekirdek-katmanlar-2026-10-23).

## Hub — alpha.56 (H0–H8; public opening separate)

H0 fixes one signed, versioned package/manifest contract for agent and skill content; imports grant no tools, policy, standing or publisher trust. CLI, terminal, SDK and MCP use one scoped Hub application; person trust/security writes require their witnessed card, while AI writes need their own grant and active signing key. No default source or host connection is seeded. Search, remote inspect and publication require bound first-use, source authentication and signed-trust/governed-network services; absent wiring returns `HUB_CONNECTION_UNAVAILABLE`, never raw HTTP. The separate Hub process owns its protected TLS/auth configuration; public opening (H9), domain deployment and multi-installation/native acceptance remain separate gates.
Online attestation/feed keys use root-signed `hub-key-delegation:1` carried in bundles/feeds; purpose, trusted-clock window and revocation are checked (registry defaults: 90 days, 5 min skew; skew never widens the window). New content refuses yanked/revoked keys; stored bundles keep their historical validation rules. Signed revocations keep current `(kind,id)` state and immutable receipt-bound events. Purpose-signed pages pin a history watermark and explicit completion; clients narrow atomically per page, withdraw incomplete sources, reject gaps and resume from the completed watermark. H5B introduced the separate Hub SQLite v2; v3 adds the service state and current v4 adds four lookup indexes without rewriting records. v1/v2/v3 upgrades retain private pre-switch backups; the installation ledger and page budgets are separate. Support-file skills stay refused by owner decision (H6, 2026-10-26); SKILL.md-only execution remains available. Known-secret scans run on manifest and decoded files; AI publication of lesson-derived material is refused.
Owner 2026-10-26 chose deckent.ai and hub.deckent.ai; deployment/seed values belong to registry data, not a default connection. User operations and limits: [signed Hub packages](docs/architecture-overview.md#signed-hub-packages), [known limits](docs/known-limits.md#hub-packages-and-uninstall). AI setup handoff: [installation guide](docs/ai-install.md); it ships in npm, while `site/llms.txt` is site source awaiting PUB-SITE publication.

## Installation lifecycle — alpha.56, uninstall v2 in alpha.57

`uninstall` (v2, owner 2026-10-27 K1–K7; lead decisions of the same day) needs no installation name and previews one immutable `uninstall-plan:2` (`--dry-run`/`--json` apply nothing; `--verbose` lists absent items): tier `keep-data` (default: caches go, the service stops, the folder is retired until the person reopens it on a card), `keep-work` (also archives and deletes conversation data: history, logs, sessions, crashes, previews; earlier backups stay) and `all`, plus `force`/`disableUnit`, all inside the digest D0 that the one person card (or `--yes`, which skips only the card) confirms. Every check precedes that card (the recovery location, backup and force authority included): itemized ledger work (read-only, no sidecars, history never counts as activity), the service by describe (a running service is a governed stop step; ledger custody held by it is `UNINSTALL_SERVICE_RUNNING`), policy for the data tiers, authority/backup-location refusals (an unsafe `policy.json`/`bindings.json` is `UNINSTALL_POLICY_UNREADABLE` {path, reason} for every tier: data kept, the file never repaired, alpha.58); nothing to remove or stop asks nothing. `--force` cancels runs, rejects approvals and withdraws queued deliveries through their owners with the person's own authority, waits within configured budgets and never closes an unknown result; after force/stop a fresh plan must match E(D0) (D1) and again under custody (D2). A managed scope (policy restriction) keeps data deletion closed while a result is unknown. For a user unit deckent did not create, `--disable-unit` (K4, restored by owner 2026-10-29) approves the disable only when the running manager's evidence matches the card: fragment, search path, reload state and disable dry-run links, with no Also/Alias or drop-ins and no other cgroup process; the disable runs after governed shutdown under exclusive ledger custody, which fences a new startup through disable and removal; receipts record the actual changed links and exact link-restoration commands, without restarting the service, and the unit file stays; a new instance or changed evidence refuses with the exact manual command; hand-made launchers are named with their removal command; the producerless recorded-unit removal path was removed (a future deckent-installed service brings its own removal). Every data-deleting tier first writes the semantic backup set and, beside it, the uninstall archive (the backup owner's encrypted coverage companion of every other file the tier deletes, bound to D0, verified by re-reading) in the person's recovery root (registry XDG state or protected `installation.uninstallRecoveryRoot`, outside every deleted folder); The archive is built before the first removal and the normal final step and a resumed tail share one executor (pinned parent descriptor, no link followed, identity and bytes checked on a moved-aside name). `deckent backup restore --set <path>` restores both and the cut bridge line, never writing over a file that exists again with other content (kept and named). In a project's own `.deckent`, `all` deletes only files whose names their deckent owner writes, `DECKENT.md` written exactly by init, a bridge file init created whole (else only its exact byte range), this folder's unshared vault slice and its instruction-trust records; Git-tracked, unknown and linked files stay and are listed, folders go only when empty. A workspace whose recorded owner cannot verify its lease joins no archive/removal group and stays listed in every tier, even under `all --force`; verified pending work remains removable after backup under force. A global-home installation keeps the alpha.56 authority-set purge. Images stay (exact manual step); the program command is derived from the running package path and only printed; macOS/Windows service removal is manual. Fresh-install/uninstall/reinstall acceptance is the BeUser walk, separate from these source contracts.

## Owner amendment — 2026-09-17 (accepted target, implementation pending)

Authority: Alperen's live acceptance of the consolidated Fable/Astra review, with database, sandbox/worktree,
module/version and conditional Go clarifications. This amendment supersedes conflicting target language below;
historical proof and current gates retain their measured scope. PLAN.md tracks the transition, not completion.

### Product, packages and dependencies

- Customer-installed product: personal computer, team server, on-prem, customer-hosted remote and air-gapped.
  No vendor-operated SaaS tenancy requirement. Core carries principal/scope/resource/policy context end to end;
  The accepted scope chain is installation > company > optional site/unit > project > session;
  installation is the hosting/trust boundary, company isolation is enforced in scoped data decisions,
  not a separate filesystem root. Default is one company. Enterprise maps customer identity,
  RBAC/RLS and governance into these contracts. Company-aware Core policy precedes M2; IdP/SIEM
  adapters belong to M4. The retired tenant fields and file-isolation helpers are gone (H34 S4): company is a data scope,
  configuration reads schema versions 4–6 without rewriting authored bytes. Explicit v3 normalizes on read; a later
  governed write persists v4. Unsupported versions are refused. Layout registry 4 (SCR-A, owner 2026-09-28: `scratch`
  resource) and doctor JSON 2 retain their own version rules.
- deckent-next is the public Core repository; Core, the planned Desktop app included, is free (owner 2026-12-11, 268–279).
  Paid Team and Enterprise sources live in a separate private repository from their first line, consume public Core
  APIs, ship as separately distributed closed packages that stay passive without a Verhex license key, and are
  excluded from Core source, history and package artifacts. Only the paid packages verify a license; Core installs
  without them. These packages, the license check and their extension seams are planned, not built.
- Target responsibility layers: platform, domain, capabilities, engine, adapters, surfaces. Domain is pure:
  it can depend on pure contracts/types, never config/filesystem/database drivers. Engine owns application
  transitions and ports; adapters implement ports. An explicit composition root imports and wires adapters.
  Existing kernel/providers/runtime/orchestration packages migrate only after a reviewed mapping and stable WIP. Owner 2026-11-01, Z2: legacy persisted scalar acceptance lives in pure `domain/core/primitives`; platform keeps an identical local copy in `platform/core/validate`. Existing dependency boundaries select the copy; a contract test pins the source expressions and acceptance table. Input JSON Schema conversion remains in platform. This placement grants no architecture exception.
- Tiers describe distribution and extension; they do not grant authority. The module manifest still lists
  core/base/enterprise/custom/user; the accepted target is core/team/enterprise/custom (owner 2026-12-11, 275), a later code card.
  Security policy can narrow permissions; a user override cannot relax a mandatory organization deny.
- Every transition has one owner. Existing shared legacy services are port inputs, not presumed absent.
  Brain plans/evaluates/accepts; deterministic scheduling dispatches eligible work; independent Auditor checks;
  Nervous observes and requests bounded recovery. They do not become competing state writers.
- Legacy Goal/Mission/Flow/Run/WorkItem/Attempt/Operation names are evidence for responsibility analysis,
  not identities to migrate or alias. Define new task-centered contracts; do not impose the old hierarchy.
  An agent persona does not grant privileges. Learning is required product scope, not a deferred legacy folder.
- TypeScript Core is retained. Go may own measured execution responsibilities through a versioned supervisor
  port when total complexity/resource/reliability evidence justifies it. No duplicate scheduler, approval or
  acceptance authority, and no automatic full-Go rewrite. Application daemon and supervisor are distinct roles.
- Accepted size policy: 1,600 lines maximum per file including native C; 800 is a design target, not a second
  hard ceiling. FOUNDATION/A applies this limit coherently in ESLint and the source/native/app gate.
  No silent native exemption. Variable product policies/catalogs are data; protocol constants and safety
  invariants are explicit versioned code contracts. Unit cohesion matters beyond the accepted 2,200-line unit budget.

### Task-centered execution — owner checkpoint 2026-09-17

- **RESTART-RECOVERY (W11, 2026-10-10; landed in alpha.25; the persistent unknown hold below stays open):** runtime service start always prepares the existing bounded reconciliation loop.
  Explicit `reconciliationRuntime` scopes and limits win; without that section, the service uses its installation-owned scopes
  registered under start custody, `runRuntime` polling/backoff/page limits, `inspection.maxPageSize` and service execution concurrency.
  It does not inherit cancellation scopes. Inventory and each attempt freshly authorize current policy and restore the recorded
  supervisor profile. A supervisor-observed exit also invokes the same `DispatchApplication.reconcile` and atomic terminal writer.
  Recovered output remains partial; process exit is not business acceptance. Missing/unavailable/running workers keep typed
  `unresolved` recovery, dispatch custody and occupied slots: the persistent unknown hold and release decision remain with
  MARK-LOST-ATOMIC / KARAR 12 in PLAN. No retry launch or automatic release. Author proof and unperformed real Docker/service,
  native-platform, independent-review and live acceptance checks are in external `proof/RESTART-RECOVERY-2026-10-10/WORKER.md`.
  Since alpha.55 (S6R): KARAR 12 is closed; release needs fence plus termination proof and continuation is a sealed recovery decision
  under `runRuntime.recovery.mode` and the owner's grant (default off); see core layers. alpha.56 (D2, owner `invariant_now`): effect
  intents are principal-produced and workers have no network route (their one way out is the provider gateway); the dispatch record
  declares this per Attempt (Docker profile v3 isolation block, equal to the one its options derive) and the create-time `NetworkMode`
  refusal proves it before start; a lost Attempt without that record is held for a person (`isolation-unproven`). Network scope only:
  unix sockets in read-only binds are not checked. A worker operation route is new owner-admitted scope; non-Docker adapters must record the same block.

- Owner 2026-09-21: new Run admission atomically records automatic progression intent; no separate start command. KARAR-KAYDI (2026-10-12; landed in alpha.31): existing `evaluatePolicy` produces a general authority decision in the HMAC-sealed, scope-sequenced audit ledger before a new Run; failed sealing refuses the effect. The record binds COMMAND-ENVELOPE, resource, exact input/admission and policy digests, revision, rule and verdict; deny is recorded without a Run. A later admission-prerequisite refusal retains the evaluated policy with no resolved basis; a decision record alone never proves an effect.
  `require-approval` opens one sealed `run-create` request per scoped command, with no Run. Its existing v3 summary is a bounded, record-redacted catalog rendering of the same admission input/basis (task titles/classes, declared permissions/ceiling, admission-only budget semantics and the asking rule); all approval observers retain it after reconnect. Display cuts never change the bound input; older sealed summaries remain byte-exact. Existing session policy plus a terminal witness or an explicit AI decision cell decides it; the versioned floor always applies. Retrying the same command, actor and resolved input consumes the exact approval receipt; changed input/config/policy, denied or expired approval refuses. The Run transaction rechecks sealed authority and the admission window before atomically pinning the decision/approval reference, progression intent, workspace custody and producer receipt.
  Inspect/monitor expose the reference; `/approvals` lists pending requests before a Run exists. Ledger v52 widens the existing approval subject; protocol v27 hides it from v26 clients. Historical Run/approval bytes keep their original meaning without invented decisions. Detailed traces and do/Mission consumers remain separate work. The common runtime merges bounded intent and deadline pages for the installation's own person and MCP identities, matching id, issuer and subject within the configured company. Each turn, due expiry, deferred FIFO execution and failure park re-enters the selected actor's context and checks that actor's current policy; unknown actors refuse without borrowing service authority. Migration never silently activates old admissions. Author proof and runtime/build limits: external `proof/KARAR-KAYDI-2026-10-12/WORKER.md`.
  Automatic MCP starts require a fresh Run commit in this service and, for an approval-backed Run, the exact request freshly created here or a fresh allow committed here for that request. The service creates one empty in-memory registry under custody before listening; chat's in-process plan and socket proposal/create/decision paths share it. Replays, external-process admissions and replayed/external decisions create no membership. A verified pre-operation approval baseline preserves an unchanged old pending response without membership; a changed or unobserved commit remains retained as unknown. No wall-clock cutoff, persisted epoch, ledger or protocol field is added. Approved but unstarted work without membership requires cancellation and a new service proposal. Maintenance eligibility and actor selection also gate due expiry and failure park: genuinely started dispatches use their verified grant actor and never reserve or launch; old unlaunched AI work remains untouched, and unknown or mixed custody holds. Eligible new AI work may still park a pre-launch refusal under its own identity.
  Versioned engine module data (`run-progression/internal/session-registry.json`, schema 1) bounds the union of in-flight producers, unused requests/decisions and nonterminal Runs at 1024 commands. This is a registry bound, not execution parallelism or a measured heap guarantee. New slots are reserved before proposal outcomes, cards or Runs are written; capacity refusal is response-only and the same command remains retryable. Existing commands share a slot with distinct producer pins. Generation checks discard stale cleanup, active Run bases survive approval expiry, and one coalesced tracked-key sweep retires verified terminal/denied/expired work; unknown outcomes remain visible and retained. No registry lock spans its I/O.
  Each sweep isolates per-slot read/reconciliation failures, retains those slots as unknown and advances its frontier. Failure counts and registered codes reach the existing progression error observer without stopping discovery; unknown slots cannot automatically start and capacity refusals distinguish their count. An unknown but otherwise matching service admission reports `RUN_PROGRESSION_SESSION_UNVERIFIED` and holds the Run. Using the existing poll/page and failure-backoff limits, the loop rechecks only that held admission without reserve, launch or park; verified recovery of the same authority permits a fresh actor/policy-checked turn. Lasting contradictions stay held; missing or changed membership requires re-proposal and is not reopened by these checks. First policy refusal parks or suspends only a turn selected under the trusted AI identity; its suspension is not reopened by admission recovery, and person turns retain the configured failure threshold and backoff.
  Run inspection adds only an optional, ephemeral progression observation outside RunView. Person maintenance may be disclosed to a Run reader, but the person's identity, policy revision and permission cells require that same verified person as caller. Current concrete refusals distinguish no grant, explicit denial and approval; unreserved-attempt coverage uncertainty proves no concrete blocker. Finished tasks do not need fresh execute permission. Unknown observations ask for inspection again; suspension alone never instructs cancellation and re-proposal. Terminal or cancellation-requested Runs expose no progression instruction. Evaluation patch preparation is conditional; an unverified need proves no concrete refusal. An unverified selected-person context carries no actor or policy revision.
  Ledger25 records evaluation observation in the same transaction as its receipt, distinguishing
  never-evaluated output from an evaluated unknown. Unknown is not automatically re-evaluated without new exact-attempt evidence.
  Owner 2026-10-01 A1/A3, implemented 2026-10-02 in `lane/run-park-timeout` (released in alpha.3):
  Run snapshot v4 has `running`, `parked {reason, since, deadline}` and explicit terminal outcome;
  RunView v3 carries outcome/reason and task decision evidence. One pure lifecycle owner closes dependency
  descendants transitively as `skipped` (`dependency-failed|dependency-cancelled`), never as work that ran.
  Parked/terminal Runs leave reservation discovery; a separate bounded actor-matched deadline page passes the maintenance eligibility/actor gate before expiry closes
  them as `incomplete` when any task was accepted, otherwise `failed`. Old unlaunched AI work is excluded from automatic expiry; live work and uncertain effects retain custody.
  `runRuntime.parking` v1 defaults to 24 hours: conservative, unmeasured and lead-adjustable. Resume rechecks
  dependencies and preserves the deadline; close never reports incomplete work as success.
  Fable REVISE 2026-10-02, owner/lead typed return decision (Jev a8e582fe): the same evaluation owner may
  return an awaiting task only on a new exact-attempt retained output digest or verified host model seal.
  Return is explicitly triggered by `deckent task evaluate` or SDK `evaluateTask`; progression turns have no automatic
  producer to re-evaluate awaiting-decision tasks.
  Park captures the immutable output/seal digest baseline; application verifies artifacts and ledger commit rechecks custody.
  Each new digest is consumed once and recorded in the evaluation receipt. Unknown parks again with the original since/deadline;
  evidence-less, duplicate or expired returns remain TASK_EVALUATION_NOT_READY. A verified seal permits ordinary criterion acceptance,
  with model verdict verified; human acceptance of the original unknown remains visibly model-unverified.
  An unverified Claude-worker evaluation parks the task as `awaiting-decision`, releasing its pool slot even
  when independent work continues. The shared CLI / MCP-free SDK application accepts or rejects only a freshly
  verified `os-user` principal with existing `attempt:evaluate` policy authority, recording principal and decision
  in the existing sealed audit transaction. Acceptance remains “accepted — model evidence unverified”. Token/workload
  assurance alone cannot prove a human; MCP exposes no decision operation. Trusted policy may fail unknown immediately,
  preserving its original unknown evidence; it cannot auto-accept. Rule A substitution and Codex/Cursor evidence stay unchanged.
  Host-proven exited execution without ready output (including exit 137) parks visibly as `evaluation-not-ready`,
  cannot be accepted without evidence, and fails at the deadline. Historical evaluated unknowns park on the first
  authorized maintenance turn without evidence-less re-evaluation. Maintenance reads and computes deadlines with Run inspect;
  only immediately before committing due Run/task expiry does it require Run cancel (the existing close authority).
  Legacy task parking requires attempt:evaluate. A typed expiry refusal is reported for that Run; other Runs still progress.
  No-due progression needs no cancel grant and opens no lifecycle writer. Deadline polls enter the write transaction
  only for a due deadline.
  W12 (2026-10-10, WORKER-NEEDS-INPUT + RUN-OPERATOR-HOLD; landed in alpha.25): final worker report v1 optionally
  carries `exit {schemaVersion: 1, kind: needs-input, question}`. Only a clean host-proven process exit and complete,
  verified exact-attempt output can produce the A3 `needs-input` decision; no acceptance or automatic retry follows.
  The Run parks with its existing bounded deadline and the task exposes the question. Previously reserved work can
  finish and be evaluated; new reservations refuse. Human `run resume --task --answer` / SDK lifecycle `answer`
  requires freshly verified os-user assurance and the source attempt's evaluate authority. It preserves the old
  attempt/receipts, admits eligibility for a new generated identity (generation +1), and carries source/question/answer
  through the existing bounded prompt and a read-only input artifact. Needs-input cannot be accepted without answering.
  `run hold --reason` / SDK lifecycle `hold` / MCP `control_run` / terminal `/runs` `h` (Y1: CLI's command after a y/N card; `r`, `c` likewise) parks
  with `operator-hold` and a bounded note; Run cancel/reserve grants control ordinary holds. MCP is always AI; answer/accept/reject and non-operator resume/close require separate explicit task-decision/run-decision cells or a witnessed terminal decision.
  Script/SDK/AI accept/reject opens an exact-command task approval in the shared ledger; /approvals y/N or an explicit step cell decides it. Hold preserves the original park reason and deadline; unanswered questions and dependency barriers survive.
  The single lifecycle application, pure transition owner and ledger CAS persist state, command replay and sealed audit
  atomically; audit records input digests. Expiry/close never erase live custody or unresolved effects. Historical JSON
  contracts remain readable through additive fields, with new payloads explicitly versioned. Author verification is
  external `proof/RUN-NEEDS-INPUT-2026-10-10/`; independent, hosted, packaged and live acceptance remain open.
  Store open requires the configured clock/parking timeout; pure transitions and terminal-dispatch cancellation settlement require explicit timing.
  Monitor treats parked Runs as open/stuck, projects decision reason/deadline and shows not-ready evaluation as pending.
  Its legacy v3 snapshot compatibility is a read-only projection; ledger45 owns durable conversion. Ledger v45 explicitly migrates snapshot/receipt v3 to v4,
  preserving revisions/history; existing service-start private v44 backup remains required for rollback.
  J5 retains host verification/loss metadata before an event prefix, counts scrubbed NDJSON bytes and rejects a
  production artifact ceiling below the current gateway event limit plus 32768 bytes of conservative seal reserve.
  J5 remains in provider-catalog effective validation: platform-only config ingress may still admit a smaller artifact ceiling;
  ingress ownership is an open limit, not changed by this REVISE. No runtime protocol bump: local operators use the same application contract. Independent review, full batch verify,
  packaged/current-platform/live acceptance remain open; this source candidate does not admit DOGFOOD S1.
  Current local driver refills same-Run capacity after verified acceptance within a configured automatic-turn
  reservation budget. At the budget boundary it drains existing custody and rotates paged Run intents.
  This is nonpreemptive allocation-turn fairness, not a time guarantee; slow tails, restart fairness and fleet scale remain open.
- **Batch G run progression, query diagnostics and needs-input mount (batch G, alpha.28, released 2026-10-10):**
  Run state gains `parked/progression-failed{failureCode}` (`src/domain/core/run/internal/contract.ts`; the reason and `failureCode`
  must appear together). `runRuntime.maxConsecutiveFailures` (default 3, presets) lives in the config registry and bounds consecutive
  progression failures per pinned revision with `failureBackoffMs`; success or a new revision resets the counter, which is held in the
  current runtime epoch. The park goes through the single lifecycle application as audit action `park-progression`
  (`src/engine/core/runs/internal/lifecycle.ts`, `src/adapters/core/attempt-store/internal/runs.ts`): fresh Run cancel policy and a mandatory
  audit record; history, custody and unresolved effects are kept and no terminal result or acceptance is invented. If the park cannot be
  written the same runtime stops dispatching that Run and surfaces `RUN_PROGRESSION_PARK_UNAVAILABLE` (policy/storage repair plus runtime
  restart); the ledger state may stay running, so there is no unauthorized park or slot release. Crash-loop breaker (owner-approved before beta after DOGFOOD-50 pilot1 2026-10-17; released in alpha.44 on 2026-10-17): that in-memory counter dies with the process, so a native abort during dispatch preparation used to restart the same preparation on every service start. A durable v1 per-Attempt record (`src/engine/core/dispatch/internal/preparation.ts`; one atomically written file under the product `crashes/dispatch-preparation/` directory, no ledger table or migration) holds starts, abnormal ends, process instance (per-process id, pid), last phase (`prepare` → `workspace` → `secret-gate` → `handoff` → `dispatch`) and time. `executeConfiguredTask` writes it before workspace acquisition and removes it whenever the preparation ends in that process (claimed and run, gate refusal, prevented-before-launch, any typed refusal) and on the bound-dispatch replay path; only a process death leaves it. The next start in another instance counts it as one abnormal end with an audit event `dispatch-preparation-aborted` naming the last phase; at `runRuntime.maxPreparationAborts` (default 2, config registry) the guard parks the Run through the same `park-progression` lifecycle (`failureCode` DISPATCH_PREPARATION_ABORTED, EN/TR; Run cancel authority as above) and refuses instead of preparing. The park command id is durable before it is sent, so a denied, conflicting or interrupted park is retried and never becomes a dispatch; once its receipt exists the count restarts only after an explicit operator transition leaves the `progression-failed` park (the existing resume path). `run inspect` adds the localized reason; the monitor shows the failure code as the parked blocker detail. Open: a removal that fails can over-count once; a record of a Run closed while parked stays on disk.
  `QUERY_UNEXPECTED_FAILURE` diagnostic custody (`src/platform/core/errors/internal/redact.ts`): the client (CLI, SDK, MCP) receives only the code,
  a safe class name from a closed list and a `diagnosticId` (UUID); the full diagnostic goes to the existing runtime-service record, scanned
  first with the real known-secret snapshot (`getConfigKnownSecrets`) and cut to the bound afterwards. There is no raw fallback; a config or
  sink failure drops the detail. From alpha.29 the client reply precedes the record write (stop waits for pending records). Unregistered coded errors become `INVENTORY_UNAVAILABLE` without detail.
  The docker supervisor allow-list accepts exactly one extra read-only handoff target, `/deckent/inputs/_needs-input.json`
  (`src/adapters/core/docker-supervisor/internal/options.ts`); arbitrary or duplicate targets stay refused.
  Version limit: an older binary cannot read the new park variant or audit action; rollback needs the pre-switch ledger backup.
- **Attempt kapanışı: launch-refused (RUN-YAŞAM, 2026-10-06, `wave/2`; Astra 2382/2384 sonrası):** dispatch claim'inden önce kalıcı ret (`EXECUTION_NOT_CONFIGURED|EXECUTION_HOST_UNSUPPORTED|EXECUTION_PROFILE_INVALID|DISPATCH_ARTIFACT_REQUIRED`, engine `classifyLaunchRefusal`) tipli `launch-refused {code}` gözlemi olarak bir kez kaydedilir (geçici retler kayıt yazmaz); görev `failed`, bağımlılar aynı projeksiyonda kapanır. Başlatılmış (granted) deneme için kapanış türü yoktur (`abandoned`/`failed` yolu kaldırıldı). Çalışanı kaybolan başlatılmış deneme main davranışında kalır: sessizce `active`, slotunu tutar, başarısız sayılmaz. `mark-lost` takip kartına ertelendi (owner 2026-10-06: atomik mark-lost — `unknown` gözlemi ile Run hold'u tek işlemde — + KARAR 12 slot bırakma kararı; Astra 2384). Ortak kaydedici `recordAttemptClosure`; ledger 47 değişmedi. Ayrıntı [approval-and-delivery](.deckent/docs/architecture/approval-and-delivery.md).
- **Monitor teslim görünümü (M2/M3, `wave/2`):** worker anlatısı yalnız kanıtlı alanlardan; `MonitorRun.deliveryOutlook` (`none|patch-not-prepared|awaiting-delivery`, makbuz her zaman öncelikli); `ResultBrief` opsiyonel `failedTests`/`deliveryOutlook`; düşen testler `verify-failed-test:` satırlarından read-output kapısı altında. Kaydedilmemiş PATCH_LIMIT sebebi uydurulmaz.
- **MONITOR-SOURCE-FILTER (batch F, alpha.26, released 2026-10-10):** `MonitorQuery` v1 `{schemaVersion: 1, install?: string}` (engine `monitorQuerySchema`, strict) selects installations in `MonitorApplication` before collection: service, image, freshness, ledger, scope and shown-content ports are called only for selected targets, and composition opens no unselected source (selection precedes same-path deduplication). `MonitorSnapshot.sourcesRead` lists the collection targets attempted, including denied or unavailable ones; it is not proof of a successful read, a scope grant or filesystem isolation, and excludes the caller's own configuration discovery. An unknown id collects nothing and yields an empty view (a typed `MONITOR_INSTALL_UNKNOWN` is a tracked follow-up). Surfaces: SDK `inspectMonitor(root, options, query?)` (no query keeps all-source behavior), CLI `monitor --install current|<id>` (JSON/once/pipe/live and `/monitor`), optional read-only MCP `inspect_monitor` with the same schema under the MCP principal (GOZ-30, alpha.56 F3: plus optional `section`/`page`/`pageSize`; the default answer is a bounded v2 summary, list sections are paged, `section: "snapshot"` is the whole v1 value; collection is unchanged, `surfaces/core/mcp/internal/monitor-page.ts`). Scope display filtering and per-install read authorization stay with their existing owners. Within v1 only additive fields are allowed; the Desktop connector keeps refusing snapshots without `sourcesRead`. Evidence: external `proof/MONITOR-SOURCE-FILTER-2026-10-10/`. KUCUK-DUZELTMELER (2026-10-14; landed in alpha.36): current approval evidence carries pending/expired/decided status at observation time, expiry uses <= observedAt, and only unexpired pending requests populate waiting rows/blockers; expired evidence stays in JSON and a bounded history count. No approval decision is written. The reader keeps its direct `readOnly` open of the product ledger in one deferred read transaction (a temporary-copy approach was reverted: it copied the whole ledger per refresh); an empty WAL file may appear beside the ledger, as before. The image is removed on failure/close; no live ledger is marked immutable. Copy I/O and large-ledger latency remain unmeasured. M-VIS (PB-POOL-VIS, landed in alpha.48): per target the application first reads an id index (`indexLedger`: scope and pool ids, own read transaction), decides scopes (`observeScope`) and each pool with the viewer's existing `pool inspect` decision (`observePool`, over admitted scopes plus the install's configured scopes; failure hides it with one nameless `pool-decisions-unavailable` diagnostic), then `readLedger(target, {scopeIds, poolIds})` reads only admitted scopes' Runs/receipts/approvals and visible pools' rows and occupancy (occupancy still counts every Run of a visible pool). Other pools are only `MonitorInstall.hiddenPools` (additive count). Measurements: external `proof/ALPHA48-2026-10-19/HANDOFF-MON-W1.md`. MON-CPU-FIX (A48-D10, landed in alpha.48): the live view (`deckent monitor`) holds one `MonitorSourceMemo` (engine, pure); per target and inspection composition names a generation from the viewer principal, the stat stamps of the ledger database/WAL, policy and bindings (`stampMonitorInstall`, nothing opened) and the cached config object, and recalls the worker walk's ledger part (inventory pages, read-output decisions, dispatch records), the ledger capture, pool/approval decisions and scope contexts while it holds; a change newer than one heartbeat reads through, another viewer or stamp drops every entry, failed reads are not kept and each inspection keeps only the keys it touched. Process activity, sidecars, resource traces, open workers' event tails and model availability are read every heartbeat; the Config tab only while shown; `r` starts a fresh memo. One worker walk per scope pages with one context and ledger reader. MCP, `--once`, the SDK and the terminal's `/monitor` window pass no memo (fresh reads, shared within one inspection). No snapshot field changes. Measurements: external `proof/ALPHA48-2026-10-19/HANDOFF-MON-CPU-FIX.md`. MON-NAMES (owner 2026-10-19, landed in alpha.48; first instance of "every visibility is a grantable action"): refused and failed-check scopes are counts (`scopes-denied:<n>`, `scopes-unavailable:<n>[:<CODE>]`, J2) except for a viewer whose own grants cover `monitor inspect-scope-diagnostics` over every scope and id (`delegationWithin`, as for pool hold; v13 rule `first-run-monitor-scope-diagnostics`, founding person only, never the MCP actor), who gets `scope-refused|scope-failed:<CODE>:<id>`; the one decision per target (`observeScopeDiagnostics`, engine `monitorScopeDiagnosticsAllowed`, asked only when a scope is refused or failed, recalled under the viewer/policy generation) fails closed to counts plus one nameless `scope-diagnostics-unavailable:<CODE>`. One producer for text, `--json`, MCP, the live view and the SDK; diagnostics stay `string[]`, no runtime-service field (protocol v29). PRE-34 (landed in alpha.50): the monitor's stopped counter and stopped-Runs section share one projection (`projectRunStop` over `projectHumanState`); every stopped Run states a cause from `projectStopCause` (recorded first failing line or failed tests, typed not-accepted reason, signal/interruption/cancellation, launch refusal, exit code, denied output, rolled-back delivery), and a worker whose task has bound a later attempt is `stopped`, never `checking`. The first failing line of every admitted failed task is read under the same read-output gate even beyond the shown finished workers. PRE-5 (landed in alpha.50): human units (bytes, durations, instants, USD), the unknown word and the untitled Run name come from `surfaces/core/cli-human` (`formatBytes/Duration/Clock/Decimal/Usd/Known`, `untitledWorkName`); monitor, workers, report and the policy preview use it; `--once` is the monitor summary and worker detail is `--verbose`.

- Task represents the work. `run` executes a directives-defined workload; `do` admits natural-language,
  AI-produced or structured work; `autonomous` periodically performs/monitors admitted tasks and processes.
  Mission coordinates goal-bounded cycles of run/do/autonomous, sequentially or in parallel.
  These entry/coordination semantics do not authorize separate schedulers, policy engines or state writers.
  Task/coordination identities require a new contract; no legacy identity migration or compatibility aliases.
  (Current state 2026-10-01: `run` admits a typed task graph, `run create --graph`; no directives file is read —
  `DIRECTIVES` has no match in `src/`. Clarification, owner 2026-10-01 (D1 A, Jev 948ec531): the typed task graph — graph v3
  `workInput` — is the structured directive; free text enters only through `do` → RunProposal (D15b). The 2026-09-17 wording
  above stays as decision history.)
- Task kind describes the work domain, independently of execution entry, scheduling and permission.
  Owner examples: code, routine, daily and purchase. Exact canonical IDs remain a contract decision.
  Use versioned modular definitions/profiles for personal/team/Enterprise use (team/enterprise profile rows move to the
  paid packages, owner 2026-12-11, 276; they still ship in Core today); future purchase refinements
  (internal/external, etc.) can extend the domain without multiplying execution engines. A daily preset
  may propose a schedule; the actual schedule is explicit and separately validated. Kind grants no authority.
- Owner 2026-09-22: `do` is intent → versioned, receipted RunProposal → deterministic task-graph compilation → scope/cost/effect gates → existing Run admission, with approval when required.
  It depends on command/effect-policy contracts, not Mission; planning invocation spends are budgeted. Mission AI author remains a separate extension of deterministic Mission rounds and checkpoints.
  DO-DILIM-A2 (2026-10-12, landed in alpha.31; base `da64947e`, ledger53/protocol28): RunProposal v1 reuses graph/criteria and per-task WorkClass. CLI `run propose --proposal`, SDK `proposeRun`, MCP `propose_run` share one application and existing sealed Run-create admission; source model references require a matching invocation receipt, never a new call.
  KUCUK-DUZELTMELER (2026-10-14; landed in alpha.36): proposal/approval money displays convert currency-defined minor units through shared i18n formatting. Proposal summaries separately observe planning-call spending under existing invocation inspection authority, with pinned-tariff/provider-reported evidence and explicit unknowns; worker budget semantics and sealed admission are unchanged. Registry low-risk + standing admission + matching kind binding bypass only the proposal approval gate; policy deny/require-approval remain binding. Subscription-only selected worker bindings carry `budgetSemantics: not-metered` with no money checkpoint. Unknown/mixed/API bindings retain the admission-time ceiling check against the ledger-first scope budget (configured fallback before the first account); selected profile digests and the checked budget source bind into decision input; no runtime total Run-spend ceiling is enforced. Model calls retain existing scope reservations. Proposal/Run acceptance receipts commit together in the existing Run transaction; `inspect-proposal`/SDK/MCP expose recorded/pending/accepted/rejected/parked. Same command/input replays; changed basis parks, changed input conflicts; read inspection cannot write/migrate. Author proof, review and live limits: external `proof/DO-DILIM-A2-2026-10-12/`. DO-DILIM-B natural-intent planning and contribution contract: [Brain Run planning](.deckent/docs/architecture/modules/run-planning.md); landed in alpha.31.
- Owner 2026-09-22: process work uses a versioned business-operation catalog and task kind through
  existing Run/Task/Attempt and tool invocation claim/settle/unknown recovery; no third engine.
  Mission templates add ordered steps, external waits and aggregate outcomes. Operations declare
  scope/field access, effect class, idempotency, compensation availability and cost/row/time limits.
  Irreversible writes are explicit and approval-gated; ERP company/site authority maps to deckent
  company scope. Each ERP retains its integration design behind the shared operation/governance port.
  IFS is the current target; actual access/scenario and effect boundaries need proof before mutation.
  The old deckent_style enum mixes work unit and execution semantics and is not the target ontology.
- Legacy is reference only for capabilities, learned invariants and design gaps. Implement new contracts.
  No legacy command/config/value aliases, compatibility parser or migration burden is admitted (owner correction).
  Historical source inventories are evidence, not acceptance criteria for old names or defaults. Future version
  evolution of the new product remains required; it does not imply support for the legacy format.
- Previous 500-worker/10k-task numbers were scale illustrations, not release promises or global limits.
  Initial local working scenario: approximately 6–8 parallel workers and at most 50 tasks in the admitted workload.
  Workload size, ready queue, active workers, provider/tool quotas and evaluation throughput are separate budgets;
  enterprise ceilings follow deployment resources and evidence, not those local example numbers.
- First end-to-end business integration: IFS ERP. Owner has test environments for IFS Cloud and Applications 10.
  Cloud is the preferred MCP integration candidate and is being prepared; MCP availability/authorization is not yet
  proven. Applications 10 also participates through a native connector path where MCP is unavailable/unsuitable.
  Both paths consume the same typed business operations, scope, approval, result/effect and recovery contracts.
  Native means a direct supported integration adapter, not a requirement for Go or direct database writes.
  Actual API/transport/auth and first business scenario remain to be verified against the supplied environments.
  No connector is claimed implemented. Developer dogfood remains a separate later acceptance scope.
- Core owns storage ports and security guarantees. Individual database-adapter commercial packaging remains
  an explicit distribution decision; do not infer the edition from database brand or capability alone.

### Subscription coding workers — owner 2026-09-21

Owner selected provider-restricted egress: Docker keeps `network=none`; an attempt-owned Unix
socket reaches a host CONNECT gateway with an exact provider HTTPS allowlist. The gateway rejects
non-public/local IPv4 destinations, pins the checked address and requires matching plaintext TLS
ClientHello SNI; malformed/missing SNI and ECH fail closed. TLS is not terminated. Encrypted HTTP
paths, bodies and provider-side effects are not inspected or independently authorized by this gate.

Historical (2026-09-21 Docker pilot): the native-connection adapter projected selected unexpired access material
into private container tmpfs, without host HOME, Docker socket, refresh token or credential writeback. Current
alpha.64 routes supersede that generic custody description: connected Claude/Codex CLI workers use their own login
realm without deckent reading the token; Claude Docker subscription profiles are refused before login reads or launch;
Codex Docker uses an Attempt-bounded host relay and receives only a placeholder, never the host token. Cursor retains
its distinct ephemeral auth-token projection. Provider endpoints and connection bounds are versioned catalog data.
`nativeSubscription` v1 Docker profiles retain policy, reservation, workspace, dispatch and artifact ownership;
persisted descriptors carry paths/digests, never credentials. Refresh and fleet-wide account lifecycle remain open.
**Owner amendment 2026-11-03 — alpha.63 subscription parity (author candidates; independent/release acceptance separate):** the person's own Claude/Codex CLI login runs chat, workers and Brain; deckent never reads, stores, copies or brokers the subscription token. The CLI runs its own loop in a bubblewrap login realm with only deckent MCP tools (native tools off; Claude's built-in plugins as a provenance class: path `builtin` AND source `<name>@builtin`, with unknown names recorded and noticed on completed terminal tool turns under the owner-accepted beta.1.2 [coverage limits](docs/known-limits.md); known names only suppress notices; Codex `agents.enabled=false`, `features.plugins=false`). MCP rides the realm's existing egress relay: the gateway routes a sentinel `.invalid` host to a turn-bound deckent facade and CONNECT to the provider allowlist, so no new deckent process sits next to the login. Approval, policy, sandbox, effects and audit stay in deckent's handlers on the exact project or Attempt workspace. The first chat turn and the first worker Attempt are guarded validations that persist the capability observation/F08 record; an unexpected tool surface, plugin or registry stop event stops only that turn with a typed reason (owner 2026-11-05: no pause; the next message checks again), an unrecognised CLI event becomes the turn's note, and nothing falls back to Docker or the legacy projection. Connections carry a witnessed `sourceBinding` and a ledger v74 capacity resource; global state and login files are hard-refused in every realm and subscription turns never use the host shell. Detail: [agent-turn-engine](.deckent/docs/architecture/modules/agent-turn-engine.md), [core-layers](.deckent/docs/architecture/modules/core-layers.md), [resource-quality](.deckent/docs/architecture/modules/resource-quality.md).
Beta.2 reads plan-usage v2 native observations and retained worker `cli.observation` events. Since beta.2.1, on the Claude runner, a normal or error end produces at most one `cli.observation` event in the worker's sealed log, and only when the CLI reported the facts and the run has an event sink; the Codex runner produces none, a worker cancelled before its CLI starts produces none, and no ending is promised a durable entry. Since beta.2.2 a Claude CLI model call that observed a new built-in plugin or paid extra usage writes plan-usage v2 with those facts on every ending (the native port hands them to the settlement); one that observed neither writes v1. Invocation/doctor names require per-record `inspect-content`, and worker transcripts expose only name counts (no worker-name reading surface).

Native coding authoring v2 pins the observed CLI version and discovery; [template authoring](.deckent/docs/architecture/modules/config-and-cli-help.md#coding-template-authoring) reuses governed config.
Disabled discovery is the default: Claude uses safe-mode; Codex strict-config skills keys, each proven by a
registry hidden probe at preflight; Cursor by [checkout shaping](.deckent/docs/architecture/modules/config-and-cli-help.md#coding-template-authoring) (sparse worker clone, pinned hidden paths).
Worker instructions (alpha.53): a Run snapshots the project's `.deckent/worker-instructions.md` (or `AGENTS.md`, or none) only after a person trusts that exact digest (`deckent coding instructions`), bounded, digest-bound, a no-op without a Git work target. Repository discovery is an explicit profile exception for all three providers. Only Claude's
repository mode accepts typed `disableAllHooks` settings; arbitrary settings/env/helper/path
injection and disabled-mode/settings combinations are rejected. This is not a general tool gate.
The binding's optional preflight-v1 metadata records discovery, version and required flags;
the worker probes in an empty temporary directory before credential-file publication/task start.
Mismatch is a sanitized preflight failure. Old authoring v1 is rejected; already persisted
profiles without preflight retain exact replay, without an implicit upgrade or retroactive claim.
Adapter flags and the pinned image remain the execution mechanism; no new state owner or ledger.

HARDCODE-P1-A (owner order Jev e2b81339 2026-10-02, built in the D4 night 2026-10-03; implementation `a7f2a78b` + envelope/documentation `6ba197fb`; Fable 5.1 bounded PASS 2026-10-03, landing conditions: full verify with built dist and native addon, remaining vendor lists `worker-admission.ts:24` / `worker-observation/files.ts:86` in PLAN):
`assets/native-coding/commands.json` schema 2 is the single native CLI registry asset. The strict loader
is the neutral `adapters/core/native-cli-registry` unit, re-exported by native-coding; this avoids the
native-coding → docker-supervisor → native-connection dependency cycle. Old/missing capability assets
fail with `NATIVE_CLI_REGISTRY_INVALID`. Required capabilities declare maxTurns flag/parser probe,
settings flag, prompt channel, structured-report flag/channel and model-usage evidence kind. The pure
provider vocabulary derives the accepted ids once from this versioned data asset; domain imports no
adapter. Authoring/binding/bootstrap select these capabilities, never a vendor identity table.
The compiler stamps `nativeSubscription.modelUsageEvidence`; explicit capability substitution fails
binding with the existing `WORKER_MODEL_BINDING_MISMATCH`. The gateway independently takes its bootstrap
and host-verification capability from the bound registry. Domain model verification consumes required
`evidenceCapability`; its verdict bytes stay unchanged. Host-only `model.verification` schema 2 carries
that field; recorded schema 1 events stay readable and worker protocol stays 1. Profile/Task-model reads
migrate an absent legacy capability from the shipped registry snapshot; explicit invalid fields are
refused. Model projection, evaluation producer and transition carry/bind it. Task evaluation's optional
model evidence gains the additive field without a ledger or outer protocol migration. Future registry
changes must retain those historical read semantics. The shipped session-events adapter holds missing
verified evidence; Codex reports `client-reported` evidence (alpha.54, owner Q4): the admitted model's name is accepted by criteria with that label, another name is `client-reported-mismatch` and held for a person, and a missing name stays `unverified` and is accepted by criteria as before. Cursor declares `session-start-name` evidence (alpha.52, owner K1/K2): verdicts `start-name-matched` and `provider-chosen` (catalog `selection: provider`) are accepted by criteria and shown, another model's recorded name is `substituted`, and a missing or unknown name is `unverified` and held for a human; `verified` still means per-model usage evidence only.
Author targeted proof and remaining limits: external `proof/HARDCODE-P1-A-2026-10-03/review.md`.

Worker images use the shipped schema-3 recipe: one shared base and one image per selected provider. Receipts retain
separate dated `imageVersion`/history and canonical `rN` base / `rN-provider` tags (`tagVersion`); legacy dated tags remain readable.
A witnessed person records `worker-image.consent@1` through ConfigApplication policy/approval/CAS/audit, binding principal,
scope, provider, complete registry/installer URLs, proxy, recipe digest and base ref; provider choices are a read-only projection.
The acquisition service and refresh refuse unmatched consent. A marker alone starts nothing. Both use one daemon-keyed
builder lock and durable counter under the global layout resource; retained local/global receipts floor each reservation.
Failed reservations remain consumed. Kernel custody fences builders; reconciled stale ownership is audited before takeover.
The revisioned marker publishes provider/image/receipt facts; restart fails interrupted work and reconciles its private context/labelled probes.
Runtime uses immutable imageIds; old images/tags remain untouched. Initial registry/pool/proposal writes, ready-card wiring and real Docker acceptance are separate.

Native authoring v2 also accepts mutually exclusive raw prompt or structured composition-v1.
A packaged versioned common core plus explicitly selected persona/skills/context and task/scope/
acceptance compile deterministically; no catalog discovery or new routing/admission owner is added.
Content is bounded task data, never credential storage. Optional prompt-delivery-v1 metadata binds
the rendered content, selected-part identifiers/versions/hashes and original argv. Resolution and
worker bootstrap reject integrity mismatches. Claude receives the core through system-prompt;
Codex through a private tmpfs instructions file with project-document loading disabled; Cursor
receives core and task inline. These are delivery capabilities, not complete discovery suppression.
Existing raw prepared profiles remain unchanged. The worker substitutes placeholders internally
and emits a sanitized spawn receipt into existing Attempt output. It proves process input handoff,
not provider acknowledgement, model compliance or acceptance. Persona grants no policy authority.

Since beta.2.1 (PRs #155 and #158), newly composed worker instructions use `deckent-worker-core@6`.
The [worker tool contract](.deckent/docs/architecture/modules/agent-tools.md#native-worker-tool-bridge)
records the instruction, replay budget and separate read-result limit.

Gateway shutdown/deadline closes sockets; a lost host gateway cannot be reconstructed from a receipt
to grant new access. Existing Docker custody still supports observation, cancellation and output
recovery without credentials; replay never reauthenticates a recorded dispatch. Native raw output
is suppressed in favor of a bounded exit/error summary; Claude and Codex events are normalized,
and so are Cursor streams (alpha.52 CURSOR-ISCI: derived turns, tokens, duration, tool calls, real `session.ended`, `final-text-json` report; cost null) (B09-1/B09-3, "Local worker observation" below; Codex not yet against a recorded live run). A projected-credential Docker worker can read its own access material; a Codex relay worker can use
the allowed provider routes without seeing the token. Neither establishes within-worker account-use isolation or
comprehensive external-effect interception.

Historical phase-1 plan (2026-09-21) integrated Codex/Claude/Cursor headless coding executors inside Docker using
subscription authority, first one verified path then parallel heterogeneous workers. deckent owns no
proprietary model: it owns task admission, scheduling, policy, custody and acceptance. Native executor
semantics stay behind versioned adapters; model/persona/skill bindings are configuration, not grants.
Credential custody, sandbox confinement, cancellation and outputs must be demonstrated before activation;
existing host login does not prove container support. Missing simulated API cost never blocks a
subscription job; actual access/quota limits remain enforced. Local inference and other API/provider
paths follow in phase 2; existing serving runtimes are preferred to writing a custom serving engine.

Historical owner sequencing (2026-09-21; pilot scope, superseded for connected CLI routes by alpha.63/64 above): the first isolated coding-worker profile runs
native unattended/full-access inside its assigned sandbox, without per-tool human prompts.
Provider-specific flags are adapter-owned and version-verified; the mode is versioned profile data.
A complete deckent tool catalog or native-to-deckent approval bridge is NOT a prerequisite for this
coding dogfood pilot. Use the executor's own file/shell/test tools; observe bounded native events,
exit, artifacts and cancellation without claiming exhaustive interception of every effect.
The pilot covers assigned workspace edits/tests and controlled patch delivery. It does not grant
host full access, Docker socket access, production/ERP credentials or unrestricted host HOME mounts.
The provider connection/authentication boundary is implemented in the restricted gateway and
ephemeral credential projection described above; refresh and account lifecycle remain open.
Permission bypass alone does not establish secret isolation or working network access.
Runtime custody, capacity, cancellation and honest outcome handling remain mandatory. General tool
mediation and per-action approvals stay in product scope and will be designed from dogfood evidence;
privileged external business effects are outside this pilot. Standing grants and action-specific approval
remain distinct in the target policy model. The historical pilot claimed no approval bridge or automatic native callback.
Current connected CLI workers compose deckent tool/decision ports and exact Attempt-bound witnessed cards; cards offer
one-time decisions only. This does not establish interception of every native external effect or real-account acceptance.
Keep executor integration behind a versioned boundary usable from a future measured Go supervisor;
Go adoption is not decided by this sequencing change.

An authorized human may approve their own requested operation in solo or enterprise installations,
subject to explicit organizational separation-of-duties restrictions. Without the relevant authority,
they wait for an authorized decider. Expiry closes the approval request without permitting execution;
the Task remains held for explicit renewal under current policy, not an automatic repeated request.
Task-admission human approval is implemented as described in “Task approval, live sessions and
isolated delivery” below. The connected native-worker deckent tool bridge is composed; general external-effect
interception and real-account/assembled-release acceptance are not established.
The bounded native coding connection is wired; full agentic acceptance, active-model admission,
refresh, usage and dogfood closure remain open.

### Product data layout — owner 2026-09-17

- Legacy project-local development/dogfood and customer installations use one project/installation `.deckent` root for
  brain/memory, tasks/runs, locks, approvals, audit, artifacts and ERP state; source code and external host configuration stay outside it.
- **Owner amendment 2026-11-02 — alpha.62 D1–D4 (author implementation; independent/release acceptance separate):** one explicitly registered, verified installation identity serves isolated project scopes, policy, ledger, runtime and audit. Bare-terminal entry offers a TR/EN path/scope/connection/cost/write-root card; declining or EOF creates no durable state. Config v6 and profile v3 project a revocable model-use lease from registry v2; source-owner and target project/scope/actor, policy, binding and active status are rechecked per use. OAuth owner scope remains; tokens are not copied. API budget templates create separate empty accounts through provider-spend; existing balances remain and subscription/local profiles have no monetary gate. Legacy config v3–v5, profiles v1/v2 and inventory v1 stay readable. Attachment publication/relocation use the existing installation journal. Shared backup v3 omits source physical identity and global config; full target purge revokes inventory and lease after reference removal. Restore preserves revocation until witnessed fresh-preview reauthorization; source unregister requires detached dependencies and retains recovery metadata. A surviving old path prevents clone relocation. Default-layout restores remain portable; historical backup locations reconcile only the exact authority IDs with current inventory. A freshly confirmed uninstall can replace an earlier hold only after authenticating its retained plan/person and entire empty effect store; started or unreadable effects stay held. Source backup remains available; destructive removal requires unregister. Setup language remains a global preference with project precedence. No claim of hosted, cross-platform or owner acceptance follows from this author implementation.
- One versioned path registry/resolver derives logical resource locations from validated config and scope;
  modules never assemble their own root, sibling `.brain`, `.tasks`, or arbitrary temporary directory.
  Root relocation is configuration, not per-consumer branching. Persist resource IDs/relative references;
  active operations keep a resolved layout revision so config changes cannot split one run across roots.
- Terminal/Desktop and other surface-local cache/session/scratch use declared platform-local runtime/temp
  locations with scope, permissions, owner and retention. Durable jobs/decisions never rely on temporary files.
  Actual locations are inspectable from the shared CLI/SDK path-query contract (no MCP path tool yet); no surface-specific truth.
  The agent's scratch area is the layout resource `scratch` (`state/scratch`, registry v4): `<owner>/<session>` where owner =
  sha256(scope, principal issuer+subject) and session = sha256(conversation id | turn id), 32 hex each (no identity text in paths);
  directories 0700 created one component at a time from a descriptor, never through a link; files written by `scratch_write` 0600.
  Inspectable by path-query (`deckent paths` and the SDK `inspectProductLayout` list `scratch`).
- Remote database/blob storage remains supported: `.deckent` contains configuration references, manifests and
  inspectable logical locations, not secret plaintext or an unsolicited mirror of every remote ERP record.
  External systems of record remain external. Workspace/worktree allocation is a separate managed resource.
- FOUNDATION defines the layout; CONTRACT versions resolver and inspection; STORE/ISOLATION implement/test
  relocation, containment, symlink rejection, concurrent locks, crash cleanup and secret permissions. Existing
  legacy stores/keys are not moved/deleted. Current BRAIN_HOME/global-scope behavior is not target completion.

- **Kalıcı kimlik (ID-1/1B/1C/1D, batch 36):** `installation-files` adapter’ı `installationId` ve `projectId` kayıtlarını mevcut layout kaynaklarında kilit + atomik dosya yazımıyla yayımlar; ledger migration’ı değildir. `read`/inspect/follow kimlik, dizin veya kilit yaratmaz; kayıp/bozuk tutulmuş kayıt yeni kimlikle iyileştirilmez. Etkileşimli terminal `ensureConfiguredTerminalIdentity` üzerinden mevcut principal/scope/policy write-admission yolunu kullanır; kimlik yetki vermez. Taşıma/kopya uyuşmazlığı açık `deckent init identity --keep/--new` seçimine gider. CLI dağıtıcısı bu durdurmayı kuruluma bağlı her komuttan önce uygular; kurulumu kendisi yükleyen/kurtaran ve kimliği kendisi denetleyen komutlar (`init`, `config`: katalogda `installation: 'owned'`) ile kurulum gerektirmeyen komutlar (`policy vocabulary`: `independent`) bunu komut kataloğunda bildirir; `init` apply/resume/policy her etkiden önce yapılandırılmış layout’taki (özel `installationIdentity` kaynağı dahil) kurulum kimliğini ön kontrolün aynı denetimiyle okur; config yayımlayan bekleyen bir işlemde (apply/resume) yapılandırma yerleşmemiştir, bu yüzden recovery hedef layout’un kimliğini journal callback’i içinde yayından önce okur; config yayımlamayan bekleyen işlem (policy şablonu) yapılandırmayı yerleşik bırakır ve yapılandırılmış kimlik `loadConfig` `pendingBootstrap: 'config-settled'` ile yalnız gözlemle (heal, yazma, kilit yok) okunur, diğer journal çitleri değişmez; apply/resume’da geçersiz mevcut config layout çözmez ve üzerine yayın yapılamaz (tipli `INSTALLATION_PUBLICATION_CONFLICT`); ret tipli `INSTALLATION_IDENTITY_RELOCATED` kalır. O7 panel bağlamı bu güvenilir üreticiyi tüketir; kullanıcıdan gelen etiket kimlik kanıtı değildir.
- **Makine bağı yeteneği (VERIFY-ENV, 2026-10-06):** Makine bağı yeteneği yoksa (Linux'ta geçerli `/etc/machine-id` yok, örn. Docker konteyneri) kimlik bağsız v1 yazılır ve taşınma/kopya tespiti kapalıdır; bu düşüş `deckent doctor` çıktısında ve `--json` `installationBinding.capability` alanında görünür (kimlik/yetki davranışı değişmez). Yetenek denetimi proje dizinine karşı yapılır.
- **Kurulum bağı v2 (IDENTITY-BINDING-V2, owner 2026-10-06, `wave/2`):** kaynak sırası yapılandırılmış `installation.machineIdentity.source` (mutlak yol, bozuksa tipli `INSTALLATION_IDENTITY_SOURCE_INVALID`, daha zayıfa düşülmez) → platform (`/etc/machine-id`, IOPlatformUUID) → zayıf bağ (canonicalRoot + device + inode). Platform makine bağı alpha.6 v1 şekliyle yazılır (rollback güvenli); v2 (`binding.schemaVersion: 2`, `strength` machine|weak, `source` configured|platform|location) yalnız configured ve weak bağlar içindir. Karşılaştırmanın tek sahibi engine `assessInstallationBinding`: makine kaydı + yalnız zayıf yakalama = RELOCATED; `installation.requireMachineBinding` (varsayılan false) true iken makine kanıtı yoksa kuruluma bağlı yazmalar tipli `INSTALLATION_IDENTITY_MACHINE_BINDING_REQUIRED` ile reddedilir. Kimlik yazma kabulü (Astra 2382 P1-3): `init policy --apply` ve `init apply/resume`, kimlik yazma kurallarını (configured kaynak, relocation, `requireMachineBinding`) `InstallationIdentityStore.admitWrite()` ile ilk kalıcı etkiden (journal, policy, bindings, config, ledger) önce salt okuma olarak uygular; apply/resume journal kilidi altında hedeflerden önce yeniden uygular; ret durumunda dosya veya journal yazılmaz. ID-1D korunur: read yolu yalnız gözler (`pendingWrite`), yükseltme yazma yolunda kilit altında olur. Yukarıdaki VERIFY-ENV "bağsız v1" düşüşü artık zayıf bağa yükselir. Rollback: weak/configured kayıtlar alpha.6'da INVALID okunur ([owner-decisions](.deckent/docs/decisions/owner-decisions.md) canlı geçiş notu); ayrıntı [platform-and-layers](.deckent/docs/architecture/modules/platform-and-layers.md). Owner 2026-11-12 (78/81), IDENTITY-BINDING-V3 okuyucu-önce değişikliği: beta.2 = R, beta.2.1 = R+1. R, alt `binding.schemaVersion: 3` kaydını okur: yalnız machine gücü, v2 alanları + sıkı ve sınırlı `filesystemIdentity: { kind, value }`; dış v2 ve realm-sealed dış v3 anlamları değişmez. v3 eşleşmesi machineDigest + canonicalRoot + inode + aynı dosya sistemi kimliği türü/değeridir; device yalnız bilgidir. Eksik/farklı üretici veya zayıf yakalama RELOCATED verir; v1/v2/zayıf kurallar değişmez. Linux üreticisi mevcut native modülde tek fstatfs gözlemidir; yalnız registry verisinde kanıtlı ext4 (UUID türevi fsid), diğer platform/türler ve alt-dizin bind mount desteklenmez; başka yerdeki tam-kök alias aynı dosya sistemi sayılır. R hiçbir v3 bağı yazmaz: yeni/güçlendirilen/yeniden bağlanan kayıtlar v1/v2 kalır; eşleşen v3 okunur ve yeniden yazılmaz. v3 üzerinde --keep/--new veya bağı değiştirecek yol INSTALLATION_IDENTITY_NEWER_BINDING ile durur; kişi yeni sürümü kullanır veya eski kaydı yedekten geri yükler. F1 beta.2'de sürer; R+1 yazarı beta.2.1 ile yayımlandı (aşağıdaki v3 yazıcısı). Doctor dosya sistemi kimliğinin kullanılabilir türünü veya yokluk nedenini EN/TR ve JSON ile gösterir; kimlik değerini göstermez. Owner 2026-11-12 (79/88/92/94): beta.2 `init identity --keep` device-only onarımı herkese açar; moved için terminal tanığı veya dosyada açık `installation/rebind/moved` kuralı gerekir, sınıf yazıcı kilidinde tekrar hesaplanır; `--new` açık, kayıt biçimi aynı, kurum politikası kişi ve açık onarım yolunu daraltamaz. Beta.2 bağlantı okuyucusu (owner 78/81/96/104, r7) attachment v2/L2 ve lineage içerebilen registration v3 okur; L2 kök+inode+dosya sistemi tür/değerini aygıta düşmeden karşılaştırır, v3 için ham boyut cap+884+51·floor(cap/600) ve lineage/unregistered çıkarılmış, durumları active sayılmış, en çok 20 basamaklı device değerleri 0 yapılmış N(R) boyutu cap ile sınırlıdır; eski üreticiler L1/v1/v2 kalır, yeni kayıtta yazma PROJECT_ATTACHMENT_NEWER_RECORD ile ilk etkiden önce çitlenir; ilk oturum hazırlığı bu çiti korur, gerçek yayına bağlanmış ilk oturum referans yazıcısı hem gelen hem saklı attachment v2 için ikinci sınırdır; yalnız mevcut korumalar altında revoke/detach ve tüm girdiler iptalken unregister ham kayıt sırası/diğer baytlar korunarak 104 alanlarını değiştirir (N değişmez); kaynakta lineage bulunan v3 için uyuşmayan etkin proje sayımı saftır ve ATT-D doctor satırı kaynakta yüzeye bağlıdır; birleştirilmiş sürümün kabulü release yürüyüşündedir.

- **Kurulum bağı v3 yazıcısı (beta.2.1, 2026-12-02):** Makine bağı ve doğrulanmış dosya sistemi kimliği birlikte varsa ilk yayın v3 kullanır. Mevcut uyumlu bağı yükselten kapsam yazısı aynı kişi, kapsam ve şirket için olumlu yazma kararından sonra kimlik kilidinde ilerler. İlk eski kayıt `identity.pre-v3.json` olarak birebir saklanır. Yedek iki dosyayı da kapsar. Daha eski bir okuyucu için yönetilen geri yükleme, yetki ve iki özeti doğrular, aynı kurulum kimliğini arar ve eski baytları kilit altında geri koyar. Kayıtlı kaynakta sıra önce kayıt kilidi, sonra kimlik kilididir. İki dosya değişecekse kayıt ilk yayımlanır. Aygıt değişiminden yarım kalan yazıyı sonraki yetkili çağrı yeni kanıtla tamamlar veya yalnız kaydı önceki konuma döndürür. Tanıklı gerçek taşıma aynı kurulum kimliğini korur. beta.2.1'de kayıt v3 üzerinde mevcut bağlama komutu çalışır. Protokol v31 ve ledger v75 korunur. Kurulu sürüm yürüyüşü ve bağımsız kabul ayrı teslimlerdir.

### Product backup and restore — BACKUP-COMMAND (alpha.18 `94a8d089`, fixes in alpha.20 `cfe6d2e4`)

- `BackupApplication` owns one v1 typed create/verify/restore contract (`BackupCommand`, `BackupResult`), shared by the CLI and SDK;
  adapters implement storage, online SQLite backup, encryption and portable audit. Passphrases are a separate credential argument,
  absent from commands, policy decisions, receipts and errors. No MCP/model passphrase input is exposed.
- Sets contain a read-only-source SQLite online snapshot, `ledger.fingerprint.json` (integrity, schema version, ordered table counts/digests),
  a bounded gzip JSON archive of logical config/installation/project identity/policy/bindings/audit/artifact resources, encrypted
  `authority.key.enc` and `MANIFEST.sha256`. State v2 (S1 D1, 2026-10-09) archives the authored project and global configuration layers
  apart, without resolving secret references; v1 (alpha.18, one merged document) stays readable and its project-forbidden sections (those a
  registered `validateLayers` refuses in a project layer, e.g. `secrets`) move to the global layer. Restore publishes the project layer as
  the project config and only fills archived global sections the per-user global config lacks (present ones are kept and reported as
  `globalConfig.kept`; an unreadable file is kept as `.damaged-<uuid>`). Astra 2475: before any write restore computes the target's effective
  config (that global layer under the restored project layer); a pair the loader would refuse is `BACKUP_TARGET_CONFIG_CONFLICT {path, section}`,
  and when it names another `approvals.keyFile` the project layer pins the set's key name (`/approvals/keyFile` in `changedPaths`); the hold
  is removed only after the key that name opens has the set's key id. The ledger snapshot uses the rollback journal and every set ledger
  read is immutable, so no `-wal/-shm` appears in a set. Worker clones, provider login caches and secret-store credentials are excluded.
  Files are 0600 and created directories 0700; an existing directory restore writes into must be this user's and not group/other-writable
  (the policy/artifact/installation-file rule), checked before staging as `BACKUP_DIRECTORY_UNSAFE {path}` with `chmod 700`; links refused.
- Envelope v1 uses async scrypt (N=65536,r=8,p=1) + AES-256-GCM with fresh salt/nonce; AAD binds all payload hashes. Verification checks
  manifest, authenticated key, ledger fingerprint and archive bounds. Regenerating SHA hashes alone cannot authenticate modified contents.
- Whole-installation `backup/create|verify|restore` requires an all-scopes policy grant for the verified principal. Template v8 adds the
  installing owner's grant; `init policy --upgrade` uses the existing add-only plan/conflict rules. Existing denies remain effective.
- Each admitted operation first persists a sealed, immutable `backup-operation` audit receipt (principal/scope/policy, resource/path digests,
  operation id/phase); successful outcomes bind the ledger digest. These portable one-record streams reuse the existing audit seal and
  live under `audit/backup-operations`; restore receipts stay beside the set in `.deckent-backup-audit`, outside replaced state.
  They are separate from ledger audit pagination. Missing outcome means unknown; failed intent persistence admits no effect.
  Pre-authority parsing or total-loss authentication failures cannot produce a sealed policy receipt without a usable key/policy; they
  fail closed before storage effects. This bootstrap audit limit is explicit, not an accepted exception to the product audit target.
- Restore authenticates the entire set before publishing target state, requires an empty target or exact target confirmation, rejects a
  present service socket and acquires the service's same kernel ledger custody until publication finishes. Old resources/ledger sidecars
  are preserved as `.damaged-<uuid>`; the ledger lock inode stays. Relocation rewrites internal config paths, preserves installationId,
  reports the existing identity check and leaves `init identity --keep` to the operator. Scheduling resets to off. Publication spans
  several files: `BACKUP_RESTORE_INCOMPLETE` records uncertainty and retains the stage (`<target>/.deckent/.backup-restore-<uuid>`, 0700,
  never the decrypted key: it is decrypted at publication next to its final name) and damaged copies after partial
  publication. A confirmed target with a different retained installationId is refused. No cross-file atomicity claim. Astra 2471:
  a durable, fsync'd `.deckent/restore-hold.json` precedes the first replacement and is removed only after the last; config admission
  (`inspectInstallationBootstrap`, before the config cache) refuses it as `BACKUP_RESTORE_HOLD`, so service start and every configured
  command stay closed after a failure or process loss; only restore (`restoreHold: 'admit'`) proceeds and, while held, may fall back to
  the authenticated set's policy. Same-root restore keeps the current resource map: config and publication use one target layout (R2).
  A damaged existing policy is `BACKUP_POLICY_UNREADABLE {path, reason}` (move it aside, rerun restore); it never falls back silently.
  A successful restore removes earlier interrupted stages (also alpha.18's project-root location) and pending hold/key files; doctor lists
  them and shows an installation directory mode open to group/other. Evidence: external `proof/BACKUP-FIXES-2026-10-09/`.
- Config `backup.schedule` selects off/daily/before-upgrade; retention selects 3/7/14/30 sets. The service uses its configured scope and
  its verified hosting OS principal, the same policy and `BACKUP_PASSPHRASE` from the selected secret store. Daily due state survives
  restart in the set names (the minute check reads names only; sets are verified when one is due); before-upgrade runs under service custody before schema migration. Stop waits in-flight work.
  The shared schedule event reaches SDK observers and `runtime serve` (localized text/JSON, sanitized failure codes).
  Only authenticated scheduled sets are pruned after a new complete set exists; other names, and a set that no longer verifies (daily: event `skipped`, kept, not a blocker; before-upgrade: stops the migration), are kept. Missing pre-upgrade credential
  blocks migration. KMS remains future adapter work. Linux native custody is the verified restore platform; other hosts refuse unsupported custody.
- Evidence: external `proof/BACKUP-COMMAND-2026-10-08/`; author checks, independent review, packaged acceptance and DOGFOOD admission remain separate.

### Deterministic storage and customer data access

- Product-state operations (Run, Attempt, Approval, reservations, receipts) are typed domain operations.
  LLMs neither generate their queries nor choose transactions, credentials, database routing or retry policy.
- Keep execution state, memory records, vector search, audit/events and artifact storage as separate ports.
  An index may be rebuilt from canonical records; it is not an independent approval or Run-state authority.
- **Artifact yayını (ARTIFACT-RACE, PR #7):** içerik-adresli dosya `link` ile yerine koymadan yayımlanır; `EEXIST` mevcut digest inode’unu korur ve kazanan içerik doğrulanır. Read/put, yalnız aynı dizindeki `.staging.` önekli regular adın aynı `dev`/`ino` olduğunu denetleyip linki kaldırabilir; ardından sıkı `nlink=1`, uid, mode 0600, no-follow, uzunluk/digest kontrolleri sürer. Yayıncının link→unlink arasında ölümü sonraki read/put ile uzlaştırılır. **Read fiziksel olarak salt okunur değildir:** staging temizliği yan etkidir; read cleanup için dizin fsync garantisi yoktur, gerçek read-only filesystem’de ret yayılır. Önek sahiplik kanıtı değildir; yönetilen dizin/aynı uid trusted-host sınırı sürer, saldırgan aynı uid izolasyonu veya tarama kapasitesi iddia edilmez.
- Resolve installed storage modules from schema-validated effective config and a capability registry once per
  configuration generation. JSON/YAML, if supported, are parsers into the same schema and precedence chain.
  IDENTITY.md is descriptive context, not connection, permission or infrastructure-selection authority.
  Config contains secret references, not credentials. Active operations retain their resolved binding/revision. **SEC-3 (alpha.48, F33):** `$DECK:NAME` resolves from the installation (global) layer only: the project layer (`.deckent/config.json`, another person's commit) refuses an exact reference in any field before any resolver read (`SECRET_REFERENCE_PROJECT_LAYER`, path = top-level field, no name or value), as project MCP files already do; host-leaving values (`execution.git.deliveryIdentity`) refuse one in every layer (`SECRET_REFERENCE_LEAVES_HOST`); a section's `secretReferences: 'allow'` therefore means installation layer only.
- **Provider key custody (alpha.56 U1):** before a key is entered the witnessed composition checks the store and retries an absent
  encrypted-store default through the governed switch (audited). The key card names the project; a `card`-sourced project grant goes only through
  the identity-profile/terminal gate; a refused grant keeps the stored key and returns its typed partial result (team: the admin command).
- **SECRET-HELPER (2026-10-10; landed in alpha.25):** `createSecretHelperFactory` on `deckent/extensions` registers a read-only/non-enumerable
  SecretStore v1 backend before composition seals. Trusted distribution code pins non-secret absolute executable/cwd, argv and bounds;
  `secrets.store` selects only its registered id. Every lookup requires the owning application's current typed authorization decision before
  spawn; registration grants nothing and adds no policy default. stdin carries only `NAME\n`; single-line UTF-8 stdout supplies the value,
  empty means absent, with no cache/fallback. Empty child env, no shell, combined stdout/stderr byte bound, authorization-inclusive deadline
  and one factory-wide active lookup; POSIX process-group SIGKILL/pipe cleanup on completion or refusal, native Windows pre-spawn refusal.
  Helper output/raw cause never enters adapter errors, logs/audit; existing config secret provenance and surface projection stay responsible
  for authorized values. Health executes no helper and reports availability unproven. Existing switch refuses moving entries into a read-only
  target and cannot prove external names for env references. Trusted install/code ownership, group-escape risk and v1 caller-cancellation limits
  are explicit in [secret-helpers](docs/secret-helpers.md); external proof `SECRET-HELPER-2026-10-10` is author verification, not independent/live acceptance.
- Each port selects its admitted adapter (SQLite, PostgreSQL, MongoDB or another implementation). Dialect and
  driver differences remain inside adapters; domain/engine contain no scattered `if dbstack` query branches.
  Package selection and capabilities are data; unsupported guarantees fail with a typed explanation.
- SQL values use bound parameters. Identifiers/operators/order fields come from validated schemas/allowlists,
  not value placeholders or string interpolation. Document queries use validated typed filters; no arbitrary
  operator, JavaScript expression or unvalidated aggregation is accepted from a model/user.
- Customer business-data requests may use an LLM to propose intent or a constrained query plan. Deterministic
  code validates schema, principal/scope, field access, operation permissions, cost/row/time limits and required
  approval, then compiles the plan through the connector. Prefer domain operations for writes; raw-query tools,
  if admitted, are separate privileged capabilities, never the internal state-store path.
- Adapter manifests declare actual transaction/isolation, conditional-update, ordering, pagination, streaming
  and cancellation capabilities. Probe deployment prerequisites; selecting MongoDB does not prove transaction
  support, and PostgreSQL isolation levels are not interchangeable with SQLite locking.
- Bound connection pools, write queues, in-flight requests and result sizes. Parallelize independent operations
  within resource/scope limits; serialize conflicts at the relevant resource or aggregate. SQLite contention,
  serialization conflicts and network failures have explicit typed handling, not one generic retry loop. Ledger opens, the service's anchor connection and companion re-observation (R6): [platform module note](.deckent/docs/architecture/modules/platform-and-layers.md#sqlite-ledger-concurrency-r6).
- Retry only classified safe operations with bounded attempts/deadlines and idempotency or conditional writes.
  An unknown commit outcome requires reconciliation; retries do not repeat untracked external side effects.
  Admission accounts for query/deadline budgets; cancellation requests do not prove a remote write was undone.
- A state transition and its outbox record share a transaction where required. Cross-store changes use explicit
  durable coordination/reconciliation, never pretend atomicity. Scope applies to queries, caches, vector filters,
  artifacts and logs; customer RLS is an additional enforcement mechanism, not the whole boundary.

### Workspace, sandbox and effect isolation

- A Git worktree separates working trees/indexes; it shares repository metadata/objects and is not a security
  sandbox. Workspace projection (worktree, independent snapshot/copy, direct workspace) and execution realm
  (host process, container, VM or remote) are separate resolved axes of one execution posture.
- The resolved posture binds attempt identity, owner generation, base revision, resource capabilities,
  filesystem mounts, network policy, secret access, CPU/RAM/PID/disk/time budgets and effect/landing policy.
  Direct execution remains explicit and policy-admitted; unavailable isolation never silently becomes direct.
- Untrusted workers do not receive writable main-workspace or shared Git administrative paths. A trusted
  workspace broker materializes the permitted view and mediates Git mutations; snapshots/copies are used where
  shared metadata would violate the threat model. Read-only source and bounded outputs are independent choices.
- Separate attempt workspace, temporary files, caches, credentials and scoped data. Containers are adapters,
  not proof of isolation: mounts, privileges, network and secret exposure must be verified in each environment.
- Resource/side-effect conflicts (same branch, file, CRM record or deployment) are scheduled explicitly beyond
  the task dependency DAG. Staged outputs bind to the tested base and artifact digest. Verify before landing;
  serialize/fence the landing, detect a changed base, and revalidate the integration result before acceptance.
- Cancel, crash and disconnect preserve evidence and uncertain effects. Stop only owned processes/resources;
  cleanup has retention and ownership rules. Discarding a worktree cannot undo an external API/DB operation.
  Those effects need idempotency, reconciliation or an explicitly supported compensation action.
- bwrap: yalnız ürün durumu tutan dizin boş salt-okunur tmpfs olur (`BubblewrapView.emptiedDirectories`), içerik ve giriş adları görünmez; karma dizin giriş-başı maskede kalır, layout kökü hiç emptied olmaz; ayrıntı [shell-realms](.deckent/docs/architecture/modules/shell-realms.md).
- W3-SANDBOX (owner 2026-10-09): sandbox hard floor is independent of call approval. Product authority/configuration stays read-only in both providers; Landlock seccomp also refuses chmod/chown families. Full-access shell requires an open sandbox and refuses host fallback/explicit host. The shared credential registry and host runtime/socket masks apply before execution; details and remaining mask bounds in [shell-realms](.deckent/docs/architecture/modules/shell-realms.md). S6 SECRET-GATE (owner 2026-10-14; landed in alpha.39): before any container, connection or dispatch claim the worker's prepared tree is scanned against the same credential floor (`CREDENTIAL_WORKSPACE_DENY`), configured secret values and the redaction table's `gate` rows; a hit or an exhausted bound is a permanent typed `launch-refused` (`WORKER_TREE_SECRET_REFUSED`/`WORKER_TREE_SCAN_INCOMPLETE`; R2: scans are admitted per process, identical in-flight dependency-bind scans are shared, and a load-dependent `time` bound is first the transient `WORKER_TREE_SCAN_DEFERRED`, at most `maxTimeRefusals` per Attempt) with a `worker-tree-refused` audit record (paths and rule ids, never values); details in [record-redaction](.deckent/docs/architecture/modules/record-redaction-and-safe-approval.md#s6-pre-dispatch-worker-tree-secret-gate--landed-in-alpha39-2026-10-14).
- HOME-walk ancestor priority (landed in alpha.29 with the M5 binding wave, fix `446eb0f5`, host 23/23 with real bubblewrap): directories on the path from HOME to each skip root are listed before other directories so a crowded HOME cannot exhaust the 20000-entry budget and refuse the shell; the budget is not raised, oversized non-ancestor subtrees are still hidden whole and an unreadable ancestor still refuses.
- Proof covers sibling/main-workspace access, symlink/path escape, shared metadata, secrets/network, concurrent
  landing, stale ownership, cancel/restart and partial effects on the supported platform/realm matrix.

### Modules, protocol and version compatibility

- Module manifests identify version, public API/port versions, dependencies, required capabilities, config schema,
  migrations, distribution and provenance. Composition validates the graph before activation; no core deep imports.
  Optional modules load only when selected. An enabled security module failing cannot silently disable enforcement.
- Resolve and record a reproducible module/config generation; drain affected work before incompatible changes.
  A dependency version range is checked at install/admission; it is not permission to update active work silently.
- Version packages, wire protocols, config/data schemas and native ABI independently. Breaking public contracts
  require an explicit compatibility/migration policy; protocol handshake rejects unsupported capability versions.
  TS/Go messages derive from a shared schema; compatibility tests cover supported old/new client/daemon/worker pairs.
- **Unreleased versions change in place (owner 2026-09-26, Jev f4c8bc32).** A protocol, schema or config version that was never pushed and
  is run by no installed service may be amended in place; once pushed or run by an installed service, a change needs a version bump.
  Recorded amendment: runtime protocol v14 gained the `approval.settled` outcome `unsettled` and the `tool.output` producer before v14
  was pushed (2026-09-26, `5fa0812`). From `5fa0812` on, v14 is released: further changes bump. v15 was introduced 2026-09-27 (T-L5 `@file`) as the single v15 package
  (owner 2026-09-27); it is unreleased until pushed, and the remaining v15 items add to it without another bump. v15 was pushed (released). v16 was
  introduced 2026-09-28 (OPEN-REASONING-FILE, owner) as the single v16 package: `chatTurn` gains the optional `reasoning`; it is
  unreleased until pushed, and further v16 items add to it without another bump. SCR-A adds to v16: `chatTurn.sessionId?` and the
  operations `inspectScratch` / `clearScratch` (`{ schemaVersion: 1, scopeId, sessionId }`, delivery required, current version only;
  the peer is the owner — scope membership read/write, no further grant). `inspectScratch` → path, exists, bytes, files newest first
  (≤ 200, bounded to the delivery), limits; `clearScratch` empties the area and keeps its directory (a shell's TMPDIR stays valid).
  v17 was introduced 2026-09-29 (MODES-3) as the single v17 package: permission-mode names `standart | full-auto | full-access`, view
  `askEdits`/`fullAccess`, command `askEdits?`, `chatTurn.fullAccess?: true`; lifecycle window [17,16]. The owner-approved v17 items
  (question cards, Agent OS catalog, card standing scopes) add to it without a further bump until it is pushed. With it: bindings v3;
  audit event schema 1 (additive kinds `full-access-turn`, `full-access-call`, `tracked-files-changed`, summary `fetch`; old mode names stay readable); ledger
  unchanged. v17 was pushed with `7fbe476c` (released; further changes bump). v21 (T2 wave/tui-2, 2026-10-07; released with alpha.10): the strict permission-mode view
  gains `fullAuto` (a v20 client would reject it), so the single v21 package bumps once; lifecycle window [21,20]; later T2 items add to it until pushed
  (T2-FOLLOWUP: `setPermissionMode` `session` for session-only full access with audit kind `permission-mode-session`; `decideApproval`
  `approverNote: true`, sealed as decision `schemaVersion: 3` (other decisions stay v2; an earlier build refuses only v3 with `APPROVAL_INTEGRITY`), the turn gives that reason to the model; `approval.requested` `undo`, shell `posture`, the card fields `call` and the cut facts `previewCut` — Astra 2431).
  v21 was pushed with alpha.10 (released). v22 (T3 `wave/tui-3`, 2026-10-07; released with alpha.11, PR #42): approval records whose subject is `config-change` reach
  clients (list/inspect/decide); a v21 client still has them hidden (`approvalSubjectsHiddenFromProtocol`). Lifecycle window [22,21]. No other T3
  wire field (MCP trust and proposal windows reuse `approval.requested`; read-tool `diagnostic` stays in the service).
  v23 (T4 MODEL-SWITCH) was pushed with alpha.14. v24 (SECRET-STORE-SWITCH, owner 2026-10-08, alpha.15): one operation `switchSecretStore`;
  lifecycle window [24,23] (a v22 service is outside; a v23 client cannot reach the switch). W2-SECRETS adds optional `confirmEnvMissing` to the switch command. When leaving env, config `$DECK:` names that resolve from env but are absent from target name metadata require this explicit confirmation; the check runs inside custody, before audit/publication, and never reads values. CLI asks yes/no on a TTY (also with `--to`); scripts use `--confirm-env-missing`; doctor exposes the same per-target names and explicit probe failures. A non-enumerable target cannot prove presence and is refused when env references exist. Secret set/delete and the switch share one installation-wide custody section (Astra 2456 P1-1); a contended change is `SECRET_STORE_BUSY`, a change prepared on a store that a switch replaced is `SECRET_STORE_CHANGED` (no wire field changes). v25 (SPEND-SETTLEMENT, released with alpha.16, PRs #47/#48, 2026-10-08): bounded `manageProviderSpend` (reconcile, budget revision, stage 1 `budget-create`); lifecycle window [25,24]. T4-B adds no operation (`models.connect` runs in the CLI/SDK/MCP/terminal process). Stage 1 widened one input inside the unreleased 25: the account query also takes `{scopeId, current: true}`. Alpha.17 (PRICING) adds no protocol change.
  v18 was introduced 2026-09-29 (SECRET-WRITE, lead decision under this rule) as the single v18 package: the control operations
  `setSecret` / `deleteSecret`; lifecycle window [18,17]; every other v17 operation is unchanged in v18. It is unreleased until pushed, and
  further v18 items add to it without another bump. Like every bump, the window's older version is lifecycle-only: a v17 client can
  describe and stop a v18 service, nothing else; until v33 a mismatched envelope was closed unanswered (the client's typed `LOCAL_RUNTIME_TRANSPORT`;
  v33 answers it with `RUNTIME_SERVICE_VERSION_UNSUPPORTED`, below), and a v18 terminal's describe of a v17 service retries at v17 and shows the build skew.
  FA-TRACKED-WARN adds no
  wire field: a v18 frame never carries `tool.finished.trackedChanges` (the released parser rejects it); the typed field waits for the v19
  bundle (with `chatTurn.language`), and until then the warning reaches every client as result text (see FA-TRACKED-WARN).
- **v34 (Desktop inspection).** Lifecycle window [34, 33]. Only `describeService` (including `startedAt` and `limits`) and authorized `shutdownService` admit v33. Ordinary requests never downgrade.
  Valid incompatible envelopes receive a refusal in the caller's version. Malformed envelopes close without dispatch. Desktop has no shutdown or terminal witness.
  - The complete Desktop allow list (19 operations) is `describeService`, `listProjects`, `chatTurn`, `cancelChatTurn`, `steerChatTurn`, `listApprovals`, `inspectApproval`, `inspectRun`, `inspectInventory`, `inspectRunProposal`,
    `inspectWorkers`, `followSurfaceEvents`, `inspectTargetQueue`, `listTargetQueue`, `findWorkspaceFiles`, `attachWorkspaceFile`, `requestRunCancellation`, `inspectOperation` and `listRuns`.
    Desktop operation inspection uses the authorized read-only masked projection under `delivery.maxResultBytes`. It cannot request a raw effect record, execute or compensate an operation, decide approval or deliver cancellation to a worker.
  - `listRuns` takes `{schemaVersion:1,scopeId,filter,limit,after}` under `delivery.maxResultBytes` and `inspection.maxPageSize` (`RUN_LIST_LIMIT`). Desktop, MCP and unlabelled peers share this read with their own actor, inventory access and per-Run inspection policy.
    It returns `{schemaVersion:1,scopeId,filter,runs,total,truncated,nextAfter,workers,unreadable}`. Rows expose only `runId,revision,state,blocker,unresolvedEffects,attention`. Approval cards stay with `listApprovals`. Worker coverage is `complete`, `truncated` or `unavailable`. Denied inventory refuses the scope.
    `all` includes listable Runs. `attention` selects blocked, parked, failed, incomplete, human decision or approval waits and unresolved effects even during cancellation. Missing worker or pool evidence alone yields `unknown` without attention. No cross-scope pool aggregation.
    Open Runs come first, newest insertion first per section. Pass `nextAfter` (`{scopeId,filter,section,runId,openSet,tag}`) unchanged. A bounded, process-local chain of delivered ids prevents repeats across section changes. Lost history or a changed ledger or access set returns `RUN_LIST_CURSOR_STALE`. Edited, cross-process or inaccessible cursors return `RUN_LIST_CURSOR_INVALID`.
    The first page fixes an insertion frontier. Each page scans the scope's covering index once in descending insertion order. The reader validates visible page snapshots and policies against the stored binding and uses the monitor derivation. It also checks bound dispatches, task approvals and any open Run whose Attention membership needs live evidence.
    Without admission, immediate pending tasks with no binding, cancellation, unresolved effect or pinned channel have a ready root awaiting approval or admission. Both need attention. Access, admission, workers, quota and approvals remain read-time inputs. No transaction spans a yield. [Known limits](docs/known-limits.md) describe concurrent transitions and `unreadable` counts for `runs`, `approvals` and `dispatches`.
  - `inspectRun.observation` is a read-time attachment matched by scope, Run and revision. It separates a cancellation request, per-attempt delivery, terminal evidence and reservation occupancy.
    Silence uses the frozen task threshold and the later of launch grant and host-received activity. Worker stop reasons use typed failure and interrupt evidence only.
  - `chatTurn` reports a closed error reason separately from notes and MCP notices. Replay without retained classification reports unknown. Show that fallback only without a note. A classified reason precedes the note.
    Cancellation responses keep their shape. The stored-receipt byte comparison covers only `run_receipts` and `agent_turns`.
  - **Ledger v79–80.** v79 accepts `dispatches.record.terminal.failureCode` and adds `runs_terminal` and `runs_terminal_attention` without rewriting rows. Ledger v80 adds the insertion order (`list_order`) and a validated list class bound by SHA-256 to scope, id, revision, exact snapshot and policy (`list_v1`). The snapshot remains authoritative.
    The v80 migration restores all five missing NOT NULL constraints on the legacy Run layout in place. Mixed declarations and actual NULLs abort the upgrade. It validates each existing Run once and marks unreadable rows. Each writer requests a fresh binding with `list_v1=NULL`. SQL triggers require the rewrite and regenerate both fields in the same statement using the ledger connection's validator. Version and backfill any change in semantics. Older binaries refuse with `ATTEMPT_STORE_VERSION`. Rollback needs the pre-switch ledger backup. Later records are lost and external effects need reconciliation.
  - Masked reads use the service's persistent read-only SQLite anchor, independent of writers. If no ledger exists at startup, the first service writer opens the anchor or the first verified live WAL read supplies it.
    R6: no transaction is ever held across an await. Reads use autocommit. Before returning, one synchronous read transaction per ledger rechecks its version and every selected byte.
    Only SQLite reader marks and locks at SHM offsets 100–127 may change. Detached WAL-mode ledgers without sidecars use the immutable path. Missing or incomplete files fail closed.
    Both inspections reject command or scope mismatches with `EFFECT_CORRUPT` internally. Desktop receives only a typed refusal. Ledger inspection limits bound evidence and delivery bytes.
  - Invalid observations or more than `inspection.workers.maxEntries` bindings omit the attachment. Invalid or over-limit delivery stays unknown.
    Worker and attempt stop reasons share dispatch evidence. Only a parked Run currently evidences seal refusal.
- **v33 (the Desktop channel, owner Desktop S1 card v5).** Lifecycle window [33, 32]. Additions, one writer (`engine/core/runtime/internal/service-protocol.ts`
  and the composition dispatch):
  - *Version refusal.* A well-formed envelope of another version is answered, never dispatched, with `RUNTIME_SERVICE_VERSION_UNSUPPORTED {service, client}`
    in the caller's own envelope version (EN/TR next step: reopen the terminal or app on the installed build); anything malformed is still closed.
    Lifecycle retries treat it like a closed connection. *v32 boundary:* an unchanged v32 client still describes a v33 service in its window
    (the describe result drops the v33 `startedAt` and `limits`, so the strict v32 descriptor parses and the v32 terminal shows its `terminal.service.buildSkew`
    line); its other requests get the refusal, whose code it does not know, so it prints its generic `RUNTIME_SERVICE_TRANSPORT` text and no run state.
  - *`describeService`* carries `startedAt` (epoch ms, optional for descriptors written before v33) and `limits` (the configured
    `service.responseMaxBytes`, `headerTimeoutMs`, `responseTimeoutMs`): a Desktop client reads only that first describe with a bounded bootstrap cap.
  - *`desktop` label.* `channel: 'desktop'` is a label, not an actor: the request runs as the person's own host actor (the MCP actor is never selected
    by it), a closed server-side allow list (`RUNTIME_SERVICE_DESKTOP_OPERATIONS`, the same list as the Desktop client) refuses anything else first
    with `RUNTIME_SERVICE_CHANNEL_REFUSED`, and under the label `captureLocalInteractiveTerminal` yields no terminal witness for any process, nested
    principal contexts (a `chatTurn`'s sub-tools) included, so witness-requiring operations and person-witness grades never pass and every sub-tool
    keeps its policy. Plan, approval and other authority decisions stay in the terminal. The label is not persisted in audit records.
  - *`listProjects`* (bounded): this service's project (scope = configured terminal default, null when none) and active attached projects whose
    scope the caller may read; others are counted as `hidden`. *`inspectWorkers`* (bounded): the existing authorized worker/attempt snapshot.
  - *`followSurfaceEvents`* `{scopeId, position|null}`: one long-lived subscription per connection, `surface` frames of id-only events
    (`snapshot` start|gap|overflow, `resumed`, `change` of kind approval|run|worker|delivery|operation, `heartbeat`), ended by one response
    `{end: stopping|denied, position}`. Capacity is a separate share of the connection limit, `service.maxConnections - service.maxConcurrentRequests`
    (no new key; full: `RUNTIME_SERVICE_SUBSCRIPTIONS_FULL`), so ordinary requests keep their slots. Authorization (the in-process follower's scope
    read decision) runs before any ledger read, again on every reconnect and before every delivered batch or heartbeat; a narrowed grant ends it
    `denied`. Positions are `epoch.seq.bindingTag` of a bounded journal per opened source (company, ledger as resolved for the caller at
    subscribe time, scope; `inspection.workers.maxEntries`, ledger tail paced by `inspection.workers.heartbeatMs`); a source that resolves
    differently later ends the subscriptions held on the earlier one `denied` and never reuses its tail. When its last subscriber leaves, the
    tail closes and the journal is dropped. An unknown, expired, evicted, other-instance or other-principal position gets an explicit `gap`
    snapshot; a consumer that falls behind the ring gets an `overflow` snapshot and its position, never silently lost rows; a publication whose
    run skipped revisions is a `gap` snapshot, never a seamless change. A required frame that cannot fit (even an empty snapshot, or one change)
    ends the request with `RUNTIME_SERVICE_RESPONSE_LIMIT`, never `stopping`.
    Snapshots hold the newest ids per kind (`inspection.maxPageSize`) that fit one frame, `truncated` otherwise. Shutdown never waits for a
    subscription (it ends `stopping`); a closed peer frees its slot at the next heartbeat write. An open subscription keeps an auto-started
    service from idling out. Wire field names avoid one vendor-slug word (lint rule), hence `position`.
- Schema evolution has backup/restore, exclusive migration ownership, expand/contract where applicable and an
  explicit rollback floor. Installing an older binary is not a rollback after an incompatible data migration.
- Legacy successes and known bugs are separate acceptance inputs. HMAC authenticity is not an asymmetric
  signature. Exactly-one accepted terminal record does not promise exactly-once arbitrary external effects.
- Capacity figures (10k tasks, 500 workers) are illustrative, not fixed acceptance thresholds. Baselines precede language choice;
  runtime and real-provider evidence remain separate. No delivery date is inferred from catalog-port throughput.
- Early dogfood requires a stable N controlling candidate N+1, bounded real work, independent acceptance,
  cancel/restart evidence and an external recovery path. Product self-development cannot bypass its own policy.

### Enterprise layering, effect settlement and ERP adapters — owner 2026-09-23 (accepted target; Lane B)

The commercial layers are the paid Team and Enterprise packages (owner 2026-12-11, 268–279); Core, the planned Desktop app included, is free, standalone open source (Apache-2.0, DEPS-P0 2026-09-29). The paid packages are layered on published
Core contracts, never require editing Core and alone verify a license. Core-memory law 10 records this rule (Jev 124d141b, two lanes 0.99).

- **Contract gate.** New external effects use one Core effect-settlement port, never another module-specific
  intent/claim/effect/finish flow. The port carries: a versioned operation (catalog id/version, effect class,
  compensation availability), scope/principal/actor, an idempotency key, a conditional-write precondition observed
  from the target (Git tip, ERP record version/ETag or business condition), intent persisted before the effect,
  re-authorization and live-session check immediately before the effect, exact settlement evidence where the target
  supports it (Git fence ref, ERP-side idempotency record) and otherwise typed `unknown` reconciliation without blind
  retry, and compensation as a new intent (cancel/reverse), not a silent rollback. Existing delivery, adoption,
  integration, cancellation delivery and model-invocation flows migrate onto it after the dogfood lane; until then
  they are recorded debt, not a pattern to copy.
- **Operation-keyed approval.** Approval binds (scope, resource kind, resource id, action digest), not only Run/Task.
  A policy `require-approval` decision opens or checks an approval request instead of collapsing into `POLICY_DENIED`.
  Four-eyes/separation of duties remain organization policy data.
- **Registry overlay.** Adapters, policy sources, identity providers, operation catalogs, ledger extension
  namespaces and surfaces are registered through a versioned registry with module manifests (tier, version,
  required Core API range, capabilities). Composition resolves registered units; a separately distributed Team or Enterprise
  package proves overlay without Core edits before paid features are claimed. Tiers never grant authority.
  Current state (2026-10-07, wave 4): the package entry `deckent/extensions` registers provider/config units before one
  composition root seals the registries (late registration is a typed refusal; the SDK root exports no `register*` except the allow-listed `registerConfigSection`, `sdkRegisterAllow`).
  EXT-SERVICE-ENTRY (2026-10-08, W2): a distribution registers its modules, then calls
  `runCli(argv, { serviceEntry? })` or lazy `runMcp(argv)` from `deckent/extensions`. `runCli` carries the
  distribution executable (`serviceEntry`, default `process.argv[1]`) through automatic service start and managed
  restart, replaying registrations in the new process; direct `runtime serve` retains the same-process registry.
  `runMcp` accepts the Core `--project` contract, resolves catalog hints from its registered modules and delegates
  execution to the governed service. Both processes must use the same distribution; bare Core bins discover no
  modules. SDK root exports no new entry or registration. Public entry imports no heavy package until called.
  EXT-SERVICE-ENTRY landed in alpha.20 (`cfe6d2e4`); proof is
  `proof/EXT-SERVICE-ENTRY-2026-10-08/` (17 targeted tests; offline tarball service/MCP, unregistered refusal,
  detached restart, lazy graph and zero-dependency NodeNext/Bundler consumer types). These are author checks,
  not independent acceptance; the fixture seeds its ledger via existing storage composition before public requests.
- **ERP adapter family (Enterprise).** IFS (Cloud via MCP/REST and Applications 10 native), SAP, Oracle, Microsoft,
  Uyumsoft and Logo implement the same operation/effect/approval contracts. Customer ERP development projects are built
  on these adapters; deckent-Enterprise owns writing and distributing internal packages as each customer's ERP version
  changes. Every adapter/package declares the ERP product/version range it supports; compatibility is never assumed.
  ERP company/site authority maps to Core company scope. No ERP access exists yet: adapters start against documented
  generic surfaces and are not claimed working until a customer/test environment proves read and conditional write.
- **C11-1 implemented (2026-09-23, ledger v34).** `domain/core/effect` (operation descriptor, command, intent/record, pure
  settle/unknown/refuse transitions, compensation check), `engine/core/effect` (`EffectApplication`, ports `OperationCatalog`,
  `EffectTarget` observe/apply/lookup, `EffectStore`, `EffectApprovalGate`; `OperationPolicyAuthorization` keeps
  `require-approval` distinct from deny), `effect_intents` table (per-scope idempotency key, per-record sequence, a claimed
  or unknown intent blocks the record), config section `operations` (catalog + targets, empty by default), Core generic
  adapter `http-conditional-effect` (ETag/If-Match, Idempotency-Key, idempotency lookup; loopback http or https, no
  credentials yet), SDK `execute|compensate|inspectConfiguredOperation`, CLI `deckent operation`. A required approval goes
  through the operation approval broker (C12 G1/G2, below). Not claimed: any ERP adapter, credentials, registry
  resolution of targets (A04-1/A04-2 done, see below), migration of the five existing flows.
- **C11-1 REVISE (Astra 2041, Jev 2bfd2ee9, 2026-09-24).** The target never sees the caller's key: the intent stores a wire
  key derived from scope, target kind+id, operation id@version and caller key, so two scopes or operations reusing a key
  cannot settle each other's records. The intent also pins a target binding (descriptor digest + the adapter's endpoint
  `identity()`); a resume against a changed binding — or an older intent without one — stops with `EFFECT_TARGET_CHANGED`
  before any send or lookup (operator recovery). A compare-and-swap loser of a concurrent identical replay reloads and
  returns the settled record. The HTTP target bounds the whole exchange, not only socket idleness. One target kind maps
  to one endpoint per installation (config rejects duplicate kinds), which is what makes kind+id busy scoping sound.
- **Batch G M5 foundations (batch G, landed in alpha.28):** (1) WorkClass registry `schemaVersion` 1|2 in
  `src/domain/core/run/internal/work-class.ts`: v1 stays readable; v2 adds `acceptanceProfile`, closed criterion and evidence type enums,
  weighted rubric and score ceilings, and merges over Core add-only with a composite revision. The enums are deliberately closed in code;
  an Enterprise or ERP adapter extends them through registered `ext:` names (overlay `schemaVersion: 3`, unknown fail-closed; alpha.29). (2) DECKENT-METRICS v1
  (`src/domain/core/run/internal/metrics.ts`) is a pure attributed result contract; alpha.29 persists it (v51 above). Rollback to alpha.28 needs the pre-switch ledger backup (typed `ATTEMPT_STORE_VERSION`).
  (3) The pure dispatch-fence decision (`assessLostDispatch` in `src/engine/core/dispatch/internal/loss.ts`, `decideDispatchLoss` in
  `src/domain/core/attempt/internal/dispatch-loss.ts`) is wired in alpha.29 to the atomic writer `fenceLostDispatch` and the fence reader; configured reconcile recovers an existing fence (slot release only with exact
  retained container incarnation plus exit/absence proof, else `hold-manual`), and the first fence is written by the Nervous broker in `live` mode under the owner's grant, and Core seed rules start `provisional`; alpha.56 adds person-only promotion/grant cards, with production fencing still conditional on promotion, grant and live mode (MARK-LOST-ATOMIC: owner 2026-10-23 closed KARAR 12 and assigned the first fence to a Nervous rule, S6R-3; S6R-1 retains the created container id at `create` and the incarnation at the first `running` observation, owner-decisions "s6r-kayip-calisan-2026-10-23"). A late exit keeps a durable unknown Attempt observation (`settle.ts`); the lock is Attempt-level, not effect-level (C11).
  (4) Test-ERP is a test fixture only (`tests/fixtures/test-erp`): no ERP-specific code exists in Core; it goes through the generic
  http-conditional adapter, the operation catalog and the approval path.
- **Two lanes.** Lane A (time-boxed dogfood, no new effect types, owner allowed a DOGFOOD trial 2026-09-23) and
  Lane B (the contracts above, company scope, IFS scenario design and sandbox proof moved ahead of M4).

### TERMINAL-UX T3 contracts (2026-10-07, on main via PR #42; owner decisions in owner-decisions "Owner kararları — 2026-10-07")
**TERMINAL-SABIT R2 (owner 2026-10-14; landed in alpha.36):** bounded main-screen input/status; user-opened windows take focus, automatic /do/turn cards and run/worker watches leave composer focus. Ctrl+O transfers it; since TERMINAL-SABIT-DUZEN slice 2 approvals/questions take the keyboard by themselves and arm fail-closed before deciding. Existing FIFO/TTY authority remains. Contract and resize/scrollback details: [terminal-surface](.deckent/docs/architecture/modules/terminal-surface.md). Slice 2: an active work strip above the composer projects this session's /do and admitted Runs (no new owner or poll; Ctrl+T selects, Enter opens the existing window). Independent/native/live acceptance is separate. **TERMINAL-SABIT-DUZEN (owner 2026-10-18; landed in alpha.46):** on a TTY the Workline is a full window on the alternate screen (Claude Code fullscreen model): bottom-anchored chat viewport, windows/cards above the bar capped at half the frame, the bar on a fixed row, a fixed information region under it (state, Active work summary or full-access line, hints); `terminal.layout: inline` keeps R2/R3. Full-auto gets its own colour token; full access a calm mark and warning tone. Security behaviour unchanged. Details: [terminal-surface](.deckent/docs/architecture/modules/terminal-surface.md).
- **Config change approval (L2, Jev f0214347/9181d2be):** a config write is allowed by the policy `config`/`write` rule for that layer and scope;
  a `require-approval` rule turns `set`/`unset` into a pending approval with subject `config-change` (command, layer, key, redacted before/after,
  previewed layer digest, value digest, `ruleId`; ledger v48 widens the `approvals` CHECK). The same command resubmitted after `allow` applies
  once under the layer lock after re-checking the digest (`CONFIG_APPROVAL_STALE`), the policy and the accept window; the audit `config-change`
  record names the consumed `approvalId`. `ConfigApplication.permissions` is a read-only per-layer view for the `/config` window; `set`/`unset`
  stay allow-only for other callers. Policy `approvalAssurance` may name `subject: config-change`. Model-originated calls (agent tools) have no route to this write;
  an external MCP client (e.g. `connect_model`) reaches it only as the separate `<host>/mcp` actor with a named MCP policy grant plus the same policy/approval checks.
- **Protected config roots need the person's terminal witness (alpha.55.1, functest B P1):** a write that changes a root the AI floor protects
  (`protectedConfigKey`, ancestors included) is a person's act at a terminal on every human path. `ConfigAuthorityPort.witness` (optional; absent
  fails closed) is asked by `ConfigApplication.submit` through `assertConfigPersonWitness` before anything is read, planned, approved or written;
  the composition supplies the SEC-1 `AuthorityWitness` (Core: the controlling terminal; the MCP actor or a runtime peer is refused). The same rule
  gates `init registry --apply`, `coding template --apply` (`NativeTemplatePorts.witness`) and `deckent init`'s profile/execution stages; the CLI
  and `/config` surfaces refuse an AI marker, CI, a pipe and `--json` first (`AUTHORITY_WITNESS_REQUIRED`). Derived writers through `set` keep
  their contract: first-run `service.identity` (fresh install only) and the service's toolchain refresh of `admission.registry`.
- **Config selection (CS-1, owner 2026-10-08; alpha.15 `4d6f1582`):** `platform/core/config-fields` owns explicit value-choice declarations, numeric presets/units/steps and the small allowed-entry registry. Zod supplies bounds; nullable fields offer None/Never, `max_workers` includes auto, and single-value literals are hidden. One read-only surface `ConfigChoiceSourcePort.list(source, keyPath)` is composed with actual principal scopes, active scoped model catalog (one whole `terminal.chat.reference` choice), policy company, inspected pools, task kinds, layout key filenames, Git branches, PATH executables, probed local images, identity profiles and serving profiles. Discovery bounds (Astra 2456): Git/Docker processes have a timeout, output ceiling and entry limit; the PATH probe checks at most `CONFIG_DISCOVERY_BOUNDS.pathDirectories` (256) directories under one deadline; a directory listing reads at most `maxEntries × 16` entries (every entry seen counts) and stops at the timeout; symlinks are never candidates. Directory names, generated IDs and service environment names replace ordinary free text. Only masked secrets and explicitly new URL/host entries can open a validated preview; structured documents initially remain read-only; the W2 record editors below (alpha.20) add bounded record editors/import. TTY config arguments open the picker and cannot reach the typed write parser, including its text fallback; script/CLI parsing stays unchanged. Every selected write retains the same governed `ConfigApplication` policy, approval, digest and audit path. Author tests and source proof are in external `proof/SLASH-WINDOWS-2026-10-08/CS1-WORKER.md`; independent review, packaged/native platforms and live acceptance remain separate. Local images are proven as one list (J3-IMAGES): one endpoint pin and one daemon-id read before and after exact-id `image inspect` calls, at most `CONFIG_DISCOVERY_BOUNDS.imageProcesses` (4) concurrent calls of `imageChunk` (16) ids; on the deadline the proven images are kept and the choice list says it is partial (reason `time` or `size`, with the number found); a daemon change between the reads proposes nothing.
- **Config record editors (W2, owner 2026-10-08; alpha.20 `cfe6d2e4`, PR #57):** `/config` adds selection-only add/edit/remove for `provider_spending.budgets`, `inspection.workers.sources`, `execution.adoption.targets`, `execution.workTargets.targets` and `layout.resources`. Budgets reuse stage-1 USD choices and declare config only; an existing ledger account still wins. Source ids are generated; work targets select branches from the chosen repository, retain the one-target/versioned contract, and removal unsets the optional parent to restore fallback. Layout selects registry resources and locations, refusing fixed resources, escapes and exact path collisions. `ConfigApplication.inspectValue` refuses secret-bearing records; `preview` uses the existing planner/layer validation/policy without publication. Confirmation uses the same `submit`/approval/audit path with the target-layer preview digest; it creates no other state owner. Large provider/profile/operation catalogs use bounded regular-file selection, schema/layer validation and redacted before/after preview; complete section imports support required siblings. Imports retain the selected bytes through confirmation. New-definition selection sources for `admission.registry` and `identity.packages` remain an owner decision in `proof/CONFIG-RECORD-EDITORS-2026-10-08/DECISIONS.md`; no new registry authority is inferred. Native platforms/live acceptance remain unperformed.
- **MCP servers (L1 + owner MCP decisions):** registry entries are stdio or Streamable HTTP (`type: http`, `url`, `headers`; SSE refused; https
  only, plain http only to loopback; `$DECK:` secret references in headers/env only in local/user files; SEC-2: trust outside the project tree, project `${VAR}` allowlist). The policy kind `mcp-server`
  (id = registry name, action `invoke`, Jev 04f75210) authorizes an MCP tool call instead of its `agent-tool` wire name (an explicit
  `agent-tool` deny of the wire name still denies), together with the `mcp.tool.call` operation. A trust approval writes the approver's own
  `mcp-server` grant for that server through `policy.administer@1` inside I2, `require-approval` + `modeEligible` (Jev 71eeb4ab: standart asks,
  full-auto lowers with an audited relaxation, full access runs; `mcp-floor` always asks); revoke/remove/reset/decline remove it; pin drift
  needs no policy change (a drifted tool is not offered). The default realm of a stdio entry is `sandbox-net` (K4, Jev 68a10d1a: bubblewrap with
  network, a private persistent HOME per server, project read-only, user HOME/project secrets/deckent state hidden, resolver files bound; no
  sandbox → no start); `host` is explicit and warned. The client pool is keyed by scope view (scope id + project root) and launch identity
  and bounded by `mcp.maxServers`. `propose_mcp_server` (read tool) opens a human window in every mode, carries no secret or reference
  (Jev 30efcb91) and adds the server untrusted; `deckent mcp import` brings Claude Code/Desktop entries untrusted.
- **Fresh installer secret default (W2-SECRETS, 2026-10-08):** Docker `init apply` also runs the existing encrypted-store default after successful fresh publication on Linux/WSL/macOS. It keeps existing selections, leaves Windows on env, and reports policy/env-guard refusals without undoing installation. A supplied policy must authorize `secret`/`switch`; the installer adds no grant. Replay does not change the store. Supplied profile authority bound (H, owner 2026-10-29, alpha.58): `init apply --profile` / `init resume` (and the SDK `applyInstallation`/`resumeInstallation`) publish the supplied policy verbatim, so before Docker evidence or any write the engine's `suppliedPolicyWithinTemplate` checks it against the current first-run template for the installer and scope: every allow/require-approval rule, per named principal, must lie inside that principal's template authority by the I2 delegation bound (`principals: all`, a resolved v2 snapshot or an unboundable rule is outside; deny and restrictions only narrow). Inside, it stays headless; outside, it is the SEC-1 authority write `installationProfilePolicy` (controlling-terminal witness, MCP always refused, `AUTHORITY_WITNESS_REQUIRED`), as `init policy --upgrade --apply`. The proposal digest binds the checked profile. U4E's fixed-template headless `init --yes` is unchanged.
- **Identity profile distribution (IDENTITY-I2, 2026-10-10; landed in alpha.25):** `IdentityProfileDistributionApplication` turns selections from a trusted principal-directory port and the versioned profile registry into a pinned preview and an exact `policy.administer@1` command. The v2 administration input adds immutable `role.add` and profile provenance; legacy v1 changes keep their shape. Only binding permissions become delegated authority; new roles alone grant nothing. New unbound roles publish before binding additions/removals, and both intermediate snapshots are validated. Existing roles, restrictions, modes and SoD remain intact; removal of the last installation-wide owner root is refused for profile changes. The existing C12 card, decider delegation bound, C11 conditional writer, sealed `authority-change` input digest and keyed authority archive own publication and replay. `identity choices` and `identity distribute` share this contract; interactive input uses numbered catalog selections, previews the diff and confirms explicitly. Scripted selections accept catalog ids, never handwritten principals, permissions or personas; apply takes the exact `submission` envelope and `--expect` digest, requires existing ID-1 identities and an attested terminal, and performs a read-only preflight before opening writers. Local composition offers only the verified OS caller; directory/IdP producers remain a port. I3 principal provisioning/hierarchy, K1 risk selectors/second-human proof and I5 Enterprise adapters remain separate scope. This paragraph records what landed in alpha.25, not independent acceptance; proof: external `proof/IDENTITY-I2-2026-10-10/`.
- **MCP capability selections (MCP-GRANT-WINDOW, owner 2026-10-09):** `/policy` offers existing company-filtered scopes and versioned capability groups (work, operations, models, pools, spend, approvals, service); no rule/config text entry. `deckent policy mcp list` exposes the same choices and effective versus group-owned state; `grant|revoke --group <id> --scope <id>` previews full rule ids/actions/resources/principals/scopes, then `--apply --expect <digest>` applies that exact snapshot through `policy.administer@1`, its attested-TTY decision, I2 delegation, audit and authority archive. v9 defaults stay observation-only. Adds never replace custom rules; revoke removes only this group's owned rules, so other grants may remain effective. The digest binds policy revision, catalog version/content, actor, scope, action and exact changes; drift/conflict refuses. Pool use names the person's existing pool authority; an optional work target names only the configured target. Pool control, catalog registration and global model config explicitly show installation-wide scope. The proposed “Dogfood worker” preset covers create/inspect/reserve, execute/evaluate/read/recover output and pool/target use; retained CLI evidence does not establish an exact MCP worker list. Approval renewal never grants approval decisions. Enterprise distributions add immutable dotted group ids with `registerMcpCapabilityGroup` from `deckent/extensions` before composition seals the registry; catalog registration itself grants no authority. Author proof: `proof/MCP-GRANT-WINDOW-2026-10-09/`; live/N1 execution and independent acceptance are separate.
- **First-run policy template v13 (v5 MCP decisions: Jev 04f75210, d3d1817d; K1 option A Jev 3e7c5b38; v12 POLICY-V12, owner 2026-10-16; v13 I-POL, owner A48-D3 + MON-NAMES + CA-1 + C3, 2026-10-19):** the installing owner holds `mcp-server` for every server in
  every scope, the `mcp.tool.call` operation, the read tool `propose_mcp_server`, and in the installed scope the `policy.administer` operation
  and approval inspect/decide (every change still passes card, audit and I2). Existing installations: `deckent init policy --scope <id> --upgrade
  --preview|--apply [--expect <token>]` (the token is `<policy revision>~<12 hex>` binding the runtime service identity the plan names; a bare revision, another identity or an identity re-read as changed is a typed `conflict`; the last identity read and the policy publication run inside both configuration layers' write lock, the one every configuration write takes — Astra 2596/2598; installer authority: only the installation owner — the caller's uid owns both authority documents —
  and only when the first-run read rule names the caller explicitly; anyone else uses the governed path) adds the current template rules that person lacks, removes
  or replaces nothing (same-id rules with other content are kept and named as conflicts; hand-added MCP wire-name rules are named), writes on the
  previewed revision through the archived authority writer and the configured layout; a second run is `current`; an older policy receives
  only missing rules (an untouched v4–v12 becomes exactly v13: v6 secret-store switch, v7 model activation/invocation and provider spend accounts,
  v8 installation-wide backup, v9 six `inspect`-only observation rules for the person's separate `<host>/mcp` actor — W3-AUTHORITY, owner 2026-10-09; v10 named-person execution in the installed scope: `run/create|reserve|inspect|cancel`, `pool/use|inspect`, `attempt/execute|evaluate|read-output|recover-output|cancel|reconcile|release`, `work-target/use`; v11 separate installation-wide `pool/release-quota`, scoped `attempt/prepare-integration|deliver-integration|adopt-integration|rollback-integration` and `work-target/adopt`, for the named person only, with no new MCP authority; v12 `scope/inspect` on the installed scope and `service/shutdown` on exactly this installation's `service.identity` service id in that scope, for the named person only — the MCP actor keeps v9 observation and `serviceActorSchema` admits its peer, so policy is its only shutdown gate; v13 seven add-only rules, each its own id: for the named person `execution-environment/install` on the pinned registry ids (`docker`), `installation/repair`, `model-activation/deactivate` (its own rule beside the v7 activation rule, so the add-only plan and the rollback can carry it) and `monitor/inspect-scope-diagnostics`, all installation-wide, plus `decision/inspect` and `policy/inspect-standing-grants` in the installed scope; for the MCP actor only `pool/inspect` in the installed scope. The terminal-only use of install and repair is their consumers' rule, not grant data, and both are on the AI authority floor (owner 2026-10-19: no policy grants them to an AI actor); the template is the same for every identity profile, so the founding person holds these in solo, team, enterprise and custom). `init policy --apply` writes `service.identity` `{scopeId, serviceId}` into the journaled first config (`serviceId` = this scope's configured id, else the deterministic, non-secret `<scope>-runtime`); a configuration that existed before, and the exact upgrade when it is missing, get it through the audited config write; an existing identity is never replaced (another scope's is kept and named), and a running service reads it only at its next start. The add-only plan for edited first-run and named hand-built policies adds the same two rules for the named person (owner 2026-10-16 option A; a covering allow rule of the person counts, so nothing is duplicated) and writes a missing identity the same way; its rollback is the v13 delta (owner D3c; it recognizes installer upgrade keys of template v13 and later and governed plans with or without the v12 rules; the v11 and v12 rules stay once added). `--upgrade --apply` is an authority write: it needs the SEC-1 authority witness (`AuthorityWitness`; Core: the caller's controlling terminal) and refuses the MCP actor with `AUTHORITY_WITNESS_REQUIRED` before anything is read or written; `--preview` needs none. `deckent policy upgrade --template current [--apply|--rollback]` applies the same plan through `policy.administer@1` (I2) where the
  person already holds that authority. The deprecated `--template v5` selector uses the same current add-only plan and emits an EN/TR warning.
  Rollback removes only content-equal v13 delta rules with archived upgrade provenance; customized rules are kept and reported as conflicts, and missing history refuses without a write. Earlier authority stays, I2/lockout guards remain and repeat is empty; pool management, task/decision and MCP execution need separate grants. A hand-built policy (no first-run read rule; POLICY-UPGRADE-HANDBUILT, lead 2026-10-08, Jev b6dba079) takes the installer plan only with
  `--person <issuer>/<subject>`: the same owner gate, and the person must already be named explicitly (never `all`) on an allow rule listing the
  scope; added rules are in that scope (`mcp-server` and installation-wide `backup` stay every scope) and name that person alone. Without `--person` the refusal names
  `--person` and the people the policy names there; on a template policy `--person` must be the person the read rule names. The installer
  path records a sealed `authority-change` before publication and keeps the archive. Its strict installer variant carries the OS caller,
  target person, template/basis, deterministic change key, input digest, before/after revisions and counts; it has no approval/decider fields.
  Preview, refusal, conflict and current do not record a change. No audit, no policy write; an event alone does not prove publication.
- **First-run recovery cells and I2 raise (alpha.56):** template v16 gives only the named person exact installed-scope `require-approval` cells for each `recovery-action/apply` and measured `nervous-rule/promote` seed version; readers need allow, so recovery stays off. Inside an engine-declared `policy-recovery` change only, the same requesting/deciding person may replace their own same-id, one action × id × scope require-approval cell with allow (or back), as the whole change set. `RECOVERY_RAISE_KINDS` is a versioned code constant, independent of the AI floor; `grant.add`, other principals/kinds, broad/shared/role-derived or overlapping require-approval cells and deny/restriction cannot raise. Refusal is `RECOVERY_CELL_NOT_OWN` and writes nothing; an already allowed row is current. No raw wire field declares the special path; all other I2 paths retain the delegation bound.
  Historical template sequence: alpha.56 v18 retained v16 recovery cells and added v17 named-person `coding.first-commit` (person card, whole-content secret scan, retained receipt; never an install gate) and v18 lifecycle/uninstall grants; alpha.63 v19 (owner 2026-11-05 option 3) added five MCP actor tool rules. The owner’s 2026-11-05 fresh-v19 rollback exception applied to that then-current delta; v20 now supersedes its current rollback meaning. Current alpha.64 template v20 adds Run and registry-setting proposal rules, always on person cards (no mode relaxation). At service start a bounded, audited, archived add-only upgrade installs missing v20 proposal rules once when the OS person owns both policy and bindings files, readable authority history exists and a scoped allow rule names that person; hand-built policy uses the configured service scope. Archive evidence of any previous v20 grant, including a revoked one, prevents automatic re-addition. Existing effective proposal coverage is not duplicated; customized same-id rows remain conflicts. Unreadable history or different ownership skips without granting. Explicit witnessed upgrade remains available; managed changes retain I2. Current rollback removes only content-equal v20 proposal delta (including a provably fresh install), keeps custom conflicts and all v19 model/tool grants and earlier v16–v18 authority. Headless `init --yes` still leaves profile/mode authority pending for the first witnessed terminal open. OPEN (owner 2026-10-24): a new recovery/Nervous rule or version should not require a template version; v20 does not solve it. Measured-exit checks bind policy revision, not a measurement sealed between read and write. N1/independent acceptance remains separate.
- **Terminal units:** `cli-terminal` (L0: the interactive launch, ledger ports and handler types moved out of `cli` behind ports; lazy
  `launchTerminal`); `terminal-picker` gains the pure `pickerReduce` core and `ListPicker` (L3); `terminal-panels` (L4: `/mode`, `/config`,
  `/mcp` bounded windows, presentation only, ports and words from `cli-terminal`); `/monitor` and `/tasks` are
  bounded live windows (L5: `MonitorBody` through a host port; one visible window at a time; alpha.59 removed
  `/watch-workers`, `/watch-runs`, `/watch-stop`; CLI `workers watch` stays). Full access shows a warning line above the composer. Card copy (alpha.59): Ctrl+Y copies a card's title and body, a full-window drag only the selected body rows; both pass the record redaction (patterns and known values) and the host's one byte-capped `clipboardRequest` writer; entry and option rows are never copied. Detail: [terminal-surface](.deckent/docs/architecture/modules/terminal-surface.md).
- **Slash windows and system summary line (SLASH-WINDOWS, owner 2026-10-08; alpha.15 `4d6f1582`, PR #46):** in the TTY terminal every
  informing slash command answers in a bounded `Window` (Esc closes), never in the chat stream; `/clear` erases the screen and the terminal's
  scrollback (ED 2 + ED 3, TTY only, also with NO_COLOR; nothing on TERM=dumb or a non-TTY) and starts a new conversation (saved history stays for
  `/resume`), `/exit` exits. A closed window leaves at most ONE system line: `systemSummaryEntry` (terminal-work) is the only factory, a
  `notice` with `SYSTEM_SUMMARY_ENTRY_ID`; `LedgerEntryRow` is the only render point, through `SystemSummaryLine` (terminal-window: own rail,
  `◆ deckent system` label, tone from the level, secret-projected). The `/mode` change (window and Shift+Tab), settings window results (`/model`
  pin, `/config`, `/mcp`, `/provider`), a feed access refusal and the opening line for running work (I-5; nothing when idle) use it too. Hosts: the panel controller (job, approval, resume, settings windows) and one local window slot (`useWindowSlot`: information and list
  windows); all are `Window`s in one stack, which owns focus, and an approval card hides the slot until answered. Every card answers through the shared question contract (alpha.58, [terminal-surface](.deckent/docs/architecture/modules/terminal-surface.md)): a yes/no answer declares a role and the contract derives (y)/(n), a CLI card offers exactly one yes and one no (`cliCardGate`), a shown 1–9 answers its row on a single-choice card once armed, and each guided-setup and SIWC step re-arms. **Typed arguments (owner I-1):**
  with window words a slash command typed with an argument runs bare in every host and its window says once (`WindowNoteContext`, never on an
  approval card) that the terminal takes no typed argument; the typed text is never shown, queued or kept in the input history
  (only `/command`, Astra 2456). A command no window replaces keeps its argument (registry `typedArgument`: `/do`, `/copy`, `/rename`; TRM-40).
  Information and list windows project every visible word through the known-secret / human-text projection,
  whole, before layout (Astra 2456 P1-2). Line mode and the CLI keep arguments.
- **Shell and identity (L6):** the shell scanner reads a redirection operator whole (`2>&1`, `N>&M`, `&>`); stream silencing/merging to
  `/dev/null` or a descriptor keeps a read a read, a file target stays a write; a sandboxed write to a protected path explains itself in the
  tool result (EN/TR); a registry directory that is its own tmpfs mount inside a sandbox is `*_IDENTITY_MASKED`, not a lost identity;
  read tools record `diagnostic` (`step`, `errno`) on `not-found`/`path-changed` (B4 root cause still open).

### TERMINAL-UX T4-A contracts (2026-10-08, `wave/tui-4`, released with alpha.14, PR #45; owner decisions 2026-10-07/08, Jev a172b1ad)

- **ORPRIVACY-STATUS identity (owner 2026-10-09, W6; landed in alpha.23):** the status line, `/model` rows, switch notice and `/usage` show
  `model (provider display name)`; provider words resolve through the provider-connect registry, with exact custom ids as fallback. Session
  labels follow the conversation's existing pin; usage captures the turn's model/provider before streaming, so later switches do not rename
  earlier token reports. Semantic `model` blue and `provider` purple tokens are generated from `design/tokens/terminal.map.json` for dark/light
  and daltonized themes. Truecolor and ANSI256 meet 4.5:1 on the declared reference backgrounds; ANSI16 uses host blue/magenta and cannot
  attest a custom host palette. NO_COLOR keeps both names without styles; a narrow status drops the identity pair together. Styling consumes
  only already projected text, preserving whole-label secret masking. Proof and platform/live limits: `proof/ORPRIVACY-STATUS-2026-10-09/`. Theme (alpha.60): roles resolve from the terminal's OSC 11 background answer (bounded probe, contrast guard); the one setter is `TerminalHostContext.theme.apply`, `/theme` and the `/config` Theme row persist through `ConfigApplication.submit` (Esc writes nothing), and the embedded monitor reads the host's live palette.
- **W11 MODEL-STATE-PARITY (owner card 2026-10-10; landed in alpha.25):** `ModelInvocableNowApplication` owns one v1 scoped, exact-reference read
  model for monitor, `/config` model choices, `/model` and `/provider`. It reuses invocation preview's principal/policy, binding, activation,
  profile/native preparation, verified quote and read-only account capacity; delivery uses the existing activation assessment. Stale catalog
  activation, not-carried/inactive, binding/profile drift, delivery, credential, tariff, budget, policy and protocol refusals have typed EN/TR reasons.
  Inspection never repairs activation, creates cache-salt keys, fetches metadata, sends a model request or claims/reserves spending. Missing or expired
  cached tariff evidence refuses; governed preparation/invocation retains metadata acquisition. A zero tariff needs budget authority and capacity unless
  every declared endpoint is a literal loopback address (owner 2026-10-09); such a local call runs without a budget, but a frozen scope
  account still refuses it. Monitor `active` now means scoped invocability, with the scope/reason included; the raw ledger reader provides metadata only. Config rows
  remain visible with blocked reasons; ready rows can be selected. Future prompts, concurrent changes and remote availability remain invocation gates.
  Local proof: `proof/MODEL-STATE-PARITY-2026-10-10/`; independent review, integration and live acceptance remain separate.
- **`/model` (MODEL-SWITCH):** lists the declared catalog models by exact reference (provider id@version / model id@version) from the shared
  invocation read model, with the exact `deckent models activate` command for inactive or stale rows; discovered models are never added or activated. A pick pins the model for this session: the
  next and later turns carry it as `chatTurn.reference` (protocol v23, lifecycle [23, 22]); the service uses exactly it for binding, profile,
  prompt, digest and rounds, or refuses typed — the configured `terminal.chat.reference` never answers in its place (S19). "Also make default"
  writes `terminal.defaultModel` (T4-B below). Rows show human words; the exact
  reference and the fixing command appear dimmed for the focused row only.
- **W6 MODEL-SWITCH (owner 2026-10-09; landed in alpha.23):** selection has one scope/context confirmation. Before pinning, the same scoped
  `ModelInvocationApplication.preview` checks current invocation policy, binding, active record, profile, native preparation, verified quote and
  read-only account capacity; policy/profile are rechecked after preparation. No invocation claim, spend reservation or model send occurs. Known
  protocol/price/budget failures lock the row with an EN/TR next step; confirmation rechecks them. Only an already-active identical binding whose
  catalog revision is stale can be refreshed, using the existing governed `activate` command and its exact revision compare-and-set. Inactive or
  changed bindings refuse; invocation admission stays exact. Cache-only profile migration changes version/cache, not binding/catalog/activation;
  every turn resolves the current profile. Session pins remain keyed by conversation; a switch discards its old context measurement. Esc closes
  preparation and a late completion cannot pin. Unknown future prompts, remote availability and catalog capability errors remain invocation gates.
  Turn closure/restart prose comes from EN/TR catalogs (old English restart receipts are localized on replay without rewriting evidence).
  Context counts stay numeric for admission and use locale-aware compact units for display; model windows come from the selected profile and
  provider count, taking the smaller known window. Local author proof and unperformed HTTP/TLS fixture gate: external `proof/MODEL-SWITCH-2026-10-09/`.
- **`/provider` (PROVIDER-CONNECT):** kinds and endpoints are adapter data (`adapters/core/provider-connect`, registry v4; ChatGPT person sign-in is available on Linux/WSL,
  while its Codex worker stays activation-held). Connect: the address, where the kind takes one, is chosen from a list (owner 2026-10-08 D3: the configured `inference_serving`
  server, the registry's known local servers, the provider default; a typed "new address…" is the last row only, checked by the endpoint rule —
  https, plain http only to loopback — and previewed) → masked key (the one permitted typed value) under the custody note → one free
  GET that needs the key (models list / key record, no redirect, bounded), mapped by `classifyProviderRejection` (an unknown 429 is
  `limit-reached`) → only on success the key goes to `setSecret` (runtime service, policy cell `secret`, audited by name). The key is never in
  env, files, rows, scrollback, audit or model text; workers never get it. The check runs in the terminal process. Results stay in the window
  (owner 2026-10-08: slash output only in a window). Binding models to the key is T4-B (`models.connect` operation, owner 2026-10-08; landed in alpha.16).

### TERMINAL-UX T4-B contracts (2026-10-08, `wave/stage1`, released with alpha.16, PRs #47/#48; owner D1/D2 2026-10-08, Jev d84b248d, da5312fb)

- **`terminal.defaultModel` (D1):** an additive optional key (exact catalog reference only; no config version bump, the `readResultMaxBytes`
  precedent); the project layer is refused (`TERMINAL_DEFAULT_MODEL_PROJECT_LAYER`). One pure precedence, `resolveTerminalModel` over the two
  authored layer documents (never the merged config): session pin > project-authored `terminal.chat.reference` > user `terminal.defaultModel` >
  user `terminal.chat.reference`. The service turn, the line-mode command, the plan (`source`) and the preflight use it; `terminal.chat` stays
  required (its `maxCompletionTokens`). `/model` "also make default" writes the key on the global layer through the governed `/config` writer
  (policy, approval card, audit; the user file is created when missing) and the window names the setting in effect (a project's own model wins).
- **`models.connect` (D2):** one operation, one contract (`modelConnectCommandSchema` → `ModelConnectResult`) on CLI `deckent models connect`,
  MCP `connect_model`, SDK `connectModel` and the terminal (`/provider` → "Connect a model"). Engine `ModelConnectApplication` over ports,
  composition unit `model-connect`: the provider-connect registry (v4; prior supported overlays remain readable) names each kind's adapter, chat path and packaged seed
  (`assets/model-catalog/<seed>.json`, v3, exact vendor ids); a seedless kind uses endpoint discovery below. Steps, each on its owner's governed path: ledger catalog register when the
  channel/model is missing → declaration in `provider_catalog` on the layer that authors it (a new content-named revision) → this scope's
  activations still valid under the new revision are re-admitted (a catalog revision change otherwise breaks every activation) → the invocation
  profile on every layer that authors profiles (user first: a project snapshot stays a subset) with endpoint preset, the connection's secret NAME
  as `credentialRef` (https only; plain-http local servers get none), published tariff (Anthropic) or, for the OpenAI chat adapter (stage 1), the
  exact verified row of `lookupOpenAiCompatibleTariff(endpoint, nativeId)` (`published`); a remote model without one is refused before any
  catalog/config write (`MODEL_CONNECT_TARIFF_UNVERIFIED`; the adapter step runs first), only loopback keeps the zero tariff (`unmetered`), registry limits with the response limit narrowed to what the installation's result frames deliver with the registry's `deliveryHeadroomBytes` to spare, sized on the profile as written (P1 DELIVERY-FIT 2026-10-09: an exact fit broke on later governed growth such as the cache window) → chat activation →
  one `model-connect` audit subject. A config approval stops the run (`approval-pending`); the same command id continues. No key value is taken.
- **alpha.56 U2 (S3/S6a/S7a):** discovery/probe failures carry closed cause codes + HTTP status, logged as `{op, code, cause, status}` only;
  headless egress record v2 counts reasons per host. Registry `billing` orders no-spend paths first; a priced connection reports a read-only
  budget step (`present|missing|unknown`, no account created; preset `defaultPresetUsd`, person confirms); connect help lists registry kinds.
- **CONNECT-LOCALITY (W11, 2026-10-10; landed in alpha.24):** reconnecting keeps each authored profile's `contextWindowTokens`; a missing layer copy inherits the matching sibling profile, and a missing value falls back to the seed's `contextWindow`. The kept value participates in delivery sizing and idempotence. Provider endpoint validation, connection pricing and OpenAI-compatible legacy-zero quotes share `platform/core/validate`'s parsed-hostname predicate: only `127.0.0.1` and `[::1]` qualify; `localhost`, LAN and WSL addresses do not. HTTPS remote endpoints still require verified/declared tariffs; explicit operator tariff v2 remains supported. Author evidence/open limits: `proof/CONNECT-LOCALITY-2026-10-10/`; independent review, landing and live acceptance remain separate.
- **Seedless provider discovery (PROVIDERS-CLAIMS, owner 2026-10-09):** when the provider-connect kind has no seed, `/provider` offers model
  connection before a list exists. Address selection precedes a read-only `GET /v1/models` through the existing probe transport/endpoint rules
  (HTTPS, HTTP only loopback, no redirect/retry). Registry bounds are 8 s, 262144 decoded response bytes and 128 entries; malformed, oversized,
  unreachable or cancelled responses yield no selection. Scope membership and existing model-catalog `inspect` policy precede network/credential
  resolution and are rechecked after it. Credentials stay in the configured resolver/HTTPS header, never in a command or result.
  `models.connect` re-reads the list and requires the selected exact ID before any write (CLI/SDK/MCP/terminal share the unchanged v1 command);
  the adapter's published-price gate runs before discovery for binding an unpriced remote model. Only the selected ID is registered through
  the existing catalog/config/activation/audit owners; channel identity includes kind + canonical endpoint, internal model identity hashes the
  exact ID, and `nativeId` is stored/sent unchanged. No alias, tool/context/vision/reasoning capability or user tariff is inferred from a list.
  Loopback stays free-measured; remote models need the existing verified published tariff. The generic row's refusal names reason and next step.
- **Prompt cache, first slice (CACHE-SLICE1, owner 2026-10-09):** the provider-connect row's `cacheDefault` (Anthropic only, `none|5m`; shipped
  `anthropic-api` = `5m`) is written into a NEW profile's definition (`cache: '5m'` → the adapter's existing top-level automatic `cache_control`).
  An existing profile keeps its own value on every re-run (absent stays absent, `none` stays `none`; the adapter port receives the written
  definition). Existing profiles without a cache field are offered a governed one-step migration in `/model` and `/provider` (engine
  `planProfileCache` + adapter `providerProfileCacheOffer`: `cache: '5m'`, version + 1, one `/config` writer call per authored layer with policy,
  approval and audit; a profile authored in both layers is named, not changed, because a project profile must equal a user-layer one). Each call
  reads its own profile (model switch, pin and worker paths carry no override); the reservation prices every input token at the dearest enabled
  class (miss + write) plus the full output. No paid keep-alive or prewarm; TTL 5m only; breakpoints/1h/allocator are slice 2.
- **OpenAI Responses (OPENAI-RESPONSES, owner 2026-10-09; W6 author implementation):** `openai-chat-http@6` speaks `/v1/responses` while
  preserving the typed `openai-chat-completions@v1` facade and binding digest. Sourced per-model registry routes select Responses for Astra,
  Sol and Luna; effort support/defaults are route data. Flat function tools/results, typed refusals and bounded SSE reuse the existing transport,
  egress, cancellation, reservation and spend owner. `store:false` is mandatory; no server conversation. Opaque encrypted reasoning for tool
  continuations stays process-local, bounded and tied to scope/profile/tools/message prefix; restart/expiry drops it. Item-done/final digest consistency excludes only a reasoning item's top-level `encrypted_content`; all other fields and final schema validation remain strict.
  The terminal object's blob is retained for continuation (RESPONSES-SIFRELI-DUSUNME, 2026-10-14; landed in alpha.35). Reservation bounds actual wire bytes and additionally each replayed opaque block's originating output-token ceiling; ciphertext size is not a token count. Reasoning is a subset of
  output, split for audit at the output rate; cached reads/writes use the pinned tariff and reported actual tier. Only validated completed/incomplete
  terminal-event usage measures spend; later contradictions (including a truncated tail) withdraw it. Missing cache-write count or unknown
  published tier stays unmeasured. Existing v4/v5 exact verified profiles migrate only through `/model` "Güncel protokole geç": route preview,
  fresh snapshot/digest, governed config write with policy, approval and audit; keys, binding, activation, allocation and scope stay attached.
  Shared-layer profiles are named and held under the same subset rule as cache migration. HTTP400 vendor details require the existing content
  inspection policy and localized next step; the common failure wrapper's translation belongs to W6-MODEL-SWITCH. Synthetic parser/SQLite/config
  author evidence is separate from independent review and live acceptance; sources/proof: `proof/OPENAI-RESPONSES-2026-10-09/`.
- **SIWC foundation (alpha.56 U9-2/U9-1):** `siwc-responses@1` reuses the typed chat invocation and bounded SSE reader (registry request fields,
  `store:false`, `stream:true`, namespaced tools; only `response.completed` succeeds); account models come from `models[]` by slug and `visibility`.
  Rejection body v2 adds only `plan-unavailable`; domain readers get the subscription adapter-id set from their caller. OAuth leases give a
  trusted host caller acting for the connection's person (same installation/company/scope) only `{accessToken, expiresAtMs}`; refresh holds a
  per-connection lock. U9 connects personal Linux/WSL custody, witnessed login, revocable background consent and chat; optional API continuation is off by default and audited/notified only at a real plan limit. Codex app-server runs inside the isolated worker through a narrow host relay, activation `hold` until real-binary/N1 proof; no host route. Source/limits: `proof/ALPHA56-2026-10-24/`, [known limits](docs/known-limits.md).
- **Provider diagnosis and workspace selection (W9, 2026-10-09; landed in alpha.25):** HTTP400 names the exact registry endpoint kind;
  protocol migration is suggested only when that exact profile has a migration offer. Unknown endpoints use neutral EN/TR text.
  Registry-scoped Z.ai 429 codes 1113/1302 distinguish spend/rate only with authorized retained content; unknown content stays unknown.
  Anthropic `workspaceId` is optional profile data, selected in `/model` from the bounded free organization workspace list; it supplies
  `anthropic-workspace-id` on count and generation. Scoped keys retain header omission. The engine owns fresh identity, invoke authorization
  and selection custody; config owns snapshot-guarded writes, policy, approval and audit. Shared-layer profile ownership is held.
  Picker budget refusals show the newly computed USD reservation and an alternative that passed readiness; retained account totals still require
  separate inspection. DeepSeek thinking-mode `required` is refused, and OpenRouter quotes require explicit tool-choice value support on every routed variant.
  Flash seeds carry a conservative 200000-token guard; existing authored profile limits and unmeasured served limits remain separate. Proof: `proof/PROVIDER-ERRORS-2026-10-10/`.
- **Provider rows (Jev da5312fb):** OpenAI, DeepSeek, Z.ai GLM (global) and Zhipu GLM (China) each keep their own secret name; the generic
  OpenAI-compatible row derives `DECKENT_OAICOMPAT_<HOST[_PORT]>` from the chosen address and shows it before saving. Z.ai documents no free
  read: its rows have no probe (the key is kept unverified). Owner 2026-10-08: no paid call to a remote endpoint without a verified price — the
  generic row refuses an unpriced remote model (`MODEL_CONNECT_PRICE_REQUIRED`, endpoint-selected row locked); local loopback or an exact
  verified published row can bind. A user price-declaration picker is a separate owner decision, not this connection flow; vendor rows take the verified price at one point (`connectionAdapter`, provider-connect)
  and the `/provider` model list locks an unpriced seed model ("Price not verified — paid calls are refused"). Current packaged published rows include OpenAI v2, DeepSeek peak/off-peak and Z.ai global
  (PRICING above); DeepSeek missing-tier usage settles at peak as an upper bound with the governed one-time reduction.
  Seeds exist for Anthropic, OpenAI, DeepSeek, Z.ai global, Zhipu China and OpenRouter (verified exact ids/tags;
  China remains locked on unsupported currency; OpenRouter call admission still checks fresh metadata). Open decisions (DeepSeek/Z.ai wire parameters, metered OpenAI-chat tariff) are in external
  `proof/T4B-2026-10-08/DECISIONS.md`.

- **Round 2 (owner K1–K5, 2026-10-08):** OpenAI chat adapter **v5** carries the provider's documented request dialect on the definition (registry
  data per row: `tokenLimitField` max_tokens | max_completion_tokens, `streamUsage` include | omit, allowed `tool_choice`; DeepSeek max_tokens with
  stream_options, Z.ai/Zhipu max_tokens without stream_options and tool_choice auto only); v4 profiles keep the OpenAI wire and are still served;
  the evidence records the served version (Jev d69089cf). First-run policy template **v7** adds `model-activation` activate/inspect (every scope)
  and `model-invocation` invoke/inspect/inspect-content/cancel-invocation (installed scope), and (combined with SPEND-SETTLEMENT in the same v7)
  `provider-spend-account` inspect/audit/reconcile/budget-revision (installed scope); `init policy --upgrade [--person]` adds only the
  missing rules (Jev 125e4435). Seeds `zai-cn-api` (docs.bigmodel.cn) and `openrouter-api` (exact ids + first-party endpoint tags; W2 now connects through openai-chat v5;
  the legacy OpenRouter adapter remains text-only) (Jev bca0e8c6). The connect
  result lists kept (`carriedModels`) and not-carried models; the summary line only counts (Jev e3dcf2eb). `terminal.chat.reference` is
  optional: a shadowing project model gets two governed answers in `/model` (remove it / make it this one; project layer, reference only)
  (Jev 77898686). `/model` and `/provider` lock on a missing scope budget (`PROVIDER_SPEND_UNAVAILABLE`; stage 1: a ledger account counts, and the lock offers
  "Create budget"); an old shared key name
  (`legacyKeys`) is warned and removable.

**OPENROUTER-TERMINAL (owner 2026-10-08, Jev 7e0348c4; alpha.21 `4afa7c81`, PR #60):** the `openrouter` provider-connect row binds `openrouter-api` models to openai-chat v5. The registry pins the seed's verified first-party tags and endpoint-supported token field (current rows: `max_tokens`), automatic usage without stream_options and the repeated-finish accounting-frame dialect. New seed entries also declare openai-chat; the legacy OpenRouter protocol remains available. Terminal and worker share the existing tools/stream transport and configured spend authority. The OpenRouter quote covers the entire published prompt bound, including tool definitions/history, plus requested completion/reasoning and request rates; streaming framing never reduces that reservation. Only the final event's own raw numeric `usage.cost` settles as `provider-reported`, preserving exact decimal credits. Interim usage stays held; a contradiction after final usage withdraws it even in a retention-capped refusal. A clean cut after trustworthy final usage can settle; a cut before it stays held. HTTP 402, including `error.metadata.limit_source`, reaches the existing `spend-limit` typed refusal. **OPENROUTER-GATE (owner 2026-10-09, Jev f6b91327, dearest_bound_extension; W4; landed in alpha.22):** tariff/reservation evidence v2 accepts bare provider slugs by bounding every captured matching endpoint/variant/region (including currently unavailable and opt-in tier variants as a conservative superset). Each priced dimension takes the exact decimal maximum across base and every conditional override; no discount lowers the bound. Reservation uses the maximum published prompt/context bound × max(prompt, cache-read), plus that bound × max(cache-write, cache-write-1h), requested output × completion and any independently priced reasoning, plus maximum per-request fee, with per-dimension upward cents rounding. The versioned closed-text inclusion rule records omitted optional published SKUs separately from explicit null/unknown reachable pricing; the latter is a typed pre-POST refusal. Both the legacy and common v5 path send text-only modalities, provider.only, allow_fallbacks:false, require_parameters:true, maximum routing prices and explicit enabled:false for the eight plugins whose current OpenAPI exposes that flag. Caller plugins/media/server-tool types and :online are refused by the closed request path; local function tools retain their execution owner. Quote/reserve adds no network beyond governed metadata acquisition. **ORPRIVACY-STATUS (owner 2026-10-09, W6; landed in alpha.23):** acquisition also reads the public same-origin `/api/v1/endpoints/zdr` under the original deadline, TLS/no-redirect/no-auth boundary and a versioned 16 MiB ceiling; it binds the source URL/raw-body digest into reservation evidence. Admit only exact model/tag ZDR membership or explicit endpoint `training:false` + `retainsPrompts:false`; explicit contrary endpoint metadata excludes the route, missing policy is never guessed from provider names. Prefer the configured tag’s compliant variants if an available one exists, otherwise choose compliant hosted alternatives. `provider.only` lists exact compliant tags, with `data_collection:"deny"` and `zdr:true`; dearest bounds include every selected compliant variant, even unavailable ones. An empty compliant set raises typed localized `OPENROUTER_PRIVACY_UNAVAILABLE`, names the OpenRouter privacy settings and stops before claim/reservation/POST; account guardrails may still refuse later. Official sources and Context7 availability are recorded in `proof/ORPRIVACY-STATUS-2026-10-09/SOURCES.md`. Final usage.cost settlement and contradiction/cut holds remain unchanged. Retained real JSON and local TLS producer-to-settlement tests are author evidence, not paid/live acceptance. Current official documentation permits account-enforced plugins to override request disable flags; lead decision 2026-10-09 (Jev fe16e844 0.92/0.78) lands the gate with an owner precondition: before the first paid OpenRouter call the owner checks https://openrouter.ai/settings/plugins that no plugin is enabled with "Prevent overrides" and sets an OpenRouter credit limit no higher than the deckent budget. deckent cannot verify either account setting, so unconditional paid-call safety is not claimed. Sources, checks and open limits: `proof/OPENROUTER-GATE-2026-10-09/`; prior transport proof: `proof/OPENROUTER-TERMINAL-2026-10-08/`.

**CONVO-PARSERS W8 (owner 2026-10-09; landed in alpha.23):** canonical assistant history has an optional bounded continuation envelope v1
(`scopeId`, exact model reference, served profile digest, immutable native JSON). DeepSeek `reasoning_content` and OpenRouter's complete ordered
`reasoning_details` are preserved unchanged, separately from preview text, and returned only to that scoped profile, including after terminal
snapshot reload. Empty/whitespace assistants without tools are omitted from emitted, persisted and outgoing history; tool-only assistants and
usage/receipts remain. Z.ai's verified response dialect accepts an absent `object`, preserving identity, model, tool and usage checks. Its
`sensitive`, `model_context_window_exceeded`, `network_error` and DeepSeek's `insufficient_system_resource`, `aborted` map to typed EN/TR turn
closures without automatic retry; valid final usage settles separately, missing or contradictory usage stays held. Anthropic withdraws a cached
final measurement on later contradiction/malformed events, including retention pressure; a clean cut after trustworthy final usage keeps it.
Picker readiness and confirmation use invoke's exact binding/catalog checks. A direct invocation can repair only an already-active identical
binding in its own scope through the existing authorized `activate` CAS, never by rewriting other scopes or accepting stale revision evidence;
deactivation, changed binding or denied activation refuses before sending. `/reasoning` offers off only for the selected model's supported
thinking-switch capability. The current preference reaches switch preparation; an unsupported target refuses with EN/TR words before activation
or pinning. Proof: `proof/CONVO-PARSERS-2026-10-09/WORKER.md` (free in-process socket-boundary fixtures, actual parsers/invocation/SQLite;
HTTP/TLS, provider live acceptance and independent review remain separate). Responses, spend-hold redesign and OpenRouter privacy stay in their lanes.

## Packages (current implementation)

Layers: `platform` (config, errors/i18n, identity, paths), `domain` (pure versioned contracts) → `capabilities` → `engine` (transitions, ports) → `adapters` (SQLite, Git/Docker, sockets, MCP) / `surfaces` (SDK, CLI, MCP, terminal) → `composition` (explicit wiring). Gates: `arch.json` + `scripts/lint-arch.mjs`.

Worker package decisions and ports live in `engine/core/worker-packages`. The `setup-detect-coding` and `worker-tree-gate` adapters hold the prepared and sealed inputs. Standing grant inspection lives in `engine/core/standing-grants`.

Full per-area text:

| Module note | Scope |
|---|---|
| [resource-quality](.deckent/docs/architecture/modules/resource-quality.md) | Supervisor resource observation, separate bounded asynchronous trace, cost/quality projections and advisory comparisons; inspect authority applies before aggregation. Evaluation replay excludes read-time `pool`/`costReport`; observer reads/writes are cancellable and timers never keep shutdown alive. |
| [platform-and-layers](.deckent/docs/architecture/modules/platform-and-layers.md) | Layer map (`src/platform … composition`), startup cost, compiled entries, CI preparation, hardcode ratchet (HARDCODE-P1-B), runtime liveness and restart (alpha.51). |
| [config-and-cli-help](.deckent/docs/architecture/modules/config-and-cli-help.md) | Typed `ConfigApplication`, CONFIG-SURFACE write/overlay contract, CLI config view, CLI help catalog. |
| [terminal-surface](.deckent/docs/architecture/modules/terminal-surface.md) | Operator terminal contract v1, turn phases, tool lines/read limits, `@` index, `/resume`, `/context`, TC-M harness, session model pin (PRE-10). |
| [agent-turn-engine](.deckent/docs/architecture/modules/agent-turn-engine.md) | Agent turn loop, durable turns, `chatTurn` runtime (protocol v12+), context measurement, compaction, history lifecycle, system prompt, reasoning control. |
| [agent-tools](.deckent/docs/architecture/modules/agent-tools.md) | Composer `@file`, file edits as C11 effects, scratch area, `run_shell`, `terminal.fetch`/`network.fetch@1`, tool calls over openai-chat, terminal direction. |
| [shell-realms](.deckent/docs/architecture/modules/shell-realms.md) | Shell realm, bubblewrap and Landlock providers, doctor realm report, sandbox scan speed. |
| [ci-and-verification](.deckent/docs/architecture/modules/ci-and-verification.md) | CI-FULL, CI-FIX, CI-SPEED (one build/Node, complete shard collection), CI-DRIFT (20 shards, separate duration-drift job), SOCKET-PUBLICATION, platform verification tooling. |
| [permission-modes](.deckent/docs/architecture/modules/permission-modes.md) | MODES-3 (standart/full-auto/full-access), decision and audit, write postures, FA-TRACKED-WARN, `/mode`, PRE-9 owner-opened modes, PRE-8 project key vault and grants. |
| [record-redaction-and-safe-approval](.deckent/docs/architecture/modules/record-redaction-and-safe-approval.md) | Canonical record redactor, terminal S06, SAFE-APPROVAL-A1 custody (former "Current closure"). |
| [core-layers](.deckent/docs/architecture/modules/core-layers.md) | alpha.55 core layers: system assignment and model roles, memory automation, Auditor and safety holds, Nervous and lost-worker recovery, headless subscription Brain, agent catalog, standing, statistics and suggestions and signer keys; switches, bounds and ledger v60–v70. |
| [run-planning](.deckent/docs/architecture/modules/run-planning.md) | Brain Run planning behind `/do` / `deckent do`: RunProposal planning call, context projection, planning budget and reasoning, subscription quota recovery (KOTA-D1). |
| [development-host-and-documents](.deckent/docs/architecture/modules/development-host-and-documents.md) | Development-host only: review roles and channel, host kit and skills, Jev host checks, process board and PLAN/COMPLETED-PLAN roles (no product authority). |
| [host-qwen-decision-pilot](.deckent/docs/architecture/modules/host-qwen-decision-pilot.md) | Canceled development-host Qwen decision research (owner 2026-10-06; historical record only, outside customer src/native). |

## Package contract

- Public API is `index.ts`; everything else is internal.
- Every configured text source file ≤ 1,600 lines (eslint + lint-arch; 800 design target), functions ≤ 150 lines (warning).
  Generated files are not counted: lockfiles (`package-lock.json`, `Cargo.lock`) and an app's Tauri output (`apps/*/src-tauri/gen`, `target`).
- Package line budgets and the total budget live in `arch.json` (`budgets`); growth past a budget is a
  design decision, not a lint fix.
- lint-arch geliştirme kapıları (ARCH-GUARDS, 2026-10-06): src-boundary, test-host-import, host-word, host-path (2026-10-18), slug-cap, tier-direction, tier-budget, effect-flow; `arch.json guards`, `budgets.tierLines`, `literals.allowUnits`; ayrıntı [platform-and-layers](.deckent/docs/architecture/modules/platform-and-layers.md).
- `lint-arch` enforces the paid-code hold (279) in `src/`. Only the existing profile rows and transition command sites may remain in `guards.paidHold.allow`. Manifest tier names remain valid.
- Model-ingress P2 (`wave/2`): modele giden ham alanlar (mesaj, araç sonucu, onay önizlemesi, MCP açıklaması pini) `projectModelIngressField` ile gizli/bidi/tag Unicode için işaretlenir, aynı not onay kartında ve terminalde EN/TR görünür; audit subject `model-ingress` yalnız özet taşır; `AgentTurnPorts.recordIngress`, `AgentTurnInput.fullAccess`; sıra mesaj → projeksiyon → carry. Ayrıntı [agent-turn-engine](.deckent/docs/architecture/modules/agent-turn-engine.md).
- Model-ingress P3 (W9 kaynak adayı, `lane/ingress-p3`, taban `04fd206a`): sürümlü `model-ingress-policy.json` P1/P2 mark sınıflarını/korunan kod noktalarını taşır. `checkModelIngressArguments` parse edilmiş JSON'daki tüm anahtar ve string değerleri (iç içe dizi/nesne dahil) aynı projeksiyonla tarar; işaretli argüman `invalid-arguments` / MCP `MCP_INPUT_INVALID` ve `ingress-refused:arguments` ile yürütme, hedef okuma ve onaydan önce reddedilir; komut projeksiyona dönüştürülmez. `projectModelIngressSchema` description/title/$comment metnini measurement ve model turundan, MCP tools/list'ten önce not/withheld yapar; kaynak şema/pin değişmez, literal default/enum/const/examples korunur. Agent-turn ve MCP tools/call (worker MCP çağrıları dahil) bu tek motor yolunu kullanır; scopesuz/erişilemeyen MCP audit kapalı ret, scopesuz şema audit hatası withheld üretir. Audit yalnız digest/sayı/disposition taşır; ham çağrı kendi mevcut protokol/kayıt custody yolunda korunur. Native worker kendi araç yürütücüsü bu yolun dışında; ZWJ/VS15/16 sınıflandırma sınırı sürer. Yazar kanıtı `proof/INGRESS-P3-2026-10-10/`; bağımsız inceleme/hosted/live kabulü değildir.
- Hata kataloğu (KATALOG-TEMİZLİK, `wave/2`): registry'de numaralı `DECKENT_Exxx` kodu yoktur; `ERROR_CODES` içinde src'de başvurulmayan kod sözleşme testiyle yasak; 5 `LAYOUT_*` kodu `config` kategorisinde (çıkış 78) ve `ConfigValidationError` kayıtlı reason'ı `KOD: yerelleştirilmiş cümle` render eder; DispatchError kodları registry'de olmadan `INVENTORY_UNAVAILABLE`'a düşmez; SDK export envanteri 4 fabrika azaldı. `surfaces/core/doctor` birimi doctor insan render'ını taşır (`surfaces/core/cli` bütçeyi 2000'de tutmak için bölündü).
- Mechanism code is string-free: user-facing text comes from `src/platform/core/i18n/locales/{en,tr}/*.json` through `t('key')`.
  Keys are literals (lint), catalogs have identical key sets (lint), surfaces never print literals (lint).
- Config field values live in `src/platform/core/config-fields`; `config-literal` uses source-derived
`scripts/config-vocabulary.json` with freshness checks before lint/build.

- Concrete model/provider identifiers and provider credential variable names are forbidden in `src/**`
  (`arch.json` `literals.forbidden`, empty `allow`); they come from configuration and registry data only.
  Owner reading 2026-10-01 (D6 A, Jev a83a35a5): the adapter-shipped `models.json`/`pricing.json` become dated seeds of
  the ledger v43 DB model catalog, which adapters read; the literal lint also scans `src/**/*.json` with the seed files
  allow-listed and closes the `claude-[0-9]` regex gap (today it walks `.ts` only; PLAN CATALOG-SEED, not yet implemented).
  `NATIVE_CLI_CHANNELS` (`claude`/`codex`/`cursor`) names native CLI protocol kinds, not model identities, and stays a code constant.
- HARDCODE-RATCHET (owner 2026-10-02): `scripts/lint-arch.mjs` owns G1 vendor/CLI slug comparisons,
  switch/array/Set membership and object keys; G2 operational numeric names and timer arguments;
  G3 direct emit/render/error text, render/label/format returns and JSX text; G4 numeric/string config
  defaults in the consumer units declared by the shared `collectConfigBindings` metadata projection; values of
  protocol version properties (`schemaVersion`, `encodingVersion`, through as/satisfies/parentheses) are versioned
  wire contracts, not default copies (batch-27 integration 2026-10-03; 15 such admitted G4 rows retired as stale).
  `arch.json.hardcodeRatchet` owns slug vocabulary, exact vendor-unit/reason exemptions, exact registry files
  and symbol/value/reason invariants. JSON assets are data; config-field and resolved registered schemas
  are declarations. Small arithmetic constants and array indexes are ignored. No runtime initialization is run.
  Existing debt is frozen in `scripts/hardcode-allowlist.json`: file + SHA-256 of class, enclosing symbols,
  normalized literal, parent kind, config field (G4), and duplicate occurrence ordinal; never a line number.
  Frozen membership hashes reject additions and equal-count swaps. Every list-changing version on HEAD's full
  first-parent history (including merge changes and list deletions) constrains the working list: per
  (fingerprint, rule) the current entry count may not exceed its count in any prior admitted version.
  AB-R1 (owner 2026-10-03; Sol 2259 bounded PASS on the delta; live in `dfb1b68f`): count-only history at `a82a89cb` loses removed
  claims when another admitted file shares the fingerprint/rule. History now also preserves
  each normalized admission identity `(origin ?? file, fingerprint, rule)` in EVERY prior list version;
  removal is final even if another claim in that group remains. Relocation keeps that identity.
  The fingerprint is file-independent; `file` records the current location.
  A moved entry updates `file` and names its admission file in `origin`; frozen membership is checked against
  that admission identity, each frozen identity claimable once, and `origin` must differ from `file`. A move
  keeps the count; a copy grows it (unlisted finding, duplicate claim or history count failure). Lineage is
  claimed in the list itself, so moves also verify in exports/shallow CI checkouts against frozen membership.
  Limit: without an intervening committed claim removal, a fix plus the same symbol/literal/ordinal
  elsewhere claiming the same origin is indistinguishable from a move; committed removals must be refused.
  Missing source occurrences fail as stale allowances; deletion prints the admission delta. Source exports,
  shallow repositories and unreadable history emit `[hardcode-history-unavailable]` warnings in both CLI modes:
  frozen membership remains enforced, but historical shrink is not proven (warning alone does not change exit status).
  Initial admission is exactly the detector inventory of base `19a6bb42`: 514 identities (G1 97 / G2 362 / G3 29 / G4 26).
  Lead Jev `5e061ec1` admits the two pre-existing shorthand names (`docker` profile, text `cursor`) exposed by HR-R2,
  with per-entry reasons; identity hashes exclude that reason metadata. This corrects the first list before the single
  introduction commit, not post-admission growth. With valid HEAD and no list versions, frozen/inventory checks apply
  without a prior membership constraint; one committed list version is admission and already constrains growth.
  The regression compares the FIRST list version (working list before introduction) to the archived base inventory
  produced by the admission commit's own detector, and requires the current detector's base inventory to be a subset
  (later narrowing only retires identities), not a later cleanup list; that historical assertion explicitly skips
  source exports/shallow checkouts (no proof).
  Unmerged/non-first-parent branch removals, rewritten history
  and renamed policy paths are outside this history proof. Changes to policy/frozen membership require review,
  not regeneration to hide debt. G1 climbs parenthesized/as/type-assertion/satisfies/non-null expression wrappers
  and recognizes shorthand object keys; typed registry property reads and type references remain outside slug use.
  `--hardcode-inventory` reports candidates without writing allowances; `--hardcode-only` runs the same scanner/gate
  for fixtures. Syntax heuristics are not full dataflow: transitive consumers, indirect rendered text, unnamed policy
  arithmetic and native C are documented gaps. Audit mapping and measured scope live in external
  `proof/HARDCODE-RATCHET-2026-10-02/`; cleanup remains HARDCODE-P1 and later work, not acceptance of debt.
- Markdown (owner 2026-10-01, D3 A, Jev b415a37c; superseded by DECKENT-MD 2026-10-08): the product writes Markdown only
  through the owner-admitted `deckent init` project-instructions flow — `DECKENT.md` (or `AGENTS.md`) after a preview and
  explicit consent, plus the selected append-only bridge line in `CLAUDE.md` (`@DECKENT.md`) or `AGENTS.md`
  (`Read DECKENT.md`), written through `workspace.file.write@1`. The earlier writer target (`arch.json`
  `markdown.writerModule`, W0-9) and the leftover `sync.*` texts were removed in `a21f554d`. lint-arch `md-write` catches only
  a literal `.md` path in a write call, not a path that arrives as data; no README/CHANGELOG/vision/sprint-log writers exist.
- Platform order (owner 2026-09-29): Linux and Windows WSL2 today; macOS next (Seatbelt + getpeereid), then
  native Windows (owner 2026-10-21: native Windows and macOS are beta scope; beta.1 ships Linux/WSL, beta exit = native on three platforms, see [native-platforms plan](.deckent/docs/plan/native-platforms-2026-10-21.md)). Docker stays a worker execution target, not a host platform. A platform without proof reports
  a typed `UNSUPPORTED`/`DEGRADED`, never a silent fallback. Node.js: `engines >=24.22.3 <25 || >=26.13.1` (one patched floor per major, 2026-11-11 security release) (24.15 was the first 24.x bundling
  SQLite 3.51.3, the WAL-reset corruption fix; 24.22.0 fixes the unaligned UTF-16LE decoding heap overrun, owner 2026-10-17; doctor and `init` name an older Node and ask for an update); 24 and 26 are supported (CI matrix [24, 26]; owner 2026-10-06 requires Ubuntu 24/26 for merging; macOS/Windows remain separately visible platform verification;
  Node 26 is the planned default after LTS on 2026-10-28). Every `node:sqlite` open (the ledger connection, the read-only readers, the scope
  registry reader and the upgrade backup: 10 sites) first refuses an engine below 3.51.3 with the typed
  `ATTEMPT_STORE_SQLITE_UNSUPPORTED` (DEPS-P0, numeric comparison; an unparsable version is refused).
- Project state lives under the project's `.deckent/` (gitignored; layout from `layout-resources.json`). Alpha.64 uses installation ledger v75 (from v74): 15 indexes, nullable `model_invocations.resource_key` and `ledger_extensions(namespace, version)`; historical rows retain their bytes and NULL keys use the legacy capacity reader. The separate Hub server store is v4. Legacy `.brain/memory.db` is not a Next store; it stays on the workspace deny list and migrates only through the memory cards.
  Runtime service protocol v31 replaces v30; lifecycle-only compatibility retains v30, while ordinary requests require v31. Approval origin, delivery mode, Brain origin and resource-key writers ship in alpha.64 (owner 2026-11-09): alpha.63.3 cannot read the new records. There is no supported rollback to alpha.63.3; recovery requires a forward fix.
  Pre-upgrade backups are data-recovery evidence, not release downgrade support. Source contracts and offline upgrade checks on ledger copies do not establish a live switch or acceptance.

**External dependencies (DEPS-GOV, owner 2026-09-29; eighth batch).** `dependencies.json` (schemaVersion 2; `arch.json`
`dependencies.registry`) is the single source of truth for every package.json dependency and devDependency: owning arch units or packages,
purpose, grep-backed features, criticality (P0/P1/P2), alternatives with version and date, own-solution note, embedded (bundled) components
and lastReview/nextReview (interval ≤ 30/60/90 days by criticality); a `platform` section tracks Node, node:sqlite, bubblewrap, git and
Docker the same way. lint-arch (offline, in verify) fails when a `src` bare import (static, export-from, `import()`, `typeof import()`,
`createRequire()()`) is not a package.json `dependency` with a runtime registry entry owned by the importing unit/package, when a
devDependency is imported from src, when a Node built-in lacks the `node:` prefix, when a module load uses a non-literal specifier, when an
owner no longer imports the package, when package.json and the registry disagree, and when an installed package's sourcemaps embed
components other than the registry's `embedded[]`; a passed nextReview only warns. The domain's external allowlist is derived from the
registry (the former `packages.domain.externalImports` is gone). `scripts/deps-watch.mjs <dir>` (networked, not in verify) writes a dated
JSON + Markdown report: OSV for the installed tree and embedded components (unrated = HIGH, MAL- = CRITICAL), npm
latest/deprecated/provenance, alternative versions, `npm audit signatures`, licenses against the registry policy; it exits 1 on
HIGH/CRITICAL and on any unreadable source. `acceptedRisks` (evidence-backed, expiring ≤ 30 days for HIGH/CRITICAL, ≤ 90 otherwise) turn
an exactly matching advisory set on one package@version and carrier into MITIGATED report rows that do not fail; expiry or any
advisory/version/carrier/severity change fails again; lint-arch validates the entries and warns after expiry. The one entry today is
fast-uri 3.1.8 in MCP SDK client/server 2.4.0, installed dev/test tree only, expires 2026-12-21
(`dependencies.json` is authoritative; the published bundle excludes it). The owner-requested automatic not-shipped
renewal rule is still planned; `deps-watch` still checks expiry. Remove the risk when the SDK ships a corrected bundle.
The daily/weekly/manual deps-watch runs in `platform-verification.yml` independently of its advisory macOS/Windows matrix.

**Published package (DEPS-DIST, 2026-09-29; ninth batch).** The npm package has no `dependencies`: `scripts/build-dist.mjs` bundles
third-party runtime code into `dist/vendor/` chunks with esbuild (ESM, code splitting, lazy `import()` preserved) while every deckent module
keeps its tsc path, so `import.meta.url`-relative resources (build identity, package root, N-API addon, sandbox helpers, spawned entries)
resolve as in the tested `dist`. Outputs that define esbuild's `__require` shim get a `createRequire` banner. The package ships
`sbom.cdx.json` (CycloneDX 1.6 from the bundler metafile: a package is shipped only if it contributed bytes; components embedded inside a
shipped package are listed under it only when the embedding file was bundled) and `THIRD-PARTY-NOTICES.md`; `deps-watch --sbom` and
OSV-Scanner read it. `scripts/pack-smoke.mjs` installs the tarball offline with an empty cache and drives version, MCP server, MCP client,
runtime service, the terminal start contract and native addon per supported Node. Terminal contract (PACK-SMOKE, 2026-09-30; texts from the shipped
catalogs): a TTY `deckent` opens the workline (banner, status `Ready`, composer placeholder, no line-mode prompt; Ctrl+C twice exits 0); piped
`deckent terminal` is refused with `TERMINAL_TTY_REQUIRED` (exit 2); `deckent terminal session` on a TTY shows the line-mode banner and prompt
(`deckent> ` / tr `deckent› `), piped it shows neither. A fast subset (build-dist into a temporary directory + pack-smoke `--root`
version/mcp/native/lazy/imports/terminal, `tests/contracts/tooling/pack-smoke-dist.test.ts`) runs inside `npm run verify` on Linux and fails on any
publish blocker except host bubblewrap staging and on an unused locked license text; the tarball install path, runtime/client checks and `--types`
stay release gates. Components whose installed copy ships no license text (today `yoga-layout@3.2.1`, `content-type@1.0.5`) take it only from
`packaging/licenses/licenses.lock.json`: byte copies of a named upstream artifact for that exact name@version and SPDX id, sha256-checked at build;
an altered, missing or escaping text is a blocker. Publication is gated by `summary.json publishable` (blockers empty at PACK-SMOKE `1cd52ad1` with
the staged bubblewrap); the remaining publication item is the owner's LICENSE addendum/NOTICE decision. Core is Apache-2.0 (DEPS-P0: the full
apache.org LICENSE-2.0 text at the root, `package.json` `license`); no NOTICE file yet.
Declarations (DEPS-TYPES, tenth batch): `scripts/dist-types.mjs` ships the declaration closure TypeScript loads from `dist/index.d.ts` under
NodeNext and under Bundler (a specifier resolving differently in the two, not resolving, a non-node `/// <reference types>`, or a
`declare module '…'` in vendored types fails the build). Own declarations keep the tsc layout; third-party declarations are copied to
`dist/vendor/types/<name>@<version>/<path>` with their package `type`, and bare specifiers are rewritten to relative paths with the
format-preserving extension (`.d.cts`→`.cjs`, `.d.mts`→`.mjs`). Only `node:` built-ins stay external (the consumer's `@types/node`). Release
gate: `smoke:dist --types` over TypeScript 5.9/6.0(/7.0) × NodeNext/Bundler with `skipLibCheck: false` and a consumer that uses values,
derived types (proved non-`any` with `@ts-expect-error`) and a hand-written Standard Schema. `pathApi` has an explicit `node:path` return type so
published declarations never name a bare `path` (PACK-SMOKE, after the BWRAP-SELECT regression).
**First-session source install (W5-INSTALL-FLOW, owner 2026-10-09).** Fresh `init policy --apply` adds absent config and ledger targets to the existing conditional installer journal: defaults select the scope, chat limits (registry output default 16384) and cancellation sections; the existing SQLite migrator initializes an empty ledger without Docker/pool material. Preview is read-only, identity write admission precedes effects, retries retain target material and existing config is not overwritten. Policy/bindings retain their existing authority. Model selection consumes the registry chat defaults when no chat section was authored. The Linux peer/custody transport resolves one short `/tmp/dk-<uid>-<full-sha256>/s` endpoint per configured installation socket identity; its parent must be owner-only 0700, the socket 0600, and unsafe existing entries are refused (a refusal names its check). Only the service start makes its own directory and its native staging directory 0700 under any umask that keeps the owner's read bit (0100, 0177), and re-creates its own empty directory whose only fault is the mode (rmdir + mkdir, never a path chmod); readers and doctor never repair. Single launch exception to "unsafe is never auto-repaired" (Astra 2054 R2; RESTART-HUNT LAW-AUDIT-2): describe still refuses that own empty mode-only directory, but the terminal autostart and `runtime restart` then launch the ordinary start once when the read-only predicate shared with the heal confirms the state; every other unsafe state refuses without a launch. A refusal that the predicate no longer confirms (the launched start healed in between) is judged by one fresh read-only describe, never reported stale. A service that systemd confirms it runs (Linux) is not restarted or stopped past its manager (`RUNTIME_SERVICE_EXTERNALLY_MANAGED` naming `systemctl [--user] restart|stop <unit>`): the restart path checks it in `runtime-autostart.ts`; one stop check (`assertRuntimeServiceStoppable`) serves `runtime shutdown` (CLI `--force` is the person's override) and, since alpha.58 (F3), MCP `shutdown_runtime_service` and the SDK `createConfiguredRuntimeClient` before any request, with no override; a failing manager lookup rejects, an unanswered systemd query is no proof of a manager, so the check stays off; uninstall's governed stop under K4 custody does not pass it. Client, server and restore use that resolver; doctor reports the effective endpoint. Overlong native staging paths are `LOCAL_RUNTIME_SOCKET_PATH_TOO_LONG` with the path. Native Windows transport remains unsupported; Windows installation use is through WSL2. Doctor's additive JSON v2 `startability` checks config, current ledger schema, socket custody/budget, readable policy/bindings and the locked staged bubblewrap without creating or repairing them; blockers produce non-zero exit with EN/TR next steps. Source build reuses the locked CI bubblewrap download/digest/Docker recipe when no verified stage exists and fails explicitly on staging failure. Independent platform acceptance remains external to author tests.
**ILK-KAYIT (2026-10-15; landed in alpha.39).** `init registry` creates only the first admission registry through the existing ConfigApplication CAS/policy/audit writer. The operator explicitly selects scope, provider, kind, discovery mode, pool and capacities; the configured Docker executable, image and Git executable are required, while the per-worker limits default from the config registry (`execution-defaults.json`, I-S6 2026-10-19: operator-adjustable starting values, not product ceilings). The adapter measures the CLI in the immutable local image with no network, host mounts or credentials, bounds each control command and removes its unique probe before proposing registry v1/template v1. Cleanup failure refuses publication. Preview has only transient probe effects, with no config/ledger writes. Apply rechecks authored project/global registry presence and resource/scope sources under the config lock; a project registry equal to what the request would write (rebuilt from its recorded CLI version, no new probe) reports `current` with no write (I-S6); any other existing registry, or one in the global layer, is refused with an additive typed error before any write. No schema/ledger migration or new execution/approval authority is introduced. Existing `coding template` uses the same engine orchestration with adapter template construction behind a port. Host Docker/process, clean-machine end-to-end and independent acceptance remain external to author tests.
**Docker-less subscription worker (R8b, owner D1 2026-11-06, alpha.63).** `execution.docker` is optional (restart field): `execution` may hold only `git`. Docker and relay (SIWC) workers, environment probes and `openConfiguredExecution` refuse without it (`EXECUTION_NOT_CONFIGURED`); a CLI worker bound to a connection (`native-cli-worker`) runs in the Linux bubblewrap realm (no Linux/bwrap: `HEADLESS_ISOLATION_UNAVAILABLE`). `init registry --connection` writes the first registry from the connection alone: no detection container, CLI version = the connection's supported floor (R8a), default limits, no image; `coding template --connection` works the same without Docker. Only that binding wrapper may omit `imageId` (`nativeCliWorkerTaskBase` gives the Docker validators a fixed placeholder that is never stored); a plain Docker profile stays image-bound. Rollback: an older build refuses a config without `execution.docker` (strict schema) and does not open; return from the pre-upgrade backup.

**Bundled bubblewrap (BWRAP-SELECT, owner S4/S5 2026-09-29, eleventh batch).** The package ships the bundled bubblewrap of the lock's
`shipArches` (today x86_64) under `dist/adapters/core/shell-sandbox-bwrap/bundled/` with `NOTICE-bubblewrap.txt`, `licenses/` and `source/`
(the 0.13.0 tarball, `build.sh`, `bwrap.lock.json`: LGPL-2.1 §4 corresponding source, owner S4). `build-dist --bwrap <build-bwrap output>`
stages it; a bundle that is not exactly the locked build is a `publishable` blocker. The SBOM lists it as
`pkg:generic/bubblewrap@0.13.0?download_url=…&checksum=sha256:…` (application, binary SHA-256, source-distribution reference) with the
statically linked `pkg:apk/alpine/{musl,libcap,gcc}` nested; THIRD-PARTY-NOTICES carries its notice. The binary is built in CI
(`.github/workflows/bwrap-bundle.yml`, check mode), never committed, never downloaded at install (owner S5). The lock-keyed verified build cache and the weekly draft pin-refresh PR (read-only watch, separate write-scoped publisher) are documented in the [CI module note](.deckent/docs/architecture/modules/ci-and-verification.md).
Hosted evidence at `76582f9f` (2026-10-01, [run 36884716254](https://github.com/Verhex/deckent-next/actions/runs/36884716254)):
x86_64/aarch64 build checks and the x86_64 launcher/realm job succeeded; the real arm64 realm job was skipped. This is not an
arm64 runtime or full-matrix PASS (main CI run 36884716187: Linux 24/26 success, macOS advisory cells failed). deps-watch reads
`containers/bubblewrap` GitHub security advisories against the bundled version and the minimum system version.
**SDK surface (DEPS-TYPES, owner 2026-09-29 DEPS-SCHEMA C2-b).** `src/index.ts` is an explicit export list; no layer barrel is re-exported
wholesale. The reviewed inventory `tests/contracts/composition/sdk-public-exports.json` (TypeScript checker over `src/index.ts`, names with
value/type kind) is the contract; a change needs `node scripts/sdk-exports.mjs --write` and, for a removal, a CHANGELOG BREAKING line. Live
schema-library objects are never SDK values: callers get derived data types and Standard Schema contracts, not zod objects. C1-b:
`registerConfigSection` accepts `StandardSchemaV1 & StandardJSONSchemaV1`; registration requires a closed object input projection.
Defaults and effective config use the synchronous section validator; JSON Schema supplies field navigation and display. Compatible issue
codes are retained; foreign issues without a code become `SECTION_INVALID`, and asynchronous validation is refused.

## Testing policy

- `tests/contracts/<package>/` — public API and invariant tests only; no internal-function tests.
- `tests/e2e/` — real binary journeys (`doctor`, `run`, `do`, …) on fixture projects under `tests/fixtures/`.
  `tests/e2e/` holds `cli-version`, `i18n-renderer`, `install-first-session`, `kernel-config`, `product-paths`, `test-erp-runtime`;
  `do` and RunProposal journeys are in `tests/contracts/`. CLI/config/MCP exact golden files live under `tests/fixtures/`
  (there is no `tests/golden/`).
- Test-ERP (`tests/contracts/composition/test-erp-operations.test.ts`): off Linux the scenarios are skipped with a typed
  `{status: 'verify-not-run', reason: 'platform-unsupported'}` record, never as operation acceptance.
- Budget: ≤ 9,450 declared test cases total (static `it`/`test` declarations counted by `lint-arch`; parameterised cases run more), every test file ≤ 1,600 lines (lint; 800 design target). Legacy invariant titles are in
  `tests/contracts/HARVEST.json`; each port card lists which titles it honours.
- `tests/perf/` — a separate `tests/perf/vitest.config.ts` series (`*.perf.ts`): a latency gate on three paths (p95 ≤ 500 ms, baseline JSON); it does not affect the default suite; the threshold is a measurement input, not product config.

## Documents

The Markdown gate admits the product/roadmap documents `README.md`, `ARCHITECTURE.md`, `PLAN.md`,
`COMPLETED-PLAN.md`, `CHANGELOG.md`, `CHANGELOG-alpha.md` (closed alpha history, owner 2026-11-11), plus owner-admitted repository standards (2026-10-03): `README.tr.md`,
`CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `.github/PULL_REQUEST_TEMPLATE.md`,
`.github/ISSUE_TEMPLATE/bug_report.md`, `.github/ISSUE_TEMPLATE/feature_request.md`;
public reader guides `docs/glossary{,.tr}.md` and `docs/architecture-overview{,.tr}.md` (owner-approved pre-beta DOC-03/DOC-04 fixes, 2026-10-09)
and the further entries of `arch.json` `markdown.trackedAllow`/`trackedAllowGlobs` (the complete list);
single ≤70-line public contributor guidance `AGENTS.md` (DOC-01, 2026-10-09) and its one-line `@AGENTS.md` import `CLAUDE.md` (owner 2026-10-30);
≤5-line pointer `.codex/AGENTS.md`; `.deckent/docs/core-memory/*.md`;
and the explicit refactor host-kit globs in `arch.json`: the 23 tracked `.agents/skills/<skill>` (`claude-design-sync` retired 2026-10-18)
directories/references plus `.claude/agents`, `.claude/rules`, `.codex/rules`.
The host kit is excluded from product distribution (`package.json files`: dist/native/assets/README/LICENSE).
Product Markdown generation is limited to owner-admitted `deckent init` project instructions (DECKENT-MD, 2026-10-08): detected project facts, preview and explicit consent, plus selected append-only bridges. Owner-maintained host instructions remain a development-only exception.
Repository standards are human/host-maintained files; Markdown admission does not extend product write authority.
Development-host, skill, Jev, review-channel and process-board decisions (not product contracts) are kept verbatim in
[development host and documents](.deckent/docs/architecture/modules/development-host-and-documents.md).

Owner 2026-10-05 (SSOT simplification): detail documents under `.deckent/docs/decisions/`, `.deckent/docs/architecture/` (including `modules/`) and `.deckent/docs/plan/` are tracked, admitted by `arch.json` `markdown.trackedAllowGlobs` and written by humans/hosts only. `scripts/lint-docs.mjs` bounds PLAN.md (≤ 66 KiB, no line > 800 chars) and this file (≤ 1300 lines); it also binds the first CHANGELOG.md release and the highest README/README.tr/SECURITY alpha or beta claim to package.json (or the last released version while the top line is Unreleased), reads CHANGELOG.md followed by the required CHANGELOG-alpha.md as one strictly descending SemVer history, requires commit-SHA + PR receipts for landed releases (alpha.1–4 predate PR-based landing, PR #1 opened 2026-10-04, and carry the SHA only), and rejects stale landing phrases in architecture documents (only a line prefixed `historical:` is exempt). Since 2026-10-18 relative Markdown links in those files and `docs/*.md` must resolve to an existing file and GitHub heading anchor, and every `docs/X.md` needs `docs/X.tr.md` with the same link targets (shrink-only English-only baseline: `docs/secret-helpers.md`). A top release explicitly marked `Unreleased` alone may omit its landing receipt; `scripts/check-doc-preservation.mjs` proves that text moved out of PLAN/ARCHITECTURE still exists verbatim.
Every live beta release bumps `1.0.0-beta.N` and adds exactly one human-curated line (version, date, landed commit, what it brings) to [CHANGELOG.md](CHANGELOG.md); the closed alpha history remains in [CHANGELOG-alpha.md](CHANGELOG-alpha.md).
Design reasoning goes into [decisions.md](.deckent/docs/architecture/decisions.md).

## Decision log

Full table: [decisions.md](.deckent/docs/architecture/decisions.md). Accepted decisions are preserved; reopen only for owner direction or material new evidence. New lasting decisions: add a row there and update the contract above.

## Task approval, live sessions and isolated delivery

Contract summary (full text: [approval-and-delivery.md](.deckent/docs/architecture/approval-and-delivery.md)):
- Task admission approval is an additional restriction before capacity-limited selection and is rechecked in the reservation transaction; absence of a rule is not an execution grant.
- Requests, decisions and receipts live in the shared ledger with scoped MAC custody, explicit expiry renewal and one application across SDK/CLI/MCP; old receipts never expand.
- A verified principal, a live session and an interactive terminal witness are different contracts. Decisions are policy-governed, floor in code; TTY evidence never proves human identity. New approval decisions are v4 with human-tty/ai-policy/system class; legacy sealed records read as unknown without re-sealing.
- Core components read the platform `SystemTrustedClock`; wall skew is bounded by `MAX_WALL_SKEW_MS` and orders records only; expiry and elapsed limits use exact/monotonic rules.
  An in-process runtime service may supply a code-only `modelInvocationClock: TrustedClock` port for model tariff freshness, quote/send validation and durable invocation times together; it is never read from configuration, environment or request input. The default remains `SystemTrustedClock`.
- Operation approval (C12), roles/bindings/four-eyes (H34), company scope registry, operation target registry and the unified catalog are registry-driven; [assurance producer extensions](.deckent/docs/architecture/approval-and-delivery.md#approval-assurance-producers) add versioned config selection and audit (ONAY-URETICI D1, landed in alpha.39); Enterprise/ERP layer on without editing Core.
- Secrets (SecretStore), MCP client send authority, delivery-pinned Runs and adoption verification binding keep one owner per state transition.
- Since beta.2.1 (PR #166), delivery offers a witnessed repair for a writable Git root and starts a
  fresh input guard for each new decision. See [delivery decisions](.deckent/docs/architecture/approval-and-delivery.md#delivery-refusals-and-fresh-decisions).
- The MCP client registration file is written only after an audited trust decision (an add/remove audit refusal changes neither the registration nor the trust; a write failure after the decision is undone by an audited revoke). Autonomous worker image refresh (K2) is `toolchains.update` policy data (`mode` default `auto`, `atStartup` `true`, `intervalMs` 24 h; the registry is written only from the project layer with CAS, a global contribution is a typed hold; the gate runs before every directory write, stop waits for a refresh); detail in [approval-and-delivery](.deckent/docs/architecture/approval-and-delivery.md).
- Toolchain/model currency, work targets, typed work input, pool hold/capacity and patch scope classification are specified in the full document.

CI-SPEED (owner-approved CI stability, 2026-10-06; landed in alpha.8): local integrity custody write-mode opens reuse the existing bounded per-path config lock through creation/flush/close; read mode stays read-only. Strict owner/mode/link/inode/32-byte validation is unchanged; an existing partial key is not repaired. The real first-creation race and exact author proof/open limits live in the ci-and-verification module note and external `proof/CI-SPEED-2026-10-06/`; this is not independent or hosted acceptance.

### MCP actor and runtime-socket authority

**W3-AUTHORITY (owner 2026-10-09; released in alpha.22):** `deckent-mcp` uses the same verified OS UID with a distinct actor
(`issuer = <host>/mcp`, actor id suffixed `/mcp`). All handlers, including direct model-connect/activation writes, enter that code-only context;
service-bound calls carry `channel: mcp` (current local protocol v34 with lifecycle-only v33 compatibility, beta.2.2 v32 [32,31], historical alpha.64 v31 `[31,30]`, alpha.60 v30 `[30,29]`, earlier v29 `[29,28]`), current-only mutations. This metadata delegates no
other OS identity and only narrows the actor. **SEC-1 (owner A48-D5, 2026-10-19):** the socket admits a same-UID peer only in the service's own PID, mount and user namespaces (a sandboxed peer is refused at accept, before any frame); the full-access bubblewrap view hides every bound runtime socket directory; `setPermissionMode`, `setSecret`, `deleteSecret` and `switchSecretStore` need the service-attested terminal witness of the peer on every surface (an engine `AuthorityWitness` port; the MCP actor is always refused; `AUTHORITY_WITNESS_REQUIRED`, nothing decided, audited or written); protocol v29 bytes are unchanged. A same-account process outside a sandbox remains an OS trust boundary. Owner grants and `principals: all` allow rules cannot grant
MCP authority; an explicit rule or role binding must name the MCP actor. Denies/restrictions still apply. Template v9 added named observation rules only; v19 (R4a, owner 2026-11-05 option 3) adds the person's first-run tool rules for the MCP actor in the installed scope (`model-invocation` invoke only, never another principal's content or cancel; read and scratch tools allow, edit/shell tools require-approval `modeEligible`,
`workspace.file.write`/`host.shell.run`/`workspace.scratch.write` execute). The native agent and external MCP clients share that actor, so an external client may invoke models within budget, quota and `ai` consent; native chat and worker calls follow the mode of the person who owns the AI actor (`AgentToolCallRequest.person`); without that person an AI actor gets no mode relaxation. R9 (owner 2026-11-05): a Run worker's mode is the lower of the plan-card ceiling (`execution.workerMode`, never above full-auto) and the person's current mode, and its read-only shell commands are lowered under the eligible rule (audit cell `shell-read`); terminal turns are unchanged ([permission-modes](.deckent/docs/architecture/modules/permission-modes.md) R9). Config, secret, policy, approval-decide, backup and uninstall authority stay absent. Budget creation/revision/unfreeze/reconciliation, activation and invocation require an explicit MCP-specific grant;
these paths have no new approval broker, and `require-approval` keeps its typed unsupported refusal. MCP still exposes no decision tool.
Human approval decisions (allow and deny, CLI/SDK/terminal) require service-attested interactive stdin/stdout on the peer's controlling terminal,
rechecked with process birth/UID/connection evidence. Noninteractive decisions return `APPROVAL_INTERACTIVE_REQUIRED` before settlement;
no automation exception is added. Hard-floor allow additionally retains its turn-bound capability. A same-UID process can manufacture a PTY:
TTY attestation is an interaction requirement, not proof of human presence or account isolation. Ledger/approval formats and package version stay
unchanged. Contract/design evidence: `proof/W3-AUTHORITY-2026-10-09/`, [decision log](.deckent/docs/architecture/decisions.md).

**Owner amendment 2026-10-02 — MCP-NO-DECIDE, updated 2026-10-15 (MCP-AI-AKTOR / Y3–Y4):** MCP traffic is always an AI actor. Decisions are policy-governed, with a non-delegable floor in versioned code. Human steps need an interactive terminal witness or an explicit named-actor/action policy cell; generic evaluate/reserve or wildcard actions never delegate a step. AI cannot widen authority, write authority policy, read secret values, open hard-floor cells or alter assurance/authenticators, even with an allow. Existing MCP tools remain unchanged; shared SDK/runtime decision ingress enforces the same gates. **DEVIR-ARACI (2026-10-15; landed in alpha.40):** one versioned decision-delegation command manages named MCP actor/action cells through the existing `policy.administer@1` authority writer, expected revision, delegation bound, witnessed human approval, audit and archive. CLI `policy delegate|undelegate --scope --step [--actor mcp] [--resource ID]` and terminal `/policy` → AI delegation confirm y/N; non-TTY writes and AI administration refuse. Without a resource id the selection covers that resource class in the selected scope. Run resume/close, task accept/reject/answer and ordinary approval decide share one inventory with the floor report; protected actions are absent and protected approval ids remain floored. Managed-rule presence and effective permission are separate; revoke never removes custom/role grants or past effects. SDK listing is read-only; no MCP decision or delegation mutation tool is added. Policy, approval, ledger and service protocol formats are unchanged. Author verification and PTY/build limits are in external `proof/DEVIR-ARACI-2026-10-15/WORKER.md`; independent, hosted and live acceptance remain separate.

### Project instructions (DECKENT-MD, owner 2026-10-08)

Since alpha.60 the reader loads `AGENTS.md`, else `CLAUDE.md`, resolving bounded `@` imports (relative, depth from registry data at most 5, cycles refused, a file outside the repository needs a one-time instruction-trust card); `DECKENT.md` is never written and is read only when neither exists (doctor says so). Before alpha.60 (v1) the reader loaded `DECKENT.md`, falling back to `AGENTS.md` only on absence, and never `CLAUDE.md`. Context grants no authority. The adapter registry bounds raw and masked content to 32 KiB; canonical secret masking precedes the trust preview and model delivery. Special files, symlinks and hardlinks fail closed; an invalid primary never falls back. The terminal re-reads before each turn, opens a bounded Ink trust window for an unseen digest, and Escape continues with the file withheld. Line mode requires `--trust-instructions <sha256>` for an unseen digest. `/context` reports the loaded source path, original byte size and SHA-256. Since beta.2.2 (owner 249, changes AYSE-19) the setup card that writes a missing `AGENTS.md` whole names its digest as model context, and its Confirm records the same terminal trust for exactly those bytes after reading them back; a file that existed before, an `@` import or any later change still opens the trust window.

Consent is bound to canonical workspace root + device/inode + content digest in the owner-private user-global `instructionTrust` resource, outside the workspace. Project `DECKENT_HOME` cannot relocate this cache; an explicit global root inside the workspace is not trusted. A cloned/replaced root cannot inherit consent. Unsupported or unsafe persistent storage uses session-only consent and asks again after restart; native Windows persistence remains open. `DECKENT.md` joins the workspace write approval floor.

Bare `deckent init` (alpha.48 I-S4) renders the guided-setup plan: the pure engine `planSetup(observation, answers, registry, { phase })` evaluates every stage and returns the requested phase. Registry data (`engine/core/setup/internal/stages.json`, covered by `registryDigest`) separates `install` from `onboarding`, orders installation with language first and profile answered before policy, and selects the unattended profile. Core's generic stages (language, environment, folder/scope, profile, policy, sandbox, final check; model in onboarding) are combined with namespaced family stages (execution environment, source control, Enterprise/ERP) from `SetupStageRegistry`; each stage names an existing owner's operation and the exact long command. One plan, three renderings chosen by the L-KIT mode decision: the guided window for a person on a real terminal, the versioned locale-free JSON document for `--json`, an AI agent (`cli.agentEnvironment`) or CI, plain lines for a pipe or a dumb terminal. Without a person nothing is applied; `--yes` needs `--scope` and applies only mutating `autoEligible` install stages (fresh policy and language); read-only checks never enter the apply loop. The final check settles over install stages only; observed warnings may settle as done, each mutation is followed by a fresh observation through the setup apply port. Plan and init-document schemas are v2: stage ids are preserved, each stage carries `phase`, `firstJob` is removed, and apply status includes `declined`. `init --json --phase onboarding` is read-only; a cross-phase answer is refused with `SETUP_STAGE_NOT_IN_PHASE`. Wiring (alpha.48 I-S3, `configuredSetup` in composition/core/setup, one registration in the CLI entry): observation = the Core facts and the instructions family (no project or apply write; the instruction reader may create the HOME instruction-trust directory), I-S2's `execution`/`coding` detection families, and the final check from doctor's own measurement (`doctorVerdict`, heal:false: an error row → errors, a warning row → warnings) once permissions exist; apply = each stage's existing owner (first-run policy preview then `applyPolicyTemplateInstallationWithSecretDefault`, the config application for `language` and, for every profile (solo included, SOLO-PROFILE 2026-10-20), the global-layer `identity.profile` selection; the observation reads the saved selection back (`profile.selected`), so a re-run shows the profile stage done, the shell-realm probe, doctor). Owners that take the terminal themselves (I-D2's Docker install with sudo's own prompt, the bridge window, `models connect`, the upgrade card with its witnessed apply, the human doctor) run only after the window unmounted and stdin stopped reading, then the window reopens on a fresh observation; the port refuses them otherwise (`TERMINAL_TTY_REQUIRED`) and `--yes` stops on any refusal with `SETUP_STAGE_REFUSED` naming the stage. Re-running init re-observes: done stages read done, a pending journal reads as an unknown result to complete. The project-instructions bridges are one family stage (`instructions:bridges`): it selects detected/chosen bridge rows, previews the derived project name/npm script names, then confirms. `init --preview` stays the read-only bridges preview. Existing DECKENT content is preserved; selected bridges append `@DECKENT.md` to `CLAUDE.md` or `Read DECKENT.md` to `AGENTS.md`. No unselected file is created, no script is executed and raced/forged previews are refused. Application uses the configured `terminal.scopeId`, local OS principal, fresh policy, required operation approval and existing `workspace.file.write@1` target/C11 settlement. Missing scope/policy refuses writing; this slice creates no policy grant. Changes settle per file; a later failure can leave earlier files settled and their durable receipts retained. One stage adds a host effect beyond sequencing existing owners (alpha.48 I-D2, owner INIT-D2): with no execution environment, the `execution:runtime` family stage may offer, to a person on a real terminal only, the Docker Engine install; its owner is `ExecutionEnvironmentInstallApplication` (engine/core/setup), which decides the v13 action `execution-environment/install` (installation-wide grant only; on the AI authority floor), audits `execution-environment-install` intent before the first privileged step and its end (step, exit code, resolved version), and runs the `execution-env-docker` adapter: dated apt data with Docker's signing key shipped and pinned by fingerprint (`assets/execution-env/docker-apt.json`; the installed key and source file are checked byte-for-byte before `apt-get update`), `sudo -k` then foreground `sudo --` steps whose own prompt takes the password (deckent never sees it), a fixed clean environment and registry bounds; an interrupted step is an uncertain effect reconciled by re-detection, never retried; compensation is the printed uninstall command. `installExecutionEnvironment` (composition/core/setup) refuses pipes, agents, CI, the MCP actor and any process without its own controlling terminal (SEC-1 witness) before anything runs; Docker Desktop on WSL, unsupported releases, a host check without a clean answer (missing `dpkg-query`, no exit, exit 2, an unreadable source or marker file; never read as absent), conflicting packages in any installed or held state and no network only print the next step. Bare `deckent` in a folder with no installation (I-S5) asks a person on a real terminal once, "There is no deckent installation here. Start setup?"; Yes runs the same `deckent init` window and then opens the terminal if a scope now exists, No or Esc writes nothing (`CLI_INSTALLATION_MISSING`, exit 2); agents, CI, dumb terminals, pipes and an installation without a scope keep their typed answers. Init shows install stages only. Model, execution, work and instruction stages are onboarding and do not run from init; their interactive first-open integration is a separate responsibility. Doctor derives the missing work steps from the registered work evaluators and their stage states, using configuration and ledger reads only; its execution rows keep their own read-only detection. Every onboarding next step names `deckent` / `/setup`, never init. A declined foreground card is not reported as applied; the summary judges apply results against the fresh stage states. Since beta.2.2 (owner 250) the window asks every open question first and then shows one "Apply these choices" card for the answered language, profile and permission choices (the permission lines in their own section, a digest over the whole list); one Apply runs each line through its own owner in order on a fresh plan, a line whose policy or profile line was not applied is not applied, and each line keeps its own result and its owner's audit. On a finished install `/setup` shows one "Everything is set up" screen with a review row per step and "Add another coding CLI" (owner 251).

Since beta.2.1 (PRs #168 and #169), setup and doctor share a read-only inspection of small-work assignment for the
first-job kind from the work defaults. The Run assignment owner checks the selected kind’s profile and catalog model.
Composition reads its connected native binding without activation, reservation or launch. A non-native profile has no
measurement from this reader. When the pool reports ready, a failed or unreadable inspection signals attention in the
shared doctor verdict (CLI, JSON and terminal). The Work section still carries missing-pool guidance.

Worker context (DECKENT-MD-WORKERS, landed in alpha.53) is separate from this terminal trust. At admission a Run reads the work target's selected worker file once (`execution.workerInstructions.source`: `worker-md` = `.deckent/worker-instructions.md` (the default when present), `agents-md` = `AGENTS.md`, or `none`; without Git execution it is an explicit no-op). Since alpha.54 (R1) a configured work target's file is read from the commit its base ref names, never the folder: trees and a plain blob within the size bound only, object id re-checked; the commit is shown and sealed but not compared, and without a configured target the folder's file is read. It passes the file only when a person trusted that exact digest for that folder, and with a work target for that ref (REVISE 2738 R1, owner Q5; a folder + digest record unlocks a ref only if it existed before alpha.54 first opened the trust folder — a sealed snapshot — so new no-target or terminal trust never opens a ref, and a ref revoke drops that snapshot entry), with `deckent coding instructions trust` (the existing `config`/`write` cell for `project:execution.workerInstructions`, refused to every AI actor, sealed as an `authority-decision` before the trust record changes). Otherwise workers get the task text only and Run creation warns `WORKER_INSTRUCTIONS_WITHHELD`. `compileNativeCodingWorkInput` appends the snapshot after the template's own `composition.context` within the same 16 KiB part / 32 KiB composition bounds; a snapshot that does not fit is `WORKER_INSTRUCTIONS_TOO_LARGE`. Summary: [Subscription coding workers](#subscription-coding-workers--owner-2026-09-21). Terminal reader author verification: external `proof/DECKENT-MD-2026-10-08/WORKER.md`.
