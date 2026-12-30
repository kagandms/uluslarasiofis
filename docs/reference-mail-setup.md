# Başvuru numarası e-postası: kurulum rehberi

Durum: taslak ve kurtarma e-postaları tek dilli gönderim, gönderici kimliği (`name`/`REPLY_TO`) ve 70/30 kota ayrımı için güncellendi (2026-11-16). Canlı Apps Script dağıtımı, Worker secret'ları ve teslim edilebilirlik testleri kullanıcı tarafından yapılacaktır.

## Gönderim yolu (2026-12-22)

Başvuru numarası ve hatırlatma e-postalarının ana yolu Cloudflare Email Sending'dir (`EMAIL` bağlaması ve `MAIL_SENDER_ADDRESS`). Aşağıda anlatılan Apps Script/Gmail yolu yedektir:

- Cloudflare limit, plan, askıya alma veya kurulum nedeniyle kesin ret verirse Gmail kullanılır ve aşağıdaki 70/30 payından düşer. Pay doluysa taslak e-postası kuyrukta bekler.
- Belirsiz sonuçta (ör. zaman aşımı) Gmail'e geçilmez. Taslak e-postası `failed` kalır ve sonraki taslakta yeniden denenir; bu yüzden nadiren aynı numara iki kez gelebilir.
- Alıcı veya içerik kesin reddedilirse kuyruktan yeniden denenmez. Öğrenci adresini düzeltip onay adımından tekrar geçerse yine gönderilir.
- Cloudflare'den giden taslak satırları `application_reference_mails.last_error_code` içinde `via_cloudflare` işareti taşır ve Gmail kotasına sayılmaz. Migration gerekmez.
- Hatırlatmalarda Cloudflare için günlük üst sınır 200'dür. Başvuru başına günde 3 ve IP başına 15 dakikada 5 istek sınırı değişmedi.
- `EMAIL` bağlaması yoksa eski Gmail davranışı aynen sürer. `RESUBMISSION_MAIL_ENABLED` bu iki e-postayı etkilemez.

## Ne yapar

Sistem iki tür başvuru e-postası gönderir:

1. **Taslak / ilk başvuru e-postası:** Öğrenci ilk adımdaki iletişim sorumluluğu onayını işaretleyip "Devam et" dediğinde kayıtlı e-posta adresine başvuru numarası, öğrenci numarası, başvuru türü ve kanonik portal bağlantısı gönderilir. Erişim kodu içermez.
2. **Başvuru numarası hatırlatma e-postası ("Başvuru Numaramı Unuttum"):** Öğrenci ana sayfadan başvuru numarasını istediğinde, aktif başvurusu ve kayıtlı e-postası varsa mevcut başvuru numarası, öğrenci numarası ve kanonik `/basvuruya-devam-et/` bağlantısı gönderilir. Erişim kodu üretilmez, döndürülmez veya gönderilmez; e-postada "siz istemediyseniz yok sayın" ve gereksiz (spam) klasörü uyarısı yer alır.

**Tek dilli gönderim:** Her iki e-posta da öğrencinin istek anındaki arayüz dilinde (`tr`, `en`, `ru`, `tk`, `ar`) tek dilli konu ve tek dilli düz metin gövdeyle gönderilir. Geçerli bir dil bilgisi gelmezse mevcut beş dilli birleşik gövdeye geri dönülür.

Taslak otomatik kaydedildiğinde mail gönderilmez, çünkü öğrenci henüz e-postayı düzeltebilir ve onay vermemiş olabilir. Gönderim yalnızca onay adımında veya kurtarma isteğinde yapılır. Mail Cloudflare'den, yedek yolda Google Apps Script üzerinden ofis Google hesabından çıkar. Gönderim başarısız olursa taslak e-postaları `application_reference_mails` tablosunda kalır ve sonraki başvuru gönderimlerinde yeniden denenir. Taslak oluşturma işlemi hiçbir durumda mail hatası yüzünden başarısız olmaz.

## Gönderici ayarları

[`scripts/apps-script/reference-mailer.gs`](../scripts/apps-script/reference-mailer.gs) betiği aşağıdaki gönderici ayarlarını kullanır:

- **Görünen ad (`name`):** `"İstanbul Topkapı Üniversitesi Uluslararası Öğrenci Ofisi"`
- **Yanıt adresi (`replyTo`):** Apps Script **Komut dosyası özellikleri** içindeki `REPLY_TO` özelliğinden okunur (ör. `ofis@example.org`). Koda sabitlenmez ve `noReply` kesinlikle kullanılmaz.
- **Biçim ve kodlama:** Gövde yalnızca düz metin (`text/plain`, UTF-8) olarak gönderilir; HTML gövde, ek dosya veya URL kısaltıcı kullanılmaz. Kiril (`ru`), Arapça (`ar`, RTL) ve Türkmence (`tk`) özel karakterleri korunur.

## Kotalar (Gmail yedek yolu)

- Ücretsiz Gmail hesabında günde 100 alıcı sınırı varsayılır (**doğrulanmamış; Google'ın güncel belgesinden ve Google Workspace seçeneğinin sınırlarından teyit edilmeli**: [Apps Script kotaları](https://developers.google.com/apps-script/quotas)).
- **70/30 kota bölüşümü:** Günlük 100 gönderimlik bütçenin en fazla **70** adedi kayan 24 saatlik pencerede (`application_reference_mails`) ilk kayıt (taslak) e-postalarına, **30** adedi `public_rate_limits` üzerindeki sabit 24 saatlik küresel sayaç (`reference-reminder-mail-daily`) ile başvuru numarası hatırlatma e-postalarına ayrılır. Kotaya ulaşıldığında hatırlatma isteği yine genel `202` yanıtı döner ve e-posta göndermez.
- Taslak e-postalarında günlük limit aşılırsa kayıt `quota_deferred` olarak işaretlenir ve sonraki gönderimde yeniden denenir.

## Kurulum adımları

1. Ofis Google hesabında 2 adımlı doğrulamayı açın.
2. Aynı hesapla yeni bir Apps Script projesi oluşturun. Kod olarak [`scripts/apps-script/reference-mailer.gs`](../scripts/apps-script/reference-mailer.gs) dosyasının içeriğini yapıştırın.
3. Proje ayarları > Komut dosyası özellikleri bölümüne şu iki özelliği ekleyin:
   - `REFERENCE_MAIL_TOKEN`: en az 32 karakterlik rastgele bir değer.
   - `REPLY_TO`: öğrenci yanıtlarının geleceği izlenen ofis e-posta adresi (ör. `ofis@example.org`).
4. Dağıt > Yeni dağıtım > Web uygulaması: "Şu şekilde çalıştır: Ben", "Erişim: Herkes". Oluşan `/exec` adresini kopyalayın.
5. Worker secret'larını ayarlayın (değerleri repoya veya sohbete yazmayın):
   - `REFERENCE_MAIL_ENDPOINT`: `/exec` adresi
   - `REFERENCE_MAIL_TOKEN`: adım 3'teki değerin aynısı
6. Production migration'ı uygulayın: `npm run db:migrate:production` (migration `0042_application_reference_mails.sql`).
7. Kodu canlıya almadan önce test adresleriyle uçtan uca deneyin ve teslim edilebilirlik matrisini doldurun.

Secret'lar tanımlı değilse mail sessizce atlanır ve başvuru normal şekilde tamamlanır.

## Belge yeniden yükleme e-postası (Cloudflare, yedek Gmail)

Durum (2026-12-22): **açık**. Worker ayarları panelde yapıldı ve `wrangler.jsonc` ile eşitlendi; aynı gün sentetik başvuruyla (yerel veritabanı, gerçek Cloudflare gönderimi) Gmail gelen kutusuna ulaştığı görüldü. Canlı yetkili ekranından başlayan 4. adım henüz yapılmadı. Migration gerekmez. Cloudflare bilgileri aynı tarihte resmî [Email Service belgelerinden](https://developers.cloudflare.com/email-service/) okundu.

### Ne yapar

- Personel başvurudaki bir belgeyi yeniden istediğinde öğrencinin kayıtlı adresine tek dilli, düz metin bir bilgilendirme gider. İçerik yalnızca "belge yeniden yüklenmeli" bilgisi ve `/basvurum/` bağlantısıdır; belge adı, personel notu, pasaport bilgisi ve erişim kodu yoktur.
- Dil: öğrencinin WhatsApp izninde seçtiği dil, yoksa uyruğuna göre önerilen dil, o da bilinmiyorsa İngilizce.
- Başvuru başına 24 saatte en fazla bir e-posta gider. E-posta hatası personelin işlemini bozmaz veya bekletmez.
- Ana yol Cloudflare Email Sending'dir. Cloudflare limit, plan, askıya alma veya kurulum hatasıyla kesin ret verirse mevcut Gmail/Apps Script yolu kullanılır. Zaman aşımı gibi belirsiz sonuçta ikinci kez gönderilmez.
- Gmail yedeği taslak e-postalarının günlük 70'lik payından düşer ve toplam 65'e ulaşınca durur; hatırlatmalara ayrılan 30'a dokunmaz.
- Adres ve gövde saklanmaz, loglanmaz. `public_rate_limits` tablosunda başvuru kimliğinin özeti ve gönderim zamanı tutulur. İki kanal da kesin reddederse e-posta kuyruğa alınmaz; sonraki yeniden isteme işleminde tekrar denenir.

Gönderici `src/server/services/mailSender.js` içindedir; taslak ve hatırlatma e-postaları da aynı işlevi kullanır.

### Açma adımları (sahip yapar)

Kod önce kapalı hâliyle yayınlanır. Yayın denetimi canlı ayarların `wrangler.jsonc` ile birebir aynı olmasını istediği için 2. ve 3. adım arasında başka yayın yapılmamalıdır.

1. **Alan adı (yapıldı, 2026-12-22):** Cloudflare panelinde **Compute > Email Service > Email Sending > Onboard Domain** yolundan `topkapiunigoc.com` alan adını ekleyin. DNS kayıtlarını Cloudflare ekler. Workers Paid planı gerekir; Free planda yalnızca doğrulanmış adreslere gönderilebilir. DMARC kaydı yoksa `p=reject` politikası eklenir; bu alan adından e-posta gönderen başka bir servis varsa önce onu kontrol edin.
2. **Worker ayarları (yapıldı, 2026-12-22):** `goc` Worker'ında **Settings > Bindings** altına `EMAIL` adlı "Send email" bağlaması, değişkenlere şunları ekleyin:
   - `MAIL_SENDER_ADDRESS`: alan adındaki gönderici adresi, ör. `bildirim@topkapiunigoc.com`
   - `MAIL_REPLY_TO`: yanıtların geleceği, takip edilen ofis adresi
   - `RESUBMISSION_MAIL_ENABLED`: `true`
3. **Yapılandırma kaydı (yapıldı, 2026-12-22):** Aynı değerler `wrangler.jsonc` içinde `env.production` altına yazılır (`"send_email": [{ "name": "EMAIL" }]` ve üç `vars` değeri) ve `docs/manual-production-release.md` içindeki yapılandırma değişikliği yolu izlenir.
4. **Deneme:** Gerçek öğrenci kullanmadan, kendi e-posta adresinizle açtığınız deneme başvurusunda bir belgeyi yeniden isteyin. Sonucu **Email Sending > Activity log** ekranından ve gelen kutusundan kontrol edin.

Kapatmak için `RESUBMISSION_MAIL_ENABLED` değerini `false` yapın ve `wrangler.jsonc` ile eşitleyin.

## Göç İdaresi e-postası (Cloudflare)

Durum (2026-12-29): `wrangler.jsonc` içinde yalnız `env.production` için açık yazılı; canlı değişken eklenmedi, kod yayınlanmadı, gerçek gönderim denenmedi. Migration gerekmez.

- Başvuru `sent_to_migration` olunca "Başvurunuz Göç İdaresine iletildi" cümlesi ve başvuru numarası gider. Başka bilgi veya bağlantı yoktur. Diğer durumlarda e-posta gitmez; onayı Göç İdaresi kendisi bildirir (sahip kararı, 2026-12-29).
- Her başvuruya bir kez gider. Bu duruma daha önce geçmiş kayda (denetim kaydına göre) ve geri alma işlemlerinde gönderilmez. Beklerken durum değiştiyse, örneğin başvuru onaylandıysa, e-posta atlanır.
- Personelin tekli durum değişikliğinde ve toplu GöçNet/YÖKSİS eşitlemesinde çalışır. Fiziksel başvuruda e-posta adresi ve ITU kodu olmadığı için gönderilmez.
- Kuyruk `notifications` / `notification_outbox` tablolarındadır (`is_manual = 0`); adres ve gövde saklanmaz. Sınır veya kesin ret sonrası 5 dakikalık zamanlanmış çalışma yeniden dener; belirsiz sonuç yinelenmez.
- Günde en fazla 100 e-posta gider, kalanı bekler. Gmail yedeği kullanılmaz; böylece numara ve hatırlatma e-postalarının payına dokunmaz.
- **Açmak için:** Bu ayarı içeren sürümün `preflight` adımından hemen önce, Cloudflare panelinde `goc` Worker'ına (**Settings > Variables and Secrets**) `MIGRATION_MAIL_ENABLED` adlı **Text** değişkenini `true` değeriyle ekleyin. Yayın denetimi canlı ayarların `wrangler.jsonc` ile aynı olmasını ister: değişken yokken bu sürüm, değişken varken ayarı içermeyen eski bir sürüm yayınlanamaz. O an canlı olan kod bu adı tanımaz, e-posta göndermez. Kapalıyken yapılan geçişler için sonradan e-posta gitmez.
- **Kapatmak için:** Panelde değeri `false` yapın; gönderim o anda durur. Sonraki yayından önce `wrangler.jsonc` ile eşitleyin.

### Sınırlar

- Workers Paid ayda 3.000 e-postayı içerir, sonrası 1.000 e-posta başına 0,35 ABD dolarıdır. Yeni hesaplarda günlük limit düşük başlar ve sayı belgede yazmaz; yaz döneminden önce **Settings > Limits > Request increase** ile artış istenebilir.
- Gönderilen e-posta sayısı ve tahmini ek ücret yetkili ekranındaki Cloudflare kartında görünür; sayı Cloudflare'den gelir ve hiçbir e-postayı durdurmaz. Bkz. [Cloudflare kullanım kartı](cloudflare-usage-card.md).
- Günlük limit dolduğunda kayıt `mail_not_sent` ve `E_DAILY_LIMIT_EXCEEDED` olarak Worker loglarında görünür.

## Teslim edilebilirlik ve spam kontrolü

Canlıya geçiş öncesinde Gmail, Outlook/Hotmail, Yandex, Mail.ru, iCloud ve bir Türk e-posta sağlayıcısında `tr`, `ru` ve `ar` dilleri için gelen kutusu / spam / SPF / DKIM / DMARC sonuçları ölçülmelidir. Tam kontrol listesi, içerik kuralları, `topkapiunigoc.com` DNS önerileri ve boş sonuç tablosu için bkz.:

- [E-posta teslim edilebilirlik ve spam kontrol listesi](2026-11-16-reference-mail-deliverability-checklist.md)

## Güvenlik notları

- Taslak e-postası yalnızca başvuru numarası, öğrenci numarası, başvuru türü ve kanonik portal bağlantısını içerir; erişim kodu ve pasaport bilgisi içermez.
- Hatırlatma e-postası yalnızca mevcut başvuru numarasını, öğrenci numarasını ve kanonik `/basvuruya-devam-et/` bağlantısını içerir; erişim kodu ve pasaport bilgisi içermez.
- Mail adresi ve mail gövdesi veritabanına kaydedilmez. Tabloda yalnızca durum, deneme sayısı ve hata kodu tutulur.
- Apps Script URL'si, token ve `REPLY_TO` değeri repoya yazılmaz. Token sızarsa Apps Script'te yeni bir token üretin ve iki tarafı da güncelleyin.

## Bilinen sınırlar

- Hatırlatma maili (taslak tamamlanmadıysa) henüz yok. Zamanlı görev için cron ayarı gerekir ve ayrı onay ister.
- Mail adresini öğrenci yanlış yazarsa mail ulaşmaz. Bu öğrencinin sorumluluğundadır.

- Aynı başvuru için birden fazla gönderim aynı anda çalışırsa çift mail gönderilebilir. Başvuru tek seferlik gönderildiği için bu pratikte beklenmez.
- Kota aşımı ya da hata durumunda tekrar deneme yalnızca sonraki başvuru gönderimlerinde yapılır. Hiç başvuru gelmezse bekleyen mailler gönderilmez. Zamanlı bir yeniden deneme eklenebilir, ama `wrangler.jsonc` cron ayarına dokunulması gerekir.
