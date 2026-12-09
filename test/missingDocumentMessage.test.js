import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    MISSING_DOCUMENT_LANGUAGES,
    OFFICE_ADDRESS,
    OFFICE_MAPS_URL,
    REQUIREMENT_DOCUMENT_LABELS,
    buildMissingDocumentMessage,
    buildWhatsAppHref,
    formatDeadlineDdMmYyyy,
    getRequirementDocumentLabels,
    inspectWhatsAppPhone,
    resolveDocumentLabelForLanguage,
    suggestLanguageForNationality
} from '../src/shared/missingDocumentMessage.js';

test('buildMissingDocumentMessage renders exact approved Turkish copy with deadline and multiple documents', () => {
    const text = buildMissingDocumentMessage({
        language: 'tr',
        fullName: 'Ayşe Yılmaz',
        documents: ['Pasaport ve Vize', 'Öğrenci belgesi'],
        deadline: '2026-12-20',
        applicationCode: 'ITU-7K9M-4X2P'
    });

    assert.equal(text, [
        'Merhaba Ayşe Yılmaz,',
        "İstanbul Topkapı Üniversitesi Uluslararası Öğrenci Ofisi'nden yazıyorum.",
        'İkamet izni başvurunuz için Göç İdaresi aşağıdaki eksik evrakları istemiştir:',
        '• Pasaport ve Vize',
        '• Öğrenci belgesi',
        'Bu evrakları en geç 20.12.2026 tarihine kadar, hafta içi 09:00–18:00 saatleri arasında ofisimize getirmeniz gerekmektedir.',
        `Adres: ${OFFICE_ADDRESS}`,
        `Konum: ${OFFICE_MAPS_URL}`,
        'Başvuru numaranız: ITU-7K9M-4X2P'
    ].join('\n'));
});

test('buildMissingDocumentMessage renders Turkish no-deadline variant cleanly', () => {
    const text = buildMissingDocumentMessage({
        language: 'tr',
        fullName: 'Mehmet Demir',
        documents: ['Kira sözleşmesi'],
        deadline: null,
        applicationCode: 'ITU-26-2345678'
    });

    assert.ok(text.includes('Bu evrakları en kısa sürede, hafta içi 09:00–18:00 saatleri arasında ofisimize getirmeniz gerekmektedir.'));
    assert.ok(!text.includes('en geç'));
    assert.ok(text.includes('• Kira sözleşmesi'));
    assert.ok(text.includes('Başvuru numaranız: ITU-26-2345678'));
});

test('buildMissingDocumentMessage renders all 5 languages with untranslated address and maps URL', () => {
    const expectations = {
        tr: {
            greeting: 'Merhaba Ali Kaya,',
            deadlineSnippet: 'en geç 15.01.2027',
            noDeadlineSnippet: 'en kısa sürede',
            codeLine: 'Başvuru numaranız: ITU-7K9M-4X2P'
        },
        en: {
            greeting: 'Hello Ali Kaya,',
            deadlineSnippet: 'no later than 15.01.2027',
            noDeadlineSnippet: 'as soon as possible',
            codeLine: 'Your application number: ITU-7K9M-4X2P'
        },
        ru: {
            greeting: 'Здравствуйте, Ali Kaya!',
            deadlineSnippet: 'не позднее 15.01.2027',
            noDeadlineSnippet: 'как можно скорее',
            codeLine: 'Номер вашей заявки: ITU-7K9M-4X2P'
        },
        tk: {
            greeting: 'Salam Ali Kaya,',
            deadlineSnippet: 'iň giç 15.01.2027',
            noDeadlineSnippet: 'mümkin boldugyça gysga wagtda',
            codeLine: 'Arza belgiňiz: ITU-7K9M-4X2P'
        },
        ar: {
            greeting: 'مرحباً Ali Kaya،',
            deadlineSnippet: 'في موعد أقصاه 15.01.2027',
            noDeadlineSnippet: 'في أقرب وقت ممكن',
            codeLine: 'رقم طلبكم: ITU-7K9M-4X2P'
        }
    };

    for (const lang of MISSING_DOCUMENT_LANGUAGES) {
        const withDeadline = buildMissingDocumentMessage({
            language: lang,
            fullName: 'Ali Kaya',
            documents: ['Doc 1', 'Doc 2'],
            deadline: '2027-01-15',
            applicationCode: 'ITU-7K9M-4X2P'
        });
        const withoutDeadline = buildMissingDocumentMessage({
            language: lang,
            fullName: 'Ali Kaya',
            documents: ['Doc 1', 'Doc 2'],
            deadline: null,
            applicationCode: 'ITU-7K9M-4X2P'
        });

        assert.ok(withDeadline.startsWith(expectations[lang].greeting), `${lang} greeting`);
        assert.ok(withDeadline.includes('• Doc 1\n• Doc 2'), `${lang} bullets`);
        assert.ok(withDeadline.includes(expectations[lang].deadlineSnippet), `${lang} deadline`);
        assert.ok(withDeadline.includes(OFFICE_ADDRESS), `${lang} untranslated address`);
        assert.ok(withDeadline.includes(OFFICE_MAPS_URL), `${lang} untranslated maps url`);
        assert.ok(withDeadline.includes(expectations[lang].codeLine), `${lang} application code`);

        assert.ok(withoutDeadline.includes(expectations[lang].noDeadlineSnippet), `${lang} no-deadline`);
        assert.ok(!withoutDeadline.includes('15.01.2027'), `${lang} omits date when null`);
    }
});

test('formatDeadlineDdMmYyyy validates calendar dates and formats DD.MM.YYYY', () => {
    assert.equal(formatDeadlineDdMmYyyy('2026-12-08'), '08.12.2026');
    assert.equal(formatDeadlineDdMmYyyy('2026-02-30'), null);
    assert.equal(formatDeadlineDdMmYyyy('08.12.2026'), null);
    assert.equal(formatDeadlineDdMmYyyy(null), null);
});

test('buildWhatsAppHref and inspectWhatsAppPhone enforce international + numbers without guessing country codes', () => {
    const valid = buildWhatsAppHref('+90 555 111 22 33', 'Merhaba');
    assert.deepEqual(valid, {
        href: 'https://web.whatsapp.com/send?phone=905551112233&text=Merhaba',
        phoneIssue: null
    });
    assert.deepEqual(inspectWhatsAppPhone('+90 555 111 22 33'), { ok: true, issue: null });

    assert.deepEqual(buildWhatsAppHref('', 'Merhaba'), { href: null, phoneIssue: 'missing' });
    assert.deepEqual(buildWhatsAppHref(null, 'Merhaba'), { href: null, phoneIssue: 'missing' });
    assert.deepEqual(inspectWhatsAppPhone('   '), { ok: false, issue: 'missing' });

    // Legacy local numbers without "+" must NOT be assumed to be Turkish.
    assert.deepEqual(buildWhatsAppHref('05551112233', 'Merhaba'), { href: null, phoneIssue: 'no_country_code' });
    assert.deepEqual(buildWhatsAppHref('5551112233', 'Merhaba'), { href: null, phoneIssue: 'no_country_code' });
    assert.deepEqual(inspectWhatsAppPhone('05551112233'), { ok: false, issue: 'no_country_code' });

    assert.deepEqual(buildWhatsAppHref('+90123', 'Merhaba'), { href: null, phoneIssue: 'invalid' });
    assert.deepEqual(buildWhatsAppHref('+12345678901234567890', 'Merhaba'), { href: null, phoneIssue: 'invalid' });
    assert.deepEqual(inspectWhatsAppPhone('+90abc'), { ok: false, issue: 'invalid' });

    // Very long messages stay within safe URL bounds without throwing.
    const huge = buildWhatsAppHref('+905551112233', 'а'.repeat(5000));
    assert.equal(huge.phoneIssue, null);
    assert.ok(huge.href.startsWith('https://web.whatsapp.com/send?phone=905551112233&text='));
    assert.ok(huge.href.length <= 8000);
});

test('suggestLanguageForNationality maps country names across locales and codes without false positives', () => {
    assert.equal(suggestLanguageForNationality('Türkiye'), 'tr');
    assert.equal(suggestLanguageForNationality('Turkey'), 'tr');
    assert.equal(suggestLanguageForNationality('TR'), 'tr');

    assert.equal(suggestLanguageForNationality('Türkmenistan'), 'tk');
    assert.equal(suggestLanguageForNationality('Turkmenistan'), 'tk');
    assert.equal(suggestLanguageForNationality('Туркменистан'), 'tk');
    assert.equal(suggestLanguageForNationality('TM'), 'tk');

    for (const ruCountry of [
        'Rusya', 'Russia', 'Россия', 'Kazakistan', 'Kazakhstan', 'Казахстан',
        'Kırgızistan', 'Kyrgyzstan', 'Özbekistan', 'Uzbekistan', 'Tacikistan',
        'Tajikistan', 'Azerbaycan', 'Azerbaijan', 'Belarus', 'Beyaz Rusya',
        'Ukrayna', 'Ukraine', 'KZ', 'UZ', 'AZ', 'UA'
    ]) {
        assert.equal(suggestLanguageForNationality(ruCountry), 'ru', `expected ru for ${ruCountry}`);
    }

    for (const arCountry of [
        'Suriye', 'Syria', 'سوريا', 'Irak', 'Iraq', 'العراق', 'Mısır', 'Egypt', 'مصر',
        'Ürdün', 'Jordan', 'الأردن', 'Lübnan', 'Lebanon', 'Filistin', 'Palestine',
        'Suudi Arabistan', 'Saudi Arabia', 'Yemen', 'Fas', 'Morocco', 'Cezayir',
        'Algeria', 'Tunus', 'Tunisia', 'Libya', 'Sudan', 'Birleşik Arap Emirlikleri',
        'United Arab Emirates', 'Katar', 'Kuveyt', 'Bahreyn', 'Umman', 'Oman',
        'Moritanya', 'Somali', 'Cibuti', 'Komorlar', 'SY', 'EG', 'IQ'
    ]) {
        assert.equal(suggestLanguageForNationality(arCountry), 'ar', `expected ar for ${arCountry}`);
    }

    // Non-matching / tricky names must fall back to English (e.g. Romania must NOT match Oman).
    for (const enCountry of ['Germany', 'Almanya', 'Iran', 'İran', 'Romania', 'Romanya', 'Nigeria', '', null]) {
        assert.equal(suggestLanguageForNationality(enCountry), 'en', `expected en for ${enCountry}`);
    }
});

test('requirement labels cover all 5 languages while Göç and other items stay in Turkish', () => {
    for (const [code, labels] of Object.entries(REQUIREMENT_DOCUMENT_LABELS)) {
        for (const lang of MISSING_DOCUMENT_LANGUAGES) {
            assert.equal(typeof labels[lang], 'string', `${code}.${lang} must be string`);
            assert.ok(labels[lang].trim().length > 0, `${code}.${lang} must be non-empty`);
        }
    }

    assert.equal(getRequirementDocumentLabels('passport').en, 'Passport and Visa');
    assert.equal(getRequirementDocumentLabels('student_certificate').ru, 'Справка об обучении');
    assert.equal(getRequirementDocumentLabels('unknown_code'), null);

    assert.equal(
        resolveDocumentLabelForLanguage({ source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }, 'ar'),
        'جواز السفر والتأشيرة'
    );
    assert.equal(
        resolveDocumentLabelForLanguage({ source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' }, 'ar'),
        'AKTİF ÖĞRENCİ BELGESİ'
    );
    assert.equal(
        resolveDocumentLabelForLanguage({ source: 'other', label: 'Noter onaylı tercüme' }, 'ru'),
        'Noter onaylı tercüme'
    );
});
