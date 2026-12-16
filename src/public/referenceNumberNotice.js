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
        title: 'Başvurunuz başarıyla tamamlandı!',
        lead: 'Tebrikler, ben Topi! Başvurunuz ofise iletildi. Başvuru numaranızı kaybetmeyin ve sistemimizi geliştirmemize yardımcı olmak için kısa bir değerlendirme bırakmayı unutmayın.',
        steps: [
            'Başvuru numaranızı saklayın veya ekran görüntüsü alın; durum sorgulama ve eksik belge yükleme için gerekecek.',
            'Onay ekranındaki başvuru belgenizi indirip yanınızda bulundurmayı unutmayın.',
            'Sistemi geliştirebilmemiz için puan verip kısa bir yorum bırakırsanız çok seviniriz.'
        ],
        numberLabel: 'Başvuru numaranız', copy: 'Numarayı kopyala', copied: 'Kopyalandı',
        rate: 'Değerlendirme bırak', close: 'Kapat'
    },
    en: {
        title: 'Your application is complete!',
        lead: 'Congratulations, I am Topi! Your application has been sent to the office. Please do not lose your application number, and consider leaving a short rating to help us improve the system.',
        steps: [
            'Keep your application number or take a screenshot; you will need it to check your status and upload missing documents.',
            'Remember to download your application document on the confirmation screen and keep it with you.',
            'We would be very happy if you gave a rating and left a short comment to help us improve the system.'
        ],
        numberLabel: 'Your application number', copy: 'Copy number', copied: 'Copied',
        rate: 'Leave a rating', close: 'Close'
    },
    ru: {
        title: 'Ваша заявка успешно завершена!',
        lead: 'Поздравляю, я Топи! Ваша заявка передана в офис. Не потеряйте номер заявки и, пожалуйста, оставьте короткий отзыв, чтобы помочь нам улучшить систему.',
        steps: [
            'Сохраните номер заявки или сделайте снимок экрана: он понадобится для проверки статуса и загрузки недостающих документов.',
            'Не забудьте скачать документ заявки на экране подтверждения и иметь его при себе.',
            'Мы будем очень рады, если вы поставите оценку и оставите короткий комментарий для улучшения системы.'
        ],
        numberLabel: 'Номер вашей заявки', copy: 'Скопировать номер', copied: 'Скопировано',
        rate: 'Оставить отзыв', close: 'Закрыть'
    },
    tk: {
        title: 'Arzaňyz üstünlikli tamamlandy!',
        lead: 'Gutlaýaryn, men Topi! Arzaňyz ofise iberildi. Arza belgiňizi ýitirmäň we ulgamy gowulandyrmaga kömek etmek üçin gysga baha bermegi ýatdan çykarmaň.',
        steps: [
            'Arza belgiňizi saklaň ýa-da ekranyň suratyny alyň; ýagdaýy barlamak we ýetmeýän resminamalary ýüklemek üçin gerek bolar.',
            'Tassyklama ekranyndaky arza resminamaňyzy ýükläp, ýanyňyzda saklamagy unutmaň.',
            'Ulgamy gowulandyrmak üçin baha berip, gysga düşündiriş galdyrsaňyz, örän şat bolarys.'
        ],
        numberLabel: 'Arza belgiňiz', copy: 'Belgini göçür', copied: 'Göçürildi',
        rate: 'Baha ber', close: 'Ýap'
    },
    ar: {
        title: 'تم إكمال طلبك بنجاح!',
        lead: 'تهانينا، أنا توبي! تم إرسال طلبك إلى المكتب. لا تفقد رقم طلبك، ويسعدنا أن تترك تقييماً قصيراً لمساعدتنا على تحسين النظام.',
        steps: [
            'احتفظ برقم طلبك أو التقط لقطة شاشة؛ ستحتاجه للاستعلام عن الحالة ولرفع المستندات الناقصة.',
            'لا تنس تنزيل وثيقة طلبك من شاشة التأكيد والاحتفاظ بها معك.',
            'سنكون سعداء إذا قيّمت النظام وتركت تعليقاً قصيراً لمساعدتنا على تحسينه.'
        ],
        numberLabel: 'رقم طلبك', copy: 'نسخ الرقم', copied: 'تم النسخ',
        rate: 'اترك تقييماً', close: 'إغلاق'
    }
});

const STYLE_ID = 'reference-number-notice-styles';
const STYLES = `
.reference-notice-overlay{position:fixed;inset:0;z-index:1001;display:grid;place-items:center;padding:1rem;
  background:rgba(36,27,34,.55)}
.reference-notice-card{display:grid;gap:.85rem;width:min(30rem,100%);max-height:92vh;overflow:auto;padding:1.5rem;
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
 * @param {{referenceNumber: string, email?: string, locale?: string, onGoToRating?: () => void, onClose?: () => void}} options Numara, e-posta, dil ve işlevler.
 * @returns {{close: () => void}|null} Pencereyi kapatma tutamacı; numara yoksa `null`.
 */
export function showSubmissionSuccessNotice(document, { referenceNumber, email = '', locale = 'tr', onGoToRating, onClose } = {}) {
    if (!document?.body || !referenceNumber) return null;
    const texts = SUBMISSION_NOTICE_MESSAGES[locale] || SUBMISSION_NOTICE_MESSAGES.tr;
    ensureStyles(document);
    ensureTopiStyles(document);
    const overlay = document.createElement('div');
    overlay.className = 'reference-notice-overlay';
    overlay.dataset.submissionNotice = 'true';
    overlay.dir = locale === 'ar' ? 'rtl' : 'ltr';
    const card = document.createElement('div');
    card.className = 'reference-notice-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');

    const head = document.createElement('div');
    head.className = 'reference-notice-head';
    const title = document.createElement('h2');
    title.className = 'reference-notice-title';
    title.id = 'submission-notice-title';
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
    number.dataset.submissionNoticeNumber = 'true';
    number.dir = 'ltr';
    number.textContent = referenceNumber;
    numberWrap.append(label, number);

    const list = document.createElement('ul');
    list.className = 'reference-notice-steps';
    texts.steps.forEach((step) => {
        const item = document.createElement('li');
        item.textContent = step;
        list.append(item);
    });

    const actions = document.createElement('div');
    actions.className = 'reference-notice-actions';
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
    const rateButton = document.createElement('button');
    rateButton.type = 'button';
    rateButton.className = 'application-button application-button-primary';
    rateButton.dataset.submissionNoticeRate = 'true';
    rateButton.textContent = texts.rate;
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'application-button';
    closeButton.dataset.submissionNoticeClose = 'true';
    closeButton.textContent = texts.close;
    actions.append(copyButton, rateButton, closeButton);

    card.append(head, lead, numberWrap, list, actions);
    overlay.append(card);
    document.body.append(overlay);
    rateButton.focus();

    let closed = false;
    function close(callback = onClose) {
        if (closed) return;
        closed = true;
        overlay.remove();
        callback?.();
    }
    rateButton.addEventListener('click', () => close(onGoToRating));
    closeButton.addEventListener('click', () => close());
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') close();
    });
    return { close: () => close() };
}
