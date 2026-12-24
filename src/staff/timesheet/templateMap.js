// Cell map of the university form "Kısmi Zamanlı Öğrenci Aylık Çalışma Çizelgesi" (sheet Form_0001).
export const TEMPLATE_SHEET_PATH = 'xl/worksheets/sheet1.xml';

export const TEMPLATE_CELLS = Object.freeze({
    fullName: 'E4',
    unit: 'E5',
    department: 'E6',
    classYear: 'E7',
    studentSignatureName: 'D17',
    headName: 'M17',
    secretaryName: 'AJ17',
    year: 'AN4',
    term: 'AN5',
    month: 'AN6',
    total: 'AK11'
});

export const DAY_HEADER_ROW = 9;
export const DAY_HOURS_ROW = 11;
// The form labels 30 day columns (E..AH). AI is an unlabelled spare column that the total already sums.
export const LABELLED_DAY_COUNT = 30;
const FIRST_DAY_COLUMN = 5;
const FIRST_DAY_REFERENCE_ROW = 8;

export const MONTH_NAMES = Object.freeze([
    'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
    'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'
]);
const MONTH_LABELS = ['Ock.', 'Şub.', 'Mar.', 'Nis.', 'May.', 'Haz.', 'Tem.', 'Ağu.', 'Eyl.', 'Ekm.', 'Kas.', 'Ara.'];
const WEEKDAY_LABELS = ['Pz', 'Pt', 'S', 'Ç', 'P', 'C', 'Ct'];

export function dayColumn(day) {
    let number = FIRST_DAY_COLUMN + day - 1;
    let letters = '';
    while (number > 0) {
        const remainder = (number - 1) % 26;
        letters = String.fromCharCode(65 + remainder) + letters;
        number = Math.floor((number - 1) / 26);
    }
    return letters;
}

export function dayHeaderFormula(day) {
    return `'Ref1'!$R${FIRST_DAY_REFERENCE_ROW + day - 1}`;
}

export function dayHeaderLabel(isoDate) {
    const [year, month, day] = isoDate.split('-').map(Number);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return `${WEEKDAY_LABELS[weekday]} - ${day}.${MONTH_LABELS[month - 1]}`;
}

// Default only; the form keeps its own drop-down so the office can correct it.
export function academicTerm(monthNumber) {
    if (monthNumber >= 9 || monthNumber === 1) return 'Güz';
    return monthNumber <= 6 ? 'Bahar' : 'Yaz Okulu';
}
