import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDroidBridge,
  type DroidBridgeNativeModule,
  type ErrorUtilsLike,
  type GlobalErrorHandler,
} from "../src/core.ts";

interface Call {
  method: string;
  args: unknown[];
}

function mockNative(
  overrides: Partial<DroidBridgeNativeModule> = {},
): { native: DroidBridgeNativeModule; calls: Call[] } {
  const calls: Call[] = [];
  const record =
    (method: string) =>
    (...args: unknown[]): void => {
      calls.push({ method, args });
    };
  const native: DroidBridgeNativeModule = {
    log: record("log"),
    captureMessage: record("captureMessage"),
    setBuildLabel: record("setBuildLabel"),
    relayState: async () => {
      calls.push({ method: "relayState", args: [] });
      return {
        state: "connected",
        deliveredCount: 3,
        waitingCount: 1,
        available: true,
      };
    },
    sendNow: record("sendNow"),
    setPerformanceEnabled: record("setPerformanceEnabled"),
    recordNetwork: record("recordNetwork"),
    triggerNativeCrash: record("triggerNativeCrash"),
    getConstants: () => ({ sdkPresent: true, adapterVersion: "0.3.0-alpha.8" }),
    ...overrides,
  };
  return { native, calls };
}

function mockErrorUtils(initial?: GlobalErrorHandler): {
  errorUtils: ErrorUtilsLike;
  current: () => GlobalErrorHandler | undefined;
} {
  let handler = initial;
  return {
    errorUtils: {
      getGlobalHandler: () => handler,
      setGlobalHandler: (next) => {
        handler = next;
      },
    },
    current: () => handler,
  };
}

test("absent native module is a safe no-op everywhere", async () => {
  const api = createDroidBridge(null);
  assert.equal(api.isAvailable(), false);
  assert.equal(api.isSdkPresent(), false);
  api.log("INFO", "Tag", "hello");
  api.captureError(new Error("boom"));
  api.setBuildLabel("build 1");
  api.sendNow();
  api.setPerformanceEnabled(true);
  api.recordNetwork({ method: "GET", url: "https://example.com", durationMs: 5 });
  api.triggerNativeCrash();
  const uninstall = api.installErrorHandler();
  uninstall();
  assert.deepEqual(await api.relayState(), {
    state: "unavailable",
    deliveredCount: 0,
    waitingCount: 0,
    available: false,
  });
});

test("log normalises level and tag", () => {
  const { native, calls } = mockNative();
  const api = createDroidBridge(native);
  api.log("warn", "Home", "slow render");
  api.log("nonsense", "", "fallback");
  assert.deepEqual(calls, [
    { method: "log", args: ["WARN", "Home", "slow render"] },
    { method: "log", args: ["INFO", "ReactNative", "fallback"] },
  ]);
});

test("captureError sends message, stack and source", () => {
  const { native, calls } = mockNative();
  const api = createDroidBridge(native);
  const error = new Error("cart failed");
  api.captureError(error);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "captureMessage");
  assert.equal(calls[0].args[0], "cart failed");
  assert.ok(String(calls[0].args[1]).includes("cart failed"));
  assert.equal(calls[0].args[2], "react-native");

  api.captureError("plain string failure", "override label");
  assert.deepEqual(calls[1].args, [
    "override label",
    "",
    "react-native",
  ]);

  api.captureError(undefined);
  assert.equal(calls[2].args[0], "Unknown error");
});

test("installErrorHandler chains to the previous handler", () => {
  const { native, calls } = mockNative();
  const seen: unknown[] = [];
  const previous: GlobalErrorHandler = (error, isFatal) => {
    seen.push([error, isFatal]);
  };
  const { errorUtils, current } = mockErrorUtils(previous);
  const api = createDroidBridge(native, () => errorUtils);

  const uninstall = api.installErrorHandler();
  const installed = current();
  assert.ok(installed && installed !== previous);
  if (!installed) throw new Error("handler was not installed");

  const error = new Error("render exploded");
  installed(error, true);
  // Captured first, with the fatal marker, then chained unchanged.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0], "render exploded (fatal)");
  assert.deepEqual(seen, [[error, true]]);

  // Installing again must not wrap our own handler.
  const uninstallAgain = api.installErrorHandler();
  assert.equal(current(), installed);
  installed(new Error("second"), false);
  assert.equal(calls.length, 2);
  assert.equal(seen.length, 2);

  uninstallAgain();
  assert.equal(current(), previous);
  uninstall();
  assert.equal(current(), previous);
});

test("installErrorHandler is a no-op without ErrorUtils", () => {
  const { native } = mockNative();
  const api = createDroidBridge(native, () => null);
  const uninstall = api.installErrorHandler();
  uninstall();
});

test("uninstall leaves a newer host handler in place", () => {
  const { native } = mockNative();
  const { errorUtils, current } = mockErrorUtils(() => {});
  const api = createDroidBridge(native, () => errorUtils);
  const uninstall = api.installErrorHandler();
  const hostHandler: GlobalErrorHandler = () => {};
  errorUtils.setGlobalHandler(hostHandler);
  uninstall();
  assert.equal(current(), hostHandler);
});

test("relayState passes through and never rejects", async () => {
  const { native } = mockNative();
  const api = createDroidBridge(native);
  assert.deepEqual(await api.relayState(), {
    state: "connected",
    deliveredCount: 3,
    waitingCount: 1,
    available: true,
  });

  const broken = createDroidBridge(
    mockNative({
      relayState: async () => {
        throw new Error("bridge down");
      },
    }).native,
  );
  assert.deepEqual(await broken.relayState(), {
    state: "unavailable",
    deliveredCount: 0,
    waitingCount: 0,
    available: false,
  });

  const partial = createDroidBridge(
    mockNative({
      relayState: async () => ({ state: "waiting_for_approval" }),
    }).native,
  );
  assert.deepEqual(await partial.relayState(), {
    state: "waiting_for_approval",
    deliveredCount: 0,
    waitingCount: 0,
    available: false,
  });
});

test("recordNetwork maps absent values to the bridge contract", () => {
  const { native, calls } = mockNative();
  const api = createDroidBridge(native);
  api.recordNetwork({
    method: "post",
    url: "https://api.example.com/orders?token=secret",
    statusCode: 201,
    durationMs: 123.9,
    requestBytes: 512,
  });
  api.recordNetwork({
    method: "",
    url: "https://api.example.com/down",
    durationMs: -5,
    failureType: "timeout",
  });
  assert.deepEqual(calls, [
    {
      method: "recordNetwork",
      args: ["POST", "https://api.example.com/orders?token=secret", 201, 123, 512, -1, ""],
    },
    {
      method: "recordNetwork",
      args: ["GET", "https://api.example.com/down", -1, 0, -1, -1, "timeout"],
    },
  ]);
});

test("simple forwards reach the native module", () => {
  const { native, calls } = mockNative();
  const api = createDroidBridge(native);
  assert.equal(api.isAvailable(), true);
  assert.equal(api.isSdkPresent(), true);
  api.setBuildLabel("test build 42");
  api.sendNow();
  api.setPerformanceEnabled(false);
  api.triggerNativeCrash();
  api.triggerNativeCrash("custom crash");
  assert.deepEqual(calls, [
    { method: "setBuildLabel", args: ["test build 42"] },
    { method: "sendNow", args: [] },
    { method: "setPerformanceEnabled", args: [false] },
    {
      method: "triggerNativeCrash",
      args: ["DroidBridge test crash from React Native"],
    },
    { method: "triggerNativeCrash", args: ["custom crash"] },
  ]);
});

test("a throwing native module never throws into the host", async () => {
  const explode = (): never => {
    throw new Error("native exploded");
  };
  const api = createDroidBridge({
    log: explode,
    captureMessage: explode,
    setBuildLabel: explode,
    relayState: async () => {
      throw new Error("native exploded");
    },
    sendNow: explode,
    setPerformanceEnabled: explode,
    recordNetwork: explode,
    triggerNativeCrash: explode,
    getConstants: explode,
  });
  api.log("ERROR", "Tag", "hello");
  api.captureError(new Error("boom"));
  api.setBuildLabel("x");
  api.sendNow();
  api.setPerformanceEnabled(true);
  api.recordNetwork({ method: "GET", url: "https://example.com", durationMs: 1 });
  api.triggerNativeCrash();
  assert.equal(api.isSdkPresent(), false);
  assert.equal((await api.relayState()).state, "unavailable");
});
