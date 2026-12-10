<div align="center">

# DroidBridge (usb-connect)

**Control your Android phone from your Windows PC over the phone's hotspot.**  
No USB cable. No ADB. No Wi-Fi router. No cloud.

</div>

---

DroidBridge lets a Windows laptop connect to an Android phone when the laptop is connected to the phone's hotspot. The phone runs a small companion app (server), and the PC uses a desktop app (or MCP tools) to pair, mirror the screen, send input, and install APKs.

## Why

- **No USB needed** - works over the phone hotspot
- **No ADB / wireless debugging setup**
- **No separate Wi-Fi router**
- **No cloud / no external server** - direct local connection to the phone
- **MCP support** - let an AI agent install APKs, tap, swipe, type, and capture the screen

## What it can do

- **Pairing** - enter the 6-digit code shown on the phone
- **Device info** - model, Android version, connection status
- **APK install** - upload an APK from PC to phone and trigger install
- **Screen mirror** - live MJPEG screen view in the desktop app
- **Screen control** - tap, swipe, Back/Home/Recents, and text input
- **MCP server** - use the same controls from OpenCode / MCP clients

## How it works

1. Phone runs the **DroidBridge companion app** and starts the local server.
2. Laptop connects to the **phone's hotspot**.
3. Desktop app/MCP discovers the phone (gateway) and connects.
4. You pair once with the code shown on the phone, then control it.

## Quick Start (easy way)

### 1) Phone (Android companion)
- Install the companion APK on your phone (`android-companion` project).
- Open DroidBridge on the phone.
- Turn on **Hotspot** and connect your laptop to it.
- Tap **Start server** in the app.
- For screen mirroring: tap **Start screen share** and accept the Android screen-capture prompt (one-time per grant).
- For touch/text control: enable **DroidBridge Accessibility Service** in Android settings.

### 2) PC (Windows desktop app)
- Run `desktop\release\DroidBridge.exe` (or build it yourself - see below).
- The app window opens automatically (`http://127.0.0.1:8787`).
- Click **Discover / Connect** (or enter the phone IP), then enter the 6-digit pairing code.
- Use:
  - **Upload APK** / **Install APK**
  - **Start screen view** (mirror)
  - **Restart screen (landscape)** after rotation
  - Tap/swipe/buttons/text input

> No USB cable needed. Your laptop just needs to be connected to the phone hotspot.

## MCP (OpenCode)

This repo includes an MCP server (`mcp-server/`) so agents can control the phone.

Example OpenCode config (`opencode.jsonc`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "droidbridge": {
        "type": "local",
        "command": ["node", "D:\\usb connect\\mcp-server\\dist\\index.js"]
      }
    }
  }
}
```

Then reload OpenCode. When the phone shows a pairing code, call the `pair` tool with the code.  
The token is saved locally (`~/.droidbridge-mcp.json`) so you don't have to re-pair every time.

MCP tools include: `pair`, `connection_status`, `list_devices`, `get_device_info`, `upload_apk`, `install_apk`, `get_screen_status`, `restart_screen_capture`, `get_screenshot`, `tap`, `swipe`, `input_key`, `input_text`.

## Build from source

### Android companion (APK)
```bash
cd android-companion
./gradlew :app:assembleDebug
```
APK output: `android-companion/app/build/outputs/apk/debug/app-debug.apk`

### Desktop (dev/build)
```bash
cd desktop
npm install
npm run build
npm run start
```
Open `http://127.0.0.1:8787`

### Desktop single-file EXE (Windows)
```bash
cd desktop
npm run build
npm run build:exe
```
Output: `desktop/release/DroidBridge.exe`

### MCP server
```bash
cd mcp-server
npm install
npm run build
```

## Notes / limitations

- Android requires user confirmation for screen capture (MediaProjection) and APK installation.
- Touch/text control requires enabling the Accessibility service on the phone.
- Screen mirror uses MJPEG (stable over hotspot). High-FPS/H.264 mode was removed because it was unreliable in this setup.
- This is a local-hotspot tool (no cloud relay). Both devices must be on the same hotspot network.

## Project structure

```text
android-companion/   Android app (server + screen capture + input + APK install)
desktop/             Windows desktop UI/server (web UI + local bridge)
mcp-server/          MCP server for agent/tool control
docs/                Manual verification notes
scripts/             Smoke tests
```

## License

[MIT](LICENSE)
