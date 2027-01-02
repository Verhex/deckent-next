# Kullanım notları

[English](usage-notes.md) · [Bilinen sınırlar](known-limits.tr.md)

Günlük kullanımda karşılaşabileceğiniz durumlar için kısa yanıtlar. Bunlar kusur değildir; deckent burada tasarlandığı gibi çalışır.

## Güvenlik ve sırlar

- **İş isteğindeki anahtarlar.** Deckent tanınan bir anahtarı veya ayarlı sır değerini öneriyi kaydetmeden reddeder.
  İleti görevi ve alanı gösterir, örneğin `t1` ve `workInput.task`. Değeri metinden çıkarın ve ayarlı sır olarak verin.
  Düzenlemeleriniz ve yanıtlarınız da denetlenir. Örnek için `<API_KEY>` gibi bir yer tutucu kullanın veya değeri
  içeren dosyanın yolunu verin. `token === null` gibi kodlar ve dosya yollarındaki dil kodları kullanılabilir.
  Deckent modelin “düzelt” gerekçesinde, sorusunda veya devir notunda her eşleşmeyi `[REDACTED]` ile değiştirip
  metni iletir. Soru yine yanıtınızı bekler.
  Eski bir iş işçi başlamadan durursa iş görünümünü açın veya `deckent run inspect --scope S --id R` komutunu çalıştırın.
  Çıktıyı okuma yetkiniz varsa `WORKER_TREE_SECRET_REFUSED` kodunu, yolu ve eşleşen kuralı görürsünüz. Değer gösterilmez.
- **Saklanan değerler.** Deckent kurulum ayarlarındaki `$DECK:ERP_KEY` gibi başvuruların yanında bu projenin
  kullanabildiği değerleri de denetler. Proje kasasındaki bir değer için `.deck` dosyasına `ERP_KEY=project` yazın.
  Ana kasadaki değer için bu projeye izin verilmelidir. Kasa okunamazsa işlem durur. Devam etmeden önce kasa
  erişimini kontrol edin. Kasa yoksa ayarlı değerler ve anahtar biçimleri yine denetlenir.
- **İş başlıkları.** `sk-SK ve secret=true` gibi bir başlık plan kartında, `deckent run list`, `/runs`, Aktif iş
  satırında, bitiş bildiriminde, teslim kartında, `/deliver`, `deckent agents` ve `/agents` ekranlarında okunabilir.
  Kayıtlar, hatalar ve model notları daha sıkı maskeyi korur.
- **Güncelleme sonrası iş listesi.** Servis hâlâ eski defter sürümünü kullanıyorsa `deckent run list` işleri
  neden okuyamadığını açıklar ve 1 koduyla çıkar. `deckent runtime restart` (terminalde `/service-restart`)
  çalıştırıp işleri yeniden listeleyin. Eski olan programsa önce onu güncelleyin.
- **Genel klasörün yeri.** `DECKENT_GLOBAL_HOME` klasörünü proje dışında tutun; proje içini gösterirse projenin MCP sunucuları
  başlamaz.
- **Büyük klasörlerde sır taraması.** Büyük klasörlerde `execution.secretGate.timeoutMs` değerini yükseltin.
- **Metindeki erişim anahtarları.** Ortak süzgeç GitLab erişim, dağıtım, koşucu, CI işi ve işlem hattı tetikleme
  anahtarları dâhil çeşitli GitLab biçimlerini tanır. Hugging Face kullanıcı anahtarlarını, Grafana hizmet hesabı
  ve Grafana Cloud erişim ilkesi anahtarlarını da tanır. Tam anahtarın ardından tire gelse bile süzülen kayıtta
  `[REDACTED]` görünür. Yürüyüş kanıtı ve Hub yayını denetimleri JSON alanlarındaki kaçışları çözerek satır
  başındaki anahtarları da bulur. Her satırı bir JSON nesnesi olan günlüklerde süzgeç bu anahtar biçimlerini
  `\n`, `\r` veya `\t` kaçışının hemen ardından da tanır. Defter dosyalarında tarama, büyük gömülü resimlerden
  sonraki alanları da denetler. Bellek adayı veya Hub paketi reddedilirse anahtarı çıkarıp sır deposundaki adına başvurun.
- **Parça parça yapay zekâ izinleri.** Yapay zekâya bir iznin yalnız bir parçasını verdiyseniz orada yine sorar. Yalnız öneri
  iznini geri almak için `deckent policy upgrade --template current --scope <id> --rollback --only ai-proposals` çalıştırın;
  `--only` olmadan en yeni ek, yani yapay zekânın yürütme izni kalkar.
- **Yalnız kişinin yapabildiği değişiklikler.** Sırlar, korunan ayarlar, izin genişletmek, kapalı kipi açmak ve MCP sunucusuna
  güvenmek etkileşimli terminalde kişi ister. Betikler ve yapay zekâ reddedilir, istek sıraya alınamaz.
- **Denetim sırasında değişen dosyalar.** Bağlama noktaları ve yollar işlemden önce denetlenir, sonra izlenmez; deckent çalışırken
  proje klasörlerini değiştirmeyin. Kabuk koruması tek tırnak içindeki `$DECKENT_HOME/x` gibi metni de reddeder.

## Veri, yedek ve anahtar deposu

- **Yükseltilen defteri eski deckent açamaz.** Geri dönmek, yükseltmeden önceki yedeği geri yüklemektir. Günlük takvim hemen önce
  yeni yedek alır; alamazsa yükseltme yalnız kurtarma klasöründe son 24 saatten doğrulanmış bir set varsa sürer, yoksa durur. Her
  durumda durmasını istiyorsanız `before-upgrade` seçin.
- **Depo taşındıktan ya da yükseltme beklerken.** Ardından ChatGPT'ye yeniden giriş yapın. Defter yükseltmesi beklerken sınırlı
  sayıda anahtar kararı kaydedilebilir; yer açmak için servisi başlatın.
- **Sır başvuruları.** Sır başvuruları (`$DECK:`) yalnız kurulum ayarında çalışır.
- **Aynı defteri kullanan süreçler tek yerel veritabanını paylaşır.** `ATTEMPT_STORE_BUSY` yazmanın reddedildiğini söyler: aynı
  komutu yineleyin ya da `storage.sqlite.busyTimeoutMs` değerini yükseltin. `ATTEMPT_STORE_OUTCOME_UNKNOWN` yazmanın gerçekleşmiş
  olabileceğini söyler: önce kaydı denetleyin ve ilk komut kimliğini koruyun.

## Modeller, abonelikler ve harcama

- **USD bütçesini okumak.** Abonelikler ve yerel modeller bütçeden düşmez; Codex ve Cursor işçileri maliyet göstermez. Kayıtlı
  harcama faturanızdan farklı olabilir. OpenRouter kredi sınırını ve "Prevent overrides" ayarını kendiniz denetleyin.
- **Kendi model sunucunuz.** Başka makinedeki model sunucusu ayrıca HTTPS ve katalogda fiyat satırı ister.
- **Süresi dolan ChatGPT tarayıcı girişi.** Giriş bir süre kullanılamayabilir.
- **Giriş klasörleri.** deckent'in durum klasörü dışındaki giriş yalnız tek model çağrılarına yarar; sohbet ve işçiler için
  `--config-dir` olmadan yeniden giriş yapın, sonra aynı modeli yine o seçenek olmadan yeniden bağlayın.
- **Bekleyen etkinleştirmeler.** Etkinleştirme beklerken ayar değişirse yeni isteği onaylayın.
- **Denetim işaretleri.** "Doğrulandı" son kayıtlı denetimdir. Doctor yalnız kayıtlı Codex sürümünü biliyorsa önce
  `codex --version` ile bakın.
- **Proje MCP sunucuları.** Projenin `.deckent/mcp.json` dosyası yalnız birkaç temel ortam değişkenini okur.

## İş, onay ve teslim

- **Bağlı Codex işçisini Docker’a geçirme.** İşçi imajı kuruluysa `coding` türü için
  `deckent coding template --docker --provider codex --kind coding` çalıştırın. İmajı ve şablonu onaylayın.
  İmajı işçiyi bağlamadan önce veya sonra ayarlayabilirsiniz. Docker ayarlı değilse aşağıdaki komutta program yolunu
  ve `sha256:...` yerine güvendiğiniz yerel işçi imajının tam kimliğini yazın.
  `deckent config set execution.docker '{"executable":"/usr/bin/docker","imageId":"sha256:..."}'`
  Kartta imajı ve imajda ölçülen CLI sürümünü kontrol edin. Ön denetim başarısızsa (çıkış 78) eski kısa sürüm kaydını aynı şablon komutuyla
  onarabilirsiniz. `coding` yerine etkilenen görev türünü yazın. Güncel şablon yeni işlere uygulanır.
- **Çalışma deposu seçme.** `execution.workTargets` için ayrı bir klon seçin. Projenin kendisinde çalışmak için
  proje ayarını `deckent config unset execution.workTargets` ile, genel ayarı `deckent config unset execution.workTargets --global`
  ile kaldırın. İki katmanda da hedef varsa ikisini de kaldırın. Ardından `deckent runtime restart` çalıştırın.
- **Plandan kuyruğa alma.** `delivery.target` alanında `{"kind":"git-ref","id":"refs/heads/work"}` kullanın.
  `work` yerine ayarladığınız hedef dalı yazın. Hatalı hedef planı onaydan önce durdurur. Eski bir işte
  `deckent run inspect --scope <kapsam> --id <kimlik>` komutu işin neden otomatik olarak kuyruğa alınamadığını açıklar.
- **Teslim ne zaman reddedilir.** Çoğu zaman `main` olan açık dal hedef olamaz. Hedef ilerlemişse, yama eskiyse ya da Git
  klasörüne başka hesaplar yazabiliyorsa teslim reddedilir; dalınız sizin yerinize yeniden tabanlanmaz.
- **Planlama izni.** Politika, planlama modeli için kişiye `model-invocation/inspect-content` iznini reddederse sohbet önerileri
  de `/do` da reddedilir; bu izin gerekir.
- **Teslimden kalan dosyalar.** `.deckent-*.aside` adlı dosyalar kalabilir; gerekmeyenleri silin.
- **İşçinin içinde.** `git restore` gibi Git dizinine yazan komutlar çalışmaz.

## ERP ve işlemler

- **Eski işlemi geri alma ya da doğrulama.** Hedef adresi değiştiyse ya da kayıtta servis bağı yoksa telafi reddedilir. Kimlik
  alanları olmayan eski kayıtlar ve 16 MiB'ı aşan kanıt masaüstünde doğrulanamaz.

## Platformlar ve kurulum

- **Değişiklik ne zaman geçerli olur.** Servis ortam değişkenlerini ve kimliğini yalnız başlarken okur: değişkeni değiştirince
  yeniden başlatın: deckent'in kendi başlattığı servis için `deckent runtime restart`, değilse kendi yöneticisi (örneğin systemd);
  açık terminaller ve MCP istemcileri yeniden açılana dek eski sürümde kalır.
- **Anahtar deposunu seçmek.** Kurulum anahtarları ortamdan okuyorsa depoyu `deckent secret store` ile seçin.

## Hafıza, ajanlar ve kurtarma

- **İlk ajanlar.** Kurulum kartı kurulacak her ajan için ayrı bir `deckent agents retire` komutu gösterir.
  Emekli ajan yeni iş almaz, geçmişi korunur. İnceleyici kurulu ve bağımsız inceleme kapalıysa kurulum özeti ve
  `deckent agents setup --status` incelemeyi nasıl açacağınızı gösterir.
- **Bağımsız inceleme varsayılan olarak kapalıdır.** İş önerilerinde açmak için kodlama işçisi kurulu bir terminalde
  `deckent coding template --provider <id> --kind independent-review --work-class review` komutunu kurulu sağlayıcının kimliğiyle
  çalıştırın. Yeni bir inceleme işçisi için deckent, yapılandırılmış kapsamda bu sağlayıcının iş türlerine bağlı
  tek güncel abonelik profilini seçer. Birden fazla profil uygunsa ekranda `--connection <profil-kimliği>` içeren
  komutlardan birini seçin. Profilleri `deckent coding` ile görebilirsiniz. İnceleme türü zaten kayıtlıysa işçisi korunur.
  Onaylamadan önce önizlemeyi okuyun. İşlem [inceleme sınıfını](../assets/native-coding/review-work-class.json),
  değerlendiriciyi ve teslim yapamayan işçiyi kaydeder. Yazarın sınıfına ve `review` sınıfına uygun farklı ajanlar atayın.
  Yeni önerideki her kodlama görevi için planda en çok iki düzeltmeli bir inceleme adımı görünür. Model katalogdan seçilir.
  Görev ayrıntıları plan kartına sığmazsa bağımsız inceleme sayısını ve sığan görev kimliklerini kartta görebilirsiniz.
  Aynı model kullanılırsa uyarı görürsünüz. Başlatmadan önce planı ve izinleri kontrol edin. Hüküm teslim yetkisi vermez.
  Örneğin inceleyici, taslağın yalnız mükerrer siparişi iptal ettiğini ve işlemi yapanın yetkisine uyduğunu denetleyebilir.
  Bağımlı görev ilk incelemenin kabulünü bekler. Tanımlı girdi yine ilk yazardan gelir.
  Sıralı işler için bağımlılığı açıkça belirtin. Bağımsız değişiklikler çakışıyorsa birleştirin veya ayrı planlar sunun.
  Yerel CLI işçisinde düzeltme otomatik tekrarlanmaz. İnceleme çıktısını okuyun, dış etkileri kontrol edin,
  işi kapatıp düzeltmeyi yeni iş olarak açın.
  İnceleme düzeltme isteğiyle durursa inceleyici görevinde `deckent task inspect`, yazar görevinde `deckent task deliver`
  “Düzeltme istendi” mesajını, okunabilen gerekçeyi ve işi kapatma komutunu gösterir.
  Yazar görevinde `deckent task inspect` kayıtlı durumun yanında bağımsız incelemenin sonucunu gösterir.
  Kabul edilmiş bir taslak için hâlâ düzeltme gerekebilir.
  Yeni önerilere inceleme eklemeyi durdurmak için
  `deckent coding template --provider <id> --kind independent-review --work-class off`
  komutunu çalıştırın. Terminalinizde önizlemeyi okuyup onaylayın. Başlamış işlerin incelemeleri korunur.
  Değişiklikten sonra onay bekleyen planları yeniden önerin.
  Kart bağımsız inceleyicinin adını ve modelin hangi çıktıyı kabul ettiğini gösterir. Sistem doğrulaması ayrı yazılır.
  B, A’nın kabul edilen yamasından başlarsa ve önce A teslim edilirse B’nin kartı yalnız kalan değişiklikleri gösterir.
  Bu kural inceleme veya teslim izni olmasa da geçerlidir. Örneğin A `a.txt` dosyasını yazdıysa ve B `b.txt` dosyasını
  eklediyse A’yı commit ettikten sonra da yalnız `b.txt` görünür.
  Önce B’yi teslim ederseniz önizlemede “A görevinden geldi · a.txt” satırını görürsünüz. B’nin kapsamı dışında listelenen diğer yolları kontrol edin.
  Bu sırada bir dosyayı düzenlediyseniz `deckent task deliver` salt okunur farkın üstünde çakışmanın nedenini gösterir.
  Düzenlemelerinizi koruyun ve işi güncel dosyalarla `/do` üzerinden yeniden isteyin.
  B de `a.txt` dosyasını düzenlediyse B’nin kartında
  A’dan sonraki farkı inceleyin. Silme, çalıştırma izni değişikliği ve B’nin geri aldığı değişiklikler de görünür.
  Proje klasöründe B’yi geri alınca dosyalar B yazmadan hemen önceki hâllerine döner.
  Güncel teslimi geri almak veya yarım kalan geri almayı tamamlamak için dosyaları kontrol edin ve
  `deckent task integration-rollback --scope <kapsam> --run <iş> --task <B>` çalıştırın.
  Zaten geri alınmış bir teslimin kimliğiyle yeni geri alma isteği kart açılmadan reddedilir.
  İlk geri alma makbuzunu görmek için aynı `--delivery-command-id` ve aynı `--command-id` değerlerini birlikte kullanın.
  Geri alma doğrulanınca aynı görev için `/deliver` açın veya `deckent task deliver` çalıştırın.
  Yeni kartta güncel değişiklikleri inceleyin. Her onaylı teslimin ayrı komut kimliği ve makbuzu vardır.
  Tamamlanmış bir komutun kimliğini tekrarlarsanız ilk makbuzu alırsınız. Dosyalar tekrar yazılmaz.
  Eski bir sürüm A’nın dosyasını yarım yazım olarak gösterdiyse `deckent task deliver --scope <scope> --run <run> --task <B>`
  komutunu çalıştırın. İlk teslim kaydını kontrol edin. Yalnızca kalan dosyalar yeni kartta görünürse onaylayın.
  Yazım gerçekten yarıda kaldıysa devam etmeden önce yazılan ve yazılmayan dosya listelerini projeniz ve saklanan asıllarla karşılaştırın.
  Dal kullanıyorsanız önce A’yı benimseyin. B o izinli dalı taban alabilir. B’yi benimsemek için ayrıca onay gerekir.
  B, A’nın değişikliğini geri aldıysa dalın teslim kartı dosyanın ilk hâline döneceğini gösterir.
  Birleştirme gerekiyorsa veya incelenen sonuç değiştiyse güncel hedef üzerinden yeni iş açın ve tekrar inceletin.
- **Hafıza ve kurtarma.** Kendiliğinden hafıza yalnız `small` işlerden öğrenir. Aday toplamak için tek üretici yeter; onları
  kendiliğinden doğrulamak, metni alan ikinci bir üreticinin bağlı modelini ister. Değilse `deckent memory review` kullanın.
  Kendiliğinden kurtarma size ait kesin politika kuralı ister. Elle yazılmış kalıcı onayların başlangıç zamanı görünmez.
- **Ajan işleri.** `/agents` görünümünü açın veya `deckent agents --scope <id>` çalıştırın. Her görevde kayıtlı ajan sürümünü,
  seçim nedenini, iş içindeki sırayı ve varsa bekleme nedenini görürsünüz. Koşan, doğrulanan ve teslim edilen işleri ajan ve
  iş türü başına ayrı izleyin. Ajansız bir sipariş düzeltmesi de kendi iş türünde görünebilir. Sonraki sayfa için `/agents 2`
  veya `deckent agents --page 2 --json`, ayrıntılı karne için `deckent agents stats <ajan-kimliği>` kullanın.
  İlk sayfa onay bekleyen planları ayrı gösterir. Bu planların görevleri henüz başlamamıştır.
  “Tamamlandı” sayısı, kanıta dayanarak çıktıyı kabul eden veya düzeltme isteyen incelemeleri kapsar.
  İnceleyici kabul etmeden işi kapatırsanız yazarın denemesi doğrulanmış sayılmaz. “Geri alındı” yazan teslim, teslim toplamından çıkar.
  Bekleyen kararlar için `/approvals`, liste kısmi kaldıysa eski işler için `/runs` yazın. Onay durumu okunamıyorsa erişiminizi kontrol edin.
  Liste sınırı karneyi etkilemez. Ölçüm okuması kısmi kaldıysa sayılar yalnız okunan bölümü kapsar. Okunamayan kayıtları `deckent doctor` ile kontrol edin.
  Katalog boşsa ve bütünlük anahtarı yoksa CLI yetkili kişiye ilk kurulum yolunu gösterir. Anahtar doğrulanamazsa kayıtlı ajanlar
  kapalı kalır. Ajansız işler ve iş türleri görünür. `deckent agents setup --status` kaydın başlayıp başlamadığını gösterir.
- **Ajan karneleri.** Kurulum, imza anahtarı dosyasını yazıp kaydını yapamadan kesilirse dosya kalır ve kullanılmaz: deckent kime ait
  olduğunu kanıtlayamadığı için yalnız bildirir. Onay beklerken ayarlar değişirse yeni istek gerekir. Kurulum sürerken servisi
  başlatmayın; o anda değişen bir ayarla başlayabilir.
- **BeUser yürüyüşleri** Docker'lı Linux ister. Yürüyüş, işlemin yetkili ya da güvenli olduğunu doğrulayamaz, hazırlayamadığı
  dalları bilinmiyor diye bildirir, meşru bir yinelemeye "takıldı" diyebilir ve tahmini belirteçler yüzünden erken durabilir.
  Mühürlü BeUser kurulumu yedeği, geri yüklemeyi ve defter yükseltmesini reddeder. Sonucu kusur saymadan önce kanıtına bakın.

## Arayüz

- **Zil ve düzenleyici.** Zil, odak bildirimi ister (tmux'ta `focus-events`). Ctrl+G ile düzenleyici açıkken kart gösterilmez.
