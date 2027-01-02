---
name: deckent-inspect
description: Investigate a repository, runtime or incident question, or watch Runs, Tasks, Attempts, workers, effects and settlements, with read-only evidence. Report coverage, freshness and limits.
---

# deckent Next inspect

Apply `deckent-next-refactor` and reuse its session-start facts for authority, checkout, scope and work
ownership; refresh affected sources when their context changes. Then read the one file the question needs:

| Question | Read |
|---|---|
| Diagnose a repository, runtime or incident question; audit a delivery | [audit.md](audit.md) |
| What is running or recently finished, what changed, how fresh is the evidence | [watch.md](watch.md) |

Inspection does not admit runtime work, choose recovery or decide terminal truth. Findings and recommendations
never create work, authorize fixes or constitute owner acceptance.

## Read-only boundary

- Read tests as source, but do not run tests, builds or benchmarks. The one exception is an assigned independent reviewer,
  within `.agents/roles/reviewer.md`.
- Never retry, pause/resume/cancel, recover, settle, archive, delete data, clean up, migrate, restart or
  start services, change auth, run deckent flows, edit code/documents/configuration, consume channel entries,
  merge, commit, push or publish. Report necessary changes as recommendations.
- The legacy `deckent-dev` checkout is a frozen read-only reference; never execute its runtime, workers, entry
  points or recovery procedures.
- Use runtime queries or projections only when relevant and their side effects have been checked for the
  inspected revision. Names such as `status`, `help` and `list` do not establish safety. If safe inspection is
  unavailable, disclose the gap rather than execute an unproven command.
- Use sanitized projections and non-secret capability/auth/reachability metadata. Do not read raw product
  databases, credentials, tokens, private keys or secret-bearing files. Avoid unrelated customer data and
  global process/log dumps.
- Preserve concurrent WIP and its unknown ownership. Do not launch another agent automatically; delegation and
  an independent review assignment require their own authorization.

## Evidence levels

For each material claim distinguish:

- **Source evidence:** behavior is connected or missing at an exact code revision; tests were read.
- **Retained execution evidence:** a test, runtime or surface result was produced earlier, with
  its actual revision, environment, time, workload/scope and producer. It was not rerun in this inspection.
- **Current observation:** safe inspection observed a specific process, event, receipt or surface;
  state what it proves and what remains unproven. Checkout HEAD alone is not the live code revision.
- **Unknown or uninspected:** identify missing evidence and the claim it prevents establishing.

Absence of evidence is neither success nor failure. For contradictions name sources, identities/freshness and
the applicable authority or canonical producer evidence. Unresolved authority, attribution or freshness becomes
a scoped report `HOLD` with the dependent action and missing evidence/decision. It does not mutate product state
or stop unrelated authorized work.
