import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { mountBulkDocumentDrop } from '../src/public/bulkDocumentDrop.js';
import { BULK_DOCUMENT_DROP_MESSAGES } from '../src/public/i18n/bulk-document-drop-messages.js';

function createDom(context) {
    const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', { url: 'https://portal.test/' });
    context.after(() => dom.window.close());
    return {
        window: dom.window,
        document: dom.window.document,
        mount: dom.window.document.getElementById('mount')
    };
}

function makeFile(window, name, type = 'application/pdf', size = 2048) {
    return new window.File([new Uint8Array(size)], name, { type });
}

const SAMPLE_REQUIREMENTS = Object.freeze([
    { code: 'passport', label: 'Pasaport ve Vize' },
    { code: 'student_certificate', label: 'Öğrenci belgesi' },
    { code: 'residence_permit_fee', label: 'İkamet izni harç belgesi' },
    { code: 'address_rental_contract', label: 'Kira sözleşmesi' }
]);

test('renders 5-language copy and sets dir="rtl" for Arabic', (context) => {
    const expectedTitles = {
        tr: 'Tüm evraklarını buraya bırak',
        en: 'Drop all your documents here',
        ru: 'Перетащите сюда все документы',
        tk: 'Ähli resminamalaryňyzy şu ýere taşlaň',
        ar: 'أفلت جميع مستنداتك هنا'
    };

    for (const [locale, expectedTitle] of Object.entries(expectedTitles)) {
        const { mount } = createDom(context);
        const controller = mountBulkDocumentDrop(mount, {
            requirements: SAMPLE_REQUIREMENTS,
            locale
        });
        const root = mount.querySelector('[data-bulk-document-drop]');
        assert.ok(root);
        assert.equal(root.lang, locale);
        assert.equal(root.dir, locale === 'ar' ? 'rtl' : 'ltr');
        assert.equal(root.querySelector('.bulk-drop-title').textContent, expectedTitle);
        assert.equal(Object.keys(BULK_DOCUMENT_DROP_MESSAGES[locale]).length > 0, true);
        controller.destroy();
        assert.equal(mount.children.length, 0);
    }
});

test('analyzes dropped/picked files, prefills confident matches, groups unmatched under Eşleştirilmemiş, and never guesses from filename alone', async (context) => {
    const { window, mount } = createDom(context);
    const assignedCalls = [];
    const textsByName = new Map([
        ['evrak1.pdf', 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027'],
        ['passport.pdf', ''],
        ['tanimsiz.jpg', 'Okunaksız görüntü']
    ]);

    mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => textsByName.get(file.name) ?? '',
        onAssign: async (code, files) => assignedCalls.push([code, files.map((f) => f.name)])
    });

    const input = mount.querySelector('input[type="file"]');
    assert.equal(input.multiple, true);

    const files = [
        makeFile(window, 'evrak1.pdf'),
        makeFile(window, 'passport.pdf'),
        makeFile(window, 'tanimsiz.jpg', 'image/jpeg')
    ];
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));

    await new Promise((resolve) => setTimeout(resolve, 20));

    // Nothing uploaded or assigned until user clicks confirm
    assert.deepEqual(assignedCalls, []);

    const matchedGroup = mount.querySelector('[data-group="matched"]');
    const unmatchedGroup = mount.querySelector('[data-group="unmatched"]');
    assert.ok(matchedGroup);
    assert.ok(unmatchedGroup);
    assert.equal(unmatchedGroup.querySelector('.bulk-drop-group-heading').textContent, 'Eşleştirilmemiş');

    const matchedItems = [...matchedGroup.querySelectorAll('.bulk-drop-item')];
    assert.equal(matchedItems.length, 1);
    assert.equal(matchedItems[0].querySelector('.bulk-drop-file-name').textContent, 'evrak1.pdf');
    assert.equal(matchedItems[0].querySelector('[data-bulk-select]').value, 'student_certificate');
    assert.equal(matchedItems[0].querySelector('.bulk-drop-badge').textContent, 'Önerilen');

    // Filename-only passport.pdf must stay unmatched
    const unmatchedItems = [...unmatchedGroup.querySelectorAll('.bulk-drop-item')];
    assert.deepEqual(
        unmatchedItems.map((el) => el.querySelector('.bulk-drop-file-name').textContent),
        ['passport.pdf', 'tanimsiz.jpg']
    );
    assert.ok(unmatchedItems.every((el) => el.querySelector('[data-bulk-select]').value === ''));

    // Live region announces summary and labels are bound to selects
    const status = mount.querySelector('[role="status"][aria-live="polite"]');
    assert.equal(status.textContent, '1 dosya eşleştirildi, 2 dosya eşleştirilmemiş.');
    for (const select of mount.querySelectorAll('[data-bulk-select]')) {
        assert.ok(mount.querySelector(`label[for="${select.id}"]`), 'every select has a matching label');
    }
});

test('supports drop events, reassigning unmatched files, removing files, and calls onAssign per code on confirm', async (context) => {
    const { window, mount } = createDom(context);
    const assignedCalls = [];
    const textsByName = new Map([
        ['a.pdf', 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI 9207-İKM.TEZDEF.B dijital.gib.gov.tr'],
        ['b.pdf', 'VERGİ DAİRESİ TAHAKKUK FİŞİ Harç tutarı 1.234,00 TL Ödeme süresi 30 gün'],
        ['c.jpg', '']
    ]);

    mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => {
            if (file.name === 'c.jpg') throw new Error('unreadable');
            return textsByName.get(file.name) ?? '';
        },
        onAssign: async (code, files) => assignedCalls.push([code, files.map((f) => f.name)])
    });

    const confirmBtn = mount.querySelector('[data-action="confirm-assignments"]');
    assert.equal(confirmBtn.disabled, true);

    const dropZone = mount.querySelector('[data-drop-zone]');
    const dropEvent = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, 'dataTransfer', {
        value: { files: [makeFile(window, 'a.pdf'), makeFile(window, 'b.pdf'), makeFile(window, 'c.jpg', 'image/jpeg')] }
    });
    dropZone.dispatchEvent(dropEvent);

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(mount.querySelectorAll('[data-group="matched"] .bulk-drop-item').length, 2);
    assert.equal(mount.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);

    // Reassign unmatched c.jpg to passport -> moves into matched group
    const unmatchedSelect = mount.querySelector('[data-group="unmatched"] [data-bulk-select]');
    unmatchedSelect.value = 'passport';
    unmatchedSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(mount.querySelector('[data-group="unmatched"]'), null);
    assert.equal(mount.querySelectorAll('[data-group="matched"] .bulk-drop-item').length, 3);

    // Remove b.pdf before confirming
    const bRow = [...mount.querySelectorAll('.bulk-drop-item')]
        .find((el) => el.querySelector('.bulk-drop-file-name').textContent === 'b.pdf');
    bRow.querySelector('[data-action="remove-file"]').click();

    const updatedConfirmBtn = mount.querySelector('[data-action="confirm-assignments"]');
    assert.equal(updatedConfirmBtn.disabled, false);
    updatedConfirmBtn.click();

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(assignedCalls, [
        ['passport', ['c.jpg']],
        ['residence_permit_fee', ['a.pdf']]
    ]);
    assert.equal(mount.querySelectorAll('.bulk-drop-item').length, 0);
    assert.equal(mount.querySelector('[role="status"]').textContent, '2 belge ilgili kutuya aktarıldı.');
});

test('keeps files intact and announces an alert when onAssign rejects', async (context) => {
    const { window, mount } = createDom(context);
    mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async () => 'MESKEN KİRA SÖZLEŞMESİ Kiraya Veren: Ali Kiracı: Veli Noter Onaylı',
        onAssign: async () => { throw new Error('assign failed'); }
    });

    const input = mount.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', { value: [makeFile(window, 'kira.pdf')], configurable: true });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const alert = mount.querySelector('[role="alert"]');
    assert.equal(alert.hidden, false);
    assert.equal(alert.textContent, 'Belgeler aktarılırken bir hata oluştu. Lütfen tekrar deneyin.');
    assert.equal(mount.querySelectorAll('.bulk-drop-item').length, 1);
});

test('drag-and-drop rejects files other than PDF/JPG/PNG/WEBP and names them in the error', async (context) => {
    const { window, mount } = createDom(context);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async () => ({ text: '' })
    });
    await controller.addFiles([
        makeFile(window, 'belge.pdf'),
        makeFile(window, 'DENEME-LISTESI.md', 'text/markdown'),
        makeFile(window, 'notlar.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    ]);
    assert.deepEqual(controller.getItems().map((item) => item.file.name), ['belge.pdf']);
    const error = mount.querySelector('.bulk-drop-error');
    assert.equal(error.hidden, false);
    assert.match(error.textContent, /DENEME-LISTESI\.md, notlar\.docx/);
    controller.destroy();
});
