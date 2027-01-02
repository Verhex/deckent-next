---
name: deckent-next-refactor
description: Start a deckent session or task - session start, after compaction, an authority change, development, review, diagnosis or handoff. Establish authority, scope, evidence and the specialist workflow.
---

# deckent Next development workflow

Loading this guide grants no authority. For an engineering card read [internal-contract.md](internal-contract.md)
once per session and again when it changes.

## Start with the task

- Follow `AGENTS.md`, the core memory index, product north star and relevant laws. At session
  start, after compaction or an authority change take the read-only snapshot in [session-start.md](session-start.md).
  Within a session reuse verified reads by path and content identity. Refresh changed inputs, including dirty files.
- Locate the applicable PLAN item and architecture contract by heading or symbol. Read those sections and
  their dependencies. Expand for unclear ownership, cross-cutting effects, secrets, security or authority.
  All laws bind every task; open the ones the work touches and name a conflict before acting. The written law table and
  both perspectives belong to package plans and material owner decisions, not to every small card (owner 351).
  Surface conflicts and blockers immediately at any size.
- Live owner instructions take precedence. Preserve accepted decisions; bring a material new conflict or
  an architecture, contract or authority amendment to the owner before changing it.
- Document map (law 4, `law_documents_and_memory.md`): ARCHITECTURE contracts and its decision log
  (`.deckent/docs/architecture/decisions.md`); PLAN durable and remaining work; COMPLETED-PLAN finished work
  (read only for history); core-memory lasting principles; the host process board who holds what and what is
  next; external proof acceptance and incident evidence (kept until the batch lands and its review closes);
  `follow-up-works/current-flow.md` short-term task memory (finished items are deleted there).
- These sources separate accepted targets, implemented mechanisms, historical proof and current verification.

## Process board and owner output

- Check your row with `node .agents/refactor/board.mjs show`. Update only your row on change or handoff.
  Only the lead maps roles; role contracts are in `.agents/roles/`. For writes see [board commands](contributor-process.md#coordination-commands).
  Board data grants no authority, PASS or liveness.
- Owner output follows law 3 (`law_owner_communication.md`): plain Turkish; result/impact → evidence/open limit →
  decision if any → who holds it / next step. Main notifies the owner only when the owner must act, in at most
  two lines. `board.mjs report` (owner HTML panel) is an optional tool, not a required step.

## Workspace and product boundaries

- Work in the assigned Next checkout or worktree. The frozen pre-refactor `deckent-dev` checkout is a
  read-only reference: never start its runtime, workers, entry points, recovery or generation commands.
- Host tooling is in `.agents/`; retained proof and refactor material live in the external refactor-work
  folder (`<refactor-work>/proof/`), outside Next Git/npm. Do not recreate it inside Next.
- Authorized Next operator commands go through `.agents/refactor/next-entry.mjs cli|mcp|node`.
  Reading this instruction does not admit a run.
- Preserve concurrent edits, worktrees, identity stores, keyrings, audit keys and retained effects.
  Historical MASTER, DIRECTIVES, receipts or fixed session/model identities admit no new work.
- Release, landing (merge/push to main), live/N1 switch and dogfood operations are lead-only and follow the
  lead's own procedure; each live/N1 switch needs owner approval, merges follow the merge class in
  `internal-contract.md` (owner 351), and hosted PR CI must be green on the exact head before merge. Workers and reviewers never land, push or switch.
- Evaluate work against the north star and current architecture: secure standalone Core, separately
  distributed Enterprise, one typed application contract and transition owner, pure domain behind explicit
  ports and composition (`internal-contract.md`). Never freeze an illustrative workload into a product limit
  or claim unmeasured performance or scale.

## Working loop

1. **Establish the assigned work.** Pin HEAD, dirty paths, overlapping worktrees and ownership. Identify the
   owner-admitted objective and PLAN workstream; findings alone do not create work. Record the intended user
   result, read/write scope, dependencies, invariants, known defects and required proof.
2. **Choose the method.** Load the smallest sufficient specialist skill set (`.claude/rules/deckent-route.md`).
   Before design, code or advice touching an API, SDK, library, protocol, standard or vendor, verify current
   official documentation and context7/registry evidence; record date, sources and unavailable evidence.
3. **Make the slice visible.** Explain in plain Turkish the behavior, why it is next, evidence, write boundary
   and proof scope. Separate facts, proposals, assumptions and unknowns; report material findings early.
4. **Perform only admitted actions.** Implement the smallest complete responsibility; keep read-only work
   read-only. Work only in assigned paths, preserve WIP, record exact evidence and partial effects, and never
   claim acceptance from an exit code alone. Fix root causes with negative proof; bound retries.
   For a defect that resists a first look, read [diagnosis.md](diagnosis.md): no hypothesis before a red signal.
   Delegation needs authorized independent work, disjoint writes and one writer per shared resource.
5. **Verify the behavior in scope.** Trace producer → application → adapter → actual surface and exercise the
   relevant failure, cancellation, replay, scope and recovery paths. Verification cadence and resource limits
   follow law 7 (`law_local_verification.md`). Targeted checks are not independent acceptance.
6. **Reconcile documents** per the document map: report stale claims in read-only work. Within write scope update them when
   accepted scope changes and before delivery. Leave unaffected documents and others' progress intact.
   After an authorized core-memory edit run `node scripts/lint-core-memory.mjs --write`.
7. **Deliver a bounded result.** Report changed paths, exact revision/diff, commands and results, actual versus
   planned surfaces, gaps, independent findings, open limits and the next step. Keep implementation,
   verification, independent review, owner acceptance and release separate. Commit inside the assigned scope
   without asking; workers never push.

## Coordination on demand

For owner-requested ordering, handoffs or independent review, read the corresponding section in
[coordination](contributor-process.md#coordination-commands). Assign by responsibility and capability.
The implementer cannot independently approve their own work. Only an exact recipient handles channel data.
Board rows, model names and notifications confer no permissions.

## Jev decision support

Use logged Jev preparation for material option, boundary, coverage and evidence-fit judgments. Before
preparing or asking a case, read [jev-workflow.md](jev-workflow.md) (case schema, north-star context,
abstentions, thresholds, privacy, journaling, outcomes). Do not call it for mechanical edits or repeat an
unchanged question. Jev advice never changes owner authority, proves behavior or supplies acceptance.

## Optional host tools

- `node .agents/refactor/effort.mjs` records slice durations (`start|phase|pause|end|status|report`) as
  forecast input for the PLAN M1–M5 table; use it when the lead asks for duration data.
- `node .agents/refactor/board.mjs render|report` produce HTML views when the owner asks for one.
- `node .agents/refactor/skill-usage.mjs report [--days N]` summarises which skills Claude Code sessions on this
  host loaded (fed by a local, non-blocking hook); missing telemetry alone cannot establish disuse.
- [contributor-process.md](contributor-process.md) keeps the retained host process: branches, checks,
  WORKER-GIT-PR, the development host entry and the effort tool usage.
