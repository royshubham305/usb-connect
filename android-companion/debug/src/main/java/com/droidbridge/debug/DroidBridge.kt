package com.droidbridge.debug

import android.content.Context
import android.os.Build
import android.os.Process
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.util.UUID
import kotlin.system.exitProcess

/**
 * Debug only SDK entry point.
 * Automatic start happens through DebugInitProvider in debug builds.
 * Main process only in this first version. No network code lives here.
 */
object DroidBridge {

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
        } catch (_: Exception) {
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
