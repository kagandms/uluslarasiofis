import assert from 'node:assert/strict';
import test from 'node:test';
import { detectInquiryMessageLanguage } from '../src/server/domain/inquiryLanguage.js';

test('detectInquiryMessageLanguage detects Turkish written on a Russian, English, or Turkmen UI', () => {
    assert.equal(
        detectInquiryMessageLanguage('Merhaba, öğrenci numaram 26000000001. Başvuru türünü ilk başvuru olarak düzeltebilir misiniz?', 'ru'),
        'tr'
    );
    assert.equal(
        detectInquiryMessageLanguage('Merhaba, göç idaresinden eksik evrak mesajı geldi ne yapmalıyım?', 'en'),
        'tr'
    );
    assert.equal(
        detectInquiryMessageLanguage('Merhaba benim ikamet iznim sona eriyor öğrenci başvurusu yaptım polis yakalasa ne gösterebilirim', 'tk'),
        'tr'
    );
});

test('detectInquiryMessageLanguage detects English written on a Turkish UI and English containing a quoted Turkish SMS', () => {
    assert.equal(
        detectInquiryMessageLanguage('I already submitted my document today and want to confirm if anything else is needed.', 'tr'),
        'en'
    );
    assert.equal(
        detectInquiryMessageLanguage(
            'I received a message from immigration about a missing document so I was asked to contact the school: 123456 nolu basvurunuza iliskin eksik evrakiniz bulunmaktadir',
            'en'
        ),
        'en'
    );
});

test('detectInquiryMessageLanguage detects Cyrillic (ru), Arabic (ar), and Turkmen (tk) messages', () => {
    assert.equal(detectInquiryMessageLanguage('Когда будет готов результат моего заявления?', 'tr'), 'ru');
    assert.equal(detectInquiryMessageLanguage('متى تخرج نتيجة طلب الإقامة الخاص بي؟', 'en'), 'ar');
    assert.equal(detectInquiryMessageLanguage('Salam, arza belgiňiz we netije haçan çykar, bilemok', 'tr'), 'tk');
});

test('detectInquiryMessageLanguage falls back to the normalized UI language for short or ambiguous inputs', () => {
    assert.equal(detectInquiryMessageLanguage('ITU-2345-6789', 'tr'), 'tr');
    assert.equal(detectInquiryMessageLanguage('No questions', 'en'), 'en');
    assert.equal(detectInquiryMessageLanguage('', 'ru'), 'ru');
    assert.equal(detectInquiryMessageLanguage(null, 'unknown'), 'en');
});
