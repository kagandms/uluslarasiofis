import assert from 'node:assert/strict';
import { test } from 'node:test';
import countries from 'i18n-iso-countries';
import { findCountryCodeByName, getCountryName, searchNationalityCountries, TURKISH_COUNTRY_ALIASES } from '../src/public/countryData.js';

const CODES = Object.keys(countries.getAlpha2Codes());

test('official Turkish long forms and spellings give their own country', () => {
    const cases = {
        'Rusya Federasyonu': 'RU', 'RUSYA FEDERASYONU': 'RU', 'İran İslam Cumhuriyeti': 'IR', 'Suriye Arap Cumhuriyeti': 'SY',
        'Çin Halk Cumhuriyeti': 'CN', Filistin: 'PS', 'Filistin Devleti': 'PS', 'Kongo Demokratik Cumhuriyeti': 'CD',
        'Demokratik Kongo Cumhuriyeti': 'CD', 'Kongo Cumhuriyeti': 'CG', 'Moldova Cumhuriyeti': 'MD', 'Fildişi Kıyısı': 'CI', 'Fildişi Sahili': 'CI',
        'Türkiye Cumhuriyeti': 'TR', 'Kazakistan Cumhuriyeti': 'KZ', 'Özbekistan Cumhuriyeti': 'UZ', 'Kırgız Cumhuriyeti': 'KG', 'Kırgızistan Cumhuriyeti': 'KG',
        'Azerbaycan Cumhuriyeti': 'AZ', 'Tacikistan Cumhuriyeti': 'TJ', 'Mısır Arap Cumhuriyeti': 'EG', 'Libya Devleti': 'LY',
        'Kore Cumhuriyeti': 'KR', 'Güney Kore': 'KR', 'Kore Demokratik Halk Cumhuriyeti': 'KP', 'Kuzey Kore': 'KP',
        'Birleşik Krallık': 'GB', İngiltere: 'GB', ABD: 'US', 'Amerika Birleşik Devletleri': 'US', BAE: 'AE', 'Birleşik Arap Emirlikleri': 'AE',
        Gine: 'GN', 'Gine Bissau': 'GW', 'Gine-Bissau': 'GW', 'Ekvator Ginesi': 'GQ', Myanmar: 'MM', Burma: 'MM', Svaziland: 'SZ', Esvatini: 'SZ',
        Makedonya: 'MK', 'Kuzey Makedonya': 'MK', 'Kuzey Makedonya Cumhuriyeti': 'MK', Çekya: 'CZ', 'Çek Cumhuriyeti': 'CZ', Sudan: 'SD', 'Güney Sudan': 'SS',
        'Güney Sudan Cumhuriyeti': 'SS', 'Doğu Timor': 'TL', 'Vietnam Sosyalist Cumhuriyeti': 'VN', Dominika: 'DM', 'Dominik Cumhuriyeti': 'DO',
        Nijer: 'NE', 'Nijer Cumhuriyeti': 'NE', Nijerya: 'NG', 'Nijerya Federal Cumhuriyeti': 'NG', Belarus: 'BY', 'Afganistan İslam Cumhuriyeti': 'AF'
    };
    for (const [name, code] of Object.entries(cases)) assert.equal(findCountryCodeByName(name), code, name);
});

test('ambiguous, contested and unlisted names stay unknown', () => {
    const names = ['Kongo', 'Congo', 'Kore', 'Dominik', 'Çin Cumhuriyeti', 'Kuzey Kıbrıs Türk Cumhuriyeti', 'KKTC', 'Kıbrıs', 'Cumhuriyeti', 'Rusya Fed', 'İslam Cumhuriyeti', ''];
    for (const name of names) assert.equal(findCountryCodeByName(name), null, name);
});

test('no alias is ambiguous or takes a name the library gives to another country', () => {
    for (const [code, aliases] of Object.entries(TURKISH_COUNTRY_ALIASES)) {
        assert.ok(CODES.includes(code), code);
        for (const alias of aliases) assert.equal(findCountryCodeByName(alias), code, alias);
    }
    for (const code of CODES) {
        for (const name of ['tr', 'en'].flatMap((locale) => countries.getName(code, locale, { select: 'all' }) || [])) {
            assert.equal(findCountryCodeByName(name), name === 'Congo' ? null : code, name);
        }
        const republic = findCountryCodeByName(`${getCountryName(code, 'tr')} Cumhuriyeti`);
        assert.ok(republic === null || republic === code, `${code} republic form`);
    }
});

test('aliases change neither the search list nor the displayed names', () => {
    assert.deepEqual(searchNationalityCountries('Rusya Federasyonu', 'tr'), []);
    assert.deepEqual(searchNationalityCountries('Cumhuriyeti', 'tr').map(({ code }) => code), ['CF', 'CZ', 'DO']);
    assert.equal(getCountryName('RU', 'tr'), 'Rusya');
});
