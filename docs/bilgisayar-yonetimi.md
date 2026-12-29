# Ofis bilgisayarlarını yetkili ekranından yönetme

- **Tarih ve durum:** 2026-12-29. Yerelde test edildi. Yayınlanmadı, Windows'ta denenmedi.
- **Kapsam:** Belge tarama, belge okuma ve yazdırma için durum, **Başlat** ve **Kapat**. Güncelleme yalnız gösterilir, uzaktan yapılmaz.

## Nasıl çalışır

Yetkili ekranı → portal → aktarıcı `goc-okuma` (`/control`) → bilgisayardaki dinleyici (`scripts/office_panel/office_agent.py`).

- Dinleyicinin kendi bağlantısı vardır; tarama ve okuma kapalıyken de çalışır. Aktarıcıda okumadan ayrı bir nesnededir, okuma kuyruğuna dokunmaz. Var olan `ocr-link.secret` ile bağlanır.
- Yalnız sabit komutlar vardır: üç hizmet × başlat veya kapat. Portaldan yol, betik veya serbest komut gelemez.
- Komut saklanmaz. Bilgisayar bağlı değilse gönderilmez. 30 saniyeden eski, daha önceki bağlantıya ait veya tekrarlanan komut çalışmaz. Süre aktarıcının saatiyle ölçülür.
- Sonuç, süreç gerçekten durunca veya açılınca bildirilir. Yanıt gelmezse ekran "sonuç bilinmiyor" der.
- Dinleyici yalnız sabit durum kodu, sürüm, sayı ve zaman gönderir.
- `%USERPROFILE%\.uluslarasiofis-scanner` içindeki `scanner-off`, `reader-off` ve `printer-off` dosyaları "bilerek kapalı" demektir. Hizmet döngüleri ve 5 dakikalık `--ensure` bunlara uyar. `setup-office-pc.ps1 -Scanner On/Off` aynı `scanner-off` dosyasını kullanır.
- Açık bir hizmete **Başlat** bir şey yapmaz; arızalı olanı yeniden başlatır.

## Kim kullanır

`admin` başlatır ve kapatır, `reviewer` yalnız görür. Her basışta yönetim şifresi sorulur; bu, Çalışma Saatleri'ndeki şifredir ve giriş şifresi değildir. İkisi aynı deneme sınırını paylaşır: 15 dakikada 5 yanlış. Şifre yanlışsa komut gönderilmez; şifre kayda, günlüğe ve tarayıcıya yazılmaz. Kayıt (`audit_events`, `office_pc.*`) kişiyi değil, ortak hesabı ve saati gösterir.

Başlat'tan sonra bağlantı henüz yoksa kart okumada en çok 90 saniye "Bağlanıyor", taramada en çok 3 dakika "Başlıyor" yazar; sonra gerçek uyarı çıkar. Bu bilgi yalnız düğmeye basılan sayfadadır.

Son açık tarama veya okuma ikinci bir onay ister. Bir belge yazdırılırken yazdırma kapatılmaz.

## Yayın sırası

1. Aktarıcı (`workers/office-ocr`). Eski portal ve eski bilgisayar programları aynı biçimde çalışır; okuma birkaç saniye kopup yeniden bağlanır.
2. Lenovo ThinkPad'de `git pull --ff-only`, sonra:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\office_panel\setup-office-control.ps1
   ```

   Beklenen: `SONUC: BAGLANDI`. Betik tanımadığı bir düzen görürse hiçbir şeyi değiştirmeden durur.
3. Portal. Eski aktarıcıyla da açılır; o zaman düğme görünmez.
4. Gri Dell PC, kendi betiğiyle (aşağıda). `setup-office-control.ps1` orada bilerek durur.

Yeni veritabanı değişikliği, şifre veya Worker ayarı yoktur. ThinkPad'de tarama, tarama şifresi gelene kadar "Kurulu değil" görünür.

Geri alma (ThinkPad): aynı betik `-GeriAl` ile. Yalnız dinleyici kapanır; portaldan başlatılmış hizmetler çalışmayı sürdürür. Portaldan kapatılmış okuma varsa yeniden açılır; tarayıcının seçimi değişmez.

## Gri Dell PC

Tarama ve yazdırma orada elle kurulmuştur; tarama ayrı, okuma ile panel ayrı klasörden çalışır. `scripts/office_panel/setup-office-control-first-pc.ps1` yalnız bu düzeni tanır. Hiçbir hizmeti durdurmaz veya yeniden başlatmaz.

| Parça | Geçişten sonra |
| --- | --- |
| Panel, 5 dakikalık kontrol, okuma, dinleyici | Aynı klasör, `production` sürümü. Eski dal eski sürümde bekler. |
| Tarama | Aynı klasör, aynı sürüm. Yalnız başlatıcısının döngü satırı `scanner-off` dosyasına uyar. |
| Yazdırma | Aynı program. Yalnız başlatıcısının döngü satırı `printer-off` dosyasına uyar. |
| Görevler, kısayol, şifre dosyaları | Değişmez. |

Taramanın sürümü bilerek yükseltilmez: yönetim için gerekmez ve çalışan tarayıcının kodunu altından değiştirirdi.

Önce masaüstündeki ofis paneli penceresi kapatılır. Her blok normal PowerShell'e tek parça yapıştırılır.

**1. Denetim.** Betiği indirir ve yalnız kontrol eder. İndirme başarısızsa hiçbir betik çalışmaz. Beklenen: `SONUC: GECISE HAZIR`.

```powershell
$r = (Get-ScheduledTask TopkapiOfisBekcisi).Actions.Arguments -replace '^"?(.+?)\\scripts\\.*$', '$1'
$b = "$env:USERPROFILE\.uluslarasiofis-scanner\yonetim-gecisi.ps1"
git -C $r fetch origin "+refs/heads/production:refs/remotes/origin/production"
if ($LASTEXITCODE -eq 0) { cmd /c "git -C $r show origin/production:scripts/office_panel/setup-office-control-first-pc.ps1 > `"$b.yeni`"" }
if ($LASTEXITCODE -eq 0) {
    Move-Item -Force "$b.yeni" $b
    powershell -ExecutionPolicy Bypass -File $b -Denetle
} else { Write-Host '[HATA] Betik indirilemedi. Hicbir sey degistirilmedi.' -ForegroundColor Red }
```

**2. Geçiş.** Yalnız denetim `GECISE HAZIR` dediyse. Beklenen: `SONUC: BAGLANDI`.

```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.uluslarasiofis-scanner\yonetim-gecisi.ps1"
```

Yarıda kalırsa hizmetler çalışmaya devam eder ve aynı komut yeniden çalıştırılabilir. Sonraki güncellemeler de bu iki blokla yapılır.

**Geri alma.** Beklenen: `SONUC: GERI ALINDI`.

```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.uluslarasiofis-scanner\yonetim-gecisi.ps1" -GeriAl
```

Başlatıcılar ve klasör sürümü eski hâline döner, portaldan kapatılmış hizmetler 5 dakika içinde açılır. Yedekler `yonetim-yedek-<tarih>` klasöründe kalır.

## Kullanım tahmini (iki bilgisayar, günlük)

- Portal: basış başına bir istek. Ekran daha sık yenilenmez.
- D1: basış başına iki kayıt ve birkaç okuma; durum yenilemede en çok bir ek satır.
- Aktarıcı: canlılık yoklamaları dahil yaklaşık 500 istek (ücretsiz sınır 100.000). Durum yalnız değişince, en sık 2 dakikada bir gönderilir.

## Windows'ta denenecekler

Her hizmet için:

1. Kapat; Görev Yöneticisi'nde sürecin bittiğine bak.
2. 6 dakika bekle; kapalı kalmalı.
3. Bilgisayarı yeniden başlat; kapalı kalmalı.
4. Başlat; çalışmalı.

Ayrıca: dinleyiciyi sonlandır (10 saniyede dönmeli), ağı kes ("Ulaşılamıyor"), `-GeriAl`. Dell'de bir deneme baskısı.

## Testler

`node --test test/officeControl.test.js test/staffOfficePcControl.test.js test/officePcControls.test.js test/officeControlSetup.test.js test/officeControlFirstPc.test.js` ve `python -B -m unittest discover -s test/office_panel`. Gerçek dinleyiciyi yerel aktarıcıyla denemek için: `node test/simulations/office-control-client.mjs <python>`.
