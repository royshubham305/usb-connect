package com.droidbridge.minimal

import com.droidbridge.debug.DroidBridge

/** Debug builds only. This file is not compiled into release. */
object DebugHooks {
    fun onAppStarted() {
        DroidBridge.log("INFO", "MinimalApp", "Minimal sample started")
        DroidBridge.setBuildLabel("minimal sample")
    }
}
