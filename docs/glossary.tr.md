# deckent sözlüğü

[English](glossary.md) · [Mimariye genel bakış](architecture-overview.tr.md) · [README](../README.tr.md)

Bu terimler ürün davranışını açıklar. Bir kimlik, persona ya da izin modu tek başına erişim
vermez; kimlik ve yetki politikası denetimleri her zaman geçerlidir.

**Türkçe metin kuralları**

1. Komutlar, bayraklar, dosya adları, tanımlayıcılar, alan adları, hata kodları ve yer tutucular
   İngilizce kalır: `deckent checkpoint approve`, `/workers`, `policy.administer`, `POLICY_DENIED`, `{scopeId}`.
2. Cümle içinde aşağıdaki Türkçe karşılık kullanılır. Yardım metninde İngilizcesi ilk geçişte
   bir kez parantez içinde verilebilir: beceri (skill).
3. Her kavram için tek karşılık kullanılır. Ürün adı daima küçük harfle `deckent` yazılır.

| İngilizce terim | Türkçe karşılık |
|---|---|
| Runtime servisi / Runtime (servis) | deckent servisi / servis |
| checkpoint | kontrol noktası |
| admission registry | kabul kaydı |
| skill | beceri |
| sandbox, realm | yalıtım alanı (sıfat olarak: yalıtım; örneğin Yalıtım öz-testi) |
| registry | kayıt |
| ledger | defter |
| principal | kimlik |
| admin | yönetici |
| audit | denetim |
| worker / run | işçi / çalışma |
| Attempt | deneme |
| policy | politika |
| plugin | eklenti |
| receipt | makbuz |
| grant | izin |
| custody | sorumluluk |
| baseline | temel durum |
| witness | tanık |
| recovery / fence / dispatch | kurtarma / sınır işareti / dağıtım |
| start boundary | başlatma sınırı |
| work permit | iş izni |

Brain, Hub, workline, token (model birimi), MCP, CLI ve API değişmez. Kapsam, profil ve
bağlantı zaten Türkçedir. Aşağıda kavramların ürün içindeki anlamları açıklanır.

## Kapsam (scope)

Bir işlemin veri ve yetki sınırını belirleyen kimliktir. Yetki politikası, onay kayıtları,
yürütmeler ve harcama hesapları kapsama bağlıdır. `--scope my-project` bu kimliği seçer;
bir dosya yolu değildir ve işletim sistemi düzeyinde yalıtım oluşturmaz.

Yeni kişisel projenizde ilk yetki politikasını önizlerken `my-project` gibi sabit bir kimlik
seçin. Politikayı uygularken ve bütçeyi yönetirken aynı kimliği kullanın. Mevcut kurulumda
ayarlarında tanımlı kapsam kimliğini kullanın. Terminalin varsayılanı `terminal.scopeId` değeridir;
`deckent --scope my-project` bu kapsamı açıkça seçer. [İlk oturum örneğine](../README.tr.md#adım-adım-ilk-oturum) bakın.

Hedeflenen kuruluş hiyerarşisi kurulum → şirket → isteğe bağlı tesis/birim → proje → oturumdur.
Kurulum barındırma ve güven sınırıdır; şirket bir veri kapsamıdır. Bu, mimari yöndür;
tüm yönetim yüzeylerinin bugün sunulduğu anlamına gelmez.

## Yalıtım alanı

İşlemin çalıştığı, dosya sistemi, süreç ve ağ kısıtlarını içeren yapılandırılmış ortamdır.
Kabuk ortamı kayıtlı bir yalıtım uygulamasını ve yalıtım tutumunu seçer. Kapsam hangi işe
erişebileceğinizi, yalıtım alanı ise işin nerede ve nasıl çalışacağını sınırlar.

`require-sandbox`, yalıtım sağlanamazsa çalışmayı reddeder. `prefer-sandbox` ana makinede
çalışabilir; bu durum onay kartında görünür. Docker işçileri kendi konteyner ayarlarını
kullanır ve ana makinenin çekirdeğini paylaşır.

## Çalışma, görev ve deneme

- **Çalışma:** bağımlılıkları, sınırları ve genel sonucu olan bir görev grafiğinin kabul edilmiş yürütülmesidir.
- **Görev (Task):** bu grafikte girdisi ve kabul ölçütleri bulunan bir iş birimidir.
- **Deneme:** görevin işçiye, çalışma alanına ve saklanan kanıta bağlı tek çalıştırma denemesidir.

Bir Çalışma `/do` ile ya da beta.2.2'den beri işçi kaydı olan bir projede bir şeyi değiştirecek düz bir sohbet isteğiyle
önerilir; ikisi de aynı plan kartını açar ve aynı kabul ve onay kapılarından geçer.

Yeniden deneme politikası izin verirse bir görevin birden çok denemesi olabilir. İşçinin
sonlanması yalnız çalıştırma gözlemidir; işin kabulü ve teslimi ayrı adımlardır. Çalışma karar
veya kanıt beklerken duraklatılabilir. Eksik kanıt başarı değil, bilinmeyen sonuçtur;
belirsiz bir dış etki körlemesine tekrar edilmez. Sonucu bilinmeyen bir deneme, kişi Çalışmayı iptal edip deckent
işçinin süreç ağacının bittiğini kanıtlayana kadar havuz yerini tutar; sonuç bilinmiyor kalır.

## Onay kartı (approval card)

Bekleyen onay isteğinin terminaldeki görünümüdür: eylem veya komut, yer, işlemi yapan kimlik,
kapsam, gerekçe, risk, geri alınabilirlik ve süre sonu. İstek ve yetkili karar kalıcı kayıtlardır;
kart bu kayıtları gösterir. Sürenin dolması ya da pencerenin kapanması onay vermez.
MCP yüzeyi onayları listeler ve inceler; onay kararı veremez.

## Başlatma sınırı (start boundary)

Kişinin terminalde `deckent permit draw` ile çizdiği sınırdır (varsayılan olarak kapalıdır): belirli bir tarihe kadar, yapay zekâ
araçlarının ve betiklerin önerdiği işler, listelenen iş sınıflarının, klasörlerin ve sayıların içinde kaldıkları sürece kart olmadan
başlayabilir. Sınırın dışında kalan her şey sorulur ve politika reddettiğini yine reddeder. Teslimatları yalnızca kişi iş izni
ayarı açıkken `--delivery` eklerse kapsar ve hiçbir zaman bir iş izninin verdiğinden fazlasını kapsamaz.

## İş izni (work permit)

Kişinin tek bir işin plan kartında verebildiği izindir (varsayılan olarak kapalıdır): o işin, yolları belirtilmiş küçük parçaları
kayıtlı ve korumasız teslim dalına başka bir kart olmadan, sınırlı bir süre için ve yalnız kişinin deckent terminali açıkken
teslim edilebilir. Hassas yerler ve boyut sınırlarını aşan parçalar yine sorulur.

## Bekletme (hold)

Bir kişi ya da izin verilen bir yapay zekâ aracı bir işi bekletebilir; böylece o işin yeni görevi başlamaz. Çalışmakta olan
işçi işini bitirir. Ardından iş, havuzdaki yerini diğer işlere bırakır; işi sürdürmek saklanan sonucu değerlendirir.

## Değişmez koruma sınırı (hard floor)

İzin modunun gevşetemeyeceği korumalardır. deckent ayarları, yetki politikası, onaylar,
sırlar ve MCP kaydı hassas yollar ve işlemler arasındadır. İşleme göre açık onay gerekir
veya hassas durum yürütmenin görebildiği alanın dışında tutulur. Kolaylık sağlayan modların
kendi yetkisini değiştirmesini önler. Aynı işletim sistemi hesabıyla çalışan diğer programların
erişebildiği tüm dosyaların korunduğu anlamına gelmez.

## Tam erişim (full access)

Yalnız şirket politikasının izin verdiği bir izin modudur; bir terminal oturumu için açılır ya da kişinin başlangıç
kipi olarak saklanır (`/mode start full-access`); izin her açılışta ve her çağrıda yeniden denetlenir. Kabuk görünümünü
ana makine dosyaları, ev dizini, ağ ve Git yazmaları için genişletir; korunan durum maskelenir
ve etki çağrıları denetim kaydına girer. Açık retler ve değişmez koruma sınırı geçerliliğini
korur. **Tam otomatik (full auto)** modundan daha geniştir: tam otomatik yalnız yalıtımın
kapalı görünümündeki uygun çağrıları otomatikleştirir.

## Bütçe (budget)

Ücretli model çağrılarının gönderilmeden önce pay ayırdığı USD üst sınırıdır. Mevcut API model
yolu kapsam başına tüm sağlayıcıların paylaştığı tek bütçe kullanır. Hesap üst sınırı, ayrılan
ve kesinleşen tutarları ayırır. Bütçe veya kullanılabilir tutar yoksa yeni ücretli çağrı
reddedilir. İptal edilen ya da kesilen çağrı, uzlaştırılana kadar ayrılan tutarı tutabilir.
Bu deckent'in çağrı kabul denetimidir; sağlayıcı hesabındaki sınır veya fatura değildir.

## Ölçülen kullanıma dayalı tarife (measured tariff)

Sağlayıcının bildirdiği nihai kullanım ile sabitlenmiş yayımlanmış veya beyan edilmiş sürümlü
tarifeden hesaplanan ücrettir. Kayıt kullanım boyutlarını, fiyat kademesini ve tarife kimliğini
taşır; hesap kesin aritmetik kullanır. Sağlayıcının bildirdiği para değil, kullanım × tarifedir.
Üst sınır kademesi açıkça belirtilir. Nihai kullanım eksikse kayıt çözümlenmemiş kalır;
sıfır ya da ara tahminle doldurulmaz.

## Defter

İşlerin, ayrılan kaynakların, kararların, etkilerin ve makbuzların kalıcı işlemsel kaydıdır.
Mevcut uygulama SQLite kullanır. Şema sürümü veri biçimini ve geçiş gereksinimini tanımlar;
paket sürümünden ayrıdır. Denetim mühürleri bütünlük denetimini destekler; yerel depolama,
ele geçirilmiş bir ana makineyi güvenilir yapmaz.

## Protokol (protocol)

deckent istemcileri ile yerel yürütme servisi arasındaki sürümlü mesaj sözleşmesidir. Tipli
komut, sorgu, olay, hata ve sonuçları taşır. Protokol sürümü, defter şeması ve paket sürümü
ayrı kimliklerdir. Yaşam döngüsü uyumluluğu eski bir servisi tanımlamaya veya durdurmaya izin
verebilir; uyumsuz istemciyle iş yürütmeye izin verdiği anlamına gelmez. Normal kullanımda
istemci ve servis için eşleşen build'ler kullanın.

## Kimlik ve politika

**Kimlik**, adına işlem yürütülen doğrulanmış kişi veya süreçtir. **Politika**, bu kimliğin
bir kapsamdaki kaynak üzerinde eylem yapmasına izin verir, reddeder veya onay gerektirir.
Kapsam üyeliği tek başına yeterli değildir. Model, persona veya eklenti kendisine yetki veremez.

## Çekirdek katmanlar (core layers)

deckent'in işi daha az gözetimle yürütmesini sağlayan parçalar; alpha.55'te kod olarak eklendi, henüz kabul edilmiş davranış değildir:

- **Brain:** `/do`'nun arkasındaki planlayıcı. İsteği görevlere böler ve her görevin **WorkClass**'ını (iş türünü) adlandırır;
  işçi modelini seçmez.
- **Sistem ataması:** kabulde sistem, WorkClass'ın görünen aday listesinden izin verilen ilk modeli alır ve seçimi kaydeder;
  modelin seviyesi ve rolleri tek bir sürümlü kayıttan gelir (`deckent models roles`).
- **Hafıza günlüğü:** kabul edilen işten gelen kapsamlı olgular ve dersler (`deckent memory`); herhangi bir iş okumadan önce bir
  kişi ya da başka bir üreticinin değerlendirici modeli doğrular.
- **Auditor:** araç kararı veren bir ajan turundaki politika kararlarının en fazla bir mühürlü kaydı; en iyi çaba — boş turda ya da yazma hatasında kayıt olmayabilir.
- **Nervous:** kaybolan işçilerin tespiti, öneri olarak kaydedilir; **kurtarma**, kaybolan bir görevin belirli sınırlar içinde
  yeni bir denemede sürüp süremeyeceğine karar verir.
- **Ajan kataloğu:** sürümlü ajanlar ve beceriler (`deckent agents`); onlara yapılan her AI ya da sistem değişikliği, bir kişinin
  kaydettiği bir anahtarla imzalanır.

Hafıza, Nervous, kurtarma ve ajan istatistiğinin her birinin kapalı başlayan korumalı bir anahtarı vardır. `shadow` (gölge) kipleri
hiçbir şeyi uygulamaz; yine de gölgedeki hafıza doğrulama ve kurtarma modelini çağırır. Bkz. [bilinen sınırlar](known-limits.tr.md#çekirdek-katmanlar).
