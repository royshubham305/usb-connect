/**
 * DroidBridge Capacitor adapter, version 0.3.0-alpha.8.
 *
 * The native Android plugin talks to the DroidBridge debug SDK by
 * reflection, so the same plugin code is safe in a release build where
 * the SDK is absent. On web every call falls back to the console or a
 * quiet no operation, except triggerNativeCrash which rejects.
 */
export type DroidBridgeLogLevel = 'VERBOSE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export interface LogOptions {
    level?: DroidBridgeLogLevel;
    tag?: string;
    message: string;
}
export interface CaptureMessageOptions {
    message: string;
    stackTrace?: string;
    /** Where the error came from, for example "window.onerror". */
    source?: string;
}
export interface CaptureErrorOptions {
    /** Extra context placed before the error message. */
    message?: string;
    source?: string;
}
export interface RelayState {
    /**
     * One of the SDK state words when the SDK is present, for example
     * "connected", "waiting_for_approval", "companion_missing",
     * "revoked" or "incompatible". "unavailable" on web and in release
     * builds where the debug SDK is not present.
     */
    state: string;
    deliveredCount: number;
    waitingCount: number;
    /** False on web and when the debug SDK is absent, true otherwise. */
    available: boolean;
}
export interface RecordNetworkOptions {
    method: string;
    url: string;
    statusCode?: number;
    durationMs: number;
    requestBytes?: number;
    responseBytes?: number;
    /** Failure class or short failure name, never a header or body. */
    failureType?: string;
}
export interface InstallErrorHandlersOptions {
    /**
     * Event target to listen on. Defaults to window when it exists.
     * Tests and non browser hosts can pass their own target.
     */
    target?: ErrorHandlerTarget;
    /** Source label sent with captured errors. */
    source?: string;
}
export interface ErrorHandlerTarget {
    addEventListener(type: string, listener: (event: any) => void): void;
    removeEventListener(type: string, listener: (event: any) => void): void;
}
/**
 * The raw Capacitor plugin shape. Most apps should use the friendly
 * DroidBridge object exported from the package root instead, which
 * adds captureError and installErrorHandlers on top of this.
 */
export interface DroidBridgePlugin {
    log(options: LogOptions): Promise<void>;
    captureMessage(options: CaptureMessageOptions): Promise<void>;
    setBuildLabel(options: {
        label: string;
    }): Promise<void>;
    relayState(): Promise<RelayState>;
    sendNow(): Promise<void>;
    setPerformanceEnabled(options: {
        enabled: boolean;
    }): Promise<void>;
    recordNetwork(options: RecordNetworkOptions): Promise<void>;
    /**
     * Debug builds only. Throws an uncaught native exception so the SDK
     * crash capture path can be proven end to end. Rejects on web and
     * in release builds where the SDK is absent. Never ship a button
     * that calls this to real users.
     */
    triggerNativeCrash(options?: {
        message?: string;
    }): Promise<void>;
}
/** Friendly facade exported as DroidBridge from the package root. */
export interface DroidBridgeFacade {
    log(message: string): Promise<void>;
    log(level: DroidBridgeLogLevel, tag: string, message: string): Promise<void>;
    log(options: LogOptions): Promise<void>;
    captureError(error: unknown, options?: CaptureErrorOptions): Promise<void>;
    captureMessage(options: CaptureMessageOptions): Promise<void>;
    /**
     * Listens for window error and unhandledrejection events and sends
     * each one to captureError. Installing twice on the same target is
     * a no operation. Returns a function that removes the listeners.
     */
    installErrorHandlers(options?: InstallErrorHandlersOptions): () => void;
    setBuildLabel(label: string): Promise<void>;
    relayState(): Promise<RelayState>;
    sendNow(): Promise<void>;
    setPerformanceEnabled(enabled: boolean): Promise<void>;
    recordNetwork(options: RecordNetworkOptions): Promise<void>;
    triggerNativeCrash(message?: string): Promise<void>;
}
