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
    // DRAFT: needs office approval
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
    // DRAFT: needs office approval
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
    // DRAFT: needs office approval
    tk: {
        title: 'Arza belgiňiz döredildi',
        lead: 'Salam, men Topi! Arza belgiňizi häzir ygtybarly ýerde saklamagyňyzy maslahat berýärin.',
        steps: [
            'Bu ekranyň suratyny alyň ýa-da belgini göçürip ýazyp goýuň.',
            'Belgi şeýle hem {email} salgysyna iberildi. Birnäçe minutyň içinde gelmese, «Spam» bukjasyna serediň.',
            'Belgini ýitirseňiz, arzaňyza dowam etmek we ýagdaýyny görmek üçin ofis bilen habarlaşmagyňyz gerek bolup biler.'
        ],
        copy: 'Belgini göçür', copied: 'Göçürildi', confirm: 'Saklady, dowam et', numberLabel: 'Arza belgiňiz'
    },
    // DRAFT: needs office approval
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
