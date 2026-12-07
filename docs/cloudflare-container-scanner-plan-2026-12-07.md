# Belge güvenlik taramasını Cloudflare Containers'a taşıma planı

- **Tarih:** 2026-12-07
- **Kapsam:** ClamAV tarayıcısını ofis bilgisayarından (`scripts/scanner/runner.py`, `macbook-runner-1`) Cloudflare Containers'a taşımak. D1 iş kuyruğu, kiralama (lease), içerik bağlama ve sonuç kaydı (`src/server/routes/scanner-routes.js`, `src/server/repositories/d1/scanner-repository.js`) değişmez.
- **Kaynak:** Repo kodu (`production` tabanlı `claude/y-kleme-taramasi-yavas-f35764` worktree'si) ve Cloudflare Containers dokümanları ([limitler](https://developers.cloudflare.com/containers/platform-details/limits/), [fiyat](https://developers.cloudflare.com/containers/pricing/), [Container sınıfı](https://developers.cloudflare.com/containers/reference/container-class/)).
- **Doğrulama durumu:** Ertelendi (2026-12-07): sahip bunun yerine tarayıcıyı daha güçlü ofis PC'sine taşıdı. Taslak. Hiçbir adım uygulanmadı ve test edilmedi. Bu plan tarihsel kayıt niteliğindedir; uygulamadan önce Cloudflare limit ve fiyatları yeniden kontrol edilmelidir.

## 1. Sorun

- Yeniden yüklenen belgeler, ofis bilgisayarındaki tarayıcı onları alana kadar `scan_status='pending'` durumunda bekliyor. Bilgisayar uyursa, kapanırsa ya da program durursa tarama da duruyor.
- Bilgisayardaki tarayıcı her dosya için `clamscan` çalıştırıyor. Bu da her taramada imza veritabanını baştan yüklemek demek (dosya başına 15–40 sn).
- 2026-12-07 tarihindeki gözlem: tarayıcı "hazır" görünüyordu ama kuyruktaki 1 iş 07:28'den 09:54'e kadar alınmadı. Kök nedeni ayrıca incelenecek (bkz. §7). Bu plan o arızayı tek başına çözmez.

## 2. Hedef mimari (en az değişiklik)

Mevcut Python tarayıcısı ve HTTPS protokolü olduğu gibi kalır, yalnızca çalıştığı yer değişir.

```
Öğrenci yükler → finalize (D1'de document_scan_jobs satırı oluşur)
        │
        ├─ ctx.waitUntil(SCANNER_CONTAINER.wake())   ← yeni
        └─ cron */5 → reconcile + kuyrukta iş varsa wake()   ← yeni
                    │
        ScannerContainer (Durable Object + Container, tek örnek "scanner-1")
          - clamd (veritabanı bellekte) + runner.py (claim → content → result)
          - Worker'ın kendi /api/scanner/* uçlarını mevcut Bearer secret ve lease ile çağırır
          - Kuyruk boşalınca sleepAfter süresi dolar ve container uyur
```

Bu yaklaşımın nedenleri:

- Kiralama ve CAS kuralları, ETag/SHA-256 doğrulaması, 3 deneme sınırı ve "temiz sonuçla başvuruyu incelemeye geçirme" mantığı aynen korunur. Güvenlik incelemesinden geçmiş kod değişmez.
- PC tarayıcısı ve container aynı anda güvenle çalışabilir, çünkü işler kiralama ile tek runner'a verilir. Geçiş dönemi böylece risksiz olur.

## 3. İş kalemleri

### A. Container imajı (`scanner-container/` dizini, yeni)

1. Dockerfile: Debian slim, `clamav-daemon`, `clamav-freshclam`, Python 3 ve `scripts/scanner/requirements.txt`.
2. İmza veritabanı imaj build'i sırasında eklenir. Açılışta yalnızca `freshclam` ile güncellenir (küçük günlük farklar). Böylece ClamAV CDN'den her uyanışta tam veritabanı indirilmez ve hız sınırına takılınmaz.
3. `clamd` yerel Unix soketinde çalışır, TCP portu dışarı açılmaz. Bugünkü `clamscan` bayrakları `clamd.conf` dosyasına birebir taşınır: `MaxFileSize 11M`, `MaxScanSize 100M`, `MaxFiles 1000`, `MaxRecursion 16`, `MaxScanTime 0`, `AlertExceedsMax yes`, `AlertEncrypted yes`, `AlertBrokenExecutables/AlertBrokenMedia yes`, `ScanPDF yes`, `ScanImage yes`, `OfficialDatabaseOnly yes`, `DisableCache yes`, `BytecodeTimeout 60000` ve diğer normalize limitleri.
4. Container içinde küçük bir HTTP sunucusu çalışır. `GET /health` ve `POST /wake` uçlarını sunar; `/wake`, runner döngüsünü başlatır ya da zaten çalışıyorsa hiçbir şey yapmaz.

### B. Tarayıcı kodu (`scripts/scanner/`)

1. `scanner_engine.py`: `SCANNER_ENGINE=clamd` modu eklenir (`clamdscan --fdpass --no-summary` veya soket üzerinden `INSTREAM`). Fail-closed sınıflandırma korunur: yalnızca açık "OK" sonucu `clean` sayılır, diğer her durum `failed`/`unsafe` olur. `clamdscan` çıktı biçimi `clamscan`'den farklı olduğu için `classify_scan` fonksiyonuna ayrı testler yazılır.
2. `read_engine_health`, clamd'nin `VERSION` yanıtından motor ve imza sürümünü okur. İmza 24 saatten eskiyse heartbeat zaten `ready` kabul etmiyor, bu kural korunur.
3. Mevcut `clamscan` modu PC yedeği için kalır.

### C. Worker (`src/server/`)

1. `ScannerContainer` sınıfı (`@cloudflare/containers` paketindeki `Container` sınıfından türetilir): `defaultPort`, `sleepAfter` (öneri `5m`) ve `envVars` ile `SCANNER_ORIGIN`, `SCANNER_RUNNER_ID=cf-container-1` ve secret aktarılır.
2. Uyandırma noktaları: finalize işleminin başarılı olduğu iki yol (`documentRepository` ve `resubmissionUploadRepository` çağıranları), staff "öne al" uç noktası ve `*/5` cron (kuyrukta iş varsa).
3. Uyanık tutma: runner'ın dışarıya yaptığı istekler `sleepAfter` sayacını sıfırlamayabilir. Bu yüzden Durable Object alarmı, D1'de `queued`/`leased` iş olduğu sürece 60 saniyede bir `/health` çağırır; iş kalmayınca alarm durur. **PoC'de doğrulanacak.**
4. Secret: container için ayrı bir runner secret'ı üretilir. PC secret'ı ayrı kalır, böylece biri iptal edildiğinde diğeri etkilenmez. Bu, `requireScanner` fonksiyonunda birden fazla secret hash'i kabul etmeyi gerektirir. Bunun yerine tek secret ile devam edilip edilmeyeceğine sahip karar verecek (§6).

### D. Yapılandırma ve yayın (ortak dosyalar, tek sahip)

1. `wrangler.jsonc`: `containers` bloğu (instance type, `max_instances: 1`), `durable_objects` binding'i, DO sınıfı için `migrations` girdisi.
2. `package.json`: `@cloudflare/containers` bağımlılığı.
3. GitHub Actions "Production release (manual)": `wrangler deploy` imajı da build edeceği için runner'da Docker gerekir. Artifact/SHA bağlama kuralları imaj digest'ini de kapsayacak şekilde güncellenmeli.
4. AGENTS.md'ye göre bu değişiklik `wrangler.jsonc` ve scanner dosyalarına dokunduğu için **tam yol** izlenir: preflight, kanıtların incelenmesi, sonra publish. Fast path kullanılmaz.

## 4. Boyut ve maliyet (tahmini, fiyat sayfasından doğrulanmalı)

- clamd tam veritabanıyla yaklaşık 1,2–1,6 GiB bellek kullanır, veritabanı yenilenirken bu iki katına çıkabilir. Bu yüzden `basic` (1 GiB) yetmez; `standard-1` (½ vCPU, 4 GiB, 8 GB disk) öneriliyor.
- Faturalama: bellek ve disk açık kalınan süre üzerinden, CPU yalnızca kullanım üzerinden ödenir. Workers Paid planında her ay 25 GiB-saat bellek, 375 vCPU-dakika ve 200 GB-saat disk dahil.
- 2026-12-07 itibarıyla kullanılan birim fiyatlar ([kaynak](https://developers.cloudflare.com/containers/platform/pricing/)): bellek $0,0000025/GiB-sn, CPU $0,000020/vCPU-sn, disk $0,00000007/GB-sn. Buna göre `standard-1` açık kaldığı her saat için yaklaşık $0,036 bellek ve $0,002 disk ücreti öder.

| Mod | Varsayım | Açık kalma (saat/ay) | Tahmini ek maliyet/ay |
|---|---|---|---|
| A. Talep gelince uyanır (`sleepAfter 5m`) | Günde ~20 uyanış, her biri ~8 dk | ~80 | **≈ $3–4** (bellek ~$2,7 + CPU ~$0,6 + disk ~$0,1) |
| B. İş günleri 08:00–18:00 sıcak, diğer saatler A gibi | 22 iş günü × 10 sa + ~10 sa | ~230 | **≈ $9** (bellek ~$8 + disk ~$0,4 + CPU ~$0,6) |
| (Karşılaştırma) 7/24 açık | — | 730 | ≈ $28 |
| **C. Talep gelince uyanır, `sleepAfter 1m`, bellek PoC'de ölçülüp mümkünse 2 GiB özel instance** | Günde ~20–40 uyanış, her biri ~2,5 dk | ~25–50 | **≈ $0–1** (çoğu, plana dahil kotalar içinde kalır) |

**Önerilen mod: C (sahip 2026-12-07'de en ucuz seçeneği istedi).**

- Plana dahil kotalar şöyle karşılanır: 25 GiB-saat bellek, 2 GiB'lık instance için 12,5 saat, 4 GiB'lık instance için 6,25 saat açık kalma demektir. C modunda kota aşımı çok küçük kalır. 375 vCPU-dakikalık CPU kotasını en çok container açılışlarında veritabanının yüklenmesi tüketir (açılış başına ~30–60 vCPU-sn); aşım olursa ayda birkaç sent tutar.
- Ödün: 1 dakikadan uzun süre belge gelmezse sonraki ilk belge 20–60 sn bekler. Bu süre bugün PC'de *her* belge için ölçülen 23–84 sn'den kötü değil; açılıştan sonraki belgeler ise birkaç saniyede taranır.
- 2 GiB'lık instance ancak clamd'nin tam resmi veritabanıyla ölçülen bellek kullanımı (eşzamanlı veritabanı yenileme kapalıyken, `ConcurrentDatabaseReload no`) güvenli bir payla 2 GiB'ın altında kalırsa kullanılır. Kalmazsa `standard-1` (4 GiB) seçilir; C modunda bu da ≈ $1 civarında kalır.
- 1 günlük izleme sırasında Cloudflare panelindeki Containers kullanım değerleri (GiB-saat, vCPU-dakika) not edilmeli ve bu tahminle karşılaştırılmalı.
- Workers'ın kendi içinde ClamAV çalıştırmak tamamen bedava olurdu ama mümkün değil: Workers'ın 128 MB bellek sınırı veritabanına yetmiyor. Antivirüssüz yalnızca dosya türü kontrolü yapmak ise güvenlik seviyesini düşürür, bu yüzden önerilmiyor.

- Bu tutarlar mevcut $5 Workers Paid ücretine eklenir.
- Kullanıcı deneyimi farkı: A modunda 5 dakikadan uzun süre iş gelmezse, sonraki ilk belge container açılışı ve veritabanı yüklemesi için **20–60 sn fazladan** bekler. B modunda mesai içinde her belge birkaç saniyede taranır.
- Karşılaştırma için bugünkü PC'deki tarama süresi: 2026-12-06/07 tarihli işlerde belge başına 23–84 sn ölçüldü, çünkü `clamscan` her dosyada veritabanını baştan yüklüyor.

## 5. Test ve kabul ölçütleri

- Mevcut `test/scanner/*.py` ve `npm test` geçmeli. `clamd` modu için yeni `classify_scan` testleri eklenmeli: temiz, EICAR, şifreli PDF, bozuk medya, boyut aşımı ve zaman aşımı.
- `test/scanner/native-acceptance.py` container imajına karşı çalıştırılmalı (EICAR → `unsafe`, şifreli PDF → `unsafe`/`policy_blocked`, temiz PDF/JPEG → `clean`).
- Kabul ölçütleri:
  - Container sıcakken: öğrencinin yüklemesinden `clean` durumuna en fazla 30 sn.
  - Container soğukken: en fazla 2 dk.
  - PC kapalıyken uçtan uca yeniden yükleme akışı çalışmalı.
  - İki runner aynı anda açıkken aynı iş iki kez sonuçlandırılmamalı.
- Yayından önce `npm test`, `npm run build:production` ve `npm run deploy:dry-run:production` çalıştırılmalı.

## 6. Kararlar

Sahip tarafından 2026-12-07'de verilen kararlar:

1. **PC tarayıcısı:** Container yayına alındıktan sonra **1 gün** boyunca tarama yalnızca Cloudflare'den izlenecek. Bu süre boyunca okul PC runner'ı kurulu ama durdurulmuş kalır; sorun çıkarsa hemen yeniden başlatılır. PC'nin ne olacağına bu günün sonunda karar verilecek. (Yorum: PC açık kalırsa işlerin bir kısmını o alacağı için container ayrıca gözlemlenemez; bu yüzden izleme günü PC durduruluyor.)
2. **Secret:** Tek secret kullanılacak, yani `requireScanner` fonksiyonunda değişiklik yok. Sonuç olarak PC kalıcı olarak kapatıldığında secret yenilenmeli ve yeni değer container'a da verilmeli.
3. **CI:** GitHub Actions'ta Docker ile imaj build etmek onaylandı.

Hâlâ açık:

4. **Sıcak tutma modu:** C önerildi (§4). Sahibin onayı bekleniyor.
5. **Containers'ın durumu:** Uygulamaya başlarken ürünün güncel durumu (beta/GA) ve limitleri tekrar kontrol edilecek.

## 7. Bundan bağımsız acil iş

**Teşhis (2026-12-07, production D1 üzerinde salt-okunur sorgu, sahip onayıyla):**

- Takılan iş, `resubmission_required` durumundaki bir başvurunun 409 KB'lık PDF'iydi. 06:38 UTC'de oluşturuldu. `okul-pc-runner-1` işi 3 kez aldı ama hiçbirinde sonuç göndermedi; 5 dakikalık kiralama her seferinde doldu. İş yaklaşık 22 dakika sonra `failed / lease_expired` olarak kapandı ve dosya `scan_status='failed'` durumuna geçti.
- Kuyruk mekanizması doğru çalıştı. Tarayıcı aynı sırada başka işleri yaklaşık 10 sn içinde aldı. `lease_expired` sonucu kayıtlarda ilk kez görülüyor; önceki hatalar `scan_error` (2026-12-01'de toplu) ve `policy_blocked`.
- Kök neden PC tarafında: runner bu dosyada ya çöktü/takıldı ya da sonuç gönderimi reddedildi. Doğrulamak için okul PC'sindeki runner günlüğünde 06:38–07:01 UTC aralığına bakılmalı.
- Yapılacak: personel panelindeki "Belge Güvenlik Taraması" bölümünden bu işi yeniden kuyruğa almak (`lease_expired` yeniden denenebilir bir hata kodu). Aynı dosya tekrar takılırsa öğrenciden belgeyi yeniden yüklemesi istenmeli.

Container'a geçildiğinde de aynı claim ve kiralama mantığı kullanılacak. Bu yüzden container runner'ının günlükleri izlenebilir olmalı (Workers Logs veya container stdout).
