package com.droidbridge.debug

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.view.Choreographer
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Stage 6 performance capture. Perf samples, freeze watchdog, frame
 * summaries and lifecycle events, all foreground only where sampling is
 * involved. No wake locks, no new permissions, no network here.
 * Every capture path is wrapped so monitoring can never crash the host app.
 */
internal class PerformanceMonitor(
    private val application: Application,
    private val emit: (type: String, severity: String, payload: Map<String, Any?>) -> Unit,
    private val performanceEnabled: () -> Boolean,
    private val sampleIntervalMs: () -> Long,
    private val freezeThresholdMs: () -> Long
) : Application.ActivityLifecycleCallbacks {

    private val startedActivities = AtomicInteger(0)

    @Volatile
    private var foreground = false

    private val mainHandler = Handler(Looper.getMainLooper())

    // Perf sampler state.
    private val samplerExecutor: ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "droidbridge-perf").apply {
                isDaemon = true
                priority = Thread.MIN_PRIORITY
            }
        }
    private var samplerFuture: ScheduledFuture<*>? = null
    private var sampleCount = 0L
    private var previousCpuMs = -1L
    private var previousWallMs = -1L

    // Freeze watchdog state.
    private val freezeTracker = FreezeEpisodeTracker()

    @Volatile
    private var watchdogRunning = false
    private var watchdogThread: Thread? = null

    @Volatile
    private var heartbeatAcked = true

    @Volatile
    private var heartbeatPostedAtMs = 0L

    // Frame summary state. Touched on the main thread only.
    private val frameBuckets = FrameBuckets()
    private var framesRunning = false
    private var previousFrameMs = 0L
    private var frameWindowStartedMs = 0L

    private val frameCallback: Choreographer.FrameCallback = Choreographer.FrameCallback { frameTimeNanos ->
        try {
            if (!framesRunning) return@FrameCallback
            val frameMs = frameTimeNanos / 1_000_000L
            if (previousFrameMs > 0) {
                frameBuckets.record(frameMs - previousFrameMs)
            }
            previousFrameMs = frameMs
            // Frame times use the nanoTime base, so the window start is
            // taken from the first frame, never from another clock.
            if (frameWindowStartedMs == 0L) frameWindowStartedMs = frameMs
            if (frameMs - frameWindowStartedMs >= FRAME_SUMMARY_MS) {
                flushFrameSummary(frameMs - frameWindowStartedMs)
                frameWindowStartedMs = frameMs
            }
            if (framesRunning) {
                Choreographer.getInstance().postFrameCallback(frameCallback)
            }
        } catch (_: Exception) {
        }
    }

    fun start() {
        try {
            application.registerActivityLifecycleCallbacks(this)
        } catch (_: Exception) {
        }
    }

    /** Called when a developer control changes, so it applies at once. */
    fun applySettingsChanged() {
        try {
            if (!foreground) return
            if (performanceEnabled()) {
                startSampler()
                startWatchdog()
                startFrames()
            } else {
                stopSampler()
                stopWatchdog()
                stopFrames()
            }
        } catch (_: Exception) {
        }
    }

    // Lifecycle events. These stay on even when performance sampling is
    // switched off, the same way log events do. They are small and exact.

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
        lifecycle("created", activity)
    }

    override fun onActivityStarted(activity: Activity) {
        lifecycle("started", activity)
        if (startedActivities.incrementAndGet() == 1) {
            foreground = true
            emitLifecycle("foreground", null)
            // Fresh CPU baseline, so the first sample after background time
            // does not average CPU across the whole background gap.
            previousCpuMs = -1L
            previousWallMs = -1L
            if (performanceEnabled()) {
                startSampler()
                startWatchdog()
                startFrames()
            }
        }
    }

    override fun onActivityResumed(activity: Activity) {
        lifecycle("resumed", activity)
    }

    override fun onActivityPaused(activity: Activity) {
        lifecycle("paused", activity)
    }

    override fun onActivityStopped(activity: Activity) {
        lifecycle("stopped", activity)
        if (startedActivities.decrementAndGet() <= 0) {
            startedActivities.set(0)
            foreground = false
            stopSampler()
            stopWatchdog()
            stopFrames()
            emitLifecycle("background", null)
        }
    }

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {
        // Not a lifecycle signal worth an event.
    }

    override fun onActivityDestroyed(activity: Activity) {
        lifecycle("destroyed", activity)
    }

    private fun lifecycle(event: String, activity: Activity) {
        emitLifecycle(event, activity.javaClass.simpleName)
    }

    private fun emitLifecycle(event: String, activityName: String?) {
        try {
            val payload = LinkedHashMap<String, Any?>()
            payload["message"] = when {
                event == "foreground" -> "App foreground"
                event == "background" -> "App background"
                else -> (activityName ?: "Activity") + " " + event
            }
            payload["event"] = event
            if (activityName != null) payload["activity"] = activityName
            emit(DebugEvent.TYPE_LIFECYCLE, "INFO", payload)
        } catch (_: Exception) {
        }
    }

    // Perf samples.

    @Synchronized
    private fun startSampler() {
        stopSamplerLocked()
        val interval = sampleIntervalMs().coerceIn(1_000L, 60_000L)
        samplerFuture = samplerExecutor.scheduleWithFixedDelay(
            { sample() },
            FIRST_SAMPLE_DELAY_MS,
            interval,
            TimeUnit.MILLISECONDS
        )
    }

    @Synchronized
    private fun stopSampler() {
        stopSamplerLocked()
    }

    private fun stopSamplerLocked() {
        try {
            samplerFuture?.cancel(false)
        } catch (_: Exception) {
        }
        samplerFuture = null
    }

    private fun sample() {
        try {
            if (!performanceEnabled() || !foreground) return
            val runtime = Runtime.getRuntime()
            val heapTotal = runtime.totalMemory()
            val heapUsed = PerfMath.heapUsedBytes(heapTotal, runtime.freeMemory())
            val heapMax = runtime.maxMemory()
            val wallMs = SystemClock.elapsedRealtime()
            val cpuMs = Process.getElapsedCpuTime()
            val cpuPercent = PerfMath.cpuPercent(
                previousCpuMs = previousCpuMs,
                previousWallMs = previousWallMs,
                cpuMs = cpuMs,
                wallMs = wallMs,
                maxPercent = runtime.availableProcessors() * 100.0
            )
            previousCpuMs = cpuMs
            previousWallMs = wallMs
            sampleCount++

            val payload = LinkedHashMap<String, Any?>()
            payload["javaHeapUsedBytes"] = heapUsed
            payload["javaHeapTotalBytes"] = heapTotal
            payload["javaHeapMaxBytes"] = heapMax
            payload["nativeHeapAllocatedBytes"] = Debug.getNativeHeapAllocatedSize()
            // PSS can be slow to read on some devices, so it is sampled
            // every sixth sample instead of every sample.
            if (sampleCount % PSS_EVERY_SAMPLES == 0L) {
                payload["pssBytes"] = Debug.getPss() * 1024L
            }
            if (cpuPercent != null) payload["cpuPercent"] = cpuPercent
            payload["threadCount"] = threadCount()
            payload["uptimeMs"] = (wallMs - Process.getStartElapsedRealtime())
                .coerceAtLeast(0L)
            payload["foreground"] = true
            payload["message"] = "Perf sample, heap " + PerfMath.mebibytes(heapUsed) +
                " MB of " + PerfMath.mebibytes(heapMax) + " MB" +
                if (cpuPercent != null) ", CPU " + cpuPercent + "%" else ""
            emit(DebugEvent.TYPE_PERF_SAMPLE, "INFO", payload)
        } catch (_: Exception) {
        }
    }

    private fun threadCount(): Int {
        return try {
            val status = File("/proc/self/status").readText()
            for (line in status.lineSequence()) {
                if (line.startsWith("Threads:")) {
                    return line.substringAfter(':').trim().toInt()
                }
            }
            Thread.activeCount()
        } catch (_: Exception) {
            try {
                Thread.activeCount()
            } catch (_: Exception) {
                0
            }
        }
    }

    // Freeze watchdog. A daemon low priority thread posts a heartbeat to
    // the main thread and measures how long it takes to run.

    @Synchronized
    private fun startWatchdog() {
        if (watchdogRunning) return
        watchdogRunning = true
        heartbeatAcked = true
        heartbeatPostedAtMs = SystemClock.elapsedRealtime()
        freezeTracker.onHeartbeatOk()
        val thread = Thread({ watchdogLoop() }, "droidbridge-freeze-watchdog")
        thread.isDaemon = true
        thread.priority = Thread.MIN_PRIORITY
        watchdogThread = thread
        thread.start()
    }

    @Synchronized
    private fun stopWatchdog() {
        watchdogRunning = false
        watchdogThread?.interrupt()
        watchdogThread = null
    }

    private fun watchdogLoop() {
        while (watchdogRunning) {
            try {
                if (!performanceEnabled() || !foreground) {
                    Thread.sleep(WATCHDOG_IDLE_MS)
                    continue
                }
                if (heartbeatAcked) {
                    heartbeatAcked = false
                    heartbeatPostedAtMs = SystemClock.elapsedRealtime()
                    mainHandler.post {
                        heartbeatAcked = true
                        freezeTracker.onHeartbeatOk()
                    }
                } else {
                    val nowMs = SystemClock.elapsedRealtime()
                    val blockedMs = nowMs - heartbeatPostedAtMs
                    val thresholdMs = freezeThresholdMs().coerceIn(500L, 30_000L)
                    if (freezeTracker.onBlocked(blockedMs, thresholdMs, nowMs)) {
                        reportFreeze(blockedMs, thresholdMs)
                    }
                }
                val checkMs = (freezeThresholdMs() / 4).coerceIn(100L, 500L)
                Thread.sleep(checkMs)
            } catch (_: InterruptedException) {
                if (!watchdogRunning) return
            } catch (_: Exception) {
            }
        }
    }

    private fun reportFreeze(blockedMs: Long, thresholdMs: Long) {
        try {
            val mainThread = Looper.getMainLooper().thread
            val stack = mainThread.stackTrace.joinToString("\n") { element ->
                "at " + element.className + "." + element.methodName +
                    "(" + (element.fileName ?: "Unknown") + ":" + element.lineNumber + ")"
            }
            val payload = LinkedHashMap<String, Any?>()
            payload["message"] = "Main thread blocked for at least " + blockedMs + " ms"
            payload["durationMs"] = blockedMs
            payload["thresholdMs"] = thresholdMs
            payload["thread"] = mainThread.name
            payload["stackTrace"] = stack.take(24_000)
            emit(DebugEvent.TYPE_FREEZE, "WARN", payload)
        } catch (_: Exception) {
        }
    }

    // Frame summaries. Choreographer callbacks on the main thread, one
    // summary every few seconds and only when slow frames occurred.

    private fun startFrames() {
        try {
            mainHandler.post {
                try {
                    if (framesRunning || !performanceEnabled() || !foreground) {
                        return@post
                    }
                    framesRunning = true
                    previousFrameMs = 0L
                    frameWindowStartedMs = 0L
                    frameBuckets.reset()
                    Choreographer.getInstance().postFrameCallback(frameCallback)
                } catch (_: Exception) {
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun stopFrames() {
        try {
            mainHandler.post {
                try {
                    if (!framesRunning) return@post
                    framesRunning = false
                    Choreographer.getInstance().removeFrameCallback(frameCallback)
                    // Flush a pending slow window so going to background
                    // does not lose it.
                    flushFrameSummary(FRAME_SUMMARY_MS)
                } catch (_: Exception) {
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun flushFrameSummary(windowMs: Long) {
        try {
            if (frameBuckets.hasSlowFrames()) {
                val summary = frameBuckets.summary()
                val payload = LinkedHashMap<String, Any?>()
                payload["message"] = "Slow frames, " + summary.slowFrames + " slow, " +
                    summary.frozenFrames + " frozen, worst " + summary.worstFrameMs + " ms"
                payload["smoothFrames"] = summary.smoothFrames
                payload["slowFrames"] = summary.slowFrames
                payload["frozenFrames"] = summary.frozenFrames
                payload["worstFrameMs"] = summary.worstFrameMs
                payload["totalFrames"] = summary.totalFrames
                payload["windowMs"] = windowMs
                val severity = if (summary.frozenFrames > 0) "WARN" else "INFO"
                emit(DebugEvent.TYPE_FRAME, severity, payload)
            }
            frameBuckets.reset()
        } catch (_: Exception) {
        }
    }

    companion object {
        private const val FIRST_SAMPLE_DELAY_MS = 1_000L
        private const val PSS_EVERY_SAMPLES = 6L
        private const val WATCHDOG_IDLE_MS = 500L
        private const val FRAME_SUMMARY_MS = 5_000L
    }
}
