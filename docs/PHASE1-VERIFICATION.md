# Phase 1 Verification - Hotspot connection & pairing

Goal: prove real communication between the Windows laptop and the Android phone **while the phone provides the hotspot**. No USB, no wireless ADB, no separate Wi-Fi router, no cloud.

## What Phase 1 delivers

- Android companion (Kotlin, Ktor, foreground service) listening on `0.0.0.0:8765`.
- Endpoints: `GET /status` (public health), `POST /pair/confirm` (code -> token), `GET /device/info` (Bearer token).
- Windows desktop (Electron + React) that auto-detects the phone's hotspot gateway, pairs, and shows live device info.

## Prerequisites

- Android phone with the companion app installed (built from `android-companion/`).
- Windows laptop with Node.js 20+ installed.
- The phone's hotspot is ON. The laptop is connected to that hotspot.

## Step 1 - Build & install the Android companion

1. Open `android-companion/` in Android Studio (Giraffe+ / Koala+).
2. Let Gradle sync (needs internet once to fetch dependencies; the runtime connection itself does NOT need internet).
3. Build > Build APK(s), or Run on the phone.
4. On the phone: open **DroidBridge Companion**. Allow Notifications (Android 13+). The server starts automatically as a foreground service.
5. Confirm the app shows:
   - `Server: RUNNING (port 8765)`
   - an address like `http://192.168.43.1:8765` (your actual IP may differ)
   - a 6-digit pairing code

## Step 2 - Connect the laptop to the phone hotspot

- On the laptop Wi-Fi settings, join the phone's hotspot network.
- (Optional sanity check on Windows) confirm the gateway:
  ```powershell
  Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object NextHop, InterfaceAlias
  ```
  The `NextHop` is the phone's hotspot gateway (often `192.168.43.1`).

## Step 3 - Run the desktop app

```powershell
cd "D:\usb connect\desktop-app"
npm install
npm run dev
```

- This starts the local DroidBridge desktop (API + web UI). No Electron required.
- Open the URL shown in the terminal (default `http://localhost:5173`).
- The app will auto-discover the gateway and probe `GET /status`.
- If discovery fails, enter the IP shown on the phone manually and click **Probe**.

## Step 4 - Pair

1. Read the 6-digit pairing code on the phone.
2. Enter it in the desktop app and click **Pair**.
3. The desktop should show `Paired` and display authenticated **Device info** (model, Android version, ABI, battery, free storage, device IPs).

## Step 5 - Verify over real HTTP (smoke test)

From the laptop (while connected to the hotspot), replace the IP with your gateway:

```powershell
Invoke-RestMethod http://192.168.43.1:8765/status
```

Expected: JSON with `ok: true` and your device name.

Pair via curl (replace CODE):

```powershell
$pair = Invoke-RestMethod -Method Post -Uri http://192.168.43.1:8765/pair/confirm -ContentType 'application/json' -Body '{"code":"123456","clientName":"smoke-test"}'
$pair
Invoke-RestMethod -Uri http://192.168.43.1:8765/device/info -Headers @{ Authorization = "Bearer $($pair.token)" }
```

This confirms end-to-end communication over the hotspot with no ADB/USB/router.

## Troubleshooting

- **Desktop can't find the phone**: confirm laptop is on the phone hotspot (not another Wi-Fi). Confirm the companion shows RUNNING. Try the manual IP from the phone screen.
- **Probe works but pairing fails**: code expires after 5 minutes and is one-time; regenerate on the phone and retry.
- **Laptop can reach gateway but not port 8765**: some OEMs isolate hotspot clients; toggle hotspot off/on. Ensure no VPN on the laptop is hijacking routes. Windows firewall usually allows outbound requests, but restrictive setups may need attention.
- **Server stops when screen off**: the foreground service + persistent notification should keep it alive; if an aggressive OEM kills it, disable battery optimization for DroidBridge Companion.
- **No notification on Android 13+**: grant POST_NOTIFICATIONS; the server still runs without it.

## What is NOT in Phase 1 (by design)

- APK upload/install (Phase 2) — endpoint/tool stubs exist but the Android install flow is implemented in Phase 2.
- Screen mirroring (Phase 3, MediaProjection, needs user consent).
- Remote input (Phase 4, AccessibilityService, needs manual enable).
- Full MCP tool wiring beyond list/get_info (Phase 5).
- In-app debug SDK (Phase 6). Unrooted Android cannot expose other apps' logs without an integrated SDK.

## Security note (Phase 1)

- Pairing uses a short-lived 6-digit code displayed on-device and issues a random bearer token (valid 12h). All device-detail access requires the token.
- Traffic is plain HTTP on the local hotspot LAN (no internet). Treat the hotspot password as the network boundary; TLS hardening is a follow-up.
