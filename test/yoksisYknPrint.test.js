import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const identitySource = await readFile(new URL('../ykn_eklenti-main/yoksis-student-identity.js', import.meta.url), 'utf8');
const printSource = await readFile(new URL('../ykn_eklenti-main/yoksis-ykn-print.js', import.meta.url), 'utf8');
const contentSource = await readFile(new URL('../ykn_eklenti-main/content.js', import.meta.url), 'utf8');

// Kontrol hanesi doğru, gerçek kimseye ait olmayan sentetik numaralar üretir.
function createYkn(firstNineDigits) {
    const digits = [...firstNineDigits].map(Number);
    const odd = digits[0] + digits[2] + digits[4] + digits[6] + digits[8];
    const even = digits[1] + digits[3] + digits[5] + digits[7];
    const tenth = (((odd * 7 - even) % 10) + 10) % 10;
    return `${firstNineDigits}${tenth}${(odd + even + tenth) % 10}`;
}

const YKN_98 = createYkn('980000001');
const YKN_99 = createYkn('990000002');

function createPage(context, { dialogText = `YKN başarıyla alındı: ${YKN_98}`, rows, headers = ['Id', 'YKN', 'Adı', 'Soyadı', 'Belge No'], chrome } = {}) {
    const studentRows = rows ?? [
        ['1', YKN_98, 'ÖRNEK', 'BİRİNCİ', 'X0000001'],
        ['2', YKN_99, 'DENEME', 'İKİNCİ', 'X0000002']
    ];
    const dom = new JSDOM(`<!doctype html><html><head></head><body>
        <div class="z-listbox"><div class="z-listbox-header"><table><tbody><tr class="z-listhead">${headers.map((text) => `<th>${text}</th>`).join('')}</tr></tbody></table></div>
        <div class="z-listbox-body"><table><tbody>${studentRows.map((cells) => `<tr class="z-listitem">${cells.map((text) => `<td>${text}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
        ${dialogText === null ? '' : `<div class="z-modal-mask"></div><div class="z-window z-window-highlighted"><div>Başarılı</div><span>${dialogText}</span><button>Tamam</button></div>`}
        </body></html>`, { runScripts: 'outside-only' });
    context.after(() => dom.window.close());
    if (chrome) dom.window.chrome = chrome;
    dom.window.eval(identitySource);
    dom.window.eval(printSource);
    return dom.window;
}

const readRows = (document) => Object.fromEntries([...document.querySelectorAll('#ykn-print-sheet tr')]
    .map((row) => [row.querySelector('th').textContent, row.querySelector('td').textContent]));
const print = (window) => window.dispatchEvent(new window.Event('beforeprint'));

test('YKN check accepts numbers starting with 98 and 99 and rejects wrong check digits', () => {
    const context = vm.createContext({});
    vm.runInContext(identitySource, context);
    const { isYkn, findYkn } = context.YknStudentIdentity;
    assert.equal(isYkn(YKN_98), true);
    assert.equal(isYkn(YKN_99), true);
    assert.equal(isYkn(`${YKN_98.slice(0, 10)}${(Number(YKN_98[10]) + 1) % 10}`), false);
    assert.equal(isYkn('12345678901'), false);
    assert.equal(findYkn(`YKN başarıyla alındı: ${YKN_98}`), YKN_98);
    assert.equal(findYkn(`${YKN_98} ${YKN_99}`), '', 'two different numbers are not guessed between');
    assert.equal(findYkn(`1${YKN_98}`), '');
});

test('YÖKSİS result text with a 98 number is read by the automation', () => {
    const parser = contentSource.match(/function parseYknFromText[\s\S]*?\n}\n/)[0];
    const context = vm.createContext({});
    vm.runInContext(`${identitySource}\n${parser}`, context);
    assert.equal(context.parseYknFromText(`YKN başarıyla alındı: ${YKN_98}`), YKN_98);
    assert.equal(context.parseYknFromText('Durum: YKN bekliyor'), null);
    assert.doesNotMatch(contentSource, /\^99\\d\{9\}/, 'no check is limited to numbers starting with 99');
});

test('printout is a single sheet with only name, surname, YKN and passport of the owner', (context) => {
    const window = createPage(context);
    const { document } = window;
    print(window);
    assert.deepEqual(readRows(document), { 'Adı': 'ÖRNEK', 'Soyadı': 'BİRİNCİ', 'YKN': YKN_98, 'Pasaport No': 'X0000001' });
    assert.deepEqual(Object.keys(readRows(document)), ['Adı', 'Soyadı', 'Pasaport No', 'YKN'], 'YKN is the last row');
    assert.doesNotMatch(document.getElementById('ykn-print-sheet').textContent, /DENEME|X0000002/);
    // YÖKSİS sayfası kâğıda hiç girmez; ikinci sayfanın nedeni oydu.
    assert.match(document.getElementById('ykn-print-style').textContent, /body\{display:none !important\}/);
    assert.equal(document.body.contains(document.getElementById('ykn-print-sheet')), false);
    window.dispatchEvent(new window.Event('afterprint'));
    assert.equal(document.getElementById('ykn-print-sheet'), null);
    assert.equal(document.getElementById('ykn-print-style'), null);
});

function createStorage(studentData) {
    let listener = null;
    return {
        chrome: { storage: { local: { get: (_keys, done) => done({ studentData }) }, onChanged: { addListener(handler) { listener = handler; } } } },
        change: (newValue) => listener({ studentData: { newValue } }, 'local')
    };
}

test('the student number from Apply is printed for the matching passport, also after the stored data is cleared', (context) => {
    const storage = createStorage(undefined);
    const window = createPage(context, { chrome: storage.chrome });
    storage.change({ pasaportNo: 'x0000001', studentNumber: '26000000001' });
    storage.change(undefined);
    print(window);
    assert.deepEqual(Object.entries(readRows(window.document)), [['Adı', 'ÖRNEK'], ['Soyadı', 'BİRİNCİ'],
        ['Öğrenci No', '26000000001'], ['Pasaport No', 'X0000001'], ['YKN', YKN_98]]);
});

for (const [label, studentData] of [
    ['Apply has no student number', { pasaportNo: 'X0000001', studentNumber: '' }],
    ['the number belongs to another student', { pasaportNo: 'X0000002', studentNumber: '26000000002' }],
    ['no student was transferred', undefined]
]) {
    test(`the student number row is left out when ${label}`, (context) => {
        const window = createPage(context, { chrome: createStorage(studentData).chrome });
        print(window);
        assert.deepEqual(Object.keys(readRows(window.document)), ['Adı', 'Soyadı', 'Pasaport No', 'YKN']);
    });
}

test('only logos that finished loading are placed on the sheet', (context) => {
    const window = createPage(context);
    const { document } = window;
    const createLogo = (width) => {
        const image = document.createElement('img');
        Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: width } });
        return image;
    };
    const loaded = createLogo(484);
    window.YknPrintSheet.prepare(document, [loaded, createLogo(0)]);
    assert.deepEqual([...document.querySelectorAll('#ykn-print-sheet img')], [loaded]);
});

test('the owner is found by number even when it is not the first row', (context) => {
    const window = createPage(context, { dialogText: `YKN başarıyla alındı: ${YKN_99}` });
    print(window);
    assert.equal(readRows(window.document)['Adı'], 'DENEME');
    assert.equal(readRows(window.document)['Soyadı'], 'İKİNCİ');
});

test('printing twice keeps a single header', (context) => {
    const window = createPage(context);
    print(window);
    print(window);
    assert.equal(window.document.querySelectorAll('#ykn-print-sheet').length, 1);
});

for (const [label, options] of [
    ['the number is not in the list', { rows: [['1', '', 'ÖRNEK', 'BİRİNCİ', 'X0000001']] }],
    ['the number belongs to two different people', { rows: [['1', YKN_98, 'ÖRNEK', 'BİRİNCİ', 'X0000001'], ['2', YKN_98, 'DENEME', 'İKİNCİ', 'X0000002']] }],
    ['the list columns are not recognised', { headers: ['A', 'B', 'C', 'D', 'E'] }]
]) {
    test(`printout never guesses a name when ${label}`, (context) => {
        const window = createPage(context, options);
        print(window);
        const sheet = window.document.getElementById('ykn-print-sheet');
        assert.deepEqual(readRows(window.document), { 'Adı': '', 'Soyadı': '', 'YKN': YKN_98, 'Pasaport No': '' });
        assert.match(sheet.textContent, /Öğrenci doğrulanamadı/);
        assert.doesNotMatch(sheet.textContent, /ÖRNEK|DENEME/);
    });
}

test('only the success message replaces the YÖKSİS page, even if another message contains a YKN', (context) => {
    for (const dialogText of [
        null,
        'Durum: YKN bekliyor',
        `Mükerrer kayıt. Öğrencinin mevcut YKN: ${YKN_98}`,
        `Giriş yasağı bulunmaktadır. YKN: ${YKN_98}`,
        `YKN alınamadı: ${YKN_98}`,
        'YKN başarıyla alındı'
    ]) {
        const window = createPage(context, { dialogText });
        print(window);
        assert.equal(window.document.getElementById('ykn-print-sheet'), null);
        assert.equal(window.document.getElementById('ykn-print-style'), null);
    }
});
