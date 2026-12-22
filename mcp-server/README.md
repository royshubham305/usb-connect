# DroidBridge MCP Server

Local MCP server (stdio) that exposes DroidBridge tools over the phone-hotspot connection.

## Automatic pairing

1. Start the MCP server and open **Set up automatic pairing** on the Android companion.
2. Call `start_auto_pair`. Compare the six digits with the phone. Tap **Approve** only if they match. Keep the same MCP server running during setup.
3. Call `connection_status` to verify the session. Wait for `pending` to clear. Both `automatic` and `paired` should be true.

MCP and the desktop need separate approvals. They share a rotating code on the phone. If another client just used it, retry after 30 seconds. Authenticated tools verify the phone proof and renew expired sessions on demand. Manual `pair` replaces the saved automatic setup.

Keep `~/.droidbridge-mcp.json` private. It contains a session token and, after approval, the setup key. The setup key uses Windows current-user protection on Windows. Other systems store it in a user-only file. Use a trusted hotspot because session traffic runs over HTTP.

## Tools

23 tools in total in local alpha 8 source.

Pairing and device: `pair`, `start_auto_pair`, `connection_status`, `list_devices`, `get_device_info`.

Install and screen: `upload_apk`, `install_apk`, `launch_app`, `install_and_launch`, `get_screen_status`, `restart_screen_capture`, `get_screenshot`.

There are no tap, swipe, key or text input tools. Accessibility was removed fully in alpha 7, so the loop is install, launch, wait and read, plus screen mirror and screenshots. Drive the app by hand on the phone when a flow needs touches.

Debug reads over the encrypted channel, automatic pairing required: `get_debug_status`, `get_latest_crash`, `list_debug_events`, `get_debug_event`, `get_latest_freeze`, `get_perf_summary`, `list_network_failures`, `wait_for_debug_event`, `get_debug_snapshot`, `list_recent_debug_events`.

## Agent loop

Record the marker before the test, then wait only for events after it, so an old crash never counts as a new failure. The marker is `newestReceiveSequence`. `launch_app` and `install_and_launch` return it at launch. `get_debug_snapshot`, `list_recent_debug_events` and `get_debug_status` return the current one. Every wait and snapshot reply carries it too.

Copy paste prompt for an agent:

```text
Install this APK, launch the app, wait for HELLO after the launch marker, I will tap through the main screen on the phone, wait up to 60 seconds for CRASH or FREEZE, then call get_debug_snapshot and show me the stack trace. After I approve the fix, reinstall, relaunch, and wait again. Report no crash in window only if HELLO arrived and no crash followed.
```

No crash in window is evidence, not proof a bug is fixed for good. A crash saved by the SDK is delivered on next launch, so after a crash, relaunch with `launch_app` and wait for CRASH after the new marker to collect it.

Which debug tool to pick:

| Need | Tool |
| --- | --- |
| Latest evidence, newest first | `list_recent_debug_events` |
| Full history, oldest first, paged | `list_debug_events` |
| Wait for the next event after a marker | `wait_for_debug_event` |
| Whole picture first, one call | `get_debug_snapshot` |
| Full stack trace of the newest crash | `get_latest_crash` |
| Full stack trace of the newest freeze | `get_latest_freeze` |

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

## Agent test plans

`run_debug_test_plan` runs ordered launch, wait, assert no event, snapshot and count assertion steps, stops at the first failure, and returns a report. Example plan: `docs/examples/agent-test-plan.json` in the repo root. No event in a window is evidence for that window only.
