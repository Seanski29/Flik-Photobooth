const displaySocket = io('http://localhost:3001');
const displayScreen = document.getElementById('displayScreen');
const displayEventImage = document.getElementById('displayEventImage');
const displayEventVideo = document.getElementById('displayEventVideo');
const displayLiveImage = document.getElementById('displayLiveImage');
const displayPrintOverlay = document.getElementById('displayPrintOverlay');
const displayPrintImage = document.getElementById('displayPrintImage');
const displayPrintCountdown = document.getElementById('displayPrintCountdown');
const capturedPreviewColumn = document.getElementById('capturedPreviewColumn');
const displayPlaceholder = document.getElementById('displayPlaceholder');
const countdownOverlay = document.getElementById('countdownOverlay');
const countdownImage = document.getElementById('countdownImage');
const countdownText = document.getElementById('countdownText');
const countdownPositionGuide = document.getElementById('countdownPositionGuide');
const countdownSlots = document.getElementById('countdownSlots');
const countdownWidth = document.getElementById('countdownWidth');
const countdownWidthValue = document.getElementById('countdownWidthValue');
const countdownPositionLabel = document.getElementById('countdownPositionLabel');
const editCountdownPosition = document.getElementById('editCountdownPosition');
const resetCountdownPosition = document.getElementById('resetCountdownPosition');
const displayImageUpload = document.getElementById('displayImageUpload');
const pendingImagePreview = document.getElementById('pendingImagePreview');
const pendingVideoPreview = document.getElementById('pendingVideoPreview');
const saveDisplayImageButton = document.getElementById('saveDisplayImage');
const displayMessage = document.getElementById('displayMessage');
const fullscreenToggle = document.getElementById('fullscreenToggle');
let displayMode = 'event';
let displayFilterKey = 'NORMAL';
let displayPrintUrl = '';
let displayPrintRemaining = null;
let capturedPreviews = [];
let currentCountdown = null;
let timerPosition = { x: 50, y: 50, width: 20 };
let countdownImages = {};
let pendingMediaData = '';
let displayGraphicUrl = '';
let displayGraphicType = 'image';
let isEditingTimerPosition = false;
let timerDragOffset = { x: 0, y: 0 };
let filterPresets = {
    NORMAL: { intensity: 100, grayscale: 0, sepia: 0, contrast: 100, brightness: 100, saturation: 100, hue: 0, invert: 0, blur: 0 },
    NOIR: { intensity: 100, grayscale: 100, sepia: 0, contrast: 140, brightness: 95, saturation: 100, hue: 0, invert: 0, blur: 0 },
    FILM_II: { intensity: 100, grayscale: 0, sepia: 20, contrast: 110, brightness: 100, saturation: 180, hue: -5, invert: 0, blur: 0 }
};
const isDisplayPopout = new URLSearchParams(window.location.search).get('popout') === '1';
let isDraggingTimer = false;
let cachedEventMediaUrl = '';

if (isDisplayPopout) {
    document.body.classList.add('display-popout');
}

function openDisplayAssetDatabase() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) {
            reject(new Error('IndexedDB is unavailable in this browser.'));
            return;
        }
        const request = indexedDB.open('flik-display-assets', 1);
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains('images')) {
                request.result.createObjectStore('images');
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('Unable to open local display storage.'));
    });
}

async function saveIdleMediaToIndexedDB(dataUrl) {
    const blob = await fetch(dataUrl).then(response => response.blob());
    const database = await openDisplayAssetDatabase();
    try {
        await new Promise((resolve, reject) => {
            const transaction = database.transaction('images', 'readwrite');
            transaction.objectStore('images').put(blob, 'idle-event-picture');
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(transaction.error || new Error('Unable to persist idle event media locally.'));
            transaction.onabort = () => reject(transaction.error || new Error('Saving idle event media locally was aborted.'));
        });
    } finally {
        database.close();
    }
}

async function loadIdleMediaFromIndexedDB() {
    const database = await openDisplayAssetDatabase();
    try {
        return await new Promise((resolve, reject) => {
            const request = database.transaction('images', 'readonly').objectStore('images').get('idle-event-picture');
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error || new Error('Unable to read locally saved event media.'));
        });
    } finally {
        database.close();
    }
}

function cssFilter(filter) {
    const amount = Number(filter.intensity) / 100;
    const scale = (value, neutral) => neutral + (Number(value) - neutral) * amount;
    return [
        `grayscale(${scale(filter.grayscale, 0)}%)`,
        `sepia(${scale(filter.sepia, 0)}%)`,
        `contrast(${scale(filter.contrast, 100)}%)`,
        `brightness(${scale(filter.brightness, 100)}%)`,
        `saturate(${scale(filter.saturation, 100)}%)`,
        `hue-rotate(${Number(filter.hue) * amount}deg)`,
        `invert(${scale(filter.invert || 0, 0)}%)`,
        `blur(${Number(filter.blur || 0) * amount}px)`
    ].join(' ');
}

function renderDisplay() {
    const showingLive = displayMode === 'live';
    const showingPrint = displayMode === 'print' && Boolean(displayPrintUrl);
    const showingEventMedia = !showingLive && !showingPrint && Boolean(displayGraphicUrl);
    const showingEventVideo = showingEventMedia && displayGraphicType === 'video';
    displayLiveImage.hidden = !showingLive;
    displayEventImage.hidden = !showingEventMedia || showingEventVideo;
    displayEventVideo.hidden = !showingEventVideo;
    displayPlaceholder.hidden = showingLive || showingPrint || showingEventMedia;
    displayPrintOverlay.hidden = !showingPrint;
    if (showingEventVideo && displayEventVideo.paused) {
        displayEventVideo.play().catch(() => {
            displayMessage.textContent = 'Unable to play this video format or codec in the current browser.';
        });
    } else if (!showingEventVideo && !displayEventVideo.paused) {
        displayEventVideo.pause();
    }
    const hasPrintCountdown = showingPrint && Number.isInteger(displayPrintRemaining);
    displayPrintCountdown.hidden = !hasPrintCountdown;
    displayPrintCountdown.textContent = hasPrintCountdown ? `Returning in ${displayPrintRemaining}s` : '';
    if (showingPrint) {
        if (displayPrintImage.getAttribute('src') !== displayPrintUrl) displayPrintImage.src = displayPrintUrl;
    } else {
        displayPrintImage.removeAttribute('src');
    }
    displayLiveImage.style.filter = cssFilter(filterPresets[displayFilterKey] || filterPresets.NORMAL);
    renderCapturedPreviews();
    renderCountdownOverlay();
}

function renderCapturedPreviews() {
    const visiblePreviews = displayMode === 'live' ? capturedPreviews : [];
    capturedPreviewColumn.replaceChildren();
    for (const preview of visiblePreviews) {
        const image = document.createElement('img');
        image.src = preview.dataUrl;
        image.alt = `Shot ${preview.shotNumber}`;
        image.style.filter = cssFilter(preview.filterConfig || filterPresets[displayFilterKey] || filterPresets.NORMAL);
        capturedPreviewColumn.appendChild(image);
    }
    capturedPreviewColumn.hidden = visiblePreviews.length === 0;
}

function setCapturedPreviews(previews) {
    capturedPreviews = Array.isArray(previews)
        ? previews.filter(preview => preview && Number.isInteger(preview.shotNumber) && typeof preview.dataUrl === 'string')
            .sort((left, right) => left.shotNumber - right.shotNumber)
        : [];
    renderCapturedPreviews();
}

function setDisplayMedia(url, mediaType = 'image') {
    displayGraphicUrl = url || '';
    displayGraphicType = mediaType === 'video' ? 'video' : 'image';
    if (displayGraphicType === 'video' && displayGraphicUrl) {
        displayEventImage.removeAttribute('src');
        if (displayEventVideo.getAttribute('src') !== displayGraphicUrl) {
            displayEventVideo.src = displayGraphicUrl;
            displayEventVideo.load();
        }
    } else {
        displayEventVideo.pause();
        displayEventVideo.removeAttribute('src');
        displayEventVideo.load();
        if (displayGraphicUrl) {
            if (displayEventImage.getAttribute('src') !== displayGraphicUrl) displayEventImage.src = displayGraphicUrl;
        } else {
            displayEventImage.removeAttribute('src');
        }
    }
}

function addCapturedPreview(preview) {
    if (!preview || !Number.isInteger(preview.shotNumber) || typeof preview.dataUrl !== 'string') return;
    capturedPreviews = capturedPreviews.filter(item => item.shotNumber !== preview.shotNumber);
    capturedPreviews.push(preview);
    capturedPreviews.sort((left, right) => left.shotNumber - right.shotNumber);
    renderCapturedPreviews();
}

function renderCountdownOverlay() {
    const seconds = Number(currentCountdown);
    const countdownActive = Number.isInteger(seconds) && seconds > 0;
    countdownOverlay.hidden = !countdownActive;
    countdownPositionGuide.hidden = isDisplayPopout || displayMode === 'print' || countdownActive || !isEditingTimerPosition;

    [countdownOverlay, countdownPositionGuide].forEach(element => {
        element.style.left = `${timerPosition.x}%`;
        element.style.top = `${timerPosition.y}%`;
        element.style.width = `${timerPosition.width}%`;
    });

    const imageUrl = countdownActive ? countdownImages[seconds] : '';
    countdownImage.hidden = !imageUrl;
    countdownText.hidden = Boolean(imageUrl) || !countdownActive;
    countdownText.textContent = countdownActive && !imageUrl ? String(seconds) : '';
    if (imageUrl && countdownImage.src !== imageUrl) countdownImage.src = imageUrl;
    if (!imageUrl) countdownImage.removeAttribute('src');

    countdownWidth.value = String(timerPosition.width);
    countdownWidthValue.textContent = `${Math.round(timerPosition.width)}%`;
    countdownPositionLabel.textContent = `Position: ${timerPosition.x.toFixed(1)}%, ${timerPosition.y.toFixed(1)}%`;
}

function renderCountdownSlots() {
    for (let second = 10; second >= 1; second--) {
        const image = countdownSlots.querySelector(`[data-countdown-preview="${second}"]`);
        const clearButton = countdownSlots.querySelector(`[data-countdown-clear="${second}"]`);
        const imageUrl = countdownImages[second] || '';
        image.hidden = !imageUrl;
        if (imageUrl && image.src !== imageUrl) image.src = imageUrl;
        if (!imageUrl) image.removeAttribute('src');
        clearButton.disabled = !imageUrl;
    }
}

function applyDisplaySettings(settings) {
    if (!settings || !settings.timerPosition) return;
    timerPosition = {
        x: Number(settings.timerPosition.x),
        y: Number(settings.timerPosition.y),
        width: Number(settings.timerPosition.width)
    };
    countdownImages = settings.countdownImages || {};
    renderDisplay();
    renderCountdownSlots();
}

function createCountdownSlots() {
    for (let second = 10; second >= 1; second--) {
        const row = document.createElement('div');
        row.className = 'display-countdown-slot';

        const labelNumber = document.createElement('strong');
        labelNumber.textContent = String(second);

        const preview = document.createElement('img');
        preview.alt = `Countdown ${second} image preview`;
        preview.hidden = true;
        preview.dataset.countdownPreview = String(second);

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/png,image/jpeg,image/svg+xml';
        fileInput.id = `countdownImageUpload${second}`;
        fileInput.addEventListener('change', () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file) return;
            if (!['image/png', 'image/jpeg', 'image/svg+xml'].includes(file.type)) {
                displayMessage.textContent = 'Countdown images must be PNG, JPG, or SVG files.';
                fileInput.value = '';
                return;
            }
            if (file.size > 5 * 1024 * 1024) {
                displayMessage.textContent = 'Countdown images must be 5 MB or smaller.';
                fileInput.value = '';
                return;
            }

            const reader = new FileReader();
            reader.addEventListener('load', () => {
                if (typeof reader.result !== 'string') {
                    displayMessage.textContent = 'Unable to read this countdown image.';
                    return;
                }
                displayMessage.textContent = `Saving image for ${second}…`;
                displaySocket.emit('upload_countdown_image', { second, data: reader.result });
                fileInput.value = '';
            });
            reader.addEventListener('error', () => {
                displayMessage.textContent = 'Unable to read this countdown image.';
            });
            reader.readAsDataURL(file);
        });

        const uploadLabel = document.createElement('label');
        uploadLabel.htmlFor = fileInput.id;
        uploadLabel.textContent = 'Choose image';

        const clearButton = document.createElement('button');
        clearButton.type = 'button';
        clearButton.textContent = 'Clear';
        clearButton.dataset.countdownClear = String(second);
        clearButton.disabled = true;
        clearButton.addEventListener('click', () => displaySocket.emit('clear_countdown_image', second));

        const uploadControls = document.createElement('div');
        uploadControls.className = 'display-countdown-slot-controls';
        uploadControls.append(uploadLabel, fileInput, clearButton);
        row.append(labelNumber, preview, uploadControls);
        countdownSlots.appendChild(row);
    }
}

function persistTimerPosition() {
    displaySocket.emit('update_display_timer_position', timerPosition);
}

function setTimerPositionFromPointer(event) {
    const bounds = displayScreen.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    timerPosition = {
        ...timerPosition,
        x: Math.round(Math.max(0, Math.min(100, ((event.clientX - timerDragOffset.x - bounds.left) / bounds.width) * 100)) * 10) / 10,
        y: Math.round(Math.max(0, Math.min(100, ((event.clientY - timerDragOffset.y - bounds.top) / bounds.height) * 100)) * 10) / 10
    };
    renderCountdownOverlay();
}

const liveViewRefresh = window.startLiveViewRefresh(displayLiveImage, {
    shouldRefresh: () => displayMode === 'live'
});

displaySocket.on('connect', () => displaySocket.emit('request_sync'));
displaySocket.on('captured_previews', setCapturedPreviews);
displaySocket.on('captured_preview', addCapturedPreview);
displaySocket.on('display_state', state => {
    if (!state || !['event', 'live', 'print'].includes(state.mode)) return;
    displayMode = state.mode;
    displayFilterKey = state.filterKey || 'NORMAL';
    displayPrintUrl = typeof state.printUrl === 'string' ? state.printUrl : '';
    displayPrintRemaining = Number.isInteger(state.printCountdown) ? state.printCountdown : null;
    currentCountdown = state.countdown;
    if (state.graphicUrl) {
        if (cachedEventMediaUrl) URL.revokeObjectURL(cachedEventMediaUrl);
        cachedEventMediaUrl = '';
        setDisplayMedia(state.graphicUrl, state.graphicType);
    } else {
        if (cachedEventMediaUrl) {
            setDisplayMedia(cachedEventMediaUrl, displayGraphicType);
        } else {
            setDisplayMedia('');
            loadIdleMediaFromIndexedDB().then(blob => {
                if (blob && !displayGraphicUrl) {
                    cachedEventMediaUrl = URL.createObjectURL(blob);
                    setDisplayMedia(cachedEventMediaUrl, blob.type.startsWith('video/') ? 'video' : 'image');
                    renderDisplay();
                }
            }).catch(error => {
                if (error.message !== 'IndexedDB is unavailable in this browser.') {
                    displayMessage.textContent = `Unable to restore locally saved event media: ${error.message}`;
                }
            });
        }
    }
    renderDisplay();
    if (displayMode === 'live') liveViewRefresh.refreshNow();
});

displaySocket.on('display_settings', applyDisplaySettings);
displaySocket.on('countdown_tick', second => {
    currentCountdown = Number(second);
    renderCountdownOverlay();
});

displaySocket.on('filter_config', filters => {
    filterPresets = { ...filterPresets, ...filters };
    renderDisplay();
});

displaySocket.on('display_image_saved', ({ url, mediaType }) => {
    if (cachedEventMediaUrl) URL.revokeObjectURL(cachedEventMediaUrl);
    cachedEventMediaUrl = '';
    if (url) setDisplayMedia(url, mediaType);
    if (pendingMediaData) {
        saveIdleMediaToIndexedDB(pendingMediaData).catch(error => {
            displayMessage.textContent = `Event media saved to the booth, but local browser storage failed: ${error.message}`;
        });
    }
    pendingMediaData = '';
    displayImageUpload.value = '';
    pendingImagePreview.hidden = true;
    pendingImagePreview.removeAttribute('src');
    pendingVideoPreview.pause();
    pendingVideoPreview.removeAttribute('src');
    pendingVideoPreview.load();
    pendingVideoPreview.hidden = true;
    saveDisplayImageButton.disabled = true;
    displayMessage.textContent = 'Event media saved and synced to the second monitor.';
    renderDisplay();
});

displaySocket.on('display_image_error', message => {
    displayMessage.textContent = `Unable to save event media: ${message}`;
    saveDisplayImageButton.disabled = !pendingMediaData;
});

displaySocket.on('countdown_image_saved', ({ second }) => {
    displayMessage.textContent = `Countdown image ${second} saved and synced to the pop-out.`;
});

displaySocket.on('display_settings_error', message => {
    displayMessage.textContent = `Display settings could not be saved: ${message}`;
});

displayImageUpload.addEventListener('change', () => {
    const file = displayImageUpload.files && displayImageUpload.files[0];
    if (!file) return;
    pendingMediaData = '';
    saveDisplayImageButton.disabled = true;
    pendingImagePreview.hidden = true;
    pendingVideoPreview.pause();
    pendingVideoPreview.removeAttribute('src');
    pendingVideoPreview.load();
    pendingVideoPreview.hidden = true;
    if (file.size > 50 * 1024 * 1024) {
        displayMessage.textContent = 'Media must be 50 MB or smaller.';
        displayImageUpload.value = '';
        return;
    }

    const extension = file.name.split('.').pop().toLowerCase();
    const videoExtensions = ['mp4', 'm4v', 'mov', 'webm', 'ogv'];
    const supportedExtensions = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', ...videoExtensions];
    if (!supportedExtensions.includes(extension)) {
        displayMessage.textContent = 'Choose a supported image or video format (JPG, PNG, GIF, WebP, MP4, MOV, and more).';
        displayImageUpload.value = '';
        return;
    }

    const reader = new FileReader();
    reader.addEventListener('load', () => {
        if (typeof reader.result !== 'string') {
            displayMessage.textContent = 'Unable to read the selected media.';
            return;
        }
        pendingMediaData = reader.result;
        const isVideo = videoExtensions.includes(extension);
        if (isVideo) {
            pendingVideoPreview.src = pendingMediaData;
            pendingVideoPreview.hidden = false;
            pendingVideoPreview.load();
        } else {
            pendingImagePreview.src = pendingMediaData;
            pendingImagePreview.hidden = false;
        }
        saveDisplayImageButton.disabled = false;
        displayMessage.textContent = 'Preview ready. Save to publish this event media.';
    });
    reader.addEventListener('error', () => {
        displayMessage.textContent = 'Unable to read the selected media.';
    });
    reader.readAsDataURL(file);
});

saveDisplayImageButton.addEventListener('click', () => {
    if (!pendingMediaData) return;
    saveDisplayImageButton.disabled = true;
    displayMessage.textContent = 'Saving event media…';
    displaySocket.emit('upload_display_image', {
        name: displayImageUpload.files[0].name,
        data: pendingMediaData
    });
});

fullscreenToggle.addEventListener('click', async () => {
    try {
        if (window.flikDesktop) {
            await window.flikDesktop.toggleFullscreen();
        } else if (document.fullscreenElement) {
            await document.exitFullscreen();
        } else {
            await document.documentElement.requestFullscreen();
        }
    } catch (error) {
        displayMessage.textContent = `Unable to toggle fullscreen: ${error.message}`;
    }
});

displayScreen.addEventListener('pointerdown', event => {
    const timerTarget = event.target.closest('#countdownOverlay, #countdownPositionGuide');
    if (isDisplayPopout || !timerTarget) return;
    event.preventDefault();
    isDraggingTimer = true;
    const timerBounds = timerTarget.getBoundingClientRect();
    timerDragOffset = {
        x: event.clientX - (timerBounds.left + timerBounds.width / 2),
        y: event.clientY - (timerBounds.top + timerBounds.height / 2)
    };
    displayScreen.setPointerCapture(event.pointerId);
    setTimerPositionFromPointer(event);
});
displayScreen.addEventListener('pointermove', event => {
    if (isDraggingTimer) setTimerPositionFromPointer(event);
});
displayScreen.addEventListener('pointerup', event => {
    if (!isDraggingTimer) return;
    isDraggingTimer = false;
    if (displayScreen.hasPointerCapture(event.pointerId)) displayScreen.releasePointerCapture(event.pointerId);
    persistTimerPosition();
});
displayScreen.addEventListener('pointercancel', () => {
    if (!isDraggingTimer) return;
    isDraggingTimer = false;
    persistTimerPosition();
});

editCountdownPosition.addEventListener('click', () => {
    isEditingTimerPosition = !isEditingTimerPosition;
    editCountdownPosition.textContent = isEditingTimerPosition ? 'Done Editing Position' : 'Edit Timer Position';
    editCountdownPosition.setAttribute('aria-pressed', String(isEditingTimerPosition));
    renderCountdownOverlay();
});

countdownWidth.addEventListener('input', () => {
    timerPosition.width = Number(countdownWidth.value);
    renderCountdownOverlay();
});
countdownWidth.addEventListener('change', persistTimerPosition);
resetCountdownPosition.addEventListener('click', () => {
    timerPosition = { x: 50, y: 50, width: 20 };
    renderCountdownOverlay();
    persistTimerPosition();
});

createCountdownSlots();
renderDisplay();
