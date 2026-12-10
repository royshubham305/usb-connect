# DroidBridge MCP Server

Local MCP server (stdio) that exposes DroidBridge tools over the phone-hotspot connection.

## Tools (Phase 1/2 surface)

- `list_devices` - discover the companion on the hotspot network (no auth).
- `get_device_info` - authenticated device details.
- `upload_apk` - upload an APK to the companion (Phase 2 endpoint on the Android app).
- `install_apk` - trigger install of an uploaded APK (Phase 2 endpoint on the Android app).

`list_devices` and `get_device_info` work with the Phase 1 companion. `upload_apk` / `install_apk` require the companion to be updated to Phase 2.

## Build

```bash
cd mcp-server
npm install
npm run build
```

## Run (manual)

```bash
set DROIDBRIDGE_HOST=192.168.43.1
set DROIDBRIDGE_PORT=8765
set DROIDBRIDGE_TOKEN=<token from desktop app pairing>
node dist/index.js
```

If `DROIDBRIDGE_HOST` is omitted the server auto-discovers the phone by probing the default gateway (works when the laptop is connected to the phone's hotspot).

## Qoder / OpenCode MCP config

Add a stdio MCP server pointing at the built entry. Example (adjust the absolute path):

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

- Keep the laptop connected to the phone's hotspot.
- `DROIDBRIDGE_HOST` is optional (auto-discovery). Set it if you want a fixed address.
- `DROIDBRIDGE_TOKEN` is the token issued by the companion after pairing (shown/managed by the desktop app; see Phase 1 pairing flow).
