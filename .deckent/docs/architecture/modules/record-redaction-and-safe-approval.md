# Record redaction, terminal S06 and SAFE-APPROVAL-A1 — module note

Section "Current closure — 2026-10-05" of ARCHITECTURE.md; its product contracts stay in force (landing evidence is in COMPLETED-PLAN).
Kaynak/Source: ARCHITECTURE.md @58537c7f lines 3360–3371; the original text below is verbatim; later dated additions are marked separately.

## Current closure — 2026-10-05 (main’e indi)

CI + Batch34 + Batch35 + SAFE-APPROVAL-A1, PR #2/#3 üzerinden main `8b33f9d8` içinde; tamamlanan kanıt COMPLETED-PLAN 2026-10-05’tedir. Aşağıdaki ürün sözleşmeleri korunur; eski kaynak/compiled/native/hosted kimlikleri sonraki birleşimi veya canlı kurulumu kabul etmez. DOGFOOD/N1/provider aktivasyonu ayrı yetkidir.

The corrected canonical record redactor restores the legacy nonempty Bearer mask for RECORD only through optional recordSource in the same pattern table. DECISION, raw pattern counters, hasSecret and standing authority continue using their original default matchers. The opaque per-operation KnownSecretSnapshot has a required pure recordSpans matcher in canonical and standalone generated producers. It retains raw known matches and adds same-snapshot named-label attribution; real raw-known overlap takes priority. That is attribution, not authenticated provenance of arbitrary label-shaped text. Unknown labels and no-snapshot Bearer values stay anonymously masked. Config inspectors and human/JSON/error surfaces consume the same canonical record path; existing 11-character Config oracle remains unchanged. Earlier missed short-Bearer and repeated-marker failures remain in immutable proof.

SEC-6 F39 (alpha.48) and SEC-6b: the jwt row's `source` is a linear form with identical matches — it starts once per `[\w-]` run (every later `eyJ` in the run succeeds or fails with the first) and keeps the run prefix outside the span (`$1`, so the row needs no separate `recordSource`); `streamPreviewSource` has the same shape. Record redaction, the record stream, the live preview, `hasSecret` (standing approvals), the DECISION counters and the worker tree gate no longer backtrack quadratically on a dot-free `eyJ-` line. Equivalence with the legacy expression `\beyJ[\w-]+\.[\w-]+\.[\w-]+\b` (spans, counts, `test`) is a contract test; linearity is asserted in ECMA-262 backtracking steps (`tests/fixtures/regex-cost.ts`). The worker tree gate's deadline test no longer relies on a quadratic input: it freezes the scan clock and uses a 1 ms bound, so only the terminable regex worker can end the scan.

Terminal S06 projects complete source fields before display cuts: record mask, terminal-control guard and record mask again for reconstructed text; complete preview/assistant source and source-derived hidden-marker metadata precede omission. Original stored/history fields stay raw. Streaming future splits and upstream already-lost text are separate open scopes. Exact hidden classification and prose visibility are distinct; host Unicode property data is not declared universal across runtimes.

SAFE-APPROVAL-A1 uses private ephemeral WeakMap custody for complete display fields keyed by the existing frozen ledger notice. Public ledger/bridge/history schemas receive catalog placeholders; raw display data, capability, revision and original action identity never move into that presentation sidecar's public output. Existing Workline Provider supplies the actual canonical snapshot to private children. Fixed DECISION projection, control guard and DECISION projection precede field cuts and exact marker rendering; credential-like pattern counts are informational and do not grant approval or become confirmed-secret claims. The public approval-presentation unit renders completed projection data; the corrected cancellation adapter preserves the original DTO callback/revision/once-only action ownership. No new operation, runtime protocol, secret resolver, persistence or approval authority is introduced. Actual fixture-backed Workline tests establish current dynamic re-projection and original action/refusal/cancellation ownership for the accepted A1 input. A later snapshot cannot retract already printed Ink Static history; secrecy before snapshot knowledge is not claimed. Private WeakMap clone and bridge-tail injection negatives remain source-trace-only because no test-only raw getter or injection seam is exposed. Public placeholder clone/bridge and history separation are tested. PR #3 kaynak inişi COMPLETED-PLAN 2026-10-05’te kayıtlıdır; canlı kabul ayrıdır. Original A1 public raw-lines REVISE and failed fixture receipts remain historical proof.

CI-R7 ve devamındaki PR #4/#6 düzeltmeleri üretim güvenlik kapılarını gevşetmez; tarihsel koşumlar COMPLETED-PLAN 2026-10-05’te, kalan CI-DEBT PLAN’dadır. Eski 6/6 veya hedefli yeşil sonucu güncel main/canlı kabulü değildir.

## W12 SECRET-REDACTOR remaining — landed in alpha.26, 2026-10-10

RECORD now matches registered known values across inserted LF/CRLF line breaks as well as exact multiline values.
DECISION retains exact bytes, match counts and approval semantics. The generated standalone worker shares this canonical record matcher.
The opaque snapshot adds `pendingStart`; it exposes only a suffix offset, never known values or a serialized registry.

A pure per-field record stream holds unresolved known prefixes and open credential atoms/headers before irreversible output or display cuts.
An unresolved value has a 4096 UTF-16 unit lookback, with a separate 16384-unit window for private keys.
Overflow emits one anonymous mask and skips the remaining value up to its delimiter. Subsequent text resumes in the same field.
The stream carries credential array nesting across elements. Only completed records use document-level JSON parsing. Known prefixes may include newlines. Stable terminal-control boundaries allow complete visible lines to commit early;
an open escape remains buffered, and projected reconstruction is checked before committing. Live previews mask unresolved known prefixes
and incomplete credential-shaped atoms. Answer, reasoning and active-tool output use separate state; a new call/turn resets it.
Only RECORD presentation uses this mechanism; raw agent/history messages retain their existing custody, and approval DECISION stays unchanged.
A snapshot is pinned at turn entry; text printed before a secret was known cannot be recalled.

MCP result text is masked whole before its UTF-8 display cut. Agent audit summaries and tracked-path copies are masked before bounds,
while action inputs, argument digests, principal/scope and seals retain their original contracts. Desktop contract snapshots clone and mask
notice/worker display fields and serving labels before export; chat remains excluded and routing identities stay intact. The terminal snapshot
command supplies the loaded config's existing opaque snapshot. No new resolver, cache, protocol, store schema or approval authority is added.

Author proof: external `proof/REDACTOR-REMAINING-2026-10-10/`. A fictitious registered credential is exercised on real Workline/window fixtures,
monitor brief rendering, MCP results, sealed audit storage, crash/fatal logs and the exported Desktop snapshot contract. Monitor/log coverage
uses a credential-shaped fixture through the existing pattern guard; it is not proof of discovering arbitrary unregistered credentials.
Encoded values, text already lost upstream, independently framed native message fields and post-print retraction remain outside this candidate.
Targeted author checks do not supply independent review, hosted, native-other-platform, running Desktop, live or N1 acceptance.

## S6 pre-dispatch worker tree secret gate — landed in alpha.39, 2026-10-14

Owner decision S6: a Docker worker receives a full Git clone of the Run's pinned base (plus accepted predecessor patches), and everything
in it can reach the model provider through the worker's one egress. The terminal read floor was not applied to that tree before S6.

- **Where:** `executeConfiguredTask` scans the prepared checkout after predecessor patches are applied and before the handoff record, the
  native connection, the Docker profile capture and the dispatch claim. The scan is the adapter `worker-tree-gate` (`scanWorkerTree`); the
  decision, audit event and typed refusal are the engine's `enforceWorkerTreeGate`.
- **Rules (one source each):** deny paths are `CREDENTIAL_WORKSPACE_DENY`, the terminal read floor without repository internals (the same
  list the full-access deny view and the shell hard floor use), matched case-insensitively; a deny-listed directory is reported, never
  descended. Content is matched against the installation's configured secret values (`known-secret`, never liftable) and against the
  canonical redaction table rows marked `"gate": true` (row `source`, the precise expression). `key-value` is `"gate": false`: it matches
  ordinary code (`token = identifier`) and refused 44 non-test source files of this repository. Every regular file is read whole, binary
  included (UTF-8, and both UTF-16 alignments when it holds NUL bytes); a symlink's target text is scanned, never followed; a FIFO, socket or
  device is refused as unscannable; an I/O error rejects. The scanned set is the whole checkout including the clone's `.git` metadata
  (config, refs, logs) except `.git/objects` (history, owner-deferred) and `.git/index`.
- **Acknowledgements (`execution.secretGate`, v1, empty by default):** `allowPatternPaths` (≤ 64 globs) lifts content-pattern hits only;
  `acknowledgedDenyPaths` (≤ 64 exact paths) lifts the deny-path rule for a settings-only file such as `.npmrc`, whose content is still
  scanned. Bounds `maxFiles`, `maxFileBytes`, `maxTotalBytes`, `timeoutMs` fail closed as `WORKER_TREE_SCAN_INCOMPLETE` naming the setting.
- **Dependency class (owner 2026-10-17, before beta; replaces an interim pattern allowlist and inspection limit):**
  the signal is profile data, never a path string: a `readOnlyMounts` entry declares `dependencyTree: { lockfile }` (a path inside the
  bind), pinned with the Run and its profile fingerprint; the checkout, task inputs, handoff files and prompt text never take the class,
  and a declared bind keeps it only when its real path shares no tree with the attempt workspace or the work-target checkout
  (`checkoutRoot`; without a work target that is the project root, so the class then never applies to project-relative binds), judged by
  device and inode along both real paths (`pathsShareTree`; an unresolvable path counts as overlapping). The scanned source is the exact
  bind source: composition hands the same resolved list to the gate and the supervisor, which re-checks it at launch (real path, no link)
  and proves the created container's mount set (`assertDockerMountsMatch`).
  In such a bind deny paths (with `acknowledgedDenyPaths`) and configured values refuse exactly as elsewhere, on every dispatch; text-pattern
  hits (`pattern:*`, `config-secret`) are audited exceptions `dependencyTree:<target>` (the `worker-tree-excluded` subject, the attempt
  journal and the Run card); archives stay `unscannable` (liftable only by `allowPatternPaths`), decided before and never by a pattern
  result or a cache entry (Astra 2626 F1), and an oversized native header that is also an archive signature stays `incomplete`, as does
  an oversized native body holding an archive start or end anywhere (engine `embeddedArchive`: zip local/central/end records, gzip
  members, xz, 7z, rar, bzip2, zstd, ustar), each judged by the structure its most lenient common extractor enforces (zip method and
  offsets, but an end record whose directory sits its stated size before it, or in the last 65,558 bytes, whatever its stated offsets,
  because Python zipfile and Info-ZIP re-base them (Astra 2629 F2); gzip method 8 and a
  deflate stream that yields output, reserved flags ignored as Python's gzip does; xz header CRC; tar checksum unsigned or signed as GNU tar
  accepts) so chance signatures in machine code do not count. Compressed data without a container header (raw deflate, zlib, brotli,
  LZMA-alone, lz4) cannot be told from machine code and is a documented residual (`docs/known-limits.md`). A file above `maxFileBytes` (size and
  `maxTotalBytes` checked before any read) is never allocated whole: its 1 KiB header is read first and only a native signature with a
  NUL-bearing header (ELF, Mach-O, PE, wasm; engine data `dependency-binaries.json`) is read further, in 1 MiB windows that are hashed and
  checked for configured values (carrying the bytes that may begin one), with the deadline checked per window; it is recorded as
  `native-binary:<kind>:sha256=<digest>`; any other oversized file stays `incomplete`. Review 4: such a file's body (a polyglot) is
  checked per window for configured values and all pattern rows in every reading (carry: `pendingStart` × 24 bytes with a trailing partial
  escape set aside, at least `patternCarryBytes` 64 KiB, kept per stream — raw bytes, and NUL-dropped bytes counted in their own
  coordinates, so a NUL run of any length cannot split a value or a family across windows (Astra 2626 F2); a carry above
  `maxCarryBytes` 1 MiB makes the file `incomplete`; no early exit except a refusal); in any native-claimed file of the class (any size)
  the credential families of `refuseInNativeFiles` (private-key blocks, provider and cloud tokens) refuse, while the same shapes in text files
  stay exceptions (zod url-userinfo, jose private-key-block); native-claimed files bypass the pattern cache, so the cache never decides; the lockfile only scopes the cache (node loads files, not the lockfile,
  and every reuse is keyed by the file's own bytes); the bind is live, so a host change after the scan is not seen (as for any bind). Cache keys longer than 4096 characters are not
  stored and a cache document above 16 MiB is not written. Pattern results are cached
  per file (path + SHA-256 of the bytes read on this dispatch) inside a scope of the lockfile bytes, the rule table, the product version
  and the bind target, in the product resource `treeScanCache` (`state/tree-scan-cache`, one file per bind, atomic 0600 writes). A
  changed lockfile, rule table or release starts empty; a changed file is evaluated again. The cache never decides: deny paths and configured
  values are evaluated in full each time, so a stale, corrupt or forged entry can only change which pattern exceptions are listed. An
  unreadable cache reuses nothing; a failed save is reported in the scan (`dependencyTrees[].saved`) and costs the next dispatch time only.
  Existing profiles without the field keep the full workspace rules; adding it changes the profile fingerprint (template upgrade path).
- **Scan admission (R2, owner/lead D3a 2026-10-18):** in one process (the runtime service) scans run inside
  `execution.secretGate.maxConcurrentScans` slots (registry default 2, FIFO); a scan's `timeoutMs` deadline starts once admitted and the
  wait is bounded by `admissionTimeoutMs`. Declared dependency binds outside the checkout's tree are scanned apart from the dispatch's own
  views; dispatches whose bind inputs are byte-identical (host source, target, lockfile bytes and a process-keyed digest of the effective
  configuration — gate bounds and lists, configured secret values, cache directory, work-target checkout) await the one scan in flight.
  Nothing is reused after that scan settles and nothing is keyed by stat/ctime; `enforceWorkerTreeGate` still decides per dispatch on the
  merged result (a refusal wins, then a non-time bound), so each Attempt is audited and journalled and a refusal there refuses every
  Attempt that awaited it. Bounds apply per scan (dispatch views, shared binds). Measured (`tests/perf/secret-gate-admission.perf.ts`,
  13 dispatches, 150 MB / 14 060 files): 62 s for 13 full scans vs 8.7 s with one shared scan.
- **Time is load, not the tree:** a `time` bound (deadline or slot wait) is audited like any incomplete scan and thrown as the transient
  `WORKER_TREE_SCAN_DEFERRED` (turn backoff) up to `maxTimeRefusals` (default 2) per Attempt, counted in a product-directory record
  (`crashes/secret-gate-time/`); the refusal after that, or an unreadable count, is the permanent `WORKER_TREE_SCAN_INCOMPLETE`.
- **Refusal:** `WORKER_TREE_SECRET_REFUSED` and the final `WORKER_TREE_SCAN_INCOMPLETE` are permanent launch refusals (the Run base is
  pinned; a fix needs a new Run); `WORKER_TREE_SCAN_DEFERRED` is transient. The checkout is released; no
  container, connection or claim exists. The text (EN/TR, shared renderer) names up to 16 `path (rule)` pairs and the omitted count; paths
  pass through the record redactor and never carry a value. The `worker-tree-refused` audit subject keeps up to 50 findings, the full
  count and the exhausted bound. No audit, no closure: an audit failure is thrown (transient) and the next turn scans and records again.
- **config-secret (owner 2026-10-15):** the redaction vocabulary narrowed to config-like files (`.env*`, `.json`, `.yaml/.yml`, `.toml`, `.ini`,
  `.properties`, `.conf/.cfg`, `.xml`, `docker-compose*`, `*.config`) and non-placeholder literal values (`${VAR}`, `$VAR`, `%VAR%`, `<...>`,
  `{{...}}`, `changeme`/`example`/`xxx`/`***`, shorter than 6): table data `configSecret` beside the rows. Source files stay out of scope.
- **Credential families and regex semantics (security review):** gate-only table rows `gatePatterns` add PEM/OpenSSH private-key
  blocks, GitLab, AWS temporary keys and secret-key assignments, Stripe, Slack (`xox*`/`xapp`), PyPI and Azure account/shared-access keys;
  PKCS12 stays name-only (binary ASN.1). All rows use one JS (V8 irregexp) flavour with flags `''`/`i` only and run in the terminable regex
  worker bound to the scan deadline, so a backtracking input ends the scan as `incomplete`, never as a pass; the config expressions are
  linear by construction. config-file names match in case/NFC/NFD/NFKC/trailing-dot forms (`.env.production.local`, `*.config.json`,
  `docker-compose.override.yml`); YAML `|2-`, aliases, `${VAR:-default}` and `{{ 'literal' }}` are read as their parsers do.
- **Parser parity:** every reading a worker's tools can take is scanned — UTF-8 with BOM, NUL-stripped bytes (ASCII in UTF-16/32 of either
  byte order), UTF-16 in both alignments, JSON/YAML `\uXXXX`/`\xHH` escapes, CRLF, YAML block scalars; compressed/archived files
  (signatures in `gate.json`) are `unscannable:archive-<kind>`. Deny forms also strip trailing dots/spaces (Windows-backed binds).
- **Exclusions (owner 2026-10-15):** a hit lifted by `allowPatternPaths` (globs) or `acknowledgedDenyPaths` (exact) is audited
  (`worker-tree-excluded`: path, rule, lifting entry), journalled on the attempt before launch and shown on `run inspect`, `task inspect` and
  the monitor detail ("Excluded by config: N path(s)" + entries). Both lists stay empty by default.
- **Every view:** besides the checkout, the profile's read-only binds, mounted task inputs, handoff files and the prompt dependency
  context are scanned (`workerTreeViews`), matched by their container path (e.g. `deckent/mounts/shared/.env`).
- **Sibling paths:** the only launch site is `DispatchApplication.execute` in `executeConfiguredTask` (SDK `executeTask`, MCP/CLI task
  execution, run progression, retries and recorded-workspace restarts all call it); reconcile, cancel, output recovery and release reuse a
  recorded dispatch. `worker-tree-gate-paths.test.ts` fails on a new launch site or a reordering.
- **Open limits:** Git history (`.git/objects`, packs) is not scanned: workers keep full history (owner 2026-10-15 declined a depth-1
  clone) and a secret removed from the tip but present in history still reaches the worker's `.git`; the history scan is a later card. Encodings other than UTF-8/UTF-16, values shorter than six
  characters and credential shapes outside the gated rows are not detected; the time bound is checked
  between entries. No Next surface lists Core audit events yet; a later Run view shows the recorded code only.
  Author proof and the base-tree-only clone measurement: external `proof/S6-SIR-KAPISI-2026-10-14/`.

Model egress of the alpha.55 core layers is described in [core layers](core-layers.md): the memory evaluator sends candidate text to its
configured model (also in shadow) and memory purge deletes the evaluator calls' content; the headless subscription Brain's egress leaves
only through the realm's gateway to the provider's allow-listed hosts, and the gateway's refusals are recorded as counts and host names.

## Unregistered credentials in records (2026-12-29)

The bridge, both native CLI drivers, planning summaries and CLI admission previews project JSON keys and
scalar fields before encoding. Array elements inherit their field name. Numbers and booleans keep their type
unless projection changes their text or a number belongs to a credential field. Token counts such as
`tokens`, `maxTokens` and `token_count` are ordinary fields. The bridge also projects the JSON data inside each outgoing event.
A complete JSON document in a text field is checked as JSON. Unchanged scalar spellings and whitespace survive.

Record, stream and distribution share assignment and Basic classification. Authorization and Proxy-Authorization
headers supply context for Basic. Elsewhere the base64 value must decode to a nonempty user and password
separated by a colon. Private diagnostics also mask Basic values that fail that check. A live preview can temporarily cover an unfinished candidate. Private key records cover everything
through the matching END within 16384 UTF-16 units of BEGIN, including arbitrary log and diff markup.
Without that marker the record follows body and header lines with optional line numbers, diff signs,
quotes, timestamps or comments. Long base64 lines can have arbitrary prefixes. Unrelated prose ends the block. Private diagnostics cover the remainder
when the matching END is missing from the window. Distribution retains its separate
private-key body check. Worker tree admission, decision counters and standing grants keep their own rules.

Colon assignments cover password, db_password, dbPassword, passwd, token and API key variants, including
indented YAML literal and folded blocks. Quoted values stop at their closing quote or line end. Contiguous
punctuation inside a bare password stays covered. Bare code expressions, common types, booleans and null are
preserved after a colon. A directory segment such as `pkg/token:/ok` does not introduce a field.
Equals assignments mask the value up to shell operators. Only spaced calls,
indexing, comparisons and explicit code contexts such as declarations can be exempt. A compact assignment
such as `token=lexer.next()` can therefore be masked even in source code. A dotted password assignment stays masked even in a declaration. These are heuristics. A member-like bare
password can look like code, and a short standalone word or encoded line can look like a continuation.
A PEM body and an ordinary base64-only line are also ambiguous. The 4096-unit unresolved field limit above
still applies. Turkish prose also uses “parola:” and “şifre:” to introduce instructions. Those labels alone
do not trigger masking. Registered values remain covered in every language.

The coding template's displayed kind and config approval value copies use the resolved configuration's known
secrets before presentation. The write and its digest still use the original value.
