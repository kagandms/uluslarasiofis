# Hızlı tarama (clamd)

- **Tarih ve durum:** 2026-12-29. Yerelde test edildi. Yayınlanmadı, Windows'ta denenmedi.
- **Amaç:** `clamscan` her belgede imzaları baştan yükler. `clamd` onları bellekte tutar (yaklaşık 1 GB). Yalnız açıkça açılan bilgisayarda çalışır; varsayılan `clamscan` kalır.

## Güvenlik kuralı

`clamd` yalnız "temiz" diyebilir, o da kuşkusuzsa. Başka her durumda aynı belge bir kez `clamscan` ile taranır ve kararı o verir.

| Durum | Sonuç |
| --- | --- |
| Yok, açılmadı, bilinmeyen ayar veya açılışta uyarı | `clamscan`; üç denemeden sonra bir sonraki imza güncellemesine kadar yeniden denenmez |
| Çöktü, 45 saniyede yanıt yok, eksik veya tanınmayan yanıt, taramada uyarı | Süreç sonlandırılır, belge `clamscan`'e gider; `clamd` sonraki işten önce yeniden açılır |
| Bellekteki imza veya sürüm disktekinden farklı | `clamscan`; `clamd` yeni imzayla açılır |
| Porttaki program bizim başlattığımız `clamd` değil | Belge gönderilmez, `clamscan` |
| `clamd` buldu, `clamscan` da buldu | `clamscan` kararı ve kodu |
| `clamd` buldu, `clamscan` "temiz" dedi | Temiz sayılmaz: `scan_error` |

- Politika iki motor için tek listededir (`POLICY`, `scripts/scanner/scanner_engine.py`). `clamd.conf` her açılışta programca yazılır.
- `clamd` 127.0.0.1'de, rastgele portta, tarayıcının alt süreci olarak çalışır; servis ve yönetici yetkisi gerekmez. Belge gönderilmeden önce Windows'a o bağlantının karşı ucundaki süreç sorulur. Bu yüzden `clamdscan` değil, doğrudan `INSTREAM` kullanılır.
- `SHUTDOWN`, `RELOAD` ve `STATS` kapalıdır. Aynı bilgisayardaki başka bir program yine de meşgul edebilir veya bir dosyayı taratabilir; belge içeriği göremez ve sonucu değiştiremez.
- İmzalar yalnız `freshclam` sonrası, tarama yokken yenilenir: eski süreç kapanır, sonra yenisi açılır. Bellek ikiye katlanmaz.
- Portaldaki Kapat süreç ağacını kapatır. Tarayıcı çökerse Windows `clamd`'yi de sonlandırır (iş nesnesi).

## İş sorma sıklığı

`clamd` hazırken hafta içi 08.00–18.00 arasında boşta 3 saniyede bir sorulur; başka zamanlarda ve başka bilgisayarlarda 10 saniye kalır. Hafta içi günlük üst sınırlar:

| Kaynak | İstek |
| --- | --- |
| Hızlı bilgisayar: iş sorma 12.000 + 5.040, sağlık 1.440 | 18.480 (bugün 10.080) |
| Yedek tarayıcı açıksa | 10.080 |
| Yazdırma: iş sorma 17.280, sağlık 4.320 | 21.600 |
| Okuma ve yönetim aktarıcısı | yaklaşık 1.000 |
| **Toplam** | **yaklaşık 51.000** (sınır 100.000 varsayımıyla) |

Personel ve öğrenci istekleri buna eklenir.

## Karşılaştırma

`scripts/scanner/compare_engines.py` iki motoru aynı uydurma dosyalarla dener. Portala bağlanmaz, açık tarayıcıyı durdurmaz, geçici klasör ve port kullanır. Bir karar, kod veya kural bile farklıysa `SONUC: UYGUN DEGIL` yazar. `--eicar` zararsız test virüsünü de ekler: Windows Defender büyük olasılıkla uyarı verir ve dosyayı siler; o satır bu yüzden farklı çıkabilir.

## Açma ve geri alma

Önce karşılaştırma `SONUC: UYGUN` demelidir. Portalda belge taraması **Kapat**, sonra o bilgisayarda:

```powershell
New-Item -ItemType File -Force "$env:USERPROFILE\.uluslarasiofis-scanner\scanner-clamd"
```

Sonra **Başlat**. `scanner.log` içinde `clamd_ready` beklenir. Geri almak için yine **Kapat**, aşağıdaki satır ve **Başlat**:

```powershell
Remove-Item "$env:USERPROFILE\.uluslarasiofis-scanner\scanner-clamd"
```

8 GB bellekli yedek bilgisayarda açılmaz.

## Bilinen sınır (iki motorda da aynı)

Arşivdeki tek bir dosya 11 MB'tan büyükse ClamAV yalnız ilk bölümünü tarar ve uyarı vermez. Toplam 100 MB, 1.000 dosya ve 16 kat sınırları ise belgeyi durdurur. Portal arşiv kabul etmediği için bu davranış değiştirilmedi.
