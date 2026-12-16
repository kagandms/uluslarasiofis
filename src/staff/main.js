import { initializePhysicalIntakeManager } from './physical-intake-manager.js';
import { initializeScannerManager } from './scanner-manager.js';
import { initTheme } from '../ui/themeManager.js';
import { setActiveStep, STEP_IDS } from '../ui/stepWizard.js';
import { renderStudentForms, getAllFormsData, populateFormNode } from '../ui/formManager.js';
import { saveDraft, restoreDraft, clearDraft, initDraftAutoSave } from '../managers/draftManager.js';
import { historyManager, initHistoryPanel } from '../managers/historyManager.js';
import { showCropperForFile, getCroppedImage, cleanupCropper, initCropperControls } from '../ui/cropperModal.js';
import { prepareImageForOCR } from '../services/imageProcessor.js';
import { runOCR, cancelOCR } from '../services/ocrService.js';
import { generateAndDownloadPdf, printDocument } from '../services/pdfGenerator.js';
import { showToast } from '../ui/toastManager.js';
import { initTebligatSearch } from '../ui/tebligatSearch.js';
import { initWorkspaceNavigation, showWorkspaceView } from '../ui/workspaceNavigation.js';
import { initYknManager } from '../managers/yknManager.js';
import { initStaffAuth } from './auth.js';
import { initializeStaffApplicationsManager, openApplicationFromDeepLink } from './applicationsManager.js';
import { initializeStaffApplicationRatings } from './application-ratings.js';
import { initDocumentsManager } from '../ui/documents-manager.js';
import { initLiveClock } from '../ui/liveClock.js';
import { initializeStaffPrintStatus } from './print-status.js';
import { initializeConnectivityStatus } from './connectivity-status.js';
import { initCloudflareUsageCard } from '../ui/cloudflare-usage-card.js';
import { initWorkHours } from './work-hours.js';
import { initializeYoksisDocumentAuditManager } from '../managers/yoksisDocumentAuditManager.js';
import { mountInquiryManager } from './inquiryManager.js';
import { initializeStaffAssistant } from './staffAssistant.js';
import { mountChatLogManager } from './chatLogManager.js';
import { initInquirySourceSwitch } from './inquirySourceSwitch.js';
import { loadCropper, loadXlsx } from './vendorLoader.js';

let pdfBootstrapPromise = null;
const PDF_READER_LOAD_ERROR = 'PDF okuyucu yüklenemedi. PDF belgeleri için sayfayı yenileyip tekrar deneyin.';
const PDF_READER_STALE_BUILD_ERROR = 'Yeni portal sürümü yayınlandı. PDF belgeleri için sayfayı yenileyin.';
const PDF_READER_RETRY_DELAY_MS = 1500;
const DYNAMIC_IMPORT_FAILURE_PATTERN = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

function showPdfReaderError(message) {
    const status = document.getElementById('staff-global-error');
    if (!status) return;
    status.textContent = message;
    status.hidden = false;
}

/** Hides the global error only when it shows one of this module's PDF reader messages; other errors stay visible. */
function clearPdfReaderError() {
    const status = document.getElementById('staff-global-error');
    if (!status || ![PDF_READER_LOAD_ERROR, PDF_READER_STALE_BUILD_ERROR].includes(status.textContent)) return;
    status.textContent = '';
    status.hidden = true;
}

function warmUpPdfReader() {
    if (window.pdfjsLib?.getDocument) {
        clearPdfReaderError();
        return Promise.resolve(window.pdfjsLib);
    }
    if (!pdfBootstrapPromise) {
        // A laptop waking from sleep, or a chunk hash that changed in a fresh deploy, can fail one fetch: retry once silently.
        pdfBootstrapPromise = import('./pdfjs-bootstrap.js')
            .catch(() => new Promise((resolve) => window.setTimeout(resolve, PDF_READER_RETRY_DELAY_MS))
                .then(() => import('./pdfjs-bootstrap.js')))
            .then((module) => {
            clearPdfReaderError();
            return module;
        }, (error) => {
            pdfBootstrapPromise = null;
            console.error('PDF reader failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
            const isStaleBuildFailure = DYNAMIC_IMPORT_FAILURE_PATTERN.test(String(error?.message || '')) && navigator.onLine !== false;
            showPdfReaderError(isStaleBuildFailure ? PDF_READER_STALE_BUILD_ERROR : PDF_READER_LOAD_ERROR);
        });
    }
    return pdfBootstrapPromise;
}

function schedulePdfReaderWarmUp() {
    if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => { void warmUpPdfReader(); }, { timeout: 1500 });
    } else {
        window.setTimeout(() => { void warmUpPdfReader(); }, 1500);
    }
}

// Warm up lazy vendor bundles when the views that need them are opened.
document.addEventListener('workspace:view-changed', (event) => {
    const viewName = event.detail?.viewName;
    if (viewName === 'cover' || viewName === 'ykn') void loadCropper(window).catch(() => {});
    if (viewName === 'yoksis-audit' || viewName === 'work-hours') void loadXlsx(window).catch(() => {});
    if (viewName === 'ykn' || viewName === 'applications' || viewName === 'documents') void warmUpPdfReader();
});

const staffAuthReady = document.readyState === 'loading'
    ? new Promise((resolve) => {
        document.addEventListener('DOMContentLoaded', () => {
            initStaffAuth().then(resolve);
        }, { once: true });
    })
    : initStaffAuth();

// --- Clear Old PWA Service Workers ---
if ('serviceWorker' in navigator) {
    void staffAuthReady.then((isAuthorized) => {
        if (!isAuthorized) return;
        navigator.serviceWorker.register('/sw.js').catch(() => {
            const status = document.getElementById('staff-global-error');
            if (status) {
                status.textContent = 'Çevrimdışı kullanım etkinleştirilemedi. İnternet bağlantınızı kontrol edin.';
                status.hidden = false;
            }
        });
    });
}



// --- State ---
let pendingFiles = [];
let croppedImages = [];
let page1ImageObj = null;
let isProcessingPage2 = false;
let isSequentialCapture = false;
let useCameraForPage2 = false;
let studentsQueue = [];
let page1BackgroundPromise = null;
let updateState = null;

document.addEventListener('DOMContentLoaded', async () => {
    if (!await staffAuthReady) return;
    try { initializeStaffPrintStatus(); } catch (error) {
        console.error('Print status failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
    initCloudflareUsageCard();
    initWorkHours();
    const yoksisAuditRoot = document.getElementById('staff-yoksis-audit');
    if (yoksisAuditRoot) initializeYoksisDocumentAuditManager(yoksisAuditRoot);
    // --- Initializations ---
    try { initTheme(); } catch (e) { console.error('initTheme error:', e); }
    try { initLiveClock(); } catch (e) { console.error('initLiveClock error:', e); }
    try { initHistoryPanel(); } catch (e) { console.error('initHistoryPanel error:', e); }
    try { initTebligatSearch(); } catch (e) { console.error('initTebligatSearch error:', e); }
    document.addEventListener('workspace:view-changed', (event) => {
        if (event.detail?.viewName === 'cover') setActiveStep(STEP_IDS.UPLOAD);
    });
    document.addEventListener('staff-chat:open-reference', (event) => {
        const referenceNumber = event.detail?.referenceNumber;
        if (typeof referenceNumber === 'string' && referenceNumber.trim()) showWorkspaceView('applications');
    });
    document.addEventListener('staff-inquiries:open-application', (event) => {
        const applicationId = event.detail?.applicationId;
        if (typeof applicationId !== 'string' || !applicationId.trim()) return;
        showWorkspaceView('applications');
        document.dispatchEvent(new CustomEvent('staff-scanner:open-application', { detail: { applicationId } }));
    });
    try { initWorkspaceNavigation(); } catch (e) { console.error('initWorkspaceNavigation error:', e); }
    try {
        const applicationsRoot = document.getElementById('staff-applications-manager');
        if (applicationsRoot) {
            const scannerPanel = document.createElement('section');
            scannerPanel.setAttribute('aria-label', 'Belge güvenlik taraması durumu');
            applicationsRoot.before(scannerPanel);
            initializeScannerManager(scannerPanel);
            initializeStaffApplicationsManager(applicationsRoot, undefined, { autoStartBackground: true });
            const ratingsRoot = document.getElementById('staff-application-ratings');
            if (ratingsRoot) initializeStaffApplicationRatings(ratingsRoot);
            document.addEventListener('staff-applications:view-changed', (event) => {
                scannerPanel.hidden = event.detail?.view === 'detail';
            });
            openApplicationFromDeepLink(document, window, () => showWorkspaceView('applications'));
        }
    } catch (error) {
        console.error('Applications workspace failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
    const physicalRoot = document.getElementById('staff-physical-manager');
    if (physicalRoot) initializePhysicalIntakeManager(physicalRoot);
    try {
        const inquiriesRoot = document.getElementById('staff-inquiries-manager');
        if (inquiriesRoot) mountInquiryManager(inquiriesRoot);
    } catch (error) {
        console.error('Inquiries workspace failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
    try {
        const chatLogsRoot = document.getElementById('staff-chat-logs-manager');
        if (chatLogsRoot) mountChatLogManager(chatLogsRoot);
    } catch (error) {
        console.error('Chat logs workspace failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
    try { initInquirySourceSwitch(); } catch (error) {
        console.error('Inquiry source switch failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
    try { initDocumentsManager(); } catch (error) {
        console.error('Documents workspace failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
    try { initYknManager(); } catch (e) { console.error('initYknManager error:', e); }
    try { initializeStaffAssistant(); } catch (error) {
        console.error('Staff assistant failed to initialize.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }

    try { initDraftAutoSave(); } catch (e) { console.error('initDraftAutoSave error:', e); }
    try { setActiveStep(STEP_IDS.UPLOAD); } catch (e) { console.error('setActiveStep error:', e); }
    try { renderStudentForms([{}]); } catch (e) { console.error('renderStudentForms error:', e); }
    schedulePdfReaderWarmUp();

    const dailyCounterWidget = document.getElementById('daily-counter-widget');
    if (dailyCounterWidget) {
        dailyCounterWidget.style.cursor = 'pointer';
        dailyCounterWidget.addEventListener('click', () => {
            const body = document.querySelector('.history-body');
            if (body && !body.classList.contains('open')) {
                const toggle = document.getElementById('history-toggle');
                if (toggle) toggle.click();
            }
            setTimeout(() => {
                const panel = document.getElementById('history-panel');
                if (panel) panel.scrollIntoView({ behavior: 'smooth' });
            }, 50);
        });
    }
    
    // --- Manual Entry & Form Clear ---
    function handleManualEntry() {
        try {
            croppedImages = [];
            page1ImageObj = null;
            
            // Manuel doldurmada "2. sayfayı ekle" resim yükleme butonunu gizle
            const btnAddPage2 = document.getElementById('btn-add-page2-step3');
            if (btnAddPage2) btnAddPage2.style.display = 'none';

            // Manuel doldurmada Tekrar Tara butonuna gerek yok
            const btnRescan = document.getElementById('btn-rescan');
            if (btnRescan) btnRescan.style.display = 'none';

            // Formun içini sıfırla ki eski OCR vs kırıntısı kalmasın, draft yüklenmezse boş gelsin
            studentsQueue = [];

            setActiveStep(STEP_IDS.FORM_RESULT);
            restoreDraft();

            setTimeout(() => {
                const firstField = document.querySelector('#step-3 [data-field="basvuru-no"], #step-3 input:not([type="hidden"])');
                if (firstField) firstField.focus();
                const step3 = document.getElementById('step-3');
                if (step3) step3.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 50);
        } catch (err) {
            console.error('[Manuel Form] Hata:', err);
            showToast('Manuel form açılırken hata: ' + err.message, 'error');
        }
    }

    const btnManualEntry = document.getElementById('btn-manual-entry');
    if (btnManualEntry) {
        btnManualEntry.addEventListener('click', (e) => {
            e.preventDefault();
            handleManualEntry();
        });
    }

    const btnClearForm = document.getElementById('btn-clear-form-global');
    if (btnClearForm) {
        btnClearForm.addEventListener('click', () => {
            if (confirm('Formdaki tüm veriler silinecek. Emin misiniz?')) {
                studentsQueue = [];
                renderStudentForms([{}]);
                clearDraft();
            }
        });
    }

    // --- File Handling & Drag Drop ---
    const uploadZone = document.getElementById('upload-zone');
    const fileInput = document.getElementById('file-input');
    
    const btnBatchProcess = document.getElementById('btn-batch-process');
    if (btnBatchProcess) {
        btnBatchProcess.addEventListener('click', () => {
            processAllStudents(studentsQueue);
        });
    }

    const btnBatchAddNew = document.getElementById('btn-batch-add-new');
    if (btnBatchAddNew) {
        btnBatchAddNew.addEventListener('click', () => {
            const fileInput = document.getElementById('file-input');
            if (fileInput) {
                fileInput.removeAttribute('capture');
                fileInput.click();
            }
        });
    }

    const fileInputPage2 = document.getElementById('file-input-page2');
    
    function handleMultipleFilesSelection(fileList) {
        if (!fileList || fileList.length === 0) return;
        pendingFiles = Array.from(fileList).filter(f => f.type.startsWith('image/'));
        if (pendingFiles.length === 0) {
            showToast('Lütfen sadece resim dosyaları seçin.', 'error');
            return;
        }
        croppedImages = [];
        page1ImageObj = null;
        isSequentialCapture = false;
        
        const btnAddPage2 = document.getElementById('btn-add-page2-step3');
        if (btnAddPage2) btnAddPage2.style.display = 'inline-flex';
        
        const btnRescan = document.getElementById('btn-rescan');
        if (btnRescan) btnRescan.style.display = 'inline-flex';
        
        handleFile(pendingFiles.shift());
    }
    
    function handleFile(file) {
        if (!file) {
            cleanupCropper();
            
            if (croppedImages.length > 0) {
                for (let i = 0; i < croppedImages.length; i += 2) {
                    studentsQueue.push({ page1: croppedImages[i], page2: croppedImages[i+1] || null });
                }
            }
            processAllStudents(studentsQueue);

            return;
        }
        
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                showCropperForFile(img, {
                    isFirstImage: croppedImages.length === 0,
                    isPage2: isProcessingPage2,
                    hasMoreFiles: pendingFiles.length > 0
                });
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }
    
    if (fileInput) {
        fileInput.addEventListener('change', (e) => {
            handleMultipleFilesSelection(e.target.files);
            e.target.value = '';
        });
    }
    
    if (fileInputPage2) {
        fileInputPage2.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                isSequentialCapture = true;
                isProcessingPage2 = true;
                useCameraForPage2 = !!e.target.getAttribute('capture');
                pendingFiles = []; 
                handleFile(e.target.files[0]);
                e.target.value = '';
            }
        });
    }
    
    const fileInputUpdate = document.getElementById('file-input-update');
    if (fileInputUpdate) {
        fileInputUpdate.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const img = new Image();
                    img.onload = () => {
                        showCropperForFile(img, { isUpdate: true, isPage2: updateState.page === 2 });
                    };
                    img.src = ev.target.result;
                };
                reader.readAsDataURL(e.target.files[0]);
                e.target.value = '';
            }
        });
    }

    window.addEventListener('requestRetake', (e) => {
        updateState = e.detail;
        if (fileInputUpdate) {
            fileInputUpdate.setAttribute('capture', 'environment');
            fileInputUpdate.click();
        }
    });

    window.addEventListener('requestRecrop', (e) => {
        updateState = e.detail;
        if (updateState.record && updateState.record.original) {
            showCropperForFile(updateState.record.original, { isUpdate: true, isPage2: updateState.page === 2 });
        } else {
            showToast('Orijinal görüntü bulunamadı.', 'error');
        }
    });
    
    if (uploadZone) {
        uploadZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            uploadZone.classList.add('dragover');
        });
        uploadZone.addEventListener('dragleave', () => {
            uploadZone.classList.remove('dragover');
        });
        uploadZone.addEventListener('drop', (e) => {
            e.preventDefault();
            uploadZone.classList.remove('dragover');
            handleMultipleFilesSelection(e.dataTransfer.files);
        });
    }
    
    document.addEventListener('paste', (e) => {
        if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA') return;
        if (e.clipboardData && e.clipboardData.files) {
            handleMultipleFilesSelection(e.clipboardData.files);
        }
    });

    // --- Step 3 Page 2 Capture ---
    const fileInputPage2Step3 = document.getElementById('file-input-page2-step3');
    if (fileInputPage2Step3) {
        fileInputPage2Step3.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) {
                isProcessingPage2 = true;
                setActiveStep(STEP_IDS.OCR_PROGRESS);
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const img = new Image();
                    img.onload = async () => {
                        try {
                            const prep = prepareImageForOCR(img);
                            await runOCR(prep.canvas, true, true);
                            showToast('2. sayfa bilgileri eklendi.', 'success');
                            setActiveStep(STEP_IDS.FORM_RESULT);
                            saveDraft();
                        } catch (err) {
                            setActiveStep(STEP_IDS.FORM_RESULT);
                        }
                    };
                    img.src = ev.target.result;
                };
                reader.readAsDataURL(file);
                e.target.value = '';
            }
        });
    }
    
    // --- Cropper UI Handlers ---
    
    function getCurrentOriginalImg() {
        const el = document.getElementById('cropper-image');
        if (!el || !el.src) return null;
        const newImg = new Image();
        newImg.src = el.src;
        return newImg;
    }

    function processNextStep(img, isAddingStudent = false, isSkip = false) {
        const originalImg = isSkip ? img : (getCurrentOriginalImg() || img);
        const imgRecord = { cropped: img, original: originalImg };
        
        croppedImages.push(imgRecord);
        
        if (isSequentialCapture && !isProcessingPage2) {
            page1ImageObj = imgRecord;
            cleanupCropper();
            
            // BACKGROUND OCR
            const prep = prepareImageForOCR(imgRecord.cropped);
            page1BackgroundPromise = runOCR(prep.canvas, true, false, true);
            page1ImageObj.backgroundPromise = page1BackgroundPromise;
            
            setActiveStep(STEP_IDS.PAGE2_UPLOAD);
        } else {
            if (pendingFiles.length > 0) {
                handleFile(pendingFiles.shift());
            } else if (isAddingStudent) {
                studentsQueue.push({ page1: page1ImageObj, page2: imgRecord });
                cleanupCropper();
                croppedImages = [];
                page1ImageObj = null;
                isProcessingPage2 = false;
                isSequentialCapture = false;
                page1BackgroundPromise = null;
                
                const countEl = document.getElementById('batch-queue-count');
                if (countEl) countEl.textContent = studentsQueue.length;
                setActiveStep(STEP_IDS.BATCH_QUEUE);
            } else {
                cleanupCropper();
                if (page1ImageObj && imgRecord) {
                    studentsQueue.push({ page1: page1ImageObj, page2: imgRecord });
                } else if (croppedImages.length > 0) {
                    for (let i = 0; i < croppedImages.length; i += 2) {
                        studentsQueue.push({ page1: croppedImages[i], page2: croppedImages[i+1] || null });
                    }
                }
                processAllStudents(studentsQueue);
            }
        }
    }
    
    initCropperControls({
        onCancel: () => {
            cleanupCropper();
            croppedImages = [];
            pendingFiles = [];
            page1ImageObj = null;
            isProcessingPage2 = false;
            isSequentialCapture = false;
            setActiveStep(STEP_IDS.UPLOAD);
        },
        onSkip: () => {
            const img = document.getElementById('cropper-image');
            const newImg = new Image();
            newImg.src = img.src;
            processNextStep(newImg, false, true);
        },
        onConfirm: () => {
            getCroppedImage((img) => processNextStep(img, false));
        },
        onCropAddStudent: () => {
            getCroppedImage((img) => processNextStep(img, true));
        },
        onCropSkipAddStudent: () => {
            const imgEl = document.getElementById('cropper-image');
            const newImg = new Image();
            newImg.src = imgEl.src;
            processNextStep(newImg, true, true);
        },
        onNext: () => {
            getCroppedImage((img) => processNextStep(img));
        },
        onSkipCaptureNext: () => {
            isSequentialCapture = true;
            const imgEl = document.getElementById('cropper-image');
            const newImg = new Image();
            newImg.src = imgEl.src;
            processNextStep(newImg, false, true);
            if (fileInputPage2) {
                if(useCameraForPage2) fileInputPage2.setAttribute('capture', 'environment');
                else fileInputPage2.removeAttribute('capture');
                fileInputPage2.click();
            }
        },
        onCropCaptureNext: () => {
            isSequentialCapture = true;
            getCroppedImage((img) => {
                processNextStep(img);
                if (fileInputPage2) {
                    if(useCameraForPage2) fileInputPage2.setAttribute('capture', 'environment');
                    else fileInputPage2.removeAttribute('capture');
                    fileInputPage2.click();
                }
            });
        },
        onUpdate: () => {
            getCroppedImage(async (img) => {
                const state = updateState;
                updateState = null;
                const originalImg = getCurrentOriginalImg() || img;
                const imgRecord = { cropped: img, original: originalImg };
                cleanupCropper();
                
                if (state) {
                    const isPage2 = state.page === 2;
                    const studentRecord = studentsQueue[state.index];
                    if (studentRecord) {
                        if (isPage2) studentRecord.page2 = imgRecord;
                        else studentRecord.page1 = imgRecord;
                    }
                    
                    setActiveStep(STEP_IDS.OCR_PROGRESS);
                    try {
                        const prep = prepareImageForOCR(imgRecord.cropped);
                        const result = await runOCR(prep.canvas, true, isPage2);
                        
                        const wrappers = document.querySelectorAll('.student-form-wrapper');
                        const wrapper = Array.from(wrappers).find(w => parseInt(w.dataset.index) === state.index);
                        if (wrapper && result) {
                            populateFormNode(wrapper, result);
                            showToast(`${state.page}. Sayfa başarıyla güncellendi.`, 'success');
                            window.dispatchEvent(new Event('formChanged'));
                        }
                        setActiveStep(STEP_IDS.FORM_RESULT);
                    } catch (err) {
                        console.error('Update OCR Error', err);
                        if (err.name !== 'AbortError' && err.message !== 'Aborted') {
                            setActiveStep(STEP_IDS.FORM_RESULT);
                        }
                    }
                }
            });
        }
    });

    const btnUploadPage2 = document.getElementById('btn-upload-page2');
    const btnCancelPage2 = document.getElementById('btn-cancel-page2');
    if (btnUploadPage2) {
        btnUploadPage2.addEventListener('click', () => {
            useCameraForPage2 = false;
            if (fileInputPage2) {
                fileInputPage2.removeAttribute('capture');
                fileInputPage2.click();
            }
        });
    }
    if (btnCancelPage2) {
        btnCancelPage2.addEventListener('click', () => {
            isSequentialCapture = false;
            isProcessingPage2 = false;
            if (page1ImageObj) {
                processAllStudents([[page1ImageObj, null]]);
            }
        });
    }

    // --- OCR Orchestration ---
    async function processAndRunOCR(img) {
        if (!img) return;
        setActiveStep(STEP_IDS.OCR_PROGRESS);
        try {
            const prep = prepareImageForOCR(img);
            await runOCR(prep.canvas, false, isProcessingPage2);
        } catch (error) {
            console.error(error);
        }
    }

    
    async function processAllStudents(queue) {
        setActiveStep(STEP_IDS.OCR_PROGRESS);
        const progressBar = document.getElementById('progress-bar');
        const progressText = document.getElementById('progress-text');
        if (progressText) progressText.textContent = `${queue.length} öğrencinin belgeleri analiz ediliyor...`;
        
        try {
            const results = [];
            for (let i = 0; i < queue.length; i++) {
                const studentImages = queue[i];
                const page1Record = studentImages.page1;
                const page2Record = studentImages.page2;
                
                const p1 = prepareImageForOCR(page1Record.cropped);
                const p2 = page2Record ? prepareImageForOCR(page2Record.cropped) : null;
                
                let studentResult = {};
                if (progressText) progressText.textContent = `${queue.length} öğrencinin ${i + 1}.si analiz ediliyor...`;
                
                let res1;
                if (page1Record.backgroundPromise) {
                    res1 = await page1Record.backgroundPromise;
                } else {
                    res1 = await runOCR(p1.canvas, true, false);
                }
                
                if (p2) {
                    const res2 = await runOCR(p2.canvas, true, true);
                    studentResult = { ...res1, ...res2 };
                } else {
                    studentResult = res1 || {};
                }
                
                studentResult._page1Record = page1Record;
                studentResult._page2Record = page2Record;
                
                results.push(studentResult);
                
                if (progressBar) {
                    const percent = Math.round(((i + 1) / queue.length) * 100);
                    progressBar.style.width = percent + '%';
                    document.querySelectorAll('#progress-percentage').forEach(el => el.textContent = '%' + percent);
                }
            }
            
            renderStudentForms(results);
            setActiveStep(STEP_IDS.FORM_RESULT);
            showToast(`${queue.length} öğrenci başarıyla analiz edildi.`, 'success');
            saveDraft();
            
        } catch (error) {
            console.error('OCR İşlemi başarısız:', error);
            if (error.name !== 'AbortError' && error.message !== 'Aborted') {
                setActiveStep(STEP_IDS.UPLOAD);
            }
        } finally {
            croppedImages = [];
            page1ImageObj = null;
            isProcessingPage2 = false;
            isSequentialCapture = false;
            studentsQueue = [];
        }
    }
    

    // --- Cancel OCR Wiring ---
    const btnCancelOcr = document.getElementById('btn-cancel-ocr');
    if (btnCancelOcr) {
        btnCancelOcr.addEventListener('click', () => {
            cancelOCR();
            setActiveStep(STEP_IDS.UPLOAD);
        });
    }

    // History restore event listener for cleaning cropper states
    window.addEventListener('historyRestore', () => {
        croppedImages = [];
        page1ImageObj = null;
        isSequentialCapture = false;
        isProcessingPage2 = false;


    });

    // --- Action Buttons (Step 3) ---
    const btnRescan = document.getElementById('btn-rescan');
    const btnCopyOcr = document.getElementById('btn-copy-ocr');
    const btnDownload = document.getElementById('btn-download');
    const btnPrint = document.getElementById('btn-print');

    if (btnRescan) {
        btnRescan.addEventListener('click', () => {
            const fileInput = document.getElementById('file-input');
            if (fileInput) fileInput.click();
        });
    }

    const btnGoHome = document.getElementById('btn-go-home-global');
    if (btnGoHome) {
        btnGoHome.addEventListener('click', () => {
            setActiveStep(STEP_IDS.UPLOAD);
        });
    }

    if (btnCopyOcr) {
        btnCopyOcr.addEventListener('click', () => {
            const rawText = document.getElementById('ocr-raw-text') ? document.getElementById('ocr-raw-text').value : '';
            navigator.clipboard.writeText(rawText).then(() => {
                showToast('Ham OCR metni kopyalandı.', 'success');
            });
        });
    }

    
    document.addEventListener('click', (e) => {
        const btnDownload = e.target.closest('.btn-download-student');
        if (btnDownload) {
            const wrapper = btnDownload.closest('.student-form-wrapper');
            generateAndDownloadPdf(btnDownload, wrapper);
        }
    });

    
    document.addEventListener('click', (e) => {
        const btnPrint = e.target.closest('.btn-print-student');
        if (btnPrint) {
            const wrapper = btnPrint.closest('.student-form-wrapper');
            printDocument(btnPrint, wrapper);
        }
    });

    void initializeConnectivityStatus({
        root: document,
        fetcher: window.fetch.bind(window),
        notify: showToast
    });

    // --- Shortcut Listener ---
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'p') {
            const step3 = document.getElementById('step-3');
            if (step3 && step3.classList.contains('active')) {
                e.preventDefault();
                const btnPrint = document.getElementById('btn-print') || document.querySelector('.btn-print-student');
                if (btnPrint) btnPrint.click();
            }
        }
    });
});

// --- PWA Installation Logic ---
let deferredPrompt;
const isIos = () => /iphone|ipad|ipod/.test(window.navigator.userAgent.toLowerCase());
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

document.addEventListener('DOMContentLoaded', async () => {
    if (!await staffAuthReady) return;
    const installBtn = document.getElementById('btn-install-pwa');
    
    // iOS Handling
    if (installBtn && !isStandalone() && isIos()) {
        installBtn.style.display = 'inline-flex';
        installBtn.addEventListener('click', () => {
            alert("🍎 iOS Cihazlarda Yükleme:\n\n1. Safari'nin alt menüsündeki 'Paylaş' (Kare içinde yukarı ok) butonuna dokunun.\n2. Açılan menüyü aşağı kaydırıp 'Ana Ekrana Ekle' seçeneğine dokunun.\n3. Sağ üstten 'Ekle' diyerek işlemi tamamlayın.");
        });
    }
});

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    
    const installBtn = document.getElementById('btn-install-pwa');
    if (installBtn && !isStandalone()) {
        installBtn.style.display = 'inline-flex';
        
        // Remove old listeners to avoid multiple fires
        const newBtn = installBtn.cloneNode(true);
        installBtn.parentNode.replaceChild(newBtn, installBtn);
        
        newBtn.addEventListener('click', async () => {
            if (deferredPrompt) {
                deferredPrompt.prompt();
                const { outcome } = await deferredPrompt.userChoice;
                if (outcome === 'accepted') {
                    newBtn.style.display = 'none';
                }
                deferredPrompt = null;
            }
        });
    }
});

window.addEventListener('appinstalled', () => {
    const installBtn = document.getElementById('btn-install-pwa');
    if (installBtn) installBtn.style.display = 'none';
    deferredPrompt = null;
});
