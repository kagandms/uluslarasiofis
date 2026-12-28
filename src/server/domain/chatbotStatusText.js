import { PUBLIC_MESSAGES, SESSION3_MESSAGES } from '../../public/i18n/messages.js';
import { CHATBOT_LANGUAGES } from './chatbotKnowledge.js';

/**
 * Fixed localized labels for every application status returned by createTrackingApplicationDto.
 */
export const APPLICATION_STATUS_LABELS = Object.freeze({
    tr: Object.freeze({
        draft: 'Taslak',
        submitted: 'Gönderildi',
        under_review: 'İncelemede',
        resubmission_required: 'Belge yeniden gönderilmeli',
        approved_for_processing: 'İşleme alınmak üzere onaylandı',
        sent_to_migration: 'Göç İdaresi dosyanızı inceliyor',
        migration_approved: 'Göç İdaresi tarafından onaylandı',
        completed: 'Tamamlandı',
        cancelled: 'İptal edildi',
        rejected: 'Reddedildi'
    }),
    en: Object.freeze({
        draft: 'Draft',
        submitted: 'Submitted',
        under_review: 'Under review',
        resubmission_required: 'Document resubmission required',
        approved_for_processing: 'Approved for processing',
        sent_to_migration: 'The Migration Authority is reviewing your file',
        migration_approved: 'Approved by Migration Authority',
        completed: 'Completed',
        cancelled: 'Cancelled',
        rejected: 'Rejected'
    }),
    ru: Object.freeze({
        draft: 'Черновик',
        submitted: 'Отправлена',
        under_review: 'На рассмотрении',
        resubmission_required: 'Требуется повторно отправить документ',
        approved_for_processing: 'Одобрена для обработки',
        sent_to_migration: 'Миграционное управление рассматривает ваше дело',
        migration_approved: 'Одобрено Миграционным управлением',
        completed: 'Завершена',
        cancelled: 'Отменена',
        rejected: 'Отклонена'
    }),
    tk: Object.freeze({
        draft: 'Taslama',
        submitted: 'Iberildi',
        under_review: 'Gözden geçirilýär',
        resubmission_required: 'Resminama täzeden iberilmeli',
        approved_for_processing: 'Işlemek üçin tassyklandy',
        sent_to_migration: 'Migrasiýa edarasy faýlyňyzy gözden geçirýär',
        migration_approved: 'Migrasiýa edarasy tarapyndan tassyklandy',
        completed: 'Tamamlandy',
        cancelled: 'Ýatyryldy',
        rejected: 'Ret edildi'
    }),
    ar: Object.freeze({
        draft: 'مسودة',
        submitted: 'تم الإرسال',
        under_review: 'قيد المراجعة',
        resubmission_required: 'يلزم إعادة إرسال المستند',
        approved_for_processing: 'تمت الموافقة للمعالجة',
        sent_to_migration: 'تقوم إدارة الهجرة بمراجعة ملفك',
        migration_approved: 'تمت الموافقة من قِبل إدارة الهجرة',
        completed: 'مكتمل',
        cancelled: 'ملغى',
        rejected: 'مرفوض'
    })
});

/**
 * Fixed localized responses for not-found, unknown-status, and multi-reference status queries.
 */
export const CHATBOT_STATUS_FIXED_TEXTS = Object.freeze({
    notFound: Object.freeze({
        tr: 'Bu başvuru numarasıyla görüntülenebilir bir başvuru bulunamadı. Numarayı kontrol edip tekrar deneyebilir veya ana sayfadaki soru formunu kullanarak Uluslararası Öğrenci Ofisine ulaşabilirsiniz. Başvurunuzu henüz göndermediyseniz «Başvuruma Devam Et» sayfasından devam edebilirsiniz.',
        en: 'No application was found for this reference number. Please check the number and try again, or use the question form on the home page to contact the International Student Office. If you have not submitted your application yet, you can continue it from the "Continue My Application" page.',
        ru: 'По этому номеру заявки не найдено доступного для просмотра заявления. Проверьте номер и повторите попытку или обратитесь в Международный студенческий офис через форму вопросов на главной странице. Если вы ещё не отправили заявку, вы можете продолжить её на странице «Продолжить заявку».',
        tk: 'Bu arza belgisi boýunça görkezilip bilinjek arza tapylmady. Belgini barlap gaýtadan synanyşyň ýa-da baş sahypadaky sorag formasy arkaly Halkara talyplar ofisine ýüz tutuň. Arzaňyzy entek ibermedik bolsaňyz, «Arzama dowam et» sahypasyndan dowam edip bilersiňiz.',
        ar: 'لم يتم العثور على طلب متاح للعرض بهذا الرقم المرجعي. يرجى التحقق من الرقم والمحاولة مرة أخرى، أو استخدام نموذج الأسئلة في الصفحة الرئيسية للتواصل مع مكتب الطلاب الدوليين. إذا لم تقدّموا طلبكم بعد، يمكنكم متابعته من صفحة «متابعة طلبي».'
    }),
    unknownStatus: Object.freeze({
        tr: 'Başvurunuz işlem sürecindedir. Güncel durum ve ayrıntılar için "Başvurumu Sorgula" sayfasını inceleyebilirsiniz.',
        en: 'Your application is in progress. Please see the "Track my application" page for current details.',
        ru: 'Ваша заявка находится в обработке. Актуальные подробности можно посмотреть на странице «Проверить статус заявки».',
        tk: 'Arzaňyz işlenýär. Häzirki jikme-jik maglumatlar üçin «Arzamyň ýagdaýyny barla» sahypasyny görüň.',
        ar: 'طلبك قيد المعالجة. يرجى مراجعة صفحة «تتبّع طلبي» للاطلاع على التفاصيل الحالية.'
    }),
    multipleReferences: Object.freeze({
        tr: 'Lütfen tek seferde yalnızca bir başvuru numarası (örneğin ITU-YY-XXXXXXX / ITU-XXXX-XXXX) gönderin.',
        en: 'Please send only one application reference number at a time (for example, ITU-YY-XXXXXXX / ITU-XXXX-XXXX).',
        ru: 'Пожалуйста, отправляйте за один раз только один номер заявки (например, ITU-YY-XXXXXXX / ITU-XXXX-XXXX).',
        tk: 'Bir gezekde diňe bir arza belgisini (mysal üçin, ITU-YY-XXXXXXX / ITU-XXXX-XXXX) iberiň.',
        ar: 'يرجى إرسال رقم مرجعي واحد فقط للطلب في كل مرة (مثال: ITU-YY-XXXXXXX / ITU-XXXX-XXXX).'
    })
});

const STATUS_SUMMARY_TEMPLATES = Object.freeze({
    tr: (statusLabel, counts) =>
        `Başvuru durumu: ${statusLabel}. Belgeler: ${counts.approved} onaylandı, ${counts.waiting} inceleme bekliyor, ${counts.actionNeeded} işlem gerektiriyor. Ayrıntılar ve belge mesajları için "Başvurumu Sorgula" sayfasını inceleyebilirsiniz.`,
    en: (statusLabel, counts) =>
        `Application status: ${statusLabel}. Documents: ${counts.approved} approved, ${counts.waiting} waiting for review, ${counts.actionNeeded} needing action. You can view full details and office messages on the "Track my application" page.`,
    ru: (statusLabel, counts) =>
        `Статус заявки: ${statusLabel}. Документы: ${counts.approved} одобрено, ${counts.waiting} ожидают проверки, ${counts.actionNeeded} требуют действий. Подробности и сообщения офиса доступны на странице «Проверить статус заявки».`,
    tk: (statusLabel, counts) =>
        `Arzanyň ýagdaýy: ${statusLabel}. Resminamalar: ${counts.approved} tassyklandy, ${counts.waiting} barlaga garaşýar, ${counts.actionNeeded} hereket talap edýär. Jikme-jik maglumatlar we ofis habarlary üçin «Arzamyň ýagdaýyny barla» sahypasyny görüň.`,
    ar: (statusLabel, counts) =>
        `حالة الطلب: ${statusLabel}. المستندات: ${counts.approved} تمت الموافقة عليها، ${counts.waiting} بانتظار المراجعة، ${counts.actionNeeded} تتطلب إجراءً. يمكنك الاطلاع على التفاصيل الكاملة ورسائل المكتب في صفحة «تتبّع طلبي».`
});

// Page names embedded in status summaries; legacy raw path kept so older history still parses.
const STATUS_SUMMARY_TRACKING_PAGE_NAMES = Object.freeze({
    tr: Object.freeze(['"Başvurumu Sorgula"', '/basvurum/']),
    en: Object.freeze(['"Track my application"', '/basvurum/']),
    ru: Object.freeze(['«Проверить статус заявки»', '/basvurum/']),
    tk: Object.freeze(['«Arzamyň ýagdaýyny barla»', '/basvurum/']),
    ar: Object.freeze(['«تتبّع طلبي»', '/basvurum/'])
});

const STATUS_SUMMARY_PREFIXES = Object.freeze({
    tr: 'Başvuru durumu: ',
    en: 'Application status: ',
    ru: 'Статус заявки: ',
    tk: 'Arzanyň ýagdaýy: ',
    ar: 'حالة الطلب: '
});

const MIGRATION_MISSING_DOCUMENTS_TEXTS = Object.freeze({
    tr: Object.freeze({
        withoutDeadline: 'Göç İdaresi dosyanız için eksik evrak istiyor. Lütfen Uluslararası Öğrenci Ofisi ile iletişime geçin.',
        withDeadline: (deadline) => `Göç İdaresi dosyanız için eksik evrak istiyor. Son tarih: ${deadline}. Lütfen Uluslararası Öğrenci Ofisi ile iletişime geçin.`
    }),
    en: Object.freeze({
        withoutDeadline: 'The Migration Authority is requesting missing documents for your file. Please contact the International Student Office.',
        withDeadline: (deadline) => `The Migration Authority is requesting missing documents for your file. Deadline: ${deadline}. Please contact the International Student Office.`
    }),
    ru: Object.freeze({
        withoutDeadline: 'Миграционное управление запрашивает недостающие документы по вашему делу. Пожалуйста, свяжитесь с Международным студенческим офисом.',
        withDeadline: (deadline) => `Миграционное управление запрашивает недостающие документы по вашему делу. Крайний срок: ${deadline}. Пожалуйста, свяжитесь с Международным студенческим офисом.`
    }),
    tk: Object.freeze({
        withoutDeadline: 'Migrasiýa edarasy faýlyňyz üçin ýetmeýän resminamalary soraýar. Halkara talyplar ofisi bilen habarlaşmagyňyzy haýyş edýäris.',
        withDeadline: (deadline) => `Migrasiýa edarasy faýlyňyz üçin ýetmeýän resminamalary soraýar. Soňky möhlet: ${deadline}. Halkara talyplar ofisi bilen habarlaşmagyňyzy haýyş edýäris.`
    }),
    ar: Object.freeze({
        withoutDeadline: 'تطلب إدارة الهجرة مستندات ناقصة لملفك. يرجى التواصل مع مكتب الطلاب الدوليين.',
        withDeadline: (deadline) => `تطلب إدارة الهجرة مستندات ناقصة لملفك. الموعد النهائي: ${deadline}. يرجى التواصل مع مكتب الطلاب الدوليين.`
    })
});

function formatMigrationMissingNotice(language, isoDeadline) {
    const entry = MIGRATION_MISSING_DOCUMENTS_TEXTS[language] || MIGRATION_MISSING_DOCUMENTS_TEXTS.tr;
    if (typeof isoDeadline === 'string') {
        const match = isoDeadline.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (match) {
            return entry.withDeadline(`${match[3]}.${match[2]}.${match[1]}`);
        }
    }
    return entry.withoutDeadline;
}

// DRAFT: needs office approval
export const STATUS_NEXT_STEP_TEXTS = Object.freeze({
    draft: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Başvurunuz henüz taslak aşamasındadır ve Uluslararası Öğrenci Ofisine gönderilmemiştir. Başvurunuzu tamamlayıp göndermek için ITU başvuru numaranız ve öğrenci numaranızla "Başvuruma Devam Et" sayfasından devam edin.',
        // DRAFT: needs office approval
        en: 'Your application is still a draft and has not been submitted to the International Student Office yet. Continue via "Continue My Application" using your ITU application number and student number to complete and submit it.',
        // DRAFT: needs office approval
        ru: 'Ваша заявка всё ещё находится в статусе черновика и пока не отправлена в Международный студенческий офис. Чтобы завершить и отправить её, перейдите на страницу «Продолжить заявку» с номером ITU и номером студента.',
        // DRAFT: needs office approval
        tk: 'Arzaňyz heniz taslama tapgyrynda we Halkara talyplar ofisine iberilmedi. Onuň doldurylyşyny tamamlap ibermek üçin ITU arza belgiňiz we talyp belgiňiz bilen «Arzama dowam et» sahypasyndan dowam ediň.',
        // DRAFT: needs office approval
        ar: 'طلبك لا يزال في مرحلة المسودة ولم يُرسل بعد إلى مكتب الطلاب الدوليين. للمتابعة وإكمال الطلب وإرساله، استخدم صفحة «متابعة طلبي» برقم الطلب ITU ورقم الطالب.'
    }),
    submitted: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Başvurunuz Uluslararası Öğrenci Ofisine iletilmiştir ve inceleme sırasındadır; şu an yapmanız gereken ek bir işlem yoktur. Güncel durum ve olası ofis mesajları için "Başvurumu Sorgula" sayfasını takip edebilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your application has been submitted to the International Student Office and is waiting for review; no action is needed from you right now. You can follow the "Track my application" page for updates and any office messages.',
        // DRAFT: needs office approval
        ru: 'Ваша заявка отправлена в Международный студенческий офис и ожидает проверки; сейчас от вас не требуется дополнительных действий. Следите за обновлениями и возможными сообщениями офиса на странице «Проверить статус заявки».',
        // DRAFT: needs office approval
        tk: 'Arzaňyz Halkara talyplar ofisine iberildi we barlaga garaşýar; häzirki wagtda sizden goşmaça hereket talap edilmeýär. Täzelikleri we ofis habarlaryny «Arzamyň ýagdaýyny barla» sahypasyndan yzarlap bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'تم إرسال طلبك إلى مكتب الطلاب الدوليين وهو بانتظار المراجعة، ولا يلزمك القيام بأي إجراء إضافي حالياً. يمكنك متابعة التحديثات وأي رسائل من المكتب عبر صفحة «تتبّع طلبي».'
    }),
    under_review: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Başvurunuz ve belgeleriniz şu anda Uluslararası Öğrenci Ofisi tarafından incelenmektedir; ek bir belge istenmedikçe yapmanız gereken bir işlem yoktur. Gelişmeler ve ofis notları için "Başvurumu Sorgula" sayfasını kontrol edebilirsiniz.',
        // DRAFT: needs office approval
        en: 'The International Student Office is currently reviewing your application and documents; no action is needed unless a document update is requested. Check the "Track my application" page for updates and office messages.',
        // DRAFT: needs office approval
        ru: 'Международный студенческий офис сейчас проверяет вашу заявку и документы; никаких действий не требуется, если только не будет запрошено обновление документа. Проверяйте ход рассмотрения и сообщения офиса на странице «Проверить статус заявки».',
        // DRAFT: needs office approval
        tk: 'Arzaňyz we resminamalaryňyz häzir Halkara talyplar ofisi tarapyndan gözden geçirilýär; resminama täzelenmegi soralmasa, etmeli işiňiz ýokdur. Öňegidişlik we ofis bellikleri üçin «Arzamyň ýagdaýyny barla» sahypasyny barlaň.',
        // DRAFT: needs office approval
        ar: 'يقوم مكتب الطلاب الدوليين حالياً بمراجعة طلبك ومستنداتك، ولا يلزمك القيام بأي إجراء ما لم يُطلب منك تحديث مستند. تابع التطورات وملاحظات المكتب عبر صفحة «تتبّع طلبي».'
    }),
    resubmission_required: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Ofis, incelemenin devam edebilmesi için bir veya daha fazla belgenin yeniden yüklenmesini istemiştir. ITU başvuru numaranız ve öğrenci numaranızla "Başvurumu Sorgula" sayfasına girip ofis açıklamasını okuyun ve yalnızca istenen belge kartından yeni dosyayı yükleyin.',
        // DRAFT: needs office approval
        en: 'The office has requested a replacement upload for one or more documents before review can continue. Sign in on the "Track my application" page with your ITU application number and student number, read the office message, and upload the requested document there.',
        // DRAFT: needs office approval
        ru: 'Офис запросил повторную загрузку одного или нескольких документов, чтобы продолжить проверку. Войдите на страницу «Проверить статус заявки» с номером ITU и номером студента, прочитайте комментарий офиса и загрузите запрашиваемый документ.',
        // DRAFT: needs office approval
        tk: 'Barlagyň dowam etmegi üçin ofis bir ýa-da birnäçe resminamany täzeden ýüklemegi sorady. ITU arza belgiňiz we talyp belgiňiz bilen «Arzamyň ýagdaýyny barla» sahypasyna girip, ofis belliklerini okaň we soralan resminamany şol ýerden ýükläň.',
        // DRAFT: needs office approval
        ar: 'طلب المكتب إعادة رفع مستند واحد أو أكثر حتى تتمكن المراجعة من الاستمرار. سجّل الدخول في صفحة «تتبّع طلبي» برقم الطلب ITU ورقم الطالب، واقرأ ملاحظة المكتب، ثم ارفع المستند المطلوب هناك.'
    }),
    approved_for_processing: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Belgeleriniz Uluslararası Öğrenci Ofisi tarafından işleme alınmak üzere onaylanmıştır ve dosyanız Göç İdaresine iletilmeyi beklemektedir. Şu an yapmanız gereken bir işlem yoktur; güncellemeleri "Başvurumu Sorgula" sayfasından izleyebilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your documents have been approved for processing by the International Student Office and your file is awaiting forwarding to the Migration Authority. No action is needed from you right now; follow the "Track my application" page for updates.',
        // DRAFT: needs office approval
        ru: 'Ваши документы одобрены Международным студенческим офисом для обработки, и дело ожидает передачи в Миграционное управление. Сейчас от вас ничего не требуется; отслеживайте обновления на странице «Проверить статус заявки».',
        // DRAFT: needs office approval
        tk: 'Resminamalaryňyz Halkara talyplar ofisi tarapyndan işlemek üçin tassyklandy we faýlyňyz Migrasiýa edarasyna iberilmäge garaşýar. Häzir sizden hereket talap edilmeýär; täzelikleri «Arzamyň ýagdaýyny barla» sahypasyndan yzarlaň.',
        // DRAFT: needs office approval
        ar: 'تمت الموافقة على مستنداتك للمعالجة من قِبل مكتب الطلاب الدوليين، وينتظر ملفك الإحالة إلى إدارة الهجرة. لا يلزمك أي إجراء حالياً؛ تابع التحديثات عبر صفحة «تتبّع طلبي».'
    }),
    sent_to_migration: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Dosyanız Göç İdaresine iletilmiştir; ikamet izni kararı yalnızca Göç İdaresine aittir. Bu aşamada portal üzerinden yapmanız gereken başka bir işlem yoktur; güncellemeleri "Başvurumu Sorgula" sayfasından takip edebilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your file is with the Migration Authority (Göç İdaresi), and the residence permit decision belongs solely to it. No further action is needed from you on this portal; you can follow the "Track my application" page for updates.',
        // DRAFT: needs office approval
        ru: 'Ваше дело передано в Миграционное управление (Göç İdaresi), и решение по ВНЖ принимает исключительно оно. На этом этапе от вас больше не требуется действий на портале; следите за обновлениями на странице «Проверить статус заявки».',
        // DRAFT: needs office approval
        tk: 'Faýlyňyz Migrasiýa edarasyna (Göç İdaresi) iberildi we ýaşaýyş rugsady boýunça karar diňe şol edara degişlidir. Bu tapgyrda portalda sizden başga hereket talap edilmeýär; täzelikleri «Arzamyň ýagdaýyny barla» sahypasyndan yzarlap bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'ملفك لدى إدارة الهجرة (Göç İdaresi)، وقرار تصريح الإقامة يعود لها وحدها. لا يُطلب منك أي إجراء إضافي عبر البوابة في هذه المرحلة؛ ويمكنك متابعة التحديثات في صفحة «تتبّع طلبي».'
    }),
    migration_approved: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Başvurunuz Göç İdaresi tarafından onaylanmıştır ve dosyanız tamamlanma aşamasındadır. İkamet kartınız PTT aracılığıyla kayıtlı adresinize teslim edilecektir. Ayrıntılar ve olası ofis mesajları için "Başvurumu Sorgula" sayfasını kontrol edebilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your application has been approved by the Migration Authority and is moving to completion. Your residence card will be delivered by PTT to your registered address. Check the "Track my application" page for full details and any office messages.',
        // DRAFT: needs office approval
        ru: 'Ваша заявка одобрена Миграционным управлением и переходит к завершению. Карта ВНЖ будет доставлена почтой PTT по вашему адресу, указанному в заявке. Проверьте страницу «Проверить статус заявки», чтобы увидеть подробности и возможные сообщения офиса.',
        // DRAFT: needs office approval
        tk: 'Arzaňyz Migrasiýa edarasy tarapyndan tassyklandy we tamamlanma tapgyryna geçýär. Ýaşaýyş rugsady kartyňyz PTT arkaly hasaba alnan salgyňyza gowşurylar. Jikme-jik maglumatlar we ofis habarlary üçin «Arzamyň ýagdaýyny barla» sahypasyny barlaň.',
        // DRAFT: needs office approval
        ar: 'وافقت إدارة الهجرة على طلبك وينتقل الملف إلى مرحلة الإكمال. سيتم تسليم بطاقة الإقامة الخاصة بك عبر PTT إلى عنوانك المسجّل. راجع صفحة «تتبّع طلبي» للاطلاع على التفاصيل وأي رسائل من المكتب.'
    }),
    completed: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Bu portaldaki başvuru süreciniz tamamlanmıştır; portal üzerinden yapmanız gereken başka bir işlem yoktur. Ayrıntılar için "Başvurumu Sorgula" sayfasını inceleyebilir, özel bir sorunuz varsa ana sayfadaki soru formunu kullanabilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your application process on this portal is completed, and no further portal action is needed. You can review details on the "Track my application" page or send any specific question through the home page question form.',
        // DRAFT: needs office approval
        ru: 'Обработка вашей заявки на этом портале завершена, и дополнительных действий на портале не требуется. Вы можете посмотреть детали на странице «Проверить статус заявки» или задать конкретный вопрос через форму на главной странице.',
        // DRAFT: needs office approval
        tk: 'Bu portaldaky arza işiňiz tamamlandy we portalda başga hereket gerek däl. Jikme-jik maglumatlary «Arzamyň ýagdaýyny barla» sahypasyndan görüp ýa-da aýratyn soragyňyz bolsa baş sahypadaky sorag formasyndan iberip bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'اكتملت إجراءات طلبك على هذه البوابة ولا يلزمك أي إجراء آخر عبرها. يمكنك مراجعة التفاصيل في صفحة «تتبّع طلبي» أو إرسال أي استفسار خاص عبر نموذج الأسئلة في الصفحة الرئيسية.'
    }),
    cancelled: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Bu başvuru iptal edilmiştir ve artık aktif değildir. Ayrıntılar ve ofis mesajları için "Başvurumu Sorgula" sayfasını inceleyebilir veya ana sayfadaki soru formundan Uluslararası Öğrenci Ofisine ulaşabilirsiniz.',
        // DRAFT: needs office approval
        en: 'This application has been cancelled and is no longer active. You can check the "Track my application" page for any office messages or contact the International Student Office through the question form on the home page.',
        // DRAFT: needs office approval
        ru: 'Эта заявка отменена и больше не активна. Вы можете проверить сообщения офиса на странице «Проверить статус заявки» или обратиться в Международный студенческий офис через форму вопросов на главной странице.',
        // DRAFT: needs office approval
        tk: 'Bu arza ýatyryldy we indi işjeň däl. Ofis habarlary üçin «Arzamyň ýagdaýyny barla» sahypasyny görüp ýa-da baş sahypadaky sorag formasy arkaly Halkara talyplar ofisine ýüz tutup bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'تم إلغاء هذا الطلب ولم يعد نشطاً. يمكنك مراجعة صفحة «تتبّع طلبي» للاطلاع على أي ملاحظات من المكتب، أو التواصل مع مكتب الطلاب الدوليين عبر نموذج الأسئلة في الصفحة الرئيسية.'
    }),
    rejected: Object.freeze({
        // DRAFT: needs office approval
        tr: 'Başvurunuz reddedildi olarak görünmektedir. Ayrıntılar ve ofis notları için "Başvurumu Sorgula" sayfasına giriş yapabilir, durumunuzla ilgili bilgi almak için ana sayfadaki soru formunu kullanarak Uluslararası Öğrenci Ofisine ulaşabilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your application shows as rejected. Sign in on the "Track my application" page to view office notes, and use the question form on the home page to contact the International Student Office for guidance on your situation.',
        // DRAFT: needs office approval
        ru: 'По вашей заявке указан статус «Отклонена». Войдите на страницу «Проверить статус заявки», чтобы посмотреть комментарии офиса, и обратитесь в Международный студенческий офис через форму вопросов на главной странице.',
        // DRAFT: needs office approval
        tk: 'Arzaňyz ret edilen hökmünde görkezilýär. Ofis belliklerini görmek üçin «Arzamyň ýagdaýyny barla» sahypasyna giriň we ýagdaýyňyz barada maglumat almak üçin baş sahypadaky sorag formasyndan Halkara talyplar ofisine ýüz tutuň.',
        // DRAFT: needs office approval
        ar: 'تظهر حالة طلبك كمرفوض. سجّل الدخول في صفحة «تتبّع طلبي» للاطلاع على ملاحظات المكتب، واستخدم نموذج الأسئلة في الصفحة الرئيسية للتواصل مع مكتب الطلاب الدوليين للاستفسار عن وضعك.'
    })
});

function resolveLanguage(language) {
    const normalized = typeof language === 'string' ? language.trim().toLowerCase() : '';
    return CHATBOT_LANGUAGES.includes(normalized) ? normalized : 'tr';
}

function summarizeDocumentCounts(documents) {
    const counts = { approved: 0, waiting: 0, actionNeeded: 0 };
    if (!Array.isArray(documents)) return counts;

    for (const document of documents) {
        const status = document?.status;
        if (status === 'approved') {
            counts.approved += 1;
        } else if (status === 'waiting_review' || status === 'under_review') {
            counts.waiting += 1;
        } else if (status === 'resubmission_required' || status === 'contact_office') {
            counts.actionNeeded += 1;
        }
    }
    return counts;
}

/**
 * Returns a fixed localized message for status-lookup edge cases.
 * @param {'notFound'|'unknownStatus'|'multipleReferences'} kind Fixed status text category.
 * @param {string} [language='tr'] Portal language (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {string} Localized fixed response text.
 */
export function getChatbotStatusFixedText(kind, language = 'tr') {
    const entry = CHATBOT_STATUS_FIXED_TEXTS[kind];
    if (!entry) {
        throw new Error(`Unknown chatbot status text kind: ${String(kind)}`);
    }
    return entry[resolveLanguage(language)];
}

const LAST_UPDATED_TEMPLATES = Object.freeze({
    tr: (date) => `Son güncelleme: ${date}.`,
    en: (date) => `Last updated: ${date}.`,
    ru: (date) => `Последнее обновление: ${date}.`,
    tk: (date) => `Soňky täzelenme: ${date}.`,
    ar: (date) => `آخر تحديث: ${date}.`
});

const ISTANBUL_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Istanbul',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
});

/**
 * Formats an ISO-8601 or SQLite UTC timestamp as DD.MM.YYYY in the Europe/Istanbul timezone.
 * @param {unknown} value Timestamp such as `2026-11-27T10:00:00.000Z` or `2026-11-27 10:00:00`.
 * @returns {string|null} Formatted date, or `null` when missing or invalid.
 */
export function formatIstanbulDate(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    let isoText;
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(trimmed)) {
        isoText = `${trimmed.replace(' ', 'T')}Z`;
    } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
        isoText = trimmed;
    } else {
        return null;
    }
    const date = new Date(isoText);
    if (Number.isNaN(date.getTime())) return null;
    const parts = Object.fromEntries(
        ISTANBUL_DATE_FORMATTER.formatToParts(date).map((part) => [part.type, part.value])
    );
    return `${parts.day}.${parts.month}.${parts.year}`;
}

const MIGRATION_APPROVED_PTT_TEXTS = Object.freeze({
    tr: 'İkamet kartınız PTT aracılığıyla kayıtlı adresinize teslim edilecektir.',
    en: 'Your residence card will be delivered by PTT to your registered address.',
    ru: 'Карта ВНЖ будет доставлена почтой PTT по вашему адресу, указанному в заявке.',
    tk: 'Ýaşaýyş rugsady kartyňyz PTT arkaly hasaba alnan salgyňyza gowşurylar.',
    ar: 'سيتم تسليم بطاقة الإقامة الخاصة بك عبر PTT إلى عنوانك المسجّل.'
});

const REQUESTED_DOCUMENTS_TEMPLATES = Object.freeze({
    tr: (list, deadline) => `Ofisin sizden istediği belgeler: ${list}.${deadline ? ` Son tarih: ${deadline}.` : ''}`,
    en: (list, deadline) => `Documents requested from you by the office: ${list}.${deadline ? ` Deadline: ${deadline}.` : ''}`,
    ru: (list, deadline) => `Документы, запрошенные у вас офисом: ${list}.${deadline ? ` Крайний срок: ${deadline}.` : ''}`,
    tk: (list, deadline) => `Ofisiň sizden soran resminamalary: ${list}.${deadline ? ` Soňky möhlet: ${deadline}.` : ''}`,
    ar: (list, deadline) => `المستندات التي طلبها المكتب منك: ${list}.${deadline ? ` الموعد النهائي: ${deadline}.` : ''}`
});

const RESUBMISSION_DOCUMENTS_TEMPLATES = Object.freeze({
    tr: (count, list) => `Yeniden yüklemeniz istenen belge sayısı: ${count}${list ? ` (${list})` : ''}.`,
    en: (count, list) => `Documents you are asked to upload again: ${count}${list ? ` (${list})` : ''}.`,
    ru: (count, list) => `Документов для повторной загрузки: ${count}${list ? ` (${list})` : ''}.`,
    tk: (count, list) => `Täzeden ýüklemegiňiz soralan resminama sany: ${count}${list ? ` (${list})` : ''}.`,
    ar: (count, list) => `عدد المستندات المطلوب إعادة رفعها: ${count}${list ? ` (${list})` : ''}.`
});

const MAX_REQUESTED_DOCUMENT_NAMES = 5;
const MAX_REQUESTED_DOCUMENT_NAME_LENGTH = 60;

function cleanDocumentName(value) {
    if (typeof value !== 'string') return null;
    const cleaned = value.replace(/[\u0000-\u001F\u007F-\u009F]/gu, ' ').replace(/\s+/gu, ' ').trim();
    return cleaned ? cleaned.slice(0, MAX_REQUESTED_DOCUMENT_NAME_LENGTH) : null;
}

// Yalnızca takip sonucunda zaten bulunan alanlardan, kişisel veri içermeyen belge adları ve sayıları üretir.
function renderRequestedDocumentsNotes(result, language) {
    const notes = [];
    const open = result.application.missingDocuments;
    const names = Array.isArray(open?.documents)
        ? [...new Set(open.documents.map((entry) => cleanDocumentName(entry?.label)).filter(Boolean))]
            .slice(0, MAX_REQUESTED_DOCUMENT_NAMES)
        : [];
    if (names.length > 0) {
        notes.push(REQUESTED_DOCUMENTS_TEMPLATES[language](names.join(', '), formatIsoCalendarDate(open.deadline)));
    }
    const resubmission = Array.isArray(result.documents)
        ? result.documents.filter((document) => document?.status === 'resubmission_required')
        : [];
    if (resubmission.length > 0) {
        const messages = { ...(SESSION3_MESSAGES[language] || {}), ...(PUBLIC_MESSAGES[language] || {}) };
        const resubmissionNames = [...new Set(resubmission
            .map((document) => (typeof document?.label_key === 'string' ? cleanDocumentName(messages[document.label_key]) : null))
            .filter(Boolean))].slice(0, MAX_REQUESTED_DOCUMENT_NAMES);
        notes.push(RESUBMISSION_DOCUMENTS_TEMPLATES[language](resubmission.length, resubmissionNames.join(', ')));
    }
    return notes;
}

function formatIsoCalendarDate(value) {
    const match = typeof value === 'string' ? value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
    return match ? `${match[3]}.${match[2]}.${match[1]}` : null;
}

const NOTIFICATION_TIP_STATUSES = Object.freeze([
    'submitted',
    'under_review',
    'approved_for_processing',
    'sent_to_migration'
]);

const STATUS_NOTIFICATION_TIPS = Object.freeze({
    tr: 'Başvurunuz Göç İdaresine iletilince, Göç İdaresi onaylayınca veya bir belgeyi yeniden yüklemeniz gerekince size kendiliğinden e-posta göndeririz.',
    en: 'We automatically e-mail you when your application is forwarded to the Migration Authority, when the Migration Authority approves it, or when you need to upload a document again.',
    ru: 'Мы автоматически отправим вам письмо, когда заявка будет передана в Миграционное управление, когда управление её одобрит или когда нужно будет повторно загрузить документ.',
    tk: 'Arzaňyz Migrasiýa edarasyna iberilende, Migrasiýa edarasy ony tassyklanda ýa-da resminamany täzeden ýüklemeli bolanyňyzda size awtomatik e-poçta ibereris.',
    ar: 'نرسل إليك بريدًا إلكترونيًا تلقائيًا عند إرسال طلبك إلى إدارة الهجرة، وعند موافقة إدارة الهجرة عليه، وعندما تحتاج إلى رفع مستند مرة أخرى.'
});

/**
 * Renders a deterministic, privacy-minimized status summary from a public tracking lookup result.
 * Never echoes raw DTO strings, rejection reasons, free-text office messages, or personal fields.
 * In-progress statuses end with the notices that are sent by themselves; see migrationMailService and resubmissionMailService.
 * @param {{found?: boolean, application?: {status?: string}|null, documents?: Array<{status?: string}>}|null} result Public tracking lookup result.
 * @param {string} [language='tr'] Portal language (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {string} Fixed-template localized summary pointing to the localized tracking page name.
 */
export function renderStatusSummary(result, language = 'tr') {
    const resolvedLanguage = resolveLanguage(language);
    if (!result || result.found !== true || !result.application || typeof result.application !== 'object') {
        return CHATBOT_STATUS_FIXED_TEXTS.notFound[resolvedLanguage];
    }

    const rawStatus = result.application.status;
    const labels = APPLICATION_STATUS_LABELS[resolvedLanguage];
    const statusLabel = typeof rawStatus === 'string' && Object.hasOwn(labels, rawStatus)
        ? labels[rawStatus]
        : null;
    if (!statusLabel) {
        return CHATBOT_STATUS_FIXED_TEXTS.unknownStatus[resolvedLanguage];
    }

    const counts = summarizeDocumentCounts(result.documents);
    let summary = STATUS_SUMMARY_TEMPLATES[resolvedLanguage](statusLabel, counts);
    const lastUpdated = formatIstanbulDate(result.application.updated_at);
    if (lastUpdated) {
        summary = `${summary} ${LAST_UPDATED_TEMPLATES[resolvedLanguage](lastUpdated)}`;
    }
    if (rawStatus === 'sent_to_migration' && result.application.migration_missing_documents === true) {
        const missingNotice = formatMigrationMissingNotice(
            resolvedLanguage,
            result.application.migration_missing_deadline
        );
        summary = `${summary} ${missingNotice}`;
    }
    for (const note of renderRequestedDocumentsNotes(result, resolvedLanguage)) {
        summary = `${summary} ${note}`;
    }
    if (rawStatus === 'migration_approved') {
        summary = `${summary} ${MIGRATION_APPROVED_PTT_TEXTS[resolvedLanguage]}`;
    }
    if (NOTIFICATION_TIP_STATUSES.includes(rawStatus)) {
        summary = `${summary} ${STATUS_NOTIFICATION_TIPS[resolvedLanguage]}`;
    }
    return summary;
}

const LEGACY_STATUS_LABELS = Object.freeze({
    tr: Object.freeze({
        sent_to_migration: ['Göç İdaresine gönderildi'],
        migration_approved: ['Göç İdaresi onayladı']
    }),
    en: Object.freeze({
        sent_to_migration: ['Sent to Migration Authority'],
        migration_approved: []
    }),
    ru: Object.freeze({
        sent_to_migration: ['Передана в Миграционное управление'],
        migration_approved: ['Одобрена Миграционным управлением']
    }),
    tk: Object.freeze({
        sent_to_migration: ['Migrasiýa edarasyna iberildi'],
        migration_approved: []
    }),
    ar: Object.freeze({
        sent_to_migration: ['أُرسل إلى إدارة الهجرة'],
        migration_approved: ['وافقت إدارة الهجرة']
    })
});

/**
 * Extracts the canonical application status key from a fixed status-summary assistant message
 * by matching the exact localized label in `APPLICATION_STATUS_LABELS[language]` (or previous wording).
 * @param {string} replyText Assistant message text.
 * @param {string} [language='tr'] Portal language (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {string|null} Canonical status key or `null` when not a recognized status summary.
 */
export function extractStatusFromSummaryReply(replyText, language = 'tr') {
    if (typeof replyText !== 'string') return null;
    const resolvedLanguage = resolveLanguage(language);
    const trimmed = replyText.trim();
    const prefix = STATUS_SUMMARY_PREFIXES[resolvedLanguage];
    const pageNames = STATUS_SUMMARY_TRACKING_PAGE_NAMES[resolvedLanguage] || [];
    if (!prefix || !trimmed.startsWith(prefix) || !pageNames.some((name) => trimmed.includes(name))) {
        return null;
    }
    const labels = APPLICATION_STATUS_LABELS[resolvedLanguage];
    for (const [status, label] of Object.entries(labels)) {
        if (trimmed.startsWith(`${prefix}${label}.`)) {
            return status;
        }
    }
    const legacyLabels = LEGACY_STATUS_LABELS[resolvedLanguage] || {};
    for (const [status, candidates] of Object.entries(legacyLabels)) {
        if (candidates.some((label) => trimmed.startsWith(`${prefix}${label}.`))) {
            return status;
        }
    }
    return null;
}

/**
 * Finds the status key from the most recent fixed assistant status summary in conversation history.
 * Stops if a newer `notFound` or `unknownStatus` lookup reply appears after an older status summary.
 * @param {Array<{role?: string, content?: string}>} messages Conversation messages prior to the current user turn.
 * @param {string} [language='tr'] Portal language (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {string|null} Most recent known status key, or `null` if none applies.
 */
export function extractMostRecentStatusFromHistory(messages, language = 'tr') {
    if (!Array.isArray(messages) || messages.length === 0) return null;
    const resolvedLanguage = resolveLanguage(language);
    const notFoundText = CHATBOT_STATUS_FIXED_TEXTS.notFound[resolvedLanguage];
    const unknownStatusText = CHATBOT_STATUS_FIXED_TEXTS.unknownStatus[resolvedLanguage];

    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.role !== 'assistant' || typeof message.content !== 'string') continue;
        const trimmed = message.content.trim();
        const status = extractStatusFromSummaryReply(trimmed, resolvedLanguage);
        if (status) return status;
        if (trimmed === notFoundText || trimmed === unknownStatusText) {
            return null;
        }
    }
    return null;
}

/**
 * Returns the fixed localized next-step explanation for one canonical application status.
 * @param {string} status Canonical status key in `STATUS_NEXT_STEP_TEXTS`.
 * @param {string} [language='tr'] Portal language (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {string|null} Localized next-step text, or `null` when `status` is unknown.
 */
export function getStatusNextStepText(status, language = 'tr') {
    if (typeof status !== 'string' || !Object.hasOwn(STATUS_NEXT_STEP_TEXTS, status)) {
        return null;
    }
    return STATUS_NEXT_STEP_TEXTS[status][resolveLanguage(language)];
}

/**
 * Returns true when a reply equals one of the fixed localized `status_next_step` texts.
 * @param {string} replyText Candidate reply text.
 * @param {string} [language='tr'] Portal language (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {boolean} True if `replyText` matches a known next-step text for `language`.
 */
export function isStatusNextStepReply(replyText, language = 'tr') {
    if (typeof replyText !== 'string') return false;
    const resolvedLanguage = resolveLanguage(language);
    const trimmed = replyText.trim();
    return Object.values(STATUS_NEXT_STEP_TEXTS).some(
        (entry) => entry[resolvedLanguage] === trimmed
    );
}
