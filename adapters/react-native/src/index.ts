/**
 * DroidBridge for React Native (Android).
 *
 * Debug builds only in effect: the native module talks to the
 * DroidBridge debug SDK by reflection, and the host app adds that
 * SDK with debugImplementation, so release builds contain no SDK
 * code and every call here becomes a safe no-op. On iOS and
 * anywhere the native module is missing the calls are no-ops too.
 */
import { createDroidBridge } from "./core.ts";
import { resolveErrorUtils, resolveNativeModule } from "./native.ts";

export type {
  DroidBridgeApi,
  DroidBridgeNativeModule,
  ErrorUtilsLike,
  GlobalErrorHandler,
  InstallErrorHandlerOptions,
  LogLevel,
  NetworkRecord,
  RelayState,
} from "./core.ts";
export { createDroidBridge, errorParts } from "./core.ts";

const droidBridge = createDroidBridge(
  resolveNativeModule(),
  resolveErrorUtils,
);

export const isAvailable = droidBridge.isAvailable;
export const isSdkPresent = droidBridge.isSdkPresent;
export const log = droidBridge.log;
export const captureError = droidBridge.captureError;
export const installErrorHandler = droidBridge.installErrorHandler;
export const setBuildLabel = droidBridge.setBuildLabel;
export const relayState = droidBridge.relayState;
export const sendNow = droidBridge.sendNow;
export const setPerformanceEnabled = droidBridge.setPerformanceEnabled;
export const recordNetwork = droidBridge.recordNetwork;
export const triggerNativeCrash = droidBridge.triggerNativeCrash;

export default droidBridge;
