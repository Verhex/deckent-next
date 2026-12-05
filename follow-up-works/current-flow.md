# Anlık iş akışı — kısa süreli hafıza (owner 2026-10-10)

Owner 2026-10-10: bu dosya **geçici işleri ve kimde olduklarını** taşır; biten iş buradan **silinir** (kalıcı kayıt PLAN/COMPLETED-PLAN/CHANGELOG'a gider). Ana oturum günceller. Kalıcı kaynaklar: `PLAN.md`, `ARCHITECTURE.md`, karar günlüğü, host panosu (`node .agents/refactor/board.mjs show`), iş planı panosu https://claude.ai/artifact/1ESSNiUPCxWVRa8mw9va2Q.

Son güncelleme: 2026-12-05 (lead adına lane E; yeni dört satırın altındaki eski satırların durumu bu turda yeniden doğrulanmadı). **Tarihsel sürüm kaydı:** beta.2.1 (2026-12-02, PR #184, `81fc02f89`). Lead tek yetkili. Sıra (PLAN, owner 2026-12-05): beta.2.2 → beta.2.3 → beta.2.4; Masaüstü paralel.

| İş | Kimde | Durum | Sonraki adım | Belge borcu |
|---|---|---|---|---|
| beta.2.2: hazır düzeltmeler, #211, #201 plan-usage v2 (PR #224 main'de), /deliver maddeleri (PR #225 incelemede), #186, #192, belgeler | Lead | Sürüyor | Kalan PR'lar inceleme ve CI sonrası main'e; sürüm kartı | CHANGELOG, known-limits |
| #202 bağımlılık incelemeleri: cross-spawn 7.1.0 ve ws 8.23.1 override'ı, 16 inceleme kaydı; Node engines tabanı `>=24.22.3 <25 \|\| >=26.13.1` | Lead (lane E) | Override ve kayıtlar `b22/dep-reviews` dalında; taban bekliyor: 26.13.0 üzerindeki makinede doctor hata, init uyarı verir | Owner: makinelerin Node'u yükseltilsin mi; sonra taban commit'i | README, CONTRIBUTING, known-limits |
| beta.2.3: tek dosyalı ayar (D, 209), ikinci yol adı (210), kişiye ayrılmış kararlarda on beş açık, Run bekletme/sürdürme kalan yolları, kişisel abonelik deposu güven kaydı (188), yeniden bağlama denetim yazarı (#201 kalanı), /deliver tutulan komutu bırakma ve yeniden başlatma yolunun ikinci referansı, üç okuyucu | Lead | Planlı | beta.2.2 sonrası kartlar | PLAN |
| beta.2.4: üç kaydın yazarları (kişisel sır deposu ikinci dalgası, kopyayla taşınmayan yetki devri, `init identity --new` kontrolü) | Lead | Planlı | beta.2.3 okuyucularından sonra | PLAN |
| alpha.61 BeUser yürüyüşü bulguları (readback unknown, O-B1 probe seti, Codex finish hatası, yargıç gerekçesi, açık modal üstünde finish) | Lead | Teşhis dış `proof/ALPHA61/WALK/ONBOARDING.md`; düzeltme başlamadı | Beta öncelik sırasıyla kart | — |
| CI test yarışı: socket-actor-boundary ↔ open-sandbox-ancestor-bwrap paralel fork'larda (alpha.58 CI 1. deneme) | Lead | Düzeltilmedi | Bu iki dosyayı sırayla koşturan CI ayarı | — |
| REALM-NET: yalnız model için Unix soket sağlayıcı geçidi | Lead | alpha.59 ayrı kartı (dış `proof/ANALIZ-2026-10-29/REALM-NET/CARD.md`) | B1 §2.6(c)(d) amendment ve temiz bağlam denetimi, sonra owner | — |
| D2 dosya boyutu ölçü kilidi (Sıradaki 12 ilk adımı) | Lead | `d2/size-lock` dalında `ae125efd0` commit'i var, worktree temiz; main'e entegrasyon yok (eski dış `D2/HANDOFF.md` commit öncesini anlatır) | alpha.58'den sonra en son iner; ölçü seçimi lead kararı | ci-and-verification modül notu (şeritte) |
| F2 (BeUser systemd yoklaması üretimden çağrılmıyor), F5 (Linux dışında kaldırma önizleme dahil reddediliyor) | Owner | Açık | Owner seçimi | known-limits |
| 6 harcama kayıtları: 26 uzlaştırılmamış rezervasyon + 2 held-unreconciled | Lead | Açık; para/kota etkisi bilinmiyor | Salt okunur inceleme | — |
| Temizlik envanteri | Owner | Owner kararını bekliyor | Yalnız owner'ın onayladığı kalemler temizlenir | — |
| Oynak saat testi `terminal-turn-phases.test.ts:144` (2026-10-22 notu) | Lead | Kart açılmadı; güncel durumu doğrulanmadı | Yeniden görülürse enjekte saat kök neden kartı | — |
