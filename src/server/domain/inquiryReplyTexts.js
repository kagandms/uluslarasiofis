// Gelen sorulara hazırlanan yanıt taslaklarının sabit gövde metinleri.
// Türkçe metinler ofis tarafından belirlenen resmî ifadelerdir; EN/RU/TK/AR metinleri
// portal buton adları, dilbilgisi ve resmî hitap tutarlılığı açısından doğrulandı (2026-12-11).
// Bir dilde metin yoksa İngilizceye düşülür.

export const INQUIRY_REPLY_TEXTS = Object.freeze({
    // Başvuru Göç İdaresi'ne gönderilmiş: süre Göç İdaresi'ne bağlıdır.
    migration: Object.freeze({
        tr: 'Başvurunuz incelenerek Göç İdaresi\'ne iletilmiştir. Bundan sonraki değerlendirme ve sonuçlanma süresi tamamen Göç İdaresi\'nin takdirindedir; ofisimizin süreci hızlandırma veya yavaşlatma yönünde herhangi bir yetkisi bulunmamaktadır. Başvurunuzun durumunu "Başvurumu Sorgula" sayfasından takip edebilirsiniz.',
        en: 'Your application has been reviewed and forwarded to the Migration Authority. The length of the evaluation and the final decision from this point depend entirely on the Migration Authority; our office has no authority to speed up or slow down the process. You can follow your application status on the "Track my application" page.',
        ru: 'Ваша заявка рассмотрена и передана в Миграционное управление. Дальнейшие сроки рассмотрения и вынесения решения полностью зависят от Миграционного управления; наш офис не имеет полномочий ускорить или замедлить этот процесс. Вы можете отслеживать статус вашей заявки на странице «Проверить статус заявки».',
        tk: 'Arzaňyz gözden geçirilip Migrasiýa edarasyna iberildi. Mundan beýläkki bahalandyryş we netije çykarylyş möhleti dolulygyna Migrasiýa edarasynyň ygtyýaryndadyr; ofisimiz bu işi çaltlaşdyrmak ýa-da haýallatmak babatda hiç hili ygtyýara eýe däldir. Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasyndan yzarlap bilersiňiz.',
        ar: 'تمت مراجعة طلبكم وإرساله إلى إدارة الهجرة. وتخضع مدة التقييم وإصدار القرار بعد هذه المرحلة لتقدير إدارة الهجرة بالكامل؛ ولا يملك مكتبنا أي صلاحية لتسريع الإجراءات أو إبطائها. يمكنكم متابعة حالة طلبكم عبر صفحة «تتبّع طلبي».'
    }),
    // Başvuru ofiste inceleniyor.
    review: Object.freeze({
        tr: 'Başvurunuz ofisimizde inceleme aşamasındadır. İnceleme tamamlanıp başvurunuz uygun bulunduğunda Göç İdaresi\'ne iletilecektir. Başvurunuzun durumunu "Başvurumu Sorgula" sayfasından takip edebilirsiniz.',
        en: 'Your application is currently being reviewed by our office. Once the review is completed and your application is found suitable, it will be forwarded to the Migration Authority. You can follow your application status on the "Track my application" page.',
        ru: 'Ваша заявка находится на рассмотрении в нашем офисе. После завершения проверки и признания заявки соответствующей требованиям она будет передана в Миграционное управление. Вы можете отслеживать статус вашей заявки на странице «Проверить статус заявки».',
        tk: 'Arzaňyz ofisimizde barlag tapgyryndadyr. Barlag tamamlanyp, arzaňyz talaba laýyk diýlip tapylanda Migrasiýa edarasyna iberiler. Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasyndan yzarlap bilersiňiz.',
        ar: 'طلبكم قيد المراجعة حالياً في مكتبنا. وعند اكتمال المراجعة واستيفاء طلبكم للشروط المطلوبة، سيتم إرساله إلى إدارة الهجرة. يمكنكم متابعة حالة طلبكم عبر صفحة «تتبّع طلبي».'
    }),
    // Yeniden belge istenmiş.
    resubmission: Object.freeze({
        tr: 'Başvurunuzda yeniden yüklemeniz gereken belgeler bulunmaktadır. Lütfen "Başvurumu Sorgula" sayfasında ITU başvuru numaranız ve öğrenci numaranızla giriş yaparak istenen belgeleri yükleyin.',
        en: 'Your application contains documents that you need to upload again. Please sign in on the "Track my application" page with your ITU application number and student number and upload the requested documents.',
        ru: 'В вашей заявке имеются документы, которые необходимо загрузить повторно. Пожалуйста, войдите на страницу «Проверить статус заявки», используя ваш номер заявки ITU и номер студента, и загрузите запрошенные документы.',
        tk: 'Arzaňyzda gaýtadan ýüklemeli resminamalaryňyz bar. «Arzamyň ýagdaýyny barla» sahypasyna ITU arza belgiňiz we talyp belgiňiz bilen girip, soralan resminamalary ýüklemegiňizi haýyş edýäris.',
        ar: 'يتضمن طلبكم مستندات يلزم إعادة رفعها. يُرجى تسجيل الدخول في صفحة «تتبّع طلبي» باستخدام رقم طلب ITU الخاص بكم ورقم الطالب، ورفع المستندات المطلوبة.'
    }),
    // Göç İdaresi'ne gönderilmiş başvuru için iptal/silme talebi.
    cancelActive: Object.freeze({
        tr: 'Başvurunuz Göç İdaresi\'ne iletilmiş olup aktif ve işlemdedir. Başvurunun sistemden silinmesine gerek yoktur; silinmesi hâlinde de aynı kişi için yeni bir başvuru alınamaz. Süreç Göç İdaresi\'nin değerlendirmesine bağlı olarak devam etmektedir.',
        en: 'Your application has been forwarded to the Migration Authority and is active and in progress. There is no need to delete it from the system; even if it were deleted, a new application cannot be accepted for the same person. The process continues according to the Migration Authority\'s evaluation.',
        ru: 'Ваша заявка передана в Миграционное управление, является активной и находится в обработке. Удалять заявку из системы не требуется; даже в случае её удаления подача новой заявки для того же лица невозможна. Процесс продолжается в соответствии с рассмотрением Миграционного управления.',
        tk: 'Arzaňyz Migrasiýa edarasyna iberilen bolup, işjeňdir we işlenilýär. Arzany ulgamdan pozmak zerur däldir; pozulan ýagdaýynda hem şol bir adam üçin täze arza kabul edilip bilinmez. İş Migrasiýa edarasynyň bahalandyrmasyna baglylykda dowam edýär.',
        ar: 'تم إرسال طلبكم إلى إدارة الهجرة وهو نشط وقيد المعالجة. لا حاجة لحذف الطلب من النظام؛ وحتى في حال حذفه، لا يمكن قبول طلب جديد للشخص نفسه. وتستمر الإجراءات وفقاً لتقييم إدارة الهجرة.'
    }),
    // İzin süresi doluyor / polise ne gösterilecek.
    police: Object.freeze({
        tr: 'Başvurunuz Göç İdaresi\'ne iletilmişse, kimlik kartınız çıkana kadar yetkililere göstermek üzere ofisimizden tebligat (başvuru teslim) belgesi alabilirsiniz. Belgeyi teslim almak için ofisimize gelmeniz gerekmektedir.',
        en: 'If your application has been forwarded to the Migration Authority, you can obtain a notification (application submission) document from our office to show to the authorities until your residence card is issued. You need to visit our office to collect it.',
        ru: 'Если ваша заявка передана в Миграционное управление, вы можете получить в нашем офисе документ-уведомление (подтверждение подачи заявки) для предъявления уполномоченным органам до выпуска вашей карты ВНЖ. Для получения документа вам необходимо прийти в наш офис.',
        tk: 'Arzaňyz Migrasiýa edarasyna iberilen bolsa, ýaşaýyş rugsady kartyňyz çykýança ygtyýarly edaralara görkezmek üçin ofisimizden bildiriş (arza tabşyryş) resminamasyny alyp bilersiňiz. Resminamany almak üçin ofisimize gelmegiňiz zerurdyr.',
        ar: 'إذا كان طلبكم قد أُرسل إلى إدارة الهجرة، يمكنكم الحصول من مكتبنا على وثيقة إشعار (إثبات تسليم الطلب) لإبرازها للسلطات المختصة لحين صدور بطاقة الإقامة الخاصة بكم. ويلزم حضوركم إلى مكتبنا لاستلام الوثيقة.'
    }),
    // Göç İdaresi'nden gelen eksik evrak bildirimi.
    immigrationMissing: Object.freeze({
        tr: 'Göç İdaresi tarafından size eksik belge bildirimi yapılmışsa, eksik belgelerin tamamlanması için ofisimize gelmeniz gerekmektedir.',
        en: 'If the Migration Authority has notified you of missing documents, please visit our office to complete them.',
        ru: 'Если Миграционное управление направило вам уведомление о недостающих документах, вам необходимо прийти в наш офис, чтобы донести их.',
        tk: 'Migrasiýa edarasy tarapyndan size ýetmeýän resminama barada habar berlen bolsa, şol resminamalary tamamlamak üçin ofisimize gelmegiňiz zerurdyr.',
        ar: 'إذا أرسلت إليكم إدارة الهجرة إشعاراً بوجود مستندات ناقصة، فيلزم حضوركم إلى مكتبنا لاستكمالها.'
    }),
    // Gönderilmemiş taslak başvuru.
    unsubmittedDraft: Object.freeze({
        tr: 'Başvurunuz sistemde tamamlanıp gönderilmemiş bir taslak olarak görünüyor. Başvuru numaranızı ana sayfadaki "Başvuru Numaramı Unuttum" bölümünden alabilir, ardından "Başvuruma Devam Et" ile başvurunuzu tamamlayabilirsiniz.',
        en: 'Your application appears in the system as a draft that has not been completed and submitted. You can get your application number from the "I Forgot My Application Number" section on the home page and then complete your application with "Continue My Application".',
        ru: 'Ваша заявка отображается в системе как незавершённый и неотправленный черновик. Вы можете получить номер заявки в разделе «Я забыл(а) номер заявки» на главной странице, а затем завершить оформление заявки через «Продолжить заявку».',
        tk: 'Arzaňyz ulgamda tamamlanmadyk we iberilmedik taslama hökmünde görünýär. Arza belgiňizi baş sahypadaky «Arza belgimi unutdym» bölüminden alyp, soňra «Arzany dowam et» arkaly arzaňyzy tamamlap bilersiňiz.',
        ar: 'يظهر طلبكم في النظام كمسودة غير مكتملة ولم يتم إرسالها. يمكنكم الحصول على رقم طلبكم من قسم «نسيت رقم الطلب» في الصفحة الرئيسية، ثم استكمال طلبكم عبر «متابعة طلبي».'
    }),
    // Başvuru Göç İdaresi'ne gönderilmiş (tarih sorulduğunda güncelleme tarihiyle birlikte).
    migrationWithDate: Object.freeze({
        tr: 'Başvurunuz {date} tarihinde Göç İdaresi\'ne iletilmiştir. Bundan sonraki değerlendirme ve sonuçlanma süresi tamamen Göç İdaresi\'nin takdirindedir; ofisimizin süreci hızlandırma veya yavaşlatma yönünde herhangi bir yetkisi bulunmamaktadır. Başvurunuzun durumunu "Başvurumu Sorgula" sayfasından ITU başvuru numaranızla takip edebilirsiniz.',
        en: 'Your application was forwarded to the Migration Authority on {date}. The length of the evaluation and the final decision from this point depend entirely on the Migration Authority; our office has no authority to speed up or slow down the process. You can follow your application status on the "Track my application" page using your ITU application number.',
        ru: 'Ваша заявка была передана в Миграционное управление {date}. Дальнейшие сроки рассмотрения и вынесения решения полностью зависят от Миграционного управления; наш офис не имеет полномочий ускорить или замедлить этот процесс. Вы можете отслеживать статус заявки на странице «Проверить статус заявки» по вашему номеру заявки ITU.',
        tk: 'Arzaňyz {date} senesinde Migrasiýa edarasyna iberildi. Mundan beýläkki bahalandyryş we netije çykarylyş möhleti dolulygyna Migrasiýa edarasynyň ygtyýaryndadyr; ofisimiz bu işi çaltlaşdyrmak ýa-da haýallatmak babatda hiç hili ygtyýara eýe däldir. Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasyndan ITU arza belgiňiz bilen yzarlap bilersiňiz.',
        ar: 'تم إرسال طلبكم إلى إدارة الهجرة بتاريخ {date}. وتخضع مدة التقييم وإصدار القرار بعد هذه المرحلة لتقدير إدارة الهجرة بالكامل؛ ولا يملك مكتبنا أي صلاحية لتسريع الإجراءات أو إبطائها. يمكنكم متابعة حالة طلبكم عبر صفحة «تتبّع طلبي» باستخدام رقم طلب ITU الخاص بكم.'
    }),
    // Başvuru türü sonradan değiştirilemez.
    typeImmutable: Object.freeze({
        tr: 'Başvuru gönderildikten sonra başvuru türü (ilk başvuru, uzatma/yenileme veya geçiş) sistem üzerinden sonradan değiştirilememektedir. Durumunuzun değerlendirilmesi için lütfen ofisimizle iletişime geçin.',
        en: 'Once an application has been submitted, the application type (first-time application, extension/renewal, or transition) cannot be changed afterward in the system. Please contact our office so your situation can be evaluated.',
        ru: 'После отправки заявки тип заявления (первичное обращение, продление или переход) изменить в системе невозможно. Пожалуйста, свяжитесь с нашим офисом для рассмотрения вашей ситуации.',
        tk: 'Arza iberilenden soň arza görnüşini (ilkinji arza, uzaltma/täzeleme ýa-da geçiş) ulgamda soňra üýtgedip bolmaýar. Ýagdaýyňyza seredilmegi üçin ofisimiz bilen habarlaşmagyňyzy haýyş edýäris.',
        ar: 'بعد إرسال الطلب لا يمكن تغيير نوع الطلب (طلب أول مرة أو تمديد/تجديد أو انتقال) لاحقاً عبر النظام. يُرجى التواصل مع مكتبنا لتقييم حالتكم.'
    }),
    // Ödeme / harç / dekont onayları muhasebe biriminin konusudur.
    payment: Object.freeze({
        tr: 'Ödeme, harç ve dekont onaylarıyla ilgili işlemler ofisimiz tarafından yürütülmemektedir. Ödemenizin durumu ve onay tarihi hakkında bilgi almak için lütfen üniversitemizin Muhasebe (Mali İşler) birimiyle iletişime geçin.',
        en: 'Payment, fee, and receipt approvals are not handled by our office. Please contact the university\'s Accounting (Financial Affairs) office for information about your payment status and approval date.',
        ru: 'Вопросы оплаты, пошлин и подтверждения квитанций не относятся к нашему офису. Для получения информации о статусе и дате подтверждения платежа обратитесь в бухгалтерию (финансовый отдел) университета.',
        tk: 'Töleg, paç we kwitansiýa tassyklamalary ofisimiz tarapyndan amala aşyrylmaýar. Tölegiňiziň ýagdaýy we tassyklanan senesi barada maglumat almak üçin uniwersitetimiziň Buhgalteriýa (Maliýe işleri) bölümi bilen habarlaşmagyňyzy haýyş edýäris.',
        ar: 'لا يتولى مكتبنا إجراءات الدفع أو الرسوم أو اعتماد الإيصالات. يُرجى التواصل مع قسم المحاسبة (الشؤون المالية) بالجامعة للاستفسار عن حالة الدفع وتاريخ اعتماده.'
    }),
    // Belge yükleme / oturum sorunu.
    upload: Object.freeze({
        tr: 'Güvenlik nedeniyle belirli bir süre işlem yapılmadığında oturum sona erer. Lütfen ITU başvuru numaranızı ve öğrenci numaranızı doğru yazdığınızdan emin olup "Başvurumu Sorgula" sayfasında yeniden giriş yapın ve belgelerinizi tekrar yüklemeyi deneyin. Bir PDF dosyası okunamıyorsa belgeleri tek tek yüklemeyi deneyebilirsiniz. Sorun devam ederse bize yazabilirsiniz.',
        en: 'For security reasons your session ends after a period of inactivity. Please make sure your ITU application number and student number are correct, sign in again on the "Track my application" page and try uploading your documents again. If a PDF cannot be read, try uploading the documents one by one. If the problem continues, please write to us.',
        ru: 'По соображениям безопасности сеанс завершается после периода бездействия. Пожалуйста, убедитесь, что номер заявки ITU и номер студента указаны верно, войдите повторно на страницу «Проверить статус заявки» и попробуйте загрузить документы ещё раз. Если PDF-файл не читается, попробуйте загружать документы по одному. Если проблема сохраняется, вы можете написать нам.',
        tk: 'Howpsuzlyk sebäpli belli bir wagt hiç hili hereket edilmese, sessiýa tamamlanýar. ITU arza belgiňiziň we talyp belgiňiziň dogrydygyny barlap, «Arzamyň ýagdaýyny barla» sahypasyna täzeden giriň we resminamalaryňyzy gaýtadan ýüklemäge synanyşyň. PDF faýl okalmasa, resminamalary birin-birin ýüklemäge synanyşyp bilersiňiz. Mesele dowam etse, bize ýazyp bilersiňiz.',
        ar: 'لأسباب أمنية، تنتهي الجلسة عند عدم إجراء أي عملية لفترة معينة. يُرجى التأكد من صحة رقم طلب ITU ورقم الطالب، ثم تسجيل الدخول مجدداً في صفحة «تتبّع طلبي» ومحاولة رفع مستنداتكم مرة أخرى. وإذا تعذرت قراءة ملف PDF، يمكنكم رفع المستندات واحداً تلو الآخر. وإذا استمرت المشكلة، يمكنكم مراسلتنا.'
    }),
    // Göç İdaresi onayı: ikamet kartı PTT ile kayıtlı adrese gönderilir.
    migrationApproved: Object.freeze({
        tr: 'Başvurunuz Göç İdaresi tarafından onaylanmıştır. İkamet kartınız PTT aracılığıyla kayıtlı adresinize teslim edilecektir. Başvurunuzun durumunu "Başvurumu Sorgula" sayfasından takip edebilirsiniz.',
        en: 'Your application has been approved by the Migration Authority. Your residence card will be delivered by PTT to your registered address. You can follow your application status on the "Track my application" page.',
        ru: 'Ваша заявка одобрена Миграционным управлением. Карта ВНЖ будет доставлена почтой PTT по вашему адресу, указанному в заявке. Вы можете отслеживать статус вашей заявки на странице «Проверить статус заявки».',
        tk: 'Arzaňyz Migrasiýa edarasy tarapyndan tassyklandy. Ýaşaýyş rugsady kartyňyz PTT arkaly hasaba alnan salgyňyza gowşurylar. Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasyndan yzarlap bilersiňiz.',
        ar: 'تمت الموافقة على طلبكم من قِبل إدارة الهجرة. سيتم تسليم بطاقة الإقامة الخاصة بكم عبر PTT إلى عنوانكم المسجّل. يمكنكم متابعة حالة طلبكم عبر صفحة «تتبّع طلبي».'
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
