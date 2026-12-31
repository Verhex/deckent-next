# Bilinen sınırlar

[English](known-limits.md) · [Yükseltme notları](upgrade-notes.tr.md)

Güncel sürümde çalışmayan, kanıtlanmamış ya da dikkat isteyen konular ve yapabilecekleriniz.
deckent bir ön sürümdür, tarih sözü vermez. Düzelen sınır bu sayfadan çıkar. Sürümler arası geçiş
[yükseltme notlarındadır](upgrade-notes.tr.md); bu sayfanın 2026-12-31'de yerini aldığı uzun metin
son hâliyle okunabilir ([Türkçe](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.tr.md), [İngilizce](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.md)).

## En önemliler

- **Hesabınızdaki başka programlar.** deckent, sizi terminal taklidi yapan ve aynı işletim sistemi hesabında çalışan başka bir
  programdan kesin olarak ayıramaz. Böyle bir program onay verebilir, servisi kullanabilir, politika ve kimlik dosyalarını
  değiştirebilir. Güvenmediğiniz yazılım ve ajanları Docker ve sudo yetkisi olmayan ayrı bir hesapta çalıştırın.
- **Kabul edilen kod varsayılan olarak bağımsız denetlenmez.** Kabul; çıkış koduna, saklanan yamaya ve işçinin kendi denetimine
  dayanır. Kendiliğinden birleştirilen düzenlemeler mantıkça yanlış olabilir. Değişiklikleri inceleyin ya da
  `execution.adoption.verification` ayarını `required: true` ile kurun.
- **Geri alınan değişiklik geri gelebilir.** Zincirdeki sonraki bir görev dosyayı ilk hâline döndürürse teslim, önceki değişikliği
  geri almaz. Teslim edilen dosyaları denetleyin ve o değişikliği yeni bir iş olarak isteyin.
- **İşin bütçesi yalnız başlamadan denetlenir.** Sonradan işi durdurmaz; tek iş, kapsamın bütün bütçesini kullanabilir. Kapsam
  bütçesini küçük tutun ve sağlayıcınızda kredi sınırı koyun.
- **Abonelikler ücretli ek kullanım harcayabilir.** Hesabınız izin veriyorsa Claude sohbeti bir bildirimden sonra ücretli ek
  kullanımla sürer ve deckent tutarı göremez. `models.headless.paidExtraUsage` ayarındaki `stop-at-limit` yalnız CLI sınırı
  bildirdikten sonra durdurur; ücret önce doğabilir ya da hiç bildirilmeyebilir, çökme kaydı yitirebilir. Kesin önlem için ek
  kullanımı sağlayıcı hesabınızda kapatın. Codex kredi denetimi yalnız etkinleştirme anını kapsar.
- **Tek bozuk iş kaydı, işçi havuzunu durdurur.** O havuzda yeni iş reddedilir ve tek kayıt onarılamaz. Bozulmadan önce alınmış
  kurtarma seti havuzu geri getirir, ama sonraki kayıtlar kaybolur.
- **macOS: kayıtlı anahtarlar beta.2.3'ten beri okunamıyor.** Şifreli anahtar deposu orada açılmaz ve sonradan çıkış yolu yoktur.
  Bu depoyu kullanan mevcut Mac kurulumunu yükseltmeyin. Her anahtarın güvenli kopyasını saklayın. Yeni kurulumda anahtarları
  ortam değişkeniyle verin.
- **Bağlı projeleri olan taşınmış bir kaynakta `deckent init identity --new` çalıştırmayın.** Komut reddedilmez ve o projeler
  kaynağını yitirir. `deckent terminal attach --relocate --scope <id> --apply` kullanın. `--new` komutunu hesabınızdaki her
  program çalıştırabilir.
- **Sohbet düzenlemelerinin geri alması yoktur.** Sohbet, betik ve araç ayarları dâhil dosyaları doğrudan değiştirir; başka bir
  programın aynı anda yazdığı kaybolabilir. Sürüm denetimi kullanıp farkı inceleyin. `terminal.directWork` ayarını `false` yapmak
  bunu yalnız işçi kaydı ayarlanmış projede önler.
- **Sonucu belirsiz ERP yazması kaydını kilitler.** Hedef doğrulayamazsa (HTTP 202 doğrulanmamış sayılır) kayıt elle kapatılamaz.
  Hedefte `idempotencyLookup` açın ve hedef yanıt verebildiğinde aynı komutu aynı kimlikle yeniden gönderin. Hedef yalnız anahtarı
  kesinlikle almadıysa 404 dönmelidir; bekleyen yazma için dönen 404, deckent'in onu yeniden göndermesine yol açar. 202 dönen
  hedefleri yalnız deneme ortamında kullanın.

## Güvenlik ve sırlar

- **Yalıtım bilgisayarınıza bağlıdır.** API ya da yerel modelle, çalışan bir yalıtım yoksa kabuk komutları bildirimden sonra
  yalıtımsız koşar; bunun yerine reddetmek için `terminal.shell.realm` ayarını `require-sandbox` yapın. Abonelik sohbeti her zaman
  yalıtım ister ve tam erişim kipi yoktur. Ubuntu 24.04+ bubblewrap'ı engelleyebilir; yönetici 0.12+ sürümü AppArmor profiliyle
  kurabilir. Yalnız Landlock varken tam erişim ve 20.000 kaydı aşan projelerde kabuk komutları reddedilir ve tam yalıtım eksik
  olabilir. Kabuk komutu ana makinede ya da zayıflamış yalıtımda koşmuş deneme, onayının süresi dolunca yeniden başlatılamaz.
- **Yalıtılmamış programlar servisi siz gibi kullanabilir**; yalnız kişiye ayrılmış değişiklikler hariçtir. `DECKENT_GLOBAL_HOME`
  klasörünü proje dışında tutun; proje içini gösterirse projenin MCP sunucuları başlamaz.
- **Cursor işçisi ve Docker'daki Codex, araçlarını çağrı başına sormadan kullanır.** Onları yalnız kapsayıcı, çalışma kopyası ve
  teslim denetimi sınırlar. Bağlı Claude ya da Codex işçisini yeğleyin; onun kartları tek seferliktir, yinelenen istekler yeniden
  sorar.
- **İşçi kapsayıcılarında oturumlar.** Cursor işçisi erişim belirtecinizi alır; orada çalışan kod onu kullanabilir. Codex Docker
  işçisinde her süreç, belirteci görmeden, deneme başına en çok 1.024 istekle aboneliğinizi harcayabilir. Claude aboneliğinin
  Docker işçisi yoktur.
- **Proje dosyalarındaki sırlar.** deckent iş başlamadan bilinen anahtar biçimlerini bulur; düz parolaları, Git geçmişindeki
  sırları ve bağımlılık klasörlerindeki sıkıştırılmış veriyi bulmaz. Tanımlı bağımlılıklarda bilinen sır değerleri, reddedilen
  anahtar dosyaları ve tanınan ikili biçimlerdeki özel anahtarlar ile belirli sağlayıcı belirteçleri işi durdurur; oradaki diğer
  sır benzeri metin yalnız incelemeniz için listelenir. Onayladığınız tanınmamış bir sır model sağlayıcısına gidebilir, yeniden
  kullanılabilir onay sonraki işçileri de kapsar ve onu geri çekmek çalışanları durdurmaz. İşçi, Git geçmişindeki yönerge
  dosyaları dâhil bunların hepsini okuyabilir. Sırları geçmişten çıkarın, yenileyin ve sır deposu kullanın. Adı `secret` ya da
  `token` ile biten ayar, değeri yalnız bir ad olsa da işçiyi durdurabilir. Büyük klasörlerde `execution.secretGate.timeoutMs`
  değerini yükseltin.
- **Tam erişim yalnız bilinen kimlik dosyası yerlerini gizler.** Özel adlı anahtarlar ve ev klasörünüzdeki alışılmadık klasörler
  okunabilir kalır. Oturum dosyasının korunması, klasöründeki diğer ayarları gizlemez. Böyle dosyaları başka yerde tutun.
- **İşçiler ana makinenin çekirdeğini paylaşır**; Docker'da da Linux yalıtımında da çekirdek düzeyindeki kaçış durdurulmaz.
  Güvenilmeyen iş için ayrı makine kullanın. Docker işçisi yalnız model sağlayıcısına ulaşır; başka servisin soketini taşıyan
  klasörü bağlamayın.
- **Dış MCP istemcileri yapay zekânızın izinlerini paylaşır**; bütçenizdeki model çağrıları da buna dâhildir. Onları reddetmek
  yerleşik ajanı da durdurur. Yalnız güvendiğiniz istemcileri bağlayın. Yapay zekâya bir iznin yalnız bir parçasını verdiyseniz
  orada yine sorar. Yalnız öneri iznini geri almak için
  `deckent policy upgrade --template current --scope <id> --rollback --only ai-proposals` çalıştırın; `--only` olmadan en yeni ek,
  yani yapay zekânın yürütme izni kalkar.
- **Claude CLI'ın yerleşik eklentilerine incelenmeden güvenilir**; gereksiz trafiğinin kapanması istenir ama doğrulanmaz. Sizin
  kurduğunuz eklentiler reddedilir.
- **Bazı değişiklikler etkileşimli terminalde bir kişi ister**: sırlar, korunan ayarlar, izin genişletmek ya da kapalı kipi açmak
  ve MCP sunucusuna güvenmek. Betikler ve yapay zekâ reddedilir, istek sıraya alınamaz. Kişinin boru ya da SDK ile verdiği bazı
  kararlar denetim kaydında `ai-policy` diye görünür; kayıtlı kişiye ve kurala bakın.
- **Denetim sırasında değişen dosyalar.** Bağlama noktaları ve yollar işlemden önce denetlenir, sonra izlenmez; deckent çalışırken
  proje klasörlerini değiştirmeyin. Kabuk koruması tek tırnak içindeki `$DECKENT_HOME/x` gibi metni de reddeder.
- **Geri alınmış denetim geçmişi fark edilmeyebilir.** Hesabınızdaki bir program eski geçmişi yerel kontrol noktasıyla birlikte
  geri koyabilir. Kontrol noktalarını `deckent audit verify --export-checkpoint` ile dışarı alın, başka cihazda saklayıp
  karşılaştırın.
- **Paket onayının boyut sınırları vardır.** 16.384 UTF-16 kod birimini aşan inceleme tek iş için onaylanamaz; yeniden
  kullanılabilir onay ister, o da proje ve kurulum ayarları tek dosyadayken reddedilir. Mühürlü paketler varsayılan 2 GiB ortak
  depoyu paylaşır (`installation.sealedPackageStoreMaxBytes`).

## Veri, yedek ve anahtar deposu

- **Yedekler yalnız kısmen şifrelidir.** Defter ve durum arşivi okunabilir dosyalardır; setleri şifreli diskte, parolayı ayrı
  yerde tutun. Bağlı her projenin kendi defteri vardır ve kendi yedeğini ister. Oluşturma, doğrulama ve geri yükleme bütün
  kapsamları kapsayan tek bir izin ister; herhangi bir kapsamdaki ret ya da onay kuralı onları durdurur. `deckent backup` yalnız
  varsayılan klasörü listeler; diğer setleri `--set` ve tam yol ile belirtin.
- **Geri yüklemeden sonra** zamanlanmış yedek kapalıdır: `backup.schedule` ayarını yeniden seçin. Sağlayıcı anahtarları, oturumlar
  ve yedek parolası sette yoktur; yeniden girin. Set, deckent'in kendi yetki anahtarını şifreli olarak taşır. Önce servisi
  `deckent runtime shutdown` ile durdurun.
- **Kopyayı asıl kurulumla birlikte çalıştırmayın.** Aynı makine kimliği ve yolu taşıyan kopya asıl sayılır, anlık görüntü geri
  alınmış izinleri geri getirir ve eski bilgisayar anahtar deposu kopyasını açabilir. Proje kimliği olmadan yapılan geri yükleme
  yalnız veriyi getirir; dış yazmalar kapalı kalır.
- **Yükseltilen defteri eski deckent açamaz.** Geri dönmek, yükseltmeden önceki yedeği geri yüklemektir. Günlük takvim o anda yeni
  yedek almaz; kendiniz alın ya da `before-upgrade` seçin.
- **Sahiplik kaydını yitiren proje kasası kilitli kalır** ve onu onaran komut yoktur. Kasa klasörünü saklayın: anahtarlar hâlâ
  içindedir.
- **Şifreli anahtar deposu, yerel diski ve makine kimliği olan tek bir bilgisayar ister.** WSL'deki `/mnt/c` dâhil, ağ ya da
  paylaşım olduğunu tanıdığı klasörlerde açılmaz; kapsayıcı içinde bu köken görünmeyebilir ve disk tanınmayan sayılır, depoyu
  oraya koymayın. Kapsayıcılarda `installation.machineIdentity.source` ile kalıcı bir dosya gösterin. btrfs, xfs, virtio ve
  tanınmayan disklerde depoyu bir kez kişi doğrular, değiştirilen disk fark edilmeyebilir ve ChatGPT girişi çalışmaz; bu yalnız
  benzetilmiş disklerle denendi. Kasa ürünleri için hazır bağlayıcı yoktur. Aynı hesabın en çok 16 kurulumu depoyu paylaşabilir ve
  her biri bütün anahtarları okuyup silebilir.
- **Anahtar deposunu taşıma ya da geri yükleme.** Depo yalnız dosyaları imzalı kayıtla eşleşirse taşınır; anahtarlar değiştikten
  sonra eski yoluna dönemez. Ardından ChatGPT'ye yeniden giriş yapın. Dosyalarını geri yüklemeden önce bütün deckent süreçlerini
  durdurun. Defter yükseltmesi beklerken sınırlı sayıda anahtar kararı kaydedilebilir; yer açmak için servisi başlatın.
- **Ayar klasörlerini ayrı ve yerinde tutun.** Proje ve kurulum ayarları tek dosyadaysa geri yükleme onları karıştırabilir ve
  yalnız projeye yazma reddedilir. Genel klasör sembolik bağlantı olmamalı; kurulum, giriş ya da yazma sırasında taşınmamalıdır.
  Sır başvuruları (`$DECK:`) yalnız kurulum ayarında çalışır.
- **Hafızadan silmek her kopyayı silmez.** `deckent memory purge` işçi çıktılarındaki, işlerin dondurulmuş bağlamındaki, eski
  yedeklerdeki ve ikinci model sağlayıcısındaki kopyaları bırakır. Başka süreçler okurken eski metin veritabanının yazma
  günlüğünde de kalabilir.
- **Aynı defteri kullanan süreçler tek yerel veritabanını paylaşır.** `ATTEMPT_STORE_BUSY` yazmanın reddedildiğini söyler: aynı
  komutu yineleyin ya da `storage.sqlite.busyTimeoutMs` değerini yükseltin. `ATTEMPT_STORE_OUTCOME_UNKNOWN` yazmanın gerçekleşmiş
  olabileceğini söyler: önce kaydı denetleyin ve ilk komut kimliğini koruyun.

## Modeller, abonelikler ve harcama

- **Göremeyebileceğiniz abonelik kullanımı.** Codex metin sohbetinde ve Brain'de CLI, kotası deckent'e görünmeyen yardımcı ajanlar
  başlatabilir. Bir Codex girişi en çok sekiz, Claude bir işçi çalıştırır; ayrı kurulumlar ortak girişi eşgüdümlemez. Plan
  sınırından sonra grubundan ayrılan süreç, kapsayıcının süresi dolana dek koşabilir.
- **USD bütçesinin kapsamı.** Her kapsamın, bütün sağlayıcıların paylaştığı tek bütçesi vardır. Abonelikler ve yerel modeller
  bütçeden düşmez; Codex ve Cursor işçileri maliyet göstermez. Kayıtlı harcama faturanızdan farklı olabilir. Kullanım verisi
  olmadan biten ücretli çağrının ayrılan tutarı tutulu kalabilir; bunu kişi, etkileşimli terminalde
  `deckent models reconcile-spending --input <file>` ile çözer. OpenRouter kredi sınırını ve "Prevent overrides" ayarını kendiniz
  denetleyin.
- **Uzak modeller doğrulanmış USD fiyatı ister.** Zhipu GLM China bu yüzden reddedilir, DeepSeek en yüksek fiyatıyla sayılır.
  Başka makinedeki model sunucusu ayrıca HTTPS ve katalogda fiyat satırı ister.
- **ChatGPT tarayıcı girişi yalnız sohbet içindir**; Linux ya da WSL ve kişiye özel yerel klasör ister. İşçiler için Codex CLI
  girişini kullanın. SSH ile geri dönüş kapısını yönlendirin ya da Codex CLI cihaz kodunu kullanın. Süresi dolunca giriş bir süre
  kullanılamayabilir. İşçi başlarken giriş kaybolursa deneme belirsiz görünebilir; yinelemeden önce inceleyin.
- **Hangi CLI girişleri bağlanır.** npm ile kurulan Codex yalnız Linux x64'te ve standart yerleşimde kendiliğinden bağlanır;
  değilse `--executable` ile doğrulanmış yolu verin. deckent'in durum klasörü dışındaki giriş yalnız tek model çağrılarına yarar;
  sohbet ve işçiler için `--config-dir` olmadan yeniden giriş yapın, sonra aynı modeli yine o seçenek olmadan yeniden bağlayın.
- **Bağlama ya da rıza yarıda kalırsa.** Politika bağlantı profili için onay istiyorsa rıza değişikliği hiç tamamlanmaz; o yazmaya
  izin verip yeniden bağlayın. Bazı iş türleri eski profilde kalabilir ve bağlama yinelenince diğer modeller taşınmaz: sonuçtaki
  onarım komutunu çalıştırın. JSON, MCP ve SDK sonuçları bu komutu yazmaz. Etkinleştirme beklerken ayar değişirse yeni isteği
  onaylayın.
- **Sağlayıcı kanıtının sınırları vardır.** deckent, Codex ya da Cursor işçisinin hangi modeli kullandığını her zaman kanıtlayamaz
  ve yalnız Codex'in bildirdiği işlemleri görür; asıl sınır yalıtımdır. Docker'daki Codex işçisi kendi model günlüğünü
  değiştirebilir: `client-reported` model bir beyandır, denetim değildir; iş, model adı olmadan da kabul edilebilir. Cursor bir
  modelin adını değiştirirse denemeleri, siz yeni katalog kaydedene dek bekler; paketteki katalog yalnız birkaç model içerir.
  "Doğrulandı" son kayıtlı denetimdir ve doctor, yaptığınız Codex güncellemesini yine isteyebilir.
- **MCP sunucuları.** OAuth girişi isteyen uzak sunucular desteklenmez. Projenin `.deckent/mcp.json` dosyası yalnız birkaç temel
  ortam değişkenini okur. `deckent mcp import` seçilen istemcinin bütün sunucularını alır; fazlasını `deckent mcp remove` ile
  kaldırın.
- **Gölge kip ücretsiz değildir.** Hafıza doğrulaması ya da kendiliğinden kurtarma `shadow` iken deckent yine model çağırır, ona
  veri gönderir ve masraf doğurabilir.

## İş, onay ve teslim

- **Teslim, ayarlanmış tek Git deposunda çalışır.** İş sistemlerindeki işin sonucu bu yolla teslim edilmez. Dosyalarınıza yazmak
  için Linux, Git 2.40+, deponun üst klasörü ve Git süzgeci olmayan dosyalar gerekir; değilse `execution.deliveryMode` ayarını
  `reference` yapın. Çoğu zaman `main` olan açık dal hedef olamaz. Hedef ilerlemişse, yama eskiyse ya da Git klasörüne başka
  hesaplar yazabiliyorsa teslim reddedilir; dalınız sizin yerinize yeniden tabanlanmaz. Kuyruk uzak sunucudaki dal korumasını
  okumaz: korunacak dalları `execution.adoption.protectedTargets` içine yazın. `.pem` ve `.key` gibi anahtar dosyaları hiçbir
  zaman teslim edilmez.
- **Çakışan işler.** Farklı işler ya da bir iş ve siz aynı dosyaları düzenleyebilirsiniz; çakışma yalnız teslimde görünür. Plan
  kartı depoyu yazmaz; kart açıkken `execution.workTargets` ayarını değiştirmeyin.
- **Süre dolması, durma ya da iptalden sonra.** Yeniden başlayan deneme önceki düzenlemeler olmadan başlar; iptal görünen adım
  dosya ya da kayıt değiştirmiş olabilir. Yeniden başlatma denetimi yalnız işçinin kaydettiği etkileri görür, teslimleri ve dış
  çağrıları görmez. İşi yinelemeden önce hedef sistemi denetleyin; doğrudan teslimi ilk kimlikleriyle yineleyin. Korunan işçi
  doğrulaması ve öldürülen kapsayıcıdan sonraki kurtarma, birleşik sürümde henüz kabul edilmedi.
- **Kaybolan işçi yerini tutar.** Kendiliğinden kurtarma kapalı başlar; süreç bittiğinde yeri `deckent run cancel` ile boşaltın.
  Servis günlüğü, kaldırıldığını doğrulayamadığı bir ortam denetimi kapsayıcısının adını yazarsa yalnız onu
  `docker rm --force <name>` ile kaldırıp servisi yeniden başlatın. Uzun süre sessiz kalan komut takılmış sanılabilir; böyle
  işlerde sessizlik sınırını yükseltin.
- **Onaylandı ama başlamadı.** Servis, onayınız ile yapay zekânın önerdiği işin başlaması arasında durursa önce işin kaydedilip
  kaydedilmediğine bakın: kaydedildiyse iptal edip belirsiz etkileri uzlaştırın, sonra yeni kimliklerle yeniden önerin. Siz
  onaylarken yetki ya da dosyalar değişirse kararı yinelemeden önce onayın durumuna bakın.
- **Plan kartını okuyun.** İşçiler proje yönergelerini siz güvenene dek yok sayar; Git hedefi ayarlıysa temel dala commit edilmiş
  hâli, değilse proje klasöründeki dosya geçerlidir. `/do` uyarmaz; `deckent coding instructions status` ile bakın. Planlayıcı
  gereğinden geniş iş sınıfı seçebilir, kartlar riski ve geri almayı çoğu zaman yazmaz, rapor kanalı olmayan işçi raporsuz kabul
  edilebilir.
- **Başlatma sınırları** kapalı gelir, en çok 200 iş ve 92 gündür, hesabınızdaki her program kullanabilir. Klasörleri neyin
  sorulmadan başlayıp teslim edileceğini belirler; işçinin kendi çalışma alanında neyi okuyup değiştirebileceğini sınırlamaz.
  Ayarı kapatmak yalnız yeni başlangıçları engeller. Kural değişince eski sınır etkin görünebilir: açık işlerini de durdurmaya
  çalışan `deckent permit withdraw` komutunu çalıştırın, sonra yenisini çizin. Politika, planlama modeli için kişiye
  `model-invocation/inspect-content` iznini reddederse sohbet önerileri de `/do` da reddedilir; bu izin gerekir.
- **Teslim pencereleri.** Geri alma penceresi yoktur: dosyalar teslim edilen içeriği taşırken, gösterilen kimliklerle
  `deckent task integration-rollback` kullanın. Pencere doğrulama işi başlatamaz, yalnız 200 iş arar ve ilgisizleri
  listeleyebilir; doğrulamayı `deckent run create --verify-delivery <delivery-id>` ile başlatın, sonucunu
  `deckent task integration-adopt` komutunda `--verification-run <run-id>` ile verin. Yapıştırılan tek satırlık `y`, komut satırı
  sorularında onay sayılabilir. `.deckent-*.aside` adlı dosyalar kalabilir; gerekmeyenleri silin.
- **İşçinin içinde.** `git restore` gibi Git dizinine yazan komutlar çalışmaz. Ortamınız yüzünden reddedilen görev yine ajanın
  karnesine yazılır.
- **Her yama için kart açmadan teslimin iki yolu vardır.** Kapalı gelen `execution.adoption.workPermit`, plana verilen onayın
  küçük parçaları da teslim etmesini sağlar. Terminale yazılan teslim emri terminal kapandıktan sonra da, süresi dolana ya da geri
  çekilene dek geçerli kalabilir; sistem denetimi ayarlıysa kendi denetimi doğrulanmamış işi yamayı göstermeden kabul eder. Teslim
  başlamadan önce işi bekleterek, kenara ayırarak, kapatarak ya da reddederek emri geri çekebilirsiniz. Öneri JSON'undaki
  `delivery` alanı kabul edilen parçaları kuyruğa alır, etkisi başlamadan duran teslimi bir sınır içinde yeniden kuyruğa koyabilir
  ve çakışmada bir işçi daha başlatabilir: onu yalnız kişi gönderebilir ve her teslim yine sorar.
- **Hassas dosya denetimi içeriğe değil ada bakar.** Kendi yerlerinizi `alwaysAskPaths` içine ekleyin. Boyut sınırları parça
  başınadır, işin toplamı için sınır yoktur; reddettiğiniz değişiklik, üstüne kurulan sonraki parçayla gelebilir. Bağımlı yamaları
  da inceleyin.
- **Teslim çakışması ikinci bir işçi çalıştırabilir.** `/deliver` ya da öneri JSON'undaki `delivery` alanı sonrası uygun görev
  varsayılan olarak bir kez daha denenir ve ek kota ya da para harcar. Önlemek için `targetQueue.reattempts` değerini `0` yapın.

## ERP ve işlemler

- **Hazır ERP bağlayıcısı yoktur.** Genel HTTP hedefi kimlik bilgisi göndermez; giriş isteyen ERP kendi bağdaştırıcınızı ister.
  Team ve Enterprise paketleri (SSO, filo yönetimi, merkezi politika, iki kişili devir) henüz yoktur. ERP sonuçları defterde
  kalır, ayrı denetim olayı olmaz.
- **İşlemler temel düzeydedir.** JSON olarak girilir (`--example` ve `--schema` yardımcı olur), geçmişi listelenemez; önceki ve
  sonraki hâl değil, gönderilen alanlar görünür. Okuma yalnız kaydın sürümünü verir. Bazı retler yalnız kod gösterir.
  `deckent operation inspect` için her komut kimliğini saklayın; politika buna doğrudan izin vermelidir.
- **Eski işlemi geri alma ya da doğrulama.** Hedef adresi değiştiyse ya da kayıtta servis bağı yoksa telafi reddedilir. Kimlik
  alanları olmayan eski kayıtlar ve 16 MiB'ı aşan kanıt masaüstünde doğrulanamaz.
- **Yitirilen proje kimliği, ayarlı ERP yazmalarını** `PROJECT_IDENTITY_UNAVAILABLE` ile durdurur. Onu yalnız doğrulanmış tam
  yedek geri getirir.

## Platformlar ve kurulum

- **Desteklenen: Linux x86_64 ve WSL2 üzerinden Windows**; Node.js 24.22.3+ ya da 26.13.1+ (25 değil). Doğrudan Windows, macOS ve
  arm64 desteklenmez: servis, yedek ve yalıtım orada çalışmaz ya da kanıtlanmamıştır; macOS terminaldeki kişiyi doğrulayamaz.
- **Henüz yayımlanmadı:** npm paketi, masaüstü uygulaması, pano, uzak HTTP API'si, Hub araması ve yayımı. Kaynaktan kurun;
  terminali, komut satırını, MCP ya da SDK'yı ve doğrulanmış çevrimdışı paketleri kullanın. `SKILL.md` dışında dosya isteyen
  beceriler çalışmaz.
- **Henüz kanıtlanmadı:** ana yolculukların birleşik sürümde tam kabulü, temiz makinede yardımsız ilk kullanım, büyük ölçek ve
  kuyruk yükü; hafıza, ajan gelişimi ve kendiliğinden kurtarmanın uzun gerçek kullanımı (kapalı gelir, eşikleri geçicidir).
  Terminal; gerçek Windows Terminal, macOS Terminal, VS Code ve tmux üzerinde denenmedi. Kendi iş hacminizi önce deneme
  kurulumunda deneyin.
- **Docker hâlâ gerekir**: kurulumda ikinci sağlayıcı ve Docker işçileri için. Kurulumdan Docker kurmak yalnız listelenen Ubuntu
  ve Debian sürümlerini kapsar, gerçek kurulumla denenmedi. Araç güncellemesi `WORKER_IMAGE_CONSENT_MISSING` ile durursa `/setup`
  içindeki işçi kartında izin verin.
- **Servis ve bilgisayar değişiklikleri.** İzinler bilgisayarın adına bağlıdır; ad değişince eskisini geri getirin, kapsayıcılara
  sabit `--hostname` verin. Aynı kullanıcı numarası ve proje yolunu taşıyan iki WSL dağıtımı birbirini engeller. Servis ortam
  değişkenlerini ve kimliğini yalnız başlarken okur: değişkeni değiştirince `deckent runtime restart` çalıştırın;
  `service.identity` ayarından sonra bir kez elle durdurun. Yeniden başlatma süreyi aşarsa yineleyin. systemd dışındaki servisi
  kendi yöneticisinden yeniden başlatın; açık terminaller ve MCP istemcileri yeniden açılana dek eski sürümde kalır.
- **Yarıda kalan kurulum.** İlk kurulum kimliğini yazarken durursa o klasöre dokunmayın, yenisini kullanın. Bozuk ortak kayıt
  kendiliğinden onarılmaz ve genel klasörü engeller; yedekten geri getirin. Kurulum anahtarları ortamdan okuyorsa depoyu
  `deckent secret store` ile seçin. `CONFIG_WRITE_LOCKED` on dakikada kalkar; kilidi silmeyin.

## Kurulumun konumu değiştiğinde

- **Taşınan kurulumu onarma.** Hâlâ kayıtlı yerinde duran kaynakta `--keep` ve `--new`, bağlı projeleri korumak için reddedilir.
  Taşınmış kaynakta `--new` reddedilmez ve kullanılmamalıdır. İki durumda da
  `deckent terminal attach --relocate --scope <id> --apply` çalıştırın. Kayıtlı kaynak olmayan projede
  `deckent init identity --keep` yeterlidir. Başka diskteki bağlı proje yeniden başlatmadan sonra durabilir; kendi klasöründe
  `deckent terminal attach --relocate --scope <id> --apply` çalıştırın. Taşıma, denetim kaydında boşlukla başarılı olabilir; kaydı
  denetleyin ama yalnız boşluğu doldurmak için taşımayı yinelemeyin. Bazı kapsayıcılardaki gibi makine kimliği yoksa her disk
  numarası değişiminde kişiye sorulur; `installation.machineIdentity.source` ayarlayın.
- **Bağlı projeyi geri çekmek kalıcı olabilir.** Yeniden başlatma ya da taşıma kaydı güncelledikten sonra `--revoke` ya da
  `--detach` ile çekilen bağ geri getirilemez. `--unregister` sonrası başka kurulumu kaydetmek eski proje listesini siler; o
  projeleri önce geri yükleyin, yedekleyin ya da kaldırın. `--register --expect`, kart açıkken klasörü yeniden beliren projeyi
  düşürebilir. Bağlı projenin yolu değiştirilemez.
- **Taşımayı kim doğrulayabilir.** Taşınan kurulumlara izin veren politika kuralı politikayla kopyalanır, böylece kopya kendini
  kabul edebilir; yalnız gerekirse ekleyin. Kendi terminali olan ve bilinen işaret taşımayan yapay zekâ aracı kişi sayılır; onu
  `cli.agentEnvironment` içinde bildirin. Şirket politikası, terminaldeki kişinin kimliği korumasını engelleyemez.

## Çekirdek katmanlar

- **Hafıza, ajanlar ve kurtarma.** Kendiliğinden hafıza yalnız `small` işlerden öğrenir. Aday toplamak için tek üretici yeter;
  onları kendiliğinden doğrulamak, metni alan ikinci bir üreticinin bağlı modelini ister. Değilse `deckent memory review`
  kullanın. Her yeni ajanı kişi terfi ettirir, henüz hiçbir şey kendiliğinden daraltılmaz. Kendiliğinden kurtarma size ait kesin
  politika kuralı ister. Politika kararları kaydedilir ama canlı incelenmez. Elle yazılmış kalıcı onayların başlangıç zamanı
  görünmez.
- **BeUser yürüyüşleri** Docker'lı Linux ister. Yürüyüş, işlemin yetkili ya da güvenli olduğunu doğrulayamaz, hazırlayamadığı
  dalları bilinmiyor diye bildirir, meşru bir yinelemeye "takıldı" diyebilir ve tahmini belirteçler yüzünden erken durabilir.
  Mühürlü BeUser kurulumu yedeği, geri yüklemeyi ve defter yükseltmesini reddeder. Sonucu kusur saymadan önce kanıtına bakın.
- **Bütünleştirme yapanlar için.** SDK hâlâ düşük düzey ayar yazıcılarını dışa açar; yalnız yönetilen işlevleri kullanın. Yerel
  işçilerin işlemci ve bellek değerleri tahmindir, faturaya dayanak olmaz.

## Hub paketleri ve kaldırma

- **Kaldırma yalnız Linux'ta çalışır.** "Her şeyi sil" yalnız veri proje klasöründeyse eksiksizdir; değişmiş, tanınmayan, Git'te
  izlenen dosyalar ve paylaşılan işçi imajları kalır ve listelenir. Onay isteyen politika kaldırmayı reddeder; doğrudan izin
  isteyin. `--all --force` açık işleri iptal eder, onayları reddeder, kuyruktaki teslimleri geri çeker, bekleyen çalışma
  alanlarını arşivleyip siler; belirsiz dış etkileri çözmez. Kaldırma yedeğinin yanındaki `.archive` ve `.archive.json`
  dosyalarını saklayın ve ilk proje klasörüne geri yükleyin, yoksa geri yükleme durabilir. `UNINSTALL_PLAN_CHANGED` ya da
  bilinmeyen sonuçla biterse yeniden çalıştırın.

## Bildirildi, nedeni doğrulanmadı

- **Seyrek bildirimler.** Bir işçi, depo yerindeyken bir kez "not a git repository" dedi; durdurulan bir iş de bir kez `cancelled`
  göründü. Kurulum kimliği ilk kez yayımlanırken oluşabilecek yarış, saatin yavaşça kayması ve onarılmış taşınan kurulumda
  kurulumu yeniden çalıştırmak denenmedi. Karşılaşırsanız iş kimliğini ve işçi çıktısını saklayıp bildirin.

## Arayüzdeki küçük kusurlar

- **Tuşlar ve pano.** Yavaş uzak bağlantıda ok tuşu Esc olarak ulaşıp kartı reddedebilir; harf ya da sayı tuşlarını kullanın.
  Kopyalama terminalinize bağlıdır ve 64 KiB'ta durur; bunun yerine Shift ile sürükleyin. Zil, odak bildirimi ister (tmux'ta
  `focus-events`). Ctrl+G ile düzenleyici açıkken kart gösterilmez.
- **Dil ve metinler.** Diliniz istense de model İngilizce yanıt verebilir. Saklanan kart özetleri kurulum dilini kullanır, bazı
  derleme iletileri yalnız İngilizcedir. Başka planlayıcıya geçilince nitelik notu ilk modeli yazabilir ve bir sözcük araç
  satırından sonra görünebilir.
- **Listeler ve izleme.** İş listeleri ve kısa kimlikler yalnız son işleri kapsar; eskiler için tam kimliği kullanın. Bazı
  listeler adsız iş gösterir, sınırını aşan dal ve havuzları söylemeden dışarıda bırakır ya da görme izniniz olmayan havuzları
  gizler. İzleyici sürüm ya da başlangıç saati yerine Git commit kimliği gösterir ve boşta da işlemci kullanır.
  `deckent workers watch` satır seçemez. Komutlar yaklaşık yarım saniyede başlar.
- **Tutarsız davranan komutlar.** Kurulum olmayan klasörde yalnız düz `deckent` kurulum önerir. `models connect` ve
  `models activate`, `-` ile başlayan kimlikleri reddeder; `/model` ya da SDK kullanın. Denetimi doğrulanmamış iş masaüstünde
  değil, terminalde ve yalnız yaması saklanıyorsa kabul edilir; yoksa reddedin ya da kapatın.
