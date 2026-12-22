import { showToast } from '../ui/toastManager.js';
import { runOCR } from '../services/ocrService.js';
import {
    extractPassportDatesFromText,
    extractPassportMetadata,
    extractYoksisIdFromText,
    isValidYoksisId,
    parseDateValue,
    extractPassportPlaceOfBirth,
    extractPassportIssuingAuthority,
    extractPassportGender,
    getCountryIso3Code
} from '../utils/ykn-document-parser.js';
import { toLatinBirthPlace } from '../utils/ykn-latin-translit.js';
import { mergeApplyProfile, applyManualProfileChoices, normalizeProfileGender, normalizeProfileMaritalStatus } from '../utils/ykn-profile-state.js';
import { parseLastEntryDate } from '../utils/ykn-last-entry-date.js';
import { selectBestPassportOrientation } from '../utils/passport-orientation.js';
import {
    initPassportCropperModal,
    openPassportCropper,
    isPassportCropperOpen,
    appendPassportPages,
    replacePassportPages,
    setCropperSourceLoading,
    updateCropperSources,
    applyCropBox,
    submitCropperTransfer,
    setCropperDefaults,
    getCropperGender,
    selectCropperPage,
    reloadCropperPage,
    syncPassportCropperSilentState
} from '../ui/passportCropperModal.js';
import { scorePassportPageText } from '../utils/passportPageScore.js';
import { evaluatePassportPage } from '../services/passportDocumentGuard.js';
import { detectFaceCrop } from '../services/passportFaceCrop.js';
import { createYknAutoFlow } from './yknAutoFlow.js';
import { buildPdfJsDocumentOptions } from '../shared/pdfjs-options.js';
import {
    hasYknStudentContextChanged,
    isCurrentYknWorkflowResponse,
    isCurrentYknTransferResponse
} from '../utils/ykn-student-transition.js';

const PASSPORT_MAX_PAGES = 5;
const PASSPORT_MAX_OCR_PAGES = 2;
const PASSPORT_ORIENTATION_ANGLES = [0, 90, 180, 270];
const PASSPORT_ORIENTATION_SCORE_THRESHOLD = 45;
const PASSPORT_ORIENTATION_OCR_TIMEOUT_MS = 15_000;
const DOCUMENT_CACHE_MAX_ENTRIES = 8;
const YKN_AUTO_FLOW_STORAGE_KEY = 'ykn-auto-flow-v1';
// Arama, belge sorgusu ve form doğrulaması aynı istekte tamamlanır; YÖKSİS yavaşken yarıda kesilmemeli.
const YOKSIS_TRANSFER_TIMEOUT_MS = 90_000;
const DOCUMENT_QUERY_FAILED_CODE = 'YOKSIS_DOCUMENT_QUERY_FAILED';
const YKN_AUTO_RUN_PASSPORT_PATTERN = /^[A-Z0-9]{5,20}$/;
const AUTO_SOURCE_SWITCH_TIMEOUT_MS = 15_000;
const documentBytesCache = new Map();
const documentRequestKeys = new Map();

function formatYoksisFieldResults(fieldResults) {
    const labelsByStatus = new Map([
        ['verified', 'Doğrulandı'],
        ['missing', 'Eksik veya doğrulanamadı'],
        ['failed', 'Başarısız'],
        ['pending', 'Bekleniyor']
    ]);
    return Array.from(labelsByStatus, ([status, title]) => {
        const labels = (Array.isArray(fieldResults) ? fieldResults : [])
            .filter((field) => field.status === status)
            .map((field) => field.label);
        return labels.length ? `${title}: ${labels.join(', ')}` : '';
    }).filter(Boolean).join('. ');
}

function startYknUiTiming() {
    return globalThis.performance?.now?.() ?? Date.now();
}

function reportYknUiTiming(stage, startedAt, outcome = 'ok', requestId = undefined) {
    if (typeof window === 'undefined' || window.__YKN_DIAGNOSTICS_ENABLED__ !== true) return;
    const now = globalThis.performance?.now?.() ?? Date.now();
    console.info('[YKN_TIMING]', {
        stage,
        durationMs: Math.max(0, Math.round(now - startedAt)),
        outcome,
        ...(requestId ? { requestId } : {})
    });
}

function getDocumentCacheKey(documentKind, documentUrl) {
    return `${documentKind}:${String(documentUrl || '').trim()}`;
}

function cacheDocumentBytes(key, value) {
    if (!key || !value) return;
    if (documentBytesCache.has(key)) documentBytesCache.delete(key);
    documentBytesCache.set(key, value);
    while (documentBytesCache.size > DOCUMENT_CACHE_MAX_ENTRIES) {
        const oldestKey = documentBytesCache.keys().next().value;
        documentBytesCache.delete(oldestKey);
    }
}

function postAppMessage(payload) {
    const origin = (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null')
        ? window.location.origin
        : '*';
    window.postMessage(payload, origin);
}

function readProfileText(value) {
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function rotatePassportCanvas(sourceCanvas, rotation) {
    const isQuarterTurn = rotation === 90 || rotation === 270;
    const rotatedCanvas = document.createElement('canvas');
    rotatedCanvas.width = isQuarterTurn ? sourceCanvas.height : sourceCanvas.width;
    rotatedCanvas.height = isQuarterTurn ? sourceCanvas.width : sourceCanvas.height;
    const context = rotatedCanvas.getContext('2d');
    context.translate(rotatedCanvas.width / 2, rotatedCanvas.height / 2);
    context.rotate((rotation * Math.PI) / 180);
    context.drawImage(sourceCanvas, -sourceCanvas.width / 2, -sourceCanvas.height / 2);
    return rotatedCanvas;
}

async function readPassportPageWithOrientation(sourceCanvas, options, runOCR) {
    const candidates = [];
    const canvases = new Map([[0, sourceCanvas]]);

    for (const rotation of PASSPORT_ORIENTATION_ANGLES) {
        const canvas = rotation === 0 ? sourceCanvas : rotatePassportCanvas(sourceCanvas, rotation);
        canvases.set(rotation, canvas);
        try {
            const ocrResult = await Promise.race([
                runOCR(canvas, true, false, true),
                new Promise((_, reject) => setTimeout(
                    () => reject(new Error('Yön OCR zaman aşımı')),
                    PASSPORT_ORIENTATION_OCR_TIMEOUT_MS
                ))
            ]);
            const text = ocrResult?._rawText || '';
            candidates.push({
                rotation,
                score: scorePassportPageText(text, options.studentName, options.passportNo),
                text
            });
        } catch (error) {
            console.warn(`[YKN] Pasaport ${rotation}° OCR atlandı:`, error.message);
            candidates.push({ rotation, score: 0, text: '' });
        }

        const upright = candidates.find((candidate) => candidate.rotation === 0);
        if (rotation === 0 && upright?.score >= PASSPORT_ORIENTATION_SCORE_THRESHOLD) break;
    }

    const best = selectBestPassportOrientation(candidates);
    for (const [rotation, canvas] of canvases) {
        if (rotation !== 0 && rotation !== best.rotation) {
            canvas.width = 0;
            canvas.height = 0;
        }
    }
    return { ...best, canvas: canvases.get(best.rotation) || sourceCanvas };
}

async function imageToCanvas(imgSrc) {
    if (!imgSrc) return null;
    const image = new Image();
    image.src = imgSrc;
    await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('Görsel yüklenemedi'));
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return canvas;
}

function ensurePdfWorkerReady() {
    if (!window.pdfjsLib?.GlobalWorkerOptions?.workerSrc) {
        throw new Error('PDF okuyucu hazır değil. Sayfayı yenileyip tekrar deneyin.');
    }
}

function copyTextToClipboard(text) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => {
            fallbackCopyText(text);
        });
    } else {
        fallbackCopyText(text);
    }
}

function fallbackCopyText(text) {
    try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
    } catch (_) {}
}

async function extractPdfText(documentBytes) {
    if (!window.pdfjsLib) throw new Error('PDF okuyucu hazır değil.');
    ensurePdfWorkerReady();
    const pdf = await window.pdfjsLib.getDocument(buildPdfJsDocumentOptions({
        data: documentBytes,
        isEvalSupported: false
    })).promise;
    const pageTexts = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const textContent = await page.getTextContent();
        pageTexts.push(textContent.items.map((item) => item.str).join(' '));
    }
    return pageTexts.join('\n');
}

function decodeBase64ToBytes(base64) {
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

async function extractPdfTextWithOcr(documentBytes, maxPages = Infinity) {
    if (!window.pdfjsLib) throw new Error('PDF okuyucu hazır değil.');
    ensurePdfWorkerReady();
    const pdf = await window.pdfjsLib.getDocument(buildPdfJsDocumentOptions({
        data: documentBytes,
        isEvalSupported: false
    })).promise;
    const pageTexts = [];

    const pageLimit = Math.min(pdf.numPages, Number.isFinite(maxPages) ? maxPages : pdf.numPages);
    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        try {
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
            const ocrData = await runOCR(canvas, true, false, true);
            if (ocrData._rawText) pageTexts.push(ocrData._rawText);
        } finally {
            canvas.width = 0;
            canvas.height = 0;
        }
    }
    return pageTexts.join('\n');
}

async function extractImageTextWithOcr(documentBytes, contentType) {
    const imageUrl = URL.createObjectURL(new Blob([documentBytes], { type: contentType || 'image/jpeg' }));
    try {
        const image = new Image();
        image.src = imageUrl;
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('Pasaport görseli yüklenemedi.'));
        });
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext('2d').drawImage(image, 0, 0);
        const ocrData = await runOCR(canvas, true, false, true);
        return ocrData._rawText || '';
    } finally {
        URL.revokeObjectURL(imageUrl);
    }
}

const AFGHAN_ISSUING_AUTHORITY = 'KABUL CENTRAL PASSPORT DEPARTMENT (MOI)';

/**
 * Öğrencinin uyruk veya doğum ülkesi bilgisinin Afganistan olup olmadığını belirler.
 *
 * @param {{ uyruk?: string, dogumUlkesi?: string } | null | undefined} student - Öğrenci nesnesi.
 * @returns {boolean} Afganistan uyrukluysa true.
 */
export function isAfghanStudent(student) {
    const nationalityText = `${student?.uyruk || ''} ${student?.dogumUlkesi || ''}`.toUpperCase();
    return /AF[GĞ]H?AN/i.test(nationalityText) || /\bAFG\b/.test(nationalityText);
}

export function initYknManager() {
    const btnSearch = document.getElementById('btn-ykn-search');
    const inputPassport = document.getElementById('ykn-passport-input');
    const studentResult = document.getElementById('ykn-student-result');
    const studentName = document.getElementById('ykn-student-name');
    const statusContainer = document.getElementById('ykn-status-container');
    
    const proActions = document.getElementById('ykn-pro-actions');
    const btnReadAcceptance = document.getElementById('btn-read-acceptance');
    const btnCopy = document.getElementById('btn-copy');
    const btnCopyInfo = document.getElementById('btn-ykn-copy-info');
    const btnCopyLetter = document.getElementById('btn-ykn-copy-letter');
    const btnCropPhoto = document.getElementById('btn-ykn-crop-photo');
    const btnTransferYoksis = document.getElementById('btn-ykn-transfer-yoksis');
    const btnPasteYoksis = document.getElementById('btn-ykn-paste-yoksis');
    const btnOneClick = document.getElementById('btn-ykn-one-click');
    const extensionStatus = document.getElementById('ykn-extension-status');
    const extensionStatusTitle = document.getElementById('ykn-extension-status-title');
    const extensionStatusMessage = document.getElementById('ykn-extension-status-message');
    const btnExtensionDownload = document.getElementById('btn-ykn-extension-download');
    const btnExtensionRecheck = document.getElementById('btn-ykn-extension-recheck');
    const inputIssueDate = document.getElementById('ykn-issue-date');
    const inputExpiryDate = document.getElementById('ykn-expiry-date');
    const inputBirthPlace = document.getElementById('ykn-birth-place');
    const inputIssuingAuthority = document.getElementById('ykn-issuing-authority');
    const panelFields = document.getElementById('ykn-fields-panel');
    const badgeMissing = document.getElementById('ykn-missing-badge');
    const alertMissing = document.getElementById('ykn-missing-alert');
    const badgeIssueDate = document.getElementById('badge-issue-date');
    const badgeExpiryDate = document.getElementById('badge-expiry-date');
    const badgeBirthPlace = document.getElementById('badge-birth-place');
    const badgeAuthority = document.getElementById('badge-issuing-authority');
    const inputMotherName = document.getElementById('ykn-mother-name');
    const inputFatherName = document.getElementById('ykn-father-name');
    const inputBirthDate = document.getElementById('ykn-birth-date');
    const btnSyncYoksisFields = document.getElementById('btn-sync-yoksis-fields');
    const lastEntryPanel = document.getElementById('ykn-last-entry-panel');
    const inputLastEntryDate = document.getElementById('ykn-last-entry-date');
    const lastEntryError = document.getElementById('ykn-last-entry-error');
    const btnLastEntryContinue = document.getElementById('btn-ykn-last-entry-continue');

    try {
        initPassportCropperModal();
    } catch (err) {
        console.error('[YKN] initPassportCropperModal hatası:', err);
    }

    function formatDateForDisplay(isoDate) {
        if (!isoDate || typeof isoDate !== 'string') return '';
        const clean = isoDate.trim();
        const parts = clean.split(/[-/.]/);
        if (parts.length === 3 && parts[0].length === 4) {
            return `${parts[2]}.${parts[1]}.${parts[0]}`;
        }
        return clean;
    }

    function isValidDateString(str) {
        if (!str || typeof str !== 'string') return false;
        const clean = str.trim();
        const parts = clean.split(/[./-]/);
        if (parts.length !== 3) return false;
        let d, m, y;
        if (parts[0].length === 4) {
            y = parseInt(parts[0], 10);
            m = parseInt(parts[1], 10);
            d = parseInt(parts[2], 10);
        } else {
            d = parseInt(parts[0], 10);
            m = parseInt(parts[1], 10);
            y = parseInt(parts[2], 10);
        }
        if (isNaN(d) || isNaN(m) || isNaN(y)) return false;
        if (y < 1920 || y > 2050 || m < 1 || m > 12 || d < 1 || d > 31) return false;
        const dateObj = new Date(y, m - 1, d);
        return dateObj.getFullYear() === y && dateObj.getMonth() === m - 1 && dateObj.getDate() === d;
    }

    function updateMissingFieldsUI() {
        if (!panelFields) return;
        if (!currentStudentData) {
            panelFields.style.display = 'none';
            return;
        }
        panelFields.style.display = 'block';

        const issueVal = readProfileText(inputIssueDate?.value || currentStudentData.issueDate || '').trim();
        const expiryVal = readProfileText(inputExpiryDate?.value || currentStudentData.expiryDate || '').trim();
        const bpVal = readProfileText(inputBirthPlace?.value || currentStudentData.birthPlace || currentStudentData.dogumYeriAciklamasi || currentStudentData.dogumYeri || '').trim();
        const authVal = readProfileText(inputIssuingAuthority?.value || currentStudentData.issuingAuthority || currentStudentData.verenMakam || '').trim();

        const missing = [];
        if (!normalizeProfileGender(currentStudentData.cinsiyet)) missing.push('Cinsiyet (elle doğrulayın)');
        if (!normalizeProfileMaritalStatus(currentStudentData.medeniHali)) missing.push('Medeni Hali (elle doğrulayın)');

        function markField(inputEl, badgeEl, val, name) {
            const hasVal = Boolean(val);
            if (inputEl) {
                inputEl.style.borderColor = hasVal ? 'var(--border-color)' : '#f39c12';
                inputEl.style.backgroundColor = hasVal ? 'transparent' : 'rgba(243, 156, 18, 0.05)';
            }
            if (badgeEl) {
                if (hasVal) {
                    badgeEl.textContent = '✓ Dolu';
                    badgeEl.style.color = '#27ae60';
                    badgeEl.style.fontWeight = '600';
                } else {
                    badgeEl.textContent = '⚠️ Eksik';
                    badgeEl.style.color = '#e67e22';
                    badgeEl.style.fontWeight = '700';
                }
            }
            if (!hasVal) missing.push(name);
        }

        function markDateField(inputEl, badgeEl, val, name) {
            const valid = isValidDateString(val);
            if (inputEl) {
                inputEl.style.borderColor = valid ? 'var(--border-color)' : '#f39c12';
                inputEl.style.backgroundColor = valid ? 'transparent' : 'rgba(243, 156, 18, 0.05)';
            }
            if (badgeEl) {
                if (valid) {
                    badgeEl.textContent = '✓ Dolu';
                    badgeEl.style.color = '#27ae60';
                    badgeEl.style.fontWeight = '600';
                } else {
                    badgeEl.textContent = val ? '⚠️ Geçersiz Tarih' : '⚠️ Eksik';
                    badgeEl.style.color = '#e67e22';
                    badgeEl.style.fontWeight = '700';
                }
            }
            if (!valid) missing.push(name);
        }

        markDateField(inputIssueDate, badgeIssueDate, issueVal, 'Düzenleme Tarihi');
        markDateField(inputExpiryDate, badgeExpiryDate, expiryVal, 'Geçerlilik Tarihi');
        markField(inputBirthPlace, badgeBirthPlace, bpVal, 'Doğum Yeri');
        markField(inputIssuingAuthority, badgeAuthority, authVal, 'Veren Makam');

        if (badgeMissing) {
            if (missing.length > 0) {
                badgeMissing.textContent = `⚠️ ${missing.length} Eksik Alan`;
                badgeMissing.style.background = 'rgba(231, 76, 60, 0.12)';
                badgeMissing.style.color = '#e74c3c';
            } else {
                badgeMissing.textContent = '✓ Tüm Alanlar Hazır';
                badgeMissing.style.background = 'rgba(39, 174, 96, 0.12)';
                badgeMissing.style.color = '#27ae60';
            }
        }

        if (alertMissing) {
            if (missing.length > 0) {
                alertMissing.style.display = 'block';
                alertMissing.innerHTML = `⚠️ Pasaporttan bazı alanlar okunamadı: <strong>${missing.join(', ')}</strong>. Lütfen kutucuklara yazarak doldurun.`;
            } else {
                alertMissing.style.display = 'none';
            }
        }
    }

    function populateStudentFieldsToInputs(student) {
        if (!student || typeof student !== 'object') return;
        if (inputIssueDate && !inputIssueDate.value && student.issueDate) {
            inputIssueDate.value = formatDateForDisplay(student.issueDate);
        }
        if (inputExpiryDate && !inputExpiryDate.value && student.expiryDate) {
            inputExpiryDate.value = formatDateForDisplay(student.expiryDate);
        }
        if (inputBirthPlace && !inputBirthPlace.value && (student.birthPlace || student.dogumYeriAciklamasi || student.dogumYeri)) {
            inputBirthPlace.value = readProfileText(student.birthPlace || student.dogumYeriAciklamasi || student.dogumYeri).toUpperCase();
        }
        if (inputIssuingAuthority && !inputIssuingAuthority.value && (student.issuingAuthority || student.verenMakam)) {
            inputIssuingAuthority.value = readProfileText(student.issuingAuthority || student.verenMakam).toUpperCase();
        }
        if (inputMotherName && !inputMotherName.value && student.anneAdi) {
            inputMotherName.value = student.anneAdi;
        }
        if (inputFatherName && !inputFatherName.value && student.babaAdi) {
            inputFatherName.value = student.babaAdi;
        }
        if (inputBirthDate && !inputBirthDate.value && (student.birthDate || student.dogumTarihi)) {
            inputBirthDate.value = formatDateForDisplay(student.birthDate || student.dogumTarihi);
        }
        const choices = [
            ['medeni', normalizeProfileMaritalStatus(student.medeniHali || student.medeniHal), ['bekar', 'evli'], ['Bekar', 'Evli'], student.maritalSource],
            ['cinsiyet', normalizeProfileGender(student.cinsiyet), ['erkek', 'kadin'], ['Erkek', 'Kadın'], student.genderSource]
        ];
        for (const [field, selected, ids, values, source] of choices) {
            ids.forEach((id, index) => {
                const radio = document.getElementById(`ykn-${field}-${id}`);
                if (!radio) return;
                radio.checked = selected === values[index];
                radio.disabled = source === 'apply';
            });
        }
        updateMissingFieldsUI();
    }

    function attachDateInputMask(input) {
        if (!input) return;
        input.addEventListener('input', () => {
            let raw = input.value;
            const endsWithSep = /[./\-\s]$/.test(raw);
            raw = raw.replace(/[./\-\s]{2,}/g, '.');

            const isoMatch = raw.trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
            if (isoMatch) {
                const [, y, m, d] = isoMatch;
                input.value = d.padStart(2, '0') + '.' + m.padStart(2, '0') + '.' + y;
            } else {
                const digits = raw.replace(/\D/g, '').slice(0, 8);
                let formatted = '';
                if (digits.length === 0) {
                    formatted = '';
                } else if (digits.length <= 2) {
                    formatted = digits + (digits.length === 2 && endsWithSep ? '.' : '');
                } else if (digits.length <= 4) {
                    formatted = digits.slice(0, 2) + '.' + digits.slice(2) + (digits.length === 4 && endsWithSep ? '.' : '');
                } else {
                    formatted = digits.slice(0, 2) + '.' + digits.slice(2, 4) + '.' + digits.slice(4);
                }
                if (input.value !== formatted) {
                    input.value = formatted;
                }
            }
            syncUserEnteredPassportDates();
        });
    }

    function syncUserEnteredPassportDates() {
        if (!currentStudentData) return;
        if (inputIssueDate && inputIssueDate.value.trim()) {
            const raw = inputIssueDate.value.trim();
            if (isValidDateString(raw)) {
                const parsed = parseDateValue(raw);
                currentStudentData.issueDate = parsed || raw;
            }
        }
        if (inputExpiryDate && inputExpiryDate.value.trim()) {
            const raw = inputExpiryDate.value.trim();
            if (isValidDateString(raw)) {
                const parsed = parseDateValue(raw);
                currentStudentData.expiryDate = parsed || raw;
            }
        }
        if (inputBirthPlace && inputBirthPlace.value.trim()) {
            const bp = inputBirthPlace.value.trim().toUpperCase();
            currentStudentData.birthPlace = bp;
            currentStudentData.dogumYeri = bp;
            currentStudentData.dogumYeriAciklamasi = bp;
        }
        if (inputIssuingAuthority && inputIssuingAuthority.value.trim()) {
            const auth = inputIssuingAuthority.value.trim().toUpperCase();
            currentStudentData.issuingAuthority = auth;
            currentStudentData.verenMakam = auth;
        }
        if (inputMotherName && inputMotherName.value.trim()) {
            currentStudentData.anneAdi = inputMotherName.value.trim().toUpperCase();
        }
        if (inputFatherName && inputFatherName.value.trim()) {
            currentStudentData.babaAdi = inputFatherName.value.trim().toUpperCase();
        }
        if (inputBirthDate && inputBirthDate.value.trim()) {
            const raw = inputBirthDate.value.trim();
            if (isValidDateString(raw)) {
                const parsed = parseDateValue(raw);
                currentStudentData.birthDate = parsed || raw;
                currentStudentData.dogumTarihi = currentStudentData.birthDate;
            }
        }
        const selectedValue = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value || '';
        currentStudentData = applyManualProfileChoices(currentStudentData, {
            cinsiyet: selectedValue('ykn-cinsiyet'),
            medeniHali: selectedValue('ykn-medeni-hal')
        });
        updateMissingFieldsUI();
    }

    function waitForStudentDocuments(timeoutMs = 6000) {
        if (currentStudentData?.documentsReady || currentStudentData?.yoksisId) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            const start = Date.now();
            const check = setInterval(() => {
                if (currentStudentData?.documentsReady || currentStudentData?.yoksisId || Date.now() - start >= timeoutMs) {
                    clearInterval(check);
                    resolve(Boolean(currentStudentData?.documentsReady || currentStudentData?.yoksisId));
                }
            }, 100);
        });
    }

    async function startManualYoksisFillAfterCrop({ isDateResubmitted = false } = {}) {
        const retryWithDate = () => void startManualYoksisFillAfterCrop({ isDateResubmitted: true });
        let queryError = 'YÖKSİS belge sorgusu tamamlanmadı. Tarihi kontrol edip yeniden deneyin.';
        if (hasDocumentQueryFailed && !isDateResubmitted) {
            addStatus('YÖKSİS’e aktarım durduruldu: belge sorgusu tamamlanmadı.', 'warning');
            requestLastEntryDate(retryWithDate, queryError);
            return;
        }
        const hasBoundTarget = Number.isInteger(currentStudentData?.yoksisTabId)
            && typeof currentStudentData?.yoksisTabUrl === 'string'
            && Boolean(currentStudentData.yoksisTabUrl);
        const needsPreparation = isDateResubmitted
            || (currentStudentData?.yoksisReady !== true && !hasBoundTarget && !activeTransferRequestId);
        if (needsPreparation && currentStudentData?.yoksisId) {
            if (!lastEntryDate) {
                requestLastEntryDate(() => void startManualYoksisFillAfterCrop());
                return;
            }
            addStatus('YÖKSİS formu hazırlanıyor: kabul kodu aratılıyor...', 'info');
            showToast('YÖKSİS formu hazırlanıyor...', 'info');
            const prepRequestId = createRequestId('auto-yoksis-prep');
            activeTransferRequestId = prepRequestId;
            try {
                const preparation = await postExtensionRequest('TRANSFER_TO_YOKSIS', {
                    data: getYoksisTransportData(currentStudentData),
                    kabulId: currentStudentData.yoksisId,
                    lastEntryDate,
                    waitForForm: true,
                    requestId: prepRequestId
                }, YOKSIS_TRANSFER_TIMEOUT_MS);
                // Bu arada başka öğrenci arandıysa veya yeni aktarım başladıysa eski yanıt yeni öğrenciye uygulanmaz.
                if (activeTransferRequestId !== prepRequestId) return;
                if (preparation?.code === DOCUMENT_QUERY_FAILED_CODE) {
                    hasDocumentQueryFailed = true;
                    queryError = preparation.error || queryError;
                } else if (preparation?.success) {
                    hasDocumentQueryFailed = false;
                }
                if (preparation?.success && bindYoksisTarget(preparation)) {
                    currentStudentData.yoksisReady = preparation.formReady === true;
                    currentStudentData.yoksisManualOverrideAvailable = preparation.formReady !== true;
                }
            } catch (prepErr) {
                if (activeTransferRequestId !== prepRequestId) return;
                console.warn('[YKN] YÖKSİS kabul kodu otomatik arama uyarısı:', prepErr);
            }
            if (hasDocumentQueryFailed) {
                activeTransferRequestId = null;
                requestLastEntryDate(retryWithDate, queryError);
                return;
            }
        }

        if (!beginButtonAction('paste-yoksis', btnPasteYoksis, 30_000, () => {
            setWorkflowStepStatus(4, 'error');
            addStatus('YÖKSİS formu doldurma yanıt vermedi. Tekrar deneyebilirsiniz.', 'error');
            showToast('YÖKSİS formu yanıt vermedi.', 'error');
        })) return;

        activeSearchRequestId = createRequestId();
        syncUserEnteredPassportDates();
        const manualOverrideConfirmed = isManualYoksisOverrideAvailable();
        addStatus('Fotoğraf onaylandı. Öğrenci bilgileri ve fotoğraf YÖKSİS’e aktarılıyor...', 'info');
        showToast('Tüm bilgiler YÖKSİS’e aktarılıyor...', 'info');

        postAppMessage({
            source: 'WEB_APP',
            payload: {
                action: 'FILL_YOKSIS_FORM',
                data: getYoksisTransportData(currentStudentData),
                manualOverrideConfirmed,
                requestId: activeSearchRequestId
            }
        });
    }

    function isTurkmenStudent(student) {
        const nationalityText = `${student?.uyruk || ''} ${student?.dogumUlkesi || ''}`.toUpperCase();
        return nationalityText.includes('TÜRKMEN') || nationalityText.includes('TURKMEN') || nationalityText.includes('TKM');
    }

    function isPakistaniStudent(student) {
        const nationalityText = `${student?.uyruk || ''} ${student?.dogumUlkesi || ''}`.toUpperCase();
        return nationalityText.includes('PAKİSTAN') || nationalityText.includes('PAKISTAN') || nationalityText.includes('PAK');
    }

    function getCountryAuthorityFallback(student) {
        if (isTurkmenStudent(student)) return 'SMST';
        if (isPakistaniStudent(student)) return 'PAKISTAN';
        if (isAfghanStudent(student)) return AFGHAN_ISSUING_AUTHORITY;
        return getCountryIso3Code(student?.uyruk || student?.dogumUlkesi);
    }

    function hasCountryAuthorityFallback(student) {
        const countryCode = getCountryAuthorityFallback(student);
        return Boolean(
            countryCode &&
            student?.issuingAuthority === countryCode &&
            student?.verenMakam === countryCode
        );
    }

    function applyLatinBirthPlaceToStudent(
        student,
        rawBirthPlace,
        { forceUpdateInput = false, keys = ['birthPlace', 'dogumYeri', 'dogumYeriAciklamasi'] } = {}
    ) {
        if (!student || isTurkmenStudent(student) || isPakistaniStudent(student)) return;
        const rawText = readProfileText(rawBirthPlace);
        if (!rawText.trim()) return;

        const { value, needsManual } = toLatinBirthPlace(rawText);
        if (needsManual) {
            for (const key of keys) student[key] = '';
            if (inputBirthPlace && (forceUpdateInput || student === currentStudentData || inputBirthPlace.value.toUpperCase() === rawText.trim().toUpperCase())) {
                inputBirthPlace.value = '';
            }
            addStatus('Doğum yeri Latin harflerle elle yazılmalı.', 'info');
            updateMissingFieldsUI();
            return;
        }

        if (value && (forceUpdateInput || value !== rawText)) {
            for (const key of keys) student[key] = value;
            if (inputBirthPlace && (forceUpdateInput || student === currentStudentData || !inputBirthPlace.value || inputBirthPlace.value.toUpperCase() === rawText.trim().toUpperCase())) {
                inputBirthPlace.value = value;
            }
        }
    }

    function applyCountryDefaultsToStudent(student) {
        if (!student) return;
        const isTurkmen = isTurkmenStudent(student);
        if (isTurkmen) {
            student.dogumYeriAciklamasi = 'TKM';
            student.birthPlace = 'TKM';
            student.dogumYeri = 'TKM';
            if (inputBirthPlace) inputBirthPlace.value = 'TKM';

            // Türkmenistan pasaportlarında YÖKSİS için veren makam sabit olarak SMST'dir.
            student.verenMakam = 'SMST';
            student.issuingAuthority = 'SMST';
            if (inputIssuingAuthority) inputIssuingAuthority.value = 'SMST';
            return;
        }

        const isPakistani = isPakistaniStudent(student);
        if (isPakistani) {
            // Pakistan pasaportlarında YÖKSİS için veren makam sabit olarak PAKISTAN'dır.
            student.verenMakam = 'PAKISTAN';
            student.issuingAuthority = 'PAKISTAN';
            if (inputIssuingAuthority) inputIssuingAuthority.value = 'PAKISTAN';
            return;
        }

        if (isAfghanStudent(student)) {
            // Afganistan pasaportlarında YÖKSİS için veren makam sabit olarak KABUL CENTRAL PASSPORT DEPARTMENT (MOI)'dir.
            student.verenMakam = AFGHAN_ISSUING_AUTHORITY;
            student.issuingAuthority = AFGHAN_ISSUING_AUTHORITY;
            if (inputIssuingAuthority) inputIssuingAuthority.value = AFGHAN_ISSUING_AUTHORITY;
        } else {
            if (!student.verenMakam && !student.issuingAuthority) {
                const countryCode = getCountryIso3Code(student.uyruk || student.dogumUlkesi);
                if (countryCode) {
                    student.verenMakam = countryCode;
                    student.issuingAuthority = countryCode;
                }
            }
            if (inputIssuingAuthority && !inputIssuingAuthority.value && student.issuingAuthority) {
                inputIssuingAuthority.value = student.issuingAuthority;
            }
        }

        const existingBirthPlace = student.birthPlace || student.dogumYeriAciklamasi || student.dogumYeri;
        if (existingBirthPlace) {
            applyLatinBirthPlaceToStudent(student, existingBirthPlace);
        }
    }

    function copyStudentInfoToClipboard(student) {
        const data = student || currentStudentData;
        if (!data) return false;

        applyCountryDefaultsToStudent(data);

        const lines = [];
        if (data.fullName) lines.push(`Öğrenci: ${data.fullName}`);
        const passVal = data.pasaportNo || data.passportNo;
        if (passVal) lines.push(`Pasaport No: ${passVal}`);
        if (data.anneAdi) lines.push(`Anne Adı: ${data.anneAdi}`);
        if (data.babaAdi) lines.push(`Baba Adı: ${data.babaAdi}`);
        if (data.uyruk) lines.push(`Uyruk: ${data.uyruk}`);
        const birthPlace = data.dogumYeriAciklamasi || data.birthPlace || data.dogumYeri || data.dogumUlkesi;
        if (birthPlace) lines.push(`Doğum Yeri/Açıklaması: ${birthPlace}`);
        const authority = data.verenMakam || data.issuingAuthority;
        if (authority) lines.push(`Veren Makam: ${authority}`);
        if (data.issueDate) lines.push(`Düzenleme Tarihi: ${formatDateForDisplay(data.issueDate)}`);
        if (data.expiryDate) lines.push(`Geçerlilik Tarihi: ${formatDateForDisplay(data.expiryDate)}`);
        if (data.birthDate) lines.push(`Doğum Tarihi: ${formatDateForDisplay(data.birthDate)}`);
        if (data.cinsiyet) lines.push(`Cinsiyet: ${data.cinsiyet}`);

        const copyText = lines.join('\n');
        copyTextToClipboard(copyText);

        const details = [
            data.anneAdi ? `Anne: ${data.anneAdi}` : null,
            data.babaAdi ? `Baba: ${data.babaAdi}` : null,
            data.uyruk ? `Uyruk: ${data.uyruk}` : null,
            birthPlace ? `D.Yeri: ${birthPlace}` : null,
            authority ? `Makam: ${authority}` : null,
            data.issueDate ? `Düz.T: ${formatDateForDisplay(data.issueDate)}` : null,
            data.expiryDate ? `Geç.T: ${formatDateForDisplay(data.expiryDate)}` : null
        ].filter(Boolean).join(', ');

        addStatus(`Bilgiler başarıyla panoya kopyalandı (${details || 'Tüm alanlar'}).`, 'success');
        showToast('Öğrenci bilgileri panoya kopyalandı ve YÖKSİS için hazırlandı.', 'success');
        return true;
    }

    // UI Status Helper
    let lastStatusMsg = '';
    let lastStatusTime = 0;
    function addStatus(message, type = 'info') {
        if (!statusContainer) return;
        const nowMs = Date.now();
        if (message === lastStatusMsg && (nowMs - lastStatusTime) < 1500) {
            return;
        }
        lastStatusMsg = message;
        lastStatusTime = nowMs;

        const emptyEl = document.getElementById('ykn-status-empty');
        if (emptyEl) emptyEl.style.display = 'none';

        const item = document.createElement('div');
        item.className = `ykn-status-item is-${type}`;

        const now = new Date();
        const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

        const iconSvg = type === 'success'
            ? `<svg viewBox="0 0 24 24" width="14" height="14" stroke="var(--success)" stroke-width="2.5" fill="none" style="flex-shrink:0;margin-top:2px;"><polyline points="20 6 9 17 4 12"></polyline></svg>`
            : (type === 'error'
                ? `<svg viewBox="0 0 24 24" width="14" height="14" stroke="var(--danger)" stroke-width="2.5" fill="none" style="flex-shrink:0;margin-top:2px;"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`
                : `<svg viewBox="0 0 24 24" width="14" height="14" stroke="var(--accent)" stroke-width="2.5" fill="none" style="flex-shrink:0;margin-top:2px;"><circle cx="12" cy="12" r="3"></circle></svg>`);

        const contentDiv = document.createElement('div');
        contentDiv.style.cssText = 'flex: 1; display: flex; flex-direction: column; gap: 2px;';

        const textSpan = document.createElement('span');
        textSpan.className = 'ykn-status-text';
        textSpan.textContent = message;

        const timeSpan = document.createElement('span');
        timeSpan.className = 'ykn-status-time';
        timeSpan.style.cssText = 'font-size: 0.7rem; opacity: 0.6;';
        timeSpan.textContent = timeStr;

        contentDiv.appendChild(textSpan);
        contentDiv.appendChild(timeSpan);

        item.innerHTML = iconSvg;
        item.appendChild(contentDiv);
        statusContainer.appendChild(item);
        statusContainer.scrollTop = statusContainer.scrollHeight;

        const countBadge = document.getElementById('ykn-status-count');
        if (countBadge) {
            const total = statusContainer.querySelectorAll('.ykn-status-item').length;
            countBadge.textContent = `${total} Adım`;
        }
    }

    function clearStatus() {
        if (!statusContainer) return;
        statusContainer.innerHTML = '';
        const countBadge = document.getElementById('ykn-status-count');
        if (countBadge) countBadge.textContent = 'İşlemde';
    }

    let currentStudentData = null;
    let activeSearchRequestId = null;
    let activeTransferRequestId = null;
    let currentStudentRequestId = null;
    let searchTimeoutTimer = null;
    let extensionBridgeActive = false;
    let extensionCheckRequestId = null;
    let extensionCheckTimeoutTimer = null;
    let transferTimeoutTimer = null;
    let pasteTimeoutTimer = null;
    let oneClickTimeoutTimer = null;
    let oneClickWorkflow = null;
    let activeCropSourceUrl = '';
    let activeCropSourcePages = [];
    const oneClickTimingStarts = new Map();
    let shouldOpenCropperWhenReady = false;
    let shouldAutoTransferYoksisAfterAcceptance = false;
    let shouldAutoRunAcceptanceAfterSearch = false;
    let lastSearchedPassport = '';
    let shouldAutoRunCopyAfterSearch = false;
    const pendingDocumentReads = new Set();
    const cropSourceObjectUrls = new Set();
    const buttonActionTimers = new Map();
    let latestCropperPageIndex = 0;
    let isAutoRunSearchClick = false;
    let isSilentAutoRun = false;
    let pendingAutoSourceSwitch = null;
    const triedCropSourceUrls = new Set();
    let lastEntryDate = '';
    let continueAfterLastEntryDate = null;
    let hasDocumentQueryFailed = false;

    function setYknSilentMode(active) {
        isSilentAutoRun = Boolean(active);
        if (document.documentElement) {
            if (isSilentAutoRun) {
                document.documentElement.dataset.yknSilent = 'true';
            } else {
                delete document.documentElement.dataset.yknSilent;
            }
        }
        syncPassportCropperSilentState(isSilentAutoRun);
    }

    function revealYknWorkspaceView() {
        document.querySelector('button[data-workspace-view="ykn"]')?.click();
    }

    setYknSilentMode(false);

    function readAutoFlowEnabled() {
        try {
            const stored = window.localStorage?.getItem(YKN_AUTO_FLOW_STORAGE_KEY);
            if (stored === 'false' || stored === '0' || stored === 'off') return false;
            if (stored === 'true' || stored === '1' || stored === 'on') return true;
        } catch {
            // localStorage erişilemiyorsa varsayılan açık kalır.
        }
        return true;
    }

    function writeAutoFlowEnabled(enabled) {
        try {
            window.localStorage?.setItem(YKN_AUTO_FLOW_STORAGE_KEY, enabled ? 'true' : 'false');
        } catch {
            // localStorage yazılamıyorsa sessizce devam et.
        }
    }

    let autoFlowToggleInput = document.getElementById('ykn-auto-flow-toggle');
    const initialAutoFlowEnabled = readAutoFlowEnabled();
    if (!autoFlowToggleInput && inputPassport?.parentElement) {
        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'ykn-auto-flow-toggle';
        toggleLabel.setAttribute('for', 'ykn-auto-flow-toggle');
        toggleLabel.style.cssText = 'display: inline-flex; align-items: center; gap: 6px; font-size: 0.82rem; font-weight: 600; color: var(--text-primary); white-space: nowrap; cursor: pointer; user-select: none;';

        autoFlowToggleInput = document.createElement('input');
        autoFlowToggleInput.type = 'checkbox';
        autoFlowToggleInput.id = 'ykn-auto-flow-toggle';
        autoFlowToggleInput.checked = initialAutoFlowEnabled;
        autoFlowToggleInput.style.cssText = 'accent-color: var(--accent); cursor: pointer;';

        const toggleText = document.createElement('span');
        toggleText.textContent = 'Otomatik zincir';

        toggleLabel.appendChild(autoFlowToggleInput);
        toggleLabel.appendChild(toggleText);
        if (btnSearch && btnSearch.parentElement === inputPassport.parentElement) {
            inputPassport.parentElement.insertBefore(toggleLabel, btnSearch);
        } else {
            inputPassport.insertAdjacentElement('afterend', toggleLabel);
        }
    } else if (autoFlowToggleInput) {
        autoFlowToggleInput.checked = initialAutoFlowEnabled;
    }

    function isAutoFlowEnabled() {
        if (autoFlowToggleInput) {
            return Boolean(autoFlowToggleInput.checked);
        }
        return readAutoFlowEnabled();
    }

    function isOneClickRunning() {
        return oneClickWorkflow?.status === 'running';
    }

    function resolvePendingAutoSourceSwitch(result) {
        if (!pendingAutoSourceSwitch) return;
        const { resolve, timer } = pendingAutoSourceSwitch;
        clearTimeout(timer);
        pendingAutoSourceSwitch = null;
        resolve(Boolean(result));
    }

    function selectNextAutoCropSource() {
        const sources = Array.isArray(currentStudentData?.cropSources) ? currentStudentData.cropSources : [];
        if (activeCropSourceUrl) {
            triedCropSourceUrls.add(activeCropSourceUrl);
        }
        const nextSource = sources.find((source) => source?.url && !triedCropSourceUrls.has(source.url));
        if (!nextSource) {
            return Promise.resolve(false);
        }
        triedCropSourceUrls.add(nextSource.url);
        latestCropperPageIndex = 0;
        resolvePendingAutoSourceSwitch(false);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                if (pendingAutoSourceSwitch?.resolve === resolve) {
                    pendingAutoSourceSwitch = null;
                    resolve(false);
                }
            }, AUTO_SOURCE_SWITCH_TIMEOUT_MS);
            pendingAutoSourceSwitch = { resolve, timer };
            handleCropSourceSelection(nextSource);
        });
    }

    const autoFlowOcrTextCache = new Map();

    async function ensureAutoFlowPageText(page) {
        const existingText = typeof page?.text === 'string' ? page.text : '';
        if (existingText.trim()) return existingText;

        const dataUrl = typeof page?.dataUrl === 'string' ? page.dataUrl : '';
        if (!dataUrl) return '';
        if (autoFlowOcrTextCache.has(dataUrl)) {
            return autoFlowOcrTextCache.get(dataUrl);
        }

        let canvas = null;
        try {
            canvas = await imageToCanvas(dataUrl);
            if (!canvas) {
                autoFlowOcrTextCache.set(dataUrl, '');
                return '';
            }
            const ocrResult = await runOCR(canvas, true, false, true);
            const rawText = typeof ocrResult?._rawText === 'string' ? ocrResult._rawText : '';
            autoFlowOcrTextCache.set(dataUrl, rawText);
            return rawText;
        } catch {
            autoFlowOcrTextCache.set(dataUrl, '');
            return '';
        } finally {
            if (canvas) {
                canvas.width = 0;
                canvas.height = 0;
            }
        }
    }

    function getActiveCropPages() {
        return Array.isArray(activeCropSourcePages) && activeCropSourcePages.length > 0
            ? activeCropSourcePages
            : (currentStudentData?.passportPages || []);
    }

    async function rotateAutoFlowPage(pageIndex, rotation) {
        if (rotation !== 90 && rotation !== 180 && rotation !== 270) {
            return false;
        }
        const pages = getActiveCropPages();
        const page = Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < pages.length
            ? pages[pageIndex]
            : null;
        if (!page || typeof page.dataUrl !== 'string' || !page.dataUrl) {
            return false;
        }

        let sourceCanvas = null;
        let rotatedCanvas = null;
        try {
            sourceCanvas = await imageToCanvas(page.dataUrl);
            if (!sourceCanvas || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) {
                return false;
            }
            rotatedCanvas = rotatePassportCanvas(sourceCanvas, rotation);
            const rotatedDataUrl = rotatedCanvas.toDataURL('image/jpeg', 0.9);
            if (typeof rotatedDataUrl !== 'string' || !rotatedDataUrl) {
                return false;
            }
            page.dataUrl = rotatedDataUrl;
            page.rotate = 0;
            if (
                currentStudentData &&
                Array.isArray(currentStudentData.passportPages) &&
                currentStudentData.passportPages[pageIndex] === page &&
                currentStudentData.bestPassportPageIndex === pageIndex
            ) {
                currentStudentData.passportImageSrc = rotatedDataUrl;
            }
            const reloaded = await reloadCropperPage(pageIndex, rotatedDataUrl);
            return reloaded ? page : false;
        } catch {
            return false;
        } finally {
            if (rotatedCanvas) {
                rotatedCanvas.width = 0;
                rotatedCanvas.height = 0;
            }
            if (sourceCanvas) {
                sourceCanvas.width = 0;
                sourceCanvas.height = 0;
            }
        }
    }

    const autoFlow = createYknAutoFlow({
        enabled: isAutoFlowEnabled,
        click: (id) => {
            if (id === 'read-acceptance') {
                btnReadAcceptance?.click();
            } else if (id === 'copy') {
                btnCopy?.click();
            }
        },
        getPages: getActiveCropPages,
        getPageIndex: () => latestCropperPageIndex,
        selectPage: selectCropperPage,
        rotatePage: rotateAutoFlowPage,
        selectNextSource: selectNextAutoCropSource,
        detectFace: detectFaceCrop,
        evaluatePage: evaluatePassportPage,
        ensurePageText: ensureAutoFlowPageText,
        applyCrop: applyCropBox,
        setDefaults: setCropperDefaults,
        getGender: getCropperGender,
        submit: submitCropperTransfer,
        report: (message, level) => {
            addStatus(message, level);
            const flowState = level === 'success'
                ? 'DONE'
                : (level === 'error' ? 'STOPPED' : 'RUNNING');
            if (flowState === 'DONE') {
                setYknSilentMode(false);
            } else if (flowState === 'STOPPED') {
                const wasSilent = isSilentAutoRun;
                setYknSilentMode(false);
                if (wasSilent) {
                    revealYknWorkspaceView();
                }
            }
            window.dispatchEvent(new CustomEvent('ykn:auto-flow-status', {
                detail: {
                    state: flowState,
                    message,
                    level
                }
            }));
        }
    });

    if (autoFlowToggleInput) {
        autoFlowToggleInput.addEventListener('change', () => {
            const enabled = Boolean(autoFlowToggleInput.checked);
            writeAutoFlowEnabled(enabled);
            if (!enabled && autoFlow.isActive()) {
                autoFlow.cancel('Otomatik zincir kapatıldı.');
            }
        });
    }

    /**
     * YÖKSİS'e geçmeden önce Türkiye'ye son giriş tarihini ister. Tarih önerilmez; yalnızca
     * aynı öğrenci için personelin az önce yazdığı değer düzeltilebilsin diye kutuda kalır.
     */
    function requestLastEntryDate(onContinue, errorMessage = '') {
        continueAfterLastEntryDate = onContinue;
        const prompt = 'Türkiye’ye son giriş tarihini girip “Devam et” düğmesine basın.';
        if (lastEntryPanel) lastEntryPanel.hidden = false;
        if (lastEntryError) lastEntryError.textContent = errorMessage;
        if (btnReadAcceptance) {
            btnReadAcceptance.disabled = false;
            btnReadAcceptance.classList.remove('is-loading');
        }
        addStatus(prompt, 'info');
        if (autoFlow.isActive()) {
            window.dispatchEvent(new CustomEvent('ykn:auto-flow-status', {
                detail: { state: 'RUNNING', message: prompt, level: 'info' }
            }));
        }
        // Sessiz zincirde ekran gizli olabilir; tarih yalnızca burada girilebildiği için görünür yapılır.
        if (isSilentAutoRun) revealYknWorkspaceView();
        inputLastEntryDate?.focus();
    }

    /** Aranan numara Apply kaydındakinden farklıysa durur; yeniden aramak aynı kaydı getirir ve sonsuz döngü olur. */
    function stopForPassportMismatch(applyPassport) {
        const message = `Apply’daki pasaport numarası farklı: ${applyPassport}. Öğrenciyi kontrol edin; doğruysa bu numarayla yeniden arayın.`;
        if (autoFlow.isActive()) autoFlow.cancel(message);
        if (isSilentAutoRun) revealYknWorkspaceView();
        addStatus(message, 'error');
        showToast(message, 'error');
        inputPassport?.focus();
    }

    function resetLastEntryDate() {
        lastEntryDate = '';
        continueAfterLastEntryDate = null;
        hasDocumentQueryFailed = false;
        if (inputLastEntryDate) inputLastEntryDate.value = '';
        if (lastEntryError) lastEntryError.textContent = '';
        if (lastEntryPanel) lastEntryPanel.hidden = true;
    }

    function submitLastEntryDate() {
        if (!continueAfterLastEntryDate) return;
        const { iso, error } = parseLastEntryDate(inputLastEntryDate?.value);
        const enteredPassport = (inputPassport?.value || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
        const currentPassport = readProfileText(currentStudentData?.passportNo || currentStudentData?.pasaportNo || '')
            .replace(/[^A-Z0-9]/gi, '').toUpperCase();
        const isOtherStudent = !currentStudentData || Boolean(enteredPassport && currentPassport && enteredPassport !== currentPassport);
        const problem = isOtherStudent ? 'Pasaport numarası değişti. Önce öğrenciyi yeniden arayın.' : error;
        if (lastEntryError) lastEntryError.textContent = problem;
        if (problem) {
            inputLastEntryDate?.focus();
            return;
        }
        lastEntryDate = iso;
        const onContinue = continueAfterLastEntryDate;
        continueAfterLastEntryDate = null;
        if (lastEntryPanel) lastEntryPanel.hidden = true;
        onContinue();
    }

    function sendYoksisTransfer() {
        if (btnReadAcceptance) {
            btnReadAcceptance.disabled = true;
            btnReadAcceptance.classList.add('is-loading');
        }
        activeSearchRequestId = createRequestId();
        activeTransferRequestId = activeSearchRequestId;
        syncUserEnteredPassportDates();
        addStatus(`Kabul kodu YÖKSİS sekmesinde aranıyor: ${currentStudentData.yoksisId}`, 'info');
        postAppMessage({
            source: 'WEB_APP',
            payload: {
                action: 'TRANSFER_TO_YOKSIS',
                data: getYoksisTransportData(currentStudentData),
                lastEntryDate,
                requestId: activeSearchRequestId
            }
        });
    }

    const ONE_CLICK_STAGE = Object.freeze({
        ACCEPTANCE_READING: 'ACCEPTANCE_READING',
        YOKSIS_SEARCHING: 'YOKSIS_SEARCHING',
        APPLY_DATA_READING: 'APPLY_DATA_READING',
        PASSPORT_READING: 'PASSPORT_READING',
        CROPPER_WAITING: 'CROPPER_WAITING',
        YOKSIS_FILLING: 'YOKSIS_FILLING',
        COMPLETED: 'COMPLETED',
        FAILED: 'FAILED'
    });

    function createRequestId() {
        return 'ykn-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    }

    function clearExtensionCheckTimeout() {
        if (!extensionCheckTimeoutTimer) return;
        clearTimeout(extensionCheckTimeoutTimer);
        extensionCheckTimeoutTimer = null;
    }

    function showExtensionMissing() {
        if (!extensionStatus) return;
        extensionStatus.hidden = false;
        extensionStatus.classList.add('is-missing');
        extensionStatusTitle.textContent = 'YKN eklentisi kurulu değil';
        extensionStatusMessage.textContent = 'YÖKSİS ve Apply Topkapı aktarımını kullanmak için güncel YKN eklentisini indirip kurun.';
    }

    function markExtensionReady() {
        extensionBridgeActive = true;
        clearExtensionCheckTimeout();
        if (!extensionStatus) return;
        extensionStatus.hidden = true;
        extensionStatus.classList.remove('is-missing');
    }

    function requestExtensionCheck(requestId) {
        clearExtensionCheckTimeout();
        extensionBridgeActive = false;
        extensionCheckRequestId = requestId || createRequestId();
        postAppMessage({
            source: 'WEB_APP',
            payload: {
                action: 'PING',
                requestId: extensionCheckRequestId
            }
        });
        extensionCheckTimeoutTimer = setTimeout(() => {
            if (!extensionBridgeActive) showExtensionMissing();
        }, 1800);
    }

    function loadExtensionDownloadMetadata() {
        fetch('/downloads/ykn-eklentisi.json', { cache: 'no-store' })
            .then((response) => {
                if (!response.ok) throw new Error('Eklenti sürüm bilgisi alınamadı.');
                return response.json();
            })
            .then((metadata) => {
                if (!metadata || typeof metadata.downloadUrl !== 'string' || !metadata.downloadUrl.startsWith('/downloads/')) {
                    throw new Error('Eklenti indirme bağlantısı geçersiz.');
                }
                const cacheValue = metadata.fingerprint || metadata.version;
                const cacheKey = typeof cacheValue === 'string' ? `?v=${encodeURIComponent(cacheValue)}` : '';
                btnExtensionDownload.href = `${metadata.downloadUrl}${cacheKey}`;
                btnExtensionDownload.download = metadata.fileName || 'ykn-eklentisi.zip';
            })
            .catch(() => {
                btnExtensionDownload.href = '/downloads/ykn-eklentisi-latest.zip';
                btnExtensionDownload.download = 'ykn-eklentisi-latest.zip';
            });
    }

    function setSearchButtonLoading(loading) {
        if (!btnSearch) return;
        btnSearch.disabled = loading;
        if (loading) {
            if (!btnSearch.hasAttribute('data-original-html')) {
                btnSearch.setAttribute('data-original-html', btnSearch.innerHTML);
            }
            btnSearch.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none"><circle cx="12" cy="12" r="9" stroke-dasharray="28" stroke-dashoffset="10"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.8s" repeatCount="indefinite"/></circle></svg> Ara`;
        } else {
            const original = btnSearch.getAttribute('data-original-html');
            if (original) {
                btnSearch.innerHTML = original;
                btnSearch.removeAttribute('data-original-html');
            }
        }
    }

    function clearSearchTimeout() {
        if (searchTimeoutTimer) {
            clearTimeout(searchTimeoutTimer);
            searchTimeoutTimer = null;
        }
        setSearchButtonLoading(false);
    }

    function beginButtonAction(key, button, timeoutMs, onTimeout) {
        if (!button || buttonActionTimers.has(key)) return false;
        button.classList.add('is-loading');
        const timer = setTimeout(() => {
            buttonActionTimers.delete(key);
            button.classList.remove('is-loading');
            if (typeof onTimeout === 'function') onTimeout();
            updateWorkflowUI();
        }, timeoutMs);
        buttonActionTimers.set(key, timer);
        updateWorkflowUI();
        return true;
    }

    function finishButtonAction(key) {
        const timer = buttonActionTimers.get(key);
        if (timer) clearTimeout(timer);
        buttonActionTimers.delete(key);
        const buttonByKey = {
            'copy-letter': btnCopyLetter,
            'transfer-yoksis': btnTransferYoksis,
            'copy-info': btnCopyInfo,
            'paste-yoksis': btnPasteYoksis
        };
        const button = buttonByKey[key];
        if (button) button.classList.remove('is-loading');
        updateWorkflowUI();
    }

    function cancelButtonActions() {
        buttonActionTimers.forEach((timer) => clearTimeout(timer));
        buttonActionTimers.clear();
        [btnCopyLetter, btnTransferYoksis, btnCopyInfo, btnPasteYoksis]
            .filter(Boolean)
            .forEach((button) => button.classList.remove('is-loading'));
    }

    let currentWorkflowStep = 1;
    const completedWorkflowSteps = new Set();
    const workflowStepStatuses = new Map();

    function setWorkflowStepStatus(step, status) {
        workflowStepStatuses.set(step, status);
        if (status === 'success' || status === 'success_with_warnings') {
            completedWorkflowSteps.add(step);
        } else if (status === 'idle' || status === 'error' || status === 'partial') {
            completedWorkflowSteps.delete(step);
        }
        updateWorkflowUI();
    }

    function updateWorkflowUI(targetStep) {
        if (targetStep !== undefined) {
            currentWorkflowStep = targetStep;
        }

        // Adım tutarlılık güvencesi:
        // 3. adım (Bilgileri Kopyala) tamamlandıysa ve 4. adım henüz tamamlanmadıysa, aktif adım MUTLAKA 4 olmalıdır.
        // Bu sayede 4. buton asla kilitli (is-locked) görünmez.
        if (completedWorkflowSteps.has(3) && !completedWorkflowSteps.has(4)) {
            currentWorkflowStep = 4;
        } else if (completedWorkflowSteps.has(2) && !completedWorkflowSteps.has(3) && currentWorkflowStep < 3) {
            currentWorkflowStep = 3;
        } else if (completedWorkflowSteps.has(1) && !completedWorkflowSteps.has(2) && currentWorkflowStep < 2) {
            currentWorkflowStep = 2;
        }

        const stepButtons = [
            { el: btnCopyLetter, num: 1 },
            { el: btnTransferYoksis, num: 2 },
            { el: btnCopyInfo, num: 3 },
            { el: btnPasteYoksis, num: 4 }
        ];

        stepButtons.forEach(({ el, num }) => {
            if (!el) return;
            const isLoading = el.classList.contains('is-loading');
            const status = workflowStepStatuses.get(num);
            el.classList.remove('is-active', 'is-available', 'is-completed', 'is-partial', 'is-error');

            if (status === 'error') {
                el.classList.add('is-error');
            } else if (status === 'partial' || status === 'success_with_warnings') {
                el.classList.add('is-partial');
            } else if (completedWorkflowSteps.has(num)) {
                el.classList.add('is-completed');
            } else if (num === currentWorkflowStep) {
                el.classList.add('is-active');
            } else {
                el.classList.add('is-available');
            }

            // Sıra yalnızca görsel bir öneridir. Yalnızca aynı anda çalışan işlem kilitlenir.
            el.disabled = isLoading;
        });

        const stepIndicator = document.getElementById('ykn-step-indicator');
        if (stepIndicator) {
            if (completedWorkflowSteps.size >= 4 || currentWorkflowStep > 4) {
                stepIndicator.textContent = 'Tamamlandı ✔';
                stepIndicator.style.background = 'rgba(40, 167, 69, 0.14)';
                stepIndicator.style.color = 'var(--success)';
            } else {
                stepIndicator.textContent = `Adım ${Math.min(currentWorkflowStep, 4)} / 4`;
                stepIndicator.style.background = 'rgba(139, 0, 0, 0.08)';
                stepIndicator.style.color = 'var(--accent)';
            }
        }
    }

    function resetStudentActions() {
        document.querySelectorAll('input[name="ykn-cinsiyet"], input[name="ykn-medeni-hal"]').forEach((radio) => {
            radio.checked = false;
            radio.disabled = false;
        });
        clearOneClickTimeout();
        documentBytesCache.clear();
        cropSourceObjectUrls.forEach((url) => URL.revokeObjectURL(url));
        cropSourceObjectUrls.clear();
        activeCropSourceUrl = '';
        activeCropSourcePages = [];
        activeTransferRequestId = null;
        cancelButtonActions();
        resetLastEntryDate();
        oneClickWorkflow = null;
        if (pasteTimeoutTimer) {
            clearTimeout(pasteTimeoutTimer);
            pasteTimeoutTimer = null;
        }
        if (transferTimeoutTimer) {
            clearTimeout(transferTimeoutTimer);
            transferTimeoutTimer = null;
        }
        if (btnTransferYoksis) btnTransferYoksis.classList.remove('is-loading');
        if (btnPasteYoksis) btnPasteYoksis.classList.remove('is-loading');
        shouldOpenCropperWhenReady = false;
        pendingDocumentReads.clear();
        documentRequestKeys.clear();
        workflowStepStatuses.clear();
        completedWorkflowSteps.clear();
        oneClickTimingStarts.clear();
        currentWorkflowStep = 1;
        updateWorkflowUI(1);
        if (proActions) proActions.style.display = 'none';
        if (btnReadAcceptance) {
            btnReadAcceptance.disabled = false;
            btnReadAcceptance.classList.remove('is-loading');
        }
        if (btnCopy) {
            btnCopy.disabled = false;
            btnCopy.classList.remove('is-loading');
        }
        shouldAutoTransferYoksisAfterAcceptance = false;
        shouldAutoRunAcceptanceAfterSearch = false;
        shouldAutoRunCopyAfterSearch = false;
        if (btnCropPhoto) btnCropPhoto.style.display = 'none';
        if (inputIssueDate) inputIssueDate.value = '';
        if (inputExpiryDate) inputExpiryDate.value = '';
        if (inputBirthPlace) inputBirthPlace.value = '';
        if (inputIssuingAuthority) inputIssuingAuthority.value = '';
        if (inputMotherName) inputMotherName.value = '';
        if (inputFatherName) inputFatherName.value = '';
        if (inputBirthDate) inputBirthDate.value = '';
        if (panelFields) panelFields.style.display = 'none';
        if (alertMissing) alertMissing.style.display = 'none';
        setOneClickButtonMode('ready');
        if (btnOneClick) btnOneClick.style.display = 'none';
    }

    function prepareStudentContextForUpdate(incomingStudent, incomingRequestId) {
        const contextChanged = hasYknStudentContextChanged({
            currentStudent: currentStudentData,
            incomingStudent,
            currentRequestId: currentStudentRequestId,
            incomingRequestId
        });
        if (contextChanged) {
            resetStudentActions();
            currentStudentData = null;
        }
        if (incomingRequestId) currentStudentRequestId = incomingRequestId;
    }

    function updateStudentActions(studentData) {
        const hasStudent = Boolean(studentData && (studentData.fullName || studentData.passportNo));
        const documentsReady = Boolean(
            studentData?.documentsReady ||
            (studentData?.yoksisId && isValidYoksisId(studentData.yoksisId))
        );
        if (hasStudent) {
            populateStudentFieldsToInputs(studentData);
        } else if (panelFields) {
            panelFields.style.display = 'none';
        }
        if (proActions) {
            proActions.style.display = hasStudent ? 'flex' : 'none';
        }
        if (btnCropPhoto) {
            btnCropPhoto.style.display = hasStudent ? 'flex' : 'none';
        }
        if (btnOneClick && !oneClickWorkflow) {
            // Öğrenci satırı bulunduğu anda belge paneli henüz yüklenmemiş
            // olabiliyor. Tek Tıkı o aralıkta başlatmak kabul mektubu için
            // rastlantısal "bulunamadı" hatası üretiyordu.
            btnOneClick.style.display = hasStudent && documentsReady ? 'flex' : 'none';
        }

        // Kabul kodu önceden tespit edildiyse 1. adım tamamlandı kabul edilir ve 2. adıma geçilir
        if (studentData?.yoksisId && isValidYoksisId(studentData.yoksisId)) {
            completedWorkflowSteps.add(1);
            if (currentWorkflowStep <= 1) {
                currentWorkflowStep = 2;
            }
        }
        updateWorkflowUI();
    }

    function clearOneClickTimeout() {
        if (!oneClickTimeoutTimer) return;
        clearTimeout(oneClickTimeoutTimer);
        oneClickTimeoutTimer = null;
    }

    function isOneClickActive(stage) {
        return Boolean(
            oneClickWorkflow
            && oneClickWorkflow.status === 'running'
            && oneClickWorkflow.studentRequestId === currentStudentRequestId
            && (!stage || oneClickWorkflow.stage === stage)
        );
    }

    function setOneClickButtonMode(mode) {
        if (!btnOneClick) return;
        const isLoading = mode === 'loading';
        btnOneClick.disabled = isLoading;
        btnOneClick.classList.toggle('is-loading', isLoading);
        if (isLoading) {
            if (!btnOneClick.hasAttribute('data-original-html')) {
                btnOneClick.setAttribute('data-original-html', btnOneClick.innerHTML);
            }
            btnOneClick.textContent = 'Tek Tık çalışıyor...';
            return;
        }
        const original = btnOneClick.getAttribute('data-original-html');
        if (!original) return;
        btnOneClick.innerHTML = original;
        btnOneClick.removeAttribute('data-original-html');
    }

    function setOneClickStage(stage, message) {
        if (!oneClickWorkflow) return;
        oneClickWorkflow = { ...oneClickWorkflow, stage, status: 'running' };
        if (message) addStatus(message, 'info');
    }

    function armOneClickTimeout(stage, timeoutMs) {
        clearOneClickTimeout();
        oneClickTimeoutTimer = setTimeout(() => {
            if (!isOneClickActive(stage)) return;
            if (stage === ONE_CLICK_STAGE.YOKSIS_SEARCHING) {
                currentStudentData = {
                    ...currentStudentData,
                    yoksisReady: false,
                    yoksisManualOverrideAvailable: true
                };
                setWorkflowStepStatus(2, 'partial');
                addStatus('YÖKSİS tamamlandı bildirimi beklenmeden öğrenci bilgileri hazırlanarak devam ediliyor...', 'warning');
                startOneClickApplyData();
                return;
            }
            failOneClick('STAGE_TIMEOUT', `${stage} aşaması zamanında tamamlanmadı.`);
        }, timeoutMs);
    }

    // passportPages yalnızca portalın cropper önizlemesi içindir. İçindeki
    // canvas nesnesi structured-clone edilemez; bunu köprüye taşımak Tek Tık
    // akışını kabul kodu bulunduğu anda durduruyordu.
    function getYoksisTransportData(studentData) {
        if (!studentData) return studentData;
        const { passportPages, ...transportData } = studentData;
        delete transportData.cropSources;
        return transportData;
    }

    function bindYoksisTarget(response) {
        if (!Number.isInteger(response?.yoksisTabId) || typeof response.yoksisTabUrl !== 'string') {
            return false;
        }
        currentStudentData = {
            ...currentStudentData,
            yoksisTabId: response.yoksisTabId,
            yoksisTabUrl: response.yoksisTabUrl
        };
        return true;
    }

    function isManualYoksisOverrideAvailable() {
        // Intentional operator policy: explicit transfer buttons do not require the form-open signal.
        return true;
    }

    function confirmManualYoksisTransfer() {
        return window.confirm('YÖKSİS formu otomatik doğrulanamadı. YÖKSİS sekmesindeki öğrencinin bu başvuruya ait olduğunu kontrol edip bilgileri aktarmak istiyor musunuz?');
    }

    /** Belge sorgusu başarısızken YÖKSİS'te başka bir kayıt açık olabilir; personel öğrenciyi kontrol etmeden doldurulmaz. */
    function canFillYoksisForm() {
        return !hasDocumentQueryFailed || confirmManualYoksisTransfer();
    }

    function postOneClickMessage(action, data = {}) {
        const workflowId = oneClickWorkflow?.workflowId;
        if (!workflowId) return;
        oneClickTimingStarts.set(`${workflowId}:${action}`, startYknUiTiming());
        const safeData = data.data
            ? { ...data, data: getYoksisTransportData(data.data) }
            : data;
        postAppMessage({
            source: 'WEB_APP',
            payload: { action, ...safeData, workflowId, requestId: workflowId }
        });
    }

    function failOneClick(errorCode, message) {
        if (!oneClickWorkflow) return;
        clearOneClickTimeout();
        oneClickWorkflow = { ...oneClickWorkflow, status: 'failed', errorCode };
        setOneClickButtonMode('ready');
        addStatus(`Tek Tık başarısız (${errorCode}): ${message}`, 'error');
        showToast(message, 'error');
    }

    function openOneClickCropper() {
        if (!isOneClickActive()) return;
        const pages = activeCropSourcePages.length
            ? activeCropSourcePages
            : (currentStudentData?.passportPages || []);
        if (pages.length === 0) {
            failOneClick('PASSPORT_IMAGE_UNAVAILABLE', 'Pasaport fotoğrafı cropper için hazırlanamadı.');
            return;
        }
        clearOneClickTimeout();
        const passportStartedAt = oneClickTimingStarts.get(`${oneClickWorkflow.workflowId}:passport-document`);
        if (passportStartedAt !== undefined) {
            reportYknUiTiming('passport-document-preparation-until-cropper', passportStartedAt);
            oneClickTimingStarts.delete(`${oneClickWorkflow.workflowId}:passport-document`);
        }
        setOneClickStage(ONE_CLICK_STAGE.CROPPER_WAITING, 'Pasaport fotoğrafı hazır. Lütfen fotoğrafı kırpıp aktarımı onaylayın.');
        shouldOpenCropperWhenReady = false;
        if (isPassportCropperOpen()) return;
        const initialPageIndex = pages === currentStudentData?.passportPages
            ? (currentStudentData?.bestPassportPageIndex || 0)
            : 0;
        openPassportCropper({
            imageSrc: pages[initialPageIndex]?.dataUrl || pages[0]?.dataUrl || currentStudentData?.passportImageSrc,
            pages,
            initialPageIndex,
            studentName: currentStudentData.fullName || '',
            passportNo: currentStudentData.passportNo || inputPassport?.value.trim() || '',
            studentData: currentStudentData,
            sources: currentStudentData.cropSources || [],
            selectedSourceUrl: activeCropSourceUrl
        });
    }

    function mergeStudentCropSources(incomingSources, existingSources = [], passportUrls = []) {
        const merged = new Map();
        const addSource = (item) => {
            if (!item?.url) return;
            const existing = merged.get(item.url);
            if (!existing) {
                merged.set(item.url, {
                    url: item.url,
                    label: item.label || 'Diğer belge',
                    type: item.type || 'other'
                });
            } else if ((existing.label === 'Diğer belge' && item.label && item.label !== 'Diğer belge')
                || (existing.type === 'other' && item.type && item.type !== 'other')) {
                merged.set(item.url, {
                    url: item.url,
                    label: item.label && item.label !== 'Diğer belge' ? item.label : existing.label,
                    type: item.type && item.type !== 'other' ? item.type : existing.type
                });
            }
        };
        if (Array.isArray(incomingSources)) incomingSources.forEach(addSource);
        if (Array.isArray(existingSources)) existingSources.forEach(addSource);
        if (Array.isArray(passportUrls)) {
            passportUrls.filter(Boolean).forEach((url) => {
                if (!merged.has(url)) {
                    merged.set(url, { url, label: 'Pasaport', type: 'passport' });
                }
            });
        }
        const result = Array.from(merged.values());
        if (isPassportCropperOpen()) {
            updateCropperSources(result, activeCropSourceUrl || currentStudentData?.passportDocumentUrl || '');
        }
        return result;
    }

    function getPreferredCropSource() {
        const sources = currentStudentData?.cropSources || [];
        return sources.find((source) => source.type === 'photo')
            || sources.find((source) => source.type === 'passport')
            || sources[0]
            || null;
    }

    function openPreferredCropSource(requestId = activeSearchRequestId) {
        const source = getPreferredCropSource();
        if (!source) return false;
        if (source.type === 'passport' && !currentStudentData?.passportPages?.length) {
            return false;
        }
        activeCropSourceUrl = source.url;
        if (source.type === 'passport' && currentStudentData?.passportPages?.length) {
            activeCropSourcePages = currentStudentData.passportPages;
            const initialPageIndex = currentStudentData.bestPassportPageIndex || 0;
            openPassportCropper({
                imageSrc: activeCropSourcePages[initialPageIndex]?.dataUrl
                    || activeCropSourcePages[0]?.dataUrl
                    || currentStudentData.passportImageSrc,
                pages: activeCropSourcePages,
                initialPageIndex,
                studentName: currentStudentData.fullName || '',
                passportNo: currentStudentData.passportNo || inputPassport?.value.trim() || '',
                studentData: currentStudentData,
                sources: currentStudentData.cropSources || [],
                selectedSourceUrl: source.url
            });
            shouldOpenCropperWhenReady = false;
            if (btnCopy) {
                btnCopy.disabled = false;
                btnCopy.classList.remove('is-loading');
            }
            return true;
        }
        shouldOpenCropperWhenReady = true;
        if (!requestId) {
            activeSearchRequestId = createRequestId();
            requestId = activeSearchRequestId;
        }
        setCropperSourceLoading(true);
        requestApplyDocument('cropSource', source.url, requestId);
        return true;
    }

    function startOneClickPassportRead() {
        oneClickTimingStarts.set(`${oneClickWorkflow?.workflowId}:passport-document`, startYknUiTiming());
        setOneClickStage(ONE_CLICK_STAGE.PASSPORT_READING, 'Öğrenci bilgileri alındı. Pasaport okunuyor...');
        armOneClickTimeout(ONE_CLICK_STAGE.PASSPORT_READING, 30_000);
        const preferredSource = getPreferredCropSource();
        if (preferredSource?.type === 'photo') {
            openPreferredCropSource(oneClickWorkflow.workflowId);
            return;
        }
        if (currentStudentData?.passportImageSrc) {
            activeCropSourceUrl = currentStudentData?.passportDocumentUrl
                || currentStudentData?.passportImageUrl
                || (preferredSource?.type === 'passport' ? preferredSource.url : '');
            activeCropSourcePages = currentStudentData.passportPages || [];
            openOneClickCropper();
            return;
        }
        const passportUrl = currentStudentData?.passportDocumentUrl
            || currentStudentData?.passportImageUrl
            || currentStudentData?.passportCandidates?.[0];
        if (!passportUrl && preferredSource) {
            openPreferredCropSource(oneClickWorkflow.workflowId);
            return;
        }
        if (!passportUrl) {
            failOneClick('PASSPORT_DOCUMENT_NOT_FOUND', 'Apply profilinde pasaport belgesi bulunamadı.');
            return;
        }
        shouldOpenCropperWhenReady = true;
        activeCropSourceUrl = passportUrl;
        requestApplyDocument('passport', passportUrl, oneClickWorkflow.workflowId);
    }

    function startOneClickApplyData() {
        setOneClickStage(ONE_CLICK_STAGE.APPLY_DATA_READING, 'YÖKSİS formu aktif. Apply öğrenci bilgileri okunuyor...');
        armOneClickTimeout(ONE_CLICK_STAGE.APPLY_DATA_READING, 20_000);
        postOneClickMessage('COPY_APPLY_DATA');
    }

    function startOneClickYoksisSearch() {
        if (!currentStudentData?.yoksisId || !isValidYoksisId(currentStudentData.yoksisId)) {
            failOneClick('ACCEPTANCE_CODE_INVALID', 'Geçerli kabul mektubu kodu bulunamadı.');
            return;
        }
        clearOneClickTimeout();
        requestLastEntryDate(() => {
            if (!isOneClickActive()) return;
            setOneClickStage(ONE_CLICK_STAGE.YOKSIS_SEARCHING, 'Kabul kodu hazır. YÖKSİS’te öğrenci aranıyor...');
            // YÖKSİS sekmesi gerekirse Tek Tık tarafından açılır; ZK arama ekranı
            // ilk yüklemede geç geldiği için arka planın doğrulama süresinden önce
            // portalın akışı zaman aşımına uğramamalıdır.
            armOneClickTimeout(ONE_CLICK_STAGE.YOKSIS_SEARCHING, YOKSIS_TRANSFER_TIMEOUT_MS);
            postOneClickMessage('TRANSFER_TO_YOKSIS', { data: currentStudentData, lastEntryDate });
        });
    }

    function requestOneClickAcceptanceCode() {
        setOneClickStage(ONE_CLICK_STAGE.ACCEPTANCE_READING, '1/5 Kabul mektubu okunuyor...');
        armOneClickTimeout(ONE_CLICK_STAGE.ACCEPTANCE_READING, 30_000);
        const storedCandidates = currentStudentData?.acceptanceCandidates;
        const candidates = Array.isArray(storedCandidates) && storedCandidates.length > 0
            ? storedCandidates
            : (currentStudentData?.acceptanceLetterUrl ? [currentStudentData.acceptanceLetterUrl] : []);
        if (candidates.length > 0) {
            currentStudentData.currentCandidateIndex = 0;
            requestApplyDocument('acceptanceLetter', candidates[0], oneClickWorkflow.workflowId);
            return;
        }
        if (isValidYoksisId(currentStudentData?.yoksisId)) {
            addStatus('Kabul kodu öğrenci belgeleri sırasında doğrulanmış olarak bulundu.', 'success');
            startOneClickYoksisSearch();
            return;
        }
        postOneClickMessage('EXTRACT_KABUL_CODE');
    }

    function startOneClickWorkflow() {
        if (!currentStudentData) {
            showToast('Lütfen önce bir öğrenci arayın.', 'warning');
            return;
        }
        if (!currentStudentData.documentsReady && !isValidYoksisId(currentStudentData.yoksisId)) {
            showToast('Apply belge paneli henüz hazırlanıyor. Kabul mektubu bağlantısı göründüğünde Tek Tık kullanılabilir.', 'info');
            addStatus('Tek Tık başlatılmadı: Apply belge paneli henüz hazır değil.', 'info');
            return;
        }
        if (isOneClickActive()) return;
        clearOneClickTimeout();
        oneClickWorkflow = {
            workflowId: createRequestId(),
            studentRequestId: currentStudentRequestId,
            stage: ONE_CLICK_STAGE.ACCEPTANCE_READING,
            status: 'running',
            passportNo: currentStudentData.passportNo || inputPassport?.value.trim() || ''
        };
        setOneClickButtonMode('loading');
        addStatus('Tek Tık başlatıldı. İşlemler belirlenen sırayla yürütülecek.', 'info');
        requestOneClickAcceptanceCode();
    }

    function completeOneClickPassport() {
        if (!isOneClickActive(ONE_CLICK_STAGE.PASSPORT_READING)) return;
        if (!activeCropSourcePages.length && !currentStudentData?.passportImageSrc) {
            failOneClick('PASSPORT_IMAGE_UNAVAILABLE', 'Pasaport görseli cropper için hazırlanamadı.');
            return;
        }
        openOneClickCropper();
    }

    function requestApplyDocument(documentKind, documentUrl, requestId = activeSearchRequestId) {
        const normalizedUrl = String(documentUrl || '').trim();
        if (!normalizedUrl) return;

        const cacheKey = getDocumentCacheKey(documentKind, normalizedUrl);
        const cachedDocument = documentBytesCache.get(cacheKey);
        if (cachedDocument) {
            // Aynı belge daha önce okunduysa eklentiye yeniden gidilmez.
            void handleDocumentBytesReady({ ...cachedDocument, requestId });
            return;
        }

        const pendingKey = documentRequestKeys.get(documentKind);
        if (pendingDocumentReads.has(documentKind)) {
            // Aynı belge zaten isteniyorsa ikinci istek açma; farklı aday için
            // mevcut akışın önceki isteği temizlemesi beklenir.
            if (pendingKey === cacheKey) return;
            return;
        }

        pendingDocumentReads.add(documentKind);
        documentRequestKeys.set(documentKind, cacheKey);
        postAppMessage({
            source: 'WEB_APP',
            payload: {
                action: 'READ_APPLY_DOCUMENT',
                documentKind,
                documentUrl: normalizedUrl,
                requestId
            }
        });
    }

    function isPdfData(bytes) {
        if (!bytes || bytes.length < 5) return -1;
        const limit = Math.min(bytes.length, 1024);
        for (let i = 0; i <= limit - 5; i++) {
            if (bytes[i] === 0x25 && bytes[i+1] === 0x50 && bytes[i+2] === 0x44 && bytes[i+3] === 0x46 && bytes[i+4] === 0x2D) {
                return i;
            }
        }
        return -1;
    }

    function isImageData(bytes, contentType) {
        if (contentType && contentType.toLowerCase().startsWith('image/')) return true;
        if (!bytes || bytes.length < 4) return false;
        if (bytes[0] === 0xFF && bytes[1] === 0xD8) return true;
        if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return true;
        return false;
    }

    async function renderPdfCropSourcePages(bytes, label) {
        const pdfOffset = isPdfData(bytes);
        const validPdfBytes = pdfOffset > 0 ? bytes.subarray(pdfOffset) : bytes;
        ensurePdfWorkerReady();
        const pdf = await window.pdfjsLib.getDocument(buildPdfJsDocumentOptions({
            data: validPdfBytes,
            isEvalSupported: false
        })).promise;
        const totalPages = Math.min(pdf.numPages, PASSPORT_MAX_PAGES);
        const pages = [];
        for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            let pageText = '';
            try {
                const textContent = await page.getTextContent();
                pageText = textContent.items.map((item) => item.str).join(' ');
            } catch (_) {}
            const viewport = page.getViewport({ scale: 1.4 });
            const canvas = document.createElement('canvas');
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
            pages.push({
                dataUrl: canvas.toDataURL('image/jpeg', 0.85),
                pageNumber,
                text: pageText,
                label: totalPages > 1 ? `${label} - Sayfa ${pageNumber}` : label
            });
            canvas.width = 0;
            canvas.height = 0;
        }
        return pages;
    }

    async function renderCropSourcePages(bytes, contentType, label) {
        if (isPdfData(bytes) >= 0) return renderPdfCropSourcePages(bytes, label);
        if (!isImageData(bytes, contentType)) return [];

        const objectUrl = URL.createObjectURL(new Blob([bytes], { type: contentType || 'image/jpeg' }));
        cropSourceObjectUrls.add(objectUrl);
        return [{ dataUrl: objectUrl, pageNumber: 1, label }];
    }

    function handleCropSourceSelection(source) {
        if (!source?.url || !currentStudentData) return;
        activeCropSourceUrl = source.url;
        const passportUrls = [
            currentStudentData.passportDocumentUrl,
            currentStudentData.passportImageUrl,
            ...(currentStudentData.passportCandidates || [])
        ];
        if (source.type === 'passport'
            && passportUrls.includes(source.url)
            && currentStudentData.passportPages?.length) {
            activeCropSourcePages = currentStudentData.passportPages;
            replacePassportPages(activeCropSourcePages);
            return;
        }
        setCropperSourceLoading(true);
        requestApplyDocument('cropSource', source.url,
            isOneClickActive() ? oneClickWorkflow.workflowId : activeSearchRequestId);
    }

    async function handleDocumentBytesReady(documentData) {
        const documentKind = documentData?.documentKind;
        const documentBytes = documentData?.documentBase64
            ? decodeBase64ToBytes(documentData.documentBase64)
            : null;
        const contentType = documentData?.contentType || '';
        if (!documentKind || !documentBytes) return;
        const documentUrl = String(documentData?.documentUrl || '').trim();
        const documentCacheKey = getDocumentCacheKey(documentKind, documentUrl);
        if (documentUrl) {
            cacheDocumentBytes(documentCacheKey, {
                documentKind,
                documentUrl,
                contentType,
                documentBase64: documentData.documentBase64
            });
        }
        if (documentKind) {
            pendingDocumentReads.delete(documentKind);
            if (documentRequestKeys.get(documentKind) === documentCacheKey) {
                documentRequestKeys.delete(documentKind);
            }
        }

        try {
            const pdfOffset = isPdfData(documentBytes);
            const isImage = isImageData(documentBytes, contentType);

            if (documentKind === 'cropSource') {
                const sourceUrl = documentUrl;
                const source = currentStudentData?.cropSources?.find((item) => item.url === sourceUrl);
                const pages = await renderCropSourcePages(documentBytes, contentType, source?.label || 'Diğer belge');
                if (sourceUrl === activeCropSourceUrl) {
                    activeCropSourcePages = pages;
                    setCropperSourceLoading(false);
                    if (pages.length === 0) {
                        addStatus(`${source?.label || 'Seçilen dosya'} görüntülenemiyor. Başka bir belge seçin.`, 'warning');
                        resolvePendingAutoSourceSwitch(true);
                        return;
                    }
                    if (isPassportCropperOpen()) {
                        replacePassportPages(pages);
                    } else if (shouldOpenCropperWhenReady) {
                        if (isOneClickActive(ONE_CLICK_STAGE.PASSPORT_READING)) {
                            openOneClickCropper();
                        } else {
                            openPassportCropper({
                                imageSrc: pages[0].dataUrl,
                                pages,
                                studentName: currentStudentData?.fullName || '',
                                passportNo: currentStudentData?.passportNo || inputPassport?.value.trim() || '',
                                studentData: currentStudentData,
                                sources: currentStudentData?.cropSources || [],
                                selectedSourceUrl: sourceUrl
                            });
                            shouldOpenCropperWhenReady = false;
                        }
                    }
                }
                return;
            }

            if (documentKind === 'passport') {
                let renderedPages = [];
                let bestPageIndex = 0;

                try {
                    if (pdfOffset >= 0) {
                        const validPdfBytes = pdfOffset > 0 ? documentBytes.subarray(pdfOffset) : documentBytes;
                        ensurePdfWorkerReady();
                        const pdf = await window.pdfjsLib.getDocument(buildPdfJsDocumentOptions({
                            data: validPdfBytes,
                            isEvalSupported: false
                        })).promise;

                        // Önce tüm sayfaların metin katmanını oku; pahalı render işlemini
                        // sayfa puanlamasından sonra yap.
                        const totalPdfPages = Math.min(pdf.numPages, PASSPORT_MAX_PAGES);
                        const pageTextRecords = [];
                        for (let pageNum = 1; pageNum <= totalPdfPages; pageNum++) {
                            try {
                                const page = await pdf.getPage(pageNum);
                                let pageText = '';
                                try {
                                    const textContent = await page.getTextContent();
                                    pageText = textContent.items.map((item) => item.str).join(' ');
                                } catch (_) {}
                                pageTextRecords.push({
                                    pageNumber: pageNum,
                                    text: pageText,
                                    score: scorePassportPageText(
                                        pageText,
                                        currentStudentData?.fullName,
                                        currentStudentData?.passportNo || inputPassport?.value.trim()
                                    )
                                });
                            } catch (pageErr) {
                                console.warn(`[YKN] PDF Sayfa ${pageNum} metin okuma hatası:`, pageErr);
                            }
                        }

                        const rankedPages = [...pageTextRecords].sort((a, b) => b.score - a.score);
                        const priorityPageNumbers = new Set(
                            (rankedPages.some((page) => page.score > 0)
                                ? rankedPages
                                : pageTextRecords
                            ).slice(0, PASSPORT_MAX_OCR_PAGES).map((page) => page.pageNumber)
                        );

                        for (const pageRecord of pageTextRecords) {
                            try {
                                const page = await pdf.getPage(pageRecord.pageNumber);
                                const isPriorityPage = priorityPageNumbers.has(pageRecord.pageNumber);
                                const viewport = page.getViewport({ scale: isPriorityPage ? 1.6 : 0.75 });
                                const canvas = document.createElement('canvas');
                                canvas.width = viewport.width;
                                canvas.height = viewport.height;
                                await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
                                const dataUrl = canvas.toDataURL('image/jpeg', isPriorityPage ? 0.9 : 0.65);

                                renderedPages.push({
                                    pageNumber: pageRecord.pageNumber,
                                    dataUrl,
                                    text: pageRecord.text,
                                    // Sadece OCR için seçilen sayfaların canvas'ını tut.
                                    canvas: isPriorityPage ? canvas : null,
                                    score: pageRecord.score,
                                    label: totalPdfPages > 1 ? `Sayfa ${pageRecord.pageNumber}` : ''
                                });

                                if (!isPriorityPage) {
                                    canvas.width = 0;
                                    canvas.height = 0;
                                }
                            } catch (pageErr) {
                                console.warn(`[YKN] PDF Sayfa ${pageRecord.pageNumber} render hatası:`, pageErr);
                            }
                        }

                        const bestPageNumber = rankedPages[0]?.pageNumber || pageTextRecords[0]?.pageNumber;
                        const foundBestPageIndex = renderedPages.findIndex((page) => page.pageNumber === bestPageNumber);
                        bestPageIndex = foundBestPageIndex >= 0 ? foundBestPageIndex : 0;
                    } else if (isImage) {
                        const blob = new Blob([documentBytes], { type: contentType || 'image/jpeg' });
                        const dataUrl = URL.createObjectURL(blob);
                        renderedPages.push({
                            pageNumber: 1,
                            dataUrl,
                            text: '',
                            canvas: null,
                            score: 0,
                            label: 'Görsel'
                        });
                        bestPageIndex = 0;
                    }
                } catch (imgErr) {
                    console.warn('[YKN] Pasaport belgesi işlenemedi:', imgErr);
                }

                if (renderedPages.length > 0) {
                    const isSamePassportUrl = Boolean(documentUrl && currentStudentData?.loadedPassportDocumentUrl === documentUrl);
                    const existingPages = isSamePassportUrl ? [] : (currentStudentData?.passportPages || []);
                    const initialTotal = existingPages.length;
                    const adjustedPages = renderedPages.map((p, idx) => ({
                        ...p,
                        pageNumber: initialTotal + idx + 1,
                        label: p.label || (initialTotal > 0 ? `Belge ${initialTotal + idx + 1}` : `Sayfa ${idx + 1}`)
                    }));

                    const allPages = [...existingPages, ...adjustedPages];
                    const selectedPage = renderedPages[bestPageIndex] || renderedPages[0];

                    activeCropSourcePages = allPages;
                    activeCropSourceUrl = documentUrl;
                    currentStudentData = {
                        ...currentStudentData,
                        loadedPassportDocumentUrl: documentUrl,
                        passportPages: allPages,
                        passportImageSrc: selectedPage.dataUrl,
                        bestPassportPageIndex: initialTotal + bestPageIndex
                    };
                    updateStudentActions(currentStudentData);

                    if (isPassportCropperOpen() && !isSamePassportUrl) {
                        appendPassportPages(adjustedPages);
                    } else if (shouldOpenCropperWhenReady) {
                        if (isOneClickActive(ONE_CLICK_STAGE.PASSPORT_READING)) {
                            // Belge arka planda okunurken gelen cropper da
                            // Tek Tık akışının bekleme aşamasına geçmeli.
                            // Aksi halde crop tamamlanınca yalnızca kaydedilip
                            // FILL_YOKSIS_FORM hiç gönderilmiyordu.
                            openOneClickCropper();
                        } else {
                            openPassportCropper({
                                imageSrc: selectedPage.dataUrl,
                                pages: allPages,
                                initialPageIndex: initialTotal + bestPageIndex,
                                studentName: currentStudentData?.fullName || '',
                                passportNo: currentStudentData?.passportNo || inputPassport?.value.trim() || '',
                                studentData: currentStudentData,
                                sources: currentStudentData?.cropSources || [],
                                selectedSourceUrl: documentUrl
                            });
                        }
                        addStatus('Pasaport fotoğraf kırpıcı açıldı.', 'info');
                        shouldOpenCropperWhenReady = false;
                    }
                }

                // Pasaport dijital metin analizi (tüm sayfalardan)
                const fullDigitalText = renderedPages.map(p => p.text).filter(Boolean).join('\n');
                let passportDates = extractPassportDatesFromText(fullDigitalText, { birthDate: currentStudentData?.birthDate });
                if (currentStudentData) {
                    const digitalPassportMeta = extractPassportMetadata(fullDigitalText, {
                        birthDate: currentStudentData?.birthDate
                    });
                    currentStudentData.uyrukKimlikNo = digitalPassportMeta.uyrukKimlikNo || currentStudentData.uyrukKimlikNo || '';
                }

                if (passportDates.issueDate && !currentStudentData.issueDate) {
                    currentStudentData.issueDate = passportDates.issueDate;
                    if (inputIssueDate) inputIssueDate.value = formatDateForDisplay(passportDates.issueDate);
                }
                if (passportDates.expiryDate && !currentStudentData.expiryDate) {
                    currentStudentData.expiryDate = passportDates.expiryDate;
                    if (inputExpiryDate) inputExpiryDate.value = formatDateForDisplay(passportDates.expiryDate);
                }

                let detectedBirthPlace = extractPassportPlaceOfBirth(fullDigitalText, {
                    uyruk: currentStudentData?.uyruk,
                    dogumUlkesi: currentStudentData?.dogumUlkesi
                });
                let detectedAuthority = extractPassportIssuingAuthority(fullDigitalText);

                // Gerekirse sayfa sayfa hedefli OCR (4 zorunlu alan dolana kadar)
                const hasAllFields = Boolean(
                    currentStudentData.issueDate &&
                    currentStudentData.expiryDate &&
                    (detectedBirthPlace || currentStudentData.birthPlace) &&
                    (detectedAuthority || currentStudentData.issuingAuthority)
                );

                if (!hasAllFields && renderedPages.length > 0) {
                    try {
                        // En yüksek olasılıklı biyometrik sayfayı ilk önce tara, sonra diğer sayfaları
                        const pageIndicesToScan = [
                            bestPageIndex,
                            ...renderedPages.map((_, i) => i).filter(i => i !== bestPageIndex)
                        ].slice(0, PASSPORT_MAX_OCR_PAGES);

                        for (const pIdx of pageIndicesToScan) {
                            if (currentStudentData.issueDate && currentStudentData.expiryDate &&
                                (detectedBirthPlace || currentStudentData.birthPlace) &&
                                (detectedAuthority || currentStudentData.issuingAuthority)) {
                                break;
                            }

                            const pageItem = renderedPages[pIdx];
                            let pageCanvas = pageItem.canvas;
                            let temporaryCanvas = false;
                            if (!pageCanvas && pageItem.dataUrl) {
                                try {
                                    pageCanvas = await imageToCanvas(pageItem.dataUrl);
                                    temporaryCanvas = true;
                                } catch (_) {}
                            }
                            if (!pageCanvas) continue;

                            let orientedCanvas = null;
                            try {
                                const orientation = await readPassportPageWithOrientation(pageCanvas, {
                                    studentName: currentStudentData?.fullName,
                                    passportNo: currentStudentData?.passportNo || inputPassport?.value.trim()
                                }, runOCR);
                                const pageOcrText = orientation.text || '';
                                if (orientation.rotation !== 0 && orientation.canvas) {
                                    pageItem.dataUrl = orientation.canvas.toDataURL('image/jpeg', 0.9);
                                    orientedCanvas = orientation.canvas;
                                }
                                if (pageOcrText) {
                                    if (!currentStudentData.issueDate || !currentStudentData.expiryDate) {
                                        const ocrDates = extractPassportDatesFromText(pageOcrText, { birthDate: currentStudentData?.birthDate });
                                        if (ocrDates.issueDate && !currentStudentData.issueDate) {
                                            currentStudentData.issueDate = ocrDates.issueDate;
                                            if (inputIssueDate) inputIssueDate.value = formatDateForDisplay(ocrDates.issueDate);
                                            passportDates.issueDate = ocrDates.issueDate;
                                        }
                                        if (ocrDates.expiryDate && !currentStudentData.expiryDate) {
                                            currentStudentData.expiryDate = ocrDates.expiryDate;
                                            if (inputExpiryDate) inputExpiryDate.value = formatDateForDisplay(ocrDates.expiryDate);
                                            passportDates.expiryDate = ocrDates.expiryDate;
                                        }
                                    }

                                    if (!detectedBirthPlace && !currentStudentData.birthPlace) {
                                        const bp = extractPassportPlaceOfBirth(pageOcrText, {
                                            uyruk: currentStudentData?.uyruk,
                                            dogumUlkesi: currentStudentData?.dogumUlkesi
                                        });
                                        if (bp) detectedBirthPlace = bp;
                                    }

                                    if (!detectedAuthority && (!currentStudentData.issuingAuthority || hasCountryAuthorityFallback(currentStudentData))) {
                                        const auth = extractPassportIssuingAuthority(pageOcrText);
                                        if (auth) detectedAuthority = auth;
                                    }

                                    if (!currentStudentData.cinsiyet) {
                                        const detectedSex = extractPassportGender(pageOcrText, {
                                            birthDate: currentStudentData?.birthDate
                                        });
                                        if (detectedSex) {
                                            currentStudentData.cinsiyet = detectedSex;
                                            currentStudentData.genderSource = 'passport';
                                        }
                                    }

                                    if (currentStudentData && !currentStudentData.uyrukKimlikNo) {
                                        const ocrPassportMeta = extractPassportMetadata(pageOcrText, {
                                            birthDate: currentStudentData?.birthDate
                                        });
                                        if (ocrPassportMeta.uyrukKimlikNo) {
                                            currentStudentData.uyrukKimlikNo = ocrPassportMeta.uyrukKimlikNo;
                                        }
                                    }
                                }
                            } catch (pageOcrErr) {
                                console.warn(`[YKN] Sayfa ${pIdx + 1} OCR atlandı:`, pageOcrErr.message);
                            } finally {
                                if (orientedCanvas && orientedCanvas !== pageCanvas) {
                                    orientedCanvas.width = 0;
                                    orientedCanvas.height = 0;
                                }
                                if (temporaryCanvas && pageCanvas) {
                                    pageCanvas.width = 0;
                                    pageCanvas.height = 0;
                                }
                            }
                        }
                    } catch (ocrModuleErr) {
                        console.warn('[YKN] OCR servisi başlatılamadı:', ocrModuleErr);
                    } finally {
                        renderedPages.forEach(p => {
                            if (p.canvas) {
                                p.canvas.width = 0;
                                p.canvas.height = 0;
                                p.canvas = null;
                            }
                        });
                    }
                }

                // Pasaport doğum yeri ve veren makam analizi
                if (detectedBirthPlace) {
                    if (isTurkmenStudent(currentStudentData) || isPakistaniStudent(currentStudentData)) {
                        currentStudentData.birthPlace = detectedBirthPlace;
                        currentStudentData.dogumYeri = detectedBirthPlace;
                        currentStudentData.dogumYeriAciklamasi = detectedBirthPlace;
                        if (inputBirthPlace) inputBirthPlace.value = detectedBirthPlace;
                    } else {
                        applyLatinBirthPlaceToStudent(currentStudentData, detectedBirthPlace, { forceUpdateInput: true });
                    }
                } else if (currentStudentData?.dogumUlkesi && inputBirthPlace && !inputBirthPlace.value) {
                    const fallbackCountry = readProfileText(currentStudentData.dogumUlkesi).toUpperCase();
                    if (isTurkmenStudent(currentStudentData) || isPakistaniStudent(currentStudentData)) {
                        currentStudentData.dogumYeriAciklamasi = fallbackCountry;
                        inputBirthPlace.value = fallbackCountry;
                    } else {
                        applyLatinBirthPlaceToStudent(currentStudentData, fallbackCountry, {
                            forceUpdateInput: true,
                            keys: ['dogumYeriAciklamasi']
                        });
                    }
                }

                if (detectedAuthority) {
                    currentStudentData.issuingAuthority = detectedAuthority;
                    currentStudentData.verenMakam = detectedAuthority;
                    if (inputIssuingAuthority) inputIssuingAuthority.value = detectedAuthority;
                }

                // Pasaportta veren makam etiketi yoksa ülkenin ISO-3 kodunu kullan.
                applyCountryDefaultsToStudent(currentStudentData);
                syncUserEnteredPassportDates();
                populateStudentFieldsToInputs(currentStudentData);
                updateMissingFieldsUI();

                // Eksik alan varsa ve incelenebilecek ek pasaport aday belgeleri varsa diğer belgeyi iste
                const fieldsComplete = Boolean(
                    currentStudentData.issueDate &&
                    currentStudentData.expiryDate &&
                    (currentStudentData.birthPlace || inputBirthPlace?.value) &&
                    (currentStudentData.issuingAuthority || inputIssuingAuthority?.value)
                );

                const candidates = currentStudentData?.passportCandidates || [];
                const currentIdx = currentStudentData?.currentPassportCandidateIndex || 0;
                const nextIdx = currentIdx + 1;

                if (!fieldsComplete && nextIdx < candidates.length) {
                    renderedPages.forEach((page) => {
                        if (page.canvas) {
                            page.canvas.width = 0;
                            page.canvas.height = 0;
                            page.canvas = null;
                        }
                    });
                    currentStudentData.currentPassportCandidateIndex = nextIdx;
                    const nextUrl = candidates[nextIdx];
                    addStatus(`Pasaport belgesinde eksik alanlar var, ek pasaport dosyası taranıyor (${nextIdx + 1}/${candidates.length})...`, 'info');
                    pendingDocumentReads.delete('passport');
                    documentRequestKeys.delete('passport');
                    requestApplyDocument(
                        'passport',
                        nextUrl,
                        isOneClickActive(ONE_CLICK_STAGE.PASSPORT_READING)
                            ? oneClickWorkflow.workflowId
                            : activeSearchRequestId
                    );
                    return;
                }

                const foundItems = [];
                if (currentStudentData.issueDate && currentStudentData.expiryDate) foundItems.push('tarihler');
                else if (currentStudentData.issueDate || currentStudentData.expiryDate) foundItems.push('kısmi tarihler');
                if (currentStudentData.birthPlace || inputBirthPlace?.value) foundItems.push('doğum yeri');
                if (currentStudentData.issuingAuthority || inputIssuingAuthority?.value) foundItems.push('veren makam');

                if (foundItems.length > 0) {
                    addStatus(`Pasaport bilgileri okundu (${foundItems.join(', ')}).`, 'success');
                } else {
                    addStatus('Pasaport bilgileri otomatik okunamadı. Gerekirse kutucuklara yazabilirsiniz.', 'info');
                }

                renderedPages.forEach((page) => {
                    if (page.canvas) {
                        page.canvas.width = 0;
                        page.canvas.height = 0;
                        page.canvas = null;
                    }
                });

                completeOneClickPassport();
                return;
            }

            let text = '';
            if (pdfOffset >= 0) {
                const validPdfBytes = pdfOffset > 0 ? documentBytes.subarray(pdfOffset) : documentBytes;
                try {
                    text = await extractPdfText(validPdfBytes);
                } catch (pdfErr) {
                    text = await extractPdfTextWithOcr(validPdfBytes);
                }
            } else if (isImage) {
                text = await extractImageTextWithOcr(documentBytes, contentType || 'image/jpeg');
            } else {
                const textDecoder = new TextDecoder('utf-8');
                const decodedText = textDecoder.decode(documentBytes);
                
                if (decodedText.includes('<') && decodedText.includes('>')) {
                    try {
                        const parser = new DOMParser();
                        const doc = parser.parseFromString(decodedText, 'text/html');
                        const embedEl = doc.querySelector('iframe[src], embed[src], object[data], a[href*=".pdf"]');
                        let embedSrc = embedEl ? (embedEl.getAttribute('src') || embedEl.getAttribute('data') || embedEl.getAttribute('href')) : null;
                        if (!embedSrc) {
                            const match = decodedText.match(/(https?:\/\/[^"'\s<>]+\/uploads\/acceptance-letters\/[^"'\s<>]+\.pdf[^"'\s<>]*)/i)
                                || decodedText.match(/(https?:\/\/[^"'\s<>]+\.pdf[^"'\s<>]*)/i);
                            if (match) embedSrc = match[1];
                        }
                        if (embedSrc && !pendingDocumentReads.has(documentKind + '_retry')) {
                            pendingDocumentReads.add(documentKind + '_retry');
                            pendingDocumentReads.delete(documentKind);
                            documentRequestKeys.delete(documentKind);
                            addStatus('Kabul mektubu PDF bağlantısı HTML içinde bulundu, alınıyor...', 'info');
                            requestApplyDocument(documentKind, embedSrc.replace(/&amp;/g, '&'));
                            return;
                        }
                        text = doc.body ? doc.body.innerText : decodedText;
                    } catch (_) {
                        text = decodedText;
                    }
                } else {
                    text = decodedText;
                }
            }

            if (documentKind === 'acceptanceLetter') {
                let yoksisId = extractYoksisIdFromText(text);
                if (!yoksisId && pdfOffset >= 0) {
                    try {
                        const validPdfBytes = pdfOffset > 0 ? documentBytes.subarray(pdfOffset) : documentBytes;
                        const ocrText = await extractPdfTextWithOcr(validPdfBytes);
                        yoksisId = extractYoksisIdFromText(ocrText);
                    } catch (_) {}
                }

                if (!yoksisId) {
                    const looseCandidates = (text || '').match(/\b[A-Z0-9]{2,4}\s*[-–—]\s*[A-Z0-9]{2,4}\s*[-–—]\s*[A-Z0-9]{2,4}\b/gi) || [];
                    for (const candidate of looseCandidates) {
                        const cleaned = candidate.replace(/\s+/g, '').replace(/[–—]/g, '-').toUpperCase();
                        if (isValidYoksisId(cleaned)) {
                            yoksisId = cleaned;
                            break;
                        }
                    }
                }

                if (!yoksisId) {
                    const candidates = currentStudentData?.acceptanceCandidates || [];
                    const currentIdx = currentStudentData?.currentCandidateIndex || 0;
                    const nextIdx = currentIdx + 1;
                    if (nextIdx < candidates.length) {
                        currentStudentData.currentCandidateIndex = nextIdx;
                        const nextUrl = candidates[nextIdx];
                        addStatus(`Mevcut belgede YÖKSİS ID bulunamadı, diğer kabul belgesi taranıyor (${nextIdx + 1}/${candidates.length})...`, 'info');
                        pendingDocumentReads.delete('acceptanceLetter');
                        documentRequestKeys.delete('acceptanceLetter');
                        requestApplyDocument(
                            'acceptanceLetter',
                            nextUrl,
                            isOneClickActive(ONE_CLICK_STAGE.ACCEPTANCE_READING)
                                ? oneClickWorkflow.workflowId
                                : activeSearchRequestId
                        );
                        return;
                    }

                    console.warn('[YKN] Kabul mektubu içeriğinde YÖKSİS ID bulunamadı.', { textLength: (text || '').length });
                    throw new Error('Kabul mektubu PDF belgesinde geçerli YÖKSİS ID bulunamadı.');
                }

                currentStudentData = { ...currentStudentData, yoksisId };
                copyTextToClipboard(yoksisId);
                updateStudentActions(currentStudentData);
                finishButtonAction('copy-letter');
                setWorkflowStepStatus(1, 'success');
                addStatus(`Kabul mektubu YÖKSİS ID bulundu ve kopyalandı: ${yoksisId}`, 'success');
                showToast(`Kabul Kodu kopyalandı: ${yoksisId}`, 'success');
                if (shouldAutoTransferYoksisAfterAcceptance) {
                    shouldAutoTransferYoksisAfterAcceptance = false;
                    if (btnReadAcceptance) {
                        btnReadAcceptance.disabled = false;
                        btnReadAcceptance.classList.remove('is-loading');
                    }
                    requestLastEntryDate(sendYoksisTransfer);
                }
                if (isOneClickActive(ONE_CLICK_STAGE.ACCEPTANCE_READING)) {
                    startOneClickYoksisSearch();
                }
                return;
            }
        } catch (error) {
            if (documentKind === 'cropSource') {
                activeCropSourcePages = [];
                setCropperSourceLoading(false);
                addStatus(`Seçilen belge açılamadı: ${error.message}`, 'error');
                resolvePendingAutoSourceSwitch(true);
                if (isOneClickActive(ONE_CLICK_STAGE.PASSPORT_READING)) {
                    failOneClick('DOCUMENT_READ_FAILED', error.message);
                }
                return;
            }
            addStatus(`${documentKind === 'passport' ? 'Pasaport' : 'Kabul mektubu'} okunamadı: ${error.message}`, 'error');
            const stage = documentKind === 'passport'
                ? ONE_CLICK_STAGE.PASSPORT_READING
                : ONE_CLICK_STAGE.ACCEPTANCE_READING;
            if (documentKind === 'acceptanceLetter') {
                shouldAutoTransferYoksisAfterAcceptance = false;
                if (btnReadAcceptance) {
                    btnReadAcceptance.disabled = false;
                    btnReadAcceptance.classList.remove('is-loading');
                }
                finishButtonAction('copy-letter');
            }
            if (isOneClickActive(stage)) failOneClick('DOCUMENT_READ_FAILED', error.message);
        } finally {
            pendingDocumentReads.delete(documentKind);
            documentRequestKeys.delete(documentKind);
        }
    }

    resetStudentActions();

    if (inputPassport) {
        inputPassport.addEventListener('input', () => {
            if (autoFlow.isActive()) {
                autoFlow.cancel('Yeni arama başlatıldı');
            }
        });
    }

    if (inputPassport && btnSearch) {
        inputPassport.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                btnSearch.click();
            }
        });
    }

    if (btnSearch) {
        btnSearch.addEventListener('click', () => {
            if (!isAutoRunSearchClick && autoFlow.isActive()) {
                autoFlow.cancel('Yeni arama başlatıldı');
            }
            const passportNo = (inputPassport ? inputPassport.value : '').trim().toUpperCase();
            if (inputPassport) inputPassport.value = passportNo;
            if (!passportNo) {
                showToast('Lütfen pasaport numarası girin.', 'warning');
                if (inputPassport) inputPassport.focus();
                return;
            }
            
            lastSearchedPassport = passportNo.replace(/[^A-Z0-9]/gi, '');
            clearStatus();
            clearSearchTimeout();
            setSearchButtonLoading(true);
            currentStudentData = null;
            activeSearchRequestId = createRequestId();
            currentStudentRequestId = activeSearchRequestId;
            resetStudentActions();
            studentResult.style.display = 'block';
            studentName.textContent = "Aranıyor... (" + passportNo + ")";
            addStatus('Apply Topkapı eklentisi üzerinden arama başlatıldı...', 'info');
            
            // Arama başlamadan önce eklenti köprüsünün kullanılabilirliğini kontrol et.
            requestExtensionCheck(activeSearchRequestId);

            // Asıl arama isteği
            postAppMessage({
                source: 'WEB_APP',
                payload: {
                    action: 'SEARCH_STUDENT',
                    passportNo: passportNo,
                    requestId: activeSearchRequestId
                }
            });

            // 2.5 saniye sonra eklenti köprüsü hala ses vermediyse erken uyarı ver
            setTimeout(() => {
                if (!extensionBridgeActive && studentName.textContent.startsWith('Aranıyor...')) {
                    showExtensionMissing();
                    addStatus('Eklenti köprüsü henüz yanıt vermedi. Lütfen chrome://extensions sekmesinden eklentiyi Yenileyip (↻) bu sayfayı F5 ile tazeleyin.', 'error');
                }
            }, 2500);

            // 14 saniyelik güvenlik zaman aşımı
            searchTimeoutTimer = setTimeout(() => {
                if (studentName.textContent.startsWith('Aranıyor...')) {
                    setSearchButtonLoading(false);
                    studentName.textContent = 'Bağlantı Zaman Aşımı';
                    showExtensionMissing();
                    addStatus('Eklentiden veya Apply sekmesinden zamanında yanıt alınamadı.', 'error');
                    addStatus('1. Apply Topkapı sekmesinin açık olduğunu kontrol edin.', 'error');
                    addStatus('2. Apply Topkapı ve bu portal sekmesini yenileyin (F5).', 'error');
                    addStatus('3. Chrome Eklentinizin (YÖKSİS Otomasyonu) açık olduğundan emin olun.', 'error');
                    autoFlow.onSearchDone(null);
                }
            }, 14000);
        });
    }

    if (btnOneClick) {
        btnOneClick.addEventListener('click', startOneClickWorkflow);
    }

    if (btnCopyInfo) {
        btnCopyInfo.addEventListener('click', () => {
            if (!currentStudentData) {
                showToast('Lütfen önce bir öğrenci arayın.', 'warning');
                return;
            }
            if (!beginButtonAction('copy-info', btnCopyInfo, 20_000, () => {
                setWorkflowStepStatus(3, 'error');
                addStatus('Apply öğrenci bilgileri yanıt vermedi. Tekrar deneyebilirsiniz.', 'error');
                showToast('Apply yanıt vermedi.', 'error');
            })) return;

            if (!activeSearchRequestId) activeSearchRequestId = createRequestId();

            addStatus('Apply profilinden öğrenci bilgileri alınıyor...', 'info');
            postAppMessage({
                source: 'WEB_APP',
                payload: {
                    action: 'COPY_APPLY_DATA',
                    requestId: activeSearchRequestId
                }
            });
        });
    }

    if (btnReadAcceptance) {
        btnReadAcceptance.addEventListener('click', async () => {
            const enteredPassport = (inputPassport ? inputPassport.value : '').trim().toUpperCase();
            const currentPassport = readProfileText(currentStudentData?.passportNo || currentStudentData?.pasaportNo || '').trim().toUpperCase();
            const cleanEntered = enteredPassport.replace(/[^A-Z0-9]/gi, '');
            const cleanCurrent = currentPassport.replace(/[^A-Z0-9]/gi, '');

            // Arama zaten devam ediyorsa yeni arama başlatma, tamamlandığında otomatik devam et
            if (searchTimeoutTimer) {
                shouldAutoRunAcceptanceAfterSearch = true;
                showToast('Arama devam ediyor, tamamlandığında kabul mektubu okunacak.', 'info');
                return;
            }

            if (!currentStudentData) {
                if (cleanEntered && btnSearch) {
                    shouldAutoRunAcceptanceAfterSearch = true;
                    btnSearch.click();
                    return;
                }
                showToast('Lütfen önce pasaport numarası girin.', 'warning');
                if (inputPassport) inputPassport.focus();
                return;
            }

            // Yalnızca kullanıcı kutucuğa mevcut öğrenciden TAMAMEN FARKLI bir pasaport yazmışsa yeni arama tetikle
            if (cleanEntered && cleanCurrent && cleanEntered !== cleanCurrent) {
                if (cleanEntered === lastSearchedPassport) {
                    stopForPassportMismatch(currentPassport);
                    return;
                }
                if (btnSearch) {
                    shouldAutoRunAcceptanceAfterSearch = true;
                    btnSearch.click();
                    return;
                }
            }

            if (enteredPassport && !currentStudentData.passportNo) {
                currentStudentData.passportNo = enteredPassport;
            }

            // Eğer kabul kodu zaten mevcutsa doğrudan panoya kopyala ve YÖKSİS'te ara
            if (currentStudentData.yoksisId && isValidYoksisId(currentStudentData.yoksisId)) {
                copyTextToClipboard(currentStudentData.yoksisId);
                showToast('Kabul kodu kopyalandı.', 'info');
                addStatus(`Kabul kodu panoya kopyalandı: ${currentStudentData.yoksisId}`, 'info');
                requestLastEntryDate(sendYoksisTransfer);
                return;
            }

            if (!currentStudentData.documentsReady) {
                showToast('Apply belge paneli henüz yükleniyor. Bağlantı hazır olduğunda tekrar deneyin.', 'info');
                addStatus('Kabul mektubu okunması bekletildi: belge paneli henüz hazır değil.', 'info');
                return;
            }

            shouldAutoTransferYoksisAfterAcceptance = true;
            btnReadAcceptance.disabled = true;
            btnReadAcceptance.classList.add('is-loading');
            addStatus('Kabul mektubu okunuyor ve ardından YÖKSİS’te aranacak...', 'info');

            const candidates = currentStudentData.acceptanceCandidates || (currentStudentData.acceptanceLetterUrl ? [currentStudentData.acceptanceLetterUrl] : []);
            if (candidates.length > 0) {
                currentStudentData.currentCandidateIndex = 0;
                addStatus('Kabul mektubu PDF belgesi Apply oturumundan alınıyor...', 'info');
                requestApplyDocument('acceptanceLetter', candidates[0]);
                return;
            }

            addStatus('Kabul mektubu ve kod Apply sekmesinde taranıyor...', 'info');
            postAppMessage({
                source: 'WEB_APP',
                payload: {
                    action: 'EXTRACT_KABUL_CODE',
                    requestId: activeSearchRequestId || createRequestId()
                }
            });
        });
    }

    if (btnCopy) {
        btnCopy.addEventListener('click', async () => {
            const enteredPassport = (inputPassport ? inputPassport.value : '').trim().toUpperCase();
            const currentPassport = readProfileText(currentStudentData?.passportNo || currentStudentData?.pasaportNo || '').trim().toUpperCase();
            const cleanEntered = enteredPassport.replace(/[^A-Z0-9]/gi, '');
            const cleanCurrent = currentPassport.replace(/[^A-Z0-9]/gi, '');

            // Arama zaten devam ediyorsa yeni arama başlatma, tamamlandığında otomatik devam et
            if (searchTimeoutTimer) {
                shouldAutoRunCopyAfterSearch = true;
                showToast('Arama devam ediyor, tamamlandığında bilgiler hazırlanacak.', 'info');
                return;
            }

            if (!currentStudentData) {
                if (cleanEntered && btnSearch) {
                    shouldAutoRunCopyAfterSearch = true;
                    btnSearch.click();
                    return;
                }
                showToast('Lütfen önce bir öğrenci arayın.', 'warning');
                if (inputPassport) inputPassport.focus();
                return;
            }

            // Yalnızca kullanıcı kutucuğa mevcut öğrenciden TAMAMEN FARKLI bir pasaport yazmışsa yeni arama tetikle
            if (cleanEntered && cleanCurrent && cleanEntered !== cleanCurrent) {
                if (cleanEntered === lastSearchedPassport) {
                    stopForPassportMismatch(currentPassport);
                    return;
                }
                if (btnSearch) {
                    shouldAutoRunCopyAfterSearch = true;
                    btnSearch.click();
                    return;
                }
            }

            if (enteredPassport && !currentStudentData.passportNo) {
                currentStudentData.passportNo = enteredPassport;
            }

            btnCopy.disabled = true;
            btnCopy.classList.add('is-loading');
            addStatus('Apply bilgileri ve pasaport belgesi hazırlanıyor...', 'info');
            shouldOpenCropperWhenReady = true;

            if (!activeSearchRequestId) activeSearchRequestId = createRequestId();

            if (openPreferredCropSource()) {
                return;
            }

            if (currentStudentData.passportImageSrc) {
                openPassportCropper({
                    imageSrc: currentStudentData.passportImageSrc,
                    pages: currentStudentData.passportPages || [],
                    initialPageIndex: currentStudentData.bestPassportPageIndex || 0,
                    studentName: currentStudentData?.fullName || '',
                    passportNo: currentStudentData?.passportNo || inputPassport?.value.trim() || '',
                    studentData: currentStudentData,
                    sources: currentStudentData.cropSources || [],
                    selectedSourceUrl: currentStudentData.passportDocumentUrl || ''
                });
                shouldOpenCropperWhenReady = false;
                btnCopy.disabled = false;
                btnCopy.classList.remove('is-loading');
            } else {
                const passportDocUrl = currentStudentData?.passportImageUrl || currentStudentData?.passportDocumentUrl;
                if (passportDocUrl) {
                    addStatus('Pasaport belgesi indiriliyor ve kırpma ekranı açılıyor...', 'info');
                    requestApplyDocument('passport', passportDocUrl);
                } else {
                    postAppMessage({
                        source: 'WEB_APP',
                        payload: {
                            action: 'COPY_APPLY_DATA',
                            requestId: activeSearchRequestId
                        }
                    });
                    addStatus('Apply profil bilgileri ve pasaport taranıyor...', 'info');
                }
            }
        });
    }

    if (btnCropPhoto) {
        btnCropPhoto.addEventListener('click', () => {
            if (!currentStudentData) {
                showToast('Lütfen önce bir öğrenci arayın.', 'warning');
                return;
            }
            shouldOpenCropperWhenReady = true;
            if (openPreferredCropSource()) return;
            if (currentStudentData.passportImageSrc) {
                openPassportCropper({
                    imageSrc: currentStudentData.passportImageSrc,
                    pages: currentStudentData.passportPages || [],
                    initialPageIndex: currentStudentData.bestPassportPageIndex || 0,
                    studentName: currentStudentData?.fullName || '',
                    passportNo: currentStudentData?.passportNo || inputPassport?.value.trim() || '',
                    studentData: currentStudentData,
                    sources: currentStudentData.cropSources || [],
                    selectedSourceUrl: currentStudentData.passportDocumentUrl || ''
                });
                shouldOpenCropperWhenReady = false;
            } else {
                const passportDocumentUrl = currentStudentData?.passportImageUrl || currentStudentData?.passportDocumentUrl;
                if (passportDocumentUrl) {
                    addStatus('Pasaport belgesi indiriliyor...', 'info');
                    requestApplyDocument('passport', passportDocumentUrl);
                } else {
                    postAppMessage({
                        source: 'WEB_APP',
                        payload: {
                            action: 'COPY_APPLY_DATA',
                            requestId: activeSearchRequestId
                        }
                    });
                    addStatus('Pasaport belgesi taranıyor...', 'info');
                }
            }
        });
    }

    if (btnCopyLetter) {
        btnCopyLetter.addEventListener('click', async () => {
            if (!currentStudentData) {
                showToast('Lütfen önce bir öğrenci arayın.', 'warning');
                return;
            }

            if (!currentStudentData.documentsReady && !isValidYoksisId(currentStudentData.yoksisId)) {
                showToast('Apply belge paneli henüz yükleniyor. Kabul mektubu bağlantısı hazır olduğunda tekrar deneyin.', 'info');
                addStatus('Kabul mektubu okunması bekletildi: belge paneli hazır değil.', 'info');
                return;
            }

            if (currentStudentData.yoksisId && isValidYoksisId(currentStudentData.yoksisId)) {
                copyTextToClipboard(currentStudentData.yoksisId);
                addStatus(`Kabul mektubu kodu panoya kopyalandı: ${currentStudentData.yoksisId}`, 'success');
                showToast(`Kabul Kodu kopyalandı: ${currentStudentData.yoksisId}`, 'success');
                setWorkflowStepStatus(1, 'success');
                updateWorkflowUI(2);
                return;
            }

            if (!beginButtonAction('copy-letter', btnCopyLetter, 30_000, () => {
                setWorkflowStepStatus(1, 'error');
                addStatus('Kabul mektubu okunamadı. Tekrar deneyebilirsiniz.', 'error');
                showToast('Kabul mektubu okunamadı.', 'error');
            })) return;

            const candidates = currentStudentData.acceptanceCandidates || (currentStudentData.acceptanceLetterUrl ? [currentStudentData.acceptanceLetterUrl] : []);
            if (candidates.length > 0) {
                currentStudentData.currentCandidateIndex = 0;
                addStatus('Kabul mektubu PDF belgesi Apply oturumundan alınıyor...', 'info');
                requestApplyDocument('acceptanceLetter', candidates[0]);
                return;
            }

            addStatus('Kabul mektubu ve kod Apply sekmesinde taranıyor...', 'info');
            postAppMessage({
                source: 'WEB_APP',
                payload: {
                    action: 'EXTRACT_KABUL_CODE',
                    requestId: activeSearchRequestId
                }
            });

            void 'Kabul mektubu PDF bağlantısı bulunamadı!';
        });
    }

    function postExtensionRequest(action, payload = {}, timeoutMs = 35000) {
        return new Promise((resolve) => {
            const requestId = payload.requestId || createRequestId();
            const timer = setTimeout(() => {
                window.removeEventListener('message', handleResponse);
                resolve({ success: false, error: 'Eklentiden yanıt zaman aşımına uğradı. Eklentinin açık ve yetkili sekmede olduğunu kontrol edin.' });
            }, timeoutMs);

            function handleResponse(event) {
                if (event.source !== window || !event.data) return;
                if (event.data.source === 'EXTENSION' && event.data.type === 'RESPONSE' && event.data.requestId === requestId) {
                    clearTimeout(timer);
                    window.removeEventListener('message', handleResponse);
                    resolve(event.data.response || { success: false });
                }
            }

            window.addEventListener('message', handleResponse);
            postAppMessage({
                source: 'WEB_APP',
                payload: { action, requestId, ...payload }
            });
        });
    }

    if (inputLastEntryDate) {
        attachDateInputMask(inputLastEntryDate);
        inputLastEntryDate.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            submitLastEntryDate();
        });
    }
    btnLastEntryContinue?.addEventListener('click', submitLastEntryDate);
    if (inputIssueDate) {
        attachDateInputMask(inputIssueDate);
    }
    if (inputExpiryDate) {
        attachDateInputMask(inputExpiryDate);
    }
    if (inputBirthPlace) {
        inputBirthPlace.addEventListener('input', syncUserEnteredPassportDates);
    }
    if (inputIssuingAuthority) {
        inputIssuingAuthority.addEventListener('input', syncUserEnteredPassportDates);
    }
    if (inputMotherName) {
        inputMotherName.addEventListener('input', syncUserEnteredPassportDates);
    }
    if (inputFatherName) {
        inputFatherName.addEventListener('input', syncUserEnteredPassportDates);
    }
    if (inputBirthDate) {
        attachDateInputMask(inputBirthDate);
    }

    if (btnSyncYoksisFields) {
        btnSyncYoksisFields.addEventListener('click', async () => {
            if (!currentStudentData && !inputPassport?.value.trim()) {
                showToast('Lütfen önce bir öğrenci arayın.', 'warning');
                return;
            }
            if (!canFillYoksisForm()) return;
            syncUserEnteredPassportDates();
            const manualOverrideConfirmed = isManualYoksisOverrideAvailable();
            btnSyncYoksisFields.disabled = true;
            btnSyncYoksisFields.classList.add('is-loading');
            addStatus('Pasaport ve öğrenci alanları YÖKSİS formuna aktarılıyor...', 'info');
            showToast('Alanlar YÖKSİS’e aktarılıyor...', 'info');

            try {
                const reqId = createRequestId('sync-fields');
                const response = await postExtensionRequest('FILL_YOKSIS_FORM', {
                    data: getYoksisTransportData(currentStudentData),
                    manualOverrideConfirmed,
                    requestId: reqId
                }, 25000);

                btnSyncYoksisFields.disabled = false;
                btnSyncYoksisFields.classList.remove('is-loading');

                if (response?.success) {
                    addStatus('✓ Pasaport ve öğrenci alanları YÖKSİS formunda başarıyla güncellendi.', 'success');
                    showToast('YÖKSİS form alanları güncellendi!', 'success');
                } else {
                    const msg = response?.error || response?.message || 'YÖKSİS formuna aktarılamadı.';
                    addStatus(`YÖKSİS aktarım uyarısı: ${msg}`, 'warning');
                    showToast(msg, 'warning');
                }
            } catch (err) {
                btnSyncYoksisFields.disabled = false;
                btnSyncYoksisFields.classList.remove('is-loading');
                addStatus(`Hata: ${err.message}`, 'error');
                showToast(`Hata: ${err.message}`, 'error');
            }
        });
    }

    const radioMedeniBekar = document.getElementById('ykn-medeni-bekar');
    const radioMedeniEvli = document.getElementById('ykn-medeni-evli');
    if (radioMedeniBekar) {
        radioMedeniBekar.addEventListener('change', () => {
            syncUserEnteredPassportDates();
        });
    }
    if (radioMedeniEvli) {
        radioMedeniEvli.addEventListener('change', () => {
            syncUserEnteredPassportDates();
        });
    }

    const radioCinsiyetErkek = document.getElementById('ykn-cinsiyet-erkek');
    const radioCinsiyetKadin = document.getElementById('ykn-cinsiyet-kadin');
    if (radioCinsiyetErkek) {
        radioCinsiyetErkek.addEventListener('change', () => {
            syncUserEnteredPassportDates();
        });
    }
    if (radioCinsiyetKadin) {
        radioCinsiyetKadin.addEventListener('change', () => {
            syncUserEnteredPassportDates();
        });
    }

    window.addEventListener('ykn:crop-source-selected', (event) => {
        handleCropSourceSelection(event.detail);
    });

    window.addEventListener('ykn:photo-cropped', async (e) => {
        const { dataUrl, fileName, autoTransfer, userFields } = e.detail || {};
        if (!dataUrl) return;

        if (currentStudentData) {
            currentStudentData.croppedPhotoBase64 = dataUrl;
            currentStudentData.photoBase64 = dataUrl;
            currentStudentData.photoFileName = fileName || 'ogrenci_foto.jpg';

            const passportText = (currentStudentData.passportPages || [])
                .map((page) => page.text || '')
                .filter(Boolean)
                .join('\n');
            if (userFields) {
                if (userFields.issueDate) {
                    const parsed = parseDateValue(userFields.issueDate);
                    currentStudentData.issueDate = parsed || userFields.issueDate;
                }
                if (userFields.expiryDate) {
                    const parsed = parseDateValue(userFields.expiryDate);
                    currentStudentData.expiryDate = parsed || userFields.expiryDate;
                }
                if (userFields.issuingAuthority) {
                    currentStudentData.issuingAuthority = userFields.issuingAuthority;
                    currentStudentData.verenMakam = userFields.issuingAuthority;
                }
                if (userFields.cinsiyet) {
                    currentStudentData.cinsiyet = normalizeProfileGender(userFields.cinsiyet);
                    currentStudentData.genderSource = 'manual';
                }
                if (userFields.medeniHali) {
                    currentStudentData.medeniHali = normalizeProfileMaritalStatus(userFields.medeniHali);
                    currentStudentData.medeniHal = currentStudentData.medeniHali;
                    currentStudentData.maritalSource = 'manual';
                }
                currentStudentData = applyManualProfileChoices(currentStudentData, userFields);
            }
            syncUserEnteredPassportDates();
            populateStudentFieldsToInputs(currentStudentData);
        } else {
            currentStudentData = {
                croppedPhotoBase64: dataUrl,
                photoBase64: dataUrl,
                photoFileName: fileName || 'ogrenci_foto.jpg',
                cinsiyet: userFields?.cinsiyet ? normalizeProfileGender(userFields.cinsiyet) : '',
                genderSource: userFields?.cinsiyet ? 'manual' : 'unverified',
                medeniHali: userFields?.medeniHali ? normalizeProfileMaritalStatus(userFields.medeniHali) : '',
                medeniHal: userFields?.medeniHali ? normalizeProfileMaritalStatus(userFields.medeniHali) : '',
                maritalSource: userFields?.medeniHali ? 'manual' : 'unverified'
            };
        }

        if (btnCopy) {
            btnCopy.disabled = false;
            btnCopy.classList.remove('is-loading');
        }

        if (isOneClickActive(ONE_CLICK_STAGE.CROPPER_WAITING)) {
            syncUserEnteredPassportDates();
            const manualOverrideConfirmed = isManualYoksisOverrideAvailable();
            setOneClickStage(ONE_CLICK_STAGE.YOKSIS_FILLING, 'Fotoğraf onaylandı. Tüm öğrenci bilgileri YÖKSİS’e aktarılıyor...');
            armOneClickTimeout(ONE_CLICK_STAGE.YOKSIS_FILLING, 30_000);
            postOneClickMessage('FILL_YOKSIS_FORM', { data: currentStudentData, manualOverrideConfirmed });
            return;
        }

        postAppMessage({
            source: 'WEB_APP',
            payload: {
                action: 'SAVE_CROPPED_PHOTO',
                photoBase64: dataUrl,
                fileName: fileName,
                requestId: activeSearchRequestId
            }
        });

        if (autoTransfer) {
            await startManualYoksisFillAfterCrop();
        } else {
            addStatus(`Vesikalık fotoğraf başarıyla kırpıldı ve kaydedildi (${fileName}). YÖKSİS formunu doldurmak için ilgili tuşa basabilirsiniz.`, 'success');
            showToast('Fotoğraf hazırlandı.', 'success');
        }
    });

    window.addEventListener('ykn:cropper-closed', () => {
        setYknSilentMode(false);
        resolvePendingAutoSourceSwitch(false);
        if (isOneClickActive(ONE_CLICK_STAGE.CROPPER_WAITING)) {
            addStatus('Tek Tık beklemede: fotoğrafı kırpmak için mevcut pasaport cropper’ını yeniden açabilirsiniz.', 'warning');
            return;
        }
        // Cropper kapatılması, öğrenci bilgilerinin kopyalandığı anlamına gelmez.
    });

    if (window.__YKN_CROPPER_READY_HANDLER__) {
        window.removeEventListener('ykn:cropper-ready', window.__YKN_CROPPER_READY_HANDLER__);
    }
    const cropperReadyHandler = (event) => {
        if (isOneClickRunning()) {
            return;
        }
        const detail = event?.detail || {};
        latestCropperPageIndex = typeof detail.pageIndex === 'number' && Number.isInteger(detail.pageIndex)
            ? detail.pageIndex
            : 0;
        if (pendingAutoSourceSwitch) {
            resolvePendingAutoSourceSwitch(true);
            return;
        }
        triedCropSourceUrls.clear();
        const initialUrl = activeCropSourceUrl
            || currentStudentData?.passportDocumentUrl
            || currentStudentData?.passportImageUrl
            || '';
        if (initialUrl) triedCropSourceUrls.add(initialUrl);
        void autoFlow.onCropperReady(detail);
    };
    window.__YKN_CROPPER_READY_HANDLER__ = cropperReadyHandler;
    window.addEventListener('ykn:cropper-ready', cropperReadyHandler);

    if (window.__YKN_AUTO_RUN_HANDLER__) {
        window.removeEventListener('ykn:auto-run', window.__YKN_AUTO_RUN_HANDLER__);
    }
    const autoRunHandler = (event) => {
        const rawPassport = typeof event?.detail?.passportNo === 'string'
            ? event.detail.passportNo.trim().toUpperCase()
            : '';
        if (!YKN_AUTO_RUN_PASSPORT_PATTERN.test(rawPassport)) {
            return;
        }
        if (isOneClickRunning()) {
            const message = 'Tek Tık akışı sürüyor; Topi YKN zinciri başlatılmadı.';
            addStatus(message, 'error');
            window.dispatchEvent(new CustomEvent('ykn:auto-flow-status', {
                detail: {
                    state: 'STOPPED',
                    level: 'error',
                    message
                }
            }));
            return;
        }
        const isSilent = event?.detail?.silent === true;
        setYknSilentMode(false);
        if (inputPassport) {
            inputPassport.value = rawPassport;
        }
        const started = autoFlow.start(rawPassport, { force: true });
        if (started && isSilent) {
            setYknSilentMode(true);
        }
        if (btnSearch) {
            isAutoRunSearchClick = true;
            try {
                btnSearch.click();
            } finally {
                isAutoRunSearchClick = false;
            }
        }
    };
    window.__YKN_AUTO_RUN_HANDLER__ = autoRunHandler;
    window.addEventListener('ykn:auto-run', autoRunHandler);

    if (btnTransferYoksis) {
        const startTransferStep = () => {
            if (!beginButtonAction('transfer-yoksis', btnTransferYoksis, YOKSIS_TRANSFER_TIMEOUT_MS, () => {
                currentStudentData = {
                    ...currentStudentData,
                    yoksisReady: false,
                    yoksisManualOverrideAvailable: true
                };
                setWorkflowStepStatus(2, 'partial');
                if (currentWorkflowStep <= 2) {
                    updateWorkflowUI(3);
                }
                addStatus('YÖKSİS tamamlandı bildirimi gelmedi. YÖKSİS’te form açıldıysa bilgileri ve alanları doğrudan aktarabilirsiniz.', 'warning');
                showToast('YÖKSİS’te form açıldıysa bilgileri aktarabilirsiniz.', 'warning');
            })) return;

            showToast('Kabul kodu YÖKSİS\'e aktarılıyor, lütfen bekleyin...', 'info');
            // Manuel her deneme kendi istek kimliğini alır. Böylece önceki
            // yanıt, yeni tıklamanın sonucu gibi işlenemez.
            sendYoksisTransfer();
        };
        btnTransferYoksis.addEventListener('click', () => {
            if (!currentStudentData || !isValidYoksisId(currentStudentData.yoksisId)) {
                showToast('Önce 1. Adımdan Kabul Kodunu kopyalamalısınız.', 'warning');
                return;
            }
            requestLastEntryDate(startTransferStep);
        });
    }

    if (btnPasteYoksis) {
        btnPasteYoksis.addEventListener('click', () => {
            if (!currentStudentData) {
                showToast('Lütfen önce bir öğrenci arayın.', 'warning');
                return;
            }
            const manualOverrideConfirmed = isManualYoksisOverrideAvailable();
            if (!currentStudentData.croppedPhotoBase64) {
                showToast('Önce pasaport fotoğrafını kırpıp onaylayın.', 'warning');
                addStatus('YÖKSİS’e aktarım bekletildi: pasaport fotoğrafı henüz onaylanmadı.', 'warning');
                return;
            }
            if (!canFillYoksisForm()) return;
            if (!beginButtonAction('paste-yoksis', btnPasteYoksis, 30_000, () => {
                setWorkflowStepStatus(4, 'error');
                addStatus('YÖKSİS formu doldurma yanıt vermedi. Tekrar deneyebilirsiniz.', 'error');
                showToast('YÖKSİS formu yanıt vermedi.', 'error');
            })) return;

            activeSearchRequestId = createRequestId();
            syncUserEnteredPassportDates();

            const hasPhoto = Boolean(currentStudentData.croppedPhotoBase64);
            addStatus(`YÖKSİS sayfasına geçiliyor, bilgiler${hasPhoto ? ' ve vesikalık fotoğraf' : ''} form alanlarına aktarılıyor...`, 'info');
            showToast('YÖKSİS sayfasına geçiliyor...', 'info');

            postAppMessage({
                source: 'WEB_APP',
                payload: {
                    action: 'FILL_YOKSIS_FORM',
                    data: getYoksisTransportData(currentStudentData),
                    manualOverrideConfirmed,
                    requestId: activeSearchRequestId
                }
            });
        });
    }

    if (btnExtensionRecheck) {
        btnExtensionRecheck.addEventListener('click', () => {
            extensionStatus.hidden = true;
            requestExtensionCheck(createRequestId());
        });
    }

    if (window.__YKN_PORTAL_MSG_HANDLER__) {
        window.removeEventListener('message', window.__YKN_PORTAL_MSG_HANDLER__);
    }

    const messageHandler = (event) => {
        if (event.source !== window || !event.data || event.data.source !== 'EXTENSION') return;

        if (event.data.type === 'PONG') {
            const pongRequestId = event.data.requestId;
            if (pongRequestId && pongRequestId !== activeSearchRequestId && pongRequestId !== extensionCheckRequestId) return;
            markExtensionReady();
            if (activeSearchRequestId) addStatus('Eklenti köprüsü hazır.', 'info');
            return;
        }

        const requestId = event.data.requestId;
        const isCurrentWorkflowResponse = isCurrentYknWorkflowResponse({
            responseRequestId: requestId,
            workflow: oneClickWorkflow,
            currentStudentRequestId
        });
        const isCurrentYoksisTransferResponse = isCurrentYknTransferResponse({
            responseRequestId: requestId,
            activeRequestId: activeSearchRequestId,
            activeTransferRequestId,
            workflow: oneClickWorkflow,
            currentStudentRequestId
        });
        const isCurrentStudentRequest = Boolean(requestId && requestId === currentStudentRequestId);
        const isStudentLookupEvent = event.data.type === 'EVENT' && [
            'STUDENT_FOUND', 'STUDENT_DOCUMENTS_FOUND', 'DOCUMENTS_NOT_FOUND', 'STUDENT_NOT_FOUND', 'REQUEST_FAILED'
        ].includes(event.data.action);
        if (isStudentLookupEvent && !isCurrentStudentRequest) return;
        if (requestId && activeSearchRequestId && requestId !== activeSearchRequestId
            && !isCurrentWorkflowResponse && !isCurrentStudentRequest && !isCurrentYoksisTransferResponse) return;
        if (event.data.type === 'RESPONSE' && event.data.action === 'TRANSFER_TO_YOKSIS'
            && !isCurrentYoksisTransferResponse) return;

        if (event.data.type === 'RESPONSE') {
            const response = event.data.response;
            const responseTimingKey = `${requestId}:${event.data.action}`;
            const responseStartedAt = oneClickTimingStarts.get(responseTimingKey);
            if (responseStartedAt !== undefined) {
                const timingStage = event.data.action === 'COPY_APPLY_DATA'
                    ? 'apply-student-data-preparation'
                    : event.data.action === 'TRANSFER_TO_YOKSIS'
                        ? 'portal-to-extension-search-roundtrip'
                        : event.data.action === 'FILL_YOKSIS_FORM'
                            ? 'portal-to-extension-fill-roundtrip'
                            : event.data.action === 'EXTRACT_KABUL_CODE'
                                ? 'acceptance-code-extraction-roundtrip'
                                : 'portal-extension-operation-roundtrip';
                reportYknUiTiming(timingStage, responseStartedAt,
                    response?.success === false ? 'failed' : 'ok', requestId);
                oneClickTimingStarts.delete(responseTimingKey);
            }
            if (event.data.action === 'SEARCH_STUDENT' && response?.success) {
                addStatus('Apply sekmesine bağlantı kuruldu, sonuç bekleniyor.', 'info');
            } else if (event.data.action === 'TRANSFER_TO_YOKSIS'
                && isOneClickActive(ONE_CLICK_STAGE.YOKSIS_SEARCHING)) {
                clearOneClickTimeout();
                const errorMessage = String(response?.error || response?.message || '');
                hasDocumentQueryFailed = response?.code === DOCUMENT_QUERY_FAILED_CODE;
                const isExplicitYoksisRejection = hasDocumentQueryFailed || errorMessage.startsWith('YÖKSİS:');
                bindYoksisTarget(response);
                if (response?.success) {
                    currentStudentData = {
                        ...currentStudentData,
                        yoksisReady: response.formReady === true,
                        yoksisManualOverrideAvailable: response.formReady !== true,
                        yoksisSearchRequestId: response.yoksisSearchRequestId || requestId
                    };
                    completedWorkflowSteps.add(2);
                    updateWorkflowUI(3);
                    if (response.formReady === false) {
                        addStatus('Kabul kodu YÖKSİS’te aratıldı. Tamamlandı bildirimi beklenmeden öğrenci bilgileri hazırlanıyor...', 'info');
                    }
                    startOneClickApplyData();
                } else if (!isExplicitYoksisRejection) {
                    currentStudentData = {
                        ...currentStudentData,
                        yoksisReady: false,
                        yoksisManualOverrideAvailable: true,
                        yoksisSearchRequestId: response?.yoksisSearchRequestId || requestId
                    };
                    setWorkflowStepStatus(2, 'partial');
                    updateWorkflowUI(3);
                    addStatus('YÖKSİS tamamlandı bildirimi alınamadı; öğrenci bilgileri hazırlanarak devam ediliyor...', 'warning');
                    startOneClickApplyData();
                } else {
                    failOneClick('YOKSIS_SEARCH_FAILED', errorMessage || 'YÖKSİS araması başlatılamadı.');
                }
                return;
            } else if (event.data.action === 'COPY_APPLY_DATA'
                && isOneClickActive(ONE_CLICK_STAGE.APPLY_DATA_READING)) {
                clearOneClickTimeout();
                if (response?.success && response.data) {
                    const existingCropSources = currentStudentData?.cropSources || [];
                    currentStudentData = mergeApplyProfile(currentStudentData, response.data);
                    currentStudentData.cropSources = mergeStudentCropSources(
                        response.data.cropSources,
                        existingCropSources,
                        response.data.passportCandidates || [response.data.passportDocumentUrl || currentStudentData.passportDocumentUrl]
                    );
                    applyCountryDefaultsToStudent(currentStudentData);
                    copyStudentInfoToClipboard(currentStudentData);
                    completedWorkflowSteps.add(3);
                    updateWorkflowUI(4);
                    startOneClickPassportRead();
                } else {
                    failOneClick('APPLY_DATA_READ_FAILED', response?.error || response?.message || 'Apply öğrenci bilgileri okunamadı.');
                }
                return;
            } else if (event.data.action === 'FILL_YOKSIS_FORM'
                && isOneClickActive(ONE_CLICK_STAGE.YOKSIS_FILLING)) {
                clearOneClickTimeout();
                const photoRequired = Boolean(currentStudentData?.croppedPhotoBase64);
                const missingFields = Array.isArray(response?.missingFields) ? response.missingFields : [];
                const photoUploadFailed = photoRequired && response?.photoUploaded !== true;
                const isPartial = response?.partial === true || missingFields.length > 0 || photoUploadFailed;
                if (response?.success && !isPartial) {
                    setWorkflowStepStatus(4, 'success');
                    updateWorkflowUI(5);
                    oneClickWorkflow = {
                        ...oneClickWorkflow,
                        stage: ONE_CLICK_STAGE.COMPLETED,
                        status: 'completed'
                    };
                    setOneClickButtonMode('ready');
                    const filledFields = response.filledFields?.length || 'alanlar';
                    const verifiedLabels = (response.fieldResults || [])
                        .filter((field) => field.status === 'verified')
                        .map((field) => field.label);
                    const verifiedText = verifiedLabels.length ? ` Doğrulanan: ${verifiedLabels.join(', ')}.` : '';
                    addStatus(`Tek Tık tamamlandı: ${filledFields}${photoRequired ? ' ve fotoğraf' : ''} YÖKSİS’e aktarıldı.${verifiedText} Son kontrol ve kaydetme size aittir.`, 'success');
                    showToast('Tek Tık tamamlandı. YÖKSİS formunu kontrol edin.', 'success');
                    if (response.temporaryDataCleared === false) {
                        addStatus('Aktarım tamamlandı ancak bu cihazdaki geçici öğrenci verisi temizlenemedi. Eklentiyi yeniden başlatıp tekrar kontrol edin.', 'warning');
                    }
                } else if (response?.success) {
                    const missingText = missingFields.length > 0 ? ` Eksik alanlar: ${missingFields.join(', ')}.` : '';
                    const photoText = photoUploadFailed ? ' Fotoğraf yüklenemedi.' : '';
                    // En az bir alan gerçekten yazıldıysa aktarım başarısız değildir.
                    // Eksikleri görünür uyarı olarak korurken akışı tamamla; önceki
                    // davranış form dolu olduğu halde kullanıcıyı 4. adımda bırakıyordu.
                    setWorkflowStepStatus(4, 'success_with_warnings');
                    updateWorkflowUI(5);
                    oneClickWorkflow = {
                        ...oneClickWorkflow,
                        stage: ONE_CLICK_STAGE.COMPLETED,
                        status: 'completed_with_warnings'
                    };
                    setOneClickButtonMode('ready');
                    const verifiedLabels = (response.fieldResults || [])
                        .filter((field) => field.status === 'verified')
                        .map((field) => field.label);
                    const verifiedText = verifiedLabels.length ? ` Doğrulanan: ${verifiedLabels.join(', ')}.` : '';
                    const fieldResultsText = formatYoksisFieldResults(response.fieldResults);
                    addStatus(`Tek Tık tamamlanmadı; kontrol gereken alanlar var.${verifiedText}${missingText}${photoText}${fieldResultsText ? ` ${fieldResultsText}` : ''}`, 'warning');
                    showToast('YÖKSİS aktarımı kısmi; eksik alanları kontrol edin.', 'warning');
                } else {
                    const missingText = Array.isArray(response?.missingFields) && response.missingFields.length
                        ? ` Eksik: ${response.missingFields.join(', ')}.` : '';
                    const failedText = Array.isArray(response?.failedFields) && response.failedFields.length
                        ? ` Başarısız: ${response.failedFields.join(', ')}.` : '';
                    const fieldResultsText = formatYoksisFieldResults(response?.fieldResults);
                    failOneClick('YOKSIS_FORM_FILL_FAILED', response?.error || response?.message
                        ? `${response.error || response.message} ${fieldResultsText}`.trim()
                        : `YÖKSİS öğrenci alanları doğrulanamadı.${missingText}${failedText}${fieldResultsText ? ` ${fieldResultsText}` : ''}`);
                }
                return;
            } else if (event.data.action === 'TRANSFER_TO_YOKSIS') {
                finishButtonAction('transfer-yoksis');
                if (btnReadAcceptance) {
                    btnReadAcceptance.disabled = false;
                    btnReadAcceptance.classList.remove('is-loading');
                }

                bindYoksisTarget(response);
                if (response?.success) hasDocumentQueryFailed = false;
                if (response?.code === DOCUMENT_QUERY_FAILED_CODE) {
                    hasDocumentQueryFailed = true;
                    const shouldResumeAutoFlow = autoFlow.isActive();
                    const queryError = response.error || 'YÖKSİS belge sorgusu tamamlanamadı.';
                    setWorkflowStepStatus(2, 'error');
                    addStatus(queryError, 'error');
                    showToast(queryError, 'error');
                    if (shouldResumeAutoFlow) autoFlow.cancel(queryError);
                    requestLastEntryDate(() => {
                        if (shouldResumeAutoFlow) autoFlow.retryYoksis();
                        sendYoksisTransfer();
                    }, queryError);
                    return;
                }
                if (response?.success && response.formReady !== false) {
                    currentStudentData = {
                        ...currentStudentData,
                        yoksisReady: true,
                        yoksisManualOverrideAvailable: false,
                        yoksisSearchRequestId: response.yoksisSearchRequestId || requestId
                    };
                    setWorkflowStepStatus(2, 'success');
                    if (currentWorkflowStep <= 2) {
                        updateWorkflowUI(3);
                    } else {
                        updateWorkflowUI();
                    }
                    updateStudentActions(currentStudentData);
                    addStatus('Kabul kodu YÖKSİS sekmesinde aratıldı ve öğrenci formu hazır.', 'success');
                    showToast('YÖKSİS araması tamamlandı.', 'success');
                    if (!isOneClickRunning()) {
                        autoFlow.onYoksisReady();
                    }
                } else if (response?.success) {
                    currentStudentData = {
                        ...currentStudentData,
                        yoksisReady: false,
                        yoksisManualOverrideAvailable: true,
                        yoksisSearchRequestId: response.yoksisSearchRequestId || requestId
                    };
                    setWorkflowStepStatus(2, 'partial');
                    if (currentWorkflowStep <= 2) {
                        updateWorkflowUI(3);
                    } else {
                        updateWorkflowUI();
                    }
                    updateStudentActions(currentStudentData);
                    addStatus('Kabul kodu YÖKSİS sekmesine gönderildi. Tamamlandı bildirimi gelmese de bilgileri ve alanları YÖKSİS’e aktarabilirsiniz.', 'warning');
                    showToast('YÖKSİS’te form açıldıysa bilgileri aktarabilirsiniz.', 'info');
                    if (autoFlow.isActive()) {
                        autoFlow.cancel('YÖKSİS öğrenci formu hazır doğrulanamadı. Form açıldıysa 2. adımı elle başlatabilirsiniz.');
                    }
                } else {
                    currentStudentData = {
                        ...currentStudentData,
                        yoksisReady: false,
                        yoksisManualOverrideAvailable: true,
                        yoksisSearchRequestId: response?.yoksisSearchRequestId || requestId
                    };
                    setWorkflowStepStatus(2, 'partial');
                    if (currentWorkflowStep <= 2) {
                        updateWorkflowUI(3);
                    }
                    const errMsg = response?.error || response?.message || 'YÖKSİS tamamlandı bildirimi alınamadı. YÖKSİS’te öğrenci formu açıksa bilgileri doğrudan aktarabilirsiniz.';
                    addStatus(errMsg, 'warning');
                    showToast(errMsg, 'warning');
                    if (autoFlow.isActive()) {
                        autoFlow.cancel(errMsg);
                    }
                }
            } else if (event.data.action === 'FILL_YOKSIS_FORM') {
                finishButtonAction('paste-yoksis');
                if (btnCopy) {
                    btnCopy.disabled = false;
                    btnCopy.classList.remove('is-loading');
                }

                if (response?.success) {
                    const hasPhoto = Boolean(currentStudentData?.croppedPhotoBase64);
                    const missingFields = Array.isArray(response.missingFields) ? response.missingFields : [];
                    const photoUploadFailed = hasPhoto && response.photoUploaded !== true;
                    const isPartial = response.partial === true || missingFields.length > 0 || photoUploadFailed;
                    if (isPartial) {
                        // Formda gerçek veri yazıldıysa akışı tamamla, ancak bu
                        // adımı sarı/uyarılı göster. Böylece "başarılı" yanıt
                        // geldiği halde kullanıcı 4. adımda takılı kalmaz.
                        setWorkflowStepStatus(4, 'success_with_warnings');
                        updateWorkflowUI(5);
                        const missingText = missingFields.length > 0 ? ` Eksik alanlar: ${missingFields.join(', ')}.` : '';
                        const photoText = photoUploadFailed ? ' Fotoğraf yüklenemedi.' : '';
                        const verifiedLabels = (response.fieldResults || [])
                            .filter((field) => field.status === 'verified')
                            .map((field) => field.label);
                        const verifiedText = verifiedLabels.length ? ` Doğrulanan: ${verifiedLabels.join(', ')}.` : '';
                        const fieldResultsText = formatYoksisFieldResults(response.fieldResults);
                        addStatus(`YÖKSİS aktarımı kısmi; kontrol gereken alanlar var.${verifiedText}${missingText}${photoText}${fieldResultsText ? ` ${fieldResultsText}` : ''}`, 'warning');
                        showToast('YÖKSİS aktarımı kısmi; eksik alanları kontrol edin.', 'warning');
                    } else {
                        setWorkflowStepStatus(4, 'success');
                        updateWorkflowUI(5);
                        const verifiedLabels = (response.fieldResults || [])
                            .filter((field) => field.status === 'verified')
                            .map((field) => field.label);
                        const verifiedText = verifiedLabels.length ? ` Doğrulanan: ${verifiedLabels.join(', ')}.` : '';
                        addStatus(`YÖKSİS formu dolduruldu.${verifiedText} Göndermeden önce kontrol edin.`, 'success');
                        showToast('YÖKSİS formu dolduruldu.', 'success');
                    }
                    if (response.temporaryDataCleared === false) {
                        addStatus('Aktarım tamamlandı ancak bu cihazdaki geçici öğrenci verisi temizlenemedi. Eklentiyi yeniden başlatıp tekrar kontrol edin.', 'warning');
                    }
                } else {
                    setWorkflowStepStatus(4, 'error');
                    const missingText = Array.isArray(response?.missingFields) && response.missingFields.length
                        ? ` Eksik: ${response.missingFields.join(', ')}.` : '';
                    const failedText = Array.isArray(response?.failedFields) && response.failedFields.length
                        ? ` Başarısız: ${response.failedFields.join(', ')}.` : '';
                    const fieldResultsText = formatYoksisFieldResults(response?.fieldResults);
                    const errMsg = response?.error || response?.message
                        ? `${response.error || response.message} ${fieldResultsText}`.trim()
                        : `YÖKSİS öğrenci alanları doğrulanamadı.${missingText}${failedText}${fieldResultsText ? ` ${fieldResultsText}` : ''}`;
                    addStatus(errMsg, 'error');
                    showToast(errMsg, 'error');
                }
            } else if (event.data.action === 'COPY_APPLY_DATA') {
                finishButtonAction('copy-info');
                if (response?.success && response.data) {
                    const data = response.data;
                    const existingCropSources = currentStudentData?.cropSources || [];
                    currentStudentData = mergeApplyProfile(currentStudentData, data);
                    currentStudentData.cropSources = mergeStudentCropSources(
                        data.cropSources,
                        existingCropSources,
                        data.passportCandidates || [data.passportDocumentUrl || currentStudentData.passportDocumentUrl]
                    );
                    applyCountryDefaultsToStudent(currentStudentData);
                    copyStudentInfoToClipboard(currentStudentData);
                    setWorkflowStepStatus(3, 'success');
                    if (currentWorkflowStep <= 3) updateWorkflowUI(4);

                    if (openPreferredCropSource()) {
                        addStatus('Öğrenci bilgileri alındı. Seçilen fotoğraf kaynağı açılıyor.', 'success');
                    } else {
                    const passUrl = currentStudentData.passportImageUrl
                        || currentStudentData.passportDocumentUrl
                        || (currentStudentData.passportCandidates && currentStudentData.passportCandidates[0]);
                    if (passUrl && !currentStudentData.passportImageSrc) {
                        shouldOpenCropperWhenReady = true;
                        addStatus('Öğrenci bilgileri kopyalandı. Pasaport hazırlanıyor; fotoğraf kırpma ekranı açılacak.', 'success');
                        requestApplyDocument('passport', passUrl);
                    } else if (currentStudentData.passportImageSrc) {
                        shouldOpenCropperWhenReady = false;
                        openPassportCropper({
                            imageSrc: currentStudentData.passportImageSrc,
                            pages: currentStudentData.passportPages || [],
                            initialPageIndex: currentStudentData.bestPassportPageIndex || 0,
                            studentName: currentStudentData.fullName || '',
                            passportNo: currentStudentData.passportNo || inputPassport?.value.trim() || '',
                            studentData: currentStudentData,
                            sources: currentStudentData.cropSources || [],
                            selectedSourceUrl: currentStudentData.passportDocumentUrl || currentStudentData.passportImageUrl || ''
                        });
                        addStatus('Öğrenci bilgileri kopyalandı. Fotoğraf kırpma ekranı açıldı.', 'success');
                    } else {
                        addStatus('Öğrenci bilgileri kopyalandı. Sonraki adımlar bağımsız olarak kullanılabilir.', 'success');
                    }
                    }
                    showToast('Öğrenci bilgileri kopyalandı.', 'success');
                } else {
                    setWorkflowStepStatus(3, 'error');
                    const errorMessage = response?.error || response?.message || 'Apply öğrenci bilgileri okunamadı.';
                    addStatus(errorMessage, 'error');
                    showToast(errorMessage, 'error');
                    if (autoFlow.isActive()) {
                        autoFlow.cancel(errorMessage);
                    }
                }
            } else if (event.data.action === 'EXTRACT_KABUL_CODE') {
                if (response?.success) {
                    if (Array.isArray(response.cropSources) && response.cropSources.length > 0 && currentStudentData) {
                        currentStudentData.cropSources = mergeStudentCropSources(
                            response.cropSources,
                            currentStudentData.cropSources,
                            response.passportCandidates || [response.passportDocumentUrl || currentStudentData.passportDocumentUrl]
                        );
                    }
                    const validCode = isValidYoksisId(response.kabulId) ? response.kabulId : '';
                    if (validCode) {
                        finishButtonAction('copy-letter');
                        currentStudentData = { ...currentStudentData, yoksisId: validCode };
                        copyTextToClipboard(validCode);
                        updateStudentActions(currentStudentData);
                        setWorkflowStepStatus(1, 'success');
                        addStatus(`Kabul mektubu kodu bulundu ve panoya kopyalandı: ${validCode}`, 'success');
                        showToast(`Kabul Kodu: ${validCode}`, 'success');
                        if (shouldAutoTransferYoksisAfterAcceptance) {
                            shouldAutoTransferYoksisAfterAcceptance = false;
                            if (btnReadAcceptance) {
                                btnReadAcceptance.disabled = false;
                                btnReadAcceptance.classList.remove('is-loading');
                            }
                            requestLastEntryDate(sendYoksisTransfer);
                        }
                        if (isOneClickActive(ONE_CLICK_STAGE.ACCEPTANCE_READING)) {
                            startOneClickYoksisSearch();
                        }
                    } else if (response.acceptanceLetterUrl || (response.acceptanceCandidates && response.acceptanceCandidates.length > 0)) {
                        const candidates = response.acceptanceCandidates && response.acceptanceCandidates.length > 0
                            ? response.acceptanceCandidates
                            : [response.acceptanceLetterUrl];
                        currentStudentData = {
                            ...currentStudentData,
                            acceptanceLetterUrl: candidates[0],
                            acceptanceCandidates: candidates,
                            currentCandidateIndex: 0
                        };
                        addStatus('Kabul mektubu bağlantısı bulundu, PDF okunuyor...', 'info');
                        requestApplyDocument(
                            'acceptanceLetter',
                            candidates[0],
                            isOneClickActive(ONE_CLICK_STAGE.ACCEPTANCE_READING)
                                ? oneClickWorkflow.workflowId
                                : activeSearchRequestId
                        );
                    } else {
                        finishButtonAction('copy-letter');
                        shouldAutoTransferYoksisAfterAcceptance = false;
                        if (btnReadAcceptance) {
                            btnReadAcceptance.disabled = false;
                            btnReadAcceptance.classList.remove('is-loading');
                        }
                        if (isOneClickActive(ONE_CLICK_STAGE.ACCEPTANCE_READING)) {
                            failOneClick('ACCEPTANCE_CODE_NOT_FOUND', 'Kabul mektubu belgesi veya kodu bulunamadı.');
                        } else {
                            setWorkflowStepStatus(1, 'error');
                            addStatus('Kabul mektubu belgesi veya kodu bulunamadı.', 'error');
                            showToast('Kabul mektubu belgesi bulunamadı.', 'error');
                            if (autoFlow.isActive()) {
                                autoFlow.cancel('Kabul mektubu belgesi veya kodu bulunamadı.');
                            }
                        }
                    }
                } else {
                    finishButtonAction('copy-letter');
                    shouldAutoTransferYoksisAfterAcceptance = false;
                    if (btnReadAcceptance) {
                        btnReadAcceptance.disabled = false;
                        btnReadAcceptance.classList.remove('is-loading');
                    }
                    if (isOneClickActive(ONE_CLICK_STAGE.ACCEPTANCE_READING)) {
                        failOneClick('ACCEPTANCE_READ_FAILED', response?.error || 'Kabul mektubu sorgulanamadı.');
                    } else {
                        setWorkflowStepStatus(1, 'error');
                        const errText = response?.error || 'Kabul mektubu sorgulanamadı.';
                        addStatus(errText, 'error');
                        if (autoFlow.isActive()) {
                            autoFlow.cancel(errText);
                        }
                    }
                }
            } else if (response?.error) {
                clearSearchTimeout();
                if (event.data.action === 'SEARCH_STUDENT') {
                    studentName.textContent = 'Arama başlatılamadı';
                    autoFlow.onSearchDone(null);
                }
                addStatus(response.error, 'error');
            }
            return;
        }

        if (event.data.type === 'EVENT' && event.data.action === 'DOCUMENT_BYTES_READY') {
            void handleDocumentBytesReady(event.data.data);
            return;
        }

        if (event.data.type === 'EVENT' && event.data.action === 'DOCUMENT_READ_FAILED') {
            const documentKind = event.data.data?.documentKind;
            if (documentKind) pendingDocumentReads.delete(documentKind);
            if (documentKind === 'cropSource') {
                activeCropSourcePages = [];
                setCropperSourceLoading(false);
                addStatus(event.data.error || 'Seçilen belge açılamadı.', 'error');
                resolvePendingAutoSourceSwitch(true);
                if (isOneClickActive(ONE_CLICK_STAGE.PASSPORT_READING)) {
                    failOneClick('DOCUMENT_READ_FAILED', event.data.error || 'Seçilen belge açılamadı.');
                }
                return;
            }
            if (documentKind === 'acceptanceLetter') {
                finishButtonAction('copy-letter');
                setWorkflowStepStatus(1, 'error');
            }
            const stage = documentKind === 'passport'
                ? ONE_CLICK_STAGE.PASSPORT_READING
                : ONE_CLICK_STAGE.ACCEPTANCE_READING;
            if (isOneClickActive(stage)) {
                failOneClick('DOCUMENT_READ_FAILED', event.data.error || 'Belge okunamadı.');
            } else {
                addStatus(event.data.error || 'Belge okunamadı.', 'error');
            }
            return;
        }

        if (event.data.type === 'EVENT' && event.data.action === 'STUDENT_FOUND') {
            clearSearchTimeout();
            const incoming = event.data.data || {};
            prepareStudentContextForUpdate(incoming, requestId);
            const rawId = incoming.yoksisId || incoming.kabulId || '';
            const safeYoksisId = isValidYoksisId(rawId) ? rawId : '';
            const passCandidates = incoming.passportCandidates && incoming.passportCandidates.length > 0
                ? incoming.passportCandidates
                : (incoming.passportDocumentUrl || incoming.passportImageUrl ? [incoming.passportDocumentUrl || incoming.passportImageUrl] : []);
            const currentSearchPassport = (inputPassport ? inputPassport.value : '').trim().toUpperCase();
            const resolvedPassportNo = readProfileText(incoming.passportNo || incoming.pasaportNo || currentSearchPassport || '').trim().toUpperCase();
            currentStudentData = {
                ...incoming,
                passportNo: resolvedPassportNo,
                pasaportNo: resolvedPassportNo,
                passportCandidates: passCandidates,
                cropSources: incoming.cropSources || [],
                currentPassportCandidateIndex: 0,
                yoksisId: safeYoksisId
            };
            currentStudentData = mergeApplyProfile(null, currentStudentData);
            studentName.textContent = currentStudentData.fullName || "İsim Bulunamadı";
            updateStudentActions(currentStudentData);
            applyCountryDefaultsToStudent(currentStudentData);
            addStatus('Öğrenci bulundu. Bilgileri veya kabul kodunu kopyalayabilirsiniz.', 'success');

            const passUrl = passCandidates[0] || currentStudentData.passportImageUrl || currentStudentData.passportDocumentUrl;
            if (passUrl && !currentStudentData.passportImageSrc) {
                requestApplyDocument('passport', passUrl);
            }
        }
        else if (event.data.type === 'EVENT' && event.data.action === 'STUDENT_DOCUMENTS_FOUND') {
            clearSearchTimeout();
            const incoming = event.data.data || {};
            prepareStudentContextForUpdate(incoming, requestId);
            const rawId = incoming.yoksisId || incoming.kabulId || '';
            const safeYoksisId = isValidYoksisId(rawId) ? rawId : (isValidYoksisId(currentStudentData?.yoksisId) ? currentStudentData.yoksisId : '');
            const candidates = incoming.acceptanceCandidates && incoming.acceptanceCandidates.length > 0
                ? incoming.acceptanceCandidates
                : (incoming.acceptanceLetterUrl ? [incoming.acceptanceLetterUrl] : []);
            const passCandidates = incoming.passportCandidates && incoming.passportCandidates.length > 0
                ? incoming.passportCandidates
                : (incoming.passportDocumentUrl || incoming.passportImageUrl ? [incoming.passportDocumentUrl || incoming.passportImageUrl] : (currentStudentData?.passportCandidates || []));
            const currentSearchPassport = (inputPassport ? inputPassport.value : '').trim().toUpperCase();
            const resolvedPassportNo = readProfileText(currentStudentData?.passportNo || currentStudentData?.pasaportNo || incoming.passportNo || incoming.pasaportNo || currentSearchPassport || '').trim().toUpperCase();
            const resolvedGender = incoming.cinsiyet || currentStudentData?.cinsiyet || '';
            const resolvedGenderSource = incoming.cinsiyet ? (incoming.genderSource || 'apply') : (currentStudentData?.cinsiyet ? currentStudentData.genderSource : 'unverified');
            const resolvedMarital = incoming.medeniHali || incoming.medeniHal || currentStudentData?.medeniHali || '';
            const resolvedMaritalSource = (incoming.medeniHali || incoming.medeniHal) ? (incoming.maritalSource || 'apply') : (currentStudentData?.maritalSource || 'unverified');
            currentStudentData = {
                ...currentStudentData,
                ...incoming,
                cinsiyet: resolvedGender,
                genderSource: resolvedGenderSource,
                medeniHali: resolvedMarital,
                medeniHal: resolvedMarital,
                maritalSource: resolvedMaritalSource,
                passportNo: resolvedPassportNo,
                pasaportNo: resolvedPassportNo,
                acceptanceLetterUrl: candidates[0] || incoming.acceptanceLetterUrl || '',
                acceptanceCandidates: candidates,
                currentCandidateIndex: 0,
                passportDocumentUrl: passCandidates[0] || incoming.passportDocumentUrl || incoming.passportImageUrl || '',
                passportCandidates: passCandidates,
                cropSources: mergeStudentCropSources(
                    incoming.cropSources,
                    currentStudentData?.cropSources,
                    passCandidates
                ),
                currentPassportCandidateIndex: 0,
                yoksisId: safeYoksisId,
                documentsReady: true
            };
            updateStudentActions(currentStudentData);
            applyCountryDefaultsToStudent(currentStudentData);
            if (currentStudentData.yoksisId) {
                addStatus(`Kabul mektubu kodu algılandı: ${currentStudentData.yoksisId}`, 'success');
            } else if (currentStudentData.acceptanceLetterUrl) {
                addStatus('Kabul mektubu bağlantısı hazır.', 'success');
            } else {
                addStatus('Profil verileri hazır.', 'success');
            }

            const passUrl = passCandidates[0] || currentStudentData.passportImageUrl || currentStudentData.passportDocumentUrl;
            if (passUrl && !currentStudentData.passportImageSrc) {
                requestApplyDocument('passport', passUrl);
            }

            if (!isOneClickRunning() && (autoFlow.isActive() || isAutoFlowEnabled())) {
                shouldAutoRunAcceptanceAfterSearch = false;
                if (shouldAutoRunCopyAfterSearch) {
                    shouldAutoRunCopyAfterSearch = false;
                    if (btnCopy) btnCopy.click();
                } else {
                    autoFlow.onSearchDone(currentStudentData);
                }
            } else if (shouldAutoRunAcceptanceAfterSearch) {
                shouldAutoRunAcceptanceAfterSearch = false;
                if (btnReadAcceptance) btnReadAcceptance.click();
            } else if (shouldAutoRunCopyAfterSearch) {
                shouldAutoRunCopyAfterSearch = false;
                if (btnCopy) btnCopy.click();
            }
        }
        else if (event.data.type === 'EVENT' && event.data.action === 'DOCUMENTS_NOT_FOUND') {
            clearSearchTimeout();
            shouldAutoRunAcceptanceAfterSearch = false;
            shouldAutoRunCopyAfterSearch = false;
            if (btnReadAcceptance) {
                btnReadAcceptance.disabled = false;
                btnReadAcceptance.classList.remove('is-loading');
            }
            if (btnCopy) {
                btnCopy.disabled = false;
                btnCopy.classList.remove('is-loading');
            }
            if (isOneClickActive(ONE_CLICK_STAGE.ACCEPTANCE_READING)) {
                failOneClick('ACCEPTANCE_DOCUMENT_NOT_FOUND', event.data.error || 'Profil belgeleri bulunamadı.');
            } else {
                addStatus(event.data.error || 'Profil belgeleri bulunamadı.', 'error');
                autoFlow.onSearchDone(null);
            }
        }
        else if (event.data.type === 'EVENT' && (
            event.data.action === 'STUDENT_NOT_FOUND' ||
            event.data.action === 'REQUEST_FAILED'
        )) {
            clearSearchTimeout();
            shouldAutoRunAcceptanceAfterSearch = false;
            shouldAutoRunCopyAfterSearch = false;
            if (btnReadAcceptance) {
                btnReadAcceptance.disabled = false;
                btnReadAcceptance.classList.remove('is-loading');
            }
            if (btnCopy) {
                btnCopy.disabled = false;
                btnCopy.classList.remove('is-loading');
            }
            if (transferTimeoutTimer) {
                clearTimeout(transferTimeoutTimer);
                transferTimeoutTimer = null;
            }
            if (btnTransferYoksis) btnTransferYoksis.classList.remove('is-loading');
            if (event.data.action === 'STUDENT_NOT_FOUND') {
                studentName.textContent = "Bulunamadı";
            }
            if (event.data.code === 'EXTENSION_CONTEXT_INVALIDATED') {
                showExtensionMissing();
                studentName.textContent = 'Eklenti bağlantısı yenilenmeli';
            }
            const errorMsg = event.data.error ? 'Hata: ' + event.data.error : 'İşlem başarısız oldu.';
            addStatus(errorMsg, 'error');
            autoFlow.onSearchDone(null);
        }
    };
    window.__YKN_PORTAL_MSG_HANDLER__ = messageHandler;
    window.addEventListener('message', messageHandler);

    try {
        loadExtensionDownloadMetadata();
    } catch (err) {
        console.warn('[YKN] loadExtensionDownloadMetadata hatası:', err);
    }
    try {
        requestExtensionCheck(createRequestId());
    } catch (err) {
        console.warn('[YKN] requestExtensionCheck hatası:', err);
    }
}
