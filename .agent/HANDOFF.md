# HANDOFF

> Public repository: keep every entry public-safe (see `AGENTS.md` → redaction rule). Updated at the end of each session. Last update: 2026-12-29 · Claude Code

## 1. Aktif Branch ve Son Commit
- Branch: `agent/form-ile-doldurma-temiz` (yerel; push, PR ve canlı yayın yok). Eski yerel dal `agent/form-ile-doldurma` gönderilmez.
- **Canlı sürümle birleştirme (2026-12-29, Claude):** `production` `1d128e2` merge commit ile alındı, metin çakışması yok. `test/officeControlWithStudentReading.test.js` bilgisayar yönetimi ile öğrenci okumasını birlikte deniyor. Migration, `wrangler.jsonc` ve secret listesi farkı yok. Yayında önce aktarıcı, sonra portal; ofis bilgisayarlarında güncelleme gerekmez.
  - Testler: Node 3.775 (1 atlandı; yük altında takılan iki test tek başına geçti), Python 66 + 47 + 41 (4 atlandı), `build:production` ve `ci:local` temiz.
  - Sıradaki: sahibin telefon denemesi, sonra PR onayı. `MIGRATION_MAIL_ENABLED` ve `CLOUDFLARE_BILLING_DAY` kararı sahipte.
- Son yerel commit'ler:
  - `14f71c0` `feat(ocr): cihaz içi kutu kesitiyle genişlik ve I/İ nokta doğrulaması`
  - `1b94dd5` `feat(ocr): cihaz içi bulanık fotoğraf uyarısı ve 5 dil arayüz desteği`
  - Baz commit: `ec0bbfb`
- **Ofis bilgisayarı / aktarıcı değişikliği:** **Gerekmiyor.** Ek OCR isteği yok; tarayıcı ilk yanıttaki `page.cells` (etiket çapaları + aday dörtgenler) üzerinden orijinal fotoğraftan yalnızca ilgili kutuları kesip ölçüyor.
- **Doğrulama (2026-12-28):**
  - `npm test`: **3.678 pass, 0 fail, 1 skipped**; `npm run build:production`: temiz (810 ms).
  - Görülmemiş 20 kişilik sentetik kör set (`yeni`, 40 sayfa, gerçek çevrimdışı motor):
    - `first_name`: 4/20 → **19/20** doğru (`dots` 7→0, `empty` 9→1, `wrong` 0).
    - `last_name`: 9/20 → **16/20** doğru (`dots` 4→0, `empty` 5→1, `wrong` 2→3; tek yeni yanlış hafif bulanık fotoğrafta OCR'ın `Ö→O` düşürmesi — aynı genişlik; `İ` noktası doğru).
    - `student_email`: 16/20 → 16/20 (`wrong` 0); `dotCertain`: **36/36 (%100)**; yön tespiti: **37/37 (%100)**; `checkCells` medyan **22,7 ms** (maks 51,8 ms).
  - Bulanıklık uyarısı (`PHOTO_QUALITY_LONG_EDGE = 1600`, eşik `0.277`; karanlık fotoğraflar motoru bozmadığı için `isDark` çıkarıldı): 73 kalibrasyon görüntüsünde **0 yanlış uyarı / 0 kaçırma**, 40 görülmemiş sayfada **0/36 yanlış uyarı** (medyan 18,1 ms).
  - Gerçek headless Chrome (`127.0.0.1`): 5 dilde (`tr/en/ru/tk/ar`) `360×740` ve `390×844`'te 1 ve 2 uyarı ile **0 taşma**, `44px+` hedef, `Yine de devam et` ve okuma ortası `cancel` doğrulandı.
- **Denetim ve düzeltme (2026-12-28, Claude):** Yukarıdaki `wrong` 2→3 artışı kapatıldı: `measureCell` artık Ö/Ü/Ğ/Ş/Ç işaretini de resimle karşılaştırıyor, uymayan ad boş kalıyor. Kural `son` setindeki yanlıştan sonra yazıldı; bağımsız sonuç, kuraldan sonra üretilen `bir` setidir (16 kişi, 128 değer, tarayıcıdan uçtan uca): 94→105 doğru, nokta 5→0, boş 28→23, yanlış 1→0. Bilinen bedel: ayar setinde 30 doğru adın 1'i gereksiz boş kaldı.
  - Testler 3.679 geçti, 0 hata, 1 atlandı; `build:production` ve `ci:local` çıkış 0. Bulanıklık: net 70 sayfada 0 yanlış uyarı, hiç okunamayan 6 sayfanın 1'i kaçtı.
- **Geri sayan süre ve kırpma (2026-12-29, Claude, `agent/form-kirpma`):** Fotoğraf okunurken kalan süre her saniye azalır, ilk sayfanın gerçek hızına göre düzelir, yukarı çıkmaz. Form fotoğrafları cihazda kırpılıp döndürülebilir (`src/public/photoCropDialog.js`); kırpılmış hâl okunur ve saklanır, orijinal yalnız tarayıcıda kalır. Yeni kütüphane yok.
- **Okuma güveni (2026-12-29, Claude, aynı dal):** Ad, soyad ve e-posta yalnız fotoğraftan doğrulanınca dolar; numaralar yalnız çevresindeki etiketler harfiyen okunduysa. E-posta harf aralarından doğrulanır (`compareLetterGaps`): kıvrık kâğıtta 0/15 yerine 14/15 doluyor, bir harfi eksik veya fazla denenen 13.609 adresin hiçbiri geçmiyor. Motorun "rn"yi "m" okuması da ayrıca yakalanıyor (`hasExpectedJoins`); bilinen açık: "l" ile "i" ayırt edilmiyor, ekrandan çekimde e-posta daha sık boş kalıyor. Bulanıklık uyarısının eşiği yükseltildi.
- **Kırpma ekranı (2026-12-29, Claude, aynı dal):** Sahibin isteğiyle Kapak Hazırla'daki sabit kutu (Cropper.js, ince ve 90° döndürme) döndü; dört köşeli düzleştirme kaldırıldı. Fotoğraf çekilince veya seçilince kendiliğinden açılır; kırpmadan da tek dokunuşla geçilir. Portal Worker'ı da değişir; aktarıcı ve ofis programları değişmez.
- **Yumuşak geçişler (2026-12-28, Claude):** Örnek form, "Formum yok", "Başvuru öncesi bilgilendirme", yükleme seçenekleri ve form ekranları arası geçişler `src/public/softMotion.js` ile (açılış 300 ms, kapanış 240 ms, ekran 300 ms). Azaltılmış harekette, eski tarayıcıda ve arka planda anında son durum. Gerçek telefonda ve Safari'de denenmedi.
- **Geri tuşu yukarıda (2026-12-28, Claude):** "Geri" artık adım başlığının yanında; alttaki kaldırıldı. Form adımlarında başlık satırı alanların hemen üstünde, sonraki adımlarda adım çubuğunun üstünde. Geri gitme ve kayıt kuralları değişmedi.
- **Taslakta "Başka form yükle" (2026-12-28, Claude):** Taslağın ilk adımından yeni form okunur; "Devam et"e kadar sunucuya yazılmaz. Farklı öğrenci/pasaport numarasında önce uyarı çıkar. Belge, belgeler adımında yeni sürümle değişir; yükleme bitmeden adım geçilmez (işaret tarayıcıda tutulur, dosya tutulmaz). Sunucu değişmedi.
- **Telefon denemesi düzeltmeleri (2026-12-28, Claude):** Yüklenmiş belge türü toplu yüklemede çıkmıyor; "Gönderim öncesi eksikler" maddeleri alana/karta götürüyor ve nedenini yazıyor (kısa sigorta yalnız uyarı); bildirim metni yalnız gerçekten gönderilen e-postayı anlatıyor. Testler 3.712 geçti, 0 hata, 1 atlandı.
- **Göç İdaresi e-postası (2026-12-29, Claude):** Yalnız `sent_to_migration` için, başvuru başına bir kez, başvuru numaralı kısa e-posta (`migrationMailService.js`; migration yok). Onay e-postası sahibin kararıyla kaldırıldı. `MIGRATION_MAIL_ENABLED` `env.production` içinde açık yazılı; canlı değişkeni sahip `preflight`tan hemen önce ekler (`docs/reference-mail-setup.md`).
- **E-posta sayısı kartta (2026-12-28, Claude):** Yetkili ekranındaki Cloudflare kartı, fatura döneminde gönderilen e-postayı Cloudflare ölçümünden gösterir; hiçbir e-postayı durdurmaz (`2983b76`daki kendi sayacımız kaldırıldı). Sahip: `CLOUDFLARE_BILLING_DAY` ayarlanmalı ve token'ın bu veri kümesini okuduğu canlıda görülmeli (`docs/cloudflare-usage-card.md`).
- **Doğrulanmayanlar:** Gerçek öğrenci formu (yasak gereği kullanılmadı), gerçek fiziksel mobil kamera/donanım, `en`/`ru`/`tk`/`ar` yeni metinlerinin anadil gözden geçirmesi, push/PR (sahip onayında).

## 1a. Önceki Kayıtlar (PR #108, #132, #133)
- Branch: `agent/ofis-olcum-docs-evrak-pdf` (Draft PR #108, cut from `production` at `5d5c78d`, after PRs #102–#107 merged). Waiting for local owner verification before merge.
- **Released 2026-12-11:** PR #100 (`68b7fa2`) and PR #101 (`27efa1f`, migration `0052`) are live. PRs #103–#107 are merged on `production` (`5d5c78d`).

## 1b. PR #108 Özeti (2026-12-16, yerel doğrulama bekliyor)
1. **Evrak tanıma ölçümü tarih filtresi:** `from_date` / `to_date` seçimi (`src/staff/documentKindMeasurement.js`).
2. **Yeni A4 akış şeması PDF'i:** `public/documents/ikamet_kimlik_basvurusu_icin_verilmesi_gereken_evraklar.pdf` (`documentPolicy.js` ile birebir uyumlu, 1 sayfa A4, Türkçe).
3. **Dokümantasyon:** `docs/inquiry-reply-drafts.md` eklendi, `docs/README.md` ve `.agent/TASKS.md` güncellendi.
4. **Gelen Sorular & Chatbot iyileştirmeleri:**
   - `lTU` / bitişik öğrenci numarası ayıklama (`inquiryIdentifiers.js`), gerçek soru kalıpları (`inquiryTopics.js`), yanlış e-posta/telefon kurtarma durumu (`manual('forgot_wrong_contact')`), 5 dilde `migration_approved` hazır taslağı, güncellenmiş `upload` taslağı, telefon çakışmasında ad + tek taslak-dışı kayıt elemesi, DTO'da `reply_draft.application_id`.
   - Gelen Sorular Topi (AI) önerisine yalnızca kişisel veri içermeyen izinli başvuru olguları (`recordContext`) eklendi (`staffInquiryRoutes.js`, `inquiryAiSuggestionService.js`).
   - Halka açık chatbot takip özetine mevcut takip sonucundan deterministik eksik belge adları/son tarih, yeniden yükleme sayısı ve `migration_approved` PTT teslimat bilgisi eklendi (`chatbotStatusText.js`; ek D1 sorgusu ve kişisel veri yok).
5. **İkamet Başvuruları arama & Gelen Sorular kısayolu:**
   - Ortak `src/shared/fuzzyNameMatch.js`, Online ve Fiziksel başvurular için tam eşleşme önce + benzer adlar sonra sıralaması ve `"Benzer eşleşme"` rozeti (`application-queue-table.js`).
   - Online başvurularda telefon numarasıyla arama (`applications.student_phone`; fiziksel kuyruk placeholder'ında telefon yok).
   - `findActiveByStudentNumber` silinmiş kayıtları hariç tutar.
   - Gelen Sorular ekranında eşleşen kayıt için `"Başvuruyu aç"` kısayolu (`inquiryManager.js`, `main.js`).

## 1c. Puantaj okul formu (2026-12-24, `agent/puantaj-okul-sablonu`, Draft PR)
- "Puantaj Oluştur" fills the university form per person; code only, no migration. Personal form details stay in the browser (`timesheetInfo.js`); the committed template has no names or metadata.
- Verification: 3312 tests, 3311 pass, 0 fail, 1 skipped; `npm run build:production` ok; export exercised in a real browser with synthetic data. Not run: dry-run, `ci:local`, Python tests, Microsoft Excel open check.
- Merged as PR #132 and released on 2026-12-24.

## 1d. Puantaj yönetimi (2026-12-24, merged as PR #133)
- Timesheet people, form details and signatories move to D1 (migration `0055`); months are editable: future days `planned`, past days `corrected` (PIN + audit row), weekends refused by the server. Adding/removing people needs the PIN. Print view, print all and ZIP added.
- Verification: 3357 tests, 3356 pass, 0 fail, 1 skipped; `npm run build:production` ok; `ci:local` ok (55 migrations); flows exercised in a browser against the local Worker with synthetic data; owner checked the print window. Not run: production dry-run, remote D1.
- Secret `STAFF_ROSTER_PIN` set and migration `0055` applied on 2026-12-24 (evidence in `docs/manual-production-release.md`). Next: `preflight`, evidence review, then owner-approved `publish`.
- Known limits: staff share one login, so the audit shows no individual and the PIN lock (5 wrong per 15 min) is shared; planned hours are not corrected automatically; form details typed into a browser before are not imported.

## 2. Tamamlananlar
**Rule-based staff inbox reply drafts + Topi reference-number dialog (PR #100, merged and released 2026-12-11):**
1. **Core rule engine & persistence:** `inquiryIdentifiers.js`, `inquiryTopics.js`, `inquiryLanguage.js`, `inquiryPersonLookupRepository.js`, `inquiryDraftService.js`, `inquiryReplyDraft.js`, `inquiryReplyTexts.js`, `migrations/0052_office_inquiry_reply_drafts.sql`.
2. **Owner preview review fixes applied:**
   - Message-language detection (`inquiryLanguage.js`) so replies use the language actually written in the inquiry instead of the form UI language.
   - Broadened `immigration_missing_sms` for e-İkamet missing-document phrasings.
   - Separated `type_correction` (ready reply: application type cannot be changed after submission) from `duration_correction` (manual).
   - Ready `payment` reply directing visitors to the university's Accounting (Financial Affairs) office.
   - `upload_problem` produces a ready re-login draft even without a matched DB row (unsent `draft` status still takes precedence).
   - Migration-forwarding date inquiries include the matched record's formatted Istanbul `updated_at` date (`DD.MM.YYYY`).
   - Status/confirmation inquiries without a matched record guide visitors to check "Başvurumu Sorgula" with their ITU code and share their ITU/student number; short submission checks ask for the number when unmatched.
   - Phone-mismatch warning suppressed when matched by `student_number` (retained for `name` matches).
3. **Optional Workers AI suggestion helper:** `POST /api/staff/inquiries/:id/ai-suggestion` (`inquiryAiSuggestionService.js`) for `manual` and `partial` drafts only. Rules remain first; passes only the question text and detected language (zero personal/record data); displayed in a separate clearly labelled UI block with "Taslağa ekle".
4. **Dark-mode button & dialog contrast fix:** Added `body.dark-mode` overrides for `.btn-secondary` and `.btn-outline` in `src/index.css`, plus `color-scheme: dark` on `body.dark-mode` and `.missing-doc-dialog` in `src/staff/missingDocuments.css`.
5. **Owner decisions finalized:**
   - Old wizard "Başvuru Numarası" banner kept as-is.
   - EN/RU/TK/AR reply drafts and Topi notice strings verified and refined against portal i18n labels, grammar, and register consistency.

## 2b. Bulk PDF upload fix (2026-12-16)
- Unreadable or low-confidence pages in a combined PDF are no longer copied onto the previous page's document; they stay unassigned for the student to pick (`src/public/bulkPdfSplit.js`).
- A PDF that cannot be read in the browser now shows a visible warning (5 languages; non-TR texts are drafts needing office approval) instead of a silent "unmatched" row (`bulkDocumentText.js`, `bulkDocumentDrop.js`).
- Not fixed: scanned PDFs without a text layer still cannot be split automatically (no OCR). Follow-up idea: run the staff "Evrak tanıma ölçümü" and tune detector rules for the weakest document types.
- Verification: `npm test` 2998 tests, 2997 pass, 0 fail, 1 skipped; `npm run build:production` ok.

## 3. Tam Kaldığımız Yer (Next Exact Step)
1. Nothing pending from the reply-draft release. Watch how the office uses the drafts before deciding on any automatic student reply (owner).
2. Backlog in `.agent/TASKS.md`: `INEFFECTIVE_DYNAMIC_IMPORT` warning, the two CI-only checks, the reply-draft rules docs page, stale `docs/README.md` line 13 (owner).

## 4. Denenip Başarısız Olanlar (Tekrar Etme)
- `getPlatformProxy` from `wrangler` for scripted local D1 access picked a different local database file and tried a remote AI connection. Do not use it. Use Node's built-in `node:sqlite` with a minimal D1 adapter against the local sqlite file.
- `agy --print --model X "prompt"` fails; use `agy --model X --mode accept-edits --print="<prompt>"`.
- macOS has no `timeout` command.
- Reference-looking seed codes containing `0`/`1` are rejected by `isValidApplicationReference` (`[2-9A-HJKMNP-Z]`).
- Do not run `wrangler d1 execute` without `--local` (would hit remote).

## 5. Son Test / Doğrulama Çıktısı (2026-12-16, `agent/ofis-olcum-docs-evrak-pdf`)
- `npm test`: 3039 tests, 3038 pass, 0 fail, 1 skipped
- `npm run build:production`: ok (594ms, zero `INEFFECTIVE_DYNAMIC_IMPORT` warnings)
- Not run on this branch yet: scanner/print-agent Python tests, `test:receipt-stability`, `npm audit`, any remote/dry-run command.

## 6. BLOCKED
- None.
