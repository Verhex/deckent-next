# Development host, skills and document process — module note

Moved verbatim from ARCHITECTURE.md on 2026-10-23 so that file keeps product contracts only. These are development-host and
documentation-process decisions: they grant no product, runtime, review or release authority.

## Astra catalog availability (2026-12-12)

The [Codex CLI](https://developers.openai.com/codex/models) lists `gpt-6.3-astra` for eligible accounts.
The [0.177.3 catalog](https://raw.githubusercontent.com/openai/codex/rust-v0.177.3/codex-rs/models-manager/models.json)
is the version used for admission. It lists a 272,000-token context and `low` reasoning by default.
The [OpenAI API](https://developers.openai.com/api/docs/models/gpt-6.3-astra)
uses a 1,050,000-token window with up to 922,000 input and 128,000 output tokens. New OpenAI connections use
`/v1/responses` with `medium` reasoning (deckent default, same as the other OpenAI routes).
[OpenRouter](https://openrouter.ai/api/v1/models/openai/gpt-6.3-astra/endpoints) uses `openai/gpt-6.3-astra`.
Owner 2026-12-18 expanded the three role rows to worker, Brain, recovery decision and memory evaluator.
The shipped Brain row signals a recommendation. The [role policy](core-layers.md#system-assignment-and-model-roles-s0-s1-s2-m2m5)
still requires activation and respects explicit exclusions and organization policy. An overlay written against
a replaced row version needs explicit reconciliation. No activation or assignment changes automatically.

## Roles and review channel

Owner 2026-12-18 supersedes named development assignments. Choose planning, implementation, integration,
user journeys and review by responsibility, capability, access and available capacity. Combine compatible
responsibilities when useful. Keep the author's work separate from independent acceptance on the exact revision.
A model name grants no authority. The board records ownership and cannot establish liveness.

The host channel preserves the `astra` and `opus` mailboxes. First lines are `TO: reviewer <session-id>`
for a review, `TO: codex <session-id>` for direct coordination or `TO: lead <session-id>` for the lead.
Use the exact session, followed on the next line by the message kind and any `re=SEQ:HASH12` reference.
The timer and file watcher target only the assigned review session when idle. Legacy records stay readable.
Unaddressed legacy review records remain visible in raw reads. They neither wake a session nor qualify
for consumption by a session. Ask the lead to reissue work still needed with an exact address.
This host watcher coordinates development only. It cannot schedule product tasks, recover product state
or authorize runtime work. Never consume another session's records.

## Host kit, skills and documents

Host refactor kit lives in `.agents/` and is development tooling, not a runtime or Enterprise module.
The former `markdown.writerModule` gate was removed (`a21f554d`). `.github/CODEOWNERS` and issue `config.yml` are
non-Markdown community configuration; GitHub settings, actual review and private reporting availability
remain separate proof. Node/pre-release badges read public main package metadata; npm badges stay commented
until the first verified publish. README and SECURITY name the last recorded release (bound to package metadata by lint-docs), not a fresh live check.
Owner 2026-10-02: `deckent-next-refactor` retains its name as the shared entry guide for owner-admitted
Next development, fixes, refactoring, reviews and handoffs. Codex, Claude and Cursor resolve this skill
to the same `.agents/skills/deckent-next-refactor` source; specialist skills supply task-specific methods.
Jev details live in the skill's `jev-workflow.md`, read before case preparation or consultation.
ROOT-DOCS (DOC-01/DOC-06, owner 2026-10-09): the complete former root contract is retained verbatim for
`.agents/skills/deckent-next-refactor/internal-contract.md`; owner 2026-10-18: it is short, dated rules point to laws, no read-first gate.
The internal guide and exact skill patch are staged in external `proof/ROOT-DOCS-2026-10-09/` for lead transfer
with the public roots. (Since transferred: the former root contract is the tracked
`.agents/skills/deckent-next-refactor/internal-contract.md`; since owner 2026-10-18 it is short and points to the laws, and the
verbatim original stays in Git history.) Existing Claude rules and the Cursor always-apply rule select the internal skill;
a full source clone therefore cannot be claimed to load public rules only. Fresh session loading and
the public export boundary remain to verify. CONTRIBUTING requires responsibility, testing and a brief PR
disclosure of material AI assistance; prompts/transcripts are not required and the review bar is shared.
Bulk automated PRs require prior agreement in an issue. Author checks do not establish independent acceptance.
Owner 2026-10-06 host amendment: checks remain Noul, with local advisory non-binary/multi-question diagnostics;
report v3 orders recorded requests by time within a bounded scan and exposes missing decision/outcome and label coverage.
Undated/truncated recency and absent outcomes remain unknown; agreement is not correctness. Provider thresholds,
full curated charter, both abstentions, immutable receipts and product authority stay unchanged. Evaluation freezes
claim/state/labels and model version; context compaction requires measured quality retention, not automatic promotion.
Shared content does not prove identical host activation or grant work/runtime authority.
Owner 2026-10-02, placement updated by owner 2027-01-02: the read-only Next authority/context snapshot is
`session-start.md` in `deckent-next-refactor`, refreshed on relevant changes. It checks scope and work ownership; runtime inspection is
task-dependent. A reported HOLD neither mutates product state nor blocks unrelated admitted work.
Owner 2026-10-02, name updated by owner 2027-01-02: `deckent-inspect` is the bounded Next investigation. It follows
actual wiring and distinguishes source evidence, retained execution proof and current observations.
Audit findings admit no work; tests, fixes and document/state changes are separate authorized actions.
Owner 2026-10-02: the standalone `deckent-outcome-ordering` skill is retired; owner-requested ordering
principles live in `deckent-next-refactor`. Accepted order and execution admission remain separate.
The original files are retained outside skill discovery; `.agents/refactor/migration.json` remains
historical migration evidence, not the current active skill catalog.
Owner-delegated 2026-10-02: the remaining 19 skills were individually compared with logged Jev;
17 specialist entries retain distinct responsibilities with corrected Next instructions. Session
handoff principles move into the common guide; the unsupported standalone versioned-handoff
protocol and out-of-scope generic design-system package leave active discovery, with originals
retained outside Git/npm. Planning, authorized parallel coordination, observation, recovery and
completion assessment remain separate roles over actual Next contracts. Design guidance preserves
accepted Desktop/Terminal direction and distinguishes target surfaces from implemented consumers;
critic self-review cannot claim independent PASS. Token guidance describes the actual Terminal map,
writing palette builder and output, without a nonexistent check mode or cross-surface generator.
These are host instruction decisions within delegated scope, not product authority or implementation.
Owner 2027-01-02: 26 skills became 16, five roles are defined once in `.agents/roles/` (planner, author, reviewer, walker,
designer) and the role card `.agents/refactor/role-card.mjs` records rounds, serious findings and late defects per finished job.
`.claude/agents` holds thin wrappers; other clients read the role file from the brief. The 2026-10-02 separation
of planning, coordination and observation above now means separate files and duties, not separate skills. Neither roles nor the card select a
model, grant authority or act as a gate. Record and superseded text: [owner decisions](../../decisions/owner-decisions.md).
Design reasoning goes into the decision log below, not arbitrary new documents.
Owner 2026-09-21: `follow-up-works/current-flow.md` is an optional, replaceable development tracker;
its exact path is admitted by the Markdown gate, excluded from product distribution, and may be deleted.
Owner 2026-10-03: it is a pointer only; who holds what and what comes next live on the host process board
(`.deckent/host/process-board.json`, outside Git/npm, written through `.agents/refactor/board.mjs`), and review
packages cite the board and PLAN as status source. The board is coordination data: no authority, PASS or liveness.
Owner 2026-10-10 replaced the pointer-only rule: `current-flow.md` is short-term task memory, and finished items are deleted there
(`.deckent/docs/core-memory/law_documents_and_memory.md`).
PLAN.md retains durable roadmap/decisions, remaining work and material open findings; owner 2026-09-24: completed work
and closed findings move to COMPLETED-PLAN.md (read only when history is needed), so PLAN stays short. Small work/history
lives in the external refactor proof area (kept until the batch lands and its review closes), not an append-only product plan.
