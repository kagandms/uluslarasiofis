// bridge.js
// İkamet Portalı (Web Sayfası) ile Eklenti (Background) arasında köprü görevi görür.
(() => {
    if (window !== window.top) return;
    const BRIDGE_VERSION = '3.0.1';
    const isStaffRoute = () => window.location.pathname === '/yetkili'
        || window.location.pathname.startsWith('/yetkili/');
    if (!isStaffRoute()) return;
    if (window.__YKN_BRIDGE_LOADED__ && window.__YKN_BRIDGE_VERSION__ === BRIDGE_VERSION) return;
    window.__YKN_BRIDGE_LOADED__ = true;
    window.__YKN_BRIDGE_VERSION__ = BRIDGE_VERSION;

    const isContextInvalidated = (error) => /extension context invalidated/i.test(String(error?.message || error || ''));
    const SESSION_CACHE_TTL_MS = 30_000;
    let cachedAuthenticatedUntil = 0;
    let inFlightSessionCheck = null;
    let sessionCacheGeneration = 0;

    function invalidateStaffSessionCache() {
        sessionCacheGeneration += 1;
        cachedAuthenticatedUntil = 0;
        inFlightSessionCheck = null;
    }

    function hasStaffSession() {
        if (Date.now() < cachedAuthenticatedUntil) {
            return Promise.resolve(true);
        }
        if (inFlightSessionCheck) {
            return inFlightSessionCheck;
        }
        const requestGeneration = sessionCacheGeneration;
        let fetchPromise;
        try {
            fetchPromise = Promise.resolve(fetch('/api/session', {
                credentials: 'same-origin',
                cache: 'no-store'
            }));
        } catch {
            if (requestGeneration === sessionCacheGeneration) {
                cachedAuthenticatedUntil = 0;
            }
            return Promise.resolve(false);
        }
        const sessionCheck = fetchPromise
            .then((response) => {
                if (response?.ok && requestGeneration === sessionCacheGeneration) {
                    cachedAuthenticatedUntil = Date.now() + SESSION_CACHE_TTL_MS;
                    return true;
                }
                if (requestGeneration === sessionCacheGeneration) {
                    cachedAuthenticatedUntil = 0;
                }
                return false;
            })
            .catch(() => {
                if (requestGeneration === sessionCacheGeneration) {
                    cachedAuthenticatedUntil = 0;
                }
                return false;
            })
            .finally(() => {
                if (inFlightSessionCheck === sessionCheck) {
                    inFlightSessionCheck = null;
                }
            });
        inFlightSessionCheck = sessionCheck;
        return sessionCheck;
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('click', (event) => {
            const target = event?.target;
            const element = target && typeof target.closest === 'function'
                ? target
                : target?.parentElement;
            const clickedLogout = element && typeof element.closest === 'function'
                ? Boolean(element.closest('#btn-staff-logout'))
                : target?.id === 'btn-staff-logout';
            if (clickedLogout) {
                invalidateStaffSessionCache();
            }
        }, true);
    }

    const reportBridgeFailure = (payload, error) => {
        const invalidated = isContextInvalidated(error);
        const requiresLogin = error?.code === 'STAFF_SESSION_REQUIRED';
        const message = requiresLogin
            ? 'Yetkili oturumu gerekli. Yeniden giriş yapıp tekrar deneyin.'
            : (invalidated
                ? 'Eklenti güncellendi veya yeniden yüklendi. Bu sayfayı yenileyin ve tekrar deneyin.'
                : 'Eklenti arka planına ulaşılamadı. Eklentinin açık ve güncel olduğundan emin olun.');
        window.postMessage({
            source: 'EXTENSION',
            type: 'EVENT',
            action: 'REQUEST_FAILED',
            requestId: payload?.requestId,
            error: message,
            code: requiresLogin ? 'STAFF_SESSION_REQUIRED' : (invalidated ? 'EXTENSION_CONTEXT_INVALIDATED' : 'BRIDGE_UNAVAILABLE'),
            recoverable: requiresLogin || invalidated
        }, window.location.origin);
    };

    function reportMissingStaffSession(payload) {
        const error = new Error('Staff session is required.');
        error.code = 'STAFF_SESSION_REQUIRED';
        reportBridgeFailure(payload, error);
    }

    function readScreenArea() {
        const screenObj = window.screen || {};
        return {
            availLeft: Number.isFinite(screenObj.availLeft) ? screenObj.availLeft : 0,
            availTop: Number.isFinite(screenObj.availTop) ? screenObj.availTop : 0,
            availWidth: Number.isFinite(screenObj.availWidth) ? screenObj.availWidth : 0,
            availHeight: Number.isFinite(screenObj.availHeight) ? screenObj.availHeight : 0
        };
    }

    function isYknViewOpen() {
        const yknView = document.getElementById('view-ykn');
        const workspaceContent = document.getElementById('workspace-content');
        return Boolean(
            yknView
            && !yknView.hidden
            && !yknView.hasAttribute('hidden')
            && (!workspaceContent || (!workspaceContent.hidden && !workspaceContent.hasAttribute('hidden')))
        );
    }

// Sayfa yüklendiğinde portala eklenti köprüsünün hazır olduğunu bildir
void hasStaffSession().then((isAuthenticated) => {
    if (!isAuthenticated || !isStaffRoute()) return;
    window.postMessage({ source: 'EXTENSION', type: 'PONG', ready: true }, window.location.origin);
});

// Web sayfasından gelen mesajları dinle ve arka plana ilet
window.addEventListener('message', async (event) => {
    // Sadece aynı pencereden ve özel tipli mesajları kabul et
    if (event.source !== window
        || event.origin !== window.location.origin
        || !isStaffRoute()
        || !event.data
        || event.data.source !== 'WEB_APP') {
        return;
    }

    const payload = event.data.payload;
    if (!payload || !payload.action) return;

    // Portal handshake / PING kontrolü
    if (payload.action === 'PING') {
        try {
            if (!await hasStaffSession()) {
                reportMissingStaffSession(payload);
                return;
            }
            // Eski content-script bağlamı, eklenti yenilense bile PING'i alabilir.
            // Runtime'a erişebildiğimizi doğrulamadan köprüyü hazır bildirmeyelim.
            if (typeof chrome === 'undefined' || !chrome?.runtime?.id) {
                throw new Error('Extension context invalidated');
            }
            window.postMessage({
                source: 'EXTENSION',
                type: 'PONG',
                ready: true,
                requestId: payload.requestId
            }, window.location.origin);
        } catch (error) {
            reportBridgeFailure(payload, error);
        }
        return;
    }
    
    // Mesajı eklenti arka planına gönder
    try {
        if (!await hasStaffSession() || !isStaffRoute()) {
            reportMissingStaffSession(payload);
            return;
        }
        if (typeof chrome === 'undefined' || !chrome?.runtime?.sendMessage) {
            reportBridgeFailure(payload, new Error('Extension context invalidated'));
            return;
        }

        chrome.runtime.sendMessage({
            ...payload,
            source: 'IKAMET_PORTAL',
            action: payload.action,
            screenArea: readScreenArea(),
            yknViewOpen: isYknViewOpen()
        }, (response) => {
            if (typeof chrome !== 'undefined' && chrome.runtime?.lastError) {
                reportBridgeFailure(payload, chrome.runtime.lastError);
                return;
            }

            // Arka plandan gelen yanıtı web sayfasına geri gönder (opsiyonel)
            window.postMessage({
                source: 'EXTENSION',
                type: 'RESPONSE',
                action: payload.action,
                requestId: payload.requestId,
                response: response
            }, window.location.origin);
        });
    } catch (err) {
        reportBridgeFailure(payload, err);
    }
});

// Arka plandan gelen olayları (örn. arama sonuçları) dinle ve web sayfasına ilet
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.action === 'OCR_IMAGE') {
            void (async () => {
                if (!await hasStaffSession() || !isStaffRoute()) {
                    return { success: false, error: 'Yetkili oturumu gerekli. Yeniden giriş yapıp tekrar deneyin.' };
                }
                const encodedImage = String(request.imageBase64 || '');
                if (encodedImage.length > 15_000_000 || !/^data:image\/(?:jpeg|png);base64,/i.test(encodedImage)) {
                    return { success: false, error: 'OCR görüntüsü desteklenmiyor.' };
                }
                const binaryImage = atob(encodedImage.replace(/^data:[^,]+,/, ''));
                const imageBytes = Uint8Array.from(binaryImage, (character) => character.charCodeAt(0));
                const response = await fetch('/api/ocr', {
                    method: 'POST',
                    credentials: 'same-origin',
                    cache: 'no-store',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: imageBytes
                });
                if (response.status === 401 || response.status === 403) {
                    invalidateStaffSessionCache();
                    return { success: false, error: 'Yetkili oturumu gerekli. Yeniden giriş yapıp tekrar deneyin.' };
                }
                if (!response.ok) return { success: false, error: 'OCR servisi şu anda kullanılamıyor.' };
                const result = await response.json();
                const text = result.text || result.responses?.[0]?.textAnnotations?.[0]?.description || '';
                return text.trim()
                    ? { success: true, text }
                    : { success: false, error: 'OCR metin döndürmedi.' };
            })().then(sendResponse).catch(() => sendResponse({ success: false, error: 'OCR isteği tamamlanamadı.' }));
            return true;
        }
        if (request.source === 'YOKSIS_DOCUMENT_AUDIT' && isStaffRoute()) {
            if (!globalThis.YKN_PORTAL_SECURITY?.isValidYoksisAuditEvent(request)) {
                sendResponse({ success: false, error: 'YÖKSİS kontrol sonucu doğrulanamadı.' });
                return false;
            }
            void hasStaffSession().then((isAuthenticated) => {
                if (!isAuthenticated || !isStaffRoute()) {
                    sendResponse({ success: false, error: 'Yetkili oturumu gerekli.' });
                    return;
                }
                window.postMessage({
                    source: 'EXTENSION',
                    type: 'EVENT',
                    action: request.action,
                    requestId: request.requestId,
                    scanId: request.scanId,
                    data: request.data
                }, window.location.origin);
                sendResponse({ success: true });
            }).catch(() => sendResponse({ success: false, error: 'YÖKSİS sonucu portala iletilemedi.' }));
            return true;
        }
        if (request.source === 'APPLY_TOPKAPI' && isStaffRoute()) {
            void hasStaffSession().then((isAuthenticated) => {
                if (!isAuthenticated || !isStaffRoute()) return;
                window.postMessage({
                    source: 'EXTENSION',
                    type: 'EVENT',
                    action: request.action,
                    requestId: request.requestId,
                    data: request.data,
                    error: request.error
                }, window.location.origin);
            });
        }
    });
}
})();
