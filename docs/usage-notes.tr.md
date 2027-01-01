# Kullanım notları

[English](usage-notes.md) · [Bilinen sınırlar](known-limits.tr.md)

Günlük kullanımda karşılaşabileceğiniz durumlar için kısa yanıtlar. Bunlar kusur değildir; deckent burada tasarlandığı gibi çalışır.

## Güvenlik ve sırlar

- **Genel klasörün yeri.** `DECKENT_GLOBAL_HOME` klasörünü proje dışında tutun; proje içini gösterirse projenin MCP sunucuları
  başlamaz.
- **Büyük klasörlerde sır taraması.** Büyük klasörlerde `execution.secretGate.timeoutMs` değerini yükseltin.
- **Parça parça yapay zekâ izinleri.** Yapay zekâya bir iznin yalnız bir parçasını verdiyseniz orada yine sorar. Yalnız öneri
  iznini geri almak için `deckent policy upgrade --template current --scope <id> --rollback --only ai-proposals` çalıştırın;
  `--only` olmadan en yeni ek, yani yapay zekânın yürütme izni kalkar.
- **Yalnız kişinin yapabildiği değişiklikler.** Sırlar, korunan ayarlar, izin genişletmek, kapalı kipi açmak ve MCP sunucusuna
  güvenmek etkileşimli terminalde kişi ister. Betikler ve yapay zekâ reddedilir, istek sıraya alınamaz.
- **Denetim sırasında değişen dosyalar.** Bağlama noktaları ve yollar işlemden önce denetlenir, sonra izlenmez; deckent çalışırken
  proje klasörlerini değiştirmeyin. Kabuk koruması tek tırnak içindeki `$DECKENT_HOME/x` gibi metni de reddeder.

## Veri, yedek ve anahtar deposu

- **Yükseltilen defteri eski deckent açamaz.** Geri dönmek, yükseltmeden önceki yedeği geri yüklemektir. Günlük takvim hemen önce
  yeni yedek alır; alamazsa yükseltme yalnız kurtarma klasöründe son 24 saatten doğrulanmış bir set varsa sürer, yoksa durur. Her
  durumda durmasını istiyorsanız `before-upgrade` seçin.
- **Depo taşındıktan ya da yükseltme beklerken.** Ardından ChatGPT'ye yeniden giriş yapın. Defter yükseltmesi beklerken sınırlı
  sayıda anahtar kararı kaydedilebilir; yer açmak için servisi başlatın.
- **Sır başvuruları.** Sır başvuruları (`$DECK:`) yalnız kurulum ayarında çalışır.
- **Aynı defteri kullanan süreçler tek yerel veritabanını paylaşır.** `ATTEMPT_STORE_BUSY` yazmanın reddedildiğini söyler: aynı
  komutu yineleyin ya da `storage.sqlite.busyTimeoutMs` değerini yükseltin. `ATTEMPT_STORE_OUTCOME_UNKNOWN` yazmanın gerçekleşmiş
  olabileceğini söyler: önce kaydı denetleyin ve ilk komut kimliğini koruyun.

## Modeller, abonelikler ve harcama

- **USD bütçesini okumak.** Abonelikler ve yerel modeller bütçeden düşmez; Codex ve Cursor işçileri maliyet göstermez. Kayıtlı
  harcama faturanızdan farklı olabilir. OpenRouter kredi sınırını ve "Prevent overrides" ayarını kendiniz denetleyin.
- **Kendi model sunucunuz.** Başka makinedeki model sunucusu ayrıca HTTPS ve katalogda fiyat satırı ister.
- **Süresi dolan ChatGPT tarayıcı girişi.** Giriş bir süre kullanılamayabilir.
- **Giriş klasörleri.** deckent'in durum klasörü dışındaki giriş yalnız tek model çağrılarına yarar; sohbet ve işçiler için
  `--config-dir` olmadan yeniden giriş yapın, sonra aynı modeli yine o seçenek olmadan yeniden bağlayın.
- **Bekleyen etkinleştirmeler.** Etkinleştirme beklerken ayar değişirse yeni isteği onaylayın.
- **Denetim işaretleri.** "Doğrulandı" son kayıtlı denetimdir. Doctor yalnız kayıtlı Codex sürümünü biliyorsa önce
  `codex --version` ile bakın.
- **Proje MCP sunucuları.** Projenin `.deckent/mcp.json` dosyası yalnız birkaç temel ortam değişkenini okur.

## İş, onay ve teslim

- **Teslim ne zaman reddedilir.** Çoğu zaman `main` olan açık dal hedef olamaz. Hedef ilerlemişse, yama eskiyse ya da Git
  klasörüne başka hesaplar yazabiliyorsa teslim reddedilir; dalınız sizin yerinize yeniden tabanlanmaz.
- **Planlama izni.** Politika, planlama modeli için kişiye `model-invocation/inspect-content` iznini reddederse sohbet önerileri
  de `/do` da reddedilir; bu izin gerekir.
- **Teslimden kalan dosyalar.** `.deckent-*.aside` adlı dosyalar kalabilir; gerekmeyenleri silin.
- **İşçinin içinde.** `git restore` gibi Git dizinine yazan komutlar çalışmaz.

## ERP ve işlemler

- **Eski işlemi geri alma ya da doğrulama.** Hedef adresi değiştiyse ya da kayıtta servis bağı yoksa telafi reddedilir. Kimlik
  alanları olmayan eski kayıtlar ve 16 MiB'ı aşan kanıt masaüstünde doğrulanamaz.

## Platformlar ve kurulum

- **Değişiklik ne zaman geçerli olur.** Servis ortam değişkenlerini ve kimliğini yalnız başlarken okur: değişkeni değiştirince
  yeniden başlatın: deckent'in kendi başlattığı servis için `deckent runtime restart`, değilse kendi yöneticisi (örneğin systemd);
  açık terminaller ve MCP istemcileri yeniden açılana dek eski sürümde kalır.
- **Anahtar deposunu seçmek.** Kurulum anahtarları ortamdan okuyorsa depoyu `deckent secret store` ile seçin.

## Hafıza, ajanlar ve kurtarma

- **Hafıza ve kurtarma.** Kendiliğinden hafıza yalnız `small` işlerden öğrenir. Aday toplamak için tek üretici yeter; onları
  kendiliğinden doğrulamak, metni alan ikinci bir üreticinin bağlı modelini ister. Değilse `deckent memory review` kullanın.
  Kendiliğinden kurtarma size ait kesin politika kuralı ister. Elle yazılmış kalıcı onayların başlangıç zamanı görünmez.
- **Ajan karneleri.** Kurulum, imza anahtarı dosyasını yazıp kaydını yapamadan kesilirse dosya kalır ve kullanılmaz: deckent kime ait
  olduğunu kanıtlayamadığı için yalnız bildirir. Onay beklerken ayarlar değişirse yeni istek gerekir. Kurulum sürerken servisi
  başlatmayın; o anda değişen bir ayarla başlayabilir.
- **BeUser yürüyüşleri** Docker'lı Linux ister. Yürüyüş, işlemin yetkili ya da güvenli olduğunu doğrulayamaz, hazırlayamadığı
  dalları bilinmiyor diye bildirir, meşru bir yinelemeye "takıldı" diyebilir ve tahmini belirteçler yüzünden erken durabilir.
  Mühürlü BeUser kurulumu yedeği, geri yüklemeyi ve defter yükseltmesini reddeder. Sonucu kusur saymadan önce kanıtına bakın.

## Arayüz

- **Zil ve düzenleyici.** Zil, odak bildirimi ister (tmux'ta `focus-events`). Ctrl+G ile düzenleyici açıkken kart gösterilmez.
