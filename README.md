# FLIK Photobooth

FLIK is a Windows desktop application for operating a live-event photobooth. The Electron app provides the operator dashboard and guest display; a local Node.js service manages the camera, Arduino, photo processing, printing, and booth records.

## Features

- Four-shot sessions with countdowns, live camera view, and captured-shot previews.
- Paid sessions, Free Play, and a Test Shoot mode that captures without charging or printing.
- Normal, Noir, and Film II filters, plus editable filter settings and saved presets.
- Photo strips made from the four captures and the selected frame, with optional automatic printing.
- An archive for reviewing and printing saved strips, uploading photos, and creating custom strips.
- Dashboard controls for the session price, printer, background music, and hardware status.
- A second-screen display for idle event images or videos, live previews, countdown graphics, and print previews.
- Revenue and session reports saved locally.

## Requirements

- Windows 10 or later.
- Node.js LTS for development and building.
- [digiCamControl](https://digicamcontrol.com/) installed at its default path:
  `C:\Program Files (x86)\digiCamControl\CameraControlRemoteCmd.exe`.
  Keep digiCamControl running with the camera connected. FLIK uses its remote command for captures and its local live-view endpoint at `http://127.0.0.1:5513/liveview.jpg`.
- For paid hardware sessions: an Arduino Mega 2560 running the maintained sketch at `src/arduino/photobooth/photobooth.ino`, a bill acceptor, start button, and three filter buttons.
- A Windows printer configured in FLIK Settings for automatic printing.

The Arduino connection is detected automatically and uses serial at 115200 baud; the port is not fixed to `COM9`. Each bill pulse adds PHP 10 to the balance, so configure the bill acceptor to emit one pulse per PHP 10 (for example, a PHP 50 bill emits 5 pulses, PHP 100 emits 10, and PHP 200 emits 20). Connect the inputs using `INPUT_PULLUP`:

| Input | Mega 2560 pin | Serial event |
| --- | --- | --- |
| Bill acceptor pulse | D2 | `BILL_INSERTED` |
| Start button | D7 | `RED_BUTTON` |
| Filter button 1 | D12 | `FILTER_1` |
| Filter button 2 | D13 | `FILTER_2` |
| Filter button 3 | D22 | `FILTER_3` |

The arcade, green, and system LED outputs are on D8, D9, and D10. Filter buttons select Normal, Noir, and Film II, respectively.

## Development

```powershell
git clone https://github.com/Seanski29/Flik-70sPhotobooth.git
cd Flik-70sPhotobooth
npm install
npm start
```

`npm start` launches the Electron app, which starts the local backend when one is not already available. The dashboard and backend communicate over localhost; connect and start digiCamControl before testing a camera session.

## Build the Windows installer

```powershell
npm run build
```

Electron Builder creates a Windows NSIS installer in `dist`. The installer lets the operator choose an installation directory.

## Operator workflow

1. Select the Windows printer in **Settings** and choose the session price.
2. Connect the camera, Arduino, and printer. The dashboard reports hardware status.
3. Use the dashboard to enable Free Play or Test Shoot when needed. Otherwise, paid sessions start after enough bill pulses have been received.
4. The start button begins a four-photo countdown and capture sequence. Filter-button presses can preview a filter; the selected session filter is applied to the captures.
5. FLIK combines the captures with the active frame. Paid sessions are recorded and sent to the configured printer; Test Shoot sessions are not charged or printed.
6. Use **Display Preview** to open the guest display in a separate window. The **Display** page manages idle event media and countdown graphics.

## Project layout

```text
.
├── assets/                 # Logo, audio, backgrounds, and photo frames
├── build/                  # Electron application icon
├── dist/                   # Generated Windows installer
├── src/
│   ├── archive/            # Captures and generated strips
│   ├── arduino/            # Arduino sketches; see maintained sketch above
│   ├── css/style.css       # Shared application styles
│   ├── frames/             # Additional frame assets
│   ├── html/               # Login, dashboard, archive, display, and settings pages
│   └── js/                 # UI scripts, local backend, and development data
│       ├── config.json     # Local booth configuration
│       └── stats.json      # Local revenue/session records
├── main.js                 # Electron entry point and window management
├── preload.js              # Narrow, context-isolated desktop API
└── package.json            # Dependencies, scripts, and Windows packaging config
```

## Local data

The application stores its configuration and revenue/session records in `config.json` and `stats.json` in its data directory. During development these files are under `src/js`. In a packaged app, FLIK uses `~/Flik-70sPhotobooth` when that folder exists; otherwise it uses Electron's user-data directory in a `data` subfolder. Set `FLIK_DATA_DIR` to use a different data directory.

Captures, generated strips, frame uploads, and display assets are stored locally on the booth computer. FLIK does not provide a cloud gallery or automatically upload photographs.

## License

This project is proprietary software for the FLIK Photobooth system. All rights reserved.
