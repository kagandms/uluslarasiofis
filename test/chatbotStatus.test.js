import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PUBLIC_MESSAGES, SESSION3_MESSAGES } from '../src/public/i18n/messages.js';
import { CHATBOT_LANGUAGES } from '../src/server/domain/chatbotKnowledge.js';
import { buildChatbotSystemPrompt } from '../src/server/domain/chatbotPrompt.js';
import {
    APPLICATION_STATUS_LABELS,
    CHATBOT_STATUS_FIXED_TEXTS,
    extractStatusFromSummaryReply,
    formatIstanbulDate,
    getChatbotStatusFixedText,
    renderStatusSummary
} from '../src/server/domain/chatbotStatusText.js';

const EXPECTED_STATUSES = [
    'draft',
    'submitted',
    'under_review',
    'resubmission_required',
    'approved_for_processing',
    'sent_to_migration',
    'migration_approved',
    'completed',
    'cancelled',
    'rejected'
];

test('APPLICATION_STATUS_LABELS maps every application status in all five portal languages', () => {
    for (const language of CHATBOT_LANGUAGES) {
        assert.deepEqual(Object.keys(APPLICATION_STATUS_LABELS[language]).sort(), [...EXPECTED_STATUSES].sort());
        for (const status of EXPECTED_STATUSES) {
            assert.equal(typeof APPLICATION_STATUS_LABELS[language][status], 'string');
            assert.ok(APPLICATION_STATUS_LABELS[language][status].trim().length > 0);
        }
    }
});

const TRACKING_PAGE_NAMES = Object.freeze({
    tr: '"Başvurumu Sorgula"',
    en: '"Track my application"',
    ru: '«Проверить статус заявки»',
    tk: '«Arzamyň ýagdaýyny barla»',
    ar: '«تتبّع طلبي»'
});

test('renderStatusSummary renders fixed templates with status label, document counts, and the localized tracking page name in all five languages', () => {
    const sampleResult = {
        found: true,
        application: {
            status: 'resubmission_required',
            application_type: 'renewal',
            created_at: '2026-10-01T08:00:00.000Z',
            updated_at: '2026-10-02T09:00:00.000Z',
            submitted_at: '2026-10-01T09:00:00.000Z'
        },
        documents: [
            { code: 'passport', label_key: 'documentPassport', required: true, status: 'approved' },
            { code: 'visa', label_key: 'documentVisa', required: false, status: 'not_uploaded' },
            { code: 'health_insurance', label_key: 'documentHealthInsurance', required: true, status: 'waiting_review' },
            { code: 'uets', label_key: 'documentUets', required: true, status: 'under_review' },
            {
                code: 'student_certificate',
                label_key: 'documentStudentCertificate',
                required: true,
                status: 'resubmission_required',
                student_message: 'PRIVATE-STAFF-NOTE-123'
            },
            { code: 'residence_card', label_key: 'documentResidenceCard', required: true, status: 'contact_office' }
        ]
    };

    for (const language of CHATBOT_LANGUAGES) {
        const summary = renderStatusSummary(sampleResult, language);
        assert.ok(summary.includes(APPLICATION_STATUS_LABELS[language].resubmission_required));
        assert.ok(summary.includes('1'), `${language} should include 1 approved`);
        assert.ok(summary.includes('2'), `${language} should include 2 waiting/under review`);
        assert.ok(summary.includes('2'), `${language} should include 2 needing action`);
        assert.ok(summary.includes(TRACKING_PAGE_NAMES[language]), `${language} should name the tracking page`);
        assert.ok(!summary.includes('/basvuru'), `${language} must not expose raw internal paths`);
        assert.equal(summary.includes('PRIVATE-STAFF-NOTE-123'), false);
        assert.equal(summary.includes('resubmission_required'), false);
        assert.ok(summary.length <= 1200);
    }

    assert.equal(renderStatusSummary(sampleResult, 'de'), renderStatusSummary(sampleResult, 'tr'));
});

test('renderStatusSummary maps every known status and falls back safely for unknown or prototype status strings', () => {
    for (const language of CHATBOT_LANGUAGES) {
        for (const status of EXPECTED_STATUSES) {
            const summary = renderStatusSummary({
                found: true,
                application: { status },
                documents: []
            }, language);
            assert.ok(summary.includes(APPLICATION_STATUS_LABELS[language][status]));
            assert.ok(summary.includes(TRACKING_PAGE_NAMES[language]));
            assert.ok(!summary.includes('/basvuru'));
        }

        for (const unknownStatus of ['unexpected_future_status', '__proto__', 'toString', 'constructor', null, 42]) {
            const summary = renderStatusSummary({
                found: true,
                application: { status: unknownStatus },
                documents: [{ code: 'passport', status: 'approved' }]
            }, language);
            assert.equal(summary, CHATBOT_STATUS_FIXED_TEXTS.unknownStatus[language]);
            assert.ok(summary.includes(TRACKING_PAGE_NAMES[language]));
            assert.ok(!summary.includes('/basvuru'));
            if (typeof unknownStatus === 'string') {
                assert.equal(summary.includes(unknownStatus), false);
            }
        }
    }
});

test('renderStatusSummary returns fixed localized not-found and multi-reference texts and never leaks sensitive fields', () => {
    for (const language of CHATBOT_LANGUAGES) {
        assert.equal(
            renderStatusSummary({ found: false, application: null, documents: [] }, language),
            getChatbotStatusFixedText('notFound', language)
        );
        assert.equal(renderStatusSummary(null, language), getChatbotStatusFixedText('notFound', language));
        assert.ok(getChatbotStatusFixedText('multipleReferences', language).length > 10);

        const rejectedWithCanaries = {
            found: true,
            application: {
                status: 'rejected',
                application_type: 'CANARY-TYPE',
                rejection_reason: 'CANARY-REJECTION-REASON',
                first_name: 'CANARY-FIRST-NAME',
                passport_number: 'CANARY-PASSPORT',
                student_number: 'CANARY-STUDENT',
                reference_number: 'ITU-7K9M-4X2P'
            },
            documents: [
                {
                    code: 'passport',
                    status: 'resubmission_required',
                    student_message: 'CANARY-DOC-MESSAGE'
                }
            ]
        };

        const summary = renderStatusSummary(rejectedWithCanaries, language);
        for (const canary of [
            'CANARY-TYPE',
            'CANARY-REJECTION-REASON',
            'CANARY-FIRST-NAME',
            'CANARY-PASSPORT',
            'CANARY-STUDENT',
            'ITU-7K9M-4X2P',
            'CANARY-DOC-MESSAGE'
        ]) {
            assert.equal(summary.includes(canary), false, `${language} summary leaked ${canary}`);
        }
    }
});

test('buildChatbotSystemPrompt instructs the model to ask for ITU-XXXX-XXXX and never guess a status', () => {
    const prompt = buildChatbotSystemPrompt('tr');
    assert.match(prompt, /ITU-XXXX-XXXX/);
    assert.match(prompt, /never guess/i);
});

test('formatIstanbulDate formats ISO-8601 and SQLite UTC timestamps as DD.MM.YYYY in Europe/Istanbul', () => {
    assert.equal(formatIstanbulDate('2026-11-27T10:00:00.000Z'), '27.11.2026');
    assert.equal(formatIstanbulDate('2026-11-27 10:00:00'), '27.11.2026');
    // 22:30 UTC on the 27th is already the 28th in Istanbul (UTC+3).
    assert.equal(formatIstanbulDate('2026-11-27T22:30:00Z'), '28.11.2026');
    assert.equal(formatIstanbulDate('2026-11-27 22:30:00'), '28.11.2026');
    assert.equal(formatIstanbulDate('2026-12-31T21:00:00.000Z'), '01.01.2027');
    for (const invalid of [null, undefined, '', '   ', 'not-a-date', '2026-13-45T00:00:00Z', 20261127, {}]) {
        assert.equal(formatIstanbulDate(invalid), null, String(invalid));
    }
});

test('renderStatusSummary appends the localized last-updated date only when updated_at is valid', () => {
    const expectedPhrases = {
        tr: 'Son güncelleme: 27.11.2026.',
        en: 'Last updated: 27.11.2026.',
        ru: 'Последнее обновление: 27.11.2026.',
        tk: 'Soňky täzelenme: 27.11.2026.',
        ar: 'آخر تحديث: 27.11.2026.'
    };
    for (const language of CHATBOT_LANGUAGES) {
        for (const updatedAt of ['2026-11-27T10:00:00.000Z', '2026-11-27 10:00:00']) {
            const withDate = renderStatusSummary({
                found: true,
                application: { status: 'under_review', updated_at: updatedAt },
                documents: []
            }, language);
            assert.ok(withDate.includes(expectedPhrases[language]), `${language} ${updatedAt}`);
            assert.ok(withDate.includes(APPLICATION_STATUS_LABELS[language].under_review));
            assert.ok(!withDate.includes('/basvuru'));
            assert.equal(extractStatusFromSummaryReply(withDate, language), 'under_review');
        }

        const baseline = renderStatusSummary({
            found: true,
            application: { status: 'under_review' },
            documents: []
        }, language);
        for (const missing of [undefined, null, '', 'garbage']) {
            const summary = renderStatusSummary({
                found: true,
                application: { status: 'under_review', updated_at: missing },
                documents: []
            }, language);
            assert.equal(summary, baseline, `${language} ${String(missing)}`);
        }
        assert.ok(!baseline.includes('27.11.2026'));
        assert.equal(extractStatusFromSummaryReply(baseline, language), 'under_review');
    }
});

const NOTIFICATION_TIPS = {
    tr: 'Başvurunuz Göç İdaresine iletilince, Göç İdaresi onaylayınca veya bir belgeyi yeniden yüklemeniz gerekince size kendiliğinden e-posta göndeririz.',
    en: 'We automatically e-mail you when your application is forwarded to the Migration Authority, when the Migration Authority approves it, or when you need to upload a document again.',
    ru: 'Мы автоматически отправим вам письмо, когда заявка будет передана в Миграционное управление, когда управление её одобрит или когда нужно будет повторно загрузить документ.',
    tk: 'Arzaňyz Migrasiýa edarasyna iberilende, Migrasiýa edarasy ony tassyklanda ýa-da resminamany täzeden ýüklemeli bolanyňyzda size awtomatik e-poçta ibereris.',
    ar: 'نرسل إليك بريدًا إلكترونيًا تلقائيًا عند إرسال طلبك إلى إدارة الهجرة، وعند موافقة إدارة الهجرة عليه، وعندما تحتاج إلى رفع مستند مرة أخرى.'
};

test('renderStatusSummary ends in-progress statuses with the e-mail notice in all five languages and omits it for other statuses', () => {
    const inProgress = ['submitted', 'under_review', 'approved_for_processing', 'sent_to_migration'];
    const noTip = ['draft', 'completed', 'cancelled', 'rejected'];
    for (const language of CHATBOT_LANGUAGES) {
        for (const status of inProgress) {
            for (const updated_at of [undefined, '2026-11-27T10:00:00.000Z']) {
                const summary = renderStatusSummary({
                    found: true,
                    application: { status, updated_at },
                    documents: []
                }, language);
                assert.ok(summary.endsWith(NOTIFICATION_TIPS[language]), `${language} ${status}`);
                assert.equal(extractStatusFromSummaryReply(summary, language), status, `${language} ${status}`);
            }
        }
        for (const status of noTip) {
            if (!Object.hasOwn(APPLICATION_STATUS_LABELS[language], status)) continue;
            const summary = renderStatusSummary({
                found: true,
                application: { status },
                documents: []
            }, language);
            assert.ok(!summary.includes(NOTIFICATION_TIPS[language]), `${language} ${status}`);
        }
    }
});

test('renderStatusSummary puts the notification tip after the migration missing-documents notice', () => {
    const summary = renderStatusSummary({
        found: true,
        application: {
            status: 'sent_to_migration',
            migration_missing_documents: true,
            migration_missing_deadline: '2026-12-05'
        },
        documents: []
    }, 'en');
    const baseline = renderStatusSummary({
        found: true,
        application: { status: 'sent_to_migration' },
        documents: []
    }, 'en');
    const baselineWithoutTip = baseline.slice(0, baseline.length - NOTIFICATION_TIPS.en.length - 1);
    assert.ok(summary.startsWith(baselineWithoutTip));
    assert.ok(summary.length > baseline.length, 'missing-documents notice is present');
    assert.ok(summary.endsWith(` ${NOTIFICATION_TIPS.en}`));
    assert.equal(summary.split(NOTIFICATION_TIPS.en).length, 2, 'tip appears exactly once');
});

test('renderStatusSummary keeps the migration missing-documents notice after the last-updated date', () => {
    const summary = renderStatusSummary({
        found: true,
        application: {
            status: 'sent_to_migration',
            updated_at: '2026-11-27T10:00:00.000Z',
            migration_missing_documents: true,
            migration_missing_deadline: '2026-12-05'
        },
        documents: []
    }, 'en');
    assert.ok(summary.includes('Last updated: 27.11.2026.'));
    assert.ok(summary.includes('Deadline: 05.12.2026'));
    assert.ok(summary.indexOf('Last updated') < summary.indexOf('Deadline'));
    assert.equal(extractStatusFromSummaryReply(summary, 'en'), 'sent_to_migration');
});

const PTT_MARKERS = Object.freeze({ tr: 'PTT', en: 'PTT', ru: 'PTT', tk: 'PTT', ar: 'PTT' });

test('renderStatusSummary adds the PTT delivery next step for migration_approved and stays parseable', () => {
    for (const language of CHATBOT_LANGUAGES) {
        const summary = renderStatusSummary({
            found: true,
            application: { status: 'migration_approved', updated_at: '2026-11-27T10:00:00.000Z' },
            documents: []
        }, language);
        assert.ok(summary.includes(PTT_MARKERS[language]), `${language} mentions PTT`);
        assert.ok(summary.includes(TRACKING_PAGE_NAMES[language]));
        assert.equal(extractStatusFromSummaryReply(summary, language), 'migration_approved', language);
        assert.ok(summary.length <= 1200);
    }
});

test('renderStatusSummary names open requested documents and counts resubmissions without leaking free-text notes', () => {
    const messages = { ...SESSION3_MESSAGES.tr, ...PUBLIC_MESSAGES.tr };
    assert.equal(typeof messages.documentPassport, 'string');
    const result = {
        found: true,
        application: {
            status: 'under_review',
            missingDocuments: {
                documents: [{ label: 'Sentetik Belge A' }, { label: 'Sentetik Belge A' }, { label: 'Sentetik Belge B', code: 'x' }],
                deadline: '2026-12-05'
            }
        },
        documents: [
            { code: 'passport', label_key: 'documentPassport', required: true, status: 'resubmission_required', student_message: 'PRIVATE-STAFF-NOTE-456' },
            { code: 'visa', label_key: 'documentVisa', required: false, status: 'approved' }
        ]
    };

    const tr = renderStatusSummary(result, 'tr');
    assert.ok(tr.includes('Sentetik Belge A, Sentetik Belge B'));
    assert.equal(tr.split('Sentetik Belge A').length, 2, 'duplicate labels collapse');
    assert.ok(tr.includes('Son tarih: 05.12.2026'));
    assert.ok(tr.includes('Yeniden yüklemeniz istenen belge sayısı: 1'));
    assert.ok(tr.includes(messages.documentPassport));
    assert.equal(tr.includes('PRIVATE-STAFF-NOTE-456'), false);
    assert.ok(tr.endsWith(NOTIFICATION_TIPS.tr));
    assert.equal(extractStatusFromSummaryReply(tr, 'tr'), 'under_review');

    for (const language of CHATBOT_LANGUAGES) {
        const summary = renderStatusSummary(result, language);
        assert.ok(summary.includes('Sentetik Belge B'), language);
        assert.ok(summary.includes('05.12.2026'), language);
        assert.ok(summary.length <= 1200, `${language} within reply limit`);
        assert.equal(extractStatusFromSummaryReply(summary, language), 'under_review');
    }

    // Without requested documents the summary is unchanged.
    const plain = renderStatusSummary({ found: true, application: { status: 'under_review' }, documents: [] }, 'tr');
    assert.equal(plain.includes('Ofisin sizden istediği'), false);
    assert.equal(plain.includes('Yeniden yüklemeniz'), false);
});

test('notFound text carries a privacy-safe draft-continue hint in all 5 languages without claiming a draft exists', () => {
    const hints = {
        tr: 'Başvuruma Devam Et',
        en: 'Continue My Application',
        ru: 'Продолжить заявку',
        tk: 'Arzama dowam et',
        ar: 'متابعة طلبي'
    };
    for (const language of ['tr', 'en', 'ru', 'tk', 'ar']) {
        const text = getChatbotStatusFixedText('notFound', language);
        assert.ok(text.includes(hints[language]), `${language} mentions the continue page`);
        assert.equal(/\bdraft\b|taslak|черновик/iu.test(text), false, `${language} does not mention a draft`);
    }
});
