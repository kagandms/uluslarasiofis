import assert from 'node:assert/strict';
import test from 'node:test';
import { generateInquiryAiSuggestion } from '../src/server/services/inquiryAiSuggestionService.js';

test('generateInquiryAiSuggestion sends only question text and detected language to the model', async () => {
    const capturedCalls = [];
    const result = await generateInquiryAiSuggestion(
        {},
        {
            message: 'Merhaba, 1 aylık seçmişim bunu nasıl düzeltebilirim?',
            language: 'ru',
            // Extra personal fields passed accidentally must never reach the model.
            first_name: 'SyntheticFirst',
            last_name: 'SyntheticLast',
            phone: '+905550000000',
            email: 'synthetic@example.invalid'
        },
        {
            modelAdapter: {
                async complete(input) {
                    capturedCalls.push(input);
                    return { text: '```text\nBaşvurunuzdaki süre bilgisini kontrol edebilmemiz için lütfen ofisimize gelin.\n```' };
                }
            }
        }
    );

    assert.equal(capturedCalls.length, 1);
    const serialized = JSON.stringify(capturedCalls[0]);
    assert.equal(serialized.includes('SyntheticFirst'), false);
    assert.equal(serialized.includes('SyntheticLast'), false);
    assert.equal(serialized.includes('5550000000'), false);
    assert.equal(serialized.includes('synthetic@example.invalid'), false);
    assert.equal(capturedCalls[0].messages[0].content.includes('Turkish'), true);
    assert.equal(capturedCalls[0].messages[1].content.includes('1 aylık seçmişim'), true);

    assert.equal(result.language, 'tr');
    assert.equal(
        result.suggestion,
        'Başvurunuzdaki süre bilgisini kontrol edebilmemiz için lütfen ofisimize gelin.'
    );
});

test('generateInquiryAiSuggestion maps model errors and empty responses to 503 AI_SUGGESTION_UNAVAILABLE', async () => {
    await assert.rejects(
        () => generateInquiryAiSuggestion(
            {},
            { message: 'Could you help with my permit dates?', language: 'en' },
            {
                modelAdapter: {
                    async complete() {
                        throw new Error('Workers AI unavailable');
                    }
                }
            }
        ),
        (error) => error?.status === 503 && error?.code === 'AI_SUGGESTION_UNAVAILABLE'
    );

    await assert.rejects(
        () => generateInquiryAiSuggestion(
            {},
            { message: 'Could you help with my permit dates?', language: 'en' },
            {
                modelAdapter: {
                    async complete() {
                        return { text: '   ' };
                    }
                }
            }
        ),
        (error) => error?.status === 503 && error?.code === 'AI_SUGGESTION_UNAVAILABLE'
    );
});

test('generateInquiryAiSuggestion rejects blank messages with 400 VALIDATION_ERROR', async () => {
    await assert.rejects(
        () => generateInquiryAiSuggestion({}, { message: '   ', language: 'tr' }),
        (error) => error?.status === 400 && error?.code === 'VALIDATION_ERROR'
    );
});
