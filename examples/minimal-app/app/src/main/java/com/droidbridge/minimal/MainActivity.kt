package com.droidbridge.minimal

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Smallest possible host app for the DroidBridge debug SDK.
 * Main code never references the SDK. DebugHooks exists in both
 * build types, only the debug one talks to the SDK, so the release
 * APK stays clean.
 */
class MainActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        DebugHooks.onAppStarted()

        val label = TextView(this).apply {
            text = "DroidBridge minimal sample. Debug builds record events " +
                "and relay them after you approve this app in the companion."
            textSize = 18f
            setPadding(48, 48, 48, 48)
        }
        val crash = Button(this).apply {
            text = "Trigger crash"
            setOnClickListener { triggerMinimalCrash() }
        }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(label)
            addView(crash)
        }
        setContentView(layout)
    }

    private fun triggerMinimalCrash() {
        throw IllegalStateException("Minimal sample crash on purpose")
    }
}
