// The browser entry. The package's main entry loads every language with a dynamic `require`, which stops the Worker from starting.
import countries from 'i18n-iso-countries/index.js';
import en from 'i18n-iso-countries/langs/en.json' with { type: 'json' };
import tr from 'i18n-iso-countries/langs/tr.json' with { type: 'json' };
import ru from 'i18n-iso-countries/langs/ru.json' with { type: 'json' };
import tk from 'i18n-iso-countries/langs/tk.json' with { type: 'json' };
import ar from 'i18n-iso-countries/langs/ar.json' with { type: 'json' };

[en, tr, ru, tk, ar].forEach((locale) => countries.registerLocale(locale));

const LOCALES = Object.freeze(['tr', 'en', 'ru', 'tk', 'ar']);
const TURK_COUNTRY_ALIASES = Object.freeze({
    TR: Object.freeze(['turk', 'türk', 'turkish', 'turkiye']),
    TM: Object.freeze(['turk', 'türk', 'turkmen', 'turkmenistan'])
});

function normalizeSearch(value) {
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/gu, '')
        .replace(/ı/gu, 'i').toLocaleLowerCase('en').trim();
}

const COUNTRY_INDEX = Object.freeze(Object.keys(countries.getAlpha2Codes()).sort().map((code) => {
    const names = Object.freeze(Object.fromEntries(LOCALES.map((locale) => [locale, getCountryName(code, locale)])));
    const aliases = TURK_COUNTRY_ALIASES[code] || [];
    return Object.freeze({
        code,
        names,
        searchTerms: Object.freeze([...Object.values(names), ...aliases].map(normalizeSearch))
    });
}));

/** @returns {readonly string[]} Supported public country-name locales. */
export function supportedCountryLocales() {
    return LOCALES;
}

/** @param {string} locale @returns {string} */
function resolveLocale(locale) {
    return LOCALES.includes(locale) ? locale : 'en';
}

/** @param {string} countryCode @param {string} locale @returns {string} */
export function getCountryName(countryCode, locale) {
    const code = String(countryCode || '').toUpperCase();
    return countries.getName(code, resolveLocale(locale), { select: 'official' })
        || countries.getName(code, 'en')
        || code;
}

/** @param {string} locale @returns {Array<{code: string, name: string}>} */
export function listNationalityCountries(locale) {
    const resolvedLocale = resolveLocale(locale);
    return COUNTRY_INDEX.map(({ code, names }) => ({ code, name: names[resolvedLocale] }));
}

/** @param {string} query @param {string} locale @param {number} limit @returns {Array<{code: string, name: string}>} */
export function searchNationalityCountries(query, locale, limit = 8) {
    const term = normalizeSearch(query);
    if (!term) return [];
    const resolvedLocale = resolveLocale(locale);
    return COUNTRY_INDEX.filter((country) => country.searchTerms.some((name) => name.includes(term)))
        .slice(0, Math.max(1, limit))
        .map(({ code, names }) => ({ code, name: names[resolvedLocale] }));
}

/**
 * Turkish long forms and spellings the country library lacks. They only serve exact lookup: search results and
 * displayed names do not use them. Names that fit two countries ("Kongo", "Kore", "Dominik") are left out on purpose.
 */
export const TURKISH_COUNTRY_ALIASES = Object.freeze({
    AD: ['Andorra Prensliği'],
    AE: ['BAE'],
    AF: ['Afganistan İslam Cumhuriyeti', 'Afganistan İslam Emirliği'],
    AU: ['Avustralya Milletler Topluluğu'],
    BA: ['Bosna-Hersek', 'Bosna ve Hersek'],
    BD: ['Bangladeş Halk Cumhuriyeti'],
    BE: ['Belçika Krallığı'],
    BH: ['Bahreyn Krallığı'],
    BN: ['Brunei Sultanlığı', 'Brunei Darüsselam', 'Brunei Darusselam'],
    BO: ['Bolivya Çokuluslu Devleti', 'Bolivya Çok Uluslu Devleti'],
    BR: ['Brezilya Federatif Cumhuriyeti', 'Brezilya Federal Cumhuriyeti'],
    BS: ['Bahamalar Milletler Topluluğu', 'Bahama Adaları', 'Bahamas'],
    BT: ['Butan Krallığı', 'Bhutan'],
    BW: ['Botswana', 'Botswana Cumhuriyeti'],
    BY: ['Belarus', 'Belarus Cumhuriyeti'],
    CD: ['Kongo Demokratik Cumhuriyeti', 'Demokratik Kongo Cumhuriyeti', 'Demokratik Kongo'],
    CG: ['Kongo Cumhuriyeti'],
    CH: ['İsviçre Konfederasyonu'],
    CI: ['Fildişi Kıyısı', 'Fildişi Kıyısı Cumhuriyeti'],
    CN: ['Çin Halk Cumhuriyeti'],
    CV: ['Yeşil Burun Adaları', 'Yeşil Burun Cumhuriyeti', 'Cabo Verde', 'Cabo Verde Cumhuriyeti'],
    CY: ['Güney Kıbrıs Rum Yönetimi'],
    CZ: ['Çekya'],
    DE: ['Almanya Federal Cumhuriyeti', 'Federal Almanya Cumhuriyeti', 'Federal Almanya'],
    DK: ['Danimarka Krallığı'],
    DZ: ['Cezayir Demokratik Halk Cumhuriyeti', 'Cezayir Halk Cumhuriyeti'],
    EG: ['Mısır Arap Cumhuriyeti'],
    ER: ['Eritre Devleti'],
    ES: ['İspanya Krallığı'],
    ET: ['Etiyopya Federal Demokratik Cumhuriyeti', 'Etiyopya Demokratik Federal Cumhuriyeti'],
    FM: ['Mikronezya Federal Devletleri'],
    GB: ['İngiltere', 'Büyük Britanya', 'Büyük Britanya ve Kuzey İrlanda Birleşik Krallığı'],
    GR: ['Helen Cumhuriyeti'],
    GW: ['Gine Bissau', 'Gine Bissau Cumhuriyeti'],
    IL: ['İsrail Devleti'],
    IR: ['İran İslam Cumhuriyeti'],
    JO: ['Ürdün Haşimi Krallığı', 'Haşimi Ürdün Krallığı'],
    KG: ['Kırgız Cumhuriyeti'],
    KH: ['Kamboçya Krallığı'],
    KM: ['Komorlar Birliği', 'Komor Adaları'],
    KP: ['Kore Demokratik Halk Cumhuriyeti', 'Demokratik Kore Halk Cumhuriyeti'],
    KR: ['Kore Cumhuriyeti'],
    KW: ['Kuveyt Devleti'],
    LA: ['Laos Demokratik Halk Cumhuriyeti', 'Lao Demokratik Halk Cumhuriyeti'],
    LI: ['Lihtenştayn', 'Lihtenştayn Prensliği'],
    LK: ['Sri Lanka Demokratik Sosyalist Cumhuriyeti'],
    LS: ['Lesoto Krallığı', 'Lesotho Krallığı'],
    LU: ['Lüksemburg Büyük Dükalığı'],
    LY: ['Libya Devleti'],
    MA: ['Fas Krallığı'],
    MC: ['Monako Prensliği'],
    MD: ['Moldavya'],
    MK: ['Makedonya', 'Makedonya Cumhuriyeti'],
    MM: ['Burma', 'Myanmar Birliği Cumhuriyeti'],
    MR: ['Moritanya İslam Cumhuriyeti'],
    MU: ['Morityus'],
    MV: ['Maldiv Adaları'],
    MX: ['Birleşik Meksika Devletleri', 'Meksika Birleşik Devletleri'],
    NG: ['Nijerya Federal Cumhuriyeti'],
    NL: ['Hollanda Krallığı'],
    NO: ['Norveç Krallığı'],
    NP: ['Nepal Federal Demokratik Cumhuriyeti'],
    OM: ['Umman Sultanlığı'],
    PK: ['Pakistan İslam Cumhuriyeti'],
    PS: ['Filistin', 'Filistin Devleti'],
    QA: ['Katar Devleti'],
    RU: ['Rusya Federasyonu'],
    SA: ['Suudi Arabistan Krallığı'],
    SE: ['İsveç Krallığı'],
    SK: ['Slovak Cumhuriyeti', 'Slovakya Cumhuriyeti'],
    SO: ['Somali Federal Cumhuriyeti'],
    SY: ['Suriye Arap Cumhuriyeti'],
    SZ: ['Esvatini', 'Esvatini Krallığı', 'Svaziland Krallığı', 'Swaziland'],
    TH: ['Tayland Krallığı'],
    TL: ['Doğu Timor', 'Timor Leste', 'Doğu Timor Demokratik Cumhuriyeti', 'Timor-Leste Demokratik Cumhuriyeti'],
    TO: ['Tonga Krallığı'],
    TZ: ['Tanzanya Birleşik Cumhuriyeti', 'Birleşik Tanzanya Cumhuriyeti'],
    VA: ['Vatikan Şehir Devleti', 'Vatikan Şehri'],
    VE: ['Venezuela Bolivarcı Cumhuriyeti', 'Bolivarcı Venezuela Cumhuriyeti', 'Venezuela Cumhuriyeti'],
    VN: ['Vietnam Sosyalist Cumhuriyeti'],
    WS: ['Samoa Bağımsız Devleti'],
    ZW: ['Zimbabwe', 'Zimbabwe Cumhuriyeti']
});

/**
 * Countries known in Turkish as "<name> Cumhuriyeti". A list, not a rule for all: "Çin Cumhuriyeti" is Taiwan, and
 * the unlisted "Kuzey Kıbrıs Türk Cumhuriyeti" must not become another country.
 */
const TURKISH_REPUBLIC_CODES = Object.freeze([
    'AL', 'AM', 'AO', 'AR', 'AT', 'AZ', 'BG', 'BI', 'BJ', 'BW', 'BY', 'CI', 'CL', 'CM', 'CO', 'CR', 'CU', 'DJ', 'EC', 'EE',
    'FI', 'FR', 'GA', 'GE', 'GH', 'GM', 'GN', 'GQ', 'GR', 'GT', 'GW', 'GY', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IN', 'IQ',
    'IT', 'KE', 'KG', 'KI', 'KZ', 'LB', 'LR', 'LT', 'LV', 'MD', 'ME', 'MG', 'MH', 'MK', 'ML', 'MT', 'MU', 'MV', 'MW', 'MZ',
    'NA', 'NE', 'NI', 'PA', 'PE', 'PH', 'PL', 'PT', 'PW', 'PY', 'RS', 'RW', 'SC', 'SD', 'SG', 'SI', 'SM', 'SN', 'SR', 'SS',
    'SV', 'TD', 'TG', 'TJ', 'TM', 'TN', 'TR', 'TT', 'UG', 'UY', 'UZ', 'VU', 'XK', 'YE', 'ZA', 'ZM', 'ZW'
]);

function listExactNames(code) {
    const names = ['tr', 'en'].flatMap((locale) => countries.getName(code, locale, { select: 'all' }) || []);
    if (TURKISH_REPUBLIC_CODES.includes(code)) names.push(`${getCountryName(code, 'tr')} Cumhuriyeti`);
    return [...names, ...(TURKISH_COUNTRY_ALIASES[code] || [])];
}

const COUNTRY_CODES_BY_NAME = new Map();
for (const { code } of COUNTRY_INDEX) {
    for (const key of listExactNames(code).map(normalizeSearch)) {
        const known = COUNTRY_CODES_BY_NAME.get(key);
        // Two countries share a name ("Congo"): keep the key, but as "not certain".
        COUNTRY_CODES_BY_NAME.set(key, known === undefined || known === code ? code : null);
    }
}

/**
 * Finds a country by its complete Turkish or English name, ignoring case and diacritics.
 * @param {string} name
 * @returns {string|null} Alpha-2 code, or null for an unknown or ambiguous name.
 */
export function findCountryCodeByName(name) {
    return COUNTRY_CODES_BY_NAME.get(normalizeSearch(name)) ?? null;
}
