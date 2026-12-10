# DroidBridge MCP

**Test and debug Android apps over your phone's own hotspot — no USB, no wireless ADB, no separate Wi-Fi router, no cloud.**

Your Android phone provides the hotspot and runs the companion app. Your Windows laptop connects to that hotspot, discovers the phone's gateway, and talks to the companion over plain HTTP on the local network.

> Status: **Phase 1 implemented** (hotspot connection + secure pairing + device status). Phase 2+ are scaffolded/planned.

## What works now (Phase 1)

- Android companion app (Kotlin + Gradle, Ktor embedded server, foreground service) on port `8765`.
- Secure pairing: 6-digit code shown on the phone -> bearer token for authenticated requests.
- Endpoints: `GET /status`, `POST /pair/confirm`, `GET /device/info`.
- Windows desktop app (Node + React + TypeScript, local web UI; no Electron): auto-detects the phone's hotspot gateway, pairs, shows live device info, auto-reconnect/poll.
- MCP server (TypeScript, official `@modelcontextprotocol/sdk`): `list_devices`, `get_device_info` (real), plus `upload_apk`/`install_apk` tool definitions ready for Phase 2.

## Repo layout

```text
DroidBridge/
├── android-companion/      # Kotlin/Gradle Android app (Ktor server + foreground service)
├── desktop-app/            # Electron + React + TypeScript dashboard
├── mcp-server/             # MCP (stdio) server exposing DroidBridge tools
├── android-debug-sdk/      # (Phase 6) in-app debug SDK for target apps
├── godot-debug-plugin/     # (Phase 6) Godot addon
└── docs/
    └── PHASE1-VERIFICATION.md
```

## Quick start (Phase 1)

1. **Phone:** build & install `android-companion/` from Android Studio, open it, allow notifications. Confirm server is RUNNING and note the pairing code.
2. **Laptop:** connect Wi-Fi to the phone's hotspot.
3. **Desktop:**
   ```powershell
   cd desktop-app
   npm install
   npm run dev
   ```
   Then open the URL shown (default `http://localhost:5173`).
4. Click **Auto-detect phone**, enter the 6-digit code, **Pair**. You should see live device info.

Full verification steps (including curl smoke test): see [`docs/PHASE1-VERIFICATION.md`](docs/PHASE1-VERIFICATION.md).

## Run desktop as a local app (built)

```powershell
cd desktop-app
npm install
npm run build
npm run start
```

Then open `http://localhost:8787`.

## MCP server

```powershell
cd mcp-server
npm install
npm run build
```

Example MCP config (Qoder / OpenCode, stdio):

```json
{
  "mcpServers": {
    "droidbridge": {
      "command": "node",
      "args": ["D:/usb connect/mcp-server/dist/index.js"],
      "env": {
        "DROIDBRIDGE_PORT": "8765",
        "DROIDBRIDGE_TOKEN": "<pairing-token>"
      }
    }
  }
}
```

`DROIDBRIDGE_HOST` is optional; the server auto-discovers the hotspot gateway.

## Roadmap

- [x] **Phase 1** — Hotspot connection, discovery, secure pairing, device status
- [ ] **Phase 2** — APK upload (SHA-256 verified) + install via `PackageInstaller`
- [ ] **Phase 3** — Live screen mirroring (MediaProjection; requires user consent)
- [ ] **Phase 4** — Remote tap/swipe/keyboard (AccessibilityService; user-enabled)
- [ ] **Phase 5** — Full MCP tool workflow for agent-driven build/test loops
- [ ] **Phase 6** — Android debug SDK + Godot plugin (in-app, for apps that integrate it)
- [ ] **Phase 7** — Automated AI testing

## Important limitations (honest)

- **No USB / no ADB / no root / no separate router / no cloud** — by design.
- **Install confirmation is still required** on an unrooted phone (Android `PackageInstaller` + "Install unknown apps" permission). This cannot be bypassed without root/system privileges.
- **Screen capture consent is required** (MediaProjection) per session.
- **Remote input requires** manually enabling the Accessibility service.
- **Debugging arbitrary third-party apps' logs is not possible** on unrooted stock Android without ADB/root. The Phase 6 SDK works for apps that integrate it (including your Godot game via the plugin).

## Security

- Pairing code is short-lived (5 min), one-time, and exchanged for a random bearer token.
- All mutating/sensitive endpoints require `Authorization: Bearer <token>`.
- Traffic is local to the hotspot LAN. Use a strong hotspot password. (TLS hardening is a planned follow-up.)

## License

MIT (add a LICENSE file as you prefer).
