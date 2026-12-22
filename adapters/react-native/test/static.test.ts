import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Static checks on the Android side, which cannot be compiled in
// this repo without a React Native host app. They pin the safety
// properties the design depends on.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative: string): string =>
  readFileSync(join(root, relative), "utf8");

const kotlinDir =
  "android/src/main/java/com/droidbridge/reactnative";

test("version is 0.3.0-alpha.8 everywhere it is pinned", () => {
  const pkg = JSON.parse(read("package.json")) as { version: string };
  assert.equal(pkg.version, "0.3.0-alpha.8");
  assert.ok(read("android/build.gradle").includes('"0.3.0-alpha.8"'));
  assert.ok(
    read("android/build.gradle").includes(
      "droidbridge-debug:0.3.0-alpha.8",
    ),
  );
  assert.ok(
    read(kotlinDir + "/DroidBridgeModule.kt").includes(
      '"0.3.0-alpha.8"',
    ),
  );
  assert.ok(read("README.md").includes("0.3.0-alpha.8"));
});

test("android dependencies are compileOnly", () => {
  const gradle = read("android/build.gradle");
  assert.ok(gradle.includes('compileOnly "com.facebook.react:react-android:'));
  assert.ok(
    gradle.includes(
      'compileOnly "com.github.royshubham305.usb-connect:droidbridge-debug:',
    ),
  );
  assert.ok(!/^\s*implementation\s/m.test(gradle));
  assert.ok(!/^\s*api\s/m.test(gradle));
});

test("kotlin never references SDK classes directly", () => {
  for (const file of [
    "DroidBridgeModule.kt",
    "DroidBridgePackage.kt",
    "DroidBridgeReflection.kt",
  ]) {
    const source = read(kotlinDir + "/" + file);
    assert.ok(
      !source.includes("import com.droidbridge.debug"),
      file + " must not import the SDK",
    );
    // The slash form is what the release APK check searches for in
    // dex files. It must not appear in adapter code or comments
    // that could land in the dex, only the dotted string name.
    assert.ok(
      !source.includes("com/droidbridge/debug"),
      file + " must not contain the SDK slash form",
    );
    assert.ok(
      !source.includes("DebugInitProvider"),
      file + " must not name the SDK init provider",
    );
  }
  const reflection = read(kotlinDir + "/DroidBridgeReflection.kt");
  assert.ok(reflection.includes('Class.forName(SDK_CLASS_NAME)'));
  assert.ok(reflection.includes('"com.droidbridge.debug.DroidBridge"'));
  assert.ok(reflection.includes('"captureMessage"'));
});

test("legacy module shape, no codegen", () => {
  const module = read(kotlinDir + "/DroidBridgeModule.kt");
  assert.ok(module.includes("ReactContextBaseJavaModule"));
  assert.ok(module.includes('const val NAME = "DroidBridge"'));
  for (const method of [
    "log",
    "captureMessage",
    "setBuildLabel",
    "relayState",
    "sendNow",
    "setPerformanceEnabled",
    "recordNetwork",
    "triggerNativeCrash",
  ]) {
    assert.ok(module.includes("fun " + method + "("), method);
  }
  const pkg = JSON.parse(read("package.json")) as Record<string, unknown>;
  assert.equal(pkg.codegenConfig, undefined);
  const config = read("react-native.config.js");
  assert.ok(config.includes("DroidBridgePackage"));
  assert.ok(config.includes('sourceDir: "./android"'));
});

test("expected files exist", () => {
  for (const file of [
    "src/index.ts",
    "src/core.ts",
    "src/native.ts",
    "android/build.gradle",
    "android/src/main/AndroidManifest.xml",
    "react-native.config.js",
    "tsconfig.json",
    "example/App.tsx",
    "example/README.md",
    "README.md",
  ]) {
    assert.ok(existsSync(join(root, file)), file);
  }
});
