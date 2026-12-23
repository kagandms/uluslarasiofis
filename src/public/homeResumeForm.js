import { attachReferenceFormatting, formatApplicationReferenceInput, parseApplicationReference } from '../shared/applicationReference.js';

/**
 * Binds the dedicated existing-application access form to the owner-session API.
 * @param {{root?: Document, api: {accessApplicationWithReference: Function, lookupPhysicalApplicationTracking?: Function}, navigate?: (path: string) => void, getMessage: (key: string) => string}} options Page document and application API.
 * @returns {void} Handles owner access when the form is present.
 */
export function initHomeResumeForm({ root = document, api, navigate, getMessage }) {
    const form = root.getElementById('resume-application-form');
    if (!form) return;
    const referenceInput = form.elements.namedItem('resume_reference_number');
    const studentNumberInput = form.elements.namedItem('resume_student_number');
    const submitButton = form.querySelector('[type="submit"]');
    const feedback = form.querySelector('.resume-feedback');
    const goTo = navigate || ((path) => root.defaultView.location.assign(path));

    attachReferenceFormatting(referenceInput);

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        referenceInput.value = formatApplicationReferenceInput(referenceInput.value, { isComplete: true });
        const referenceNumber = referenceInput.value.trim();
        const studentNumber = studentNumberInput.value.trim();
        if (!referenceNumber || !studentNumber) return;
        submitButton.disabled = true;
        feedback.textContent = '';
        try {
            const application = await api.accessApplicationWithReference({
                reference_number: referenceNumber,
                student_number: studentNumber
            });
            goTo(application.status === 'draft' ? '/basvuru/' : '/basvurum/?view=current');
        } catch (error) {
            if (error?.status === 429 || error?.code === 'RATE_LIMITED') {
                feedback.textContent = getMessage('trackingLookupRateLimited');
            } else if (error?.status === 401 || error?.status === 404 || error?.code === 'INVALID_CREDENTIALS' || error?.code === 'INVALID_ACCESS_CREDENTIALS') {
                feedback.textContent = getMessage(await isInPersonReference(api, referenceNumber)
                    ? 'accessInPersonReference'
                    : 'accessInvalidCredentials');
            } else {
                feedback.textContent = getMessage('applicationLoadFailed');
            }
            submitButton.disabled = false;
        }
    });
}

// An in-person receipt code has the same format but no online draft to resume, so the student is sent to tracking.
async function isInPersonReference(api, referenceNumber) {
    if (parseApplicationReference(referenceNumber)?.kind !== 'dated') return false;
    try {
        return (await api.lookupPhysicalApplicationTracking(referenceNumber)).found === true;
    } catch {
        return false;
    }
}
