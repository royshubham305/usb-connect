package com.droidbridge.companion.service

import android.Manifest
import android.app.ActivityManager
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
import com.droidbridge.companion.R

/**
 * Opens a screen of another app for the paired PC. Android 10 and later can
 * silently ignore this while DroidBridge is not on screen, with no error to
 * catch. In that case a notification offers the same screen with one tap.
 */
internal object ScreenOpener {

    private const val CHANNEL_ID = "droidbridge_open"

    /** Returns true when Android may have ignored the direct open. */
    fun open(context: Context, intent: Intent, notificationId: Int, title: String): Boolean {
        val mayBeBlocked = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !isOnScreen()
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        if (mayBeBlocked) notify(context, intent, notificationId, title)
        return mayBeBlocked
    }

    fun dismiss(context: Context, notificationId: Int) {
        NotificationManagerCompat.from(context).cancel(notificationId)
    }

    private fun isOnScreen(): Boolean {
        val state = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(state)
        // A foreground service alone reports a higher, less important value.
        return state.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    private fun notify(context: Context, intent: Intent, id: Int, title: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) return
        try {
            context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Open from PC", NotificationManager.IMPORTANCE_HIGH)
            )
            val pending = PendingIntent.getActivity(
                context, id, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            NotificationManagerCompat.from(context).notify(
                id,
                NotificationCompat.Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_launcher)
                    .setContentTitle(title)
                    .setContentText("Requested by your paired PC. Tap if it did not open.")
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setContentIntent(pending)
                    .setAutoCancel(true)
                    .build()
            )
        } catch (_: Exception) {
            // The notification is only a fallback.
        }
    }

    const val LAUNCH_NOTIFICATION_ID = 3001
    const val INSTALL_NOTIFICATION_ID = 3002
}
