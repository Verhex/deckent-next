# Politika ve AI: kullanıcı ve yönetici kılavuzu

[English](policy-and-ai.md) · [Mimari](architecture-overview.tr.md) · [Uyum raporu](reports/ai-floor-compliance.md)

Kaynakla son karşılaştırma: 2026-11-17. Politika, doğrulanmış aktörün hangi kapsamda hangi kaynak üzerinde
hangi eylemi yapabileceğini belirler. İzin (yetki kuralı), uygulamanın eylemi değerlendirmesine
izin verir; durum kontrolü, onay, yalıtım, kabul kriteri ve kalıcı etki kanıtını kaldırmaz.
Yönetici yalnız kendisinde bulunan yetkiyi devreder. AI aktör yetki yönetimi yapamaz.

## İnsan ve AI aktörler

| Giriş | Kimlik ve kararın anlamı |
|---|---|
| İnsan terminali / CLI | Doğrulanmış OS kullanıcısı (`os-user`), servisçe doğrulanan etkileşimli kontrol terminaliyle insan kararı verebilir. Yalnız TTY bayrağı yeterli değildir. |
| Etkileşimsiz CLI / SDK | Taşıma adı insan kanıtı değildir. Etkileşimsiz karar açık aktör/eylem hücresi ister. Workload veya token-verified kimlik AI sayılır. |
| MCP | Daima ayrı AI aktör: issuer `<host>/mcp`, aynı OS subject, workload güvencesi. Eski MCP kimliği `os-user` dese de AI kalır. Owner yetkisi MCP yetkisine dönüşmez. |
| SDK / yerel servis | Aynı doğrulanmış kimlik, politika ve uygulama kapılarını kullanır. İstemcinin yazdığı kimlik, persona veya channel bilgisi yetki vermez. |

Aktör sınıflaması [principal.ts](../src/domain/core/principal/internal/principal.ts) içindedir.
Servis tanıklığı bağlantı eşini, kontrol terminalini ve süreç kimliğini kontrol eder; biyolojik
insan varlığını kanıtlamaz. Owner'ın OS hesabında çalışan ajan PTY üretebilir veya o hesabın
dosyalarına erişebilir. Ayrı OS kimliği, sırların korunması ve gerçek yalıtım alanı sınırı önemlidir;
politika hesap yalıtımı değildir.

## Önceki iş kartı ne zaman etkiler?

Kalıcı izniniz varsa farklı işler art arda başlayabilir. Normal biten bir sohbetten sonra
önceki iş hâlâ çalışıyorsa başka bir nedenle açılan kartta bir bilgi satırı görürsünüz.
Bitmiş, farklı işler gösterilmez. Yapay zekâ önerileri ve diğer onay kuralları geçerliliğini korur.

Aynı kapsamda sonucu belirsiz bir iş, kesilen veya iptal edilen bir sohbet turunun kabul
edilmiş işi ya da kayıtlı istek özeti aynı olan kabul edilmiş bir iş varsa Deckent açık
onay ister. Önceki satın almayı karttaki komutla kontrol edin. Yalnızca ikinci bir satın
alma istiyorsanız onaylayın. Onay yalnızca kartta gösterilen riskleri gördüğünüzü kaydeder.
İncelediğiniz işin bitmesi tek başına yeni kart gerektirmez.
Ret, süre aşımı veya kontrol komutu bunu yapmaz. Yeni bir belirsizlikte tekrar onay gerekir.

Servis, işin kabul yanıtını beklerken bile kesinti bildirimini hemen dikkate alır.
Sohbetin normal bittiğini kaydetmeden önce son iletinin bağlantıya yazılmasını bekler.
Yazma başarısız olursa önceki iş bir sonraki onay kartında görünür. Yazmanın başarılı
olması iletiyi okuduğunuzu göstermez. Tekrar istemeden önce kayıtlı işi kontrol edin.

Deckent sohbet turunun normal bittiğini kaydedene kadar kalıcı izniniz olsa bile
başka bir ekrandan verdiğiniz farklı bir iş için onay ister. Kartta gösterilemeyen işlerin
sayısı yazılır. Bu işler sonraki istekte yeniden uyarı doğurabilir. Yanıtınızdan
sonra yeni bir risk doğarsa kart yenilenebilir. Örneğin planlanmadan önce gördüğünüz
sipariş daha sonra onaylanır ama kabul makbuzu yazılamazsa yeniden kontrol gerekir. Yalnızca bir
belirsizliğin çözülmesi onayınızı geçersiz kılmaz.

## Devredilemeyen yetki tabanı

Sürümlü güvenlik tabanı, açık allow ve full-access tercihi dahil sıradan izinlerden önce
uygulanır. AI sonucu `deny / AI_NON_DELEGABLE` olur. İnsan için de politika yetkisi ve ilgili
tanıklı onay gerekir. Aşağıdaki sınırlar politika kuralı ekleyerek devredilebilir hale gelmez.

Tablo, uyum raporunun bağımsız floor envanterinden üretilir; envanter
[ai-floor.ts](../src/domain/core/policy/internal/ai-floor.ts) kaynağından aktarılmıştır.
Mutasyon ve future-action örnekleri açık uçlu korumaları temsil eder; yalnız yayımlanmış
vocabulary (eylem sözlüğü), uygulanmış açık operasyonları gösterir. Ayar kuralı boş/kök yazımı,
dizi elemanları, alt yolları ve `terminal`, `terminal.shell`, `terminal.fetch` gibi bütün nesneyi
değiştiren üst yolları da kapsar; yalnız benzer başlayan adlar eşleşmez.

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

Yeniden bağlama, kurulum onarımından ayrıdır (owner 2026-11-12, 79/88/92/94). `init identity --keep`
device-only onarımını politika veya terminal tanığı olmadan herkese açar. Taşınmış/kopyalanmış kurulumu kabul
etmek için kişi veya politika dosyasında doğrudan açık izin gerekir: adlandırılmış kimlik, açık `rebind` eylemi,
`installation` kaynağı, `moved` içeren kimlik dizisi ve `scopes: "all"`. Roller izin vermez; her kapsamda eşleşen
ret, kısıtlama ve onay gerektiren kurallar yalnız dosya kuralı yolunu kapatır. Beta.2'de ret veya kurum politikası
kişiyi veya device-only onarımını engellemez. Varsayılan veya şablon bu kuralı yazmaz. `init identity --new` açık kalır.
Politika dosyası kopyayla taşınır ve aynı hesapta çalışan süreç onu düzenleyebilir. Beta.2, beta.2.1 ve beta.2.2 sınıf/dayanağı
yalnız çıktıda gösterir; beta.2.3 bunları yeniden bağlama denetim kaydına da yazar; kalıcı kayıt işletim sistemi hesabı ve zamanı tutar. macOS sade proje istisnası ve kopya/zayıf
bağ, anlık görüntü, doğrudan dosya düzenleme ve eski sürüme dönüş sınırları
[Kurulumun konumu değiştiğinde](known-limits.tr.md#kurulumun-konumu-değiştiğinde) bölümündedir.


Kart kararında ayrıca uygulama kapısı vardır: AI/etkileşimsiz çağıran, `edit-floor`,
`edit-authority`, `mcp-floor`, yetki etkili kart, korunan ayar kartı, araç riski bildirilmemiş
kart veya olguları bilinmeyen eski kart için allow veremez. Bu son durumlar
`AI_AUTHORITY_NON_DELEGABLE` ile reddedilir; hepsi basit değerlendirici kaynak hücresi değildir.
Tanıklı insan yolu ve mevcut güvence kontrolleri gerekir. AI korunan çağrıyı oturumluk/kalıcı
izin diye hatırlatarak tabanı aşamaz. Rapor saf politika hücrelerini kapsar; uygulama kartı
korumaları ayrı güvenlik testleriyle sınanır.

## Neler devredilebilir

Bir hücre **kimlik (issuer + subject) × eylem × kaynak türü/kimliği × kapsam** seçer.
Rol ve rol bağları aynı hücreleri sağlar; istekte rol adı yazmak yetki vermez. Önce ret ve
kısıtlama, sonra `require-approval`, sonra allow uygulanır; izin yoksa ret gelir. Kapsam
üyeliği de gerekir. `delegationWithin`, değiştirme ve geri alma dahil yönetimin dokunduğu her
hücreyi sınar; onay gereğini koşulsuz allow'a çeviremez, yöneticinin kendi kısıtını kaldıramaz.

| Adım | Gerekli politika hücresi ve diğer kontroller |
|---|---|
| Başarısızlıktan sonra devam / kapatma | Açık `run-decision` / çalışma kimliği / `resume` veya `close`; ayrıca `run/reserve` veya `run/cancel`. Durum ve revision geçişe izin vermeli. |
| Görevi kabul / ret | Açık `task-decision` / Task kimliği / `accept` veya `reject`; ayrıca `attempt` `evaluate`. AI isteği yine komuta bağlı onay kartı açar; kararı approval `decide` ve eşleşen görev adımı ister. Kabul kriterleri korunur. |
| Görev sorusunu yanıtlama | Açık `task-decision` / Task kimliği / `answer`; ayrıca `attempt` `evaluate`. Bekleyen soru, yanıt ve revision doğrulanır. |
| Sıradan onay | Açık `approval` / onay kimliği / `decide`; güncel politika, oturum, istek özeti, süre, görev ayrılığı ve güvence. Korunan/riski bilinmeyen kartlar tabanda kalır. |
| Operator hold durdurma / sürdürme | Sıradan operatör kontrolü `run/cancel` veya `run/reserve` kullanır; başarısızlıktan devam ayrı karar adımıdır. |
| Tutulan sağlayıcı harcamasını uzlaştırma (settle, release, write-off) | `provider-spend-account/reconcile`, eski v1 harcama izinleri dahil bütün AI aktörleri için kod tabanıdır (owner Q-SPEND (b), 2026-10-26). Kişi yönetilen uzlaştırma yolunu kullanır; olağan çağrı hesaplaşması içeride devam eder. |
| API bütçesini oluşturma, değiştirme ya da dondurmasını kaldırma; tutulan harcamayı uzlaştırma | `provider-spend-account/budget-revision` (ve `reconcile`) politika hücreleridir; MCP dışındaki her çağıran (CLI, terminal, SDK) ayrıca deckent servisinde kişinin terminal tanığına ihtiyaç duyar (2026-10-27): kabuktaki bir AI aracı, CI, boru ya da `--json` `AUTHORITY_WITNESS_REQUIRED` ile reddedilir ve hiçbir şey değişmez. Bir MCP istemcisini politika izni belirler (bütçe değişikliği tabanda değildir). |
| Admission, operasyon, havuz, model, diğer harcama eylemleri, iş hedefi | `deckent policy vocabulary --json` sözlüğündeki sıradan hücreler. Tabanda olmamak, her taşımanın eylemi sunduğunu veya uygulamanın izin verdiğini garanti etmez. |

Karar adımında allow, aktörü ve eylemi açıkça adlandırmalıdır: `principals: "all"` veya
`actions: "all"` adım devretmez. Kaynak kimliği/kapsam seçilebilir; en dar kümeyi kullanın.
Genel `evaluate` veya `reserve`, kabul veya başarısızlıktan devam yetkisi değildir.

Yeni ilk kurulum politikası kuran insana yetki, MCP aktörüne gözlem kurallarını ve şablon v19'dan
beri (owner 2026-11-05) kurulu kapsamda kişinin kendi araç kurallarını verir: model çağrısı, okuma ve
karalama araçları, kartın arkasında düzenleme/kabuk araçları ve bunların üç operasyonu. Şablon v20'den
beri (owner 2026-11-09) aktör bir çalışma ve üç ayardan birini (`language`, `output_mode`,
`terminal.responseStyle`) de önerebilir; ikisi de moda açık olmayan `require-approval` kuralıdır, bu
yüzden kişinin `/do` plan kartı ya da `/config` önce/sonra kartı her modda açılır; önerilen çalışmanın
havuzu ve iş hedefi `allow`'dur (o kart olmadan etkisizdir). Mevcut kurulumlar bu dört kuralı bir sonraki
servis başlangıcında bir kez ve denetim kaydıyla alır; hücresinin tamamını aktörün tek bir izninin (rol
bağlaması da) zaten kapsadığı kural hariç. `/policy` onları kapatıp açmak için tek bir **Yapay zekâ önerileri**
satırında gösterir ve onları kapsayan mevcut izni adlandırır. Yerel ajan ve
dış MCP istemcileri bu aktörü paylaşır. Varsayılanda AI karar adımı, başka yapılandırma, sır, politika,
yedek veya kaldırma yetkisi devredilmez. Mevcut özel kurulumlar kendi
izinlerini korur; yükseltme önizlemesi sıfırlama veya yetki verme değildir.

## İsteğe bağlı kalıcı yapay zekâ yürütme izinleri (aile 21)

İlk kurulum şablonu, öneri kurallarını içeren baseline v20’dir; kalıcı yapay zekâ
yürütme izni içermez. Düz politika kurulumu, sihirbaz ve bağlama aynı baseline’ı
kullanır; tanıksız verilen profiller aynı yetki sınırında kalır. Terminaldeki kişi
aile 21’i ayrıca ekleyebilir: kurulu kapsamda açık MCP kimliğine üç kural: `run/reserve`,
`run/cancel` ve `attempt/execute,evaluate,read-output,recover-output`. Sahiplik koşulu
yoktur: aynı yapay zekâ kimliği MCP araçlarıyla senin veya başka aktörün aynı kapsamdaki
işlerinde de bu izinleri kullanabilir; eski takılmış işi başlatmayı deneyebilir, çıktı
okuyabilir, yama hazırlayabilir, iptal isteyebilir ve işi beklemeye alabilir. Servis eski
takılmış yapay zekâ işlerini kendiliğinden başlatmaz. Servis yeniden başlamadan önce
onaylanmış ama başlamamış öneri yeniden önerilmelidir; iş kaydı varsa önce iptal edilir.
Henüz cevaplanmamış eski kart, güncel kontroller geçerliyken yeni servis oturumunda
taze bir cevapla onaylanabilir.

Ajan işareti bulunmayan kişinin etkileşimli terminalinde `deckent init`, kurulu ilk
politikayı okuduktan sonra ve başlangıç izinlerinden önce ayrı bir yürütme izni kartı
sunar. Tam gövde yapay zekâ kimliğini, kapsamları, izin hücrelerini ve geri alma
komutunu gösterir. Geçmişte hiç verilmediği doğrulanırsa **İzni ver ve devam et**;
önceki geri alma doğrulanırsa veya geçmiş doğrulanamazsa **Şimdi değil** seçilidir ve
nedeni söylenir. Yalnız **Şimdi değil** cevabı saklanmaz; sonraki kurulum yeniden
sorabilir. Esc ve Ctrl+C izin vermeden devam eder. Betikler, yapay zekâ işaretli
terminaller, `--yes` ve `--json` bu kartı onaylamaz. Kabul mevcut tanıklı yönetici
yolunu ve önizlemenin tam sürümünü kullanır; değişmiş veya belirsiz sonuç yeniden
denenmeden bildirilir.

Önceki izin durumu doğrulanamadığında (eski veya profil tabanlı kurulum, taşınmış proje ya da hasarlı arşiv) kart "Şimdi değil" seçeneğini öne çıkarır.

Başlangıç aile 21’i eklemez ve geri alınmış v20 öneri izinlerini yeniden açmaz. Mevcut kurulumlara başlangıçta v21 yürütme izni eklenmez. Kişi
`deckent init policy --scope SCOPE_ID --upgrade --preview` ile yapay zekâ kimliğini,
kapsamları, hücreleri, çakışmaları ve mevcut izin kapsamını inceler; kendi terminalinde
çıktıdaki tam uygulama komutunu ve `--expect` değerini kullanır. Elle kurulmuş politika
için kişi açıkça adlandırılır. Yetkili yöneticinin diğer yolu
`deckent policy upgrade --template current --scope SCOPE_ID`, ardından `--apply
--expect REVISION` adımıdır. Kart çizebilen etkileşimli kişi terminalinde aile 21
ekleyen metin çıktılı uygulama, diğer aileler dahil tüm planı kartta gösterir.
Aynı terminalde `--json` doğrudan uygulama yolunu izler. `TERM=dumb` düz çıktı kullanır.
Kart, geçmişin planın izin eklediği kapsamların her birinde iznin hiç verilmediğini
kanıtlaması halinde izin verme seçeneğini öne alır. Bu kapsamların herhangi birinde
izin geri alınmışsa veya geçmiş doğrulanamıyorsa kart mevcut politikayı koruma
seçeneğini öne alır ve nedeni gösterir. Normal önizleme arşivi okur. Kart ayrıca
doğrulanmış ilk yayını kullanabilir. Kişi seçimi değiştirip Enter ile onaylayabilir.
Ret veya iptalde politika ve arşiv korunur. Yayından önce plan veya revizyon
değişirse komut yeni önizleme ister. Yapay zekâ uygulayamaz veya geri alamaz.
Aynı kimlikli değiştirilmiş kurallar ve özel yasaklar gösterilir, üzerlerine yazılmaz. İzin veya rol kapsamı bir yasağı ya da onay
gereğini aşmaz.

Yetkili yükseltmede `--only ai-execution` yalnız üç yürütme kuralını,
`--only ai-proposals` yalnız v20 ailesini seçer. Installer yükseltmesi baseline veya
system-row güncellemesini önce, aile 21’i kendi sürüm-21 arşiv anahtarıyla ayrıca
yayımlar. Bu iki yayın birlikte atomik değildir: ikinci adım ancak ilk adımın sonucu
doğrulandıktan sonra, doğrulanmış durum üzerinde başlar. Araya başka bir yazım girerse
çakışma oluşur. İkinci adımın yazılmadığı veya yazım öncesinde reddedildiği kanıtlanırsa
baseline kalır; eksik izni eklemeden önce yeniden önizle. Kesilen yazım aynı arşiv
anahtarıyla uzlaştırılır: uygulandığı kanıtlanmışsa izin eklenmiştir; bilinmeyen sonuç
iznin eklenmediği anlamına gelmez. Yeniden denemeden önce saklanan kanıtı incele;
kendiliğinden tekrar yazım yapılmaz.
Elle düzenleme, verilen profil veya eski adayın birleşik yayını, yönetilen aile-21
kaynağını kanıtlamaz; geri alma soy zincirini kanıtlayamıyorsa yetkili politika
düzenleme yolunu kullan.

`deckent policy upgrade --template current --scope SCOPE_ID --rollback --preview`, hiçbir şey yazmadan güncel geri çekme kapsamlarını listeler.
CLI ve `/policy` tam kimlikleri ayrı satırlarda, tırnak içinde gösterir; görünmez ve yön değiştiren karakterler kaçış dizileriyle görünür olur.
Saklanan kısa kart yalnız kapsam sayısını ve güncel okuma komutunu belirtir; geçmiş bir listenin konumunu iddia etmez.

`deckent policy upgrade --template current --scope SCOPE_ID --rollback`, kişinin
mevcut onay yoluyla yalnız değiştirilmemiş ve yönetilen kaynağı kanıtlanmış v21
yürütme kurallarını kaldırır. Birkaç kapsam için eklenmiş yönetilen kural, `SCOPE_ID`
dışındakiler dahil bütün kapsamlarıyla kaldırılır; önizleme ve karar kartı bunları söyler.
Kişinin güncel devir yetkisi etkilenen her kapsamı karşılamalıdır; herhangi birinde
eksik izin, deny veya restriction varsa bütün kaldırma yazım yapılmadan reddedilir.
Her kuralın yönetilen eklemesine ait kalıcı kanıt gerekir. Bugünkü kapsam ayarını
değiştirmek, önceden eklenen kuralın etkileyeceği kapsamları daraltmaz.
V20 önerilerini, havuz/hedef kullanımını ve önceki bütün
kuralları korur. **Yapay zekâ önerileri** satırı v20'de kalır; komut satırında bu aile
`--rollback --only ai-proposals` ile geri alınır. Kapatılan öneriler yeniden başlangıçta
açılmaz. Özel veya rol izinleri aynı hücreleri hâlâ karşılayabilir; kalan yetkiyi
inceleyin. Geri alma geçmiş etkileri geri almaz, çalışan işi öldürmez; eski program
sürümüne dönmek politika iznini geri almaz. İki aile de deneme iptal/bırakma/uzlaştırma,
entegrasyon/benimseme, politika yönetimi, sır veya ek karar adımı izni vermez. Doğrudan
yama hazırlama ayrı kapasite bırakma adımında reddedilebilir; değerlendirme için yama
hazırlama bu bırakmanın başarısını vaat etmez. Görev, hedef, havuz, model, araç, şirket,
onay ve işçi modu kontrolleri sürer.

## Mevcut yüzeylerle inceleme, yetki verme ve geri alma

Kurulu projeden çalıştırın. `SCOPE_ID`, `GROUP_ID`, `PREVIEW_DIGEST` ve izin kimlikleri yer
tutucudur; kurulumunuzda incelediğiniz gerçek değerlerle değiştirin. Yazımlar yöneticinin
kendi yetkisini ve etkileşimli onayını ister. Uygulamadan önce inceleyin.

```sh
deckent policy vocabulary --json
deckent policy status --scope SCOPE_ID --json
deckent policy mcp list --scope SCOPE_ID --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp grant --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --preview --json
deckent policy mcp revoke --scope SCOPE_ID --group GROUP_ID --apply --expect PREVIEW_DIGEST --json
```

Her eylemin taze önizleme özetini kullanın. Bayat görünüm, eksik yetki, taban çatışması veya son
yönetici ihlali değişikliği reddeder. Terminal `/policy` paneli aynı kayıtlı MCP gruplarını ve
önizleme/onay yolunu sunar; genel politika editörü değildir. Grupları ve etkin durumu kopya
örnekten değil `list` çıktısından alın. Geri alma yalnız grubun yönettiği izinleri kaldırır;
özel/rol izinleri eyleme izin vermeyi sürdürebilir. Ardından **effective** (etkin) durumu
inceleyin. Geri alma geçmiş etkileri silmez.
beta.2.1’den beri MCP izin sonucu, “her zaman sor” işaretli bir aracın her kipte
her çağrıda onay istediğini belirtir. Çağrılar denetim kaydına yazılır.

Politika onay kartının 2048 karakter sınırı korunur. Yapay zekâ kimliğine izin veren
veya iznini genişleten değişiklikler önce gösterilir; diğer satırlar gönderilen sırayı
korur. Değişiklik yine gönderilen sırayla uygulanır. Satırları sayan veya kesen kart,
kaç değişikliğin tam gösterilmediğini söyler ve cevaplamadan önce değişikliğin tamamını
incelemenizi ister. Yalnız yapay zekâ satırları bile karta sığmayabilir; kart bütün
izinleri gösterme garantisi değildir. Yukarıdaki iki yükseltme önizlemesi her değişiklik
satırını gösterir; satır içinde değerler 48 karaktere, listeler altı öğe ve kalan sayısına
kısaltılır. Genişlik açıklaması mühürlü kartta ancak değişiklikten sonra tamamı sığarsa eklenir.

Kalıcı araç izinleri ve şablon bakımı ayrı komutlardır:

```sh
deckent policy grants --mine --scope SCOPE_ID --json
deckent policy revoke STANDING_GRANT_ID --scope SCOPE_ID --json
deckent policy upgrade --template current --scope SCOPE_ID --preview --json
```

`grants` (`--mine` ile ya da onsuz) bütün devir hücrelerini değil, kendi kalıcı araç onaylarınızı listeler; herkesin
onayları (`deckent policy grants --all [--after PAGE_MARK]`) verilebilir okuma eylemi `policy`/`inspect-standing-grants` ister
(ilk kurulum şablonu v13 bunu kuran kişiye verir; bir politika kuralı adlandırmadıkça hiçbir AI aktörü almaz). Önce politika karar
verir; eylem yoksa komut `CLI_POLICY_GRANTS_ALL_UNAVAILABLE` ile reddeder ve başka hiçbir şey okumaz. İzin varsa sınırlı bir sayfa
gösterir (kişi, kural, araç, maskelenmiş desen, kapsam, başlangıç: kuralı oluşturan mühürlü denetim değişikliği, elle yazılmış
kural için "—") ve sonraki sayfanın komutunu verir.
Kendi terminalinizde `deckent policy` scope özetini (yöneticiler, kalıcı onaylarınız, AI adımları ve MCP grupları açık/kapalı)
gösterir; `deckent policy mcp` / `deckent policy delegations` ile grup ya da adım seçer, değişikliğin önizlemesini kartta
okur ve yukarıdaki komutlarla aynı yönetilen değişiklikle uygularsınız.
`policy revoke` rastgele politika iznini değil, bu kayıtlardan birini kaldırır.
Kaldırma tüm kapsamları etkiler ve `--yes` ile de terminal gerektirir. Kural tek önizlemeye sığmıyorsa
`--yes --json` çıktısı `revoked: false` ile birlikte kodu, nedeni ve sonraki adımı (`nextStep`) verir.
Politika yöneticisiyseniz işaretsiz bir terminalde `deckent policy revoke <id> --scope <scope> --review`
komutunu `--yes` ve `--json` olmadan kendiniz çalıştırın. Sayfaları Enter ile ilerletin, durmak için q yazıp
Enter’a basın. Son sayfada kuralı korumak için yanıtı boş bırakın, kaldırmak için gösterilen sekiz karakteri
yazın. Parmak izi, dil ve satır sonları dahil ekranda gösterilen kural metnine ve politika sürümüne bağlıdır.
Eşleşme olmazsa veya bunlar değişirse işlem durur. Terminal küçükse büyütüp komutu `--review` ile
yeniden çalıştırın. İnceleme bitene kadar terminal boyutunu değiştirmeyin.

## Kipleri açmak ve sağlayıcı anahtarlarını paylaşmak

İki eylem kişinin kendi terminalinde kalır. `deckent init policy --scope <id> --modes <list>|none` kurulum sahibi için tam otomatik
ve tam erişim kiplerini açar ya da kapatır; yapay zekâ araçları, borular ve CI yapamaz. Sağlayıcı anahtarları ana kasada
(kurulumun kasası) ya da proje kasasındadır. Terminal dışında `deckent secret set NAME` için `--main` ya da `--project` gerekir. Ana
kasa anahtarı bir projede yalnız izinle kullanılır: solo terminalde kart ya da `deckent secret grant NAME --scope <id>`. Proje
anahtarları yalnız referans tutan bir `.deck` dosyası ister. Sınırlar (native macOS ve Windows'ta terminal tanığı yok, alpha.50'ye
dönüş) [bilinen sınırlar](known-limits.tr.md) belgesindedir.

## İnsan adımlarını AI aktörüne devretme

CLI ve terminal `/policy` → **Yapay zekâya devir** bölümü tek sürümlü komutu kullanır.
Önce listeleyin; aynı envanterden adımı seçin ve y/N kartındaki aktör, kapsam, kaynak sınıfı/kimliği
ve politika revizyonunu inceleyin. CLI kartı ok tuşlarıyla ya da `y`/`n` ile yanıtlanır (değişiklik görünümü yeniden okur,
kart tam onu gösterir); terminal kartı yalnız `y` ile onaylar.
Terminal kartında Enter, N ve Escape vazgeçer. Yazım doğrulanmış etkileşimli girdi/çıktı ister;
`--yes` geçişi yoktur. SDK `inspectConfiguredDecisionDelegations(root, query, options)` yalnız
okur. MCP yazma veya yeni karar aracı sunulmaz.

```sh
deckent policy delegations --scope SCOPE_ID --json
deckent policy delegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy undelegate --scope SCOPE_ID --step run-resume --resource RUN_ID --actor mcp
deckent policy delegate --scope SCOPE_ID --step task-accept --resource TASK_ID
```

Adımlar `run-resume`, `run-close`, `task-accept`, `task-reject`, `task-answer` ve
`approval-decide` olur. Varsayılan ve desteklenen tek `--actor`, doğrulanmış insanın MCP
kimliğine bağlı `mcp` değeridir. `--resource` hücreyi tek çalışma, Task veya onay kimliğine daraltır;
yalnız o kapsamdaki bütün kaynak sınıfını devretmek istediğinizde kaldırın. Terminal bölümü
kapsamın bütün sınıfını kullanır. Korunan adımlar listelenmez, korunan onay kimlikleri reddedilir;
sınıfın bütünü devredilse de taban uygulanır. Diğer yürütme/onay hücreleri ayrıca bulunmalıdır;
bu komut onları örtük olarak vermez.

Liste **yönetilen izin** ile **etkin izni** ayırır. Undelegate yalnız aynı kapsam, adım ve
kaynak seçiminin yönetilen kuralını kaldırır; özel veya rol kuralı adıma izin vermeyi sürdürebilir.
Eşzamanlı politika değişimi eski kartı reddeder; tekrar inceleyip onaylayın. Uygulanan her değişiklik
`policy.administer@1`, beklenen revizyon, onay, yetki sınırı, denetim ve arşiv yolundan geçer;
onay/denetim insana ait granter kimliğini kaydeder. Genel `deckent operation execute` ve açık SDK
yürütmesi `policy.administer@1` işlemini hâlâ `OPERATION_SURFACE_RESTRICTED` ile reddeder.
Korunan yetki dosyalarını elle düzenlemeyin.

## Örnekler ve sınırları

**“AI kendi başarısız çalışmalarını sürdürsün.”** AI kimliğini, kapsamı ve önceden incelenmiş çalışma
kimliklerini seçin. Aşağıdaki JSON, özel devir komutunun ürettiği hücreyi açıklar;
çalıştırılabilir CLI girdisi değildir. `run/reserve` ayrıca verilmelidir; undelegate aynı
kaynak seçimiyle yönetilen izni kaldırır. Dinamik “kendi çalışmaları” koşulu veya gelecekteki çalışma
kimliklerine otomatik devir yoktur.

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

Gerekli hücreler verildikten sonra mevcut CLI geçişi
`deckent run resume --scope SCOPE_ID --id RUN_ID --command-id COMMAND_ID --expected-revision REVISION --json`
olur. Komut çağıran CLI aktörünü kullanır; MCP kimliğine bürünmez. Tanıklı insan, AI devir
hücresi olmadan devam edebilir; ortak AI girişi açık hücre ister.

**“AI N tutarının altındaki görevleri kabul etsin.”** Politika hücresinde sayısal tutar/risk/
kalite eşiği koşulu yoktur. İş kriterini ayrıca tanımlayın, kalıcı kanıtı inceleyin; belirli
Task kimlikleri için `task-decision/accept` seçin, deneme `evaluate` ve approval `decide`
yetkilerini de sağlayın. Uygulanmayan eşik yerine wildcard kullanmayın. AI kabul/ret isteği
yine kartından geçer; model görüşü, test başarısı veya politika allow tek başına iş kabulü
değildir. Mevcut CLI:
`deckent task accept --scope SCOPE_ID --run RUN_ID --task TASK_ID --command-id COMMAND_ID --expected-revision REVISION --json`
(`reject` aynı bayrakları alır). Onay inceleme/kararları sürümlü JSON kullanır; örneğin
`deckent approval inspect --input approval-query.json --json`; sorgu şekli
`{"schemaVersion":1,"scopeId":"SCOPE_ID","approvalId":"APPROVAL_ID"}` olur.

**“MCP salt okunur gözlemci olsun.”** Şablon v19'dan beri ilk kurulum politikası MCP aktörüne model
çağırma ve ajan araçlarını da açar; MCP aktörü için `model-invocation` ve `agent-tool` üzerindeki şirket
deny'ı onu gözlemci tutar ama yerel ajanı da durdurur; kendi kartınızla `deckent policy upgrade --template current --rollback --only ai-proposals` tam olarak en yeni (v20 öneri) AI aktörü kurallarını kaldırır (yeni kurulumlarda da). `policy mcp list` çıktısını inceleyip
yazma grubu vermeyin. Mevcut kurulumda istenmeyen her yönetilen grubu
yukarıdaki önizleme/uygulama yoluyla kaldırın; özel/rol izinlerini de inceleyin. Başka
izinler varsa “yönetilen grup yok” salt okunurluk kanıtı değildir. Araç keşfi yetki değildir;
sıradan inceleme de uygun kapsam ve izin ister. MCP onay-karar aracı sunmaz.

## Karar geçmişi ve bütünlük

Karar kaydı v4, `deciderClass` taşır: `human-tty`, `ai-policy` veya `system`. Arayüz
“Etkileşimli terminal”, “politika üzerinden AI” veya “Sistem” gösterir; eski kararın sınıfı
bilinmeyebilir ve insan diye etiketlenmez. Kayıt aktörü, gerekçeyi, istek bağını ve politika
revision'ını da korur. Çalışma yaşam döngüsü kanıtı/audit, sınıfı ve kural veya onay kimliğini
kaydeder. Sınıf, kararın hangi yetki yolundan geldiğini anlatır; iş sonucunun doğruluğunu değil.

```sh
deckent audit verify --scope SCOPE_ID --json
deckent audit verify --scope SCOPE_ID --export-checkpoint > checkpoint.json
deckent audit verify --scope SCOPE_ID --checkpoint checkpoint.json --json
deckent audit rebaseline --scope SCOPE_ID --reason "Reviewed authority change" --json
```

Verify; bilinmiyor/erişilemiyor/checkpoint yok dahil eşleşmeyen her durumda sıfır dışı çıkar.
Okuma iyileştirme veya referans kaydı oluşturmaz. Politika/producer kayması, kırık zincir ve
bazı silmeler mühürlü kontrol noktalarıyla saptanır. Dışa aktarılan tanığı yazılabilir hesabın
dışında saklayın: aynı hesaba erişen saldırgan bütün marker ve kontrol noktaları kaldırırsa
yerel görünüm yeni kurulum gibi olabilir. Rebaseline, sebep araştırıldıktan sonra yapılan,
AI tabanında bulunan tanıklı insan y/N işlemidir; yeni referans kurar, geçmişi güvenli ilan
etmez. Donanımla korunan FIDO2 onayı ve imzalı politika paketleri beta sonrası iştir, bugünkü
koruma değildir. [denetim sınırları](architecture-overview.tr.md#audit-bütünlüğü-ve-pull-witness).

## Uyum raporu neyi kanıtlar

Kilitli geliştirme bağımlılıkları olan kaynak checkout'ta `npm run report:ai-floor`,
[Markdown](reports/ai-floor-compliance.md) ve [JSON](reports/ai-floor-compliance.json) üretir;
`npm run report:ai-floor -- --check` yazmadan kaymayı reddeder. Buradaki ve İngilizce eşindeki
floor tablosu aynı iki dilli envanterden üretilir. Sözleşme testi CI'da tek `ai-floor:` özeti
yazar; herhangi bir `İHLAL` veya kaydedilmiş çıktıyla fark testi kırar. Beklenti üretim floor
fonksiyonundan bağımsızdır; sır korumasını silen yalıtılmış kaynak-yükleyici mutasyonu ihlal
üretmeli ve sıfır dışı çıkmalıdır.

Yayımlanmış her eylem ve floor ailesi; hücresiz AI, açık izinli AI ve insan `os-user`
fixture'ı ile değerlendirilir; eski MCP, workload ve token aktörleri de sınanır. Açık adım
testleri wildcard/yok/geri alınmış/yanlış kapsam izinlerini, ret ve onay gereğini kapsar.
Açık uçlu kimlik ve ayar yolları sınır örnekleriyle temsil edilir. Bunlar saf değerlendirici
kontrolleridir; gerçek TTY, servis, sır deposu, OS yalıtımı, ERP veya canlı kabul kanıtı değildir.
Uygulama kartı güvenliği ayrıca sınanır. Dogfood'da Git testleri bir adapter'ın kanıtıdır;
müşteri ERP/CRM sonucunu aynı kimlik/kapsam/operasyon/onay sözleşmeleriyle iş kriteri ve kalıcı
makbuz üzerinden kabul eder.

Komut kaynakları: [politika grants/status/upgrade](../src/surfaces/core/cli-approval/internal/policy-grants.ts),
[MCP politikası](../src/surfaces/core/cli-approval/internal/policy-mcp.ts), [çalışma](../src/surfaces/core/cli-run/internal/run.ts),
[Task](../src/surfaces/core/cli-task/internal/task.ts), [onay](../src/surfaces/core/cli-approval/internal/approvals.ts),
[denetim](../src/surfaces/core/cli-admin/internal/audit.ts). Karar kuralları:
[adım izni](../src/domain/core/policy/internal/decision-step.ts),
[yaşam döngüsü broker'ı](../src/engine/core/runs/internal/decision-approval.ts),
[kart yetkisi](../src/engine/core/approval/internal/application.ts).

Devir kaynakları: [CLI](../src/surfaces/core/cli-approval/internal/policy-delegations.ts), [application](../src/engine/core/approval/internal/delegations.ts), [inventory](../src/domain/core/policy/internal/delegations.ts).

## Yönetilen kurucu tabanı ve önceki MCP izinleri

Kurulum sahibi eksik kurucu hücrelerini
`deckent init policy --scope <scope> --owner-baseline mcp-delegable,decision-steps --preview`
ile görür. `--apply` gerçek kişinin tanıklı terminalinde tam hücreleri gösterir;
politika revizyonunu ve katalogdan türetilen planı bağlar. Mevcut kurulum yalnız bu
karttan sonra değişir. `--owner-baseline none --apply` bu kişinin yönetilen taban
kurallarını kaldırır; özel izinleri korur. Her parti politika değişikliği sınırına
uyar; `remaining` sonraki karta kalan hücreleri gösterir. Paylaşılan havuz ve model
kataloğu gibi kurulum hücreleri bütün kapsamları içerir.

İki kişiye özel aile aynı yolla uygulanır ama hiçbir zaman varsayılan değildir: `hub-read`
(`hub` inspect, search, export) ve `hub-trust` (`hub` sources.add, sources.remove,
refresh, install, update, uninstall); her biri yalnız adı verilen kişiye ve seçilen
kapsama yazılır (owner 2026-10-28). Publish, yank ve revoke hiçbir ailede değildir. Her
Hub yazması yine kendi kişi kartını açar; `hub` sources.add/remove AI tabanındadır, bu
yüzden hiçbir AI veya MCP aktörü kaynak değişikliğini tutamaz ya da devralamaz. Varsayılan
kurucu hücreleri eksikken doctor uyarır ve kartın komutunu yazar.

Taban, araç çağrısı izinlerini, izin kiplerini veya karar değerlendiricisini değiştirmez.
İşlemler erişilebilir kayıtlı katalogdan gelir; `surface: authority` tanımları dışarıda
kalır. Sonradan eklenen işlem yeni kart ister. Model çağrısı içeriğini silme varsayılan
model grubunda değildir; kişi ayrıca devredebilir. Varsayılan harcama/model MCP
grupları bütçe değişikliği veya model etkinleştirme izni vermez; ayrı yönetilen politika
bunları devredebilir. AI harcama **uzlaştırması** (settle, release, write-off) eski v1
harcama izni olsa da kod tabanıyla kapalıdır. Model çağrısının olağan hesaplaşması
mevcut iç yolundan devam eder. Enterprise AI finans ajanına Core değişmeden uzlaştırma
devredilemez; bütçe oluşturma/revizyonu ayrı politika kararıdır.

Önceki geniş MCP izinleri, kaldırılan katalog ve config hücreleriyle birlikte
`wider-earlier` görünür. Kişi karttan güncel gruba daraltabilir veya geri alabilir.
Dinamik işlem seçimleri içerik özetiyle kimliklenir ve sınırlı kurallara bölünür;
yeni işlem eski izni sessizce genişletmez. Bilinmeyen biçimde özel düzenlenmiş kural
çatışma kalır. Alpha.55'e dönmeden önce daraltılmış model/harcama/işlem grup kurallarını
yeni sürümde geri alın: eski okuyucu kuralları değerlendirebilir fakat grup düzenleyici
çatışma gösterebilir.
