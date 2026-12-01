const displaySocket = io('http://localhost:3001');
const displayEventImage = document.getElementById('displayEventImage');
const displayLiveImage = document.getElementById('displayLiveImage');
const displayPlaceholder = document.getElementById('displayPlaceholder');
const displayImageUpload = document.getElementById('displayImageUpload');
const pendingImagePreview = document.getElementById('pendingImagePreview');
const saveDisplayImageButton = document.getElementById('saveDisplayImage');
const displayMessage = document.getElementById('displayMessage');
const fullscreenToggle = document.getElementById('fullscreenToggle');
let displayMode = 'event';
let displayFilterKey = 'NORMAL';
let pendingImageData = '';
let filterPresets = {
    NORMAL: { intensity: 100, grayscale: 0, sepia: 0, contrast: 100, brightness: 100, saturation: 100, hue: 0, invert: 0, blur: 0 },
    NOIR: { intensity: 100, grayscale: 100, sepia: 0, contrast: 140, brightness: 95, saturation: 100, hue: 0, invert: 0, blur: 0 },
    FILM_II: { intensity: 100, grayscale: 0, sepia: 20, contrast: 110, brightness: 100, saturation: 180, hue: -5, invert: 0, blur: 0 }
};

if (new URLSearchParams(window.location.search).get('popout') === '1') {
    document.body.classList.add('display-popout');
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
    displayLiveImage.hidden = !showingLive;
    displayEventImage.hidden = showingLive || !displayEventImage.src;
    displayPlaceholder.hidden = showingLive || Boolean(displayEventImage.src);
    displayLiveImage.style.filter = cssFilter(filterPresets[displayFilterKey] || filterPresets.NORMAL);
}

const liveViewRefresh = window.startLiveViewRefresh(displayLiveImage, {
    shouldRefresh: () => displayMode === 'live'
});

displaySocket.on('connect', () => displaySocket.emit('request_sync'));
displaySocket.on('display_state', state => {
    if (!state || !['event', 'live'].includes(state.mode)) return;
    displayMode = state.mode;
    displayFilterKey = state.filterKey || 'NORMAL';
    if (state.graphicUrl) {
        displayEventImage.src = state.graphicUrl;
    } else {
        displayEventImage.removeAttribute('src');
    }
    renderDisplay();
    if (displayMode === 'live') liveViewRefresh.refreshNow();
});

displaySocket.on('filter_config', filters => {
    filterPresets = { ...filterPresets, ...filters };
    renderDisplay();
});

displaySocket.on('display_image_saved', ({ url }) => {
    if (url) displayEventImage.src = url;
    pendingImageData = '';
    displayImageUpload.value = '';
    pendingImagePreview.hidden = true;
    pendingImagePreview.removeAttribute('src');
    saveDisplayImageButton.disabled = true;
    displayMessage.textContent = 'Event graphic saved and synced to the second monitor.';
    renderDisplay();
});

displaySocket.on('display_image_error', message => {
    displayMessage.textContent = `Unable to save image: ${message}`;
});

displayImageUpload.addEventListener('change', () => {
    const file = displayImageUpload.files && displayImageUpload.files[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        displayMessage.textContent = 'Choose a JPG, PNG, or WebP image.';
        displayImageUpload.value = '';
        return;
    }
    if (file.size > 50 * 1024 * 1024) {
        displayMessage.textContent = 'Image must be 50 MB or smaller.';
        displayImageUpload.value = '';
        return;
    }

    const reader = new FileReader();
    reader.addEventListener('load', () => {
        if (typeof reader.result !== 'string') {
            displayMessage.textContent = 'Unable to read the selected image.';
            return;
        }
        pendingImageData = reader.result;
        pendingImagePreview.src = pendingImageData;
        pendingImagePreview.hidden = false;
        saveDisplayImageButton.disabled = false;
        displayMessage.textContent = 'Preview ready. Save to publish this event graphic.';
    });
    reader.addEventListener('error', () => {
        displayMessage.textContent = 'Unable to read the selected image.';
    });
    reader.readAsDataURL(file);
});

saveDisplayImageButton.addEventListener('click', () => {
    if (!pendingImageData) return;
    saveDisplayImageButton.disabled = true;
    displayMessage.textContent = 'Saving event graphic…';
    displaySocket.emit('upload_display_image', pendingImageData);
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

renderDisplay();
