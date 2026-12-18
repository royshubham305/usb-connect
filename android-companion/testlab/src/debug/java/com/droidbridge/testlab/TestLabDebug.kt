package com.droidbridge.testlab

import com.droidbridge.debug.DroidBridge
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Debug build facade. This file is the only Test Lab code that touches the SDK. */
object TestLabDebug {
    val available: Boolean = true

    fun log(counter: Int) {
        DroidBridge.log("INFO", "TestLab", "Generate log tapped, count $counter")
    }

    fun capture(error: Throwable) {
        DroidBridge.captureException(error, "Handled exception from Test Lab")
    }

    fun eventRows(): List<String> {
        val format = SimpleDateFormat("HH:mm:ss", Locale.US)
        return DroidBridge.storedEvents().map { event ->
            val time = format.format(Date(event.timestamp))
            val recovered = if (event.recovered) " recovered" else ""
            "#" + event.sequence + " " + event.type + " " + time + recovered + " " + event.message()
        }
    }

    fun eventDetail(index: Int): String {
        val event = DroidBridge.storedEvents().getOrNull(index) ?: return "Event no longer stored."
        val out = StringBuilder()
        out.append(event.type).append(" #").append(event.sequence).append('\n')
        out.append("Session ").append(event.sessionId).append('\n')
        out.append("Build ").append(event.buildId).append('\n')
        out.append("Recovered ").append(event.recovered).append('\n')
        out.append(event.message()).append('\n')
        val stack = event.payload["stackTrace"]?.toString()
        if (!stack.isNullOrBlank()) out.append('\n').append(stack)
        return out.toString()
    }

    fun droppedCount(): Long = DroidBridge.droppedCount()

    fun relayLine(): String {
        val relay = DroidBridge.relayState()
        val words = when (relay.state) {
            DroidBridge.RELAY_CONNECTED -> "connected to companion"
            DroidBridge.RELAY_WAITING_FOR_APPROVAL ->
                "waiting for approval in the companion app"
            DroidBridge.RELAY_REVOKED -> "revoked in the companion app"
            DroidBridge.RELAY_INCOMPATIBLE -> "companion version is not compatible"
            else -> "companion app not found"
        }
        return "Relay: " + words + ". Delivered " + relay.deliveredCount +
            ", waiting " + relay.waitingCount + "."
    }

    fun sendNow() {
        DroidBridge.sendNow()
    }
}
