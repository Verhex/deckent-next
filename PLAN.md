# deckent Next — ana plan

Bu dosya yalnız açık işi ve sırasını taşır. Aynı bilgi iki yere yazılmaz:

| Soru | Yer |
|---|---|
| Ne yapılacak, hangi sırayla? | Bu dosya |
| Şu anda kim ne yapıyor? | [current-flow](follow-up-works/current-flow.md); iş bitince satırı silinir |
| Sahip neye karar verdi? | [owner-decisions](.deckent/docs/decisions/owner-decisions.md) |
| Ne bitti, ne yayımlandı? | [COMPLETED-PLAN](COMPLETED-PLAN.md), [CHANGELOG](CHANGELOG.md) |
| Ürünün bugünkü sınırı ne? | [known-limits](docs/known-limits.md); sürüm geçişi [upgrade-notes](docs/upgrade-notes.md) |
| Nasıl çalışır? | [ARCHITECTURE](ARCHITECTURE.md) |

Kurallar: kodun birleşmesi kabul değildir; iş, kişinin yolculuğu birleşik sürümde yürünince biter. Bulgu kendiliğinden iş olmaz; yalnız güvenlik ya da canlıyı bozan bulgu öne geçer. İlgili düzeltmeler tek PR'da toplanır. "Şimdi" en çok yedi satırdır.

**Son sürüm:** `1.0.0-beta.2.3` (2026-12-25, `583b46374`). Ana dalda ondan sonra birleşen işler henüz yayımlanmadı. **Hedef:** 31 Ocak 2027; söz değil, adımların süresi ölçülmedi.

## Şimdi (en çok 7)

Sıra 388 ile kesindir ve yukarıdan aşağıdır; 6 ajan zinciriyle aynı anda ayrı kolda yürür.

| # | İş | Neden | Bitti sayılması için |
|---|---|---|---|
| 1 | Güven düzeltmeleri (aşağıda) | Ajan zinciri bunların üstüne kurulur; hata zincirde çoğalır | Her kusur önce denemeyle gösterilir, düzeltmeden sonra aynı deneme geçer |
| 2 | Gerçek işçiyle cümleyle teslim | Bugünkü kanıtta sohbet gerçek, işçi betikli | N1'de yeni bir iş gerçek modelle biter ve tek cümleyle teslim edilir |
| 3 | Sabit ajan zinciri: SA1 → SA3 → SA4 → SA5; SA3 → SA7; sonra SA8 | Yazar, inceleyici ve yürüyüşçü ürünün ajanları olur (382–384) | Kişi düz cümleyle iş verir, zincir aşağıdaki kurala göre işler, karne sonucu gösterir |
| 4 | Ajan görünümü ve ölçek: SA2 → SA9 | Kim hangi işi neden aldı, tek ekranda | "Koştu", "doğrulandı" ve "teslim edildi" ayrı sayılır; 1000 ajanda liste hızlı |
| 5 | Güç yönetimi: P2 ölçek yürüyüşü (240) → SA6 → SA10 | İş belleğe, kotaya ve paraya göre başlasın | 6, 8, 10 ve 15 işçiyle ve iki kişiyle yürünür (240, 243) |
| 6 | Masaüstü: S1a kabulü → D1b → S2 → S3 (384, Ö4) | Windows uygulaması ERP yolculuğunu beklemez | Aşağıdaki masaüstü koşulları |

### 1. Güven düzeltmeleri (386)

Bilinen sınırların önemli ve küçük olanları sekiz paralel kolda ele alındı: her kusur önce güncel kodda denendi, dar düzeltmesi olan kapandı. Kalanlar kalıcı kayıt, izin ya da yeni yüzey ister:

| Kalan iş (387, 388) | Sıra ve gerekenler |
|---|---|
| Belirsiz ERP yazmasını kişinin beyanla kapatması | #423'ten hemen sonra; defter yükseltmesi, `declare` yetkisi, kişi kartı |
| Harcama tavanının koşarken yeni ücretli çağrıyı durdurması | Aynı defter yükseltmesinde |
| Araç sonucunu gösterme onayının kendi kaydı (388) | Aynı işte; çalıştırma onayından ayrı sorulur |
| Ret kartında "ortam yüzünden" seçeneği | Ajanlar evrilmeden önce; ret kaydına yeni alan |
| Sohbet düzenlemesini geri alma komutu | Ajan zincirinden sonra |
| Kilitli kasayı kartla onarma; yedeğin tam şifrelenmesi | Sırası verilmedi; makine kanıtı ve yeni yedek biçimi ister |

Sonraki tur: işçi doğrulama kaydının süresi dolunca bekleyip yer tutan iş; eski sürümden kalan teslim biletlerinin cümleyle hazırlanamaması; macOS'ta açılmayan şifreli anahtar deposu.

### 3–5. Sabit ajanların adımları

Onay: 384 (Ö1, Ö4 ve Ö6 dâhil). SA0 (derleme sabitleri) #421 ile birleşti; kanıtı temiz çalışma ağacındadır.

**Zincir kuralı (384):** küçük işte yazar ve inceleyici çalışır; kişinin gördüğü bir şey değişince yürüyüşçü katılır. Güvenlik, izin ve iş işlemlerinde (ERP gibi) üçü her zaman zorunludur. Sohbetin 379 ile kendi yaptığı küçük iş zincire girmez.

| Adım | Sonuç | Önce |
|---|---|---|
| SA1 | Ürünle gelen imzalı paketle ilk ajanlar; kurulumda daha az soru | — |
| SA2 | Ajan, iş, sıra, bekleme nedeni ve karne tek görünümde | — |
| SA3 | Bağımsız inceleme görevi; ret gerekçesiyle yazara döner, düzeltme sayısı sınırlı | SA1 |
| SA4 | Yürüyüşçü ajan; başarısız ya da eksik yürüyüş teslimi durdurur | SA3; gerçek modelle ölçüm için model ağ geçidi (REALM-NET) |
| SA5 | Sonradan çıkan hata doğru ajanın karnesine işler | SA2, SA3, SA4 |
| SA6 | İş belleğe, işlemciye, kotaya, paraya ve çakışmaya göre başlar | P2 |
| SA7 | Ajan dersleri ve ortak proje bilgisi | SA3 |
| SA8 | Yeni ajan sürümü önce geçmiş işlerde, sonra küçük payda denenir; geri dönüş tek adım | SA5, SA7 |
| SA9 | 1000 tanımlı ajanda hızlı karne | SA2 |
| SA10 | Uzak yürütücü için yalnız sözleşme | SA6 |

- Gölge kip ücretsiz değildir: hafıza doğrulaması ve kurtarma gölgede de model çağırır, veri gönderir, masraf doğurabilir. Gölge kullanan her adım önce tavanını ve kaydını koyar.
- Paketi imzalayacak yayıncı anahtarı ve Windows imza masrafı sahibe ayrıca sorulur.
- Hiçbir yapay zekâ kendi sürümünü terfi ettirmez. Kendiliğinden terfi, WSL'siz Windows ve çok makineli bulut Ocak kapsamında değildir.

### 6. Masaüstü koşulları

- S1a kabulünden önce: iş listesi satırının iş ayrıntısına yetişmesi (299) ve 302'nin gerçek yürüyüşü; #315 bu yürüyüşü yapmadı.
- S2 onayı, aynı hesaptaki başka programın kişi yerine yanıt veremediği kanıtlanmadan açılmaz.
- Terminalsiz yürüyüş ikiye ayrılır: şimdi kod ve belge işi, D6 ile ERP işi. İkisi de geçmeden S1 ve S2 tam kapanmış sayılmaz.
- S3'ten sonra: S4 ortak kurulum, S5 yerel web kapısı, S6 ücretli paketler; katman ayrımı 268–279'dadır.

## Sıradaki (karar verildi)

1. **ERP yolculuğu:** işçinin işlem aracı D6 (325), iş sonucu özeti D5, masaüstünde S1b. Ajan çekirdeği ve P2'den sonraki ilk iş (384, Ö4).
2. **beta.2.4 okuyucuları ve yazarları:** önce kişisel sır deposu ile `init identity --new` kayıtlarının eksik iki okuyucusu çıkar; eski sürüme güvenli dönüş buna bağlıdır. Sonra yazarlar: kişisel sır deposunun ikinci dalgası, kopyayla taşınmayan yetki devri, `init identity --new` denetimi; ortak kurulum (247, 255).
3. **beta.2.3'ten kalan kartlar:** 244 öğrenme haritası, 314, 322 ve 323'ün kalanı, 326. Birleştiklerine dair kayıt yok; başlamadan önce kodda denetlenir. 244, SA5–SA8 ile birlikte ele alınır.
4. **Yeni aile üyesini servisin açması (403):** kapalı gelir. Açmak için rehberli izin adımı yapılır.
5. **Teslim hızı:** belge gibi küçük teslimde sistem denetimi iş başına yaklaşık 13 dakika sürüyor.
6. **Beta kabulü:** aşağıdaki sekiz koşul beta içinde kapanır ve ayrıca duyurulur.
7. **Yayın:** npm paketi, belgeler ve site ([karar](.deckent/docs/decisions/owner-decisions.md#paketleme-test-2026-10-22)).
8. **Native macOS ve Windows** ([plan](.deckent/docs/plan/native-platforms-2026-10-21.md)); test makineleri gelince. Gece macOS ve Windows koşuları 2026-10-18'den beri kırmızı (359).
9. **Bedrock üzerinden Claude** ([karar](.deckent/docs/decisions/owner-decisions.md#bedrock-claude-2026-11-02)) ve "agentı devral" (masaüstünden sonra).
10. **Güvenlik taraması:** yaklaşık her 10 sürümde ve büyük paketlerden önce; beta.1 sonrası tam tarama borçlu.

11. **Açık kabul işleri:** Codex profillerinin yeniden bağlanması ve Cursor C7; Claude'un gerçek hesapla kabulü; dört BeUser yolculuğu; temiz bağlamlı yapay zekânın yalnız rehberle kurulumu; beta.2.1 hedef onarımı ve iki N1 işçi denemesi (151). Ayrıntı [arşivde](.deckent/docs/plan/archive-2026-12-31.md).
12. **Sırası daha önce verilmiş işlerin kalanı** ([arşiv](.deckent/docs/plan/archive-2026-12-31.md)): HEADLESS-BRAIN, TEST-AZALTMA ve OTONOM-TESLIM, eşzamanlılık, POLITIKA-MODULU, ABONELIK-LIMIT, K1–K8, YUZEY-UYUM ve MUSTERI-YOLCULUK, DOSYA-BOYUT-OLCU, HARNESS-FARK, BETA-GOZLEM, IPTAL-ETKI-DOGRULUGU, Claude ve Codex CLI alt ajanlarının deckent'in izin ve kotasına alınması.

### Beta kabulünün sekiz koşulu

Hiçbiri kanıtla kapanmadı: (1) sahibin terminal kabulü; (2) işten önce çakışma denetimi; (3) işçi bağlamı; (4) temiz makinede kurulum, kaldırma ve 50 görev; (5) aynı adayın tam CI'ı; (6) dürüst bilinen sınırlar ve README; (7) N1 devri ve test ERP gözlemi; (8) komut satırının insan için okunur olması.

## Sahibin kararını bekleyen

- Güven düzeltmelerinden (386) kalan seçimler: yeniden başlatmada bekleme, araç güncellemesinin onayı, Docker işçisi uyarısı.
- N1'de yerel Muse modeline işçi rolü için tek politika izni.
- Yayıncı anahtarının üretimi ve saklanması; Windows imzası ve test cihazı.
- F2: BeUser systemd yoklaması üretimden çağrılmıyor. F5: Linux dışında kaldırma önizlemesi de reddediliyor.
- Kurtarma ve sinir sistemi kurallarının şablon sürümü istemeden değişebilmesi.
- Uzlaştırılmamış eski harcama kayıtlarının nasıl kapanacağı; önce salt okunur inceleme.

## Bekleyen konular

Kapandığına dair kanıtı olmayan, 11 ve 12. maddelerde anılmayan eski işler. Ayrıntı [arşivde](.deckent/docs/plan/archive-2026-12-31.md); buradan bir iş ancak kodda denetlenip yukarıya alınınca başlar.

- **Terminal ve komut:** CIKTI-OKUNUR-2, BETA-CLI-DO-DEVAM, monitor etkileşimi, TERM-KOPYA-2.
- **Yürütme:** RESTART-RECOVERY (P1), `patch-prepare` ret makbuzu ve `LayoutError` insan metni (P1 takipleri), REALM-NET, Docker'da yarım kalan kapsayıcı, ORTAM-HAZIR-2, iş içinden öneri.
- **Onay ve otonomi:** Y3, Y4, D3, S10/S11, telemetri.
- **Model ve para:** SIWC işçi etkinleştirmesi, sağlayıcı denetimi P1 kalanları, OPENROUTER-GATE, MODEL-INGRESS-P3, sağlayıcıdan model keşfi.
- **Kod sağlığı:** test tip denetimi (FIX10), zamanlamaya duyarlı testler, arşivdeki kod borçları.
- **Dağıtım ve fikirler:** Hub'ın halka açılması, EKOSISTEM-OPS, SUPERAGENT-FIKIRLER, rakip karşılaştırması ([örnek fikirler](docs/reference-ideas.tr.md)).

Belgelenmiş açık P0 yoktur.

## Alan kimlikleri

Bunlar kalıcı iş alanlarıdır; bir kart ya da bulgu hangi alana ait olduğunu bu kimlikle söyler. `arch.json` birimlerinin `plan` alanı bunlardan on dokuzuna bağlanır; IFS-E2E, LANG, DOGFOOD ve ASSURANCE henüz hiçbir birime bağlı değildir. AOF-HANDOFF, AOF-DECISION-PORT ve CONFIG-SURFACE işleri bitmiştir; satırları `arch.json` bağları için durur.

| ID | Kalıcı kapsam / kapanış beklentisi |
|---|---|
| FOUNDATION | Paket/katman/import, config, i18n, dosya düzeni ve boyut kapıları; yeni yüzeylere aynı kurallar. |
| CONTRACT | Ontoloji, sürümlü komut/sorgu/olay, görev grafiği ve tek geçiş sahibi; tüm yüzeylerde aynı anlam. |
| STORE | Transactional ledger, kapsam, migration/restore; DB adapter başına gerçek tutarlılık kanıtı. |
| SECURITY | Principal/policy/approval, secrets ve audit; Core güvenli, Enterprise kimlik/organizasyon eklentileri ayrı. |
| ISOLATION | Workspace ile sandbox ayrımı; worker yetkileri, kaynak çatışması ve canlı hedefe güvenli teslim. |
| EXECUTION | Kalıcı DAG/koşul/parallel join, runtime/recovery, kabulden sonra bağımlılığın açılması; belirsiz etkide kör tekrar yok. |
| PROVIDERS | Çoklu native model, kapasite, ücretli API bütçesi ve abonelik gerçek/simülasyon ayrımı; sessiz sağlayıcı ikamesi yok. |
| SURFACES | Ortak SDK/CLI/MCP; MCP client/server ve sonraki UI/API yüzeylerinde tipli sözleşme ve erişilebilirlik. |
| INSTALLATION | Basit kurulum, sürümlü profil/policy, paket/imaj doğrulaması, kurtarılabilir kurulum ve dağıtım. |
| IFS-E2E | Cloud ve Applications 10'da aynı iş operasyonunun scope/policy/approval/etki uzlaştırmasıyla kanıtı. |
| LANG | TS referansına karşı seçilmiş Go supervisor deneyi; toplam bakım/dağıtım/güvenilirlik kazancı olmadan geçiş yok. |
| DOGFOOD | Kararlı N ile izole N+1 geliştirme; kabul/kurtarma kanıtı, maliyet izlemi ve dış kurtarma yolu. |
| MEMORY | Kapsamlı kalıcı kayıt, revision/provenance, conflict journal, yetkili retrieval; sessiz silme yok, indeks kayıt otoritesinin yerine geçmez. |
| LEARNING | Doğrulanmış sonuç→routing/skill/model iyileştirmesi; bağımsız eval, provenance, geri dönüş. CORE-MODEL R1/R2 analizi ve kalan hukuk/consent kapıları [workstreams](.deckent/docs/archive/2026-11/workstreams.md). |
| ASSURANCE | Yük/arıza/platform matrisi, backup/restore, sürüm yükseltme ve Core/Enterprise ayrı yayın kanıtı. |
| AOF-HANDOFF | Tipli devir + accepted-attempt Run notları; main'de (arşiv). |
| AOF-DECISION-PORT | Karar portu (ledger v46); main'de. |
| CONFIG-SURFACE | Registry config yüzeyi; main'de. |
| HARDCODE-P1 | Sabit-kod ratchet borcu (19 grup); Gelen kutusu. |
| KAYNAK-KALITE | Worker kaynak/maliyet/kalite: bounded yerel iz, CPU/RAM inspect/monitor, Run maliyet/kabul raporu, saf öneri motoru; yol haritası Ölçüm/Eşzamanlılık işine bağlı. |
| SECRET-REDACTOR (B7) | Gizli bilgi redaksiyonu; B7 + S06 + SAFE-APPROVAL-A1 indi, REDACT-LONG-ATOM-MARKER Gelen kutusunda. |
| M5-D5 Brain ve Auditor | `/do` → RunProposal, Mission turları, A-1 LLM'siz assurance_ev; Brain/Auditor devamı (yol haritası M5/Headless); tam eski satır arşivde. |
| MONITOR | İnsan okur canlı izleme yüzeyi (v1+v1.1 indi); kalan Gelen kutusunda. |
