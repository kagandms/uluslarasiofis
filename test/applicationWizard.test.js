import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import {
    createSubmissionConfirmation,
    getReviewReadiness,
    initializeApplicationWizard as initializeApplicationWizardRaw,
    mapLegacyStepIndex,
    renderFingerprintSection,
    renderStudentDocumentRequirements
} from '../src/public/applicationWizard.js';
import { PUBLIC_MESSAGES, SESSION3_MESSAGES, SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';
import { acknowledgePrivacyNotice } from '../src/public/privacyNoticeModal.js';
import { readIstanbulDate } from '../src/shared/age.js';
import { waitFor } from './helpers/wait-for.js';

const TEST_PRIVACY_NOTICE = Object.freeze({
    available: true,
    version: 'test-approved-v1',
    content_by_locale: Object.freeze(Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, `Test notice (${locale})`])))
});

async function initializeApplicationWizard(root, api, options = {}) {
    if (!api.readApplicationPrivacyNotice) api.readApplicationPrivacyNotice = async () => TEST_PRIVACY_NOTICE;
    // These tests start at step 1; the form upload before it is covered by residenceFormWizard.test.js.
    return initializeApplicationWizardRaw(root, api, { skipResidenceFormIntake: true, ...options });
}

test('new application stays blocked before contact fields when approved notice is unavailable', async () => {
    const { document, root } = createRoot();
    let createCalls = 0;
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async readApplicationPrivacyNotice() { return { available: false }; },
        async createApplicationDraft() { createCalls += 1; throw new Error('Must remain blocked.'); }
    };

    const state = await initializeApplicationWizardRaw(root, api, { startNewApplication: true });

    assert.equal(state.privacyNoticeAvailable, false);
    assert.equal(root.querySelector('#application-step-form'), null);
    assert.equal(root.querySelector('[name="student_email"]'), null);
    assert.match(root.textContent, /başvuru.*kullanılamıyor/i);
    assert.equal(createCalls, 0);
    document.defaultView.close();
});

test('new application shows the privacy notice before contact fields without requesting acknowledgement', async () => {
    const { document, root } = createRoot();
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async readApplicationPrivacyNotice() { return TEST_PRIVACY_NOTICE; }
    };

    const state = await initializeApplicationWizardRaw(root, api, { startNewApplication: true, skipResidenceFormIntake: true });

    assert.ok(root.querySelector('#application-step-form'));
    assert.ok(root.querySelector('[name="student_email"]'));
    assert.equal(root.querySelector('[data-action="privacy-notice-continue"]'), null);
    assert.equal(root.querySelector('[data-privacy-notice]')?.textContent, 'Test notice (tr)');
    assert.equal(root.querySelector('[data-action="privacy-notice-read"]'), null);
    assert.equal(state.privacyNotice.version, 'test-approved-v1');
    document.documentElement.lang = 'en';
    document.dispatchEvent(new document.defaultView.Event('public:locale-changed'));
    assert.ok(root.querySelector('#application-step-form'));
    assert.equal(root.querySelector('[data-privacy-notice]')?.textContent, 'Test notice (en)');
    document.defaultView.close();
});

test('an existing draft opens without reading or accepting the new-application privacy notice', async () => {
    const { document, root } = createRoot();
    const application = { status: 'draft', student_number: 'EXISTING-1', student_email: 'student@example.edu' };
    const api = {
        async readCurrentApplication() { return application; },
        async readApplicationPrivacyNotice() { throw new Error('Existing drafts must not depend on the new-intake notice.'); }
    };

    const state = await initializeApplicationWizardRaw(root, api);

    assert.equal(state.application, application);
    assert.ok(root.querySelector('#application-step-form'));
    assert.equal(root.querySelector('[data-privacy-notice]'), null);
    document.defaultView.close();
});

function createRoot() {
    const document = new JSDOM('<!doctype html><html lang="tr"><body><section></section></body></html>').window.document;
    return { document, root: document.querySelector('section') };
}

function shiftIsoDays(isoDate, days) {
    const [year, month, day] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function subtractYearsClamped(isoDate, years) {
    const [year, month, day] = isoDate.split('-').map(Number);
    const targetYear = year - years;
    const daysInMonth = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
    return `${String(targetYear).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(day, daysInMonth)).padStart(2, '0')}`;
}

function formatDmyDate(isoDate) {
    return `${isoDate.slice(8, 10)}.${isoDate.slice(5, 7)}.${isoDate.slice(0, 4)}`;
}

function fillRequiredIdentityFields(root) {
    const fields = { first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P123456', nationality: 'Turkish', date_of_birth: '01.01.2000' };
    Object.entries(fields).forEach(([name, value]) => {
        const input = root.querySelector(`[name="${name}"]`);
        if (input) input.value = value;
    });
}

function createFingerprintRequirements() {
    return ['passport', 'residence_card'].map((code) => ({
        code, required: true, label_key: code === 'passport' ? 'documentPassport' : 'documentResidenceCard',
        description_key: code === 'passport' ? 'documentPassportHelp' : 'documentResidenceCardHelp',
        accepted_media_types: ['application/pdf'], max_byte_size: 1024, filename: null, upload_status: null
    }));
}

async function createFingerprintWizard(fingerprintStatus, fingerprintCode = null, addressEvidenceType = 'rental_contract', options = {}) {
    const { document, root } = createRoot();
    const application = {
        status: 'draft', application_type: 'initial', host_is_married: 'no', host_is_turkish: 'no', final_document_policy: 1, insurance_basis: 'system_verified', minor_family_status: 'both_parents', minor_parents_identified: 'no', address_evidence_type: addressEvidenceType, student_number: 'S3-FP-1',
        student_email: 'student@example.edu', student_phone: '+905551112233',
        first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P123456', nationality: 'Turkish',
        date_of_birth: '2000-01-01', residence_application_date: '2026-10-23', academic_year_start_date: '2026-09-01', is_under_18: 0,
        contact_acknowledgement: { current_version: 'contact-reachability-v1', accepted_current: true, accepted_at: '2026-09-29T00:00:00.000Z' },
        fingerprint_status: fingerprintStatus, fingerprint_code: fingerprintCode,
        declaration: { current_version: 'ack-v1', content_key: 'studentInformationAccuracy', accepted_current: false }
    };
    const savedPatches = [];
    const api = {
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(fields) {
            savedPatches.push(fields);
            Object.assign(application, fields);
            if (application.fingerprint_status !== 'registered') application.fingerprint_code = null;
            else application.fingerprint_code = typeof application.fingerprint_code === 'string'
                ? application.fingerprint_code.trim() || null : null;
            return { ...application };
        },
        async readCurrentStudentDocumentRequirements() {
            return { requirements: createFingerprintRequirements().map((requirement) => ({
                ...requirement, revision_number: 1, revision_status: 'submitted', filename: `${requirement.code}.pdf`,
                upload_status: 'finalized', scan_status: 'pending'
            })) };
        }
    };
    const state = await initializeApplicationWizard(root, api, options);
    return { document, root, state, api, savedPatches };
}

async function submitWizard(root) {
    root.querySelector('#application-step-form').dispatchEvent(new root.ownerDocument.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
}

async function advanceWizardToReview(root, state) {
    await submitWizard(root);
    await submitWizard(root);
    assert.equal(state.step, 3);
    const checkbox = root.querySelector('[name="declaration_accepted"]');
    checkbox.checked = true;
    checkbox.dispatchEvent(new root.ownerDocument.defaultView.Event('change', { bubbles: true }));
}

test('contact step keeps Continue disabled until valid identity, contact fields, and the separate acknowledgement are present', async () => {
    const { document, root } = createRoot();
    const application = {
        status: 'draft', application_type: 'initial', host_is_married: 'no', host_is_turkish: 'no', final_document_policy: 1, insurance_basis: 'system_verified', minor_family_status: 'both_parents', minor_parents_identified: 'no', student_number: 'S3-CONTACT-1',
        student_email: 'student@example.edu', student_phone: '+905551112233',
        contact_acknowledgement: { current_version: 'contact-reachability-v1', accepted_current: false }
    };
    let acceptedVersion = null;
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async createApplicationDraft() { return { ...application }; },
        async updateCurrentApplication(fields) { Object.assign(application, fields); return { ...application }; },
        async acceptCurrentContactAcknowledgement(version) {
            acceptedVersion = version;
            application.contact_acknowledgement.accepted_current = true;
            return { ...application };
        },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };
    const state = await initializeApplicationWizard(root, api);
    const continueButton = root.querySelector('#application-step-form button[type="submit"]');
    root.querySelector('[name="student_number"]').value = 'S3-CONTACT-1';
    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    const email = root.querySelector('[name="student_email"]');
    const phone = root.querySelector('[data-phone-visible]');
    const acknowledgement = root.querySelector('[name="contact_acknowledgement_accepted"]');

    assert.equal(root.querySelector('h2[data-i18n="stepContact"]')?.textContent, 'Kimlik ve iletişim');
    assert.equal(phone.maxLength, 25);
    assert.equal(root.querySelector('.notification-preference-group'), null);
    assert.equal(continueButton.disabled, true);
    assert.ok(acknowledgement);
    assert.equal(root.querySelector('[name="declaration_accepted"]'), null);

    email.value = 'student@example.edu';
    phone.value = '+905551112233';
    phone.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    email.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(continueButton.disabled, true);

    acknowledgement.checked = true;
    acknowledgement.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(continueButton.disabled, false);

    email.value = 'not-an-email';
    email.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(continueButton.disabled, true);
    email.value = 'student@example.edu';
    email.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    phone.value = '';
    phone.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(continueButton.disabled, true);
    phone.value = 'not a phone';
    phone.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(continueButton.disabled, true);
    phone.value = '+905551112233';
    phone.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(continueButton.disabled, false);

    await submitWizard(root);

    assert.equal(acceptedVersion, 'contact-reachability-v1');
    assert.equal(state.step, 1);
    assert.equal(state.application.contact_acknowledgement.accepted_current, true);
    assert.equal(state.application.first_name, 'Ayşe');
    const navigation = new document.defaultView.Event('beforeunload', { cancelable: true });
    document.defaultView.dispatchEvent(navigation);
    assert.equal(navigation.defaultPrevented, false);
    document.defaultView.close();
});

test('new application is never marked saved before a server draft exists and warns before losing unsaved fields', async () => {
    const { document, root } = createRoot();
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async createApplicationDraft() { throw Object.assign(new Error('Rate limited.'), { code: 'RATE_LIMITED' }); }
    };
    const state = await initializeApplicationWizard(root, api);

    assert.equal(root.querySelector('[data-save-status]').hidden, true);
    root.querySelector('[name="student_number"]').value = 'SYN-NEW-1';
    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = 'synthetic@example.edu';
    const phone = root.querySelector('[data-phone-visible]');
    phone.value = '+905551112233';
    phone.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    const email = root.querySelector('[name="student_email"]');
    email.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    const acknowledgement = root.querySelector('[name="contact_acknowledgement_accepted"]');
    acknowledgement.checked = true;
    acknowledgement.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    root.querySelector('[name="student_number"]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.equal(root.querySelector('[data-save-status]').hidden, true);
    await submitWizard(root);

    assert.equal(state.application, null);
    assert.equal(root.querySelector('[name="student_number"]').value, 'SYN-NEW-1');
    assert.match(root.textContent, /Çok sayıda istek/i);
    assert.equal(root.querySelector('[data-action="autosave-retry"]'), null);
    const navigation = new document.defaultView.Event('beforeunload', { cancelable: true });
    document.defaultView.dispatchEvent(navigation);
    assert.equal(navigation.defaultPrevented, true);
    document.defaultView.close();
});

test('save failure alert includes the safe server support request ID', async () => {
    const { document, root } = createRoot();
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async createApplicationDraft() {
            throw Object.assign(new Error('Service unavailable.'), {
                code: 'INTERNAL_ERROR',
                requestId: 'req_11111111-1111-4111-8111-111111111111'
            });
        }
    };
    const state = await initializeApplicationWizard(root, api);
    root.querySelector('[name="student_number"]').value = 'SYN-SUPPORT-1';
    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = 'synthetic@example.edu';
    root.querySelector('[data-phone-visible]').value = '+905551112233';
    root.querySelector('[name="contact_acknowledgement_accepted"]').checked = true;
    root.querySelector('[data-phone-visible]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    root.querySelector('[name="student_email"]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    await submitWizard(root);

    assert.equal(state.errorRequestId, 'req_11111111-1111-4111-8111-111111111111');
    assert.match(root.querySelector('[role="alert"]').textContent, /Destek kodu/u);
    assert.match(root.querySelector('[role="alert"]').textContent, /req_11111111-1111-4111-8111-111111111111/u);
    document.defaultView.close();
});

test('Continue preserves the request ID and specific error from a failed autosave', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    api.updateCurrentApplication = async () => {
        throw Object.assign(new Error('Service unavailable.'), {
            code: 'INTERNAL_ERROR', requestId: 'req_22222222-2222-4222-8222-222222222222'
        });
    };
    const codeInput = root.querySelector('[name="fingerprint_code"]');
    codeInput.value = 'FP-CHANGED';
    codeInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    await submitWizard(root);

    assert.equal(state.errorRequestId, 'req_22222222-2222-4222-8222-222222222222');
    assert.match(root.querySelector('[role="alert"]').textContent, /req_22222222-2222-4222-8222-222222222222/u);
    assert.equal(state.errorKey, 'applicationSaveFailed');
    assert.equal(root.querySelector('[name="fingerprint_code"]').value, 'FP-CHANGED');
    document.defaultView.close();
});

test('requirements refresh failure reports a load error after preserving the saved application', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    root.querySelector('[name="fingerprint_status"][value="registered"]').checked = true;
    root.querySelector('[name="fingerprint_code"]').value = 'FP-A/42';
    api.readCurrentStudentDocumentRequirements = async () => {
        throw Object.assign(new Error('Requirements unavailable.'), {
            code: 'INTERNAL_ERROR', requestId: 'req_33333333-3333-4333-8333-333333333333'
        });
    };

    await submitWizard(root);

    assert.equal(state.errorKey, 'applicationLoadFailed');
    assert.equal(state.errorRequestId, 'req_33333333-3333-4333-8333-333333333333');
    assert.ok(state.application);
    assert.equal(state.step, 1);
    assert.match(root.querySelector('[role="alert"]').textContent, /req_33333333-3333-4333-8333-333333333333/u);
    document.defaultView.close();
});

test('valid contact details do not create a server draft before Continue and create it once on Continue', async () => {
    const { document, root } = createRoot();
    let createCalls = 0;
    let ackCalls = 0;
    let savedPhone = '';
    let savedPrivacyNoticeVersion = '';
    let application = null;
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async createApplicationDraft(fields) {
            createCalls += 1;
            savedPhone = fields.phone;
            savedPrivacyNoticeVersion = fields.privacy_notice_version;
            application = {
                id: 'draft-autosave-1', status: 'draft', student_number: fields.student_number,
                application_type: fields.application_type, email: fields.email, phone: fields.phone,
                contact_acknowledgement: { current_version: 'contact-reachability-v1', accepted_current: false },
                access_credentials: { reference_number: 'IT-TEST-1' }
            };
            return { ...application };
        },
        async updateCurrentApplication(fields) {
            Object.assign(application, fields);
            return { ...application };
        },
        async acceptCurrentContactAcknowledgement() {
            ackCalls += 1;
            application.contact_acknowledgement.accepted_current = true;
            return { ...application };
        },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };
    const state = await initializeApplicationWizard(root, api);
    root.querySelector('[name="student_number"]').value = 'SYN-CONTACT-KEEP';
    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = 'synthetic@example.edu';
    root.querySelector('[data-phone-visible]').value = '+905551112233';
    root.querySelector('[data-phone-visible]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 550));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(createCalls, 0);
    assert.equal(ackCalls, 0);
    assert.equal(state.application, null);
    assert.doesNotMatch(root.textContent, /IT-TEST-1/);

    const acknowledgement = root.querySelector('[name="contact_acknowledgement_accepted"]');
    acknowledgement.checked = true;
    acknowledgement.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(createCalls, 0);

    await submitWizard(root);

    assert.equal(createCalls, 1);
    assert.equal(ackCalls, 1);
    assert.equal(savedPrivacyNoticeVersion, 'test-approved-v1');
    assert.equal(state.application.id, 'draft-autosave-1');
    assert.equal(state.step, 1);
    assert.equal(savedPhone, '+905551112233');
    assert.equal(state.application.first_name, 'Ayşe');
    assert.equal(root.querySelectorAll('.application-credentials-banner').length, 1);
    assert.match(root.textContent, /IT-TEST-1/);
    document.defaultView.close();
});

test('contact submit handler rejects a programmatic submission after a required email is cleared', async () => {
    const { document, root } = createRoot();
    let createCalls = 0;
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async createApplicationDraft() { createCalls += 1; return {}; },
        async acceptCurrentContactAcknowledgement() { throw new Error('Must not accept an invalid contact step.'); }
    };
    const state = await initializeApplicationWizard(root, api);
    root.querySelector('[name="student_number"]').value = 'S3-CONTACT-2';
    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = '';
    root.querySelector('[name="student_phone"]').value = '+905551112233';
    const acknowledgement = root.querySelector('[name="contact_acknowledgement_accepted"]');
    if (acknowledgement) acknowledgement.checked = true;

    await submitWizard(root);

    assert.equal(state.step, 0);
    assert.equal(createCalls, 0);
    document.defaultView.close();
});

test('registered fingerprint state shows the dedicated code input and preserves a safe code value', () => {
    const { document, root } = createRoot();
    renderFingerprintSection(root, { fingerprint_status: 'registered', fingerprint_code: 'FP-A/42' });

    const codeInput = root.querySelector('input[name="fingerprint_code"]');
    const registeredChoice = root.querySelector('input[name="fingerprint_status"][value="registered"]');

    assert.ok(codeInput);
    assert.equal(codeInput.type, 'text');
    assert.equal(codeInput.maxLength, 128);
    assert.equal(codeInput.value, 'FP-A/42');
    assert.equal(registeredChoice.checked, true);
    assert.equal(registeredChoice.required, true);
    assert.equal(root.textContent.includes('parmak izi kaydınız'), true);
    document.defaultView.close();
});

test('not-registered fingerprint state shows the required action without inventing a code', () => {
    const { document, root } = createRoot();
    renderFingerprintSection(root, { fingerprint_status: 'not_registered', fingerprint_code: null });

    assert.equal(root.querySelector('input[name="fingerprint_code"]'), null);
    assert.equal(root.querySelector('input[name="fingerprint_status"][value="not_registered"]').checked, true);
    assert.match(root.textContent, /Göç İdaresi sisteminde parmak izi kaydınız bulunmuyorsa, başvurunun ilerleyen aşamasından önce Göç İdaresi’nde parmak izi işleminizi tamamlamanız gerekir\./);
    document.defaultView.close();
});

test('registered fingerprint state with no code remains an explicit incomplete action', () => {
    const { document, root } = createRoot();
    renderFingerprintSection(root, { fingerprint_status: 'registered', fingerprint_code: null });

    assert.ok(root.querySelector('input[name="fingerprint_code"]'));
    assert.match(root.textContent, /kodu girilmedi/i);
    document.defaultView.close();
});

test('not-registered fingerprint state saves but blocks Continue with the Migration Authority instruction', async () => {
    const { document, root, state } = await createFingerprintWizard('not_registered');

    assert.equal(root.querySelector('[name="fingerprint_code"]'), null);
    const continueButton = root.querySelector('#application-step-form button[type="submit"]');
    assert.equal(continueButton.disabled, true);
    assert.equal(root.querySelector('.fingerprint-fields [role="alert"]')?.textContent,
        'Devam edebilmek için önce Göç İdaresi’nde parmak izi işleminizi tamamlamalısınız.');
    await submitWizard(root);

    assert.equal(state.application.fingerprint_status, 'not_registered');
    assert.equal(state.step, 1);
    assert.equal(root.querySelector('.fingerprint-fields [role="alert"]')?.textContent,
        'Devam edebilmek için önce Göç İdaresi’nde parmak izi işleminizi tamamlamalısınız.');
    document.defaultView.close();
});

test('identity/contact Continue is disabled when an ordinary required field is missing', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.step, 0);
    const passportNumber = root.querySelector('[name="passport_number"]');
    passportNumber.value = '';
    passportNumber.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);
    document.defaultView.close();
});

test('residence step requires one address evidence branch and persists the selected choice', async () => {
    const { document, root, state, savedPatches } = await createFingerprintWizard('registered', 'FP-A/42', null);
    const choices = root.querySelectorAll('[name="address_evidence_type"]');
    const continueButton = root.querySelector('#application-step-form button[type="submit"]');

    assert.equal(choices.length, 6);
    assert.equal(continueButton.disabled, true);
    const undertaking = root.querySelector('[name="address_evidence_type"][value="undertaking"]');
    undertaking.checked = true;
    undertaking.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(continueButton.disabled, false);
    assert.equal(state.formValues.address_evidence_type, 'undertaking');
    document.documentElement.scrollTop = 123;
    document.body.scrollTop = 123;
    await submitWizard(root);

    assert.equal(state.step, 2);
    assert.equal(document.documentElement.scrollTop, 0);
    assert.equal(document.body.scrollTop, 0);
    assert.equal(savedPatches.at(-1).address_evidence_type, 'undertaking');
    assert.equal(state.application.address_evidence_type, 'undertaking');
    document.defaultView.close();
});

test('draft application type remains editable and is autosaved', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    const previous = root.querySelector('[data-action="previous"]');
    previous.dispatchEvent(new document.defaultView.MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    const applicationType = root.querySelector('[name="application_type"]');

    assert.equal(applicationType.disabled, false);
    applicationType.value = 'renewal';
    applicationType.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await state.autosave.flush();

    assert.equal(state.application.application_type, 'renewal');
    document.defaultView.close();
});

test('not-registered blocking alert disappears when registration is changed to registered', async () => {
    const { document, root } = await createFingerprintWizard('not_registered');
    const registeredChoice = root.querySelector('[name="fingerprint_status"][value="registered"]');
    registeredChoice.checked = true;
    registeredChoice.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));

    assert.equal(root.querySelector('.fingerprint-fields [role="alert"]'), null);
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);
    const codeInput = root.querySelector('[name="fingerprint_code"]');
    codeInput.value = 'FP-A/42';
    codeInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, false);
    document.defaultView.close();
});

test('selecting not-registered immediately shows the blocking alert and disables Continue', async () => {
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');
    const notRegisteredChoice = root.querySelector('[name="fingerprint_status"][value="not_registered"]');
    notRegisteredChoice.checked = true;
    notRegisteredChoice.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));

    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);
    assert.equal(root.querySelector('.fingerprint-fields [role="alert"]')?.textContent,
        'Devam edebilmek için önce Göç İdaresi’nde parmak izi işleminizi tamamlamalısınız.');
    document.defaultView.close();
});

test('registered fingerprint with a valid code enables Continue until a required field is cleared', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    const continueButton = root.querySelector('#application-step-form button[type="submit"]');
    assert.equal(continueButton.disabled, false);

    const codeInput = root.querySelector('[name="fingerprint_code"]');
    codeInput.value = '';
    codeInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);

    codeInput.value = 'FP-A/42';
    codeInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, false);

    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.step, 0);
    const firstName = root.querySelector('[name="first_name"]');
    firstName.value = '';
    firstName.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);
    document.defaultView.close();
});

test('resumed valid fingerprint and residence fields initialize Continue enabled', async () => {
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');

    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, false);
    document.defaultView.close();
});

test('birth date uses a keyboard-friendly day-month-year text field and saves a canonical ISO date', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.step, 0);
    const birthDate = root.querySelector('[name="date_of_birth"]');

    assert.equal(birthDate.type, 'text');
    assert.equal(birthDate.inputMode, 'numeric');
    assert.equal(birthDate.value, '01.01.2000');
    birthDate.value = '31.10.2005';
    birthDate.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    birthDate.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.application.date_of_birth, '2005-10-31');
    assert.equal(root.querySelector('[name="date_of_birth"]').value, '31.10.2005');
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, false);
    document.defaultView.close();
});

test('date fields insert day-month-year separators while the user types or pastes', async () => {
    const today = readIstanbulDate();
    const boundaryBirthDate = subtractYearsClamped(shiftIsoDays(today, -10), 18);
    const recentResidenceDate = shiftIsoDays(today, -5);
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');
    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    const birthDate = root.querySelector('[name="date_of_birth"]');
    birthDate.value = '31102005';
    birthDate.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.equal(birthDate.value, '31.10.2005');
    birthDate.value = formatDmyDate(boundaryBirthDate);
    birthDate.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await submitWizard(root);
    const residenceDate = root.querySelector('[name="residence_application_date"]');
    assert.ok(residenceDate);
    residenceDate.value = recentResidenceDate;
    residenceDate.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(residenceDate.value, formatDmyDate(recentResidenceDate));
    document.defaultView.close();
});

test('invalid or incomplete birth dates stay visible and block Continue with a clear message', async () => {
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');
    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    const birthDate = root.querySelector('[name="date_of_birth"]');
    birthDate.value = '31.02.2005';
    birthDate.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.equal(birthDate.validity.customError, true);
    assert.match(birthDate.validationMessage, /Geçerli bir doğum tarihi/);
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);
    document.defaultView.close();
});

test('registered fingerprint with missing or whitespace-only code cannot Continue', async () => {
    for (const code of [null, '   ']) {
        const { document, root, state } = await createFingerprintWizard('registered', code);
        assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);
        await submitWizard(root);

        assert.equal(state.step, 1);
        assert.match(root.textContent, /Parmak izi kodu girilmedi/);
        document.defaultView.close();
    }
});

test('registered fingerprint with a non-empty code can Continue to passport and residence-card uploads', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');

    await submitWizard(root);

    assert.equal(state.step, 2);
    assert.equal(root.querySelector('[data-document-code="fingerprint"]'), null);
    assert.ok(root.querySelector('[data-document-code="passport"] input[type="file"]'));
    assert.ok(root.querySelector('[data-document-code="residence_card"] input[type="file"]'));
    assert.ok(root.querySelector('[data-document-code="passport"] [data-action="document-compose"]'));
    document.defaultView.close();
});

test('applicant can add ordered page photos and upload them as one PDF for a document category', async () => {
    const modalOptions = [];
    const uploaded = [];
    const { document, root, api } = await createFingerprintWizard('registered', 'FP-A/42', 'rental_contract', {
        openPdfMergerModal: (options) => modalOptions.push(options)
    });
    api.createStudentDocumentUploadIntent = async (code, file) => {
        uploaded.push({ code, file });
        return { upload: { intent_id: 'upload-intent-1' } };
    };
    api.putStudentDocumentDirect = async () => {};
    api.finalizeStudentDocumentUpload = async () => ({ code: 'passport', revision_number: 2 });
    await submitWizard(root);
    root.querySelector('[data-document-code="passport"] [data-action="document-compose"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(modalOptions.length, 1);
    assert.equal(modalOptions[0].maxFiles, 30);
    assert.match(modalOptions[0].contextLabel, /fotoğraflayın/u);
    await modalOptions[0].onSave(new Uint8Array([37, 80, 68, 70]));

    assert.equal(uploaded.length, 1);
    assert.equal(uploaded[0].code, 'passport');
    assert.equal(uploaded[0].file.type, 'application/pdf');
    assert.equal(uploaded[0].file.name, 'passport_sayfalar.pdf');
    document.defaultView.close();
});

test('an incomplete residence form still uploads and its card tells the student', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    const { PDFDocument } = await import('pdf-lib');
    const onePage = await PDFDocument.create();
    onePage.addPage([595, 842]);
    const requirement = {
        code: 'residence_application_form', required: true, label_key: 'documentResidenceApplicationForm',
        description_key: 'documentResidenceApplicationFormHelp', accepted_media_types: ['application/pdf', 'image/jpeg'],
        max_byte_size: 1024 * 1024, revision_number: null, revision_status: null, upload_status: null,
        scan_status: null, cleanup_status: null, filename: null
    };
    let uploads = 0;
    api.readCurrentStudentDocumentRequirements = async () => ({ requirements: [requirement] });
    api.createStudentDocumentUploadIntent = async () => { uploads += 1; return { upload: { intent_id: 'intent-form' } }; };
    api.putStudentDocumentDirect = async () => {};
    api.finalizeStudentDocumentUpload = async () => {
        Object.assign(requirement, { revision_number: 1, revision_status: 'submitted', upload_status: 'finalized', scan_status: 'pending', filename: 'form.pdf' });
        return { code: requirement.code, revision_number: 1 };
    };
    await submitWizard(root);
    const input = root.querySelector('[data-document-code="residence_application_form"] input[type="file"]');
    const file = new document.defaultView.File([await onePage.save()], 'form.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await waitFor('the form upload', () => state.uploads[requirement.code]?.state === 'complete');

    assert.equal(uploads, 1);
    assert.match(root.querySelector('.residence-pages').textContent, /1\/4 sayfa/u);
    // The card names the missing pages once, and Continue waits for them.
    assert.equal(root.querySelector('.document-upload-notice'), null);
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, true);
    document.defaultView.close();
});

test('required documents block Continue until the current server revision is finalized', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    api.readCurrentStudentDocumentRequirements = async () => ({ requirements: [{
        code: 'passport', required: true, label_key: 'documentPassport', description_key: 'documentPassportHelp',
        accepted_media_types: ['application/pdf'], max_byte_size: 1024, revision_number: null,
        revision_status: null, upload_status: null, scan_status: null, cleanup_status: null, filename: null
    }] });

    await submitWizard(root);

    const continueButton = root.querySelector('#application-step-form button[type="submit"]');
    assert.equal(state.step, 2);
    assert.equal(continueButton.disabled, true);
    assert.match(root.querySelector('[data-document-readiness]').textContent, /0 tanesi yüklendi/u);
    await submitWizard(root);
    assert.equal(state.step, 2);
    assert.match(root.querySelector('[role="alert"]').textContent, /sunucuda doğrulanana kadar/u);
    document.defaultView.close();
});

test('each document slot allows multiple pages and warns against mixing document types', async () => {
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');
    await submitWizard(root);
    const passportCard = root.querySelector('[data-document-code="passport"]');
    const input = passportCard.querySelector('input[type="file"]');

    assert.equal(input.multiple, true);
    assert.match(passportCard.textContent, /yalnızca Pasaport.*yanlış alana yüklenen dosya doğru belgeyi tamamlamaz ve Devam et etkinleşmez/iu);
    document.defaultView.close();
});

test('multiple files selected in one document slot upload as one ordered PDF', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    const { PDFDocument } = await import('pdf-lib');
    let uploadedFile = null;
    api.createStudentDocumentUploadIntent = async (code, file) => {
        assert.equal(code, 'passport');
        uploadedFile = file;
        return { upload: { intent_id: 'combined-intent', method: 'PUT', url: 'https://r2.invalid', required_headers: {} } };
    };
    api.putStudentDocumentDirect = async () => ({ ok: true });
    api.finalizeStudentDocumentUpload = async () => ({ document: {} });
    api.readCurrentStudentDocumentRequirements = async () => ({ requirements: createFingerprintRequirements().map(requirement => ({
        ...requirement, revision_number: 1, revision_status: 'submitted', upload_status: 'finalized', scan_status: 'pending'
    })) });
    await submitWizard(root);
    const makePdf = async (pages) => {
        const pdf = await PDFDocument.create();
        for (let page = 0; page < pages; page += 1) pdf.addPage([595, 842]);
        return new document.defaultView.File([await pdf.save()], `page-${pages}.pdf`, { type: 'application/pdf' });
    };
    const input = root.querySelector('[data-document-code="passport"] input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [await makePdf(2), await makePdf(1)] });
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    for (let pass = 0; pass < 6; pass += 1) await new Promise((resolve) => setImmediate(resolve));

    assert.equal(uploadedFile?.type, 'application/pdf');
    assert.equal((await PDFDocument.load(await uploadedFile.arrayBuffer())).getPageCount(), 3);
    assert.equal(state.uploads.passport.state, 'complete');
    document.defaultView.close();
});

test('declaration Submit on Review step uses native disabled state and rejects programmatic unchecked submit', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    let acceptedVersion = null;
    let submitCalls = 0;
    api.acceptCurrentApplicationDeclaration = async (version) => { acceptedVersion = version; return state.application; };
    api.submitCurrentApplication = async () => { submitCalls += 1; return state.application; };
    await submitWizard(root);
    await submitWizard(root);

    const checkbox = root.querySelector('[name="declaration_accepted"]');
    const submitButton = root.querySelector('[data-action="submit-application"]');
    assert.equal(state.step, 3);
    assert.equal(submitButton.disabled, true);
    checkbox.checked = true;
    checkbox.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(submitButton.disabled, false);
    checkbox.checked = false;
    checkbox.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(submitButton.disabled, true);
    submitButton.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(acceptedVersion, null);
    assert.equal(submitCalls, 0);
    assert.equal(state.step, 3);

    state.application.declaration = { ...state.application.declaration, accepted_current: true, accepted_at: '2026-10-03T00:00:00Z' };
    document.dispatchEvent(new document.defaultView.CustomEvent('public:locale-changed'));
    assert.equal(root.querySelector('[name="declaration_accepted"]').checked, true);
    assert.equal(root.querySelector('[data-action="submit-application"]').disabled, false);
    document.defaultView.close();
});

test('public home navigation flushes autosave and retains fields when the save fails', async () => {
    const { document, root, state, savedPatches } = await createFingerprintWizard('registered', 'FP-A/42');
    const codeInput = root.querySelector('[name="fingerprint_code"]');
    codeInput.value = 'FP-UNSAVED';
    codeInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    const link = document.createElement('a');
    link.href = '/';
    link.dataset.action = 'return-home';
    document.body.append(link);
    let destination = null;
    state.navigateHome = (path) => { destination = path; };
    link.dispatchEvent(new document.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(destination, '/');
    assert.equal(savedPatches.at(-1).fingerprint_code, 'FP-UNSAVED');

    state.homeNavigationPending = false;
    state.navigateHome = () => { destination = '/unexpected'; };
    state.autosave = { schedule() {}, async flush() { return false; } };
    root.querySelector('[name="fingerprint_code"]').value = 'FP-KEEP';
    link.dispatchEvent(new document.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(destination, '/');
    assert.equal(root.querySelector('[name="fingerprint_code"]').value, 'FP-KEEP');
    assert.equal(root.querySelector('[role="alert"]').textContent, 'Kaydedilemedi. Bilgileriniz bu ekranda korunuyor; yeniden deneyin.');
    document.defaultView.close();
});

test('previous step remains available and keeps residence fields when autosave fails', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    state.autosave = { schedule() {}, async flush() { return false; } };
    root.querySelector('[name="fingerprint_code"]').value = 'FP-UNSAVED';

    root.querySelector('[data-action="previous"]').dispatchEvent(
        new document.defaultView.MouseEvent('click', { bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.step, 0);
    assert.equal(state.formValues.fingerprint_code, 'FP-UNSAVED');
    assert.equal(state.errorKey, null);
    document.defaultView.close();
});

test('not-registered fingerprint status blocks progression without adding a fingerprint document', async () => {
    const { document, root, state } = await createFingerprintWizard('not_registered');
    state.step = 2;
    document.dispatchEvent(new document.defaultView.CustomEvent('public:locale-changed', { detail: 'tr' }));

    assert.equal(root.querySelector('[data-document-code="fingerprint"]'), null);
    assert.ok(root.querySelector('[data-document-code="passport"] input[type="file"]'));
    document.defaultView.close();
});

test('under-18 review requirements show the required birth certificate and current upload state', () => {
    const { document, root } = createRoot();
    renderStudentDocumentRequirements(root, [{
        code: 'birth_certificate_under18', required: true, label_key: 'documentBirthCertificateUnder18',
        description_key: 'documentBirthCertificateUnder18Help', accepted_media_types: ['application/pdf'],
        max_byte_size: 10 * 1024 * 1024, upload_status: null,
        revision_number: null, review_status: null, revision_status: null,
        scan_status: null, filename: null
    }]);

    assert.match(root.textContent, /Doğum belgesi/);
    assert.match(root.textContent, /Zorunlu/);
    assert.match(root.textContent, /Henüz yüklenmedi/);
    assert.equal(root.querySelector('input[type="file"]'), null);
    document.defaultView.close();
});

test('finalized upload status is a success while non-finalized pending status stays neutral', () => {
    const { document, root } = createRoot();
    const requirement = {
        code: 'passport', required: true, label_key: 'documentPassport', description_key: 'documentPassportHelp',
        accepted_media_types: ['application/pdf'], max_byte_size: 1024, filename: 'passport.pdf',
        revision_number: 1, revision_status: 'submitted', upload_status: 'finalized', scan_status: 'pending'
    };
    renderStudentDocumentRequirements(root, [requirement]);
    let status = root.querySelector('.document-upload-status');
    assert.equal(status.dataset.status, 'success');
    assert.ok(status.classList.contains('is-success'));
    assert.match(status.textContent, /Yüklendi/);
    assert.equal(status.getAttribute('aria-live'), 'polite');

    renderStudentDocumentRequirements(root, [{ ...requirement, upload_status: 'uploaded' }]);
    status = root.querySelector('.document-upload-status');
    assert.equal(status.dataset.status, 'pending');
    assert.equal(status.classList.contains('is-success'), false);
    document.defaultView.close();
});

test('under-18 answer is derived from the birth date and cannot be manually changed', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    state.application.is_under_18 = null;
    // The derived answer is shown on the identity step under the birth date (owner feedback 2026-12-09).
    assert.equal(root.querySelector('select[name="is_under_18"]'), null, 'not repeated on "Durumun"');
    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    let select = root.querySelector('select[name="is_under_18"]');
    const question = select.closest('label').querySelector('span');
    const options = [...select.options];
    const continueButton = root.querySelector('#application-step-form button[type="submit"]');
    assert.equal(question.textContent, '18 yaşından küçük müsünüz?');
    assert.equal(options[0].textContent, 'Doğum tarihinizi girince otomatik belirlenir');
    assert.equal(options[0].value, '');
    assert.equal(options[0].disabled, true);
    assert.equal(select.value, 'false');
    assert.equal(select.required, false);
    assert.equal(select.disabled, true);
    assert.equal(continueButton.disabled, false);
    assert.equal(options.some(({ textContent }) => textContent === question.textContent), false);
    assert.deepEqual(options.slice(1).map(({ value, textContent }) => ({ value, textContent })), [
        { value: 'true', textContent: 'Evet' }, { value: 'false', textContent: 'Hayır' }
    ]);

    const birthDate = root.querySelector('[name="date_of_birth"]');
    birthDate.value = '04.10.2010';
    birthDate.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    select = root.querySelector('select[name="is_under_18"]');
    assert.equal(select.value, 'true', 'updates live while typing the birth date');
    await submitWizard(root);
    assert.equal(state.application.is_under_18, true);
    document.defaultView.close();
});

test('age boundary requires the e-İkamet date and calculates minor status from it', async () => {
    const today = readIstanbulDate();
    const turned18Date = shiftIsoDays(today, -10);
    const boundaryBirthDate = subtractYearsClamped(turned18Date, 18);
    const beforeTurned18Date = shiftIsoDays(today, -15);
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');
    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    const birthDate = root.querySelector('[name="date_of_birth"]');
    birthDate.value = formatDmyDate(boundaryBirthDate);
    birthDate.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await submitWizard(root);
    const residenceDate = root.querySelector('[name="residence_application_date"]');
    assert.ok(residenceDate);
    residenceDate.value = formatDmyDate(beforeTurned18Date);
    residenceDate.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(root.querySelector('[name="is_under_18"]').value, 'true');
    residenceDate.value = formatDmyDate(turned18Date);
    residenceDate.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.equal(root.querySelector('[name="is_under_18"]').value, 'false');
    document.defaultView.close();
});

test('final policy adults do not see obsolete insurance questions or GSS deadline fields', async () => {
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');

    assert.equal(root.querySelector('[name="residence_application_date"]'), null);
    assert.equal(root.querySelector('[name="academic_year_start_date"]'), null);
    assert.equal(root.querySelector('[name="insurance_basis"]'), null);
    document.defaultView.close();
});

test('under-18 question and answer placeholder have complete translations in every supported locale', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    state.application.is_under_18 = null;
    const referenceKeys = Object.keys(PUBLIC_MESSAGES.tr).sort();
    root.querySelector('[data-action="previous"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    for (const locale of SUPPORTED_LOCALES) {
        assert.deepEqual(Object.keys(PUBLIC_MESSAGES[locale]).sort(), referenceKeys);
        document.documentElement.lang = locale;
        document.dispatchEvent(new document.defaultView.CustomEvent('public:locale-changed'));
        const select = root.querySelector('select[name="is_under_18"]');
        const options = [...select.options];
        assert.equal(select.closest('label').querySelector('span').textContent, PUBLIC_MESSAGES[locale].under18Question);
        assert.equal(options[0].textContent, PUBLIC_MESSAGES[locale].under18AutoPlaceholder);
        assert.deepEqual(options.slice(1).map(({ textContent }) => textContent), [
            PUBLIC_MESSAGES[locale].yes, PUBLIC_MESSAGES[locale].no
        ]);
        assert.ok(options.every(({ textContent }) => !textContent.startsWith('under18')));
    }

    document.defaultView.close();
});

test('wizard saves under-18 and fingerprint state before loading the server requirement set', async () => {
    const { document, root } = createRoot();
    const window = document.defaultView;
    const application = {
        status: 'draft', application_type: 'initial', host_is_married: 'no', host_is_turkish: 'no', final_document_policy: 1, insurance_basis: 'system_verified', minor_family_status: 'both_parents', minor_parents_identified: 'no', address_evidence_type: 'rental_contract', student_number: '2026123999',
        first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P123456', nationality: 'Turkish', date_of_birth: '2010-10-04',
        student_email: 'student@example.edu', student_phone: '+905551112233',
        contact_acknowledgement: { current_version: 'contact-reachability-v1', accepted_current: true },
        is_under_18: null, fingerprint_status: null, fingerprint_code: null,
        residence_application_date: '2026-10-23', academic_year_start_date: '2026-09-01'
    };
    const api = {
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(fields) {
            Object.assign(application, fields);
            return { ...application };
        },
        async readCurrentStudentDocumentRequirements() {
            const requirements = [{
                code: 'passport', required: true, label_key: 'documentPassport', description_key: 'documentPassportHelp',
                accepted_media_types: ['application/pdf'], max_byte_size: 10 * 1024 * 1024
            }];
            if (application.is_under_18) requirements.push({
                code: 'birth_certificate_under18', required: true, label_key: 'documentBirthCertificateUnder18',
                description_key: 'documentBirthCertificateUnder18Help', accepted_media_types: ['application/pdf'], max_byte_size: 10 * 1024 * 1024
            });
            return { requirements };
        },
        async putStudentDocumentDirect() { throw new Error('not used'); }
    };

    const state = await initializeApplicationWizard(root, api);
    assert.equal(state.step, 1);
    assert.equal(root.querySelector('select[name="is_under_18"]'), null);
    const registeredChoice = root.querySelector('input[name="fingerprint_status"][value="registered"]');
    registeredChoice.checked = true;
    registeredChoice.dispatchEvent(new window.Event('change', { bubbles: true }));
    const codeInput = root.querySelector('input[name="fingerprint_code"]');
    codeInput.value = 'AB/FP-7';
    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.step, 2);
    assert.equal(application.is_under_18, true);
    assert.equal(application.fingerprint_status, 'registered');
    assert.equal(application.fingerprint_code, 'AB/FP-7');
    assert.equal(state.requirements.some(({ code }) => code === 'birth_certificate_under18'), true);
    assert.equal(root.textContent.includes('Doğum belgesi'), true);
    window.close();
});

test('wizard autosaves editable fields, accepts declaration on Review, and resumes at the saved draft', async () => {
    const { document, root } = createRoot();
    const window = document.defaultView;
    const saved = {
        status: 'draft', application_type: 'initial', host_is_married: 'no', host_is_turkish: 'no', final_document_policy: 1, insurance_basis: 'system_verified', minor_family_status: 'both_parents', minor_parents_identified: 'no', address_evidence_type: 'rental_contract', student_number: 'S3-WIZ-1', student_email: 'student@example.edu',
        student_phone: '+905551112233', first_name: '', last_name: '', passport_number: '', nationality: '', date_of_birth: '',
        residence_application_date: '', academic_year_start_date: '',
        contact_acknowledgement: { current_version: 'contact-reachability-v1', accepted_current: true },
        is_under_18: null, fingerprint_status: null, fingerprint_code: null,
        declaration: { current_version: 'ack-v1', content_key: 'studentInformationAcknowledgement', accepted_current: false, accepted_at: null }
    };
    const autosaved = [];
    let acceptedVersion = null;
    const policy = {
        code: 'passport', required: true, label_key: 'documentPassport', description_key: 'documentPassportHelp',
        accepted_media_types: ['application/pdf'], max_byte_size: 1024, filename: 'passport.pdf',
        revision_number: 1, revision_status: 'submitted', upload_status: 'finalized', scan_status: 'pending'
    };
    const api = {
        async readCurrentApplication() { return { ...saved }; },
        async updateCurrentApplication(fields) { autosaved.push(fields); Object.assign(saved, fields); return { ...saved }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: [policy] }; },
        async acceptCurrentApplicationDeclaration(version) {
            acceptedVersion = version;
            saved.declaration = { ...saved.declaration, accepted_version: version, accepted_at: '2026-09-29T00:00:00.000Z', accepted_current: true };
            return { ...saved };
        },
        async submitCurrentApplication() {
            saved.status = 'submitted';
            saved.submitted_at = '2026-09-29T00:01:00.000Z';
            return { ...saved };
        }
    };

    const state = await initializeApplicationWizard(root, api);
    assert.equal(state.step, 0);
    const firstName = root.querySelector('[name="first_name"]');
    firstName.value = 'Ayşe';
    firstName.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(state.saveStatus, 'unsaved');
    assert.match(root.querySelector('[data-save-status]').textContent, /Kaydedilmemiş/);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    assert.equal(autosaved.length, 1);
    assert.equal(saved.first_name, 'Ayşe');
    assert.equal(state.saveStatus, 'saved');

    fillRequiredIdentityFields(root);
    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.step, 1);
    assert.equal(saved.first_name, 'Ayşe');

    root.querySelector('[name="fingerprint_status"][value="registered"]').checked = true;
    root.querySelector('[name="fingerprint_status"][value="registered"]').dispatchEvent(new window.Event('change', { bubbles: true }));
    root.querySelector('[name="fingerprint_code"]').value = 'FP-A/42';
    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.step, 2);

    const reloadedBeforeSubmit = createRoot();
    const resumedDraft = await initializeApplicationWizard(reloadedBeforeSubmit.root, api);
    assert.equal(resumedDraft.step, 1);
    assert.equal(reloadedBeforeSubmit.root.querySelector('[name="fingerprint_code"]').value, 'FP-A/42');
    reloadedBeforeSubmit.document.defaultView.close();

    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.step, 3);
    const checkbox = root.querySelector('[name="declaration_accepted"]');
    checkbox.checked = true;
    checkbox.dispatchEvent(new window.Event('change', { bubbles: true }));
    root.querySelector('[data-action="submit-application"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(acceptedVersion, 'ack-v1');
    assert.equal(state.step, 3);
    assert.ok(root.querySelector('[data-submission-notice="true"]'));
    assert.match(root.textContent, /Başvurunuz başarıyla tamamlandı!/);

    window.close();
});

test('wizard retries an ambiguous finalize on the same intent and exposes progress and replacement actions', async () => {
    const { document, root } = createRoot();
    const window = document.defaultView;
    const application = {
        status: 'draft', application_type: 'initial', host_is_married: 'no', host_is_turkish: 'no', final_document_policy: 1, insurance_basis: 'system_verified', minor_family_status: 'both_parents', minor_parents_identified: 'no', address_evidence_type: 'rental_contract', student_number: 'S3-UP-1', student_email: 'student@example.edu',
        first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P123456', nationality: 'Turkish',
        student_phone: '+905551112233', is_under_18: 0, fingerprint_status: 'not_registered', fingerprint_code: null,
        date_of_birth: '2000-01-01', residence_application_date: '2026-10-23', academic_year_start_date: '2026-09-01',
        contact_acknowledgement: { current_version: 'contact-reachability-v1', accepted_current: true },
        declaration: { current_version: 'ack-v1', content_key: 'studentInformationAcknowledgement', accepted_current: false }
    };
    let intentCalls = 0;
    let finalizeCalls = 0;
    let releasePut;
    let rejectFinalize;
    let deleteCalls = 0;
    let requirements = [{
        code: 'passport', required: true, label_key: 'documentPassport', description_key: 'documentPassportHelp',
        accepted_media_types: ['application/pdf'], max_byte_size: 1024, filename: null, upload_status: null
    }];
    const api = {
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(fields) { Object.assign(application, fields); return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements }; },
        async createStudentDocumentUploadIntent() { intentCalls += 1; return { upload: { intent_id: 'intent-1', method: 'PUT', url: 'https://r2.invalid', required_headers: {} } }; },
        putStudentDocumentDirect(upload, file, options) {
            options.onProgress(57);
            return new Promise((resolve) => { releasePut = resolve; });
        },
        async finalizeStudentDocumentUpload() {
            finalizeCalls += 1;
            if (finalizeCalls === 1) return new Promise((resolve, reject) => { rejectFinalize = reject; });
            requirements = [{ ...requirements[0], filename: 'replacement.pdf', upload_status: 'finalized', scan_status: 'pending', revision_number: 2 }];
            return { code: 'passport', revision_number: 2 };
        },
        async deleteStudentDocument() {
            deleteCalls += 1;
            requirements = [{ ...requirements[0], filename: null, cleanup_status: 'pending', upload_status: null, scan_status: null }];
            return { cleanup_status: 'pending' };
        }
    };

    const state = await initializeApplicationWizard(root, api);
    assert.equal(state.step, 1);
    const registered = root.querySelector('[name="fingerprint_status"][value="registered"]');
    registered.checked = true;
    registered.dispatchEvent(new window.Event('change', { bubbles: true }));
    root.querySelector('[name="fingerprint_code"]').value = 'FP-A/42';
    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.step, 2);
    const input = root.querySelector('[data-document-code="passport"] input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [new window.File(['pdf'], 'passport.pdf', { type: 'application/pdf' })] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.uploads.passport.state, 'uploading');
    let status = root.querySelector('[data-document-code="passport"] .document-upload-status');
    assert.equal(status.dataset.status, 'pending');
    assert.equal(status.classList.contains('is-success'), false);
    assert.equal(root.querySelector('progress').getAttribute('aria-valuenow'), '57');
    releasePut();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.uploads.passport.state, 'verifying');
    status = root.querySelector('[data-document-code="passport"] .document-upload-status');
    assert.equal(status.dataset.status, 'pending');
    assert.equal(status.classList.contains('is-success'), false);
    rejectFinalize(Object.assign(new Error('lost response'), { code: 'NETWORK_ERROR' }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.uploads.passport.state, 'unknown_finalize_result');
    status = root.querySelector('[data-document-code="passport"] .document-upload-status');
    assert.equal(status.dataset.status, 'error');
    assert.match(status.textContent, /Doğrulama yanıtı alınamadı/);
    assert.equal(intentCalls, 1);
    assert.equal(finalizeCalls, 1);

    root.querySelector('[data-action="document-retry"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.uploads.passport.state, 'complete');
    status = root.querySelector('[data-document-code="passport"] .document-upload-status');
    assert.equal(status.dataset.status, 'success');
    assert.match(status.textContent, /Yüklendi/);
    assert.equal(intentCalls, 1);
    assert.equal(finalizeCalls, 2);
    assert.match(root.textContent, /Belgeyi değiştir/);

    root.querySelector('[data-action="document-delete"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(deleteCalls, 1);
    assert.match(root.textContent, /özel depolamadaki temizleme yeniden denenecek/);
    window.close();
});

test('failed browser upload gets an error status and retains its retry action', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    const window = document.defaultView;
    api.createStudentDocumentUploadIntent = async () => ({
        upload: { intent_id: 'intent-failed-put', method: 'PUT', url: 'https://r2.invalid', required_headers: {} }
    });
    api.putStudentDocumentDirect = async () => {
        throw Object.assign(new Error('upload failed'), { code: 'UPLOAD_NETWORK_ERROR' });
    };
    await submitWizard(root);
    const input = root.querySelector('[data-document-code="passport"] input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [new window.File(['pdf'], 'passport.pdf', { type: 'application/pdf' })] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    const card = root.querySelector('[data-document-code="passport"]');
    const status = card.querySelector('.document-upload-status');
    assert.equal(state.uploads.passport.state, 'failed_upload');
    assert.equal(status.dataset.status, 'error');
    assert.ok(status.classList.contains('is-error'));
    assert.match(status.textContent, /Yükleme bağlantısı/);
    assert.ok(card.querySelector('[data-action="document-retry"]'));
    window.close();
});

test('failed finalize gets an error status and retains its retry action', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    const window = document.defaultView;
    api.createStudentDocumentUploadIntent = async () => ({
        upload: { intent_id: 'intent-failed-finalize', method: 'PUT', url: 'https://r2.invalid', required_headers: {} }
    });
    api.putStudentDocumentDirect = async () => ({ ok: true });
    api.finalizeStudentDocumentUpload = async () => {
        throw Object.assign(new Error('object verification failed'), { code: 'UPLOAD_OBJECT_MISMATCH' });
    };
    await submitWizard(root);
    const input = root.querySelector('[data-document-code="passport"] input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [new window.File(['pdf'], 'passport.pdf', { type: 'application/pdf' })] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    const card = root.querySelector('[data-document-code="passport"]');
    const status = card.querySelector('.document-upload-status');
    assert.equal(state.uploads.passport.state, 'failed_finalize');
    assert.equal(status.dataset.status, 'error');
    assert.ok(status.classList.contains('is-error'));
    assert.match(status.textContent, /doğrulanamadı/i);
    assert.ok(card.querySelector('[data-action="document-retry"]'));
    window.close();
});

test('closeout translations have parity and the wizard rerenders in Arabic RTL', async () => {
    const { document, root } = createRoot();
    const window = document.defaultView;
    document.documentElement.lang = 'en';
    const application = {
        status: 'draft', application_type: 'initial', host_is_married: 'no', host_is_turkish: 'no', final_document_policy: 1, insurance_basis: 'system_verified', minor_family_status: 'both_parents', minor_parents_identified: 'no', student_number: 'S3-RTL-1', student_email: 'student@example.edu',
        first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P123456', nationality: 'Turkish',
        student_phone: '555', is_under_18: 0, fingerprint_status: 'not_registered', fingerprint_code: null,
        date_of_birth: '2000-01-01', residence_application_date: '2026-10-23', academic_year_start_date: '2026-09-01',
        contact_acknowledgement: { current_version: 'contact-reachability-v1', accepted_current: true },
        declaration: { current_version: 'ack-v1', content_key: 'studentInformationAcknowledgement', accepted_current: false }
    };
    const api = {
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(fields) { Object.assign(application, fields); return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };
    const state = await initializeApplicationWizard(root, api);

    assert.deepEqual(Object.keys(SESSION3_MESSAGES.en).sort(), Object.keys(SESSION3_MESSAGES.ar).sort());
    assert.deepEqual(Object.keys(SESSION3_MESSAGES.en).sort(), Object.keys(SESSION3_MESSAGES.ru).sort());
    assert.deepEqual(Object.keys(SESSION3_MESSAGES.en).sort(), Object.keys(SESSION3_MESSAGES.tk).sort());
    assert.deepEqual(Object.keys(SESSION3_MESSAGES.en).sort(), Object.keys(SESSION3_MESSAGES.tr).sort());
    document.documentElement.lang = 'ar';
    document.documentElement.dir = 'rtl';
    document.dispatchEvent(new window.CustomEvent('public:locale-changed', { detail: 'ar' }));

    assert.equal(state.step, 1);
    assert.equal(document.documentElement.dir, 'rtl');
    assert.match(root.textContent, /وضعك/);
    window.close();
});

test('Review submits once, keeps four steps, and shows student-safe confirmation', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    let submitCalls = 0;
    let finishSubmission;
    api.acceptCurrentApplicationDeclaration = async (version) => {
        state.application.declaration = {
            current_version: version, accepted_version: version,
            accepted_current: true, accepted_at: '2026-09-30T10:00:00.000Z'
        };
        return { ...state.application };
    };
    api.submitCurrentApplication = async () => {
        submitCalls += 1;
        return new Promise((resolve) => { finishSubmission = resolve; });
    };
    await advanceWizardToReview(root, state);

    const progressSteps = root.querySelectorAll('.application-progress li');
    const submitButton = root.querySelector('[data-action="submit-application"]');
    assert.equal(progressSteps.length, 4);
    assert.ok(submitButton);
    assert.equal(root.querySelector('[data-action*="ocr"]'), null);
    assert.match(root.textContent, /P123456/);

    submitButton.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.querySelector('[data-action="submit-application"]').disabled, true);
    root.querySelector('[data-action="submit-application"]').click();
    assert.equal(submitCalls, 1);
    finishSubmission({
        ...state.application, status: 'submitted', reference_number: 'ITU-7K9M-4X2P',
        submitted_at: '2026-09-30T10:01:00.000Z'
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.step, 3);
    assert.match(root.textContent, /Başvurunuz başarıyla tamamlandı/);
    assert.match(root.querySelector('[data-submission-notice-student="true"]').textContent, /S3-FP-1/);
    assert.doesNotMatch(root.textContent, /2026-09-30T10:00:00\.000Z/);
    assert.equal(root.querySelector('a[data-i18n="trackingViewAction"]')?.getAttribute('href'), '/basvurum/');
    assert.match(root.textContent, /«Başvurumu Sorgula»/);
    assert.equal(root.querySelector('[data-action="submit-application"]'), null);
    // Single-screen completion: no draft stepper or review wall remains.
    assert.equal(root.querySelector('.application-progress'), null);
    assert.equal(root.querySelectorAll('[data-submission-notice="true"]').length, 1);
    document.defaultView.close();
});

test('submitted and under_review responses are terminal while draft remains unconfirmed', async () => {
    for (const returnedStatus of ['submitted', 'under_review', 'draft']) {
        const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
        let submitCalls = 0;
        api.acceptCurrentApplicationDeclaration = async (version) => {
            state.application.declaration = {
                current_version: version, accepted_version: version,
                accepted_current: true, accepted_at: '2026-09-30T10:00:00.000Z'
            };
            return { ...state.application };
        };
        api.submitCurrentApplication = async () => {
            submitCalls += 1;
            return { ...state.application, status: returnedStatus, submitted_at: '2026-09-30T10:01:00.000Z' };
        };
        await advanceWizardToReview(root, state);

        root.querySelector('[data-action="submit-application"]').click();
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));

        assert.equal(submitCalls, 1);
        assert.equal(state.step, 3);
        if (returnedStatus === 'under_review' || returnedStatus === 'submitted') {
            assert.ok(root.querySelector('[data-submission-notice="true"]'));
            assert.equal(root.querySelector('[data-action="submit-application"]'), null);
            assert.equal(root.querySelector('[data-action="previous"]'), null);
        } else {
            assert.equal(root.querySelector('[data-submission-notice="true"]'), null);
            assert.ok(root.querySelector('[data-action="submit-application"]'));
            assert.ok(root.querySelector('[data-action="previous"]'));
        }
        document.defaultView.close();
    }
});

test('successful submit opens the short Topi window over the completion page', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    api.acceptCurrentApplicationDeclaration = async (version) => {
        state.application.declaration = {
            current_version: version, accepted_version: version,
            accepted_current: true, accepted_at: '2026-09-30T10:00:00.000Z'
        };
        return { ...state.application };
    };
    api.submitCurrentApplication = async () => ({
        ...state.application, status: 'submitted', reference_number: 'ITU-7K9M-4X2P',
        submitted_at: '2026-09-30T10:01:00.000Z'
    });
    const panelShell = document.createElement('main');
    panelShell.className = 'application-panel';
    document.body.append(panelShell);
    panelShell.append(root);
    await advanceWizardToReview(root, state);
    assert.equal(document.querySelector('[data-submission-notice="true"]'), null);
    assert.equal(panelShell.classList.contains('is-submitted'), false);
    root.querySelector('[data-action="submit-application"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    const popup = document.querySelector('.reference-notice-overlay');
    assert.ok(popup, 'the window opens right after submitting');
    assert.equal(root.contains(popup), false);
    assert.equal(popup.querySelector('[role="dialog"]').getAttribute('aria-modal'), 'true');
    assert.equal(popup.querySelector('[data-submission-notice-number="true"]').textContent, 'ITU-7K9M-4X2P');
    assert.ok(popup.querySelector('[data-action="download-application-pdf"]'));
    assert.equal(popup.querySelector('.submission-notice-next'), null, 'details stay on the page behind');
    assert.equal(panelShell.hasAttribute('inert'), true, 'the page behind cannot be used while the window is open');
    assert.equal(document.documentElement.style.overflow, 'hidden');
    const popupClose = popup.querySelector('[data-submission-notice-close="true"]');
    assert.equal(popupClose.textContent, 'Tamam');
    popupClose.click();
    assert.equal(document.querySelector('.reference-notice-overlay'), null);
    assert.equal(panelShell.hasAttribute('inert'), false);
    assert.equal(document.documentElement.style.overflow, '');
    assert.equal(root.querySelectorAll('[data-submission-notice="true"]').length, 1);
    assert.equal(panelShell.classList.contains('is-submitted'), true);
    assert.ok(root.querySelector('.application-wizard.application-wizard-submitted'));
    assert.equal(root.querySelector('.application-progress'), null);
    assert.equal(root.querySelector('[data-action="submit-application"]'), null);
    const notice = root.querySelector('[data-submission-notice="true"]');
    assert.equal(notice.querySelector('[data-submission-notice-number="true"]').textContent, 'ITU-7K9M-4X2P');
    assert.ok(notice.querySelector('.submission-notice-badge'));
    assert.ok(notice.querySelector('.submission-notice-pdf [data-action="download-application-pdf"]'));
    assert.ok(notice.querySelector('.submission-notification-callout'));
    assert.equal(notice.querySelector('.submission-notice-track-link').getAttribute('href'), '/basvurum/');
    // Minimal mock API has no rating methods, so no rating widget is embedded.
    assert.equal(notice.querySelector('.application-rating'), null);
    document.defaultView.close();
});

test('full-page completion card embeds rating, swaps to the Topi thank-you card, and goes home with KVKK acknowledged', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    api.acceptCurrentApplicationDeclaration = async (version) => {
        state.application.declaration = {
            current_version: version, accepted_version: version,
            accepted_current: true, accepted_at: '2026-09-30T10:00:00.000Z'
        };
        return { ...state.application };
    };
    api.submitCurrentApplication = async () => ({
        ...state.application, status: 'submitted', reference_number: 'ITU-7K9M-4X2P',
        submitted_at: '2026-09-30T10:01:00.000Z'
    });
    // The test DOM has an opaque origin, so give it an in-memory localStorage to observe KVKK persistence.
    const storageEntries = new Map();
    Object.defineProperty(document.defaultView, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key) => (storageEntries.has(key) ? storageEntries.get(key) : null),
            setItem: (key, value) => { storageEntries.set(key, String(value)); },
            removeItem: (key) => { storageEntries.delete(key); }
        }
    });
    const saved = [];
    api.saveCurrentApplicationRating = async (input) => {
        saved.push(input);
        return { rating: { rating: input.rating, feedback: input.feedback, updated_at: '2026-09-30T10:05:00.000Z' } };
    };
    await advanceWizardToReview(root, state);
    root.querySelector('[data-action="submit-application"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    const popup = document.querySelector('.reference-notice-overlay');
    const popupRating = popup.querySelector('.application-rating');
    assert.equal(popupRating.querySelector('.rating-submit').hidden, true, 'comment and send wait for a star');
    assert.equal(popupRating.querySelector('.rating-feedback').hidden, true);
    popupRating.querySelector('[data-half="10"]').click();
    assert.equal(popupRating.querySelector('.rating-submit').hidden, false);
    assert.equal(popupRating.querySelector('.rating-feedback').hidden, false);
    popupRating.querySelector('.rating-submit').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(saved.pop().rating, 5);
    assert.ok(popup.querySelector('[data-submission-notice-thanks="true"]'), 'the window thanks the student');
    api.readCurrentApplicationRating = async () => ({ rating: { rating: 5, feedback: '', updated_at: '2026-09-30T10:04:00.000Z' } });
    popup.querySelector('[data-submission-notice-close="true"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(document.querySelector('.reference-notice-overlay'), null);
    assert.equal(root.querySelector('.application-rating [data-half="10"]').getAttribute('aria-checked'), 'true',
        'the page behind shows the rating given in the window');
    const notice = root.querySelector('[data-submission-notice="true"]');
    assert.ok(notice.querySelector('.submission-notice-rating .application-rating.is-compact'));
    assert.equal(notice.querySelector('[data-submission-notice-rate="true"]'), null);
    notice.querySelector('[data-half="8"]').click();
    notice.querySelector('.rating-submit').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].rating, 4);
    assert.equal(root.querySelectorAll('[data-submission-notice="true"]').length, 1, 'same single card after saving');
    assert.ok(root.contains(notice), 'card is not re-rendered when the rating is saved');
    const thanks = notice.querySelector('[data-submission-notice-thanks="true"]');
    assert.ok(thanks, 'Topi thank-you card replaces the rating form');
    assert.ok(thanks.textContent.includes('Değerlendirmeniz için teşekkürler!'));
    assert.ok(notice.querySelector('.application-rating').hidden);
    assert.ok(notice.querySelector('.submission-notice-pdf [data-action="download-application-pdf"]'), 'PDF download is embedded');
    assert.equal(document.defaultView.localStorage.getItem('portal.privacy-notice.acknowledged'), 'topkapi-privacy-summary-v1',
        'KVKK is acknowledged right after submit');
    document.defaultView.localStorage.removeItem('portal.privacy-notice.acknowledged');
    const closeButton = root.querySelector('[data-submission-notice-close="true"]');
    assert.equal(closeButton.textContent, 'Ana sayfaya dön');
    let destination = null;
    let overlayAtNavigation = null;
    state.homeTransitionDelayMs = 0;
    state.navigateHome = (path) => {
        destination = path;
        overlayAtNavigation = document.querySelector('[data-step-wait-overlay="true"]');
    };
    closeButton.click();
    assert.equal(document.defaultView.localStorage.getItem('portal.privacy-notice.acknowledged'), 'topkapi-privacy-summary-v1',
        '"Ana sayfaya dön" acknowledges KVKK too');
    assert.ok(overlayAtNavigation, 'Topi transition overlay is visible when navigating');
    assert.equal(overlayAtNavigation.querySelector('.step-wait-text').textContent, 'Ana sayfaya yönlendiriliyorsunuz…');
    assert.equal(destination, '/');
    document.defaultView.close();
});

test('readiness rejection stays on Review and shows the localized actionable error', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    api.acceptCurrentApplicationDeclaration = async (version) => {
        state.application.declaration = {
            current_version: version, accepted_version: version,
            accepted_current: true, accepted_at: '2026-09-30T10:00:00.000Z'
        };
        return { ...state.application };
    };
    api.submitCurrentApplication = async () => {
        throw Object.assign(new Error('not ready'), { code: 'SUBMISSION_NOT_READY' });
    };
    await advanceWizardToReview(root, state);
    root.querySelector('[data-action="submit-application"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.step, 3);
    assert.match(root.querySelector('[role="alert"]').textContent, /eksik/i);
    assert.equal(root.querySelector('[data-action="submit-application"]').disabled, false);
    assert.equal(root.querySelector('[data-i18n="submissionSuccessHeading"]'), null);
    document.defaultView.close();
});

test('unsafe and failed scans show translated error states instead of upload success', () => {
    const { document, root } = createRoot();
    for (const scanStatus of ['unsafe', 'failed']) {
        renderStudentDocumentRequirements(root, [{
            code: 'passport', required: true, label_key: 'documentPassport', description_key: 'documentPassportHelp',
            accepted_media_types: ['application/pdf'], max_byte_size: 1024, filename: 'synthetic.pdf',
            upload_status: 'finalized', scan_status: scanStatus
        }]);

        const status = root.querySelector('.document-upload-status');

        assert.equal(status.dataset.status, 'error');
        assert.equal(status.getAttribute('role'), 'alert');
        assert.equal(status.dataset.i18n, scanStatus === 'unsafe' ? 'documentScanUnsafe' : 'documentScanFailed');
    }
    for (const locale of SUPPORTED_LOCALES) {
        assert.ok(SESSION3_MESSAGES[locale].documentScanUnsafe);
        assert.ok(SESSION3_MESSAGES[locale].documentScanFailed);
    }
    document.defaultView.close();
});

test('new draft creation presents credentials banner with reference number and copy action', async () => {
    const { document, root } = createRoot();
    let application = null;
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('no session'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async createApplicationDraft() {
            application = {
                id: 'draft-id-123',
                reference_number: 'ITU-7K9M-4X2P',
                lock_version: 1,
                status: 'draft',
                access_credentials: {
                    reference_number: 'ITU-7K9M-4X2P'
                },
                contact_acknowledgement: { current_version: 'v1', accepted_current: true }
            };
            return { ...application };
        },
        async updateCurrentApplication(fields) {
            Object.assign(application, fields);
            return { ...application };
        },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };
    const state = await initializeApplicationWizard(root, api);
    root.querySelector('[name="student_number"]').value = 'STU-NEW-1';
    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = 'stu@example.edu';
    root.querySelector('[data-phone-visible]').value = '05551234567';
    root.querySelector('[name="contact_acknowledgement_accepted"]').checked = true;
    root.querySelector('[data-phone-visible]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    await submitWizard(root);

    // Reference banner should be present with reference number
    assert.match(root.textContent, /ITU-7K9M-4X2P/);
    assert.equal(root.querySelector('[data-action="regenerate-code"]'), null);
    assert.equal(root.querySelector('[data-action="copy-code"]'), null);

    const copyBtn = root.querySelector('[data-action="copy-reference"]');
    assert.ok(copyBtn);
    copyBtn.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(root.querySelector('.credential-reference').parentElement.parentElement.querySelector('[data-copy-status]').textContent, /Kopyalama izni yok/u);
    assert.equal(document.getSelection().toString(), root.querySelector('.credential-reference').textContent);
    document.defaultView.close();
});

test('optimistic locking conflict during autosave surfaces localized conflict alert', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    let saveAttempts = 0;
    api.updateCurrentApplication = async () => {
        saveAttempts += 1;
        throw Object.assign(new Error('conflict'), { code: 'APPLICATION_UPDATE_CONFLICT' });
    };

    root.querySelector('[name="fingerprint_code"]').value = 'FP-CONFLICT';
    root.querySelector('[name="fingerprint_code"]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    await state.autosave.flush();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.errorKey, 'applicationUpdateConflict');
    const alert = root.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.match(alert.textContent, /başka bir cihaz veya sekmede güncellendi/i);
    assert.equal(root.querySelector('[name="fingerprint_code"]').value, 'FP-CONFLICT');
    assert.equal(saveAttempts, 1);
    document.defaultView.close();
});

test('submission confirmation promises only the e-mails that are really sent, right before the tracking link in all five languages', () => {
    const expectedCallouts = {
        tr: 'Başvurunuz Göç İdaresine iletilince, Göç İdaresi onaylayınca veya bir belgeyi yeniden yüklemeniz gerekince size kendiliğinden e-posta göndeririz. Başvurunuzun durumunu “Başvurumu Sorgula” sayfasından görebilirsiniz.',
        en: 'We automatically e-mail you when your application is forwarded to the Migration Authority, when the Migration Authority approves it, or when you need to upload a document again. You can see the status of your application on the “Track my application” page.',
        ru: 'Мы автоматически отправим вам письмо, когда заявка будет передана в Миграционное управление, когда управление её одобрит или когда нужно будет повторно загрузить документ. Статус заявки можно посмотреть на странице «Проверить статус заявки».',
        tk: 'Arzaňyz Migrasiýa edarasyna iberilende, Migrasiýa edarasy ony tassyklanda ýa-da resminamany täzeden ýüklemeli bolanyňyzda size awtomatik e-poçta ibereris. Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasynda görüp bilersiňiz.',
        ar: 'نرسل إليك بريدًا إلكترونيًا تلقائيًا عند إرسال طلبك إلى إدارة الهجرة، وعند موافقة إدارة الهجرة عليه، وعندما تحتاج إلى رفع مستند مرة أخرى. يمكنك الاطلاع على حالة طلبك في صفحة «تتبّع طلبي».'
    };
    assert.deepEqual([...SUPPORTED_LOCALES].sort(), Object.keys(expectedCallouts).sort());
    for (const locale of SUPPORTED_LOCALES) {
        const dom = new JSDOM(`<!doctype html><html lang="${locale}"><body><section></section></body></html>`);
        const doc = dom.window.document;
        const messages = { ...(SESSION3_MESSAGES[locale] || SESSION3_MESSAGES.tr), ...(PUBLIC_MESSAGES[locale] || PUBLIC_MESSAGES.tr) };
        assert.equal(messages.submissionNotificationCallout, expectedCallouts[locale], locale);

        const root = doc.querySelector('section');
        root.append(createSubmissionConfirmation(doc, {
            reference_number: 'ITU-7K9M-4X2P',
            student_number: 'STU-LANG-1',
            status: 'submitted',
            submitted_at: '2026-10-02T12:00:00.000Z'
        }, messages));

        const callout = root.querySelector('p.submission-notification-callout[data-i18n="submissionNotificationCallout"]');
        assert.ok(callout, locale);
        assert.equal(callout.textContent, expectedCallouts[locale]);
        assert.equal(callout.nextElementSibling, root.querySelector('a[data-i18n="trackingViewAction"]'), locale);
        dom.window.close();
    }
});

test('submission confirmation displays reference number and access credentials reminder across all supported languages', () => {
    for (const locale of SUPPORTED_LOCALES) {
        const dom = new JSDOM(`<!doctype html><html lang="${locale}"><body><section></section></body></html>`);
        const doc = dom.window.document;
        const messages = { ...(SESSION3_MESSAGES[locale] || SESSION3_MESSAGES.tr), ...(PUBLIC_MESSAGES[locale] || PUBLIC_MESSAGES.tr) };
        const app = {
            reference_number: 'ITU-7K9M-4X2P',
            student_number: 'STU-LANG-1',
            status: 'submitted',
            submitted_at: '2026-10-02T12:00:00.000Z'
        };

        const root = doc.querySelector('section');
        const confirmation = createSubmissionConfirmation(doc, app, messages);
        root.append(confirmation);

        assert.match(root.textContent, /ITU-7K9M-4X2P/);
        assert.match(root.textContent, new RegExp(messages.accessReferenceNumberLabel));
        assert.match(root.textContent, new RegExp(messages.submissionCredentialsReminder.slice(0, 20)));
        assert.ok(root.querySelector('[data-i18n="submissionNewStudentApplicationAction"]'));
        assert.ok(root.querySelector('[data-action="download-application-pdf"]'));
        assert.doesNotMatch(root.textContent, /2026-10-02T12:00:00\.000Z/);
        dom.window.close();
    }
});

test('typing during an in-flight autosave advances the version without replacing newer form values', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    state.application.lock_version = 1;
    const firstResponse = Promise.withResolvers();
    const requestedVersions = [];
    let serverVersion = 1;
    api.updateCurrentApplication = async (patch) => {
        requestedVersions.push(patch.lock_version);
        if (requestedVersions.length === 1) await firstResponse.promise;
        if (patch.lock_version !== serverVersion) throw Object.assign(new Error('conflict'), { code: 'APPLICATION_UPDATE_CONFLICT' });
        serverVersion += 1;
        return { ...state.application, ...patch, lock_version: serverVersion };
    };
    const codeInput = root.querySelector('[name="fingerprint_code"]');
    codeInput.value = 'FP-FIRST';
    codeInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    const saving = state.autosave.flush();
    codeInput.value = 'FP-NEWER';
    codeInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    firstResponse.resolve();
    const completed = await saving;

    assert.equal(completed, true);
    assert.deepEqual(requestedVersions, [1, 2]);
    assert.equal(codeInput.value, 'FP-NEWER');
    assert.equal(state.application.lock_version, 3);
    document.defaultView.close();
});

test('an existing resubmission owner session opens the owner tracking replacement flow', async () => {
    const { document, root } = createRoot();
    const destinations = [];
    let requirementReads = 0;
    const api = {
        async readCurrentApplication() { return { status: 'resubmission_required' }; },
        async readCurrentStudentDocumentRequirements() { requirementReads += 1; return { requirements: createFingerprintRequirements() }; },
        navigateToTracking(path) { destinations.push(path); }
    };

    const state = await initializeApplicationWizard(root, api);

    assert.equal(state.application.status, 'resubmission_required');
    assert.deepEqual(destinations, ['/basvurum/']);
    assert.equal(requirementReads, 0);
    assert.equal(root.querySelector('input[type="file"]'), null);
    assert.equal(root.querySelector('[data-action="document-delete"]'), null);
    assert.equal(root.querySelector('a[href="/basvurum/"]')?.textContent, 'Başvurumu görüntüle');
    document.defaultView.close();
});

test('application wizard does not duplicate the dedicated resume form', async () => {
    const { document, root } = createRoot();
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('no session'), { code: 'APPLICATION_SESSION_REQUIRED' }); }
    };
    await initializeApplicationWizard(root, api);

    assert.equal(root.querySelector('#resume-application-form'), null);
    assert.equal(root.querySelector('[name="resume_reference_number"]'), null);
    assert.equal(root.querySelector('[name="resume_student_number"]'), null);
    document.defaultView.close();
});

test('draft-only document controls stay hidden and inert for non-draft applications', async () => {
    const { document, root } = createRoot();
    let uploadCalls = 0;
    let deleteCalls = 0;
    const api = {
        async readCurrentApplication() { return { status: 'submitted' }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: createFingerprintRequirements() }; },
        async createStudentDocumentUploadIntent() { uploadCalls += 1; },
        async deleteStudentDocument() { deleteCalls += 1; }
    };
    const state = await initializeApplicationWizard(root, api);
    state.step = 2;
    document.dispatchEvent(new document.defaultView.Event('public:locale-changed'));

    assert.equal(root.querySelector('input[type="file"]'), null);
    assert.equal(root.querySelector('[data-action="document-delete"]'), null);
    const forgedDelete = document.createElement('button');
    forgedDelete.dataset.action = 'document-delete';
    forgedDelete.dataset.documentCode = 'passport';
    root.append(forgedDelete);
    const forgedUpload = document.createElement('input');
    forgedUpload.type = 'file';
    forgedUpload.dataset.documentCode = 'passport';
    Object.defineProperty(forgedUpload, 'files', { configurable: true, value: [{ name: 'passport.pdf', type: 'application/pdf', size: 10 }] });
    root.append(forgedUpload);
    forgedDelete.click();
    forgedUpload.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(uploadCalls, 0);
    assert.equal(deleteCalls, 0);
    document.defaultView.close();
});

test('step 0 contact inputs persist to storage across reloads and clear on new application', async () => {
    const { document, root } = createRoot();
    const storageMap = new Map();
    const mockStorage = {
        getItem: (k) => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k)
    };
    Object.defineProperty(document.defaultView, 'localStorage', { value: mockStorage, configurable: true });
    const api = {
        async readCurrentApplication() {
            throw Object.assign(new Error('session required'), { code: 'APPLICATION_SESSION_REQUIRED' });
        }
    };
    await initializeApplicationWizard(root, api);
    const studentNumInput = root.querySelector('[name="student_number"]');
    const emailInput = root.querySelector('[name="student_email"]');
    studentNumInput.value = '20231010';
    emailInput.value = 'test@topkapi.edu.tr';
    studentNumInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    emailInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    assert.ok(storageMap.has('portal_draft_contact_fields'));
    const saved = JSON.parse(storageMap.get('portal_draft_contact_fields'));
    assert.equal(saved.student_number, '20231010');
    assert.equal(saved.student_email, 'test@topkapi.edu.tr');

    const { document: doc2, root: root2 } = createRoot();
    Object.defineProperty(doc2.defaultView, 'localStorage', { value: mockStorage, configurable: true });
    await initializeApplicationWizard(root2, api);
    assert.equal(root2.querySelector('[name="student_number"]')?.value, '20231010');
    assert.equal(root2.querySelector('[name="student_email"]')?.value, 'test@topkapi.edu.tr');

    const { document: doc3, root: root3 } = createRoot();
    Object.defineProperty(doc3.defaultView, 'localStorage', { value: mockStorage, configurable: true });
    await initializeApplicationWizard(root3, api, { startNewApplication: true });
    assert.equal(storageMap.has('portal_draft_contact_fields'), false);
    assert.equal(root3.querySelector('[name="student_number"]')?.value, '');

    document.defaultView.close();
    doc2.defaultView.close();
    doc3.defaultView.close();
});

test('step 0 contact inputs stay neutral before Continue and show autosave_saved only after server draft creation', async () => {
    const { document, root } = createRoot();
    const storageMap = new Map();
    const mockStorage = {
        getItem: (k) => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k)
    };
    Object.defineProperty(document.defaultView, 'localStorage', { value: mockStorage, configurable: true });
    let createCalls = 0;
    let application = null;
    const api = {
        async readCurrentApplication() {
            throw Object.assign(new Error('session required'), { code: 'APPLICATION_SESSION_REQUIRED' });
        },
        async createApplicationDraft(fields) {
            createCalls += 1;
            application = {
                id: 'draft-status-1',
                status: 'draft',
                student_number: fields.student_number,
                application_type: fields.application_type,
                student_email: fields.email,
                student_phone: fields.phone,
                contact_acknowledgement: { current_version: 'v1', accepted_current: false }
            };
            return { ...application };
        },
        async updateCurrentApplication(fields) {
            Object.assign(application, fields);
            return { ...application };
        },
        async acceptCurrentContactAcknowledgement() {
            application.contact_acknowledgement.accepted_current = true;
            return { ...application };
        },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };
    await initializeApplicationWizard(root, api);
    const studentNumInput = root.querySelector('[name="student_number"]');
    studentNumInput.value = '20231010';
    studentNumInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    const statusNode = root.querySelector('[data-save-status]');
    assert.equal(statusNode.hidden, true);
    assert.ok(storageMap.has('portal_draft_contact_fields'));

    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(statusNode.hidden, true);
    assert.equal(createCalls, 0);

    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = 'synthetic@example.edu';
    root.querySelector('[data-phone-visible]').value = '+905551112233';
    root.querySelector('[name="contact_acknowledgement_accepted"]').checked = true;
    root.querySelector('[data-phone-visible]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    await submitWizard(root);

    assert.equal(createCalls, 1);
    const savedStatusNode = root.querySelector('[data-save-status]');
    assert.equal(savedStatusNode.hidden, false);
    assert.equal(savedStatusNode.dataset.i18n, 'autosave_saved');
    assert.match(savedStatusNode.textContent, /Tüm değişiklikler kaydedildi/);

    document.defaultView.close();
});

test('duplicate-application autosave shows only the guidance, with no generic save failure or retry button', async () => {
    for (const [code, key] of [['APPLICATION_ALREADY_ACTIVE', 'applicationAlreadyActive'], ['PASSPORT_IDENTITY_ALREADY_ACTIVE', 'passportIdentityAlreadyActive']]) {
        const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
        api.updateCurrentApplication = async () => {
            throw Object.assign(new Error('Duplicate.'), { code, requestId: 'req_33333333-3333-4333-8333-333333333333' });
        };
        root.querySelector('[data-action="previous"]').click();
        await new Promise((resolve) => setImmediate(resolve));
        const firstName = root.querySelector('[name="first_name"]');
        firstName.value = 'ChangedName';
        firstName.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 2100));

        // Before pressing Continue: the specific guidance is visible and the generic banner is not.
        assert.equal(root.querySelector('[data-save-status]').hidden, true, `${code} status banner`);
        assert.equal(root.querySelector('[data-action="autosave-retry"]'), null, `${code} retry`);
        assert.equal(root.querySelector('[data-duplicate-guidance]').dataset.i18n, key);
        assert.equal(root.querySelector('[data-duplicate-guidance]').getAttribute('role'), 'alert');

        await submitWizard(root);

        // After Continue: still one guidance message, no support code, no generic failure text.
        assert.equal(state.errorKey, key);
        const alerts = [...root.querySelectorAll('[role="alert"]')].map((node) => node.textContent);
        assert.equal(alerts.filter((text) => /req_/u.test(text)).length, 0, `${code} support code`);
        assert.equal(root.querySelector('[data-save-status]').hidden, true, `${code} generic failure still hidden after Continue`);
        const visibleText = [...root.querySelectorAll('p, small')].filter((node) => !node.hidden && !node.closest('[hidden]')).map((node) => node.textContent).join(' ');
        assert.doesNotMatch(visibleText, /Kaydedilemedi/u);
        assert.equal(root.querySelector('[data-action="autosave-retry"]'), null);
        document.defaultView.close();
    }
});

test('fingerprint missing-code warning disappears as soon as a code is typed', () => {
    const { document, root } = createRoot();
    renderFingerprintSection(root, { fingerprint_status: 'registered', fingerprint_code: null });
    const warning = [...root.querySelectorAll('p')].find((node) => node.dataset.i18n === 'fingerprintCodeMissing');
    const input = root.querySelector('input[name="fingerprint_code"]');

    assert.equal(warning.hidden, false);
    input.value = 'FP-123456';
    input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(warning.hidden, true);
    input.value = '  ';
    input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.equal(warning.hidden, false);
    document.defaultView.close();
});

test('wizard has 4 steps in exact order and no estimated-time hint across all 5 locales', async () => {
    const expectedSteps = {
        tr: ['Kimlik ve iletişim', 'Durumun', 'Belgeler', 'Kontrol ve gönder'],
        en: ['Identity and contact', 'Your situation', 'Documents', 'Review and submit'],
        ru: ['Личные и контактные данные', 'Ваша ситуация', 'Документы', 'Проверка и отправка'],
        tk: ['Şahsy we aragatnaşyk maglumatlary', 'Ýagdaýyňyz', 'Resminamalar', 'Barla we iber'],
        ar: ['الهوية وبيانات الاتصال', 'وضعك', 'المستندات', 'المراجعة والإرسال']
    };
    const expectedTime = {
        tr: 'Yaklaşık 10 dakika',
        en: 'About 10 minutes',
        ru: 'Около 10 минут',
        tk: 'Takmynan 10 minut',
        ar: 'حوالي 10 دقائق'
    };
    const { document, root } = createRoot();
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); }
    };
    await initializeApplicationWizard(root, api);

    for (const locale of SUPPORTED_LOCALES) {
        document.documentElement.lang = locale;
        document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
        document.dispatchEvent(new document.defaultView.CustomEvent('public:locale-changed'));
        const steps = [...root.querySelectorAll('.application-progress li')].map((li) => li.textContent);
        assert.deepEqual(steps, expectedSteps[locale], locale);
        // The "Yaklaşık 10 dakika" hint was removed at the owner's request (2026-12-09).
        assert.equal(root.querySelector('.application-progress-estimate'), null, locale);
        assert.ok(expectedTime[locale]);
    }
    document.defaultView.close();
});

test('step 0 renders fields in exact required order and shows required asterisk on phone field', async () => {
    const { document, root } = createRoot();
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); }
    };
    await initializeApplicationWizard(root, api);

    const form = root.querySelector('#application-step-form');
    const orderedNames = [...form.querySelectorAll('[name]')]
        .map((node) => node.name)
        .filter((name) => name !== 'phone_country');
    assert.deepEqual(orderedNames, [
        'student_number',
        'first_name',
        'last_name',
        'passport_number',
        'nationality',
        'date_of_birth',
        'is_under_18',
        'student_email',
        'student_phone',
        'application_type',
        'contact_acknowledgement_accepted'
    ]);
    const phoneLabel = form.querySelector('label[for="field-student_phone_local"]');
    assert.ok(phoneLabel);
    assert.equal(phoneLabel.querySelector('.field-required-mark')?.textContent.trim(), '*');
    assert.match(phoneLabel.textContent, /\*/);
    document.defaultView.close();
});

test('step 1 reveals applicable questions progressively, hides non-applicable ones, and keeps choice card names/values', async () => {
    const { document, root } = createRoot();
    const application = {
        status: 'draft',
        application_type: 'initial',
        final_document_policy: 1,
        student_number: 'S4-PROG-1',
        first_name: 'Ayşe',
        last_name: 'Yılmaz',
        passport_number: 'P123456',
        nationality: 'Turkish',
        date_of_birth: '2000-01-01',
        student_email: 'student@example.edu',
        student_phone: '+905551112233',
        is_under_18: 0,
        contact_acknowledgement: { current_version: 'v1', accepted_current: true }
    };
    const api = {
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(fields) { Object.assign(application, fields); return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };
    await initializeApplicationWizard(root, api);

    // Non-boundary adult initial application: no residence_application_date, no transition fields, no host/minor/insurance questions.
    assert.equal(root.querySelector('[name="residence_application_date"]'), null);
    assert.equal(root.querySelector('[name="transition_foreign_id"]'), null);
    assert.ok(root.querySelector('[name="address_evidence_type"]'));
    // Fingerprint does not depend on accommodation, so it is visible from the start (owner feedback 2026-12-09).
    assert.ok(root.querySelector('[name="fingerprint_status"]'));

    // Selecting 'undertaking' reveals host_is_married next, keeping address_evidence_type editable.
    const undertakingRadio = root.querySelector('input[type="radio"][name="address_evidence_type"][value="undertaking"]');
    undertakingRadio.checked = true;
    undertakingRadio.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.ok(root.querySelector('input[type="radio"][name="address_evidence_type"][value="undertaking"]').checked);
    assert.ok(root.querySelector('input[type="radio"][name="host_is_married"][value="yes"]'));
    assert.ok(root.querySelector('input[type="radio"][name="host_is_married"][value="no"]'));
    assert.equal(root.querySelector('[name="host_is_turkish"]'), null);
    assert.ok(root.querySelector('[name="fingerprint_status"]'));

    // Selecting host_is_married reveals host_is_turkish.
    const marriedNo = root.querySelector('input[type="radio"][name="host_is_married"][value="no"]');
    marriedNo.checked = true;
    marriedNo.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.ok(root.querySelector('input[type="radio"][name="host_is_turkish"][value="yes"]'));
    assert.ok(root.querySelector('input[type="radio"][name="host_is_turkish"][value="no"]'));
    assert.ok(root.querySelector('[name="fingerprint_status"]'));

    // Selecting host_is_turkish reveals fingerprint_status choice cards.
    const turkishYes = root.querySelector('input[type="radio"][name="host_is_turkish"][value="yes"]');
    turkishYes.checked = true;
    turkishYes.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.ok(root.querySelector('input[type="radio"][name="fingerprint_status"][value="registered"]'));
    assert.ok(root.querySelector('input[type="radio"][name="fingerprint_status"][value="not_registered"]'));

    // Changing address_evidence_type to 'hotel' hides host questions immediately and keeps fingerprint visible.
    const hotelRadio = root.querySelector('input[type="radio"][name="address_evidence_type"][value="hotel"]');
    hotelRadio.checked = true;
    hotelRadio.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(root.querySelector('[name="host_is_married"]'), null);
    assert.equal(root.querySelector('[name="host_is_turkish"]'), null);
    assert.ok(root.querySelector('[name="fingerprint_status"]'));

    document.defaultView.close();
});

test('step 1 renders transition choice cards progressively with identical field names and values', async () => {
    const { document, root } = createRoot();
    const application = {
        status: 'draft',
        application_type: 'transition',
        final_document_policy: 1,
        student_number: 'S4-TR-1',
        first_name: 'Ayşe',
        last_name: 'Yılmaz',
        passport_number: 'P123456',
        nationality: 'Turkish',
        date_of_birth: '2000-01-01',
        student_email: 'student@example.edu',
        student_phone: '+905551112233',
        is_under_18: 0,
        contact_acknowledgement: { current_version: 'v1', accepted_current: true }
    };
    const api = {
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(fields) { Object.assign(application, fields); return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };
    await initializeApplicationWizard(root, api);

    assert.ok(root.querySelector('[name="transition_foreign_id"]'));
    assert.equal(root.querySelector('[name="transition_change_province"]'), null);
    assert.equal(root.querySelector('[name="address_evidence_type"]'), null);

    root.querySelector('[name="transition_foreign_id"]').value = '99123456789';
    root.querySelector('[name="transition_card_serial"]').value = 'A12';
    const cardNumber = root.querySelector('[name="transition_card_number"]');
    cardNumber.value = '123456';
    cardNumber.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));

    const provinceRadios = [...root.querySelectorAll('input[type="radio"][name="transition_change_province"]')];
    assert.deepEqual(provinceRadios.map((r) => r.value), ['yes', 'no']);
    assert.equal(root.querySelector('[name="transition_contact_preference"]'), null);

    provinceRadios[1].checked = true;
    provinceRadios[1].dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    const contactRadios = [...root.querySelectorAll('input[type="radio"][name="transition_contact_preference"]')];
    assert.deepEqual(contactRadios.map((r) => r.value), ['email', 'phone']);
    assert.equal(root.querySelector('[name="address_evidence_type"]'), null);

    contactRadios[0].checked = true;
    contactRadios[0].dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.ok(root.querySelector('[name="address_evidence_type"]'));
    document.defaultView.close();
});

test('step 2 documents mounts the bulk drag-and-drop component at the top', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    await submitWizard(root);

    assert.equal(state.step, 2);
    const form = root.querySelector('#application-step-form');
    const mount = form.querySelector('[data-bulk-document-drop]');
    assert.ok(mount);
    assert.equal(form.firstElementChild, mount);
    assert.ok(mount.querySelector('section.bulk-drop[data-bulk-document-drop="true"]'));
    document.defaultView.close();
});

test('ordinary per-slot upload refreshes progress bar, readiness summary, issue links, and Continue button without clearing bulk-drop items', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    const window = document.defaultView;
    let requirements = createFingerprintRequirements();
    let releasePut = null;
    let releaseFinalize = null;
    api.readCurrentStudentDocumentRequirements = async () => ({
        requirements: requirements.map((entry) => ({ ...entry }))
    });
    api.createStudentDocumentUploadIntent = async (code) => ({
        upload: { intent_id: `intent-${code}`, method: 'PUT', url: 'https://r2.invalid', required_headers: {} }
    });
    api.putStudentDocumentDirect = (upload, file, options) => {
        options.onProgress(65);
        return new Promise((resolve) => { releasePut = resolve; });
    };
    api.finalizeStudentDocumentUpload = (intentId) => {
        const code = intentId.replace('intent-', '');
        return new Promise((resolve) => {
            releaseFinalize = () => {
                requirements = requirements.map((entry) => (
                    entry.code === code
                        ? {
                            ...entry,
                            filename: `${code}.pdf`,
                            upload_status: 'finalized',
                            revision_number: 1,
                            revision_status: 'submitted',
                            scan_status: 'pending'
                        }
                        : entry
                ));
                resolve({ code, revision_number: 1 });
            };
        });
    };

    await submitWizard(root);
    assert.equal(state.step, 2);

    const bulkZone = root.querySelector('[data-bulk-document-drop] [data-drop-zone]');
    const dropEvent = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, 'dataTransfer', {
        value: { files: [new window.File([new Uint8Array([1, 2, 3])], 'queued-photo.jpg', { type: 'image/jpeg' })] }
    });
    bulkZone.dispatchEvent(dropEvent);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);

    const readContinueButton = () => root.querySelector('#application-step-form button[type="submit"]');
    const readReadinessText = () => root.querySelector('[data-document-readiness]').textContent;
    const readIssueTargets = () => [...root.querySelectorAll('[data-document-readiness] [data-action="focus-document"]')]
        .map((link) => link.dataset.targetDocument);

    assert.equal(readContinueButton().disabled, true);
    assert.match(readReadinessText(), /0 tanesi yüklendi/u);
    assert.deepEqual(readIssueTargets(), ['passport', 'residence_card']);

    const passportInput = root.querySelector('[data-document-code="passport"] input[type="file"]');
    Object.defineProperty(passportInput, 'files', {
        configurable: true,
        value: [new window.File(['pdf'], 'passport.pdf', { type: 'application/pdf' })]
    });
    passportInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.uploads.passport.state, 'uploading');
    assert.equal(root.querySelector('[data-document-code="passport"] progress')?.getAttribute('aria-valuenow'), '65');
    assert.equal(readContinueButton().disabled, true);
    assert.deepEqual(readIssueTargets(), ['passport', 'residence_card']);

    releasePut();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.uploads.passport.state, 'verifying');
    assert.equal(root.querySelector('[data-document-code="passport"] progress'), null);
    assert.equal(root.querySelector('[data-document-code="passport"] .document-upload-status').dataset.status, 'pending');
    assert.equal(readContinueButton().disabled, true);
    assert.deepEqual(readIssueTargets(), ['passport', 'residence_card']);

    releaseFinalize();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.uploads.passport.state, 'complete');
    assert.equal(root.querySelector('[data-document-code="passport"] .document-upload-status').dataset.status, 'success');
    assert.match(readReadinessText(), /1 tanesi yüklendi/u);
    assert.deepEqual(readIssueTargets(), ['residence_card']);
    assert.equal(readContinueButton().disabled, true);
    assert.equal(root.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);

    const cardInput = root.querySelector('[data-document-code="residence_card"] input[type="file"]');
    Object.defineProperty(cardInput, 'files', {
        configurable: true,
        value: [new window.File(['pdf'], 'residence_card.pdf', { type: 'application/pdf' })]
    });
    cardInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    releasePut();
    await new Promise((resolve) => setImmediate(resolve));
    releaseFinalize();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(state.uploads.residence_card.state, 'complete');
    assert.match(readReadinessText(), /2 tanesi yüklendi/u);
    assert.deepEqual(readIssueTargets(), []);
    assert.equal(root.querySelector('[data-document-readiness] [data-i18n="documentContinueBlocked"]'), null);
    assert.equal(readContinueButton().disabled, false);
    assert.equal(root.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);

    window.close();
});

test('getReviewReadiness maps missing fields, documents, and declaration to the 4-step indexes', () => {
    const readiness = getReviewReadiness({
        application_type: 'initial',
        student_number: '',
        first_name: '',
        last_name: 'Yılmaz',
        passport_number: '',
        nationality: 'Turkish',
        date_of_birth: '',
        student_email: '',
        student_phone: '',
        address_evidence_type: null,
        is_under_18: null,
        fingerprint_status: null,
        contact_acknowledgement: { accepted_current: false },
        declaration: { accepted_current: false }
    }, [{ code: 'passport', required: true, label_key: 'documentPassport', upload_status: null }]);

    assert.equal(readiness.canSubmit, false);
    const byKey = Object.fromEntries(readiness.issues.map((issue) => [issue.messageKey || issue.kind, issue.step]));
    assert.equal(byKey.studentNumber, 0);
    assert.equal(byKey.firstName, 0);
    assert.equal(byKey.passportNumber, 0);
    assert.equal(byKey.dateOfBirth, 0);
    assert.equal(byKey.email, 0);
    assert.equal(byKey.phone, 0);
    assert.equal(byKey.contactResponsibilityAcknowledgement, 0);
    assert.equal(byKey.addressEvidenceQuestion, 1);
    assert.equal(byKey.fingerprintQuestion, 1);
    assert.equal(byKey.documentPassport, 2);
    assert.equal(byKey.declaration, 3);
});

test('legacy 5-step drafts map onto the correct 4-step indexes on resume', async () => {
    assert.equal(mapLegacyStepIndex(0), 0);
    assert.equal(mapLegacyStepIndex(1), 1);
    assert.equal(mapLegacyStepIndex(2), 2);
    assert.equal(mapLegacyStepIndex(3), 3);
    assert.equal(mapLegacyStepIndex(4), 3);
    assert.equal(mapLegacyStepIndex(null), null);

    // Case 1: old draft stopped after old step 0 (ack accepted, identity fields still empty) -> lands on step 0.
    {
        const { document, root } = createRoot();
        const state = await initializeApplicationWizard(root, {
            async readCurrentApplication() {
                return {
                    status: 'draft', student_number: 'OLD-0', student_email: 'a@b.tr', student_phone: '+905551112233',
                    application_type: 'initial', contact_acknowledgement: { accepted_current: true }
                };
            },
            async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
        });
        assert.equal(state.step, 0);
        document.defaultView.close();
    }

    // Case 2: old draft with explicit wizard_step=4 (old Review) -> lands on step 3.
    {
        const { document, root } = createRoot();
        const state = await initializeApplicationWizard(root, {
            async readCurrentApplication() {
                return {
                    status: 'draft', wizard_step: 4, student_number: 'OLD-4',
                    first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P1', nationality: 'Turkish', date_of_birth: '2000-01-01',
                    student_email: 'a@b.tr', student_phone: '+905551112233', application_type: 'initial',
                    contact_acknowledgement: { accepted_current: true },
                    declaration: { current_version: 'ack-v1', accepted_current: true }
                };
            },
            async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
        });
        assert.equal(state.step, 3);
        document.defaultView.close();
    }

    // Case 3: old draft with accepted declaration (no explicit step stored) -> lands on step 3.
    {
        const { document, root } = createRoot();
        const state = await initializeApplicationWizard(root, {
            async readCurrentApplication() {
                return {
                    status: 'draft', student_number: 'OLD-DECL',
                    first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P1', nationality: 'Turkish', date_of_birth: '2000-01-01',
                    student_email: 'a@b.tr', student_phone: '+905551112233', application_type: 'initial',
                    contact_acknowledgement: { accepted_current: true },
                    declaration: { current_version: 'ack-v1', accepted_current: true }
                };
            },
            async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
        });
        assert.equal(state.step, 3);
        document.defaultView.close();
    }

    // Case 4: old draft resumed at explicit old step 1 without identity fields -> lands on step 0 and saves identity via draft update.
    {
        const { document, root } = createRoot();
        const application = {
            status: 'draft', wizard_step: 1, lock_version: 2, student_number: 'OLD-STEP1-EMPTY',
            student_email: 'a@b.tr', student_phone: '+905551112233', application_type: 'initial',
            contact_acknowledgement: { current_version: 'v1', accepted_current: true }
        };
        const updatePatches = [];
        const state = await initializeApplicationWizard(root, {
            async readCurrentApplication() { return { ...application }; },
            async updateCurrentApplication(patch) {
                updatePatches.push(patch);
                Object.assign(application, patch, { lock_version: (application.lock_version || 0) + 1 });
                return { ...application };
            },
            async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
        });
        assert.equal(state.step, 0);
        fillRequiredIdentityFields(root);
        await submitWizard(root);
        assert.equal(state.step, 1);
        assert.equal(updatePatches.length, 1);
        assert.equal(updatePatches[0].first_name, 'Ayşe');
        assert.equal(updatePatches[0].date_of_birth, '2000-01-01');
        document.defaultView.close();
    }

    // Case 5: old draft resumed at explicit old step 1 with complete identity fields -> lands on step 1 and saves via draft update.
    {
        const { document, root } = createRoot();
        const application = {
            status: 'draft', wizard_step: 1, lock_version: 3, student_number: 'OLD-STEP1-FULL',
            first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P1', nationality: 'Turkish', date_of_birth: '2000-01-01',
            is_under_18: 0, student_email: 'a@b.tr', student_phone: '+905551112233', application_type: 'initial',
            contact_acknowledgement: { current_version: 'v1', accepted_current: true }
        };
        const updatePatches = [];
        const state = await initializeApplicationWizard(root, {
            async readCurrentApplication() { return { ...application }; },
            async updateCurrentApplication(patch) {
                updatePatches.push(patch);
                Object.assign(application, patch, { lock_version: (application.lock_version || 0) + 1 });
                return { ...application };
            },
            async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
        });
        assert.equal(state.step, 1);
        const rental = root.querySelector('input[type="radio"][name="address_evidence_type"][value="rental_contract"]');
        rental.checked = true;
        rental.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
        const registered = root.querySelector('input[type="radio"][name="fingerprint_status"][value="registered"]');
        registered.checked = true;
        registered.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
        root.querySelector('[name="fingerprint_code"]').value = 'FP-OLD-1';
        await submitWizard(root);
        assert.equal(state.step, 2);
        assert.equal(application.address_evidence_type, 'rental_contract');
        assert.equal(application.fingerprint_code, 'FP-OLD-1');
        assert.equal(application.first_name, 'Ayşe');
        assert.ok(updatePatches.some((patch) => patch.fingerprint_code === 'FP-OLD-1'));
        document.defaultView.close();
    }
});

test('draft creation payload keeps exact 5 keys and saves step 0 identity fields via draft update after draft exists', async () => {
    const { document, root } = createRoot();
    const callOrder = [];
    let draftPayload = null;
    const updatePayloads = [];
    let application = null;
    const api = {
        async readCurrentApplication() { throw Object.assign(new Error('No session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); },
        async createApplicationDraft(payload) {
            callOrder.push('create');
            draftPayload = payload;
            application = {
                id: 'draft-keys-1',
                lock_version: 1,
                status: 'draft',
                student_number: payload.student_number,
                application_type: payload.application_type,
                student_email: payload.email,
                student_phone: payload.phone,
                contact_acknowledgement: { current_version: 'v1', accepted_current: false }
            };
            return { ...application };
        },
        async acceptCurrentContactAcknowledgement(version) {
            callOrder.push('ack');
            application.lock_version = 2;
            application.contact_acknowledgement.accepted_current = true;
            return { ...application };
        },
        async autosaveCurrentApplication(payload) {
            callOrder.push('autosave');
            updatePayloads.push(payload);
            Object.assign(application, payload, { lock_version: application.lock_version + 1 });
            return { ...application };
        },
        async readCurrentStudentDocumentRequirements() { return { requirements: [] }; }
    };

    const state = await initializeApplicationWizard(root, api);
    root.querySelector('[name="student_number"]').value = 'S4-KEYS-1';
    fillRequiredIdentityFields(root);
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = 'keys@example.edu';
    root.querySelector('[data-phone-visible]').value = '+905551112233';
    root.querySelector('[name="contact_acknowledgement_accepted"]').checked = true;
    root.querySelector('[data-phone-visible]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    root.querySelector('[name="student_email"]').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    root.querySelector('[name="contact_acknowledgement_accepted"]').dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await submitWizard(root);

    assert.equal(state.step, 1);
    assert.deepEqual(callOrder, ['create', 'ack', 'autosave']);
    assert.deepEqual(Object.keys(draftPayload).sort(), [
        'application_type',
        'email',
        'phone',
        'privacy_notice_version',
        'student_number'
    ]);
    assert.equal(updatePayloads.length, 1);
    assert.equal(updatePayloads[0].lock_version, 2);
    assert.equal(updatePayloads[0].first_name, 'Ayşe');
    assert.equal(updatePayloads[0].last_name, 'Yılmaz');
    assert.equal(updatePayloads[0].passport_number, 'P123456');
    assert.equal(updatePayloads[0].nationality, 'Turkish');
    assert.equal(updatePayloads[0].date_of_birth, '2000-01-01');
    assert.equal(updatePayloads[0].is_under_18, false);
    document.defaultView.close();
});

test('remembers the furthest wizard step in sessionStorage per application and resumes only when prerequisites are valid', async () => {
    const storageMap = new Map();
    const mockSessionStorage = {
        getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
        setItem: (key, value) => { storageMap.set(key, String(value)); },
        removeItem: (key) => { storageMap.delete(key); }
    };
    const createRootWithSessionStorage = (storage = mockSessionStorage) => {
        const pair = createRoot();
        Object.defineProperty(pair.document.defaultView, 'sessionStorage', { value: storage, configurable: true });
        return pair;
    };

    const application = {
        id: 'app-resume-1',
        status: 'draft',
        application_type: 'initial',
        final_document_policy: 1,
        address_evidence_type: 'rental_contract',
        student_number: '20260011',
        first_name: 'Ayşe',
        last_name: 'Yılmaz',
        passport_number: 'P123456',
        nationality: 'Turkish',
        date_of_birth: '2000-01-01',
        student_email: 'ayse@example.edu',
        student_phone: '+905551112233',
        is_under_18: 0,
        fingerprint_status: 'registered',
        fingerprint_code: 'FP-100',
        contact_acknowledgement: { current_version: 'v1', accepted_current: true },
        declaration: { current_version: 'ack-v1', content_key: 'studentInformationAcknowledgement', accepted_current: false }
    };
    let passportReady = false;
    const api = {
        async readCurrentApplication() { return { ...application, contact_acknowledgement: { ...application.contact_acknowledgement }, declaration: { ...application.declaration } }; },
        async updateCurrentApplication(fields) { Object.assign(application, fields); return { ...application }; },
        async readCurrentStudentDocumentRequirements() {
            return {
                requirements: [{
                    code: 'passport',
                    required: true,
                    label_key: 'documentPassport',
                    description_key: 'documentPassportHelp',
                    accepted_media_types: ['application/pdf'],
                    max_byte_size: 1024,
                    filename: passportReady ? 'passport.pdf' : null,
                    upload_status: passportReady ? 'finalized' : null,
                    revision_number: passportReady ? 1 : null,
                    revision_status: passportReady ? 'submitted' : null,
                    scan_status: passportReady ? 'clean' : null
                }]
            };
        }
    };

    // Initial load lands on step 1; advancing to step 2 persists step 2 for this application
    const first = createRootWithSessionStorage();
    const state1 = await initializeApplicationWizard(first.root, api);
    assert.equal(state1.step, 1);
    await submitWizard(first.root);
    assert.equal(state1.step, 2);
    assert.equal(storageMap.get('itu-wizard-step:app-resume-1'), '2');
    first.document.defaultView.close();

    // Refreshing on Documents resumes directly to step 2
    const refreshedDocs = createRootWithSessionStorage();
    const state2 = await initializeApplicationWizard(refreshedDocs.root, api);
    assert.equal(state2.step, 2);
    refreshedDocs.document.defaultView.close();

    // Incomplete step-1 data falls back to step 1 even when sessionStorage says 2
    application.fingerprint_status = 'not_registered';
    application.fingerprint_code = null;
    const incompleteResidence = createRootWithSessionStorage();
    const stateIncompleteResidence = await initializeApplicationWizard(incompleteResidence.root, api);
    assert.equal(stateIncompleteResidence.step, 1);
    incompleteResidence.document.defaultView.close();
    application.fingerprint_status = 'registered';
    application.fingerprint_code = 'FP-100';

    // Incomplete identity/contact falls back to step 0 even when sessionStorage says 2
    application.passport_number = '';
    const incompleteIdentity = createRootWithSessionStorage();
    const stateIncompleteIdentity = await initializeApplicationWizard(incompleteIdentity.root, api);
    assert.equal(stateIncompleteIdentity.step, 0);
    incompleteIdentity.document.defaultView.close();
    application.passport_number = 'P123456';

    // Finalizing documents and advancing to Review persists step 3; refresh resumes to step 3
    passportReady = true;
    const toReview = createRootWithSessionStorage();
    const stateToReview = await initializeApplicationWizard(toReview.root, api);
    assert.equal(stateToReview.step, 2);
    await submitWizard(toReview.root);
    assert.equal(stateToReview.step, 3);
    assert.equal(storageMap.get('itu-wizard-step:app-resume-1'), '3');
    toReview.document.defaultView.close();

    const refreshedReview = createRootWithSessionStorage();
    const stateReview = await initializeApplicationWizard(refreshedReview.root, api);
    assert.equal(stateReview.step, 3);
    refreshedReview.document.defaultView.close();

    // If documents become incomplete while stored step is 3, refresh resumes to step 2 instead of step 3
    passportReady = false;
    const docsNotReady = createRootWithSessionStorage();
    const stateDocsNotReady = await initializeApplicationWizard(docsNotReady.root, api);
    assert.equal(stateDocsNotReady.step, 2);
    docsNotReady.document.defaultView.close();

    // A different application ID does not inherit app-resume-1's stored step
    application.id = 'app-resume-2';
    const otherApp = createRootWithSessionStorage();
    const stateOtherApp = await initializeApplicationWizard(otherApp.root, api);
    assert.equal(stateOtherApp.step, 1);
    otherApp.document.defaultView.close();

    // Broken sessionStorage is tolerated without errors
    const throwingStorage = {
        getItem() { throw new Error('blocked'); },
        setItem() { throw new Error('blocked'); },
        removeItem() { throw new Error('blocked'); }
    };
    const brokenStorageView = createRootWithSessionStorage(throwingStorage);
    const stateBrokenStorage = await initializeApplicationWizard(brokenStorageView.root, api);
    assert.equal(stateBrokenStorage.step, 1);
    brokenStorageView.document.defaultView.close();
});

test('document cards place status, filename, upload control, and secondary preview/delete actions inside .application-document-actions in order', async () => {
    const { document, root } = await createFingerprintWizard('registered', 'FP-A/42');
    await submitWizard(root);

    const card = root.querySelector('[data-document-code="passport"]');
    const actions = card.querySelector('.application-document-actions');
    assert.ok(actions);
    assert.equal(card.lastElementChild, actions);
    assert.equal(card.querySelector('h3').parentElement, card);
    assert.equal(card.querySelector('.requirement-badge').parentElement, card);

    const actionChildren = [...actions.children];
    assert.equal(actionChildren.length, 4);
    assert.ok(actionChildren[0].classList.contains('document-upload-status'));
    assert.ok(actionChildren[1].classList.contains('application-document-filename'));
    assert.ok(actionChildren[2].classList.contains('application-upload-control'));
    assert.ok(actionChildren[2].querySelector('small').classList.contains('application-upload-sr'));
    assert.ok(actionChildren[3].classList.contains('application-document-secondary-actions'));
    const secondaryChildren = [...actionChildren[3].children];
    assert.equal(secondaryChildren.length, 2);
    assert.equal(secondaryChildren[0].dataset.action, 'document-preview');
    assert.equal(secondaryChildren[1].dataset.action, 'document-delete');
    document.defaultView.close();
});

function recordScrollTargets(document) {
    const targets = [];
    document.defaultView.HTMLElement.prototype.scrollIntoView = function scrollIntoView(options) {
        targets.push({ className: this.className, block: options.block });
    };
    return targets;
}

test('opening a new application scrolls to its fields only after the privacy notice was acknowledged', async () => {
    for (const acknowledged of [true, false]) {
        const document = new JSDOM('<!doctype html><html lang="tr"><body><section></section></body></html>', { url: 'https://portal.example.test/basvuru/?new=1' }).window.document;
        const root = document.querySelector('section');
        const targets = recordScrollTargets(document);
        if (acknowledged) acknowledgePrivacyNotice(document.defaultView);
        await initializeApplicationWizard(root, {
            async readCurrentApplication() { throw Object.assign(new Error('No current session.'), { code: 'APPLICATION_SESSION_REQUIRED' }); }
        }, { startNewApplication: true });
        assert.deepEqual(targets, acknowledged ? [{ className: 'application-step-fields', block: 'start' }] : []);
        assert.ok(root.querySelector('.application-privacy-notice'), 'the notice stays on the page');
        assert.ok(root.querySelector('.application-privacy-notice > .soft-details-box > [data-privacy-notice]'), 'and opens softly');
        assert.equal(document.activeElement, document.body, 'no field is focused, so no phone keyboard opens');
        document.dispatchEvent(new document.defaultView.Event('public:locale-changed'));
        assert.equal(targets.length, acknowledged ? 1 : 0, 'later re-renders never move the page');
        document.defaultView.close();
    }
});

test('every step after the first has one way back, beside its heading, and nothing below its main button', async () => {
    const { document, root, state } = await createFingerprintWizard('registered', 'FP-A/42');
    const targets = recordScrollTargets(document);
    const readRow = () => {
        const row = root.querySelector('.application-step-heading');
        const wizard = root.querySelector('.application-wizard');
        assert.equal(wizard.lastElementChild.className, 'application-step-fields', 'nothing follows the step');
        assert.equal(root.querySelectorAll('[data-action="previous"]').length, state.step > 0 ? 1 : 0);
        const next = row.nextElementSibling.className;
        return { parts: [...row.children].map((element) => element.tagName), next };
    };
    assert.deepEqual(readRow(), { parts: ['BUTTON', 'H2'], next: 'application-step-fields' }, 'step 2');
    await advanceWizardToReview(root, state);
    assert.equal(state.step, 3);
    assert.deepEqual(readRow(), { parts: ['BUTTON', 'H2'], next: 'application-step-bar' }, 'step 4');
    for (const [step, target] of [[2, 'application-wizard'], [1, 'application-step-heading'], [0, 'application-step-heading']]) {
        targets.length = 0;
        const back = root.querySelector('[data-action="previous"]');
        assert.equal(back.textContent, 'Geri');
        assert.equal(back.type, 'button');
        back.click();
        assert.equal(state.step, step);
        assert.equal(targets[0].className, target);
        assert.equal(document.activeElement, root.querySelector('.application-step-heading h2'));
    }
    assert.deepEqual(readRow(), { parts: ['H2'], next: 'application-step-fields' }, 'step 1 has no way back');
    document.defaultView.close();
});

test('the second step scrolls to its heading right above the fields and focuses it, while an error keeps the focus on the error', async () => {
    const { document, root, state, api } = await createFingerprintWizard('registered', 'FP-A/42');
    root.querySelector('[data-action="previous"]').click();
    const targets = recordScrollTargets(document);
    await submitWizard(root);
    assert.equal(state.step, 1);
    assert.deepEqual(targets, [{ className: 'application-step-heading', block: 'start' }]);
    assert.equal(document.activeElement.tagName, 'H2');

    api.readCurrentStudentDocumentRequirements = async () => { throw Object.assign(new Error('Load failed.'), { code: 'SERVER_ERROR' }); };
    targets.length = 0;
    await submitWizard(root);
    assert.equal(state.step, 1);
    assert.equal(document.activeElement.getAttribute('role'), 'alert');
    assert.deepEqual(targets, []);
    document.defaultView.close();
});
