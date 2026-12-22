# Contributing to Deckent

Deckent is a customer-installed Agent Control & Execution Plane for human,
AI and tool-driven work, from solo use to enterprise teams. Secure Core is free
and runs standalone; paid Team and Enterprise packages are distributed separately.

## How we work

1. **Start from the result.** One sentence on what the person can do afterwards, one real
   example that shows it, and what must not break. The method is yours.
2. **Work freely inside the scope.** Explore, try options, change the approach and make the
   small fixes the result needs without asking. Propose a new feature separately.
3. **Use the tools you need**: current library documentation, web, read-only subagents and Jev
   (advice only). Never send secrets, personal or customer data out.
4. **Ask once, only for a real decision**: authority, consent, secrets, data loss or migration,
   installation, release, CI, cost, an external or irreversible effect, or a new product choice.
   Ask before the work starts when you can. Bring a recommendation with its gain and loss. Hold only the dependent step and continue the
   rest; silence is not approval.
5. **Prove it where the person meets it.** Targeted checks while working, hosted CI on the exact
   head, and an independent review by a session that did not write the change.
6. **Report plainly**: result, evidence, remaining risk and anything you could not show.

## Core memory (binding)

At session start read [core memory](.deckent/docs/core-memory/MEMORY.md) and the
[product north star](.deckent/docs/core-memory/project_product_north_star.md); open the laws
your work touches. All laws bind every task: check the work against them and name any
conflict before acting.
Judge each change from two perspectives: Deckent developing itself (dogfood) and
the finished product, where customers run business processes on their own
systems (ERP, CRM) with no test suite. Code verification is one adapter's
evidence, never the product's acceptance model.

## Setup and checks

[CONTRIBUTING.md](CONTRIBUTING.md) has the prerequisites, workflow and exact test commands;
[the architecture overview](docs/architecture-overview.md) the product model;
[SECURITY.md](SECURITY.md) private vulnerability reporting. Use a Node.js version supported by
[package.json](package.json) and install with `npm ci` (it replaces `node_modules`).

- Documentation: check relative links, `node scripts/lint-arch.mjs`, `node scripts/lint-docs.mjs`.
- Source, in addition: `npm run --silent typecheck`, ESLint on changed files and the relevant
  tests with `VITEST_MAX_FORKS=2`; local tests stay within 16 GB in total.
- Coordinate broad verification with maintainers; do not build while a test suite is running. Report commands, results, skips and unverified paths.

## Engineering expectations

- Reuse one typed application contract across human, AI, CLI, SDK, MCP and terminal
  surfaces; give each state transition one responsible application component.
- Keep domain logic pure, external I/O behind ports and composition explicit.
  Version contracts and migrations; preserve existing failure-path coverage.
- Carry principal, scope, resource, policy and audit context through operations.
  Enforce filesystem, process, network and secret boundaries; workspace separation
  alone does not establish isolation.
- Preserve bounded resources, cancellation, recovery and uncertain-effect handling.
- Put mutable policy in registries and user-facing strings in matching English and
  Turkish i18n catalogs through the shared renderer. Keep invariants in versioned code.
- Keep secrets, credentials, private local state and proprietary Enterprise sources
  out of contributions, logs and public artifacts.
- Preserve concurrent work. Keep changes small, complete and reviewable. Update affected
  documentation. Explain material AI assistance; one review standard for every contribution.

AGENTS.md is the single contributor instruction file, at or below 70 lines; CLAUDE.md only imports it with `@AGENTS.md`.
