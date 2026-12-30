/**
 * Writes made-up residence forms for trying the form reader by hand. macOS only for the photos (sips) and the
 * password-protected PDF (PDFKit); elsewhere those files are skipped with a message.
 *
 * Usage: node scripts/create-sample-residence-forms.mjs [outputDir]
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
    createScannedPdf, createSyntheticOtherPdf, createSyntheticResidenceForm, mergePdfs, SYNTHETIC_APPLICATION_TYPES, SYNTHETIC_FINGERPRINT_CODE
} from '../test/helpers/syntheticResidenceForm.js';

const run = promisify(execFile);
const PHOTO_WIDTH_PX = 1600;
const PAGE_WIDTH_PT = 595;
// Made up for these samples only; the file holds no real data.
const SAMPLE_PDF_PASSWORD = 'ornek';
const ENCRYPT_SCRIPT = `
ObjC.import('PDFKit');
function run([source, target, password]) {
    const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(source));
    const options = $.NSMutableDictionary.alloc.init;
    options.setObjectForKey($(password), $.PDFDocumentUserPasswordOption);
    options.setObjectForKey($(password), $.PDFDocumentOwnerPasswordOption);
    if (!doc.writeToFileWithOptions($(target), options)) throw new Error('PDF not written');
}`;

function formatDate(daysAgo, separator = '.') {
    const date = new Date(Date.now() - daysAgo * 86_400_000);
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(date);
    const read = (type) => parts.find((part) => part.type === type).value;
    return [read('day'), read('month'), read('year')].join(separator);
}

function createValues(daysAgo = 3, extra = {}) {
    return {
        registrationDate: formatDate(daysAgo),
        requestedStart: formatDate(daysAgo - 1, ' / '),
        movingDate: formatDate(daysAgo + 1),
        ...extra
    };
}

/** The sheet itself is enlarged because sips draws a PDF page at 72 dpi. */
async function createPagePhoto(workDir, page, options = {}) {
    const source = join(workDir, 'sayfa.pdf');
    const target = join(workDir, 'sayfa.jpg');
    await writeFile(source, await createSyntheticResidenceForm({ values: createValues(), pages: [page], scale: PHOTO_WIDTH_PX / PAGE_WIDTH_PT, ...options }));
    await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85', source, '--out', target]);
    return readFile(target);
}

async function createSamples(workDir) {
    const form = (options = {}) => createSyntheticResidenceForm({ values: createValues(), ...options });
    const complete = await form();
    const samples = {
        '01-dort-sayfa-kodlu.pdf': complete,
        '02-dort-sayfa-kodsuz.pdf': await form({ printedCode: false }),
        '03-yalniz-1-ve-2-sayfa.pdf': await form({ pages: [1, 2] }),
        '04-yalniz-3-ve-4-sayfa.pdf': await form({ pages: [3, 4] }),
        '05-karisik-ve-tekrarli-sayfalar.pdf': await form({ pages: [3, 1, 2, 4, 4] }),
        '06-birlesik-pasaport-form-ogrenci-belgesi.pdf': await mergePdfs([
            await createSyntheticOtherPdf('passport'), complete, await createSyntheticOtherPdf('student-certificate')
        ]),
        '07-yanlis-belge-pasaport.pdf': await createSyntheticOtherPdf('passport'),
        '09-bozuk.pdf': complete.slice(0, 300),
        '11-uzatma-turunde-form.pdf': await form({ values: createValues(3, { applicationType: SYNTHETIC_APPLICATION_TYPES.renewal }) }),
        '12-eksik-alanli-form.pdf': await form({ values: createValues(3, { passportNumber: '', turkeyPhone1: '', turkeyEmail: '', nationality: '' }) }),
        '13-otuz-gunden-eski-form.pdf': await form({ values: createValues(45) }),
        '14-cift-isimli-turkce-harfli-form.pdf': await form({
            values: createValues(3, { firstName: 'AYŞE GÜLİZAR', surname: 'ÇAĞLAYAN IŞIKÖĞRETMEN', nationality: 'Kırgızistan' })
        }),
        '15-gecis-turunde-form.pdf': await form({ values: createValues(3, { applicationType: SYNTHETIC_APPLICATION_TYPES.transition }) })
    };
    const skipped = [];
    try {
        const photos = [];
        for (const page of [1, 2, 3, 4]) photos.push(await createPagePhoto(workDir, page, { printedCode: false }));
        photos.forEach((photo, index) => { samples[`sayfa-${index + 1}.jpg`] = photo; });
        samples['kodlu-1-sayfa.jpg'] = await createPagePhoto(workDir, 1, { printedCode: false, handwrittenCode: SYNTHETIC_FINGERPRINT_CODE });
        samples['08-taranmis.pdf'] = await createScannedPdf(4, photos);
    } catch (error) {
        skipped.push(`fotoğraflar ve taranmış PDF (sips çalışmadı: ${error.code || error.name})`);
    }
    try {
        const source = join(workDir, 'acik.pdf');
        const target = join(workDir, 'sifreli.pdf');
        await writeFile(source, complete);
        await run('osascript', ['-l', 'JavaScript', '-e', ENCRYPT_SCRIPT, source, target, SAMPLE_PDF_PASSWORD]);
        samples['10-sifreli.pdf'] = await readFile(target);
    } catch (error) {
        skipped.push(`şifreli PDF (PDFKit çalışmadı: ${error.code || error.name})`);
    }
    return { samples, skipped };
}

const outputDir = resolve(process.argv[2] || join(homedir(), 'Downloads', 'ornek-ikamet-formlari'));
const workDir = await mkdtemp(join(tmpdir(), 'ornek-ikamet-'));
try {
    const { samples, skipped } = await createSamples(workDir);
    await mkdir(outputDir, { recursive: true });
    for (const name of Object.keys(samples).sort()) {
        await writeFile(join(outputDir, name), samples[name]);
        console.log(`Yazıldı: ${name}`);
    }
    skipped.forEach((reason) => console.warn(`Atlandı: ${reason}`));
    console.log(`Klasör: ${outputDir}`);
} finally {
    await rm(workDir, { recursive: true, force: true });
}
