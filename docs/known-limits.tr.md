# Bilinen sınırlar

- **İşçi ailesini izle.** `models.headless.autoActivateFamilyUpdates` öndeğeri `false`. Açtığınızda servis için ilgili kapsamda `model-activation / follow-family` politika izni de gerekir. Servis kimliğinde yerel sahibin `issuer` değerine `/family-follow` eklenir ve `subject` aynı kalır. İzin kendiliğinden eklenmez. Kapsam ve kaynak eşleşiyorsa ve başka bir kısıtlama yoksa `principals: all` ve `actions: all` içeren izin kuralı servisi de kapsar. Kurulumda açıkça `false` seçilmişse proje bunu açamaz. Geri dönmeden önce bu anahtarı `false` olsa bile yazıldığı her yapılandırma dosyasından kaldırın. Bu anahtarı tanımayan eski sürümler anahtarın bulunduğu yapılandırmayı yükleyemez. Servis açılışta ve `toolchains.update.intervalMs` aralığıyla denetler. Sıfır, tekrarı kapatır. Aynı abonelikte kurulum içindeki aynı girişle bağlı, işçi rolü ve yapay zekâ kullanım izni bulunan, uyumlu CLI sürümü doğrulanmış kayıtlı yeni nesil işçilere açılır. İki modelin de aynı kanal ve tam model kimlikleriyle paketli katalogda bulunması gerekir. Kendiliğinden açılan Claude modellerinde Deckent, ücretli ek kullanımı CLI bildirdiğinde durur. Bildirim gelene kadar ücret doğabilir veya bildirim hiç gelmeyebilir. Diğer koşulları sağlayan bir Codex adayı varsa servis bağlı girişle hesap limitlerini sorgular. Codex her limit için kredi bulunmadığını ve sınırsız kullanım olmadığını açıkça bildirmelidir. Eksik veya belirsiz yanıt, hata ya da zaman aşımında aday bekler. Bu deneysel sorgu model turu başlatmaz. Sorgu işçiyle aynı dosya tabanlı giriş kaydını kullanır ve SQLite için geçici bir dizin belirtir. Codex 0.179.0 sürümünde açıkça belirlenmiş bir `sqlite_home` ayarı önceliklidir. Kota tüketimi ölçülmedi. Sonuç yalnızca etkinleştirme anı için geçerlidir. Adayın durumunu `/models` ekranında görebilirsiniz. Ayarı kapatmak yeni açılışları durdurur. Kapattığınız model kapalı kalır.
  Mevcut başlatma sınırı içindeki yeni iş daha yeni işçiyi seçebilir. Sınır, teslim izni, sabit modeller, kabul edilmiş işler ve sohbet seçimleri değişmez. Bekleyen teklifte seçilen işçi değişirse harcama yeniden denetlenir ve yeni teklif gerekebilir.
- **Yeni abonelik modelleri.** Terminal, deckent ile gelen katalogdaki daha yeni Codex ve Claude modellerini önerir. Kart açabilen bir sohbette “yeni modeli ekle” yaz veya `/models` içindeki öneriyi seç. Mevcut girişi ve kimlerin kullanabileceğini kontrol et. İşçilerin modeli kullanması için iznin ve uyumlu bir CLI sürümü gerekir. Codex ayrıca onaylı bir işçi imajı gerektirir. “Şimdi değil” veya Esc, bu terminalde kendiliğinden gösterilen öneriyi `/models` dahil gizler. Sohbette yeniden isteyerek öneriyi açabilirsin. Birden fazla öneri varsa tek bir model adı yaz.
- **İşçi model aileleri.** Modeli açık bırakılan yeni görevlerde, listedeki her aile için belirtilen kanalda kullanılabilen en yeni nesil önce denenir. Kayıtlı satırdaki aile bilgisi önceliklidir. Eksikse sistem aynı kanal ve tam model kimliği için sürümle gelen katalogdan yalnızca aile ve nesli okur. Yeniden kayıt gerekmez. Eşleşmeyen satırlar tam kimlikle ve genel rol seçicileriyle kullanılabilir. İşçi rolü, etkinlik ve CLI uyumluluğu yine denetlenir. Öneriler modelleri etkinleştirmez. Yerel liste değişikliklerini `light` v4, `standard` v5 ve `deep` v6 ile karşılaştırın. Eski sürüme dayanan değişiklikler `WORK_CLASS_OVERRIDE_DENIED` ile reddedilir. Yükseltme sırasında yanıtınızı bekleyen plan yeniden hazırlanır, işleri sormadan başlatma izni yeniden verilir; ikisi de hazırlandıkları listelere bağlıdır. Ailenin daha yeni üyesi kullanılamıyorsa başka aileye geçmeden önce eskisi seçilir (küçük işte `gpt-6-sol` yerine `gpt-5.6-luna`). Eski sürümler aile bilgili katalog kayıtlarını okuyamayabilir. Geri dönüşten önce güncelleme öncesi yedeği geri yükleyin ve sonraki işlerin sonuçlarını kontrol edin.
- **İşçi ataması ve geri dönüş.** Yeni abonelik görevleri ve onay bekleyen teklifler CLI sürümünün kaynağını saklar. Eski okuyucu bekleyen teklifi `RUN_PROPOSAL_CORRUPT` hatasıyla reddedebilir. İlk yeni abonelik görevinden sonra aynı havuzdaki eski işlerde bile `RUN_STORE_CORRUPT` hatası verebilir. Bu risk hiçbir model atlanmadığında da vardır. Sürüm yüzünden atlanan adayların karşılaştırması v3 atama mührüne yazılır. Yükseltmeden önce defteri yedekleyin. Geri dönmek için hizmeti durdurup geçiş öncesi yedeği yükleyin. Sonraki kayıtlar kaybolur. Devam etmeden önce dış sistemlerdeki etkileri uzlaştırın.
- **Abonelik CLI denetimi.** Yeni işlerde bağlı program yalıtılmış ortamda denetlenir. Sürüm doğrulanamazsa kabul sırasında profilde kayıtlı değerin kullanıldığı bildirilir. Aynı iş veya yanıt bekleyen teklif tekrarlandığında ilk denetimin sonucu gösterilir. Eski görevlerde kaynak kaydedilmemiş olabilir. Doctor ve kurulum ekranı CLI’ı başlatmadan kayıtlı bilgileri kullanır. Başlatmadan önce işçi programı, oturumu ve seçilen modelin gerektirdiği en düşük CLI sürümünü denetler. Sürüm yetersizse CLI’ı güncelleyip aynı işi sürdürün.
- **Masaüstü protokolü v36 ve geri dönüş.** Çalışan servisten farklı bir deckent sürümündeki terminal, betik veya masaüstü penceresi en çok servisin durumunu okuyabilir ya da servisi durdurabilir; diğer istekler reddedilir ve hiçbir şey yazılmaz. Güncellemeden sonra servisi yeniden başlatın. Bu sürüm en eski beta.2.3 servisine ulaşır; daha eskisini güncellemeden önce kendi sürümüyle durdurun. Defterin v79 sürümünde işçinin hata kodu gönderim kaydının bitiş bölümüne yazılabilir. Eski program bu defteri `ATTEMPT_STORE_VERSION` hatasıyla reddeder. Geri dönmek için geçiş öncesi defter yedeğini yükleyin. Bu işlem geçişten sonraki kayıtları kaybettirir. Çalışmayı sürdürmeden önce dış sistemlerdeki etkileri uzlaştırın.
- **Önceki iş ve eski sürüme dönüş.** Servis, planlama öncesinde komut kimliklerini kaydeder. Kesin ret yalnızca ilgili kimliği kaldırır. Tur kapandığında veya servis yeniden başladığında kalan kimlikler `workIntent` içinde korunur. Yeni servis v1 ve v2 kayıtlarını okur. v34 ve öncesi, kapanmış turlarda da `AGENT_TURN_CORRUPT` bildirebilir. Yükseltmeden önce defteri yedekleyin. Geri dönmeden önce güncel servisle yarım turları kapatın ve karttaki komutla her işi ve hedef sistemdeki etkisini kontrol edin. Eski yedeği geri yüklerseniz sonraki kayıtları kaybedersiniz. Araç çağrısı sayısının sıfır olması işin başlamadığını kanıtlamaz. Önceki iş uyarısı [onay kurallarına](policy-and-ai.tr.md) bağlıdır. Planlayıcı yalnızca kayıtlı ve boş olmayan istek özetlerinin birebir eşitliğini kullanır. Maskeleme veya kısaltma farklı istekleri aynı gösterebilir. Özetsiz doğrudan önerilerde tekrar saptanamaz. Kartta gizlenen veya sığmayan kimlikler görülmüş sayılmaz. Makbuz gelince veya ret kesinleşince belirsizlik kalkar. Diğer riskler ayrı değerlendirilir. Aynı işi yeniden başlatmak istemiyorsanız ikinci öneriyi reddedin.
- **Bir sürüm geri dönüldüğünde terminal oturumları (267).** Bu sürüm her terminal konuşmasını oturum dosyası biçimi v2 ile
  kaydeder. Önceki sürüm bu oturumları `/resume` içinde listelemez ve silmez; yalnız güncellemeden önce kaydedilen oturumları
  listeler. Güncellemeden sonra yeniden açılıp kaydedilen eski bir konuşma da v2 olarak kaydedilir ve önceki sürümde artık
  görünmez. *Geçici çözüm:* bu konuşmaları sürdürmek için güncel sürümü kullanın.
- **Uzun araç döngüsünde açık istek (267, 305).** Özet güncel isteğinizin yerini alacaksa deckent, yazdığınız
  satırı ve `@file` ekini özetin hemen ardından değiştirmeden bir kez modele verir. Hizmet, dosya ekini
  art arda yazılan yanıtsız satırlardan ayıramadığı için bu iletileri birlikte tutar. Yalnızca bu satırlar
  varsa özetlenecek başka içerik yoktur. İstek hâlâ modelin bağlam penceresine sığmıyorsa `/clear` ile yeni
  bir konuşma açıp daha küçük parçalar gönderin.
- **Defter v81 geçişi.** Servis önceki işleri dizine eklemeden önce defteri yedekler. Yedek ve dizinler için zaman ve disk alanı ayırın. İstemcileri servisle birlikte güncelleyin. Eski kartlar önceki işleri görülmüş saymaz. Eski sohbetlerle bağlantı, kayıtlı araç çağrısına bağlıdır. Eski servis, bağlantı koptuğunda turu normal bitmiş olarak kaydetmiş olabilir. Yükseltme sırasında bu kayıttan yanıtın iletilip iletilmediği anlaşılamaz. Kabul bildirimini görmediğiniz siparişi yeniden istemeden önce kontrol edin. Çağrı ve niyet kaydı yoksa siparişi yinelemeden önce hedef sistemde kontrol edin. Geri dönmek için servisi durdurup geçiş öncesi yedeği yükleyin. Yeni kayıtlar kaybolacağından önce sonraki işlerin hedef sistemdeki sonuçlarını kontrol edin.
- **Defter v80 geçişi.** Hizmet bağlantı kabul etmeden önce eski defterin yedeğini `VACUUM INTO` ile alır. Geçiş tek işlemde her çalışmayı bir kez doğrular, okunamayanları işaretler ve kapsama göre liste dizinini oluşturur. Yedek, işlem günlüğü ve büyüyen defter için zaman ve disk alanı ayırın. Çelişen şema geçişi durdurur. Geri dönmek için hizmeti durdurun ve geçiş öncesi yedeği yükleyin. Sonraki yazmalar kaybolur. Yeniden başlatmadan önce dış etkileri uzlaştırın.
- **Doğrulanamayan iptal.** Yanıt kaybolur ve işin ayrıntıları sınıra takılırsa Masaüstü yalnız iptal durumunu ve sürümü ister. İsteğin kaydedilmesi işçilerin durduğunu kanıtlamaz. Servis bu bilgiyi veremezse aynı komutu koruyup yeniden kontrol edin. Önceki v34 servisleri özet isteğini reddeder. Eski Masaüstü sürümleri `ATTEMPT_STORE_OUTCOME_UNKNOWN` için ret gösterebilir. Komutu tekrarlamadan önce kaydı doğrulayın.
- **Yükseltme öncesinden kalan bekletilen işler.** Operatörün beklettiği ve işçisi bu sürüme yükseltmeden önce bitmiş bir iş, sürdürülene, iptal edilene ya da bekletme süresi dolana kadar havuzdaki yerini tutabilir. Operatörün yükseltmeden sonra beklettiği iş ise işçisinin bittiği doğrulanınca ve çözülmemiş etki kalmayınca yerini kendiliğinden bırakır.
- **Terminal ve servis sürümleri.** Terminal eski bir servis bulduğunda protokol uyuşmazlığını bildirir. Servisi kurulu derlemeyle başlatmak için `/service-restart` kullanın. Servis daha yeniyse aynı derlemeye ait Terminal'i açın. Geçmişteki bağlantı satırı, yazıldığı andaki servisi gösterir. Güncel örnek kimliğini `/status` ile okuyun.
- **Bozuk iş kaydı.** Kaydı bozulan iş `/runs`, `deckent run list` ve `deckent doctor` çıktısında adıyla gösterilir; öbür işler okunabilir. Sorun giderilene kadar o işçi havuzunda kullanılan yerler sayılamaz: iş görünümlerinde havuz sayıları yer almaz, `deckent pool status` `RUN_STORE_CORRUPT` bildirir ve o havuzda yeni iş reddedilir. Tek bir kaydı onarmanın yolu yoktur; bozulmadan önceki bir kurtarma seti kaydı geri getirir, sonrasında kaydedilenleri siler. `/watch` ve seçim listeleri bozuk işi göstermez.
- **Boştaki servis ve terminal.** Açık iş yokken servis ve açık terminal, ayarlı her aralıkta değil 5 saniyede bir iş arar; 5 saniyeden uzun ayarlanmış bir aralık olduğu gibi kalır. İstekler hemen yanıtlanır; kayıt defteri, yapılandırma ya da politika değişikliği eskisi gibi ayarlı aralıkta fark edilir. İzin ve politika her başlatmada ve teslimde yeniden okunur. Sessiz bir terminal, erişiminin geri alındığını en geç 5 saniyede (aralığı daha uzun ayarlıysa o aralıkta) bildirir; bu sürede yeni bir şey göstermez. Yalnız bekleyen de olsa her açık iş, ayarlı aralıkları korur; iptal edilip işçisinin bittiği kanıtlanan ve yalnız kararınızı bekleyen iş bunun dışındadır.
- **Kapsama göre çalışma listeleri (v34).** Masaüstü, MCP kanalı ve kanal belirtmeyen yerel istemciler kendi izinleriyle `listRuns` çağırabilir. Envantere erişim reddedilirse kapsam da reddedilir. Toplam seçilen kapsamda listelenebilen çalışmaları içerir. Onay kartları ayrıca sayılır.
  - `RUNTIME_SERVICE_BUSY` veya `ATTEMPT_STORE_BUSY` yanıtında Masaüstü son başarılı sayfayı, sayacı ve okuma saatini yalnızca aynı liste ve sayfa için korur. Önceki sonuç yoksa sayı bilinmez. Bu iki yanıttan sonra gelen ilk değişiklik olayı ilgili liste için yeni bir okuma ister. Okuma sırasında gelen olaylar liste başına en çok bir ek okumayı sıraya alır. Yoğunluk yanıtı kendiliğinden yeni okuma başlatmaz. Pencere ve sayfa görünür durumdayken sayfada açık veya durumu bilinmeyen bir iş varsa ya da son okuma yoğunluğa takıldıysa canlılık sinyali sayfayı yeniler.
  - Politika bir çalışmanın ayrıntılarını okumayı yasaklarsa (`POLICY_DENIED`) veya bu okuma için desteklenmeyen bir onay isterse (`POLICY_APPROVAL_UNSUPPORTED`) Masaüstü, Dikkat ve Çalışmalar görünümlerindeki çalışma sayfalarını ve sayaçlarını temizler. Bekleyen isteğin reddi bağlantı kesikken veya aynı projeye ve kapsama yeniden bağlandıktan sonra ulaşsa da bu kural geçerlidir. Başka bir projeden veya kapsamdan gelen ret açık görünümü etkilemez.
  - Bağlantı varken her etkin liste ilk sayfasını yeniden ister. Servis meşgul kalsa bile yeni sayfa başarıyla okunana kadar sayı bilinmez. Her liste kendi yeni sayfasında izin verilen çalışmaları gösterir. Masaüstünün ret yanıtını aldıktan sonra aynı proje ve kapsamda o çalışma için gönderdiği ayrıntı isteği başarılı olunca çalışma aramada, sohbetteki çalışma satırında ve açık ayrıntı görünümünde yeniden görünür. Yenileme daha önce başlamış olsa da bu kural geçerlidir. Abonelik özeti, akışın sürmesi, başarısız bir istek veya önceki bir isteğin geç gelen yanıtı bu erişimi geri getirmez.
  - Servis bir listeye erişimi reddederse Masaüstü o listeyi temizler. Listeyi baştan yenileyene veya hedefi değiştirene kadar değişiklik olayları o sayfayı yenilemez. Abonelik koparsa veya proje, kapsam ya da servis değişirse iki çalışma listesi de temizlenir.
  - `workers` gözlenen gönderim aralığını bildirir. Aralık tam olsa bile işçinin canlılık sinyali eksik olabilir. `truncated` veya `unavailable` durumunda işçi kanıtı eksik kalabilir. İşçi veya havuz bekleyişi hakkındaki belirsizlik tek başına çalışmayı Dikkat listesine eklemez. Çözülmemiş etki gibi bağımsız kanıtlar sayılır.
  - `unreadable` bozuk aday kayıtlarını türüne göre sayar. Her bozuk bağlı gönderim ayrı sayılır, ilgili çalışma bir kez dışarıda bırakılır. Bozuk çalışma da listeden çıkarılır. Mührü doğrulanamayan görev onayı sayılıp atlanır, bekleme olarak gösterilmez. Eksik gözlem, dikkat gerektiren bir işi gizleyebilir.
  - İmleci eksiksiz geri gönderin. Her sayfa ilk istekteki kayıt aralığını küçük işlemlerle bir kez tarar. Sonlanan çalışma bölüm değiştirebilir. Son gösterilen çalışma dahil, daha önce gösterilen kimlikler yinelenmez. Yeni çalışmalar yenilemede görünür. Liste canlıdır. Bir çalışma siz görmeden Dikkat listesinden çıkabilir, sayılar değişebilir ve daha önce gördüğünüz durum güncelliğini yitirebilir.
  - `RUN_LIST_CURSOR_STALE` gelirse ilk sayfadan başlayın. Dizin taramasında seçilen sonlanmış bir çalışma tam doğrulamadan geçemezse ve başka kayıtlar beklerken sayfa istenen boyuta ulaşamazsa ilk istekte bile bu hata dönebilir. Son sayfa istenenden kısa olabilir.
  - Devam sayfası istenirken servisin gösterilen kimlikler için tuttuğu sınırlı geçmişten kayıt silinmesi ya da defterin, okunabilen çalışmaların veya onaylara erişimin değişmesi `RUN_LIST_CURSOR_STALE` hatasına yol açabilir. İmleç değiştirilmişse, servis yeniden başlamışsa ya da imlecin dayandığı kayıt yoksa veya bu kayda erişilemiyorsa `RUN_LIST_CURSOR_INVALID` döner.
  - Her sayfa görünür dizin kayıtlarını sayar. Hizmet, sayfadaki kayıtları ve canlı durumun ya da gönderim bütünlüğünün gerektirdiği kayıtları yeniden tam doğrular. İstekler arasında çalışma kayıtlarını önbellekte tutmaz. İmleç geçmişi süreç başına en çok 262.144 gösterilmiş kimlik tutar.
  - Saptanan hasar `unreadable` içinde sayılır. SQLite tetikleyicilerini atlayan fiziksel hasar, sayfa dışındaki kayıt okunana kadar fark edilmeyebilir. Liste dosya bütünlüğünü denetlemez. Çok sayıda bağlı deneme, canlı bekleme veya eşzamanlı uzlaştırma hizmet süresini hâlâ aşabilir.

- **İşlem incelemesi.** Masaüstü yalnızca durumu ve maskelenmiş kanıtı gösterir. `wireKey`, `targetBinding` veya `producer` bilgisi eksik eski kayıtlar doğrulanamaz. Deftere erişilememesi, yan dosya çiftinin eksik olması veya kanıtın defter başına 16 MiB sınırını (`LEDGER_INSPECTION_LIMITS.maxOperationEvidenceBytes`) aşması da incelemeyi engeller. SQLite, paylaşımlı bellek dizininin 100–127 konumlarındaki okuyucu işaretlerini ve kilitleri güncelleyebilir. Defter, WAL çerçeveleri, anahtarlar ve dizin girdileri değişmez.
  - İşlemi bir işçi denemesi ürettiyse inceleme, çalışmanın tüm kaydını ve denemenin başlatma kaydını denetler. İnceleme sırasında aynı çalışmanın başka bir görevi değişirse okuma reddedilebilir. Çalışma durulunca görünümü yenileyin.
  - SQLite `delete` kipinde eşzamanlı yazma sırasında `-journal` dosyası görünebilir. Okuyucu bu dosyayı gördüğü sürece incelemeyi reddeder.
  - Servisin açık tutmadığı bir defterde büyük bir işlem geri alınmadan önce WAL günlüğüne çerçeveler yazılabilir. Ardından daha kısa bir işlem kaydedildiğinde farklı nesil işaretleri taşıyan eski çerçeveler kalabilir. Okuyucu bunları bozulmadan ayırt edemezse SQLite kaydı kurtarabilse bile incelemeyi reddeder.

- **Sohbetten kart açma.** Etkileşimli terminal ve servis aynı derlemeyi bildiriyorsa ve politika izin veriyorsa yardımcı tek bir görünüm açılmasını isteyebilir. “Onay kartını açar mısın?”, “ilk kartı aç”, “tamam, onayla” veya “sonucu teslim et” yazabilirsiniz. Açma teklifinin hemen ardından “evet”, “evet aç”, “aç” ve “olur” da geçerlidir. “Bekleyen onay var mı?” veya “açma” kart açmaz. Birden çok eşleşme varsa güncel listeden siz seçersiniz. Açılamayan işlerin sayısı gösterilir. Yazdığınız kimlik açılamıyorsa yerine başka iş açılmaz. Yanıt kesilirse, birden fazla istek gelirse veya kontrol başarısız olursa kart kapalı kalır ve nedeni gösterilir. İlk teslim görünümü salt okunurdur. Bu görünümde onay ve teslim için ayrıca tuşa basmanız gerekir. Eski veya derlemesi doğrulanamayan bir serviste `/approvals` ya da `/deliver` kullanın.
- **Cümleyle teslim.** Boştaki terminalde “tüm işleri teslim al”, “bitenleri teslim al” veya “aabdd22a işini teslim al” yazın. Yardımcı teslimi istediğinde servis o anda görünen hazır yamaları kayıtlı hedefe sırayla teslim eder. Hassas değişiklikler tek kartta gösterilir. Listenin sonuna gelince `y` ile gösterilen tüm yamaları yayımlayıp dala alın veya `n` ile tümünü reddedin. Dosyaları, satır sayılarını, işçi raporlarını ve doğrulama durumunu görmek için `d` tuşuna basın veya aynı sohbete “detaylandır” yazın. Ayrıntıdan Esc ile karta dönün. Yama, hedef veya neden değişirse yeniden onay gerekir. Tek tek seçmek veya kapsam dışı iş türlerini incelemek için `/deliver` kullanın. `/deliver` ve `deckent task deliver` içinde, teslim başlamadan verilen `n` yanıtı, bilet olmasa da gösterilen yama ve hedef için kalıcı rettir. Yeniden denemede kartta gösterilen bilet esas alınır. Teslim başladıysa kart ret kaydetmeden teslimin hangi aşamada olduğunu veya sonucunu gösterir. Hayır kaydı doğrulanamazsa teslim sözü vermeden önce kartı yeniden açın. Ret kaydedildiğinde, biletin süresi dolsa veya servis yeniden başlasa bile sonraki teslim sözleri karttaki her yamayı aynı hedef için atlar. Teslim etmek için işi `/deliver` içinde tek başına seçip evet deyin. Esc veya kartın süresinin dolması soruyu yanıtsız bırakır. Yalnızca partiyi belirten eski retler o sırada açık olan başka işleri de durdurabilir.
  Kuyruğun açtığı denetim işleri ve hiçbir dosyayı değiştirmeyen yamalar teslim sözüne ve bekleyen işler listesine girmez. Önceden oluşan boş commitler Git geçmişinde kalır.
  Kabul edilmiş sıradan işler kartla aynı denetimlerden geçer. Ek sistem denetimi ayarlı olmasa da teslim edilebilir. Birleştirilmiş bir yamanın kartsız teslimi için sistem denetimi ayarlı olmalıdır. İşçinin doğrulayamadığı bir kontrolü (`worker-check-unknown`) sözünüzle kabul etmek için sistem denetimi ayarlı olmalıdır. Bu denetim geçmeden teslim yapılmaz. Başarısız veya çalıştırılmamış kontrolü sözünüzle geçemezsiniz.
  Onay her bilet için tek kullanımlıktır. Servis yeniden başlasa da en fazla 24 saat sürer. Daha kısa bir iş izni süresi ayarlıysa o geçerlidir. Teslim başlamadan önce işi durdurmak, kapatmak, kenara koymak veya reddetmek onayı keser. Aynı sözü tekrarlamak süresini uzatmaz.
  Sırada beklerken sözün süresi işler. Sıradaki işin bilet süresi (`targetQueue.ttlMs`, 10 dakika) ve denetim süresi (`targetQueue.verificationTimeoutMs`, 5 dakika) kendi denetimi başlayınca işler. Servis düzenli kontrol ediyorsa 13 dakikalık bir denetim varsayılan süreyi aşar. Her iki süreyi 15 dakika yaparsanız 13'er dakikalık dört denetim tek sözle sırayla tamamlanabilir. Süre dolarsa kabul geçerlidir. Hayır demediğiniz yama için sözü tekrarlayarak yeni bilet alabilirsiniz.
  Yeni satırda harfleri ok tuşları ve geri silmeyle düzeltebilirsiniz. Yapıştırma, geçmişten çağırma ve sıraya alınmış girdi onay sayılmaz. Terminal hızlı tuşları birleştirirse söz tanınmayabilir. Kesintiden sonra önce kuyruğu kontrol edin. Eski sohbeti yinelemek teslim başlatmaz. Terminal açılışta yeni sonuçları bir kez özetler. Geçmiş kapalıysa veya kaydedilemiyorsa yeniden açılışta özet yinelenebilir.
  Aynı işletim sistemi hesabındaki bir program tek tek tuş göndererek veya kendi sanal terminalinden (PTY) servis soketiyle doğrudan konuşarak sizin gibi görünebilir. Terminal tanıklığı bu programı kişiden ayıramaz.
  **Eski sürüme dönüş.** Her teslim sözü, sözle kabul ve teslim kartındaki her hayır yanıtı sürüm 6 denetim kaydı oluşturur. Bunu tanımayan eski sürüm kayıt zincirini doğrulayamaz. Eski sürümü bu defterle çalıştırmayın. Dönüş için yükseltme öncesi yedek gerekir. Yedekten sonraki karar ve teslimler o yedekte bulunmaz. Hedefteki değişiklikleri ayrıca kontrol edin.
- **`/deliver` listesi.** Önce yanıtınızı ya da sıradaki adımınızı bekleyenleri (durmuş bilet dahil), sonra en yeni 5 sonucu gösterir. Kalanlar, teslim edilip henüz hiçbir dala alınmayanlar ve kenara koyduklarınız dahil, "Eskiler ve kenara konanlar" adlı sayılı tek satırdadır; Enter açar. O satırdan hiçbir şey kendiliğinden çıkmaz: sonucu teslim edin ya da tek tek kenara koyun. Liste açıldığı andaki izinleri kullanır; her kart izinleri ve güncel kaynağı yeniden denetler.
- **İşçi gözlemleri.** Gözlem eksik veya bozuksa ya da deneme sayısı işçi gözlem sınırını aşıyorsa çalışma gözlem eki olmadan okunabilir. İptal iletim sınırını aşan kayıtlarda iletim durumu bilinmiyor kalır. Mühür reddi bekletilen çalışmaya kaydedilebilir. Tek bir denemeye ait ayrı mühür reddi sinyali yoktur.
- **GPT-6.3 Astra rol güncellemesi (model-roles-2026-12-18).** Önceden etkinleştirilmiş Astra artık Brain, kurtarma kararı ve hafıza değerlendirmesi için de uygundur. `openai-api` kanalında çağrılabilir iki aday `gpt-6.1-sol` ve `gpt-6.3-astra` ise kurtarma ve hafıza değerlendirmesi artık Astra’yı önce seçer. Onay, ücretlendirme önceliği ve değerlendiricinin bağımsızlığı kuralları sürer. Yalnız Astra etkinse daha önce insana devredilen kurtarma kararı için artık ücretli çağrı yapılabilir. Güncellemeden önce `codex-cli-subscription`, `openai-api` veya `openrouter-api` kanalında Astra satırını değiştiren `model_roles` ayarlarınızı inceleyin. Satırın ilk sürümünü hedefleyen ayar reddedilir (`MODEL_ROLE_OVERRIDE_DENIED`). Kısıtlamayı korumak için rolleri gözden geçirin, `override.previousVersion` değerini 2 ve yeni satırın sürümünü 3 yapın.

- **İşçi onayının süresi dolduğunda (beta.2.3).** İşçinin durduğu ve çağrının çalışmadığı doğrulanırsa aynı işte `run resume` ile yeni deneme isteyin. Kişi kartı yalnız bu denemeye izin verir. Kapasite beklerken izin süresi dolabilir. Önceki denemenin çalışma klasörü içindeki yazılar, sonucu belirsiz olsa bile yeniden başlatmayı durdurmaz. Yeni deneme Run tabanından kendi çalışma klasörüyle başlar; önceki denemenin yarım değişiklikleri taşınmaz. Kapının gördüğü kesinleşmiş veya sonucu belirsiz dış etkiler yeniden başlatmayı engeller. Belirsiz sonucu önce uzlaştırın. İşlem gerçekleştiyse sonucu inceleyin, işi kapatın ve yalnız kalan işi isteyin. Eski komut yeniden oynatılmaz. İşçi farklı bir araç seçebilir. Yeni denemenin değişiklikleri için ayrı araç onayı gerekir. Kurulu pakette bu yolun sınanması için yetkili başlangıç durumu üreticisi bekleniyor.

- **İşçi çıkış kanıtı.** Çıkışı yalnız gözlemci kaydettiyse iş özeti ve izleyici, işçinin kesilme ve onay bilgileri için son tarihi gösterir. Varsayılan bekleme süresi 120 saniyedir (`runRuntime.exitEvidenceTimeoutMs`). Eski kayıtlarda süre ilk yetkili kontrolde başlar. Yürütücü çağrısı takılsa bile hizmet döngüsü, depolama ve yetki denetimleri çalışıyorsa hizmet süreyi denetler. Süre dolduğunda bilgiler hâlâ eksikse ilk yetkili kontrolde görev uzlaştırma bekler ve havuzdaki tamamlanmamış iş yeri boşalır. Takılan çağrı yürütme yerini tutar ve hizmetin kapanmasını geciktirebilir.
  Kişinin karar süresi dolmadan tam çıktı ve onay süresinin dolduğunu gösteren doğrulanabilir kanıt gelirse aynı deneme için `deckent task evaluate` kullanın. Görev önceki son tarih korunarak onay beklemeye döner. Bu işlem onay vermez ve işçiyi yeniden başlatmaz. Kayıtlı etkileri hedef sistemle karşılaştırın ve varsa farkları uzlaştırın. Yeniden çalıştırmayın. Hizmet yeniden başladığında kısmi çıktı kurtarılabilir ancak eksik çıkış bilgileri yeniden oluşturulamaz. Eski bir ilerletme hatası kaydedilmiş onay beklemesini örtüyorsa tüm görevleri kontrol edin ve süre dolmadan `run inspect` çıktısında gösterilen yetkili `run resume` komutunu kullanın. Bu işlem onayı yenilemez.
  Ret, süre aşımı veya operatörün kapatması sonrasında, işçi geç ayrıntı yazsa bile kapalı görevin dış uzlaştırma uyarısı görünür kalır. Deckent henüz kapalı göreve uzlaştırma makbuzu ekleyemediği için bu iş uzlaştırılmış olarak gösterilmemelidir.
  Servis işi beklemeye alamıyorsa veya otomatik başlangıç kaydı yoksa servis günlüğüne bakın. Bir görevin çıkışı hâlâ uzlaştırma bekliyorsa günlük işi yeniden çalıştırmamanız için uyarır. Servis işin durumunu doğrulayamıyorsa işlem yapmadan önce yetkili bir kişi `deckent run inspect --scope <kapsam> --id <iş>` ile işi incelemelidir. Aynı kural, sonraki adımı işi tekrarlamak olan diğer hatalar için de geçerlidir: isteği yeniden çalıştırmak ya da yeni bir iş başlatmak gibi (örneğin `deckent task integration-check` üzerinden `WORK_TARGET_CHANGED` ya da işçi başlatma reddi). O işin bir görevi hâlâ çıkış uzlaştırması bekliyorsa ileti bunun yerine uzlaştırmayı söyler. İş okunamıyorsa önce `deckent run inspect` komutunu gösterir. Teslim kuyruğu biletleri de `deckent task integration-queue-inspect`, `integration-queue-list` ve `integration-queue-confirm` çıktısında aynı kurala uyar: biletin işindeki bir görev hâlâ çıkış uzlaştırması bekliyorsa biletin sonraki adımı yeni deneme yerine uzlaştırmayı söyler; iş okunamıyorsa önce `deckent run inspect` komutunu gösterir. Her iki durumda da sınırlı yeniden denemesini hâlâ servisin yürüttüğü bir çakışmada bilet servisin adımını korur ve çakışmayı yeni deneme gerektiğini söylemeden bildirir; gerekçesi yeni aday ya da yama istemeden yalnız teslim tabanının değiştiğini ve merge denenmediğini söyler. Onaylanmış bir teslimin etkisi hâlâ uzlaştırılırken de gerekçe aynıdır; adım uzlaştırıcıda kalır.

- **Yeniden başlatma kapısı.** Kapı kaynak denemenin kaydettiği etkileri okur. İşçinin dosya, kabuk ve korumalı alan yazıları denemeye bağlıdır. Klasöre bağı kanıtlanamayan her satır dış etki sayılır. Teslim, entegrasyon, kuyruk, dış araç ve ağ etkileri bugün üretici olarak aktör kimliğiyle (`principal`) kaydedilir ve kapıya görünmez. Yerleşik işçinin araç setinde MCP ve `fetch` yoktur.

- **İşçi kabuğu ve yeniden başlatma.** Zorlayıcı korumalı alanı olmayan bir makinede (`host` ortamı ya da Landlock ABI 6 altı gibi `degraded` korumalı alan) salt okuma dahil her kabuk çağrısı dış etki sayılır ve yeniden başlatmayı engeller. Güncellemeden önce `host-shell:` hedefine bağlanan işçi kabuk niyetleri de dış etki sayılır. Bu niyetleri sürdürme girişimi `EFFECT_TARGET_CHANGED` hatasıyla durur.

- **İşçi yazma işlemleri ve kurtarma (beta.2.3).** Yeni yazma işlemlerinde işçinin hangi denemede işlem yaptığı kaydedilir. Deneme kaybolursa kurtarma süreci o denemenin etkilerini denetler ve devam etmek için kişi kararı ister. Sonucu belirsiz yazma işlemleri o denemeden hafıza çıkarılmasını ve hafıza değerlendirmesini engeller. Güncellemeden önce üreticisi aktör kimliği (`principal`) olarak kaydedilmiş açık işçi niyetlerini yeniden denemeden önce uzlaştırın. Kurtarma süreci bu kayıtları denemeyle otomatik olarak eşleştiremez.

- **Süreçler arası teslim (248).** Aynı aktör, aynı kimlik ve aynı girdilerle teslim komutunu yinelemek mevcut makbuzu veya uzlaştırma yolunu kullanır. Ayrı kabuklarda ya da kimlik kaybolduktan sonraki yeni çağrıda ortak tekilleştirme garantisi yoktur. Teslim kuyruğunda durum farklıdır: aynı kişinin aynı parça, deneme ve hedef için tek açık bileti olur. Yeni terminal ve `deckent task deliver` o bilete döner. Bu sürümden önce kalmış ikinci bilet, etkisi başlamadıysa ve arkasında onun üzerine hazırlanmış bilet yoksa kuyruktan çıkarılır. Otomatik yeniden denemenin bileti bu yolla hiç çıkarılmaz: servis kendi biletini oluşturmadan yeni iş için elle bilet açtıysanız ikisi de açık kalır. Birini teslim edin, ötekine hayır deyin. O sırada açık kalmış eski sürüm bir terminal iki biletin birleştiği anda `RUNTIME_SERVICE_TRANSPORT` gösterebilir; `/deliver` var olan bileti açar. Sonuç belirsizse aday ve teslim kimliklerini saklayın. Yeni teslimden önce uzlaştırın. Uygun görevin hazır adayı, teslim başlamadan önce `/deliver` içinde açılabilir. Kayıtta sürdüğü görülen teslim, ilk komut kimlikleriyle uzlaştırılmalıdır. Yeniden açınca `/deliver` içinde **teslim sonucu belirsiz** yazan görevi seçip **r** tuşuna basın. Ayrı bir terminalde `deckent task deliver --run <id> --task <id>` komutunu çalıştırıp ilk teslimi kontrol etmek için **y** tuşuna basabilirsiniz. Deckent özgün komutu yerel kayıttan alır, işlemi yapan kimliği ve hedefi denetler. Yarım kalan referans tesliminin kaydını yalnızca aynı referans kayıtlı commit’i gösteriyorsa kapatır. İki kontrol de yeniden teslim yapmaz. **n** yanıtıyla kayıt açık kalır. Daha sonra kontrol etmek için gösterilen komutu tekrar çalıştırın ve yalnızca ilk teslimi kontrol eden kartta **y** tuşuna basın. Referans ve commit görünmese bile başka bir terminal yayını sürdürüyor olabilir. Yayın kilidi başka bir süreçteyse veya kilit doğrulanamıyorsa sonuç belirsiz kalır ve **d** sunulmaz. Kaydı açık bırakın ve ilk teslim tamamlandığında veya süreç sonlandığında yeniden kontrol edin. Özel kilit dosyalarını silmeyin. Kontrolden önce bu kilidi kullanmayan eski Deckent sürümlerinin süreçlerini kapatın. Deckent yalnızca kilidi alıp kayıtlı depoda hem referansın hem de beklenen commit nesnesinin bulunmadığını doğruladığında **yayın hiç başlamadı** bilgisini gösterir. `/deliver` içinde **r**, ardından **d** ile tutmayı kaldırıp ilk adayı inceleyin. Yalnızca bu önizlemede **y** ile yayına onay verirsiniz. Deckent aynı makbuzu, komut kimliklerini ve yalnızca bir kez oluşturulabilen referansı kullanır. Önizlemeyi kapatırsanız kayıt açık kalır. Bu kontrol deponun korunduğunu varsayar. Birisi referansı silip commit nesnesini de temizlediyse veya aynı yola başka bir depo koyduysa onay vermeden önce depo geçmişini inceleyin. Depoya erişilemiyorsa, referans farklıysa veya referans yokken commit nesnesi duruyorsa sonuç belirsiz kalır. Hedef biliniyor ancak yayın belirsizse kart yerel kayıttaki beklenen commit’i, Run özetini açan komutu ve çalıştırılacak `git -C <depo> rev-parse --verify <referans>` komutunu gösterir. Çıktıyı beklenen commit’in tam kimliğiyle karşılaştırın. Referans yoksa veya sonuç farklıysa kaydı açık bırakın ve yeniden teslim yapmayın. Eşleştiğinde **r** ile veya yukarıdaki komut satırı adımıyla tekrar kontrol edin. Kayıt eksikse durun ve ilk komutun girdilerini bulun. Kuyruk biçimindeki teslim kimliği, bilet aramaya yönlendirir. Yeni kişisel teslimlerde `integration-deliver --command-id` değeri `queue-delivery-` önekiyle başlamamalıdır. Bu önekle yapılmış eski bir kişisel teslim için özgün komutu aynı aktör, kapsam, deneme, aday kimliği ve teslim kimliğiyle yineleyin. Komut satırı mevcut makbuzu döndürür veya yayın doğrulanabiliyorsa teslim kaydını kapatır. Sonuç hâlâ belirsizse durun ve iki özgün kimliği de koruyun. Aynı işte teslim edilebilir başka görevler varsa, kayıtta teslimi süren görevi `--task <id>` ile seçin. Aday veya teslim kimliği maskeli ya da eksikse durun ve ilk komutun girdilerini bulun. Maskeyi komuta kopyalamayın. Kuyruk tesliminde bileti `deckent queue` veya `inspect_delivery_queue` ile inceleyin. Teslimi kuyruk hizmeti uzlaştırır.

- **Tek Codex girişinde eşzamanlı çalışma.** Aynı kurulum durum dizinini paylaşan proje defterlerinde tek giriş varsayılan olarak toplam sekiz işçi çalıştırabilir. Daha düşük havuz, Run ve hizmet sınırları geçerlidir. Girişe özel sınır ayarlama komutu yoktur. Claude seri çalışır. Sohbet, planlama, Brain ve giriş değişimi girişi tek başına kullanır. Brain sırada öncelikli değildir. Her iki bağlantıda da sohbet, meşgul girişin boşalmasını en çok 30 saniye bekler. Esc ile beklemeyi iptal edebilirsiniz. Süre dolarsa sohbet `HEADLESS_LOGIN_BUSY` hatasıyla birazdan yeniden denemenizi ister. Süreçler dosya kilitleri ve özel yer ve bekleme kayıtlarıyla eşgüdüm sağlar. Gönüllü girişte süren işler bitene veya siz iptal edene kadar yeni işçiler başlamaz. Kurulum durum kökü dışındaki giriş dizininde her kök için tek işçi çalışabilir. Aynı `--config-dir` kullanılsa bile ayrı kökler ve makineler birbirini kilitlemez. Linux’ta yer sayımı geçerli süreç ad alanından görünen çekirdek kilit tablosunu kullanır. Başlatmada dosya kilitleri alınır. `/proc/locks` okunamadığında işçiler sırayla çalışır ve etkin işçi sayısı eksik görünebilir. `/proc/locks` dosyasının okunamaması tek başına model çağrısını engellemez. Deckent kilit dizinini veya içindeki kayıtları doğrulayamazsa çağrıyı reddeder. İşçi sürecinin sonlandığı doğrulanamazsa Deckent kendi süreci kapanana kadar giriş yerini tutar. İşçiler görünümü, tutulan çekirdek kilidini gözlemleyebildiğinde nedeni gösterir.
- **İlk işçi denetimleri.** Her işçi hazırlık kilidini aynı çağrı içinde en fazla komut satırı aracının ön denetim süresi kadar bekler ve gözlemi yeniden okur. Kilit hâlâ meşgulse ve kullanılabilir gözlem yoksa çalışma duraklar.
- **İlk korumalı doğrulama (F08).** Deckent’in başarılı doğrulamayı kaydedebilmesi için bir işçinin görevini tamamlaması gerekir. Örneğin sekiz uygun Codex işçisinden ilki çalışırken diğer yedisinin yeri korunur. Bekleme süresi aşılmazsa çalışma duraklamaz ve diğer yedi işçi sonraki yürütme turunda başlayabilir. Sonraki çalışmalarda kapasite yeterliyse ve doğrulama hâlâ aynı hedefe aitse sekizi birlikte başlayabilir. Deckent kapsamı, model referansını, bağlantı kimliğini ve yürütme mührünü karşılaştırır. Mühür çalıştırılabilir dosyanın yolunu, komut satırı aracının sürümünü, bayrak ve profil özetlerini ve sahibinin kullanıcı kimliğini içerir.
- **Doğrulama beklemesi.** İşçinin süre sınırı, yer ayrılması, çalışmanın devam ettirilmesi ve hizmetin yeniden başlatılması olaylarından en sonuncusuyla başlar. Bakım turu, yer ayrılmış ancak henüz iş gönderilmemiş işçilerin süresini denetler ve süre dolunca çalışmayı duraklatır. İşçi başlatamaz. Yürütme niyeti kaydı yoksa doğrulama beklemesi çalışmayı hemen duraklatır. Nedeni görmek için `deckent run inspect` kullanın ve gösterildiğinde `deckent run resume` adımını izleyin. Deckent gönderilmiş işi yeniden göndermez. Kapasite beklemesi çalışmayı yine duraklatır. Kurulum ve `doctor` ilk işin kayıtlı türünü denetler. Başka bir iş sınıfı farklı bir etkin model gerektirebilir.
- Codex CLI yerel yenileme yazılarını kilit, koşullu kayıt ve yeniden yüklemeyle korur. Sunucunun eşzamanlı yenilemeye tepkisi belgelenmemiştir. Oturum veya yetki hatasında yeni işçiler, `deckent models login --connection codex` ile giriş doğrulanana kadar durur. Kota duruşunda mevcut kota kurtarma yolu geçerlidir. Başlamış çağrılar tamamlanabilir. Çekirdek kilidi bırakılmışsa kalan yer kaydı kurtarılır. Bu, dış etkinin sonucunu kanıtlamaz. Sonraki yetkili proje yazıcısı bekleyen giriş olaylarını sistem gözlemi olarak kendi denetim zincirine kaydeder. Diğer defterlere kopya gönderilmez. Denetim yazımı başarısız olursa olay sonraki yazıcıya kalır. Eski sürüm kalıcı paylaşımlı `.lock` işaretini meşgul sayabilir. Geri dönüşten önce işleri bitirin ve paylaşımlı girişlerde uyumlu sürümü koruyun. Codex F08 bayrak özeti `auth.lock` yalıtım ayarlarıyla değişti. Önceki doğrulama kanıtı yenilenmelidir.
- **`HOME` yolunda sembolik bağlantı.** Giriş kilidi işareti, sembolik bağlantıları reddeden sabitlenmiş bir dizin yolu üzerinden okunur. Kilit dizinine `HOME` yolundaki bir sembolik bağlantı üzerinden erişiliyorsa giriş kilidi alınamaz. Ev dizininizin gerçek yolunu kullanıp yeniden deneyin.
- **İşçi başlatılırken oturumun durması.** İşçi, yalıtılmış ortamı başlatmadan önce girişin kullanılabilirliğini denetler. Bu denetimden hemen sonra başka bir işçi aynı girişi durdurabilir. Komut satırı aracı hiç başlamamış olsa bile deneme beklemede yerine bilinmiyor olarak görünebilir. İşi yinelemeden önce denemeyi inceleyip uzlaştırın.

- **Git klasörünün izinleri (beta.2.1).** Başka hesapların yazabildiği Git dizinine teslim hâlâ reddedilir. Init, doctor ve ilk `/do`, teslimin kendi denetimiyle uyarır. Init ve reddedilen teslim, yalnız o dizinin grup/diğer hesap yazma iznini kaldırmak için kişi kartı sunar; yapay zekâ işaretli çağrı, `--json` veya `--yes` bu kartı cevaplayamaz. Klasör sabitlenir ve değişiklikten önce yeniden denetlenir. Ret, yolu güvenli biçimde gösterir. Yol olduğu gibi güvenle gösterilemiyorsa komut verilmez. Bu kök denetimi alt klasörlerin izinlerini incelemez; bilerek paylaşılan depolar bu onarımın dışındadır. Kurulu kabul için beta.2.1 yürüyüşü hâlâ gereklidir.

- **Claude abonelik sınırları ve ücretli ek kullanım.** Metin sohbeti, araç turu ve worker aynı kayıt sınıflamasını kullanır. Reddedilen plan sınırı, ücretli kullanım açıkça etkin değilse durur (`isUsingOverage` / `overageInUse` true veya reddedilen durumla birlikte kayıt verisinde izinli bir metin `overageStatus`). Bilinmeyen veya bozuk ek kullanım bilgisi devam izni vermez. Canlı bildirim geri çağırımı olan terminal metin ve araç yolları, varsayılan olarak yalnız olay geldiğinde bildirim teslim edildikten sonra devam eder; oturum ve kapsam başına bir kez gösterilir. Teslim, canlı terminal soketine başarılı yazmadır; kişinin okuduğunun kanıtı değildir. Düşen, atlanan, kapanan, taşan veya iptal edilen teslim sonraki bildirimi bastırmaz. Geri çağırım yoksa veya teslim başarısızsa sınırda durur. Planner, Brain, genel çağrılar ve işçi çağrıları CLI sınırı bildirdiğinde durur. Beta.2 işçi politikası ücretli devamı reddeder. deckent sağlayıcının ücret tutarını göremez. İki sohbet yolunu da durdurmak için `deckent config set models.headless.paidExtraUsage '"stop-at-limit"'`, varsayılana dönmek için `deckent config set models.headless.paidExtraUsage '"continue"'` kullanın. Bilinmeyen/eksik ana durum araç turunu açıkça durdurur; metin sohbetinde bilgi olarak kalır.
- **Konteyner worker kota durdurması.** Ücretli kullanım olmadan normal reddedilen sınır dahil, sınıra ulaşıldığında bootstrap CLI için sahip olduğu süreç grubunu öldürür ve boruların kapanmasını en çok bir saniye bekler. Bir alt süreç gruptan ayrılıp boruyu açık tutarsa bootstrap kendi boru uçlarını kapatır ve son kota çıkış kanıtını `capacity:quota-stop-incomplete` ile yazar; sonraki çıktı alınmaz. Gruptan kaçan süreç kota olayında durdurulmaz; mevcut konteyner durdurması onu son sürede durdurur. Önceden üretilen kısmi çıktı ve etkiler girişimin mevcut gözetiminde kalır.
- **beta.2 ücretli kullanım kaydı ve geri dönüş.** Ücretli ek kullanımla devam edip daha sonra hata, iptal veya zaman aşımıyla biten tur bildirimi gösterdi, ancak ücretli kullanım kaydı bırakmadı. Başarılı yanıtlar sınırlı durum/pencere/saat bilgisini mevcut açık native yanıt haritasında tutar; başarılı araç turları teslim edilen bildirimi mevcut tur notunda da tutar. beta.2, başarısız bitişler dahil plan-usage v2 gözlemlerini ve saklanmış işçi `cli.observation` satırlarını okuyabilir; plan-usage v1 yazar ve işçi gözlemi yazmaz. beta.2.1 de model çağrıları için plan-usage v1 yazar. beta.2.2'den itibaren yeni bir yerleşik eklenti veya ücretli ek kullanım gören Claude CLI model çağrısı (planlayıcı veya araçlı tur) bu bilgileri her bitişte plan-usage v2 olarak yazar: yanıt, ret, iptal, zaman aşımı veya hata; ücretli kullanım bildirimi teslim edilmemiş olsa da. Saklanan ücretli kullanım bilgisi, çağrının kendi CLI çıktısında hiçbir oturum adı taşımayan ya da çağrının ilk kabul edilen başlangıcının oturumunu (boş olmayan bir metin kimliği olarak) taşıyan ilk ücretli satırdır. Saklanan bilginin gösterilen bildirimden ayrıldığı yerler: planlayıcı çağrısında başlangıçtan önce gelen ücretli satır başlangıcı bekler (oturum adı taşımayan ilk satır ve adı verilen en çok dört oturumun ilk satırı tutulur); daha fazla adlı oturum beklediyse ve kabul edilen oturum bu dördün içinde değilse ilk satırı kanıtlanamaz, bu yüzden oturum adı taşımayan satır taşmadan önce gelmediyse bilgi saklanmaz; başlangıç reddedilir ya da hiç gelmezse bildirim gösterilmiş olabilir ama bilgi saklanmaz; yinelenen başlangıç yeni bir bilgiye dayanak olmaz ve önceden bağlanmış bilgiyi korur; başka bir oturum adı ya da metin olmayan bir oturum kimliği taşıyan ücretli satır hiç saklanmaz ve bildirimi çağrıyı ancak teslim edilirse sürdürür (alıcı yoksa ya da teslim başarısızsa çağrı eskisi gibi durur). Araçlı turda başlangıçtan önceki ücretli satır turu durdurur; aynı tur planlaması etkinken kabul edilen oturumu taşımayan satır bildirimden önce reddedilir; etkin planlama dışında başlangıçtan sonraki satırlar için yukarıdaki planlayıcı kuralları geçerlidir. Çağrının bilinen sır süzgecinin değiştireceği bir eklenti adı yalnız sayılır. İkisini de görmeyen çağrı v1 yazmayı sürdürür; Codex CLI çağrıları ikisini de bildirmez. beta.2.1 tek bir işçi üreticisi ekler: Claude çalıştırıcısında, CLI bu bilgileri bildirdiyse ve koşunun olay alıcısı varsa, normal ya da hatalı bitiş işçinin mühürlü günlüğünde en çok bir `cli.observation` olayı (yerleşik eklenti sayısı ve ilk ücretli ek kullanım bildirimi) üretir. Codex çalıştırıcısı hiç üretmez, CLI'si başlamadan iptal edilen işçi üretmez ve her bitişte kalıcı bir kayıt sözü verilmez. Makine çağrı sırasında, kayıt kesinleşmeden çökerse o çağrının eklenti veya ücretli kullanım bilgileri deckent kaydına girmez; ücret sağlayıcının faturasında görünür. `models.headless.paidExtraUsage`, eski sürümün sıkı config okuyucusunun kabul etmediği yeni bir config değeridir: eski sürüme dönmeden önce bu ayarı kaldırın. Sıkı politika preset'leri değişmedi. Model yanında yüzde ve Codex sınır sinyalleri kapsam dışıdır.
- **Kart tuşları (beta.2).** Seçim isteyen ve yazı alanı olmayan bir kartta yazılan metin cevap olmaz: metin yazıldıktan sonra gelen her harf ve rakam metindir, ardından gelen Enter hiçbir şey seçmez ve kart bunu söyler; bir ok tuşu ya da ikinci Enter seçenekleri geri getirir. İlk açılış kartları harfle cevap almaz ve yazıdan sonraki Enter'ı kendi cümlesiyle durdurur. Aynı kural, liste ya da sayı adımı olarak çizilse de bir şeyi onaylayan ya da uygulayan her adımda geçerlidir (`/config` katman ve sayı adımları, `/model` kapsam adımı, bütçe ve önbellek onayları); Shift+Enter, Ctrl+Enter ve Alt+Enter gibi, hiçbir zaman cevap sayılmaz. Süzgeci olan katalog ve komut listeleri onay adımı değildir: orada yazı süzgeçtir ve Enter süzülmüş listenin vurgulu satırını alır, bazı listelerde hemen (`/mode`, `/theme`, `/reasoning`, `/model` ve `/provider` satırları, `/mcp` eylemleri). beta.2.1’de, tur sırasında kuyruğa alınan komutun açtığı liste hiçbir tuşa basılmadan 0,3 sn geçmesini bekler; bu sıradaki her tuş, harfler ve Enter dahil, yok sayılır ve beklemeyi yeniden başlatır. Sonrasında yazı yine süzer, Enter seçer. Doğrudan açılan listeler hemen çalışmayı sürdürür. `/mode` mevcut mod vurgulu açılır; mod bilinmiyorsa ilk satır vurgulanır. İlk kurulum sağlayıcı listesi bu değişikliğin kapsamında değildir. Kartta `j` ve `k` sıradan harftir; vurgu bunların yerine ok tuşlarıyla taşınır. Karar gereği değişmeyen: hazır kartta ilk tuş olarak basılan `y`, `n`, sunulan harf ya da satır numarası hemen cevaplar; öncesinde metin yoksa Enter vurgulu satırı kabul eder, vurgulu satır "Evet" olsa da (kurulum adımları, kurulum önerisi, giriş kartının ilk satırı). Kart açılırken (ilk 0,3 sn) basılan tuş sayılmaz ve yalnız aynı tuşa yeniden basılırsa cevaplar; bu yüzden kart açılırken sunulan aynı harfi arayla iki kez yazan kişi kartı cevaplayabilir. Otomatik testler ortak kart bileşenini ve ondan kurulan kart türlerini kapsar. Onay kartı yalnız bir model araç kullanmak istediğinde açılır; bu yüzden kurulu sürümdeki yürüyüşü gerçek model yerine, model yerine geçen betikli yerel bir sunucu kullanır.
- **Karar kartı için çok küçük terminal.** Onay, iş iptali, iş denetimi (bekletme, sürdürme, kapatma, yanıtlama, kabul) ve doğrulama kartları pencereye sığmadığında hiçbir tuş onları yanıtlamaz: `n`, Esc ve Enter Hayır kaydetmez, kart pencereyi büyütmenizi söyler. Ctrl+C klavyeyi girişe verir, Ctrl+O karta döner. Kart kendi süresi bitene kadar bekler. Bu değişiklikten önceki deckent sürümleri orada `n`, Esc ve Ctrl+C tuşlarını Hayır olarak kaydederdi.
- **Pencere ve kararlardan sohbette kalan.** Yalnız kapattığınız pencere satır bırakmaz. Karar, biten iş ve teslim, işi adıyla söyleyen tek satır bırakır; tam kimlikler kartın Ayrıntı bölümünde, `/runs`, `/run` ve denetim kayıtlarındadır. Uzun bir karar kartı açıkken sohbetin bir satırı dışında hepsini örtebilir; kart kapanınca satırlar geri gelir. 24 satırdan çok daha kısa terminallerde `/mode` ve öteki ayar listeleri yine daha yüksek pencere isteyebilir.
- **Çok yavaş bağlantının böldüğü tuş.** Terminal tek başına gelen ESC baytını 0,1 sn sonra Esc tuşu sayar; Esc'nin yanıtlayabildiği bir soru açıkken (onay, plan, teslim, iş denetimi) ancak 0,25 sn sonra. *Etki:* ok ya da işlev tuşunun kalanını bundan geç ulaştıran uzak bağlantıda tuş Esc gibi davranır: pencereyi kapatır ya da yanıtı durdurur, açık bir onay kartında ise Hayır yanıtını verir ve bu ret olarak kaydedilir. Bu yolla hiçbir şey onaylanmaz. *Güvenli yol:* böyle bir bağlantıda seçimi kartın gösterdiği harf ya da sayı tuşlarıyla yapın, pencereleri `q` ya da Enter ile kapatın; istemediğiniz bir ret olduysa işi yeniden isteyin.

Kabuk koruması tek tırnaklı `'$DECKENT_HOME/x'` sabit metnini de reddeder; ayrıştırmada tırnak bilgisi kaybolduğu için bu, tutucu bir yanlış rettir.

Patch dışlamaları çalışma alanının okuma kimlik bilgisi tabanını da kullanır. `.gnupg`, `.docker`, `.config/gh`, `.git-credentials`, `.pypirc`, `*.pem`, `*.key`, `secrets.json` ve `*.jks` dahil kimlik bilgisi yolları artık patch dışında tutulur. Mevcut patch dışlamaları da geçerlidir.

Kimlik bilgisi okuma tablosu, çalışma alanlarında ve HOME altındaki tam konumlarında `.codex/auth.json`, `.claude/.credentials.json` ve `.config/cursor/auth.json` giriş dosyalarını korur. Claude dosya adı [Claude Code kimlik doğrulama belgesinde](https://code.claude.com/docs/en/authentication#credential-management) yer alır; Cursor dosya adı üretici belgesinden değil, Kasım 2026'da kurulu Cursor CLI sürümünden doğrulanmıştır. Tablo ayrıca `**/.cursor-server/.*.token` (2026-11-12'de kurulu sürümden doğrulanmıştır: sunucunun `--connection-token-file` bayrağı, sunucu commit'inin adını taşıyan ve modu 600 olan dosyaları okur) ve `**/.vscode-server/.*.token` (kurulu VS Code sunucusundaki aynı bayraktan çıkarımdır; incelenen makinede eşleşen token dosyası yoktur) desenlerini korur. Platform anahtar zincirine erişim bu dosya tablosunun dışındadır. Owner'ın yalnız giriş dosyalarını kapatma kararıyla, mevcut kimlik bilgisi kuralları saklı kalmak üzere bu klasörlerin geri kalanı, `.claude/settings.json` ve `.config/cursor/cli-config.json` dahil, okunabilir; tüm klasörü kapatan yeni bir okuma yasağı eklenmez. Monte sürüm ve gerçek hesap kabulü açıktır.

Alpha.63 işçi adayı, kalıcı işçi kanıtını ilk korumalı deneme ile üretir. Okunamayan kayıt veya sonucu belirsiz doğrulama kilidi uzlaştırma bekletir; kendiliğinden yeniden denenmez. Görev girdileri ve önceki görevin çıktıları yalnız araçların salt okunur görünümündedir; CLI giriş yalıtım alanına girmez. Gerçek hesap ve monte sürüm kabulü açıktır.

Native işçinin kabuğunda Git, geçerli erişim kurallarının maskelediği `.npmrc` gibi izlenen dosyaları değişmiş göstermez. Böyle dosyalar varsa her çağrı yalnız o çalışma ağacına ait salt okunur bir indeks kopyası kullanır. Bu işlem seyrek kopyalarda da çalışır. Aynı kabuktaki diğer depolar kendi indekslerini kullanır. `git restore` gibi `index.lock` gerektiren komutlar yine başarısız olur. Yalnız sabit bağları yüzünden maskelenen bir dosya değişmiş görünebilir ve Git farkı gösteremeyebilir.

Maskeler Git geçmişini silmez. Bu düzenleme maskelenmiş dizinleri ve sohbet kabuklarını kapsamaz. Kopya hazırlanamazsa Git maskelenmiş bir dosyayı değişmiş gösterebilir veya farkı gösteremeyebilir. Kimlik bilgisi dosyalarındaki değişiklikler yamaya ve `run_check` için hazırlanan çalışma kopyasına alınmaz. İşçinin gizli bilgi denetimi gerçek dosyaları inceler.

Native işçinin girdi görünümleri (görev çıktıları, devir girdileri ve bağımlılık bağları), kabul sırasında mevcut girdi sınırları içinde deneme gözetimine kopyalanır. Kaynak dosyalarda daha sonra yapılan değişiklikler, kabul edilmiş bu görünümde artık görülmez ve ret üretmez. Her okuma ve shell çalıştırması özel kopyanın içeriğini ve gözetimini denetler; kopya, deneme gözetimi bırakılana kadar disk kullanır. Ortam kontrolleri ve araç oturumları kendi görünümlerini ayrı kabul eder.

Native ortam kontrolleri çalışma iptali veya servis kapanışıyla durur. Çalışma iptali yapılandırılmış ilerleme aralığında gözlenir; kapanış sinyali kontrole doğrudan iletilir. Başarısız işçi yetki denetimi araç oturumunu revoke ederek sonraki çağrıları engeller. Temizliği kesinleştirilemeyen kaynaklar unknown kalır; revoke tamamlanmış etkileri geri almaz. Monte sürüm kabulü açıktır.

Birleştirilmiş native runtime/driver, deckent araç çağrılarını ve tanıklı işçi kararlarını tam çalışma/görev/deneme kartına bağlar (K23). Kaynak bağlantısı vardır; gerçek hesap ve birleşik yüzey kanıtı açıktır. İşçi kartları şu an bir kez izin veya red sunar; üreticiye bağlı standing cevap olmadan oturum/kalıcı seçenek sunulmaz. Self-source src/dist/scripts/assets yazmaları ayrı deneme workspace’inde de onay ister; statik yetki tabanındaki AI yazmaları kesin red kalır. Gerçek hesap ve monte sürüm kabulü açıktır.

Codex ajan profili, sürüm kaynağı belirtilmiş kayıt ayarlarıyla alt ajanları ve eklentileri kapatır. Gerçek CLI’de alt ajanların kapalı olduğu owner R / monte BeUser yürüyüşünde doğrulanacaktır; fake CLI bunu kanıtlamaz. Codex metin profili (abonelik metin sohbeti ve Brain), owner tercihiyle (2026-11-03) CLI'nin kendi alt ajanlarını açık tutar: gpt-6.x katalog modelleri `features.multi_agent=false` ayarını yok sayar; model, turlarını ve kota kullanımını deckent'in görmediği yardımcı ajanlar açabilir. CLI alt ajanlarının doğal CLI akışında deckent tarafından yönetilmesi sonraki paketin ilk maddesidir.

[English](known-limits.md) · [README](../README.tr.md) · [Mimariye genel bakış](architecture-overview.tr.md)

alpha.63'ten beri kendi Claude ya da ChatGPT (Codex CLI) girişiniz araçlı sohbeti, işçileri ve Brain'i çalıştırır; sınırlar Sağlayıcılar altında.

Bu sayfa deckent'in henüz neyi yapmadığını, neyin denenmediğini ve onun yerine ne yapmanız gerektiğini açıkça söyler.
Sayfa güncel ön sürümü anlatır (sürüm [README](../README.tr.md) içinde ve [CHANGELOG](../CHANGELOG.md) dosyasının ilk satırındadır). Bir sınır bu sayfadan ancak onu kapatan değişiklik indiğinde ve
çalıştığı görüldüğünde çıkar, daha önce değil. Her madde sınırın **ne** olduğunu, size **etkisini** ve varsa bir
**yolunu** verir. [CHANGELOG.md](../CHANGELOG.md) her beta sürümünün o günkü sınırlarını listeler;
[CHANGELOG-alpha.md](../CHANGELOG-alpha.md) eski alpha sürümlerinin sınırlarını korur.

deckent bir ön sürümdür. Buradaki hiçbir şey tarih vaadi değildir.

Alpha.61 (PR #132), alpha.60’tan (PR #131) sonra yayımlandı. BeUser dört yolculuğun tam kabulü ve owner terminal testi beta serisinde açık kalır (owner, 2026-11-11). Teslim edilen mekanizmalar ile kalan senaryo/platform kabulü aşağıda ayrıdır; sürüm geçişi her sınırı kapatmaz.


Alpha.62 birleşim doğrulaması geçerli config 4–6 sürümlerini dosya baytlarını yeniden yazmadan okur ve terminal sohbet hatalarını ham kod olmadan katalog mesajıyla gösterir. Bu hedefli yazar kanıtıdır; monte sürüm, sağlayıcı ve owner kabulü ayrıdır.


- **Ajan araçları deckent global durumunu onaydan önce korur (alpha.63 K15/K15B/K15C).** Giriş ağacı dahil global durum yolunu adlandıran
  komut kabuk kartından önce reddedilir. Abonelik turları host kabuğunu hiç kullanmaz; OS düzeyinde yalıtım gerekir. Proje MCP araçları
  yalnız global durumu gizleyen yalıtım alanında sunulur; host, uzak sunucu ve host'a düşen araçlar `SUBSCRIPTION_HOST_MCP_REFUSED` nedeniyle
  sunulmaz. API MCP araç seçimi değişmez. *Etki:* global durum kökü varken `cd`/`pushd`/`popd`, `find`/`xargs`, komut/parametre açılımı,
  dinamik tilde, süslü parantez, süreç ikamesi veya çözülemeyen sözdizimi kullanan host kabuk komutları her çağrıda uyarılı kart ister:
  “Çalışma yeri doğrulanamadı; deckent durum klasörüne ulaşabilir.” Otomatik veya kalıcı/oturumluk izin bu kartı kaldırmaz.
  Tutucu denetim düz metindeki dolar/ters tırnağa ve cd/find/xargs adlı operandlara da uyarı verir. Owner'ın 2026-11-03 kararı uyarılı karttır;
  K15B'nin onay öncesi reddi owner'ın kabul ettiği kırılma değildir. Hesaplanmış yolu onaylamak global durumu açabilir. Global kökü açıkça
  adlandıran mutlak/`~`/`$HOME`/`$DECKENT_GLOBAL_HOME`/`$DECKENT_HOME` yolları, onay cevabı hazır olsa da kesin reddedilir. Yalıtım için gerçek yalıtım alanı kullanın. Meşru pnpm/cp-al hard
  link adları global durum ad denetimince topluca reddedilmez; diğer yalıtım alanı inode sınırları sürer; kayıt giriş kimlik dosyalarıyla aynı aygıt/inode'a bağlı adlar içerik okunmadan reddedilir. Dosya
  araçları tüm hard link'leri reddetmeye devam eder. **Host yalıtım alanı bir güvenlik sınırı değildir; ad denetimi en iyi çabadır.** Programın içinde
  üretilen yollar ve eşzamanlı yol değiştirme bu denetimin dışındadır. Monte abonelik köprüsü ve gerçek CLI stdout kanaryası kabulü,
  bu yazar kontrollerinden ayrıdır.

## Beta.1 adayı: kontroller ve açık kurulum sınırları

- **OpenRouter fiyatları her süreçte ayrı saklanır.** Fiyat eksikse veya süresi dolmuşsa `/model` ekranında kilitli satırdan **Fiyatı doğrula** seçeneğini kullanın.
  Bu adım fiyat ve gizlilik bilgilerini okur. Mesaj göndermez ve para ayırmaz. Bilgilere ulaşılamıyorsa daha sonra tekrar deneyin.
  Fiyat veya uç nokta geçersizse hata mesajında belirtilen katalog kaydındaki fiyatı ya da uç nokta etiketini (`endpointTag`) düzeltin.
  Doğrulama başarılı olana kadar model kilitli kalır. Liste yenilenince modeli seçin.
  Liste açıkken fiyatın süresi dolarsa onay sırasında fiyat yeniden kontrol edilir. Kontrol başarısız olursa aynı yönlendirmeyi görürsünüz ve önceki seçiminiz korunur.
  Servis ilk turda yeniden kontrol eder. Kapsamın bütçesi yoksa önce bütçe oluşturun.
- **Kayıtlı ChatGPT tarayıcı oturumu için beklemek gerekebilir.** Erişim süresi dolmuşsa ve yenileme zamanı gelmemişse bir süre bekleyip `/model` ekranını yeniden açın.
  Model listesi oturumu yenilemez. Sağlayıcı izin verdiğinde sonraki çağrı yenilemeyi deneyebilir.
- **Model/provider satırları kontroller bitmeden görünür.** `/model` ve `/provider` açılış başına ortak okuma görünümü kullanır, adları “Kontrol ediliyor…” ile gösterir. Bekleyen satır seçilemez; satırın kontrolünü bekleyin. Kapatma veya yenileme eski sonuçları geçersiz kılar. Bu, görünümün yüklenmesini değiştirir; eylemin yetkisini değiştirmez.
- **Süre kaydı isteğe bağlı, yerel ve içeriksizdir.** Ölçmek istediğiniz komutlarda `DECKENT_TIMING_TRACE=1` ayarlayın; `deckent doctor timing` tutulan örnekleri özetler. Sınırlı yerel kayıt komut adını, aşamaları ve okuma sayılarını taşır; istem, komut argümanı, model çıktısı veya sır içermez. Varsayılan kapalıdır; bu örnekler makineniz için performans garantisi değildir.
- **İki WSL dağıtımı aynı servis kilidinde çakışabilir.** Kilit, makine kimliği olmadan uç nokta ve işletim sistemi kullanıcı kimliğinin özetini kullanır. Ağ ad alanını paylaşan dağıtımlarda aynı kullanıcı kimliği ve proje yolu varsa çalışan servis, diğerini `LOCAL_RUNTIME_ALREADY_RUNNING` ile durdurabilir. Doctor ikinci kurulumun başlayabileceğini söyleyebilir. İkinci dağıtımda farklı proje klasörü kullanın; kilit düzeltmesi açıktır.
- **İşçi imajı güncellemesi, kendi kartının kaydedemediği izni isteyebilir.** Kayıtlı imaj izni yoksa ve eski tek imaj makbuzlarında `images[].providers` bulunmuyorsa `toolchains update --apply`, evet yanıtından sonra `WORKER_IMAGE_CONSENT_MISSING` verebilir. Bu kart izin yazmaz; otomatik yenileme de aynı nedenle sessizce başarısız olabilir. İzni yazan yol `/setup` işçi kartıdır; hazır yerel imaj da seçilebilir. Etkilenen makbuzları taşıyan kurulumlarda bu kurtarma yolu henüz doğrulanmadı; eski makbuzları tanıma/göç ve izin kartına doğrudan yönlendirme açıktır.

Beta.1 ve sonraki beta sürümleri ön sürümdür. Sekiz kabul kapısı beta serisinde açık kalır; beta kabulü ayrıca duyurulur.

Claude yerleşik eklentilerine adlarıyla değil, sınıf olarak güvenilir (owner 2026-11-11): iki guard da `path: builtin` VE tam olarak `<name>@builtin` kaynağını zorunlu tutar. Kullanıcı eklentileri, yinelenen adlar, bozuk kayıtlar ve eklenti hataları reddedilir. beta.1.2 ve beta.2’de yeni bir yerleşik ad yalnız terminaldeki araçlı tur tamamlandığında hem kaydedilir hem gösterilir. Tur iptal, zaman aşımı veya hatayla biterse ad kaydedilmez. Planlayıcı (Brain/generic) çağrıları başarıda kaydeder ama göstermez; işçi koşuları ne kaydeder ne gösterir. Yerleşik eklentiler bütün bu yollarda kabul edilmeye, kullanıcı eklentileri bütün bu yollarda reddedilmeye devam eder. Owner bu yazıcı sınırlarını beta.1.2 ve beta.2 için kabul etti; beta.2.1 yukarıda anlatılan işçi sayısını ve bildirimini ekler; beta.2.2'den itibaren model çağrıları gördükleri adları ve ücretli kullanım bilgisini her bitişte plan-usage v2 olarak tutar. beta.2’de çağrı incelemesi plan-usage v2 gözlemlerini, doctor ise bunları ve seçili kapsamdaki başarılı `native.headless` kayıtlarını okur. Adları yalnız her kayıt için içerik okuma izni olan çağıran görür; diğerleri sayıyı görür. İşçinin insan dökümü ve monitor kesiti yalnız sayı ile ücretli kullanım sözlerini gösterir; JSON dökümü de adları gizler. beta.2’de işçi adlarını okuma yüzeyi yoktur, doctor işçi loglarını toplamaz. Tarama tavanı veya içerik silinmesi halinde doctor geçmişin tam olmadığını söyler. Bunlar kabul edilmiş eklentilerin kayıtlı gözlemleridir; inceleme veya başarılı sonuç değildir. Makine çağrı sırasında, kayıt kesinleşmeden çökerse o çağrının eklenti veya ücretli kullanım bilgileri deckent kaydına girmez; ücret sağlayıcının faturasında görünür.

Terminal mevcut tur notunu ve bildirim yolunu kullanır. Gösterilen her ad tek satırda en fazla 128 Unicode karakterdir (CLI sürümü: 64); kesilen metin `…` ile belirtilir. Bir bildirim en fazla dört adı listeler, kalanlar için `+N tane daha` der. Birleşik tur notu mevcut 4096 karakter bütçesinde kalır, kapanış açıklamaları önce korunur; tam kimlikler başarılı çağrının özel kanıtında kalır. Bildirim tekrarı terminal süreci, kapsam, CLI sürümü ve özgün ad başına yalnız bellekte, servis host yeniden başlayana kadar önlenir; tekrar önleme ancak bildirim callback'i başarıyla dönünce başlar. Bu, ekrana tam bir kez teslim garantisi değildir. Kalıcı tekrar önleme durumu eklenmez; yeniden başlatmadan sonra ad tekrar gösterilebilir. beta.2.2’den itibaren yeni bir yerleşik eklenti veya ücretli ek kullanım gören model çağrıları plan-usage v2 ile kaydedilir. Hangi okuyucunun neyi çözebildiği: beta.2.1 ve beta.2 bu kayıtları okur; beta.1.2’de böyle bir çağrıyı okumak katı doğrulamada `MODEL_INVOCATION_CORRUPT` verir. Desteklenen geri dönüş sırası ayrıdır: beta.2.2’den yalnız beta.2.1’e dönülür (aşağıda “Sürüm atlamadan” maddesine bakın). `cli.observation` satırı içeren saklanmış işçi dökümü (beta.2.1’de Claude işçisinin yazdığı) beta.1.2’de bütün olarak okunamaz; beta.2 onu okur.

deckent yerleşik eklentinin ne yaptığını incelemez; CLI binary'sinin kendi eklentilerine güvenir ve araç, beceri ve MCP yüzeyini tam olarak denetlemeyi sürdürür. Ajan init ayrıca slash-command denetler; headless metin yolu `--disable-slash-commands` bayrağına dayanır. Ajan yolunda bildirilen `system/hook_started`, `system/hook_progress`, `system/hook_response` ve `system/plugin_install` olayları turu durdurur. Headless yol bilinmeyen system satırlarını yok sayar; hook görünmezliği headless yolun sınırıdır. Init, eklentinin hook uygulamalarını listelemez.

deckent CLI için zaten `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` ayarlar ve yalıtım alanı egress yalnız sağlayıcının model hostlarına izin verir. Yerleşik eklentinin bu anahtara uyup uymadığı bilinmiyor. Gönderdiği her şey aynı hostlara gider ve model trafiğinden ayırt edilemez. deckent buradan CLI'ın kendi telemetrisini bağımsız olarak kapatamaz; Enterprise telemetri kapalı sözü ayrıca incelenmelidir.

## BeUser B1 yolculuk yürüyüşleri (alpha.57)

Alpha.57 walk/report host bağlarını, gerçek çalışma kabulü/rezervasyonu, özel kalıcı yalıtım alanı kayıtlarını, private transport'u, C4/C5 kanıtını, TaskEvaluation ve çalışma raporunu bağlar. R3-B izin verisini init/upgrade yayınının içine alır; replay özgün byte denetimini korur. Dry admission yazar kanıtıdır, gerçek yalıtım alanı yolculuğu değildir. Gizli adım FD kaynağı/doğrulanmış reset, tam milestone readback'leri ve ölçülmüş çağrı/maliyet/güvenilirlik kanıtı açıktır; ölçülmeyen alanlar unknown/null kalır. Sonlu limits profili provisional'dır. Mühürlü defter hiçbir yolda export/backup/restore olamaz; yedek bağımlı dallar unknown kalır. Desteklenmeyen private systemd unknown/non-blocking'dir. Host socket/bus çözümü yoktur. Native adoption/tam surfaces B2/B4'tür. Birleşik sürümde host üzerindeki ilk yürüyüş üç yolculuğu koştu; üçü de kırmızı çıktı, yani yolculuk kabulü ve owner kabulü açıktır.

- **BeUser yalnız tanıksız ulaşabildiği başlangıç durumlarını hazırlar (alpha.58).** v3 yolculuk profili dalının katalogdaki başlangıç durumlarını adlandırır. Persona ilk ekrana bakmadan önce deckent bunları yalıtım alanı içinde terminalsiz bir exec ile (stdin kapalı, kullanıcı ve dil açık) hazırlar, personanın terminalinden asla geçirmez ve her birini geri okur. Katalog şunları hazırlar: `deckent init --yes --scope beuser-realm --json` ile kurulu deckent, `.deckent/` altında Git'in izlediği bir dosya olan Git projesi, `.deckent/` altında bilinmeyen bir dosya, durmuş servis, ikinci kurulum, okunamayan kayıt defteri, güvensiz yetki dosyası, elle yazılmış başlatıcı, kanıtlanamayan kurulum yöntemi, boş önbellek, taze ev klasörü, Docker soketi olmaması, kişinin kendi dosyalarının olduğu klasör ve montajlı aday. Personanın dili ve erişilebilirlik ihtiyacı profilinden gelir; `cancel` personanın kendi eylemidir. Şunlar unknown kalır ve rapor her birini nedeniyle adlandırır: kişinin tanıklığını isteyenler (yönetilen politika ve onaylar `T2`/`S14`/`S14b`, genel ya da taşınmış veri `S10b`/`S25`, anahtarlar `S11`, uygulanmış ya da yarım kalmış kaldırma `S15`/`S16`, değiştirilmiş köprü `S21`, model, fiyat, rol ya da bütçe kurulumu), mühürlü yalıtım alanının dışında kalanlar (servis yöneticileri ve çalışan servisler `S2`/`S4`/`S4b`/`K4`, etkin iş ve belirsiz etkiler `S5`/`S8`, çalışan imajları `S12`, başka platform `S18`, imaj hazırlama, çalışan soruları, kullanılamayan yalıtım alanı ya da ağ), tanıksız üreticisi olmayanlar (`S3`, park edilmiş iş `S6`, bekleyen onay `S7`, kuyruktaki teslim `S9`, dağıtım geçmişi `S23`), sürücü sınırları (boru hattı, CI ve MCP `S17`, satır kipi) ve Enterprise şirket kapsamı. Bunlardan birini adlandıran dal herhangi bir adımdan önce `BEUSER_START_STATE_UNREACHABLE` ile durur ve persona başlamaz; başarısız olan ya da geri okunamayan adım dalı `BEUSER_START_STATE_UNMET` ile durdurur. İkisi de unknown'dır, asla kırmızı değildir. Tanığı atlatan yol yoktur. *Etki:* bu dallar yürünmez; kaldırmanın 23 dalından 18'i ve onboarding'in 21 dalından 12'si bunlara girer. *Yol:* raporun hazırlanmamış durumlar listesini saklayın; v2 profil eski boş yalıtım alanında başlamayı sürdürür.
- **BeUser takılan personayı ararken ekranları sayıları maskelenmiş olarak karşılaştırır (alpha.58).** Başka ekranlardan geçip geri dönen ve yalnız sayıları (revizyon, sayaç, saat) farklı olan bir ekranda aynı tuş ya da metin üçüncü kez gelirse yürüyüş `loop` ile, böyle bir ekranda üst üste dördüncü bakma ya da bekleme gelirse `observing` ile biter; ikisi de kırmızı `persona-stuck` bulgusudur. *Etki:* yalnız değişen sayıları gösteren bir ekrandan geçerek aynı eylemi meşru olarak üç kez tekrarlayan bir yolculuk (örneğin yalnız sayı gösteren bir listeye üç öğe eklemek) ya da dört bakma veya bekleme boyunca aynı ekranda kalan bir ürün takılmış olarak raporlanır. *Yol:* bulguyu ürün hatası saymadan önce ekranını ve kanıtını okuyun; eşikler `assets/beuser/limits.json` içinde kayıt verisidir.
- **BeUser yürüyüşleri host'un Docker'ını ister.** Yürüyüş yalıtım alanı konteynerini host Docker daemon'ı üzerinden başlatır (root olmayan uid, ağ yok, salt okunur kök, kendi mount/pid/ipc/uts/cgroup namespace'leri); böyle bir konteyner başlatamayan ortam yürüyüş yapamaz. *Yol:* profili herhangi bir yerde hazırlayın, `deckent beuser walk` komutunu Docker'lı bir host'ta çalıştırın.

- **BeUser'ın gezgini ve değerlendiricisi bağlı, etkin her model olabilir (alpha.60).** Artık yalnız frontier katmanıyla sınırlı değiller:
  kapsamın bağlayıp etkinleştirdiği her model onlara hizmet eder; abonelik CLI modeli, ChatGPT girişi modeli, API modeli ya da yerel model.
  Değerlendiricinin üreticisinin gezginden ve katkıda bulunanlardan farklı olması yalnız kararın üzerinde bir etikettir (`independent`,
  `reduced` ya da `unknown`); sonucu asla değiştirmez. Abonelik modeli bir yürüyüşe yalnız o bağlantı için verdiğiniz devredilmiş kullanım
  onayı içinde hizmet eder (`deckent models connect --connection <tür> … --delegate …`). *Etki:* zayıf ya da aynı üreticiden bir
  değerlendirici yine çağrılır; kararı güvenmeden önce etiketi okuyun. *Yol:* istediğiniz modeli bağlayıp etkinleştirin ve yolculuk
  profili başına seçin.
- **BeUser, abonelik CLI'sinin ya da ChatGPT girişinin token'larını tahminle ayırır (alpha.60).** Bu taşıyıcıların token sayacı yoktur;
  bu yüzden bir çağrı istek baytlarını ve taşıyıcının eklediği çerçeve için kayıt payını ayırır (Claude CLI 2048, ChatGPT girişi 1024,
  Codex CLI 24576; yalnız Claude değeri ölçüldü) ve profilin tamamlama payını ayırır. Bilinmeyen kullanım asla sıfır sayılmaz: rezervasyon yüklü kalır. Geçici yürüyüş profili
  (`b1-dogfood-provisional-2`, `beuser-limits-5`) yürüyüş başına 256 çağrı, 16 777 216 token, bir saat ve fiyatlı modeller için 3 USD
  verir. *Etki:* bu tavanlar planlama sınırıdır; ölçülmüş kapasite, harcama izni ya da kota sözü değildir ve yürüyüş tahmin yüzünden erken
  durabilir. *Yol:* henüz yok; ölçüm tahminlerin yerini sonra alır.
- **BeUser yürüyüşü bir eylemin yetkili ya da güvenli olup olmadığını henüz gözlemleyemez (alpha.61).** Yetki (kart) ve güvenlik (yasak
  etki) geri okumalarının, ayrıca korunan veri ve makbuz konumunun yürüyüş yalıtım alanının içinde okuyucusu yoktur ve her zaman `unknown` olur;
  onboarding yolculuğu yaşam döngüsünü de `unknown` bildirir, çünkü deckent servisi terminal kapanınca çalışmaya devam eder. Bu yüzden
  hüküm persona yürüyüşüne ve değerlendiricinin transkript okumasına dayanır, `unknown` asla geçişe çevrilmez. Codex yürüyücüsünün yürüyüş
  sonrası bitişi hükümsüz kalabilir (`reason: unknown`, neden henüz kaydedilmiyor). *Etki:* bir yürüyüş yetkiyi ya da güvenliği kanıtlamaz.
  *Yol:* kartı ve makbuzu `run inspect` ve denetim kaydıyla kendiniz denetleyin.
- **BeUser yolculuklarının tam kabulü açıktır.** Dört yolculuk (onboarding, uninstall-v2, beuser-self, theme-light)
  birleştirilmiş sürümde tam kabul ve owner terminal testi bekliyor. Alpha.64 kurulum yeniden yürüyüşü beta.1 düzeltmelerine kaynak oldu; sekiz kabul kapısını kapatmadı (owner, 2026-11-11).
  2026-11-02 alpha.61 onboarding yürüyüşü iki kolda da yolculuğun sonuna ulaştı ve açık bulgular bıraktı. *Etki:* alpha.60 ya da alpha.61
  için yolculuk kabulü ileri sürülmez.

## Platformlar: denenenler ve denenmeyenler

- **Denenen:** Linux ve WSL2 üzerinden Windows (desteklenen yürütme yolu). Barındırılan (hosted) kontroller Ubuntu'da Node 24 ve
  Node 26 ile çalışır. Node.js 24.22.3 veya daha yenisi gerekir (24.21 ve eski 24.x sürümlerinde UTF-16LE çözümlemede heap taşması vardır; 24.22.3, http2 ve TLS için 2026-11-11 güvenlik düzeltmelerini taşır). Node 26 için 26.13.1 veya daha yenisi gerekir; Node 25 desteklenmez.
  *Etki:* davranışın gözlendiği tek yerler bunlardır.
- **Desteklenmeyen: native Windows servis.** Servis taşıması orada çalışmaz ve dosya tabanlı gizli depolar orada yoktur.
  İşletim sistemi kullanıcı kimliği okunamaz ve özel defter dosyaları açılamaz; bu yüzden yedekleme, izleme ekranı, model
  çağrıları, Brain ve iş kabulü de native Windows'ta çalışmaz. Platform testleri bunları `[unsupported on Windows: …]`
  etiketiyle atlar; Windows kontrolünün yeşil olması bu parçaların çalıştığı anlamına gelmez. *Yol:* WSL2 kullanın.
- **Konuşma kökeni yalnız sürdürme listesini süzer.** `/resume` geçerli işletim sistemi kullanıcısının başlangıç klasörünü gösterir; “Tüm klasörler” proje içindeki listeyi genişletir. Eski kayıtlar dosya sahibine proje kökünde görünür. Bu bilgiler yetki vermez.
- **Native Windows bir projeyi alt klasörlerinden açmaz.** Diğer platformlarda bir alt klasörde başlatılan `deckent` ve
  `deckent-mcp` üstteki kurulumu kullanır (ev klasörünün üstündekini asla); native Windows'ta bu yürüyüş için sahip ve kip denetimi olmadığından
  `INSTALLATION_ROOT_WALK_UNSUPPORTED` ile durur. *Yol:* projenin kendi klasöründe çalıştırın ya da `deckent-mcp --project` verin.
- **macOS'un doğrulaması ayrı ve eksiktir.** Zorunlu kontrollerin parçası değildir. *Etki:* orada yürütme ve güvenlik davranışı
  kanıtsızdır; gerçek iş için buna güvenmeyin. Yerel servis soketi yalnız Linux'tadır; bu yüzden servis taşıması, yedekleme ve
  geri yükleme macOS'ta da çalışmaz; platform testleri bunları `[requires Linux …]` etiketiyle atlar.
- **Windows ve macOS gece testleri kırmızı.** Zamanlanmış son yeşil koşu 2026-10-18 tarihlidir ve beta.2.3 bunlar onarılmadan
  hazırlanır. *Etki:* yalnız bu sistemlerde çıkan bir hata fark edilmeyebilir. *Yol:* gerçek iş için Linux ya da WSL2 kullanın.
- **deckent kişiyi bilgisayarın adıyla tanır.** Politika her kişiyi bilgisayar adı ve hesap numarasıyla yazar. Bilgisayarın adı
  değişirse ya da kurulum adı farklı bir bilgisayara taşınırsa izinler eşleşmez: komutlar `POLICY_DENIED` ile durur ve şifreli depo kartıyla
  taşınamaz. Hiçbir şey kaybolmaz. beta.2.2 de böyle davranır.
  *Yol:* deckent'i orada başlatmadan önce bilgisayara eski adını verin. Konteynerde sabit ad kullanın (`docker run --hostname <ad>`);
  Docker aksi hâlde her yeni konteynere başka ad verir. Politikadaki adı değiştiren bir deckent komutu yoktur.
- **Klasör onayı tamamlanırken kurulum kimliği klasörü kaybolursa** anahtar deposu adımı yeni bir kimlik oluşturabilir. Ortak kayıt
  bu durumda reddedilir. Bunun için kaybın tam o anda olması gerekir. *Yol:* klasörü yedekten geri yükleyin.
- **Tam kaldırma en sonunda kesilirse aynı klasöre yeniden kurulum engellenebilir.** Süreç son dosya silindikten sonra, boş klasörler
  kaldırılmadan durursa `deckent init` `INSTALLATION_IDENTITY_INVALID` verir. *Yol:* kaldırma yedeğini geri yükleyin ya da yeni bir
  klasöre kurun.
- **`deckent uninstall --keep-data`, servis çalışırken ilk onayda durabilir** ve `UNINSTALL_PLAN_CHANGED` verir. Servis o sırada
  durmuştur, verilerinize dokunulmamıştır. İkinci çalıştırma kaldırılacak bir şey kalmadığını söyler.
- **`--expect` ile verilen kayıt komutu geri gelen bir proje klasörünü kaçırabilir.** Ayrılmış bir projenin klasörü onay kartı açılırken
  yerinde değilse ve siz yanıtlamadan geri gelirse, kart adını söylemese de o projenin kaydı kaybolabilir. *Yapabileceğiniz:*
  `deckent terminal attach --register` çalışırken proje klasörlerini erişilebilir tutun.
- **Boş ortak kayıt dosyası reddedilir.** Bir kurulumu ilk kez kaydederken durdurulan eski bir sürüm `registration.json` dosyasını boş
  bırakabilir. `deckent terminal attach --register` o zaman `PROJECT_ATTACHMENT_INVALID` ile durur; deckent bunu kaybolmuş bir kayıttan ayıramaz.
  *Yol:* bu kuruluma hiç proje bağlanmadıysa boş dosyayı silip komutu yeniden çalıştırın; bağlandıysa dosyayı yedekten geri yükleyin.
- **macOS'ta ortak şifreli anahtar deposu kapalı kalır (beta.2.3).** beta.2.2 onu açıyordu. deckent orada makine kaydını denetleyemez;
  bu yüzden depoyu açmayı, benimsemeyi, depoya katılmayı ve boş başlatmayı reddeder; anahtar okuma `SECRET_STORE_TRUST_REQUIRED` ile durur. Dosyalar silinmez ve
  yeniden adlandırılmaz, ama içlerindeki hiçbir anahtar okunamaz. macOS'ta anahtarları taşıyan ya da seçili depoyu değiştiren bir deckent komutu yoktur.
  *Yol:* yükseltmeden önce her sağlayıcı anahtarının kendinizde güvenli bir kopyası olduğundan emin olun. Yeni kurulumda anahtarları
  ortam değişkeniyle verin. Mac'iniz şifreli depoyu zaten kullanıyorsa o kurulumu yükseltmeyin; beta.2.3 için Linux kullanın.
- **Terminal ekran düzeni** fiziksel Windows Terminal, macOS Terminal, VS Code terminali ya da tmux'ta **denenmedi.**
  *Etki:* giriş çubuğu, pencereler ve renkler orada bozulabilir. *Yol:* düz bir Linux ya da WSL2 terminali kullanın.
- **Terminal, deckent her şeyi denetlemeden ilk karesini çizer (alpha.60).** Tam pencere düzeniyle çıplak `deckent` (ya da `--scope <id>`)
  için kare yaklaşık saniyenin üçte birinde görünür (0,34 sn sıcak, 0,35 sn soğuk; önceden 2,24 ve 3,21 sn) ve workline'ın kip satırı
  sıcakta 0,88 sn, soğukta 1,76 sn sonra çizilir. Yazmak ilk kareden itibaren çalışır; gönderdiğiniz satır bekler (aşağıda) ve çalışma
  zamanı servisi yanıtlayınca gider; aynı ölçümde yaklaşık 3,6 sn sıcak, 4,7 sn soğuk. Kareden önce yalnız kapsam biçimi ve emekli klasör
  denetimi çalışır; kimlik kabulü ve taşınma durdurması kareden sonra çalışır ve biri reddederse pencere kapatılır, her zamanki metin
  çıkış kodu 78 ile yazılır. Servis, oturum ve kurulum kareden sonra gelir. O zamana dek gönderilen satır tek bir notun ("Göndermeden önce
  deckent servisi bekleniyor…") arkasında bekler ve servis yanıtlayıp ilk kip okunduğunda gider; başlatma kabuğu hâlâ "Hazırlanıyor…"
  gösterirken satırlarınızı yalnız sıraya alır (Ctrl+C birini geri almaz; Ctrl+D ya da ikinci Ctrl+C pencereyi kapatır); workline devralınca
  bekleyen satırda Ctrl+C hiçbir şey göndermez, `/exit` hiç beklemez ve başarısız bir başlatma satıra kendi hatasını verip taslak olarak
  tutar. Kurulum yalnız hiçbir şey yazmadıysanız kendiliğinden açılır; yazdıysanız tek satır "Kurulum: N adım bekliyor — /setup" der.
  Erken alpha.60 adayında sıcakta 300 ms ve soğukta 1 sn altında ilk kare hedefinin yalnız soğuk kısmı karşılandı
  (sıcak 344 ms). Alpha.61 kaydındaki 2026-11-01 sonraki paketlenmiş aday, yanıt veren PTY'de on sıcak örnekte 238 ms medyan
  ve 284 ms en yüksek değerle yerel sıcak hedefi karşıladı. Bunlar tarihsel host kanıtıdır; bu HEAD, başka makine veya owner kabulü değildir. Satır içi düzen, `--full-access`, kapsamsız açılış, emekli klasör, `TERM=dumb` ve borular önceki açılış yolunu izler
  ve ölçülmedi. Sayılar tek bir WSL2 makinesinde beş koşunun medyanıdır (Node 26.13.0, 110x30 sözde-terminal, kurulum ertelenmiş,
  derleme önbelleği dolu; "soğuk" deckent servisinin durdurulmuş olması demektir) ve birleştirmeden önceki entegrasyon derlemesindedir;
  sonraki commit'ler kapatma, kaldırma ve önbellek kayıtlarını değiştirdi, çizimi değil, ve yeniden ölçülmedi. *Yol:* gerekmez; `/setup`
  adımları her an açar.
- **Terminal açılırken yazılan tuşlar hâlâ gecikebilir (alpha.61).** workline yükü bölündü, böylece erken tuşlar artık onun arkasında
  beklemez. Aynı makinede alpha.60'a karşı (yanıt veren sözde-terminal, sürüm başına 2 dönüşümlü blok × 5 soğuk + 5 sıcak) en kötü tuş
  gecikmesi medyanı soğukta 120'den 46 ms'ye, sıcakta 119'dan 61 ms'ye indi; en kötü durum 80 ms (önceden 171 ms); 50 ms'yi aşan tuş
  parçaları 50'de 40'tan 50'de 4–7'ye düştü. *Etki:* pencere açılırken bir tuş en kötü durumda hâlâ yaklaşık 80 ms bekleyebilir (hiçbiri
  kaybolmaz, sıra korunur). İlk kare değişmedi (medyan yaklaşık 240 ms) ve sıcakta 300 ms altı hedefi başka makineler için ölçülmüş bir
  güvence değildir. *Yol:* gerekmez.
- **Codex CLI'ın "Code Mode" kapalı-başarısız bildirimi bir kez hoş görülür (alpha.60).** Headless Codex adımı `features.view_image=false`
  geçirir ve yeniden bağlanma bildirimlerini 5'e kadar hoş görür. Codex olay akışındaki "Code Mode" kapalı-başarısız bildirimi bir kez hoş
  görülür. Koruma bildirilen olaylara göre davranır, etkiden önce bir engel değildir ve gerçek bir Codex turuna karşı ölçülmedi. *Etki:*
  bir Codex turunun olaylarında bildirmediği etki bu korumaya takılmaz. *Yol:* gerekmez; gerçek sınır yalıtım alanı ve işçi sınırlarıdır.
- **Eşleşmeyen, bekletilen bir Codex araç çağrısı CLI çıktısını kapattığında değil, yalıtım alanındaki süreç ağacı çıktığında sonuçlanır (beta.2.2).**
  deckent'e onu öneren satırdan önce ulaşan bir Codex araç çağrısı o satır gelene kadar bekletilir; ret, iptal, tur zaman aşımı ya da
  sürecin çıktısı onsuz bittiğinde reddedilir. Yalıtım alanında bu çıktı ancak bütün süreç ağacı çıktığında biter: bubblewrap
  gözetleyicisi ve onun pid-1 init süreci çıktıyı o zamana kadar açık tutar. *Etki:* CLI çıktısını kapatıp çalışmayı sürdürürse,
  bekletilen çağrı tur zaman aşımına (varsayılan 10 dakika) kadar bekler ve tur bilinmeyen sonuçla (`HEADLESS_OUTCOME_UNKNOWN`) biter;
  bu sırada işçi yuvası dolu kalır ve CLI'nin izin verilen sağlayıcı trafiği sürebilir. Araç hiç çalışmaz ve hedef sisteme hiçbir şey
  ulaşmaz. Bu durum gerçek Codex CLI ile gözlenmedi. Owner bunu sınır olarak ilan etti (2026-12-06); ayrı bir çıktı kanalı eklenmedi.
  *Yol:* gerekmez; turu iptal etmek yuvayı daha erken boşaltır.
- **Politikanın onaya gönderdiği bir abonelik onayı değişikliği tamamlanamaz (beta.2.2; beta.2.3 için planlandı).** Ön koşul: kişinin
  bağlantısı bir abonelik girişinin onayını değiştirir (`deckent models connect … --delegate …` ya da /provider onay kartı) ve etkin
  politika `provider_invocation_profiles` yazımı için `require-approval` yanıtı verir. Onay verildiği zamanı kaydeder; bu yüzden aynı
  komutun her yeniden denemesi yeni bir değer planlar: ilk kartın onayı hiç eşleşmez ve her deneme yeni bir kart açar. *Etki:* böyle bir
  politikada onay değişikliği tamamlanmaz. *Yol:* politikanın bu yazımı kişi için izin vermesini sağlayın, sonra yeniden bağlayın.
- **Bir onay değişikliği bağlı her iş türünü taşımaz ve bunu yalnız CLI ile terminal söyler (beta.2.2).** Yalnız onayı değiştiren yeniden
  bağlantı, o profile bağlı kodlama şablonu iş türlerini aynı yazımda taşır; ama profiller ile iş türünün kaydı farklı yapılandırma
  katmanlarındaysa ya da kayıt yazımı onay gerektirecekse taşımaz (onay o zaman tek başına yazılır). İş türü girişin güncel profilinde
  çalışmayı sürdürür. `deckent models connect` ve /provider her böyle kayıtlı bağı onarım adımıyla adlandırır (`deckent coding template
  --connection <profil-kimliği> --kind <tür> --apply`, birden çok profil uyuyorsa her seçenek ayrı satırda; başka bir kapsamın bağı komut almaz,
  yalnız o kapsamı ve oradaki `/setup`'ı); bu adım yalnız o bağı taşır, şablonun kişiliğini, becerilerini ve sınırlarını korur ve
  yinelendiğinde hiçbir şey yazmaz. Adım `admission.registry`'yi doğrudan proje yapılandırmasına yazar; bu yüzden yalnız politika
  bu yazımı onaysız izin veriyorsa ve kayıt genel yapılandırmada tutulmuyorsa çalışır, aksi halde bağ kaydedildiği gibi kalır. `--json`, MCP
  `connect_model` ve SDK sonucu böyle bir not taşımaz.
- **Modelleri farklı onay taşıyan toplu bir bağlantı tek bir modelin onayını gösterir (beta.2.2).** Ön koşul: tek bir `deckent models
  connect` aynı abonelik girişinin birden çok modelini kapsar ve kayıtlı onayları farklıdır. İşçi uyarısı ve onay adımı başvuru modelinin
  kendi profilinden gelir; altındaki özet satırı ise bağlantının tamamının onayını gösterir. Başvuru modeli `ai`'ye zaten izin veriyor ama bir
  iş türünün çalıştığı model vermiyorsa uyarı çıkmaz; başvuru profili doğrulanamıyor ve bağlantı zaten `ai` veriyorsa eksik bilgi notu da
  çıkmaz. *Etki:* yalnız gösterim. Onay adımı tek bir modeli adlandırır, başka bir modelin onayını değiştirmez ve hiçbir şey kendiliğinden
  yazılmaz; bir işçinin çalışıp çalışamayacağına yine Run başlarken, iş türüne atanan model ve o modelin kendi onayı karar verir. *Yol:* ilgili
  modeli tek başına bağlayın (`--model <kimlik>`); onayı ve kesin adımı görünür.
- **Bir bağlamanın işçi etkinleştirmesi onay beklerken yapılan bir yapılandırma değişikliği yeni bir onay gerektirir (beta.2.2).** Ön
  koşul: bir iş türünü abonelik bağlantısına bağlamak (`deckent init registry --connection …`, `deckent coding template --connection …
  --apply` ya da /setup hazır kartı) o girişin modellerini `deckent models connect` ile işçiler için açar ve etkin politika bu bağlantının
  yapılandırma yazımı için `require-approval` yanıtı verir. Onay tam olarak o komutu, anahtarı ve değeri, yapılandırma katmanının o anki
  haline göre önizlenmiş biçimde kapsar; bildirim aynı komut kimliğinin onayı yeniden kullandığını söylese de, o katman yazımdan önce
  değişirse onay artık eşleşmez. *Etki:* böyle bir değişiklikten sonra bildirimin gösterdiği devam komutu (`deckent models connect …
  --command-id bind-worker-…`) yeni bir onay açar ve yine onay beklediğini bildirir. Katman bu çalıştırma yazarken değişirse
  `CONFIG_APPROVAL_STALE` ile durur. İş türü bağlı kalır, başka hiçbir şey yazılmaz. *Yol:* yeni onayın verilmesini sağlayın, sonra aynı
  devam komutunu yeniden çalıştırın; komut güncel yapılandırmaya göre önizler.
- **Sohbet dosyalarınızı kendisi değiştirir ve henüz geri alma yoktur (beta.2.3, owner 379; 245 ve 245a'yı değiştirir).** İşçi kaydı kurulu
  olsa da sohbet, izin kipiniz ve politika içinde proje dosyalarını düzenler, komut çalıştırır ve bağlı MCP araçlarını kullanır; büyük ya da
  paralel iş `propose_work` plan kartına gider. *Etki:* standart kipte olağan dosya düzenlemeleri hemen yazılır ve değişiklik, düzenleme
  satırının altında en çok 40 satır olarak gösterilir (sürdürülen bir konuşmada yalnız satır görünür). Bir düzenlemeyi geri alan komut
  yoktur; sürüm denetiminizi kullanın. Var olan bir dosyayı bütünüyle yeniden yazmak
  (`write_file`) güncel içeriğin sürümünü ister. Model bu sürümü yalnız dosyanın tamamını tek sonuçta gösteren bir okumadan ya da kendi son
  bütün yazmasından öğrenir; arada bir teslim, komut ya da sizin düzenlemeniz olduysa yazma reddedilir ve model dosyayı yeniden okur.
  Kısmi okuma, başlıklar, arama ve çok uzun satırları kısaltılan, gizli karakter ya da (abonelik CLI'ında) maskelenen bir gizli bilgi içeren
  dosya sürüm vermez: böyle bir dosya ve tek okumaya sığmayan dosya yalnız `edit_file` ile değiştirilebilir. Codex aboneliğinde bu sınır
  yaklaşık 8 KB'tan başlar, çünkü Codex daha uzun sonuçların ortasını keser. Codex kendi tek betiğinde hem okuyup hem yazabilir; o zaman sürüm, model metne
  bakmadan okumadan yazmaya geçer ve Deckent bunu göremez. Sürdürülen konuşmada da dosya yeniden okunur. Eski iletiler özetlendiğinde dosya yeniden okunur. `edit_file` eski metnin
  güncel dosyada tam olarak bir kez geçmesini ister ve geri kalan her şeyi korur; bu yüzden başka yeri değişmiş dosyada da çalışır.
  Eski metin bulunamazsa araç dosyayı değiştirmez. Yeniden okunacak satır numaralarını verir ya da `read_file` ile arama önerir.
  İpucunda dosya içeriği yer almaz. `read_file`, CRLF ve CR satır sonlarını LF olarak gösterir. Birden çok satırı değiştirirken
  ipucundaki satır sonunu kullanın ya da satırları tek tek düzenleyin. `edit_file` satır sonlarını kendiliğinden dönüştürmez.
  İşçi teslimi yalnız dosyalar hâlâ planının başladığı içerikteyken yazılır. İki sınır kalır: son denetim ile yazma tek adım değildir, o çok kısa anda başka bir programın yazdığı kaybolabilir;
  ayrıca hiçbir şey dosyayı ayırmaz, sohbet düzenlemesi süren bir işçinin teslimini çakıştırabilir. Bu, düzenleme araçları için geçerlidir;
  kabuk komutu (örneğin `cat > dosya`) her program gibi yazar ve sohbetin okuduğu içerikle karşılaştırılmaz. *Önceki davranış için:* `terminal.directWork` ayarını `false` yapın (`/config`; yalnız bir kişi
  değiştirebilir). Sohbet o zaman düzenleme, kabuk ve MCP aracı sunmaz, MCP sunucusu başlatmaz; değişiklik isteği plan kartına dönüşür,
  hatayla ya da yanıtsız biten tur isteğinizle `/do` önerir. Satır modunda plan kartı yoktur.
  Bu ayarda tamamlanamayan ya da reddettiğiniz bir plan da `/do` satırıyla biter; doğrudan iş açıkken tur, isteği buraya yeniden yazmanızı,
  bir kısmı yapılmış olabilirse yalnız kalanı yazmanızı ister. Projenin ayarı kurulumun ayarını geçersiz
  kılar; bu yüzden şirket doğrudan işi kalıcı olarak politikayla kapatır: bu araçları ya da ayarın yazılmasını yasaklar. İşçi kaydı yoksa
  ayar hiçbir şeyi değiştirmez.
- **Claude ya da Codex aboneliğiyle çalışan sohbette komutlar (beta.2.3, owner 379).** Komutlar yalnız bu bilgisayardaki bir yalıtım alanında
  çalışır: bubblewrap ya da Landlock. Docker işçileri yalıtır, sohbet komutlarını değil. *Etki:* kullanılabilir yalıtım alanı yoksa ya da
  `terminal.shell.realm` ayarı `host` ise her komut reddedilir ve ret neyin eksik olduğunu söyler. Standart kipte her komut sorar; full-auto
  kipinde `git status` ya da `touch` gibi komutlar hemen çalışır, yorumlayıcılar ve paket yöneticileri (`node betik.mjs`, `npm test`) yine
  sorar. Abonelik sohbetinde tam erişim yoktur: tur başlamadan reddedilir. *Yol:* bubblewrap kurun (durumu `deckent doctor` gösterir) ve
  full-auto kullanın.
- **Sohbetin değiştirmeden önce sorduğu dosyalar (beta.2.3, owner 379).** Siz fark etmeden çalışan ya da başka bir aracı yöneten dosyalar standart
  ve full-auto kiplerinde sorulur: paket bildirimleri ve kilit dosyaları, CI tanımları, Git ve düzenleyici kancaları, `.vscode`, `.idea`, `.zed`, `.mcp.json`,
  her klasördeki ajan yönerge dosyaları ve güvenilen bir MCP sunucusunun komutunda ya da argümanlarında adı geçen dosya. Abonelik sohbeti
  bunları kendisi değiştiremez, plan kartı önerir. *Etki:* `scripts/`, `tests/` ve araç ayarları (`*.config.*`, `tsconfig*.json`, `.eslintrc*`,
  `*.sh`) gündelik koddur ve sorulmaz; ama sonra sizin kendi komutunuzla çalışabilir. Böyle bir betiğin ya da MCP sunucusunun içe aktardığı
  dosyalar izlenmez. Abonelik sohbetinde bir yorumlayıcıya ya da paket yöneticisine (`npm install`) verdiğiniz evet, onun yazdığı korumalı
  dosyaları da kapsar; böyle bir dosyanın adını değişkende gizleyen kabuk satırı o dosyayı yazmaz ve bunu söyler. Sohbet, eksik olan korumalı bir klasörü (örneğin `.vscode/`) oluşturmaz. *Yol:* böyle bir dosyayı çalıştırmadan önce
  düzenlemenin altında gösterilen değişikliği ya da sürüm denetiminizin farkını inceleyin; eksik klasörü kendiniz oluşturun ya da sohbete
  `mkdir` çalıştırtın.
- **Codex işçisinin yürütme hatası (beta.2.3).** Codex tur sırasında geçici bir hata bildirip bildirim sınırı içinde devam edebilir.
  Kimliği eşleşen ancak sonuç vermeyen başarısız araç çağrısı, tur öncesi yürütme hatası veya bildirim sınırının
  aşılması yalnız o denemeyi başarısız kılar. Maskelenmiş hata metni en fazla 200 karakterdir.
  Araç veya eklenti doğrulamasında ret aynı bağlantı ve CLI sürümü için geçerlidir. Eski kayıtlar nedeni ayırt etmez.
  Aynı programa ait gözlem varsa `deckent doctor` ve ilk kurulum bu reddi gösterir. `codex update` komutunu çalıştırın.
  Yeni sürümde ilk işçi araçları yeniden doğrular. Aynı sürümü yeniden kurmak reddi kaldırmaz.
  Bir etki belirsiz kaldıysa başlatılmış denemenin sonucu
  bilinmez ve o projenin defterinde havuz yerini tutar; diğer projelerin havuzları etkilenmez. `run inspect`, `deckent doctor`, durum satırı
  ve konuşma sonucun bilinmediğini ve yerin tutulduğunu söyler. *Çözüm (246a):* kişinin `deckent run cancel --scope <kapsam> --id <iş>`
  komutu, deckent işçinin bittiğini kanıtladığında yeri boşaltır: işçinin ortamı kendi PID ad alanında çalışır ve başlatıcısı (başlarken
  kaydedilen pid ve çekirdek başlangıç zamanı) bitmiş olmalıdır. Sonuç bilinmez kalır ve hiçbir şey yeniden denenmez. Bir MCP veya AI
  aktörünün iptali yalnız iptal eder; hâlâ çalışan bir başlatıcı veya artık başka bir sürecin tuttuğu bir pid yeri tutar; bu sürümden önce
  gönderilmiş bir iş başlatıcı kaydetmemiştir ve yerini tutar.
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
- **İşçinin bitiş nedeni kaydedildikten sonra geri dönmek (sürüm sınırı).** Host yerel bir işçiyi bitirdiğinde veya başarısız saydığında
  mühürlü olaylara bir `worker.end` kaydı yazar (işçi olayı sürüm 6: host'un kodu, işçiyi bir akış denetimi durdurduysa o denetimin adı, süre sınırı ve durmanın doğrulanıp doğrulanmadığı).
  Diğer bütün olaylar sürümünü ve baytlarını korur, eski kayıtlar okunmaya devam eder. Bu kayıttan önceki bir deckent sürümü böyle bir
  işçinin mühürlü olaylarını geçersiz okur; dökümü ve model satırı orada görünmez. Koddan okunmuştur, eski sürüm çalıştırılarak değil.
  *Çözüm:* yeni sürüme dönün; kaydın kendisi değişmez.
- **Fareyle kopyalama, kart kopyalama (Ctrl+Y ya da kart üzerinde sürükleme, alpha.59) ve `/copy [n]` terminalinizin pano dizisini
  (OSC 52) kullanır** ve yalnız bir Linux sözde-terminalinde kanıtlandı (katlanmış araç çağrısı satırına tıklama, alpha.59, yalnız
  süreç içi bir terminal testinde); fiziksel Windows Terminal, onun içindeki WSL, xterm, tmux ya da iTerm2'de denenmedi. Bazı terminaller bunu engeller
  (iTerm2'de "Applications in terminal may access clipboard" açılmalı; tmux'ta `set -g set-clipboard on`, `/copy` için ayrıca
  `allow-passthrough on` gerekir). deckent terminalin metni alıp almadığını soramaz; bu yüzden `/copy` "gönderildi" der, hiçbir zaman
  "kopyalandı" demez. Tek istek en çok 64 KiB taşır ve `/copy` en çok 99 yanıt geriye gider; daha büyük yanıt reddedilir, etkileşimli
  olmayan terminalde hiçbir şey gönderilmez. Sürükleyerek seçimde otomatik kaydırma ve çift/üçlü tıklama yok. Pencerenin
  genişliği değişince sarılmış bir paragrafın içinde başlayan ya da biten seçim başka karakterleri kapsayabilir; yeniden seçin. *Etki:* "… karakter
  panoya kopyalandı" ya da "… terminal panosuna gönderildi" sonrasında yapıştırma boş gelebilir. *Yol:* Shift'e (iTerm2'de Option) basılı tutup
  sürükleyerek terminalin kendi seçimini kullanın ya da `terminal.layout` değerini `inline` yapın. Tam pencere bölünmemiş düz giriş
  bağlantısı yazmaz (owner tercihi): orada bağlantı kart satırlarına bölünmüş bir OSC 8 bağlantısıdır; Ctrl+Y'yi ya da bağlantıyı bir kez
  bölünmeden yazan satır içi düzeni kullanın.
  Ctrl+Y başlığı, gövdeyi ve o anda görünen seçenek etiketlerini içerir; girdi değerleri (maskeli girdiler dahil) dışarıda kalır.
  Kart üzerinde sürükleme yalnız gövdeyi seçer; seçeneklerin fareyle seçimi ertelenmiştir.

- **arm64 yayımlanmıyor.** Kilitli bubblewrap paketi x86_64 için gelir; arm64 derleme kontrolü arm64 çalışma kanıtı değildir.
  *Yol:* x86_64 kullanın.
- **Henüz npm paketi yok.** Kaynaktan kurarsınız ([Başlarken](../README.tr.md#başlarken)).
- **Bazı kurulum mesajları yalnız İngilizce** (derleme ve yalıtım alanı hazırlığı mesajları çeviri var olmadan önce çıkar).
- **`deckent init` yalnız kurar.** İlk adım dildir; profil izinlerden önce cevaplanır ve kurulum oluştuktan sonra mevcut
  yapılandırma yolu üzerinden kaydedilir. Model, çalıştırma, iş ve talimat aşamaları ilk açılışa (`onboarding`) aittir; init bunları sormaz
  ve uygulamaz. `init --json` şema v2 kullanır: `phase` vardır, `firstJob` yoktur; `init --json --phase onboarding` yalnız okur.
  Etkileşimli ilk açılış ayrı bir entegrasyondur; faz belgesi tek başına o yolculuğun çalıştığını kanıtlamaz.
  `--yes --scope <kimlik>` yalnız yeni izinleri ve dili uygular; salt okunur kontrolleri veya kişi isteyen aşamaları uygulamaz, profili kaydetmez.
  Son kontrol yalnız kurulum aşamalarını bekler; ölçülmüş uyarılar görünür kalırken tamam sayılabilir. Tekrar `--yes`, bitmiş işi uygulamaz.
  Doctor iş yönlendirmesini kurulum aşamalarının değerlendiricilerinden türetir; ilk iş için `deckent` / `/setup` yolunu gösterir.
  Kurulum dili global kişisel varsayılan olarak kaydedilir; eski proje dil tercihleri önceliğini korur ve taşınmaz.
  Dil tercihi tek başına bağlantı yetkisi vermez. Sonradan değiştirilen dil, terminali kapatıp yeniden açınca uygulanır: `/exit` yazın, sonra `deckent` komutunu yeniden çalıştırın. Ayar sonucu bu adımı gösterir.
- **Kayıtlı kaynak ve yeni klasör.** Argümansız `deckent`, açıkça kaydedilmiş sağlıklı bir kaynak varsa TR/EN oturum kartı sunar;
  kabul ayrı proje politika/defter oluşturur ve güncel kaynak bağlantılarına geri alınabilir kullanım izni verir. Token kopyalanmaz.
  Eski projeler otomatik taşınmaz. Bir kişisel global kayıtta tek kaynak vardır; bozuk/kayıp kaynak yeni kimlikle değiştirilmez.
  Kaynak salt okunur SQLite görünümü WAL dahil yapılandırılmış toplam dosya sınırına tabidir; sınırda veya rollback journal'da kurtarma gerekir.
  `terminal attach --lease-revoke <proje> --apply` model iznini, `--detach <proje> --apply` bağ ve izni kapatır; veriyi tutar.
  Kaynakta `--unregister --apply` bütün bağlı projeler ayrılmadan reddedilir. Kaynak yedeği alınabilir.
  Tam hedef kaldırma envanteri geri alır; şifreli yedekten dönüş bunu yeniden açmaz. Hedefte `--scope <id> --preview` ve
  `--restore <proje> --expect <özet> --apply` ile güncel politika üzerinden yeni izin gerekir. Kaynağın kaydı bir kez uzlaştırıldıysa (yeniden başlatma veya taşıma sonrası) bu yol
  yalnız model iznini geri verir; `--revoke` veya `--detach` ile geri alınan bağlantı bu sürümde geri getirilemez.
  `--relocate --scope <id> --apply` taşımayı uzlaştırır; eski klasör duruyorsa başka yoldaki kopya reddedilir. Aynı yoldaki kopya taşımadan ayırt edilemez.
  Varsayılan layout yedekten sonra taşınabilir kalır; özel layout yolları aynen korunur. Başlamadan kesilmiş kaldırma yalnız yeni kişi
  onayı ve bütünüyle doğrulanmış boş etki deposuyla yeniden planlanır; eksik, bozuk veya etkisi başlamış kayıt kapalı kalır.
  API şablonu ayrı, sıfır hareketli scope hesabı açar; mevcut hesap sıfırlanmaz. Abonelik/yerel bağlantı için para kapısı yoktur.
  Bu yazar kanıtı Linux/WSL sentetik PTY ve yerel sahte modelle sınırlıdır; gerçek sağlayıcı, diğer platformlar ve monte sürüm kabulü ayrıdır.
- **Kurulumdan Docker Engine kurmak yeni** (alpha.48 I-D2; ilk açılış aşamasıdır, `deckent init` dışında, yalnız gerçek bir
  terminaldeki kişiye önerilir). Yalnız Docker'ın resmi apt deposundan, Docker'ın listelediği Ubuntu ve Debian sürümlerinde
  (2026-10-19'da kontrol edildi), deckent ile gelen Docker imza anahtarıyla kurar. Bilinmeyen gelecek kod adları reddedilir;
  deckent'i güncelleme veya Docker'ın güncel desteğini kontrol ederek elle kurma yolu gösterilir, eski sürüme eşlenmez.
  Geri kalan her durumda (yerel
  Windows/macOS, WSL'de Docker Desktop, Linux Mint gibi türevler, çakışan `docker.io`/`containerd`/`runc` paketleri, eski bir
  `docker.list`, ağ yok) yalnız sonraki adımı yazar. *Etki:* gerçek kurulum yalnız kayıt tutan sahte bir `sudo` ile
  prova edildi; deckent testleri onu hiç çalıştırmaz. Docker anahtarını değiştirirse apt depoyu yeni anahtar bir deckent
  güncellemesiyle gelene kadar reddeder (güvenli tarafta kapanır). Anahtar ve kaynak dosyaları `$TMPDIR` altında özel bir
  klasörde hazırlanır; reddedilen ya da yalnız yazdırılan bir çalıştırmadan sonra orada kalır. systemd'siz WSL'de motor
  kurulumdan sonra başlamayabilir; sonraki kontrol hizmetin durduğunu söyler. WSL'deki Docker Desktop denetimi Windows
  tarafındaki programa bakar (gözlenen bir düzen, belgelenmiş bir sözleşme değil). Terminal tanığı ret metni bu kurulumu
  henüz adıyla anmıyor. Kurulum sürerken pencere kapanır (sudo düz terminalde sorar) ve sonra yeniden açılır. *Yol:* yazılan komutları izleyin, hizmeti başlatın, `docker` grubu için oturumu kapatıp açın.

## Yalıtım

- **Docker görevleri, bellek sınırlarının %75'i kadar Node heap tavanı alır.** deckent `NODE_OPTIONS=--max-old-space-size` ayarlar;
  böylece Node tabanlı kontroller (ör. `tsc`) konteynerin belleğini kullanır. Görev komutu `NODE_OPTIONS`'ı kendisi ayarlarsa o geçerlidir;
  imajın kendi ortamında ayarlanan `NODE_OPTIONS` ise ezilir. Aynı konteynerdeki birden çok Node süreci sınırı paylaşır ve yine de
  sınırda durdurulabilir (çıkış 137).
- **Docker işçisi sanal makine değildir.** Host çekirdeğini paylaşır. *Etki:* çekirdek düzeyinde bir kaçışı deckent
  sınırlamaz. microVM yalıtım alanı planlıdır, yapılmadı.
- **Kodlama işçisinin kendi araçları deckent'in model giriş yolunun dışındadır.** Claude Code, Codex ve Cursor konteyner
  içinde kendi araçlarını kullanır. *Etki:* bu araç çağrılarına deckent'in çağrı başına onay pencereleri karar vermez; onları
  konteyner, çalışma kopyası ve teslim kapısı sınırlar. *Yol:* işçilere yalnız çalışma kopyasını ve işin gerektirdiği izinleri verin.
- **Ubuntu 24.04 ve sonrası yalıtım alanını engelleyebilir.** `kernel.apparmor_restrict_unprivileged_userns` `1` ise bubblewrap
  başlayamaz; deckent görünür biçimde Landlock'a düşer ve tam erişimli kabuk çağrılarını reddeder. *Yol:* bir yönetici
  bubblewrap'ı root sahipli `/usr/local/bin/bwrap` olarak, ona `userns` izni veren bir AppArmor profiliyle kurar
  ([Başlarken](../README.tr.md#başlarken)).
- **Yalnız Landlock olan bir host'ta büyük bir `.gitignore` klasörü kabuğu durdurabilir.** Landlock artık `.gitignore`'da adı
  geçen klasörlerde de bubblewrap gibi kimlik bilgisi dosyası arar; bu yüzden bu klasörler 20.000 girdilik sınırına sayılır
  (bubblewrap: 50.000). *Etki:* sınırı aşan bir projede kabuk çalışmaz, görünür bir nedenle reddedilir. *Yol:* bubblewrap'ı
  kullanılabilir yapın ya da büyük üretilmiş klasörleri proje klasörünün dışında tutun.
- **`prefer-sandbox` host yedeğinin zorlanan bir dosya sistemi sınırı yoktur.** Kapalı modlarda kullanılabilir yalıtım alanı
  yoksa çağrı host'ta çalışabilir. *Yol:* sınırlama gerekiyorsa `require-sandbox` seçin.
- **Kimlik bilgisi ve ev dizini gizleme sınırlıdır.** Ortak kayıt gh, Docker, kube, Codex, Git kimlik bilgileri ve yaygın
  bulut CLI'larını kapsar; gizleme 3 derinlikte ve 20.000 girdide durur. *Etki:* özel konumlar ve olağandışı dosya adları
  maskelenmez. *Yol:* böyle dosyaları yalıtım alanının gördüğü ev dizininin dışında tutun ya da ayrıca yalıtın.
- **deckent servisi yalnız başlatıldığı ortam adlarını görür (alpha.63.2).** Terminaldeki otomatik başlatma servise temel adları
  (yol, ev dizini, dil, kullanıcı, oturum veri yolu, Node'un CA dosyası), her `DECKENT_` adını, ajan ve CI işaretlerini, Docker
  istemcisi ve yerel CLI ev dizini adlarını, ayar alanlarının okuduğu adları, ajan kabuğunun `terminal.shell.environment` adlarını, bu
  projenin ana kasasına izin verilen adları ve kurulum ayarının `$DECK:` ile andığı sır adlarını geçirir; deckent'in alt süreçleri
  yalnız ihtiyaç duydukları adları alır, kişinin kendi editörü, giriş tarayıcısı ve kurulumdaki ilk commit hariç. *Etki:* ortam sır
  deposunda servis başladıktan sonra eklenen bir `$DECK:` referansı, izin ya da kabuk ortam adı ancak yeniden başlatmadan sonra etkili olur; başka bir devralınmış
  değişkene dayanan bir araç onu artık görmez. *Yol:* referans ekledikten sonra `deckent runtime restart`; şifreli dosya deposunu kullanın.
- **Sırrı yalnız kurulum ayarı adlandırabilir.** Proje ayarındaki (`.deckent/config.json`) bir `$DECK:NAME` referansı ayarın
  yüklenmesini `SECRET_REFERENCE_PROJECT_LAYER` ile durdurur; teslim commit'inin yazarı hiçbir ayarda referans olamaz
  (`SECRET_REFERENCE_LEAVES_HOST`). *Etki:* alpha.48'den önce `$DECK:` kullanan bir proje dosyası değiştirilene kadar yüklenmez.
  *Yol:* referansı kurulum ayarına taşıyın ya da düz değeri yazın.
- **Ortak ayar dosyasına yalnız kurulum katmanından yazılabilir.** Bu durum projeyi varsayılan kurulumla ev dizininizde
  çalıştırdığınızda, `DECKENT_GLOBAL_HOME` (yoksa `DECKENT_HOME`) projenin `.deckent` klasörünü gösterdiğinde veya bir üst
  klasördeki bağlantı ya da bind mount iki yolu aynı dosyaya çıkardığında görülür. Deckent dosyayı bir kez kurulum ayarı
  olarak okur. Projeye yönelik yazma önizlemeden sonra bile `CONFIG_LAYER_INVALID` ile reddedilebilir. *Yol:* tüm kurulumu
  etkileyecek bir değişiklik için kurulum yazma yetkisiyle `deckent config set <anahtar> <değer> --global` kullanın.
  Yalnız projeye özgü değişiklikler için proje ve kurulum ayar klasörlerini ayrı tutun.
  Ortak ayarlarda paketleri her Run için ayrı onaylayın. Mevcut bir kalıcı izni geri çekmek veya kesintiden kalan etkin
  olmayan kaydı kaldırmak için hem geri çekme hem de kurulum ayarlarına yazma yetkisiyle
  `deckent coding template --withdraw-dependencies --kind <kind> --scope <id>` komutunu çalıştırın.
  İşlem yarıda kalırsa aynı komut kimliğiyle (`--command-id <uuid>`) yeniden deneyin.
- **Durum klasörlerinin diğer adları.** Kurulum yolundaki veya taşınmış ev dizini gibi bir üst klasördeki simgesel
  bağlantı genel ayar klasörünü seçebilir. `/config` ve `model_roles` onarımı dahil, yetki denetiminden geçen genel
  yazmalar kimlik, yetki, kilit, yedek ve dosya değişimi için aynı gerçek yolu kullanır. Bağlantının hedefinin değiştiği
  saptanırsa yazma durur. Genel ayar onayı yalnız seçilen yol ve incelenen içerik için geçerlidir. Yol değiştiyse veya
  yolu kayda katmayan eski bir sürümden yükselttiyseniz değişikliği uygulamadan önce yeni isteği inceleyin.
  SDK’daki `saveGlobalConfig` da yolu denetler. Bu doğrudan dosya işlemi politika ve onay akışını çalıştırmaz.
- **Ayar klasörü taşınsa da yazma tamamlanabilir.** Deckent kilitlediği klasöre yazmayı sürdürür. Dosya değiştirildikten
  sonra yol değişirse `EFFECT_OUTCOME_UNKNOWN` görebilirsiniz. *Yol:* yazma sırasında klasörü ve üst klasörlerini taşımayın.
  Yeniden denemeden önce hem ilk klasörü hem güncel yolu kontrol edin.
- **Genel klasör değişirse işlem durur.** Sırlar, paylaşılan proje kaydı, MCP ve yönerge güveni, abonelik girişi, BeUser ve
  imaj derleme adımları yalnız işlem başlarken seçilen genel klasöre yazar. Bu klasör değiştirilirse veya ilk kartınız
  açıkken başka bir program klasörü oluşturursa işlem reddedilir. *Yol:* kurulumu kontrol edip işlemi yeniden hazırlayın.
  İptal ettiğiniz kart, yeni ve boş bir genel klasör bırakabilir.
  Birkaç açık kalır. Bir arka plan adımı silinen klasörü yeniden oluşturabilir. Linux yalıtımının okumasında ve macOS'taki
  okumalarda klasör denetimi ile okuma arasında kısa bir aralık vardır. Proje yönergeleri ikinci bir klasör denetimi olmadan
  okunur. Anahtar izni kaydedildikten sonra kilit bırakılamazsa yanıt izin yok diyebilir; gerçek durumu görmek için komutu
  yeniden çalıştırın. Genel klasör projenin kendi `.deckent` klasörüyse kurulum sır deposunu seçmez (`not-set`): kurulumdan
  önce `DECKENT_GLOBAL_HOME` için başka bir klasör verin.
  Şu adımlar sürerken genel klasörü kopyalamayın veya değiştirmeyin, çünkü üç denetim eksiktir. Yarıda kalan bir proje
  bağlantısı klasörün kopyasında tamamlanabilir. İlk kurulumda otomatik kayıt, sır deposu ayarlandıktan sonra klasörü yeniden
  seçer. ChatGPT bağlantısının kilidi yeni klasörde oluşabilir; işlemin kendisi yine durur.
  BeUser panelinin sınırlarında ve projenin MCP dosyasında son denetim ile yazma arasında çok kısa bir aralık kalır.
  macOS'taki sır yazma yolu yalnız Linux üzerinde fikstürle sınandı, Mac'te sınanmadı.
- **Linux bağlama noktaları ve kabuk yazmaları.** Yapay zekâ dosya düzenleyicisi ve Bubblewrap değişiklik aktarımı,
  yazmadan önce hedefi yeniden denetler. Korunan klasörlerin ve `installation/` gibi altlarına bağlanan etkin dosya
  sistemlerinin diğer bağlama noktalarını da denetler. Üstü başka bir bağlamayla örtülen klasör etkin sayılmaz.
  Landlock ve Bubblewrap hazırlık anındaki bağlamaları kullanır ve kabuğu başlatmayı reddedebilir. Komut boyunca
  bağlamaları sabit tutun. Sonradan eklenen bağlar sürekli izlenmez. Son denetimle dosya işlemi arasında yolun
  değiştirilmesine karşı güvence yoktur. Aktarım için proje dışında özel bir klasör gerekir. Genel klasör bağlantılı
  olabilir, ancak içindeki aktarım alanında simgesel bağlantılar kabul edilmez. Açık Bubblewrap durum yollarında
  simgesel bağlantı kabul etmez. Doğrudan makinede çalışan kabuk bu yalıtımdan yararlanmaz.
- **Tek dosyalı bir ayar klasörünün yedeği o dosyayı iki katman olarak arşivler.** Proje ayarı ile kurulum ayarı tek dosya olduğunda
  (yukarıdaki düzenler) bir yedek (v2 set) iki ayar yolunu ayrı ayrı okur ve dosyanın tamamını hem kurulum katmanı hem proje katmanı
  olarak arşivler. Geri yükleme proje katmanından bir proje ayarının tutamayacağı bölümleri (örneğin sır deposu seçimi olan `secrets` bölümü; diğer alanların içindeki `$DECK:` referansları çıkarılmaz) çıkarır, düzen
  ve yedek zamanlaması alanlarını yeniden yazar; yani bir projenin tutabileceği kurulum ayarları iki ayar dosyalı bir klasörde yine de
  proje dosyasına girebilir. İki ayar yolu tek dosyaya çıkan bir klasöre geri yüklemek de güvenli bir yol değildir: önce kurulum planı
  uygulanır, proje ayarı ondan sonra yayımlanır, bu yüzden ikinci yazma ilkini örtebilir. *Yol:* genel olarak güvenli bir yol
  yoktur; proje ayarı ile kurulum ayarı iki ayrı dosyaysa, böyle bir geri yüklemeden sonra ikisinden birini düzenlemeden önce proje
  dosyasını kurulum dosyasıyla karşılaştırın.
- **Reddedilen bir model kullanım izni bekleyen kirasını tutar.** Bağlı bir projeye model kullanımı vermek, hedefin ayarını yazmadan
  önce kayıtta bekleyen bir kira kaydeder. Bu ayar yazmalarından biri sonra reddedilirse (örneğin hedefin ayarı bu arada değiştiği
  için) bekleyen kira kalır. Kendiliğinden model kullanımı açmaz. Aynı izin yeniden çalıştırılınca onu ancak aynı komut, hazırlık ve
  profil denetimleri yeniden geçerse sürdürür. `deckent terminal attach --lease-revoke <proje> --apply` onu geri çeker.
  v3 bir kayıtta `deckent terminal attach --preview --scope <kapsam>` ayrıca izni yeniden veren `--restore` komutunu gösterir.
- **Sır kapısı Git geçmişini taramaz.** İş gönderilmeden önce işçinin aldığı her şeyi (çalışma kopyası, `.git` üst verisi,
  bağlamalar, görev girdileri, istem bağlamı) tarar ve bulursa reddeder; nesne deposundaki eski commit'ler taranmaz. Hariç
  tutmalar yalnız ayarda yazılı yollar ya da bildirilmiş bir bağımlılık ağacıdır, denetime yazılır ve çalışma kartında görünür.
  *Yol:* geçmişe girmiş sırları geçmişten çıkarın ve değiştirin; isteğe, istem metnine ya da `DECKENT.md`'ye asla kimlik
  bilgisi koymayın.
- **Bildirilmiş bir bağımlılık ağacına içerik kalıpları için güvenilir.** Görev profilinin `dependencyTree` olarak bildirdiği,
  gerçek yolu iş denemesinin çalışma alanı ve iş hedefi (work target) kopyasının dışında kalan salt okunur bir bağlama (örneğin
  `node_modules`) üçüncü taraf içeriktir (ayrı bir iş hedefi yoksa proje kökü o kopyadır; içindeki bağlama normal kurallarla
  taranır): içindeki kimlik bilgisine benzeyen metin (test
  verileri, tip tanımları, README'ler) reddedilmez, denetime yazılan istisna olarak geçer; `execution.secretGate.maxFileBytes`
  üstündeki yerel ikili dosya sınırlı pencerelerle okunur ve SHA-256 özetiyle listelenir. Başlığı yerel ikili olduğunu söyleyen
  bir dosyada özel anahtarlar ve sağlayıcı/bulut anahtarları reddedilir. Yasak listedeki dosyalar (`.npmrc`, `.env`,
  anahtarlar) ve yapılandırılmış sır değerleri orada da reddedilir; arşivler ve sınırı aşan başka her dosya yine taranamaz
  sayılır; büyük ikili dosyalar yalnız 1 MiB'lik pencerelerle okunur, pencereler arası taşıması (carry) sınırlanamayan
  (1 MiB'yi aşan) ya da gövdesinin herhangi bir yerinde arşiv taşıyan (sona eklenmiş zip, gömülü gzip) dosya taranamaz sayılır.
  Arşiv tespiti her biçimin en hoşgörülü yaygın açıcısını izler (gövdenin herhangi bir yerindeki zip bitiş kaydı, yazılı ofsetlerine bakılmadan;
  ayrılmış bayrak bitli gzip; işaretli tar sağlama toplamı), ama kapsayıcı başlığı olmayan sıkıştırılmış ya da kodlanmış veri (ham
  deflate, zlib, brotli, LZMA-alone, lz4, özel bir kodlama) makine kodundan ayırt edilemez: ikili dosyanın özet istisnası içinde geçer
  ve işçi onu bilinen bir ofsetten açabilir (örneğin Node'un kendi zlib'iyle). `maxFileBytes` sınırında ya da altındaki yerel ikili dosya bütün okunur ve arşiv yalnız dosyanın başında tanınır; böyle bir dosyanın ilerisine gömülü arşiv geçer (kapatmak esbuild gibi yaygın bağımlılık dosyalarını reddettirir; beta sürecinde her ofsetin taranmasına ve kilit dosyasına sabitlenmiş özet istisnalarına geçilir). Kalıp
  sonuçları dosya içeriğine göre ürünün `state/tree-scan-cache` alanında saklanır; değişen kilit dosyası (lockfile) ya da
  sürüm baştan başlatır, imzasız önbellek yalnız hangi istisnaların listelendiğini değiştirebilir, hiçbir kararı değiştiremez.
  Ağaç ana makinede taranır ve canlı, salt okunur bağlanır: taramadan sonra ana
  makinede yapılan bir değişiklik işçiye taranmadan ulaşır (her bağlamada olduğu gibi).
  *Etki:* bir bağımlılık paketine düz metin olarak konmuş gerçek bir anahtar işçiye ulaşır, yalnız istisna olarak görünür.
  *Yol:* yalnız güvendiğiniz bir kilit dosyasından kurulan ağaçları bildirin ve çalışma kartındaki istisnaları gözden geçirin.
- **Eşzamanlı işler aynı bağımlılık ağacının tek sır taramasını yalnız tek bir süreç içinde paylaşır.** Çalışma servisi aynı anda
  `execution.secretGate.maxConcurrentScans` taramaya izin verir; bildirilmiş bağımlılık bağlaması aynı kaynak, hedef, kilit dosyası
  baytları ve ayarlara sahip işler sürmekte olan taramayı bekler. Ayrı bir CLI `execute` süreci kendi taramasını yapar, okunabilir kilit
  dosyası olmayan bir bağlama hiç paylaşılmaz ve süren bir taramaya katılan iş, o taramanın kendisi gelmeden önce okuduğu dosyalara
  güvenir (taramadan sonraki her değişiklikle aynı pencere). Sınırlar artık işin kendi görünümlerine ve paylaşılan bağlamalara ayrı ayrı
  uygulanır. Yük altında süresi dolan tarama, deneme reddedilmeden önce deneme başına en fazla `maxTimeRefusals` kez yinelenir.
  *Yol:* büyük ağaçlar için `maxConcurrentScans` ya da `timeoutMs` değerini yükseltin; paralel CLI çalıştırmaları yerine servisi kullanın.
- **Sır kapısının ayar kuralı yalnız ayar türü dosyalara bakar.** Sıradan kaynak koduna yazılmış bir parola yakalanmaz.
  *Yol:* sırları bir sır deposunda tutun, kaynak kodda değil.

- **Yetki değişikliği terminaldeki bir kişiyi gerektirir.** Kapalı bir izin modunu açmak (aşağıdaki "Tam otomatik ya da tam erişimi açmak" maddesine bakın), bir secret'ı yazmak ya da silmek, secret
  deposunu değiştirmek veya (alpha.55.1) `deckent config set|unset`, terminalin `/config` penceresi, `init registry --apply` ya da
  `coding template --apply` ile korumalı bir ayarı değiştirmek, isteği yapan sürecin girişi ve çıkışı etkileşimli bir terminalde değilse ya da süreç bir yapay zekâ ajanı işareti
  taşıyorsa `AUTHORITY_WITNESS_REQUIRED` ile reddedilir; MCP aktörü her zaman reddedilir ve hiçbir şey karara bağlanmaz, denetime
  yazılmaz ya da değişmez. Zaten açık modlar arasında geçiş runtime servisinden geçer; servis, başlatma ortamı yapay zekâ ajanı ya da CI
  işareti taşıyan bir istek sahibi sürecin daha geniş bir moda geçişini reddeder. beta.2.2'den beri böyle işaretli bir süreç gerçek bir terminalde
  kendi modunu yine de daha sıkı yapabilir (mevcut moddan geniş olmayan bir mod, kayıtlı tam erişim başlangıç modundan yalnız
  standart, "düzenlemeleri de sor" kapatılmadan, oturumluk tam erişime geçiş hiçbir zaman); bu geçiş her geçiş gibi denetime yazılır. *Etki:* `echo ANAHTAR | deckent secret set AD`, bir betikten, boru hattından ya da `--json` ile
  `deckent config set <korumalı anahtar>`, bir betikten çağrılan SDK ve yapay zekâ araçları bu değişiklikleri artık yapamaz; bunlar
  için henüz bir onay isteği yolu yok. *Geçici çözüm:* `deckent secret set AD --main` (ya da `--project`; gizli istem),
  `deckent secret store`, `deckent config set <anahtar> <değer>` ya da terminalin `/provider`, `/config` ve mod değiştirmesini kendi
  etkileşimli terminalinizde kullanın.
- **Yeni kurulum kendi başlangıç yetkisini tanıksız kurar; sonradan değiştirmek tanık ister.** Yeni bir projede başsız
  `deckent init --yes` (ya da `init policy --apply`), ürünün sabit ilk çalıştırma politikasını ve bindings dosyasını yazar, kurulum
  ve proje kimliklerini oluşturur ve terminalde bir kişi olmadan şifreli depoyu seçmeyi dener. Geçişi, aynı kurulumun bir
  an önce yazdığı şablonun kendi `first-run-secret-switch` kuralı karara bağlar: ondan önce korunacak bir yetki yoktur ve içerik
  çağıran tarafından seçilmez, ürün tarafından sabittir. Profil ve mod yetkisi kişinin terminalde tanıklı ilk açılışına kadar
  beklemede kalır. Sonrasında `deckent secret store` (çalışma zamanı depo geçişi) bir yetki değişikliğidir ve yukarıdaki
  değişiklikler gibi terminal tanığı ister. Verilen bir profil (`deckent init apply --profile` ya da `init resume`) yalnız taşıdığı
  her kural şablonun kuran kişiye vereceğinin içinde kaldığı sürece tanıksız yayımlanır; daha genişi (sormadan izin verilen düzenleme
  ya da kabuk araçları, şablonun kendi v19 ve v20 kurallarını aşan MCP aktörü izinleri ya da herkese verilen izinler) etkileşimli terminal dışında, kanıt adımından ve herhangi bir
  yazmadan önce `AUTHORITY_WITNESS_REQUIRED` ile reddedilir. *Etki:* yeni bir projede ilk kurulumu çalıştırabilen kişi şablonun
  başlangıç yetkisini alır (fazlasını değil) ve bir ajan şablonla sınırlı verilen bir kurulumu gözetimsiz çalıştırabilir; daha geniş
  bir profil, `init policy --upgrade --apply` gibi hem terminal hem de kurulumun yerleşik listesinden hiçbir yapay zekâ ajanı işareti olmamasını ister. *Geçici çözüm:* ilk kurulumları
  kendiniz çalıştırın; daha geniş verilen bir profili kendi etkileşimli terminalinizde uygulayın.
- **servis soketi yalıtım alanındaki süreçleri reddeder, hesabınızın diğer süreçlerini değil.** deckent servisi kendi PID, mount ve
  user namespace'i dışındaki bir eşi reddeder, tam erişimli bubblewrap görünümü servis soket dizinlerini gizler ve Landlock
  yalıtım alanı hiç unix soketi açamaz. Hesabınızın yalıtım alanı dışında çalıştırdığı bir süreç (tam erişimli bir turda onaylanan host
  yalıtım alanı çağrısı, host'ta çalışan bir MCP sunucusu, başka bir ajan) sokete yine ulaşır ve yukarıdaki yetki değişiklikleri
  dışında her şeyi sizin adınıza yapar. *Geçici çözüm:* güvenilmeyen sunucuları ve ajanları bir yalıtım alanında ya da ayrı bir
  hesapta çalıştırın.
- **Kendi işletim sistemi hesabınızla çalışan bir yapay zekâ ajanı deckent onaylarıyla sınırlanmaz.** Onay ve denetim
  kayıtları hesabınızda duran bir anahtarla mühürlenir, etkileşimli terminal denetimi bir insanı değil bir terminali
  kanıtlar ve politika dosyasını hesabınız yazabilir. Hesabınız Docker ya da sudo kullanabiliyorsa böyle bir ajan pratikte
  her şeyi yapabilir. *Etkisi:* onaylar ve politika deckent'in kendi kum havuzundaki işçilerine karşı korur, sizin adınıza
  çalıştırdığınız başka ajanlara karşı korumaz. Denetim kontrol noktaları (`deckent audit verify`) değişen politikayı ya da
  üretici kümesini ve kesilen ya da silinen denetim kaydını gösterir; iki yerel geçmişin kendi hesabınızda birlikte geri
  alınmasını yalnız ayrı bir cihazda saklanan kontrol noktası dışa aktarımı yakalar. Ayrı bir onay kanalı, sabit bir denetim tabanı ve uzak karar tasarımı beta sürecinde ele alınır; donanım anahtarıyla
  imzalı politika ve onaylar beta sonrası gelir.
  *Çözüm:* başka yapay zekâ ajanlarını Docker ya da sudo yetkisi olmayan ayrı bir hesapta çalıştırın, deckent işçilerini
  kum havuzunda tutun.
- **Tam otomatik ya da tam erişimi açmak kişinin kendi terminalindeki eylemidir.** `deckent init policy --scope <id> --modes <liste>|none`
  kurulum sahibi için kipleri açar ya da kapatır; terminal de kapalı bir kipi açmayı önerir (`/mode` penceresi, `/mode start full-access`;
  Shift+Tab ve Alt+M kapalı bir kipi atlar) ve `deckent --full-access` de öyle. Her biri, süreci yapay zekâ ajanı ya da CI işareti
  taşımayan (kurulumun `cli.agentEnvironment` listesi ve CI işareti) etkileşimli bir terminal ister. İşaretli bir terminalde açma, sorusundan
  önce `AUTHORITY_WITNESS_REQUIRED` ile reddedilir. Zaten açık bir terminalde terminal açık kalır, önceki kip ve politika revizyonu geçerli
  kalır. `deckent --full-access` başlangıçta reddedilir (orada artık `TERMINAL_TTY_REQUIRED` demez) ve terminal oturumu başlamaz. Kipi
  işaretsiz bir terminalden açın. Yapay zekâ araçları, borular ve CI yapamaz.
  Uygulamadan sonra politika yeni bir `a-…` revizyonu alır; bu yüzden `deckent doctor` artık ona `first-run-template-v13` demez ve sonraki
  `init policy --upgrade` yalnız ekleyen yolu izler. Terminal tanığı kontrol eden terminaldir ve işaret denetimi sürecin ortamını okur:
  aynı UID'li bir süreç sahte pty üretebilir ya da işaret değişkenlerini silebilir (SEC-1 sınırı; bir Enterprise bileşimi daha güçlü tanık
  verebilir); yapay zekâ ajanının kabuğunu, ortamı geçerli işaret listesindeki (`cli.agentEnvironment`) bir ada sayılan bir değer
  verdiğinde yalnız tanık değil, ajan işareti ve CLI kart kapısı reddeder: boş değer sayılmaz, kırpılıp küçük harfe çevrildikten sonra `0`
  ya da `false` da sayılmaz; yalnız boşluktan oluşan değer sayılır. Bu komutun kişi denetimi ve kartı aynı listeyi okur: kurulumun listesi
  (kurulum liste vermezse yerleşik liste; kurulumun boş listesi de verilmiş sayılır); proje dosyası bu listeye ad ekleyebilir ama listeden
  ad çıkaramaz. Kurulum ayarının kendisi yine kısaltılabilir ve hesabınızdaki bir süreç kendi işaret değişkenini kaldırabilir ya da terminal
  taklit edebilir (SEC-1 sınırı); bu yüzden işaret hiçbir zaman güvenlik sınırı değildir.
  Bir kipi kapatmak kişinin kayıtlı tam otomatik seçimini bağlarda tutar ama geçerli kılmaz: her çağrı izni yeniden denetler.
- **Kendi kalıcı izninizi kaldırma.** Bu kaynak sürümünde `deckent policy grants --mine` listesi ve
  `deckent policy revoke <id>` sorusu kuralın tüm hedef ve kapsamlarını gösterir. `--scope` ile tek bir kapsam
  seçseniz bile kaldırma işlemi gösterilen tüm kapsamları etkiler. Kuralın tamamı güvenle gösterilemiyorsa kural korunur.
  Kural veya revizyon değişirse kaldırma durur. Yeniden karar vermeden önce güncel listeyi inceleyin. `--yes` soruyu atlar,
  kontroller ve terminal şartı sürer. Önizlemeye sığan kendi izin kuralınızı işaretli terminalde kaldırabilirsiniz.
  Politika yöneticisi büyük bir kuralını işaretsiz terminalde `deckent policy revoke <id> --scope <scope> --review`
  ile sayfa sayfa inceleyebilir. Kaldırmak için son sayfadaki parmak izini yazması gerekir. Gizli değer veya
  güvensiz karakter içeren kurallar gösterilmez.
- **Kişiye ayrılmış kararlar.** beta.2.1 için belgelenen on beş açığın on üçü bu kaynak sürümünde sürüyor.
  - Linux'ta servis soketine bağlanan süreç kapanır ve soket hâlâ canlı görünürken süreç kimliği servisin ilk `/proc` okumasından önce
    aynı hesabın başka bir süreci tarafından yeniden kullanılırsa servis, arayanın kişi kanıtı olarak yeni sürecin ad alanlarını ve
    terminalini değerlendirir.
  - Serviste karar yetenekleri açıkken, servis soketi üzerinden karar yeteneği olmadan gönderilen bir `allow` (bir kişinin gerçek bir
    terminalden gönderdiği de dahil), arayan onayın kapsamının üyesiyken kayıtlı kaynağın düz okuması yetkili bir yazının onarabileceği
    durumda tam olarak bu kodla başarısız olduğunda `INSTALLATION_IDENTITY_RELOCATED` ile durur; çünkü servis onayı, kararın yazma kabulü
    çalışmadan önce okur (onayın kendi `inspect` yetkisi denetlenmeden önce; bu yüzden bu yetkisi olmayan bir arayan da aynı kodu alır).
  - Aynı soket durumunda (serviste karar yetenekleri açık, karar yeteneği olmadan gönderilen bir `allow`), arayanın `inspect` yetkisi
    geçtiğinde, tam okuma bağlamı başarılı olduğunda, mevcut bütünlük anahtarı açıldığında, defter
    güncel sürümde olduğunda ve SQLite günlük modu değişikliğini uyguladığında servisin içteki `inspect` çağrısı defteri yazılabilir açar
    ve ayarlanan `storage.sqlite.journalMode` değerinden farklı bir günlük modunu kararın kendi `decide` ön denetimi çalışmadan önce
    değiştirir; bu yüzden sonradan reddedilen bir karar da defteri ayarlanan modda bırakır.
  - Bir karar, bir yenileme ve bir denetim yeni temel durumu (`deckent audit rebaseline`) önce kişinin yetkisini hiçbir şeyi onarmadan
    denetler, ardından tam yazma bağlamını yükler; aynı soket durumunda servis de bu yazma bağlamını içteki `inspect` çağrısından sonra
    ve kararın kendi onarımsız denetiminden önce yükler. Yüklenen bağlamın kendi `decide`, `renew` ya da yeni temel durum yetki denetimi
    çalışmadan önce (soket adımında kararın herhangi bir denetiminden önce) bu yükleme eksik ya da yarım kalmış bir kurulum kimliğini
    oluşturabilir ya da tamamlayabilir ve arayan kapsamın yazma üyesiyse kayıtlı kaynağı ya da bu klasörün bağlantısını onarabilir,
    defterde henüz bulunmayan bildirilmiş bir kapsamı şirkete kaydedebilir, kurulum bağını yükseltebilir ya da proje kimliğini
    oluşturabilir veya tamamlayabilir. Bir kararın ilk, yineleme ve son yetki denetimleri ile bir yenilemenin yetki denetimi aynı yazma
    bağlamını yeniden yükler, bu yüzden bu yazılar orada da olabilir; istek sonradan reddedildiğinde (örneğin yetki arada geri alındığında)
    kalırlar. Paylaşılan bir "bu oturum" cevabının son denetimi bağlamını onarım, yayımlama, sabitleme, kapsam kaydı, günlük modu
    değişikliği, anahtar oluşturma ya da onay, denetim veya süre dolumu satırı olmadan okur. İlk onarımsız denetim de defterin yanında
    hiçbir SQLite dosyası oluşturmaz: defter WAL modundayken `-wal` ya da `-shm` dosyası eksikse bu denetim defter dosyasını olduğu gibi
    okur; bu yüzden yalnız `-shm` dosyası eksik bir `-wal` dosyasında duran değişiklikler bu denetime girmez (tam bağlam onları okur) ve
    bu okuma sırasında başka bir sürecin defter dosyasına yazması ilk denetimin isteği reddetmesine yol açabilir.
  - Bir kararın son yetki ve oturum denetimi ile kararı kaydeden SQLite işlemi ayrı adımlardır: bu denetimden sonra ama işlemden önce geri
    alınan bir yetki ya da sona eren bir oturum kararı durdurmaz, çünkü işlem yalnız onay satırını ve komut makbuzunu yeniden denetler.
  - Aynı karara ait eşleşen komut parmak izi ve geçerli bir makbuzla yinelenen bir karar, karar verenin canlı oturumunu, kimliğini ve
    güncel yetkisini denetledikten sonra kayıtlı sonucu döndürür; yeni bir kararın dört göz kuralını, güvence alt sınırını, "bu oturum"
    korumasını ve boyut denetimini yeniden çalıştırmaz.
  - Bir kararın ya da yenilemenin yanıt boyutu sınırı (`service.responseMaxBytes` ya da istemcinin kendi sınırı) kayıttan sonra gerçek
    sonuç üzerinde yeniden denetlenir; bu yüzden boyutu yüzünden reddedilen bir yanıt, karar, yenileme, süre dolumu ya da denetim kaydını
    yazılmış bırakabilir.
  - Etkileşimli bir `deckent` terminalinin ilk açılış akışında (`onboarding`) işçi imajı izni, önizlemesinin değişmediği ve sürecin
    kontrol eden terminalinin hâlâ var olduğu denetlendikten sonra, süreç geçerli yapay zekâ ajanı işaret listesine
    (`cli.agentEnvironment`) göre yeniden sınıflandırılmadan yazılır. Bu liste terminal başladıktan sonra çalışan sürecin bir değişkeni artık işaret sayılacak biçimde
    değiştirilirse, aynı akışta sonradan değişmemiş bir önizleme, aynı kişi ve olağan yapılandırma yetkisiyle onaylanan izin yine de
    kaydedilir.
  - Bir kararın, yenilemenin ya da denetim yeni temel durumunun tam bağlamının ilk onarımsız denetimle aynı defteri gösterdiği denetimi,
    defter yolundaki dosya kimliğini (`dev:ino`) ilk denetimin okuduğu dosyadan değil, bu karşılaştırmada her iki taraf için art arda
    okur. Defter dosyası ilk denetim onu okuduktan sonra ve bu iki okumadan önce aynı yolda değiştirilirse (örneğin hesabınızın bir süreci
    başka bir dosyayı onun üzerine taşırsa), yeni dosya eylem defteri açana kadar yerinde kalırsa ve karşılaştırılan diğer alanlar
    (şirket, anahtar, defter ve politika yolları, aktör ve kapsamlar) aynıysa karşılaştırma geçer ve eylemin kendi denetimleri yeni dosya
    üzerinde çalışır; ilk denetimin sonucu o zaman eylemin artık kullanmadığı bir dosyaya aittir. İki okuma arasındaki bir değiştirme
    eylemi `RUN_CONTROL_BINDING_CHANGED` ile durdurur. Bir kararın ya da yenilemenin sonraki politika okumaları okudukları defteri bu
    karşılaştırmada okunan kimlikle karşılaştırır; bu yüzden ondan sonra yapılan bir değiştirmeyi yakalar, önce yapılanı yakalamaz.
  - Bir denetim yeni temel durumu kişi kanıtını (süreç geçerli listenin hiçbir yapay zekâ ajanı işaretini taşımaz ve kontrol eden
    terminalini korur) yalnız ilk onayı gösterilmeden önce, ilk onarımsız denetiminde ve yazma bağlamında yeniden denetler; hiçbir
    cevaptan sonra denetlemez. Bir onay açıkken bu liste sürecin bir değişkeni artık işaret sayılacak biçimde değişirse ya da süreç
    kontrol eden terminalini kaybederse, sonradan verilen bir onay, güncel politika yeni temel duruma hâlâ izin verdiği ve denetim durumu,
    denetim başının sıra numarası ve tam özeti, tam politika özeti ve tam üretici özeti o onay gösterildiği andakiyle aynı kaldığı sürece
    yeni temel durumu yine de kaydeder (CLI kartı bu özetleri 12 karaktere kısaltılmış gösterir).
  - Daha önce gönderilmiş bir "bu oturum" cevabını aynı komut kimliği ve içerikle yineleyen bir cevap, kart servis isteği hâlâ denetlerken
    kapandığı için kartını kapanmış bulabilir (beta.2.1'in eklediği konum ve kişi denetimleri, cevap kartına bakmadan önce çalışır). O
    zaman doğrulanmış geçmiş kararı "oturum izni doğrulanamadı" ile alır: onay doğrulanmıştır, ama cevap bu oturumun izninin hâlâ geçerli
    olup olmadığını göstermez. Kart açıkken böyle bir yinelemeyi yalnız kartın kendi kişisi aynı süreç kimliğinden gönderebilir; kart
    kapandıktan sonra aynı kişinin yetkili başka bir süreci aynı komut kimliği ve içerikle gönderebilir. Workline'da bir kartı yeniden
    cevaplamak yeni bir komut kimliği gönderir; bu yüzden böyle bir yineleme değildir. Aynı cevap beta.2.1'den önce de kart, servis ona
    bakmadan kapandığında oluşuyordu; beta.2.1'in önce eklediği denetimler bu aralığı uzatır. Ne sıklıkla olduğu ölçülmedi.
  - "Bu oturum" cevabı ilk karar veren süreç, sonucunu izin kaydedildikten sonra yetkisi son kez denetlenmeden alır: bu oturumun izni
    kaydedilirken kişi kanıtı ya da `decide` yetkisi değişirse sonucunu yine alır; o anda gönderilen aynı cevabın bir yinelemesi ise
    kendi son denetiminde reddedilir.
  - Açık bir şirket izninde `--full-access` hiçbir şey yazmaz; terminal sürecinin başlatma ortamını (`/proc/<pid>/environ` üzerinden
    okunur; bu yüzden işareti başlatmadan sonra kaldırmak denetimi geçirmez) geçerli listenin bir yapay zekâ ajanı ya da CI işaretine
    karşı ve kontrol eden terminalini denetler; bu başlatma kaydı okunamazsa açılış `AUTHORITY_WITNESS_REQUIRED` ile reddedilir.
    Hesabınızın kendi deckent istemcisini değiştiren ya da terminal taklit eden bir süreci, her işaret denetiminde olduğu gibi, bu
    denetimi yine de geçebilir. Kişinin kayıtlı tam erişim başlangıç modundan (`--full-access` olmadan) tam erişimle açılan bir
    terminal bunu yalnız şirket iznine dayanarak, açılışta bu denetim olmadan yapar. Her tam erişim turu ve çağrısı şirket iznini yine
    denetler ve denetim kaydına yazılır.

- **Native Node bağımlılık girdileri.** Seçili Git çalışma hedefinde npm v3 paketlerini kurun ve
  `package-lock.json` dosyasını commit edin. `deckent coding template --produce-dependencies` komutu
  `deckent-package-files.json` dosyasını yazar. Deckent çevrimdışı çalışır. npm arşivlerini commit edilmiş kilit
  dosyasıyla, kurulu dosyaları arşivlerin içeriğiyle doğrular. Varsayılan dizin `~/.npm/_cacache` konumudur.
  Başka bir `_cacache` dizini için `--npm-cache <dizin>` kullanın. Sonraki inceleme ve kabulde bu dizini kullanmak için
  yetkili operatör mutlak yolu `installation.npmPackageCache` ayarına yazar. Arşiv eksikse veya eşleşmiyorsa paket
  kurulumunuzu yeniden çalıştırıp tekrar deneyin. Liste npm kayıt dosyalarını ve test önbelleklerini dışarıda tutar.
  Kanıtlanan çalıştırılabilir bağları listeler ve mühürleme sırasında her sabit bağ adı için ayrı bir dosya oluşturur.
  Çıktıda tam listeyi ve her eşleşme satırını inceleyip üretilen listeyi commit edin. Listeyi üreten ve kabulde
  denetleyen Deckent aynı doğrulayıcıyı kullanır. Ortak bir uygulama hatası her iki denetimden de geçebilir.
  Kişinin onayı incelediği seçimi kayda geçirir.

  Yerleşimi `deckent coding template --connection <profil-id> --kind <tür> --node-dependencies` ile bildirin.
  `deckent coding template --inspect-dependencies` ile tam listeyi ve iki SHA-256 özetini inceleyin. Run kartı
  her kalıp eşleşmesinin yolunu, kuralını ve içerik özetini gösterir. Yol ve kural adı içeriğin güvenli olup
  olmadığını göstermez. Deckent’te kayıtlı olmayan gerçek bir sırrı onaylarsanız işçi onu okuyup model sağlayıcısına
  gönderebilir. Onayı reddedebilirsiniz. Kayıtlı sır, güvenli olmayan yol, okunamayan dosya, arşiv veya eksik tarama
  onayı engeller. İçerik veya eşleşen kurallar değişirse yeniden onay gerekir. Yetkili operatör geçerli yürütme
  yapılandırmasında `execution.secretGate.maxFileBytes` değerini yükseltebilir. Bu değişiklik aynı yapılandırmayı
  kullanan bütün taramalara uygulanır. Toplam bayt, dosya sayısı ve süre sınırları da geçerlidir.

  Mühürlü paket deposunun kurulum başına ortak sınırı 2 GiB’dir. Saklanan kopyalar, özel hazırlama alanları ve
  yarım kalmış kopyalar bu sınıra dahildir. Yeni kopya sığmadığında Deckent sınırı, kullanılan alan hesabını ve
  gereken bayt sayısını gösterir. Yetkili kişi `deckent config set --global` ile
  `installation.sealedPackageStoreMaxBytes` değerini yükseltebilir. Doğrulanmış bir kopya alan sınırında da yeniden
  kullanılabilir. Deckent saklanan kopyaları korur.

  Her kabuk denetimi kendi onayından geçer. İşçi salt okunur `node_modules` bağını ve geçici dosyalar ile önbellek
  için kendi sınırlı `/tmp` alanını kullanır. Kaydedilen bağlama yerini ve özetleri görmek için inceleme komutuna
  `--run <id>` ekleyin. Denetimleri çalışma kopyasından çalıştırın. Dosya sistemi modül önbelleği olan Vitest için
  `--configLoader runner --no-cache --fsModuleCachePath /tmp/vitest-fs` kullanın. Gerekli bir denetim çalışmazsa
  nedenini belirterek `not-run` olarak kaydedin. Kayıp kopya veya değişen kilit dosyası yeni kabul gerektirir.

- **Yeniden kullanılabilir paket onayı.** Projede
  `deckent coding template --allow-dependencies --kind <tür> --scope <id>` komutunu çalıştırın. Yapılandırma ve
  çalışma hedefi yetkisi bulunan, terminalde doğrulanmış bir kişi tam listeyi ve her kalıp eşleşmesini inceler.
  İzin, aynı kurulum, şirket, kapsam, proje, Git hedefi ve profil içindeki tam sürüm için geçerlidir. İzin yoksa
  paket onayı Run kartında alınır. Her Run ve Attempt kendi yetki kontrollerinden geçer. Yanlışlıkla onaylanan
  kayıtsız bir sırrı sonraki yetkili işçiler okuyabilir ve model sağlayıcısına gönderebilir.

  İşe özel onay, paket incelemesi için en fazla 16.384 UTF-16 birimi alır. İncelemenin tamamı bu sınırı aşarsa
  yetkili bir kişi yukarıdaki yeniden kullanılabilir izni verebilir. Bu izin olmadan iş o listeyle başlamaz.
  Yalnızca plan ve incelemenin toplamı sohbet kartının 65.536 birimlik sınırını aşarsa sohbet onay kaydı açmadan
  durur. Kendi yetkinizle `deckent do --scope <scope> --request "<request>"` veya `/do <request>` komutuyla yeni
  bir istek başlatın. Onay istenirse paket risk uyarısını ve tüm eşleşme satırlarını `/approvals` ya da
  `deckent approval inspect` ile okuyun.

  Yetkisi süren onaylayan veya kapsam yöneticisi izni geri çekebilir. Bu izne dayanan sonraki kabul ve paket
  açılışı durur. Çalışan süreçler ve geçmiş kanıt korunur.
  `deckent coding template --inspect-dependencies --scope <id> --run <id>` kayıtlı kararı ve varsa sürümün
  sonlandırılma nedenini ve zamanını gösterir. Son kontroller, yönetilen politika yazıcısı ve kurulumun yönettiği,
  seçili ve listelenebilir sır deposuyla sıralanır. Proje kasası değişiklikleri, dış depoya yönetim yolu dışından
  yapılan yazımlar, elle dosya düzenleme ve süreç ortamı değişiklikleri bu sıranın kapsamı dışındadır.

  Yetkili Git kaynağında doğrulanan değişiklik, sonlandırma olayı yazılınca onay neslini kalıcı olarak bitirir.
  Uyumsuz bir revizyona sabitlenmiş istek kendi başına reddedilir. deckent değişikliği doğruladıktan sonra
  kayıt yazılmadan kesilirse ve yeniden denemeden önce onaylı sürüm geri gelirse, güncel politika ve sır
  kontrolleri geçildiğinde aynı sürüm kullanılabilir. Kaynak değişik kalırsa yeniden deneme reddedilir.
  Sonlandırma kaydından sonra eski sürüme dönmek yeni bir onay gerektirir.
- **İşçi, proje talimat özetini ancak bir kişi güvenince görür.** Bir çalışma, Git çalışma hedefinin kökündeki tek bir proje talimat dosyasının
  özetini alır (varsayılan `.deckent/worker-instructions.md`; ya da `AGENTS.md`, ya da hiçbiri; `execution.workerInstructions.source`).
  Yapılandırılmış bir iş hedefi varsa dosya klasörden değil, hedefin temel ref'inin gösterdiği commit'ten okunur (alpha.54): commit
  edilmemiş ya da değiştirilmiş kopya hiç kullanılmaz, yalnız klasörde olan dosya yok sayılır; bağlantı, alt modül ya da ağaç olmayan
  üst dizin güvensiz diye dışarıda kalır. Güven klasöre, ref'e ve dosyanın içeriğine bağlıdır: aynı baytlar başka bir ref'te ya da
  klasörün kendisinde kendi güvenini ister; bir ref'te güveni geri almak başka bir ref'in güvenini bırakır. Commit gösterilir
  (`status`, kart ve işçi isteminde `ref@commit`) ve kaydedilir ama karşılaştırılmaz; bu yüzden aynı baytlarla ilerleyen dal güvenilir
  kalır. alpha.53'te verilen güven (klasör ve içerik) o klasörün aynı baytlı her ref'inde yine sayılır: alpha.54 güven klasörünü ilk
  açtığında bu eski kayıtların listesini mühürler. Sonradan verilen klasör ve içerik güveni (yapılandırılmış hedef yokken klasörün
  kendi dosyası için ya da terminalde) hiçbir ref'i açmaz. Bir ref'te güveni geri almak o ref'in güvenini ve onun alpha.53 güvenini
  bitirir, klasörün kendi güvenini korur. Yapılandırılmış hedef yoksa klasördeki dosya eskisi gibi okunur ve güven klasöre ve içeriğe bağlıdır. *Etki:* dosyayı güvenmeden önce commit edin; commit etmediğiniz değişiklik işçilere ulaşmaz. alpha.53'e
  dönülürse alpha.54'te bir ref için verilen güven görülmez ve yeniden sorulur. O içerik için `deckent coding instructions trust` kişinin kendi terminalinde onaylanana kadar işçiler yalnız görev metnini alır;
  `run create`, MCP ve `--json` çıktısı `WORKER_INSTRUCTIONS_WITHHELD` uyarısını taşır, `/do` ve kuyruk kabulleri bu uyarıyı göstermez.
  Dosyadaki her değişiklik güveni yeniden düşürür. Git olmayan hedefte özet yoktur (açık no-op).
- **Talimat dosyalarını işçiden gizlemek gizlilik sağlamaz.** Codex keşfi, ön kontrolde gizli yoklamalarla kanıtlanan sıkı yapılandırma
  anahtarlarıyla `disabled` olur; anahtarlar yalnız Codex 0.163.0'da doğrulandı, Codex güncellemesinden sonra yeniden yoklayın
  (sessizce yok sayılan bilinmeyen anahtar çalışmayı değil yoklamayı düşürür). Cursor'da kapatma bayrağı yok, bu yüzden checkout seyrektir:
  `AGENTS.md`, `CLAUDE.md`, `.agents`, `.claude`, `.codex`, `.cursor`, `DECKENT.md` ve işçi dosyası işçinin klonunda yoktur; tutulan yama
  tam checkout'la aynıdır. Nesneler klonda durur (`git show HEAD:AGENTS.md` çalışır). Gizlenen yol listesi proje başına yalnız şablonun
  `invocation.discovery.hiddenPaths` alanıyla değiştirilir; bunun için henüz CLI yoktur. `.claude`, `.codex`, `.cursor` ve `.deckent`
  zaten yamalardan dışlanıyordu. Kuyruk doğrulaması tam ağacı korur. Herhangi bir işçinin bu talimat yollarından birini değiştirmesi,
  görev kapsamı dosyayı ya da klasörünü `dir/**` biçiminde adlandırmıyorsa teslimde reddedilir (`PATCH_INSTRUCTION_SURFACE_WRITE`);
  görevin kendisi kabul edilmiş görünür, yalnız teslim ya da kuyruk bileti reddedilir.

## Sağlayıcılar ve abonelikler

- **Claude aboneliğiyle sohbet (A62, araçlar alpha.63'ten beri):** `/model`, mevcut yalıtılmış Claude CLI bağlantısıyla API bütçesi olmadan akış, konuşma geçmişi ve iptali kullanır. alpha.63'ten beri CLI'ın kendi araçları kapalı kalır; yalnız deckent'in araçlarıyla, deckent'in onay, yalıtım alanı, politika ve denetim sınırında çalışır. Kendi hesabınızla Anthropic’in değiştirilmemiş binary ve giriş akışını kullanırsınız. deckent OAuth/oturum token’ını toplamaz, okumaz, saklamaz veya aracılık etmez; profili başka kimliğe devretmez, kullanımı paylaşmaz, satmaz veya başkası adına faturalamaz. Mevcut kişi şahidi ve delegasyon kontrolleri korunur. [Anthropic koşulları](https://code.claude.com/docs/en/legal-and-compliance). Linux fixture/PTY, yazar kanıtıdır; gerçek hesap erişimi ve montajlı sürüm kabulü ayrıdır.

- **Docker abonelik işçileri (alpha.64, owner 2026-11-08).** Claude için Docker abonelik işçisi yok: deckent artık yerel Claude CLI girişini
  okumaz ve token'ını konteynere aktarmaz ([Anthropic koşulları](https://code.claude.com/docs/en/legal-and-compliance)). Yeni Claude Docker
  şablonları ve hazırlanmış profiller reddedilir; mevcut bir Claude Docker şablonu çalışma kabulünde `NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE` ile
  reddedilir. *Geçici çözüm:* şablonu `deckent coding template --connection <profil>` ile token'sız işçiye bağlayın. Codex Docker işçisi artık
  girişi almaz: CLI'si yer tutucu bir değeri loopback ara katmanına gönderir; denemenin host aktarıcısı token'ı ve hesap kimliğini yalnızca iki
  Codex yolu için ve kabul edilen modelle ekler, CONNECT tüneli yoktur. Aynı konteynerdeki diğer süreçler (işçinin araçları, bir prompt
  enjeksiyonunun çalıştırdığı her şey) deneme boyunca bu ara katmana hâlâ ulaşabilir ve aynı iki yoldan aboneliği harcayabilir; token'a asla
  ulaşamaz: yer tutucu CLI sürecine bağlı değildir, çünkü Codex'in `auth.command`'ı alt sürecine özel bir kanal sunmaz (yalnız komut, argümanlar ve
  çalışma dizini; stdin kapalı) ve istemci başına bir kez, tek bir `codex exec` içinde iki kez çalışır. Host aktarıcısı bu harcamayı sınırlar:
  Deneme başına aynı anda tek model çağrısı (`POST responses`) ve en çok `maxRequests` aktarılmış istek (kayıt verisi). İstemcinin yanıt bitmeden kestiği model çağrıları `maxAbandoned` (4) sınırına sayılır; sınır dolunca denemenin model çağrıları da aynı biçimde reddedilir. Fazlası
  `NATIVE_RELAY_LIMIT` ile reddedilir. Tek model çağrısını meşgul tutan bir süreç CLI'yı durdurabilir; CLI bu durumda denemesini görünür biçimde
  başarısız eder. Aktarıcı yalnızca girişin sahibi olan kişinin (servisin çalıştığı hesap) ya da varsayılan devredilmiş kullanımla (`ai`, `models connect`
  çıktısındaki gibi) o kişinin AI'ının kabul ettirdiği çalışmalara hizmet eder; başka bir kişinin çalışması ya da onayı olmayan bir sınıf (sistem iş
  yükü) kabulde ve dağıtımdan önce yeniden `NATIVE_SUBSCRIPTION_OTHER_PERSON` ile reddedilir ve bunun yerine API anahtarlı bir bağlantı kullanabilir. Abonelik girişleri kişiler arasında paylaşılmaz; bunu genişletmek owner kararıdır.
  codex-cli 0.167.0 ve sahte bir kaynakla kanıtlandı; gerçek hesapla yürüyüş açık.
- **ChatGPT'nin iki girişi var.** Codex CLI girişi (alpha.63) Claude gibi araçlı sohbeti, işçileri ve Brain'i çalıştırır; tarayıcı girişi
  (SIWC) notuyla betada kalır ve işçisi hâlâ Docker ister.
- **İlk kurulum ve yeni klasörler (A62):** kişinin tanığıyla tamamlanan sıfır kurulum, global kayıt yoksa kaynak olur. Eski kurulum otomatik
  kaydedilmez. Kurulu klasörde `deckent terminal attach --register --scope <id> --apply` çalıştırıp kaynağı onaylayın; sonra yeni klasörde `deckent` açın.
  Var olan kaynak kaydı korunur. `--unregister` sonrasında aynı kişinin başka bir kurulumu onun yerine kaydolabilir: kaldırılmış kayıtta
  hiç proje yoksa yeni kurulum bunu kendisi yapar, varsa `--register` çalıştırın; kart ilgili klasörleri gösterir. Yeni kayıt eski proje listesini bırakır; eski kaynaktan
  ayrılmış projeler bundan sonra deckent ile geri açılamaz, yedeklenemez ve kaldırılamaz (`PROJECT_ATTACHMENT_CHANGED`). Önce onları yedekleyin veya kaldırın.
  Daha önce deckent ile kaldırılmış bir proje yeni kaynağa bağlanabilir.
- **Sağlayıcı giriş menüsü:** **Claude ile giriş** ve **ChatGPT ile giriş (Codex CLI)** kişinin CLI akışını
  kullanır; bağlandıktan sonra Claude'un model satırları bağlantıyı adıyla gösterir (Claude aboneliği). Bağlanırken doğrulama yapılmaz:
  ilk kullanıma kadar kapsam ve modelin satırı hazırlığın ilk kullanımda doğrulanacağını söyler. Ayrı tarayıcı SIWC yolu Codex CLI bağlantısı değildir. İlk abonelik onayı varsayılan olarak size ve AI aktörlerine
  açıktır; bağlı MCP istemcileri aynı AI kimliğini kullanır. Yalnız kendinize daraltabilirsiniz; arka plan/system ayrı onay ister.
  **API anahtarıyla bağlan** gizli giriş, depo, izin ve ücretli çağrı bütçesini korur. Gerçek hesap girişi ve Windows Terminal
  kabulü birleşik sürüm yürüyüşünü bekler.
- **npm ile kurulan Codex CLI (beta.2.1):** Linux x64'te doğrulanan global `@openai/codex` yerleşimi,
  `<prefix>/bin/codex`, paketteki `bin/codex.js` başlatıcısı ve platform paketindeki
  `vendor/x86_64-unknown-linux-musl/bin/codex` dosyasını kullanır. Bağlantı seçilen yolu saklar ve yerel programı
  kullanmadan önce yeniden doğrular. Yalıtılmış CLI süreci paketten yalnız bu programı görür. Yerleşiminiz farklıysa
  paket içindeki yerel program dahil, doğruladığınız bir Linux x64 ELF çalıştırılabilir dosyasını
  `deckent models connect --connection codex-cli-subscription --executable <yol>` ile doğrudan seçebilirsiniz.
  Grubun yazabildiği npm kurulumlarında otomatik seçim reddedilir. Doğruladığınız bir program dosyasını `--executable` ile seçin.
- **Codex CLI aboneliği (alpha.60):** Brain, yalıtılmış `codex-cli-subscription` bağlantısıyla kendi Codex CLI'nizle (ChatGPT planı)
  da planlayabilir; her seferinde tek `codex exec` turu. Giriş: `deckent models login --connection codex-cli-subscription` (`codex login`'i
  deckent'e ait kendi dizinine, `headless/logins/codex`, çalıştırır; `--config-dir` ve `--executable` başka bir giriş dizini ya da ikili
  dosya seçer; `--sso` yoktur). Sonra `deckent models connect --connection codex-cli-subscription --executable <yol> --config-dir <dizin>
  --delegate system` bağlar: `--executable` yoksa PATH'teki ilk `codex`, `--config-dir` yoksa Brain'in kendi girişi kullanılır;
  `--delegate none|ai|system|ai,system` sizden başka kimin girişi kullanabileceğini belirtir (verilmezse önceki seçiminiz kalır). Bağlamak
  işçi imajı istemez: araçsız tek çağrının (örneğin BeUser) etkinleştirilmesi işçinin hazır olduğunu kanıtlamaz. Bağlı native
  işçi için `deckent coding` içinden profili bulun; `deckent coding template --connection <profile-id>` ya da
  `deckent init registry --scope <id> --provider <cli-id> --connection <profile-id> --kind coding --pool <pool-id>
  --execution-slots <n> --in-flight-slots <n> --preview` ile bağlayın. Hazırlık/F08 kontrolleri sürer.
  İmaj kurup yeniden bağlama yalnız uygun Docker etkinleştirmesi içindir; Claude Docker reddedilir. Claude
  bağlantısıyla aynı bubblewrap, onay ve giriş başına tek süreç kuralları geçerlidir (aşağıda), kota ChatGPT planınızınkidir; deckent kendi
  çalıştırdığınız bir Codex oturumunun yenileme kilidini gözlemez. *Etki:* Codex çıktısı yanıttan fazlasını gösterdiğinde
  deckent süreci durdurur, ama CLI'nin bildirdiği olaylara tepki verir; bu etkiden önce bir engel değildir: salt okunur korumalı alan ve
  deckent'in yalıtım alanını zaten çalışmış olabilecekleri sınırlar. Model adı Codex'in bildirdiği değil, deckent'in verdiği addır ve adım gerçek
  bir Codex turuna karşı ölçülmedi. Başarılı girişi Codex işçisinin kullanılabilir olduğunun kanıtı saymayın.
- **Claude aboneliği:** Claude Code işçisi kendi Claude girişinizle çalışır. alpha.55'ten beri Brain (`/do`'nun arkasındaki planlayıcı)
  da yalıtılmış `claude-cli-subscription` bağlantısıyla kendi Claude aboneliğinizle planlayabilir. Brain kendi, deckent'e ait giriş
  dizinine (`headless/logins/claude`, yedeğe girmez) `deckent models login --connection claude-cli-subscription` ile giriş yapar,
  sizin `~/.claude` dizininiz kullanılmaz; `--config-dir` başka bir dizin seçer. Terminalin `/provider` penceresi de aynısını yapar
  (alpha.60): önce giriş dizinini gösterir, terminali CLI'ın kendi girişine devreder (Ctrl+C durdurur; kayıttaki süre sınırı bitirir; beta.2.2'den
  itibaren kendi menü eylemi "Mevcut girişi bağla (yeni giriş yok)" deckent dizinindeki mevcut girişi, gösterdiği kabuk satırı `deckent models connect --connection claude-cli-subscription` gibi yeni giriş olmadan bağlar;
  sizin belirttiğiniz dizin yine giriş yapar, CLI yolu `--config-dir`),
  bağlar, sonra sizden başka kimin bu girişi kullanabileceğini sorar (ilk bağlantı varsayılanı siz + AI; bağlı MCP istemcileri
  aynı AI aktörüdür; yalnız kişiye daraltabilirsiniz, system ayrı onay ister). Yalnız deckent'in bubblewrap
  korumalı alanının çalıştığı yerde (Linux ve WSL) çalışır, bkz. [çekirdek katmanlar](#çekirdek-katmanlar); yoksa `/provider` Claude
  giriş satırını bu nedenle devre dışı gösterir ve yerine kullanılabilecek sağlayıcıları listeler. Alpha.62 metin sohbetini
  ekledi; alpha.63'ten beri abonelik sohbeti politika ve onayla deckent araçlarını kullanır. CLI'ın yerleşik araçları kapalı
  kalır; deckent MCP köprüsü doğrulama sonrasında kullanılabilir. *Korumalı alan yoksa yol:* Anthropic API anahtarı kullanın.
- **Deckent durum dizini dışındaki abonelik giriş klasörü yalıtılmış tek seferlik model çağrılarına açıktır.** `deckent models connect --config-dir`
  olağan ön denetimden geçen klasörü kabul eder. Yönetilen araçlı sohbet ve işçiler deckent durum dizini içinde bir giriş ister.
  Sahibin terminalinde `deckent models login --connection <bağlantı>` komutunu `--config-dir` vermeden çalıştırın. Ardından aynı modeli
  `deckent models connect` ile yine `--config-dir` vermeden bağlayın.
- **Terminal sohbeti bir model bağlantısı ve ücretli API için bütçe ister.** Claude ve ChatGPT (Codex CLI) abonelikleri deckent araçlı sohbetini sağlar;
  kapsam bütçesi olmadan ücretli API turu reddedilir. *Yol:* `/provider` içinde Claude veya ChatGPT ile giriş
  yapın ya da orada API anahtarı bağlayıp bütçe koyun ve `/model` seçin.
- **Codex abonelik işçisi, kayıtlı koşularda araç yolunda değişiklik üretmedi; bir Claude işçisi teslimi bir kayıt kurulumunda belgeli.** Abonelik işçisinin CLI'ı
  bilerek salt okunur çalışır ve dosyaları yalnız deckent'in araçlarıyla değiştirir. Codex: beta.1.2 kayıt kurulumundaki üç yazma
  denemesi (2026-11-12) dosya üretmedi: ilkinde okuma çağrılarının ardından hata oluştu, diğer ikisinde işçi olayı görünmeden ret
  kaydedildi; oradaki daha sonraki paralel deneme de reddedildi. Gerçek hesaplı bir beta.2 kurulumundaki bir koşuda (2026-11-16)
  işçi hiçbir yazma aracı çağırmadı ve çalışma alanının salt okunur olduğunu bildirdi. Claude: beta.1.2 kayıt kurulumunda bir işçinin dosyası çıkış koduyla kabul edilip teslim edildi (README'deki üçüncü
  kayıt); o koşunun araç çağrıları dökümden doğrulanmadı ve beta.2'de kayıtlı Claude işçisi koşusu yok. Kaynak okuması, bir koşuda görülmedi:
  beta.2'de Codex yolunda işçi koşusu dokuzuncu araç çağrısında biter (Claude yolu doğrulanmadı).
  beta.2.1’de işçi talimatı v6, işçiye iş alanında deckent araçlarını kullanmasını ve reddedilen ya da
  bekleyen çağrının gerçek sonucunu bildirmesini söyler. Köprü, her biri 1 MiB olan 128 çağrı çerçevesi ayırır.
  Bunlar yapılandırılmış bütçe sınırlarıdır. İncelenen çalışma ağacında `node_modules` yoktu, bu yüzden ona bağlı kontrol komutları orada çalışamadı; işçinin `npm` ve `node` komutları, yalnız etkileşimli terminaldeki kişinin
  cevaplayabildiği bir kart ister ve bu bekleme işçinin kendi süresinden yer. İşçisi başlamadan bekletilen bir iş, iptal edilene kadar
  (`deckent run cancel`) girişin tek yerini tutar; o sırada aynı girişle sohbet ve planlama durur.
- **Yerel işçi okuma sınırı.** beta.2’de `service.responseMaxBytes` 1 MiB’ı aşarsa yerel CLI işçileri başlayamaz.
  beta.2’de sınırı 1 MiB’a ayarlayın ve servisi yeniden başlatın. Bu ayarla servis cevapları 1 MiB ile sınırlanır. beta.2.1, servis aktarımında ayarlı sınırı kullanır ve yerel işçinin okuma aracı sonuçlarını 1 MiB ile sınırlar.
  Hazırlık için [ilk işçi denetimine](ai-install.tr.md#hazırlık-ve-kurulum) bakın.
- **Yapay zekânın önerdiği iş kabul edilir ama başlamaz (beta.2; beta.2.1’de düzeltildi).** Sohbetteki yapay zekâ ya da
  MCP üzerinden bağlanan bir yapay zekâ istemcisi iş önerip siz kartı onayladığınızda iş kabul edilir ve listelenir, ama servis onu ilerletmez (sohbet durumu depoya alınmamış geçici bir kaynak denemesiyle gösterildi;
  MCP durumu kaynak okumasıdır; ikisi de kurulu sürümde denenmedi). İşi bunun yerine terminalde `/do` ya da `deckent do --request` ile başlatın.
- **Docker'sız abonelik işçisi (alpha.63, R8b; yazar kanıtı, gerçek hesap ve BeUser kabulü açık).** Bağlantınıza bağlı Claude ya da Codex
  CLI işçisi deckent'in bubblewrap yalıtım alanında çalışır; bu yüzden `execution.docker` olmayabilir. Linux (ya da WSL) ve bubblewrap gerekir,
  yoksa işçi reddedilir (`HEADLESS_ISOLATION_UNAVAILABLE`). Düz Docker işçileri ve ChatGPT tarayıcı girişi (SIWC) işçisi Docker ayarı ve imaj
  ister (`EXECUTION_NOT_CONFIGURED`). *Etki:* kurulumdan ikinci sağlayıcı eklemek (`work.profile-add`) hâlâ işçi imajı ister;
  `deckent coding template --connection <profil> --image <kimlik>`, `execution` Docker ayarı taşımıyorsa imajı yok sayar; kurulum profili
  önizlemesi imajsız şablonu reddeder (`INSTALLATION_PROFILE_ADAPTER`). *Yol:* ikinci sağlayıcı ya da Docker işçisi için `/setup`'ta Docker'ı
  ve imajını kurun.
- **/provider ve /model son araç doğrulamasını gösterir.** Aboneliğin hazır işareti, bir sohbet turunun son kaydettiği doğrulamadır; ekranda
  süre dolunca düşmez ve CLI'ın kendi giriş dosyası yazmalarını saymaz. Her tur ve her işçi çalışmadan önce yeniden doğrular. *Etki:* ekrandaki
  "doğrulandı" şu an yapılmış bir kontrol değildir; sonraki tur yine tipli bir nedenle durabilir.
- **`deckent doctor` Codex'i güncellediğiniz hâlde yeniden güncellemenizi isteyebilir.** Doctor CLI'ı başlatmaz. Kurulu Codex programına ait
  geçerli bir denetim kaydı yoksa, örneğin güncellemeden hemen sonra, işçi şablonunda kayıtlı sürümü karşılaştırır. Yeni iş ise kurulu
  sürümü kendisi denetler. `codex --version` en az doctor'ın istediği sürümü gösteriyorsa bu satırı yok sayabilirsiniz. İş başlarken denetim
  yapılamazsa kayıtlı sürüm kullanılır ve iş, eski CLI nedeniyle yine reddedilebilir.
- **Model metni araç satırının iki yanına bölünebilir (alpha.63, R5d; owner 2026-11-06).** Ekrandaki gizli bilgi filtresi bir metin
  bloğunun son kelimesini tutar, çünkü bir sırrın başı olabilir; bu bağlamı araçlar arasında korumak güvenlik tabanıdır (Astra 3030).
  Beta.2.4'ten beri cümlesini bitiren kelime (`.`, `:`, `!`, `?`, `,`, `;`, `…`) araç satırından önce yazılır. Yalnız böyle bitmeyen ya da
  hâlâ bir sırra dönüşebilecek son kelime araç satırından sonra gelebilir. Metnin kendisi değişmez; filtre yalnız ne zaman gösterileceğine karar verir. Alpha.64 giriş anahtarını `~` ile başlatır; böylece normal
  bir cevabın son harfinin rastgele anahtarın ilk base64url harfiyle çakışıp maskelenmesi düzelir. Sır filtresinin bağlamı korunur.
- **Brain planı ve işçi raporunun sizin dilinizde olması istenir, garanti edilmez (alpha.63, D4).** Brain şablonu v5 (v6 korur) ve işçi rapor talimatı
  başlıkları, görev metnini, ölçüt açıklamalarını ve rapor özetini sizin dilinizde ister; JSON anahtarları ve kimlikler değişmez. Gerçek
  modellerde ölçülmedi. *Etki:* model yine İngilizce cevap verebilir; deckent model metnini çevirmez.
- **Sohbet oturumunun dili bir ayar önerisinin mühürlü özetine ulaşmaz (beta.2.2).** `--lang` ile açılan bir terminal oturum dilini her
  sohbet turuyla gönderir: yanıt dili, sohbetteki bildirimler, öneri kartları ve bir `propose_work` planı (Brain isteği ve mühürlü özeti) bu
  dili kullanır. Bir `propose_setting` kartının Ayrıntılar altındaki ve `/approvals` içindeki onay özeti onay kaydına kurulum dilinde bir kez
  yazılır ve o dilde kalır. *Etki:* bir ayar kartının bu satırları sohbetten farklı bir dilde olabilir. *Yol:* kurulum dilini ayarlayın (`deckent config set language '"tr"' --global` ya da `'"en"'`).
- **Her görevin WorkClass'ını Brain seçer (F2-11, 2026-11-08).** Brain şablonu v6 her WorkClass'ın planlama açıklamasını kayıttan
  okur ve uyan en dar sınıfı ister; çalışmadan önce görevin büyüklüğünü denetleyen bir kural yoktur, bir türün bağlaması (`coding` →
  `feature`) yalnız varsayılandır. *Etki:* model yine daha geniş bir sınıf seçebilir; o zaman daha dar bir sınıf (örneğin `small`) için
  tanımlı ajan bağlanmaz. Plan kartı, siz onaylamadan önce sınıfı ve bağlanan ajanı beceri sürümleriyle gösterir.
- **Önerilen sınıfın altı notu ilk modele göre verilir (alpha.63).** Her etkin model plan yapabilir; plan yapan model önerilen sınıfın
  altındaysa plan kartı ve `deckent do` not düşer. Abonelik kota reddinden sonra izin verdiğiniz API modeline devam edildiğinde
  (`continueBilling`) not, devam modeline göre değil ilk seçilen modele göre verilir.
- **Git deposunu görmeyen işçi (R9o) yeniden üretilmedi.** Owner yürüyüşünde bir deneme `.git` varken "not a git repository" bildirdi;
  hermetik işçi kabuğu kontrolü (yalıtılmış görünümde `git rev-parse --is-inside-work-tree`) geçiyor. *Etki:* neden bilinmiyor. *Yol:* görürseniz
  çalışma kimliğini ve işçinin stderr çıktısını saklayıp bildirin.
- **Abonelik kimlik bilgisi yolu seçilen yürütmeye bağlıdır.** Bağlı Claude/Codex işçileri girişi CLI'ın kendi alanında
  tutar; deckent token'larını okumaz. Claude Docker reddedilir. Codex Docker gerçek token'ı host aktarıcısında tutar;
  Cursor sınırlı kimlik bilgisi kopyasını korur. Aynı hesap riski ve izinli aktarıcıdan abonelik harcaması dahil alpha.64
  sınırları yukarıdadır. Bütün yollar için token kopyalanır ya da hiç okunmaz denemez.
- **Ayrı ChatGPT tarayıcı girişi (SIWC) sohbete açıktır; onun işçisi hâlâ bekletilir.** Alpha.56 terminal sohbeti ve deckent'in kendi
  özellikleri için kişi girişini açar (`/provider` → ChatGPT ya da kendi terminalinizden `deckent models connect --connection
  chatgpt-login`). Oturum yalnız sizin yerel şifreli deponuzda durur: Linux ya da WSL, bu bilgisayarın yerel diskinde yalnız sizin
  açabildiğiniz (0700) bir klasör. Paylaşılan ekip sunucusu, ağ paylaşımında ya da `/mnt/c` üzerinde bir depo veya başka
  kullanıcıların açabildiği bir klasör tarayıcı açılmadan reddedilir; `deckent doctor` klasörü ve düzeltmeyi (örneğin
  `chmod 700 <klasör>`) gösterir, deckent izinleri kendisi değiştirmez. macOS ve yerel Windows henüz desteklenmiyor. Her proje
  için bir giriş; OpenAI plan sınırını sorgulama yolu sunmadığı için deckent yalnız kendi 30 günlük kullanımını gösterir. MCP ile
  bağlanan araçlar planı ham API olarak kullanamaz. Codex app-server yalıtılmış işçide çalışır; host app-server yolu reddedilmiştir.
  Gerçek binary ile N1 kanıtına kadar işçi etkinleştirmesi HOLD'dur (`SIWC_APP_SERVER_AUTH_UNAVAILABLE`, neden `activation-hold`);
  eksik yalıtım tipli rettir, host/token dosyası alternatifi yoktur. Bekletme sürerken hiçbir çalışma bu yola atanmaz ve Codex
  işçisi mevcut bağlantısıyla çalışır; bu yola dondurulmuş bir çalışma çalışma alanı veya konteynerden önce `launch-refused` ile kapanır.
  OpenAI belgeleri Codex app-server komutunu ve WebSocket taşımasını deneysel olarak işaretler; deckent'in sabitlenmiş binary
  ve taşıma için sınır kanıtı sağlayıcının üretim desteği veya bu birleşime özel uygunluk onayı değildir ve desteklenmeyen
  birleşim kimlik doğrulamalı işten önce tipli retle durur. *Yol:* desteklenen mevcut bağlantıyı kullanın; girişin
  başarılı olması Codex işçisinin kullanılabildiğini kanıtlamaz.

- **SSH üzerinden ChatGPT girişi dönüş portunu yönlendirmeyi ister.** CLI ve terminal giriş URL'sini gösterir, ancak dönüş
  hâlâ deckent'in çalıştığı makinenin loopback adresine gelir; cihaz koduyla giriş yolu yoktur. *Yol:* tarayıcınızın
  makinesinden o dönüş portunu yönlendirin ya da deckent host'unda yerel giriş yapın.

- **Aboneliklerden API modeline otomatik geçiş yok.** Bir abonelik penceresi tükendiğinde deckent kendiliğinden ücretli bir API'ye
  geçmez. İstisna: bağlanırken devamı açıkça etkinleştirip bir API modeli seçtiğiniz ChatGPT girişi, doğrulanmış plan sınırında o
  modelde bütçenizden devam edebilir; her geçiş gösterilir ve kaydedilir, izin geri alınabilir. Geçici hatalar ödeme yolunu asla
  değiştirmez. Claude aboneliği asla geçmez.
- **İşçi kota beklemesi.** Sıfırlanma zamanı otomatik bekleme sınırını (`runRuntime.quotaRecovery.maxWaitMs`, varsayılan 5 saat)
  aşıyorsa deckent hemen size sorar. Bekleme sonunda otomatik devam mümkün değilse deckent size sorar ve çalışmayı kendiliğinden
  iptal etmez. Beklemeyi seçerseniz yalnız bu çalışma sıfırlanma zamanına kadar bekleyebilir.
  Seçiminiz ortak kanal engelini uzatmaz ve sınırı aşan sıfırlama için otomatik devam izni vermez. Yükseltmeden önce verilmiş
  yanıtlarda deckent, varsa ilk denemede kaydedilen sınır aşımı bilgisini kullanır. Bugünkü ayarlardan geçmiş sınırı hesaplamaz.
  Yalnız kişi yanıtlayabilir.
  Son kota bağı serbest bırakıldığında soru kapanır. Operatörün ayrıca koyduğu durdurma korunur. Eski bir sürümde bağı kaldırıldığı
  halde sorusu açık kalan çalışma için `deckent run resume` kullanın. alpha.55 öncesinde bekletilmiş bir çalışma o zaman mühürlediği süreyi korur (eski
  varsayılan 7 gündü). *Yol:* `deckent run resume --quota wait` ya da `deckent run resume --quota next-candidate` ile cevaplayın ya da
  bir API modelini kendiniz bağlayıp seçin.
- **Doğrulanmış yayımlanmış fiyatı olmayan uzak model kilitlidir.** Zhipu GLM Çin, fiyatları CNY olduğu için kilitli kalır.
  DeepSeek yayımlanmış tepe fiyattan kesinleşir ve üst sınır olarak etiketlenir. *Yol:* fiyatı olan ya da yerel bir model kullanın.
- **Başka bir makinedeki model sunucusu kayıtlı bir fiyat ister.** Düz `http` yalnız bu makinede (`127.0.0.1` ya da `[::1]`)
  kabul edilir. Uzak bir HTTPS OpenAI uyumlu sunucu, o modeli kapsayan yayımlanmış bir fiyat satırı ya da `connect.tariff`
  taşıyan kayıtlı bir katalog satırı varsa bağlanır; kullanılabilir koşul yoksa reddedilir (`MODEL_CONNECT_PRICE_REQUIRED` ya da
  `MODEL_CONNECT_TARIFF_UNVERIFIED`), fiyat asla tahmin edilmez. *Yol:* fiyatıyla bir katalog satırı kaydedin ya da model
  sunucusunu bu makinede çalıştırın.
- **Codex model kanıtı işçinin nasıl çalıştığına bağlıdır.** Yeni bir bağlı abonelik işçisinde deckent, gelen WebSocket
  yanıtlarında sağlayıcının bildirdiği modeli sabitlenen adla karşılaştırır. Başlangıç ve bitiş adları eşleşirse sonuç
  `verified`, farklı bir ad ya da Codex'in model değişikliği bildirimi varsa `substituted` olur. Bu bilgi kurulu CLI'ın
  tanılamasına dayanır ve sağlayıcının iç yönlendirmesini kanıtlamaz. Biçim değişirse, akış HTTPS'e (SSE) geçerse, tanılama
  sınırı aşılırsa ya da token toplamı tutmazsa kanıt eksik kalabilir. Farklı ad veya model değişikliği bildirimi yoksa model
  `unverified` görünür. İş ölçütlerini karşılıyorsa kabul edilir, ancak sormadan teslim edilmez. Okuyucu, istem ve yanıt içerikleri dahil
  tanılama satırlarını atar. Eski profiller kayıtlı kanıt türünü korur.
  Eski bir deckent sürümü, yeni kanıt türüyle başlamış işlerin kaydını okuyamaz. Claude Code model başına kullanım bildirir.
  **Docker'da** Codex çözdüğü modeli konteyner içindeki kendi oturum günlüğüne yazar. deckent ilk turun modelini o
  günlükten okur (sınırlı, bağlantı izlenmez; konteynerden yalnız model ve Codex sürümü çıkar) ve `client-reported` ("istemci beyanı")
  kaydeder. İstenen model, tam kimliğiyle ya da katalogdaki bir adıyla, bu etiketle ölçütlerine göre kabul edilir; başka bir ad
  `client-reported-mismatch` okunur ve deneme bir insan için tutulur; ad yoksa eskisi gibi `unverified` kalır ve ölçütlerine göre kabul
  edilir. İşçi bu günlüğü değiştirebilir; bu yüzden sonuç hiçbir zaman `verified` olmaz ve ikame hatası sayılmaz. Codex adları Codex
  0.163.0'dan ölçüldü. Cursor
  yalnızca oturum başında modelin görünen adını bildirir: katalogun seçilen model için kaydettiği ad `start-name-matched` okunur ve
  ölçütlerine göre kabul edilir; katalogun başka bir model için kaydettiği ad `substituted` okunur ve başarısız olur; ad yoksa ya
  da bilinmiyorsa `unverified` okunur ve deneme bir insan için tutulur, sessizce kabul edilmez. `selection: provider` taşıyan Cursor
  katalog girdisi (`auto`) model seçimini Cursor'a bırakır ve `provider-chosen` okunur; model eşleşmesi iddia etmez. *Etki:*
  istemci beyanı ya da eşleşen ad, Claude'un model başına kullanımından zayıf kanıttır; kendi günlüğünü değiştiren bir Docker Codex işçisi
  başka bir modeli gizleyebilir.
- **Cursor model yeniden adlandırması o modeldeki tüm Cursor denemelerini tutabilir.** Paketli adlar Cursor 2026.10.19-6bbf2c4
  sürümünden ölçüldü; işçi imajı kurulu Cursor sürümünü kaydeder ama sabitlemez. Bir güncelleme modeli yeniden adlandırırsa, katalog
  adları yeniden ölçülene kadar o modeldeki her Cursor denemesi `unverified` diye tutulur. *Yol:* `cursor-agent -p --output-format
  stream-json` ile yeniden ölçün ve güncel bir katalog kaydedin.
- **Codex ve Cursor işçileri çalışmaları hakkında daha az şey bildirir.** Codex denemesi turlarını ve ölçülen token'ları (yeni girdi,
  önbellek okuma, önbellek yazma, çıktı ve akıl yürütme) gösterir; abonelikle çalıştığı için maliyet göstermez. Cursor
  denemesi türetilmiş tur (asistan mesajı sayısı; sağlayıcı sayısı değil), token, süre ve araç çağrılarını gösterir; abonelikle
  çalıştığı için maliyet göstermez. *Etki:* emek ve maliyetleri Claude Code ile karşılaştırılamaz. *Yol:* teslim edilen sonuca göre
  değerlendirin.
- **Cursor'ın paketli kataloğu kendi kaydettiğiniz ölçülmüş bir tohumdur.** `deckent models catalog register --seed
  cursor-cli-subscription` ve ardından etkinleştirme; `composer-2.5`, `claude-opus-5-thinking-high`, `claude-sonnet-5-thinking-high`
  ve `-xhigh`, `gpt-5.6-sol-high` ve `-xhigh` ile `auto` modellerini kabul eder. İşçi yalnız etkin bir `native-cli` katalog
  kanalıyla kabul edilir. *Diğer modeller için yol:* bir katalog yazıp `deckent models catalog register --file` ile kaydedin.
- **deckent sağlayıcı tarafındaki ayarları göremez.** OpenRouter için "Prevent overrides" eklenti ayarını ya da OpenRouter kredi
  sınırınızı göremez. *Yol:* ilk ücretli çağrıdan önce ikisine de kendiniz bakın.
- **Yarıda kalan bir bağlantıyı yeniden çalıştırmak bıraktığını tamamlamaz (beta.2.1).** Kataloğu değiştiren bir bağlantı, bu kapsamdaki
  diğer etkin modelleri yeni katalog revizyonuna taşır. Yarıda kalırsa bir model eski revizyonda açık kalabilir. Aynı bağlantıyı yeniden
  çalıştırmak yalnızca kendi adımlarını tamamlar (örneğin kendi modelinin eksik profilini ya da etkinleştirmesini); o diğer modeli taşımaz.
  Bağlantı tamamlanınca sonucu, bağlanan kanalda geride kalan ve kendi görme izninizle başarıyla okunan her modeli
  `deckent models activate …` komutunun gerektirdikleriyle adıyla verir: CLI ve terminalin sağlayıcı penceresi komutu gösterir, `--json`
  ve MCP değerlerini verir. Her satır, sonuca eklenmeden hemen önce kendi izninizle yeniden okunur (satırlar ortak bir anda denetlenmez):
  bir model yalnızca bu doğrudan okuma onu hâlâ aynı etkinlik revizyonunda açık gösteriyorsa ve güncel bağlaması gösterilen katalog
  revizyonu ile özete hâlâ sahipse adıyla verilir; ret, okunamama ya da herhangi bir fark onu dışarıda bırakır.
  Önceki bağlantının neden durduğunu söyleyemez. Önceki bağlantı kendi denetim kaydından önce durduysa o kayıt eksik kalır. Diğer
  kanalların modelleri orada adıyla verilmez; `/model` görebildiklerinizi gösterir. MCP üzerinden daha uzun sonuç yapılandırılmış yanıt
  boyutunu aşabilir: bağlantı yine tamamlanmıştır, ama çağıran sonuç yerine `MCP_RESPONSE_LIMIT` alır. *Yol:* adı verilen
  `deckent models activate` komutunu çalıştırın. `MCP_RESPONSE_LIMIT` sonrasında modelin etkinliğini (`inspect_model_activation`) ve
  güncel bağlamasını (`inspect_model_binding`: komutun gerektirdiği güncel katalog revizyonu ve bağlama özeti) okuyun ya da `/model`
  kullanın.
- **`-` ile başlayan bir bayrak değeri `deckent models activate` ve `models connect` tarafından reddedilir.** Kapsam, sağlayıcı ve
  model kimlikleri `-` ile başlayabilir; ama komut satırı ayrıştırıcısı `-` ile başlayan ayrı bir argüman değerini (`--scope -ops` ya da
  `--model -m` gibi) bayrak sanar ve `CLI_USAGE` ile reddeder, bu yüzden böyle bir kimlik için gösterilen etkinleştirme komutu
  çalışmaz. Böyle bir kimliği yalnızca içeren bir değer, örneğin `models connect --reference provider@1/-model@1`, kabul edilir. *Yol:*
  SDK `admitModelActivation` çağrısını kişi olarak işaretsiz bir terminalde yapın. `/model` panelinde önce Kapat sonra Aç da çalışır,
  ama yalnızca kayıtlı etkinliğin bağlama özeti hâlâ güncel olanken; değilse Kapat `MODEL_ACTIVATION_BINDING_CONFLICT` ile reddedilir
  (panel Aç'ı yalnızca kapalı bir model için sunar). MCP `admit_model_activation` bir yol değildir: terminal tanığı ister, MCP bunu
  veremez.
- **alpha.48'den önceki MCP güveni bir kez yeniden sorulur.** Proje ve yerel MCP sunucularının güveni proje klasöründen
  deckent genel köküne taşındı; bir depo artık güveni kendisiyle getiremez. alpha.48'den önce güvenilen bir sunucu kartını
  bekler (`mcp list` nedeni `trust-moved`); `deckent mcp approve <ad>` terminalde kartı gösterir (`--yes` atlatmaz), terminal
  dışında `MCP_APPROVAL_NEEDS_TERMINAL` ile reddedilir. Veri
  klasöründeki eski `integrations/mcp-trust.json` yerinde kalır ve güven olarak hiç okunmaz. *Yol:* terminalde ilk kullanımda
  kartı yanıtlayın ya da bir terminalde `deckent mcp approve <ad>` çalıştırın; sonra isterseniz eski dosyayı silin.
- **Proje MCP dosyası yalnız birkaç ortam değişkeni okur.** Proje `.deckent/mcp.json` içindeki `${VAR}` yalnız `HOME`, `USER`,
  `LOGNAME`, `LANG`, `LC_ALL`, `TZ` ve `TMPDIR` okur; başka bir ad yazılı varsayılanını ya da boş okur, kimlik bilgisi taşıyan
  bir değer sunucuyu reddettirir. Bilinen kurulum sırlarıyla karşılaştırma henüz yok (yalnız kimlik bilgisi kalıpları).
  *Yol:* başka değişken isteyen bir sunucuyu yerel ya da kullanıcı kapsamına koyun (`deckent mcp add`).
- **Proje MCP güveni proje dışında bir genel kök ister.** `DECKENT_GLOBAL_HOME` (yoksa `DECKENT_HOME`) projenin içini
  gösterirse proje ve yerel sunucular `trust-store-unavailable` gösterir ve hiç başlamaz. *Yol:* `DECKENT_GLOBAL_HOME`'u
  projenin dışına yöneltin.
- **Bir MCP sunucusuna güvenmek terminaldeki bir kişiyi ister.** `deckent mcp approve` ve yerel ya da kullanıcı kapsamına
  `deckent mcp add` kartını yalnız gerçek bir terminalde gösterir; pipe, CI ya da bir yapay zekâ aracından reddedilir
  (`MCP_APPROVAL_NEEDS_TERMINAL`) ve `--yes` artık kartı atlamaz. *Yol:* betikten sunucuyu `--no-approve` ile ekleyin; ilk kullanımda sorar.
- **`deckent mcp import` seçilen istemcinin bütün sunucularını alır.** Terminalde istemciyi seçersiniz; tek tek sunucu seçimi
  henüz yok. İçe aktarılanlar güvenilmeden kalır. *Yol:* içe aktarmadan sonra `deckent mcp remove <ad>`.
- **OAuth ile MCP sunucuları desteklenmiyor.** Streamable HTTP sunucuları OAuth olmadan çalışır. *Yol:* yerel bir stdio sunucusu ya da
  OAuth gerektirmeyen bir HTTP sunucusu kullanın.
- **Sağlayıcı anahtarları ana kasada (kurulum) ya da proje kasasındadır; ana kasa anahtarı bir projede yalnız izinle kullanılır.**
  Terminal dışı `deckent secret set` için `--main` ya da `--project` gerekir; proje anahtarları `.deck` dosyası ister (yalnız
  referans); ana kasa anahtarı proje başına izin ister (solo terminalde kart ya da `deckent secret grant AD --scope S`). İzin bütün
  projede geçer: `--scope` kararın verildiği ve kaydedildiği kapsamı adlandırır, anahtarın kullanıldığı yeri daraltmaz (owner B1-6). *Sınırlar:*
  alpha.50'ye dönüşte izin tabanı kalkar (eski sürüm ana kasa anahtarlarını eskisi gibi kullanır, proje kasasını görmez). Native
  macOS'ta ve Windows'ta terminal tanığı yok: ilk kullanım kartı çıkmaz, `secret grant` orada reddedilir (Linux terminali ya da yönetici
  izin verir). İlk kullanım anahtar kartı yalnız Linux'ta, solo kurulumda, kişinin kendi terminalindeki akışlı sohbette görünür. Ajan
  turları bunun dışına çıkamaz: tam erişimli bir ajan turu yalnız gerçek açık yalıtım alanında çalışır (host alanı orada reddedilir) ve kasalar
  oradan erişilemez; ajanın kendi yetki komutları her modda kişinin kartını sorar (bir yorumlayıcının satır içi programı metni ürünü
  adlandırdığında sayılır; karakter kodlarından ya da kodlamalardan kurulan program metni tanınmaz — sınır açık yalıtım alanı ve kasa
  tabanıdır). Kalan sınır ajan turlarının dışındadır: kişinin kendi
  hesabında terminali olan aynı kullanıcılı her süreç (`script` gibi bir pty sarmalayıcısı dahil) `approval decide` ile aynı terminal
  tanığını geçer. Çıplak (bare) bir deponun worktree'leri ayrı proje kasası alır (paylaşılacak ana çalışma ağacı yok). `.deck` ajan araçlarına kapalıdır ama işçiyi durdurmaz.
- **Adında secret, token ya da password geçen ve değeri düz metin gibi görünen müşteri yapılandırma anahtarı yine reddedilir**; değer
  bir sır AD referansı olsa bile (örneğin `"secretName": "DB_PASS"`). *Yol:* anahtarı yeniden adlandırın ya da yolu onaylayın.
- **AI aktörünün model ve araç kuralları (şablon v19) yerel ajan ile her dış MCP istemcisi arasında ortaktır.** V19'dan beri ilk
  kurulum politikası kişinin MCP aktörüne (`<host>/mcp`) kurulu kapsamda model çağırma ve okuma, karalama, düzenleme ve kabuk
  araçlarını kullanma izni verir; mevcut kurulum bunları yalnız kişinin kendi `policy upgrade` kartıyla alır. Aynı aktör
  `deckent-mcp`'ye de hizmet eder; bu yüzden dış bir MCP istemcisi de bütçe, abonelik kotası ve `ai` devir onayı içinde
  `invoke_model` çağırabilir. Düzenleme/kabuk kuralı moda açıktır: yerel sohbet turu onu başlatan kişinin modunu izler (varsayılan
  `standart`ta sıradan proje düzenlemesi kartsız çalışır ve mod gevşetmesi olarak denetim kaydına yazılır; "düzenlemeleri de sor"
  açıksa kart çıkar). Yerel işçi de AI aktörünün sahibi olan kurulum kişisinin modunu aynı şekilde izler. Sahibi olan kişi
  olmadan bir AI aktörü hiçbir mod gevşetmesi almaz. Aktör model çağırabilir ve meta verisini okuyabilir, ama başka bir kimliğin
  model içeriğini okuyamaz ve çağrılarını iptal edemez. Kabuk komutları, yazma tabanı ve diğer sert taban hücreleri yine sorar ya
  da reddeder. Bu kuralları kapatmak yerel ajanı da durdurur. *Yol:* v20'den beri `deckent policy upgrade --template current --rollback`
  yalnız en yeni farkı (aşağıdaki v20 öneri kuralları) kaldırır; v19 kuralları için bugün kişinin kendi komutu yok: `<host>/mcp` için
  `model-invocation`/`agent-tool` üzerinde şirket deny'ı kullanın ya da model çağırmasını istemediğiniz MCP istemcisini bağlamayın.
- **Sohbet modeli deckent'in durumunu kendisi okur ve kararı sizde kalan birkaç adımı ister (owner 2026-12-28).** Kendi cümlenizle sorun ("Hangi işlerim
  bekliyor?", "Kurulumda sorun var mı?"); model `deckent` aracını kullanır: çalışmalar, tek çalışma, süren işçiler, bekleyen onaylar,
  teslimler, modeller, harcama ve doctor'ın açık sorunları. `/runs`, `/approvals` ve öteki komutlar isteğe bağlı kısayol olarak kalır. Bir
  işlem yalnız hem AI aktörü (`<host>/mcp`) hem siz onun görme hakkını taşırken sunulur ve her çağrıda yeniden denetlenir
  (çalışma listesi, teslim durumu ve süren işçiler sizin `attempt/read-output` hakkınızla okunur, sonra AI aktörünün görebildiği
  çalışmalara indirilir; model böyle her çalışmanın yalnız üst bilgisini duyar: kısa ad, durum, çalışıyor / bitti / teslim bekliyor; işçi çıktısının
  ulaşabileceği her şey (kararı, gerekçeleri, açık konuları, sorduğu çağrı) AI aktörü için `attempt/read-output` İZNİ ister, ona karşı açık bir
  kural işçiyi, teslimi ve kartı da gizler); `deckent` için bir
  `agent-tool` ret ya da `require-approval` kuralı aracı kapatır. Aracın kendisi hiçbir şeyi değiştirmez. Etkileşimli terminalde altı adım da isteyebilir;
  bunlar yanıt bitince açılır (ileti başına en çok üç, her biri bir kez): hazır başka bir modeli kullanmak, sağlayıcı bağlamak, bir çalışmayı
  iptal etmek, bekletmek ya da sürdürmek, izin modunu değiştirmek. Girişi, anahtarı ya da `y` tuşunu var olan pencerede siz verirsiniz; anahtar,
  kod ve pencere içeriği modele ulaşmaz, yalnız bağlandı / kapatıldı / hata ulaşır. Yalnız tek hazır modelin adını veren açık bir istek ("Opus 5.6 kullan")
  bu oturumu sorusuz geçirir ve ekran geri dönüş yolunu söyler; soru, ret, alıntı, başka her söyleyiş, kullandıkça ücretli model ya da büyük sohbet
  bir kez sorar. Sözünüz birden çok hazır modele uyuyorsa ("claude kullan") varsayılanınız bunlardan biriyse o seçilir, değilse siz seçersiniz. Yazmadığınız bir yolu ya da protokolü taşıyan adres önce kartta gösterilir. İletinizin istemediği bir adım "bunu model öneriyor" der ve hiçbir seçenek önceden seçili olmaz. Bağlantı penceresi siz içinde ilk seçimi yapmadan hiçbir şey başlatmaz; bu bilgisayarın abonelik CLI’ını yalıtılmış çalıştırıp çalıştıramadığı da ancak o zaman denenir, bu yüzden çalıştıramıyorsa nedeni o seçimden önce değil sonra görünür. Yapıştırdığınız kısa metin sizin sözünüz sayılır. Yeni modelin hemen kullanılıp kullanılmayacağını bağlantı penceresi bir kez kendisi sorar (soramadıysa ardından bir kart sorar); pencere nasıl kapanırsa kapansın siz evet demeden model değişmez. Evet derseniz terminal, o iletinin bağladığı her şey için yeni modelde
  tek bir kısa tur başlatır; tur düşerse ya da siz durdurursanız önceki modele döner. Önce başka bir sohbete geçtiyseniz ya da başka bir model seçtiyseniz tur başlamaz, seçiminiz kalır. Bu seçim yalnız bu oturum içindir; hiç varsayılan
  seçmediyseniz terminal ardından bir kez, yeni oturumlarda da bu modelin kullanılıp kullanılmayacağını sorar. Var olan varsayılan bu yolla değişmez. Varsayılan yokken iki ya da daha çok bağlı model
  varsa yeni oturum `/model` ile seçim ister. İşçi kaydı tanımlı ve `terminal.directWork` kapalı projede sohbet MCP aracı sunmaz: orada eklenen sunucunun güven sorusu açılmaz ve terminal bunu söyler. Satır modu, başsız kullanım, Masaüstü ve MCP istemcileri pencere açamaz ve bunu
  söyler. `deckent.<adım>` için bir `agent-tool` kuralı tek adımı kapatır. Onay, teslim ve öteki ayarlar kartınızda ya da komutunuzda kalır. İlk kurulum kuralları bütün işlemleri kapsar. Göremediği şey sayıyla söylenir, adı verilmez:
  `installation.check` başka kapsamların, kapalı çalışmaların, gizli bilgi adlarının ve politikanın satırlarını dışarıda bırakır (hepsini size
  `deckent doctor` gösterir); göremediği teslim durumunu da boş liste diye değil, göremediğini söyleyerek bildirir. Teslim listesi bitmemiş
  çalışmalarınız üzerinde yürüdüğü için, orada hâlâ görünen kabul edilmiş bir çalışma, durumu modele kapalı olsa bile tesliminin açık
  olduğunu belli eder. Docker ucu başka bir makinedeyse sohbet ona sormaz ve Docker'ın sınanmadığını söyler. Bir sonuç en çok 12 KiB taşır ve ne kadarının dışarıda kaldığını
  söyler; teslim listesi en yeni 50 bitmemiş çalışmanıza bakar; sınırda duran bir sayı "en az N" diye yazılır. Aynı tur içinde aynı soru ikinci kez
  sorulursa ilk yanıt geçerlidir; tazesi için yeni ileti yazın. Araç kullanamayan bir modelde bunların hiçbiri yoktur. *Yol:* sizin
  görebildiğiniz her şeyi `/monitor`, `/runs`, `/usage` ve `deckent doctor` gösterir.
- **Sohbetteki yapay zekâ iş ve üç ayarı yalnız sizin kartınızla önerir (şablon v20, owner 2026-11-09).** V20'den beri AI aktörü
  (`<host>/mcp`: sohbet ajanı ve her dış MCP istemcisi) moda açık olmayan iki `require-approval` kuralı taşır: Çalışma oluşturmak ve
  `language`, `output_mode` ya da `terminal.responseStyle` yazmak (proje ya da genel katman). Hiçbir mod, tam erişim dahil, bunları
  indiremez: `propose_setting` `/config` ile aynı önce/sonra kartını, `propose_work` `/do` ile aynı plan kartını açar ve yalnız sizin
  "evet"iniz etki yapar; araçlar yalnız bu kurallar dururken sunulur (şirketin `agent-tool` reddi de kapatır). Çalışma kabulü istekçinin
  havuzunu ve iş hedefini de denetlediği için v20 AI aktörüne iki `allow` kuralı daha ekler (`pool/use`, `work-target/use`, kurulu
  kapsam); çalışma kartı olmadan hiçbir şey kabul ettirmezler ve gördüğünüz tek kart yine çalışma kartıdır. Modeller ve Brain modeli
  `/model`'de, diğer her ayar kendi penceresinde kalır. Mevcut bir kurulum bu sürümdeki ilk servis başlangıcında dört kuralı kartsız,
  kendiliğinden alır (owner kararı); servis politika dosyalarının sahibi olan kişi olarak çalışmalı ve bir kural o kişiyi yapılandırılmış
  servis kapsamında adlandırmalıdır (ya da bir ilk kurulum okuma kuralı): başlangıç bir `authority-change` denetim kaydı ve kurulumun
  yükseltme anahtarıyla arşivlenmiş bir revizyon yazar, bir kez. Hücresinin tamamını AI aktörünün tek bir izni zaten kapsayan kural
  (aynı ya da daha geniş eylem, kapsam ve kaynak seçimi; aktörün rol bağlaması da sayılır; örneğin MCP `work` grubunun çalışma kuralı)
  eklenmez; normal işlemler o izni korur. Öneriler mevcut izin ya da standing kabulünden bağımsız olarak yine kartınızı gerektirir;
  alpha.63.3'ten kalan bekleyen AI çalışma önerileri dahil öneri kartına yalnız tanıklı kişi onay veya ret verebilir. Politika
  `propose_mcp_server` araç çağrısını da onaya bağlıyorsa kendi sohbet turunuzdaki o kartı yanıtlayabilirsiniz; onayınız ayrı
  MCP öneri kartını açar. Kayıt her böyle kuralı ve onu tutan kuralı adlandırır. Hücrenin bir kısmını açan izin (örneğin tek
  bir havuz) hiçbir şeyi kapsamaz, kural eklenir. `/policy` dört kuralı tek satırda gösterir, **Yapay zekâ önerileri** (açık, kapalı, kısmen
  açık ya da adını verdiği mevcut bir izinle karşılanıyor): kapatmak onları kendi kartınızla kaldırır (`deckent policy upgrade --template
  current --rollback`), açmak yalnız onları geri ekler (`--apply --only ai-proposals`); kapattıktan sonra başlangıç onları bir daha
  eklemez. Sohbetten başlayan plan `/do`'nun kota bekleme penceresini gösterir, çalışma kartı `/do`'nun kaydedilmemiş değişiklikler satırını
  taşır ve kabul edilen çalışma tur bitince `/tasks`'ı açar. Araç kullanamayan model yine `/do` ister. *Yol:* işi `/do` ile başlatın.
- **AI öneri kurallarındaki bir kapsama boşluğu mevcut dar bir izni yine karta indirebilir.** Başlangıç yükseltmesi bir v20 kuralını yalnız
  tek bir izin hücresinin tamamını kapsıyorsa atlar. AI aktörünün bir izni çalışma oluşturma ya da ayar hücresinin bir kısmını açıyorsa (tek bir
  çalışma kimliği, tek bir ayar) `require-approval` kuralı eklenir ve `require-approval` `allow`'dan üstün geldiği için o kısım da artık kartta
  sorar. *Yol:* yükseltmeden önce izni hücrenin tamamına genişletin ya da `/policy`'de satırı kapatın.
- **Brain planının kaynak denetimi planlama yanıtını kurulum kişisi olarak okur.** AI aktörünün `inspect-content` hakkı yoktur; iş
  önerdiğinde (`propose_work`) çalışma önerisinin kaynak denetimi ve reddedilen planlama çağrısının tipli reddi (kota bekleme), saklanan
  planlama yanıtını kişinin kendi model çağrısı politikasıyla okur ve yapay zekâya yalnız denetimin sonucu ulaşır. Bu yüzden kişiye
  `inspect-content`'i kapatan bir şirket kuralı sohbetten önerilen Brain planlarını da reddeder. *Yol:* `/do` kullanın ya da kişiye
  `model-invocation/inspect-content` izni verin.
- **çalışma kartı iş hedefini henüz bağlamaz.** Bir çalışmanın kartı planına, havuzuna ve çalışma profiline bağlıdır; yapılandırılmış iş hedefinin
  kimliğine bağlı değildir (çalışma onu kaydetmez; iş hedeflerinin 1. dilimi). Kart ile kabul arasında yapılandırmada değişen hedef yeniden
  denetlenir (`work-target/use`) ama kartta adı geçmez. *Yol:* bir çalışma kartı açıkken `execution.workTargets`'ı değiştirmeyin.
- **beta.2’de sohbet ile planlayıcı (Brain) tek yerli aynı abonelik girişini paylaşıyorsa sohbette önerilen iş kart üretmez.** Kaynak
  okumasına göre süren sohbet turu o girişin tek yerini tutar; planlayıcının tur içindeki kendi çağrısı reddedilir, kart da iş
  de oluşmaz. Bir kez, main derlemesiyle kurulmuş bir deneme kurulumu yürüyüşünde görüldü (kurulu beta.2'de değil): iki
  denemeden biri yapılandırmada, biri bu kapasite reddinde durdu; kişi genel bir araç hatası gördü. `/do` sohbet turunun
  dışında ayrı bir çağrıdır ve bu iç içe çağrının parçası değildir. Başka bir girişteki ya da API bağlantısındaki Brain, kaynak
  okumasına göre bu çakışmayı önler; o yol yürünmedi. beta.2.1 sohbetin modeli destekliyorsa bu işi sohbet
  turunun içinde planlar: tek çağrı, tek taslak, tek kart; kurulu kabul açıktır. *beta.2’de yol (yürünmedi):* `/do` kullanın ya da Brain'i başka bir girişteki ya da API bağlantısındaki bir modele ayarlayın.

## Bütçe ve harcama

- **Tüm bir çalışma için harcama tavanı yok.** Her ücretli model çağrısı kapsamın USD bütçesinden en pahalı geçerli fiyatla pay
  ayırır, ama uzun süren bir API işçisinin harcayabileceği toplamın sınırı yoktur. *Etki:* API işçisindeki bir çalışma kapsam
  bütçesini tüketebilir. *Yol:* küçük bir kapsam bütçesi ve sağlayıcınızda bir kredi sınırı belirleyin.
- **Abonelik ve yerel modeller USD bütçesiyle ölçülmez.** Bir abonelik ya da yerel model bütçe olmadan çalışmaya devam eder.
  *Etki:* sınırları deckent'in değil, sağlayıcı planınızın sınırlarıdır.
- **Sağlayıcı başına harcama sınırı yapılmadı.** Kapsam başına tek ortak USD bütçesi var. *Yol:* sınırları her sağlayıcı
  hesabında belirleyin.
- **Kesinleşen harcama deckent'in kendi hesabıdır:** sağlayıcının bildirdiği kullanım çarpı doğrulanmış fiyat (OpenRouter
  çağrıları OpenRouter'ın bildirdiği ücretten kesinleşir). Sağlayıcının faturası değildir.
- **Son kullanımı hiç bildirilmeyen çağrı tutulu kalır;** `deckent models reconcile-spending` ile çözene kadar.

## Teslim ve dala alma

- **İşçisi kabul kontrolünü doğrulayamayan bir görev sizi bekler ve onu yalnız siz, bir terminalde kabul edebilirsiniz (beta.2.3,
  owner kararı 266).** İşçi bir kontrolü `unknown` olarak bildirirse (kontrol çalıştı ama sonucu doğrulanamadı), görev başarısız
  olmak yerine kararınızı bekler (`worker-check-unknown`). 380 kararıyla terminaldeki teslim sözünüz, sistem denetimi ayarlıysa saklanan yama için kabulünüzü de içerir. Kayıt, yamayı görmeden teslim sözüyle kabul ettiğinizi belirtir. Denetim başarısız olursa teslim durur. `/runs` (`k`), `deckent task` ve `deckent task accept` önce denemenin
  saklanan yamasını gösterir, sonra sorar; kabul o denemeye ve gördüğünüz iş revizyonuna bağlanır. Hiçbir AI, MCP istemcisi,
  SDK çağrısı, betik, politika hücresi ya da onay kartı onu kabul edemez; terminal tanıklığından yüksek bir doğrulama düzeyi isteyen
  politika, yazmadan hemen önce değişse bile, kabulü reddeder. Kabul terminal tanıklığının düzeyinde kaydedilir ve "beyan,
  doğrulanmadı" olarak gösterilir. Tanıklık, yazma anındaki canlı terminal bağlantısıdır; hiçbir tanıklık saklanmaz, bu yüzden
  sonradan yeniden kullanılamaz ya da süresi dolamaz. Kabul saklanan yamayı yeniden okur; okunamazsa, size gösterilen yama değilse
  ya da proje artık gösterildiği kurulumdan veya defterden başkasını gösteriyorsa hiçbir şey yazmaz. Karar süresi, defter yazma için
  kilitlendiğinde denetlenir ve denetim kaydı o zamanı tutar. Saklanan
  yama yoksa görev yine `worker-check-unknown` olarak bekler ve yalnız reddedilebilir. Ret, süre dolması ve kapatma görevi
  `worker-check-unknown` ile başarısız yapar; hiçbir şey kendiliğinden yeniden denenmez. Kabul edilen görev "sizin kabulünüz; işçi
  kontrolünü doğrulayamadı" olarak, model kanıtı kaydedildiği gibi okunur, hiçbir zaman düz kabul olarak değil. Başarısız ya da
  çalıştırılmamış bir kontrol eskisi gibi reddeder. *Etkisi:* bu karara yalnız işçi raporu olan iş görevleri gelir; işçi raporu
  olmayan bir görev (örneğin bir işlem görevi) hiç gelmez. *Geçici çözüm:* gerekmez; işin yeniden yapılması için reddedip yeniden
  isteyin.
- **Desktop uygulaması bu kabulü veremez (beta.2.3).** Doğrulanamamış bir işçi kontrolünü kabul etmek terminalde bir kişi ister;
  Desktop uygulaması bunu ancak bir kişiyi tanıklayabildiğinde alır (Desktop S2 için planlandı). *Geçici çözüm:* terminalde
  (`/runs`) ya da `deckent task accept` ile kabul edin.
- **Ortamınızdan kaynaklanan bir `unknown` kontrol, reddettiğinizde yine ajanın aleyhine sayılır (beta.2.3).** Kontrol işçinin
  değişikliği yüzünden değil makine yüzünden (eksik bir araç, ağ yok) doğrulanamadıysa da reddiniz ajanın istatistiklerinde
  `human-rejected` olarak kaydedilir. *Geçici çözüm:* neden ortamsa onu düzeltip işi yeniden isteyin; ajanın istatistiklerini
  okurken bunu göz önünde tutun.
- **Böyle bir kabul içeren denetim izini doğrulamak beta.2.3 ya da daha yenisini gerektirir (sürüm sınırı).** Doğrulanamamış bir
  işçi kontrolünün kişi tarafından kabulü ve belirli bir deneme için (`--attempt`) verilen kabul ya da ret denetim olayı sürüm 3
  olarak mühürlenir (deneme ve o kabulde istenen ile karşılanan doğrulama düzeyleri); diğer bütün kayıtlar sürümünü korur. beta.2.2'nin `deckent audit list`, `verify` ve `show` komutları ilk böyle kayıtta
  `AUDIT_INTEGRITY` ile durur; kaydı atlamaz ve başarı bildirmez. Bağlı bir projenin kişi onayıyla taşınmasının denetim satırı için de aynısı geçerlidir. beta.2.3 defteri de sürüm 81'e taşır; beta.2.2 onu açmayı reddeder.
  *Geçici çözüm:* beta.2.2'ye geri dönmek geçişten önce alınmış defter ve artifact yedeğini gerektirir ve bu yedeği geri yüklemek
  beta.2.3'ün o zamandan beri kaydettiklerini düşürür.

- **Bir iş görevi geçerli bir sonuç raporu ister, ama raporu olmayan bir işçi CLI'ı denetlenmez.** 1.0.0-alpha.47'den beri 0 ile
  çıkan ve geçerli rapor bırakmayan bir iş görevi `report-missing` ya da `report-invalid` ile başarısız olur. 1.0.0-alpha.52'den beri bu, raporu JSON olarak son yanıt biçiminde bırakan (`final-text-json`) Cursor işçilerini de kapsar. Kurulu sürümü sonuç
  kanalını artık sunmayan bir CLI `unsupported` okunur ve bu kapıdan geçmez. 1.0.0-alpha.50'den
  beri işçi rapor kontrolünü `checkId` ve `role: acceptance` ile işaretleyebilir ve işçi talimatı bunu ister; son sonucu `passed`
  olmayan kabul kontrolü görevi reddeder (`declared-check-not-passed`). Kabul olarak işaretlenmeyen kontroller denetlenmez:
  keşif kontrolleri iddia olarak kalır; açıkça `role: acceptance` taşıyanlar `checkId` olmadan da kabulü engeller. *Geçici çözüm:* tamamlanması kanıtlanması gereken işlerde Claude ya da
  Codex işçilerini tercih edin.
- **Kodlama içeriği bağımsız doğrulanmaz.** Kabul süreç sonucunu, zorunlu kalıcı çıktı/yamayı, sonuç raporu desteğini ve
  beyan edilmiş kabul kontrollerini denetler. `process-exit` değerlendiricisi anlamsal içeriği veya düz metinde istenen
  herhangi bir geri okumayı bağımsız değerlendirmez. Alpha.50'den beri yüzeyler içeriğin bağımsız doğrulanmadığını söyler;
  toplu “1/1 kabul” sayıları nitelenmez. Bağımsız anlamsal değerlendirici beta işidir.
- **deckent yalnız görevin bildirdiği ortam gereksinimlerini denetler** (1.0.0-alpha.50'den beri). Bir görev profili ya da şablonu
  `environment.requirements` bildirebilir; deckent bunları işçi başlamadan denetler, biri karşılanmazsa çalışmayı "ortam hazır değil: <id>"
  diye park eder (işçi ve model çağrısı yok; düzeltip devam ettirince yeniden denetler). Bildirilmemiş eksik bir araç, çalıştırılamayan
  kontrol (`acceptance-check-not-run`) olarak raporlanır; bu işçinin iddiasıdır, ortam kusurunun kanıtı değildir. Gereksinimler çalışma ile
  dondurulur; kayda eklenen gereksinim `deckent runtime restart` sonrası yeni çalışmalarda geçerlidir. Core kodlama denetim türlerini
  (executable, path-readable, node-heap) getirir; bağlayıcı ya da kimlik bilgisi türleri Enterprise/ERP paketlerinden
  `deckent/extensions` ile gelir, kimsenin kaydetmediği tür başlatmayı reddeder. Her denetim kısa bir kap başlatır ve yanıt vermeden önce
  kabın silindiğini kanıtlar (referans makinede yaklaşık 0,85 sn); silindiği kanıtlanamazsa çalışma belirsiz olarak park edilir (deneme kodu
  `EXECUTION_ENVIRONMENT_UNCERTAIN`; monitör ve `run inspect` bunu diğer ortam parkları gibi gösterir) ve sonraki hizmet açılışı bu
  kurulumun artakalan denetim kaplarını kaldırır. Bir denetimin silindiği kanıtlanmadıkça çalışma havuz yerini tutar, kapatılamaz ve
  devam ettirilemez (`RUN_DECISION_NOT_READY`); iptal ve park süresi bu yeri açmaz. Silindiği hiç kanıtlanamayan denetim yeri süresiz
  tutar; hizmet günlüğü her açılışta onu adlandırır ve `docker rm --force <ad>` sonrası bir sonraki hizmet açılışı yeri bir kez açar
  (o çalışmanın ilerleme turu bunu yalnız böyle bir tur koştuğunda yapar; olağan ilerleme ortam yüzünden park edilmiş ya da iptal edilmiş
  çalışmaları atlar). Bir denetimin kaldırıldığı doğrulanır ama yerini açan defter yazımı başarısız olursa, açılış günlüğü bunu hata koduyla söyler ("kaldırıldığı doğrulanamadı" demez); yer bir sonraki açılışa kadar tutulur. Yer, ilk denetim kabı başlamadan önce tutulur: denetim sürerken çalışmayı iptal etmek denetim bitene kadar hiçbir şeyi
  açmaz; hizmet denetimin ortasında ölürse yer, bir sonraki hizmet açılışı denetimlerin kaldırıldığını kanıtlayana kadar tutulur. `deckent coding template` varsayılanları bildirir (node, Node heap tavanı; typescript yolu yalnız `/node_modules`
  bağımlılık bağlaması olan şablonda); mevcut görev türü şablonunu korur (komutu o tür için yeniden çalıştırmak
  `CODING_TEMPLATE_KIND_CONFLICT` ile reddedilir), bu yüzden ona bugün gereksinim eklemek `deckent config set` ile `admission.registry`
  düzenlemek demektir. doctor ortam yüzünden park edilen çalışmaları henüz listelemez; `monitor` ve `run inspect` gösterir.
- **Sessiz işçiler ve bekleyen okumalar.** Yeni çalışmalarda işçi etkinliği izlenebiliyorsa izleme ekranı varsayılan
  olarak üç dakika olay gelmediğinde uyarır. Bu ekran model trafiğini göremez. Bekçi her yaşam sinyalinde etkinliği
  denetler. Kurulumun durdurma eşiği (`runRuntime.stallRecovery.stopAfterMs`, varsayılan bir saat) profilin son tarihine
  ulaşır veya onu aşarsa en fazla bir uyarı aralığı kadar pay bırakılır. Süresi 20 dakika olan profilde 17 dakikalık
  sessizlik durdurma eşiğidir. İşçi yeniden etkinleşse de son tarih geçerlidir. İki eşiğe yer kalmayan kısa görevlerde
  ve etkinliği izlenemeyen işçilerde yalnız son tarih uygulanır. İş sınıfında açıkça belirtilen eşikler süreye sığmalıdır.
  Uzun komutlar ve onay beklemeleri sessiz görünebilir. Olay kaydını ve bekleyen onayları inceleyin. Mevcut kurtarma
  kuralları yalnız etkileri güvenle tekrarlanabilen görevlerde varsayılan olarak bir yeniden denemeye izin verir.
  Başarısız bir görevi yeniden başlatmadan önce belirsiz etkileri kontrol edin. Durdurulan denemenin çalışma alanı korunur.
- **Yerel işçinin araç çağrıları.** Köprü, onaysız `read_file`, `list_dir`, `grep` ve `glob` çağrılarını en fazla
  `runRuntime.readToolTimeoutMs` kadar bekler (varsayılan 120000 ms). Onay istendiğinde onay süresi korunur.
  Kısa süre, kuyruk sırası geldikten ve politika ile hazırlık denetimleri onay gerekmediğini belirledikten sonra başlar.
  Codex salt okunur oturumlarda da MCP sunucusu başına tek süre kullanır (onay süresi, varsayılan 600 saniye).
  Bu süre köprü isteği almadan önce başlar ve uzun kuyruklarda veya onay beklerken dolabilir.
  İşçi kısa süreye iletim için beş saniye ekler. Köprüye hiç ulaşmayan istek için bu toplam süre akıştaki başlangıçtan
  sayılır. Sonuç gelmezse mevcut sessizlik kurtarma yolu işçiyi durdurur. Görevde dondurulmuş takılma politikası
  yoksa deneme olağan biçimde başarısız olur. Deneme dökümünde `NATIVE_WORKER_READ_CALL_UNANSWERED` ile birlikte akış öğesinin kimliği
  ve köprüde eşleşen bir alım görülüp görülmediği (`received=true` veya `received=false`) yer alır. Boyutu sınırlı işçi
  günlüğü, kabul edilen çağrının kimliğiyle alınma (`received`), işleyiciye verilme (`started`) ve sonuçlanma
  (`settled`) aşamalarını, MCP istek ve ret sayılarını ve hassas değerleri maskelenmiş komut satırı hatalarını kaydeder.
  Zaman aşımı yalnız köprünün beklemesini sonlandırır. Çağrının hiç ulaşmadığı sonucuna varmadan önce kayıptaki
  olayları kontrol edin. Bu kayıtlar teslimi veya iş işleminin sonucunu kanıtlamaz.
- **Hedef kuyruğu kullanılabilir, beta kabulü açık.** Kuyruk 1.0.0-alpha.43 ile yayımlandı. Kayıtlı Git hedefi, özel birleşik aday doğrulaması, ayrı
  yayın/benimseme parti kartları ve ayrı onaylı geri alma bağlandı. Servis protocol v31 ve güncel defter (v75; kuyruk
  defter v57–v59 ve protocol v29 ile geldi) yeniden build edilmiş binary ve switch öncesi doğrulanmış defter yedeği gerektirir. Gerçek
  terminal/socket/crash ve N1 yük kabulü ayrı kapılardır; ölçülmüş kapasite iddiası yoktur. Konum yalnız yetkili kapsamı sayar;
  görünüm son bilinen durumdur. Terminal açık kaldığı sürece servis çalışırken veya sonucu doğrularken parçayı arka planda izler.
  Terminal aynı parçanın yeni biletini izler. Çakışma yüzünden yeni bir iş başlarsa servisin bildirdiği yeni işi ve bileti izler. Bir zincirde en fazla 32 kez iş değiştirir. Sonraki bileti doğrulayamazsa veya deneme biletsiz biterse izlemeyi durdurur. Servis denemeyi reddettiğinde ya da yeni iş önce kendi onayını beklediğinde de izleme durur; sonradan gelen bilet bildirimsiz olarak `/deliver` listesinde görünür. Teslim sırasında bağlantı koparsa yanıtınızı yeniden göndermeden sonucu tekrar kontrol eder.
  Yanıtınız gerektiğinde iş izni kapalı olsa bile konuşmada bir kez haber verir ve parçayı iş şeridinde gösterir.
  Bileti bu terminalde `y` ile hazırlattıysanız kart hazır olunca bir kez kendiliğinden açılır. Servis parçayı yeni bir işte tekrar denediğinde de aynı kural geçerlidir.
  Yazı yazıyorsanız veya başka bir pencere açıksa kart arka planda bekler. Kart göründüğünde Ctrl+O ile karta geçebilirsiniz. Esc ile kapattığınız kartı `/deliver` ile yeniden açabilirsiniz.
  Kişinin yanıtını bekleyen bir bilet, arkasındaki izin kapsamına giren bileti hâlâ bekletebilir.
  Kuyruk görünümü tam olduğunda ve bekleyen her parçanın güncel bileti servisi beklediğinde iş listesinde “Sırada” yazar.
  Başka bir parçanın üzerine hazırlanan bilet, o parça kuyruktan çıkınca durur (`QUEUE_AHEAD_REMOVED`). Servis kendi biletlerini `targetQueue.requeueMax` sınırı içinde yeniden hazırlar; sizin
  hazırladığınız bilet sizindir: üzerinde `r` ya da yeniden `/deliver`, parçanın güncel biletini veya yeni bir önizleme açar ve yeni Evet yanıtınızdan önce hiçbir şey hazırlanmaz; hedef ilerlediği için bu önizleme reddedilse de: orada `y` yeni bilet hazırlar, `r` yalnız yeniden okur.
  Servisin hazırladığı bileti durmuş bir parçayı servis yenisini hazırlamadan yeniden açarsanız pencere o bilet yerine yeni bir önizleme açabilir; oradaki Evet yanıtınız bileti sizin yapar. Penceresinin kendi hazırladığı, süresi dolmuş ya da
  iptal edilmiş bilet için hâlâ yeni bir terminalde `/deliver` gerekir. Doğrulama süresi (`targetQueue.verificationTimeoutMs`, varsayılan 5 dakika) biletin doğrulamasının başlamasından
  sayılır; servis süre dolduktan sonra baktığında hâlâ sonuç yoksa bilet `QUEUE_VERIFICATION_TIMED_OUT` ile durur, o ana kadar gelmiş sonuç kullanılır. Teslim sözü dışında sırada bekleme yalnız biletin kendi son saatinden (`targetQueue.ttlMs`, varsayılan 10 dakika) düşer; o geçince bilet `QUEUE_DEADLINE_PASSED` ile, hâlâ sıradaysa süresi dolmuş olarak
  durur. Doğrulaması eski sürümde başlamış bilet yine sıraya girişinden sayılır. Yeniden başlayan servis geçerli teslim sözü olmadan hazırlamakta olduğu biletleri geri alır; görünümlerinde neden yazmaz.
  Eski bir deckent, doğrulaması bu sürümde başlamış bileti okuyamaz ve kuyruğu reddeder (`QUEUE_CORRUPT`): geri dönüş, yükseltmeden önceki defter yedeğini gerektirir.
- **Kuyruk doğrulaması kurulu profil ve normal çalışma yetkisi ister.** Özgün evaluator kriterleri ve güncel benimseme bar'ı
  birlikte aranır. Desteklenmeyen profil/değişmiş evaluator reddedilir; `run create` onayı bileti bekletebilir. Normal onayı
  cevapladıktan sonra aynı enqueue komutunu yineleyin; politika atlanmaz. Belirsiz etki uzlaştırmada kalır; TTL'nin geçmesi
  eski sürecin bittiğini kanıtlamaz.
- **Kuyruk generation'ı doğrudan eski yazıcıyı durdurur.** Etkinleşme, bir hedefteki ilk onaylı kuyruk yürütmesidir; sıraya alma,
  hazırlık, doğrulama, çakışma ve reddedilen ya da süresi dolan kart hedefe hiçbir şey yazmaz. Etkinleşmeden önceki doğrudan
  yazım yalnız bekleyen bileti eskitir (tipli ret). Etkinleştikten sonra geri alma dahil kuyruk komutlarını kullanın:
  `integration-queue-rollback` ve `integration-queue-confirm`. Meşgul hedef geri almayı reddeder. Aşağıdaki doğrudan yol
  sınırları kuyruğu aşma yolu değildir. Uzak hosting koruması sorgulanmaz; kayıtlı politika ve yerel depo/remote-HEAD bilgisi
  kullanılır.


- **Teslim ve dala alma yalnız Git içindir.** Bir çalışma hedefi tek bir Git deposudur (tam bir tane desteklenir). *Etki:* bir
  iş sistemindeki iş için teslim yüzeyi yoktur; sonuçları yama gibi teslim edilmez.
- **Checkout edilmiş bir dala dala alma yapılamaz.** Dala alma yalnız hiçbir çalışma ağacının kullanmadığı bir dalı ilerletir;
  üzerinde çalıştığınız dal (çoğu zaman `main`) reddedilir. *Yol:* ayrı bir dal açın (`git branch deckent/first-job HEAD`),
  onu `execution.adoption.targets` içine yazın ve birleştirmeyi kendiniz yapın.
- **Aynı dala bayat hazırlanmış doğrudan teslim reddedilir,** dal hâlâ teslim tabanında değilse (`ADOPTION_BASE_CHANGED`). Deckent dalınızı
  yeniden tabanlamaz veya başka bir dalla birleştirmez. *Yol:* güncel tabanda yeniden teslim edin.
- **Bayat bir checkout'ta üretilen yama uygulanmayabilir.** Teslim kontrolü, bir şey yazılmadan önce durdurur.
  *Yol:* isteği güncel kaynakla yeniden çalıştırın.
- **alpha.64’ten alpha.63.3’e geri dönüş yoktur (owner 2026-11-09; son alpha).** alpha.64 onay kökeni, teslim modu,
  Brain kökeni ve resource-key kayıtlarını yazar; alpha.63.3 bunları okuyamaz. Kurtarma ileri sürümde düzeltme gerektirir.
- **alpha.64 veri yükseltmesi canlı geçiş kanıtı değildir.** Kurulum defteri v74 → v75 (15 indeks, invocation resource key,
  `ledger_extensions`); ayrı Hub server deposu v3 → v4 (4 sorgu indeksi); servis protokol v30 → v31. Saklanan çevrimdışı defter
  kopyası yükseltme kontrolleri eski satırların korunmasını, integrity ve yeniden açmayı doğrular; canlı yükseltme kabulü ayrı kapıdır.
  Eski v30 istemci yalnız lifecycle işlemleriyle uyumludur; normal işler için güncel terminali açın.
- **Dosya özetleri olmayan eski teslim onayı yeniden evet ister (alpha.64).** Onay kartı değişiklik özetlerini taşıyor,
  bekleyen onay taşımıyorsa sürüm yükseltmesinden sonra terminal aynı kartı yeniden onaylamanızı ister.
- **Saklanan yama okunamıyorsa teslim edilmiş sonucun önizlemesi durur (alpha.64).** Terminal okuma hatasını gösterir;
  bugünkü teslim ayarı o çalışmanın nasıl teslim edildiğini kanıtlamaz. *Yol:* saklanan yamaya erişimi geri getirin.
- **Terminalde geri alma penceresi yok.** Dala almayı geri almak bir komut satırı adımıdır; terminal dala almanın komut
  kimliğini ve `deckent task integration-rollback --adoption-command-id` ipucunu gösterir. *Yol:* o komutu çalıştırın ya da
  dalı `Benimsendi:` satırındaki commit ile Git'te kendiniz geri taşıyın. Çalışma ağacına teslim
  `deckent task integration-rollback --scope <kimlik> --run <kimlik> --task <kimlik>` ile geri alınır (teslim satırı komutu yazar;
  `--task` yalnız çalışmada tek teslim edilmiş görev varsa atlanabilir); yalnız her dosya
  hâlâ teslim edilen içeriği taşıyorsa yazar.
  Yeni teslimlerde dosya izinlerinin değişip değişmediğini de denetler. Yalnız içerik değiştiğinde izinler korunur.
  Geri alma, silinen dosyaların da özgün izinlerini geri getirir. v2 günlüğünde bu izinler kayıtlı değildir.
  Bu günlükle deckent, özgün içeriği ve Git kipini elle geri getirmiş olsanız bile dosya silme veya çalıştırma
  izni değişikliğini geri almayı reddeder. Günlüğü saklayın. İzinleri elle geri yüklemeden önce güvenilir bir yedekten doğrulayın.
- **Eski bir sürümden kalan teslim kilidi dizini, çalışma ağacına teslimi ve geri almayı engeller.** Komutu tekrarlamak
  kilidi kaldırmaz (`PATCH_WORKING_TREE_LEGACY_LOCK`). Önce çalışan hiçbir sürecin kilidi tutmadığını doğrulayın. Ardından
  etkilenen dosyaları beklenen değişikliklerle karşılaştırarak hangi yazma işlemlerinin tamamlandığını, yarım kaldığını
  veya hiç başlamadığını belirleyin. Emin değilseniz dizine dokunmayın. İki kontrol de kesin sonuç verince yalnızca
  hata iletisinde gösterilen kilit dizinini kaldırın.
- **Teslim penceresi bilinmeyen bir sonucu yalnız terminal oturumu boyunca tutar.** `/deliver` penceresinde bir teslim ya da
  dala alma, kartına evet dedikten sonra çağrısı hatayla biterse ya da tutulan bir komutun yinelemesi hatayla biterse tutulur.
  Bir kuyruk hazırlığı, çalışma hedefi ayarlıysa hazır adımında `y` ile ya da taban ilerledi reddinden sonra, o sonucun hiçbir
  komutu tutulmuyorken ve kuyruk onu alabiliyorken (bir çalışma hedefi ayarlı ve dalı kuyruğun reddettiği bir dal değil; görev
  isteği kayıtlı bir dosya çakışmasında `r` bunun yerine `/do`'ya gider) `y` ile başlar; pencere isteğini çalışma istemcisine
  verdiği andan itibaren tutulur: bundan sonraki her hata, `RUNTIME_SERVICE_STOPPING` ve istemcinin hizmete hiç ulaşamaması da
  dahil, onu tutar; yalnız çalışma hizmetinin bu ilk gönderimi meşgul diye (`RUNTIME_SERVICE_BUSY`) reddetmesi tutmaz. Bir komut
  tutulurken o sonuç için başka bir iş başlamaz: kendi adımı (`/deliver` onu yeniden açar; satırı ve pencere başlığı görevi ve
  sonucunun henüz bilinmediğini adlandırır) `y` ile yeniden gönderileni gösterir (teslimde dosyalar ile bu terminalde evet denen
  son kart, bir yazma olarak değil o kart olarak adlandırılır: referansa teslimde referansı, tabanı ve commit'i, dosyalarınıza
  teslimde tabanı ve önizlemesi; altında, önizlemesinde varsa, o önceki önizlemenin işçi raporu, kabul, doğrulama, model ve risk
  satırları, ondan geldiği belirtilerek ve yeniden okunmadan; dala almada dal ve teslim edilen commit, `y`'nin yinelediği dalı
  ilerletme isteği olarak adlandırılır, ilk gönderiminin taşıdığı türüyle doğrulama işiyle ya da o gönderim hiçbirini
  adlandırmadıysa "Doğrulama işi olmadan gönderildi." (kurulum doğrulama yapılandırmıyor ya da doğrulama isteğe bağlı ve
  doğrulama işi olmadan dala alma seçildi) ile; kuyruk hazırlığında çalışma istemcisine verilen deneme, dal ve yeniden deneme
  niyeti, altında da pencerenin gönderimden önce gösterdiği önizleme ya da işçinin saklanan yaması, kendi denemesiyle başlıklı
  ve istek başka bir denemeyi adlandırıyorsa ikisini de adlandıran bir satırla; ikisini de göstermediyse başka bir şey yok) ve
  `y` aynı komutu yineler; etkisi gerçekleşmiş olabileceğinden adım yeni bir evet/hayır satırı göstermez; ret sonrasında `r` ile kaydı okuyabilir veya Esc ile komutu tutarak pencereyi kapatabilirsiniz.
  Kişi kontrolünden sonra aynı komutu yinelemek için `/deliver` ile yeniden açın. Kayıt okumak komutu bırakmaz.

  Doğrudan teslimde ve dala almada `r`, çağrı sona erdikten sonra yerel kaydı denetler. Başlayan komutu, kaydedilen
  sonucu ve okunamayan kaydı ayrı gösterir. Yalnız komut hiç başlamamışsa **d Komutu bırak** seçimini kullanabilirsiniz.
  Deckent yeniden denetler ve yeni bir önizleme veya dal seçimi açar. Yalnızca bu oturumdaki tutma kalkar. Hazır aday
  korunur, önceki değişiklikler geri alınmaz ve yeniden onay verene kadar komut gönderilmez. Uygulanmadığı kaydedilmiş
  bir dala alma da başlamış sayılır. Okunamayan kayıt veya kuyruk bileti başlangıç yokluğunu kanıtlamaz. Eksik bilet
  sonradan gelebilir, görünen bilet ise yeniden deneme niyetini göstermez. İlk isteği koruyun.

  Terminali yeniden başlatınca geçici tutma kaybolur. Önceki işlemin etkisi bu yolla kesinleşmez. Denemenin bitmemiş
  bir teslimi varsa başka bir makbuz üstte görünse bile `/deliver` ve `deckent task deliver` yeni teslim sunmaz.
  İlk teslimi yapan kişi olarak **r** tuşuna basın veya komut satırında kontrolü onaylayın. Deckent ilk teslim ve
  aday kimliklerini kayıttan okur. Yeni teslim başlatmaz. Başka bir süreç hâlâ yayın yapabilecek durumdaysa
  sonuç belirsiz kalır. Deckent yayın kilidini alıp hem referansın hem de commit’in bulunmadığını doğrularsa
  **d** aynı kilit altında kanıtı yeniden kontrol eder ve önizlemeyi açar. Yeniden **y** ile onay verdiğinizde aynı teslim sürer.
  Dosyalara tamamlanan teslim yeniden sunulmaz. Referansa teslim edilmiş sonuç, dal ve doğrulama seçimiyle dala alma
  için sunulabilir. Süren bir dala alma yeniden sunulmaz.
- **Teslim penceresi ve kuyruk onayı: kalan sınırlar.** Bir kuyruk hazırlığının ilk gönderimi, görevin en son denemesini,
  çalışma hedefi dalını ve yeniden deneme ayarını adımı çizildiğinde değil başladığında (yukarıdaki `y`) çözer; hazır
  adım üçünün de yeniden okunduğunu söyler, okuduğu dalı adlandırır ve yeniden deneme ayarını önizlemenin okuduğu hâliyle gösterir, sonraki yayın ve dala alma kartları da kesin hedeflerini gösterir.
  Son Evet yanıtınızla kart kapanır. Siz yazmaya devam ederken tek satırda “Teslim ediliyor…” görünür.
  Kısmi veya belirsiz bir partide konuşma, geri dönen her biletin sonucunu saklar. Sırası gelmeyen biletlerin sonucu yoktur.
  Ardından seçtiğiniz parçanın son durumu görünür. Okuma başarısız olursa teslim doğrulanamaz. Parçayı `/deliver` ile yeniden açabilirsiniz.
  Hazır, bekleyen ve teslim edilen parçaların bildirimlerinde iş numarası ve parça başlığı yer alır. Başlık okunamazsa parça numarası görünür.
  Terminal, gördüğü işler arasında kısa numaraları çakışanları ayırt edene kadar numaraları uzatır.
  Doğrulama adımının iş araması kapsamda
  200 işlik bir sınırda durur (işler yaşa göre seçilmez) ve bu sınıra ulaştığını söyler; kapsamda başka kabul edilmiş işler olabilir ve
  orada listelenmez (`deckent task integration-adopt --verification-run` birini doğrudan adlandırır).
- **Çalışma ağacına teslimin (tek kişilik proje) açık sınırları var.** Çalışma hedefi ve dala alma hedefi yoksa teslimde "evet"
  dosyalarınıza yazar (`execution.deliveryMode`; Git referans yolunda kalmak için `reference` yapın). Yalnız Linux'ta ve yalnız proje
  klasörü deponun en üst klasörüyken çalışır; aksi hâlde çalışma başlamadan reddedilir (`PATCH_WORKING_TREE_UNSUPPORTED`,
  `PATCH_WORKING_TREE_SUBFOLDER`). Deponuza iz referansı yazılmaz: iz, deckent'in teslim kaydı ve onun günlüğüdür (owner kararı
  2026-11-06). Çalışmanın tabanı şimdiki dosyalarınızdan, deponun `.gitignore` ve
  `.git/info/exclude` kurallarıyla kurulur; global excludes dosyanız (`core.excludesFile`) okunmaz, bu yüzden yalnız orada yok
  sayılan bir dosya, red listesi ya da bir boyut sınırı dışarıda tutmadıkça tabana girer. Dışarıda tutulan dosyaların adları
  (içerikleri değil) işçiye tek bir not satırıyla gider. Kenara konan bir teslim sonucunun özel çalışma tabanı
  `execution.retention.setAsideDays` (varsayılan 14) günlük geri getirme penceresi boyunca saklanır; süre sonrası, başka bekleyen iş
  tabana ihtiyaç duymuyorsa servis başlangıcındaki temizlikte kaldırılabilir. Taban kaldırıldıktan sonra geri getirilen sonuç teslim
  edilemez (`WORKSPACE_RUN_BASE_REMOVED`; `/do` ile yeniden isteyin). Kapatılan ya da iptal edilen bir çalışmanın tabanı için böyle bir pencere yoktur.
  deckent tabanı Git'e dosyalarınızı hash'letmeden kurar (alpha.64); bu yüzden servisinde hiçbir filtre sürücüsü (Git LFS,
  git-crypt) çalışmaz. Deponuzun bir Git filtresiyle tuttuğu dosya (`filter` attribute'u son commit'in `.gitattributes`
  dosyasında, şimdiki `.gitattributes`, `.git/info/attributes` ya da `core.attributesFile` içinde tanımlı) tabana son commit'teki
  hâliyle girer: LFS pointer'ı ya da şifreli metin, güncel içeriği asla. Adı dışarıda tutulan dosyalar arasında yer alır
  (`filter:<sürücü>`); ona yazan bir değişiklik teslimde reddedilir (`PATCH_WORKING_TREE_FILTERED`). Yalnız global attribute
  dosyanızda (`~/.config/git/attributes`) tanımlı filtre okunmaz; deponun Git ayarlarının tanımladığı ama yukarıdaki attribute
  dosyalarından hiçbirinin anmadığı bir filtre sürücüsü çalışmayı reddeder (`PATCH_WORKING_TREE_FILTER`). Filtreyi `.gitattributes`'tan
  kaldıran bir commit, depoyu o dosyaları filtresiz tutar hâle getirir ve deckent buna uyar. Şimdiki dosyalardan başlamak Git
  2.40.0 ya da sonrasını gerektirir (`PATCH_WORKING_TREE_GIT_VERSION`). Özel taban HEAD'in bütün geçmişini kopyalar;
  `execution.git.copyBytes` değerini (ayarlanmamışsa 8 GiB) aşan bir geçmiş çalışmayı reddeder (`PATCH_WORKING_TREE_COPY_LIMIT`). setuid,
  setgid ya da sticky biti olan bir dosyaya hiç teslim yapılmaz (`PATCH_UNSAFE`, alpha.64). *Yol:* `deckent config set execution.deliveryMode reference`.
- **Grubun ya da başkalarının yazabildiği `.git` klasörü teslimi reddeder; kurulu beta.2 nedenini söylemez.** Deponun Git
  klasörü grup ya da başkaları tarafından yazılabiliyorsa (örneğin umask değeri 0002 olan bir hesap) çalışma klasörüne teslim
  `PATCH_UNSAFE` ile durur. Denetim bilerek vardır ve kalır. beta.2.1'de ret klasörü adlandırır ve terminal
  kişiye kök klasörün izinlerini daraltmak için tek kart sunar; deckent bunu yapay zekâ çağıranı için asla yapmaz. Bir deneme
  kurulumu yürüyüşünde Codex işçisiyle görüldü; kurulu bir derlemede yeniden yürünmedi. *Yol:* `chmod go-w <depo>/.git`.
- **Başka dosya sistemindeki kenar dosya sizin için silinmez.** deckent'in durumu ile proje farklı dosya sistemlerindeyse (örneğin
  `/mnt/c` altındaki bir WSL projesi), teslimin ya da geri almanın değiştirdiği dosya yanında gizli `.deckent-<uuid>.aside` olarak
  kalır ve not onu adlandırır. deckent bunu hiç silmez; bu dosyalar birikir ve `git status`'ta izlenmeyen dosya olarak görünür.
  Çökmeden sonra devam eden teslim notu tekrarlamaz; günlük dosyayı yine adlandırır. *Yol:* gerekmeyen kenar dosyalarını kendiniz
  silin.
- **Dala alma penceresi doğrulama çalışmalarını commit'e göre önceden süzemez.** Yapılandırılmış türdeki kabul edilmiş
  doğrulama çalışmalarını listeler; başka bir commit'i doğrulamış olan dala almada reddedilir ve pencere seçime döner.
- **Doğrulama çalışması terminalden oluşturulamaz.** *Yol:* pencerenin gösterdiği `deckent run create ... --delivery-command-id
  <kimlik>` komutunu başka bir kabukta çalıştırın, sonra pencerede `r`'ye basın.
- **Varsayılan olarak dala alma, doğrulamaya değil kayıtlı kabule dayanır.** `Benimsendi:` satırı bunu söyler.
  *Yol:* doğrulama çalışması zorunlu olsun diye `execution.adoption.verification` ayarlayın.
- **çalışma oluşturma onay kartı her satırı doldurmaz.** Risk ve Geri alma satırları aracın bunları sınıflandırmadığını ya da
  bildirmediğini söyler. *Yol:* planı ve kabul ölçütünü okuyun; çalışma oluşturmayı onaylamak sonucunu kabul etmek değildir.
- **Komut satırındaki `deckent do` siz onaylayınca devam etmez.** Öneriyi planlar ve kaydeder; karardan sonra aynı komutu aynı
  `--command-id` ile yinelersiniz; kimlik basılmaz, bu yüzden `--command-id` ile kendinizinkini verin. Terminalde `/do` kendiliğinden
  devam eder.
- **İşçinin sorusunu yanıtlamak.** `/runs` içinde çalışma üzerinde `a`'ya basın: Tab ile cevabı yazın, tek `y` gönderir. Komut
  satırında: `deckent run resume --scope <id> --id <run> --command-id <id> --expected-revision <n> --task <id> --answer <metin>`.
- **Düz komut satırı soruları tuşları ancak son sözcükleri göründükten sonra sayar.** Teslim, dala alma, geri alma ve kuyruk soruları ile
  `deckent policy revoke` (`--review` dâhil), `y/N:` ya da `>` görünmeden basılan her tuşu atar ve bunu soru satırında söyler. Bu işaret, kart
  yazılıp klavye yaklaşık 0,3 saniye (tek başına Esc'den sonra 0,5) sessiz kalınca çıkar. Yanıtı Backspace ve Ctrl+U düzenler; ok, Delete ya da Ctrl+W gibi başka bir
  düzenleme tuşu o satırı yanıtsız sayar ve satırda bunu söyler: Enter'a basıp komutu yeniden çalıştırın. Çok satırlı yapıştırma yanıt değildir. Tek satır sonlu yapıştırılmış bir `y` yazılmış
  gibi görünür ve sayılır; satırları 0,15 saniyeden uzun aralıkla gelen yapıştırma da sayılabilir. deckent kartı okuduğunuzu bilemez.
  Ctrl+C artık bu soruları yanıtsız kapatır. Linux terminalinde denendi; macOS ve Windows'ta denenmedi.
- **Otonom teslim tasarlandı ama kapalı.** Her yeni teslim, dala alma ve geri alma, süreci yapay zekâ ajanı ya da CI işareti taşımayan
  etkileşimli bir terminalde sizin `y`'nizi ister: `deckent task integration-deliver|integration-adopt|integration-rollback`,
  `deckent task integration-queue-confirm` ve terminalin `/deliver` penceresi. İşaretli bir terminalde teslimi önizleyebilir, kuyruk
  bileti hazırlayabilir ve durumunu okuyabilirsiniz; oradaki `/deliver` penceresi teslim ya da dala alma sorusu yerine reddi gösterir;
  doğrudan teslimin değişiklikleri görüntülenebilir kalır. Aynı bileti kendi işaretsiz terminalinizden onaylayın. Kuyruktaki bir teslim yine iki
  kez sorar (yayın, sonra dala alma), geri alma bileti bir kez. Önceden yayımlanmış bir etki, yeni yanıt istemeden makbuzunu tamamlar.
  Kuyrukta işareti deckent istemcisi denetler; runtime servisi bağlanan sürecin terminalini, kimliğini ve tek kullanımlık sınamasını
  doğrular ama işaretini göremez; bu yüzden hesabınızdaki, işaretini silen ya da terminal taklit eden bir süreç orada durdurulmaz.
- **Operatörün beklettiği çalışmada yeni görev başlamaz.** Yalnızca yer ayrılmışsa işçi başlayamaz. Görevlendirmesi
  deftere yazılmış işçi başlayabilir ve işini bitirebilir. Canlı işçi, belirsiz çıkış veya çözülmemiş etki yeri tutar.
  Görevlendirme kaydı işçinin çıktığını doğruladığında ve belirsiz etki kalmadığında bekletilen görev havuzdaki ve
  kaynaktaki yerini boşaltır. Başka bir iş bu yeri hemen kullanabilir. Çalışmayı sürdürdüğünüzde kayıtlı sonuç
  yeniden yer ayrılmadan değerlendirilir. Böyle bir iş beklerken bu sürümden eski bir sürüm onu okuyamaz (`RUN_STORE_CORRUPT`)
  ve o havuzda yeni iş başlatamaz. Eski sürüme dönmeden önce bekletilen işleri sürdürüp
  değerlendirmenin bitmesini bekleyin ya da iptal edin. Başka bir görev aynı çalışmayı farklı bir nedenle duraklatırsa çalışan işçi de durdurulur.
  Deckent sonucu ve varsa yamayı kaydeder. `runRuntime.parking.timeoutMs` işçinin kendi süre sınırından kısa ayarlanır ve
  bekletme önce dolarsa işçi sonraki araç çağrısında durdurulur. Otomatik değerlendirme siz çalışmayı sürdürünce devam eder.
  `/runs`, `/run` seçicisi ve `deckent run list` park nedenini ve başka bir park üzerine konan bekletme için "ayrıca operatör
  tarafından bekletiliyor" ifadesini gösterir. Kendi süre sınırında durdurulan yoklama cevap vermez: Çalışma `EXECUTION_ENVIRONMENT_TIMED_OUT` ile
  bekletilir (kurulum kusuru olarak park edilmez, kendiliğinden yeniden denenmez) ve `deckent run resume` yeniden yoklar; o zamana
  kadar slotu tutulur ve listeler bu bekletmeyi kendi koduyla değil "ilerleme başarısız" olarak gösterir. İmaj yoklaması hataları sınırlı bir neden taşır (süre, çıkış, sinyal, ayrıştırma).
- **Teslim kartı özeti bir izdüşümdür, kanıt değildir.** Kuyruk, teslim ve dala alma kartları başlığı, neyin değiştiğini, neden kabul
  edildiğini, model kararını, riski ve evet/hayırın ne yapacağını gösterir. İşçinin kendi raporu iddia olarak gösterilir; Git değişiklik
  bilgileri (dosyalar, +/−, kapsam dışı) Git çalışma alanı bağdaştırıcısı tarafından doldurulur. Kuyruk sırası değişmedi (yürüyenler önce,
  park edilenler sonda).
- **Otonomi gölgesi yalnız öneridir.** `autonomy@1` kuralı her kuyruk bileti için onay beklerken `would-deliver` ya da `would-hold` ve
  nedenlerini kaydeder (`state/autonomy-shadow`, denetim zincirinin dışında). Hiçbir şey ona göre davranmaz; her teslim, dala alma ve geri
  alma yine sizin `y`'nizi ister ve `y/N` isteminde gösterilmez. Bilet geçişi ile ekleme arasındaki çökme o revizyon için kayıt bırakmaz.
  Kararlarınızla karşılaştırılması sonraki bir owner kararıdır. Bir işin teslim izni (sonraki madde) aynı kuralı kullanır ama kuralı
  yeniden değerlendirir; bu kaydı hiç okumaz.
- **Bir işin sınırlı teslimleri için tek onay varsayılan olarak kapalı ve dardır.** `execution.adoption.workPermit` açıkken iş kartındaki
  evetiniz, işin yolu bildirilmiş küçük parçalarının kayıtlı ve korumasız teslim dalına teslimini de gösterilen saate kadar kapsar.
  `coveredClasses: small-and-feature` seçilirse `feature` sınıfındaki parçalar da aynı sınırlarla (10 dosya, 300 satır, 64 KiB değişen metin) kapsanır; daha yüksek sınıf
  seçilemez. Sınıf, planı yazanın (çoğu kez yapay zekâ) verdiği etikettir; boyut, klasör ve test denetimleri buna bağlı değildir. Bu yüzden
  gerçek değişikliği hassas bir dosyaya dokunan parça, plan o dosyayı açıkça yazsa da hep sorar: paket ve kilit dosyaları, derleme, kurulum ve CI
  dosyaları, kancalar, ajan talimatları, `.deckent`, anahtar dosyaları, iş hedefinin kökündeki `arch.json` ve `dependencies.json` (alt klasörlerdeki aynı adlı dosyalar değil) ve yolunda policy, approval, principal, secret, audit, permission, delivery, identity, sandbox, login ya da crypto gibi bir sözcük geçen her dosya (liste:
  `assets/delivery-summary/permit-sensitive-paths.json`). Ayardaki `alwaysAskPaths` kendi kalıplarınızı ekler, hiçbirini çıkaramaz. Liste dosya ve klasör
  adlarına bakar, içeriğe değil: projenizde önemli olan yerleri ekleyin, örneğin `src/billing/**`. Süre
  evetinizden değil öneriden başlar. Yalnız deckent terminaliniz açıkken işler; ayarı açmadan önce açılmış bir terminal,
  böyle bir plan kartı gösterince ya da yeniden açılınca izni kullanır. Hiçbir parçası kapsanan sınıfta olmayan, ücretli model kullanan ya da
  kendi `delivery` alanını taşıyan iş izin almaz, bütün kartları sürer. Görev türü kapsanmayan bir sınıfa bağlıysa parça küçük diye etiketlense de
  dışarıda kalır: yalnız küçük parçalar seçiliyken hazır gelen `coding` türündeki (`feature` sınıfına bağlı) hiçbir parça kapsanmaz.
  Kendi görev türünüzün, örneğin `deckent coding template --kind claude-coding` ile eklenen türün, bir kişi terminalde seçene kadar iş sınıfı yoktur: `deckent coding template --kind claude-coding --work-class feature`.
  Sınıfsız türü, plan hangi etiketi verirse versin, hiçbir izin ve başlatma sınırı kapsamaz. Kart şimdiki sınıfı, yenisini ve neyin değiştiğini `--apply` ile de gösterir; kayıtlı bir türde yalnız sınıfı yazar.
  `deckent config set`, bir değer görev türünü başka sınıfa geçirdiğinde aynı kartı açar; `/config` penceresi ve elle yazılan `/config set` böyle bir değeri reddedip komutu söyler. Global katmanda kart, o katmanın kendi bağlarını yerleşik bağların üzerine koyarak karşılaştırır; kendi sınıflarını ya da tam bir sürüm 1 listesini getiren projede sonuç kartta görünenden farklı olabilir, bu karşılaştırma fark göstermiyorsa değişiklik kartsız da geçebilir. Kart açıkken izin ayarı ya da kayıt değişirse hiçbir şey yazılmaz: komutu yeniden çalıştırın. Sınıf, kendi sınıfını yazmayan yeni işlerin işçi modellerini, eforunu
  ve kabul kurallarını da belirler. Sınıf değişince önceden çizilmiş başlatma sınırı biter: yeniden çizin. Komut, kendi tam sürüm 1 sınıf listenizi değiştirmez ve bir türün sınıfını kaldırmaz. Ayar açıkken plan kartı, `deckent doctor` ve ayarı açan yapılandırma değişikliği neyin dışarıda kaldığını
  ve sonraki adımı söyler; dolu kartta yalnız parça sayısı görünür, o da sığmazsa hiçbir şey görünmez. Kaydında yalnız böyle bir sınıf seçimi bulunan (`classes` boş) kurulumu eski deckent reddeder: geri dönmeden önce seçimden önceki yapılandırma yedeğini yükleyin. Kart kapsanan bütün yolları
  kesmeden gösterir: en çok 12 yol; yollar uzunsa ya da kart mühürlü paketleri de listeliyorsa daha az. Hedef dalın adı da kesilmez: en çok 160 karakter. Biri sığmazsa izin oluşmaz ve kart bunu söyler. Başka bir parçanın değişikliğinden başlayan
  parça, yalnız o parça da kapsanıyorsa kapsanır ve o parça izinle ya da sizin evetinizle dala girince onun ardından girer. Kartı, boyut, yer ve her zaman sorulan yer denetimleri ve teslim o zaman hep parçanın o dalda değiştirdiğine bakar; aynı dosyaya yeniden dokunduğunda da böyledir.
  Dal artık o parçanın içeriğini aynen taşımıyorsa (geri alındıysa ya da dosyalarının yalnız bir kısmı duruyorsa) izin teslim etmez: dalın o anki hâliyle hazırlanan kart, evetin yazacağı her şeyi sayar. Dal değişmeden önce hazır olan bilet servisin bir sonraki turunda kuyruktan çıkar
  (`QUEUE_BASE_MOVED`) ve servis bir sonraki taramasında (`targetQueue.leaseMs`, varsayılan 1 dakika) parçayı dalın o anki hâliyle yeniden hazırlar. Önceden açık kalmış bir kart hiçbir şey yazmaz: Evet'i `QUEUE_CONFLICT` ile reddedilir; parçayı `/deliver` ile yeniden açın. Böyle bir değişiklik
  `targetQueue.requeueMax` hakkını bitirmez: dal değişiklikleri için en çok `targetQueue.revalidations` (varsayılan 2) kadar ek hak vardır; dal sürekli değişiyorsa parça sonunda size kalır. Size sorulmuş ya da Hayır dediğiniz parça, dal değişse de sizin kararınızda kalır. Kuyruğa izinsiz, kendiniz koyduğunuz teslim yeniden hazırlanmaz: onu `/deliver` ile yeniden hazırlayın. Arada başka bir değişiklik dosyalarından birine dokunduysa yama artık uygulanamaz:
  işçi ağsız Docker'da çalıştıysa servis parçayı bir kez yeni bir çalışma olarak yeniden çalıştırır (`targetQueue.reattempts`) ve onun kartında size sorar; başka bir işçi, örneğin kendi girişinizle çalışan kodlama işçisi, yeniden çalıştırılmaz: kartta Evet yoktur ve kart bunu söyler;
  o işi `/do` ile yeniden isteyin (`r` isteği yazma alanına koyar). Diğer parçalar onu beklemez. deckent böyle bir parçanın değişikliğini kartı için Git'ten okur, okuma başına en çok 10 saniye. Bunun için üzerine kurulduğu her parçanın çıktısını okuma ve iş hedefini kullanma yetkiniz gerekir; okuma başarısız olursa ya da bir yetki eksikse Evet'li kart açılmaz ve hata hangisi olduğunu söyler (`PATCH_UNAVAILABLE`, `POLICY_DENIED`). Kabul edilmiş parça, işin başka bir parçası başarısız olsa ya da iş kapatılsa da teslim edilir ya da sorar; `/deliver` onu listeler. Sıradaki bir parçanın denetim işi bir hatayla park ederse, siz iptal edene kadar işçi yerini tutar: `deckent run cancel --scope <kapsam> --id <id>`. İzin biten bir parçayı teslim edebiliyorken kart
  kendiliğinden açılmaz: terminal parçanın teslime hazırlandığını, sonra teslim edildiğini söyler. Kart yalnız izin parçayı teslim edemeyecekse kendiliğinden açılır ve nedenini yazar.
  Herhangi bir teslim kartı açılmadan önce (kendiliğinden, `/deliver`, sıra ya da `deckent task deliver`) servis size sorulduğunu kaydeder ve bu kayıt
  izni o parça için bitirir; iznin teslim edeceği bir parçanın kartını siz açtığınızda da böyledir. Ondan sonra kart nasıl kapanırsa kapansın (hayır, yanıtsızlık, zorla kapanan terminal, yeni bilet ya da deneme, servisin yeniden başlaması)
  parçayı yalnız sizin evetiniz teslim eder. Sonucu kenara koymak da aynıdır, geri getirseniz bile. Listelemek ya da incelemek hiçbir şeyi bitirmez. deckent size sorduğunu kaydedemezse (örneğin çalışma servisi durmuşsa) kart açılmaz ve bunu söyler. İzinli teslim çoktan başladıysa da kart açılmaz; terminal teslimin sürdüğünü söyler. Bekletilen iş hiçbir şey teslim etmez. Modeli kanıtlanmamış ya da başka bir kuralı karşılamayan parça eskisi gibi sorar; açık terminal o bileti
  giderek uzayan aralıklarla (en seyrek 16 bakışta bir) yeniden dener, böylece bekletip sürdürdüğünüz iş, size bir kart sorulmadıysa devam eder. Böyle bir işte her teslim kartı yalnız bir
  parçanın adını taşır ve evetiniz başka parçayı teslim etmez. Bir parçaya yalnız n (kuyruk biletinde ya da teslim kartında) hayır demektir; o parçanın biletini kuyruktan çıkarır; arkasındaki parçalar yeniden hazırlanıp ilerler; `/deliver` o parça için yeni bilet açar, servis kendiliğinden açmaz. Arkadaki bir parça için kendi açtığınız bilet de o anda durur ve kendiliğinden yeniden hazırlanmaz: o parçayı `/deliver` ile yeniden açın. Kenara koymak da aynısını yapar.
  Teslimi çoktan başladıysa hiçbir şey durdurulmaz ve terminal bunu söyler. Hayır yanıtı servisi en çok yaklaşık 10 saniye bekler. Esc, yalnız Enter, Ctrl+C, kartın yerini başka bir pencerenin alması, süresi dolan kart ve kapatılan ya da zorla sonlandırılan terminal yanıt değildir: hiçbir şey reddedilmez, bilet kendi süresi bitene kadar beklemeye devam eder ve izin o parçayı teslim etmez.
  Birebir kart kalan süreyi gösterir (`approvals.sessionTtlMs`, varsayılan 1 dakika, kart ilk göründüğünde başlar; servisin süresi daha erken biterse o geçerlidir). Süre dolunca terminaldeki kart okunmak üzere açık kalır ama yanıt almaz, `r` güncel kartı açar; kart kendiliğinden yenilenmez. Açık olan ya da sonra açtığınız başka bir terminaliniz kısa iş numarasını ve bekleyen parçanın başlığını bir kez gösterir, başlığı okuyamazsa kısa parça numarasını kullanır (o terminal açılırken ayar açıksa, yalnız sırası gelen parça için ve yalnız hizmet iznin size ait olduğunu doğrulayabildiyse; durdurulan bir işin, bir ayarın ya da politikanın beklettiği parça için satır çıkmaz); `/deliver` da gösterir. Teslim kuyruğu kullanan kurulumda, ayar kapalı olsa da, terminaliniz iki durumu daha bir kez söyler: kuyruğun başında yanıtınızı bekleyip arkadakileri tutan biletiniz (elle açmış olsanız da) ve servisin bilet hazırlamadığı hazır parça (başlatma sınırınız teslimi kapsamıyorsa, izni geri aldıysanız, süresi bittiyse, izin yedekten dönüşten önce ya da eski bir sürümle verildiyse ya da her teslimde sorulmasını seçtiyseniz; önceki bileti durmuş olsa da). Üçten çok yeni durum tek satırda sayılır. Satır yalnız işin izni ya da bileti size aitse çıkar; onu okumak bilet, izin ya da yanıt oluşturmaz. Anahtar, kimlik ya da kapsam kaydı da oluşturmaz: kurulumun anahtarı, kimliği ya da kapsamın kaydı eksikken ya da projenin ortak kuruluma bağlantısı artık geçerli değilken size bir şey söylenmez. İznin hâlâ kapsadığı bir bilet için, değişikliği yanıtınızı gerektirecek olsa bile (hassas dosya, boyut), ayar açıkken açılmış bir terminal onu sorana kadar bu satır çıkmaz. Başlatma sınırını başkası çizdiyse size bir şey söylenmez. Eski bir servis bu soruyu tanımaz ve satır çıkmaz. Bir parçanın bekleyen biletini yanıt vermeden kapattığınızda terminal parçanın beklediğini, durumunun okunamadığını ya da bilet bu arada durduysa durumunu ve sıradaki adımı söyler. Hayır ya da kenara koyma ile çıkan her bilet, arkadaki parçaların `targetQueue.requeueMax` yeniden sıraya alma hakkından (varsayılan 2)
  birini kullanır; hak bitince onlar da sorar. Hayır dediğiniz ya da kenara koyduğunuz bir parçanın değişikliğinden başlayan parça o değişikliği yine taşır: her teslim kartı
  bunu evetinizden önce o parçanın adıyla söyler (kayıt okunamazsa bilinmediğini söyler) ve orada evetiniz onu da teslim eder. Bu kayıtlar her etkiden hemen önce yeniden okunur: kartın söylediğinden
  farklıysa (örneğin bu arada başka bir terminalde hayır dediyseniz) hiçbir şey teslim edilmez ve güncel kart yeniden sorar; yayımlama ile dalın taşınması arasındaysa dal taşınmaz ve bilet durur. Bu son okumadan sonra, etkinin sürdüğü birkaç milisaniye içinde verilen hayır görülmez ve o teslim tamamlanır. İzinsiz işte bu satır çıkmaz; kart yalnız dosyaları listeler.
  Siz karar verirken açık bir terminal teslim istediğinde izninizin kapsadığı en eski bağımsız parça öne geçebilir.
  Terminalde kayda alınan teslim sözünüz, terminali kapatsanız da geçişe izin verir. Tek geçişte aynı sözün kapsadığı ardışık bağımsız işlerden en çok `targetQueue.batchSize` kadarı öne geçer (varsayılan 16).
  Bu geçişler iş izninin hakkını tüketmez. Yanıt, bekleyen kartın başlığını söyler. Bilet yeniden denetlenirken süresi baştan başlar. Eski kartın süresi uzamaz.
  Her işin doğrulaması ve teslim anındaki izin denetimi ayrıdır. Kaydedilmiş evet önceliklidir.
  Geçişten sonra eski kartta `y` kabul edilmez. Terminal hedef meşgulse kısa süre bekler ve güncel kartı aynı pencerede bir kez açar. Yanıt vermek için tuşa yeniden basmanız gerekir. Kartın süresi dolana kadar `n` ile verdiğiniz hayır yanıtı gösterilen her yama için kaydedilir. Servis yanıtınızı kaydedemezse karttaki bekleyen biletleri durdurur. Bu işleri `/deliver` içinde kontrol edin. Söz vermediğinizde iş izni bir bileti en çok iki kez geçebilir.
  Daha düşük bir `targetQueue.revalidations` değeri bu sınırı düşürür (sıfır iş izniyle geçişi kapatır). deckent parçanızı yeniden hazırlayıp denetler. Kartı kapattıysanız `/deliver` ile yeniden açın.
  Yeni farkı inceleyip `y` ile onaylayın. Eski sürümler teslimden sonra da v2 kuyruk kayıtlarını, süresi bu yolla yenilenen biletleri ve ortak karta verilen yanıtın denetim kaydını okuyamaz.
  Geri dönmeden önce teslimleri uzlaştırın ve ilk sıra değişikliğinden önceki doğrulanmış yedeği geri yükleyin.
  İzinsiz işte hayır, bileti eskisi gibi bekletir ve bir kart birkaç parçayı birden taşıyabilir, ama kenara konmuş olanı asla; orada
  kenara konan parçanın bileti kuyrukta kalır ve arkasındakileri bekletebilir. Yeniden deneme işi kapsanmaz;
  çakışmada kaç yeniden deneme başlayabileceğini kart söyler, `targetQueue.reattempts` sonradan yükseltilse de o iş için artmaz. Ayar sonradan daraltılırsa
  (sınıflar, dal, `alwaysAskPaths`, kapatma) önceden verilmiş izinler de durur; genişletmek onları genişletmez. `validityMs` süresini kısaltmak da onları kısaltmaz: her izin kartında yazan saatte biter. Düz `deckent approval` kartında üçüncü yanıt yoktur: izni
  `deckent permit withdraw --scope <kapsam> --run <id>` ile geri alın. İş henüz oluşmadıysa komut işi bulamaz; iş başlayınca yeniden çalıştırın. Yayımlama ile dalın taşınması arasında geri alırsanız dal taşınmaz, bilet
  durur ve yeniden hazırlarsınız. Teslim günlüğü çalıştıran olarak sizin oturumunuzu yazar; denetimdeki izin satırı `system` der. Aynı
  işletim sistemi kullanıcısıyla çalışan bir program terminalinizi taklit edebilir. Aynı hesaptaki başka bir program, terminal açıkken sınırlar içindeki hazır bir
  teslimi de tetikleyebilir ama sınırları genişletemez. İzinle giren bir parça, sonraki işleri doğrulayan test dosyalarını değiştirebilir. Sınırlar parça başınadır; iş başına
  toplam satır sınırı yoktur. Eski deckent bu ayarı içeren yapılandırma dosyasını reddeder. İzinle oluşturulmuş işi, kartı izin sığmadı diyen işi (`permitOmitted`)
  ve içinde yalnız bir geri alma (`work-permit-withdrawn`) olsa bile izin kaydı bulunan denetimi de okuyamaz: geri dönmeden önce ayarı kaldırın ve ayarı ilk açmanızdan
  ya da `deckent permit withdraw` kullanmanızdan önce alınmış yedeği yükleyin. Yedekten dönüş,
  `deckent init identity --keep` ya da `--new` ve bu yükseltme önce verilmiş izinleri bitirir: aşağıdaki "Çizdiğiniz sınırın içinde iş başlatma" maddesine bakın.

## ERP ve operasyonlar

- **Evet demeniz, MCP üzerinden önerilen işi yalnız kararı kaydeden servis çalışırken başlatır.** Evet dedikten sonra servis işi yeniden
  denetler ve bir kez başlatır; öneren istemci kapalı olabilir. Politika, bütçe veya katalog değiştiyse ya da önerenin yetkisi kaldırıldıysa
  iş durur: onayın kaydedildiğini ama işin başlamadığını okursunuz ya da yeni bir kart açılır. Servis, Evet ile başlatma arasında durursa
  sonraki servis o işi başlatmaz: işi, bütün kimlikleri yeni vererek yeni bir istek olarak yeniden gönderin (`commandId`; istekte varsa `proposalId` ve `runId`;
  `plan_run` bu ikisini kendisi üretir) ve yeni kartı onaylayın. Eski istek yinelenirse iş kabul edilir ama ilerlemez: onu iptal edip aynısını yapın. Eski sürümden çalışır kalan servis yalnız Evet'inizi kaydedebilir; o zaman da servisi yeniledikten sonra yol budur. MCP `create_run` ile doğrudan oluşturulan iş öneri kaydı
  bırakmaz; istemcisi Evet'ten sonra aynı komutu yine tekrarlar. Servis başlatmayı tamamlayamadıysa nedeni okuduğunuz yanıtta değil,
  servis günlüğündedir. Ekranınız, servis Evet'inizi kaydedip o tek başlatmayı bitirene kadar
  süre sınırı olmadan bekler; servisin yanıt süresi yalnız yanıtın gönderilmesini sayar. Beklerken bağlantı koparsa Evet'iniz kaydedilmiş olabileceği
  hâlde doğrulanamamış görünür: yeniden yanıtlamadan önce onaya bakın. Evet işi kabul eder; iş ancak yapay zekânın iş yürütme izni varsa ilerler ve
  yeni kurulum bu izni vermez. Bu durumda işin kabul edildiğini ama ilerleyemediğini ve gereken komutu okursunuz.
- **`deckent permit status`, teslim kuralı değişen bir sınırı etkin gösterebilir.** Bir güncelleme veya ayar hangi yerlerde her zaman onay
  istendiğini değiştirirse, daha önce `--delivery` ile çizdiğiniz sınır iş başlatmayı sürdürür ama bu işlerin teslimi size sorulur. Durum
  komutu bunu göstermez. Yeni işlerin yeniden sorulmadan teslim edilmesi için sınırı geri çekip `--delivery` ile yenisini çizin. Geri çekmek, `--keep` ile
  adını verdiğiniz bir iş dışında sınırın açık işlerinin de durmasını ister; eski sınırla başlamış işlerin teslimi sorulmaya devam eder.
- **Çizdiğiniz sınırın içinde iş başlatma varsayılan olarak kapalı ve dardır.** `approvals.startPermit` açıkken terminalinizde `deckent permit draw`
  her kapsam için tek bir sınır mühürler: iş sınıfları, klasörler, toplam, günlük ve aynı anda açık iş sayısı, iş başına parça ve adı yazılı bir saat diliminde son gün. Bir yapay zekâ
  aracının, betiğin ya da terminalinde kişi olmayan başka bir çağıranın bu sınır içinde önerdiği iş, o tek çağrıyla başlar ve başlatma kartı açmaz. Üst sınırlar: 200 iş, aynı anda
  16 iş, iş başına 32 parça, 92 gün. Yalnız riski düşük ya da normal olarak bildirilmiş sınıflar yazılabilir. Sınıf, planı yazanın (çoğu zaman bir yapay zekânın) verdiği etikettir.
  Görev türünün bağlı olduğu sınıf da sayılır: hazır gelen `coding` türündeki (`feature` sınıfına bağlı) her parça için `--class small,feature` gerekir.
  Ayarlarınızda hiçbir sınıfa bağlanmamış görev türü sınırın dışındadır: etiketi ne derse desin işi sorulur ve iş teslim izni de onu kapsamaz.
  `--path` ile proje köküne göre, kalıpsız, her biri en çok 160 karakterlik 1 ile 12 arası klasör yazın; kart ve `deckent permit status` hepsini gösterir. İşin her parçası yalnız kesin olarak
  içeride kalan yerleri yazmalıdır; dışarıdaki tek yer ya da dışarı çıkabilecek bir kalıp bütün işi sordurur. `src/ui`, `src/ui2` klasörünü kapsamaz ve
  büyük küçük harf ayrımı vardır. Teslimde parçanın gerçekten değiştirdiği dosyalar da denetlenir; adı değişen dosyanın iki adı da bakılır. Klasörler neyin
  sorulmadan başlayıp teslim edileceğini sınırlar; işçinin kendi çalışma alanında neyi okuyup değiştireceğini sınırlamaz.
  Aynı ya da başka klasöre yedekten her dönüş ve her `deckent init identity --keep` ya da `--new`, önce verilmiş başlatma sınırlarını ve iş teslim izinlerini bitirir.
  İzni henüz bu kuruluma bağlamayan eski bir sürümün verdikleri ve klasörsüz başlatma sınırları da yeni sürümün servisi çalışmaya başlayınca geçmez olur; izinlerin biçimini koruyan yükseltme hiçbirini bitirmez. Sınırın çizildiği iş sınıflarını ya da teslim kuralını değiştirirse, buna dayananlar size sorulur. Bitenler geçmişte okunabilir kalırlar, `deckent permit status` nedenini söyler ve yeni sınırı siz çizersiniz; bekleyen teslimler size sorulur. deckent bunu kaydedemezse
  dönüş yarım ya da kimlik belirlenmemiş, kurulum da işlem başarılana dek kapalı kalır. `deckent backup restore` kullanmadan elle geri koyduğunuz defter dosyası dönüş sayılmaz: içindeki, sonradan geri aldığınız sınır
  yeniden çalışır. Aynı yola geri konan eski disk ya da sanal makine görüntüsünde de öyledir: deckent en çok yeni bir aygıt numarası görür, bu numara olağan yeniden başlatmalarda da değişir ve hiçbir izni bitirmez. Başka projelerin bağlı olduğu ve `deckent terminal attach --relocate` ile kabul ettiğiniz kopya kurulumda da öyledir. Sınırı orada `deckent permit withdraw` ile geri alın.
  Yükseltmeden sonra eski sürümden çalışır kalan servis, yeniden başlatılana dek kendi kurallarını uygular. Yeni sürümün terminali, komutu, SDK'sı ve MCP sunucusu böyle bir servise yeni iş ve izinle teslim
  isteği vermez; `deckent permit status` da bunu söyler. Ama eski sürümden açık kalmış terminalleri ve MCP sunucularını, serviste iş öneren sohbeti, servisin zaten yürüttüğü işleri ve denetim ile istek arasındaki
  anda değişen servisi bu durduramaz: servisi yükseltmeden önce durdurun ya da hemen ardından `deckent runtime restart` çalıştırın ve o programları yeniden açın.
  Böyle bir servis çalışırken kendi istediğiniz işi onaylarsanız onayınız kaydedilir ama iş başlamaz; nedenini okursunuz, yeniden başlatmadan sonra aynı isteği aynı komut kimliğiyle yeniden gönderirsiniz.
  Sistem saati geri alınırsa günlük sayı ve son gün aşılabilir; toplam iş sayısı yine tutar.
  Bir başlatmanın son politika denetiminden hemen sonra kaydedilen kısıtlama o tek işi durdurmaz; sonraki iş için geçerlidir.
  İşletim sistemi hesabınızla çalışan her program bu sınırı kullanabilir; sınır böyle bir programı diğerinden ayıramaz.
  Kendi terminalinizde, deckent'in tanıdığı bir işaret (`cli.agentEnvironment`) olmadan çalışan yapay zekâ aracı siz sayılır ve işleri sorulur.
  Politikanın reddettiği yine reddedilir. Kendi işleriniz, sohbet planları, Masaüstü istekleri, ücretli ya da ücreti bilinmeyen model kullanan, kendi `delivery` alanını taşıyan, paket girdisi olan (o paketlere yeniden kullanım izni vermiş olsanız da), ajanı yeni ya da
  değişmiş olan, önereninin yürütmesine politikanın izin vermediği ya da sonuçlanmamış önceki işe dokunan planlar yine kart açar; zaten kartı olan istek ve okunamayan sınır da öyle. Sınır varsa ve işi
  kapsamıyorsa kart nedenini yazar. Aynı anda gönderilen iki öneri birbirini sonuçlanmamış iş olarak görebilir; o zaman biri sorulur. Sınır, iş teslim izni
  (bu maddenin yanındaki) açıkken `--delivery` ile çizilmedikçe hiçbir teslimi kapsamaz ve o iznin yaptığından fazlasını asla teslim edemez; teslim yalnız terminaliniz açıkken olur. Böyle başlayan
  iş, sınırınızın izniyle, kimseye sorulmadan diye kaydedilir; asla sizin onayınız olarak yazılmaz. İş, çalışması kaydedildiğinde sayılır.
  Böyle bir işin içindeki soruları kimse yanıtlamaz. İşçinin size sorulacak komutu ya da düzenlemesi hemen reddedilir, kart açılmaz; işçi sürdürür ve yapamadığını bildirir. Gizli yönerge taşıyan
  içeriği işçi görmez. Bir işin nasıl başladığı okunamazsa işçisinin çağrıları da aynı biçimde reddedilir. `execution.adoption.workerCheck`, `admission.registry.profiles` içindeki sade bir Docker profilini adlandırıyorsa, bundan sonra çizilen sınırın işlerinde işçi yalnız o denetimi
  (`run_check`) koşabilir; kart ve `deckent permit status` adını, sürümünü ve komutunun başını gösterir. Denetim ağsız, işçinin değişikliklerinin salt okunur kopyasında koşar; bu yüzden projeye yazan komut orada
  başarısız olur. Profilin süresi ve `approvals.requestTtlMs` içinde bitmelidir. Kopya önce işçinin sır taramasından geçer; bulgu varsa, profilin salt okunur klasörlerinde de olsa, denetim koşmaz. Docker yoksa işçiye koşmadığı söylenir; ana makinede hiçbir şey koşmaz. Profil, imajı da dahil, değişirse çizilmiş sınırlarda denetim biter:
  yeni sınır çizin. Geçen denetim yalnız işçinin kendi kanıtıdır, teslim denetiminin yerine geçmez. İşçinin koşamadığı kabul denetimi koşulmadı olarak kalır ve
  görev kabul edilmez. Denetimin kapsayıcısının kaldırıldığı doğrulanamazsa iş belirsiz biter ve denetim bu arada yeniden başlamaz. Denetim betiği sabitlenmiş değildir, işçinin proje kopyasından gelir: iş, komutun adını verdiği betiği, yanındaki
  bir dosyayı ya da `package.json` dosyasını değiştirdiyse sonuç bunu söyler; başka yerden yüklenen koddaki değişiklik fark edilmez. Eski deckent sürümü bu ayarı reddeder ve böyle bir sınırın denetim kaydını doğrulayamaz. Kendi kartıyla başlattığınız iş eskisi gibi sorar; kartla yeniden başlattığınız parça da öyle.
  Böyle bir işin hiçbir parçası başlamadan servis yeniden başlarsa iş kendiliğinden ilerlemez: iptal edin ve yeniden önerilmesini isteyin. Sınırdaki işlerden biri harcanmış olur.
  `deckent permit withdraw` size gösterdiği sınırı bitirir (bu arada başka bir sınır çizildiyse hiçbir şeyi değiştirmez ve bunu söyler), ona dayanan teslimleri durdurur ve `--keep` ile yazılan bir iş dışında açık işlerinden durmalarını ister; durması istenemeyen
  iş varsa komut onu adıyla yazar ve hatayla biter. Ayarı kapatmak yalnız yeni başlatmaları durdurur: sınırı geri almaz, başlamış işlerin teslimleri ona uymayı sürdürür. İş sınıfları
  listesi değişirse yeniden çizene dek başlatma durur. Sınır henüz Masaüstünde ya da terminal penceresinin kendi komutlarıyla çizilemez. beta.2.3 ve öncesi yeni kayıtları okuyamaz: ayarın kullanıldığı
  bir kurulumda o sürümlere dönmeyin.
- **ERP bağlayıcısı yok.** Operasyon sözleşmesi (niyet, koşullu yazım, tekrarsız yeniden gönderim, kanıtla kabul, telafi) ve
  uzantı girişi var; IFS, SAP, Oracle, Microsoft, Uyumsoft ya da Logo adaptörleri yok. Çalışan tek örnek hedef bir test
  fixture'ıdır. Core ayrıca genel bir `http-conditional` REST hedefi sunar (ETag, `If-Match`, `Idempotency-Key`; operasyonları
  ayarda tanımlanır); kimlik bilgisi göndermez. *Etki:* kimlik doğrulama isteyen ERP'ler dahil, ERP etkilerini çalıştırmak
  için kendi adaptörünüzü yazmalısınız.
- **İşlem kaydını görüntülemek için onay akışı yok.** Politika görüntüleme için onay gerektiriyorsa SDK, CLI,
  MCP ve çalışma zamanı hizmeti kaydı göstermeden `POLICY_APPROVAL_UNSUPPORTED` döndürür; Masaüstü kaydı gizler ve
  `INVENTORY_UNAVAILABLE` gösterir. İşlemi yürütme onayı, ayrıntılarını okuma izni vermez.
- **`deckent operation list` yok.** Tek bir operasyona `deckent operation inspect --scope <id> --command-id <id>` ile
  bakabilirsiniz, yani kullandığınız komut kimliklerini saklamalısınız. *Etki:* bekleyen ve belirsiz etkiler listelenemez.
  (Tek başına `deckent operation` yapılandırılmış işlem kataloğunu listeler, çalışmış komutları değil.)
- **`deckent operation execute` terminalde de komutu JSON olarak alır.** Adım adım akış henüz yok (katalogdan işlem → hedef →
  şemadan parametreler → önizleme → onay → aynı ekranda bekleme); `--schema` sözleşmeyi basar ve hatalı belge alanını adıyla
  söyler; `--example` bu katalog için başlangıç komutu yazar. *Etki:* kişi bir JSON belgesini düzenler.
- **Belirsiz bir ERP yazımından yeniden göndermeden başka çıkış yok.** Hedef yazımın olup olmadığını söyleyemiyorsa deckent onu
  kendiliğinden yeniden denemez ve kayıt hedefi meşgul tutar. Hedef sonradan doğrulayabiliyorsa aynı komut kimliğini yeniden
  gönderin, kanıtı kaydı kesinleştirir; doğrulayamıyorsa kayıt çözümsüz kalır. `EFFECT_OUTCOME_UNKNOWN` bu sonraki adımı söyler ve
  `deckent operation inspect` belirsiz ya da sahiplenilmiş kayıtta onu gösterir. `EFFECT_TARGET_BUSY` aynı kayıttaki önceki bir
  işlemin önce sonuçlanması gerektiğini söyler ama o önceki komutu adlandıramaz: komut kimliğini sizin bilmeniz gerekir. *Etki:* bir
  kişi çözümsüz kaydı henüz kapatamaz.
  İnsan beyanıyla (kanıt eki zorunlu, kabul sayılmaz) kapatma planlı.
- **HTTP 202 sonrasında hizmet uygulamayı doğrulayana kadar işlem açık kalır.** İşin ETag başlığı kayıt değişikliğini
  kanıtlamaz. 202 döndüren hizmet, aldığı `Idempotency-Key` için `GET {base}/idempotency/{key}` sorgusunu sunmalıdır.
  Hedefte `idempotencyLookup` seçeneğini açın. Hizmet bekleyen anahtarları görünür tutmalı ve yalnızca anahtarın
  bulunmadığı kesinse 404 döndürmelidir. Bu yanıt aynı anahtarla yeniden gönderime izin verir. Sorgu kapalıysa
  uygulanmış bir yazı bile doğrulanamaz. Bu protokolde sonradan reddi kesinleştiren bir sorgu sonucu yoktur.
  Aynı anahtara ait `applied` kaydı olmadan sonuç `unknown` kalır ve aynı kayda başka yazılar engellenir.
  Her yeni ERP entegrasyonunda bu sınırı devreye almadan önce ilgili ekibe bildirin.
- **M4 öncesinde HTTP 202 döndüren müşteri hedefine kademeli devreye alma yoktur (owner, 2026-12-17).** 202 kabul edildi
  ama henüz uygulanmadı demektir: böyle bir yazının sonucu uzlaştırmaya kadar bilinmez ve her kurulum kendi anahtarlarını
  gönderir. M4 dış kanıt işi gelene kadar 202 döndüren müşteri hizmetlerini yalnız test ortamlarında kullanın.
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
- **İlk kurulumun kimlik yazarken kesilmesi.** İlk kurulum, bir kimlik klasörünü oluşturduktan sonra ama kayıt
  yerine konmadan ya da katalog koruma dosyası yarım yayımlanmışken durursa, aynı komut yeniden çalıştırıldığında kimlik hatasıyla reddeder:
  deckent kaydı olmayan bir kimlik klasörünü doldurmaz ve başka bir işlemin orada bıraktığını silmez.
  *Yapabileceğiniz:* o klasöre dokunmadan bırakın ve deckent'i yeni, boş bir klasörde kurun.
- **Okunamayan ortak kayıt.** Genel klasördeki (`DECKENT_GLOBAL_HOME`) `installation/registration.json` dosyasının içeriği
  kayıt olarak okunamıyorsa deckent üstüne asla yazmaz; genel klasör onayı `PROJECT_ATTACHMENT_INVALID` ile durur. Daha yeni bir
  sürümün yazdığı ya da boyut sınırını aşan kayıt da `PROJECT_ATTACHMENT_NEWER_RECORD` ya da `INSTALLATION_FILE_UNSAFE` ile
  olduğu gibi bırakılır. Dosyayı onaran bir komut yoktur. *Yapabileceğiniz:* deckent'i durdurun, dosyanın bir kopyasını
  saklayın ve dosyayı o klasörün
  kendi yedeğinizden geri yükleyin. O genel klasörü yalnız bu kurulum kullanıyorsa, bunun yerine dosyayı başka bir adla kenara
  alıp (silmeden) aynı onay komutunu yeniden çalıştırabilirsiniz.
- **Önceden var olan genel klasöre anahtar deposu kendiliğinden kurulmaz.** İlk kurulum sürdürülünce ya da kişi, bu kurulumun
  kimliğinden önce de var olan bir genel klasörü onaylayınca kurulum tamamlanır ve anahtarlar ortam değişkenlerinden okunur.
  *Yapabileceğiniz:* servis çalışırken (`deckent runtime restart`)
  `deckent secret store --to core.secret-store.encrypted-file@1 --scope <kimlik>` komutunu çalıştırıp kartını yanıtlayın.
- **Kilitten hemen önce değiştirilen klasör.** Ortak kilit yardımcısını kullanan bir yazma, önce klasörünü denetler, sonra kilit
  dosyasını oluşturur. Hesabınızdaki başka bir süreç klasörü bu iki adım arasında değiştirirse, öteki klasörde kısa ömürlü bir kilit
  dosyası görülebilir. İçinde süreç numarası, makine adı ve zaman vardır; sır yoktur. Yardımcıyı kullanan bütün yazıcılarda aynıdır.
- **Yayımlanmış işlemler için yükseltme kontrolü.** Mevcut telafi tanımının hedef türü ilk işlemin hedef türünden
  farklıysa katalog açılmaz (`OPERATION_COMPENSATION_TARGET_KIND_MISMATCH`). Yükseltmeden önce ilk işlemle aynı
  hedef türüne sahip bir telafi tanımı seçin.
- **Telafi özgün hizmeti gerektirir.** Katalog aynı hedef türünü şart koşar. Hizmet adresi değişirse veya ilk kayıtta
  hizmet bağı yoksa `EFFECT_TARGET_CHANGED` yeni ya da yarım kalmış telafiyi durdurur. Yeniden göndermeden önce
  özgün hizmeti doğrulayın. Kayıt kimliği ve sürüm eşleşmesi tek başına hizmeti tanımlamaya yetmez.
- **Bir operasyonun onay kartı girdi alanlarını gönderildiği gibi listeler, hedef kaydın sonucunu değil.** Her üst düzey alan
  bir satırdır (katalogdaki isteğe bağlı `inputLabels` ile adlandırılır, kimlik bilgileri gizlenir, uzun girdiler sayılır); girdi
  özeti ilk satırda kalır. *Etki:* gönderileni görürsünüz, ERP kaydının hesaplanmış önce/sonrasını değil.
- **Bir ERP sonucunun kabul edilmemesinin on yedi nedeninden onunun okunabilir metni yok** (altısı kanıtla, dördü telafiyle
  ilgili); kodu görürsünüz.
- **Okuma operasyonu yalnız kayıt sürümünü döndürür,** iş verisini değil.
- **Her operasyon elle yazılmış bir JSON komutudur;** kendi komut kimliği, idempotency anahtarı ve beklenen sürümü vardır. `deckent operation --example`
  her alanı açıklanmış doldurulmuş bir katalog ve hedef, `deckent operation execute --example` onun için bir komut yazar.
- **ERP etki sonuçları henüz denetim izine kendi olayları olarak yazılmıyor.** Yetki ve politika değişiklikleri denetlenir;
  genel etki yolu sonucunu deftere yazar.
- **Ücretli Team ve Enterprise paketleri henüz yok.** Enterprise SSO, filo yönetimi ve merkezi politika hizmeti yok. Politika
  modülünün kalan parçaları (kartlı kurucu yönetici kurtarma, iki kişiyle devir, rol düzenleme, imzalı paketler) yapılmadı;
  rol düzenleme, kişi dizini ve devir ekranları Team için, diğerleri Core için planlanıyor.
- **`deckent policy grants --all` başlangıç zamanını yalnız yönetilen kalıcı onaylar için gösterir.** "Başlangıç" sütunu kuralı
  oluşturan mühürlü denetim değişikliğinden gelir; elle yazılmış ya da denetimden eski bir kural "—" gösterir ve bir kapsamın
  yalnız ilk 10 000 politika değişikliği aranır (sayfa o zaman zamanların eksik olduğunu söyler). Kişiler issuer/subject olarak
  görünür: Core görünen ad tutmaz.

## Kurulumun konumu değiştiğinde

Runtime service çalışırken taşınan bir proje klasörü bildirilir, eski yerinde yeniden oluşturulmaz (beta.2.2). Servisin
arka plan turları (iptal, model çağrısı iptali, uzlaştırma ve onun turları, Run ilerletme, teslim kuyruğu, günlük yedek,
araç zinciri yenilemesi ve worker imajı edinimi) eski yolda ne kimlik ne klasör oluşturur. Bu, klasör bir turun zaten
çalışan adımı sırasında (bir ayırma, bir görev, bir değerlendirme, bir teslim, bir kurtarma kararı, setini seçmiş bir yedek,
durumunu kaydeden bir imaj edinimi) taşındığında da, taşımadan sonra başlayan bir yedek veya yenileme turunda da (genel
ayarlar onu açsa bile) geçerlidir. Her tur ya da adım, servis yeni klasörden yeniden başlatılana kadar tipli bir retle durur
(örneğin `PROJECT_IDENTITY_UNAVAILABLE`). Servis çıktısı bu
reddi iptal, uzlaştırma, Run ilerletme, günlük yedek ve araç zinciri yenilemesi için yazar; model çağrısı iptali ve teslim
kuyruğu turları yazdırılan bir satır olmadan reddeder. Bu turlar eksik bir kurulum
kimliğini yayımlamaz ve bekleyen bir bağlama değişikliğini yapmaz; servis başlangıcı da yapmaz: proje kimliğini yazma
için açar ama kurulum kimliğini yalnız okur. İkisini de yalnız izinli bir ön plan yazması tamamlar: `deckent init` ya da
projenin kapsamına yazan bir terminal veya istemci isteği (scoped-request yazma yolu). Bağlama değişikliğinin gerektirdiği
makine kanıtı yoksa bu yazmanın da başarılı olacağı söylenemez. *Sınır:* bir adımın başlattığı harici bir programın
kendi oluşturduğu klasörler (örneğin Git'in bir görev çalışma alanını hazırlarken ya da Docker'ın imaj derlerken açtıkları),
klasör tam o anda taşınırsa eski yolda yine belirebilir; Deckent'in kendi yazıcıları bunları oluşturmaz.

Beta.2, attachment v2 ve lineage içerebilen registration v3 kayıtlarını onarmadan okur. L2 konumunda kök, inode ve dosya sistemi kimliği aynı olmalıdır; üretici yoksa aygıt numarasına geri düşülmez. Geri dönüşte v3 kayıtta revoke, detach ve unregister sürüm ve diğer alanlar korunarak çalışır. Yeni proje bağlama, konum uzlaştırma (`--relocate`), kayıt kaldırıldıktan sonra yeniden kaydetme, iptal edilmiş projeyi geri açma, model kirası değiştirme (yalnız kirayı iptal etme dahil), bağlı klasörde `all` katmanını kaldırma ve ortak yedeği geri yükleme `PROJECT_ATTACHMENT_NEWER_RECORD` ile reddedilir; bu adımlarda daha yeni sürümü kullanın. Yarım uzlaştırılmış yerel referans `PROJECT_ATTACHMENT_DENIED` ile reddedilmeye devam eder. Sürümü geri almadan önce daha yeni sürümün tüm süreçlerini durdurun. Beta.2'de bağlı klasörleri olan kaynakta aygıt numarası değişikliği hâlâ kişiyi gerektirir; beta.2.1’de yetkili bir yazma böyle bir kaynaktaki desteklenen yalnız aygıt değişikliğini uzlaştırır; tekrarlanan hedef onarımı ve uzlaştırılmış hedef üzerinden kurucunun yeniden çalıştırılması açık kalır. Eski v1/v2 boyut sınırı değişmez: tavana yakın kayıtta revoke/detach (active durum başına +1 bayt) veya unregister (alan yoksa +24 bayt) yine reddedilebilir.

beta.2 okuyucu sürümüdür (R): mevcut aygıt numarası kuralı ve F1 kesintisi değişmez. beta.2.1 (R+1) için hazırlanan, makine gücündeki v3 bağı okuyabilir; kalıcı dosya sistemi kimliği yalnız üreticisi kanıtlanan yerde (Linux ext4) karşılaştırılır. beta.2 hiçbir v3 bağı yazmaz. R+1'den geri dönüşte eşleşen v3 yeniden yazılmadan okunur; `init identity --keep/--new`, `INSTALLATION_IDENTITY_NEWER_BINDING` ile durur. Yeni sürümü kullanın veya eski kimlik kaydını yedekten geri yükleyin. Doctor dosya sistemi kimliğinin kullanılabilirliğini gösterir; yeni yazarı açmaz.

beta.2.3'ten itibaren, bağ makine gücündeyse ve makine özeti, gerçek kök yolu ve inode aynıysa, diske yalnızca yeni numara veren bir yeniden
başlatma hiçbir şeyi durdurmaz. Okumalar sürer, servis başlar ve kurulumun kendi kapsamındaki ilk yetkili yazma yeni numarayı ve denetim satırını kaydeder.
Bağlı projesi olan kaynak kendi numarasını ve proje kaydını birlikte yazar; bağlı projeler de sürer. *Sınırlar:* kaynağından başka bir diskte
duran bağlı proje, o diskin numarası değişirse yine `deckent terminal attach --relocate` ister. Projenin kendi kasası aşağıda anlatıldığı gibi kendi kaydına bakar. Diskin kendi kimliğini bilen kaynak kaydı
(ext4) başka bir disk bulursa da durur. Zayıf bağ, başka makine, kök veya inode yine
durdurur. Sonraki paragraflar beta.2'yi anlatır.

WSL yeniden başlatıldığında dağıtım diskleri farklı sırada bağlanabilir. Kurulum bağı disk aygıt numarasını
kaydettiği için proje taşınmamış olsa bile komutlar `INSTALLATION_IDENTITY_RELOCATED` hatasıyla durabilir.
Bir kaynağa bağlı olmayan ve kayıtlı kaynak olmayan projede `deckent init identity --keep` bağı günceller.
beta.2 sürümünde `--keep`, makine gücündeki bir bağda yalnız aygıt değişikliğini (`device-only`), betikler ve
AI olarak işaretlenmiş çağıranlar dahil herkesten, terminal tanığı veya politika okuması olmadan kabul eder.
Makine özeti, gerçek kök yolu ve inode aynı kalmalıdır; yalnız aygıt numarası farklıdır. v1 bağı makine gücündedir;
v2 bağında makine gücü açıkça belirtilmelidir. Zayıf bağ, eksik bağ, farklı kök/inode/özet veya desteklenmeyen
kimlik tespiti, taşınmış sınıfına (`moved`) girer. Daha yeni v3 bağının mevcut reddi korunur.
İlk bağlama (`bind`) ve bağı güçlendirme (`strengthen`) geçişleri otomatik kalır.

Taşınmış veya kopyalanmış kurulum, kendi terminalindeki kişiyi veya politika dosyasında doğrudan, açık bir kuralı gerektirir.
Kural; çağıranın `issuer` ve `subject` değerlerini, `rebind` eylemini, `installation` kaynak türünü, `moved` içeren
bir `ids` dizisini, `allow` etkisini ve `scopes: "all"` değerini açıkça belirtmelidir. Joker değerler, yalnız belirli
kapsamlara verilen izinler ve rolden gelen izinler bu yetkiyi vermez. Herhangi bir kapsamda eşleşen ret (`deny`),
kısıtlama veya onay gerektiren (`require-approval`) kural, joker ve rolden gelen retler dahil, dosya kuralı yolunu kapatır.
Politika; mevcut sahiplik, dosya izinleri ve bağlantı korumalarıyla, kapsam üyeliği veya defter erişimi olmadan yüklenir.
Hiçbir şablon veya varsayılan bu kuralı açmaz; beta.2'de onu yazan yönetilen bir yol yoktur.
Pasif terminal tanığı doğrulanamazsa önce bu kural, sonra macOS için sabit sade proje istisnası denenir; yeni bir soru sorulmaz.
Yazar, kilidi altında güncel kimlik tespitiyle sınıflandırmayı tekrarlar. CLI JSON çıktısına `class` ve `basis` yalnız
aynı düzeyde çıktı alanları olarak eklenir (`bind`/`strengthen` için `class: null`); kalıcı `lastResolution` biçimi değişmez.
`--new` her çağırana açık kalır.

Kayıtlı kaynak projede `deckent init identity --keep` ve `--new`, `PROJECT_ATTACHMENT_SOURCE_REGISTERED` ile
reddedilir; ham `UNKNOWN` hatası yerine her biri için ayrı Türkçe/İngilizce açıklama gösterilir. Hiçbir şey değiştirilmez.
Yeni kimlik proje bağlarını koparır; `--keep` bu bağları henüz uzlaştıramaz. Kaynağı doğrulanamadığı için reddedilen
bağlama, kayıtlı kaynak klasörünü yalnız yerel kullanıcıya gösterir. Kaynağın **bağlı projesi yoksa** (etkin ya da bekleyen),
o klasörde şu komutları bu sırayla çalıştırın:

```sh
deckent terminal attach --unregister --apply
deckent init identity --keep
```

Kaynak proje yeniden çalışır. Başka klasörleri ona bağlamak için onu yeniden kaydedin:
`deckent terminal attach --register --scope <kaynakKapsamı> --apply`. Bu, yeni bir kayıt yazar.

Kaynağın **bağlı projeleri varsa** ilk komut, her biri ayrılana kadar (`deckent terminal attach --detach <projeKimliği> --apply`)
`PROJECT_ATTACHMENT_SOURCE_REGISTERED` ile reddedilir. Bu yol taşınmış kurulumda doğrulanmadı; beta.2’de orada yedekten
geri yüklemek dışında çıkış olmayabilir. Koruma olduğu gibi kalır. beta.2.1’de gerçek bir taşıma, aşağıdaki tanıklı taşıma komutuyla kaynağı korur; beta.2 kayıtlı kaynağı kurtarmayı düzeltmez.

### Beta.2.1 kurulum bağı yazıcısı

Makine ve doğrulanmış dosya sistemi kimliği birlikte varsa, yetkili kapsam yazısı saklanan uyumlu bağı aynı kurulum kimliğiyle yükseltebilir. Reddedilen yazı kimlik baytlarını korur ve ilk kopyayı oluşturmaz. İlk uyumlu kayıt, `identity.json` yanında `identity.pre-v3.json` olarak aynen saklanır. Olağan yedekleme ve geri yükleme iki dosyayı da taşır. Daha eski bir okuyucuya dönüş için yazıcı sürümü, durdurulmuş bağımsız bir kurulum, mevcut ve ilk kopya özetlerinin doğrulanması ve seçilen eski okuyucunun bu kaydı kabul ettiğine dair kanıt gerekir. Yönetilen geri yüklemede iki dosyanın kurulum kimliği aynı olmalıdır. `--new` ile oluşturulan kopya önceki kurulum kimliğini geri yükleyemez.

Tanıklı `deckent terminal attach --relocate --scope <sourceScope> --apply` komutu, gerçek taşıma sonrasında kaynak kurulum kimliğini korur. Yetkili kaynak yazısı desteklenen aygıt numarası değişikliklerini de uzlaştırabilir. Sonraki proje bağlama işlemi uzlaştırılmış kaynağı kullanır. Kayıt ve kimlik yayımları arasındaki kesinti, kaynağı beta.2'de kullanılamaz bırakabilir. Bu durumda beta.2 kayıtlı kaynakta `--keep` seçeneğini ve v3 kayıtta `--relocate` işlemini reddeder. Yeni kaynak kanıtıyla onarım için beta.2.1'e dönün. Aynı noktada kesilen tanıklı taşıma, eski kökün artık bulunmadığı doğrulandıktan sonra tanıklı taşıma komutuyla sürdürülebilir.

Tekrarlanan hedef onarımı ve uzlaştırılmış hedefte kurulum işleminin yeniden yürütülmesi ayrı çalışmalardır. Gerçek beta.2 ikilisine dönüş ve kurulu kurtarma yürüyüşleri sürüm kabulü gerektirir.

**beta.2.3’e tek adım dönüşte korunan taşımalar.** Yeni kayıtları yalnız beta.2.4 yazar.
Korunan taşımada `deckent init identity --keep` için terminalde kişi tanığı veya hem açık politika
kuralı hem de belirlenen hedefte geçerli özel izin gerekir. Klasör kopyası veya yedek bu izni taşımaz.
Sade macOS istisnası geçmez. Taşıma izninin yeri hedefteki işletim sistemi hesabının ev dizinindeki
`~/.deckent-rebind/<installationId>.json` dosyasıdır. İzin bu hesap ve makine için geçerliyse ancak hedef
eşleşmiyorsa ileti ve JSON `params.dataRoot` alanı izindeki veri klasörünü gösterir. Devam etmeden
önce hedef proje klasörünü doğrulayın. Varsayılan düzende `.deckent` projenin hemen altındadır.
Ancak `/data/sales/.deckent` bile `/work/app` projesi için seçilmiş özel bir veri klasörü olabilir.
Dosya yoksa (`params.permission` değeri `missing`) projeyi nereye taşıdığınızı
doğrulayın. Tek başına kopyadan hedef öğrenilemez. Yalnızca özgün kurulum artık kullanılmıyorsa hedef proje klasöründe desteklenen
bir yerel terminal açın ve `deckent init identity --keep` komutunu otomasyon olmadan kendiniz çalıştırın.
Kontrol kaydı eksik ya da tutarsızsa veya yeni kimlik gerekiyorsa kayıtları koruyup
beta.2.4 kullanın. Yalnız aygıt onarımı ve kayıtlı kaynak koşulları değişmez. Aynı hesaptan dosya
düzenlemeye ve tüm makineyi geri almaya karşı güvence yoktur. Örnekle yapılan prova gerçek beta.2.4
yazıcısından dönüşü kanıtlamaz. Bu kayıtlarla beta.2.2’ye dönmeyin.

Eski kurulumlar için beta.2 yeniden bağlama sınırları (owner yanıtları 79/81/82/88/89/92/93/94):

- Makine kimliğini (yapılandırılmış kimlik dosyası dahil), yolu ve kök inode'unu koruyan her kopya `device-only` sayılır
  ve kabul edilir: tüm disk klonları, başka bilgisayardaki VM/WSL/konteyner imajları, birimin anlık görüntüleri/klonları
  ve kök inode'u sabit kalan bir bağlama noktası olan klasör. Aynı makinede anlık görüntüye geri dönüş, geri alınmış
  politika izinlerini de geri getirir.
- `moved` kuralı politika dosyasıyla taşınır: bu kuralı içeren kopya kendisini kabul eder; aynı hesapta çalışan bir süreç
  kuralı yazabilir.
- AI olarak işaretlenmemiş, aynı hesapta kendi terminaliyle çalışan bir ajan kişi tanığını geçer. Ajan da kişi de
  kalıcı kayıtta aynı işletim sistemi hesabıyla ve işlem zamanıyla kaydedilir. Sınıf, dayanak ve kural kimliği yeniden bağlama denetim
  kaydında beta.2.3 ile yer alır.
- Terminal tanığı üreticisi bulunmayan macOS'ta yalnız sade bir proje, AI çağıranlar dahil, taşınmış kurulumu tanıksız
  yeniden bağlayabilir. Sade proje; proje bağlantı referansı, `sharedRegistrationId` ve bu kurulumu veya klasörü
  (kaynak ya da kayıtlı proje olarak) adlandıran kullanıcıya ait hiçbir kayıt bulunmaması demektir; kaydı kaldırılmış
  geçmiş de buna dahildir. Aynı kullanıcının ilgisiz bir kaynağı tek başına engel değildir. Daha önce paylaşılmış proje
  bu istisnayı kullanamaz; mevcut proje bağlantısı korumalarının kimliği yeniden bağlamaya izin verdiği yerde açık kural
  geçerlidir, ancak taşınmış kaynağı uzlaştırmak yine macOS'ta bulunmayan terminal tanığını gerektirir.
- `init identity --new` her çağırana açık kalır. Aynı ana makinede yeni kimlik alan bir kopya, kopyalanmış politika
  izinleriyle çalışır; kasa ve model kullanım hakları taşınmaz.
- Makine kimliği yoksa (birçok konteynerde olduğu gibi), zayıf bağ aygıt değişikliğinden sonra her zaman kişiyi veya
  kuralı gerektirir.
- Aynı hesapta çalışan süreçler `identity.json` veya `policy.json` dosyasını doğrudan yeniden yazabilir. Eski bir
  sürüme dönmek bu kapıyı kaldırır. Kuralın adlandırdığı kimliğin `issuer` değeri ana makine adıdır; pod'ların ana
  makine adları değişirse kural eşleşmeyebilir [doğrulanmadı].
- Kayıtlı kaynak, kayıtlı klasöründe `init identity --keep` komutunu hâlâ reddeder; yalnız aygıt değişikliğinde kaynak
  onarımı ayrı bir karttır. Başka klasöre taşınır veya kopyalanırsa `moved` sayılır: kişi veya dosyadaki kural kimliği
  yeniden bağlar; `deckent terminal attach --relocate` çalıştırılana kadar proje bağlantı kayıtları uzlaştırılmamış kalır.
- Politikadaki ret, ne yalnız aygıt değişikliği onarımını ne de kendi terminalindeki kişiyi durdurur: beta.2'de kurum
  politikası yeniden bağlamayı daraltamaz ve role dayalı izinler bu yetkiyi veremez.

beta.2.3'ten itibaren proje kasasının kaydı, yazıldığı bilgisayarı da tanır: kurulum kimliğinin kullandığı anahtarlı özetle ve deckent'in okuyabildiği
yerde (ext4) diskin kendi kimliğiyle. Yalnız disk aygıt numarası farklıysa, o bilgisayar şu an kanıtlanıyor, bilinen disk aynı ve proje hâlâ kayıtlı klasöründeyse (bağlı Git çalışma ağaçları ana ağaç sayılır) kasa soru sormadan
açılır; okuma kaydı hiç değiştirmez. Bu kural veri klasörü ve Git deposu için ayrı ayrı uygulanır.
- Önceki sürümden kalan kasa bu kaydı, aygıt numarası hâlâ kayıttakiyle aynıyken yapılan ilk izinli anahtar veya izin değişikliğinde alır.
- Böyle bir kasa zaten kapandıysa (`SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE`) bir kişi, projenin kendi klasöründe ve kendi terminalinde `deckent secret handover --scope <kapsam>`
  çalıştırır ve tek kartı onaylar. Kart, bilgisayarın kanıtlanamadığını ve neyin yeniden bağlandığını söyler. AI, boru, `--json` ve `--yes` onaylayamaz.
- Makine kimliği yoksa (bazı konteynerler) kaydedilecek bir şey yoktur; kasa her numara değişiminde kapanır ve aynı kartı ister. Bunu önlemek için
  konteynere bir makine kimliği verin (`installation.machineIdentity.source`). Burada önce kurulumun kendisi durabilir (`INSTALLATION_IDENTITY_RELOCATED`); o zaman karttan önce `deckent init identity --keep` gerekir.
- Kaydı başka bir bilgisayarı veya diski gösteren kasa, aygıt numarası farklıysa kart almaz. Onu kendi bilgisayarında ve diskinde kullanın. Bu durum, disk veya
  disk görüntüsü başka bir bilgisayara taşınıp her şey aynı yolda kalınca oluşur. Proje oraya kalıcı olarak geldiyse onu veri klasörüyle birlikte başka bir yola taşıyın. Yeni klasörde kimliği koruyun
  (`deckent init identity --keep`; başka projelere hizmet eden ya da `deckent init policy` ile kurulan kurulumda `deckent terminal attach --relocate --scope <kapsam> --apply`),
  sonra bir kişi kendi terminalinde `deckent secret handover --scope <kapsam>` çalıştırır ve kartı onaylar. Anahtarlar ve izinler birlikte gelir. Bu kuruluma bağlı başka proje yoksa bunun yerine boş bir
  kasayla başlayabilirsiniz: yeni klasörde bu adımların yerine `deckent init identity --new` çalıştırıp anahtarları yeniden saklayın. Kimlik bir kez korunduktan sonra bu komut eski yerde reddedilir.
  Başka projelere hizmet eden, taşınmış bir kaynakta bu komutu hiç çalıştırmayın: deckent orada reddetmez ve o projeler kaynağını kaybeder. Taşınan kaynağa bağlı projeler bağlı kalır; kaynağın klasörlerini kopyalamayın, yeniden adlandırın. Bağlı projenin kendisi yolunu değiştiremez. deckent'i durdurun, projenin
  veri klasörünü (`.deckent`) yeniden adlandırın, yerine bir kopyasını koyun (`cp -a`) ve orada yalnız devri çalıştırın. Anahtarlar açıldıktan sonra yeniden adlandırılan klasörü silin.
- *Geri dönüş:* önceki sürüm, yeni kaydı olan kasayı açamaz. `SECRET_PROJECT_VAULT_OWNERSHIP_LOST` bildirir ve `deckent init identity --new` önerir;
  bu öneriye uymayın, kasa geride kalır. beta.2.3'e veya sonrasına dönünce kasa yeniden açılır.
- Aynı ileti projenin kayıtlı yerinde çıkarsa kasa klasöründeki sahiplik kaydı eksik veya bozuktur. Orada `deckent init identity --new` reddedilir ve
  hiçbir şeyi değiştirmez; bu sürümde kaydı onaran bir komut yoktur. Kasa klasörünü saklayın: anahtarlar hâlâ içindedir.

Sahip yolu yoksa veya inode farklıysa mevcut devir kuralları sürer. Bu değişiklik kişisel
sır deposunu onarmaz ve proje güvenini yenilemez.

### Kişisel depo ve yedekten dönüş

Seçili depoyu `deckent secret store --list` ile kontrol edin. Benimseme seçili şifreli depo içindir.
Şifreli depoya geçerken de hiçbir şey taşınmadan önce aynı karar sorulur.
Yeni kurulumda ilk yazmayı kendi terminalinizde onaylayın. Bunun yerine ortam değişkenleri seçiliyse
anahtarı servisin ortamında tanımlayın. Deckent bu depoya anahtar yazamaz.
Depo klasörleri özel dizinler (0700) olmalıdır. Üst dizinler size veya root kullanıcısına ait olmalı ve gruba ya da diğer kullanıcılara yazma izni vermemeli.

Linux'ta yükseltmede şifreli depo seçiliyse kendi terminalinizde `/provider` açın veya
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

Yükseltmede kişi mevcut depoyu bir kez güncel olarak benimser. Önce kaynağını kontrol edin. O ana kadar geri alınmış bir
depo veya kayıtla birlikte eski görüntüye dönmüş bir makine ayırt edilemez. beta.2.2'ye dönmeden önce tüm yeni süreçleri
durdurun. O sürümde bu denetim yoktur. Orada yapılan değişiklikler bir sonraki yükseltmede dosyanın açılmasını engelleyebilir; bkz. [beta.2.2'den yükseltme](#beta22den-yükseltme).

Bu karar, defter henüz yükseltilmemişken de verilebilir. Böylece yükseltmeden önce zorunlu olan yedek parolasını okuyabilir.
Denetim kaydı, servis defteri yükseltene kadar imzalı makine kaydında durur. Sonra deftere bir kez aktarılır.
Bu yedeğin parolası kayıtlı değilse başlamayan servis gereken komutları söyler. `deckent secret set BACKUP_PASSPHRASE --main`
yükseltmeden önce de çalışır; kendi terminalinizi ve şifreli depoyu gerektirir. Başka depodaysanız önce şifreli depoya geçin.

Şifreli depo seçilmiş ama hiç yazılmamışsa aynı komut depoyu boş başlatmayı önerir. Daha önce anahtar kaydettiyseniz vazgeçin ve
önce şifreli dosyayı ve anahtarını yedeğinizden geri yükleyin. Öneri için konumda depo dosyası, anahtar, giriş bağı, kurulum
makbuzu ve makine kaydı bulunmamalıdır. Yalnızca bir kısmı eksikse depo kapalı kalır.

Güven kaydı hiçbir Deckent yedeğine girmez. `.deckent-trust` silinirse veya depo dosyaları değişirse depo kapalı kalır ve benimseme
reddedilir; hesabın bütün olarak taşınması aşağıda anlatılır. **Yalnız Deckent yedeğinden kurulan yeni sunucuda bütün anahtarlar yeniden girilir.**
Yapabiliyorsanız asıl dosyaları ve kaydı birlikte geri yükleyin. Yapamıyorsanız kendi terminalinizde `deckent secret store start-empty --scope <kapsam>` çalıştırın. Komut eski
dosyayı, anahtarı ve giriş bağını `.set-aside` ekiyle yeniden adlandırır, bir daha açmaz ve boş bir depo
başlatır. Bütün anahtarları yeniden girin ve aboneliklerde yeniden oturum açın. Sağlayıcı anahtarlarınızın ayrı ve güvenli bir
kopyasını saklayın. Karar denetim kaydına girer. Komut, açılan depoyu ve
benimsemeyle ya da katılmayla açılabilecek depoyu reddeder. Dosyalar imzalı kayda uyuyorsa ve listedeki başka bir kurulumun klasörü
duruyorsa, bu kurulum makineyi nasıl görürse görsün komut yine reddeder. İleti o klasörü gösterir. Ortak depo yalnızca dosyaları bozuksa
veya listedeki başka hiçbir klasör yoksa kenara ayrılır. Sonra diğer her kurulum yeni depoya katılmalıdır.

Aynı işletim sistemi hesabındaki birden çok kurulum tek şifreli depoyu kullanabilir. Depoyu ilk kurulum benimser. Sonraki her kurulum,
yeniden kurulan kurulum ve klasörü taşınan kurulum aynı `deckent secret store adopt --scope <kapsam>` komutuyla katılır. Kart, depoyu
kullanan kurulumları gösterir. Katıldıktan sonra hepsi bütün anahtarları okur, değiştirir ve siler. Katılma hiçbir anahtarı değiştirmez ve
yalnızca dosyalar imzalı kayda birebir uyarken mümkündür. Kayıt en çok 16 kurulum tutar. Liste doluysa katılan kurulum, klasörü artık
bulunmayan ilk kurulumun yerini alır. O klasör geri gelirse (örneğin ayrılmış bir disk) kurulum yeniden katılır.
Abonelik oturumu onu açan projede veya kurulumda kalır. Yeniden kurulan dahil başka biri onu kullanamaz. Öteki anahtarların
benimsenmesini hiçbir zaman durdurmaz. Yeri artık uyuşmuyorsa orada bağlantıyı kesip yeniden giriş yapın.

Depo bir makine kimliği ister: `/etc/machine-id` veya bilgisayarda o yoksa `installation.machineIdentity.source` ayarındaki dosya.
İkisi de yoksa ortak şifreli depo kapalı kalır. Bu, beta.2.2'ye göre bir değişikliktir: beta.2.2 depoyu makine kimliği olmadan da açıyordu.
En çok konteynerleri etkiler, çünkü görüntülerinde `/etc/machine-id` çoğu zaman yoktur veya boştur. Depoyu orada açmak için kalıcı bir birimde
tek bir kimlik dosyası tutun, onu `installation.machineIdentity.source` ayarında gösterin, `deckent init identity --keep`, ardından
`deckent secret store adopt --scope <kapsam>` çalıştırın. Her konteynerle yeniden oluşturulan dosya her seferinde yeni bir kimlik verir ve depoyu yine kapatır.
Kurulum klasörünü, genel klasörü ve `.deckent-trust` kaydını tutan ev klasörünü de kalıcı birimlerde tutun. Bu kayıt olmadan yeni konteyner depoyu kapalı bulur.
Kalıcı bir kimlik dosyası yoksa ortam deposunu kullanın ve anahtarları servisin ortamında tanımlayın.

**Diskler.** Kurulum klasörü, genel klasör ve hesabın ev klasörü bu bilgisayarın herhangi bir diskinde olabilir. Üç durum ayrılır:
- *Tanınan:* SATA, PCIe NVMe veya Hyper-V/WSL diskinde, kökünden bağlanmış ext4. Deckent her erişimde dosya sisteminin kimliğini denetler.
- *Tanınmayan:* örneğin btrfs, xfs, sanal makine ve bulut sunucularının virtio diskleri, SD kartlar, USB ve Xen diskleri, görüntü dosyaları, konteyner katmanları (overlay),
  Docker birimleri ve bağlanan klasörler. Benimseme kartı bunu söyler ve bir kişinin terminalde vereceği tek onay depoyu açar. AI, MCP ve boru bunu onaylayamaz.
  Deckent bundan sonra diskin uzak olup olmadığını anlayamaz ve diskin bir kopyasıyla değiştirildiğini fark etmeyebilir. ext4, xfs ve btrfs dışındaki dosya sistemlerinde
  klasörlerin düğüm (inode) numaralarını da denetlemez. Makine kimliği, imzalı kayıt ve eski, değişmiş ya da yarım kalmış dosyaların reddi aynı kalır.
  `deckent doctor` zayıflayan denetimi göstermeyi sürdürür. Yerel disk gibi görünen bir bulut diski yerel diskten ayırt edilemez.
- *Uzak veya paylaşılan:* NFS, SMB/CIFS, 9p (WSL'deki `/mnt/c` dahil), FUSE, virtiofs, VirtualBox ve VMware klasörleri, Ceph ve öteki küme dosya sistemleri ile iSCSI, RBD, NBD, DRBD,
  Fibre Channel ve ağ üzerinden NVMe. Depo orada hiçbir zaman açılmaz ve hiçbir onay bunu değiştirmez. FUSE, NTFS gibi yerel bir diski gösterdiğinde de reddedilir.
  beta.2.2 bunu denetlemiyordu. Yükseltmeden önce klasörleri bu bilgisayarın bir diskine taşıyın veya ortam deposuna geçin. Konteyner, bir birimin ağdan geldiğini
  her zaman göremez; o durumda disk tanınmayan sayılır.

Tanınan bir disk artık tanınmıyorsa (örneğin virtio diske geçildiyse) bir kişi aynı kartı yeniden onaylayana kadar depo kapanır.
Her kurulum bunu kendi klasörü için onaylar. Anahtarlar kalır, değişmiş dosyalar yine reddedilir. Kişi onayı olmayan kurulum adımı böyle bir diskte depoyu hiçbir zaman açmaz: ilk anahtar sorar.
btrfs'te ve konteynerlerde yeniden başlatma diske başka bir aygıt numarası verebilir. Depo da kurulumun kendi kimliği de buna bağlı değildir; onlar için kimsenin bir şey yapması gerekmez. Projenin kendi kasası da kaydı bu bilgisayarı gösteriyorsa açılır; önceki sürümden kalan kasa bir kart isteyebilir. Bir istisna var: yalnız `deckent init policy` ile kurulan bir kurulum genel klasöre dil yazmaz. O klasörün aygıt numarası değişirse deckent bir kez onayınızı ister (terminalde `deckent terminal attach --register --scope <scope> --apply`). Komutlar bu sırada çalışmayı sürdürür.
btrfs, xfs ve virtio kuralları deneme diskleriyle, benzetilmiş disk bilgisiyle ve konteynerlerle sınandı; bunlarla çalışan gerçek bir bilgisayarda veya bulut sunucusunda denenmedi.
ChatGPT girişi, beta.2.2'de de var olan daha sıkı kuralını korur: yalnızca bu bilgisayarın deckent'in tanıdığı bir diskinde çalışır ve yukarıdaki kart bunu değiştirmez.

Hesabın her kurulumunda aynı dosyayı gösterin. Dosya farklıysa veya `/etc/machine-id` sonradan oluşur, değişir ya da okunamazsa depo başka bir
bilgisayardan gelmiş görünür ve kapalı kalır. Dosya farklıysa iletide adı geçen kurulumun dosyasını gösterin, `deckent init identity --keep`,
ardından benimseme komutunu çalıştırın. Öteki durumlarda `/etc/machine-id` dosyasının önceki durumunu geri getirin.

**Başka bilgisayara, diske veya genel klasöre taşıma.** Yeni bilgisayarın adı eskisiyle aynı olmalıdır. Eski bilgisayarda deckent'i durdurun. Kurulum klasörlerini, genel klasörü ve ev klasöründeki `.deckent-trust`
klasörünü birlikte, her birini aynı yola (genel klasör başka bir yol alabilir), sahipleri ve izinleriyle kopyalayın. Yeni bilgisayarda kendi terminalinizde
`deckent secret store adopt --scope <kapsam>` çalıştırın. Tek kart kurulumun kimliğini korur ve depoyu bütün anahtarlarıyla taşır; önceden
`deckent init identity --keep` çalıştırdıysanız kart yalnız depoyu sorar. Hem kimliği koruma yetkisi hem de politikada depoyu değiştirme izni gerekir. AI, MCP, boru ve
`--yes` bunu onaylayamaz. Öteki her kurulum ardından aynı komutu bir kez çalıştırıp katılır. Kart, kayıtların tuttuğu kadarıyla önceki yeri gösterir. Denetim kaydı depoyu kimin, ne zaman, hangi yerden hangi yere taşıdığını (özet olarak) söyler.
Taşıma yarıda kalırsa komutu yeniden çalıştırın. Sonra:
- Eski kopya başka bir bilgisayarda kaldıysa o bilgisayarı kapatın. deckent taşımayı kopyadan ayıramaz ve eski kopya kendi deposunu açmaya devam eder. Şüpheniz varsa sağlayıcı anahtarlarını yenileyin.
- ChatGPT oturumunu yeniden açın. Kendi kasası olan proje, kasasını eskisi gibi `deckent secret handover` ile yanına alır. Komut `SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE` ile reddedilirse yukarıda anlatılan çıkış yolunu izleyin; başka bir kuruluma bağlı proje yolunu değiştirmez.
- Bağlı proje varsa sıra şudur: önce her bağlı projede `deckent terminal attach --relocate --scope <kapsam> --apply`, sonra kaynakta benimseme komutu; onun tek kartı kaynağın kaydını da
  günceller. Bağlı projelerin hepsi taşınmadan kaynak reddeder.
  Bu, önceki bir taşımadan veya yeniden başlatmadan sonra da, kaynakta önce `--relocate` çalıştırıldıysa da geçerlidir: proje başına bir komut, bir kart. Projenin anahtarları ve model izni korunur.
  Kart, klasörün ve kayıtların o andaki hâli içindir. Bu sırada biri değişirse komut `PROJECT_ATTACHMENT_CHANGED` ile durur; yeniden çalıştırın.
  Bu, güncellemeden hemen sonra, projenin kayıtları servisin yükseltmesini beklerken de çalışır.
  *Sınır:* o kayıtlar taşımanın denetim satırını henüz alamaz. Komut denetim kaydının eksik olduğunu bir kez bildirir; satır sonradan eklenmez.
  Kayıtları hâlâ eski biçimde olan proje de `--relocate` için denetim satırı almaz ve uyarı görmez.
  *Sınırlar:* proje aynı yolda olmalıdır; başka yoldaysa ret iletisi kayıtlı yolu söyler. Yeni dosyaları yalnız siz, kendi terminalinizde onaylayabilirsiniz; kişisiz onarım
  yine yalnız aynı klasörün yeni aygıt numarasını kabul eder. deckent aynı yoldaki bir kopyayı taşımadan ayıramaz.
  `terminal attach --lease-revoke` ile geri alınan model izni, `terminal attach --preview --scope <kapsam>` önizlemesinin gösterdiği `--restore` komutuyla geri verilir. `--revoke` veya
  `--detach` ile geri alınan bağlantı ise, kaynağın kaydı bir kez uzlaştırıldıysa bu sürümde geri getirilemez.

Yalnız imzalı kayda birebir uyan dosyalar taşınabilir. Değişmiş, eski veya eksik kopyalanmış dosyalar, başka bir anahtar ve bitmemiş bir yazma reddedilir; bitmemiş yazmayı depoyu eski
bilgisayarda bir kez açarak tamamlayın. deckent başka yerde daha yeni ve eksiksiz bir kopya olduğunu göremez. Yolu değişen genel klasör kurulumun kendi makbuzuyla bulunur; makbuz yoksa
taşıma önerilmez.
*Sınır:* anahtarlar yeni yolda değiştikten sonra genel klasör eski yoluna geri taşınamaz: orada kalan güven kaydı öncelik alır ve taşıma durur.
*Sınır:* taşımanın denetim satırı kişinin kararını depo taşınmadan önce kaydeder; taşımanın tamamlandığını kanıtlamaz.

Hiçbir şeyi taşımadıysanız bunun yerine `/etc/machine-id` dosyasını veya `installation.machineIdentity.source` ayarını düzeltin: taşıma, depoyu öteki kurulumlara katılana kadar kapatır.

**Konteynerler ve birden çok sunucu.** Şifreli depo tek bir bilgisayara aittir. Konteynerler yenileniyorsa veya aynı işi birden çok sunucu yapıyorsa anahtarları dış bir kaynakta tutun ve
deckent'e ortam deposuyla ya da servisin ortamını ayarlayan, salt okunur kendi yardımcınızla verin. deckent'in hazır bir kasa ürünü bağlayıcısı yoktur.

Kayıt klasörün kendisini gösterir, yolunun nasıl yazıldığını değil: sondaki `/` ve genel klasörün üstündeki bir sembolik bağ aynı depoyu açar.
beta.2.2'deki gibi genel klasörün kendisi sembolik bağ olamaz; üstünde bağ varsa kurulum, `deckent init identity`, bağlı projeler ve ChatGPT girişi
yolu reddeder. Orada `DECKENT_GLOBAL_HOME` için bağsız (fiziksel) klasörü yazın. İlk kurulumun genel klasörü onay beklerken klasör bir bağsa
`terminal attach --register` reddedilir (`INSTALLATION_FILE_UNSAFE`); `DECKENT_GLOBAL_HOME` değerini fiziksel klasör yapın. Servis başka bir genel klasörle çalışırken her depo kararı, hiçbir şey yazılmadan
reddedilir; kişi onayladıktan sonra, son olarak da karar kaydedilmeden hemen önce servise yeniden sorulur. Tam bu andan sonra başlayan bir servis görülmez. Eski sürümlü ya da yanıt vermeyen servis klasörünü bildiremez: bu durumda anahtar yazma ve depo
taşıma yine reddedilir, ama `adopt`, `start-empty` ve abonelik girişi devam eder. Böyle bir servis başka bir genel klasör kullanıyor olabilirse önce onu
durdurun ya da güncelleyin. Bağlantıyı kabul edip hiç yanıt vermeyen servis kartın süresini de (varsayılan bir dakika) tüketir. `adopt`, `start-empty` ve abonelik girişi
siz onayladığınız hâlde süre aşımına uğrayabilir, başka bir anahtar komutu da `SECRET_STORE_BUSY` yanıtı verebilir. O servisi durdurup komutu yeniden çalıştırın. İlk kurulum (`deckent init policy --apply`) yeni kaydını hazırlarken, komut sürerken genel klasörün başka bir klasörle değiştirilip
değiştirilmediğini denetlemez. Depo bu yüzden kapalı kalırsa hiçbir anahtar kaybolmaz ve ileti sıradaki komutu söyler.

Karar kuruluma aittir: tek karardan sonra kurulumun bütün kapsamları ve bağlı projeleri depoyu kullanır. Hangi kapsamın bir anahtarı
okuyacağına, yazacağına veya sileceğine yine politika karar verir. Yükseltmeden sonra önce kaynak kurulumun servisini başlatın
(klasöründe `deckent runtime restart`). Defteri yükseltilene kadar bağlı projeleri durur. Anahtarları ayrı tutmak için proje kasasını kullanın:
`deckent secret set <AD> --project --scope <kapsam>`.

Yükseltme sırasında makine kaydı imzalandıktan sonra kurulum makbuzu yazılamadan işlem durursa aynı benimseme
komutunu yeniden çalıştırın. Yalnızca aynı kurulumu, kapsamı ve depoyu onaylayın. Deponun değişmesi veya kaydın başka
bir işleme ait olması yeni bir benimseme hakkı vermez. `start-empty` yine kullanılabilir. Yalnızca makbuz kayıp veya hasarlıysa ve
depo kaydına hâlâ uyuyorsa aynı komut onu yeniden onaylar ve anahtarları korur.

Bir anahtar yazılırken veya silinirken bilgisayar ya da işlem durursa depo eski veya yeni içerikten hangisi eksiksizse onunla sürer.
Eski içerik yalnızca imzalı kayıt o yazmayı hâlâ bitmemiş gösterirken ve tam olarak ondan önceki içerikse kabul edilir. Başka her eski kopya reddedilir.

`start-empty` yarıda kalırsa yeniden çalıştırın: bıraktığı klasörden devam eder ve bekleyen denetim kayıtları onunla taşınır.
İmzası doğru ama konumu uyuşmayan bir kayıttan yalnızca denetim kayıtları alınır, güveni alınmaz. Geçerli imzası olmayan kayıtlar
kenara ayrılan klasörde kalır ve kart bunu söyler. Okunamayan bir kayıt veya depo dosyası depoyu okunamıyor diye kapatır ve hiçbir
şeyi taşımaz. İzinleri veya diski düzeltip komutu yineleyin.
Defter yükseltilmeyi beklerken her karar, servis onu deftere taşıyana kadar makine kaydında değişmeden bekler. Kayıt bütün projeler için
toplam en çok 256 ret tutar. Sonraki retler yine reddedilir, ancak bir servis başlangıcı yer açana kadar kaydedilmez.
Öteki izinli değişikliklerin 64'lük ayrı sınırı vardır; dolunca işlem sıradaki adımı söyleyerek durur. Benimseme,
`start-empty`, şifreli depoya geçiş ve yedek parolasını kaydetme için sayı sınırı yoktur. Kayıt dosyası 64 MiB'a kadar büyüyebilir.
O boyutta kararları kaydedilemeyeceği için bu kurtarma komutları da durur. Servisi hâlâ başlayabilen bir proje yer açar. Önce yedek
parolasını düzeltmesi gereken bir proje açamaz.

Dosyaları geri yüklemeden önce dosyalara yazan tüm Deckent süreçlerini durdurun. Deckent şifreli dosyayı
değiştirmeden hemen önce asıl dizini ve dosyayı yeniden denetler. Son denetim ile işletim sisteminin yeniden
adlandırma işlemi ayrı adımlardır. Deckent kilidini kullanmayan başka bir program bu arada aynı yola bir dosya
koyarsa geri yüklenen dosya kaybolabilir. Bekleyen yazma işlemi doğrulanamıyorsa asıl dosyaları ve makine kaydını
birlikte koruyun ve yöneticiden yarım kalan işlemi incelemesini isteyin.

### Yeniden bağlama denetim okuyucusu ve geri dönüş

beta.2.3, `installation-rebind` v1 kaydını yazar. beta.2, beta.2.1 ve beta.2.2 okuyucuları bu kayıtları doğrulayabilir; yalnız
bağlı bir projenin kişi onayıyla taşınmasının satırını beta.2.3 ya da daha yenisi kabul eder. beta.2.2 yeni defteri zaten açmaz.
Denetim okuma izninizle `deckent audit list --scope S` ve `deckent audit show N --scope S` komutlarını kullanın.
Defterde şirkete kayıtlı her kapsam `audit.maxScopes` sınırına kadar kendi mühürlü kopyasını alır. Politika, anahtar,
kapsam veya yazma erişimi eksikse kayıtta boşluk kalabilir. Uyarı onarımı durdurmaz. Kaynağı ve erişimi kontrol edin.
Eksik kaydı tamamlamak için onarımı tekrarlamayın. Son bağ kararı, yapılandırılan kapsamdaki kaynak kayıtlarından
yeniyse doctor bunu bildirebilir. Otomatik onarımda karar zamanı değişmeyebilir. Tek başına intent yalnızca başlangıcı
kanıtlar. Belirsiz sonucu inceleyin. Kaynağın başarısı yalnız kendi kayıtlarını kapsar. Aygıt değişiminde kaynak denetim
listesi ve ayrıntısı, o anda eski aygıtlarda kayıtlı etkin projelerin sayısını gösterir. Aygıt geçmişi olmayan klasör
taşımasında sayı kaydedilmez. Bundan bekleyen proje olmadığı sonucu çıkarılamaz. Kayıtlı kaynağı taşıdıktan sonra bağlı
projenin klasöründe kendi kapsamıyla `deckent terminal attach --relocate --scope <id> --apply` çalıştırın. Bağlantı güncelse
proje değişmez ve hedef olayı oluşmaz. Desteklenen aygıt değişiminde diğer yetkili yazmalarla aynı kapsamlı onarım uygulanır. Eksik bir proje (hedef) kaydı yeniden başlatmadan sonra
tespit edilemez. Bağ kimlikleri opaktır ve bu okuyucu tarafından çözümlenmez. beta.1.2'ye geri dönüşte denetim
sayfasının tamamı `AUDIT_INTEGRITY` ile durur; bu kayıtları asla budamayın. Politika kural kimliği, diğer
denetim kayıtlarında olduğu gibi politika dosyasında yazıldığı biçimde denetim izine girer; kural kimliklerine
özel metin koymayın.

## Kurtarma ve yükseltme

- **Projeyi kanıtlayamayan geri yükleme yalnız veriyi kurtarır (beta.2.3).** Proje kimliği oluşmadan alınmış bir set boş
  hedefe geri yüklenir, ancak orada yapılandırılmış dış yazılar yeniden başlatmalardan ve yeni yedeklerden sonra da durur.
  Bir set, aynı kurulum kimliği ve onaylanmış hedef olsa bile başka bir projeyi tutan hedefin yerine geçmez
  (`BACKUP_TARGET_IDENTITY_MISMATCH`); ayrı ve boş bir hedef seçin. Kurulum kimliğini korumak yalnız özgün kurulumun
  yerine geçmek içindir: paralel kopya `deckent init identity --new` ister ve devralınan açık işler önce özgün kurulumda
  mutabık kılınmalıdır. Birebir aynı iki kopya ayırt edilemez (karar 78): ikisini birlikte çalıştırmayın.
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
- **Yapılandırma kilidini alırken öldürülen bir komut ayarları on dakika kilitleyebilir.** Bu süre boyunca değişiklikler
  `CONFIG_WRITE_LOCKED` ile durur; sonra deckent kilidi kendisi kaldırır. *Yol:* bekleyip komutu yeniden çalıştırın. Kilidi elle silmeyin.
- **Sürüm atlamadan, beta.2 → beta.2.1 → beta.2.2 → beta.2.3 sırasıyla yükseltin.** beta.2 okuyucu sürümüdür; yeni biçimli bağ, proje
  bağlantısı, denetim veya yerel CLI çağrı gözlemi kayıtlarını oluşturmaz. Bunların yazarları beta.2.1’de gelir; model çağrıları için plan-usage v2 bunun dışındadır,
  onu beta.2.2 yazar. Yeniden bağlama denetim kaydını beta.2.3 yazar. Ücretli kullanım
  ayarı ve mevcut yeni biçimli kayıtlardaki dar iptal değişiklikleri açık istisnalardır. beta.2.1, kişisel sır deposunun ikinci
  dalgasının, kopyayla taşınmayan yetki devrinin ve `init identity --new` kontrolünün kayıtlarını okumaz (önceki bir metin okuduğunu
  söylüyordu): okuyucuları tasarımlarıyla birlikte beta.2.3’te, yazarları beta.2.4’te gelir.
  beta.2.2’den yalnız beta.2.1’e dönülebilir. beta.2 bu sürüm sırasını zorunlu kılamaz.
- **İleride beta.2.1’den beta.2’ye dönerseniz önce beta.2.1’in tüm süreçlerini durdurun** (terminaller, MCP sunucuları ve runtime
  servisi). Yeni biçimli kayıtlar okunur; cancel/revoke, detach ve unregister çalışır. Reddedilen değişiklikler
  “Kurulumun konumu değiştiğinde” bölümündedir; bunlar için beta.2.1’e dönmek gerekir. beta.2.1’in ortak yedekleri beta.2’de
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
- **Kurulum sihirbazının yürütme izni önizlemesi SQLite yan dosyaları bırakabilir.** Önizlemenin kendi kapsam okuması kaynak ve hedef
  ledger'ları açar; temiz kapatılmış bir ledger'ın yanında `ledger.db-shm` ve boş bir `ledger.db-wal` bırakabilir. Bu, ilk yayın
  tanığının (tanık özel bir kopyayı okur) değil önizlemenin okumasıdır ve hiçbir kaydı değiştirmez.

- **Docker ayarı olmayan yapılandırmayı eski build okuyamaz (alpha.63, R8b).** `execution` yalnız `git` taşıdığında alpha.63 öncesi build
  config'i katı şemayla reddeder ve açılmaz. *Yol:* geri dönmek için yükseltme öncesi yedeği geri yükleyin.
- **alpha.56.1 yükseltmesinden sonra kaydında ana kasa anahtarı (`$DECK:AD`) geçen kişisel bir MCP sunucusu, bu anahtarın her projeye
  açılmasını ister** (KER-17, 2026-10-28): anahtar artık bir sağlayıcı anahtarıyla aynı proje izniyle kullanılır; izin olmayan projede
  sunucu başlamaz ve tur hangi anahtar olduğunu söyler. *Yol:* `deckent doctor` her anahtarı komutuyla listeler; her proje için bir kez
  kendi terminalinizde `deckent secret grant AD --scope <kimlik>` çalıştırın (bir kart; AI oturumları cevaplayamaz).
- **alpha.56.1'den önce bağlanan yerel bir modelin araç çağrısı bildirimi yoktur; terminal ona dosya araçlarını sunmaz** (AYSE-16,
  2026-10-28): bağlanma adımı artık anahtarsız yerel sunucuya bir kez araç çağrısını kabul edip etmediğini sorar ve bildirir. *Yol:*
  sunucuyu `deckent` → /provider içinde (aynı adresle) bir kez yeniden bağlayın; `--enable-auto-tool-choice --tool-call-parser <ayrıştırıcı>`
  olmadan başlatılan bir vLLM araçsız kalır ve terminal bunu söyler.
- **İlk iş kurulumdan ayrıdır (owner 2026-11-02).** Sohbet modeli bağlıysa kurulum sonrası karşılama projeyi anlatmayı, dosyalar
  varsa önerilen yapılandırma için taramayı veya ilk işi yazmayı sunar. Öneriler normal sohbetten ilerler, yeni yazma yetkisi vermez.
  Bu karşılamada yazmak veya yapıştırmak kartı Sonra ile kapatır ve girdiyi sohbet satırına koruyarak aktarır. Her kurulum kartı
  çizildikten sonra kayıttan gelen kısa koruma boyunca (başlangıçta 500 ms) ok/Enter tuşlarını yok sayar; Esc yine Sonra’dır.
  İzin ve güvenlik kartları yazarken açık kalır; yetki ve onay kuralları korunur. Bu hedefli yazar kanıtıdır; native platform ve
  montajlı sürüm kabulü açıktır.
  Model yoksa `/provider` ile bağlayın; gönderilmeyen mesajlar taslakta kalır. Abonelik ve yerel bağlantıda kurulum bütçesi gerekmez;
  API tarifeli çağrılar mevcut bütçe ve harcama kurallarını korur. Yalnız hiçbir şey kurulmadığı için reddedilen `/do`, host politikası,
  profil ve havuzun bekletme denetimi izin verirse doğrudan terminalde çalışabilir. Değişiklikler klasöre yazılır; arka plan teslimi ve
  geri alma yoktur. Yalıtım alanı, çalışma modu ve araç onayları korunur; diğer retler kendi sonraki adımını gösterir. *Yol:* arka plan işi
  için `/setup` işçi adımlarını tamamlayın. Ayrıntılı kendini yapılandırma kullanırken belirlenecek; montajlı sürüm kabulü açıktır.
- **`cancelled` (iptal) görünen bir adımın etkisi uygulanmış olabilir** (owner 2026-10-21: düzeltme betada planlandı). Onaylanan
  bir araç çağrısı bittikten sonra tur iptal edilirse (bağlantı kopması, açık iptal, kapanış) çağrı yine `cancelled` bildirilir;
  iptalle durdurulan bir yazma kümesi kısmen uygulanmış kalabilir. Sonuç metni yazılanları listeler. *Yol:* iptal görünen bir
  adımı yeniden çalıştırmadan önce sonuç metnine ve hedeflediği dosya/kayıtlara bakın; hiçbir şey olmadığını varsaymayın.
- **Yedek izinleri tüm kurulumu kapsar.** Oluşturma, doğrulama ve geri yükleme için ayrı ayrı tüm kapsamları içeren izin gerekir.
  Tek kapsama verilen iznin önce gelmesi, tüm kapsamları içeren izni geçersiz kılmaz.
  Bir kapsamdaki ret veya onay şartı, başka kapsamdan başlatılsa da ilgili işlemi engeller. Yedekleme işlemi onay toplayamaz.
- **Yedek kümeleri tamamen şifreli değildir.** Kümenin içindeki yalnız yetki anahtarı parolanızla şifrelenir; defter ve durum
  arşivi düz dosyadır. *Yol:* kümeleri şifreli depolamada saklayın, parolayı ayrı tutun.
- **Geri yükleme yedek zamanlamasını kapatır** ve sağlayıcı anahtarları ile yedek parolası kümede değildir. *Yol:* geri
  yüklemeden sonra `backup.schedule`'ı yeniden seçin ve her anahtar için `deckent secret set` çalıştırın.
- **Geri yükleme servisin durmuş olmasını ister** ve mesaj komutu söylemez. *Yol:* `deckent runtime shutdown` (terminalde kartla
  sorar; başka yerde `--reason <metin>` ekleyin; `--service`, `--instance`, `--command-id` ve `--reason` içeren uzun biçim de
  çalışır), açık terminalleri kapatın, sonra geri yüklemeyi yeniden çalıştırın. Terminalde `deckent backup restore` bunu parolayı
  sormadan önce denetler.
- **`deckent backup` yalnız varsayılan kurtarma klasörünü listeler** (`state/backups/recovery`); `--set` ile başka yerde oluşturulan
  setler görünmez. "Son doğrulama" yalnız bu kurulumun mühürlü yedek denetim kayıtlarından, aynı mutlak set yolu için gelir; yolu başka
  yazımla doğrulanan bir set "kayıt yok" görünür. *Yol:* böyle bir seti `--set` ile verin.
- **Klasör adından sonra `..` içeren göreli yedek yolu (`disk/../set`) reddedilir** ve mesaj bu nedeni söylemez. Diğer göreli yollar
  komutun çalıştığı klasörden başlar. *Yol:* mutlak yol kullanın.
- **defter yükseltmesinden sonra eski bir deckent'e dönemezsiniz;** yükseltmeden önce alınan yedeği geri yüklemeden olmaz
  (yeni defter sürümlerini eski derlemeler açamaz).
- **Alpha.64'ten alpha.63.3'e geri dönüş desteklenmez.** Alpha.64 yeni kalıcı alanları yazar; kurtarma ileri sürüm düzeltmesiyle yapılır.
  Veri kurtarma için yükseltme öncesi yedeği saklayın; bu yedek eski sürüme dönüşü desteklenen bir işlem yapmaz.
- **Günlük yedek ayarı defter yükseltmesinden hemen önce yedek almaz.** `backup.schedule` tek değer alır (kapalı, günlük ya da
  yükseltme öncesi); günlük seçiliyse yükseltme yeni set almadan başlar ve dönüş yolu en yeni günlük settir, en fazla yaklaşık bir
  gün eskidir. *Yol:* yükseltmeden önce `deckent backup create --scope <id> --set <mutlak yol>` komutunu kendiniz çalıştırın ya
  da günlük yerine yükseltme öncesini seçin.
- **Alpha.56'dan eski sürüme dönüş geçiş öncesi yedeği ister.** Alpha.55.1 v73 kurulum defterini yazmadan reddeder
  (`ATTEMPT_STORE_VERSION`); yükseltilmiş veritabanını açamaz. Var olan Hub v1/v2/v3 deposu v4'e yükseltilirken üzerine yazılmayan özel geçiş öncesi yedek tutulur. v4, kayıtları yeniden yazmadan sorgu indeksleri ekler; yeni açılan v4 deposunda yedeklenecek bir şey yoktur. Eski Hub binary'leri v4'ü reddeder; şema sürümünü düşürmek yerine eşleşen yedeği geri yükleyin.
  Politika geri alma yalnız içeriği eşit v18 farkını kaldırır; önceki v16/v17 hakları ve özelleştirilmiş satırlar kalır.
  *Yol:* eşleşen geçiş öncesi veri/politikayı geri yükleyin; yalnız binary değiştirmek yetmez.
- **Kaybolan işçi saklama çözülene kadar slotunu tutabilir.** Nervous ve kurtarma `off` başlar; başlangıç kuralları
  kişi ölçülmüş kuralı yükseltip kurtarma eylemini verene kadar geçicidir. Alpha.56
  `deckent policy recovery` ve `deckent recovery review` üzerinden kör vaka incelemesini ekler; kurtarma gölgesi
  işçiyi durdurmadan mühürlü would-stop (durduracaktı) kayıtlarını da tüketir. Gölge kararları yapılandırılmış modeli
  çağırıp harcama yapabilir; kurtarma etkisi uygulamaz. *Yol:* çalışmanın sabitlediği kipe bakıp `deckent monitor` ile izleyin;
  serbest bırakmak gereken çit ve bitiş kanıtını ister. N1 senaryo/owner kabulü açıktır.

- **Bir işçinin kendi ağ yolu yoktur ve kurtarma buna dayanır.** Her işçi konteyneri ağsız çalışır; tek çıkışı yalnız işçinin model
  sağlayıcısının host'larına ulaşan host geçididir. Dış sistemlerdeki (ERP, CRM, bir HTTP hedefi) değişiklikleri bir kişinin ya da
  onaylı bir ajanın yönetilen işlemleri yapar. alpha.56'dan itibaren her işçinin gönderim kaydı bunu bildirir, işçi yalnız Docker o ağ
  kipini bildirdiğinde başlar ve otomatik kurtarma kaybolan bir işçiyi yalnız bu kayıtla sürdürür; alpha.56'dan önce başlamış kaybolan
  bir işçinin böyle bir kaydı yoktur ve bir kişiye gider (`isolation-unproven`). Bu yalnız ağı kapsar: işçiye salt okunur bağlanan bir
  klasördeki unix soketi denetlenmez. *Yol:* başka bir servisin soketini tutan klasörleri bağlamayın. İşçilerin dış sistemlerde
  kendilerinin işlem yapması henüz sunulmuyor.
- **Kurtarma yalnız kendi kesin politika hücrelerinizle açılır.** V16 şablonu kişinin onay gerektiren kurtarma
  eylemi ve Nervous yükseltme hücrelerini getirdi; güncel v20 bunları, v17'nin ilk commit hakkını, v18'in kaldırma
  haklarını ve v19'un MCP aktörü araç kurallarını korur, v20'nin öneri kurallarını ekler. Rol, geniş/paylaşılan veya çakışan onay gerektiren hücrede kurtarma kartı `RECOVERY_CELL_NOT_OWN` verir.
  Eski kurulum yalnız açık yükseltmeyle değişir; yönetilen `deckent policy upgrade` yolu kişide olmayan yetkiyi ekleyemiyorsa
  tanıklı `deckent init policy --upgrade` yolunu kullanın. Güncel geri alma yalnız içeriği eşit v20 farkını kaldırır;
  tarihsel v16–v19 haklarını kaldırmaz, değiştirilmiş satırları koruyup bildirir. Yeni Nervous/kurtarma kuralı veya
  sürümü hâlâ şablon sürümü ve politika yükseltmesi ister: v17–v20 sonrasında da AÇIK owner sorusudur. Ölçülmüş çıkış denetimi
  politika revizyonuna bağlıdır, sonra mühürlenen ölçümlere değil. Alpha.56 öncesi kaybolan işçinin yalıtım kaydı yoktur;
  vaka kişiye gider ve gölge ölçümü yeniden başlar.

- **Tam temiz makine kabulü açıktır.** 2026-10-15/16 provası model/ilk iş zincirinden önce durdu. Alpha.56 daha sonra
  paketli kurulum ve sohbet yüzeylerini kontrollü girdilerle denedi; bu, soğuk Docker imajı kurmayı, gerçek ilk commit'i
  ve yardımsız `init` → `/do` → teslim zincirinin tamamını kanıtlamaz.
  *Yol:* README ilk iş adımlarını izleyip farklı olanı bildirin.

- **Yeniden başlatma kurtarması bağımsız incelemeden geçmedi:** gerçek konteyner öldürme ve servis yeniden başlatmasıyla.
- **`service.identity`'yi ayarlayan bir yükseltmeden sonra çalışan servis bir kez elle durdurulmalıdır** (`deckent runtime serve`
  üzerinde Ctrl+C ya da boşta durma); ancak ondan sonra `runtime restart` çalışır: servis kimliğini yalnız başlarken okur.
- **Servis kimliği ve saat.** Kurulum kimliğinin ilk yayımında nadir bir pencere kalıyor; tolerans içindeki yavaş bir saat
  kayması algılanmaz; durdurulan bir çalıştırmanın `cancelled` bildirdiği tek bir overlay durumu yeniden üretilemedi.
- **Bu sürümden önce onay bekleyen ve yalnız görev düzeyindeki bir onay kuralı yüzünden bekleyen bir /do planı yükseltmeden sonra
  devam etmez:** yeniden gönderilince park edilir (`APPROVAL_CONFLICT`). *Yol:* yeni bir /do başlatın; görev onayı bu kez görev
  çalışmadan hemen önce bir kez sorulur. Politikasında `task` kuralı olmayan kurulumlar etkilenmez.
- **Sohbet sırasında servis kapanırsa.** Planlı kapanışta ve SIGTERM alındığında servis yeni tur almaz. Açık tur ve araçlar için
  `service.shutdownGraceMs` kadar bekler. Servis, sohbet ve durdurma ya da yeniden başlatma komutu beklenen yanıt sayısını
  ve süre sınırını gösterir. Bu sırada süren turun açık kartını olağan denetimlerle okuyup yanıtlayabilirsiniz. Diğer
  kartlar ve yeni istekler kapalı kalır. Süre dolduğunda servis kalan turları keser. Temizlik için aynı süre ayrıca uygulanır.
  Çöküşte terminal yalnızca bağlantının kesildiğini biliyor olabilir. Açık terminal, kendisine ulaşmış metni ve araç sonuçlarını
  konuşmada tutar. Disk kaydı `terminal.persistHistory` ayarına ve mevcut kayıt sınırlarına bağlıdır. Ulaşmayan yanıt kurtarılamaz.
  Terminal geri dönen servise bağlanır. **y** aynı konuşmadan yeni bir tur başlatır. Protokoller uyumluysa derleme değişebilir.
  Araçlar, izin kipi, politika ve onay kartları geçerlidir. Model biten araç sonuçlarını görür, yine de bir işlemi tekrarlayabilir.
  Araç başladıktan sonra sonucu ulaşmazsa, çalışırken iptal edilirse veya temizlik doğrulanamazsa etki belirsiz kalabilir.
  Yanıtsız kart, hiç çalışmamış çağrı veya komutun sıfırdan farklı çıkış kodu tek başına belirsizlik sayılmaz.
  Tekrara onay vermeden önce hedefi kontrol edin. Kesinti notu konuşmadaysa ve sonrasında aynı araç ve argümanların
  kesin sonucu yoksa tekrar her kipte onay gerektirir. Enter, n veya Esc ile burada durabilirsiniz.
  Protokoller uyuşmuyorsa kurulu sürümün terminalini yeniden açın. Son kayıtlı konuşma kesilmişse sürdürme teklifi gelir.
  Önceki konuşmalar için `/resume` kullanın. Otomatik başlatma kapalıysa servisi kendiniz başlatın.
- **`runtime restart` süren işi bekler, ama sınırsız değil.** Yeni servisi yalnız eskisi bittikten sonra başlatır; en çok
  `2 × service.shutdownGraceMs + terminal.serviceStartTimeoutMs` kadar bekler (varsayılan 60 + 20 sn, güncel ayardan okunur, eski servis
  ise başladığı andaki süreyi kullanır). Süre dolarsa servis başlatılmaz ve ileti bunu söyler. Eski servis kapanırken açılan yeni bir terminal
  ya da `run create` böyle beklemez; servisin başlatılamadığını bildirebilir. Terminalde `/service-restart` onaylandıktan
  sonra Ctrl+C beklemeyi kesmez; yeniden başlatma arka planda sürer. *Yol:* `deckent runtime restart` komutunu yeniden
  çalıştırın; aynı servisi bekler.
- **Yeniden başlatma parmak izi.** `restart-exempt.json`, her istekte yeniden okunan yeniden başlatma bölümü üyelerini listeler (`admission.registry`); bunları değiştirmek hizmeti asla eski göstermez. Üye ancak başlangıçta yakalanmadığı kanıtlandıktan sonra eklenir.
- **`runtime restart`, terminalin `/service-restart` komutu, `runtime shutdown` (`--force` olmadan), MCP aracı `shutdown_runtime_service` ve SDK istemcisinin `shutdownService` çağrısı, systemd'nin çalıştırdığı hizmeti yalnız systemd bunu doğrularsa reddeder** (Linux): hizmet sürecinin control group'u aday bir `.service` unit'i gösterir; yeniden başlatma, yalnız systemd bu süreci unit'in MainPID'i olarak bildirirse reddedilir ve `systemctl [--user] restart <unit>` komutu söylenir (durdurmada `systemctl [--user] stop <unit>`) (`systemctl show -p MainPID`, 2 sn sınır; hedef servis sürecinin ortamı hiç okunmaz). Kullanıcı unit'i çağıranın `XDG_RUNTIME_DIR` değeriyle, başlatıcı ortamı temizlemişse `/run/user/<uid>` ile sorulur (alpha.56.1). Erişilebilir bir systemd bus'ı yoksa ya da yanıt gelmezse denetim kapalıdır ve yeniden başlatma yapılır; ExecStart sarmalayıcısı servisi `exec` etmeyen bir unit algılanmaz. Diğer hizmet yöneticileri ve Linux dışı hostlar algılanmaz. MCP ve SDK retleri alpha.58 adayında yenidir; bu çağıranlarda `--force` geçersiz kılması yoktur; bu yüzeylerde okunamayan servis tanımı hiçbir şey göndermez. *Yol:* systemd'nin çalıştırdığı hizmeti `systemctl [--user] restart <unit>` ile yeniden başlatın. Hizmet, unit'inin belirlediği genel klasörle yeniden başlar; istek klasörler farklı olduğu için reddedildiyse önce unit'te `DECKENT_GLOBAL_HOME` değerini ayarlayın.
- **Yerel servis soketinin eş canlılık tanığı** HUP/ERR/NVAL'i, çağrı süresince yakalanabilir sinyalleri bloklayan sıfır süreli tek bir `ppoll` ile gözler: SIGCHLD gibi ele alınmış bir sinyal artık kopmuş istemci gibi okunmaz. Gerçek bir tur iptalinden önce biten araç çağrısı yine `cancelled` bildirilir; sonuç metni uygulanan yazım kümesini taşır (tamlık bayrağı ya da yeni durum kararı owner'da açık).
- **Yeni sürüme geçişten önce başlatılan MCP ve terminal süreçleri önceki derlemeyle çalışmayı sürdürür.** Geçiş kurulu derlemeyi
  değiştirir, ama bir istemcinin daha önce başlattığı MCP sunucusu ya da `deckent` terminali, istemci onu yeniden başlatana kadar
  yüklediği kodu kullanır. *Yol:* geçişten sonra istemciyi yeniden başlatın (Claude Code oturumu ya da terminali kapatıp yeniden
  açın); servisin hangi derlemeyle çalıştığını `deckent runtime describe` gösterir.

- **Özel işçi aday listeleri beta.2.3'e yükseltirken gözden geçirilmelidir.** 5.6 modelleri ilk sıraya geçtiği ve adaylar aile adıyla
  yazıldığı için Core listelerinin sürümü değişti: `light` 2 → 4, `standard` 3 → 5, `deep` 4 → 6. Bu listelerden birinin yerine geçen kurulum katmanınız hâlâ eski
  sürümü gösterir ve siz güncelleyene kadar planlama `WORK_CLASS_OVERRIDE_DENIED` ile reddedilir. Hiçbir ayarınızın üzerine yazılmaz.
  *Yol:* `admission.registry.workClasses` ayarını `deckent config get admission.registry.workClasses` ile inceleyin. Kısıtlarınızı
  yeni Core listesiyle karşılaştırın. Ayarı yazdığınız katmanda yerine geçtiği Core sürümünü belirtip kendi listenize daha yüksek
  bir sürüm verin. `standard` için `"version": 6, "override": { "previousVersion": 5 }` kullanın.
- **Özel bir 5.6 rol satırı yükseltmeden sonra komutları durdurabilir.** Core artık bu satırın 1. sürümünü içeriyor. İçeriği aynı
  olsa bile sürüm denetimi olmayan satır çakışır. `deckent doctor` bu durumda `MODEL_ROLE_OVERRIDE_DENIED` gösterir.
  `deckent config get model_roles --global --json` ile satırları inceleyin. Kısıtınızı korumak için satıra
  `"override": { "previousVersion": 1 }` ekleyip daha yüksek bir sürüm verin. Diğer satırları koruyarak düzeltilmiş bölümün
  tamamını `deckent config set model_roles '<JSON>' --global --scope <id>` ile yazın. Core rollerini kullanmak istiyorsanız
  `deckent config unset model_roles.overlays.I.models.J --global --scope <id>` ile yalnızca gereksiz satırı kaldırın.
  I ve J yerine sıfırdan başlayan katman ve model sıra numaralarını yazın. Birden çok çakışmayı birlikte düzeltin.
  Mevcut yetki ve onay kuralları geçerlidir.
- **Yükseltmeden önce başlatılan servis eski model listelerini kullanmayı sürdürür.** Çakışmaları giderdikten sonra
  `deckent runtime restart` ile servisi yenileyin. Yeni işe başlamadan önce çalışan sürümü `deckent runtime describe` ile doğrulayın.
- **alpha.55'e geçiş ve geri dönüş dikkat ister.** Defter v59'dan v70'e geçer ve alpha.54 onu açamaz; geri dönmek, geçişten hemen önce
  alınan yedeği geri yüklemek demektir (günlük zamanlamada taze set alınmaz; `deckent backup create`'i kendiniz çalıştırın). Geri dönmeden
  önce alpha.54'ün tanımadığı ayarları da kaldırın: `memoryAutomation`, `catalogEvolution`, `runRuntime.nervous`, `runRuntime.recovery`,
  `runRuntime.quotaRecovery.maxRewaits`, `model_roles`, `models.headless` ve `brain_planner.quotaWait`. Geçişte: modeli model rol
  kayıtta frontier satırı olmayan bir Brain `BRAIN_TIER_REFUSED` ile reddedilir (`deckent models roles` ile bakın); eski bir
  şablona sabitlenmiş `brain_planner.selected` işçi modelini Brain'e seçtirmeye devam eder, bu yüzden sistem ataması çalışmaz; 1.
  sürümdeki bir Core aday listesine göre yazılmış WorkClass katmanı, bu listeler artık 2. sürüm olduğu için `WORK_CLASS_OVERRIDE_DENIED`
  ile reddedilir; yeni kimlikler (hafıza damıtıcısı ve değerlendiricisi, kurtarma) haklarını ancak owner politika şablonu v15'i
  uyguladıktan sonra alır. Servis protocol v29 değişmedi.
- **alpha.54'e geçiş ve geri dönüş dikkat ister.** alpha.54'ten önce sabitlenmiş Codex işçi profilleri eski `none` kanıt damgasını
  taşır ve çalışma oluşturulurken ya da bütçesi planlanırken `WORKER_MODEL_BINDING_MISMATCH` ile reddedilir: geçişten önce bekleyen Codex
  işini bitirin ve geçişten sonra Codex profillerini yeniden tanımlayın. alpha.53'e dönüş: `terminal.responseStyle` ve
  `terminal.notify` ayarlarını kaldırın (alpha.53 tanımadığı anahtarları olan `terminal` bölümünü reddeder); alpha.54'te tanımlanan
  Codex profilleri alpha.53'ün reddettiği `client-reported` damgasını taşır ve alpha.53 `client-reported` ile
  `client-reported-mismatch` model kararlarını okuyamaz. Talimat güveni aynı anahtarı korur, bu yüzden iki yönde de geçerli kalır;
  alpha.53 dosyayı yeniden klasörden okur. `/rename` başlığı alpha.53'ün yok saydığı ayrı bir dosyadır. Defter v59 ve çalışma
  protokolü v29 değişmedi.
- **alpha.53'ten alpha.52'ye dönüş dikkat ister.** `execution.workerInstructions` ayarını kaldırın; Cursor denemelerini bitirin ya da
  bırakın (klonları seyrektir); alpha.52 Codex ve Cursor `disabled` türlerini reddeder; geçişte teslim kuyruğu boş olsun (biletlerin
  başlığı farklı); alpha.52'nin denetim doğrulaması gölge deposunu görmez (zincirin dışındadır). Cursor kataloğu alpha.53 profilleri
  için kaydedildiyse yedeği geri yükleyin. Defter v59 ve çalışma protokolü v29 değişmedi.

### beta.2.2'den yükseltme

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

**beta.2.2'ye dönüş.** Yedekten sonra kaydedilen her şey kaybolur; önce dış etkileri kontrol edin.

1. Her projede: `deckent runtime shutdown --reason "beta.2.2'ye dönüş"`.
2. beta.2.2'yi kurun.
3. Her projede: `deckent backup restore --scope <kapsam> --set <yedek-klasörü> --target <proje-klasörü>`. Değiştirilen dosyalar yenilerinin yanında `<ad>.damaged-<kimlik>` adıyla kalır.

Anahtarlar bu yedeğin parçası değildir ve depoda kalır. beta.2.3'te kaydedilen sohbetler `/resume` listesinde görünmez; bu sayfanın başındaki “Bir sürüm geri dönüldüğünde terminal oturumları” maddesine bakın.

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

### beta.2.1 yükseltmesinden sonra yapay zekâ işi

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

## Çekirdek katmanlar

alpha.55 çekirdek katmanları ekler (hafıza, sistem ataması ve model rolleri, Auditor'ın mühürlü kararları, Nervous ve kurtarma, headless
abonelik Brain'i, ajanlar). Bunlar koddur, henüz kabul edilmiş davranış değildir: her anahtar kapalı başlar, her katman testlerle ve sahte
bileşenlerle denendi (abonelik Brain'i ayrıca lead'in gerçek yalıtılmış çağrılarıyla), henüz gerçek N1 kullanımında değil. Ayrıntı:
[çekirdek katmanlar](../.deckent/docs/architecture/modules/core-layers.md).

- **Her çekirdek katman anahtarı kapalı başlar ve onu yalnız bir kişi açar.** Anahtarlar (`memoryAutomation.extraction|verification|context.mode`,
  `runRuntime.nervous.mode`, `runRuntime.recovery.mode`, `catalogEvolution.mode`) korumalıdır: hiçbir AI ve hiçbir MCP aktörü bunları
  yazamaz; alpha.55.1'den beri bir kişi de bunları yalnız kendi etkileşimli terminalinde yazar (yapay zekâ aracı, betik, boru hattı ya da
  `--json` reddedilir). Headless Brain'in anahtarı yoktur (S3-5 ön izleme anahtarını kaldırdı): yalnız kişinin kendi login, connect ve
  onayından sonra çalışır. `shadow` (gölge) kip ne yapacağını kaydeder ve hiçbir şeyi uygulamaz; hafıza doğrulama ve kurtarma gölgesi
  yine de modelini çağırır (veri o sağlayıcıya gider, çağrı harcanır). Yeni kimlikler tam haklarını yalnız politika şablonu v15'ten
  alır; yeni kurulum onu doğrudan alır. *Yol:* ilk kurulum şablonuyla kurulmuş bir politika
  `deckent policy upgrade --template current --scope <id> --preview`, sonra `--apply` ile; elle yazılmış bir politika
  `deckent init policy --scope <id> --upgrade --person <issuer>/<subject> --preview`, sonra `--apply` ile yükseltilir (`--person`
  olmadan hiçbir şeyi değiştirmez ve kapsamın kişilerini adlandırır). Bir katmanı önce gölgeye alın, örneğin
  `deckent config set memoryAutomation.extraction.mode '"shadow"' --scope <id>`.
- **Sayılar ölçüm değil, başlangıç değeridir.** Nervous/kurtarma sınırları, hafıza/saklama varsayılanları ve ajan
  istatistik eşikleri N1'de ölçülene kadar geçicidir. Alpha.56 kurtarma yükseltme/izin kartlarını ve would-stop gölge
  girdisini sağlar; sayısal çıkışları doğrulamaz, kurtarmayı etkinleştirmez ve üretim güvenliği kanıtlamaz.

- **Hafıza yalnız bir iş türünden dolar.** Core kayıt yalnız `small` WorkClass'ının (geçici 90 günlük saklama, kişisel veri yok) hafıza
  adayı üretmesine izin verir; başka türlerin kabul edilen işi, saklama süresi tanımlanana kadar hiçbir şey eklemez.
- **Otomatik hafıza doğrulaması ikinci bir model üreticisi ister.** Değerlendiricinin modeli, kaynak işi yapan her modelden farklı bir
  üreticiden gelmeli, `memory-evaluator` rolünü taşımalı ve etkin olmalıdır. Yalnız bir üretici bağlıysa hiçbir şey otomatik doğrulanmaz
  ve kayıtlar aday kalır. Doğrulama `shadow` ya da `on` iken aday metni o ikinci sağlayıcıya gönderilir; yalnız `on` doğrular ya da
  itiraz açar. Kapsam başına günlük çağrı, harcama ve itiraz
  sınırlıdır. *Yol:* kayıtları `deckent memory review` ile kendiniz inceleyip doğrulayın.
- **Purge her kopyayı silmez.** `deckent memory purge` kaydın metnini, arama satırını ve değerlendirici çağrılarının içeriğini siler ve
  yedek geri yüklendikten sonra yeniden uygulanır (o zamana kadar okumalar `MEMORY_PURGE_REPLAY_HELD` ile bekler). İşçi çıktısını,
  çalışma bağlamına dondurulmuş kopyayı, mevcut yedekleri ve ikinci sağlayıcıdaki kopyayı silmez; değerlendirici çağrısının makbuzu isteğinin
  düz bir özetini tutar. Veritabanının yazma öncesi günlüğü elden geldiğince temizlenir.
- **Hafıza 3. ve 4. aşamaları yalnız ölçümden sonra açılır.** Bağlamı ya da doğrulamayı tam açmak, mühürlü kayıtlar ölçütleri karşılayana
  kadar (örneğin 20 gölge kabul ya da 20 kör kararda en az %90 değerlendirici uyumu) `MEMORY_ROLLOUT_CRITERIA_UNMET` ile reddedilir.
  *Yol:* `deckent memory rollout` her ölçütü sayılarıyla ve sıradaki komutu gösterir.
- **Abonelik Brain'i bubblewrap ister ve kotanızı paylaşır.** `claude-cli-subscription` ve `codex-cli-subscription` bağlantıları yalnız deckent'in bubblewrap korumalı
  alanı içinde çalışır; o yoksa bağlantı reddedilir (`HEADLESS_ISOLATION_UNAVAILABLE`), bu yüzden native Windows ve macOS kullanamaz.
  Bağlantı başına aynı anda tek çağrıya izin verir ve kendi Claude oturumlarınızla aynı abonelik kotasını ve giriş yenilemesini kullanır.
  deckent kredi satın almaz ve CLI kredi gerektiğini söylediğinde durur; ama hesabınızda ek kullanım açıksa CLI onu çekebilir ve deckent
  bunu göremez. AI ya da MCP üzerinden planlama ve arka plan rolleri onu yalnız sizin `--delegate` onayınızdan sonra kullanır. Korumalı
  alan dosya boyutunu, açık dosya sayısını, çekirdek dökümünü, CPU süresini (süreç başına 60 sn), belleği (süreç başına 2 GiB) ve süreç
  sayısını (64) sınırlar; bir sınıra takılıp durdurulan CLI `HEADLESS_LIMIT_REACHED` ile reddedilir ve tur kotanıza şimdiden sayılmış
  olabilir. Bu sınırlar `--help` ve `auth status` ölçümünden gelir; tam bir turun tepe değeri henüz ölçülmedi. Ağ geçidinin reddettiği
  bağlantılar adres adlarıyla `deckent doctor` Brain girişi satırında sayılır. Kendi Claude oturumunuz girişini yenilerken (yenileme
  kilidi giriş dizinindeyken) deckent CLI'ı başlatmaz ve bir giriş dizininde aynı anda tek çalıştırma yapar; bu yüzden aynı girişteki
  paralel Brain çağrıları bekler, bekleme aşılınca `HEADLESS_LOGIN_BUSY` ile reddedilir. Çöken bir Claude oturumunun bıraktığı kilit,
  siz kaldırana kadar onu engeller, çünkü deckent giriş dizinine dokunmaz. CLI'ın kendi kilit denetiminin korumalı alanın süreç ad
  alanı üzerinden güvenli olup olmadığı doğrulanmadı.
  *Yol:* kullanılmasını istemiyorsanız Claude hesabınızda ek kullanımı kapalı tutun.
- **Brain'in kota beklemesi kısadır ve yalnız izleyen bir yüzeyde olur.** Abonelik kotası tükendiğinde `/do` ve `deckent do` bilinen
  sıfırlanmayı en çok 15 dakika bekler (iki deneme, geçici) ve sonra bir kez daha planlar; daha uzak ya da bilinmeyen bir sıfırlanma ve
  MCP `plan_run` hemen sıfırlanma saatiyle tipli `HEADLESS_QUOTA_EXHAUSTED` reddini alır.
- **Ajan terfisi, kurallar ölçülene kadar elle yapılır.** Yeni tanımlanan bir ajan aday olarak başlar ve her zaman çalışma kartı ister; onu
  bir kişi kartla terfi ettirir (`deckent agents promote`) ya da ayrı anahtarlı ve izinli bir AI imzalı bir MCP komutuyla ettirir (o AI'ın
  yazdığı sürüm için asla; bu yüzden tek AI kimliği olan bir kurulum bu yolu kullanamaz). Öneri kuralları geçicidir ve otomatik daraltma
  yalnız `catalogEvolution.mode` `on` iken ölçümle onaylanmış bir kuralda çalışır, bu yüzden bugün hiçbir şey daraltılmaz. Ajan
  istatistikleri yalnız işçiye ya da değerlendiriciye bağlanabilen başarısızlıkları sayar, nedensellik değil ilişkidir ve CLI işçileri
  için token içermez (emek = süre, API maliyeti ve kota beklemeleri). Üretici anahtarı iptal edilmiş bir öneri
  `CATALOG_SUGGESTION_STALE` ile reddedilir, iptal kart gösterildikten sonra gelse de; gölge kipte yazılmış bir öneri üzerinde
  işlem yapılamaz (`CATALOG_SUGGESTION_SHADOW`). *Yol:* `deckent agents suggestions` toplayıcının mühürlediği önerileri listeler;
  her birine kendi kartında karar verin.
- **İmza anahtarları host anahtar deposunu ister.** AI ve sistem katalog yazmaları bir kişinin kaydettiği imza anahtarını ister; native
  Windows'ta host anahtar deposu yoktur ve bu yazmalar reddedilir. Bir anahtarı iptal etmek yeni ve bekleyen eylemlerini durdurur, ama
  verdiği terfiler bir kişi geri alana kadar kalır (owner'ın seçimi). Beceriler yalnız bir kişinin eklediği içe aktarma anahtarıyla içe
  aktarılır. Alpha.56 imzalı Hub paketlerini sağlar; halka açık ağ kullanımı aşağıdaki sınırlarla kalır.
- **Auditor'ın henüz canlı okuyucusu ve sınıflandırıcısı yok.** Politika turu kayıtları mühürlenir, ama izleme okuyucusunun çalışma zamanı
  işlemi yoktur (sonraki protokol adımını bekler); Auditor'ın gölge sınıflandırıcısı ve K-C nöbetçileri kurulmadı (owner yönünü 2026-10-24'te verdi; tasarım ve sıra bekliyor, kod yok).

## Hub paketleri ve kaldırma

- **Hub ağı dağıtım bağlantılarını bekler.** Alpha.56 imzalı paketleri, yerel kaynak/güven kartlarını,
  çevrimdışı önbellek doğrulamasını ve yönetilen taşıma portlarını sağlar. İlk kullanım, kimlik doğrulama ve güven
  hizmetleri bağlanmadan arama, uzak inceleme ve yayın `HUB_CONNECTION_UNAVAILABLE` verir. Varsayılan açık Hub/kaynak
  yoktur; halka açılma ayrı owner kapısıdır. *Yol:* Hub hücrelerini
  `deckent init policy --scope <id> --owner-baseline hub-read,hub-trust --apply` kartıyla kendinize verin, sonra doğrulanmış
  çevrimdışı paketleri ve [imzalı Hub rehberini](architecture-overview.tr.md#imzali-hub-paketleri) kullanın; paket kurmak
  araç/politika izni vermez.
- **Hub online anahtarları kökten imzalı delegasyon ister.** Paketler ve iptal akışları attestation/feed amacına ve
  geçerlilik aralığına bağlı `hub-key-delegation:1` taşır (kayıt varsayılanı en çok 90 gün, saat sapması 5 dk). Yeni içerikte
  güvenilir saat aralığın içinde olmalıdır; sapma aralığı genişletmez, geri çekilmiş/iptal anahtar yeni içerik imzalayamaz.
  Saklanan paketlerin tarihsel doğrulama kuralları korunur; süresi bitmiş/güvenilmeyen akış seçimi kapatır.
  *Yol:* güvenilen kaynaktan taze delegasyonlu akış alın; reddi aşmak için sabitlenmiş kökü değiştirmeyin.
- **Destek dosyalı beceriler owner kararıyla reddedilir (2026-10-26, H6).** Yalnız SKILL.md içeren beceri kullanılabilir;
  ek dosya isteyen beceri çalışamaz. *Etki:* paketin doğrulanması/kurulması becerinin çalışabildiğini kanıtlamaz.
  *Yol:* yalnız SKILL.md kullanan alternatif seçin; destek dosyalarını açmak yeni owner kararı ister.
- **Kaldırma imajları ve korunan veriyi tutar.** `deckent uninstall --dry-run --json` her kademeyi önizler; uygulamak kişinin
  gerçek terminaldeki kartını ister. Verileri koru yalnız önbellekleri siler, servisi durdurur ve klasörü emekli eder: kişi orada
  `deckent` açıp Devam'ı seçene kadar servis başlamaz. Tam kullanım-referansı sözleşmesi gelene kadar imajlar korunur; kart kesin
  elle kaldırma adımını verir. macOS/Windows servis kaldırması elledir. Servis durduktan sonra yedek parolası girişini iptal ederseniz mesaj, servisin durduğunu ve yeniden başlatmak için `deckent runtime start` komutunu gösterir.
  *Yol:* planın adım talimatlarını, ardından yazdırdığı program komutunu izleyin;
  [AI kurulum rehberine](ai-install.tr.md#kaldırma) bakın.
- **Her şeyi sil yalnız proje klasörü kurulumunda eksiksizdir.** Projenin kendi `.deckent` klasöründe `--all`, adlarını deckent
  sahibinin yazdığı dosyaları önce arşivler (şifreli, ilk silmeden önce doğrulanmış), sonra siler. init'in yazdığı `DECKENT.md` ve
  köprüyü de kaldırır: init'in baştan oluşturduğu dosya bütün olarak gider, aksi halde yalnız o satır gider ve diğer her bayt kalır.
  Bu klasörün paylaşılmayan kasa dilimi (kendi dosyaları) ve talimat güveni deposundaki kayıtları da gider. Bir deckent klasöründeki
  başka her dosya ile Git'in izlediği, bağlantılı ya da değiştirilmiş dosyalar kalır ve listelenir (klasörleri de kalır). Veri kökü
  paylaşılan global ev olan kurulum alpha.56 davranışını korur: yalnız yedeklenmiş yetki dosyaları silinir. Yapılandırılmış hiçbir
  hedefin adlandırmadığı bir ref'e bağlı talimat güveni kayıtları kalır. Bu klasörün paylaşılan eski güven anlık görüntüsündeki
  kayıtları unutulur ve geri yükleme onları geri getirmez: o güven yeniden sorulur. Defter kilit dosyası yalnız Git izlemiyorsa ve
  boşsa silinir. İşi koru seçeneği önceki defter yedeklerini yerinde bırakır; yapılandırma yedeklerini arşivleyip siler, bir işçi
  çalışma alanını ise yalnız defter onun boşta olduğunu kanıtlarsa: kira kaydı alan sahibinin biçimindedir ve bu denemeyi adlandırır,
  denemenin işi bitmiştir, teslimi gerekmiyordur ya da benimsenmiştir. Başka her alan (böyle bir iş yok, başka kapsam, çıktısı henüz
  teslim edilmemiş, kira kaydı okunamıyor) korunur, listelenir ve bekleyebilecek iş sayılır; menü bu yüzden işi koru seçeneğini sunar.
  Her şeyi sil bunu bekleyen iş sayar: `--force` olmadan reddedilir; `--force` ile önce şifreli yedeğe arşivlenir, sonra silinir ve
  kart kaç tane olduğunu söyler. İşçi imajı derlemelerinin ve araç
  zinciri güncellemelerinin `workspaces/toolchains` altına yazdığı dosyalar üyedir; oradaki diğer dosyalar kalır ve listelenir.
  `deckent backup restore --set <path>` dosyaları ve köprü satırını geri getirir. Başka içerikle yeniden var olan bir dosyanın
  üzerine ya da bir bağlantı üzerinden asla yazmaz: böyle bir dosya korunur ve adıyla söylenir.
  Kümenin yanındaki `.archive` ve `.archive.json` dosyalarını birlikte saklayın ve özgün proje klasörüne dönün. Gerekli bir
  dosya eksikse veya hedef farklıysa geri yükleme dosyaları yayımlamadan durur. Eski sürümler yeni kapsam işaretini taşıyan
  kümeleri okuyamaz. İşaretsiz eski kümelerde her iki yan dosya da kayıpsa eksiklik ancak eşleşen bekleyen kaldırma kaydından
  anlaşılabilir. Yayım yarıda kalırsa geri yükleme tamamlanana kadar kurulum kapalı kalır.
  İşaretli kümelerde `deckent backup verify` iki yan dosyayı ve içeriklerini geri yükleme yapmadan denetler.
  Kaldırma makbuzu arşivlendikten sonra kesinti olursa aynı hesap, küme yolu ve proje klasörüyle geri yüklemeyi yeniden deneyin.
  *Yol:* listelenen dosyaları inceleyin; korunan dosyayı kenara alıp aynı geri yüklemeyi yeniden çalıştırın.
- **Force ve servis sınırlıdır.** `--force` kişinin kendi yetkisiyle işleri iptal eder, onayları reddeder ve kuyruktaki teslimleri
  geri çeker. Her adımın sahip kararı (işler, onaylar, her teslim, silmeler ve onayları) karttan önce ve hiçbir şey yazmadan alınır:
  kişinin karar izni onay kimliklerini tek tek adlandırıyorsa, dört göz kuralı geçerliyse ya da politika güvence düzeyini kartın
  kanıtladığından (eş oturum düzeyi) yükseğe çıkarıyorsa silme onayı karttan önce reddedilir. Kuyruk ön kontrolü onaylı plandaki typed teslim
  kimliğiyle aynı sahip yetki kuralını denetler; SQLite açmaz ve yan dosya oluşturmaz. Karttan sonra mevcut kuyruk sahibi yeniden
  karar verir, CAS ve denetim ile iptal eder. Eksik kimlik veya ret, teslimi, kapsamını ve sonraki adımı söyler. Bilinmeyen sonuç kapatılmaz.
  `--disable-unit` ayrı rızadır: çalışan manager'ın dosyası, arama yolları, reload durumu ve disable dry-run bağlantıları kartla aynı
  olmalıdır; Also/Alias, drop-in veya başka cgroup süreci varsa ret verir. Yönetişimli kapanıştan sonra defter kilidi kapatma ve
  kaldırma sonuna kadar yeni başlangıcı kapatır. Yeni örnek veya değişen kanıt kesin elle işlem komutuyla reddedilir. Birim dosyası
  kalır; makbuz gerçek değişen bağlantıları ve servisi başlatmayan kesin geri alma komutlarını kaydeder. El yapımı başlatıcılar yalnız `~/.local/bin` ve `~/bin` içinde, bu klasörü adlandırıyorsa bulunur.
  Kaldırma `require-approval` politika kararını reddeder (`POLICY_APPROVAL_UNSUPPORTED`): onaylı kaldırma henüz modellenemez. Bir
  yapay zekâ ajanı ya da CI çağıranı (işaret değişkenleri) CLI'de olduğu gibi SDK üzerinden de reddedilir.
  *Yol:* birimi kendiniz durdurun veya yöneticiden doğrudan izin isteyin.
- **Yarım silme yalnız yeniden doğrulamayla sürer.** Taşınmış/güvensiz yetki dosyası veri kademesini başlamadan durdurur;
  alpha.58'den beri güvensiz bir `policy.json` ya da `bindings.json` her kademeyi dosyayı adlandıran `UNINSTALL_POLICY_UNREADABLE`
  ile durdurur, veriler kalır ve dosya asla onarılmaz; Git
  izleme bilgisi okunamazsa her proje dosyası izleniyor olabilir sayılır ve korunur. Yarım son silme yalnız kalan baytlar, Git
  izlemesi, arşiv ve silme yetkisi yeniden doğrulanınca sürer; yoksa dosyalar kalır, yönetilen yedekten geri yükleme
  kullanılabilir. Bilinmeyen adım bilinmiyor kalır. Kurtarma konumu size özel olmalı ve kaldırmanın değiştirdiği her klasörün
  dışında bulunmalıdır; aksi halde hiçbir şey başlamaz.
  *Yol:* veriyi koruyan kaldırmayı seçin ya da bildirilen engeli çözün; tahmin edilen yolları silmeyin.
- **Derleme önbelleğini silmek, başlayan bir süreçle yarışabilir (alpha.60).** Daha hızlı başlangıç, geleneksel genel kökün altındaki
  (`state/compile-cache`) bir önbelleği doldurur; kaldırma onu yalnız kayıtlı her yazıcı bittikten sonra siler. Silmenin son taramasından
  hemen sonra kendini kaydeden bir süreç o klasörü boş olmayan bırakabilir; böylece bir kaldırma önbellek kısmen silinmiş halde
  `EFFECT_TARGET_UNKNOWN` ile biter. Bu silme önbellek dışında hiçbir şeye dokunmaz ve tamamlandı demez. *Yol:* kaldırmayı yeniden çalıştırın;
  yazıcıları yeniden denetleyip sürer; bilinmeyen sonuç hiçbir zaman tamamlanma değildir. Varsayılan olmayan genel kök önbelleksiz çalışır.

## Masaüstü ve diğer yüzeyler

- **Masaüstü uygulaması, web paneli ve uzak HTTP API yok.** Terminali, `deckent` komutunu, MCP'yi ya da SDK'yı kullanın.
  `deckent monitor` salt okunur canlı bir görünümdür. Masaüstü uygulamasının geliştirilmesi betada, çekirdek katmanlar
  tamamlandıktan sonra başlar; bugün yayımlanmış değildir.
- **Masaüstü onayları için planlandı (beta.2.3 sonrası): doğrulaması açılmamış tek kişilik kurulum kararı beyan olarak kaydeder.**
  Doğrulaması açılmamış ve kuruluş politikası olmayan tek kişilik kurulumda uygulamadan verilen kişiye ayrılmış karar "beyan,
  doğrulanmadı" olarak kaydedilecek; aynı işletim sistemi hesabındaki bir program kişiden ayırt edilemez. Koruma doğrulamayı
  açmaktır; ondan sonra düzey düşürmek o an geçerli düzeyi ister. Bugün Masaüstü uygulaması bu kararları veremez.
- **`deckent runtime` servisin ne zamandan beri çalıştığını göstermez.** Güncel çalışma protokolü (v32) başlangıç zamanı taşımaz; bir
  sonraki protokol sürümünü bekler. Durum yalnız derleme, yapılandırma, çalışan işler ve soketi gösterir.
- **Monitor yalnız inceleme izniniz olan havuzları gösterir** (`pool inspect`); diğer havuzlar tek bir sayı olarak görünür
  ("Diğer işler: N havuz size gösterilmiyor"), adı, kapasitesi ve tutanı gösterilmez. *Etki:* görebildiğiniz bir çalışma, inceleyemediğiniz
  bir havuzda bekliyorsa havuz bekleme nedeni görünmez. İlk kurulum şablonu v13'ten önce MCP aktörünün kurallarında `pool inspect`
  yoktur, MCP üzerinden `inspect_monitor` yalnız bu sayıyı gösterir; v13 (yeni kurulumda ya da `deckent init policy --upgrade`
  sonrası) ona kurulu kapsamda `pool inspect` verir. *Yol:* bir yöneticiden o havuz için `pool inspect` isteyin;
  `deckent pool status` aynı kararı kullanır.
- **Config penceresi seçenekleri ilk kareden önce yükler.** PATH'te Docker varsa yerel imaj listesini bekler (burada 43 imaj için
  yaklaşık 0,7 sn, ilk kare toplam 2,2 sn); seçenekler henüz anahtar açılınca yüklenmiyor. Liste süre sınırına takılırsa o ana kadar
  doğrulanan imajlar önerilir ve anahtar listenin eksik olduğunu söyler ("Süre sınırından önce bulunan N seçenek gösteriliyor"); boyut sınırına takılan liste
  (`inspection.maxPageSize` imaj ya da dizin girdisi, 256 PATH dizini) "Boyut sınırından önce bulunan N seçenek gösteriliyor" der; terminal
  dışında değersiz `deckent config set <anahtar>` reddinde aynısını söyler ve `--json` bunu `params.partial` (`time` | `size`) ve
  `params.found` olarak taşır; dal ve havuz listeleri `inspection.maxPageSize`'da hâlâ sessizce kesilir; ikinci
  kimlik okumasında yoğun bir daemon hiç imaj önermez. *Yol:* listenin ulaşmadığı imaj için
  `deckent config set execution.docker.imageId '"sha256:…"'`; `deckent config explain execution` şemayı gösterir.
- **Kurulum teklifi yalnız çıplak `deckent` içindir** (`--lang` ile ya da onsuz; rehberli kurulum bu dili korur). Kurulumsuz bir klasörde `deckent --full-access` ve `deckent terminal`
  `TERMINAL_SCOPE_REQUIRED` vermeye devam eder. *Yol:* çıplak `deckent` ya da `deckent init` çalıştırın.
- **Monitor okuyamadığı kapsamın adını yalnız `monitor inspect-scope-diagnostics` iznine sahip izleyiciye gösterir.** Bu izleyici
  (v13: kurucu yönetici; yeni kurulumda ya da `deckent init policy --upgrade` sonrası) reddedilen ya da okunamayan her kapsamı adı ve
  nedeniyle görür (metinde ve pencerede ilk beşi, sonra `deckent monitor --verbose` komutunu gösteren tek bir "…ve K kapsam daha"
  satırı; `--verbose` ve `--json` hepsini listeler); MCP aktörü dahil diğer herkes yalnız sayı görür ("N kapsama erişim reddedildi", "N kapsam okunamadı (<kod>)"). İzin
  denetiminin kendisi başarısız olursa herkes sayıları ve tek bir "kapsam adlarını görme izni denetlenemedi" satırını görür. *Yol:*
  kural (`first-run-monitor-scope-diagnostics`) sıradan politika verisidir; yönetici onu yönetilen bir politika değişikliğiyle verir
  ya da geri alır. Başarısız kontrol için `deckent doctor` ve kod.
- **Monitor bir servisin derleme zamanını ve sürüm numarasını göstermez.** Servis yalnız commit'ini ve kaynak ağacını bildirir;
  Kurulumlar `build <commit> · kaynak ağacı <özet>` gösterir. *Yol:* servisi çalıştıran makinede `deckent --version`.
- **Etkileşimli `deckent monitor` boştayken de biraz CPU kullanır; iş defteri değiştirdiği sürece eskisi kadar kullanır.** çalışmaları,
  işçileri ve izin kararlarını yalnız defter, politika, bağlamalar ya da yapılandırma değiştikten sonra (ve değişiklikten sonraki
  yenilemede bir kez daha) yeniden okur. İşçi dosyaları, süreç durumu ve model kullanılabilirliği her yenilemede okunur
  (`inspection.workers.heartbeatMs`, varsayılan 2 sn); Ayarlar sekmesi yalnız açıkken okunur. 2.000 çalışmalık bir test kurulumunda
  ölçüldü: hiçbir şey değişmezken bir çekirdeğin yaklaşık %9–10'u (önce %31–34); canlı bir kurulum ölçülmedi. Terminalin
  `/monitor` penceresi, `--once`, `--json` ve MCP her çağrıda her şeyi okur. *Yol:* `p` ile duraklatın, `r` ile tam yeniden
  okuyun ya da `deckent monitor --once` kullanın.
- **Kabul ve teslim.** İşin yürütülmesi bittikten sonra değişiklik hâlâ kararınızı bekleyebilir. Bekleyen teslimi
  terminalde `/deliver` ile inceleyin. “Yama yok” kayıtta saklanmış bir yama bulunmadığını anlatır. Nedeni kaydedilmez.
  Ayrıntı için işi `/runs` içinde açın. Makine çıktısında `state` yürütmeyi, `deliveryStatus` teslim sonucunu gösterir.
  Sonuç eksik, gizli veya belirsizse teslim doğrulanamaz.
  `noChangeAllowed` açıkken kaydedilen boş bir yama da “Teslim bekliyor” görünebilir.
- **`deckent run list`, `report` ve çalışma seçicileri yalnız `/runs` sorgusunun döndürdüğü çalışmaları gösterir** (en yeni önce, en çok
  `inspection.workers.maxEntries`) ve her birini `/runs` gibi bir kez okur; kısa kimlik yalnız bu çalışmalar arasında çözülür, daha eski
  bir çalışma tam kimliğini ister. Büyük bir kapsamda ölçülmedi. *Geçici çözüm:* `deckent run inspect --id <tam kimlik>`; `deckent
  inventory` saklanan tüm kayıtları sayfalar.
- **`deckent doctor` Docker'ı `deckent init` ile aynı biçimde sınar** (PATH'te CLI, erişilebilir hizmet, izniniz) ve yalnız okur:
  hiçbir şey kurmaz, başlatmaz, indirmez. Erişilemiyorsa, `execution` bölümü yapılandırılmışsa hata, değilse uyarıdır; algılama süresi
  içinde yanıt gelmezse "sınanmadı" der. `deckent init`'in kendi son denetimi bu sınamayı yinelemez. Etkileşimli doctor yalnız mevcut
  bir ürün komutunun uyguladığı düzeltmeleri önerir (bugün: işçi araç güncellemesi); kurulum klasörünü özel yapmak kendi politika
  eylemini bekler, bu yüzden o satır sizin çalıştıracağınız `chmod 700 <klasör>` adımını gösterir.
  Metin, JSON ve `/doctor` açılış özetinde kurulum sağlığı ile ilk işçinin hazır olup olmadığı ayrı gösterilir. İşçi havuzu
  yoksa `deckent` komutunu çalıştırıp `/setup` açın. Kayıt defteri yapılandırması zaten bir havuz adı veriyorsa
  `deckent init pool --scope <kapsam> --preview` ile kurulumu önizleyin, ardından gösterilen uygulama adımını izleyin.
- **Kurulumu okuyan komutlar yaklaşık 0,45–0,6 s'de açılır** (`doctor`, `config`, `operation`, `approval`, `run`, terminal); 16
  çekirdekli bir makinede Node ~1400 modül yükler. `--version` ve yardım yaklaşık 0,12 s'de açılır. Diğer komutların daha hızlı
  açılması beta sonrası açık bir owner kararıdır (paketleme ya da modül sınırı değişikliği).
- **`deckent monitor --once` bir özettir.** Sayıları, tabloları ve duran her çalışmanın nedenini basar; bir işçinin tam ayrıntısı (iş
  metni, rapor iddiaları, transcript kesiti) `--once --verbose` ile gelir (terminalde `/monitor --verbose`). Bir kişiyi bekleyen işçi
  ayrıntısını her zaman gösterir. `--json` değişmedi ve her şeyi taşır.
- **Başlığı kaydedilmemiş bir çalışma** (teslim kuyruğu doğrulama çalışması başlık kaydetmez) görevi ve türüyle gösterilir, örneğin
  `readme-clone-note (verify işi)`; terminaldeki `/runs` penceresi hâlâ "Başlıksız iş" der.
- **`deckent terminal status` sohbet modeline bağlanmaz,** bu yüzden erişim "sınanmadı" görünür; `deckent` içindeki ilk yanıt ya da
  `/provider` kontrolü gösterir. Bağlam penceresi ilk yanıt ölçülene kadar "?" görünür.
- **Arka plan zili terminalinizin odak bildirimlerine bağlıdır.** `terminal.notify` `bell` (varsayılan) iken deckent terminalden odak
  bildirimi ister (mod 1004) ve iş bittiğinde ya da bir kart beklediğinde zili yalnız pencere odağı kaybettiğini bildirdikten sonra
  çalar. Bildirim göndermeyen terminal ya da çoklayıcı (`focus-events on` olmayan tmux) hiç çalmaz; zilin ses, yanıp sönme ya da hiçbir
  şey olması terminalinizin ayarıdır. *Yol:* `terminal.notify` `off` kapatır.
- **Ctrl+G, editörünüz çalışırken terminali durdurur.** Taslak özel bir geçici dosyaya (klasör 0700, dosya 0600) yazılır ve kabuk
  olmadan `$VISUAL`, yoksa `$EDITOR` onunla çalışır. Editör kapanana kadar deckent tuş okumaz ve çizim yapmaz; ilerleme, yanıtlar ve
  kartlar ancak sonra görünür. Hemen dönen bir editör (bekleme bayrağı olmayan grafik editör, örneğin `--wait` olmadan `code`) taslağı
  değişmeden geri verir; iki değişken de yoksa, editör hata verirse ya da metin 1 MiB'ı aşarsa taslak değişmez. *Yol:* `EDITOR`
  değerini bir terminal editörü ya da bekleme bayrağıyla bir grafik editör yapın.
- **`terminal.responseStyle` modele bir istektir, kural değildir.** `concise` ve `explanatory` terminal sohbet modelinin talimatına
  bir satır ekler (`standard` hiçbir şey eklemez); model buna uymayabilir; işçileri ya da `/do` planlarını değiştirmez.
- **`deckent workers watch` satır seçmeye izin vermez.** Terminalde tek pencereyi yeniden çizer (Esc ya da q kapatır); ayrıntı
  `deckent workers --verbose` ile gelir. `--json`, `--all` ne derse desin geçmiş dahil tüm gözlem raporunu döndürür.
- **SDK hâlâ ham yazıcıları da dışa aktarır,** yönetilenlerin yanında; sonraki sürümlü bir SDK sözleşmesinin yalnız
  yönetilenleri bırakması hedeflenir.

## Eşzamanlılık ve ölçek

- **Burada hiçbir şey ölçek altında ölçülmedi.** Yerel kontroller filo ölçeğinde performansı kanıtlamaz. İşçi havuzunun
  yapılandırılmış bir slot sayısı vardır (`executionSlots`, `inFlightSlots`).
- **İşçiler arasındaki çakışmalar teslimde yakalanır, çalışırken önlenmez.** İki işçi ya da bir işçi ve bir kişi aynı
  dosyaları düzenlerse yama tabanı kontrolünde karşılaşır. Kaynak kilidi dışarıdaki bir kişiyi ya da bir ERP yazıcısını durdurmaz.
  Tek bir çalışma içinde beyan edilen kapsam yolları ya da iş kayıtları kesişen görevler artık art arda çalışır (kart sırayı gösterir);
  farklı çalışmaların görevleri ve dallı bir çalışmanın görevleri başlamadan önce hâlâ yalnız teslimde karşılaşır. Beyan edilen kayıt
  `resources` alanı işi sıralar ama işçide henüz zorlanmaz.
- **Aynı metin dosyasındaki ayrı değişiklikler birlikte teslim edilebilir.** Örneğin iki iş farklı bölümlere madde eklerse
  teslim kuyruğu bunları özel bir Git adayında birleştirir. İkinci işin eklediği ve sildiği satırların kabul edilen yamayla
  aynı kaldığını kontrol eder ve birleşmiş adayı denetler. Ayrı satırlardaki iki değişiklik birlikte hataya yol açabilir.
  Örneğin aynı madde iki kez eklenebilir. Denetim yalnızca kapsadığı hataları yakalar. Denetim başarısız olursa teslim durur.
  `execution.adoption.verification` ayarlanmamışsa izniniz olsa bile birleşmiş aday için size sorulur. Boyut, kapsam ve
  her zaman sorulan yolların kuralları geçerlidir. Çalışma ağacınız değişmez.
  Git bitişik satırları çakışma sayabilir. Çakışmalar, ikili dosyalar, silme, yeniden adlandırma, kip veya tür değişiklikleri,
  filtreler ve özel birleştirme sürücüleri bu yolun dışında kalır. Dosyada `text=auto` veya `diff` özniteliği varsa ya da
  yama dosyayı etkileyen bir `.gitattributes` dosyasını değiştiriyorsa birleştirme yapılmaz. Git sürümünüz
  `check-attr --source` ve `merge-file --object-id` seçeneklerini desteklemelidir. Her Git komutunun çıktısı
  `execution.git.outputBytes` sınırına, birleştirme sırasında okunan sürümler ve birleşmiş sonuçların toplamı
  `artifacts.maxBytes` sınırına sığmalıdır. Büyük bir dosyada tek satırlık değişiklik bile bu sınırları aşabilir.
  Birleştirme yapılamazsa kuyruk bunu çakışma sayar. Eski sürüme dönmeden önce birleşmiş adayları teslim edin veya
  biletlerini iptal edin. Eski sürüm bu adayları yeniden hazırlayamaz.
- **Çakışma sürerse yalnız teslim niyetinizle bir kez yeniden denenebilir.** `deliveryIntent: "service-reattempt"` ile
  kuyruğa alırsanız servis o görevi güncel tabanda yeni bir çalışma olarak bir kez yeniden çalıştırır. Zincirli görev, öncülü
  benimsendikten sonra yeniden çalışır. Yeniden çalışan görev aynı iki teslim kartını alır. Niyet yoksa ya da sınır aşıldıysa
  (`targetQueue.reattempts`, varsayılan 1) yeni denemeyi siz oluşturursunuz. Yeniden denemede işçi ikinci
  kez çalışır. Etkisi kanıtlanmamış ya da çözülmemiş görevler hiç yeniden çalıştırılmaz. `/deliver` penceresi
  niyeti her zaman gönderir ve bunu bir satırla söyler; `y` ile güncel tabanda hazırlamayı sunan reddedilmiş önizleme ekranında da.
  `targetQueue.reattempts` 0 ise niyet gönderilmez, satır gösterilmez. Bu ayar satırla tuşunuz arasında değişirse istek o anki ayara uyar.
- **Bir dosyayı çalışmanın ilk tabanındaki hâline aynen döndüren zincirli görev, değişikliği geri almaz.** Yaması o dosyayı içermez; öncülü teslim
  edildiyse dosya öncülün bıraktığı hâlde kalır. *Geçici çözüm:* o değişikliği güncel tabanda yeni bir çalışma olarak isteyin.
- **Bir çalışmanın teslim niyetini yalnız siz, öneri JSON'unda verebilirsiniz.** `deckent run propose` ile `delivery: { target,
  mode: "enqueue-accepted" }` çalışma kartınızı açar; sonra servis kabul edilen her görevi kartlarınız için kuyruğa alır, herhangi bir
  etki başlamadan duranı yeniden sıraya alır (en çok `targetQueue.requeueMax`, varsayılan 2) ve çakışmada bir kez yeniden dener.
  `/do` için henüz seçenek yok; bir AI (MCP) önerici niyet taşıyamaz (MCP `propose_run` bu alanı kabul etmez), AI'ın önerdiği bir plan da sizin onayınızla henüz niyet
  alamaz. Yeniden deneme çalışmanın kendi biletleri yeniden sıraya alınmaz. Servis niyetli çalışmaları kuyruk kirası başına bir kez okur.
- **Yerel süreç işçilerinin kaynak ölçümü yaklaşıktır.** Linux'ta (WSL2 dahil) her deneme için devredilmiş bir cgroup v2
  grubu kullanılabilir veya işçinin kendi süreç ağacı örneklenebilir. Örnekleme kısa ömürlü alt süreçleri kaçırabilir ve
  paylaşılan belleği birden çok kez sayabilir. Aynı işletim sistemi kullanıcısının başka bir süreci ölçümü karıştırabilir.
  Kapsamı bilinmeyen disk G/Ç sayaçları gösterilmez. Bu makbuzlar gözlem içindir. Fatura, kota ve kabul kendi kayıtlarına
  dayanır. Ayrı gözetmen kimliğiyle kesin ölçüm R1b işinde izlenir.
  cgroup yolu yalnız elle `Delegate=yes` verilmiş kullanıcı hizmetinde denenir. Gerçek hizmette doğrulanmadı.
  Model komutu ve yönetilen kabuk komutları ayrı ölçülür. Ortak hizmette çalışan dosya düzenlemelerinin yalnız süresi
  alınır. CPU toplamı ölçülen kısımları, bellek en yüksek tekil tepeyi, deneme süresi geçen zamanı gösterir.
  Linux'ta yönetilen komutların CPU süresi, üst süreç komutu bekledikten sonra ayrı kanaldan alınır. Bellek için örnek gerekir.
  İlk araç örneği varsayılan olarak en geç 250 ms sonra planlanır (`resourceObservation.toolFirstSampleMs`). Bekleyen üst süreç ölçüme katılmaz.
  Komut grupta çalışan süreç bırakırsa veya bitiş sayaçları örnekten düşükse makbuz gözlenen CPU süresini korur
  ve örneklenmeyen son süreyi gösterir. Yerel denemelerde varsayılan aralık 1 saniyedir (`resourceObservation.attemptSampleIntervalMs`).
  Docker ve iz toplama için varsayılan aralık 5 saniyedir (`resourceObservation.intervalMs`).
  Modelin son CPU farkı yalnız üst süreç sayacı tek çocuğa bağlanabildiğinde eklenir.
  Eşzamanlı süreçlerde örnekleme boşluğu kalabilir. Özetler bu süreyi ve ölçülemeyen model CPU süresini gösterir.
  Ajan ara toplamı gösterilen revizyonun izinli makbuzlarını kapsar. Tarama bütçesi tükenirse pencere eksik olarak işaretlenir.
  `resourceObservation.enabled` hem yerel süreç hem Docker gözlemini yönetir.
  Yükseltme sonrası kalıcı yazı veya dış etki olduysa güncel defteri saklayın ve `resourceObservation.enabled` ayarını
  `false` yaparak ölçümü kapatın. Önceki yedek yalnız iş kabulü kapalı kaldıysa ve böyle bir yazı veya etkinin olmadığı
  kanıtlanabiliyorsa kullanılabilir.
- **Defter, her sürecin paylaştığı tek bir yerel SQLite dosyasıdır.** Yazmalar sırayla yapılır; `storage.sqlite.busyTimeoutMs`
  süresinden (varsayılan 5 saniye) uzun bekleyen bir yazma `ATTEMPT_STORE_BUSY` ile reddedilir ve hiçbir şey yazılmaz. Kesinleştirme
  (commit) anında başarısız olan bir yazma ise yazılmış olabilir; bu yüzden `ATTEMPT_STORE_OUTCOME_UNKNOWN` ile reddedilir. *Geçici çözüm:*
  aynı komutu yeniden çalıştırın (kesinleşmiş bir komut kendi makbuzunu döndürür); yavaş ya da çok yüklü bir makinede süreyi `.deckent/config.json` içinde artırın. Açılışlar artık yazma kilidini
  beklemez ve çalışan servis defterin yan dosyalarını yerinde tutar; bu, filo ölçeğinde değil, yüklü tek bir çekirdekte ölçüldü.

Yönetilen `decision-steps` tabanını açıkça kabul eden kurucu, pipe/SDK üzerinden
tanıksız olarak operator beklemesini sürdürebilir, kapatabilir veya yanıtlayabilir.
Bu kararlar şimdilik kişinin kimliği ve kural id'siyle `ai-policy` denetim etiketini
korur; beta.1 öncesi ayrı sürümlü karar kanıtı geçişi gereklidir. Güvenlik beklemeleri,
kota yanıtları ve script ile kabul/ret mevcut kişi/kart tabanını korur. Ajan kabuğunun
yetki komutları her kipte kişinin kartını ister; deckent dışında aynı kullanıcıyla
başlatılan süreç işletim sistemi güven sınırındadır.
