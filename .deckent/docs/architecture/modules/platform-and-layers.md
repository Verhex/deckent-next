# Platform, katman, başlangıç maliyeti ve donanım ratchet — modül notu

Layer/package listing, startup cost, entries and hardcode ratchet (ARCHITECTURE.md "Packages (current implementation)" taşındı 2026-10-05).
Kaynak/Source: ARCHITECTURE.md @58537c7f lines 565–617, 843–854, 1649–1662; the original text below is verbatim; later dated additions are marked separately.

**A62-ONCE bağlam temeli (2026-11-02; tam yolculuk henüz tamamlanmadı).** Kurulum dili mevcut `ConfigApplication`
ile global kaydedilir; eski proje dili override olarak kalır. Ayrı bir global kayıt, açık seçilmiş legacy kaynağın kimlik,
şirket, kişi ve fiziksel konumunu tutar. Proje bağlantısı ayrı projectId, scope, policy, ledger, runtime ve audit kullanır;
kimlik/token kopyalanmaz. Her kullanım kaynak kimliğini, hedefin fiziksel konumunu ve envanterdeki active/revoked durumunu okur.
İlk sıfır policy/kimlik kurulumu kişinin tanığıyla tamamlanınca, global kayıt yoksa aynı typed register sahibi kurulum ve scope'u kaynak kaydeder;
onboarding ve `init` aynı installation uygulamasını kullanır. Var olan kayıt değiştirilmez; eski kurulum otomatik kaydedilmez.
Eski kurulumun klasöründe `deckent terminal attach --register --apply` config'teki terminal scope'unu ve güncel preview digest'ini kullanır,
yine kişi kartı ve register tanığı ister. Açık `--scope <id>` / `--expect <digest>` yolu korunur.
`terminal attach --register --scope <id> --preview|--apply` kaynak seçer; `terminal attach --scope <id> --preview|--apply`
hedef bağlar. Apply, önizleme digest'i ve command-id ile aynı installer journal'ında koşullu ve kurtarılabilirdir.
`--revoke <project-id> --apply` bağlantıyı geri alır. Bu hazırlık CLI'si model/abonelik kullanım izni sağlamaz.
Bağlantılı eski config v5; legacy v3/v4 okunur. Layout registry v5'te registration ve attachment sabit kaynaklardır.
Bağlantılı config v6, profiller v3 ve global envanter v2 ayrı model kullanım izni taşır; eski config v5 ve envanter v1 okunur.
Her kullanım hedef proje/scope/actor, kaynak owner, iki tarafın policy'si, etkin bağlantı ve imza özetlerini yeniden denetler.
OAuth owner.scopeId korunur; token kopyalanmaz. Kaynakta etkin bağlantı yoksa kart bunu açıkça gösterir, bağlantı yaratmaz.
API bütçe şablonu mevcut provider-spend sahibinde ayrı sıfır hareketli hesap açar; mevcut hesap korunur, abonelik/yerel bağlantı para kapısı açmaz.
Argümansız terminal sağlıklı kayıtlı kaynakta canonical yol/scope/bağlantı/maliyet/yazı alanı kartını gösterir. Esc/Hayır/EOF kalıcı bayt yazmaz.
Kaynak SQLite okumaları, WAL dahil yapılandırılmış boyut sınırındaki özel geçici görünümden yapılır; bozuk/yarışan dosya ve rollback journal reddedilir.
`--lease-revoke <projectId> --apply` yalnız model iznini, `--detach <projectId> --apply` proje bağını ve model iznini geri alır; veri silmez.
`--unregister --apply` yalnız bütün projeler ayrıldıktan sonra kaynak kaydını kapatır; kayıt kurtarma için saklanır.
`--relocate --scope <id> --apply` mevcut kimlikleri korur, eski klasör hâlâ varsa kopya olarak reddeder.
Bağlı proje backup v3 fiziksel kaynak kimliğini ve global config'i taşımaz. Tam kaldırma yalnız hedefin kayıtlı dosyalarını siler ve envanter/izni geri alır.
Varsayılan layout yedekten dönüşte taşınabilir kalır; eski konumlu bir yedek yalnız aynı yetki kimlikleriyle, güncel envanter yolu üzerinden uzlaştırılır.
Başlamadan kesilmiş kaldırma, yeni kişi onayından sonra yalnız doğrulanmış eski etki deposu tamamen boşsa iptal edilip yeni plana geçebilir; eksik/bozuk/claimed/unknown kayıt kilidi tutar.
Şifreli yedek geri yükleme yetkiyi geri açmaz: kaynak kayıtlı olmalı; hedefte `--scope <id> --preview` ardından
`--restore <projectId> --expect <digest> --apply` güncel policy ve bağlantılara yeni izin verir. Eski restore komutu sonraki geri almayı aşamaz.
Kayıtlı kaynağın yedeği alınabilir; kaynak kaldırma önce bağımlılıkların ayrılmasını/kaydın kaldırılmasını gerektirir; gerçek kaynak taşıması aynı kimlikle kayıt konumunu uzlaştırır.
Başvuru: ARCHITECTURE Product data layout.


```text
src/platform/       config, errors/i18n, identity/host, product paths, bootstrap state and shared metadata
src/domain/         pure versioned task/run/policy, provider catalog/binding, model activation and invocation contracts
src/capabilities/   evaluation evidence contracts and validation; no AI semantic acceptance
src/engine/         application transitions and ports for runs/attempts, scheduling, workspaces, installation, runtime,
                    provider inspection, model activation and durable invocation admission/inspection
src/adapters/       SQLite stores/migrations, Git/Docker execution, local runtime socket/native bridge,
                    installation custody/evidence and provider-native adapters
src/surfaces/       shared CLI and MCP parsing/rendering/tool contracts
src/composition/    executable SDK/CLI/MCP/runtime wiring and adapter selection
```

The implemented product includes installed Git/Docker runtime execution and recovery, authenticated local runtime
control, recoverable custom-profile installation, declared provider/model inspection, scoped model activation and
durable native model invocation through runtime-backed SDK/CLI/MCP, task-admission approval, Linux
live sessions, and reference-only Git delivery/recovery. Three subscription coding providers have
recorded real local parallel execution evidence at `652d1c2`; this is not general provider, platform
or dogfood acceptance. The former `b1e430f` A3A-only snapshot is historical, not current capability.
General tool mediation, Brain semantic acceptance and DOGFOOD closure remain open.

Current transport is explicit: CLI Run/Task execution and approval use the runtime client; installation,
worker inspection and patch/integration operations use direct composition. MCP stdio uses runtime for
Run/Task/approval/model/spend and direct composition for catalog/activation. SDK exposes both configured
applications and a runtime client. One application/state owner does not imply one transport; direct SDK
access alone is not evidence of a policy bypass. Further custody/parity changes need their own proof.
Only CLI (including its `terminal` line/rich views) and MCP surfaces are shipped here; the MCP client reaches the owner's local stdio
servers and, since T3 (2026-10-07), Streamable HTTP servers (https; plain http only on loopback); Desktop/HTTP API surfaces, MCP OAuth and IFS
connectors remain targets. Unused translation keys are not handlers or evidence of a shipped surface.

**SDK-IMPORT-FIX (landed in alpha.27).** Model invocability decisions and their shared TR/EN text formatter
belong to `engine/core/model-invocation`. Callers import the formatter from engine. The SDK's runtime graph must reach
no surfaces module (including lazy imports), Ink or React; surface contract types remain type-only imports.
The compiled graph is checked by `tests/contracts/composition/sdk-import-graph.test.ts`.

**Startup cost (STARTUP-COST, seventh batch).** A process entry's static import graph is paid on every run. Heavy packages (`ink`,
`react`, `@modelcontextprotocol/server|client`) load only on the entry path that uses them and through dynamic `import()`: the terminal UI
loads with `deckent terminal` / the arg-less TTY opening (`workSurfaceLabels`/`runtimeBuildSkew` live in the `work-labels` unit since TUI1; the
launch itself is `cli-terminal`'s lazy `launchTerminal` since TERMINAL-LAUNCH, 2026-10-07),
`surfaces/index.ts` offers `loadMcpSurface()` instead of `createMcpServer`, and the MCP client SDK loads with the first MCP server start.
`tests/contracts/composition/startup-graph.test.ts` (on `dist`, static edges only) holds this for the SDK and CLI entries and "no Ink/React/
MCP client" for the stdio MCP entry. Measured by the lane: `deckent --version` 468 → 247 ms, SDK import 311 → 237 ms. Next: the whole
`adapters/index.js` barrel on process entries (remaining cost is ESM compile/resolve); a compile cache is a separate decision.
(Done differently by PB-COLDSTART, alpha.50: the host and adapter families load lazily; see the decision log, 2026-10-20.)

**Desktop renderer entry (Desktop S1, 2026-12-12).** The Tauri window bundles `src/surfaces/desktop.ts` (`desktopLocale`, `desktopText`) from source,
the one file besides `index.ts` allowed directly under a package root. It reaches the i18n unit's desktop door (`platform/core/i18n/desktop`:
the desktop family on the same `createMessageRegistry` constructor, no other catalog) instead of the platform barrel; arch `guards.desktopRenderer`
lets only `apps/` import the entry and rejects any `node:` import in its static reach. The texts add about 4 kB to the window bundle.

**Compile cache (P5a, owner 2026-10-31).** The `deckent` bin and the runtime service entry (`composition/core/cli/internal/entry.ts`, unchanged
path for `bin` and runtime-autostart) are a bootstrap that loads only node: built-ins and the `platform/core/state-root` unit (with the dependency-free `common`
unit's registry; arch `guards.cliBootstrap`; its own unit so node-free units such as the i18n renderer never reach node: through `common`), calls `enableDeckentCompileCache()` and then imports the CLI (`cli-main.ts`). The cache is the registered layout resource
`compileCache` (`state/compile-cache`) under the global state root, resolved by the state-root unit's `resolveGlobalStateRoot`, which the host unit's
`globalStateRoot`/`resolveGlobalScopePaths` also use. It is used only at the conventional global root (the one without
`DECKENT_GLOBAL_HOME`/`DECKENT_HOME`; a non-default root runs without it, since no agent floor seals every such root), and every agent floor
seals that conventional root even before it exists (the open view creates it 0700, so nothing can be planted for a later CLI; doctor creates nothing,
so its fixed self-test leaves an absent conventional root other than the configured one out of its view instead of not running). Only the runtime service and the bare terminal fill it, and only below an existing global root of this user; every other command reads it (`readOnly`, Node ≥ 26.8; on Node 24 it runs without it), so read-only commands stay
byte-identical on disk. It is used only as a chain of real directories of this user (root without group/other write; `state`, the cache and its per-version directories owner-only; no link; the cache's real path is its own path); `NODE_DISABLE_COMPILE_CACHE` or the registry's
`DECKENT_DISABLE_COMPILE_CACHE` turns it off. Agent shells: global roots are hidden (outside the project) or sealed (inside it; the hard floor
counts every global root's registry resources as product paths — the bundled bwrap copy's `bin` included (Astra 2867) — and the agent edit/read deny lists name the same in-project paths from the
same global-root derivation). Uninstall removes Node's per-version directory as a cache member when the
installation's root is the global root, only after every recorded cache writer has ended: each filling process (runtime service, bare
terminal) first looks for the removal fence (`removing`; present: it creates nothing and runs without the cache), then records itself as a new
exclusive leaf (`writers/<pid>-<start>-<random>`, created `wx` 0600 — an existing name, link or not, is never opened; ended writers' plain
single-link records are unlinked by the next filling start) before Node can write the cache at its exit, and only then looks for the fence
again. The removal creates that fence exclusively first (an existing one of a refused removal must be this user's plain single-link file with
mode & 077 == 0), then renames `writers/` to `writers.<random>` — the linearization point (Astra 2867 R2-b) — and waits for the processes of
every record in every records directory (registry `cacheWriterWitness` bound, start time guards pid reuse). Dekker order: a record made before
the rename moves with it and is waited for; a writer that checks after it sees the fence, withdraws its record from either location, never
keeps a `writers/` it made, and runs without the cache. The records are coordination, never a member: removed with the cache, but no part of the
members or their version (the rename or a withdrawal never moves it, and a removed cache with an ended writer's leftover record observes as
absent, so a resumed removal settles as applied — Astra 2876), and a `writers/` that reappears during the removal belongs to such a late writer and is left to it, so a late writer never leaves
the removal half done. A writer suspended across the whole removal (its first check before the fence, its record after the fence is gone) can fill a cache directory that survived the removal (a kept stray beside it); that equals a new writer after the removal, never a half-removal. An unreadable record or a writer still running at the bound refuses with nothing removed and the fence kept (a rerun
continues); writer records are coordination, not cache members (removed with the cache, outside its member list and version), the fence last. Uninstall also waits for
the stopped service's own process within its stop budget; a project installation keeps the shared global root. Enterprise executables can call the same function
from `deckent/extensions` before `runCli`; their entry's static imports are not cached. `startup-graph` pins the bootstrap's static reach.

The shared-ledger `model-invocation-process` contract test (whose temporary 45 s bound this slice removed to the 30 s default) exceeded
that default on a GitHub runner roughly 2× slower than local; `DECKENT_TEST_STARTUP_COST=1` records each phase (SDK import/client, CLI
client, runtime ready/stop, invoke-to-provider, durable settlement, MCP ready/call/close, cleanup) opt-in. The measured root cause was 64
sequential process launches inside one `it` (CI-FIX F6, sixteenth batch); the file is now five steps sharing one `beforeAll` fixture and
process-identical assertion counts, longest step ≈ 7 s locally (`b9b2ce15`). The earlier 22–23 s single-test measurement predates the
split and is no longer current evidence; a real GitHub runner run is the open proof.

CI preparation (CI-FIX F1–F3): the required Linux job pulls the Docker test fixture by digest (`bash scripts/ci-docker-fixture.sh`:
`node@sha256:8ec5d755…`, local image id checked and exported as `DECKENT_TEST_DOCKER_IMAGE` through `GITHUB_ENV`; a failed daemon, pull,
identity check or unprivileged container run fails preparation — tests are never skipped). It then builds bubblewrap in check mode, stages it
(`scripts/build-bwrap.mjs --arch x86_64 --out …`, `--stage-dev …`), builds the product and runs `scripts/ci-shell-realm.mjs`, which checks both
staged trees against the lock, places the launcher through the service path and requires the compiled `doctor.shellRealm` to select usable
bubblewrap (only the ephemeral runner enables user namespaces via its AppArmor sysctl; not a product installation step; `realm-arm64` stays
disabled). Workflow expressions are checked locally with actionlint v1.7.7 (`go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.7`,
then `actionlint -shellcheck= -pyflakes= .github/workflows/*.yml`; no npm dependency).

Domain cannot import platform or other packages, host modules or ambient host globals. The purity gate also rejects
composition access to domain decision functions while allowing schema/type wiring; static analysis does not prove
all semantic purity. Surfaces may consume public platform/domain/capabilities/engine APIs and never adapters.
Engine consumes public platform/domain/capabilities contracts; adapters implement engine ports. Composition is the
only layer that wires adapters to applications and surfaces. Cross-unit dependencies and cycles are declared and
gated in `arch.json`; package imports use public `index.ts` barrels and `internal/` remains package-private.

The effect engine owns sandbox write-set application and result description through classification, decision, parent-creation and effect
ports; host-shell retains native listing, filesystem scanning and directory custody. The workspaces engine owns file ranking and index-cache
freshness through an explicit walk and clock; workspace-read retains descriptor access and the runtime wrapper's defaults. Existing adapter
exports remain aliases of these implementations, preserving caller contracts, approval order, audit ownership and result text.

Current compiled entries include the CLI and MCP composition binaries; the CLI starts the local runtime service. SDK, CLI and
MCP share the implemented inspection, activation, installation and runtime-control contracts; capability-specific
linked execution evidence defines where parity is complete. New package names have no compatibility import aliases.

HARDCODE-P1-B (landed, `e3dc5ff2`; owner order Jev e2b81339 2026-10-02, built in the D4 night 2026-10-03): `models.json` schema 2 owns the top-level effort vocabulary
in declared ascending order and Anthropic `metering.promptOverheadTokens` / `thinkingBudgetMinTokens`.
The adapter derives its runtime enum/rank from this vocabulary; model levels must be a strictly ascending subset,
with a declared default and any off ceiling in the vocabulary. Runtime admission still checks the pinned row;
TypeScript effort strings no longer encode a second closed vocabulary. Missing parameters and old asset versions
throw typed `ZodError` at module load; no silent defaults. Positive safe integers and schema/order constraints remain code.
The shipped vocabulary, 2048 local prompt reservation allowance and 1024 manual-thinking minimum are preserved.
The minimum/effort sources were verified 2026-10-03; model rows retain their 2026-09-29 snapshot as the asset note states.
OpenAI-chat owns `internal/metering.json` schema 1: request/message/tool estimate overheads 64/16/32,
validated once at load and read by its existing UTF-8-byte estimate. These overheads are local estimate policy,
not vendor-count guarantees; the provider counter remains the separate counting path when available (since 2026-10-31 a
transport without a counter returns an `estimated` measurement, bytes sent plus its registry `promptFramingAllowance`; only
BeUser reserves on it, the Brain and the agent turn ignore it, see [BeUser](beuser.md)). No config, ledger,
provider protocol or public surface is added. Proof: `proof/HARDCODE-P1-B-2026-10-03/`; independent review remains open.

**Mimari kapılar (ARCH-GUARDS, 2026-10-06; geliştirme kapısı, ürün davranışı değişmez).** `scripts/lint-arch.mjs` yeni kurallar: `src-boundary`, `test-host-import`, `host-word`, `slug-cap`, `tier-direction` (paketler arası), `tier-budget`, `effect-flow`. `arch.json` yeni `guards` bölümü, `budgets.tierLines` ve `literals.allowUnits` taşır; `markdown.writerModule` kaldırıldı (src hiç `.md` yazmaz; DECKENT-MD 2026-10-08 sonrası istisna: `deckent init` onaylı proje talimatlarını ve köprülerini yazar). `test:host` artık `n1-card-wire.test.mjs`'i içerir ve derlenmiş `dist` gerektirir (verify sırası build → test:host zaten doğru). Kalan: G-f (kapalı z.enum), G-i/G-j/G-k (SDK/overlay), içerik tabanlı G-h; host-word allowlist'indeki 3 i18n/yorum girdisinin düzeltilmesi; `slugCaps` küçültme (engine 23, domain 3); `effectFlows.frozen` 21 dosya C11 göçüyle azalacak. `host-path` (G-d2, 2026-10-18): kullanıcı ev dizini yolu (`arch.json guards.hostPaths.patterns`) `.deckent/docs`, `.agents/skills`, `.cursor/rules` ve `tests/fixtures` altında kırmızıdır; kalan izinli eşleşmeler `guards.hostPaths.allow` içinde yalnız azalabilir (2026-10-18 skill yüzeyi sonrası 20 dosya/138 eşleşme; güncel sayı `arch.json`'dadır), temizliği dosya sahipleri kademeli yapar. Karar noktaları: composition 6500 + enterprise tier ayrı bütçe anahtarı (4000); `qwen-decision.README.md` markdown kapısı kararı.

**Kurulum bağı v2 (IDENTITY-BINDING-V2, 2026-10-06, `wave/2`).** Yazım expand/contract: platform makine bağı alpha.6 v1 şeklinde yazılır; v2 kaydı `binding.schemaVersion: 2`, `strength: 'machine' | 'weak'`, `source: 'configured' | 'platform' | 'location'`; kimlik kaydı `schemaVersion: 2` kalır, eski v1 (makine gücü) okunur ve eşleştiği sürece yeniden yazılmaz. Ham makine değeri kayıt/çıktı/loga girmez; yalnız sabit uygulama anahtarlı HMAC (`deckent.installation-binding.v1`). Yapılandırılmış kaynak: mutlak yol, salt okunur, symlink izlenir (secret/downward API `..data`), normal dosya, `identityProbe.outputBytes` sınırı, 16–256 karakter `[A-Za-z0-9._:-]` belirteç, tek tekrar eden karakter/sıfırlar reddedilir; bozuksa okuma ve yazma yolunda `INSTALLATION_IDENTITY_SOURCE_INVALID`. Karşılaştırma (engine `assessInstallationBinding`): konum farkı → RELOCATED; makine kaydı + makine yakalama → digest; makine kaydı + yalnız zayıf yakalama → RELOCATED (alpha.6 atlıyordu); zayıf + zayıf → eşleşme; zayıf kayıt + aynı konumda makine yakalama → yazma yolunda güçlendirme. Yükseltme: read yolu `pendingWrite` bildirir, dosya/dizin/kilit yazmaz; bağsız v1 kayıt yalnız zayıf bağ mümkün ortamda sonraki yazma yolunda (kimlik yazma kilidi altında, kilit içinde yeniden yakalama) v2 zayıfa yükselir; makine kimlikli ortamda açık `--keep/--new` değişmedi. `installation.requireMachineBinding` true iken makine kanıtı yoksa her kuruluma bağlı yazma (ilk oluşturma, bağlama, güçlendirme, `--keep/--new`) tipli `INSTALLATION_IDENTITY_MACHINE_BINDING_REQUIRED`; okumalar raporlar, taşınmış makine kaydında önce RELOCATED. `InstallationIdentityRead` eki `binding: { strength, source }`, `pendingWrite`; `bindingCapability: 'supported'` artık herhangi bir bağ demektir. Doctor EN+TR bağ gücü/kaynağı ve requireMachineBinding sonucu; JSON `installationBinding: { capability, strength, source, required }`. `init policy --apply` kimlik deposunu yerleşik yapılandırmanın installation ayarlarıyla kurar. Yazma kabulü (Astra 2382 P1-3): `init policy --apply` ve `init apply/resume` kimlik yazma kurallarını `InstallationIdentityStore.admitWrite()` ile ilk kalıcı etkiden (journal, policy, bindings, config, ledger) önce salt okuma olarak uygular; apply/resume journal kilidi altında hedeflerden önce yeniden uygular; ret durumunda dosya veya journal yazılmaz. Config alanları: `installation.machineIdentity.source` (`null` | mutlak yol; değer gösterilmez/loglanmaz), `installation.requireMachineBinding` (boolean, varsayılan `false`). Rollback: platform makine bağlı kurulumlar etkilenmez; weak/configured kayıtlar alpha.6'da INVALID okunur (kurtarma owner-decisions'ta). Proof `proof/W2-BINDING-V2-2026-10-06/`; Astra incelemesi bekliyor.

**bootstrap-identity / installation-files — v3 okuyucu (owner 78/81, 2026-11-12).** beta.2 (R) alt bağ v3'ü okur, yazmaz; beta.2.1 (R+1) yazarı yayımlandı (ARCHITECTURE "Kurulum bağı v3 yazıcısı"); bu paragraf R okuyucusunu anlatır. Dış kimlik kaydı v2, realm-sealed dış v3 olarak kalır. Alt v3: machine gücü, source configured|platform, machineDigest, canonicalRoot, device, inode ve sıkı `filesystemIdentity: { kind, value }` (128/256 karakter sınırı). Tek karşılaştırma sahibi `assessInstallationBinding`: M/R/I + aynı kind/value → match, device bilgi; kayıp kimlik, farklı tür/değer veya weak → relocated, device kuralına dönüş yok. Eski v1/v2/weak kuralları korunur. `retainedInstallationBinding` dönüş tipi yalnız v1/v2'dir; yakalamadaki filesystemIdentity alanı bütün yazmalarda ayıklanır. Eşleşen v3 normal okuma ve loadOrCreate yolunda dosya/kilit yazmaz; `--keep/--new` v3'ü INSTALLATION_IDENTITY_NEWER_BINDING ile ezmeden reddeder, kilit içi tekrar denetim yarışa karşı kalır.

Linux üreticisi mevcut local-runtime-socket native modülünde açılmış dizin üzerinde tek `fstatfs` çağrısıdır (alt süreç/udev yok); fsid iki 32-bit kelimenin word[0]/word[1] sıralı 16 küçük harf hex (GNU stat %i sırası) gösterimidir, UUID değildir. `installation-files/internal/filesystem-identity-registry.json` yalnız ext4'ü `linux.ext4.statfs-fsid.v1` olarak açar; diğer tür/platformlar unavailable kalır. Shared `platform/host` mountinfo ayrıştırıcısı personal custody ile ortaktır; en uzun kapsayan mount, kök `/`, aygıt ve statfs türü denetlenir, sıfır kimlik ve değişen dizin reddedilir. Native yoksa unavailable; platform/configured makine bağına etkisi yoktur. Doctor `installationBinding.filesystemIdentity` içinde yalnız `{ status: available, kind }` veya `{ status: unavailable, reason }` verir; değer yayınlanmaz. beta.2'de F1 ve eklenmiş klasörlerin kurtarma sınırı sürer; bu gözlem yeni yazarı etkinleştirmez. Lead kararı (2026-11-12): yalnız dizinin kendi en uzun kapsayan mount kaydı denetlenir; başka yerdeki tam-kök alias (ör. WSLg) aynı dosya sistemidir ve ret üretmez. Kendi mount'unun `root` alanı `/` olmayan alt-dizin bind reddedilir; başka dosya sistemi kendi fsid'siyle değerlendirilir.

**Hata kataloğu temizliği ve doctor birimi (`wave/2`).** `src/platform/core/errors` registry'sinde numaralı legacy kod yoktur (80 `DECKENT_Exxx` + `INVALID_RUN_ID`, `INVALID_PHASE`, `CONFIG_ALIAS_CONFLICT` silindi; `DECKENT_E004` → `CONFIG_FILE_INVALID`, çıkış 78); `errors-output` sözleşme testi src'de başvurulmayan her kodu reddeder; bilinmeyen kod `error.unknown` metnine düşer. `LAYOUT_*` (5 kod) EN/TR `governance.json` cümleleriyle `validate/issues.ts` render noktasında `KOD: cümle` olur, `issues[].reason` ham kod kalır; `LayoutError` doğrudan çağrıda hâlâ yalın kod taşır (açık takip). `DispatchError` kodları (`DISPATCH_ARTIFACT_REQUIRED|CONFLICT|NOT_ADMITTED|PROFILE_VALIDATION_REQUIRED`) registry'ye eklendi; `queryFailure` tipli kodu yalnız registry'de varsa korur, sahte `{code}` taşıyan hata `INVENTORY_UNAVAILABLE` kalır. SDK `createCrossVerifyContractError`, `createExecutionAuthorityError`, `createExecutionAdmissionError`, `createDockerLifecycleError` export'tan çıktı. `src/surfaces/core/doctor` (bağımlılık: engine/toolchain-currency, platform/i18n) `renderDoctorReport`, `shellRealmLines`, `installationBindingLines`, `imageRefreshText` taşır; toplama `cli`'da kalır (doctor→cli bağımlılığı döngü olurdu); cli birimi 2003 → 1976 satır, bütçe 2000.

## SQLite ledger concurrency (R6)

alpha.47, evidence `deckent-refactor-work/proof/ALPHA47-2026-10-18/HANDOFF-S0-S1-R6.md`.

- A writer open of a current-version ledger (`openSqliteLedger`) takes no write lock. Only a version that needs migration, or one that is
  newer or unreadable, takes `BEGIN IMMEDIATE`; `migrateLedger` re-reads and judges it there, so a concurrent migrator cannot be skipped.
- The running service holds one read-only anchor connection (`openSqliteLedgerAnchor`: one read maps the WAL index, no transaction is
  held) from the start-time upgrade until its work ends, and closes it when a start fails. While it is open no client's close is SQLite's
  last one, so `-wal`/`-shm` are not checkpointed, unlinked and recreated under concurrent client opens. It blocks no writer or checkpoint.
- `storage.sqlite.busyTimeoutMs` defaults to 5000 ms (was 100). `ATTEMPT_STORE_BUSY` stays the typed refusal after it.
- The managed-file preflight re-observes a fully private zero-link companion (an unlink in progress whose process was descheduled) at most
  `companionReobservations` times, `companionReobservationDelayMs` apart (`managed-files/internal/companion-limits.json`). A present unsafe companion fails closed at
  once with its diagnostic (reason, mode, links, companion, stage); one still zero-link after the bound fails closed as before.
- Without a running service (CLI clients only) companions still churn; the bounded re-observation covers that case.

## Runtime service liveness and restart (alpha.51)

- **LIVENESS-EINTR:** the peer liveness witness observes HUP/ERR/NVAL with one zero-duration `ppoll` that blocks catchable signals for the call, so a handled
  signal such as SIGCHLD no longer reads as a disconnected client. A tool call that finished before a genuine turn cancellation is still reported
  `cancelled`; its result text carries the applied write set (owner decision on a completeness flag or new status open: PLAN IPTAL-ETKI-DOGRULUGU).
- **Restart fingerprint:** `restart-exempt.json` lists members of restart sections that every request re-reads (`admission.registry`); a member is added only
  after proving no start-time capture.
- **Service manager:** terminal/`runtime restart` refuses a service that systemd runs only when systemd confirms it: `/proc/<pid>/cgroup` names
  a candidate unit (a `<name>.service` leaf counts, `user@N.service` and `.scope` leaves do not) and `systemctl [--user] show -p MainPID` (2 s bound)
  must report this process; with no bus or no answer the check is off. It names `systemctl [--user] restart <unit>`.


**bootstrap-identity — beta.2 yeniden bağlama tüketicisi (owner 79/88/92/94, 2026-11-12).**
`classifyInstallationRebinding` yalnız relocated için tek saf sınıflandırıcıdır: makine gücündeki v1 veya
v2 machine kayıt ve machine yakalama aynı digest/kök/inode, farklı device taşıyorsa device-only; diğerleri moved.
V3 yazıcı çiti önce işler. `resolveRelocation` keep için zorunlu sınıf/dayanak alır, new açık kalır; kilit altında
yeni yakalamada açık sınıfın moved'a dönüşmesi reddedilir, moved kabulü her iki sınıfı da karşılar.
Bind/strengthen değişmez. Device-only policy okumadan herkese açıktır. Moved sırası aynı project.attach tanığı
(iki env'de AI işareti), dosyada doğrudan adlandırılmış installation/rebind/moved allow + scopes all,
statik macOS sade proje istisnası, tipli INSTALLATION_IDENTITY_REBIND_REQUIRED reddidir.
Kural eşleştirmesi ledger/kapsam üyeliğini açmaz; FilePolicySource mevcut dosya güvenliğiyle taze revizyonu okur.
Her kapsamda deny/restriction/require-approval, wildcard ve rol kaynaklı retler kuralı kapatır; roller izin vermez.
MacOS sade koşulu attachment lifecycle kilidinde kurulum/kök/entry ve unregistered geçmişini denetler;
aynı kullanıcının ilgisiz kaynağı istisnayı kaldırmaz. Yedek restore witnessed=true değeri terminal tanığı değildir:
attachment keep portu yalnız açık sınıfı kabul eder; normal authorize edilmiş yol human-tty verir.
CLI sınıf/dayanağı geçici kardeş alanlarda gösterir; lastResolution ve installationIdentityResolutionSchema
aynıdır. Kayıtlı kaynak kendi klasöründe eski reddi korur; başka klasörde kişi/kural kimliği bağlar, bağlantı
kayıtlarını uzlaştırmaz. Kurum politikası kişi/açık onarımı daraltamaz. Kopyayla taşınan kural, aynı hesapta
işaretsiz PTY, doğrudan dosya düzenleme, weak bağ, clone/snapshot ve eski binary sınırları için
[Installation moved](../../../../docs/known-limits.md#installation-moved) geçerlidir; bu sınırlar ürün kabulü değildir.


**Installation relocation control v1 (321, beta.2.3 reader and beta.2.4 writer).**

The installation identity storage codec recognises an additional required `relocationControlSha256`
on a protected bound v2 record in `identity.json`. Its value is the lowercase SHA-256 of the exact
`relocation-control.json` bytes in the same registered installation identity directory. The public identity,
binding, realm seal and `lastResolution` schemas stay unchanged. The digest detects loss and mismatched
generations. It conveys no authority. Only a valid legacy identity with neither marker nor control uses
the old rules. One without the other, unsafe input, a different installation or an unknown shape blocks
resolution. A writer stages the control first, then publishes the anchor under the same identity lock.
A crash between publications needs reconciliation in beta.2.4. Never remove a record to retry.

The separate permission lives in `.deckent-rebind/<installationId>.json` under the target OS account's
home from `os.userInfo()`, outside both the project and the installation root and excluded from installation backups. Neither environment nor a
control reference chooses the directory. Both files are single-link regular files owned by that account,
mode 0600, with private directory custody and no symlinks. Each is at most 16384 bytes of compact UTF-8
JSON that round-trips byte for byte through JSON.parse and JSON.stringify, without a BOM or trailing LF.
All fields shown are required, extra keys are rejected. Names and references contain non-whitespace
and have at most 256 UTF-16 code units. Generation is a positive safe integer. Both operation requirements
are true and their references differ. The new reference requires a person and its own policy revision.
It never authorizes a move. A new UUID would invalidate the control and requires beta.2.4.

For policy v2, the move permission's `policyRevision` is the effective revision. Join the current
`policy.json` revision and `bindings.json` revision in that order with a literal `+`. For example,
`a-walk277` and `m-walk277` give `a-walk277+m-walk277`. Policy v1 alone uses its single revision
(e.g. `p1`). Do not infer the move revision from `new.policyRevision`. This example uses the same
snapshot for both operations. Keep the source binding as recorded, even for v3. Capture the actual
target data directory after copying. Its capture has `schemaVersion: 2`, including `filesystemIdentity`
when observed. Changing `HOME` alone does not change the account directory used for permission lookup.

The following two lines are independent example documents, control first (digest `f6209d498eb7ad6d2289fbc0fbec0b9c77e5ffaf344717f3191ab2b61e76e8b3`).

```jsonl
{"schemaVersion":1,"installationId":"11111111-1111-4111-8111-111111111111","generation":3,"source":{"schemaVersion":1,"machineDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","canonicalRoot":"/old/.deckent","device":"1","inode":"10"},"keep":{"required":true,"reference":"transfer-3"},"new":{"required":true,"reference":"person-3","verification":"person","policyRevision":"a-walk277+m-walk277"}}
{"schemaVersion":1,"installationId":"11111111-1111-4111-8111-111111111111","generation":3,"source":{"schemaVersion":1,"machineDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","canonicalRoot":"/old/.deckent","device":"1","inode":"10"},"target":{"schemaVersion":2,"strength":"machine","source":"platform","machineDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","canonicalRoot":"/new/.deckent","device":"2","inode":"20"},"principal":{"issuer":"target","subject":"1000"},"operation":"keep/moved","reference":"transfer-3","ruleId":"move","policyRevision":"a-walk277+m-walk277","validFrom":"2026-12-20T00:00:00Z","validUntil":"2026-12-21T00:00:00Z","revoked":false}
```

At 2026-12-20T12:00:00Z the sample permits only the named target account with a current direct
`installation/rebind/moved` grant `move` at revision `a-walk277+m-walk277`, all scopes and no overriding refusal.
`bootstrap-identity` checks both records before and under the identity lock. The installation UUID,
generation, reference, retained source binding, exact machine-strength target capture (including any
filesystem identity), principal, operation, rule and revision must agree. Validity is UTC, inclusive at
the start and exclusive at the end. A missing, unsafe, changed, expired or revoked permission, a weak
target, a different inode, a changed class or a lost rule stops automation before publication. The
terminal witness remains available under existing guards. The plain macOS exception cannot replace proof.
Device-only repair and registered source recovery keep their own rules. A successful keep retains the
anchor and changes the binding, so the old source permission cannot authorize the next move from there.
The result reports `targetVerified` only for verified automation. The audit basis stays `ai-policy`. Its v1 display states that it carries no target permission evidence.

Beta.2.3 creates, migrates and consumes neither document. Only beta.2.4 can issue, rotate, revoke or
reconcile them. Rehearsal with these bytes does not establish rollback from the future writer.
See [installation limits](../../../../docs/known-limits.md#installation-moved).

**project-attachment — beta.2 okuyucusu (r7, owner 78/81/96/104).** Domain eski kurucu şemaları ayrı tutar;
okuma şemaları L2 (dosya sistemi kimliği zorunlu attachment v2), L1/L2 kaynak ve isteğe bağlı lineage taşıyan
registration v3 kabul eder. Envanterin kimlik/şirket/tekillik kuralları korunur; lineage geçmişi tekildir,
headDevice içermez ve uzunluğu max(1, entries.length) ile sınırlıdır. Saf L2 değerlendirmesi kök/inode/tür/değer
ister; üretici yoksa aygıta düşmez. L1 aynı kök/device/inode kuralını korur. Yerel referans ile envanter kopyası
birebir aynı kalmalıdır. Adapter tek gözlem portundan yalnız saklanan L2 için dosya sistemi kimliğini ister.
V3 okuma ham cap+884+51·floor(cap/600) ve normalize cap koşullarını birlikte uygular; N lineage/unregistered
alanlarını çıkarır, durumları active, en çok 20 basamaklı device değerlerini 0 sayar; uzun eski device metinleri
aynen sayılır. Motor mutasyonları ve ilk oturum hazırlığı ilk etkiden önce, depo ve gerçek yayına bağlanmış
ilk oturum referans yazıcısı ikinci sınırda yeni biçimi PROJECT_ATTACHMENT_NEWER_RECORD ile reddeder.
Referans yazıcısı hem gelen hem saklı attachment v2 kaydını korur. Tek istisna, kilitte yeniden okunan ham kayda uygulanan
revoke/detach/unregister 104 yazıcısıdır: sürüm, anahtar sırası, lineage, kaynak ve diğer girdiler korunur;
N değişmediği için yeni normalize boyut reddi yoktur. Shared backup v2 referans veya mevcut v3 envanterle
publication öncesi reddedilir. Lineage onarım algoritması uygulanmaz; kaynakta uyuşmayan etkin girdilerin
saf sayımı ve ATT-D doctor satırı kaynakta bağlıdır; birleştirilmiş sürümün kabulü release yürüyüşündedir.
