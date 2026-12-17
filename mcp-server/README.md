# DroidBridge MCP Server

Local MCP server (stdio) that exposes DroidBridge tools over the phone-hotspot connection.

## Automatic pairing

1. Start the MCP server and open **Set up automatic pairing** on the Android companion.
2. Call `start_auto_pair`. Compare the six digits with the phone. Tap **Approve** only if they match. Keep the same MCP server running during setup.
3. Call `connection_status` to verify the session. Wait for `pending` to clear. Both `automatic` and `paired` should be true.

MCP and the desktop need separate approvals. They share a rotating code on the phone. If another client just used it, retry after 30 seconds. Authenticated tools verify the phone proof and renew expired sessions on demand. Manual `pair` replaces the saved automatic setup.

Keep `~/.droidbridge-mcp.json` private. It contains a session token and, after approval, the setup key. The setup key uses Windows current-user protection on Windows. Other systems store it in a user-only file. Use a trusted hotspot because session traffic runs over HTTP.

## Tools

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
        "DROIDBRIDGE_PORT": "8765"
      }
    }
  }
}
```

- Keep the laptop connected to the phone's hotspot.
- `DROIDBRIDGE_HOST` is optional (auto-discovery). Set it if you want a fixed address.
- Leave DROIDBRIDGE_TOKEN unset for automatic pairing. An explicit token overrides the saved setup.
