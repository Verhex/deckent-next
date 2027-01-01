# Upgrade notes before beta.2.2 — archive

Moved from the public [upgrade notes](../../../docs/upgrade-notes.md) on 2027-01-01. It covers going back from beta.2.2 to
beta.2.1, from beta.2.1 to beta.2 and from beta.2 to beta.1.2. English first, Turkish second.

## Going back from older betas

- **Rolling back to beta.2.1 after beta.2.2 wrote records (version limit).** beta.2.2 writes three record shapes that beta.2.1's strict
  schemas refuse, each under its own version: a native worker's dispatch record version 3 (its launcher pid and start time, 246a), a
  failed worker tool call's `tool.result.reason` in the sealed worker events (worker event version 5), and the `folders` a `write_file`
  created, in the audit edit summary (audit event version 2). Each is written only when that field is present; every other record keeps
  its beta.2.1 version and bytes, and beta.2.2 reads both. The edit effect's `folders` input is stored only as a digest and does not
  matter. Records written by pre-release beta.2.2 builds before these versions (disposable walk installs only) are not readable. Read from the beta.2.1 code (1.0.0-beta.2.1, 90497be09), not from running it:
  `deckent audit list`, `verify` and `show` stop with `AUDIT_INTEGRITY` at the first such audit record (new audit records still append);
  loading a version-3 dispatch record, and the dispatch inventory page that holds one, stop with `DISPATCH_CORRUPT`; a worker's transcript
  and model line read its sealed events as invalid. *Workaround:* none in beta.2.1; rolling back needs the ledger and artifact backup taken
  before the switch, and restoring it drops what beta.2.2 recorded since.
- **Before switching from beta.2.1 to beta.2, withdraw reusable package allowances while on beta.2.1.**
  From each affected project with the approved work target and profile selected, run these commands with
  the affected scope and task kind. Complete the withdrawal card and repeat for each allowance.

  ```sh
  deckent config get toolchains.packageAllowances --json
  deckent coding template --withdraw-dependencies --kind <kind> --scope <id>
  deckent config get toolchains.packageAllowances --json
  ```

  The last withdrawal removes `toolchains.packageAllowances` from the managed project setting. Verify that the
  setting is absent before switching binaries. For an exact retry of withdrawal, pass the same UUID with
  `--command-id <uuid>`. If a setting remains or the original target or profile cannot be selected, keep beta.2.1
  while resolving the cleanup. beta.2 refuses the new setting on load. After cleanup, the open Run and
  historical evidence remain, and beta.2 refuses execution of the package-bearing Attempt.
- **Before rolling back from beta.2 to beta.1.2, remove the paid-usage key while still on beta.2.** In each project where you set it, run:

  ```sh
  deckent config unset models.headless.paidExtraUsage --scope <id>
  ```

  If you set it globally, also run `deckent config unset models.headless.paidExtraUsage --global --scope <id>`.
  Use your installed scope id and complete any required approval before switching. `unset` removes the key from that
  authored layer; setting it to its default (`"continue"`) leaves the key present. beta.1.2 rejects the key and does not run
  until it is removed from every config layer that supplies it. This rollback step is needed even though the ledger remains
  v75 and the runtime protocol remains v31.
- **If you later roll back from beta.2.1 to beta.2, stop every beta.2.1 process first** (terminals, MCP servers and the runtime
  service). New-format records stay readable, and cancel/revoke, detach and unregister still work. On new-format records beta.2 refuses these: attaching a new project, registering again, restoring a cancelled attachment, granting or withdrawing only a model-use permission, `--relocate`, and a full uninstall in an attached folder. Return to beta.2.1 for them. Shared beta.2.1 backups cannot be restored on beta.2; an older
  shared backup is also refused if the current registration is v3. An uninstall begun on beta.2.1 with its last step pending
  keeps its hold. A crash between the registration and identity writes can leave the installation unusable on beta.2 until
  beta.2.1 returns; a half-reconciled attached folder refuses with `PROJECT_ATTACHMENT_DENIED`. Re-running
  `deckent init policy --scope <id> --apply` in an attached folder whose first publication completed with a valid
  shared-registration configuration is refused with `INSTALLATION_PUBLICATION_CONFLICT` (exit 78) on beta.2 and on beta.2.1 alike;
  an interrupted publication can report another error. The attached folder's route is `deckent terminal attach`; applying the
  attachment can also be refused on a target whose disk number was repaired, even where its preview succeeds.
  Going further back to beta.1.2 makes every invocation recorded
  with plan-usage v2 fail on read with `MODEL_INVOCATION_CORRUPT`, whole audit pages with the new subjects fail with
  `AUDIT_INTEGRITY`, and worker transcripts containing `cli.observation` fail as a whole. Never prune the new audit records.
- **Before rolling back to alpha.55** (moved from the policy guide), revoke narrowed model, spend and operation MCP group rules on the newer version: the old
  reader can evaluate them, but its group editor may report a conflict.

## Daha eski betalardan geri dönüş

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
- **İleride beta.2.1’den beta.2’ye dönerseniz önce beta.2.1’in tüm süreçlerini durdurun** (terminaller, MCP sunucuları ve runtime
  servisi). Yeni biçimli kayıtlar okunur; cancel/revoke, detach ve unregister çalışır. Yeni biçimli kayıtlarda beta.2 şunları reddeder: yeni proje bağlamak, yeniden kaydetmek, iptal edilmiş bağlantıyı geri yüklemek, model kullanım izni vermek ya da yalnız onu geri çekmek, `--relocate` ve bağlı klasörde tam kaldırma. Bunlar için beta.2.1’e dönün. beta.2.1’in ortak yedekleri beta.2’de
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
- **alpha.55'e dönmeden önce** (politika kılavuzundan taşındı) daraltılmış model, harcama ve işlem MCP grup kurallarını yeni sürümde geri alın: eski okuyucu
  bunları değerlendirebilir ama grup düzenleyicisi çatışma gösterebilir.
