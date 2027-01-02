# Watch: observe an admitted lifecycle

Give a bounded operational view of an admitted Next lifecycle: what changed and how fresh its evidence is.

## Establish the observation

Record the question/target, time, source revision or installed binary identity, effective
execution/data roots and accessible read-only projections. Name the observation window and proof limits;
historical receipts are not current health. Use the authorized Next entry surface only for commands verified
non-mutating.

Existing read-only surfaces (verify the installed version's behavior before relying on one):
- CLI `deckent monitor` and `deckent workers watch`; `deckent task integration-queue-list|inspect` for the
  delivery queue. Run them through `.agents/refactor/next-entry.mjs cli` for the Next development roots.
- Terminal `/runs` and `/monitor` windows.
- MCP `inspect_run`, `inspect_monitor` and `list_delivery_queue` (read-only tools).
- Host lanes: the process board (`node .agents/refactor/board.mjs show`), never as liveness proof.

## Trace only actual objects

Follow the relevant Run → Task → Attempt, operations, workers, effects and receipts as implemented.
Mission or other objects are included only when the observed work actually uses them; `do` does
not require a Mission. Preserve exact identity rather than matching a display label.
For each relevant object inspect principal/company/project/resource scope, state and age,
responsible executor, last event/heartbeat, policy authority, inputs/results, budget/usage,
effect/receipt attribution, intervention availability and durable settlement evidence.
Use existing typed queries, retained events/receipts and safe scoped process observations.

## Report independent axes

- Lifecycle: the canonical transition state, not a conclusion from a spinner or heartbeat.
- Freshness: observed time, age and gaps; live, delayed, stale and disconnected differ.
- Authority: allowed, denied, approval-required, expired or unavailable from policy evidence.
- Evidence: source-only, retained execution, current observation, partial or contradictory.
- Outcome: only what durable attribution/settlement supports; an uncertain effect stays unknown.

Missing heartbeat does not prove death; terminal-looking output does not prove settlement.
Conflicting event heads/receipts are contradictions requiring an authorized decision, not cleanup.

## Output

Do not infer monitoring continuity without a durable authorized scheduler. Report one measured
observation/window and the next checkpoint. Return timestamp, exact objects/executable identity, evidence
freshness, changes, contradictions, unavailable facts and the next responsible authority.
