import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { mountBulkDocumentDrop } from '../src/public/bulkDocumentDrop.js';
import { BULK_DOCUMENT_DROP_MESSAGES } from '../src/public/i18n/bulk-document-drop-messages.js';
import { waitFor } from './helpers/wait-for.js';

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

test('treats multi-page PDF with different or unreadable pages as a combined PDF with unassigned unreadable pages, lazy thumbnails, and splits on confirm', async (context) => {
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

    // Thumbnails rendered lazily and bound to <img> elements: one for the single file, one per combined page
    assert.deepEqual(thumbnailRequests, [
        { fileName: 'makbuz.jpg', pageNumbers: [1] },
        { fileName: 'tum-evraklar.pdf', pageNumbers: [1, 2, 3, 4] }
    ]);
    const thumbs = [...combinedItem.querySelectorAll('img.bulk-drop-page-thumb')];
    assert.equal(thumbs.length, 4);
    assert.equal(thumbs[0].getAttribute('src'), 'data:image/jpeg;base64,thumb-1');

    // Initial page selections: p1='', p2='passport', p3='' (unreadable pages are no longer carried over), p4='student_certificate'
    const pageSelects = [...combinedItem.querySelectorAll('[data-page-select]')];
    assert.deepEqual(pageSelects.map((s) => s.value), ['', 'passport', '', 'student_certificate']);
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

    // Uploaded pages and the single file are cleared, but the combined PDF stays open with unassigned p1 & p3
    assert.equal(mount.querySelectorAll('[data-bulk-select]').length, 0);
    const remainingCombined = mount.querySelector('[data-combined-pdf="true"]');
    assert.ok(remainingCombined);
    assert.deepEqual(
        [...remainingCombined.querySelectorAll('[data-page-select]')].map((s) => s.dataset.pageNumber),
        ['1', '3']
    );

    // Second partial transfer from the remaining pages, without re-adding the PDF
    const p1Select = mount.querySelector('[data-page-select][data-page-number="1"]');
    p1Select.value = 'address_rental_contract';
    p1Select.dispatchEvent(new window.Event('change', { bubbles: true }));
    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(assignedCalls.length, 4);
    assert.equal(assignedCalls[3].code, 'address_rental_contract');
    assert.deepEqual(
        [...mount.querySelectorAll('[data-page-select]')].map((s) => s.dataset.pageNumber),
        ['3']
    );

    // Final page uploaded -> combined PDF disappears
    const lastSelect = mount.querySelector('[data-page-select][data-page-number="3"]');
    lastSelect.value = 'passport';
    lastSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    mount.querySelector('[data-action="confirm-assignments"]').click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(assignedCalls.length, 5);
    assert.equal(mount.querySelectorAll('.bulk-drop-item').length, 0);
    assert.equal(mount.querySelector('[data-combined-pdf="true"]'), null);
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
    // A text-less multi-page PDF is shown as one file; the student opens the page view with the split button.
    assert.equal(mount.querySelector('[data-combined-pdf="true"]'), null);
    const splitButton = mount.querySelector('[data-action="split-pages"]');
    assert.equal(splitButton.textContent, 'Sayfaları ayrı kutulara böl (3 sayfa)');
    splitButton.click();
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

    // tek.pdf matches its slot; ayni-tur.pdf waits unmatched because the slot is taken (one slot per file, owner
    // decision 2026-12-09). The text-less 65-page cok-sayfa.pdf is a long scanned bundle (6+ pages), so it opens
    // immediately as a combined PDF with the 60 analysed pages, the 60-page cap warning and the scanned-PDF hint,
    // without a manual split-pages click.
    assert.equal(mount.querySelectorAll('[data-group="matched"] .bulk-drop-item').length, 1);
    assert.equal(mount.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);
    const combined = mount.querySelector('[data-combined-pdf="true"]');
    assert.ok(combined);
    assert.equal(combined.querySelectorAll('[data-page-select]').length, 60);
    const warning = combined.querySelector('.bulk-drop-combined-warning');
    assert.ok(warning);
    assert.match(warning.textContent, /65.*60/);
    assert.ok(combined.querySelector('[data-scanned-pdf-hint="true"]'));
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
        'splitPagesAction',
        'twoWaysTitle',
        'twoWaysAllAtOnceLabel',
        'twoWaysAllAtOnceText',
        'twoWaysOneByOneLabel',
        'twoWaysOneByOneText',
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

test('photo slot holds at most 2 dropped images, hides from PDFs once held, hides from a 3rd image once full, and allows one combined PDF when empty', async (context) => {
    const { window, mount } = createDom(context);
    const requirements = [...SAMPLE_REQUIREMENTS, { code: 'photographs', label: 'Biyometrik fotoğraflar (2 adet)' }];
    const textsByName = new Map([
        ['ogrenci.pdf', 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027']
    ]);
    const controller = mountBulkDocumentDrop(mount, {
        requirements,
        locale: 'tr',
        readFileText: async (file) => textsByName.get(file.name) ?? ''
    });

    await controller.addFiles([
        makeFile(window, 'foto-1.jpg', 'image/jpeg'),
        makeFile(window, 'foto-2.webp', 'image/webp'),
        makeFile(window, 'foto-3.png', 'image/png'),
        makeFile(window, 'ogrenci.pdf', 'application/pdf'),
        makeFile(window, 'kira.pdf', 'application/pdf')
    ]);

    const getRow = (name) => [...mount.querySelectorAll('.bulk-drop-item')]
        .find((el) => el.querySelector('.bulk-drop-file-name')?.textContent === name);
    const hasPhotoOption = (name) => [...getRow(name).querySelector('[data-bulk-select]').options]
        .some((option) => option.value === 'photographs');

    const choosePhotoSlot = (name) => {
        const select = getRow(name).querySelector('[data-bulk-select]');
        select.value = 'photographs';
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
    };

    // Images are not suggested for photographs; the student puts the first two there
    assert.equal(getRow('foto-1.jpg').querySelector('[data-bulk-select]').value, '');
    choosePhotoSlot('foto-1.jpg');
    choosePhotoSlot('foto-2.webp');

    // First 2 images hold photographs; 3rd image and both PDFs do not see photographs in their lists
    assert.equal(getRow('foto-1.jpg').querySelector('[data-bulk-select]').value, 'photographs');
    assert.equal(getRow('foto-2.webp').querySelector('[data-bulk-select]').value, 'photographs');
    assert.equal(getRow('foto-3.png').querySelector('[data-bulk-select]').value, '');
    assert.equal(getRow('ogrenci.pdf').querySelector('[data-bulk-select]').value, 'student_certificate');
    assert.equal(getRow('kira.pdf').querySelector('[data-bulk-select]').value, '');
    assert.equal(hasPhotoOption('foto-3.png'), false);
    assert.equal(hasPhotoOption('ogrenci.pdf'), false);
    assert.equal(hasPhotoOption('kira.pdf'), false);

    // Removing one photo re-opens photographs for the 3rd image, but still hides it from PDFs
    getRow('foto-2.webp').querySelector('[data-action="remove-file"]').click();
    assert.equal(hasPhotoOption('foto-3.png'), true);
    assert.equal(hasPhotoOption('ogrenci.pdf'), false);
    assert.equal(hasPhotoOption('kira.pdf'), false);

    // Removing the last photo makes photographs available to a PDF (normal one-per-file rule)
    getRow('foto-1.jpg').querySelector('[data-action="remove-file"]').click();
    assert.equal(hasPhotoOption('kira.pdf'), true);
    const kiraSelect = getRow('kira.pdf').querySelector('[data-bulk-select]');
    kiraSelect.value = 'photographs';
    kiraSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(hasPhotoOption('foto-3.png'), false);
    assert.equal(hasPhotoOption('ogrenci.pdf'), false);
    controller.destroy();

    // Combined PDF: pages of one combined PDF may share photographs when no other file holds it
    const combinedFile = await makeMultiPagePdfFile(window, 'karisik.pdf', [[200, 200], [200, 200]]);
    const combinedController = mountBulkDocumentDrop(mount, {
        requirements,
        locale: 'tr',
        readFileText: async (file) => (file === combinedFile
            ? {
                pageCount: 2,
                pageTexts: [
                    '',
                    'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027'
                ]
            }
            : '')
    });
    await combinedController.addFiles([combinedFile, makeFile(window, 'bio.jpg', 'image/jpeg')]);

    // Only one document kind is readable, so the PDF shows as one file; the student splits it into pages.
    mount.querySelector('[data-action="split-pages"]').click();
    const bioSelect = mount.querySelector('[data-group="unmatched"] [data-bulk-select]');
    bioSelect.value = 'photographs';
    bioSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    // While bio.jpg holds photographs, the split pages are not offered the photo slot
    const p1Select = mount.querySelector('[data-page-select][data-page-number="1"]');
    assert.equal(p1Select.value, 'student_certificate');
    assert.equal([...p1Select.options].some((option) => option.value === 'photographs'), false);

    // After removing bio.jpg, both pages of the combined PDF may use photographs
    mount.querySelector('[data-group="matched"] [data-action="remove-file"]').click();
    const p1AfterRemove = mount.querySelector('[data-page-select][data-page-number="1"]');
    assert.equal([...p1AfterRemove.options].some((option) => option.value === 'photographs'), true);
    p1AfterRemove.value = 'photographs';
    p1AfterRemove.dispatchEvent(new window.Event('change', { bubbles: true }));
    const p2AfterAssign = mount.querySelector('[data-page-select][data-page-number="2"]');
    assert.equal([...p2AfterAssign.options].some((option) => option.value === 'photographs'), true);
    combinedController.destroy();
});

test('unrecognised images wait for the student to choose, are not uploaded before that, and both may go to photographs by hand', async (context) => {
    const { window, mount } = createDom(context);
    const assignedCalls = [];
    const textsByName = new Map([
        ['pasaport-foto.jpg', 'PASAPORT PASSPORT\nP<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001011F3001015<<<<<<<<<<<<<<00']
    ]);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: [...SAMPLE_REQUIREMENTS, { code: 'photographs', label: 'Biyometrik fotoğraflar (2 adet)' }],
        locale: 'tr',
        readFileText: async (file) => textsByName.get(file.name) ?? '',
        onAssign: async (code, files) => assignedCalls.push([code, files.map((file) => file.name)])
    });
    const getSelect = (name) => [...mount.querySelectorAll('.bulk-drop-item')]
        .find((el) => el.querySelector('.bulk-drop-file-name').textContent === name)
        ?.querySelector('[data-bulk-select]');
    const choose = (name, code) => {
        const select = getSelect(name);
        select.value = code;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    const confirmButton = mount.querySelector('[data-action="confirm-assignments"]');

    await controller.addFiles([makeFile(window, 'IMG_4821.jpg', 'image/jpeg'), makeFile(window, 'IMG_4822.jpg', 'image/jpeg')]);

    const firstGroup = mount.querySelector('.bulk-drop-group');
    assert.equal(firstGroup.dataset.group, 'unmatched');
    assert.ok(firstGroup.querySelector('.bulk-drop-group-warning'));
    assert.equal(firstGroup.querySelectorAll('.bulk-drop-item').length, 2);
    assert.equal(mount.querySelector('.bulk-drop-badge'), null);
    assert.deepEqual([getSelect('IMG_4821.jpg').value, getSelect('IMG_4822.jpg').value], ['', '']);
    assert.equal(confirmButton.disabled, true, 'nothing can be uploaded before a type is chosen');
    assert.deepEqual(controller.getItems().map((item) => item.suggestedCode), [null, null]);

    // A recognised image is still suggested, and uploading it leaves the unrecognised ones in the list.
    await controller.addFiles([makeFile(window, 'pasaport-foto.jpg', 'image/jpeg')]);
    assert.equal(getSelect('pasaport-foto.jpg').value, 'passport');
    confirmButton.click();
    await waitFor('the passport upload to finish', () => !getSelect('pasaport-foto.jpg'));
    assert.deepEqual(assignedCalls, [['passport', ['pasaport-foto.jpg']]]);
    assert.ok(getSelect('IMG_4821.jpg') && getSelect('IMG_4822.jpg'));

    choose('IMG_4821.jpg', 'photographs');
    choose('IMG_4822.jpg', 'photographs');
    // Adding another file later keeps both choices.
    await controller.addFiles([makeFile(window, 'IMG_4823.jpg', 'image/jpeg')]);
    assert.deepEqual(
        ['IMG_4821.jpg', 'IMG_4822.jpg', 'IMG_4823.jpg'].map((name) => getSelect(name).value),
        ['photographs', 'photographs', '']
    );
    confirmButton.click();
    await waitFor('the photo upload to finish', () => !getSelect('IMG_4822.jpg'));
    assert.deepEqual(assignedCalls[1], ['photographs', ['IMG_4821.jpg', 'IMG_4822.jpg']]);
    assert.equal(assignedCalls.length, 2);
    controller.destroy();
});

test('shows both ways to upload above the drop area, without "eskisi gibi" (owner-approved wording 2026-12-10)', async (context) => {
    const { mount } = createDom(context);
    const controller = mountBulkDocumentDrop(mount, { requirements: SAMPLE_REQUIREMENTS, locale: 'tr' });
    const box = mount.querySelector('[data-bulk-two-ways]');
    assert.ok(box);
    assert.equal(box.nextElementSibling, mount.querySelector('[data-drop-zone]'));
    assert.equal(box.querySelector('.bulk-drop-two-ways-title').textContent, 'Belgelerinizi iki şekilde yükleyebilirsiniz');
    const items = [...box.querySelectorAll('li')].map((li) => li.textContent);
    assert.match(items[0], /^Hepsini birden: Bütün belgelerinizi aşağıdaki alana bırakın\./);
    assert.match(items[1], /^Tek tek: Dilerseniz her belgeyi kendi kutusundaki "Belge seç ve yükle" düğmesiyle yükleyin\.$/);
    assert.doesNotMatch(box.textContent, /eskisi gibi/);
    controller.destroy();
});

test('warns when a PDF could not be read (readFailed or a thrown reader error) and keeps it as an unmatched item', async (context) => {
    const { window, mount } = createDom(context);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => {
            if (file.name === 'bozuk.pdf') return { text: '', readFailed: true };
            if (file.name === 'kirik.pdf') throw new Error('pdf.js failed');
            return { text: '' };
        }
    });

    await controller.addFiles([
        makeFile(window, 'bozuk.pdf'),
        makeFile(window, 'kirik.pdf'),
        makeFile(window, 'bos.pdf')
    ]);

    const error = mount.querySelector('.bulk-drop-error');
    assert.equal(error.hidden, false);
    assert.match(error.textContent, /bozuk\.pdf okunamadı, bu yüzden belgeler otomatik ayrılamadı\./);
    assert.match(error.textContent, /kirik\.pdf okunamadı, bu yüzden belgeler otomatik ayrılamadı\./);
    // A PDF that simply has no text is not reported as a read failure.
    assert.doesNotMatch(error.textContent, /bos\.pdf okunamadı/);
    assert.equal((error.textContent.match(/okunamadı/g) || []).length, 2);

    // The failed PDFs stay ordinary unmatched items so the student can still pick a document.
    const unmatchedNames = [...mount.querySelectorAll('[data-group="unmatched"] .bulk-drop-file-name')]
        .map((el) => el.textContent);
    assert.deepEqual(unmatchedNames, ['bozuk.pdf', 'kirik.pdf', 'bos.pdf']);
    assert.ok([...mount.querySelectorAll('[data-bulk-select]')].every((select) => select.value === ''));
    controller.destroy();
});

test('shows a non-blocking scanned-PDF hint only on unmatched PDFs that are readable but textless', async (context) => {
    const { window, mount } = createDom(context);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => (file.name === 'bozuk.pdf' ? { text: '', readFailed: true } : { text: '' })
    });

    await controller.addFiles([makeFile(window, 'taranmis.pdf'), makeFile(window, 'bozuk.pdf')]);

    const rows = [...mount.querySelectorAll('[data-group="unmatched"] li')];
    const hintFor = (name) => rows
        .find((li) => li.querySelector('.bulk-drop-file-name')?.textContent === name)
        ?.querySelector('[data-scanned-pdf-hint]');
    assert.match(hintFor('taranmis.pdf').textContent, /Metin okunamadı \(taranmış PDF\) — belge kutusunu elle seçin/);
    assert.equal(hintFor('bozuk.pdf'), null, 'readFailed PDFs keep the existing warning instead of the hint');
    controller.destroy();
});

test('multi-page textless PDF shows the split hint with the split-pages button, and the hint goes away once a box is chosen', async (context) => {
    const { window, mount } = createDom(context);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS,
        locale: 'tr',
        readFileText: async () => ({ pageCount: 3, pageTexts: ['', '', ''] })
    });

    await controller.addFiles([makeFile(window, 'taranmis-cok.pdf')]);

    const row = mount.querySelector('[data-group="unmatched"] .bulk-drop-item');
    const hint = row.querySelector('[data-scanned-pdf-hint]');
    assert.equal(hint.textContent, BULK_DOCUMENT_DROP_MESSAGES.tr.scannedMultiPagePdfHint);
    assert.match(hint.textContent, /Sayfaları ayrı kutulara böl/);
    assert.ok(row.querySelector('[data-action="split-pages"]'));

    const select = row.querySelector('[data-bulk-select]');
    select.value = 'passport';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(mount.querySelector('[data-scanned-pdf-hint]'), null);
    controller.destroy();
});

const CERTIFICATE_TEXT = 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027';
const listOffered = (select) => [...select.options].map(({ value }) => value).filter(Boolean);

test('an uploaded slot is neither offered nor suggested, says so, and comes back when it opens again', async (context) => {
    const { window, mount } = createDom(context);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS, locale: 'tr', closedCodes: ['student_certificate'],
        readFileText: async (file) => (file.name === 'ogrenci.pdf' ? CERTIFICATE_TEXT : '')
    });
    await controller.addFiles([makeFile(window, 'ogrenci.pdf'), makeFile(window, 'baska.pdf')]);
    const select = (index) => mount.querySelectorAll('[data-bulk-select]')[index];
    const note = () => mount.querySelector('[data-already-uploaded]');
    assert.equal(select(0).value, '');
    assert.ok(!listOffered(select(0)).includes('student_certificate') && !listOffered(select(1)).includes('student_certificate'));
    assert.equal(note().textContent, 'Bu belge zaten yüklendi: Öğrenci belgesi. Değiştirmek için kendi kutusunu kullanın.');
    assert.equal(select(0).getAttribute('aria-describedby'), note().id);

    select(1).value = 'passport';
    select(1).dispatchEvent(new window.Event('change', { bubbles: true }));
    mount.querySelector('[data-bulk-select]').focus();
    controller.setClosedCodes(['student_certificate', 'residence_permit_fee']);
    assert.equal(controller.getItems().find(({ file }) => file.name === 'baska.pdf').assignedCode, 'passport', 'other choices stay');
    assert.ok(window.document.activeElement.matches('[data-bulk-select]'), 'the cursor stays in the list');
    assert.ok(!listOffered(select(0)).includes('residence_permit_fee'));

    controller.setClosedCodes([]);
    assert.equal(controller.getItems()[0].assignedCode, 'student_certificate', 'after a delete the suggestion is back');
    assert.equal(note(), null);
    controller.setClosedCodes(['passport']);
    assert.equal(controller.getItems()[1].assignedCode, '', 'uploaded in its own box meanwhile');
    controller.setClosedCodes([]);
    assert.equal(controller.getItems()[1].assignedCode, 'passport');
});

test('pages of a combined PDF follow the same rule, also for "all pages"', async (context) => {
    const { window, mount } = createDom(context);
    const controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS, locale: 'tr', closedCodes: ['student_certificate'],
        readFileText: async () => ({ text: '', pageTexts: [CERTIFICATE_TEXT, 'KİRA SÖZLEŞMESİ Kiraya veren Kiracı Kiralanan taşınmaz kira bedeli', ''], pageCount: 3 })
    });
    await controller.addFiles([await makeMultiPagePdfFile(window, 'hepsi.pdf', [[300, 400], [300, 400], [300, 400]])]);
    if (!mount.querySelector('[data-page-select]')) mount.querySelector('[data-action="split-pages"]').click();
    for (const select of mount.querySelectorAll('[data-page-select], [data-assign-all-select]')) {
        assert.ok(!listOffered(select).includes('student_certificate'));
    }
    assert.equal(controller.getItems()[0].pages[0].assignedCode, '');
    assert.equal(mount.querySelectorAll('[data-already-uploaded]').length, 1);
});

test('while files are being sent their slot may close, and a failed one keeps its choice', async (context) => {
    const { window, mount } = createDom(context);
    let controller = null;
    controller = mountBulkDocumentDrop(mount, {
        requirements: SAMPLE_REQUIREMENTS, locale: 'tr', readFileText: async () => '',
        onAssign: async (code, files) => {
            controller.setClosedCodes(['passport', 'residence_permit_fee']);
            await Promise.resolve();
            if (code === 'passport') return { uploadedFiles: files, failedFiles: [] };
            controller.setClosedCodes(['passport']);
            return { uploadedFiles: [], failedFiles: files };
        }
    });
    await controller.addFiles([makeFile(window, 'a.pdf'), makeFile(window, 'b.pdf'), makeFile(window, 'c.pdf')]);
    for (const [index, code] of [[0, 'passport'], [1, 'residence_permit_fee']]) {
        const { id } = controller.getItems()[index];
        const select = mount.querySelector(`[data-bulk-select][data-file-id="${id}"]`);
        select.value = code;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
    }
    mount.querySelector('[data-action="confirm-assignments"]').click();
    await waitFor('the result', () => !mount.querySelector('.bulk-drop-error').hidden);
    assert.deepEqual(controller.getItems().map(({ file, assignedCode }) => [file.name, assignedCode]), [['b.pdf', 'residence_permit_fee'], ['c.pdf', '']]);
    const [first] = mount.querySelectorAll('[data-bulk-select]');
    assert.ok(!listOffered(first).includes('passport'));
});
