#!/usr/bin/env python3
"""Static checks for the Flutter adapter, for machines without Flutter.

Verifies the invariants that keep release builds clean and the Dart and
Kotlin sides in agreement. This is not a substitute for flutter test,
flutter analyze, a real build, or a phone run. It only catches drift
between the files in this package.

Run from anywhere: python3 tool/static_check.py
Exit code 0 means every check passed.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION = "0.3.0-alpha.8"
CHANNEL = "com.droidbridge.debug/flutter"
COORDINATE = (
    "com.github.royshubham305.usb-connect:droidbridge-debug:" + VERSION
)
METHODS = [
    "isAvailable",
    "log",
    "captureError",
    "setBuildLabel",
    "relayState",
    "sendNow",
    "setPerformanceEnabled",
    "recordNetwork",
    "triggerNativeCrash",
]

failures = []


def check(label, ok, detail=""):
    status = "ok  " if ok else "FAIL"
    print(f"{status} {label}" + (f" ({detail})" if detail and not ok else ""))
    if not ok:
        failures.append(label)


def read(rel):
    path = ROOT / rel
    if not path.exists():
        check(f"exists {rel}", False)
        return ""
    return path.read_text(encoding="utf-8")


pubspec = read("pubspec.yaml")
dart = read("lib/droidbridge_debug.dart")
kotlin = read(
    "android/src/main/kotlin/com/droidbridge/flutter/"
    "DroidBridgeDebugPlugin.kt"
)
gradle = read("android/build.gradle")
manifest = read("android/src/main/AndroidManifest.xml")
tests = read("test/droidbridge_debug_test.dart")
example = read("example/lib/main.dart")
readme = read("README.md")

check("pubspec name", "name: droidbridge_debug" in pubspec)
check("pubspec version", f"version: {VERSION}" in pubspec)
check(
    "pubspec android plugin class",
    "package: com.droidbridge.flutter" in pubspec
    and "pluginClass: DroidBridgeDebugPlugin" in pubspec,
)
check("pubspec declares no other platform",
      all(p not in pubspec for p in ("ios:", "macos:", "linux:", "windows:", "web:")))

check("channel name in Dart", CHANNEL in dart)
check("channel name in Kotlin", CHANNEL in kotlin)

for method in METHODS:
    check(f"Dart calls {method}", f"'{method}'" in dart)
    check(f"Kotlin handles {method}", f'"{method}"' in kotlin)

check(
    "Kotlin reaches captureMessage by reflection",
    '"captureMessage"' in kotlin,
)
check(
    "Kotlin has no SDK import",
    "import com.droidbridge.debug" not in kotlin,
)
check(
    "Kotlin SDK access is Class.forName only",
    "Class.forName" in kotlin
    and "com.droidbridge.debug.DroidBridge" in kotlin,
)
check(
    "Kotlin package keeps release scan clean",
    kotlin.startswith("package com.droidbridge.flutter"),
)
check(
    "Kotlin reflection arrays carry explicit types",
    "arrayOf(" not in kotlin and "emptyArray()" not in kotlin,
    "Kotlin arrays are invariant, bare arrayOf would not compile "
    "against Array<Any?> parameters",
)
check(
    "crash only fires when SDK present",
    "triggerNativeCrash" in kotlin and "isAvailable()" in kotlin,
)

check("gradle coordinate present", COORDINATE in gradle)
check(
    "gradle SDK scope is compileOnly only",
    f'compileOnly("{COORDINATE}")' in gradle
    and not re.search(
        r"(implementation|api|runtimeOnly)\(\s*\"" + re.escape(COORDINATE),
        gradle,
    ),
)
check("gradle namespace", 'namespace = "com.droidbridge.flutter"' in gradle)
check("manifest has no permissions", "uses-permission" not in manifest)
check("manifest has no components",
      all(tag not in manifest for tag in ("<activity", "<service", "<provider", "<receiver")))

for api in (
    "installErrorHandlers",
    "FlutterError.onError",
    "PlatformDispatcher.instance.onError",
    "captureError",
    "recordNetwork",
    "triggerNativeCrash",
    "relayState",
    "setPerformanceEnabled",
    "setBuildLabel",
    "sendNow",
):
    check(f"Dart API mentions {api}", api in dart)

check(
    "Dart guards non Android platforms",
    "TargetPlatform.android" in dart and "kIsWeb" in dart,
)
check(
    "Dart swallows platform errors",
    "MissingPluginException" in dart and "PlatformException" in dart,
)
check("tests use flutter_test", "package:flutter_test/flutter_test.dart" in tests)
check("tests cover error handler chaining",
      "chain to the previous handlers" in tests)
check("example installs error handlers",
      "installErrorHandlers" in example)
check("README documents debugImplementation",
      f'debugImplementation("{COORDINATE}")' in readme)
check("README documents approval step", "approve" in readme.lower())
check("README documents never secrets", "Never send secrets" in readme)
check("README states unproven status", "Unproven" in readme)

# Crude balance check, catches a truncated file. Strings and comments
# can hold braces, so this is a smoke signal only.
for label, text in (("Dart", dart), ("Kotlin", kotlin), ("tests", tests),
                    ("example", example)):
    check(
        f"{label} braces roughly balanced",
        abs(text.count("{") - text.count("}")) <= 2,
        f"open={text.count('{')} close={text.count('}')}",
    )

if failures:
    print(f"\n{len(failures)} check(s) failed")
    sys.exit(1)
print("\nAll static checks passed. Flutter test, analyze, build and "
      "phone proof still outstanding.")
