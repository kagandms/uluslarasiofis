/**
 * YÖKSİS "YKN başarıyla alındı" penceresi açıkken YÖKSİS sayfası yerine tek sayfalık öğrenci kâğıdı yazdırır.
 * Öğrenci yalnız, YKN sütunundaki numara penceredeki numarayla birebir aynı olan satırdan okunur; tahmin yapılmaz.
 */
(() => {
    const SHEET_ID = 'ykn-print-sheet';
    const STYLE_ID = 'ykn-print-style';
    const DIALOG_SELECTOR = '.z-window-modal, .z-window-highlighted, .z-messagebox-window, [class*="z-window-modal"], [class*="z-window-highlighted"], [class*="z-messagebox-window"]';
    const SUCCESS_TEXT = /ykn.{0,40}basariylaalindi/;
    const ROW_SELECTOR = 'tr.z-listitem, tr.z-row';
    const LOGOS = [
        { file: 'icons/print-university.png', alt: 'İstanbul Topkapı Üniversitesi' },
        { file: 'icons/print-migration.png', alt: 'Göç İdaresi' }
    ];
    // Sayfanın kendisi tümüyle gizlenir; yalnız öğrenci kâğıdı kaldığı için çıktı hep tek sayfadır.
    const PRINT_STYLES = `
#${SHEET_ID}{display:none}
@media print{
  @page{size:A4 portrait;margin:0}
  html{height:auto !important;min-height:0 !important;margin:0 !important;padding:0 !important;overflow:visible !important;background:#fff !important}
  body{display:none !important}
  #${SHEET_ID}{display:block;box-sizing:border-box;width:100%;padding:18mm 16mm 0;break-inside:avoid;
    background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;line-height:1.25}
  #${SHEET_ID} .ykn-print-header{display:flex;align-items:center;justify-content:space-between;gap:5mm;min-height:26mm;
    padding-bottom:6mm;border-bottom:.6mm solid #8a1226}
  #${SHEET_ID} .ykn-print-logo{flex:0 0 24mm;height:26mm}
  #${SHEET_ID} .ykn-print-logo img{display:block;width:100%;height:100%;object-fit:contain}
  #${SHEET_ID} .ykn-print-heading{flex:1;text-align:center}
  #${SHEET_ID} p{margin:0}
  #${SHEET_ID} .ykn-print-university{font-size:24pt;font-weight:700}
  #${SHEET_ID} .ykn-print-office{margin-top:2mm;font-size:18pt}
  #${SHEET_ID} .ykn-print-title{margin:12mm 0 9mm;font-size:21pt;font-weight:700;text-align:center}
  #${SHEET_ID} table{width:100%;border-collapse:collapse;table-layout:fixed}
  #${SHEET_ID} th,#${SHEET_ID} td{height:40mm;box-sizing:border-box;padding:3mm 5mm;border:.3mm solid #555;text-align:left;vertical-align:middle}
  #${SHEET_ID} .ykn-print-five th,#${SHEET_ID} .ykn-print-five td{height:34mm}
  #${SHEET_ID} th{width:48mm;font-size:16pt;font-weight:400}
  #${SHEET_ID} td{font-size:25pt;font-weight:700;overflow-wrap:anywhere}
  #${SHEET_ID} .ykn-print-number{font-size:34pt;letter-spacing:.06em}
  #${SHEET_ID} .ykn-print-warning{margin-top:5mm;font-size:14pt}
}`;

    function listDocuments(rootDocument) {
        const documents = [];
        const visit = (targetDocument) => {
            if (!targetDocument || documents.includes(targetDocument)) return;
            documents.push(targetDocument);
            for (const frame of targetDocument.querySelectorAll('iframe, frame')) {
                try { visit(frame.contentDocument); } catch { /* Başka kaynaktaki çerçeve okunamaz; atlanır. */ }
            }
        };
        visit(rootDocument);
        return documents;
    }

    function isShown(element) {
        const view = element.ownerDocument.defaultView;
        for (let current = element; current; current = current.parentElement) {
            const style = view.getComputedStyle(current);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
        }
        return true;
    }

    function normalizeHeader(value) {
        return String(value || '').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i')
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
    }

    function readCell(cell) {
        return String(cell?.textContent || '').replace(/\s+/g, ' ').trim();
    }

    // Numarayı gösteren sonuç penceresini bulur; birden çok farklı numara varsa hiçbirine güvenmez.
    function findResult(documents) {
        const numbers = new Set();
        for (const targetDocument of documents) {
            for (const dialog of targetDocument.querySelectorAll(DIALOG_SELECTOR)) {
                if (!isShown(dialog)) continue;
                // Mükerrer uyarısı eski YKN'yi içerebilir; numara tek başına başarı sayılmaz.
                if (!SUCCESS_TEXT.test(normalizeHeader(dialog.textContent))) continue;
                const ykn = globalThis.YknStudentIdentity.findYkn(dialog.textContent);
                if (ykn) numbers.add(ykn);
            }
        }
        return numbers.size === 1 ? { ykn: [...numbers][0] } : null;
    }

    function readStudentRow(row) {
        const list = row.closest('.z-listbox, .z-grid');
        if (!list) return null;
        const headers = [...list.querySelectorAll('.z-listbox-header th, .z-listhead th, .z-grid-header th, .z-columns th')];
        const uniqueHeaders = [...new Set(headers)].map((header) => normalizeHeader(header.textContent));
        const cells = [...row.children].filter((cell) => cell.tagName === 'TD');
        const readColumn = (label) => {
            const index = uniqueHeaders.indexOf(label);
            return index < 0 ? '' : readCell(cells[index]);
        };
        return {
            ykn: readColumn('ykn').replace(/\D/g, ''),
            name: readColumn('adi'),
            surname: readColumn('soyadi'),
            passport: readColumn('belgeno')
        };
    }

    // Numaranın sahibini listeden okur. Eşleşme yoksa ya da farklı kişilere çıkıyorsa `null` döner.
    function findOwner(documents, ykn) {
        const matches = documents
            .flatMap((targetDocument) => [...targetDocument.querySelectorAll(ROW_SELECTOR)])
            .map(readStudentRow)
            .filter((student) => student?.ykn === ykn);
        if (matches.length === 0) return null;
        const people = new Set(matches.map((student) => [student.name, student.surname, student.passport].map(normalizeHeader).join('|')));
        const [student] = matches;
        if (people.size !== 1 || !student.name || !student.surname) return null;
        return student;
    }

    // Logolar yazdırma başlamadan yüklenir; yüklenemeyen logo kâğıda konmaz ve yazdırmayı durdurmaz.
    function preloadLogos(rootDocument) {
        if (!globalThis.chrome?.runtime?.getURL) return [];
        return LOGOS.map(({ file, alt }) => {
            const image = rootDocument.createElement('img');
            image.alt = alt;
            image.src = globalThis.chrome.runtime.getURL(file);
            return image;
        });
    }

    function addElement(parent, tagName, className, text = '') {
        const element = parent.ownerDocument.createElement(tagName);
        if (className) element.className = className;
        element.textContent = text;
        parent.append(element);
        return element;
    }

    function addHeader(sheet, logos) {
        const header = addElement(sheet, 'div', 'ykn-print-header');
        const addLogo = (image) => {
            const box = addElement(header, 'div', 'ykn-print-logo');
            if (image?.complete && image.naturalWidth > 0) box.append(image);
        };
        addLogo(logos[0]);
        const heading = addElement(header, 'div', 'ykn-print-heading');
        addElement(heading, 'p', 'ykn-print-university', 'İstanbul Topkapı Üniversitesi');
        addElement(heading, 'p', 'ykn-print-office', 'Uluslararası Öğrenci Ofisi');
        addLogo(logos[1]);
    }

    function addRows(sheet, rows) {
        const body = addElement(addElement(sheet, 'table', rows.length > 4 ? 'ykn-print-five' : ''), 'tbody', '');
        for (const [label, value, className] of rows) {
            const row = addElement(body, 'tr', '');
            addElement(row, 'th', '', label);
            addElement(row, 'td', className, value);
        }
    }

    // Apply'dan aktarılan öğrenci numaraları, pasaporta göre. Aktarım bitince depo silinir; yazdırma sonra yapıldığı için burada tutulur.
    const studentNumbers = new Map();

    function rememberStudentNumber(student) {
        const passport = normalizeHeader(student?.pasaportNo || student?.passportNo);
        if (!passport) return;
        const number = String(student.studentNumber || '').trim();
        if (/^\d{8,14}$/.test(number)) studentNumbers.set(passport, number);
        else studentNumbers.delete(passport);
    }

    function watchStudentNumbers() {
        const storage = globalThis.chrome?.storage;
        if (!storage?.local?.get) return;
        storage.local.get(['studentData'], (stored) => rememberStudentNumber(stored?.studentData));
        storage.onChanged?.addListener((changes, area) => {
            if (area === 'local' && changes.studentData?.newValue) rememberStudentNumber(changes.studentData.newValue);
        });
    }

    function restore(rootDocument) {
        rootDocument.getElementById(SHEET_ID)?.remove();
        rootDocument.getElementById(STYLE_ID)?.remove();
    }

    function prepare(rootDocument, logos = []) {
        restore(rootDocument);
        const documents = listDocuments(rootDocument);
        const result = findResult(documents);
        if (!result) return { status: 'no-result' };
        const owner = findOwner(documents, result.ykn);
        const studentNumber = owner?.passport ? studentNumbers.get(normalizeHeader(owner.passport)) : '';

        const style = rootDocument.createElement('style');
        style.id = STYLE_ID;
        style.textContent = PRINT_STYLES;
        const sheet = rootDocument.createElement('div');
        sheet.id = SHEET_ID;
        addHeader(sheet, logos);
        addElement(sheet, 'p', 'ykn-print-title', 'Yabancı Kimlik Numarası (YKN)');
        addRows(sheet, [
            ['Adı', owner?.name || '', 'ykn-print-name'],
            ['Soyadı', owner?.surname || '', 'ykn-print-surname'],
            ...(studentNumber ? [['Öğrenci No', studentNumber, 'ykn-print-student-number']] : []),
            ['Pasaport No', owner?.passport || '', 'ykn-print-passport'],
            ['YKN', result.ykn, 'ykn-print-number']
        ]);
        if (!owner) addElement(sheet, 'p', 'ykn-print-warning', 'Öğrenci doğrulanamadı. Boş alanları elle doldurun.');
        rootDocument.documentElement.append(style, sheet);
        return { status: owner ? 'matched' : 'unverified' };
    }

    globalThis.YknPrintSheet = Object.freeze({ prepare, restore });
    if (typeof window !== 'undefined' && window.top === window) {
        const logos = preloadLogos(document);
        watchStudentNumbers();
        window.addEventListener('beforeprint', () => prepare(document, logos));
        window.addEventListener('afterprint', () => restore(document));
    }
})();
