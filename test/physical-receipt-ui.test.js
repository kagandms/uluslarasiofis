import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createPhysicalReceiptTemplate } from '../src/services/physical-receipt-template.js';
import { renderPhysicalIntakes } from '../src/staff/physical-intake-view.js';
import { createApplicationQueueFilters, splitNoteStatus } from '../src/staff/application-queue-filters.js';
import { initializeApplicationTracking } from '../src/public/applicationTracking.js';
import { createPhysicalTrackingPanel } from '../src/public/physical-application-tracking.js';
import { buildDocumentAssetUrl,waitDocumentAssets } from '../src/services/document-logo-loader.js';

const SNAPSHOT={first_name:'<script>Synthetic</script>',last_name:'Русский العربية',passport_number:'TEST',application_date:'2026-10-12',tracking_reference:'ITU-26-ABCDEFG',portal_origin:'https://portal.test'};

test('receipt HTML escapes student content and shares five localized cover notices',()=>{
    const dom=new JSDOM('<main></main>');

    const root=createPhysicalReceiptTemplate(dom.window.document,SNAPSHOT,{university:'data:image/png;base64,test',migration:'data:image/png;base64,test'});

    assert.equal(root.querySelector('script'),null);assert.match(root.textContent,/<script>Synthetic<\/script>/);
    assert.equal(root.querySelectorAll('.cover-language-card').length,5);assert.equal(root.querySelector('.cover-language-copy[lang=ar]').dir,'rtl');
    assert.equal(root.querySelector('.physical-receipt-code').dir,'ltr');assert.equal(root.querySelectorAll('img').length,2);
    assert.equal(root.querySelectorAll('.cover-language-copy strong').length,5);
    assert.match(root.querySelector('.cover-language-copy[lang=tr] strong').textContent,/onaylandığını göstermez/);
    dom.window.close();
});

test('metadata-first creation has no PDF prerequisite and requires explicit application type',()=>{
    const dom=new JSDOM('<main></main>');const root=dom.window.document.querySelector('main');let allocations=0;
    const state={view:'create',isMetadataFirst:true,receiptConfig:{today:'2026-10-12'},draft:{application_date:'2026-10-13',application_type:''},message:'Synthetic'};

    renderPhysicalIntakes(root,state,{assignReference:()=>{allocations++;},back:()=>{},create:()=>{}});
    const assign=root.querySelector('.physical-receipt-assign');
    assert.equal(assign.disabled,true);
    assign.click();

    assert.equal(allocations,0);assert.match(root.textContent,/İleri bir teslim tarihi/);assert.equal(root.querySelector('select').value,'');
    root.querySelector('select').value='initial';root.querySelector('select').dispatchEvent(new dom.window.Event('change'));
    assert.equal(assign.disabled,false);assign.click();assert.equal(allocations,1);
    assert.equal(root.querySelector('a[href^=blob]'),null);assert.equal(root.querySelector('input[type=file]'),null);
    assert.equal([...root.querySelectorAll('button')].find(button=>button.textContent==='Oluştur ve Yazdır').disabled,true);
    dom.window.close();
});

test('closed intake keeps compact A4 download and hides removed management controls',()=>{
    const dom=new JSDOM('<main></main>');const root=dom.window.document.querySelector('main');
    const intake={id:'synthetic',tracking_reference:SNAPSHOT.tracking_reference,application_date:SNAPSHOT.application_date,processing_closed_at:'2026-10-12',processing_closure_reason:'Synthetic closure',status:'under_review',metadata_version:2};

    renderPhysicalIntakes(root,{view:'detail',detail:{intake,files:[],allowed_transitions:[],receipts:[{id:'receipt',document_version:1,state:'ready',metadata_version:1}]},printAttempts:[{id:'attempt',status:'unknown',blocks_new_attempt:1}]},{});

    assert.ok(root.querySelector('button.physical-receipt-download'));
    assert.equal(root.querySelector('button.physical-receipt-download').textContent,'Dosya Kapağı Yazdır');
    assert.doesNotMatch(root.textContent,/A4 Hazırla|A4 Yazdır|Manuel Yazdır|Ofis İşlemini Kapat|Kaydı Yenile|awaiting_content|unknown/);
    assert.equal([...root.querySelectorAll('button')].some(button=>['PDF Ekle','Bilgileri Düzenle','Baskıyı Güvenle İptal Et'].includes(button.textContent)),false);
    dom.window.close();
});

test('the shared lookup accepts a physical ITU code and renders its status',async()=>{
    const dom=new JSDOM('<main></main>',{url:'https://portal.test'});const document=dom.window.document;const root=document.querySelector('main');
    const payload={found:true,tracking_reference:'ITU-26-ABCDEFG',application_date:'2026-10-12',office_status:'under_review',updated_at:'2026-10-12T13:00:00Z'};
    const api={lookupPhysicalApplicationTracking:async()=>payload};
    await initializeApplicationTracking(root,api);
    assert.equal(root.querySelectorAll('input[name=reference_number]').length,1);
    root.querySelector('input[name=reference_number]').value='ITU-26-ABCDEFG';
    root.querySelector('[name=student_number]').value='12345';
    root.querySelector('.tracking-lookup-form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
    await new Promise(resolve=>setImmediate(resolve));

    assert.equal(root.firstElementChild.classList.contains('physical-tracking-panel'),true);
    assert.match(root.textContent,/Dosyanız inceleniyor/);
    document.documentElement.lang='ar';document.dispatchEvent(new dom.window.Event('public:locale-changed'));
    assert.match(root.firstElementChild.textContent,/ITU-26-ABCDEFG/);
    dom.window.close();
});

test('physical tracking renders a rejection reason as plain text',async()=>{
    const dom=new JSDOM('<main></main>',{url:'https://portal.test'});const panel=createPhysicalTrackingPanel(dom.window.document);
    const originalFetch=globalThis.fetch;
    globalThis.fetch=async()=>({ok:true,json:async()=>({found:true,tracking_reference:'ITU-26-ABCDEFG',application_date:'2026-10-12',
        office_status:'rejected',rejection_reason:'<script>unsafe</script>',updated_at:'2026-10-12T13:00:00Z'})});
    try {
        panel.querySelector('input[name=tracking_reference]').value='ITU-26-ABCDEFG';
        panel.querySelector('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
        await new Promise(resolve=>setImmediate(resolve));

        assert.match(panel.textContent,/Ret gerekçesi/);
        assert.match(panel.textContent,/Dosyanız reddedildi/);
        assert.match(panel.textContent,/<script>unsafe<\/script>/);
        assert.equal(panel.querySelector('script'),null);
    } finally {
        globalThis.fetch=originalFetch;dom.window.close();
    }
});

test('shared logo readiness waits for both image decodes and rejects missing dimensions',async()=>{
    const dom=new JSDOM('<main><img><img></main>');const root=dom.window.document.querySelector('main');let decodes=0;
    for(const image of root.querySelectorAll('img')) {
        image.decode=async()=>{decodes++;};Object.defineProperty(image,'naturalWidth',{value:100,configurable:true});Object.defineProperty(image,'naturalHeight',{value:100});
    }
    Object.defineProperty(dom.window.document,'fonts',{value:{ready:Promise.resolve()}});

    await waitDocumentAssets(root);
    Object.defineProperty(root.querySelector('img'),'naturalWidth',{value:0});

    assert.equal(decodes,2);await assert.rejects(()=>waitDocumentAssets(root));assert.equal(buildDocumentAssetUrl('goc_logo.png'),'/goc_logo.png');
    dom.window.close();
});

test('metadata edits warn about future dates while preserving the assigned tracking number',()=>{
    const dom=new JSDOM('<main></main>');const root=dom.window.document.querySelector('main');
    const intake={id:'synthetic',first_name:'Synthetic',last_name:'Student',passport_number:'TEST',application_type:'initial',application_date:'2026-10-12',tracking_reference:'ITU-26-ABCDEFG',metadata_version:1,status:'under_review'};
    const state={view:'detail',detail:{intake,files:[],receipts:[],allowed_transitions:[]},receiptConfig:{today:'2026-10-12'},isEditingMetadata:true,metadataDraft:{...intake}};

    renderPhysicalIntakes(root,state,{});
    const day=root.querySelector('input[type=date]');day.value='2027-01-01';day.dispatchEvent(new dom.window.Event('input'));

    assert.match(root.textContent,/İleri bir teslim tarihi/);assert.match(root.textContent,/ITU-26-ABCDEFG/);assert.equal(state.metadataDraft.application_date,'2027-01-01');
    dom.window.close();
});

test('new intake dialog preserves the queue DOM and never asks for a student number', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const state = { view: 'queue', result: { items: [], pagination: {} }, query: { q: '', status: 'all' } };
    const handlers = { newReceipt: () => {}, search: () => {}, back: () => {} };
    renderPhysicalIntakes(root, state, handlers);
    const background = root.firstElementChild;
    const search = root.querySelector('input');
    search.value = 'Preserved search';

    Object.assign(state, { view: 'create', isMetadataFirst: true, draft: { application_date: '2026-10-12' }, receiptConfig: { today: '2026-10-12' } });
    renderPhysicalIntakes(root, state, handlers);
    state.reservation = { tracking_reference: 'ITU-26-ABCDEFG', application_date: '2026-10-12' };
    renderPhysicalIntakes(root, state, handlers);

    assert.equal(root.firstElementChild, background);
    assert.equal(root.querySelector('input'), search);
    assert.equal(search.value, 'Preserved search');
    assert.ok(root.querySelector('dialog[open]'));
    assert.equal(root.querySelector('input[name=student_number]'), null);
    assert.equal(root.querySelectorAll('dialog').length, 1);
    state.view = 'queue';
    renderPhysicalIntakes(root, state, handlers);
    assert.equal(root.querySelector('dialog'), null);
    dom.window.close();
});

test('physical queue displays delivery date as day.month.year and Istanbul time on a second line', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const item = { id: 'synthetic', tracking_reference: 'ITU-26-ABCDEFG', first_name: 'Synthetic', last_name: 'Student',
        application_date: '2026-10-13', submitted_at: '2026-10-13T08:30:00.000Z', status: 'under_review', receipt_state: 'ready', metadata_version: 1 };

    renderPhysicalIntakes(root, { view: 'queue', result: { items: [item], pagination: { page: 1, page_size: 25, total_pages: 1, total: 1 } },
        query: { q: '', status: 'all' } }, { newReceipt: () => {}, search: () => {}, page: () => {}, open: () => {}, mutate: () => {} });

    const deliveryCell = [...root.querySelectorAll('tbody td')].find(cell => cell.dataset.label === 'Teslim Tarihi');
    assert.equal(deliveryCell.querySelector('.physical-delivery-date').textContent, '13.10.2026');
    assert.equal(deliveryCell.querySelector('small').textContent, '11:30');
    assert.equal(deliveryCell.querySelector('br') !== null, true);
    dom.window.close();
});

test('detail keeps the current status selected, allows Onaylandı without a PDF, and shows a compact A4 download', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const intake = { id: 'synthetic', first_name: 'Synthetic', last_name: 'Student', status: 'under_review', tracking_reference: 'ITU-26-ABCDEFG', metadata_version: 1 };
    let downloads = 0;

    renderPhysicalIntakes(root, { view: 'detail', detail: { intake, files: [], receipts: [], allowed_transitions: ['approved_for_processing', 'rejected'] } }, { downloadReceipt: () => { downloads++; } });
    root.querySelector('.physical-receipt-download').click();

    const buttons = [...root.querySelectorAll('button')];
    assert.equal(buttons.find(button => button.textContent === 'Onaylandı').disabled, false);
    assert.equal(buttons.find(button => button.textContent === 'Göç İdaresi inceliyor').disabled, true);
    assert.equal(buttons.find(button => button.textContent === 'İncelemede').classList.contains('is-current'), true);
    assert.equal(buttons.find(button => button.textContent === 'İncelemede').disabled, true);
    assert.equal(downloads, 1);
    assert.doesNotMatch(root.textContent, /Kaydı Yenile|Ofis İşlemini Kapat|A4 Hazırla|A4 Yazdır|Manuel Yazdır|Öğrenci no belirtilmedi/);
    dom.window.close();
});

test('assigned reference announces success and enables creation', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const state = { view: 'create', isMetadataFirst: true, draft: { application_date: '2026-10-12' }, receiptConfig: { today: '2026-10-12' }, reservation: { tracking_reference: 'ITU-26-ABCDEFG', application_date: '2026-10-12' } };

    renderPhysicalIntakes(root, state, {});

    assert.match(root.querySelector('.physical-receipt-reference.is-success[role=status]').textContent, /Başarıyla atandı/);
    assert.equal(root.querySelector('.physical-receipt-submit').disabled, false);
    assert.equal(root.querySelector('.physical-receipt-assign').disabled, true);
    dom.window.close();
});

test('new intake detail identifies İncelemede as the current status', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const intake = { id: 'new', first_name: 'TEST', last_name: 'TEST', status: 'under_review', metadata_version: 1 };

    renderPhysicalIntakes(root, { view: 'detail', detail: { intake, files: [], receipts: [], allowed_transitions: ['approved_for_processing', 'rejected'] } }, {});

    assert.equal(root.querySelector('.physical-status-actions [aria-current=true]').textContent, 'İncelemede');
    assert.equal(root.querySelector('.physical-status-actions [aria-current=true]').classList.contains('is-current'), true);
    assert.equal([...root.querySelectorAll('.physical-status-actions button')].find(button => button.textContent === 'Onaylandı').disabled, false);
    dom.window.close();
});

test('tracking panel prominently links the configured site and includes its QR image', () => {
    const dom = new JSDOM('<main></main>');

    const root = createPhysicalReceiptTemplate(dom.window.document, SNAPSHOT, { university: 'data:image/png;base64,test', migration: 'data:image/png;base64,test', trackingQr: 'data:image/png;base64,qr' });

    assert.equal(root.querySelector('.physical-receipt-portal a').href, SNAPSHOT.portal_origin + '/');
    assert.equal(root.querySelector('.physical-receipt-portal img').src, 'data:image/png;base64,qr');
    assert.match(root.querySelector('.physical-receipt-portal').textContent, /Başvurunu takip et/);
    dom.window.close();
});

test('queue translates ready A4 state and preserves stale document warning', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const items = [1, 2].map(version => ({ id: String(version), first_name: 'TEST', last_name: 'TEST', status: 'under_review', receipt_state: 'ready', receipt_template_version: '2', receipt_metadata_version: 1, metadata_version: version }));
    let appliedFilters;

    renderPhysicalIntakes(root, { view: 'queue', query: { q: '', status: 'all', page: 1, page_size: 25 }, result: { items, pagination: { page: 1, page_size: 25, total_pages: 1, total: 2 } } }, {
        search: filters => { appliedFilters = filters; }
    });

    assert.match(root.textContent, /Hazır/);
    assert.match(root.textContent, /A4 güncel değil/);
    assert.doesNotMatch(root.textContent, /ready/);
    assert.ok(root.querySelector('tbody tr td:first-child button'));
    assert.equal(root.querySelector('tbody tr td[data-label="Pasaport No"]').textContent, '—');
    assert.equal(root.querySelector('tbody tr td[data-label="Pasaport No"]').dataset.label, 'Pasaport No');
    assert.equal(root.querySelectorAll('input[type=date]').length, 2);
    assert.equal(root.querySelector('select[name="has_note"]'), null);
    // Durum and the Dönem select (added to the physical queue; it defaults to 'all').
    assert.equal(root.querySelectorAll('select').length, 2);
    assert.equal(root.querySelector('select[name="academic_term"]').value, 'all');
    const statusOptions = [...root.querySelectorAll('select[name="status"] option')].map(option => [option.value, option.textContent]);
    assert.deepEqual(statusOptions, [
        ['all', 'Tüm durumlar'],
        ['under_review', 'İncelemede'],
        ['approved', 'Onaylandı'],
        ['sent_to_migration', 'Göç İdaresi İnceliyor'],
        ['migration_missing_documents', 'Göç: Eksik evrak'],
        ['migration_approved', 'Göç İdaresi tarafından onayladı'],
        ['noted', 'Notu olanlar'],
        ['not_noted', 'Notu olmayanlar']
    ]);
    root.querySelector('#staff-physical-from-date').value = '2026-10-01';
    root.querySelector('#staff-physical-to-date').value = '2026-10-13';
    root.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(appliedFilters.from_date, '2026-10-01');
    assert.equal(appliedFilters.to_date, '2026-10-13');
    dom.window.close();
});

test('splitNoteStatus maps noted and not_noted to status all with has_note and preserves physical Durum selection', () => {
    assert.deepEqual(splitNoteStatus('noted'), { status: 'all', has_note: 'yes' });
    assert.deepEqual(splitNoteStatus('not_noted'), { status: 'all', has_note: 'no' });
    assert.deepEqual(splitNoteStatus('all'), { status: 'all', has_note: 'all' });
    assert.deepEqual(splitNoteStatus('under_review'), { status: 'under_review', has_note: 'all' });
    assert.deepEqual(splitNoteStatus('approved'), { status: 'approved', has_note: 'all' });

    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const submitted = [];
    const form = createApplicationQueueFilters(dom.window.document, {
        query: { q: '', status: 'noted', from_date: '', to_date: '' },
        statusOptions: [['all', 'Tüm durumlar'], ['noted', 'Notu olanlar'], ['not_noted', 'Notu olmayanlar']],
        noteFilter: { label: 'Not', options: [['all', 'Tüm kayıtlar']] },
        idPrefix: 'test-queue',
        onSubmit: nextQuery => submitted.push(nextQuery)
    });
    assert.equal(form.querySelector('select[name="has_note"]'), null);
    assert.equal(form.classList.contains('has-note-filter'), false);
    assert.equal(form.querySelector('select[name="status"]').value, 'noted');
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.deepEqual(submitted, [{ q: '', status: 'noted', from_date: '', to_date: '' }]);

    const changed = [];
    renderPhysicalIntakes(root, {
        view: 'queue',
        query: { q: '', status: 'noted', page: 1, page_size: 25 },
        result: { items: [], pagination: { page: 1, page_size: 25, total_pages: 1, total: 0 } }
    }, {
        newReceipt: () => {},
        search: () => {},
        queryChange: (nextQuery, debounce) => changed.push({ nextQuery, debounce })
    });
    const physicalStatus = root.querySelector('select[name="status"]');
    assert.equal(root.querySelector('select[name="has_note"]'), null);
    assert.equal(physicalStatus.value, 'noted');
    physicalStatus.value = 'not_noted';
    physicalStatus.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.deepEqual(changed, [{ nextQuery: { q: '', status: 'not_noted', from_date: '', to_date: '' }, debounce: false }]);
    assert.deepEqual(splitNoteStatus(changed[0].nextQuery.status), { status: 'all', has_note: 'no' });
    dom.window.close();
});
