/**
 * Web fallback and shared payload logic for the DroidBridge Capacitor
 * adapter. This file has no Capacitor import on purpose, so the payload
 * rules can be unit tested with plain node:test and reused by the
 * friendly facade in index.js.
 *
 * dist/esm/web.js is hand maintained to mirror this file until a
 * local TypeScript compiler is available in this repo. Keep the two
 * in step, or run npm run build where TypeScript is installed.
 */
import type { CaptureErrorOptions, CaptureMessageOptions, DroidBridgePlugin, InstallErrorHandlersOptions, LogOptions, RecordNetworkOptions, RelayState } from './definitions.js';
/** Normalise the three log call shapes into one options object. */
export declare function normalizeLogOptions(args: unknown[]): LogOptions;
/**
 * Turn anything thrown in JavaScript into a flat capture payload.
 * Handles Error objects, strings, plain objects with message or stack
 * fields, and rejection reasons of any other type. A cause chain is
 * appended to the stack text when present.
 */
export declare function errorToPayload(error: unknown, options?: CaptureErrorOptions): CaptureMessageOptions;
/** Payload for a window error event. */
export declare function windowErrorToPayload(event: any, source?: string): CaptureMessageOptions;
/** Payload for an unhandledrejection event. */
export declare function rejectionToPayload(event: any, source?: string): CaptureMessageOptions;
/**
 * Install window error and unhandledrejection listeners that forward
 * to the given capture function. Installing twice on the same target
 * does nothing the second time. Returns an uninstall function. When
 * no target is available the returned function does nothing.
 */
export declare function installErrorHandlers(capture: (payload: CaptureMessageOptions) => void, options?: InstallErrorHandlersOptions): () => void;
/**
 * Web fallback plugin. Logs go to the console, everything else is a
 * quiet no operation, relayState reports unavailable, and
 * triggerNativeCrash rejects because there is no native side on web.
 */
export declare class DroidBridgeWeb implements DroidBridgePlugin {
    log(options: LogOptions): Promise<void>;
    captureMessage(options: CaptureMessageOptions): Promise<void>;
    setBuildLabel(_options: {
        label: string;
    }): Promise<void>;
    relayState(): Promise<RelayState>;
    sendNow(): Promise<void>;
    setPerformanceEnabled(_options: {
        enabled: boolean;
    }): Promise<void>;
    recordNetwork(_options: RecordNetworkOptions): Promise<void>;
    triggerNativeCrash(_options?: {
        message?: string;
    }): Promise<void>;
}
