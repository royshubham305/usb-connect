package com.droidbridge.companion.debug

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.droidbridge.companion.MainActivity
import java.io.File

/**
 * Single relay instance for the companion process. The provider, the main
 * screen and the debug channel all share it, so approvals and stored events
 * stay in step. State lives in private storage and survives restarts.
 */
internal object RelayHub {

    @Volatile
    private var coreRef: RelayCore? = null

    fun core(context: Context): RelayCore {
        coreRef?.let { return it }
        synchronized(this) {
            coreRef?.let { return it }
            val appContext = context.applicationContext
            val base = File(appContext.filesDir, "debug_relay")
            val registry = RelayRegistry(File(base, "registry"))
            val store = RelayEventStore(
                dir = File(base, "events"),
                keyProvider = { RelayKeystore.key() }
            )
            val service = RelayService(
                registry = registry,
                store = store,
                onNewPending = { entry -> notifyPending(appContext, entry) }
            )
            val core = RelayCore(registry, store, service)
            coreRef = core
            return core
        }
    }

    private fun notifyPending(context: Context, entry: RelayAppEntry) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context, Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Debug app approvals",
                NotificationManager.IMPORTANCE_DEFAULT
            )
            channel.description = "Tells you when an app asks to send debug events."
            manager.createNotificationChannel(channel)
        }
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            entry.packageName.hashCode(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle("Debug app waiting for approval")
            .setContentText(
                entry.appLabel + " wants to send debug events to DroidBridge."
            )
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context)
                .notify(NOTIFICATION_BASE_ID + (entry.packageName.hashCode() and 0xFFFF), notification)
        } catch (_: SecurityException) {
            // Permission was revoked between the check and the post.
        }
    }

    private const val CHANNEL_ID = "debug_relay_approvals"
    private const val NOTIFICATION_BASE_ID = 4100
}
