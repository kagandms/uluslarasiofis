import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    classifyInquiryTopic,
    foldInquiryText,
    INQUIRY_TOPICS
} from '../src/server/domain/inquiryTopics.js';

test('foldInquiryText normalizes Turkish casing, dotless i, Latin diacritics, and whitespace while keeping Cyrillic and Arabic intact', () => {
    assert.equal(foldInquiryText('BAŞVURUM'), 'basvurum');
    assert.equal(foldInquiryText('basvurum'), 'basvurum');
    assert.equal(foldInquiryText('başvurum'), 'basvurum');
    assert.equal(foldInquiryText('İPTAL   EDİLSİN  \n LÜTFEN'), 'iptal edilsin lutfen');
    assert.equal(foldInquiryText('IPTAL EDILSIN'), 'iptal edilsin');
    assert.equal(foldInquiryText('ÖĞRENCİ SONUÇ'), 'ogrenci sonuc');
    // Cyrillic й / ё and Arabic hamza/letters must remain intact
    assert.equal(foldInquiryText('  ЙОШКАР   истёк  '), 'йошкар истёк');
    assert.equal(foldInquiryText('  إلغاء   الطلب  '), 'إلغاء الطلب');
    assert.equal(foldInquiryText(null), '');
});

test('classifyInquiryTopic returns only known topic keys', () => {
    assert.equal(INQUIRY_TOPICS.includes(classifyInquiryTopic('sonuçlar ne zaman çıkacak')), true);
    assert.equal(INQUIRY_TOPICS.includes(classifyInquiryTopic('No questions')), true);
});

test('classifyInquiryTopic matches result_time across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'sonuçlar ne zaman çıkacak',
        'basvuru durumu nedir ogrenebilir miyim',
        '2 aydır değerlendirmede neden uzun sürüyor',
        'sonclar nezaman cikcak cok bekledik',
        'when will this process finish',
        'why is it not approved yet',
        'which date was it sent to migration',
        'когда будет готов результат заявления',
        'متى تخرج النتيجة وما هي حالة الطلب',
        'netije hacan cykar'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'result_time', `Expected result_time for: ${sample}`);
    }
});

test('classifyInquiryTopic matches cancel_request across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'başvurumun iptal edilmesini rica ederim',
        'sistemden kaldırın lutfen tekrar basvuracagim',
        'basvurumu ipdal etmek istiyorm',
        'please cancel my residence permit application',
        'remove my application from the system',
        'прошу отменить мое заявление',
        'أرجو إلغاء الطلب وحذف الطلب من النظام',
        'arzamy yatyrmagynyzy hayys edyarin'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'cancel_request', `Expected cancel_request for: ${sample}`);
    }
});

test('classifyInquiryTopic matches police_document across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'polis yakalasa ne göstereyim',
        'iznim bitiyor ve dosya teslim belgesi lazim',
        'kisa donem ikametim sona eriyor pols durdursa ne gosteriyim',
        'my residence permit is expiring what document can I show to police',
        'истекает внж что показать полиции при проверке',
        'تنتهي إقامتي ماذا أظهر للشرطة',
        'rugsatnamam gutaryar polisiya name gorkezmeli'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'police_document', `Expected police_document for: ${sample}`);
    }
});

test('classifyInquiryTopic matches immigration_missing_sms across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'Sayın yetkili eksik evrakınız bulunmaktadır 123456 nolu başvurunuza ilişkin B001',
        'göç idaresinden mesaj geldi',
        'goc idaresi sms gonderdi eskik evrak varmis',
        'I received a message from the immigration about a missing document',
        'пришло сообщение от миграционной службы про недостающие документы',
        'جاءت رسالة من الهجرة بخصوص مستندات ناقصة',
        'goc gullugyndan habar geldi kem resminama bar eken'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'immigration_missing_sms', `Expected immigration_missing_sms for: ${sample}`);
    }
});

test('classifyInquiryTopic matches forgot_number across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'başvuru numaramı öğrenmek istiyorum',
        'ITU ile başlayan numaraya ihtiyacım var',
        'takip numaramıza ulaşamıyoruz unuttum',
        'ben basvuru yapmadim ama sistemde basvuru gorunuyor',
        'I forgot my ITU tracking number and cannot find it',
        'I did not apply but the system shows an application',
        'забыл номер заявления подскажите код отслеживания',
        'نسيت رقم الطلب ولا أجد رقم التتبع'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'forgot_number', `Expected forgot_number for: ${sample}`);
    }
});

test('classifyInquiryTopic matches upload_problem across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'güvenli oturum sona erdi',
        'sisteme yükleyemiyorum',
        'belgelerim yuklenmiyor sayfa hata veriyor',
        'cannot upload my passport, secure session expired',
        'не могу загрузить документы, сессия истекла',
        'لا أستطيع رفع المستندات انتهت الجلسة'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'upload_problem', `Expected upload_problem for: ${sample}`);
    }
});

test('classifyInquiryTopic matches type_correction across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'başvuru türü yanlış kaydedilmiş',
        '1 aylık seçmişim düzeltebilir miyim',
        'ikamet turunu yanlis secmisim degistirmek istiyorum',
        'I selected the wrong application type and duration, please fix it',
        'выбрал неправильный тип заявления можно исправить',
        'نوع الطلب خاطئ اخترت بالخطأ وأريد تعديل المدة'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'type_correction', `Expected type_correction for: ${sample}`);
    }
});

test('classifyInquiryTopic matches payment across synthetic phrasings, typos, and languages', () => {
    const samples = [
        'ödememin hangi tarihte onaylandığını öğrenebilir miyim',
        'ikamet harci ve kart ucreti dekontu hakkinda sorum var',
        'odmem gorunmuyor makbuzum var',
        'when was my payment fee approved and where is the receipt',
        'проверьте оплату пошлины есть квитанция',
        'أين إيصال دفع الرسوم ومتى تم الدفع'
    ];
    for (const sample of samples) {
        assert.equal(classifyInquiryTopic(sample), 'payment', `Expected payment for: ${sample}`);
    }
});

test('classifyInquiryTopic enforces topic priority rules when multiple topics match', () => {
    // immigration_missing_sms > police_document
    assert.equal(
        classifyInquiryTopic('İznim bitiyor polis sorarsa ne göstereyim, ayrıca göç idaresinden eksik evrak mesajı geldi B001'),
        'immigration_missing_sms'
    );
    // immigration_missing_sms > upload_problem
    assert.equal(
        classifyInquiryTopic('Eksik evrakınız bulunmaktadır mesajı geldi ama sisteme yükleyemiyorum'),
        'immigration_missing_sms'
    );
    // police_document > cancel_request
    assert.equal(
        classifyInquiryTopic('İkametim bitiyor polise ne göstereyim yoksa başvurumu iptal mi edeyim'),
        'police_document'
    );
    // cancel_request > type_correction
    assert.equal(
        classifyInquiryTopic('Başvuru türü yanlış seçilmiş, başvurumun iptal edilmesini istiyorum'),
        'cancel_request'
    );
    // type_correction > upload_problem
    assert.equal(
        classifyInquiryTopic('1 aylık seçmişim düzeltebilir miyim, güvenli oturum sona erdi'),
        'type_correction'
    );
    // upload_problem > forgot_number
    assert.equal(
        classifyInquiryTopic('ITU ile başlayan numaraya ihtiyacım var ve belge yükleyemiyorum'),
        'upload_problem'
    );
    // forgot_number > payment
    assert.equal(
        classifyInquiryTopic('Başvuru numaramı unuttum ve ödememin tarihini öğrenmek istiyorum'),
        'forgot_number'
    );
    // payment > result_time
    assert.equal(
        classifyInquiryTopic('Ödememin hangi tarihte onaylandığını ve sonuçlar ne zaman çıkacak öğrenmek istiyorum'),
        'payment'
    );
});

test('classifyInquiryTopic returns other for non-string, empty, and non-inquiry messages', () => {
    const nonQuestions = [
        'No questions',
        'no questions',
        'Sorum yok teşekkürler',
        'Merhaba iyi günler',
        '',
        '   \n\t  ',
        null,
        undefined,
        12345,
        {},
        []
    ];
    for (const input of nonQuestions) {
        assert.equal(classifyInquiryTopic(input), 'other', `Expected other for: ${String(input)}`);
    }
});
