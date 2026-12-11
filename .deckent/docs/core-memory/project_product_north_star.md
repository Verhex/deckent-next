# Deckent product north star

Owner direction, 2026-09-21. This is the shared product and development decision context.
It describes the target and evaluation criteria, not proof that all capabilities exist.

Deckent is a customer-installed Agent Control & Execution Plane (owner 2026-10-07; formerly "Agent OS"):
it governs and executes, turning human or AI intent into authorized, isolated, coordinated,
verifiable work and durable business processes inside the customer's own infrastructure.
Sub-labels (descriptors, not the category): policy-driven agent runtime, governed execution, self-hosted agent control plane. Humans, AI agents and tools
use one typed application contract across SDK, MCP, CLI and other product surfaces.
A single person must be able to manage substantial work; teams and 10,000-person enterprises
must have the same quality foundations. Millions of users are design context, not measured capacity.
OpenAI, Anthropic, IBM, Michael Page, Google, Tesla and SpaceX illustrate the intended quality bar;
these names imply neither customers, endorsements nor proven suitability.

## Product criteria

- Enterprise-grade security, reliability, ergonomics and performance from each delivered slice.
  No MVP ceiling, reduced product ambition or permission shortcuts for solo users beyond the person's choice of
  verification level (owner 2026-11-10, 254): with one person and no organization policy, the person chooses the
  verification level of person-reserved decisions; the chosen level and each decision's evidence level are recorded
  and shown to the person as they are, and no surface presents a decision as better verified than its record.
  Lowering a verification or autonomy level takes the verification level in force; only an installation with no
  verification and no organization policy changes it by plain approval, shown to the person. Without verification,
  a program under the same OS account cannot be told apart from the person: a documented known limit, against which
  verification is the protection.
- Solo, team, on-prem, customer cloud and air-gapped deployment. Secure Core stands alone and is free;
  Team and Enterprise are paid, separately distributed packages that extend Core through its public
  extension points. Organization policy can narrow authority.
  Installation is the hosting/trust boundary; company is a scoped data boundary, not a filesystem root.
  Accepted scope: installation > company > optional site/unit > project > session; default one company.
- Human and direct-AI operation share identity, scope, policy, approval, error and result semantics.
  Persona, model advice and timeouts never grant authority. A user interface creates no authority; it makes the
  authority the person already holds easier to use. Organization policy can raise the verification level and never
  set it below the level the person or the product floor requires. AI agents, workers and MCP clients that deckent
  runs or serves never make or declare a person's decision; a program the service cannot tell apart is the limit
  stated above.
- Deterministic validated transitions, scheduling and effects have one owner and durable evidence.
  AI can propose intent and plans; it cannot bypass authorization or choose internal SQL.
  External model responses are probabilistic: do not claim deterministic outputs from them.
- Isolate filesystem, process, network and secrets; bound concurrency, queues, retries and resources.
  Cancellation, uncertain effects, crash recovery and safe delivery belong to the initial contract.
- Compact, modular implementation with explicit ports, dependency direction and version boundaries.
  Compactness removes duplication, not business capabilities. Entity counts are not quality metrics.
  Mutable business policy comes from registries/config; security and protocol invariants are versioned code.
- Optimize measured end-to-end latency, tail latency, throughput, cost and operator effort together.
  Record workload, environment and version; local test limits are not global product ceilings.
- Learning requires scoped evidence, evaluation and rollback; no silent cross-customer learning.
  Installed mechanisms, product wiring, verified behavior and accepted outcomes are separate claims.

## Development process and decision criteria

Preserve successful responsibilities and explain causes of failures from roughly 700 legacy iterations.
For each relevant lesson record source, failure cause, correction and a regression/negative proof.
Legacy is read-only evidence, not execution authority or an obligation to copy its structure.
Proceed through bounded, complete, reviewable responsibilities under ARCHITECTURE.md and PLAN.md.
Small implementation slices do not mean a small product. Avoid perpetual analysis and redesign.
Reopen accepted decisions only with explicit owner direction or new evidence of a material conflict;
explain what changed, the gain/loss and the smallest justified amendment before changing the boundary.
Owner decision 2026-09-22 accepts Mission → Run → Task → Attempt after approval/effect-policy
prerequisites; implementation remains separate. Additional business aggregates require their own
justification; the old mandatory seven-level hierarchy is not automatically restored.
`do` is a proposal/admission capability independent of Mission. Business processes use a versioned
operation catalog and existing Run/Task/Attempt authority; Mission templates coordinate their rounds
and waits. These accepted targets are not claims of shipped company/process/do implementations.

Every Jev decision consultation carries this exact shared context plus authored current stage,
accepted decisions, evidence, unknowns, next step and option tradeoffs. Compare options against
security, determinism, human/AI usability, scale, speed, modularity and migration cost; disclose gaps.
Do not equate enterprise quality with maximal machinery or prefer a rewrite without evidence.
Retain none_of_the_above and insufficient_information; advice is not proof or owner permission.
Only this curated public-policy context is automatically included, never arbitrary memory or source.
