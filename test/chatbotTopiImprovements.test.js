import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    CHATBOT_LANGUAGES,
    readKnowledge
} from '../src/server/domain/chatbotKnowledge.js';
import {
    buildChatbotSystemPrompt,
    getChatbotFixedText
} from '../src/server/domain/chatbotPrompt.js';
import {
    isDocumentChangeOrEditQuestion,
    isInvalidReferenceOrStudentNumberAttempt,
    isMissingDocumentNoticeQuestion,
    isPhysicalTrackingCodeAttempt,
    isStatusQuestionWithoutReference
} from '../src/server/routes/chatbotRoutes.js';
import worker from '../src/server/worker.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';
import { createFakeAiBinding } from './helpers/fakeAiBinding.js';

function createEnvironment(aiScript = { response: 'Genel yanıt.' }) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    const fakeAi = createFakeAiBinding(aiScript);
    return {
        database,
        fakeAi,
        environment: {
            DB: database,
            AI: fakeAi,
            APP_ENV: 'test'
        }
    };
}

function createChatRequest(body, address = '198.51.130.10') {
    return new Request('https://portal.test/api/public/chat', {
        method: 'POST',
        headers: {
            Origin: 'https://portal.test',
            'Content-Type': 'application/json',
            'CF-Connecting-IP': address
        },
        body: JSON.stringify(body)
    });
}

test('status without valid ITU number deterministically includes forgot_reference steps in TR and EN (and all languages)', async () => {
    const queriesByLanguage = {
        tr: 'Başvurum ne durumda?',
        en: 'What is my application status?',
        ru: 'Статус моей заявки?',
        tk: 'Arzamyň ýagdaýy nähili?',
        ar: 'ما حالة طلبي؟'
    };

    for (const [idx, language] of CHATBOT_LANGUAGES.entries()) {
        const { fakeAi, environment } = createEnvironment(() => {
            throw new Error(`Model must not be called for status-without-number (${language}).`);
        });
        const response = await worker.fetch(
            createChatRequest({
                language,
                messages: [{ role: 'user', content: queriesByLanguage[language] }]
            }, `198.51.131.${10 + idx}`),
            environment,
            {}
        );
        const payload = await response.json();

        assert.equal(response.status, 200);
        assert.equal(fakeAi.callCount, 0);
        assert.equal(payload.reply, getChatbotFixedText('statusNeedsReference', language));
        assert.ok(
            payload.reply.includes(readKnowledge('forgot_reference', language).text),
            `${language} statusNeedsReference must include forgot_reference knowledge text`
        );
        assert.ok(payload.reply.includes('ITU-XXXX-XXXX'));
    }

    assert.equal(isStatusQuestionWithoutReference('Başvurum ne oldu?'), true);
    assert.equal(isStatusQuestionWithoutReference('Where is my application?'), true);

    const trLikeEnv = createEnvironment(() => {
        throw new Error('Model must not be called for status-like TR query.');
    });
    const trLikeRes = await worker.fetch(
        createChatRequest({
            language: 'tr',
            messages: [{ role: 'user', content: 'Başvurum ne oldu?' }]
        }, '198.51.131.30'),
        trLikeEnv.environment,
        {}
    );
    const trLikePayload = await trLikeRes.json();
    assert.equal(trLikeRes.status, 200);
    assert.equal(trLikeEnv.fakeAi.callCount, 0);
    assert.ok(trLikePayload.reply.includes(readKnowledge('forgot_reference', 'tr').text));
    assert.ok(trLikePayload.reply.includes('Başvuru Numaramı Unuttum'));

    const enLikeEnv = createEnvironment(() => {
        throw new Error('Model must not be called for status-like EN query.');
    });
    const enLikeRes = await worker.fetch(
        createChatRequest({
            language: 'en',
            messages: [{ role: 'user', content: 'Where is my application?' }]
        }, '198.51.131.31'),
        enLikeEnv.environment,
        {}
    );
    const enLikePayload = await enLikeRes.json();
    assert.equal(enLikeRes.status, 200);
    assert.equal(enLikeEnv.fakeAi.callCount, 0);
    assert.ok(enLikePayload.reply.includes(readKnowledge('forgot_reference', 'en').text));
    assert.ok(enLikePayload.reply.includes('I Forgot My Application Number'));
});

test('invalid application number format or student number gets format example, where-to-find, and forgot_reference steps', async () => {
    assert.equal(isInvalidReferenceOrStudentNumberAttempt('ITU-1234-5678'), true);
    assert.equal(isInvalidReferenceOrStudentNumberAttempt('ITU-ABCD-EFGO'), true);
    assert.equal(isInvalidReferenceOrStudentNumberAttempt('220104567'), true);
    assert.equal(isInvalidReferenceOrStudentNumberAttempt('ITU-7K9M-4X2P'), false);

    // TR: student number instead of ITU reference gets format example, where-to-find, and forgot_reference steps
    const trEnv = createEnvironment(() => {
        throw new Error('Model must not be called for student number attempt.');
    });
    const trRes = await worker.fetch(
        createChatRequest({
            language: 'tr',
            messages: [{ role: 'user', content: 'Öğrenci numaram 220104567' }]
        }, '198.51.132.10'),
        trEnv.environment,
        {}
    );
    const trPayload = await trRes.json();
    assert.equal(trRes.status, 200);
    assert.equal(trEnv.fakeAi.callCount, 0);
    assert.equal(trPayload.reply, getChatbotFixedText('invalidReferenceFormat', 'tr'));
    assert.ok(trPayload.reply.includes('ITU-XXXX-XXXX'));
    assert.ok(trPayload.reply.includes('ITU-7K9M-4X2P'));
    assert.ok(trPayload.reply.includes('onay e-postanızda'));
    assert.ok(trPayload.reply.includes('başvuru belgenizde'));
    assert.ok(trPayload.reply.includes(readKnowledge('forgot_reference', 'tr').text));
    assert.deepEqual(trPayload.actions, []);

    // EN: student number instead of ITU reference
    const enEnv = createEnvironment(() => {
        throw new Error('Model must not be called for student number attempt.');
    });
    const enRes = await worker.fetch(
        createChatRequest({
            language: 'en',
            messages: [{ role: 'user', content: 'My student number is 220104567' }]
        }, '198.51.132.11'),
        enEnv.environment,
        {}
    );
    const enPayload = await enRes.json();
    assert.equal(enRes.status, 200);
    assert.equal(enEnv.fakeAi.callCount, 0);
    assert.equal(enPayload.reply, getChatbotFixedText('invalidReferenceFormat', 'en'));
    assert.ok(enPayload.reply.includes('ITU-XXXX-XXXX'));
    assert.ok(enPayload.reply.includes('ITU-7K9M-4X2P'));
    assert.ok(enPayload.reply.includes('confirmation e-mail'));
    assert.ok(enPayload.reply.includes('application document'));
    assert.ok(enPayload.reply.includes(readKnowledge('forgot_reference', 'en').text));
    assert.deepEqual(enPayload.actions, []);
});

test('third invalid reference or student number attempt in one conversation offers the question form and stops repeating format advice', async () => {
    const firstFormatReply = getChatbotFixedText('invalidReferenceFormat', 'en');
    const { fakeAi, environment } = createEnvironment(() => {
        throw new Error('Model must not be called on 3rd invalid attempt.');
    });

    const response = await worker.fetch(
        createChatRequest({
            language: 'en',
            messages: [
                { role: 'user', content: 'ITU-1234' },
                { role: 'assistant', content: firstFormatReply.slice(0, 500) },
                { role: 'user', content: '220104567' },
                { role: 'assistant', content: firstFormatReply.slice(0, 500) },
                { role: 'user', content: 'ITU-ABCD-EFGO' }
            ]
        }, '198.51.133.10'),
        environment,
        {}
    );
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(fakeAi.callCount, 0);
    assert.equal(payload.reply, getChatbotFixedText('invalidReferenceEscalation', 'en'));
    assert.deepEqual(payload.actions, [{ type: 'inquiry' }]);
    assert.equal(payload.reply.includes('ITU-XXXX-XXXX'), false);
    assert.equal(payload.reply.includes('ITU-7K9M-4X2P'), false);
    assert.equal(payload.reply.includes(readKnowledge('forgot_reference', 'en').text), false);
    assert.match(payload.reply, /question form/i);
});

test('escalation for missing documents, no reply from office, complaint, and reaching the office always includes the question form action', async () => {
    const cases = [
        { language: 'tr', content: 'Eksik belgem var, ne yapmalıyım?' },
        { language: 'en', content: 'My document is missing in the portal.' },
        { language: 'tr', content: 'Ofisten cevap yok, kimse dönüş yapmıyor.' },
        { language: 'en', content: 'There is no reply from the office.' },
        { language: 'tr', content: 'Başvuru süreciyle ilgili şikayetim var.' },
        { language: 'en', content: 'I have a complaint about my application.' },
        { language: 'tr', content: 'Ofise ulaşmak istiyorum.' },
        { language: 'en', content: 'I want to reach the office.' }
    ];

    for (const [idx, item] of cases.entries()) {
        const { fakeAi, environment } = createEnvironment(() => {
            throw new Error(`Model must not be called for deterministic escalation: ${item.content}`);
        });
        const response = await worker.fetch(
            createChatRequest({
                language: item.language,
                messages: [{ role: 'user', content: item.content }]
            }, `198.51.134.${10 + idx}`),
            environment,
            {}
        );
        const payload = await response.json();

        assert.equal(response.status, 200);
        assert.equal(fakeAi.callCount, 0);
        assert.deepEqual(payload.actions, [{ type: 'inquiry' }]);
        if (item.language === 'tr') {
            assert.match(payload.reply, /soru form/i);
        } else {
            assert.match(payload.reply, /question form/i);
        }
    }
});

test('bare transfer offer from model without handoff_to_office is converted to handoff reply with inquiry form action', async () => {
    const enEnv = createEnvironment({
        response: 'Would you like me to transfer you to the office?'
    });
    const enRes = await worker.fetch(
        createChatRequest({
            language: 'en',
            messages: [{ role: 'user', content: 'My situation is complicated.' }]
        }, '198.51.135.10'),
        enEnv.environment,
        {}
    );
    const enPayload = await enRes.json();

    assert.equal(enRes.status, 200);
    assert.deepEqual(enPayload.actions, [{ type: 'inquiry' }]);
    assert.match(enPayload.reply, /question form/i);
    assert.equal(enPayload.reply.includes('Would you like me to transfer'), false);

    const prompt = buildChatbotSystemPrompt('en');
    assert.match(prompt, /Never end with a bare question/i);
});

async function postTopiChat(language, content, address, aiScript) {
    const { fakeAi, environment } = createEnvironment(aiScript);
    const response = await worker.fetch(
        createChatRequest({ language, messages: [{ role: 'user', content }] }, address),
        environment,
        {}
    );
    const payload = await response.json();
    return { response, payload, fakeAi };
}

test('Topi item 1: decision-time questions get the processing_time knowledge with zero model calls', async () => {
    const cases = [
        ['tr', 'göç idaresine gönderildikten sonra kaç hafta sonra sonuçlanır'],
        ['tr', 'ne zaman kimlik çıkacak'],
        ['tr', '3 hafta önce gönderilmiş ne zaman gelir'],
        ['ar', 'ما اقصر مدة انتظار عند إدارة الهجرة؟'],
        ['ar', 'متى اعرف انه تمت الموافقة على طلبي؟'],
        ['en', 'How long does a residence permit decision take?']
    ];
    for (const [index, [language, content]] of cases.entries()) {
        const { fakeAi, payload, response } = await postTopiChat(language, content, `198.51.150.${10 + index}`);
        assert.equal(response.status, 200, content);
        assert.equal(fakeAi.callCount, 0, `${content} must not reach the model`);
        assert.equal(payload.reply, readKnowledge('processing_time', language).text, content);
    }
});

test('Topi item 1: processing_time states the 1-2 month estimate, the SMS notice, and the tracking note in all five languages', () => {
    const requiredMarkers = {
        tr: ['1 ila 2 ay arasında', 'SMS', 'Göç İdaresi', 'ITU', 'Başvurumu Takip Et'],
        en: ['within an estimated 1 to 2 months', 'SMS', 'Migration Authority', 'ITU', 'Track my application'],
        ru: ['от 1 до 2 месяцев', 'SMS', 'ITU', 'Проверить статус заявки'],
        tk: ['1 bilen 2 aý arasynda', 'SMS', 'ITU', 'Arzamyň ýagdaýyny barla'],
        ar: ['من شهر إلى شهرين', 'SMS', 'ITU', 'تتبّع طلبي']
    };
    for (const language of CHATBOT_LANGUAGES) {
        const text = readKnowledge('processing_time', language).text;
        for (const marker of requiredMarkers[language]) {
            assert.ok(text.includes(marker), `${language} processing_time must include "${marker}"`);
        }
    }
});

test('Topi item 2: dotted İTU and dotless ıtu references are normalized and reach the same status lookup as ITU-', async () => {
    const replies = [];
    const variants = ['ITU-A6ZG-HNVJ', 'İTU-A6ZG-HNVJ', 'ıtu-a6zg-hnvj'];
    for (const [index, content] of variants.entries()) {
        const { fakeAi, payload, response } = await postTopiChat('tr', content, `198.51.151.${10 + index}`);
        assert.equal(response.status, 200, content);
        assert.equal(fakeAi.callCount, 0, `${content} must be answered by the status lookup`);
        assert.notEqual(payload.reply, getChatbotFixedText('statusNeedsReference', 'tr'), content);
        replies.push(payload.reply);
    }
    assert.equal(replies[1], replies[0]);
    assert.equal(replies[2], replies[0]);
});

test('Topi item 3: physical ITU-YY tracking codes get an instant explanation in every language, with no model call', async () => {
    assert.equal(isPhysicalTrackingCodeAttempt('ITU-26-ACTV8D8'), true);
    assert.equal(isPhysicalTrackingCodeAttempt('İTU-26-ACTV8D8'), true);
    assert.equal(isPhysicalTrackingCodeAttempt('ITU-A6ZG-HNVJ'), false);
    assert.equal(isPhysicalTrackingCodeAttempt('Başvurum ne durumda?'), false);

    for (const [index, language] of CHATBOT_LANGUAGES.entries()) {
        const { fakeAi, payload, response } = await postTopiChat(language, 'ITU-26-ACTV8D8', `198.51.152.${10 + index}`);
        assert.equal(response.status, 200, language);
        assert.equal(fakeAi.callCount, 0, language);
        assert.equal(payload.reply, getChatbotFixedText('physicalTrackingCode', language), language);
        assert.deepEqual(payload.actions, [{ type: 'link', href: '/basvurum/', label_key: 'chatbotOpenTracking' }], language);
    }
});

test('Topi item 4: replacing a document or editing a submitted field never enters the document wizard', async () => {
    const cases = [
        ['ru', 'Как поменять документ'],
        ['ru', 'можно ли поменять неправильный документ'],
        ['tr', 'belge değiştir'],
        ['tr', 'yanlış belge yükledim'],
        ['en', 'I want edit my passport number'],
        ['tr', 'pasaport numaramı düzeltmek istiyorum']
    ];
    for (const [index, [language, content]] of cases.entries()) {
        const { fakeAi, payload, response } = await postTopiChat(language, content, `198.51.153.${10 + index}`);
        assert.equal(response.status, 200, content);
        assert.equal(fakeAi.callCount, 0, content);
        assert.equal(payload.reply.startsWith(getChatbotFixedText('documentChangeGuidance', language)), true, content);
        assert.equal(payload.reply.includes(readKnowledge('document_resubmission', language).text), true, content);
        assert.equal(payload.reply.includes(getChatbotFixedText('documentListIntro', language)), false, content);
        assert.deepEqual(payload.actions, [{ type: 'inquiry' }], content);
    }

    assert.equal(isDocumentChangeOrEditQuestion('Pasaport numaramı yanlış girdim, ne yapabilirim?'), false);
    assert.equal(isDocumentChangeOrEditQuestion('hangi belgeler gerekli?'), false);
});

test('Topi item 4b: an English portal label leaking into a non-English model reply is replaced with the localized fallback', async () => {
    const { payload, response } = await postTopiChat(
        'ru',
        'Как отправить заявку?',
        '198.51.155.10',
        { response: 'Для этого используйте (Home Page Question Form) на сайте.' }
    );
    assert.equal(response.status, 200);
    assert.equal(payload.reply.includes('Question Form'), false);
    assert.equal(payload.reply, getChatbotFixedText('fallback', 'ru'));
    assert.deepEqual(payload.actions, [{ type: 'inquiry' }]);
});

test('Topi item 5: missing-document SMS and e-İkamet messages get the deterministic two-case answer in all five languages', async () => {
    const cases = [
        ['tr', 'eksik evrak var mesajı geldi nasıl yüklenir'],
        ['ru', 'В портале пишут, что не хватает документов'],
        ['tk', 'Portalda ýetmeýän resminama bar'],
        ['en', 'e-ikamet portal says I have missing documents'],
        ['ar', 'ارسلت رسالة عشان عندي أوراق ناقصه']
    ];
    for (const [index, [language, content]] of cases.entries()) {
        const { fakeAi, payload, response } = await postTopiChat(language, content, `198.51.156.${10 + index}`);
        assert.equal(response.status, 200, content);
        assert.equal(fakeAi.callCount, 0, content);
        assert.equal(payload.reply, getChatbotFixedText('missingDocumentsNotice', language), content);
        assert.deepEqual(payload.actions, [{ type: 'inquiry' }], content);
    }
    assert.equal(isMissingDocumentNoticeQuestion('ITU-A6ZG-HNVJ eksik evrak var'), false);
});

test('Topi item 6a: forgot ITU number plus wrong e-mail routes to forgot_reference with office handoff, and every language names the question form', async () => {
    const cases = [
        ['tr', 'ITU numaramı hatırlamıyorum, e-postam da yanlış'],
        ['en', 'I forgot my ITU number and my e-mail is wrong']
    ];
    for (const [index, [language, content]] of cases.entries()) {
        const { fakeAi, payload, response } = await postTopiChat(language, content, `198.51.157.${10 + index}`);
        assert.equal(response.status, 200, content);
        assert.equal(fakeAi.callCount, 0, content);
        assert.equal(payload.reply, readKnowledge('forgot_reference', language).text, content);
        assert.deepEqual(payload.actions, [{ type: 'inquiry' }], content);
    }

    const questionFormMarkers = {
        tr: 'soru formu',
        en: 'question form',
        ru: 'форму вопросов',
        tk: 'sorag formasy',
        ar: 'نموذج الأسئلة'
    };
    for (const language of CHATBOT_LANGUAGES) {
        const text = readKnowledge('forgot_reference', language).text;
        assert.ok(text.includes(questionFormMarkers[language]), `${language} forgot_reference must point to the question form`);
        assert.ok([...text].length <= 700, `${language} forgot_reference must stay within 700 chars`);
    }
    assert.ok(readKnowledge('forgot_reference', 'tr').text.includes('ad soyadınızı ve öğrenci numaranızı'));
    assert.ok(readKnowledge('forgot_reference', 'en').text.includes('full name and student number'));
});

test('Topi item 6b: a received residence permit card is routed to Student Affairs in all five languages and never mentions YKN', async () => {
    for (const [index, content] of ['kimlik aldım', 'yeni kimliğim geldi', 'gelen kimliği sisteme yükleme'].entries()) {
        const { fakeAi, payload } = await postTopiChat('tr', content, `198.51.158.${10 + index}`);
        assert.equal(fakeAi.callCount, 0, content);
        assert.equal(payload.reply, getChatbotFixedText('receivedCardUpdate', 'tr'), content);
        assert.deepEqual(payload.actions, [], content);
    }
    for (const language of CHATBOT_LANGUAGES) {
        const text = getChatbotFixedText('receivedCardUpdate', language);
        assert.equal(/ykn/i.test(text), false, `${language} card reply must not mention YKN`);
        assert.ok(text.includes('Öğrenci İşleri'), `${language} card reply must send the student to Student Affairs`);
    }
});
