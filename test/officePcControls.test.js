import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { CONTROL_REASONS, CONTROL_RESULTS, CONTROL_STATES } from '../src/shared/officeControl.js';
import { describeResult } from '../src/staff/office-pc-controls.js';
import { initializeScannerManager } from '../src/staff/scanner-manager.js';

const [PC_1, PC_2] = ['okul-pc-runner-1', 'okul-pc-runner-2'];
const MINUTE = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const flush = () => new Promise((resolve) => setImmediate(resolve));
const runner = (id, seen = 10_000) => ({ runner_id: id, health: 'ready', engine_version: '1.5.4', signature_version: '27999',
    signature_updated_at: ago(5 * 60 * MINUTE), seen_at: ago(seen), scanning: false });
const reader = (name, state = 'ready', seen = 5_000) => ({ name, state, last_seen_at: ago(seen) });
const service = (state = 'running', extra = {}) => ({ state, reason: null, last_at: null, today: null, ...extra });
const control = (name, services = {}, extra = {}) => ({ name, connected: true, last_seen_at: ago(5_000), reported_at: ago(5_000),
    report: { services: { scanner: service(), reader: service(), ...services }, program: 'e85299b', program_at: ago(0), update: 'available', print_program: null }, ...extra });

async function show(context, status, send = async () => 'done') {
    const { window } = new JSDOM('<section></section>');
    context.after(() => window.close());
    window.setTimeout = () => 0;
    const root = window.document.querySelector('section');
    const current = { jobs: [], failed_jobs: [], last_successful_scan: null, runners: [runner(PC_1), runner(PC_2)], readers: [reader(PC_1), reader(PC_2)],
        controls: [control(PC_1), control(PC_2)], can_control: true, ...status };
    const sent = [];
    initializeScannerManager(root, { readStatus: async () => structuredClone(current), sendCommand: async (command) => { sent.push(command); return send(command, current); } });
    await flush();
    const row = (pc, name) => root.querySelector(`[data-pc="${pc}"] [data-service="${name}"]`);
    return { root, current, sent, window, row,
        text: (pc, name) => row(pc, name).querySelector('.office-pc-service-text').textContent,
        buttons: (pc, name) => [...row(pc, name).querySelectorAll('button')].map((button) => `${button.textContent}${button.disabled ? ' (kapalı)' : ''}`),
        press: (pc, name, action) => row(pc, name).querySelector(`[data-action="office-pc-${action}"]`).click(),
        get dialog() { return window.document.querySelector('.office-pc-dialog'); },
        async submit(password) {
            const dialog = window.document.querySelector('.office-pc-dialog');
            dialog.querySelector('input').value = password;
            dialog.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
            await flush();
            await flush();
        } };
}

test('each service shows its state, last work and the buttons that make sense', async (context) => {
    const page = await show(context, { controls: [control(PC_1, { printer: service('problem', { reason: 'printer_not_ready' }), reader: service('running', { today: 12 }) }),
        control(PC_2, { scanner: service('absent', { reason: 'secret_missing' }), reader: service('off') })], runners: [runner(PC_1)], readers: [reader(PC_1), reader(PC_2, 'offline', 60 * MINUTE)] });
    assert.equal(page.text(PC_1, 'scanner'), 'Belge taramaHazır');
    assert.match(page.text(PC_1, 'reader'), /^Belge okumaBağlıBugün 12 sayfa$/);
    assert.match(page.text(PC_1, 'printer'), /^YazdırmaSorun varYazıcı hazır değil/);
    assert.deepEqual(['scanner', 'printer'].map((name) => page.buttons(PC_1, name)), [['Kapat'], ['Başlat', 'Kapat']]);
    assert.equal(page.text(PC_2, 'scanner'), 'Belge taramaKurulu değilTarama şifresi bu bilgisayarda yok, bu yüzden başlatılamaz.');
    assert.deepEqual(page.buttons(PC_2, 'scanner'), ['Başlat (kapalı)']);
    assert.equal(page.text(PC_2, 'reader'), 'Belge okumaBilerek kapalı');
    assert.deepEqual(page.buttons(PC_2, 'reader'), ['Başlat']);
    assert.equal(page.row(PC_2, 'printer'), null);
    // A reader that was closed on purpose is no fault, although its link is gone.
    assert.equal(page.root.querySelectorAll('.staff-scanner-warning').length, 0);
    const card = page.root.querySelector(`[data-pc="${PC_1}"]`).textContent;
    assert.match(card, /Program sürümü: e85299b.*Güncelleme: Bekleyen güncelleme var.*Virüs programı: ClamAV 1\.5\.4.*Son bağlantı: az önce.*Virüs veritabanı: 27999 · 5 saat önce/);
    assert.doesNotMatch(page.root.textContent, /undefined|null|NaN/);
});

test('a reviewer and a page without the new relay see no buttons', async (context) => {
    const reviewer = await show(context, { can_control: false });
    assert.equal(reviewer.root.querySelectorAll('[data-pc] button').length, 0);
    assert.equal(reviewer.text(PC_1, 'scanner'), 'Belge taramaHazır');
    const old = await show(context, { controls: null });
    assert.equal(old.root.querySelectorAll('[data-pc] button').length, 0);
    assert.match(old.root.querySelector('[data-pc]').textContent, /Belge tarama: HazırBelge okuma: Bağlı/);
});

test('an unreachable PC has no buttons and claims nothing it cannot know', async (context) => {
    const page = await show(context, { runners: [runner(PC_1), runner(PC_2, 60 * MINUTE)], readers: [reader(PC_1), reader(PC_2)],
        controls: [control(PC_1), control(PC_2, { printer: service() }, { connected: false })] });
    assert.equal(page.text(PC_2, 'scanner'), 'Belge taramaUlaşılamıyor');
    assert.equal(page.text(PC_2, 'printer'), 'YazdırmaUlaşılamıyor');
    // The portal still sees this reading link itself.
    assert.equal(page.text(PC_2, 'reader'), 'Belge okumaBağlı');
    assert.equal(page.root.querySelectorAll(`[data-pc="${PC_2}"] button`).length, 0);
});

test('a command asks for the management PIN every time, then shows what the PC answered', async (context) => {
    const page = await show(context, {}, async (command, current) => {
        if (command.pin === 'wrong') throw Object.assign(new Error('Şifre yanlış.'), { status: 403, code: 'PIN_INVALID' });
        current.controls[1].report.services.scanner.state = 'off';
        return 'done';
    });
    page.press(PC_2, 'scanner', 'stop');
    assert.match(page.dialog.textContent, /Lenovo ThinkPad: belge tarama kapatılsın mı\?/);
    assert.equal(page.dialog.querySelector('.office-pc-dialog-warning').hidden, true);
    const field = page.dialog.querySelector('[data-pin]');
    assert.match(page.dialog.textContent, /Yönetim şifresi/);
    assert.equal(field.getAttribute('autocomplete'), 'off');
    assert.ok(field.type === 'password' || /security/.test(field.getAttribute('style')));
    await page.submit('');
    assert.equal(page.sent.length, 0);
    await page.submit('wrong');
    assert.match(page.dialog.textContent, /Şifre yanlış\./);
    assert.equal(page.dialog.querySelector('[type="submit"]').disabled, false);
    assert.equal(field.value, '', 'the PIN does not stay in the page');
    await page.submit('right');
    assert.equal(page.dialog, null);
    assert.deepEqual(page.sent.at(-1), { pc: PC_2, service: 'scanner', action: 'stop', pin: 'right' });
    assert.equal(page.text(PC_2, 'scanner'), 'Belge taramaBilerek kapalı');
    assert.equal(page.root.querySelector('.office-pc-message').textContent, 'Belge tarama kapatıldı.');
    assert.equal(page.window.document.activeElement.textContent, 'Başlat');
    page.press(PC_2, 'scanner', 'start');
    assert.equal(page.dialog.querySelector('[data-pin]').value, '');
});

test('closing the last one warns first, also when only the portal knows it is the last', async (context) => {
    const page = await show(context, { runners: [runner(PC_1)], controls: [control(PC_1), control(PC_2, { scanner: service('absent') })] }, async (command) => {
        if (command.service === 'reader' && !command.confirm_last) throw Object.assign(new Error('Açık olan son belge okuma bu.'), { status: 409, code: 'LAST_SERVICE' });
        return 'done';
    });
    page.press(PC_1, 'scanner', 'stop');
    assert.match(page.dialog.textContent, /Açık olan son belge tarama bu.*Yine de kapat/);
    await page.submit('right');
    assert.equal(page.sent.at(-1).confirm_last, true);

    page.press(PC_1, 'reader', 'stop');
    assert.doesNotMatch(page.dialog.textContent, /son belge okuma/);
    await page.submit('right');
    assert.match(page.dialog.textContent, /Açık olan son belge okuma bu.*Yine de kapat/);
    await page.submit('right');
    assert.deepEqual([page.sent.at(-1).confirm_last, page.dialog], [true, null]);
});

test('a missing or broken answer is called unknown, never done', async (context) => {
    for (const answer of [async () => 'unknown', async () => { throw new TypeError('network'); }, async () => { throw Object.assign(new Error('x'), { status: 502 }); }]) {
        const page = await show(context, {}, answer);
        page.press(PC_2, 'reader', 'stop');
        await page.submit('right');
        const message = page.root.querySelector('.office-pc-message');
        assert.match(message.textContent, /sonuç bilinmiyor/);
        assert.equal(message.classList.contains('is-good'), false);
        assert.equal(page.dialog, null);
    }
    for (const status of CONTROL_RESULTS) for (const action of ['start', 'stop']) {
        const text = describeResult('scanner', action, status);
        assert.equal(/ (başlatıldı|kapatıldı)\.$/.test(text), status === 'done', text);
    }
});

test('a missing PIN setting shows the portal\'s own sentence, because nothing was sent', async (context) => {
    const sentence = 'Puantaj şifresi henüz tanımlanmamış. Site yöneticisine haber verin.';
    const page = await show(context, {}, async () => { throw Object.assign(new Error(sentence), { status: 503, code: 'PIN_NOT_CONFIGURED' }); });
    page.press(PC_2, 'reader', 'stop');
    await page.submit('any');
    assert.equal(page.dialog.querySelector('[role="alert"]').textContent, sentence);
    assert.equal(page.root.querySelector('.office-pc-message'), null);

    const other = await show(context, {}, async () => { throw Object.assign(new Error('x'), { status: 503, code: 'SERVICE_UNAVAILABLE' }); });
    other.press(PC_2, 'reader', 'stop');
    await other.submit('any');
    assert.match(other.root.querySelector('.office-pc-message').textContent, /sonuç bilinmiyor/);
});

test('a service started a moment ago is connecting, not broken, and only for a limited time', async (context) => {
    const start = Date.now();
    let elapsed = 0;
    context.mock.method(Date, 'now', () => start + elapsed);
    for (const [name, limit, label, before] of [['reader', 90_000, 'Bağlanıyor', 'okuma bağlantısı kesildi'], ['scanner', 180_000, 'Başlıyor', 'taraması durdu']]) {
        elapsed = 0;
        const lost = { runners: [runner(PC_1), runner(PC_2, name === 'scanner' ? 60 * MINUTE : 10_000)], readers: [reader(PC_1), reader(PC_2, name === 'reader' ? 'offline' : 'ready', 60 * MINUTE)] };
        const page = await show(context, { ...lost, controls: [control(PC_1), control(PC_2, { [name]: service('problem', { reason: 'other' }) })] }, async (command, current) => {
            current.controls[1].report.services[name] = service('running');
            return 'done';
        });
        const delays = [];
        page.window.setTimeout = (_, delay) => delays.push(delay);
        const warnings = () => page.root.querySelector('.staff-scanner-warnings').textContent;
        const refresh = async () => { page.root.querySelector('[data-action="refresh-scanner"]').click(); await flush(); };
        assert.ok(warnings().includes(before));

        page.press(PC_2, name, 'start');
        await page.submit('right');
        assert.equal(warnings(), '');
        assert.ok(page.text(PC_2, name).includes(label));
        assert.equal(delays.at(-1), 20_000, 'the page looks again by itself');
        elapsed = limit - 1;
        // A live PC keeps reporting; only the missing link stays old.
        page.current.runners[0].seen_at = ago(0);
        page.current.readers[0].last_seen_at = ago(0);
        if (name === 'reader') page.current.runners[1].seen_at = ago(0);
        await refresh();
        assert.equal(warnings(), '');
        elapsed = limit;
        await refresh();
        assert.ok(warnings().includes(before));
        assert.equal(delays.at(-1), 300_000);
        // It runs without its link, so the page names the two buttons that restart it.
        assert.match(warnings(), /Kapat'a, sonra Başlat'a basın/);
        assert.deepEqual(page.buttons(PC_2, name), ['Kapat']);

        // The link arrives: nothing is left of the wait.
        page.current.controls[1].report.services[name] = service('stopped');
        await refresh();
        assert.match(warnings(), /bölümünde Başlat'a basın/);
        page.press(PC_2, name, 'start');
        await page.submit('right');
        if (name === 'reader') page.current.readers[1] = reader(PC_2);
        else page.current.runners[1] = runner(PC_2);
        await refresh();
        assert.equal(warnings(), '');
        assert.match(page.text(PC_2, name), /Bağlı|Hazır/);
        assert.equal(delays.at(-1), 300_000);
    }
});

test('a start that failed or is unknown keeps the warning', async (context) => {
    for (const status of ['failed', 'unknown', 'offline']) {
        const page = await show(context, { readers: [reader(PC_1), reader(PC_2, 'offline', 60 * MINUTE)], controls: [control(PC_1), control(PC_2, { reader: service('stopped') })] }, async () => status);
        page.press(PC_2, 'reader', 'start');
        await page.submit('right');
        assert.match(page.root.querySelector('.staff-scanner-warnings').textContent, /okuma bağlantısı kesildi/);
    }
});

test('every code has words', async (context) => {
    for (const reason of CONTROL_REASONS) {
        const page = await show(context, { controls: [control(PC_1, { scanner: service('problem', { reason }) })] });
        const text = page.row(PC_1, 'scanner').querySelector('small').textContent;
        assert.ok(text.length > 5 && (reason === 'other' || text !== 'Nedeni bilinmiyor.'), reason);
    }
    for (const state of CONTROL_STATES) {
        const page = await show(context, { controls: [control(PC_1, { printer: service(state) })] });
        assert.doesNotMatch(page.text(PC_1, 'printer'), /undefined/);
        assert.ok(page.buttons(PC_1, 'printer').length > 0);
    }
});
