import { showToast } from './toastManager.js';
import { loadCropper } from '../staff/vendorLoader.js';
import { normalizeProfileGender, normalizeProfileMaritalStatus } from '../utils/ykn-profile-state.js';

let passportCropperInstance = null;
let cropperInitRequestId = 0;
let baseRotation = 0; // 0, 90, 180, 270...
let currentStudentInfo = { name: '', passport: '' };
let currentAspectRatio = 3 / 4; // Standard biometric portrait ratio
let cropperPages = []; // [{ dataUrl, pageNumber, label }]
let currentCropperPageIndex = 0;
let cropSources = [];

function getElements() {
    return {
        modal: document.getElementById('passport-cropper-modal'),
        image: document.getElementById('passport-cropper-image'),
        slider: document.getElementById('passport-rotation-slider'),
        angleLabel: document.getElementById('passport-rotation-angle-label'),
        btnRotateLeft: document.getElementById('btn-passport-rotate-left'),
        btnRotateRight: document.getElementById('btn-passport-rotate-right'),
        btnFineMinus: document.getElementById('btn-passport-fine-minus'),
        btnFinePlus: document.getElementById('btn-passport-fine-plus'),
        btnAspectRatio: document.getElementById('btn-passport-aspect-ratio'),
        btnDownload: document.getElementById('btn-passport-crop-download'),
        btnTransfer: document.getElementById('btn-passport-crop-transfer'),
        btnCancel: document.getElementById('btn-passport-crop-cancel'),
        btnClose: document.getElementById('btn-passport-crop-close'),
        pageSelector: document.getElementById('passport-page-selector'),
        sourceSelectorWrapper: document.getElementById('passport-source-selector'),
        sourceSelector: document.getElementById('passport-source-select'),
        pageInfo: document.getElementById('passport-page-info'),
        btnPrevPage: document.getElementById('btn-passport-prev-page'),
        btnNextPage: document.getElementById('btn-passport-next-page'),
        cropperMissingBox: document.getElementById('cropper-missing-fields-box'),
        cropperInputIssueDate: document.getElementById('cropper-input-issue-date'),
        cropperInputExpiryDate: document.getElementById('cropper-input-expiry-date'),
        cropperInputAuthority: document.getElementById('cropper-input-authority'),
        cropperSelectGender: document.getElementById('cropper-select-gender'),
        cropperSelectMedeni: document.getElementById('cropper-select-medeni')
    };
}

export function updateCropperSources(sources, selectedUrl) {
    const { sourceSelectorWrapper, sourceSelector } = getElements();
    cropSources = Array.isArray(sources) ? [...sources] : [];
    if (!sourceSelectorWrapper || !sourceSelector) return;

    const effectiveSelectedUrl = selectedUrl || sourceSelector.value || '';
    sourceSelector.replaceChildren();
    if (effectiveSelectedUrl && !cropSources.some((source) => source.url === effectiveSelectedUrl)) {
        cropSources.unshift({ url: effectiveSelectedUrl, label: 'Mevcut pasaport görseli', type: 'passport' });
    }

    cropSources.forEach((source) => {
        const option = document.createElement('option');
        option.value = source.url;
        option.textContent = source.label || 'Diğer belge';
        sourceSelector.append(option);
    });
    if (cropSources.length === 0) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'Apply profilinde başka belge bulunamadı';
        option.disabled = true;
        option.selected = true;
        sourceSelector.append(option);
    }
    sourceSelector.value = effectiveSelectedUrl || cropSources[0]?.url || '';
    sourceSelectorWrapper.style.display = 'block';
    sourceSelector.disabled = cropSources.length === 0;
}

function updatePageSelectorUI() {
    const { pageSelector, pageInfo, btnPrevPage, btnNextPage } = getElements();
    if (!pageSelector) return;

    if (!cropperPages || cropperPages.length <= 1) {
        pageSelector.style.display = 'none';
        return;
    }

    pageSelector.style.display = 'flex';
    const total = cropperPages.length;
    const current = currentCropperPageIndex + 1;
    const pageItem = cropperPages[currentCropperPageIndex];
    const label = pageItem?.label ? ` (${pageItem.label})` : '';

    if (pageInfo) {
        pageInfo.textContent = `Sayfa ${current} / ${total}${label}`;
    }

    if (btnPrevPage) {
        const canGoPrev = currentCropperPageIndex > 0;
        btnPrevPage.disabled = !canGoPrev;
        btnPrevPage.style.opacity = canGoPrev ? '1' : '0.5';
        btnPrevPage.style.cursor = canGoPrev ? 'pointer' : 'not-allowed';
    }

    if (btnNextPage) {
        const canGoNext = currentCropperPageIndex < total - 1;
        btnNextPage.disabled = !canGoNext;
        btnNextPage.style.opacity = canGoNext ? '1' : '0.5';
        btnNextPage.style.cursor = canGoNext ? 'pointer' : 'not-allowed';
    }
}

function switchToPage(index) {
    if (!cropperPages || index < 0 || index >= cropperPages.length) return;
    currentCropperPageIndex = index;
    const pageItem = cropperPages[index];
    const src = typeof pageItem === 'string' ? pageItem : pageItem?.dataUrl;
    if (!src) return;

    const { image, slider, angleLabel } = getElements();
    baseRotation = 0;
    if (slider) slider.value = 0;
    if (angleLabel) angleLabel.textContent = '0°';

    updatePageSelectorUI();

    if (passportCropperInstance) {
        passportCropperInstance.replace(src);
    } else if (image) {
        image.src = src;
        initCropperInstance();
    }
}

function initCropperInstance() {
    const { image } = getElements();
    if (!image) return;

    if (passportCropperInstance) {
        passportCropperInstance.destroy();
        passportCropperInstance = null;
    }

    const createCropper = (CropperCtor) => {
    passportCropperInstance = new CropperCtor(image, {
        viewMode: 1,
        dragMode: 'move',
        aspectRatio: currentAspectRatio,
        autoCropArea: 0.5,
        restore: false,
        guides: true,
        center: true,
        highlight: true,
        cropBoxMovable: true,
        cropBoxResizable: true,
        toggleDragModeOnDblclick: false,
        ready() {
            const imgData = passportCropperInstance.getImageData();
            baseRotation = imgData.rotate || 0;
            applyRotation();
            const { cropperSelectMedeni } = getElements();
            window.dispatchEvent(new CustomEvent('ykn:cropper-ready', {
                detail: {
                    pageIndex: currentCropperPageIndex,
                    aspectRatio: currentAspectRatio,
                    medeni: cropperSelectMedeni?.value || ''
                }
            }));
        }
    });
    };

    if (typeof window.Cropper === 'function') {
        createCropper(window.Cropper);
        return;
    }
    const requestId = ++cropperInitRequestId;
    void loadCropper(window).then((CropperCtor) => {
        const { modal, image: currentImage } = getElements();
        // Skip stale calls: modal closed, image replaced, or a newer init superseded this one.
        if (requestId !== cropperInitRequestId || passportCropperInstance) return;
        if (!modal?.classList.contains('show') || currentImage !== image) return;
        createCropper(CropperCtor);
    }).catch(() => {});
}

function applyRotation() {
    if (!passportCropperInstance) return;
    const { slider, angleLabel } = getElements();
    const fineTune = slider ? (parseFloat(slider.value) || 0) : 0;
    const totalRotation = baseRotation + fineTune;

    passportCropperInstance.rotateTo(totalRotation);

    if (angleLabel) {
        const displayAngle = Math.round(totalRotation * 10) / 10;
        angleLabel.textContent = `${displayAngle > 0 ? '+' : ''}${displayAngle}°`;
    }
}

export function closePassportCropper() {
    cropperInitRequestId += 1;
    if (passportCropperInstance) {
        passportCropperInstance.destroy();
        passportCropperInstance = null;
    }
    const { modal, image, slider, angleLabel, pageSelector, sourceSelectorWrapper, sourceSelector } = getElements();
    if (modal) modal.classList.remove('show');
    syncPassportCropperSilentState(false);
    if (image) image.src = '';
    if (slider) slider.value = 0;
    if (angleLabel) angleLabel.textContent = '0°';
    if (pageSelector) pageSelector.style.display = 'none';
    if (sourceSelectorWrapper) sourceSelectorWrapper.style.display = 'none';
    if (sourceSelector) sourceSelector.replaceChildren();
    baseRotation = 0;
    cropperPages = [];
    cropSources = [];
    currentCropperPageIndex = 0;
    window.dispatchEvent(new CustomEvent('ykn:cropper-closed'));
}

function isSilentModeActive() {
    return document.documentElement?.dataset?.yknSilent === 'true';
}

/**
 * YKN sessiz akışı etkinken kırpıcı penceresini yerleşimde tutup görsel ve erişilebilirlik olarak gizler.
 *
 * @param {boolean} [silent=isSilentModeActive()] - Sessiz gizleme etkinleştirilsin mi.
 */
export function syncPassportCropperSilentState(silent = isSilentModeActive()) {
    const { modal } = getElements();
    if (!modal) return;
    if (silent && modal.classList.contains('show')) {
        modal.setAttribute('aria-hidden', 'true');
        modal.classList.add('is-ykn-silent');
    } else {
        modal.removeAttribute('aria-hidden');
        modal.classList.remove('is-ykn-silent');
    }
}

export function isPassportCropperOpen() {
    const { modal } = getElements();
    return modal && modal.classList.contains('show');
}

export function appendPassportPages(newPages) {
    if (!newPages || newPages.length === 0) return;
    const formatted = newPages.map((p, idx) => {
        if (typeof p === 'string') return { dataUrl: p, pageNumber: cropperPages.length + idx + 1 };
        return p;
    });
    cropperPages = [...cropperPages, ...formatted];
    updatePageSelectorUI();
}

export function replacePassportPages(newPages) {
    if (!Array.isArray(newPages) || newPages.length === 0) return;
    cropperPages = newPages;
    currentCropperPageIndex = 0;
    switchToPage(0);
}

export function setCropperSourceLoading(isLoading) {
    const { sourceSelector, btnTransfer, btnDownload } = getElements();
    if (sourceSelector) sourceSelector.disabled = isLoading;
    if (btnTransfer) btnTransfer.disabled = isLoading;
    if (btnDownload) btnDownload.disabled = isLoading;
}

/**
 * Aktif kırpıcı örneğine piksel tabanlı kırpma kutusunu uygular.
 *
 * @param {{ x: number, y: number, width: number, height: number }} box - Piksel kırpma kutusu.
 * @returns {boolean} Kutu uygulandıysa `true`, aktif kırpıcı yoksa veya kutu geçersizse `false`.
 */
export function applyCropBox(box) {
    if (
        !passportCropperInstance ||
        !box ||
        !Number.isFinite(box.x) ||
        !Number.isFinite(box.y) ||
        !Number.isFinite(box.width) ||
        !Number.isFinite(box.height) ||
        box.width <= 0 ||
        box.height <= 0
    ) {
        return false;
    }
    try {
        passportCropperInstance.setData({
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height
        });
        return true;
    } catch {
        return false;
    }
}

/**
 * Kırpıcıdaki mevcut kırpma alanıyla YÖKSİS aktarımını tetikler.
 */
export function submitCropperTransfer() {
    downloadCroppedImage(true);
}

/**
 * Kırpıcıdaki boş ve düzenlenebilir varsayılan alanları doldurur.
 *
 * @param {{ medeni?: string }} [defaults={}] - Uygulanacak varsayılan alanlar.
 */
export function setCropperDefaults({ medeni } = {}) {
    const { cropperSelectMedeni } = getElements();
    if (!cropperSelectMedeni || cropperSelectMedeni.disabled || cropperSelectMedeni.value) {
        return;
    }
    const normalized = normalizeProfileMaritalStatus(medeni);
    if (!normalized) return;
    cropperSelectMedeni.value = normalized;
    cropperSelectMedeni.dispatchEvent(new Event('change'));
}

/**
 * Kırpıcıdaki seçili cinsiyet değerini döndürür.
 *
 * @returns {string} Seçili cinsiyet veya boş dize.
 */
export function getCropperGender() {
    const { cropperSelectGender } = getElements();
    return String(cropperSelectGender?.value || '').trim();
}

const CROPPER_PAGE_SWITCH_TIMEOUT_MS = 5000;

/**
 * Kırpıcıyı belirtilen sayfa dizinine geçirir ve yeni sayfanın hazır olmasını bekler.
 *
 * @param {number} index - Hedef sayfa dizini (0 tabanlı).
 * @param {{ force?: boolean }} [options={}] - Seçenekler; `force: true` mevcut sayfayı yeniden yükler.
 * @returns {Promise<boolean>} Sayfa başarıyla değiştirildiyse `true`, aksi halde `false`.
 */
export function selectCropperPage(index, { force = false } = {}) {
    if (!Number.isInteger(index) || !cropperPages || index < 0 || index >= cropperPages.length) {
        return Promise.resolve(false);
    }
    const pageItem = cropperPages[index];
    const src = typeof pageItem === 'string' ? pageItem : pageItem?.dataUrl;
    if (!src) {
        return Promise.resolve(false);
    }
    const { image } = getElements();
    if (!passportCropperInstance && !image) {
        return Promise.resolve(false);
    }
    if (!force && index === currentCropperPageIndex && passportCropperInstance) {
        return Promise.resolve(true);
    }

    return new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            window.removeEventListener('ykn:cropper-ready', onReady);
            window.removeEventListener('ykn:cropper-closed', onClosed);
            resolve(ok);
        };
        const onReady = (event) => {
            if (event?.detail?.pageIndex === index) {
                finish(true);
            }
        };
        const onClosed = () => {
            finish(false);
        };
        const timer = setTimeout(() => {
            finish(false);
        }, CROPPER_PAGE_SWITCH_TIMEOUT_MS);

        window.addEventListener('ykn:cropper-ready', onReady);
        window.addEventListener('ykn:cropper-closed', onClosed);
        try {
            switchToPage(index);
        } catch {
            finish(false);
        }
    });
}

/**
 * Güncellenmiş sayfa görselini kırpıcıya yeniden yükler.
 *
 * @param {number} index - Yenilenecek sayfa dizini (0 tabanlı).
 * @param {string} [dataUrl] - Sayfa nesnesine yazılacak yeni görsel data URL'i.
 * @returns {Promise<boolean>} Sayfa yeniden yüklendiyse `true`, aksi halde `false`.
 */
export function reloadCropperPage(index, dataUrl) {
    if (!Number.isInteger(index) || !cropperPages || index < 0 || index >= cropperPages.length) {
        return Promise.resolve(false);
    }
    if (typeof dataUrl === 'string' && dataUrl) {
        const pageItem = cropperPages[index];
        if (pageItem && typeof pageItem === 'object') {
            pageItem.dataUrl = dataUrl;
            pageItem.rotate = 0;
        } else {
            cropperPages[index] = { dataUrl, pageNumber: index + 1, rotate: 0 };
        }
    }
    return selectCropperPage(index, { force: true });
}

function formatDateDisplay(isoDate) {
    if (!isoDate || typeof isoDate !== 'string') return '';
    const clean = isoDate.trim();
    const parts = clean.split(/[-/.]/);
    if (parts.length === 3 && parts[0].length === 4) {
        return `${parts[2]}.${parts[1]}.${parts[0]}`;
    }
    return clean;
}

export function openPassportCropper({ imageSrc, pages = [], initialPageIndex = 0, studentName = '', passportNo = '', studentData = null, sources = [], selectedSourceUrl = '' }) {
    if (pages && pages.length > 0) {
        cropperPages = pages.map((p, idx) => {
            if (typeof p === 'string') return { dataUrl: p, pageNumber: idx + 1 };
            return p;
        });
        currentCropperPageIndex = Math.max(0, Math.min(initialPageIndex, cropperPages.length - 1));
    } else if (imageSrc) {
        cropperPages = [{ dataUrl: imageSrc, pageNumber: 1 }];
        currentCropperPageIndex = 0;
    } else {
        showToast('Pasaport görseli henüz yüklenmedi.', 'warning');
        return;
    }

    const activeSrc = cropperPages[currentCropperPageIndex]?.dataUrl || imageSrc;
    const {
        modal,
        image,
        slider,
        angleLabel,
        btnAspectRatio,
        cropperMissingBox,
        cropperInputIssueDate,
        cropperInputExpiryDate,
        cropperInputAuthority,
        cropperSelectGender,
        cropperSelectMedeni
    } = getElements();
    if (!modal || !image) return;
    setCropperSourceLoading(false);

    if (passportCropperInstance) {
        passportCropperInstance.destroy();
        passportCropperInstance = null;
    }

    currentStudentInfo = { name: studentName, passport: passportNo };
    const effectiveSources = Array.isArray(sources) && sources.length > 0
        ? sources
        : (Array.isArray(studentData?.cropSources) ? studentData.cropSources : []);
    const effectiveSelectedUrl = selectedSourceUrl
        || studentData?.passportDocumentUrl
        || studentData?.passportImageUrl
        || '';
    updateCropperSources(effectiveSources, effectiveSelectedUrl);
    baseRotation = 0;
    if (slider) slider.value = 0;
    if (angleLabel) angleLabel.textContent = '0°';
    currentAspectRatio = 3 / 4;
    if (btnAspectRatio) btnAspectRatio.textContent = 'Oran: 3:4 (Vesikalık)';

    // Eksik alanları ve medeni hali modal içinde göster ve doldur
    if (cropperMissingBox) {
        const issueDate = studentData?.issueDate || '';
        const expiryDate = studentData?.expiryDate || '';
        const authority = studentData?.issuingAuthority || studentData?.verenMakam || studentData?.birthPlace || studentData?.dogumYeriAciklamasi || '';

        if (cropperInputIssueDate) {
            cropperInputIssueDate.value = formatDateDisplay(issueDate);
            cropperInputIssueDate.style.borderColor = issueDate ? 'var(--border-color)' : '#f39c12';
        }
        if (cropperInputExpiryDate) {
            cropperInputExpiryDate.value = formatDateDisplay(expiryDate);
            cropperInputExpiryDate.style.borderColor = expiryDate ? 'var(--border-color)' : '#f39c12';
        }
        if (cropperInputAuthority) {
            cropperInputAuthority.value = authority;
            cropperInputAuthority.style.borderColor = authority ? 'var(--border-color)' : '#f39c12';
        }
        if (cropperSelectGender) {
            cropperSelectGender.value = normalizeProfileGender(studentData?.cinsiyet);
            cropperSelectGender.disabled = studentData?.genderSource === 'apply';
        }
        if (cropperSelectMedeni) {
            cropperSelectMedeni.value = normalizeProfileMaritalStatus(studentData?.medeniHali || studentData?.medeniHal);
            cropperSelectMedeni.disabled = studentData?.maritalSource === 'apply';
        }

        cropperMissingBox.style.display = 'block';
    }

    updatePageSelectorUI();

    image.src = activeSrc;
    modal.classList.add('show');
    syncPassportCropperSilentState();

    initCropperInstance();
}

function sanitizeFileName(name) {
    if (!name) return 'ogrenci';
    return name
        .toLocaleLowerCase('tr-TR')
        .replace(/[ç]/g, 'c')
        .replace(/[ğ]/g, 'g')
        .replace(/[ı]/g, 'i')
        .replace(/[ö]/g, 'o')
        .replace(/[ş]/g, 's')
        .replace(/[ü]/g, 'u')
        .replace(/[^a-z0-9_-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .toUpperCase();
}

function downloadCroppedImage(autoTransfer = false) {
    if (!passportCropperInstance) return;

    const canvas = passportCropperInstance.getCroppedCanvas({
        maxWidth: 800,
        maxHeight: 1060,
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'high'
    });

    if (!canvas) {
        showToast('Görsel kırpılamadı.', 'error');
        return;
    }

    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    const baseName = currentStudentInfo.name
        ? sanitizeFileName(currentStudentInfo.name)
        : (currentStudentInfo.passport || 'ogrenci');
    const fileName = `${baseName}_foto.jpg`;

    // Dosyayı kullanıcı bilgisayarına da indir (güvenli yerel yedek)
    canvas.toBlob((blob) => {
        if (blob) {
            const downloadUrl = URL.createObjectURL(blob);
            const downloadLink = document.createElement('a');
            downloadLink.href = downloadUrl;
            downloadLink.download = fileName;
            document.body.appendChild(downloadLink);
            downloadLink.click();
            document.body.removeChild(downloadLink);
            setTimeout(() => URL.revokeObjectURL(downloadUrl), 2000);
        }
    }, 'image/jpeg', 0.92);

    // Panoya da kopyalamayı dene (opsiyonel kolaylık)
    try {
        canvas.toBlob((pngBlob) => {
            if (pngBlob && window.ClipboardItem && navigator.clipboard?.write) {
                navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]).catch(() => {});
            }
        }, 'image/png');
    } catch (_) {}

    // Kırpılan fotoğrafı web uygulamasına ve YÖKSİS aktarım mekanizmasına ilet
    const { cropperInputIssueDate, cropperInputExpiryDate, cropperInputAuthority, cropperSelectGender, cropperSelectMedeni } = getElements();
    window.dispatchEvent(new CustomEvent('ykn:photo-cropped', {
        detail: {
            dataUrl,
            fileName,
            studentInfo: currentStudentInfo,
            autoTransfer,
            userFields: {
                issueDate: cropperInputIssueDate?.value?.trim() || '',
                expiryDate: cropperInputExpiryDate?.value?.trim() || '',
                issuingAuthority: cropperInputAuthority?.value?.trim() || '',
                cinsiyet: cropperSelectGender?.value || '',
                medeniHali: cropperSelectMedeni?.value || ''
            }
        }
    }));

    if (autoTransfer) {
        showToast('Fotoğraf hazırlandı; YÖKSİS’e aktarılıyor...', 'info');
    } else {
        showToast(`Fotoğraf hazırlandı ve indirildi: ${fileName}`, 'success');
    }
    closePassportCropper();
}

export function initPassportCropperModal() {
    const {
        modal,
        slider,
        btnRotateLeft,
        btnRotateRight,
        btnFineMinus,
        btnFinePlus,
        btnAspectRatio,
        btnDownload,
        btnTransfer,
        btnCancel,
        btnClose,
        btnPrevPage,
        btnNextPage,
        sourceSelector,
        cropperInputIssueDate,
        cropperInputExpiryDate,
        cropperInputAuthority,
        cropperSelectGender,
        cropperSelectMedeni
    } = getElements();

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

    function attachDateMask(input, targetId) {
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

            input.style.borderColor = isValidDateString(input.value) ? 'var(--border-color)' : '#f39c12';

            const portalEl = document.getElementById(targetId);
            if (portalEl && portalEl.value !== input.value) {
                portalEl.value = input.value;
                portalEl.dispatchEvent(new Event('input'));
            }
        });
    }

    if (cropperInputIssueDate) {
        attachDateMask(cropperInputIssueDate, 'ykn-issue-date');
    }
    if (cropperInputExpiryDate) {
        attachDateMask(cropperInputExpiryDate, 'ykn-expiry-date');
    }
    if (cropperInputAuthority) {
        cropperInputAuthority.addEventListener('input', () => {
            const val = cropperInputAuthority.value.trim().toUpperCase();
            const portalEl = document.getElementById('ykn-issuing-authority');
            if (portalEl && portalEl.value !== val) {
                portalEl.value = val;
                portalEl.dispatchEvent(new Event('input'));
            }
        });
    }
    if (cropperSelectGender) {
        cropperSelectGender.addEventListener('change', () => {
            const val = cropperSelectGender.value;
            const erkekRadio = document.getElementById('ykn-cinsiyet-erkek');
            const kadinRadio = document.getElementById('ykn-cinsiyet-kadin');
            if (erkekRadio) erkekRadio.checked = val === 'Erkek';
            if (kadinRadio) kadinRadio.checked = val === 'Kadın';
            (kadinRadio || erkekRadio)?.dispatchEvent(new Event('change'));
        });
    }
    if (cropperSelectMedeni) {
        cropperSelectMedeni.addEventListener('change', () => {
            const val = cropperSelectMedeni.value;
            const bekarRadio = document.getElementById('ykn-medeni-bekar');
            const evliRadio = document.getElementById('ykn-medeni-evli');
            if (bekarRadio) bekarRadio.checked = val === 'Bekar';
            if (evliRadio) evliRadio.checked = val === 'Evli';
            (bekarRadio || evliRadio)?.dispatchEvent(new Event('change'));
        });
    }

    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closePassportCropper();
        });
    }

    // 90 Derece Sola Döndür
    if (btnRotateLeft) {
        btnRotateLeft.addEventListener('click', () => {
            baseRotation -= 90;
            applyRotation();
        });
    }

    // 90 Derece Sağa Döndür
    if (btnRotateRight) {
        btnRotateRight.addEventListener('click', () => {
            baseRotation += 90;
            applyRotation();
        });
    }

    // İnce Ayar Kaydırıcı
    if (slider) {
        slider.addEventListener('input', () => {
            applyRotation();
        });
    }

    // İnce Ayar [-]
    if (btnFineMinus) {
        btnFineMinus.addEventListener('click', () => {
            if (slider) {
                slider.value = Math.max(-15, (parseFloat(slider.value) || 0) - 0.5);
                applyRotation();
            }
        });
    }

    // İnce Ayar [+]
    if (btnFinePlus) {
        btnFinePlus.addEventListener('click', () => {
            if (slider) {
                slider.value = Math.min(15, (parseFloat(slider.value) || 0) + 0.5);
                applyRotation();
            }
        });
    }

    // En/Boy Oranı Değiştir
    if (btnAspectRatio) {
        btnAspectRatio.addEventListener('click', () => {
            if (!passportCropperInstance) return;
            if (currentAspectRatio === 3 / 4) {
                currentAspectRatio = NaN; // Free ratio
                btnAspectRatio.textContent = 'Oran: Serbest';
                passportCropperInstance.setAspectRatio(NaN);
            } else {
                currentAspectRatio = 3 / 4;
                btnAspectRatio.textContent = 'Oran: 3:4 (Vesikalık)';
                passportCropperInstance.setAspectRatio(3 / 4);
            }
        });
    }

    // İndir
    if (btnDownload) {
        btnDownload.addEventListener('click', () => downloadCroppedImage(false));
    }

    // Kırp ve YÖKSİS'e Aktar
    if (btnTransfer) {
        btnTransfer.addEventListener('click', () => downloadCroppedImage(true));
    }

    // Sayfa değiştirme butonları
    if (btnPrevPage) {
        btnPrevPage.addEventListener('click', () => {
            if (currentCropperPageIndex > 0) {
                switchToPage(currentCropperPageIndex - 1);
            }
        });
    }

    if (btnNextPage) {
        btnNextPage.addEventListener('click', () => {
            if (currentCropperPageIndex < cropperPages.length - 1) {
                switchToPage(currentCropperPageIndex + 1);
            }
        });
    }

    if (sourceSelector) {
        sourceSelector.addEventListener('change', () => {
            const source = cropSources.find((item) => item.url === sourceSelector.value);
            if (!source) return;
            window.dispatchEvent(new CustomEvent('ykn:crop-source-selected', { detail: source }));
        });
    }

    // Kapat butonları
    if (btnCancel) btnCancel.addEventListener('click', closePassportCropper);
    if (btnClose) btnClose.addEventListener('click', closePassportCropper);
}
