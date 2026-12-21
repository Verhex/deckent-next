# Anlık iş akışı — kısa süreli hafıza (owner 2026-10-10)

Owner 2026-10-10: bu dosya **geçici işleri ve kimde olduklarını** taşır; biten iş buradan **silinir** (kalıcı kayıt PLAN/COMPLETED-PLAN/CHANGELOG'a gider). Ana oturum günceller. Kalıcı kaynaklar: `PLAN.md`, `ARCHITECTURE.md`, karar günlüğü, host panosu (`node .agents/refactor/board.mjs show`), iş planı panosu https://claude.ai/artifact/1ESSNiUPCxWVRa8mw9va2Q.

Son güncelleme: 2026-12-22 (belge turu, main `0bf6d3426`; PR durumları GitHub'dan okundu). Son sürüm beta.2.2 (2026-12-11, PR #235). Lead tek yetkili. Sıra: beta.2.3 → beta.2.4; Masaüstü paralel. “2026-12-05'ten” diye işaretli satırlar bu turda yeniden doğrulanmadı.

| İş | Kimde | Durum | Sonraki adım | Belge borcu |
|---|---|---|---|---|
| Canlı, N1 ve proje-wsl Node'unun 26.14.0'a yükseltilmesi (#202 kalanı; PR #228 birleşti, issue kapandı) | Lead | 2026-12-05'ten; yapılıp yapılmadığı doğrulanmadı | Kurulu Node sürümlerini oku; gerekiyorsa owner onayıyla yükselt | — |
| beta.2.3 açık PR'ları: #272, #286 (335/336), #288, #289, #267, #274, #280, #281 | Lead | Sürüyor; birleşenler ve başlamamış kartlar PLAN'daki beta.2.3 durumunda | İnceleme, yürüyüş ve CI sonrası owner birleştirme onayı | known-limits temizliği, #267, #269, #274 ve #281 indikten sonra |
| Opus 5.6 ve Sonnet 5.6 (339, 340): dal `beta23/models-5-6` | Lead | Yürüyor; PR yok | PR, inceleme ve CI | README model satırları |
| Masaüstü S1a yürüyüş düzeltmeleri: #269 | Lead | Taslak PR | İnceleme ve yürüyüş; sonra 299 ve 302 ile S1a kabulü | known-limits |
| MCP SDK client/server 2.4.0 → 2.6.0 yükseltmesi ve zod incelemesi (341): dal `beta23/mcp-sdk-2-6` | Lead (Astra yazar) | Ayrı beta.2.3 kartında yürüyor; PR yok. `fast-uri` risk kaydının süresi 2026-12-21'de doldu | Kurulu ağaçta fast-uri 3.1.9 kanıtlanınca risk kaydı kaldırılır; birleştirme onayı ayrı | dependencies.json |
| beta.2.4: üç kaydın yazarları (kişisel sır deposu ikinci dalgası, kopyayla taşınmayan yetki devri, `init identity --new` kontrolü) | Lead | Planlı | beta.2.3 okuyucularından sonra | PLAN |
| alpha.61 BeUser yürüyüşü bulguları (readback unknown, O-B1 probe seti, Codex finish hatası, yargıç gerekçesi, açık modal üstünde finish) | Lead | 2026-12-05'ten; Teşhis dış `proof/ALPHA61/WALK/ONBOARDING.md`; düzeltme başlamadı | Beta öncelik sırasıyla kart | — |
| CI test yarışı: socket-actor-boundary ↔ open-sandbox-ancestor-bwrap paralel fork'larda (alpha.58 CI 1. deneme) | Lead | 2026-12-05'ten; Düzeltilmedi | Bu iki dosyayı sırayla koşturan CI ayarı | — |
| REALM-NET: yalnız model için Unix soket sağlayıcı geçidi | Lead | 2026-12-05'ten; alpha.59 ayrı kartı (dış `proof/ANALIZ-2026-10-29/REALM-NET/CARD.md`) | B1 §2.6(c)(d) amendment ve temiz bağlam denetimi, sonra owner | — |
| D2 dosya boyutu ölçü kilidi (Sıradaki 12 ilk adımı) | Lead | 2026-12-22: hâlâ main'de değil. `d2/size-lock` dalında `ae125efd0` commit'i var, worktree temiz; main'e entegrasyon yok (eski dış `D2/HANDOFF.md` commit öncesini anlatır) | alpha.58'den sonra en son iner; ölçü seçimi lead kararı | ci-and-verification modül notu (şeritte) |
| F2 (BeUser systemd yoklaması üretimden çağrılmıyor), F5 (Linux dışında kaldırma önizleme dahil reddediliyor) | Owner | 2026-12-05'ten; Açık | Owner seçimi | known-limits |
| 6 harcama kayıtları: 26 uzlaştırılmamış rezervasyon + 2 held-unreconciled | Lead | 2026-12-05'ten; Açık; para/kota etkisi bilinmiyor | Salt okunur inceleme | — |
| Temizlik envanteri | Owner | 2026-12-05'ten; Owner kararını bekliyor | Yalnız owner'ın onayladığı kalemler temizlenir | — |
| Oynak saat testi `terminal-turn-phases.test.ts:144` (2026-10-22 notu) | Lead | Kart açılmadı; güncel durumu doğrulanmadı | Yeniden görülürse enjekte saat kök neden kartı | — |
