import { registerPlugin } from '@capacitor/core';

import type {
  CaptureErrorOptions,
  CaptureMessageOptions,
  DroidBridgeFacade,
  DroidBridgePlugin,
  InstallErrorHandlersOptions,
  RecordNetworkOptions,
  RelayState,
} from './definitions.js';
import {
  DroidBridgeWeb,
  errorToPayload,
  installErrorHandlers as installHandlers,
  normalizeLogOptions,
} from './web.js';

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
export const DroidBridgeNative = registerPlugin<DroidBridgePlugin>(
  'DroidBridge',
  {
    web: () => new DroidBridgeWeb(),
  },
);

async function quietly(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (_) {
    // Debug reporting must never break the host app. The one call
    // that is allowed to reject is triggerNativeCrash, which does
    // not go through here.
  }
}

/**
 * Friendly facade. Every method except triggerNativeCrash is safe to
 * call in any build. In a release Android build the native plugin is
 * present but the debug SDK is absent, so calls resolve quietly and
 * relayState reports available false.
 */
export const DroidBridge: DroidBridgeFacade = {
  log(...args: unknown[]): Promise<void> {
    const options = normalizeLogOptions(args);
    return quietly(() => DroidBridgeNative.log(options));
  },

  captureError(
    error: unknown,
    options?: CaptureErrorOptions,
  ): Promise<void> {
    const payload = errorToPayload(error, options);
    return quietly(() => DroidBridgeNative.captureMessage(payload));
  },

  captureMessage(options: CaptureMessageOptions): Promise<void> {
    return quietly(() => DroidBridgeNative.captureMessage(options));
  },

  installErrorHandlers(
    options?: InstallErrorHandlersOptions,
  ): () => void {
    return installHandlers((payload) => {
      void quietly(() => DroidBridgeNative.captureMessage(payload));
    }, options);
  },

  setBuildLabel(label: string): Promise<void> {
    return quietly(() =>
      DroidBridgeNative.setBuildLabel({ label: String(label ?? '') }),
    );
  },

  async relayState(): Promise<RelayState> {
    try {
      return await DroidBridgeNative.relayState();
    } catch (_) {
      return {
        state: 'unavailable',
        deliveredCount: 0,
        waitingCount: 0,
        available: false,
      };
    }
  },

  sendNow(): Promise<void> {
    return quietly(() => DroidBridgeNative.sendNow());
  },

  setPerformanceEnabled(enabled: boolean): Promise<void> {
    return quietly(() =>
      DroidBridgeNative.setPerformanceEnabled({ enabled: !!enabled }),
    );
  },

  recordNetwork(options: RecordNetworkOptions): Promise<void> {
    return quietly(() => DroidBridgeNative.recordNetwork(options));
  },

  triggerNativeCrash(message?: string): Promise<void> {
    return DroidBridgeNative.triggerNativeCrash({
      message: message ? String(message) : undefined,
    });
  },
};

export default DroidBridge;
