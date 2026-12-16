import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import {
    buildSplitPdfFileName,
    groupDetectedPages,
    groupPagesByAssignedSlot,
    splitPdfBySlotAssignments
} from '../src/public/bulkPdfSplit.js';

async function makeNumberedPdfBytes(pageSizes) {
    const pdf = await PDFDocument.create();
    for (const [width, height] of pageSizes) {
        pdf.addPage([width, height]);
    }
    return pdf.save();
}

test('groupDetectedPages keeps single-page and same-kind multi-page PDFs collapsed', () => {
    const reqCodes = new Set(['passport', 'student_certificate', 'health_insurance']);

    const single = groupDetectedPages([{ kind: 'passport', confidence: 0.95 }], { requirementCodes: reqCodes });
    assert.equal(single.isCombined, false);
    assert.equal(single.singleSlot, 'passport');

    const singleUnreadable = groupDetectedPages([{ kind: null, confidence: 0 }], { requirementCodes: reqCodes });
    assert.equal(singleUnreadable.isCombined, false);
    assert.equal(singleUnreadable.singleSlot, null);

    const sameKindMulti = groupDetectedPages([
        { kind: 'student_certificate', confidence: 0.92 },
        { kind: 'student_certificate', confidence: 0.88 },
        { kind: 'student_certificate', confidence: 0.9 }
    ], { requirementCodes: reqCodes });
    assert.equal(sameKindMulti.isCombined, false);
    assert.equal(sameKindMulti.singleKind, 'student_certificate');
    assert.equal(sameKindMulti.singleSlot, 'student_certificate');

    // Passport + visa collapse when application only has the merged passport slot
    const passportAndVisaCollapsed = groupDetectedPages([
        { kind: 'passport', confidence: 0.96 },
        { kind: 'visa', confidence: 0.91 }
    ], { requirementCodes: reqCodes });
    assert.equal(passportAndVisaCollapsed.isCombined, false);
    assert.equal(passportAndVisaCollapsed.singleSlot, 'passport');

    // Passport + visa stay separate when visa has its own slot
    const reqWithVisa = new Set(['passport', 'visa', 'student_certificate']);
    const passportAndVisaSeparate = groupDetectedPages([
        { kind: 'passport', confidence: 0.96 },
        { kind: 'visa', confidence: 0.91 }
    ], { requirementCodes: reqWithVisa });
    assert.equal(passportAndVisaSeparate.isCombined, true);
    assert.deepEqual(passportAndVisaSeparate.pages.map((p) => p.assignedCode), ['passport', 'visa']);
});

test('groupDetectedPages leaves unreadable pages after a detection unassigned instead of carrying the previous slot forward', () => {
    const reqCodes = new Set(['passport', 'student_certificate', 'health_insurance']);
    const result = groupDetectedPages([
        { kind: null, confidence: 0 },                      // p1: unreadable -> ''
        { kind: 'passport', confidence: 0.45 },             // p2: low confidence -> ''
        { kind: 'passport', confidence: 0.95 },             // p3: confident -> passport
        { kind: null, confidence: 0 },                      // p4: unreadable -> '' (no forward-fill)
        { kind: null, confidence: 0 },                      // p5: unreadable -> '' (no forward-fill)
        { kind: 'dormitory_tax_certificate', confidence: 0.92 }, // p6: confident kind NOT in reqCodes -> ''
        { kind: null, confidence: 0 },                      // p7: unreadable -> ''
        { kind: 'health_insurance', confidence: 0.89 },     // p8: confident -> health_insurance
        { kind: null, confidence: 0 }                       // p9: unreadable -> '' (no forward-fill)
    ], { requirementCodes: reqCodes });

    assert.equal(result.isCombined, true);
    assert.deepEqual(
        result.pages.map((p) => ({
            pageNumber: p.pageNumber,
            assignedCode: p.assignedCode,
            defaultCode: p.defaultCode,
            isAutoFilled: p.isAutoFilled,
            isForwardFilled: p.isForwardFilled
        })),
        [
            { pageNumber: 1, assignedCode: '', defaultCode: '', isAutoFilled: false, isForwardFilled: false },
            { pageNumber: 2, assignedCode: '', defaultCode: '', isAutoFilled: false, isForwardFilled: false },
            { pageNumber: 3, assignedCode: 'passport', defaultCode: 'passport', isAutoFilled: true, isForwardFilled: false },
            { pageNumber: 4, assignedCode: '', defaultCode: '', isAutoFilled: false, isForwardFilled: false },
            { pageNumber: 5, assignedCode: '', defaultCode: '', isAutoFilled: false, isForwardFilled: false },
            { pageNumber: 6, assignedCode: '', defaultCode: '', isAutoFilled: false, isForwardFilled: false },
            { pageNumber: 7, assignedCode: '', defaultCode: '', isAutoFilled: false, isForwardFilled: false },
            { pageNumber: 8, assignedCode: 'health_insurance', defaultCode: 'health_insurance', isAutoFilled: true, isForwardFilled: false },
            { pageNumber: 9, assignedCode: '', defaultCode: '', isAutoFilled: false, isForwardFilled: false }
        ]
    );
});

test('groupDetectedPages shows one scanned document (readable first page, text-less rest) as a single file', () => {
    const result = groupDetectedPages([
        { kind: 'health_insurance', confidence: 0.9 },
        { kind: 'health_insurance', confidence: 0.85 },
        { kind: null, confidence: 0 },
        { kind: null, confidence: 0 }
    ], { requirementCodes: new Set(['health_insurance', 'student_certificate']) });

    assert.equal(result.isCombined, false);
    assert.equal(result.singleSlot, 'health_insurance');
    assert.equal(result.singleKind, 'health_insurance');
    assert.equal(result.singleConfidence, 0.85);
});

test('groupDetectedPages shows an all-unreadable multi-page PDF as one splittable file without a suggestion', () => {
    // 38 of 107 real documents were scanned single documents that used to appear as a "combined PDF" (2026-12-10).
    const result = groupDetectedPages([
        { kind: null, confidence: 0 },
        { kind: null, confidence: 0 },
        { kind: null, confidence: 0 }
    ], { requirementCodes: new Set(['passport']) });

    assert.equal(result.isCombined, false);
    assert.equal(result.singleSlot, null);
    assert.equal(result.splittable, true);
    assert.deepEqual(result.pages.map((p) => p.assignedCode), ['', '', '']);
});

test('groupDetectedPages keeps 5-page all-unreadable PDFs collapsed and splittable', () => {
    const result = groupDetectedPages(
        Array.from({ length: 5 }, () => ({ kind: null, confidence: 0 })),
        { requirementCodes: new Set(['passport']) }
    );
    assert.equal(result.isCombined, false);
    assert.equal(result.splittable, true);
    assert.equal(result.pages.length, 5);
});

test('groupDetectedPages opens 6+ page all-unreadable PDFs directly in split view', () => {
    for (const pageCount of [6, 8, 20]) {
        const result = groupDetectedPages(
            Array.from({ length: pageCount }, () => ({ kind: null, confidence: 0 })),
            { requirementCodes: new Set(['passport']) }
        );
        assert.equal(result.isCombined, true, `${pageCount} pages`);
        assert.equal(result.singleSlot, null);
        assert.equal(result.pages.length, pageCount);
        assert.ok(result.pages.every((p) => p.assignedCode === ''));
    }
});

test('groupDetectedPages gives every page to the only readable document, including text-less pages before it', () => {
    // A real 5-page form whose first page had no text lost that page on upload (2026-12-10).
    const result = groupDetectedPages([
        { kind: null, confidence: 0 },
        { kind: 'residence_application_form', confidence: 0.95 },
        { kind: 'residence_application_form', confidence: 0.9 },
        { kind: null, confidence: 0 }
    ], { requirementCodes: new Set(['residence_application_form', 'passport']) });

    assert.equal(result.isCombined, false);
    assert.equal(result.singleSlot, 'residence_application_form');
    assert.equal(result.splittable, true);
    assert.deepEqual(result.pages.map((p) => p.assignedCode), Array(4).fill('residence_application_form'));
});

test('groupDetectedPages still splits a PDF with two or more readable document kinds', () => {
    const result = groupDetectedPages([
        { kind: null, confidence: 0 },
        { kind: 'passport', confidence: 0.95 },
        { kind: 'student_certificate', confidence: 0.9 }
    ], { requirementCodes: new Set(['passport', 'student_certificate']) });

    assert.equal(result.isCombined, true);
    assert.deepEqual(result.pages.map((p) => p.assignedCode), ['', 'passport', 'student_certificate']);
});

function bundleOf(totalPages, readableIndex, kind) {
    return Array.from({ length: totalPages }, (_, i) => (
        i === readableIndex ? { kind, confidence: 0.9 } : { kind: null, confidence: 0 }
    ));
}

test('groupDetectedPages does not swallow a 12-page agency bundle into the one readable student certificate', () => {
    const result = groupDetectedPages(bundleOf(12, 3, 'student_certificate'), {
        requirementCodes: new Set(['student_certificate', 'passport'])
    });

    assert.equal(result.isCombined, true);
    assert.deepEqual(
        result.pages.map((p) => p.assignedCode),
        Array.from({ length: 12 }, (_, i) => (i === 3 ? 'student_certificate' : ''))
    );
});

test('groupDetectedPages keeps only the fee page assigned in a 4-page bundle with one residence_permit_fee page', () => {
    const result = groupDetectedPages(bundleOf(4, 1, 'residence_permit_fee'), {
        requirementCodes: new Set(['residence_permit_fee', 'passport'])
    });

    assert.equal(result.isCombined, true);
    assert.deepEqual(result.pages.map((p) => p.assignedCode), ['', 'residence_permit_fee', '', '']);
});

test('groupDetectedPages treats an 8-page PDF with one readable health_insurance page as a bundle', () => {
    const result = groupDetectedPages(bundleOf(8, 0, 'health_insurance'), {
        requirementCodes: new Set(['health_insurance', 'passport'])
    });

    assert.equal(result.isCombined, true);
    assert.deepEqual(
        result.pages.map((p) => p.assignedCode),
        ['health_insurance', '', '', '', '', '', '', '']
    );
});

test('groupDetectedPages still collapses a 2-page student certificate with one unreadable page', () => {
    const result = groupDetectedPages(bundleOf(2, 0, 'student_certificate'), {
        requirementCodes: new Set(['student_certificate', 'passport'])
    });

    assert.equal(result.isCombined, false);
    assert.equal(result.singleSlot, 'student_certificate');
    assert.deepEqual(result.pages.map((p) => p.assignedCode), ['student_certificate', 'student_certificate']);
});

test('groupDetectedPages still collapses a 5-page residence application form with one unreadable page', () => {
    const result = groupDetectedPages([
        { kind: null, confidence: 0 },
        ...Array.from({ length: 4 }, () => ({ kind: 'residence_application_form', confidence: 0.9 }))
    ], { requirementCodes: new Set(['residence_application_form', 'passport']) });

    assert.equal(result.isCombined, false);
    assert.equal(result.singleSlot, 'residence_application_form');
    assert.deepEqual(result.pages.map((p) => p.assignedCode), Array(5).fill('residence_application_form'));
});

test('groupPagesByAssignedSlot ignores unassigned pages and keeps ascending page order', () => {
    const groups = groupPagesByAssignedSlot([
        { pageNumber: 4, assignedCode: 'passport' },
        { pageNumber: 2, assignedCode: '' },
        { pageNumber: 1, assignedCode: 'passport' },
        { pageNumber: 3, assignedCode: 'student_certificate' }
    ]);
    assert.deepEqual(groups, [
        { code: 'passport', pageNumbers: [1, 4] },
        { code: 'student_certificate', pageNumbers: [3] }
    ]);
});

test('buildSplitPdfFileName builds clean "<originalName>-<slotLabel>.pdf" names', () => {
    assert.equal(
        buildSplitPdfFileName('tum-evraklar.PDF', 'Pasaport ve Vize'),
        'tum-evraklar-Pasaport-ve-Vize.pdf'
    );
    assert.equal(
        buildSplitPdfFileName('a/b:c?.pdf', 'Öğrenci belgesi'),
        // Turkish letters are folded: the upload API would otherwise turn them into "_".
        'a-b-c-Ogrenci-belgesi.pdf'
    );
    assert.equal(buildSplitPdfFileName('çşğüöı.pdf', 'İkamet izni harç belgesi'), 'csguoi-Ikamet-izni-harc-belgesi.pdf');
});

test('splitPdfBySlotAssignments produces valid PDFs with exact page counts and original order via pdf-lib', async () => {
    const sourceBytes = await makeNumberedPdfBytes([
        [100, 200], // page 1
        [200, 300], // page 2
        [300, 400], // page 3 (unassigned / ignored)
        [400, 500]  // page 4
    ]);

    const outputs = await splitPdfBySlotAssignments(
        sourceBytes,
        [
            { code: 'passport', pageNumbers: [4, 1], label: 'Pasaport ve Vize' },
            { code: 'student_certificate', pageNumbers: [2], label: 'Öğrenci belgesi' }
        ],
        { originalName: 'birlesik-dosya.pdf' }
    );

    assert.equal(outputs.length, 2);

    assert.equal(outputs[0].code, 'passport');
    assert.equal(outputs[0].file.name, 'birlesik-dosya-Pasaport-ve-Vize.pdf');
    assert.equal(outputs[0].file.type, 'application/pdf');
    assert.deepEqual(outputs[0].pageNumbers, [1, 4]);
    const passportPdf = await PDFDocument.load(await outputs[0].file.arrayBuffer());
    assert.equal(passportPdf.getPageCount(), 2);
    assert.deepEqual(passportPdf.getPage(0).getSize(), { width: 100, height: 200 });
    assert.deepEqual(passportPdf.getPage(1).getSize(), { width: 400, height: 500 });

    assert.equal(outputs[1].code, 'student_certificate');
    assert.equal(outputs[1].file.name, 'birlesik-dosya-Ogrenci-belgesi.pdf');
    assert.deepEqual(outputs[1].pageNumbers, [2]);
    const studentPdf = await PDFDocument.load(await outputs[1].file.arrayBuffer());
    assert.equal(studentPdf.getPageCount(), 1);
    assert.deepEqual(studentPdf.getPage(0).getSize(), { width: 200, height: 300 });
});
