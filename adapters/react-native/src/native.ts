/**
 * Resolve the Android native module, if it is there.
 *
 * The require is lazy and guarded so importing this package never
 * fails outside React Native (tests, web, iOS without the module)
 * and never fails in a release build, where the native module is
 * registered but the debug SDK behind it is absent on purpose.
 */
import type { DroidBridgeNativeModule, ErrorUtilsLike } from "./core.ts";

declare const require: ((id: string) => unknown) | undefined;

let cached: DroidBridgeNativeModule | null | undefined;

function looksLikeModule(value: unknown): value is DroidBridgeNativeModule {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as Record<string, unknown>).log === "function" &&
    typeof (value as Record<string, unknown>).captureMessage === "function"
  );
}

export function resolveNativeModule(): DroidBridgeNativeModule | null {
  if (cached !== undefined) return cached;
  cached = null;
  try {
    if (typeof require !== "function") return cached;
    const reactNative = require("react-native") as Record<string, unknown>;
    const nativeModules = reactNative?.NativeModules as
      | Record<string, unknown>
      | undefined;
    if (looksLikeModule(nativeModules?.DroidBridge)) {
      cached = nativeModules.DroidBridge;
      return cached;
    }
    // New architecture hosts expose legacy modules through the
    // interop layer, but ask the TurboModule registry too so the
    // adapter still finds the module if NativeModules is empty.
    const registry = reactNative?.TurboModuleRegistry as
      | { get?: (name: string) => unknown }
      | undefined;
    if (registry && typeof registry.get === "function") {
      const fromRegistry = registry.get("DroidBridge");
      if (looksLikeModule(fromRegistry)) cached = fromRegistry;
    }
  } catch {
    cached = null;
  }
  return cached;
}

export function resolveErrorUtils(): ErrorUtilsLike | null {
  try {
    const candidate = (globalThis as Record<string, unknown>).ErrorUtils;
    if (
      candidate !== null &&
      typeof candidate === "object" &&
      typeof (candidate as Record<string, unknown>).getGlobalHandler ===
        "function" &&
      typeof (candidate as Record<string, unknown>).setGlobalHandler ===
        "function"
    ) {
      return candidate as ErrorUtilsLike;
    }
  } catch {
    // Fall through to null, the API stays a safe no-op.
  }
  return null;
}
