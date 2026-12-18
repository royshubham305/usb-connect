#!/usr/bin/env bash
# Setup check for apps using the DroidBridge debug SDK.
#
# Usage: scripts/check-release-apk.sh path/to/app-release.apk
#
# Exits 0 when the APK contains no DroidBridge debug SDK classes.
# Exits 1 when SDK markers are found, which means the SDK leaked into
# a build that should not have it, usually because it was added with
# implementation instead of debugImplementation.
# Exits 2 on usage or file errors.
#
# Needs only unzip and grep. The same check exists as a Gradle task
# in examples/minimal-app, verifyReleaseHasNoDebugSdk.
set -u

apk="${1:-}"
if [ -z "$apk" ]; then
  echo "Usage: $0 path/to/app-release.apk" >&2
  exit 2
fi
if [ ! -f "$apk" ]; then
  echo "APK not found: $apk" >&2
  exit 2
fi
if ! command -v unzip >/dev/null 2>&1; then
  echo "unzip is required for this check" >&2
  exit 2
fi

# Read every dex entry and search for SDK class markers. Binary safe
# grep, no extraction to disk.
if unzip -p "$apk" '*.dex' 2>/dev/null | grep -a -q -e 'com/droidbridge/debug' -e 'DebugInitProvider'; then
  echo "FAIL: DroidBridge debug SDK found inside $apk" >&2
  echo "Keep the SDK on debugImplementation only, never implementation." >&2
  exit 1
fi

echo "OK: no DroidBridge debug SDK inside $apk"
exit 0
