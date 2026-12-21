# AI development tools and technology research (owner 2026-12-21, decision 331)

Decision 331 makes the Jev 1.16 migration an approved change and puts the items below on the
research agenda. Research items are candidates: no lasting product dependency or architecture
change is decided before their results are reviewed. Core-memory laws, the product north star,
architecture boundaries and the two perspectives (dogfood, finished product) hold; Jev stays
advisory; independent review, deterministic authority and real work-outcome verification stay.

Every study answers: what we have today; what the technology provides; where it overlaps us; the
real gap; gains and losses; security, cost, performance and maintenance impact; development
environment or product; how success is measured.

## Approved: Jev 1.14.0 → 1.16.0 (development environment)

- Inventory the Jev host tooling (`.agents/refactor/jev*.mjs`, configs, eval and review tools) and
  usage rules ([law_second_opinion_jev](../core-memory/law_second_opinion_jev.md)).
- Update model version, pricing and documentation; compare 1.14 and 1.16 on 100 past decision cases,
  measuring the model change and the question-design change separately.
- Keep the decision thresholds (selection ≥ 0.85, context sufficiency ≥ 0.67) unless a measured
  reason is recorded.
- Find why Jev has not been used in development since early December, restore regular use at the
  right decision points, and improve outcome and accuracy tracking of its advice.
- Schedule the switch so it does not collide with running beta.2.3 lanes.

## Priority research

1. **TypeSafe WorkflowEvals** (github.com/typesafe-ai/WorkflowEvals, evals.typesafe.ai): agent
   behaviour evaluation, task success, evidence versus completion claims, the 50-task pilot, model /
   cost / time / accuracy comparison (development); ERP and CRM process evaluation without a test
   suite, deterministic rules versus small AI checks, relation to Brain, Auditor and Nervous and to
   the Run, Task, Attempt and decision contracts (product). Study the source and method; list what
   we already have and the real gaps before any dependency.
2. **Microsoft TUI Test** (github.com/microsoft/tui-test): agents driving, inspecting, recording
   and replaying real terminal sessions for BeUser, onboarding, terminal UX, install and uninstall,
   real journeys and failure-moment evidence; compare with the current terminal tests and BeUser
   tooling.
3. **Serena** (github.com/oraios/serena): symbol and reference based code research, call chains,
   change impact, context and token reduction, parallel worktrees and multi-agent use, TypeScript
   and Rust; compare with current methods on real tasks and propose use only on a measured gain.

## Second pool

TypeSafe System One Adapter (Python), LangChain AgentEvals, MCP Tauri Automation, ModernBERT-TR
Reranker, Gemma 4 E4B and the TypeSafe cookbooks — for local models, Turkish enterprise retrieval,
agent evaluation, skill selection, evidence checks and cost.

## Cadence

The tools used to develop Deckent are reviewed regularly; current methods are not assumed
successful without measurement.
