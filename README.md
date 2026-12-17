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

- **Pairing** - automatic time-based pairing or a manual six-digit code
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
- Install `desktop\release\DroidBridge-Setup.msi` for your Windows account, then launch **DroidBridge** from Start. The portable build is `DroidBridge-0.2.0.exe`. If an older copy is still running, exit it in Task Manager first so it releases port 8787.
- The app window opens automatically (`http://127.0.0.1:8787`).
- Open **Connection** and click **Auto-detect phone** (or enter the phone IP), then follow the setup below.
- Use:
  - **Upload APK** / **Install APK**
  - **Start screen view** (mirror)
  - **Reset rotation** after rotation
  - Tap/swipe/buttons/text input

> No USB cable needed. Your laptop just needs to be connected to the phone hotspot.

### Automatic pairing

1. On Android, tap **Set up automatic pairing**.
2. On Windows, click **Enable auto-pair**. Compare the six digits on the two screens. Tap **Approve** on Android only if they match. Nothing needs to be typed. Setup expires in 90 seconds.
3. Leave automatic date and time enabled on both devices. The apps independently calculate a six-digit code every 30 seconds (RFC 6238). No internet or Google account is needed. The local connection is still required to pair and control the phone.

The setup key stays in Android app-private storage and in the Windows browser profile as a non-exportable CryptoKey. Use the same browser profile and local URL each time. Windows checks the phone's time-based proof before reusing or renewing its 12-hour session. The phone accepts one adjacent time step on either side and limits pairing to five attempts per 30 seconds. If a code was already used, wait for the next one.

**Forget phone** removes the key and session from this browser. **Set up automatic pairing → Revoke access** on Android replaces the key and cancels all sessions. To pair manually, enter the current six-digit phone code instead of saving a key. MCP has its own automatic pairing setup below.

Use only a trusted hotspot. The existing HTTP connection carries pairing codes, session tokens and screen data without transport encryption. During setup, the phone encrypts the comparison code and approved setup key for a temporary Windows RSA-OAEP key.

## File transfer

Update both apps and keep one paired desktop open. Open **File transfer** on Windows to drag in files or choose them. The active file shows bytes and an animated percentage on each device. If a file provider does not report the size, the apps show bytes until saving finishes. Recent transfers are kept for this session. The first transfer creates the receiving folder. Files stay on the receiving device even if you disconnect.

- **PC to Android** — Choose one or more files under **File transfer**, then select **Send to phone**. Find them in **Internal storage → Download → DroidBridge**. On Android 8 or 9, tap **Allow receiving files** first.
- **Android to PC** — Tap **Choose files to send to PC** in the companion. Select the files, then click **Save** or **Save all** on Windows. Use **Open PC folder** to open **Downloads → DroidBridge** in File Explorer.
- The phone offers only the selected files to the active session. **Cancel waiting files** clears pending offers. Select files again after restarting the server or changing sessions.
- File transfer never installs APKs. Use a trusted hotspot because file contents travel over HTTP.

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

Reload the MCP server. On Android, open **Set up automatic pairing** and call `start_auto_pair` in MCP. Compare the six digits and tap **Approve** only if they match. Keep the MCP process running until `connection_status` reports `automatic: true` and `paired: true`. The desktop and MCP each need one approval. For manual access, use `pair` with the current rotating phone code.

MCP tools include: `start_auto_pair`, `pair`, `connection_status`, `list_devices`, `get_device_info`, `upload_apk`, `install_apk`, `get_screen_status`, `restart_screen_capture`, `get_screenshot`, `tap`, `swipe`, `input_key`, `input_text`.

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

### Windows installer

Install WiX 4 (for example, `dotnet tool install --global wix --version 4.0.6`) and Bun. From `desktop`, run `npm run build:installer`. This builds the portable versioned EXE and a per-user x64 MSI in `release`. Uninstall through Windows Settings → Apps. Your received files remain in Downloads.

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
