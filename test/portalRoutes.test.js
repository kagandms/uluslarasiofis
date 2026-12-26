import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import test from 'node:test';
import { PUBLIC_MESSAGES, SESSION3_MESSAGES, SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';
import { renderPublicDocumentOverview } from '../src/public/home.js';
import { listPublicDocumentOverview } from '../src/server/domain/documentPolicy.js';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(testDirectory, '..');

async function readRepositoryFile(path) {
    return readFile(resolve(repositoryRoot, path), 'utf8');
}

function setGlobal(name, value) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    return () => {
        if (original) Object.defineProperty(globalThis, name, original);
        else delete globalThis[name];
    };
}

test('public route contains no staff workspace and links to the planned student routes', async () => {
    const publicHtml = await readRepositoryFile('index.html');
    const staffHtml = await readRepositoryFile('yetkili/index.html');

    assert.match(publicHtml, /href="\/basvuru\/"/);
    assert.match(publicHtml, /href="\/basvurum\/"/);
    assert.match(publicHtml, /href="\/yetkili\/"/);
    assert.doesNotMatch(publicHtml, /view-ykn|view-cover|view-teblig|src\/staff\/main\.js|login-overlay/);
    assert.match(staffHtml, /src="\/src\/staff\/main\.js/);
    assert.match(staffHtml, /id="app-content" hidden/);
    assert.match(staffHtml, /id="btn-staff-logout"/);

    const applicationHtml = await readRepositoryFile('basvuru/index.html');
    const trackingHtml = await readRepositoryFile('basvurum/index.html');
    const staffPage = new JSDOM(staffHtml).window.document;
    assert.equal(staffPage.querySelector('#staff-home-link')?.getAttribute('href'), '/yetkili/#home-screen');
    assert.match(staffHtml, /60 dakika işlem yapılmazsa yeniden giriş gerekir\. “Beni Hatırla” bu süreyi 1 güne çıkarır; ortak bilgisayarda işaretlemeyin\./u);
    assert.doesNotMatch(applicationHtml + trackingHtml, /<form\b|type="file"|\/api\//i);
    assert.ok(new JSDOM(applicationHtml).window.document.querySelector('[data-action="return-home"][data-i18n="publicReturnHome"]'));
    assert.ok(new JSDOM(trackingHtml).window.document.querySelector('.public-home-link[data-i18n="publicReturnHome"]'));
    for (const html of [publicHtml, applicationHtml, trackingHtml]) {
        const page = new JSDOM(html).window.document;
        assert.ok(page.querySelector('.public-brand-copy [data-i18n="homeUniversityName"]'));
        assert.ok(page.querySelector('.public-brand-copy [data-i18n="portalTitle"]'));
        assert.ok(page.querySelector('.staff-entry[href="/yetkili/"]'));
    }
});

test('public landing exposes the requested student entry points and information sections', async () => {
    const publicHtml = await readRepositoryFile('index.html');
    const document = new JSDOM(publicHtml).window.document;

    assert.equal(document.querySelector('[data-i18n="homeStartAction"]')?.getAttribute('href'), '/basvuru/');
    assert.equal(document.querySelector('[data-i18n="homeTrackAction"]')?.getAttribute('href'), '/basvurum/');
    const privacyLink = document.querySelector('#home-privacy-notice');
    assert.equal(privacyLink?.dataset.i18n, 'homeOfficialPrivacyNotice');
    assert.equal(privacyLink?.getAttribute('href'), 'https://www.topkapi.edu.tr/tr-TR/gizlilik-politikasi/13455');
    assert.equal(privacyLink?.getAttribute('target'), '_blank');
    assert.match(privacyLink?.getAttribute('rel') || '', /noopener/);
    assert.ok(document.querySelector('.staff-entry[href="/yetkili/"] [data-i18n="staffLink"]'));
    assert.ok(document.querySelector('.public-brand-copy [data-i18n="homeUniversityName"]'));
    assert.equal(document.querySelectorAll('[data-process-step]').length, 5);
    assert.equal(document.querySelectorAll('.status-timeline-step').length, 5);
    assert.equal(document.querySelectorAll('.status-timeline-step h3').length, 5);
    assert.equal(document.querySelector('#public-application-statuses a, #public-application-statuses form, #public-application-statuses button'), null);
    assert.ok(document.querySelector('#public-document-overview'));
    assert.ok(document.querySelector('#public-application-statuses'));
    assert.doesNotMatch(publicHtml, /view-ykn|view-cover|view-teblig|src\/staff\/main\.js|login-overlay/);
});

test('landing document guidance renders policy-derived titles and highlights the under-18 requirement', () => {
    const document = new JSDOM('<!doctype html><html lang="tr"><body><div id="overview"></div></body></html>').window.document;
    const root = document.getElementById('overview');
    renderPublicDocumentOverview(root, 'tr');

    const overview = listPublicDocumentOverview();
    assert.equal(root.querySelectorAll('.public-document-card').length,
        overview.filter(({ group_key, required, code }) => !group_key && (required || code === 'minor_consent')).length + 1);
    assert.ok([...root.querySelectorAll('.public-document-card h3')].some(({ textContent }) => textContent === 'Noter onaylı muvafakatname'));
    assert.equal(root.querySelectorAll('.public-document-badge:not(.is-renewal)').length, 1);
    assert.doesNotMatch(root.textContent, /anne\/baba bilgileri pasaport veya kimlikten tespit edilemiyorsa/);
    assert.ok([...root.querySelectorAll('.public-document-badge')].some(({ textContent }) => textContent === '18 yaş altı'));
    assert.equal(root.querySelectorAll('.address-evidence-option').length, 6);
    assert.equal(root.querySelectorAll('.address-evidence-supporting-docs li').length, 7);
    const uetsCard = [...root.querySelectorAll('.public-document-card')]
        .find((card) => card.querySelector('h3')?.textContent === 'UETS belgesi');
    assert.ok(uetsCard);
    assert.match(uetsCard.querySelector('p').textContent, /Uzatmada UETS zorunludur/);
    assert.doesNotMatch(uetsCard.textContent, /18 yaş ve üzerindeki/);
    assert.match(uetsCard.textContent, /Geçişte parmak izi kaydı ve geçerli parmak izi kodu/);
    assert.equal(uetsCard.querySelectorAll('.public-document-badge.is-renewal').length, 0);
    assert.match(root.textContent, /Noter onaylı kira sözleşmesi/);
    assert.match(root.textContent, /Taahhüt veren kişinin yerleşim yeri belgesi/);
    assert.match(root.textContent, /Taahhüt veren kişi adına elektrik, su veya doğal gaz faturası/);
    assert.match(root.textContent, /Pasaport/);
    assert.match(root.textContent, /Pasaportun kimlik ve fotoğraf sayfası ile vize ve Türkiye’ye son giriş sayfalarını aynı dosyada yükleyin/);
    assert.match(root.textContent, /E-Devlet’ten son bir ay içinde alınmış/i);
    assert.match(root.textContent, /Yurttan alacağınız, yurtta kaldığınızı gösteren belgeyi yükleyin/i);
    assert.doesNotMatch(root.textContent, /İkamet kartı/);
    assert.match(root.textContent, /Biyometrik fotoğraflar \(2 adet\)/);
    assert.match(root.textContent, /Taahhüt veren kişi adına elektrik, su veya doğal gaz faturasını yükleyin/);
    assert.match(root.textContent, /noter onaylı muvafakatnameyi ayrıca yükleyin/i);
    assert.match(root.textContent, /Yurdun vergi levhası/);
    assert.match(root.textContent, /Yurdun imza sirküleri/);
    assert.match(root.textContent, /DASK \(varsa\)/);
    assert.match(root.textContent, /vukuatlı nüfus kayıt örneği/);
    assert.doesNotMatch(root.textContent, /parmak izi belgesi|Kaynak liste/i);
    assert.doesNotMatch(root.textContent, /application\/pdf|10 MB|conditional_rule/i);
});

test('document policy copy is localized, source-free, and treats utility evidence as one choice', () => {
    const documentPolicy = listPublicDocumentOverview();
    const utilityPolicies = documentPolicy.filter(({ code }) => code === 'home_utility_bill');
    assert.equal(utilityPolicies.length, 1);

    for (const locale of SUPPORTED_LOCALES) {
        const documentCopy = documentPolicy.map(({ description_key }) => SESSION3_MESSAGES[locale][description_key]).join(' ');
        assert.doesNotMatch(documentCopy, /kaynak liste|source list|çeşme sanawynda/i, locale);
        assert.ok(SESSION3_MESSAGES[locale].documentHomeUtilityBillHelp.length > 0, locale);
        assert.equal(Object.hasOwn(PUBLIC_MESSAGES[locale], 'documentFingerprint'), false, locale);
    }
    assert.match(SESSION3_MESSAGES.tr.documentHomeUtilityBillHelp, /veren kişi adına/i);
    assert.match(SESSION3_MESSAGES.tr.documentAddressResidenceCertificateHelp, /Adres kaydınızı\/yerinizi/i);
    assert.match(SESSION3_MESSAGES.tr.documentAddressResidenceCertificateHelp, /son bir ay/i);
});

test('public locale dictionaries have matching keys for all five supported languages', () => {
    assert.deepEqual(Object.keys(PUBLIC_MESSAGES).sort(), [...SUPPORTED_LOCALES].sort());
    const expectedKeys = Object.keys(PUBLIC_MESSAGES.tr).sort();
    for (const locale of SUPPORTED_LOCALES) {
        assert.deepEqual(Object.keys(PUBLIC_MESSAGES[locale]).sort(), expectedKeys, `${locale} locale keys`);
        assert.ok(Object.values(PUBLIC_MESSAGES[locale]).every((message) => typeof message === 'string'));
    }
});

test('home header includes the localized staff login title and note inside the staff link', async () => {
    const publicHtml = await readRepositoryFile('index.html');
    const document = new JSDOM(publicHtml).window.document;
    const staffLink = document.querySelector('.public-header-actions .staff-entry[href="/yetkili/"]');
    const staffTitle = document.querySelector('.public-header-actions .staff-entry[href="/yetkili/"] [data-i18n="staffLink"]');
    const staffNote = document.querySelector('.public-header-actions .staff-entry-note[data-i18n="staffNote"]');

    assert.ok(staffLink);
    assert.ok(staffTitle);
    assert.equal(staffLink.hasAttribute('data-i18n'), false);
    assert.equal(staffLink.hasAttribute('aria-describedby'), false);
    assert.equal(staffTitle.textContent.trim(), PUBLIC_MESSAGES.tr.staffLink);
    assert.ok(staffNote);
    assert.equal(staffLink.contains(staffNote), true);
    assert.equal(staffNote.getAttribute('data-i18n'), 'staffNote');
    assert.equal(staffNote.textContent.trim(), PUBLIC_MESSAGES.tr.staffNote);

    for (const locale of SUPPORTED_LOCALES) {
        assert.equal(typeof PUBLIC_MESSAGES[locale].staffNote, 'string');
        assert.ok(PUBLIC_MESSAGES[locale].staffNote.trim().length > 0, `${locale}.staffNote`);
    }
});

test('public locale selection applies Arabic RTL direction and persists the selected locale', async () => {
    const publicHtml = await readRepositoryFile('index.html');
    const dom = new JSDOM(publicHtml, { url: 'https://portal.example.test/?bot=0' });
    const restoreDocument = setGlobal('document', dom.window.document);
    const restoreLocalStorage = setGlobal('localStorage', dom.window.localStorage);

    try {
        await import('../src/public/main.js');
        const localeSelect = document.getElementById('locale-select');
        localeSelect.value = 'ar';
        localeSelect.dispatchEvent(new dom.window.Event('change'));

        assert.equal(document.documentElement.lang, 'ar');
        assert.equal(document.documentElement.dir, 'rtl');
        assert.equal(document.getElementById('public-home-heading').textContent, PUBLIC_MESSAGES.ar.homeHeading);
        assert.equal(localStorage.getItem('portal_ui_locale'), 'ar');
    } finally {
        restoreLocalStorage();
        restoreDocument();
        dom.window.close();
    }
});
