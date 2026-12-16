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
        lead: 'Tebrikler, ben Topi! Başvurunuz ofisimize güvenle ulaştı. Takip numaranızı kaydetmeyi unutmayın.',
        nextSteps: [
            'Başka bir işlem yapmanıza gerek yoktur; evraklarınız sizde kalacaktır (ofise elden teslim etmenize gerek yok).',
            'Mesajlarınızı takip etmeniz ve haftada birkaç kez siteye takip kodunuz ve öğrenci numaranızla girip başvuru durumunuzu sorgulamanız yeterlidir.'
        ],
        numberLabel: 'Başvuru numaranız', copy: 'Kopyala', copied: 'Kopyalandı',
        rate: 'Değerlendirme bırak', close: 'Onay ekranına geç'
    },
    en: {
        badge: 'Application complete',
        title: 'Your application is complete!',
        lead: 'Congratulations, I am Topi! Your application has safely reached our office. Do not forget to save your tracking number.',
        nextSteps: [
            'No further action is needed; keep your original documents with you (you do not need to hand them in at the office).',
            'Simply check your messages and sign in to the site a few times a week with your tracking code and student number to follow your status.'
        ],
        numberLabel: 'Your application number', copy: 'Copy', copied: 'Copied',
        rate: 'Leave a rating', close: 'Go to confirmation'
    },
    ru: {
        badge: 'Заявка завершена',
        title: 'Ваша заявка успешно завершена!',
        lead: 'Поздравляю, я Топи! Ваша заявка благополучно дошла до нашего офиса. Не забудьте сохранить номер для отслеживания.',
        nextSteps: [
            'Больше ничего делать не нужно; оригиналы документов остаются у вас (приносить их в офис не требуется).',
            'Достаточно следить за сообщениями и пару раз в неделю проверять статус заявки на сайте по коду отслеживания и номеру студента.'
        ],
        numberLabel: 'Номер вашей заявки', copy: 'Копировать', copied: 'Скопировано',
        rate: 'Оставить отзыв', close: 'Перейти к подтверждению'
    },
    tk: {
        badge: 'Arza tamamlandy',
        title: 'Arzaňyz üstünlikli tamamlandy!',
        lead: 'Gutlaýaryn, men Topi! Arzaňyz ofisimize ygtybarly ýetdi. Yzarlaýyş belgiňizi saklamagy unutmaň.',
        nextSteps: [
            'Başga hiç hili amal etmegiňiz gerek däl; resminamalaryňyz özüňizde galar (ofise elden tabşyrmak gerek däl).',
            'Habarlaryňyzy yzarlamagyňyz we hepdede birnäçe gezek saýta yzarlaýyş koduňyz hem talyp belgiňiz bilen girip ýagdaýyny barlamagyňyz ýeterlikdir.'
        ],
        numberLabel: 'Arza belgiňiz', copy: 'Göçür', copied: 'Göçürildi',
        rate: 'Baha ber', close: 'Tassyklama ekranyna geç'
    },
    ar: {
        badge: 'اكتمل الطلب',
        title: 'تم إكمال طلبك بنجاح!',
        lead: 'تهانينا، أنا توبي! وصل طلبك إلى مكتبنا بأمان. لا تنس حفظ رقم المتابعة.',
        nextSteps: [
            'لا حاجة لأي إجراء آخر؛ ستبقى مستنداتك الأصلية معك (لا داعي لتسليمها إلى المكتب).',
            'يكفي متابعة رسائلك والدخول إلى الموقع عدة مرات في الأسبوع برمز المتابعة ورقم الطالب للتحقق من حالة طلبك.'
        ],
        numberLabel: 'رقم طلبك', copy: 'نسخ', copied: 'تم النسخ',
        rate: 'اترك تقييماً', close: 'الانتقال إلى شاشة التأكيد'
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
.submission-notice-rating .application-rating.is-compact .application-rating-intro{font-size:.82rem;line-height:1.3}
.submission-notice-rating .application-rating.is-compact .rating-stars-control{--rating-star-size:1.85rem}
.submission-notice-rating .application-rating.is-compact textarea{min-height:3.1rem}
.submission-notice-rating .application-rating.is-compact h4,
.submission-notice-rating .application-rating.is-compact p{margin-block:.25rem}
.submission-notice-footer{flex-shrink:0;display:flex;justify-content:flex-end;gap:.6rem;flex-wrap:wrap;padding:.65rem 1.25rem;border-top:1px solid #f0e4e7;background:#fff}
@media (prefers-reduced-motion: reduce){
  .reference-notice-overlay,.reference-notice-card,.submission-notice-badge{animation:none !important}
}
@media (max-width:520px){
  .submission-notice-hero{padding:1rem}.submission-notice-body{padding:1rem}
  .submission-notice-code-row{flex-wrap:wrap}.submission-notice-footer{padding:.65rem 1rem}.submission-notice-footer .application-button{width:100%}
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
 * Başvuru gönderildiğinde Topi'nin tebrik ve değerlendirme daveti penceresini açar.
 * @param {Document} document Sayfa belgesi.
 * @param {{referenceNumber: string, email?: string, locale?: string, ratingSection?: HTMLElement|null, onGoToRating?: () => void, onClose?: () => void}} options Numara, e-posta, dil, gömülü değerlendirme bölümü ve işlevler.
 * @returns {{close: () => void}|null} Pencereyi kapatma tutamacı; numara yoksa `null`.
 */
export function showSubmissionSuccessNotice(document, {
    referenceNumber, email = '', locale = 'tr', ratingSection = null, onGoToRating, onClose
} = {}) {
    if (!document?.body || !referenceNumber) return null;
    const texts = SUBMISSION_NOTICE_MESSAGES[locale] || SUBMISSION_NOTICE_MESSAGES.tr;
    ensureStyles(document);
    ensureTopiStyles(document);
    const overlay = document.createElement('div');
    overlay.className = 'reference-notice-overlay';
    overlay.dataset.submissionNotice = 'true';
    overlay.dir = locale === 'ar' ? 'rtl' : 'ltr';
    const card = document.createElement('div');
    card.className = 'reference-notice-card submission-notice-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');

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
    title.id = 'submission-notice-title';
    title.textContent = texts.title;
    card.setAttribute('aria-labelledby', title.id);
    const lead = document.createElement('p');
    lead.className = 'submission-notice-lead';
    lead.textContent = texts.lead;
    heroText.append(badge, title, lead);
    hero.append(createTopi(document, { state: 'understood', size: 62 }), heroText);

    const body = document.createElement('div');
    body.className = 'submission-notice-body';

    const codeRow = document.createElement('div');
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

    const nextList = document.createElement('ul');
    nextList.className = 'submission-notice-next';
    texts.nextSteps.forEach((step) => {
        const item = document.createElement('li');
        item.textContent = step;
        nextList.append(item);
    });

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

    const footer = document.createElement('div');
    footer.className = 'submission-notice-footer';
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'application-button application-button-primary';
    closeButton.dataset.submissionNoticeClose = 'true';
    closeButton.textContent = texts.close;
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

    body.append(codeRow, nextList);
    if (ratingSection) {
        const ratingSlot = document.createElement('div');
        ratingSlot.className = 'submission-notice-rating';
        ratingSlot.append(ratingSection);
        body.append(ratingSlot);
    }
    card.append(hero, body, footer);
    overlay.append(card);
    document.body.append(overlay);
    (rateButton || closeButton).focus();

    let closed = false;
    function close(callback = onClose) {
        if (closed) return;
        closed = true;
        overlay.remove();
        callback?.();
    }
    rateButton?.addEventListener('click', () => close(onGoToRating));
    closeButton.addEventListener('click', () => close());
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') close();
    });
    return { close: () => close() };
}
