# Tarama ve yazdırma servislerini yeni ofis PC'sine sıfırdan kurma rehberi

- **Tarih:** 2026-12-07
- **Kapsam:** ClamAV tarayıcısını (`okul-pc-runner-1`) ve Print Agent v7'yi (`office-runner-01`, `office-printer-01`) daha güçlü bir Windows PC'ye sıfırdan kurmak. `SCANNER_SECRET` ve `PRINTER_SECRET` yeni değerlerle değiştirilir. Eski PC'ye dokunulmaz; anahtarlar değiştiği anda eski PC'nin istekleri 401 alır ve tarama/yazdırma yapamaz hale gelir. Worker kodu, D1 ve R2 değişmez.
- **Kaynak:** `scripts/scanner/run-scanner.bat`, `scripts/scanner/scanner_config.py`, `src/server/routes/scanner-routes.js`, `src/server/routes/printerRoutes.js`, `scripts/print_agent/README.md`, `scripts/print_agent/run_production_agent.py`, `scripts/print_agent/windows/*`, `docs/manual-production-release.md` (anahtarların daha önce sahip tarafından elle `wrangler secret put --env production` ile ayarlandığı kayıt).
- **Doğrulama durumu:** 2026-12-07'de uygulandı. Anahtarlar yenilendi, tarama ve yazdırma `ready`, dikey ×1 ve yatay ×2 test baskısı sahip tarafından doğru bulundu. Yeniden başlatma testi (E3) 2026-12-07 13:13 TSİ'de geçti: iki servis oturum açılınca penceresiz başladı, heartbeat'ler `ready`. Kayıt dönemi bittiği için kısa kesinti sahip tarafından kabul edildi (2026-12-07).

## Roller

- **Yeni PC'deki Claude Code (Sonnet 5.5) oturumu:** Kurulum komutlarını çalıştırır (B ve C bölümleri; D bölümünü çalıştırmaz). Hem bu oturumda hem ana oturumda Remote Control açık olmalı.
- **Ana oturum (bu repo):** Adımları sırayla gönderir ve her adımdan sonra production D1'de heartbeat ve iş durumlarını salt-okunur sorgularla doğrular.
- **Ofisteki kişi (sahip):** Bunları yapar:
  - UAC ve izin onaylarını verir.
  - `wrangler login` ile Cloudflare'e giriş yapar.
  - D bölümündeki anahtar komutlarını kendisi çalıştırır.
  - Test baskısını kontrol eder.

  Claude anahtar değeri üretmez, görmez, girmez ve taşımaz. D bölümündeki komutlar değeri ekrana basmaz.

## Bilinen kısıtlar

- İki anahtar da `^[A-Za-z0-9_-]{43,128}$` biçiminde olmalı ve sonunda satır sonu olmamalı. Worker biçime uymayan bir değer görürse **tüm** tarama ya da yazdırma isteklerini 503 ile reddeder. Bu yüzden değer dosyaya `-NoNewline` ile yazılır ve Wrangler'a `cmd` yönlendirmesiyle (`<`) birebir verilir. PowerShell borusu (`|`) kullanılmaz, çünkü değerin sonuna satır sonu ekler.
- `wrangler secret put` aynı kodla yeni bir Worker sürümü oluşturur ve bu sürüm hemen etkin olur. Bu nedenle:
  - Komutlar çalışırken **Production release (manual)** iş akışı çalışmıyor olmalı.
  - Sonrasında `npx wrangler versions view` ile etkin sürüm not edilmeli.
  - Bir sonraki yayında etkin sürüm karşılaştırmasının bu yalnızca-anahtar sürümünü görmesi beklenir ve bu durum orkestratöre bildirilmeli.
- Print Agent yalnızca Windows'ta bir kullanıcı oturum açtıktan sonra çalışır.

## A. Hazırlık (kesinti yok)

1. Yeni PC'de uyku ve hazırda bekletme kapatılır: yönetici PowerShell'de `powercfg /change standby-timeout-ac 0` ve `powercfg /hibernate off`.
2. Kurulacaklar:
   - Python 3.12 (kurulumda "Add python.exe to PATH" işaretlenir)
   - Git
   - Node.js LTS
   - ClamAV for Windows (`C:\Program Files\ClamAV`)
3. Repo `production` dalından `C:\topkapi\uluslarasiofis` klasörüne klonlanır (GitHub girişini sahip yapar) ve içinde `npm ci` çalıştırılır. Bu klon yalnızca kullanım içindir: commit ve push yapılmaz.

## B. Tarayıcıyı kur (henüz başlatma)

1. Repo kökünde `python -m pip install -r scripts\scanner\requirements.txt` çalıştırılır.
2. `%USERPROFILE%\.uluslarasiofis-scanner\signatures` klasörü oluşturulur ve imzalar önceden indirilir:
   1. `freshclam.conf` dosyası `run-scanner.bat` içindeki 4 satırla aynı içerikte oluşturulur.
   2. `freshclam --config-file=...` çalıştırılır.
3. Otomatik başlatma görevi hazırlanır ama henüz etkinleştirilmez. Görev Zamanlayıcı'da şu ayarlarla kurulur:
   - Tetikleyici: oturum açılınca.
   - Çalışma dizini: repo kökü.
   - Komut: `cmd /c scripts\scanner\run-scanner.bat < NUL`. Bat dosyası çıkışta `pause` ile bekler; `< NUL` sayesinde bu bekleme hemen geçer ve görev yeniden başlatabilir. Bat dosyasına argüman verilmez, çünkü bat argümanları `runner.py`'ye de iletir ve `runner.py` URL kabul etmez.
   - Hata olursa 1 dakika sonra yeniden başlatma.

**Güncelleme (2026-12-07, sahip isteği):** Tarama penceresiz çalışsın diye görevin eylemi `wscript.exe "%USERPROFILE%\.uluslarasiofis-scanner\TopkapiScanner.vbs"` olarak değiştirildi. VBS, repo kökünde `run-scanner.bat` dosyasını gizli çalıştırır, çıktıyı `%USERPROFILE%\.uluslarasiofis-scanner\scanner.log` dosyasına ekler ve kapanırsa 30 sn sonra yeniden başlatır.

## C. Print Agent'ı kur (henüz başlatma)

1. Kyocera **TASKalfa MZ3501ci** için resmi **KX** sürücüsü kurulur ve ağ yazıcısı eklenir (IP `<YAZICI_IP>`, port 9100; sahip 2026-12-07'de bu yazıcıyı doğruladı, yeni PC'den port erişimi doğrulandı). `scripts/print_agent/README.md` TASKalfa 2554ci'den söz ettiği için bu modelde sayfa yönü, siyah-beyaz ve kopya davranışı E bölümünde yeniden doğrulanmalıdır. Windows kuyruk adı tam olarak `Uluslararası Ofis` olmalıdır (`run_production_agent.py` içinde bu ad sabit). Kuyruk varsayılanları değiştirilmez.
2. Kurulum klasörü `%USERPROFILE%\.topkapi-print-agent` oluşturulur ve repodaki `scripts\print_agent` buraya `scripts\print_agent` olarak kopyalanır. Ardından şu iki komut çalıştırılır:
   - `py -3 -m venv .venv`
   - `.\.venv\Scripts\python.exe -m pip install -r scripts\print_agent\requirements.txt`
3. Baskı yapmayan birim testleri çalıştırılır: `.\.venv\Scripts\python.exe -m unittest discover -s scripts\print_agent -p "test*.py"`.
4. `TopkapiPrintAgent.vbs.example` dosyası kullanıcı adı ve yol düzeltilerek hazırlanır. Henüz Startup klasörüne konmaz.

## D. Anahtarları yenile ve başlat (kısa kesinti; sahip çalıştırır)

Depo herkese açık olduğu için iç ağ adresi, bilgisayar adı ve kullanıcı adı bu belgeye yazılmaz.

**Anahtar adımından önceki canlı sürüm (2026-12-07, salt-okunur `wrangler deployments status`):** Worker sürümü `989f201a-9d30-416b-8099-5ae5fb42255d`, `release:95c03c2a795f22dc9ff0e90e32df764bc39310e3`. `wrangler secret put` ile oluşan yeni sürümler bu release notunu taşımaz; kod aynı kalır ve not bir sonraki yayında geri gelir. Orkestratör bir sonraki yayında bunu dikkate almalı.

Bu adımlar repo kökünde, **normal (yönetici olmayan) PowerShell'de**, Print Agent'ın çalışacağı Windows kullanıcısıyla yapılır. DPAPI anahtarı bu kullanıcıya ve bu makineye bağlanır. Önce `npx.cmd wrangler login` ile giriş yapılır. `.ps1` çalıştırmak engellenirse yalnızca o pencere için `Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned` kullanılır. İş bitince `npx.cmd wrangler logout` yapılır.

**D1. Tarayıcı anahtarı**

```powershell
$dir = "$env:USERPROFILE\.uluslarasiofis-scanner"
$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
$s = [Convert]::ToBase64String($b).TrimEnd('=').Replace('+','-').Replace('/','_')
Set-Content -Path "$dir\scanner.secret" -Value $s -NoNewline -Encoding ascii; Remove-Variable s, b
cmd /c "npx wrangler secret put SCANNER_SECRET --env production < `"$dir\scanner.secret`""
```

Hemen ardından B3'teki görev etkinleştirilir ve elle bir kez başlatılır. **Doğrulama (ana oturum):** `scanner_heartbeats` tablosunda `okul-pc-runner-1` satırı `ready` olmalı ve `seen_at` 2 dakikadan yeni olmalı.

**D2. Yazıcı anahtarı**

```powershell
$tmp = "$env:USERPROFILE\.topkapi-print-agent\printer.secret.tmp"
$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
$s = [Convert]::ToBase64String($b).TrimEnd('=').Replace('+','-').Replace('/','_')
Set-Content -Path $tmp -Value $s -NoNewline -Encoding ascii; Remove-Variable s, b
cmd /c "npx wrangler secret put PRINTER_SECRET --env production < `"$tmp`""
Get-Content -Raw $tmp | Set-Clipboard
Set-Location "$env:USERPROFILE\.topkapi-print-agent"; .\scripts\print_agent\windows\setup_production_secret.ps1
Set-Clipboard -Value ' '; Remove-Item $tmp
```

`setup_production_secret.ps1` panodaki değeri bulur, Worker'a heartbeat göndererek doğrular ve DPAPI ile saklar. Son satır panoyu temizler ve geçici dosyayı siler; bu silme, anahtarın diskte açık metin olarak kalmaması için prosedürün parçasıdır.

Ardından C4'te hazırlanan `.vbs` dosyası `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\` klasörüne konur ve çalıştırılır. **Doğrulama:** settings protocol 3 ile `ready` heartbeat gelmeli.

## E. Kabul

1. Personel panelinden 2026-12-07 06:38 UTC tarihli `lease_expired` tarama işi yeniden kuyruğa alınır; `clean` sonucunun geldiği görülür.
2. **Fiziksel test (sahip):** portal üzerinden `docs/print-agent-orientation-v7/a4-portrait.pdf` ve `a4-landscape.pdf` birer kopya basılır. Gerçek öğrenci belgesi kullanılmaz. Sayfa yönü ve kopya sayısı kontrol edilir.
3. PC yeniden başlatılır, oturum açılır ve iki servisin kendiliğinden geldiği doğrulanır (`verify_reboot_status.py` ve heartbeat'ler).

## Geri alma

Yeni anahtarlar yeni PC'de çalışmazsa eski anahtarlar geri getirilemez, çünkü eski değerler hiçbir yere kaydedilmedi. Bu yüzden geri alma, D bölümünü yeniden çalıştırmaktır: yeni bir değer üretilir, Worker'a ve yeni PC'ye yeniden verilir. Eski PC'ye dönülmez.

## Sonrası

- Eski PC 401 alarak boşuna istek göndermeye devam eder. Bu zararsızdır ama kayıtlarda gürültü yaratır; eski PC kapatıldığında biter. Eski PC'deki kurulumların kaldırılması ayrıca sahip onayına bağlıdır.
- Ayrı iş: tarayıcının clamd moduna geçirilmesi (`docs/cloudflare-container-scanner-plan-2026-12-07.md` §3B). Bu değişiklik belge başına süreyi 23–84 sn'den birkaç saniyeye indirir.
