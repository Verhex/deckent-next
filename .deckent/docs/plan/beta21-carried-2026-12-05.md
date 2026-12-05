# beta.2.1'den taşınan 114, 123 ve 124 kalanları (denetim 2026-12-05)

PLAN'daki "bu belge turunda doğrulanmadı" notunun kod ve kayıtlarla denetimi. Biten iş buradan silinir; kalıcı kayıt
COMPLETED-PLAN ve CHANGELOG'dadır.

## 114 — işçi imajı yenilemesi

- **İndi (beta.2.1):** yenileme yalnız imajını çalıştıran türlerin pinlerini kurar ve yeniden pinler
  (`imageToolchainProfiles` in `src/engine/core/toolchain-currency/internal/registry.ts`; `src/composition/core/toolchains/internal/` update, refresh); bağlı
  türler imaj denetimine girmez, girişi Docker'da kapalı eski türler doctor'da çalıştırılamaz görünür (`worker-kinds.ts`).
- **Çıkarıldı:** bağlı türün araç sürümünün kendiliğinden kaydı (karar 204; açıklanmış sınır).
- **Açık, hedefi owner'ın sürüm kararı:** kayıp imajın yeniden kurma sebebi olması, onay kartına doğrudan yol, eski makbuzların
  tanınması ([bilinen sınırlar](../../../docs/known-limits.md), işçi imajı onayı maddesi).

## 123 — yürüyüş düzeltmeleri

Karar 123 üç grubu ayrı sayar: uygulanacak davranış kusurları (nedeni bilinenler), nedeni henüz bulunmayan en az dört kusur ve
owner soruları.

- **İndi:** metin dilimi `d2e83010b` (PR #159); ret mesajlarının sebep ve sonraki adımı, ilk dilim `7c9ad0ae2` (PR #164, sekiz madde).
- **Owner kararı bekleyen:** kararın "karar verilmeyenler" listesi (`/do`'nun iki anlamı, model açmanın kişi onayı, kodla giriş,
  bekleyen işin girişi tutması, çıkış kodları, yetki devri ekranındaki eksik cümle; kullanılamayacak girişin reddi ya da uyarısı
  ve kaldırma düzeltmesinin K6'ya etkisi) ile yapay zekâ işaretli `init policy --apply` maddesi (kararlar 135, 137).
- **Doğrulanmadı:** davranış kusuru kartlarından hangilerinin indiği ve nedeni bulunmayan kusurların durumu. Eksik olan: kart
  listesinin commit'lerle eşlenmesi (kart kayıtları dış `proof/BETA21/cards` altında).

## 124 — abonelik işçisi işleri

- **İndi (beta.2.1):** işçi yönergesi v6 ve 128 çağrılık araç köprüsü bütçesi (`ac510dbd9`), N3 düzeltme kartları; iki N1 işçi
  denemesi (151) PLAN'da açık.
- **Eşlenmedi:** işçi kabuğu bağımlılıkları ve altı sağlamlaştırma işi. Hedefi owner'ın sürüm kararıdır; lead önce bunları kart
  kayıtlarıyla eşler ve beta.2.3 envanterinde önerir.
