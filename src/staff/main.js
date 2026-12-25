import { initializePhysicalIntakeManager } from './physical-intake-manager.js';
import { initializeScannerManager } from './scanner-manager.js';
import { initTheme } from '../ui/themeManager.js';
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
import { clearLegacyCoverStorage } from './legacyCoverStorage.js';

clearLegacyCoverStorage(window);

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
    if (viewName === 'ykn') void loadCropper(window).catch(() => {});
    if (viewName === 'yoksis-audit') void loadXlsx(window).catch(() => {});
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
    try { initTebligatSearch(); } catch (e) { console.error('initTebligatSearch error:', e); }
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

    schedulePdfReaderWarmUp();

    void initializeConnectivityStatus({
        root: document,
        fetcher: window.fetch.bind(window),
        notify: showToast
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
