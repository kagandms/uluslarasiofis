# Eksik evrak WhatsApp mesajı ve başvuru hızlandırma planı

- **Tarih:** 2026-12-08
- **Kapsam:** (A) Yetkili panelinde eksik evrak WhatsApp mesajı ve "eksik evrak" takibi, (B) başvuru formunun 5 adımdan 4 adıma indirilmesi, (C) belgelerin toplu sürükle-bırak ile yüklenmesi ve otomatik evrak tanıma.
- **Kaynak:** Sahiple 2026-12-08 tarihli görüşme (ofis talepleri ve bir acentenin geri bildirimi) ve `production` tabanındaki `ce10e24` kodu (`claude/saydirma-eksik-evrak-0acdc7` worktree'si).
- **Doğrulama durumu:** A, B ve C (toplu yükleme + tanıma) `claude/saydirma-eksik-evrak-0acdc7` dalında uygulandı (2026-12-08). `npm test`, `npm run build:production` ve `npm run deploy:dry-run:production` geçti. Yerel sunucuda tarayıcıyla uçtan uca denendi. `production`'a birleştirilmedi ve canlıya çıkmadı. Evrak tanımanın gerçek belgelerle ölçümü yapılmadı.
- **Kapsam dışı:** Ödeme "saydırma" dilekçeleri. Ödemeler bu sistemden geçmediği için konu kapatıldı. Acente paneli ayrı bir proje olarak sonraya bırakıldı. Uzatma başvurusunda önceki başvurudan kopyalama yapılmayacak, çünkü belgelerin neredeyse hepsi değişiyor.

## 0. Çalışma kuralı: önce yerelde görülecek

Sahip her özelliği canlıya çıkmadan önce yerelde görmek istiyor. Her bölüm şu sırayla ilerler:

1. Yerelde uygulanır.
2. Testler geçer.
3. Yerel sunucuda sahibe gösterilir.
4. Sahip onaylar.
5. `production`'a birleştirilir ve AGENTS.md'deki yayın yolu izlenir.

Bölüm A'da yeni bir migration olduğu için A, hızlı yol yerine tam yol ile (preflight → kanıt incelemesi → publish) yayınlanır.

Önerilen sıra: **A → B → C**. C kendi içinde de aşamalıdır (bkz. §C.4).

---

## A. Eksik evrak WhatsApp mesajı

### A.1 Kararlar

| Konu | Karar |
| --- | --- |
| Gönderim kanalı | Ofis numarası, ofis bilgisayarlarındaki WhatsApp Web. `wa.me` bağlantısı mesaj hazır yazılı olarak açılır, son gönder tuşuna personel basar. Ücretli API kullanılmaz. |
| Butonun yeri | Online ve fiziksel **tüm** kayıtlarda. Her kaydın bir ITU kodu vardır. |
| Mesaj dili | Öğrencinin dili (tr/en/ru/tk/ar). Sistem dili kaydetmediği için dil uyruğa göre önerilir ve personel değiştirebilir. |
| Mesaj metni | Tek metin. Eksik evrak Göç'e gönderimden önce fark edilse de onu Göç ister, bu yüzden her durumda "Göç İdaresi istemiştir" yazılır. |
| Öğrenci ne yapacak | Her durumda evrakları ofise getirecek. Portaldan yükleme istenmez. |
| Durum | Gönderimle kayıt "eksik evrak" durumuna geçer. Öğrenci portalda eksik evrakların listesini ve son tarihi görür. |
| Göç'e gönderim | Kayıt "eksik evrak" durumundayken Göç'e gönderim **engellenir**. "Evrak teslim alındı" işaretlenince açılır. |
| Evrak adlarının dili | Sistemin kendi evrak listesindeki adlar öğrencinin diline çevrilir. Göç'ün yazdığı adlar ve "Diğer" metni olduğu gibi Türkçe kalır. |
| Yetki | Başvuruları görebilen tüm yetkililer. |
| Geçmiş | Kim, ne zaman, hangi evraklar için gönderdi bilgisi tutulur ve kayıtta görünür. |
| Hatırlatma | Mesajdan sonra evrak teslim alınmadıysa personele 1., 3., 7., 14. ve 30. günde "tekrar hatırlat" uyarısı çıkar. 30. günden sonra uyarı çıkmaz. "Evrak teslim alındı" işaretlenince ya da Göç eşitlemesinden "eksik belgeler iletildi" gelince uyarılar durur. |
| Hatırlatmanın görünümü | Hatırlatma zamanı gelen kayıtlarda öğrencinin adının yanında, başvuru listelerinde (online ve fiziksel) bir rozet görünür. Rozette hangi hatırlatma olduğu yazar, ör. "Hatırlat · 3. gün". |
| Hatırlatma filtresi | Listelere **"Hatırlatması olanlar"** filtresi eklenir. Bu filtre yalnızca hatırlatma zamanı gelmiş ve evrakı henüz teslim alınmamış kayıtları gösterir. |

### A.2 Akış

1. Personel kaydı açar ve **Eksik evrak mesajı gönder**'e basar.
2. Pencerede kutucuklar üç grup halinde gelir:
   - **Göç'ün istediği:** YÖKSİS/e-İkamet eklenti taramasının kaydettiği eksik belge listesi (`yoksis_document_audit_records.documents_json`) önceden işaretli gelir. Kayıt Excel'den geldiyse Göç'ün açıklaması bilgi olarak gösterilir.
   - **Öğrencinin evrakları:** Online kayıtta öğrencinin yüklediği evraklar. Fiziksel kayıtta başvuru türünün standart listesi, çünkü fiziksel kayıt tek bir PDF olarak tutulur.
   - **Diğer:** Serbest metin.
3. Son tarih Göç'ten geldiyse otomatik dolar, gelmediyse elle girilir. Dil seçilir ve mesajın önizlemesi gösterilir.
4. Personel **Gönder**'e basınca sunucu tek bir işlem içinde şunları yazar: geçmiş kaydı, durum ve denetim (audit) kaydı. Bu işlem başarılı olursa WhatsApp Web açılır.
5. Kayıtta "Son eksik evrak mesajı: tarih · personel · N evrak" satırı ve geçmiş görünür. Son 24 saatte mesaj gönderildiyse pencere bunu uyarır.
6. **Evrak teslim alındı** butonu eksik evrak durumunu kapatır ve Göç'e gönderim engelini kaldırır.

### A.3 Mesaj (Türkçe metin onaylandı, diğer diller çeviri sonrası onaylanacak)

> Merhaba {Ad Soyad},
> İstanbul Topkapı Üniversitesi Uluslararası Öğrenci Ofisi'nden yazıyorum.
> İkamet izni başvurunuz için Göç İdaresi aşağıdaki eksik evrakları istemiştir:
> • {evrak 1}
> • {evrak 2}
> Bu evrakları en geç **{son tarih}** tarihine kadar, hafta içi 09:00–18:00 saatleri arasında ofisimize getirmeniz gerekmektedir.
> Adres: Prof. Dr. Muammer Aksoy Cad. No:10, Kazlıçeşme, Zeytinburnu/İstanbul
> Konum: https://maps.google.com/?q=İstanbul+Topkapı+Üniversitesi+Kazlıçeşme+Kampüsü
> Başvuru numaranız: {ITU-…}

- Son tarih yoksa o cümle "en kısa sürede" olarak yazılır.
- Adresin kaynağı: YÖKAK Kurum İç Değerlendirme Raporu 2022. Konum bağlantısı ofiste bir telefonda açılıp doğru yeri gösterdiği teyit edilecek.

### A.4 Teknik tasarım

- **Mevcut kod yeniden kullanılacak:**
  - `src/staff/inquiryWhatsAppDraft.js` (`buildWhatsAppHref`, 5 dilli taslak deseni)
  - `src/shared/phoneNumber.js`
- **Yeni migration (tek sahipli dosya):**
  - `missing_document_messages` tablosu: kayıt türü/kimliği, personel, dil, seçilen evraklar (JSON), "Diğer" metni, son tarih, oluşturulma zamanı. Telefon numarası kopyalanmaz.
  - "Eksik evrak (ofis)" durumu ve teslim alındı bilgisi için alan veya tablo. Şekli uygulamada netleşecek.
- **Neden ayrı tablo:** Göç eşitlemesi `migration_office_states.note` alanının üzerine yazar. Seçilen evraklar orada tutulursa ilk Excel aktarımında kaybolur.
- **Göç durumu (`migration_office_states`):**
  - Bu tablo yalnızca Göç başvuru numarası bilinen, eşleşmiş kayıtlarda yazılabilir.
  - Eşleşmiş kayıtta gönderimle durum `missing_documents` olur ve `goc_last_query_at` alanına dokunulmaz. Böylece sonraki Excel aktarımı Göç'te ne yazıyorsa onu uygular.
  - Eşleşmemiş kayıtta yalnızca ofis tarafındaki eksik evrak durumu yazılır.
- **Göç'e gönderim engeli:** Ofis tarafında eksik evrak açıkken yetkilinin `sent_to_migration` geçişi reddedilir. Engel sunucuda uygulanır, yalnızca arayüzde değil.
- **Öğrenci portalı:** `readPublicMigrationMissingDocuments` ve buna karşılık gelen ofis okuyucusu evrak listesini ve son tarihi döndürür. Personel notları ve iç alanlar öğrenciye gösterilmez.
- **Telefon:**
  - Geçerli `+` ile başlayan numarada buton çalışır.
  - Ülke kodu olmayan eski kayıtlarda buton yerine "Numarada ülke kodu yok" uyarısı ve mevcut telefon düzenleme alanına bir kısayol çıkar. Numara Türkiye numarası varsayılarak tahmin edilmez.
- **Kenar durumlar:**
  - Silinmiş, kapatılmış veya tamamlanmış kayıt
  - Eşzamanlı iki gönderim
  - Gönderimle aynı anda gelen bir Excel aktarımı
  - Hiç evrak seçilmemesi
  - Çok uzun "Diğer" metni
  - Mesajın WhatsApp bağlantı uzunluğu sınırını aşması
- **Testler:**
  - Mesaj oluşturma: 5 dil, birden fazla evrak, son tarih olan ve olmayan durumlar
  - Telefon kuralları
  - Durum geçişleri ve Göç'e gönderim engeli
  - Eşitlemeyle çakışma
  - Hatırlatma günlerinin hesabı
  - Yetkisiz erişim
  - Öğrenciye görünen alanlar

### A.5 Yerel demo

Yerel sunucu ve örnek veriyle hem online hem fiziksel bir kayıt hazırlanır. Sahibe şunlar gösterilir:

1. Pencere
2. 5 dilde önizleme
3. WhatsApp Web bağlantısı
4. Öğrenci portalı görünümü
5. Göç'e gönderim engeli
6. "Teslim alındı" akışı

---

## B. Başvuru formu: 5 adımdan 4 adıma

### B.1 Bugünkü düzen (`src/public/applicationWizard.js`, `STEP_KEYS`)

1. İletişim: öğrenci no, e-posta, telefon, başvuru türü, sorumluluk onayı
2. Kişisel ve ikamet: ad, soyad, pasaport, uyruk, doğum tarihi, ikamet başvuru tarihi, 18 yaş sorusu, belge listesini belirleyen sorular
3. İkamet belgeleri
4. Başvuru bilgilendirmesi: tek bir onay metni
5. Son kontrol

### B.2 Onaylanan yeni düzen

1. **Kimlik ve iletişim:** öğrenci no, ad, soyad, pasaport, uyruk, doğum tarihi, e-posta, telefon, başvuru türü ve sorumluluk onayı.
2. **Durumun:** Yalnızca belge listesini belirleyen sorular. Açılır menüler yerine büyük seçim kartları kullanılır ve sorular tek tek açılır: gereksiz soru gösterilmez. 18 yaş durumu doğum tarihinden hesaplanır.
3. **Belgeler:** Bölüm C'deki toplu yükleme ile.
4. **Kontrol ve gönder:** Özet, bilgilendirme metninin onay kutusu ve gönder butonu.

Ek olarak:
- Adım çubuğunda tahmini süre gösterilir (ör. "Yaklaşık 10 dakika").
- Telefon alanına zorunlu yıldızı eklenir. Telefon zaten zorunlu, eksik olan yalnızca yıldız.

### B.3 Dikkat edilecekler

- Doğrulamadaki adım numaraları (`issues[].step`) ve "eksik alana git" bağlantıları
- Kaydedilmiş taslakların kaldığı adım: 5 adımlı bir taslağa dönen öğrenci doğru adıma düşmeli
- Mobil görünüm
- 5 dildeki metinler (`src/public/i18n`)
- Mevcut testler

Sunucu tarafındaki alanlar ve doğrulama değişmez, yalnızca alanların hangi adımda gösterildiği değişir.

### B.4 Yerel demo

Boş bir başvuru baştan sona doldurulur. Yarıda bırakılıp devam edilen bir taslak ve mobil görünüm de sahibe gösterilir.

---

## C. Toplu sürükle-bırak ve otomatik evrak tanıma

### C.1 Arayüz

- **Her belgenin kendi kutusu kalır.** Personel incelemesi, belge bazında onay/ret, yeniden yükleme, Göç aktarımı ve yazdırma sırası değişmez.
- Belgeler adımının en üstüne **"Tüm evraklarını buraya bırak"** alanı eklenir:
  - Sistem bırakılan dosyaları ilgili kutulara önerir.
  - Öğrenci bir dosyayı başka kutuya taşıyabilir ya da kaldırabilir.
  - Tanınmayan dosyalar "Eşleştirilmemiş" listesinde bekler, öğrenci bunların kutusunu kendi seçer.
  - Boş kalan kutular vurgulanır.
- Her kutuya tek tek yükleme de eskisi gibi çalışmaya devam eder.

### C.2 Tanıma (katmanlı)

1. **Metin katmanı olan PDF'ler:** Tarayıcıda `pdfjs-dist` ile metin okunur ve evrak türüne özgü anahtar kelime kurallarıyla eşleştirilir. Ücretsizdir, anında sonuç verir ve dosya cihazdan çıkmaz.
2. **Pasaport:** MRZ satırı (`P<…`) ile tanınır.
3. **Taranmış belge veya fotoğraf:** Sunucuda OCR yapılır (personel ön kontrolündeki Azure OCR ya da Workers AI). Ardından aynı kurallar uygulanır.

Son karar her zaman öğrencidedir. Sistem emin değilse kutuyu boş bırakır.

**Yan kazanç:** `src/shared/documentPreReviewRules.js` içindeki "yanlış kutu" (`wrong_document_slot`) kuralı yazılmış ve test edilmiş durumda. Ancak `detectedKind` değerini üreten kod yok, bu yüzden kural canlıda hiç çalışmıyor. Aynı tanıma modülü bu değeri üretince personel ön kontrolündeki uyarı da çalışmaya başlar.

### C.3 1600+ öğrencinin verisi

- **KVKK:** Üniversitenin KVKK biriminden "sıkıntı yok" cevabı geldi (sahip, 2026-12-08).
- **Kullanım amacı:** Veri önce model eğitmek için değil, **ölçmek** için kullanılır. Her dosya zaten yüklendiği kutuyla etiketlidir. Tanıma modülü bu dosyalar üzerinde çalıştırılır ve evrak türü bazında doğruluk raporu çıkarılır. Kurallar bu rapora göre ayarlanır. Model eğitimi yalnızca doğruluğu düşük kalan türler için gündeme gelir.
- **Veri güvenliği:** Ölçüm verinin durduğu yerde, yani Cloudflare içinde yapılır. Belgeler kişisel bilgisayarlara indirilmez. Rapor yalnızca sayıları içerir, belge içeriği içermez.

### C.4 Aşamalar

1. Tanıma modülü ve ölçüm raporu
2. Personel ön kontrolünde "yanlış kutu" uyarısının çalışması
3. Öğrenci tarafında toplu sürükle-bırak

Her aşama ayrı ayrı yerelde gösterilir.

---

## D. Sonraya bırakılanlar

- **Soru sadeleştirme denetimi:** İkinci adımdaki soruların gerekliliği ofisle birlikte gözden geçirilecek.
- **Acente paneli:** Ayrı bir proje. Öğrencinin acenteye yetki vermesi (KVKK) dahil ayrıca tasarlanacak.
- **Taslak terk analizi:** Öğrencilerin en çok hangi adımda bıraktığı, B ve C'nin etkisini ölçmek için kullanılacak.
