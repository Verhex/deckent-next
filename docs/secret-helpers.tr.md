# İsteğe bağlı sır yardımcıları

[English](secret-helpers.md)

Güvenilir bir müşteri dağıtımı, mevcut SecretStore v1 portu üzerinden dış bir kimlik bilgisi kaynağı kullanabilir.
`deckent/extensions`, `createSecretHelperFactory` ve `registerSecretStoreBackend` işlevlerini dışa aktarır. Oluşan
fabrikayı herhangi bir bileşik giriş başlamadan önce kaydedin; sonra deposunun kimliğini mevcut sır deposu seçicisiyle
ya da `deckent secret store --to <store-id>` ile seçin. Core hiçbir sağlayıcı yardımcısı getirmez ve komutları
kendiliğinden bulmaz. Kurulumun varsayılanı şifreli dosya deposu olarak kalır.

## Kayıt ve politika

Dağıtım `SecretHelperOptions` verir: Core'a ait olmayan, sürümlü bir depo `id` değeri, mutlak yol olarak `executable` ve
`cwd`, sabit ve sır içermeyen `args`, `timeoutMs`, `maxOutputBytes` ve bir `authorize` uygulama portu. Kayıt bu
değerleri sabitler. Ayarlar yalnız `secrets.store` değerini tutar; komut, argüman, ortam değişkeni veya yardımcı
seçeneği veremez. Proje ayarı kurulumun deposunu başka yere yönlendiremez. Geç kayıt reddedilir.

Sahibi olan uygulama `authorize({ backend, name })` çağrısını güncel doğrulanmış kimliğe, kapsama ve politikaya bağlar ve
mevcut tipli politika kararını döndürür. Yoklama dahil her okuma, yardımcı başlamadan önce `effect: allow` almalıdır.
Ret, require-approval, fırlatılan hata veya eksik karar `SECRET_HELPER_DENIED` olur. Bu adaptörün onay yüzeyi yoktur ve
bekleyen kararı hiçbir zaman izin saymaz. Politika ve denetim bağlamından uygulama sorumludur. Kayıt tek başına yetki vermez
ve politika kuralı eklemez. Seçim ayrıca mevcut yönetilen `secret` / `switch` işlemini ve denetimini kullanır.

Yardımcının kodunu ve bağımlılıklarını işçilerin yazamadığı yerlere kurun; yürütülebilir dosya, argümanlar ve çalışma
klasörü kimlik bilgisi içermemelidir. Yardımcı boş bir ortam alır: HOME, API anahtarları, token'lar, PATH ve yükleyici
ayarları aktarılmaz. Mutlak bir yürütülebilir yol kullanın ve gereken dosyalar için sır içermeyen açık konumlar verin.
Yardımcı kendi kimlik bilgilerini güvenilir dış kaynağından alır; deckent ona hiçbir zaman sır geçirmez.
Bu, güvenilir bir ana makine adaptörüdür; güvenilmeyen bir işçi ya da genel kabuk yürütme yüzeyi değildir.
Çalışma ağacının ayrı olması, yardımcının dosya sistemi ve ağ erişimini sınırlamaz ve aynı OS kullanıcısının güvenilir
yardımcı kodunu değiştirmesine karşı korumaz. Bu sınırları kurulumun sahipliği sağlamalıdır.

## Protokol v1 ve sınırlar

deckent yürütülebilir dosyayı kayıtlı argüman dizisiyle, kabuk olmadan doğrudan başlatır. stdin'e `NAME` ve ardından LF yazıp
stdin'i kapatır. stdout yanıtı tek bir UTF-8 sır değeridir; sonunda tek bir LF veya CRLF olabilir. Boş çıktı, adın bulunmadığı
anlamına gelir. Bulunmayan ad için hiçbir zaman ortama veya başka bir depoya bakılmaz. Birden çok satır, NUL baytı, geçersiz
UTF-8 ve SecretStore'un 64 KiB bayt sınırını aşan değer `SECRET_VALUE_INVALID` olur. Değerin içindeki boşluklar korunur.
Değer önbelleği yoktur: her okuma kaynağın güncel halini görür.

`timeoutMs`, Node zamanlayıcı aralığında pozitif bir güvenli tam sayıdır; yetkilendirmeyi, süreç başlatmayı ve boruların
tamamlanmasını kapsar. `maxOutputBytes`, en çok 65.538 olan pozitif bir tam sayıdır (portun 65.536 baytı ve CRLF); stdout ve
stderr birlikte sayılır. stderr yorumlanmadan atılır. Yardımcı çıktısı, komut yolu, ham istisna veya nedeni adaptörün
hatalarında, günlüklerinde, denetiminde ya da sağlık görünümünde yer almaz. Yetkilendirilmiş değerler yalnız port üzerinden
döner; ayarlardaki sırların köken kaydı ve yüzey maskelemesi geçerlidir.

Kayıtlı fabrika, bütün depo örnekleri genelinde aynı anda tek okumaya izin verir ve eşzamanlı okumaları `SECRET_STORE_BUSY` ile
reddeder; kuyruğu yoktur. Linux ve macOS'ta her çağrı ayrı bir süreç grubu alır. Tamamlanma, süre aşımı ve ret, boruları açık
tutan alt süreçler dahil bu grubu sonlandırır ve yerel boruları yok eder. Yeniden deneme yoktur. Grubundan bilerek kaçan
yardımcı, bu güvenilir adaptör sözleşmesinin dışındadır. Süresi dolduktan sonra biten yetkilendirme çağrısı alt süreç
başlatamaz. SecretStore v1'de çağıranın iptal sinyali yoktur; her okumayı süre sınırı bağlar. JavaScript dizgilerinin ve dış
yardımcının belleğinin sıfırlanması garanti edilmez.

## Tipli sonuçlar ve seçim sınırları

| Kod | Anlamı |
|---|---|
| `SECRET_HELPER_INVALID` | Kayıtlı komut tanımı veya sınırları geçersiz |
| `SECRET_HELPER_DENIED` | İzin veren bir yetki kararı yok |
| `SECRET_HELPER_TIMEOUT` | Okuma süresi doldu |
| `SECRET_HELPER_OUTPUT_LIMIT` | Toplam çıktı kayıtlı bayt sınırını aştı |
| `SECRET_HELPER_FAILED` | Başlatma/boru hatası, sıfır dışı çıkış veya sinyal |
| `SECRET_VALUE_INVALID` | Yanıt biçimi veya UTF-8 geçersiz |
| `SECRET_STORE_UNAVAILABLE` | Desteklenmeyen veya uyuşmayan ana makine platformu |

Yardımcı salt okunurdur ve dış adları listeleyemez. `set` / `delete` `SECRET_STORE_READ_ONLY`, `listNames`
`SECRET_STORE_UNSUPPORTED` döndürür. Sağlık incelemesi yardımcıyı çalıştırmaz ve kullanılabilirliği kanıtlanmamış
(`unavailable`) bildirir; bir değerin alınabildiğini yalnız yetkilendirilmiş okuma kanıtlar. Genel doctor komutu bu görünümü
istemeden önce ayarlardaki referansları olağan çözücüyle yükleyebilir.

Mevcut depo değiştirme, kayıtlı girdileri salt okunur bir yardımcıya taşıyamaz ve ayarlarda sır referansı bulunan bir ortam
deposu için dış adların var olduğunu kanıtlayamaz. Bu seçimler reddedilmeye devam eder. Yardımcı, boş bir kaynaktan
seçilebilir; sıralaması olmayan depo için açık onay gerekir. Sağlayıcı referanslarını eklemeden önce anahtarları dışarıda
hazırlayın. Taşıma veya dış ad keşfi ayrı bir sözleşme ister ve burada yoktur. Native Windows, süreç oluşturulmadan önce
reddedilir; Windows'ta WSL2 kullanılır. Yerel testler macOS, barındırılan CI, sağlayıcı yardımcısı, servis/MCP eklenti
başlangıcı veya canlı kabul için kanıt değildir.
