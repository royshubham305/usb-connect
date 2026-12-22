package com.droidbridge.companion.install

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.core.content.ContextCompat
import com.droidbridge.companion.service.ScreenOpener
import java.io.File
import java.io.FileInputStream

object ApkInstaller {

    const val ACTION_INSTALL_RESULT = "com.droidbridge.companion.INSTALL_RESULT"
    const val EXTRA_SESSION_ID = "session_id"
    const val EXTRA_STATUS = "status"
    const val EXTRA_MESSAGE = "message"

    /** onCommit runs just before commit, so a fast result still finds its session. */
    fun install(context: Context, apkFile: File, onCommit: (sessionId: Int) -> Unit = {}): Int {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(
            PackageInstaller.SessionParams.MODE_FULL_INSTALL
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
        }

        val sessionId = installer.createSession(params)
        val session = installer.openSession(sessionId)
        try {
            FileInputStream(apkFile).use { input ->
                session.openWrite("base.apk", 0, apkFile.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }

            val intent = Intent(ACTION_INSTALL_RESULT).setPackage(context.packageName).apply {
                putExtra(EXTRA_SESSION_ID, sessionId)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
            val pending = PendingIntent.getBroadcast(context, sessionId, intent, flags)
            onCommit(sessionId)
            session.commit(pending.intentSender)
        } catch (e: Exception) {
            try { session.abandon() } catch (_: Exception) {}
            throw e
        } finally {
            try { session.close() } catch (_: Exception) {}
        }
        return sessionId
    }

    fun registerResultReceiver(context: Context, onResult: (sessionId: Int, status: Int, message: String?) -> Unit): BroadcastReceiver {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                if (intent?.action != ACTION_INSTALL_RESULT) return
                val sessionId = intent.getIntExtra(EXTRA_SESSION_ID, -1)
                val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
                val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)

                // When user confirmation is required, Android provides a confirmation Intent.
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    } else {
                        @Suppress("DEPRECATION")
                        intent.getParcelableExtra(Intent.EXTRA_INTENT)
                    }
                    if (confirm != null) {
                        try {
                            ScreenOpener.open(
                                context, confirm, ScreenOpener.INSTALL_NOTIFICATION_ID, "Confirm app install"
                            )
                        } catch (_: Exception) {
                        }
                    }
                } else {
                    ScreenOpener.dismiss(context, ScreenOpener.INSTALL_NOTIFICATION_ID)
                }

                onResult(sessionId, status, message)
            }
        }
        val filter = IntentFilter(ACTION_INSTALL_RESULT)
        ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        return receiver
    }

    fun statusToString(status: Int): String = when (status) {
        PackageInstaller.STATUS_PENDING_USER_ACTION -> "pending_user_action"
        PackageInstaller.STATUS_SUCCESS -> "success"
        PackageInstaller.STATUS_FAILURE -> "failure"
        PackageInstaller.STATUS_FAILURE_ABORTED -> "aborted"
        PackageInstaller.STATUS_FAILURE_BLOCKED -> "blocked"
        PackageInstaller.STATUS_FAILURE_CONFLICT -> "conflict"
        PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "incompatible"
        PackageInstaller.STATUS_FAILURE_INVALID -> "invalid"
        PackageInstaller.STATUS_FAILURE_STORAGE -> "storage"
        else -> "unknown_$status"
    }
}
