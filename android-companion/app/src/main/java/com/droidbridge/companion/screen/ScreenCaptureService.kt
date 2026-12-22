package com.droidbridge.companion.screen

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.droidbridge.companion.R

class ScreenCaptureService : Service() {

    companion object {
        const val CHANNEL_ID = "droidbridge_capture"
        const val NOTIF_ID = 2001
        const val ACTION_START = "com.droidbridge.action.CAPTURE_START"
        const val ACTION_STOP = "com.droidbridge.action.CAPTURE_STOP"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_DATA = "data"

        @Volatile private var lastResultCode: Int = android.app.Activity.RESULT_CANCELED
        @Volatile private var lastData: Intent? = null

        // Android 14 and later accept each capture consent only once.
        private fun consentIsReusable(): Boolean =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE

        private fun hasConsent(): Boolean = lastData != null && lastResultCode == android.app.Activity.RESULT_OK

        fun canRestart(): Boolean =
            if (consentIsReusable()) hasConsent() else ScreenCapture.isRunning()

        fun start(context: Context, resultCode: Int, data: Intent) {
            // Store consent for later restart (e.g. orientation change via MCP/UI).
            lastResultCode = resultCode
            lastData = data.clone() as Intent
            val intent = Intent(context, ScreenCaptureService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_RESULT_CODE, resultCode)
                putExtra(EXTRA_DATA, data)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun restart(context: Context): Boolean {
            if (!consentIsReusable()) return ScreenCapture.resize(context)
            val data = lastData?.clone() as? Intent ?: return false
            val code = lastResultCode
            if (code != android.app.Activity.RESULT_OK) return false
            val intent = Intent(context, ScreenCaptureService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_RESULT_CODE, code)
                putExtra(EXTRA_DATA, data)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
            return true
        }

        fun stop(context: Context) {
            val intent = Intent(context, ScreenCaptureService::class.java).apply { action = ACTION_STOP }
            context.startService(intent)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                ScreenCapture.stop()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START -> {
                try {
                    startForeground(NOTIF_ID, buildNotification())
                } catch (_: SecurityException) {
                    // No valid capture consent any more. Ask again on the phone.
                    stopSelf()
                    return START_NOT_STICKY
                }
                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, android.app.Activity.RESULT_CANCELED)
                val data: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(EXTRA_DATA, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION") intent.getParcelableExtra(EXTRA_DATA)
                }
                if (data != null && resultCode == android.app.Activity.RESULT_OK) {
                    // Restart capture so orientation/size changes take effect.
                    ScreenCapture.stop()
                    val ok = try {
                        ScreenCapture.start(applicationContext, resultCode, data)
                    } catch (_: Exception) {
                        ScreenCapture.stop()
                        false
                    }
                    if (!ok) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                } else {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
                return START_STICKY
            }
            else -> return START_STICKY
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "DroidBridge Screen Capture", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Active while screen mirroring is running"
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("DroidBridge screen sharing")
            .setContentText("Screen mirroring is active")
            .setSmallIcon(R.drawable.ic_launcher)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        ScreenCapture.stop()
        super.onDestroy()
    }
}
