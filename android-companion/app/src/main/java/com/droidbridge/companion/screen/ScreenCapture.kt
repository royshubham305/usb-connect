package com.droidbridge.companion.screen

import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.DisplayMetrics
import android.view.WindowManager
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

object ScreenCapture {
    private val running = AtomicBoolean(false)
    private val projectionRef = AtomicReference<MediaProjection?>(null)
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var handlerThread: HandlerThread? = null
    private var handler: Handler? = null

    @Volatile
    private var latestJpeg: ByteArray? = null
    @Volatile
    var frameSeq: Long = 0L
        private set
    @Volatile
    var width: Int = 0
        private set
    @Volatile
    var height: Int = 0
        private set
    @Volatile
    private var lastFrameAt: Long = 0L

    // Tuned for stable preview over hotspot (bandwidth-safe).
    @Volatile private var minFrameIntervalMs: Long = 80L // ~12 fps cap
    @Volatile private var jpegQuality: Int = 45

    fun isRunning(): Boolean = running.get()

    fun getLatestFrame(): ByteArray? = latestJpeg

    fun getFrameWithSeq(): Pair<Long, ByteArray?> = frameSeq to latestJpeg

    fun hasFreshFrame(maxAgeMs: Long = 3000): Boolean {
        val ts = lastFrameAt
        return latestJpeg != null && ts > 0 && (System.currentTimeMillis() - ts) <= maxAgeMs
    }

    @Synchronized
    fun start(context: Context, resultCode: Int, data: android.content.Intent): Boolean {
        // Allow restart (important for orientation changes / recapture).
        if (running.get()) {
            stop()
        }
        val mgr = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = mgr.getMediaProjection(resultCode, data) ?: return false

        val metrics = getMetrics(context)
        // Scale down to reduce size/bandwidth over hotspot.
        val maxW = 960
        val scale = if (metrics.widthPixels > maxW) maxW.toFloat() / metrics.widthPixels.toFloat() else 1f
        width = ((metrics.widthPixels * scale).toInt() / 2) * 2 // even
        height = ((metrics.heightPixels * scale).toInt() / 2) * 2
        width = width.coerceAtLeast(320)
        height = height.coerceAtLeast(480)
        val density = metrics.densityDpi

        val thread = HandlerThread("droidbridge-screen")
        thread.start()
        handlerThread = thread
        handler = Handler(thread.looper)

        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                stop()
            }
        }, handler)

        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader = reader
        reader.setOnImageAvailableListener({ r ->
            val now = System.currentTimeMillis()
            if (now - lastFrameAt < minFrameIntervalMs) {
                var img: Image? = null
                try { img = r.acquireLatestImage() } catch (_: Exception) {} finally { try { img?.close() } catch (_: Exception) {} }
                return@setOnImageAvailableListener
            }
            var image: Image? = null
            try {
                image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                latestJpeg = imageToJpeg(image, width, height)
                frameSeq++
                lastFrameAt = now
            } catch (_: Exception) {
            } finally {
                try { image?.close() } catch (_: Exception) {}
            }
        }, handler)

        val vd = projection.createVirtualDisplay(
            "DroidBridgeScreen",
            width, height, density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            handler
        )
        virtualDisplay = vd

        projectionRef.set(projection)
        running.set(true)
        return true
    }

    @Synchronized
    fun stop() {
        running.set(false)
        try { virtualDisplay?.release() } catch (_: Exception) {}
        virtualDisplay = null
        try { imageReader?.setOnImageAvailableListener(null, null) } catch (_: Exception) {}
        try { imageReader?.close() } catch (_: Exception) {}
        imageReader = null
        try { projectionRef.getAndSet(null)?.stop() } catch (_: Exception) {}
        try { handlerThread?.quitSafely() } catch (_: Exception) {}
        handlerThread = null
        handler = null
        latestJpeg = null
        lastFrameAt = 0L
        frameSeq = 0L
    }

    private fun getMetrics(context: Context): DisplayMetrics {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            DisplayMetrics().also {
                it.widthPixels = bounds.width()
                it.heightPixels = bounds.height()
                it.densityDpi = context.resources.displayMetrics.densityDpi
            }
        } else {
            DisplayMetrics().also { @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(it) }
        }
    }

    private fun imageToJpeg(image: Image, w: Int, h: Int): ByteArray {
        val plane = image.planes[0]
        val buffer = plane.buffer
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        val rowPadding = rowStride - pixelStride * w
        val bitmapWidth = w + rowPadding / pixelStride
        val bitmap = Bitmap.createBitmap(bitmapWidth, h, Bitmap.Config.ARGB_8888)
        bitmap.copyPixelsFromBuffer(buffer)
        val cropped = if (bitmapWidth != w) {
            Bitmap.createBitmap(bitmap, 0, 0, w, h)
        } else bitmap
        val out = ByteArrayOutputStream()
        cropped.compress(Bitmap.CompressFormat.JPEG, jpegQuality, out)
        if (cropped !== bitmap) cropped.recycle()
        bitmap.recycle()
        return out.toByteArray()
    }
}
