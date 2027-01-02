---
name: deckent-design-surfaces
description: Design one deckent surface - agent runs, approvals, intervention and recovery; Desktop workspace and panes; Terminal, CLI and slash commands; or governance, roles, policy, audit, secrets and cost.
---

# deckent design surfaces

Load `deckent-design-dna` first, then read only the files for the surface in scope:

| Surface | Read |
|---|---|
| Runs, workers, tool calls, approvals, autonomy, intervention, failure and recovery | [agentic.md](agentic.md) |
| Desktop workspace: panes, tabs, focus, layouts, multi-window, scale factors | [workspace.md](workspace.md) |
| Terminal: TTY modes, keyboard, slash commands, logs, color tiers, piping | [terminal.md](terminal.md) |
| Governance: scope, principals, roles, policy, audit, secrets, cost, administration at scale | [governance.md](governance.md) |

A surface that shows autonomous work also needs `agentic.md`. Typography, color, components and tokens belong to
`deckent-design-system`.

## Rules for every surface

- An approval shows requestor, action, resource, scope, risk and downstream consequence. It also shows both the
  duration of the permission it grants and the expiry of the request itself; neither stands in for the other.
- Unknown, stale, unavailable and failed stay separate states; unknown is never displayed as allowed.
- Emoji are not interface icons, and no state depends on color alone.
- Name unimplemented wiring as a dependency. Each file lists its required output; finish with
  `deckent-design-critic` under the assigned role.
