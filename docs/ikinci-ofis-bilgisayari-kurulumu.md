# İkinci ofis bilgisayarı kurulumu

- **Tarih:** 29 Aralık 2026 Salı için hazırlandı (yazım: 27 Aralık 2026).
- **Durum:** Kod ve betikler Mac'te test edildi. Okuma ve portaldan yönetim ikinci bilgisayarda çalışıyor (29 Aralık 2026). İkinci tarayıcı şifresi henüz yayında değil: 6b ve 7, onu tanıyan portal yayınlanınca yapılır.
- **Amaç:** İki ofis bilgisayarı sürekli birlikte çalışır. İkinci bilgisayarda (8 GB bellek) **belge okuma önce gelir**. Virüs tarayıcısı kurulur ama **kapalı** durur; ilk bilgisayar bozulursa elle açılır.
- **Kullanım:** Bu bilgisayar günlük internet bilgisayarı değildir. Açık bir internet tarayıcısı tek başına belleğin çoğunu doldurabilir ve okumayı yavaşlatır. Kurulum bitince internet tarayıcısını ve diğer programları kapalı tutun.
- **Adlar:** ilk bilgisayar `okul-pc-runner-1`, ikinci bilgisayar `okul-pc-runner-2`.

> Şifreleri bilgisayar kendisi üretir; siz yalnız Cloudflare'e girersiniz. Şifreyi yapay zekâya, sohbete, ekran görüntüsüne veya depoya yazmayın. `.secret` dosyalarını yapay zekâya açtırmayın.

## Hangi adım neyi bekler?

| Adım | Önce gereken |
| --- | --- |
| 1. Donanım kontrolü | Hiçbir şey |
| 2–5. Programlar, okuma motoru, kurulum, okuma ölçümü | Hiçbir şey; betikler `production` dalında. Şifre gerekmez |
| 6a. Okumayı bağlama | Yeni **aktarıcının** (`goc-okuma`) yayında olması |
| 6b. Tarayıcı şifresi, 7. Yedek tarayıcı | İkinci tarayıcı şifresini (`SCANNER_SECRET_2`) tanıyan **portalın** yayında olması. O zamana kadar ikisi de **atlanır** |
| 8. Yeniden başlatma denemesi | 6a veya 6b |
| Yetkili ekranında iki bilgisayarı ayrı görmek | Yeni **portalın** yayında olması |

Yayın sırası: önce aktarıcı, sonra portal. Yeni aktarıcı bugünkü portal ve ilk bilgisayarın bugünkü programıyla çalışır. İlk bilgisayarda hiçbir şey değiştirmek gerekmez.

Aktarıcı yayını (sahip, ayrı onayla, repo klasöründe):

```bash
npx wrangler deploy --config workers/office-ocr/wrangler.jsonc
```

Yayın anında ilk bilgisayarın bağlantısı birkaç saniye kopar ve kendiliğinden döner. O anda okunan sayfa yeniden denenir. Sakin bir saat seçin. Sonra yetkili ekranında bir uydurma sayfa okutup ilk bilgisayarın çalıştığını görün; çalışmıyorsa Salı kurulumuna geçmeden eski sürüme dönün: `npx wrangler rollback --config workers/office-ocr/wrangler.jsonc`.

## Yanınızda olsun

- Bilgisayarda sürekli kullanılacak Windows hesabı (yönetici yetkisi program kurulumunda gerekir)
- Cloudflare girişiniz (6. adım)

## Her isteğin başına konacak kurallar

Aşağıdaki isteklerin her biri bu metinle başlar. İlk istekte bir kez yapıştırmanız yeter; ajan yeni sohbet açarsa yeniden yapıştırın.

```text
Bu Windows bilgisayarı ofisin ikinci bilgisayarı olacak. Kurallar:
- .secret ile biten hiçbir dosyayı açma, okuma, yazdırma veya kopyalama. Şifre isteme; şifre adımlarını ben elle yaparım.
- wrangler komutu çalıştırma. git commit, git push yapma. Dosya silme.
- Öğrenci belgesi açma. Yalnız betiklerin ürettiği uydurma sayfalar kullanılır.
- Repodaki betikleri değiştirme. Bir adım hata verirse dur, kendi çözümünü uydurma; hatanın tamamını yaz.
- Komutları normal (yönetici olmayan) PowerShell'de, repo klasöründe çalıştır. Betik engellenirse yalnız o pencere için:
  Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
- Sonunda istenen sonuçları tek blok halinde ver. Kullanıcı adı, bilgisayar adı, IP adresi yazma.
```

## 1. Donanım kontrolü

```text
Hiçbir şeyi değiştirmeden şunları oku ve tablo olarak yaz: Windows sürümü ve 64 bit olup olmadığı, işlemci adı ve çekirdek sayısı, toplam ve şu an boş bellek, C: diskinde boş yer, prizde uyku ve hazırda bekletme süreleri, python / git / node / clamscan kurulu mu ve sürümleri, belleği en çok kullanan 5 program.
```

**Bana gönderin:** tablo.
**Devam şartı:** 64 bit Windows, en az 8 GB bellek, en az 10 GB boş disk.
**Geri alma:** gerekmez.

## 2. Programlar ve repo

```text
Şu programlardan eksik olanları kur; kurmadan önce her birinin resmî kaynağını ve sürümünü bana gösterip onay al: 64 bit Python 3.12 (python PATH'te olmalı), Git, Node.js LTS, ClamAV for Windows (C:\Program Files\ClamAV), Microsoft Visual C++ Redistributable x64.
Sonra repoyu indir ve kur:
  git clone --branch production https://github.com/kagandms/uluslarasiofis.git C:\topkapi\uluslarasiofis
  cd C:\topkapi\uluslarasiofis
  npm.cmd ci
Prizde uyku ve hazırda bekletmeyi kapat:
  powercfg /change standby-timeout-ac 0
  powercfg /change hibernate-timeout-ac 0
Yeni bir PowerShell aç ve kontrol et: python --version, git --version, node --version, "C:\Program Files\ClamAV\clamscan.exe" --version, git log --oneline -1.
```

**Bana gönderin:** beş kontrol satırı.
**Geri alma:** programlar Windows "Yüklü uygulamalar"dan kaldırılır; repo klasörü silinir.

## 3. Okuma motoru ve öz test

```text
Çalıştır: powershell -ExecutionPolicy Bypass -File .\scripts\scanner\setup-ocr.ps1
-Enable seçeneğini KULLANMA; o seçenek ayrı bir deneme içindir ve belleği iki kat harcar.
Test geçmezse ekrandaki çıktının tamamını ve ocr-selftest.log dosyasının son 30 satırını ver.
```

**Bana gönderin:** `SONUC` satırı dahil bütün çıktı.
**Devam şartı:** `SONUC: HAZIR`. Çıkmazsa [Okuma olmazsa](#okuma-olmazsa) bölümüne geçin.
**Geri alma:** `%USERPROFILE%\.uluslarasiofis-scanner` içindeki `ocr-venv` ve `ocr-models` klasörleri silinir.

## 4. Bilgisayarın adı ve otomatik başlatma

```text
Çalıştır: .\scripts\scanner\setup-office-pc.ps1 -RunnerId okul-pc-runner-2
Sonra: Get-ScheduledTask TopkapiScanner,TopkapiOfisKontrol | Format-Table TaskName,State
ve Test-Path "$env:USERPROFILE\.uluslarasiofis-scanner\scanner-off"
[DIKKAT] satırlarını düzeltme, yalnız bana bildir.
```

Betik tarayıcıyı **kapalı** kurar. `scanner-off` işaret dosyası durdukça oturum açılışı, 5 dakikalık kontrol görevi ve ofis paneli tarayıcıyı başlatmaz. Şifre dosyaları için `yok` yazması bu aşamada doğrudur.

**Bana gönderin:** bütün çıktı. `scanner-off` için `True` beklenir.
**Geri alma:** `.\scripts\scanner\setup-office-pc.ps1 -Remove` (yalnız iki görevi kaldırır).

## 5. Okuma ölçümü

Bu adım şifre ve portal gerektirmez. **6. adımdan önce** yapın; okuma programı açıkken bellek ölçümü yanlış çıkar. Virüs taraması burada ölçülmez; o kısım 7. adımdadır.

```text
run-scanner.bat dosyasını ÇALIŞTIRMA; tarayıcı şifresi olmadan durur ve tuş bekler.
Bütün pencereleri kapat ve ölçümü çalıştır; bitene kadar bilgisayarı kullanma:
  & "$env:USERPROFILE\.uluslarasiofis-scanner\ocr-venv\Scripts\python.exe" scripts\scanner\measure_office_pc.py
Ölçümü bir kez daha tekrarla.
```

Tabloda B sütunu `-` olur ve `B olculmedi` notu (`signature_stale` veya `engine_unavailable`) çıkar. Bu aşamada ikisi de doğrudur.

**Bana gönderin:** iki tablo, notlar ve `ONERI` satırları.

**Devam şartı (iki ölçümde de):**

| Ölçüm | Karar |
| --- | --- |
| Hatalı sayfa var veya sayfa ortancası 20 saniyeden uzun | Bu bilgisayar okumaz; [Okuma olmazsa](#okuma-olmazsa) |
| `En dusuk bos RAM` 1,5 GB altında | Okumayı açmadan önce bana yazın. **Tablodan bakın:** B ölçülmediğinde `ONERI` satırı bu sınırı denetlemez |
| Hata yok, 20 saniye veya kısa, en az 1,5 GB boş | 6. adıma geçin |

## 6. Şifreler ve okumayı bağlama (yeni aktarıcı yayında olmalı)

Bu bilgisayar kendi şifrelerini kendi üretir. İlk bilgisayardan dosya taşınmaz ve oradaki şifreler **değişmez**. Şifre ekranda görünmez; siz yalnız Cloudflare girişini yaparsınız. Bu adımda yapay zekâ komut çalıştırmaz.

### 6a. Yalnız okuma (tarayıcı şifresi canlıya çıkana kadar)

**Siz, elle:** Repo klasöründe normal PowerShell açın. Önce yalnız giriş yapın ve `Successfully logged in` yazmasını bekleyin:

```powershell
npx.cmd wrangler login
```

Sonra bu satırları birlikte yapıştırın:

```powershell
$dir = "$env:USERPROFILE\.uluslarasiofis-scanner"
$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
$s = [Convert]::ToBase64String($b).TrimEnd('=').Replace('+','-').Replace('/','_')
Set-Content -Path "$dir\ocr-link.secret" -Value $s -NoNewline -Encoding ascii; Remove-Variable s, b
cmd /c "npx wrangler secret put OFFICE_OCR_SECRET_2 --config workers/office-ocr/wrangler.jsonc < `"$dir\ocr-link.secret`""
```

`Success! Uploaded secret OFFICE_OCR_SECRET_2` yazarsa çıkış yapın: `npx.cmd wrangler logout`. Hata yazarsa aynı satırları yeniden yapıştırın.

Sonra [Bağlantıyı kontrol](#bağlantıyı-kontrol) bölümüne geçin ve 7. adımı atlayın.

### 6b. İki şifre tek adımda (yeni portal canlıda olunca)

**Siz, elle:** Portal yayını sürerken çalıştırmayın. Repo klasöründe normal PowerShell açın:

```powershell
git pull --ff-only
powershell -ExecutionPolicy Bypass -File .\scripts\scanner\setup-office-secrets.ps1
```

`[TAMAM] Tarayici sifresi olusturuldu ve gonderildi.` beklenir.

- 6a yapıldıysa okuma şifresine dokunmaz, yalnız tarayıcı şifresini ekler.
- Yarıda kalırsa aynı komutu yeniden çalıştırın; tamamlanan şifre değişmez.
- Şifre dosyası ancak Cloudflare şifreyi kabul edince oluşur.
- `Wrangler kurulu degil` derse önce `npm.cmd ci` çalıştırın.
- Portala yeni şifre eklenmesi, aynı kodla yeni bir Worker sürümü açar. Bir sonraki yayında bu sürümün görünmesi beklenir.

Sonra tarayıcı şifresini belge almadan deneyin:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\scanner\setup-office-pc.ps1 -Scanner Off
```

`Portala bildirildi: tarayici bilerek kapali.` çıkarsa şifre çalışıyordur. Çıkmazsa bir dakika sonra bir kez daha deneyin; yine çıkmazsa yeni portal canlıda değildir veya şifre eklenmemiştir.

En geç 2 dakika sonra, yetkili ekranı yenilenince kartta "Kurulu değil" yerine "Bilerek kapalı" ve **Başlat** görünür. "Virüs programı kurulu değil" yazarsa ClamAV eksiktir (2. adım).

### Bağlantıyı kontrol

Şifre eklenince aktarıcı yeniden başlayabilir; ilk bilgisayar birkaç saniye kopup kendiliğinden bağlanabilir. Okuma programı ikinci bilgisayarda en geç 5 dakikada kendiliğinden açılır.

```text
6 dakika bekle. Sonra %USERPROFILE%\.uluslarasiofis-scanner\ocr-link.log dosyasının son 10 satırını ver (bu dosyada yalnız saat ve durum kodu vardır).
Ofis panelini aç: pythonw .\scripts\office_panel\office_panel.pyw
Panel penceresinin ekran görüntüsünü al ve dosya yolunu yaz. Başka pencere görünmesin.
```

**Bana gönderin:** log satırları ve panelin ekran görüntüsü. `engine_ready` ve `link_connected` beklenir. `auth_rejected` görülürse aktarıcının yeni sürümü yayında değildir veya şifre eklenmemiştir.

**Birlikte deneme:** Yetkili ekranında içinde kişi bilgisi olmayan bir uydurma sayfayı iki ayrı sekmede aynı anda okutun. İki bilgisayarın `ocr-link.log` dosyasında da yeni bir `read_ok` satırı olmalı. Yeni portal yayındaysa Belge Güvenlik Taraması → Ayrıntılar'da ikisi de "Bağlı" görünmeli.

**Geri alma (yalnız ikinci bilgisayar):**

1. `ocr-link.secret` dosyasının adını `ocr-link.secret.kapali` yapın.
2. Görev Yöneticisi'nde önce `wscript.exe`, sonra `pythonw.exe` okuma programını sonlandırın veya bilgisayarı yeniden başlatın.
3. Kalıcı kapatacaksanız şifreyi de kaldırın: `npx.cmd wrangler secret delete OFFICE_OCR_SECRET_2 --config workers/office-ocr/wrangler.jsonc`. Erişim hemen kesilsin diye ardından aktarıcıyı yeniden yayınlayın (yukarıdaki yayın komutu). Şifre kaldırılmazsa yetkili ekranı 30 gün boyunca "okuma bağlantısı kesildi" der.

İlk bilgisayar bu adımların hiçbirinden etkilenmez.

## 7. Yedek tarayıcı: ölçüm ve deneme (yalnız 6b yapıldıysa)

6b yapılmadıysa bu adımı atlayın. Okuma bu adıma bağlı değildir.

**7.1 Birlikte ölçüm.** Yetkili ekranında ikinci bilgisayarın **belge okumasını** Kapat ile kapatın. Bu sırada okumayı ilk bilgisayar yapar; kapatmadan önce onun okumasının "Bağlı" olduğuna bakın.

```text
Virüs imzalarını indir (tarayıcı açılmaz, portala bağlanılmaz):
  .\scripts\scanner\run-scanner.bat --update
Sonra bütün pencereleri kapat ve ölçümü çalıştır; bitene kadar bilgisayarı kullanma:
  & "$env:USERPROFILE\.uluslarasiofis-scanner\ocr-venv\Scripts\python.exe" scripts\scanner\measure_office_pc.py
Ölçümü bir kez daha tekrarla.
```

Ölçüm uydurma sayfalar okur, ikinci bölümde aynı anda uydurma bir PDF'i sürekli virüs taramasından geçirir. Sonuç, tarayıcı kapalı ve açıkken sayfa başına saniyeyi, en düşük boş belleği ve virüs tarama programının en çok kullandığı belleği yazar.

Bitince yetkili ekranında belge okumayı Başlat ile açın.

**Bana gönderin:** iki tablo ve `ONERI` satırları.

**Bellek.** `clamscan` her belgede imza veritabanını baştan belleğe yükler. ClamAV bu veritabanı için 3 GiB ve üstü bellek önerir ([kaynak](https://docs.clamav.net/)); gerçek kullanımı tablodaki `Tarama, en cok RAM` satırı gösterir. `scanner-low-priority` dosyası taramayı yalnız işlemcide geri plana atar, belleği sınırlamaz. Bellek yetmezse Windows diske yazar, okuma yavaşlar ve 25 saniyede yanıt gelmeyen sayfa ilk bilgisayara da verilir.

**Varsayılan: yalnız okuma, tarayıcı kapalı.** Tarayıcı ancak iki ölçümde de aşağıdaki sınırların hepsi sağlanırsa açık bırakılır. Kararı siz verirsiniz:

| Ölçüm | Öneri |
| --- | --- |
| Okuma hatalı veya tarayıcı kapalıyken sayfa ortancası 20 saniyeden uzun | Bu bilgisayar yalnız tarar |
| Boş bellek herhangi bir anda 1,5 GB altına iniyor, tarayıcı açıkken okuma yavaşlıyor (%10'dan fazla) veya bir iş hata veriyor | Yalnız okur, tarayıcı kapalı kalır |
| En kötü anda en az 1,5 GB boş bellek var, okuma yavaşlamıyor, hata yok | İkisi birlikte açılabilir; tarayıcı düşük öncelikle çalışır |

**7.2 Açma ve kapama.** Yetkili ekranında ikinci bilgisayarın **belge taraması** için Başlat veya Kapat (yönetim şifresi sorulur). Tarayıcı açıkken sırada bekleyen gerçek belgeleri de alır; bu normaldir. Bir belgeyi aynı anda yalnız bir bilgisayar alır.

Açtıktan sonra kartta önce "Başlıyor", imzalar güncellenince "Hazır" beklenir. Bilgisayarın başındayken aynı iş `setup-office-pc.ps1 -Scanner On` ve `-Scanner Off` ile de yapılır; ikisi aynı işareti kullanır.

Tarayıcı açıkken bu klasörde `git pull` yapmayın: çalışan `run-scanner.bat` değişebilir. Önce taramayı kapatın.

Ölçüm iki işin birlikte iyi çalıştığını gösterdiyse ve siz böyle karar verdiyseniz tarayıcı açık kalabilir.

**Yalnız bu bilgisayarın tarayıcı erişimini kesme (siz, elle):** `npx.cmd wrangler secret delete SCANNER_SECRET_2 --env production`. İlk bilgisayar etkilenmez. Yeniden vermek için `scanner.secret` dosyasının adını değiştirip 6b'yi çalıştırın.

### İlk bilgisayar bozulursa

- **Aç:** yetkili ekranında belge taraması → Başlat
- **İlk bilgisayar dönünce kapat:** aynı yerde Kapat

Seçim yeniden başlatmada korunur. İmzalar kapalıyken güncellenmez; açınca önce güncellenir, ilk tarama birkaç dakika gecikebilir.

## 8. Yeniden başlatma denemesi

Bilgisayarı yeniden başlatın ve aynı Windows hesabıyla **oturum açın**. Programlar oturum açılmadan başlamaz; elektrik kesintisinden sonra da oturum açmak gerekir.

```text
Oturum açıldıktan 7 dakika sonra kontrol et:
  Get-ScheduledTask TopkapiScanner,TopkapiOfisKontrol | Get-ScheduledTaskInfo | Format-Table TaskName,LastRunTime,LastTaskResult
  Test-Path "$env:USERPROFILE\.uluslarasiofis-scanner\scanner-off"
  Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='python.exe' OR Name='pythonw.exe'" | Select-Object Name,CreationDate
ocr-link.log dosyasının son 5 satırını ver. Ofis panelini aç ve pencerenin ekran görüntüsünü al.
```

**Bana gönderin:** çıktılar ve ekran görüntüsü.
**Beklenen:** okuma kendiliğinden bağlı; tarayıcı kapalıysa panelde "Bilerek kapalı" ve `scanner.log` dosyasında yeni satır yok (7. adım atlandıysa bu dosya hiç olmayabilir). Yetkili ekranında tarayıcı, 7. adım atlandıysa "Kapalı" yazar ve uyarı vermez.

## İlk bilgisayarda paneli yenileme (isteğe bağlı)

İkinci bilgisayarın çalışması buna bağlı **değildir**. Yalnız panelin yeni görünümü için yapılır; ikinci bilgisayar bittikten sonra, sakin bir anda.

İlk bilgisayarda tarayıcı ile okuma programı **iki ayrı klasörden ve farklı eski sürümlerden** çalışır. Yalnız ofis panelinin bulunduğu klasör yenilenir. Tarayıcının klasörüne dokunulmaz; eski tarayıcı yeni portalla aynı biçimde çalışmaya devam eder.

**Önce yalnız bakma:**

```text
Bu ilk ofis bilgisayarı. Hiçbir şeyi değiştirme, setup-office-pc.ps1 betiğini ÇALIŞTIRMA, .secret dosyalarını açma. Şunları bul:
- TopkapiScanner ve TopkapiOfisBekcisi görevlerinin çalıştırdığı komutlar:
  Get-ScheduledTask TopkapiScanner,TopkapiOfisBekcisi | ForEach-Object { $_.TaskName; $_.Actions | Format-List Execute,Arguments,WorkingDirectory }
- %USERPROFILE%\.uluslarasiofis-scanner\TopkapiScanner.vbs dosyasının hangi repo klasörünü kullandığı.
- Çalışan runner.py, ocr_link.py ve office_panel.pyw programlarının hangi klasörden açıldığı; masaüstündeki panel kısayolunun hedefi.
- Bulduğun her repo klasöründe: git status --short ve git log --oneline -1
Üç satırlık tablo yaz: tarayıcı, okuma, panel → klasör ve sürüm. Kullanıcı adını <KULLANICI> diye yaz.
```

**Bana gönderin:** tablo. Hangi klasörün yenileneceğini ben yazmadan devam etmeyin.

**Sonra yenileme** (`<PANEL_KLASORU>` yerine size yazdığım klasörü koyun):

```text
Yalnız <PANEL_KLASORU> klasöründe çalış. Tarayıcı bu klasörden çalışıyorsa dur ve bana yaz.
  git status --short   (çıktı boş değilse dur ve bana yaz)
  git log --oneline -1   (geri dönüş için bu satırı bana ver)
  git fetch origin production
  git checkout --detach origin/production
Ofis panelini kapatıp aynı klasörden yeniden aç: pythonw .\scripts\office_panel\office_panel.pyw
Hiçbir programı yeniden başlatma. Panelin ekran görüntüsünü al; 6 dakika sonra panelde üç işin de çalıştığını kontrol et.
```

Okuma programının dosyaları bu yenilemede değişmez; çalışan okuma ve yazdırma etkilenmez.
**Geri alma:** aynı klasörde `git checkout --detach <not edilen sürüm>` ve paneli yeniden açmak.

Panel ile tarayıcı aynı klasördeyse ayrı bir plan gerekir: `run-scanner.bat` çalışırken değiştirilmemelidir. O durumda ilk bilgisayarda bir şey yapmayın.

## Okuma olmazsa

- **Paket veya DLL hatası:** Visual C++ x64 kurulu mu bakın, bilgisayarı yeniden başlatın, 3. adımı bir kez tekrarlayın.
- **Öz test yine geçmiyor veya sayfa 20 saniyeden uzun:** Bu bilgisayar yalnız tarar. 6a'yı atlayın. Yeni portal canlıya çıkınca 6b'yi yapın, `ocr-link.secret` dosyasının adını `ocr-link.secret.kapali` yapın ve `-Scanner On` ile tarayıcıyı açık bırakın.
- **Bellek yetmiyor:** Tarayıcı kapalı kalsın (`-Scanner Off`). Tarayıcı ve diğer programlar kapalıyken de okuma sırasında boş bellek 1,5 GB altındaysa sonucu bana yazın; karar vermeden bu bilgisayarda okumayı da açmayın.
- **Taramanın okumaya yol vermesi:** İkinci bilgisayarda tarayıcı düşük işlemci önceliğiyle çalışır. Bu yalnız işlemciyi paylaştırır, belleği azaltmaz.

## Yetkili ekranı neyi nasıl söyler?

- **Bilerek kapalı:** Tarayıcı `-Scanner Off` ile kapatıldı ve portala bildirildi. Uyarı yoktur.
- **Durdu:** Bilgisayar bildirim yapmadan 2 dakikadır susuyor. Uyarı vardır.
- **Bağlantı kesildi:** Okuma bağlantısı 2 dakikadan uzun süredir yok. Tarayıcı bilerek kapalı olsa da uyarı verilir.
- Eski deneme bilgisayarları yalnız çalışırken görünür ve uyarı vermez.
