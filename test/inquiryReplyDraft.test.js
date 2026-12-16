import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInquiryReplyDraft } from '../src/server/domain/inquiryReplyDraft.js';
import { buildInquiryDraft } from '../src/staff/inquiryWhatsAppDraft.js';

const LANGUAGES = ['tr', 'en', 'ru', 'tk', 'ar'];

const SYNTHETIC_IDENTIFIERS = {
    referenceNumbers: ['ITU-2345-6789'],
    studentNumbers: [],
    passportNumbers: []
};

const EMPTY_IDENTIFIERS = {
    referenceNumbers: [],
    studentNumbers: [],
    passportNumbers: []
};

function makeMatch(status) {
    return {
        found: true,
        application: { status }
    };
}

function extractDraftBody(text, language, message) {
    const skeleton = buildInquiryDraft({ language, message });
    const parts = skeleton.split('\n\n\n\n');
    assert.equal(parts.length, 2, 'skeleton has a single blank-line placeholder');
    const [prefix, suffix] = parts;

    assert.ok(text.startsWith(`${prefix}\n\n`), `${language} starts with greeting prefix`);
    assert.ok(text.endsWith(`\n\n${suffix}`), `${language} ends with closing suffix`);
    assert.equal(text.includes('\n\n\n\n'), false, `${language} has no leftover blank-line placeholder`);

    return text.slice(prefix.length + 2, text.length - suffix.length - 2);
}

function assertManualDraft(result, expectedReason, language, message) {
    assert.equal(result.kind, 'manual', `${language} ${expectedReason} kind`);
    assert.equal(result.reason, expectedReason, `${language} ${expectedReason} reason`);
    assert.equal(
        result.text,
        buildInquiryDraft({ language, message }),
        `${language} ${expectedReason} matches exact skeleton`
    );
}

test('buildInquiryReplyDraft returns manual ambiguous_match with exact skeleton across all 5 languages', () => {
    const message = 'ITU-2345-6789 and 2024123456';
    const identifiers = {
        referenceNumbers: ['ITU-2345-6789'],
        studentNumbers: ['2024123456'],
        passportNumbers: []
    };

    for (const language of LANGUAGES) {
        const defaultTopic = buildInquiryReplyDraft({
            language,
            message,
            identifiers,
            match: { ambiguous: true }
        });
        assertManualDraft(defaultTopic, 'ambiguous_match', language, message);

        const evenWithDirectTopic = buildInquiryReplyDraft({
            language,
            message,
            topic: 'immigration_missing_sms',
            identifiers,
            match: { ambiguous: true }
        });
        assertManualDraft(evenWithDirectTopic, 'ambiguous_match', language, message);
    }
});

test('buildInquiryReplyDraft handles topic_immigration_sms and topic_police without requiring a matched record', () => {
    const cases = [
        {
            topic: 'immigration_missing_sms',
            reason: 'topic_immigration_sms',
            message: 'Goc idaresinden eksik evrak mesaji geldi',
            trSnippets: ['Göç İdaresi', 'eksik belge bildirimi'],
            enSnippets: ['Migration Authority', 'missing documents']
        },
        {
            topic: 'police_document',
            reason: 'topic_police',
            message: 'Izin surem bitiyor polise ne gosterebilirim?',
            trSnippets: ['tebligat (başvuru teslim) belgesi'],
            enSnippets: ['notification (application submission) document']
        }
    ];

    for (const testCase of cases) {
        for (const match of [null, { found: false }, makeMatch('under_review')]) {
            for (const language of LANGUAGES) {
                const result = buildInquiryReplyDraft({
                    language,
                    message: testCase.message,
                    topic: testCase.topic,
                    identifiers: EMPTY_IDENTIFIERS,
                    match
                });

                assert.equal(result.kind, 'ready', `${testCase.topic} ${language} kind`);
                assert.equal(result.reason, testCase.reason, `${testCase.topic} ${language} reason`);

                const body = extractDraftBody(result.text, language, testCase.message);
                assert.ok(body.trim().length > 0, `${testCase.topic} ${language} non-empty body`);

                if (language === 'tr') {
                    for (const snippet of testCase.trSnippets) {
                        assert.ok(body.includes(snippet), `${testCase.topic} tr includes "${snippet}"`);
                    }
                } else if (language === 'en') {
                    for (const snippet of testCase.enSnippets) {
                        assert.ok(body.includes(snippet), `${testCase.topic} en includes "${snippet}"`);
                    }
                }
            }
        }
    }
});

test('buildInquiryReplyDraft returns ready drafts for type_correction and payment, and manual for duration_correction', () => {
    const readyCases = [
        {
            topic: 'type_correction',
            reason: 'topic_type_immutable',
            message: 'Basvuru turunu degistirebilir miyim?',
            trSnippet: 'başvuru türü',
            enSnippet: 'cannot be changed afterward'
        },
        {
            topic: 'payment',
            reason: 'topic_payment',
            message: 'Odemem hangi tarihte onaylandi?',
            trSnippet: 'Muhasebe',
            enSnippet: 'Accounting'
        }
    ];

    for (const testCase of readyCases) {
        for (const match of [null, { found: false }, makeMatch('under_review')]) {
            for (const language of LANGUAGES) {
                const result = buildInquiryReplyDraft({
                    language,
                    message: testCase.message,
                    topic: testCase.topic,
                    identifiers: SYNTHETIC_IDENTIFIERS,
                    match
                });
                assert.equal(result.kind, 'ready', `${testCase.topic} ${language} kind`);
                assert.equal(result.reason, testCase.reason, `${testCase.topic} ${language} reason`);
                const body = extractDraftBody(result.text, language, testCase.message);
                assert.ok(body.trim().length > 0);
                if (language === 'tr') assert.ok(body.includes(testCase.trSnippet));
                if (language === 'en') assert.ok(body.includes(testCase.enSnippet));
            }
        }
    }

    const durationMessage = '1 aylik secmisim nasil duzeltebilirim';
    for (const match of [null, { found: false }, makeMatch('under_review')]) {
        for (const language of LANGUAGES) {
            const result = buildInquiryReplyDraft({
                language,
                message: durationMessage,
                topic: 'duration_correction',
                identifiers: SYNTHETIC_IDENTIFIERS,
                match
            });
            assertManualDraft(result, 'needs_staff_topic', language, durationMessage);
        }
    }
});

test('buildInquiryReplyDraft returns draft_application for draft status and sets kind partial when topic is other', () => {
    const message = 'Basvurum nerede gorunuyor? ITU-2345-6789';
    const match = makeMatch('draft');

    for (const language of LANGUAGES) {
        const readyResult = buildInquiryReplyDraft({
            language,
            message,
            topic: 'forgot_number',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match
        });

        assert.equal(readyResult.kind, 'ready', `${language} draft ready kind`);
        assert.equal(readyResult.reason, 'draft_application', `${language} draft reason`);

        const body = extractDraftBody(readyResult.text, language, message);
        assert.ok(body.trim().length > 0, `${language} draft non-empty body`);
        if (language === 'tr') {
            assert.ok(body.includes('taslak'));
            assert.ok(body.includes('"Başvuruma Devam Et"'));
        } else if (language === 'en') {
            assert.ok(body.includes('draft'));
            assert.ok(body.includes('"Continue My Application"'));
        }

        const otherResult = buildInquiryReplyDraft({
            language,
            message,
            topic: 'other',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match
        });
        assert.equal(otherResult.kind, 'partial', `${language} draft other kind`);
        assert.equal(otherResult.reason, 'draft_application', `${language} draft other reason`);
        assert.equal(otherResult.text, readyResult.text, `${language} draft text identical`);

        const uploadOnDraft = buildInquiryReplyDraft({
            language,
            message: 'Sisteme yukleyemiyorum ITU numarasi lazim',
            topic: 'upload_problem',
            identifiers: EMPTY_IDENTIFIERS,
            match
        });
        assert.equal(uploadOnDraft.kind, 'ready', `${language} draft beats upload_problem kind`);
        assert.equal(uploadOnDraft.reason, 'draft_application', `${language} draft beats upload_problem reason`);
    }
});

test('buildInquiryReplyDraft handles cancel_request topic for active migration statuses vs under_review', () => {
    const message = 'Basvurumu iptal etmek istiyorum ITU-2345-6789';

    for (const activeStatus of ['sent_to_migration', 'migration_approved']) {
        for (const language of LANGUAGES) {
            const result = buildInquiryReplyDraft({
                language,
                message,
                topic: 'cancel_request',
                identifiers: SYNTHETIC_IDENTIFIERS,
                match: makeMatch(activeStatus)
            });

            assert.equal(result.kind, 'ready', `${activeStatus} ${language} kind`);
            assert.equal(result.reason, 'topic_cancel_active', `${activeStatus} ${language} reason`);

            const body = extractDraftBody(result.text, language, message);
            assert.ok(body.trim().length > 0, `${activeStatus} ${language} non-empty body`);
            if (language === 'tr') {
                assert.ok(body.includes('Göç İdaresi'));
                assert.ok(body.includes('silinmesine gerek yoktur'));
            } else if (language === 'en') {
                assert.ok(body.includes('Migration Authority'));
                assert.ok(body.includes('no need to delete'));
            }
        }
    }

    for (const language of LANGUAGES) {
        const manualResult = buildInquiryReplyDraft({
            language,
            message,
            topic: 'cancel_request',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match: makeMatch('under_review')
        });
        assertManualDraft(manualResult, 'needs_staff_topic', language, message);
    }
});

test('buildInquiryReplyDraft handles upload_problem topic with or without a matched application', () => {
    const message = 'Belgeleri yukleyemiyorum oturum kapandi ITU-2345-6789';

    for (const match of [null, { found: false }, makeMatch('under_review')]) {
        for (const language of LANGUAGES) {
            const result = buildInquiryReplyDraft({
                language,
                message,
                topic: 'upload_problem',
                identifiers: SYNTHETIC_IDENTIFIERS,
                match
            });

            assert.equal(result.kind, 'ready', `${language} upload kind`);
            assert.equal(result.reason, 'topic_upload', `${language} upload reason`);

            const body = extractDraftBody(result.text, language, message);
            assert.ok(body.trim().length > 0, `${language} upload non-empty body`);
            if (language === 'tr') {
                assert.ok(body.includes('oturum sona erer'));
                assert.ok(body.includes('"Başvurumu Sorgula"'));
            } else if (language === 'en') {
                assert.ok(body.includes('session ends'));
                assert.ok(body.includes('"Track my application"'));
            }
        }
    }
});

test('buildInquiryReplyDraft includes the formatted Istanbul date when migration forwarding date is asked', () => {
    const message = 'Başvurum hangi tarihte göç idaresine iletildi?';
    const result = buildInquiryReplyDraft({
        language: 'tr',
        message,
        topic: 'result_time',
        identifiers: EMPTY_IDENTIFIERS,
        match: {
            found: true,
            application: {
                status: 'sent_to_migration',
                updated_at: '2026-11-18 22:30:00'
            }
        }
    });
    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'status_migration');
    const body = extractDraftBody(result.text, 'tr', message);
    // 22:30 UTC is 01:30 the next day in Europe/Istanbul (19.11.2026).
    assert.ok(body.includes('19.11.2026 tarihinde'));
    assert.ok(body.includes('Göç İdaresi'));
});

test('buildInquiryReplyDraft returns status-based bodies and uses kind partial when topic is other', () => {
    const statusCases = [
        {
            status: 'resubmission_required',
            reason: 'status_resubmission',
            trAssert: (body) => {
                assert.ok(body.includes('yeniden yüklemeniz gereken belgeler'));
                assert.ok(body.includes('"Başvurumu Sorgula"'));
            },
            enAssert: (body) => {
                assert.ok(body.includes('upload again'));
                assert.ok(body.includes('"Track my application"'));
            }
        },
        {
            status: 'sent_to_migration',
            reason: 'status_migration',
            trAssert: (body) => {
                assert.ok(body.includes('Göç İdaresi'));
                assert.ok(body.includes('hızlandırma veya yavaşlatma'));
                assert.ok(body.includes('yetkisi bulunmamaktadır'));
            },
            enAssert: (body) => {
                assert.ok(body.includes('Migration Authority'));
                assert.ok(body.includes('speed up or slow down'));
            }
        },
        {
            status: 'submitted',
            reason: 'status_review',
            trAssert: (body) => {
                assert.ok(body.includes('inceleme aşamasındadır'));
                assert.ok(body.includes('Göç İdaresi'));
            },
            enAssert: (body) => {
                assert.ok(body.includes('being reviewed by our office'));
                assert.ok(body.includes('Migration Authority'));
            }
        },
        {
            status: 'under_review',
            reason: 'status_review',
            trAssert: (body) => assert.ok(body.includes('inceleme aşamasındadır')),
            enAssert: (body) => assert.ok(body.includes('being reviewed by our office'))
        },
        {
            status: 'approved_for_processing',
            reason: 'status_review',
            trAssert: (body) => assert.ok(body.includes('inceleme aşamasındadır')),
            enAssert: (body) => assert.ok(body.includes('being reviewed by our office'))
        }
    ];

    const message = 'Basvuru durumum nedir? ITU-2345-6789';

    for (const statusCase of statusCases) {
        const match = makeMatch(statusCase.status);

        for (const language of LANGUAGES) {
            const readyResult = buildInquiryReplyDraft({
                language,
                message,
                topic: 'result_time',
                identifiers: SYNTHETIC_IDENTIFIERS,
                match
            });
            assert.equal(readyResult.kind, 'ready', `${statusCase.status} ${language} ready kind`);
            assert.equal(readyResult.reason, statusCase.reason, `${statusCase.status} ${language} reason`);

            const body = extractDraftBody(readyResult.text, language, message);
            assert.ok(body.trim().length > 0, `${statusCase.status} ${language} non-empty body`);
            if (language === 'tr') statusCase.trAssert(body);
            if (language === 'en') statusCase.enAssert(body);

            const otherResult = buildInquiryReplyDraft({
                language,
                message,
                topic: 'other',
                identifiers: SYNTHETIC_IDENTIFIERS,
                match
            });
            assert.equal(otherResult.kind, 'partial', `${statusCase.status} ${language} other kind`);
            assert.equal(otherResult.reason, statusCase.reason, `${statusCase.status} ${language} other reason`);
            assert.equal(otherResult.text, readyResult.text, `${statusCase.status} ${language} other text matches`);

            const omittedTopicResult = buildInquiryReplyDraft({
                language,
                message,
                identifiers: SYNTHETIC_IDENTIFIERS,
                match
            });
            assert.deepEqual(omittedTopicResult, otherResult, `${statusCase.status} ${language} defaults topic to other`);
        }
    }
});

test('buildInquiryReplyDraft returns the PTT delivery reply for migration_approved in all 5 languages', () => {
    const message = 'Son durum nedir? ITU-2345-6789';
    const pageNames = {
        tr: '"Başvurumu Sorgula"',
        en: '"Track my application"',
        ru: '«Проверить статус заявки»',
        tk: '«Arzamyň ýagdaýyny barla»',
        ar: '«تتبّع طلبي»'
    };

    for (const language of LANGUAGES) {
        const result = buildInquiryReplyDraft({
            language,
            message,
            topic: 'result_time',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match: makeMatch('migration_approved')
        });
        assert.equal(result.kind, 'ready', `${language} kind`);
        assert.equal(result.reason, 'status_migration_approved', `${language} reason`);
        const body = extractDraftBody(result.text, language, message);
        assert.ok(body.includes('PTT'), `${language} mentions PTT`);
        assert.ok(body.includes(pageNames[language]), `${language} names the tracking page`);

        const other = buildInquiryReplyDraft({
            language,
            message,
            topic: 'other',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match: makeMatch('migration_approved')
        });
        assert.equal(other.kind, 'partial', `${language} other topic is partial`);
        assert.equal(other.reason, 'status_migration_approved');
    }
});

test('buildInquiryReplyDraft returns manual forgot_wrong_contact before draft, not-found, and no-identifier replies', () => {
    const message = 'E-posta yanlış girildiği için başvuru numarama ulaşamıyorum';
    const matches = [null, { found: false }, makeMatch('draft'), makeMatch('under_review')];

    for (const match of matches) {
        for (const identifiers of [EMPTY_IDENTIFIERS, SYNTHETIC_IDENTIFIERS]) {
            for (const language of LANGUAGES) {
                const result = buildInquiryReplyDraft({ language, message, topic: 'forgot_number', identifiers, match });
                assertManualDraft(result, 'forgot_wrong_contact', language, message);
            }
        }
    }

    // Without a wrong-contact mention the existing behavior is unchanged.
    const plain = buildInquiryReplyDraft({
        language: 'en',
        message: 'I forgot my application number',
        topic: 'forgot_number',
        identifiers: EMPTY_IDENTIFIERS,
        match: null
    });
    assert.equal(plain.reason, 'no_identifier');
});

test('buildInquiryReplyDraft upload reply advises checking numbers and uploading PDFs one by one', () => {
    const message = 'Belgeleri yukleyemiyorum ITU-2345-6789';
    const markers = {
        tr: ['öğrenci numaranızı', 'tek tek'],
        en: ['student number are correct', 'one by one'],
        ru: ['по одному'],
        tk: ['birin-birin'],
        ar: ['واحداً تلو الآخر']
    };
    for (const language of LANGUAGES) {
        const result = buildInquiryReplyDraft({
            language,
            message,
            topic: 'upload_problem',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match: null
        });
        const body = extractDraftBody(result.text, language, message);
        for (const marker of markers[language]) {
            assert.ok(body.includes(marker), `${language} upload body includes ${marker}`);
        }
    }
});

test('buildInquiryReplyDraft returns manual status_needs_staff for completed, rejected, and cancelled', () => {
    const message = 'Son durum nedir? ITU-2345-6789';

    for (const status of ['completed', 'rejected', 'cancelled']) {
        for (const topic of ['result_time', 'other']) {
            for (const language of LANGUAGES) {
                const result = buildInquiryReplyDraft({
                    language,
                    message,
                    topic,
                    identifiers: SYNTHETIC_IDENTIFIERS,
                    match: makeMatch(status)
                });
                assertManualDraft(result, 'status_needs_staff', language, message);
            }
        }
    }
});

test('buildInquiryReplyDraft returns partial application_not_found and no_identifier across all 5 languages', () => {
    const notFoundMessage = 'Status for ITU-2345-6789?';
    const noIdMessage = 'Merhaba, ikamet basvurum ne durumda?';

    const identifierVariants = [
        { referenceNumbers: ['ITU-2345-6789'], studentNumbers: [], passportNumbers: [] },
        { referenceNumbers: [], studentNumbers: ['2024123456'], passportNumbers: [] },
        { referenceNumbers: [], studentNumbers: [], passportNumbers: ['AB1234567'] }
    ];

    for (const language of LANGUAGES) {
        for (const match of [{ found: false }, null]) {
            for (const identifiers of identifierVariants) {
                const notFoundResult = buildInquiryReplyDraft({
                    language,
                    message: notFoundMessage,
                    topic: 'result_time',
                    identifiers,
                    match
                });

                assert.equal(notFoundResult.kind, 'partial', `${language} application_not_found kind`);
                assert.equal(notFoundResult.reason, 'application_not_found', `${language} application_not_found reason`);
                const notFoundBody = extractDraftBody(notFoundResult.text, language, notFoundMessage);
                assert.ok(notFoundBody.trim().length > 0, `${language} application_not_found non-empty body`);
                if (language === 'tr') {
                    assert.ok(notFoundBody.includes('eşleşen bir başvuru bulunamadı'));
                } else if (language === 'en') {
                    assert.ok(notFoundBody.includes('No application matching the number you shared was found'));
                }
            }

            const noIdResult = buildInquiryReplyDraft({
                language,
                message: noIdMessage,
                topic: 'result_time',
                identifiers: EMPTY_IDENTIFIERS,
                match
            });

            assert.equal(noIdResult.kind, 'partial', `${language} no_identifier kind`);
            assert.equal(noIdResult.reason, 'no_identifier', `${language} no_identifier reason`);
            const noIdBody = extractDraftBody(noIdResult.text, language, noIdMessage);
            assert.ok(noIdBody.trim().length > 0, `${language} no_identifier non-empty body`);
            if (language === 'tr') {
                assert.ok(noIdBody.includes('Başvurumu Sorgula'));
                assert.ok(noIdBody.includes('ITU başvuru numaranızı veya öğrenci numaranızı paylaşın'));
            } else if (language === 'en') {
                assert.ok(noIdBody.includes('Track my application'));
                assert.ok(noIdBody.includes('Please share your ITU application number or student number'));
            }
        }

        const omittedResult = buildInquiryReplyDraft({
            language,
            message: noIdMessage
        });
        assert.equal(omittedResult.kind, 'partial', `${language} omitted kind`);
        assert.equal(omittedResult.reason, 'no_identifier', `${language} omitted reason`);
        assert.ok(extractDraftBody(omittedResult.text, language, noIdMessage).trim().length > 0);
    }
});

test('buildInquiryReplyDraft normalizes language case and falls back to English for unknown, empty, or missing language', () => {
    const message = 'Status check ITU-2345-6789';

    for (const language of LANGUAGES) {
        const lower = buildInquiryReplyDraft({
            language,
            message,
            topic: 'result_time',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match: makeMatch('submitted')
        });
        const upper = buildInquiryReplyDraft({
            language: ` ${language.toUpperCase()} `,
            message,
            topic: 'result_time',
            identifiers: SYNTHETIC_IDENTIFIERS,
            match: makeMatch('submitted')
        });
        assert.deepEqual(upper, lower, `${language} trimmed uppercase matches lowercase`);
    }

    const expectedReady = buildInquiryReplyDraft({
        language: 'en',
        message,
        topic: 'result_time',
        identifiers: SYNTHETIC_IDENTIFIERS,
        match: makeMatch('sent_to_migration')
    });
    const expectedNoId = buildInquiryReplyDraft({
        language: 'en',
        message,
        identifiers: EMPTY_IDENTIFIERS,
        match: { found: false }
    });
    const expectedManual = buildInquiryReplyDraft({
        language: 'en',
        message,
        identifiers: SYNTHETIC_IDENTIFIERS,
        match: { ambiguous: true }
    });

    for (const unknownLang of ['de', 'fr', '', '   ', null, undefined]) {
        assert.deepEqual(
            buildInquiryReplyDraft({
                language: unknownLang,
                message,
                topic: 'result_time',
                identifiers: SYNTHETIC_IDENTIFIERS,
                match: makeMatch('sent_to_migration')
            }),
            expectedReady
        );
        assert.deepEqual(
            buildInquiryReplyDraft({
                language: unknownLang,
                message,
                identifiers: EMPTY_IDENTIFIERS,
                match: { found: false }
            }),
            expectedNoId
        );
        assert.deepEqual(
            buildInquiryReplyDraft({
                language: unknownLang,
                message,
                identifiers: SYNTHETIC_IDENTIFIERS,
                match: { ambiguous: true }
            }),
            expectedManual
        );
    }
});

test('buildInquiryReplyDraft is deterministic, preserves quoting/truncation rules, and ignores personal fields', () => {
    const longWords = Array.from({ length: 60 }, (_, idx) => `word${String(idx).padStart(5, '0')}`).join(' ');
    const dirtyMessage = `  ${longWords}\u0007\n\n$& $$ {message}  `;
    const matchWithPersonalFields = {
        found: true,
        application: {
            status: 'under_review',
            updated_at: '2026-12-10T10:00:00.000Z',
            full_name: 'Synthetic Person Name',
            phone: '+905051234567'
        }
    };

    const first = buildInquiryReplyDraft({
        language: 'en',
        message: dirtyMessage,
        topic: 'result_time',
        identifiers: SYNTHETIC_IDENTIFIERS,
        match: matchWithPersonalFields
    });
    const second = buildInquiryReplyDraft({
        language: 'en',
        message: dirtyMessage,
        topic: 'result_time',
        identifiers: SYNTHETIC_IDENTIFIERS,
        match: matchWithPersonalFields
    });

    assert.deepEqual(first, second);
    assert.equal(first.kind, 'ready');
    assert.equal(first.reason, 'status_review');
    assert.equal(first.text.includes('Synthetic Person Name'), false);
    assert.equal(first.text.includes('+905051234567'), false);

    const quotedMatch = first.text.match(/“([^”]+)”/u);
    assert.ok(quotedMatch);
    assert.ok(quotedMatch[1].endsWith('…'));
    assert.ok(quotedMatch[1].length <= 401);
});

test('immigration_missing_sms without an explicit Migration Authority mention routes to portal resubmission or upload', () => {
    const message = 'Merhaba öğrenci no:20269999 için eksik belgelerimi nasıl yükleyebilirim?';
    for (const language of LANGUAGES) {
        const resubmission = buildInquiryReplyDraft({
            language,
            message,
            topic: 'immigration_missing_sms',
            identifiers: EMPTY_IDENTIFIERS,
            match: makeMatch('resubmission_required')
        });
        assert.equal(resubmission.kind, 'ready', `${language} resubmission kind`);
        assert.equal(resubmission.reason, 'status_resubmission', `${language} resubmission reason`);

        const upload = buildInquiryReplyDraft({
            language,
            message,
            topic: 'immigration_missing_sms',
            identifiers: EMPTY_IDENTIFIERS,
            match: makeMatch('under_review')
        });
        assert.equal(upload.reason, 'topic_upload', `${language} upload reason`);
    }
});

test('immigration_missing_sms keeps explicit Migration Authority wording even on resubmission_required', () => {
    const message = 'Göç İdaresi eksik evrak mesajı geldi';
    for (const language of LANGUAGES) {
        const result = buildInquiryReplyDraft({
            language,
            message,
            topic: 'immigration_missing_sms',
            identifiers: EMPTY_IDENTIFIERS,
            match: makeMatch('resubmission_required')
        });
        assert.equal(result.reason, 'topic_immigration_sms', `${language} reason`);
    }
});
