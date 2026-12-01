window.startLiveViewRefresh = (image, options = {}) => {
    const intervalMs = options.intervalMs || 200;
    const retryMs = options.retryMs || 1000;
    const shouldRefresh = options.shouldRefresh || (() => true);
    let timer;
    let requestTimeout;
    let requestPending = false;
    let stopped = false;

    const schedule = delay => {
        clearTimeout(timer);
        timer = setTimeout(refresh, delay);
    };

    const handleLoad = () => {
        if (!requestPending) return;
        requestPending = false;
        clearTimeout(requestTimeout);
        schedule(intervalMs);
    };

    const handleError = () => {
        if (!requestPending) return;
        requestPending = false;
        clearTimeout(requestTimeout);
        schedule(retryMs);
    };

    function refresh() {
        if (stopped) return;
        if (document.visibilityState === 'hidden' || !shouldRefresh()) return;
        if (requestPending) return;

        requestPending = true;
        image.src = `http://127.0.0.1:5513/liveview.jpg?t=${Date.now()}`;
        requestTimeout = setTimeout(() => {
            if (!requestPending) return;
            requestPending = false;
            schedule(retryMs);
        }, 5000);
    }

    const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible' && shouldRefresh() && !requestPending) {
            schedule(0);
        } else if (document.visibilityState === 'hidden') {
            clearTimeout(timer);
        }
    };

    image.addEventListener('load', handleLoad);
    image.addEventListener('error', handleError);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    schedule(0);

    return {
        refreshNow: () => {
            if (document.visibilityState === 'visible' && shouldRefresh() && !requestPending) {
                schedule(0);
            }
        },
        stop: () => {
            stopped = true;
            clearTimeout(timer);
            clearTimeout(requestTimeout);
            image.removeEventListener('load', handleLoad);
            image.removeEventListener('error', handleError);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
    };
};
