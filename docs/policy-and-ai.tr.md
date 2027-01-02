# Politika ve AI: kullanıcı ve yönetici kılavuzu

[English](policy-and-ai.md) · [Mimari](architecture-overview.tr.md) · [Uyum raporu](reports/ai-floor-compliance.md)

Kaynakla son karşılaştırma: 2027-01-01. Politika, doğrulanmış bir aktörün hangi kapsamda hangi kaynak üzerinde hangi
eylemi yapabileceğini söyler. İzin, yalnız uygulamanın bu eylemi değerlendirmesini sağlar. Durum kontrolü, onay, yalıtım,
kabul kriteri ve etkinin kanıtı yine gerekir.
Yönetici yalnız kendisinde bulunan yetkiyi verebilir. AI yetki yönetemez.

## İnsan ve AI aktörler

| Giriş | Kimlik ve kararın anlamı |
|---|---|
| İnsan terminali / CLI | Doğrulanmış OS kullanıcısı (`os-user`), servis etkileşimli kontrol terminalini doğruladığında insan kararı verebilir. Yalnız TTY bayrağı yetmez. |
| Etkileşimsiz CLI / SDK | İnsan kanıtı değildir. Böyle bir karar, aktörü ve eylemi adlandıran bir kural ister. Workload veya token ile doğrulanmış kimlik AI sayılır. |
| MCP | Her zaman ayrı bir AI aktörüdür: issuer `<host>/mcp`, aynı OS subject. Sahibin izinleri ve `principals: "all"` yazan izin kuralları ona ulaşmaz. Yerleşik ajan ve dış MCP istemcileri bu aktörü paylaşır. |
| SDK / yerel servis | Aynı kimlik, politika ve uygulama kontrollerini kullanır. İstemcinin yazdığı kimlik, persona veya kanal adı yetki vermez. |

Sınıflama [principal.ts](../src/domain/core/principal/internal/principal.ts) içindedir.
**Terminal tanığı, başında bir insan olduğunu kanıtlamaz.** OS hesabınızda çalışan bir ajan kendi terminalini oluşturabilir ya da o
hesabın dosyalarını okuyabilir. Politika hesapları birbirinden ayırmaz: güvenmediğiniz yazılım için ayrı OS hesabı ve gerçek
yalıtım sınırları kullanın. Tanık yalnız Linux ve WSL2'de vardır; native macOS ve Windows'ta tanık isteyen eylemler
reddedilir.

## Önceki iş onayı ne zaman etkiler?

Kalıcı izniniz varsa farklı işler art arda başlayabilir. deckent aynı kapsamda şu durumlarda yine açık onay
ister:

- önceki bir işin sonucu belirsizse;
- kabul edilmiş bir iş kesilen veya iptal edilen bir sohbet turundan geldiyse ya da turun normal bittiği henüz kaydedilmediyse;
- kabul edilmiş bir işin kayıtlı istek özeti aynıysa.

**Onaylamadan önce eski işi karttaki komutla kontrol edin.** Yalnız ikinci bir satın alma veya yazma istiyorsanız
onaylayın. Onayınız yalnız kartta gösterilen riskleri kapsar. Reddetmek, kartın süresinin dolması veya kontrol komutunu
çalıştırmak hiçbir riski onaylamaz. Kart bütün işleri gösteremezse kalanların sayısını yazar; bunlar sonra yeni kart açabilir.
Yeni bir risk, yanıtladığınız kartın yerine yenisini açabilir.

Turun normal bittiği, ancak son ileti bağlantıya yazıldıktan sonra kaydedilir. Bu, iletiyi okuduğunuzu kanıtlamaz:
yeniden istemeden önce kayıtlı işi kontrol edin.

## Bir ayar onayını kaç kez kullanabilirim?

Bir kez. Kurumunuz `deckent config set` veya `deckent config unset` için onay istiyorsa komut satırı (CLI) isteği
açarken `--command-id` ve `--expect` seçeneklerini gösterir. İstek beklerken komut kimliği vermeden aynı komutu
tekrarlarsanız aynı kartı görürsünüz. Onay tek başına dosyayı değiştirmez. Uygulamak için aynı komutu ilk istekte
gösterilen iki seçenekle yeniden çalıştırın.
Süresi dolmamış olsa bile dosyayı eski hâline getirmek onayı geri getirmez.
`CONFIG_APPROVAL_USED` görürseniz ayarı `deckent config explain <key>` ile kontrol edin. Değişikliği hâlâ istiyorsanız
yeni bir komutla yeniden isteyin. deckent'in yeni bir önizleme hazırlayabilmesi için eski `--command-id` ve `--expect` değerlerini kaldırın.

## Her seferinde kart olmadan başlatma ve teslim

İki ayar, tek yanıtınızın birden çok adımı kapsamasını sağlar. İkisi de başlangıçta kapalıdır.

- **Başlatma sınırı** (`approvals.startPermit`). Sınırı `deckent permit draw` ile çizersiniz. AI araçlarının ve betiklerin
  önerdiği işler, sınırın içinde kaldıkça başlatma kartı olmadan başlar. Yüksek riskli iş sınıfları yazılamaz, politikanın
  reddettiği ret kalır ve sonuçlanmamış önceki iş yine sorulur.
- **İş izni** (`execution.adoption.workPermit`). Plan kartındaki evetiniz o işin küçük parçalarını da teslim eder.

Yalnız terminaldeki kişi sınır çizebilir veya geri alabilir. `deckent permit status` sınırı gösterir, `deckent permit withdraw` onu bitirir ve
açık işlerinden durmalarını ister; teslim edilmiş iş kalır. Başlatma sınırını hesabınızdaki her program kullanabilir ve sınırdaki klasörler, işçinin çalışma
alanında neyi okuyup değiştirebileceğini sınırlamaz; bkz. [bilinen sınırlar](known-limits.tr.md#i̇ş-onay-ve-teslim).

## Devredilemeyen yetki tabanı

Bu taban, açık izin ve tam erişim kipi dahil sıradan izinlerden önce uygulanır. AI `deny / AI_NON_DELEGABLE` alır.
İnsan için yine politika yetkisi ve gereken onay şarttır. Hiçbir politika kuralı bu tablonun bir satırını devredilebilir
yapmaz.

Tablo, uyum raporunun taban envanterinden üretilir; kodu
[ai-floor.ts](../src/domain/core/policy/internal/ai-floor.ts) dosyasındadır. "Fixture" ve "future" hücreleri açık uçlu kimlik ve
eylemleri temsil eder; gerçek işlemler yalnız yayımlanan sözlüktedir. Ayar satırı, yazılan anahtarın altındaki her şeyi ve
yazıldığında onu değiştirecek üst anahtarları da (örneğin `terminal`) kapsar.

<!-- ai-floor:start -->
| Devredilemeyen sınır | Kaynaktaki hücreler | Neden |
|---|---|---|
| Yeni işçi modelini kendiliğinden açma | `model-activation/fixture-target/follow-family` | Yalnız bu işle görevlendirilen servis kimliği, politikanın izin verdiği kapsamda aileyi izleyebilir. |
| Sağlayıcı harcama uzlaştırması (settle, release, write-off) | `provider-spend-account/fixture-target/reconcile` | Owner Q-SPEND (b), 2026-10-26: eski izin olsa da hiçbir AI bekleyen harcamayı uzlaştıramaz. Olağan çağrı hesaplaşması devam eder. |
| Politika yönetimi execute/compensate | `operation/policy.administer/execute`, `operation/policy.administer/compensate` | İzin, rol bağı, devir, kısıtlama, görev ayrılığı ve kalıcı izin AI tarafından yetki genişletmeye dönüşmemeli. |
| Belirsiz dış yazmayı beyanla kapatma | `operation/policy.administer/declare`, `operation/fixture-target/declare` | Beyan, hedefin doğrulayamadığı bir sonuç için kişinin kendi yanıtıdır ve hedefi sonraki yazmaya açar; bunu taşıyan bir AI kendi belirsiz yazmasını kapatabilirdi. |
| Yetki belgeleri, authenticator ve onay güvencesi: tüm değişimler | `authority-document/fixture-record/write`, `authority-document/fixture-record/register`, `authority-document/fixture-record/activate`, `authority-document/fixture-record/remove`, `authority-document/fixture-record/future-mutation`, `authenticator/fixture-record/write`, `authenticator/fixture-record/register`, `authenticator/fixture-record/activate`, `authenticator/fixture-record/remove`, `authenticator/fixture-record/future-mutation`, `approval-assurance/fixture-record/write`, `approval-assurance/fixture-record/register`, `approval-assurance/fixture-record/activate`, `approval-assurance/fixture-record/remove`, `approval-assurance/fixture-record/future-mutation` | Aktör kendisini sınırlayan kimliği veya onay doğrulayıcısını değiştiremez; inspect/list politika kapsamındadır. |
| Yedeği geri yükleme | `backup/fixture-backup/restore` | Geri yükleme yetki verisini değiştirebilir. |
| Yürütme ortamı kurma ve kurulum onarımı | `execution-environment/fixture-target/install`, `installation/fixture-target/repair` | İkisi de yalıtım alanı dışında host’u değiştirir (Docker grubu root eşdeğeridir); yalnız terminaldeki kişi çalıştırır (owner 2026-10-19). Değişiklik 2026-11-12 (79/88/92): rebind ayrıdır; device-only herkese açık, moved kişi veya dosyada açık kural ister. |
| Kurulumu kaldırma ve verisini silme | `installation/fixture-target/uninstall`, `installation/fixture-target/purge` | Kurulumu kaldırmayı ya da verisini silmeyi deckent geri alamaz; yalnız kendi terminalindeki kişi onaylar (alpha.56 U10B). |
| Full access dahil izin kipi değiştirme | `permission-mode/standart/set`, `permission-mode/full-auto/set`, `permission-mode/full-access/set` | AI kendi izin kipini gevşetemez. |
| Read/resolve dahil bütün sır işlemleri | `secret/FIXTURE_SECRET/set`, `secret/FIXTURE_SECRET/delete`, `secret/FIXTURE_SECRET/switch`, `secret/FIXTURE_SECRET/read`, `secret/FIXTURE_SECRET/resolve`, `secret/FIXTURE_SECRET/inspect`, `secret/FIXTURE_SECRET/list`, `secret/FIXTURE_SECRET/future-action` | Kimlik bilgisini okumak, değiştirmek veya taşımak sır sınırını aşar; read/resolve savunma hücreleridir, açık sır-okuma API’leri değildir. |
| Yetki onay kartları | `approval/identity-profile/decide`, `approval/policy-mcp-capability/decide`, `approval/policy-template-upgrade/decide`, `approval/audit-rebaseline/decide`, `approval/policy-recovery/decide` | Yetki kartını karara bağlamak da yetki değiştiren bir yoldur. |
| Inspect/verify dışındaki denetim işlemleri | `audit/fixture-scope/rebaseline`, `audit/fixture-scope/write`, `audit/fixture-scope/delete`, `audit/fixture-scope/future-action` | AI yetki kaymasını saptayan referans kaydını yeniden yazamaz. |
| edit-authority, edit-floor ve mcp-floor araç çağrısı hücreleri | `agent-tool-call/edit-authority/invoke`, `agent-tool-call/edit-floor/invoke`, `agent-tool-call/mcp-floor/invoke` | Korunan sınırı düzenlemek ya da sabitlenmiş MCP taban çağrısını çalıştırmak operasyon kapısını dolanabilir. |
| Hafıza doğrulama, emekliye ayırma, itiraz ve silme | `memory/fixture-target/verify`, `memory/fixture-target/retire`, `memory/fixture-target/contest`, `memory/fixture-target/purge` | Doğrulanmış hafıza bir kişi ya da bağımsız değerlendirme kaydı ister, AI kendisi asla (kanun denetimi madde 6); emekliye ayırmak da aynı bilgi değişikliğidir; içerik silme (purge) insanındır (S4B A11); doğrulama ve itiraz tabandan yalnız hafıza değerlendirici iş kimliği için geçer (S4B-3 A5); bu hücreler onu adlandırmaz. |
| Nervous durdurma eylemi ya da kayıp görev devamı için kalıcı onay | `recovery-action/fixture-target/apply`, `recovery-action/fixture-target/future-action`, `recovery-action/fence-attempt/apply`, `recovery-action/fence-attempt/future-action`, `recovery-action/stop-orphan/apply`, `recovery-action/stop-orphan/future-action`, `recovery-action/hand-to-human/apply`, `recovery-action/hand-to-human/future-action`, `recovery-action/continue-new-attempt/apply`, `recovery-action/continue-new-attempt/future-action` | Kurtarma aracısı mühürlü Nervous önerisini uygular, kurtarma sistemi kayıp görevi yeni deneme ile sürdürür; ikisi de yalnız sahibin kalıcı izniyle (K-B, S6R-3/S6R-4); bu izni hiçbir AI taşımaz, Nervous yalnız önerir. |
| Bir Nervous kuralını canlıya alma | `nervous-rule/container-gone@1/promote`, `nervous-rule/container-gone@1/future-action`, `nervous-rule/fixture-target/promote`, `nervous-rule/fixture-target/future-action` | Ölçülmüş bir kuralı ve sürümünü yalnız bir kişi canlıya alır (alpha.56 G2, owner Q-A1); bunu taşıyan bir AI kendi tespitleriyle işçileri durdurup bırakabilirdi. |
| Bir işin teslim iznini ya da başlatma sınırını kullanma | `work-permit/fixture-target/use`, `work-permit/fixture-target/future-action` | İzin, bir insanın tek bir işe (owner 373) ya da çizdiği sınırın içindeki işlere (owner 375) verdiği kendi yanıtıdır; bunu taşıyan bir AI kendi yetkisiyle iş başlatır ya da teslim ederdi. İzni geri almak da insanın işidir. |
| İmza anahtarı ekleme, kaydetme, iptal ve kayıt onarımı | `skill-signer/fixture-target/enrol`, `skill-signer/fixture-target/add`, `skill-signer/fixture-target/revoke`, `skill-signer/fixture-target/repair`, `skill-signer/fixture-target/future-action` | AI ve sistem kimliklerinin katalog eylemlerini imzaladığı anahtarları yalnız bir kişi ekler ya da iptal eder (S8-5, owner 2026-10-23); bunu taşıyan bir AI kendine imza yetkisi verirdi. |
| Hub kaynağı ekleme ve kaldırma | `hub/fixture-target/sources.add`, `hub/fixture-target/sources.remove` | Bir Hub kaynağını (kök anahtarını) sabitlemek ya da kaldırmak kişinin güven kararıdır (BeUser E-05, owner 2026-10-28 "yalnız kişiye"); bunu taşıyan bir AI kendini her yayıncıya güvendirebilirdi. |
| Katalog önerisi ve kural daraltması (katalog toplayıcı dışındaki her AI) | `agent-catalog/fixture-target/suggest`, `agent-catalog/fixture-target/narrow` | Önerileri ve otomatik daraltmayı yalnız katalog toplayıcı, kendi anahtarıyla imzalayarak yazar (S8-3, §9); bunları yazan başka bir AI hangi ajanın kartsız çalışacağını yönlendirebilirdi. |
| Korunan ayar ağaçları, alt yolları ve bütün nesneyi değiştiren üst yolları | `policy`, `approvals`, `identity`, `security`, `storage`, `service`, `paths`, `shell`, `network`, `layout`, `execution`, `installation`, `company`, `enforce_principal_assurance`, `secrets`, `admission`, `operations`, `audit`, `memory`, `memoryAutomation`, `runRuntime.recovery`, `runRuntime.nervous`, `models.headless`, `toolchains.image`, `toolchains.currency.registryEndpoint`, `toolchains.packageAllowances`, `catalogEvolution`, `beuser`, `terminal.directWork`, `terminal.shell.realm`, `terminal.shell.environment`, `terminal.fetch.egress`, `terminal.fetch.allowedHosts` | Güvenlik, yalıtım, admission, operasyon, denetim, kurtarma ve Nervous modları, shell ortamı ve ağ çıkışı ayarla gevşetilemez. |
<!-- ai-floor:end -->

Kod şunları da kişiye bırakır: süresi dolan abonelik kotası beklemesini yanıtlamak, işçisinin kontrolünü doğrulayamadığı görevi
kabul etmek ve deckent'in kendi koyduğu güvenlik bekletmesini kaldırmak.

Bazı onay kartları, `approval/decide` izni olsa bile AI'a kapalıdır:

- AI önerisinin (iş, ayar veya MCP sunucusu), işçi araç çağrısının, işçiyi yeniden başlatmanın, paket rızasının, gizlenmiş
  araç sonucunu modele göstermenin ve belirsiz yazma beyanının kartını hiçbir zaman yanıtlayamaz.
- Korunan dosyalara, korunan ayarlara veya yetkiye dokunan ya da riski bilinmeyen karta hiçbir zaman izin veremez.
  Ret kodu `AI_AUTHORITY_NON_DELEGABLE` olur.
- Yanıtını hiçbir zaman oturumluk veya kalıcı izne çeviremez.

**Taşınmış kurulum ayrı bir kuraldır.** `init identity --keep`, değişen disk numarasını her çağıran için politika veya terminal
tanığı olmadan onarır. Taşınmış ya da kopyalanmış kurulumu kabul etmek için terminaldeki kişi gerekir; ya da politika
dosyasında kimliği, `rebind` eylemini, `moved` kimlikli `installation` kaynağını ve `scopes: "all"` değerini adıyla yazan bir
izin. Roller bunu vermez, hiçbir şablon yazmaz. Ret, kısıtlama ve onay kuralları yalnız kural yolunu kapatır; kişiyi
durdurmaz. **Politika dosyası kopyayla birlikte taşınır ve aynı hesaptaki bir program onu düzenleyebilir.**
`init identity --new` her çağırana açık kalır. Onarım adımları ve sınırlar: [kurulumun konumu değiştiğinde](known-limits.tr.md#kurulumun-konumu-değiştiğinde).

## Belirsiz bir dış yazmayı kapatma

Hedef sistem bir yazmayı doğrulayamazsa kayıt yeni işlemlere kapalı kalır. Önce hedefin yanıt vermesini sağlayın: destekliyorsa hedefte
`idempotencyLookup` ayarını açın ve aynı komutu aynı kimlikle yeniden gönderin. **Bunu yalnız hedef, anahtarı kesin olarak hiç almadığında
404 yanıtı veriyorsa yapın.** deckent 404'ü "hiç almadı" diye okur ve yazmayı yeniden gönderir; hâlâ kuyruğunda bekleyen bir yazma için 404
veren hedef aynı yazmayı iki kez alır. Hedef hiç yanıt veremeyecekse kişi yazmayı beyanla kapatabilir:

```sh
deckent operation declare --scope SCOPE_ID --command-id COMMAND_ID --outcome undetermined --reason "Checked in the ERP" --evidence evidence.pdf
```

`--outcome` değeri `applied`, `not-applied` veya `undetermined` olur. Kanıt dosyasının yalnız adı ve özeti kaydedilir; dosyayı
siz saklayın.

**Önce hedef sistemin kuyruğunu kontrol edin.** Hedef eski yazmayı sonradan yine uygulayabilir; o zaman yeni bir işlem ikinci bir
etki doğurabilir. Beyan kesindir. Sizin ifadenizdir, işin yapıldığının kanıtı değildir. Hedefe hiçbir şey gönderilmez; kapatılan
komutu yeniden göndermek de bir şey göndermez ve başarı sayılmaz.

Kim yapabilir:

- **Yalnız kendi terminalindeki kişi.** MCP, servis veya SDK betiği yolu yoktur; taban `declare` eylemini her AI'a reddeder.
- **Yalnız `operation` üzerinde `declare` eylemini adıyla yazan bir kuralla.** `actions: "all"` yazan kural bunu içermez; hiçbir şablon
  veya varsayılan vermez. Tek kapsamdaki kayıtlı işlemler için kendinize
  `deckent init policy --scope SCOPE_ID --owner-baseline operation-declare --apply` kartıyla verin. Yeni işlem kaydettikten sonra yeniden çalıştırın.
- **Her zaman onay kartıyla.** İzin yalnız sormanızı sağlar, yazmayı kendiliğinden kapatmaz. Karar yetkisi, ikinci kişi kuralı ve
  gereken onay düzeyi yazma kapatılırken yeniden kontrol edilir.

deckent karttan önce, sorulabiliyorsa hedefe bir kez daha sorar. Hedef yazmayı doğrularsa işlem bu kanıtla sonuçlanır ve beyan
yapılmaz. Okumalar, yetki işlemleri ve deckent'in kendi iç yazmaları beyanla kapatılamaz.

## Neler devredilebilir

Bir politika hücresi **kimlik (issuer + subject) × eylem × kaynak türü/kimliği × kapsam** seçer. Roller ve bağları aynı hücreleri
sağlar; istekte rol adı yazmak bir şey vermez. Sıra: ret ve kısıtlama, sonra `require-approval`, sonra izin. İzin yoksa
ret gelir. Kapsam üyeliği de gerekir. Yönetici bir onay gereğini düz izne çeviremez ve kendi kısıtını
kaldıramaz.

| Adım | Gerekli politika hücresi ve diğer kontroller |
|---|---|
| Çalışmayı bekletme | `run/cancel`. |
| Çalışmayı sürdürme / kapatma | `run-decision` / çalışma kimliği / `resume` veya `close`; ayrıca `run/reserve` (sürdürme) veya `run/cancel` (kapatma). Operatör bekletmesinden sonrası dahil her sürdürme bir karar adımıdır. Durum buna izin vermelidir. Terminal tanığı olan kişiye yalnız ikinci hücre gerekir. |
| Görevi kabul / ret | `task-decision` / Task kimliği / `accept` veya `reject`; ayrıca deneme `evaluate`. AI isteği bu hücre olsa bile her zaman onay kartı açar; kartın kararı approval `decide` ve aynı görev adımını ister. Kabul kriterleri geçerlidir. |
| Görev sorusunu yanıtlama | `task-decision` / Task kimliği / `answer`; ayrıca deneme `evaluate`. |
| Sıradan onaya karar verme | `approval` / onay kimliği / `decide`; güncel politika, oturum, süre, görev ayrılığı ve güvence ile. Yukarıda sayılan kartlar AI'a kapalı kalır. |
| Tutulan sağlayıcı harcamasını uzlaştırma | Yalnız etkileşimli terminaldeki kişi. Çağrının olağan hesaplaşması içeride sürer. |
| API bütçesini oluşturma, değiştirme veya dondurmasını kaldırma | `provider-spend-account/budget-revision`. MCP dışındaki her çağıran ayrıca kişinin terminal tanığını ister (`AUTHORITY_WITNESS_REQUIRED`). **Bu, tabanda değildir:** MCP istemcisine yalnız politika izni karar verir. |
| İşlemler, havuzlar, modeller, iş hedefleri ve kalanı | `deckent policy vocabulary --json` çıktısındaki sıradan hücreler. Tabanda olmamak, her yüzeyin eylemi sunduğu anlamına gelmez. |

Karar adımında izin, aktörü ve eylemi adıyla yazmalıdır: `principals: "all"` veya `actions: "all"` hiçbir adımı devretmez.
En dar kimlik ve kapsamları kullanın. Tek başına `evaluate` veya `reserve`, kabul etme ya da sürdürme izni değildir.

Yeni kurulum, kuran kişiye yetki verir. AI aktörü kurulu kapsamda şunları alır:

- gözlem, model çağrısı, okuma ve karalama araçları;
- kartın arkasında düzenleme ve kabuk araçları;
- öneri: bir çalışma ve `language`, `output_mode`, `terminal.responseStyle` ayarları. Hiçbir izin kipi önerinin kartını
  kaldırmaz; önerilen işi kartsız yalnız sizin çizdiğiniz başlatma sınırı başlatabilir.

Karar adımı, başka ayar, sır, politika, yedek veya kaldırma yetkisi almaz. Öneri kurallarını hiç almamış eski bir kurulum, bunları
bir servis başlangıcında bir kez ve denetim kaydıyla alır; kaldırdığınız kurallar geri gelmez. `/policy` bunları **Yapay zekâ önerileri** olarak gösterir;
oradan kapatabilirsiniz.

## Kalıcı AI yürütme izni

Bu izin yoksa AI iş önerebilir ama iş ilerlemez. Başlangıçta kendiliğinden eklenmez. Kişi, bir kapsamda AI kimliğine üç
kural ekler: `run/reserve`, `run/cancel` ve `attempt/execute,evaluate,read-output,recover-output`.

**İzin, AI'ın kendi işleriyle sınırlı değildir.** Aynı AI kimliği bu hakları MCP üzerinden o kapsamdaki sizin ve başka aktörlerin
çalışmalarında da kullanabilir. Servis ise yalnız AI kimliğinin kendi çalışmalarını ilerletir.

`deckent init` bu izni ayrı bir kartla sunar. Sonradan eklemek için kendi terminalinizde önizleyin; AI kimliğini, kapsamları ve
çakışmaları kontrol edin, sonra önizlemenin yazdığı revizyonla uygulayın:

```sh
deckent policy upgrade --template current --only ai-execution --scope SCOPE_ID --preview
deckent policy upgrade --template current --only ai-execution --scope SCOPE_ID --apply --expect REVISION
```

AI işaretli terminal, betik ve CI reddedilir. Kart, izin verme seçeneğini yalnız iznin orada hiç verilmediği geçmişten kanıtlanırsa
önceden seçer. Değiştirdiğiniz kuralların ve retlerin üzerine yazılmaz; izin, bir reddi veya onay gereğini
aşmaz. Eksik diğer kuralları da alan kurulum yolu için
`deckent init policy --scope SCOPE_ID --upgrade --preview` ve onun yazdığı komutu kullanın. Bu yol önce diğer kuralları, sonra bu
izni yayımlar; ikisi tek bir bölünmez değişiklik değildir. **Bilinmeyen sonuç, iznin eklenmediği anlamına gelmez:** yeniden
denemeden önce politikayı inceleyin.

Servis yeniden başlamadan önce onaylanmış ama başlamamış öneri yeniden önerilmelidir; çalışma kaydı varsa önce onu iptal edin.

Geri almak için:

```sh
deckent policy upgrade --template current --scope SCOPE_ID --rollback --preview
deckent policy upgrade --template current --scope SCOPE_ID --rollback
```

- Birkaç kapsam için eklenmiş kural hepsinden kaldırılır. Önizleme bütün kapsamları listeler.
- Etkilenen her kapsam için yetkiniz olmalıdır; yoksa hiçbir şey kaldırılmaz.
- Yalnız değiştirilmemiş ve yönetilen yolla eklendiği kanıtlanan kurallar kaldırılır. Diğerlerini kendi politika yetkinizle düzenleyin.
- Özel ve rol izinleri aynı eylemlere izin vermeyi sürdürebilir. Kalanı inceleyin.
- Geri alma, geçmiş etkileri geri almaz ve koşan işi durdurmaz. Eski sürümü kurmak da izni geri almaz.

Bu izin; denemeyi iptal etme veya uzlaştırma, teslim, politika, sır ve karar adımlarını içermez. Görev, havuz, model, şirket, onay ve
işçi kontrolleri geçerlidir.

## İnceleme, izin verme ve geri alma

Komutları kurulu projede çalıştırın. Büyük harfli değerlerin yerine orada okuduğunuz değerleri yazın. Yazmalar kendi yetkinizi
ve etkileşimli onayınızı ister.

```sh
deckent policy vocabulary --json
deckent policy status --scope SCOPE_ID --json
deckent policy mcp list --scope SCOPE_ID --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
```

Özeti aynı eylemin taze önizlemesinden alın. Eski önizleme, eksik yetki, taban çatışması veya son yöneticiyi kaldırmak değişikliği
reddettirir. Terminalinizde `deckent policy mcp` ve `/policy` paneli aynı grupları kartla sunar.

- **Geri alma yalnız grubun yönetilen izinlerini kaldırır.** Özel ve rol izinleri eyleme izin vermeyi sürdürebilir; bu yüzden
  ardından **effective** (etkin) durumu okuyun. Geçmiş etkiler kalır.
- `wider-earlier` işaretli grup, güncel sürümünden fazlasını taşır. `deckent policy mcp narrow` ile daraltın veya geri alın.
- Yeni bir işlem kaydetmek, verdiğiniz izni hiçbir zaman genişletmez.
- Varsayılan gruplar bütçe değişikliği, model etkinleştirme veya model çağrısı içeriğini silme içermez.
- "Her zaman sor" işaretli MCP aracı her kipte, her çağrıda sorar.

**Politika kartı değişikliğin tamamına yetmeyebilir.** AI izinlerini genişleten satırlar önce gelir. Satır kesilirse kart sayısını
söyler; yanıtlamadan önce değişikliğin tamamını önizlemede inceleyin.

Kalıcı araç onaylarınız ayrıdır:

```sh
deckent policy grants --mine --scope SCOPE_ID --json
deckent policy revoke STANDING_GRANT_ID --scope SCOPE_ID --json
```

`deckent policy grants --all` herkesinkini listeler ve `policy`/`inspect-standing-grants` okuma eylemini ister. Geri alma kuralı bütün
kapsamlarından kaldırır ve `--yes` ile bile terminal ister. Kural tek önizlemeye sığmıyorsa politika yöneticisi işaretsiz bir
terminalde `deckent policy revoke STANDING_GRANT_ID --scope SCOPE_ID --review` çalıştırır, her sayfayı okur ve sonda gösterilen sekiz
karakteri yazar. Okurken pencere boyutunu değiştirmeyin.

## İzin kipleri ve sağlayıcı anahtarları

- **Kipler.** `deckent init policy --scope SCOPE_ID --modes full-auto,full-access --apply` adı yazılan kipleri kurulum sahibine açar;
  `none` kapatır. AI araçları, borular ve CI bunu yapamaz.
- **Anahtarlar.** Sağlayıcı anahtarı ana kasada ya da proje kasasında durur; terminal dışında `deckent secret set` için `--main` veya
  `--project` gerekir. Proje, ana kasadaki anahtarı ancak bir kişi `deckent secret grant NAME --scope SCOPE_ID` ile izin verirse kullanır.
  `deckent secret set` tek başına iş metni denetimini etkinleştirmez. Proje kasasına kaydettiğiniz anahtarı
  projenin `.deck` dosyasında ilk satırdaki `DECK_FORMAT=1` sonrasında `NAME=project` olarak bildirin. Değeri dosyaya yazmayın.
  Her denetim güncel ayarları, bildirilmiş proje değerlerini ve projeye izin verilen ana kasa değerlerini kullanır.
- **Kasa okunamıyorsa** işleri listeleyebilir, görebilir, izleyebilir, tutabilir, kapatabilir veya iptal edebilirsiniz.
  İş metni ve model raporu yerine `[REDACTED]` görünür. `.deck` bildirimlerini düzeltip `deckent secret list` ile kontrol edin.
  Ana kasa için `deckent doctor` ile erişimi denetleyin. Bozuk kasayı doğrulanmış yedekten geri yükleyin.
  Yeni öneri, doğrudan iş, model turu, işçi başlatma ve devir bekler. Hizmet, yalnız bu nedenle bekleyen işi
  onarımdan sonra `runRuntime.failureBackoffMs` kadar (en az bir saniye) bekleyip mevcut yetkilerle kendiliğinden sürdürür.

## Karar adımlarını AI'a devretme

Önce adımları listeleyin. Sonra karttaki aktörü, kapsamı, kaynağı ve politika revizyonunu kontrol edin. `--yes` yoktur ve MCP devirleri
değiştiremez.

```sh
deckent policy delegations --scope SCOPE_ID --json
deckent policy delegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy undelegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy delegate --scope SCOPE_ID --step task-accept --resource TASK_ID
```

Adımlar `run-resume`, `run-close`, `task-accept`, `task-reject`, `task-answer` ve `approval-decide` olur. Tek aktör, aynı kişinin AI kimliği
olan `mcp`'dir. **`--resource` yazmazsanız ve `/policy` panelinde her zaman, kapsamdaki o türden bütün kaynakları
devredersiniz.** Komut, adımın gerektirdiği diğer hücreleri hiçbir zaman eklemez.

Devri geri almak yalnız eşleşen yönetilen kuralı kaldırır; liste **yönetilen izni** ve **etkin izni** ayrı gösterir. Bu
arada politika değiştiyse yeniden inceleyip onaylayın. Her değişiklik onaylanır, izni veren kişiyle birlikte denetime ve arşive
yazılır. Korunan yetki dosyalarını elle düzenlemeyin.

## Örnekler ve sınırları

**"AI kendi başarısız çalışmalarını sürdürsün."** İncelediğiniz çalışma kimliklerini seçin. Aşağıdaki, devir komutunun oluşturduğu hücredir;
CLI girdisi değildir. `run/reserve` iznini ayrıca verin. "Kendi çalışmaları" koşulu ve gelecekteki çalışmalara otomatik izin yoktur.

```json
{
  "id": "selected-run-resume",
  "effect": "allow",
  "principals": [{ "issuer": "HOST/mcp", "subject": "SUBJECT" }],
  "actions": ["resume"],
  "scopes": ["SCOPE_ID"],
  "resource": { "kind": "run-decision", "ids": ["RUN_ID"] }
}
```

Kabukta yazılan komut MCP aktörü olarak değil, OS hesabı olarak çalışır.

**"AI belli bir tutarın altındaki görevleri kabul etsin."** Politikada tutar, risk veya kalite eşiği yoktur. İş kriterinizi kendiniz
kontrol edin ve belirli Task kimlikleri için `task-accept` adımını devredin. Kimsenin uygulamadığı bir eşik yerine bütün sınıfı
devretmeyin. Model görüşü, geçen test veya izin, iş kabulü değildir.

**"MCP salt okunur gözlemci olsun."** İlk kurulum politikası AI aktörüne model çağırma ve araç kullanma izni de verir. Onun için
`model-invocation` ve `agent-tool` üzerindeki şirket reddi onu gözlemci yapar **ama yerleşik ajanı da durdurur**. Yazma gruplarını ve
yürütme iznini geri alın, AI önerilerini `deckent policy upgrade --template current --rollback --only ai-proposals` ile kapatın, özel ve
rol izinlerini kontrol edin: "yönetilen grup yok" salt okunurluğu kanıtlamaz.

## Kurucu izinleri

Kuran kişinin yönetim izinleri eksikse doctor uyarır ve komutu yazar. İzinleri
`deckent init policy --scope SCOPE_ID --owner-baseline mcp-delegable,decision-steps --preview` ile önizleyin; `--apply` tam hücreleri
terminalinizdeki kartta gösterir. Sonuç `remaining` diyorsa yeniden çalıştırın. Havuz gibi paylaşılan kaynakların izinleri bütün
kapsamları içerir. `--owner-baseline none --apply` yönetilen kurallarınızı kaldırır, özel olanları korur.

Üç aile daha vardır; yalnız adı yazılan kişiye, yalnız seçilen kapsamda verilir ve hiçbir zaman varsayılan değildir:

- `hub-read`: Hub paketlerini inceleme, arama ve dışa aktarma.
- `hub-trust`: Hub kaynağı ekleme ve kaldırma, yenileme, kurma, güncelleme ve kaldırma. Her yazma yine kendi kartını açar.
- `operation-declare`: [belirsiz bir dış yazmayı kapatma](#belirsiz-bir-dış-yazmayı-kapatma).

Hub'da publish, yank ve revoke hiçbir ailede yoktur. Bunların hiçbiri araç çağrısı izinlerini veya izin kiplerini değiştirmez.

## Karar geçmişi ve bütünlük

Karar kaydı, kararın nasıl yetkilendirildiğini söyler: "Etkileşimli terminal" (`human-tty`), "Politika üzerinden AI" (`ai-policy`), "Sistem" ya da
"Kalıcı bir sınır izin verdi; kimseye sorulmadı". Eski kararlar bilinmeyebilir; onları insan kararı saymayın. **Boru veya SDK
üzerinden karar veren kişi `ai-policy` etiketi alır:** kayıtlı kişiyi ve kuralı kontrol edin. Etiket, iş sonucu hakkında bir şey söylemez.

```sh
deckent audit verify --scope SCOPE_ID --json
deckent audit verify --scope SCOPE_ID --export-checkpoint > checkpoint.json
deckent audit verify --scope SCOPE_ID --checkpoint checkpoint.json --json
deckent audit rebaseline --scope SCOPE_ID --reason "Reviewed authority change" --json
```

Verify, eşleşme dışındaki her durumda sıfır dışı çıkar; durum bilinmiyorsa veya kontrol noktası yoksa da. Hiçbir şeyi onarmaz.
**Dışa aktarılan kontrol noktalarını hesabın dışında saklayın.** Aynı hesapta bütün yerel işaretleri ve kontrol noktalarını silen biri
kurulumu yeni gibi gösterebilir. Rebaseline'ı yalnız nedeni araştırdıktan sonra yapın: terminaldeki kişinin işidir, yeni bir referans
koyar, geçmişin güvenli olduğunu kanıtlamaz ve daha önce dışa aktarılan kontrol noktaları artık eşleşmez. Bkz.
[denetim sınırları](architecture-overview.tr.md#audit-bütünlüğü-ve-pull-witness).

## Uyum raporu neyi kanıtlar

Kaynak kopyasında `npm run report:ai-floor`, [Markdown](reports/ai-floor-compliance.md) ve
[JSON](reports/ai-floor-compliance.json) raporlarını ve bu sayfadaki taban tablosunu yeniden üretir; `npm run report:ai-floor -- --check`
yalnız kontrol eder. CI, ihlalde (`İHLAL`) veya farkta kırılır. Beklenen sonuçlar üretimdeki taban fonksiyonundan alınmaz.

Rapor, politika değerlendiricisini örnek kimlik, kaynak ve yollarla sınar. Gerçek terminali, servisi, sır deposunu, OS yalıtımını veya
ERP'yi sınamaz ve iş sonuçlarının kabulü değildir.

Kaynaklar: [değerlendirici](../src/domain/core/policy/internal/evaluate.ts), [karar adımları](../src/domain/core/policy/internal/decision-step.ts),
[çalışma ve görev kararları](../src/engine/core/runs/internal/decision-approval.ts), [AI'a kapalı kartlar](../src/domain/core/approval/internal/ai-cells.ts),
[devir](../src/engine/core/approval/internal/delegations.ts), [beyan](../src/engine/core/effect-declaration/internal/broker.ts),
[ilk kurulum politikası](../src/domain/core/policy-template/internal/first-run-template.ts).
