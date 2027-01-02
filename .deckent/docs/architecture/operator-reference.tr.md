# İşletim başvurusu

[README.tr.md](../../../README.tr.md) içindeki ürün özetinin arkasındaki ayrıntılı işletim davranışı. English: [operator-reference.md](operator-reference.md).

Bölümler README'nin sırasını izler: derleme ve ilk kurulum, modeller ve ilk iş, teslim, runtime servisi ve güvenlik,
anahtarlar ve harcama, ardından gündelik terminal ve komut satırı kullanımı. Sondaki [Yöneticiler için iç ayrıntılar](#yöneticiler-için-iç-ayrıntılar)
bölümü muhafaza, işçi imajları, native profiller ve yama işlemeyi anlatır. Her konunun tek
bir bölümü vardır; diğer bölümler ona bağlantı verir.

## Kaynak derleme ve sandbox durumu

- Yeni bir kaynak derlemesi, kilitli bubblewrap'ı (şu an 0.13.0) derleyip yerleştirmek için Docker ister; kilitli kaynağı
  indirir, kaynak ve binary özetlerini doğrular. Doğrulanmış, yerleştirilmiş paket çevrimdışı yeniden kullanılabilir. Sistem
  bubblewrap'ı seçilirse sürümü en az 0.12.0 olmalıdır. Native yalıtım yardımcısı için C derleme araçları gerekir.
- Her `build-bwrap` çalıştırması için yeni bir `--out` dizini kullanın. Build `bubblewrap=present` ya da
  `bubblewrap=staged from …` ile biter. Linux'ta kilitli bubblewrap yerleştirilemezse build bitmez, `BUBBLEWRAP_BUILD_REQUIRED`
  ile durur; Docker'ı başlatıp iki `build-bwrap` komutunu yeni bir `--out` dizinle yeniden çalıştırın ya da
  `DECKENT_BWRAP_BUILD=<doğrulanmış build-bwrap çıktısı> npm run build` kullanın. Yalnız Linux dışında
  `bubblewrap=absent (not Linux)` basar; bu, bubblewrap sandbox'ı olmadığı demektir. Sandbox durumunu `deckent doctor` ile
  inceleyin.
- Hiçbir servis çalışmadan yapılan ilk `doctor` bubblewrap yerine Landlock gösterebilir (`doctor --verbose` nedenini söyler):
  `doctor` yalnız ölçer; paketlenmiş bubblewrap'ı `.deckent/bin` altına runtime servisi, makineyi ölçerken yerleştirir.
  Servisi başlatın (`deckent`) ve `doctor`'ı yeniden çalıştırın.
- **Ubuntu 24.04 ve sonrası.** Çekirdek, bubblewrap'ın ihtiyaç duyduğu ayrıcalıksız kullanıcı ad alanlarını kısıtlayabilir.
  `sysctl kernel.apparmor_restrict_unprivileged_userns` ile bakın: `1` kısıtlı demektir; WSL'de anahtar yoksa (`cannot stat`)
  kısıt yoktur. deckent o zaman kısıtı bildirir, görünür biçimde Landlock'a düşer ve tam erişimli kabuk çağrılarını reddeder,
  çünkü onlar açık bubblewrap sandbox'ı ister. Bir yönetici bubblewrap'ı root sahipli `/usr/local/bin/bwrap` olarak, ona
  `userns` izni veren bir AppArmor profiliyle kurabilir.
- `npm link`'ten sonra deckent kaynak dizininin dışındaki kendi proje klasörünüzde çalışın. Uzun ve boşluklu yollar çalışır:
  yerel soket, kuruluma özel kısa ve özel bir dizin kullanır.
- **Platformlar.** Yerel runtime soketi ve doğrulanmış terminal tanığı yalnız Linux'ta (WSL dahil) vardır. macOS'ta runtime
  servisi henüz çalışmaz; bu yüzden sohbet, işler ve yedekleme kullanılamaz. Linux dışındaki her sistemde teslim, dala alma ve
  geri alma `DELIVERY_INTERACTIVE_REQUIRED` ile, ilk kullanım anahtar kartı ve `secret grant` de reddedilir. Native Windows
  desteklenmez ([bilinen sınırlar](../../../docs/known-limits.tr.md)).

## Başlangıç kurulumu

- `deckent init policy --scope <id> --apply` ilk kurulum policy'sini kurar, varsayılan terminal kapsamını
  (`terminal.scopeId`) ve sohbet sınırlarını yazar, iptal ayarlarını ve güncel, boş bir ledger'ı oluşturur. Linux ve
  WSL'de yeni kurulum şifreli anahtar deposuyla başlar; macOS'ta bu depo beta.2.3'ten itibaren kapalı kalır. Sonraki komutlarda aynı kapsam kimliğini kullanın; mevcut kurulumda
  ayarlarda tanımlı kapsam kimliği geçerlidir.
- **Eski bir kurulumu yükseltme.** Yeni kurulum ilk kurulum politika şablonu v20'yi alır. Eski bir kurulumun tam
  yükseltmesi, policy'sinin nasıl yazıldığına göre iki yoldan biriyle yapılır:
  - **İlk kurulum şablonuyla kurulmuşsa:** `deckent policy upgrade --template current --scope <id> --preview`, ardından
    `--apply`. Bu, sizin adınıza yönetilen policy zinciriyle çalışır (sizin kartınız, denetim, arşiv).
  - **Elle yazılmışsa:** `deckent init policy --scope <id> --upgrade --person <issuer>/<subject> --preview`, ardından
    önizlemenin bastığı değerle `--apply --expect <değer>`. `--person` olmadan hiçbir şeyi değiştirmez ve kapsamın kişilerini
    adlandırır. Değer policy revizyonunu ve runtime servis kimliğini bağlar; arada biri değişirse uygulama reddedilir ve yeni
    önizleme ister. Uygulama `service.identity` ayarlarsa yeniden başlatmadan önce [Runtime servisi](#runtime-servisi)
    bölümüne bakın.

  İki plan da yalnız kural ekler; sizin yazdığınız çakışan kurallar korunur.
- `deckent init` rehberli kurulumdur: planı ve eksik kalanı, her adımın tam komutuyla gösterir;
  `deckent init --yes --scope <id>` yeni bir ilk kurulum policy'si kurar, dili ayarlar ve son kontrolü çalıştırır.
  Kurulum penceresinde ve kartlarında ↑↓ gezer, Enter vurgulu yanıtı gönderir, satırda gösterilen numara o satırla
  yanıtlar, Esc kapatır; her evet/hayır sorusu (y) ve (n) gösterir ve kabul eder. Birkaç yanıt arasından seçimde (dil, profil) harf yoktur.
- `deckent init --preview`, `AGENTS.md` ve `CLAUDE.md` yoksa bir `AGENTS.md` talimat dosyasını önizler; host köprüsü eklemez.
  Terminal okuyucusu `DECKENT.md` dosyasını eski kurulumlar için son seçenek olarak korur. İşçi talimatları ayrıca seçilir:
  [Kodlama işçisinin talimatları ve keşif](#kodlama-işçisinin-talimatları-ve-keşif).
- `deckent doctor` neyin hazır olduğunu söyler, kurulum başlayamıyorsa sıfır dışı kodla çıkar.
  `deckent init preview --profile <dosya>` bir kurulum profili dosyasını önizler (ileri düzey). İlk kurulum şablonundan geniş
  kurallı bir profili uygulamak (`init apply --profile`, `init resume`) sizi gerçek terminalde ister (`AUTHORITY_WITNESS_REQUIRED`,
  alpha.58); şablon içinde kalan profil terminalsiz uygulanır.

## Sağlayıcı bağlantı ayrıntıları

- `/provider` şunları sunar: Anthropic API, OpenAI API, DeepSeek API, Z.ai GLM, Zhipu GLM Çin, OpenRouter, vLLM, Ollama ya da
  LM Studio gibi yerel bir sunucu ve fiyatı yayımlanmış OpenAI uyumlu bir uç nokta. Ücretsiz denemenin reddettiği anahtar asla
  saklanmaz. Ücretsiz denemesi olmayan sağlayıcıda anahtar doğrulanmadan saklanır; olası reddi ilk tur gösterir.
- **Model bağla:** paketlenmiş kataloğu olan sağlayıcılar o modelleri sunar; kataloğu olmayanlarda önce adresi, sonra sınırlı
  `/v1/models` listesinden birebir model kimliğini seçersiniz. deckent bu kimliği aynen saklar. Yerel loopback modeller
  ücretsiz ölçülür; yayımlanmış fiyatı doğrulanmamış uzak model listelenir ama nedeni ve sonraki adımıyla kilitli kalır (Zhipu
  GLM Çin, fiyatları CNY olduğu için kilitli kalır). OpenRouter model bağlantıları sunar; ücretli çağrı için fiyat ve
  yönlendirme yine doğrulanmalıdır.
- **Komut satırından:** `deckent models connect --scope <id> --connection <tür> --command-id <id> (--model <id> |
  --reference <ref>)` modeli türün paketli kataloğundan bildirir, kapsamın çağrı profilini anahtar adıyla yazar ve
  etkinleştirir. Türler `anthropic-api`, `openai-api`, `deepseek-api`, `zai-api`, `zai-cn-api`, `openrouter`,
  `openai-compatible` ve `local-openai`'dır; bunlara ek olarak `claude-cli-subscription` ve `codex-cli-subscription` (Brain planlaması için
  kendi Claude ya da Codex CLI girişiniz; yalnız kişi bağlar, bubblewrap alanı ve önce `deckent models login` gerekir, bkz.
  [Çekirdek katmanlar](#çekirdek-katmanlar-hafıza-ajanlar-model-rolleri-kurtarma)). `--command-id` sizin seçtiğiniz benzersiz bir
  addır; onu yinelemek asla iki kez bağlamaz. Kişinin terminalinde uzun bayrakları olmadan `models connect`, `models
  activate|deactivate` ve `models catalog activate|deactivate` kapsamı, sağlayıcıyı ya da kanalı ve tam model kimliğini (takma ad
  asla) sorar, bağ özetini ve revizyonları kendisi okur ve kartla onaylatır; yapay zekâ araçları için uzun biçimler değişmedi.
- **Bağlantı türüne göre gizli adlar:** `DECKENT_ANTHROPIC_KEY`, `DECKENT_OPENAI_KEY`, `DECKENT_DEEPSEEK_KEY`,
  `DECKENT_GLM_KEY`, `DECKENT_GLM_CN_KEY` ya da `DECKENT_OPENROUTER_KEY` (`/provider` aynı adla saklar). Yerel sunucu isteğe
  bağlı `DECKENT_LOCAL_ENDPOINT_KEY` adını, OpenAI uyumlu uç nokta ise host'undan türetilen `DECKENT_OAICOMPAT_<HOST>` adını
  kullanır. `--model` birebir API model kimliğini alır; paketlenmiş kataloglar kaynak dizinindeki
  `assets/model-catalog/<bağlantı>.json` dosyalarındadır, terminalde `/model` listeler. Anahtarların nerede tutulduğu ve kimin
  kullanabileceği: [Gizli depolar ve katı kurulum](#gizli-depolar-ve-katı-kurulum).
- **Model seçimi:** `/model`, kullanılamayan modeli nedeniyle kilitler (bütçe yok, bağlı değil, anahtar eksik, etkin değil).
  **Yalnız bu oturum** modeli oturuma sabitler; **Bu oturum ve varsayılanım olsun** ayrıca `terminal.defaultModel` (kullanıcı
  katmanı) yazar. Önce oturum sabitlemesi, sonra projenin adlandırdığı model (projedeki `terminal.chat.reference`), sonra
  varsayılanınız, sonra kendi `terminal.chat.reference` ayarınız geçerlidir; pencere kullanılan modeli hangi ayarın seçtiğini
  söyler.
- **Bütçe penceresi:** 5, 10, 25, 50 ya da 100 USD veya ok tuşlarıyla 1 ile 1000 arasında başka bir tam dolar tutarı, ardından
  bir onay adımı; sonra `/provider`'ın ilk satırı **Bütçeyi değiştir** olur. Yerel loopback modeller ve abonelikli işçiler
  (Claude Code, Cursor) bütçesiz çalışır. Sağlayıcı bildirmediyse `/usage` akıl yürütme token'larını *ölçülmedi* gösterir;
  harcama hesabını (üst sınır, ayrılan, kesinleşen) okumak için orada bir bütçe açın. Paranın nasıl ayrılıp kesinleştiği:
  [Harcamanın kesinleşmesi](#harcamanın-kesinleşmesi).
- **Bugün abonelikler:** Claude aboneliğiyle, kendi CLI girişiniz üzerinden metin sohbeti desteklenir; araçların hazır olması
  ayrıca denetlenir. Claude/Codex araçlı sohbeti yalnız aynı profilin doğrulamasından sonra deckent'in yönetilen native ajan
  yolunu kullanır; doğrulama eksikse metin sohbeti açık kalır ve araçların neden hazır olmadığı gösterilir. Devir onayı, politika,
  kota ve sandbox kontrolleri her kullanımda geçerlidir. Abonelikli Brain planlaması `claude-cli-subscription` veya
  `codex-cli-subscription` ile kullanılabilir (bkz. [Çekirdek katmanlar](#çekirdek-katmanlar-hafıza-ajanlar-model-rolleri-kurtarma)).
  `/provider`, Claude ile giriş ve ChatGPT ile giriş satırlarını gösterir; ikincisi kendi Codex CLI girişinizi kullanır.
  Yinelenen eski Codex satırı gizlidir; CLI komutları ve profilleri okunabilir kalır. Cursor beta etiketlidir. ChatGPT girişi
  şifreli depo kontrollerini korur; ilerleyemezse API anahtarlı sağlayıcı seçimi sunulur. Ayrı SIWC tarayıcı girişinin işçi rölesi
  etkinleştirme beklemesindedir; yalnız giriş yapmak onu etkinleştirmez.
- **Cursor işçileri:** paketli Cursor abonelik kataloğunu `deckent models catalog register --scope <id> --command-id <id>
  --seed cursor-cli-subscription` ile kaydedin, sonra modelleri `models catalog activate` ile açın. Bir Cursor denemesi tur,
  token, süre ve araç çağrılarını bildirir ve rapor JSON'u ile biter; gerçekten kullandığı model oturum başlangıç adından okunur
  (`start-name-matched`, `auto` için `provider-chosen`, `substituted` ya da `unverified`). Cursor maliyeti bildirilmez
  (abonelik).
- **Model tabloları:** argümansız `deckent models` kapsamın işçi kataloğunu tek tabloda gösterir (model, kanal, durum, effort;
  emekli model günüyle; `models.retirementWarningDays` içinde, varsayılan 15, emekli olacak açık model için uyarı);
  `--declared` bağlı sağlayıcıların sohbet için bildirdiklerini listeler (`models --declared --json` JSON biçimidir);
  `models --json` katalog incelemesidir.
- **İstem önbelleği:** yeni Anthropic profilleri 5 dakikalık istem önbelleğini kullanır, mevcut profiller yalnız sizin
  seçiminizle değişir; `/usage` canlı hesabı USD olarak, önbellek okuma ve yazmalarını ve tahmini net kazancı gösterir.

## Adım adım ilk iş kurulumu

- **Başlamadan önce:** kurulumunuzda güncel ilk kurulum policy'si olmalıdır; eski bir kurulum önce yükseltilir (bkz.
  [Başlangıç kurulumu](#başlangıç-kurulumu)).
- **Onboarding:** ilk etkileşimli terminal açılışı Workline'ın önünde sıralı kurulum ekranları gösterir; `/setup` onlara geri döner.
  alpha.60'tan beri pencere ve giriş alanı önce çizilir (tam pencere düzeninde çıplak `deckent` için: ilk kare yaklaşık 0,34 sn, kip satırı
  sıcakta 0,88 sn, soğukta 1,76 sn; yazmak ilk kareden itibaren çalışır, erken satır servis yanıtlayınca gider, yaklaşık 3,6 sn sıcak ve 4,7 sn
  soğuk; entegrasyon derlemesinde ölçüldü, bkz. [bilinen sınırlar](../../../docs/known-limits.tr.md)) ve kurulum runtime servisi yanıtladıktan sonra gelir: kartı yalnız hiçbir şey yazmadıysanız kendiliğinden açılır,
  yazdıysanız tek satır "Kurulum: N adım bekliyor — /setup" der ve yazdığınız taslak kalır. Servis yanıtlamadan gönderdiğiniz satır tek bir
  notun arkasında bekler ve servis yanıtlayıp ilk kip okunduğunda gider; başlatma kabuğu hâlâ "Hazırlanıyor…" derken satırlar yalnız sıraya girer (Ctrl+C birini geri almaz; Ctrl+D ya da
  ikinci Ctrl+C pencereyi kapatır); Workline devralınca bekleyen satırda Ctrl+C hiçbir şey göndermez ve `/exit` hiç beklemez. Kimlik kabulü ve taşınma
  durdurması ilk kareden sonra çalışır; ret pencereyi kapatır ve her zamanki metni çıkış kodu 78 ile yazar.
  Model kartındaki Esc · Later (alpha.59) kullanılabilir model yokken kalıcıdır: sonraki açılışlarda kart gelmez, durum satırı
  "Model bağlı değil — /setup" der ve `/setup` kartı yeniden sunar. Model yokken gönderdiğiniz mesaj gönderilmez: taslak olarak girişte
  kalır ve model kartı açılır.
- **İzin varsayılanları:** sürümlü profil verisi başlangıç modunu sunar. Paketli `core:solo@1` tam otomatik modu önerir;
  böyle bir kaydı olmayan profil ve sürümler standart modda kalır. Kişi onayı önce installer yazıcısıyla mod iznini açar, ardından
  mevcut mod uygulamasıyla seçimi kaydeder. İki yazım arasında kesilirse eksik mod adımından sürer. Şirket politikası, korunan
  işlem tabanı ve denetim geçerlidir; Shift+Tab veya `/mode` modu değiştirir, `/policy` izinleri gösterir.
- **İşçi yolu, imaj ve kayıt:** kurulumdan sonraki onboarding, kodlama sağlayıcısını giriş yapmış CLI'lardan veya bağlı
  abonelikten seçer. Claude/Codex `native-cli-worker` binding'i Linux bubblewrap ve bağlantının kendi girişiyle Docker ve
  imaj olmadan çalışabilir; düz Docker profili veya SIWC röle işçisi imaj ister. Eski Claude Docker yolu kapalıdır.
  İmaj kullanan yolda açık imaj edinme onayı arka planda hazırlığa izin verir. Sonraki hazır kartı işçi ayarlarını, kaydı
  (registry) ve havuzu bu sırayla, mevcut politika, revizyon ve denetim sahipleri üzerinden gözler ve tamamlar. Yapılandırılmış
  imaj kurulumun yedek seçimidir; ikinci sağlayıcı için onay değildir. İmaj kullanan yolda `/setup`, giriş yapılmış ek sağlayıcıyı o sağlayıcının
  imajıyla profil ekleme önizlemesinde sunar; mevcut profiller, türler ve değerlendiriciler korunur. Değişmiş önizleme veya
  reddedilen yazım uygulanmaz. İlk kayıt mevcut registry'nin üzerine yazmaz. Etkin ayarlar `deckent config explain execution`
  ve `deckent config explain admission` ile görülür.
- **İlk işçi denetimi (beta.2.1):** Kurulum ve doctor, ayarlı ilk iş türünün küçük işçi atamasını
  ve bağlı modelini okur. Eksik gereksinim, izlenecek adımla gösterilir. Havuz hazır görünürken atama reddedilirse
  veya sınanamazsa doctor “ilgi bekliyor” bildirir.
- **Açık CLI kurulumu:** `deckent init registry --scope <id> --provider <id> --kind <kind> --pool <id>
  --execution-slots <n> --in-flight-slots <n> [--connection <profile-id>] --preview` mevcut kaydın üzerine yazmadan ilk
  registry'yi önizler; `--apply` aynı yönetilen sahibi kullanır. Docker'sız abonelik türü için `--connection <profile-id>` verin
  (kimlik `deckent coding` çıktısında; `--provider` CLI ile, yani `claude` veya `codex` ile eşleşmelidir). Mevcut şablonda
  `deckent coding template --connection <profile-id>` bağlı native işçiyi seçer. `/provider` içinden veya
  `deckent models login --connection <kind>` ardından `deckent models connect` ile giriş yapıp bağlanın; deckent bu CLI
  girişini host CLI girişinden ayrı tutar, host girişi tek başına işçiyi hazır yapmaz. `--connection` yoksa registry kurulumu `execution.docker` ister ve
  CLI sürümünü yapılandırılmış imajda ölçer. `deckent coding template --provider <id> --kind <kind> --preview|--apply`,
  kabul edilmiş profilden bir tür ekler. `--discovery` depo keşfini seçer (bkz.
  [Kodlama işçisinin talimatları ve keşif](#kodlama-işçisinin-talimatları-ve-keşif)). Eksik havuz
  `deckent init pool --scope <id> --preview` ile önizlenir ve `--apply` ile açıkça uygulanır; kapasite admission ayarından gelir,
  farklı mevcut havuz korunur. İmaj soyu: [Kodlama işçisi imaj sürümleri](#kodlama-işçisi-imaj-sürümleri).
- **İlk commit:** henüz commit olmayan Git deposu ayrı onboarding teklifi alır; bu adım kurulumu engellemez. Sınırlı önizleme
  `.gitignore` kurallarını gözetir, işaretli dosyaları açıkça seçilmedikçe dışarıda bırakır, kimlik/imzalamayı ve hook'ların
  çalışmayacağını bildirir. İlk kurulum şablonu v17'den beri kuran kişinin ilk commit operation iznini sağlar; işlem yine kişi
  kartı ve sır taraması ister. Politika reddi Git dosyalarını değiştirmez. Git olmayan iş klasörleri bu adımı atlar.
  HEAD yazılmış ama index tamamlanamamışsa `/setup` saklanan özel NUL yol listesini gösterir. Diğer Git yazıcıları bittikten sonra
  yalnız bu yollar index'te sıfırlanabilir; başka staging, HEAD ve çalışma ağacı korunur. Aynı yola eşzamanlı staging elle
  uzlaştırılır ve reset komutu sunulmaz. Başka Git yazıcısının kilidini kaldırmayın.
- **Yeniden başlatma:** `deckent runtime restart` şunu söyler: `Çalışma servisi yeniden başlatıldı (pid …, örnek …).` Yeni bir
  `init policy --apply` servisi zaten adlandırır (`service.identity`) ve onu yalnız kuran kişinin durdurmasına izin verir. Eski
  bir kurulum için [Runtime servisi](#runtime-servisi) bölümüne bakın.
- **Plan kartı:** `/do` kartının Risk ve Geri alma satırları "araç sınıflandırmadı" ve "araç bildirmedi" der; kart
  `approvals.requestTtlMs` (10 dakika) sonra sona erer. `y` sonrası: `Run <run-id> başlatıldı. /tasks veya /monitor ile izleyin.`
  "Başlatıldı" Run'ın başladığı demektir; görevin sonucu daha sonra kabul edilir: çıkış koduyla ve tanımlıysa işçinin
  yapılandırılmış raporu ve tipli kabul kontrolleriyle; içerik bağımsız doğrulanmaz.
- **Teslim ve dala alma satırları:** `working-tree` modunda sonuç `Dosyalarınıza yazıldı (commit atılmadı)` der, teslim
  komutunu ve dosyaları geri alma komutunu gösterir; index, HEAD ve dallar değişmez. `reference` modunda `/deliver`
  "/deliver · teslim bekleyen görevler" başlığını taşır; yamayı güncel kaynakla
  karşılaştırır ve `Teslim edildi: commit <commit> → refs/deckent/deliveries/<özet>` ile biter. Dala alma
  `<commit> commit'i bir dala alınsın mı? Bu dalı ilerletir ve ayrı bir y ister.` diye sorar ve
  `Dala alındı: refs/heads/deckent/first-job <önce> → <sonra>` ile biter; `main` burada checkout edilmişken sunulmaz.
  `reference` modunda checkout'unuz, index'iniz ve çalışma dosyalarınız değişmez. Ayrıntı: [Teslim](#teslim).

## Kodlama işçisinin talimatları ve keşif

Bir kodlama işçisinin deponuz hakkında ne bildiğine birbirinden ayrı iki şey karar verir.

- **İşçi talimat dosyası.** Bir Run iş hedefinden tek bir talimat dosyası iletir; dosya `execution.workerInstructions.source`
  ile seçilir: `worker-md` (`.deckent/worker-instructions.md`, varsa varsayılan olarak kullanılır), `agents-md` (`AGENTS.md`)
  ya da `none`. Git yürütmesi yoksa bu açık bir işlemsizliktir. Yapılandırılmış bir iş hedefi varsa dosya klasörden değil,
  hedefin temel ref'inin gösterdiği commit'ten okunur (alpha.54): commit edilmemiş değişiklik kullanılmaz; bağlantı, alt modül
  ya da ağaç olmayan üst dizin güvensiz diye dışarıda kalır; `status`, güven kartı ve işçi istemi `ref@commit` gösterir.
  Yapılandırılmış hedef yoksa klasördeki dosya okunur. `deckent coding instructions` (ya da `status`) dosyanın yolunu,
  boyutunu, SHA-256 değerini ve işçilerin onu şu an alıp almadığını gösterir. `deckent coding instructions trust|revoke
  [--target <id>] --scope <id>` o klasör için dosyanın tam olarak şu anki içeriğine güvenir ya da güveni geri alır: kendi
  terminalinizdeki kart yolu, boyutu, SHA-256 değerini ve ilk satırları gösterir; yapay zekâ araçları, MCP, borular ve `--json`
  reddedilir; karar `execution.workerInstructions` için config yazma iznini kullanır ve denetim kaydına yazılır. Değişen dosya
  yeniden güvenilmez olur; iş hedefi varsa güven klasöre, ref'e ve içeriğe bağlıdır (aynı baytlı başka bir ref kendi güvenini
  ister; alpha.53'ten kalan klasör ve içerik güveni yine sayılır, sonradan hedef yokken ya da terminalde verilen sayılmaz; ref'teki
  geri alma onu orada bitirir ama klasörün kendi güvenini korur), bu
  yüzden aynı baytlarla ilerleyen dal güvenilir kalır (commit gösterilir ve kaydedilir, karşılaştırılmaz); hedef yoksa güven
  klasöre ve içeriğe bağlıdır. Güvenilene dek işçiler yalnız görev metnini alır ve Run oluşturma `WORKER_INSTRUCTIONS_WITHHELD`
  uyarısı verir; istem sınırlarına sığmayan dosya Run'ı reddeder (`WORKER_INSTRUCTIONS_TOO_LARGE`).
- **Keşif: işçi CLI'ının kendiliğinden yüklediği şeyler.** `disabled` (varsayılan) deponun kendi talimat dosyalarını gizler
  (`AGENTS.md`, `CLAUDE.md`, `.agents`, `.claude`, `.codex`, `.cursor`, `DECKENT.md` ve işçi dosyası): Claude `--safe-mode` ile,
  Codex ön kontrolünün kanıtladığı katı yapılandırma anahtarlarıyla (yalnız Codex 0.163.0'da doğrulandı; Codex güncellenince
  yeniden ölçün) çalışır; böyle bir bayrağı olmayan Cursor ise bu yolları içermeyen seyrek (sparse) bir checkout alır (saklanan
  yama tam checkout'takiyle aynıdır). `repository`, CLI'ın deponun talimat dosyalarını ve yapılandırmasını yüklemesine izin
  verir, depo hook'larını ya da MCP süreçlerini başlatabilir; ek host ya da ağ erişimi vermez. Gizleme bir bağlam önlemidir,
  gizlilik değildir: nesneler klonda kalır ve native araçlar çalışma alanındaki dosyaları yine okuyabilir.
- **Talimat yolları teslimde korunur.** Teslim, görev kapsamı bu talimat yollarını adlandırmadıkça işçinin onlardaki
  değişikliğini reddeder (`PATCH_INSTRUCTION_SURFACE_WRITE`).

Bir profilin keşif ve hook ayarlarını nasıl taşıdığı: [Native kodlama profilleri](#native-kodlama-profilleri).

## Teslim

Teslim, Run'a sabitlenen `execution.deliveryMode` değerini izler. Ayar yoksa iş hedefi veya dolu `execution.adoption.targets`
`reference` seçer; aksi durumda `working-tree` seçilir. İş hedefi her zaman `reference` kullanır.

`working-tree` modunda teslim `y`'niz kabul edilen değişikliği güncel dosyalarınıza uygular; deponuza commit, Git nesnesi veya
referans yazılmaz. Index, HEAD, dallar ve ilgisiz düzenlemeler korunur. Dokunulan bir dosya Run tabanından sonra değişmişse
teslim hiçbir şey yazmadan reddedilir. deckent eski dosyaları ve teslim günlüğünü saklar. Dosyaları geri alma ayrı bir kişi
kartıdır ve yalnız dokunulan her yol hâlâ teslim edilen içerikle eşleşiyorsa eski hâlleri geri koyar.

`reference` modunda her adım ayrı `y` ister: teslim ayrı referans yazar, dala alma izinli dalı ilerletir, geri alma dalı geri
çeker. Çalışma dosyaları ve index değişmez. Kuyruk kuralı bir işi teslim *edip etmeyeceğini* kaydeder; yalnız tavsiye verir.
Şirket politikası dosyaya teslimi kapatabilir; `deliver-working-tree` için ek `require-approval`, bu sürümde ikinci onaylayan
yolu olmadığı için reddedilir. Ayar değişikliği mevcut Run'ların değil, yeni Run'ların modunu seçer.

### Terminalde teslim penceresi

beta.2.1’den beri yazılabilir Git muhafaza klasörü reddi kişiye nedenini ve varsa izin onarım kartını
gösterir. Kart yalnız o klasörün yazma iznini daraltır. Her yeni karar taze yanıt bekler. Doğrulama listesinin
sırası ve içeriği aynıysa seçiminiz korunur. Liste değişirse yeniden sorulur.

- **Açılış.** Bu terminalin `/do` ile başlattığı bir Run'ın görevi "kabul edildi · yama hazır, teslim bekliyor" durumuna
  gelince teslim penceresi kendiliğinden, girişin odağını almadan açılır (Ctrl+O ya da Aktif iş şeridindeki "teslim bekliyor"
  satırı Ctrl+T ve Enter ile odağı ona verir). `/deliver` kapsamdaki bekleyen tüm görevleri listeler ve seçileni odakla açar.
- **Gösterdikleri.** Önce sade sözlerle bir özet: başlık, neyin değiştiği, neden kabul edildiği (işçinin kendi raporu iddia
  olarak işaretlenir), risk ve evet ya da hayırın ne yapacağı. Ardından görevin Run/Görev kimlikleri, güncel kaynağa karşı uyum
  kontrolü (etkilenen dosyalar tabanla aynı), değişen dosyalar `patch-preview --stat` sayılarıyla ve evetin nereye yazacağı:
  `working-tree` bu dosyaları commit atmadan yazar, eski hâllerini saklar; `reference` yalnız
  `refs/deckent/deliveries/` yazar (dallar, index ve çalışma ağacı değişmez). Yalnız `reference` modunda
  `execution.adoption.targets` yapılandırılmışsa sonraki ayrı seçim olarak hedef dallar sunulur.
- **Farkı görmek.** ↑↓ dosya seçer, Enter hunk'ları önizlemenin kurulduğu deneme, taban ve öneri kimliğiyle açar, Esc
  listeye döner. Fark gövdeleri `deliver-port.json` ile sınırlıdır (`maxDiffFiles`, `maxDiffLinesPerFile`,
  `maxDiffBytesPerFile`); ikili ya da aşırı büyük dosya "Gösterilemez: ikili veya çok büyük" der, kesilen satırlar sayılır. Her
  satır pencerenin geri kalanıyla aynı redaksiyon ve terminal metni temizliğinden geçer. Görmek hazırlamaz, teslim etmez, dala
  almaz: fark içinde `y`, `n` ve Enter bir şey yapmaz.
- **Teslim etmek.** `y`, `task integration-check|prepare|deliver` ile aynı uygulamalar ve aşağıdaki onay üzerinden kontrol,
  hazırlık ve teslimi tek akışta yapar: pencerenin `y`'si onayı yalnız kart pencerenin gösterdiği işlem, kimlikler, komut,
  dosya kümesi ve tabanla birebir aynıysa yanıtlar; değilse kartın kendisi gösterilir ve yeni bir `y` ister. Girişe yazılan `y`
  hiçbir zaman onay değildir.
- **Dala almak (yalnız `reference`).** Teslimden sonra yapılandırılmış bir dal yalnız ikinci bir `y` ile dala alınır (↑↓ dalı seçer); `n`/Esc
  hiçbir şey yapmaz. `execution.adoption.verification` yapılandırılmışsa bu `y` önce bir doğrulama adımı açar: kapsamın
  yapılandırılmış türde (tek görevli) kabul edilmiş Run'ları, yalnız doğrulama zorunlu değilse "doğrulamasız dala al" satırı;
  ↑↓ seçer, tek yazılmış `y` seçimle dala alır, `r` listeyi yeniden okur, `n`/Esc geri döner. Hiç yoksa bunu söyler ve
  `deckent run create … --delivery-command-id <bu teslim>` adımını adlandırır. Dala alma, Run'ın tam olarak bu commit'i güncel
  profil ve kurulum ölçütleriyle doğruladığını yine denetler; bir ret nedeniyle seçime döner.
- **Sonuçlar ve retler.** `working-tree` sonucunda `Dosyalarınıza yazıldı (commit atılmadı)` denir, teslim komutu ve dosyaları
  geri koymak için `deckent task integration-rollback --scope <id> --run <id> --task <id>` gösterilir. Dokunulan dosya değişmişse
  `r`, `/do <görevin kayıtlı isteği>` satırını girişe koyar; Enter yeni plan kartını açar, hiçbir şey kendiliğinden başlamaz.
  `reference` modunda teslim/dala alma satırları ve döküm teslim/dala alma komut kimliklerini gösterir (dalı geri alma
  `task integration-rollback --adoption-command-id` kullanır). Eskimiş taban, eksik izin (deneme araması için `scope inspect` ve
  entegrasyon eylemleri) veya doğrulanmamış terminal sade sözlerle ve sonraki adımla reddedilir. Yarıda kalan dosya teslimi
  yazılan/yazılmayan yolları adlandırır, eski dosyaları saklar; körlemesine tamamlanmaz.

### Teslim onayı

- `task integration-deliver`, `task integration-adopt` ve `task integration-rollback` her biri doğrulanmış bir insan
  terminalinde tek açık `y` ister. `working-tree` geri alma kartı teslim edilen → eski dosya hâllerini gösterir; değişmiş yol
  `PATCH_WORKING_TREE_CHANGED` ile hiçbir şey yazmadan reddedilir. `reference` geri alma kartı dalı ve şimdiki → önceki commit'i gösterir.
- Kart görev başlığını, Run/Görev kimliklerini, referansı ya da dalı, önceki/yeni commit'i ve değişen dosyaları gösterir. Boş
  yanıt, `n`, girdinin sonu, yönlendirilmiş giriş ya da çıkış ve SDK ya da MCP'den gelen yeni bir etki reddedilir. Hazırlama ve
  kontrol yalnız bir aday kurar.
- Tamamlanmış bir komutun yinelenmesi ya da sonuçlandığı kanıtlanmış bir çökme yeniden sormaz; bitmemiş bir etki yeni onay
  ister.
- Dala alma ayrıca `execution.adoption.targets`, policy, görevin kabulü ve yapılandırılmış doğrulamayı ister; komut satırında
  `--verification-run <run>` verin.
- `reference` modunda teslim commit'leri görev başlığını, kimlikleri ve sınırlı bir kabul durumunu taşır. Yazar ve committer zamanı güvenilir
  teslim planlama saatinden alınır ve yeniden oynatmanın aynı commit'i yazması için teslim niyetinde sabitlenir. Varsayılan
  kimlik `Deckent`'tir; `execution.git.deliveryIdentity` ile `authorName`/`authorEmail` ayarlanabilir. Önizleme Git nesneleri
  yanıttan önce yalnız adayda hazırlanır; bir ret deponuzda hiçbir Git nesnesi, ref, dal ya da teslim niyeti yazmaz.
- Doğrulanmış terminal tanığı yalnız Linux'ta (WSL dahil) vardır; başka sistemlerde bu komutlar
  `DELIVERY_INTERACTIVE_REQUIRED` ile reddedilir.

### Teslim kuyruğu: inceleme ve geri alma

Kayıtlı bir entegrasyon hedefi servis kuyruğunu kullanır. Kuyruk alpha.43'ten beri deckent'in kendi geliştirmesinde gerçek
değişiklikleri teslim etti; bu henüz paketlenmiş, barındırılan ya da başka platformlardaki kullanımın kanıtı değildir, bunu
beta göstermelidir. `/deliver` güncel tabanda hazırlar; taban ya da hedef reddinden sonra pencere yeniden sorar: `y` yeni bilet hazırlar. Son
bilinen durumu `r` ile okuyun; yayın ve dala alma tam ve sabit partiyi ayrı gösterip ayrı bir `y/N` sorar. `/runs` ayrıntısı
yetkili kapsamın konumunu, sorumluyu ve sonucu gösterir. Main, varsayılan, korunan, checkout edilmiş ve yabancı hedefler izin
listesinde olsalar da reddedilir. Çakışan yollar yeni bir deneme ister; kullanıcı dalına rebase ya da merge yapılmaz.

```sh
deckent task integration-queue-list --scope my-project --json
deckent task integration-queue-inspect --scope my-project --command-id <bilet> --json
deckent task integration-queue-confirm --scope my-project --command-id <bilet>
deckent task integration-queue-rollback --scope my-project --source-command-id <bilet> --command-id undo-1
deckent task integration-queue-confirm --scope my-project --command-id undo-1
```

Geri alma kartı sonuçlanmış tek bir işi kapsar. Bir hata partinin kalanını durdurur ve dala alınmış kısmı korur; belirsiz bir
etki o hedefi uzlaştırılana kadar tutar. Eski doğrudan entegrasyon komutları tarihsel makbuzlarını korur ama etkin bir kuyruk
üzerinden yazamaz. Kuyruk sınırları ve bilet ömrü `targetQueue`'dan gelir; bir doğrulama profili ve policy gerekir. Kuyruk
listesi, inceleme, kuyruğa alma ve geri alma görünümleri ile `/deliver` penceresi teslim özetini değişmeyen onay kartının
üstünde gösterir. Tavsiye veren bir kural (`autonomy@1`) her bilet için `would-deliver` ya da `would-hold` kaydeder ve hiçbir
zaman harekete geçmez ([bilinen sınırlar](../../../docs/known-limits.tr.md)).

Komut satırı çıktısı dala alma adımını henüz "benimseme" diye yazar:

```text
Kaynak <kaynak> · etkilenen dosyalar base ile aynı · öneri <öneri>
Aday hazır: <yol>
Commit <commit>, <ref> referansına teslim edildi. Kaynak HEAD, index ve çalışma dosyaları değişmedi.
Benimsendi: <ref>, <önce> → <sonra> taşındı (sıra 1). Dayanak: kayıtlı Task kabulü, doğrulama değil; checkout, index ve çalışma dosyaları değişmedi.
Geri alındı: <ref>, <sonra> → <önce> taşındı (sıra 2). Checkout, index ve çalışma dosyaları değişmedi.
```

## Runtime servisi

- **Başlatma.** `deckent`, çalışan servis yoksa onu arka planda başlatır, varsa onu kullanır. Çıktısı
  `.deckent/state/runtime-service.log` dosyasına gider (veri kökünü taşıdıysanız onun altına). `deckent runtime serve` onu ön
  planda çalıştırır; Ctrl+C durdurur.
- **Boşta durma.** Terminalin başlattığı servis 15 dakika iş almazsa kendiliğinden durur (`service.idleShutdown.afterMs`);
  sonraki `deckent` onu yeniden başlatır. `runtime serve` ile başlattığınız servis kendiliğinden durmaz. `deckent-mcp` servisi
  başlatmaz.
- **Yeniden başlatma ve durdurma.** `deckent runtime restart` (ya da terminalde `/service-restart`) servisi yönetilen
  durdurmayla kapatır, güncel derleme ve yapılandırmayla yeniden başlatır; `deckent runtime shutdown` yalnız durdurur (servis
  kimlikleri olmadan `--reason` ister). Terminalde yeniden başlatma kartı Uygula'yı önceden seçer; açılış koruması bitince Enter onaylar. Durdurma
  kartı ve diğer tüm onay kartları (pool, kota bırakma, toolchains, anahtarlar, yedek, güven) seçimsiz kalır ve önce seçmenizi söyler.
  `deckent runtime describe` çalışanı gösterir. Yeniden başlatma da durdurma da servisin
  kimliğini (`deckent config explain service.identity`) ve sizin o servis üzerindeki `shutdown` kuralınızı ister; ilk kurulum
  policy'si bunu yalnız kuran kişiye verir. Yerel MCP aktörü varsayılan olarak servisi durduramaz (ona `service` MCP grubunu
  veren bir policy durdurabilir).
- **systemd'nin çalıştırdığı servis (Linux).** Yeniden başlatma, durdurma, MCP aracı `shutdown_runtime_service` ve SDK istemcisi
  bu servisi `RUNTIME_SERVICE_EXTERNALLY_MANAGED` ile reddeder ve `systemctl [--user] restart|stop <unit>` komutunu söyler;
  durdurmayı yalnız terminalinizdeki `runtime shutdown --force` aşar (MCP ve SDK'da aşma yoktur, alpha.58).
- **Eski kurulumlar.** Şablon v12'den eski bir ilk kurulum policy'sinde ne servis kimliği ne de `shutdown` kuralı vardır; bu
  yüzden `runtime restart` ve `runtime shutdown` reddedilir. Policy'yi yükseltin (bkz. [Başlangıç kurulumu](#başlangıç-kurulumu));
  uygulama `service.identity` ayarlarsa çalışan servisi bir kez elle durdurun (`runtime serve` üzerinde Ctrl+C), sonra
  `runtime restart` çalışır.

## Sandbox görünümleri

- Standart, dikkatli ve tam otomatik modlarda sandbox'taki kabuk komutu **kapalı bir görünüm** alır: proje, çağrının onay
  kuralları içinde yazılabilir; `.git` salt okunur, ev klasörü gizli ve ağ kapalıdır. Onaylanan komutlar da deckent'in yetki
  dosyalarına yazamaz. Landlock ayrıca izin ve sahiplik değişikliklerini reddeder ve korunan yolları tutan dizinlerde giriş
  ekleyip silemez.
- Tam erişim, kullanılabilir bir **açık bubblewrap sandbox'ı** ister: ağ ve ev klasörü açılır; deckent durumu, ayarlar, kimlik
  bilgisi kalıpları ve host Docker/oturum D-Bus soketleri maskeli ya da salt okunur kalır. Açık sandbox yoksa tam erişim kabuk
  çağrıları, açıkça `host` seçilmiş olsa bile reddedilir.
- **Host'a düşme.** API profillerinde sandbox yoksa kapalı bir mod host'a düşer ve bunu söyler (`terminal.shell.realm`, varsayılan
  `prefer-sandbox`); bu yolun dosya sistemi sınırı yoktur, bu yüzden yalıtım şartsa `require-sandbox` seçin.
  Abonelik profilleri sandbox ister; açıkça seçilen veya yedek yol olan host kabuğu reddedilir (`SUBSCRIPTION_HOST_SHELL_REFUSED`).
  API host çağrıları mevcut onay kurallarını korur.
- **MCP sunucuları** varsayılan olarak ağ erişimi ve kendi kalıcı ev klasörü olan bir sandbox'ta (`sandbox-net`) çalışır; kaydı
  `host` diyen bir sunucu sandbox'sız çalışır, her birinin nerede çalıştığını `/mcp` gösterir.
- Ortak kimlik bilgisi kataloğu gh, Docker, kube, Codex, Git kimlik bilgileri ve yaygın bulut CLI'larını kapsar. Ev klasörü
  maskelemesi sınırlıdır (3 derinlik, 20.000 giriş); özel konumlar, farklı dosya adları ve maskelerin dışındaki takma yollar
  ayrıca yalıtılmalıdır.
- Tam otomatik `find -delete`, dosya kısaltma (`>`, `>|`) ve taşıma (`mv`) için yine sorar; ekleme (`>>`) değişiklik sayılır.
- Sabit zemin (deckent ayarları, policy, onaylar, denetim, sırlar ve MCP kayıt defteri) her sandbox modunda uygulanır.

## İzin modları

Tam otomatik ve tam erişim, kurulum sahibi bir kapsam için `deckent init policy --scope <id> --modes <liste>|none
--preview|--apply` ile açana dek kapalı kalır (`<liste>`: `full-auto`, `full-access` ya da ikisi, virgülle; `none` ikisini
kapatır; `--expect <rev>` eşzamanlı değişikliğe karşı korur). Uygulama, önizlenen revizyon üzerinde sahibin kendi
terminalinde bir y/N kartı sorar ve denetime yazılır; yapay zekâ araçları, borular ve CI bunu çalıştıramaz. Yeni bir ilk
kurulum policy'si hiçbir modu açmaz. `--modes none` sonrasında bir sonraki çağrıda mod artık yoktur; kayıtlı seçim kalır ve
terminal iznin verilmediğini söyler. Sözleşme: [sahibin açtığı modlar](modules/permission-modes.md#pre-9-solo-mod-izni-alpha51).

## Gizli depolar ve katı kurulum

| Depo (`secrets.store`) | Diskte | Anahtarı kim okuyabilir |
|---|---|---|
| `core.secret-store.env@1` (hiçbir depo seçilmemişse) | hiçbir şey; ortam değişkeninden okunur | o ortamı devralan her program |
| `core.secret-store.file@1` | düz metin, 0600 dosya | deckent ve sizin hesabınızla çalışan diğer programlar |
| `core.secret-store.encrypted-file@1` (önerilen; yeni kurulumlar bununla başlar) | şifreli (AES-256-GCM); açma anahtarı aynı klasörde, parola yok | deckent; sizin hesabınızla çalışan diğer programlar yine açabilir |

Sağlayıcı çağrıları anahtarı runtime'ın içinde çözer; anahtar isteme ya da shell ortamına konmaz ve işçiler asla anahtar
almaz. Desteklenen sandbox görünümleri depoyu gizler; host realm'i ya da host'a düşen yol dosya sistemi yalıtımı sağlamaz.
Saklı anahtarı geri yansıtan sağlayıcı yanıtı reddedilir. `deckent doctor` etkin depoyu adlandırır, depo listesi başarısız
olursa `unverified` gösterir ve buradaki bir modelin kullanamadığı anahtarları tam sonraki komutla adlandırır;
`deckent doctor --verbose` depoyu kimin okuyabileceğini de söyler. Sağlayıcı anahtarı reddederse (401/403) ya da bir sınır
dolarsa terminal bunu açık sözlerle söyler.

**Katı kurulum**, anahtarı makinedeki başka hiçbir programın okumaması gerekiyorsa. Yeni Linux/WSL kurulumları, kurulu
policy geçişe izin veriyorsa şifreli depoyu `init policy --apply` ve Docker `init apply` ile seçer; mevcut kurulumlar
seçimlerini korur. macOS'ta depo beta.2.3'ten itibaren kapalı kalır ([bilinen sınırlar](../../../docs/known-limits.tr.md)).

1. Anahtarlarınızı şifreli depoya taşıyın: `deckent secret store` kayıtlı depoları seçmeniz için listeler; env deposundan
   çıkarken hedefte eksik olan yapılandırma başvuru adlarını listeler ve evet/hayır sorar (betikler `--confirm-env-missing`
   ister); `doctor` aynı adları gösterir. Komut her anahtarı kopyalar, doğrular, yeni depoyu seçer ve ardından eski kopyayı
   siler; daha zayıf bir depoya geçiş ikinci bir uyarı kartında onay ister. Kaydetme, silme ve geçiş tek bir kurulum geneli
   muhafaza bölümünü paylaşır.
2. Diğer yapay zekâ araçlarını deckent'in durum klasöründen uzak tutun; örneğin Claude Code'un `~/.claude/settings.json`
   dosyasında depo dosyaları için `Read` yasak kuralları. Bu, dosya araçlarını ve yaygın shell komutlarını durdurur, her betiği
   değil.
3. Planlanan: deckent servisini ayrı bir işletim sistemi kullanıcısında (ya da macOS Keychain ile) çalıştırmak; böylece
   hesabınızdaki hiçbir program anahtarları okuyamaz.

Dosya depoları native Windows'ta yok.

### Proje anahtar kasası

- **İki tür kasa.** Ana kasa, yukarıdaki kurulum deposudur. Proje kasası, tek bir proje klasörüne ait şifreli bir depodur.
- **Anahtar kaydetmek.** `deckent secret set AD --main|--project` değeri yalnız kişinin kendi terminalindeki gizli istemden
  alır. Borudan, betikten, ajandan ya da CI'dan gelirse stdin okunmadan reddedilir (`SECRET_SET_TERMINAL_REQUIRED`).
  `--main`/`--project` verilmeyen bir terminal hangi kasa olduğunu kartla sorar; `--json` ile verilmezse
  `SECRET_VAULT_REQUIRED` döner.
- **`.deck` dosyası.** Proje kendi anahtarını yalnız `.deck` dosyası `AD=project` bildirdiğinde, ana kasa anahtarını ise yalnız
  izinden sonra kullanır. `.deck` değer değil yalnız referans tutar, bu yüzden depoya eklenebilir: ilk kayıt `DECK_FORMAT=1`,
  ardından her satırda bir `AD=main` ya da `AD=project` (`#` yorumları ve boş satırlar serbest; en çok 64 KiB ve 256 kayıt);
  başka her satır dosyanın tamamını reddeder (`DECK_FILE_INVALID`, yalnız satır numarasını söyler).
- **İzinler.** İzin, kişinin kendi terminalindeki bir karttır: solo terminal sohbetindeki ilk kullanım kartı ya da
  `deckent secret grant AD --scope S`; `secret revoke AD --scope S` izni geri alır, yapay zekâ oturumları izin veremez. İkisi de
  Linux terminal tanığını ister. Aynı deponun worktree’leri proje kasasını ve anahtar izinlerini paylaşır. Kart çözülmüş
  ana projeyi adlandırır; farklı bir worktree’de paylaşımı açıklar ve çalışılan klasörü ayrıca gösterir. Hedef yazmadan
  önce değişirse işlem reddedilir; hedefi kontrol etmek için kartı yeniden açın.
- **Taşıma ve listeleme.** `secret handover --scope S`, proje klasörü taşındığında anahtar kasasını da götürür (özgün klasör
  kasayı hâlâ tutuyorsa reddedilir). `secret list` ad · kasa · proje · kullanan · `.deck` · izin · saklı bilgisini gösterir,
  değeri asla; `--all` bu ana kasanın tüm proje kasalarını listeler.

Sözleşme: [proje anahtar kasası](modules/permission-modes.md#pre-8-project-key-vault-alpha51).

## Harcamanın kesinleşmesi

Her kapsamın tüm API sağlayıcıları için ortak tek bir USD bütçesi vardır. Ücretli bir çağrıdan önce deckent, geçerli olabilecek
en pahalı fiyat kademesinde çağrının tutabileceği en yüksek tutarı ayırır; sonra çağrıyı sağlayıcının son yanıtında bildirdiği
kullanım ile doğrulanmış yayımlanmış fiyatın çarpımından kesinleştirir (`measured-tariff`). OpenRouter çağrıları istisnadır:
OpenRouter'ın yanıtında bildirdiği ücretten kesinleşir. Sağlayıcı hangi fiyat kademesini kullandığını söylemiyorsa (DeepSeek)
çağrı yayımlanmış en yüksek fiyattan kesinleşir ve üst sınır olarak işaretlenir. İlk ücretli OpenRouter çağrısından önce
https://openrouter.ai/settings/plugins sayfasında hiçbir eklentinin "Prevent overrides" ile açık olmadığını kontrol edin ve
OpenRouter kredi sınırını deckent bütçenizden yüksek olmayacak şekilde ayarlayın; deckent bu iki ayarı göremez.

- Kapsamın ilk bütçesi `deckent models create-budget --scope <id> --usd <n>` ile ya da bütçe penceresiyle (`/provider`'ın ilk
  satırı) açılır, `deckent models revise-budget --scope <id> --usd <n>` ile değişir.
- Son kullanımını hiç almamış bir çağrı, siz `deckent models reconcile-spending` ile çözene kadar ayrılmış kalır.
- Bir tutar ayrılandan fazla çıkarsa kapsam yeni ücretli çağrıları `revise-budget … --unfreeze` yapılana kadar durdurur.
- `--input` olmadan `deckent models spending` kapsamın API bütçesini (sınır, kullanılan, ayrılan, kalan) gösterir.
- Bütçenin zaten sahip olduğu tutarı onaylamak (kaldırılacak dondurma yoksa) hiçbir şey kaydetmez ve "hiçbir şey değişmedi" der.

## Terminal penceresi ve tuşlar

- **Düzen.** Etkileşimli terminal tam penceredir (terminalin alternatif ekranı, Claude Code tam ekran görünümü gibi): sohbet
  üst alanda kayar, giriş barı oturum boyunca aynı alt satırda kalır (yalnız pencere boyutu ya da kendi çok satırlı taslağınız
  onu oynatır), altında sabit bir bilgi alanı durumu, modeli ve modu, Aktif iş özetini (ya da tam erişim satırını) ve tuş
  ipuçlarını gösterir. Bilgi satırı sohbetin bağlam kullanımını da gösterir (`/context` ölçümü; ilkinden önce "bağlam ?").
  `terminal.layout: inline` önceki satır içi düzeni korur (çalışırken yerel kaydırma geçmişi; ekran okuyucuyla önerilir).
- **Kaydırma ve arama.** Sohbet en yeni satırı izler; fare tekerleği her çentikte üç satır, PgUp/PgDn yarım görünüm kaydırır,
  Ctrl+Home ilk satıra, Ctrl+End en yeniye döner. Geriye okurken bir satır kaç yeni mesaj (ya da satır) geldiğini söyler ve
  End/Home en yeniye/ilk satıra atlar (akış görünümü aşağı çekmez; en altta yeniden izler). Geride okurken Ctrl+F bu görünümün
  tuttuğu sohbette arar (yalnız gösterilen, maskelenmiş metin; Enter/↑ eski, ↓ yeni, Esc kapatır; taslak değişmez),
  Ctrl+Yukarı/Ctrl+Aşağı önceki/sonraki mesajınıza atlar (Ctrl+R giriş geçmişi aramasıdır). `terminal.viewportRows`
  (varsayılan 2000) görünümün ne kadar geriye kaydığını sınırlar.
- **Çıkış ve seçim.** Çıkışta sohbet normal ekrana yazılır, böylece terminalin kaydırma geçmişinde kalır; `/clear` görünümü ve
  o geçmişi boşaltır. Tam pencere fareyi yalnız gösterilirken alır: tekerlek kaydırır, sol sürükleme sohbet metnini seçer ve
  bırakınca kopyalar (OSC 52); tıklama hiçbir kartı yanıtlamaz. Terminalinizin değiştirici tuşu (çoğu terminalde Shift;
  iTerm2'de Option; Terminal.app'te Fn) yerel seçimi sağlamaya devam eder.
- **Kartları ve araç çağrılarını kopyalama (alpha.59).** Ctrl+Y açık kartın gösterilen, maskeli başlığını ve metnini kopyalar (onay,
  soru, giriş, onboarding ya da hata kartı); tam pencerede kart metni üzerinde sol sürükleme seçer ve bırakınca kopyalar. Giriş
  satırları ve cevap satırları hiç kopyalanmaz, bu yüzden maskeli anahtar panoya ulaşmaz; ne tuş ne sürükleme kartı yanıtlar. Ana
  ekranda giriş bağlantısı ayrıca bir kez bölünmemiş tek satır olarak yazılır. Art arda dosya okuma, klasör listeleme ve aramalar tek
  özet satırında görünür ("2 dosya okundu, 1 klasör listelendi"); tam pencerede satıra tıklamak çağrıları gösterir ya da gizler, satır
  içi düzen onları altında listeler. Hatalar, onaylar ve değişiklikler kendi satırında kalır.
- **Slash komutu pencereleri ve odak.** Slash komutu pencereleri ve kartlar giriş barının hemen üstünde açılır, ekranın en çok
  yarısını kaplar ve içeride kayar (oklar, PageUp/PageDown ve Home/End; satır aralığı görünür); sohbet alanını daraltır, barı
  oynatmaz. Komutunuzla ya da seçiminizle açılan pencere hemen odağı alır; Escape kapatıp girişe döner. Otomatik /do planlama
  ve ilerleme pencereleri giriş odağını almaz: taslak yazabilir, Enter ile mevcut işlemin arkasına sıraya alabilirsiniz.
  Ctrl+O giriş ile üst pencere arasında odağı değiştirir. `/tasks` işçileri ve Run'ları tek pencerede canlı izler, `/runs`
  kapsamın Run'larını listeler; Escape `/tasks` penceresini kapatır ve gözlemi durdurur.
- **Onay kartları.** Onay kartı (ve her soru) klavyeyi kendiliğinden alır ve giriş barının yerine geçer; Ctrl+O gerekmez.
  Yanıtları bir listedir — "Evet, bu sefer (y)", "Evet, bu oturum boyunca (s)" ve "Bu projede hep izin ver (a)" yalnız servis
  sunduğunda (sabit zemin öğelerinde ve her zaman sorulan kilitlerde asla), "Hayır (n)" — ↑↓ ile seçilir (`j` ve `k` kartta sıradan harftir), Enter
  ile onaylanır ya da satırın numarası veya harfiyle yanıtlanır; seçim Hayır'da başlar, Esc reddeder. "Hep izin ver" sizin kalıcı izninizdir
  (`deckent policy grants --mine`, `deckent policy revoke` ile kaldırılır). Bekleyen birden çok karar tek tek gelir ("1/3").
- **Kartlarda tuş güvenliği.** Kart, gösterildiği andan itibaren kısa bir sessiz süre (0,3 sn, `decision.json`) geçmeden tuş
  saymaz; o sırada ipucu satırı "Yeni açıldı · tuşları birazdan çalışır" der (erken gelen tuş için "Tuş sayılmadı … yeniden
  basın"). Girişe az önce yazılan tuşlar, basılı tutulan tuş, yapıştırma, az önce yanıtlanan karttan ya da odak değişiminden
  gelen tuş kartı yanıtlamaz; birden çok tuş olayı üreten tek bir okuma asla karar vermez. Taslak korunur ve barla geri gelir.
- **Taslaklar.** Çok satırlı taslak, yükseklik bütçesi içinde imleci izler. Ctrl+S taslağın tamamını kenara koyar (yalnız
  bellekte; kaydedilmez, loglanmaz), boş satırda geri getirir (kenardaki taslağın üzerine asla yazılmaz); Ctrl+_ gönderilmemiş
  son düzenlemeyi geri alır (kesintisiz yazım tek adımdır, gönderince silinir). Girişteyken Escape taslak/iptal davranışını
  korur.
- **Aktif iş.** Girişin altındaki "Aktif iş" satırı bu oturumun çalışan /do'sunu (planlanıyor ya da kalan onay süresiyle sizi
  bekliyor) ve başlattığı Run'ları başlık, durum, geçen süre ve "+N daha" ile gösterir; kendiliğinden odak almaz. Ctrl+T tam
  listeyi girişin üstünde açar (↑↓, Esc geri): /do üzerinde Enter penceresine odaklar, Run üzerinde Enter o Run'ın penceresini
  açar; biten Run açıldıktan sonra şeritten çıkar.
- **Mod renkleri.** Standart soluk, tam otomatik kendi renginde, tam erişim uyarı tonunda sakin bir `⏵⏵⏵` işaretiyle
  gösterilir (NO_COLOR ile modu sözcükler taşır). Boru ve satır modu çıktısı değişmez.

## Run'lar, görevler ve onaylar

### Terminalde Run denetimleri

`/runs` kapsamın Run'larını seçimli listeler. `h` bitmemiş, iptal edilmeyen ve zaten bekletilmeyen bir Run'ı bekletir, `r`
operatör bekletmesiyle ya da başarısız bir ilerlemeyle park edilmiş bir Run'ı sürdürür (soru, karar ya da kota beklemesi
sürdürmeyle kalkmaz; orada `r` sunulmaz), `c` park edilmiş bir Run'ı kapatır; ipucu satırı yalnız seçili Run'ın durumunun
sunduğu tuşları adlandırır. Her tuş Run'ı yeniden okur ve denetimin ne yaptığını, durumu ve gönderilecek revizyonu gösteren
bir y/N kartı açar; yalnız tek yazılmış `y` gönderir (Ctrl/Alt bileşimleri, yapıştırılmış ya da birleşmiş tuşlar asla; `n`,
Enter, Esc ve Ctrl+C Run'ı korur). Bekletme gerekçenizi (Tab) ya da varsayılan bir cümleyi not olarak alır. Denetim, gösterilen
revizyona karşı CLI'ın kendi `run hold|resume|close` komutudur; policy (bekletme ve kapatma için `run cancel`, sürdürme için
`run reserve`) ve Run'ın durumu karar verir, ret listenin üstünde tipli neden olarak görünür. Sonuç satırı Run'ın yeni durumunu
ve komut kimliğini adlandırır. Bekletme yeni rezervasyonları durdurur; zaten çalışan iş sürer. `a`, soru soran (girdi bekleyen)
bir görevin cevap kartını açar: Tab ile cevabınızı yazarsınız, yalnız tek başına yazılan `y` gönderir. Görevi kabul ya da
reddetmek ayrı bir karardır, buradaki bir tuş değildir.

### Görev ve Run komutları

- **Dil ve kısa kimlikler.** Her `task` ve `run` görünümü çağrının dilini kullanır (`--lang`, sonra `DECKENT_LANGUAGE`, sonra
  config `language`, sonra sistem dili). `--run` (ve var olan bir Run'ı adlandıran her `run` eylemi) kısa kimlik alır: tam
  kimlik ya da `/runs` listesindeki bir Run'ın benzersiz öneki; birden çok aday `CLI_ID_AMBIGUOUS` (çıkış 2) olur; başka her
  değer olduğu gibi iletilir. `run create --id` hiç çözülmez; yeni Run'ın adıdır.
- **Kapsam.** `--scope` olmayan bir okuma yapılandırılmış `terminal.scopeId`'yi kullanır ve ilk satırda söyler; yoksa terminal
  dışında geçerli kapsamları sayan `CLI_SCOPE_REQUIRED` döner.
- **`deckent run list`**, `/runs` ile aynı Run'ları her birini aynı inceleme uygulamasıyla okur: önce bekleyen (park edilmiş)
  Run'lar, sonra en yenisi; kısa kimlik, `/runs` durum sözcükleri, kabul edilen görevler ve başlıkla. `--json` Run
  görünümlerini döndürür.
- **`run inspect`** isteği, sonucu ve görevleri okur (her görevde kabul edilmiş sonucun neye dayandığı, ör. "kabul: çıkış kodu ·
  içerik bağımsız doğrulanmadı", sonra teslim); yetki kaydı, maliyet özeti, kabul meta satırı, profil ve ölçüt satırları, tam
  kimlikler ve beş yoldan uzun gizli bilgi kapısı listesi `--verbose` ile gelir. `task inspect` aynı sırayla okunur; daha uzun
  bir gizli bilgi kapısı listesi, yasak listesinin istisnalarını adlandıran tek bir satırdır.
- **Kişinin terminalinde** kimliksiz `run inspect` ve `report` Run'ı seçtirir; `--command-id`/`--expected-revision` olmadan
  `run cancel|hold|resume|close` kapsamı (bir değişiklik varsayılanı sessizce almaz) ve Run'ı (yalnız durumu o denetimi sunan
  Run'lar) seçtirir, revizyonu kapsamı, Run'ı, durumu ve sonucu adlandıran kartın hemen öncesinde okur ve sistemin ürettiği
  komut kimliğiyle gönderir; `n`, Esc ya da sessizlik hiçbir şey göndermez, arada değişen Run yeniden okunup yeniden sorulur.
  `--run`/`--task` verilmeyen `task inspect|transcript|patch-preview` kapsam, Run ve görev seçtirir.
- **Argümansız `deckent task`** görevin yalnız geçerli eylemlerinin menüsünü açar: deneme varsa inceleme, döküm ve fark; karar
  açıkken kabul/ret; teslim bekleyen kabul edilmiş yama için teslim. Kabul ve ret revizyonu kartlarından hemen önce okur ve
  komut kimliğini üretir; bu arada değişen Run reddedilir (`RUN_STORE_CONFLICT`), yeniden okunur ve yeniden sorulur. Teslim
  `/deliver` ile aynı uygulamaları kullanır; her yazma (aday ve teslim, dala alma, kuyruk partisi) kendi birebir kartını bekler;
  yalnız yazılan `n` hayır demektir; yalnız Enter, Esc ya da sessizlik (oturum onay süresi) yanıt değildir: hiçbir şey yazılmaz, hiçbir şey reddedilmez ve kuyruk bileti beklemeye devam eder.
- **Borular, yapay zekâ ajanları, CI ve `--json`** hiçbir zaman sorulmaz: tüm yazılı bayraklar zorunlu kalır; argümansız
  `deckent task` eksik argümanı adlandırır ve eylemleri dört grupta listeler (İncele, Yürüt ve değerlendir, Teslim, Kuyruk),
  çıkış 2.
- **`patch-preview`** biçimini korur; kontrol karakterleri etkisizleştirilen bir fark satırının ardından
  `\ üstteki satırdaki kontrol karakterleri etkisizleştirildi` satırı gelir (`--stat` ve `--json` değişmez).
- **`deckent report`** Bilinen (sonuç, kabulün dayandığı kanıt, okunur birimlerle süre, CPU, bellek, model) ve Ölçülemeyen (her
  alan nedeniyle, ör. abonelik çağrısında çağrı başına ücret yoktur) bölümlerini gösterir; `--run` yoksa kapsamın son
  Run'larını listeler.
- **`deckent inventory`** bu kurulumun dağıtım günlüğünün geliştirici görünümüdür (kısa kimlik, `--verbose` ile tam kimlik);
  `workers list` yapılandırılmış `inspection.workers.sources` kaynaklarını da okuduğu için daha çok kayıt gösterebilir.
  `inspection.maxPageSize` üstündeki bir sayfa, en büyük değeri söyleyen `DISPATCH_INVENTORY_LIMIT` olur.

### CLI'dan onaylar ve kararlar

- **Listeleme.** `deckent approval list` (ve argümansız `deckent approval`) varsayılan kapsamı okur, adını ilk satırda yazar
  (`--scope` değiştirir): önce kalan süreyle bekleyen onaylar ("8 dk kaldı"), sonra diğerleri en yenisi önce; en çok
  `approval.json` sayfa ve satır sınırı kadar, sessiz kesme yerine "daha fazla"/"taranmadı" satırlarıyla; `--json` ham sayfadır.
- **Yanıtlama.** Kişinin terminalinde bekleyen bir onay seçilip terminalin kartında yanıtlanır: bir kez ya da hayır. Saklanan
  bir onayın çalışan turu yoktur; bu yüzden ona "bu oturum" ya da "her zaman" sunulmaz; sabit zemin isteği yalnız bir kez izin
  verilebileceğini söyler. Revizyon ve komut kimliği sistemden gelir, kanal `local-cli`'dır, gerekçe sizin `--reason` değeriniz
  ya da varsayılan "Terminalde onaylandı"dır. İptal edilen ya da sessiz kalan kart karar vermez; karar her onay gibi aynı
  runtime denetiminden (doğrulanmış terminal, en düşük güvence) geçer. `--input` olmadan `approval decide` terminalde aynı
  seçimdir, başka her yerde eksik `--input` adını söyler.
- **Yapay zekâ araçları için** JSON yolu (`--input`) değişmedi. Girdi önce uygulamanın şemasıyla denetlenir; yanlış alan adıyla
  söylenir (`CLI_INPUT_FIELD_INVALID`, çıkış 2, örnekle); gerekçesiz karar hiçbir şey gönderilmeden reddedilir; sonuçlar okunur
  metindir, ham JSON yalnız `--json` ile; `--schema` girdi sözleşmesini basar.
- **Kararlar.** Eylemsiz `deckent decide` kapsamın son kararlarını listeler; karar portunun `inspect` iznini ister, ilk kurulum
  policy şablonu bunu v13'ten beri verir (eski bir kurulum yükseltmeyle alır). Terminalde bir karar seçenekleri, tavsiye,
  seçim ve sonuçla bir pencerede açılır. `decide <eylem> --schema` ve alan adlı girdi hataları `approval` gibi çalışır. MCP'de
  henüz karar aracı yok.

## Yönetim komutları

- **Argümansız okumalar.** Eylemsiz `deckent pool`, `audit`, `secret`, `runtime`, `backup` ve `toolchains` okur: havuzun durumu
  ve kapasitesi, son checkpoint ile denetim sonucu, anahtarlar (ad · kullanan · depo, değer asla), servis durumu (derleme,
  yapılandırma, çalışan işler, soket; başlangıç zamanı bir sonraki protokol sürümüne kadar yok), kurtarma setleri
  (`state/backups/recovery`: tarih · boyut · tür · son doğrulama · ad) ve araç tablosu (ağ kullanımı önce yazılır).
  `deckent paths` yerleşimi var/yok bilgisiyle gruplar ve gerçekte kullanılan soketi (`/tmp/dk-<uid>-<sha256>/s`) adlandırır.
  Boruda çıktı metindir; JSON yalnız `--json` ile, aynı sözleşmelerle. `paths --json` ayrıca `runtimeEndpoint` taşır: bulunulan
  klasörün kurulumu için CLI'ın çözdüğü o soket (`--global` ile ya da bilinmiyorsa null); Masaüstü bunu okur.
- **Değişiklikler.** `deckent pool hold|resume` bir havuzu durdurur ya da sürdürür. Bir değişiklik sessiz kapsam almaz:
  terminal dışında `pool hold|resume|set-capacity|quota-release`, `secret set|delete|store --to` ve `backup create|restore`
  `--scope` ister. Kişinin terminalinde kapsam, set, anahtar ya da depo seçilir ve değişiklik önce bir kartta onaylanır (yapay
  zekâya, CI'a ya da boruya asla sorulmaz): geri yükleme hedefi, servis durumunu ve değiştirilen dosyaların nerede saklandığını
  gösterir, `toolchains update` derlemeden önce planı gösterir, `audit rebaseline` kartla onaylanır. Anahtar kuralları:
  [Proje anahtar kasası](#proje-anahtar-kasası).

## MCP ve kimlik

- **deckent'in ajanı için MCP sunucuları.** `deckent mcp` / `mcp list` bir tablodur (bekleyenler önce, sonraki adımlarıyla) ve
  hiçbir şeyi başlatmaz; `--check` yalnız güvenilen sunucuları başlatır. Her güven kararı (`mcp approve`, yerel ya da kullanıcı
  kapsamına `mcp add`) kişinin terminalindeki bir karttır; terminal dışında reddedilir (`MCP_APPROVAL_NEEDS_TERMINAL`) ve `--yes`
  kartı atlamaz. Sunucuların nerede çalıştığı: [Sandbox görünümleri](#sandbox-görünümleri).
- **Dışarıdaki yapay zekâ istemcileri için izin grupları.** `/policy` (**MCP izinleri**) penceresinde havuz yönetimi, katalog
  kaydı ve genel model yapılandırması **tüm kapsamlar** olarak gösterilir. Bir grubun iznini kaldırmak başka izinleri silmez;
  araç o izinlerle açık kalabilir. "Dogfood çalışanı" yalnız iş izinlerini içeren önerilmiş bir hazır ayardır; gerçekte hangi
  araçlara ihtiyaç duyduğu henüz doğrulanmadı. Kaldırma, verme ile aynı iki adımı kullanır
  (`deckent policy mcp revoke … --preview`, sonra `--apply --expect <özet>`).
- **Kimlik.** Argümansız `deckent identity` seçili kimlik profilini — ya da `deckent config set identity.profile` ile nasıl
  seçileceğini —, kişileri ve rol bağlamalarını söyler; `identity profiles` profilleri listeler; profil seçilmemişken
  `identity preview` `IDENTITY_PROFILE_NOT_SELECTED` bildirir; terminalde `identity distribute --scope <id> [--apply]` ok tuşlu
  kartlarla ve bir önizleme kartıyla seçilir.

## Çekirdek katmanlar: hafıza, ajanlar, model rolleri, kurtarma

alpha.55 bu komutları ekler. Anahtarlı her çekirdek katman (hafıza, Nervous, kurtarma, ajan istatistiği) kapalı başlar; anahtarı
yalnız bir kişinin yazdığı korumalı yapılandırmadır. Headless Brain, model rolleri ve ajan kataloğu komutlarının anahtarı yoktur.
`shadow` (gölge) kip hiçbir şeyi uygulamaz, ama hafıza doğrulama ve kurtarma gölgesi yine de modelini çağırır (veri o sağlayıcıya
gider, çağrı harcanır). Yeni kimlikler haklarını politika şablonu v15'ten alır: ilk kurulum şablonuyla kurulmuş bir policy
`deckent policy upgrade --template current --scope <id> --preview`, sonra `--apply` ile; elle yazılmış bir policy
`deckent init policy --scope <id> --upgrade --person <issuer>/<subject> --preview`, sonra `--apply` ile yükseltilir (bkz.
[Başlangıç kurulumu](#başlangıç-kurulumu)). Davranış ve sınırlar: [core layers](modules/core-layers.md).

- **Model rolleri.** `deckent models roles [show]` kapsamın gördüğü her katalog modelini üreticisi, tier'ı, rolleri ve durumuyla
  listeler; satırı olmayan model beklemededir ve hiçbir rol onu kullanamaz. `deckent models roles set --channel <id> --model <tam kimlik>
  --tier worker|frontier (--roles <rol,rol> | --no-roles)` kendi terminalinizde tek bir kart açar ve global `model_roles` katmanına
  karşılaştır-ve-yaz ile tek satır yazar. Terminal `/roles` penceresi, MCP `inspect_model_roles` ve SDK `inspectModelRoles` aynı okumayı
  gösterir; `deckent doctor` bekleyen satırları söyler.
- **Hafıza.** `deckent memory` kayıtları listeler (`search <sözcükler>`, `inspect <id>`); `propose --input <dosya>`, `verify <id> --note
  <metin>`, `retire <id> | --source <run>[/<deneme>] --reason <metin>`, `review` ve `purge <id> | --source <run>[/<deneme>]` kendi
  terminalinizdeki kartlardır (AI araçları, borular ve `--json` reddedilir). `deckent memory` ayrıca kapsama hizmet edecek
  değerlendiriciyi ve cevaplarının bir günde en çok neye mal olabileceğini söyler; `deckent memory rollout [--scope <id>] [--json]`
  aşamayı, her ölçütü sayılarıyla ve sıradaki `deckent config set memoryAutomation.<anahtar>.mode '"<kip>"' --scope <id>` komutunu gösterir.
- **İlk ajanlar.** `deckent agents setup [--scope <id>] [--step trust|package|scorecards]` kendi terminalinizde en çok üç kart sorar:
  deckent'in imzalı ilk paketinin yayıncısına güven, paketi kur, karneyi gölgede izle. Her çalıştırma önce durumu okur ve yalnız kalanı
  sorar; yarıda kalırsa aynı komut devam eder. İmzalı paketi olmayan sürüm bunu söyler, karne adımını yine sunar. Karne kartı sırayla
  `catalogEvolution.mode` ayarını, servisin yeniden başlatılmasını ve karne kimliğinin imza anahtarını kapsar: zaten `shadow` ya da `on`
  olan kip korunur; yalnız aynı sürümden çalışan ve hizmet yöneticisine ait olmayan servis yeniden başlatılır, diğerlerinde
  çalıştırılacak komut yazılır ve anahtar, çalışan servis kayıtlı ayarları alana kadar bekler. Hiçbir kapsamın kaydında olmayan anahtar
  dosyaları asla kullanılmaz; yalnız var oldukları söylenir, kimlikleri yazılmaz. Servisin izlemediği kapsamda
  (`reconciliationRuntime.scopeIds`) kart açılmaz: `"status": "scope-not-watched"`, çıkış kodu 1 ve ekleme adımları. Proje ve genel ayarlar aynı dosyadaysa genel katman ve onun izni geçerlidir. Reddedilen ya da
  süresi dolan onay kesin kalır, verilen onay tek değişiklik içindir; yeni istek yalnız bunu söyleyen kartta verilen yeni Evet ile açılır. `n` tek kararı atlar; Esc ya da
  Ctrl+C kurulumu bitirir. `--verbose` önce imzalı persona ve beceri metinlerini yazar. `--status [--json]` var olanı gösterir, hiçbir
  şeyi değiştirmez.
- **Ajan işleri.** `/agents [sayfa]` ve `deckent agents [--page N] [--json]` kayıtlı seçimi, görev sırasını, beklemeleri ve
  karneyi gösterir. `deckent agents stats [<id>] [--page N] [--json]` aynı sorguyu kullanır. `hidden` gizlenenleri sayı vermeden bildirir.
  CLI JSON ve MCP `inspect_agent_stats` yanıtı v2 oldu. Sorgu v1 kalır. v1 okuyucuları `lastPass.keys.length`
  yerine `lastPass.keyCount` kullanmalı. Kapsamlar arası konum bilgisi veren `lastPass.position` kaldırıldı.
  Kısıtlı okuyucuda `lastPass` null kalır. İş sınırı erişim denetiminden sonra uygulanır. Doğrulanmış onay bekleyişleri önceliklidir.
  `scanLimited` ilk sayfadan itibaren kısmi iş listesini bildirir. Eski işler için `/runs`, onaylar için `/approvals` yazın.
  `rows.truncated` bağımsız karne okuma sınırını (`readRowsMax`), `unreadable` bozuk ölçümler dahil atlanan kayıtları bildirir.
  `catalog-unavailable` durumunda `catalogIssue` değeri `key-unavailable` veya `integrity` olur.
- **Ajanlar ve skill'ler.** `deckent agents` ajanları listeler (`inspect <id>`, `skills`, `skill <id>`, `stats [<id>]`); `define --input
  <dosya>` ve `define-skill --input <dosya>` kendi terminalinizdeki kartlardır. MCP `list_agents`, `inspect_agent`, `list_skills`,
  `inspect_skill` ve `inspect_agent_stats` salt okunurdur.
- **Ajan önerileri ve durum.** `deckent agents suggestions [list | show <öneri-kimliği>]` mühürlü önerileri listeler;
  `promote|demote|restore|retire <ajan-kimliği> --work-class <id> [--suggestion <id>]`, `dismiss <öneri-kimliği>`,
  `--work-class` verilmeden `retire <ajan-kimliği>` (hâlâ bakılan bütün iş türleri için tek kart; her tür ayrı kayıttır),
  `standing reset --work-class <id>` ve `define|define-skill --from-suggestion <id> --id <yeni kimlik>` kendi terminalinizdeki
  kartlardır (taslak kart anında, okuyabildiklerinizden üretilir). MCP `list_agent_suggestions` ve `inspect_agent_suggestion` salt
  okunurdur; imzalı yazma araçları (`define_agent`, `define_skill`, `import_skill`, `change_agent_standing`, `dismiss_agent_suggestion`)
  yalnız kendi etkin imza anahtarı ve kapsamlı izni olan bir AI kimliği için çalışır. Kapanmış, süresi dolmuş ya da üretici
  anahtarı iptal edilmiş bir öneri `CATALOG_SUGGESTION_STALE` ile reddedilir.
- **İmza anahtarları.** `deckent agents signers` anahtarları listeler; `enrol-signer --label <metin> [--principal <issuer:subject>]` bir AI
  ya da sistem kimliği için (`--principal` yoksa kapsamın karne toplayıcısı; kartta yazar) host'ta tutulan bir eylem anahtarı üretir, `add-signer --input <dosya>` dış bir açık anahtarı kaydeder,
  `revoke-signer <anahtar-kimliği>` anahtarın yeni, bekleyen ve yeniden oynatılan eylemlerini hemen durdurur, `repair-signers` bozuk bir
  iptal günlüğünü onarır ve `import-skill --input <dosya>` kapsamın bir içe aktarma anahtarıyla imzalı, sabitlenmiş bir skill'i içe aktarır.
  Hepsi kendi terminalinizdeki kartlardır.
- **Yerleşik ajanlar.** Bir sürüm, deckent'in ilk ajanlarını ve becerilerini taşıyan tek bir imzalı paketle gelebilir. Kurmak kişinin iki
  kararını ister: bu kapsamda yayıncıya güvenmek, sonra kurmak. Hepsi tek adımda yazılır ya da hiçbiri yazılmaz. Bu kaynakta henüz yayıncı
  anahtarı yoktur, bu yüzden kurulacak bir şey de yoktur. Güveni geri almak için: `deckent agents revoke-signer <anahtar-kimliği>`; o anahtara
  bu kapsamda yeniden güvenilemez. Sonraki bir deckent sürümü aynı anahtarla imzalanmış daha yeni bir paket taşırsa `deckent agents setup --status`
  bunu söyler, `deckent agents setup` tek bir yükseltme kartı açar; `--verbose` önce yeni metinleri gösterir. Ya hepsi tek adımda yükseltilir ya hiçbiri; yanıt vermez ya da
  hayır derseniz kurulu sürüm çalışmayı sürdürür. Her üye yeni revizyon alır: ajan yeniden aday olarak başlar, kabul edilmiş iş kendi revizyonuyla biter, önceki revizyonlar, karneler ve kayıtlar
  durur. Kart, ajanın şu an etkin olduğu iş türlerini yazar. Yeni sürümün çıkardığı ya da bekleyen olarak getirdiği ajan o andan sonra yeni iş almaz; kaydı durur, sonraki bir sürüm onu geri getirebilir. Eski sürüm, başka yayıncı anahtarı, geri çekilmiş sürüm ya da anahtar ve sizin değiştirdiğiniz ya da emekliye ayırdığınız ajan veya beceri, nedeni söylenerek reddedilir. Kurulu paketin saklanan kopyası yoksa ya da bozulmuşsa `deckent agents setup --status --json`
  `"storedCopy": "damaged"` yazar ve o becerileri kullanan işler başlamaz. `deckent agents setup` bu durumda aynı imzalı
  kopyayı geri koyan onarım kartını açar; kopyası farklı olan deckent sürümü bunu yapamaz, söyler ve çıkış kodu 1 ile biter. `"copies"` kurulmuş her sürümün kopyasını
  listeler; önceki bir sürümün kopyası bozuksa yalnız onunla kabul edilmiş işler durur, kart kurulu sürümü değiştirmeden o kopyayı geri koyar; bu deckent'te o kopya yoksa o işleri yeniden isteyin. Kart o kopyayı imzalayan yayıncıyı ve
  sonradan geri çekildiyse bunu yazar (`repairOf`). Onayladığınız hâlde yapılamayan onarım, nedeniyle birlikte çıkış kodu 1 verir. `"busy"`, başka
  bir komutun paket deposunu kullandığını bildirir: biraz sonra yeniden çalıştırın. `"unsafe"`, paket deposundaki
  bir dosyanın ya da klasörün sahibinin, izninin ya da bağlantılarının istendiği gibi olmadığını; `"too-large"`, kopyanın `artifacts.maxBytes` sınırını aştığını
  bildirir: deckent hiçbir şeyi değiştirmez ve çıkış kodu 1 ile biter. `chmod` komutunu yalnız size ait olan ve tek kusuru izni olan tek bir yol için söyler
  (`copyFix`). Kopyası okunamayan iş bu nedenle başarısız biter; kopyayı düzeltin, sonra işi yeniden isteyin. Paketi hazırlayan kişinin adımları: [Yerleşik ajan paketini imzalama](#yerleşik-ajan-paketini-imzalama).
- **Abonelik Brain'i.** Önce `deckent models login --connection claude-cli-subscription [--sso]` Brain'in kendi girişini açar
  (Claude CLI'nin kendi girişi, kendi terminalinizde); sonra `deckent models connect --scope <id> --connection claude-cli-subscription
  --command-id <id> --model <id> [--executable <mutlak yol>] [--config-dir <mutlak dizin>] [--delegate none|ai|system|ai,system]` onu
  Brain planlaması için bağlar. Giriş deckent'e aittir (global durum kökünde `headless/logins`, `deckent paths` gösterir); `--config-dir`
  vermedikçe `~/.claude` kullanılmaz. Kullanılabilir bir bubblewrap korumalı alanı yoksa reddedilir. `--delegate`, AI ya da MCP üzerinden
  planlama ve arka plan rolleri (kurtarma kararı, hafıza değerlendirici) için onayınızdır; verilmezse önceki seçiminiz kalır.
  `deckent doctor` her bağlantı için bir Brain girişi satırı gösterir. CLI'nin kendi yenileme kilidi varken ya da başka bir Brain çağrısı
  girişi tutarken çağrı registry sınırı kadar bekler, sonra `HEADLESS_LOGIN_BUSY` ile reddedilir; çöken bir Claude oturumundan geride
  kalan kilit, siz kaldırana kadar reddettirir.
  Codex CLI aynı şekilde bağlanır (alpha.60): `deckent models login --connection codex-cli-subscription [--config-dir <mutlak dizin>]
  [--executable <mutlak yol>]` `codex login`'i (ChatGPT; `--sso` yok) Brain'in kendi `headless/logins/codex` dizinine çalıştırır, sonra `deckent
  models connect --connection codex-cli-subscription --executable <mutlak yol> --config-dir <mutlak dizin> --delegate system` onu bağlar
  (her bayrak yukarıdaki gibi). Kabul edilmiş işçi imajı yoksa bağlantı yine de araçsız tek seferlik model çağrıları (BeUser) için başarılı olur
  ve hiçbir işçi modelinin etkinleştirilmediğini söyler.
  Kotası ChatGPT planınızınkidir ve deckent kendi çalıştırdığınız bir Codex oturumunun yenileme kilidini gözlemez.
- **Kota sorusu.** Kota beklemesi biten bir işçi Run'ı size sorar: `deckent run resume --quota wait` beklemeyi sürdürür,
  `deckent run resume --quota next-candidate` WorkClass listesindeki sıradaki adayı kullanır; Run'ı kapatmak ayrı bir seçimdir.
  Beklemeyi sürdürme en çok `runRuntime.quotaRecovery.maxRewaits` (3) kez sunulur, sonra `RUN_QUOTA_WAIT_LIMIT`.
- **Kurtarma.** `deckent doctor` (`work.recovery` satırı) ve izleyici Nervous ve kurtarma kiplerini ve owner'ın `recovery-action`/`apply`
  `continue-new-attempt` izninin olup olmadığını gösterir (`deckent policy grants`); izin yoksa her kaybolan işçi vakası bir kişiye gider.
  `deckent run inspect` Run'ın dondurduğu kurtarma kipini söyler ve bekletme nedenlerini sözcüklerle gösterir.

### Yerleşik ajan paketini imzalama

Yayıncı anahtarını tutan kişi içindir. Özel anahtar sizde, çevrimdışı durur: depoya, derleme makinesine, CI'a, sohbete ya da iletiye girmez.
İncelediğiniz bir kaynak kopyasında, `npm ci` ve `npm run build` sonrasında çalışın; bundan sonra ağ bağlantısını kesebilirsiniz.
Bu adımları Linux'ta uygulayın (WSL olur); Windows ve macOS bu adımlar için desteklenmez.

1. **Yer seçin.** Bütün Git klasörlerinin dışında, şifreli ve Linux dosya sistemli bir yer; örneğin LUKS ile şifrelenmiş, ext4 biçimli bir USB bellek:
   `/media/siz/anahtarlar`. FAT, exFAT ve WSL altındaki Windows sürücüleri (`/mnt/c`, `/mnt/d`) özel dosya iznini tutmaz; `keygen` orada anahtar
   üretmeden durur, `chmod` da işe yaramaz. Bellek takılı ve kilidi açıkken klasörü oluşturun: `mkdir /media/siz/anahtarlar`.
2. **Anahtarı bir kez üretin:** `node scripts/agent-package.mjs keygen --key /media/siz/anahtarlar/deckent-publisher.pem`. Ekrana yalnız açık
   anahtarı ve anahtar kimliğini yazar; kimliği not edin. Var olan dosyanın üzerine yazmaz.
3. **İkinci bir kopya alın** ve aynı türden başka bir çevrimdışı ortamda saklayın. Dosya parolayla korunmaz; bu yüzden ortamın kendisi şifreli
   olmalıdır. Ortamı çıkarıp yeniden takın ve kopyayı geri okuyun: `node scripts/agent-package.mjs public --key <kopya>` 2. adımdaki anahtar kimliğini yazmalıdır.
   Kaybolan anahtar geri getirilemez; sonraki paket yeni bir anahtar ister ve herkesin ona yeniden güvenmesi gerekir. Eski
   anahtarla imzalanmış paketi kurulu olan kapsam, yeni anahtarla imzalanana yükseltilemez.
4. **İmzalayacağınız metni okuyun:** `assets/agent-catalog/first-agents/` (`source.json` ve üç `SKILL.md`).
5. **İmzalayın:** `node scripts/agent-package.mjs sign --key /media/siz/anahtarlar/deckent-publisher.pem --name "<yayıncı adı>" --out /tmp/first-agents.bundle.json --values /tmp/first-agents.values.json`
   Şu an başka bir sürüm yayındaysa komut önce onun imzalı dosyasını `assets/agent-catalog/first-agents-earlier/<sürüm>.bundle.json` yoluna kopyalamanızı ister; yayın bu dosyayı
   taşır, böylece o sürümle kabul edilmiş işlerin bozulan kopyası geri konabilir. Bu dosyaları depoda tutun. Komut o sürümü, yayıncısını ve dosya özetini
   değerler dosyasındaki `released` listesine ekler; her eski sürüm kendi anahtarıyla denetlenir, bu yüzden yol anahtar değişince de işler.
   İki dosyayı da komut kendisi yazar (`>` ile yönlendirmeyin) ve var olanın üzerine yazmaz. Yeniden imzalamak için yeni adlar verin ya da iki eski dosyayı silin.
6. **Denetleyin:** `node scripts/agent-package.mjs verify --bundle /tmp/first-agents.bundle.json --record /tmp/first-agents.values.json` çıktısında `"shipped": true` yazmalıdır.
7. **Anahtar belleğini kaldırın.** Yalnız 5. adımın iki dosyasını verin; ikisi de herkese açıktır.
8. Olağan, incelenen bir değişiklikte paket `assets/agent-catalog/first-agents.bundle.json` olur; değerler dosyasındaki `publisher`,
   `manifestDigest` ve `released`, `src/engine/core/hub-client/internal/first-agents.json` dosyasına yazılır. Yeni derlemeden sonra
   `node scripts/agent-package.mjs verify` depoyu denetler; `node scripts/build-dist.mjs --out .pack/dist` de paketlemeden önce
   yeniden denetler. `released` listesindeki bir sürümün dosyası eksik, farklı ya da bağlantıysa veya klasörde başka dosya varsa ikisi de durur; listeden kayıt silmeyin. `--out` gereklidir: derlemeden sonra `.pack` içinde başka dosyalar vardır ve build-dist onların üzerine yazmaz. Koşu yarıda kalırsa
   yenisinden önce `.pack/dist` klasörünü silin. Anahtar kimliğini 2. adımda not ettiğinizle karşılaştırın.

**Yayımlanmış bir sürümü yeniden imzalamayın.** Yalnız imza ya da yayıncı adı değişse bile önce `version` değerini yükseltin: önceki kopyayı kurmuş bir
kapsam yeni kopyaya `conflict` yanıtı verir. Kaynaklardaki her değişiklik, `source.json` ve ürün kaydında daha yüksek bir `version` ve yeni bir imza ister. Anahtar sızarsa kimliğini ürün
kaydındaki `revoked.keyIds` listesine ekleyin, yayımlayın ve 2. adımdan yeniden başlayın.
Bu, yeni kurulumları durdurur ve paketin ajanlarını ve becerilerini yeni seçimden çıkarır. Paketi daha önce kurmuş bir kapsamı yeni pakete
geçirmez: önceki sürüm eski anahtarla imzalandığı için yeni paket orada `conflict` yanıtı verir.

## Kurulum kurtarma setleri

`deckent backup create|verify|restore` tek bir yönetilen sözleşmeyi kullanır. Kurulum sahibinin kurulum geneli `backup` policy
iznine ihtiyacı vardır; eski bir kurulum bunu policy yükseltmesiyle alır ([Başlangıç kurulumu](#başlangıç-kurulumu)).

```sh
deckent backup create --scope <id> --set /private/recovery/set-1
deckent backup verify --scope <id> --set /private/recovery/set-1
deckent backup restore --scope <id> --set /private/recovery/set-1 --target /private/new-install
```

**Set neyi tutar.** Çevrimiçi ledger kopyasını, parmak izini, manifest'i, küçük durum arşivini ve şifreli yetki anahtarını.
Proje ve genel yapılandırma katmanları ayrı arşivlenir. İşçi klonları, sağlayıcı oturumları ve gizli depo kimlik bilgileri
dışarıda kalır. Set dosyaları 0700 dizinde 0600'dür; sette `ledger.db-wal/-shm` kalmaz. Parolanızla yalnız yetki anahtarı
şifrelenir; ledger ve durum arşivi düz dosyadır, bu yüzden setleri güvendiğiniz bir depoda saklayın (setin tamamının
şifrelenmesi henüz yok).

**Parola ve bütünlük.** Parola maskeli bir terminal isteminden ya da stdin'den okunur; parola argümanı yoktur. Parolayı setten
ayrı saklayın. Manifest'teki dosya özetleri parolayla mühürlenen anahtar zarfına bağlıdır; bu yüzden bir dosyayı değiştirip
özetini yeniden yazmak da yakalanır: `BACKUP_PASSPHRASE_INVALID` yanlış parola ya da değiştirilmiş set demektir. Şifre
çözmeden önce verify ve restore diğer nedenleri kendi kodlarıyla söyler (çıkış 78): `BACKUP_SET_NOT_FOUND` (yolda
`MANIFEST.sha256` içeren klasör yok), `BACKUP_SET_UNREADABLE` (bu kullanıcı seti okuyamıyor), `BACKUP_PASSPHRASE_REQUIRED` (boş
parola) ve `BACKUP_MANIFEST_INVALID` (bir dosya manifest'le eşleşmiyor: set değiştirilmiş). Var olmayan bir setin geri
yüklenmesi, setin yanında tutulan kurtarma denetimi yazılmadan reddedilir; yanlış yazılmış bir yolda denetim klasörü oluşmaz.

**Geri yükleme.**

- Önce hedef servisi durdurun; geri yükleme yalnız servis durmuşken çalışır. Boş hedef değiştirme onayı istemez; dolu hedef
  için `--confirm-target /tam/mutlak/hedef` ekleyin. Başka bir kuruluma bağlı hedef reddedilir. Mevcut bir kurulumda geri
  yüklemeyi o kurulumun proje kökünden çalıştırın; yapılandırılmış yerleşimi uyumsuz farklı bir hedef reddedilir. Eski durum
  `.damaged-<uuid>` kopyalarında korunur.
- Taşınan kimlik bildirilir, installationId korunur; `deckent init identity --keep` operatörün açık onayını ister. Kurulum
  içindeki yapılandırma yolları yeniden yazılır; dış yollar dışarıda kalır. Geri yükleme zamanlamayı kapatır. Servisi açmadan
  önce dışarıda kalan kimlik bilgilerini yeniden sağlayın.
- Proje katmanı proje yapılandırması olur. Genel yapılandırma (`$DECKENT_GLOBAL_HOME/config.json`) kurulumlarınızca paylaşılır:
  geri yükleme yalnız onda olmayan arşiv bölümlerini ekler (ör. makine kaybından sonra `secrets` depo seçimi) ve var olanları
  korur (sonuçta `globalConfig.added` / `kept`). Korunan genel katman başka bir onay anahtarı dosyası gösteriyorsa geri yüklenen
  proje yapılandırması setin anahtarını gösterir (`changedPaths` içinde `/approvals/keyFile`); genel dosyanız değişmez. Korunan
  bir genel bölüm geri yüklenen proje yapılandırmasıyla kullanılamıyorsa geri yükleme hiçbir iş yapmadan dosyayı ve bölümü
  adıyla `BACKUP_TARGET_CONFIG_CONFLICT` ile durur: o bölümü uyumlu hâle getirin ya da kaldırın, sonra yeniden çalıştırın.
  alpha.18 ile alınmış bir set tek birleşik belge taşır; onun `secrets` seçimi proje yapılandırmasına değil genel katmana gider.
- Geri yükleme var olan bir dizine yalnız sizinse ve başkaları yazamıyorsa yazar (0755 bir `.deckent` uygundur; `doctor` modunu
  yine gösterir). Aksi halde hiçbir iş yapmadan dizini adıyla `BACKUP_DIRECTORY_UNSAFE` ile durur: `chmod 700 <yol>` çalıştırıp
  yeniden deneyin. Hasarlı bir policy dosyası geri yüklemeyi `BACKUP_POLICY_UNREADABLE` ile durdurur: adı verilen dosyayı
  kenara taşıyın (`mv <yol> <yol>.damaged`) ve yeniden çalıştırın; geri yükleme o zaman setin doğrulanmış policy'sini kullanır.
- Aynı projeye geri yükleme mevcut kaynak yerleşimini korur: her kaynak güncel yapılandırmanın gösterdiği yere yayınlanır ve
  geri yüklenen yapılandırma bu yerleşimi gösterir.
- İlk değiştirmeden önce geri yükleme hedefte `.deckent/restore-hold.json` yazar; yalnız sonuncusundan sonra kaldırılır. Bu
  dosya varken servis başlatma ve proje yapılandırmasını yükleyen her komut `BACKUP_RESTORE_HOLD` ile reddedilir.
  `BACKUP_RESTORE_INCOMPLETE` (ya da süreç kaybı) halinde ara dizini (`.deckent/.backup-restore-<uuid>`, özel, yetki anahtarı
  içermez), hasarlı kopyaları ve dış denetim makbuzlarını teşhis için koruyun, sonra aynı geri yüklemeyi `--confirm-target` ile
  yeniden çalıştırın; setteki policy yalnız bu bekletme varken kullanılır. Kaynaklar arası yayın tek atomik işlem değildir.
  Başarılı bir geri yükleme önceki yarım ara dizinleri (proje kökündeki alpha.18 `.backup-restore-<uuid>` dahil) siler;
  kalanları `doctor` listeler.

**Zamanlanmış yedekler.** Etkileşimli yapılandırma seçicisinden `backup.schedule` için off, daily ya da before-upgrade;
`backup.retention` için 3, 7, 14 ya da 30 seçin. Günlük yedek servis açıkken çalışır; before-upgrade bir ledger yükseltmesinden
önce çalışır. `BACKUP_PASSPHRASE` değerini kendi terminalinizde `deckent secret set BACKUP_PASSPHRASE --main` ile (gizli istem)
saklayın; ortam deposunda (hiçbir depo seçilmemişse) değeri servis başlatıcısı sağlamalıdır. Kimlik bilgisi eksikse kabul
edilmiş bir before-upgrade ledger yükseltmesi engellenir. Saklama sınırı yalnız doğrulanmış zamanlanmış setlere uygulanır;
başka adlı operatör dosyaları korunur. Artık doğrulanamayan bir set (ör. parola değişince) bildirilir ve korunur, sonraki
günlük yedeği engellemez; bir yükseltmeden önce ise yükseltmeyi durdurur. Servis kapanışı süren yedeği bekler.

**Denetim.** Yedek denetim makbuzları kimlik bilgisi olmadan principal, kapsam ve policy taşır. Create/verify makbuzları
`audit/backup-operations` altında, restore makbuzları setin yanında `.deckent-backup-audit` altındadır; böylece ledger'ın
değiştirilmesi geri yükleme niyetini silemez. Güvenilir yetki kurulmadan önceki bir hata mühürlenemez ve depolama etkisi
üretmez. Yedekleme ve geri yükleme Linux dosya muhafaza denetimlerine dayanır; başka sistemlerde reddedilir.

## Yöneticiler için iç ayrıntılar

### Kurulum muhafazası

Kurulum, mevcut kullanıcıya ait ve grupça yazılabilir proje ve bootstrap günlük (journal) dizinlerini (örneğin `0775`) kabul
eder; diğer kullanıcılara yazma izni veren dizinleri reddeder. Grup üyeleri dizin girdilerini değiştirebilir; bu, günlük ad
alanının muhafazasını o grupla paylaşır. Günlük dosyaları yine mevcut kullanıcıya ait, tek hard link'li ve özel `0400`/`0600`
izinli olmalıdır. Yeni dizinlerin varsayılanı `0700`'dür. Config yayımı, policy, yapıtlar ve işçi kaynakları daha sıkı, ayrı
kontrollerini korur. Grupça yazılabilir bir proje, ortak yazılabilir bir ürün veri kökünün desteklendiği anlamına gelmez.

### İşçi araç sürümlerinin güncelliği

`deckent doctor --toolchains`, hazırlanmış native profillere sabitlenmiş CLI sürümlerini `@openai/codex` ve
`@anthropic-ai/claude-code` paketlerinin yayımlanmış npm `latest` etiketiyle karşılaştırır (paket başına tek sınırlı okuma,
kimlik bilgisi olmadan). Yalnız bu bayrakla ve `toolchains.currency.mode` değeri `report` iken çalışır; `registryEndpoint` özel
bir registry'ye işaret edebilir, erişilemeyen registry `unknown-offline` bildirir. Cursor'ın belgelenmiş sürüm uç noktası
olmadığından `unsupported` bildirilir. Rapor hiçbir işçiyi güncellemez, yeniden derlemez ya da etkinleştirmez. Aynı rapor MCP
aracı `inspect_toolchain_currency` ve SDK fonksiyonu `inspectToolchainCurrency` ile alınabilir.

`deckent toolchains update [--apply]`, eski sürüm raporunu `toolchains.update.mode` altında (`off | propose | auto`, varsayılan
`auto`) bir sonraki işçi imajı sürümüne çevirir: tipli plan `<data root>/workspaces/toolchains/plans/` altına yazılır.
`--apply` her modda derler; `auto` altında çalışan servis de kendi yenilemesinde uygular. Derleme, paketli derleyiciyi
`workspaces/toolchains/builds/<version>/` altına kopyalar, sınırlı sürede derler ve makbuzundan uygulanmamış (`not-applied`)
bir profil revizyonu önerisi (`proposals/<version>.json`) çıkar. Kurulu config yeniden yazılmaz; öneriyi yeni bir kurulum
profil revizyonu olarak uygulayın. Çalışan iş kendi imajını korur; eski sürümler geri dönüş için kalır.
`toolchains.update.atStartup`, `runtime serve` açılışında güncellik raporunu üretir (yalnız rapor).

### Kodlama işçisi imaj sürümleri

`npm run worker:image -- /abs/path/worker-images/<version>.json`, `assets/worker-image` içindeki üç sağlayıcılı
`deckent/worker` imajını derler. `recipe.json` (şema 2) `imageVersion` (`r<N>-<YYYYMMDD>`) ve `previousVersion` alanlarını
taşır; Dockerfile en yenisi başta bir `# version …` yorum geçmişi tutar, bu geçmiş recipe ile eşleşmelidir ve imaja
`/opt/deckent-worker/Dockerfile` olarak kopyalanır. Her sürüm, OCI etiketleriyle `deckent/worker:<version>` olarak işaretlenen
tek bir değişmez imageId'ye bağlanır; etiketi başka bir imajı gösteren sürüm reddedilir. Güncellemek için geçmişe yeni bir
satır ekleyin, `imageVersion`/`previousVersion` değerlerini artırın, yeniden derleyin ve makbuzun `imageId` değerini yeni bir
execution profil revizyonunda kullanın. Eski imajları, etiketleri ve arşiv makbuzlarını (`worker-images/archive/`) çalışan
Run'lar ve geri dönüş için koruyun. Yürütme yalnız `imageId` ile bağlanır, imaj çekmez ya da silmez; `deckent init` ve
`toolchains update` imaj kurulumu (ve `npm run worker:image`) kurduğu imajı etiketler.

### Native kodlama profilleri

`coding prepare --input <file|-> --json` ve SDK `prepareNativeCodingProfile` bir profil hazırlar; hazırlamak profili
etkinleştirmez ya da yürütme izni vermez. Dış istek `{schemaVersion: 1, template, invocation}` olarak kalır. Yeni `invocation`
verisi `schemaVersion: 2`, `provider`, `cliVersion`, `permissionMode: "unattended"`, `model` ve `prompt` ya da `composition`
alanlarından birini ister. Host CLI sürümünü değil, seçilen imajın ön kontrol makbuzunda ölçülen birebir CLI sürümünü kullanın.

Yapılandırılmış `composition` v1; `task`, `scope` ve `acceptance` metinlerini ister. İsteğe bağlı `core`, `persona` ve
`skills`/`context` dizilerini kabul eder; seçilen her parça `{id, version, text}` taşır. `core` verilmezse paketli, sürümlü
ortak işçi talimatları seçilir. Seçim açıktır: persona/skill kataloğu ya da host dosyası aranmaz. Yinelenen persona/skill
kimlikleri reddedilir. Her metin en çok 16 KiB, serileştirilmiş composition 32 KiB olabilir; en çok 16 skill ve 8 context
parçası. İstemler görev verisi olarak saklanır: hiçbir girdi biçimine kimlik bilgisi koymayın.

Derleyici içeriği, seçilen parça özetlerini ve komut argümanlarını hazırlanmış profile bağlar. İşçi bu bağı doğrular; sonra
çekirdek talimatı Claude'a `--system-prompt` ile, Codex'e özel tmpfs'teki bir talimat dosyasıyla, Cursor'a görevle birlikte
satır içi verir. Docker komut argümanlarında composition istem metinleri yerine yer tutucular bulunur. Sınırlı
`native-prompt-delivery` çıktısı native süreç başlarken özetleri ve seçim üst verisini kaydeder; istem metni ya da kimlik
bilgisi içermez. Bu, süreç girdisinin teslimini kanıtlar, modelin talimata uyduğunu değil; kabul için yine gözlenen görev
sonuçları gerekir. Persona ve skill içeriği yetki vermez.

`discovery` sürümlü veridir: varsayılan `{schemaVersion: 1, mode: "disabled"}`, açık seçenek
`{schemaVersion: 1, mode: "repository"}`'dir ([her modun ne yüklediği](#kodlama-işçisinin-talimatları-ve-keşif)). Bir profil gizli yol
listesini yalnız `invocation.discovery.hiddenPaths` içinde ve yalnız checkout ile gerçekleşen `disabled` modda (Cursor)
değiştirebilir; bunun için henüz CLI yok. Yalnız Claude repository modu, tipli `disableAllHooks: boolean` alanını içeren
`discovery.settings` kabul eder. Bu alan açık `--settings` JSON'una dönüşür; keyfî settings dosyası, yardımcı program, ortam
değişkeni ve kimlik bilgisi reddedilir. Hook'ları kapatmak tek başına depo MCP'sini ya da talimatlarını engellemez.
Discovery-disabled modunda settings reddedilir.

İşçi, kimlik dosyasını yazıp görevi başlatmadan önce boş bir geçici dizinde CLI sürümünü ve gerekli bayrakları kontrol eder.
Uyumsuzluk temizlenmiş bir `preflight` hatasıyla çıkar; API anahtarına ya da başka bir girişe geri düşülmez. İmajın yeniden
incelenmesi güncel denetleyiciyi kullanır ve var olan imaj için de özetlerini kaydeder. Bir CLI'ın yardım çıktısı bir
yeteneğin çalıştığının kanıtı değildir. Eski invocation-v1 hazırlama istekleri anlamları sessizce değiştirilmek yerine
reddedilir. Kalıcı execution profilleri birebir davranışlarını ve yeniden oynatmalarını korur; yükseltme, yeni bir profil
revizyonunun açıkça hazırlanıp kabul edilmesi demektir.

### Yama muhafazası ve entegrasyon

Yama yakalama çalışma alanını taban ağacıyla Git nesne kimliği üzerinden karşılaştırır ve yalnız değişen taban dosyalarını
okur; Git çıktı/süre ya da tarama bütçesi tükenirse `PATCH_LIMIT` ve bir `detail` parametresiyle (`git-output`,
`git-timeout`, `time`, `bytes`, `entries`, `depth`, `path`) kapanır. `execution.git.outputBytes` varsayılanı 4 MiB'dir.

Saklanan bir çalışma alanı yaması için `deckent task integration-check`, kayıtlı tabanı HEAD ve etkilenen index/çalışma ağacı
dosyalarıyla karşılaştırır. `task patch-preview` ile aynı kimlik bayraklarını kullanın. `task integration-prepare` ayrıca
`--command-id <id>` ve kontrolün `--proposal <code>` değerini alır ve `prepare-integration` policy iznini ister. İki komut da
`--json` destekler ve runtime servisi olmadan yerel depolamayı kullanır.

Hazırlama, yapılandırılmış workspaces kaynağının `integrations` dizininde ayrı bir Git adayı oluşturur. Aday kayıtlı taban ve
yamayı içerir; kaynak dosyaları, HEAD ve index değişmez. Hazırlanmış aday görev kabulü ya da teslim değildir. Tamamlanmış bir
komutu yinelemek adayını doğrular; kesilmiş bir komut `PATCH_INTEGRATION_PENDING` bildirir ve dosyalarını otomatik onarım ya da
devralma olmadan korur. Eski bir ledger, hazırlamadan önce açıkça yükseltilmelidir (kurulum/depolama yükseltmesi); salt okunur
kontrol ve olağan hazırlama onu asla sessizce yükseltmez.

`task integration-inspect` aynı kimlik bayraklarını ve `--command-id <id>` alır, yalnız `read-output` iznini ister. Mevcut
ledger ve değişmez manifest'ten `absent`, `pending` ya da `manifest-recorded` bildirir. Execution yapılandırması olmadan
çalışır; depolamayı yükseltmez, adayları onarmaz ve güncel dosyalarını yeniden kontrol etmez.

### Dağıtım uzantı girişi

Açık uzantı girişi, bir CLI dağıtımının etki adaptörleri, gizli depo adaptörleri ve sır yardımcıları, onay güvencesi
üreticileri, MCP yetki grupları ve sağlayıcı ücretsiz çağrı sertifikaları kaydetmesini sağlar. alpha.20'den beri aynı dağıtım
kayıtlarıyla servisi ve MCP girişini de başlatabilir; otomatik servis başlatma ve yeniden başlatma dağıtımın girişini yeniden
çalıştırır (elle çalıştırılan `npm run smoke:dist` ile sınanır, CI'da değil). Core'un yalın çalıştırılabilir dosyaları bu
modülleri kendiliğinden keşfetmez.
