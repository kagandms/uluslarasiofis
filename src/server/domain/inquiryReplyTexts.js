// Gelen sorulara hazırlanan yanıt taslaklarının sabit gövde metinleri.
// Türkçe metinler ofis tarafından belirlenen resmî ifadelerdir. Diğer diller onay bekleyen taslaktır;
// bir dilde metin yoksa İngilizceye düşülür.

export const INQUIRY_REPLY_TEXTS = Object.freeze({
    // Başvuru Göç İdaresi'ne gönderilmiş: süre Göç İdaresi'ne bağlıdır.
    migration: Object.freeze({
        tr: 'Başvurunuz incelenerek Göç İdaresi\'ne iletilmiştir. Bundan sonraki değerlendirme ve sonuçlanma süresi tamamen Göç İdaresi\'nin takdirindedir; ofisimizin süreci hızlandırma veya yavaşlatma yönünde herhangi bir yetkisi bulunmamaktadır. Başvurunuzun durumunu "Başvurumu Sorgula" sayfasından takip edebilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your application has been reviewed and forwarded to the Migration Authority. The length of the evaluation and the final decision from this point depend entirely on the Migration Authority; our office has no authority to speed up or slow down the process. You can follow your application status on the "Track my application" page.',
        // DRAFT: needs office approval
        ru: 'Ваша заявка рассмотрена и передана в Миграционное управление. Дальнейшие сроки рассмотрения и вынесения решения полностью зависят от Миграционного управления; наш офис не имеет полномочий ускорить или замедлить этот процесс. Вы можете отслеживать статус вашей заявки на странице «Проверить статус заявки».',
        // DRAFT: needs office approval
        tk: 'Arzaňyz gözden geçirilip Migrasiýa edarasyna iberildi. Mundan beýläkki bahalandyryş we netije çykarylyş möhleti dolulygyna Migrasiýa edarasynyň ygtyýaryndadyr; ofisimiz bu işi çaltlaşdyrmak ýa-da haýallatmak babatda hiç hili ygtyýara eýe däldir. Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasyndan yzarlap bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'تمت مراجعة طلبك وإرساله إلى إدارة الهجرة. وتخضع مدة التقييم وإصدار القرار بعد هذه المرحلة لتقدير إدارة الهجرة بالكامل؛ ولا يملك مكتبنا أي صلاحية لتسريع الإجراءات أو إبطائها. يمكنك متابعة حالة طلبك عبر صفحة «تتبّع طلبي».'
    }),
    // Başvuru ofiste inceleniyor.
    review: Object.freeze({
        tr: 'Başvurunuz ofisimizde inceleme aşamasındadır. İnceleme tamamlanıp başvurunuz uygun bulunduğunda Göç İdaresi\'ne iletilecektir. Başvurunuzun durumunu "Başvurumu Sorgula" sayfasından takip edebilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your application is currently being reviewed by our office. Once the review is completed and your application is found suitable, it will be forwarded to the Migration Authority. You can follow your application status on the "Track my application" page.',
        // DRAFT: needs office approval
        ru: 'Ваша заявка находится на рассмотрении в нашем офисе. После завершения проверки и признания заявки соответствующей требованиям она будет передана в Миграционное управление. Вы можете отслеживать статус вашей заявки на странице «Проверить статус заявки».',
        // DRAFT: needs office approval
        tk: 'Arzaňyz ofisimizde barlag tapgyryndadyr. Barlag tamamlanyp, arzaňyz talaba laýyk diýlip tapylanda Migrasiýa edarasyna iberiler. Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasyndan yzarlap bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'طلبك قيد المراجعة حالياً في مكتبنا. وعند اكتمال المراجعة واستيفاء طلبك للشروط المطلوبة، سيتم إرساله إلى إدارة الهجرة. يمكنك متابعة حالة طلبك عبر صفحة «تتبّع طلبي».'
    }),
    // Yeniden belge istenmiş.
    resubmission: Object.freeze({
        tr: 'Başvurunuzda yeniden yüklemeniz gereken belgeler bulunmaktadır. Lütfen "Başvurumu Sorgula" sayfasında ITU başvuru numaranız ve öğrenci numaranızla giriş yaparak istenen belgeleri yükleyin.',
        // DRAFT: needs office approval
        en: 'Your application contains documents that you need to upload again. Please sign in on the "Track my application" page with your ITU application number and student number and upload the requested documents.',
        // DRAFT: needs office approval
        ru: 'В вашей заявке имеются документы, которые необходимо загрузить повторно. Пожалуйста, войдите на страницу «Проверить статус заявки», используя ваш номер заявки ITU и номер студента, и загрузите запрошенные документы.',
        // DRAFT: needs office approval
        tk: 'Arzaňyzda gaýtadan ýüklemeli resminamalaryňyz bar. «Arzamyň ýagdaýyny barla» sahypasyna ITU arza belgiňiz we talyp belgiňiz bilen girip, soralan resminamalary ýüklemegiňizi haýyş edýäris.',
        // DRAFT: needs office approval
        ar: 'يتضمن طلبك مستندات يلزم إعادة رفعها. يُرجى تسجيل الدخول في صفحة «تتبّع طلبي» باستخدام رقم طلب ITU الخاص بك ورقم الطالب، ورفع المستندات المطلوبة.'
    }),
    // Göç İdaresi'ne gönderilmiş başvuru için iptal/silme talebi.
    cancelActive: Object.freeze({
        tr: 'Başvurunuz Göç İdaresi\'ne iletilmiş olup aktif ve işlemdedir. Başvurunun sistemden silinmesine gerek yoktur; silinmesi hâlinde de aynı kişi için yeni bir başvuru alınamaz. Süreç Göç İdaresi\'nin değerlendirmesine bağlı olarak devam etmektedir.',
        // DRAFT: needs office approval
        en: 'Your application has been forwarded to the Migration Authority and is active and in progress. There is no need to delete it from the system; even if it were deleted, a new application cannot be accepted for the same person. The process continues according to the Migration Authority\'s evaluation.',
        // DRAFT: needs office approval
        ru: 'Ваша заявка передана в Миграционное управление, является активной и находится в обработке. Удалять заявку из системы не требуется; даже в случае её удаления подача новой заявки для того же лица невозможна. Процесс продолжается в соответствии с рассмотрением Миграционного управления.',
        // DRAFT: needs office approval
        tk: 'Arzaňyz Migrasiýa edarasyna iberilen bolup, işjeňdir we işlenilýär. Arzany ulgamdan pozmak zerur däldir; pozulan ýagdaýynda hem şol bir adam üçin täze arza kabul edilip bilinmez. İş Migrasiýa edarasynyň bahalandyrmasyna baglylykda dowam edýär.',
        // DRAFT: needs office approval
        ar: 'تم إرسال طلبك إلى إدارة الهجرة وهو نشط وقيد المعالجة. لا حاجة لحذف الطلب من النظام؛ وحتى في حال حذفه، لا يمكن قبول طلب جديد للشخص نفسه. وتستمر الإجراءات وفقاً لتقييم إدارة الهجرة.'
    }),
    // İzin süresi doluyor / polise ne gösterilecek.
    police: Object.freeze({
        tr: 'Başvurunuz Göç İdaresi\'ne iletilmişse, kimlik kartınız çıkana kadar yetkililere göstermek üzere ofisimizden tebligat (başvuru teslim) belgesi alabilirsiniz. Belgeyi teslim almak için ofisimize gelmeniz gerekmektedir.',
        // DRAFT: needs office approval
        en: 'If your application has been forwarded to the Migration Authority, you can obtain a notification (application submission) document from our office to show to the authorities until your residence card is issued. You need to visit our office to collect it.',
        // DRAFT: needs office approval
        ru: 'Если ваша заявка передана в Миграционное управление, вы можете получить в нашем офисе документ-уведомление (подтверждение подачи заявки) для предъявления уполномоченным органам до выпуска вашей карты ВНЖ. Для получения документа вам необходимо прийти в наш офис.',
        // DRAFT: needs office approval
        tk: 'Arzaňyz Migrasiýa edarasyna iberilen bolsa, ýaşaýyş rugsady kartyňyz çykýança ygtyýarly edaralara görkezmek üçin ofisimizden bildiriş (arza tabşyryş) resminamasyny alyp bilersiňiz. Resminamany almak üçin ofisimize gelmegiňiz zerurdyr.',
        // DRAFT: needs office approval
        ar: 'إذا كان طلبك قد أُرسل إلى إدارة الهجرة، يمكنك الحصول من مكتبنا على وثيقة إشعار (إثبات تسليم الطلب) لإبرازها للسلطات المختصة لحين صدور بطاقة الإقامة الخاصة بك. ويلزم حضورك إلى مكتبنا لاستلام الوثيقة.'
    }),
    // Göç İdaresi'nden gelen eksik evrak bildirimi.
    immigrationMissing: Object.freeze({
        tr: 'Göç İdaresi tarafından size eksik belge bildirimi yapılmışsa, eksik belgelerin tamamlanması için ofisimize gelmeniz gerekmektedir.',
        // DRAFT: needs office approval
        en: 'If the Migration Authority has notified you of missing documents, you need to visit our office so the missing documents can be completed.',
        // DRAFT: needs office approval
        ru: 'Если Миграционное управление направило вам уведомление о недостающих документах, вам необходимо прийти в наш офис для восполнения недостающих документов.',
        // DRAFT: needs office approval
        tk: 'Migrasiýa edarasy tarapyndan size ýetmeýän resminama barada habar berlen bolsa, ýetmeýän resminamalary tamamlamak üçin ofisimize gelmegiňiz zerurdyr.',
        // DRAFT: needs office approval
        ar: 'إذا أرسلت لك إدارة الهجرة إشعاراً بوجود مستندات ناقصة، فيلزم حضورك إلى مكتبنا لاستكمال المستندات الناقصة.'
    }),
    // Gönderilmemiş taslak başvuru.
    unsubmittedDraft: Object.freeze({
        tr: 'Başvurunuz sistemde tamamlanıp gönderilmemiş bir taslak olarak görünüyor. Başvuru numaranızı ana sayfadaki "Başvuru Numaramı Unuttum" bölümünden alabilir, ardından "Başvuruma Devam Et" ile başvurunuzu tamamlayabilirsiniz.',
        // DRAFT: needs office approval
        en: 'Your application appears in the system as a draft that has not been completed and submitted. You can get your application number from the "I Forgot My Application Number" section on the home page and then complete your application with "Continue My Application".',
        // DRAFT: needs office approval
        ru: 'Ваша заявка отображается в системе как незавершённый и неотправленный черновик. Вы можете получить номер заявки в разделе «Я забыл(а) номер заявки» на главной странице, а затем завершить оформление заявки через «Продолжить заявку».',
        // DRAFT: needs office approval
        tk: 'Arzaňyz ulgamda tamamlanmadyk we iberilmedik taslama hökmünde görünýär. Arza belgiňizi baş sahypadaky «Arza belgimi unutdym» bölüminden alyp, soňra «Arzama dowam et» arkaly arzaňyzy tamamlap bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'يظهر طلبك في النظام كمسودة غير مكتملة ولم يتم إرسالها. يمكنك الحصول على رقم طلبك من قسم «نسيت رقم الطلب» في الصفحة الرئيسية، ثم استكمال طلبك عبر «متابعة طلبي».'
    }),
    // Belge yükleme / oturum sorunu.
    upload: Object.freeze({
        tr: 'Güvenlik nedeniyle belirli bir süre işlem yapılmadığında oturum sona erer. Lütfen "Başvurumu Sorgula" sayfasında ITU başvuru numaranız ve öğrenci numaranızla yeniden giriş yaparak belgelerinizi tekrar yüklemeyi deneyin. Sorun devam ederse bize yazabilirsiniz.',
        // DRAFT: needs office approval
        en: 'For security reasons your session ends after a period of inactivity. Please sign in again on the "Track my application" page with your ITU application number and student number and try uploading your documents again. If the problem continues, please write to us.',
        // DRAFT: needs office approval
        ru: 'По соображениям безопасности сеанс завершается после периода бездействия. Пожалуйста, войдите повторно на страницу «Проверить статус заявки» с вашим номером заявки ITU и номером студента и попробуйте загрузить документы ещё раз. Если проблема сохраняется, вы можете написать нам.',
        // DRAFT: needs office approval
        tk: 'Howpsuzlyk sebäpli belli bir wagt hiç hili hereket edilmese, sessiýa tamamlanýar. «Arzamyň ýagdaýyny barla» sahypasyna ITU arza belgiňiz we talyp belgiňiz bilen täzeden girip, resminamalaryňyzy gaýtadan ýüklemäge synanyşmagyňyzy haýyş edýäris. Mesele dowam etse, bize ýazyp bilersiňiz.',
        // DRAFT: needs office approval
        ar: 'لأسباب أمنية، تنتهي الجلسة عند عدم إجراء أي عملية لفترة معينة. يُرجى تسجيل الدخول مجدداً في صفحة «تتبّع طلبي» باستخدام رقم طلب ITU الخاص بك ورقم الطالب ومحاولة رفع مستنداتك مرة أخرى. وإذا استمرت المشكلة، يمكنك مراسلتنا.'
    })
});

/**
 * Bir metin grubundan istenen dildeki metni seçer; yoksa İngilizceye düşer.
 * @param {Record<string, string>} group `INQUIRY_REPLY_TEXTS` içindeki bir grup.
 * @param {string} language Dil kodu (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {string} Seçilen metin.
 */
export function pickInquiryReplyText(group, language) {
    return group[language] ?? group.en;
}
