package com.droidbridge.debug

/**
 * Records a crash, then always hands over to the previous handler.
 * Kept free of Android classes so chaining can be unit tested on the JVM.
 */
internal class CrashHandler(
    private val previous: Thread.UncaughtExceptionHandler?,
    private val record: (Thread, Throwable) -> Unit,
    private val fallback: (Thread, Throwable) -> Unit
) : Thread.UncaughtExceptionHandler {

    override fun uncaughtException(thread: Thread, error: Throwable) {
        try {
            record(thread, error)
        } catch (_: Throwable) {
            // Recording must never stop the normal crash path.
        }
        val handler = previous
        if (handler != null && handler !== this) {
            handler.uncaughtException(thread, error)
        } else {
            fallback(thread, error)
        }
    }
}
