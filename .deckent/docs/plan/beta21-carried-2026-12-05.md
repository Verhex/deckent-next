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
- **Kararı verilmiş "karar verilmeyenler" (16 Kasım listesi, 18 Kasım'da yanıtlandı):** `/do`'nun işçisiz davranışı (152), model
  açmada kişi tanığı (153), bekleyen işin giriş yerini tutması (154), çıkış kodları (155), kullanılamayacak giriş klasörü (156:
  kabul edilir, sınırı her ekranda söylenir), devir ekranındaki cümle ve cihaz koduyla giriş yardımı (158/G1), yapay zekâ işaretli
  kurulumda ilk politika ve genişleyen profil (143/145, 157). Bunlar owner'a yeniden gitmez.
- **Uygulanma durumu:** dürüst çıkış kodları (155) ve işaretsiz terminal isteyen model açma (153) beta.2.1 ile yayımlandı (PR
  #184, COMPLETED-PLAN sürüm satırı); N3-5 ve N3-6 kartları 155 ve 152'yi, N3-2/3/4 kartları 123'ü dayanak gösterir. 154, 156,
  158/G1, 157 ve 158'deki K6 sorusunun (B15 kodundan önce) uygulanma durumu bu denetimde doğrulanmadı; eksik olan kart–commit eşlemesi.
- **Doğrulanmadı:** davranış kusuru kartlarından hangilerinin indiği ve nedeni bulunmayan kusurların durumu. Eksik olan: kart
  listesinin commit'lerle eşlenmesi (kart kayıtları dış `proof/BETA21/cards` altında). Eşlenmeyen kusurlar açık kalır.

## 124 — abonelik işçisi işleri

- **İndi (beta.2.1):** işçi yönergesi v6 ve 128 çağrılık araç köprüsü bütçesi (`ac510dbd9`), N3 düzeltme kartları; iki N1 işçi
  denemesi (151) PLAN'da açık.
- **İşçi kabuğu bağımlılıkları = F4, yayımlandı:** 151 bu işi F4 olarak izler, 172 mühürlü salt okunur kopyayı seçti; PR #184
  (`90497be09`) beta.2.1 ile işçiye mühürlü npm paketlerini getirdi ([bilinen sınırlar](../../../docs/known-limits.md), işçinin salt
  okunur `node_modules` bağı). Bunun dışında adı konmuş kalan bir bağımlılık ihtiyacı yok.
- **Altı sağlamlaştırma = R1–R6, açık:** boş sonuçlu işçinin açıklanması (R1), yerel işçinin sınırlarını işçi ayarından alması (R2),
  köprüde gerçek bayt sayımı (R3), yanıltıcı Codex bildiriminin kaynağında susturulması (R4), planlayıcının hedef yolları ve dizin
  kapsamını içermesi (R5), işçinin ayrı süreç çıktısı ve CPU sınırları (R6) (dış envanter `proof/BETA21/inventory/INVENTORY.md`).
  Her birinin teslimi ayrı kanıt ister; N3 yürüyüş kartları bu altı işin teslim kanıtı değildir. Hedefi owner'ın sürüm kararıdır;
  lead beta.2.3 envanterinde önerir.
