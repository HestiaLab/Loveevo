function isCompact() {
    return window.matchMedia('(max-width: 900px)').matches;
}

async function register(callback) {
    if (!('serviceWorker' in navigator)) return;
    try {
        const registration = await navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' });
        if (registration.waiting && navigator.serviceWorker.controller)
            await callback.invokeMethodAsync('OnUpdateReady');
        registration.addEventListener('updatefound', () => {
            const worker = registration.installing;
            if (!worker) return;
            worker.addEventListener('statechange', () => {
                if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                    callback.invokeMethodAsync('OnUpdateReady');
                }
            });
        });
    } catch {
        // Offline support is progressive; the app remains usable without it.
    }
}

async function applyUpdate() {
    const registration = await navigator.serviceWorker?.getRegistration(document.baseURI);
    const worker = registration?.waiting;
    if (!worker) { location.reload(); return; }
    // Only the tab where the user requested the update should reload.
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    worker.postMessage({ type: 'SKIP_WAITING' });
}

window.getLoveevoPwa = () => window.loveevoPwa;

window.loveevoPwa = {
    isCompact,
    register,
    applyUpdate
};
