import { createTopi, ensureTopiStyles } from './topiMascot.js';

// "Devam et" ile başvuru numarası oluştuğu anda gösterilir: Topi öğrenciden numarayı kaydetmesini ister.
const NOTICE_MESSAGES = Object.freeze({
    tr: {
        title: 'Başvuru numaranız oluşturuldu',
        lead: 'Merhaba, ben Topi! Başvuru numaranızı şimdi güvenli bir yere kaydetmenizi öneririm.',
        steps: [
            'Bu ekranın görüntüsünü alın ya da numarayı kopyalayıp not edin.',
            'Numara aynı zamanda {email} adresine gönderildi. Birkaç dakika içinde gelmezse Spam klasörüne bakın.',
            'Numarayı kaybederseniz başvurunuza devam etmek ve durumunu görmek için ofisle iletişime geçmeniz gerekebilir.'
        ],
        copy: 'Numarayı kopyala', copied: 'Kopyalandı', confirm: 'Kaydettim, devam et', numberLabel: 'Başvuru numaranız'
    },
    en: {
        title: 'Your application number is ready',
        lead: 'Hi, I am Topi! I recommend saving your application number somewhere safe right now.',
        steps: [
            'Take a screenshot of this screen, or copy the number and write it down.',
            'The number was also sent to {email}. If it does not arrive within a few minutes, check your Spam folder.',
            'If you lose it, you may need to contact the office to continue your application or see its status.'
        ],
        copy: 'Copy number', copied: 'Copied', confirm: 'I saved it, continue', numberLabel: 'Your application number'
    },
    ru: {
        title: 'Номер вашей заявки создан',
        lead: 'Здравствуйте, я Топи! Рекомендую сразу сохранить номер заявки в надёжном месте.',
        steps: [
            'Сделайте снимок этого экрана или скопируйте номер и запишите его.',
            'Номер также отправлен на адрес {email}. Если письмо не придёт в течение нескольких минут, проверьте папку «Спам».',
            'Если вы потеряете номер, для продолжения заявки и просмотра её статуса может потребоваться обратиться в офис.'
        ],
        copy: 'Скопировать номер', copied: 'Скопировано', confirm: 'Я сохранил(а), продолжить', numberLabel: 'Номер вашей заявки'
    },
    tk: {
        title: 'Arza belgiňiz döredildi',
        lead: 'Salam, men Topi! Arza belgiňizi häzir ygtybarly ýerde saklamagyňyzy maslahat berýärin.',
        steps: [
            'Bu ekranyň suratyny alyň ýa-da belgini göçürip ýazyp goýuň.',
            'Belgi şeýle hem {email} salgysyna iberildi. Birnäçe minudyň içinde gelmese, «Spam» bukjasyna serediň.',
            'Belgini ýitirseňiz, arzaňyza dowam etmek we ýagdaýyny görmek üçin ofis bilen habarlaşmagyňyz gerek bolup biler.'
        ],
        copy: 'Belgini göçür', copied: 'Göçürildi', confirm: 'Sakladym, dowam et', numberLabel: 'Arza belgiňiz'
    },
    ar: {
        title: 'تم إنشاء رقم طلبك',
        lead: 'مرحباً، أنا توبي! أنصحك بحفظ رقم طلبك الآن في مكان آمن.',
        steps: [
            'التقط لقطة شاشة لهذه الصفحة أو انسخ الرقم ودوّنه.',
            'أُرسل الرقم أيضاً إلى {email}. إذا لم يصل خلال دقائق فتحقق من مجلد الرسائل غير المرغوب فيها.',
            'إذا فقدت الرقم فقد تحتاج إلى التواصل مع المكتب لمتابعة طلبك أو معرفة حالته.'
        ],
        copy: 'نسخ الرقم', copied: 'تم النسخ', confirm: 'حفظته، متابعة', numberLabel: 'رقم طلبك'
    }
});

// Başvuru başarıyla gönderildiğinde gösterilir: Topi tebrik eder, numarayı hatırlatır ve değerlendirme ister.
const SUBMISSION_NOTICE_MESSAGES = Object.freeze({
    tr: {
        badge: 'Başvuru tamamlandı',
        title: 'Başvurunuz başarıyla tamamlandı!',
        lead: 'Başvurunuz ofisimize ulaştı. Takip kodunuzu saklayın.',
        nextSteps: [
            'Başka işlem gerekmez; evraklarınız sizde kalır.',
            'Mesajlarınızı takip edip haftada birkaç kez ana sayfadaki «Başvurumu Sorgula» bölümünden kodunuz ve öğrenci numaranızla durumunuzu kontrol edin.'
        ],
        thanksTitle: 'Değerlendirmeniz için teşekkürler!',
        thanksBody: 'Görüşleriniz bize ulaştı; sistemimizi geliştirmek için mutlaka dikkate alınacaktır.',
        editRating: 'Değerlendirmeyi düzenle',
        numberLabel: 'Başvuru numaranız', studentNumber: 'Öğrenci no', copy: 'Kopyala', copied: 'Kopyalandı',
        rate: 'Değerlendirme bırak', close: 'Ana sayfaya dön', done: 'Tamam'
    },
    en: {
        badge: 'Application complete',
        title: 'Your application is complete!',
        lead: 'Your application reached our office. Keep your tracking code safe.',
        nextSteps: [
            'No further action is needed; keep your original documents.',
            'Check your messages and visit "Track My Application" on the home page a few times a week with your code and student number.'
        ],
        thanksTitle: 'Thank you for your feedback!',
        thanksBody: 'We received your feedback and will carefully consider it to improve our system.',
        editRating: 'Edit feedback',
        numberLabel: 'Your application number', studentNumber: 'Student no', copy: 'Copy', copied: 'Copied',
        rate: 'Leave a rating', close: 'Back to home', done: 'Done'
    },
    ru: {
        badge: 'Заявка завершена',
        title: 'Ваша заявка успешно завершена!',
        lead: 'Ваша заявка поступила в офис. Сохраните код отслеживания.',
        nextSteps: [
            'Больше ничего делать не нужно; документы остаются у вас.',
            'Следите за сообщениями и пару раз в неделю проверяйте статус в разделе «Проверить заявку» на главной странице по коду и номеру студента.'
        ],
        thanksTitle: 'Спасибо за ваш отзыв!',
        thanksBody: 'Мы получили ваш отзыв и обязательно учтём его для улучшения системы.',
        editRating: 'Изменить отзыв',
        numberLabel: 'Номер вашей заявки', studentNumber: 'Номер студента', copy: 'Копировать', copied: 'Скопировано',
        rate: 'Оставить отзыв', close: 'На главную', done: 'Готово'
    },
    tk: {
        badge: 'Arza tamamlandy',
        title: 'Arzaňyz üstünlikli tamamlandy!',
        lead: 'Arzaňyz ofisimize ýetdi. Yzarlaýyş koduňyzy saklaň.',
        nextSteps: [
            'Başga amal gerek däl; resminamalaryňyz özüňizde galar.',
            'Habarlaryňyzy yzarlaň we hepdede birnäçe gezek baş sahypadaky «Arzamy Barla» bölüminden koduňyz we talyp belgiňiz bilen ýagdaýyňyzy barlaň.'
        ],
        thanksTitle: 'Pikiriňiz üçin sag boluň!',
        thanksBody: 'Pikiriňiz bize gowuşdy; ulgamymyzy kämilleşdirmek üçin hökman göz öňünde tutular.',
        editRating: 'Pikiri üýtget',
        numberLabel: 'Arza belgiňiz', studentNumber: 'Talyp belgisi', copy: 'Göçür', copied: 'Göçürildi',
        rate: 'Baha ber', close: 'Baş sahypa dolan', done: 'Bolýar'
    },
    ar: {
        badge: 'اكتمل الطلب',
        title: 'تم إكمال طلبك بنجاح!',
        lead: 'وصل طلبك إلى مكتبنا. احتفظ برمز المتابعة.',
        nextSteps: [
            'لا حاجة لأي إجراء آخر؛ احتفظ بمستنداتك معك.',
            'تابع رسائلك وتحقق عدة مرات أسبوعياً من قسم «الاستعلام عن طلبي» في الصفحة الرئيسية برمزك ورقم الطالب.'
        ],
        thanksTitle: 'شكراً لتقييمك!',
        thanksBody: 'وصلنا تقييمك وسنأخذه بعين الاعتبار لتطوير نظامنا.',
        editRating: 'تعديل التقييم',
        numberLabel: 'رقم طلبك', studentNumber: 'رقم الطالب', copy: 'نسخ', copied: 'تم النسخ',
        rate: 'اترك تقييماً', close: 'العودة للرئيسية', done: 'حسناً'
    }
});

const STYLE_ID = 'reference-number-notice-styles';
const STYLES = `
.reference-notice-overlay{position:fixed;inset:0;z-index:1001;display:grid;place-items:center;padding:1rem;
  background:rgba(36,27,34,.48);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);
  animation:referenceNoticeOverlayIn 340ms cubic-bezier(.22,1,.36,1) both}
@keyframes referenceNoticeOverlayIn{from{opacity:0;background:rgba(36,27,34,0)}to{opacity:1;background:rgba(36,27,34,.48)}}
@keyframes referenceNoticeCardIn{from{opacity:0;transform:translateY(16px) scale(.975)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes submissionBadgeIn{from{opacity:0;transform:translateY(4px) scale(.96)}to{opacity:1;transform:none}}
.reference-notice-card{animation:referenceNoticeCardIn 420ms cubic-bezier(.22,1,.36,1) 90ms both;display:grid;gap:.85rem;width:min(30rem,100%);max-height:92vh;overflow:auto;padding:1.5rem;
  background:#fff;border:1px solid var(--public-burgundy-border,#e2c0c8);border-radius:1rem;
  box-shadow:0 16px 40px rgba(36,27,34,.28)}
.reference-notice-head{display:flex;align-items:center;gap:.75rem}
.reference-notice-title{margin:0;font-size:1.2rem;color:var(--public-burgundy,#7e1830)}
.reference-notice-lead{margin:0;line-height:1.45}
.reference-notice-number{margin:0;padding:.75rem 1rem;text-align:center;font-size:1.5rem;font-weight:700;letter-spacing:.06em;
  background:var(--public-burgundy-soft,#fbf2f4);border:2px dashed var(--public-burgundy,#7e1830);border-radius:.75rem;
  user-select:all}
.reference-notice-label{display:block;margin-bottom:.2rem;font-size:.78rem;font-weight:600;letter-spacing:.02em;color:#5f6b7a}
.reference-notice-steps{margin:0;padding-inline-start:1.25rem;display:grid;gap:.4rem;line-height:1.4}
.reference-notice-actions{display:flex;flex-wrap:wrap;gap:.6rem}
.reference-notice-steps li:last-child{padding-inline-start:.15rem;font-weight:600;color:var(--public-burgundy,#7e1830)}
.reference-notice-card.submission-notice-card{display:flex;flex-direction:column;gap:0;width:min(35rem,100%);max-height:94vh;padding:0;overflow:hidden}
.submission-notice-hero{display:flex;align-items:center;gap:1rem;padding:.9rem 1.25rem;flex-shrink:0;
  background:linear-gradient(135deg,#ecfdf5 0%,#d1fae5 100%);border-bottom:1px solid #a7f3d0}
.submission-notice-hero-text{display:grid;gap:.35rem;justify-items:start;min-width:0}
.submission-notice-badge{display:inline-flex;align-items:center;gap:.35rem;padding:.2rem .65rem;background:#15803d;color:#fff;
  border-radius:999px;font-size:.74rem;font-weight:700;letter-spacing:.04em;text-transform:uppercase;
  animation:submissionBadgeIn 360ms cubic-bezier(.22,1,.36,1) 200ms both}
.submission-notice-badge svg{width:.9rem;height:.9rem;flex:none}
.submission-notice-title{margin:0;color:#065f46;font-size:1.32rem;font-weight:800;line-height:1.2}
.submission-notice-lead{margin:0;color:#064e3b;font-size:.92rem;line-height:1.4}
.submission-notice-body{display:grid;flex:1 1 auto;min-height:0;gap:.5rem;padding:.7rem 1.25rem;overflow-y:auto}
.submission-notice-code-row{display:flex;align-items:center;justify-content:space-between;gap:.75rem;padding:.65rem .9rem;
  background:var(--public-burgundy-soft,#fbf2f4);border:2px dashed var(--public-burgundy,#7e1830);border-radius:.75rem}
.submission-notice-code-row .reference-notice-label{margin:0}
.submission-notice-code{margin:0;font-size:1.3rem;font-weight:700;letter-spacing:.06em;user-select:all;overflow-wrap:anywhere}
.submission-notice-next{margin:0;display:grid;gap:.25rem;list-style:none;font-size:.82rem;line-height:1.38;padding:.55rem .75rem;
  border-radius:.65rem;background:#f8faf9;border:1px solid #d9ebe2;color:#334155}
.submission-notice-next li{position:relative;padding-inline-start:1rem}
.submission-notice-next li::before{content:"";position:absolute;inset-inline-start:.1rem;top:.5em;width:.4rem;height:.4rem;border-radius:50%;background:#15803d}
.submission-notice-rating .application-rating.is-compact{gap:.35rem;padding:.65rem .85rem;margin-block:0}
.submission-notice-rating .application-rating.is-compact h4{font-size:.98rem}
.submission-notice-rating .application-rating.is-compact .application-rating-intro{display:none}
@keyframes submissionThanksIn{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
.submission-notice-thanks{display:grid;grid-template-columns:auto 1fr;align-items:center;gap:.5rem .85rem;padding:.9rem 1rem;
  background:linear-gradient(135deg,#f0fdf4 0%,#fffbf8 100%);border:1px solid #bbf7d0;border-radius:.75rem;
  animation:submissionThanksIn 320ms cubic-bezier(.22,1,.36,1) both}
.submission-notice-rating [hidden]{display:none !important}
.submission-notice-thanks-text{display:grid;gap:.2rem;min-width:0}
.submission-notice-thanks-title{margin:0;font-size:1.02rem;font-weight:800;color:#065f46}
.submission-notice-thanks-body{margin:0;font-size:.86rem;line-height:1.4;color:#334155}
.submission-notice-thanks-edit{grid-column:1 / -1;justify-self:start;padding:0;border:0;background:none;cursor:pointer;
  font:inherit;font-size:.8rem;color:var(--public-burgundy,#7e1830);text-decoration:underline}
.submission-notice-pdf .application-pdf-required-note{display:none}
.submission-notice-pdf .application-pdf-download-control{display:grid;gap:.3rem}
.submission-notice-pdf [data-action="download-application-pdf"]{width:100%;justify-content:center}
.submission-notice-rating .application-rating.is-compact .rating-stars-control{--rating-star-size:1.85rem}
.submission-notice-rating .application-rating.is-compact textarea{min-height:3.1rem}
.submission-notice-rating .application-rating.is-compact h4,
.submission-notice-rating .application-rating.is-compact p{margin-block:.25rem}
.submission-notice-footer{flex-shrink:0;display:flex;justify-content:flex-end;gap:.6rem;flex-wrap:wrap;padding:.65rem 1.25rem;border-top:1px solid #f0e4e7;background:#fff}
.submission-notice-student{display:block;margin-top:.15rem;font-size:.76rem;color:#5f6b7a}
.submission-notice-callout-slot .submission-notification-callout{margin:0;padding:0 .15rem;font-size:.78rem;line-height:1.4;color:#5f6b7a;text-transform:none}
.reference-notice-card.submission-notice-card.is-inline{max-height:none;width:min(40rem,100%);margin:0 auto;overflow:hidden;
  box-shadow:0 10px 30px rgba(36,27,34,.08)}
.is-inline .submission-notice-body{overflow:visible}
.is-inline .submission-notice-footer{justify-content:space-between;align-items:center}
.is-inline .submission-notice-footer .application-button{text-transform:none}
.is-inline .submission-notice-track-link{text-decoration:none}
.reference-notice-card.submission-notice-card.is-popup{max-height:calc(100vh - 1rem);max-height:calc(100dvh - 1rem)}
.is-popup .application-rating.is-compact .rating-status:empty{display:none}
.is-popup .application-rating.is-compact .rating-stars-control{--rating-star-size:2.3rem;justify-self:center}
.is-popup .application-rating.is-compact .rating-value,.is-popup .application-rating.is-compact .rating-counter,
.is-popup .application-rating.is-compact .rating-feedback span{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.is-popup .application-rating.is-compact{position:relative}
.is-popup .application-rating.is-compact .rating-submit{justify-self:stretch}
.is-popup .application-rating.is-compact textarea{min-height:2.3rem;height:2.6rem;padding-block:.45rem}
.is-popup .application-rating.is-compact h4{text-align:center}
@media (prefers-reduced-motion: reduce){
  .reference-notice-overlay,.reference-notice-card,.submission-notice-badge,.submission-notice-thanks{animation:none !important}
}
@media (max-width:520px){
  .submission-notice-hero{padding:1rem}.submission-notice-body{padding:1rem}
  .submission-notice-code-row{flex-wrap:wrap}.submission-notice-footer{padding:.65rem 1rem}.submission-notice-footer .application-button{width:100%}
  .reference-notice-overlay.is-popup-overlay{padding:.5rem .75rem}
  .is-popup .submission-notice-badge{display:none}
  .is-popup .submission-notice-hero{gap:.7rem;padding:.65rem .85rem}.is-popup .submission-notice-title{font-size:1.12rem}
  .is-popup .submission-notice-hero-text{gap:.25rem}.is-popup .submission-notice-lead{font-size:.84rem;line-height:1.3}
  .is-popup .submission-notice-body{padding:.65rem .85rem}.is-popup .submission-notice-footer{padding:.55rem .85rem}
  .is-popup .submission-notice-code-row{flex-wrap:nowrap;padding:.45rem .7rem}.is-popup .submission-notice-code{font-size:1.08rem;letter-spacing:.03em}
}
`;

/**
 * E-posta adresini kısmen gizler (`a***@alan.com`).
 * @param {string} email E-posta adresi.
 * @returns {string} Maskelenmiş adres; geçersizse boş metin.
 */
export function maskEmailForNotice(email) {
    const text = String(email || '').trim();
    const at = text.lastIndexOf('@');
    if (at < 1) return '';
    return `${text[0]}***${text.slice(at)}`;
}

function ensureStyles(document) {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLES;
    document.head.append(style);
}

/**
 * Başvuru numarası oluştuğunda Topi'nin "numaranızı kaydedin" penceresini açar.
 * @param {Document} document Sayfa belgesi.
 * @param {{referenceNumber: string, email?: string, locale?: string, onClose?: () => void}} options Numara, e-posta, dil ve kapanış işlevi.
 * @returns {{close: () => void}|null} Pencereyi kapatma tutamacı; numara yoksa `null`.
 */
export function showReferenceNumberNotice(document, { referenceNumber, email = '', locale = 'tr', onClose } = {}) {
    if (!document?.body || !referenceNumber) return null;
    const texts = NOTICE_MESSAGES[locale] || NOTICE_MESSAGES.tr;
    ensureStyles(document);
    ensureTopiStyles(document);
    const overlay = document.createElement('div');
    overlay.className = 'reference-notice-overlay';
    overlay.dataset.referenceNotice = 'true';
    overlay.dir = locale === 'ar' ? 'rtl' : 'ltr';
    const card = document.createElement('div');
    card.className = 'reference-notice-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');

    const head = document.createElement('div');
    head.className = 'reference-notice-head';
    const title = document.createElement('h2');
    title.className = 'reference-notice-title';
    title.id = 'reference-notice-title';
    title.textContent = texts.title;
    card.setAttribute('aria-labelledby', title.id);
    head.append(createTopi(document, { state: 'understood', size: 64 }), title);

    const lead = document.createElement('p');
    lead.className = 'reference-notice-lead';
    lead.textContent = texts.lead;

    const numberWrap = document.createElement('div');
    const label = document.createElement('span');
    label.className = 'reference-notice-label';
    label.textContent = texts.numberLabel;
    const number = document.createElement('p');
    number.className = 'reference-notice-number';
    number.dataset.referenceNoticeNumber = 'true';
    number.dir = 'ltr';
    number.textContent = referenceNumber;
    numberWrap.append(label, number);

    const maskedEmail = maskEmailForNotice(email);
    const list = document.createElement('ul');
    list.className = 'reference-notice-steps';
    texts.steps.forEach((step) => {
        // E-posta bilinmiyorsa e-posta cümlesi çıkarılır.
        if (step.includes('{email}') && !maskedEmail) return;
        const item = document.createElement('li');
        item.textContent = step.replace('{email}', maskedEmail);
        list.append(item);
    });

    const actions = document.createElement('div');
    actions.className = 'reference-notice-actions';
    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'application-button';
    copyButton.textContent = texts.copy;
    copyButton.addEventListener('click', async () => {
        try {
            await document.defaultView?.navigator?.clipboard?.writeText(referenceNumber);
            copyButton.textContent = texts.copied;
        } catch {
            // Kopyalama engellenirse numara zaten seçilebilir ve görünür durumdadır.
        }
    });
    const confirmButton = document.createElement('button');
    confirmButton.type = 'button';
    confirmButton.className = 'application-button application-button-primary';
    confirmButton.dataset.referenceNoticeConfirm = 'true';
    confirmButton.textContent = texts.confirm;
    actions.append(copyButton, confirmButton);

    card.append(head, lead, numberWrap, list, actions);
    overlay.append(card);
    document.body.append(overlay);
    confirmButton.focus();

    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        overlay.remove();
        onClose?.();
    }
    confirmButton.addEventListener('click', close);
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') close();
    });
    return { close };
}

/**
 * Topi'nin başvuru tamamlandı kartını üretir; sayfa içine (`inline`) ya da açılır pencereye yerleştirilebilir.
 * @param {Document} document Sayfa belgesi.
 * @param {object} [options] Kart seçenekleri.
 * @param {string} [options.referenceNumber] Takip kodu; boşsa kod satırı gösterilmez.
 * @param {string} [options.studentNumber] Öğrenci numarası; verilirse kodun altında küçük bir satır olarak gösterilir.
 * @param {string} [options.studentNumberLabel] Öğrenci numarası etiketi; boşsa dile göre varsayılan kullanılır.
 * @param {string} [options.locale] Arayüz dili.
 * @param {boolean} [options.inline] Doğruysa kart sayfa içinde, pencere olmadan çizilir.
 * @param {boolean} [options.compact] Doğruysa kart telefonda kaydırmadan sığacak kısa pencere düzeninde çizilir; ayrıntılar arkadaki sayfada kalır.
 * @param {HTMLElement|null} [options.pdfControl] Gömülü PDF indirme denetimi.
 * @param {HTMLElement|null} [options.ratingSection] Gömülü değerlendirme bölümü.
 * @param {HTMLElement|null} [options.notificationCallout] Değerlendirmenin altında sessiz bir not olarak gösterilen öğe.
 * @param {string} [options.trackingHref] Takip bağlantısı (yalnız `inline` kipinde).
 * @param {string} [options.trackingLabel] Takip bağlantısı metni; boşsa bağlantı gösterilmez.
 * @param {() => void} [options.onGoToRating] Yedek "değerlendirme bırak" düğmesi işlevi.
 * @param {() => void} [options.onGoHome] "Ana sayfaya dön" düğmesi işlevi.
 * @returns {{card: HTMLElement, showRatingThankYou: () => void, closeButton: HTMLElement, rateButton: HTMLElement|null}} Kart ve tutamaçlar.
 */
export function createSubmissionSuccessCard(document, {
    referenceNumber = '', studentNumber = '', studentNumberLabel = '', locale = 'tr', inline = false, compact = false, pdfControl = null,
    ratingSection = null, notificationCallout = null, trackingHref = '/basvurum/', trackingLabel = '',
    onGoToRating, onGoHome
} = {}) {
    const texts = SUBMISSION_NOTICE_MESSAGES[locale] || SUBMISSION_NOTICE_MESSAGES.tr;
    ensureStyles(document);
    ensureTopiStyles(document);
    const card = document.createElement('div');
    card.className = `reference-notice-card submission-notice-card${inline ? ' is-inline' : ''}${compact ? ' is-popup' : ''}`;
    if (inline) {
        card.dataset.submissionNotice = 'true';
        card.dir = locale === 'ar' ? 'rtl' : 'ltr';
        card.setAttribute('role', 'status');
        card.tabIndex = -1;
    } else {
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-modal', 'true');
    }

    const hero = document.createElement('div');
    hero.className = 'submission-notice-hero';
    const heroText = document.createElement('div');
    heroText.className = 'submission-notice-hero-text';
    const badge = document.createElement('span');
    badge.className = 'submission-notice-badge';
    badge.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M4 10.5l4 4 8-9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    badge.append(document.createTextNode(texts.badge));
    const title = document.createElement('h2');
    title.className = 'submission-notice-title';
    title.id = compact ? 'submission-notice-popup-title' : 'submission-notice-title';
    title.textContent = texts.title;
    card.setAttribute('aria-labelledby', title.id);
    const lead = document.createElement('p');
    lead.className = 'submission-notice-lead';
    lead.textContent = texts.lead;
    heroText.append(badge, title, lead);
    hero.append(createTopi(document, { state: 'understood', size: 62 }), heroText);

    const body = document.createElement('div');
    body.className = 'submission-notice-body';

    let codeRow = null;
    if (referenceNumber) {
        codeRow = document.createElement('div');
        codeRow.className = 'submission-notice-code-row';
        const numberWrap = document.createElement('div');
        const label = document.createElement('span');
        label.className = 'reference-notice-label';
        label.textContent = texts.numberLabel;
        const number = document.createElement('p');
        number.className = 'submission-notice-code';
        number.dataset.submissionNoticeNumber = 'true';
        number.dir = 'ltr';
        number.textContent = referenceNumber;
        numberWrap.append(label, number);
        if (studentNumber) {
            const student = document.createElement('span');
            student.className = 'submission-notice-student';
            student.dataset.submissionNoticeStudent = 'true';
            student.textContent = `${studentNumberLabel || texts.studentNumber}: ${studentNumber}`;
            numberWrap.append(student);
        }
        const copyButton = document.createElement('button');
        copyButton.type = 'button';
        copyButton.className = 'application-button';
        copyButton.dataset.submissionNoticeCopy = 'true';
        copyButton.textContent = texts.copy;
        copyButton.addEventListener('click', async () => {
            try {
                await document.defaultView?.navigator?.clipboard?.writeText(referenceNumber);
                copyButton.textContent = texts.copied;
            } catch {
                // Kopyalama engellenirse numara zaten seçilebilir ve görünür durumdadır.
            }
        });
        codeRow.append(numberWrap, copyButton);
    }

    const nextList = document.createElement('ul');
    nextList.className = 'submission-notice-next';
    texts.nextSteps.forEach((step) => {
        const item = document.createElement('li');
        item.textContent = step;
        nextList.append(item);
    });

    const footer = document.createElement('div');
    footer.className = 'submission-notice-footer';
    if (inline && trackingHref && trackingLabel) {
        const trackLink = document.createElement('a');
        trackLink.className = 'application-button submission-notice-track-link';
        trackLink.href = trackingHref;
        trackLink.dataset.i18n = 'trackingViewAction';
        trackLink.textContent = trackingLabel;
        footer.append(trackLink);
    }
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'application-button application-button-primary';
    closeButton.dataset.submissionNoticeClose = 'true';
    closeButton.textContent = compact ? texts.done : texts.close;
    // Gömülü değerlendirme yoksa, işlev verilmişse yedek bir "değerlendirme bırak" düğmesi gösterilir.
    let rateButton = null;
    if (!ratingSection && onGoToRating) {
        rateButton = document.createElement('button');
        rateButton.type = 'button';
        rateButton.className = 'application-button application-button-primary';
        rateButton.dataset.submissionNoticeRate = 'true';
        rateButton.textContent = texts.rate;
        closeButton.className = 'application-button';
        footer.append(rateButton);
    }
    footer.append(closeButton);

    if (codeRow) body.append(codeRow);
    if (pdfControl) {
        const pdfSlot = document.createElement('div');
        pdfSlot.className = 'submission-notice-pdf';
        pdfSlot.append(pdfControl);
        body.append(pdfSlot);
    }
    // Kısa pencerede sonraki adımlar gösterilmez; aynı metin arkadaki sayfada durur.
    if (!compact) body.append(nextList);
    let ratingSlot = null;
    let thanksCard = null;
    if (ratingSection) {
        ratingSlot = document.createElement('div');
        ratingSlot.className = 'submission-notice-rating';
        ratingSlot.append(ratingSection);
        body.append(ratingSlot);
    }

    function showRatingThankYou() {
        if (!ratingSlot || !ratingSection) return;
        ratingSection.hidden = true;
        if (thanksCard) {
            thanksCard.hidden = false;
            return;
        }
        thanksCard = document.createElement('div');
        thanksCard.className = 'submission-notice-thanks';
        thanksCard.dataset.submissionNoticeThanks = 'true';
        thanksCard.setAttribute('role', 'status');
        thanksCard.setAttribute('aria-live', 'polite');
        const thanksText = document.createElement('div');
        thanksText.className = 'submission-notice-thanks-text';
        const thanksTitle = document.createElement('p');
        thanksTitle.className = 'submission-notice-thanks-title';
        thanksTitle.textContent = texts.thanksTitle;
        const thanksBody = document.createElement('p');
        thanksBody.className = 'submission-notice-thanks-body';
        thanksBody.textContent = texts.thanksBody;
        thanksText.append(thanksTitle, thanksBody);
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'submission-notice-thanks-edit';
        editButton.dataset.submissionNoticeEditRating = 'true';
        editButton.textContent = texts.editRating;
        editButton.addEventListener('click', () => {
            thanksCard.hidden = true;
            ratingSection.hidden = false;
        });
        thanksCard.append(createTopi(document, { state: 'understood', size: 56 }), thanksText, editButton);
        ratingSlot.append(thanksCard);
    }
    if (notificationCallout) {
        const calloutSlot = document.createElement('div');
        calloutSlot.className = 'submission-notice-callout-slot';
        calloutSlot.append(notificationCallout);
        body.append(calloutSlot);
    }
    card.append(hero, body, footer);
    rateButton?.addEventListener('click', () => onGoToRating?.());
    closeButton.addEventListener('click', () => onGoHome?.());
    return { card, showRatingThankYou, closeButton, rateButton };
}

/**
 * Pencere açıkken arkadaki sayfayı kaydırmaya, dokunmaya ve klavye odağına kapatır.
 * @param {Document} document Sayfa belgesi.
 * @returns {() => void} Sayfayı eski hâline döndüren işlev.
 */
function holdPageBehind(document) {
    const heldElements = [...document.body.children].filter((element) => !element.hasAttribute('inert'));
    heldElements.forEach((element) => element.setAttribute('inert', ''));
    const pageStyle = document.documentElement.style;
    const previousOverflow = pageStyle.overflow;
    pageStyle.overflow = 'hidden';
    return () => {
        heldElements.forEach((element) => element.removeAttribute('inert'));
        pageStyle.overflow = previousOverflow;
    };
}

/**
 * Başvuru gönderildiğinde Topi'nin tebrik ve değerlendirme daveti penceresini açar.
 * @param {Document} document Sayfa belgesi.
 * @param {{referenceNumber: string, email?: string, locale?: string, compact?: boolean, pdfControl?: HTMLElement|null, ratingSection?: HTMLElement|null, onGoToRating?: () => void, onGoHome?: () => void, onClose?: () => void}} options Numara, e-posta, dil, PDF indirme denetimi, gömülü değerlendirme bölümü ve işlevler.
 * @returns {{close: () => void, showRatingThankYou: () => void}|null} Pencereyi kapatma ve teşekkür kartını gösterme tutamacı; numara yoksa `null`.
 */
export function showSubmissionSuccessNotice(document, {
    referenceNumber, email = '', locale = 'tr', compact = false, pdfControl = null, ratingSection = null, onGoToRating, onGoHome, onClose
} = {}) {
    if (!document?.body || !referenceNumber) return null;
    const overlay = document.createElement('div');
    overlay.className = `reference-notice-overlay${compact ? ' is-popup-overlay' : ''}`;
    overlay.dataset.submissionNotice = 'true';
    overlay.dir = locale === 'ar' ? 'rtl' : 'ltr';
    let closed = false;
    function close(callback = onClose) {
        if (closed) return;
        closed = true;
        overlay.remove();
        releasePage();
        callback?.();
    }
    const { card, showRatingThankYou, closeButton, rateButton } = createSubmissionSuccessCard(document, {
        referenceNumber, locale, compact, pdfControl, ratingSection,
        onGoToRating: onGoToRating ? () => close(onGoToRating) : undefined,
        // Düğme ana sayfaya döndürür; Escape yalnız kapatır, böylece arkadaki onay ekranına bakılabilir.
        onGoHome: () => {
            const wasOpen = !closed;
            close();
            if (wasOpen) onGoHome?.();
        }
    });
    overlay.append(card);
    const releasePage = holdPageBehind(document);
    document.body.append(overlay);
    (rateButton || closeButton).focus();
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') close();
    });
    return { close: () => close(), showRatingThankYou };
}
