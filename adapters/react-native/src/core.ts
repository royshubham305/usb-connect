/**
 * DroidBridge React Native adapter, JS side logic.
 *
 * Everything here is a safe no-op when the native module is missing
 * (iOS, web, tests, or a build where autolinking did not run) and
 * when the native module is present but the debug SDK is not (a
 * release build, where the SDK stays out by design). No function in
 * this file ever throws into host app code.
 */

export type LogLevel = "VERBOSE" | "DEBUG" | "INFO" | "WARN" | "ERROR";

export interface RelayState {
  /**
   * One of the SDK state words: companion_missing,
   * waiting_for_approval, connected, revoked, incompatible.
   * "unavailable" means the adapter could not reach the SDK at all,
   * for example in a release build or on iOS.
   */
  state: string;
  deliveredCount: number;
  waitingCount: number;
  /** True only when the debug SDK answered. */
  available: boolean;
}

export interface NetworkRecord {
  method: string;
  url: string;
  statusCode?: number | null;
  durationMs: number;
  requestBytes?: number | null;
  responseBytes?: number | null;
  failureType?: string | null;
}

export interface InstallErrorHandlerOptions {
  /** Source label stored with captured errors. Default "react-native". */
  source?: string;
}

/**
 * Shape of the Android native module registered as "DroidBridge".
 * Numbers that can be absent travel as -1 and absent text as "",
 * which keeps the legacy bridge call simple and unambiguous.
 */
export interface DroidBridgeNativeModule {
  log(level: string, tag: string, message: string): void;
  captureMessage(message: string, stackTrace: string, source: string): void;
  setBuildLabel(label: string): void;
  relayState(): Promise<Partial<RelayState> | null>;
  sendNow(): void;
  setPerformanceEnabled(enabled: boolean): void;
  recordNetwork(
    method: string,
    url: string,
    statusCode: number,
    durationMs: number,
    requestBytes: number,
    responseBytes: number,
    failureType: string,
  ): void;
  triggerNativeCrash(message: string): void;
  getConstants?(): { sdkPresent?: boolean; adapterVersion?: string };
}

export type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;

export interface ErrorUtilsLike {
  getGlobalHandler(): GlobalErrorHandler | undefined;
  setGlobalHandler(handler: GlobalErrorHandler): void;
}

export interface DroidBridgeApi {
  /** True when the Android native module is registered. */
  isAvailable(): boolean;
  /** True when the native module reports the debug SDK is present. */
  isSdkPresent(): boolean;
  log(level: LogLevel | string, tag: string, message: string): void;
  captureError(error: unknown, message?: string): void;
  /**
   * Chain into React Native ErrorUtils so uncaught JS errors are
   * captured, then handed to the previous handler unchanged (the
   * red box in development and the default fatal handling still run).
   * Calling it twice does not wrap twice. Returns an uninstall
   * function that restores the previous handler if ours is still
   * the installed one. Safe no-op when ErrorUtils is absent.
   */
  installErrorHandler(options?: InstallErrorHandlerOptions): () => void;
  setBuildLabel(label: string): void;
  relayState(): Promise<RelayState>;
  sendNow(): void;
  setPerformanceEnabled(enabled: boolean): void;
  /**
   * Record one network call the app made. Only method, host and path
   * are kept by the SDK, with query values stripped. Never pass
   * headers, bodies or tokens, there is no field for them.
   */
  recordNetwork(record: NetworkRecord): void;
  /**
   * Debug builds only. Throws a real native exception on the Android
   * main thread so the SDK crash handler records it, delivered on
   * the next launch. No-op when the SDK is absent, so it can never
   * crash a release build.
   */
  triggerNativeCrash(message?: string): void;
}

const LEVELS: ReadonlySet<string> = new Set([
  "VERBOSE",
  "DEBUG",
  "INFO",
  "WARN",
  "ERROR",
]);

const UNAVAILABLE: RelayState = {
  state: "unavailable",
  deliveredCount: 0,
  waitingCount: 0,
  available: false,
};

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return String(value);
  } catch {
    return "";
  }
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function optionalCount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : -1;
}

export function errorParts(
  error: unknown,
  messageOverride?: string,
): { message: string; stackTrace: string } {
  let message = "";
  let stackTrace = "";
  if (error instanceof Error) {
    message = error.message || error.name || "Error";
    stackTrace = typeof error.stack === "string" ? error.stack : "";
  } else if (error !== null && typeof error === "object") {
    const record = error as Record<string, unknown>;
    message = text(record.message) || text(error);
    stackTrace = text(record.stack);
  } else {
    message = text(error);
  }
  if (messageOverride) message = messageOverride;
  if (!message) message = "Unknown error";
  return { message, stackTrace };
}

/**
 * Build the API around an injected native module and ErrorUtils
 * provider. The package entry point wires in the real ones, tests
 * wire in mocks. A null native module gives the safe no-op API.
 */
export function createDroidBridge(
  nativeModule: DroidBridgeNativeModule | null,
  errorUtilsProvider: () => ErrorUtilsLike | null = () => null,
): DroidBridgeApi {
  let installedHandler: GlobalErrorHandler | null = null;
  let previousHandler: GlobalErrorHandler | undefined;

  function uninstallErrorHandler(): void {
    if (!installedHandler) return;
    try {
      const current = errorUtilsProvider();
      if (current && current.getGlobalHandler() === installedHandler) {
        current.setGlobalHandler(previousHandler ?? (() => {}));
      }
    } catch {
      // Nothing safe left to do, the host handler stays as is.
    }
    installedHandler = null;
    previousHandler = undefined;
  }

  function call(run: (native: DroidBridgeNativeModule) => void): void {
    if (!nativeModule) return;
    try {
      run(nativeModule);
    } catch {
      // The adapter must never crash the host app.
    }
  }

  const api: DroidBridgeApi = {
    isAvailable(): boolean {
      return nativeModule !== null;
    },

    isSdkPresent(): boolean {
      if (!nativeModule || typeof nativeModule.getConstants !== "function") {
        return false;
      }
      try {
        return nativeModule.getConstants()?.sdkPresent === true;
      } catch {
        return false;
      }
    },

    log(level, tag, message): void {
      const safeLevel = text(level).toUpperCase();
      call((native) =>
        native.log(
          LEVELS.has(safeLevel) ? safeLevel : "INFO",
          text(tag) || "ReactNative",
          text(message),
        ),
      );
    },

    captureError(error, message): void {
      const parts = errorParts(error, message);
      call((native) =>
        native.captureMessage(parts.message, parts.stackTrace, "react-native"),
      );
    },

    installErrorHandler(options): () => void {
      if (installedHandler) {
        // Already chained. Hand back an uninstall for the same wrap
        // instead of wrapping our own handler a second time.
        return uninstallErrorHandler;
      }
      let errorUtils: ErrorUtilsLike | null = null;
      try {
        errorUtils = errorUtilsProvider();
      } catch {
        errorUtils = null;
      }
      if (
        !errorUtils ||
        typeof errorUtils.getGlobalHandler !== "function" ||
        typeof errorUtils.setGlobalHandler !== "function"
      ) {
        return () => {};
      }
      const source = text(options?.source) || "react-native";
      try {
        previousHandler = errorUtils.getGlobalHandler();
      } catch {
        previousHandler = undefined;
      }
      const handler: GlobalErrorHandler = (error, isFatal) => {
        try {
          const parts = errorParts(error);
          const label = isFatal ? parts.message + " (fatal)" : parts.message;
          call((native) =>
            native.captureMessage(label, parts.stackTrace, source),
          );
        } catch {
          // Capture must never swallow the real error handling.
        }
        if (previousHandler && previousHandler !== handler) {
          previousHandler(error, isFatal);
        }
      };
      try {
        errorUtils.setGlobalHandler(handler);
      } catch {
        return () => {};
      }
      installedHandler = handler;
      return uninstallErrorHandler;
    },

    setBuildLabel(label): void {
      call((native) => native.setBuildLabel(text(label)));
    },

    async relayState(): Promise<RelayState> {
      if (!nativeModule) return { ...UNAVAILABLE };
      try {
        const result = await nativeModule.relayState();
        if (!result || typeof result !== "object") return { ...UNAVAILABLE };
        return {
          state: text(result.state) || UNAVAILABLE.state,
          deliveredCount: count(result.deliveredCount),
          waitingCount: count(result.waitingCount),
          available: result.available === true,
        };
      } catch {
        return { ...UNAVAILABLE };
      }
    },

    sendNow(): void {
      call((native) => native.sendNow());
    },

    setPerformanceEnabled(enabled): void {
      call((native) => native.setPerformanceEnabled(enabled === true));
    },

    recordNetwork(record): void {
      if (!record || typeof record !== "object") return;
      const duration =
        typeof record.durationMs === "number" &&
        Number.isFinite(record.durationMs) &&
        record.durationMs > 0
          ? Math.floor(record.durationMs)
          : 0;
      call((native) =>
        native.recordNetwork(
          text(record.method).toUpperCase() || "GET",
          text(record.url),
          optionalCount(record.statusCode),
          duration,
          optionalCount(record.requestBytes),
          optionalCount(record.responseBytes),
          text(record.failureType),
        ),
      );
    },

    triggerNativeCrash(message): void {
      call((native) =>
        native.triggerNativeCrash(
          text(message) || "DroidBridge test crash from React Native",
        ),
      );
    },
  };

  return api;
}
