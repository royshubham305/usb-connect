package com.droidbridge.minimal

/** Release builds. Same shape as the debug file, no SDK calls. */
object DebugHooks {
    fun onAppStarted() {
        // Nothing. The debug SDK is not in this build.
    }
}
