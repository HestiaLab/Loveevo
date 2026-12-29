const DB_NAME = 'loveevo';
const DB_VERSION = 1;
const META_KEY = 'app-data';
const LAYOUT_KEY = 'atlas-layout';
let databasePromise;

function openDatabase() {
    if (!databasePromise) {
        databasePromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const database = request.result;
                if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta');
                if (!database.objectStoreNames.contains('photos')) database.createObjectStore('photos', { keyPath: 'id' });
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error ?? new Error('无法打开本地数据库。'));
        });
    }
    return databasePromise;
}

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('本地数据库操作失败。'));
    });
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error?.name === 'QuotaExceededError'
            ? new Error('浏览器空间不足，写入已回滚。请释放空间后重试。')
            : transaction.error ?? new Error('本地事务已中止。'));
        // Requests abort the transaction on failure. Report its final error once.
    });
}

function notifyChanged(type = 'data-changed') {
    try {
        const channel = new BroadcastChannel('loveevo');
        channel.postMessage({ type, at: Date.now() });
        channel.close();
    } catch {
        // Use only a change signal, never personal data, for older browsers.
        try { localStorage.setItem(DB_NAME, String(Date.now()) + Math.random()); } catch { }
    }
}

function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
}

async function blobToBase64(blob) {
    return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

async function loadData() {
    const database = await openDatabase();
    const transaction = database.transaction('meta', 'readonly');
    const data = await requestResult(transaction.objectStore('meta').get(META_KEY)) ?? null;
    // Legacy records need a stable comparison token across reads. Never persist on load.
    for (const item of data?.events ?? []) {
        item.createdAt ??= item.updatedAt ?? item.occurredOn + 'T00:00:00Z';
        item.updatedAt ??= item.createdAt;
    }
    for (const stage of data?.stages ?? []) stage.updatedAt ??= '1970-01-01T00:00:00Z';
    return data;
}

// Drafts are local to this database. Keep binary previews separate so that
// listing drafts and saving keystrokes never have to read or rewrite images.
const DRAFT_KEY = 'draft:';
const PREVIEW_KEY = 'draft-photos:';
const RESET_KEY = 'last-replacement';
const draftRange = () => IDBKeyRange.bound(DRAFT_KEY, DRAFT_KEY + '\uffff');

async function listDrafts() {
    const db = await openDatabase();
    const meta = db.transaction('meta', 'readonly').objectStore('meta');
    const drafts = await requestResult(meta.getAll(draftRange()));
    return drafts.map(({ id, version, item, savedAt }) => ({
        id, version, title: item.title, photoCount: item.photos.length, savedAt
    }));
}

async function readDraft(id) {
    const db = await openDatabase();
    const meta = db.transaction('meta', 'readonly').objectStore('meta');
    const draft = await requestResult(meta.get(DRAFT_KEY + id));
    if (!draft) return null;
    draft.previews = await requestResult(meta.get(PREVIEW_KEY + id)) ?? {};
    return draft;
}

function removeDraft(meta, id) {
    meta.delete(DRAFT_KEY + id);
    meta.delete(PREVIEW_KEY + id);
}

async function discardDraft(id, version) {
    const db = await openDatabase();
    const tx = db.transaction('meta', 'readwrite');
    const meta = tx.objectStore('meta');
    const current = await requestResult(meta.get(DRAFT_KEY + id));
    if (!current || current.version !== version) return false;
    removeDraft(meta, id);
    await transactionDone(tx);
    notifyChanged('draft-changed');
    return true;
}

async function writeDraft(draft, expectedVersion, previews, baseRevision) {
    const db = await openDatabase();
    const tx = db.transaction('meta', 'readwrite');
    const meta = tx.objectStore('meta');
    const previous = await requestResult(meta.get(DRAFT_KEY + draft.id));
    if ((previous?.version ?? null) !== expectedVersion) return false;
    if ((await requestResult(meta.get(RESET_KEY)) ?? 0) > baseRevision) return false;
    if (!draft.isNew) {
        const data = await requestResult(meta.get(META_KEY));
        if (!data?.events.some(item => item.id === draft.item.id && !item.deletedAt)) return false;
    }
    try {
        meta.put(draft, DRAFT_KEY + draft.id);
        if (previews != null) meta.put(previews, PREVIEW_KEY + draft.id);
    } catch (error) {
        tx.abort();
        if (error.name === 'QuotaExceededError') throw new Error('浏览器空间不足，写入已回滚。请释放空间后重试。');
        throw error;
    }
    await transactionDone(tx);
    notifyChanged('draft-changed');
    return true;
}

async function commitData(data, photosToPut, photosToDelete, replaceAll, expectedRevision, layoutToSave, draft, restore) {
    // IndexedDB serializes overlapping read/write transactions, even without Web Locks.
    // Prepare blobs first so decoding errors cannot leave a partially queued write.
    const records = (photosToPut ?? []).map(item => ({
        id: item.id,
        blob: new Blob([typeof item.data === 'string' ? base64ToBytes(item.data) : item.data], { type: item.contentType }),
        contentType: item.contentType,
        savedAt: new Date().toISOString()
    }));
    const database = await openDatabase();
    const transaction = database.transaction(['meta', 'photos'], 'readwrite');
    const meta = transaction.objectStore('meta');
    const photos = transaction.objectStore('photos');
    const current = await requestResult(meta.get(META_KEY));
    const revision = current?.revision ?? 0;
    if (expectedRevision != null && revision !== expectedRevision) return 'conflict';

    if (draft) {
        if ((await requestResult(meta.get(RESET_KEY)) ?? 0) > draft.baseRevision) return 'draft-conflict';
        const saved = await requestResult(meta.get(DRAFT_KEY + draft.id));
        if ((saved?.version ?? null) !== (draft.version ?? null)) return 'draft-conflict';
    }
    if (replaceAll && restore?.checkLayout &&
        (await requestResult(meta.get(LAYOUT_KEY)) ?? null) !== (restore.expectedLayout ?? null)) return 'conflict';
    if (replaceAll && restore?.expected) {
        const entries = await requestResult(meta.getAll(draftRange()));
        if (entries.length !== Object.keys(restore.expected).length ||
            entries.some(d => restore.expected[d.id] !== d.version)) return 'conflict';
    }
    const removed = new Set();
    if (!replaceAll && current?.events.length > data.events.length) {
        const retained = new Set(data.events.map(item => item.id));
        for (const entry of await requestResult(meta.getAll(draftRange()))) {
            if (!entry.isNew && !retained.has(entry.item.id)) removed.add(entry.id);
        }
    }
    try {
        if (replaceAll) {
            meta.clear();
            photos.clear();
            meta.put(revision + 1, RESET_KEY);
            for (const { previews, ...entry } of restore?.items ?? []) {
                meta.put(entry, DRAFT_KEY + entry.id);
                if (previews) meta.put(previews, PREVIEW_KEY + entry.id);
            }
        }
        if (draft) removeDraft(meta, draft.id);
        for (const id of removed) removeDraft(meta, id);
        meta.put({ ...data, revision: revision + 1 }, META_KEY);
        if (layoutToSave != null) meta.put(layoutToSave, LAYOUT_KEY);
        for (const record of records) photos.put(record);
        for (const id of photosToDelete ?? []) photos.delete(id);
    } catch (error) {
        transaction.abort();
        if (error.name === 'QuotaExceededError') throw new Error('浏览器空间不足，写入已回滚。请释放空间后重试。');
        throw error;
    }
    await transactionDone(transaction);
    notifyChanged();
    return revision + 1;
}

async function getPhotoBytes(photoId) {
    const database = await openDatabase();
    const transaction = database.transaction('photos', 'readonly');
    const record = await requestResult(transaction.objectStore('photos').get(photoId));
    return record ? new Uint8Array(await record.blob.arrayBuffer()) : null;
}

async function getPhotoDataUrl(photoId) {
    const database = await openDatabase();
    const transaction = database.transaction('photos', 'readonly');
    const record = await requestResult(transaction.objectStore('photos').get(photoId));
    if (!record) return null;
    return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error ?? new Error('无法读取照片。'));
        reader.readAsDataURL(record.blob);
    });
}

async function getStorageUsage() {
    if (!navigator.storage?.estimate) return { usageBytes: 0, quotaBytes: 0 };
    const estimate = await navigator.storage.estimate();
    return { usageBytes: estimate.usage ?? 0, quotaBytes: estimate.quota ?? 0 };
}

async function getLayout() {
    const database = await openDatabase();
    const transaction = database.transaction('meta', 'readonly');
    return await requestResult(transaction.objectStore('meta').get(LAYOUT_KEY)) ?? null;
}

async function saveLayout(xml, expected) {
    const database = await openDatabase();
    const transaction = database.transaction('meta', 'readwrite');
    const meta = transaction.objectStore('meta');
    const current = await requestResult(meta.get(LAYOUT_KEY)) ?? null;
    if (current === xml) return true;
    if (current !== expected) return false;
    meta.put(xml, LAYOUT_KEY);
    await transactionDone(transaction);
    return true;
}

async function compressImage(base64, contentType, maxDimension = 1600) {
    const blob = new Blob([base64ToBytes(base64)], { type: contentType });
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: true });
    try {
        if (!context) throw new Error('浏览器无法处理图片。');
        context.drawImage(bitmap, 0, 0, width, height);
    } finally { bitmap.close(); }
    const compressed = await new Promise((resolve, reject) => {
        canvas.toBlob(result => result ? resolve(result) : reject(new Error('图片压缩失败。')), 'image/webp', 0.86);
    });
    const bytes = new Uint8Array(await compressed.arrayBuffer());
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const sha256 = Array.from(new Uint8Array(hash)).map(value => value.toString(16).padStart(2, '0')).join('');
    return {
        base64: bytesToBase64(bytes),
        contentType: 'image/webp',
        width,
        height,
        sizeBytes: bytes.byteLength,
        sha256
    };
}

// LV01 | 16-byte salt | 12-byte IV | authenticated ZIP and GCM tag.
// Keep the KDF parameters fixed for this version and authenticate the entire header.
async function protectBackup(bytes, password, decrypt) {
    const magic = new TextEncoder().encode('LV01');
    if (decrypt && !magic.every((b, i) => b === bytes[i])) {
        if (bytes[0] === 80 && bytes[1] === 75) return bytes;
        throw new Error('请选择 Loveevo ZIP 或加密备份。');
    }
    if (!password) throw new Error('请勾选密码保护并输入备份密码。');
    if (!crypto.subtle) throw new Error('此环境不支持加密备份。');
    const header = decrypt ? bytes.slice(0, 32) : crypto.getRandomValues(new Uint8Array(32));
    header.set(magic);
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({
        name: 'PBKDF2', salt: header.slice(4, 20), iterations: 600000, hash: 'SHA-256'
    }, material, { name: 'AES-GCM', length: 256 }, false, [decrypt ? 'decrypt' : 'encrypt']);
    const params = { name: 'AES-GCM', iv: header.slice(20), additionalData: header };
    if (decrypt) {
        try { return new Uint8Array(await crypto.subtle.decrypt(params, key, bytes.subarray(32))); }
        catch { throw new Error('密码错误或备份已损坏。'); }
    }
    const ciphertext = await crypto.subtle.encrypt(params, key, bytes);
    const result = new Uint8Array(32 + ciphertext.byteLength);
    result.set(header);
    result.set(new Uint8Array(ciphertext), 32);
    return result;
}

function downloadFile(bytes, fileName, contentType) {
    if (typeof bytes === 'string') bytes = base64ToBytes(bytes);
    const url = URL.createObjectURL(new Blob([bytes], { type: contentType }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function connect(callback) {
    let channel;
    try { channel = new BroadcastChannel('loveevo'); } catch { }
    if (channel) channel.onmessage = event => callback.invokeMethodAsync('OnDataChanged', event.data);
    const onStorage = event => {
        if (event.key === DB_NAME || event.key === null) callback.invokeMethodAsync('OnDataChanged', { type: 'storage' });
    };
    window.addEventListener('storage', onStorage);
    return {
        dispose() {
            channel?.close();
            window.removeEventListener('storage', onStorage);
        }
    };
}

const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
function setTheme(theme) {
    const root = document.documentElement;
    root.dataset.themePreference = theme;
    root.dataset.theme = theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : theme;
}
systemTheme.addEventListener?.('change', () => {
    if (document.documentElement.dataset.themePreference === 'system') setTheme('system');
});

function reloadForUpdate() {
    navigator.serviceWorker?.getRegistrations().then(registrations => {
        for (const registration of registrations) registration.update();
    });
    window.location.reload();
}

function setBeforeUnload(enabled) {
    if (enabled) {
        window.onbeforeunload = event => {
            event.preventDefault();
            event.returnValue = '';
        };
    } else {
        window.onbeforeunload = null;
    }
}

function enhanceAccessibility() {
    const update = () => {
        document.querySelectorAll('.atlas-v2-splitter[role="separator"]').forEach(element => {
            if (element.hasAttribute('aria-valuenow')) return;
            const text = element.getAttribute('aria-valuetext') ?? '';
            const match = text.match(/(\d+(?:\.\d+)?)\s*(?:pixels|%)/);
            element.setAttribute('aria-valuenow', match ? match[1] : '50');
        });
    };
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-valuetext'] });
    update();
    return { dispose: () => observer.disconnect() };
}

function drawBarChart(canvas, items, color = '#d97793') {
    const context = canvas.getContext('2d');
    if (!context || items.length === 0) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.scale(ratio, ratio);
    context.clearRect(0, 0, width, height);
    const styles = getComputedStyle(canvas);
    const textColor = styles.getPropertyValue('--chart-text').trim() || '#6d6270';
    const gridColor = styles.getPropertyValue('--chart-grid').trim() || 'rgba(120,100,115,.14)';
    const padding = { top: 14, right: 10, bottom: 28, left: 30 };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;
    const max = Math.max(1, ...items.map(item => item.value));
    context.strokeStyle = gridColor;
    context.lineWidth = 1;
    for (let index = 0; index <= 4; index += 1) {
        const y = padding.top + chartHeight * index / 4;
        context.beginPath();
        context.moveTo(padding.left, y);
        context.lineTo(width - padding.right, y);
        context.stroke();
    }
    const slot = chartWidth / items.length;
    const barWidth = Math.max(4, Math.min(28, slot * 0.58));
    context.font = '11px system-ui, sans-serif';
    context.fillStyle = textColor;
    context.textAlign = 'right';
    for (let index = 0; index <= 4; index += 1) {
        const value = Math.round(max * (4 - index) / 4);
        context.fillText(String(value), padding.left - 7, padding.top + chartHeight * index / 4 + 4);
    }
    items.forEach((item, index) => {
        const barHeight = chartHeight * item.value / max;
        const x = padding.left + slot * index + (slot - barWidth) / 2;
        const y = padding.top + chartHeight - barHeight;
        const gradient = context.createLinearGradient(0, y, 0, padding.top + chartHeight);
        gradient.addColorStop(0, color);
        gradient.addColorStop(1, `${color}88`);
        context.fillStyle = gradient;
        context.beginPath();
        context.roundRect(x, y, barWidth, barHeight, [5, 5, 2, 2]);
        context.fill();
        context.fillStyle = textColor;
        context.textAlign = 'center';
        context.fillText(item.label, x + barWidth / 2, height - 8);
    });
}

function drawDonutChart(canvas, items) {
    const context = canvas.getContext('2d');
    if (!context) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.scale(ratio, ratio);
    context.clearRect(0, 0, width, height);
    const total = items.reduce((sum, item) => sum + item.value, 0);
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(width, height) / 2 - 12;
    const inner = radius * 0.62;
    if (total === 0) {
        context.strokeStyle = 'rgba(130,110,125,.16)';
        context.lineWidth = radius - inner;
        context.beginPath();
        context.arc(centerX, centerY, (radius + inner) / 2, 0, Math.PI * 2);
        context.stroke();
        return;
    }
    let angle = -Math.PI / 2;
    for (const item of items) {
        const slice = Math.PI * 2 * item.value / total;
        context.beginPath();
        context.arc(centerX, centerY, radius, angle, angle + slice);
        context.arc(centerX, centerY, inner, angle + slice, angle, true);
        context.closePath();
        context.fillStyle = item.color;
        context.fill();
        angle += slice;
    }
    context.fillStyle = getComputedStyle(canvas).getPropertyValue('--chart-text').trim() || '#6d6270';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = '600 22px system-ui, sans-serif';
    context.fillText(String(total), centerX, centerY - 6);
    context.font = '11px system-ui, sans-serif';
    context.fillText('条记录', centerX, centerY + 16);
}

// Keep a bounded cache of small previews in this page only.
const thumbnailCache = new Map();
const thumbnailReads = new Map();
const thumbnailJobs = new WeakMap();
const watchedThumbnails = new Map();
let nextThumbnailId = 0;
let thumbnailGeneration = 0;
async function loadThumbnail(image) {
    const job = thumbnailJobs.get(image);
    if (!job || !image.isConnected) return;
    const { id, hash } = job;
    const key = /^[0-9a-f]{64}$/i.test(hash) ? hash : id + ':' + hash;
    const generation = thumbnailGeneration;
    let url = thumbnailCache.get(key);
    if (url) {
        thumbnailCache.delete(key);
        thumbnailCache.set(key, url);
    } else {
        const pending = thumbnailReads.get(key) ?? buildThumbnail(id, key, generation);
        thumbnailReads.set(key, pending);
        try { url = await pending; }
        finally { if (thumbnailReads.get(key) === pending) thumbnailReads.delete(key); }
    }
    if (url && generation === thumbnailGeneration && thumbnailJobs.get(image) === job && image.isConnected)
        image.src = url;
}

async function buildThumbnail(id, key, generation) {
    let url;
    const db = await openDatabase();
    const record = await requestResult(db.transaction('photos').objectStore('photos').get(id));
    if (!record || generation !== thumbnailGeneration) return;
    try {
        const bitmap = await createImageBitmap(record.blob);
        try {
            const scale = Math.min(1, 440 / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            url = canvas.toDataURL('image/webp', 0.8);
        } finally { bitmap.close(); }
        if (generation !== thumbnailGeneration) return;
        thumbnailCache.set(key, url);
        if (thumbnailCache.size > 80) thumbnailCache.delete(thumbnailCache.keys().next().value);
    } catch { url = await getPhotoDataUrl(id); }
    return url;
}
const thumbnailObserver = typeof IntersectionObserver === 'undefined' ? null :
    new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            thumbnailObserver.unobserve(entry.target);
            loadThumbnail(entry.target).catch(() => entry.target.removeAttribute('src'));
        }
    }, { rootMargin: '240px' });

function previewGestures(dialog) {
    const area = dialog.querySelector('.lv-preview-image');
    const points = new Map();
    let scale, x, y, start, base, distance, pinched;
    function render() {
        const limitX = area.clientWidth * (scale - 1) / 2;
        const limitY = area.clientHeight * (scale - 1) / 2;
        x = Math.max(-limitX, Math.min(limitX, x));
        y = Math.max(-limitY, Math.min(limitY, y));
        area.style.setProperty('--photo-transform', 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')');
    }
    function reset() { points.clear(); x = y = 0; scale = 1; render(); }
    area.resetZoom = reset;
    reset();
    function span() {
        const [a, b] = points.values();
        return Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    }
    area.onpointerdown = e => {
        if (e.button !== 0) return;
        area.setPointerCapture(e.pointerId);
        points.set(e.pointerId, e);
        if (points.size === 1) { start = e; pinched = false; }
        else { pinched = true; base = scale; distance = span(); }
    };
    let frame;
    area.onpointermove = e => {
        const last = points.get(e.pointerId);
        if (!last) return;
        points.set(e.pointerId, e);
        if (points.size >= 2) scale = Math.min(5, Math.max(1, base * span() / distance));
        else if (scale > 1) { x += e.clientX - last.clientX; y += e.clientY - last.clientY; }
        frame ??= requestAnimationFrame(() => { frame = undefined; render(); });
    };
    area.onpointerup = e => {
        if (!points.delete(e.pointerId) || pinched || scale > 1) return;
        const dx = e.clientX - start.clientX;
        if (Math.abs(dx) > Math.max(48, Math.abs(e.clientY - start.clientY) * 1.5))
            dialog.querySelector(dx < 0 ? 'footer button:last-child' : 'footer button:first-child').click();
    };
    area.onpointercancel = () => points.clear();
    area.ondblclick = () => { scale = scale === 1 ? 2 : 1; render(); };
    dialog.zoomPhoto = () => { scale = scale === 1 ? 2 : 1; render(); };
}

window.getLoveevo = () => window.loveevo;

window.loveevo = {
    focusDate(position) {
        const element = document.getElementById('date-' + position);
        element?.focus();
        element?.scrollIntoView({ block: 'center' });
    },
    showConfirmation(dialog) {
        if (dialog.open) return;
        // Resolve cancellation synchronously. A delayed close event from an old
        // prompt must never dismiss a second prompt opened by the same keypress.
        dialog.oncancel = event => {
            event.preventDefault();
            dialog.querySelector('button').click();
        };
        dialog.addEventListener('click', event => {
            if (event.target.closest('button')) dialog.close();
        });
        dialog.showModal();
    },
    watchThumbnail(image, id, hash) {
        image.removeAttribute('src');
        thumbnailJobs.set(image, { id, hash });
        const token = ++nextThumbnailId;
        watchedThumbnails.set(token, image);
        if (thumbnailObserver) thumbnailObserver.observe(image);
        else loadThumbnail(image).catch(() => image.removeAttribute('src'));
        return token;
    },
    releaseThumbnail(token) {
        // The DOM node can already be detached when Blazor disposes a card.
        const image = watchedThumbnails.get(token);
        if (!image) return;
        watchedThumbnails.delete(token);
        thumbnailJobs.delete(image);
        thumbnailObserver?.unobserve(image);
    },
    clearThumbnails() { thumbnailGeneration++; thumbnailCache.clear(); thumbnailReads.clear(); },
    showPreview(dialog) { previewGestures(dialog); dialog.showModal(); },
    resetZoom(dialog) { dialog.querySelector('.lv-preview-image').resetZoom?.(); },
    zoomPhoto(dialog) { dialog.zoomPhoto(); },
    closePreview(dialog) { dialog.close(); },
    pageOffset() { return document.querySelector('.lv-timeline-page')?.scrollTop ?? 0; },
    restorePosition(offset, id) {
        requestAnimationFrame(() => {
            const page = document.querySelector('.lv-timeline-page');
            if (!page) return;
            page.scrollTop = offset;
            document.getElementById('memory-' + id)?.focus({ preventScroll: true });
        });
    },
    focusMemory(id) {
        const card = document.getElementById('memory-' + id);
        card?.focus({ preventScroll: true });
        card?.scrollIntoView({ block: 'center' });
    },
    async snapshotDrafts() {
        const db = await openDatabase();
        const meta = db.transaction('meta').objectStore('meta');
        const entries = await requestResult(meta.getAll(draftRange()));
        return Promise.all(entries.map(async draft => ({
            ...draft, previews: await requestResult(meta.get(PREVIEW_KEY + draft.id)) ?? {}
        })));
    },
    listDrafts,
    readDraft,
    discardDraft,
    writeDraft,
    loadData,
    commitData,
    getPhotoBytes,
    async photoDigest(bytes) {
        return crypto.subtle ? new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)) : null;
    },
    getPhotoDataUrl,
    getStorageUsage,
    async inspectPhotos() {
        const db = await openDatabase();
        const tx = db.transaction(['meta', 'photos']);
        const [data, keys] = await Promise.all([
            requestResult(tx.objectStore('meta').get(META_KEY)),
            requestResult(tx.objectStore('photos').getAllKeys())
        ]);
        const unused = new Set(keys);
        let missing = 0;
        for (const event of data?.events ?? [])
            for (const photo of event.photos ?? []) if (!unused.delete(photo.id)) missing++;
        return '缺失或重复引用 ' + missing + ' 张 · 未关联 ' + unused.size + ' 张。未删除任何文件。';
    },
    getLayout,
    saveLayout,
    compressImage,
    downloadFile,
    async downloadPhotos(reference, revision) {
        const bytes = await reference.arrayBuffer();
        const current = await loadData();
        if (current.revision !== revision || current.preferences.privacyMode) throw Error('相册已变更');
        downloadFile(bytes, 'loveevo-photos.zip', 'application/zip');
    },
    protectBackup,
    async backupTime(timestamp) {
        const db = await openDatabase();
        const tx = db.transaction('meta', timestamp ? 'readwrite' : 'readonly');
        const meta = tx.objectStore('meta');
        if (!timestamp) return (await requestResult(meta.get('confirmed-export'))) ?? null;
        meta.put(timestamp, 'confirmed-export');
        await transactionDone(tx);
        return timestamp;
    },
    connect,
    setTheme,
    reloadForUpdate,
    setBeforeUnload,
    enhanceAccessibility,
    drawBarChart,
    drawDonutChart
};
