# İkamet formundan otomatik doldurma planı

- **Tarih:** 2026-12-27
- **Taban:** `production` `2236be6`, dal `agent/form-ile-doldurma`
- **Durum:** Aşama 1 ve fotoğraftan okuma (bölüm 9) `agent/form-ile-doldurma` dalında yazıldı ve yerelde denendi (2026-12-28). Birleştirilmedi, yayınlanmadı.
- **Görsel taslak:** `design/residence-form-example/ilk-ekran-ve-topi-taslagi.html` (ilk ekran, örnek form, Topi bekleme ekranı).
- **Hedef:** Aşama 1, 15 Ocak 2027 yüksek lisans kayıtlarından önce canlıda. Yaz kayıtlarına (Temmuz 2027) kadar gerçek kullanımla olgunlaşmış olacak.
- **Kaynak:** Sahiple 2026-12-27 görüşmesi, kod incelemesi ve bir gerçek form üzerinde yerel deneme.

## 1. Amaç

Öğrenci başvuruya elle yazarak değil, e-İkamet formunu yükleyerek başlar. Portal bilgileri doldurur; öğrenci kontrol eder, yalnız eksik kalanları yazar ve belgelere geçer.

## 2. Bugünkü durum

| Konu | Bulgu |
| --- | --- |
| 1. adımda istenen bilgiler | Öğrenci no, ad, soyad, pasaport no, uyruk, doğum tarihi, e-posta, telefon, başvuru türü. **Dokuzu da formun ilk 2 sayfasında var.** |
| 18 yaş durumu | Zaten doğum tarihinden hesaplanıyor. |
| 2. adımdaki sorular | Parmak izi kaydı ve kodu, konaklama türü, ev sahibi soruları (yalnız taahhütnamede), kart bilgileri (yalnız geçişte). |
| Sigorta sorusu | **Yeni başvurularda yok.** Poliçe herkesten zorunlu belge olarak isteniyor. Soru yalnız eski belge kuralıyla açılmış başvurularda görünüyor. Geri getirilmeyecek. |
| PDF okuma | Belgeler adımında, öğrencinin tarayıcısında çalışan okuyucu var (`bulkDocumentText.js`). |
| Ofis PC'si OCR'ı | Anlık okuma yalnız personele açık (`requireStaff`). Tek tek okur, 5 sayfa bekletir; yoğun form yaklaşık 9 sn. |

**Yerel deneme (1 gerçek form, "İlk Başvuru"):** PDF.js metni parçalı veriyor. Aynı satırdaki parçalar birleştirilip değer etiketin sağındaki kutudan alınınca 9 bilginin hepsi ve kayıt tarihi doğru bulundu. Düz metinde arama yeterli değil; konum kullanılmalı.

## 3. Kararlar

| Konu | Karar |
| --- | --- |
| Telefon ve e-posta | **Formdaki bilgi esas alınır** (sahip, 2026-12-27). Ek teyit sorusu yok; alan normal şekilde düzeltilebilir. |
| Parmak izi kodu | Formda **bulunmak zorunda**, yoksa eksik evrak sayılır (sahip, 2026-12-27). Basılıysa doldurulur; elle yazılmışsa Aşama 2'de okunabildiği kadar okunur, okunamazsa öğrenciden istenir (4. bölüm). Zorunluluk aynen kalır. |
| Konaklama | Öğrenciye sorulur. |
| Sigorta | Bugünkü gibi kalır: soru yok, poliçeyi öğrenci yükler (sahip, 2026-12-27). |
| Başlama yolu | Form yüklemek zorunlu (sahip, 2026-12-27). Okuma hatası başvuruyu engellemez; okunamayan bilgiler elle yazılır. |
| Kaynak | PDF, fotoğraf ve galeri baştan kabul edilir. Otomatik okuma önce PDF'te, fotoğrafta Aşama 2'de. |
| Masraf | Yeni ücretli hizmet kullanılmaz (sahip, 2026-12-27). Google Vision plandan çıkarıldı. |
| PDF tavsiyesi | Öğrenciye PDF'in daha hızlı ve daha doğru okunduğu söylenir; fotoğraf yine serbesttir (sahip, 2026-12-27). |
| Formun sayfaları | **4 sayfanın tamamı** istenir (sahip, 2026-12-27). İlk 2 sayfa yalnız bilgi doldurmaya yeter (5.5). |
| Son söz | Öğrencide. Yazdığı bir alanın üzerine sessizce yazılmaz. |

## 4. Parmak izi kodu, imza ve dosya türü

Kaynak: sahip (2026-12-27) ve portalda yalnız bakılan 7 form (4 ilk, 3 uzatma; geçiş yok). Buraya öğrenci bilgisi yazılmadı.

- **Kod biçimi:** Rakam ve büyük harflerden oluşan uzun kod, ör. uydurma `GI3401PC012345678`.
- **Yeri değişir:** Bazı formlarda "Yabancı Kimlik No"nun altındaki adsız kutuda **basılıdır**. Diğerlerinde Göç İdaresi görevlisi o gün **elle yazar**; çoğunlukla "Kalış Nedeni" satırına, bazen başka yere.
- **İmza:** İmzasız PDF kabul edilir (sahip).
- **Dosya türü:** 7 formun 3'ü metni okunabilen PDF, 4'ü fotoğraf veya taramaydı.

Kurallar:

1. Basılı kod varsa kutu otomatik dolar ve PDF belgelere kendiliğinden eklenir.
2. PDF'te kod yoksa bilgiler yine PDF'ten dolar. Kodu öğrenci yazar ve **yalnız kodun yazılı olduğu 1. sayfanın fotoğrafını** ekler; portal onu PDF'in 1. sayfasının yerine koyar (5.5).
3. **Elle yazılmış kod okunabildiği kadar okunur** (sahip, 2026-12-27; Aşama 2, ofis bilgisayarı):
   - Kod sayfanın her yerinde aranır, çünkü yeri değişebilir. `GI` + 4 rakam + 2 harf + 9 rakam biçimine uyan yazı seçilir.
   - Biçime göre karışan karakterler düzeltilir: harf yerinde `1` → `I`, rakam yerinde `O` → `0`, `I`/`L` → `1`.
   - Bulunan kod "Formunuzla karşılaştırın" etiketiyle gelir, öğrenci düzeltebilir. Kısmen okunan veya biçime uymayan kod yazılmaz, kutu boş kalır.
   - Ofisteki okuyucu basılı yazı için yapılmıştır; el yazısındaki başarısı ölçülmedi. Yaklaşık 50 formla denenir. Kodların yarısından azı doğru okunursa bu özellik açılmaz.
   - Elle yazılmış kod, e-İkamet'ten inen PDF'te zaten bulunmaz; yalnız fotoğraf ve taramada vardır.
4. **Kural her girişte aynıdır** (2026-12-27 gözden geçirmesi): ilk ekran, belge kutusu, toplu yükleme ve sayfa yenilendikten sonra. Kodsuz PDF yüklenir ama kodlu 1. sayfa eklenene kadar belgeler adımından geçilemez. 1. sayfası fotoğraf veya tarama olan formda kod denetlenemez, form kabul edilir. Sayfalar iki denemede de kontrol edilemezse öğrenci engellenmez.
5. Kod alanı bugünkü gibi zorunludur; yeni bir engel veya uyarı eklenmez.
6. Kutunun yanında "Kod nerede?" görseli bulunur (`design/residence-form-example/parmak-izi-kodu-nerede.png`), altında "Elle yazıldıysa formun başka bir yerinde de olabilir" notuyla.

## 5. Öğrenci akışı

1. **Giriş ekranı:** Öğrenci ikamet formunu yükler (zorunlu, ayrıntı 5.1'de).
2. **Okuma:** PDF cihazda okunur, bu aşamada sunucuya gitmez.
3. **Sonuç:** "9 bilgiden 8'i dolduruldu." Dolan alanlarda "Formdan alındı" etiketi görünür. Eksikler vurgulanır, imleç ilk eksik alana gider.
4. **Kontrol:** Öğrenci bilgileri görür, doğruluk onayını kendisi işaretler, Devam eder. Bu kutu otomatik işaretlenmez.
5. **2. adım:** Parmak izi, konaklama ve gerekiyorsa ev sahibi / geçiş soruları.
6. **Belgeler:** Bugünkü akış. Formda basılı kod varsa form hazır yüklü gelir, yoksa kodlu hali istenir (4. bölüm).

### 5.1 Giriş ekranı

**Form yüklemek zorunlu** (sahip, 2026-12-27). Formu olmayan öğrenci zaten başvuru yapamaz. Önceki "elle başla" kartı kaldırıldı.

- Başlık: "İkamet izni başvuru formunuzun 4 sayfasını yükleyin".
- **Örnek görsel:** Formun 1. sayfasının küçük hali, dokununca büyür. Gerçek form düzeninde, bütün alanları uydurma bilgiyle dolu ve üzerinde "ÖRNEK" yazılı. Hazır: `design/residence-form-example/`. Fotoğraf, barkod ve karekod da gerçek değildir.
- Tek ana düğme: **Formu yükle**. Basınca üç seçenek açılır: **Dosyalarımdan seç (PDF)**, **Fotoğraf çek**, **Galeriden seç**. Bilgisayarda "Fotoğraf çek" gösterilmez.
- **PDF tavsiyesi düğmenin hemen altında:** "PDF yüklerseniz bilgileriniz daha hızlı ve daha doğru okunur. PDF'iniz yoksa fotoğraf da çekebilirsiniz." Seçeneklerde PDF ilk sırada ve "Önerilen" etiketli.
- Fotoğraf seçilince kısa ipucu: "Sayfanın tamamı görünsün, ışık iyi olsun, yazılar net çıksın."
- Fotoğraf seçen öğrenci 4 sayfayı sırayla çeker veya seçer; en az ilk 2 sayfayla devam edebilir (5.5). Her fotoğraf gösterilir, "Yeniden çek" bulunur.
- "Formum yok, nereden alırım?" bağlantısı e-İkamet'e yönlendirir.
- Adım çubuğuna yeni adım eklenmez. Aydınlatma metni erişilebilir kalır ama ana işi geriye itmez.
- Yalnız yeni başvuruda çıkar; taslağı olan öğrenci kaldığı yere gider.

**Zorunlu olan yüklemedir, okunması değil.** Form yüklendi ama okunamadıysa öğrenci nedeni görür ve bilgileri yazarak devam eder. Metninden başka bir belge olduğu kesin anlaşılan PDF kabul edilmez. Fotoğrafın doğru belge olduğu okuma olmadan denetlenemez.

Dosya, başvuru numarası oluşana kadar tarayıcıda bekler. Sayfa yenilenirse dosya kaybolur; yazılan bilgiler kalır, form belgeler adımında yeniden istenir. Eksik sayfalar için 5.5'e bakın.

### 5.2 Topi'li bekleme ekranı

Dosya seçilince açılır. Topi ortada hareket eder, üstündeki konuşma balonunda **o an gerçekten yapılan işi** söyler:

| An | Topi | Balon |
| --- | --- | --- |
| Dosya alındı | düşünüyor | "Formunuzu aldım, açıyorum…" |
| Okunuyor | kontrol ediyor | PDF: "Bilgilerinizi okuyorum…" · Fotoğraf: "1. sayfayı okuyorum…", "2. sayfayı okuyorum…" |
| Alanlar doluyor | kontrol ediyor | "Bilgilerinizi başvurunuza yazıyorum…" |
| Bitti | anladı | "Tamam! Bilgilerinizi kontrol edin." |
| Sıra var (Aşama 2) | uyukluyor | "Şu an çok form geldi, sıranızı tutuyorum." |
| Okunamadı | şaşkın | "Formunuzu aldım ama okuyamadım. Bilgilerinizi birlikte yazalım." |

- **Tahmini süre:** PDF'te "Birkaç saniye sürer". Fotoğrafta sıradaki sayfa sayısı ve son okumaların ortalama süresinden hesaplanır, yuvarlak yazılır ("Yaklaşık 20 saniye"). Geri sayım yapılmaz. Süre aşılırsa "Biraz uzun sürdü, devam ediyorum" yazar.
- **İptal et, başka dosya seç:** Her an basılabilir. Okuma durur, sıradaki yer boşalır, dosya bırakılır, öğrenci ilk ekrana döner. İptalden sonra gelen geç cevap yok sayılır. Bu an başvuru henüz oluşmadığı için silinecek kayıt yoktur.
- **Beklemeden elle doldur:** Yalnız sıra varsa veya okuma 45 saniyeyi geçerse çıkar. Form yüklenmiş sayılır.
- PDF okuması çok hızlı biterse ekran en fazla yaklaşık 2 saniye tutulur; öğrenci yapay olarak bekletilmez.
- Fotoğraf seçen öğrenciye Aşama 1'de "okuyorum" denmez, çünkü okunmaz: "Fotoğraflarınızı aldım" der ve elle doldurmaya geçer.
- Hazır parçalar: `topiMascot.js` halleri ve `stepWaitOverlay.js`. Hareketi azaltma ayarında Topi durur; balon ekran okuyucuya okunur; Arapçada düzen sağdan sola döner.
- Düzeltilecek: Topi'nin patileri ve ağzı bazı hallerde siyah çiziliyor (`<use>` ile çizilen parçalar rengini almıyor). Bu Mac'teki Chrome'da asıl çizimde de görüldü; bu işle birlikte düzeltilir.

### 5.3 Okuma sonrası: kontrol et ve tamamla

Okuma bitince 1. adım dolu açılır. Öğrenci **boşları doldurur, yanlışları düzeltir** (sahip, 2026-12-27).

- Üstte özet: "9 bilgiden 7'si dolduruldu. 2 boş alanı tamamlayın, diğerlerini kontrol edin."
- **Boş alanlar en üstte** "Tamamlamanız gerekenler" başlığı altında toplanır.
- **Dolu alanlar** "Kontrol edin" başlığı altında, hepsi düzeltilebilir ve "Formdan alındı" etiketli. Öğrenci değiştirince etiket "Siz düzelttiniz" olur.
- Fotoğraftan okunan pasaport ve öğrenci numarası ayrıca "Formunuzla karşılaştırın" uyarısı taşır.
- "Yüklediğim formu göster" bağlantısı ile öğrenci formu yanına açıp karşılaştırabilir.
- Boş zorunlu alan varken Devam et'e basılırsa ilk boş alana gidilir ve neyin eksik olduğu yazılır.
- En altta mevcut doğruluk onayı bulunur; öğrenci kendisi işaretler.

### 5.4 Durumlar

| Durum | Davranış |
| --- | --- |
| Başka bir belge yüklendi | "Bu dosya ikamet izni formu gibi görünmüyor." Kabul edilmez, doğru form istenir. |
| Taranmış PDF veya fotoğraf | Aşama 1: Kabul edilir. "Formunuz alındı. Bilgilerinizi formunuza bakarak yazın." PDF'i olan için "PDF ile otomatik doldur" önerilir. |
| Şifreli, bozuk veya 8 saniyede okunamayan PDF | Şifreli veya bozuk dosya kabul edilmez, başka dosya istenir. Açılan ama süresinde okunamayan dosya kabul edilir, bilgiler elle yazılır. |
| Alan boş veya biçimi geçersiz | Tahmin edilmez, boş bırakılır. |
| Öğrenci alanı önceden doldurmuş, form farklı | Yazdığı korunur; formdaki değer yanında "Bunu kullan" ile önerilir. |
| İkinci form yüklendi | Yalnız önceki formdan gelen ve elle değiştirilmemiş alanlar yenilenir. |
| Form 30 günden eski | Mevcut uyarı burada da gösterilir, engellemez. |
| Formun sayfası eksik | 5.5 uygulanır. |
| Sayfa yenilendi | Alanlar mevcut taslak kaydından gelir. Dosya cihaza kaydedilmez, gerekirse yeniden seçilir. |
| Başvuru gönderilmiş veya kilitli | Giriş ekranı gösterilmez. |

### 5.5 Formun 4 sayfasını tamamlatma

Bilgi doldurmak için ilk 2 sayfa yeter, **belge olarak 4 sayfa gerekir**. Öğrenci baştan yüklemez, yalnız eksik sayfaları ekler.

1. **İlk ekranda 4 sayfa istenir:** "Formunuzun 4 sayfasını yükleyin." PDF yükleyenlerin neredeyse hepsi zaten 4 sayfayı birden yükler.
2. **Yalnız 2 sayfa yüklerse de okunur.** Bu anda uyarı penceresi veya ek düğme çıkmaz; öğrenci bilgilerini kontrol edip devam eder (sahip, 2026-12-27).
3. **Belgeler adımında durur:** Form kutusu "2/4 sayfa: 3. ve 4. sayfayı ekleyin" der. Öğrenci yalnız kalan sayfaları ekler; portal hepsini tek PDF'te birleştirir.
4. **4 sayfa tamamlanmadan belgeler adımından ileri geçilemez** ve başvuru gönderilemez. Fotoğrafta her sayfa ayrı çekilir: 1 fotoğraf = 1 sayfa (sahip, 2026-12-27).
5. **PDF'te sayfa numarasına bakılır:** Her sayfanın altında "1/4, 2/4…" yazar. Hangi sayfanın eksik olduğu, aynı sayfanın iki kez geldiği ve sıranın karıştığı anlaşılır. Fotoğrafta yalnız sayfa sayısı bilinir.
6. **Kod elle yazılmışsa:** PDF'in 2–4. sayfaları kalır, 1. sayfanın yerine öğrencinin çektiği kodlu 1. sayfa konur. Sonuç yine 4 sayfadır.
7. **PDF'te başka belgeler de varsa** (birleşik dosya): Formun 4 sayfası numaralarından bulunur, form kutusuna yalnız onlar konur. Kalanlar için bugünkü toplu yükleme önerilir.

Bu kural, ilk başvuruda yalnız uyarı veren bugünkü davranışı (karar 2026-12-23) sıkılaştırır. Birleştirme için mevcut `createMultiPageDocumentPdf` kullanılır; 1. sayfayı değiştirme yeni iştir. Birleşen dosya belge boyut sınırını aşmamalı, fotoğraflar gerekirse küçültülür.

## 6. Alan kuralları

| Portal alanı | Formdaki yeri | Kural |
| --- | --- | --- |
| Ad, soyad | s.1 Kişi Bilgileri | "Önceki Soyadı", "Baba Adı", "Anne Adı" ile karışmamalı. Türkçe karakter ve çift isim korunur. |
| Pasaport no | s.1 Seyahat Belgesi, "Belge No" | Boşluk silinir. Harf/rakam düzeltmesi yapılmaz; PDF metni kesindir. |
| Uyruk | s.1 "Uyruğu" | "Diğer Uyruğu" ve "Doğumdaki Uyruğu" alınmaz. Ülke listesiyle tam eşleşmezse boş kalır. |
| Doğum tarihi | s.1 | `G / A / YYYY` biçimi `GG.AA.YYYY` olur. Gelecekteki veya geçersiz tarih alınmaz. |
| Başvuru türü | s.1 | "İlk Başvuru" → ilk, "Uzatma Başvurusu" → uzatma, "Geçiş Başvurusu" → geçiş (2026-12-28). Başka yazı boş kalır. |
| Telefon | s.2 **Türkiye'de Kalacağı Ana Adres** | 5 ile başlayan 10 hane → +90. Diğerleri yalnız ülke kodu varsa alınır. Yurt dışı ve okul telefonu alınmaz. |
| E-posta | s.2 aynı bölüm | Biçim denetlenir. |
| Öğrenci no | s.2 Öğrenim Bilgileri | Yalnız okul adı Topkapı ise alınır. |
| e-İkamet başvuru tarihi | s.1 "Kayıt Tarihi" | 18 yaş sınırındaki öğrenciye sorulan tarih alanını doldurur. |
| Parmak izi kodu | s.1, "Yabancı Kimlik No" altındaki adsız kutu | Yalnız basılı kod alınır. Okunursa kod dolar ve "Var" seçilir. Okunamazsa "Yok" **seçilmez**, çünkü "Yok" başvuruyu durdurur. |

Konaklama formdaki adresten tahmin edilmez: adres, kira mı taahhüt mü olduğunu söylemez.

## 7. Teknik tasarım (Aşama 1)

**Yeni dosyalar**
- `src/shared/residenceFormFields.js`: konumlu metin parçalarını alır, alanları döndürür. Ağ ve arayüz içermez. Sıra: satırları birleştir → bölüm başlığını bul → etiketin sağındaki kutuyu al → biçimi denetle.
- `src/public/residenceFormPrefill.js`: giriş ekranı, örnek görsel, üç yükleme seçeneği, okuma, sonuç mesajı, "Formdan alındı" etiketleri.
- `src/public/i18n/residence-form-prefill-messages.js`: tr, en, ru, tk, ar.

**Değişecek dosyalar**
- `src/public/bulkDocumentText.js`: konumlu metin parçalarını veren ek okuyucu. Mevcut metin çıktısı değişmez.
- `src/public/applicationWizard.js`: giriş ekranını 1. adımdan önce gösterir, değerleri `state.formValues` üzerinden doldurur. Mevcut doğrulama, taslak kaydı ve numara üretimi aynen kullanılır.
  - Tarayıcıdaki taslak bugün yalnız öğrenci yazınca kaydediliyor; otomatik doldurmadan sonra `saveContactDraftFields` ayrıca çağrılmalı.
  - Bu taslakta parmak izi kodu ve e-İkamet başvuru tarihi yok. Formdan okunurlarsa eklenmeli, yoksa sayfa yenilenince kaybolurlar.

**Yeniden kullanılacaklar:** `detectDocumentKind` (belge türü), `checkResidenceForm` (30 gün ve sayfa), `countryData.js` (uyruk), `parsePhoneInput` (telefon), `uploadRequirementFiles` (formda basılı kod varsa yükleme; ancak başvuru taslağı oluştuktan ve form kutusu geldikten sonra).

`src/utils/parser.js` kullanılmayacak: personel OCR'ı için yazılmış, bozuk harf düzeltmeleri kesin PDF metnini değiştirebilir.

**Değişmeyenler:** Sunucu, veritabanı, `wrangler.jsonc`, ofis PC'si. Migration yok; kısa yayın yolu kullanılabilir.

**Gizlilik:** Okuma cihazda yapılır. Form metni ve alan değerleri loglanmaz. Test dosyaları sentetiktir; gerçek form depoya girmez (depo herkese açık).

## 8. İş adımları

| # | İş | Bitti sayılması için |
| --- | --- | --- |
| 1 | Alan okuyucu ve sentetik form testleri | 6. bölümdeki her kural ve karışabilecek her etiket için test geçer |
| 2 | Gerçek form denemesi: ilk, uzatma, geçiş; Türkçe karakterli, çift isimli ve boş alanlı örnekler | Yanlış dolan alan **0**; boş kalan alanlar listelenmiş |
| 3 | İlk ekran, Topi bekleme ekranı, iptal ve sihirbaza bağlama | 5. bölümdeki bütün durumlar testli |
| 4 | Beş dilde metinler, mobil ve RTL görünüm | Türkmence ve Arapça bilen birine okutulmuş |
| 5 | Basılı kodu okuma, "Kod nerede?" görseli, 4 sayfa kuralı, eksik sayfa ekleme, kodlu 1. sayfayı değiştirme | Basılı, elle yazılmış ve kodsuz form ayrı ayrı testli |
| 6 | Yerel gösterim | Sahip [deneme listesini](2026-12-27-formdan-doldurma-yerel-deneme-listesi.md) telefonda ve bilgisayarda tamamlayıp onaylar |
| 7 | `npm test`, `npm run build:production`, dry-run, PR, yayın | Sahip birleştirir ve yayını onaylar |

Gerçek form denemesi yalnız yerelde yapılır, rapora yalnız sayılar yazılır.

**Takvim:** 1–4: 4 Ocak'a kadar (plan onayı bu hafta gelirse) · yerel gösterim: 5–7 Ocak · yayın: en geç **11 Ocak** · 12–14 Ocak: izleme. Yetişmezse 15 Ocak'ta mevcut form çalışmaya devam eder; aceleyle yayınlanmaz.

## 9. Aşama 2: fotoğraftan otomatik okuma (Şubat–Mayıs 2027)

Aşama 1'den sonra öğrencilerin ne kadarının PDF yerine fotoğraf veya tarama seçtiği görülür. Gerek varsa:

- Öğrenci okuması için ayrı uç nokta: giriş ekranında henüz başvuru oturumu olmadığı için kısa ömürlü izin, kişi ve IP sınırı, yalnız ilk 2 sayfa. `/api/ocr` öğrenciye açılmaz.
- **Personel önceliği ve yoğunluk:** 10. bölüm.
- OCR'dan gelen pasaport ve öğrenci no "Kontrol edin" işaretiyle gösterilir. Elle yazılmış kod 4. bölümdeki kurala göre okunur.
- Fotoğraf ofis PC'lerinde okunur, dışarıya gönderilmez. Aydınlatma metninin bunu kapsadığı üniversitenin KVKK birimine teyit ettirilir.
- Karar için eşik: gerçek formlarda pasaport ve öğrenci no doğruluğu en az %98 ve iki sayfa toplam 25 saniyenin altında.

### Uygulanan (2026-12-28)

- **Uç nokta:** `/api/public/residence-form-reads`. Üç dakikalık izin; her sayfa bir kez; tarayıcı, adres ve toplam sınırı. Yalnız form alanlarını döndürür, metin ve görüntü saklanmaz. Ayrıntı: [office-ocr-link.md](../office-ocr-link.md).
- **Süre:** Öğrenci en çok 45 saniye bekler. Bilgisayar kapalı veya meşgulse hemen elle yazmaya geçer.
- **Karşılaştırma uyarısı:** Fotoğraftan gelen ad, soyad, pasaport, öğrenci no, e-posta ve parmak izi kodunda "Formunuzla karşılaştırın" yazar.
- **Ölçüm (Mac, gerçek PP-OCRv5, uydurma kişiler, 20 fotoğraf, 109 değer):** 88 doğru, 1 noktalı harf farkı, 20 boş, 0 başka yanlış. Boşların 11'i tek bulanık formdan. Sayfa başı ortanca 1,8 sn; ofis bilgisayarında ölçülmedi.
- **İ harfi:** İ içeren adlarda okunan 40 İ'nin 18'i I çıktı (56 ad; 17 tam doğru, 17 yalnız nokta farkı, 22 boş). Yukarıdaki "1 fark" bu yüzden iyimserdir. I veya İ içeren ad ve soyadda "I ve İ harflerini kontrol edin" yazar.
- **Kutu kontrolü (cihazda, ek okuma isteği yok):** Ad, soyad ve e-posta kutusu asıl fotoğraftan kesilir; yazının genişliği, İ'nin noktası ve Ö, Ü, Ğ, Ş, Ç işaretleri ölçülür. Uymayan değer boş bırakılır. Hiç görülmemiş 16 uydurma kişide (32 fotoğraf, 128 değer): 94 → 105 doğru, 5 → 0 nokta farkı, 28 → 23 boş, 1 → 0 başka yanlış. Form başına ortanca 9,5 sn, en çok 13,8 sn (Mac, aynı anda üç form).
- **Bulanık fotoğraf uyarısı:** Net 70 sayfada 0 yanlış uyarı. Bulanık 10 sayfadan hiç okunamayan 6'sının 5'inde uyarı çıktı; okunabilen 4'ünde çıkmadı. Gerçek telefon fotoğrafıyla denenmedi.
- **El yazısı kod (el yazısına benzeyen fontlar, 15 örnek):** 9 doğru, 6 boş, 0 yanlış. Gerçek el yazısı denenmedi; 4. bölümdeki "yarısından azı" ölçütü yaklaşık 50 gerçek formla ayrıca denenmeli.
- **Kapatma:** `OFFICE_OCR_READ` = `staff` yalnız öğrenci okumasını kapatır, personel okumaya devam eder.
- **Yayın sırası:** Önce aktarıcı, sonra portal.

## 10. Yoğun zaman yönetimi (Temmuz–Ağustos)

Öğrenciler ve acenteler aynı anda yükleyecek. Hedef: **hiç kimse ekranda sıra beklemesin**, ücretli hizmet kullanılmasın.

### Nerede dar boğaz oluşur?

| İş | Nerede | Kalabalıkta ne olur? |
| --- | --- | --- |
| Form PDF'inden bilgi okuma | Öğrencinin cihazı | Sorun yok, sınırsız |
| Form fotoğrafından bilgi okuma | Ofis bilgisayarı, sayfa başı ~9 sn | Öğrenci bekler |
| Belgelerin virüs taraması | Ofis bilgisayarı, belge başına ~15 sn | Bugün sorun yok (aşağıda) |
| Yeni başvuru açma | Aynı internet adresinden 15 dakikada en fazla 120 | Acenteler için yeterli |

**Virüs taraması ölçümü (canlı kayıtlar, 2026-12-27, yalnız toplam sayılar):**

| | Eski bilgisayar | Yeni bilgisayar (7 Aralık sonrası) |
| --- | --- | --- |
| Belge başına ortanca süre | 27 sn | ~14–15 sn |
| Yüklemeden sonuca ortanca süre | 73 sn | ~17–20 sn |

- Bugünkü hızla saatte ~240 belge taranır. Şimdiye kadarki en yoğun saat 181, en yoğun gün 824 belgeydi; ikisi de kapasitenin altında.
- Başvuru başına ortalama 9 belge düşüyor: saatte ~26 başvuru.
- 15–19 Aralık'taki uzun beklemeler hızdan değil, virüs imzalarıyla ilgili bir sorundan kaynaklandı (sahip, 2026-12-27).
- **Sonuç:** Hız bugün yeterli. İkinci bilgisayar yaz için pay bırakır ve biri durunca taramanın durmasını önler.

### Çözüm

1. **PDF'e yönlendir.** Ne kadar çok PDF, o kadar az sıra. Acenteler zaten PDF yüklüyor; onlara ayrı not gerekmez (sahip, 2026-12-27).
2. **Bekleme ekranı sade kalır.** Öğrenci yalnız Topi'yi, tahmini süreyi ve iptal düğmesini görür (5.2). Beklerken soru sorulmaz (sahip, 2026-12-27). Konaklama gibi sorular bugünkü yerinde, sonra gelir. Okunamayan bilgiyi öğrenci kontrol ekranında doldurur.
3. **İki bilgisayar aynı anda.** İkinci bilgisayar **hem virüs taramasını hem fotoğraf okumayı** yapar (sahip, 2026-12-27). Yedekte beklemez; boşalan sıradaki işi alır, hızlı olan kendiliğinden daha çok iş yapar. Biri kapanırsa diğeri ikisini de sürdürür.
4. **Sırayı adil dağıt.** Her başvurunun sırada aynı anda tek işi olur. Bir internet adresi sırada en çok "kapasite − 2" yer tutar, en az 1 (karar 2026-12-28): tek bilgisayarda 3, iki bilgisayarda 8. Kampüs tek adresten geldiği için yarısı az kalıyordu; kalan 2 yer diğer öğrencileri korur. Personelin okuması her zaman önce gelir.
5. **Sıra uzarsa bekletme.** Tahmini süre 45 saniyeyi geçerse veya sıra 20 sayfaya ulaşırsa öğrenci bilgilerini yazarak devam eder. Başvuru hiçbir durumda durmaz.

| Saatte en fazla (hesap) | Bugün | İkincisi yarı hızdaysa | İkincisi aynı hızdaysa |
| --- | --- | --- | --- |
| Virüs taraması | ~240 belge | ~360 | ~480 |
| Fotoğraf okuma | ~200 öğrenci | ~300 | ~400 |

İki iş aynı anda yoğunlaşırsa bir bilgisayarda birbirini yavaşlatır; gerçek sayı yük denemesinde ölçülür.

### Denenen ama seçilmeyen: fotoğrafı öğrencinin cihazında okumak

Ücretsiz Tesseract motoru, uydurma örnek formun fotoğrafa benzetilmiş görüntülerinde denendi (2026-12-27, Mac, İngilizce dil dosyası): düz görüntüde 9 bilgiden 7'si, az eğik fotoğrafta 6'sı, eğik ve loş fotoğrafta **0'ı** doğru çıktı. Pasaport numarası düz görüntüde bile kaçtı. Bu haliyle yeterli değil. Ofisteki motorun tarayıcı sürümü denenmedi; ileride ayrıca bakılabilir.

### İkinci bilgisayara kurulum

**Virüs taraması (önce, küçük iş):** Portal işleri tek tek kiraladığı için iki tarayıcı aynı belgeyi almaz; sunucu değişikliği gerekmez.
- `run-scanner.bat` bilgisayar adını sabit yazıyor (`okul-pc-runner-1`). İkinci bilgisayarın ayrı adı olmalı, ör. `okul-pc-runner-2`.
- Yetkili ekranı yalnız en son haber veren bilgisayarı özetliyor. İki bilgisayarı ayrı ayrı göstermeli; biri durur veya virüs imzaları eskirse uyarmalı. Yoksa duran bilgisayar fark edilmez.
- Tarama anahtarını yeni bilgisayara sahip kendisi kurar; anahtar sohbete veya depoya yazılmaz.

**Fotoğraf ve belge okuma (sonra, asıl geliştirme):**
- Aktarıcı (`workers/office-ocr/`) bugün tek bağlantı tutuyor, yeni bilgisayar eskisini kapatıyor. Her bilgisayar kendi adı ve anahtarıyla bağlanacak, sıra ortak olacak. **Bu değişmeden ikinci bilgisayarda okuma açılmaz**; açılırsa iki bilgisayar birbirinin bağlantısını keser.
- Bekleme sınırı (bugün 5 sayfa, 50 sn) yeni sıraya göre ayarlanır.

**Bilgisayar şartları:** 64 bit Python; okuma için en az 8 GB bellek, iki iş birlikte olduğu için 16 GB önerilir; 5 GB boş yer; sürekli açık, uyku kapalı, Windows oturumu açık. Okuma testi `SONUC: HAZIR` vermezse o bilgisayar yalnız virüs taraması yapar.

### Takvim

| Zaman | İş |
| --- | --- |
| Şubat | İkinci bilgisayarda virüs taraması, yetkili ekranında iki bilgisayarın durumu |
| Mart–Nisan | Ortak sıra, fotoğraftan okuma, ikinci bilgisayarda okuma ve hız ölçümü |
| Haziran başı | Yük denemesi: aynı anda 50 uydurma başvuru, yarısı fotoğraf, 400 belge; denemede bir bilgisayar kapatılır |
| 1 Temmuz | Yaz kayıtları |

## 11. Başarı ölçütleri

- Orijinal PDF yükleyenlerde 9 bilginin ortalama en az 8'i dolar.
- Yanlış alana değer yazılmaz.
- 1. adım süresi belirgin biçimde kısalır (öncesi ve sonrası, sahip ve birkaç öğrenciyle elle ölçülür).
- Okuma hatası yüzünden yarıda kalan başvuru olmaz.

İsteğe bağlı: yalnız sonuç sayan, kişisel veri içermeyen sayaç (PDF / okunamadı / elle). Aşama 2 kararını kolaylaştırır, fakat sunucu değişikliği gerektirir; Aşama 1'e dahil değildir.

## 12. Riskler

| Risk | Önlem |
| --- | --- |
| Göç formun düzenini değiştirir | Sabit koordinat değil etiket kullanılır; bulunamayan alan boş kalır |
| Yanlış bilgi fark edilmeden gönderilir | Alanlar açık görünür, doğruluk onayı öğrencide kalır |
| Öğrenci PDF yerine fotoğraf yükler | PDF öne çıkarılır, bilgiler elle yazılır; otomatik okuma Aşama 2'de |
| Başka öğrencinin formu yüklenir | Ad soyad sonuç satırında açıkça gösterilir |
| Şimdiye kadar yalnız bir form denendi | Adım 2 tamamlanmadan yayın yok |
