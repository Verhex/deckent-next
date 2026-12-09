# Örnek alınabilir fikirler

[English](reference-ideas.md) · [PLAN](../PLAN.md) · [Mimari özeti](architecture-overview.tr.md)

Bu sayfa, Aralık 2026 rakip analizinde başka projelerde görülen fikir ve yöntemleri, işine yarayabilecekleri
[PLAN](../PLAN.md) maddesine göre gruplar. Her satır **yalnız fikirdir, kod kopyalanmadı**: MIT ve Apache-2.0
lisanslılar dahil başka projelerin kodu deckent'e asla kopyalanmaz; başka bir projenin paketini bağımlılık olarak
eklemek ayrı bir owner kararıdır ([owner kararı 257](../.deckent/docs/decisions/owner-decisions.md#owner-kararlari-2026-12-10)).

Buradaki hiçbir şey kabul edilmiş iş değildir. Bir fikir ancak kendi PLAN maddesi üzerinden, karttan önce kanun
kontrolü ve owner kabulüyle işe dönüşür. Proje adı fikrin nerede görüldüğünü söyler; bir öneri değildir ve bu
fikirlerin hiçbiri kurulu bir deckent sürümünde denenmedi. ERP ile ilgili fikirler ayrı dağıtılan Enterprise
katmanına aittir; Core'a ERP'ye özgü bir mekanizma girmez.

## Öncelikli alanlar

Bugün takıldığımız yerler, bu sırayla:

1. **Yeniden başlatma sonrası kurtarma (açık P1, W11):** yürütme durumunu dış etkiyi tekrarlamadan kalıcı geçmişten
   yeniden kurmak ve her kontrol noktasını adım ve ebeveyn kimliğine bağlamak (Temporal, LangGraph, Hatchet, Substrate).
2. **BeUser kalibrasyonu ve ölçülmüş maliyet kanıtı:** değerlendirme puanını, hata sınıfını, süreyi ve ölçülen token
   kullanımını aynı deneme kaydına bağlamak (goose, Pi, mini-swe-agent).
3. **Masaüstü canlı akışında boşluk ve yavaş tüketici (Masaüstü S1):** abonenin imlecini kalıcı olay başıyla
   karşılaştırmak ve akışta boşluk varsa yeniden eşitleme sinyali vermek (Omnara, Paradev).
4. **Yalıtım takipleri (D2):** ortamı bir yalıtım profilinden kurmak ve gerçekleşen ortamı tipli bir sözleşmeyle
   sorgulamak (OpenShell, e2b).
5. **İş başına harcama tavanı:** bütçeyi iş başlamadan ayırmak ve kurtarmada rezervasyonu aynı defter işleminde
   doğrulamak (Paperclip).
6. **Codex işçi etkinleştirmesi (U9F):** sırlardan arındırılmış protokol trafiğini yeniden oynatmak ve giden çerçeve
   sapmalarını türlerine göre raporlamak (T3 Code).

## PLAN maddesine göre fikirler

### Şimdi: Codex işçi etkinleştirmesi ve model ağ geçidi

- **T3 Code (pingdotgg/t3code):** sırlardan arındırılmış protokol trafiğini yeniden oynatma ve giden çerçeve sapmalarını türlerine göre raporlama. Yalnız fikir, kod kopyalanmadı.
- **IronClaw (nearai/ironclaw), REALM-NET model ağ geçidi kartı için:** aracın ağ çıkışını yetkili bir geçitten geçirmek
  ve geçit yoksa isteği reddetmek. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 3: Masaüstü S1, gözlem ve sohbet

Bunlar, karar 256'nın S1'e aldığı (cihaz kanıtı S3'te) yol haritası dilim 3 ve 4'ten gelir.

- **T3 Code:** ajan akışını, kapsamı belli onayları ve yazma alanını aynı sohbette göstermek. Yalnız fikir, kod kopyalanmadı.
- **Paradev (ParadevAI/Paradev):** sohbet geçmişini kalıcı sıra numarasıyla sayfalamak ve yeniden eşitlemenin nedenini söylemek. Yalnız fikir, kod kopyalanmadı.
- **emdash (generalaction/emdash):** tipli sözleşmeyi taşıma katmanından ayırmak ve uzak bağlantı için kimlik sınırını
  tanımlamak. Yalnız fikir, kod kopyalanmadı.
- **Happy (slopus/happy):** araç, kullanım ve tur sonucunu istemciler arası ortak, sürümlü olay şemalarıyla taşımak; bu,
  tur iptalinin bitmiş bir araç çağrısını iptal edilmiş göstermesine de değer (gelen kutusu maddesi IPTAL-ETKI-DOGRULUGU). Yalnız fikir, kod kopyalanmadı.
- **Omnara (omnara-ai/omnara):** abonenin imlecini kalıcı olay başıyla karşılaştırmak ve boşluklu akış için yeniden
  eşitleme sinyali vermek. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 3: S6 sonrası Masaüstü ve ertelenen dilimler

Karar 256, ajan ve filo ekranlarını S6'dan sonra sohbet içi panellere çevirir; dilim 1, 2, 5–10 ve 12–15'i erteler.

- **Paperclip (paperclipai/paperclip), sohbet içi ajan paneli:** kayıtlı ajan hiyerarşisini görünüm boyutuna uyan salt
  okunur bir ağaçta göstermek. Yalnız fikir, kod kopyalanmadı.
- **Paperclip, Run API tavanı ve iş başına harcama:** iş başlamadan maliyet payı ayırmak ve kurtarmada rezervasyonu aynı
  defter işleminin içinde doğrulamak. Yalnız fikir, kod kopyalanmadı.
- **goose (aaif-goose/goose), karne ve ajan başına maliyet:** değerlendirme puanını, hata sınıfını, süreyi ve ölçülen
  token kullanımını aynı deneme kaydına bağlamak. Yalnız fikir, kod kopyalanmadı.
- **Pi (earendil-works/pi), ajan başına maliyet ve sağlayıcı gözlemi:** sağlayıcı olaylarını, token kullanımını ve
  kaynağı belli maliyet tahminini tek görünümde birleştirmek. Yalnız fikir, kod kopyalanmadı.
- **UiPath Maestro, karne ve yürütme:** ajan, otomasyon ve insan adımlarını tek süreç kimliğine bağlamak ve süre ile hata
  ölçümlerini toplamak. Yalnız fikir, kod kopyalanmadı.
- **IBM watsonx Orchestrate, ajan kataloğu:** müşteri kurulumunda sürümlü iş ajanları ve yetkili operasyonlar için
  keşfedilebilir katalog. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 3: beta sonrası ürünleşme A0–A7

- **AionUi (iOfficeAI/AionUi), A5 çıktı inceleme:** araç çağrılarını gruplamak ve kayıtlı değişiklikleri sohbet içinde
  açılan bir panelde göstermek. Yalnız fikir, kod kopyalanmadı.
- **OpenClaw (openclaw/openclaw), A6 tekrar kullanılabilir çalışma düzeni:** bağlam oluşturma ve sıkıştırma seçeneklerini
  sürümlü girişlerle seçilebilir kılmak. Yalnız fikir, kod kopyalanmadı.
- **Letta Code (letta-ai/letta-code), A6 hafıza:** tur sonunda kapsamı doğrulanmış hafıza yazımı için sınırlı bekleme.
  Yalnız fikir, kod kopyalanmadı.
- **Sim (simstudioai/sim), A4 bağlayıcı yaşam döngüsü ve SA-6:** bağlayıcı tanımını, sağlayıcının izin kapsamını ve
  kimlik bilgisi türünü kayıt içinde ayırmak. Yalnız fikir, kod kopyalanmadı.
- **Strands harness SDK (strands-agents/harness-sdk), A3 insan müdahalesi:** tek bir çağrıyı etkiden önce durdurup güncel
  ve yetkili bir insan kararına bağlamak. Yalnız fikir, kod kopyalanmadı.
- **Workato IFS bağlayıcısı ve Agent Studio, SA-6 ve A4:** bağlayıcı başına giriş ve izin rehberi, ajan kayıtlı
  operasyonlarla sınırlı. Yalnız fikir, kod kopyalanmadı.
- **Koordex (Internative), A4 ve müşteri yolculuğu:** müşteri altyapısındaki yerel ERP verisinden yetkili rapor üretmek,
  sonra ayrı bir kabul kapısıyla göreve geçmek. Yalnız fikir, kod kopyalanmadı.
- **Netoloji E-Flow BPM, müşteri yolculuğu 7–8:** insan onayını sürümlü bir ERP yazımına ve hedef kaydın geri okuma
  kanıtına bağlamak. Yalnız fikir, kod kopyalanmadı.

### Açık P1 yeniden başlatma kurtarması, kontrol noktaları ve eşzamanlılık

- **Substrate (agent-substrate/substrate):** yalıtılmış ortamı sürümlü bir anlık görüntüden sürdürmek ve dış etkileri
  ayrıca uzlaştırmak. Yalnız fikir, kod kopyalanmadı.
- **Temporal (temporalio/temporal):** yürütme durumunu dış etkiyi tekrarlamadan kalıcı geçmişten yeniden kurmak ve
  doğrulamak. Yalnız fikir, kod kopyalanmadı.
- **Hatchet (hatchet-dev/hatchet):** kalıcı görev tanımını yürütücüden ayırmak, yeniden deneme ve sürdürmeyi açık bir
  sözleşmeye bağlamak. Yalnız fikir, kod kopyalanmadı.
- **LangGraph (langchain-ai/langgraph):** yürütme kontrol noktasına adım, kaynak ve ebeveyn kimliğini bağlamak. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 4: atama ve headless Brain

- **Portkey gateway (Portkey-AI/gateway):** doğrulanmış istek özelliklerini sıralı atama kurallarıyla değerlendirmek ve
  seçimin gerekçesini kaydetmek. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 7: politika modülü ve güvence

- **HumanLayer (humanlayer/humanlayer), onay kanalı ve uzak karar tasarımı:** onay görünümünü tipli kayıtlarla eşit
  tutmak ve kararı yürütmeden önce defterden doğrulamak. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 10: müşteri yolculuğu ve uçtan uca IFS

- **Boomi Agentstudio ve IFS REST bağlayıcısı:** IFS bağlantı tanımını sürümlü iş operasyonundan ayırmak ve bir ajan
  adımına bağlamak. Yalnız fikir, kod kopyalanmadı.
- **Camunda 8 ajanlı orkestrasyon, M4 uzlaştırma:** ajan görevini, insan kararını ve hata yolunu deterministik bir
  süreçte açık adımlar olarak modellemek. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 19: ekosistem operasyonları

- **OpenHands (OpenHands/OpenHands), ACP araştırması ve katalog sağlığı:** seçili yürütme sunucusunu ve o sunucudaki
  ajanların giriş durumunu ayrı göstermek. Yalnız fikir, kod kopyalanmadı.
- **Agent Orchestrator (OrchestratorInc/agent-orchestrator):** kimlik doğrulama durumunu ve tipli oturum başlatma
  sözleşmesini ayrı tanımlamak. Yalnız fikir, kod kopyalanmadı.
- **Codex (openai/codex):** oturumu doğrulanmış kimliğiyle sürdürmek, araç çağrılarını ve tur sonuçlarını tipli olaylar
  olarak almak. Yalnız fikir, kod kopyalanmadı.

### Sıradaki 18: native platformlar

- **E2B (e2b-dev/e2b):** yalıtılmış ortamın kurulmasını, ağ kısıtının denetlenmesini ve güvenle kapatılmasını tipli bir
  sözleşmeye bağlamak. Yalnız fikir, kod kopyalanmadı.

### BeUser ve yalıtım kuyruğu

- **mini-swe-agent (SWE-agent/mini-swe-agent), BeUser mühürlü yürüyüşü:** her değerlendirme örneğine kendi yalıtımını
  vermek ve yamayı deneme kimliğiyle saklamak. Yalnız fikir, kod kopyalanmadı.
- **OpenShell (ai-openshell/openshell), korunan kuyruk FIRECRACKER-REALM:** ortamı bir yalıtım profilinden kurmak ve
  gerçekleşen ortamı tipli bir sözleşmeyle sorgulamak. Yalnız fikir, kod kopyalanmadı.

### Gelen kutusu: worktree izin yolculuğu

- **Vibe Kanban (BloopAI/vibe-kanban):** bir Git çalışma alanını ayırmayı, doğrulamayı ve temizlemeyi sahipliği kanıtlayan
  tek bir yöneticide toplamak. Yalnız fikir, kod kopyalanmadı.

## Planlanmayanlar

PLAN'da karşılığı olmayan fikirler. Owner isterse haftalık gelen kutusu triyajına girer; iş değildir.

- **Orca (stablyai/orca):** mobil eşleştirmede tek kullanımlık bilet ve sunucu anahtarı parmak izi. Yalnız fikir, kod kopyalanmadı.
- **Nimbalyst (nimbalyst/nimbalyst):** ortak belge düzenlemede Markdown dönüşümü ve metin değişikliklerini uygulama. Yalnız fikir, kod kopyalanmadı.
- **opencode (anomalyco/opencode):** ağ dinleyicisi açmadan olay aktarımı. Ajanı deckent'i denetleyen süreçle aynı süreçte
  çalıştırmak alınmaz, çünkü süreç ve sır yalıtımını kaldırır; yalnız yalıtılmış bir alt süreçten dinleyicisiz olay
  aktarımı değerlendirilebilir. Yalnız fikir, kod kopyalanmadı.
- **Celonis Process Intelligence:** yetkili ERP geçmişinden çıkarılan süreç örüntülerini kaynağı belli, salt okunur ajan
  bağlamı olarak sunmak. Yalnız fikir, kod kopyalanmadı.
