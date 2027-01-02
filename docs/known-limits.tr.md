# Bilinen sınırlar

[English](known-limits.md) · [Yükseltme notları](upgrade-notes.tr.md)

Güncel sürümün kusurları, sınırları ve her biri için yapabilecekleriniz. Henüz yapılmamış özellikler burada
yer almaz; günlük kullanım bilgileri [kullanım notlarındadır](usage-notes.tr.md).
deckent bir ön sürümdür, tarih sözü vermez. Düzelen sınır bu sayfadan çıkar. Sürümler arası geçiş
[yükseltme notlarındadır](upgrade-notes.tr.md); bu sayfanın 2026-12-31'de yerini aldığı uzun metin
son hâliyle okunabilir ([Türkçe](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.tr.md), [İngilizce](https://github.com/Verhex/deckent-next/blob/ff2315f04822e15d9a5b38d1b4736b468fd33ffb/docs/known-limits.md)).

## En önemliler

- **Hesabınızdaki başka programlar.** deckent, sizi terminal taklidi yapan ve aynı işletim sistemi hesabında çalışan başka bir
  programdan kesin olarak ayıramaz; yalıtılmamış programlar servisi siz gibi kullanabilir. Böyle bir program onay verebilir,
  politika ve kimlik dosyalarını değiştirebilir, `deckent init identity --new` çalıştırabilir ve taşınan kurulumu doğrulayabilir.
  Kendi terminali olan yapay zekâ aracı, `cli.agentEnvironment` içinde bildirene dek kişi sayılır; taşınan kurulumlara izin veren
  politika kuralı da politikayla kopyalanır. Güvenmediğiniz yazılım ve ajanları Docker ve sudo yetkisi olmayan ayrı bir hesapta
  çalıştırın.
- **Kabul edilen kod varsayılan olarak bağımsız denetlenmez.** Kabul; çıkış koduna, saklanan yamaya ve işçinin kendi denetimine
  dayanır. Kendiliğinden birleştirilen düzenlemeler mantıkça yanlış olabilir. Değişiklikleri inceleyin ya da
  `execution.adoption.verification` ayarını `required: true` ile kurun.
- **İşin bütçesi yalnız başlamadan denetlenir.** Kart bunu yazar. Sonradan işi durdurmaz; tek iş, kapsamın bütün bütçesini
  kullanabilir. Kapsam bütçesini küçük tutun ve sağlayıcınızda kredi sınırı koyun.
- **Abonelikler ücretli ek kullanım harcayabilir.** Hesabınız izin veriyorsa Claude sohbeti bir bildirimden sonra ücretli ek
  kullanımla sürer ve deckent tutarı göremez. `models.headless.paidExtraUsage` ayarındaki `stop-at-limit` yalnız CLI sınırı
  bildirdikten sonra durdurur; ücret önce doğabilir ya da hiç bildirilmeyebilir, çökme kaydı yitirebilir. Kesin önlem için ek
  kullanımı sağlayıcı hesabınızda kapatın. Codex kredi denetimi yalnız etkinleştirme anını kapsar.
- **Bozuk iş kaydı yerini tutar.** Görev başına bir yer sayılır, iş listesinde ve doctor'da adıyla görünür; diğer işler başlar.
  Bozuk kayıtlar havuzu doldurursa ya da kaydın havuzu okunamazsa yeni iş yine durur. Tek kaydı onaran komut yoktur:
  `deckent pool set-capacity` ile havuzu büyütün ya da yedekten dönün.
- **macOS: kayıtlı anahtarlar beta.2.3'ten beri okunamıyor.** Şifreli anahtar deposu orada açılmaz ve sonradan çıkış yolu yoktur.
  Bu depoyu kullanan mevcut Mac kurulumunu yükseltmeyin. Her anahtarın güvenli kopyasını saklayın. Yeni kurulumda anahtarları
  ortam değişkeniyle verin.
- **Sohbet düzenlemelerinin geri alması yoktur.** Sohbet, betik ve araç ayarları dâhil dosyaları doğrudan değiştirir; başka bir
  programın aynı anda yazdığı, deckent'in kaydetmesinden hemen önceki ana denk gelirse kaybolabilir. Sürüm denetimi kullanıp farkı
  inceleyin. `terminal.directWork` ayarını `false` yapmak bunu yalnız işçi kaydı ayarlanmış projede önler.
- **Sonucu belirsiz ERP yazması kaydını kilitler.** Hedef doğrulayamazsa (HTTP 202 doğrulanmamış sayılır) önce hedefte
  `idempotencyLookup` açın ve hedef yanıt verebildiğinde aynı komutu aynı kimlikle yeniden gönderin. Olmazsa bir kişi terminalde
  `deckent operation declare` ile, gerekçe ve kanıt dosyası vererek kapatır; bu izin adıyla verilir. **Önce ERP'nin kuyruğuna bakın:**
  ERP eski yazmayı siz kapattıktan sonra uygularsa yeni işlem ikinci bir etki doğurabilir. Beyan sonradan değiştirilemez.
  Hedef yalnız anahtarı kesinlikle almadıysa 404 dönmelidir; bekleyen yazma için dönen 404,
  deckent'in onu yeniden göndermesine yol açar. 202 dönen hedefleri yalnız deneme ortamında kullanın.

## Güvenlik ve sırlar

- **Yalıtım bilgisayarınıza bağlıdır.** API ya da yerel modelle, çalışan bir yalıtım yoksa kabuk komutları bildirimden sonra
  yalıtımsız koşar; bunun yerine reddetmek için `terminal.shell.realm` ayarını `require-sandbox` yapın. Abonelik sohbeti her zaman
  yalıtım ister ve tam erişim kipi yoktur. Ubuntu 24.04+ bubblewrap'ı engelleyebilir; yönetici 0.12+ sürümü AppArmor profiliyle
  kurabilir. Yalnız Landlock varken tam erişim ve 20.000 kaydı aşan projelerde kabuk komutları reddedilir ve tam yalıtım eksik
  olabilir. Kabuk komutu ana makinede ya da zayıflamış yalıtımda koşmuş deneme, onayının süresi dolunca yeniden başlatılamaz.
- **Cursor işçisi ve Docker'daki Codex, araçlarını çağrı başına sormadan kullanır.** Onları yalnız kapsayıcı, çalışma kopyası ve
  teslim denetimi sınırlar. Bağlı Claude ya da Codex işçisini yeğleyin; onun kartları tek seferliktir, yinelenen istekler yeniden
  sorar.
- **İşçi kapsayıcılarında oturumlar.** Cursor işçisi erişim belirtecinizi alır; orada çalışan kod onu kullanabilir. Codex Docker
  işçisinde her süreç, belirteci görmeden, deneme başına en çok 1.024 istekle aboneliğinizi harcayabilir. Claude aboneliğinin
  Docker işçisi yoktur.
- **Metindeki anahtar biçimleri.** Süzgeç öneki, uzunluğu ve karakterleri denetler. Aynı biçimdeki bir kimlik
  gizlenebilir veya işçinin başlamasını engelleyebilir. 20 karakterlik GitLab koşucu anahtarı sıradan bir ad gibi
  geçebilir: `t1_`, `t2_`, `t3_`, `glrt-` veya `glrtr-` sonrasındaki harfler yalnız küçük ya da yalnız büyükse veya bölüm
  `RejectsEmptyPayments` gibi büyük harfle başlayan sözcüklerden oluşuyorsa. Ayarlı sırlar yine değerleriyle denetlenir. Süzgeç 1–20 ASCII harf veya rakam ve ardından
  bir tire içeren GitLab kurum öneklerini tanır. `glpat-` önünde `my-firma-`, `my_firma-` ve `x_` gibi birleşik önekleri de tanır.
  `glpat-` ifadesinin hemen önünde alt çizgi varsa rakamsız ve tek harf türünden 20 karakterlik bir gövde de geçer.
  Standart öneki tamamen değiştirilmiş veya alanlara bölünmüş anahtarlar gözden kaçabilir. Süzgeç Grafana Cloud
  için `glc_eyJvIjoi` biçimini tanır. Mesajlara ve iş kayıtlarına anahtar yazmayın.
- **Kasa denetiminin kapsamı.** Değer eşlemesi altı UTF-16 biriminden başlar. `test` gibi kısa bir değer,
  bildirilmemiş proje girdisi veya izinsiz ana kasa girdisi tek başına koruma sağlamaz. Anahtar biçimleri yine denetlenir.
  Denetim işlem başlarken projenin sahip olduğu erişimi kullanır. Önceki çıktıları geri alamaz.
  Ajan listesi ve teslim özeti iş başlıklarını okuma anında denetler. Kasa koruması denetlenemiyorsa başlık
  gizlenir. Başlığın gizlenmesi işin sonucu hakkında bilgi vermez.
  Kasa oluşturduktan sonra projede `git init` çalıştırmak ya da projeyi alt modüle veya ayrı Git klasörüne çevirmek
  projeyi kasasından ayırır. Yeni işler durur. Devam etmek için önceki Git düzenine dönün.
  Ana klasörü taşınmış bağlı bir worktree'de de yeni işler durur. `git worktree repair` ile Git bağını, sonra kasa erişimini onarın.
  Bilinen değerlerin arasına giren görünmez karakterler (U+200B–U+200D, U+2060, U+FEFF) ve yön denetimleri
  (U+202A–U+202E, U+2066–U+2069) eşleşmeyi bozmaz. Bu kural başka kodlamaları veya ayrı alanları birleştirmez.
  Bir Git alt modülü veya ayrı Git klasörü proje kasası kimliği sağlamaz. Doğrulanmış bağlı çalışma ağacı ana ağacın kasasını kullanır.
  Kasasız bir projede iş açılması sağlayıcı anahtarına erişim vermez.
  Bekleyen plan okunamazsa veya onayla eşleşmezse kartta kayıtlı maske kalır.
- **İş metnindeki sırlar.** Görev, başlık, girdiler, kabul metni ve ölçüt açıklamalarında bilinen anahtar biçimleri
  ve ayarlı sır değerleri aranır. Ayarlanmamış bir parola, `DB_PASSWORD` alanında bile, modelin yazdığı plan dâhil, geçebilir. Onaylamadan önce planı okuyun. `t1_invoice_payment_date`
  gibi alan adları kullanılabilir. Bağlantı adresinde `password` gibi örnekler ve gövdesiz özel anahtar başlığı
  geçebilir. İçinde `#` bulunan bağlantı parolası da geçebilir. Ayarlı sır değeri yine isteği durdurur. Dosya taraması ve günlük maskelemesi daha geniş kurallar kullanır.
  Eski kayıtlar değişmez. İşçi başlamadan önce kişinin isteğinde veya yanıtında eşleşme bulunursa işçi durur.
  Modelin notunu maskelemek önceki paylaşımları geri alamaz. Erişim bilgilerini sohbete, iş metnine veya inceleme notlarına yazmayın.
- **Proje dosyalarındaki sırlar.** deckent iş başlamadan bilinen anahtar biçimlerini, Git geçmişinde de deckent'te ayarlı sır
  değerlerini bulur; düz parolaları, geçmişteki diğer sırları ve bağımlılık klasörlerindeki sıkıştırılmış veriyi bulmaz. Tanımlı
  bağımlılıklarda bilinen sır değerleri, reddedilen anahtar dosyaları ve tanınan ikili biçimlerdeki özel anahtarlar ile belirli
  sağlayıcı belirteçleri işi durdurur; oradaki diğer sır benzeri metin yalnız incelemeniz için listelenir. Onayladığınız
  tanınmamış bir sır model sağlayıcısına gidebilir, yeniden kullanılabilir onay sonraki işçileri de kapsar ve onu geri çekmek
  çalışanları durdurmaz. İşçi, Git geçmişindeki yönerge dosyaları dâhil bunların hepsini okuyabilir. Sırları geçmişten çıkarın,
  yenileyin ve sır deposu kullanın. Adı `secret` ya da `token` ile biten ayar, değeri yalnız bir ad olsa da işçiyi durdurur:
  değeri `${DB_PASS}` gibi bir başvuru yapın ya da anahtarı `Name` ile bitirin.
- **Tam erişim yalnız bilinen kimlik dosyası yerlerini gizler.** Özel adlı anahtarlar ve ev klasörünüzdeki alışılmadık klasörler
  okunabilir kalır. Oturum dosyasının korunması, klasöründeki diğer ayarları gizlemez. Böyle dosyaları başka yerde tutun.
- **İşçiler ana makinenin çekirdeğini paylaşır**; Docker'da da Linux yalıtımında da çekirdek düzeyindeki kaçış durdurulmaz.
  Güvenilmeyen iş için ayrı makine kullanın. Docker işçisi yalnız model sağlayıcısına ulaşır; başka servisin soketini taşıyan
  klasörü bağlamayın.
- **Dış MCP istemcileri yapay zekânızın izinlerini paylaşır**; bütçenizdeki model çağrıları da buna dâhildir. Onları reddetmek
  yerleşik ajanı da durdurur. Yalnız güvendiğiniz istemcileri bağlayın.
- **Claude CLI'ın yerleşik eklentilerine incelenmeden güvenilir**; gereksiz trafiğinin kapanması istenir ama doğrulanmaz. Sizin
  kurduğunuz eklentiler reddedilir.
- **Bazı kararlarınız yanlış etiketle görünür.** Kişinin boru ya da SDK ile verdiği kararlar denetim kaydında `ai-policy` diye
  görünebilir; kayıtlı kişiye ve kurala bakın.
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
- **Geri yüklemeden sonra** zamanlanmış yedek kapalıdır ve sonuç bunu yazar: `backup.schedule` ayarını yeniden seçin. Sağlayıcı
  anahtarları, oturumlar ve yedek parolası sette yoktur; yeniden girin. Set, deckent'in kendi yetki anahtarını şifreli olarak
  taşır. Önce servisi `deckent runtime shutdown` ile durdurun.
- **Kopyayı asıl kurulumla birlikte çalıştırmayın.** Aynı makine kimliği ve yolu taşıyan kopya asıl sayılır, anlık görüntü geri
  alınmış izinleri geri getirir ve eski bilgisayar anahtar deposu kopyasını açabilir. Proje kimliği olmadan yapılan geri yükleme
  yalnız veriyi getirir; dış yazmalar kapalı kalır.
- **Sahiplik kaydını yitiren proje kasası kilitli kalır.** Kasa klasörünü saklayın: anahtarlar hâlâ içindedir. `project.json`
  kopyanız varsa tam yerine geri koyun; kaydı yeniden kuran komut yoktur.
- **Şifreli anahtar deposu, yerel diski ve makine kimliği olan tek bir bilgisayar ister.** WSL'deki `/mnt/c` dâhil, ağ ya da
  paylaşım olduğunu tanıdığı klasörlerde açılmaz; kapsayıcı içinde bu köken görünmeyebilir ve disk tanınmayan sayılır, depoyu
  oraya koymayın. Kapsayıcılarda `installation.machineIdentity.source` ile kalıcı bir dosya gösterin. btrfs, xfs, virtio ve
  tanınmayan disklerde depoyu bir kez kişi doğrular, değiştirilen disk fark edilmeyebilir ve ChatGPT girişi çalışmaz; bu yalnız
  benzetilmiş disklerle denendi. Kasa ürünleri için hazır bağlayıcı yoktur. Aynı hesabın en çok 16 kurulumu depoyu paylaşabilir ve
  her biri bütün anahtarları okuyup silebilir.
- **Anahtar deposunu taşıma ya da geri yükleme.** Depo yalnız dosyaları imzalı kayıtla eşleşirse taşınır; anahtarlar değiştikten
  sonra eski yoluna dönemez. Dosyalarını geri yüklemeden önce bütün deckent süreçlerini durdurun.
- **Ayar klasörlerini ayrı ve yerinde tutun.** Proje ve kurulum ayarları tek dosyadaysa yalnız projeye yazma reddedilir ve oraya
  yalnız aynı düzenin yedeği geri yüklenir. Böyle bir set ayrı klasörlere yüklenirse kurulum ayarları proje dosyasına yazılabilir;
  proje dosyası saklı bir sırra (`$DECK:`) başvuran set de geri yüklenip açılışta reddedilebilir. Genel klasör sembolik bağlantı
  olmamalı; kurulum, giriş ya da yazma sırasında taşınmamalıdır.
- **Hafızadan silmek her kopyayı silmez.** `deckent memory purge` işçi çıktılarındaki, işlerin dondurulmuş bağlamındaki, eski
  yedeklerdeki ve ikinci model sağlayıcısındaki kopyaları bırakır. Başka süreçler okurken eski metin veritabanının yazma
  günlüğünde de kalabilir.

## Modeller, abonelikler ve harcama

- **Göremeyebileceğiniz abonelik kullanımı.** Codex metin sohbetinde ve Brain'de CLI, kotası deckent'e görünmeyen yardımcı ajanlar
  başlatabilir. Bir Codex girişi en çok sekiz, Claude bir işçi çalıştırır; ayrı kurulumlar ortak girişi eşgüdümlemez. Plan
  sınırından sonra grubundan ayrılan süreç, kapsayıcının süresi dolana dek koşabilir.
- **USD bütçesinin kapsamı.** Her kapsamın, bütün sağlayıcıların paylaştığı tek bütçesi vardır. Kullanım verisi olmadan biten
  ücretli çağrının ayrılan tutarı tutulu kalabilir; bunu kişi, etkileşimli terminalde
  `deckent models reconcile-spending --input <file>` ile çözer.
- **İşin harcama tavanının kapsamı.** deckent'in o iş için yapacağı yeni ücretli çağrıları durdurur; bugün bu yalnız kaybolan işçi
  için verilen karardır. Abonelikli ve yerel işçiler, sohbet ve planlama dışındadır; gönderilmiş çağrı tamamlanır. Bekleyen işin
  tavanı yükseltilemez: sürdürün ya da kapatıp yeniden önerin.
- **Uzak modeller doğrulanmış USD fiyatı ister.** Zhipu GLM China bu yüzden reddedilir, DeepSeek en yüksek fiyatıyla sayılır.
- **ChatGPT tarayıcı girişi yalnız sohbet içindir**; Linux ya da WSL ve kişiye özel yerel klasör ister. İşçiler için Codex CLI
  girişini kullanın. SSH ile geri dönüş kapısını yönlendirin ya da Codex CLI cihaz kodunu kullanın. İşçi başlarken giriş
  kaybolursa deneme belirsiz görünebilir; yinelemeden önce inceleyin.
- **Hangi CLI girişleri bağlanır.** npm ile kurulan Codex yalnız Linux x64'te ve standart yerleşimde kendiliğinden bağlanır;
  değilse `--executable` ile doğrulanmış yolu verin.
- **Bağlama ya da rıza yarıda kalırsa.** Bazı iş türleri eski profilde kalabilir ve bağlama yinelenince diğer modeller taşınmaz:
  sonuçtaki onarım komutunu çalıştırın. JSON, MCP ve SDK sonuçları bu komutu yazmaz.
- **Sağlayıcı kanıtının sınırları vardır.** deckent, Codex ya da Cursor işçisinin hangi modeli kullandığını her zaman kanıtlayamaz
  ve yalnız Codex'in bildirdiği işlemleri görür; asıl sınır yalıtımdır. Docker'daki Codex işçisi kendi model günlüğünü
  değiştirebilir: `client-reported` model bir beyandır, denetim değildir; iş, model adı olmadan da kabul edilebilir. Cursor bir
  modelin adını değiştirirse denemeleri, siz yeni katalog kaydedene dek bekler; paketteki katalog yalnız birkaç model içerir.
- **MCP sunucuları.** OAuth girişi isteyen uzak sunucular desteklenmez.

## İş, onay ve teslim

- **Yarıda kalan ayar değişikliği onayı tüketebilir.** deckent dosyayı değiştirmeden önce `approvalId` içeren
  `config-change` denetim kaydını mühürler. İptal veya kesinti dosyanın değişmesini engellese bile onay kullanılmış
  sayılır. [Değişikliği yeniden istemeden](policy-and-ai.tr.md#bir-ayar-onayını-kaç-kez-kullanabilirim) önce kayıtlı ayarı kontrol edin.
  `config set` ve `config unset` için komut kimliği vermeden tekrarlanan aynı istek yalnız beklerken aynı kartı kullanır.
  Onayı uygulamak için ilk istekteki `--command-id` ve `--expect` değerlerini kullanın.
  BeUser kurulumu veya projenin model erişimi için değişiklik hâlâ gerekiyorsa aynı komutu tekrar çalıştırın.
  Önceki onay kullanılmışsa, kartı yanıtlama süresi dolmuşsa veya onaydan sonra işlemi sürdürme süresi geçmişse
  yeni bir kart açılır. Bekleyen istek aynı kartla sürer. Ret geçerliliğini korur. Değişikliği uygulamak için
  yeni kartı onaylayıp işlemi süresi içinde sürdürün.

- **Teslim, ayarlanmış tek Git deposunda çalışır.** İş sistemlerindeki işin sonucu bu yolla teslim edilmez. Dosyalarınıza yazmak
  için Linux, Git 2.40+, deponun üst klasörü ve Git süzgeci olmayan dosyalar gerekir; değilse `execution.deliveryMode` ayarını
  `reference` yapın. Kuyruk uzak sunucudaki dal korumasını okumaz: korunacak dalları `execution.adoption.protectedTargets` içine
  yazın. `.pem` ve `.key` gibi anahtar dosyaları hiçbir zaman teslim edilmez.
- **Hedef denetimleri aşamalıdır.** Çalışma hedefi kaydedilirken proje klasörünün kendisi reddedilir. Servis açılışta
  depo sahipliğini, yalıtımı ve taban dalını ayrıca denetler. Git yalnız projede ayarlıysa da genel hedef servisin
  açılmasını engelleyebilir. O projede `deckent config unset execution.workTargets --global` ile hedefi kaldırın. Plandaki hedefin geçerli olması dalı taşıma izni vermez.
  Kayıtlı işteki hatalı hedef olduğu gibi kalır.
- **Docker işçisinde sürümler birebir eşleşmelidir.** Bağlı CLI sürümü imajdaki sürümü kanıtlamaz.
  İmaj doğrulanamazsa veya CLI sürümü ölçülemezse şablon değişmez. Docker’ı kontrol edin. CLI’ı içeren güvenilir bir
  yerel imajı `deckent config set execution.docker.imageId '"sha256:..."'` ile seçin (tam kimliği yazın). Eski ön denetim
  kayıtları sürüm uyuşmazlığıyla seçenek hatasını ayırt etmez. Nedeni görmek için saklanan çıktıyı okuma izni gerekir.
- **Çakışan işler.** Farklı işler ya da bir iş ve siz aynı dosyaları düzenleyebilirsiniz; çakışma yalnız teslimde görünür. Plan
  kartı depoyu yazmaz; kart açıkken `execution.workTargets` ayarını değiştirmeyin.
- **Süre dolması, durma ya da iptalden sonra.** Yeniden başlayan deneme önceki düzenlemeler olmadan başlar; yarıda kesilen adım
  dosya ya da kayıt değiştirmiş olabilir ve bunu bir uyarıyla söyler. Yeniden başlatma denetimi yalnız işçinin kaydettiği etkileri
  görür, teslimleri ve dış çağrıları görmez. İşi yinelemeden önce hedef sistemi denetleyin; doğrudan teslimi ilk kimlikleriyle
  yineleyin. Korunan işçi doğrulaması ve öldürülen kapsayıcıdan sonraki kurtarma, birleşik sürümde henüz kabul edilmedi.
- **Kaybolan işçi yerini tutar.** Kendiliğinden kurtarma kapalı başlar; süreç bittiğinde yeri `deckent run cancel` ile boşaltın.
  Servis günlüğü, kaldırıldığını doğrulayamadığı bir ortam denetimi kapsayıcısının adını yazarsa yalnız onu
  `docker rm --force <name>` ile kaldırıp servisi yeniden başlatın. Uzun süre sessiz kalan komut takılmış sanılabilir; böyle
  işlerde sessizlik sınırını yükseltin.
- **Onaylandı ama başlamadı.** Servis, onayınız ile yapay zekânın önerdiği işin başlaması arasında durursa önce işin kaydedilip
  kaydedilmediğine bakın: kaydedildiyse iptal edip belirsiz etkileri uzlaştırın, sonra yeni kimliklerle yeniden önerin. Siz
  onaylarken yetki ya da dosyalar değişirse kararı yinelemeden önce onayın durumuna bakın.
- **Plan kartını okuyun.** İşçiler proje yönergelerini siz güvenene dek yok sayar; Git hedefi ayarlıysa temel dala commit edilmiş
  hâli, değilse proje klasöründeki dosya geçerlidir. Kuyruğa alma uyarmaz; `deckent coding instructions status` ile bakın.
  Planlayıcı gereğinden geniş iş sınıfı seçebilir; rapor kanalı olmayan işçi raporsuz kabul edilir ve sonuç bunu yazar.
- **Başlatma sınırları** kapalı gelir, en çok 200 iş ve 92 gündür, hesabınızdaki her program kullanabilir. Klasörleri neyin
  sorulmadan başlayıp teslim edileceğini belirler; işçinin kendi çalışma alanında neyi okuyup değiştirebileceğini sınırlamaz.
  Ayarı kapatmak yalnız yeni başlangıçları engeller. Kural değişince `deckent permit status` neyin artık soracağını yazar; sınırı
  yenilemek için açık işlerini de durdurmaya çalışan `deckent permit withdraw` komutunu çalıştırın, sonra yenisini çizin.
- **Teslim pencereleri.** Geri alma penceresi yoktur. Proje dosyalarını geri almak için ekrandaki kimliklerle
  `deckent task integration-rollback --scope <kapsam> --run <iş> --task <görev>` çalıştırın.
  Yarım kalan veya doğrulanamayan geri alma, görevi `/deliver` ve `task deliver` içinde yeni teslime kapatır.
  Dosyaları veya dalı geri alma kaydıyla karşılaştırın. Dosyaların bir kısmı geri döndüyse kendi düzenlemelerinizi saklayın,
  dosyaları teslim edilen içerik ve izinlere getirin, sonra aynı komutu çalıştırın. Elle düzenleme tek başına teslimi açmaz.
  Dosyalar geri dönmüş ve yalnız denetim kaydı eksikse aynı komut onayınızla kaydı tamamlar. Sonraki teslim korunur.
  Birden çok teslim varsa ilgili makbuzdaki `--delivery-command-id <kimlik>` değerini de belirtin.
  Pencere doğrulama işi başlatamaz; doğrulamayı
  `deckent run create --verify-delivery <delivery-id>` ile başlatın, sonucunu `deckent task integration-adopt` komutunda
  `--verification-run <run-id>` ile verin. Yapıştırılan tek satırlık `y`, komut satırı sorularında onay sayılabilir.
- **Ajan işleri anlık görünür.** Önce onayınızı bekleyen işler, sonra diğer açık işler ve kapanan işler gelir.
  Görev numaraları plandaki sırayı korur. Paralel görevler birlikte başlayabilir. Güncellemek için görünümü yeniden açın.
  İşler sayfalar arasında yer değiştirebilir. Görünüm çalışanları yoklamadan kayıtlı evreyi gösterir. Onay bekleyişi yalnız
  inceleme izniyle ve doğrulanmış, süresi dolmamış kartla gösterilir. Liste en fazla 512 görünür işi kapsar. Süzme sırasında
  ve işler arasında 300 ms sınırı denetlenir. Kısmi liste uyarısı ilk sayfada görünür. Eski işler için `/runs`, kararlar için `/approvals` yazın.
  İlk sayfada aynı süre içinde en çok bir sayfalık bekleyen plan gösterilir. Hem onayı hem önerilen işi inceleme izni
  gerekir. Planlar görev satırlarından yer almaz ve karneye girmez.
  Karne, liste süresinden bağımsız olarak `readRowsMax` kadar görünür ölçümü (varsayılan 5.000) ve kanıtlarını okur.
  Bu sınırın dışında kalan kabul edilmiş iş, doğrulamasının okunmadığını söyler.
  Çıktı izni için en fazla bu sayının iki katı kadar ölçüm kimliği denetlenir. Bu sınırda da karne kısmi olarak işaretlenir.
  Görünüm bozuk ölçümü atlar ve uyarır. İmzalı toplama geçişi bozuk ölçümde durur.
  Okuma kısmi kaldığında boş karne yalnızca okunan bölümde iş bulunamadığını belirtir.
  Varsayılan karne son 30 gündeki son 50 kayıtlı görevi kapsar. Karne yalnız inceleyebildiğiniz ve
  çıktısını okuyabildiğiniz son kayıtlı görevleri sayar. Doğrulaması belirsiz kabul başarı oranına girmez. Teslim için aynı
  denemenin güncel makbuzu gerekir. Eksik makbuz teslimi kanıtlamaz. Önceki imzalı öneriler ilk sayılarını korur.
  Güncel karne, tamamlanan bağımsız incelemeyi görev başına bir kez sayar. Kabul ve düzeltme için hem incelenen çıktıya
  hem inceleyicinin çıktısına bağlı kanıt gerekir. Kararsız veya kanıtsız hüküm sayılmaz. Tamamlanma, hükmün doğruluğunu
  göstermez. İmzalı toplama kayıtlarında mevcut kabul ölçüsü korunur.
  Proje dosyalarında karne, geri almayı aynı deneme ve teslim komutuna bağlı mühürlü kayıttan tanır.
  Elle düzenleme geri alma kaydı oluşturmaz.
  Eski ölçümlerin kanıt türü korunur. Rapor okunamıyorsa düzeltme gerekçesi gösterilemez.
- **Ajan karnesi.** Ortamınız yüzünden reddedilen görev yine ajanın karnesine yazılır; kart bunu söyler ve durmuş işi karneye
  yazmadan kapatan komutu verir.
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
- **Zincirli teslimlerde sıra önemlidir.** Önce sonraki görevi teslim ederseniz, öncekinin teslimi eski değişikliği geri getirir.
  deckent bundan önce uyarıp size sorar; başka terminalde zaten açık olan kart yenilenmez. Sırayla teslim edin.
  Proje klasöründeki ortak dosya türü, içeriği ve kipiyle özgün tabana veya önceki görevin kayıtlı teslim sonucuna
  uymalıdır. Fark varsa düzenlemelerinizi koruyun ve işi güncel dosyalarla `/do` üzerinden yeniden isteyin.
  Düzenlemeleri commit etmek çakışmayı çözmez. Yarım yazım kendiliğinden tamamlanmaz.
- **İzinli parça teslim edilirken servisi durdurmak.** O teslim gerçekleşmediyse parça artık izninizle kendiliğinden gelmez; deckent
  size kartla sorar.

## ERP ve işlemler

- **Hazır ERP bağlayıcısı yoktur.** Genel HTTP hedefi kimlik bilgisi göndermez; giriş isteyen ERP kendi bağdaştırıcınızı ister.
  ERP sonuçları defterde kalır, ayrı denetim olayı olmaz.
- **İşlemler temel düzeydedir.** JSON olarak girilir (`--example` ve `--schema` yardımcı olur), geçmişi listelenemez; önceki ve
  sonraki hâl değil, gönderilen alanlar görünür. Okuma yalnız kaydın sürümünü verir. Bazı retler yalnız kod gösterir.
  `deckent operation inspect` için her komut kimliğini saklayın; politika buna doğrudan izin vermelidir.
- **Yitirilen proje kimliği, ayarlı ERP yazmalarını** `PROJECT_IDENTITY_UNAVAILABLE` ile durdurur. Onu yalnız doğrulanmış tam
  yedek geri getirir.
- **Araç sonucundaki gizli karakterler.** Modele gösterilmeleri ikinci bir kart ister; onu yalnız turu başlatan terminal onaylar.
  Masaüstü'nde ve işçilerde sonuç gizli kalır. Terminalde yeniden istemek aracı yeniden çalıştırır. Aynı Masaüstü turu bir iş de
  başlattıysa bu açıklama görünmez.
- **Onay kartında gizli bilgiye benzeyen metin.** Böyle bir metin işçinin komutunun bir bölümünü örtüyorsa "evet" kapalı kalır;
  anahtarını değişkenden alan sıradan oturum başlığında da. İşçi bunun yerine bir betik ya da ayar dosyası kullansın. Dosya yazarken tek satırın bir parçası `[REDACTED]` altında kalabilir: etiketi görürsünüz, metni görmezsiniz. Dosyaya sonradan bakın.

## Platformlar ve kurulum

- **Teslim kuyruğunun kapasitesi ölçülmedi.** Kendi iş hacminizi önce deneme kurulumunda deneyin.
- **Araç güncellemesi durabilir**: `WORKER_IMAGE_CONSENT_MISSING`. `/setup` içindeki işçi kartında izin verin.
- **Servis ve bilgisayar değişiklikleri.** İzinler bilgisayarın adına bağlıdır; ad değişince eskisini geri getirin, kapsayıcılara
  sabit `--hostname` verin. `service.identity` ayarından sonra servisi bir kez elle durdurun. Yeniden başlatma süreyi aşarsa yeni
  servis başlatılmamıştır, eskisi hâlâ kapanıyor olabilir: `deckent runtime` ile bakıp komutu yineleyin.
- **Yarıda kalan kurulum.** İlk kurulum kimliğini yazarken durursa o klasöre dokunmayın, yenisini kullanın. Bozuk ortak kayıt
  kendiliğinden onarılmaz ve genel klasörü engeller; yedekten geri getirin. Eski bir sürümün öldürülen komutundan kalan ayar
  kilidi on dakikada kalkar; onu silmeyin.

## Kurulumun konumu değiştiğinde

- **Taşınan kurulumu onarma.** Hâlâ kayıtlı yerinde duran kaynakta `--keep` ve `--new`, bağlı projeleri korumak için reddedilir.
  Bağlı projeleri olan taşınmış kaynakta da `--new` reddedilir. İki durumda da
  `deckent terminal attach --relocate --scope <id> --apply` çalıştırın. Kayıtlı kaynak olmayan projede
  `deckent init identity --keep` yeterlidir. Başka diskteki bağlı proje yeniden başlatmadan sonra durabilir; kendi klasöründe
  `deckent terminal attach --relocate --scope <id> --apply` çalıştırın. Taşıma, denetim kaydında boşlukla başarılı olabilir; kaydı
  denetleyin ama yalnız boşluğu doldurmak için taşımayı yinelemeyin. Bazı kapsayıcılardaki gibi makine kimliği yoksa her disk
  numarası değişiminde kişiye sorulur; `installation.machineIdentity.source` ayarlayın.
- **Bağlı projeyi geri çekmek kalıcı olabilir.** Yeniden başlatma ya da taşıma kaydı güncelledikten sonra `--revoke` ya da
  `--detach` ile çekilen bağ geri getirilemez. `--unregister` sonrası başka kurulumu kaydetmek, projeleri adıyla sayan bir karttan
  sonra eski listeyi siler; o projeleri önce geri yükleyin, yedekleyin ya da kaldırın. Bağlı projenin yolu değiştirilemez.

## Çekirdek katmanlar

- **Gölge kip ücretsiz değildir.** Hafıza doğrulaması ya da kendiliğinden kurtarma `shadow` iken deckent yine model çağırır, ona
  veri gönderir ve masraf doğurabilir.
- **Geri alınan yayıncı güveni kesindir.** Kapsam iptal edilen anahtara yeniden güvenemez; sonraki paket yeni anahtar ister.
- **Bağımsız inceleme için işçi ayarı gerekir.** İlk ajan paketi inceleyicisini aday olarak kurar.
  [Bağımsız incelemeyi açana](usage-notes.tr.md#hafıza-ajanlar-ve-kurtarma) kadar inceleyici yeni önerilerden iş almaz.
  Kapatınca başlamış işlerin incelemeleri korunur. Onay bekleyen planları yeniden önerin. Uygun ayrı bir inceleyici
  veya uygun bir model yoksa öneri durur. Otomatik planlama kodlama girdili iş önerilerinde çalışır. Doğrudan verilen
  grafiklerde inceleme adımını açıkça tanımlayın. İncelemeli iş açtıktan sonra bağımsız incelemeyi içermeyen bir sürüme
  dönmeyin. Eski sürüm inceleme ve teslim kurallarını uygulayamaz.
  Yerel işçi `/deckent/inputs` altındaki `candidate` çıktısını ve salt okunur `_handoff/_review.json` ile `_handoff/_agent.json`
  dosyalarını okur. Hükmü yalnız son raporun `review` alanı verir. Bu alanda `verdict` (`accept`, `revise` veya `cannot-judge`),
  `outputDigest` ve varsa `patchDigest` bulunur. Düzeltme için boş olmayan bir `reason` gerekir. Yazar gerekçeyi
  otomatik düzeltmede `_handoff/_review.json` dosyasında alır. Hüküm alanı yalnız inceleme görevinin rapor şemasına eklenir.
  Başarısız kabul kontrolü düzeltme talebini destekler ve kabulle çelişir. Raporda dosya listelenebilir.
  Saklanan yama yine yazarın yamasıyla eşleşmelidir. Doğrudan grafiklerde sonucu kullanan diğer görevleri inceleme kabulüne bağlayın.
  Doğrudan ve kuyruk üzerinden Git tesliminde incelenen her dosyanın son içeriği, kipi veya silindiği doğrulanmalıdır.
  Birleştirme, incelenmemiş bir yol veya doğrulanamayan sonuç teslimi kişi onayından önce durdurur.
  İnceleyicinin kabulü kayıtlı çıktıya bağlı bir model hükmüdür. Teslim izni vermez ve zorunlu sistem doğrulamasını karşılamaz.
  Yalnız etkilerinin çalışma alanıyla sınırlı olduğu doğrulanmış işler tekrarlanabilir.
  Belirsiz etki (yerel CLI işçileri dâhil), aynı kanıt ve gerekçenin tekrarı veya kararsız hüküm otomatik düzeltmeyi durdurur.
  Düzeltme sınırında incelemeyi elle kabul edemezsiniz. Gerekçeyi okuyun, işi reddedin veya kapatın, düzeltmeyi ve
  destekleyen kanıtı içeren yeni iş açın.
- **Bağımlı değişikliklerin teslimi.** Proje dosyaları çalıştırma kipi ve silinen dosyalar dâhil kayıtlı değişikliklerle
  eşleşmelidir. Uyarı kipinde önizleme, doğrudan bağlı görevin adını yalnız o görevin kapsamındaki dosya kayıtlı
  başlangıç yamasından değişmeden geldiyse gösterir. Zorunlu kapsam denetimi değişikliğin tamamını kontrol eder.
  Gerçek bir yarım yazımda teslim durur. Devam etmeden önce yazılan ve bekleyen dosyaları inceleyin.
  Doğrudan referansa teslimde önceki benimsemenin taban olabilmesi için tek bir izinli dal o benimseme kaydındaki
  commit’i göstermelidir. Dal ilerlemişse veya birden çok dal uygunsa devam etmeden önce hedefi kontrol edin.
- **İlk ajanların yükseltmesi o kapsamda geri alınmaz.** Eski sürüm yenisinin üstüne kurulmaz. Yükseltme, başka
  anahtarla imzalandıysa ya da kurulu ajanı veya beceriyi siz değiştirdiyseniz ya da emekliye ayırdıysanız da reddedilir; başka bir kapsam kullanın.
  Kurulan her sürümün imzalı kopyası en çok 1 GiB tutan paket deposunda saklanır; çok uzun bir yükseltme geçmişi sonraki yükseltmeleri durdurabilir.
- **İşçi yükü tahmindir.** Yerel işçilerin işlemci ve bellek değerleri faturaya dayanak olmaz.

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
  Kopyalama terminalinize bağlıdır ve 64 KiB'ta durur; bunun yerine Shift ile sürükleyin.
- **Dil ve metinler.** Diliniz istense de model İngilizce yanıt verebilir. Bazı derleme iletileri yalnız İngilizcedir ve bir
  sözcük araç satırından sonra görünebilir.
- **Listeler ve izleme.** İş listeleri en yeni işleri gösterir, eskiler dışarıda kalınca bunu söyler. Bazı listeler görme izniniz
  olmayan havuzları gizler. İzleyici boşta da işlemci kullanır. `deckent workers watch` satır seçemez. Komutlar yaklaşık yarım
  saniyede başlar.
- **Tutarsız davranan komutlar.** Denetimi doğrulanmamış iş masaüstünde değil, terminalde ve yalnız yaması saklanıyorsa kabul
  edilir; yoksa reddedin ya da kapatın.
