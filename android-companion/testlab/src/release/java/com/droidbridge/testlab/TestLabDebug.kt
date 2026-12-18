package com.droidbridge.testlab

/** Release build facade. No debug SDK code is included in release builds. */
object TestLabDebug {
    val available: Boolean = false

    fun log(counter: Int) {
        // Release builds record nothing.
    }

    fun capture(error: Throwable) {
        // Release builds record nothing.
    }

    fun eventRows(): List<String> =
        listOf("Debug SDK is not included in release builds.")

    fun eventDetail(index: Int): String =
        "Debug SDK is not included in release builds. Build the debug variant to test crash capture."

    fun droppedCount(): Long = 0L

    fun relayLine(): String = "Relay is not included in release builds."

    fun sendNow() {
        // Release builds send nothing.
    }
}
