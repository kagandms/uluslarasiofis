/**
 * YÖKSİS "YKN başarıyla alındı" penceresi açıkken yazdırılan kâğıdın üstüne YKN'nin sahibini yazar.
 * Öğrenci yalnız, YKN sütunundaki numara penceredeki numarayla birebir aynı olan satırdan okunur; tahmin yapılmaz.
 */
(() => {
    const SHEET_ID = 'ykn-print-sheet';
    const STYLE_ID = 'ykn-print-style';
    const HIDE_ATTRIBUTE = 'data-ykn-print-hide';
    const DIALOG_SELECTOR = '.z-window-modal, .z-window-highlighted, .z-messagebox-window, [class*="z-window-modal"], [class*="z-window-highlighted"], [class*="z-messagebox-window"]';
    const MASK_SELECTOR = '.z-modal-mask, .z-shadow';
    const ROW_SELECTOR = 'tr.z-listitem, tr.z-row';
    const SHEET_HEIGHT = '50mm';
    const PRINT_STYLES = `
#${SHEET_ID}{display:none}
@media print{
  html{padding-top:${SHEET_HEIGHT} !important}
  body{position:relative !important}
  [${HIDE_ATTRIBUTE}]{display:none !important}
  #${SHEET_ID}{display:block;position:absolute;top:0;left:0;right:0;box-sizing:border-box;padding:4mm 6mm;border:2px solid #000;
    background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;line-height:1.2}
  #${SHEET_ID} p{margin:0 0 1.5mm;font-size:12pt;overflow-wrap:anywhere}
  #${SHEET_ID} .ykn-print-name{font-size:20pt;font-weight:700}
  #${SHEET_ID} .ykn-print-number{font-size:20pt;font-weight:700;letter-spacing:.04em}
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
        const results = [];
        for (const targetDocument of documents) {
            for (const dialog of targetDocument.querySelectorAll(DIALOG_SELECTOR)) {
                if (!isShown(dialog)) continue;
                const ykn = globalThis.YknStudentIdentity.findYkn(dialog.textContent);
                if (ykn) results.push({ dialog, ykn });
            }
        }
        const numbers = new Set(results.map(({ ykn }) => ykn));
        return numbers.size === 1 ? { ykn: results[0].ykn, dialogs: results.map(({ dialog }) => dialog) } : null;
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
            list,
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
            .map((row) => ({ row, student: readStudentRow(row) }))
            .filter(({ student }) => student?.ykn === ykn);
        if (matches.length === 0) return null;
        const people = new Set(matches.map(({ student }) => [student.name, student.surname, student.passport].map(normalizeHeader).join('|')));
        const { student } = matches[0];
        if (people.size !== 1 || !student.name || !student.surname) return null;
        return { ...student, rows: matches.map(({ row }) => row) };
    }

    function addLine(sheet, className, text) {
        const line = sheet.ownerDocument.createElement('p');
        line.className = className;
        line.textContent = text;
        sheet.append(line);
    }

    function restore(rootDocument) {
        for (const targetDocument of listDocuments(rootDocument)) {
            targetDocument.getElementById(SHEET_ID)?.remove();
            targetDocument.getElementById(STYLE_ID)?.remove();
            for (const element of targetDocument.querySelectorAll(`[${HIDE_ATTRIBUTE}]`)) element.removeAttribute(HIDE_ATTRIBUTE);
        }
    }

    function prepare(rootDocument) {
        restore(rootDocument);
        const documents = listDocuments(rootDocument);
        const result = findResult(documents);
        if (!result) return { status: 'no-result' };
        const owner = findOwner(documents, result.ykn);

        for (const targetDocument of documents) {
            const style = targetDocument.createElement('style');
            style.id = STYLE_ID;
            // Üst boşluk yalnız kâğıdın ana sayfasına eklenir; iç çerçeveler sadece gizleme kuralını alır.
            style.textContent = targetDocument === rootDocument
                ? PRINT_STYLES : `@media print{[${HIDE_ATTRIBUTE}]{display:none !important}}`;
            targetDocument.documentElement.append(style);
            for (const mask of targetDocument.querySelectorAll(MASK_SELECTOR)) mask.setAttribute(HIDE_ATTRIBUTE, '');
        }
        for (const dialog of result.dialogs) dialog.setAttribute(HIDE_ATTRIBUTE, '');

        const sheet = rootDocument.createElement('div');
        sheet.id = SHEET_ID;
        if (owner) {
            addLine(sheet, 'ykn-print-name', `${owner.name} ${owner.surname}`);
            addLine(sheet, 'ykn-print-number', `YKN: ${result.ykn}`);
            if (owner.passport) addLine(sheet, 'ykn-print-passport', `Pasaport / Belge No: ${owner.passport}`);
            for (const row of owner.list.querySelectorAll(ROW_SELECTOR)) {
                if (!owner.rows.includes(row)) row.setAttribute(HIDE_ATTRIBUTE, '');
            }
        } else {
            addLine(sheet, 'ykn-print-number', `YKN: ${result.ykn}`);
            addLine(sheet, 'ykn-print-warning', 'Öğrenci doğrulanamadı. Adını elle yazın:');
            addLine(sheet, 'ykn-print-blank', '______________________________________');
        }
        rootDocument.documentElement.append(sheet);
        return { status: owner ? 'matched' : 'unverified' };
    }

    globalThis.YknPrintSheet = Object.freeze({ prepare, restore });
    if (typeof window !== 'undefined' && window.top === window) {
        window.addEventListener('beforeprint', () => prepare(document));
        window.addEventListener('afterprint', () => restore(document));
    }
})();
