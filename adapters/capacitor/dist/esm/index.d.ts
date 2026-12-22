import type { DroidBridgeFacade, DroidBridgePlugin } from './definitions.js';
import { DroidBridgeWeb, errorToPayload, normalizeLogOptions } from './web.js';
export * from './definitions.js';
export { DroidBridgeWeb, errorToPayload, normalizeLogOptions };
/**
 * Raw Capacitor plugin. On Android this resolves to the Kotlin plugin
 * named DroidBridge. On web it resolves to the console fallback.
 * Capacitor registers Android plugins found by cap sync, so no manual
 * registration call is needed in a standard Capacitor app. If a host
 * app registers plugins by hand, register the Android class
 * com.droidbridge.capacitor.DroidBridgePlugin under the name
 * DroidBridge, see the README.
 */
export declare const DroidBridgeNative: DroidBridgePlugin;
/**
 * Friendly facade. Every method except triggerNativeCrash is safe to
 * call in any build. In a release Android build the native plugin is
 * present but the debug SDK is absent, so calls resolve quietly and
 * relayState reports available false.
 */
export declare const DroidBridge: DroidBridgeFacade;
export default DroidBridge;
