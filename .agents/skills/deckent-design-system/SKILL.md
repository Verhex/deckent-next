---
name: deckent-design-system
description: Define or change deckent component contracts, variants, accessibility behaviour, art direction (typography, color, spacing, motion, icons), design tokens or the Terminal palette - reusable decisions across surfaces.
---


# deckent Design System

## Objective

Turn proven Golden Workflow patterns into a governed cross-surface system. Load `deckent-design-dna` and the
relevant `deckent-design-surfaces` file first. Read [visual.md](visual.md) for typography, color, density,
spacing, motion and icon decisions, and [tokens.md](tokens.md) before any token source or generated output change.

Do not begin with an abstract component inventory. The sequence is workflow, repeated pattern,
component contract, then tokens.

## Component model

deckent's differentiating components represent agentic semantics, for example:

- run, flow and work-item summaries;
- agent and worker nodes;
- tool and MCP operations;
- approval and policy decisions;
- verification and evidence;
- cost, usage and context;
- execution timelines and checkpoints;
- provider, connector and skill health;
- terminal, artifact, log and evidence panes.

Names are illustrative until verified against the current product model.

## Required component contract

Every shared component specifies:

1. Purpose and authoritative data source
2. Anatomy and content hierarchy
3. Variants and disclosure: Desktop main view vs detail panel (design-dna reference); one stable Terminal surface
4. Lifecycle, freshness, permission and evidence states
5. Keyboard behavior and optional pointer behavior where the surface supports it
6. Focus management and accessible name/description
7. Live-region behavior where updates occur
8. Loading, empty, stale, partial, error and recovery behavior
9. i18n and content expansion
10. Desktop, Terminal and Dashboard adaptations
11. Token dependencies
12. Performance and large-data behavior
13. Test and rendered-evidence requirements

A component is not complete when only its happy state exists.

## Token architecture

Use primitive → semantic → component layers.

- Primitive tokens hold raw values and do not leak to consumers.
- Semantic tokens encode product meaning independent of a component.
- Component tokens exist only for a stable component-specific contract.
- State semantics remain stable across themes and surfaces.
- Theme or density preferences are versioned, migratable and runtime-safe.

## Cross-surface parity

Share semantics and causal structure, not pixels:

- Desktop targets panes, direct manipulation and richer spatial context; name unimplemented wiring.
- Terminal uses text hierarchy, keyboard flow and honest capability degradation.
- Dashboard presents read-only observability and links to control surfaces.

One surface may omit an interaction only when its capability boundary is explicit and a valid
alternative exists.

## Governance

- Define ownership and change impact for each public component/token.
- Prefer extension over parallel copies.
- Deprecate with migration, usage evidence and a removal gate.
- Prevent undocumented local variants and raw-value escapes.
- Keep examples real enough to expose long strings, large counts and adverse states.
- Validate WCAG 2.2 behavior and applicable ARIA APG patterns without cargo-culting roles.

## Acceptance

Choose meaningful checks for the changed contract: behavior/negative paths, accessibility,
token generation consistency and representative rendered states. Do not add tests that merely
mirror low-impact styling. Distinguish prototype review from actual producer-to-surface proof.
Use deckent-design-critic with the assigned role; implementer self-review is not independent PASS.
A gallery or static specimen alone is not production wiring evidence.
