import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    addObservations,
    createMeasurementReport,
    formatMeasurementCsv,
    runDocumentKindMeasurement,
    summarizeMeasurement,
    totalsOf
} from '../src/staff/documentKindMeasurement.js';

test('observations are counted as no text, unknown, correct or wrong per slot code', () => {
    const report = addObservations(createMeasurementReport(), [
        { code: 'student_certificate', hasText: true, detectedKind: 'student_certificate' },
        { code: 'student_certificate', hasText: true, detectedKind: 'residence_permit_fee' },
        { code: 'student_certificate', hasText: true, detectedKind: null },
        { code: 'student_certificate', hasText: false, detectedKind: null },
        // A visa page in the passport slot is expected, not a wrong-slot detection.
        { code: 'passport', hasText: true, detectedKind: 'visa' }
    ]);
    assert.deepEqual(report.byCode.student_certificate, {
        total: 4, noText: 1, correct: 1, wrong: 1, unknown: 1, wrongAs: { residence_permit_fee: 1 }
    });
    assert.equal(report.byCode.passport.correct, 1);
    assert.equal(report.applications, 1);
    assert.equal(report.documents, 5);
});

test('summary reports accuracy over confident answers and coverage over readable documents', () => {
    const report = addObservations(createMeasurementReport(), [
        { code: 'health_insurance', hasText: true, detectedKind: 'health_insurance' },
        { code: 'health_insurance', hasText: true, detectedKind: 'health_insurance' },
        { code: 'health_insurance', hasText: true, detectedKind: 'address_dask' },
        { code: 'health_insurance', hasText: true, detectedKind: null },
        { code: 'health_insurance', hasText: false, detectedKind: null }
    ]);
    const [row] = summarizeMeasurement(report);
    assert.equal(row.accuracy, 66.7);
    assert.equal(row.coverage, 75);
    assert.equal(row.topConfusion.code, 'address_dask');
    const totals = totalsOf(report);
    assert.equal(totals.total, 5);
    assert.equal(totals.accuracy, 66.7);
});

test('CSV contains only counts and document-type names, with a BOM and totals row', () => {
    const report = addObservations(createMeasurementReport(), [
        { code: 'passport', hasText: true, detectedKind: 'passport' }
    ]);
    const csv = formatMeasurementCsv(report);
    assert.ok(csv.startsWith('﻿Evrak türü;Kod;Toplam'));
    assert.match(csv, /\npassport|;passport;1;0;1;0;0;100;100;;/);
    assert.match(csv, /\nTOPLAM;;1;0;1;0;0;100;100;;\n$/);
});

test('measurement walks every page, counts unreadable applications as skipped and honours stop', async () => {
    const pages = {
        1: Array.from({ length: 50 }, (_, index) => ({ id: `a${index}` })),
        2: [{ id: 'b0' }, { id: 'bad' }]
    };
    const queried = [];
    const api = {
        async queryApplications(query) {
            queried.push(query);
            return { items: pages[query.page] || [], pagination: { total_items: 52 } };
        },
        async getApplication(id) {
            if (id === 'bad') throw new Error('unreadable');
            return { application: { id }, documents: [] };
        }
    };
    const progress = [];
    const { report, stopped } = await runDocumentKindMeasurement({
        api,
        pdfjsLib: {},
        collect: async () => [{ code: 'passport', hasText: true, detectedKind: 'passport' }],
        onProgress: (_, next) => progress.push(next)
    });
    assert.equal(stopped, false);
    assert.deepEqual(queried.map((query) => [query.status, query.page, query.page_size]), [['all', 1, 50], ['all', 2, 50]]);
    assert.equal(report.applications, 51);
    assert.equal(report.skippedApplications, 1);
    assert.equal(progress.at(-1).done, 52);
    assert.equal(progress.at(-1).total, 52);

    let calls = 0;
    const stoppedRun = await runDocumentKindMeasurement({
        api,
        pdfjsLib: {},
        collect: async () => [],
        shouldStop: () => calls++ > 3
    });
    assert.equal(stoppedRun.stopped, true);
    assert.ok(stoppedRun.report.applications < 50);
});
