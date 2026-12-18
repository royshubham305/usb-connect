package com.droidbridge.debug

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Build
import java.io.File

/**
 * Starts the debug SDK when the app process starts.
 * Main process only. Other processes return quietly.
 */
class DebugInitProvider : ContentProvider() {

    override fun onCreate(): Boolean {
        val ctx = context ?: return false
        if (!isMainProcess(ctx.packageName)) return false
        return try {
            DroidBridge.init(ctx)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun isMainProcess(packageName: String): Boolean {
        val processName = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            Application.getProcessName()
        } else {
            try {
                File("/proc/self/cmdline").readText().trim { it.code == 0 || it.isWhitespace() }
            } catch (_: Exception) {
                packageName
            }
        }
        return processName == packageName
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?
    ): Int = 0
}
