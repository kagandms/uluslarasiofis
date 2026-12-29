import { renderPinField, takePin } from './timesheet/dialogShell.js';

const TITLES = { scanner: 'Belge tarama', reader: 'Belge okuma', printer: 'Yazdırma' };
const STATE_LABELS = { running: 'Çalışıyor', starting: 'Başlıyor', problem: 'Sorun var', stopped: 'Durdu', off: 'Bilerek kapalı', absent: 'Kurulu değil' };
/** One plain sentence for every code in src/shared/officeControl.js. */
const REASON_TEXTS = {
    auth_rejected: 'Portal bu bilgisayarın şifresini kabul etmiyor.', dns_failed: 'İnternet bağlantısı yok.',
    connection_failed: 'Portala bağlanamıyor.', timeout: 'Portal zamanında yanıt vermedi.', tls_failed: 'Güvenli bağlantı kurulamadı.',
    rate_limited: 'Portalın istek sınırı doldu.', lease_expired: 'Son işin süresi doldu, yeniden denenecek.',
    local_file_error: 'Bilgisayarda dosya hatası var.', signature_update_failed: 'Virüs imzası güncellenemedi.',
    signature_stale: 'Virüs imzası eski.', engine_unavailable: 'Virüs programı açılamadı.', no_contact: 'Portala bağlanamıyor.',
    printer_not_ready: 'Yazıcı hazır değil: kapalı, kâğıtsız veya ağda yok.', restarting: 'Program kapandı, yeniden açılıyor.',
    program_failed: 'Program açılamadı.', not_installed: 'Program kurulu değil.', secret_missing: 'Tarama şifresi bu bilgisayarda yok, bu yüzden başlatılamaz.',
    antivirus_missing: 'Virüs programı kurulu değil, bu yüzden başlatılamaz.', other: 'Nedeni bilinmiyor.'
};
const UPDATE_LABELS = { none: 'Güncel', available: 'Bekleyen güncelleme var', unknown: 'Bilinmiyor' };
const RESULT_TEXTS = {
    done: { start: 'başlatıldı.', stop: 'kapatıldı.' },
    pending: { start: 'başlatıldı ama henüz açılmadı. Birkaç dakika sonra yenileyin.' },
    failed: { start: 'başlatılamadı. Bilgisayara bakın.', stop: 'kapatılamadı. Bilgisayara bakın.' },
    absent: { start: 'bu bilgisayarda kurulu değil.', stop: 'bu bilgisayarda kurulu değil.' },
    offline: { start: 'için komut gönderilemedi: bilgisayara ulaşılamıyor.', stop: 'için komut gönderilemedi: bilgisayara ulaşılamıyor.' },
    busy: { start: 'için komut gönderilmedi: bilgisayar başka bir komutu bitiriyor.', stop: 'için komut gönderilmedi: bilgisayar başka bir komutu bitiriyor.' }
};
const UNKNOWN_RESULT = 'için sonuç bilinmiyor: bilgisayardan yanıt gelmedi. Yenileyip duruma bakın.';
const LAST_SERVICE_TEXTS = {
    scanner: 'Açık olan son belge tarama bu. Kapatırsanız yeni belgeler taranmadan bekler.',
    reader: 'Açık olan son belge okuma bu. Kapatırsanız belgeler okunamaz, bilgiler elle yazılır.'
};
const STOP_TEXTS = {
    scanner: 'Yarıda kalan belge kaybolmaz, sonra yeniden taranır.',
    reader: 'O sırada okunan belge varsa yeniden okutmak gerekir.',
    printer: 'Öğrenciler ve personel belge yazdıramaz.'
};
const MESSAGE_MS = 5 * 60_000;
/** A started program needs a moment before the portal sees it: the reader loads its engine, the scanner first updates its signatures. */
const START_GRACE_MS = { reader: 90_000, scanner: 180_000 };

/** Which buttons make sense in a state. A faulty service can be started again or closed. */
const ACTIONS = { running: ['stop'], starting: ['stop'], problem: ['start', 'stop'], stopped: ['start', 'stop'], off: ['start'], absent: ['start'] };
const ACTION_LABELS = { start: 'Başlat', stop: 'Kapat' };

/** @returns {Promise<string>} The command's status. @throws {Error} With `status` and `code` when the portal refused it. */
export async function sendOfficePcCommand(command) {
    const response = await fetch('/api/staff/office-pcs/command', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(payload?.error?.message || 'İşlem tamamlanamadı.'), { status: response.status, code: payload?.error?.code });
    return payload.status;
}

/** Only the hour for today, so the line fits beside a button on a phone. */
function formatShortTime(isoString) {
    const date = new Date(isoString);
    const isToday = date.toDateString() === new Date().toDateString();
    return date.toLocaleString('tr-TR', { hour: '2-digit', minute: '2-digit', ...(isToday ? {} : { day: 'numeric', month: 'long' }) });
}

/** @returns {string} What happened, in words that never call a missing answer a success. */
export function describeResult(service, action, status) {
    return `${TITLES[service]} ${RESULT_TEXTS[status]?.[action] ?? UNKNOWN_RESULT}`;
}

/** @returns {Array<[string, string]>} Version facts for the bottom of the card. */
export function listVersionFacts({ report }, formatDate) {
    if (!report) return [];
    const facts = [['Program sürümü', report.program ? [report.program, report.program_at && formatDate(report.program_at)].filter(Boolean).join(' · ') : 'Bilinmiyor'],
        ['Güncelleme', UPDATE_LABELS[report.update]]];
    if (report.print_program) facts.push(['Yazdırma programı', report.print_program === 'same' ? 'Güncel' : 'Bekleyen güncelleme var']);
    return facts;
}

/**
 * Draws the service rows of one PC and runs the PIN dialog. State that must survive a redraw (messages, a running
 * command) is kept here, because the staff page rebuilds its cards on every refresh.
 * @param {{document: Document, send?: Function, reload: () => Promise<void>}} options
 */
export function createOfficePcControls({ document, send = sendOfficePcCommand, reload }) {
    const messages = new Map();
    const running = new Set();
    const started = new Map();
    let focusAfterDraw = null;

    const make = (tag, className, text) => {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    };

    function createRow(pc, name, service, { isConnected, canControl, knownLabel, isLast }) {
        const row = make('li', 'office-pc-service');
        row.dataset.service = name;
        const text = make('div', 'office-pc-service-text');
        const title = make('strong', '', TITLES[name]);
        // Without a live link the last report may be old, so only what the portal itself sees is shown.
        const isWaiting = isConnected && knownLabel?.isStarting && ['running', 'starting'].includes(service.state);
        const label = isWaiting ? knownLabel.text : isConnected ? (service.state === 'running' && knownLabel?.isGood ? knownLabel.text : STATE_LABELS[service.state])
            : (service.state === 'off' ? STATE_LABELS.off : knownLabel?.isGood ? knownLabel.text : 'Ulaşılamıyor');
        const tone = isWaiting ? 'starting' : isConnected ? service.state : service.state === 'off' ? 'off' : knownLabel?.isGood ? 'running' : 'unreachable';
        const state = make('span', `office-pc-state is-${tone}`, label);
        const heading = make('div', 'office-pc-service-heading');
        heading.append(title, state);
        text.append(heading);
        const details = [];
        if (isConnected && ['problem', 'absent'].includes(service.state)) details.push(REASON_TEXTS[service.reason] || REASON_TEXTS.other);
        if (service.last_at) details.push(`Son iş ${formatShortTime(service.last_at)}`);
        if (isConnected && service.today) details.push(`Bugün ${service.today} ${name === 'reader' ? 'sayfa' : 'belge'}`);
        if (details.length > 0) {
            const detail = make('small', '', details.join(' · '));
            detail.id = `office-pc-${pc.id}-${name}-detail`;
            text.append(detail);
        }
        row.append(text);
        if (!canControl) return row;
        const buttons = make('div', 'office-pc-service-actions');
        const isBusy = running.has(pc.id);
        for (const action of isConnected ? ACTIONS[service.state] : []) {
            const button = make('button', 'btn btn-outline btn-sm', ACTION_LABELS[action]);
            button.type = 'button';
            button.dataset.action = `office-pc-${action}`;
            button.setAttribute('aria-label', `${pc.name}: ${TITLES[name]} ${ACTION_LABELS[action]}`);
            button.disabled = isBusy || service.state === 'absent';
            if (service.state === 'absent') button.setAttribute('aria-describedby', `office-pc-${pc.id}-${name}-detail`);
            button.addEventListener('click', () => openDialog({ pc, service: name, action, isLast }));
            buttons.append(button);
        }
        if (buttons.childElementCount > 0) row.append(buttons);
        return row;
    }

    /** @returns {HTMLElement} The rows of one PC with its last message. */
    function draw(pc, { report, connected }, { canControl, knownLabels, isLast }) {
        const box = make('div', 'office-pc-controls');
        const list = make('ul', 'office-pc-services');
        for (const name of Object.keys(TITLES)) {
            const service = report?.services[name];
            if (service) list.append(createRow(pc, name, service, { isConnected: connected, canControl, knownLabel: knownLabels[name], isLast: isLast(name) }));
        }
        box.append(list);
        if (!connected) box.append(make('p', 'office-pc-note', 'Ulaşılamıyor: bilgisayar kapalı ya da internete bağlı değil. Başlat ve Kapat bağlantı gelince açılır.'));
        const message = messages.get(pc.id);
        if (message && Date.now() - message.at < MESSAGE_MS) {
            const line = make('p', `office-pc-message${message.status === 'done' ? ' is-good' : ''}`, message.text);
            line.setAttribute('role', 'status');
            box.append(line);
        }
        return box;
    }

    /** Whether a service was started from this page a moment ago, so its missing link is no fault yet. */
    function isStarting(id, service) {
        return Date.now() - started.get(`${id}:${service}`) < START_GRACE_MS[service];
    }

    /** Puts the focus back on the pressed service once the page has drawn its new cards. */
    function restoreFocus(root) {
        if (!focusAfterDraw || running.size > 0) return;
        const { id, service } = focusAfterDraw;
        focusAfterDraw = null;
        const card = [...root.querySelectorAll('.staff-scanner-pc')].find((item) => item.dataset.pc === id);
        card?.querySelector(`[data-service="${service}"] button:not(:disabled)`)?.focus();
    }

    function openDialog({ pc, service, action, isLast }) {
        document.querySelector('.office-pc-dialog')?.remove();
        const isStop = action === 'stop';
        const dialog = make('dialog', 'office-pc-dialog');
        const form = make('form');
        form.noValidate = true;
        form.autocomplete = 'off';
        const title = make('h3', '', `${pc.name}: ${TITLES[service].toLocaleLowerCase('tr')} ${isStop ? 'kapatılsın mı?' : 'başlatılsın mı?'}`);
        title.id = 'office-pc-dialog-title';
        dialog.setAttribute('aria-labelledby', title.id);
        const text = make('p', '', isStop ? `${STOP_TEXTS[service]} Siz Başlat'a basana kadar kapalı kalır.` : 'Bilgisayar programı açıp sonucu bildirecek.');
        const warning = make('p', 'office-pc-dialog-warning');
        // The timesheet's own field: masked, and never offered to or filled by a password manager.
        const field = make('div', 'office-pc-dialog-pin');
        field.innerHTML = renderPinField(document, 'office-pc-pin');
        field.querySelector('span').textContent = 'Yönetim şifresi';
        const pinInput = field.querySelector('[data-pin]');
        const error = make('p', 'office-pc-dialog-error');
        error.setAttribute('role', 'alert');
        const actions = make('div', 'office-pc-dialog-actions');
        const cancel = make('button', 'btn btn-outline', 'Vazgeç');
        cancel.type = 'button';
        const submit = make('button', 'btn btn-primary');
        submit.type = 'submit';
        actions.append(cancel, submit);
        form.append(title, text, warning, field, error, actions);
        dialog.append(form);

        let confirmLast = false;
        const warnLast = (message) => {
            confirmLast = true;
            warning.textContent = message;
            submit.textContent = 'Yine de kapat';
        };
        submit.textContent = ACTION_LABELS[action];
        if (isStop && isLast) warnLast(LAST_SERVICE_TEXTS[service]);
        warning.hidden = !confirmLast;

        let isSending = false;
        const close = () => { pinInput.value = ''; dialog.close?.(); dialog.remove(); };
        const finish = async (status) => {
            if (action === 'start' && ['done', 'pending'].includes(status)) started.set(`${pc.id}:${service}`, Date.now());
            else started.delete(`${pc.id}:${service}`);
            messages.set(pc.id, { at: Date.now(), status, text: describeResult(service, action, status) });
            focusAfterDraw = { id: pc.id, service };
            close();
            await reload();
        };
        cancel.addEventListener('click', close);
        // Escape must not hide a command that is already on its way.
        dialog.addEventListener('cancel', (event) => { event.preventDefault(); if (!isSending) close(); });
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (isSending) return;
            error.textContent = '';
            if (!pinInput.value) {
                error.textContent = 'Şifreyi yazın.';
                pinInput.focus();
                return;
            }
            const pin = takePin(pinInput);
            isSending = true;
            running.add(pc.id);
            const label = submit.textContent;
            submit.textContent = 'Bilgisayar yanıtlıyor…';
            for (const element of [submit, cancel, pinInput]) element.disabled = true;
            try {
                const status = await send({ pc: pc.id, service, action, pin, ...(confirmLast ? { confirm_last: true } : {}) });
                running.delete(pc.id);
                await finish(status);
            } catch (failure) {
                running.delete(pc.id);
                // Without a clear refusal the command may have reached the PC. A missing PIN setting is one, although it is a 503.
                if (!(failure?.status >= 400 && failure.status < 500) && failure?.code !== 'PIN_NOT_CONFIGURED') {
                    await finish('unknown');
                    return;
                }
                isSending = false;
                for (const element of [submit, cancel, pinInput]) element.disabled = false;
                submit.textContent = label;
                if (failure.code === 'LAST_SERVICE') {
                    warnLast(failure.message);
                    warning.hidden = false;
                    pinInput.focus();
                    return;
                }
                error.textContent = failure.status === 401 ? 'Oturum sona erdi. Sayfayı yenileyip yeniden giriş yapın.' : failure.message;
                pinInput.focus();
            }
        });
        // A masked text field would otherwise allow what a real password field does not.
        for (const type of ['copy', 'cut', 'dragstart']) {
            dialog.addEventListener(type, (event) => { if (event.target === pinInput) event.preventDefault(); });
        }
        document.body.append(dialog);
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        pinInput.focus();
    }

    return { draw, restoreFocus, isStarting };
}
