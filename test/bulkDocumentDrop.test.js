import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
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

async function makeMultiPagePdfFile(window, name, pageSizes) {
    const pdf = await PDFDocument.create();
    for (const [width, height] of pageSizes) {
        pdf.addPage([width, height]);
    }
    const bytes = await pdf.save();
    return new window.File([bytes], name, { type: 'application/pdf' });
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

    // a.pdf and b.pdf both look like the fee receipt: one slot belongs to one file, so b.pdf waits unmatched
    // and its list no longer offers the fee slot (owner decision 2026-12-09).
    assert.equal(mount.querySelectorAll('[data-group="matched"] .bulk-drop-item').length, 1);
    assert.equal(mount.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 2);
    const bSelect = [...mount.querySelectorAll('.bulk-drop-item')]
        .find((el) => el.querySelector('.bulk-drop-file-name').textContent === 'b.pdf')
        .querySelector('[data-bulk-select]');
    assert.equal([...bSelect.options].some((option) => option.value === 'residence_permit_fee'), false);

    // Reassign unmatched c.jpg to passport -> moves into matched group
    const cSelect = [...mount.querySelectorAll('.bulk-drop-item')]
        .find((el) => el.querySelector('.bulk-drop-file-name').textContent === 'c.jpg')
        .querySelector('[data-bulk-select]');
    cSelect.value = 'passport';
    cSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(mount.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);
    assert.equal(mount.querySelectorAll('[data-group="matched"] .bulk-drop-item').length, 2);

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

test('treats multi-page PDF with different or unreadable pages as a combined PDF with forward-fill, lazy thumbnails, and splits on confirm', async (context) => {
    const { window, mount } = createDom(context);
    const assignedCalls = [];
    const thumbnailRequests = [];

    const combinedFile = await makeMultiPagePdfFile(window, 'tum-evraklar.pdf', [
        [110, 200], // p1: unreadable before any detection -> ''
        [220, 200], // p2: passport
        [330, 200], // p3: unreadable after passport -> forward-fills to passport
        [440, 200]  // p4: student_certificate
    ]);
    const separateFile = makeFile(window, 'makbuz.jpg', 'image/jpeg', 512);

    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => {
            if (file === combinedFile) {
                return {
                    pageCount: 4,
                    pageTexts: [
                        '',
                        'PASAPORT PASSPORT\nP<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001011F3001015<<<<<<<<<<<<<<00',
                        '',
                        'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027'
                    ]
                };
            }
            return '';
        },
        renderThumbnails: async (file, pageNumbers, { onThumbnail }) => {
            thumbnailRequests.push({ fileName: file.name, pageNumbers });
            for (const pageNumber of pageNumbers) {
                onThumbnail(pageNumber, `data:image/jpeg;base64,thumb-${pageNumber}`);
            }
            return new Map();
        },
        onAssign: async (code, files) => {
            assignedCalls.push({ code, files });
        }
    });

    await controller.addFiles([combinedFile, separateFile]);
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Combined PDF rendered as expandable "Birleşik PDF · 4 sayfa"
    const combinedItem = mount.querySelector('[data-combined-pdf="true"]');
    assert.ok(combinedItem);
    assert.equal(combinedItem.querySelector('.bulk-drop-combined-title').textContent, 'Birleşik PDF · 4 sayfa');

    // Thumbnails rendered lazily and bound to <img> elements
    assert.deepEqual(thumbnailRequests, [{ fileName: 'tum-evraklar.pdf', pageNumbers: [1, 2, 3, 4] }]);
    const thumbs = [...combinedItem.querySelectorAll('img.bulk-drop-page-thumb')];
    assert.equal(thumbs.length, 4);
    assert.equal(thumbs[0].getAttribute('src'), 'data:image/jpeg;base64,thumb-1');

    // Initial page selections: p1='', p2='passport', p3='passport' (forward-filled), p4='student_certificate'
    const pageSelects = [...combinedItem.querySelectorAll('[data-page-select]')];
    assert.deepEqual(pageSelects.map((s) => s.value), ['', 'passport', 'passport', 'student_certificate']);
    assert.equal(pageSelects[0].options[0].textContent, '— Bu sayfayı kullanma —');

    // Every page select and bulk-assign select has a bound <label>
    for (const select of mount.querySelectorAll('select')) {
        assert.ok(mount.querySelector(`label[for="${select.id}"]`), `label missing for ${select.id}`);
    }

    // Expand / collapse toggle works
    const toggleBtn = combinedItem.querySelector('[data-action="toggle-combined"]');
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
    toggleBtn.click();
    assert.equal(mount.querySelector('[data-action="toggle-combined"]').getAttribute('aria-expanded'), 'false');
    assert.equal(mount.querySelector('.bulk-drop-combined-body').hidden, true);
    mount.querySelector('[data-action="toggle-combined"]').click();
    assert.equal(mount.querySelector('.bulk-drop-combined-body').hidden, false);

    // Edit page 3 to unassigned ("— Bu sayfayı kullanma —"); the separate file cannot take a slot the combined PDF
    // already uses (owner decision 2026-12-09), so it goes to the fee slot instead (mixed drop)
    const p3Select = mount.querySelector('[data-page-select][data-page-number="3"]');
    p3Select.value = '';
    p3Select.dispatchEvent(new window.Event('change', { bubbles: true }));

    const separateSelect = mount.querySelector('[data-bulk-select]');
    assert.deepEqual([...separateSelect.options].map((option) => option.value), ['', 'residence_permit_fee', 'address_rental_contract']);
    separateSelect.value = 'residence_permit_fee';
    separateSelect.dispatchEvent(new window.Event('change', { bubbles: true }));

    // Confirm -> 1-page passport PDF (p2), 1-page student_certificate PDF (p4) and the fee file; p1 & p3 ignored
    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(assignedCalls.length, 3);
    assert.equal(assignedCalls[0].code, 'passport');
    assert.deepEqual(assignedCalls[0].files.map((f) => f.name), ['tum-evraklar-Pasaport-ve-Vize.pdf']);
    assert.equal(assignedCalls[2].code, 'residence_permit_fee');
    assert.deepEqual(assignedCalls[2].files.map((f) => f.name), ['makbuz.jpg']);
    const passportSplitPdf = await PDFDocument.load(await assignedCalls[0].files[0].arrayBuffer());
    assert.equal(passportSplitPdf.getPageCount(), 1);
    assert.deepEqual(passportSplitPdf.getPage(0).getSize(), { width: 220, height: 200 });

    assert.equal(assignedCalls[1].code, 'student_certificate');
    assert.deepEqual(assignedCalls[1].files.map((f) => f.name), ['tum-evraklar-Ogrenci-belgesi.pdf']);
    const certSplitPdf = await PDFDocument.load(await assignedCalls[1].files[0].arrayBuffer());
    assert.equal(certSplitPdf.getPageCount(), 1);
    assert.deepEqual(certSplitPdf.getPage(0).getSize(), { width: 440, height: 200 });

    // All assigned parts succeeded -> combined PDF & single item cleared even though p1 & p3 were unassigned
    assert.equal(mount.querySelectorAll('.bulk-drop-item').length, 0);
    controller.destroy();
});

test('"Tüm sayfaları tek kutuya ata" assigns all pages of a combined PDF at once', async (context) => {
    const { window, mount } = createDom(context);
    const combinedFile = await makeMultiPagePdfFile(window, 'tarama.pdf', [[100, 100], [100, 100], [100, 100]]);
    const assignedCalls = [];

    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async () => ({ pageCount: 3, pageTexts: ['', '', ''] }),
        onAssign: async (code, files) => assignedCalls.push({ code, count: files.length, name: files[0].name })
    });

    await controller.addFiles([combinedFile]);
    const assignAll = mount.querySelector('[data-assign-all-select]');
    assignAll.value = 'address_rental_contract';
    assignAll.dispatchEvent(new window.Event('change', { bubbles: true }));

    const pageSelects = [...mount.querySelectorAll('[data-page-select]')];
    assert.deepEqual(pageSelects.map((s) => s.value), [
        'address_rental_contract',
        'address_rental_contract',
        'address_rental_contract'
    ]);

    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.deepEqual(assignedCalls, [
        { code: 'address_rental_contract', count: 1, name: 'tarama-Kira-sozlesmesi.pdf' }
    ]);
    controller.destroy();
});

test('rejects oversized generated PDF for a slot with a clear error without calling onAssign for that slot', async (context) => {
    const { window, mount } = createDom(context);
    const assignedCodes = [];
    const combinedFile = await makeMultiPagePdfFile(window, 'karisik.pdf', [[200, 300], [200, 300]]);

    const controller = mountBulkDocumentDrop(mount, {
        requirements: [
            { code: 'passport', label: 'Pasaport ve Vize', maxByteSize: 100 }, // generated PDF > 100 bytes
            { code: 'student_certificate', label: 'Öğrenci belgesi', maxByteSize: 10 * 1024 * 1024 }
        ],
        locale: 'tr',
        readFileText: async () => ({
            pageCount: 2,
            pageTexts: [
                'PASAPORT PASSPORT\nP<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001011F3001015<<<<<<<<<<<<<<00',
                'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027'
            ]
        }),
        onAssign: async (code) => {
            assignedCodes.push(code);
        }
    });

    await controller.addFiles([combinedFile]);
    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Only student_certificate was uploaded; passport was rejected before onAssign
    assert.deepEqual(assignedCodes, ['student_certificate']);
    const alert = mount.querySelector('[role="alert"]');
    assert.equal(alert.hidden, false);
    assert.match(alert.textContent, /Pasaport ve Vize/);

    // Only the failed page (page 1) remains in the combined item
    const remainingPages = [...mount.querySelectorAll('[data-page-select]')].map((el) => Number(el.dataset.pageNumber));
    assert.deepEqual(remainingPages, [1]);
    controller.destroy();
});

test('keeps old single-item behaviour for single-page and same-kind multi-page PDFs and shows warning beyond 60 pages', async (context) => {
    const { window, mount } = createDom(context);
    const singlePage = makeFile(window, 'tek.pdf');
    const sameKindMulti = makeFile(window, 'ayni-tur.pdf');
    const over60Pages = makeFile(window, 'cok-sayfa.pdf');

    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => {
            if (file === singlePage) {
                return {
                    pageCount: 1,
                    pageTexts: ['YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027']
                };
            }
            if (file === sameKindMulti) {
                return {
                    pageCount: 2,
                    pageTexts: [
                        'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027',
                        'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027'
                    ]
                };
            }
            return {
                pageCount: 65,
                truncated: true,
                pageTexts: Array.from({ length: 60 }, () => '')
            };
        }
    });

    await controller.addFiles([singlePage, sameKindMulti, over60Pages]);

    // tek.pdf and ayni-tur.pdf collapse to normal single-file rows; both look like the student certificate, so the
    // later one waits unmatched (one slot per file, owner decision 2026-12-09)
    assert.equal(mount.querySelectorAll('[data-group="matched"] .bulk-drop-item').length, 1);
    assert.equal(mount.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);
    // cok-sayfa.pdf is combined and displays the 60-page analysis cap warning
    const combined = mount.querySelector('[data-combined-pdf="true"]');
    assert.ok(combined);
    assert.equal(combined.querySelectorAll('[data-page-select]').length, 60);
    const warning = combined.querySelector('.bulk-drop-combined-warning');
    assert.ok(warning);
    assert.match(warning.textContent, /65.*60/);
    controller.destroy();
});

test('all 5 locales provide combined PDF messages', () => {
    const requiredKeys = [
        'combinedPdfTitle',
        'assignAllPagesLabel',
        'skipPageOption',
        'pdfPageLimitWarning',
        'splitFileTooLarge',
        'expandPagesAction',
        'collapsePagesAction'
    ];
    for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
        for (const key of requiredKeys) {
            assert.equal(typeof BULK_DOCUMENT_DROP_MESSAGES[locale][key], 'string');
            assert.ok(BULK_DOCUMENT_DROP_MESSAGES[locale][key].length > 0, `missing ${locale}.${key}`);
        }
    }
});

test('confirm uploads several slots at the same time instead of one by one', async (context) => {
    const { window, mount } = createDom(context);
    let running = 0;
    let maxRunning = 0;
    const textsByName = new Map([
        ['pasaport.pdf', 'PASAPORT PASSPORT\nP<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001011F3001015<<<<<<<<<<<<<<00'],
        ['ogrenci.pdf', 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027'],
        ['harc.pdf', 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI 9207-İKM.TEZDEF.B dijital.gib.gov.tr']
    ]);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => textsByName.get(file.name) ?? '',
        onAssign: async () => {
            running += 1;
            maxRunning = Math.max(maxRunning, running);
            await new Promise((resolve) => setTimeout(resolve, 15));
            running -= 1;
        }
    });
    await controller.addFiles([...textsByName.keys()].map((name) => makeFile(window, name)));
    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(maxRunning, 3);
    assert.equal(mount.querySelectorAll('.bulk-drop-item').length, 0);
    controller.destroy();
});

test('the biometric photo slot stays available for a second photo, while other slots stay one per file', async (context) => {
    const { window, mount } = createDom(context);
    const assignedCalls = [];
    const controller = mountBulkDocumentDrop(mount, {
        requirements: [...SAMPLE_REQUIREMENTS, { code: 'photographs', label: 'Biyometrik fotoğraflar (2 adet)' }],
        locale: 'tr',
        readFileText: async () => '',
        onAssign: async (code, files) => assignedCalls.push([code, files.map((file) => file.name)])
    });
    await controller.addFiles([makeFile(window, 'foto-1.png', 'image/png'), makeFile(window, 'foto-2.png', 'image/png')]);
    for (const name of ['foto-1.png', 'foto-2.png']) {
        const select = [...mount.querySelectorAll('.bulk-drop-item')]
            .find((el) => el.querySelector('.bulk-drop-file-name').textContent === name)
            .querySelector('[data-bulk-select]');
        assert.ok([...select.options].some((option) => option.value === 'photographs'), name);
        select.value = 'photographs';
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
    }
    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(assignedCalls, [['photographs', ['foto-1.png', 'foto-2.png']]]);
    controller.destroy();
});
