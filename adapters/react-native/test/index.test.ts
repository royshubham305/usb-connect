import assert from "node:assert/strict";
import { test } from "node:test";

// react-native is not installed in this repo, so importing the
// package entry point must still succeed and give the safe no-op
// API. This is the same shape an iOS or web bundle sees.
import DroidBridge, {
  captureError,
  installErrorHandler,
  isAvailable,
  isSdkPresent,
  log,
  recordNetwork,
  relayState,
  sendNow,
  setBuildLabel,
  setPerformanceEnabled,
  triggerNativeCrash,
} from "../src/index.ts";

test("package entry point is a safe no-op without react-native", async () => {
  assert.equal(isAvailable(), false);
  assert.equal(isSdkPresent(), false);
  log("INFO", "Tag", "hello");
  captureError(new Error("boom"));
  setBuildLabel("build 1");
  sendNow();
  setPerformanceEnabled(true);
  recordNetwork({ method: "GET", url: "https://example.com", durationMs: 5 });
  triggerNativeCrash();
  const uninstall = installErrorHandler();
  uninstall();
  assert.deepEqual(await relayState(), {
    state: "unavailable",
    deliveredCount: 0,
    waitingCount: 0,
    available: false,
  });
  assert.equal(DroidBridge.isAvailable(), false);
});
