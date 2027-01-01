# Reference ideas — archive

Moved from the public `docs/` folder on 2027-01-01. English first, Turkish second.

## Reference ideas

[PLAN](../../../PLAN.md) · [Architecture overview](../../../docs/architecture-overview.md)

This page keeps ideas and methods seen in other projects during the December 2026 competitor analysis, grouped by the
[PLAN](../../../PLAN.md) item they could help. Every line is **idea only, no code copied**: code from other projects, MIT and
Apache-2.0 licensed code included, is never copied into deckent, and adding another project's package as a dependency is
a separate owner decision ([owner decision 257](../decisions/owner-decisions.md#owner-kararlari-2026-12-10)).

Nothing here is admitted work. An idea becomes work only through its PLAN item, with a law check and the owner's
acceptance before a card. A project name says where an idea was seen; it is not an endorsement, and none of these
ideas has been tried on an installed deckent release. ERP-related ideas belong to the separately distributed Enterprise
layer; Core gets no ERP-specific mechanism.

### Priority areas

Where deckent is stuck today, in this order:

1. **Restart recovery (open P1, W11):** rebuild execution state from durable history without repeating an external
   effect, and bind each checkpoint to its step and parent identity (Temporal, LangGraph, Hatchet, Substrate).
2. **BeUser calibration and measured cost evidence:** tie the evaluation score, failure class, duration and measured
   token use to the same attempt record (goose, Pi, mini-swe-agent).
3. **Desktop live stream gaps and slow consumers (Desktop S1):** compare a subscriber's cursor with the durable event head
   and signal a resync when the stream has a gap (Omnara, Paradev).
4. **Isolation follow-ups (D2):** set up an environment from an isolation profile and query the realized environment
   through a typed contract (OpenShell, e2b).
5. **Per-job spending ceiling:** reserve the budget before the work starts and verify the reservation in the same ledger
   transaction during recovery (Paperclip).
6. **Codex worker activation (U9F):** replay secret-free protocol traffic and report outbound frame drift by type
   (T3 Code).

### Ideas by PLAN item

#### Now: Codex worker activation and the model gateway

- **T3 Code (pingdotgg/t3code):** replay secret-free protocol traffic and report outbound frame drift by type. Idea only, no code copied.
- **IronClaw (nearai/ironclaw), for the REALM-NET model gateway card:** send a tool's network egress through an
  authorized gateway and refuse the request when there is none. Idea only, no code copied.

#### Next 3: Desktop S1, observation and chat

These came from roadmap slices 3 and 4, which decision 256 moved into S1 (with the device proof in S3).

- **T3 Code:** show the agent stream, scoped approvals and the write area in the same conversation. Idea only, no code copied.
- **Paradev (ParadevAI/Paradev):** page chat history by a durable sequence number and say why a resync happened. Idea only, no code copied.
- **emdash (generalaction/emdash):** keep the typed contract apart from the transport layer and define the identity
  boundary for a remote connection. Idea only, no code copied.
- **Happy (slopus/happy):** carry tool, usage and turn results in shared, versioned event schemas across clients; this also
  bears on a cancelled turn reporting a finished tool call as cancelled (inbox item IPTAL-ETKI-DOGRULUGU). Idea only, no code copied.
- **Omnara (omnara-ai/omnara):** compare a subscriber's cursor with the durable event head and signal a resync for a
  stream with a gap. Idea only, no code copied.

#### Next 3: Desktop after S6 and the deferred slices

Decision 256 turns the agent and fleet screens into in-chat panels after S6 and defers slices 1, 2, 5–10 and 12–15.

- **Paperclip (paperclipai/paperclip), in-chat agent panel:** show the registered agent hierarchy as a read-only tree that
  fits the view size. Idea only, no code copied.
- **Paperclip, Run API ceiling and per-job spending:** reserve a cost share before the work starts and verify the
  reservation inside the same ledger transaction during recovery. Idea only, no code copied.
- **goose (aaif-goose/goose), scorecard and cost per agent:** bind the evaluation score, failure class, duration and
  measured token use to the same attempt record. Idea only, no code copied.
- **Pi (earendil-works/pi), cost per agent and provider observation:** merge provider events, token use and a sourced cost
  estimate into one view. Idea only, no code copied.
- **UiPath Maestro, scorecard and execution:** bind agent, automation and human steps to one process identity and collect
  their duration and failure measures. Idea only, no code copied.
- **IBM watsonx Orchestrate, agent catalog:** a discoverable catalog of versioned business agents and authorized
  operations inside the customer's installation. Idea only, no code copied.

#### Next 3: post-beta productization A0–A7

- **AionUi (iOfficeAI/AionUi), A5 output review:** group tool calls and show recorded changes in a panel that opens inside
  the chat. Idea only, no code copied.
- **OpenClaw (openclaw/openclaw), A6 reusable work setup:** make context building and compaction choices selectable
  through versioned entries. Idea only, no code copied.
- **Letta Code (letta-ai/letta-code), A6 memory:** a bounded wait at turn end for a memory write whose scope was
  verified. Idea only, no code copied.
- **Sim (simstudioai/sim), A4 connector lifecycle and SA-6:** keep the connector definition, the provider's permission
  scope and the credential type apart in the record. Idea only, no code copied.
- **Strands harness SDK (strands-agents/harness-sdk), A3 human intervention:** stop a single call before its effect and
  bind it to a current, authorized human decision. Idea only, no code copied.
- **Workato IFS connector and Agent Studio, SA-6 and A4:** a sign-in and permission guide per connector, with the agent
  limited to registered operations. Idea only, no code copied.
- **Koordex (Internative), A4 and the customer journey:** produce an authorized report from local ERP data in the
  customer's infrastructure, then move to a task through a separate acceptance gate. Idea only, no code copied.
- **Netoloji E-Flow BPM, customer journey steps 7–8:** bind a human approval to a versioned ERP write and to read-back
  evidence of the target record. Idea only, no code copied.

#### Open P1 restart recovery, checkpoints and concurrency

- **Substrate (agent-substrate/substrate):** resume an isolated environment from a versioned snapshot and reconcile
  external effects separately. Idea only, no code copied.
- **Temporal (temporalio/temporal):** rebuild execution state from durable history without repeating an external effect,
  and verify it. Idea only, no code copied.
- **Hatchet (hatchet-dev/hatchet):** keep the durable task definition apart from the executor and tie retry and resume to
  an explicit contract. Idea only, no code copied.
- **LangGraph (langchain-ai/langgraph):** bind step, source and parent identity to an execution checkpoint. Idea only, no code copied.

#### Next 4: assignment and headless Brain

- **Portkey gateway (Portkey-AI/gateway):** evaluate verified request properties with ordered assignment rules and record
  why a choice was made. Idea only, no code copied.

#### Next 7: policy module and assurance

- **HumanLayer (humanlayer/humanlayer), approval channel and remote decision design:** keep the approval view in step with
  typed records and verify the decision from the ledger before execution. Idea only, no code copied.

#### Next 10: customer journey and IFS end to end

- **Boomi Agentstudio with the IFS REST connector:** keep the IFS connection definition apart from the versioned business
  operation and bind it to an agent step. Idea only, no code copied.
- **Camunda 8 agentic orchestration, M4 reconciliation:** model an agent task, a human decision and the failure path as
  explicit steps in a deterministic process. Idea only, no code copied.

#### Next 19: ecosystem operations

- **OpenHands (OpenHands/OpenHands), ACP research and catalog health:** show the selected execution server and the sign-in
  state of the agents on that server separately. Idea only, no code copied.
- **Agent Orchestrator (OrchestratorInc/agent-orchestrator):** define the authentication state and a typed session-start
  contract separately. Idea only, no code copied.
- **Codex (openai/codex):** resume a session with its verified identity and receive tool calls and turn results as typed
  events. Idea only, no code copied.

#### Next 18: native platforms

- **E2B (e2b-dev/e2b):** tie setting up an isolated environment, checking its network restriction and shutting it down
  safely to a typed contract. Idea only, no code copied.

#### BeUser and the isolation queue

- **mini-swe-agent (SWE-agent/mini-swe-agent), BeUser sealed walk:** give each evaluation sample its own isolation and keep
  the patch under the attempt's identity. Idea only, no code copied.
- **OpenShell (ai-openshell/openshell), protected queue FIRECRACKER-REALM:** build an environment from an isolation profile
  and query the realized environment through a typed contract. Idea only, no code copied.

#### Inbox: worktree permission journey

- **Vibe Kanban (BloopAI/vibe-kanban):** set apart, verify and clean up a Git work area under one manager that proves
  ownership. Idea only, no code copied.

### Not planned

Ideas with no matching PLAN item. They can enter the weekly inbox triage if the owner asks; they are not work.

- **Orca (stablyai/orca):** a one-time ticket and a server key fingerprint for mobile pairing. Idea only, no code copied.
- **Nimbalyst (nimbalyst/nimbalyst):** Markdown conversion and applying text changes in shared document editing. Idea only, no code copied.
- **opencode (anomalyco/opencode):** forwarding events without opening a network listener. Running the agent in the same
  process as the one that controls deckent is not taken, because it would remove process and secret isolation; only
  listener-free event forwarding from an isolated child process could be considered. Idea only, no code copied.
- **Celonis Process Intelligence:** offer process patterns drawn from authorized ERP history as sourced, read-only agent
  context. Idea only, no code copied.

## Örnek alınabilir fikirler

[PLAN](../../../PLAN.md) · [Mimari özeti](../../../docs/architecture-overview.tr.md)

Bu sayfa, Aralık 2026 rakip analizinde başka projelerde görülen fikir ve yöntemleri, işine yarayabilecekleri
[PLAN](../../../PLAN.md) maddesine göre gruplar. Her satır **yalnız fikirdir, kod kopyalanmadı**: MIT ve Apache-2.0
lisanslılar dahil başka projelerin kodu deckent'e asla kopyalanmaz; başka bir projenin paketini bağımlılık olarak
eklemek ayrı bir owner kararıdır ([owner kararı 257](../decisions/owner-decisions.md#owner-kararlari-2026-12-10)).

Buradaki hiçbir şey kabul edilmiş iş değildir. Bir fikir ancak kendi PLAN maddesi üzerinden, karttan önce kanun
kontrolü ve owner kabulüyle işe dönüşür. Proje adı fikrin nerede görüldüğünü söyler; bir öneri değildir ve bu
fikirlerin hiçbiri kurulu bir deckent sürümünde denenmedi. ERP ile ilgili fikirler ayrı dağıtılan Enterprise
katmanına aittir; Core'a ERP'ye özgü bir mekanizma girmez.

### Öncelikli alanlar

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

### PLAN maddesine göre fikirler

#### Şimdi: Codex işçi etkinleştirmesi ve model ağ geçidi

- **T3 Code (pingdotgg/t3code):** sırlardan arındırılmış protokol trafiğini yeniden oynatma ve giden çerçeve sapmalarını türlerine göre raporlama. Yalnız fikir, kod kopyalanmadı.
- **IronClaw (nearai/ironclaw), REALM-NET model ağ geçidi kartı için:** aracın ağ çıkışını yetkili bir geçitten geçirmek
  ve geçit yoksa isteği reddetmek. Yalnız fikir, kod kopyalanmadı.

#### Sıradaki 3: Masaüstü S1, gözlem ve sohbet

Bunlar, karar 256'nın S1'e aldığı (cihaz kanıtı S3'te) yol haritası dilim 3 ve 4'ten gelir.

- **T3 Code:** ajan akışını, kapsamı belli onayları ve yazma alanını aynı sohbette göstermek. Yalnız fikir, kod kopyalanmadı.
- **Paradev (ParadevAI/Paradev):** sohbet geçmişini kalıcı sıra numarasıyla sayfalamak ve yeniden eşitlemenin nedenini söylemek. Yalnız fikir, kod kopyalanmadı.
- **emdash (generalaction/emdash):** tipli sözleşmeyi taşıma katmanından ayırmak ve uzak bağlantı için kimlik sınırını
  tanımlamak. Yalnız fikir, kod kopyalanmadı.
- **Happy (slopus/happy):** araç, kullanım ve tur sonucunu istemciler arası ortak, sürümlü olay şemalarıyla taşımak; bu,
  tur iptalinin bitmiş bir araç çağrısını iptal edilmiş göstermesine de değer (gelen kutusu maddesi IPTAL-ETKI-DOGRULUGU). Yalnız fikir, kod kopyalanmadı.
- **Omnara (omnara-ai/omnara):** abonenin imlecini kalıcı olay başıyla karşılaştırmak ve boşluklu akış için yeniden
  eşitleme sinyali vermek. Yalnız fikir, kod kopyalanmadı.

#### Sıradaki 3: S6 sonrası Masaüstü ve ertelenen dilimler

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

#### Sıradaki 3: beta sonrası ürünleşme A0–A7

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

#### Açık P1 yeniden başlatma kurtarması, kontrol noktaları ve eşzamanlılık

- **Substrate (agent-substrate/substrate):** yalıtılmış ortamı sürümlü bir anlık görüntüden sürdürmek ve dış etkileri
  ayrıca uzlaştırmak. Yalnız fikir, kod kopyalanmadı.
- **Temporal (temporalio/temporal):** yürütme durumunu dış etkiyi tekrarlamadan kalıcı geçmişten yeniden kurmak ve
  doğrulamak. Yalnız fikir, kod kopyalanmadı.
- **Hatchet (hatchet-dev/hatchet):** kalıcı görev tanımını yürütücüden ayırmak, yeniden deneme ve sürdürmeyi açık bir
  sözleşmeye bağlamak. Yalnız fikir, kod kopyalanmadı.
- **LangGraph (langchain-ai/langgraph):** yürütme kontrol noktasına adım, kaynak ve ebeveyn kimliğini bağlamak. Yalnız fikir, kod kopyalanmadı.

#### Sıradaki 4: atama ve headless Brain

- **Portkey gateway (Portkey-AI/gateway):** doğrulanmış istek özelliklerini sıralı atama kurallarıyla değerlendirmek ve
  seçimin gerekçesini kaydetmek. Yalnız fikir, kod kopyalanmadı.

#### Sıradaki 7: politika modülü ve güvence

- **HumanLayer (humanlayer/humanlayer), onay kanalı ve uzak karar tasarımı:** onay görünümünü tipli kayıtlarla eşit
  tutmak ve kararı yürütmeden önce defterden doğrulamak. Yalnız fikir, kod kopyalanmadı.

#### Sıradaki 10: müşteri yolculuğu ve uçtan uca IFS

- **Boomi Agentstudio ve IFS REST bağlayıcısı:** IFS bağlantı tanımını sürümlü iş operasyonundan ayırmak ve bir ajan
  adımına bağlamak. Yalnız fikir, kod kopyalanmadı.
- **Camunda 8 ajanlı orkestrasyon, M4 uzlaştırma:** ajan görevini, insan kararını ve hata yolunu deterministik bir
  süreçte açık adımlar olarak modellemek. Yalnız fikir, kod kopyalanmadı.

#### Sıradaki 19: ekosistem operasyonları

- **OpenHands (OpenHands/OpenHands), ACP araştırması ve katalog sağlığı:** seçili yürütme sunucusunu ve o sunucudaki
  ajanların giriş durumunu ayrı göstermek. Yalnız fikir, kod kopyalanmadı.
- **Agent Orchestrator (OrchestratorInc/agent-orchestrator):** kimlik doğrulama durumunu ve tipli oturum başlatma
  sözleşmesini ayrı tanımlamak. Yalnız fikir, kod kopyalanmadı.
- **Codex (openai/codex):** oturumu doğrulanmış kimliğiyle sürdürmek, araç çağrılarını ve tur sonuçlarını tipli olaylar
  olarak almak. Yalnız fikir, kod kopyalanmadı.

#### Sıradaki 18: native platformlar

- **E2B (e2b-dev/e2b):** yalıtılmış ortamın kurulmasını, ağ kısıtının denetlenmesini ve güvenle kapatılmasını tipli bir
  sözleşmeye bağlamak. Yalnız fikir, kod kopyalanmadı.

#### BeUser ve yalıtım kuyruğu

- **mini-swe-agent (SWE-agent/mini-swe-agent), BeUser mühürlü yürüyüşü:** her değerlendirme örneğine kendi yalıtımını
  vermek ve yamayı deneme kimliğiyle saklamak. Yalnız fikir, kod kopyalanmadı.
- **OpenShell (ai-openshell/openshell), korunan kuyruk FIRECRACKER-REALM:** ortamı bir yalıtım profilinden kurmak ve
  gerçekleşen ortamı tipli bir sözleşmeyle sorgulamak. Yalnız fikir, kod kopyalanmadı.

#### Gelen kutusu: worktree izin yolculuğu

- **Vibe Kanban (BloopAI/vibe-kanban):** bir Git çalışma alanını ayırmayı, doğrulamayı ve temizlemeyi sahipliği kanıtlayan
  tek bir yöneticide toplamak. Yalnız fikir, kod kopyalanmadı.

### Planlanmayanlar

PLAN'da karşılığı olmayan fikirler. Owner isterse haftalık gelen kutusu triyajına girer; iş değildir.

- **Orca (stablyai/orca):** mobil eşleştirmede tek kullanımlık bilet ve sunucu anahtarı parmak izi. Yalnız fikir, kod kopyalanmadı.
- **Nimbalyst (nimbalyst/nimbalyst):** ortak belge düzenlemede Markdown dönüşümü ve metin değişikliklerini uygulama. Yalnız fikir, kod kopyalanmadı.
- **opencode (anomalyco/opencode):** ağ dinleyicisi açmadan olay aktarımı. Ajanı deckent'i denetleyen süreçle aynı süreçte
  çalıştırmak alınmaz, çünkü süreç ve sır yalıtımını kaldırır; yalnız yalıtılmış bir alt süreçten dinleyicisiz olay
  aktarımı değerlendirilebilir. Yalnız fikir, kod kopyalanmadı.
- **Celonis Process Intelligence:** yetkili ERP geçmişinden çıkarılan süreç örüntülerini kaynağı belli, salt okunur ajan
  bağlamı olarak sunmak. Yalnız fikir, kod kopyalanmadı.
