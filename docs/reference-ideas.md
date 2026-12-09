# Reference ideas

[Türkçe](reference-ideas.tr.md) · [PLAN](../PLAN.md) · [Architecture overview](architecture-overview.md)

This page keeps ideas and methods seen in other projects during the December 2026 competitor analysis, grouped by the
[PLAN](../PLAN.md) item they could help. Every line is **idea only, no code copied**: code from other projects, MIT and
Apache-2.0 licensed code included, is never copied into deckent, and adding another project's package as a dependency is
a separate owner decision ([owner decision 257](../.deckent/docs/decisions/owner-decisions.md#owner-kararlari-2026-12-10)).

Nothing here is admitted work. An idea becomes work only through its PLAN item, with a law check and the owner's
acceptance before a card. A project name says where an idea was seen; it is not an endorsement, and none of these
ideas has been tried on an installed deckent release. ERP-related ideas belong to the separately distributed Enterprise
layer; Core gets no ERP-specific mechanism.

## Priority areas

Where deckent is stuck today, in this order:

1. **Restart recovery (open P1, W11):** rebuild execution state from durable history without repeating an external
   effect, and bind each checkpoint to its step and parent identity (Temporal, LangGraph, Hatchet, Substrate).
2. **BeUser calibration and measured cost evidence:** tie the evaluation score, failure class, duration and measured
   token use to the same attempt record (goose, Pi, mini-swe-agent).
3. **Desktop live stream gaps and slow consumers (Desktop S1):** compare a subscriber's cursor with the durable event head
   and signal a resync when the stream has a gap (Omnara, Paradev).
4. **Isolation follow-ups (D2):** set up an environment from an isolation profile and query the realized environment
   through a typed contract (OpenShell, e2b).
5. **Per-job spending ceiling:** reserve the budget before the work starts and verify the reservation in the same ledger
   transaction during recovery (Paperclip).
6. **Codex worker activation (U9F):** replay secret-free protocol traffic and report outbound frame drift by type
   (T3 Code).

## Ideas by PLAN item

### Now: Codex worker activation and the model gateway

- **T3 Code (pingdotgg/t3code):** replay secret-free protocol traffic and report outbound frame drift by type. Idea only, no code copied.
- **IronClaw (nearai/ironclaw), for the REALM-NET model gateway card:** send a tool's network egress through an
  authorized gateway and refuse the request when there is none. Idea only, no code copied.

### Next 3: Desktop S1, observation and chat

These came from roadmap slices 3 and 4, which decision 256 moved into S1 (with the device proof in S3).

- **T3 Code:** show the agent stream, scoped approvals and the write area in the same conversation. Idea only, no code copied.
- **Paradev (ParadevAI/Paradev):** page chat history by a durable sequence number and say why a resync happened. Idea only, no code copied.
- **emdash (generalaction/emdash):** keep the typed contract apart from the transport layer and define the identity
  boundary for a remote connection. Idea only, no code copied.
- **Happy (slopus/happy):** carry tool, usage and turn results in shared, versioned event schemas across clients; this also
  bears on a cancelled turn reporting a finished tool call as cancelled (inbox item IPTAL-ETKI-DOGRULUGU). Idea only, no code copied.
- **Omnara (omnara-ai/omnara):** compare a subscriber's cursor with the durable event head and signal a resync for a
  stream with a gap. Idea only, no code copied.

### Next 3: Desktop after S6 and the deferred slices

Decision 256 turns the agent and fleet screens into in-chat panels after S6 and defers slices 1, 2, 5–10 and 12–15.

- **Paperclip (paperclipai/paperclip), in-chat agent panel:** show the registered agent hierarchy as a read-only tree that
  fits the view size. Idea only, no code copied.
- **Paperclip, Run API ceiling and per-job spending:** reserve a cost share before the work starts and verify the
  reservation inside the same ledger transaction during recovery. Idea only, no code copied.
- **goose (aaif-goose/goose), scorecard and cost per agent:** bind the evaluation score, failure class, duration and
  measured token use to the same attempt record. Idea only, no code copied.
- **Pi (earendil-works/pi), cost per agent and provider observation:** merge provider events, token use and a sourced cost
  estimate into one view. Idea only, no code copied.
- **UiPath Maestro, scorecard and execution:** bind agent, automation and human steps to one process identity and collect
  their duration and failure measures. Idea only, no code copied.
- **IBM watsonx Orchestrate, agent catalog:** a discoverable catalog of versioned business agents and authorized
  operations inside the customer's installation. Idea only, no code copied.

### Next 3: post-beta productization A0–A7

- **AionUi (iOfficeAI/AionUi), A5 output review:** group tool calls and show recorded changes in a panel that opens inside
  the chat. Idea only, no code copied.
- **OpenClaw (openclaw/openclaw), A6 reusable work setup:** make context building and compaction choices selectable
  through versioned entries. Idea only, no code copied.
- **Letta Code (letta-ai/letta-code), A6 memory:** a bounded wait at turn end for a memory write whose scope was
  verified. Idea only, no code copied.
- **Sim (simstudioai/sim), A4 connector lifecycle and SA-6:** keep the connector definition, the provider's permission
  scope and the credential type apart in the record. Idea only, no code copied.
- **Strands harness SDK (strands-agents/harness-sdk), A3 human intervention:** stop a single call before its effect and
  bind it to a current, authorized human decision. Idea only, no code copied.
- **Workato IFS connector and Agent Studio, SA-6 and A4:** a sign-in and permission guide per connector, with the agent
  limited to registered operations. Idea only, no code copied.
- **Koordex (Internative), A4 and the customer journey:** produce an authorized report from local ERP data in the
  customer's infrastructure, then move to a task through a separate acceptance gate. Idea only, no code copied.
- **Netoloji E-Flow BPM, customer journey steps 7–8:** bind a human approval to a versioned ERP write and to read-back
  evidence of the target record. Idea only, no code copied.

### Open P1 restart recovery, checkpoints and concurrency

- **Substrate (agent-substrate/substrate):** resume an isolated environment from a versioned snapshot and reconcile
  external effects separately. Idea only, no code copied.
- **Temporal (temporalio/temporal):** rebuild execution state from durable history without repeating an external effect,
  and verify it. Idea only, no code copied.
- **Hatchet (hatchet-dev/hatchet):** keep the durable task definition apart from the executor and tie retry and resume to
  an explicit contract. Idea only, no code copied.
- **LangGraph (langchain-ai/langgraph):** bind step, source and parent identity to an execution checkpoint. Idea only, no code copied.

### Next 4: assignment and headless Brain

- **Portkey gateway (Portkey-AI/gateway):** evaluate verified request properties with ordered assignment rules and record
  why a choice was made. Idea only, no code copied.

### Next 7: policy module and assurance

- **HumanLayer (humanlayer/humanlayer), approval channel and remote decision design:** keep the approval view in step with
  typed records and verify the decision from the ledger before execution. Idea only, no code copied.

### Next 10: customer journey and IFS end to end

- **Boomi Agentstudio with the IFS REST connector:** keep the IFS connection definition apart from the versioned business
  operation and bind it to an agent step. Idea only, no code copied.
- **Camunda 8 agentic orchestration, M4 reconciliation:** model an agent task, a human decision and the failure path as
  explicit steps in a deterministic process. Idea only, no code copied.

### Next 19: ecosystem operations

- **OpenHands (OpenHands/OpenHands), ACP research and catalog health:** show the selected execution server and the sign-in
  state of the agents on that server separately. Idea only, no code copied.
- **Agent Orchestrator (OrchestratorInc/agent-orchestrator):** define the authentication state and a typed session-start
  contract separately. Idea only, no code copied.
- **Codex (openai/codex):** resume a session with its verified identity and receive tool calls and turn results as typed
  events. Idea only, no code copied.

### Next 18: native platforms

- **E2B (e2b-dev/e2b):** tie setting up an isolated environment, checking its network restriction and shutting it down
  safely to a typed contract. Idea only, no code copied.

### BeUser and the isolation queue

- **mini-swe-agent (SWE-agent/mini-swe-agent), BeUser sealed walk:** give each evaluation sample its own isolation and keep
  the patch under the attempt's identity. Idea only, no code copied.
- **OpenShell (ai-openshell/openshell), protected queue FIRECRACKER-REALM:** build an environment from an isolation profile
  and query the realized environment through a typed contract. Idea only, no code copied.

### Inbox: worktree permission journey

- **Vibe Kanban (BloopAI/vibe-kanban):** set apart, verify and clean up a Git work area under one manager that proves
  ownership. Idea only, no code copied.

## Not planned

Ideas with no matching PLAN item. They can enter the weekly inbox triage if the owner asks; they are not work.

- **Orca (stablyai/orca):** a one-time ticket and a server key fingerprint for mobile pairing. Idea only, no code copied.
- **Nimbalyst (nimbalyst/nimbalyst):** Markdown conversion and applying text changes in shared document editing. Idea only, no code copied.
- **opencode (anomalyco/opencode):** forwarding events without opening a network listener. Running the agent in the same
  process as the one that controls deckent is not taken, because it would remove process and secret isolation; only
  listener-free event forwarding from an isolated child process could be considered. Idea only, no code copied.
- **Celonis Process Intelligence:** offer process patterns drawn from authorized ERP history as sourced, read-only agent
  context. Idea only, no code copied.
