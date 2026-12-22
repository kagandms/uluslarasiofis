const LOGIN_ERROR_MESSAGES = Object.freeze({
    400: 'Kullanıcı adı ve şifre alanlarını kontrol edin.',
    401: 'Kullanıcı adı veya şifre hatalı. Bilgilerinizi kontrol edip tekrar deneyin.',
    429: 'Çok fazla başarısız giriş denemesi yapıldı. Bir süre sonra tekrar deneyin.',
    503: 'Giriş şu anda kullanılamıyor. Lütfen daha sonra tekrar deneyin.'
});
const LOGIN_DEVICE_STORAGE_KEY = 'staff-login-device-id';
const REMEMBER_ME_STORAGE_KEY = 'staff-login-remember-me';

function restoreRememberMePreference(checkbox) {
    if (!checkbox) return;
    try {
        checkbox.checked = window.localStorage.getItem(REMEMBER_ME_STORAGE_KEY) === 'true';
    } catch (error) {
        console.warn('Remember-me preference could not be read.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
}

function saveRememberMePreference(checkbox) {
    if (!checkbox) return;
    try {
        window.localStorage.setItem(REMEMBER_ME_STORAGE_KEY, String(checkbox.checked));
    } catch (error) {
        console.warn('Remember-me preference could not be saved.', { errorName: error?.name || 'UNKNOWN_ERROR' });
    }
}

function getLoginDeviceId() {
    try {
        const storedDeviceId = window.localStorage.getItem(LOGIN_DEVICE_STORAGE_KEY);
        if (storedDeviceId && /^[a-zA-Z0-9_-]{20,128}$/.test(storedDeviceId)) return storedDeviceId;
        const deviceId = crypto.randomUUID();
        window.localStorage.setItem(LOGIN_DEVICE_STORAGE_KEY, deviceId);
        return deviceId;
    } catch {
        return crypto.randomUUID();
    }
}

async function requestSession() {
    const response = await fetch('/api/staff/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store'
    });
    return readStaffSessionState(response);
}

/**
 * Reads the authenticated state returned by the D1-backed staff session API.
 * @param {Response} response The response from `/api/staff/auth/session`.
 * @returns {Promise<'authenticated' | 'unauthenticated' | 'error'>} The validated session state.
 */
export async function readStaffSessionState(response) {
    if (response.status === 401) return 'unauthenticated';
    if (!response.ok) return 'error';

    try {
        const payload = await response.json();
        return payload?.authenticated === true ? 'authenticated' : 'error';
    } catch {
        return 'error';
    }
}

function setAlert(alertElement, message) {
    if (!alertElement) return;
    alertElement.textContent = message;
    alertElement.hidden = !message;
}

/**
 * Verifies the server session and installs staff login and logout controls.
 * @returns {Promise<boolean>} Resolves when the staff application may initialize.
 */
export async function initStaffAuth() {
    const loginOverlay = document.getElementById('login-overlay');
    const appContent = document.getElementById('app-content');
    const loginForm = document.getElementById('login-form');
    const usernameInput = document.getElementById('login-username');
    const passwordInput = document.getElementById('login-password');
    const rememberCheckbox = document.getElementById('login-remember');
    restoreRememberMePreference(rememberCheckbox);
    rememberCheckbox?.addEventListener('change', () => saveRememberMePreference(rememberCheckbox));
    const loginButton = document.getElementById('btn-login-submit');
    const loginError = document.getElementById('login-error');
    const logoutButton = document.getElementById('btn-staff-logout');
    const globalError = document.getElementById('staff-global-error');
    const loginDeviceId = getLoginDeviceId();
    let resolveAuthorization;
    const authorization = new Promise((resolve) => {
        resolveAuthorization = resolve;
    });

    const setAuthorized = (isAuthorized) => {
        if (appContent) appContent.hidden = !isAuthorized;
        if (loginOverlay) {
            loginOverlay.hidden = isAuthorized;
            loginOverlay.style.display = isAuthorized ? 'none' : 'flex';
        }
        if (isAuthorized) {
            setAlert(loginError, '');
            setAlert(globalError, '');
            resolveAuthorization(true);
        }
    };

    const isLoginVisible = () => Boolean(loginOverlay) && !loginOverlay.hidden;

    // Kayıtlı bilgiler otomatik dolduğunda Enter'ın çalışması için odak giriş kutusunda başlar.
    const focusLoginField = () => {
        const isTyping = document.activeElement && document.activeElement !== document.body;
        if (!isLoginVisible() || isTyping) return;
        (usernameInput?.value ? passwordInput : usernameInput)?.focus();
    };

    // Odak hiçbir alanda değilken basılan Enter tarayıcıda formu göndermez; burada gönderilir.
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.defaultPrevented || event.repeat || event.isComposing) return;
        if (event.target !== document.body || !isLoginVisible() || !loginButton || loginButton.disabled) return;
        event.preventDefault();
        loginForm?.requestSubmit();
    });

    const verifySession = async () => {
        try {
            const sessionState = await requestSession();
            if (sessionState === 'authenticated') {
                setAuthorized(true);
                return;
            }
            setAuthorized(false);
            focusLoginField();
            if (sessionState === 'error') {
                setAlert(loginError, 'Oturum doğrulanamadı. Bağlantınızı kontrol edip yeniden deneyin.');
            }
        } catch {
            setAuthorized(false);
            setAlert(loginError, 'Oturum doğrulanamadı. Bağlantınızı kontrol edip yeniden deneyin.');
        }
    };

    loginForm?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!loginButton || !usernameInput || !passwordInput) return;

        const originalContent = loginButton.innerHTML;
        loginButton.disabled = true;
        loginButton.innerHTML = '<span class="spinner" aria-hidden="true"></span> Bekleyiniz...';
        setAlert(loginError, '');

        try {
            const response = await fetch('/api/staff/auth/login', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Staff-Login-Device': loginDeviceId
                },
                body: JSON.stringify({
                    username: usernameInput.value,
                    password: passwordInput.value,
                    rememberMe: rememberCheckbox?.checked === true
                })
            });
            let result;
            try {
                result = await response.json();
            } catch {
                result = null;
            }

            if (!response.ok || result?.success !== true) {
                setAlert(loginError, LOGIN_ERROR_MESSAGES[response.status] || 'Giriş tamamlanamadı. Lütfen tekrar deneyin.');
                return;
            }

            const sessionState = await requestSession();
            if (sessionState !== 'authenticated') {
                setAlert(loginError, 'Oturum doğrulanamadı. Lütfen tekrar giriş yapın.');
                return;
            }
            passwordInput.value = '';
            setAuthorized(true);
        } catch {
            setAlert(loginError, 'Giriş tamamlanamadı. Bağlantınızı kontrol edip tekrar deneyin.');
        } finally {
            loginButton.innerHTML = originalContent;
            loginButton.disabled = false;
        }
    });

    logoutButton?.addEventListener('click', async () => {
        logoutButton.disabled = true;
        setAlert(globalError, '');
        try {
            const response = await fetch('/api/staff/auth/logout', {
                method: 'POST',
                credentials: 'same-origin'
            });
            if (!response.ok) {
                setAlert(globalError, 'Çıkış yapılamadı. Lütfen tekrar deneyin.');
                return;
            }
            window.location.assign('/');
        } catch {
            setAlert(globalError, 'Çıkış yapılamadı. Bağlantınızı kontrol edip tekrar deneyin.');
        } finally {
            logoutButton.disabled = false;
        }
    });

    await verifySession();
    return authorization;
}
