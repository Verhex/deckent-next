# Operator terminal surface — module note

Terminal contract v1, phases, tool lines, `@` index, TC-M harness (moved from ARCHITECTURE.md Packages 2026-10-05).
Kaynak/Source: ARCHITECTURE.md @58537c7f lines 690–842, 1005–1027, 1117–1127, 1268–1277; the original text below is verbatim; later dated additions are marked separately.

### Operator terminal contract v1 (accepted target, partial implementation)

The operator terminal is a presentation of the same typed operator actions as CLI, MCP and (later) Desktop,
not a second shell. Principal, scope, resource and policy travel with every turn; persona grants nothing.
Market notes live in the private proof record `TERMINAL-UI-LANDSCAPE`.

- **Regions:** banner, status strip (scope, chat model, busy/cancelling), work ledger (append-only chat,
  run, worker and notice rows), single input owner, hints. **Events:** `slash`, `submit`, `cancel`, `exit`;
  the slash catalog is data (`slash-registry`). **Composer (P2):** the single input owner is a pure reducer plus a
  small Ink view (unit `surfaces/core/terminal-composer`): grapheme/cell-aware caret, readline editing and kill/yank, multiline
  (Shift+Enter, Ctrl+J, trailing `\`; Alt+Enter while no turn runs), in-session history and Ctrl+R, atomic paste chips expanded on submit, a
  slash palette (typing filters by prefix, then subsequence; Up/Down select; Enter runs the highlighted command — a command
  that takes an argument completes to `/name ` and waits, a fully typed name runs as typed; Tab completes; Esc closes until
  the text changes; Enter without suggestions sends the text), `?` shortcuts, and an `@file` picker (T-L5, protocol v15: typing
  inside an `@token` opens candidates from the runtime service, debounced 60 ms with earlier lookups aborted; a single candidate is
  offered, never typed for the user; Esc closes it for that text and a late answer never reopens it; Enter/Tab insert the picked path in the form the
  submit parser reads back exactly: `@path ` for a plain name, `@"path" ` when the name has whitespace, trailing sentence punctuation,
  a leading `@` or `"` (only `\"` and `\\` are escapes; Astra 2134 R3); Enter on a typed-out name sends the line only when it is already
  in that form; a quoted query (`@"my f`) looks names with spaces up); it emits `submit`/`cancel`/`exit` intents only. Idle Ctrl+C
  clears a draft or arms exit (second press within 2 s exits); Ctrl+D exits on an empty idle line; while busy
  Esc/Ctrl+C cancel the turn. History and `@` candidates/attachments are ports; the surface reads no files. History persistence is the
  `terminal-history` adapter: private per-project `state/terminal-history.jsonl` (0600, no-follow, append-only, last 500
  entries, compacted when doubled), visible line only — entries that carried pasted content are never stored and secret
  shapes are redacted; `terminal.persistHistory: false` disables it.
- **Kimlik admission’ı (batch 36 R6):** interaktif açılış runtime/session yazımından önce kimliği ensure eder. `POLICY_UNAVAILABLE`, `POLICY_DENIED`, `SCOPE_UNKNOWN`, `ATTEMPT_STORE_VERSION` retleri `ADMISSION_DEFERRED` kümesidir: terminal açılır, eksik kimlik yaratılmaz; varsa doğrulanmış kimlik okunur, yoksa panel custody’sinde yalnız bellek-içi `unadmitted` kullanılır (saklanmaz, kullanıcıya gösterilmez, yetki değildir). Her yönetilen komut kendi kapısından geçer; invalid/relocated/locked/unsupported kimlik retleri ölümcül kalır. Tipli açılış bilgi notu ve follow `not-initialized` yüzeyi kabul edilmiş **IDENTITY-UX hedefidir**, henüz teslim iddiası değildir.
- **Opening order (alpha.60 B, P3 draw first; owner 2026-10-31):** before the first frame the launch keeps only config and scope, the
  retired-folder check, identity admission (on the launch-shell path below only scope format and the retired-folder check precede the frame; identity admission and the relocation stop follow it) (an integrity refusal keeps its text and exit 78, with no service, session, history or model
  effect), the chat plan for the banner and `--full-access` (MODES-3: that flag alone waits for the service and the grant before the frame).
  Everything else settles after the frame (`terminalCommand`, `cli-terminal`): one single-flight runtime start serves the opening and a
  turn's later start (BeUser M-09), bounded by the autostart's own `LifecycleDeadline`; its notices (started/connected, build skew,
  stale config) and the saved-conversation notice arrive as the Workline's `opening.notices`; sessions, composer history and project
  instructions are ports opened on first use (session presence follows `terminal.persistHistory`; the session store, the
  saved-conversation read included, opens only once the view is mounted and the start attempt settled, success or failure, keeping
  identity → service → session; the terminal awaits every started session open, read or write before it returns, so nothing is
  written after it reports done); the service watch is armed and the `@`
  index warmed when the start answers. **Send gate** (`openingGate`, `terminal-kit`): until the start answered and the first mode read
  settled, the status row says "Starting…" (`terminal.workline.statusStarting`), so its first "Ready" already names the mode (a mode read the service refuses is said in the mode's place, `terminal.mode.unread`, until `/mode` reads it), and a sent line waits behind one notice (`terminal.opening.wait`), in order (the controller runs one line at a time); Ctrl+C on it
  sends nothing; a failed start (deadline included) gives the waiting line its typed error and puts it back as the draft; `/exit`
  and `/quit`, plus local `/model`, `/provider`, `/help` and `/tasks` windows, never wait here. Their actions retain their own fresh admission checks. Slash-menu filtering already stays in the local composer. The first mode read (`useWorklineMode`) applies a stored full-access start mode with the launch rule (warning
  notice on the grant, error notice and standart without it) before any turn. **Setup after the frame:** onboarding is prepared once
  (`prepareOnboardingSession`: person check, one observation, settle) after the start settled; its waiting card opens by itself only
  while the person has typed nothing since the frame (checked after keys already received reached the composer, in the same step as
  the input hand-over, and again for input already buffered on the card's stream; a draft carried from the launch shell counts), otherwise one line says `terminal.opening.setupWaiting` ("Setup: N steps waiting —
  /setup", owner rule b) and typed keys stay the draft; a setup that could not be read leaves the view without `/setup`, as before. While
  a card holds the terminal, rows pushed meanwhile are held and drawn after it. When the view returns, the opening's setup observation is
  aborted (`OnboardingPort.observe` signal down to the setup probes): its probes are killed, no further step or settle write starts and that
  open simply has no setup outcome, so `/exit` right after the frame ends the process at once.
- **Launch shell (alpha.60 C, P4 shell before the host graph; owner 2026-10-31):** for bare `deckent` or `deckent --scope <id>` on a TTY
  (not `TERM=dumb`) whose presentation layers (`loadConfigTerminalLaunch`: the `terminal` section, language and data root, no registration,
  secrets or locks) name a scope that passes the terminal scope rule (`TERMINAL_SCOPE_ID_SCHEMA`, shared with the registered section) and renders
  unchanged through `terminalSafeText` (theme and banner from their vocabularies), keep the full-window layout and `clearOnStart`, and whose data root is not uninstall-retired, the CLI
  entry draws the full window before it loads the host graph (`launch-shell` in `cli` → `openTerminalShell` in `terminal-host`; its static
  graph reaches no engine, adapters, composition or Workline, pinned by `startup-graph`). The shell shows the banner (the model is a
  placeholder until the Workline reads the chat plan), the real composer and a "Preparing…" status row in the Workline's own frame; typed
  keys stay the draft and sent lines wait (at most `shell-limits.json` `queuedLines`, later ones dropped with one note). The Workline then
  takes the same open host (`openTerminalHost`: `setView`, one input owner, alternate screen, mouse/focus reports and restore), restores
  the draft and sends the kept lines in order through the send gate; the bar row does not move. A refusal after the frame (the relocation
  stop, identity admission) first closes the shell (1049l), then prints the same text with the same exit code (78). Inline layout,
  `--full-access`, no scope, a retired folder, `TERM=dumb`/pipes and `deckent terminal …` keep the earlier path.
  **alpha.61 startup candidate:** after the shell frame, `prepareTerminalSurface` loads the Workline's dependency groups through the
  surfaces package entry, draining input and flushing its render between groups. The CLI host then loads its existing dependencies;
  engine and adapter evaluation no longer share the same first import. This changes module loading only: identity admission, service and
  session order, theme probing, queued lines and the send gate keep their existing owners. Author PTY evidence is separate from
  assembled-release and native-terminal acceptance.
- **Entry (owner 2026-09-23, T0):** `deckent` with no arguments on a real terminal (TTY stdin and stdout, `TERM` not
  `dumb`) opens the interactive terminal, as does bare `deckent terminal`; piped or dumb terminals print help, and
  `deckent --help` is always help. The scope comes from `--scope` or `terminal.scopeId`; without either the typed
  `TERMINAL_SCOPE_REQUIRED` screen says how to set one. **Runtime auto-start:** when no service answers on the
  configured endpoint and absence is positively observed (absent socket, never-created state directory, or a refused
  connection — nothing listens on a crashed host's stale socket), an interactive terminal
  starts `runtime serve` of the same executable as a **detached background process** (no shell, no stdin, output
  appended to the private `runtimeLog` resource `state/runtime-service.log`, 0600, no-follow) and waits for a
  successful describe within `terminal.serviceStartTimeoutMs` (default 20 s); one monotonic budget covers the first describe,
  the launch and readiness, so a peer that accepts and stays silent cannot hold the terminal. `/service-restart` and flagless
  `runtime shutdown` carry one budget through describe, the shutdown answer, the wait for absence and readiness; running out
  is an unknown outcome (the command may still be admitted), never proof of stop or permission to replace the service. A peer that accepts but fails or stays silent may be a
  live incompatible or unhealthy service: it is reported (`LOCAL_RUNTIME_TRANSPORT`), never replaced. The launch is shown
  as ours only when the descriptor's `processId` equals the launched pid; a concurrent winner is shown as connected
  (Astra 2054 R2). The service keeps running after the
  terminal exits so runs and workers continue (owner decision after Jev 0198c77c abstained in effect); it stops with
  `deckent runtime shutdown`. An existing service is reused; an endpoint that fails ownership checks is never replaced;
  a start failure is shown in the view (`RUNTIME_AUTOSTART_FAILED` with the log path) and is not fatal. Piped line
  mode and other CLI/MCP commands never start a service; `terminal.autostartService: false` only connects.
  **Lifecycle (T0b, Jev 8bb2a0c7):** the service descriptor carries an optional `build` (source tree digest and commit);
  a compiled terminal compares it with its own build and shows a typed notice when the service runs another or an unknown
  build, offering `/service-restart` (governed shutdown, then auto-start) — it never restarts on its own, because runs may
  be in flight. **Lifecycle compatibility window (Jev 898c8af3):** `describeService` and `shutdownService` are accepted
  in the previous and the current protocol version ([16, 15] since v16; the window moves with each released version) and answered in the request's version; a client retries these two only, once per
  older version, when the connection closed unanswered — so an upgraded terminal can describe and stop a service started
  from an older build (for example, a v11 terminal handles a v10 service through the skew notice and `/service-restart`). A retry resends the same
  shutdown command and instance, never a new one, and every other operation — anything effectful — is current-version only. `deckent runtime shutdown` without command fields builds the governed shutdown command from the live
  descriptor; a service without `service.identity` cannot be stopped that way (`RUNTIME_SHUTDOWN_UNAVAILABLE` says how
  to configure identity and a shutdown grant) and the terminal banner says so. **Upgrade:** `runtime serve` upgrades an
  existing older ledger once at startup, before accepting connections and only under ledger and endpoint custody: the
  service first takes an exclusive kernel `flock` on the ledger's private companion file `<ledger>-lock` (created 0600 beside
  the ledger, opened `O_NOFOLLOW|O_CLOEXEC` by the local runtime socket native adapter, required to be a regular single-link
  file of the service user and re-checked by path identity after locking), then binds the kernel-owned abstract guard socket
  of its endpoint. Both are held by any live host of this build and released together (after admitted work settled, or by
  the kernel when the process dies). A second start against a live service — on the same endpoint or on another endpoint of
  the same ledger (`layout.resources.runtimeSocket` changed) — fails `LOCAL_RUNTIME_ALREADY_RUNNING` without naming the other
  endpoint (LEDGER-SINGLETON, owner 2026-09-28: one runtime service per ledger) before any backup or migration, and custody is kept until the listener is up (Astra 2054 R1). A consistent copy is written first
  (`VACUUM INTO` the `ledgerBackups` resource `state/backups/ledger-v<N>-<time>.db`, 0600, never over an existing file),
  then the normal single-transaction migration runs and the service reports from/to versions. A missing or current
  ledger is untouched; clients and read paths never migrate. Typed error responses carry bounded message
  parameters (≤ 8 keys, strings ≤ 512 chars; omitted for older lifecycle versions), so a remote error renders the same
  text as a local one. Idle stop: a service the terminal started itself stops through the governed stop after
  `service.idleShutdown.afterMs` (default 15 minutes) without requests or executions; a hand- or config-started service never does.
- **Adapters:** `deckent terminal workline [--scope <id>]` is the Ink view and requires TTY stdin and stdout
  (`TERMINAL_TTY_REQUIRED` otherwise); `terminal session [--scope <id>]` is line mode and also serves piped
  input. Slash input stays local, so `/status` answers locally and unsupported commands are reported without a model turn.
  Line mode returns the highest status seen before `/exit`, `/quit`, or EOF. Completed sessions and observations return `0`.
  A refused, cancelled, errored, truncated, or unfinished turn returns `1`. An unsupported slash command returns `2`.
  `terminal status|chat-plan|snapshot` are one-shot JSON/text reads. Ink/React are Core runtime
  dependencies pinned exactly; `NO_COLOR`, `--no-color` and non-TTY stdout render without colour.
- **Chat is one governed agent turn per message** (model rounds with tools in the full window; line mode keeps the single invocation
  described here): the `terminal.chat` config section names a declared
  catalog model and `maxCompletionTokens`; catalog revision and binding are read per turn; the turn goes
  through the runtime model client in the caller's `--scope` (same path as `models invoke`), so principal,
  policy, activation and spending apply. Abort (Esc, or Ctrl+C while busy) stops the wait and requests
  cancellation of that invocation. There is no direct/unmanaged HTTP backend and no silent fallback.
  Registered terminal chat failures show only their localized catalog message in rich and line-mode output; the raw code is not shown to the person (alpha.61 owner terminal test, finding 2). Script consumers use the CLI's typed JSON errors.
  **Streaming (S-STREAM, implemented end to end 2026-09-24):** runtime protocol `invokeModelStream` (since v11; the unwired
  composition driver `streamTerminalChatTurn` was removed 2026-10-18, the service, client and e2e tests remain): the same governed invocation as `invokeModel`
  (authorization, activation, reservation before send, settlement, durable command replay), answered by ordered delta
  frames and exactly one ordinary response frame. Delta frames are presentation: each ≤ `service.responseMaxBytes`, all
  together ≤ one more `responseMaxBytes`, coalesced per event-loop turn; when exhausted they stop for good, so the client
  always holds a prefix and completes the answer from the recorded result. This is an upper bound on buffered delta bytes,
  not strict per-write backpressure: the send loop may continue after a socket write reports a full buffer (Astra 2054). A replayed command sends no deltas and never
  reaches the provider again (a concurrent duplicate gets the pending receipt without deltas, engine-tested; the terminal
  composition reports that as `TERMINAL_CHAT_INVOCATION_PENDING`: still running elsewhere, recorded, not failed). Disconnect
  stops delivery only; the client sends the same governed cancellation command as the plain turn (the peer's session
  ends with its connection, so the service cannot cancel on its behalf). `openai-chat-http` v4 accepts `stream: true`
  with required `stream_options.include_usage` and parses SSE incrementally with the same deadline, redirect, model-match
  and tool-call rules; `responseMaxBytes` bounds the retained evidence prefix and the assembled `chat.completion` (with a
  wire digest in a `deckent_stream` block — the native object of a streamed call is assembled provenance, never the
  provider's verbatim body), and total wire bytes are bounded at 16× it plus 1024 bytes per requested completion token (4× the
  measured vLLM framing), so a long legitimate answer is not rejected after it was billed (an allowance, not a guarantee for
  every provider's framing); the bound limits bandwidth, not memory. The first invalid chunk (malformed, tool call, model change, usage over budget, data after `[DONE]`) ends the read
  at once and closes the connection (whether a remote provider then stops computing or billing is not proven by it); its
  cause is recorded only when every observed byte
  is retained (evidence `complete` means that, not that the provider finished), otherwise the reason is `response-limit`,
  because a semantic rejection cause is only claimed with complete evidence (S decisions, Jev aac0af98/e2faa91b).
  A stream without `[DONE]`, finish and usage is interrupted (uncertain, never retried). Streamed text is withheld while it could still begin an echoed bearer credential.
- **Rendering (P3, unit `surfaces/core/terminal-render`):** a pure `renderAssistantStream(state, delta, now)` state
  machine feeds the workline: a stream segmenter emits finished units (prose line, list item, quote, heading, whole fenced
  code block or table) to `Static` scrollback as they complete and keeps only the unfinished tail live (an unclosed
  fence renders live, is chunked into scrollback past 200 lines and is flushed on `done`, fixing the legacy freeze);
  a dependency-free markdown renderer (headings, emphasis, inline code, lists, quotes, links as label + URL, fenced code
  with a small built-in highlighter for ts/js/json/py/sh/sql/diff, width-aware tables, diff colouring) produces a span
  model resolved through the palette (`none` tier = no colour, ASCII glyph set). Reasoning deltas are narrated in one
  muted live line (tokens, seconds) that collapses to "thought for Xs" when the answer starts; reasoning text is never
  stored or sent back as history. (Note 2026-10-01: this is the terminal's history; the governed model-invocation content of
  a chat round still retains the provider's native response including its `reasoning` field — OpenAI-chat stream assembly,
  Anthropic thinking text. Owner 2026-10-01 (D5 A, Jev dc3c1d0b): retention becomes a scoped setting, default text not kept —
  reasoning digest, length and token count stay, a company may opt in to keep the text; the turn's streamed-reasoning prefix
  check moves to the digest; the retained response is then a documented redacted evidence form. PLAN REASONING-RETENTION.)
  A turn footer shows elapsed time, tokens and truncation/cancel/failure. The status row
  is one width-fitted line (scope · model · state · elapsed · queue · notice, dropped by priority, never wrapping).
- **Units (2026-09-24; TUI1 split 2026-10-07):** `terminal-theme` (generated palette, colour roles) ← `terminal-kit` (palette
  context, slash registry, `TurnDelta` stream contract) ← `terminal-render` ← `terminal-picker` (ArrowPicker) and
  `terminal-composer`; `terminal-ledger` (pure work-ledger model, `notice()`, run/worker/approval watches, bridge snapshot)
  ← `terminal-work` (work surface, slash dispatch, approval/cancel flow, cards) ← `terminal` (workline root, sessions, mode;
  its barrel re-exports the lower units); split by responsibility to keep each unit within the 2200-line unit budget.
- **Units (T3, 2026-10-07; `wave/tui-3`; released with alpha.11, PR #42):** `cli-terminal` (TERMINAL-LAUNCH, L0): the interactive terminal launch, ledger ports
  and terminal handler types, moved out of `cli`. Its own `TerminalLaunchContext` (the CLI `CommandContext` extends it). CLI commands arrive as
  ports (`runKernelCommand`, `mcpSlash`, `renderRunCancellation`, `runMcp`), so the unit never imports `cli`. The launch loads lazily
  (`launchTerminal`), which keeps the barrel off the Ink graph. Named `cli-*` because it calls `t()`; it also binds the panel ports
  (`configPanelPort`, `mcpPanelPort` with the localized trust question the CLI reuses) and the monitor window loader. `terminal-picker` adds
  the pure `pickerReduce` core (filter, paging, levels, scope step, blocked rows with a reason, numbered text fallback) and `ListPicker`
  (`windowed`, `initial`, `onState`, `maxRows`, `embedded`). `terminal-panels` (L4): presentation-only `/mode`, `/config`, `/mcp` windows (ports and words
  from outside; the settings picker of the panel controller; any argument keeps the text command; no window on TERM=dumb; `/mode show` is the
  text answer; superseded in the window by owner I-1, see "Typed arguments" below). TERM-PANEL (owner 2026-10-19, alpha.48): every panel window with a list (`/config` and `deckent config`, `/provider`, `/mcp`,
  `/model`, `/mode`, budget, cache, workspace, config records) is a `PickerWindow`: one title (the window's, then the levels entered,
  `Title › section › key`), one key-hint row (the list's words for its stage — list, filter, scope — or the panel's more exact ones), and one
  height at every level, with a filter, a locked row's reason (it borrows list rows, the rest ends in an ellipsis) and on the Loading/busy
  frame (`pickerWindowGeometry`); the embedded `ListPicker` draws neither title nor hints and pads its page, status row (filter · position)
  and reason row. `wholeBody` marks a body that is one text to read before choosing (the subscription's sign-in and consent steps, the
  use-now step): the list lends it the rows it does not need, so a text that fits is whole and the first Enter answers; one that does not takes a decision's room (`Window.tall`) while it holds the keyboard. In `/provider` an Enter
  that confirms nothing returns to the typed address with its text; a missing sign-in program is named before any choice with its next step and
  `y` looks again (`headlessLoginProgram`, no spawn); a connected model that can be used now is offered in the same window ("use it now" /
  "later") through `/model`'s own recheck and preparation (`pinSessionModel`). A non-embedded `ListPicker` (the workline's own list windows) is unchanged. `/mcp` adds stdio and HTTP servers (URL + masked headers; the registry validates), revokes trust with the grant, shows the
  person's `mcp-server` grant and offers `sandbox-net` first. `terminal-work/live-windows.tsx` + `terminal/workline-live.tsx` (L5): `/monitor`
  (the monitor's `MonitorBody` through `monitorWindow`, the monitor body stays behind its host port) and `/tasks` as
  modal live windows updated in place (Esc closes and stops the watch); a card, picker, `/resume` or settings window
  takes the screen and the live window returns after it. Config-change approvals speak in setting words in the approval window.
- **Bounded windows (TUI2 L1, 2026-10-07; `wave/tui-2`; released with alpha.10, PR #37):** unit `terminal-window` (← terminal-kit, terminal-render)
  owns the `Window` frame (title left, status right, body capped to the terminal rows and scrolled by ↑↓/PgUp/PgDn/Home/End, wrapped key
  hints, widths in display cells, ASCII frame with ASCII glyphs; `exact` rows keep commands/patterns/previews character for character)
  and the window stack: one input owner. TERMINAL-SABIT R2 (owner 2026-10-14; landed in alpha.36) focuses user-opened windows
  immediately. Automatic /do/turn cards and run/worker watches keep composer focus; Ctrl+O transfers it to the top layer
  (approval priority, then newest) and back. TERMINAL-SABIT-DUZEN slice 2 (owner 2026-10-18; security review of 6d458d9d): approval-priority
  layers (approval cards, `QuestionWindow`) take the keyboard by themselves, and so does the next queued decision when the shown one closes;
  only one decision is drawn at a time (`useDecisionQueue`, "n/total"). Every decision window (`decision` or approval priority) is gated in
  `Window`, fail closed: it counts keys only after `decision.json` `armMs` (300) with no key at all from the moment it became the visible
  input owner (`arming.ts`; each key while unarmed restarts the wait, a focus change or a new card instance re-arms; the hint row shows the
  keys only once armed — `terminal.decision.arming` before — so a person and a PTY test wait on the same visible signal, CI 2026-10-18); keys of one stdin read
  are gathered and looked at after the read — one event is a key press; several (escape sequence + letter, "text⌫y") are dropped whole unless
  the owner takes plain text right now (`burstText`: only an open reason field), and then only as text, never a decision — except a read of
  navigation keys only (↑↓, PgUp/PgDn, Home/End without modifiers: a held key or coalesced arrows), delivered as ordinary keys because they
  only scroll or move the highlight and never decide (armed and focused still required); a paste consumer stays active (paste never decides); Ctrl+O in a read drops it.
  For `carriedMs` after a key opened, answered or paged a question, a matching answer key waits `singlePressMs` for a repeat.
  This includes setup choices that only change a draft. A repeat cancels the answer and requires `repeatMs` of quiet or a different key.
  A lone press still requires the same choice and input owner, with the same drawn proof for an approval.
  A different key, paste, focus loss, resize, changed content or closing the card cancels the wait. The same rule protects onboarding.
  `DecisionCard` lists its
  answers through the shared question contract (`question.tsx`: ↑↓, Enter, Esc, option letters; `j` and `k` are ordinary letters since owner decision 111, and 1–9 answering with the shown row (owner
  2026-10-29) only once the card is armed; multi: Space toggles, a number only moves, Enter submits) with the highlight on
  No; session/always only as the service offers (G6). Yes/no letters belong to the contract, not the call site (alpha.58, BeUser walk16): a
  yes or no answer declares `role: 'yes' | 'no'` (never a hand `key`) and `optionKey` derives (y)/(n) in every locale for the row suffix and
  the shortcut alike; a CLI card with a role must offer exactly one yes and one no (`cliCardGate`, `CLI_USAGE`). The guided `deckent init`
  window, CLI cards (`askCliCard`), `DecisionCard` and the SIWC card all draw through it; a "Not now" beside a real No and true multi-choice
  questions (language, profile, tier menus) have no letters. The panel `QuestionWindow` retains Enter-as-cancel; onboarding has its separate
  decision-107 guard. Owner decision 108 (2026-11-14): every guarded `Window` (`decision` or approval priority) owns one ephemeral typed-text
  state. Every step that confirms or applies an effect is such a window: the project-instruction trust and init windows, the `/policy`
  preview (its rows are chosen through the Window, not through a child picker's own key handler), the `/config` protected-value
  preview, operations-baseline offer and record preview, an `InfoWindow` with choices (budget confirm, write-off), the number stepper
  (`ConfigNumberWindow`), and in every `PickerWindow` the scope stage (`/config` layer, `/model` scope) and every stage of a `confirm`
  list (budget confirm, cache migration, `/model` fix and shadow lists, the subscription consent list). A guarded list stage takes its
  keys only through the Window (`ListPicker` `guarded` + `keys`: its own key handler ignores that stage, read from the state ref, so a
  second Enter of the same stdin read cannot pass) and has no type-to-filter. A confirmation owner returns `true` only for keys it
  acted on, so the Window sees every other letter. Shift+Enter, like Ctrl/Alt+Enter, is a new line and never reaches a window's owner.
  Not confirmation steps: catalog and command lists with a filter (`/mode`, `/theme`, `/reasoning`, `/model` and `/provider` rows,
  `/mcp` actions), where typing is the filter and Enter takes the highlighted row of the filtered list, some at once; see the known
  limits. A window that stops being a decision forgets typed text. Each guarded window owns one typed-text
  state. A rejected burst, an unconsumed paste or an unhandled printable key starts it. Owner decision 109 (2026-11-14) refines early input:
  exactly one printable character swallowed as a single-key read during the entire unarmed period is remembered. Once armed, only the
  same character is delivered as a first key; another printable key starts typed text, and an unhandled repeat does too. Two or more
  early printable characters, a paste or a mixed/ambiguous read containing text start typed text. No owner-specific key knowledge is used.
  Only those keys clear the remembered character: its own repeat, typed-text entry, the plain Enter that chooses nothing, or a delivered
  navigation key. A focus round trip, a rejected read's re-arm and a new `inputRevision` keep it (as they keep typed text), so the card
  re-arms into the same repeat row; the swallowed press itself never answers any question. A new `inputRevision` is unarmed from its first
  render (`useQuietArming`), before the wait restarts, so the previous question's keys are neither drawn nor counted for a frame.
  The threshold of one is a code invariant; there is no new timer or persistence. While unarmed, including after
  swallowed input, the hint row always keeps `terminal.decision.arming`; armed with one early key it shows `.ignored`
  (EN "Key not counted: this card just opened · press it again" / TR "Tuş sayılmadı: kart yeni açıldı · yeniden basın"). Armed typed text
  shows `terminal.decision.typedText` through the shared
  EN/TR decision labels, so the requested Enter or arrow counts exactly when those words appear. Later printable keys (including answer letters, digits,
  j/k and space) never reach the owner. Plain Enter ends typed text or the remembered early key without answering and shows `terminal.decision.unchosen`
  (EN "Nothing was chosen." / TR "Hiçbir şey seçilmedi.") followed by the normal key hints, until the next handled key or re-arm; arrows
  and PgUp, PgDn, Home and End end it and restore plain key hints, without that note, and are delivered normally. Esc, Ctrl+C, Tab, Ctrl+Y copy and Ctrl+O retain their meanings. Ctrl+Y and Alt+y alone are not text;
  an ambiguous coalesced Ctrl+O+y read containing a printable letter starts typed text and never decides (fail closed). An open reason field
  (`burstText`) and non-guarded entry windows retain text editing. The first answer key on an armed card still answers immediately;
  Enter without prior text or a remembered early key still accepts the highlighted row. The owner-accepted residual is the same offered
  character twice with a quiet pause while a card opens (including `a` for an offered Always grant), plus the unchanged first-key rule on a ready card. `armMs` (300), burst classification and paste rejection are unchanged.
  Setup keeps its `Window` mounted and changes `inputRevision` to re-arm each new question, retaining text typed while an answer was
  being applied; no setup-local flag or ignored-text callback remains. SIWC still mounts a new `Window` per stage. Workline, CLI-card,
  setup, SIWC and standalone onboarding-provider hosts supply catalog words. No typed state is persisted. In the full window a focused decision takes the bar's place (`BarSlot`, composer kept
  mounted). Proof: `TERMINAL-SABIT-DUZEN-2026-10-18/race-*.txt` (failing first), `terminal-decision-race.test.ts`. While a card waits behind the composer (after Ctrl+O back) it shows `tui.focus.decide`.
  Standalone windows retain their modal default. TERMINAL-SABIT-DUZEN (owner 2026-10-18; the Claude Code fullscreen renderer's model,
  https://code.claude.com/docs/en/fullscreen): on a TTY `runTerminalWorkline` renders on Ink's alternate screen with incremental line
  updates and `FullscreenWorkline` (terminal-window) is exactly one frame tall (rows − 1 on win32, Ink's Windows-console clear): chat
  viewport (flex, bottom-anchored), windows (capped at half the frame through `reservedRows`, internal scroll) and decision cards (as tall as their text needs, leaving one conversation row and the blank one), the composer, and
  a fixed-height information region (`fullscreenInfoRows`: state row; Active work summary or the full-access line; focus hint). The
  bar's row therefore depends only on the terminal size and its own draft height. `ChatViewport` draws the bounded `LedgerBuffer.history`
  (`terminal.viewportRows`, default 2000) through a pure anchor model (`viewport.ts`: follow, PgUp/PgDn half view, Ctrl+Home,
  Ctrl+End re-follow, a "lines below" row while anchored); rows are laid out once per width by `renderToString` with the providers
  `Static` used (`workline-transcript.tsx`), outside React's render (a nested reconciler pass crashes Yoga), so only shown rows are laid
  out. The opening banner and the how-to line are the first viewport block; on exit the conversation is written to the main screen
  (native scrollback); `/clear` resets the view and sends ED 3 only. Mouse (owner 2026-10-18, Claude Code fullscreen model): SGR reporting
  (?1000/?1002/?1006; never ?1003) only while the full window is shown, switched off on unmount/abort/error/process exit; `mouse.ts` takes
  reports out of the input before Ink parses it (wheel → `WheelContext` → three lines a notch; left press/drag/release → `PointerContext`;
  every other report dropped), so no mouse event reaches the composer or a card. Selection (TERM-POLISH, owner 2026-10-20; Claude Code
  fullscreen "click and drag … copies automatically on mouse release", code.claude.com/docs/en/fullscreen read 2026-10-20): click and drag
  over the conversation highlights it with the shared selection style (brand foreground/background pair in dark/light truecolor/256,
  reverse video otherwise; `selection.ts`, content-anchored by block key/line/cell, so streaming or the wheel
  never moves it); the release copies exactly the displayed (secret-projected) text, SGR and trailing padding removed, as one OSC 52 write
  (`osc52Copy`) from `runTerminalWorkline`, and the hint row shows `terminal.viewport.copied` for 4 s (fixed height). A plain click or any
  key but the scroll keys clears it; a press outside the drawn lines starts nothing; a drag past the view clamps (no autoscroll, no
  double/triple click). Unlike Claude Code's local path (pbcopy / wl-copy / PowerShell `Set-Clipboard`), deckent writes only OSC 52: no
  process is spawned and nothing but the person's selection reaches the clipboard. Native selection stays on the terminal's modifier
  (Shift; Option in iTerm2) and `terminal.layout: inline` captures no mouse at all. Spacing (TERM-POLISH): `stepSpaceBefore`
  (terminal-work) is the one rule — a row gets one blank line above it when it is a tool step or follows one — used by `Static`, the
  transcript blocks and `AssistantLive` (`spaceBefore`; the running call carries its own blank line), so a landing row never jumps. Jump to latest: while anchored the last row counts new
  entries ("↓ N new messages · End") or lines; End/Home jump while anchored (Ctrl+End/Ctrl+Home always), streaming never moves the view. `terminal.layout: inline` (and non-TTY / TERM=dumb) keeps the R3 inline layout: the live area bounded to rows − 1, the
  measured footer never shrinks, completed records print once through Ink `Static` (no live-area transcript replay). Composer draft rows follow the caret.
  Slice 2 active work strip (`terminal-work/active-work.tsx`; in the full window one `ActiveWorkSummary` row under the bar, the list above the bar only while Ctrl+T selects it): a footer view over the running /do (planning, waiting with approval
  time left) and the Runs `useRunCompletion` registered (state from the same snapshots; finished rows leave once opened). It owns no
  execution, poll or authority; its clock ticks at the inspection heartbeat. Ctrl+T moves the one input owner to it while no window
  holds input; Enter on /do is the Ctrl+O transfer to its window, Enter on a Run opens the `/run` window via the task-action FIFO.
  Rows (owner 2026-10-17): one line each — title (the work input's Brain title, else the first task line with whitespace collapsed,
  cut to 48 cells after secret masking) · short run id · model or task kind (+N tasks) · state (a parked Run adds its reason) · age
  since this session registered the Run (RunView carries no admission time; adding one is an open cross-producer contract decision).
  Every unfinished Run stays; at most the three most recent finished ones show, and a finished Run also leaves once `/run` opens it
  or `/runs` lists it. Hours carry minutes ("2 sa 18 dk" / "2h 18m"). The `/run` window names a park reason, failure code and note.
  NATIVE-BAGLAM (2026-10-14): the strip's records (/do, waiting deliveries, admitted Runs) also reach the model as a bounded note on the
  latest sent message only (`terminal-work/active-work-note.ts`, English protocol text, marker stripped from resume/fresh-context displays);
  the strip itself is unchanged and the note grants nothing.
  Read-only diff (alpha.46): `DeliveryPreview.diffs` (bounded per file by `deliver-port.json`) feed a file list + hunk view inside the same window; viewing is inert for delivery.
  TESLIM-PENCERESI (owner 2026-10-14; landed in alpha.36): unit `terminal-delivery` (← terminal-window, terminal-render) owns the delivery
  window over a `TerminalDeliveryPort` that `delivery-port/deliver-port.ts` (Ink-free unit with the pure delivery contract; KG9 F3) builds from the CLI's own handlers (inventory, patch preview,
  integration check/prepare) and the composition's `interactiveDeliveryHandlers(answer)` (the TESLIM-GUVENLIK port; installed only by
  the CLI composition, never SDK/MCP). A tracked Run's accepted work-input task with `deliveryOutlook: awaiting-delivery` opens it once in
  the background; `/deliver` (fresh /runs read model) and the strip's "awaiting delivery" row open it in the foreground. One window at a
  time; it yields to cards, pickers and slash windows and replaces the live window. `y` records a one-shot consent of the shown card;
  the port's answer consumes it only on the same operation, scope, Run, Task, command, file set and base (adoption: branch and commit),
  otherwise it shows the port's exact card and waits (bounded by `approvals.sessionTtlMs`) for a fresh `y`. Ids are fresh per window
  opening. No autonomous delivery; an owner-set rule broker would implement the same `EffectConfirmation` port.
  Y1 (owner 2026-10-14): with `execution.adoption.verification` the branch's `y` opens a `verify` stage over the port's read-only
  `verificationRuns` (inventory Run ids → `inspectRun`, one task of the configured kind, accepted; bounded by `deliver-port.json`
  `scanRuns`); `adopt(…, verificationRunId)` adds the kind from config like `task integration-adopt`. A verification refusal returns to
  the stage with a fresh adoption id. Result lines and the summary carry the delivery and adoption command ids for CLI rollback.
  Keys use both `useInput` `isActive` and immediate focus guards; composer submissions only enter the existing FIFO, never approve.
  The Workline output adapter removes ED3 only from Ink's ED2+ED3+HOME resize/overflow clear; the explicit `/clear`
  HOME+ED2+ED3 command is preserved. Pipes and TERM=dumb bypass this adapter and retain the line fallback.
  Ink `useFocus` is deliberately unused (it takes Tab/Shift+Tab/Esc). The stack is a
  view concern; which decision is legal stays with the panel controller. `PanelPresentation` has a generic `{kind:'window'}` (y/N or
  close); `/service-restart` confirms through it. The approval window (`terminal-approval/internal/approval-window.ts`) shows what the decision rests on first (what, where, risk, undo, then a change of up to `GLANCE_ROWS`; a longer change follows the request's other facts); it has nine labelled
  fields from what the producer already sends (tool/target from the call's own `tool.started`, client-side; the sealed binding line
  as fallback) and catalog dictionaries keyed by the policy cell; raw ids, digests and cells only in its details; Tab adds a reason
  that reaches the decision command's `reason` with `approverNote: true` (APPROVER-NOTE, owner 2026-10-07, v21): the sealed decision — v3 only
  for such a note, every other decision stays v2 — keeps it whole (audit), and the turn gives it to the model on allow (after the call's result) and on deny (after `denied-by-owner`), labelled
  as the approver's own words, JSON-quoted, at most `approvals.approverNoteMaxChars` code points (default 500; a cut says so) and through
  the model-ingress projection (hidden code points marked and recorded, a hidden payload withheld). No typed reason: the default sentence,
  unmarked, and the model's text is byte-identical to before. MCP tool calls share the turn's approval port; the MCP trust card has no
  model-facing result, so its note stays in the record only. **REVERSIBILITY** (owner 2026-10-07, Jev 8cc5e230; v21 `approval.requested.undo`):
  the producer names the card's undo word by what the call is (`agentToolUndo`, engine approval; vocabulary `AGENT_TOOL_UNDO`, domain):
  edit/write `unverified` (no Core tool keeps the earlier content), shell `may-change`, destructive shell `irreversible`, fetch/read
  `no-change`, MCP from the pinned definition's `readOnlyHint`/`destructiveHint` ("the server says …", `server-silent` without one); never
  "reversible" without evidence (only a catalog operation's declared compensation says yes). A stored card without the word gets the same
  classification from its tool and cell (never for MCP: "not declared"). **POSTURE** (L1 D2/D4; v21 `approval.requested.posture`): a shell
  card carries `{realm, containment, project, git, network, passedOver}` from the chosen realm and the call's write view (`shellPostureFacts`,
  host-shell); the window words it in EN/TR. **Card fields as data (Astra 2431, L1 D4 closed; v21 `approval.requested.call` and `previewCut`):** the
  producer sends the whole shell command with the classifier's tier and reason, an edit's target and line counts, a fetch URL/host/allowlist,
  an MCP server/tool, and a cut preview's facts; the window parses no preview text. A command longer than three rows shows its first rows,
  "N more lines — the whole command is below (↑↓ scrolls)" and a "Whole command" block with every row (never cut); the producer's preview
  follows whole — no line is taken for metadata and dropped. Without producer fields (an older service, a stored card) the window shows the
  call's own line (which marks its 200-character cut with "…"), says the detailed fields are not available, and shows the preview whole. **DENY-WORDING** (T2-FOLLOWUP): a call whose card the owner declined
  (`approval.settled` deny for that call) prints "you declined" / "sen reddettin" in the muted tone; a policy rule's refusal keeps "denied by
  policy" / "kural izin vermedi". A call the owner allowed but policy denies on re-evaluation (contract §2) settles `allow` and is refused by
  policy (`error=denied-by-policy (approved, …)`), so it reads as the policy's refusal.
- **Local/free models** use `openai-chat-http` with an operator-declared `operator-static` tariff (v1: zero rates only).
  A literal zero tariff whose every declared endpoint is a literal loopback address runs without a money budget (owner 2026-10-09);
  a frozen scope account still refuses it, and a zero tariff on any other host keeps the budget gate. A responded call settles
  `settled-local 0` in the spend ledger. Positive chargeback rates need a separate measurement basis.
- **First installation and later folders (owner 2026-11-03, A62-FIX6):** a fresh witnessed policy/identity installation registers its source
  through the existing typed register application when no global source record exists. Guided `init` and onboarding share this owner.
  Later folders offer the session card and revocable model use. Existing installations remain explicit: the setup offer names
  `deckent terminal attach --register --apply`, run in the installed folder; it resolves the configured scope, previews and asks for person confirmation.
  ChatGPT's selectable provider row carries the registry's beta presentation; full Claude/ChatGPT agent parity is planned for alpha.63.
- **First work after setup (owner 2026-11-02, A62-FIRSTTASK):** first work is not an onboarding stage. A separate, unnumbered welcome
  offers a project description, scanning existing visible files for suggested configuration, or a typed first task. The first two use
  EN/TR catalog prompts and enter the ordinary chat queue; they propose configuration, with no new write authority. A model-less
  opening names `/provider` in one line. An unsent normal message remains a draft; no model card opens automatically. A historical
  first-task marker also suppresses the new welcome on later opens. A welcome alone is never counted as a pending `/setup` step.
  **Step counter (acceptance walk A3, 2026-12-07):** a step that leaves the list unseen (the image card counted ahead for a deferred work
  card) counts as done, so the last card always reads M/M. The total comes down only once, by exactly the steps a connected subscription
  folds: when the work card offers a subscription connected in this session, the ready step its choice confirms (R8f) and the image card
  counted ahead are no longer counted (1/5, 2/5, 3/4, 4/4). "Change" to a host CLI brings them back; the total may then grow.
  **Welcome input (owner 2026-11-02, A62-FIX3):** only this choice card yields to a printable key or paste: it closes as Later and
  returns the triggering input and subsequent keys to the composer in order. Its choices, prompts and seen-marker owner stay the same.
  **Card input (owner 2026-11-02, A62-FIX4):** every onboarding card ignores arrows and Enter for `presentation.json`
  `cardInputGuardMs` (initially 500 ms) after its first render flush; Esc still means Later. Only the welcome choice card yields to
  typing; permission, security and person-witness cards retain their authority and confirmation rules.
  Owner decision 107 (2026-11-14): on choice-only onboarding cards, ignored typing or paste also blocks the next Enter and shows
  an EN/TR hint; Enter again or an arrow followed by Enter chooses normally. Paste content never selects a choice. Welcome and
  text-entry cards keep their input behavior; the render-flush guard is unchanged.
  Worker setup and Git are not prerequisites for ordinary terminal turns. A `/do` refusal may use the normal turn directly only when
  the existing `localRunOffer` predicate permits that exact refusal, with fresh policy/profile/pool-pause recheck before the turn.
  Missing model: a single `/provider` direction; other refusals keep their own path. Mode, sandbox, tool approvals and invocation
  spending still apply. Human terminal notes omit diagnostic code prefixes and render registered failure codes through the catalog;
  the original service notes, typed receipts and JSON/inspection data remain intact. Setup reads budget state only for a metered connection: the exact scoped invocation profile's `billingAxis`
  wins over legacy provider-kind billing. Subscription and local profiles need no setup budget; metered tariffs, reservations,
  capacity, frozen accounts and settlement remain governed by the existing invocation service. These are source behavior contracts;
  author fixture/PTY evidence, independent batch review and assembled BeUser acceptance remain separate.
- **Delivery fit (SESSION-RESULT-LIMIT-2026-09-28):** the worst-case delivered size of every declared provider profile —
  `modelInvocationNativeResponseUpperBound` (one formula shared by the adapters) plus the same arithmetic as
  `assertInvocationDeliveryFit` — is reported ahead of time by `deckent doctor` (`modelInvocationDelivery`, unconditional, `[]` when
  clean) against the runtime-service and MCP surfaces. Human output emits one EN/TR line per finding with profile, exact model,
  scope, surface and required/available delivered bytes; remediation names `service.responseMaxBytes` for runtime-service or
  `mcp.responseMaxBytes` for MCP, or the profile's `limits.responseMaxBytes`. Available bytes are envelope-adjusted result capacity,
  not the raw configured frame limit. `models activate` refuses the admission when a profile is already declared for
  the reference and can never deliver on some surface (`MODEL_ACTIVATION_DELIVERY_UNFIT`, before `app.admit()`, no claim or ledger
  effect), carrying the first finding's profile, surface and byte values in its typed error. The check lives in
  `engine/core/model-activation` / `engine/core/model-invocation`; composition only wires the surfaces
  (the MCP capacity comes from `adapters/core/mcp-transport`, never from the surface layer). A profile declared later, or a
  `service.responseMaxBytes` lowered after activation, is reported by doctor only (the one ongoing authority).
- **Inactive invocation:** `/do` planning and terminal chat share the invocation application's `MODEL_NOT_ACTIVATED` refusal
  when the exact model has no activation record or is inactive in the caller's scope. EN/TR text identifies the versioned reference
  and scope and offers the existing `deckent models activate` command or `/model` panel (CLI exit 1). Digest/catalog conflicts
  retain `MODEL_INVOCATION_ACTIVATION_CONFLICT`; binding conflicts retain their own code. No fallback or automatic inactive-model
  activation is introduced. These are source behavior contracts; local author checks are separate from installed/live acceptance.
- **Ledger:** run/worker rows come from the same inspection handlers as `run inspect`/`workers list`.
  TTY `/runs` reads the same inventory into a scrollable list window (SW-2, alpha.15); it does not create or cancel a run. Y1 (owner 2026-10-14): with the ledger port `controlRun` (cli-terminal over the CLI's `applyRunLifecycle`) and `runControl` words the list has a selection and `h`/`r`/`c` (hold, resume, close parked) keys offered by observed state, plus `a` (answer a waiting
  task, alpha.54 BR2); `terminal-work/run-control.tsx` owns the list, the y/N `DecisionCard` (Tab hold reason) and the loop; results and typed refusals stay above the list until Esc. Line/CLI text producers are unchanged.
  Chat text is not run truth. **S18/S18B/S18B-AUTH (batch 36):** üretim yolu runtime SQLite ledger’ına salt okunur `fs.watch` + heartbeat takibidir; servis tek yazardır, okuyucu outbox silmez/etki açmaz. `inspectMonitor` ile ortak principal/scope/policy kapısı okuma öncesi ve takip boyunca yeniden değerlendirilir; ret/veri bağlamı değişimi takibi durdurur. R4 yetkili açılış snapshot’ı, sıra boşluğunda resync ve reconnect başlangıç cursor’ını; R5 çalışan worker’ın canlı panel gözlemini korur. Takip portu olmayan tüketici bounded single-flight poll kullanır. The Ink `Static`
  printer only appends; compaction starts a new epoch so rows past any count keep printing.
- **Work surface (P4, 2026-09-24):** worker cards and a bounded live panel (dynamic region, shown while the `/tasks` window
  is open, fed only by that single-flight poll or `followWorkers`) render one line per worker from the `activity`/`usage`
  of `inspectWorkers` (`worker 2 · claude <model> · editing src/x.ts · 12 s ago · 18.4k tokens (cache 83%)`): phase text
  from `cli.worker.phase.*`, age = observation time − host `receivedAt` (never `atMs`), truncated/dropped markers, a
  finished/failed session labelled "worker reported"; `starting` with unmapped events is muted progress, not an error.
  TTY `/transcript` picks a worker with an attempt, then reads the sealed transcript through the `task transcript` producer (`read-output`; denial
  and unsealed attempts are visible in a window). The complete body pages by keys; typed identity/page arguments are refused in TTY. `/approvals` opens an arrow-key picker of pending items (runtime `listApprovals`; Enter opens
  the highlighted item's y/N card, Esc closes); TTY typed selection is refused. A clear-session row opens an explicit confirmation before clearing this session's standing answers. The decision goes through runtime `decideApproval` (same peer-authenticated live-session path as
  `approval decide`). Only a single typed `y` approves; `n`, Enter, Esc and Ctrl+C deny; an `/approvals` card has no remember/always key
  (the standing-scope keys `s`/`a` exist only on in-turn tool-call cards the service marks, PERSISTENT-APPROVALS G6 below) and there is no auto-approval. Pending approvals are announced on the heartbeat (one bounded page per tick, rotating), on by
  default whenever approvals are wired, never more often than every 10 s (lead integration decision; tests may override).
  TTY `/cancel` picks only non-terminal runs without a pending cancellation, refreshes the selected run, then asks through the existing card and calls `run cancel`
  against that refreshed revision. `/run` picks a human-titled run and opens state/tasks/attempts/delivery sections with muted short identities. `/workers` opens the same rows as the watch body, with the complete list scrollable.
  A job, approval or information window that only closed leaves no line in the conversation; a decision, a changed run, an ended run and a delivery each leave one plain system line that names the work (its ids stay in the card details, `/runs`, `/run` and the records); cards, results, watch startup/delivery and background approval notifications no longer append ordinary notices or cards to chat. Watch delivery appears in its status row (none for a refused feed), approval notifications in the status strip; `/watch-stop` calls the same close path as Esc (alpha.59 removed `/watch-stop` with `/watch-workers` and `/watch-runs`; Esc on `/tasks` is that close path now).
  Total runtime is not present in these query DTOs: existing age means last worker event age, never invented elapsed runtime.
- **Slash windows (SLASH-WINDOWS, owner 2026-10-08; SW-1/SW-2/SW-3 on `wave/slash-windows`; released with alpha.15, PR #46):** `terminal-window` owns
  `InfoWindow` (projects every visible model word through the workline's known-secret / human-text projection before layout, choice ids
  unchanged — `projectInfoModel`; SW-3 list windows do the same through `projectSlashPickSpec` / `projectPickerTree`, Astra 2456 P1-2; typed `InfoWindowModel`: sections of bold-key rows, chips with shape and word, muted shortened identities, lists, tables,
  choices; Esc/Enter/q close) and `SystemSummaryLine` (`◆ deckent system` / `# ` in ASCII, `systemRail`/`systemLabel` roles, wraps rather than
  truncates). Bare `/help` `/status` `/usage` `/doctor` `/scope` `/context` (SW-1) answer in information windows filled by terminal-admin
  (`terminalAdminPorts(...).info`, `/doctor` from `deckent doctor --json`, `/usage` budgets picked from `provider_spending`); `/help` lists the
  whole registry under its groups and runs the picked command. `/reasoning`, `/scratch` and an unknown command (SW-3) open list windows; the
  unknown window says commands are English, offers at most one nearest command (`nearestSlashCommand`: prefix, else the edit distance in
  `slash-suggest.json`; none for a tie or a non-English word) and always ends with "All commands…", which opens `/help`. `/mode` opens the mode panel with a "Now:" header; `/resume` is a
  picker; `/clear` erases the visible screen and the terminal's scrollback (home + ED 2 + ED 3, owner 2026-10-08; only on a TTY, never on TERM=dumb
  or to a non-TTY; NO_COLOR does not stop it: the composition's `clearScreen`) and starts a new `<Static>` epoch. Hosts: the panel controller keeps the job, approval,
  resume and settings windows; `useWindowSlot` (terminal) is the one local slot for information and list windows. Every window is a `Window`
  in the one stack (single focus owner); the controller's modal card or picker hides the slot until answered (approval priority). The status
  row reads Ready while a slash window waits. **System summary line:** `systemSummaryEntry(text, level)` (terminal-work) is the only factory
  and `LedgerEntryRow` the only render point; the `/mode` change line (window and Shift+Tab) and a feed access refusal / missing identity
  (error tone, once per text, even with no watch window open) use it. **Typed arguments (owner I-1, Jev b1e8286f):** with window words (`WorklineLabels.windows`, absent on TERM=dumb) a slash command typed
  with an argument runs bare in every host (slot, panel controller, watch windows, `/config` included); the window it opens shows once "Typed
  arguments are not used in the terminal; choose in the window." (`WindowNoteContext`, consumed when that window closes, never on an approval
  card); the typed text is never shown, and it is stripped before the queue, the queued-lines list and the composer's input history (recall and
  the persistent port keep only `/command`; Astra 2456). Without window words SW-1/SW-3 keep the text command, SW-2 job windows open bare and `/monitor <args>`
  stays the text command. Line mode and the CLI keep arguments. Exceptions in the window: `/do <text>` and `/copy [n]` keep their typed
  argument (`src/surfaces/core/terminal/internal/workline.tsx:600`). **Opening (owner I-5, Jev 59f75361):** the first surface snapshot leaves one
  system line when runs or workers are active ("Work running: N runs, M workers · /runs /workers"), nothing when idle; the approval count
  stays in the status row. Settings windows (`/model` pin, `/config`, `/mcp`, `/provider`) report through the same system line.
  Proof: external `proof/SLASH-WINDOWS-2026-10-08/` (`SW1/2/3-WORKER.md`, `INTEGRATION-WORKER.md`, `INTEGRATION-DECISIONS.md`).
- **Local inference serving** (`inference_serving`, `deckent inference plan|budget`) is a separate
  configuration card: pure capacity/launch estimates with loopback-only publish. `loopbackMetricsUrl` only
  derives a loopback `/metrics` URL. `deckent inference metrics` reads that URL through the bounded
  inference-metrics adapter (loopback only — the name `localhost` is resolved and every answer must be a valid 127.0.0.0/8 or `::1` address before contact, then connections go only to the checked addresses, in answer order after a connection failure; one total deadline covers resolution and every attempt, and a late answer starts no connection — the profile's metrics limits, no redirect follow) and never
  through a surface fetch. deckent does not start the server. `previewEmptyInferenceSlot` is an empty-budget estimate and
  is not Run admission. MCP `inference_plan` and `inference_budget` are the same read. The Desktop bridge
  snapshot carries work rows only (no chat content) and is not a live file channel. İzlemeler
  S18 üretim ledger takibiyle beslenir; `followWorkers` / `followRuns` portu bulunmayan tüketicide bounded single-flight poll kalır.

**Terminal turn phases (TL-A, 2026-09-28).** Protocol v15 is unchanged. The runtime service emits no phase event; the terminal derives
"the service is summarizing" from the `context` event it already receives, the history it holds, the engine's compaction rule and the
service's admission values from the same configuration; the engine alone decides and compacts, the mark is presentation (a parity test
runs the real service). Live lines: "model is preparing a response · Ns", "summarizing earlier messages · Ns"; the status row shows
"Esc cancels" while a turn runs. On Esc the engine's closure note never reaches the surface (the socket closes), so the footer names the
stopped part from the client's stream state (`compaction` | `model` | `tool`); a summary stopped halfway is not kept and the screen says
so; a completed summary is kept. Reasoning streams as a dim, sanitized (`terminalSafeText`) 2-line preview, never printed to the
scrollback nor added to history; `/reasoning [on|off]` toggles the preview for the session (default on). Limits: against a service of
another build or configuration the mark can be wrong until `compacted` or the first model delta; the chat-turn admission is one pure engine function (`agentTurnAdmission`: output reserve, 2048 safety reserve, request bytes and
next-request reserve) used by both the service and the terminal; it sits in the engine next to the compaction rule because composition
may not call domain decision functions. The compaction predicate itself is still expressed twice (engine loop and terminal), guarded by
the parity test.
**Tool lines and read limits (TL-B, 2026-09-28).** The terminal derives a display target (grep/glob pattern first) and a finished-call
result summary ("12 matches", "243/269 lines, more available") client-side from `message` events already on the wire; the engine's `describeAgentCall` — the C12 approval `resource` — is unchanged byte for byte; the terminal renderer (`surfaces/core/terminal-render` assistant stream) derives both from the `message` deltas the turn already
streams, with the derivation functions in `surfaces/core/terminal-kit`; the terminal agent stream in composition carries the engine's
target only and imports surfaces as types only, so composition (SDK, runtime service) never loads the surface layer (Ink/React) at
runtime — guarded by `tests/contracts/composition/sdk-import-graph.test.ts` over the built `dist/index.js` graph. Read results default to 64 KiB (`terminal.chat.readResultMaxBytes`,
1 KiB–1 MiB, chat schema 1 unchanged); `grep` accepts `context` (0–5) and `maxHits` (≤ 200). `maxHits` caps **seed hits** (hits that open a context window); hits inside an
opened window are shown, marked `:` and counted too; with `context=0` it is the number of hits shown. A grep result with hits ends
with `[deckent] grep: matches=N` (`N` = `:`-marked hit lines actually returned, counted after the result byte cap; `N+` when fewer
than found: hit cap, byte-cap cut, skipped or unscanned files). The terminal's grep count comes only from that last line, or 0 from
the "no matches" line (`+` when the search was not complete); without it (older result, other producer, final byte-cap cut) no
summary is shown — hit rows are never parsed back, since a workspace path may contain `:` (Astra 2145 R2). Tool `version` unchanged.

**TC-M host measurement harness (TERMINAL-S00-S01, 2026-10-03; landed, `efd2d78e`).** The existing fake Workline TTY harness
observes frame bytes at the in-memory stdout writer with same-process monotonic clocks. One host collector retains raw samples,
nearest-rank p50/p95, invalid/missing counts; unresolved/invalid/backward/equal clock readings remain `unmeasured` with null
percentiles, never zero. Version/source/harness/lock digests, installed dependency versions, host environment and fixed workload
are pinned in external proof. Warm mount→first READY frame, submit→BUSY, text event→frame, approval event→card and
Esc→cancelled footer+READY are control intervals; fake model generation and compaction wall intervals are separate.
No product behavior or runtime telemetry producer is added. K-LATENCY-METRICS has no producer in base `0388c2cf` (source,
test, script and host-tool search); that wider runtime work remains open and should reuse this collector rather than duplicate it.
Process boot/import/service connection, physical terminal paint/flush, real model/GPU/provider/approval polling, long sessions and
loaded-host acceptance are unmeasured. Event→human surface 500 ms p95 remains a target. Proof: external
`proof/TERMINAL-S00-S01-2026-10-03/S00/`; author verification, independent review and landing are separate.

**`@` index, `/resume` replay and `/context` (TERM-UX-1, seventh batch).** The terminal's `@` index (`RuntimeWorkspaceFileHost`) waits for
its first walk; after its 10 s ttl the old list returns at once while one background walk refreshes it; a list older than `maxStaleMs` (1 h)
is not served; a failed refresh keeps the old list. The terminal warms the index at opening (`findTerminalMentions('')`, same authority and
deny) and a bare `@` does not wait for the 60 ms quiet period. `/resume` prints the chosen conversation (last 24 messages, user text ≤ 600
characters, attached file bodies not printed, tool results as one count line, summaries marked); the model context was already whole.
`/context`: window bar and percentage, the automatic summary threshold (display constant 0.75 = `AGENT_COMPACTION_HIGH_WATER`, held
equal by a contract test) and the tokens left, a size-estimate split of the visible history (the service's own instructions are not in
it), the last summary, the three largest items and a `/clear` suggestion at ≥ 60 %. Protocol unchanged (v16). Open: `/compact` (protocol
decision), redrawing an open suggestion list when the index refreshes.

**Readability, opening banner and theme (TERMINAL-UX T2 L2, owner 2026-10-07; `wave/tui-2`; released with alpha.10, PR #37).**
Token map `design/tokens/terminal.map.json` adds the roles `userBar`, `userLabel`, `assistantLabel`, `workerCard`, `windowBorder`,
`windowTitle`, `selection`, `diffAdded`, `diffRemoved`, `modeIndicator` and four themes (`dark`, `light`, `dark-daltonized`,
`light-daltonized`, each with reference backgrounds); `scripts/build-terminal-palette.mjs` emits per-theme palettes (`THEME_PALETTES`,
nearest xterm-256 index for new primitives). A contract test measures WCAG 2.2 contrast (text 4.5:1, borders 3:1) of every truecolor value
on each reference background of its theme; deckent never sets the terminal background. Colour choice is split: `colorCapability`
(platform) reads `NO_COLOR`/`--no-color`/`FORCE_COLOR`/`TERM=dumb`/TTY, `COLORTERM` truecolor|24bit and a 256-colour `TERM`;
`resolveTerminalTheme` (terminal-theme) applies `terminal.theme` (`auto|dark|light|dark-daltonized|light-daltonized|ansi`, default `auto`):
`auto` uses the dark/light theme only when `COLORFGBG` reports the background and otherwise stays in ansi16 (the terminal's own palette);
`colorTier` (monitor, crash report) keeps its background guard. The person's row is a left rail with the `You`/`Sen` label and the text in
the terminal's own foreground; the answer heading is `● deckent` (`assistantLabel`); worker cards use `workerCard`. Mode colours (owner
2026-10-18): standart `muted`, full-auto `modeIndicator` (its own token, no longer equal to `warning`), full-access `warning` bold with the
calm mark `⏵⏵⏵` (ASCII `>>>`) and a factual line (`tui.panel.mode.fullAccessLine`); the launch notice is warning level. Security behaviour
is unchanged. Opening (inline layout; the full window shows the banner as its first block instead): on a TTY the
workline first scrolls the visible rows into the scrollback (`rows` line feeds), then sends CUP home + ED 2 and prints the banner (catalog
lowercase `d` mark with an ASCII form, version, project and path, model, `/help · Shift+Tab mode · ? shortcuts`), one line below 60 columns or
with `terminal.banner: compact`, none with `off`; `terminal.clearOnStart: false` and `TERM=dumb` never clear; a pipe receives nothing.
The full banner uses the 16-cell, 10-row Unicode mark at 100 columns and 30 rows or larger; otherwise it uses the 8-cell, 5-row mark.
ASCII stays at 8 cells and 5 rows. The launch shell and conversation share the same size rule on resize, with the facts bottom-aligned beside the mark.
The opening never sends ED 3 (only `/clear` does, by owner decision 2026-10-08); Ink's own overflow redraw (`clearTerminal` when the live frame reaches the window height) contained
ED 3 at the time; the Workline output adapter now removes ED 3 from Ink's overflow clear (see above). Proof:
private proof record (`TUI2-2026-10-07/L2-review.md`).

**Theme set and background detection (TEMA-OKUNURLUK L1–L2, alpha.60; owner S2/S6/S8 A 2026-10-30).** `terminal.theme` takes the Claude
Code set `auto|dark|light|dark-daltonized|light-daltonized|dark-ansi|light-ansi` plus `dark-high-contrast|light-high-contrast` (7:1) and
the earlier `ansi` as an alias (the reported background's 16-colour theme). The token map adds `stateConnected`/`stateDisconnected`
(`novaOrange`), the light reference backgrounds `#FAFAFA`, `#F6F2EA` and the owner's `#F0ECE5`, dark `#0C0C0C`; light 16-colour sets use no
yellow and no bright `9x` on text; `ansiOnly` themes carry no hex. The contrast test holds text 4.5:1 (high contrast 7:1) in truecolor and
256 colours. `auto` reads the terminal's OSC 11 answer (query + DA1 end marker, `backgroundProbeMs` 250 in `host-limits.json`, once per
process, Codex `terminal_probe.rs`), then `COLORFGBG`; unknown draws `neutral-ansi` (foreground + attributes, colour only on status marks).
The host probes before the first frame when given a theme request (`TerminalHostOptions.theme`, not at colour tier none), re-asks on DEC 2031
notices and exposes `context.theme` (`background`, `apply`); the one stdin filter takes every OSC 10/11, DA1 and 2031 answer out of the input
for the whole session (late answers are not applied). The filter uses `answerMaxBytes` 64 and `answerHoldMs` 250
(`terminal-window/internal/answer-limits.json`): only a lone ESC expires into the Escape key. Definite replies (OSC/DCS and CSI starting
with `?`, `>` or `=`) drain after the time or size bound without releasing payload as input. Plain CSI remains a possible keyboard
sequence until its final byte, even after 250 ms, within the same size bound; oversized CSI drains until its final byte or a fresh ESC.
Inside a broken OSC/DCS, ESC starts a fresh sequence (including a keyboard CSI or another OSC), while `ESC \` still terminates the old
string; recovery also works after either bound. Ctrl+C (0x03 or kitty `CSI 99;5u`) always passes once and ends a probe. On a reported background a role below its minimum keeps only
its attributes. Consumers move to `terminalPalette`/the theme request in L3. Proof is kept with the lead's package record (alpha.60 package 2, lane TH-A).

**Brand palette (B11-PALETTE, owner 2026-11-11 #72).** Only `dark` and `light` use the approved brand roles, selected by per-theme
primitive overrides in `terminal.map.json`: accent `#6CCFAE` / `#0A4A4F` (assistant label, window title, section header, mode indicator),
info blue `#A9BFD6` / `#2E4A68` (info, links, code, model), success `#9BE3A6` / `#136F57`, warning `#F2B24A` / `#8A5300`,
error `#F0806E` / `#A8281C`, muted `#A8A89C` / `#566065` (including provider, user rail and window border).
For light 256-colour output, accent keeps index 23, success uses 22 and info/link/code/model use 24, preserving distinct green/teal/blue hues.
The reference grounds include `#191B1A` / `#F4F5F2`; the terminal still owns its normal foreground and background. Selection pairs background `#153B39` / `#DCE9E7`
with explicit theme text `#E7E3D9` / `#0B1215` and bold in truecolor/256, so pinning a theme against the terminal's ground stays readable;
ANSI16 retains reverse video. Pickers, monitor rows and in-app text selection consume the same pair; nested semantic colours yield
to the selected foreground. Link underline, focus and the
user/key/system labels and system rail stay unchanged. Daltonized, high-contrast and ANSI theme values stay frozen for this release;
applying the brand to those themes needs a separate colour-vision check and owner review.

**Human output (TUI2 L3, T-HUMAN-OUTPUT, 2026-10-07).** The slash answers read as a person's summary first and keep identities under a
details heading. `/status`: one sentence (running or not read, version, model) then the host report and the service descriptor
(instance, pid, build) as details. `/scope`: you, project (name and short id), company, mode, rule version, surface access in words,
full identities in the details. `/model`: catalog display name, channel kind and tool support from the ledger entry (channel evidence,
not a probe), exact `provider@v/model@v` reference in the details. `/usage`: locale thousands separator and units. `/help`: commands
under `SLASH_GROUPS` headings (info, jobs, approvals, settings, session; a command without a group falls under "other"), one catalog line
each; a bare `/` lists the frequent commands first (registry data `slash-menu.json`), then the rest in registry order, each with a short menu text (`terminal.slash.menu.*`); `/help` keeps the whole description. In the full window the open `/`, `@` or `?` list takes the rows the conversation can spare (`composerListRows`) above the unmoved bar. `/transcript <n|attemptId> [page]`: page 1 is the newest `TRANSCRIPT_PAGE_LINES` (40)
lines, a footer names the earlier page; the headline carries short identities, a details line the full ones. `/mcp`: one line per server
(scope, state in words, tool count, command), the six trust statuses and the recorded start failure in catalog words. Run cards print a
short run id, the revision with a requested cancellation and the task phases as counts in words; worker cards print the worker number,
process state and who recorded it. Notices start with Info, Warning or Error (catalog templates `{text}`; the ledger notice type has a
`warning` level); a typed failure prints its human message and `(code: X)` on its own line. The monitor prints the machine's local time
with the zone offset (`Z` at UTC); the suite pins `TZ=UTC`. Turkish terms follow `terminology-tr.md` (iş, görev, işçi). Words reach the
cards through `WorkerLineLabels.card` (`LedgerCardLabels`), so the run/worker/notice rows add no new label path to the window code.
Open: context percentage in `/status`, a real principal name for `/scope` (the host user name is shown), stream-failure footers.
(The monitor window has since landed: `/monitor`, see above.)

**T2 integration (`wave/tui-2`, 2026-10-07; released with alpha.10, PR #37).** Shift+Tab/Alt+M step the mode only while the window stack is idle
(`PermissionModeKeys` inside the `WindowStackProvider`): any open window owns them, not only a card or picker. Windows take the L2 roles
(`windowBorder` frame, `windowTitle` title while focused, muted otherwise), the picker's selected row `selection`, the reason caret
`focus`, approval diff rows the span roles `diffAdded`/`diffRemoved`; meaning stays in text (`+`/`-`, `>`, caret glyph). `/approvals`,
`/cancel`, `/service-restart` and `/mode` sit under Approvals, Jobs and Settings with one short line each. The `/cancel` window prints the
task phases in card words (`formatTaskPhases`, shared with run cards), the short run id in its title and the full id on its own detail
line; decision notices name the short approval id and add the full id as a detail line. The careful stop (`standart` + ask-edits) is its
own word in `/scope` and in the approval window's why-asked field. `shortId` lives in `platform/core/common` so react-free units
(terminal-admin, terminal-ledger) never pull the terminal kit onto the CLI startup graph. Runtime protocol v21 carries the view field
`fullAuto` (the strict v20 view would refuse it). The approval window's catalog keys (`terminal.approval.window.*`) live in the `tui`
family (the merged `cli` family passed the 1500-line gate). Proof: `proof/TUI2-2026-10-07/INTEGRATION-review.md`.

**W2 FIRST-TEST-FIXES + TERMINAL-UX T5 (owner 2026-10-08; alpha.21 `4afa7c81`, PR #60).** `/usage` opens with the ledger-current scoped account before configuration choices: budget id/revision, exact settled amount, reserved amount, available admission balance and frozen state. A USD account reads in dollars (registry minor units per USD; exact sub-cent digits kept), another currency in minor units (batch A, FOLLOWUPS item 5). A failed live read carries no amount. The status strip receives a separate model segment from the current conversation pin or configured launch reference; `/clear`/`/resume` preserve per-session pin ownership. Spend refusal notes use EN/TR catalogs and `/model` budget next steps. The preset/stepper budget confirm window warns for limits at or below exact settled spend; lowering remains governed and does not erase spending. Selection token uses inverse plus existing textual row markers; no-colour/ASCII retain those markers. Watch workers/runs frames register no keyboard layer; the composer owns input and `/watch-stop` closes observation (these three commands were removed in alpha.59; `/tasks` and `/runs` remain, CLI `deckent workers watch` is unchanged). `/tasks` retains one interactive focus owner: Enter opens the selected worker attempt transcript (a run with several workers offers a transcript picker), x refreshes the selected run and opens the existing cancellation approval. Deny/Escape send no cancellation; allow uses the refreshed revision through the existing scoped ledger port. Missing capability is explicit. Session cache read/write tokens and hit ratio come from the shared governed inspection application: a typed local command lookup resolves each immutable round command to its actual invocation, with authentication/read policy before the lookup and fresh inspect policy before returning the record. Only settled tariff dimensions are projected; no wire or package version change. Totals are held per conversation within this terminal process, restored on resume; earlier-process historical totals are unknown. Missing permission/measurement and held spending remain unknown; partial ratios name their measured coverage. Rich and line `/usage` share the live-first model. `/context` projects the configured absolute token trigger as well as the window trigger. Ink author verification, independent review, hosted/native-platform evidence and live acceptance remain separate. Proof: `proof/FIRST-TEST-FIXES-2026-10-08/W2-TERMINAL/`.

**CACHE-SLICE1 (owner 2026-10-09, batch A).** `/usage` adds the raw cache write classes (5 min, 1 hour; a write reported without its TTL split stays only in the total) and the same-request net cache benefit in USD: read savings minus the write premium at each settled request's own rates, labelled an estimate, negative shown as it is, partial when some reports carry no measured benefit (never a zero). `/model` and `/provider` list "Turn on prompt cache (5 min)" when this scope has profiles without a cache choice: the window names each model's own write/read price ratio and the reuses within 5 minutes after which it pays back; Yes writes through the governed `/config` writer (an approval opens after the window closes), No/Esc writes nothing; `none` profiles are never offered. Choosing another model while the conversation's measured prompt is at or above `model-switch.json` `askFreshContextAtTokens` (50,000) asks "new context / continue" before the pin; Esc pins nothing. A new context keeps the system prompt, the person's own messages (attached file bodies dropped) and any runtime summary; answers and tool traffic are left behind and the next turn carries it to the new model. Proof: `proof/BATCH-A-2026-10-09/cache-slice1/`.


## Session Run completion (DONGU-KAPATMA slice 1)

The interactive Workline tracks local admissions (including a Run returned during local
cancellation) and unfinished Runs in the authorized opening snapshot for this project
and scope, up to `terminal.maxTrackedRuns` (registry default 128). Opening reuses the
bounded read after the first frame. It reports pending deliveries once as a count
and `/deliver`, excluding set-aside tasks. A restored Run joins the delivery card path
when it ends. Only local admissions trigger automatic worker approval cards. The
automatic `/tasks` window after chat or `/do` leaves focus in the composer until Ctrl+O.
Authorized Run snapshots announce the first terminal transition once,
even with `/tasks` closed: Run identity, localized state, acceptance/rejection/failure/
cancellation counts and known delivery-outlook counts. Missing output evidence
keeps unknown counts and adds one explicit details-unavailable line. Pending delivery
points to the existing card or `/deliver`. Each terminal retains its own display state
and the same delivery and consent checks. `/run` reuses the monitor's shared `renderBriefLines` for each permitted
task's CLAIM, open issues, failed checks/tests and delivery outlook; the existing
per-attempt `read-output` projection remains the content authority.

Older ports without push snapshots poll only admitted identities. Completed records
can make room at the configured limit; when all records are open, a new admitted Run
gets a visible tracking-limit notice and remains inspectable with `/run`. Tracking
ends with the terminal process and is not durable notification, acceptance or delivery.

## Session model pin (PRE-10, alpha.51)

A session pin (`/model` -> this session only) is sufficient for a turn: readiness checks the pin as itself and refuses typed (naming it) when it is
undeclared; the persistent model is never substituted.

**alpha.54 and alpha.55 additions (HARNESS-FARK T0–T6, M2).** `/copy [n]` sends the latest (or n-th latest) answer to the terminal
clipboard (OSC 52); a blank line separates the person's own messages; `terminal.responseStyle` (`standard`, `concise`, `explanatory`) and
`terminal.notify` (a bell when work ends or a card waits while the window is in the background) are settings; `/rename <title>` names the
open conversation and `/resume` filters by typed text; Alt+Up takes the last queued message back into an empty draft
(`src/surfaces/core/terminal-composer/internal/keys.ts:35`); Ctrl+G edits the draft in `$VISUAL`/`$EDITOR`. alpha.55 adds `/roles`, a
read-only view of which exact catalog model holds which tier and roles (assigning stays `deckent models roles set`).

**alpha.60 Workline (PAKET-2 WL, owner S4/S5).** `/uninstall` (registry `shellCommand`) opens an explanation window — removal runs in
the shell with the service stopped and the person's confirmation — whose copy row sends exactly `deckent uninstall` (OSC 52); nothing is
removed or stopped in the terminal. Lines sent while another runs are listed above the composer (`workline-queue.json` `visibleRows`, then
`+n`) under the real reason (the opening's send gate, a running turn, an open window, another command), not as conversation notices.
Ctrl+Enter (kitty keyboard protocol, which the host asks Ink to use on a TTY) — Alt+Enter where Ctrl+Enter is a plain Enter — adds the
line to the running turn through protocol v30 `steerChatTurn`; the service joins it only at the next model-call boundary, never into an
approval or witness wait, and a line it did not keep or returned becomes the next queued message (back into the input after a stop).
Typed v30 `notices` are rendered by the composition's `renderMcpStartNotice` and said once per terminal per key (kind, server, code) as a
system line after the answer; one fixed blank row separates the conversation from the bottom region (full window and inline).

**alpha.59 additions (package 1, owner 2026-10-30).** Startup: `observeBootstrapState` reuses only the parse, schema and checksum verdict
of identical journal bytes (one frozen entry keyed by content SHA-256); lstat/O_NOFOLLOW/fstat, private-file and changed-file checks run on
every call. Onboarding is observed once per terminal open and again after a person's answer or action. Esc · Later on the model card holds
while no model is usable: the status row says "Model not connected — /setup" and `/setup` still offers the card; a message sent without a
model in a person's Workline stays the draft (composer restore) and opens the model card through the `/setup` handoff (model focus), while
agents, line mode and AI surfaces keep the typed `TERMINAL_CHAT_NOT_CONFIGURED`. Card copy (`terminal-window/internal/card-copy.ts`):
Ctrl+Y on any card or onboarding step copies its drawn title and body, plus its currently visible option labels (alpha.63 K9); in the full window a left drag over a card's body copies the selected
body rows (the title is not selectable). Both pass the record redaction (`humanRecordText`: credential patterns and the known values) and the
host's one `clipboardRequest` writer (byte-capped, TTY-only, tmux-wrapped), never the unbounded mouse `osc52Copy`; entry values are
never copied, so a masked value or typed input never reaches the copy; drag selection remains body-only; neither key nor pointer answers or re-arms a card. The sign-in link is an OSC 8
link on every row it wraps over and, on the main screen only, one unbroken raw line above the live area. Tool calls: consecutive successful
read-class calls (`toolClass` from `builtinAgentToolClass`; MCP tools never group) settle as one summary row; in the full window a plain left
click on it shows or hides its calls, the inline layout lists them under it, and errors, approvals and writes keep their own line (presentation
only). Busy cards: the guided setup window and onboarding cards show "Applying…"/"Preparing…" while an answer is applied, keys then are visibly
not used, and each onboarding card erases its own frame so the next one draws in its place.

**A62 provider sign-in projection (owner 2026-11-02).** The provider-connect registry's optional `presentation` metadata
(listed, hidden, beta) controls the menu projection without renaming or migrating a connection. The subscription rows are
Sign in with Claude and Sign in with ChatGPT; the existing Codex CLI kind stays readable and callable through the CLI,
while its duplicate menu row is hidden. Cursor is labelled beta. Once connected, `/model` rows, provider notes and the status row name the
connection (`presentation.json` `connectionLabelKeys`: Claude subscription), never the menu's sign-in action. ChatGPT's consent card explicitly names chat, AI workers
(`ai`) and Brain/background features (`system`); extra-use choices remain off by default and the existing person witness,
policy and delegated-use validation still decide authorization. Worker readiness, including the SIWC activation hold, is
separate from sign-in. The API-continuation step explicitly offers ChatGPT sign-in with continuation off; it also offers
an API-key provider picker. The same API-key picker remains reachable from `/provider` after a custody or connection refusal.
It lists metered registry kinds and reuses the masked key, custody and grant flow. Claude's terminal-chat limitation is
worded from EN/TR catalogs in `/model`, without exposing the generic invocation code as its explanation.

### Claude subscription text chat (A62)

The provider connection registry explicitly admits terminal text chat per headless family. Readiness and model switching adapt their preview to the
same two-message request used by terminal turns. Multi-message history passes as a role-tagged JSON transcript in the user message; existing single-user role prompts keep their contents.
When the history ends with the person's message (B10, v2), the earlier messages are labelled JSON context and that message follows last as the turn's request.
System messages stay in the system prompt. No CLI session or credential is imported. The existing native-cli-headless port owns version,
flag, auth, UID, delegated-use, bubblewrap, egress and resource checks; native tools and MCP remain off. Existing durable chat turns and
model invocations own streaming, cancellation, usage, quota refusal and replay; subscription billing has no API budget gate. The connection
is text-only; it offers no file or shell tools. Other headless families retain their existing admission until explicitly opted in by registry.
The account belongs to the person using Anthropic's unmodified binary and sign-in; deckent never handles the OAuth/session token or resells
or shares that usage. Author fixture/PTY evidence is separate from an assembled-release BeUser walk.


### Native subscription agent assembly (alpha.63 K16 source candidate)

The runtime service supplies the shared Claude/Codex driver to the governed chat host. The driver uses the existing
isolated spawn, login lock, K1 tool session, model-use admission pin and approval/effect owner. Claude's turn token stays
in the private read-only MCP config; Codex receives it in the built environment. Both feed the known-secret projection.
Registry values bound facade connections and replay; progress derives from the unchanged egress idle bound.

Readiness reads existing exact-profile observations without spawning or granting authority. The agent preflight proves
executable realpath/version, owner, flags and realm without a model call; it does not manufacture plugin/tool/bridge
observations. A guarded, explicitly admitted verification turn must supply those observations before tool-bearing chat
is ready. Missing, expired or changed observations stay unknown. The reader also refuses tool readiness for login/state
directories outside the installation-global roots protected by K15. The same selected model's text chat remains usable
with the reason displayed. First real-provider verification and assembled-release acceptance are separate open gates.

**Global state and subscription shell floor (alpha.63 K15).** Every agent shell realm refuses named global-state roots and descendants
before an approval card, including configured `DECKENT_GLOBAL_HOME`, the configuration/process environments' roots and conventional
`~/.deckent`. HOME spellings, traversal, bounded globs and existing filesystem aliases are checked without reading file contents.
A selected subscription profile (billing axis or the native headless adapter contract) also refuses explicit/fallback host execution
with `SUBSCRIPTION_HOST_SHELL_REFUSED`; its shell posture is unavailable. API host calls retain their existing approval path.
The shared read/edit deny floor includes CLI-registry `configVisible` entries under the layout's login tree, including `auth.json`;
ordinary application `auth.json` files remain usable. These are handler checks; assembled-release and bridge acceptance remain separate.

**A63 K9 filter and copy.** Window question/arrow/list renderers register only their visible option labels for the shared `cardCopyText`
projection; custom instruction choices and onboarding use that same text builder. Entries never enter the collection, and the final text
keeps the existing record redaction, character count and clipboard byte cap. No new mouse selection is added.
Only the `/provider` and `/model` navigation lists opt into treating plain filter text followed by exactly one trailing CR in a single Ink
input event as filter then Enter. The picker reduces the text first and selects from that resulting state. Scope steps, mixed control input
and every other picker keep the existing behavior; decision arming/burst/focus and onboarding's 500 ms Enter guard are unchanged.
Author RED/GREEN and compiled CLI/PTY evidence are external in `proof/ALPHA63/k9/`; independent review and assembled-release acceptance are separate.

### İşçi onay önizlemeleri (alpha.63 K24 yazar adayı)

Kalıcı işçi kartı, sohbetle aynı sınırlı ve bilinen sırları redakte edilmiş komut/diff önizlemesini ve kesim bilgisini exact çağrının argsDigest değeriyle mühürlü taşır; büyük önizlemenin tam kopyası yalnız bekleme boyunca kişiye özel saklanır ve kesik veya eski önizlemesiz kart allow üretemez. Ön kontrol sırasındaki iptal, model süreci başlamadan iptal sonucuna bağlanır; gerçek ön kontrol hataları ve mevcut iptal süresi değişmez. Yazar kanıtı dış `proof/ALPHA63/k24/` alanındadır; monte sürüm kabulü ve bağımsız inceleme ayrıdır.

## Local command timing

`DECKENT_TIMING_TRACE=1` opts CLI and terminal processes into local, bounded JSONL timing. The early CLI bootstrap records process entry before
loading the command graph. A random, non-authorizing correlation follows a slash submission through its FIFO and opening gate (the `started` milestone separates queue residence from gate wait); the renderer's
`waitUntilRenderFlush` marks first and populated frames for model/provider/status/doctor. For model/provider, first means names with
EN `Checking…` / TR `Kontrol ediliyor…`; populated means the opening's row checks have all completed. The initial progress callback can
await that first flush before row checks start; the preliminary loading frame is excluded. Information windows currently have no separate loading
frame, so their first frame is also populated. Picker dwell is excluded. Flush means output bytes, not physical emulator paint.

The registered `timingTrace` resource is under the global installation state root (`state/timing/commands.jsonl`): a private directory, 0600 regular
single-link files, pinned no-follow custody, nonblocking exclusive writer lock, two generations of at most 1 MiB each and at most 256 pending
records. Limits and the switch name live in the timing registry. Unsupported custody or logging failure drops observations without changing
command authority or behavior; the next retained record carries the process's cumulative dropped count. The pinned file port currently supports
Linux; other platforms run commands without timing persistence. No tracing files are created while the switch is off.

Records contain only schema/build identity, generated trace identity, registered command/phase/read-operation enums, monotonic elapsed times,
counts, cache outcomes and result categories. No input text, arguments, paths, business identities, model/provider identifiers, environment,
credentials, URLs, raw errors or child output enter the serializer. Nested read durations overlap and are not an additive latency total. Reads started before screen completion can append
`read-completed` count snapshots afterward; they never extend the screen-latency sample. Pure
catalog parsers accept an optional observation callback; clocks, correlation and persistence remain outside domain. Background work keeps its own
async context rather than inheriting the latest command.

`deckent doctor timing [--json] [--lang en|tr]` reads both generations without installation initialization, service requests or file creation. It
reports CLI and slash samples separately, median, nearest-rank p95 and the largest p95 interval between screen milestones per command. Slash samples end at populated
flush (first flush where there is no populated view); CLI samples end at first output. Incomplete samples are excluded; records may be lost at rotation or forced
termination; the summary reports the largest observed per-process dropped count, not a global exact loss total. Source runs label builds unbuilt;
packaged runs include the build tree digest. Local instrumentation and tests do not establish performance improvement or live acceptance.

**beta.1 model/provider opening reads (B1-PERF-MODEL).** The CLI host gives each window inspection a disposable,
read-only `model-inspection` snapshot: one effective config and parsed declared catalog per root, one scope/policy
context per distinct scope (including installation/project identity facts for display checks), and one authored-layer projection for chat selection. Producers still authorize every
model separately; shared source and target scopes remain separate authorities. The parsed catalog supplies exact
bindings without parsing or cloning the full catalog per model. Preview credential-presence checks reuse these
inputs but read credential/grant stores each time; no credential value is stored in the snapshot. Names appear
first with EN `Checking…` / TR `Kontrol ediliyor…` and disabled choices, then checked rows fill in. Subscription
readiness belongs to each row's check. Snapshots are discarded after inspection and aborted/cleared on close or
reload; late UI results are ignored. Picking, sending, connecting, activation and all config/credential writes use
the ordinary fresh producers, including bootstrap/restore/uninstall fences and revocation checks. Optional budget,
cache, protocol, workspace and custody reads retain their independent ports. This describes source wiring and
fixture verification, not physical paint, live-installation timings, independent review or release acceptance.
Local `/help`, `/model`, `/provider` and `/tasks` windows can open during startup. A command selected from help,
a task-window action or an approval opened after a settings action meets the opening gate under its own command
name. Progress, final results and errors from an aborted or superseded model/provider inspection cannot change the new view.

Since beta.2.1 (PR #163), a list opened by a slash command that waited in the turn queue starts the shared
quiet-input guard. Early keys are discarded and restart the wait. Directly opened lists keep their usual input
handling. `/mode` selects the current mode on open when it is known. The queued-list guard covers work lists,
including the `/run` and `/runs` selectors and the multiple-target `/deliver` list.

Since beta.2.1 (PRs #168 and #169), `/runs` preserves selection by Run identity on refresh. The approval
count labels partial scans and distinguishes an opened list’s snapshot from a fresh count. `/doctor` uses the
shared doctor summary for the overall verdict and includes the untested count on its first page. With a pool
reporting ready, a refused or unreadable first-worker assignment makes the verdict need attention.
