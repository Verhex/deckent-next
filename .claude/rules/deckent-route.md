# deckent-route

Moment → role and skill. Load the smallest set; `deckent-next-refactor` is the shared method; role contracts are in `.agents/roles/`; neither grants authority, and the model is chosen per job. Editing skills, roles or rule files: `deckent-skill-authoring`.
| Moment | Role | Load |
|---|---|---|
| Session start, after compact or an authority change | every role | `deckent-next-refactor` → its `session-start.md` |
| Planning a package or wave (law check table + İki bakış; a small card needs neither); dispatching lanes, fan-in; material decision to the owner | planner | `deckent-outcome-plan` (clean-context law auditor before the owner decision; lanes: its `lanes.md`); contracts and boundaries: `solution-architect` |
| Writing or changing code or tests; handling a REVISE | author | `deckent-lean-change`; for a REVISE `deckent-closure` and `superpowers:receiving-code-review` |
| Journey spec before a person-facing surface; BeUser walk on the assembled release after its cards land | planner; walker | `deckent-beuser` |
| Completion, assigned card audit | reviewer | `deckent-closure` |
| Watching runs or N1 work; read-only investigation | any | `deckent-inspect`; `deckent-recovery` only for a separately authorized recovery |
| Design, Desktop, Terminal UX | designer | `deckent-design-dna` first; it routes to `deckent-design-surfaces` and `deckent-design-system`; `deckent-design-critic` for assigned reviews; user-level generic design skills are not used for deckent |
