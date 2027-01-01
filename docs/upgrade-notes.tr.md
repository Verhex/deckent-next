# Yükseltme notları

[English](upgrade-notes.md)

deckent sürümleri arasında geçiş. Güncel sınırlar [bilinen sınırlar](known-limits.tr.md) sayfasındadır. Önce yedek alın: yükseltilen defteri eski sürüm açamaz.

- **Sürüm atlamadan, beta.2 → beta.2.1 → beta.2.2 → beta.2.3 sırasıyla yükseltin.** beta.2 okuyucu sürümüdür; yeni biçimli bağ, proje
  bağlantısı, denetim veya yerel CLI çağrı gözlemi kayıtlarını oluşturmaz. Bunların yazarları beta.2.1’de gelir; model çağrıları için plan-usage v2 bunun dışındadır,
  onu beta.2.2 yazar. Yeniden bağlama denetim kaydını beta.2.3 yazar. Ücretli kullanım
  ayarı ve mevcut yeni biçimli kayıtlardaki dar iptal değişiklikleri açık istisnalardır. beta.2.1, kişisel sır deposunun ikinci
  dalgasının, kopyayla taşınmayan yetki devrinin ve `init identity --new` kontrolünün kayıtlarını okumaz (önceki bir metin okuduğunu
  söylüyordu): okuyucuları tasarımlarıyla birlikte beta.2.3’te, yazarları beta.2.4’te gelir.
  beta.2.2’den yalnız beta.2.1’e dönülebilir. beta.2 bu sürüm sırasını zorunlu kılamaz.

## beta.2.2'den yükseltme

**1. adımdan önce, şifreli anahtar deposu kullanıyorsanız** her anahtarın güvenli kopyası olduğundan emin olun: anahtarlar yedekte yoktur ve beta.2.3 depoyu daha çok durumda kapalı tutar.

- macOS'ta depo hiç açılmaz. Onu kullanan kurulumu yükseltmeyin.
- Depo ağ ya da paylaşım diskindeyse önce yerel diske taşıyın.
- Birçok kapsayıcıdaki gibi makine kimliği yoksa önce `installation.machineIdentity.source` ile kalıcı bir dosya gösterin; hesabın bütün kurulumlarında aynı dosya olsun.
- Benimseme sırasında, daha önce anahtar kaydettiyseniz boş depo başlatmayı öneren karttan, hiçbir şey taşımadıysanız taşımadan söz eden karttan vazgeçin. Bunun yerine makine kimliğini düzeltin.

Adımları kendi terminalinizde uygulayın. Başka bir kuruluma bağlı projenin kendi defteri vardır; bu yüzden ayrı yedek ve ayrı yeniden başlatma ister.
`backup create` komutu `--scope` verilmezse kapsamı seçtirir; olası geri yükleme için kapsamı not edin.

1. **Güncellemeden önce**, her proje klasöründe: `deckent backup create --scope <kapsam> --set <yedek-klasörü>`. Her proje için projenin dışında ayrı bir klasörü mutlak yoluyla verin. Parolayı unutmayın.
2. beta.2.3'ü kurun.
3. Önce kaynak projede, sonra her bağlı projede: `deckent runtime restart`. Bu komut o projenin defterini yükseltir.
4. Şifreli anahtar deposu seçiliyse yalnız kaynak projede, bir kez: `deckent secret store adopt --scope <kapsam>`. Bağlı projeler ayrı kart istemez.

`backup.schedule` değeri `before-upgrade` ise ve şifreli anahtar deposu seçiliyse 4. adımı 3. adımdan önce yapın: zorunlu yedek parolasını bu depodan okur;
depo benimsenene kadar yeniden başlatma `SECRET_STORE_TRUST_REQUIRED` ile durur ve hiçbir şeyi yükseltmez.

**Yarıda kesilmiş beta.2.2 kurulumu.** `deckent init` komutunu yeniden çalıştırın. `ATTEMPT_STORE_VERSION` yanıtı gelirse beta.2.2 defteri yazmıştır: `deckent` komutunu bir kez açın
(servisi başlatır ve defteri yükseltir), `/exit` ile çıkın, sonra `deckent init` komutunu yeniden çalıştırın.
Yine reddederse beta.2.2 kimlikleri yazmadan durmuştur: o klasöre dokunmayın ve deckent'i yeni, boş bir klasöre kurun.

**beta.2.2'ye dönüş.** Önce süren işleri bitirin; beta.2.2, beta.2.3'ün paylaşılan Codex girişinin yanında bıraktığı kilit dosyasını meşgul sayabilir. Yedekten sonra kaydedilen her şey kaybolur; önce dış etkileri kontrol edin.

1. Her projede: `deckent runtime shutdown --reason "beta.2.2'ye dönüş"`.
2. beta.2.2'yi kurun.
3. Her projede: `deckent backup restore --scope <kapsam> --set <yedek-klasörü> --target <proje-klasörü>`. Değiştirilen dosyalar yenilerinin yanında `<ad>.damaged-<kimlik>` adıyla kalır.

Anahtarlar bu yedeğin parçası değildir ve depoda kalır. beta.2.3'te kaydedilen sohbetler `/resume` listesinde görünmez; aşağıdaki “Bir sürüm geri dönüldüğünde terminal oturumları” maddesine bakın.

**beta.2.2'ye döndüğünüzde anahtar yazmayın ve silmeyin.** O zaman sonraki yükseltmede yukarıdaki adımlar yeter ve benimseme kartı depoya yeniden katılır.
beta.2.2 şifreli depoyu değiştirdiyse beta.2.3 onu `SECRET_STORE_TRUST_REQUIRED` ile kapalı tutar. Hiçbir dosya silinmez, ama tek başına `start-empty` bütün anahtarları yeniden girmek demektir.
Şu uzun yol, API anahtarı olan ana anahtarları korur. **2. adımdan 5. adıma kadar anahtarlar, yalnız sizin hesabınızın okuyabildiği şifresiz bir dosyada durur.**

1. Yukarıdaki gibi bir kez daha beta.2.2'ye dönün ve `deckent runtime restart` çalıştırın.
2. `deckent secret store --to core.secret-store.file@1 --scope <kapsam>` çalıştırın ve daha zayıf korumayı onaylayın. Yanıt
   `SECRET_STORE_PROTECTION_REQUIRED` ise depoda ChatGPT gibi bir abonelik girişi vardır ve bu, düz dosyaya hiç yazılmaz. Bu yol burada
   biter ve hiçbir şey taşınmamıştır. beta.2.2'de kalın. Ya da yalnız bütün anahtarlar elinizdeyse: beta.2.3'ü kurun, `deckent runtime restart` ve
   `deckent secret store start-empty --scope <kapsam>` çalıştırın, sonra her anahtarı yeniden girip yeniden giriş yapın.
3. beta.2.3'ü kurun ve `deckent runtime restart` çalıştırın.
4. `deckent secret store start-empty --scope <kapsam>` çalıştırın. Kart bütün anahtarları yeniden girmeniz gerektiğini söyler; burada anahtarlar düz dosyada bekler.
5. `deckent secret store --to core.secret-store.encrypted-file@1 --scope <kapsam>` çalıştırın. Anahtarları geri taşır. Yanıtını okuyun: yalnız eski deponun
   temizlendiğini söylüyorsa düz kopya kalmamıştır. Eski depoda kopya kaldığını söylüyorsa aynı komutu yeniden çalıştırın;
   eşleşen kopyaları siler. Kalan olursa `deckent doctor` gösterir.
6. Adları `deckent secret list` ile kontrol edin. Sonra bağlı projeleri yeniden başlatın. Depoyu paylaşan öteki kurulumlar `adopt` ile yeniden katılır.

*Sınır:* bu yol tek kurulumla ve API anahtarlarıyla denendi, abonelik girişleri, bağlı projeler ve paylaşılan depoyla (6. adım) denenmedi.

## beta.2.3 ile değişenler

- **İşçi ataması ve geri dönüş.** Yeni abonelik görevleri ve onay bekleyen teklifler CLI sürümünün kaynağını saklar. Eski okuyucu bekleyen teklifi `RUN_PROPOSAL_CORRUPT` hatasıyla reddedebilir. İlk yeni abonelik görevinden sonra aynı havuzdaki eski işlerde bile `RUN_STORE_CORRUPT` hatası verebilir. Bu risk hiçbir model atlanmadığında da vardır. Sürüm yüzünden atlanan adayların karşılaştırması v3 atama mührüne yazılır. Yükseltmeden önce defteri yedekleyin. Geri dönmek için hizmeti durdurup geçiş öncesi yedeği yükleyin. Sonraki kayıtlar kaybolur. Devam etmeden önce dış sistemlerdeki etkileri uzlaştırın.
- **Defter v81 geçişi.** Servis önceki işleri dizine eklemeden önce defteri yedekler. Yedek ve dizinler için zaman ve disk alanı ayırın. İstemcileri servisle birlikte güncelleyin. Eski kartlar önceki işleri görülmüş saymaz. Eski sohbetlerle bağlantı, kayıtlı araç çağrısına bağlıdır. Eski servis, bağlantı koptuğunda turu normal bitmiş olarak kaydetmiş olabilir. Yükseltme sırasında bu kayıttan yanıtın iletilip iletilmediği anlaşılamaz. Kabul bildirimini görmediğiniz siparişi yeniden istemeden önce kontrol edin. Çağrı ve niyet kaydı yoksa siparişi yinelemeden önce hedef sistemde kontrol edin. Geri dönmek için servisi durdurup geçiş öncesi yedeği yükleyin. Yeni kayıtlar kaybolacağından önce sonraki işlerin hedef sistemdeki sonuçlarını kontrol edin.
- **Defter v79**, gönderim kaydında işçi hata koduna izin verir. Eski sürümler bu defteri `ATTEMPT_STORE_VERSION` ile reddeder.
- **Defter v80 geçişi.** Hizmet bağlantı kabul etmeden önce eski defterin yedeğini `VACUUM INTO` ile alır. Geçiş tek işlemde her çalışmayı bir kez doğrular, okunamayanları işaretler ve kapsama göre liste dizinini oluşturur. Yedek, işlem günlüğü ve büyüyen defter için zaman ve disk alanı ayırın. Çelişen şema geçişi durdurur. Geri dönmek için hizmeti durdurun ve geçiş öncesi yedeği yükleyin. Sonraki yazmalar kaybolur. Yeniden başlatmadan önce dış etkileri uzlaştırın.
- **Yükseltmeden önce başlatılan servis eski model listelerini kullanmayı sürdürür.** Çakışmaları giderdikten sonra
  `deckent runtime restart` ile servisi yenileyin. Yeni işe başlamadan önce çalışan sürümü `deckent runtime describe` ile doğrulayın.
- **Özel işçi aday listeleri beta.2.3'e yükseltirken gözden geçirilmelidir.** 5.6 modelleri ilk sıraya geçtiği
  için Core listelerinin sürümü değişti: `light` 2 → 3, `standard` 3 → 4, `deep` 4 → 5. Bu listelerden birinin yerine geçen kurulum katmanınız hâlâ eski
  sürümü gösterir ve siz güncelleyene kadar planlama `WORK_CLASS_OVERRIDE_DENIED` ile reddedilir. Hiçbir ayarınızın üzerine yazılmaz.
  *Yol:* `admission.registry.workClasses` ayarını `deckent config get admission.registry.workClasses` ile inceleyin. Kısıtlarınızı
  yeni Core listesiyle karşılaştırın. Ayarı yazdığınız katmanda yerine geçtiği Core sürümünü belirtip kendi listenize daha yüksek
  bir sürüm verin. `standard` için `"version": 5, "override": { "previousVersion": 4 }` kullanın.
  Yükseltme sırasında yanıtınızı bekleyen plan yeniden hazırlanmalıdır.
- **Özel bir 5.6 rol satırı yükseltmeden sonra komutları durdurabilir.** Core artık bu satırın 1. sürümünü içeriyor. İçeriği aynı
  olsa bile sürüm denetimi olmayan satır çakışır. `deckent doctor` bu durumda `MODEL_ROLE_OVERRIDE_DENIED` gösterir.
  `deckent config get model_roles --global --json` ile satırları inceleyin. Kısıtınızı korumak için satıra
  `"override": { "previousVersion": 1 }` ekleyip daha yüksek bir sürüm verin. Diğer satırları koruyarak düzeltilmiş bölümün
  tamamını `deckent config set model_roles '<JSON>' --global --scope <id>` ile yazın. Core rollerini kullanmak istiyorsanız
  `deckent config unset model_roles.overlays.I.models.J --global --scope <id>` ile yalnızca gereksiz satırı kaldırın.
  I ve J yerine sıfırdan başlayan katman ve model sıra numaralarını yazın. Birden çok çakışmayı birlikte düzeltin.
  Mevcut yetki ve onay kuralları geçerlidir.
- **GPT-6.3 Astra rol güncellemesi (model-roles-2026-12-18).** Önceden etkinleştirilmiş Astra artık Brain, kurtarma kararı ve hafıza değerlendirmesi için de uygundur. `openai-api` kanalında çağrılabilir iki aday `gpt-6.1-sol` ve `gpt-6.3-astra` ise kurtarma ve hafıza değerlendirmesi artık Astra’yı önce seçer. Onay, ücretlendirme önceliği ve değerlendiricinin bağımsızlığı kuralları sürer. Yalnız Astra etkinse daha önce insana devredilen kurtarma kararı için artık ücretli çağrı yapılabilir. Güncellemeden önce `codex-cli-subscription`, `openai-api` veya `openrouter-api` kanalında Astra satırını değiştiren `model_roles` ayarlarınızı inceleyin. Satırın ilk sürümünü hedefleyen ayar reddedilir (`MODEL_ROLE_OVERRIDE_DENIED`). Kısıtlamayı korumak için rolleri gözden geçirin, `override.previousVersion` değerini 2 ve yeni satırın sürümünü 3 yapın.
- Linux'ta yükseltmede şifreli depo seçiliyse kendi terminalinizde `/provider` açın veya
  `deckent secret store adopt --scope <kapsam>` çalıştırın. Kurulumu, şirketi, kapsamı ve yolu kontrol edin.
  Kaynağından emin değilseniz vazgeçin. Depo değiştirme yetkisi olan yönetici ilk anahtar veya abonelik öncesinde de bu kararı verebilir.
  Yeni kurulum kendine özel bir dizin ayırabilmelidir. Var olan boş bir klasör ilk kullanım kanıtı sağlamaz.
  Denetim projenin, başlangıç ayarlarının, genel deponun ve verinin bulunduğu ağaçları, zamanlanmış yedekleri ve
  geri yükleme konumlarını kapsar. Deckent tüm hesabı kopyalayan dış yedekleri saptayamaz.
  İşletim sistemi hesabının ev dizinindeki özel `.deckent-trust` klasörünü kurulum kopyasının, veri yedeğinin ve geri yükleme
  alanının dışında tutun. Onarım, kaldırma veya sürüm düşürme sırasında silmeyin ve değiştirmeyin. Denetimde
  klasörün ayrı olduğu veya kaydın güncelliği doğrulanamazsa ortak şifreli dosya kapalı kalır. Diğer anahtarlar, sohbet,
  ayarlar ve zamanlanmış yedekler de durabilir. Zorunlu yedek alınamıyorsa yükseltmeye başlamayın. Yöneticiden asıl diski,
  hesabı, izinleri ve kaydı denetlemesini isteyin. Tekrar giriş yapmak depoyu onarmaz.
- Yükseltmede kişi mevcut depoyu bir kez güncel olarak benimser. Önce kaynağını kontrol edin. O ana kadar geri alınmış bir
  depo veya kayıtla birlikte eski görüntüye dönmüş bir makine ayırt edilemez. beta.2.2'ye dönmeden önce tüm yeni süreçleri
  durdurun. O sürümde bu denetim yoktur. Orada yapılan değişiklikler bir sonraki yükseltmede dosyanın açılmasını engelleyebilir; bkz. [beta.2.2'den yükseltme](#beta22den-yükseltme).
- Bu karar, defter henüz yükseltilmemişken de verilebilir. Böylece yükseltmeden önce zorunlu olan yedek parolasını okuyabilir.
  Denetim kaydı, servis defteri yükseltene kadar imzalı makine kaydında durur. Sonra deftere bir kez aktarılır.
  Bu yedeğin parolası kayıtlı değilse başlamayan servis gereken komutları söyler. `deckent secret set BACKUP_PASSPHRASE --main`
  yükseltmeden önce de çalışır; kendi terminalinizi ve şifreli depoyu gerektirir. Başka depodaysanız önce şifreli depoya geçin.
- Şifreli depo seçilmiş ama hiç yazılmamışsa aynı komut depoyu boş başlatmayı önerir. Daha önce anahtar kaydettiyseniz vazgeçin ve
  önce şifreli dosyayı ve anahtarını yedeğinizden geri yükleyin. Öneri için konumda depo dosyası, anahtar, giriş bağı, kurulum
  makbuzu ve makine kaydı bulunmamalıdır. Yalnızca bir kısmı eksikse depo kapalı kalır.
- Hesabın her kurulumunda aynı dosyayı gösterin. Dosya farklıysa veya `/etc/machine-id` sonradan oluşur, değişir ya da okunamazsa depo başka bir
  bilgisayardan gelmiş görünür ve kapalı kalır. Dosya farklıysa iletide adı geçen kurulumun dosyasını gösterin, `deckent init identity --keep`,
  ardından benimseme komutunu çalıştırın. Öteki durumlarda `/etc/machine-id` dosyasının önceki durumunu geri getirin.
- Hiçbir şeyi taşımadıysanız bunun yerine `/etc/machine-id` dosyasını veya `installation.machineIdentity.source` ayarını düzeltin: taşıma, depoyu öteki kurulumlara katılana kadar kapatır.
- beta.2.3'ten itibaren proje kasasının kaydı, yazıldığı bilgisayarı da tanır: kurulum kimliğinin kullandığı anahtarlı özetle ve deckent'in okuyabildiği
  yerde (ext4) diskin kendi kimliğiyle. Yalnız disk aygıt numarası farklıysa, o bilgisayar şu an kanıtlanıyor, bilinen disk aynı ve proje hâlâ kayıtlı klasöründeyse (bağlı Git çalışma ağaçları ana ağaç sayılır) kasa soru sormadan
  açılır; okuma kaydı hiç değiştirmez. Bu kural veri klasörü ve Git deposu için ayrı ayrı uygulanır.
- Önceki sürümden kalan kasa bu kaydı, aygıt numarası hâlâ kayıttakiyle aynıyken yapılan ilk izinli anahtar veya izin değişikliğinde alır.
- Böyle bir kasa zaten kapandıysa (`SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE`) ve nedeni henüz bilgisayar kaydı taşımayan kasada disk aygıt numarasının değişmesiyse bir kişi, projenin kendi klasöründe ve kendi terminalinde `deckent secret handover --scope <kapsam>`
  çalıştırır ve tek kartı onaylar. Kart, bilgisayarın kanıtlanamadığını ve neyin yeniden bağlandığını söyler. AI, boru, `--json` ve `--yes` onaylayamaz.
- **Kurulumu önceki sürümle tamamlama.** Günlükte anahtar deposu ve ortak kayıt adımları `pending` kalabilir.
  İlk kurulum komutunu bu sürümle aynı klasörde ve aynı kapsamda yeniden çalıştırın. Seçilen depo korunur ve kayıt öncesi
  kurulum için ayrılan kimlik ile ilk genel klasör denetlenir. Klasör doğrulanamazsa (başka bir klasör, değişen disk aygıt
  numarası veya klasör kaydetmemiş eski günlük) kurulum yine tamamlanır, ancak genel klasöre kendiliğinden hiçbir şey yazılmaz:
  anahtarlar ortam değişkenlerinden okunur, kurulum kaydedilmez, `init --yes` dili kaydetmez ve kurulum proje yönergelerini okumaz.
  deckent nedenini söyler. Aygıt numarası değiştiyse veya günlükte özet yoksa kendi terminalinizde
  `deckent terminal attach --register --scope <id> --apply` komutunu çalıştırıp klasörü onaylayın; adımlar tamamlanır. Farklı bir
  klasör onaylanamaz: `DECKENT_GLOBAL_HOME` değerini ilk klasöre geri çevirin. Kayıtlı ilk klasör artık yoksa anahtar deposunu ve dili yine
  kendiniz ayarlayabilirsiniz, ancak bu kurulum yeni klasör için onaylanamaz. Onay, kimliğinin kökeni doğrulanamayan kurulumu veya klasöründe başka bir
  kurulum kayıtlı olanı kaydetmez. Onay yarıda kalırsa aynı komutu yeniden çalıştırın. Kurulum kaldırdığınız kaydı yeniden etkinleştirmez.
  Yeni kurulum, başka bir kurulumun kaldırılmış kaydının yerine yalnız o kayıtta hiç proje yoksa geçer.
  Kuruluma önceki sürümle başladıysanız o klasörde `deckent terminal attach --register --scope <id> --preview`
  çalıştırın ve yalnızca tanıdığınız kaynağı onaylayın. Kurulum kesinleştikten sonra kesildiyse depoyu `deckent doctor` ile kontrol edin.
- **beta.2.2 kurulumunun son günlük yazımı ile kimlikler arasında kesilmesi.** beta.2.2, kurulum günlüğü `committed` olduktan
  sonra ama kurulum ve proje kimliklerini yayımlamadan durdurulduysa, bu sürümün hiçbir komutu o klasörü tamamlamaz:
  `init policy --apply` reddetmeyi sürdürür (`ATTEMPT_STORE_VERSION`, ya da `runtime serve` defteri yükselttikten sonra bir
  kimlik reddi). Bu sürüm eski kimlik bağını güvenle tamamlayamaz; çünkü hiç yayımlanmamış bir kimliği kaybolmuş olandan
  ayıramaz (`runtime serve` yine de doğrulanmamış olarak işaretlenmiş bir proje kimliği oluşturabilir; bu, kurulumu tamamlamaz).
  *Yapabileceğiniz:* o klasöre dokunmadan bırakın ve deckent'i yeni, boş bir klasörde kurun. Yeni kurulum eski
  klasörün kayıtlarını devralmaz.
- **Her kurulum ve proje kendi dış etki anahtarlarını kullanır (beta.2.3).** Yeni yapılandırılmış bir işlem; kurulum
  kimliğinden, proje kimliğinden, kapsamdan, hedeften, işlemden ve çağıranın anahtarından türetilen bir anahtar gönderir.
  Aynı kayıt hizmetinde aynı kapsam adını ve çağıran anahtarını kullanan iki kurulum ya da iki proje artık birbirinin
  yazısını kendi sonucu saymaz. beta.2.3 öncesinde kaydedilmiş bir etki saklı anahtarını sorgu, sonuçlandırma ve olağan
  yeniden gönderim için korur; yükseltme hiçbir şey göndermez. Kurulumlar arası bilinçli tekilleştirme kuralı iş
  hizmetinde olmalıdır. *Yükseltme maliyetleri:* yükseltmeden önce verilmiş ama henüz kullanılmamış bir onay yeni karar
  ister; onay artık kurulumu, projeyi ve tam anahtarı da bağlar. Yapılandırılmış yazı iki kimliği de ister: boş
  bir klasörde taze `deckent init` ikisini oluşturur ve iğneler; ikisini zaten taşıyan yükseltilmiş bir kurulum ilk izinli
  yazısında kaydolur. Doğrulanmış taze kurulum dışında (örneğin servis
  başlangıcında) yayımlanan, onu içermeyen bir setten geri yüklenen ya da değiştirilen proje kimliği yapılandırılmış
  yazıları `PROJECT_IDENTITY_UNAVAILABLE` ile durdurur; inceleme ve diğer işler sürer. Kurtarma için özgün projeyi ve
  defteri içeren doğrulanmış tam bir seti, önceki yazıcıyı emekliye ayırarak boş bir klasöre geri yükleyin. Projeyi
  yeniden kurmak için `deckent init identity --new` kullanmayın. Taze `deckent init` projesini kaydedip doğruladıktan
  sonra başarı bildirir: bu kayıt yazılamaz ya da denetlenemezse `PROJECT_IDENTITY_UNAVAILABLE` ile durur ve aynı
  komut aynı kurulumu kaldığı yerden sürdürür. `deckent init` yeniden çalıştırıldığında kurulumdan sonra kaybolan bir
  projeyi asla yeniden oluşturmaz. Yeni defterli taze `deckent init` klasörde zaten bulunan proje kimliğini (örneğin
  klonlanmış bir proje klasöründe) benimser; her kurulum yine kendi anahtarlarını gönderir. Doğrulanmış bir kurulum
  dışında yayımlanmış proje kimliği init'i aynı biçimde durdurur; o kurulumu yeni bir klasörde başlatın. Onay bekleyen bir SDK çağrısı karardan sonra kurulumu yeniden açar; beklerken
  kurulum, proje, defter konumu ya da dosyası veya işlemin hedefi değiştiyse hiçbir şey kaydedilmeden ve
  gönderilmeden, genellikle `OPERATION_CONTEXT_CHANGED` ile durur; taşınmış bir veri kökü onu daha önce kurulum
  kimliğinin kendi taşıma reddiyle durdurabilir. İşlemi güncel ayarlarla yeniden gönderin. Tamamlanmış bir kurulumdan
  sonra yeniden çalıştırılan `deckent init` kurulum kimliğini yalnız okur: kimlik yoksa
  `INSTALLATION_IDENTITY_UNAVAILABLE` ile durur ve yenisini oluşturmaz. Kurtarmak için her yazıcıyı durdurun, proje ve
  veri klasörlerini bir kenara kopyalayın, tam bir seti `deckent backup restore` ile boş bir klasöre geri yükleyin,
  orada kimliği bir terminalde `deckent init identity --keep` ile koruyun ve yedekten sonra yapılan her işlemi uzlaştırın; ya da açık işleri devralmayan taze bir kurulumu yeni bir klasörde başlatın. Yükseltmeden önce
  eski yazıcıları durdurun: eski sürüm yeni iş için eski anahtarlar üretir ve yeni kontrolleri yapmaz.
- **Yayımlanmış işlemler için yükseltme kontrolü.** Mevcut telafi tanımının hedef türü ilk işlemin hedef türünden
  farklıysa katalog açılmaz (`OPERATION_COMPENSATION_TARGET_KIND_MISMATCH`). Yükseltmeden önce ilk işlemle aynı
  hedef türüne sahip bir telafi tanımı seçin.
- **İşçi yazma işlemleri ve kurtarma (beta.2.3).** Yeni yazma işlemlerinde işçinin hangi denemede işlem yaptığı kaydedilir. Deneme kaybolursa kurtarma süreci o denemenin etkilerini denetler ve devam etmek için kişi kararı ister. Sonucu belirsiz yazma işlemleri o denemeden hafıza çıkarılmasını ve hafıza değerlendirmesini engeller. Güncellemeden önce üreticisi aktör kimliği (`principal`) olarak kaydedilmiş açık işçi niyetlerini yeniden denemeden önce uzlaştırın. Kurtarma süreci bu kayıtları denemeyle otomatik olarak eşleştiremez.
- **Böyle bir kabul içeren denetim izini doğrulamak beta.2.3 ya da daha yenisini gerektirir (sürüm sınırı).** Doğrulanamamış bir
  işçi kontrolünün kişi tarafından kabulü ve belirli bir deneme için (`--attempt`) verilen kabul ya da ret denetim olayı sürüm 3
  olarak mühürlenir (deneme ve o kabulde istenen ile karşılanan doğrulama düzeyleri); diğer bütün kayıtlar sürümünü korur. beta.2.2'nin `deckent audit list`, `verify` ve `show` komutları ilk böyle kayıtta
  `AUDIT_INTEGRITY` ile durur; kaydı atlamaz ve başarı bildirmez. Bağlı bir projenin kişi onayıyla taşınmasının denetim satırı için de aynısı geçerlidir. beta.2.3 defteri de sürüm 81'e taşır; beta.2.2 onu açmayı reddeder.
  *Geçici çözüm:* beta.2.2'ye geri dönmek geçişten önce alınmış defter ve artifact yedeğini gerektirir ve bu yedeği geri yüklemek
  beta.2.3'ün o zamandan beri kaydettiklerini düşürür.
- **Önceki iş ve eski sürüme dönüş.** Servis, planlama öncesinde komut kimliklerini kaydeder. Kesin ret yalnızca ilgili kimliği kaldırır. Tur kapandığında veya servis yeniden başladığında kalan kimlikler `workIntent` içinde korunur. Yeni servis v1 ve v2 kayıtlarını okur. v34 ve öncesi, kapanmış turlarda da `AGENT_TURN_CORRUPT` bildirebilir. Yükseltmeden önce defteri yedekleyin. Geri dönmeden önce güncel servisle yarım turları kapatın ve karttaki komutla her işi ve hedef sistemdeki etkisini kontrol edin. Eski yedeği geri yüklerseniz sonraki kayıtları kaybedersiniz. Araç çağrısı sayısının sıfır olması işin başlamadığını kanıtlamaz. Önceki iş uyarısı [onay kurallarına](policy-and-ai.tr.md) bağlıdır. Planlayıcı yalnızca kayıtlı ve boş olmayan istek özetlerinin birebir eşitliğini kullanır. Maskeleme veya kısaltma farklı istekleri aynı gösterebilir. Özetsiz doğrudan önerilerde tekrar saptanamaz. Kartta gizlenen veya sığmayan kimlikler görülmüş sayılmaz. Makbuz gelince veya ret kesinleşince belirsizlik kalkar. Diğer riskler ayrı değerlendirilir. Aynı işi yeniden başlatmak istemiyorsanız ikinci öneriyi reddedin.
- **Bir sürüm geri dönüldüğünde terminal oturumları (267).** Bu sürüm her terminal konuşmasını oturum dosyası biçimi v2 ile
  kaydeder. Önceki sürüm bu oturumları `/resume` içinde listelemez ve silmez; yalnız güncellemeden önce kaydedilen oturumları
  listeler. Güncellemeden sonra yeniden açılıp kaydedilen eski bir konuşma da v2 olarak kaydedilir ve önceki sürümde artık
  görünmez. *Geçici çözüm:* bu konuşmaları sürdürmek için güncel sürümü kullanın.
- *Geri dönüş:* önceki sürüm, yeni kaydı olan kasayı açamaz. `SECRET_PROJECT_VAULT_OWNERSHIP_LOST` bildirir ve `deckent init identity --new` önerir;
  bu öneriye uymayın, kasa geride kalır. beta.2.3'e veya sonrasına dönünce kasa yeniden açılır.

## beta.2.1 yükseltmesinden sonra yapay zekâ işi

İlk politika yapay zekâ yürütme izni vermez. Servisin iş tanısı bu iznin eksik olduğunu söylüyorsa,
kişi kendi sade terminalinde (bir yapay zekâ aracının terminali dışında) önizlemeyi açmalıdır:

```sh
deckent policy upgrade --template current --only ai-execution --scope SCOPE_ID --preview
```

Aynı komutta `--preview` yerine `--apply` kullanmadan önce adı verilen yapay zekâ
kimliğini, kapsamları ve geniş izni inceleyin. Açık şirket yasağı veya onay gereği yetkili yöneticiyle incelenmelidir;
allow eklemek sorunu çözmeyebilir. Bu izin yalnız yapay zekânın kendi önerileriyle sınırlı değildir.

Güncel servis gözlemini `/runs` (ayrıntı için Enter), `deckent run inspect --scope SCOPE_ID --id RUN_ID` veya
`deckent doctor` ile okuyun. Sebep, aktörü, kapsamı ve eksik izin hücrelerini içerir. `attempt/all`, henüz ayrılmamış
denemeler için bütün kimlikleri kapsayan izindir; uydurma deneme kimliği değildir. Eksik, eski veya okunamayan gözlem
bilinmiyor der; kayıtlı iş durumu ayrıdır. Gözlem iş kaydına yazılmaz. Uygunluk, güncel ilerletme önkoşuludur;
başlangıç veya kabul kanıtı değildir. Model, giriş ve ağ kontrolleri ayrı kalır.

Servis yeniden başlamadan önce onaylanmış ama başlamamış yapay zekâ önerisi yeniden önerilmelidir. İş kaydı varsa
`deckent run cancel --scope SCOPE_ID --id RUN_ID` ile kendi izinlerinizle iptal edin, ardından servis üzerinden yeni
öneri oluşturup yeni kartı cevaplayın. Servis oturumunun başlangıç kaydının bulunmaması, işin ne zaman oluşturulduğunu
kanıtlamaz. Daha önce açılmış ama yeni servis üzerinden gerçekten taze cevaplanmış kart yeni işi kabul edebilir.
Yapay zekânın iptal izni de yoksa servis işi kalıcı olarak beklemeye alamayabilir; yalnız izni uygulamak o durdurulmuş
işi yeniden başlatmaz. Bekletme (`h` veya `deckent run hold --scope SCOPE_ID --id RUN_ID`) ve iptal kendi güncel
izinlerinizi kullanır; bunlar da reddedilebilir. Başlamış veya belirsiz iş bakımda kalır; iptal, işçinin sonlandırıldığını
kanıtlamaz ve belirsiz etkileri uzlaştırmaz. İzni geri almak geçmiş etkileri geri almaz.
Birleşik sürüm ve gerçek hesap yolculuğunun kabulü açıktır.

## beta.2.3 sonrası derlemeler

- **Masaüstü protokolü v36 ve geri dönüş.** Çalışan servisten farklı bir deckent sürümündeki terminal, betik veya masaüstü penceresi en çok servisin durumunu okuyabilir ya da servisi durdurabilir; diğer istekler reddedilir ve hiçbir şey yazılmaz. Güncellemeden sonra servisi yeniden başlatın. Bu sürüm en eski beta.2.3 servisine ulaşır; daha eskisini güncellemeden önce kendi sürümüyle durdurun.
- **İşçi aday listeleri yeniden değişir.** Adaylar artık model ailesi adıyla yazılabilir; beta.2.3 bunu kabul etmez. `light` 3 → 4, `standard` 4 → 5, `deep` 5 → 6. Kendi listelerinizi beta.2.3 için anlatıldığı gibi güncelleyin; `standard` için
  `"version": 6, "override": { "previousVersion": 5 }` kullanın. Yanıtınızı bekleyen plan yeniden hazırlanmalı, başlatma sınırı yeniden çizilmelidir.
- **beta.2.3'e dönmek, defter sürümünün düşündürdüğünden fazlasını ister.** Defter iki tarafta da 81'dir, ama beta.2.3 yeni ayarları, kuyruk kayıtlarını, denetim olaylarını ve teslim izni ya da iznin verilmediği notunu taşıyan işleri okuyamaz.
  Dönmeden önce bekletilen işleri bitirin ya da iptal edin, teslimleri uzlaştırın, `models.headless.autoActivateFamilyUpdates` ve `execution.adoption.workPermit` anahtarlarını
  yazıldıkları her katmandan kaldırın, sonra geçişten önce alınan yedeği ayarlarıyla birlikte geri yükleyin.
  O yedekten sonra kaydedilen her şey kaybolur; önce sonraki bütün dış etkileri uzlaştırın.
- **Yükseltme öncesinden kalan bekletilen işler.** Operatörün beklettiği ve işçisi bu sürüme yükseltmeden önce bitmiş bir iş, sürdürülene, iptal edilene ya da bekletme süresi dolana kadar havuzdaki yerini tutabilir. Operatörün yükseltmeden sonra beklettiği iş ise işçisinin bittiği doğrulanınca ve çözülmemiş etki kalmayınca yerini kendiliğinden bırakır.
- **İşçinin bitiş nedeni kaydedildikten sonra geri dönmek (sürüm sınırı).** Host yerel bir işçiyi bitirdiğinde veya başarısız saydığında
  mühürlü olaylara bir `worker.end` kaydı yazar (işçi olayı sürüm 6: host'un kodu, işçiyi bir akış denetimi durdurduysa o denetimin adı, süre sınırı ve durmanın doğrulanıp doğrulanmadığı).
  Diğer bütün olaylar sürümünü ve baytlarını korur, eski kayıtlar okunmaya devam eder. Bu kayıttan önceki bir deckent sürümü böyle bir
  işçinin mühürlü olaylarını geçersiz okur; dökümü ve model satırı orada görünmez. Koddan okunmuştur, eski sürüm çalıştırılarak değil.
  *Çözüm:* yeni sürüme dönün; kaydın kendisi değişmez.
- **Defter v83 olur.** Yeni servisin ilk açılışı, yerleşik ajan paketi için boş bir tablo ekler; önceki hiçbir satır değişmez. Eski sürüm yükseltilen defteri açamaz: tek dönüş yolu yükseltmeden önce alınan yedektir ve ondan sonra kaydedilenler kaybolur.

## Daha eski betalardan geri dönüş

- **beta.2.2 kayıt yazdıktan sonra beta.2.1'e geri dönmek (sürüm sınırı).** beta.2.2, beta.2.1'in katı şemalarının reddettiği üç kayıt
  biçimi yazar: yerel bir işçinin gönderim kaydı sürüm 3 (başlatıcısının pid'i ve başlangıç zamanı, 246a), başarısız bir işçi araç
  çağrısının mühürlü işçi olaylarındaki `tool.result.reason` alanı (işçi olayı sürüm 5) ve bir `write_file` çağrısının oluşturduğu
  klasörler (`folders`) denetim düzenleme özetinde (denetim olayı sürüm 2). Her biri kendi sürümüyle ve yalnız o alan varken yazılır;
  diğer bütün kayıtlar beta.2.1 sürümünü ve baytlarını korur, beta.2.2 ikisini de okur. Düzenleme etkisinin `folders` girdisi yalnız
  özet (digest) olarak saklanır ve etkisi yoktur. Bu sürümlerden önce yayın öncesi beta.2.2 derlemelerinin yazdığı kayıtlar (yalnız
  atılabilir yürüyüş kurulumları) okunamaz. beta.2.1 kodundan okunmuştur
  (1.0.0-beta.2.1, 90497be09), çalıştırılarak değil: `deckent audit list`, `verify` ve `show` ilk böyle denetim kaydında `AUDIT_INTEGRITY` ile
  durur (yeni denetim kayıtları yine eklenir); sürüm 3 bir gönderim kaydını ve onu içeren gönderim envanteri sayfasını yüklemek
  `DISPATCH_CORRUPT` ile durur; bir işçinin dökümü ve model satırı mühürlü olaylarını geçersiz okur. *Çözüm:* beta.2.1'de yok; geri dönmek
  geçişten önce alınmış defter ve artifact yedeğini gerektirir ve bu yedeği geri yüklemek beta.2.2'nin o zamandan beri kaydettiklerini düşürür.
- **beta.2.1’den beta.2’ye dönmeden önce, hâlâ beta.2.1’deyken yeniden kullanılabilir paket izinlerini geri çekin.**
  Etkilenen her projede onaylı çalışma hedefi ve profil seçiliyken, ilgili kapsam ve görev türüyle aşağıdaki
  komutları çalıştırın. Geri çekme kartını onaylayın ve her izin için tekrarlayın.

  ```sh
  deckent config get toolchains.packageAllowances --json
  deckent coding template --withdraw-dependencies --kind <tür> --scope <id>
  deckent config get toolchains.packageAllowances --json
  ```

  Son geri çekme `toolchains.packageAllowances` anahtarını yönetilen proje ayarından kaldırır. Sürümü
  değiştirmeden önce anahtarın kaldırıldığını doğrulayın. Aynı geri çekmeyi yeniden denemek için
  `--command-id <uuid>` ile aynı UUID’yi verin. Ayar kalırsa veya asıl hedef ya da profil seçilemiyorsa
  temizlik tamamlanana kadar beta.2.1’de kalın. beta.2 yeni ayarla açılmaz. Temizlik sonrası açık Run ve
  geçmiş kanıt korunur, paket girdili Attempt beta.2’de çalıştırılamaz.
- **beta.2’den beta.1.2’ye dönmeden önce, hâlâ beta.2’deyken ücretli kullanım anahtarını kaldırın.** Ayarı yazdığınız her projede çalıştırın:

  ```sh
  deckent config unset models.headless.paidExtraUsage --scope <id>
  ```

  Genel ayara da yazdıysanız `deckent config unset models.headless.paidExtraUsage --global --scope <id>` komutunu da çalıştırın.
  Kurulu kapsam kimliğinizi kullanın; sürümü değiştirmeden önce gereken onayı tamamlayın. `unset`, anahtarı o dosya
  katmanından siler; varsayılan değeri (`"continue"`) yazmak anahtarı kaldırmaz. beta.1.2 anahtarı reddeder ve onu sağlayan
  her yapılandırma katmanından silinene kadar çalışmaz. Defter v75 ve runtime protokolü v31 olarak kalsa da bu adım gereklidir.
- **İleride beta.2.1’den beta.2’ye dönerseniz önce beta.2.1’in tüm süreçlerini durdurun** (terminaller, MCP sunucuları ve runtime
  servisi). Yeni biçimli kayıtlar okunur; cancel/revoke, detach ve unregister çalışır. Yeni biçimli kayıtlarda beta.2 şunları reddeder: yeni proje bağlamak, yeniden kaydetmek, iptal edilmiş bağlantıyı geri yüklemek, model kullanım izni vermek ya da yalnız onu geri çekmek, `--relocate` ve bağlı klasörde tam kaldırma. Bunlar için beta.2.1’e dönün. beta.2.1’in ortak yedekleri beta.2’de
  geri yüklenemez; mevcut registration v3 ise daha eski ortak yedek de reddedilir. beta.2.1’de başlayıp son adımı bekleyen
  kaldırmanın engeli korunur. Registration ile kimlik yazımı arasında çöküp beta.2’ye dönülürse kurulum beta.2.1 geri gelene
  kadar kullanılamayabilir; yarım uzlaştırılmış bağlı klasör `PROJECT_ATTACHMENT_DENIED` ile durur. İlk yayını geçerli bir ortak
  kayıt yapılandırmasıyla tamamlanmış bağlı bir klasörde `deckent init policy --scope <id> --apply` yeniden çalıştırıldığında
  beta.2 de beta.2.1 de `INSTALLATION_PUBLICATION_CONFLICT` ile (çıkış kodu 78) reddeder; yarıda kalmış bir yayın başka bir hata
  gösterebilir. Bağlı klasörün yolu `deckent terminal attach` komutudur; disk numarası onarılmış bir hedefte, önizleme başarılı
  olsa bile bağlantıyı uygulamak reddedilebilir. Daha da geriye, beta.1.2’ye dönmek, plan-usage v2
  ile kaydedilmiş her çağrının okunurken `MODEL_INVOCATION_CORRUPT` vermesine, yeni konuları içeren denetim sayfalarının
  tamamının `AUDIT_INTEGRITY` ile ve `cli.observation` içeren işçi dökümlerinin tamamının durmasına neden olur.
  Yeni denetim kayıtlarını asla budamayın.
