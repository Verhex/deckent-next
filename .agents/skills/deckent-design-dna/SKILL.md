---
name: deckent-design-dna
description: First stop for deckent product, Desktop, Terminal or Dashboard design. Holds product authority, the owner's design decisions and the product model (personas, journeys, information architecture), then routes to the design skills.
---


# deckent Design DNA

## Purpose

This is deckent's design entry point and routing contract. It prevents a polished but semantically
false interface from becoming product authority.

## Load current authority

Before making a durable recommendation or editing a surface, read only the relevant sections of:

1. `deckent-next-refactor`, current ARCHITECTURE and PLAN; reuse unchanged session reads.
2. `.deckent/docs/core-memory/project_product_north_star.md` and relevant local core-memory.
3. The real Next application contract, implementation, i18n and user-visible states in scope.
4. The accepted owner decisions below, with their original dates and current authority limits.

Live owner direction takes precedence, followed by current ARCHITECTURE/PLAN. Source evidence
determines implemented behavior; an accepted target or historical proof does not establish a
shipped Next surface. Missing foundation/consumer wiring is a named dependency, not a mock capability.
Legacy design artifacts may be read as historical references; never run legacy tooling.
Before applying vendor or accessibility standards, verify current official sources and record
date, established practice, current state and unavailable context7/registry evidence. Checking
documentation does not certify product compliance.

For deckent product, Desktop workspace or visual-language work, also read
[references/current-owner-decisions.md](references/current-owner-decisions.md), the single home of the
design direction. Treat its accepted
and rejected directions as a decision ratchet: do not re-propose settled or rejected context unless
the reference's reopening rule is satisfied.

## Route by problem

Use the smallest sufficient set:

| Problem | Read |
|---|---|
| Product model, journey, IA, progressive complexity | [product-model.md](product-model.md) |
| Runs, agents, approvals, autonomy, recovery, evidence | deckent-design-surfaces: `agentic.md` |
| Desktop shell, panes, docking, focus, layouts | deckent-design-surfaces: `workspace.md` |
| CLI/TUI, streams, keyboard, ANSI degradation | deckent-design-surfaces: `terminal.md` |
| Installation/company scope, RBAC, policy, audit, secrets, cost | deckent-design-surfaces: `governance.md` |
| Components, variants, tokens, component governance | deckent-design-system |
| Art direction, hierarchy, typography, color, motion | deckent-design-system: `visual.md` |
| Token source, generation or drift | deckent-design-system: `tokens.md` |
| Assigned design review, evidence and remediation criteria | deckent-design-critic |

Do not load every skill or file by default.

## Non-negotiable product contract

- Desktop and Terminal are primary control/operator surfaces.
- Dashboard is an observability projection, never a second execution authority.
- The same application-service truth feeds every surface; semantic parity does not require pixel
  parity.
- Design for novice solo users, expert operators and the largest multi-tenant enterprises.
- Design the macOS, Linux, Windows-native and WSL behavior matrix up front.
- User-visible strings use the existing i18n systems. Mechanism modules remain string-free.
- Every async or agentic action exposes state, ownership, evidence, recovery and the next safe
  action.
- Accessibility is structural: keyboard, focus, screen reader, zoom, reduced motion, forced
  colors and non-color state carriers are designed with the interaction.
- No mock, screenshot or test-only state can claim production completion without real wiring.

## Default design direction

The direction lives in [references/current-owner-decisions.md](references/current-owner-decisions.md):
a chat-first Desktop main view with detail panels and progressive disclosure, "Kâğıt ve Mürekkep" /
"Gece Gölü" themes, Atkinson Hyperlegible type, proven Claude Code/Codex UX and no Desktop decision
surface before beta. Terminal inherits the user's font/theme and keeps Causal Workline with contextual
Work Ledger. These are design targets, not proof of shipped surfaces. The tone is calm, precise and
long-session readable; hierarchy comes from execution semantics; color and motion communicate status
or causality.

Reject as defaults:

- generic AI gradients, decorative glow and glass;
- sci-fi HUD theater or fake telemetry;
- default component-library styling presented as identity;
- landing-page structure transplanted into an operator product;
- decorative metrics, fake activity and invented backend capability;
- novelty that reduces scanability, trust or recovery clarity.

NOVA is not the default identity. It may be evaluated only as an explicitly selected operator
visualization preset.

## Interactive design loop

1. State the surface, users, job, data authority, critical states and constraints.
2. Map the Golden Workflow plus failure, permission, stale, empty, offline and recovery paths.
3. For a durable identity or interaction-direction decision, present materially distinct
   directions against the same workflow. Explain trade-offs and failure risks.
4. Wait for owner selection before treating a durable direction as accepted authority.
5. Derive repeated patterns, then components, then tokens.
6. Implement inside current ownership boundaries.
7. Capture real rendered and interaction evidence.
8. Review with deckent-design-critic. Request an assigned independent reviewer when required;
   a separate pass by the implementer remains self-review. Do not auto-spawn a reviewer.

Do not create approval theater for a small implementation detail already covered by an accepted
contract.

## Required handoff

Report:

- authority and repository evidence used;
- selected domain skills;
- states and platform modes covered;
- decisions still requiring owner selection;
- implementation and real-surface proof;
- reviewer identity/role, scoped verdict or self-review status and unresolved findings.
