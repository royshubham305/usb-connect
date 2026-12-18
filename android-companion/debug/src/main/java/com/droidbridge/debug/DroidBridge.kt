package com.droidbridge.debug

import android.content.Context
import android.os.Build
import android.os.Process
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

/**
 * Debug only SDK entry point.
 * Automatic start happens through DebugInitProvider in debug builds.
 * Main process only in this first version. No network code lives here.
 * Events are saved locally first, then copied to the companion app on the
 * same phone once the user approves this app there.
 */
object DroidBridge {

    const val SDK_VERSION = "0.3.0-alpha.3"
    const val PROTOCOL_VERSION = "1.0"

    const val RELAY_COMPANION_MISSING = RelayEngine.STATE_COMPANION_MISSING
    const val RELAY_WAITING_FOR_APPROVAL = RelayEngine.STATE_WAITING
    const val RELAY_CONNECTED = RelayEngine.STATE_CONNECTED
    const val RELAY_REVOKED = RelayEngine.STATE_REVOKED
    const val RELAY_INCOMPATIBLE = RelayEngine.STATE_INCOMPATIBLE

    private val levels = setOf("VERBOSE", "DEBUG", "INFO", "WARN", "ERROR")
    private val recentLogs = ArrayDeque<String>()

    @Volatile
    private var store: EventStore? = null

    @Volatile
    private var sessionId: String = UUID.randomUUID().toString()

    @Volatile
    private var packageName: String = ""

    @Volatile
    private var buildId: String = "unknown"

    @Volatile
    private var buildLabel: String? = null

    @Volatile
    private var handlerInstalled = false

    @Volatile
    private var relayEngine: RelayEngine? = null

    private val relayExecutor: ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "droidbridge-relay").apply { isDaemon = true }
        }
    private var relayFuture: ScheduledFuture<*>? = null
    private var lastRelayAttemptAt: Long = 0

    internal fun init(context: Context) {
        if (store != null) return
        synchronized(this) {
            if (store != null) return
            val appContext = context.applicationContext
            packageName = appContext.packageName
            buildId = readBuildId(appContext)
            sessionId = UUID.randomUUID().toString()
            val eventStore = EventStore(File(appContext.filesDir, "droidbridge"))
            store = eventStore
            try {
                eventStore.markRecovered(sessionId)
            } catch (_: Exception) {
            }
            installCrashHandler(eventStore)
            writeEvent(
                type = DebugEvent.TYPE_HELLO,
                severity = "INFO",
                payload = mapOf("message" to "App started")
            )
            val engine = RelayEngine(
                eventsSupplier = { eventStore.list() },
                deliveredState = DeliveredState(
                    File(appContext.filesDir, "droidbridge_relay")
                ),
                transportSupplier = {
                    RelayAndroidTransport.createIfPresent(appContext, packageName)
                }
            )
            relayEngine = engine
            // Shortly after start, so a recovered crash goes out on relaunch.
            scheduleRelay(delayMs = 1500, force = false)
        }
    }

    fun log(level: String, tag: String, message: String) {
        try {
            val safeLevel = level.uppercase().takeIf { it in levels } ?: "INFO"
            val safeTag = tag.take(64)
            val safeMessage = message.take(4000)
            synchronized(recentLogs) {
                recentLogs.addLast(safeLevel + " " + safeTag + " " + safeMessage)
                while (recentLogs.size > 20) recentLogs.removeFirst()
            }
            writeEvent(
                type = DebugEvent.TYPE_LOG,
                severity = safeLevel,
                payload = mapOf("tag" to safeTag, "message" to safeMessage)
            )
            // Debounce, so a burst of logs becomes one batch.
            scheduleRelay(delayMs = 2000, force = false, debounce = true)
        } catch (_: Exception) {
            // Logging must never crash the host app.
        }
    }

    fun captureException(error: Throwable, message: String? = null) {
        try {
            writeEvent(
                type = DebugEvent.TYPE_HANDLED_ERROR,
                severity = "ERROR",
                payload = errorPayload(error, Thread.currentThread(), message)
            )
            scheduleRelay(delayMs = 500, force = false)
        } catch (_: Exception) {
        }
    }

    /** Ask the relay to try sending waiting events now. Never blocks. */
    fun sendNow() {
        try {
            scheduleRelay(delayMs = 0, force = true)
        } catch (_: Exception) {
        }
    }

    /** Current relay state with delivered and waiting counts. */
    fun relayState(): RelayState {
        return try {
            val engine = relayEngine
            if (engine == null) {
                RelayState(RELAY_COMPANION_MISSING, 0, storedEvents().size)
            } else {
                val (delivered, waiting) = engine.counts()
                RelayState(engine.stateWord(), delivered, waiting)
            }
        } catch (_: Exception) {
            RelayState(RELAY_COMPANION_MISSING, 0, 0)
        }
    }

    private fun scheduleRelay(delayMs: Long, force: Boolean, debounce: Boolean = false) {
        synchronized(relayExecutor) {
            val pending = relayFuture
            if (pending != null && !pending.isDone) {
                if (!force && !debounce) return
                pending.cancel(false)
            }
            val now = System.currentTimeMillis()
            val minInterval = if (force) 1000L else 5000L
            val earliest = lastRelayAttemptAt + minInterval
            val wait = maxOf(delayMs, earliest - now, 0L)
            relayFuture = relayExecutor.schedule({
                synchronized(relayExecutor) {
                    lastRelayAttemptAt = System.currentTimeMillis()
                }
                val outcome = try {
                    relayEngine?.attempt()
                } catch (_: Exception) {
                    null
                }
                val retry = outcome?.retryAfterMs ?: 0L
                if (retry > 0) {
                    // Backoff while pending, missing or failing. The next
                    // trigger can still bring the attempt forward.
                    try {
                        scheduleRelay(delayMs = retry, force = false)
                    } catch (_: Exception) {
                    }
                }
            }, wait, TimeUnit.MILLISECONDS)
        }
    }

    fun setBuildLabel(label: String) {
        buildLabel = label.take(128).ifBlank { null }
    }

    fun storedEvents(): List<DebugEvent> =
        try {
            store?.list().orEmpty()
        } catch (_: Exception) {
            emptyList()
        }

    fun droppedCount(): Long =
        try {
            store?.droppedCount() ?: 0L
        } catch (_: Exception) {
            0L
        }

    fun currentSessionId(): String = sessionId

    private fun installCrashHandler(eventStore: EventStore) {
        if (handlerInstalled) return
        handlerInstalled = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        val handler = CrashHandler(
            previous = previous,
            record = { thread, error ->
                val event = DebugEvent(
                    sessionId = sessionId,
                    buildId = currentBuildId(),
                    packageName = packageName,
                    type = DebugEvent.TYPE_CRASH,
                    severity = "ERROR",
                    payload = errorPayload(error, thread, null)
                )
                eventStore.writeCrash(event)
            },
            fallback = { _, _ ->
                Process.killProcess(Process.myPid())
                exitProcess(10)
            }
        )
        Thread.setDefaultUncaughtExceptionHandler(handler)
    }

    private fun writeEvent(type: String, severity: String, payload: Map<String, Any?>) {
        val eventStore = store ?: return
        eventStore.write(
            DebugEvent(
                sessionId = sessionId,
                buildId = currentBuildId(),
                packageName = packageName,
                type = type,
                severity = severity,
                payload = payload
            )
        )
    }

    private fun errorPayload(
        error: Throwable,
        thread: Thread,
        message: String?
    ): Map<String, Any?> {
        val payload = LinkedHashMap<String, Any?>()
        payload["message"] = (message ?: error.message ?: error.javaClass.simpleName).take(1000)
        payload["exceptionType"] = error.javaClass.name
        payload["thread"] = thread.name
        payload["stackTrace"] = stackTraceText(error).take(24000)
        val recent = synchronized(recentLogs) { recentLogs.toList() }
        if (recent.isNotEmpty()) payload["recentLogs"] = recent
        return payload
    }

    private fun stackTraceText(error: Throwable): String {
        val writer = StringWriter()
        error.printStackTrace(PrintWriter(writer))
        return writer.toString()
    }

    private fun currentBuildId(): String = buildLabel ?: buildId

    private fun readBuildId(context: Context): String {
        return try {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            (info.versionName ?: "unknown") + "+" + code
        } catch (_: Exception) {
            "unknown"
        }
    }
}
