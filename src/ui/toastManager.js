export function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    
    let icon = 'ℹ️';
    if (type === 'success') icon = '✅';
    if (type === 'error') icon = '❌';

    toast.textContent = `${icon} ${message}`;
    
    const toastContainer = document.getElementById('toast-container');
    if (toastContainer) {
        toastContainer.appendChild(toast);
    } else {
        document.body.appendChild(toast);
    }

    const view = document?.defaultView;
    const scheduleFrame = typeof view?.requestAnimationFrame === 'function'
        ? view.requestAnimationFrame.bind(view)
        : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0));
    scheduleFrame(() => toast.classList.add('show'));

    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

// Preserve global access for inline event handlers if needed
const targetWindow = typeof window !== 'undefined'
    ? window
    : (typeof document !== 'undefined' ? document.defaultView : null);
if (targetWindow) {
    targetWindow.showToast = showToast;
}
