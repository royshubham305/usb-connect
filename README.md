<div align="center">

# DroidBridge

[![License: MIT](https://img.shields.io/badge/License-MIT-1a1a1a?style=for-the-badge)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/royshubham305/usb-connect?style=for-the-badge&logo=github&logoColor=white)](https://github.com/royshubham305/usb-connect)

**Debug your Android app from your Windows PC over the phone hotspot.**

No cable. No ADB. No router. No cloud.

### Pair once, then it just connects

Set up automatic pairing once and approve it on the phone. After that, the PC and phone recognise each other with a time based code. Nothing to type.

Mirror the screen, install and launch APKs, read real crashes and logs, and send files both ways, all over the phone hotspot.

</div>

---

DroidBridge is a small set of apps that lets a Windows laptop talk straight to an Android phone. The phone runs a companion app. The laptop joins the phone hotspot. Then the desktop app finds the phone, you pair, and you debug and test from the PC.

There is no server in the middle. Nothing goes to the cloud. Both devices just need to be on the same hotspot, and it should be a hotspot you trust. See [Security](#security-stated-plainly) below.

## What it can do

- **Automatic pairing.** Set it up once, compare six digits on both screens, and approve on the phone. After that, pairing happens on its own. A manual six digit code still works if you prefer it.
- **Device info.** Model, Android version, and connection status.
- **APK install.** Upload an APK from the PC and install it on the phone.
- **Screen mirror.** Live MJPEG screen view in the desktop app, with Reset rotation after you turn the phone.
- **No remote input.** Accessibility was removed fully in alpha 7. There is no tap, swipe, key or text control from the PC or the agent. Screen mirror is view only, drive the app by hand on the phone.
- **File transfer.** Send files from PC to phone, and from phone to PC, with progress on both devices.
- **MCP server.** Let an AI agent do the same things from OpenCode or another MCP client, including automatic pairing. Stage 7 adds an agent test loop: launch an app by package, wait for the next crash or freeze after a marker, read one debug snapshot, list recent events newest first, and install then launch in one call, so an agent can test, read the real stack trace, fix, reinstall and retest.
- **Encrypted debug channel.** The desktop app and the MCP server can open an encrypted debug session with the phone, ask for debug status, list stored debug events, and read the latest crash with its stack trace. Only debug traffic is encrypted. Screen, files and APK install are not encrypted yet, see Security below.
- **Debug workspace.** The desktop app has a Debug page in the sidebar with live event counts, filters for package, type and severity, text search over loaded events, a crashes only view, full event detail with copy and download, and pause for reading a stack trace without the list moving. A Performance section shows the latest heap and CPU readings with small charts, the latest freeze, and network failures.
- **Debug SDK and Test Lab.** A small Kotlin library can sit inside a debug build of your own app and record logs, handled exceptions and real crashes with stack traces. It also samples heap, CPU and thread count while the app is in the foreground, records main thread freezes with a stack trace, slow frame summaries, activity lifecycle changes, and network calls you opt in through an OkHttp interceptor or a manual call, with query values stripped and no headers or bodies ever recorded. Test Lab is a sample app that shows it working, with buttons to allocate memory, burn CPU, freeze the main thread, slow frames, and make a real network success and failure call. After you approve the app once in the companion, events are relayed to the companion, stored there encrypted, and read back by the desktop app and MCP over the encrypted debug channel. A crash is delivered on the next app launch, because the dying process cannot send it.

- **One line SDK setup.** Stage 8 adds Gradle automation: the debug SDK publishes as an AAR with the coordinate `com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8`, so an outside app adds one JitPack repository line and one `debugImplementation` line, debug builds only. A minimal sample in `examples/minimal-app` exercises the same coordinate, and a release check script and Gradle task fail if SDK code ever leaks into a release APK. The public JitPack route is unproven until a clean outside build resolves it after the tag, and the alpha 6 coordinate is still unproven that way, the release AAR asset and local publish routes work offline.
- **Engine adapters, alpha 8.** Godot 4.4 plus, Flutter, React Native and Capacitor packages wrap the same debug SDK with log, captured error, relay state, network record and sample proof apps. See `docs/API.md` and `docs/EXAMPLES.md`. Godot export proof is done locally, adapter phone proof is still open.

## How it works

1. The phone runs the DroidBridge companion app and starts its local server.
2. The laptop connects to the phone hotspot.
3. The desktop app or MCP server finds the phone, the hotspot gateway, and connects to it.
4. You pair, automatically or with a code. Then you install, launch, debug and move files.

## Install

Downloads are on the GitHub releases page. The current prerelease is v0.3.0-alpha.8, with eight files: `DroidBridge-0.3.0-alpha.8.exe` for Windows, `DroidBridge-companion-0.3.0-alpha.8.apk` for the phone, `DroidBridge-TestLab-0.3.0-alpha.8.apk` for the crash capture sample, `droidbridge-debug-0.3.0-alpha.8.aar` for adding the debug SDK to your own app, and Godot, Flutter, React Native and Capacitor adapter zips. A `SHA256SUMS.txt` file lists checksums for all eight.

The EXE is not code signed yet, so Windows may warn about an unknown publisher. The APK files are debug signed. Alpha 7 uses the same signing key as alpha 3, alpha 4, alpha 5 and alpha 6, so it installs over those copies. If installing over an older alpha 2 or earlier copy fails, uninstall the older copy first. Pairing, app approval and stored debug events reset when you do that. Alpha 7 removes accessibility fully, keeping only the install packages permission. Play Protect behaviour is unproven until a phone install check by tapping the file, a warning is still possible because the install packages permission remains. If it blocks, install with Android Studio or ADB instead. Test Lab installs normally.

After updating, run automatic pairing setup again on the desktop app and on the MCP server. The debug channel needs a second stored key that older setups do not have.

### Phone

Install the companion APK on your phone, from the prerelease download above or built from `android-companion`, see [Build from source](#build-from-source).

### PC

Two Windows options:

- **Installer.** Install `desktop\release\DroidBridge-Setup.msi` for your Windows account, then launch DroidBridge from Start. Uninstall later through Windows Settings, Apps. Your received files stay in Downloads.
- **Portable.** Run `DroidBridge-0.3.0-alpha.8.exe`. No install needed.

If an older copy is still running, exit it in Task Manager first, so it releases port 8787. The app window opens by itself at `http://127.0.0.1:8787`.

## Quick Start

### 1. Phone

- Open DroidBridge on the phone.
- Turn on Hotspot and connect your laptop to it.
- Tap **Start server** in the app.
- For screen mirroring, tap **Start screen share** and accept the Android screen capture prompt. You only need to accept it once per grant.

### 2. PC

- Launch DroidBridge. The app window opens at `http://127.0.0.1:8787`.
- Open **Connection** and click **Auto-detect phone**, or enter the phone IP by hand.
- Pair, using automatic pairing below or a manual code.
- Then use Upload APK and Install APK, Start screen view, Reset rotation, File transfer, and the Debug page.

No USB cable needed. Your laptop just needs to be on the phone hotspot.

## Automatic pairing

Set this up once. After that, you do not type a code each time.

1. On Android, tap **Set up automatic pairing**.
2. On Windows, click **Enable auto-pair**.
3. Compare the six digits on the two screens. Tap **Approve** on Android only if they match. Nothing needs to be typed. Setup expires in 90 seconds.
4. Leave automatic date and time on, on both devices. The apps each calculate a six digit code every 30 seconds, following RFC 6238. No internet and no Google account are needed. The local hotspot connection is still required to pair and debug the phone.

How it is stored and checked:

- The setup key stays in app private storage on Android, and in the Windows browser profile as a CryptoKey that cannot be exported. Use the same browser profile and the same local URL each time.
- Windows checks the time based proof from the phone before it reuses or renews its 12 hour session.
- The phone accepts one adjacent time step on either side, and limits pairing to five attempts per 30 seconds. If a code was already used, wait for the next one.
- **Forget phone** on Windows removes the key and session from that browser.
- **Set up automatic pairing, then Revoke access** on Android replaces the key and cancels all sessions.
- To pair manually instead, enter the current six digit code shown on the phone. No key is saved.
- The desktop app and the MCP server each need their own approval.

## File transfer

Update both apps first, and keep one paired desktop open.

Open **File transfer** on Windows to drag files in, or choose them. The active file shows bytes and an animated percentage on each device. If a file provider does not report the size, the apps show bytes until saving finishes. Recent transfers are kept for this session. The first transfer creates the receiving folder. Files stay on the receiving device even if you disconnect.

### PC to Android

Choose one or more files under File transfer, then select **Send to phone**. Find them on the phone in Internal storage, Download, DroidBridge. On Android 8 or 9, tap **Allow receiving files** first.

### Android to PC

Tap **Choose files to send to PC** in the companion app. Select the files, then click **Save** or **Save all** on Windows. Use **Open PC folder** to open Downloads, DroidBridge in File Explorer.

The phone offers only the files you selected, and only to the active session. **Cancel waiting files** clears pending offers. Select files again after restarting the server or changing sessions.

File transfer never installs APKs. Use the APK install action for that.

## Screen mirror

The mirror is a live MJPEG view in the desktop app. It is plain and steady over a hotspot. If you rotate the phone, use **Reset rotation** to fix the view.

## MCP

This repo has an MCP server in `mcp-server`, so an agent can install, launch and debug apps on the phone with the same tools the desktop app uses.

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

Reload the MCP server. On Android, open **Set up automatic pairing**, then call `start_auto_pair` in MCP. Compare the six digits and tap Approve only if they match. Keep the MCP process running until `connection_status` reports `automatic: true` and `paired: true`.

For manual access, use `pair` with the current rotating code shown on the phone.

### MCP tools

The 23 tools are:

| Tool | What it does |
| --- | --- |
| `start_auto_pair` | Start automatic pairing setup |
| `pair` | Pair with the current six digit code from the phone |
| `connection_status` | Check if the phone is connected and paired |
| `list_devices` | List the phones that are available |
| `get_device_info` | Get the phone model, Android version, and status |
| `upload_apk` | Upload an APK from the PC to the phone |
| `install_apk` | Install an APK that was uploaded |
| `get_screen_status` | Check if screen sharing is on |
| `restart_screen_capture` | Fit screen sharing to the current screen size, for example after rotation |
| `get_screenshot` | Take a screenshot of the phone screen |
| `get_debug_status` | Ask the phone for debug status and stored event counts over the encrypted debug channel |
| `get_latest_crash` | Read the newest crash and stack trace from the phone |
| `list_debug_events` | List stored debug events from the phone, oldest first by cursor, for full history |
| `launch_app` | Launch an installed app by package and return a marker sequence for waiting |
| `wait_for_debug_event` | Wait for a crash, freeze or other event after a marker, with a timeout |
| `get_debug_snapshot` | One call with counts, latest crash and freeze, perf summary, network failures and newest events |
| `list_recent_debug_events` | List stored debug events newest first, for the latest evidence |
| `install_and_launch` | Upload and install an APK, wait for confirmation on the phone, then launch it and return a fresh marker |
| `get_debug_event` | Read one stored debug event by its ID |
| `get_latest_freeze` | Read the newest main thread freeze and its stack trace |
| `get_perf_summary` | Read the latest heap and CPU sample with recent min, max and average |
| `list_network_failures` | List recent failed or slow network calls recorded by the SDK |
| `run_debug_test_plan` | Run an ordered test plan of launches, waits and checks, and return a report |

## Build from source

### Android companion

```bash
cd android-companion
./gradlew :app:assembleDebug
```

The APK is at `android-companion/app/build/outputs/apk/debug/app-debug.apk`.

The Test Lab sample builds with `./gradlew :testlab:assembleDebug`, and its APK is at `android-companion/testlab/build/outputs/apk/debug/testlab-debug.apk`. The debug SDK library is the `debug` module. Test Lab only includes it in debug builds, never in release builds.

The debug SDK publishes as an AAR. From `android-companion`, `./gradlew :debug:publishToMavenLocal` puts `com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8` in your local Maven repo, and `examples/minimal-app` resolves that exact coordinate the way an outside app would. Its release check runs with `./gradlew :app:verifyReleaseHasNoDebugSdk` inside `examples/minimal-app`, or `scripts/check-release-apk.sh` against any release APK. See `android-companion/debug/README.md` for the two line setup.

### Desktop

```bash
cd desktop
npm install
npm run build
npm run start
```

Open `http://127.0.0.1:8787`.

### Desktop portable EXE for Windows

```bash
cd desktop
npm run build
npm run build:exe
```

The output is `desktop/release/DroidBridge.exe`. The versioned portable build takes its name from the version in `desktop/package.json`, for example `DroidBridge-0.3.0-alpha.8.exe`.

### Windows installer

Install WiX 4 and Bun first. For example:

```bash
dotnet tool install --global wix --version 4.0.6
```

Then, from `desktop`:

```bash
npm run build:installer
```

This builds the portable versioned EXE and a per user x64 MSI in `release`.

### MCP server

```bash
cd mcp-server
npm install
npm run build
```

## Security, stated plainly

Use only a trusted hotspot.

The connection between the phone and PC is HTTP, with no transport encryption. Pairing codes, session tokens, screen data, and file contents travel over that connection. Anyone who can watch that hotspot traffic could read them. Debug messages are the one exception, explained below.

During automatic pairing setup, the phone does encrypt the comparison code and the approved setup key for a temporary Windows RSA-OAEP key. That protects the setup step. It does not encrypt the normal session that follows.

Debug traffic is encrypted now. Phone and PC prove they hold the pairing secret, make fresh session keys for each debug session, and send debug messages with AES 256 GCM and sequence numbers, so replayed or changed messages are rejected. There is no plain fallback. If encryption cannot be set up, the debug channel refuses to open. It also needs automatic pairing, because a manual six digit code cannot protect a key exchange. Screen, files and APK install still travel as plain HTTP. No packet capture of the debug channel on a real hotspot has been done yet, so treat the encryption as built and tested in code, not yet proven on the wire.

So the rule is simple. Use your own phone hotspot, with a strong password, and do not use DroidBridge on a shared or public network.

## Limits, stated plainly

- Android asks you to confirm screen capture and APK installs. That is Android, not this app. You have to tap yes on the phone.
- There is no remote tap, swipe, key or text input. Accessibility was removed fully in alpha 7, so reaching a crash flow may need a hand on the phone. Launching an app by package needs only pairing. There is no force stop, clear data or uninstall tool.
- The mirror uses MJPEG. It is steady over a hotspot, but it is not high frame rate video. A faster H.264 mode was tried and removed, because it was not reliable in this setup.
- This is a local hotspot tool only. There is no cloud relay. Both devices must be on the same hotspot network.
- The desktop app is for Windows. The installer is per user, x64.
- Automatic pairing needs the clocks on both devices to agree. Leave automatic date and time on.
- The current prerelease download is version 0.3.0-alpha.8. The relay path, the MCP latest crash read, the desktop Debug page and stage 6 performance monitoring were proven on a real phone and PC over the phone hotspot, including heap and CPU charts, a main thread freeze record and a network failure record. The MCP performance tools were also proven on an agent: heap 21.1 MB, CPU 7.8 percent with average 49.7 percent, a freeze stack naming freezeMainThreadForTest at MainActivity.kt line 254, and one network failure. Stage 7 agent loop tools were proven live on an agent in part: get_debug_snapshot returned in full with marker 54, list_recent_debug_events returned newest first with FRAME and LIFECYCLE at the top, wait_for_debug_event after marker 54 for CRASH returned found false with the no event in window note, and launch_app launched Test Lab with marker 54 then wait found a LIFECYCLE event at sequence 55 in 168 ms with newest sequence 63. This ships before a few checks are finished. Still open: install_and_launch, crash relaunch collecting the recovered crash with no human relaunch, duplicate send safety, revoke and approve again, companion restart persistence, and a hotspot packet capture. They are stated here plainly rather than claimed as done. A crash reaches the companion on the next app launch, not at the moment of the crash, and only after you approve the tested app in the companion. Clearing stored debug events stays on the phone. Performance sampling runs only while the tested app is in the foreground, CPU percent is a trend signal, and network capture only sees calls routed through the interceptor or the manual API. Alpha 6 adds the Gradle automation above. Local proof done: the minimal sample resolved the exact coordinate from a local Maven repo, its debug APK contains the SDK and its release APK is clean, and the release check passed on release and failed on debug as designed. The minimal sample crash was proven on desktop after that. Still open: the public JitPack coordinate for alpha 6 is unproven until a clean outside build resolves it from JitPack only and a crash from that build reaches the agent. Alpha 7 removes accessibility fully, MCP tools are down to 22 with the input tools gone, and it ships before phone proof: install over alpha 6 with the Play Protect check, screen mirror, install, launch and debug still working, and the input tools absent on the agent, are still open. Alpha 8 adds stage 9 Godot, stage 10 Flutter, stage 11 React Native and stage 12 Capacitor adapters, Unity removed, CI, Maven Central preparation with no credentials or publish, docs and an agent test plan runner. Local tests: Flutter analyze clean and test 10 of 10, React Native test 16 of 16, Capacitor test 16 of 16, Godot unit test 5 of 5, Godot 4.4.1 debug export contains the plugin and SDK and release export is clean. It ships before phone proof. Adapter phone proof, clean JitPack resolve, Maven Central publish, CI run on GitHub, Play Protect install, install_and_launch, crash relaunch, duplicate, revoke, restart and packet capture remain open. No paid signing certificate and no full traffic encryption are planned, debug channel encryption only.
- The companion APK is debug signed, and Google Play Protect may hard block sideloading it. Android Studio or ADB install is the reliable route for now.
- The Windows EXE is not code signed yet, so Windows may warn about an unknown publisher.

## Project structure

```text
android-companion/   Android app, server plus screen capture plus APK install, plus debug SDK and Test Lab sample
desktop/             Windows desktop UI and server, web UI plus local bridge
mcp-server/          MCP server for agent and tool control
docs/                Manual verification notes
scripts/             Smoke tests and the release APK SDK check
examples/            Minimal native app and Godot sample
adapters/            Godot, Flutter, React Native and Capacitor adapters
```

## License

[MIT](LICENSE)
