# Proje genel değerlendirmesi ve yapılacaklar

- **Tarih:** 2026-12-08
- **Kapsam:** Tüm depo (sunucu, öğrenci portalı, yetkili paneli, ofis PC betikleri, testler, dokümanlar). Yeni eksik evrak, 4 adımlı form ve toplu yükleme işleri de dahil.
- **Kaynak:** Gemini 4 Neon (High) ajanının salt-okunur incelemesi (`claude/ee-backend` dalı, `production` `ce10e24` + eksik evrak arka ucu). Bulgular orkestratör (Claude Opus 5.5) tarafından önceliklendirildi. "Doğrulandı" yazan maddelere orkestratör kodda kendisi baktı. Diğerleri ajanın dosya:satır kanıtına dayanır ve uygulamadan önce tekrar kontrol edilmelidir.
- **Doğrulama durumu:** Değerlendirme. Bu listedeki hiçbir madde (aşağıda "düzeltildi" yazanlar hariç) uygulanmadı.

## Acil

| # | Konu | Neden önemli | Durum |
| --- | --- | --- | --- |
| 1 | **GöçNet numara kontrolü 2026'ya sabit** (`src/staff/gocnet-transfer.js:10`: `/^2026-\d{2}-\d{7}$/`). Tebligat aramasında varsayılan yıl da `'2026'` (`src/server/routes/tebligatRoutes.js:66`). | 1 Ocak 2027'den itibaren 2027 numaralı başvurular GöçNet aktarımında geçersiz sayılır. Küçük bir iş ama **yılbaşından önce canlıya çıkmalı.** Bu düzeltme eksik evrak işinden bağımsızdır ve ayrı, küçük bir canlı düzeltme olarak yayınlanabilir. | Düzeltildi ve canlıda (2026-12-09, `production` `9ffadf2`): 2026 ile İstanbul saatine göre içinde bulunulan yıl arası kabul; Tebliğ yıl listesi otomatik. |
| 2 | Yeni eksik evrak: fiziksel dosya kapatmada tablo koruması yoktu. | Kod migration'dan önce yayınlanırsa fiziksel dosya kapatma işlemi çöker. | Doğrulandı, bu dalda düzeltildi (`physical-receipt-repository.js` tablo koruması + test) |
| 3 | Yeni eksik evrak: öğrenciye gösterilen son tarih, Göç tarihi ile karışabiliyordu. | Öğrenci iki farklı tarih görebilirdi. | Orkestratör kontrolünde geçersiz çıktı: öğrenci kutusu yalnızca kaydın son tarihini gösteriyor, eski Göç kutusu bu durumda gizleniyor; eşzamanlı "teslim alındı" sonrası yanıt boş kayıtla güvenle dönüyor. Değişiklik yapılmadı. |
| 4 | `apps_script.txt` içinde `API_KEY` yoksa kullanılan sabit yedek şifre var. Dosya Git'te izleniyor. | Ayar silinirse herkes bilinen şifreyle Apps Script'e erişebilir. Yedek değer kaldırılmalı, Apps Script'te anahtarın tanımlı olduğu kontrol edilmeli. Değer depoda göründüğü için değiştirilmesi de önerilir. | Doğrulandı, yapılmadı |
| 5 | `POST /api/staff/admin/backup` aynı-köken (`requireSameOrigin`) kontrolü yapmıyor (`src/server/worker.js:376`). | Yetkili çerezi `SameSite=Strict` olduğu için gerçek risk düşük. Yine de diğer yazma uçlarıyla aynı kural uygulanmalı. Rol kısıtı ise tek ortak hesap kullanıldığı sürece fark yaratmaz. | Doğrulandı, yapılmadı |
| 6 | Yetkili girişinde hız sınırının cihaz başlığına güvenmesi; olmayan kullanıcı adlarında da ağır şifre hesabı (`staffRoutes.js:30-98`). | Seri isteklerle Worker CPU'su tüketilebilir. | Ajan bulgusu |
| 7 | Tamamlanan başvuru yeniden açılınca eski öğrenci oturumlarının canlanması; inceleme uçlarının yumuşak silinmiş başvuruları süzmemesi (`applicationReviewRepository.js:78-103`, `staffReviewRoutes.js`). | Çıkış yapılmış oturumlar geri gelebilir; silinmiş kayda işlem yapılabilir. | Ajan bulgusu |

## Önemli (bu ay)

8. **Zamanlanmış görevler:** Bir adım hata verirse aynı döngüdeki yedek ve temizlik adımları da çalışmıyor. Bildirim gönderici günde bir kez çalışıyor (`worker.js:430-466`).
9. **Gece D1 yedeği:** Tüm tabloları belleğe alıyor, eski yedekleri silmiyor (`d1BackupService.js`). Veri büyüdükçe bellek sınırına takılabilir.
10. **Ofis PC:**
    - Print Agent logu sınırsız büyüyor.
    - Yeniden başlatma kontrol betiği tarayıcı için yanlış dosya adı arıyor (`daemon.py` yerine `runner.py`).
    - Tarayıcı anahtarı düz metin dosyada duruyor.
    - Bilgisayar kapandığında kimseye uyarı gitmiyor.
11. **Yazdırma:** Her dosya R2'den iki kez okunuyor (`printerRoutes.js:119-147`).
12. **D1 okuma maliyeti:**
    - Liste sayacı önbelleğe alınmıyor.
    - YÖKSİS eşleştirmesi belleğe alınıp JavaScript'te sayfalanıyor.
    - `upper(trim(student_number))` kullanımı indeksleri devre dışı bırakıyor.
13. **Öğrenci yüklemeleri:** Dosyanın gerçek biçimi (ilk baytları) kontrol edilmiyor. Silinemeyen reddedilmiş dosyalar R2'de yetim kalabiliyor.
14. **Topi sohbet kaydı:** Öğrencinin yazdığı pasaport ve telefon bilgisi maskelenmeden saklanıyor (KVKK). Maskeleme ve saklama süresi gerekli.
15. **Saat dilimi:** Bazı tarih filtreleri İstanbul saati yerine UTC kullanıyor. Gece 00:00–03:00 arasındaki kayıtlar bir önceki güne düşüyor.
16. **Test boşlukları:** Telegram webhook, kalıcı silme ucu, zamanlanmış yedek dalı. `printUi.test.js` artık kullanılmayan bir fonksiyonu test ediyor.
17. **Öğrenci ekranı hataları:**
    - Oturum süresi dolunca kayıt bandı boş görünüyor.
    - Fiziksel makbuz sorgusunda gereksiz bir zorunlu alan var.
    - Oturumlu takip ekranında ret gerekçesi görünmüyor.

## İyileştirme (fırsat buldukça)

18. 2.000–3.800 satırlık dosyaları modüllere bölmek: `yknManager.js`, `applicationsManager.js`, `chatbotRoutes.js`, `applicationWizard.js`.
19. Doküman sapmaları: `docs/README.md` durum satırları, Print Agent kılavuzu, gizli değişken listesi.
20. Eski paketler ve ölü kod: kökteki `print-agent-windows-v*.zip` dosyaları, `test-homepage/`, ölü kod blokları. Silme işlemi ancak sahip onaylarsa yapılır.
21. Kişi bazlı yetkili hesapları: Şu an tek ortak hesap var. Bu yüzden eksik evrak geçmişinde de "kim gönderdi" sorusunun cevabı hep aynı hesap olur.
22. Yetkili paneli küçük UX işleri:
    - Devam kodu `prompt()` ile gösteriliyor.
    - Form etiketleri alanlara bağlı değil.
    - Mesai ekranında geçmiş gün düzeltilemiyor.
    - Listeler 100 kayıtta kesiliyor.
23. Öğrenci portalı küçük UX işleri:
    - Rehberde hâlâ "altı zorunlu belge" yazıyor.
    - "Devam et" pasifken hangi şartın eksik olduğu söylenmiyor.
24. Yetkili panelindeki arka plan ön-incelemesi, giriş yapılır yapılmaz PDF indirmeye başlıyor. Bu sadece ilgili sekme açıkken veya elle başlatılınca çalışmalı.

## Eksik evrak / form / toplu yükleme işi için kalanlar

- Kaydedilmiş bir taslağa dönen öğrenci, cevapları tamam olsa da "Durumun" adımında açılıyor. İlk eksik adımda (ör. Belgeler) açılması daha iyi olur. Denendi ancak mevcut 37 form testinin dayandığı davranışı değiştirdiği için geri alındı; ayrı ve küçük bir iş olarak yapılabilir.

- **Ölçüm (2026-12-09):** Canlı yetkili oturumuyla, belgeler yalnızca tarayıcı belleğinde okunarak rastgele 121 başvurunun 1053 belgesi ölçüldü; yalnızca sayılar tutuldu. Belgelerin ~%60'ında metin katmanı yok (taranmış/fotoğraf), bunlarda tanıma cevap vermiyor. Kurallar ölçüme göre sıkılaştırıldıktan sonra metinli belgelerde cevap verilen durumların ~%98'i doğru; kalan "yanlış"ların çoğu gerçek öğrenci hatası (kira/fatura kutusuna yerleşim yeri belgesi). İkamet formu düzeltmesi 57 başvuruluk ikinci ölçümde 12/12 doğru. Ölçüm paneli canlıda (`9ffadf2`), ön kontrol uyarısına bağlantı yalnızca bu dalda.
- **Yayın sırası:** Yayında migration `0051` koddan önce uygulanmalı. Tam yol kullanılacak: preflight → kanıt incelemesi → publish.
- **Ana sayfa:** Ana sayfadaki süreç anlatımı ve öğrenci rehberi hâlâ eski 5 adımı anlatıyor. Bu, form adımlarıyla mı ilgili, yoksa başvuru aşamalarıyla mı, kontrol edilmeli.
