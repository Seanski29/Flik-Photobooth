// server.js
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { exec, execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { SerialPort, ReadlineParser } = require('serialport');
const sharp = require('sharp');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    maxHttpBufferSize: 100 * 1024 * 1024
});

const PORT = 3001;
app.use(cors());
app.use(express.json({ limit: '50mb' }));

const projectRoot = path.join(__dirname, '..', '..');
const bundledArchiveFolder = path.join(__dirname, '..', 'archive');
const bundledFramesFolder = path.join(projectRoot, 'assets', 'frames');
const configuredDataRoot = process.env.FLIK_DATA_DIR
    ? path.resolve(process.env.FLIK_DATA_DIR)
    : '';
const dataRoot = configuredDataRoot || projectRoot;
const configuredArchiveFolder = path.join(dataRoot, 'src', 'archive');
const configuredFramesFolder = path.join(dataRoot, 'assets', 'frames');
const masterFolder = configuredDataRoot && fs.existsSync(configuredArchiveFolder)
    ? configuredArchiveFolder
    : bundledArchiveFolder;
const legacyArchiveFolders = [
    path.join(dataRoot, 'src', 'archive'),
    path.join(dataRoot, 'assets', 'archive')
];
const dataFramesFolder = path.join(dataRoot, 'frames');
const legacyFramesFolder = path.join(dataRoot, 'assets', 'frames');
const persistentConfigFolder = configuredDataRoot ? dataRoot : __dirname;
const displayImagePath = path.join(persistentConfigFolder, 'display-event.jpg');
const framesFolder = configuredDataRoot && fs.existsSync(configuredFramesFolder)
    ? configuredFramesFolder
    : configuredDataRoot
        ? dataFramesFolder
        : bundledFramesFolder;
app.use('/archive', express.static(masterFolder)); 
legacyArchiveFolders.forEach(folder => app.use('/archive', express.static(folder)));
app.use('/archive', express.static(bundledArchiveFolder));
app.use('/frames', express.static(framesFolder));
app.use('/frames', express.static(legacyFramesFolder));
app.use('/frames', express.static(bundledFramesFolder));
app.get('/display-event.jpg', (req, res) => {
    if (!fs.existsSync(displayImagePath)) return res.sendStatus(404);
    res.set('Cache-Control', 'no-store');
    res.sendFile(displayImagePath);
});

if (!fs.existsSync(masterFolder)) fs.mkdirSync(masterFolder, { recursive: true });
if (!fs.existsSync(framesFolder)) fs.mkdirSync(framesFolder, { recursive: true });

// --- TERMINAL LOGGER ---
const MAX_LOGS = 100;
let terminalHistory = ['> System initialized. Awaiting hardware...'];

function addLog(msg) {
    terminalHistory.push(msg);
    if (terminalHistory.length > MAX_LOGS) {
        terminalHistory.shift(); 
    }

    io.emit('terminal_log', msg);
}

function normalizeSessionPrice(value) {
    const parsed = Number(value);
    const allowedPrices = [50, 100, 150, 200, 250, 300];
    return allowedPrices.includes(parsed) ? parsed : 200;
}

// --- PERSISTENT DATABASE SYSTEM ---
const statsFilePath = path.join(persistentConfigFolder, 'stats.json');
const configFilePath = path.join(persistentConfigFolder, 'config.json');
let totalRevenue = 0;
let totalSessions = 0;
let dailyRecords = [];
const DEFAULT_FILTERS = {
    NORMAL: { name: 'Normal', intensity: 100, grayscale: 0, sepia: 0, contrast: 100, brightness: 100, saturation: 100, hue: 0, invert: 0, blur: 0 },
    NOIR: { name: 'Noir', intensity: 100, grayscale: 100, sepia: 0, contrast: 140, brightness: 95, saturation: 100, hue: 0, invert: 0, blur: 0 },
    FILM_II: { name: 'Film II', intensity: 100, grayscale: 0, sepia: 20, contrast: 110, brightness: 100, saturation: 180, hue: -5, invert: 0, blur: 0 }
};
let appConfig = {
    targetPrinter: '',
    printerName: '',
    activeFrame: '',
    filters: DEFAULT_FILTERS,
    filterPresets: {},
    sessionPrice: 200,
    bgMusicEnabled: true
};

function normalizeFilter(filter, fallback) {
    const source = filter && typeof filter === 'object' ? filter : {};
    const number = (value, defaultValue, min, max) => {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : defaultValue;
    };
    return {
        name: typeof source.name === 'string' && source.name.trim() ? source.name.trim().slice(0, 40) : fallback.name,
        intensity: number(source.intensity, fallback.intensity, 0, 100),
        grayscale: number(source.grayscale, fallback.grayscale, 0, 100),
        sepia: number(source.sepia, fallback.sepia, 0, 100),
        contrast: number(source.contrast, fallback.contrast, 0, 300),
        brightness: number(source.brightness, fallback.brightness, 0, 300),
        saturation: number(source.saturation, fallback.saturation, 0, 300),
        hue: number(source.hue, fallback.hue, -180, 180),
        invert: number(source.invert, fallback.invert, 0, 100),
        blur: number(source.blur, fallback.blur, 0, 20)
    };
}

function normalizeFilters(filters) {
    return Object.keys(DEFAULT_FILTERS).reduce((result, key) => {
        result[key] = normalizeFilter(filters && filters[key], DEFAULT_FILTERS[key]);
        return result;
    }, {});
}

function normalizeFilterPresets(presets) {
    if (!presets || typeof presets !== 'object' || Array.isArray(presets)) return {};
    return Object.entries(presets).reduce((result, [name, filters]) => {
        if (typeof name !== 'string' || !name.trim() || !filters || typeof filters !== 'object') return result;
        result[name.trim().slice(0, 40)] = normalizeFilters(filters);
        return result;
    }, {});
}

function loadConfig() {
    try {
        if (fs.existsSync(configFilePath)) {
            appConfig = { ...appConfig, ...JSON.parse(fs.readFileSync(configFilePath, 'utf8')) };
            appConfig.targetPrinter = appConfig.targetPrinter || appConfig.printerName || '';
            appConfig.printerName = appConfig.targetPrinter;
            appConfig.filters = normalizeFilters(appConfig.filters);
            appConfig.filterPresets = normalizeFilterPresets(appConfig.filterPresets);
            appConfig.sessionPrice = normalizeSessionPrice(appConfig.sessionPrice);
            appConfig.bgMusicEnabled = appConfig.bgMusicEnabled !== false;
        } else {
            saveConfig();
        }
    } catch (err) {
        console.error('Failed to read config.json:', err);
        appConfig = {
            targetPrinter: '',
            printerName: '',
            activeFrame: '',
            filters: normalizeFilters(),
            filterPresets: {},
            sessionPrice: 200,
            bgMusicEnabled: true
        };
    }
}

function saveConfig() {
    try {
        fs.writeFileSync(configFilePath, JSON.stringify(appConfig, null, 2));
    } catch (err) {
        console.error('Failed to save config:', err);
    }
}

loadConfig();

function loadStats() {
    try {
        if (fs.existsSync(statsFilePath)) {
            const data = JSON.parse(fs.readFileSync(statsFilePath, 'utf8'));
            if (Array.isArray(data.dailyRecords)) {
                dailyRecords = data.dailyRecords
                    .filter(record => record && typeof record.date === 'string')
                    .map(record => ({
                        date: record.date,
                        revenue: Number(record.revenue) || 0,
                        sessions: Number(record.sessions) || 0
                    }));
            } else if (Number(data.totalRevenue) || Number(data.totalSessions)) {
                dailyRecords = [{
                    date: formatDate(new Date()),
                    revenue: Number(data.totalRevenue) || 0,
                    sessions: Number(data.totalSessions) || 0
                }];
            }
            refreshTotals();
            addLog(`>  Loaded historical data: ${totalRevenue} PHP / ${totalSessions} Sessions`);
        }
    } catch (err) {
        addLog(">  Failed to read stats.json. Starting fresh.");
    }
}
function saveStats() {
    try {
        fs.writeFileSync(statsFilePath, JSON.stringify({ dailyRecords }, null, 2));
    } catch (err) {
        console.error("Failed to save stats:", err);
    }
}
loadStats();

// --- STATE VARIABLES ---
let currentSessionPhotos = [];
let activeFilter = 'NORMAL'; 
let lockedSessionFilter = 'NORMAL'; 
let lockedSessionFilterConfig = normalizeFilter(DEFAULT_FILTERS.NORMAL, DEFAULT_FILTERS.NORMAL);
let sessionInProgress = false;
let isFreePlayMode = false;
let isTestShootMode = false;
let currentSessionIsTestShoot = false;

let arduinoConnected = false; 
let isConnecting = false; 
let arduinoTotal = 0; 
let availableBalance = 0; 

let countdownTimerStart = 10; 

let sequenceInterval;
let sequenceTimeout;
let normalDebounce; 
let displayPreviewTimeout;
let countdownLedInterval;
let countdownLedTimeout;

let port; 
let parser;
let printJobActive = false;
let billSoundCooldownUntil = 0;
let systemRedState = null;
let arcadeRedState = null;
let greenLedState = null;
let displayMode = 'event';
let displayFilterKey = 'NORMAL';
let displayFilterIsPhysicalPreview = false;
let displaySessionActive = false;

function formatDate(date) {
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${day}/${month}/${date.getFullYear()}`;
}

function parseStoredDate(value) {
    if (typeof value !== 'string') return null;
    const parts = value.split('/').map(Number);
    if (parts.length !== 3 || parts.some(part => !Number.isInteger(part))) return null;
    const [day, month, year] = parts;
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
        ? date
        : null;
}

function startOfWeek(date) {
    const result = new Date(date);
    const day = result.getDay();
    result.setDate(result.getDate() - (day === 0 ? 6 : day - 1));
    result.setHours(0, 0, 0, 0);
    return result;
}

function refreshTotals() {
    totalRevenue = dailyRecords.reduce((sum, record) => sum + record.revenue, 0);
    totalSessions = dailyRecords.reduce((sum, record) => sum + record.sessions, 0);
}

function recordCompletedSession() {
    const date = formatDate(new Date());
    let record = dailyRecords.find(item => item.date === date);
    if (!record) {
        record = { date, revenue: 0, sessions: 0 };
        dailyRecords.push(record);
    }
    record.revenue += appConfig.sessionPrice;
    record.sessions += 1;
    refreshTotals();
    saveStats();
    emitAuditUpdate();
}

function emitAuditUpdate() {
    io.emit('audit_update', {
        revenue: totalRevenue,
        sessions: totalSessions,
        dailyRecords,
        sessionPrice: appConfig.sessionPrice
    });
}

// --- HARDWARE HELPER FUNCTIONS ---

function listInstalledPrinters() {
    return new Promise((resolve) => {
        const command = 'Get-CimInstance Win32_Printer | Where-Object Name | Select-Object Name, PrinterStatus, WorkOffline | ConvertTo-Json -Compress';
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
            windowsHide: true,
            timeout: 10000,
            maxBuffer: 1024 * 1024
        }, (error, stdout, stderr) => {
            if (error) {
                addLog(`ERROR: Failed to scan installed Windows printers. ${stderr.trim() || error.message}`);
                resolve([]);
                return;
            }

            try {
                const parsed = stdout.trim() ? JSON.parse(stdout) : [];
                resolve((Array.isArray(parsed) ? parsed : [parsed])
                    .filter(printer => printer && typeof printer.Name === 'string' && printer.Name.trim())
                    .sort((a, b) => a.Name.localeCompare(b.Name)));
            } catch (parseError) {
                addLog('ERROR: Windows returned an invalid printer list.');
                resolve([]);
            }
        });

    });
}

function evaluateLEDState() {
    if (sessionInProgress || printJobActive) return;

    if (isFreePlayMode || isTestShootMode) {
        sendHardwareCommand('READY_TO_START');
        emitBackgroundMusicCommand('STOP');
        return;
    }
    
    if (availableBalance >= appConfig.sessionPrice) {
        sendHardwareCommand('READY_TO_START');
        emitBackgroundMusicCommand('PLAY');
    } else {
        sendHardwareCommand('IDLE');
        emitBackgroundMusicCommand('STOP');
    }
}

function getDisplayState() {
    const graphicUrl = fs.existsSync(displayImagePath)
        ? `http://127.0.0.1:${PORT}/display-event.jpg?v=${fs.statSync(displayImagePath).mtimeMs}`
        : '';
    return { mode: displayMode, filterKey: displayFilterKey, graphicUrl };
}

function publishDisplayState() {
    io.emit('display_state', getDisplayState());
}

function clearDisplayPreviewTimeout() {
    clearTimeout(displayPreviewTimeout);
    displayPreviewTimeout = undefined;
}

function showDisplayEventGraphic() {
    clearDisplayPreviewTimeout();
    displayMode = 'event';
    displayFilterKey = activeFilter;
    displayFilterIsPhysicalPreview = false;
    publishDisplayState();
}

function showDisplayLivePreview(filterKey, physicalPreview = false) {
    clearDisplayPreviewTimeout();
    displayMode = 'live';
    displayFilterKey = Object.prototype.hasOwnProperty.call(DEFAULT_FILTERS, filterKey) ? filterKey : activeFilter;
    displayFilterIsPhysicalPreview = physicalPreview;
    publishDisplayState();
}

function updateDisplaySystemFilter() {
    if (displayMode === 'live' && !displayFilterIsPhysicalPreview) {
        displayFilterKey = activeFilter;
        publishDisplayState();
    }
}

function finishDisplaySession() {
    if (!displaySessionActive || printJobActive) return;
    displaySessionActive = false;
    showDisplayEventGraphic();
}

function handlePhysicalFilterButton(filterKey) {
    if (isFreePlayMode || sessionInProgress || printJobActive || displayMode === 'live') {
        showDisplayLivePreview(filterKey, true);
    }

    if (isFreePlayMode && !sessionInProgress && !printJobActive) {
        displayPreviewTimeout = setTimeout(() => {
            if (isFreePlayMode && !sessionInProgress && !printJobActive) {
                showDisplayEventGraphic();
            }
        }, 15000);
    }
}

function emitBackgroundMusicCommand(command) {
    io.emit('bg_music_command', command === 'PLAY' && appConfig.bgMusicEnabled ? 'PLAY' : 'STOP');
}

function emitSoundEffect(name) {
    io.emit('sound_effect', name);
}

function sendHardwareCommand(command) {
    if (port && arduinoConnected) port.write(`${command}\n`);

    if (command === 'IDLE' || command === 'SESSION_START' || command === 'READY_TO_START' || command === 'PRINTING') {
        const nextSystemRedState = command === 'IDLE';
        if (systemRedState !== nextSystemRedState) {
            systemRedState = nextSystemRedState;
            emitSoundEffect('red');
        }

        const nextArcadeRedState = command === 'READY_TO_START' || command === 'PRINTING';
        if (arcadeRedState !== nextArcadeRedState) {
            arcadeRedState = nextArcadeRedState;
            if (nextArcadeRedState) emitSoundEffect('arcade');
        }
        const nextGreenState = command === 'PRINTING';
        if (greenLedState !== nextGreenState) {
            greenLedState = nextGreenState;
            if (nextGreenState) emitSoundEffect('green');
        }
    } else if (command === 'RED_ON' || command === 'RED_OFF') {
        const nextSystemRedState = command === 'RED_ON';
        if (systemRedState !== nextSystemRedState) {
            systemRedState = nextSystemRedState;
            emitSoundEffect('red');
        }
    } else if (command === 'GREEN_ON' || command === 'GREEN_OFF') {
        const nextGreenState = command === 'GREEN_ON';
        if (greenLedState !== nextGreenState) {
            greenLedState = nextGreenState;
            if (nextGreenState) emitSoundEffect('green');
        }
    }
}

function stopCountdownLED() {
    clearInterval(countdownLedInterval);
    clearTimeout(countdownLedTimeout);
    countdownLedInterval = undefined;
    countdownLedTimeout = undefined;
    sendHardwareCommand('RED_OFF');
}

function updateCountdownLED(second, totalSeconds) {
    clearTimeout(countdownLedTimeout);
    clearInterval(countdownLedInterval);
    countdownLedInterval = undefined;
    countdownLedTimeout = undefined;

    if (second <= 0) {
        sendHardwareCommand('RED_OFF');
        return;
    }

    if (second === 1) {
        sendHardwareCommand('RED_ON');
        return;
    }

    const rapidStart = Math.max(2, Math.ceil(totalSeconds * 0.3));
    if (second <= rapidStart) {
        let isOn = true;
        sendHardwareCommand('RED_ON');
        countdownLedInterval = setInterval(() => {
            isOn = !isOn;
            sendHardwareCommand(isOn ? 'RED_ON' : 'RED_OFF');
        }, 250);
        return;
    }

    sendHardwareCommand('RED_ON');
    countdownLedTimeout = setTimeout(() => sendHardwareCommand('RED_OFF'), 150);
}

function printCollage(imagePath) {
    addLog(`🖨️ Preparing to print: ${path.basename(imagePath)}`);
    if (!appConfig.targetPrinter) {
        addLog('ERROR: No target printer selected. Open Dashboard Settings to choose one.');
        return;
    }
    if (printJobActive) {
        addLog('ERROR: A print job is already being submitted. The new job was skipped to protect the spooler.');
        return;
    }

    printJobActive = true;
    sendHardwareCommand('PRINTING');
    const finishPrintJob = () => {
        printJobActive = false;
        finishDisplaySession();
    };

    const printCommand = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Image]::FromFile($env:FLIK_PRINT_IMAGE)
$document = New-Object System.Drawing.Printing.PrintDocument
$document.PrinterSettings.PrinterName = $env:FLIK_PRINT_PRINTER
if (-not $document.PrinterSettings.IsValid) {
    throw "Configured printer [$env:FLIK_PRINT_PRINTER] is not available."
}
$document.add_PrintPage({
    param($sender, $event)
    $page = $event.PageBounds
    $scale = [Math]::Min($page.Width / $image.Width, $page.Height / $image.Height)
    $width = [int]($image.Width * $scale)
    $height = [int]($image.Height * $scale)
    $x = [int](($page.Width - $width) / 2)
    $y = [int](($page.Height - $height) / 2)
    $event.Graphics.DrawImage($image, $x, $y, $width, $height)
})
$document.Print()
$image.Dispose()
$document.Dispose()
`;

    io.emit('play_printer_sfx');
    execFile('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        printCommand
    ], {
        windowsHide: true,
        timeout: 30000,
        env: {
            ...process.env,
            FLIK_PRINT_IMAGE: imagePath,
            FLIK_PRINT_PRINTER: appConfig.targetPrinter
        }
    }, (error, stdout, stderr) => {
        if (error) {
            finishPrintJob();
            sendHardwareCommand('GREEN_OFF');
            const reason = error.killed ? 'The print command timed out.' : (stderr.trim() || error.message);
            addLog(`ERROR: Failed to print on [${appConfig.targetPrinter}]. ${reason}`);
            evaluateLEDState();
            return;
        }
        addLog(`> 🖨️ Print job sent to [${appConfig.targetPrinter}] using the configured Windows printer.`);
        setTimeout(() => {
            finishPrintJob();
            sendHardwareCommand('GREEN_OFF');
            evaluateLEDState();
        }, 20000);
    });
}

function checkCameraConnection() {
    return new Promise((resolve) => {
        let settled = false;
        const finish = connected => {
            if (settled) return;
            settled = true;
            resolve(connected);
        };
        const request = http.get('http://127.0.0.1:5513/liveview.jpg', (res) => {
            const connected = res.statusCode === 200;
            res.resume();
            finish(connected);
        });
        request.setTimeout(3000, () => {
            request.destroy();
            finish(false);
        });
        request.on('error', () => finish(false));
    });
}

function capturePhoto() {
    const timestamp = Date.now();
    const savePath = path.join(masterFolder, `raw_${timestamp}.jpg`);
    const digiCamPath = '"C:\\Program Files (x86)\\digiCamControl\\CameraControlRemoteCmd.exe"';
    const command = `${digiCamPath} /c capture "${savePath}"`;
        
    exec(command, async (error) => {
        if (error) {
            addLog(`ERROR: Camera failed to capture mid-session. Aborting.`);
            clearInterval(sequenceInterval);
            clearTimeout(sequenceTimeout);
            sessionInProgress = false;
            currentSessionPhotos = [];
            io.emit('hardware_update', { type: 'status', value: 'IDLE' });
            finishDisplaySession();
            evaluateLEDState(); 
            return;
        }
        
        addLog(`PHOTO CAPTURED: ${timestamp}.jpg`);
        currentSessionPhotos.push(savePath);

        if (currentSessionPhotos.length === 4) {
            addLog(`ALL 4 PHOTOS TAKEN. Processing collage...`);
            io.emit('hardware_update', { type: 'status', value: 'PROCESSING' });
            
            setTimeout(async () => {
                const collageName = `collage_${Date.now()}.jpg`;
                const collagePath = path.join(masterFolder, collageName);
                                
                try {
                    await createCollage(currentSessionPhotos, collagePath, lockedSessionFilterConfig);
                    const imageUrl = `http://127.0.0.1:${PORT}/archive/${encodeURIComponent(collageName)}`;
                    if (!currentSessionIsTestShoot) recordCompletedSession();
                    
                    io.emit('collage_ready', imageUrl);
                    addLog(`SUCCESS: ${currentSessionIsTestShoot ? 'Test collage generated and sent to frontend (not printed).' : 'Collage generated and sent to frontend.'}`);
                    
                    // Stop BG Music when the session output is ready.
                    emitBackgroundMusicCommand('STOP');
                    if (!currentSessionIsTestShoot) printCollage(collagePath);
                    
                } catch (err) {
                    addLog(`ERROR: Sharp failed to stitch collage.`);
                    console.error(err);
                } finally {
                    currentSessionPhotos = []; 
                    currentSessionIsTestShoot = false;
                    sessionInProgress = false; 
                    finishDisplaySession();
                    evaluateLEDState(); 
                }
            }, 0);
        }
    });
}

async function startSessionLoop(isFreePlay = false, isTestShoot = false) {
    if (sessionInProgress || printJobActive) {
        addLog(">  Session already processing. Ignoring duplicate command.");
        return; 
    }
    
    sessionInProgress = true; 
    currentSessionIsTestShoot = isTestShoot;
    displaySessionActive = true;
    clearDisplayPreviewTimeout();
    if (displayMode !== 'live') showDisplayLivePreview(activeFilter);
    addLog(">  Running  Diagnostics...");

    if (!arduinoConnected) {
        addLog("ERROR: ❌ SYSTEM HALTED. Master Controller (Arduino) offline.");
        sessionInProgress = false; 
        currentSessionIsTestShoot = false;
        finishDisplaySession();
        return; 
    }

    const cameraReady = await checkCameraConnection();
    if (!cameraReady) {
        addLog("ERROR: ❌ SYSTEM HALTED. DSLR Camera offline.");
        sessionInProgress = false; 
        currentSessionIsTestShoot = false;
        finishDisplaySession();
        return; 
    }

    lockedSessionFilter = activeFilter;
    lockedSessionFilterConfig = normalizeFilter(appConfig.filters[activeFilter], DEFAULT_FILTERS[activeFilter] || DEFAULT_FILTERS.NORMAL);
    addLog(`>  Diagnostics passed. System Secured. Filter locked to: ${lockedSessionFilter}`);
    
    if (!isFreePlay && !isTestShoot) {
    availableBalance -= appConfig.sessionPrice;
        io.emit('hardware_update', { type: 'balance', value: availableBalance });
    addLog(`>  Payment Accepted: ${appConfig.sessionPrice} PHP deducted. Remaining Balance: ${availableBalance} PHP.`);
    } else if (isTestShoot) {
        addLog(`>  Test shoot started. No balance deducted and no print will be produced.`);
    } else {
        addLog(`>  Free Play Enabled: No balance deducted.`);
    }
    
    currentSessionPhotos = [];
    io.emit('hardware_update', { type: 'trigger', value: 'START' });
    
    sendHardwareCommand('SESSION_START');
    // BG Music intentionally NOT stopped here so it plays during the session!

    let photoCount = 0;

    function runPhotoCycle() {
        let prepTime = countdownTimerStart;
        addLog(`> ⏳ GETTING READY FOR PHOTO ${photoCount + 1}...`);
        
        updateCountdownLED(prepTime, countdownTimerStart);
        io.emit('countdown_tick', prepTime); 
        addLog(`> ⏱️ ${prepTime}...`);

        sequenceInterval = setInterval(() => {
            prepTime--; 
            updateCountdownLED(prepTime, countdownTimerStart);
            io.emit('countdown_tick', prepTime);
            addLog(`> ⏱️ ${prepTime}...`);
            
            if (prepTime === 0) {
                clearInterval(sequenceInterval);
                stopCountdownLED();
                addLog(`>  TAKING PHOTO ${photoCount + 1}...`);
                capturePhoto();
                photoCount++;
                
                if (photoCount < 4) {
                    sequenceTimeout = setTimeout(runPhotoCycle, 1500); 
                }
            }
        }, 1000);
    }
    runPhotoCycle();
}

async function connectToHardware() {
    isConnecting = true;
    try {
        const ports = await SerialPort.list();
        
        const targetPort = ports.find(p => 
            (p.manufacturer && p.manufacturer.toLowerCase().includes('arduino')) ||
            (p.vendorId && (p.vendorId.toUpperCase() === '2341' || p.vendorId.toUpperCase() === '1A86'))
        );

        if (!targetPort) {
            addLog('> Arduino not found. Retrying serial scan...');
            isConnecting = false;
            return; 
        }

        port = new SerialPort({ path: targetPort.path, baudRate: 115200, autoOpen: false });
        parser = port.pipe(new ReadlineParser({ delimiter: '\r\n' }));

        const currentPort = port;
        const handleDisconnect = (message) => {
            if (port !== currentPort) return;
            if (arduinoConnected) addLog(`ERROR: Arduino connection lost!`);
            arduinoConnected = false;
            isConnecting = false;
            if (message) addLog(`> ${message}`);
            port = undefined;
            parser = undefined;
        };

        port.on('error', (error) => {
            addLog(`ERROR: Arduino serial error on ${targetPort.path}: ${error.message}`);
            handleDisconnect('Arduino will be rediscovered automatically.');
        });

        port.on('close', () => {
            handleDisconnect('Arduino unplugged. Waiting for reconnection.');
        });

        port.open((err) => {
            isConnecting = false;
            if (err) {
                handleDisconnect(`Arduino connection failed on ${targetPort.path}.`);
            } else {
                arduinoConnected = true;
                addLog(`>  System linked to Arduino on ${targetPort.path}`);
                port.set({ dtr: false }, () => {
                    setTimeout(() => port.set({ dtr: true }), 50);
                });
                setTimeout(evaluateLEDState, 1500); 
            }
        });

        parser.on('data', (data) => {
            let cleanData = data.trim();

            const physicalFilterButton = cleanData.match(/^FILTER_([123])$/);
            if (physicalFilterButton) {
                const filterKey = ['NORMAL', 'NOIR', 'FILM_II'][Number(physicalFilterButton[1]) - 1];
                handlePhysicalFilterButton(filterKey);
                return;
            }

            if (cleanData === 'BILL_INSERTED') {
                if (!isFreePlayMode && !sessionInProgress && !printJobActive) {
                    showDisplayLivePreview(activeFilter);
                }
                return;
            }

            if (cleanData.includes('FILTER_1')) cleanData = 'FILTER: NOIR';
            else if (cleanData.includes('FILTER_2')) cleanData = 'FILTER: FILM_II';

            if (cleanData.startsWith('FILTER:')) {
                const incomingFilter = cleanData.replace('FILTER:', '').trim();
                const filterSound = {
                    NORMAL: 'normal',
                    NOIR: 'noir',
                    FILM_II: 'sepia'
                }[incomingFilter];
                if (filterSound) emitSoundEffect(filterSound);
                if (!sessionInProgress) {
                    if (incomingFilter !== 'NORMAL') {
                        clearTimeout(normalDebounce);
                        if (activeFilter !== incomingFilter) {
                            activeFilter = incomingFilter;
                            io.emit('hardware_update', { type: 'filter', value: cleanData });
                            updateDisplaySystemFilter();
                            addLog(`>  Hardware Filter Set: ${activeFilter}`);
                        }
                    } else {
                        clearTimeout(normalDebounce);
                        normalDebounce = setTimeout(() => {
                            if (activeFilter !== 'NORMAL') {
                                activeFilter = 'NORMAL';
                                io.emit('hardware_update', { type: 'filter', value: 'FILTER: NORMAL' });
                                updateDisplaySystemFilter();
                                addLog(`>  Hardware Filter Set: NORMAL`);
                            }
                        }, 250);
                    }
                }
            } else if (cleanData === 'RED_BUTTON' || cleanData.includes('TRIGGER: START') || cleanData.includes('BUTTON_CLICKED')) {
                clearDisplayPreviewTimeout();
                addLog(`> DEBUG: Button Trigger Received.`);
                if (sessionInProgress || printJobActive) {
                    addLog(`>  Session already processing or printing. Ignoring duplicate button press.`);
                } else if (isFreePlayMode) {
                    startSessionLoop(true);
                } else if (isTestShootMode) {
                    startSessionLoop(false, true);
                } else if (availableBalance >= appConfig.sessionPrice) {
                    startSessionLoop(false); 
                } else {
                    addLog(`ERROR: ❌ INSUFFICIENT FUNDS. Balance: ${availableBalance} PHP (Requires ${appConfig.sessionPrice} PHP).`);
                }
            } else if (cleanData.includes('BALANCE:')) {
                const currentArduinoVal = parseInt(cleanData.split(':')[1]);
                if (!Number.isFinite(currentArduinoVal)) return;
                if (isFreePlayMode) {
                    arduinoTotal = currentArduinoVal;
                    return;
                }

                if (currentArduinoVal < arduinoTotal) arduinoTotal = 0;

                if (currentArduinoVal > arduinoTotal) {
                    const newlyInserted = currentArduinoVal - arduinoTotal;
                    availableBalance += newlyInserted;
                    arduinoTotal = currentArduinoVal;
                    
                    io.emit('pulse_received');
                    if (Date.now() >= billSoundCooldownUntil) {
                        billSoundCooldownUntil = Date.now() + 2000;
                        emitSoundEffect('bill');
                    }
                    io.emit('hardware_update', { type: 'balance', value: availableBalance });
                    addLog(`>  Bill Detected: Added ${newlyInserted} PHP.`);
                }
                evaluateLEDState();
            }
        });
    } catch (err) {
        isConnecting = false;
        addLog(`ERROR: Unable to scan serial ports: ${err.message}`);
    }
}

setInterval(() => {
    if (!arduinoConnected && !isConnecting) connectToHardware();
}, 3000);

io.on('connection', (socket) => {
    socket.on('request_sync', () => {
        socket.emit('audit_update', {
            revenue: totalRevenue,
            sessions: totalSessions,
            dailyRecords,
            sessionPrice: appConfig.sessionPrice
        });
        socket.emit('hardware_update', { type: 'balance', value: availableBalance }); 
        socket.emit('hardware_update', { type: 'filter', value: `FILTER: ${activeFilter}` }); 
        socket.emit('terminal_history', terminalHistory);
        socket.emit('sync_timer', countdownTimerStart); 
        socket.emit('printer_config', { target: appConfig.printerName });
        socket.emit('frame_config', { active: appConfig.activeFrame });
        socket.emit('filter_config', appConfig.filters);
        socket.emit('filter_preset_list', Object.keys(appConfig.filterPresets));
        socket.emit('free_play_state', isFreePlayMode);
        socket.emit('test_shoot_state', isTestShootMode);
        socket.emit('display_state', getDisplayState());
        socket.emit('bg_music_state', appConfig.bgMusicEnabled);
        socket.emit('bg_music_command', !isFreePlayMode && !isTestShootMode && availableBalance >= appConfig.sessionPrice && appConfig.bgMusicEnabled ? 'PLAY' : 'STOP');
        socket.emit('frame_list', listFrames());
        listInstalledPrinters().then(printers => socket.emit('printer_list', printers));
    });

    socket.on('toggle_free_play', (enabled) => {
        if (typeof enabled !== 'boolean') {
            socket.emit('free_play_error', 'Invalid Free Play mode value.');
            return;
        }

        isFreePlayMode = enabled;
        clearDisplayPreviewTimeout();
        if (!sessionInProgress && !printJobActive) showDisplayEventGraphic();
        if (isFreePlayMode) {
            sendHardwareCommand('READY_TO_START');
            io.emit('bg_music_command', 'STOP');
            addLog('> Free Play mode enabled. Bill acceptance is ignored.');
        } else {
            evaluateLEDState();
            addLog('> Free Play mode disabled. Bill acceptance restored.');
        }
        io.emit('free_play_state', isFreePlayMode);
    });

    socket.on('toggle_bg_music', (enabled, acknowledge = () => {}) => {
        if (typeof acknowledge !== 'function') acknowledge = () => {};
        if (typeof enabled !== 'boolean') {
            socket.emit('bg_music_error', 'Invalid Background Music setting.');
            acknowledge({ ok: false, error: 'Invalid Background Music setting.' });
            return;
        }

        appConfig.bgMusicEnabled = enabled;
        saveConfig();
        io.emit('bg_music_state', appConfig.bgMusicEnabled);
        if (appConfig.bgMusicEnabled) {
            evaluateLEDState();
        } else {
            emitBackgroundMusicCommand('STOP');
        }
        addLog(`> Background music ${enabled ? 'enabled' : 'disabled'}.`);
        acknowledge({ ok: true, enabled: appConfig.bgMusicEnabled });
    });

    socket.on('toggle_test_shoot', (enabled, acknowledge = () => {}) => {
        if (typeof acknowledge !== 'function') acknowledge = () => {};
        if (typeof enabled !== 'boolean') {
            socket.emit('test_shoot_error', 'Invalid test shoot mode value.');
            acknowledge({ ok: false, error: 'Invalid Test Shoot mode value.' });
            return;
        }
        if (sessionInProgress) {
            socket.emit('test_shoot_error', 'Test shoot mode cannot change during an active session.');
            acknowledge({ ok: false, error: 'Test Shoot mode cannot change during an active session.' });
            return;
        }
        isTestShootMode = enabled;
        io.emit('test_shoot_state', isTestShootMode);
        evaluateLEDState();
        const statusMessage = `> Test shoot mode ${enabled ? 'enabled' : 'disabled'}.`;
        addLog(statusMessage);
        io.emit('test_shoot_status', statusMessage);
        acknowledge({ ok: true, enabled: isTestShootMode });
    });

    socket.on('update_price', (value) => {
        const nextPrice = normalizeSessionPrice(value);
        if (Number(value) !== nextPrice) {
            socket.emit('price_error', 'Select a valid session price.');
            return;
        }
        appConfig.sessionPrice = nextPrice;
        saveConfig();
        emitAuditUpdate();
        io.emit('price_update', nextPrice);
        evaluateLEDState();
        addLog(`> Session price updated to ${nextPrice} PHP.`);
    });

    socket.on('request_printers', async () => {
        socket.emit('printer_list', await listInstalledPrinters());
    });

    socket.on('save_printer', (printerName) => {
        if (typeof printerName !== 'string') return;
        appConfig.targetPrinter = printerName.trim();
        appConfig.printerName = appConfig.targetPrinter;
        saveConfig();
        io.emit('printer_config', { target: appConfig.printerName });
        addLog(`> 🖨️ Target printer set to [${appConfig.printerName || 'None'}].`);
    });

    socket.on('save_filters', (filters) => {
        if (!filters || typeof filters !== 'object') {
            socket.emit('filter_error', 'Invalid filter settings.');
            return;
        }
        appConfig.filters = normalizeFilters(filters);
        saveConfig();
        io.emit('filter_config', appConfig.filters);
        publishDisplayState();
        addLog('> Filter presets saved. Hardware toggle remains the session priority.');
    });

    socket.on('save_filter_preset', (payload) => {
        if (!payload || typeof payload.name !== 'string' || !payload.name.trim() || !payload.filters || typeof payload.filters !== 'object') {
            socket.emit('filter_error', 'Enter a preset name and valid filter settings.');
            return;
        }
        const name = payload.name.trim().slice(0, 40);
        appConfig.filterPresets[name] = normalizeFilters(payload.filters);
        saveConfig();
        io.emit('filter_preset_list', Object.keys(appConfig.filterPresets));
        socket.emit('filter_preset_saved', { name, filters: appConfig.filterPresets[name] });
        addLog(`> Filter collection saved: ${name}.`);
    });

    socket.on('load_filter_preset', (name) => {
        if (typeof name !== 'string' || !appConfig.filterPresets[name]) {
            socket.emit('filter_error', 'Filter collection not found.');
            return;
        }
        socket.emit('filter_preset_loaded', { name, filters: appConfig.filterPresets[name] });
    });

    socket.on('delete_filter_preset', (name) => {
        if (typeof name !== 'string' || !appConfig.filterPresets[name]) {
            socket.emit('filter_error', 'Filter collection not found.');
            return;
        }
        delete appConfig.filterPresets[name];
        saveConfig();
        io.emit('filter_preset_list', Object.keys(appConfig.filterPresets));
        addLog(`> Filter collection deleted: ${name}.`);
    });

    socket.on('request_frames', () => {
        socket.emit('frame_config', { active: appConfig.activeFrame });
        socket.emit('frame_list', listFrames());
    });

    socket.on('upload_frame', async (payload) => {
        try {
            if (!payload || typeof payload.name !== 'string' || typeof payload.data !== 'string') {
                throw new Error('Invalid frame upload payload.');
            }
            const extension = path.extname(payload.name).toLowerCase();
            if (!['.jpg', '.jpeg', '.png', '.webp'].includes(extension)) {
                throw new Error('Only JPG, PNG, and WebP frames are supported.');
            }
            const safeBaseName = path.basename(payload.name).replace(/[^a-zA-Z0-9._-]/g, '_');
            const buffer = await decodeImagePayload(payload.data, 50 * 1024 * 1024);
            await fs.promises.writeFile(path.join(framesFolder, safeBaseName), buffer, { flag: 'wx' });
            addLog(`> Frame uploaded: ${safeBaseName}`);
            io.emit('frame_list', listFrames());
        } catch (error) {
            socket.emit('frame_error', error.message);
        }
    });

    socket.on('upload_display_image', async (payload) => {
        try {
            const buffer = await decodeImagePayload(payload, 50 * 1024 * 1024);
            await sharp(buffer).rotate().jpeg({ quality: 90 }).toFile(displayImagePath);
            const url = getDisplayState().graphicUrl;
            io.emit('display_state', getDisplayState());
            io.emit('display_image_saved', { url });
            addLog('> Second-monitor idle event graphic updated.');
        } catch (error) {
            socket.emit('display_image_error', error.message);
        }
    });

    socket.on('set_active_frame', (filename) => {
        if (typeof filename !== 'string' || filename !== path.basename(filename)) {
            socket.emit('frame_error', 'Invalid frame filename.');
            return;
        }
        if (!listFrames().some(frame => frame.name === filename)) {
            socket.emit('frame_error', 'Frame not found.');
            return;
        }
        appConfig.activeFrame = filename;
        saveConfig();
        io.emit('frame_config', { active: appConfig.activeFrame });
        addLog(`> Active frame set to [${filename}].`);
    });

    socket.on('delete_frame', async (filename) => {
        if (typeof filename !== 'string' || filename !== path.basename(filename)) {
            socket.emit('frame_error', 'Invalid frame filename.');
            return;
        }

        const framePath = path.join(framesFolder, filename);
        if (!fs.existsSync(framePath) || !/\.(jpe?g|png|webp)$/i.test(filename)) {
            socket.emit('frame_error', 'Frame not found.');
            return;
        }

        try {
            await fs.promises.unlink(framePath);
            if (appConfig.activeFrame === filename) {
                appConfig.activeFrame = '';
                saveConfig();
                io.emit('frame_config', { active: '' });
            }
            io.emit('frame_list', listFrames());
            addLog(`> Frame deleted: ${filename}`);
        } catch (error) {
            socket.emit('frame_error', 'Unable to delete the selected frame.');
        }
    });

    socket.on('print_photo', (filename) => {
        if (typeof filename !== 'string' || !/^collage_[^\\/]+\.jpg$/i.test(filename)) return;
        const imagePath = resolveArchivePath(filename);
        if (imagePath) printCollage(imagePath);
    });

    socket.on('upload_archive_photo', async (payload) => {
        try {
            const buffer = await decodeImagePayload(payload);
            const filename = `collage_upload_${Date.now()}.jpg`;
            await sharp(buffer).jpeg({ quality: 90 }).toFile(path.join(masterFolder, filename));
            addLog(`> Archive photo uploaded: ${filename}`);
            socket.emit('archive_photo_saved', { filename });
        } catch (error) {
            socket.emit('archive_error', error.message);
        }
    });

    socket.on('create_custom_strip', async (payload) => {
        try {
            if (!payload || !Array.isArray(payload.photos) || payload.photos.length < 4 || payload.photos.length > 8) {
                throw new Error('Custom Strip requires between 4 and 8 pictures.');
            }
            const frameName = typeof payload.frame === 'string' ? payload.frame : appConfig.activeFrame;
            if (!frameName || frameName !== path.basename(frameName) || !listFrames().some(frame => frame.name === frameName)) {
                throw new Error('Select a valid frame before creating the strip.');
            }

            const photos = await Promise.all(payload.photos.map(decodeImagePayload));
            const filename = `collage_custom_${Date.now()}.jpg`;
            await createCustomCollage(photos, path.join(masterFolder, filename), resolveFramePath(frameName));
            addLog(`> Custom Strip saved: ${filename}`);
            socket.emit('custom_strip_saved', { filename });
        } catch (error) {
            socket.emit('archive_error', error.message);
        }
    });

    socket.on('session_complete', () => { evaluateLEDState(); });
    socket.on('clear_terminal', () => {
        terminalHistory = ['> Terminal cleared by operator.'];
        io.emit('terminal_history', terminalHistory); 
    });

    socket.on('set_filter', (filterName) => {
        if (!sessionInProgress && Object.prototype.hasOwnProperty.call(DEFAULT_FILTERS, filterName)) {
            activeFilter = filterName;
            updateDisplaySystemFilter();
            io.emit('hardware_update', { type: 'filter', value: `FILTER: ${filterName}` });
            addLog(`>  OVERRIDE: Filter set to ${filterName}`);
        }
    });

    socket.on('update_countdown', (val) => {
        const nextCountdown = Number(val);
        if (!Number.isInteger(nextCountdown) || nextCountdown < 3 || nextCountdown > 10) {
            socket.emit('countdown_error', 'Countdown must be between 3 and 10 seconds.');
            return;
        }
        countdownTimerStart = nextCountdown;
        addLog(`>  TIMER UPDATED: Countdown set to ${countdownTimerStart} seconds.`);
        io.emit('sync_timer', countdownTimerStart);
    });

    socket.on('test_led', (cmd) => {
        if (port && arduinoConnected) {
            sendHardwareCommand(cmd);
            addLog(`>  HARDWARE TEST: Sent ${cmd} to Arduino.`);
        } else {
            addLog(`ERROR: Cannot test LED. Arduino not connected.`);
        }
    });

    socket.on('test_printer_sfx', () => {
        io.emit('play_printer_sfx');
        addLog(`> 🔊 HARDWARE TEST: Triggered Printer SFX.`);
    });
    
    socket.on('force_start', () => {
        addLog(`>  FORCE START INITIALIZED`);
        startSessionLoop(isTestShootMode ? false : true, isTestShootMode);
    });
    
    socket.on('abort_session', () => {
        addLog(`>  OPERATOR OVERRIDE: SESSION ABORTED`);
        clearInterval(sequenceInterval);
        clearTimeout(sequenceTimeout);
        stopCountdownLED();
        sessionInProgress = false;
        currentSessionIsTestShoot = false;
        currentSessionPhotos = [];
        if (!printJobActive) finishDisplaySession();
        evaluateLEDState(); 
        io.emit('hardware_update', { type: 'status', value: 'IDLE' });
    });

    socket.on('reset_balance', () => {
        availableBalance = 0;
        io.emit('hardware_update', { type: 'balance', value: availableBalance });
        evaluateLEDState(); 
        addLog(">  Operator reset customer balance to 0.");
    });
    
    socket.on('reset_revenue', () => {
        dailyRecords = [];
        refreshTotals();
        saveStats();
        emitAuditUpdate();
        addLog(">  Vault stats permanently reset by operator.");
    });

    socket.on('clear_revenue_week', (weekStartValue) => {
        const weekStart = parseStoredDate(weekStartValue);
        if (!weekStart || startOfWeek(weekStart).getTime() !== weekStart.getTime()) {
            socket.emit('revenue_error', 'Unable to clear the selected week.');
            return;
        }

        const selectedWeekStart = weekStart.getTime();
        const recordsBefore = dailyRecords.length;
        dailyRecords = dailyRecords.filter(record => {
            const recordDate = parseStoredDate(record.date);
            return !recordDate || startOfWeek(recordDate).getTime() !== selectedWeekStart;
        });

        if (dailyRecords.length === recordsBefore) {
            socket.emit('revenue_error', 'No records found for the selected week.');
            return;
        }

        refreshTotals();
        saveStats();
        emitAuditUpdate();
        addLog(`>  Revenue records cleared for week starting ${weekStartValue}.`);
    });
    
    socket.on('restart_system', () => {
        addLog(`>  OPERATOR COMMAND: SYSTEM REBOOTING IN 3 SECONDS...`);
        setTimeout(() => {
            const child = spawn(process.argv[0], process.argv.slice(1), { detached: true, stdio: 'inherit' });
            child.unref(); 
            process.exit(); 
        }, 3000);
    });
});

app.get('/api/gallery', async (req, res) => {
    try {
        const files = (await listArchiveFiles())
            .map(file => {
                return { name: file.name, url: `http://127.0.0.1:${PORT}/archive/${encodeURIComponent(file.name)}`, timestamp: file.mtime };
            })
            .sort((a, b) => b.timestamp - a.timestamp); 
        res.json(files);
    } catch (error) { res.status(500).json({ error: "Failed to load gallery" }); }
});

app.delete('/api/gallery/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!filename.startsWith('collage_') || !filename.endsWith('.jpg')) return res.status(403).json({ error: "Invalid file type" });
    const filePath = resolveArchivePath(filename);
    try {
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath); 
            addLog(` Permanently deleted archive: ${filename}`);
            res.json({ success: true, message: "File deleted successfully" });
        } else res.status(404).json({ error: "File not found" });
    } catch (error) { res.status(500).json({ error: "Failed to delete file" }); }
});

function waitForFile(filePath, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
        const checkInterval = 200; 
        let elapsed = 0;
        const timer = setInterval(() => {
            if (fs.existsSync(filePath)) {
                clearInterval(timer);
                setTimeout(() => resolve(true), 200); 
            }

            elapsed += checkInterval;
            if (elapsed >= timeoutMs) {
                clearInterval(timer);
                reject(new Error(`Timeout waiting for file: ${filePath}`));
            }
        }, checkInterval);
    });
}

function decodeImagePayload(payload, maxBytes = 50 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        setImmediate(() => {
            try {
                if (typeof payload !== 'string' || !/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(payload)) {
                    throw new Error('Only JPG, PNG, and WebP images are supported.');
                }
                const buffer = Buffer.from(payload.replace(/^data:image\/(?:jpeg|jpg|png|webp);base64,/i, ''), 'base64');
                if (!buffer.length || buffer.length > maxBytes) {
                    throw new Error(`Image must be between 1 byte and ${Math.round(maxBytes / (1024 * 1024))} MB.`);
                }
                resolve(buffer);
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function createCustomCollage(photos, outputPath, framePath) {
    const photoHeight = COLLAGE_SLOT_HEIGHT;
    const slotPositions = COLLAGE_SLOT_POSITIONS;
    const slotWidths = COLLAGE_SLOT_POSITIONS.map(() => COLLAGE_SLOT_WIDTH);
    const slotPhotos = photos.length === 4
        ? [photos[0], photos[0], photos[1], photos[1], photos[2], photos[2], photos[3], photos[3]]
        : photos;
    const photoLayers = await Promise.all(slotPhotos.map(async (photo, index) => ({
        input: await sharp(photo).resize(slotWidths[index], photoHeight, { fit: 'cover', position: 'centre' }).jpeg().toBuffer(),
        left: slotPositions[index][0],
        top: slotPositions[index][1]
    })));
    const background = await sharp(framePath).resize(1200, 1800, { fit: 'fill' }).png().toBuffer();
    const frameOverlay = await createFrameOverlay(framePath);
    await sharp(background).composite(photoLayers.concat({ input: frameOverlay })).jpeg({ quality: 90 }).toFile(outputPath);
}

const COLLAGE_WIDTH = 1200;
const COLLAGE_HEIGHT = 1800;
const COLLAGE_SLOT_WIDTH = 514;
const COLLAGE_SLOT_HEIGHT = 389;
const COLLAGE_SLOT_POSITIONS = [
    [50, 144], [638, 144], [50, 545], [638, 545],
    [50, 947], [638, 947], [50, 1350], [638, 1350]
];

async function createFrameOverlay(framePath) {
    const { data, info } = await sharp(framePath)
        .resize(COLLAGE_WIDTH, COLLAGE_HEIGHT, { fit: 'fill' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

    let rowsProcessed = 0;
    for (const [left, top] of COLLAGE_SLOT_POSITIONS) {
        for (let y = top; y < top + COLLAGE_SLOT_HEIGHT; y++) {
            for (let x = left; x < left + COLLAGE_SLOT_WIDTH; x++) {
                const offset = (y * info.width + x) * info.channels;
                const red = data[offset];
                const green = data[offset + 1];
                const blue = data[offset + 2];
                const isWhiteSlotPixel =
                    red >= 210 &&
                    green >= 210 &&
                    blue >= 210 &&
                    Math.max(red, green, blue) - Math.min(red, green, blue) <= 18;

                if (isWhiteSlotPixel) data[offset + 3] = 0;
            }
            rowsProcessed++;
            if (rowsProcessed % 64 === 0) {
                await new Promise(resolve => setImmediate(resolve));
            }
        }
    }

    return sharp(data, {
        raw: {
            width: info.width,
            height: info.height,
            channels: 4
        }
    }).png().toBuffer();
}

async function createCollage(photos, outputPath, filterConfig) {
    try {
        // These coordinates match the eight photo slots in the 1200x1800 frames.
        const photoWidth = COLLAGE_SLOT_WIDTH - 1;
        const photoHeight = COLLAGE_SLOT_HEIGHT;
        const leftX = 50;
        const rightX = 638;
        const leftPhotoWidth = COLLAGE_SLOT_WIDTH;
        const rightPhotoWidth = COLLAGE_SLOT_WIDTH;
        const rowY = [144, 545, 947, 1350];
        const resizedImages = await Promise.all(
            photos.map(async (photoPath) => {
                await waitForFile(photoPath);
                // Preserve the camera image proportions while filling each frame slot.
                let img = sharp(photoPath).resize(photoWidth, photoHeight, { fit: 'cover', position: 'centre' });
                
                const filter = filterConfig || appConfig.filters.NORMAL;
                const amount = filter.intensity / 100;
                const grayscale = filter.grayscale * amount;
                const brightness = 1 + ((filter.brightness / 100) - 1) * amount;
                const saturation = 1 + ((filter.saturation / 100) - 1) * amount;
                const contrast = 1 + ((filter.contrast / 100) - 1) * amount;
                const invert = (filter.invert * amount) / 100;
                const gray = grayscale / 100;
                img = img.recomb([
                    [1 - gray + 0.299 * gray, 0.587 * gray, 0.114 * gray],
                    [0.299 * gray, 1 - gray + 0.587 * gray, 0.114 * gray],
                    [0.299 * gray, 0.587 * gray, 1 - gray + 0.114 * gray]
                ]).modulate({ saturation: Math.max(0, saturation), brightness: Math.max(0, brightness) })
                    .linear(Math.max(0, contrast), 128 * (1 - Math.max(0, contrast)));
                if (invert > 0) {
                img = img.recomb([
                    [1 - 2 * invert, 0, 0],
                    [0, 1 - 2 * invert, 0],
                    [0, 0, 1 - 2 * invert]
                ]).linear(1, 255 * invert);
                }
                if (filter.blur > 0) img = img.blur(filter.blur * amount);
                if (filter.sepia > 0) {
                    const sepia = (filter.sepia * amount) / 100;
                    img = img.recomb([
                        [1 - 0.607 * sepia, 0.769 * sepia, 0.189 * sepia],
                        [0.349 * sepia, 1 - 0.314 * sepia, 0.168 * sepia],
                        [0.272 * sepia, 0.534 * sepia, 1 - 0.869 * sepia]
                    ]);
                }
                return img.toBuffer();
            })
        );
        
        const activeFramePath = appConfig.activeFrame ? resolveFramePath(appConfig.activeFrame) : '';
        const backgroundInput = activeFramePath
            ? await sharp(activeFramePath)
                .resize(1200, 1800, { fit: 'fill' }).png().toBuffer()
            : { create: { width: 1200, height: 1800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } };
        const photoLayers = [];
        for (const [index, top] of rowY.entries()) {
            photoLayers.push({
                input: await sharp(resizedImages[index])
                    .resize(leftPhotoWidth, photoHeight, { fit: 'cover', position: 'centre' }).jpeg().toBuffer(),
                top,
                left: leftX
            });
            photoLayers.push({
                input: await sharp(resizedImages[index])
                    .resize(rightPhotoWidth, photoHeight, { fit: 'cover', position: 'centre' }).jpeg().toBuffer(),
                top,
                left: rightX
            });
        }
        const compositeLayers = activeFramePath
            ? photoLayers.concat({ input: await createFrameOverlay(activeFramePath) })
            : photoLayers;
        await sharp(backgroundInput).composite(compositeLayers).jpeg({ quality: 90 }).toFile(outputPath);

        photos.forEach(photoPath => { 
            if (fs.existsSync(photoPath)) { try { fs.unlinkSync(photoPath); } catch(e) {} }
        });
    } catch (error) { throw error; }
}

function listFrames() {
    const names = new Set();
    [framesFolder, legacyFramesFolder, bundledFramesFolder].forEach(folder => {
        if (!fs.existsSync(folder)) return;
        fs.readdirSync(folder)
            .filter(name => /\.(jpe?g|png|webp)$/i.test(name))
            .forEach(name => names.add(name));
    });
    return [...names].sort((a, b) => a.localeCompare(b))
        .map(name => ({ name, url: `http://127.0.0.1:${PORT}/frames/${encodeURIComponent(name)}` }));
}

function resolveFramePath(filename) {
    if (typeof filename !== 'string' || filename !== path.basename(filename)) return '';
    for (const folder of [framesFolder, legacyFramesFolder, bundledFramesFolder]) {
        const candidate = path.join(folder, filename);
        if (fs.existsSync(candidate)) return candidate;
    }
    return '';
}

async function listArchiveFiles() {
    const files = new Map();
    for (const folder of [masterFolder, ...legacyArchiveFolders, bundledArchiveFolder]) {
        let names;
        try {
            names = await fs.promises.readdir(folder);
        } catch (error) {
            if (error.code === 'ENOENT') continue;
            throw error;
        }

        const matchingNames = names.filter(name => /^collage_.*\.jpg$/i.test(name));
        const folderFiles = await Promise.all(matchingNames.map(async name => {
            const filePath = path.join(folder, name);
            try {
                const stats = await fs.promises.stat(filePath);
                return { name, path: filePath, mtime: stats.mtime.getTime() };
            } catch (error) {
                if (error.code === 'ENOENT') return null;
                throw error;
            }
        }));
        folderFiles.forEach(file => {
            if (file) files.set(file.name, file);
        });
    }
    return [...files.values()];
}

function resolveArchivePath(filename) {
    if (typeof filename !== 'string' || filename !== path.basename(filename)) return '';
    for (const folder of [masterFolder, ...legacyArchiveFolders, bundledArchiveFolder]) {
        const candidate = path.join(folder, filename);
        if (fs.existsSync(candidate)) return candidate;
    }
    return '';
}

function listImageNames(folders, pattern) {
    const names = new Set();
    folders.forEach(folder => {
        if (!fs.existsSync(folder)) return;
        fs.readdirSync(folder)
            .filter(name => pattern.test(name))
            .forEach(name => names.add(name));
    });
    return [...names].sort((a, b) => a.localeCompare(b));
}

app.get('/api/frames', (req, res) => {
    try {
        res.json(listImageNames(
            [framesFolder, legacyFramesFolder, bundledFramesFolder],
            /\.(jpe?g|png|webp)$/i
        ));
    } catch (error) {
        res.status(500).json({ error: 'Failed to load frames.' });
    }
});

app.get('/api/archive', (req, res) => {
    try {
        res.json(listImageNames(
            [masterFolder, ...legacyArchiveFolders, bundledArchiveFolder],
            /^collage_.*\.jpg$/i
        ));
    } catch (error) {
        res.status(500).json({ error: 'Failed to load archive.' });
    }
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(` FLIK Master Backend running on port ${PORT}`);
    if (process.send) process.send({ type: 'server-ready' });
});