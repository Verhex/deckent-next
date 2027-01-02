# Owner kararları ve tarihsel envanter

Tarihli owner kararları, legacy → Next envanteri, modül yapısı/bitiş tahmini, Claude/Anthropic bulguları ve dış owner kararı eşlemesi. Bu yaşayan bir kayıttır: ilk bölümler 2026-10-05'te PLAN.md'den taşındı, sonraki owner kararları doğrudan buraya tarih sırasıyla yazılır. Karar indeksi PLAN.md'dedir.
Taşınan ilk bölümlerin kaynağı/Source: PLAN.md @58537c7f lines 32–73, 111–116, 192–215, 226–243, 318–334, 470–471, 475–479, 481–482, 507–540, 549–575, 576–588; o bölümlerin metni birebirdir (verbatim).

**Owner kararı 2026-09-23 — iki hat ve Enterprise katmanı (Jev 124d141b two_lanes_contract_gate 0,99; core-memory kanun 10):**
Ticari hedef Deckent-Enterprise; Core Apache-2.0/açık kaynak ve bağımsız (owner 2026-09-29 lisans kararı önceki MIT ifadesini aşar; `LICENSE`). Her Core sözleşmesi Enterprise ve ERP adapter'larının
(IFS, SAP, Oracle, Microsoft, Uyumsoft, Logo) Core'u değiştirmeden registry üzerinden giydirilebileceği biçimde kurulur;
müşteri ERP sürümüne göre iç paketlerin yazımı/dağıtımı Enterprise sorumluluğudur. **Sözleşme kapısı:** modüle özel yeni
etki akışı yazılmaz; B06-2 ve IFS genel etki portu üzerine kurulur. **Hat A (dogfood, zaman kutulu):** mevcut B05/B06-1
ile kararlı N → N+1 gerçek iş, benimseme, operatör aktivasyonu, kabul/kurtarma kanıtı; owner DOGFOOD denemesine izin verdi,
yeni etki türü yok. **Hat B (Enterprise'ı taşıyan Core):** (1) genel etki-settlement portu + tek ledger tablosu,
(2) operasyon anahtarlı onay (`require-approval` → onay, ret değil), (3) registry + ayrı dağıtılan Enterprise örnek paketiyle
Core'a dokunmadan takılma kanıtı, (4) company scope tipleri (H34), (5) IFS senaryo tasarımı + sandbox kanıtı M4'ten öne;
IFS erişimi yok, owner yakında sağlayacak — o zamana dek belgelenmiş genel yüzeylerle, çalışıyor iddiası olmadan.
Mevcut beş el yazımı etki akışı (teslim, benimseme, entegrasyon, iptal teslimi, model çağrısı) dogfood sonrası porta taşınır.
Kart eşlemesi: etki portu → C11, operasyon onayı → C12, registry/overlay → A04/FOUNDATION, company scope → H34, IFS → IFS-E2E/MCP-IFS; Hat A → B07.
Sıra: C11-1 ve Hat A ilk dogfood denemesi tamamlandı ([COMPLETED-PLAN](../../../COMPLETED-PLAN.md)) → C12 G1–G3 main'de (`357aeeb`), G4 dördüncü partide → A04-1/A04-2 main'de, A04-3 açık → H34 S1–S4 main'de → B06-2 (owner 2026-09-27 Seçenek A).

## Kalıcı yön ve kararlar

- Müşterinin kurduğu solo/team/on-prem/uzak/air-gapped ürün; Deckent SaaS işletmez. Güvenli Core bağımsız, Enterprise özel dağıtılır.
- Task iş birimi; run/do/autonomous yürütme girişleri, Mission hedef koordinasyonudur. Kind alanı modülerdir, yetki vermez; legacy alias taşınmaz.
- Tek durum/geçiş sahibi, katmanlı paketler, config/registry ile deterministik adapter seçimi. Kaynak boyutu kadar sorumluluk ve bağımlılık kapıları korunur.
- TypeScript Core korunur; Go ancak dar supervisor sınırında aynı iş/yük/arıza deneyiyle kazanım kanıtlanırsa seçilir.
- Proje `.deckent/config.json` sabit başlangıç kaydıdır; gerçek veri yolları yapılandırılır ve gösterilir. Ürün durumu `.deckent` düzeninde toplanır.
- Grafik v2 sürümlü kabul kriterleri ve kind→profil registry; Run adapter sürümü, yürütme kaydındaki tam profil ve ilk Git başlangıç commit'i sabitlenir. Başlangıç commit'i canlı teslim izni değildir.
- Yeni Run kabulü otomatik ilerleme niyetini atomik kaydeder; ayrı yürüt komutu yok. Ortak runtime güncel policy ile ilerletir; eski kayıtlar geriye dönük etkinleşmez.
- Ortak runtime; atomik başlatma izni, kalıcı iptal, kapsamı yapılandırılmış uzlaştırma/çıktı kurtarma. Shutdown süre sonunda işleri iptal etmeden eksik kapanabilir; güncel policy ve aktör audit'i zorunludur.
- Yerel kimlik OS peer credentials; uzak Enterprise güvenilir imzalı kimlik yönü. Kurulum açık, dar, sürümlü profil kabulüdür; mevcut policy sessizce ezilmez.
- IFS Cloud MCP ve Applications 10 native ilk ERP hedefidir. Kesin senaryo/erişim kanıtı dış işlemden önce belirlenir.
- Paralellik sayılarını ürün sabiti yapmayız. İlk yerel iş yükü 6–8 worker/up to 50 task; 8/30 bir kabul örneğidir. Büyük ölçek ancak ölçümle iddia edilir.

## Owner kararı — 2026-09-21: geliştirme dogfooding sırası

- Önce dar doğrulama önkoşulu görünürlüğü, ardından izole ortamda native tam izinli gerçek kodlama worker'ı ve kontrollü patch teslimi. Genel Deckent tool kataloğu ve anlık approval köprüsü ilk coding dogfood önkoşulu değildir; dogfood gözlemleriyle sonraki aşamada geliştirilir. Memory/Mission/Enterprise yüzeylerinin tamamı erken developer dogfood önkoşulu değildir; ürün kapsamı korunur.
- **Faz 1:** Codex, Claude ve Cursor headless ajanları Docker içinde, mevcut abonelik yetkileriyle çalışır. Önce tek adapter'ın gerçek izin/credential/çıktı/iptal/kurtarma uygunluğu kanıtlanır, sonra farklı ajan/model/persona/skill profilleriyle paralel görev dağıtımına genişlenir. Host oturumu seçimi çalışan ürün adapter'ı kanıtı değildir.
- **Worker imajı ve toolchain güncelliği:** Codex, Claude ve Cursor aynı sürümlü imajda; ürün bağlaması immutable imageId, Run boyunca sabit; güncellik raporu ve politika güdümlü rebuild uygulandı (ayrıntı [COMPLETED-PLAN](../../../COMPLETED-PLAN.md)). **r4 (on altıncı parti, WORKER-IMAGE-R4 `0fd2df1b`):** `deckent/worker:r4-20260930` = `sha256:bf6973ec310a64170169034ac4decc8378bc56272fa669d25f2e611ad4123f34`, ürün yoluyla (`toolchains update --apply`) derlendi (Claude 2.1.285 ≥ Sonnet 5.5 asgarisi 2.1.284; Codex 0.159.2; Cursor 2026.09.28-64d2043); WORKER-IMAGE-R5 kaynak adayında paket recipe/history r4 receipt hash'leriyle uzlaştırıldı; apply/auto bağlamdan önce aynı daemon sayaç guard'ını çağırır, builder son denetimi korur (landing/release açık). base imaj digest'i receipt'te yok (yalnız `base.name`); sayaç denetimi yalnız yerel daemon etiketlerini görür; receipt `sourceRevision: unknown`. **Yeni Run admission'ına bağlanması (WORKER-CURRENCY-1 `2231ac8f`): kısmen uygulandı** — model/CLI asgarisi/yaşam döngüsü/aktivasyon admission'da (`WORKER_MODEL_*`/`WORKER_CHANNEL_*` tipli retler); açık: imajın "son kabul edilmiş imaj" katmanı (A3 ikinci kat), öneri → profil revizyonu otomasyonu, API şema anlık görüntüleri.
- **WORKER-IMAGE-R5 (owner 2026-10-03; kaynak adayı):** Paketli r3 geçmişine göre planlanan r4, daemon'da aynı sayaç numarası zaten varsa builder tarafından reddediliyordu. CLI nedeni UNKNOWN olarak gösterdiği için operatör ret nedenini öğrenemiyordu. Yetkili lane `lane/worker-image-r5`, taban `094d765c`: r4 recipe/history uzlaştırması, bağlam öncesi daemon sayaç kontrolü ve EN/TR tipli hata yüzeyi. İmaj build/tag/remove, profil aktivasyonu veya çalışan kurulumda değişiklik yok. Uygulama: paketli r4 → plan r5. Daemon daha yüksek veya eşit sayaç tutarsa plan ve build bağlamı oluşturulmadan tipli ret döner. EN/TR CLI JSON builder nedenini 512 bayt maskelenmiş kesitle taşır. Yazar RED: 3 beklenen ret/yüzey hatası. GREEN: dokunulan 3 dosya/13 test + mevcut history 5 test, typecheck/eslint/lint-arch 0. Geniş hedefli 17 dosya: 160 geçti/10 hata (9 socket/child ortam sınırı, 1 tabandaki i18n oracle uyumsuzluğu). Patch ve sınırlar → dış `proof/WORKER-IMAGE-R5-2026-10-03/`. Bağımsız inceleme, tam yetenekli hostta kalan kontroller, landing/release ve gerçek r5 build doğrulaması lead’de açık.
- Deckent'in kendisine ait bir model geliştirme hedefi yoktur. Deckent iş dağılımını, kapasiteyi, izinleri ve kabulü yönetir; ajan davranışı native executor/provider üzerinden gelir. Task'a atanmış sürümlü profil model/persona/skill'i çözer; bunlar yetki vermez.
- **Faz 2:** yerel LLM runtime'ları, NVIDIA tabanlı model sunucuları ve OpenRouter/diğer provider API veya gerçekten desteklenen abonelik yolları. Mevcut yerel runtime adı/arayüzü kurulumdan doğrulanır; vLLM veya başka hazır çözümler ihtiyaç/ölçümle değerlendirilir, özel model-serving yazmak son seçenektir. GPU gözlem aracı model provider'ı sayılmaz.
- Abonelikte çağrı başına gerçek ek ücret0; API eşdeğeri simülasyon ayrı tutulur. Eksik simülasyon fiyatı işi durdurmaz; abonelik kota/erişilebilirlik sınırları uygulanır. Desteklenmeyen auth türü çalışıyormuş gibi ilan edilmez.
- **Onay:** ilgili işlem/kaynak/scope için yetkili insan kendi talebini kurumda da onaylayabilir; yetkisi yoksa yetkili kişinin kararı beklenir. Kurulum türü tek başına ikinci kişi zorunluluğu yaratmaz. Dogfooding'de tek admin Alperen; kimliği ürün koduna hardcode edilmez. Kurumun açık görev ayrılığı politikası ayrıca uygulanabilir.
- **İlk worker izin modu (owner 2026-09-21, güncel):** izole coding worker native unattended/full-access çalışır, kendi dosya/shell/test araçlarını kullanır; işlem başına insan onayı beklemez. Mod sürümlü profil verisidir. İlk kapsam workspace değişikliği/test/kanıt ve kontrollü teslimdir; host tam erişimi, Docker socket ve production/ERP yetkisi değildir. İptal/kurtarma, kaynak sınırları, provider auth ve sandbox sınırı korunur. Native loglar her etkiyi denetleme kanıtı sayılmaz. Genel tool/approval entegrasyonu dogfood sonrası kanıtla ele alınır; Go yönü adapter/protokol sınırından ölçülerek değerlendirilir.
- **Süre dolması:** request expired kapanır ve izin vermez; Task açık yenilemeye kadar beklemede korunur. Yeni istek güncel policy/eylemle oluşturulur; otomatik bildirim/yeniden-istek döngüsü yok. Çalışan veya etkisi belirsiz worker yalnız status değişikliğiyle kapasiteden düşürülemez.
- Fable devri yalnız owner açıkça “devret” dediğinde başlar. İş ve kanıt yürütücüden bağımsızdır; inceleme kanalı Opus↔Astra (owner 2026-09-23), uzun goal kapalı.

### Güncel öncelik — owner 2026-09-22

Enterprise yönetim/kimlik/fleet yüzeyleri acil değildir; erken developer dogfood önkoşulu yapılmaz.
Kimlik/scope/policy, audit ve kurtarılabilirlik güvenceleri her dilimde korunur. Local LLM/terminal hattı
2026-09-23'ten beri Opus'tadır (owner 2026-09-24/25 terminal yönü; Cursor worktree'leri yalnız referans).

### Legacy → Next fiziksel envanter — owner 2026-09-21

Legacy'de var, Next'te fiziksel olarak olmayan katmanlar ve owner kararı. Kaynak: salt-okunur envanter (Fable, 2026-09-21); komut düzeyi sayım dış çalışma alanındaki özellik haritasındadır.

| Legacy öğe | Next durumu | Karar | İş alanı |
|---|---|---|---|
| `docs/` (271 dosya: en/tr parite, 52 ADR, governance, design, operations) | Yok; README/ARCHITECTURE/PLAN/CHANGELOG + 12 core-memory (10 kanun + north star + indeks; 2026-09-23 birleştirmesi 9 dosyaya indirdi, sonra kanun eklendi) | Next'te `docs/` açılır; ADR'ler taşınır ama her biri Next kararlarına göre yeniden değerlendirilir, otomatik geçerli sayılmaz. Ürün belgeleri kopyalanmaz, Next sözleşmelerinden yazılır; komut/config referansları registry'den üretilir. | SURFACES / INSTALLATION |
| `.deck` secrets dosyası (ADR-014, env'i ezer) | Dosya tabanlı depo var (SECRET-K1, onuncu parti): `SecretStore` portu, varsayılan env arka ucu + yalnız kurulum düzeyinde açıkça seçilen `core.secret-store.file@1` (`<global kök>/secrets.json`, sahibine özel; `adapters/core/secret-store/internal/file.ts`), `secret set|delete` (protokol v18); secret referansı çağrı anında çözülür, approval MAC için özel yerel keyring var; OS keyring arka ucu (K2), genel provider vault/OAuth yaşam döngüsü yok | Düz metin dosya taşınmaz. Yetenek taşınır: dosya tabanlı secret provider adapter'ı (0600, açık config, referansla çözüm). Legacy içerik hiçbir belgeye kopyalanmaz. | SECURITY |
| 8 ayrı SQLite (identity, models, autonomous, provider-observations, invocations, acceptance-reconciliation, memory, execution-lock) | Transactional ledger v46 (v39 company kayıt defteri, v40 operasyon onayı, v41 audit, v42 benimseme doğrulaması B06-2b, v43 model kataloğu WORKER-CURRENCY-1, v44 havuz bekletmesi K5, v45 Run park/zaman aşımı A1/A3, v46 karar intent/makbuzu AOF-DECISION-PORT — 27. parti adayında; `sqlite-ledger/internal/schema.ts` `CURRENT_LEDGER_VERSION`); Run/Attempt, invocation, approval ve delivery kayıtları bağlı | Yerel principal/session mevcut; uzak kimlik, Mission, kapsamlı provider gözlemi ve memory authority açık. Hepsi ledger sözleşmesi arkasına; Enterprise DB isteği PostgreSQL adapter satırıyla aynı yol. | STORE + ilgili alan |
| `.brain/memory.db` + ERRORS*.md | Taslak | Ham kopya yok; MEMORY iş satırı (ana iş alanları) üzerinden projeksiyonla göç. Owner 2026-10-01 (D7 A, Jev 32945bab): dış MEMORY-AUTHORITY/RETRIEVAL kartları yalnız tarihsel girdidir ("verbatim import" kısmı sonraki owner kararıyla geçersiz); değişmezleri (revizyon, provenance, sessiz silme yok) iş takvime girince yeniden okunur. | LEARNING / CONTRACT |
| `.dashboard`, `design/`, `.deckent/agents`, `skills/`, `plugins/`, connector'lar | Yok | Kabuk ve ajan katmanı; onay (approvals) önce, otonom/sohbet/ajan sonra. | SURFACES / SECURITY |
| `.deckent/agents` 25 ajan, `skills/` 35, `plugins/` 3; `stats/catalog-stats.json` (kullanım/başarı oranı) | Yok; katalog modülü yok | Owner 2026-09-21: ajan/skill kataloğu proje `.deckent/` altında yaşamaz; sürümlü katalog + ledger'da evrim kaydı (kullanım, başarı, başarısızlık, emeklilik). Legacy `withdrawn` tombstone ve 0,85 eşikli otomatik promotion alınmaz; promotion bağımsız eval + geri dönüşle. | LEARNING / CONTRACT |
| RoutingEngineV3 (ADR-G-006; eliminate→verify→anti-temp→rank→decision, journal + decision story; 31 dosya) | Yok | Owner 2026-09-21: Next'te benzer deterministik routing katmanı kurulur. Legacy'de 470 outcome kaydı ve kullanım istatistiği var ama kontrollü değerlendirme yok; Next'te routing kararı ledger'a yazılır, held-out eval ve karşılaştırma ölçümü olmadan "başarılı" sayılmaz. | LEARNING / EXECUTION |
| `cost-config.json` (litellm→openrouter→bundled, 24 saat cache; sprint/günlük/aylık USD tavanı, uyarı eşikleri) + `limits` (`claude -p /usage` düz metin ayrıştırma, oturum/hafta yüzdesi, warn 70/block 90) | OpenRouter tarifesi çağrı anında canlı çekilir, kalıcı tablo yok; Anthropic Messages yayımlanmış fiyatları adaptör verisi (`provider-anthropic-messages/internal/pricing.json`, 2026-09-28; operatör profilin `tariff`'ine kopyalar); OpenAI-chat `operator-static` sıfır tarifesi; bütçe = scope+budgetId+tek tavan; abonelik penceresi sorgusu yok | Owner 2026-09-21: iki ayrı sözleşme. **`cost_limits`**: API'de yakılan para, USD, zaman pencereli tavan + uyarı eşikleri, ledger'da sürümlü tarife tablosu günde bir batch işle OpenRouter'dan yenilenir, quote yalnız tablodan okur (sıcak yolda ağ yok). **`usage_limits`**: abonelik penceresi (5 saat/haftalık, kalan yüzde), tüm bağlı sağlayıcılardan tipli sorgu, yanıt bilinmiyorsa "bilinmiyor" verdict'i; legacy düz metin CLI ayrıştırması sözleşme sayılmaz. `provider_limits` kaldırıldı (src'de 0 atıf); yerini `provider_invocation_profiles` + `provider_spending` + `provider_spend_audit` aldı. | PROVIDERS / STORE |
| `.deckent/approvals` 348 kayıt: 40 request + 40 decision + 12 timeout + 254 tombstone; `aprp` (broker-native, tenant/scope/riskTier/policy digest/replay), `native-permission` (live-session authorization, MAC imzalı), aprcdb/trg/ntf | Task admission için scoped kalıcı MAC broker, request/decision/receipt/outbox, expiry/açık renewal ve `allow / deny / require-approval` bağlı. CLI/SDK aynı approval application’ı kullanır; karar canlı Linux session ister; MCP yalnız gözlem/renew sunar, karar aracı yoktur (owner 2026-10-02) | APPROVAL kartı/amendment kalanları: bildirim tüketicisi, ayrı revocation API, geniş risk/kanal ve native-tool callback kapsamı. Bekleyen onay kapasite seçimi öncesi dışlanır; task policy kuralı ek kısıttır, yürütme izninin yerine geçmez. Legacy şema kanıt: tek durable broker, tenant+scope, risk tier, süre dolumu, karar imzası, tombstone. Kayıt verisi taşınmaz. | SECURITY / CONTRACT |
| Autonomous + Mission (`orchestra/autonomous` 49 dosya/12.505 satır, CLI 2.362 satır; mission store: missions/work_items/dependency graph/readiness + claim fence; backlog.json + reactive map; policy gate G2/G3; ADR-G-038) | Run/Task/Attempt + kalıcı DAG, açıkça kabul edilen run-progression turu, iptal/reconciliation döngüleri; Mission, backlog, scheduler'a ait periyodik rol yok | Owner 2026-09-22 (Jev 0c5c12d1 mission_over_run 0,97): APPROVAL ve POLICY-EFFECT-VERDICT sonrası Mission kabul edilen aggregate olur: Mission → Run → Task → Attempt (O4 zinciri o anda genişler). Hedef turu = kabul edilen progression turu, zorunlu maxRounds, (mission, tur, amaç) başına invocation checkpoint. Backlog/reactive = sürümlü mission kaynağı (tek seferlik/zamanlı/olay), sahibi sistem scheduler'ı. Policy gate = effect verdict + approval broker. Periyodik autonomous rolü DOGFOOD sonrası. Korunan kanıt: tek bağımlılık otoritesi, projeksiyon ≠ otorite, sınırlı reconciliation, claim fence, quiescent çıkış. Negatif vaka: yalnız sprint dalı, stub runTask, hold yetkisi. Legacy veri taşınmaz. | EXECUTION / CONTRACT |
| `do` doğal dil girişi (do.ts 408 satır; run-flow-contract + plan service 1.052 + planner 2.839 satır; scope/cost/prompt kapıları; `plan-nl` buna katlanmış) | Yalnız yapılandırılmış grafik: `run create --graph`; `do` için teklif, planner ve kapı yok (görev düzeyi `require-approval` Run rezervasyonunda var: `engine/core/approval/internal/admission.ts`) | Owner 2026-09-22 (Jev e3119aa2 proposal_chain_capability 0,97): `do` = kabul yeteneği: intent → makbuza bağlı sürümlü RunProposal (intent/config/planner çıktısı/grafik digest'leri) → task-graph sözleşmesine deterministik derleme → engine'de saf kapılar (topoloji, gerçek workspace ağacına karşı scope, maliyet quote'u, effect verdict) → COMMAND-ENVELOPE ile Run → verdict require-approval ise approval broker. Planner `capabilities`, kapılar/otorite `engine`, teklif ledger tablosu. Korunan: makbuza bağlı plan digest'i, aşamalı parse hatası, spawn öncesi saf kapı, "--yes rızadır kapı değil". Atılan: planner boyutu, çift otorite şeması, önizleme dalı, prompt-gate gürültüsü. Planlama çağrıları `provider_spending` bütçesine dahil. Sıra: COMMAND-ENVELOPE + POLICY-EFFECT-VERDICT sonrası, MISSION-ROUND ile paralel, TUI öncesi. | EXECUTION / CONTRACT |
| `process` yüzeyi (orchestra/process-runtime 340 + controller + CLI 192: sıralı adım, ilk hatada kısa devre, erp.read otomatik / erp.write park; dış bekleme ve telafi yok) | Genel operasyon yolu var: config `operations.catalog` + registry modülleri (`id@version`, etki sınıfı, onay, telafi; `adapters/core/contract/internal/operations.ts`), C11 etki-settlement portu, C12 operasyon onayı, Core `http-conditional` adapter'ı; `deckent operation execute\|compensate\|inspect` ve MCP `execute_operation`/`compensate_operation`/`inspect_operation`. ERP connector'ı, ERP projeksiyonundan üretilen katalog, `business-operation` görev türü, çok adımlı süreç/Mission şablonu ve dış bekleme yok | Owner 2026-09-22 (Jev 0d22b6cb operation_catalog_under_mission 0,98): üçüncü motor yok. Process = (1) sürümlü **iş operasyonu kataloğu**: connector adapter'ı ERP projection/OpenAPI'lerini oku/analiz/belgele/oluştur/güncelle/sil operasyonlarına çevirir; her biri etki sınıfı, scope/alan erişimi, idempotency anahtarı, telafi var/yok, maliyet/satır/süre limiti taşır; katalogda olmayan operasyon yoktur. (2) `business-operation` görev türü aynı Run/Task/Attempt + tool-invocation claim/settle/unknown + effect recovery yolundan geçer. (3) Mission şablonları katı sıra, dış bekleme (olay/callback/poll) ve toplu sonucu verir. (4) `do`/sohbet teklifi katalog üzerinden; okuma sınıfı policy izniyle otomatik, oluştur/sil approval broker'a. Etki sınıfı = uygulanan sınır: operasyon başına boundary-truth testi, ERP yetki grant'ının Deckent scope'una açık eşlenmesi, telafisiz yazma "geri alınamaz" etiketli ve onay zorunlu. **Her ERP kendi tasarımıyla ilerler** (IFS ve SAP farklı yüzey/süreç getirebilir); ortak olan operasyon portu ve yönetişim sözleşmesidir. Şu an yalnız IFS: Cloud MCP ve Applications 10 native aynı portu uygular; resmi IFS MCP server yok, erişim/senaryo doğrulanmadan dış etki yok. Katalog/port işi Dalga 1 ile paralel başlayabilir; ilk gerçek ERP etkisi approval + effect verdict + tool-truth arkasında. ARCHITECTURE bu kararla eşlendi; operasyon kataloğu ve yürütme uygulaması henüz açık. Düzeltme 2026-10-01: genel katalog ve yürütme C11/C12 ile kodda (Next durumu sütunu); ERP connector kataloğu ve `business-operation` görev türü açık. | IFS-E2E / CONTRACT / SECURITY |
| Yönetişim: tenant/RBAC/audit/retention (ADR-G-031 enterprise foundation: opt-in default-off; RBAC iki koşullu, rol isteğe bağlı çağrılar atlar; audit HMAC anahtarı kaynak sabiti; rate kuralları bağlı değil; 8 retention modülü; izin etiketi 10 capability'de 1) | VerifiedPrincipal (issuer/subject/assurance/scopeIds, istemci iddiası değil), scope üyeliği + policy, yerel OS oturumu, require-approval verdict'i, provider spend audit'i ve approval MAC bütünlüğü var; genel Core audit portu var (ledger v41 `audit_events`: kayıt başına HMAC mühür + scope sıra sürekliliği + append-only tetikleyiciler; `engine/core/audit`), önceki kaydın özetine bağlanan HMAC zinciri yok; 46 audit + 10 rbac + 10 tenant + 5 retention yetim i18n anahtarı | Owner 2026-09-22 (Jev 11a42b7a scoped_decision_everywhere 0,98; Jev 212a97d2 installation_boundary_company_scope 0,97): **Deckent müşteri-kurulumlu on-prem üründür, SaaS değildir; kurulum güven ve barındırma sınırıdır, biz hiçbir kurulumu işletmeyiz.** `tenant` sözcüğü kalkar, yerine **company**: scope zinciri installation > company > (site/birim) > project > session; ayrım veri düzeyinde (her scope'lu kararda fail-closed company üyeliği, RLS tarzı filtre, company başına policy/retention/legal hold/rate limiti), dosya sistemi izolasyon kökü yok; ERP company/site yetkileri Deckent company scope'una eşlenir; varsayılan tek company. (1) Tek scope'lu yetki kararı (principal + scope + operasyon + etki sınıfı) her port'ta fail-closed, rol isteğe bağlı çağrı yeri yok. (2) RBAC = sürümlü policy verisi: rol→izin matrisi ve ajan/skill izin profilleri (solo/team/enterprise); "kapalı" = solo profili, bypass değil. (3) Audit = ledger'da append-only olay tablosu, INTEGRITY-PRIMITIVES HMAC zinciri, anahtar custody'den, yazarken redaction, nedensel bağ (commandId/runId/approvalId), scope filtreli sorgu; onay kararı, policy verdict'i ve etki settlement'ı audit olayıdır. **Düzeltme 2026-10-01 (owner D4 A, Jev ae7a999e):** kayıt başına HMAC mühür + scope içi sıra sürekliliği + append-only tetikleyiciler (3)'teki "HMAC zinciri"ni karşılar; önceki kayda bağlanan zincir eklenmez; kuyruk kesilmesi ve dış doğrulama AUDIT-CHECKPOINT kartıyla kapanır. (4) Retention = tek company-aware planlayıcı (yaş/sayı/boyut, arşiv/prune, legal hold) policy verisi, tek iş uygular. (5) IdP (Entra/OIDC/SCIM), SIEM ve lisans müşteri tarafında çalışır; enterprise katmanı adapter'ı aynı principal/audit port'una kayıt; air-gapped için çevrimdışı entitlement. Sıra: INTEGRITY → audit ledger APPROVAL/C dilimiyle; RBAC verisi + company zinciri ayrı küçük dilim, M2 öncesi; IdP/SIEM M4. Tenant→company yeniden adlandırma tek yazarlı küçük dilim (platform identity birimi, CLI, config `company_id`/`strict_company_isolation`, i18n, 4 test; arch.json yasaklı sözlüğe `tenant`; ARCHITECTURE satır 54 ve bu belgedeki tenant geçişleri). Negatif vaka: rol-isteğe-bağlı bypass, opt-in default-off, açık HMAC anahtarı, capability başına izin etiketi, bağlanmamış rate kuralı, arşivsiz prune. Korunan: hiyerarşik matris, saf retention planlayıcı, redaction, HMAC zinciri, SIEM dışa aktarım. Superseded in part by [275](#owner-kararlari-2026-12-11-katmanlama) (2026-12-11): (2), (4) and rate limits. | SECURITY / STORE / CONTRACT |
| Sohbet ve dış kanal (`src/connectors` 63 dosya/10.216 satır: Telegram/Discord/WhatsApp adapter'ları, Slack/Teams/Telegram onay kanalları, bot daemon, chat bridge, proje pairing gateway'i, identity SCIM/OIDC/local, voice, capabilities; ADR-G-007) | Approval store + engine approval modülü, runtime service daemon, sınırlı MCP transport; gateway, kanal teslim outbox tüketicisi, kanal kimliği ve sohbet yüzeyi yok; approval outbox kaydı mevcut | Owner 2026-09-22 (Jev e0d176cf governed_gateway_port 1,00): tek yönetilen kanal gateway'i. (1) Engine'de gateway portu: sürümlü inbound mesaj zarfı + dayanıklı outbox (hedef başına zaman aşımı/izolasyon, teslim makbuzu, retry policy verisi). (2) Platform adapter'ları `base` katmanında manifestle kayıtlı; platform eklemek = bir birim, core'a dokunmadan; gizli bilgi secret provider referansıyla. (3) Kanal kimliği: pairing sohbeti installation/company/project'e bağlar, gönderen VerifiedPrincipal'a çözülür (yerel pairing; enterprise'da müşteri IdP/SCIM). (4) Sohbet üzerinden onay aynı broker'ın karar yüzeyidir; aynı tazelik/assurance, kanal policy'yi aşamaz; MCP ajanın kendini onaylamasına izin vermez. (5) Sohbet başı = `do` teklif girişi; tool kullanımı tool-invocation + effect verdict'ten geçer, doğrudan dispatch boğazı yok. (6) Bot daemon = runtime service rolü, ayrı PID otoritesi değil. (7) Ses/medya/mail sonra, etki sınıflı capability. Sıra: APPROVAL, `do`, TOOL-INVOCATION sonrası; outbox sözleşmesi APPROVAL/C bildirim tüketicisiyle birlikte rezerve edilir; önce Telegram, sonra Teams/Slack, WhatsApp yalnız desteklenen API ile. Korunan: config kapılı gizli referans, isteğe bağlı bağımlılık atlama, izole zaman aşımlı gönderim, pairing gateway'i, PID+start-token sahiplik fikri, approve/reject grameri. Negatif vaka: broker dışı doğrudan onay çözümü, kapısız model tool_use, REPL/bot ikinci otoritesi, SUPPORTED listesi düzenlemesi, throw eden WhatsApp iskeleti, kırık Desktop onay yolu. | SURFACES / SECURITY |
| Gözlem ve servis yüzeyleri: REPL/TUI 71 dosya/24.417 satır (48 slash komutu, ADR-G-034 çıplak komut = native ajan terminali), HTTP API 45 dosya/11.727 satır (103 handler, SSOT yok; bearer + OIDC step-up + idempotency), MCP server 54 tool (sayım düzeltmesi 2026-10-01: `src/mcp/tools` 46 modülde 51 `registerTool`) (ADR-G-011 CLI ≡ MCP), MCP client 412 (audit kancalı), Desktop ~10.110 (Electron, daemon adopt/spawn), Dashboard ~16.922 (React/Vite gözlem SPA'sı, ADR-G-033), SDK 363, VS Code 592, gömülü web terminali (ADR-G-029) | CLI + MCP stdio (37 araç tanımı: `surfaces/core/mcp/internal/server.ts` 34 + `operation-tools.ts` 3, handler bağlıysa) ve MCP client (stdio, yedinci parti); runtime service protokolü v18 yerel soket (v17 yalnız describe/shutdown), sınırlı teslim; SDK kısmi; TUI kısmi (TTY'de argümansız `deckent` native terminali açar, `src/surfaces/core/cli/internal/entry.ts`; ayrıntı ve kabul sınırları Terminal satırında); HTTP/Desktop/Dashboard yok | Owner 2026-09-22 (Jev 885732a7 thin_clients_one_protocol 0,97): tüm yüzeyler tek sürümlü runtime protokolünün ince istemcisi. (1) HTTP API = aynı işlem kümesi sürümlü transport üzerinde; VerifiedPrincipal doğrulayıcıdan (ham header yok), her mutasyonda COMMAND-ENVELOPE idempotency, ledger'dan olay akışı, bildirim outbox'ı; ilk iş transport-bağımsız sözleşme (v10 yerel soket protokolünün üstüne). (2) TUI = `do`/sohbet girişi üstünde native ajan terminali, doğrudan runtime client, kendi broker/bellek/dispatcher'ı yok, S-STREAM ile akış. (3) Desktop = runtime'ı adopt eden/başlatan kabuk, yalnız API konuşur, ayrı durum yok; onay aynı broker + zarf + oturum assurance. (4) Dashboard yalnız read-model (ledger projeksiyonları). (5) SDK = yayımlanan runtime client + configured application'lar. (6) MCP client = audit kancalı bağlantı adapter'ı, tool'lar tool-invocation'dan. (7) Parite kapısı: her işlem CLI/MCP/API/TUI/Desktop'ta aynı kimlik, hata ve onay anlamı; 349 yetim `tui.*` anahtarı silinir ya da sahiplenilir. Sıra: S-STREAM → TUI (yerel protokol, HTTP öncesi, dogfood için) → S-API → Desktop/Dashboard M3 → VS Code sonra. Korunan: CLI ≡ MCP kanunu, çıplak komut terminali, daemon adopt/spawn fikri, localhost bootstrap token, freeze-free read-model, MCP client audit kancası. Negatif vaka: REPL'in kendi otoriteleri, üç ayrı yürütme başlatma yolu, kırık Desktop onayı, SSOT'suz handler'lar, rastgele API token'ın otorite sayılması, yetim tui anahtarları. | SURFACES / CONTRACT |
| Nervous (ADR-G-022): Observer (event bus + fs-watch + 15 sn cron) → 12 detector → DecisionEngine (authority matrix, strict/balanced/autopilot/full-auto) → Proposer → Dispatcher → Executor; 43 dosya, 11.279 satır; safety floor kilitli aksiyonlar | Yok | Owner 2026-09-21: Next'e alınır, ama doğru aşamada: APPROVAL broker ve ledger olay sözleşmesinden sonra. Legacy'de yalnız WORKER_RESPAWN gerçek etki, gerisi öneri/log (düzeltme 2026-10-01: legacy'de 8 bakım eylemi de doğrudan dosya etkisi üretir — arşiv rename, kilit bırakma, IPC/olay akışı temizliği, rapor/metrik yazımı; WORKER_RESPAWN yalnız enjekte koordinatörle gerçek, yoksa öneridir; `deckent-dev/src/nervous/action-handlers.ts:6-24`, `maintenance-ops.ts`); dogfood'da dormant ve host süreciyle (sprint/autonomous) birlikte ölüyor. Next'te ana yürütmeden bağımsız, runtime service altında sürekli periyodik rol; dosya taraması değil ledger + observation adapter okur, öneriyi ledger'a yazar, etki yalnız approval broker üzerinden. Detector konfigürasyonu ve authority matrix mutable policy verisidir (registry, kullanıcı özelleştirir; özel detector sürümlü eklenti). Varsayılan Docker değil: host durumunu gözlemesi gerekir, socket/mount vermek sandbox sınırını bozar; konteyner tüm runtime service için dağıtım seçeneğidir. | EXECUTION / SECURITY |
| `.deckent/runtime` (jobs 592, sessions 56, scheduler-shadow 36, tool-inventory 125, prompt-authority, operator-dispositions), `recently-works` (run başına events.jsonl + metrics.jsonl + terminal receipt + mühürlü pre-archive tar/sha256, autonomous event/seq), `traces` (tam mesajlı chat jsonl, 0600), `stats`, `resource_monitor` | Ledger tabloları (runs/attempts/dispatches/receipts), worker-observation (.hb/.log/.result); genel run olay zaman çizelgesi/mühürlü arşiv, kaynak örnekleme ve içerik dışa aktarımı henüz bağlı değil | Owner 2026-09-21: hepsi Next'e ürün sınıfı olarak. Runtime semantiği korunur, dosya düzeni tablo + artifact kökü olur. recently-works = run başına append-only olay günlüğü + terminal receipt + mühürlü arşiv, Desktop/TUI zaman çizelgesi bunu okur. traces = `model_invocations` içerik/receipt ayrımı üzerinden scope'a bağlı saklama ve provenance'lı eğitim veri dışa aktarımı; gevşek dosya değil, scope'lar arası sessiz eğitim yok. Kaynak (CPU/RAM/süre) örneklemesi attempt observation'a bağlanır. Legacy veri taşınmaz; `approvals/` şeması APPROVAL kartına kanıt. | SURFACES / STORE / LEARNING |

## Modül yapısı kararı ve bitiş tahmini — owner 2026-09-22

**Konum (owner 2026-09-22, Jev baa7062f governed_execution_layer 0,99):** Deckent kod yazan ürün değil, müşteri-kurulumlu enterprise-grade modüler agent OS / AI yürütme katmanıdır. Rakip sınıfları: açık agent OS'ler (OpenClaw, Hermes: onay/RBAC/tenant/audit yok, skill supply-chain ihlali), hyperscaler control plane'leri (AgentCore, Agent365, Vertex, Frontier: kurulamaz), framework'ler (LangGraph/CrewAI: yönetişim katmanı değil), BPM/agentic orkestrasyon (Camunda/UiPath/ServiceNow: süreç-öncelikli). Boşluk: deterministik yetki + izole yürütme + ERP-native operasyon + açık ekosistem uyumu (MCP, A2A, attested skill kataloğu). Dalga sırası doğrulandı (0,92): onay/policy/tool-truth/bellek/mission önce; gateway/connector ve öğrenen skill sonra. Ayrıntı: dış çalışma alanı `MODULARITY-BENCHMARK-2026-09-22.md` §0.

**Modül yapısı (Jev 14f48c3e tiered_units_registry 0,99):** Backstage/Grafana/Keycloak/Temporal yalnız yapı örneğidir, rakip değildir; kıyas ARCH-TIERS kartını doğruluyor: `core` = sözleşme + registry + mekanizma; `base` = ürünle gelen adapter/policy birimleri manifest ile kayıtlı; `enterprise/custom/user` edition/policy ile lazily; registry'de olmayan adapter yoktur; lint `core` altında lehçe/sağlayıcıya özel birim yasaklar (FOUNDATION'da kod ile). GitLab tarzı overlay reddedildi; npm paket bölünmesi yayın sınırı kararı, dogfood öncesi değil. Kıyas belgesi: dış çalışma alanı `MODULARITY-BENCHMARK-2026-09-22.md`.

**Bitiş tahmini — yeniden yayım 2026-09-26 (Jev a2b5646b republish_wide_band 0,83; tahmindir, söz değil).** Effort günlüğü tahmin girdisi olarak kullanılamıyor (dörtlü sayım, açık uçlu dilimler; durum raporu §3); M1–M2 temel tarihleri kaldırıldı, aralıklar ölçüme dayanmayan geniş banttır. 10-31, Hat B (C12 genel, A04, H34, IFS tasarımı) için ulaşılamaz görünüyor (Jev 0,87).

| Kilometre taşı | İçerik | Temel tarih | Aralık |
|---|---|---|---|
| M1 Kabuk | Dalga 0–1 + FOUNDATION registry + Hat B sözleşmeleri (etki portu ✓, operasyon onayı — asgari ✓ genel açık, registry/Enterprise overlay kanıtı, company scope) | — (geniş bant) | 11-15 … 2027-01-31 |
| M2 Dogfood | kurtarılabilir runtime, DOGFOOD açık (Hat A denemesi 2026-09-23'ten itibaren), IFS senaryo tasarımı + sandbox kanıtı (erişime bağlı) | — (geniş bant) | 12-15 … 2027-02-28 |
| M3 Yüzeyler | API, TUI, streaming, Desktop, Dashboard okuma, SDK; terminal T-L4 dilim 3 (Opus, yerelde) ve dilim 4 + T-L5 kalanı (Cursor devri) | 2027-01-31 | 12-15 … 03-31 |
| M4 Enterprise kapısı | company scope/SSO/RBAC, secret, audit, backup, upgrade, supply chain, yük/arıza, SLO + ERP adapter ailesinin ilk müşteri senaryosu | 2027-03-15 | 01-31 … 05-31 |
| M5 Zekâ katmanı | Brain/Auditor/Nervous/learning/connector/catalog | 2027-05-15 | 03-15 … 08-31 |

Ölçüm tabanı 6 gün/211 commit; proof tekrarı %30, düzeltici commit %19,6, kart süresi 2026-09-22'ye kadar ölçülmemiş. A02/W0-3 süre enstrümanı 2026-09-22'de kuruldu (`node .agents/refactor/effort.mjs report --format table`); tanım: her dilim M1–M5 milestone kimliği, startedAt/endedAt, aktif çalışma, BLOCKED/bekleme, doğrulama ve rework süresiyle kaydedilir. Bu ölçümler yukarıdaki temel tarih/aralıkların yeniden hesabına girdidir; commit sayısı efor yerine geçmez, gözlenmeyen süre tahminle doldurulmaz. Tarih/aralıklar iki haftada bir ve her milestone kabulünde ölçüm kaynağıyla yeniden yayımlanır; mevcut tarihler söz değil tahmindir.

## Claude/Anthropic sağlayıcı ve host araç bulguları — 2026-09-22

Kaynak: repo envanteri + resmi Claude Code/Platform dokümanı (headless, permission-modes, hooks-guide) + Jev 2be86b6c
(local_only_guardrails 0,73). Bunlar bulgudur; her satır kendi kartı ve owner kabulüyle işe dönüşür.

| Aciliyet | Bulgu | Kanıt | Karar adayı | İş alanı |
|---|---|---|---|---|
| Yüksek | Native Anthropic Messages adapter'ı yok; OpenAI-chat/OpenRouter `stream:false`, tool çağrısı reddediliyor. Durum 2026-10-01: Anthropic Messages adapter'ı var ve bağlı (G8, yedinci parti; `adapters/core/provider-anthropic-messages`, `composition/core/model-invocation/internal/native.ts`; ücretli kullanım checkpoint A'ya kadar `held`); OpenAI-chat akış (`stream: true` + `include_usage`) ve binding `tool-calls` beyan ederse araç çağrısı destekler (`provider-openai-chat/internal/contract.ts`, `stream.ts`, `tool-calls.ts`); OpenRouter hâlâ `stream: false` ve araç çağrısını reddeder (`provider-openrouter-chat/internal/native.ts`, `response.ts`). | `provider-openai-chat/internal/transport.ts`, PLAN "Model çağrısı" satırı | Tek adapter ile: prompt caching (ölçüm `cache_read_input_tokens`), structured output/`strict`, adaptive thinking + effort sürümlü profil verisi olarak, task budget, `count_tokens` ile rezervasyon, `stop_reason: refusal`, fallback yalnız policy'de bildirilmişse (sessiz ikame yasağı). | PROVIDERS |
| Yüksek | Abonelik credential'ı `.credentials.json` projeksiyonuyla taşınıyor; refresh/hesap yaşam döngüsü açık. `claude setup-token` uzun ömürlü OAuth token üretir. | `native-connection/internal/{credential,worker}.ts`, authentication.md | Refresh-token aktarımını kaldıran token yolu; süre/iptal Deckent policy'sine bağlı; uzun ömür riski ölçülür, yalnız bir credential kaynağı olarak kabul edilir. | SECURITY / PROVIDERS |
| Orta | Katalog kaydı native çağrı desteği kanıtı değil. Models API `max_input_tokens`/`capabilities` alanları canlı verir. | PLAN "Provider katalog" satırı, Models API | provider-catalog'a capability discovery kanıtı; katalog metadata ile canlı yetenek ayrı tutulur. | PROVIDERS |
| Orta | `usage_limits`/`cost_limits` için tipli kaynak: API hesaplarında Admin/usage-cost API; abonelik penceresi için tipli uç doğrulanmadı ("bilinmiyor" verdict'i kalır). Enterprise'da WIF statik API anahtarını kaldırır. | PLAN cost/usage satırı, Admin API, WIF | API tarafı tipli sorgu adapter'ı; abonelik tarafı düz metin ayrıştırılmaz; WIF kurumsal kurulum seçeneği. | PROVIDERS / SECURITY |
| Orta | `claude --print` akışı tipli izin kanalı vermez; Agent SDK `canUseTool`/hook'ları verir, ancak ayrı paket ve harness bağımlılığıdır. | agent-sdk docs, PLAN worker izin modu | Dogfood gözleminden sonra ölçümle değerlendirilir; tool/approval köprüsü kararıyla birlikte. | EXECUTION / ISOLATION |
| Düşük | Managed Agents (beta; customer-installed ilkesiyle çelişir), API tarafı MCP connector (policy Deckent'te kalmalı), Skills/Files API (katalog provider-nötr). | platform docs | Opsiyonel cloud executor/ileri aşama; şimdi iş açılmaz. | PROVIDERS |
| Host | Geliştirici guardrail'leri yerel: `.claude/settings.local.json` (gitignored) hook/izin kuralları; mantık `.agents/refactor/host-guard.mjs` (izli, `test:host`). Repoya hook konmadı; Codex/Cursor bağlanması ve etkin 20 skill için plugin eval açık. | Jev 2be86b6c karar kaydı; canlı red kanıtı | Worker'a etki yok; yanlış engelleme test kapsamında; ürün yetkisi taşımaz. | ASSURANCE |

Uygulanan Acil satırı (ambient keşif kapalı, sürümlü profil istisnası) ve ölçülen uyumluluk/prompt kompozisyonu kayıtları [COMPLETED-PLAN](../../../COMPLETED-PLAN.md)'dedir.

- **Bağımlılık ve platform — owner kararları 2026-09-29 (denetim `proof/DEPENDENCY-AUDIT-2026-09-29/`, karar listesi SUMMARY.md).** MCP-VALIDATOR (yedinci partide, `f6bd9d3`; açık: gömülü kopya SDK yeniden derlenene kadar diskte/bellekte — upstream bildirimi owner kararı; -32020 yeniden gönderimi + yapılandırılmış sonuç checkpoint'i (A/B) **MCP-PIN-DEF ile kapandı, sekizinci partide (integrate/2026-09-29-i)**, şerit `c30a651`, Jev 12e80d38: her `tools/call` pinlenmiş tanımı `toolDefinition` olarak taşır, -32020 tipli hata olarak modele gider ve yeniden gönderilmez — spec 2026-07-28'in "SHOULD re-list and retry" önerisinden bilinçli sapma (C11; yeniden deneme yeni çağrı/yeni karar), structuredContent pinlenmiş outputSchema'ya karşı doğrulanır (-32602, cevaplanmış sayılır, yeniden denenmez), derlenemeyen şema gönderimden önce reddedilir; açık sınırlar: derlenemeyen şemalı araç yine de sunuluyor (çağrıda reddediliyor), stdio'da `x-mcp-header` taraması test edilmemiş yol, çağrı sonrası sınıflama SDK 2.2.0 mesaj metnine bağlı (tetik: `mcp-client.test.ts` -32602 vakaları); gömülü paket denetimi DEPS-GOV lint-arch `embedded[]` eşliğine bağlandı): MCP SDK 2.2.0 dist'ine gömülü ajv + `fast-uri@3.1.0` (OSV HIGH, düzeltme 3.1.7; `npm audit`/SBOM görmez) — uzak şemalar SDK'nın cf-worker doğrulayıcısına. **DEPS-P0 — on ikinci partide (integrate/2026-09-29-m), şerit `lane/deps-p0` `8636147a`, kanıt `proof/DEPS-P0-2026-09-29/`:** LICENSE Apache-2.0 (Core; Enterprise ayrı/özel; apache.org tam metni) + package.json; `@types/node` 24.19.0; engines `>=24.15.0` + her `node:sqlite` açılışında (10 yer) SQLite ≥ 3.51.3 denetimi (`ATTEMPT_STORE_SQLITE_UNSUPPORTED`); CI matrisi Node 24 + 26 (zorunlu kapı ubuntu + 24; 26 LTS 2026-10-28'de ana sürüm; 24 EOL 2028-04-30, 26 EOL 2029-04-30); react 19.2.8 + `@types/react` 19.2.18 sabit (ink reconciler 0.33); ARCHITECTURE "her ortam" iddiası → Linux + WSL2 bugün, sonra macOS, sonra native Windows. Açık: LICENSE'ın `[yyyy] [name of copyright owner]` eki ve NOTICE dosyası (owner), Node 26 ana sürüm geçişi (2026-10-28 sonrası `@types/node` 26.x). **DEPS-GOV — sekizinci partide (integrate/2026-09-29-i)** (şerit `lane/deps-gov` `1c76748` + `3680370` + `b5369fd`; şerit kararları lead tarafından kabul edildi): `dependencies.json` kayıt (schemaVersion 2) + lint-arch dış import kapısı + gömülü bileşen eşliği (çevrimdışı, verify'da; geçmiş inceleme tarihi yalnız uyarı) ve `scripts/deps-watch.mjs` (ağ; ilk rapor 2026-09-29: çıkış 1, 16 HIGH = `@modelcontextprotocol/client` ve `server` 2.2.0'a gömülü `fast-uri@3.1.0`'ın 8 GHSA'sı × 2; kurulu ağaçta 0; imza 0 geçersiz/0 eksik; provenance'sız 46 runtime paket). Kabul edilmiş riskler (`b5369fd`): fast-uri 3.1.0 girdisi (kanıt MCP-VALIDATOR + MCP-PIN-DEF, bitiş **2026-10-29**) ile ikinci rapor çıkış 0, 16 MITIGATED. **FASTURI-OUT (onuncu parti):** gönderilen pakette ajv/fast-uri yok (`lane/fasturi-out` `255ea7bd` + `178ab19d`; build-dist SDK varsayılan doğrulayıcısını stub'lar, geri gelirse build düşer; MCP server da cf-worker doğrulayıcısıyla açıkça kurulur); kabul edilmiş risk yalnız dev ağacına daraltıldı (`shipped: false`). Kalan: upstream #2036/#2042 düzeltmesi gelince risk ve stub kaldırılır. Açık: haftalık zamanlama bağlanmadı (lead; CI `schedule` ya da host cron, taslaklar `proof/DEPS-GOV-2026-09-29/docs-delta.md`; parti öncesi koşu şimdilik elle), kabul edilmiş riskin 2026-10-29'a kadar taze kanıtla yenilenmesi ya da SDK yeniden derlenince kaldırılması, zod sahipliğinin DEPS-SCHEMA/zod 4 sonrası daraltılması. **DEPS-DIST — dokuzuncu partide (integrate/2026-09-29-j), şerit `lane/deps-dist` (`ba420aa` + `5b58fa7`), kanıt `proof/DEPS-DIST-2026-09-29/`:** `npm run pack:dist` = esbuild 0.28.2 hibrit paket: Deckent'in tsc `dist` modülleri aynı düzende (her dosya ayrı, göreli/# importlar external), üçüncü taraf kodu `dist/vendor/` parçalarında; yayın `package.json`'ı bağımlılıksız; `sbom.cdx.json` (CycloneDX 1.6, metafile'dan gönderilen 54 paket + taşıyıcı dosyası gönderilen 13 gömülü bileşen) + `THIRD-PARTY-NOTICES.md`; `deps-watch --sbom`; `smoke:dist` (npm --offline boş önbellek; version/MCP/MCP istemci/runtime N-API/terminal/native/imports) Node 24.21 ve 26.10'da ✓; tarball tekrar üretilebilir. Ölçüm: hava boşluklu kurulum taban ENOTCACHED → ✓; soğuk açılış değişmedi (270 ms). **Yayın engelleri (açık, owner):** ~~(1) public d.ts zod/MCP tipleri~~ **DEPS-TYPES ile kapandı (onuncu parti)** (şerit `lane/deps-types` `c8f86a23`, kanıt `proof/DEPS-TYPES-2026-09-29/`): C2-b (6 canlı zod değeri SDK'dan çıktı, envanter testi `sdk-public-exports.json`) + d.ts vendoring (erişilebilir kapanış 577 d.ts + zod 3.25.76/zod 4.6.5/MCP server-client-core 2.2.0/eventsource 3.0.7 bildirimleri `dist/vendor/types`), families `MessageKey` JSON'suz; tüketici tip denetimi TS 5.9.3/6.0.3/7.0.2 × NodeNext/Bundler 0 hata (Node 24.21 + 26.10 smoke 15/15); ~~(2) LICENSE~~ **DEPS-P0 ile kapandı (on ikinci parti)**; ~~(3) yoga-layout ve MCP SDK'nın gömdüğü bileşenlerin lisans metni yok~~ **PACK-SMOKE ile kapandı (18. parti; `packaging/licenses/licenses.lock.json`, sha256 kilitli; FASTURI-OUT/MCP-SCHEMA-VALIDATOR sonrası gönderilen tek gömülü bileşen `content-type@1.0.5` + `yoga-layout@3.2.1`).** **Sonraki (ayrı kart) DEPS-DIST-B1:** paket kökü çözücü + giriş başına bundle — ölçülen −138 ms/CLI soğuk açılış (271→133 ms, düzenden bağımsız); npm kurulum 5,5→0,6 s ve `yarn deckent` 22→0,5 s yalnız d.ts'siz 51 dosyalık prototipte — 805 d.ts ile bu iki kazanç büyük ölçüde kaybolur, d.ts azaltımı (bundle) gerekir (DEPS-TYPES sonrası 577 d.ts + 119 vendored; tarball 1572 girdi). Ek bulgular (ayrı kart adayı): `families.d.ts` JSON importu attribute'suz yayımlanıyor (NodeNext tüketicide 10× TS1543); `measureInstalledPackage` `dependencyCoverage: 'excluded'` gömülü pakette yanıltıcı (installation evidence sözleşme sürümüyle düzeltilmeli); Yarn 4.18.1 `npmMinimalAgeGate` 1440 dk varsayılanı kurulum belgesine not. **DEPS-SCHEMA:** dış sözleşmeler (Enterprise/ERP kayıt `optionsSchema`, SDK tipleri, eklenti sınırı) `StandardSchemaV1` → ardından zod 4 geçişi (config eşdeğerlik testleri önce: `.default({})` → `.prefault`; zod-to-json-schema kalkar; açılış maliyeti ölçülür). Kayıt sınırı kısmı **sekizinci partide (integrate/2026-09-29-i)** (şerit `2947c81` + arch kenarı `59d9403`): `optionsSchema` Standard Schema v1 (spec 1.1.0 tipleri `platform/core/validate` altında vendored), tek doğrulama sahibi `AdapterRegistry.targetOptions`, asenkron doğrulama tipli ret; `CORE_API_VERSION` 1 kaldı (değişiklik genişletici, zod 3.25 şemaları zaten uyuyor — plandaki "sözleşme sürümü artar" gerekmedi). zod 4 geçiş planı yazıldı, uygulanmadı (`proof/DEPS-SCHEMA-2026-09-29/zod4-migration-plan.md`; ilk adım v3 goldens). **ZOD4-PREP — dokuzuncu partide (integrate/2026-09-29-j), şerit `lane/zod4-prep` (`a767f9e` … `ab3be14`), kanıt `proof/ZOD4-PREP-2026-09-29/`:** göç adımı 1 (zod 3 oracle'ları) yapıldı — config varsayılan golden'ı, config hata şekli, MCP tel şeması golden'ı (`tests/fixtures/mcp-wire/tool-input-schemas.json`), sınır davranışları; kalan: plan §1.4 domain parse golden'larının tamamı (yalnız kamu sınırı temsilcileri yapıldı). Göç adımı 4 (semantik inceleme) listesine eklenenler: nesne-değerli eksik literal varsayılanlar da `.prefault` adayı (`artifacts.default({ maxBytes: 16777216 })`, `ADOPTION_TARGET_SETTINGS.default({ targets: [] })`); `.readonly()` arkasındaki `.default(...)` v4'te donmamış değer döndürür (`storage.sqlite`, native-coding `discovery` → `.prefault`) — toplam gözden geçirilecek 24 yer (20 `.default({})` + 2 eksik literal + 2 readonly-default); `z.unknown()` anahtarları v4.4+ parse'ta zorunlu (33 anahtar / 21 dosya, her biri için `.optional()` kararı); v4 `.int()` + `.max()` bir değer için iki `too_big` üretir (config `issues` sayısı değişir), `Infinity` iki yerine bir issue; `z.uuid()` sıkılığı (process-runner `requestId`). MCP adım 5 notu: `exclusiveMinimum` farkı yok; gerçek farklar `$schema` URI, `nonnegative().safe()` için `minimum: -2^53+1 → 0` ve `z.unknown()` anahtarlarının `required`'a girmesi (`execute_operation`/`compensate_operation` `input`). **Açık owner kararı (zod 4 hata kodları):** kullanıcıya görünen config/doğrulama metni zod issue koduna bağlı (`config.valueInvalid` `{reason}`); v4 kodları değişiyor (enum/literal → `invalid_value`, `invalid_string` → `invalid_format`, `not_finite` kalktı) — eşleme tablosuyla v3 kodlarını koru mu, yeni kodları kabul et mi (plan §5); oracle testleri iki yolda da incelenmiş fark üretir. **Açık owner kararları** (`proof/DEPS-SCHEMA-2026-09-29/review.md` §3): **C1** `registerConfigSection` hâlâ yalnız sıkı zod nesnesi alıyor (SDK'dan dışa açık giriş sınırı; sıkılık zod iç yapısıyla denetleniyor) — C1-a zod'da kal, Core/birinci taraf sözleşmesi olarak belgele (Enterprise bölümleri zod ana sürümüne kilitlenir); C1-b `StandardSchemaV1 & StandardJSONSchemaV1`, sıkılık JSON Schema `additionalProperties: false`'tan kanıtlanır (zod ≥ 4.2 gerekir, zod 4 ile gelir); C1-c Standard Schema + kayıt edenin beyan ettiği `strict` bayrağı (güvenlik değişmezi zayıflar); ya da A04-3'e ertele — şerit önerisi (karar değil): zod 4 ile C1-b, o zamana kadar C1-a. **C2** uygulandı (C2-b, owner 2026-09-29; DEPS-TYPES, onuncu parti): 6 canlı zod şema değeri SDK girişinden çıktı, türetilmiş tipler kaldı, SDK girişi açık liste + envanter testi. **C1 kanıtı (DEPS-TYPES):** sıfır bağımlılıklı pakette tüketicinin kendi zod şeması hem tipte (TS2345, private `_cached`) hem çalışmada (`CONFIG_SECTION_INVALID`, bundled zod `instanceof`) reddediliyor — C1 çözülene kadar SDK'dan config bölümü kaydı fiilen yalnız Core içi. **DEPS-TS:** TS 6.0.3 + TS 7 alias gölge typecheck (bloklamaz, hız/fark ölçümü); typescript-eslint desteğiyle ana typecheck TS7. **P1:** ürünle sabit bwrap ≥0.13 (mimari başına, hash doğrulanan; sistem bwrap yalnız asgari sürüm üstündeyse), git `protocol.allow=never` (**sekizinci partide (integrate/2026-09-29-i)**, şerit `lane/git-net` `37be829` … `b838569`: `git-patch`'in tüm yerel çağrıları tek yapıdan `-c protocol.allow=never` + `GIT_ALLOW_PROTOCOL=''` + `GIT_NO_LAZY_FETCH=1` taşır; bulgu: kaynak deponun kendi `.git/config`'i `protocol.file.allow=always` ile `-c protocol.allow=never`'ı geçersiz kılabiliyordu — ortam değişkeni `GIT_ALLOW_PROTOCOL=''` bunu kapatıyor, mutasyonla doğrulandı; açık: `git-workspace` broker'ının klon öncesi `rev-parse` çağrıları yalnız `GIT_NO_LAZY_FETCH` taşır — orada `GIT_ALLOW_PROTOCOL=file` ayrı karar; çalışma anında asgari git sürümü (öneri 2.45) denetimi yok), worker imajı + CLI sürüm sabitleme, Anthropic profil thinking/effort (önce resmî belge; **ANTHROPIC-PROFILE sekizinci partide (integrate/2026-09-29-i)**, şerit `3be2c7a`, adapter `anthropic-messages-http` v2, kanıt `proof/ANTHROPIC-PROFILE-2026-09-29/`: model başına tarihli/kaynaklı yetenek kaydı, profil yüklemede denetlenir, `effort` → `output_config.effort`; açık: ilk faturalı duman çağrısı — Opus 5.5 `effort`, Sonnet 5.5 `between_tools` gövdeleri 200 mü (owner), legacy modeller için tarife satırı (owner/faturalama), nötr `reasoning: {mode, effort}` (P2), checkpoint A/B değişmedi; kayıt 30 günde bir ya da yeni model duyurusunda resmî sayfalardan yeniden okunur; denetim düzeltmesi B-platform §4.2: `2023-06-01` "tek sürüm" değil "güncel sürüm", güncel Sonnet `claude-sonnet-5-5` 2026-09-28), OS anahtar zinciri, OpenTelemetry adapter, uzak MCP + OAuth. **OS sırası:** Linux+WSL2 → macOS (Seatbelt + getpeereid) → native Windows. **P2:** Podman/rootless Docker, Node 26 SEA tek ikili, runtime HTTP yüzeyi (desktop/dashboard önkoşulu). Kalan: DEPS-DIST-B1 (yayın engelleri ve lisans metinleri kapandı: DEPS-P0 + PACK-SMOKE; kalan yalnız owner LICENSE eki/NOTICE), DEPS-TS, zod 4 geçişi (adım 2+; hata kodu kararı), DEPS-SCHEMA C1, ürünle sabit bwrap (on birinci partide BWRAP-SELECT ile büyük ölçüde; kalan yukarıda), worker imajı + CLI sürüm sabitleme, OS anahtar zinciri, OpenTelemetry, uzak MCP + OAuth.
  - **P1 tasarımları (2026-09-29, notlar `proof/P1-DESIGNS-2026-09-29/`):** anahtar zinciri → seçenek B (`SecretStore` portu + arka uç kaydı: env, os-keyring, file, Enterprise vault; Jev 490cd47d 0,92), OpenTelemetry → seçenek A (port + tembel SDK; Jev 87ca94fc 0,96), uzak MCP → seçenek A (SDK taşıması + kendi OAuth'umuz; Jev ca90527b 0,87 — 0,90 eşiğinin altında). Bağlam yeterliliği 0,54–0,58 (eşik 0,75 altında) → **owner kararı bekliyor**, 17 soru (anahtar zinciri S1–S5, OTel S1–S6, MCP S1–S6); en kritik: anahtar zinciri S1 (Secret Service yokken varsayılan)/S2 (onay/audit HMAC anahtarının yeri)/S5 (native bağımlılık), OTel S1 (içerik yakalama)/S2 (audit'in SIEM yolu)/S4 (`OTEL_*` env), MCP S1 (intranet sunucuları)/S2 (CIMD `client_id` URL'si)/S3 (step-up). Ana bulgu: üretimde `secretResolver` hiçbir composition'da bağlı değil (tüm secret'lar ortam değişkeninden) → önce K1 (port + env/file arka uçları + üretim bağlantısı; uzak MCP R2'nin önkoşulu). **K1 onuncu partide** (`lane/secret-k1` `7906585c` + `6892a9c0`): port + env/file + üretim bağlantısı + doctor + `secret list`; set/delete yetki checkpoint'i açık (aşağıda onuncu parti); sonra K2.

- **Owner kararları 2026-09-28 — çalışma alanı, dogfood ve canlı (kalan kapsam).** Kararlar ve teslim anlatımı (scratch/SCR-A-B-C, fetch, bubblewrap + Landlock, TERM-FEEDBACK-1, Astra 2149–2166) beşinci/altıncı partiyle birleştirildi ve [COMPLETED-PLAN](../../../COMPLETED-PLAN.md)'e taşındı. Kalan: kurumsal proxy (ayrı dilim); Landlock'ta kök donukluğu ve HOME altı araçlar, proje içi veri kökü, `--die-with-parent` servis çökmesinde (`proof/SANDBOX-BWRAP-2026-09-28/review.md` §8.5); operasyon onay penceresinin yalnız duvar saatiyle ölçülmesi (monotonic koruma, ayrı dilim). **Owner yön kararı (2026-09-28):** kısıtlı varsayılan kalır ama ürün içinden kontrollü büyür — herkes kendi yetkisi içinde genişletir/devreder, owner kendine sınırsız yetki (tam otonom, sınırsız yerel model, MCP kurma) verebilir, `/policy` ve `/config`, kullanıcılara rol/policy dağıtımı; tasarım `proof/POLICY-ADMIN-DESIGN-2026-09-28`. POLICY-ADMIN P1–P3 (`lane/policy-admin` `6e76c42`) ve P3-R (`lane/policy-harden` `3e01b90`) yedinci partide (inceleme bekliyor): `policy.administer@1`, delegasyon sınırı, yetki yazarı + arşiv + kilit, yetki onayları yalnız yetki yüzeyinde (`APPROVAL_SURFACE_RESTRICTED`), settle anında yetki kaybı terminal ret, `authority-refusal` audit, redakte kart farkı. Açık: P4 kurulum kökü, P5 yetki yüzeyi (`/policy`, v17) ve `POLICY_*` kodlarının yüzey eşlemesi, model aracı M3, ledger v44+ arşivi (v43 artık model kataloğu; WORKER-CURRENCY-1, on altıncı parti), son owner koruması (S5), U1 (S2), yetki isteğinin `deny`'ının genel yüzeylere açık kalması (karar bekliyor, `proof/POLICY-HARDEN-2026-09-28/review.md` §5-3).
- **Owner kararları 2026-09-28 (POLICY-ADMIN, `proof/POLICY-ADMIN-DESIGN-2026-09-28/owner-decisions.md`).** S3 Full access: sert taban kalır (F2) — owner `unrestricted` moduna geçebilir (2026-09-29: `full-access` olarak MODES-3 ile uygulandı); yazım tabanı ve yıkıcı komut soruları kalkar, her çağrı audit'e yazılır, durum satırında uyarı, isteğe bağlı süreli; sert taban (policy, bindings, onay kayıtları + anahtar, ledger, kimlik bilgileri, `.git` iç yapısı) hiçbir modda açılmaz. Kalıcı izin kapsam seçmeli: kartta "yalnız bu sefer / bu oturum / bu projede her zaman"; "her zaman" kişinin kendi policy grant'i (araç + komut/yol deseniyle sınırlı), audit'li, `/policy`'den görülür ve geri alınır; sert taban ve yıkıcı komutlar kalıcılaştırılamaz. S4 model rolü M3: model kartla uygulayabilir — hiçbir modda sessizleşmez, ayrı ve belirgin kart (tam fark), delegasyon sınırı onaylayan kişinin yetkisi, model policy dosyasına araçla değil yalnız `policy.administer` ile dokunur, her değişiklik audit + geri alınabilir revizyon. S6 MCP (a): owner imzasız yerel kurabilir; araçlar varsayılan onaylı (sorar), araç listesi sabitlenir, audit; imza yalnız başkalarına dağıtım ve Enterprise paketlerinde (MCP-CLIENT uygulandı; "full access bir daha sormasın" → `mcp-call` full-auto'da company `modeEligible` ile indirilebilir, `mcp-floor` hiç; açık soru Q3: taban tanımı). Ayrıca: modelin etkileşimli soru kartı, terminal native ve kendi kendine yeten, Agent OS'u terminalden yönetme. Lead'e (Jev ile) bırakılanlar: S1 mekanizma → A1 `policy.administer@1` (uygulandı), S2 U1 joker `kind:'all'` (policy v3, açık), S5 L1 kilitlenme/kurtarma (açık). **MCP güven kararları (owner 2026-09-28, Jev 91f25f7c 0,98 / c4b204ec 0,90; owner doğrudan onayladı):** `deckent mcp add` kartı local/user için güveni tek adımda verir; proje `.deckent/mcp.json` ilk kullanımda güven kartı açar; tanım değişince yeniden sorar; kişi kapsamı güveni global dizinde (tüm projelerde), proje/local güveni proje veri kökünde; yazımlar süreçler arası kilitle; denetim olayı (uygulandı: `lane/mcp-client` `db5121d`). **Tasarım onayları (owner 2026-09-29, önerilen seçenekler):** soru kartları seçenek A (tur içinde bekleyen, yetki taşımayan `ask_user`; Q1 → Q2+Q3 → Q4; v17 Agent OS komut kataloğuyla tek pakette; `proof/QUESTION-CARDS-DESIGN-2026-09-28`); terminalden Agent OS O1 (slash kataloğu veri + tanımlayıcı, `/clear` = `/new`, `/permissions` ≡ `/policy show --me`, yönetim mutasyonları kartlı, `/cd`/`/scope` yeniden başlatma + kart, 45 girişlik katalog, ilk dilim kayıt defteri v2 + `/help`; `proof/TERMINAL-AGENT-OS-DESIGN-2026-09-28`); DECKENT.md Öneri 1 (git'te izlenen DECKENT.md, şema B hash'li bloklar, host başına sınırlı bölüm, tek yazıcı, `deckent.yaml` yok, ajan rolleri öneri A, persona yetki vermez, sistem istemi v5 proje özeti; `proof/DECKENT-MD-DESIGN-2026-09-28`). Bu onaylar uygulama başlangıcı değildir; owner kuralı (2026-09-29): yedinci parti yalnız biten işleri teslim alır.
- **Owner kararı 2026-09-28 — eşzamanlılık slotu (A3A güncellendi).** İptal edilen ya da `unknown` kalan model çağrısı, yerel isteği kesin kapandığında eşzamanlılık slotunu bırakır; `unknown` kaydı, harcama hold'u ve toplam çağrı sayısı aynen kalır; `maxInFlight` 'yerelde açık istek' sınırıdır. Servis başlangıcı eski build'lerin tuttuğu slotları güvenli aralıkta onarır. Çöken servis sürecinden kalan `claimed` çağrı bir sonraki başlangıçta endpoint custody kanıtıyla `unknown` sonuçlanır (FIX-2143-SLOTS); onarım yalnız aynı işlemde doğrulanmış kayıtlara dayanır (Astra 2143 R1). Yalnız kaydı yazan servisin kendi uç noktasının custody'si tutuluyorsa kapatılır (Astra 2145 R1). **Sınıf bulgusu (Astra 2145/2147) — uygulandı, bağımsız inceleme bekliyor (LEDGER-SINGLETON, owner 2026-09-28 "ledger başına tek servis"):** servis, başlangıç işlerinden (ledger göçü, kesilen tur kapatma, slot onarımı, onay süresi dolumu, önizleme ve scratch temizliği) önce ledger'ın yanındaki `<ledger>-lock` dosyasında çekirdek kilidi alır; aynı ledger'a başka soketten açılan ikinci servis hiçbir şeye dokunmadan `LOCAL_RUNTIME_ALREADY_RUNNING` ile reddedilir. Açık: model sahip kimliğindeki `custodyId` hâlâ uç nokta custody'si (soket taşındıktan sonra ölen sahibin claim'i o uç noktada başlayana kadar açık kalır; ledger custody'sinden türetme ayrı dilim); ret kodunda uç nokta/ledger ayrımı yok; NFS'de kilit iddiası yok; kilit tutulurken aynı kullanıcı kilit dosyasını silerse iki servis açılabilir (güvenilen host modeli); kilitten önceki build'ler kilidi tutmaz (karışık sürüm penceresi). Açık: kayıtta ayrı 'owner ended' nedeni yok (sonuç şeması v4), `pending`/eski build/hostsuz claim slot tutar.
- **Owner kararları 2026-09-27 gece — terminal döngüsü ve B06-2a.** Okuma sonucu varsayılanı **64 KiB** + `terminal.chat.readResultMaxBytes` config alanı; model-yüzü sistem istemi **kodda, İngilizce, yerleşim gerçekleri dahil** (proje kökü, veri kökü, araç sınıfları ve onay, sayfalama, round'lar arası bir satır ilerleme); düşünme **soluk ön izleme** + `/reasoning` aç-kapa, **özetleme çağrısında düşünme kapalı** (tipli reasoning kontrolü, sunucu yetenek kanıtıyla); **ilerlemesiz round dürtüsü eklenir** (limit/sayaç yok); Esc **anında iptal** + meşgulken ipucu + aşamalı iptal notu, tamamlanmış özet korunur; araç satırı **ayrı görüntü metni** (desen + sonuç özeti; onay kaynağı değişmez); `grep` şemasına `context` + `maxHits`. B06-2a pinli replay **benimseme gibi önce kayıtlı custody** ile yanıtlanır (referans denetiminden önce). Protokol v15 yayımlandı: yeni olay/alan gerekirse v16 checkpoint'i.
- **Owner kararları 2026-09-27 akşam.** (1) Kendi modunu `ask`'e çekmek grant istemez; şirket deny'ı da engellemez ("her şey izne tabi olmamalı"); `auto-edit`/`full-auto` grant ister. (2) `@file` için ayrı policy izni **şimdilik yok**; ileride kişinin kendi erişimine göre kurulur. (3) Bağımsız bileşik komutlar full-auto'da **şimdilik sorar** (kanıtlı yol bağımsızlığı modeli ileride ayrı kart). (4) B06-2 **Seçenek A**: doğrulama mevcut Run/Task/Attempt + Docker sandbox ile, Run teslim commit'ine sabitlenir, benimseme açık `--verification-run` ile bağlanır; **ledger v42** (intent v2) kabul; bağımlılıklar dogfood'da profil verisiyle sınırlı salt-okunur host bind, müşteride bağımlılıklı doğrulama imajı. (5) Sürüm geçişi dördüncü parti incelemesi geçtikten sonra yetkilendirilir. Bakım ekibinin geçiş yordamı özel kayıttadır. (6) `runtime serve` kendi kapsamlarından biri başka company'ye pinliyse **başlangıçta tipli retle** başlamaz. (7) Kayıtlı bir modülün ad alanı (ve altı) config operasyon kataloğuna **kapalı** (tipli ret).

- **Owner kararları 2026-09-27 — M1 Hat B tasarımı (H34 company + C12 genel onay + A04 registry; tasarım notları `deckent-refactor-work/proof/{H34-COMPANY-DESIGN,C12-A04-DESIGN}-2026-09-27/`, paket `proof/OWNER-DECISIONS-2026-09-27/`).** H34: (a) company **ledger sütunu** (ledger v39, yedekli göç); (b) varsayılan company kimliği config `company.id` (varsayılan `default`, doctor'da görünür); (c) zincir düzeyi **work session** (`workSessionId`; kimlik kirası ve terminal konuşması ayrı tipler); (d) rol bağlamaları **ayrı bindings layout kaynağı** (policy'den ayrı, aynı dosya güvencesi); (e) `tenant` sözlük yasağı her yerde, yalnız `tests/contracts/HARVEST.json` istisna; (f) tenant alanları kaldırılırken **hepsi sürüm artışı** (config şeması 3, layout 3, doctor JSON 2); (g) üyelik **her zaman fail-closed**, bayrak yok (solo kurulum ilk açılışta varsayılan company'yi kaydeder). C12/A04: Q1 onay → intent → etki; Q2 çekirdek bloklamaz, terminal/SDK isteğe bağlı bekler, "bekliyor" bir **sonuç** (EffectResult v2, aynı `commandId` ile yeniden gönderim); Q3 ayrı **`admitWithinMs`** (tanımlayıcı/policy verisi); Q4 okuma operasyonları **ayrı sorgu portu** (intent yok; policy + denetim olayı); Q5 Enterprise overlay **yalnız ekler**; Q6 dört-göz **policy v2 alanı, H34 rol modeliyle aynı şema artışında** (genel C12 ilk dilimleri dört-gözsüz); Q7 Enterprise modülleri **imzalı manifest**; Q8 katalog dışı `require-approval` noktaları önce tipli `POLICY_APPROVAL_UNSUPPORTED`, sonra katalog operasyonlarına taşınır. Jev (15 çağrı) owner eşiğini geçmedi (bağlam yeterliliği ≤ 0,54 < 0,85; seçim < 0,90) — kararlar owner'ın doğrudan seçimidir. Sıralama notu: H34 company sütunu ve C12 G1/G2 onay CHECK değişikliği ikisi de ledger v39 istiyor → tek göçte birleştirme ya da v39/v40 sırası lead/owner planında netleşir.

- **Owner kararları 2026-10-01 — D1–D10 (STALE-CLAIMS owner düzeyi O1–O8 + K6 O1/O2; loglu Jev hazırlığı, 10'unun da seçimi ≥ 0,90 ve bağlam yeterliliği ≥ 0,75;
  `proof/OWNER-DECISIONS-2026-10-01/README.md`).** Owner her kararda Jev önerisini seçti; Jev danışmandır, kabul değildir. D1 A (948ec531): `run`'ın direktifi tipli graf /
  v3 `workInput`, serbest metin yalnız `do` → RunProposal (D15b) ile girer (ARCHITECTURE 2026-09-17 cümlesine tarihli açıklama). D2 A (abaaa5c4): K1'e tarihli değişiklik —
  kullanılmayan legacy kodlar ve 4 ölü SDK fabrikası ilk yayından önce kalkar, E004 tipli ad alır → LEGACY-CODES-RETIRE. D3 A (b415a37c): ürün host kural dosyası yazmaz,
  W0-9 hedefi kalktı → HOST-RULES-CLEANUP. D4 A (ae7a999e): mevcut audit bütünlüğü "HMAC zinciri" kararını karşılar → AUDIT-CHECKPOINT. D5 A (dc3c1d0b): reasoning metni
  varsayılan olarak saklanmaz → REASONING-RETENTION. D6 A (a83a35a5): JSON'lar DB katalog tohumu, lint JSON'u tarar, `NATIVE_CLI_CHANNELS` sabit kalır → CATALOG-SEED.
  D7 A (32945bab): memory atfı MEMORY iş satırına (legacy envanter tablosu). D8 A (d606add6): **EXEC-RELEASE, yüksek öncelik.** D9 C (abee3e49): tam eşleşme + `dir/**`
  ipucu → K6-HINT. D10 A (f01a3d7d): enforce'ta kapsamsız iş reddedilir (gönderildiği gibi). Kart satırları "İş listesi eşlemesi" tablosunda; hiçbiri uygulanmadı.
- **Owner kararları 2026-09-30 akşam — dogfood kontrolü (K1–K9, her biri araştırma + loglu Jev; `proof/K1-WORK-TARGET-RESEARCH-2026-09-30`,
  `proof/DOGFOOD-K-DECISIONS-2026-09-30`).** **İkame: owner seçenek A'yı KARARLAŞTIRDI** (profil ana + yardımcı modelleri beyan eder; beyan edilen yardımcı serbest, beyan dışı model → deneme kabul edilmez; model
  çağrıları izlenebilir) — WORKER-CURRENCY-2 bunu 17. partide uygular (COMPLETED-PLAN 2026-10-03, 17. parti kaydı); bekleyen owner kararı kalmadı. Tam erişimde izlenen dosya silme/üzerine yazma uyarı + audit (FA-TRACKED-WARN, 17. parti).
  K1 **W2**: Core `workTargets` kaydı (ilk dilim tek Git hedefi; ERP ayrı port), checkout HEAD yerine adlandırılmış `baseRef` ve tipli "taban
  ilerledi", kendini hedefleme bariyeri; U1 canlı checkout'ta build/verify yok; U2 yan yana sürüm kurulumu ayrı kart (Jev e05e02e6 .92/.80); **owner U2 seçenek C'yi kabul etti** (DEV-U2-0 şeridi çalışıyor; tasarım `proof/U2-VERSIONED-INSTALL-DESIGN-2026-09-30`, Jev c2956e5d .94/.68;
  **DEV-U2-0 uygulandı (18. parti; şerit `cc730a4b`+`77ad922f`+`5fdee2a4`, kanıt `proof/DEV-U2-0-2026-09-30/`); sonraki: owner onaylı ilk canlı switch, sonra U2-1…U2-6.**
  K2 A `work-target` policy türü (use/adopt); **owner 2026-10-01: benimseme/geri alma `use`+`adopt` ister (K2'den sıkı; WT-R1) — onaylandı.** K3 A Run grafı v3 tipli `workInput` + profil şablonu (RunProposal v1 D15b ile). **K3 uygulandı (19. parti; şerit `31198880`+`425d4b65`, kanıt `proof/K3-WORK-INPUT-2026-10-01/`); kalan: kayıtlı iş girdisiyle `run retry`, RunProposal (D15b), CLI başına efor eşlemesi (Claude `--effort`, Codex `model_reasoning_effort`).** K4 A öz-hedefte
  `baseRef` = benimseme hedefi, HEAD ayrık (W2'deki "hedef ≠ baseRef" maddesi kalktı). K5 A tipli havuz bekletme **— uygulandı (20. parti; şerit `68279e85`+`99ac09cf`+`1ed7a508`, ledger v44, kanıt `proof/K5-POOL-HOLD-2026-10-01/`); kalan: DEV-U2-DRAIN, havuz inceleme ve bekletme işlemleri için gerekli politika yetkisi ve terminal `/pause` durum satırı. Geçişte yetkili kişinin onayı gerekir.** K6 A yama hazırlığında kapsam
  sınıflaması: önce uyarı, `enforce` ile tipli ret. **K6 uygulandı (20. parti; şerit `1845ecc2`, kanıt `proof/K6-SCOPE-CLASSIFICATION-2026-10-01/`):**
  türetilmiş sınıflama (kalıcı şema değişmedi), anahtar çalışma hedefinde (`workTargets` v2 `scope.mode`; v1 yayınlı olduğu için sürüm arttı), enforce'ta
  entegrasyon/teslim yazımından önce `PATCH_SCOPE_VIOLATION` / `PATCH_SCOPE_UNDECLARED`. O1 dizin kapsama (gönderilen: tam eşleşme,
  dizin = `dir/**`) ve O2 kapsamsız işin enforce'ta reddi (gönderilen: ret) **owner 2026-10-01'de kapandı:** O1 = D9 C (Jev abee3e49; tam eşleşme kalır, `matcher 1`; bildirilen literal kapsam dışı bir yolun üst dizini ise türetilmiş `dir/**` ipucu → K6-HINT kartı), O2 = D10 A (Jev f01a3d7d; enforce'ta kapsamsız iş reddedilir, gönderildiği gibi). K7 A ince köprü (dilim 3+5 gelince silinir). K8 A canlı ledger + ayrı proje scope'u.
  K9 A konu dışı: incelenmemiş kod hiçbir yerde servis olarak çalışmaz. Sıra: WORK-TARGETS (K1/K2/K4) ∥ WORKER-CURRENCY-2 ∥ dogfood D2 → K3 → K5/K6 → U2.
- **Owner kararları 2026-09-30 — dogfood ile terminal, model/imaj güncelliği, izleme.** (1) Terminal kalan/UI-UX/komut kartları Deckent'in
  kendi geliştirme döngüsüyle yapılır. Ürün geliştirme denemeleri yalıtılmış bir kurulumda yürütülür.
  D1-2, (2) numaralı karardaki yeniden adlandırmayı teslim etti. Denemenin operasyon kayıtları özel kayıttadır.
  Yayın kapısı tam doğrulama ve bağımsız incelemedir. (2) `/new` kaldırılır,
  `/clear` olur — takma ad değil yeniden adlandırma. (3) **Worker'lar her zaman güncel CLI ve güncel modelle çalışır; eski modele iş verilmez:**
  WORKER-CURRENCY kartı = güncel imaj (r4; r3 Claude CLI 2.1.278 < npm 2.1.285, `sonnet` takma adı eski modele çözülüyor) + yeni Run admission'ında
  imaj/CLI/model güncellik reddi (PLAN "Worker imajı" açığı) + yalnız aktif model listesi ve efor seçimi (G31 atama sözleşmesi). İşin istenen ve doğru
  modele atanması kritik. **Owner 2026-09-30 (onay):** WORKER-CURRENCY tasarımı (`proof/WORKER-CURRENCY-DESIGN-2026-09-30`) ve r4 kabul;
  model her zaman **tam API adıyla** sabitlenir, takma ad hiç kabul edilmez (tipli ret, sessiz çözüm yok); model kataloğu DB'de (ledger tablosu),
  anahtar **(sağlayıcı kanalı, tam model kimliği)** — aynı model Anthropic API anahtarı / abonelik / Bedrock gibi kanallardan ayrı kayıt;
  sağlayıcı aktif mi → altındaki modeller aktif mi; katalog sürekli güncel ve izinli yönetilir (mevcut provider-catalog/model-activation sahipleri genişletilir). (4) Owner main'den Deckent'in işini izleyebilmeli: B09-3 kalanı (canlı `workers watch` üreticisi, `report workers`)
  + terminalden Run/teslim/doğrulama/benimseme (bugün yalnız CLI). Eski directives.md/.task karşılığı: D15b `do` → RunProposal → G31 (tasarımda).
  Teslim durumu: bkz. COMPLETED-PLAN 2026-10-03 "On altıncı parti" (WORKER-IMAGE-R4 `0fd2df1b`, WORKER-CURRENCY-1 `2231ac8f`).

DOGFOOD_MODE=OFF (sürekli mod değil); owner 2026-09-23 Hat A kapsamında sınırlı DOGFOOD denemesine izin verdi ve ilk deneme uçtan uca başarılı (B07 satırı). Ağırlıklı yetenek paydası kabul edilmediğinden genel tamamlanma yüzdesi verilmez.

- Tarihsel checkpoint/koşum sayıları ve arşiv bağlantıları [COMPLETED-PLAN](../../../COMPLETED-PLAN.md)'dedir.
- Yeni kalıcı karar ilgili ana satır/ARCHITECTURE'da güncellenir; küçük iş takibi host panosunda ve dış proof'ta tutulur (current-flow yönlendirmedir).

Owner decision 2026-09-21: Next is the only execution host; deckent-dev remains read-only
refactor reference. Local CLI/MCP routing and isolated global configuration belong to Next.
Worker observation reads explicit local project/task roots without adopting legacy execution authority.

Owner decision 2026-09-21: prepare retained patches in separate host-owned integration candidates
before live-source delivery. Source HEAD/index/WIP stay unchanged; candidate contains recorded
base plus patch only. Shared SDK/CLI implementation uses explicit prepare-integration policy and
ledger30 intent/manifest custody. Ledger32 adds separate linked replacement and reference-only
delivery with crash reconciliation; old pending candidates are not adopted or declared dead.
Live-source branch adoption/merge remains open. Current validation and concrete proof are tracked in the external proof area (`deckent-refactor-work/proof/`); who holds what is on the host process board.


Owner decision 2026-09-21: refactoring and product completion belong to Next. Owner latest location decision: external
The external refactor work area contains historical documents/proof/tools outside
Next and its Git/npm publication. Legacy remains the read-only pre-refactor product; Next owns canonical core-memory.

Owner decision 2026-09-22 supersedes the earlier O4 reopening: Mission is accepted above Run,
Task and Attempt after APPROVAL/POLICY-EFFECT-VERDICT prerequisites. Implementation and vocabulary
gate update remain pending; no full legacy hierarchy or additional Goal/Flow/Operation aggregate
is inferred. Existing execution contracts continue unchanged. Owner authorizes continued work and
local commits of verified slices; (push rule superseded by owner 2026-09-27: push only the reviewed sha after full verify + Astra PASS.) DOGFOOD remains OFF.

## Dış owner kararlarının güncel plana bağlanması — 2026-09-21

Kaynak: [owner kararları](../../../../deckent-refactor-work/REFAKTOR-OWNER-KARARLARI-2026-09-21.md).
Bu eşleme tarihsel kartlardaki sıra/ledger numaralarını yeni yürütme izni saymaz.

| Karar | Sorumlu ana alan | Güncel uygulama / açık kapsam |
|---|---|---|
| O1 | MEMORY | Ana iş satırı eklendi. Memory authority/retrieval ve yeni storage sözleşmesi hâlâ açık; eski DB doğrudan kullanılmaz. |
| O4 | CONTRACT | 2026-09-22 hedef kararı: Mission → Run → Task → Attempt, APPROVAL/POLICY-EFFECT-VERDICT sonrası. Mission uygulaması ve canonicalChain güncellemesi henüz yapılmadı; eski yedili hiyerarşi otomatik kabul edilmedi. |
| O7 | SURFACES / ASSURANCE | Legacy cli-command-contract.ts salt okunur port envanteri kaynağıdır. Eski komut adları/alias'lar Next kabul şartı değildir; Statik manifest aracı bağlı: mevcut kaynakta 280 yol (269 CLI/39 MCP/41 REPL, 11 yalnız REPL). Tarihsel 282 sayımı kullanılmaz; çalışma zamanı erişilebilirliği ve Next davranış eşlemesi açık. |

O2, O3, O5 ve O6 uygulandı ([COMPLETED-PLAN](../../../COMPLETED-PLAN.md)).

## İlk 20 iş kararları — owner 2026-10-06

Owner ilk 20 iş listesini (proof `WORKLIST-TOP20-2026-10-06/analysis.md`) ve K1–K8 önerilerini kabul etti. Owner isteğiyle K2–K8 başlamadan önce Jev ile simüle edildi (Qwen gölgesi: shadow vakaları 03–09; GPU meşgul olduğu için Qwen sonucu `unknown`/`busy` kaydedildi). Jev 7 vakada da öneriyle aynı seçeneği seçti. Seçim olasılığı K3 0,98, K6 0,97, K4 0,92, K8 0,85, K2 0,81, K5 0,81, K7 0,73; yeterlilik puanı 0,51–0,74 arasında. Karar owner kabulüdür; Jev puanı tavsiye niteliğindedir.

- K1 Yama bütçesi: ürün düzeltmesi. PATCH-BUDGET (PR #17) bütçeye yalnız taşınan içeriği sayar.
- K2 Worker imajı: açılışta ve periyodik olarak güncellik denetimi yapılır, gerekirse arka planda otomatik build başlar. Yalnız yeni Run'lar yeni imaja geçer. Build sürerken en yeni mevcut imajla kabul ve görünür uyarı; kabul edilmiş Run'ların imajı değişmez.
- K3 CI: zorunlu hücre kümesi ubuntu-only ruleset olur (owner komutu). macOS/Windows ayrı CI borcu olarak izlenir.
- K4 Kompozisyon bütçesi 5500 → 6500 (gerekçeli artış). Tek composition root (#20, dalga 4) bütçeyi küçültür. Tier başına bütçe kuralı ARCH-GUARDS'ta.
- K5 D5: DT-1 benimsemeye kadar tekrarlanır, ardından HARDCODE-P1 kartları D4 modunda verilir. DOGFOOD resmî olarak OFF kalır.
- K6 Boşta durma: yalnız terminalin otomatik başlattığı servis, son istemci kapandıktan sonra N dakika (config, varsayılan 15) boşta kalırsa yönetilen kapanış yapar. Bilinçli başlatılan servisler etkilenmez.
- K7 Enterprise uzantı noktası: ilk küçük dilim dalga 4'te.
- K8 IDENTITY-I1: dalga 4'te tek rebase lane'iyle yapılır; dal o zamana kadar donuk kalır.
- K2 uygulama ayrıntısı (2026-10-06, lead): yenilemenin profil revizyonu otomatik uygulanır (yeni profil sürümü, kind'lar yeni sürüme taşınır, eski sürüm ve kabul edilmiş Run'lar dokunulmaz); başarısız build eski imajı korur ve sonraki periyotta yeniden denenir (bağlam `<sürüm>.failed-<ms>`, `failedContextsKept` varsayılan 3). Varsayılanlar `mode` auto, `atStartup` true, `intervalMs` 24 sa. Registry yazımı yalnız proje katmanına yapılır (global katman desteği ayrı kart/izleme).
- Elle `toolchains update` (CLI/MCP/SDK) her modda yalnız `--apply` ile build eder; `mode=auto` yalnız servisin otonom yenilemesini açar (lead, 2026-10-06).
- Sandbox (lead, 2026-10-06): bwrap görünümünde layout kökü hiç emptied olmaz; yalnız ürün durumu tutan dizin boş salt-okunur tmpfs olur; karma dizinlerde ürün dosyası adlarının listelenmesi kabul edilen açık sınırdır; scratch yolu çağrının TMPDIR'i olarak görünür kalır.
- Verify ortamı (lead, 2026-10-06): `/etc/machine-id` yok (Docker konteyneri) veya `noexec` tmpdir gibi ortam yetersizlikleri tipli not-run olarak kaydedilir, sessiz geçiş veya sahte başarı sayılmaz; makine bağı yeteneği yoksa kimlik bağsız v1 yazılır ve doctor'da görünür.
- İlk gecikme tabanı (W1-LATENCY, cd7e58a7, yüklü WSL2): p95 ledger 74–84 ms, worker 110–136 ms, approval 63–65 ms; kapı eşiği p95 ≤ 500 ms; eşik ölçüm girdisidir, ürün config'i değildir.
- Makine bağı (owner 2026-10-06; Jev seçim 0,90 / yeterlilik 0,71 → owner): `/etc/machine-id` olmayan Linux'ta (çoğu konteyner) taşınma/kopya tespiti bugün kapalı; dalga 1 yalnız `doctor` görünürlüğü ekler. Karar: kimlik bağı v2 — config'te yapılandırılabilir makine-kimliği kaynağı (ör. bağlanmış secret dosyası), yoksa `/etc/machine-id`, yoksa yol+cihaz+inode "zayıf bağ"; `installation.requireMachineBinding` politikası makine kimliği yoksa yazmayı reddeder. Sürümlü sözleşme + v1 kayıt göçü; dalga 2 Opus kartı (IDENTITY-BINDING-V2).
- Qwen karar araştırması owner tarafından iptal edildi (2026-10-06); `shadow.sh` aynı arayüzle yalnız Jev çağırır.
- Dalga 2 lead kararları (2026-10-06, `wave/2`; Jev kayıtlı): IDENTITY-BINDING-V2 KARAR 3 makine kaydı + yalnız zayıf yakalama = RELOCATED, strict (Jev c5548c22, 0,96); KARAR 6 platform makine bağı alpha.6 v1 şekliyle yazılır, v2 yalnız configured/weak (Jev 22cfdd0b, 0,79 — eşik 0,90 altı, en muhafazakâr seçim); KARAR 1 v1 bağsız kayıt + makine kimliği = açık `--keep/--new`; KARAR 4 yapılandırılmış kaynak fail-closed, platformla aynı HMAC etiketi; KARAR 5 `requireMachineBinding` config alanı; KARAR 7 zayıf kaynak adı `location`. PR #19 ikinci tur incelemesi owner onayıyla kabul edildi. Kimlik yazma kabulü (Astra 2382 P1-3): `admitWrite` ilk kalıcı etkiden önce çalışır; ret durumunda dosya veya journal yazılmaz.
- RUN-YAŞAM (lead, 2026-10-06; Astra 2382 sonrası düzeltildi): başlatılmış denemede `close-abandoned → failed` yolu kaldırıldı; başlatılmış deneme için kapanış türü yok, operatör override'ı yok; kalıcı pre-launch ret listesi 4 kod (engine sabiti), `POLICY_DENIED` geçici; KARAR 12 (ayrı kart, lead/owner): slot bırakma = tipli manuel inceleme/yerleşim kararı veya dispatch fence + sonlanma kanıtı.
- **Owner 2026-10-06 (Jev 5d4fc3e4, 0,76 → owner):** `deckent task mark-lost` dalga 2'den çıkarıldı ve takip kartına ertelendi (atomik mark-lost + KARAR 12). Neden Astra 2384: `unknown` gözlem commit'i ile Run projeksiyonu ayrı işlemler; aradaki kesintide geç `finishDispatch` hold'u açabiliyor. Korunanlar: `launch-refused`, `abandoned` kapanış türünün kaldırılması (failed-closure yolu geri gelmez). Kaybolan başlatılmış deneme main davranışında kalır (`active`, slot tutulur); bu gerileme değildir.
- KATALOG-TEMİZLİK (owner 2026-10-01 D2 A uygulaması): K1 2026-09-16 "81 legacy hata kodu korunur" kararı emekli; numaralı `DECKENT_Exxx` kodları (80) + 3 kullanılmayan kod silindi, `DECKENT_E004` → `CONFIG_FILE_INVALID`; kullanılmayan kod sözleşme testiyle yasak; 4 SDK fabrikası SDK'dan çıktı; i18n oracle fixture bilinçli yeniden üretildi.
- MODEL-INGRESS-P2 (lead): kapalı disposition `note|quarantine` (genişletilebilir sözlük değil); ZWNJ/LRM/RLM işaretlenir, silinmez; carry/compaction projekte mesajlardan kurulur; kayıt hatası alanı withheld eder; full-access'te onay sorulmaz, alan withheld edilir; MCP açıklama projeksiyonu (pin.ts) kabul, P3 ayrı.
- MONITOR (lead): monitor sebep uydurmaz — kaydedilmemiş PATCH_LIMIT ayrıntısı "kayıtlı değil" denir; `ResultBrief` ve monitor-ledger eklemeleri additive.
- Canlı geçiş ve rollback notu (IDENTITY-BINDING-V2, dalga 2 sürümü): makineye platform kimliğiyle bağlı kurulumlar alpha.6 biçimini korur ve geri dönüşten etkilenmez. weak (machine-id olmayan konteyner) veya configured bağlı kayıtlar alpha.6'da tipli `INSTALLATION_IDENTITY_INVALID` okur; sessiz heal yoktur ve alpha.6'da `deckent init identity --keep` bunları kurtarmaz (aynı update yolu önce kaydı parse eder). Kurtarma: aynı `installationId` ile bağsız v1 kayıt (`{"schemaVersion":1,"installationId":"<aynı id>"}`, 0600, aynı sahip) yazmak veya yükseltme öncesi yedeği geri yüklemek; makine kimliği olan ortamda ardından `deckent init identity --keep`.

## Owner kararı — 2026-10-06: Qwen karar araştırması iptali

“Çalışmayı iptal edelim qwen eski haliyle korunsun. jev kullanmaya devam edeceğiz.”

Yerel karar başlığı/eğitim, vLLM özel endpoint/worker katmanı, alternatif yerel karar modelleri, Qwen–Jev gölge kıyası ve HF hazırlığı iptal. Native Qwen standart model/profile ile korunur, karar danışmanlığı mevcut Jev'dir. Yeni deney dalı geri alınır; tarihsel kanıt/veri saklanır. PR#11'in main'deki host araçları kullanılmayan tarihsel kaynak olarak kalır, otomatik kullanım yoktur. Eski kabul ve kalan-iş metinleri çalıştırmayı yeniden kabul etmez; yeni owner yönü gerekir. Karar, kesin%20/%30 hız üstünlüğü kanıtlanamadığı durumda owner'ın çalışmayı bırakma tercihidir; teknik imkânsızlık bulgusu değildir. Kapanış dış `proof/QWEN-CANCELED-2026-10-06/REPORT.md`.

## Owner — 2026-10-06: Jev host kullanım önerileri kabul edildi

Owner “Öneriler kabul edildi”: önce Noul kontrollerini tek önerme yapma ve sonuç kayıt disiplini, ardından farklı kapanmış vakalarda değerlendirme, sonra context sadeleştirmesini ölçme sırası yetkilidir. Geliştirme-host aracı kapsamındadır; mevcut seçim/yeterlilik eşikleri, zorunlu north star ve iki çekimserlik korunur. Tarihsel eksik sonuçlar veya aktör/öneri uyumu doğruluk sayılmaz; kalite kabulü ölçümden ayrıdır. Qwen araştırması iptal kalır; commit/push yetkisi verilmedi. Kaynak: dış `proof/JEV-USAGE-RESEARCH-2026-10-06/REPORT.md`; uygulama kanıtı `proof/JEV-HOST-HYGIENE-2026-10-06/`.
- Sandbox veri kökü ataları (owner 2026-10-06; Jev e279dda0 seçim 0,92 / yeterlilik 0,64 → owner): özel veri kökü `.cache/deckent` gibi paylaşılan bir dizinin altındaysa, kökün yalnız KATI ataları (`.cache`) boşaltılmaz; araçlar `.cache/<araç>` yazabilir. Veri kökünün kendisi ve altı alpha.7'deki gibi recursive boş ro tmpfs kalır (`ShellSandboxLayout.dataRoot`, PR #25, Astra 2406 PASS). MCP yolu bu alanı geçirmez; eski davranışında kalır.
- Owner kuralları (2026-10-06): Astra PASS alan iş GitHub Actions ve land:check beklenmeden admin merge ile main'e alınır; rutin ci:local/land:check koşulmaz. alpha.7 yayımlandı. Bakım ekibinin kendi geçiş ayrıntıları özel kayıttadır.

## Owner kararları — 2026-10-07

- **Günlük toplu düzeltme PR'ı** ("sürekli pr açıyoruz", owner onayı): küçük düzeltmeler (bayat test, kilit yenileme, belge, küçük kusur) tek dalda toplanır ve günde bir "toplu düzeltme" PR'ı olarak tek Astra incelemesiyle iner. Sürüm artışı varsa bu PR'a girer. Her dalga tek PR'dır. İstisna: main'i kıran sorun (kırmızı main CI, dış pin kayması) veya acil düzeltme tek başına ve hemen iner.
- **Yan/kontrol oturumu notları Türkçe:** İngilizce gelen yan oturum ve kontrol notları owner'a her zaman Türkçe yeniden ifade edilir (şart). Owner'ın okuyacağı her lane/inceleme metni Türkçe istenir.
- **S1 rutin yedek** (Jev 01371df1 → owner): ürün komutu `deckent backup create/verify/restore`, servis zamanlaması ve audit kaydıyla; kart BACKUP-COMMAND. N1 için tatbikat betikleri geçicidir.
- **authority.key saklama** (Jev 904a0651 → owner): kurtarma setinde operatör parolasıyla şifreli (scrypt + AEAD); KMS adaptörü sonra.
- **S05 satır modu yazma birimi** (Jev 28d1bf91 seçim 0,97 / yeterlilik 0,69 → owner): tamamlanmış satır. Pipe yazdığını geri alamaz; satır yalnız projeksiyonun koruduğu yeni satıra (veya turun sonuna) ulaşınca yazılır. Kaçış dizisi içindeki yeni satır satır sonu sayılmaz (Astra 2423 P1 düzeltmesi, `terminalLineEnd`).
- **Dalga 3 owner kararları (2026-10-06, kayıt):** EXEC-RELEASE B: workspace teslimi yalnız açıkça `workspaceDelivery: none` işaretli türlerde serbest bırakılır; işaret kabulde Run anlık görüntüsüne dondurulur, işaretten önceki klonlar süpürülmez. PARALLEL-S3 sınırları 256 görev / 1024 kenar / 64 derinlik (`TASK_GRAPH_INVALID`). Satır modu araçlı tur çalıştırır; onay kartı gelirse tur iptal edilir (satır modunda karar veren yok). K6=A boşta durma: yalnız terminalin otomatik başlattığı servis (`DECKENT_RUNTIME_AUTOSTARTED=1`) `service.idleShutdown.afterMs` (varsayılan 900000) sonra durur; park edilmiş Run'lar etkinlik sayılmaz (lead uygulama ayrıntısı, owner'a bildirildi).
- **vLLM önbellek ayrım anahtarı** (Jev d19835e0 seçim 0,97 / yeterlilik 0,67 → owner): `cache_salt` = HMAC-SHA256(kurulum sırrı, scopeId). 256 bit kurulum sırrı init'te üretilir, secret store'da tutulur, döndürülebilir; kapsam başına durum yok. Dalga 4'teki deterministik sha256(scopeId) gizli değildi (vLLM güvenlik belgesi 2026-10-07; Astra 2423 not 4) ve owner'a sorulmadan girmişti; yan oturum notuyla yakalandı.
- **Enterprise iddia sınırı** (kontrol oturumu notu, lead kaydı): `deckent/extensions` girişi bugün yalnız CLI sürecinde etkili; `runtime serve` ve `deckent-mcp` Core girişinden açılıyor. EXT-SERVICE-ENTRY kapanana kadar "Enterprise takılabilir" denmez.

- **TERMINAL-UX yönü (owner 2026-10-07, alpha.9 denemesinden sonra; "kritik özellik"):**
  - Terminal Claude Code sınıfında, insan dostu ve kurumsal düzeyde olacak. Bu her komut ve her ekran için geçerli (izleme, iş takibi, onay, ayar, MCP).
  - Onay penceresinde neye onay verildiği açıkça okunacak.
  - Slash komutları etkileşimli panel olacak; kullanıcı yetkisi dahilinde ayarları görerek değiştirebilecek.
  - Kullanıcı ve AI satırları belirgin biçimde ayrılacak.
  - Native sağlayıcı ve model geçişi: API anahtarı ya da izinliyse abonelik girişi; bağlantı testi; yalnız erişilebilen modeller listelenecek.
  - Worker'lar API, abonelik ya da yerel vLLM ile çalışabilecek.
  - Shift+Tab mod döngüsü olacak.
  - Açılışta Deckent logosu gösterilecek ve Deckent ekranın en üstünden başlayacak.
  - MCP eklemek ve yönetmek kolay olacak; model MCP araçlarını doğal biçimde kullanacak.
  - Sistem istemi ve terminal ayarları kusursuz planlanacak.
  - Terminal kodu sorumluluğa göre bölünecek.
  - Program: dış `proof/TERMINAL-INTERACTIVE-PROVIDERS-2026-10-07/PROGRAM.md`.
  - Kararlar:
    - **Pencere** (Jev dde3354d 0,98 / yeterlilik 0,62 → owner): sınırlı modal pencereler. Çerçeve, başlık ve tuş ipuçları olacak; yükseklik ekrana göre sınırlı; tek odak sahibi; Esc ile kapanır; biten çıktı scrollback'te kalır. Serbest katmanlı overlay yok. Terminal tasarım kuralı buna göre güncellendi.
    - **Açılış** (Jev c449d4c8 0,94 / yeterlilik 0,65 → owner): satır içi renderer. Açılışta görünür ekran temizlenip imleç başa alınır, banner ilk satırda çıkar. Önceki çıktı scrollback'e taşınır, silinmez. Tam ekran (alt-screen) renderer sonradan isteğe bağlı bir ayar olarak gelir.
    - **Satır stili** (owner seçimi, önizlemeli): kullanıcı mesajı okunur ön planda, solda ince dikey çizgi ve "Sen" etiketiyle. AI yanıtı "Deckent" başlığı altında girintili. Anlamı etiket taşır, renk yalnız ipucudur.
    - **Bölünme 5. adım** (Jev 3f9150b4 → owner; varyant Jev c6035e6e → owner): `work-labels` cli'dan tek dosyalık yeni birime taşındı (terminal-labels'a taşımak CLI açılışını react'a bağlayıp yaklaşık 167 ms yavaşlatıyordu). Port tabanlı `terminal-launch` T3 başında ayrı bir dilim olacak.
    - **Shift+Tab** (Jev 67aaa7e4; owner açıklamasıyla düzeltildi): kullanıcının yetkisi olan tüm modlar arasında döner: standart → dikkatli (ask-edits) → full-auto → full-access. full-access yalnız şirket izni varsa döngüye girer. Bu karar 2026-09-29'daki "full-access yalnız açılışta" kuralını owner yönüyle değiştirir. Hard floor her modda kapalı kalır; mod değişimi audit'e yazılır ve durum satırında görünür. Ayrı bir plan modu yok.
    - **Tam erişim kalıcılığı** (Jev 31ff7659 → owner): Shift+Tab ya da `/mode` ile girilen full-access yalnız o oturum için geçerlidir; sonraki açılış son normal modla başlar (`--full-access` verilmedikçe). Grant yine kontrol edilir ve `permission-mode-session` audit kaydı yazılır.
    - **Onaylayan notu** (Jev 267d1ab9 → owner): onay penceresinde Tab ile yazılan gerekçe hem onayda hem redde modele gider. "approver note" etiketiyle, `approvals.approverNoteMaxChars` sınırıyla (varsayılan 500) ve model-ingress kontrolünden geçerek. Not içeren karar kaydı v3 olarak mühürlenir.
    - **Geri alınabilirlik** (Jev 8cc5e230 → owner): işlem türüne göre temkinli doldurulur. Kanıtsız "geri alınabilir" denmez: düzenleme "kontrol edilmedi", kabuk "bilinmiyor", yıkıcı kabuk "geri alınamaz", fetch "değişiklik yapmaz", MCP "sunucu bildiriyor".
    - **Onay notu kayıt sürümü ve geri dönüş** (lead 2026-10-07, T2-FOLLOWUP): Tab notu içeren kararlar karar `schemaVersion: 3` ile mühürlenir, diğerleri v2 kalır. alpha.9'a dönülürse yalnız v3 kararlar okunamaz (tipli `APPROVAL_INTEGRITY`; o kaydı içeren `/approvals` sayfası hata verir, bekleyen onaylar ve süpürme etkilenmez). Aynı şekilde oturumluk tam erişimin `permission-mode-session` denetim kaydını içeren bir denetim sayfası da alpha.9'da tipli `AUDIT_INTEGRITY` verir (yeni kayıt yazımı etkilenmez). Kurtarma: T2 build'ine ileri dönmek; kayıtlar silinmez.
    - **Model önerili MCP ekleme** (owner 2026-10-07, T3 öncesi): model, araçla yeni bir MCP sunucusu eklemeyi *önerebilir*. Öneri, kim önerdi, komut veya adres, ortam değişkeni adları ve istenen araçlar gibi alanları içeren bir güven penceresi açar. Sunucu ancak insan onayıyla eklenir ve güvenilir sayılır. Bu, full-auto ve full-access dahil her modda geçerlidir. MCP sicili hard floor'da kalır; model onaysız sunucu ekleyemez, sırları göremez. Güven onayı araç iznini de üretir (aşağıda, Jev 8e908338).
    - **Deckent işlemleri model aracı** (owner 2026-10-07, T5): Deckent'in kendi işlemleri modelin yönetilen araçları olur. Kapsamda işler (Run), işçiler, onaylar ve ayarları okuma var. Her çağrı aynı tipli uygulama sözleşmesinden geçer ve principal, kapsam, policy ve audit taşır. Değiştiren işlemler mod ve policy'ye tabidir; onay vermek ve hard floor işlemleri model aracı olamaz.
    - **T3 kararları** (owner 2026-10-07; dördünde de Jev seçimi ≥0,94, yeterlilik eşiğin altında → owner):
      - **Config yazma yetkisi** (Jev f0214347 0,99 / 0,73): `/config` paneli tüm ayarları gösterir. Policy, principal'a o kapsamda (proje ya da genel) config değişikliği izni veriyorsa ayar yazılabilir. Kilitli ayarda kilit nedeni ve kaynak katman görünür. Rol bayrağı kullanılmaz; şirket kuralları policy ile katmanlanır. `secrets` bölümü yazılmaz.
      - **Onaylı config yazımı** (Jev 9181d2be 0,94 / 0,58): policy onay isterse, öncesi ve sonrası farkıyla bekleyen bir onay oluşur. Onay aynı onay penceresinde ve `/approvals` listesinde görünür. Onayda motor expect digest ve policy'yi yeniden kontrol eder, uygular ve audit'e yazar. Bugünkü `POLICY_APPROVAL_UNSUPPORTED` kalkar.
      - **MCP güven → izin (K1)** (Jev 8e908338 0,94 / 0,65): güven penceresi araçları ve kapsamı (proje ya da kullanıcı) gösterir. Onay, yalnız pinlenen araçlar için kapsamlı, geri alınabilir ve audit'li bir policy grant'i yazar. Bu grant onaylayanın kendi yetkisi içindedir. Pin kayması grant'i yeniden onaya kadar askıya alır; policy kilitli kapsamda kilit görünür.
      - **MCP varsayılan ortam (K4)** (Jev 68a10d1a 0,95 / 0,66): ekleme ve güven penceresinde ortam sunucu başına seçilir. Varsayılan, ağ erişimi ve ayrı HOME önbelleği olan yeni bir sandbox profilidir (npx/uvx için). `host` açık uyarıyla seçilebilir. HTTP sunucularda yerel ortam yoktur. Yeni profil kanıtlanana kadar iddia edilmez.
    - **Ürün kategorisi** (owner 2026-10-07; Jev 0bd6639e 0,77 / yeterlilik 0,61 → owner; önceki çağrı 73e0dded'de üç seçenek de reddedildi): Deckent'in kategorisi **Agent Control & Execution Plane** olur.
      - Tek satır: "İnsan ve AI ajanlarının her eylemi sizin altyapınızda yetkilendirilir, yalıtılır, çalıştırılır ve kanıtlanır."
      - İmge: kule ile pist bir arada; izin veren de işi yürüten de aynı ürün.
      - Alt tanıtım etiketleri (owner 2026-10-07): "policy-driven agent runtime", "governed execution", "self-hosted agent control plane". Kategori adının yerine değil, yanında kullanılır.
      - Gerekçe: pazar 2026'da "agent control plane" terimini tanıyor (CSA, Gartner pazarları), ama kontrol düzlemleri başka yerde çalışan ajanları yönetir; Deckent yürütmeyi ve yalıtımı da sahiplenir. Microsoft "Agent OS" adını bir policy motoru bileşenine verdi.
      - "Agent OS" önceki ad olarak anılır. Analiz: `proof/PRODUCT-DEFINITION-ISOLATION-2026-10-07/product-definition.md`.
    - **Firecracker** (owner 2026-10-07): yeni yalıtım katmanı olarak PLAN'a alındı (FIRECRACKER-REALM); gVisor şimdilik dışarıda. Yapı kararı ölçümden sonra (Jev 638c53b9: kendi TS API istemcisi + jailer + blok imaj + write set 0,95 / 0,60).
    - **MCP yetki ve davranış kararları** (owner 2026-10-07, T3 L1 sonrası; hepsinde Jev yeterliliği eşiğin altında → owner):
      - **Güven → izin yetki kaynağı** (Jev 04f75210 0,99 / 0,70): policy'ye sunucu adıyla tanımlanan `mcp-server` yetki türü eklenir. Bu yetki sunucunun pinlenmiş araçlarını kapsar. İlk kurulum şablonu v5'te kurulum sahibi bu yetkiye sahiptir ve devredebilir. Güven onayı sunucu başına grant'i I2 devretme sınırı içinde yazar; şirketler daraltabilir. Tek yetki kaynağı ve I2 korunur.
      - **Grant etkisi** (Jev 71eeb4ab 0,85 / 0,66): `require-approval` + `modeEligible`. Standart her çağrıda sorar, tam otomatik indirir (MODES-3), tam erişim çalıştırır.
      - **HTTP kuralı** (Jev 20fec15a 0,96 / 0,59): uzak sunucular yalnız https; düz http yalnız loopback. `$DECK:` başlıkları ağa asla şifresiz çıkmaz.
      - **Öneri aracı** (Jev d3d1817d 0,73 / 0,54): ilk kurulum şablonu v5 `propose_mcp_server`'ı verir. Öneri her modda insan penceresi açar ve sır taşımaz.
      - **Öneride sır yok** (Jev 30efcb91 1,00 / 0,72, güvenlik bulgusu): model önerisi sır ya da ortam referansı ve env/header değeri taşıyamaz. Sırları insan `/mcp` akışında bağlar.
    - **Terminal testi kararları** (owner 2026-10-07, alpha.10 terminal testinden sonra; analiz: `proof/TERMINAL-TEST-ANALYSIS-2026-10-07/analysis.md`):
      - **Tam otomatikte kabukla silme** (Jev 93a09258: 'her silme sorsun' 0,94 / yeterlilik 0,56 → owner, Jev'in aksine): bugünkü gibi kalır. Sandbox içindeki sıradan `rm` kartsız çalışır ve write set ile uygulanır; yalnız yıkıcı tablo (`rm -r/-f` vb.) sorar. SHELL-AUTONOMY (2026-09-28) korunur.
      - **Korunan yollar** (Jev c21ab011: kart seçeneği 0,73 / 0,52 → owner, lead'in yeniden ifadesi owner onayıyla):
        - Öz-kaynak zemini genelleşir: korunan yollar policy'de kapsamlı bir kural olur (şirket > proje > kişi). Deckent'in kendi kaynağı bu kuralın varsayılan bir örneğidir. Kişi ve kurumlar kendi projelerinde korunan yol tanımlayabilir.
        - Standart ve tam otomatikte korunan yola yazma, düzenleme aracında da kabukta da onay ister. Kabuk için onay o çağrıda yolu yazılabilir yapar.
        - Tam erişimde yetki varsa açıktır; dogfooding yapılabilir (bugün de öyle).
        - Tasarım ve karar noktaları Jev ile hazırlanır (PLAN PROTECTED-PATHS).
      - **Shift+Tab ile tam erişim** (Jev 1d62f823: 'girerken onay' 0,94 / 0,58 → owner, Jev'in aksine): yalnız daha belirgin gösterge. Döngü aynı kalır, fazladan tuş yok. Testte iki kez tam otomatik aşılıp tam erişime düşüldü (19:17–19:21).
    - **K1 seçenek A** (owner 2026-10-07, Jev 3e7c5b38; T3 entegrasyon karar noktası): ilk kurulum şablonu v5'te kurulum sahibine kendi kapsamında `operation/execute policy.administer` ve `approval inspect/decide` verilir; her administer değişikliği yine kart + audit + I2 zincirinden geçer. Mevcut kurulumlar `deckent init policy --scope <id> --upgrade` ile önizleyip uygular (elle eklenmiş kurallar korunur, hiçbir şey silinmez, ikinci çalıştırma değiştirmez).
    - **T3 geri dönüş notları (alpha.11 → alpha.10)** (lead 2026-10-07, `wave/tui-3` entegrasyonu; MCP yetki kararlarının metni `fix/batch-2026-10-07c` dalında):
      - **Ledger v48** (config-change onayı): alpha.10 v48 ledger'ı bütün olarak tipli `ATTEMPT_STORE_VERSION` ile reddeder; servis ve okuyucular açılmaz, kayıt silinmez. Göç öncesi v47 yedeği otomatik alınır ama ona dönmek sonra yazılanları kaybettirir. Kurtarma: T3 build'ine ileri dönmek.
      - **Audit ve policy:** `approvalId` taşıyan config yazım kaydı alpha.10'da `AUDIT_INTEGRITY` verir (onaysız yazımların kaydı değişmedi). `approvalAssurance` içinde `subject: config-change` olan policy alpha.10'da okunamaz. `mcp-server` kuralları (güven grant'i, şablon v5) geçerli v2 kurallarıdır ve okunur, ama alpha.10 MCP çağrısına `agent-tool` tel adıyla karar verdiği için onlarla çağrı izni vermez. alpha.10 doctor'u `first-run-template-v5` revizyonunu tanımaz (yetki etkilenmez). `init policy --upgrade` ile eklenen v5 kuralları (`first-run-mcp-*`, `first-run-policy-administer`, `first-run-approvals`) geçerli v2 kurallarıdır ve alpha.10'da okunur; alpha.10'da `mcp-server` kuralları MCP çağrısına izin vermez, `policy.administer` ve onay kuralları ise alpha.10'da da geçerlidir. Geri almak için arşivdeki önceki belge ya da `deckent policy upgrade --template v5 --rollback` (I2 izin verdiği sürece).
      - **MCP sicili:** `type: http` ya da `realm: sandbox-net` içeren kayıt alpha.10'da `invalid-entry` görünür (kapalı başarısızlık). Realm yazmayan kayıtların güven digest'i değişti: yükseltmede bir kez yeniden onay; geri dönüşte "changed" görünür ve yine sorar. `mcp.maxServers` config'e elle yazılırsa alpha.10'un katı şeması yapılandırmayı reddeder. `integrations/mcp-home/` klasörleri kalır; öneriyle eklenen sunucular sırsızdır.
      - **Protokol v22:** alpha.10 terminali (v21) v22 servisiyle yalnız tanıma/durdurma yapar (yaşam döngüsü penceresi [22,21]); v21 görünümünde config-change kayıtları gizlidir.
      - **L6:** `agent_turn_tool_calls` satırlarındaki isteğe bağlı `diagnostic` alanı alpha.10'u etkilemez (okuma yolu satır sayar). `*_IDENTITY_MASKED` kodları alpha.10'da bilinmeyen kod olarak görünür.

## Owner kararı — 2026-10-08
- **Policy yükseltmesi, elle yazılmış policy** (Jev b6dba079 `installer_named_person_upgrade` 0,99/0,76, lead): şablondan kurulmamış bir politika olağan şablon yükseltmesini reddedebilir; `deckent init policy --upgrade --person <issuer>/<subject>` yalnız eksik v5 kurallarını ekler. Owner açık noktaları (Jev iki tur eşik altı → owner): (a) arşivle iner, mühürlü audit ayrı kart INSTALLER-POLICY-AUDIT (1a1d6d0a 0,83/0,64); (b) `all` izin kuralı kapsama sayılır (cd738345 0,79/0,59); (c) şablonda `--person` okuma kuralındaki kişiyle eşleşir, OS kimliği ayrıca aranmaz (3a46ebcb 0,94/0,56).
- **İzleme penceresi** (Jev 901e9761 iki tur 0,41/0,61 → owner): odak almayan çerçeve kartı; klavye sohbette, bir tuşla çerçeveye geçilir, onaylar önce odak alır.
- **`/tasks` satır içi** (Jev 047b44db 0,98/0,75, lead): Enter = döküm, `x` = o Run için mevcut `/cancel` onay penceresi; işçi düzeyinde durdurma yok.
- **MCP yönlendirmesi** (Jev f46c2279 1,00/0,77, lead; owner sorusu): aynı origin 307/308 takip, diğerleri hedefi adlandıran retle (MCP-REDIRECT).
- **DOGFOOD:** S1 tamamlanana kadar bekler (owner 2026-10-08).
- **T4 sırası** (Jev 2a7022ea iki tur 0,95/0,64 → owner): T4 anahtar koruma dilimleriyle yan yana; mevcut anahtar deposu portuna yazılır, dilim 1'den sonra iner; SECRET-CONTINUITY ile MODEL-SWITCH'in model-invocation kısmı birlikte. Lead'in Jev'siz önerisinin yerine geçer.
- **`/model` kapsamı** (Jev a172b1ad iki tur 0,97/0,63 → owner): seçim oturuma; seçicide "varsayılan da yap" kullanıcı katmanını `/config` yönetilen yolundan yazar.
- **Haiku 5.5** (owner): `claude-haiku-5-5` katalogdaki modeldir. Fiyat kaydı istem uzunluğu kademeli (Jev 2fc550db 0,96/0,79, lead). N1 kanal kaydı kayıtla güncel biçime geçer (Jev 86370454 iki tur 0,89/0,72 → owner). Haiku 4.5'in 2026-10-15 kesimi owner'ın 10-02 kararı olarak kalır.
- **Slash pencereleri ve yalnız seçimle ayar** (owner yönergesi; her biri Jev iki tur eşik altı → owner): slash çıktıları her zaman kendi penceresinde, model çıktısıyla karışmaz; sayılar hazır değer + ok tuşu (Jev 2335c69d); serbest metin türet/seç, elle giriş yalnız maskeli sır ve yeni dış adres/host (e8fe1d18); yapılı belgeler kayıt düzenleyici + yönetilen içe aktarma (e81f7bc7); `/clear` doğrudan temizler, `/exit` doğrudan çıkar, bilgi veren yüzeyler ayrı ve okunaklı pencere (renk, kalın, ölçek, vurgu; SHA anahtarları öne çıkmaz) (66217c41). Codex işçileri gpt-6.1-sol high; paralel hat sınırı genişletilebilir.
- **T4 açık noktaları:** kullanıcı varsayılan modeli yeni `terminal.defaultModel` (Jev d84b248d 0,98/0,75, lead); sağlayıcı bağlama tek yönetilen işlem `models connect` (Jev 96303af3 iki tur 0,99/0,74 → owner).
- **Anahtar deposu seçimi** (yan oturum araştırması; Jev a0284b73 1,00/0,82 + owner): `secrets.store` config değil, anahtar taşıma işlemi: kopyala → doğrula → eskiyi sil → seçimi yayımla; daha zayıf depoya geçiş açık onay; audit `secret-change`; config motorunun `secrets` reddi kalır. Yeni kurulumlarda şifreli depo varsayılanı (SECRET-DEFAULT, Jev 60bdc5e6 0,93/0,67 + owner).
- **Model eşitleme** (owner): bakım ekibinin etkin model yapılandırması özel kayıttadır.
- **Slash entegrasyonu** (her biri Jev iki tur eşik altı → owner): argümanlı slash komutu penceresini açar, pencerenin durum satırında bir kez "terminalde argüman kullanılmaz" notu (Jev b1e8286f); açılışta süren iş varsa tek sistem satırı (59f75361); `/clear` ekranı ve terminal kaydırma geçmişini siler (ED 2 + ED 3; NO_COLOR'da da; TERM=dumb ve TTY olmayanda dizi yok), kayıtlı geçmiş `/resume` için kalır (owner doğrudan).
- **Çoklu sağlayıcı anahtarı** (Jev da5312fb 0,99/0,75, lead): sağlayıcı kaydında OpenAI, DeepSeek, Z.ai GLM satırları kendi anahtar adlarıyla; genel OpenAI-uyumlu satır host'tan türeyen ad (T4-B).
- **Hedefler** (owner): Aşama 1 native terminalde 5 sağlayıcı (Anthropic, OpenAI, OpenRouter, DeepSeek, GLM) API anahtarıyla; Aşama 2 terminal başarılı olunca worker/Brain/Auditor, abonelik önce/API yedek, maliyet sınırı takılmadan, prompt, skill + persona öğrenme döngüleri, değerlendirme. "Doğru işe doğru efor, doğru maliyet; sorunsuz evrimleşen Deckent."
- **SECRET-SWITCH-ENV-GUARD** (owner onayı, yan oturum aktardı): env deposundan geçişte çözülemeyecek `$DECK:` referansları listelenir ve onay istenir.


## Owner kararları — 2026-10-08 (API anahtarları)
Kaynak: dış `proof/DECKENT-API-KEYS-2026-10-08/analysis.md` (yan oturum deckent-next-1b).
- **Kapsam:** tüm sağlayıcıların API anahtarları. Şirket Console'unda Deckent çalışma ortamı açıldı; şimdilik yalnız terminal anahtarı.
- **Worker'a anahtar gitmez** (sert kural); worker erişimi ileride egress gateway'in kısa ömürlü token'ıyla.
- **Saklama:** diskte şifreli, açılışta parola yok (Jev 814be8aa 0,95/0,77); `ANTHROPIC_API_KEY` adı, shell profili, `.env`, `.deck` yasak.
- **Son kullanma tarihi girdirilmez:** 401/403/limit tipli durum + şeffaf mesaj; Admin anahtarı tutulmaz; limit yönetimi kullanıcıda.
- **Bitwarden/1Password/Vault zorunlu değil;** varsa yardımcı komut adaptörüyle (SECRET-HELPER). OS anahtarlığı ve WIF ayrıntılı araştırmayla.
- **Süreklilik (SECRET-CONTINUITY):** tanımlı zincirde görünür ve audit'li otomatik geçiş; tanımsız sağlayıcı/model asla (Jev a47afcc5 0,99/0,66 → owner onayı).
- **İzolasyon katmanları:** Claude Code kapatılmaz, sandbox'a alınmaz; katı kurulum Deckent içinde (ayrı OS kullanıcısı / OS keychain);
  kurulum ayarlarında şeffaflık notu ve katı kurulum belgesi (Jev e0fc3229 0,94/0,66 → owner). Native Windows ilk dilimde yok (şeffaflık notu).

## Owner kararları — 2026-10-08 (anahtar deposu geçişi)
Kaynak: dış `proof/DECKENT-API-KEYS-2026-10-08/analysis.md`.
- **Varsayılan depo:** yeni kurulumlarda Linux/WSL/macOS şifreli depo (bugün `init policy --apply` yolunda; Docker'lı `init apply` yolu henüz değil); native Windows ortam değişkeni (OS anahtarlığına kadar); mevcut
  kurulumlar sessizce değişmez, doctor yalnız önerir (Jev 60bdc5e6 0,93/0,67 → owner).
- **Depo seçimi secret verisidir (B):** tek yönetilen işlem `deckent secret store` — kopyala, doğrula, seçimi yayımla, eskiyi sil; daha zayıf
  depoya geçiş açık onay ister; audit `secret-store-switch`; config motorunun secrets reddi kalır (Jev a0284b73 1,00/0,82 → owner).
  Sıra çökme güvenliği için yayımla → sil (owner'ın yazdığı sırada sil → yayımla çökmede anahtarları erişilemez bırakırdı).
- **Yetki:** yeni `secret`/`switch` eylemi, first-run şablonu v6, `init policy --upgrade` listesine tek kural (Jev 47dbd9a9 0,89/0,68 → owner).
- **Kurulum kaydı:** ilk kurulumda ledger yok; aynı işlem 0 kayıtla, yeni policy ile yetkili, kaydı komut sonucunda; sonraki geçişler
  ledger'da (Jev 0950f08e 0,83/0,66 → owner).
- **Yüzey kuralı:** ayarlar elle yazılmaz, seçilir; elle giriş yalnız maskeli sır ve yeni dış URL/host. Depo, kayıtlı depolardan seçilir.

## Owner kararları — 2026-10-08 (harcama kesinleştirme, fiyat, sağlayıcılar, beta)
Ayrıntı ve kanıt ilgili PLAN satırlarında (iş kimliği) ve ARCHITECTURE "Spend settlement" bölümünde; bu bölüm yalnız dizin.
- **SPEND-SETTLEMENT / STAGE1** (alpha.16, PR #47/#48): `measured-tariff` yalnız son olayın kendi kullanımından kesinleşir; fiyatı doğrulanmamış uzak model reddedilir ve kilitlenir; ilk bütçe `models create-budget` / `/model` bütçe penceresi (Jev 459611ed).
- **PRICING** (alpha.17, PR #49): DeepSeek peak oranı `upper-bound` etiketiyle ve bir kez azaltılabilir şekilde; OpenAI kademeleri; Z.ai küresel satırlar, Zhipu Çin CNY nedeniyle kilitli.
- **OPENROUTER-TERMINAL** (Jev 7e0348c4 `c_now_b_after_spend` 0,96/0,76, K6): T4-B OpenRouter'ı yalnız anahtarla indirir; model eylemi sonraki dilim. **LLMTR:** yerel pazar sağlayıcısı, hedef haftaya (owner). **DECKENT-MD:** satıcıdan bağımsız proje talimat dosyası, CLAUDE.md okunmaz (Jev 6d5c040d 0,97/0,72 → owner).
- **PROVIDER-SPEND-LIMITS** (Jev 8884c07b 0,99/0,80): A sağlayıcı/anahtar/ortam başına Deckent bütçeleri + B normal anahtarla okunan bakiye/limit; C (yönetici anahtarı gerektiren sınırlar) ayrı karar. **INSTALLER-POLICY-AUDIT** ayrı kart (Jev 1a1d6d0a 0,83/0,64 → owner). **CONFIG-RECORD-EDITORS** (owner).
- **BETA-LAUNCH:** sürüm pazar 2026-10-11'de alfadan betaya geçer; 2026-10-12'den itibaren tanıtım ve dış katkı (owner).

## Owner kararları — 2026-10-11 (beta etiketi, Astra kapsamı ve sürüm yönetimi)
Ayrıntı ilgili PLAN satırlarında (BETA-LAUNCH) ve [CHANGELOG-alpha.md](../../../CHANGELOG-alpha.md) alpha.28 satırında.
- **BETA-LAUNCH:** Batch G 1.0.0-alpha.28 olarak iner; 1.0.0-beta.1 M5 bağlama dalgası (D1 kayıt/ekran bağlama, D2 N1 devir kanıtı, K10 gerçek kilit, ilk uçtan uca test-ERP süreci) inince verilir. Bu karar 2026-10-11 beta tarihinin yerine geçer. Tanıtım ve dış katkı tarihi beta inince yeniden sorulur.
- **ASTRA-KAPSAMI:** alpha.25, alpha.26 ve alpha.27 için iniş sonrası inceleme; Batch G için inişten önce inceleme (inişi durdurmaz); eski iki istek iptal.
- **Sürüm geçişi:** bakım ekibinin kurulumları için geçiş ve kurtarma yordamı özel kayıttadır. Yükseltmeden sonra kurulumun sağlığını doğrulayın. Önceki sürüme dönüşte uyumlu veriyi kullanın.

## Owner kararları — 2026-10-11 (M5 Brain/Auditor/Nervous tasarımı, K-F kayıt modeli, bağlama dalgası)
Kaynak: dış `proof/M5-BRAIN-DESIGN-2026-10-11/OWNER-DECISIONS.md`, `proof/M5-BIND-2026-10-11/KF-OWNER-ANSWERS.md`, `LEAD-DECISIONS.md`. Hepsi kabul edilen hedef; uygulama bekliyor (PLAN: M5-D5/D6/D7, M5-RECORD, M5-AGENT-TYPES, M5-AGENT-DEF; ARCHITECTURE "M5 design").
- **K-A Brain kapsamı:** düşük risk kalıcı kabul; Brain yalnız plan önerir, owner'ın kalıcı kabulüyle düşük riskli WorkClass önerileri deterministik kapıdan doğrudan geçer, diğerleri sorar; Brain yetki vermez (Jev 0,76/0,69).
- **K-B Nervous kalıcı onaylı bakım:** tekrarsız küçük liste (Run duraklatma, sonlanma kanıtıyla ölü slot bırakma, servis bileşeni yeniden başlatma); yeni Attempt asla otomatik değil, K4 a (Jev 0,97/0,70).
- **K-C Ölümsüz agent:** owner kendi tasarımını verdi ve ayrıca detaylandıracak: nöbetçi (event-action, 24 saat canlı, eşik kural + persona ile, LLM'siz algılama) ve rutin (zamanlanmış, deterministik "değişim yok") agent; tetiklemesiz yönetim. Detay gelene kadar kod yok (Jev 0,47/0,44 eşit).
- **K-D Hafıza başlangıcı:** yeni dergi + legacy kayıtlar bir kez, yalnız aday ders olarak, incelemeyle (Jev 0,87/0,60).
- **K-E Sağlayıcı uyum sırası:** önce dışa aktarma, sonra içe aktarma, Managed Agents en son; içe aktarma yetki vermez; Agent Builder hedeflenmez (Jev 0,64/0,63).
- **K-F S1 deterministik:** aynı kayıtlı girdi aynı karar ve değiştirilemez dayanak; iki katmanlı kayıt (senkron ince karar defteri etkiden önce mühürlü + asenkron ayrıntılı iz deposu); iz yazımı işi durdurmaz, karar kaydı yazılamazsa etki yok; model kalitesi kritik yol dışında ölçülür.
- **K-F S2 denetçi sorusu:** kapı yeniden yapılabilir (reperformance) ve model katkısı incelenebilir (inspection); model tek başına karar vermez; Core'da denetim paketi dışa aktarma.
- **K-F S3 akıl yürütme:** görünür akıl yürütmenin tamamı iz deposunda; sır maskeleme, müşteri altyapısında, ayrı okuma izni, registry saklama, deckent-core-1 eğitimi ayrı izin (varsayılan hayır). "Araç sonuçları yalnız özet" kararı (Jev 9df04efb) değişti.
- **K-F S4 bozulmuş mod:** kayıt yazılamazsa algılama sürer, kararlar ekleme-yalnız spool'a, düzeltici etki yok; dönüşte sırayla deftere ve kapıdan yeniden; spool da yazılamazsa agent durur ve boşluk işaretlenir; mühürsüz etki yok.
- **K-F S5 "değişim yok":** aralık kaydı (başlangıç, son tur, sayı, zincir özeti) + hash zinciri; atlanan tur "tur atlandı" kaydı; "değişim yok" ile "kontrol yapılamadı" karışmaz.
- **K-F S6 saklama:** üç katman (Core sürümlü varsayılan, yönetici ayarı, uyum profili sınırları); legal hold (A8) üstte; karar defteri otomatik silinmez; AI Act md.19 altı ay profili zorunlu değil; hukuki teyit gerekir.
- **K-F S7 sağlayıcı kaydı:** hakikat Deckent defteri ve iz deposu; sağlayıcı kaydı yalnız bağımsız tanık (harcama uzlaştırması, "sağlayıcıda var bizde yok" alarmı); varsayılan iz gönderimi kapalı.
- **K-F S8 önce ölçüm:** yön ölçümden bağımsız seçildi; ölçüm yalnız saklama varsayılanı, heartbeat aralığı, spool sınırı ve kritik yol p99 hedefini belirler; ölçülmemiş sayı varsayılan olmaz.
- **K-F S9 iş sınıfı alanları:** risk sınıfı, kalıcı kabul uygunluğu, iz derinliği, akıl yürütme ve araç sonucu kaydı, hassas veri sınıfı, saklama profili, canlı değerlendirme örneklemesi, eğitim izni (varsayılan hayır); risk sınıfını yalnız yetkili yönetici/uyum profili belirler; sınıfsız iş orta risk, tam iz, kalıcı kabul yok.
- **DEC-2 custody disposition (owner):** Run/Task kaydında sürümlü custody disposition; Attempt receipt fence yeniden kullanılır; tek D1 göç hattında; K10 S3 D1 indikten sonra (Jev 0,83/0,52 eşik altı → owner).
- **DEC-5 etki ↔ görev kabulü (owner):** kriter parametresiyle; iş-nötr operasyon-kanıtı değerlendiricisi, göç yok (Jev 0,96/0,65 yeterlilik eşik altı → owner).
- **DEC-1 kanıt türü (lead (Jev)):** çekirdek kapalı küme + kayıtlı `ext:` ad alanı, bilinmeyen tür fail-closed; D1 hattı A ile başladı, C ikinci turda (Jev 0,99/0,68).
- **DEC-4 v1/v2 yazma politikası (lead (Jev)):** yeni config yazımı v2 kullanır, v1 yalnız okunur (düşük risk).

## Owner kararları — 2026-10-11 (bağlama dalgası inişi)
Kaynak: dış `proof/M5-BIND-2026-10-11/LEAD-DECISIONS.md` (tur 2 karar 9, ERP kanıtı tek kullanım), commit `aea01903`. Uygulama: alpha.29 adayı (`wave/m5-bind`).
- **ERP kanıtı tek kullanımı: "aynı Run".** Kesinleşmiş bir işlem aynı Run'ın birden çok görevinin kabul kanıtı olabilir; başka bir Run'ın kullanması tipli retle (`OPERATION_EVIDENCE_OTHER_RUN`) reddedilir. Zaman (işlem görevin Attempt'i başladıktan sonra kesinleşmiş) ve yetki (Run kabul principal'ı ya da yürüten principal) kuralları aynen kalır; dört göz onayı ayrı makbuzda tutulur, karşılaştırmaya girmez.
- **Paket bütçesi geçici yükseltme:** adapters 28000, composition 7200 (önceki 26300/6700). Bölünme kararı beta sonrasına bırakıldı (PLAN: PACKAGE-SPLIT).
- **Sürüm sırası:** bağlama dalgası `1.0.0-alpha.29` olarak iner; küçük, yalnız sürüm ve doküman `1.0.0-beta.1` N1 devir ve test-ERP kanıtları canlıda gözlenince gelir. Bu, BETA-LAUNCH'taki "beta etiketi dalga inince" ifadesinin yerine geçer.
- **Manuel slot bırakma:** beta'da yalnız kanıtla (fence + sonlanma kanıtı); kanıtsızda `hold-manual`, yeni komut yok (tur 2 karar 9).


<a id="review-before-landing-2026-10-11"></a>
## Owner kararları — 2026-10-11–15 (PLAN uzlaşması eki)

Bu ek önceki tarihlerdeki eksik kararları kaynağıyla tamamlar. Aynı günün sonraki owner amendment'ı önceki seçimi daraltır; H4, L-C, Y3/Y4, OG6/OG7 ve tanıtım sırası buna göre okunur. Kararlar uygulanmış sayılmaz; kalan iş [yol haritasında](../plan/roadmap-2026-10-15.md). 10-11 K-A–K-F/DEC-2/DEC-5 ve bağlama kararları yukarıda zaten kayıtlı olduğundan tekrarlanmadı.

### 2026-10-11

- **DEV8:** Her dalga/günlük paket main'e inmeden bir bağımsız inceleme PASS alır; küçük işler ayrı incelemeye gitmez. Eski sonradan-review yorumu geçersizdir. Kaynak: özel oturum kaydı (`feedback-review-before-landing-2026-10-11`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **PROD1:** Ürün hem yönetir hem yürütür; ürün tanımı değişmez. Öncelik CI → saat → kendi terminalinden iş → okunaklı hızlı monitor → tek yetki tabanı. Kaynak: özel oturum kaydı (`project-product-definition-2026-10-11`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#musteri).
- **PROD2:** İki gerçek yolculuk: kod işi ve test-ERP süreci; kriter iş öncesi, kabul başına insan müdahalesi ve ilk sonuç süresi ölçülür. Kaynak: özel oturum kaydı (`project-product-definition-2026-10-11`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#musteri).
- **PROD3:** Desktop cancelled/incomplete/failed ve unknown/OFF ayrımını korur, başlangıç sağlık değeri varsayılan başarı olmaz. Kaynak: özel oturum kaydı (`project-product-definition-2026-10-11`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#musteri).
- **PROD4:** Üç kirli worktree WIP patch olarak korunur; owner silme talimatı olmadan kaldırılmaz. Kaynak: özel oturum kaydı (`project-product-definition-2026-10-11`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#musteri).
- **DOG-CONT:** Dogfood, geliştirme şeritleriyle paralel ve sürekli; elde taşınan patch tam dogfood kanıtı değil. Her iniş sonrası approve→candidate→verify→adopt tam zinciri ayrı raporlanır. Kaynak: özel oturum kaydı (`feedback-dogfood-continuous`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **REPORT:** Owner raporu kod adı yerine hangi sorunu çözdüğünü ve ne yapılabildiğini sade Türkçe anlatır; lead izler, test yeşili kabul değildir. Kaynak: özel oturum kaydı (`feedback-human-work-descriptions`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).

### 2026-10-12

- **BUD4:** Abonelik/yerel iş hiçbir parasal bütçe kapısıyla engellenmez; API Run toplam harcama tavanı yürütme boyunca tasarlanır ve owner'a sunulur. Kaynak: özel oturum kaydı (`project-budget-subscription-vs-api-2026-10-12`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#butce).
- **MEAS1:** Karşılaştırma pilotu yalnız N1 dogfood abonelik + yerel modellerle; API, müşteri verisi ve canlı kurulum yok; profil değişimi ayrı karardır. Kaynak: özel oturum kaydı (`project-comparison-pilot-2026-10-12`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#olcum).
- **RETRY:** Görev düzelt-yeniden-dene yapısı ileride owner tasarımına gelir; bugün otomatik retry yok, legacy üç-tekrar sınırı kopyalanmaz. Kaynak: özel oturum kaydı (`project-fix-retry-revisit-2026-10-12`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#m5).

### 2026-10-13

- **RUN1:** Policy yükseltmesi önce önizlenir ve kurulumu yöneten yetkili kişi kendi terminalinde uygular. Kurulum aracı I2 yetki sınırına tabidir. Bakım ekibinin görev dağılımı özel kayıttadır. Kaynak: özel oturum kaydı (`project-run-ready-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **RUN2:** run/create allow; kart registry kapısından. Havuz izni yalnız owner/ids all; hold/resume/set-capacity verilmez. Kaynak: özel oturum kaydı (`project-run-ready-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **RUN3:** Geçiş, kurtarma veya yapılandırma sonrası yeniden başlatma için kurulumun boşta olduğu doğrulanır ve sağlık denetimi yapılır. Bir ret başka bir yolla aşılamaz. Kaynak: özel oturum kaydı (`project-run-ready-decisions-2026-10-13`). Bakım ekibinin kendi kurulumuna ait geçiş adımları özel kayıtta tutulur.
- **RUN4:** İlk kurulumda execution/admission/şablon/pool yönetilen ürün komutlarıyla, owner önizleme sonrası; worker kopyada patch üretir, otomatik repo yazmaz. Kaynak: özel oturum kaydı (`project-run-ready-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **Q1:** Kurucu admin + eksik hücreler için ayrı kartlı kurtarma/genişletme; I2 korunur, admin bypass yok. Kaynak: özel oturum kaydı (`project-policy-module-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#politika).
- **Q2:** Yetki yönetimi ile kullanımı ayrı; yetki verme kullanma izni sayılmaz, dört göz/SoD aynı genel sınırı kullanır. Kaynak: özel oturum kaydı (`project-policy-module-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#politika).
- **Q3:** Çok makine merkez Enterprise; Core yerel yönetim + imzalı paket dışa/içe aktarımı. Kaynak: özel oturum kaydı (`project-policy-module-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#politika).
- **Q4:** Offline süre dolunca yeni korunan işlemler kapanır; düşük risk süreli lease ancak K1 risk seçici sonrası. Kaynak: özel oturum kaydı (`project-policy-module-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#politika).
- **Q5:** Policy paketi azaltımı otomatik, genişletimi hedefte yerel admin kartı. Kaynak: özel oturum kaydı (`project-policy-module-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#politika).
- **Q6:** P0 → P1 → P2; iki gerçek principal ile admin devri ve kurucunun fiilen kaldırılması. Kaynak: özel oturum kaydı (`project-policy-module-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#politika).
- **Q7:** Eski terminal anahtar deposu kararı OG7 ile güncellendi: FIDO2 imzalı paket kartı şimdi; hesap ayrımı OG5 ölçümüyle, Enterprise KMS/HSM uzantısı ayrı. Kaynak: özel oturum kaydı (`project-policy-module-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#politika).
- **DEL1:** v11 named owner'a prepare/deliver/adopt/rollback ve work-target adopt; yalnız kayıtlı adoption hedefi, terminal y/N. Kaynak: özel oturum kaydı (`project-delivery-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **DEL2:** Deliver refs/deckent/deliveries ref'i yazar; dal/worktree etkisi kartta açık, insan y/N zorunlu. Kaynak: özel oturum kaydı (`project-delivery-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **DEL3:** Git biçimli engine teslim/benimseme sözleşmesi teslim dilimleri sonrası genelleşir; terminal sözcükleri adapter'dan. Kaynak: özel oturum kaydı (`project-delivery-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **DEL4:** Dar release-quota eylemi v11'e; hold/resume/set-capacity ayrı kalır. Kaynak: özel oturum kaydı (`project-delivery-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **DEL5:** Uzun CLI zinciri owner işi olmaz; terminalde tek pencere y/N ya da kabul edilmiş otomasyon kuralı. Kaynak: özel oturum kaydı (`project-delivery-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **ASS1:** Brain yalnız görev/WorkClass seçer; sistem sürümlü listeden model/effort atar; sonra M5-D4 agent/skill tier ve idempotent başarı defteri. Kaynak: özel oturum kaydı (`project-assignment-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **ASS2:** Modeli pasifleştirmek yönetilen katalog işlemidir; katalog kaydı güncel erişim/aktivasyon kanıtı değildir. Kaynak: özel oturum kaydı (`project-assignment-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **BRAIN1:** Brain frontier sınıfı; worker sınıfı Brain önerilmez. Qwen reasoning kapalı geçici, frontier API denemesi H5 tavanına bağlı. Kaynak: özel oturum kaydı (`project-brain-tier-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **BRAIN2:** Headless abonelik Brain zorunlu özellik; eski D6 ertelendi ifadesi aşılmıştır. Kaynak: özel oturum kaydı (`project-brain-tier-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **ROUTE1:** Sıfırlanma maxWaitMs içindeyse bekle, değilse kartta beyan edilmiş sonraki aday; 10-14 L-A/L-C daraltmaları geçerli. Kaynak: özel oturum kaydı (`project-routing-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#abonelik).
- **ROUTE2:** API tavanında park + owner sorusu; tavan otomatik yükselmez. Zayıf kota sinyali yalnız park eder, ücretliye ilerletmez. Kaynak: özel oturum kaydı (`project-routing-decisions-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#abonelik).
- **TEST1:** Önce M0 ölçüm/kapsama, sonra M1 değişmez ortak fixture, yalnız satır/dal kaybı olmayan kanıtlı gereksiz test azaltımı; güvenlik/negatifler korunur. Kaynak: özel oturum kaydı (`project-test-optimization-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#testler).
- **TEST2:** Golden yalnız sürümlü CLI/SDK/MCP sınırında; iç görünümler davranış iddiası, golden tek yenileme komutu. Kaynak: özel oturum kaydı (`project-test-optimization-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#testler).
- **TEST3:** M0-R2 ölçüm yetkisi açık; coverage araç/ağ engeli lead'de. Bu docs lane tam suite koşmaz. Kaynak: özel oturum kaydı (`project-test-optimization-2026-10-13`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#testler).

### 2026-10-14

- **A1:** Tohum effort yeniden ayarlanır; vendor default katalogdan, WorkClass yalnız sapma; Brain effort tipli ret, N1 önce/sonra ölçüm. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **A2:** Ayrı sürümlü model tier/rol registry; tier uygunluk, aktivasyon izin; Brain ikisini de ister. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **A3:** Qwen geçici Brain istisnası; ölçülmüş frontier Brain etkinleşince düşer. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **A4:** Agent/skill tier alanı şimdi boş açılır; defter kanıtıyla owner değerler, tier yetki vermez. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **A5:** Otomatik ilerleme yalnız beyan edilmiş aday listesinde kota sebebiyle; terfi owner onaylı, arızada yeni Attempt yok. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **A6:** Jev önerisi reddedildi: Core yerel modele zorlamaz; veriyi kullanıcı yönetir, hassas veri yönetimi Enterprise'da. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **A7:** Müşteride repository skill keşfi destekleyen CLI'da kapalı; Codex/Cursor açık izin + digest; dogfood açık. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **A8:** Standing admission yalnız small + kind bağlaması uyumu + N1 sınıf tutarlılığı ölçümü; teslim y/N sürer. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#atama).
- **H1:** Dogfood Claude Brain araçsız/MCP'siz bekçili host; kimlik kaynağı, boş cwd, env allowlist, retries=0; bwrap+gateway müşteriden önce. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **H2:** Üründe API-key Brain varsayılan; abonelik kişi başı izin ve önizleme, yazılı teyit sınırı görünür. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **H3:** Kısa registry penceresinde görünür/iptal edilebilir bekleme; değilse reset+adayla tipli ret, ücretli aday açık seçimle. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **H4:** İlk ayrılmış dizine taşıma kararı 10-14 Claude amendment ile aşılmıştır; yeni kimlik tasarımı seçilmedi, eski yol doğrulanmış ikameye kadar sürer. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **H5:** Bir defalık tavanlı Opus/Fable API Brain ölçümü; tavanı owner verir, sonra abonelik/yerel; bu kart ücretli çağrı yapmaz. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **H6:** Brain CLI güncel + her sürüm değişiminde ön kontrol; başarısız kanal kapanır, sessiz API ikamesi yok. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#headless).
- **O1:** Önce gölge teslim, insan y/N sürer; ölçüm + ayrı owner açışı sonrası yalnız dogfood+small+delivery ref otomasyonu, adopt/rollback hep y/N. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **O2:** Native Windows/macOS terminal tanığı native planla; o zamana dek WSL2/Linux teslimi, diğer platformda tipli güvenli ret. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **O3:** Durdur terminalden tek adım/onaysız/audit; açma policy.administer onaylı; devre kesici aynı hold'u kullanır. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **O4:** Core şemasında automatic/sürüm koşulu/telafi + engellemeyen uyarı; zorunluluk Enterprise D5. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **O5:** Şimdi adopt y/N + toplu pencere; sonra yalnız yeni kararla korumasız dogfood entegrasyon dalı; main asla otomatik değil. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **O6:** Açık small iş türü listesi kind binding'den; A8 N1 tutarlılık ölçümü sonrası etkin. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#teslim).
- **T3:** Paket bütünlük hızlandırma ölçüm gecesi sonrası, pay ≥ kurulum süresinin beşte biri ise; sınırlı paralel okuma, ön bayt bütçesi, metadata-only yok, güvenlik incelemesi. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#testler).
- **T4:** Test makbuzu gölgede; sıfır kaçırma+ağ kapalı hermetiklik+saat/dil/env anahtarı sonrası sınıf başı owner kararı; Docker/terminal hep koşar. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#testler).
- **K1:** /runs birleşik iş penceresi. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **K2:** Eski komutlar taşındı satırıyla göç; beta.1'de eski adlar kaldırılır. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **K3:** Argümansız /compact hemen; odak bir tuşla pencerede, ayarlardaki I-1 seçim kuralı delinmez. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **K4:** Satır içi x iptal kalır; mevcut onay yolu. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **K5:** Pencereler arka planda, tek tuşla odaksız kapatılır; karar tuşlarıyla karışmaz. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **K6:** /deliver teslim penceresi korunur. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **K7:** Komut birleşimi tek paket/tek iniş, terminal birleşimi ve protokol+/compact iki inceleme dilimi. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **K8:** /quit kaldırılır; plan modu Gelen kutusu/ayrı kart. Kaynak: `proof/ANALIZ-KOMUT-BIRLESTIRME-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#komutlar).
- **S1:** Varsayılan görünürlük+uyarı; hedef/WorkClass warn/serialize/exclusive config, ERP yazması dışlayıcı; Kanun 5 yorum notu ayrı yetkili belge işi. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **S2:** ERP raporu t0 etiketi + fark listesi; tolerans aşımında WorkClass profili karar verir. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **S3:** Yerel maskesiz; dış sağlayıcıya KVKK+şirket policy alanları maskeli; yöntem yalnız Enterprise tamamlandıktan sonra, Core yerel modele zorlanmaz. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **S4:** Birleştirilen hunk'lar yeni yama, yeniden onay. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **S5:** Hep-ya-da-hiç/kayıt-kayıt iş sınıfı katalog verisi; geri alınamazda atomiklik/telafi vaadi yok. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **S6:** Dispatch öncesi fail-closed sır kapısı öncelikli; deny paths+ortak redaction; geçmiş taraması ölçüm sonrası. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **S7:** Brain şimdi başkalarının işini görmez; örtüşme insan kartında, sonra profil açabilir. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **S8:** Kabul t0 itibarıyla kalır; sonraki okumada fark notu, sürekli izleme yok. Kaynak: `proof/CANLI-ESZAMANLILIK-ANALIZ-2026-10-14/RAPOR.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#eszamanlilik).
- **U1:** Şimdi tek reduce-motion /config ayarı; screen-reader modu beta sonrası ölçümle. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **U2:** İsteğe bağlı fullscreen yalnız elle ölçümden sonra. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **U3:** Terminal içinde tek durum kaynağı; desktop ortaklığı beta sonrası. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **U4:** Ink 8/kitty keyboard ancak platform matrisinden sonra. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **U5:** Lead PTY S1/S2/S4/S5/S9/S11 ve tmux S7; owner fiziksel S3/S6/S8/S10 WT+VS Code/SSH ve S12 native Windows. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **B1:** standart/full-auto AI yetki genişletmesi ayrı onay sınıfı/kart/yüzey/audit. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **B2:** Ayrı sandbox UID P2 ile tek mekanizma; Core varsayılan kapalı, Enterprise açabilir. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **B3:** Sonlanma kanıtlı ölü slot otomatik bırakılır; kanıtsız manuel hold, otomatik Attempt yok. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **L-A:** Kota tükenince varsayılan en çok beş saat bekle, sonra ASK; asla kota sebebiyle iptal etme. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **L-B:** Yüzde 90 üstü yeni büyük iş kartta şimdi/reset/beyanlı aday sorar. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **L-C:** Ücretli API geçişi = kartta beyan + kaydedilmiş kişisel tercih (varsayılan kapalı) + anlık bildirim. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **L-D:** Haftalık reset kişisel tercihe bağlı; tercih yoksa sor. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **L-E:** Codex limitleri app-server ile önce N1'de sürüm sabitli gölge ölçülür. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#terminal).
- **NB:** Her tur native çalışma bağlamı+locale+reasoning ayrımı; betimleyici bilgi yetki vermez; session_state aracı son 10-15 kararıyla beta sonrası. Kaynak: özel oturum kaydı (`project-next-package-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **TERM1:** Composer içerik altında, ekran dolunca alta sabit; açık pencerede etkileşim sürer; Ctrl+T şeridi/Enter Run penceresi. Kaynak: özel oturum kaydı (`project-next-package-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **TERM2:** Teslim terminal penceresi alpha.36'ya; kart ve günlük CI/PASS kapıları korunur (saklanan sürüm kanıtı). Kaynak: özel oturum kaydı (`project-next-package-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **TERM3:** Turda gelen kartın da önce Ctrl+O istemesi şimdilik kabul; iyileştirme Gelen kutusu. Kaynak: özel oturum kaydı (`project-next-package-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **SIWC1:** Her kişi kendi aboneliği/Brain/ajan sistemi; bir abonelik çok kişiye açılmaz; worker relay seçilmedi. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#siwc).
- **SIWC2:** Şimdilik yalnız Apache-2.0 Core; açık kaynak SIWC yolu için OpenAI başvurusu yok, Enterprise SSO ayrı gelecek. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#siwc).
- **SIWC3:** Arka plan kullanım onayı bağlantıda bir kez, açık/kayıtlı/geri alınabilir. Kaynak: `proof/KARAR-SETI-2026-10-14/README.md`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#siwc).
- **CL1:** Resmî claude -p kişinin girişiyle worker ve headless Brain olarak istenir; Deckent terminal abonelik sohbeti şu an desteklenmiyor. Kaynak: özel oturum kaydı (`project-claude-subscription-scope-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#claude).
- **CL2:** Deckent ~/.claude okumaz/ayrıştırmaz/kopyalamaz hedefi; kimlik standart yerde kalır, H4 dizin taşıması aşılmıştır. Kaynak: özel oturum kaydı (`project-claude-subscription-scope-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#claude).
- **CL3:** Owner a–d için Hiçbiri dedi, tasarımı kendisi analiz eder; bugünkü yol doğrulanmış yeni yol aynı dilimde inene kadar çalışır, Claude kesintisi yaratılmaz. Kaynak: özel oturum kaydı (`project-claude-subscription-scope-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#claude).
- **Y1:** Beklet/sürdür ve doğrulama-Run benimseme tuşları beta öncesi mevcut /runs,/deliver'da; kabul/ret Y3 kanalını izler. Kaynak: `proof/OWNER-SET4-2026-10-14/Y1-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **Y2:** SDK yalnız yönetilen policy/onay/audit/service yolu; yönetilen config yazımı önce, ham yazıcılar sonraki sürümlü SDK export'undan çıkar. Kaynak: `proof/OWNER-SET4-2026-10-14/Y2-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#yuzeyler).
- **M3:** operation list beta sonrası ilk ERP kartı; beta.1 README mevcut inspect --command-id sınırını açıklar. Kaynak: `proof/OWNER-SET4-2026-10-14/M3-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#musteri).
- **M4:** Doğrulanamayan ERP yazısı Core sürümlü insan beyanıyla ayrı terminal durumda kapanabilir; gerekçe+kanıt eki+kart zorunlu, kabul kanıtı değildir; UI beta sonrası. Kaynak: `proof/OWNER-SET4-2026-10-14/M4-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#musteri).
- **MG1:** PLAN Şimdi≤7/Sıradaki/Gelen kutusu; haftalık triyaj, yalnız güvenlik/canlı kırılması kuyruğu atlar. Kaynak: özel oturum kaydı (`project-management-model-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **MG2:** Beta öncesi yeni yüzey ancak owner açar; OG2/Y1 özel açışları geçerlidir. Kaynak: özel oturum kaydı (`project-management-model-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **MG3:** Katmanlar core(Deckent)/enterprise/custom; base/user kaldırılır, ürünleşmeden yeniden refaktör yok; tek bütün paket, katman başı sürüm yok. Kaynak: özel oturum kaydı (`project-management-model-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme). Superseded in part by [275](#owner-kararlari-2026-12-11-katmanlama) (2026-12-11).
- **MG4:** Günlük dalga + en çok tek olağan sürüm; lead hazırlayıp owner'a tek evet/hayır; hotfix de kapı ve owner sorusuyla. Kaynak: özel oturum kaydı (`project-management-model-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **CI1:** Sürüm PR'ı exact head Astra PASS + hosted CI yeşil; alpha.37 istisnası tek seferlik, alpha.38 sonrası kapı yeniden katı; kör rerun yok. Kaynak: özel oturum kaydı (`feedback-release-gate-hosted-ci-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **MCP1:** MCP her zaman AI aktörü; insan süreç adımları açık policy hücresiyle devredilir, os-user assurance insan kanıtı değildir; hold→resume aklaması kapanır. Kaynak: özel oturum kaydı (`project-mcp-is-ai-policy-delegation-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **BETA1:** Önce beta kapısı işleri → owner denemesi → beta; desktop+ajan organizasyonu geliştirmesi beta sonrası, ilk statik tıklanabilir tasarımlar önce hazırlanabilir. Kaynak: özel oturum kaydı (`project-beta-then-desktop-npm-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-sonrasi).
- **NPM:** Beta geçişinde npm dist-tag beta, kararlıda latest; yayın hazırlığı beta öncesi, paket adı/scope sahipliği teyidi ayrı. Kaynak: özel oturum kaydı (`project-beta-then-desktop-npm-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-sonrasi).
- **ORG:** Deckent içinden ajan/skill oluşturma/atama; uygun ajan yoksa oluşturma önerisi, bir tanım çok worker; başarı/teslim/araç/evrim görünürlüğü ve Enterprise policy. Kaynak: özel oturum kaydı (`project-beta-then-desktop-npm-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-sonrasi).
- **CLAUDE-85:** Claude beş saat kullanımı yüzde 85 altındayken kritik Opus/olağan Sonnet/basit Haiku worker mümkündür; yeni Claude worker yüzde 85'te durur, PTY/soket işi host'ta doğrulanır. Kaynak: özel oturum kaydı (`feedback-claude-workers-allowed-2026-10-14`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#gelistirme).
- **CLOCK-CONFIG:** terminal.shell.clockStepToleranceMs ayarı kalabilir; sürümlü config/registry değerleri, bu lane değer değiştirmez. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-14-set3`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).

### 2026-10-15

- **Y3:** Onay kanalı (önerilen). Betik/SDK/AI istek açar; insan /approvals'da karar verir; AI ancak policy izniyle ve ayrı karar-veren sınıfıyla kaydedilir. Kaynak: `proof/OWNER-SET5-2026-10-15/Y3-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **Y4:** Taban + doğrulayıcılar (önerilen, a+). Sürümlü kodda: AI kendi yetkisini genişletemez/kendine policy yazamaz, secret değeri okuyamaz, sert tabanı açamaz, güvence seviyelerini ve doğrulayıcı kayıtlarını değiştiremez; onaylar dahil gerisi sınıf başı varsayılan kapalı policy ile devredilebilir. Kaynak: `proof/OWNER-SET5-2026-10-15/Y4-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **OG1:** 2 FIDO2 anahtar, biri yedek (önerilen). Kaynak: `proof/OWNER-SET5-2026-10-15/OG1-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **OG2:** Yalnız D0–D3 beta öncesi (önerilen). Kaynak: `proof/OWNER-SET5-2026-10-15/OG2-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **OG3:** FIDO2 Core'da, telefon Enterprise'da (önerilen). Kaynak: `proof/OWNER-SET5-2026-10-15/OG3-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **OG4:** çekme tabanlı ayrı cihaz tanığı (önerilen). Kaynak: `proof/OWNER-SET5-2026-10-15/OG4-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **OG5:** Önce ölçüm kartı (önerilen), sonra interop dahil tam ayrım. Kaynak: `proof/OWNER-SET5-2026-10-15/OG5-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **OG6:** İsteğe bağlı (önerilen e yerine). Hiçbir sınıf varsayılan olarak dokunuş zorunlu değil; profil seçer. Kaynak: `proof/OWNER-SET5-2026-10-15/OG6-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **OG7:** FIDO2 imzalı policy paketi şimdi; ayrı yönetici hesabı OG5 ölçümüyle (önerilen). Q7 (10-13) kararı bu kadarıyla güncellenir. Kaynak: `proof/OWNER-SET5-2026-10-15/OG7-decision.json`. Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#guvence).
- **SESS:** session_state şimdilik kapalı; context block yeterli, beta sonrası template güncellemesiyle açılır. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-15-set5`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **S6-EX:** S6 varsayılan ret; exact-path/glob istisnasıyla kaldırılan her hit audit ve kartta görünür; fixture/.npmrc istisnası sessiz değil. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-15-set5`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **S6-HIST:** Worker tam git geçmişi korunur; depth-1 seçilmedi, geçmiş taraması ayrı sonraki kart. Kaynak: özel oturum kaydı (`project-owner-decisions-2026-10-15-set5`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-oncesi).
- **DIR1:** Karar verilen hiçbir iş plansız kalmaz; yeni araştırma konusu yok, karara bağlanan işleri uygula. Kaynak: özel oturum kaydı (`project-beta-dogfood-promotion-2026-10-15`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-sonrasi).
- **DIR2:** Beta ağırlıkla dogfood; tanıtım ancak hızlı/güçlü kabul edilebilir desktop uygulamasıyla, eski dış katkı takvimi aşılmıştır. Kaynak: özel oturum kaydı (`project-beta-dogfood-promotion-2026-10-15`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-sonrasi).
- **DIR3:** SIWC indirilmeli: N1 OAuth dalı + Astra notları, sonra ortak N2-0 billing ekseni; bu docs lane indirmez. Kaynak: özel oturum kaydı (`project-beta-dogfood-promotion-2026-10-15`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-sonrasi).
- **DIR4:** Codex ağırlıklı worker; PTY/soket host doğrulaması lead'de, lane sonucu bağımsız veya canlı kabul değildir. Kaynak: özel oturum kaydı (`project-beta-dogfood-promotion-2026-10-15`). Plan: [ilgili iş](../plan/roadmap-2026-10-15.md#beta-sonrasi).
- **PROD-CMP:** Beta sonrası Paperclip/Hermes karşılaştırmasıyla Desktop, ürünleşme, hızlı onboarding ve entegrasyon aşamaları (A0–A7) ayrıntılı ele alınır; brief beta sonrası iş planına referansla alınır, beta sırası korunur. Kaynak: kanal 2560 (Codex analiz oturumu, owner 2026-10-15), `.deckent/docs/plan/post-beta-productization-paperclip-hermes.md`.

<a id="karar-2026-10-16"></a>

## Owner kararları — 2026-10-16…19 (belge denetimi eki, 2026-10-23)

Bu ek, 2026-10-16 ile 10-19 arasında verilip burada kaydı olmayan owner kararlarını kısaca tamamlar. Kaynak: lead oturumunun karar notları ve maddelerde adı geçen tarihli dış `proof/` klasörleri. Sonraki bir karar önceki seçimi daraltır ya da aşar; madde bunu söyler. Kayıt uygulama veya kabul değildir.

### 2026-10-16

- **POLICY-V12:** temiz kurulum provası (dış `proof/TEMIZ-KURULUM-2026-10-16/`) yeni kurulumda `runtime restart` yapılamadığını ve kurulum sahibinin scope inceleyemediğini gösterdi. Owner "Evet, v12 hazırla" dedi: ilk kurulum şablonu v12 kurulum sahibine insan scope incelemesi ve servis kapatma izni verir, kurulum `service.identity` yazar, v11 için `--upgrade` yolu vardır; yapay zekâya yeni izin verilmez. V12, TESLIM-KUYRUGU ile alpha.43’te yayımlandı.
- **/do hotfix ve 50 görev:** `/do` denemesinde üç kırılma bulundu (dış `proof/DO-TEST-2026-10-16`). Owner "Şimdi hotfix" dedi; hotfix de Astra, CI ve owner'ın canlı sorusundan geçer. Tek `/do` çalışınca N1'de `deckent` CLI ile 50 gerçek dogfood görevi tasarlanıp tamamlanır.
- **K1–K8:** owner "Beta sonrası kalsın" dedi (iş daha önce yanlışlıkla tamamlandı diye bildirilmişti; yalnız Y1 `/runs` tuşları vardı). 2026-10-18'de beta işi olarak ayrı dalda paralel başladı.
- **TESLIM-KUYRUGU:** owner "Şimdi, 50 görevden önce" dedi. Hedef başına sıralı teslim kuyruğu (eşzamanlılık config'ten); taban kayınca yol çakışması denetimi ve güncel hedef başında yeniden hazırlanan aday, kabul birleşik ağaçta yeniden doğrulanır; çakışma tipli `needs-reattempt` verir, yeni Attempt yalnız kuralla açılır, kör tekrar yok; benimseme her zaman toplu y/N penceresinden hızlı ileri, asla main'e; ERP için kayıt sürümü CAS karşılığı.
- **Masaüstü hazırlığı:** owner masaüstü dilim 3 (olay akışı), dilim 4 (ayrı depo, karar yüzeyi yok) ve hazırlığı beta öncesine aldı. 2026-10-18'de masaüstünün tamamı betaya alındı; 2026-10-23'te masaüstü tasarım şeridi iptal edildi (aşağıda).
- **AJAN-ORG altı cevap** (yol haritası ORG-Q1–Q6; kayıt dış `proof/ANALIZ-AJAN-ORG-DESKTOP-2026-10-14/OWNER-KARARLARI-2026-10-16.md`): (1) katı, devredilemez taban yalnız iki maddedir: sabitlenmemiş ya da imzasız skill içe aktarılamaz ve bu katı kuralları yapay zekâ değiştiremez; kendi önerisini onaylama, terfi ve yetki genişletme politikayla açılabilir. (2) Ajan tanımı yalnız gereksinim taşır; kesin modeli atama seçer. (3) Core: katalog, karne, atama, Run tavanı, tek makine ve küçük takım; Enterprise: merkez, IdP/SCIM, çok makine, kurumsal yönetişim. (4) Ajan ve skill tanımları defterde kapsamlı katalog verisidir. (5) npm'de tek paket `@verhex/deckent`; masaüstü ayrı kurulum programıdır. (6) Yeni ajan/skill/terfi/yetki genişletme ve Run başına bir kart varsayılandır; aday ajanlar kalıcı kabul kullanamaz.
- **AJAN-ORG uygulama sınırı:** bugünkü "MCP onay veremez / Brain yetki vermez" tabanı, politika devrini getiren dilim tasarım, kanun denetimi ve Astra ile ayrı gelene kadar aynen geçerlidir. Masaüstünden N1'e kayıt beta sonrasıdır.
- **GitHub Issues ve Projects:** beta geçişinden sonra her iş bir GitHub issue'su olarak proje panosunda izlenir ve owner depo adını `deckent` yapar. Beta öncesi bugünkü akış (PLAN, host panosu, proof) sürer.

### 2026-10-17

- **İş hedefi kurulumu:** kuyruk `execution.workTargets` olmadan çalışmıyordu (dış `proof/TESLIM-KUYRUGU-2026-10-16/IS-HEDEFI-KARAR-ANALIZI.md`). Owner A+ seçti: iş hedefi, doğrulama ve kuyruk süreleri ayrı bir hedef kopyasında ürün komutlarıyla yapılandırılır; her uygulama önizleme ve owner onayıyla yapılır; yeni kurulum için varsayılan hedef beta sonrası. Teslim başına doğrulama hafif kontroldür (typecheck + lint-arch/lint-docs); tam test sürümden önce toplu kalır. Teslim edilen iş main'e yalnız PR ile ulaşır. Bakım ekibinin kendi kopyalarını eşitleme yordamı özel kayıttadır.
- **Node 24 tabanı ve beta öncesi düzeltmeler:** Node 24.21'deki yerel çökmenin kök nedeni bulundu (dış `proof/NODE24-CRASH-2026-10-17/REPORT.md`); `engines` tabanı Node ≥ 24.22.0 oldu, Node 24 desteği korundu (2026-10-22 güvenlik güncellemesiyle sürüm başına 24.22.1 / 26.12.1). İşçi imajı sayaç düzeltmesi kabul edildi; crash-loop breaker ve S6 bağımlılık bağlama sınıfı (kilit dosyası özetine göre bir kez taranır) beta öncesine alındı.
- **Jev 1.14:** tam model kimliği `jev-1.14.0` kullanılır; kapılama eski yeterlilik sorusuyla sürer, yeni tek önermeli soru gölge olarak kaydedilir; eşikler değişmez; yaklaşık iki hafta sonra gölge ve kapılama verisi owner'a gelir.
- **Auditor modeli** (dış `proof/AUDITOR-MODEL-2026-10-17/`): owner analiz kartı açtırdı; ürün kodu beta sonrası. Modelin bir araç çağrısını durdurup durduramayacağına gölge ölçümünden sonra karar verilir; ölçüm prompt injection izlerini ayrıca raporlar. Model hiçbir zaman son karar verici değildir; deterministik kapı tek uygulayıcıdır; denetçi ilkesi salt okurdur.
- **Model kataloğu güncelliği (beta sonrası):** sağlayıcı model listeleri çekilip seçilmiş katalogla karşılaştırılır, yeni ve kalkan modeller doctor/monitor'da gösterilir; hiçbiri kendiliğinden etkinleştirilmez.

### 2026-10-18

- **Beta kapsam dondurması:** kalan beta öncesi kod tek pakette (alpha.46, beta adayı); sonrası yalnız kanıt. SIWC görünür ChatGPT girişi, Y3 onay kanalı, Y4 taban ve D3 uzak karar tasarımı betaya taşındı. Owner aynı gün alpha.46'yı yayımlattı ve alpha.47'yi (çalışma zamanı R1–R6) "beta öncesi son kod paketi" olarak açtı; sonraki paketler (alpha.48 CLI-İNSAN, alpha.50–53) de owner kararlarıyla geldi.
- **CLI ve insan yüzeyleri:** CLI komut adları kısaltılmaz; CLI'yı esas olarak AI araçları kullanır ve başarı, bir AI'ın doğru komutu bulup bütün işlevleri kullanabilmesidir. İnsan yüzeyleri (terminal, monitor, masaüstü) sade ve tekrarsızdır.
- **Kontrol tıkanma değildir:** tam otomatik modda düşük riskli okumalar için tekrar tekrar onay istenmesi ürün kusurudur. İstenen: satır içi onay ve soru kartları, ok tuşları, tek ve çok seçimli soru altyapısı ve kişinin yazdığı, geri alınabilir "her zaman izin ver" kuralı. Devredilemez taban için "her zaman" sunulmaz.
- **Kanıtlanmış terminal deneyimi:** Claude Code ve Codex'te alt giriş çubuğu sabittir; terminal ve masaüstü etkileşimleri denenmiş yolları kopyalar, yeniden keşfetmez.
- **50 görev ölçütü:** başarı, 50 görevi Deckent'in kendisinin yürütmesidir; sonuç görev başına "Deckent tek başına / lead müdahalesi" olarak raporlanır. Bağımsız N1 görevleri paralel dalgalarla koşar ve tek kuyruk partisinde onaylanır.
- **Beta kapsamı, akşam** (dış `proof/BETA-PLAN-2026-10-18`): masaüstünün 17 dilimi betada; SIWC abonelikle sohbet, Brain ve Codex işçileri (OAuth belirteci işçiye verilmez, röle host'ta); alpha.47 sınırlı otomatik davranış (aynı dosya çakışmasında bir otomatik yeniden deneme, sessiz işçiye uyarı ve durdurma, boş rapor tipli hata); paket satır bütçeleri alpha.47 için geçici olarak artırıldı. Optimizasyon beta sonrası ayrı bir programdır.
- **Codex işçi belirteci:** Codex işçisinin bugünkü kısa ömürlü belirteç yolu kalır (yenileme belirteci işçiye girmez); bilinen sınırlarda yazılıdır.
- **Yedek zamanlaması:** `backup.schedule` tek değer alır (off, daily ya da before-upgrade); günlük yedekli kurulum defter yükseltmesinden hemen önce yedek almaz. Bu bilinen sınırda yazılıdır; ikisinin birlikte seçilmesi yedek işi yeniden açılınca konuşulur.

### 2026-10-19

- **CLI-INSAN:** owner kurulu alpha.46'da her komutu tek tek inceledi ([CLI incelemesi](../plan/cli-review-2026-10-19.md)) ve "bu tamamlanmadan betaya çıkış yok" dedi: beta kapısı 8, alpha.48 paketi. Ana yardım 100–150 satır olur, komutlar ve seçenekler ayrı bölümde durur, `--help --all` ayrımı kalkar; yardımda görünen her komut tek başına ya güvenli varsayılanını yapar ya alt komutlarını ve eksik argümanı gösterir.
- **alpha.48 kapsamı ve güvenlik:** CLI-INSAN, rehberli kurulum (Docker kurulumu kişinin onayıyla), Claude Security bulguları ve toplu politika şablonu v13. SEC-1 için bütün yüzeylerde terminal tanığı, SEC-2 için MCP güveninin kartla bir kez yeniden onayı; paket satır bütçesi adapters 29250 / composition 7650.
- **Yönetici görünürlüğü:** yöneticiler reddedilen ve başarısız scope adlarını tam görür. Bu sabit bir rol denetimi değil, verilebilir ve geri alınabilir bir politika eylemidir (v13 şablonu kurulum yöneticisine varsayılan verir); diğerleri yalnız sayıyı görür, karar başarısızsa sayıya düşülür. Her görünürlük yeteneği kendi adlı politika eylemini alır; Enterprise eşlemeyi merkezden dağıtır.
- **Dış değerlendirme aracı:** owner, Deckent verisini üçüncü taraf bir buluta yükleyen pazar simülasyonu aracını reddetti; ileride önerilecek böyle bir araç tamamen yerel çalışmalıdır.

<a id="beta-rakip-2026-10-20"></a>

## Owner kararı — 2026-10-20: rakip taramasından beta işleri

Kaynak: bu Codex analiz oturumunda 20 Ekim 2026 tarihli rakip taraması tesliminden sonra owner'ın “Güzel betadaki iş maddeleerine ekleyebilirsin bunları detaylarıyla.” talimatı.

- **BETA-RAKIP:** öncelikli dört sorumluluk ayrıntılarıyla beta süreci planına alınır: ilk kalıcı işe kadar yönlendirilmiş kurulum; işçinin sorusuna aynı terminalden cevap; kesinti/yeniden başlatma ve belirsiz dış etki kanıtı; aynı sürüme bağlı uçtan uca kabul paketi.
- Mevcut INSTALLATION/MUSTERI-YOLCULUK, KOMUT-BIRLESTIRME S3/S8 + S12a, RESTART-RECOVERY W11 ve beta kanıt işleriyle eşlenir. Her kart kullanıcı sonucu, kapsam, bağımlılık, sorumlu alan, gerçek yüzey/kalıcı sonuç ve negatif kabul ölçütlerini taşır. Uygulama sahiplerini lead belirler.
- Kullanıcı sayısı ve yaygınlık ölçütleri dışarıda; ilk kalıcı sonuç süresi, insan emeği, kurtarma doğruluğu ve ölçülebilen maliyet esas. Kod doğrulaması dogfood kanıtıdır; müşteri ERP/CRM kabulü genel iş koşulu ve kalıcı etki kanıtıdır.
- Bu kayıt beta planına ekleme kararıdır; uygulama tamamlanması, beta kabulü, yayın/canlı geçiş veya beta öncesi kod dondurması istisnası değildir. Daha geniş MCP-OAUTH/Run bütçesi kuyruğu ile Desktop ve M3/M4'ün mevcut sırası korunur.

Plan: [PLAN Sıradaki 15](../../../PLAN.md), [beta iş eşlemesi](../plan/roadmap-2026-10-15.md#beta-rakip), [ayrıntılı kartlar](../plan/competitor-beta-knowhow-2026-10-20.md#beta-isleri).

<a id="beta-oncesi-atama-2026-10-20"></a>

## Owner kararı — 2026-10-20: beta öncesi / beta zamanı ataması

- beta.1, 2026-10-28 Node 26 geçişini bekler; kontroller Node 26'da tekrarlanır. Owner şimdilik kapı adımı atmaz; GitHub yavaşlığı bitene kadar CI ayarına dokunulmaz.
- Lead'in önerdiği atama onaylandı ("Önerildiği gibi"): beta öncesi PRE-1…PRE-6 + PB-COLDSTART; beta zamanı BETA-RAKIP-1…4, BETA-ISCI-BAGLAM, BETA-SAGLAYICI-GOZLEM, BETA-CLI-DO-DEVAM; AGENT-TAKEOVER masaüstünden sonra.
- Kaynaklar: BETA-RAKIP kaydı (yukarıda) ve deckent terminalinde yapılan kurulum simülasyonu ve işçi verisi analizi. Plan: [PLAN Sıradaki 1, 16, 17](../../../PLAN.md), [atama tablosu](../plan/roadmap-2026-10-15.md#beta-oncesi-2026-10-20).

<a id="dis-proje-windows-2026-10-21"></a>

## Owner kararları — 2026-10-21: iki dış proje, proje başına anahtar, native platformlar betada

Kaynak: owner'ın "2 projemiz var 1i windows 1i wslde geliştirilecek … deckenti nasıl kurup kullandırabilirim" sorusu ve bir yan oturumdaki (deckent-next-d2) soru turları. Lead (ana oturum) bu kayıtları sonraki toplu pakete taşır.

- **DIS-PROJE-KULLANIM:** Mevcut karar iki projenin deckent ile geliştirilmesi ve izlenmesidir. Projeler ayrı kurulumlara sahiptir. Her kurulumun kendi yapılandırması, servisi, defteri, politikası ve kapsam bütçesi vardır. Proje başlatıcısı kurulumu çalışma dizinine göre açıkça seçer. MCP aktörü gözlemle başlar ve Run oluşturma yetkili kişinin terminal onayında kalır. Yükseltmeden sonra kurulumun sağlığını doğrulayın ve gerekirse uyumlu önceki sürüme dönün. Kod doğrulaması o projelerin git adapter kanıtıdır, kabul modeli değildir. Bakım ekibinin kendi kurulumlarını bağlama ve eşitleme yordamı özel kayıttadır.
- **Yan oturum bulgusu düzeltmesi:** Kaynak ağacını derlemek, kurulu sürümü değiştirmez. Güncellemeyi uygulayın ve eski servis süreçlerini yetkili yoldan yeniden başlatın. Bakım ekibinin kendi kurulumuna ait geçiş adımları özel kayıtta tutulur.
- **WINDOWS-YOL:** Windows projesi için WSL motoru denendi: `/mnt/c` izin bilgisi tutmayan 9p/drvfs olarak bağlı (`metadata` yok), `init policy --preview` orada `BOOTSTRAP_STATE_UNSAFE` ile reddetti (2026-10-21). Owner: "bu proje şuanlık beklesin deckent native windows desteğiyle geliştirme yapacağız." Windows projesi native Windows'un (NATIVE-PLATFORMLAR N2) ilk gerçek kullanıcısıdır; o zamana kadar Deckent'le geliştirilmez.
- **Kurulum gözlemi:** WSL, ayrı kurulum köküyle kullanılabilir.
- **NATIVE-PLATFORMLAR (beta kapsamı):** owner'ın sözü birebir: "Şuan linuxta geliştiriyoruz ama Deckent tüm ortamlarda native çalışmalı beta bitene kadar beta bitiş hedefimiz bu ya da github 100k star bizi betadan çıkarır :)" (100k star şaka tonunda; çıkış kriteri olarak yazılmadı) ve "beta.1 planlanan tarihte çıkacak diğer ortamlar beta içerisinde geliştirilecek." Önceki turda: "tam native windows net beta kapsamına alınacak macos tam beta kapsamına alınacak … plan.md ye tam native iş planı eklensin gerekirse windowsa deckent kopyalanır oradada paralel geliştirilir." Sonuç: tam native Windows ve macOS beta kapsamında; betadan çıkış hedefi Deckent'in tüm ortamlarda native çalışması; beta.1 Linux/WSL ile çıkar (çıkarım: bugün native çalışan tek ortam). 10-03'teki "native Windows Core ayrı ölçülmüş karar kapısı" bu kararla kapsama alındı. İş planı taslağı: [native-platforms-2026-10-21](../plan/native-platforms-2026-10-21.md).
- **PRE-8 PROJE-ANAHTAR (beta öncesi):** owner: "Deckent'in farklı projelerde farklı key kullanabilmesi ve keylerin çakışmaması kritik; kullanıcılar provider konsolunda proje bazlı API key kullanabiliyor, biz bu kullanıma sadık ve uyumlu olmalıyız; bu altyapı yoksa beta öncesi iş listesine eklensin." Altyapı yok: bağlantı türü başına tek sabit anahtar adı (`src/adapters/core/provider-connect/internal/registry.json:11` `DECKENT_ANTHROPIC_KEY`, `providerConnectSecretName` `registry.ts:96`) ve tek global kök deposu (`secrets.store` yalnız kurulum config'i). Aynı global kökü kullanan iki proje ya da iki kapsam aynı adı paylaşır ve çakışır. Kullanıcı sonucu: her proje/kapsam kendi sağlayıcı anahtarını ayrı adla saklar ve kullanır; bir projenin anahtarı başkasınınkini ezmez, başka bir kapsamın çağrısında çözülmez; `secret list` hangi anahtarın hangi kapsamda kullanıldığını gösterir. Owner şimdilik aboneliklerle devam eder; anahtarları gerektiğinde kendisi tanımlar.

- **PRE-9 SOLO-MOD-IZNI (beta öncesi, owner seçimi "Beta öncesi ürün düzeltmesi"):** yeni solo kurulumda tam otomatik ve tam erişim engelli; ilk kurulum şablonu v13'te `permission-mode`/`set` izni yok ve izni açan ürün komutu yok. Kullanıcı sonucu: kurulum sahibi bu modları terminal onayıyla ürün komutundan açar; yapay zekâ politikayı yazmaz, hard floor tam erişimde de kapalı kalır. O zamana kadar proje standart modda çalışır.
- **PRE-10 OTURUM-MODEL-PIN (beta öncesi, owner seçimi "Beta öncesi düzelt"):** `/model` "Yalnız bu oturum" seçimi, kalıcı proje/varsayılan model yokken ilk turda `TERMINAL_CHAT_NOT_CONFIGURED` ile düşüyor; `assertTerminalChatReady` (`src/composition/core/terminal-chat/internal/turn.ts:105`) oturum pinini hesaba katmadan reddediyor. PTY ile yeniden üretildi; geçici çözüm "Bu oturum ve varsayılanım olsun". Kabul: varsayılansız yeni kurulumda oturum pini ilk turu çalıştırır; pinlenen model kullanılamazsa başka model sessizce yerine geçmez.
Plan: [PLAN Sıradaki 18](../../../PLAN.md).

<a id="alpha50-release-2026-10-21"></a>

## Owner kararları — 2026-10-21: alpha.50 birleştirme, sürüm öncesi gerçek binary denemesi, iş planı

Kaynak: ana oturumdaki owner kararları (lead 4d4830b2). Kayıt yalnız owner'ın seçimlerini ve kabul edilen planı tutar; bir kabul veya beta kararı değildir.

- **Merge:** owner "Merge et" dedi; PR #107, merge `71bb7b81`.
- **Canlı geçiş öncesi:** owner "Önce deneme yap" dedi; gerçek binary denemesi 4/4 geçti (sonuç ve sınırlar [COMPLETED-PLAN alpha.50](../../../COMPLETED-PLAN.md)). Owner "Kopyaladım, geç" dedi. Geçiş, denetim noktası yedeğine ve açık onaya bağlıydı. Alpha.50 yayımlandı (2026-10-21, `71bb7b81`, PR #107, defter v59).
- **İş planı (kabul edildi):** (1) dokümantasyon şimdi güncellenir; owner: "dokümantasyonları güncelleyelim, eski dokümantasyonla ilerleyemeyiz". (2) alpha.51 = PRE-8 PROJE-ANAHTAR, PRE-9 SOLO-MOD-IZNI, PRE-10 OTURUM-MODEL-PIN, gelen kutusu düzeltmeleri ve alpha.50 takipleri. (3) Kanıt işleri paralel: N1 50 görev, temiz kurulum provası, test-ERP gözlemi, owner terminal denemesi. (4) 2026-10-28 Node 26 geçişi ve tam doğrulama, sonra beta adayı; owner sekiz beta koşulu üzerinde karar verir.
- Takipler: [PLAN Gelen kutusu, alpha.50 takipleri](../../../PLAN.md) (a–e).
- **İptal-etki doğruluğu (2026-10-21, alpha.51 hazırlığı):** onaylanmış ve bitmiş bir araç çağrısı tur iptalinde `cancelled` bildirilebiliyor, iptalle duran yazma kümesi kısmen uygulanmış kalabiliyor. Owner: "betadda düzelteceğiz diye not alalım bilinen sınırlara ekleyelim." alpha.51 bilinen sınırlara (EN/TR) yazıldı; düzeltme beta işi (PLAN Gelen kutusu IPTAL-ETKI-DOGRULUGU).

<a id="alpha51-release-2026-10-21"></a>

## Owner kararları — 2026-10-21/22: alpha.51 yayını, sonraki plan ve bakım onayı

Kaynak: ana oturum (lead 4d4830b2) owner kararları. Kayıt yalnız owner'ın seçimlerini tutar; bir kabul veya beta kararı değildir.

- **Merge ve geçiş:** owner "merge et ayrıca canlı ve n1i alpha51e taşıyalım" dedi; PR #108, merge `1e74dd23`; alpha.51 yayımlandı (2026-10-21, defter v59).
- **Denetim noktası:** checkpoint seq 58, head 2618; owner "kopyalamadım sen masaüstüme kopyala" dedi (lead Windows masaüstüne kopyaladı), sonra "Aldım, geç" dedi.
- **Sonraki plan:** owner, alpha.51'e geçişten sonra "ben komple bir deckentle çalışmaya geçeceğim" dedi; Deckent ile diğer projeleri yürütecek, ardından beta-süreci kararları gelecek.
- **Docker temizliği:** owner "temizleyelim tabi" ve "silebilirsin" dedi. Bu onayla yapılan bakım işlemlerinin makbuzu özel kayıttadır.
- **Açık takipler:** PLAN Gelen kutusu "alpha.51 sonrası beta takipleri".

<a id="pre8-secret-model-2026-10-21"></a>

## Owner kararı — 2026-10-21: PRE-8 secret modeli (kapsam etiketli ad tasarımı reddedildi)

Kaynak: ana oturum (lead 4d4830b2). Lead'in Jev (66678036, minimal_strict 0.97) ile seçtiği kapsam etiketli ad tasarımını owner reddetti:
"Seçilen tasarım başarılı değil aslında her projenin kendi secret yolu olmalı bu projelerdeki secret yolu ana secret yolu tarafından denetlenmeli."
Owner'ın modeli (özet; tam söz ana oturum kaydında):
- Her projenin kendi secret yolu (proje kasası); proje secret'ları ana secret yolu (ana kasa) tarafından denetlenir.
- Projede `.env` gibi bir `.deck` dosyası: proje ya ana kasadaki bir anahtara referans verir ("refleyerek") ya da kendi secret'ını yönetir;
  kendi secret'ını yönettiğini yönetici bilir ("güvenlik ve eşitlemeyle sıkı takip").
- Yönetici kimde hangi secret olduğunu görür (solo'da aynı kişi); `deckent monitor` gibi bir `deckent admin` genel yönetim paneli.
- Yönetici o projede izin vermediyse proje `.deck`'te ana kasadaki anahtara referans verse bile kullanamaz.
- Sorgulanabiliyorsa anahtarların son kullanma tarihleri izlenir; sorgulanamıyorsa sorun değil.
- Solo, ekip ve kurumsal kusursuz ve kolay yönetilmeli; "çakışma olmamalı, çakışmanın ihtimali ve riski dahi olmamalı."
- Owner sorusu: bu doğrulamanın hızı ve uygulanabilirliği denetlenebilir mi? Lead: evet, tasarım prototipte ölçülür.
Owner seçimleri (AskUserQuestion, önerilenler): **Çekirdek önce** — beta öncesi: proje kasası, `.deck` referansları, kullanım anında yönetici izni
kontrolü, "kimde hangi anahtar" listesi (CLI); betada: tam `deckent admin` paneli ve son kullanma takibi. **`.deck` yalnız referans** — değerler
şifreli kasalarda, `.deck` git'e girebilir. **Solo izni ilk kullanımda kart** — terminalde tek onay kartı izni kaydeder ve audit'e yazar; AI onaylayamaz;
ekip/kurumsalda izni yönetici verir.
Plan: PLAN Sıradaki 18 (PRE-8 satırı bu modele göre).

<a id="pre8-v2-decisions-2026-10-21"></a>

## Owner kararları — 2026-10-21: PRE-8 v2 mimari kararları (kanun denetimi sonrası)

Kaynak: ana oturum (lead 4d4830b2); tasarım `proof/ALPHA51-2026-10-21/DESIGN-PRE8v2.md`, temiz bağlamlı denetim HOLD (1 BLOCKER, 5 MAJOR;
`AUDIT-PRE8v2-LAW.md`). Owner: "denetime göre bende kararları verek mimariyi şekillendiririm." Seçimler (AskUserQuestion):
1. İlk kullanım kartı: beta öncesi hedef, sığmazsa betaya; o zamana kadar `deckent secret grant`; kullanım anındaki izin kontrolü her durumda beta öncesi.
2. `.deck`'te bildirilmemiş ad: ana kasa + izin (izin yine şart); proje kasası yalnız `AD=project` bildirimiyle okunur.
3. Satır tavanı (alpha.51): adapters 29250→29650, composition 7650→7950.
4. Ekip/kurumsalda ana anahtarı projeye açma yetkisi: mevcut `secret`/`set` hücresi; şablon v13 kalır; ayrı grant eylemi betada.
5. Aynı git deposunun worktree'leri: **tek proje** (kasa ve izinleri paylaşır); kopyalanmış proje klasörü yine ayrı/ret (denetim BLOCKER düzeltmesi).
6. Native macOS'ta terminal tanığı yok: beta bilinen sınırı (NATIVE-PLATFORMLAR ile gelir).
7. alpha.50'ye geri dönüşte izin ayrımı kalkar: bilinen sınır; geçiş notunda bildirilir.
8. beta.1 tarihi 2026-10-28 korunur.
Denetim düzeltmeleri (BLOCKER + MAJOR) uygulama brief'ine girer.

<a id="otonom-teslim-beta-2026-10-22"></a>

## Owner kararı — 2026-10-22: OTONOM-TESLIM beta içinde

Kaynak: ana oturum (lead 4d4830b2). Bir teslim denemesinde owner teslim kartını bir insanın anlayıp karar vermesi için gerçekçi bulmadı ("sana güvendiğim için onaylıyorum") ve her teslimi kendisinin yaptığını sordu. Lead yanıtı: neden depo değil, 2026-10-14 O1/O5 kararı ve otonom teslimin henüz yazılmamış olması.

- **Karar:** owner "Agent işlerde insanlar artık otonomluğa çok alıştı bu iş beta sonrası değil direkt beta içinde halledilecek" dedi. OTONOM-TESLIM (roadmap D0–D4) beta sonrası kuyruktan beta kapsamına alınır; D5 Enterprise ERP zorunlulukları Enterprise sırasında kalır.
- **Aynı iş:** teslim kartı insan özeti (tek satır sonuç, kabul kanıtı, risk sınıfı) OTONOM-TESLIM'in D3 penceresiyle birlikte gelir.
- **Değişmeyen (owner aksini söyleyene kadar):** main'e otomatik benimseme yok; adopt/rollback y/N; kural açılmadan teslim y/N. Gölge kıyasın süresi ve dar kuralın kapsamı beta-süreci kararlarında owner'a sorulur.

<a id="paketleme-test-2026-10-22"></a>

## Owner kararı — 2026-10-22: paketleme, test ayrımı ve beta geçişi

Kaynak: ana oturum (lead 4d4830b2). Lead toplu 2026-10-22'yi ayrı alpha.52 sürümü yapıp yerel tam suite başlattı (21 Ekim'de 11 tam suite koşmuştu). Owner: bu işlerin alpha.51'e gireceğini söylemişti; "herşey paketleme olarak inemez küçük özellikler aynı paket içinde bulunabilir herşeye tam test koşamaz bunun ayrımını doğru yapmalısın ve skill kullanarak projeleri yönet işçilere kullandırt."

- **Paketleme:** işler owner'ın söylediği pakete girer; doküman/test/küçük düzeltme ayrı sürüm açmaz. alpha.52 adayı geri alındı; toplu 2026-10-22 sürümsüz PR olarak iner, yayımlanan sonraki sürüme dahil edilir.
- **Test ayrımı:** kanun 7 güncellendi (yerel tam suite yalnız canlıya gidecek, davranış değiştiren aday için ve bir kez; geri kalanı hedefli + hosted CI).
- **Yönetim:** lead projeyi skill'lerle yönetir, işçilere de skill kullandırır.
- **Sıradaki owner adımı:** owner test senaryosunu yapıp Deckent'in kontrolünü yeniden ele alır.
- **Beta geçişi:** npm paketi yayını; owner: scope'suz `deckent` adı npm'de `dedent` benzerlik uyarısına takılıyor, "muhtemelen verhex/deckent alacağız" → scope'lu `@verhex/deckent` (`npm install -g @verhex/deckent`; @'siz `Verhex/deckent` GitHub kısayoludur), ad yayından önce kesinleşir; tüm dokümantasyonun güncellenmesi (kurulumu yapan AI/insan ne gerekir, ne yapabilir), deckent.ai sitesi ve docs sayfası; ardından beta iş maddelerinin yeniden sıralanması, dogfood ile geliştirme ve tam ürünleşme. Owner: ilk push 2026-09-16; ilk hedef tarihin gerisindeyiz.


<a id="alpha52-release-2026-10-22"></a>

## Owner kararları — 2026-10-22: alpha.52 yayını, Node güvenlik güncellemesi ve alpha.53 kapsamı

Kaynak: ana oturum (lead) owner kararları. Kayıt yalnız owner'ın seçimlerini tutar; bir kabul veya beta kararı değildir.

- **alpha.52 merge ve geçiş:** owner "Birleştir ve geç" dedi; PR #110, merge `4166bfbd`; alpha.52 yayımlandı (2026-10-22, defter v59). Cursor kataloğu `cursor-cli-subscription` kaydedildikten sonra alpha.51’e dönüş yalnız yükseltme öncesi yedekle mümkündür. Bakım ekibinin kayıt zamanlaması özel kayıttadır.
- **Paket bazında eşitleme:** owner önce "n1 ve main her zaman aynı olsun" dedi, sonra netleştirdi: "paketlerle eşitleme kuralı kalıcı, her değişikliği direkt almaya gerek yok." Bakım ekibinin kopyaları eşitleme yordamı özel kayıttadır.
- **Node güvenlik güncellemesi:** owner 2026-10-21 Node güvenlik sürümünün her yere uygulanmasını istedi ("kaçırmayalım"): başlatıcılar, servis birimleri ve işçi imajı güvenlik güncellemesini alır; ürünün sürüm başına tabanı (`engines` ≥ 24.22.1 / ≥ 26.12.1) toplu 2026-10-22 ile main'e indi.
- **Bağımlılık riski ve yerel model:** fast-uri için kabul edilen risk aynı koşullarla 30 gün uzatıldı (2026-11-21'e kadar). Yerel vLLM Qwen servisi owner yeniden açana kadar kapalıdır; GPU başka projelerde kullanılır.
- **alpha.53 kapsamı (gece, çoklu seçim):** beta öncesi kod kalmadığı ve betaya zaman olduğu için TESLIM-KARTI-OZET ile OTONOM-TESLIM'in ilk adımı, BETA-ISCI-BAGLAM ve CLI-INSAN kalanı öne çekildi. Beta geçişi hazırlığı (npm, doküman, site) şimdi seçilmedi.

<a id="alpha53-2026-10-23"></a>

## Owner kararları — 2026-10-23: alpha.53, yeni yüzey izni, çekirdek katmanlar, alpha.54/55 programı

Kaynak: ana oturum (lead) AskUserQuestion turları; alpha.53 planı dış `proof/ALPHA53-2026-10-23/PLAN.md`, program `proof/ALPHA54-2026-10-23/PROGRAM.md`. Kayıt yalnız owner'ın seçimlerini tutar; bir kabul veya beta kararı değildir.

### alpha.53 seçimleri ve yayını

- **Seçimler (hepsi önerilen):** (1) gölge kural `autonomy@1` için uygun model kararları `verified` ve `start-name-matched`; sağlayıcının seçtiği, doğrulanmamış ya da ikame model `would-hold` alır. (2) Codex ve yeni işçi profillerinde keşif varsayılan olarak `disabled`; mevcut Codex profilleri açık onayla taşınır ve davranış önce ve sonra ölçülür. Bakım ekibinin uygulama adımları özel kayıttadır. (3) İşçi talimat kaynağı proje başına seçilir (`worker-md`, `agents-md` ya da `none`); Deckent deposu yalnız işçiye yönelik kısa bir dosya alır, CLAUDE.md ve AGENTS.md değişmez. (4) Cursor checkout'unda talimat dosyaları gizlenir (seyrek checkout); eşitlik yama özetiyle kanıtlanır. (5) `/runs` kabul kanıtı satırı alpha.53'e girer. (6) Kuyruk sırası değişmez.
- **Kanun denetimi düzeltmeleri:** gölge kayıt denetim zincirinin dışında ayrı bir depoda tutulur (eski sürüm denetim doğrulamasını bozmasın diye); y/N isteminde gölge etiketi gösterilmez; teslim özeti genel bir zarftır ve değişiklik bölümünü adaptör doldurur.
- **Merge ve geçiş:** owner "Birleştir ve geç" dedi; PR #111, merge `b10f46ae`; alpha.53 yayımlandı (2026-10-23, defter v59).

<a id="yeni-yuzeyler-2026-10-23"></a>

### Beta öncesi yeni yüzeyler

Owner: "Beta öncesi yeni yüzeyler izinli çünkü işlerimizi tamamladık ve 5-6 gün boşluğumuz var bu nedenle rahatız ilerleyebiliriz." Bu, 2026-10-14 yönetim modelindeki "beta öncesi yeni yüzeyi owner açar" kuralı altında owner'ın açtığı penceredir. Paketleme ve test ayrımı kuralı sürer; yeni yüzeyler CHANGELOG ve PLAN'a yazılır.

### Kapsam: alpha.54, masaüstü, çekirdek katmanlar, belgeler

- **alpha.54:** owner: "alpha 54e beta rakip 1-4 terminal eksikleri ve codex model işlerini de dahil et … sağlam bir beta geçişi yapacağız." Kapsam: işçi talimat dosyasının hedef ref ağacından okunması, BETA-RAKIP 1–4, HARNESS-FARK beta listesindeki terminal eksikleri, Codex model doğrulaması ve alpha.53'ün küçük açıkları; iki dalga, tek sürüm, bir tam test.
- **Masaüstü ve yedi çekirdek katman:** owner önce masaüstünde "tasarım ve yapı şimdi, kod beta sonrası" seçti; aynı gün masaüstü tasarım şeridini iptal etti. Yerine hafıza, ajan/skill doğuşu, işçi yürütmesi, değerlendirme, Brain, Nervous ve Auditor katmanları betadan önce kurulur; beta bunları gerçek dogfood ve testle iyileştirir (owner: "gerçek dogfoodingle aslında geliştirme sağlamadık bayadır"). Orkestrasyon mekanizmaları kapanınca masaüstü geliştirmesi paralel başlar.
- **Belgeler:** owner: "anlamsız doküman asla istemiyorum tüm dokümanların baştan sona akışı okunaklılığı cümlelerin birbiriyle anlam takibi doğru olmalı … dokümanlar şeffaf ve düzgün dillerle yazılsın." Her belge güncel olur ve her iş doğru durumda ve yerde durur (PLAN, COMPLETED-PLAN, yol haritası, known-limits, ARCHITECTURE); README okunur bir sırayla yeniden yazılır. Belge değişiklikleri sonraki paketle ya da sürümsüz toplu ile iner.

<a id="program-2026-10-23"></a>

### Program cevapları Q1–Q6

- **Q1:** K1–K8 dalından yalnız K7 (işçi sorusuna cevap) main'e taşınır; protokol değişmez.
- **Q2:** işçi imajı `deckent init` içinde ön plan aşaması olarak kurulur (boyut ve süre uyarısı, yazılı onay) ya da var olan bir imaj benimsenir; elle JSON gerekmez.
- **Q3:** kaybolan işçi otomatik kurtarılır. Owner: "Otomatik kurtarma … ilgili çalışan front model görüp aksiyonu almalı manuel süreçleri azaltıp otomasyon kontrol güvenlik hız prensipleriyle ilerlemeliyiz." Tespit deterministiktir (Nervous, model yok); sorumlu frontier model kanıtı okuyup tek, tipli ve sınırlı bir eylem seçer (sonlandırma kanıtından sonra slotu bırakmak, yeni Attempt'te devam etmek ya da belirsiz dış etkiyi önce uzlaştırmak); kör tekrar yoktur ve her karar kanıtıyla mühürlenir. Bu durum için 2026-10-11 K-B "asla yeni Attempt" kuralı güncellenir ve KARAR 12 yeniden açılır; önce kanun denetimli tasarım yazılır (İz 2 S6R).
- **Q4:** Codex model adı istemci günlüğünden `client-reported` etiketiyle kaydedilir (hiçbir zaman "eşleşti" ya da "doğrulandı" değil); uyuşmazlık insana bekletilir; token düzeltmeleri yapılır.
- **Q5:** işçi talimat güveni ref ve içerik özetine bağlanır; commit gösterilir ve mühürlenir ama karşılaştırılmaz; aynı ref ve içerik özeti için mevcut güven geçerli kalır.
- **Q6:** İz 2 (çekirdek katmanlar) şimdi paralel başlar; hazır dilimler alpha.55 olarak birlikte, bir tam testle iner.
- **Kanun denetimi (HOLD, düzeltildi):** İz 2 owner cevabından önce açılmadı. S6 Nervous yalnız deterministik eşik ve kurallarla çalışır, kendisi yeni Attempt açmaz (kaybolan işçi kurtarması Q3 ile ayrı tasarlanır), üç sürekli eylem dışını reddeder ve sürekli onay kaydının sahibi owner'dır. Hafızada "doğrulanmış" durumu ve S8 terfisi insan ya da bağımsız değerlendirme kaydı ister; terfiler geri alma ve kapsam sınırı taşır (müşteriler arası sızıntı yok). Defter ve protokol numaraları iniş sırasında verilir. S3 headless Brain H1 (tekrar 0, araç yok), H6 ön uçuş ve H2'yi (müşteride API anahtarı varsayılan) korur.

Plan: [PLAN Şimdi ve alpha.54/55 programı](../../../PLAN.md).
<a id="s6r-kayip-calisan-2026-10-23"></a>

## Owner kararları — 2026-10-23: kaybolan çalışanın otomatik kurtarılması (S6R), K-B + A5 güncellemesi, KARAR 12 kapanışı

Kaynak: ana oturum (lead 4d4830b2) PROGRAM Q3 yanıtı ("Otomatik kurtarma … ilgili çalışan front model görüp aksiyonu almalı manuel süreçleri azaltıp otomasyon kontrol güvenlik hız prensipleriyle ilerlemeliyiz"); tasarım dış `proof/ORCHESTRATION-2026-10-23/S6R-DESIGN.md` (rev 2, kanun denetimi yeniden denetimde PASS); owner yanıtları 2026-10-23 (AskUserQuestion, hepsi önerilen): Q-R1 + Q-R5 yetkiler tasarlandığı gibi (sahipsiz konteyner durdurma dahil sabit deterministik adımlar; model yalnız yeni Attempt ile insana devir arasında seçer; bu durum için "yeni Attempt asla otomatik değil" istisnası), Q-R2 önce gölge sonra yalnız düşük riskli WorkClass'lar (sayısal çıkış ölçütleri, müşteri varsayılanı kapalı), Q-R3 kayıp görev başına en fazla 1 otomatik devam, görev başına toplam 3 deneme (registry), Q-R4 başlatıcı ölü + konteyner çalışıyor = kayıp. Bu bölüm 2026-10-11 K-B ve 2026-10-14 A5 satırlarını yalnız bu durum için günceller; eski satırlar yerinde kalır. Uygulama dilimleri S6R-1…S6R-6 (alpha.55'ten itibaren); ilk çit kodu S6R-3'tedir.

- **K-B + A5 güncellemesi (owner 2026-10-23, Q3):** Nervous sürekli ihlal gözcüsüdür; deterministik kurallarla algılar, durum yazmaz,
  yalnız durdurma önerir; öneriyi kalıcı onayla aracı (broker) mevcut uygulamalardan yürütür. Kalıcı durdurma listesi: Attempt'i çitleme/Run'ı
  bekletme, sahipsiz konteyneri iptal, servis bileşenini yeniden başlatma, Brain'e uyarı, insana devir. Nervous model çağırmaz.
  Sonlanma kanıtıyla slot bırakma ve belirsiz etkinin uzlaştırılması sabit sıralı deterministik adımdır. Kaybolan çalışanın görevi için
  yeni Attempt yalnız şu durumda açılır: sorumlu frontier-tier model mühürlü kanıtı okuyup tipli seçim yapar, slot kanıtla bırakılmış ve
  tüm etkiler uzlaşmıştır, görev başına sınır ve değişmiş-kanıt şartı sağlanmıştır. Belirsiz etki varken model çağrılmaz, insana devredilir.
  Dış sistemde tamamlanmış (settled) iş, ancak işlemi katalogda görev-kapsamlı idempotency bildiriyorsa yeni Attempt'e engel olmaz ve
  yeni Attempt'e yalnız bilgi olarak verilir; bildirmiyorsa insana gider. Görev başına toplam Attempt tavanı (takılma + kayıp + ileride
  RETRY) registry'dedir, başlangıç değeri 3.
  R3 takılma yeniden denemesi (D4a/D5a) aynen kalır; kalite başarısızlığı RETRY tasarımına aittir.
- **KARAR 12 kapanışı:** slot bırakma = dispatch çiti + aynı çalışan kimliğine bağlı sonlanma kanıtı (sistem, K-B kalıcı onay); kanıtsızda
  `hold-manual` ve insana devir. İlk çit artık Nervous kuralıyla yazılır (MARK-LOST-ATOMIC); elle `mark-lost` komutu yoktur.

Bu kararla güncellenen doküman satırlarının eski metni (birebir korunur; yeni metin ARCHITECTURE ve PLAN'dadır):

```text
(`DISPATCH_FENCED`/`DISPATCH_CORRUPT`); operation-evidence evaluator (settled no earlier than the launch grant, Run principal chain, same Run only, `OPERATION_EVIDENCE_OTHER_RUN`); without trusted effect-to-Attempt provenance or an exact settlement digest already accepted by a Task of this Run, a pre-grant settlement remains `unknown` with `OPERATION_EVIDENCE_EARLIER`, including the wall-skew window. Evaluation returns a complete Run view and requires Run `inspect` before mutation or replay; denial writes no evaluation. Evaluation reply and Run inspection share result briefs and delivery outlook under per-Attempt `read-output` authority; a denied Attempt has no `resultBrief` or delivery observation (replay pins the receipt snapshot). Delivery receipts retain producer Attempt identity and are filtered by that producer's read-output authority before aggregation; unattributed receipts are withheld, and output-derived Run outlook is withheld without every bound producer's authority. Internal lost-dispatch recovery revalidates binding, fence and termination against the current Run snapshot and releases custody with its revision CAS; absent Run/Attempt rows refuse with `DISPATCH_NOT_ADMITTED`. No initial production fence trigger is added.
  retained container incarnation plus exit/absence proof, else `hold-manual`), but no production path writes the first fence yet (automatic mark-lost is MARK-LOST-ATOMIC / KARAR 12, owner-deferred). A late exit keeps a durable unknown Attempt observation (`settle.ts`); the lock is Attempt-level, not effect-level (C11).
- **Dalga 2 takipleri:** patch-prepare reddi tipli makbuz, `LayoutError` insan metni, MARK-LOST-ATOMIC (KARAR 12).
```

<a id="s4b-hafiza-dolsun-2026-10-23"></a>

## Owner kararları — 2026-10-23: hafıza kendiliğinden dolsun ve kullanılsın (S4B), K-D güncellemesi

Kaynak: ana oturum (lead 4d4830b2) owner uyarısı "hız ve evrim için hafıza şart" (elle adım azalsın); tasarım dış `proof/ORCHESTRATION-2026-10-23/S4B-DESIGN.md` (rev 4; kanun denetimi rev 4 PASS, 4 MINOR S4B-0/S4B-1'e katlandı); owner yanıtları 2026-10-23 (AskUserQuestion, madde madde, hepsi önerilen). Bu bölüm 2026-10-11 K-D satırını (yukarıda "K-D Hafıza başlangıcı") günceller; eski satır yerinde kalır. Uygulama dilimleri S4B-1…S4B-7 (alpha.55'ten itibaren).

Madde madde owner yanıtları (hepsi "evet"):
- Yazma: S-M1 aday yazma (damıtıcı kimliği yalnız hafızayı okur, aday yazar, Run kaydını okur; adaylar işçiye ve Brain'e gitmez; müşteri kurulumlarında varsayılan kapalı), S-M2 kabul edilmiş işlerin mühürlü ham çıktısını (işçi raporu dahil) kendi kapsamında okuma, S-M11 aday yalnız saklama süresi tanımlı ve "kişisel veri yok" işaretli iş türlerinden, S-M14 aşamalı geçiş (aday canlı → gölge doğrulama → gölge okuma → insan doğruladıkları canlı → otomatik doğrulananlar canlı; eşikler uyum ≥0,90 en az 20 kararda, en az 30 kararda sıfır yanlış geçiş, zehirleme setinde sıfır geçiş).
- Doğrulama: S-M3 bağımsız değerlendirici (izinleri yalnız hafızayı okuma, adayı doğrulama, çelişkide itiraz açma, Run kaydını okuma, değerlendirme modelini çağırma; aday yazamaz, emekliye ayıramaz, silemez, işçi ham çıktısını okuyamaz), S-M4 değerlendiricinin modeli her zaman işi yapan işçinin modelinden farklı üreticiden (katalogdaki üretici alanı; bilinmiyorsa doğrulama yok), S-M5 değerlendirici harcaması kapsam başına günlük çağrı ve harcama tavanıyla, abonelik kanalı önce, S-M10 itiraz (çelişen kayıt bağlamdan geçici çekilir, günlük sınırlı, kararı insan verir).
- Okuma: S-M6 işçiye, S-M7 Brain'e (aynı kurallarla), S-M8 okuma hatası işi bekletir, S-M9 otomatik doğrulananlar yalnız düşük riskli iş türlerinde, insanın doğruladıkları her işte.
- Silme: S-M12 purge kartı (dürüst kapsam metniyle), S-M13 saklama süresi dolunca kayıt bağlamdan çıkar ve silme kartına düşer.
- Lead kararı (soru değil, sıkılaştırma): hafıza açma/kapama ayarlarını ve `memory.automation` listesini hiçbir AI değiştiremez (A10).

- **K-D güncellemesi (owner 2026-10-23, hafıza dolsun ve kullanılsın):** Kabul edilen işin mühürlü kanıtından hafıza damıtıcısı kimliği aday kayıt
  yazar; yalnız saklama süresi tanımlı ve kişisel veri içermeyen iş türlerinden; adaylar işçiye ve Brain'e gitmez. Doğrulama insan incelemesi ya da
  bağımsız değerlendirme kaydıyla olur: değerlendirici ayrı kimliktir, işi yapan işçinin (mühürlü Run kaydından yeniden çıkarılan) model
  üreticisinden (katalogdaki üretici alanı; bilinmiyorsa doğrulama yok) farklı üreticinin modeliyle çalışır; doğrulama açıksa aday metni bu ikinci
  sağlayıcıya gönderilir; tek üretici bağlıysa değerlendirici çalışmaz ve kayıt aday kalır; kaydın içerik özetini mühürler; kaydı yazan AI kendi kaydını asla doğrulamaz. Yeni kimliklerin izinleri
  tasarım §5'teki tam listedir; AI taban kuralı yalnız değerlendirici ve bu dayanak için gevşer; emekliye ayırma ve içerik silme (purge) insanındır.
  Doğrulanmış kayıtlar yalnız Run'ın kapsamında, aynı iş türü ailesi ve hedefte, kabul eden kişinin kaynak işi okuyabildiği durumda, Run kabulünde
  dondurularak, veri olarak, boyut sınırıyla ve mühürlü özetle işçiye (sonra Brain'e) verilir; okuma hatası bekletir. Otomatik doğrulananlar yalnız
  düşük riskli iş türlerinde kullanılır. Çelişki ve bayatlık kaydı otomatik olarak bağlamdan çeker, kararı insan verir. Açma/kapama kapsam başına
  korumalı ayardadır (AI değiştiremez). Kayıt listeleme, arama ve inceleme de (CLI ve MCP) kaynak işi okuyamayan kişiye kaydı göstermez, yalnız
  gizlenen sayısını söyler. Purge hafıza kaydının içeriğini ve değerlendirici kayıtlarını siler, yedek geri yüklenince yeniden uygulanır; işçi çıktısı, Run'a dondurulmuş bağlam kopyası, mevcut yedekler ve
  ikinci sağlayıcıdaki kopya silinmez. Bu paketin hafıza göçünden sonra (lane numarası v65; kesin numara landing'de verilir) içerikten türeyen her özet anahtarlıdır;
  göçten önce mühürlenmiş denetim olayları, komut makbuzları ve istem parçasının düz özeti düz kalır. Legacy tek seferlik içe aktarma kararı aynen kalır.
- **Model bağımsızlığı (owner kuralı 2026-10-23, lead iletimi):** değerlendirici modeli kodda adla seçilmez; uygunluk yalnız model rol/tier registry'sindeki
  `memory-evaluator` rolü ve katalogdaki üretici alanından (`vendorId`) gelir. Yeni bir model yalnız veri güncellemesiyle (registry + katalog) uygun olur.
  Owner'a gösterilen maliyet ya da uygunluk metni sabit fiyat yazmaz; güncel registry ve katalogdan hesaplanır. Uygun ve etkin bir farklı-üretici
  satırı yoksa değerlendirici çalışmaz ve kayıtlar aday kalır.

<a id="cekirdek-katmanlar-2026-10-23"></a>

## Owner kararları — 2026-10-23: headless abonelik Brain'i (S3), ajan evrimi ve imza anahtarları (S8), Deckent Hub = alpha.56, MVP yok, paket tavanları, model bağımsızlığı

Kaynak: ana oturum (lead 4d4830b2) AskUserQuestion turları, 2026-10-23; tasarımlar dış `proof/ORCHESTRATION-2026-10-23/S3-DESIGN.md` (rev 2, kanun denetimi PASS), `S8-DESIGN.md` (rev 5.1) ve `S8-HUB-DESIGN.md` (rev 3.1; ikisinin son kanun denetimi PASS); ölçüm dış `proof/HEADLESS-0-2026-10-23/RESULT.md`. Bu bölüm yalnız owner'ın seçimlerini ve lead'in açıkça benimsediği önerileri tutar; bir kabul ya da beta kararı değildir. Uygulama alpha.55'tedir ([CHANGELOG-alpha.md](../../../CHANGELOG-alpha.md) alpha.55 satırı, [çekirdek katmanlar modülü](../architecture/modules/core-layers.md)).

<a id="headless-brain-2026-10-23"></a>

### Headless abonelik Brain'i (S3): Q-H1…Q-H5 ve HEADLESS-0

Brain planlamayı kişinin kendi Claude aboneliğiyle, resmî ve değiştirilmemiş `claude -p` üzerinden yapabilsin diye owner beş soruyu cevapladı. Cevaplar:

- **Q-H1 giriş dizini:** standart `~/.claude` (Max). Bilinen risk: Brain'in giriş yenilemesi ve kota, owner'ın kendi oturumlarıyla ortaktır.
- **Q-H2 ilk ölçüm:** HEADLESS-0'ı lead owner'ın makinesinde, owner'ın girişiyle, araçsız ve repo dışında koştu.
- **Q-H3 arka plan ve AI kullanımı:** evet. Arka plan rolleri (kurtarma kararı, hafıza değerlendirici) ve AI/MCP üzerinden gelen planlama (`plan_run`) aboneliği yalnız bağlantıda bir kez verilen, geri alınabilir açık onayla kullanır; onayı yalnız kişi yazar. Kişi kendi `/do`'sunu her zaman kullanır.
- **Q-H4 kota dolunca:** bekleme penceresi kısaysa Brain görünür ve iptal edilebilir biçimde bekler; değilse sıfırlanma saatiyle tipli ret ve kart gelir. Dürüst sınır: Deckent kredi satın almaz ve `credits_required`'da durur; hesapta ek kullanım açıksa CLI onu çekebilir ve Deckent bunu göremez.
- **Q-H5 CLI güncellenince:** soru sorulmadı, lead önerileni benimsedi: model çağırmayan ön kontrol kendiliğinden yeniden koşar; yeni sürüm katalogdaki `minCliVersion` aralığındaysa ve ön kontrol geçerse kanal açık kalır, değilse kanal kapanır ve owner'a söylenir.
- **HEADLESS-0 sonucu (dört deneme, hepsi başarılı, hepsinde `apiKeySource none`, araç ve MCP yok, tur başına 1,7–3,6 s):** `--safe-mode` tek başına kişinin kendi eklentilerini yüklediği için `--restricted` zorunludur; dar HOME (`HOME=<çalışma dizini>` ve `CLAUDE_CONFIG_DIR=<giriş dizini>`) girişi koruduğu için gerçek HOME istisnası (Q-H6) sorulmadı; `--restricted` altında da görünen yerleşik eklenti adları kodda değil registry verisinde bir izin listesidir.
- **HEADLESS-S3 kuralı (owner 2026-10-23):** abonelik Brain'i resmî, değiştirilmemiş `claude -p` ile, kişinin kendi işletim sistemi kullanıcısının süreçlerinde ve kendi girişiyle çalışır; Deckent kimlik dosyasını açmaz, okumaz, kopyalamaz; ortamdaki hiçbir anahtar sürece ulaşmaz. Çağrı araçsız, MCP'siz, tek tur ve tekrarsızdır; sürüm, bayrak ve giriş türü ön kontrolü ya da çalışma bekçileri tutmazsa kanal tipli retle kapanır, API'ye sessiz geçiş yoktur. Giriş dizini Q-H1, AI/MCP ve sistem rolleri Q-H3, kota Q-H4, sürüm değişimi Q-H5'e göredir; HOME dardır. Müşteride varsayılan API anahtarlı Brain'dir; abonelik seçeneği yalnız bubblewrap + ağ geçidi yalıtımının (S3-5) çalıştığı kurulumda açılır, yalıtımsız yol yoktur.

<a id="ajan-evrimi-2026-10-23"></a>

### Ajan seçimi, durum, istatistik ve imza anahtarları (S8): birinci ve ikinci tur

Owner çekirdek vizyonda (Paperclip benzeri, yaratılabilen ajanlar ve org ağacı) ajanların sonuçlarıyla iyileşmesini istedi. Birinci tur (14:29Z) ve ikinci tur (15:09Z) cevapları:

- **Önerildiği gibi kabul:** Q-S1 ajanı sistem seçer (Brain ya da model seçmez); Q-S2 terfi kart kuralıyla olur; Q-S3 terfili ajan düşük riskli işte kartsız, aday ajan her zaman Run kartıyla; Q-S5 ölçümle onaylanmış (calibrated) kuralda otomatik daraltma; Q-S7 taslak kart anında üretilir; Q-S8 eşikler önce N1'de ölçülür; Q-S11 sıra gölge → kartlar → daraltma, müşteride varsayılan kapalı.
- **Q-S6 alternatifi:** ajanın yeni sürümü önceki sürümün terfisini devralır ("terfi önceki sürümden taşındı"); yalnız aynı iş türünde, kendi sonuçlarıyla yeniden denetlenir; AI'ın yazdığı sürüm kendi terfi iznini ve imzasını ister.
- **Q-S4, Q-S9, Q-S10 yerine owner'ın kuralı:** "AI ve sistem yetkilere sahip olsun, imzalayarak yapsın." Her AI ve sistem kimliği kendi imza anahtarını alır; imza satırlarını yalnız kişi ekler ve iptal eder; etkin anahtar ve politika izniyle AI/sistem tanım yapabilir, terfi ettirip geri alabilir; her eylem imzalanır, yazma anında doğrulanır ve mühürlenir; iptal bekleyen imzalı eylemleri hemen durdurur; imzasız AI eylemi yoktur; anahtar argv, env, log ya da modele ulaşmaz. İmza anahtarları alpha.55'te (S8-5).
- **Q-S12 alternatifi (ikinci tur):** izinli ve imzalı başka bir AI, AI'ın yazdığı bir sürümü terfi ettirebilir ya da geri getirebilir. Öz-onay yasağı korunur: hiçbir AI kendi sürümünü ya da kendi önerisini terfi ettirmez. Tek AI kimliği olan kurulumda bu alternatif fiilen kapalıdır; ikinci, ayrı anahtarlı ve izinli bir AI kimliği gerekir.
- **Q-S13 alternatifi (ikinci tur):** imza anahtarı iptal edilince mevcut terfiler ve kayıtlar kalır; yalnız o anahtarla yeni, bekleyen ya da yeniden oynatılan eylemler durur; inceleme "imzalayan iptal edildi" der; HMAC zincirli `revocations.log` kalır. Owner'ın kabul ettiği sınır: iptal edilen (ele geçirilmiş olabilecek) anahtarın verdiği terfiler, bir kişi geri alana kadar ajanı düşük riskli işte kartsız seçilebilir tutar; iptal kartı bu terfileri tek adımlık geri alma ile listeler.
- **Güncellenen kural metni (ORG/A4/A5 ve AJAN-ORG):** sistem her görev için işin türüne bağlı ajanı deterministik seçer; ajanı, sürümünü ve skill seti özetini Run kabulünde mühürler; model seçimi WorkClass listesinde kalır. Mühürlü metriklerden ajan, skill ve iş türü başına sonuçlar Wilson aralığıyla toplanır; yalnız işçiye ya da değerlendiriciye bağlanabilen başarısızlıklar sayılır ve her sonuç "ilişki, nedensellik değil" olarak gösterilir. Tier boş kalır (A4); kapsamlar arası öğrenme yoktur.

<a id="deckent-hub-2026-10-23"></a>

### Deckent Hub: ikinci tur cevapları ve alpha.56

- **Merkezî Deckent Hub (owner):** Verhex'in işlettiği, ClawHub benzeri bir hub: kişi ve kurum yayıncı profilleri, profillerden hızlı kurulum, gelen skill'leri Verhex moderasyon ekibi inceler; hub'ın imzalı moderasyon onayı kurulum güveni için yeterlidir (H-Q1'in yerini alır), kurulum daha fazlasını sabitleyebilir; her kurulum ayrıca hub olabilir.
- **Cevaplar:** H-Q2 alternatifi (aynı yayıncı anahtarıyla gelen güncelleme terfiyi taşır; AI yayıncı anahtarları yine `candidate` başlar); H-Q4 evet (her kurulum hub olabilir, varsayılan kapalı, dışa açık dinlemede TLS); H-Q5 alternatifi (iptal listesi bayatlarsa kurulu öğeler de seçimden çekilir, taze doğrulanmış liste geri getirir); H-Q6 evet (skill'ler MCP Skills eklentisiyle); H-Q11 evet (hub yönetimi ve moderasyon rolleri yalnız kişinin); H-Q12 alternatifi (aynalar kapalı); H-Q13 evet (ilk hub komutunda bağlanma kartı, o zamana kadar ağ trafiği yok); H-Q14 kök anahtar beş kişiden üçünün imzasıyla, ilk moderasyon ekibi en az üç kişi (ikisi kıdemli).
- **Lead'in önerildiği gibi tuttukları (owner açıkça cevaplamadı):** H-Q3 (yayın dışarı veri çıkışıdır, hedef ve içerik özeti görünür, sır bulunursa reddedilir), H-Q8 (hub'a kullanım ya da başarı verisi gitmez), H-Q9 (AI inceleyici imzası yalnız güvenilen AI anahtarından sayılır, insan incelemesinin yerine geçmez), H-Q10 (hafıza derslerinden türeyen içeriği yalnız kişi, tam metni görerek yayınlar).
- **Açık:** H-Q7 alan adı ve H-Q14'teki isimler ile hukuki iletişim adresi owner'ın 2026-10-26 (Pazartesi) kararıdır; o güne kadar registry'de yer tutucu durur.
- **Zamanlama:** owner önce "Hub tasarımı şimdi, kod betadan sonra" dedi; aynı gün MVP kuralıyla (aşağıda) Hub'ı mevcut programa aldı; 20:12Z'de Hub'ın ayrı sürüm **alpha.56** olmasını kabul etti. alpha.55 Hub kodu içermez; S8-HUB tasarımı alpha.56'nın girdisidir. Owner 2026-10-24'te kapsamlı denemesini yapar; alpha.56 planı ondan sonra gözden geçirilir.

<a id="mvp-yok-2026-10-23"></a>

### MVP yok

Owner: "MVP tasarlamıyoruz, sistem mimarisi ve ürün tasarlıyoruz." Kural (her şerit için bağlayıcı): karar verilmiş iş eksiksiz kurulur (gerçek bağlantı, tüm durumlar, testler, EN/TR metinler, belge bilgisi) ve evrimleşecek biçimde tasarlanır (sürümlü sözleşmeler, registry'ler). Karar verilmiş bir parça lead'e söylenmeden "sonraya" bırakılmaz.

### Paket satır tavanları (alpha.55)

Çekirdek katmanlar paket satır bütçelerini aştığı için owner 2026-10-23'te tavanları adım adım yükseltti: adapters 30600 ve composition 8200 (`392bbedcf`, alpha.54'te de `d72f2ba8c`), composition 9000 (08:28Z, `0a9c4b4b8`), adapters 32000 (alpha.54 main birleşmesi, `1764a2538`), adapters 33500 (20:28Z, `54f7f21d6`) ve composition 9800 (20:39Z, `67170359b`). Tavanlar `arch.json`'dadır ve alpha.54 ile alpha.55 main'de buluşunca yeniden ölçülür.

<a id="model-bagimsizligi-2026-10-23"></a>

### Model bağımsızlığı (genel kural)

Owner: "model bağımsız … tüm işlerimiz bu şekilde." Her mekanizma parametriktir: yeni bir model yalnız veri güncellemesiyle (katalog satırı ve model rol/tier satırı) çalışır; mantıkta model kimliği ya da model ailesi adı yazılmaz. Model rol/tier registry'si (`model_roles`) tier ve rolün tek sahibidir; tier ve rol katalog satırına yazılmaz. Kesin model kimlikleri kabulde sabitlenir ve mühürlenir. Yukarıdaki değerlendirici kuralı bu genel kuralın bir uygulamasıdır. alpha.55'te: kaynak koddaki string'lerde model ailesi adı denetimi (G5), API kanallarının fiyat ve rota bilgisinin katalog verisinden gelmesi (M4), yeni bir model için tier ve rol kartı (M2) ve WorkClass aday listelerinde rol seçicileri (M3).

<a id="owner-kararlari-2026-10-24"></a>

## Owner kararları — 2026-10-24: Brain giriş dizini (s3c), telemetri yönü, alpha.55 birleştirme ve yayın

Kaynak: ana oturum (lead 4d4830b2) AskUserQuestion turları ve owner mesajları, 2026-10-24; Jev kayıtları dış `proof/S3-OWNDIR-JEV-2026-10-24/` (giriş dizini) ve `proof/ALPHA55-2026-10-24/jev/` (birleştirme). Bu bölüm owner'ın kendi sözlerini ve seçtiği seçeneği tutar; bir kabul ya da beta kararı değildir.

- **Q-H1 güncellemesi — Brain giriş dizini (s3c):** owner: "brain .deckent klasörünü kullandıramaz mıyız claude ile aslında claude subs limitinden çalışmasını sağlayalım headles olarak ama .deckent yollarını kullansın". Seçim: "Deckent klasörü (Önerilen)" (Jev `1d5e4879`, 0,92 / 0,49). 2026-10-23 Q-H1 cevabının (standart `~/.claude`) yerini alır: Brain kişinin `~/.claude` dizinini kullanmaz; global durum kökünde Deckent'e ait `headless/logins/claude` giriş dizini (0700, yedeklenmez, Deckent içindeki dosyaları okumaz) `deckent models login --connection claude-cli-subscription [--sso]` ile kişinin kendi CLI girişiyle doldurulur; `--config-dir` kişinin açık istisnasıdır. Çalışma yine kişinin Claude aboneliğinin limitinden gelir. Uygulama alpha.55'tedir ([CHANGELOG-alpha.md](../../../CHANGELOG-alpha.md) "Brain login (s3c)").
- **Telemetri yönü:** owner: "telemetriyi ürünün core tarafında toplayacağız enterprisede kapalı olacak ama telemetri ve data verirse deckent kullanımında indirim yapmayı düşünüyorum … core tarafında açık gidecek isteyen kapatabilir kurulum ve sözleşmeye bunu şeffaf olarak yazarız amacımız verileri değil deckenti geliştirmek". Tasarım bekliyor (dış `proof/ORCHESTRATION-2026-10-24/S10-S11-DESIGN.md`); kod yok. Lead notu: Hub H-Q8 (hub'a kullanım ya da başarı verisi gitmez) hub'a özgü kalır; Core telemetrisinin içeriği ve kapatma yolu tasarımla owner'a gelir.
- **Deckent Hub:** ayrı sürüm alpha.56; Verhex'in işlettiği merkezî, moderasyonlu hub. İlk kullanım kartı (H-Q13), kök anahtarın beş kişiden üçünün imzası ve en az üç kişilik (ikisi kıdemli) moderasyon ekibi (H-Q14) [2026-10-23 kaydındadır](#deckent-hub-2026-10-23); owner 2026-10-26'da yalnız deckent.ai alınmasını ve Hub'ın hub.deckent.ai olmasını seçti; dağıtım ve halka açılma ayrı kapıdır. İsim atamalarına dair tamamlanma kanıtı bu doküman diliminde yoktur.
- **alpha.55 birleştirme ve geçiş:** owner "Birleştir ve geç (Önerilen)" seçti (Jev `98d45458`, 0,78 / 0,47). PR #113 `f1aba6e28` olarak birleşti; alpha.55 yayımlandı (2026-10-24), defter v70 ([COMPLETED-PLAN](../../../COMPLETED-PLAN.md)).
- **MVP yok kuralının owner metni (2026-10-23):** "Kod betadan sonraya kalamaz biz mvp tasarlamıyoruz … işleri bitirici olarak ele al geliştirilebilir evrimleştirilebilir". Kural [MVP yok](#mvp-yok-2026-10-23) bölümündedir; bu satır yalnız owner'ın kendi sözlerini ekler.

<a id="test-disiplini-2026-10-24"></a>

- **Test disiplini (2026-10-24):** owner: "bu kadar test üretilmesini onaylamıyorum test konusunda doğru ilerlemiyoruz kaprthy discipline ve ponytail skill ideallerini benimseyelim test konusunda. test revizyonu ve devrimi yapacağım." Ponytail = github.com/dietrichgebert/ponytail (MIT). Owner seçimi: Deckent'e uyarlanmış skill (`deckent-lean-change`) şimdi, aynı disiplin alpha.56'da işçilerin seçebileceği imzalı bir katalog skill'i olarak; genel eklenti kurulmaz (Jev `6702986c`, 0,92 / 0,39). Kural: yeni önemsiz olmayan mantık (dal, döngü, ayrıştırıcı, para, güvenlik ya da yetki) tek odaklı test ya da assert öz-denetimi bırakır; önemsiz değişiklik test istemez; önce var olan test dosyası genişletilir; satırların her biri ayrı gerçek risk değilse `it.each` çoğaltması yok; gerçek risk başına bir negatif; test sayısı ilerleme değildir. Test revizyonunu owner yönetir (Codex analizi).

<a id="owner-kararlari-2026-10-26"></a>

## Owner kararları — 2026-10-26: alpha.56 kurulum, Hub ve kaldırma

Kaynak: dış `proof/ALPHA56-2026-10-24/PLAN-B-OWNER-TEST.md` tarihli owner bölümleri ve `U10-PUBAI-NODES.md`. Bunlar karar kayıtlarıdır; alpha.56 teslimi ve ayrı kabul sınırları [COMPLETED-PLAN](../../../COMPLETED-PLAN.md) içinde tutulur. Sözleşme kaydı [mimari karar günlüğündedir](../architecture/decisions.md).

- **Hub:** yalnız deckent.ai alınır; Hub hub.deckent.ai olur. Varsayılan ağ bağlantısı ya da H9 halka açılma bu seçimden doğmaz. H6 destek dosyalı skill'ler tipli ret olarak kalır (C); yalnız SKILL.md yolu çalışabilir. Destek dosyalarını açmak yeni owner turu ister.
- **U9-6/7:** Codex app-server yalıtılmış işçide kalır (b); host app-server yolu kapalıdır. Özel dar relay yalnız bağlı uygulamanın model trafiğini taşır; token kişinin deposunda, rıza açık ve kayıtlardadır. Etkinleştirme gerçek binary/N1 kanıtına kadar HOLD'dur.
- **U4E:** G1 kişi `coding.first-commit` hakkı; tam içerik sır taraması, kişi kartı ve kalıcı makbuz, kurulum kapısı değildir. G2 etkileşimli standart kurulum seçilen profilin varsayılanlarını yönetilen yoldan uygular; başsız `init --yes` yetki beklemesiyle biter, ilk tanıklı açılış tek önizleme/onayla tamamlar. V17 ilk commit, v18 kaldırma haklarını taşır; eski kurulum yalnız açık yükseltmeyle değişir. Yeni kurtarma/Nervous kuralı için şablon sürümü gerekmemesi sorusu AÇIK kalır.
- **U10 ve PUB-AI:** kaldırma ve AI kurulum rehberi/llms.txt alpha.56 kapsamındadır. Rehber npm paketinde EN/TR gelir, README'den bulunur, komut/bayrakları katalogla denetlenir. Site/npm yayını ayrı iştir; temiz bağlam AI taze klasör denemesi lead kanıtıdır.
- **U10 son kararları:** imajlar tam kullanım-referansı sözleşmesine kadar korunur; kart kesin elle kaldırma adımını gösterir. Yarım son purge yalnız kalan baytlar ve silme yetkisi yeniden doğrulanınca sürer; belirsizlikte dosyalar ve yönetilen geri yükleme yolu kalır. Silme yalnız sahipliği ve geri yükleme kapsamı kanıtlı dosyalardadır; şirket saklaması ve hazır olmayan klasörler korunur. Taşınmış/güvensiz yetki dosyasında başlamadan durulur; kişi veriyi koruyan kaldırmayı seçebilir. macOS/Windows servis kaldırması elledir.

### Alpha.56 karar tamamlaması — 2026-10-26/27

Kaynak: DOCS-A56 owner kartı, dış `proof/ALPHA56-2026-10-24/PLAN-B-OWNER-TEST.md` son owner/lead bölümleri ve aynı paketin `jev/*.decision.json` kayıtları; koşullu onayın metni retained alpha.56 owner-test lead kaydında; beş fork kararı `feedback-full-verify-batched.md` son owner kaydında. Jev tavsiyesi owner kararı veya bağımsız kabul yerine geçmez.

- **U10 ürün yönü:** native kurulum klasör başınadır; görünür kurulum adı/ID ve ad yazarak onay yoktur. Yanlış/yabancı/tahmin edilmiş yolu asla silme; ürünü esas alan kaldırma kişi kartı, gözlenmiş sahiplik, saklama ve yedek/geri yükleme kanıtıyla yürür. İmajlar ve kanıtı eksik kaynaklar korunur. Önceki dört U10 keep/purge kararı aynen yürür.
- **Tam doğrulama:** owner'ın 2026-10-26 ~23:15 kaydı tam verify koşularında `VITEST_MAX_FORKS=5` der; hedefli koşu iki fork, toplam bellek en çok 16 GB ve suite sırasında build yok. Bu belge kural/config değiştirmez. Kanun 7'deki dört-worker varsayılanıyla kayıt farkı lead'e bildirildi; beş-fork hedefli koşuların DELTA4'teki sapması kapanmış sayılmaz.
- **Koşullu birleştirme ve geçiş (2026-10-27 ~01:05 yerel):** owner “Okeydir o zaman her şey yeşilse birleştirme canlı/n1 geçişleri onay verildi.” dedi. PR #117'nin birleştirme ve bu sürümün geçiş onayı, aynı adayın bağımsız incelemeden geçmesine, yerel tam doğrulamaya ve başarılı hosted CI'a bağlıydı. Onayın kapsamı bu sürümdü.
- **Politika yükseltmesi (2026-10-27):** Alpha.56’da operatör v16–v18 politika yükseltmelerini açıkça uygular. Kurtarma kuralı ve şablon sürümleme sorusu v17/v18 sonrasında da açıktır.
- **Lead kararları owner cevabı değildir:** FIX9 imaj kartının hazır imajı/arka plan build'ini önseçmesi ve tek kurulu scope'u `init --yes` ile yeniden kullanması; FIX11 kökten imzalı online anahtar delegasyonu (90 gün/5 dk registry varsayılanı, yank yeni içeriği de durdurur); bubblewrap 0.13.0'da kalma ve 0.13.1 imzalayan değişikliğinin ayrı güven kararını beklemesi. Ayrıntı ve kaynak [mimari karar günlüğünde](../architecture/decisions.md).

<a id="kaldirma-v2-2026-10-27"></a>

## Owner kararları — 2026-10-27: UNINSTALL v2 (K1–K7)

Kaynak: dış `proof/UNINSTALL-V2-2026-10-27/` (JOURNEY r2, LAW-AUDIT ve LAW-AUDIT-2 PASS, Jev `94a574c1`). Owner her satırda önerilen koşul setini kabul etti. Sözleşme kaydı [mimari karar günlüğündedir](../architecture/decisions.md).

- **K1 (U10-3'ü açıkça yeniden açar):** "Her şeyi sil" proje `.deckent` klasörünü de kapsar; yalnız registry layout üyeleri, `lstat`/`O_NOFOLLOW`, realpath kapsaması ve `nlink==1`; VCS'in izlediği ve tanınmayan dosyalar kalır ve listelenir, klasör yalnız boşsa silinir; önce audit zinciri dahil doğrulanmış, plana bağlı yedek; makbuz, tombstone ve final-tail kurtarma kökünde. R31 kalkar.
- **K2:** işçi imajları elle kalır (U10-1 aynen); kart kesin komutu yazar.
- **K3:** governed force: kişi kendi yetkisiyle iptal eder, reddeder, geri çeker; politika, saklama, sahiplik, yol, yedek ve tanık aşılmaz; kilit çalma ya da süreç öldürme yok; bekleme config'den, sınırlı ve sonraki adımlı; D1/D2 farkında dur; belirsiz ve tutulan kalemler kapatılmaz, makbuzda ve yedekte adıyla kalır, yeniden açılışta uzlaştırılır; yönetilen kapsamda belirsiz etki varken veri silinmez.
- **K4:** Deckent'in kaydetmediği `--user` birimi yalnız ayrı rıza `--disable-unit` ile: ana süreç describe ile bu kurulumun servisi, cgroup'ta başka süreç yok, önceki durum ve geri alma komutu makbuzda, birim dosyası değişmez, Also=/Alias= varsa yalnız komut; sıra yönetişimli kapanış → yokluk → `--now`; `systemctl` mutlak yoldan, kabuksuz. Aksi halde komut ve `UNINSTALL_SERVICE_RUNNING`.
- **K5:** program yalnız komutla yazdırılır; komut çalışan girişin gerçek yolundan türetilir, kanıtsızsa genel yönerge.
- **K6:** `--yes` yalnız son kartı atlar ve D0'a bağlıdır; tanık, AI/MCP/CI tabanı ve engeller kalır; plan gövdesi yine yazdırılır; parola yalnız gizli istemle; `--json` hep önizleme; plan değişirse dur.
- **K7:** veri silen her kademede zorunlu, parolalı yedek (`--no-backup` yok), 0700/0600; oluştur → doğrula (audit dahil) → plana bağla → sil; doğrulanamazsa hiçbir şey silinmez; konum registry/korumalı config kurtarma kökü, proje klasörünün ve silinen global evin dışında; kişi silene kadar kalır.
- **UX (owner, bağlayıcı):** kademeli menü (verileri koru varsayılan; bekleyen işleri koru yalnız bekleyen iş varken; her şeyi sil yedekle), her adımın aynı CLI ikizi; bütün denetimler onaydan önce; silinecek bir şey yoksa onay sorulmaz; kart önce silineceği, sonra kalanı ve nedenini söyler; tek başlık; çalışan servis "servis çalışıyor"dur, "iş aktif" değil; >64 geçmiş reddi düzeltilir; `--purge` → `--all` iletisi; EN/TR.

<a id="beuser-2026-10-27"></a>

## Owner kararı — 2026-10-27: kabul = kişi/kurum yolculuğu (BeUser)

Neden: alpha.56 `deckent uninstall` ~12 bin test ve güvenlik incelemesinden geçti ama ilk gerçek kullanımda beş yerden kırıldı; dar kartlar kendi testleri ve incelemesiyle kabul ediliyor, sürümden önce kimse kişinin yolunu yürümüyordu. Owner: “Önerini kabul ediyorum, iş metodolojimize bunu ekle: kabul = kullanıcı / kurum yolculuğu; dar kapsamdan sonra toplanmış sürümün durumu … sürekli test koşmak yerine bu süreçleri yazdıktan sonra AI araçlarına test ettirelim — hermetik test yerine BeUser mekanizması. Bunu skill haline getirelim.”

- Bir yüzey kurulmadan önce yolculuk haritası (her başlangıç durumu, menü seçimi ve CLI bayrak ikizi, sonuç, sonraki adımlı ret; solo ve kurum kişileri) kanıtlanmış araçlardan türetilerek yazılır.
- Dar kartlar indikten sonra toplanmış sürüm adayında, tercihen yazardan farklı üreticinin AI ajanları kişiyi canlandırarak gerçek kurulumda her dalı yürür; transkript ve dal başına hüküm saklanır. Yüzey ancak her dal yeşil yüründüğünde biter.
- Hermetik testler gerçek riskler için yalın regresyon korumasıdır; CI zorunlu kalır, kabul modeli değildir ve yürüyüşün yerine toplu test koşulmaz. Doğrulama sıklığı Kanun 7'dedir.
- Paketteki bir yüzeyde bulunan eksik aynı pakette düzeltilir, ertelenmez.
- Owner düzeltmesi (aynı akşam, bağlayıcı): “BeUser bunun adı bu, baştan sona AI yürüyecek ki o bana feedback versin; ben zaten uğraşmadan o fark etsin.” Yürüyücü, kendi kurduğu atılabilir BeUser sandbox kurulumunda kişi adımları dahil her dalı persona olarak yürür (`synthetic-person` etiketi; gerçek onay kanıtı değildir); canlı, N1, owner projeleri ve müşteri sistemlerinde kişi ve AI tabanları aynen geçerlidir. Owner adım yürümez, raporu okur.
- Yöntem `deckent-beuser` skill'idir. BeUser'ın Deckent ürününe alınması (persona popülasyonları, teslim kabulüne yerleşme) ayrı bir ürün paketidir; owner aynı gün tasarımını istedi, owner kararlarından sonra planlanır.

<a id="ker17-mcp-deck-grant-2026-10-28"></a>

## PRE-8 değişikliği — 2026-10-28: MCP `$DECK:` anahtarı proje iznine bağlı (KER-17)

Kaynak: BeUser taraması (Kerem, KER-17). `secret revoke` sonrası (izin yok) kişisel bir MCP sunucusu `$DECK:` anahtarıyla bağlanmaya devam ediyordu.
Sebebi PRE-8'deki "MCP sunucu sırları buraya gelmez" istisnasıydı. Temiz bağlamlı kanun denetimi (`LAW-AUDIT-KER17`, koşullu PASS) ve
Jev b3561803 (0,95) sonrasında lead GO verdi (seçenek b). Gerekçe owner'ın PRE-8 modeli: "Yönetici o projede izin vermediyse proje ana kasadaki
anahtarı kullanamaz."
- Kişisel dosyadaki (user ve local kapsam) MCP sunucusunun `$DECK:AD` anahtarı, sağlayıcı anahtarıyla aynı tek proje kimlik bilgisi kararından geçer.
  Bu karar tur başlangıcında, `mcp` komutunda ve güven kartında uygulanır. Ana kasa anahtarı yalnız bu projenin izniyle kullanılır.
- İzni olmayan sunucu başlamaz; çalışan sunucu bir sonraki turda emekliye ayrılır. Tur, anahtarı ve `deckent secret grant AD --scope S` komutunu söyler.
  `secret list` "kullanan", silme ve geri alma kartları ve doctor bu MCP sunucularını adlandırır.
- Reddedilenler: yalnız local kapsamda izin istemek; yalnız metin düzeltmesi.
- Yükseltme bedeli: her anahtar için her projede bir izin (doctor komutu söyler). Bilinen sınırlar belgesinde EN/TR yükseltme notu var.

## Owner kararı — 2026-10-28: terminalde çalıştırma yalnız "hiçbir şey kurulmamış" iken ve kartla (seçenek A)

Kaynak: BeUser 2. tur (Deniz, Mert, Ayşe) ve temiz bağlamlı kanun denetimi `LAW-AUDIT-DR2-01` (HOLD). Owner seçenek A'yı seçti (Jev 46317275).
- K1: `/do` reddinden sonra terminalde çalıştırma yalnız `RUN_ADMISSION_NOT_CONFIGURED` (iş türü/havuz hiç yok) için önerilir. Brain kademesi
  (tüm varyantlar), etkin olmayan işçi kanalı ve işçi ataması kendi reddini ve sonraki adımını gösterir; asla burada çalışmaz.
- K2: havuz bekletmede ise (ya da şirket politikası arka plan işini durdurmuşsa) hangi kod önce gelirse gelsin geçiş yok; bekletme okunamazsa da yok.
- K3: uygun kodlar kayıt verisidir (`engine/core/run-proposal/internal/local-run.json`); profil/şirket politikası geçişi kapatabilir
  (`permission-defaults` satırında `localRunFallback: "closed"`). Terminal kartı, CLI/MCP/SDK ve onboarding ön duyurusu aynı host cevabını okur
  (`configuredLocalRunOffer`); kapalıyken onboarding yerel çalışma vaat etmez.
- K4/K5/K6: her seferinde, her profilde etkiden önce kart: neden · "değişiklikler doğrudan bu klasöre yazılır; arka plan işi, teslim kartı ve geri
  alma yok"; seçenekler Burada çalıştır · İşçileri kur (/setup'ı işçi adımlarında açar; klasör işçi alamıyorsa nedeniyle kapalı) · İptal; Esc = İptal (hiçbir şey çalışmaz). Team/Enterprise varsayılanını owner sonra belirler.
- K7: `setup.question.policy` EN/TR MODES-3'e hizalandı; `WORKER_ASSIGNMENT_NONE` metninden terminal vaadi çıkarıldı.
- K5: her geçişte şimdiki zaman satırı; tur sonunda değişen dosyalar listesi gerçek çalışma ağacı farkından (önce/sonra, sertleştirilmiş Git),
  modelin kendi sözünden değil; okunamazsa "okunamadı" denir, "değişiklik yok" denmez.
- Çalışma olağan yönetilen terminal turudur (aynı araçlar, mod, sandbox alanı, onaylar ve denetim kaydı).
- K8: owner kararı + ARCHITECTURE karar günlüğü satırı; Deniz/Mert/Ayşe r3 yürüyüşü bu koşullarla exact binary'de (ret kodu başına bir yol,
  bekletme altında, Team standart'ta Esc). Bu yürüyüş kapanış kanıtıdır; yazılmadan K8 kapanmış sayılmaz.


## Owner kararları — 2026-10-28: BeUser E-05 Hub kurucu aileleri

Kaynak: dış `proof/BEUSER-SWEEP-2026-10-27/LAW-AUDIT-E05.md` (temiz bağlam kanun denetimi, K1–K8) ve lead'in BEUSER-FIX-2 atama mesajı.

- **hub-trust (owner, 2026-10-28):** “yalnız kişiye” — evet. Kişi kartla `hub-trust` ailesini alabilir: `hub` kaynağında `sources.add`,
  `sources.remove`, `refresh`, `install`, `update`, `uninstall`; yalnız adı verilen kişiye, `ids`/`scopes` = seçilen scope, `allow`.
  Her komutun kendi kişi kartı kalır; AI/MCP'ye asla (`sources.*` AI tabanında).
- **hub-read (lead kararı, Jev bfba048a):** `inspect`, `search`, `export` aynı kurallarla. Yayıncı eylemleri (`publish`, `yank`, `revoke`)
  hiçbir kurucu ailesine girmez. Varsayılan kaynak ve halka açılma (H9) bu kararın dışındadır.
- Şablon değişmez (v18 kalır); aileler `deckent init policy --scope <id> --owner-baseline hub-read,hub-trust --apply` kartıyla verilir.

## Owner kararları — 2026-10-28: BeUser teslim ve proje talimatı

Kaynak: lead'in BEUSER-FIX-2 atama mesajları (Jev c10e0946, c6c1182a).

- **AYSE-19 proje talimatı güven penceresi (owner, 2026-10-28, Jev c6c1182a):** pencere kalır, ama dosya içeriği (digest) başına bir kez
  sorulur ve kişinin cevabı, ret de dahil, içerik değişene kadar hatırlanır; otomatik güven yok; sözleşme değişmez.
- **M-33 teslim bekleyen sonucu bırakma (owner, 2026-10-28, Jev c10e0946):** Seçenek 1. Ek ve yalnız kişiye ait audit konusu
  `delivery-dismissed {runId, taskId, attemptId, action: dismiss|restore}`, terminal tanığıyla. /deliver ve monitor bırakılan görevi
  gizler; /deliver içindeki "bırakılanlar" listesi ve `deckent task integration-restore` geri getirir. Yama ve gözetim (custody)
  değişmez; ledger/run şeması ve göç yok.

## BeUser B1 uygulama sınırları — owner 2026-10-29

Owner'ın B1 planına son eki: O-1 mutlak yasağı korunur; sealed BeUser ledger yedeklenmez/restore edilmez/export edilmez, yedek gerektiren uninstall dalları adıyla unknown kalır. Private systemd yetki genişletmeden çalışmazsa unknown'dur, alpha.57'yi bekletmez. Paket tavanlarının kesin değeri birleştirmede ölçülen ihtiyaç + küçük pay olarak owner'a rakamla bildirilir; author tavan yükseltmez. Bu kararlar implementation/gerçek realm/bağımsız kabul sonucu değildir. Kaynak: dış proof BEUSER-B1-2026-10-28/OPEN-DECISIONS.md, son “Owner kararları — 2026-10-29” eki.

## Owner kararları — 2026-10-29: alpha.57 sonrası analiz

Kaynak: dış `proof/ANALIZ-2026-10-29/RAPOR.md` (temiz bağlam kanun denetimi 2. tur PASS) ve lead 6ea3ba88'in owner soruları; Jev 76c8e942, 392734ac.

- **Birleştirme:** alpha.56.1 (PR #119) ve alpha.57 (PR #120 + #121), hosted CI süre sınırlarında kırmızıyken (alpha.57'de bir denemede ayrıca RESTART-HUNT yarışı) owner sözüyle
  (“Şimdi birleştir ve geç”) birleşti; her biri tek sürümlük istisnadır, kural değişmez.
- **CI:** 16 dilim kalır; süre ağırlıkları tazelenir, kayma bekçisi ve sürüm prosedüründe ağırlık tazeleme adımı eklenir, model-activation
  testi bölünür; tazelemeden sonra ölçülen pay %20'nin altındaysa 20 dilim. Zaman aşımları yükseltilmez.
- **Sıra:** 1 CI + tanı → 2 belge turu → 3 evet/hayır tuş kuralı → 4 BeUser başlangıç durumu → 5 Node 26 → 6 harcama kayıtları.
  3–4 bitince yalnız walk16'nın üç yolculuğu yeniden yürür; 2026-10-28 BeUser durdurması başka turlar için sürer.
- **Node 26:** Sonraki sürüm adayının tek tam doğrulaması Node 26.13.0 LTS ile koşar.
  Bakım ekibinin kurulumlarına ait geçiş adımları özel kayıttadır.
- **Envanter:** PUB-TRACK, KABUL-DEGERLENDIRICI, KUYRUK-KABUL, TEST-PERF-KOSUL, CORE-N1 yalnız PLAN gelen kutusuna; kabul edilmiş iş değil.
- Açık: panel sorularında Enter=iptal korunsun mu (sorulmadı).

## Owner kararları — 2026-10-29: beta envanteri R2 ve paket 1

Kaynak: dış `proof/BETA-ISLER-2026-10-29/` (`PAKET-1/OWNER-DECISIONS.md`, Opus yan oturum 924cbc28'in dört sorusu); kökteki `beta-isler.md`
ve `opus-beta-isler.md` Git'te izlenmezdi ve 2026-11-02'de depo dışına (`archive/root-2026-11-02/`) taşındı; birleşik envanter dış lead kaydı `proof/BETA-INVENTORY-2026-11-02/MERGED.md`.

- **Yürütücü:** paketi bu yan oturum ayrı worktree/dallarda yürütür, hedefli testleri koşar ve lead'e devreder; push ve merge yok.
  2026-10-10 "lead tek geliştirme yetkilisi" kaydına yalnız bu paket için açık istisnadır. Birleştirme, Astra isteği ve canlı/N1 geçişi lead'de kalır.
- **Eşzamanlılık:** aynı anda en çok 4 ajan; test/build tek ağır kilitle (flock) sırayla, 16 GB sınırı içinde.
- **İlk paket:** küçük, çakışmasız işler: F1 uninstall yardım metni (4 yer), F4 TR sürdürme komutu, F6 Hub ret metni, F3 MCP/SDK servis
  kapatma koruması, belge uzlaştırmaları (ARCHITECTURE uninstall paragrafı, Codex Ç3/Ç8/Ç10) ve dosya boyutu ölçü kilidi (PLAN Sıradaki 12,
  ilk adım). F1/F3/F4/F6 böylece iş olarak kabul edildi; F2 ve F5 bu pakette değil.
- **Native birimi:** kişi-gün, kaynaktaki gibi ([native-platforms](../plan/native-platforms-2026-10-21.md): macOS 60–110, Windows 110–190 kişi-gün).

## Owner kararları — 2026-10-30: alpha.59 paket 1

Kaynak: dış `proof/ALPHA59/PAKET-1/CARD.md` (owner turları 1–4, kanun denetimi ilk tur HOLD, yeniden denetim PASS) ve lead 6ea3ba88'in owner soruları.

- **Açılış hızı:** P1 (günlük doğrulama önbelleği, custody denetimleri her çağrıda) + P2 (açılış başına tek onboarding gözlemi) ilk iş; P3 (önce çiz) ayrı kart.
- **Model kartı:** Esc · Later kalıcı; durum satırı notu ve komut `/setup` (`/models` diye bir komut yok); model ertelenmişken gönderilen mesaj
  taslak kalır ve model kartı açılır.
- **İzleme komutları:** terminal `/watch-workers`, `/watch-runs`, `/watch-stop` kaldırılır; bilgi `/tasks` ve `/runs`'ta; CLI `deckent workers watch` kalır.
- **Kart kopyalama:** kart metni kopyalanabilir; fareyle seçim birincil, Ctrl+Y hızlı kopya; tek yazar host `clipboardRequest`; maskeli değer,
  token ve cihaz kodu kopyaya girmez; kopya tuşu onay değildir. Tam ekranda bölünmemiş OAuth URL satırı şimdilik gerekmez.
- **BeUser denemesinin bulguları:** BeUser harness settle kuralı (L4) ve ürün sürtünmesi (uygulanıyor göstergesi, sessiz tuş düşmesi yok, kartlar üst üste
  kalmaz; L5) bu pakete; ardından üç yolculuk yeniden yürünür.
- **Araç çağrıları:** ardışık okuma çağrıları tek satır, ayrıntı fare tıklamasıyla açılır (Ctrl+O değil); hata, onay ve yazma ayrı satır.
  Fare olmayan satır içi düzende özetin altında çağrılar da görünür (kabul).
- **Dependency watch:** günlük çalışır.

## Owner kararları — 2026-10-31…2026-11-01: alpha.60 paket 2 ve alpha.61

Kaynak: dış `proof/ALPHA60/PAKET-2/PLAN.md` (owner satırları; saatler lead'in yerel saatidir). 2026-11-02 için yeni owner kararı kayıtlı değil.

- **Paket 2 sırası (2026-10-31):** P5b paketleme ve zod 4 (Z2) alpha.60'ta ve en sonda; Z2 kapsamında Standard Schema + JSON Schema sıkılık kanıtı kabul; Qwen (16) ve MCP 20c/20d alpha.60'a, Qwen canlı kabulü owner vLLM'i açınca.
- **Bütçe:** başlangıçta adapters 40000 / composition 12250 / domain 11000, test 8000 + lead'de gerekçeli +25; sonra walk ön koşulları ve Z2 ile adapters 40500, composition 12500, domain 11250 (2026-11-01). Birim 2000 kalır; silinen test adıyla listelenir, hata yolu/güvenlik testi silinmez.
- **Terminal girişi:** Ctrl+Enter çalışan tura satır ekler (kitty klavye protokolü; desteklemeyen terminalde Alt+Enter), Enter sıraya alır, ekleme onay/şahit kartını asla yanıtlamaz; `/uninstall` açıklama penceresi + kopyalanabilir `deckent uninstall`; bilinmeyen komutta en çok bir en yakın öneri, Türkçe takma ad yok.
- **Talimat ve CLI yolu:** AGENTS.md, yoksa CLAUDE.md; `@` içe aktarma (göreli, en çok 5 derinlik, döngü engeli, depo dışı tek seferlik kişi kartı); DECKENT.md üretilmez. Kişinin verdiği CLI yolu saklanır, her çağrıda yeniden çözülür.
- **BeUser:** persona sabrı Ayşe 45 sn, Mert 30 sn; `beuser.limits` yalnız daraltır (kişi kartı), journey profili v4 (v2/v3 okunur); tek komut yürüyüş; yürüyüş 4 yolculuk, Claude yargıç (`reduced` etiketi kabul), yürüyücü tavanı 4; walker ve yargıç her bağlı modeli kullanır.
- **/provider:** ayrı Deckent giriş dizini varsayılan; system/ai ilk bağlantıda işaretsiz, MCP asla.
- **Açılış ve tema:** yanıtsız terminalde ilk kare temayı en çok ~0,25 s bekler (ölçülen +0,24 s), nötr ilk kare önerisi reddedildi. WL (workline yük bölme) alpha.60'a girmişti, sonra tuş takılması alpha.61'e kaldı; Z2: ilk kare +46/+48 ms ve servis hazır +130/+273 ms kabul (güvenlik önceliği), uzunluk sarmalayıcı maliyeti alpha.61 açılış işine. Açılış kabul ölçümü (n=5): sıcak ilk kare 0,40 s, soğuk 0,41 s; sıcak <0,3 s hedefi ve tuş takılması alpha.61 ilk işi.
- **Domain:** headless-rejection v4 `process-exit` varyantı onaylandı (ledger değişmez). zod 3 kabul kümesini koruyan doğrulayıcı `domain/core/primitives`'e taşınır, platform kendi kopyasını tutar, eşitlik testle korunur (mimari istisna yok).
- **Z1 sınırı:** düğüm sınırı araç başına; plan araçları config admission.graph'tan hesaplanan sınır (~51k), diğerleri 4096; heap ölçülüp kayıtlı tavan.
- **Bağımlılık:** fast-uri kabul edilmiş riski MCP SDK 2.4.0 taşıyıcılarına aynı bitişle (2026-11-21) taşındı; gerçek MCP istemci dumanı GREEN (2026-11-01), SDK 2.4.0 kalır.
- **Kapsam (2026-11-01):** F11 (delegatedUse kişi şahidi) alpha.60'a; WALK22 sonrası ürün hataları (F12 `/help`, F13 beuser-self kartı) alpha.60'a; F14 Codex abonelik tek seferlik çağrı hatası ürün hatasıdır: önce hata metni kaydı, sonra owner onaylı tek kontrollü çağrı, sonra düzeltme (allowlist genişletmesi ayrı güvenlik kararı). 23:00: alpha.60 kapsamı dondu (yalnız güvenlik/veri kaybı istisna); owner terminal testi ve dört yolculuk yeniden yürüyüşü betadan önceye. Alpha.61 kapsamı BeUser bitiş sinyali, değerlendirici girdi kırpma + hata kodu bölme, O-B1 yolculuğu; açılış/zod perf ve TL üreticileri alpha.61'e sığmazsa beta listesine.

<a id="owner-kararlari-2026-11-02"></a>
## Owner kararları 2026-11-02

- **alpha.62 kapsamı (owner terminal testi sonrası):** abonelik girişi düzeltilir. /provider'da yalnız "Claude ile giriş" ve "ChatGPT ile giriş" kalır; Codex işçi kullanımı ChatGPT girişinin bir kullanımıdır. Cursor betada düzelir.
- **İlk iş:** kurulumdan çıkarıldı; kurulumdan sonra ayrı karşılama gelir. Bütçe yalnız API bağlantısında sorulur; abonelik ve yerel bağlantıda para bütçesi kapısı yoktur.
- **Bir kez kurulum (ONCE):** D1–D4 önerildiği gibi kabul edildi; uygulama alpha.62'de.
  - Ortak doğrulanmış kurulum kimliği; proje scope, policy, ledger ve runtime kayıtları ayrı.
  - Eski kurulumlar yerinde kalır; kişi tek kaynağı açıkça seçer.
  - Projeye geri alınabilir model kullanım izni (lease).
  - Scope başına API bütçe şablonu.
  - ARCHITECTURE proje/kurulum kökü tarifi bu kararla uzlaştırılır.
  - Kanun denetimi PASS (yalnız MINOR).
- **Claude aboneliğiyle terminal sohbeti:** alpha.62'ye eklendi. Sınırı Anthropic legal-and-compliance koşullarıdır: değiştirilmemiş binary, kişinin kendi girişi, Deckent token'a dokunmaz. İlk teslim yalnız metin; araçlı sohbet ayrı tasarım ister.
- **Codex analiz devri (ekosistem ve operasyon):** plana işlenir; uygulama her madde için ayrı owner kabulü ister → [ekosistem-ops](../plan/ecosystem-ops-2026-11-02.md).
- **SUPERAGENT-FIKIRLER (SA-1…SA-5):** beta opsiyonel olarak plana eklenir.
  - Sırası verilmedi; beta kapısı değildir ve beta.1'i bekletmez.
  - 2026-10-23 "MVP yok / kod betadan sonraya kalmaz" kuralına owner'ın açık istisnasıdır.
  - Kanun denetimi r1 HOLD, r2 PASS.


## Owner kararları — 2026-11-02: CI hızı

- **CI-LINT-SPLIT:** lint kontrolleri `prepare` dışında, Node başına ayrı işte paralel; `required verify` lint başarısızlığını da reddeder; hosted `npm ci --prefer-offline --no-audit --no-fund` (PR #134, `e87212381`; ölçülen toplam 8:00–8:20 → 7:05, tek koşu 41442223301).
- **CI-WEIGHTS:** ağırlık sapma işi yalnız main push, gece ve elle koşularda; sapma uyarıdır, iş kırmızı olmaz; ağırlıklar o koşunun makbuzlarından otomatik yenilenip Actions cache'e yazılır, her `prepare` en yenisini okur. CI commit/push yapmaz; işlenmiş dosya tohumdur. 2026-10-29 sürüm adımındaki "kırmızı sapma sürüm PR'ını tutar" kuralının yerini alır.
- **Node matrisi:** PR'larda Node 24 ve 26 birlikte koşmaya devam eder.

<a id="bedrock-claude-2026-11-02"></a>
## Owner kararları — 2026-11-02: Bedrock üzerinden Claude

- **BEDROCK-CLAUDE:** şirketin AWS hesabı kurulduktan sonra (IAM kullanıcısı ve MFA, `aws login` profili, `eu-central-1`) owner, Claude'un Amazon Bedrock üzerinden bağlanmasını beta iş planına aldı: "bedrock üzerinden claude tarafını betada deneriz". Plan satırı PLAN Sıradaki 21. Yol ayrı ve açıkça seçilen bir sağlayıcıdır; mevcut abonelik/API yollarının yerine geçmez. İlk yüzey ve katman soruları uygulamadan önce owner'a gelir. Bu kayıt uygulama izni veya beta kabulü değildir.

<a id="owner-kararlari-2026-11-03"></a>
## Owner kararları — 2026-11-02 gece / 2026-11-03: alpha.62 yeniden testi ve alpha.63

- **Karşılama girdi yarışı (Astra 2987 R2):** dar düzeltme alpha.62'de: kart açıkken yazmak/yapıştırmak kartı "sonra" ile kapatır ve tuşlar sohbet satırına geçer; seçim tuşları kart çizildikten sonra koruma süresi kadar beklenir.
- **Kurulum kartlarında Enter koruması:** her onboarding kartında kart çizildikten sonraki `cardInputGuardMs` (registry, 500 ms) içinde gelen Enter/ok yok sayılır; "yazınca kapan" yalnız karşılamada; izin ve güvenlik kartları açık kalır.
- **Yeniden test bulguları:** Claude girişi ve sohbet OK. B klasörü kartı çıkmıyordu: ilk sıfır kurulum artık typed register yolundan, kişi tanığıyla kaynak olarak kaydolur; eski kurulumlar açık seçimle kalır (D2). ChatGPT (Deckent'in kendi oturumu) owner'ın WSL denemesinde tarayıcı onayından sonra tamamlanmadı, neden doğrulanmadı; satır betada.
- **Zamanlama:** alpha.62 hazır olanlarla çıktı (PR #136). **alpha.63 = abonelik paritesi:** Claude ve ChatGPT aboneliği Deckent içinde eksiksiz (araçlı sohbet, AI işçi, Brain, ajan/skill, model); "ChatGPT ile giriş" kişinin kendi Codex CLI girişidir; önce tasarım ve kanun denetimi. PLAN Sıradaki 22.
- **SA-6:** kanun denetimi HOLD, denetçinin kabul ettiği metinle Sıradaki 20'ye eklendi (beta opsiyonel; PROD-CMP A1/A4 ve PUB-AI eki).

<a id="owner-kararlari-2026-11-04-06"></a>
## Owner kararları — 2026-11-04…2026-11-06: alpha.63 gerçek hesap ve teslim zinciri

Kaynak: dış `proof/ALPHA63/PLAN.md` (owner satırları; tırnak içindekiler owner'ın sözüdür) ve `proof/ALPHA63/R-RESULTS.md` (owner'ın gerçek hesap yürüyüşü R1–R9q).

- **N1 işçi yolu (2026-11-04 gece; 2026-11-03 gecesi "N1 işçileri geçişten sonra da eski Docker yolunda kalır" kararının yerine geçer):** alpha.63'ün yeni `worker` v2 bağlantısı Claude ve Codex kodlama şablonlarında token kopyalamadan kullanılabilir. Cursor'ın işçi yolu bu kararla değişmez. R ve BeUser kontrolleri ile gerçek işçi doğrulaması geçiş kararının koşuludur. Bakım ekibinin kendi kurulumundaki sıra özel kayıttadır.
- **Açık CI nedenleri (2026-11-04):** yalnız Node 24'te görülen ve yerelde tekrar etmeyen iki hosted kök neden risk olarak kabul edildi: "Riski kabul, R'ye geç". Tekrar ederse teşhis kayıtlarından sınıflandırılıp düzeltilir; kör yeniden koşu yok.
- **R4a yapay zekâ kimliği (2026-11-05):** owner: "insan işi versin AI yapsın". Seçenek 3 kabul: first-run v19, kişinin AI aktörüne (MCP aktörü; native ajan ve dış MCP istemcileri ortak) kurulu kapsamda model çağırma (USD bütçe, abonelik kotası ve `ai` devir onayı içinde), okuma ve karalama araçlarına allow, düzenleme ve kabuk araçlarına moda açık require-approval ve ilgili operation iznini verir; mevcut kurulumlar kişi kartıyla `policy upgrade` yapar. Dış istemcinin de model çağırabileceği owner'a açıkça söylendi ve kabul edildi. Güvenlik turu uygulamada model kuralını yalnız çağırmaya daralttı (içerik okuma ve iptal yok).
- **Sıfır kurulumda kapatma (2026-11-05):** owner: "Evet, bu pakette". `deckent policy upgrade --rollback` sıfır v19 kurulumda da yalnız v19 AI aktörü kurallarını kaldırır (kişi kartı, I2, lockout, audit, arşiv); `--apply` geri açar. J3 ("sıfır kurulumda geri alınacak şey yok") bu kurallar için bilerek değişir.
- **Araç kilidi (2026-11-05):** 5 dakikalık araç kilidi kaldırıldı. Claude CLI'nin tanınmayan zararsız sinyalleri turu durdurmaz; kaydedilir ve turun notu olur. Gerçek ihlal (sunulmamış araç, beklenmedik eklenti/araç yüzeyi, model değişimi vb.) yalnız o turu durdurur, neden gösterilir ve kayda geçer; sonraki mesaj normal çalışır.
- **İşçi CLI sürümü (2026-11-05, R8):** abonelik işçisi bağlantısının güncel CLI sürümünü izler; Docker araç zinciri kaydı olmayan kurulumda şablon bağlantının desteklenen taban sürümünü kaydeder. alpha.63.3: şablon artık bağlantının son ön kontrolde kanıtladığı güncel CLI sürümünü kaydeder; taban sürüm yalnız alt sınırdır (kayıt yoksa o kullanılır) (owner 2026-11-08).
- **İşçi modu (2026-11-05):** ilk cevap "Planı onayladığın an (Önerilen)" idi. Kanun denetimi HOLD'u, owner'a verilen bilginin yanlış olduğunu gösterdi (tam erişim yıkıcı komutları da kartsız geçiriyordu). Doğru bilgiyle yeniden karar: "En fazla tam otomatik (Önerilen)". İşçi plan anındaki modu kullanır, tavan tam otomatiktir, uygulanan mod plan anı ile şimdiki modun düşüğüdür, tam erişim işçiye geçmez. Yalnız okuyan komutlar işçide kartsızdır; işçi okuma için okuma araçlarını, yazma için düzenleme aracını kullanır. Yıkıcı ve korunan hücreler her zaman sorar.
- **İşçi tabanı (2026-11-05, R9n):** "Şimdiki dosyalardan (Önerilen)": işçi, kaydedilmemiş değişiklikler dahil çalışma ağacının o anki hâlinden başlar; izlenmeyen dosyalar da tabana girer (`.gitignore` ve boyut sınırı hariç). Teslimde dosya işçi çalışırken yeniden değiştiyse yazılmaz ve "güncel hâle göre yeniden yap" sunulur.
- **Teslim (2026-11-05, R9p):** "Dosyalarıma uygulansın (Önerilen)": tek kişilik projede teslim kartında "evet", değişikliği aynı uyum kontrolüyle çalışma ağacına yazar; commit atılmaz, diğer kaydedilmemiş değişikliklere dokunulmaz, çakışmada yazılmaz ve Türkçe neden gösterilir. Ekip/kurumsal kurulumda ref ve dal ilerletme yolu politikayla seçilir. Owner "delivery ref iz olarak kalır" demişti; uygulamada kişinin deposuna iz referansı yazılmaz, iz Deckent'in teslim kaydı ve günlüğüdür. Bu daralma (dış `r9-chain/LAW-AUDIT-2.md` N2) 2026-11-06'da owner'a soruldu: "Deckent kaydı yeter (Önerilen)"; kişinin deposuna nesne ya da ref yazılmaz.
- **Teslim zinciri checkpoint'i (2026-11-05, kanun denetimi HOLD sonrası):** (1) "Evet, gizlileri dışarıda tut": taban Run başına Deckent'e ait özel depoda kurulur, kişinin `.git`'ine yazılmaz; S6 red listesi, yama dışlamaları, ürün durumu kökleri ve sembolik/sert bağlar tabana girmez ve `worker-tree-excluded` olarak denetime yazılır. (2) "Yalnız işçinin sandbox'ında": düşük riskli okuma komutları işçi için yalnız sandbox içinde ve contained iken kartsızdır; terminal sohbeti değişmez. (3) "Ayar + şirket politikası": teslim modu yapılandırmadan türetilir ve açık bir alanla seçilebilir (`execution.deliveryMode`); şirket politikası çalışma ağacına teslimi `deliver-working-tree` eylemiyle kapatabilir.
- **Otonom paket (2026-11-05):** owner: "bunları kendin çöz… finalde gel; testler sende". Lead'in kendi sandbox kurulumunda gerçek modelle yürüyüş denemesi, kişi tanığını atlatma sayıldığı için harness tarafından reddedildi; etrafından dolaşılmadı. Gerçek-model zinciri owner'ın son kontrolüne kaldı.
- **Bütçe (2026-11-05):** "Tavanla yükselt (Önerilen)": adapters 41700 → en fazla 42100, composition 13400 → en fazla 13550; yalnız ölçülen kadar açılır. `ed92382f9`'da ölçülen: adapters 42081, composition 13465.
- **Yükseltilen kurulumlar (2026-11-06):** iş hedefi ve dala alma hedefi olmayan eski kurulumların da güncellemeyle çalışma ağacına teslime geçeceği soruldu; owner: "projelerin kendi koduna zaten yazabilir… Sorun yok". Türetilmiş varsayılan yükseltilen kurulumlara da uygulanır; ek uyarı ya da geçiş kartı yok. Dala alma hedefi tanımlı kurulumlar `reference` davranışını korur. Eski yolu isteyen kurulum `execution.deliveryMode: reference` ayarını kullanır.
- **Kenara konan Run tabanı (2026-11-06):** "14 gün kalsın (Önerilen)": kenara konan teslim sonucunun özel Run tabanı `execution.retention.setAsideDays` (varsayılan 14) günlük geri getirme penceresi boyunca saklanır; süre sonrası, başka bekleyen iş izin veriyorsa servis başlangıcındaki temizlikte kaldırılabilir. Taban kaldırıldıktan sonra geri getirilen sonuç teslim edilemez (`WORKSPACE_RUN_BASE_REMOVED`) ve `/do` ile yeniden istenir. Kapatılan ya da iptal edilen Run için saklama garantisi yoktur.
- **Kalan R kapsamı (2026-11-06):** owner: "Sıradaki işlemleri sen yürütebilirsin testleri sen ve beuser". Kapsam R8b Docker'sız abonelik kurulumu, R3a/R8d, R3b–d, R9b, R1a–c, R2b–d, R4b/c, R5c/d, R6a, R7a, R8c/e/f, R9d–h, R9m, R9o, R9q. Sohbetten işe yönlendirme (/do yazmadan): "alpha.64'e (Önerilen)"; CLI alt ajanlarıyla birlikte, kanun denetimiyle.
- **D1 Docker'sız abonelik kurulumu (2026-11-06, kanun denetimi PASS/MINOR):** "Bu pakette, bütçeyle (Önerilen)". `execution.docker` isteğe bağlı olur; `imageId` yalnız `native-cli-worker` binding'li (Claude/Codex CLI) profilde isteğe bağlıdır, düz Docker profili ve SIWC röle işçisi imaj ister. Önkoşul Linux bubblewrap; eski build Docker'sız config'i katı şemayla reddeder, dönüş yedekten. Bütçe ölçülen kadar açılır, tavan adapters ≤42400, composition ≤13800.
- **D3 Brain modeli (2026-11-06):** "Brain'e ayrı model (Önerilen)": uygun model `brain` rol registry'sinden, mevcut `reference` alanıyla; kendiliğinden başka modele geçiş yok. Şerit B durunca ayar katmanı soruldu: "Global + proje üstüne yazabilir". `brain_planner.reference` isteğe bağlı alandır (schemaVersion artmaz), global ve proje katmanında; sıra komuttaki model → proje → global → sohbet modeli; /model ve `deckent config set` aynı yönetilen yazıcıyı kullanır, MCP/SDK aynı seçimi okur.
- **D4 dil (2026-11-06):** "Evet, bu pakette (Önerilen)": Brain planı ve işçi raporu kişinin dilinde istenir (yeni şablon sürümü, Brain şablonu v5); bu hedeftir, ölçülmedi; rapor şeması anahtarları değişmez.
- **D5 kart metinleri (2026-11-06):** "İkisi de (Önerilen)": AI çağrısı kartı (R6a) "bu sohbetteki yapay zekâ, senin adına (kararı sen verirsin)" der; teslim kartı risk satırları (R9q) kişi diliyle, EN ve TR birlikte.
- **Test tavanı (2026-11-06):** "Ölçülen kadar, en fazla 8215 (Önerilen)". a63/int `2f0cce093`'te arch.json: adapters 42101, composition 13491, test 8205.
- **Brain her modelde (2026-11-06; BRAIN1 "yalnız frontier" kararının yerine geçer):** "Her model plan yapabilsin (Önerilen)". Brain varsayılan olarak sohbet modelidir; her bağlı etkin model plan yapar, ret yok; model önerilen sınıfın altındaysa plan kartı ve `deckent do` çıktısı tek satır not düşer; /model'de Brain seçimi isteğe bağlıdır; kurulumda Brain adımı yoktur. Etkin olmayan model reddedilir. Şirket kendi `model_roles` politikasıyla sınırlayabilir: kişinin kendi `/roles` kaydı dışında yazılmış bir `model_roles` katmanı varsa `BRAIN_TIER_REFUSED` geçerli kalır. Owner yönü: "kullanım yüzeylerinde basitlik ve özgürlük"; kişiyi engelleyen seçim yüzeyi yok; sohbetle ayar (native chat) alpha.64'te yönlendirme işiyle.
- **Katalogda Brain anahtarı (2026-11-06, alpha.64):** owner: "Sonradan model kataloğundan provider tarafında o modelin brain olup olmama özelliği isteğe göre kapatılabilsin bunu atlamayalım." Katalogda model başına "Brain olabilir" anahtarı (varsayılan açık), sağlayıcı/katalog yüzeyinden kapatılabilir; alpha.64 listesinde kaçırılmayacak madde.

<a id="owner-kararlari-2026-11-07-08"></a>
## Owner kararları — 2026-11-07…08: A6 güvenlik bulguları ve alpha.64 planı
- **A6-1 (2026-11-07):** "alpha.63.1 hotfix (Önerilen)" + "Önce ret, alpha.64'te derin (Önerilen)". Filtre sürücüsü tanımlı depo working-tree tabanında reddedilir (`PATCH_WORKING_TREE_FILTER`); derin düzeltme (`ls-tree` + Deckent blob hesabı) alpha.64'ün ilk kartıdır.
- **Paket şekli (2026-11-08, kanun denetimi HOLD → PASS):** "alpha.63.2 hotfix (Önerilen)": A6-3 ve A6-2 hotfix sürümüne girer (11-07'de alpha.64'e konmuşlardı). alpha.64 kararlaştırıldığı gibi kalır: CLI alt ajanları, sohbetten işe yönlendirme, katalogda "Brain olabilir" anahtarı, sohbetle ayar, A6-1 derin düzeltme ve analiz grupları.
- **Filtreli yollar (2026-11-08):** "Son commit'teki hâli (Önerilen)": git-crypt ve LFS depolarında filtreli yol işçi tabanında HEAD hâliyle kalır (şifreli metin ya da LFS pointer'ı; referans moduyla aynı) ve audit'e yazılır; bu yollara dokunan patch reddedilir. Şifresi çözülmüş içerik tabana girmez.
- **Alt süreç ortamı (2026-11-08, grill):** "Hepsi hotfix'e": ortamın tamamını alt sürece veren her nokta alpha.63.2'de gerçek ihtiyacına iner. "Açık istisna (Önerilen)": kişinin kendi CLI sürecindeki editör, giriş tarayıcısı ve kurulumdaki ilk commit tam ortamı alır. "Hotfix'e (Önerilen)": servis açık bir ortamla başlar (temel adlar, `DECKENT_` adları, ajan/CI işaretleri, Docker ve yerel CLI ev dizini adları, kurulum ayarının `$DECK:` ile andığı sır adları). "Hotfix'e (Önerilen)": `child-env` lint kuralı.
- **Proxy / uzak Docker (2026-11-08):** "Gelen kutusuna (Önerilen)": kurumsal proxy ve `ssh://` Docker host bugün desteklenmiyor (yalnız `unix:///`); ihtiyaç çıkınca açık ad listesiyle ve kanun denetimiyle tasarlanır.
- **İşçi kimlik bilgisi (2026-11-08):** "Önce araştırma", ardından "Kapat, yalnız token'sız yol (Önerilen)": Claude işçileri yalnız alpha.63'ün token'sız yerel CLI yolunu kullanır; eski Docker yolunun Claude için yerel giriş dosyasını okuyup kapsayıcıya veren kısmı alpha.64'te kapanır (Anthropic koşulları: "may not collect, store, or intermediate Claude.ai credentials or session tokens", okundu 2026-11-08). Claude şablonlarının geçiş onayı, gerçek hesap kontrolünü bekler. "alpha.64 kartı (Önerilen)": Codex işçisi deneme başına tek seferlik yetkiyle relay kullanır (SIWC deseni; gerçek token makinede kalır); Cursor, owner'ın gerçek yönlendirme testinden sonra; OpenAI koşulları uygulamadan önce okunur.
- **Desktop taşıyıcısı (2026-11-08; kayıt uzlaştırması 2026-11-11):** [Mevcut mimari karar kaydı](../architecture/decisions.md), 2026-11-08 DESKTOP-ARCH D1: Tauri 2 + React, Electron kararının yerine geçer. Runtime servisi ayrı süreçte kalır; Desktop ve web UI aynı React uygulamasını paylaşır. D2–D7 değişmez; eski ölçümler yeni taşıyıcı için kabul değildir, tasarımda yeniden ölçülür. Bu kayıt yeni taşıyıcı seçimi veya uygulama kabulü değildir.
- **Abonelik varsayılan kullanımı (2026-11-08, NF-3):** "Varsayılan: sen + sohbetteki AI (Önerilen)": seçim yapılmadan ilk kez bağlanan abonelik girişini kişi ve kişinin AI aktörü (`ai` sınıfı, R4a: sohbetteki ajan ve bağlı MCP istemcileri aynı kimlik) kullanır; onboarding ve `/provider` "Bağlan (anahtarsız)" bu varsayılanla bağlar, onay kartı bunu açıkça söyler, kişi "yalnız ben"e daraltabilir. `system` sınıfı değişmez; her kullanım politika, kota ve mevcut kontrollerin içindedir.

## Owner kararları — 2026-11-09…11: alpha.64 kapanışı ve beta.1 hazırlığı

Kaynak: owner'ın oturum içi cevapları; ayrıntı ve kart eşlemesi dış `proof/ALPHA64/untangle/OWNER-QUESTIONS.md` içindedir.

<a id="native-input-copies-2026-11-09"></a>
- **Native işçi girdileri (2026-11-09, B4(a); kayıt uzlaştırması 2026-11-11):** saklanan owner yanıtı, dış `proof/ALPHA64/untangle/OWNER-QUESTIONS.md`, "Owner kararları (2026-11-09, AskUserQuestion)" B4: "(a) girdi dosyaları kabulde doğrulanıp Deckent'e ait salt okunur kopyaya alınır." Kaynaktaki NAT-3 uygulaması özgün girdiyi kabulde denetler, sınırlı özel kopyayı Attempt custody'sinde tutar ve sonraki erişimde kopyanın bütünlüğünü denetler. Kaynak dosyanın sonradan değişmesi kabul edilmiş girdiyi değiştirmez veya reddettirmez; kopyalar disk kullanır, Attempt saklama/kaldırma ömrünü izler. Dayanak `src/capabilities/core/native-agent-execution/internal/worker-inputs.ts` ve `src/composition/core/execution/internal/worker-inputs.ts`; bu kaynak tarifi BeUser veya canlı kabul değildir.

- **Son alpha (2026-11-09):** alpha.65 yok; alpha.65'e bırakılan işler alpha.64'e alındı. alpha.64'ten sonra yalnız beta.1 hazırlığı ve kontrolü yapılır.
- **Yeni kayıt alanlarının yazarları (2026-11-09):** "Şimdi alpha.64'te": onay kökeni, teslim modu ve Brain kökeni alpha.64'te yazılır. alpha.64'ten alpha.63.3'e geri dönüş desteklenmez; kurtarma ileri düzeltmedir.
- **bwrap dağıtımı (2026-11-09):** "İkisi birden": derleme ana makinesi araçlarının pin'i kalkar ve rootless Docker/Podman düzeltilir (alpha.64); tag'ler açılınca doğrulanmış bwrap, sha denetimli sürüm eki olur ve kaynaktan derleme isteğe bağlı kalır. Bu, 2026-09-29 S5 kararını ("kurulumda indirilmez") daraltır. Pin botu için repo ayarı değişmez; iş akışı hata olunca issue açar ve kendi eski dalını siler.
- **Fable 5.2 (2026-11-09):** "Katalog + 5.1 rollerini 5.2'ye taşı": `claude-fable-5-2` kataloglara girer, Fable 5.1 rolleri veriyle 5.2'ye geçer, 5.1 seçilebilir kalır.
- **Domain bütçesi (2026-11-09):** tavan 11300; beta.1'de 11250'ye döner.
- **İlk klasör bağlama (2026-11-10):** "Hep sor, kanıtı kaldır": gruba ya da herkese yazılabilir klasör her zaman reddedilir; gerçek bir terminalde kişiye izni daraltma sorusu sorulur. Kişinin özel grubunu kanıtlama yolu kaldırıldı.
- **Kurucu kartı (2026-11-10):** "Genişlemeyi onayla": onboarding kurucu kartı varsayılan iki izin ailesini birlikte tamamlar; tanıklı kişi kararı olarak kalır.
- **Kabukta `DECKENT_HOME` (2026-11-10):** "Kalsın": kabuk komutunda `DECKENT_HOME` ataması reddedilir.
- **Policy arşivi (2026-11-10):** Alpha.64’te yetki arşivi tek belge sınırını aşıyorsa açılıştaki öneri kuralı yükseltmesi atlanabilir. Geçici çözüm olarak `inspection.policyMaxBytes` sınırını yükseltin. Kalıcı düzeltme beta.1 işidir.
- **AI yetkisi ve akış (2026-11-10):** AI'a geniş yetki ve kontrol verilir. Taban iki şeydir: AI kendi yetkisini genişletemez ve kesin kişi olan kararları onaylayamaz. Sistem beklemeden akmalıdır. Doğal dille işlem (yeni modelleri denetleyip bağlama, MCP token'ını bağlama sırasında alma akışı) beta işidir. Devirler (delegations) owner ayarlayana kadar değişmez.
- **alpha.62 kalanları (2026-11-11; beta.1):** yazma kutusunun imleci ve ipucu gerçek renk katmanına bağlanır (S2-13). Fareyle seçip kopyalama ortak pano yolundan gider, sınırı aşan seçim açık mesajla reddedilir (S2-4). Hub önbelleği okumaları paylaşımlı okuma kilidi kullanır, temizlikle sıralama korunur (AD8-2). Yalnız doğrulanmış süreç "aktif işçi" sayılır, doğrulanamayan ayrı gösterilir (S1-4).
- **fast-uri (2026-11-11):** "Uzat + kuralı otomatikleştir": kabul edilmiş risk aynı koşullarla 2026-12-21'e uzatıldı (SDK 2.4.0'dan sonra sürüm yok; kopya pakete girmiyor). beta.1'de kural değişir: pakete girmediği makinece kanıtlanan kayıt aylık yenileme istemez; kopya pakete girerse ya da önem derecesi yükselirse owner'a gelir.
- **Ajan giriş dosyaları (2026-11-11; beta.1):** "Yalnız giriş dosyalarını yasakla": Claude ve Cursor giriş dosyaları, Codex'inki gibi AI'ın okuyamadığı kimlik bilgisi listesine girer; `.claude`, `.cursor` ve `.codex` dizinlerinin geri kalanı (skill, kural, ayar) okunabilir kalır. Gerekçe: anahtar başka üreticinin modeline ve Deckent kayıtlarına girmemeli, AI onunla politika dışında CLI başlatamamalı; AI'ın bu dosyayı okumasına gerek yoktur.
- **BeUser yeniden yürüyüşü (2026-11-11):** alpha.64 yürüyüşünü lead başlatır (Codex yürüyücüler).
- **Bütçeler (2026-11-11):** "beta geçişi öncesi tüm bütçeleri rahat çalışma aralığında arttır; %5-10". Dar olanlar yükseldi: domain 11300 → 12400, adapters 42400 → 46400, composition 13800 → 15000, unit bütçesi 2000 → 2200 satır, dosya başına 1500 → 1600 satır, test sayısı 9011 → 9450 (%5), PLAN.md 60 → 66 KiB, ARCHITECTURE.md 1200 → 1300 satır. Zaten en az %18 payı olanlar değişmedi: platform 25000, capabilities 25000, engine 60000, surfaces 45000, toplam 200000. Domain tavanının beta.1'de 11250'ye dönmesi kararı (2026-11-09) bununla kalktı.
<a id="beta-transition-2026-11-11"></a>
- **Beta geçişi (2026-11-11):** "beta.1 olarak çıksın, kapılar beta içinde kapansın": alpha.64 sonrası düzeltme paketi (kurulum sürtünmeleri, hız) 1.0.0-beta.1 olarak yayımlanır; iyileştirmeler beta.2, beta.3 olarak sürer. Sekiz kabul kapısı beta sürecinde kapanır ve beta kabulü ayrıca ilan edilir; README kapıların kapandığını iddia etmez. Hız: komutlar anında cevap vermelidir (`/model` bugün 4–5 sn); yavaşlık analizi lead işidir.
<a id="claude-builtin-plugin-class-2026-11-11"></a>
- **Claude yerleşik plugin'leri sınıf olarak (2026-11-11; beta.1.2):** Claude CLI 2.1.322 izin listesinde olmayan yerleşik plugin'ler yükleyince her Claude araç turu açılışta reddedildi. Owner: yerleşik plugin'ler ad ad değil **sınıf olarak** kabul edilir (CLI'ın `builtin` yolu ve kendi `<ad>@builtin` kaynağıyla bildirdiği plugin geçer); daha önce görülmemiş yerleşik ad kişiye bildirilir ve kayda düşer; kullanıcının kurduğu plugin'ler reddedilmeye devam eder. Bu karar 2026-11-03 tarihli "yerleşik plugin istisnası" kararındaki "dur, neden göster; incelenip veriyle eklenir" kuralının yerini alır: yeni yerleşik ad artık işi durdurmaz, bilinen adlar listesi yalnız "bakıldı" anlamını taşır. Korunanlar: araç kümesinin tam eşitliği, skill ve slash komutu yokluğu, tek MCP sunucusu, izin kipi, anahtar kaynağı ve durdurma olayları. Kabul edilen sınır: deckent yerleşik plugin'in ne yaptığına bakmaz, CLI ikilisine güvenir. **beta.1.2 kapsamı (owner, aynı gün):** "Şimdi çıksın, tam kapsam beta.2'de": bildirim ve kayıt bu sürümde yalnız tamamlanan terminal araç turunda çalışır; tur iptal, zaman aşımı ya da hatayla biterse ad kaydedilmez, planlayıcı çağrıları kaydeder ama göstermez, işçi koşuları ne kaydeder ne gösterir. Bu sınır owner tarafından açıkça kabul edildi; her bitiş ve her çağıran için tam kapsam (doctor satırıyla, önce okuyan sonra yazan sürüm sırasıyla) beta.2 işidir. Açık: yeni adların (`cc-plugin-sec-default`, `cc-plugin-telemetry`, Team profillerinde `cc-plugin-diff`, `cc-plugin-you-should-know`) incelenmesi; Enterprise'da kurumun "yalnız bilinen adlar"a daraltabilmesi; `cc-plugin-telemetry` ile Enterprise telemetri tutumu.

<a id="owner-kararlari-2026-11-12-15-beta2"></a>
## Owner kararları — 2026-11-12…15: beta.2 (kurulum bağı, ek kullanım, kart tuşları)

Kaynak: owner'ın oturum içi cevapları (AskUserQuestion ve yazılı mesajlar); numaralar ve soruların tam metni dış `proof/BETA2/OWNER-ROUND-2026-11-12.md` içindedir. Owner'a giden sorular önce temiz bağlamlı kanun denetiminden geçti.

- **Kurulum bağı kuralı (78):** kanıtlı üreticisi olan yerde aygıt numarası yerine kalıcı dosya sistemi kimliği kullanılır (ext4 ölçüldü); eski kayıtlar bir kez, üreticisi olmayan ortamlar her seferinde açık kurtarmadan geçer. Aygıt numarasını ayar olarak da yok saymak reddedildi. Kabul edilen kayıp: dosya sistemi kimliğiyle klonlanan disk asıl sayılır; yazıcı eski kimlik kaydını geri dönüş için yenisinin yanında tutar.
- **Yeniden bağlamayı kim yapar (79, 88, 92, 93, 94):** yalnız disk numarası değiştiyse (aynı makine, yol, inode) onarım AI'a ve betiklere açıktır ve kayda geçer; kayıtlı kaynakta da açıktır (93). Taşınmış ya da kopyalanmış kurulumu kabul etmek terminal başındaki kişiyi ya da policy dosyasındaki açık yeniden bağlama kuralını ister; kural beta.2'de geçerlidir (92). Owner'a söylenen bedel: kural kopyayla birlikte taşınır ve aynı hesaptaki AI onu yazabilir; taşınmayan devir beta.2.1 tasarım işidir. `init identity --new` beta.2'de her çağırana açık kalır, sınır olarak yazılır (94). Bu, 2026-10-19 "onarım AI'ın değildir" notunu ayrı bir `rebind` eylemiyle değiştirir.
- **Kapsam ve sıra (80, 81, 96, 98, 105, 106):** bağlı proje kayıtları ve kasanın güvenli yanı şimdi; kişisel sır deposu ikinci dalga. Ara sürüm yok: beta.2 okuyucu sürümüdür, yazıcılar beta.2.1'dedir. Owner, hazır işleri ayırıp erken çıkarma önerisini iki kez reddetti (81, 96). Bağlı klasörleri olan kayıtlı kaynağın kişisiz onarımı beta.2.1'dedir; beta.2 bu kurulumlarda kişiyi ister (98). 80/92/94 okuyucuları beta.2.1, yazıcıları beta.2.2 (105). beta.2.1 defter sürümünü yükseltmez; defter değişikliği gereken iş bedeliyle ayrıca sorulur (106).
- **macOS (82, 89):** geçici ayrım; düz proje tanıksız yeniden bağlanır, kayıtlı kaynak uzlaştırması macOS tanığı gelene kadar reddedilir.
- **Claude planında ücretli ek kullanım (83, 87, 97):** plan sınırına gelindiğinde terminal turu bildirimle sürer ve kayda geçer; bir ayar durdurur. beta.2'de planlayıcı ve işçi çağrıları sınırda durur; başarısız turun kaydı beta.2.1'den itibaren yazılır (87). `models.headless.paidExtraUsage` anahtarı beta.1.2'ye dönmeden önce kaldırılır: okuyucu-önce-yazıcı kuralının ilk açık istisnası (97).
- **Türkçe sözlük (84):** 20 terim ve üç kural onaylandı: komut, bayrak ve kodlar İngilizce kalır; terimler cümlede Türkçedir; bir kavrama bir sözcük. Brain, Hub, workline ve token değişmez.
- **Reddedilen AI girişiminin denetim hedefi (85):** rol ve anahtarlı opak kimlik; izde dosya ya da müşteri adı olmaz.
- **Kimlik bilgisi yolları (86, 90):** lead Cursor klasörlerinde yalnız dosya adlarına bakabilir. `**/.cursor-server/.*.token` ve `**/.vscode-server/.*.token` AI'ın okuyamadığı listeye girdi.
- **Kayıt biçimleri (99–104):** doctor plugin adlarını yalnız içerik okuma izniyle gösterir; "gösterildi" durumu yeniden başlatmada tutulmaz; çağrı ortasında çökme yazılı sınırdır; yeniden bağlama denetim kaydı şirketin her kapsamına kopyalanır; AI onarımı başlangıç ve bitiş kaydı yazar ama eksik kayıt yüzünden reddedilmez; geri dönüşten sonra beta.2 yeni biçimli kayıtlarda iptal ve ayırma yapabilir (ikinci açık istisna, 104).
- **README kayıtları ve işçi kapasitesi (91, 95):** GIF'leri owner inceler. Paralel işçi ayarla açılamıyor (bir abonelik girişi bir işçi); ürün tasarım işidir.
- **Yazılan yazı kartın cevabı değildir (107, 108; beta.2):** yazı alanı olmayan kartta yazılıp yok sayılan metinden sonraki Enter cevap sayılmaz ve kart bunu söyler (107). Kural ortak kart bileşeninde tektir ve onay kartları dahil her kartta geçerlidir: metin yazıldıktan sonra gelen her harf ve rakam metindir; ardından gelen Enter cevaplamaz, ipucu gösterir; ok tuşu ya da ikinci Enter'dan sonra kart eskisi gibi çalışır (108). Değişmeyen (2026-10-26, 2026-10-29): hazır kartta ilk tuş olarak basılan y, n ya da satır numarası hemen cevaplar; öncesinde metin yoksa Enter vurgulu satırı kabul eder.
- **Kart açılırken basılan tek tuş (109; beta.2):** kart açılırken (ilk 0,3 sn) basılan tek tuştan sonra yalnız aynı tuşun yeniden basılması cevaplar; başka harf ya da Enter cevap sayılmaz. Owner'a söylenen kalan: kart açılırken aynı harfi arayla iki kez yazan kişi kartı cevaplayabilir. Lead bu ayrıntıyı önce sormadan "tek erken tuş metindir" diye kaydetmişti; yan oturumun notu üzerine soruldu.
- **Kartta `j` ve `k` (111, 2026-11-15; beta.2):** kartlarda `j` ve `k` sıradan harftir, vurguyu ok tuşları taşır; düzeltme canlıya geçişten önce yapılır ve owner bu düzeltmenin main'e alınmasını onayladı. Gerekçe: `k` ardından Enter onay kartında "Hayır"ın üstündeki satırı cevaplıyordu ("Her zaman" sunulan kartta kalıcı izin). Owner'a söylenen bedel: geçiş yarım gün ile bir gün gecikir; kartlarda `j`/`k` ile gezenler ok tuşuna geçer. Seçilmeyenler: düzeltmeyi beta.2.1'e bırakmak, `j`/`k`'yı tutup sonrasını yazı saymak, değiştirmemek. Süzgeçli listelerin seçimi hemen uygulaması açık soru olarak kaldı.
- **beta.2 birleştirme yetkisi (110, 2026-11-15):** bağımsız inceleme geçerse lead paketi yeniden sormadan gönderir ve main'e alır; gönderimden önce dokümantasyon ve iş planı da güncellenir, hepsi tek paket çıkar. Yalnız bu paket içindir. Bakım ekibinin kendi kurulumuna ait geçiş adımları özel kayıtta tutulur.
- **beta.2 geçiş koruması (2026-11-15, `8678f6152`, PR #152 ve #153):** defter v75 değişmedi. Bakım ekibinin kurulumundaki geçiş olayı için müşteri etkisi kaydedilmedi. Kurulum meşgulse geçişi zorlamadan bekleyin ve kaynak silmeden önce yetkili kişinin onayını alın. Mevcut koruma kuralı yürürlükte kalır. Olayın ayrıntıları özel kayıttadır.
- **Kendiliğinden açılan listeler (112, 2026-11-15; beta.2.1):** iş sürerken yazılan komut sıraya girer ve iş bitince listesi kendiliğinden açılıp klavyeyi alır; o an basılan Enter en üst satırı uygular (kurulu sürümde gerçek terminalde doğrulandı: mod tam otomatikten standarda döndü). Owner "dar düzeltme"yi seçti: yalnız kendiliğinden açılan listeler kartlar gibi 0,3 sn sessizlik bekler ve o sırada basılan tuş sayılmaz; `/mode` geçerli modun satırında açılır; kişinin kendi açtığı listeler aynen kalır. Söylenen bedel: yaklaşık bir gün iş ve inceleme (tahmin), beta.2.1 için planlandı. Karar verilmeyen: gevşeten mod seçiminde onay adımı; Shift+Tab kararı (2026-10-07, ek tuş yok) değişmedi.
- **Belge PR'ı (113, 2026-11-15):** hosted CI yeşilse birleştir; PR #154 `662c280d6` ile main'de. Yalnız o PR içindir.
- **Planlama modeli (114a, 2026-11-15):** bakım ekibinin kendi kurulumuna ait model seçimi özel kayıttadır.
- **İki PR'ın birleştirilmesi (115, 2026-11-15):** owner'ın yazdığı "onaylar verildi" hiçbir yerde kayıtlı bir onaya karşılık gelmediği için karar sayılmadı ve soruldu. Cevap: PR #155 (işçi okuma sınırı düzeltmesi, `d987bc269`) ve PR #156 (kayıtlar, `7ec671905`) main'e alındı. Yalnız bu iki PR içindir.
- **Okuma sınırı düzeltmesinin yayını (116, 2026-11-15):** Ek sürüm çıkarılmaz. Yerel CLI işçileri beta.2’de `service.responseMaxBytes` 1 MiB’ı aştığında başlatılamaz. beta.2.1 için düzeltme kararlaştırıldı. beta.2’de sınırı 1 MiB’a ayarlayın ve servisi yeniden başlatın. Bu ayarla 1 MiB’ı aşan servis cevapları reddedilir. Bakım ekibinin kendi kurulumuna ait geçiş adımları özel kayıtta tutulur.
- **Yeniden başlatma (117, 2026-11-15):** karar yalnız o yeniden başlatmayı kapsadı ve sürüm değişmedi. Bakım ekibinin kendi kurulumuna ait geçiş adımları özel kayıtta tutulur.
- **Owner terminalde değilken iş başlatma (118, 2026-11-15):** bakım ekibinin geçici ayar kararı özel kayıttadır. Lead, yapay zekânın kendi kimliğiyle ve kişinin verdiği sınırlı izinle (iş türü, adet, süre, harcama tavanı) iş başlatabilmesi için ürün işinin maliyetli planını hazırlar; bu cevap işi başlatmaz, plan owner'a gelir. Kart ömrünün uzatılması tek başına kişi yokken iş başlatmaz. Çalışmanın plan tahmini bir haftadan fazla iş. Seçilmeyenler: kart çıkarmayan eski doğrudan `run create` yolu (lead kullanmaz), 10 dakikada bırakmak. Sunulmayanlar: AI kimliğine sınırsız iş başlatma izni, küçük işler için kalıcı kabul (A8), otomatik teslim.
- **İşçi imajı yenilemesi (114, 2026-11-15; beta.2.1):** yenileme imaj çalıştırmayan işçi türlerini (bağlantıya bağlı türler; girişi Docker'da kullanılamayan aracın Docker türleri) hesaba katmaz; doctor başarısız yenilemenin gerçek sebebini gösterir, işe yaramayan komutu önermez ve özeti "hazır" göstermez; iki çalıştırılamayan eski deneme işçi türünü "imaj eksik" yerine gerçek sebebiyle "çalıştırılamaz" diye gösterir; yenileme bağlantılı türün kayıtlı araç sürümünü imajın sürümüyle değiştirmez, bağlantının kendi kanıtladığı sürümden yazar (R8). Ek olarak işçiyi Docker içinde çalıştıran kurulumlarda kayıp imaj yeniden kurma sebebi olur (K2'nin ötesinde, owner'ın açtığı yeni kapsam) ve araç başına onay kartına doğrudan yol yapılır; ilk adım kartın açılıp açılmadığının deneme kurulumunda kontrolüdür. Onay kuralı değişmez. Söylenen bedel: ilk kısım yaklaşık 2-2,5 gün iş ve güvenlik incelemesi (doctor düzeltmeleri fiyatlanmadı), ikinci kısım en az 1,5 gün daha (kart yolu tahmin edilmedi); onarım anında ağ gerekir; eski kurulumlarda kurulumun sahibi araç başına bir kez onay verir; satır bütçesi payı ölçülmedi. Karar verilmeyen: bulgudaki iki eski deneme işçi türünün kaldırılması.
- **Sohbet önerisi kusuru (119, 2026-11-16; beta.2.1):** sohbette AI'ın önerip kişinin onayladığı iş kabul ediliyor ama servis onu ilerletmiyor (depoya alınmamış geçici bir kaynak denemesiyle gösterildi; kurulu sürümde denenmedi; `/do` etkilenmez). Düzeltme beta.2.1 işidir; önce güvenlik incelemesi "işi kim ilerletir" sorusuna bakar ve tasarım seçimi owner'a gelir. Kabul şartı: kurulu sürümde gerçek sohbet turuyla yürüyüş (27 Ekim kuralı). O güne kadar bilinen sınırlarda yazılıdır.
- **Kayıt PR'ı (120, 2026-11-16):** PR #157 `30193fbc1` ile main'de. Yalnız o PR içindir.
- **Tam kapsamlı BeUser yürüyüşü ve deneme kurulumu girişi (2026-11-16; 121, 122):** owner kurulu beta.2'nin tam yürüyüşünü istedi (aynı anda en çok iki yürüyüş); on yolculuk yüründü, onu da kırmızı bitti. Codex aboneliğiyle gerçek işçi denemesinde kişinin kendi onayıyla giriş yapması gerekir. Üç denemede bağlantı ve işçi başlatma engelleri bulundu; dördüncü deneme deckent'in kendi giriş dizinine giriş bekliyor.
- **Yürüyüş düzeltmeleri (123, 2026-11-16; beta.2.1):** şimdi düzeltilebilen bütün yürüyüş bulguları beta.2.1'e girer: yalnız metin olanlar sürümsüz PR ile, ret mesajlarının sebep ve sonraki adımı söylemesi ve davranış kusurları kart olarak. Söylenen bedel: tahminen 60-97 saat (kaynak okuması, çalıştırılmadı; en az dört kusurun sebebi bulunmadı); owner cevabını bekleyen 24-42 saatlik kısım ve fiyatlanmayan kalemler bunun dışındadır. Karar verilmeyenler: `/do`'nun iki anlamı, model açmanın kişi onayı istemesi, kodla giriş, bekleyen işin girişi tek başına tutması, çıkış kodları, yetki devri ekranındaki eksik cümle; kullanılamayacak girişin reddi ya da uyarısı ve kaldırma düzeltmesinin K6'ya etkisi kodlamadan önce ayrıca sorulur. Kartlarda "her zaman izin ver" 2026-10-18 kararıdır, kısmen yapılmıştır, ayrıca fiyatlanır.
- **Abonelik işçisi işleri (124, 2026-11-16; beta.2.1):** Abonelik işçisi denemesinde plan, başlangıç onayı, iş ve değerlendirme aşamaları çalıştı. İşçi yazmayı denemediği için iş reddedildi. İşçi yönergesi, araç çağrısı sınırı, işçi kabuğuna bağımlılıklar ve altı sağlamlaştırma işi beta.2.1'in ilk kartlarıdır. Söylenen bedel: tahminen 27,5-31,5 saat; "gerekli ama yeterli olduğu gösterilmedi"; Bu işler beta.2.1 kapsamındadır. Karar verilmeyenler: işçinin kontrol kartlarını owner yokken kimin onaylayacağı, 118'in devir planı, bekleyen işin girişi tutması kuralı. Bağımlılık işinin tasarımı (2026-11-09 "girdiler deckent'e ait salt okunur kopyaya alınır" kararına dokunabilir) kodlamadan önce owner'a gelir.
- **Üç PR ve sıra (125, 126, 2026-11-16):** PR #160 (yavaş bir testin toplam süre payı; GitHub'daki yavaşlığın sebebi bulunmadı) `bdf20651d`, PR #158 (işçi yönergesi v6 ve 128 çağrılık köprü bütçesi) `b3f593f1e`, PR #159 (yürüyüşün yalnız metin düzeltmeleri) `d2e83010b` ile main'de. #159'un işçi kartlarını beklemeden girmesi owner'ın sıra değişikliğidir (yalnız o PR için).
- **Büyük karttan önce iki deneme (127, 2026-11-16):** bağımlılık işi ve sağlamlaştırma kartları başlamadan iki küçük belge işi denenir: biri Claude işçi türüyle, biri Codex'in gpt-6-luna ya da gpt-6-astra modeliyle. Gerekçe: bugünkü düzenekte kanıt tek bir Codex koşusudur (gpt-6.1-sol, yazmayı denemedi); Claude işçisi hiç koşmadı; çağrı sınırı ve bağımlılık eksiği yalnız kaynak okumasıdır; Ekim çalışmaları eski düzenekle tamamlandı. Bakım ekibinin deneme kurulumuna ait hazırlık adımları özel kayıttadır. Sonuç kart listesini değiştirirse lead owner'a döner.
- **Kayıt PR'ı (128, 2026-11-16):** PR #161 `5fa87e532` ile main'de. Yalnız o PR içindir.
- **Denemeleri beklerken sıra (129, 2026-11-16):** N1 denemeleri (127) owner'ın terminal adımlarını beklerken lead, kabul edilmiş diğer beta.2.1 işlerine başlar: 119 (önce güvenlik notu), 112, 123'ün ret yönlendirmeleri dilimi, 114, yazıcılar; denemeler bitince işçi kartlarına döner. 124'teki "işçi işleri önce" sırası owner'ın sözüyle değişmiştir. Söylenen bedel: denemeler erken biterse işçi kartları o sıradaki kartın bitmesini bekler.
- **README görselleri (130, 131, 2026-11-16):** owner README'de eski terminal görsellerinin kaldırılmasını, yalnız yeni kayıtların kalmasını istedi; PR #162 `cc3b5db09` ile main'de (iki dilde üç blok ve başka yerde kullanılmayan 34 görsel dosyası). Akışın yeniden düzenlenmesi istenmedi.
- **119'un yolu (132–134, 136; 2026-11-16/17; beta.2.1):** owner önce yön yazdı ("otonom ve kontrollü yürütmeye odaklansın, işimiz agentic OS"; yön kaydıdır, tek başına karar değildir), sonra seçti: servis, yapay zekânın önerdiği işi **yapay zekânın kendi kimliği ve politikanın verdiği izinlerle** ilerletir; kartta onaylanan işçi modu sınır olarak kaydedilir; izin her kurulumda kişinin kendi onayıyla uyguladığı bir politika güncellemesiyle verilir ve kalıcıdır (133). Politika dili bu izni "yalnız yapay zekânın önerdiği işler"le sınırlayamadığı için owner **geniş izni kabul etti** (134): aynı yapay zekâ kimliği (sohbet ve o kimlikle bağlanan MCP istemcileri) izin verilen kapsamda kişinin ya da başka aktörün işlerini de ayırıp başlatabilir, değerlendirmesini tetikleyebilir, çıktısını okuyup yamasını hazırlayabilir, iptal ya da bekletme isteyebilir, eski takılmış işleri deneyebilir; önizleme bu genişliği yazar. Seçilmeyenler: kodda sabit sahiplik kuralı, politika diline sahiplik koşulu, "onaylayan kişi üstlenir". Kabul edilen ortak bedeller: eski takılmış işler servisçe kendiliğinden başlatılmaz; yeniden başlatmadan önce onaylanmış ama başlamamış öneri yeniden önerilir; ikinci insan kullanıcı çözülmez; saatler çalıştırılmamış kaynak okuması tahminidir (32–58 saat). Yeniden başlatmadan önce açılmış bir kartı kişi yeni servis oturumunda cevaplarsa iş başlar (136), ancak şu koşullarla: cevap gerçekten yeni verilmiş olmalı (eski bir cevabın tekrarı sayılmaz) ve kartın mühürlü içeriğiyle eşleşmeli; servisin dışından, özel bir araçla verilen cevap bu yolu açmaz; yeniden başlatmadan önce onaylanmış işler yine kendiliğinden başlamaz. Bunun için söylenen ek bedel lead'in kendi tahminiyle 3–6 saattir (ölçülmedi; 32–58 saatin dışındadır). Karar verilmeyenler: 118'in D1–D6 turu, yeniden başlatmalar arasında kalıcı eski/yeni ayrımı, ikinci insan desteği. Lead ayrıca 118 planının altı kararlık turunu hazırlar; o tur gelmeden 118 için kod başlamaz. Jev üç çağrıda da eşiğin altında kaldı; kararlar owner'ındır.
- **İki PR (135, 137, 2026-11-17):** PR #163 (112: kuyruktan açılan listeler sessiz bekleyişle açılır, `/mode` geçerli modda açılır) `b692f74b1`, PR #164 (123'ün ret yönlendirmeleri ilk dilimi, sekiz madde) `7c9ad0ae2` ile main'de. Yapay zekâ işaretli `init policy --apply` maddesi yapılmadı (düzeltmesi kimin politika uygulayabileceğini değiştirir; owner sorusu olarak bekliyor).
- **Düzeltme (2026-11-16/17):** "abonelik işçisi bugünkü düzenekte hiç değişiklik üretmedi" cümlesi fazla genişti: beta.1.2 ile bir Claude işçisinin dosyası çıkış koduyla kabul edilip teslim edilmişti (araç çağrıları dökümden doğrulanmadı); yazamayan Codex işçisidir: o kurulumdaki üç yazma denemesi dosya üretmedi (ilkinde okuma çağrılarının ardından hata, diğer ikisinde işçi olayı görünmeden ret kaydedildi; daha sonraki paralel deneme de reddedildi) ve beta.2 koşusunda işçi yazma aracı çağırmadı. Beta.2 ile yapılan iki deneme (127) ana daldaki işçi düzeltmesini (PR #158) sınamaz; onu sürüm öncesinde yalnız ana dal derlemesiyle deneme kurulumu yürüyüşü sınar (owner'ın giriş kodunu bekler).
- **Kayıt PR'ı ve teslim zinciri PR'ı (138, 142, 2026-11-17):** PR #165 (128–137 kayıtları ve bilinen sınır düzeltmeleri) `8b4bdece5`, PR #166 (teslim zinciri: reddin sebebi, `.git` izin kartı, iki teslim türünün cümleleri) `568e0527f` ile main'de. Yalnız bu iki PR içindir.
- **Gerçek işçi yürüyüşlerinin bulguları (139, 140, 2026-11-17; beta.2.1):** deneme kurulumunda Codex işçisi iki işte dosya yazdı ve iş çıkış koduyla kabul edildi (kurulu sürüm değil, main derlemesi; N1 ve canlı değil); teslim ise deponun `.git` klasörü grup tarafından yazılabildiği için reddedildi. Boyutlanan bütün bulgular beta.2.1'e girer (tahmin 28,5–50 saat, kartla 36,5–64; ölçülmedi); boyutlanmayan üç bulgu girmedi. Kayıtlı cümle: "deckent, `.git` izinlerini kişinin açık kart cevabıyla daraltabilir" (yalnız kök klasör; yapay zekâ için asla; denetim gevşetilmez).
- **Sohbet önerisinin planlanması (141, 144, 2026-11-17; beta.2.1):** sohbet ile planlayıcı tek yerli aynı abonelik girişini paylaştığında sohbette önerilen iş kart üretmiyor (kaynak okuması ve main derlemeli bir deneme kurulumu yürüyüşü: süren tur girişin tek yerini tutuyor, planlayıcının tur içindeki ikinci çağrısı reddediliyor). Owner "aynı turun içinde planlansın" dedi: ikinci model çağrısı ve ikinci yer yok. Tasarım incelemesinden sonra iki kaybı bu dal için kabul etti: ayrı planlayıcının dar ve araçsız bağlamı yoktur (önceki konuşma ve araç çıktıları planı etkileyebilir; kart ve politika işin ne yapabileceğini sınırlar, planın doğruluğunu değil); ikinci deneme yoktur (kota, kesilme, iptal ya da geçersiz planda ret; kişi yeniden ister). Brain sohbetle aynı girişte ama başka modeldeyse planı sohbet modeli yazar (Brain kapılarından geçerek) ve kart "Planlayan: X; seçtiğin Brain Y aynı girişi paylaştığı için kullanılmadı" der; ayar değişmez. Brain başka bir girişte ya da API anahtarındaysa bugünkü ayrı yol kalır. Söylenen bedel: tahmin 32–56 saat (24–48 idi; ölçülmedi); kurulu araç "plan adımından sonra üretilmiş cevap" kanıtını veremiyorsa o araçta bu yol reddeder ve o dalın kabulü açık kalır. Karara bağlanmayan: giriş başına kapasite tasarımı; açıklanmayan 331 saniyelik bekleme.
- **Yeni kurulumda yapay zekâ yürütme izni (143, 145, 2026-11-17; beta.2.1):** Beta.2.1 adayının incelemesinde, yeni kurulumun geniş ve kalıcı yapay zekâ yürütme iznini kişinin terminalde açık onayı olmadan verebildiği bulundu. Owner'ın seçimi: ilk politika her kurulum yolunda bugünkü içeriğinde kalır (izin içinde olmaz); kişi terminalde olmadan hiçbir yol bu izni yazmaz; `deckent init` sihirbazını terminalde bir kişi çalıştırıyorsa sihirbaz ilk politikadan sonra tek kart sorar; diğer bütün ilk kurulum yolları izinsiz tamamlanır ve kişi sonradan `deckent policy upgrade` ile ekler. Owner sonra yön yazdı ("kurulum kullanıcıyı ve kurumu yormayacak en otonom şekilde olsun, isterse sonradan yetkileri kıssın"; yön kaydıdır) ve sorulunca seçti: kart kalır, "İzni ver ve devam et" hazır seçilidir (Enter izni verir). Söylenen bedel: +6–12 saat (tahmin); okumadan Enter'a basan kişi geniş ve kalıcı izni vermiş olur; izinsiz tamamlanan kurulumda sohbetten önerilen iş kişi izni ekleyene kadar ilerlemez; 133'teki "yeni kurulumda şablonla gelir" ifadesi "sihirbaz kişiye sorar" olmuştur. Seçilmeyen: izni her kurulumda baştan vermek (açık istisna); kurulumda hiç sormamak. Açık bulgu: ilk politikadan daha geniş yetki isteyen profil kurulumunda yapay zekâya ait çağrıyı ayırt etme denetimi doğrulanmış bir düzeltmeyle kapanmadı. Güvenli kullanım için ilk kurulumu kendiniz yapın ve daha geniş yetkili profili kendi etkileşimli terminalinizde uygulayın. İlk politika için düzeltme kararı beta.2.1 kapsamındadır. İnceleme ayrıntıları özel kayıttadır.
- **Politika kartındaki genişlik cümlesi (2026-11-17, düzeltme):** lead 134'ü "cümle kartta zorunlu" diye fazla okumuştu; kayıt "güncellemenin önizlemesi genişliği söyler" der. Kartta gerçek değişiklik önce ve eski sınırıyla gösterilir; cümle yalnız tamamı sığarsa eklenir; yeni ret eklenmedi.
- **Lead hatası (2026-11-17):** tırnaksız bir kabuk metni içindeki komut adları çalıştı; biri ana klasörde kişisiz `deckent init` idi (yalnız kurulum planını yazdıran yol). Yalnız dosya adlarına ve değişme zamanlarına bakıldı: politika, bağlar ve yapılandırma dosyalarının zamanı değişmemişti, yeni durum dosyası görülmedi; içerik karşılaştırılmadı, canlı günlük okunmadı. Owner'a ve incelemeye bildirildi.

<a id="owner-kararlari-2026-11-17-20-beta21"></a>
## Owner kararları — 2026-11-17…2026-11-20: beta.2.1 kararları ve sıra

Kaynak: dış `proof/BETA2/OWNER-ROUND-2026-11-12.md` (owner cevapları ve 20 Kasım yönü).

- **Geri alınmış yürütme izni (146, 2026-11-17):** "Geri alınmışsa 'şimdi değil' seçili (Önerilen)". Arşiv iznin verilip geri alındığını gösterirse sihirbaz "Şimdi değil" seçili açılır. İzni geri getirmek için kişi "İzni ver"i açıkça seçer. Hiç verilmediği durumda 145'in varsayılanı geçerlidir. Söylenen bedel: +1–2 saat (lead tahmini), mevcut arşivin okunabildiği varsayımıyla yeni kayıt alanı yok; geri alma arşivden bu yolla anlaşılamazsa lead owner'a döner. Sihirbazda verilen yalın "Şimdi değil" hatırlanmaz. Kurulum yeniden çalıştırılıp Enter'a basılırsa izin verilir. Tasarım ve kaynak okuması yapıldı. Arşivden geri almayı tanıma kodda doğrulanmadı. Ayrı kanun denetimi/Jev yok. Seçilmeyenler: "hayır"ı da hatırlamak (yeni alan, en erken beta.2.2 veya owner istisnası), 145'i koşulsuz bırakmak. B16, Desktop kurulumu ve ikinci insan bu cevapta karara bağlanmadı.
- **Politika kartında yapay zekâ satırları ve tam önizleme (147, 2026-11-17):** "Yapay zekâ satırları önce; önizleme tam (Önerilen)". Kartta ve önizlemede yapay zekâ kimliğine izin veren ya da izni genişleten satırlar önce gelir. Komut satırı önizlemesi her değişiklik satırını gösterir. Satır içindeki değerlerin kısaltılması sürer. Kart göstermediği satırları sayıyla veriyorsa bunu açıkça söyler. Kayıtlı 2048 karakter sınırı kalır, yeni ret yok. Söylenen bedel: +4–8 saat (kod ve hedefli test tahmini), sunulan sıra değişir ve yapay zekâ satırları bile karta bütünüyle sığmayabilir. Düzeltme: lead'in "önizleme her şeyi gösterir" sözü yanlıştı. Mevcut önizleme de aynı sınırlı açıklamayı basıyordu. 143'teki ayrı küçük yayın o sırada kodlanıyordu. İncelenmiş veya kurulu değildi. Ayrıca 145 sırasında söylenen "her seçenekte … --rollback" çok kapsamlıydı: Astra 3247 kaynak okumasında tek kapsamlı geri alma, birlikte eklenen birden çok kapsamdaki kuralları eşleyip kaldıramıyordu. Önizleme bunu söyler. Lead komutun bu durumda da çalışmasını 134'ün mevcut kapsamı saydı (+3–6 saat, ölçülmedi. Önce tasarım incelemesi). Başka kapsamın iznini kimin çekebileceği için yeni kural gerekirse owner'a döner. Yeni kurulumda bir terminal testindeki ayrı geri alma reddi de bildirildi (3262. Kurulu kabul yok). Seçilmeyenler: açıklama sığmazsa kartı reddetmek (ayrı yayınlar, onaylar ve ara durumlar), bugünkü hali bırakmak. Sunulmayanlar: sınırı artırmak, cümleye yer açmak için gerçek satırları kesmek, sürümü bölmek, ara sürüm. Karara bağlanmayanlar: ikinci insan onayı, satır içi kısaltmayı kaldırmak, bekleyen değişikliğin tam haline karttan ulaşmak, B16 ve 118 turu. Kanun denetimi HOLD (beş MAJOR), düzeltme PASS. Jev 12e6c678 yanlış öncülle soruldu. Düzeltilen bağlam 2bc6fce5: 0,80 / 0,07 / 0,02 / 0,06 / 0,05, yeterlilik 0,56, eşik altında.
- **İki PR'ın birleştirilmesi (148, 2026-11-17):** "İkisini de birleştir (Önerilen)". PR #167 (138–145 kayıtları ve iki bilinen sınır) ve PR #168 (D2 hazırlık doğruluğu ve dört terminal düzeltmesi) main'e alındı. #168 başı `0fc558ac5`, Astra PASS 3258/3261 ve aynı başta yeşil hosted CI. Owner'a kaynak incelemesi, hedefli koşular ve hosted CI olduğu, kurulu derlemede yürüyüş ve sürüm olmadığı söylendi. Yetki yalnız bu iki PR içindi.
- **Aynı tur protokol kayıtları (149, 2026-11-17):** "Codex kaydını al, Claude'u hazırla (Önerilen)". A deneme kurulumunda deckent'in kendi giriş dizinindeki mevcut Codex aboneliğiyle tek protokol çağrısı (CLI 0.169.0, gpt-6.1-sol, en fazla üç dakika) yapılabilir. Başarısızlık bildirilir. Yeniden deneme için yeniden sorulur. Claude CLI aynı kuruluma hazırlanır; Claude çağrısı ancak owner kendi seçtiği planla giriş yaptıktan sonra. Söylenen bedel: API ücreti yerine abonelik kotası. Çıktı deneme kurulumu ve kanıt alanında tutulup gizli bilgi için incelenir, giriş dosyası okunmaz. Claude'un tarayıcıyla giriş yolu deneme kurulumunda henüz denenmemişti. Seçilmeyenler: yalnız Codex, şimdi çağrı yapmamak. Yetki yalnız bu kayıtlara verildi.
- **Geçmişi doğrulanamayan yürütme izni (150, 2026-11-18):** "'Şimdi değil' seçili (Önerilen)". Sihirbaz kartı gösterilebiliyorsa ve izin sınıflandırması gerçekten "bilinmiyor" ise kart "Şimdi değil" seçili açılır ve eski durumun doğrulanamadığını söyler. İlk yayın veya köken kanıtı, günlük eksikse, geçersizse, değişiyorsa ya da güncel hazırlıkla eşleşmiyorsa doğrulanamayabilir (örneğin ilk politika içeriği farklıysa, profil yolu, elle yazılmış politika, taşınmış proje veya aynı dosyaların sonradan benimsenmesi). Yönetilen yazımlardan sonraki arşiv eksik, tutarsız, çatallanmış, okunamaz ya da okuma bütçesini aşmış olabilir. Bunlar tek başına "bilinmiyor" sonucu vermez. Kanıtlı geri alma "geri alınmış"tır ve hiç yönetilmemiş politika "hiç verilmemiş" olarak doğrulanabilir. Söylenen sınırlar: izin seçiliyken okumadan Enter izin verir, yalın ret hatırlanmaz, izinsizken sohbet işi ilerlemez, günlük/politika/arşivin birlikte geri sarılması tespit edilmez. Kaynak okuması, yazarın geçici kurulum testleri ve inceleme analizi 3275 vardı. Lead koşusu sürüyordu, birleşik inceleme ve kurulu kabul yoktu. Seçilmeyen: bilinmeyende "İzni ver" (+1 saat tahmin, inceleme turu, geçmiş kanıtsızken 146 zayıflar). Sunulmayanlar: silinmiş arşivle boş arşivi ayırmaya dayanan orta yol, yeni alan, bilinmeyende kartsız kurulum, sürümü bölmek, ara sürüm. Bu cevap B16'yı, Desktop'ı, ikinci insanı, yalın reddi hatırlamayı, yerel kayıtları geri sarmaya karşı mühürlemeyi, 118'i ya da canlı/N1 sınıflandırmasını karara bağlamadı. Kanun denetimi HOLD (8 MAJOR, 1 MINOR), daraltılan düzeltmede HOLD (1 MAJOR), son dar düzeltmede PASS. Jev d5802a12: 0,97 / 0,00 / 0,00 / 0,03, yeterlilik 0,64 (eşik 0,67), gölge 0,73.
- **N1 işçi denemelerinin sırası (151, 2026-11-18):** "N1 denemeleri beta.2.1'i beklesin (Önerilen)". 127'deki iki küçük N1 belge işi, F4 ve R1–R6'nın önkoşulu olmaktan çıktı. Kartlar sırası gelince başlar; F4 tasarımı koddan önce owner'a gelir. Şimdi owner'dan N1 adımı istenmez. Söylenen bedel: N1 gerçek işçi kanıtı geçişten sonra gelir. O zamana dek Claude işçisi yalnız deneme kurulumunda, owner'ın girişinden sonra denenebilir. Kartlar iki koşu ve tek model ailesinin deneme kanıtına dayanır. PR #158 main'deydi; beta.2 eski yönergeyi ve sekiz çağrı sınırını kullanıyordu (kaynak okuması). Seçilmeyen: önce denemeler (owner'a 20–40 dakika tahmin, eski derlemenin sonucu). R7, 118 turu ve F4 tasarımı karara bağlanmadı. Ayrı kanun denetimi ve Jev yapılmadığı söylendi.
- **İşçi kurulmadan terminalde ve CLI'da /do (152, 2026-11-18):** "Kartsız kalsın, açıkça yazsın (Önerilen)". İşçi kurulmadığında terminalde `/do` klasörde doğrudan ve kartsız çalışır; 2026-10-28 K4/K5'in her etkiden önce kart kuralının bu durumdaki yerini alır. Terminal yardımı bunu söyler, CLI yardımı işçi yoksa `deckent do` komutunun reddettiğini yazar; CLI davranışı sürer. Sohbet turu onayı, mod ve sandbox geçerlidir. Doğrudan yazılır, teslim kartı ve geri alma yoktur. Kaynak yorumundaki 2026-11-02 owner sözü karar günlüğünde bulunmadı. Tahmin 2–4 saat. Seçilmeyenler: kartı geri getirmek, iki yüzeyde de reddetmek. Jev kartı geri getirmeye 0,69, öneriye 0,03 verdi.
- **Model açarken kişi tanığı (153, 2026-11-18):** "Açmak kişi tanığı istesin (Önerilen)". CLI ve MCP'den model açmayı kişi terminal tanığı doğrular. Söylenen bedel: yeni ret. Bugünkü politika izin verse de AI/MCP istemcisi modeli tek başına açamaz, doğal dille başlatılan işlem o adımda kişiyi bekler. Tahmin 6–10 saat. Seçilmeyenler: yalnız politika ve doğru ekranlar, yönetilen "yasak model" kuralı (16–28 saat ve kayıt tasarımı).
- **Giriş yerini tutan beklemedeki iş (154, 2026-11-18):** "Kural kalsın, hata tutan işi söylesin (Önerilen)". Beklemedeki Run giriş yerini tutar. Kapasite hatası hangi Run'ın tuttuğunu ve iptal/kurtarma adımını söyler. Söylenen bedel: iptal veya kurtarmaya kadar sohbet ve planlama durur, kişi yokken iş ilerlemez. Tahmin 3–5 saat. Seçilmeyen: hiç gönderilmediği kanıtlanan rezervasyonları bırakmak (12–20 saat, çakışma riski). Yer bırakma kuralı giriş başına kapasite tasarımıyla owner'a döner. Jev 0,32 / 0,33, yetersiz bilgi 0,29. Lead önerisini çağrıdan sonra değiştirdi.
- **Komut çıkış kodları (155, 2026-11-18):** "Doğruyu söylesin (Önerilen)". Bitmemiş, reddedilmiş ya da iptal edilmiş iş 1. Bilinmeyen komut 2. Salt gözlem 0 verir. Söylenen bedel: sıfıra dayanan betikler hata görecek. Tahmin 6–10 saat.
- **Dış giriş klasörünün sınırları (156, 2026-11-18):** "Kabul et, sınırını her yerde söyle (Önerilen)". `models connect --config-dir` deckent durum alanı dışındaki giriş klasörünü kabul eder. Her hazırlık ekranı bunun nerede kullanılamadığını, yönetilen sohbet ve işçinin hazır olmadığını söyler. Söylenen bedel: ayrım her hazırlık ekranında gösterilir. Tahmin 6–10 saat.
- **Yapay zekâ işaretli profil kurulumu (157, 2026-11-18):** "Profil kurulumuna da işaret reddi (Önerilen)". İşaretli düz kurulumdaki INSTALLATION_PUBLICATION_CHANGED hatasının sebebi bulunur ve doğru mesaj verilir. İlk politikayı aşan profil kurulumu işaretli terminalde reddedilir; 143'teki kişisiz temel kurulum yolları sürer. Söylenen bedel: yapay zekâ aracının terminalinde yazan kişi de bu retle karşılaşır. Tahmin 7–12 saat. 143'te bildirilen profil sınırının kararı budur.
- **Üç beta.2.1 grubunun kabulü (158, 2026-11-18):** çoklu seçimde üç grup da kabul edildi (kaynakta alıntılı seçenek etiketi yok). G1: yardım mevcut Codex cihaz koduyla girişi gösterir. Devir ekranı kabuğa yazılan komutun kişinin hesabıyla çalıştığını söyler; MCP `control_run` bulunmayan Run için ancak yetki denetiminden sonra RUN_NOT_FOUND verir (hata kodu değişir). G2: yapay zekâ işaretli `mcp revoke` politika iznini kaldırma kartı yaratmadan önce kişi tanığını sınar, iki sonucu gösterir ve izinli güven iptalini engellemez. G3: sınırlı desteklenen npm başlatıcı düzenlerinde sürüm yoklaması yerel çalıştırılabilir dosyayı bulur, kimliğini yeniden doğrular ve yalnız onu salt okunur bağlar. Tasarım önce incelemeye gider. Tahmin 18–30 saat. B15 (`uninstall --keep-data`) kapsamda kalır. Herhangi bir B15 kodundan önce K6 sorusu owner'a gelir. Kuralı koruyan yol adaydır, değişmesine izin verilecek kalemler kanıtlanmamıştır. 152–158 turunda söylenen toplam: brüt 48–81 saat, 25–43 saati 123 hesabında, net yaklaşık 23–38 saat (B15'in +2 saatiyle 25–40). En ucuz seçenekler 15–26 saat, lead'in ölçülmemiş takvim tahmini 3–5 iş günü. Kanun denetimi HOLD (10 MAJOR, 2 MINOR), 152–157 sonra PASS, 158 B15 cümlesinde HOLD ve dar düzeltmede PASS. Jev f6764e24, 3ba05adb, 09d31cd5, 830724ba, 3519a722, 9864dd60 eşik altında; 158 kapsam kabulü olduğu için ayrı Jev yok. Açık kalanlar: R7, 118 turu, giriş başına kapasite ve yer bırakma, B15/K6, bulunamamış B18c/B28b/B30 ve önceki "her zaman izin ver" kararının kalan fiyatı. B10a metni 152'yi izler.
- **Yetki devrinde yalnız G0 tasarımı (159, 2026-11-18):** "Önce yalnız G0, şimdi (Önerilen)". Beta.2.1 yanında 119'a göre güncellenen tasarım, yolculuk, güvenlik ve kanun denetimi, kayıtlı Jev ve bağımsız tasarım incelemesi başlar. Kod yetkisi verilmedi. D2–D6 ve R7 güncel tahmin, açık fiyatlar ve güvenlik bulgularıyla döner; S o zaman kabul veya reddedilir. Söylenen bedel: eski G0 tahmini 1,5–3 şerit günü (R7 güvenlik tasarımı dahil mi bilinmiyor), beta.2.1 takvimine ölçülmemiş 1–2 gün. Tek başına gözetimsiz başlatma sağlamaz. S'nin yalnız uygun, sınırlı ve ölçüme tabi olmayan öneride başlangıç kartını kaldıracağı. Açık beklemeler, güvenlik açıkları, D2 seçenekleri ve AI'ın kendi etiketine güvenme riski, D3(a)/D4(a) varsayımları, tek yönlü defter adımı ve geri yüklemede kayıt kaybı, 20–32'den yaklaşık 19–30 şerit gününe inen iki sürümlük tahmin ve kapsam dışı işler söylendi. 160–162 turundaki düzeltme: köken alanı tek başına kabukta AI kimliğini kanıtlamaz; S yalnız doğrulanmış sohbet/MCP önerilerine uygulanır, kabuk AI kapsamı ayrı ve fiyatlanmamıştır. Seçilmeyenler: S'yi şimdi kabul etmek, planın tamamını açmak, hiçbirini yapmamak. Sunulmayanlar: eski doğrudan `run create`, sürümü bölmek, ara sürüm. Teslimi/dala almayı otomatikleştirme ve giriş başına kapasite de açık. Kanun denetimi HOLD (8 MAJOR, 2 MINOR), düzeltmede HOLD (iki MINOR ve iki eski cümle), dört cümle denetçinin metniyle değişti, üçüncü denetim koşulmadı. Jev e1dcf184: yalnız G0 0,95, yeterlilik 0,59 (eşik 0,67).
- **Yetki devri sınıfları, ilk sürüm sınırları ve işçi kontrol kanıtı (160–162, 2026-11-18):** 160 "Yalnız düşük + etiketleme keşfi (Önerilen)". İzin yalnız "low" etiketli sınıfları kapsar. Model çağrısı olmadan, etiketin nerede seçildiği ve bağımsız örnekler 0,5–1 şerit günlük salt okunur keşifle incelenir. Onarım fiyatı ya da fiyatlanamadığı owner'a döner. İncelenen üç plan kapsama girmez. Güncel kapsama ölçülmedi. AI etiketi düşük etkiyi kanıtlamaz. Seçilmeyen: keşifsiz "low", "normal"e yükseltilebilen tavan. 161 "Bitiş tarihi + toplam sayı zorunlu (Önerilen)". S'nin ilk sürümünde iki sınır da zorunlu. 55/56/58 frenleri, süresiz izin ve 64'ün toplam sınırı kaldırma hakkı daha sonraki adımda. Seçilmeyen: frenleri ve süresiz izinleri ilk sürüme almak (+3–5 şerit günü, tahmin). 162 "Önce kanıt toplansın (Önerilen)". Salt okunur kaynak çalışması ve yalnız A deneme kurulumunda gerçek işçi denemeleri yapılır; A/B/C/D arasındaki öneri ve fiyatlar geri gelir. Tahmin 1–2 şerit günü, kanıtın o sürede tamamlanma garantisi yok. Gerçek işçi denemeleri abonelik kotası tüketir; tüketim miktarı ölçülmedi. Kural ve mekanizma seçilmedi. Ortak tahmin: S, G0 dahil D2(a)/D3(a)/D4(a) ile yaklaşık 23–38 şerit günü, belirsizlik en az ±%40. Dört ana güvenlik açığı açık. D4/D5 okuyucu biçimleri ve sürüm çakışmaları anlaşıldığında, D6 sınıf ve sınırdan sonra döner. Üç D6 cümlesi taslak ve belge incelemesinden geçmiş durumda. Owner onayı yok. S kodu, kabuk AI kapsamı, teslim/dala alma otomasyonu ve giriş başına kapasite karara bağlanmadı. G0 belge PASS 3291, kanun denetimi HOLD (7 MAJOR, 2 MINOR), düzeltme PASS. Jev 1e72e436: 0,97, yeterlilik 0,78 (iki eşik geçildi); 15173d17: 0,29 / 0,32, yeterlilik 0,51 (eşik altında, seçenekler ayrışmadı). A94d4071: 0,84, yeterlilik 0,62 (eşik altında).
- **Reddedilmiş işçi hedefini yeniden doğrulama ve süresi dolan çağrı (163, 163a, 163b, 2026-11-19):** 163a "Evet, beta.2.1'de (Önerilen)". Mimari "yalnız o tur" kuralına açık istisna: kapsamda politika yönetme izni olan kişi, yapay zekâ işaretsiz terminalden adı belli tek hedefi yeniden doğrulatır. Kart abonelikten bir model çağrısı olacağını söyler. Eski ret silinmez, arşivlenir. Hedef, onarılan korumada yeni kanıtla açılır. AI veya MCP başlatamaz. Olağan zamanlama reddedilmiş hedefi çalıştırmaz. Söylenen bedel: 24–40 saat (ölçülmedi). Geri dönüşte aynı hedef ve mühürle eski derleme yeni doğrulamayı kabul edip eski kusurla tekrar reddedebilir, farklı mühür ayrı hedef okur. Yeni kayıt biçimi gerekirse bu kısım beta.2.1'de çıkamaz ve owner'a döner. 163b "Devam etsin (Önerilen)". Kart, çağrı başlamadan sona erdiyse ve bu kaydedilip sonuç zamanında iletildiyse işçi devam eder. Çağrı asla çalışmaz, izin yeniden kullanılamaz, model o çağrının sonucunu "süresi doldu" olarak okur. Kayıt zamanında kapanamazsa işçi sonucu bilinmiyor olarak durur. Tahmin 6–12 saat. 163c (öneri varsayılan 5 sn, tavan 30 sn, tahmin 4–8 saat) yalnız gereği kanıtlanırsa ayrı sorulur. Paket kuralıyla soru sorulmadan bildirilen onarımlar: koruma 12–22, dar etki kaydı 12–20, metinler 6–12 saat (toplam 30–54 saat, ölçülmedi. Lead takvim tahmini 4–7 iş günü). Sunulmayanlar: tüm başarısız çağrılar için korumayı gevşetmek, retleri kendiliğinden veya yaşa göre temizlemek, eski retleri geride bırakan derleme kimliği değişimi, ara sürüm, sürümü bölmek. Karara bağlanmayanlar: eski takılmış işleri uzlaştırmak (kapsama girerse 12–24 saat), politika yöneticisi dışında kimin doğrulama başlatabileceği, 163c. Kanun denetimi HOLD (7 MAJOR, 2 MINOR), ikinci HOLD (2 MAJOR). Denetçinin metni uygulandı, üçüncü koşu yok. Tasarım Rev 3 PASS 3329. Jev 163a c394cd28: 0,40 / 0,17 / 0,08 / 0,35, yeterlilik 0,30, gölge 0,21; 163b 34048664: 0,47 / 0,06 / 0,08 / 0,39, yeterlilik 0,24, gölge 0,23. 163c için d7e78a6e danışması var, soru sorulmadı.
- **Codex 6.2 aday sırası (164, 2026-11-18):** "Kanıttan sonra ilk aday (Önerilen)". Codex abonelik kanalında, dal derlemesiyle deneme kurulumunda başarılı gerçek işçi koşusundan sonra gpt-6.2-sol standard ve deep listelerinde gpt-6.1-sol'un hemen önüne geçer. gpt-6.2-astra aday sırasına girmez. İki model önceki modellerin katalog ve rol satırlarını örnek alır. Rol kaydı etkinleştirme veya kanıt vermez. Önerilen alt CLI sürümü 0.169.1 (işçi profili sürümü. İmaj yenilemesinde uyarı). Birleştirmeden önce A deneme kurulumunda her model için bir gerçek işçi koşusu (abonelik kotası ölçülmedi). Koşusu başarısız olanın rol satırı kaldırılır ve owner'a bildirilir. Otomatik seçilmez, bu tek başına açık model bağını engellemez. Main tabanı, bağımsız inceleme, hosted CI ve owner birleştirme onayı gerekir. Beta.2.1 ile owner geçiş onayına bağlıdır. Katalog etkinleştirmesi kurulumda ayrı yetki gerektirir. Bakım ekibinin uygulama adımları özel kayıttadır. Tahmin 5–9 saat. Sunulmayanlar: kanıtsız aday sırası, ara sürüm. OpenAI API, OpenRouter ve gpt-6.1-terra kapsam dışı ve kararsız. Kanun denetimi iki kez HOLD (6 MAJOR, 1 MINOR; 2 MAJOR, 2 MINOR). Dört cümle uygulandı, üçüncü koşu yok. Jev 999b3570 (Rev 1 seçenekleri): 0,60 / 0,17 / 0,08 / 0,15, yeterlilik 0,50, gölge 0,51.
- **İlk kapalı teknik davet (165a, 2026-11-19):** "Codex + Terminal (Önerilen)". İlk kapalı teknik kullanıcı daveti, birleştirilmiş beta.2.1 adayında tek Codex aboneliğiyle uçtan uca yürünmüş terminal yolculuğuna bağlıdır. Söylenen bedel: Claude ilk kullanıcı sonucu yoktur. Davet Desktop, gözetimsiz iş, kapasite veya ERP için sonuç vermez. İki sağlayıcı kontrolü ve kabul edilen bütün işler aynı sürümde kalır. Claude uçtan uca yürüyüşü, Team kotası tavanı ve davet tarihi açık (1–2 Aralık karar noktası, taahhüt yok). Yayın, birleştirme, canlı ve N1 onayları ayrıdır. Ürünleşme metninin ilk kanun denetimi HOLD (6 MAJOR, 2 MINOR). Denetçinin cümleleri uygulandı ve ikinci kez koşulmadığı söylendi. Sonraki diğer-model metin denetimi HOLD verdi, kararları yeniden açmadı. İlk olumlu yolculuk 119 ve aynı tur planlamayı tek kurulu derlemede ister. Jev ec225ce8: 0,59, yeterlilik 0,51, eşik altında.
- **Yürütme iznini uygulama kartının varsayılanı (165b, 2026-11-19):** "Sihirbazla aynı kural (Önerilen)". Yönetilen uygulama komutundaki yeni kişi kartı 145/146/150'yi izler. İznin hiç verilmediği kanıtlandıysa "İzni ver" seçilidir. Daha önce geri alındıysa ya da geçmiş bilinmiyorsa geçerli politikayı koruma seçilidir. Söylenen bedel: ilk durumda okumadan Enter'a basmak geniş kalıcı izin verir. Jev 54270bd9 geçerli politikayı her zaman korumaya 0,62, sihirbaz kuralına 0,21 verdi. Yeterlilik 0,36, eşik altında.
- **Doctor'da kurulum ve ilk işçi (165c, 2026-11-19):** "Ayrı satırlar (Önerilen)". İşçi havuzu yoksa ilk sayfada kurulum sağlığı ile ilk işçinin başlayamadığı, sebebi ve sonraki adım ayrı gösterilir. Genel durum sözcüğü kurulumu anlatır. Söylenen bedel: yalnız başlığı okuyan kişi yine "hazır" görür. Ayrı satırlar 156'ya girer. Jev 1feb51b6: 0,49, yeterlilik 0,30, eşik altında. İşlemci sınırı sorusu 165d sorulmadı (Jev 9c29146e: 0,91, yeterlilik 0,55, eşik altında). Yürürlükteki sınır aday çıkınca gündeme gelir.
- **Claude protokol kaydının maskeli kopyası (166, 2026-11-19):** "Maskeli haliyle gönder (Önerilen)". Team girişiyle alınan kaydın maskeli kopyası açık depoya girebilir. Kurumun hız sınırı satırının gerçek değerleri kullanılmaz. Kimlikler ve yollar yapaydır, değişen alanlar manifestte yazılır. Söylenen bedel: maskeli kopya açık depoda kalıcı olur. Aynı tur dalı yalnız incelemesi tamamlanan SHA ile gönderilebilir.
- **Doctor durum kartı PR'ı (PR #169, 2026-11-19):** "Birleştir (Önerilen)". İncelenen `ac7997c92` PASS 3323 ve hosted CI 48 geçti, 1 atlandı. PR `8d84de98d` ile main'e alındı. İşlem gücü sınırı nedeniyle main kurulum ve derleme adımları sırada kaldı. Yetki bu PR içindi.
- **Hosted test parçası süre sınırı PR'ı (PR #173, 2026-11-19):** "Birleştir (Önerilen)". `dd220be89` PASS 3347. Hosted koşuda 48 geçti, en yavaş parça 5 dakika 36 saniye. PR `afa80d0db` ile main'e alındı. Yetki bu PR içindi.
- **Hosted süre ağırlıkları PR'ı (PR #174, 2026-11-19):** "Birleştir (Önerilen)". `09576b214` PASS 3372. İlk hosted denemede `beuser-boot.test.ts` hatasının sebebi belirlenmedi ve hata tekrarlanmadı. Yeniden koşu 51 geçti, 2 atlandı. PR `59b3b54c5` ile main'e alındı. Yetki bu PR içindi.
- **Aynı turda kayıtlı cevabı okuma yetkisi (167, 2026-11-19):** "A · Sistem, kişinin izniyle (Önerilen)". Sistem, karttan önce ve okuma için ayrı onay almadan bu sohbet bağlantısında doğrulanan kişinin aynı kapsamdaki geçerli iznini kullanır. Okuma tek kullanımlık bağla bu turun kayıtlı cevabına sınırlıdır. Yapay zekâ kimliğine doğrudan içerik okuma izni verilmez. Ham cevap yapay zekâ kimliğine, araç çıktısına, geçmişe ya da günlüğe gitmez. Kimlik, izin veya kayıt bağı doğrulanamazsa adım kart, yeni model çağrısı veya Run üretmeden durur. Söylenen bedel: AI'ın başlattığı akış kart öncesi kişinin iznini kullanır. İçerik okuma izni olmayan kişi aynı turda plan alamaz. alpha.64'teki ayrı planlayıcının kişi kanalından okuması (`99b30f439`) ekibin uygulama seçimiydi. Bundan sonra bu karar kapsar. Seçilmeyenler: AI kimliğine yeni dar okuma, erteleme, önceden açık kişi onayı. Sunulmayanlar: AI kimliğine genel içerik okuma, sürümü bölmek, ara sürüm. Okuma izni olmayan kişinin alternatif sohbet yolu ve saatler açık. Kanun denetimi HOLD (6 MAJOR, 2 MINOR). Denetçi cümleleri uygulandı, ikinci koşu yok. Jev 06b21321: A 0,78, B 0,02, C 0,01, D 0,01, yetersiz bilgi 0,17. Yeterlilik 0,51, iki eşik de geçilmedi.
- **Aynı Codex araç öğesine ikinci farklı istek (168, 2026-11-19):** "Yalnız o turu durdur (Önerilen)". Açık araç öğesi ilk isteğe ayrıldıysa ikinci farklı istek onay veya çalıştırmadan önce reddedilir. Yalnız o tur durur, gerekçe ve sonraki adım gösterilir. Sonraki mesaj veya işçi denemesi normal çalışır. Ayırt edilemeyen iki açık öğenin ikisi de durur. Söylenen bedel: yeni duruş. Kabul edilmiş ilk istek geri alınmaz, sonucu belirsizse yeniden denemeden önce kontrol edilir. Kasıtlı aynı paralel çağrılar da durur. Mevcut kayıtla işçi hedefini açık tutmak mümkün olmazsa owner'a döner. Yeni kayıt alanı yok, tahmin 6–12 saat. Seçilmeyenler: hedefi kapatmak, modele ret verip devam etmek, durdurup CLI kimliğini araştırmak. Sunulmayanlar: önce çalıştırıp sonra kaydedip durdurmak, CLI kimliğini zorunlu tutmak, beta.2.1 dışında bırakmak, sürümü bölmek, ara sürüm. Kanun denetimi HOLD (1 BLOCKER, 5 MAJOR, 1 MINOR). Cümleler ve seçenekler düzeltildi. Jev 4a4b3c53: yalnız tur 0,68, durdur ve araştır 0,31, diğerleri 0. Yeterlilik 0,65, iki eşik de geçilmedi.
- **Owner'ın terminal hedefi (yön, 2026-11-20):** Beta hedefi, owner'ın kendi işini yalnız deckent terminalinde yürütmesidir. İşler, owner'ın çalışan terminalde sohbet cümlesinden plan kartına, işçiye ve teslimata kendi terminalinden ulaşmasına göre sıralanır. "Bu işler bitince" ifadesinin kapsamı 169'da sorulup netleşti. Yetkili geçişten sonra owner yapılanların ve durumun kapsamlı analizini istedi.
- **Tek beta.2.1 geçişinin kapsamı (169, 2026-11-20):** "Önce tüm beta.2.1 bitsin". Geçiş onayı kararlaştırılmış beta.2.1 işlerinin tamamlanmasını bekler. Tek sürüm kalır. Soruda sayılanlar: sürmekte olan 119, K1–K3, işçi hata sonucu A ve 168, 156, Codex 6.2 kataloğu. Henüz başlamamış 152–155, 157, 158 grupları, 163a/b, dar etki onarımı C, metinler, önce K6 sorusuyla B15 ve önce tasarımıyla F4. Envanter notu (2026-11-20): sorudaki sayım eksikti. Önceki kararlardan gelen şu yükümlülükler de "tüm beta.2.1" içindedir ve 169'da tek tek yeniden onaylanmamıştır: bağ, denetim ve kullanım yazıcıları ile üç aşamalı okuyucular, 114 Docker onarımı, R1–R6, 123'ün kalan düzeltmeleri, 164. Soru listesi teslim listesi değildir. Söylenen bedel: geçiş haftalar sonra (yalnız dört grubun tahmini 135–222 saat, ölçülmedi). Bu geçişe kadar çalışan terminalde sohbetten iş başlatılamaz. Seçilmeyen: önce sürmekte olan işler, kalanlar sonra. Owner kendi talimatını netleştirdi. Kanun denetimi ve Jev yapılmadığı söylendi. Birleştirme ve her geçiş için zamanı gelince açık owner onayı gerekir.
- **Beta.2.1 adayının geniş doğrulaması (170, 2026-11-20):** "Koşmasın, hosted CI yetsin". Kanun 7'ye bu aday için açık istisna: yerel tam test paketi koşmaz. Her iki Node sürümündeki hosted CI geniş kapsamlı kanıttır. Söylenen bedel: yalnız bu makinenin Docker ya da yalıtım testlerinde görülen hata canlıdan önce gözden kaçabilir.
- **İşçi bağımlılıklarının mühürlü kopyası (172, 2026-11-20):** "A · Mühürlü salt okunur kopya (Önerilen)". Yerel işçi kurulu paketleri deckent'e ait mühürlü salt okunur kopyadan alır. Ağaç taranıp kopyalanır, işe kabulde kilit dosyası ve onaylı dosya listesine bağlanır. Yalnız ağaç içinde kaldığı kanıtlanmış bağlar kabul edilir. İşçi kabuğu çevrimdışı kalır. 2026-11-09 B4(a) uygulanır. Söylenen bedel: her tutulan kopya disk kullanır. Tepe disk kullanımı ve tarama süresi ölçülmedi. İlk yol 14–22 saat tahmin, hazırlanmış ve onaylı listeye bağlı. Seçilmeyenler: değişmez ağacı salt okunur bağlamak, yönetilen ağ erişimiyle kurulum, bağımlılık erişimi vermemek. Sunulmayanlar: F4'ü ertelemek, ara sürüm, sürümü bölmek. 171/172 ortak kanun denetimi HOLD (8 MAJOR, 1 MINOR), cümleler uygulandı. Jev f7cfa529: mühürlü kopya 0,80, yetersiz bilgi 0,17, yeterlilik 0,38. 171 henüz sorulmadı. İki ürün önizlemesiyle değişen kalemin kanıtı önce toplanır.
- **Paket listesini hazırlayan kişi ve ilk dilimin kabulü (172a, 172c, 2026-11-20):** 172a "Kişi hazırlar ve onaylar (Önerilen)". İlk sürümde paket ağacını ve dosya listesini kişi hazırlar ve onaylar. Söylenen bedel: proje başına elle adım, paketler değişince tekrar. Seçilmeyen: deckent hazırlasın (fiyatlanmadı). 172c "Yeterli (Önerilen)". İlk dilimin kabulü için kurulu deckent'te kişinin onayladığı gerçek işçi seçilen paketlerle tip kontrolü ve hedefli test çalıştırır ve sonuçları o işte kaydeder. Tam derleme, başka paket düzenleri ve kişi yokken kontrolleri kimin onaylayacağı (R7/162) karara bağlanmadı.
- **Paket listesindeki gizli bilgi örüntüsü eşleşmeleri (172b, 172b-2, 2026-11-20):** 172b-2 "A · Listeyle birlikte onayla (Önerilen)", önceki 172b "Reddet (Önerilen)" cevabının yerine geçti. Önceki otomatik ret S6'dan sıkıydı, dosya başına kayıtlı kişi onayı seçilmemişti ve temiz paketi de durdurabiliyordu. İlk paket dilimi için yapılan tarama örüntü eşleşmeleri bildirdi. Bu bulgu tek başına bir kimlik bilgisinin açığa çıktığını göstermez. Tarama kanıtı özel kayıttadır. Son karar: örüntü eşleşmesi tek başına kopyayı reddetmez. Listeyi onaylayan kişi her eşleşen dosyanın yolunu ve kural adını görür, değerini görmez. Dosyaları listeyle onaylar. Onay o içeriğe bağlıdır. Dosya veya eşleşme değişirse yeni onay gerekir. Sistemde kayıtlı gizli değer her durumda reddedilir. Söylenen bedel: yol ve kural adı içeriğin güvenli olduğunu göstermez. Kayıtlı olmayan gerçek gizli bilgi yanlışlıkla onaylanırsa işçi okuyabilir ve model sağlayıcısına gönderebilir. 14–22 saate ek 3–6 saat (ölçülmedi). İnceleme, kurulu kabul ve kişinin tekrarlanan emeği ayrıca. Yeni defter alanı gerekirse 106 uyarınca owner'a döner. Seçilmeyenler: paket başına onay, bugünkü S6 kuralı, reddi korumak. Kanun denetimi HOLD (7 MAJOR, 2 MINOR). Cümleler uygulandı, ikinci koşu yok. Jev 7f70af0d: reddi koru 0,44, A 0,21, yeterlilik 0,40, eşik altında.

## Owner kararları — 2026-11-20…2026-11-22: paket onayı, açık kayıt kuralı ve npm kurulumlu sağlayıcı

- **Mühürlü paket kopyalarının disk sınırı (173, 2026-11-20)**

  deckent, hazırlık alanı ve yarım kopyalar dahil, mühürlü paket kopyaları için kurulum genelinde tek disk sınırı uygular. Varsayılan 2 GiB'dir ve yetkili kişi ayardan değiştirebilir. Doğrulanmış aynı kopya yeniden kullanılır. Yeni yazım için yer yoksa yazım başlamadan gerekçesiyle reddedilir. Bir proje ortak alanı doldurabilir. Ürün eski kopyaları kaldırmaz ve kaldırma komutu sunmaz. Kaldırma komutu eklemek ve kurulumun dışarıdan sağladığı disk kotasına dayanmak seçilmedi. Şirket ya da proje başına pay, kopya kaldırma ve saklama politikası açık kaldı.

- **Paket listesinin hazırlanması ve incelenmesi (174, 2026-11-20)**

  174, listeyi kişinin hazırlamasını öngören 172a'nın yerine geçti. deckent listeyi yerel npm önbelleğindeki arşivlerden üretir ve arşivleri depoya kaydedilmiş kilit dosyasına göre çevrimdışı doğrular. Bir arşiv eksikse komut durur. Kişi tam listeyi ve her eşleşmenin dosya yolunu, kuralını ve içerik özetini (hash) inceleyerek onay verir. Önbellek yeni bir yerel okuma yüzeyi açar. Liste üretimi ve doğrulama aynı hatayı paylaşırsa ikisi de hatayı gözden kaçırabilir. Arşivleri kişinin belirttiği dizinden almak seçilmedi.

- **İkinci sağlayıcıyla sınırlı deneme (175, 2026-11-20)**

  Düzeltmelerin bir araya geldiği ortak adayda, geçişten önce ikinci sağlayıcının abonelik kanalıyla tek bir kullanıcı yolculuğu denemesine izin verildi. Bir sohbet cümlesinden plan kartına, kişi onayına ve işçiye kadar en çok beş sohbet isteği gönderilebilir ve bir işçi işi başlatılabilir. Deneme sırasında sağlayıcıya yeni giriş yapılmaz. Tekrar deneme yeni karar gerektirir. Deneme kota tüketir ve ortak adayı beklediği için bu sağlayıcıya özgü bir sorun daha geç ortaya çıkabilir. Mevcut adayı ayrıca denemek veya denemeyi yalnız ilk sağlayıcıyla yapmak seçilmedi.

- **Açık karar kaydı ve Git yayın kuralı (176, 176a–176e, 2026-11-21 ve 176f–176i, 2026-11-22)**

  Açık kayıtta karar, gerekçesi ve paylaşılabilir kanıt kalır. Karar ve seçilen yaklaşım sade dille anlatılır. Owner mesajları, seçenek etiketleri, iç inceleme kayıtları, değerlendirme puanları, tahminler, hesap ve makine bilgileri aynı karar numarasıyla özel kayıtta tutulur. Mevcut açık kayıtlardaki kişisel ve kurulumla ilgili tanımlayıcılar taşınabilir yollar ve temsili adlarla değiştirilir. Geçiş kayıtları, kurulum içi adımlar ve olay kronolojisi özel kayda alınır. Açık sürüm kaydında sürüm, tarih, kaynak commit'i, PR, uyumluluk ve müşterinin toparlanmak için ihtiyaç duyduğu bilgiler kalır. Olaylarda etkilenen sürüm, kullanıcı etkisi, güvenli kullanım ve düzeltme durumu açık kalır. Dışarıdan okuyan kişi iç karar ve geçiş sürecini baştan sona izleyemez. Kuralı yalnız yeni kayıtlara uygulamak, seçenek etiketlerini ya da iç inceleme sonuçlarını açıkta tutmak veya geçiş kayıtlarını sadeleştirerek yayımlamak seçilmedi. Ticari ve rakiplerle ilgili içeriğe ilişkin kural açık kaldı.

  Kural 21 Kasım'dan itibaren commit mesajları ve pull request (PR) açıklamaları için de geçerlidir. Açık ve önceki PR açıklamaları düzeltilir. Eski metin Git geçmişinde ve PR düzenleme geçmişinde kalabilir. Git geçmişi yeniden yazılmaz. Henüz birleştirilmemiş beta.2.1 dallarının her biri kurala uygun mesajla tek commit olarak main'e alınır. Dosya içeriği incelenen dal ucuyla aynıdır ve bu eşitlik dosya ağacının özetiyle gösterilir. Ara adımlar main'de görünmez ve birleştirilen commit'in kimliği incelenen dal ucundan farklı olur. Dalları olduğu gibi birleştirmek veya her commit mesajını ayrı ayrı yeniden yazmak seçilmedi. 22 Kasım'daki netleştirmeyle (176i) commit mesajlarında ve PR açıklamalarında çalışma oturumu bağlantısı yer almaz; yapay zekâ yardımını gösteren ortak yazar satırı kalır. Önceki commit'lerdeki bağlantılar Git geçmişinde kalır; mevcut PR açıklamalarındaki bağlantılar kaldırılır.

  Çekirdek hafıza için izin, kişisel ad veya yol içeren iki dosyadaki üç satırı (176c), ikinci görüş ile iş bölme ve kök neden kanunlarında belirtilen dört satırı (176f) ve ikinci görüş kanununda ayrıca belirtilen iki satırı (176h) kapsar. Kuralların anlamı korunur, iç ayrıntılar özel kayda alınır, bütünlük listesi güncellenir. 176f ve 176h için ayrı ayrı küçük birer PR hazırlanır. 176h bağımsız incelemeden geçer. Satırların eski ve yeni hâli birleştirmeden önce owner'a gösterilir. Kaldırma yolculuğunun referans kaydındaki derleme kimliği ve testteki karşılığı korunur (176g).

- **Yeniden kullanılabilen paket onayı (177 ve 177b, 2026-11-21 ve 2026-11-22)**

  21 Kasım'daki 177, onayın nerede ve nasıl tutulacağını açık bıraktı. 22 Kasım'daki 177 bu kararı tamamladı. Aynı kurulum, şirket, kapsam, proje, iş hedefi ve profil için her tam paket sürümüne yeniden kullanılabilen bir onay verilir. Her Run kendi işe kabul ve politika kontrollerinden geçer. Deftere alan veya tablo eklenmez. 177b uyarınca kapsamda hem ayar hem iş hedefi yetkisi bulunan ve terminalde kimliği doğrulanan kişi onay verir. Onayı, yetkisi süren onaylayan kişi veya kapsam yöneticisi geri alabilir. Geri alma, bu onaya dayanan yeni işe kabulleri durdurur. Paketleri yeniden açacak yeni deneme veya yeniden başlatmada onay ve tarama yeniden doğrulanır. Çalışan işçi zorla durdurulmaz.

  Doğrulanmış bir sürüm değişikliğinde eski onayın kalıcı olarak kullanımdan kalkması, bu işlemin kayda yazıldığı anda başlar. Doğrulama ile kayıt arasında kesinti olur ve eski içerik yeniden denemeden önce geri gelirse aynı onaylı içerik yeni kişi kararı olmadan kullanılabilir. Kalıcı onay doğrulama, geri alma ve kayıt geçmişi gerektirir. Yanlışlıkla onaylanan ve sistemde kayıtlı olmayan bir gizli bilgiyi işçi daha sonraki yetkili Run'larda da okuyabilir. Özelliği desteklemeyen beta.2'ye dönmeden önce yetkili kişi onayı geri almalı ve ilgili ayar kaydı temizlenmelidir. Paket kullanan deneme beta.2'de sürdürülemez. Geçici bir deneme ortamında elde edilen kanıtın işlem sırası kapsamı, kurulumun yönettiği gizli bilgi deposu ile yönetilen politika yazıcısıyla sınırlıydı. Kurulu işçi yolculuğu ve ürün kabulünün yanı sıra yedekten tam kurulum dönüşü, anahtar değişimi, bir Run içinde birden fazla profil, uzun kayıt geçmişi, büyük depoda bekleme, kota ve kilit çekişmesi ile uzaktaki CI doğrulaması için de kanıt açık kaldı.

  Deneme ortamındaki parçalardan hangilerinin ürüne alınacağı belirlenmedi. Her Run için ayrı paket kartı ve kesintiden etkilenmeyen onay sonlandırma seçilmedi. Bir hedefte birden fazla etkin sürüm, kuruluşun daha kısa onay süresi belirlemesi ve iş sırasında kişi yokken gösterilen kartlar karara bağlanmadı.

- **npm kurulumlu sağlayıcıda otomatik seçimin güven kuralı (178, 2026-11-22)**

  npm ile kurulmuş bir sağlayıcı komut satırı aracının dosya ağacı grup tarafından yazılabiliyorsa otomatik seçim mevcut güven kuralını korur. Ret, kontrolü durduran ilk dosya ya da dizini, nedenini ve güvenli ilerleme yolunu gösterir. Kişi kurulumu güvenilir kaynaktan onarabilir veya doğruladığı program dosyasını komut satırında açıkça seçebilir. Bu izinler sürdükçe program yolu vermeden bağlantı kurulamaz. Denenen menüde yol alanı yoktu ve gösterilen yolu doğrulamadan seçme riski sürer. Karar, dosya izinlerinin değiştirildiği kontrollü bir karşılaştırmaya ve kurulu ürün üzerinde yapılan bağlantı denemelerine dayanır. Bu izin düzeninin ne kadar yaygın olduğu ölçülmedi. Yerel kayıtların grubu dosya sahibine ait göstermesini otomatik seçim için yeterli saymak veya terminalde bir onay kartıyla geçmek seçilmedi. Menüye yol alanı eklemek ve bağlı sağlayıcının menüde nasıl gösterileceği açık kaldı.

## Owner kararları — 2026-11-23…2026-11-25: beta.2.1 durmaları, sıralama, işçi tanıları ve test yükü

- **Bağımsız sohbette yazılamayan ret kaydı (179, 2026-11-23)**

  beta.2.1'de ret denetim kaydı yazılamazsa yalnız o turun yetkili çağıranı mevcut sonuç notundan geçici bildirim alır. Ret, cevap, önceki etki ve çağrı sayısı korunur. Protokol ve defter biçimi değişmez. Not boşsa, cümle sığmazsa, yanıt ulaşmazsa veya satır kipinde cevap metni varsa uyarı görünmez. Kayıp kalıcı olarak yazılmaz ve tekrar okumada görünmez. beta.2.1'de Doctor, monitör ve sonradan denetleyen kişi bu sohbet kaybını göremez. Bu, 85'teki görünürlük kararını bağımsız sohbet için daraltır. İşçide benzer bir kaybı yalnız denemeyi okumaya yetkili kişi, gözlem dosyası erişilebilirken görebilir. Denetleyene ulaşan bir tanı yolu seçilmedi. Karşı tarafın isteğine bağlı ret için olumlu kanıt açık kaldı. Bildirim kurulu üründe doğrulanamazsa sohbet işi durur ve görünürlük yeniden karara gelir.

- **Paket onayı mantığının yeri ve satır bütçesi (180, 2026-11-23)**

  Paket onayının karar mantığı birleştirme katmanından motor katmanına, ana makineye bağlı işlemler bağdaştırıcılara taşınır. Onay birimindeki bir dosya ayrı birime alınır ve birleştirme katmanının satır tavanı 15.000'den 15.750'ye yükselir. Birim tavanı 2.200 satırdır. Ölçülen adayda paket onayı eklendiğinde iki tavana da takılınıyordu. Taşıma kilit sırası, gizli bilginin korunması, kayıtlı değerin yeniden denetlenmesi ve kişinin doğrulanmış onayı açısından yeniden incelenir. Sözleşme testleri taşınan davranışı kullanan girişlere bağlanır ve paket onayı bu kontrollerden sonra adaya girer. Sohbet biriminin ayrıca bölünmesi gerekebilir. Kalan sohbet işleri bu tavana sığmazsa sınır yeniden karara gelir. Yalnız tavanları artırmak veya taşıyıp iki tavanı da korumak seçilmedi. Artışın ne zaman ve hangi ölçümle geri alınacağı açık kaldı.

- **Tam erişimli kabuğun başlatıcı sınırı (181a, 2026-11-23)**

  Tam erişimli kabuk, gerekli argüman sayısı başlatıcının sınırını aşarsa nedenini, sayıları ve sonraki adımı göstererek durur. Dosyaları otomatik gizlemek veya kişinin onaylayacağı bir gizleme listesi sunmak seçilmedi. Ölçülen örnekte ev dizininin içeriği, argüman sayısını kullanılan başlatıcı sürümünün 9.000 sınırının üzerine çıkardı. Bu örnekte kabuğu açmak için ev dizinindeki içeriği azaltmak gerekiyordu. Bu kullanım açığının beta.2.1'de kalması 27 Ekim'deki aynı paket kuralına istisna olarak kabul edildi.

- **Test tanımı tavanı (182, 2026-11-23)**

  Ölçülen bir kısmi birleştirmede sınır aşıldığı için test tanımı tavanı 9.450'den 9.600'e yükseltildi. Onay yalnız bu artış içindi. Artış, test düzeninde henüz onaylanmamış bir yönde 150 ek tanıma izin verdi. Kalan iş için büyük olasılıkla bir tavan artışı daha gerekeceği değerlendirildi. Çalışma süresine, belleğe ve bakıma etkisi ölçülmedi. Sohbetten paket onayının satır ve risk metni işi açık kalır. Birleştirme ve canlı kullanım ayrı onay gerektirir. Tavanı 9.900'e çekmek veya mevcut tavanı koruyup test tanımlarını birleştirmek seçilmedi. Test düzeninin gözden geçirileceği tarih ve tavanın ne zaman geri indirileceği açık kaldı.

- **Etkin model kaydını yeni katalog sürümüne taşıma (183, 2026-11-24)**

  Etkin modelin tanımı aynı kalıp katalog sürümü değiştiğinde kaydı, çağırma ve etkinleştirme izinlerinin ikisine de sahip bir kişi otomasyon işareti olmayan doğrulanmış terminalde kendi model çağrısıyla taşıyabilir ve aynı çağrı devam eder. Kişi `deckent models activate` komutunu da kullanabilir. Kaynak incelemesine dayanan bu karar, 153'te düzenlenen ilk etkinleştirmeden ayrı bir durumu kapsar. Yapay zekâ ve MCP çağrıları iki izne de sahip olsa bile bu adımda durur. Doğrulanamayan veya otomasyon işaretli terminaldeki kişi çağrısı da durur. Çağrı durduysa kişi kaydı güncelledikten sonra yeni istek gerekir. Yazılıma bu taşıma iznini vermek, taşımayı yalnız açık komuta bırakmak veya `deckent models catalog activate` komutuna toplu taşıma eklemek seçilmedi. 153'ün diğer girişleri ile bellek değerlendirme ve kurtarma servislerinin eski kayıttaki durumu bu kararla ele alınmadı.

- **İşçinin kullanım gözleminin korunması (184, 2026-11-24)**

  beta.2.1, ilk geçerli gözlemden sonra yerel işçinin ilk ücretli kullanım bilgisini ve eklenti sayısını deneme günlüğünde korur. Olağan bitiş, hata, zaman aşımı ve iptal kapsamdadır. Kayıt doğrulanamazsa günlük hatası bildirilir. Kayıt için iş yeniden başlatılmaz. Çağrı sırasında makinenin çökmesi 101'deki istisna kapsamında kalır. Monitör ve döküm, bu gözlemleri hiç üretmeyenler dahil her uzak işçi için iki bilginin eksiksiz olup olmadığının bilinmediğini bildirir. Bu nedenle 87'nin işçi kapsamı bu sürümde yerel yolla sınırlıdır. Kaynak incelemesi, test düzenekleri ve yalıtılmış bir prototip yerel yolu destekledi. İncelenen kaynakta uzak yolda bu bilgileri üreten işçi bulunmadı. Uzak yolda gözlemin hiç üretilmediği durum ile üretilip ulaşmadığı durum ayırt edilemiyor. Sınırı yalnız belgede göstermek, eksiksiz kayıt isteyen uzak işi durdurmak, güvenilir bitiş bildirimi tasarlamak veya iki yolu da ertelemek seçilmedi. Bu bilgileri üreten uzak işçi eklenirse güvence yeniden karara gelir. Ücretli devam bildirimi, gösterimi ve sohbet ile planlama kayıtları ayrı kaldı.

- **Kişisel abonelik deposu için ileti, kurtarma ve geri dönüş (185, 187 ve 190, 2026-11-24)**

  190, 185'in 105'e istisna olarak kurtarmayı beta.2.1'e alma kararını ve 187'nin bu sürümde devam etme kararını değiştirdi. beta.2.1, aygıt numarası değiştiğinde bağlantının neden durduğunu ve kurulum yöneticisinin neyi kontrol edebileceğini söyler. Kurtarma komutu gösterilmez ve etkilenen bağlantı sonraki bir sürüme kadar kullanılamaz. Sorun, gerçek terminalle ve temsili aygıt değişikliğiyle bir test düzeneğinde görüldü. Gerçek yeniden başlatmalarda ne sıklıkta yaşandığı ölçülmedi.

  Gelecekteki kurtarma sıfırdan başlar. Yeni depo, anahtar ve kayıt oluşturulur, eski kayıtlar yerinde kalır ve bağlantı geçmişi taşınmaz. 187'de kabul edilen ayrı, özel depo seçim kaydı nedeniyle beta.2'ye dönülürse kurtarılan bağlantı o sürümde okunamaz. Otomatik devam için mevcut kanıtla eşleşen güvenilir bir başlangıç kaydı gerekir. Eşleşme yoksa işlem durur. Eski kaydın kurtarılmasını ancak işlemi doğrulanan bir kişi başlatabilir. Tasarlanan kurtarma tek başına bu güven kaydını üretmez. Dosya sistemi kimliği için mevcut dayanak Linux ext4 ile sınırlıdır. Geçmişi taşımak, kurtarma yolu sunmadan kanıtla devam etmek, her değişiklikte kişinin yeniden bağlanmasını istemek, korumaları bu sürümde teslim etmek veya önce işin boyutunu belirlemek seçilmedi. Kurtarmanın sürümü ve tarihi ile güven kaynağının tasarımı açık kaldı. 105'teki diğer iki okuyucu bu kararın dışında kaldı.

- **Paket incelemesi onaya sığmadığında izlenecek yol (186, 2026-11-24)**

  Run başına saklanan paket incelemesinin 16.384 UTF-16 birimlik sınırı korunur. Liste sığmadığında Run başına onay oluşturulmaz. Bu durumda tüm girişler, Türkçe ve İngilizce olarak, Run'ın neden başlayamadığını ve yetkili kişinin 177'deki yeniden kullanılabilen onayı verebileceğini söyler. Bu daha geniş onay sonraki Run'ları da kapsar. Hatalı onay, sistemde kayıtlı olmayan gizli bilgiyi sonraki Run'larda tekrar açabilir. Önceki sürüme dönmeden önce bu izin geri alınır. Saklama sınırını artırmak ve 172b-2 ile 174'teki tam listenin bir kısmını onaya sunmak seçilmedi.

  Plan ve inceleme sohbet kartına sığmazsa iki sohbet yolunda da onay kaydı yazılmadan gerekçe gösterilir. Her iki ileti de kişiyi kendi yetkisiyle komuttan yeni istek açmaya yönlendirir. Çok büyük planlar sohbetten onaylanamaz. Kaydı bırakıp kimliğini göstermek, planı ayrı görünümde açmak, sayfalı inceleme veya kart sınırını artırmak seçilmedi. Sorun kaynak incelemesi ve yerel kontrollerle değerlendirildi. Gerçek plan uzunlukları ve satır sayıları ölçülmedi.

- **Dalları gönderme ve PR açma izni (2026-11-24)**

  Dal gönderme ve pull request (PR) açma yasağı, kod ve dosyaların yalnız yerel kopyada kalmaması için kaldırıldı. Açık sorular için önce görüş alınır, ardından seçenekler sunulur.

- **Karar bekleyen değişiklikleri ayrı dalda yedekleme (2026-11-24)**

  Commit edilmemiş ve karar bekleyen her değişiklik grubu, kendi çalışma kopyasına dokunulmadan ayrı bir yedek dalında commit edilip gönderilir. Bu dallar için PR açılmaz ve dallar sürüm hattına girmez. Yeni retler, haklarında karar verilmeden önce herkese açık yedek dalında yer alabilir. Yeni duruşlar ayrı ayrı karara gelir. Çalışmayı yalnız yerelde tutmak veya olağan commit sınırını kaldırmak seçilmedi.

- **Kişisel abonelik deposunda güven kaydının sürüm sırası (188, 2026-11-24)**

  188, yalnız bu güven kaydı için 105'teki önce okuyucu, sonra yazıcı sırasını değiştirir. beta.2.2 kaydı ilk okuyan ve ilk yazan sürümdür. beta.2.1'de gündelik işlemlere yeni bir okuyucu kontrolü ya da ret eklenmez. Aygıt numarası değiştiğinde bağlantı durur ve 190'daki ileti görünür. beta.2.2'den beta.2.1'e dönülürse güven kaydı okunamaz ve bu koruma çalışmaz. 185'teki eşleşme ve sıfırdan kurtarma ilkeleri ile 187 ve 190'daki sınırlar geçerlidir. beta.2.1'de ayrı abonelik deposunu veya ortak dosyanın tamamını korumak seçilmedi. Kaydın yeri ve biçimi beta.2.2'de yazıcısıyla birlikte ele alınır. Kurtarmanın hedef sürümü açık kaldı.

- **Profil, Run denetimi, işçi sorusu ve tanı sonuçları (191, 2026-11-24)**

  Kapsamı genişleten profil kurulumu, Run bekletme ve sürdürme, görev ya da kota sorusunu yanıtlama işlemlerinde sunulan duruşlar kabul edildi ve bu üç değişiklik grubunun commit edilmesine izin verildi. Profil duruşlarından biri 155'in yanında çıkış kodu 78 ile kaydedilir. Run kararı iki kilit duruşunu ve yerelde bağ değişikliği duruşunu kapsıyordu. Doğrudan kilit hatası için çıkış kodu 78'dir. Yeni sıralamanın sürüm kapsamı sonraki 196-T kararıyla değişti. Görevin sorusu veya onu üreten deneme değiştiyse cevap gönderilmez. Nadir eşzamanlılıklarda işlemi tekrarlamak gerekebilir. Kilit dosyası çökmeden sonra kalabilir. MCP politika kilidini tutarken politika yazısı reddedilebilir. Kilidin ne kadar süre tutulabileceği kanıtlanmadı.

  Tanılarda kabul üç durumla sınırlıydı. Bunlar başarılı listeleme sonrası yapılandırma dizininin kapanış hatası, ağ geçidi kapanış hatası ve araç köprüsünün önceki kapanış reddidir. İşçi yolu çıktıyı vermeden sonucu çözümlenmemiş bırakır ve sohbet yolu turu hatayla bitirir. Tamamlanmış işin sonucu belirsiz kalabilir, yeniden başlatma dış etkiyi tekrarlayabilir ve kapanış hatası ilk reddi örtebilir. Bağ ve soru değişikliği duruşlarını kaldırmak, üç sonucu geri almak veya kararı ek incelemeye bırakmak seçilmedi. Reddedilen ek, döküm numarası, bağlı proje onarımı, model etkinleştirme, iki ek onay düzeltmesi, 157'nin ikinci kısmı ve tanılardaki on dört açık satır ayrı kaldı.

- **İşçi eylemleri ve profil ayarı okuma duruşları (192, 2026-11-24)**

  `/tasks` ekranında başka projeye ait, deneme kimliği (Attempt ID) taşıyan işçi satırı, etkin projenin iptal onayını veya dökümünü açmaz ve gerekçeyi gösterir. Kişi bu ekrandan diğer projenin işini iptal edemez veya dökümünü okuyamaz. Aynı proje iki kaynak adıyla listeleniyorsa ikinci satır bu iki eylemi kaybeder ve kişi işçinin güncel satırını kullanır. Yerel işçisi olmayan Run satırındaki yanıltıcı ileti de aynı değişiklikte commit öncesi düzeltilir.

  Yetki kontrolü için gereken genel `config.json` bozuk, boş veya nesne biçiminde değilse kapsamı genişleten ya da genişletmediği doğrulanamayan profilin uygulama, sürdürme ve yeniden uygulama adımları durur. Komut satırı çıkış kodu 78'dir. Yetkili kişi bile dosyayı onarmadan ilerleyemez. İleti, dosyayı ve kuruluşun otomasyon işaretlerini koruyan onarımı gösterecek biçimde aynı değişiklikte commit öncesi düzeltilir.

- **Paket incelemesi tam gösterilemediğinde onay (193, 2026-11-24)**

  Mühürlü inceleme tam olduğu halde maskeleme veya kontrol dizilerinin çıkarılması nedeniyle bir kısmı `/do` kartında gizleniyorsa bu kart olumlu cevap sunmaz. `/approvals` ve komut satırı onay kartı olumlu cevap sunmaya devam eder. Commit öncesi tamamlanacak `/do` iletisi, kayıt beklerken başka terminalde `/approvals` veya `deckent approval decide` ile karar verilebileceğini ve ilk `/do` karar kartından Esc ile çıkmanın ret göndereceğini açıklar. İnceleme eksik, boş veya üretici tarafından kesilmişse üç yüzey de olumlu cevabı kapatır. Kural, kayıtlı v3 önizlemesi veya okuma ya da yetki riski işareti taşıyan Run oluşturma onaylarını kapsar. Bu sürümde kayda ayrı bir paket incelemesi alanı eklenmez. Bu alanın tasarımı ve Terminal onay kartlarında Esc'nin davranışı açık kaldı.

- **Run bekletme ve sürdürme sıralaması (195, 2026-11-24 ve 196 ile 196-T, 2026-11-25)**

  195, beta.2.1'de sıralama korumasını hedef projenin kendi ayar yayınlarıyla sınırladı. Genel ayarlar, bağlı hedefin kaynak projesindeki ayar, günlük ve yetki değişiklikleri, proje bağlama, bağı kaldırma ve taşıma, kimlik ve politika yayını, ilk kapsam sabitleme, geri yükleme ve kurulum kaldırma yolları 27 Ekim'deki aynı paket kuralına istisna olarak beta.2.2'ye bırakıldı. 195'te ilgisiz ayar yazılarına ve aynı projedeki başka bir Run bekletme veya sürdürme işlemine bu noktada ek bekleme getirilmemesi öngörülmüştü. Aynı kaynaklara yazan eski sürümler bu sıralamaya tabi değildi. 196 bunun yerine proje ayar dosyasının tamamını kilitlemeyi seçti. Bu seçim ayar dosyasının bulunduğu yerde yazma yetkisi gerektiriyordu. Aynı kilidi alan işlerde bekleme ve ret yaşanabilir, geride kilit kalabilirdi. Kilit oluşturulamazsa işlem reddedilebilirdi. Kilidin tutulma süresi için kesin bir üst sınır yoktu. Ayar ve MCP politika kilitlerinin edinme sırası açık kaldı. Kalıcı yazımdan sonraki kilit kaldırma hatası, işlemin tekrarlanıp tekrarlanmayacağını belirsiz bırakabilirdi. Her yeni bekleme ve ret için commit öncesinde owner kararı gerekiyordu. Birleştirme katmanının satır bütçesi ayrı bir karar olarak kaldı. 196-T, bu iki sürüm kararının yerine geçti. Yeni sıralama koruması ve getireceği bekleme ile retler, hedef projenin kendi ayarları dahil, beta.2.2'ye bırakıldı. MCP'de doğrulanmış bağ uyuşmazlığında tek bir ret ve düzeltilmiş ret iletileri kapsamda kalır. İptal niyetleri bu sıralama kararının dışındadır.

  beta.2.1 için kabul edilen sınır, son bağ okuması ile kalıcı yazma arasında bağın değişebilmesidir. Yerel SDK, komut satırı, Terminal ve MCP girişlerinde hedef kurulum değişirse bekletme veya sürdürme eski kurulumun defterine yazılabilir. Yalnız yetki değişirse hedef aynı kalabilir ve işlem önceki yetki bilgisine dayanabilir. MCP'de bekletme ve sürdürme, aynı hedefin yönetilen politika ve rol bağı yayınlarıyla aynı politika kilidini kullanır. Açık kalan sıralama güvencesi, bekletme ve sürdürme ile bu kilitçe sıralanmayan bağ değişiklikleri arasındadır. Bu sınır kaynak incelemesinde görüldü. İşlem sürerken hedefi değiştirmekten kaçınmak kullanıcıya tavsiyedir ve ürün bunu zorunlu kılmaz. Bu koşulla yayımlama, kilit edinme süresinin iki saniye olup olmayacağı ve beta.2.2 tasarımı açık kaldı.

- **Kurulum önerisinin uygulanması ve MCP kaydının geri alınması (197, 2026-11-25)**

  Rehberli kodlama şablonunda yazılacak profil veya kayıt defteri, kart için hesaplanandan farklıysa uygulama durur ve kişi rehberi yeniden açıp onaylar. Yalnız boşluk değişikliği veya ilgisiz genel ayar bu duruşa yol açmaz. Yazıcının sonradan bulduğu çakışma kendi hatasını verir. Öneri zaten uygulanmışsa ne olacağı açık kaldı.

  MCP güveni geri alınırken etkin hedef değişmişse ya da saklanan güven başka tanıma aitse işlem durur. Kaldırma, seçilen yazılabilir kaydı kilit altında denetler. Kayıt eksik, geçersiz veya gizli alanları dahil değişmişse kaldırma yapılmaz. Okuma hatası kaydı doğrulamayı engellerse kaldırma durur, istenen geri alma gerçekleşmez ve ileti doğrulamanın yapılamadığını söyler. Bu hatanın tam iletisi, eşlemesi ve çıkış kodu açık kaldı. `/mcp` aynı ad iki yazılabilir kapsamda geçiyorsa seçilen satırı kaldırır. Core dışı bir ana makinede yönetilen satır korunur ve kayıt bulunamadığı bildirilir. Yazar iki grubu da yeniden ele alır. Bağımsız okuma ve yeniden doğrulamadan sonra iki grup commit öncesinde duruş tablosuyla owner'a döner.

- **İşçi kota düzeltmesinin gözlemi ve incelemeye alınması (198-C, 2026-11-25)**

  Önce commit bekletildi ve gerçek bir sağlayıcı programıyla sınırlı bir gözleme bir defaya mahsus izin verildi. Bu tür bir gözlemin tekrarı için yeni karar gerekir.

  Son karar, düzeltmenin ayrı commit olarak kaydedilmesine, doğrulanmasına ve incelemeye alınmasına izin verdi. Kota satırı devam etmeye izin verdiğinde, kayıtlı kredi hatası ve bildirilen etkin ek kullanım yoksa gözlemdeki sağlayıcı için yapılandırılmış işçi devam edebilir ve daha fazla kota tüketebilir. Ret, kredi hatası, tanınmayan durum ve ek kullanım duruşlarına ilişkin kanıt test ve kaynak incelemesiyle sınırlıdır. Birleştirme öncesinde kurulu ürün denemesi planlandı. Birleştirme ve yayım ayrı izin gerektirir. Bozuk başlatma verisinin ele alınışı açık kaldı ve tanı işinin nerede duracağı daha sonra 198-G'de ele alındı.

- **Son işçi tanısı paketi ve beta.2.1'in açıklanan sınırı (198-G, 2026-11-25)**

  Yönetilen sohbetteki iki satır, Doctor satırı ve üç ek tanı sorunu için son bir düzeltme paketine izin verildi. Ek sorunlar, kayıtlı notun yerine başka cümle gösterildiğinin belirtilmemesi, sınıflandırılmış kota veya kredi nedeninin ya da tanınmayan durumun olağan çıkış kaydına taşınmaması ve görev tekrarında mevcut çıkış kaydının yokmuş gibi bildirilmesidir. Yeni ret, yeni saklanan alan veya değer eklenemez ve işe kabul ile çıkış sonucu korunur. Bu koşulla düzeltilemeyen durum durur ve owner'a döner.

  Sekiz işçi satırı beta.2.1'in açıklanmış sınırıdır. İleti gerçek durumu söyler, saklanan neden kodu genel kalır ve ilk kullanım reddi korunur. Satırların tamamı yeniden değerlendirilmeden kısa bir bağımsız okuma yapılır. Ardından paket, mevcut değerlendirme ve açıklanan sınırlar eklenerek incelemeye gönderilir. Yanlış eyleme yol açabilecek yeni satır owner'a döner. Kendiliğinden yeni paket başlamaz. Yayım, Doctor'da olumlu JSON ile sıfır dışı çıkışın birlikte geldiği durumda işe kabul ve olumsuz ilk kullanım sonucunun kaldırılması açık kaldı.

## Owner kararları — 2026-11-26: son tanı düzeltmeleri, model açma durmaları ve satır bütçesi

- **Son tanı paketinin iki yeni riski ve temiz kapanış nedeni (198-H ve iki eki, 2026-11-26)**

  198-G'deki son paket commit edildi. Kısa bağımsız okuma beş hedefi kapalı buldu, ama paketin kendisinin getirdiği iki yeni risk saptadı. 198-G'deki koşulla tek bir küçük düzeltme denemesine izin verildi: yeni ret, yeni saklanan alan ya da değer yok, işe kabul ve çıkış sonucu aynı. Araç çağrısından sonra kullanım sınırı notu o duruma ait mevcut kota cümlesini ve seçeneklerini korur. Genel durumda genel cümle, pencere bilgisi saklandıysa pencereli cümle kalır ve yeni bir güvence eklenmez. Nota, işi yinelemeden önce önceki araç etkilerinin denetlenmesini söyleyen cümle eklenir. Kaydedilmiş bir notun yeniden gösteriminde etiketler korunarak daha önce görünen bir uyarının görünür kalması için tek bir sınırlı deneme yapılır. Bu bir güvence değildir; taşıma sınırında notun tamamı yine düşebilir. Koşulla giderilemeyen durum incelemeden önce owner'a döner; ortaya çıkan komşu bir kusur da owner'a döner. Ardından makinede doğrulama, kısa bir okuma ve inceleme gelir. İki riski sınır olarak açıklamak seçilmedi.

  İlk kullanım doğrulaması sürerken işçi temiz kapanırsa sınıflandırılmış kota, kredi ya da tanınmayan durum nedeni çıkış kaydına geçmez. Görevi okuyan kişi yalnız başarısız çıkışı görür ve beklemek, hesabı ya da krediyi kontrol etmek ve durumu araştırmak arasında yanlış seçim yapabilir. Bu duruma dokunulmaz ve beta.2.1'in açıklanmış sınırıdır; 106 korunur. Mevcut neden kodunu o yolun bugün boş kalan saklanan hata çıktısına yazmak seçilmedi. Nedenin sonraki sürümde okuyucusu önce gelecek biçimde taşınması plana öneri olarak yazılır; bu kararla yetkilendirilmedi. Sekiz işçi satırı 198-G'deki sınır olarak kalır.

  İlk ekte kısa okuma kota notu düzeltmesini kapalı, yeniden gösterim düzeltmesini ise kısmen tamamlanmış buldu. Kalan sınır, sekiz işçi satırı ve temiz kapanış nedeniyle birlikte tanı paketinin beta.2.1'deki açıklanmış sınırlarına eklendi. Çok dar bir teslimde eski notun yeniden deneme cümlesi düzeltmesi kesilmiş olarak görünebilir. Yeni bir not ise kota nedeni kesilmiş olarak, yalnız önceki araç etkilerini denetleme talimatıyla görünebilir. Kota notu düzeltmesi saklanan kullanıcı notunun yalnız metnini değiştirir, bir makine değerini değiştirmez. İkinci ekte aynı sınırın üçüncü durumu da kabul edildi. Araç çağrısından sonra kota notu uzadığı için, önceden notun sonuna sığan bir araç uyarısı boyut sınırının dışına itilebilir. Bu durum boyuta bağlıdır, kaynak okumasıyla bulundu, sıklığı ölçülmedi ve koşulla onarılamaz. Üç durum birlikte beta.2.1'in yeniden gösterim ve boyut sınırıdır. Yeni bir tanı turu açılmaz ve paket bu sınırla incelemeye gider. Yayım ve temiz kapanış nedeninin sonraki sürümdeki taşıyıcısı açık kaldı.

- **Model açma setinin durmaları, bekletilen iki satır ve satır bütçesi (199, 2026-11-26)**

  153'teki model açma kişi tanığı için ortak denetim dört çağıran türünde de kalır: otomasyon işaretli ya da boru hattına bağlı komut satırı, MCP, gözetimsiz SDK betiği ve arka plan servisi. Yazarın seçtiği dört durma da kalır. Otomasyon işaretli bir süreç başka bir ortam vererek tanığı geçemez; bu kural model açmanın yanında abonelik girişini, giriş klasörü hazırlığını ve politika şablonu yükseltmesini de kapsar. Komut sırasında işaret belirirse açma durur. Bir alt model yazılacaksa ya da kanal açılınca etkin bir işçi yeniden kullanılabilecekse açma izni gerekir. Bitmiş bir komutun kaydını görmek için güncel inceleme izni gerekir ve bozuk ya da okunamayan kanıt hata verir. Bu setin bağlantı tarafına eklediği denetimler, sonucu ya da yetkiyi belirleyen farka daraltılır; mevcut yazım çakışması koruması kalır. Kabul edilen bedel: gözetimsiz betikler, servisler, MCP ve yapay zekâ araçları model açarken reddedilir ve genel ileti nedeni adlandırmaz; açmayı kişi gerçek terminalde yapar. Daraltma bir yazar turu, bağımsız okuma, yeniden doğrulama ve inceleme gerektirir. Sonucu durma tablosuyla commit öncesinde owner'a döner. Hepsini olduğu gibi bırakmak ve SDK ile servis için ayrı bir kural tasarımı hazırlamak seçilmedi.

  Zaten açık ve güncel bir modeli bir betiğin ya da MCP'nin yeni bir komutla yeniden açması reddedilmeye devam eder. Katalogdan yeni açmada ayrı denetim mührü yazılamaz ya da doğrulanamazsa açma durur; kapatma yapılabilir. Yeniden açmayı gözetimsiz yazılıma açmak ve yazılamayan yeni mühür için istisna seçilmedi. Bekletilen iki satır bu sürümün açıklanmış sınırıdır. Eski sürümden kalan, mühürsüz ve bazı alt kayıtları görünür biçimde eksik bir katalog komutunun tekrarı reddedilir ve kişi yeni bir komut verir. Sohbet modeli zaten açıkken olağan bir yeniden bağlanma, önceki kalıcı yazımlardan sonra işçi tarafında durabilir. Eski kaydı tamamlandığı doğrulanmadı uyarısıyla döndürmek ve iki yeniden bağlanma durumunu ayırmak seçilmedi. Bu iki soru için ek iş yapılmaz.

  Ölçülen birleşimde iki satır sınırı aşılmıştı: birleştirme katmanı 15.803 satırla 15.750'nin, bir bağdaştırıcı birimi 2.217 satırla 2.200'ün üzerindeydi. Ayrıntılı bir incelemeden sonra doğru yaklaşımın seçimi ve uygulanması işi yürütene bırakıldı. Bu kararla bir tavan sayısı onaylanmadı; yeni bir tavan sayısı son ölçümle owner'a gelir. Birleştirme katmanının tavanı aynı gün 201'de karara bağlandı. SDK ve servis için istisna, mührün saklanan anlamı ve yayım açık kaldı. Mührün saklanan anlamı incelemeye işaretlendi.

- **Tanı paketinin kapanışı: davranış farkları ve kaybolan nedenler (200, 2026-11-26)**

  Beş hata türünden sonra olumsuz ilk kullanım kaydı yazılmaz ve aynı hedefte sonraki bir deneme başlayabilir. Bunlar çıktı boyut sınırı; içerik, bağlama, kullanım ya da model denetimi; sağlayıcı reddi ya da protokol dışı bir koruma; bekleyen öneride iç iptal ve durum metni olmayan kullanım sınırı satırıdır. Kabul edilen bedel: kurulum hâlâ bozuksa kontrolleri geçen her yeni iş yeniden abonelik kotası harcayabilir. Bu kayıt ayrı işler arasında bir sınır koymaz. Ek iş yapılmaz. Önceki davranışa dönmeyi denemek seçilmedi.

  Daha sıkı davranışlar kalır. Bunlar ikinci oturum açma bekleyeni, başarılı turdan sonraki temizlik hatası, okunamayan hazırlık kaydı, iptalle çakışan gerçek ön kontrol hatası ve önceki sürümün hata olarak fırlattığı bir temizlik hatasıyla dönen giriş paneli sonucudur. Doğrulama hakkı olmadan kota nedeniyle duran işçi yolu ayrı bir nokta olarak olduğu gibi kalır. Bu iletilere eksik nedeni ve sonraki adımı eklemek için tek bir deneme yapılır. Koşul: işe kabul, durma ve çıkış sonucu değişmez; yeni ret, saklanan alan ya da değer eklenmez. Bu koşulla açıklanamayan durum incelemeden önce owner'a döner. Önceden denetlenmeyenler: okunamayan kayıtta dosya hatası bugün kaydedilmiyor; giriş panelinin temizlik hatasını gösterip yeniden denemeyi koruyup koruyamayacağı bilinmiyor; iptalle çakışan durumda yalnız kod kalabilir. İleti düzelse de sonuçlar kalır. Korumalı yerel yoldan önce ikinci hazırlık okumasını geri getirmek için de tek bir deneme yapılır; yeni bir engel görünürse tur araçsız sürer. Gözlem sıralaması ve 198-C'deki sağlayıcının uyarılı izinli kota durumunda devam kalır. Kabul edilen bedel: bu durumda ayrı bir terminal uyarısı olmadan kota harcanabilir; durum gerçek bir programla hiç gözlenmedi. 200/2'de iletileri olduğu gibi bırakmak ve önceki davranışa dönmeyi denemek, 200/3'te üç farkı da korumak ve uyarılı durum için yeni bir duruş dahil üçünü de geri almak seçilmedi.

  Reddedilen istek listesinde, okuma izniyle tam eşleşen saklı bir yanıtın ya da ret makbuzunun kanıtladığı ayrıntıyı göstermek için aynı koşulla tek bir deneme yapılır. Tam eşleşen yanıt ya da makbuzdan okuma izniyle doğrulanamayan her ayrıntı ve açık kalan işçi kayıpları bu sürümün sınırı olarak kabul edildi. İşçi kaydında yalnız genel bir neden ya da çıkış 1 kalabilir ve kişi beklemek, hesabı ya da krediyi kontrol etmek ve hatayı araştırmak arasında yanlış seçim yapabilir. Doğru çağrının yeni saklanan veri olmadan bulunup bulunamayacağı ve listeyi kimin hangi izinle göreceği önceden denetlenmedi. Açık kalan her şeyi sınır saymak ve işçi nedenlerini mevcut alana yeni değerle taşımak seçilmedi. Bugün gösterilebilecek kısa kredi cümlesi ve sonraki sürümün taşıyıcısı bu kararın dışında kaldı. Her deneme makinede doğrulama, bağımsız okuma ve bir inceleme turu gerektirir ve kapanış bunları bekler. 191'deki üç tanı sonucu, 198-C, 198-G'deki sekiz işçi satırı ile 198-H ve eklerindeki sınırlar yeniden açılmadı. Yayım ve incelemenin birleşik sürümdeki gösterime ilişkin üçüncü koşulu açık kaldı.

- **Birleştirme katmanı tavanı, kullanım kaydı ve tanı paketinin son sınırları, Run denetimi setinin yayımı (201, 2026-11-26)**

  Birleştirme katmanının satır tavanı 15.750'den 16.500'e yükseldi. Kalan setlerin sayım amaçlı birleşiminde katman 16.340 satır ölçüldü ve 160 satır pay kaldı. Test tanımı tavanı 9.600'de kaldı; aynı sayımda 9.592 test tanımı vardı. Kabul edilen bedel: katman 11 Kasım'daki 15.000 satırın %10 üzerine çıkar. Küçültme bu sürümden sonraya kalır ve bu karar küçültme için bir söz içermez. Pay da dolarsa konu owner'a döner. 16.200'lük tavan ve kalan dosya taşımaları ile 15.750'yi koruyup akışları yeniden düzenlemek seçilmedi. Run bekletme ve sürdürme seti beta.2.1'de yayımlanır; 196-T'deki risk, beta.2.2'nin sıralama koruması gelene kadar açıklanmış sınırdır. Son kontrol ile yazma arasında hedef değişirse bir komut eski kurulumdaki Run'ı bekletebilir ya da sürdürebilir. Yalnız yetki değişirse işlem eski yetki bilgisiyle yapılabilir. Set birleştirme katmanına 17 satır ekler. Seti bu riskle yayımlamamak seçilmedi.

  184'te kullanım kaydı kapanışta doğrulanamazsa iki sonuç beta.2.1'in açıklanmış sınırıdır. O denemenin mühürlü olağan dökümü olmaz. Durdurulmuş kabı ve çalışma kopyası mühürsüz günlük gerekçesiyle diskte kalır; bu sürümde sonradan mühürleyen bir yol ve temizleme komutu yoktur. Kayıtlı işçi çıkışı, doğrulanmış yama, oturum açma kapasitesi ve doğrulama hakkı etkilenmez. Sonradan mühürleme ve serbest bırakma yolu ile olağan günlüğü mühürleyip gözlem hatasını ayrı bildirmek seçilmedi. 184 gereği yetkili kişi olağan Run görünümünde bu denemenin günlüğünün doğrulanamadığını görebilmelidir; bu gösterim henüz sağlanmadı. Mevcut kayıtla gösterilemezse hatayı kimin göremeyeceği belirtilerek commit öncesinde owner'a dönülür.

  Tanı paketinde iki satır açıklanmış sınırdır. Hazırlık kaydı okunamadığında dosya hatasının türü kaybolur. Yalnız kod kaldığında kesin neden ve iptalle çakışma doğrulanamaz. İncelemenin üçüncü koşulu için tek bir okuyucu turu daha yapılır. Birleşik sürümde kayıt yeniden okunduğunda ev dizini çok dolu reddi adı, güvenli sayıları ve uygulanabilir önerisiyle Doctor'ın JSON ve terminal çıktısında ve ilgili sağlayıcı panelinde görünmelidir. Eksik ya da tanınmayan eski bir kayıttan ayrıntı türetilmez. Koşul aynıdır: yeni ret ve yeni saklanan alan yoktur. Turu açmamak ve nedenler için yeni kalıcı kayıt eklemek seçilmedi. 200'de kabul edilen sınırlar yeniden sorulmadı. 153'ün durma tablosu commit öncesinde ayrıca owner'a gelir. Hedef tarih bu kararla belirlenmedi.

<a id="owner-kararlari-2026-11-27-28"></a>

## Owner kararları — 2026-11-27…2026-11-28: model açma, kullanım kaydı, kişiye ayrılmış işlemler ve tek dosyalı ayar

- **beta.2.1 kapsamı, model açma, kullanım kaydı ve kalan küçük kalemler (202, 2026-11-27)**

  169 olduğu gibi kalır: geçiş, kararlaştırılmış beta.2.1 işlerinin tamamı bitince yapılır ve o zamana kadar çalışan terminalde sohbetten iş başlatılamaz. Toplam süre ölçülmedi ve bu turda hiçbir hedef tarih kararlaştırılmadı. Geçişi bekletecek kalemleri tek tek işaretleyip kalanları sonraya bırakmak seçilmedi.

  Model açmada bağlantı tarafına eklenen denetimlerin daraltılmasından vazgeçildi; bu, 199'daki daraltma kararının yerine geçer. İki daraltma turu da commit öncesi bağımsız okumada güvenlik bulgusuyla dönmüştü. Daraltmadan önceki geniş hâl incelemeye gider. Kabul edilen bedel: ilgisiz bir ayar ya da politika değişikliği de komutu durdurur, abonelik bağlı kalırken modelin açıldığı doğrulanamayabilir ve kişi komutu yineler. Üçüncü bir daraltma turu seçilmedi.

  Kullanım kaydındaki mevcut bir kusur bu sürümde düzeltilir. Hiç başlamamış bir işçi çağrısı (kapasite, doğrulama ya da ortam beklerken) yine doğrulanmadı satırı mühürlüyor, sürdürmeden sonra gerçek günlük reddediliyor, değerlendirme erken satırda kalıyor ve çalışma alanı gerçek mühürden önce bırakılabiliyordu. Düzeltme küçüktür ama sonuçları değiştirir: değerlendirme kabul edebilir, çalışma alanı gerçek mührü bekler ve bu denemeler artık yalnız hüküm içeren bir günlük göstermez. Kusuru açıklanmış sınır olarak bırakmak seçilmedi. Düzeltmenin o gün söylenmemiş iki bedeli 204'te karara bağlandı.

  201'de açık kalan gösterim için, kullanım kaydı kapanışta doğrulanamadığında yetkili kişi hatayı olağan Run yolunda saklanan bir hata satırıyla görür. Önce okuyucu, sonra yazıcı gelir. Satır monitörde ve dökümde kalır; beta.2 bu satırı reddeder. Erken satır düzeltmesi seçildiği için erken satırın bu satırın yazılmasını engellediği durum ortadan kalkar. Saklanmayan bir servis çıktısı satırı ve açıklanmış sınır seçilmedi. Satırın daha geniş bedeli 203'te onaylandı.

  Run bekletme ve sürdürme seti birleşik dala girince, taşınmış ve bağ onarımı gereken bir projede yerel `deckent run hold|resume` önceki gibi önce onarmak yerine çıkış 78 ile reddediyordu. Komut yine önce onarır, sonra bekletir ya da sürdürür. Yazma kabulü başa gelir; bağ, bekletme ya da sürdürme gerçekleşmeden onarılmış olabilir. Reddi koruyup kişiden bağı önizlemesini, onarmasını ve komutu yinelemesini istemek seçilmedi.

  200'de ikinci hazırlık okumasını geri getirmek için izin verilen tek deneme sonuçsuz kaldı. Okuma, hiçbir kabul sonucunun değişmemesi koşuluyla yapılamadı: tam erişimli turda yeni yol yapay zekâ yerine terminal tanığını denetliyordu ve bugün reddedilen bir tur kabul edilecekti. Kod önceki adaydaki tek hazırlık gözlemiyle kalır. Kabul edilen bedel: yeni bir engel o turda gözden kaçabilir ve izinli bir araç işlemi gerçekleşebilir; mühür, politika, onay ve iptal denetimleri sürer. Bu geçişte kimin izninin geçerli olacağını yeni bir tasarımla belirlemek seçilmedi.

  Test tanımı tavanı 9.600'de kalır. Birleşik dalda 9.584 tanım vardı; model açma setiyle sayım amaçlı birleşimde sayı 9.592'ye çıkıyor ve 8 yer kalıyordu. Tavan dolunca kanıt mevcut bir testte korunur ya da iş durur. Yeni bir tavan sayısı seçilmedi.

  175'teki tek yolculuk denemesi geçiş için şarttır. Geçiş bu yürüyüşü bekler ve deneme abonelik kotası harcar. Süre ve tüketim ölçülmedi. Tekrar yeni onay gerektirir. Denemeyi isteğe bağlı saymak seçilmedi.

  İki küçük kalem bu sürümde olduğu gibi kalır ve açıklanmış sınırdır: `/mcp`, abonelik sohbetinin kullanmayacağı bir sunucuyu da bağlı gösterir ve sohbet bir reddi denetimin adıyla (`mcp-item-reservation`) değil genel bir cümleyle bildirir. Yalnız birini ya da ikisini düzeltmek seçilmedi.

  Sohbet talimatı düzeltmesi şu etkiyle commit edilebilir: eski derlemenin kaydettiği bir sohbet turu, güncelleme ya da geri dönüşten sonra aynı kimlikle yeniden istenirse kayıtlı cevap yerine çakışma hatası alır. Yeni saklanan alan eklenmez.

  Deneme ortamındaki bir sağlayıcı girişinin neden çalışmadığını araştırmak için o girişin klasöründe yalnız dosya adlarını, boyutlarını ve zamanlarını bir kez listelemeye izin verildi; içerik okunmadı ve izin kullanılarak bitti. Ardından deneme ortamında deckent'in kendi giriş klasörüne cihaz koduyla yeni giriş yapılmasına izin verildi. Söylenen bedel: eski girişi deckent bozduysa yeni giriş de düşebilir; giriş yalnız son adayın yürüyüşünde kullanılır ve yürüyüşler abonelik kotası harcar. Girişin düşme nedeni gösterilemedi. Hedef tarih, koruma durmasında süreci sonlandırma tasarımı ve giriş hatasının yeniden giriş çağrısı olarak gösterilip gösterilmeyeceği açık kaldı.

- **Model açmada iki ret, tanı iletilerinin son turu ve hata satırının geniş bedeli (203, 2026-11-27)**

  Model açma setinde daha önce hiçbir kararın adlandırmadığı iki ret kalır. Kesilmiş bir model kapatma işlemi, alt kayıtları görünür biçimde bitmemişken yeniden çalıştırılırsa katalog sürümü çakışmasıyla reddedilir; önceki hâl saklanan sonucu çıkış 0 ile döndürüyordu. Kişi hatayı görür ve güncel duruma göre yeni bir komut verir. İkinci ret, işçi katalog kaydı kullanımdan kalkmış bir modelin bağlanmasıdır. Önceki hâl de bu modeli reddediyordu: sohbet etkinleştirmesi yazılacaksa katalog, bildirim ve profil yazımlarından sonra, yalnız katalogdan oluşan türde ise işçi adımında. Yeni olan, sohbet etkinleştirmesi zaten güncel olan yeniden bağlanmanın da reddedilmesi ve diğer durumların planlama sırasında, ilk açma yazımından önce reddedilmesidir. Soru bu farkı ilk başta daha geniş anlatmıştı; düzeltilmiş hâl aynı gün bildirildi ve karar değişmedi. Bağlantı durur, abonelik girişi önceden yapılmış olabilir ve kişi başka bir model seçer. Doğrudan SDK'ya verilen geçersiz girdinin hata kodu değişir. Bağımsız okuma ya da inceleme bu iki retten birini kusur sayarsa düzeltilir ve owner'a bildirilir. İkisini eski davranışa döndürmek ve önce incelemeyi beklemek seçilmedi. Set commit edilip incelemeye gidebilir.

  200'deki üç ret iletisine sonraki adımı eklemek için tek bir düzeltme turu yapılır. Adım yalnız tam eşleşmede ve geçici bir görünümde gösterilir; terminal geçmişine yazılmaz ve çıkışta yeniden basılmaz. Üç satırın kalan boşlukları açıklanmış sınırdır: kilidi tutan adlandırılmaz, dosya hatasının nedeni eksik kalır ve geride kalan yalnız ağ geçidi soket klasörü için adlandırılır. Okuma yine bir sorun bulursa sohbetteki adım çıkarılır; giriş panelindeki kısım kalır. Sohbetteki adımı hemen çıkarmak ve iletileri olduğu gibi göndermek seçilmedi.

  202'de seçilen saklanan hata satırı daha geniş bedeliyle onaylandı. Böyle bir satır varken beta.2.1'den beta.2'ye dönülürse beta.2'nin monitörü o Run'ın tamamını göstermez, o görevin değerlendirmesi hata verir, aynı Run'daki kardeş görevler gecikebilir ve Run kenara alınabilir. Saklanmayan bir servis satırı ve açıklanmış sınır seçilmedi. Deneme ortamında cihaz koduyla bir giriş daha yapılmasına izin verildi.

- **Model açmada uzlaşmayan alt kayıt, yarım kalan bağlantı ve geri gelen model (204, 2026-11-27)**

  Doğrudan etkinleştirmede, adı verilen işçide ve bağlantının işçi adımında alt kayıt makbuzu çakışmasıyla verilen ret önce inceleyene gönderildi. İnceleyen eski makbuz ile güncel satır arasındaki çelişkiyi bir turda inceledi; bu sürede ret kaldı, ek kod yazılmadı ve karar owner'a döndü. Son karar inceleyenin önerisidir. Ret yalnız aynı kurulum bağlamında eşleşen bir makbuzla uzlaştırılamayan satırda kalır (çıkış 1). Aynı komut eşzamanlı bir teslimle başarıyla tamamlanmışsa, yani satır istenen durumu gösteriyor ve başka bir iş kalmamışsa, komut hiçbir şey yazmadan başarı döndürür. Sonradan yetkiyle kapatılmış bir model eski açma komutuyla yeniden açılmaz. Bir düzeltme turu yapılır; inceleyenin ikinci bulgusu aynı iştir. Yeni saklanan veri eklenmez. Kalan: uzlaştırılamayan bir satırın nedeni adlandırılamaz. Ret bu daraltılmış hâliyle owner onaylı bir rettir.

  Yarım kalan bir taşıma ya da son denetim yazımından sonra bağlantıyı yeniden çalıştırmak bağlı diyebiliyordu. Bu sürümde yeniden çalıştırma bitmemiş işi tamamlamaz. Eski katalog sürümünde kalan modeli ve `deckent models activate` adımını adlandırır; kesintinin nedenini belirleyemediği için bu bir tahmindir. 183 uygulandığında bu modele gelen yapay zekâ ya da MCP isteği kişi satırı güncelleyene kadar reddedilir. Eksik denetim kaydı eksik kalır. Kalıcı bir plan kaydı, yani yeni bir saklanan anlam, seçilmedi.

  Bir katalog kaydı kullanımdan kalkmış bir modeli yeniden güncel yapabiliyordu; açık etkinleştirme satırları varken işçi kabulü tanık olmadan geçiyordu ve beta.2'de de durum aynıydı. Kullanımdan kalkma geri alındığında kapsamlar taranır ve açık bir etkinleştirme varsa terminal tanığı istenir. Kabul edilen yeni ret: böyle bir kayıtta yapay zekâ araçları, MCP ve betikler reddedilir. Bağlantının ve izin taşımanın da durup durmayacağı bilinmiyor. Kalan: aynı hesaptaki bir süreç terminali taklit edebilir.

- **Kullanım kaydında erken satır düzeltmesinin iki bedeli ve hata satırının genişlemesi (204, 2026-11-27)**

  202'deki erken satır düzeltmesi kalır ve o gün söylenmemiş iki bedeli açıklanmış sınırdır. Birincisi: önceki bir derleme okunabilir bir erken satır bıraktıysa ve gerçek çalışma son durumuna ulaşıp okunabilir bir mühür bırakmadıysa, denemenin çalışma alanı kopyası tutulu kalır ve kişi işçi günlüğünün doğrulanamadığını görür. Bu durum yalnız bekleyip sonra çalışan denemede değil, iki teslimin yarıştığı durumda da ortaya çıkar. Bu sürümde serbest bırakma komutu yoktur; kopya yalnız kurulum kaldırılınca gider. Saklanan yama yine teslim edilebilir ya da benimsenebilir. İkincisi: yükseltmeden önce beta.2 altında bekleyen denemeler bir kez etkilenir; gerçek günlükleri bugünkü gibi reddedilir. Serbest bırakma komutu ve düzeltmeyi geri çekmek seçilmedi.

  İnceleme sonrası verilen ek kararla, işi gönderen çağrı son durumuna ulaşıp okunabilir günlük bırakmadığında da (kapanış temizliği mühürden önce başarısız olduysa ya da olağan günlük yazılamadıysa) aynı saklanan hata satırı yazılır. Kişi dökümde ve monitörde işçi günlüğünün doğrulanamadığını görür. Yeni alan eklenmez. Kabul edilen bedel: satır daha çok durumda yazılır, bu yüzden yayımlanmış beta.2'ye dönüşteki etki (Run'ın eski monitörde ve sonuç özetlerinin görünmemesi) daha sık olur. Kalan: hata satırının kendisi yazılamazsa bildirim yine görünmez. Aynı akşam bir düzeltme de bildirildi: hiç başlamamış bir deneme için ilk düzeltmenin tutma ekleyebileceği söylenmişti; kaynak orada tutma olmadığını ve üç ağaçta da sonucun aynı, yalnız hüküm içeren mühür olduğunu gösterdi.

- **Bağlı klasör, yapay zekâ işaret listesi ve Run bekletme seçicisi (204, 2026-11-27)**

  Bir proje ayar dosyası yapay zekâ işaret listesini kısaltabiliyor ya da boşaltabiliyordu. Kurulumun listesi alt sınırdır (kurulumda liste yoksa varsayılan liste); proje dosyası yalnız işaret ekleyebilir. Kabul edilen yeni ret: projenin kaldırdığı bir işaretle çalışan süreç reddedilir. Bir işareti projede bilerek kaldırmış kişi bunu kurulum ayarında yapmalıdır. İş ayrı bir settir. Kalan: kurulum ayarı tanık olmadan kısaltılabilir ve her seçenekte aynı hesaptaki bir süreç işareti düşürebilir ya da terminali taklit edebilir.

  Bağlı bir klasörde ilk yayının tanığı, sağlıklı bağlı klasörde iki bayt biçimi için de verilir: hiç taşınmamış ya da aygıt numarası onarılmış. İnceleyenin ek kontrolleri de yapılır. Kalan risk: onarımın yazacağıyla bayt bayt aynı, elle yazılmış bir dosya gerçek bir onarımdan ayırt edilemez.

  Bağlı klasörde politika kurucusunu yeniden çalıştırmak için planlanan yeniden oynatma bu sürümde yapılmaz. Komut reddedilmeye devam eder (çıkış 78). Bağlı klasör iletisi `deckent terminal attach` komutunu adlandırır; bu komut aygıt numarası onarılmış bir hedefte de reddedilir. Yanlış belge düzeltilir.

  Bağ onarımı gereken bir kurulumda `--id` verilmeden çalışan `deckent run hold|resume` da önce onarır, sonra listeler. Mevcut kayıtlar liste açılmadan değişir ve kişi vazgeçse de onarım kalır. Söylenen bedel: yarıda kesilen bir onarım beta.2'nin kurulumu kullanamamasına yol açabilir ve kurtarma için beta.2.1 gerekebilir. Yeni ret eklenmez.

- **İşçi araç sürümünün kendiliğinden kaydı ve taklit edilebilen ret kaydı (204, 2026-11-27)**

  Bu karar 114'ü daraltır: bağlı bir işçi türünün komut satırı aracı sürümünün kendiliğinden yeniden kaydı beta.2.1'de yer almaz ve yazılmış kod atılır. Açıklanmış sınır: bağlı türün kayıtlı sürümü kendiliğinden güncellenmez. Elle bağlama bugünkü gibi çalışır; aynı kayıt dosyasını okuyabilir, yazmak için kişinin terminalde olması gerekir. Eski bir kayıt bir modeli listeden düşürebilir ya da bir Run'ı reddedebilir.

  Aynı işletim sistemi kullanıcısı, Doctor'ın ve sağlayıcı panelinin okuduğu sandbox ret kaydını taklit edebilir. Bu açıklanmış sınırdır; kod değişmez ve bilinen sınırlara yazılır.

- **Kişiye ayrılmış işlemler ve işaretli terminal (205, 2026-11-28)**

  Önceki kararlar gereği kapalı bir izin modunu açmak Workline'da da işaretsiz bir terminal ister; işaretli `--full-access` reddi `AUTHORITY_WITNESS_REQUIRED` olur. Yeni teslim, benimseme ve geri alma da işaretsiz bir terminalde `y` ister: doğrudan, kuyrukta ve Workline'ın teslim penceresinde. Önizleme ve kuyruk bileti kalır. Sınır: kuyrukta işareti istemci denetler; servis bağlanan tarafın işaret sınıfını göremez. Bu bölüm soru olarak değil, bilgi olarak iletildi.

  Kapalı kipi açma ve teslim dışında 21 kişiye ayrılmış işlem ailesi incelendi. Kontrollü otonomi için Workline işaretli bir terminalde de açılır; kişiye ayrılmış işlemler ise işaretli süreci kendileri reddeder. Sohbet, izleme, devredilmiş onaylar ve politikanın izin verdiği iş sürer; kendi yetkisini genişletme, politika, gizli bilgiler ve bütçeler işaretsiz terminal ister. Bu, 10 Kasım'daki yapay zekâ yetkisi tabanıyla uyumludur. Kişiye ayrılmış aileler işaretli bir süreci ortak yazıcılarında hem Workline'da hem düz komutlarda reddeder. Beş servis işlemi bağlanan tarafın işaret sınıfını ister; bu yeni bir girdidir. Boyut ve takvim etkisi iş başlamadan önce ölçülüp owner'a bildirilir. Workline'ı işaretli terminalde hiç açmamak ve bu sürüm için iki kurala istisna vermek seçilmedi.

  Tek istisna `deckent policy revoke`'tur. Politika yönetiminde açık bir istisna olarak kişi kendi kalıcı iznini işaretli bir terminalden geri alabilir ve aynı hesaptaki işaretli bir araç bu geri almayı onun adına onaylayabilir. İşlem yalnız daraltır. Bu komutu işaretli terminalde kapatmak seçilmedi.

- **Model kullanım izni taşımasında komut makbuzu (206, 2026-11-28)**

  Model kullanım izninin taşıdığı katalog kaydı önce mevcut komut makbuzunu okur. Tamamlanmış bir komut aynı kapsam ve komut kimliği, aynı çağıran kimliği ve aynı istekle yeniden çalıştırılırsa kayıtlı sonuç yeniden oynatılır; çağıran ya da istek değişmişse komut çakışması döner. 204'teki geri gelen model için tanık kuralı değişmez. Core'da birleştirme katmanındaki model kullanım izninden motor katmanındaki model etkinleştirmesine bağımlılığın mimari bağımlılık haritasında tek satırla bildirilmesi, bağlantısı ve bir doğrulama turuyla birlikte onaylandı.

- **Kurulum ve proje ayarının tek dosya olduğu düzen (207, 2026-11-28)**

  Proje ev dizininde çalıştığında kurulum ve proje ayarı tek dosyadır. Bu düzende önceden var olan kusurlar vardı: yazma anındaki ön koşul (bellek açma aşaması) projenin eski kopyasını görebilir, planlayıcı ortak dosyayı proje katmanı olarak da doğrulayıp yanlış ret verebilir (ör. `terminal.defaultModel`), yazıcının ezilme bildirimi yanlış olabilir ve bağlantılı bir üst klasör iki yol adının tek dosyayı göstermesine yol açar. Bu kusurlar beta.2.1'de, işaret listesi alt sınırı setinden sonra ayrı bir kartla düzeltilecekti; o set bunu beklemeden ilerler. Açıklanmış sınır yazıp beta.2.2'de düzeltmek o gün seçilmedi. 211 bu kararı değiştirdi.

<a id="owner-kararlari-2026-11-29-12-02"></a>

## Owner kararları — 2026-11-29…2026-12-02: hız, kart çıkışları, beta.2.1'in kapanışı ve yayımı

- **beta.2.1'i hızlandırma seçenekleri (208, 2026-11-29)**

  beta.2.1'in çok daha hızlı çıkabileceği değerlendirildi ve iki hızlandırma sunuldu; ikisi de seçilmedi. Kişiye ayrılmış işlemler kartı beta.2.1'de kalır. İnceleme turları bugünkü gibi sürer ve her bulgu kapanır. Kartı beta.2.2'ye almak ve turlarda yalnız ciddi bulguları kapatmak seçilmedi. 212 ve 213 bu kuralı beta.2.1 için sonradan daralttı.

- **Tek dosyalı düzende projeye yönelik yazma ve teslim penceresi bulguları (209, 2026-11-29)**

  Kurulum ve proje ayarının tek dosya olduğu düzende projeye yönelik bir yazma kurulum yetkisi ister. Yazma kurulum dosyasına düştüğü için genel kurulum yazma yetkisi değerlendirilir ve kurulum katmanının kuralları doğrular. Kurulumu yapan kişi bu yetkiye zaten sahiptir. Yalnız proje yetkisi olan bir kişi ya da bir yapay zekâ önerisi orada reddedilir. Proje yetkisini koruyup kural başına proje sınırları eklemek seçilmedi; bu yol sonu belirsiz turlar gerektiriyordu. 211, tek dosyalı kurulum ve proje ayarı kartını beta.2.2'ye erteledi.

  205'te bildirilen işaretsiz terminal kuralını uygulayan kart kendi kapsamıyla commit edilir. Teslim penceresindeki sonuç uzlaştırma bulguları beta.2.1'de ayrı bir karta gider; 213 bu teslim penceresi kartını beta.2.1 birleşimine aldı.

- **Kartların yaratmadığı bulgular (210, 2026-11-30)**

  Tek dosyalı ayar kartının ve kişiye ayrılmış işlemler kartının bağımsız okumaları, kartların yaratmadığı ve ana dalda zaten bulunan bulgular da gösterdi. Tek dosyalı ayarda iki bulgu: yapay zekâ dosya düzenleyicisi ve açık Bubblewrap görünümü kurulum köküne ya da projenin ayar klasörüne ikinci bir yol adıyla ulaşabiliyor. Kişiye ayrılmış işlemlerde dört bulgu: kaldırma seçicisi gösterilenden geniş, aynı revizyon etiketi değişmiş içerikle kalabiliyor, servisin ilk `/proc` okumasından önce süreç kimliği yeniden kullanılabiliyor ve karar belirteci olmayan bir soket izni onarıma ulaşamıyor. Her biri beta.2.1'de tam ön koşuluyla İngilizce ve Türkçe bilinen sınırlara yazılır; düzeltmeleri beta.2.2'de ayrı bir karttır. Kartların yarattığı ya da genişlettiği bulgular eskisi gibi beta.2.1'de düzeltilir.

- **Tek dosyalı ayar kartı beta.2.2'ye (211, 2026-12-01)**

  Kartın çıkış kuralı devreye girdi: son okuma üç yüksek bulgu gösterdi, bunlardan ikisini son tur getirmiş, birini kötüleştirmişti; son dört okumanın her birinde kartın getirdiği ya da kötüleştirdiği bulgu sayısı 9 ile 13 arasındaydı. Kart beta.2.2'ye ertelenir ve açıklanır. Dalı ve yedeği saklanır. Ana daldaki dört tek dosya kusuru, 209'daki kurulum yetkisi boşluğu ve 210'daki iki tek dosya bulgusu beta.2.1 birleşiminde tam ön koşullarıyla İngilizce ve Türkçe bilinen sınırlara yazılır. Bu, 207'yi ve 209'un teslim zamanını değiştirir. Kartı yol adı eşitliğine daraltmak ve bir tur daha yapmak seçilmedi. Birleşim ve yayım yine owner onayı ister.

- **Kişiye ayrılmış işlemler kartının ikinci çıkışı (212, 2026-12-01)**

  Kartın çıkış kuralı ikinci kez devreye girdi. Son okuma, son turun getirdiği bir yüksek ve bir orta bulgu ile on birinci turdan beri süren bir orta bulgu gösterdi. Kart beta.2.1'de kalır ve dört bulgu kartta düzeltilir. Birincisi: izin açıkken tam erişimli başlangıç, servisin elindeki başlatma kanıtı yerine başlatan sürecin o anki ortamına bakıyordu; servis bu kanıtı yeni bir kayıt yazmadan doğrulamalıdır. İkincisi: kapanmış bir kartta daha eski sonuç süresi doldu sonucunu ezip ekranda kaydedildi gösterebiliyordu. Üçüncüsü: kartın eklediği salt okunur defter açılışı bazı koşullarda SQLite'ın yardımcı dosyasını oluşturabiliyordu. Dördüncüsü: üç zamanlama sabitlenmemişti. Yardımcı dosya bulgusu düzeltilemezse owner'a döner.

  Yalnız aynı kişinin birebir aynı ikinci cevabı açıklanmış sınırdır; bu, 208 ve 210'a yalnız bu satır için açık bir istisnadır. Açık kartta kartı açan kişi aynı süreç kimliğiyle, kart kapandıktan sonra aynı kişinin yetkili başka bir süreci aynı komut kimliği ve içerikle ikinci bir cevap gönderebilir. Bu istek kartın eklediği okumalar sürerken kartı kaçırırsa geçmiş kayda düşer ve kişi oturum izninin doğrulanamadığını görür. Aynı sonuç ana dalda da vardı; ek okumalar olasılığını artırır ve gerçek sıklığı ölçülmedi. İkinci cevap izni değiştirmez. Önceden var olan iki bulgu 210'a göre bilinen sınırlara yazılır: kartı ilk yanıtlayan süreç sonuç iletilmeden önce son yetki kontrolünden geçmez ve daha önce kaydedilmiş tam erişim tercihiyle yapılan başlangıçta kişi doğrulaması yoktur. Bu satır dahil her şeyi düzeltmek ve kartı beta.2.2'ye almak seçilmedi.

- **beta.2.1'in kapanışı ve sonraki yön (213, 2026-12-02)**

  beta.2.1 hızla toplanıp yayımlanır; ona daha fazla zaman ayrılmaz. Yön: deckent, paralel ajanları denetim altında çalıştırmak için kolay ve sağlayıcıdan bağımsız bir katmandır. Sıradaki iş Windows ve Mac için masaüstü uygulaması, iyi bir arayüz, akış ve kullanıcı deneyimidir. Hatalar ve geri bildirimler yayımdan sonra düzeltilir.

  Kişiye ayrılmış işlemler kartı ve teslim penceresi kartı için yeni bağımsız okuma turu açılmaz; süren turları biter. Kalan bulguları İngilizce ve Türkçe bilinen sınırlara yazılır. Bu, beta.2.1 için 208'deki her bulgunun kapanması kuralının yerine geçer. Birleşime hemen şunlar alınır: model açma düzeltmelerini, geri gelen model tanığını ve yarım kalan bağlantının doğru iletisini taşıyan dal, işaretsiz terminal kuralı, kişiye ayrılmış işlemler, teslim penceresi, 211'deki tek dosya sınır metni ve süre sınırına yakın bir test satırının ele alınışı. Ardından bir tam test paketi, birleşim commit'inde inceleme, ikinci sağlayıcı yürüyüşü, PR ve hosted CI gelir. Birleştirme yine owner onayı ister.

- **Son yürüyüş, mod geçişi sınırı, kurulum düzeltmesi, yayım ve temizlik (214–218, 2026-12-02)**

  214: 175'teki ikinci sağlayıcı yolculuğu için aynı sınırlarla bir ek yürüyüşe izin verildi: en çok beş sohbet isteği ve bir işçi işi. Yürüyüş, mevcut Claude abonelik girişini kullanan `deckent models connect` bağlantı yoluyla yapılır. Terminaldeki sağlayıcı menüsünün Claude yolu mevcut bir Claude girişini yeniden kullanamıyor; bu beta.2.2'nin ilk işidir.

  215: Birleşimde verilen karar beta.2.1'de açıklanmış sınır olarak kalır: işaretli bir süreç, daha sıkı olan da dahil her mod geçişinde reddedilir. Daha sıkı geçişe izin vermek beta.2.2 için planlandı.

  216: Etkileşimli kurulumdaki `PERMISSION_MODE_CONFLICT` hatası yayımdan önce düzeltilir; sınır olarak açıklanmaz.

  217: PR #184'ün birleştirilmesine ve bakım ekibinin kurulumlarının beta.2.1'e geçirilmesine izin verildi. beta.2.1, 2 Aralık'ta yayımlandı (PR #184, birleştirme `81fc02f89`). Bu geçiş yalnız paket istemci duman denetiminden bir kez feragat etti: denetim, örnek kurulumda izni reddedilen `mcp add` komutundan eski çıkış kodunu bekliyor; kalıcı bir feragat yoktur.

  218: Ardından bir temizlik turu yapılır: tüm belgeler güncellenir, eski uzak dallar silinir ve gereksiz PR'lar kapatılır. Yeni iş bundan sonra belirlenir.

<a id="owner-kararlari-2026-12-03-05-beta22"></a>
## Owner kararları — 2026-12-03…2026-12-05: beta.2.2 küçük düzeltmeler ve bölme

221–223 bu dönemin PR ve GitHub kayıtlarındadır; aşağıdakiler 224'ten başlar.

- **beta.2.2 küçük düzeltmeleri (224, 2026-12-03)**

  #186–#199 küçük düzeltmeleri beta.2.2 için onaylandı. Her PR ayrı owner onayıyla birleştirilir; canlıya geçiş de ayrıca onay ister.

- **Onay satırının süre bütçesi (225, 2026-12-03)**

  init apply yavaşlığı beta.2.2'de #218 olarak açıldı. Onay satırının 120 saniyelik bütçesi #218 düzelene kadar kalır; düzeltme bütçeyi 60 saniyeye geri getirir.

- **Masaüstü tasarımı paralel (226, 2026-12-03)**

  Masaüstü tasarımı Figma'da, beta.2.2 ile paralel yürür.

- **Oturum bağlantıları (227, 2026-12-03)**

  PR açıklamalarında, issue'larda ve commit'lerde oturum bağlantısı yer almaz. Eski commit'lerdeki bağlantılar geçmiş yeniden yazılarak tam silinemez (PR referansları ve önbellekler onları erişilebilir tutar) ve bir oturum bağlantısı kimlik bilgisi değildir; bu yüzden geçmiş yeniden yazılmaz.

- **#218: ölçümler korunur, her biri hızlanır (228, 2026-12-04)**

  Kurulu paketin on ölçümü ve iki hata kodu korunur. Ölçüm sayısı azaltılmaz; her ölçüm hızlandırılır.

- **#211 beta.2.2'de ikinci bir PR ile kapanır (229, 2026-12-04)**

  Arka plan turlarının taşınan bir projenin eski yolunda hiçbir şey oluşturmaması, bir turun zaten başlattığı adımlara da taşınır. #211 bu ikinci PR inince kapanır.

- **beta.2.2 bölündü (230, 2026-12-05)**

  #200'ün büyük maddeleri beta.2.3'e gider: tek dosyalı ayar, ayar klasörünün ikinci yol adı (210), kişiye ayrılmış kararlardaki on beş açık, Run bekletme ve sürdürme sırasının kalan yolları, kişisel abonelik deposunun güven kaydı (188) ve yeniden bağlama denetim kaydı yazarı. beta.2.2'de hazır düzeltmeler, #211, #201'in plan-usage v2 yazarı, /deliver maddeleri, #186, #192 ve belge düzeltmeleri kalır. Bilinen sınırlar bu maddeleri beta.2.3 için planlı olarak yeniden yazar.

- **Okuyucular beta.2.3'te, yazarlar beta.2.4'te (231, 2026-12-05)**

  beta.2.1, kopyayla taşınmayan yetki devrinin, `init identity --new` kontrolünün ve kişisel sır deposunun ikinci dalgasının kayıtlarını okumaz; belgeler bunun tersini söylüyordu. Bu kayıtların okuyucuları tasarımlarıyla birlikte beta.2.3'te, yazarları beta.2.4'te gelir. 105'teki sıra bir sürüm kayar; 188'deki istisna kalır. beta.2.2 yalnız belgeleri düzeltir.

- **Yön (232, 2026-12-05)**

  deckent'in ana hedefi kod değil şirket süreçleridir: şirket içi orkestrasyonda çalışan, kolay denetlenen ve tam güvenli bir yapay zekâ ajan katmanı.

- **Tek dosyalı ayarın tasarımı D (233, 2026-12-05)**

  Hedef, ayar yazma işleminin içinde belirlenir ve yazma bitene kadar ona bağlı kalınır; iki yol adının aynı dosyayı gösterip göstermediğine yalnız ayar modülü bakar. 209 uygulanır. Yalnız desteklenen, sabit bir düzen kapsanır. Windows ya da macOS'ta eşdeğer koruma kurulamazsa ya da doğrudan yazan bir işlemin yetkisi bu kurala bağlanamazsa karar owner'a döner. Astra'nın çıkış kuralı geçerlidir. 210 beta.2.3'te ayrı bir karttır. Üst klasör sabitlemesi yalnız ayar yazmasının kendisini kapsar; yedeğin tek dosyayı iki katman sanması ve model kullanım kirasının ilk denetimden uzun yaşaması geri yükleme ve model kullanımına ait sınırlar olarak kalır. Kart beta.2.3'te çalışır.

- **/deliver'da tutulan komut beta.2.3'e (234, 2026-12-05)**

  Tutulan bir komutu oturum içinde bırakmak beta.2.2'ye girmez. Güvenli düzeltme beta.2.3'te gelir: bırakma yalnız komut hiç başlamamışsa sunulur ve yeniden başlatma yolu, başlamış ama bitmemiş bir referans teslimini yeniden sunmaz. Sınır şimdiden bilinen sınırlarda yazılıdır.

<a id="owner-kararlari-2026-12-05-06-beta22"></a>
## Owner kararları — 2026-12-05…2026-12-06: güvenlik sabitlemeleri, Node tabanı ve Codex çağrı bekletme

- **Güvenlik sabitlemeleri (235, 2026-12-05)**

  beta.2.2'de cross-spawn 7.1.0 ve ws 8.23.1 sürümlerine overrides ile sabitlenir.

- **Node tabanı (236, 2026-12-05)**

  beta.2.2'de Node tabanı `>=24.22.3 <25 || >=26.13.1` olur.

- **Codex araç çağrısı bekletilir (237, 2026-12-05)**

  Bir Codex araç çağrısı, onu öneren satır gelene kadar bekletilir. Çıktı sonu, ret, iptal ya da tur zaman aşımında reddedilir. Yeni bir sabit eklenmez.

- **Çıktı sonu, yalıtım alanında süreç ağacının çıkışıdır (238, 2026-12-06)**

  Üretimde çıktı sonu, yalıtım alanındaki süreç ağacının çıkması demektir. CLI'nin çıktısını kapatıp çalışmayı sürdürdüğü uç durum bilinen bir sınırdır: bekletilen çağrı tur zaman aşımında bilinmeyen sonuçla biter ve araç hiç çalışmaz. Ayrı bir çıktı kanalı seçilmedi.

<a id="owner-kararlari-2026-12-06-beta22"></a>
## Owner kararları — 2026-12-06: ilk işçi kapısı

Recorded on 2026-12-10 with the beta.2.2 documents; the numbers continue after 257, the dates are those of the decisions. The 2026-12-07 answers on parallel work are 241–244.

- **258: the first-worker path is fixed in beta.2.2 (2026-12-06)**

  The journey from a fresh installation to the first accepted worker task is a product gate of beta.2.2. The release and the Codex catalog update (#171) wait until the fixes land and a BeUser acceptance walk passes on the assembled release.

- **259: a changed consent refreshes the worker binding in the same write (2026-12-06)**

  When the person changes what a subscription sign-in may be used for (for example, later allowing AI workers), the worker binding is refreshed inside the same approved write. After review, the owner kept this refresh as one governed write that preserves the bound work kinds, rather than dropping it.

- **260: binding a worker from the command line also writes the missing Git setting (2026-12-06)**

  `deckent init registry --connection` and `deckent coding template --connection` write the Git-only execution setting inside the same approved write when it is missing, as the setup ready card already does. If Git is missing, the existing refusal stays.

- **261: fewer setup cards, and what is deferred (2026-12-06)**

  Automatically choosing a single subscription option was approved and then dropped the same day: the subscription choice is already the ready confirmation, so no step would be saved. Merging the consent card and the ready card goes to beta.2.3 with its own design, because it touches the authority surface.

- **262: `run create` starts the runtime service (2026-12-06)**

  When the runtime service is not running, `deckent run create` starts it, as the terminal already does. Authority does not change.

- **263: the worker model is switched on in the same witnessed write that writes the worker registry (2026-12-06)**

  On the setup ready card and in the command-line worker binding commands, the person-witnessed write that writes the worker registry also activates the model for worker use, through the existing connect operation and with no second writer. Permissions and the person's witness stay the same. This closes the open item of owner decision 139 and removes the dead end where setup waited on a worker that was never switched on.

- **264: two review stops get a visible note, not a contract change (2026-12-06)**

  For the two stops raised in review of the models lane (a cross-layer case and an approval replay case), deckent shows a visible note with a repair step; no contract changes. The approval time gap of a consent-only approval becomes a known limit and is planned for beta.2.3.

- **265: one final fix round, then declared limits (2026-12-06)**

  The first-worker gate gets one final fix round. After it, minor findings in rare cases are written as declared limits instead of being fixed; security and data-loss findings are still fixed. The acceptance walk follows.

<a id="owner-kararlari-2026-12-07-beta22"></a>
## Owner kararları — 2026-12-07: ilk işçi yolculuğu, ajan işletim sistemi yönü ve paralel işçiler

- **Kabul yürüyüşünün bulguları bu turda kapanır (239, 2026-12-07)**

  Temiz kurulumdan ilk işçi görevine giden yolculuğun kabul yürüyüşündeki bulgular beta.2.2'de düzeltilir; düzeltmelerden sonra iki kol yeni birleşimde yeniden yürünür. Bir işçinin araç onayı, o terminal oturumunun başlattığı bir Run'a aitse mevcut onay kartını kendiliğinden açar; kart, tanık ve karar yolu aynı kalır, yeni yetki eklenmez.

- **Yön: deckent bir ajan işletim sistemidir (240, 2026-12-07)**

  deckent tek işçi yürüten bir katman değildir. Hedef, 10–30 ajanın paralel çalıştığı, kendini geliştiren bir hafızası, göreve göre en iyi skill ve ajan eşleşmesi, başarı ve başarısızlık puanlaması ve kurum seviyesinde güvenliği olan bir yapıdır. Bunların hepsi kişiye düz sohbetle ulaşır. Kabul, 6, 8, 10 ve 15 işçilik havuzlarla ve aynı anda çalışan iki kişilik bir şirketle (8 ve 6 ajan, sistem yüküne göre) ölçülür. deckent, N1 ve ana yüzeyler üzerinden kendini geliştirir; kişi yetkiyi verir, yükü deckent taşır.

- **beta.2.2 düzeltme turundan sonra çıkar (241, 2026-12-07)**

  beta.2.2, ilk işçi düzeltme turu ve yeniden yürüyüşten sonra çıkar. Giriş başına paralel işçiler (P1) ve ölçek yürüyüşü (P2) beta.2.3'ün ilk işidir.

- **Giriş başına işçi sınırı ölçerek artar (242, 2026-12-07)**

  Bir abonelik girişinin aynı anda çalıştıracağı işçi sayısı girişe göre ayarlanır; yalnız kişi, işaretsiz bir terminalde değiştirir. Gerçek Codex girişi 4 ile başlar, kota ve hata izlenerek 6–8'e çıkar; 15'lik havuz sahte CLI ile sınanır. Ön koşul: aynı girişte N oturumun oturum yenilemesini bozmadığı gerçek CLI'de ölçülür; bozuyorsa kilit yalnız yenileme sırasında tutulur ya da P1 durur. Sohbet ve Brain tek yuvada kalır (141, 144).

- **İki kişilik şirket için ara düzen şimdi (243, 2026-12-07)**

  Aynı makinede ikinci bir işletim sistemi kullanıcısı açılır; her kişinin kendi kurulumu, havuzu ve girişi olur (A: Codex, 8 ajan; B: Claude Team ya da API anahtarı, 6 ajan). Kullanıcıyı açan sudo komutunu owner kendi terminalinde çalıştırır. Gerçek ortak kurulum (P3b: kişiler arası defter, Run sahibine göre giriş, kişi başına havuz payı) beta.2.3 ya da beta.2.4'te ayrı tasarım ve kanun denetimiyle gelir; Core sözleşmesi Enterprise paketinden ayrı tutulur.

- **Önce öğrenme haritası, beta.2.3'te (244, 2026-12-07)**

  Ajan çeşitliliği, puanların atamaya geri bağlanması ve evrilen hafıza (P4) beta.2.3'te, N1'in deckent'i paralel ajanlarla geliştirmesinden (P5) önce kartlara dökülür.

<a id="owner-kararlari-2026-12-08-beta22"></a>
## Owner kararları — 2026-12-08: ilk işçi kapısı, ikinci tur

Kaynak: yürüyüş kolları A5 ve B4 (birleşim b41bc72eb). Aday, iki tur temiz bağlamlı kanun denetiminden geçti.

- **Düz istek işçiye yönlenir, beta.2.2'de (245, 2026-12-08)**

  `/do` olmadan yazılan bir istek bir etki üretecekse, örneğin kod projesinde bir dosya yazımı ya da ERP'de bir işlem, sohbet modeli bu etkiyi doğrudan uygulamaz; istek işçi plan kartına gider. Plan kartı, kişinin onayı ve teslim adımı `/do` ile aynıdır. Ölçüt genel etki sözleşmesinden gelir, dosyaya özgü değildir (kanun 10, karar 232, 240). Bu karar, ipucuyla başlayıp yönlendirmeyi beta.2.3'e bırakan öneriyi reddeder.

- **Sonucu bilinmeyen deneme, sonlanma kanıtıyla yerini bırakır, beta.2.2'de (246, 2026-12-08)**

  Bir işçinin süreci sonuç yazamadan biterse, yerel CLI gözetmeni süreç grubunun bittiğini kanıtlar ve havuz yeri ancak bu kanıtla boşalır. İşin sonucu "bilinmiyor" kalır ve kişiye gösterilir; kendiliğinden yeniden deneme yapılmaz. Bu kararla kanun 5'e istisna tanınmaz. Bilinen sınırlar belgesindeki "iptal yeri boşaltır" satırı yanlıştır ve sürümden önce düzeltilir.

- **Giriş başına ortak işçi sayımı beta.2.3'te (247, 2026-12-08)**

  Aynı girişin işçi sınırı bugün her proje defterinde ayrı sayılır. Kurulum genelinde ortak sayım, paylaşılan kurulum (P3b) ve ölçülü artışla (P2) birlikte beta.2.3'te tasarlanır. beta.2.2'de bu sınır, EN ve TR known-limits satırıyla belgelenir. Bu karar 239'u daraltır.

- **Komut satırından tek adımda teslim beta.2.3'te (248, 2026-12-08)**

  `deckent task deliver --run <id>`, `/deliver` ile aynı akışı tek kartla açar. beta.2.2'de komut satırında teslim üç adım kalır. Bu karar 239'u daraltır.

- **deckent'in yazdığı AGENTS.md, kurulumun Uygula kartında açıkça onaylanır (249, 2026-12-08; AYSE-19'u değiştirir)**

  Kurulumun Uygula kartı şu satırı taşır: "AGENTS.md (digest …) model bağlamı olarak kullanılacak". Kişi bu satırı aynı tanıkla onaylar. Güven yalnız deckent'in yazdığı tam baytları kapsar. Önceden var olan bir dosya, `@` içe aktarmaları ve her içerik değişikliği yine güven penceresine gelir.

- **Kurulum seçimleri tek Uygula kartında (250, 2026-12-08)**

  Dil, profil ve izin seçimleri sonda tek bir "Bu seçimleri uygula" kartında toplanır. İzin satırları kartta ayrı bir bölümde durur. Her satır kendi politika yolundan geçer ve digest bütün listeyi kapsar. Sonuç ve audit madde başına tutulur. Bir satır, dayandığı satır reddedilirse uygulanmaz.

- **Bitmiş kurulumda /setup tek ekran (251, 2026-12-08)**

  Kurulum tamamsa `/setup` tek bir "her şey kurulu" ekranı gösterir. Ekrandan "bir adımı gözden geçir" ve "başka bir CLI ekle" seçilebilir.

- **Süresi dolan işçi onayından sonra iş sürdürülebilir, beta.2.3'te (252, 2026-12-08)**

  Süresi dolan bir işçi onayı Run'ı sürdürülebilir bir beklemeye alır; iş sürdürülünce yeni bir onay istenir. beta.2.2'de Run nedenini ve kapatma adımını gösterir. Bu karar 239'u daraltır.

- **245a: routed chat also gives up its shell and MCP tools (2026-12-08)**

  In a project with a worker path, the chat offers no tool that produces a change: write and edit tools, the shell and MCP tools are all removed. Reading, search, the scratch area and reading from the web stay. Today deckent cannot tell whether a shell command only reads, so the shell is removed too. This narrowing is recorded in the EN and TR known-limits. A closed sandbox shell that discards what it writes is a candidate for beta.2.3.

- **245b: routed chat keeps its MCP server and setting proposals (2026-12-09; an exception to 245a)**

  In a project with a worker path, the chat still offers `propose_mcp_server` and `propose_setting`. Each opens its own person card and has its own audit record, and neither applies anything without the person's approval. The MCP tools themselves stay removed (245a), so a routed turn does not start, trust-check or discover any MCP server.

- **246a: the slot is freed through cancel plus a termination proof (2026-12-08; changes S6R-3)**

  The stored worker identity is widened to the process form the domain already carries (pid, start-time identity). The engine schema and the adapter change and get a version bump.
  - When the person cancels a Run whose outcome is unknown, the slot is freed only after a machine proof that the process tree has ended in its isolation.
  - The proof follows decision 238: the recorded pid is the realm's namespace init or launcher, and it is gone together with its start-time identity. The process group is only an extra check.
  - The freeing step is authorised separately from `run.cancel`, against `attempt.reconcile` and `attempt.release`. A principal without those permissions (MCP, AI) only cancels; the slot stays held.
  - The S6R-3 rule "only the safety system writes the fence; no manual release" is relaxed only for a machine proof that no caller can supply.
  - With no proof, nothing is freed. The outcome stays "unknown", it is shown to the person, and nothing is retried.

<a id="owner-kararlari-2026-12-10"></a>
## Owner kararları — 2026-12-10: Masaüstü ve kurumsal kapsam, rakip fikirleri

Source: the Desktop and Enterprise package draft (v2), which passed a clean-context law audit; the owner chose every recommended option. 257 comes from the competitor analysis session the same day.

- **253: the first Desktop platforms are Linux and Windows (2026-12-10)**

  Desktop ships first for Linux and for Windows, where deckent runs inside WSL and the app guides the person through the WSL install. macOS follows once its test environment exists (planned around 2027-05).

- **254: Solo approval proof follows the person's chosen verification level (2026-12-10)**

  The 2026-11-10 direction applies: the person chooses the verification level. The lead drafts the north star amendment in S0 and the owner approves it; Desktop approvals (S2) start only after that amendment has landed. At the unverified Solo level, a program running under the same OS user cannot be told apart from the person; this gap goes into the EN and TR known-limits.

- **255: the shared company installation is designed in beta.2.3 and built in beta.2.4 (2026-12-10)**

  This covers P3b together with 247 (one worker count per login across projects). Core gives access on the same machine only; remote access, SSO and roles belong to the separately distributed Enterprise package. Superseded in part by 271 and [275](#owner-kararlari-2026-12-11-katmanlama) (2026-12-11).

- **256: beta.2.3 order; Desktop S0–S6 replaces the 17 roadmap slices (2026-12-10)**

  Promised work comes first: parallel workers per login (P1), the scale walk (P2), one-step CLI delivery (248) and resuming after an expired worker approval (252). Desktop runs in parallel in one separate lane, in the order S0 preparation, S1 observation and chat, S2 approvals in the app, S3 install and update with Windows/WSL, S4 shared installation in Core, S5 local web gate, S6 Enterprise package. Every step is accepted by a BeUser walk on the assembled release. Superseded in part by [275](#owner-kararlari-2026-12-11-katmanlama) (2026-12-11): S4 and S6.
  - Roadmap slice 3 (event-based live stream) moves into S1; slice 4 is split between S1 and S3; slice 16 (agent, fleet and library screens) becomes in-chat panels after S6; slice 17 (scale 8→16→32) is replaced by P2 (decision 240); slice 11 (approval volume) stays separate next to S2.
  - Slices 1, 2 and 13 (scorecard, pool counter, cost per agent) are deferred, and the counter part of slice 2 overlaps 247 and S4; slices 5–10, 12, 14 and 15 are deferred to the agent-organization work (P4, P5).
  - The M3 and M4 dates move; new dates are set after the first Desktop measurement.

- **257: competitor code is never copied (2026-12-10)**

  Code from other projects, MIT and Apache-2.0 licensed code included, is never copied into deckent. Only ideas and methods are taken, with priority on the places where deckent is stuck. Adding another project's package as a dependency is a separate owner decision. The ideas kept for reference are listed in [reference ideas](../plan/archive-reference-ideas.md).

<a id="owner-kararlari-2026-12-10-isci-kontrolu"></a>
## Owner kararları — 2026-12-10: doğrulanamayan işçi kontrolü

Source: final walk B8 (real Codex, assembly bc66340a8). Two worker tasks were rejected with a correct retained patch, because the worker reported its own acceptance check as `unknown`.

- **266: beta.2.2 keeps D5a; beta.2.3 adds a person-only decision path (2026-12-10)**

  In beta.2.2 a worker check reported as `unknown` still rejects the task (D5a is unchanged). The release fixes the root cause and the wording and declares the limit:
  - The worker instructions say what the retained patch contains: every change against the base commit, untracked files and deletions included, and how to read it.
  - The rejection line says "did not pass" only for a failed check; an unknown check reads as one the worker could not confirm, and a check not run as one it did not run.
  - A known-limits row names the case, with closing the Run and asking again as the person's next step.

  The first item of beta.2.3 is a conditional rule for this case:
  - Only a person can accept the task, never the AI or an automatic path.
  - The host's own evidence (the retained patch) is shown before the accept, and the accept is bound to that attempt and revision.
  - The task gets its own typed reason, `worker-check-unknown`.
  - A failed or not-run check keeps precedence and still rejects.
  - Nothing is retried automatically.
  - For non-code work, the adapter's receipt is the evidence shown.

<a id="owner-kararlari-2026-12-10-dosya-eki"></a>
## Owner kararları — 2026-12-10: sohbetteki @dosya eki

Source: Astra 4023, 4025 and 4027. Astra 4023 found that a suggested `/do` line can carry the start of a file attached with `@` (P2-1) and that a path-led first task was cut to its slash command (P2-2). The typed field tried for P2-1 changed the pushed `chatTurn` wire (4025), and the separate attachment message that replaced it left two new P2s (4027).

- **267: beta.2.2 keeps the @file message shape and ships the P2-2 fix; beta.2.3 adds a real attachment marker (2026-12-10)**

  beta.2.2 ships the @file message shape of 166732eee with only the P2-2 fix:
  - The first task's chat line stays one whole chat turn, even when it starts with a path; it no longer meets the opening gate or the window as a slash command.
  - The typed field and the separate attachment message are backed out; the `chatTurn` wire is unchanged.
  - 4023 P2-1 is a known limit: when a chat request names a file with `@` and the turn ends without a plan, the suggested `/do` line can include the start of the attached file's text. The person sees the line before sending it, and any plan still needs their approval.

  beta.2.3 gets a real attachment marker:
  - The terminal's history and session store mark attachment messages, so `/do` names only the typed line.
  - The streamless window keeps the attachment and its line together.
  - Lead's technical acceptance criterion (Astra 4029): for a text-only CLI, the attached file content goes in the request's context section and only the person's typed line goes in its current-request section ("The person's new message"), on the first turn and on later turns.

<a id="owner-kararlari-2026-12-11-katmanlama"></a>
## Owner kararları — 2026-12-11: Core, Team ve Enterprise katmanları

Source: the Core / Team / Enterprise layering analysis (v5), which passed a clean-context law audit, and the owner's answers to its ten questions K1–K10 the same day (lead's external proof `proof/LAYERING-AUDIT-2026-12-11/`). The owner approved the core-memory law 10 addition and the north star text word for word and ordered the AGENTS.md first paragraph change. Planned, not built: the Team and Enterprise packages, the license check, the trial request and the new extension seams. The Hub server (278) and the profile rows (276) ship in Core today.

- **268: Desktop code lives in deckent-next, as part of Core (2026-12-11)**

  The Desktop app is part of free Core and will be developed in this repository, on Tauri 2 + React (owner 2026-11-08); no Desktop code exists here yet. This replaces the ORG-Q5 answer and roadmap entries "separate `deckent-desktop` repository, separate installer program" for where the code lives. How the app is packaged and installed is not decided here.

- **269: the north star amendment for 254 is approved and landed (2026-12-11)**

  The owner approved the north star text for decision 254 (with one person and no organization policy, the person chooses the verification level); it landed in PR #237 (text commit `cdae7f121`, merge `4028e304b`).

- **270: delivery model — paid packages are closed, separate and passive without a key (2026-12-11)**

  Team and Enterprise are paid. Their code is written in a separate private repository from its first line. Each is shipped as a compiled, closed package that anyone can download; it stays passive without a key and is enabled by a Verhex license key. deckent-next stays the public Core repository under Apache-2.0, and Core is free.
  - Planned license file: signed by Verhex (Ed25519), naming customer, tier, feature lines (add-on packages included), person or installation limit and dates. Only the paid package verifies it, without a network; air-gapped installations use the same file. Core never checks a license and never counts people.
  - The paid package runs inside the Core process, so a signed module manifest (refused today) is a prerequisite.
  - Not in this decision: the commercial license (EULA) text, including a clause that forbids bypassing or changing the key check. It is an owner and lawyer task and comes before the paid package skeleton.

- **271: a second person on the same machine and four-eyes stay in Core (2026-12-11)**

  In free Core: a second OS user on the same machine reaches the same service; four-eyes and separation of duties work with two real people; sign-in, secrets and pool share are separated per person; the shared-installation mechanisms of P3b (ledger across people, sign-in by Run owner) are Core. Writing and revoking a minimal role or approver binding for the second person, and revoking the founder's binding with last-admin protection, happen through the Core CLI over `policy.administer@1` (today only I2 writes bindings).
  - Team sells the management surfaces: person directory, role editing, bulk and profile-based distribution (the I2 surface), per-person quota management and handover screens.
  - Today the local service refuses another OS user. These Core mechanisms are Core cards in the 255 schedule (design beta.2.3, build beta.2.4); the Team package depends on them.

- **272: what counts as organization policy (2026-12-11)**

  Organization policy is policy data that binds a person other than its author, comes from an administrator role assigned to another person, or comes from a central or signed source.
  - Not organization policy: the rules a person writes for their own installation, the permissions they give their own AI actors (MCP clients, workers), roles bound to themselves, a policy package they signed and imported into their own installation, and the first-run template.
  - With one person, the 254 branch works as written. Organization policy begins when a second person is bound or central policy arrives; Core enforces it and the paid packages manage it.

- **273: when a license ends, security continues and paid management freezes (2026-12-11)**

  After a warning and a grace period, per feature:
  - Team management surfaces become read-only; written roles and policy keep applying in Core. Revoking a binding, closing a departing person's access and removing the founder stay open in the Core CLI.
  - SSO: existing people keep signing in; new connections and configuration close.
  - SIEM export and audit keep running.
  - Phone witness: approvals with existing devices continue; no new device is added.
  - ERP adapters: running effects settle and reconcile, reconciliation and compensation stay open for uncertain effects; no new operation starts.
  - Legal hold: existing holds continue, also after the package is removed; no new hold opens.
  - A paid adapter cannot be removed while its effects are unreconciled; the refusal shows why.
  - Running Runs are not stopped and no data is deleted. Core never narrows a security control because a license ended. Core does not interpret the license; it stores the paid package's license events as ordinary package audit events.

- **274: locked features are visible and a person can request a trial (2026-12-11)**

  Paid capabilities appear in Core as visible and locked, and the person can request a trial from Verhex. The list of paid capabilities is not embedded in Core code: it comes from a versioned registry or the installed paid package, so a price or tier change needs no Core release; Core carries only a generic "this feature comes with a package" text. Trial length and form are designed in the paid package skeleton card (proposal: a time-limited license file).

- **275: earlier decisions changed by this layering (2026-12-11)**

  The law 10 addition, the north star text and the AGENTS.md first paragraph land with this record. Superseded decisions, old → new:
  - Law 10: the commercial layer is Enterprise only → paid layers are Team and Enterprise; Core is free and includes the Desktop app; only the paid packages verify a license. Law 10's Apache-2.0 line, its separate-distribution line and its ERP line are unchanged (270, 277).
  - North star (Solo, team… deployment bullet): "Secure Core stands alone; proprietary Enterprise stays separately distributed" → "Secure Core stands alone and is free; Team and Enterprise are paid, separately distributed packages that extend Core through its public extension points".
  - MG3: tiers core/enterprise/custom, one whole package, no per-tier version → one open Core package; Team and Enterprise are separate packages with their own version bound to a supported Core range; custom is the customer's own package.
  - ORG-Q5 and roadmap Desktop entries: one npm package, Desktop a separate program in a separate `deckent-desktop` repository → Desktop code in deckent-next, Core (268).
  - ORG-Q3: small team in Core → kept in part: same-machine access, four-eyes and the P3b mechanisms are Core; directory, role editing and the I2 bulk and profile surface are Team; the team and enterprise profiles move to the paid packages (271, 276).
  - 2026-09-22 governance (2): solo/team/enterprise permission profiles in Core → the profile mechanism is Core; the team and enterprise profile rows are paid (276).
  - 2026-09-22 governance (4) and rate limits: company-scoped retention, legal hold and rate limits in Core → the retention planner and the rate-limit mechanism are Core; legal hold and per-company management are Enterprise.
  - 2026-09-22 channel gateway: platform channel adapters in the `base` tier → the gateway port and personal channels (such as Telegram) are Core; enterprise channels (Slack and Teams approval channels) are Enterprise.
  - 255: same-machine access in Core; remote access, SSO and roles in Enterprise → same-machine access and writing and revoking a minimal role or approver binding stay Core (the "roles in Enterprise" part is reversed); the role and directory management surface is Team; remote access and SSO stay Enterprise.
  - 256 Desktop S4 and S6: S4 shared installation in Core, S6 Enterprise package → S4 splits (access in Core, management screens in Team); S6 becomes "paid packages".
  - Policy module P2/P3 with Q3 and Q6 (2026-10-13), all in Core → P2 splits (UID separation and revoking the founder's binding in Core; directory and handover surfaces in Team); P3 role editing is Team; P4 signed policy package export and import stays Core (Q3, OG7).
  - B2 separate sandbox UID: off by default in Core, Enterprise can enable it → a Core mechanism, off by default, which the person can turn on; organization policy can make it mandatory. The security floor is never paid.
  - Module manifest tier list: core/base/enterprise/custom/user → core/team/enterprise/custom, with a schema version bump.
  - `arch.json` in-repository composition/enterprise budget → removed.
  - ARCHITECTURE "Development is in deckent-next. Public deckent receives only the completed Core distribution" → deckent-next is the public Core repository; paid sources live in a separate private repository.

  The manifest tier list and the `arch.json` budget are code; they change later as F1 cards, and until then the code keeps the old values. Unchanged: Core under Apache-2.0; the security floor and UID separation; existing Core capabilities and the v13 observation defaults; no MVP ceiling for one person; the north star's single-person and same-foundations sentence; no published capability leaves Core without a migration and a release note.

- **276: team and enterprise permission profiles move to the paid packages (2026-12-11)**

  `core:team` and `core:enterprise` move to the paid packages; `core:custom` stays in Core. Both rows still ship in Core today.
  - Migration: for one transition release Core still reads the old ids and shows a typed warning. A configuration naming them is not refused after that either, so the installation always opens; written roles and policy keep applying, and only the profile template is no longer used for new assignments. The paid package brings `team:` and `enterprise:` ids and a mapping. A release note is written.
  - I2 (`deckent identity distribute`): the binding write and revoke core stays in the Core CLI; the bulk and profile-based distribution command keeps working in Core for one transition release with a typed warning pointing to Team, then moves to Team.
  - Loss accepted: a free user cannot pick the Team or Enterprise profile template in a new installation; roles already set up are not lost.

- **277: ERP adapters belong to Enterprise (2026-12-11)**

  The ERP adapter family (IFS, SAP, Oracle, Microsoft, Uyumsoft, Logo) stays in Enterprise, as law 10 already says. Separate per-ERP add-on packages were not chosen. Core keeps the generic operation gate, effect contract and generic HTTP target.

- **278: the Hub server stays open (2026-12-11)**

  The Hub server stays in open Core as a self-hosted tool; it is not split into a Verhex service package.

- **279: hold on Team- and Enterprise-shaped code until these records land (2026-12-11)**

  No new Team- or Enterprise-shaped code (paid profile rows, paid features) enters `src/`. The 255 shared installation design and the 247 per-login worker count, which is designed with it, start after these records land. Desktop S1 and the other beta.2.3 work (266, 248, 252, 267) continue.
  - Planned mechanism: an F1 card adds a `lint-arch` rule. Acceptance: a new team or enterprise profile row or paid feature code under `src/` is refused; today's leftovers sit in an allow list that can only shrink; the allowed schema values (such as the manifest tier names) stay accepted. Until that card lands, the hold is a review rule and no machine check enforces it.
  - Not in this decision: the private repository's name, prices and the paid package release schedule.

<a id="owner-kararlari-2026-12-14-masaustu-tasarim"></a>
## Owner kararları — 2026-12-14: Masaüstü tasarımı ve S1 kararları

Source: the Desktop design phase (information architecture, 170 screen states, design system and clickable prototype), which passed a clean-context law audit and two independent reviews (design and accessibility), and the S1 implementation card draft, whose questions were corrected by a second law audit. The owner chose every recommended option. Planned, not built: everything below except the prototype, which lives in the lead's external proof folder.

- **280: Desktop is designed in full before more screens are built (2026-12-14)**

  Desktop serves one person, teams and the largest companies with the same product, so its design is planned up front instead of fixed later. The order is: information architecture and states, design system and a clickable prototype for S1–S2 with the skeleton of S3–S6, independent design and accessibility review, owner test, then the S1 card is rewritten from the approved prototype. Reviews of the design stay independent of its author.

- **281: Desktop navigation and scope (2026-12-14)**

  - The sidebar keeps two permanent entries next to chat: Attention (what waits for the person, with a count) and Runs (background work).
  - The scope picker can show an optional level between company and project, named "unit" (for example a factory, branch or department); it stays hidden until used and is not the paid Team package.
  - A large table, policy editor or multi-step admin screen opens as a full page that replaces the main view, with a breadcrumb and Back.
  - Paid Team and Enterprise features that are not installed appear only under Settings › Packages and in the command palette, never as locked rows on daily screens.

- **282: real causes reach Desktop and Terminal in S1 through protocol v34 (2026-12-14)**

  One protocol v34 package carries a typed, closed worker stop reason, the stall warning threshold frozen with the Run, a provider-independent closed turn diagnosis and the cancellation delivery and pool place summary, each from one producer over the existing typed sources. Unknown values show as unknown. In S1 Desktop also sends a message into a running turn (steer, which the service already supports), shows a broken worker seal with its cause and `deckent doctor`, and shows one `/do` line when the model proposes no work plan. Cost: S1 grows by about two to three days.

- **283: S2 direction — Desktop approves its own turn (2026-12-14)**

  When Desktop started a turn, a turn-bound card that needs a strong approval is decided in Desktop. The one-use authority stays in the app's trusted side and never reaches the page, and the record states the decision's real verification level. This is a direction only: the security review must first show that neither the page nor another program under the same OS user can trigger the decision, after decision 254 and its prerequisites, a walk that proves the decision stays in the same Desktop process, and a versioned change of the architecture rule that a Desktop label produces no witness. Until then such cards are decided in the terminal.

- **284: one window in S1–S2; OS notifications and the embedded terminal in S3 (2026-12-14)**

  S1 and S2 run in one window with in-app notifications. OS notifications and opening the app from a link come in S3 with an owner-approved dependency. An embedded terminal panel comes in S3 after a security review of whether it counts as the person's own terminal.

- **285: Desktop reads an operation's result, read-only, through a new masked path (2026-12-14)**

  Desktop shows an operation's result detail (for example in an ERP) read-only, under the same authority checks as the terminal. Today's read path returns the raw command input and can create a key on first use, so a new read path is built that writes nothing and masks inputs; if masking or the write-free read cannot be shown, the item stops and returns to the owner. The generic effect contract records only the outcome today, not a business result such as how many invoices matched; a separate card adds a typed, masked, versioned result summary to the generic operation contract, with no ERP-specific field in Core, and the S1 part that shows business results closes on that card. That card's cost is measured and brought to the owner before it starts.

- **286: protocol v34 keeps the existing version window rule (2026-12-14)**

  As with every bump, the older version in the [34,33] window is lifecycle-only: an older client sees and stops the newer service and is asked to upgrade for everything else. No compatibility layer is built. No published release carries v33; only development installations from main are affected.

- **287: code changes in S1 Desktop show the worker's claim and the terminal command (2026-12-14)**

  The changed files list is labelled as the worker's claim, next to the fact that the patch was retained and a copyable `deckent task patch-preview` command. The line-by-line diff is read in the terminal in S1.

- **288: budgets are measured before the S1 code starts (2026-12-14)**

  The test count and two core units are full (`engine/core/runs` and `engine/core/agent-turn`). Before the S1 code starts the lead measures the real need and brings one proposal: a named increase with its reason, or a split of a unit along a responsibility seam. Code starts after the owner's approval.

- **289: the two full core units are split along responsibility seams (2026-12-14)**

  The cancellation delivery contract (its port and pure transitions) moves from `engine/core/runs` into its own unit, and the inline reasoning parser moves from `engine/core/agent-turn` into its own unit. Behaviour does not change; the unit line limit stays 2,200 and the test count stays 9,600, so S1 adds example rows to existing tests and no new test declarations. A split was chosen over raising the shared limit to keep every unit small; the remaining room in both units is narrow, so an overrun comes back to the owner.

- **290: the operation result summary card follows the first S1 part (2026-12-14)**

  The separate card for a generic result summary starts after the first S1 part closes, and the S1 part that shows business results closes with it. The visible Desktop work (design system, shell, chat and lists) starts at once on today's protocol, while the protocol v34 work runs in parallel after the split.

- **291: "write-free" in the operation result read means durable ledger content never changes (2026-12-14)**

  The masked operation result read (285) runs over a separate, persistent read-only SQLite connection inside the service, independent of the writer, so the engine itself refuses a write. The ledger, its WAL frames, keys and directories never change; only SQLite's transient reader marks and lock slots in the `-shm` index may change, as every WAL reader's do. The earlier byte-level reading, which required an image copy and a child process per read, made reads fail under a busy writer and grew memory with ledger size. Reading through the writer's own connection is ruled out because an open transaction could expose uncommitted data. A ledger the service does not hold open is read read-only without creating side files.

- **292: v34 raises the ledger version for the new worker failure code (2026-12-14)**

  v34 adds the worker failure code to the dispatch record, which an older binary cannot parse. The ledger version is raised so an older binary refuses the ledger with a typed version error instead of showing sound runs as corrupt. Rollback stays a restore of the pre-switch ledger backup, which loses records written after the switch and leaves external effects for reconciliation; today only development installations from main are affected.

- **293: the monitor's attention read becomes one scoped, paged service read in v34 (2026-12-14)**

  Desktop receives only the newest runs in its subscription snapshot and has no cursor for older run identities, so an older blocked or uncertain run never reaches Attention; `deckent run list` and `/runs` also read runs one by one. The monitor reader already classifies run states and orders open runs first. Its derivation is exposed as one scoped, paged runtime-service read added to v34, raising the Desktop allow list from 18 to 19 operations; Desktop uses it for Attention and Runs, and the terminal can move to it, so no further classifier is written. Totals are for the caller's own readable scope; aggregation across scopes is not Core. A ledger index needed for terminal attention states joins the ledger version raise of 292. The cost is an estimate and is reported back if a budget is exceeded.

<a id="owner-kararlari-2026-12-19"></a>
## Owner kararları — 2026-12-18/19: beta.2.3 order, installation cards and merge evidence

Source: the K05 review rounds (Astra 4202–4204, 4213), the Desktop S1a BeUser walk D8 on main `5b0602a61` (lead's external proof `proof/DESKTOP-ENT/beuser/`) and the Desktop fix lane audit (L13). The owner answered each question with the recommended option.

- **294: a person-facing surface merges with a card coverage table, after its walk (2026-12-19)**

  #263 merged on an independent PASS of its last delta and green hosted CI, yet three S1a card steps (Run cancellation, the pending delivery view and the copyable `patch-preview` command) were never written; only the D8 walk found them. A delta review and CI cannot see a feature that was never written.
  - A pull request that adds or changes a person- or company-facing surface asks for merge with a table: each card step, the code that serves it and its walk verdict on that exact head (GREEN, FRICTION, RED or UNWALKED). An unwalked step is stated, not implied.
  - The BeUser walk (`deckent-beuser`) runs on that head before the merge request, not after it.
  - The card auditor's Contract axis covers every card step for such a surface, not only the delta since the last PASS.

- **295: beta.2.3 order — 267, then Desktop D1b, then copyable-command quoting (2026-12-19)**

  Desktop S1a acceptance keeps chat text only in the open window. To give Desktop shared chat history soon, the 267 attachment marker comes next in the beta.2.3 lane and Desktop D1b (the service-side session store) follows it in the Desktop lane, right after the D8 walk. P1, P2, 248, 252 and D6 move back by these cards.
  - Right after 267 a separate card makes every copyable terminal command quote the values it embeds through one helper. The L13 audit found 62 of 87 call sites unquoted; ids may contain spaces, `;`, `$(` and quotes. Desktop was fixed in its own lane.

- **296: an interrupted first installation completes its final steps (2026-12-18/19)**

  - K05 merged with a known-limits line for a first installation interrupted between its two identities; a separate card makes the resumed installation register itself. Origin must be proven for this transaction; an older installation never registers automatically (ONCE D2).
  - The committed installation record carries its pending final steps (secret-store default, shared-installation registration) as separate step states; a replayed run completes each pending step once after checking its effect. A step that needs the person's witness is reported as attempted, not registered.
  - Running `init` again after a restore refuses with `INSTALLATION_FILE_UNSAFE` today; a separate beta.2.3 card handles it, and known limits say so until then.
  - The adapters line budget is 48400 (was 48000) for the Desktop and K05 merge.

- **297: no `/do` offer after an unreachable provider (2026-12-19)**

  The D8 re-walk showed that a turn ending on "the provider could not be reached, nothing was sent" also offered `/do`, which plans with the same saved model and would most likely fail the same way. The connection diagnosis already names its own next step.
  - Only for that fresh unreachable-provider diagnosis (`OPENAI_CHAT_UNREACHABLE`) the routed-turn `/do` line is not shown. Every other turn ending with an error keeps the 245 / F-R1 offer; the separate trigger for a model that ends without a tool call is unchanged.

- **298: chat sessions with attachments use session format v2 (2026-12-19)**

  With the 267 attachment marker a session that holds a marked attachment is stored as v2; sessions without attachments stay v1 and every v1 file is still read.
  - Going back to beta.2.2 hides v2 sessions from its list; the files are not deleted and reappear after upgrading again. Keeping the marker in a separate side file was not chosen.

- **299: the Desktop Runs list row catches up with the Run detail in a separate card (2026-12-19)**

  The D8-R2 walk saw a list row read "Unknown" while the open detail said "Running", and the row never says "delivery pending" because the list data carries no delivery state. The fix lane made the row take its label from a loaded detail of the same or a newer revision; that is a mitigation.
  - The root cause is in the monitor derivation, which counts two short start-up gaps (attempt not yet reserved, worker started but not yet observed) as unknown. A separate beta.2.3 card gives a started but not yet observed worker a short grace period read from configuration and carries delivery state to the list row; Terminal `/runs` and `/monitor` change with it.
  - Desktop S1a acceptance stays open until that card is walked.

- **300: a silent worker shows on Desktop without another change (2026-12-19)**

  Worker silence is not a ledger event, so the Desktop list and detail did not refresh when a worker stopped signalling. In the same fix pull request Desktop re-reads the open list and detail on the subscription heartbeat within a bounded interval; the ledger schema and protocol do not change.

- **301: the plan card shows a worker line only with an agent seal (2026-12-19)**

  Without an S8 agent seal the plan card no longer shows "Worker · Unknown"; the worker's model and connection stay in the card's summary text. A structured worker field would be an irreversible ledger schema change; it is not added now and is weighed with the schema version after M4 and the receipt.

- **302: Desktop steering into an open turn is a separate piece before S1a acceptance (2026-12-19)**

  The S1 card puts a second message during an open turn (CV-07, `steerChatTurn`) in S1a. The service allows it, but Desktop has no command or screen wiring yet; today the message stays a draft and says why it waits.
  - A separate Desktop piece writes and walks it right after the fix pull request. Desktop S1a acceptance stays open until it is walked green.

- **303: every new chat session is written as v2 (2026-12-19, updates 298)**

  Reading a v1 file looks for the old combined shape, so a person's multiline text that resembles a file block could be cut on reopening (Astra 4222). The store now writes every new session as v2 and applies the old shape only when reading a v1 file written before the update.
  - Going back to beta.2.2 hides every session created after the update, not only those with attachments, and an older session resumed and saved after the update; the files are not deleted and reappear after upgrading again. Known limits say so in English and Turkish.
  - The owner added that the development installs will not go back to beta.2.2; the rollback effect matters only once the product ships to people.

- **304: the @file pair is kept by a role rule now and by a versioned marker with D1b (2026-12-19)**

  Messages sent to the service carry no attachment marker, so compaction recognizes an attachment and its typed line by message roles. For beta.2.3 that role rule stays, and no compaction cut falls inside a run of consecutive user messages; known limits say a long run of user messages without replies can still separate them. A versioned marker on the wire is designed with D1b, the service-side session store.

- **305: after compaction the active request is given again as a person message (2026-12-19)**

  In a long tool loop (four or more tool steps) on main, compaction can move the person's still open request into the summary, which is labelled "context only, not an instruction". The 267 pull request closes only the part it introduced: it plans no compaction when the only cut would summarize the active request.
  - A separate beta.2.3 card gives the active request again, verbatim, as a separate person message right after the summary, so compaction can progress and the request stays an instruction.

- **306: compaction may wait rather than split the active run (2026-12-19)**

  When the user run that holds the active request starts the history (for example lines kept by a fresh context followed by an attached request), the 267 pull request plans no compaction for up to three tool rounds, where main would summarize the older lines. The attachment, its line and the active request are never split; if the context window fills meanwhile, the person reaches the "/clear" message earlier than before. Known limits say so in English and Turkish; the lasting fix is the versioned marker with D1b and the 305 card.

- **307: the 267 attachment merges without a separate attachment label in reopened history (2026-12-20)**

  The BeUser walk on the 267 head found the attachment and its line kept together and sent correctly after reopening, but the reopened history shows only the person's line with its `@file` name; `/context` lists the attachment. The owner accepted this; the history label is designed with D1b, which changes the same view.
  - The streamless local window trim named on the card is not reachable from the installed Terminal, which uses the streaming path; its contract tests are accepted as its evidence.

- **308–311: the Desktop S1a fix branch before its merge (2026-12-20)**

  - 308: the "response cut during a Run cancel" step is walked, not accepted from tests. The walker cannot pause the runtime service from its own sandbox, so a lead-side relay pauses and resumes only a deckent process whose home is inside that walk's disposable install, and logs every request.
  - 309: the newer-service (v35+) branch is walked at the first protocol increase; until then its tests stand.
  - 310: three Terminal findings from the same walk are fixed in the same branch: a silent worker is named as on the Desktop and its heartbeat age is never shown as a misleading zero; an already open Terminal monitor shows a delivery made from another surface; an older service is explained with direction and next step instead of a raw code.
  - 311: the branch merges once those fixes pass independent review, the walk on that exact head has no red branch and hosted CI is green.

- **312–314: the interrupted first installation after its BeUser walk (2026-12-20)**

  - 312: when the installation stops after its commit, running the same guided `deckent init` again completes the pending final steps once and says it resumed; this is fixed in the same branch, not only in `init policy --apply`.
  - 313: when registration needs a terminal witness, the installation summary and the policy command say the installation was not registered and give the one-step command, in English and Turkish.
  - 314: the manual registration card that registers an installation identity of unproven origin without showing it or warning is an existing gap; it becomes a separate beta.2.3 card.

- **315: no fixed limit on parallel code lanes (2026-12-20)**

  The earlier rule of at most two code lanes at once (Desktop lane plus beta.2.3 lane) is removed. The lead runs as many author lanes as host memory allows; heavy test runs keep their own slot and memory bound, one full suite at a time.

- **316–319: faster lane method without dropping review, walk or CI (2026-12-20)**

  Two independent analyses of the lane timeline found that most time went to queued local full suites, review, walk and CI findings arriving in separate rounds, idle hours with no one advancing the chain, and one merge approval per card.

  - 316: author rounds run typecheck, lint and targeted tests in both modes, including the contracts and consumers the change touches; the full suite runs on hosted CI for every pushed head. The local full suite runs once, on the final head that goes to the merge request.
  - 317: cards of one journey are grouped into packages of three to four. Every card still carries its coverage table, BeUser walk, independent PASS and green hosted CI on its exact head; the owner gives one merge approval per package.
  - 318: an unattended chain may advance a lane: after the author finishes it pushes only to that card's own branch, verifies the push and starts the independent review and the walk. At most one unattended revision round runs before the lead or the owner looks again. Pushes to main, merges and live or N1 switches still need the owner each time.
  - 319: two concurrent full suites are tried only as a measured experiment: per-job peak memory from single runs first, then the same two candidates single and paired three times each; any new failure, memory pressure or less than 25 % total time gain returns to one suite at a time.

- **320–326: decisions for the remaining beta.2.3 cards (2026-12-20)**

  The owner reviewed each option separately and chose the recommended one every time.

  - 320 (single-file configuration, D/209): the shared installation file grants no new persistent package consent; a single-task approval still works. An earlier consent can be revoked safely by a person who holds both the existing revoke right and installation write authority; otherwise the refusal says why and names the installation administrator.
  - 321 (three new records on downgrade, 231): beta.2.3 recognises a private secret-store choice made by beta.2.4 and asks for the newer release instead of falling back to the old store; an automation's permission to keep the installation identity across a move holds only for one target chosen in advance, a folder copy carries no permission; only a person can start giving a copy a new installation identity.
  - 322 (person-reserved decisions, 15 open items): when the service cannot prove the connecting process is still the same process, only person-reserved steps stop, observation and ordinary work continue with a reconnect path; a lost decision response that is requested again gets no success answer when today's authority conditions no longer hold, with a "review the history" path; a second "this session" answer that races the card closing shows the session permission still provable, and "could not be verified" otherwise.
  - 323 (holding and resuming work while its target or authority changes): operations that use the same record queue behind each other; new locks wait at most two seconds in total per command, and the command stops without writing when the time runs out, with no automatic retry; settings are locked before permissions; the seven listed waiting and refusal effects are accepted.
  - 324 (subscription trust record, 188): the trust record lives on the machine outside the installation copy and its backups; it holds only the last valid state and the pending change, never passwords or session data; every path that opens the shared encrypted file uses the same check, so without proof the whole file stays closed, which can also stop other keys, chat, settings and backups (shown before the release); recovery of a connection that cannot be opened targets beta.2.4.
  - 325 (D6 worker operation tool): the 2026-12-12 answers and the lead's reading of 4a are recorded here and D6 is added to the plan, for one owner confirmation of the text; the administrator-and-member walk branch moves to the shared installation walk (255) and is named in known limits; after a crash, an operation task whose external effect the lost attempt completed goes to the person, who sees that attempt's receipt and accepts or refuses (an extension of the 266 person-decision path).
  - 326: the `/resume` list shows a summarised conversation by the engine's internal header instead of the person's request (English also in the Turkish interface), and a reopened conversation folds the earlier summary into the next one as a person message; both pre-date 305 and become a separate beta.2.3 card; #271 does not wait for it.
  - 325, supporting record (answers of 2026-12-12, reading confirmed by the owner on 2026-12-20): the owner accepted the S1 dependencies, a walk built into S1 followed by the release gate, and Linux for S1 with Windows/WSL in S3. Autonomy follows explicit rules and permissions: a worker performs only a catalog operation named in its approved task criteria; a write proceeds without another card when the catalog definition and effective policy permit it within the person's selection; a requirement for approval opens a card before execution; Core always requires approval for an irreversible operation; a denial stops execution and no permission mode broadens the rule. Each Run and Attempt gets a distinct worker principal with a versioned identity contract; D6 grants no operation permission to the shared `<host>/mcp` identity and no other AI client or attempt may use the worker's rule or claim its evidence; existing permissions stay visible. The operation evaluator and work class are included by default; when connecting the first target the person chooses in one setup card which operations may run without asking again. The planner's view of the operation catalog is part of D6 with a versioned planner context. The order 266 → P1 → P2 → 248 → 252 → D6 holds (295 still applies). The S1 ERP persona may use the terminal for person-only steps, counted and reported; the walk without a terminal is an S2 gate. The adapter receipt for the non-code decision under 266 is part of D6, and D6 slipping out of beta.2.3 returns to the owner. A stand-in worker and a walk demonstrate the 266 path. A green Linux P1 coding and chat journey marks interim S1a acceptance; S1 closes only when S1a and the Linux S1b ERP journey with D5 and D6 are green. An uncertain external effect stays unresolved and cannot be accepted by a person; a completed effect from a lost attempt is never repeated or credited to another attempt.
  - The two documentation PRs (#254, #268) merge once hosted CI is green.

- **327–330: platform proof, steering after compaction and the subscription trust source (2026-12-20)**

  The owner chose the recommended option each time.

  - 327 (single-file configuration, D/209): the pinned-directory protection is proven on Linux/WSL; Windows and macOS are proven on GitHub's standard hosted runners through a one-off job on the card branch only. The required CI cells stay Ubuntu (2026-10-05), the job uses no larger runners and uploads no artifacts or caches so the public repository incurs no charge, and it is removed before merge. Card 20 follows D/209-1.
  - 328 (305, steering): when a person steers a running turn, the first request, its `@file` attachment and the steer all stay outside the summary, verbatim and once each. A first summary that does not shrink the conversation is fixed in the same change. Both land in #271 before it merges.
  - 329 (305, early steer): the early-steer attachment case is proven by its unit test and accepted without a person walk, because the window is a few hundred milliseconds; a steer sent before the turn is recorded must no longer become a separate message without notice.
  - 330 (188 trust source): the trust record lives in a private machine folder outside the installation copy and its data backups; when that folder cannot be shown to be outside the backup, the file stays closed. On upgrade the person adopts the existing store once as current, which opens its first record; a store that was already rolled back at that moment is not detected. Whole-machine image rollback remains undetectable.

- **331: Jev 1.16 migration and the AI tools research agenda (2026-12-21)**

  The development environment moves from Jev 1.14.0 to Jev 1.16.0 (the first long-term-support Jev model), scheduled so it does not collide with running lanes; decision thresholds stay unless a measured reason is recorded. TypeSafe WorkflowEvals, Microsoft TUI Test and Serena are priority research and trial candidates, and a second pool is recorded; none becomes a product dependency or architecture change before its results are reviewed. Plan: [AI tools research](../plan/ai-tools-research-2026-12-21.md).

- **332: pre-existing small walk friction goes to a collect card in the same release (2026-12-21)**

  A BeUser walk finding that already exists on main and is small friction (clarity or taste, no data risk) is listed in the merge question and moves to one friction collect card inside the same release; the PR merges without it. RED findings, security and consent defects, and regressions the PR introduces are still fixed in the same PR before merge. The release scope does not narrow.

- **333: project path in the move refusal waits for the beta.2.4 grant writer; #273 accepted with one unwalked branch (2026-12-21)**

  With a custom data root outside the project, the move refusal shows the data folder and asks the person to confirm the project folder, because the move grant records no project path. Showing the real project path moves to the beta.2.4 grant writer, which changes the grant format. The restored-folder card merged with the manual copy without journal plus `--keep` branch unwalked.

- **334: compaction request merged with four unwalked sub-steps and a counterless input trade-off (2026-12-21)**

  The summary cadence fix lowers summarizer calls (56 to 14 on a 60-read turn) and, on providers without usage counters, raises the main request input ceiling by about 28 percent; real cost is not yet measured. Unwalked and accepted: summary-only preview, plural tool results, eight steers on a long load, a counterless model.

- **335: the adoption verification dead end is a separate priority card (2026-12-21)**

  The #272 walk ended RED: the verification run shown by the product was always refused at adoption with `ADOPTION_VERIFICATION_MISMATCH`, because the run pins the worker execution profile while the check compared the registry profile fingerprint. The defect already existed on main. It goes to its own priority card in beta.2.3 and #272 merges without it.

- **336: setup shows the default verification input as a step (2026-12-21)**

  The `init` wizard shows the default verification input as a setup step with yes preselected, so a new installation needs no separate approval command. Existing installations use `deckent coding template --approve-verification`. Writing it silently was rejected, so that the person sees which verification runs.

- **337: the adoption target branch permission is a separate priority card (2026-12-22)**

  A default installation needs a manual adoption target permission (`git branch`, `config set execution.adoption.targets` and a restart) and the screen does not lead there. The gap already existed on main. It goes to its own priority card in beta.2.3 and #286 proceeds without it.

- **338: #289 may merge once its exact head is green (2026-12-22)**

  The test-only change raises the standing-grant CLI test limit from 60 to 120 seconds. It may merge once hosted CI is green on its exact head; the independent PASS is review channel entry 4444.

- **339: Claude Opus 5.6 and Sonnet 5.6 join the catalog (2026-12-22)**

  They take the same roles as their 5.5 versions: Opus as Brain, worker, recovery decision and memory evaluator; Sonnet as worker.

- **340: newly added current models become the default right away (2026-12-22)**

  Opus 5.6 and Sonnet 5.6 go before 5.5 in the work-class candidates and the recommended activations; 5.5 stays as the next candidate. Pinned models do not change. Upgrading an installed CLI or worker image stays a separately approved step.

- **341: the MCP SDK moves to 2.6.0 instead of extending the fast-uri risk (2026-12-22)**

  The MCP SDK client and server go from 2.4.0 to 2.6.0 in their own beta.2.3 card; the expired `fast-uri` accepted risk is not extended. The risk record is removed once the installed tree proves `fast-uri` 3.1.9. Merge approval stays separate.

- **342: vite 8.3.8 and the packed type check fix (2026-12-22)**

  PR #293 moves vite from 8.3.5 to 8.3.8 (GHSA-p4f5-76q4-ffq7) and fixes the packed type check; it merges once review passes and CI is green.

- **343: the MCP SDK 2.6.0 change may merge (2026-12-22)**

  PR #291 merged on this approval.

- **344: the recorded worker CLI version follows a CLI update (2026-12-22)**

  A beta.2.3 card makes the recorded version follow a CLI update and shows why a newer default model was skipped.

- **345: a freer and faster way of working for general work (2026-12-22)**

  After the work in hand is wrapped up this is the next priority. The earlier method is archived with a way back.

- **346: the full BeUser walk moves to the release switch (2026-12-22)**

  One end-to-end walk runs on the assembled release before live. Every PR keeps its independent review and green CI; only a PR that can lose data or break install or upgrade gets a short walk of that path before merge. A blocking, data-loss or security finding stops the live switch; small friction goes to the next release. This changes the per-card walk in 317.

- **347: agents use Jev and current tools on their own (2026-12-22)**

  Agents may consult Jev, current documentation, the web and read-only subagents when a decision or an analysis needs it. The tools advise; they never replace review, tests or owner approval.

- **348: package, tier and test-count budgets only warn (2026-12-22)**

  Layer, dependency, security, file, unit and total source checks stay blocking.

- **349: #295, #288 and #292 may merge on their final heads (2026-12-22)**

  Independent review and CI must pass on the final heads; #288 and #292 also need one local full suite there.

- **350: #294 and #286 may merge once the full suite passes (2026-12-22)**

  Their final heads still need independent review and green CI.

- **351: the new way of working applies (2026-12-22)**

  Documentation and ordinary code merge on an independent PASS and green CI without asking. Changes to authority, consent, secrets, data migration, installation, release and CI are asked; a live or N1 switch, publication and cost keep their own approval. A pull request that only changes documentation gets a short CI run. AGENTS.md starts with a one-page summary. The laws and security boundaries do not change.

  Lead's implementation, not part of the owner's words: `.agents/refactor/merge-class.mjs` sorts a change by path and code and asks whenever it is not on the ordinary list; a change whose content touches the subjects above is asked whatever the script prints.

- **352: approval may be given before the work starts, for several cards at once (2026-12-22)**

  The lead brings the cards in one message with what each changes and its risk. An approved card merges on an independent PASS and green CI without a second question. The lead asks again when the scope grows, a new risk appears or the review raises a serious product decision. Live and N1 switches stay separate. #297, #299 and #300 may merge once their final heads pass independent review and CI; #300 also needs a successful trial of the short route.

- **353: five open pull requests are approved in advance (2026-12-22)**

  Asked under 352. #267, #269, #274, #280 and #281 may merge without another question once each is on current main and its final head has an independent PASS and green CI. The CI failure of #274 is fixed first. #267, #280 and #281 also need a short installation and upgrade walk. The lead asks again when the scope grows, a new risk appears or a serious product decision comes up. Live and N1 switches stay separate.

- **354: the real-disk walk of #281 may use a temporary trust folder (2026-12-23)**

  The owner allowed a temporary `.deckent-trust` there for a throwaway installation with a fake key. Only what the trial created is deleted. The live installation is not touched.

- **355: all five pull requests finish in beta.2.3 (2026-12-23)**

  #267, #269, #274, #280 and #281 all finish in this release, without splitting or deferral. Author work runs on Opus 5.6, Sonnet 5.6 and Astra 6.3.

  Lead's reading: #267 completes the installation but writes nothing to a global folder that it cannot verify.

- **356: five behaviour changes are approved; merge without asking when the conditions hold (2026-12-23)**

  Asked in one question with the merge of #267, #269, #274 and #281:

  - #269: a card is required despite a standing permission when an earlier job is uncertain, its turn did not finish normally or the request is the same. The ledger becomes v81; going back needs the backup made before the upgrade, and later records are lost.
  - #274: a new terminal does no work against an older service and names `deckent runtime restart`, which must also work for a beta.2.2 service.
  - #281: `deckent secret store start-empty` comes in beta.2.3, so the recovery part of 324 moves forward from beta.2.4. Audit events wait in the trust record until the upgrade ends, without any secret value.
  - #281: another installation of the same account joins the store after a person's card, also under another scope name. A moved installation or a lost receipt continues with the card. A ChatGPT sign-in stays with the installation that opened it.
  - #267: a person at a terminal may confirm a global folder that is unproven only because its device number changed. AI and `--yes` cannot.

  The conditions are an independent PASS, green CI and current main, and for #281 also the real-disk walk. Release, live and N1 switches, publication and cost are not covered. Two further points on #281 (merging repeated audit records by count, and a full record that cannot continue) were withdrawn on the same day; the owner did not approve them and no approval is needed.

- **357: #267 also covers an older record without a folder digest (2026-12-23)**

  This is an installation whose first setup was interrupted on beta.2.2. A person confirms the global folder on a card in the terminal; AI, `--yes` and pipes cannot. A different or unsafe folder and a symbolic link are refused. It merges under the conditions of 356.

- **358: #274 merges without the other global-folder writers, and the encrypted store needs a machine identity (2026-12-23)**

  - #274 merges once its own two open findings are fixed and the earlier conditions hold. The nine other places that write to the global folder go to a separate pull request. It must close before beta.2.3.
  - #281: on a computer without a machine identity the encrypted store stays closed until an identity file is supplied.

- **359: beta.2.3 is prepared while the nightly Windows and macOS tests are red (2026-12-23)**

  The release note and the known limits say so, and the failures are sorted out after beta.2.3. This is not a permission to publish.

- **360: unrecognised disks open after one confirmation by a person (2026-12-23)**

  #281: btrfs, xfs, virtio and similar disks open after a one-time approval in the terminal. The signed record stays, and network disks are refused. Only the check for a move to another disk becomes weaker, and `deckent doctor` shows it. A real trial on btrfs and virtio was promised; 361 later let #281 merge without waiting for it.

- **361: what stops a merge, and the enterprise server package (2026-12-23)**

  - Only these findings stop a merge: loss of keys or data, a leaked secret, a bypassed approval, a write to the wrong place, a regression caused by the pull request, or a failure in ordinary use.
  - Rare cases that main already has go to the known limits and are handled after beta.2.3. This relaxes 355 for such cases only.
  - Each pull request gets one full review; later rounds look only at the fix. Independent review and green CI stay.
  - #281 merges without the trial on a real btrfs or virtio computer, and the documents say that it was not tried.
  - The enterprise server package comes in beta.2.3 as one pull request: an authorised person can move the store with its keys and an audit record, it opens by itself after a device number change, and an interrupted write falls back to the last good content. A connector for an external vault is proposed as the first enterprise work after beta.2.3.

- **362: deckent is developed with deckent after this round (2026-12-23)**

  This becomes mandatory once the beta.2.3 round ends.

  Lead's reading: the work on N1 starts when the round ends. Publication and a live or N1 switch still need their own approval.

- **363: auto mode is a product standard (2026-12-23)**

  Work is routed and followed safely without constant approval questions. The design comes first; code that changes the approval boundary lands only by owner decision.

- **364: #304 and the server package merge without another question (2026-12-24)**

  - Both merge on an independent PASS and green CI. The lead asks again when the scope or the risk grows. Publication and live switches are not covered.
  - A project's own vault tolerates a new device number only with a verified machine identity, the same path and the same folder. The owner accepts that a complete copy of the disk is not noticed.

- **365: attached projects follow a moved source in beta.2.3 (2026-12-24)**

  A separate small pull request after #306 (#308). An authorised person brings each attached project along at the same path with one approval in the terminal, also with v3 records; its keys and model permission stay. Giving and withdrawing the model permission works with v3 records too. It merges on an independent PASS and green CI.

- **366: the project vault records the machine identity (2026-12-24)**

  Continues the second point of 364, as a separate small pull request (#307). A new vault opens after a device number change without a question when the machine, path and folder are the same. An older vault gets the record with its first authorised write while the number is unchanged; otherwise a person confirms once in the terminal, and AI cannot. The rules for moved and copied projects do not change. Accepted cost: an older version cannot open a renewed vault.

- **367: rare review findings do not restart a round (2026-12-25)**
  A finding that needs a very rare loss or a simultaneous change is written to the known limits, and the PR merges when CI is green. A finding
  about lost keys or data, a leaked secret, a bypassed approval or broken ordinary use still stops the merge and goes to the owner.
- **368: hosted tests run in 24 shards (2026-12-25)**
  The count rises from 20. The 8-minute job limit, the tests and the merge conditions stay as they are.
- **369: a full removal can be followed by a new installation (2026-12-25)**
  #309 may merge after #267 on the current main with green CI. Behaviour added to it later needs a new answer.
- **370: #309 with the shared registration change, and the beta.2.3 candidate (2026-12-25)**
  #309 merges with a new registration taking the place of a removed one of the same person. The release documents and version merge on green CI.
  Publication is asked separately.
- **371: beta.2.3 is published (2026-12-25)**
  With green CI on main and a backup, the live and N1 installations move to beta.2.3 and this release record merges on green CI. Known to the owner:
  the macOS key-store limit, a way back only through a backup, and what the release walks did not cover.
- **372: three jobs start (2026-12-25)**
  Deckent is developed with Deckent (dogfooding), the automatic mode proposal is prepared, and Desktop is built with Astra as designer working with
  Opus. Desktop must be simple, corporate and role-aware, and must be able to do everything the terminal does.
- **373: one yes can cover a job's small deliveries on N1 (2026-12-25, answer "A")**
  On N1, the dogfood installation, the single yes that starts a job also covers delivery of its small parts to the registered, unprotected delivery
  branch (there `refs/heads/dogfood/adopted`). This amends O1, O5, A8 and D2b in this narrow scope only. It is off by default and only a person at a
  terminal turns it on. The terminal stays open for the delivery. Anything unmet, unreadable, expired, withdrawn or denied brings the existing card.
  `main`, protected and checked-out branches, publication, rollback, secrets, money, policy changes, external writes and worker cards keep asking.
  Merging the code switches it on nowhere.
- **374: the lead carries routine approvals (2026-12-25, “sürekli bana onay sormasın sen ilerlet bana sonucu bildir”)**
  Ordinary development steps and N1 job cards proceed without a question, and the lead reports the result. Secrets, money, policy or
  permission changes, publication and the live installation still need the owner's word. A card the product reserves for a person is never bypassed.
- **375, second point: feature parts on N1 (2026-12-25)**
  On N1 only, parts of class `feature` may also be delivered to `dogfood/adopted` without asking, under the same limits as 373: at most 10 files and
  300 lines, in folders named in the plan. The installation must choose this in its own configuration; the default stays small parts only, and no
  setting can choose a high-risk class. Nothing else in 373 changes, including its opening conditions. The first point follows.
- **375, first point: jobs inside a limit start without the start card on N1 (2026-12-25, answer "ikisine de evet, işi de onayladım")**
  On N1 only, jobs inside a limit the person draws once at a terminal (work classes, counts, end date, one scope) start without the start card. For N1 only
  this changes S4/S6 (an AI proposal always needs the start card), 160 (low-risk classes only) and 159 (verified chat proposals only). Accepted risk:
  another program running under the same account can start jobs inside the limit. High-risk classes cannot be named, policy denials stand, and secrets,
  money, policy, `main`, publication and the live installation stay the person's. The product default is off; merging the code switches it on nowhere.
- **376: more time for the `required verify` check (2026-12-25)**
  Its limit rises from 3 to 10 minutes. No test is removed and no paid runner is added.
- **Merge without another question (2026-12-27, “onaylıyorum, sormana gerek yok, tam onay ve yetki verdim zaten”)**
  A pull request with a clean independent review and green CI merges without asking, permission code and CI settings included; the lead reports it.
  Lead's reading: the exceptions of 351 stay (secrets, the approval boundary, data migration, installation and version changes), and so does 363: code that changes
  the product's approval boundary lands only by owner decision. Loosening a policy, money, publication, an N1 switch and the live installation are not covered either.
- **379: the chat does small work itself beside a worker registry (2026-12-28; amends 245 and 245a)**
  With the worker registry configured, the chat model edits project files, runs commands and uses connected MCP tools directly, inside the chosen
  permission mode and policy. Large or parallel work, or work the person wants workers to do, goes through `propose_work`. No permission, card or
  always-ask class is relaxed. One setting closes it (`terminal.directWork`, open by default); closed keeps 245/245a as they were. 245b stands.
  Undo and file reservation between the chat and workers are separate work.
- **380: one delivery order (2026-12-30, “10 kere y yapmak zorunda olmamalıyım, bu işi ai yapabilmeli benim yerime”)**
  A person's typed terminal order covers the named or currently ready patches once, through restart until expiry or withdrawal.
  Already accepted work has the same verification requirements as delivery by card, including when no extra system check is configured.
  The sole amendment to 266 covers `worker-check-unknown`. Only a configured system check permits this acceptance without showing the patch.
  The record says so, and the check must pass before delivery. Failed and unrun checks, AI/MCP decisions, sensitive changes and prior refusals stay out.
  An explicit no covers every patch on that card for its target across ticket expiry, restart and further orders.
  Only a separate yes for that job in `/deliver` can deliver it. Esc and card expiry are unanswered.
  The order lasts at most 24 hours. Queue waiting consumes that window. Each ticket gets its own time from the start of its verification.
- **381: one question for sensitive deliveries (2026-12-30, “hassas işler de tek soruyla geçsin, istenirse detaylandır komutu da olsun”)**
  After an order under 380, the terminal groups sensitive patches in one question. A fresh y covers publication and adoption
  of the exact changes shown for that target. A change of patch, target or reason needs a new question.
  A typed n declines them all under 380. Esc leaves them unanswered. The d key and “detaylandır” show the files, line counts,
  worker report and verification status without deciding. Use `/deliver` to choose jobs individually.
- **382: fixed agents for fixed jobs (2026-12-30, “Sabit agentlara sabit işler gitsin”)**
  Every kind of work has its agent, its results are tracked, and agents and skills evolve. This is a core product feature and is also used in this repository.
- **383: fixed agent scope (2026-12-31, “B iyi gibi” for the first point, “onaylandı” for the other two)**
  - An author, a reviewer and a walker are fixed agents of the product; what they find goes to the scorecard of the responsible agent.
  - Target for 2027-01-31: the foundation, the agent chain, resource management, memory, the trial stage of evolution, and a Windows application running through WSL.
    Later: Windows without WSL, a multi-machine cloud (only its contract is in the January scope) and automatic promotion.
  - The agents arrive in a ready, signed package.
- **384: the fixed agent plan is approved (2026-12-31, “Ajan mimarisi okeydir onu onayladım”)**
  - Chain length: a small job has an author and a reviewer. The walker joins when something a person sees changes. Security, permission and business
    operations (for example ERP) always use all three. Accepted cost: a usability defect in a small job can be found later. Small work the chat does itself under 379 stays outside the chain.
  - The Windows application does not wait for the ERP journey: S1a, D1b, S2, S3, then the ERP journey with D5 and D6. This amends the order in 256 and 325.
    The walk without a terminal that gates S2 is split: code and document work now, ERP work with D6. S1 and S2 are fully closed only when both pass.
    Approval opens in the application only after it is proven that another program of the same account cannot answer for the person. D6 is the first job after the agent core and P2.
    Accepted cost: the first application does not show ERP results.
  - Fewer cards at first setup: skill and agent definitions share one package card. The scorecard key, shadow mode and the restart share a second one,
    with the signing permission on its own line.
    Trusting the publisher, permission for AI to execute, starting a job and retiring an agent stay separate.
    The first package ships inside the product release. Its publisher key is asked separately, as are the cost of Windows signing and any device.
- **385: known limits first (2026-12-31, “356 maddelik sınır mı olur”)**
  Before the other steps of the working-system review, `docs/known-limits.md` is cleaned up and brought up to date.
- **386: what is fixed and what stays among the known limits (2026-12-31, ten multiple-choice answers with Jev advice)**
  - Usage notes leave the limits page and get their own page.
  - Fixed now, before the agent chain: the important and small ones in job reliability, delivery, models and spending, secrets and isolation,
    key store, backup and move, and the small terminal ones. The rest comes with planned work.
  - Other programs under the same account become one entry with one recommendation; a separate service account is not built now.
  - ERP: a person must be able to close a record that an uncertain write blocks, now; the rest stays with D6. This was his choice against the recommendation.
  - Features that do not exist yet are not known limits: they belong to the plan and leave the page.
  - Each fault is shown again on current code before it is fixed, because some may already be solved. The work runs in parallel lanes and lands as one pull request.
  - Jev was advisory: context sufficiency stayed below 0.67 in all ten questions, so no answer counts as evidence.
- **387: what follows from the limit fixes (2026-12-31, seven multiple-choice answers with Jev advice)**
  - Next job after pull request 423: a person can close an ERP record that an uncertain write blocks, by a declaration kept apart from target proof.
    It needs a ledger upgrade, a new `declare` permission and a person card.
  - In the same ledger upgrade, a job's approved spending limit stops new paid calls while it runs. Subscription work is outside. Accepted cost: a job can stop half-way.
  - The refuse card gets a "because of the environment" reason that only a person can pick; it does not count against the agent. It comes before agents evolve.
  - Delivering an earlier task after a later one of the same chain warns first; the person decides. In pull request 423.
  - Daily schedule: if the backup just before a ledger upgrade fails, the upgrade goes on only when a verified set from the last 24 hours exists; otherwise it stops.
    In pull request 423. This replaces the open point of the 2026-10-18 backup schedule record.
  - Esc on an approval card stays a refusal. An undo for chat edits comes after the agent chain; Jev leaned towards doing it earlier.
- **388: the work order is fixed (2026-12-31, “iş planını bu sırayla kesinleştirelim”)**
  - First: closing an uncertain ERP record by a person's declaration, the spending limit while a job runs, and a separate approval record
    for showing a tool result that needs its own question.
  - Then: delivery by one sentence with a real worker; the fixed agent chain (author, reviewer, walker); the agent view and power management.
  - Desktop runs in its own lane beside the agent chain.
- **389: the first agent package, its key and ledger 83 (2027-01-01, “evet, anahtar bende çevrimdışı dursun, defteri 83'e çıkaran kodu yaz”)**
  - The publisher key of the first agent package is created and kept offline by the owner. It never enters the repository, CI or a build machine. Accepted cost:
    the owner signs each package change and keeps the backup. Until the real public key is in the product record, the product installs no package.
  - Code for the ledger upgrade 82 → 83 may be written: one new table records which package is installed; existing rows do not change. Accepted cost: going
    back to an older version needs the backup from before the upgrade. Merging it and moving N1 are asked separately.

## Owner kararları — 2027-01-02: beş görev, 16 beceri ve karne

- **Skills, 26 → 16** (owner approval as relayed by the main session). Merging keeps every rule about security, authority, secrets,
  live/N1 and uncertain effects, and widens no permission. `deckent-untangle` is retired with its method; only its boundary, Enterprise and owner-choice protections stay, in the "Never cut" part of `deckent-lean-change`.
- **Five roles:** planner, author, reviewer, walker and designer, defined in `.agents/roles/`. No role is tied to a model:
  model and tool are chosen per job from fit and capacity. A role grants no new authority.
- **The role definitions are fixed, the headcount is not** (owner approval as relayed by the main session). The five role definitions are fixed;
  how many roles, sessions and team members a job uses is not. In `law_second_opinion_jev.md` this supersedes the sentence
  “Sabit ekip veya rol sayısı yok.”; its date label now names this update and nothing else in that line changed. The replaced line, verbatim, is the last one below.
- **Role card:** `.agents/refactor/role-card.mjs` records each finished job and the defects found later. `/deckent-retro` reads it and proposes
  changes; no skill, role or agent changes before the owner approves.
- **Two 2026-10-02 records are superseded in one point** (owner approval as relayed by the main session). They said that the authority snapshot and the
  read-only audit stay separate skills. The snapshot is now `session-start.md` in `deckent-next-refactor`; the audit and the observation skill
  are now `deckent-inspect`. Their rules are unchanged: read-only, scoped HOLD, separate evidence levels, no new authority. The replaced text, verbatim,
  from `law_authority_boundary.md`, `law_evidence_and_closure.md` and `development-host-and-documents.md`, then the
  `ARCHITECTURE.md` line whose skill count now points to `arch.json`, and the `law_second_opinion_jev.md` line:

```text
Owner 2026-10-02: `deckent-authority-bootstrap` Next'te salt okunur yetki/bağlam kontrolü olarak ayrı kalır; ortak çalışma yöntemi `deckent-next-refactor` içindedir. İlgili yetki, kapsam, revision, sahiplik veya runtime/config değiştiğinde etkilenen kanıt yenilenir; değişmeyen okumalar tekrar edilmez. Runtime yalnız görev gerektiriyorsa incelenir. Rapor HOLD'u yalnız bağımlı işlemin çözülemeyen yetki/kanıt sorusunu gösterir; ürün durumu değiştirmez, ilgisiz yetkili işi durdurmaz ve yeni yürütme yetkisi vermez.
Owner 2026-10-02: `deckent-readonly-audit` belirli Next sorusunu salt okunur kanıtla inceler. Kaynak bağlantısı, revision/ortam/zaman taşıyan önceki koşum sonucu ve güncel gözlem ayrı raporlanır; yalnız kaynak bağlantısı "çalışıyor" kanıtı değildir. İnceleme test/build/servis, kod/belge düzeltmesi veya yeni ajan başlatmaz. Bulgular iş kabulü ya da bağımsız PASS değildir; `BLOCKS_CURRENT_DONE` yalnız gerçek owner-admitted teslimin kabul ölçütüne göre kullanılır, teslim yoksa soru/kullanıcı etkisine göre raporlanır. HOLD rapor etiketi ürün durumunu değiştirmez; kapsam, atlanan kaynaklar ve kanıt boşlukları açık kalır.
Owner 2026-10-02: `deckent-authority-bootstrap` remains a separate read-only Next authority/context
snapshot, refreshed on relevant changes. It checks scope and work ownership; runtime inspection is
task-dependent. A reported HOLD neither mutates product state nor blocks unrelated admitted work.
Owner 2026-10-02: `deckent-readonly-audit` remains a separate bounded Next investigation. It follows
actual wiring and distinguishes source evidence, retained execution proof and current observations.
Audit findings admit no work; tests, fixes and document/state changes are separate authorized actions.
and the explicit refactor host-kit globs in `arch.json`: the 23 tracked `.agents/skills/<skill>` (`claude-design-sync` retired 2026-10-18)
- Owner 2026-12-18 — Görevleri model adına bağlama. Planlama, uygulama, inceleme ve kullanıcı yolculuğu doğrulaması ihtiyaca göre paylaşılabilir. Yetkinlik, erişim, maliyet ve ölçülmüş kapasiteye göre yöntem seç. Sabit ekip veya rol sayısı yok. Uygulayıcı kendi işine bağımsız PASS veremez. Bağımsız inceleyici, yazarın oturumundan farklı ve adayı yazmamış bir oturumdur. Kesin revizyonu ve kanıtı doğrular. Bağımsız inceleme uydurulmaz. Jev veya öz inceleme bağımsız PASS değildir. Kart denetim yöntemi `deckent-closure` içindedir. Eski model ve oturum atamaları tarihseldir.
```

## Owner kararları — 2027-01-02: toplam satır sınırı

- **Source line ceiling 200,000 → 210,000** (owner “onaylandı”, 2027-01-02). `src` reached 200,163 lines with the fixed agents package.
  The raise is 5 %, in line with the 2026-11-11 budget decision. Only `totalSrcLines` in `arch.json` changes.
