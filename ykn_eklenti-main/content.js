// content.js
(() => {
if (location.hostname === 'apply.topkapi.edu.tr' && window !== window.top) return;
const CONTENT_SCRIPT_VERSION = '3.4.0';
if (window.__YKN_CONTENT_LOADED__ && window.__YKN_CONTENT_VERSION__ === CONTENT_SCRIPT_VERSION) return;
window.__YKN_CONTENT_LOADED__ = true;
window.__YKN_CONTENT_VERSION__ = CONTENT_SCRIPT_VERSION;
const FIXED_YOKSIS_PHONE = '5322431261';
// Ofis kararı: YÖKSİS'te belge türü her öğrencide Hususi Pasaport seçilir.
const FIXED_YOKSIS_DOCUMENT_TYPE = 'Hususi Pasaport';
const YOKSIS_COUNTRY_FIELDS = Object.freeze({
    'Uyruğu': 'nationality', 'Doğum Uyruğu': 'birthNationality',
    'Doğum Yeri Ülkesi': 'birthCountry', 'Belgeyi Veren Ülke': 'issuerCountry',
    'Belge Türü': 'documentType'
});

function copyTextToClipboardDirect(text) {
    if (!text) return;
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(() => {
                fallbackCopyDirect(text);
            });
            return;
        }
    } catch (_) {}
    fallbackCopyDirect(text);
}

function fallbackCopyDirect(text) {
    try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        textarea.style.top = '-9999px';
        (document.body || document.documentElement).appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
    } catch (_) {}
}

// Focus olduğunda panoya en son bulunan YKN'yi senkronize et
window.addEventListener('focus', () => {
    try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.get(['lastFoundYkn', 'lastFoundYknTime'], (res) => {
                if (res?.lastFoundYkn && Date.now() - (res.lastFoundYknTime || 0) < 30 * 60 * 1000) {
                    copyTextToClipboardDirect(res.lastFoundYkn);
                }
            });
        }
    } catch (_) {}
    if (location.hostname === 'apply.topkapi.edu.tr') {
        attachApplyYknHelper();
    }
});

// Arama komutunu portala hızlıca bildirmek için ilk form hazır olma kontrolü
// kısa tutulur. Form gecikirse background bunu beklemede başarılı kabul eder;
// son doldurma adımı YÖKSİS sekmesini öne alıp daha uzun süre tekrar bekler.
const YOKSIS_SEARCH_INITIAL_FORM_WAIT_MS = 1_500;

// YÖKSİS aynı öğrenci formunu aynı id ve boş değerlerle yeniden üretebiliyor.
// Bu nedenle yalnızca alan parmak izine bakmak, önceki öğrencinin formunu yeni
// aramanın sonucu sanmaya yol açar. ZK postback'inin gerçekten DOM'u güncellediğini
// de izliyoruz. Sayaç content-script yaşamı boyunca korunur.
let yoksisDomRevision = 0;
const observedYoksisRoots = new WeakSet();
const yoksisDomChangeListeners = new Set();

function notifyYoksisDomChange() {
    yoksisDomRevision += 1;
    for (const listener of yoksisDomChangeListeners) {
        try { listener(yoksisDomRevision); } catch (_) {}
    }
}

function observeYoksisDomChanges() {
    if (getPageKind() !== 'yoksis' || typeof MutationObserver === 'undefined') return;
    for (const doc of getAllDocs(document)) {
        if (!doc) continue;
        const root = doc.documentElement || doc.body;
        if (!root) continue;
        // ZK bazı geçişlerde aynı Document altında documentElement'i tamamen
        // yeniden kuruyor. Document'i değil root düğümünü izlemek, yeni kökte
        // MutationObserver'ı tekrar kurup ikinci öğrencinin form değişimini
        // yakalamamızı sağlar.
        if (observedYoksisRoots.has(root)) continue;
        const observer = new MutationObserver(() => {
            notifyYoksisDomChange();
        });
        observer.observe(root, { childList: true, subtree: true });
        observedYoksisRoots.add(root);
    }
}

function isZkProcessing() {
    for (const doc of getAllDocs(document)) {
        try {
            const win = doc.defaultView;
            if (win?.zk?.processing) return true;
            if (typeof win?.zk?.loading === 'number' && win.zk.loading > 0) return true;
        } catch (_) {}
    }
    return false;
}

function waitForZkPostback(timeoutMs = 8_000) {
    if (!isZkProcessing()) return Promise.resolve(true);
    return new Promise((resolve) => {
        const startedAt = Date.now();
        const intervalId = setInterval(() => {
            if (!isZkProcessing()) {
                clearInterval(intervalId);
                resolve(true);
                return;
            }
            if (Date.now() - startedAt >= timeoutMs) {
                clearInterval(intervalId);
                resolve(false);
            }
        }, 50);
    });
}

function getExpectedYoksisFieldsForVerification(studentData) {
    const fields = [];
    const add = (label, ...values) => {
        if (values.some((value) => String(value ?? '').trim() !== '')) fields.push(label);
    };
    add('Adı', studentData.firstName, studentData.adi, studentData.ad);
    add('Soyadı', studentData.lastName, studentData.soyadi, studentData.soyad);
    add('Anne Adı', studentData.anneAdi);
    add('Baba Adı', studentData.babaAdi);
    add('Uyruğu', studentData.uyruk);
    add('Doğum Uyruğu', studentData.uyruk);
    add('Doğum Yeri Ülkesi', studentData.dogumUlkesi, studentData.uyruk);
    add('Belgeyi Veren Ülke', studentData.uyruk);
    add('Belge Türü', FIXED_YOKSIS_DOCUMENT_TYPE);
    add('Cinsiyet', studentData.cinsiyet, studentData.genderSource);
    add('Medeni Hali', studentData.medeniHali, studentData.medeniHal, studentData.maritalSource);
    add('Doğum Yeri Açıklaması', studentData.dogumYeriAciklamasi, studentData.dogumYeri, studentData.birthPlace);
    add('Belgeyi Veren Makam', studentData.verenMakam, studentData.issuingAuthority);
    add('Belge No', studentData.pasaportNo, studentData.passportNo);
    add('Uyruk Kimlik No', studentData.uyrukKimlikNo);
    add('Doğum Tarihi', studentData.birthDate, studentData.dogumTarihi);
    add('Düzenleme Tarihi', studentData.issueDate, studentData.passportIssueDate, studentData.duzenlemeTarihi,
        studentData.pasaportDuzenlemeTarihi, studentData.verilisTarihi, studentData.belgeDuzenlemeTarihi);
    add('Geçerlilik Tarihi', studentData.expiryDate, studentData.passportExpiryDate, studentData.gecerlilikTarihi,
        studentData.pasaportGecerlilikTarihi, studentData.bitisTarihi, studentData.belgeGecerlilikTarihi);
    return fields;
}

async function verifyYoksisFields(data, requestId) {
    let idleTimedOut = false;
    try {
        const idle = await runZkCommand({ action: 'waitForIdle' });
        if (!idle?.success) idleTimedOut = true;
    } catch (_) {
        idleTimedOut = true;
    }
    const hasValue = (...values) => values.some((value) => String(value ?? '').trim() !== '');
    const expectedValues = new Map();
    const addExpected = (label, value, aliases, tagName = 'input') => {
        if (hasValue(value)) expectedValues.set(label, { value: String(value).trim(), aliases, tagName });
    };
    addExpected('Adı', data.firstName || data.adi || data.ad, ['Adı', 'Öğrenci Adı', 'Ad', 'First Name', 'Given Name']);
    addExpected('Soyadı', data.lastName || data.soyadi || data.soyad, ['Soyadı', 'Öğrenci Soyadı', 'Soyad', 'Last Name', 'Surname']);
    addExpected('Anne Adı', data.anneAdi, ['Anne Adı', 'Ana Adı', 'Anne İsmi', 'Ana İsmi', 'Mother Name', "Mother's Name"]);
    addExpected('Baba Adı', data.babaAdi, ['Baba Adı', 'Baba İsmi', 'Father Name', "Father's Name"]);
    addExpected('Doğum Yeri Açıklaması', data.dogumYeriAciklamasi || data.dogumYeri || data.birthPlace, ['Doğum Yeri Açıklaması', 'Place of Birth Description']);
    addExpected('Belgeyi Veren Makam', data.verenMakam || data.issuingAuthority, ['Belgeyi Veren Makam', 'Veren Makam', 'Issuing Authority']);
    addExpected('Belge No', data.pasaportNo || data.passportNo, ['Belge No']);
    addExpected('Uyruk Kimlik No', data.uyrukKimlikNo, ['Uyruk Kimlik No', 'Uyruk Kimlik Numarası', 'Kimlik No']);
    addExpected('Doğum Tarihi', data.birthDate || data.dogumTarihi, ['Doğum Tarihi', 'Date of Birth', 'Birth Date']);
    addExpected('Düzenleme Tarihi', data.issueDate || data.passportIssueDate || data.duzenlemeTarihi || data.pasaportDuzenlemeTarihi || data.verilisTarihi || data.belgeDuzenlemeTarihi,
        ['Belge Düzenleme Tarihi', 'Düzenleme Tarihi', 'Belgenin Düzenleme Tarihi', 'Belge Düzenlenme Tarihi', 'Düzenlenme Tarihi', 'Pasaport Düzenleme Tarihi', 'Pasaport Düzenlenme Tarihi', 'Pasaport Veriliş Tarihi', 'Belge Veriliş Tarihi', 'Veriliş Tarihi', 'Tanzim Tarihi', 'Date of Issue', 'Issue Date']);
    addExpected('Geçerlilik Tarihi', data.expiryDate || data.passportExpiryDate || data.gecerlilikTarihi || data.pasaportGecerlilikTarihi || data.bitisTarihi || data.belgeGecerlilikTarihi,
        ['Belge Geçerlilik Tarihi', 'Geçerlilik Tarihi', 'Belgenin Geçerlilik Tarihi', 'Pasaport Son Geçerlilik Tarihi', 'Pasaport Geçerlilik Tarihi', 'Son Geçerlilik Tarihi', 'Bitiş Tarihi', 'Date of Expiry', 'Expiry Date', 'Expiration Date']);
    if (hasValue(data.uyruk)) {
        addExpected('Uyruğu', data.uyruk, ['Uyruğu', 'Nationality'], 'select');
        addExpected('Doğum Uyruğu', data.uyruk, ['Doğum Uyruğu', 'Birth Nationality'], 'select');
        addExpected('Belgeyi Veren Ülke', data.uyruk, ['Belgeyi Veren Ülke', 'Document Issuing Country'], 'select');
    }
    if (hasValue(data.dogumUlkesi || data.uyruk)) {
        addExpected('Doğum Yeri Ülkesi', data.dogumUlkesi || data.uyruk, ['Doğum Yeri Ülkesi', 'Birth Country', 'Born Country'], 'select');
    }

    addExpected('Belge Türü', FIXED_YOKSIS_DOCUMENT_TYPE, ['Belge Türü'], 'select');

    const normalize = (value) => String(value ?? '').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
    const filledFields = [];
    const missingFields = [];
    for (const [label, expected] of expectedValues) {
        const control = label === 'Belge No'
            ? findBelgeNoInMainPanel()
            : findTargetElementByFuzzyLabels(expected.aliases, expected.tagName);
        if (expected.tagName === 'select') {
            const selection = await runZkCommand({
                action: 'verifyCountry', field: YOKSIS_COUNTRY_FIELDS[label], value: expected.value, requestId
            });
            (selection?.verified ? filledFields : missingFields).push(label);
            continue;
        }
        const currentValue = control?.value;
        const isDate = label.includes('Tarihi');
        const matches = Boolean(control) && (isDate
            ? normalize(currentValue) === normalize(formatDateForYoksisInput(control, expected.value))
            : normalize(currentValue) === normalize(expected.value));
        (matches ? filledFields : missingFields).push(label);
    }
    for (const [field, value, label] of [['gender', data.cinsiyet, 'Cinsiyet'], ['marital', data.medeniHali || data.medeniHal, 'Medeni Hali']]) {
        if (!value) {
            const source = field === 'gender' ? data.genderSource : data.maritalSource;
            if (source) missingFields.push(label);
            continue;
        }
        const result = await runZkCommand({ action: 'verifyRadio', field, value, requestId });
        (result?.verified ? filledFields : missingFields).push(label);
    }
    const success = missingFields.length === 0;
    const error = (!success && idleTimedOut && filledFields.length === 0)
        ? 'YÖKSİS güncellemesi zamanında tamamlanmadı; alanlar doğrulanamadı.'
        : undefined;
    return {
        success,
        filledFields,
        missingFields,
        failedFields: missingFields,
        ...(error ? { error } : {})
    };
}

function getAllDocs(rootDoc = document) {
    const docs = [];
    function scan(d) {
        if (!d || docs.includes(d)) return;
        docs.push(d);
        try {
            const iframes = d.querySelectorAll('iframe, frame');
            for (let i = 0; i < iframes.length; i++) {
                try {
                    const cDoc = iframes[i].contentDocument || (iframes[i].contentWindow && iframes[i].contentWindow.document);
                    if (cDoc) scan(cDoc);
                } catch (_) {}
            }
        } catch (_) {}
    }
    scan(rootDoc || document);
    return docs;
}

// ZK Framework için Event Dispatcher (Input'lar için)
function getPageKind() {
    if (location.hostname === 'apply.topkapi.edu.tr') return 'apply';
    if (location.hostname === 'yoksis.yok.gov.tr') return 'yoksis';
    return 'unknown';
}

function sendApplyEvent(action, requestId, payload = {}) {
    try {
        if (typeof chrome === 'undefined' || !chrome?.runtime?.sendMessage) {
            console.warn('[YKN Content] chrome.runtime.sendMessage mevcut değil (Eklenti yeniden yüklenmiş veya bağlam geçersiz olabilir).');
            return;
        }
        chrome.runtime.sendMessage({
            source: 'APPLY_TOPKAPI',
            action,
            requestId,
            ...payload
        }, () => {
            if (typeof chrome !== 'undefined' && chrome.runtime?.lastError) {
                // Eklenti arka planı kapalıysa veya yanıt beklenmiyorsa sessizce geç
            }
        });
    } catch (err) {
        console.warn('[YKN Content] sendApplyEvent hatası:', { errorName: err?.name || 'Error' });
    }
}

async function simulateInput(element, value, options = {}) {
    if (!element || value === undefined || value === null) return false;
    if (!options.force && String(element.value || '').trim() === String(value).trim()) return true;
    const win = element.ownerDocument?.defaultView || window;

    try {
        element.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } catch (_) {}

    // ZK odaklanmasını ve widget aktifleşmesini sağlamak için fare/focus simülasyonu
    try {
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, view: win }));
        element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: win }));
        element.focus();
        element.dispatchEvent(new FocusEvent('focus', { bubbles: false }));
        element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, view: win }));
        element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: win }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: win }));
    } catch (_) {}

    await new Promise((r) => setTimeout(r, 10));

    const nativeSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement?.prototype || window.HTMLInputElement.prototype, 'value')?.set;
    if (nativeSetter) {
        // Önceki aramanın değeri ZK'nin istemci tarafı tamponunda kalabiliyor.
        // Değeri tek onChange ile göndermeden önce native alanda temizleyip yeni
        // değeri koymak, birleşmiş "eski+yeni" kod ihtimalini ortadan kaldırır.
        nativeSetter.call(element, '');
        nativeSetter.call(element, value);
    } else {
        element.value = '';
        element.value = value;
    }

    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    // Metin alanlarının tamamında Enter göndermek özellikle ZK formlarında
    // istenmeyen onOK/postback üretir. Arama gibi Enter gerektiren çağrılar
    // bunu açıkça options.pressEnter ile istemelidir.
    if (options.pressEnter === true) {
        const enterEventOptions = {
            bubbles: true,
            composed: true,
            cancelable: true,
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            view: win
        };
        // Apply listesindeki arama bileşeni keypress/keyup dinleyebildiği
        // için tam Enter zincirini gönder. Sadece keydown + keyup gönderimi
        // bazı sürümlerde tabloyu filtrelemiyordu.
        element.dispatchEvent(new KeyboardEvent('keydown', enterEventOptions));
        element.dispatchEvent(new KeyboardEvent('keypress', enterEventOptions));
        element.dispatchEvent(new KeyboardEvent('keyup', enterEventOptions));
    }

    let zkChangeSent = false;
    if (win.zk && win.zk.Widget) {
        try {
            const w = win.zk.Widget.$(element);
            if (w) {
                if (typeof w.setValue === 'function') w.setValue(value);
                w._value = value;
                w._lastValue = value;
                if (typeof w.fire === 'function') {
                    w.fire('onChange', { value }, { toServer: true });
                    zkChangeSent = true;
                }
            }
        } catch (_) {}
    }
    if (!zkChangeSent && win.zAu && typeof win.zAu.send === 'function' && win.zk?.Widget) {
        try {
            const w = win.zk.Widget.$(element);
            if (w) {
                win.zAu.send(new win.zk.Event(w, 'onChange', { value }, { toServer: true }));
            }
        } catch (_) {}
    }

    await new Promise((r) => setTimeout(r, 10));

    // ZK Framework'ün değeri hafızaya alıp dirty/değişti olarak işaretlemesi için kritik olaylar
    element.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    try { element.blur(); } catch (_) {}
    return true;
}

async function simulateDateboxInput(element, formattedDate) {
    if (!element || !formattedDate) return false;
    if (String(element.value || '').trim() === String(formattedDate).trim()) return true;
    const win = element.ownerDocument?.defaultView || window;
    try {
        element.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } catch (_) {}

    try { element.focus(); } catch (_) {}

    const nativeSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set
        || Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (nativeSetter) {
        nativeSetter.call(element, formattedDate);
    } else {
        element.value = formattedDate;
    }

    element.setAttribute('value', formattedDate);
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));

    // YÖKSİS tarih kutuları ZK widget'ıdır; yalnızca DOM value yazmak
    // sunucu tarafındaki değeri güncellemez.
    try {
        if (win.zk && win.zk.Widget) {
            const widget = win.zk.Widget.$(element);
            if (widget) {
                // Varsa önceki geçici ezmeleri temizle; böylece kullanıcı kutuyu sildiğinde
                // veya elle yeni bir tarih yazdığında ZK prototipi gerçek DOM değerini okur.
                delete widget.coerceFromString_;
                delete widget.coerceToString_;
                delete widget.getValue;
                delete widget.getText;
                delete widget.getRawValue;

                widget._lastValue = '';
                widget._defRawVal = formattedDate;
                widget._lastChg = formattedDate;
                widget._shallSubmit = true;

                try {
                    if (typeof widget.coerceFromString_ === 'function') {
                        widget._value = widget.coerceFromString_(formattedDate);
                    } else {
                        widget._value = formattedDate;
                    }
                } catch (_) {
                    widget._value = formattedDate;
                }

                if (widget.$n('real')) {
                    widget.$n('real').value = formattedDate;
                }
                if (typeof widget.setText === 'function') {
                    try { widget.setText(formattedDate); } catch (_) {}
                }

                if (typeof widget.clearErrorMessage === 'function') {
                    try { widget.clearErrorMessage(true); } catch (_) {}
                }
                if (widget._errmsg) {
                    try { widget._errmsg.close(); } catch (_) {}
                    try { widget._errmsg.detach(); } catch (_) {}
                    widget._errmsg = null;
                }

                if (typeof widget.updateChange_ === 'function') {
                    try { widget.updateChange_(); } catch (_) {}
                }

                let zkSent = false;
                if (typeof widget.fire === 'function') {
                    try {
                        widget.fire('onChange', {
                            rawValue: formattedDate,
                            value: formattedDate,
                            start: formattedDate.length
                        }, { toServer: true });
                        zkSent = true;
                    } catch (_) {}
                }
                if (!zkSent && win.zAu && typeof win.zAu.send === 'function') {
                    try {
                        win.zAu.send(new win.zk.Event(widget, 'onChange', {
                            rawValue: formattedDate,
                            value: formattedDate,
                            start: formattedDate.length
                        }, { toServer: true }));
                        zkSent = true;
                    } catch (_) {}
                }
            }
        }
    } catch (_) {}

    element.classList.remove('z-datebox-invalid');
    const parentBox = element.closest('.z-datebox');
    if (parentBox) {
        parentBox.classList.remove('z-datebox-invalid');
    }
    try {
        const errorBoxes = (element.ownerDocument || document).querySelectorAll('.z-errorbox, [class*="errorbox"]');
        for (const eb of errorBoxes) eb.remove();
    } catch (_) {}

    element.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    try { element.blur(); } catch (_) {}
    return String(element.value || '') === String(formattedDate);
}

// ZK Framework için Event Dispatcher (Select/Dropdown'lar için)
function getSelectedOptionText(element) {
    if (!element || !element.options) return '';
    const option = element.options[element.selectedIndex];
    return (option?.text || option?.value || '').trim();
}

// ZK Framework ve HTML için Kullanıcı Tıklaması Simülatörü
function simulateUserClick(element) {
    if (!element) return;
    const doc = element.ownerDocument || document;
    const win = doc.defaultView || window;

    try { element.focus(); } catch (_) {}

    const eventOptions = { bubbles: true, cancelable: true, view: win, buttons: 1 };
    try { element.dispatchEvent(new win.PointerEvent('pointerdown', eventOptions)); } catch (_) {}
    try { element.dispatchEvent(new win.MouseEvent('mousedown', eventOptions)); } catch (_) {}
    try { element.dispatchEvent(new win.PointerEvent('pointerup', eventOptions)); } catch (_) {}
    try { element.dispatchEvent(new win.MouseEvent('mouseup', eventOptions)); } catch (_) {}
    try {
        element.click();
    } catch (_) {
        element.dispatchEvent(new win.MouseEvent('click', eventOptions));
    }
}

function findGenderControls(rootDoc) {
    const d = rootDoc || document;
    const normalize = (str) => (str || '')
        .toLocaleLowerCase('tr-TR')
        .replace(/ı/g, 'i')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');

    const result = {
        maleRadio: null,
        maleLabel: null,
        maleWrapper: null,
        femaleRadio: null,
        femaleLabel: null,
        femaleWrapper: null
    };

    // 1. Cinsiyet etiketini içeren satırı (tr veya div) bul
    const allLabels = d.querySelectorAll('label, span, td, div, b, strong, th');
    let genderRow = null;
    for (const lbl of allLabels) {
        const txt = normalize(lbl.innerText || lbl.textContent || '');
        if (txt === 'cinsiyet' || txt === 'cinsiyeti' || txt === 'gender' || txt.includes('cinsiyet')) {
            const row = lbl.closest('tr') || lbl.closest('.z-row') || lbl.closest('.z-radiogroup') || lbl.closest('.form-group') || lbl.parentElement;
            if (row && row.querySelectorAll('input[type="radio"]').length >= 2) {
                genderRow = row;
                break;
            } else if (!genderRow && row) {
                genderRow = row;
            }
        }
    }

    if (!genderRow) return result;
    const scope = genderRow;
    const radios = scope.querySelectorAll('input[type="radio"]');
    for (const r of radios) {
        let wrapper = r.closest?.('.z-radio');
        if (!wrapper) {
            let p = r.parentElement;
            if (p && p.querySelectorAll('input[type="radio"]').length === 1) {
                wrapper = p;
            }
        }
        wrapper = wrapper || r.parentElement;

        let specificLabel = null;
        if (r.labels && r.labels.length > 0) {
            specificLabel = r.labels[0];
        } else if (r.id) {
            specificLabel = d.querySelector(`label[for="${r.id}"]`);
        }
        if (!specificLabel && wrapper && wrapper !== scope && wrapper.querySelectorAll('input[type="radio"]').length === 1) {
            specificLabel = wrapper.querySelector('label, .z-radio-cnt, .z-radio-content');
        }
        if (!specificLabel && r.nextElementSibling && (r.nextElementSibling.tagName === 'LABEL' || r.nextElementSibling.classList?.contains('z-radio-cnt'))) {
            specificLabel = r.nextElementSibling;
        }

        const labelText = normalize(specificLabel ? (specificLabel.innerText || specificLabel.textContent || '') : '');
        const valText = normalize(r.value || '');

        const isMaleMatch = labelText.includes('erkek') || labelText.includes('male') || labelText === 'e' || labelText === 'm' || valText === 'e' || valText === 'erkek' || valText === 'm' || valText === '1';
        const isFemaleMatch = labelText.includes('kadin') || labelText.includes('female') || labelText === 'k' || labelText === 'f' || valText === 'k' || valText === 'kadin' || valText === 'f' || valText === '2';

        if (isMaleMatch && !isFemaleMatch) {
            result.maleRadio = r;
            result.maleWrapper = wrapper;
            result.maleLabel = specificLabel || wrapper;
        } else if (isFemaleMatch && !isMaleMatch) {
            result.femaleRadio = r;
            result.femaleWrapper = wrapper;
            result.femaleLabel = specificLabel || wrapper;
        }
    }


    return result;
}

function findMaritalControls(doc) {
    const d = doc || document;
    const normalize = (str) => (str || '')
        .toLocaleLowerCase('tr-TR')
        .replace(/ı/g, 'i')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');

    const result = {
        singleRadio: null,
        singleLabel: null,
        singleWrapper: null,
        marriedRadio: null,
        marriedLabel: null,
        marriedWrapper: null
    };

    // 1. Medeni Hali etiketini içeren satırı (tr veya div) bul
    const allLabels = d.querySelectorAll('label, span, td, div, b, strong, th');
    let maritalRow = null;
    for (const lbl of allLabels) {
        const txt = normalize(lbl.innerText || lbl.textContent || '');
        if (txt === 'medenihali' || txt === 'medenihal' || txt === 'maritalstatus' || txt.includes('medeni') || txt.includes('marital')) {
            const row = lbl.closest('tr') || lbl.closest('.z-row') || lbl.closest('.z-radiogroup') || lbl.closest('.form-group') || lbl.parentElement;
            if (row && row.querySelectorAll('input[type="radio"]').length >= 2) {
                maritalRow = row;
                break;
            } else if (!maritalRow && row) {
                maritalRow = row;
            }
        }
    }

    const scope = maritalRow || d;
    const radios = scope.querySelectorAll('input[type="radio"]');
    for (const r of radios) {
        let wrapper = r.closest?.('.z-radio');
        if (!wrapper) {
            let p = r.parentElement;
            if (p && p.querySelectorAll('input[type="radio"]').length === 1) {
                wrapper = p;
            }
        }
        wrapper = wrapper || r.parentElement;

        let specificLabel = null;
        if (r.labels && r.labels.length > 0) {
            specificLabel = r.labels[0];
        } else if (r.id) {
            specificLabel = d.querySelector(`label[for="${r.id}"]`);
        }
        if (!specificLabel && wrapper && wrapper !== scope && wrapper.querySelectorAll('input[type="radio"]').length === 1) {
            specificLabel = wrapper.querySelector('label, .z-radio-cnt, .z-radio-content');
        }
        if (!specificLabel && r.nextElementSibling && (r.nextElementSibling.tagName === 'LABEL' || r.nextElementSibling.classList?.contains('z-radio-cnt'))) {
            specificLabel = r.nextElementSibling;
        }

        const labelText = normalize(specificLabel ? (specificLabel.innerText || specificLabel.textContent || '') : '');
        const valText = normalize(r.value || '');

        const isSingleMatch = labelText.includes('bekar') || labelText.includes('single') || labelText === 'b' || valText === 'b' || valText === 'bekar' || valText === '1';
        const isMarriedMatch = labelText.includes('evli') || labelText.includes('married') || labelText === 'e' || valText === 'e' || valText === 'evli' || valText === '2';

        if (isSingleMatch && !isMarriedMatch) {
            result.singleRadio = r;
            result.singleWrapper = wrapper;
            result.singleLabel = specificLabel || wrapper;
        } else if (isMarriedMatch && !isSingleMatch) {
            result.marriedRadio = r;
            result.marriedWrapper = wrapper;
            result.marriedLabel = specificLabel || wrapper;
        }
    }

    // YÖKSİS standardında 1. radyo Bekar, 2. radyo Evli'dir ve ASLA aynı olamazlar
    if (radios.length >= 2) {
        if (!result.singleRadio && !result.marriedRadio) {
            result.singleRadio = radios[0];
            result.singleWrapper = radios[0].closest?.('.z-radio') || radios[0].parentElement;
            result.singleLabel = (result.singleWrapper ? result.singleWrapper.querySelector('label, .z-radio-cnt, .z-radio-content') : null) || radios[0].nextElementSibling || result.singleWrapper;
            result.marriedRadio = radios[1];
            result.marriedWrapper = radios[1].closest?.('.z-radio') || radios[1].parentElement;
            result.marriedLabel = (result.marriedWrapper ? result.marriedWrapper.querySelector('label, .z-radio-cnt, .z-radio-content') : null) || radios[1].nextElementSibling || result.marriedWrapper;
        } else if (!result.singleRadio && result.marriedRadio) {
            result.singleRadio = (radios[0] === result.marriedRadio) ? radios[1] : radios[0];
            result.singleWrapper = result.singleRadio.closest?.('.z-radio') || result.singleRadio.parentElement;
            result.singleLabel = (result.singleWrapper ? result.singleWrapper.querySelector('label, .z-radio-cnt, .z-radio-content') : null) || result.singleRadio.nextElementSibling || result.singleWrapper;
        } else if (!result.marriedRadio && result.singleRadio) {
            result.marriedRadio = (radios[0] === result.singleRadio) ? radios[1] : radios[0];
            result.marriedWrapper = result.marriedRadio.closest?.('.z-radio') || result.marriedRadio.parentElement;
            result.marriedLabel = (result.marriedWrapper ? result.marriedWrapper.querySelector('label, .z-radio-cnt, .z-radio-content') : null) || result.marriedRadio.nextElementSibling || result.marriedWrapper;
        }
    }

    return result;
}

// ZK Framework için Event Dispatcher (Radio Button'lar için)
async function runZkCommand(command) {
    try {
        const response = await chrome.runtime.sendMessage({ action: 'YOKSIS_ZK_COMMAND', command });
        return response || { success: false, verified: false };
    } catch (error) {
        console.warn('[YKN] ZK güncellemesi doğrulanamadı.', { errorName: error?.name || 'Error' });
        return { success: false, verified: false };
    }
}

async function simulateRadioByLabelText(value, requestId) {
    const field = normalizeGenderValue(value) ? 'gender' : 'marital';
    const response = await runZkCommand({ action: 'selectRadio', field, value, requestId });
    return response.verified === true;
}

function getSourceDropdownByLabel(substring) {
    const labels = document.querySelectorAll('label, dt, th, span, strong, b');
    const subLower = substring.toLocaleLowerCase('tr-TR');
    for (const label of labels) {
        const text = (label.innerText || label.textContent || '').toLocaleLowerCase('tr-TR');
        if (text.includes(subLower)) {
            const container = label.closest('.form-group, .mb-3, .form-item, .field, .col, [class*="col-"], tr, li, dl') || label.parentElement;
            if (!container) continue;
            const select = container.querySelector('select');
            if (select && select.options.length > 0 && select.selectedIndex >= 0) {
                return select.options[select.selectedIndex].text.trim();
            }
            const select2Span = container.querySelector('.select2-selection__rendered, .filter-option-inner-inner, .form-select, [role="combobox"]');
            if (select2Span) {
                return (select2Span.innerText || select2Span.textContent || '').trim();
            }
        }
    }
    return '';
}

function normalizeGenderValue(value) {
    const label = String(value || '').trim().toLocaleLowerCase('tr-TR').replace(/ı/g, 'i');
    if (['erkek', 'male', 'мужской', 'мужчина'].includes(label)) return 'Erkek';
    if (['kadin', 'female', 'женский', 'женщина'].includes(label)) return 'Kadın';
    return '';
}

function normalizeMaritalValue(value) {
    const label = String(value || '').trim().toLocaleLowerCase('tr-TR');
    if (['bekar', 'bekâr', 'single'].includes(label)) return 'Bekar';
    if (['evli', 'married'].includes(label)) return 'Evli';
    return '';
}

function readApplySelectedLabel(scope) {
    if (!scope) return '';
    const select = scope.matches?.('select') ? scope : scope.querySelector('select');
    if (select) return select.selectedOptions?.[0]?.textContent?.trim() || '';
    const radios = scope.querySelectorAll('input[type="radio"]');
    if (radios.length) {
        const selected = Array.from(radios).find((radio) => radio.checked);
        return selected?.labels?.[0]?.textContent || selected?.closest('label')?.textContent || '';
    }
    const rendered = scope.querySelector('.select2-selection__rendered, .filter-option-inner-inner, .ant-select-selection-item, [role="combobox"]');
    if (rendered) return rendered.textContent?.trim() || '';
    const input = scope.matches?.('input') ? scope : scope.querySelector('input:not([type="hidden"])');
    return input?.value || scope.textContent?.trim() || '';
}

function isApplyProfileVisible(element) {
    if (!element?.isConnected) return false;
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        const style = window.getComputedStyle(ancestor);
        if (ancestor.hidden || ancestor.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
}

function findApplyProfileScopes(aliases, selector, isEligibleControl = isApplyProfileVisible) {
    const scopes = Array.from(document.querySelectorAll(selector)).filter(isEligibleControl)
        .map((control) => control.matches('input[type="radio"]') ? control.closest('fieldset, .form-group, .form-item, .field') || control.parentElement : control);
    for (const label of document.querySelectorAll('label, dt, th, td, span, strong, b')) {
        const text = normalizeYoksisText(label.textContent);
        if (!aliases.includes(text) || !isApplyProfileVisible(label)) continue;
        const control = label.htmlFor ? document.getElementById(label.htmlFor) : null;
        const sibling = label.nextElementSibling;
        const scope = control || (sibling?.matches('td, dd') ? sibling : null)
            || label.closest('.form-group, .form-item, .field, tr, .col, [class*="col-"], li')
            || label.parentElement;
        if (scope) scopes.push(scope);
    }
    return scopes;
}

function readApplyProfileChoice(options) {
    const values = findApplyProfileScopes(options.aliases, options.selector, options.isEligibleControl)
        .map(readApplySelectedLabel).map(options.normalize).filter(Boolean);
    const unique = new Set(values);
    return unique.size === 1 ? Array.from(unique)[0] : '';
}

function extractGenderFromApply() {
    return readApplyProfileChoice({ aliases: ['cinsiyet', 'cinsiyeti', 'gender', 'sex'],
        selector: 'select[name*="gender" i], select[id*="gender" i], select[name*="cinsiyet" i], select[id*="cinsiyet" i], select[name="sex" i], input[type="radio"][name="gender" i], input[type="radio"][name="cinsiyet" i], input[type="radio"][name="sex" i]',
        isEligibleControl: (control) => isApplyProfileVisible(control)
            || (control.matches('select[name="gender" i]') && control.closest('#personal-info.tab-pane')),
        normalize: normalizeGenderValue });
}

function extractMaritalFromApply() {
    return readApplyProfileChoice({ aliases: ['medenihal', 'medenihali', 'maritalstatus'],
        selector: 'select[name*="marital" i], select[id*="marital" i], select[name*="medeni" i], select[id*="medeni" i], input[type="radio"][name="maritalStatus" i], input[type="radio"][name="medeniHal" i]',
        normalize: normalizeMaritalValue });
}

// YÖKSİS: Kabul ID inputunu ve butonunu bul
function normalizeYoksisText(str) {
    return (str || '')
        .toLocaleLowerCase('tr-TR')
        .replace(/ı/g, 'i')
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ş/g, 's')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '')
        .replace(/\s+/g, '');
}

function getYoksisClickableSelector() {
    // ZK sürümleri butonu bazen table, bazen td/span olarak üretir.
    return 'button, a, input[type="button"], input[type="submit"], [role="button"], .z-button, [class*="z-button"]';
}

// ZK, arama tamamlandıktan sonra önceki bileşeni DOM'da gizli bırakabiliyor.
// İkinci öğrencide querySelector'ın bu eski inputu/butonu seçmesi, kod ekranda
// yazılmış gibi görünse de sunucuya yeni aramanın hiç gitmemesine yol açıyordu.
function isYoksisControlUsable(element) {
    if (!element || !element.isConnected || element.disabled) return false;
    if (element.classList?.contains('z-textbox-disd') || element.classList?.contains('z-button-disd')) return false;

    let current = element;
    for (let depth = 0; current && depth < 12; depth += 1, current = current.parentElement) {
        if (current.hidden || current.getAttribute('aria-hidden') === 'true') return false;
        if (current.classList?.contains('z-disabled') || current.getAttribute('disabled') !== null) return false;
        const inlineStyle = current.style;
        if (inlineStyle?.display === 'none' || inlineStyle?.visibility === 'hidden') return false;
        try {
            const style = (current.ownerDocument?.defaultView || window).getComputedStyle(current);
            if (style?.display === 'none' || style?.visibility === 'hidden') return false;
        } catch (_) {}
    }
    return true;
}

function getYoksisClickableText(element) {
    return normalizeYoksisText(
        element?.innerText
        || element?.textContent
        || element?.value
        || element?.getAttribute?.('aria-label')
        || element?.getAttribute?.('title')
        || ''
    );
}

function getYoksisClickableRoot(element) {
    if (!element) return null;
    // ZK'nin görsel parçası td.z-button-cm/td.z-button-cl olsa da gerçek
    // click listener çoğunlukla üst table.z-button veya .z-button kökündedir.
    const nestedTableRoot = element.querySelector?.('table.z-button');
    if (nestedTableRoot) return nestedTableRoot;
    const tableRoot = element.closest('table.z-button');
    if (tableRoot) return tableRoot;
    const buttonRoot = element.closest('button, input[type="button"], input[type="submit"], .z-button, .z-toolbarbutton, .z-button-os, .form-btn, a, [role="button"]');
    if (buttonRoot) return buttonRoot;
    return element.closest('[class*="z-button"]:not([class*="z-button-"])') || element;
}

function scoreYoksisKabulButton(candidate, idInput = null) {
    if (!isYoksisControlUsable(candidate)) return -1;
    if (candidate.closest('.z-menu, .z-menuitem, .z-menu-item, .z-menupopup, .z-caption, .z-tab, nav')) return -1;
    const root = getYoksisClickableRoot(candidate) || candidate;
    if (!isYoksisControlUsable(root)) return -1;
    const text = getYoksisClickableText(root) || getYoksisClickableText(candidate);
    if (!text || text.length > 60) return -1;
    if (text.includes('pasaport') || text.includes('belge') || text.includes('tckimlik')
        || text.includes('temizle') || text.includes('kaydet') || text.includes('iptal')
        || text.includes('vazgec') || text.includes('yukle')) {
        return -1;
    }
    const hasKabul = text.includes('kabul');
    if (!hasKabul) return -1;
    const hasAra = text.includes('ara');
    const hasSorgula = text.includes('sorgula');
    const hasGetir = text.includes('getir');
    if (!hasAra && !hasSorgula && !hasGetir) return -1;

    let score = 0;
    if (hasKabul && hasAra) score += 220;
    else if (hasKabul && (hasSorgula || hasGetir)) score += 180;
    else if (hasKabul) score += 100;

    if (text.includes('mektup')) score += 30;
    if (text.includes('id')) score += 20;
    if (root.tagName !== 'A') score += 25;
    if (idInput && typeof idInput.compareDocumentPosition === 'function'
        && (idInput.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING)) {
        score += 30;
    }
    return score;
}

function findYoksisButtonIn(container, idInput = null, minScore = 1) {
    if (!container) return null;
    const clickables = container.querySelectorAll(getYoksisClickableSelector());
    let best = null;
    let bestScore = -1;
    for (const candidate of clickables) {
        const score = scoreYoksisKabulButton(candidate, idInput);
        if (score >= minScore && score > bestScore) {
            best = getYoksisClickableRoot(candidate);
            bestScore = score;
        }
    }
    return bestScore >= minScore ? best : null;
}

function isYoksisTextInput(element) {
    if (!element || element.readOnly) return false;
    const type = (element.getAttribute('type') || '').toLowerCase();
    return type !== 'button' && type !== 'submit' && type !== 'hidden'
        && type !== 'checkbox' && type !== 'radio' && type !== 'file';
}

function findYoksisKabulPair() {
    const allDocs = getAllDocs(document);
    const inputSelector = 'input:not([type="button"]):not([type="submit"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"])';

    for (const doc of allDocs) {
        let idInput = null;

        // Önce gerçek input metadata'sına bak. Ekran görüntüsündeki ZK alanı
        // dinamik bir id taşısa da title/placeholder içinde "Kabul Mektup Id"
        // sabit kalıyor.
        const inputCandidates = Array.from(doc.querySelectorAll(inputSelector))
            .map((input) => {
                if (!isYoksisControlUsable(input)) return null;
                // Öğrenci form tablosu / grid içindeki alanları arama kutusu sanma
                if (input.closest('.z-grid-body, .z-listbox-body')) return null;
                const labelText = input.labels?.[0]?.textContent || '';
                const metadata = normalizeYoksisText([
                    input.placeholder,
                    input.getAttribute('placeholder'),
                    input.title,
                    input.name,
                    input.id,
                    labelText
                ].join(' '));
                // Canlı YÖKSİS ekranındaki kabul kutusu, örneğin
                // tGDP49-chdextr kimliğiyle üretiliyor. Başlıktaki metin
                // yeniden çizim sırasında kısa süreliğine boşalsa bile bu
                // imzayı, pasaport sorgu alanlarına göre önceliklendir.
                const isAcceptanceEditor = /(?:-|_)chdextr$/i.test(input.id || '');
                if ((!metadata.includes('kabul') && !isAcceptanceEditor)
                    || metadata.includes('pasaport') || metadata.includes('tc') || metadata.includes('dogum') || metadata.includes('tarih')) return null;
                let score = 10;
                if (isAcceptanceEditor) score += 100;
                if (metadata.includes('mektup')) score += 30;
                if (metadata.includes('id')) score += 20;
                return { input, score };
            })
            .filter(Boolean)
            .sort((left, right) => right.score - left.score);
        idInput = inputCandidates[0]?.input || null;

        // Bazı YÖKSİS sürümlerinde placeholder metadata'sı eksik kalıyor;
        // bu durumda etiket ve aynı satırdaki input birlikte kullanılır.
        if (!idInput) {
            for (const row of doc.querySelectorAll('tr, .z-row, .form-row')) {
                if (!isYoksisControlUsable(row)) continue;
                const rowText = normalizeYoksisText(row.innerText || row.textContent || '');
                if (!rowText.includes('kabul') || !rowText.includes('id') || rowText.includes('tarih')) continue;
                const candidate = Array.from(row.querySelectorAll(inputSelector))
                    .find((input) => isYoksisTextInput(input) && isYoksisControlUsable(input));
                if (candidate) {
                    idInput = candidate;
                    break;
                }
            }
        }

        if (!idInput) continue;

        // 1. Önce input ile aynı satır veya hemen altındaki komşu satıra bak.
        const inputRow = idInput.closest('tr, .z-row, .form-row');
        let searchBtn = findYoksisButtonIn(inputRow, idInput);
        if (!searchBtn && inputRow?.nextElementSibling) {
            searchBtn = findYoksisButtonIn(inputRow.nextElementSibling, idInput)
                || findYoksisButtonIn(inputRow.nextElementSibling.nextElementSibling, idInput);
        }

        // 2. Ebeveyn kapsayıcılarda yukarı yürüyerek "Kabul Mektup Id İle Ara" butonunu bul.
        if (!searchBtn) {
            let parent = idInput.parentElement;
            let depth = 0;
            let fallbackLocalBtn = null;
            while (parent && parent !== doc.body && depth < 12) {
                const explicitBtn = findYoksisButtonIn(parent, idInput, 180);
                if (explicitBtn) {
                    searchBtn = explicitBtn;
                    break;
                }
                if (!fallbackLocalBtn) {
                    fallbackLocalBtn = findYoksisButtonIn(parent, idInput, 70);
                }
                parent = parent.parentElement;
                depth += 1;
            }
            if (!searchBtn) searchBtn = fallbackLocalBtn;
        }

        // 3. Son fallback: sayfadaki açık "Kabul ... Ara/Sorgula" butonu.
        if (!searchBtn) {
            searchBtn = findYoksisButtonIn(doc, idInput, 180);
        }

        return { idInput, searchBtn, doc };
    }

    return { idInput: null, searchBtn: null, doc: document };
}

function findKabulIdButton(idInput) {
    if (idInput) {
        let parent = idInput.closest('tr, .z-row, .form-row') || idInput.parentElement;
        for (let depth = 0; parent && parent !== document.body && depth < 10; depth += 1, parent = parent.parentElement) {
            const btn = findYoksisButtonIn(parent, idInput, 70);
            if (btn) return btn;
        }
    }
    return findYoksisKabulPair().searchBtn;
}

function findKabulIdInput() {
    return findYoksisKabulPair().idInput;
}

function openYoksisDropdownMenu(menuElement) {
    if (!menuElement) return false;
    const doc = menuElement.ownerDocument || document;
    const win = doc.defaultView || window;

    try {
        if (win.zk && win.zk.Widget) {
            const w = win.zk.Widget.$(menuElement) || (menuElement.parentElement && win.zk.Widget.$(menuElement.parentElement));
            if (w) {
                if (typeof w.open === 'function') {
                    try { w.open(); } catch (_) {}
                }
                if (w.menupopup && typeof w.menupopup.open === 'function') {
                    try { w.menupopup.open(); } catch (_) {}
                }
            }
        }
    } catch (_) {}

    const rect = menuElement.getBoundingClientRect();
    const clientX = rect.left + (rect.width ? rect.width / 2 : 10);
    const clientY = rect.top + (rect.height ? rect.height / 2 : 10);

    const eventOpts = {
        bubbles: true,
        cancelable: true,
        view: win,
        clientX,
        clientY
    };

    ['pointerover', 'pointerenter', 'mouseover', 'mouseenter'].forEach((type) => {
        try {
            menuElement.dispatchEvent(new win.PointerEvent(type, eventOpts));
        } catch (_) {
            try {
                menuElement.dispatchEvent(new win.MouseEvent(type, eventOpts));
            } catch (_) {}
        }
    });

    return true;
}

function findYoksisMenuEntry(expectedText) {
    const expected = normalizeYoksisText(expectedText);
    const selectors = '.z-menu, .z-menu-item, .z-menuitem, .z-menuitem-text, .z-menu-text, .z-menu-cnt, .z-menuitem-cnt, [role="menuitem"], a, button, span, div';
    const matches = [];
    for (const doc of getAllDocs(document)) {
        for (const element of doc.querySelectorAll(selectors)) {
            if (!isYoksisControlUsable(element)) continue;
            const normText = normalizeYoksisText(element.innerText || element.textContent || '');
            if (!normText) continue;
            const isMatch = normText === expected || (expected.length >= 8 && normText.includes(expected)) || (normText.length >= 8 && expected.includes(normText));
            if (!isMatch) continue;
            const clickable = element.closest('.z-menu-item, .z-menuitem, .z-menu, [role="menuitem"], a, button') || element;
            if (!isYoksisControlUsable(clickable)) continue;
            matches.push(clickable);
        }
    }
    return matches.sort((first, second) => first.querySelectorAll('*').length - second.querySelectorAll('*').length)[0] || null;
}

async function waitForYoksisKabulSearch(timeoutMs = 12_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const pair = findYoksisKabulPair();
        if (pair.idInput && pair.searchBtn) return pair;
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('YÖKSİS YKN Talebi V2 ekranındaki Kabul Mektup ID arama alanı bulunamadı.');
}

function waitForYoksisMenuEntry(timeoutMs = 8_000) {
    observeYoksisDomChanges();
    const entry = findYoksisMenuEntry('Göç İdaresinden YKN Talebi V2');
    if (entry) return Promise.resolve(entry);

    return new Promise((resolve, reject) => {
        const observers = [];
        let timeoutId;
        const cleanup = () => {
            observers.forEach((observer) => observer.disconnect());
            clearTimeout(timeoutId);
        };
        const check = () => {
            const visibleEntry = findYoksisMenuEntry('Göç İdaresinden YKN Talebi V2');
            if (!visibleEntry) return;
            cleanup();
            resolve(visibleEntry);
        };

        for (const doc of getAllDocs(document)) {
            const root = doc.documentElement || doc.body;
            if (!root || typeof MutationObserver === 'undefined') continue;
            const observer = new MutationObserver(check);
            observer.observe(root, {
                attributes: true,
                attributeFilter: ['aria-hidden', 'class', 'style'],
                childList: true,
                subtree: true
            });
            observers.push(observer);
        }

        timeoutId = setTimeout(() => {
            cleanup();
            reject(new Error('Öğrenci İşlemleri menüsünde Göç İdaresinden YKN Talebi V2 bulunamadı.'));
        }, timeoutMs);
        check();
    });
}

let pendingYoksisSearch = null;
let confirmedYoksisSearch = null;

async function openYoksisYknRequestScreen() {
    const navigationStartedAt = performance.now();
    const existingScreen = findYoksisKabulPair();
    if (hasPopulatedYoksisStudentForm() || (existingScreen.idInput && existingScreen.searchBtn)) {
        return { success: true, alreadyOpen: true, durationMs: Math.round(performance.now() - navigationStartedAt) };
    }

    const studentMenu = findYoksisMenuEntry('Öğrenci İşlemleri');
    if (!studentMenu) {
        throw new Error('YÖKSİS Öğrenci İşlemleri menüsü bulunamadı veya açılamadı.');
    }

    openYoksisDropdownMenu(studentMenu);

    const yknMenuEntry = await waitForYoksisMenuEntry();

    const targetToClick = yknMenuEntry.tagName === 'A' ? yknMenuEntry : (yknMenuEntry.querySelector('a') || yknMenuEntry);
    simulateButtonClick(targetToClick);

    await waitForYoksisKabulSearch();
    return { success: true, alreadyOpen: false, durationMs: Math.round(performance.now() - navigationStartedAt) };
}

function simulateButtonClick(element) {
    if (!element) return false;
    const win = element.ownerDocument?.defaultView || window;
    try { element.focus(); } catch (_) {}

    const rect = element.getBoundingClientRect();
    const clientX = rect.left + (rect.width ? rect.width / 2 : 10);
    const clientY = rect.top + (rect.height ? rect.height / 2 : 10);

    const mouseOpts = {
        bubbles: true,
        cancelable: true,
        view: win,
        clientX,
        clientY,
        button: 0,
        buttons: 1
    };

    try {
        element.dispatchEvent(new PointerEvent('pointerover', mouseOpts));
        element.dispatchEvent(new PointerEvent('pointerenter', mouseOpts));
        element.dispatchEvent(new PointerEvent('pointerdown', mouseOpts));
    } catch (_) {}

    element.dispatchEvent(new MouseEvent('mouseover', mouseOpts));
    element.dispatchEvent(new MouseEvent('mouseenter', mouseOpts));
    element.dispatchEvent(new MouseEvent('mousedown', mouseOpts));

    const mouseUpOpts = { ...mouseOpts, buttons: 0 };
    try {
        element.dispatchEvent(new PointerEvent('pointerup', mouseUpOpts));
    } catch (_) {}
    element.dispatchEvent(new MouseEvent('mouseup', mouseUpOpts));

    // dispatchEvent('click') ve element.click() birlikte kullanıldığında aynı
    // ZK komutu iki kez gönderiliyordu. Native click tek gerçek tıklama olsun.
    const nestedNativeBtn = (element.tagName !== 'BUTTON' && element.tagName !== 'INPUT' && element.tagName !== 'A')
        ? element.querySelector?.('button, input[type="button"], input[type="submit"]')
        : null;
    const clickTarget = (nestedNativeBtn && isYoksisControlUsable(nestedNativeBtn)) ? nestedNativeBtn : element;
    try { clickTarget.click(); } catch (_) { return false; }

    return true;
}

function triggerZkClick(buttonElement, inputElement, kabulId) {
    if (!buttonElement && !inputElement) return false;
    const targetEl = buttonElement || inputElement;
    const win = targetEl.ownerDocument?.defaultView || window;

    try {
        if (win.zk && win.zk.Widget) {
            if (buttonElement) {
                let wb = null;
                for (let current = buttonElement, depth = 0; current && depth < 6 && !wb; current = current.parentElement, depth += 1) {
                    wb = win.zk.Widget.$(current);
                }
                if (wb && typeof wb.fire === 'function') {
                    wb.fire('onClick', null, { toServer: true });
                    return true;
                }
            }
        }
        if (buttonElement) {
            simulateButtonClick(buttonElement);
            return true;
        }
        if (inputElement) {
            inputElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, view: win }));
            inputElement.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, view: win }));
            if (win.zk && win.zk.Widget) {
                const wi = win.zk.Widget.$(inputElement);
                if (wi && typeof wi.fire === 'function') {
                    try { wi.fire('onOK', null, { toServer: true }); } catch (_) {}
                }
            }
            return true;
        }
    } catch (_) {
        return false;
    }
    return false;
}

function waitForYoksisSearchControls(timeoutMs = 12_000) {
    // Yeni açılan YÖKSİS sekmesinde ZK uygulaması oturum ve ekran bileşenlerini
    // birkaç saniye sonra oluşturabiliyor. Kısa sabit süre, Tek Tık akışının
    // kodu yazmadan "alan bulunamadı" hatasıyla bitmesine neden oluyordu.
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const initialPair = findYoksisKabulPair();
        if (initialPair.idInput && initialPair.searchBtn) {
            resolve(initialPair);
            return;
        }



        const intervalId = setInterval(() => {
            if (typeof chrome === 'undefined' || !chrome?.runtime?.id) {
                clearInterval(intervalId);
                reject(new Error('Eklenti bağlantısı kesildi.'));
                return;
            }
            const pair = findYoksisKabulPair();
            if (pair.idInput && pair.searchBtn) {
                clearInterval(intervalId);
                resolve(pair);
                return;
            }
            if (Date.now() >= deadline) {
                clearInterval(intervalId);
                if (pair.idInput) {
                    resolve(pair);
                    return;
                }
                reject(new Error('YÖKSİS Kabul Mektubu alanı hazır olmadı.'));
            }
        }, 200);
    });
}

function getYoksisFormFingerprint() {
    const parts = [];
    for (const doc of getAllDocs(document)) {
        const controls = doc.querySelectorAll('input, select, textarea');
        for (const control of controls) {
            const type = (control.type || '').toLowerCase();
            if (type === 'hidden' || type === 'button' || type === 'submit') continue;
            const row = control.closest('tr');
            const label = row ? (row.innerText || row.textContent || '') : '';
            const metadata = `${control.id || ''} ${control.name || ''} ${control.placeholder || ''} ${label}`
                .toLocaleLowerCase('tr-TR');
            // Arama kutusuna kabul kodunu yazmak formun değiştiği anlamına
            // gelmez; bu alan imzaya girerse eski öğrenci formu yanlışlıkla
            // yeni sonuç olarak doğrulanır.
            if (metadata.includes('kabul') || metadata.includes('mektup') || metadata.includes('sorgula')) continue;
            parts.push([
                control.id || control.name || control.placeholder || control.type || control.tagName,
                String(control.value || ''),
                String(label).replace(/\s+/g, ' ').trim()
            ].join('|'));
        }
    }
    return parts.join('||');
}

function getYoksisFormState() {
    observeYoksisDomChanges();
    return {
        fingerprint: getYoksisFormFingerprint(),
        domRevision: yoksisDomRevision,
        hasPopulatedStudentForm: hasPopulatedYoksisStudentForm()
    };
}

// Kabul kodu alanının onChange olayı da ZK'de bağımsız bir AU/DOM güncellemesi
// üretebilir. ZK meşgulse AU isteğinin bitmesini, DOM değişiyorsa sakinleşmesini
// akıllı biçimde bekleyip baseline'ı ancak ondan sonra alıyoruz.
async function waitForYoksisSearchControlsToSettle(options = {}) {
    const response = await runZkCommand({ action: 'waitForIdle', ...options });
    if (!response.success) throw new Error('YÖKSİS sunucu güncellemesi tamamlanmadı; arama gönderilmedi.');
    return response;
}

function getYoksisStudentFormControls() {
    const aliases = [['Adı', 'Öğrenci Adı'], ['Soyadı'], ['Anne Adı'], ['Baba Adı'], ['Belge No'], ['Uyruk Kimlik No', 'Uyruk Kimlik Numarası', 'Kimlik No']];
    const controls = aliases.flatMap(labels => getAllDocs(document).map(root =>
        globalThis.YknFieldTargets.find({ root, labels, kind: 'existing-text' })
    ));
    return [...new Set(controls.filter(Boolean))];
}

function getYoksisStudentResetFingerprint(controls) {
    return controls.map(control => [
        control.id || control.name || control.type || control.tagName,
        String(control.value || '').trim(),
        String(control.disabled),
        String(control.readOnly)
    ].join('|')).sort().join('||');
}

function hasPopulatedYoksisStudentForm() {
    return getYoksisStudentFormControls().some(control => String(control.value || '').trim());
}

function hasEditableYoksisStudentFields() {
    return getYoksisStudentFormControls().some(control => !control.disabled && !control.readOnly);
}

function canOfferManualYoksisTransfer(formSignals, semanticMatch) {
    return formSignals >= 2 && hasEditableYoksisStudentFields() && semanticMatch !== false;
}

function hasYoksisStudentResetCompleted(previousFingerprint) {
    const controls = getYoksisStudentFormControls();
    const hasUnclearedEditableValue = controls.some(control =>
        String(control.value || '').trim() && !control.disabled && !control.readOnly
    );
    return !hasUnclearedEditableValue
        && getYoksisStudentResetFingerprint(controls) !== previousFingerprint;
}

function isYoksisFormResetApproved(request) {
    if (request?.requireConfirm === true) {
        return window.confirm('YÖKSİS formunda önceki öğrenciye ait bilgiler var. Kaydedilmemiş bilgiler silinebilir. Yeni öğrenci için formu temizlemeyi onaylıyor musunuz?');
    }
    if (typeof window.confirm === 'function') {
        try {
            const fnSource = Function.prototype.toString.call(window.confirm);
            if (!fnSource.includes('[native code]') && !fnSource.includes('notImplemented')) {
                return window.confirm('YÖKSİS formunda önceki öğrenciye ait bilgiler var. Kaydedilmemiş bilgiler silinebilir. Yeni öğrenci için formu temizlemeyi onaylıyor musunuz?');
            }
        } catch (_) {}
    }
    return true;
}

function dismissExistingYoksisModal() {
    const allDocs = getAllDocs(document);
    for (const doc of allDocs) {
        const modals = doc.querySelectorAll(
            '.z-window-modal, .z-window-highlighted, .z-messagebox-window, .z-messagebox, [class*="z-window-modal"], [class*="z-window-highlighted"], [class*="z-messagebox"]'
        );
        for (const modal of modals) {
            if (!isYoksisControlUsable(modal)) continue;
            const buttons = modal.querySelectorAll('button, .z-button, [class*="z-button"], a, input[type="button"], [role="button"]');
            for (const btn of buttons) {
                if (!isYoksisControlUsable(btn)) continue;
                const bTxt = normalizeYoksisText(btn.innerText || btn.textContent || btn.value || '');
                if (bTxt.includes('tamam') || bTxt === 'ok' || bTxt.includes('kapat')) {
                    const target = getYoksisClickableRoot(btn) || btn;
                    triggerZkClick(target);
                    break;
                }
            }
        }
    }
}

async function prepareYoksisSearchControls(request) {
    dismissExistingYoksisModal();
    pendingYoksisSearch = null;
    confirmedYoksisSearch = null;
    if (hasPopulatedYoksisStudentForm()) {
        const previousFingerprint = getYoksisStudentResetFingerprint(getYoksisStudentFormControls());
        const rejectProtectedForm = (msg) => {
            const err = new Error(msg);
            err.allowMainFallback = false;
            return err;
        };
        if (!isYoksisFormResetApproved(request)) {
            throw rejectProtectedForm('Yeni öğrenci onayı verilmedi; önceki form korundu.');
        }
        try {
            const reset = await waitForYoksisSearchControlsToSettle({ resetStudentForm: true, requestId: request?.requestId });
            if (!reset.resetPerformed) throw new Error('Güvenli yeni kayıt/temizle işlemi doğrulanamadı.');
            if (!hasYoksisStudentResetCompleted(previousFingerprint)) {
                throw new Error('YÖKSİS temizle işlemi tamamlanmadı; önceki öğrenci alanları dolu veya kilitli kaldı.');
            }
        } catch (error) {
            console.warn('YÖKSİS new record reset failed.', { errorName: error.name });
            throw rejectProtectedForm(error.message);
        }
    }
    return await waitForYoksisSearchControls();
}

function checkYoksisErrorModal() {
    const allDocs = getAllDocs(document);
    for (const doc of allDocs) {
        const modals = doc.querySelectorAll(
            '.z-window-modal, .z-window-highlighted, .z-messagebox-window, .z-messagebox, [class*="z-window-modal"], [class*="z-window-highlighted"], [class*="z-messagebox"]'
        );
        for (const modal of modals) {
            if (!isYoksisControlUsable(modal)) continue;
            const modalText = (modal.innerText || modal.textContent || '').trim();
            const lowerText = modalText.toLocaleLowerCase('tr-TR');
            const isErrorOrNotFound = lowerText.includes('bulunamadı')
                || lowerText.includes('bulunamadi')
                || lowerText.includes('kayıt yok')
                || lowerText.includes('kayit yok')
                || lowerText.includes('geçersiz')
                || lowerText.includes('gecersiz')
                || lowerText.includes('hata')
                || lowerText.includes('uyarı')
                || lowerText.includes('uyari')
                || lowerText.includes('not found');

            if (isErrorOrNotFound) {
                const buttons = modal.querySelectorAll('button, .z-button, [class*="z-button"], a, input[type="button"], [role="button"]');
                for (const btn of buttons) {
                    if (!isYoksisControlUsable(btn)) continue;
                    const bTxt = normalizeYoksisText(btn.innerText || btn.textContent || btn.value || '');
                    if (bTxt.includes('tamam') || bTxt === 'ok' || bTxt.includes('kapat')) {
                        const target = getYoksisClickableRoot(btn) || btn;
                        triggerZkClick(target);
                        try { target.click(); } catch (_) {}
                        break;
                    }
                }
                return modalText;
            }
        }
    }
    return null;
}

const BIRTH_DATE_LABELS = ['Doğum Tarihi', 'Date of Birth', 'Birth Date'];

function buildIdentityMatchOptions(expectedStudent) {
    if (!expectedStudent) return null;
    const expPassport = (expectedStudent.passportNo || expectedStudent.pasaportNo || '').trim().toUpperCase();
    const expName = (expectedStudent.studentName || expectedStudent.ad || expectedStudent.adi || expectedStudent.firstName || '').trim().toUpperCase();
    const expSurname = (expectedStudent.studentSurname || expectedStudent.soyad || expectedStudent.soyadi || expectedStudent.lastName || '').trim().toUpperCase();
    const expBirthDate = expectedStudent.birthDate || expectedStudent.dogumTarihi || '';

    if (!expPassport && !expName && !expSurname && !expBirthDate) return null;

    const currentDocNo = (findBelgeNoInMainPanel() || findBelgeNoInMainPanel('existing-text'))?.value?.trim().toUpperCase() || '';
    const currentName = readYoksisRecordValue(['Adı', 'Öğrenci Adı', 'Ad']).toUpperCase();
    const currentSurname = readYoksisRecordValue(['Soyadı', 'Öğrenci Soyadı', 'Soyad']).toUpperCase();
    const currentBirthDate = readYoksisRecordValue(BIRTH_DATE_LABELS);

    return {
        expectedPassport: expPassport,
        currentDocument: currentDocNo,
        expectedName: expName,
        currentName,
        expectedSurname: expSurname,
        currentSurname,
        expectedBirthDate: expBirthDate,
        currentBirthDate
    };
}

function classifyDateShape(value) {
    const text = String(value ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return 'YYYY-MM-DD';
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(text)) return 'DD.MM.YYYY';
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(text)) return 'DD/MM/YYYY';
    if (/^\d{2}-\d{2}-\d{4}$/.test(text)) return 'DD-MM-YYYY';
    return 'other';
}

function describeCurrentBirthDateSource() {
    const finder = globalThis.YknFieldTargets;
    if (!finder || typeof finder.describeMatch !== 'function') {
        return { labelMatched: '', candidateCount: 0, readFrom: 'none' };
    }
    const uniqueCandidates = new Map();
    for (const root of getAllDocs(document)) {
        const match = finder.describeMatch({ root, labels: BIRTH_DATE_LABELS, kind: 'text' });
        const controls = Array.isArray(match?.candidates) ? match.candidates : [];
        for (const control of controls) {
            if (!uniqueCandidates.has(control)) {
                uniqueCandidates.set(control, match.labelMatched || '');
            }
        }
    }
    const candidateCount = uniqueCandidates.size;
    const readFrom = candidateCount === 1 ? 'single' : (candidateCount > 1 ? 'ambiguous' : 'none');
    const labelMatched = candidateCount >= 1 ? ([...uniqueCandidates.values()][0] || '') : '';
    return { labelMatched, candidateCount, readFrom };
}

function buildExpectedKeysPresent(expectedStudent) {
    const src = expectedStudent || {};
    const hasValue = (val) => Boolean(String(val ?? '').trim());
    return {
        passportNo: hasValue(src.passportNo),
        studentName: hasValue(src.studentName),
        studentSurname: hasValue(src.studentSurname),
        birthDate: hasValue(src.birthDate),
        dogumTarihi: hasValue(src.dogumTarihi)
    };
}

function buildIdentityDiagnostics(expectedStudent) {
    const src = expectedStudent || {};
    const hasValue = (val) => Boolean(String(val ?? '').trim());
    const matchOptions = buildIdentityMatchOptions(expectedStudent);
    const explained = matchOptions ? window.YknStudentIdentity.explain(matchOptions) : null;
    const expectedBirthDateKeyUsed = hasValue(src.birthDate)
        ? 'birthDate'
        : (hasValue(src.dogumTarihi) ? 'dogumTarihi' : 'none');
    return {
        ...(explained || {}),
        expectedKeysPresent: buildExpectedKeysPresent(expectedStudent),
        expectedBirthDateKeyUsed,
        expectedBirthDateShape: classifyDateShape(matchOptions?.expectedBirthDate),
        currentBirthDateShape: classifyDateShape(matchOptions?.currentBirthDate),
        currentBirthDateSource: describeCurrentBirthDateSource()
    };
}

function checkSemanticStudentMatch(expectedStudent) {
    const matchOptions = buildIdentityMatchOptions(expectedStudent);
    if (!matchOptions) return null;
    return window.YknStudentIdentity.matches(matchOptions);
}

// YÖKSİS, kabul mektubu aramasından sonra formu doldurmak yerine belge bilgisini
// "Belge Sorgula" bölümüne taşıyıp giriş tarihi isteyebilir. Bu bir hata değildir;
// arama yeniden gönderilmeden tarih adımına geçilmelidir.
function hasYoksisDocumentQueryNotice() {
    return getAllDocs(document).some((doc) => Array.from(doc.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [class*="z-window"], [class*="z-messagebox"]'
    )).some((dialog) => {
        const rawText = dialog.textContent || '';
        if (rawText.length > 2_000) return false;
        const text = normalizeYoksisText(rawText);
        return text.includes('belgesorgulabolumuneaktarildi')
            && text.includes('giristarihi') && isYoksisControlUsable(dialog);
    }));
}

function readVisibleYoksisModalText() {
    for (const doc of getAllDocs(document)) {
        const modals = Array.from(doc.querySelectorAll('.z-window-modal, .z-window-highlighted, [class*="z-messagebox"], [role="dialog"], [role="alertdialog"]'))
            .filter(isYoksisControlUsable);
        const text = String(modals[0]?.innerText || modals[0]?.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) return text.slice(0, 300);
    }
    return '';
}

// Belge sorgusu kimlik alanlarını kilitli de doldurabilir; bu yüzden pasif alanlar da okunur.
function hasFilledYoksisIdentity() {
    return [['Adı', 'Öğrenci Adı', 'Ad'], ['Soyadı', 'Öğrenci Soyadı', 'Soyad']]
        .every((labels) => Boolean(readYoksisRecordValue(labels)));
}

function readYoksisRecordValue(labels) {
    const control = findTargetElementByFuzzyLabels(labels, 'input') || findTargetElementByFuzzyLabels(labels, 'existing-text');
    return String(control?.value || '').trim();
}

function waitForYoksisForm(timeoutMs = 6000, options = {}) {
    const deadline = Date.now() + timeoutMs;
    const afterFingerprint = options.afterFingerprint || '';
    const afterDomRevision = Number.isFinite(options.afterDomRevision)
        ? options.afterDomRevision
        : null;
    const requireFreshResult = options.requireFreshResult === true;
    const expectedStudent = options.expectedStudent || null;
    let stableChecks = 0;
    let previousFingerprint = '';
    let lastReadinessSignals = null;

    return new Promise((resolve, reject) => {
        let intervalId = null;
        let isDone = false;

        const cleanup = () => {
            if (isDone) return;
            isDone = true;
            if (intervalId) {
                clearInterval(intervalId);
                intervalId = null;
            }
            yoksisDomChangeListeners.delete(onDomChange);
        };

        const checkForm = () => {
            if (isDone) return;

            // 1. Erken hata/bulunamadı modalı kontrolü (10 sn timeout beklemeden anında yakala)
            const modalError = checkYoksisErrorModal();
            if (modalError) {
                cleanup();
                reject(new Error(`YÖKSİS: ${modalError}`));
                return;
            }

            if (!options.documentQuerySubmitted && hasYoksisDocumentQueryNotice()) {
                cleanup();
                const error = new Error('YÖKSİS ülkeye son giriş tarihini istiyor.');
                error.documentQueryRequired = true;
                reject(error);
                return;
            }

            const formSignals = [
                findTargetElementByFuzzyLabels(['Anne Adı', 'Ana Adı', 'Anne İsmi', 'Ana İsmi', 'Mother Name', "Mother's Name"], 'input'),
                findTargetElementByFuzzyLabels(['Baba Adı', 'Baba İsmi', 'Father Name', "Father's Name"], 'input'),
                findTargetElementByFuzzyLabels(['Adı', 'Ad', 'Öğrenci Adı', 'First Name', 'Given Name'], 'input'),
                findTargetElementByFuzzyLabels(['Soyadı', 'Soyad', 'Öğrenci Soyadı', 'Last Name', 'Surname'], 'input'),
                findTargetElementByFuzzyLabels(['Doğum Tarihi', 'Date of Birth', 'Birth Date'], 'input'),
                findBelgeNoInMainPanel(),
                findTargetElementByFuzzyLabels(['Uyruk Kimlik No', 'Uyruk Kimlik Numarası', 'Kimlik No'], 'input'),
                findTargetElementByFuzzyLabels(['Uyruğu', 'Uyruk', 'Nationality'], 'select') || findTargetElementByFuzzyLabels(['Uyruğu', 'Uyruk', 'Nationality'], 'input'),
                findTargetElementByFuzzyLabels(['Cinsiyet', 'Cinsiyeti', 'Gender'], 'input')
            ].filter(Boolean).length;
            const hasPhotoInput = Boolean(findYoksisFileInput(findPhotoUploadButton()));
            const hasPhotoBtn = Boolean(findPhotoUploadButton());
            const hasPhotoControl = hasPhotoInput || hasPhotoBtn;
            const fingerprint = getYoksisFormFingerprint();
            const formChangedAfterSearch = !afterFingerprint || fingerprint !== afterFingerprint;
            const domChangedAfterSearch = afterDomRevision === null || yoksisDomRevision > afterDomRevision;
            // Sonuç formu, önceki formdan alan değeri bakımından ayırt edilemeyebilir.
            // Bu durumda ancak arama tıklamasından sonra gelen ZK DOM güncellemesi
            // yeni bir sonuç olduğuna dair kanıttır.
            const hasFreshSearchResult = requireFreshResult
                ? (formChangedAfterSearch || domChangedAfterSearch)
                : formChangedAfterSearch;

            // 2. Semantik kimlik çapraz doğrulaması
            const semanticMatch = checkSemanticStudentMatch(expectedStudent);
            const isExpectedStudent = options.documentQuerySubmitted ? semanticMatch === true : semanticMatch !== false;

            stableChecks = fingerprint && fingerprint === previousFingerprint ? stableChecks + 1 : 0;
            previousFingerprint = fingerprint;

            // Belge sorgusundan sonra boş form yeterli değildir: YÖKSİS'in ad ve soyadı
            // gerçekten doldurmuş olması gerekir.
            const hasBasicControls = options.documentQuerySubmitted
                ? hasFilledYoksisIdentity()
                : formSignals >= 2 || (formSignals >= 1 && hasPhotoControl);
            lastReadinessSignals = {
                formSignals,
                hasEditableStudentFields: hasEditableYoksisStudentFields(),
                hasPhotoControl,
                formChangedAfterSearch,
                domChangedAfterSearch,
                semanticMatch,
                stableChecks,
                manualOverrideAvailable: canOfferManualYoksisTransfer(formSignals, semanticMatch)
            };

            // Form temel alanlara ve yeni sonuç kanıtına sahipse:
            // - En az iki öğrenci alanı veya bir alan + fotoğraf kontrolü görünür olmalı
            // - İki ardışık sabit kontrol (~160ms) ve boşta ZK durumu aranmalı
            if (hasBasicControls && hasFreshSearchResult && isExpectedStudent
                && stableChecks >= 2 && !isZkProcessing()) {
                cleanup();
                resolve();
                return;
            }

            if (Date.now() >= deadline) {
                cleanup();
                const modalText = options.documentQuerySubmitted ? readVisibleYoksisModalText() : '';
                const error = new Error(!options.documentQuerySubmitted
                    ? 'YÖKSİS öğrenci bilgi formu açılmadı.'
                    : modalText
                        ? `YÖKSİS: ${modalText}`
                        : !isExpectedStudent && hasBasicControls
                            ? 'YÖKSİS: Belge sorgusu bu öğrenciyle eşleşmeyen bir kayıt getirdi. YÖKSİS ekranını kontrol edin.'
                            : 'YÖKSİS: Belge Sorgula sonrasında öğrenci bilgileri gelmedi. Son giriş tarihini ve belge düzenleyen ülkeyi kontrol edip tekrar deneyin.');
                error.manualOverrideAvailable = !options.documentQuerySubmitted
                    && lastReadinessSignals?.manualOverrideAvailable === true;
                const signals = {
                    ...lastReadinessSignals,
                    accessibleDocumentCount: getAllDocs(document).length,
                    isZkBusy: isZkProcessing()
                };
                const failureReasons = [];
                if (!signals.hasEditableStudentFields) failureReasons.push('student_fields_missing');
                if (signals.formSignals < 2 && !(signals.formSignals >= 1 && signals.hasPhotoControl)) failureReasons.push('form_controls_insufficient');
                if (!formChangedAfterSearch && !domChangedAfterSearch) failureReasons.push('no_fresh_search_result');
                if (signals.semanticMatch === false) failureReasons.push('student_identity_mismatch');
                if (signals.stableChecks < 2) failureReasons.push('form_not_stable');
                if (signals.isZkBusy) failureReasons.push('yoksis_still_processing');
                const readinessPayload = {
                    ...signals,
                    failureReasons
                };
                if (signals.semanticMatch === false) {
                    readinessPayload.identity = buildIdentityDiagnostics(expectedStudent);
                }
                console.warn('[YKN_FORM_READINESS] Öğrenci formu doğrulanamadı.', JSON.stringify(readinessPayload));
                reject(error);
            }
        };

        let debounceTimer = null;
        const onDomChange = () => {
            if (isDone) return;
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(checkForm, 30);
        };

        observeYoksisDomChanges();
        yoksisDomChangeListeners.add(onDomChange);

        intervalId = setInterval(checkForm, 80);
        checkForm();
    });
}

// YÖKSİS: "Belge No" alanını bul (Hata Düzeltildi - Kesin TD Araması)
function findBelgeNoInMainPanel(kind = 'input') {
    const control = findTargetElementByFuzzyLabels(['Belge No'], kind);
    return control && !isInYoksisDocumentQuerySection(control) ? control : null;
}

// Soldaki "Belge Sorgula" bölümünün de "Belge No" alanı vardır; o alanın dolması
// öğrenci formunun geldiği anlamına gelmez.
function isInYoksisDocumentQuerySection(control) {
    for (let scope = control.parentElement; scope && scope !== control.ownerDocument.body; scope = scope.parentElement) {
        const text = normalizeYoksisText(scope.textContent);
        if (text.includes('soyadi') || text.includes('anneadi')) return false;
        if (text.includes('ulkeyegiristarihi')) return true;
    }
    return false;
}

function findTargetElementByFuzzyLabel(labelText, tagName) {
    return findTargetElementByFuzzyLabels([labelText], tagName);
}

function findTargetElementByFuzzyLabels(labelTexts, tagName) {
    const candidates = getAllDocs(document).map(root => globalThis.YknFieldTargets.find({
        root, labels: labelTexts, kind: ['select', 'existing-text'].includes(tagName) ? tagName : 'text'
    })).filter(Boolean);
    const unique = [...new Set(candidates)];
    return unique.length === 1 ? unique[0] : null;
}

function findPhotoUploadButton() {
    const norm = (s) => (s || '')
        .toLocaleLowerCase('tr-TR')
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ş/g, 's')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c')
        .replace(/ı/g, 'i')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, '');

    const allDocs = getAllDocs(document);
    for (const doc of allDocs) {
        // 1. Text-based search across clickable elements
        const clickables = doc.querySelectorAll('button, a, input[type="button"], span.z-button, div.z-button, [role="button"]');
        for (const el of clickables) {
            if (!isYoksisControlUsable(el)) continue;
            const t = norm(el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || el.id || '');
            if (t.includes('fotograf') && (t.includes('yukle') || t.includes('sec') || t.includes('ekle'))) {
                return el;
            }
        }

        // 2. Search in table row containing "Fotoğraf Adı"
        const allLabels = doc.querySelectorAll('span, td, div, label, b');
        for (const lbl of allLabels) {
            if (!isYoksisControlUsable(lbl)) continue;
            const t = norm(lbl.innerText || lbl.textContent || '');
            if (t.includes('fotografadi') || t === 'fotograf') {
                const row = lbl.closest('tr') || lbl.closest('div') || lbl.parentElement;
                if (row) {
                    const btn = row.querySelector('button, a, input[type="button"], .z-button, [role="button"]');
                    if (isYoksisControlUsable(btn)) return btn;
                }
            }
        }

        // 3. Fallback: Any element with upload attribute or upload class
        const uploadEl = doc.querySelector('[upload], .z-upload, .z-fileupload');
        if (isYoksisControlUsable(uploadEl)) {
            if (uploadEl.matches('button, a, input[type="button"], .z-button, [role="button"]')) return uploadEl;
            const inner = uploadEl.querySelector('button, a, input[type="button"], .z-button, [role="button"]');
            if (inner) return inner;
        }
    }

    return null;
}

function findYoksisFileInput(photoBtn) {
    if (!photoBtn) {
        const allDocs = getAllDocs(document);
        for (const d of allDocs) {
            const fi = d.querySelector('input[type="file"]');
            if (fi && isYoksisControlUsable(fi.parentElement)) return fi;
        }
        return null;
    }

    // 1. Inside the button
    let inp = photoBtn.querySelector('input[type="file"]');
    if (inp) return inp;

    // 2. Sibling or same parent
    inp = photoBtn.parentElement?.querySelector('input[type="file"]');
    if (inp) return inp;

    // 3. In the same row or container
    const row = photoBtn.closest('tr, td, table, .z-groupbox, .z-panel, fieldset, form');
    if (row) {
        inp = row.querySelector('input[type="file"]');
        if (inp) return inp;
    }

    // 4. ZK Widget uploader reference
    const win = photoBtn.ownerDocument?.defaultView || window;
    try {
        if (win.zk && win.zk.Widget) {
            const w = win.zk.Widget.$(photoBtn);
            if (w) {
                if (w._uplder) {
                    const u = w._uplder;
                    inp = (u.form && u.form.querySelector('input[type="file"]')) ||
                          (u._form && u._form.querySelector('input[type="file"]')) ||
                          u.input || u._input;
                }
                if (!inp && w.uuid) {
                    inp = photoBtn.ownerDocument.querySelector('form[id*="' + w.uuid + '"] input[type="file"], input[type="file"][id*="' + w.uuid + '"]');
                }
            }
        }
    } catch (_) {}
    if (inp) return inp;

    // 5. Check all file inputs in ownerDocument
    const allDocInputs = Array.from((photoBtn.ownerDocument || document).querySelectorAll('input[type="file"]')).filter((input) => isYoksisControlUsable(input.parentElement));
    if (allDocInputs.length === 1) return allDocInputs[0];
    if (allDocInputs.length > 1) {
        const btnRect = photoBtn.getBoundingClientRect();
        let closest = null;
        let minDist = Infinity;
        for (let i = 0; i < allDocInputs.length; i++) {
            const r = allDocInputs[i].getBoundingClientRect();
            const d = Math.hypot(r.left - btnRect.left, r.top - btnRect.top);
            if (d < minDist) { minDist = d; closest = allDocInputs[i]; }
        }
        return closest || allDocInputs[0];
    }

    for (const doc of getAllDocs(document)) {
        if (doc === photoBtn.ownerDocument) continue;
        const frameInput = doc.querySelector('input[type="file"]');
        if (frameInput && isYoksisControlUsable(frameInput.parentElement)) return frameInput;
    }

    return null;
}

function base64ToFile(base64Data, filename) {
    const cleanName = filename || 'ogrenci_foto.jpg';
    let mime = 'image/jpeg';
    let byteChars;

    if (base64Data.includes(',')) {
        const parts = base64Data.split(',');
        const match = parts[0].match(/:(.*?);/);
        if (match) mime = match[1];
        byteChars = atob(parts[1]);
    } else {
        byteChars = atob(base64Data);
    }

    const byteNums = new Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i++) {
        byteNums[i] = byteChars.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNums);
    const blob = new Blob([byteArray], { type: mime });
    return new File([blob], cleanName, { type: mime, lastModified: Date.now() });
}

async function uploadPhotoToYoksis(photoBase64, fileName) {
    if (!photoBase64) return false;

    let photoBtn = null;
    let fileInput = null;

    // YÖKSİS fotoğraf bileşeni gecikmeli ve bazen iframe içinde oluşturuluyor.
    // Form alanları hazır olsa bile file input birkaç saniye sonra gelebilir.
    for (let attempt = 0; attempt < 100; attempt++) {
        photoBtn = findPhotoUploadButton();
        if (photoBtn) {
            try {
                photoBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
                photoBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true, view: window }));
            } catch (_) {}
        }

        fileInput = findYoksisFileInput(photoBtn);
        if (fileInput) break;

        await new Promise(r => setTimeout(r, 100));
    }

    if (!fileInput) {
        console.warn('[YKN] YÖKSİS Fotoğraf file input bulunamadı.');
        return false;
    }

    const photoToken = `${fileName || 'foto'}_${photoBase64.length}_${photoBase64.slice(-15)}`;
    const currentToken = fileInput.getAttribute('data-ykn-photo-token');
    const currentStatus = fileInput.getAttribute('data-ykn-photo-status');

    if (currentToken === photoToken && (currentStatus === 'submitted' || currentStatus === 'file_assigned')) {
        console.info('[YKN] Fotoğraf daha önce atanmış; yinelenen yükleme engellendi.');
        return true;
    }

    try {
        const file = base64ToFile(photoBase64, fileName);
        const dt = new DataTransfer();
        dt.items.add(file);
        fileInput.files = dt.files;
        if (!fileInput.files || fileInput.files.length === 0) {
            console.warn('[YKN] Fotoğraf dosyası inputa atanamadı.');
            return false;
        }
        fileInput.setAttribute('data-ykn-photo-token', photoToken);
        fileInput.setAttribute('data-ykn-photo-status', 'file_assigned');

        fileInput.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        fileInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }));

        if (window.jq) {
            try { window.jq(fileInput).trigger('change'); } catch (_) {}
        }

        if (photoBtn && window.zk && window.zk.Widget) {
            try {
                let widgetElement = photoBtn;
                let w = null;
                // ZK widget çoğu sayfada görünen span/button üzerinde değil,
                // onun ebeveynindeki table/div üzerinde tutuluyor.
                for (let level = 0; level < 6 && widgetElement; level++) {
                    w = window.zk.Widget.$(widgetElement);
                    if (w) break;
                    widgetElement = widgetElement.parentElement;
                }
                if (w && w._uplder) {
                    const u = w._uplder;
                    if (!u._uploading) {
                        if (typeof u.start === 'function') {
                            u.start();
                        } else if (typeof u._send === 'function') {
                            u._send();
                        } else if (typeof u.send === 'function') {
                            u.send();
                        } else if (u.form && typeof u.form.submit === 'function') {
                            u.form.submit();
                        }
                    }
                    fileInput.setAttribute('data-ykn-photo-status', 'submitted');
                }
            } catch (_) {}
        }

        // Fotoğraf Adı kutucuğuna da anında dosya adını yazdır (varsa)
        try {
            const fotoAdiInput = findTargetElementByFuzzyLabel('Fotoğraf Adı', 'input');
            if (fotoAdiInput && !fotoAdiInput.value) {
                await simulateInput(fotoAdiInput, fileName);
            }
        } catch (_) {}

        console.info('[YKN] Fotoğraf dosyası YÖKSİS formuna eklendi.');
        return true;
    } catch (err) {
        console.error('[YKN] Fotoğraf yükleme hatası:', { errorName: err?.name || 'Error' });
        return false;
    }
}

function formatDateForYoksisInput(element, rawDate) {
    if (!rawDate) return '';
    const clean = String(rawDate).trim();
    if (element && (element.getAttribute('type') || '').toLowerCase() === 'date') {
        const parts = clean.split(/[./\-\s]+/).filter(Boolean);
        if (parts.length === 3) {
            let y, m, d;
            if (parts[0].length === 4) {
                [y, m, d] = parts;
            } else {
                [d, m, y] = parts;
            }
            if (String(y).length === 2) y = Number(y) <= 49 ? '20' + y : '19' + y;
            return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
        return clean;
    }

    const parts = clean.split(/[./\-\s]+/).filter(Boolean);
    if (parts.length === 3) {
        let d, m, y;
        if (parts[0].length === 4) {
            [y, m, d] = parts;
        } else {
            [d, m, y] = parts;
        }
        const dd = String(d).padStart(2, '0');
        const mm = String(m).padStart(2, '0');
        const yyyy = String(y).length === 2 ? (Number(y) <= 49 ? '20' + y : '19' + y) : String(y);
        return `${dd}.${mm}.${yyyy}`;
    }
    return clean;
}

function normalizeApplyText(value) {
    return (value || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, '');
}

function toApplyUrl(value) {
    if (!value || value === '#' || value.startsWith('javascript:')) return '';

    try {
        const url = new URL(value, location.href);
        if (url.hostname !== 'apply.topkapi.edu.tr' && !url.hostname.endsWith('.topkapi.edu.tr')) return '';
        return url.href;
    } catch (error) {
        return '';
    }
}

function extractElementUrl(element) {
    if (!element) return '';
    const rawHref = element.getAttribute?.('href') || '';
    const usableHref = rawHref && rawHref !== '#' && !rawHref.startsWith('#') && !rawHref.toLowerCase().startsWith('javascript:')
        ? element.href
        : '';
    const candidateValues = [
        usableHref,
        element.src,
        element.getAttribute?.('src'),
        element.getAttribute?.('data-href'),
        element.getAttribute?.('data-url'),
        element.getAttribute?.('data-link'),
        element.getAttribute?.('data-src'),
        element.getAttribute?.('data-file'),
        element.getAttribute?.('data')
    ];
    for (const candidate of candidateValues) {
        const resolved = toApplyUrl(candidate);
        if (resolved && !isNavigationOrInvalidUrl(resolved)) return resolved;
    }

    const onclick = element.getAttribute?.('onclick') || '';
    const embeddedValue = onclick.match(/['"]((?:https?:\/\/|\/)[^'"]+)['"]/i);
    return embeddedValue ? toApplyUrl(embeddedValue[1]) : '';
}

function findStudentProfileUrl(row) {
    if (!row) return '';
    const elements = row.querySelectorAll('a[href], [data-href], [data-url], [data-link], [onclick], button');
    for (const element of elements) {
        const url = extractElementUrl(element);
        const text = normalizeApplyText(element.innerText || element.textContent);
        if (url && url.includes('/applications') && !text.includes('sil')) return url;
    }

    for (const el of elements) {
        const appId = el.getAttribute('data-id') || el.getAttribute('data-application-id') || el.dataset?.id;
        const text = normalizeApplyText(el.innerText || el.textContent);
        if (appId && !text.includes('sil')) {
            return `https://apply.topkapi.edu.tr/panel/applications/${appId}`;
        }
    }

    const refCell = row.querySelector('td:nth-child(1)');
    if (refCell) {
        const refMatch = refCell.innerText.match(/\d+$/);
        if (refMatch) {
            return `https://apply.topkapi.edu.tr/panel/applications/${refMatch[0]}`;
        }
    }

    return '';
}

function isExcludedFromAcceptance(text) {
    if (!text) return false;
    const norm = normalizeApplyText(text);
    return norm.includes('pasaport') || norm.includes('passport')
        || norm.includes('diploma') || norm.includes('transkript') || norm.includes('transcript')
        || norm.includes('dekont') || norm.includes('makbuz') || norm.includes('receipt')
        || norm.includes('fotograf') || norm.includes('photo') || norm.includes('ikamet')
        || norm.includes('denklik') || norm.includes('kimlik');
}

function isOfferText(text) {
    if (!text) return false;
    const norm = normalizeApplyText(text);
    return norm.includes('teklif') || norm.includes('offer') || norm.includes('sartli') || norm.includes('conditional');
}

function isTrueAcceptanceText(text) {
    if (!text || isOfferText(text) || isExcludedFromAcceptance(text)) return false;
    const norm = normalizeApplyText(text);
    return norm.includes('kabulmektub')
        || norm.includes('resmikabul')
        || norm.includes('kesinkabul')
        || norm.includes('acceptanceletter')
        || norm.includes('officialacceptance')
        || norm.includes('finalacceptance')
        || (norm.includes('kabul') && (norm.includes('mektup') || norm.includes('belge')));
}

function isPassportText(text) {
    if (!text) return false;
    if (isOfferText(text) || isTrueAcceptanceText(text)) return false;
    const norm = normalizeApplyText(text);
    return norm.includes('pasaport') || norm.includes('passport');
}

function isAcceptanceLetterUrl(url) {
    if (!url) return false;
    const lower = url.toLowerCase();
    if (lower.includes('pasaport') || lower.includes('passport') || lower.includes('offer') || lower.includes('teklif') || lower.includes('sartli') || lower.includes('conditional')) return false;
    return lower.includes('acceptance-letter')
        || lower.includes('acceptance_letter')
        || lower.includes('acceptanceletter')
        || lower.includes('/verify-document/')
        || lower.includes('kabul-mektubu')
        || lower.includes('kabul_mektubu')
        || lower.includes('kabulmektubu');
}

function isPassportUrl(url) {
    if (!url) return false;
    const lower = url.toLowerCase();
    return lower.includes('pasaport') || lower.includes('passport');
}

function isOfficialAcceptanceLetterText(rawText) {
    return isTrueAcceptanceText(rawText);
}

function isOfficialAcceptanceLetterUrl(url) {
    return isAcceptanceLetterUrl(url);
}

function isAcceptanceLetterText(rawText) {
    return isTrueAcceptanceText(rawText);
}

function getDocumentType(text) {
    if (isTrueAcceptanceText(text)) {
        return 'acceptanceLetterUrl';
    }
    if (isPassportText(text)) {
        return 'passportDocumentUrl';
    }
    return '';
}

function getCropSourceType(text, url = '') {
    const norm = normalizeApplyText(`${text || ''} ${url || ''}`);
    if (norm.includes('fotoğraf') || norm.includes('fotograf') || norm.includes('photo') || norm.includes('vesikalik') || norm.includes('vesikalık') || norm.includes('biometrik')) return 'photo';
    if (norm.includes('pasaport') || norm.includes('passport')) return 'passport';
    return 'other';
}

function cleanCropSourceCandidateLabel(rawPart) {
    if (!rawPart) return '';
    const cleaned = String(rawPart)
        .replace(/\d{2}[./-]\d{2}[./-]\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?/g, ' ')
        .replace(/\b(?:görüntüle|goruntule|indir|download|view|önizle|onizle|preview|aç|ac|sil|delete)\b/gi, ' ')
        .replace(/^[\s\-:|•·]+|[\s\-:|•·]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned || cleaned.length < 2 || cleaned.length > 80) return '';
    const norm = normalizeApplyText(cleaned);
    if (!norm) return '';
    if (norm === 'yuklenendosyalar' || norm === 'yuklenenbelgeler' || norm === 'uploadedfiles'
        || norm === 'olusturulandosyalar' || norm === 'olusturulanbelgeler' || norm === 'generatedfiles'
        || norm === 'belgeler' || norm === 'dosyalar' || norm === 'islemler' || norm === 'actions') {
        return '';
    }
    return cleaned;
}

function getCropSourceLabel(type, titleText, itemText, selfText = '', itemContainer = null) {
    if (type === 'photo') return 'Fotoğraf';
    if (type === 'passport') return 'Pasaport';

    const rawCandidates = [];
    if (titleText) rawCandidates.push(titleText);
    if (selfText) rawCandidates.push(selfText);
    if (itemContainer) {
        const labelNodes = itemContainer.querySelectorAll('.fw-bolder, .fw-bold, .title, strong, b, h6, h5, a, span, td, div');
        for (const node of labelNodes) {
            const nodeText = node.innerText || node.textContent || '';
            if (nodeText) rawCandidates.push(nodeText);
        }
    }
    if (itemText) rawCandidates.push(itemText);

    for (const candidate of rawCandidates) {
        const parts = String(candidate).split(/\n|\r/);
        for (const part of parts) {
            const cleaned = cleanCropSourceCandidateLabel(part);
            if (cleaned) return cleaned;
        }
    }
    return 'Diğer belge';
}

function isNavigationOrInvalidUrl(url) {
    if (!url || url === '#' || url.startsWith('javascript:')) return true;
    try {
        const parsed = new URL(url, location.href);
        const current = new URL(location.href);
        const path = parsed.pathname.replace(/\/$/, '');
        const currentPath = current.pathname.replace(/\/$/, '');
        if (path === '/panel/applications' || path.endsWith('/edit') || path.endsWith('/delete')) return true;
        if (path === '/panel/dashboard' || path === '/panel' || path === '/logout' || path === '/login') return true;
        if (parsed.hash && (!parsed.pathname || (parsed.origin === current.origin && path === currentPath))) return true;
        return false;
    } catch (_) {
        return true;
    }
}

function isDocumentFileUrl(url) {
    if (!url) return false;
    const lower = url.toLowerCase();
    return lower.includes('/uploads')
        || lower.includes('/storage')
        || lower.includes('/download')
        || lower.includes('/document')
        || lower.includes('/files')
        || lower.includes('/media')
        || lower.includes('/belge')
        || lower.includes('/dosya')
        || lower.includes('/view')
        || /\.(?:pdf|jpe?g|png|webp|bmp)(?:$|\?)/i.test(lower);
}

function hasKnownUploadedDocumentKeyword(text) {
    if (!text) return false;
    const norm = normalizeApplyText(text);
    return norm.includes('pasaport')
        || norm.includes('passport')
        || norm.includes('diploma')
        || norm.includes('transkript')
        || norm.includes('transcript')
        || norm.includes('fotograf')
        || norm.includes('fotoğraf')
        || norm.includes('photo')
        || norm.includes('vesikalik')
        || norm.includes('vesikalık')
        || norm.includes('kimlik')
        || norm.includes('denklik')
        || norm.includes('dekont')
        || norm.includes('makbuz')
        || norm.includes('ikamet')
        || norm.includes('sinav')
        || norm.includes('sınav')
        || norm.includes('dilbelge');
}

function findApplyDocumentSection(matchKeywords, oppositeKeywords) {
    const candidates = Array.from(document.querySelectorAll(
        'h1, h2, h3, h4, h5, h6, .card-title, .card-header, .card-label, .fw-bolder, .fw-bold, .fs-3, .fs-4, .fs-5, .fs-6, strong, b, span, p, label, div'
    ));
    for (const el of candidates) {
        const rawText = (el.innerText || el.textContent || '').trim();
        const norm = normalizeApplyText(rawText);
        if (!norm || norm.length > 45) continue;
        if (!matchKeywords.some((kw) => norm.includes(kw))) continue;

        let bestContainer = null;
        let curr = el.parentElement;
        while (curr && curr !== document.body) {
            const currNorm = normalizeApplyText(curr.innerText || curr.textContent || '');
            if (oppositeKeywords.some((kw) => currNorm.includes(kw))) {
                break;
            }
            bestContainer = curr;
            if (curr.classList?.contains('card') || curr.tagName === 'SECTION') {
                return curr;
            }
            curr = curr.parentElement;
        }
        if (bestContainer) return bestContainer;
    }
    return null;
}

function getDocumentItemContainer(el, sectionRoot = null) {
    if (!el) return null;
    let best = el.closest('tr, li, .document-item') || null;
    if (best) return best;

    let curr = el.parentElement;
    while (curr && curr !== document.body && curr !== sectionRoot) {
        if (curr.classList?.contains('card')
            || curr.classList?.contains('card-body')
            || curr.classList?.contains('tab-pane')
            || curr.tagName === 'TBODY'
            || curr.tagName === 'TABLE'
            || curr.tagName === 'SECTION') {
            break;
        }
        const currText = (curr.innerText || curr.textContent || '').trim();
        const timestampMatches = currText.match(/\d{2}[./-]\d{2}[./-]\d{4}/g) || [];
        if (timestampMatches.length > 1) {
            break;
        }
        if (cleanCropSourceCandidateLabel(currText) || timestampMatches.length === 1) {
            best = curr;
        }
        curr = curr.parentElement;
    }
    return best || el.closest('.d-flex, .row, .col, div') || el.parentElement;
}

function isValidYoksisId(code) {
    if (!code || typeof code !== 'string') return false;
    const clean = code.trim().toUpperCase()
        .replace(/[–—−]/g, '-')
        .replace(/\s*-\s*/g, '-')
        .replace(/\s+/g, '-');
    if (clean.includes('SVG') || clean.includes('ICON') || clean.includes('BTN') || clean.includes('BADGE')) return false;
    if (clean.startsWith('202') || clean.startsWith('19')) return false;
    if (!/^[A-Z0-9]{2,4}-[A-Z0-9]{2,4}-[A-Z0-9]{2,4}$/.test(clean)) return false;
    return /\d/.test(clean);
}

function normalizeYoksisIdValue(value) {
    return String(value || '')
        .trim()
        .replace(/[–—−]/g, '-')
        .replace(/\s*-\s*/g, '-')
        .replace(/\s+/g, '-')
        .toUpperCase();
}

function findDirectKabulCode() {
    try {
        const bodyText = document.body ? document.body.innerText : '';
        const labeledMatch = bodyText.match(/(?:YÖKS[İI]S|YOKSIS)\s*(?:ID|KODU|NO|CODE)?\s*[:#\.\-–—]?\s*([A-Z0-9]{2,4}(?:\s*[-–—−]\s*|\s+)[A-Z0-9]{2,4}(?:\s*[-–—−]\s*|\s+)[A-Z0-9]{2,4})/i);
        if (labeledMatch && labeledMatch[1]) {
            const code = normalizeYoksisIdValue(labeledMatch[1]);
            if (isValidYoksisId(code)) {
                return code;
            }
        }
        const yoksisInputs = document.querySelectorAll('input[name*="yoksis" i], input[id*="yoksis" i], [data-yoksis-id]');
        for (const inp of yoksisInputs) {
            const val = inp.value || inp.getAttribute('data-yoksis-id');
            const clean = normalizeYoksisIdValue(val);
            if (isValidYoksisId(clean)) return clean;
        }
    } catch (_) {}
    return '';
}

function parseDateTimestamp(text) {
    if (!text) return 0;
    const m = text.match(/(\d{2})[./-](\d{2})[./-](\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return 0;
    const day = parseInt(m[1], 10);
    const month = parseInt(m[2], 10) - 1;
    const year = parseInt(m[3], 10);
    const hour = m[4] ? parseInt(m[4], 10) : 0;
    const min = m[5] ? parseInt(m[5], 10) : 0;
    const sec = m[6] ? parseInt(m[6], 10) : 0;
    return new Date(year, month, day, hour, min, sec).getTime() || 0;
}

function findDocumentActionUrl(container) {
    if (!container) return '';
    const candidates = Array.from(container.querySelectorAll('a[href], [data-href], [data-url], [data-link], button, [onclick]'));

    // Priority 1: explicitly looks like an acceptance letter or document URL
    for (const el of candidates) {
        const url = extractElementUrl(el);
        if (!url || isNavigationOrInvalidUrl(url)) continue;
        if (isAcceptanceLetterUrl(url)) return url;
    }

    // Priority 2: document view/download URL
    for (const el of candidates) {
        const url = extractElementUrl(el);
        if (!url || isNavigationOrInvalidUrl(url)) continue;
        const normUrl = url.toLocaleLowerCase('tr-TR');
        const text = (el.innerText || el.textContent || el.getAttribute('title') || '').toLocaleLowerCase('tr-TR');
        if (normUrl.includes('.pdf') || normUrl.includes('/download') || normUrl.includes('/document') || normUrl.includes('/uploads') || normUrl.includes('/storage') || normUrl.includes('/view') || normUrl.includes('/verify-document')) {
            return url;
        }
        if (text.includes('görüntüle') || text.includes('indir') || text.includes('view') || text.includes('download') || text.includes('pdf')) {
            return url;
        }
    }

    // Priority 3: any valid non-navigation URL
    for (const el of candidates) {
        const url = extractElementUrl(el);
        if (url && !isNavigationOrInvalidUrl(url)) {
            return url;
        }
    }
    return '';
}

function findDocumentLinks() {
    const links = {
        acceptanceLetterUrl: '',
        acceptanceCandidates: [],
        passportDocumentUrl: '',
        passportCandidates: [],
        cropSources: [],
        kabulId: ''
    };

    // Direct code if available on page
    const directCode = findDirectKabulCode();
    if (directCode) links.kabulId = directCode;

    // Detect section cards: "Oluşturulan Dosyalar" vs "Yüklenen Dosyalar"
    const generatedKeywords = ['olusturulandosya', 'olusturulanbelge', 'generatedfiles', 'generateddocuments'];
    const uploadedKeywords = ['yuklenendosya', 'yuklenenbelge', 'uploadedfiles', 'uploadeddocuments'];
    const generatedSection = findApplyDocumentSection(generatedKeywords, uploadedKeywords);
    const uploadedSection = findApplyDocumentSection(uploadedKeywords, generatedKeywords);

    const allClickables = Array.from(document.querySelectorAll('a[href], [data-url], [data-href], [data-link], [data-src], [data-file], button, [onclick], img[src], iframe[src], embed[src], object[data]'));
    const acceptanceCandidates = [];
    const passportCandidates = [];
    const cropSourceCandidates = [];

    for (const el of allClickables) {
        const url = extractElementUrl(el);
        if (!url || isNavigationOrInvalidUrl(url)) continue;
        if (el.closest('nav, aside, .aside, .sidebar, .navbar, .menu, .breadcrumb, .nav-tabs, [role="tablist"], header, footer')) {
            continue;
        }

        const selfText = (el.innerText || el.textContent || '').trim();
        const titleEl = el.querySelector('.fw-bolder, .fw-bold, .title, strong, b, h6, h5, span');
        const titleText = titleEl ? (titleEl.innerText || titleEl.textContent || '').trim() : '';
        const inGenerated = Boolean(generatedSection && generatedSection.contains(el));
        const inUploaded = Boolean(uploadedSection && uploadedSection.contains(el));
        const parentContainer = getDocumentItemContainer(el, uploadedSection || generatedSection);
        const parentText = parentContainer ? (parentContainer.innerText || parentContainer.textContent || '').trim() : '';

        const fullItemText = `${titleText} ${selfText} ${parentText}`;
        const isOffer = isOfferText(fullItemText) || isOfferText(titleText) || isOfferText(selfText);
        const isAcceptanceItem = isTrueAcceptanceText(titleText)
            || isTrueAcceptanceText(selfText)
            || isTrueAcceptanceText(fullItemText)
            || isAcceptanceLetterUrl(url);
        const timestamp = parseDateTimestamp(fullItemText) || parseDateTimestamp(selfText);
        const isUploadedDocumentCandidate = inUploaded
            || (!inGenerated && (
                timestamp > 0
                || hasKnownUploadedDocumentKeyword(fullItemText)
                || isPassportUrl(url)
                || (isDocumentFileUrl(url) && Boolean(el.closest('.card, .tab-pane, table, .document-item, .row')))
            ));

        if (!inGenerated && !isAcceptanceItem && !isOffer && isUploadedDocumentCandidate) {
            const sourceType = getCropSourceType(fullItemText, url);
            const sourceLabel = getCropSourceLabel(sourceType, titleText, parentText, selfText, parentContainer);
            cropSourceCandidates.push({
                url,
                label: sourceLabel,
                type: sourceType,
                priority: sourceType === 'photo' ? 0 : sourceType === 'passport' ? 1 : 2,
                inUploaded: inUploaded ? 1 : 0,
                timestamp
            });
        }

        // ACCEPTANCE LETTER EVALUATION:
        // STRICT RULE: Teklif Mektubu (Offer Letter) is NEVER an Acceptance Letter!
        if (!isOffer && !isPassportUrl(url)) {
            const isAcceptance = isTrueAcceptanceText(titleText)
                || isTrueAcceptanceText(selfText)
                || isTrueAcceptanceText(fullItemText);

            if (isAcceptance) {
                let score = 500;
                if (inGenerated) score += 1000;
                if (isAcceptanceLetterUrl(url)) score += 200;
                if (timestamp > 0) score += Math.floor(timestamp / 1000);
                acceptanceCandidates.push({ url, score, timestamp });
            }
        }

        // PASSPORT EVALUATION:
        if (!isOffer && !isTrueAcceptanceText(fullItemText)) {
            const isPassport = isPassportText(titleText)
                || isPassportText(selfText)
                || isPassportText(fullItemText)
                || isPassportUrl(url);

            if (isPassport && !isTrueAcceptanceText(titleText) && !isTrueAcceptanceText(selfText)) {
                let score = 500;
                if (inUploaded) score += 1000;
                if (isPassportUrl(url)) score += 300;
                if (timestamp > 0) score += Math.floor(timestamp / 1000);
                passportCandidates.push({ url, score });
            }
        }
    }

    // Sort acceptance candidates: newest and generated section first
    acceptanceCandidates.sort((a, b) => b.score - a.score);
    const uniqueAcceptanceUrls = Array.from(new Set(acceptanceCandidates.map(c => c.url)));
    if (uniqueAcceptanceUrls.length > 0) {
        links.acceptanceLetterUrl = uniqueAcceptanceUrls[0];
        links.acceptanceCandidates = uniqueAcceptanceUrls;
    }

    // Sort passport candidates
    passportCandidates.sort((a, b) => b.score - a.score);
    const uniquePassportUrls = Array.from(new Set(passportCandidates.map(c => c.url)));
    if (uniquePassportUrls.length > 0) {
        links.passportDocumentUrl = uniquePassportUrls[0];
        links.passportCandidates = uniquePassportUrls;
    }

    const uniqueCropSources = new Map();
    cropSourceCandidates
        .sort((a, b) => a.priority - b.priority || b.inUploaded - a.inUploaded || b.timestamp - a.timestamp)
        .forEach((source) => {
            const existing = uniqueCropSources.get(source.url);
            if (!existing) {
                uniqueCropSources.set(source.url, {
                    url: source.url,
                    label: source.label,
                    type: source.type
                });
            } else if ((existing.label === 'Diğer belge' && source.label && source.label !== 'Diğer belge')
                || (existing.type === 'other' && source.type !== 'other')) {
                uniqueCropSources.set(source.url, {
                    url: source.url,
                    label: source.label && source.label !== 'Diğer belge' ? source.label : existing.label,
                    type: source.type !== 'other' ? source.type : existing.type
                });
            }
        });
    for (const passportUrl of uniquePassportUrls) {
        if (passportUrl && !uniqueCropSources.has(passportUrl)) {
            uniqueCropSources.set(passportUrl, {
                url: passportUrl,
                label: 'Pasaport',
                type: 'passport'
            });
        }
    }
    links.cropSources = Array.from(uniqueCropSources.values());

    // Fallback ONLY if absolutely no true acceptance letter with "kabul" text was found
    if (!links.acceptanceLetterUrl) {
        for (const el of allClickables) {
            const url = extractElementUrl(el);
            if (!url || isNavigationOrInvalidUrl(url) || isPassportUrl(url)) continue;
            const fullText = (el.innerText || '') + ' ' + (el.closest('.d-flex, tr, .card, li')?.innerText || '');
            if (isOfferText(fullText)) continue; // STRICT REJECTION of Offer letters!
            if (isAcceptanceLetterUrl(url)) {
                links.acceptanceLetterUrl = url;
                links.acceptanceCandidates = [url];
                break;
            }
        }
    }

    // Fallback for passport if not found
    if (!links.passportDocumentUrl) {
        for (const el of allClickables) {
            const url = extractElementUrl(el);
            if (!url || isNavigationOrInvalidUrl(url)) continue;
            if (isPassportUrl(url)) {
                links.passportDocumentUrl = url;
                links.passportCandidates = [url];
                break;
            }
        }
    }

    return links;
}

function readFieldValue(target) {
    if (!target) return '';
    if (target.tagName === 'SELECT') return target.options[target.selectedIndex]?.text?.trim() || '';
    return (target.value || target.textContent || '').trim();
}

function findApplyFieldValue(labels) {
    const cleanNorm = (str) => (str || '')
        .toLocaleLowerCase('tr-TR')
        .replace(/[*:\s]/g, '');
    const normalizedLabels = (labels || []).map(cleanNorm).filter(Boolean);
    if (normalizedLabels.length === 0) return '';
    const isAdiSearch = normalizedLabels.some((l) => l === 'ad' || l === 'adi' || l === 'firstname' || l === 'givenname');
    const isSoyadSearch = normalizedLabels.some((l) => l === 'soyad' || l === 'soyadi' || l === 'lastname' || l === 'surname' || l === 'familyname');

    // 1. Check direct table cells
    const rows = document.querySelectorAll('tr');
    for (const row of rows) {
        const cells = row.querySelectorAll('td, th');
        if (cells.length < 2) continue;
        const cellText = cleanNorm(cells[0].innerText || cells[0].textContent);
        if (isAdiSearch && (cellText.includes('soyad') || cellText.includes('anne') || cellText.includes('baba'))) continue;
        if (isSoyadSearch && (cellText.includes('anne') || cellText.includes('baba'))) continue;
        const matches = normalizedLabels.some((val) => isAdiSearch ? (cellText === val || cellText === 'ogrenciadi') : (cellText === val || cellText.includes(val)));
        if (matches) {
            const inputInside = cells[1].querySelector('input, select, textarea');
            const value = inputInside ? readFieldValue(inputInside) : cells[1].innerText.trim();
            if (value) return value;
        }
    }

    // 2. Direct input in table cell with prevTd
    const targets = document.querySelectorAll('input, select, textarea');
    for (const target of targets) {
        const targetTd = target.closest('td, th');
        const prevTd = targetTd ? targetTd.previousElementSibling : null;
        if (prevTd) {
            const prevText = cleanNorm(prevTd.innerText || prevTd.textContent);
            if (isAdiSearch && (prevText.includes('soyad') || prevText.includes('anne') || prevText.includes('baba'))) continue;
            if (isSoyadSearch && (prevText.includes('anne') || prevText.includes('baba'))) continue;
            const matches = normalizedLabels.some((val) => isAdiSearch ? (prevText === val || prevText === 'ogrenciadi') : (prevText === val || prevText.includes(val)));
            if (matches) {
                const value = readFieldValue(target);
                if (value) return value;
            }
        }
    }

    // 3. Form labels / containers (strictly excluding .row to prevent cross-field leaking)
    const labelNodes = document.querySelectorAll('label, dt, strong, b, span, div');
    for (const labelNode of labelNodes) {
        const rawText = labelNode.innerText || labelNode.textContent || '';
        const labelText = cleanNorm(rawText);
        if (!labelText) continue;
        if (isAdiSearch && (labelText.includes('soyad') || labelText.includes('anne') || labelText.includes('baba'))) continue;
        if (isSoyadSearch && (labelText.includes('anne') || labelText.includes('baba'))) continue;

        const exactMatch = normalizedLabels.some((val) => labelText === val);
        const isExplicitLabel = ['LABEL', 'DT', 'STRONG', 'B'].includes(labelNode.tagName);
        const partialMatch = isExplicitLabel && normalizedLabels.some((val) => isAdiSearch ? (labelText === val || labelText === 'ogrenciadi') : labelText.includes(val));
        if (!exactMatch && !partialMatch) continue;

        // Try for attribute first
        const forId = labelNode.getAttribute?.('for');
        if (forId) {
            const el = document.getElementById(forId);
            const value = readFieldValue(el);
            if (value) return value;
        }

        // Try input inside label
        const insideInput = labelNode.querySelector?.('input, select, textarea');
        if (insideInput) {
            const value = readFieldValue(insideInput);
            if (value) return value;
        }

        // Try next element sibling
        const next = labelNode.nextElementSibling;
        const nextInput = next ? (next.matches?.('input, select, textarea') ? next : next.querySelector?.('input, select, textarea')) : null;
        if (nextInput) {
            const value = readFieldValue(nextInput);
            if (value) return value;
        }

        // Container (strictly excluding .row to avoid cross-column contamination)
        const container = labelNode.closest('.form-group, .form-floating, .col, [class*="col-"], .field, .input-group, dl, li') || labelNode.parentElement;
        if (container && !container.classList?.contains('row')) {
            const inputs = Array.from(container.querySelectorAll('input, select, textarea'));
            const following = inputs.filter((inp) => (labelNode.compareDocumentPosition(inp) & Node.DOCUMENT_POSITION_FOLLOWING));
            const target = following.length > 0 ? following[0] : inputs[0];
            const value = readFieldValue(target);
            if (value) return value;
        }
    }
    return '';
}

function findApplyInputValue(selectors) {
    for (const selector of selectors) {
        const target = document.querySelector(selector);
        const value = readFieldValue(target);
        if (value) return value;
    }
    return '';
}

function findApplyStudentData() {
    return {
        firstName: findApplyFieldValue(['Adı', 'Ad', 'First Name', 'Given Name']),
        lastName: findApplyFieldValue(['Soyadı', 'Soyad', 'Last Name', 'Surname', 'Family Name']),
        anneAdi: findApplyFieldValue(['Anne Adı', "Mother's Name", 'Mother Name']),
        babaAdi: findApplyFieldValue(['Baba Adı', "Father's Name", 'Father Name']),
        uyruk: findApplyFieldValue(['Uyruğu', 'Nationality']),
        dogumUlkesi: findApplyFieldValue(['Doğum Yeri Ülkesi', 'Born Country']),
        cinsiyet: extractGenderFromApply(),
        medeniHali: extractMaritalFromApply(),
        pasaportNo: findApplyFieldValue(['Pasaport No', 'Passport No', 'Number of Document']),
        birthDate: findApplyFieldValue(['Doğum Tarihi', 'Date of Birth', 'Birth Date', 'Doğum Günü']),
        issueDate: findApplyFieldValue(['Belge Düzenleme Tarihi', 'Düzenleme Tarihi', 'Pasaport Düzenleme Tarihi', 'Veriliş Tarihi', 'Date of Issue', 'Issue Date', 'Tanzim Tarihi']),
        expiryDate: findApplyFieldValue(['Belge Geçerlilik Tarihi', 'Geçerlilik Tarihi', 'Pasaport Geçerlilik Tarihi', 'Son Geçerlilik Tarihi', 'Pasaport Bitiş Tarihi', 'Belge Bitiş Tarihi', 'Date of Expiry', 'Expiry Date', 'Expiration Date'])
    };
}

function normalizeApplyBirthDate(rawDate) {
    if (!rawDate || typeof rawDate !== 'string') return '';
    const clean = rawDate.replace(/[T\s]\d{1,2}:\d{1,2}(?::\d{1,2})?.*$/, '').trim();
    if (!clean) return '';

    const monthMap = {
        'ocak': '01', 'jan': '01', 'january': '01', 'oca': '01',
        'şubat': '02', 'subat': '02', 'feb': '02', 'february': '02', 'şub': '02', 'sub': '02',
        'mart': '03', 'mar': '03', 'march': '03',
        'nisan': '04', 'apr': '04', 'april': '04', 'nis': '04',
        'mayıs': '05', 'mayis': '05', 'may': '05',
        'haziran': '06', 'jun': '06', 'june': '06', 'haz': '06',
        'temmuz': '07', 'jul': '07', 'july': '07', 'tem': '07',
        'ağustos': '08', 'agustos': '08', 'aug': '08', 'august': '08', 'ağu': '08', 'agu': '08',
        'eylül': '09', 'eylul': '09', 'sep': '09', 'september': '09', 'eyl': '09',
        'ekim': '10', 'oct': '10', 'october': '10', 'eki': '10',
        'kasım': '11', 'kasim': '11', 'nov': '11', 'november': '11', 'kas': '11',
        'aralık': '12', 'aralik': '12', 'dec': '12', 'december': '12', 'ara': '12'
    };

    const parts = clean.split(/[./\-\s]+/).filter(Boolean);
    if (parts.length !== 3) {
        const isoMatch = clean.match(/^(\d{4})[./\-](\d{1,2})[./\-](\d{1,2})/);
        if (isoMatch) {
            return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
        }
        return '';
    }

    let [p1, p2, p3] = parts;
    const parseMonth = (val) => {
        if (/^\d{1,2}$/.test(val)) return val.padStart(2, '0');
        const key = val.toLowerCase().replace(/[^a-zıüğşöç]/g, '');
        return monthMap[key] || '';
    };

    // Case 1: YYYY-MM-DD
    if (/^\d{4}$/.test(p1) && /^\d{1,2}$/.test(p3)) {
        const mm = parseMonth(p2);
        if (mm) return `${p1}-${mm}-${p3.padStart(2, '0')}`;
    }

    // Case 2: DD-MM-YYYY
    if (/^\d{1,2}$/.test(p1) && /^\d{4}$/.test(p3)) {
        const mm = parseMonth(p2);
        if (mm) return `${p3}-${mm}-${p1.padStart(2, '0')}`;
    }

    // Case 3: MM-DD-YYYY
    if (/^\d{4}$/.test(p3)) {
        const mm = parseMonth(p1);
        if (mm && /^\d{1,2}$/.test(p2)) return `${p3}-${mm}-${p2.padStart(2, '0')}`;
    }

    return '';
}

// Apply sağ panelindeki "OIS Öğrenci No"; form alanı değildir ve OIS'e gönderilmemiş başvuruda bulunmaz.
function findApplyStudentNumber() {
    const readText = (element) => String(element?.textContent || '').replace(/\s+/g, ' ').trim();
    const numbers = new Set();
    for (const label of document.querySelectorAll('span, div, small, p')) {
        if (label.children.length > 0 || readText(label) !== 'OIS Öğrenci No') continue;
        const number = readText(label.parentElement).replace('OIS Öğrenci No', '').trim();
        if (/^\d{8,14}$/.test(number)) numbers.add(number);
    }
    return numbers.size === 1 ? [...numbers][0] : '';
}

function extractApplyProfileData() {
    const firstNameInput = document.querySelector([
        'input[name="firstName"]', 'input[name="first_name"]', 'input[name="givenName"]',
        'input[name="ad"]', 'input[name="adi"]', 'input[name="ad_"]',
        'input[id="ad"]', 'input[id="adi"]', 'input[id="firstName"]', 'input[id="first_name"]',
        'input[id*="first" i]', 'input[id*="given-name" i]'
    ].join(','));
    const lastNameInput = document.querySelector([
        'input[name="lastName"]', 'input[name="last_name"]', 'input[name="surname"]',
        'input[name="familyName"]', 'input[name="soyad"]', 'input[name="soyadi"]', 'input[name="soyad_"]',
        'input[id="soyad"]', 'input[id="soyadi"]', 'input[id="lastName"]', 'input[id="last_name"]', 'input[id="surname"]',
        'input[id*="last" i]', 'input[id*="surname" i]', 'input[id*="soyad" i]'
    ].join(','));
    const anneInput = document.querySelector([
        'input[name="mothersName"]', 'input[name="motherName"]', 'input[name="mother_name"]',
        'input[name="motherFullName"]', 'input[id*="mother" i]'
    ].join(','));
    const babaInput = document.querySelector([
        'input[name="fathersName"]', 'input[name="fatherName"]', 'input[name="father_name"]',
        'input[name="fatherFullName"]', 'input[id*="father" i]'
    ].join(','));

    let pasaportInput = document.querySelector('input[name="passportNumber"]');
    if (!pasaportInput) pasaportInput = document.querySelector('.inputPassportNumber');
    if (!pasaportInput) {
        const labels = document.querySelectorAll('label');
        for (const label of labels) {
            if (label.innerText.includes('Pasaport No')) {
                pasaportInput = label.parentElement ? label.parentElement.querySelector('input') : null;
                if (pasaportInput) break;
            }
        }
    }

    let birthInput = document.querySelector('input[name="birthDate"]') ||
                     document.querySelector('input[name="birthdate"]') ||
                     document.querySelector('input[name="dateOfBirth"]') ||
                     document.querySelector('.inputBirthDate');
    if (!birthInput) {
        const labels = document.querySelectorAll('label');
        for (const label of labels) {
            const lt = label.innerText.toLowerCase();
            if (lt.includes('doğum tarihi') || lt.includes('dogum tarihi') || lt.includes('date of birth') || lt.includes('birth date')) {
                birthInput = label.parentElement ? label.parentElement.querySelector('input') : null;
                if (birthInput) break;
            }
        }
    }

    let issueDateInput = document.querySelector([
        'input[name="passportIssueDate"]', 'input[name="issueDate"]', 'input[name="passport_issue_date"]',
        'input[name="dateOfIssue"]', 'input[name="date_of_issue"]', 'input[id*="issue" i]',
        'input[id*="duzenle" i]', 'input[id*="verilis" i]'
    ].join(','));
    if (!issueDateInput) {
        const labels = document.querySelectorAll('label, span, th, dt');
        for (const label of labels) {
            const lt = label.innerText.toLowerCase();
            if (lt.includes('düzenleme tarihi') || lt.includes('duzenleme tarihi') || lt.includes('veriliş tarihi') || lt.includes('verilis tarihi') || lt.includes('issue date') || lt.includes('date of issue') || lt.includes('tanzim tarihi')) {
                issueDateInput = label.parentElement ? label.parentElement.querySelector('input') : null;
                if (issueDateInput) break;
            }
        }
    }

    let expiryDateInput = document.querySelector([
        'input[name="passportExpiryDate"]', 'input[name="expiryDate"]', 'input[name="passport_expiry_date"]',
        'input[name="dateOfExpiry"]', 'input[name="date_of_expiry"]', 'input[name="expirationDate"]',
        'input[id*="expir" i]', 'input[id*="gecerli" i]'
    ].join(','));
    if (!expiryDateInput) {
        const labels = document.querySelectorAll('label, span, th, dt');
        for (const label of labels) {
            const lt = label.innerText.toLowerCase();
            if (lt.includes('geçerlilik tarihi') || lt.includes('gecerlilik tarihi') || lt.includes('son geçerlilik') || lt.includes('expiry date') || lt.includes('date of expiry') || lt.includes('expiration date') || lt.includes('pasaport bitiş') || lt.includes('belge bitiş')) {
                expiryDateInput = label.parentElement ? label.parentElement.querySelector('input') : null;
                if (expiryDateInput) break;
            }
        }
    }

    const fallbackData = findApplyStudentData();
    const firstName = (firstNameInput ? firstNameInput.value : '')
        || fallbackData.firstName
        || findApplyInputValue(['input[name="ad"]', 'input[id="ad"]', 'input[name="firstName"]', 'input[name="first_name"]', 'input[name="name"]', 'input[id="name"]'])
        || '';
    let lastName = (lastNameInput ? lastNameInput.value : '')
        || fallbackData.lastName
        || findApplyInputValue(['input[name="soyad"]', 'input[id="soyad"]', 'input[name="surname"]', 'input[id="surname"]', 'input[name="lastName"]', 'input[id="last_name"]'])
        || '';

    // Safeguard: if lastName somehow picked up firstName (due to .row or form grouping), do not keep it identical
    if (lastName && firstName && lastName.trim().toLowerCase() === firstName.trim().toLowerCase()) {
        const altLastName = findApplyInputValue(['input[name="soyad"]', 'input[id="soyad"]', 'input[name="surname"]', 'input[id="surname"]']);
        if (altLastName && altLastName.trim().toLowerCase() !== firstName.trim().toLowerCase()) {
            lastName = altLastName;
        } else {
            lastName = '';
        }
    }
    const anneAdi = (anneInput ? anneInput.value : '') || fallbackData.anneAdi || findApplyFieldValue(['Anne Adı', 'Anne İsmi', "Mother's Name", 'Mother Name']) || '';
    const babaAdi = (babaInput ? babaInput.value : '') || fallbackData.babaAdi || findApplyFieldValue(['Baba Adı', 'Baba İsmi', "Father's Name", 'Father Name']) || '';
    const pasaportNo = (pasaportInput ? pasaportInput.value : '') || fallbackData.pasaportNo || '';
    const rawBirthDate = (birthInput ? birthInput.value : '') || fallbackData.birthDate || '';
    const rawIssueDate = (issueDateInput ? issueDateInput.value : '') || fallbackData.issueDate || '';
    const rawExpiryDate = (expiryDateInput ? expiryDateInput.value : '') || fallbackData.expiryDate || '';
    const uyruk = getSourceDropdownByLabel('Uyruk') || fallbackData.uyruk || '';
    const dogumUlkesi = getSourceDropdownByLabel('Doğduğunuz') || getSourceDropdownByLabel('Doğum') || fallbackData.dogumUlkesi || '';
    const cinsiyet = extractGenderFromApply();
    const medeniHali = extractMaritalFromApply();

    const normalizedBirthDate = normalizeApplyBirthDate(rawBirthDate);
    const normalizedIssueDate = normalizeApplyBirthDate(rawIssueDate);
    const normalizedExpiryDate = normalizeApplyBirthDate(rawExpiryDate);
    const fullName = [firstName, lastName].map((value) => String(value || '').trim()).filter(Boolean).join(' ');


    return {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        ad: firstName.trim(),
        soyad: lastName.trim(),
        fullName,
        anneAdi: (anneAdi || '').trim(),
        babaAdi: (babaAdi || '').trim(),
        pasaportNo: (pasaportNo || '').trim(),
        passportNo: (pasaportNo || '').trim(),
        studentNumber: findApplyStudentNumber(),
        birthDate: normalizedBirthDate,
        issueDate: normalizedIssueDate,
        expiryDate: normalizedExpiryDate,
        uyruk: (uyruk || '').trim(),
        dogumUlkesi: (dogumUlkesi || '').trim(),
        cinsiyet,
        genderSource: cinsiyet ? 'apply' : 'unverified',
        medeniHali,
        medeniHal: medeniHali,
        maritalSource: medeniHali ? 'apply' : 'unverified'
    };
}

function attachApplyYknHelper() {
    if (location.hostname !== 'apply.topkapi.edu.tr') return;
    try {
        if (typeof chrome === 'undefined' || !chrome?.storage?.local) return;
        chrome.storage.local.get(['lastFoundYkn', 'lastFoundYknTime'], (res) => {
            const ykn = res?.lastFoundYkn;
            if (!globalThis.YknStudentIdentity.isYkn(ykn)) return;
            if (Date.now() - (res.lastFoundYknTime || 0) > 60 * 60 * 1000) return;

            copyTextToClipboardDirect(ykn);

            const candidateInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'))
                .filter(inp => {
                    const meta = (inp.name + ' ' + inp.id + ' ' + (inp.placeholder || '') + ' ' + (inp.getAttribute('aria-label') || '')).toLowerCase();
                    return meta.includes('ykn') || meta.includes('kimlik') || meta.includes('identity') || meta.includes('yabanci');
                });

            for (const input of candidateInputs) {
                if (input.dataset.yknHelperAttached) continue;
                input.dataset.yknHelperAttached = 'true';

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.textContent = `📋 YKN Yapıştır (${ykn})`;
                btn.style.cssText = 'display: inline-flex; align-items: center; gap: 4px; margin-top: 4px; padding: 4px 10px; font-size: 12px; font-weight: 600; color: #fff; background: #27ae60; border: none; border-radius: 4px; cursor: pointer; z-index: 9999;';
                btn.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    input.value = ykn;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    copyTextToClipboardDirect(ykn);
                    btn.textContent = '✓ Yapıştırıldı!';
                    setTimeout(() => { btn.textContent = `📋 YKN Yapıştır (${ykn})`; }, 2000);
                });
                input.parentElement?.appendChild(btn);
            }
        });
    } catch (_) {}
}

function watchForDocumentLinks(requestId) {
    const deadline = Date.now() + 15_000;
    const intervalId = setInterval(() => {
        if (typeof chrome === 'undefined' || !chrome?.runtime?.id) {
            clearInterval(intervalId);
            return;
        }
        const links = findDocumentLinks();
        const safeKabulId = isValidYoksisId(links.kabulId) ? links.kabulId : '';
        if (links.cropSources.length || links.passportDocumentUrl || links.acceptanceLetterUrl || safeKabulId) {
            clearInterval(intervalId);
            const profileData = extractApplyProfileData();
            if (!profileData.passportNo) delete profileData.passportNo;
            if (!profileData.pasaportNo) delete profileData.pasaportNo;
            sendApplyEvent('STUDENT_DOCUMENTS_FOUND', requestId, {
                data: { ...profileData, ...links, kabulId: safeKabulId }
            });
            return;
        }

        if (Date.now() >= deadline) {
            clearInterval(intervalId);
            const profileData = extractApplyProfileData();
            if (!profileData.passportNo) delete profileData.passportNo;
            if (!profileData.pasaportNo) delete profileData.pasaportNo;
            sendApplyEvent('STUDENT_DOCUMENTS_FOUND', requestId, {
                data: { ...profileData, ...links, kabulId: safeKabulId }
            });
        }
    }, 400);
}

async function fetchApplyDocument(documentUrl) {
    let safeUrl = toApplyUrl(documentUrl);
    if (!safeUrl) throw new Error('Apply belge bağlantısı güvenli değil.');

    let response = await fetch(safeUrl, { credentials: 'include' });
    if (!response.ok) throw new Error(`Belge alınamadı: ${response.status}`);

    let contentType = response.headers.get('content-type') || '';
    let arrayBuffer = await response.arrayBuffer();

    const headBytes = new Uint8Array(arrayBuffer.slice(0, 500));
    const headText = String.fromCharCode(...headBytes).toLowerCase();
    const isHtml = contentType.includes('text/html') || headText.includes('<!doctype') || headText.includes('<html');

    if (isHtml) {
        const text = new TextDecoder('utf-8').decode(arrayBuffer);
        const iframeMatch = text.match(/<(?:iframe|embed|object)[^>]+(?:src|data)=["']([^"']+)["']/i)
            || text.match(/(?:src|href)=["']((?:https?:\/\/[^"']+|\/)[^"']*\/uploads\/acceptance-letters\/[^"']+)["']/i)
            || text.match(/((?:https?:\/\/[^"'\s<>]+\/|\/)[^"'\s<>]*\/uploads\/acceptance-letters\/[^"'\s<>]+\.pdf[^"'\s<>]*)/i)
            || text.match(/((?:https?:\/\/[^"'\s<>]+\/|\/)[^"'\s<>]+\.pdf(?:\?[^"'\s<>]*)?)/i);
        if (iframeMatch && iframeMatch[1]) {
            const rawPdfUrl = iframeMatch[1].replace(/&amp;/g, '&');
            let resolvedPdfUrl = rawPdfUrl;
            try {
                resolvedPdfUrl = new URL(rawPdfUrl, safeUrl).href;
            } catch (_) {}
            const pdfUrl = toApplyUrl(resolvedPdfUrl);
            if (pdfUrl) {
                const pdfResponse = await fetch(pdfUrl, { credentials: 'include' });
                if (pdfResponse.ok) {
                    contentType = pdfResponse.headers.get('content-type') || 'application/pdf';
                    arrayBuffer = await pdfResponse.arrayBuffer();
                }
            }
        }
    }

    return {
        contentType,
        documentBase64: await encodeBase64(arrayBuffer)
    };
}

function decodeBase64ToBytes(base64) {
    const binary = atob(base64 || '');
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

function decodeDocumentBytes(bytes) {
    if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(bytes);
    return String.fromCharCode(...bytes);
}

function ensurePdfWorkerReady() {
    if (!window.pdfjsLib) return;
    if (!window.pdfjsLib.GlobalWorkerOptions) window.pdfjsLib.GlobalWorkerOptions = {};
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        try {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf.worker.min.js');
        } catch (_) {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = '';
        }
    }
}

async function extractPdfText(bytes) {
    if (!window.pdfjsLib) throw new Error('PDF okuyucu hazır değil. Eklentiyi yenileyip tekrar deneyin.');
    ensurePdfWorkerReady();
    const pdf = await window.pdfjsLib.getDocument({ data: bytes }).promise;
    const pageTexts = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const textContent = await page.getTextContent();
        pageTexts.push(textContent.items.map((item) => item.str).join(' '));
    }
    return pageTexts.join('\n');
}

function requestPortalOcr(imageBase64, requestId = '') {
    return new Promise((resolve, reject) => {
        if (!chrome?.runtime?.sendMessage) {
            reject(new Error('OCR servisine bağlanılamadı.'));
            return;
        }
        chrome.runtime.sendMessage({ action: 'OCR_IMAGE', imageBase64, requestId }, (response) => {
            const runtimeError = chrome.runtime.lastError;
            if (runtimeError) {
                reject(new Error(runtimeError.message));
                return;
            }
            if (!response?.success || !response.text) {
                reject(new Error(response?.error || 'OCR metin döndürmedi.'));
                return;
            }
            resolve(response.text);
        });
    });
}

async function extractPdfTextWithOcr(bytes, requestId = '', maxPages = 3) {
    if (!window.pdfjsLib) throw new Error('PDF okuyucu hazır değil.');
    ensurePdfWorkerReady();
    const pdf = await window.pdfjsLib.getDocument({ data: bytes }).promise;
    const pageTexts = [];
    const pageLimit = Math.min(pdf.numPages, maxPages);
    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        try {
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
            const text = await requestPortalOcr(canvas.toDataURL('image/jpeg', 0.85), requestId);
            if (text) pageTexts.push(text);
        } finally {
            canvas.width = 0;
            canvas.height = 0;
        }
    }
    return pageTexts.join('\n');
}

async function extractImageTextWithOcr(bytes, contentType, requestId = '') {
    const blob = new Blob([bytes], { type: contentType || 'image/jpeg' });
    const imageUrl = URL.createObjectURL(blob);
    try {
        const image = new Image();
        image.src = imageUrl;
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('Pasaport görseli açılamadı.'));
        });
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth || image.width;
        canvas.height = image.naturalHeight || image.height;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return requestPortalOcr(canvas.toDataURL('image/jpeg', 0.85), requestId);
    } finally {
        URL.revokeObjectURL(imageUrl);
    }
}

async function extractDocumentText(documentResult, options = {}) {
    const bytes = decodeBase64ToBytes(documentResult.documentBase64);
    const contentType = String(documentResult.contentType || '').toLowerCase();
    const signature = decodeDocumentBytes(bytes.slice(0, 8));
    if (contentType.includes('pdf') || signature.startsWith('%PDF')) {
        const text = await extractPdfText(bytes);
        if (text.trim() || options.fastOnly) return text;
        const ocrText = await extractPdfTextWithOcr(bytes, documentResult.requestId || '');
        documentResult.ocrText = ocrText;
        return ocrText;
    }
    if (contentType.startsWith('image/')) {
        if (options.fastOnly) return '';
        const ocrText = await extractImageTextWithOcr(bytes, contentType, documentResult.requestId || '');
        documentResult.ocrText = ocrText;
        return ocrText;
    }
    return decodeDocumentBytes(bytes);
}

function getDocumentCandidates(links, kind, requestedUrl = '') {
    const candidates = requestedUrl ? [requestedUrl] : [];
    const values = kind === 'passport'
        ? (links.passportCandidates || [links.passportDocumentUrl])
        : (links.acceptanceCandidates || [links.acceptanceLetterUrl]);
    for (const value of values) {
        if (value && !candidates.includes(value)) candidates.push(value);
    }
    return candidates.filter(Boolean);
}

async function extractPassportMetadataFromApply(request) {
    const links = findDocumentLinks();
    const profileData = extractApplyProfileData();
    const candidates = getDocumentCandidates(links, 'passport', request.documentUrl);
    if (candidates.length === 0) throw new Error('Öğrenci profilinde pasaport belgesi bulunamadı.');

    const isFast = Boolean(request.fastOnly || request.fromPortal);
    const errors = [];
    for (const documentUrl of candidates) {
        try {
            const documentResult = await fetchApplyDocument(documentUrl);
            documentResult.requestId = request.requestId;
            let text = await extractDocumentText(documentResult, { fastOnly: isFast });
            const parser = window.YknDocumentParser;
            if (!parser) throw new Error('Pasaport parserı hazır değil.');
            let metadata = parser.extractPassportMetadata(text, {
                nationality: profileData.uyruk,
                birthDate: profileData.birthDate,
                dogumUlkesi: profileData.dogumUlkesi,
                country: profileData.country || profileData.uyruk
            });
            let missingFields = ['issueDate', 'expiryDate', 'placeOfBirth', 'issuingAuthority']
                .filter((field) => !metadata[field]);

            // Portal üzerinden çağrılmıyorsa ve eksik alan varsa OCR dene
            if (!isFast && missingFields.length > 0 && !documentResult.ocrText) {
                try {
                    const bytes = decodeBase64ToBytes(documentResult.documentBase64);
                    const contentType = String(documentResult.contentType || '').toLowerCase();
                    const signature = decodeDocumentBytes(bytes.slice(0, 8));
                    const ocrText = contentType.includes('pdf') || signature.startsWith('%PDF')
                        ? await extractPdfTextWithOcr(bytes, request.requestId || '')
                        : contentType.startsWith('image/')
                            ? await extractImageTextWithOcr(bytes, contentType, request.requestId || '')
                            : '';
                    if (ocrText.trim()) {
                        text = `${text}\n${ocrText}`;
                        metadata = parser.extractPassportMetadata(text, {
                            nationality: profileData.uyruk,
                            birthDate: profileData.birthDate,
                            dogumUlkesi: profileData.dogumUlkesi,
                            country: profileData.country || profileData.uyruk
                        });
                        missingFields = ['issueDate', 'expiryDate', 'placeOfBirth', 'issuingAuthority']
                            .filter((field) => !metadata[field]);
                    }
                } catch (ocrError) {
                    errors.push(`OCR: ${ocrError.message}`);
                }
            }

            // Belge indirildiği için cropper'ın anında açılması adına veriyi hemen döndür
            return {
                metadata,
                missingFields,
                documentUrl,
                documentBase64: documentResult.documentBase64,
                contentType: documentResult.contentType
            };
        } catch (error) {
            errors.push(error.message);
        }
    }
    throw new Error(errors.at(-1) || 'Pasaport belgesi okunamadı.');
}

async function extractAcceptanceCodeFromApply(request) {
    const start = Date.now();
    let links = findDocumentLinks();
    let directCode = isValidYoksisId(links.kabulId) ? links.kabulId : '';
    let candidates = getDocumentCandidates(links, 'acceptance', request.documentUrl);

    // Apply profil sayfası belgeleri AJAX ile geç yükleyebilir; 8 saniyeye kadar bekle
    while (!directCode && candidates.length === 0 && Date.now() - start < 8000) {
        await new Promise(r => setTimeout(r, 400));
        links = findDocumentLinks();
        directCode = isValidYoksisId(links.kabulId) ? links.kabulId : '';
        candidates = getDocumentCandidates(links, 'acceptance', request.documentUrl);
    }

    if (directCode) {
        copyTextToClipboardDirect(directCode);
        return { code: directCode, documentUrl: '' };
    }

    if (candidates.length === 0) throw new Error('Öğrenci profilinde kabul mektubu bulunamadı.');
    const errors = [];
    for (const documentUrl of candidates) {
        try {
            const documentResult = await fetchApplyDocument(documentUrl);
            const text = await extractDocumentText(documentResult);
            const parser = window.YknDocumentParser;
            const code = parser?.extractYoksisIdFromText(text) || '';
            if (code) {
                copyTextToClipboardDirect(code);
                return { code, documentUrl };
            }
            errors.push('Kabul mektubu kodu belgede bulunamadı.');
        } catch (error) {
            errors.push(error.message);
        }
    }
    throw new Error(errors.at(-1) || 'Kabul mektubu okunamadı.');
}

async function encodeBase64(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const chunkSize = 0x8000;
    let binary = '';
    for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary);
}

// ==========================================
// YÖKSİS YKN & Kaydetme Otomasyon Fonksiyonları
// ==========================================

function findYoksisSaveButton() {
    const allDocs = getAllDocs(document);
    for (const doc of allDocs) {
        const clickables = doc.querySelectorAll(getYoksisClickableSelector());
        for (const candidate of clickables) {
            if (!isYoksisControlUsable(candidate)) continue;
            const text = getYoksisClickableText(candidate);
            if (text === 'kaydet' || text.startsWith('kaydet') || text.includes('ogrencikaydet')) {
                return getYoksisClickableRoot(candidate);
            }
        }
    }
    return null;
}

function findYoksisStudentRows() {
    const allDocs = getAllDocs(document);
    for (const doc of allDocs) {
        const candidateRows = Array.from(doc.querySelectorAll(
            '.z-grid-body tr.z-row, .z-listbox-body tr.z-listitem, table.z-grid-body tr, table.z-listbox-body tr, tr.z-row, tr.z-listitem'
        )).filter(row => {
            if (!isYoksisControlUsable(row)) return false;
            if (row.closest('.z-columns') || row.closest('.z-listhead') || row.classList.contains('z-columns') || row.classList.contains('z-listhead')) return false;
            const cells = row.querySelectorAll('td');
            return cells.length >= 4;
        });

        if (candidateRows.length > 0) {
            return candidateRows;
        }
    }
    return [];
}

function matchStudentInFirstThreeRows(studentName, passportNo) {
    const rows = findYoksisStudentRows().slice(0, 3);
    if (rows.length === 0) return null;

    const normName = normalizeYoksisText(studentName || '');
    const normPassport = normalizeYoksisText(passportNo || '');
    const nameTokens = (studentName || '').split(/\s+/).map(normalizeYoksisText).filter(t => t.length >= 3);

    let bestRow = null;
    let highestScore = -1;

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowText = normalizeYoksisText(row.innerText || row.textContent || '');
        let score = 0;

        if (normPassport && normPassport.length >= 4 && rowText.includes(normPassport)) {
            score += 100;
        }

        if (normName && normName.length >= 4 && rowText.includes(normName)) {
            score += 70;
        } else {
            for (const token of nameTokens) {
                if (rowText.includes(token)) score += 25;
            }
        }

        if (score > highestScore) {
            highestScore = score;
            bestRow = row;
        }
    }

    return bestRow || rows[0];
}

async function selectYoksisTableRow(rowElement) {
    if (!rowElement) return false;
    const win = rowElement.ownerDocument?.defaultView || window;

    if (win.zk && win.zk.Widget) {
        const w = win.zk.Widget.$(rowElement);
        if (w && typeof w.fire === 'function') {
            try {
                w.fire('onClick', null, { toServer: true });
                w.fire('onSelect', null, { toServer: true });
            } catch (_) {}
        }
    }

    const targetCell = rowElement.querySelector('td:nth-child(3)') || rowElement.querySelector('td:nth-child(2)') || rowElement.querySelector('td') || rowElement;
    for (const el of [targetCell, rowElement]) {
        try {
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: win }));
            el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: win }));
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: win }));
        } catch (_) {}
    }

    return true;
}

function findYoksisYknActionButtons() {
    const allDocs = getAllDocs(document);
    let talepButton = null;
    let sorgulaButton = null;

    for (const doc of allDocs) {
        const clickables = doc.querySelectorAll(getYoksisClickableSelector());
        for (const candidate of clickables) {
            if (!isYoksisControlUsable(candidate)) continue;
            const text = getYoksisClickableText(candidate);

            // "YKN Talep Gönder" butonu
            if (text.includes('talepgonder') || (text.includes('talep') && text.includes('gonder'))) {
                talepButton = getYoksisClickableRoot(candidate);
            }
            // "Durum Sorgula" veya "Durumu Sorgula" butonu
            else if (text.includes('durumsorgula') || text.includes('durumusorgula') || (text.includes('durum') && text.includes('sorgula'))) {
                sorgulaButton = getYoksisClickableRoot(candidate);
            }
        }
    }

    return { talepButton, sorgulaButton };
}

async function waitAndHandleYoksisModal(timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    const allDocs = getAllDocs(document);

    while (Date.now() < deadline) {
        for (const doc of allDocs) {
            const modals = doc.querySelectorAll(
                '.z-window-modal, .z-window-highlighted, .z-messagebox-window, .z-messagebox, [class*="z-window-modal"], [class*="z-window-highlighted"], [class*="z-messagebox"]'
            );
            for (const modal of modals) {
                if (!isYoksisControlUsable(modal)) continue;

                const modalText = (modal.innerText || modal.textContent || '').trim();
                const buttons = modal.querySelectorAll('button, .z-button, [class*="z-button"], a, input[type="button"], [role="button"]');
                let confirmBtn = null;
                for (const btn of buttons) {
                    if (!isYoksisControlUsable(btn)) continue;
                    const bTxt = normalizeYoksisText(btn.innerText || btn.textContent || btn.value || '');
                    if (bTxt.includes('tamam') || bTxt === 'ok' || bTxt.includes('kapat')) {
                        confirmBtn = getYoksisClickableRoot(btn) || btn;
                        break;
                    }
                }

                if (confirmBtn) {
                    triggerZkClick(confirmBtn);
                    try { confirmBtn.click(); } catch (_) {}
                    return { found: true, text: modalText };
                } else if (modalText && modalText.length > 5) {
                    await new Promise(r => setTimeout(r, 200));
                    const retryButtons = modal.querySelectorAll('button, .z-button, a, input[type="button"]');
                    for (const rb of retryButtons) {
                        const rbTxt = normalizeYoksisText(rb.innerText || rb.textContent || rb.value || '');
                        if (rbTxt.includes('tamam') || rbTxt === 'ok' || rbTxt.includes('kapat')) {
                            triggerZkClick(rb);
                            try { rb.click(); } catch (_) {}
                            return { found: true, text: modalText };
                        }
                    }
                }
            }
        }
        await new Promise(r => setTimeout(r, 250));
    }

    return { found: false, text: '' };
}

function parseYknFromText(text) {
    if (!text || typeof text !== 'string') return null;
    const ykn = globalThis.YknStudentIdentity.findYkn(text);
    if (ykn) return ykn;
    const yknGeneralMatch = text.match(/(?:ykn|yabancı\s*kimlik|kimlik\s*no|durum)[\s:]*(\d{11})/i);
    if (yknGeneralMatch) return yknGeneralMatch[1];
    return null;
}

function parseGuidFromText(text) {
    if (!text) return '';
    const guidMatch = text.match(/(?:takip\s*guid|guid|takip\s*no)[\s:]*([a-zA-Z0-9-]{8,})/i);
    return guidMatch ? guidMatch[1] : '';
}

async function executeYoksisSave() {
    const saveBtn = findYoksisSaveButton();
    if (!saveBtn) {
        return { success: false, message: 'YÖKSİS Kaydet butonu ekranda bulunamadı.' };
    }
    triggerZkClick(saveBtn);
    const modal = await waitAndHandleYoksisModal(3000);
    return {
        success: true,
        modalText: modal.text || '',
        message: 'Kaydet butonuna basıldı.'
    };
}

async function executeYoksisYknCycleStep(studentName, passportNo) {
    const row = matchStudentInFirstThreeRows(studentName, passportNo);
    if (!row) {
        return {
            success: false,
            status: 'STUDENT_ROW_NOT_FOUND',
            message: 'YÖKSİS tablosunda ilk 3 satır arasında öğrenci kaydı bulunamadı. Lütfen önce YÖKSİS formunu kaydedin.'
        };
    }

    // 1. Tablonun 2. sütununda (YKN alanı) önceden YKN çıkmış mı kontrol et
    const cells = row.querySelectorAll('td');
    if (cells.length >= 2) {
        const tableYkn = (cells[1].innerText || cells[1].textContent || '').trim();
        if (globalThis.YknStudentIdentity.isYkn(tableYkn)) {
            copyTextToClipboardDirect(tableYkn);
            try {
                chrome.storage.local.set({ lastFoundYkn: tableYkn, lastFoundYknTime: Date.now() });
            } catch (_) {}
            return {
                success: true,
                status: 'YKN_READY',
                ykn: tableYkn,
                message: `YKN Tabloda Hazır: ${tableYkn}`
            };
        }
    }

    // 2. Satırı seç (tıkla)
    await selectYoksisTableRow(row);
    await new Promise(r => setTimeout(r, 900));

    // 3. Ekranda hangi butonun belirdiğini kontrol et
    let { talepButton, sorgulaButton } = findYoksisYknActionButtons();

    if (!talepButton && !sorgulaButton) {
        await selectYoksisTableRow(row);
        await new Promise(r => setTimeout(r, 1200));
        const refreshed = findYoksisYknActionButtons();
        talepButton = refreshed.talepButton;
        sorgulaButton = refreshed.sorgulaButton;
    }

    // Senaryo A: "YKN Talep Gönder" butonu var
    if (talepButton) {
        triggerZkClick(talepButton);
        const modal = await waitAndHandleYoksisModal(5000);
        const modalText = modal.text || 'YKN talebi havuza düştü. İl Göç İdaresi Müdürlüğü tarafından değerlendirilecektir.';
        const guid = parseGuidFromText(modalText);
        return {
            success: true,
            status: 'TALEP_SENT',
            guid: guid,
            message: modalText
        };
    }

    // Senaryo B: "Durum Sorgula" butonu var
    if (sorgulaButton) {
        triggerZkClick(sorgulaButton);
        const modal = await waitAndHandleYoksisModal(6000);
        const modalText = modal.text || '';

        const ykn = parseYknFromText(modalText);
        if (ykn) {
            copyTextToClipboardDirect(ykn);
            try {
                chrome.storage.local.set({ lastFoundYkn: ykn, lastFoundYknTime: Date.now() });
            } catch (_) {}
            return {
                success: true,
                status: 'YKN_READY',
                ykn: ykn,
                message: modalText || `YKN: ${ykn}`
            };
        }

        const isPending = /ykn\s*bekliyor/i.test(modalText) || /durum:\s*ykn\s*bekliyor/i.test(modalText) || /bekliyor/i.test(modalText) || /takip\s*guid/i.test(modalText);
        if (isPending) {
            const guid = parseGuidFromText(modalText);
            return {
                success: true,
                status: 'YKN_PENDING',
                guid: guid,
                message: modalText || 'YKN Bekliyor'
            };
        }

        return {
            success: false,
            status: 'MODAL_INFO',
            message: modalText || 'Durum sorgulandı.'
        };
    }

    return {
        success: false,
        status: 'BUTTON_NOT_FOUND',
        message: 'Öğrenci satırı seçildi ancak "YKN Talep Gönder" veya "Durum Sorgula" butonu belirmedi. Kaydetmenin tamamlandığından emin olun.'
    };
}

// Mesaj Dinleyicisi
if (typeof chrome !== 'undefined' && chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'PING') {
        sendResponse({
            success: true,
            ready: true,
            pageKind: getPageKind(),
            url: location.href
        });
        return true;
    }

    if (request.action === "copyData") {
        try {
            const links = findDocumentLinks();
            const profileData = extractApplyProfileData();
            const dataToSave = {
                ...profileData,
                passportDocumentUrl: links.passportDocumentUrl || '',
                passportCandidates: links.passportCandidates || [],
                cropSources: links.cropSources || [],
                acceptanceLetterUrl: links.acceptanceLetterUrl || '',
                acceptanceCandidates: links.acceptanceCandidates || [],
                kabulId: links.kabulId || ''
            };
            chrome.storage.local.set({ studentData: dataToSave }, () => {
                sendResponse({ success: true, data: dataToSave });
            });
        } catch (error) {
            sendResponse({ success: false, message: error.message });
        }
        return true;
    }

    else if (request.action === 'GET_KABUL_CODE_OR_DOCUMENT') {
        try {
            const links = findDocumentLinks();
            const studentData = extractApplyProfileData();
            const safeKabulId = isValidYoksisId(links.kabulId) ? links.kabulId : '';
            sendResponse({
                success: true,
                requestId: request.requestId,
                kabulId: safeKabulId,
                acceptanceLetterUrl: links.acceptanceLetterUrl || '',
                acceptanceCandidates: links.acceptanceCandidates || [],
                passportDocumentUrl: links.passportDocumentUrl || '',
                passportCandidates: links.passportCandidates || [],
                cropSources: links.cropSources || [],
                data: studentData
            });
        } catch (error) {
            sendResponse({ success: false, requestId: request.requestId, message: error.message });
        }
        return true;
    }

    else if (request.action === 'DISCOVER_STUDENT_DOCUMENTS') {
        watchForDocumentLinks(request.requestId);
        sendResponse({ success: true, requestId: request.requestId });
        return true;
    }

    else if (request.action === 'FETCH_APPLY_DOCUMENT') {
        fetchApplyDocument(request.documentUrl)
            .then((result) => sendResponse({ success: true, ...result }))
            .catch((error) => sendResponse({ success: false, error: error.message }));
        return true;
    }

    else if (request.action === 'EXTRACT_PASSPORT_METADATA') {
        extractPassportMetadataFromApply(request)
            .then((result) => sendResponse({ success: true, ...result, requestId: request.requestId }))
            .catch((error) => sendResponse({
                success: false,
                requestId: request.requestId,
                error: error.message
            }));
        return true;
    }

    else if (request.action === 'READ_ACCEPTANCE_CODE') {
        extractAcceptanceCodeFromApply(request)
            .then((result) => sendResponse({
                success: true,
                requestId: request.requestId,
                kabulId: result.code,
                acceptanceDocumentUrl: result.documentUrl
            }))
            .catch((error) => sendResponse({
                success: false,
                requestId: request.requestId,
                error: error.message
            }));
        return true;
    }

    else if (request.action === 'OPEN_YOKSIS_YKN_REQUEST') {
        openYoksisYknRequestScreen()
            .then(result => sendResponse({ ...result, requestId: request.requestId }))
            .catch(error => sendResponse({
                success: false,
                requestId: request.requestId,
                error: error.message || 'YÖKSİS YKN Talebi V2 ekranı açılamadı.'
            }));
        return true;
    }

    else if (request.action === "searchWithId") {
        const kabulId = normalizeYoksisIdValue(request.kabulId);

        if (!kabulId) {
            sendResponse({ success: false, requestId: request.requestId, message: "Kabul ID boş olamaz." });
            return;
        }

        const inputReadyStartedAt = performance.now();
        prepareYoksisSearchControls(request)
            .then(async (initialPair) => {
                const inputReadyDurationMs = Math.round(performance.now() - inputReadyStartedAt);
                const inputWriteStartedAt = performance.now();
                let idInput = initialPair.idInput;
                let searchBtn = initialPair.searchBtn;

                // ZK, onChange sonrasında input düğümünü yeniden oluşturabilir.
                // Eski uygulama ilk düğüme değeri yazıp yeni (boş) düğümü
                // görünce aramayı kesiyordu. En fazla bir kez, güncel düğüme
                // yeniden yazıp doğruluyoruz; bu sınır aynı kabul kodu için
                // birden fazla arama/postback oluşmasını engeller.
                let valueConfirmed = false;
                for (let attempt = 0; attempt < 2; attempt += 1) {
                    if (!idInput || !isYoksisControlUsable(idInput)) {
                        const currentPair = await waitForYoksisSearchControls();
                        idInput = currentPair.idInput;
                        searchBtn = currentPair.searchBtn || searchBtn;
                    }

                    const inputFilled = await simulateInput(idInput, kabulId, { pressEnter: false, force: true });
                    if (!inputFilled) {
                        throw new Error('Kabul Mektup ID alanına değer yazılamadı.');
                    }

                    // Değerin ZK tarafındaki onChange güncellemesi bitmeden
                    // arama butonuna basılırsa ikinci öğrencide tıklama eski
                    // bileşene gidebilir. Yeniden bulma da bu yüzden şarttır.
                    await waitForYoksisSearchControlsToSettle({
                        syncSearchInput: true,
                        kabulId,
                        requestId: request.requestId
                    });
                    const refreshedPair = findYoksisKabulPair();
                    idInput = refreshedPair.idInput || (isYoksisControlUsable(idInput) ? idInput : null);
                    searchBtn = refreshedPair.searchBtn || (isYoksisControlUsable(searchBtn) ? searchBtn : null);
                    if (idInput && isYoksisControlUsable(idInput)
                        && normalizeYoksisIdValue(idInput.value) === kabulId) {
                        valueConfirmed = true;
                        break;
                    }
                }

                if (!valueConfirmed) {
                    throw new Error('YÖKSİS Kabul Mektup ID değeri güncelleme sonrasında korunamadı. Sayfayı yenileyip tekrar deneyin.');
                }
                const inputWriteDurationMs = Math.round(performance.now() - inputWriteStartedAt);

                // Baseline, kod ZK widget'ına işlendi *sonra* ve arama tıklaması
                // yapılmadan hemen önce alınmalıdır. Böylece kodun onChange AU
                // güncellemesini sonuç postback'i sanmayız.
                const stateBeforeSearch = getYoksisFormState();
                const formFingerprintBeforeSearch = stateBeforeSearch.fingerprint;

                if (!searchBtn && idInput) {
                    searchBtn = findKabulIdButton(idInput);
                }

                pendingYoksisSearch = { code: kabulId, requestId: request.requestId };
                let searchTriggered = false;
                const searchClickStartedAt = performance.now();
                const hasDirectZkWidget = Boolean((searchBtn?.ownerDocument?.defaultView || window).zk?.Widget?.$);
                if (searchBtn) {
                    searchTriggered = triggerZkClick(searchBtn, idInput, kabulId);
                } else {
                    // Enter fallback'i burada kullanma: ZK onOK tanımlı değilse
                    // hiçbir şey yapmaz, tanımlıysa da MAIN-world fallback'iyle
                    // çift postback üretir. Gerçek arama butonu bulunamazsa
                    // background kontrollü fallback yoluna geçsin.
                    console.warn('[YKN] Kabul mektup ID ara butonu doğrulanamadı; arama gönderilmedi.');
                    searchTriggered = false;
                }
                if (!searchTriggered) {
                    return {
                        formReady: false,
                        searchTriggered: false,
                        formFingerprintBeforeSearch,
                        domRevisionBeforeSearch: stateBeforeSearch.domRevision,
                        message: 'YÖKSİS arama komutu tetiklenemedi.',
                        inputReadyDurationMs,
                        inputWriteDurationMs,
                        searchClickDurationMs: Math.round(performance.now() - searchClickStartedAt),
                        formWaitDurationMs: 0
                    };
                }
                await waitForYoksisSearchControlsToSettle({
                    triggerSearchClick: !hasDirectZkWidget,
                    kabulId,
                    requestId: request.requestId
                });
                const searchClickDurationMs = Math.round(performance.now() - searchClickStartedAt);

                let formReady = false;
                let formErrorMessage = '';
                let manualOverrideAvailable = false;
                let documentQueryRequired = false;
                const formWaitStartedAt = performance.now();
                if (request.waitForForm !== false) try {
                    await waitForYoksisForm(YOKSIS_SEARCH_INITIAL_FORM_WAIT_MS, {
                        afterFingerprint: formFingerprintBeforeSearch,
                        afterDomRevision: stateBeforeSearch.domRevision,
                        requireFreshResult: true,
                        expectedStudent: request.expectedStudent || null
                    });
                    formReady = true;
                    confirmedYoksisSearch = pendingYoksisSearch;
                } catch (formWaitErr) {
                    formReady = false;
                    formErrorMessage = formWaitErr?.message || '';
                    manualOverrideAvailable = formWaitErr?.manualOverrideAvailable === true;
                    documentQueryRequired = formWaitErr?.documentQueryRequired === true;
                }
                return {
                    formReady,
                    searchTriggered,
                    documentQueryRequired,
                    manualOverrideAvailable,
                    formFingerprintBeforeSearch,
                    domRevisionBeforeSearch: stateBeforeSearch.domRevision,
                    message: formErrorMessage,
                    inputReadyDurationMs,
                    inputWriteDurationMs,
                    searchClickDurationMs,
                    formWaitDurationMs: Math.round(performance.now() - formWaitStartedAt)
                };
            })
            .then(({ formReady, searchTriggered, documentQueryRequired, manualOverrideAvailable, formFingerprintBeforeSearch, domRevisionBeforeSearch, message,
                inputReadyDurationMs, inputWriteDurationMs, searchClickDurationMs, formWaitDurationMs }) => sendResponse({
                // Belirsiz form, yalnızca staff açıkça onaylayıp güncel formu tekrar
                // doğrularsa manuel aktarım için devam edebilir.
                success: formReady || manualOverrideAvailable,
                formReady,
                searchTriggered,
                documentQueryRequired: documentQueryRequired === true,
                manualOverrideAvailable,
                formFingerprintBeforeSearch,
                domRevisionBeforeSearch,
                timing: { inputReadyDurationMs, inputWriteDurationMs, searchClickDurationMs, formWaitDurationMs },
                buttonFound: Boolean(findYoksisKabulPair().searchBtn),
                requestId: request.requestId,
                message: message || undefined
            }))
            .catch((error) => sendResponse({
                success: false,
                requestId: request.requestId,
                message: error.message,
                manualOverrideAvailable: error?.manualOverrideAvailable === true,
                ...(error?.allowMainFallback === false ? { allowMainFallback: false } : {})
            }));
        return true;
    }

    else if (request.action === 'WAIT_YOKSIS_FORM') {
        if (request.requireFreshResult && pendingYoksisSearch && pendingYoksisSearch.requestId !== request.requestId) {
            sendResponse({ success: false, formReady: false, message: 'Eski arama yanıtı yeni öğrenci işlemine uygulanmadı.' });
            return true;
        }
        if (request.requireBoundSearch && (!request.expectedKabulId || !confirmedYoksisSearch
            || (request.expectedKabulId && confirmedYoksisSearch.code !== normalizeYoksisIdValue(request.expectedKabulId)))) {
            sendResponse({ success: false, formReady: false, message: 'Bu öğrenci için güncel arama doğrulanmadı; eski form korundu.' });
            return true;
        }
        waitForYoksisForm(Math.min(Number(request.timeoutMs) || 6000, 10000), {
            afterFingerprint: request.afterFingerprint || '',
            afterDomRevision: Number.isFinite(request.afterDomRevision)
                ? request.afterDomRevision
                : null,
            requireFreshResult: request.requireFreshResult === true,
            documentQuerySubmitted: request.documentQuerySubmitted === true,
            expectedStudent: request.expectedStudent || null
        })
            .then(() => {
                if (request.requireFreshResult) {
                    confirmedYoksisSearch = pendingYoksisSearch || { code: normalizeYoksisIdValue(request.expectedKabulId), requestId: request.requestId };
                }
                sendResponse({ success: true, formReady: true, requestId: request.requestId });
            })
            .catch((error) => sendResponse({
                success: false,
                formReady: false,
                requestId: request.requestId,
                message: error.message,
                documentQueryRequired: error?.documentQueryRequired === true,
                manualOverrideAvailable: error?.manualOverrideAvailable === true
                    && pendingYoksisSearch?.requestId === request.requestId
                    && (!request.expectedKabulId
                        || pendingYoksisSearch.code === normalizeYoksisIdValue(request.expectedKabulId))
            }));
        return true;
    }

    else if (request.action === 'CHECK_MANUAL_YOKSIS_FILL') {
        const expectedCode = normalizeYoksisIdValue(request.expectedKabulId);
        const hasPendingSearch = Boolean(pendingYoksisSearch?.requestId || pendingYoksisSearch?.code);
        const isBoundSearch = !hasPendingSearch
            || ((!request.searchRequestId || pendingYoksisSearch.requestId === request.searchRequestId)
                && (!expectedCode || !pendingYoksisSearch.code || pendingYoksisSearch.code === expectedCode));
        const rejectionMessage = checkYoksisErrorModal();
        const hasEditableStudentFields = hasEditableYoksisStudentFields();
        const semanticMatch = checkSemanticStudentMatch(request.expectedStudent || null);
        const manualOverrideAllowed = isBoundSearch && !rejectionMessage
            && hasEditableStudentFields && semanticMatch !== false;

        sendResponse({
            success: manualOverrideAllowed,
            manualOverrideAllowed,
            semanticMatch,
            hasEditableStudentFields,
            requestId: request.requestId
        });
        return true;
    }

    else if (request.action === 'GET_YOKSIS_FORM_STATE') {
        sendResponse({
            success: true,
            requestId: request.requestId,
            documentQueryRequired: hasYoksisDocumentQueryNotice(),
            ...getYoksisFormState()
        });
        return true;
    }

    else if (request.action === "verifyYoksisFields") {
        verifyYoksisFields(request.data || {}, request.requestId)
            .then(sendResponse)
            .catch((error) => sendResponse({
                success: false,
                filledFields: [],
                missingFields: getExpectedYoksisFieldsForVerification(request.data || {}),
                failedFields: getExpectedYoksisFieldsForVerification(request.data || {}),
                error: error.message
            }));
        return true;
    }

    else if (request.action === "fillRemainingData") {
        chrome.storage.local.get(['studentData'], async (result) => {
            const data = request.data;
            if (!data) {
                sendResponse({ success: false, message: "Hafızada veri yok." });
                return;
            }

            const checkHasFormControl = () => Boolean(
                findTargetElementByFuzzyLabels(['Anne Adı', 'Ana Adı', 'Anne İsmi', 'Ana İsmi', 'Mother Name', "Mother's Name"], 'input')
                || findTargetElementByFuzzyLabels(['Baba Adı', 'Baba İsmi', 'Father Name', "Father's Name"], 'input')
                || findTargetElementByFuzzyLabels(['Adı', 'Ad', 'Öğrenci Adı', 'First Name', 'Given Name'], 'input')
                || findTargetElementByFuzzyLabels(['Soyadı', 'Soyad', 'Öğrenci Soyadı', 'Last Name', 'Surname'], 'input')
                || findTargetElementByFuzzyLabels(['Uyruk Kimlik No', 'Uyruk Kimlik Numarası', 'Kimlik No'], 'input')
                || findBelgeNoInMainPanel()
                || findTargetElementByFuzzyLabels(['Uyruğu', 'Uyruk', 'Nationality'], 'select')
                || findTargetElementByFuzzyLabels(['Uyruğu', 'Uyruk', 'Nationality'], 'input')
                || findPhotoUploadButton()
            );

            // Form henüz ekranda değilse (arama sonrası hemen çağrıldıysa) formun açılmasını bekle.
            // Form zaten ekrandaysa gereksiz 10 saniye beklemeden anında doldurmaya geç.
            if (!checkHasFormControl()) {
                try {
                    await waitForYoksisForm(4000);
                } catch (_) {
                    // Süre aşıldıysa mevcut elemanlarla devam et
                }
            }

            const hasFormControl = checkHasFormControl();
            if (!hasFormControl) {
                sendResponse({
                    success: false,
                    message: 'YÖKSİS öğrenci bilgi formu henüz hazır değil. Form açıldıktan sonra tekrar deneyin.',
                    filledFields: [],
                    missingFields: ['Öğrenci bilgi formu']
                });
                return;
            }

            let successCount = 0;
            let photoUploaded = false;
            const filledFields = new Set();
            const missingFields = new Set();
            const recordField = (label, expectedValue, filled) => {
                const expected = String(expectedValue ?? '').trim();
                if (!expected) return Boolean(filled);
                if (filled) {
                    filledFields.add(label);
                    missingFields.delete(label);
                } else if (!filledFields.has(label)) {
                    missingFields.add(label);
                }
                return Boolean(filled);
            };

            const firstNameVal = String(data.firstName || data.adi || data.ad || '').trim();
            const lastNameVal = String(data.lastName || data.soyadi || data.soyad || '').trim();

            const adiInput = findTargetElementByFuzzyLabels(['Adı', 'Öğrenci Adı', 'Ad'], 'input');
            if (recordField('Adı', firstNameVal, adiInput && !adiInput.disabled && !adiInput.readOnly
                ? await simulateInput(adiInput, firstNameVal) : false)) successCount++;

            const soyadiInput = findTargetElementByFuzzyLabels(['Soyadı', 'Öğrenci Soyadı', 'Soyad'], 'input');
            if (recordField('Soyadı', lastNameVal, soyadiInput && !soyadiInput.disabled && !soyadiInput.readOnly
                ? await simulateInput(soyadiInput, lastNameVal) : false)) successCount++;

            const anneAdiInput = findTargetElementByFuzzyLabels(['Anne Adı', 'Ana Adı', 'Anne İsmi', 'Ana İsmi', "Mother's Name", 'Mother Name'], 'input');
            if (recordField('Anne Adı', data.anneAdi, await simulateInput(anneAdiInput, data.anneAdi))) successCount++;

            const babaAdiInput = findTargetElementByFuzzyLabels(['Baba Adı', 'Baba İsmi', "Father's Name", 'Father Name'], 'input');
            if (recordField('Baba Adı', data.babaAdi, await simulateInput(babaAdiInput, data.babaAdi))) successCount++;

            const uyrukSelect = findTargetElementByFuzzyLabel('Uyruğu', 'select');
            const countryValue = data.uyruk || getSelectedOptionText(uyrukSelect);
            const countrySelections = [
                ['Uyruğu', data.uyruk], ['Doğum Uyruğu', countryValue],
                ['Doğum Yeri Ülkesi', data.dogumUlkesi || countryValue], ['Belgeyi Veren Ülke', countryValue],
                ['Belge Türü', FIXED_YOKSIS_DOCUMENT_TYPE]
            ];
            for (const [label, value] of countrySelections) {
                if (!value) continue;
                const selection = await runZkCommand({
                    action: 'selectCountry', field: YOKSIS_COUNTRY_FIELDS[label], value, requestId: request.requestId
                });
                if (recordField(label, value, selection.verified)) successCount++;
            }

            // Özel Ülke Kuralları (Türkmenistan, Afganistan, Pakistan)
            const normalizeCountry = (val) => val ? val.toLocaleLowerCase('tr-TR').replace(/\s+/g, '') : '';
            const isMatch = (val, search) => normalizeCountry(val).includes(search);

            const uyrukNorm = normalizeCountry(countryValue);
            const dogumNorm = normalizeCountry(data.dogumUlkesi);
            const isTurkmen = uyrukNorm.includes('türkmen') || uyrukNorm.includes('turkmen') || uyrukNorm === 'tkm' ||
                              dogumNorm.includes('türkmen') || dogumNorm.includes('turkmen') || dogumNorm === 'tkm';

            let verenMakam = findTargetElementByFuzzyLabel('Belgeyi Veren Makam', 'input');
            if (!verenMakam) verenMakam = findTargetElementByFuzzyLabel('Veren Makam', 'input');

            const dogumYeriAciklamasi = findTargetElementByFuzzyLabel('Doğum Yeri Açıklaması', 'input');

            // Türkmenistan için TKM ve SMST, Pakistan için PAKISTAN sabittir
            const isPakistani = uyrukNorm.includes('pakistan') || uyrukNorm === 'pak' ||
                                dogumNorm.includes('pakistan') || dogumNorm === 'pak';
            const customDogumYeri = isTurkmen ? 'TKM' : (data.dogumYeriAciklamasi || data.dogumYeri || data.birthPlace || '').trim();
            const customVerenMakam = (isTurkmen ? 'SMST' : (isPakistani ? 'PAKISTAN' : (data.verenMakam || data.issuingAuthority || ''))).trim();

            let filledDogumYeri = false;
            let filledVerenMakam = false;

            if (customDogumYeri && dogumYeriAciklamasi) {
                const filled = await simulateInput(dogumYeriAciklamasi, customDogumYeri);
                if (recordField('Doğum Yeri Açıklaması', customDogumYeri, filled)) {
                    successCount++;
                    filledDogumYeri = true;
                }
            }

            if (customVerenMakam && verenMakam) {
                const filled = await simulateInput(verenMakam, customVerenMakam);
                if (recordField('Belgeyi Veren Makam', customVerenMakam, filled)) {
                    successCount++;
                    filledVerenMakam = true;
                }
            }

            // Değerler portaldan gelmediyse ülke bazlı akıllı şablonları uygula
            if (!filledDogumYeri || !filledVerenMakam) {
                if (isTurkmen) {
                    if (!filledDogumYeri && dogumYeriAciklamasi) {
                        const filled = await simulateInput(dogumYeriAciklamasi, 'TKM');
                        if (recordField('Doğum Yeri Açıklaması', 'TKM', filled)) successCount++;
                    }
                    if (!filledVerenMakam && verenMakam) {
                        const filled = await simulateInput(verenMakam, 'SMST');
                        if (recordField('Belgeyi Veren Makam', 'SMST', filled)) successCount++;
                    }
                }
                else if (uyrukNorm.includes('afgan') || dogumNorm.includes('afgan')) {
                    if (!filledDogumYeri && dogumYeriAciklamasi && !dogumYeriAciklamasi.value) {
                        const filled = await simulateInput(dogumYeriAciklamasi, 'AFG');
                        if (recordField('Doğum Yeri Açıklaması', 'AFG', filled)) successCount++;
                    }
                    if (!filledVerenMakam && verenMakam) {
                        const filled = await simulateInput(verenMakam, 'AFGHAN');
                        if (recordField('Belgeyi Veren Makam', 'AFGHAN', filled)) successCount++;
                    }
                }
                else if (isPakistani) {
                    if (!filledDogumYeri && dogumYeriAciklamasi && !dogumYeriAciklamasi.value) {
                        const filled = await simulateInput(dogumYeriAciklamasi, 'PAK');
                        if (recordField('Doğum Yeri Açıklaması', 'PAK', filled)) successCount++;
                    }
                    if (!filledVerenMakam && verenMakam) {
                        const filled = await simulateInput(verenMakam, 'PAKISTAN');
                        if (recordField('Belgeyi Veren Makam', 'PAKISTAN', filled)) successCount++;
                    }
                }
            }

            const telefonNoInput = findTargetElementByFuzzyLabels([
                'Telefon No',
                'Telefon Numarası',
                'Cep Telefonu No',
                'Cep Telefonu',
                'GSM',
                'Telefon'
            ], 'input');
            if (recordField('Telefon No', FIXED_YOKSIS_PHONE, await simulateInput(telefonNoInput, FIXED_YOKSIS_PHONE))) successCount++;

            const belgeNoInput = findBelgeNoInMainPanel();
            const passportValue = data.pasaportNo || data.passportNo;
            const foreignIdentityInput = findTargetElementByFuzzyLabels([
                'Uyruk Kimlik No',
                'Yabancı Kimlik No',
                'Nationality Identity No'
            ], 'input');
            const normalizeIdentity = (value) => String(value || '')
                .toLocaleLowerCase('tr-TR')
                .replace(/\s+/g, '');
            if (foreignIdentityInput && passportValue
                && normalizeIdentity(foreignIdentityInput.value) === normalizeIdentity(passportValue)) {
                await simulateInput(foreignIdentityInput, '');
            }
            if (recordField('Belge No', passportValue, await simulateInput(belgeNoInput, passportValue))) successCount++;

            const uyrukKimlikNoVal = String(data.uyrukKimlikNo ?? '').trim();
            if (uyrukKimlikNoVal) {
                const uyrukKimlikNoInput = findTargetElementByFuzzyLabels(['Uyruk Kimlik No', 'Uyruk Kimlik Numarası', 'Kimlik No'], 'input');
                if (recordField('Uyruk Kimlik No', uyrukKimlikNoVal, await simulateInput(uyrukKimlikNoInput, uyrukKimlikNoVal))) successCount++;
            }

            const issueDateInput = findTargetElementByFuzzyLabels([
                'Belge Düzenleme Tarihi',
                'Düzenleme Tarihi',
                'Belgenin Düzenleme Tarihi',
                'Belge Düzenlenme Tarihi',
                'Düzenlenme Tarihi',
                'Belgenin Düzenlenme Tarihi',
                'Pasaport Düzenleme Tarihi',
                'Pasaport Düzenlenme Tarihi',
                'Pasaport Veriliş Tarihi',
                'Belge Veriliş Tarihi',
                'Veriliş Tarihi',
                'Tanzim Tarihi',
                'Date of Issue',
                'Issue Date'
            ], 'input');
            const expiryDateInput = findTargetElementByFuzzyLabels([
                'Belge Geçerlilik Tarihi',
                'Geçerlilik Tarihi',
                'Belgenin Geçerlilik Tarihi',
                'Pasaport Son Geçerlilik Tarihi',
                'Pasaport Geçerlilik Tarihi',
                'Son Geçerlilik Tarihi',
                'Pasaport Bitiş Tarihi',
                'Belge Bitiş Tarihi',
                'Date of Expiry',
                'Expiry Date',
                'Expiration Date'
            ], 'input');

            const rawIssueDate = data.issueDate || data.passportIssueDate || data.duzenlemeTarihi || data.pasaportDuzenlemeTarihi || data.verilisTarihi || data.belgeDuzenlemeTarihi || '';
            const rawExpiryDate = data.expiryDate || data.passportExpiryDate || data.gecerlilikTarihi || data.pasaportGecerlilikTarihi || data.bitisTarihi || data.belgeGecerlilikTarihi || '';

            const issueDateFilled = issueDateInput && rawIssueDate
                ? await simulateDateboxInput(issueDateInput, formatDateForYoksisInput(issueDateInput, rawIssueDate))
                : false;
            if (recordField('Düzenleme Tarihi', rawIssueDate, issueDateFilled)) {
                successCount++;
            }
            const expiryDateFilled = expiryDateInput && rawExpiryDate
                ? await simulateDateboxInput(expiryDateInput, formatDateForYoksisInput(expiryDateInput, rawExpiryDate))
                : false;
            if (recordField('Geçerlilik Tarihi', rawExpiryDate, expiryDateFilled)) {
                successCount++;
            }

            const birthDateInput = findTargetElementByFuzzyLabels([
                'Doğum Tarihi',
                'Date of Birth',
                'Birth Date'
            ], 'input');
            const rawBirthDate = data.birthDate || data.dogumTarihi || '';
            const birthDateFilled = birthDateInput && rawBirthDate
                ? await simulateDateboxInput(birthDateInput, formatDateForYoksisInput(birthDateInput, rawBirthDate))
                : false;
            if (recordField('Doğum Tarihi', rawBirthDate, birthDateFilled)) {
                successCount++;
            }

            // Fotoğraf otomatik yükleme (Kırpılmış vesikalık varsa YÖKSİS'e yükle)
            if (data.croppedPhotoBase64) {
                try {
                    photoUploaded = await uploadPhotoToYoksis(data.croppedPhotoBase64, data.photoFileName);
                    if (recordField('Fotoğraf', true, photoUploaded)) successCount++;
                } catch (photoErr) {
                    missingFields.add('Fotoğraf');
                    console.warn('[YKN] Fotoğraf yükleme hatası (content script):', { errorName: photoErr?.name || 'Error' });
                }
            }

            if (data.cinsiyet) {
                if (recordField('Cinsiyet', data.cinsiyet, await simulateRadioByLabelText(data.cinsiyet, request.requestId))) successCount++;
            }
            const maritalStatus = data.medeniHali || data.medeniHal || '';
            if (maritalStatus && recordField('Medeni Hali', maritalStatus, await simulateRadioByLabelText(maritalStatus, request.requestId))) successCount++;

            const verifiedStudentFields = Array.from(filledFields);
            const fieldResults = [
                ...verifiedStudentFields.map((label) => ({ label, status: 'verified' })),
                ...Array.from(missingFields).map((label) => ({ label, status: 'missing' }))
            ];

            if (verifiedStudentFields.length > 0) {
                const missing = Array.from(missingFields);
                sendResponse({
                    success: true,
                    partial: missing.length > 0,
                    photoUploaded,
                    filledFields: verifiedStudentFields,
                    missingFields: missing,
                    fieldResults
                });
            } else {
                sendResponse({
                    success: false,
                    message: "Hedef inputlar bulunamadı.",
                    filledFields: [],
                    missingFields: Array.from(missingFields),
                    fieldResults
                });
            }
        });
        return true;
    }

    else if (request.action === "UPLOAD_PHOTO") {
        uploadPhotoToYoksis(request.photoBase64, request.fileName)
            .then(success => sendResponse({ success }))
            .catch(err => sendResponse({ success: false, error: err.message }));
        return true;
    }

    else if (request.action === 'YOKSIS_SAVE_FORM') {
        executeYoksisSave()
            .then(result => sendResponse({ ...result, requestId: request.requestId }))
            .catch(err => sendResponse({ success: false, error: err.message, requestId: request.requestId }));
        return true;
    }

    else if (request.action === 'YOKSIS_STEP_YKN') {
        const studentName = request.studentName || '';
        const passportNo = request.passportNo || '';
        executeYoksisYknCycleStep(studentName, passportNo)
            .then(result => sendResponse({ ...result, requestId: request.requestId }))
            .catch(err => sendResponse({ success: false, error: err.message, requestId: request.requestId }));
        return true;
    }

    else if (request.action === 'SEARCH_IN_APPLY' || request.action === 'searchStudent') {
        const passportNo = (request.passportNo || '').trim();
        const requestId = request.requestId;
        const cleanPassport = passportNo.toLocaleLowerCase('tr-TR').replace(/\s+/g, '');

        // Apply Topkapı'daki arama kutusunu bul (Daha spesifik seçiciler)
        function findApplySearchInput() {
            return document.querySelector('.inputDatatableSearch') ||
                   document.querySelector('input[placeholder*="Tabloda ara"]') ||
                   document.querySelector('input[type="search"]') ||
                   document.querySelector('.dataTables_filter input') ||
                   document.querySelector('input.form-control');
        }

        // Apply listesi yeni açıldıysa veya tablo henüz render edildiyse arama kutusunu bekle
        (async () => {
            const start = Date.now();
            let searchInput = findApplySearchInput();
            while (!searchInput && Date.now() - start < 10000) {
                await new Promise(r => setTimeout(r, 250));
                searchInput = findApplySearchInput();
            }
            return searchInput;
        })().then((searchInput) => {
        if (searchInput) {
            (async () => {
                if (searchInput.value) {
                    searchInput.value = '';
                    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                    await new Promise(r => setTimeout(r, 200));
                }
                await simulateInput(searchInput, passportNo, { pressEnter: true });
                await new Promise(r => setTimeout(r, 400));
            })().then(() => {
            // Sonuçların gelmesini bekle (Polling ile - Pasaport eşleşmesi kontrol edilir)
            let attempts = 0;
            const maxAttempts = 24; // 24 * 500ms = 12 saniye

            const intervalId = setInterval(() => {
                if (typeof chrome === 'undefined' || !chrome?.runtime?.id) {
                    clearInterval(intervalId);
                    return;
                }
                attempts++;
                const rows = document.querySelectorAll('table tbody tr');
                let matchingRow = null;
                let isEmptyMessage = false;

                for (let i = 0; i < rows.length; i++) {
                    const rowText = rows[i].innerText.toLocaleLowerCase('tr-TR');
                    if (rowText.includes('no matching') || rowText.includes('bulunamadı') || rowText.includes('no data') || rows[i].classList.contains('dataTables_empty')) {
                        isEmptyMessage = true;
                        continue;
                    }

                    // Pasaport numarası satırın içinde yer alıyor mu?
                    const normalizedRow = rowText.replace(/\s+/g, '');
                    if (cleanPassport && normalizedRow.includes(cleanPassport)) {
                        matchingRow = rows[i];
                        break;
                    }
                }

                if (matchingRow) {
                    clearInterval(intervalId);
                    const adCell = matchingRow.querySelector('td:nth-child(2)');
                    const soyadCell = matchingRow.querySelector('td:nth-child(3)');

                    let fullName = "Öğrenci";
                    if (adCell && soyadCell) {
                        fullName = (adCell.innerText.trim() + " " + soyadCell.innerText.trim()).trim();
                    } else if (adCell) {
                        fullName = adCell.innerText.trim();
                    }

                    const profileUrl = findStudentProfileUrl(matchingRow);

                    const studentData = {
                        fullName: fullName,
                        passportNo: passportNo,
                        profileUrl,
                        profileReady: true,
                        documentsReady: false
                    };

                    sendApplyEvent('STUDENT_FOUND', requestId, { data: studentData });
                    if (profileUrl) {
                        sendApplyEvent('OPEN_STUDENT_PROFILE', requestId, { profileUrl });
                    } else {
                        sendApplyEvent('DOCUMENTS_NOT_FOUND', requestId, {
                            error: 'Öğrenci profiline geçiş bağlantısı bulunamadı.'
                        });
                    }
                } else if (isEmptyMessage && attempts >= 6) {
                    clearInterval(intervalId);
                    sendApplyEvent(
                        'STUDENT_NOT_FOUND',
                        requestId,
                        { error: 'Apply Topkapı üzerinde pasaport (' + passportNo + ') ile kayıt bulunamadı.' }
                    );
                } else if (attempts >= maxAttempts) {
                    clearInterval(intervalId);
                    sendApplyEvent(
                        'STUDENT_NOT_FOUND',
                        requestId,
                        { error: isEmptyMessage ? 'Tablo boş (Öğrenci bulunamadı).' : 'Arama zaman aşımına uğradı (' + passportNo + ' bulunamadı).' }
                    );
                }
            }, 500);
            }).catch(() => {
                sendApplyEvent(
                    'STUDENT_NOT_FOUND',
                    requestId,
                    { error: 'Apply arama alanına pasaport numarası yazılamadı.' }
                );
            });
        } else {
            sendApplyEvent(
                'STUDENT_NOT_FOUND',
                requestId,
                { error: 'Arama kutusu (.inputDatatableSearch veya form-control) sayfada bulunamadı.' }
            );
        }
        });
        sendResponse({ success: true, requestId });
        return true;
    }
    });
}
})();
