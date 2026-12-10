<div align="center">

# DroidBridge

[![License: MIT](https://img.shields.io/badge/License-MIT-1a1a1a?style=for-the-badge)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/royshubham305/usb-connect?style=for-the-badge&logo=github&logoColor=white)](https://github.com/royshubham305/usb-connect)

**Control your Android phone from your Windows PC over the phone hotspot.**

No cable. No ADB. No router. No cloud.

### No USB cable, no ADB, no router

See the phone screen on your PC, tap and type on it, and install APKs, all over the phone hotspot.

</div>

---

DroidBridge is a small set of apps that lets a Windows laptop talk straight to an Android phone. The phone runs a companion app. The laptop joins the phone hotspot. Then the desktop app finds the phone, you pair once with a code, and you control it from the PC.

There is no server in the middle. Nothing goes to the cloud. Both devices just need to be on the same hotspot.

## What it can do

- **Pairing.** Enter the 6 digit code shown on the phone. Pair once, then it remembers you.
- **Device info.** Model, Android version, and connection status.
- **APK install.** Upload an APK from the PC and install it on the phone.
- **Screen mirror.** Live screen view in the desktop app.
- **Screen control.** Tap, swipe, Back, Home, Recents, and text input.
- **MCP server.** Let an AI agent do the same things from OpenCode or another MCP client.

## How it works

1. The phone runs the DroidBridge companion app and starts its local server.
2. The laptop connects to the phone hotspot.
3. The desktop app or MCP server finds the phone and connects to it.
4. You pair once with the code shown on the phone. Then you control it.

## Install

There is no download yet. No release has been published. Build it from source for now. See [Build from source](#build-from-source).

## Quick Start

### 1. Phone

- Install the companion APK on your phone. Build it from `android-companion`, see below.
- Open DroidBridge on the phone.
- Turn on Hotspot and connect your laptop to it.
- Tap **Start server** in the app.
- For screen mirroring, tap **Start screen share** and accept the Android screen capture prompt. You only need to accept it once per grant.
- For touch and text control, turn on the DroidBridge Accessibility Service in Android settings.

### 2. PC

- Run `desktop\release\DroidBridge.exe`. Or build it yourself, see below.
- The app window opens by itself at `http://127.0.0.1:8787`.
- Click **Discover / Connect**, or enter the phone IP by hand. Then enter the 6 digit pairing code.
- Use it to:
  - **Upload APK** and **Install APK**
  - **Start screen view** to mirror the phone
  - **Restart screen (landscape)** after you rotate the phone
  - Tap, swipe, use the buttons, and type text

No USB cable needed. Your laptop just needs to be on the phone hotspot.

## Screen mirror

The mirror is a live MJPEG view in the desktop app. It is plain and steady over a hotspot.

If you rotate the phone, use **Restart screen (landscape)** in the desktop app to fix the view.

## MCP

This repo has an MCP server in `mcp-server`, so an agent can control the phone with the same tools the desktop app uses.

Example OpenCode config (`opencode.jsonc`). Change the path to where you built the server on your own PC:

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

Then reload OpenCode. When the phone shows a pairing code, call the `pair` tool with that code. The token is saved on your PC in `~/.droidbridge-mcp.json`, so you do not need to pair again every time.

### MCP tools

| Tool | What it does |
| --- | --- |
| `pair` | Pair with the phone using the code shown on it |
| `connection_status` | Check if the phone is connected |
| `list_devices` | List the phones that are available |
| `get_device_info` | Get the phone model, Android version, and status |
| `upload_apk` | Upload an APK from the PC to the phone |
| `install_apk` | Install an APK that was uploaded |
| `get_screen_status` | Check if screen sharing is on |
| `restart_screen_capture` | Restart screen sharing, for example after rotation |
| `get_screenshot` | Take a screenshot of the phone screen |
| `tap` | Tap a point on the screen |
| `swipe` | Swipe on the screen |
| `input_key` | Press a key, like Back or Home |
| `input_text` | Type text on the phone |

## Build from source

### Android companion

```bash
cd android-companion
./gradlew :app:assembleDebug
```

The APK is at `android-companion/app/build/outputs/apk/debug/app-debug.apk`.

### Desktop

```bash
cd desktop
npm install
npm run build
npm run start
```

Open `http://127.0.0.1:8787`.

### Desktop EXE for Windows

```bash
cd desktop
npm run build
npm run build:exe
```

The output is `desktop/release/DroidBridge.exe`.

### MCP server

```bash
cd mcp-server
npm install
npm run build
```

## Limits, stated plainly

- Android asks you to confirm screen capture and APK installs. That is Android, not this app. You have to tap yes on the phone.
- Touch and text control only work after you turn on the DroidBridge Accessibility Service on the phone.
- The mirror uses MJPEG. It is steady over a hotspot, but it is not high frame rate video. A faster H.264 mode was tried and removed, because it was not reliable in this setup.
- This is a local hotspot tool only. There is no cloud relay. Both devices must be on the same hotspot network.
- The desktop app is for Windows.

## Project structure

```text
android-companion/   Android app, server plus screen capture plus input plus APK install
desktop/             Windows desktop UI and server, web UI plus local bridge
mcp-server/          MCP server for agent and tool control
docs/                Manual verification notes
scripts/             Smoke tests
```

## License

[MIT](LICENSE)
