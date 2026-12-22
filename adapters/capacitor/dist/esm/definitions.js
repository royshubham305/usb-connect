/**
 * DroidBridge Capacitor adapter, version 0.3.0-alpha.8.
 *
 * The native Android plugin talks to the DroidBridge debug SDK by
 * reflection, so the same plugin code is safe in a release build where
 * the SDK is absent. On web every call falls back to the console or a
 * quiet no operation, except triggerNativeCrash which rejects.
 */
export {};
