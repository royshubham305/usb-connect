package com.droidbridge.testlab

import com.droidbridge.debug.DroidBridge
import com.droidbridge.debug.DroidBridgeNetworkInterceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

/** Debug build facade. This file is the only Test Lab code that touches the SDK. */
object TestLabDebug {
    val available: Boolean = true

    private val heldMemory = mutableListOf<ByteArray>()

    private val networkClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .addInterceptor(DroidBridgeNetworkInterceptor())
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build()
    }

    fun log(counter: Int) {
        DroidBridge.log("INFO", "TestLab", "Generate log tapped, count $counter")
    }

    fun capture(error: Throwable) {
        DroidBridge.captureException(error, "Handled exception from Test Lab")
    }

    /** Holds another 8 MB chunk so perf samples show the heap climbing. */
    fun allocateMemory(): String {
        val heldMb = heldMemory.size * MEMORY_CHUNK_MB
        if (heldMb >= MEMORY_CAP_MB) {
            return "Held memory: $heldMb MB. Cap reached, release memory first."
        }
        val chunk = ByteArray(MEMORY_CHUNK_MB * 1024 * 1024)
        // Touch every page so the memory is really committed.
        var index = 0
        while (index < chunk.size) {
            chunk[index] = 1
            index += 4096
        }
        heldMemory.add(chunk)
        val nowMb = heldMemory.size * MEMORY_CHUNK_MB
        DroidBridge.log("INFO", "TestLab", "Allocate memory tapped, holding $nowMb MB")
        return "Held memory: $nowMb MB in ${heldMemory.size} chunks. " +
            "Watch PERF_SAMPLE heap climb."
    }

    fun releaseMemory(): String {
        val heldMb = heldMemory.size * MEMORY_CHUNK_MB
        heldMemory.clear()
        System.gc()
        DroidBridge.log("INFO", "TestLab", "Release memory tapped, freed $heldMb MB")
        return "Released $heldMb MB. Heap should fall in later PERF_SAMPLE events."
    }

    /** Busy loop on a background thread so CPU percent rises in samples. */
    fun burnCpu(): String {
        val thread = Thread {
            val endAt = System.nanoTime() + 4_000_000_000L
            var value = 0.0
            while (System.nanoTime() < endAt) {
                value += Math.sqrt(value + 1.0)
            }
            DroidBridge.log("INFO", "TestLab", "Burn CPU finished, value $value")
        }
        thread.name = "testlab-burn-cpu"
        thread.isDaemon = true
        thread.start()
        DroidBridge.log("INFO", "TestLab", "Burn CPU tapped")
        return "Burning CPU on a background thread for about 4 seconds. " +
            "Watch PERF_SAMPLE CPU rise."
    }

    /** One real call through the interceptor that should succeed. */
    fun networkSuccess(callback: (String) -> Unit) {
        networkCall("https://example.com/", "success", callback)
    }

    /** One real call through the interceptor that should fail DNS. */
    fun networkFailure(callback: (String) -> Unit) {
        networkCall("https://nonexistent.droidbridge.invalid/", "failure", callback)
    }

    private fun networkCall(url: String, label: String, callback: (String) -> Unit) {
        val thread = Thread {
            val result = try {
                val request = Request.Builder().url(url).build()
                networkClient.newCall(request).execute().use { response ->
                    val bytes = response.body?.bytes()?.size ?: 0
                    "Network $label call finished, status ${response.code}, " +
                        "$bytes bytes. Look for a NETWORK event."
                }
            } catch (error: Exception) {
                "Network $label call failed as expected, " +
                    "${error.javaClass.simpleName}. Look for a NETWORK event."
            }
            DroidBridge.sendNow()
            callback(result)
        }
        thread.name = "testlab-network-$label"
        thread.isDaemon = true
        thread.start()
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
        for ((key, value) in event.payload) {
            if (key == "message" || key == "stackTrace") continue
            out.append(key).append(": ").append(value).append('\n')
        }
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

    private const val MEMORY_CHUNK_MB = 8
    private const val MEMORY_CAP_MB = 256
}
