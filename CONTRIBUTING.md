# Contributing to deckent

Contributions in English or Turkish are welcome. Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
Report vulnerabilities privately through [SECURITY.md](SECURITY.md).

Start with a small fix, test or documentation improvement. For a larger change, open an
[issue](https://github.com/Verhex/deckent-next/issues) describing the problem, expected behavior
and an example before investing in an implementation. Fork the repository, create a descriptive
branch and submit a pull request against `main`.

## Prerequisites

| Requirement | Why it is needed |
|---|---|
| Linux or Windows WSL2 | Current execution and sandbox development path. macOS and native Windows have platform verification but are not equivalent execution targets yet. |
| Node.js 24.22.3+ or 26.13.1+ and its npm | See [package.json](package.json). Use Node 24 or 26 for the supported CI versions. |
| Git and a C compiler/build toolchain | Git-backed fixtures and the native Linux sandbox helper built by `npm run build`. On Debian/Ubuntu, the toolchain is provided by `build-essential`. |
| A running Docker daemon, accessible to your user | Builds the pinned bubblewrap binary; also required by Docker worker tests. Access to the daemon is privileged: use a development machine. |
| Internet access for setup | Downloads locked npm dependencies, bubblewrap sources and the pinned build image. No provider API key is needed for the quickstart test. |
| Memory for the selected tests | Keep aggregate local test use within 16 GB; use two workers for targeted runs. This is a development resource limit, not a product capacity claim. |

Linux sandbox tests additionally need kernel support and permission for user namespaces;
Landlock tests need a supported kernel. A binary on disk alone does not prove sandbox support.
Read the test's setup and skip conditions before choosing an integration test.

Install Node from the [official download page](https://nodejs.org/en/download); choose Linux inside WSL2.
Check `node --version` and `npm --version` before installing dependencies. Ubuntu's apt package may provide Node 18.
An `EBADENGINE` message means the active Node does not meet [package.json](package.json): upgrade to a supported
version, open a new terminal, check it again and rerun `npm ci` in the existing clone.

### Desktop prerequisites

Only for changes under [apps/desktop](apps/desktop) (Tauri 2 + React + Vite; Linux first). The root package, its lock and the
npm package do not include it, and core work never needs these tools.

| Requirement | Why it is needed |
|---|---|
| Rust stable through rustup (1.92 or newer) | Builds the Tauri app; `src-tauri/Cargo.lock` is committed, so use `--locked`. |
| WebKitGTK and GTK development packages | On Debian/Ubuntu: `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev` ([Tauri prerequisites](https://tauri.app/start/prerequisites/)). |
| A display | The window and its smoke test need one; on a headless machine run them under `xvfb-run` (package `xvfb`). |
| Node.js 24.22.1+ or 26.12.1+ | The test client (`webdriverio`) sets this floor; see [apps/desktop/package.json](apps/desktop/package.json). |

Install and check `apps/desktop` on its own (it has its own `package.json` and lock); from the repository root:

```sh
npm ci --prefix apps/desktop
npm --prefix apps/desktop run test:rust          # the Rust service client's own tests
npm --prefix apps/desktop test                   # the window's status rules (node --test, no window)
npm --prefix apps/desktop run build:release && npm --prefix apps/desktop run build:e2e
xvfb-run -a npm --prefix apps/desktop run check:release   # no WebDriver plugin, no e2e capability, no TCP listener in the release build
npm run build                                    # the smoke starts a disposable service from this checkout's build
xvfb-run -a npm --prefix apps/desktop run e2e    # embedded-WebDriver walks against that disposable service (status, Turkish, bands)
```

The embedded WebDriver plugin (an unauthenticated server on 127.0.0.1:4445) exists only in builds made with
`--features e2e`; never ship one. The window talks to the service only through Rust, and finds it through the `deckent` on
PATH: `deckent paths --json` (its `runtimeEndpoint`) in the folder the window starts in, then in the last project whose service
answered. A folder whose installation has no service listening (such as the home folder, which `deckent init` configures) is passed
over. Start it from your project folder; a walk or smoke pins HOME, PATH and the folder to a scratch installation. With
`DECKENT_SMOKE_V34` set to a previous-protocol build's CLI entry, the smoke also walks the version band against its CLI and its service;
without it the smoke prints that walk under `skipped`. CI's desktop job builds the previous protocol's last main commit for it.
Both GUI checks refuse to run unless `DISPLAY` is served by Xvfb (as under xvfb-run) and start their windows on it only
(`GDK_BACKEND=x11`, no `WAYLAND_DISPLAY`): under WSLg, GTK would otherwise draw them on the Windows desktop through Wayland even inside
xvfb-run.

## A 30-minute quickstart

Use the first half hour to install, build and run one test. This is a suggested session plan,
not a timing guarantee: downloads, Docker access and native compilation vary by machine.

```sh
git clone https://github.com/Verhex/deckent-next.git
cd deckent-next
npm ci

# Build the lock-verified bubblewrap binary, then stage it for source tests.
# Use a fresh output directory; build-bwrap refuses a non-empty destination.
node scripts/build-bwrap.mjs --arch all --out .pack/bwrap/contributor
node scripts/build-bwrap.mjs --stage-dev .pack/bwrap/contributor
# After a rebuild, restart any terminal or service that still runs from this checkout.
npm run build

# A policy contract test: no Docker fixture or provider key is needed.
VITEST_MAX_FORKS=2 node_modules/.bin/vitest run --configLoader runner \
  tests/contracts/policy/permission-mode.test.ts
```

[`npm ci`](https://docs.npmjs.com/cli/v11/commands/npm-ci/) installs the dependency lockfile;
it replaces an existing `node_modules`. Do not update dependencies just to get started.
If installation reports a lockfile mismatch, include the error in your issue.
An audit notice about moderate vulnerabilities is separate from the install exit code. After a successful install,
you can continue to the build while investigating `npm audit` and reporting the affected packages; this does not
establish that the dependencies are safe. Do not run `npm audit fix --force`: it can replace locked dependencies
with incompatible versions. Dependency fixes need their own reviewed change.

If `deckent-next` already exists, enter it and run `git status` instead of cloning over it. Rerun `npm ci` after an
interrupted dependency install; it replaces `node_modules` and preserves source edits. Keep an incomplete clone and
clone to a new directory. A failed bubblewrap build needs a fresh `--out` directory; stage only a completed build.

The bubblewrap recipe and hashes live in [packaging/bwrap/bwrap.lock.json](packaging/bwrap/bwrap.lock.json).
Linked license texts are committed in [packaging/bwrap/licenses](packaging/bwrap/licenses) and must match the lock hashes.
The explicit staging step supplies the sandbox to source-mode tests and the subsequent build.
Do not use `--record` to bypass a hash mismatch. For another build, choose a new `--out` path.
A successful build ends with `bubblewrap=present` or `bubblewrap=staged from …`. On Linux a build that cannot stage the locked
bubblewrap stops with `BUBBLEWRAP_BUILD_REQUIRED`; only off Linux does it print `bubblewrap=absent (not Linux)`, which means no
sandbox was supplied. Fix staging before testing sandbox behavior.

### Bubblewrap cache and Alpine pin refresh

CI restores `.pack/bwrap/cache` with an exact key covering the lock, build recipe, build driver,
cache verifier and target/runner architectures. It stores the built outputs and fetched APKs.
`node scripts/build-bwrap.mjs --reuse --arch x86_64 --out <fresh-directory>` verifies the input
identity, all recorded file/APK SHA256 values, complete installed package inventories, source,
license texts and binary SHA256 against the lock before using a hit. Sysroot inventories must
equal the lock; the host inventory is retained and checksum-verified, but may differ from the
lock's historical host snapshot. Only a missing build cache
runs Docker. `--verify-cache --arch x86_64` checks it without staging. APK signature verification
remains enabled during installation. A corrupt cache fails; it is never silently trusted or retried.
The cache checksum manifest detects corruption; the committed lock remains the binary authority.
Actions caches can expire or be evicted: this is not a permanent Alpine mirror.

The required `ci` preparation step uses the exact key
`bwrap-v2-${runner.os}-${runner.arch}-x86_64-${hashFiles(lock, recipe, driver, verifier)}`.
The four hashed paths are `packaging/bwrap/bwrap.lock.json`, `packaging/bwrap/build.sh`,
`scripts/build-bwrap.mjs` and `scripts/bwrap-cache.mjs`; there are no prefix restore keys.
An eviction or an input change takes the cold source-build path, without relying on an older cache.
To exercise that path locally with a new empty cache (Docker must be reachable):

```sh
bwrap_cold=$(mktemp -d)
node scripts/build-bwrap.mjs --reuse --arch x86_64 --cache "$bwrap_cold/cache" --out "$bwrap_cold/x86_64"
node scripts/build-bwrap.mjs --verify-cache --arch x86_64 --cache "$bwrap_cold/cache"
node scripts/build-bwrap.mjs --stage-dev "$bwrap_cold/x86_64"
node scripts/build-bwrap.mjs --reuse --arch aarch64 --cache "$bwrap_cold/cache-arm64" --out "$bwrap_cold/aarch64"
node scripts/build-bwrap.mjs --verify-cache --arch aarch64 --cache "$bwrap_cold/cache-arm64"
```

The image digest, source SHA256, every sysroot pin and output SHA256 remain mandatory.
Build-host tools (including Python, zlib, expat, alpine-release and apk-tools) resolve from
Alpine's signed repositories at build time; their old versions are not installation constraints.
Host changes still have to produce the exact locked executable bytes. Rootless Docker and
Podman's rootless info are detected before building, so container root keeps its caller mapping
instead of chowning outputs to a subordinate host uid. Rootful builds chown to the caller.

`BWRAP_BUILD_FAILED` includes the first build/probe error and the retained `build.log` path.
A Docker connection failure calls out Docker; an unavailable sysroot pin also identifies
`BWRAP_PIN_REFRESH_REQUIRED` and the refresh path. Failed builds are not retried implicitly.
Keep a failed or half-built output for diagnosis, choose a fresh `--out` directory, then stage
that successful output with `--stage-dev` or set `DECKENT_BWRAP_BUILD` to it before `npm run build`.
The driver refuses non-empty output directories and never deletes unknown data to retry.

The daily/weekly/manual **platform verification → deps-watch** job runs
`node scripts/refresh-bwrap.mjs <fresh-evidence-directory>` in the digest-pinned image. It resolves
a candidate host closure and every sysroot, updates the direct pins, builds once to record hashes
and again in check mode to compare them, and retains the inventories, logs, lock delta and
`PR-BODY.md`. It modifies the checkout's lock/runtime identity only after both builds succeed.
Linked-library version changes that need a new verified license text stop for maintainer review.
It never updates the build image, source tarball, shipped architectures or source/license pins silently.

The watch runs independently of the advisory macOS/Windows verification matrix and stays read-only.
A separate `deps-publish` job, the only one with
`contents: write`, `pull-requests: write` and `issues: write`, runs only when the watch verified a refresh and found
no integrity problem. It installs no packages, builds nothing and runs no candidate code: it checks
out the base the watch resolved, re-verifies the uploaded `deps-watch-<attempt>` candidate and runs
`scripts/publish-bwrap-refresh.mjs` to open a draft `build(bwrap): refresh pins (Alpine <release>)`
pull request. It changes only the lock and generated runtime identity, reuses an existing PR and
never force-updates or merges. Before creating a candidate ref it deletes older orphan
`build/bwrap-pins-<hex>` refs only when the tip is an Actions-bot pin-refresh commit touching
only the admitted files and has no open PR. Human-owned or reviewed branches are preserved.
If GitHub refuses PR creation (for example HTTP 403), it opens an issue with the candidate branch
and verified evidence, and records it in the job summary. If issue creation also fails, the job
fails with both errors and the evidence link. No repository-setting change or extra secret is needed.
Independent maintainer review and hosted CI remain mandatory. GitHub-token-created PRs need an explicit maintainer
CI dispatch on the candidate branch; their creation does not itself trigger the normal PR workflow.
Both required checks accept [documentation-only PRs](scripts/ci-docs-only.mjs) after classification
and `lint:checks` succeed. Other PRs and all other CI events run the full suite in 20 duration-balanced
shards per Node version. A separate, non-required
`duration weight drift` job turns red when a test file runs far over its recorded weight, which means the
generated duration weights are stale
([CI and verification](.deckent/docs/architecture/modules/ci-and-verification.md)).

Check the compiled entry without linking a global executable:

```sh
node dist/composition/core/cli/internal/entry.js --version
```

## Run one test file

From the repository root, pass its path to Vitest. `run` exits after the selected tests;
[`--configLoader runner`](https://vitest.dev/guide/cli.html) loads this repository's configuration.

```sh
VITEST_MAX_FORKS=2 node_modules/.bin/vitest run --configLoader runner \
  tests/contracts/policy/permission-mode.test.ts

# Narrow further by test name.
VITEST_MAX_FORKS=2 node_modules/.bin/vitest run --configLoader runner \
  tests/contracts/policy/permission-mode.test.ts -t 'never lowers deny'
```

Replace the path with the file relevant to your change. Most contract tests use temporary
project and global state; they do not require a configured personal installation. Source-mode
sandbox tests still need the staged bundle; tests that spawn `dist` entries need the build.

| Check | Runtime and environment notes |
|---|---|
| One contract test file | Start here. Time and memory depend on the file; report the duration printed by Vitest, rather than assuming a suite-wide estimate. |
| Docker integration tests | Need Docker and `DECKENT_TEST_DOCKER_IMAGE` pointing to a locally available image ID. Without it, some files skip; inspect the skipped count. |
| Sandbox integration tests | Need staged bubblewrap and host kernel capabilities. An unsupported-host skip does not verify isolation. |
| Full test suite / `npm run verify` | Broad, resource-intensive checks coordinated by maintainers. The configuration defaults to four workers; use targeted tests for a normal PR. Do not run a build while a test suite is active. |

A sample of the quickstart policy test on 2026-10-09 (Linux x64, Node 24.21.0 before the floor was
raised to 24.22.0, Vitest 5.0.1, two-worker limit) passed 9 tests with no skips in 2.59 seconds. GNU `time -v` reported a maximum
process RSS of about 464 MiB; this is not aggregate suite memory. It is one local sample, not a
setup-time or full-suite estimate. Docker and sandbox execution were not exercised by that test.

To prepare the Docker test fixture on a Linux amd64 development host:

```sh
docker pull --platform linux/amd64 \
  node@sha256:43b9ba1142b8dcf33fa8f922ca1be85714adc444e0586c7cf7726daaeabc1bea
export DECKENT_TEST_DOCKER_IMAGE="$(docker image inspect --format '{{.Id}}' \
  node@sha256:43b9ba1142b8dcf33fa8f922ca1be85714adc444e0586c7cf7726daaeabc1bea)"
VITEST_MAX_FORKS=2 node_modules/.bin/vitest run --configLoader runner \
  tests/contracts/adapters/docker-image.test.ts
```

The pull reference pins the image content. The environment variable uses the resolved local
image ID, which can differ from the pull digest. This is the test fixture, not a coding-worker
image. Other host architectures need a compatible fixture; do not assume amd64 coverage proves
their behavior. See [scripts/ci-docker-fixture.sh](scripts/ci-docker-fixture.sh) for CI's preflight;
that script expects `GITHUB_ENV` and is not a local setup command.

## Design and checks

Read the [architecture overview](docs/architecture-overview.md) and [glossary](docs/glossary.md).
Use the existing typed application contract, keep domain logic pure, put external I/O behind
ports and carry identity, scope and policy through operations. Preserve negative tests for denied,
stale, cancelled or uncertain work when they are relevant to your change.

For source changes, run typecheck, ESLint on changed source files, the architecture check and
relevant test files. Replace `src/path/to/changed.ts` below with the actual changed file.
For documentation changes, run the architecture and documentation checks and check relative links.

```sh
npm run --silent typecheck
node_modules/.bin/eslint src/path/to/changed.ts
node scripts/lint-arch.mjs
node scripts/lint-docs.mjs
```

| If a check reports… | What to do |
|---|---|
| A dependency direction or private import violation | Import the unit's public entry and move the responsibility to the correct layer; see [ARCHITECTURE.md](ARCHITECTURE.md) for detailed contracts. |
| A new mutable policy literal | Reuse the registry or configuration contract. Protocol and security invariants remain versioned code. |
| A missing translation | Add matching `en` and `tr` catalog entries through the shared renderer. Follow the [Turkish glossary](docs/glossary.tr.md) for Turkish wording. Mention translation help needed in the PR. |
| An unapproved Markdown path | Propose the exact new documentation path in `arch.json`'s Markdown allowlist; explain its purpose. |
| A file or unit size violation | Split by responsibility, preserving behavior and coverage; do not remove capabilities to satisfy the limit. |

The root `README` files introduce the product, `docs/` explains public concepts and
`ARCHITECTURE.md` contains detailed engineering contracts. `PLAN.md` and the hidden development
folders contain maintainer coordination and historical notes, which can include Turkish text.
You do not need a private development dashboard to submit a contribution.

[CHANGELOG.md](CHANGELOG.md) tracks the beta line; the closed alpha history is in
[CHANGELOG-alpha.md](CHANGELOG-alpha.md). Every live beta release bumps `1.0.0-beta.N`
and adds exactly one human-curated line: version, date, landed commit and what it brings.

## AI-assisted contributions

AI-assisted contributions follow the same review bar as every other contribution.
You must be able to explain the change, run the relevant checks and take responsibility
for its correctness, security and suitability for the project.

Material AI assistance means AI-generated or AI-directed code, tests, documentation or
design decisions that substantially shape the submitted change, beyond spelling fixes
or routine autocomplete.

Briefly disclose material AI assistance in the PR description and identify what it helped
with; if there was none, say so. Prompt or transcript uploads are not required.
For example: “AI assistance: helped draft the parser tests; I reviewed the assertions
and ran the targeted checks.” A disclosure does not replace an explanation or test evidence.

Bulk automated PRs require prior agreement with maintainers in an issue before submission.

## Pull request expectations

- Explain the problem, resulting behavior and affected paths. Link an issue when available.
- Keep the change focused, preserve existing behavior and include relevant failure-path coverage.
- List exact commands and results, including skipped tests, missing prerequisites and unverified platforms.
- Update affected documentation and both English and Turkish product strings.
- Keep secrets, local state and the separately distributed paid Team and Enterprise code out of the PR.
- Use descriptive commits; `docs: clarify the scope example` or `fix(policy): preserve a deny` follows existing practice.

The current PR template includes maintainer tracking fields. External contributors can mark private
tracking, deployment and reviewer fields **not applicable**; describe your branch, base revision,
changes and checks in the public sections. Do not invent a review result. Maintainers handle review,
integration and release; a passing local test alone does not establish that a change is ready to merge.
